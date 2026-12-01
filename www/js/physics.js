/**
 * SkiPulse Pro 3D Telemetry Engine (Ski / Snowboard + Walk-Test Profiles)
 *
 * Key real-world ski & snowboard engineering features (inspired by Slopes / Ski Tracks):
 * 1. Barometer-first vertical fusion: uses iPhone CMAltimeter relative altitude delta (~0.1m precision)
 *    when available; when falling back to GPS altitude, clamps impossible vertical spikes (> 52° slope
 *    or poor verticalAccuracy) so GPS altitude drift never invents fake 3D speed while standing still.
 * 2. Sustained Peak Validation ("Честный MAX"): prevents single-sample Doppler glitches under lift
 *    towers from creating fake 180 km/h records by requiring physical continuity across consecutive samples.
 * 3. Lift Queue Auto-Pause: automatically detects when the rider stops in a lift queue or on the slope
 *    so stationary time never dilutes average moving speed or draws GPS "spaghetti" drift.
 * 4. Dual Sensitivity Profiles:
 *      - 'ski'  (Лыжи / Сноуборд): min 15m vertical drop per run, 1.8 km/h dead-zone, ±3.0% slope color
 *      - 'walk' (Пеший тест):      min 2m vertical drop per run, 0.6 km/h dead-zone, ±1.5% slope color
 */

const EARTH_RADIUS_M = 6371000;

export const ACTIVITY_PROFILES = {
  ski: {
    name: 'ski',
    minMovingKmh: 1.8,     // Filters out shuffling in lift queues
    minDropM: 15.0,        // Ignores stairs / small bumps; counts real runs
    climbEndM: 10.0,       // Cleanly separates runs without splitting mid-run rollers
    minRunPeakKmh: 7.0,    // Minimum peak speed to count as a ski/snowboard descent
    slopeThresholdPct: 3.0,
    autoPauseDelaySec: 4.0,
    lookbackSpanM: 14.0,
  },
  walk: {
    name: 'walk',
    minMovingKmh: 0.6,     // Sensitive to slow walking steps
    minDropM: 2.0,         // Even stairs, ramps, or a small yard hill builds a wave hump!
    climbEndM: 1.5,
    minRunPeakKmh: 2.0,
    slopeThresholdPct: 1.5,
    autoPauseDelaySec: 5.0,
    lookbackSpanM: 5.0,
  },
};

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineDistance(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export function projectToLocalXY(lat, lon, lat0, lon0) {
  const x = toRad(lon - lon0) * Math.cos(toRad(lat0)) * EARTH_RADIUS_M;
  const y = toRad(lat - lat0) * EARTH_RADIUS_M;
  return { x, y };
}

export class Kalman1D {
  constructor(processNoise = 0.45, measurementNoise = 0.4) {
    this.q = processNoise;
    this.r = measurementNoise;
    this.x = null;
    this.p = 1.0;
  }

  reset() {
    this.x = null;
    this.p = 1.0;
  }

  update(measurement, rOverride = null) {
    if (this.x === null) {
      this.x = measurement;
      this.p = 1.0;
      return this.x;
    }
    const r = rOverride !== null ? rOverride : this.r;
    this.p = this.p + this.q;
    const k = this.p / (this.p + r);
    this.x = this.x + k * (measurement - this.x);
    this.p = (1 - k) * this.p;
    return this.x;
  }
}

export class SkiTelemetryEngine {
  constructor(options = {}) {
    const mode = options.activityMode === 'walk' ? 'walk' : 'ski';
    this.profile = { ...ACTIVITY_PROFILES[mode] };

    this.options = {
      activityMode: mode,
      use3DSpeed: true,
      smoothing: 0.3,
      slopeThresholdPct: this.profile.slopeThresholdPct,
      maxGForce: 2.8,
      ...options,
    };

    this.speedKalman = new Kalman1D(0.55, 0.38);
    this.altKalman = new Kalman1D(0.14, 0.32);
    this.reset();
  }

  setActivityMode(mode) {
    const key = mode === 'walk' ? 'walk' : 'ski';
    this.profile = { ...ACTIVITY_PROFILES[key] };
    this.options.activityMode = key;
    this.options.slopeThresholdPct = this.profile.slopeThresholdPct;
    if (this.points.length > 0) {
      this._reclassifySlopes();
      this.descents = this.detectDescentsAndPeaks();
    }
  }

  updateOptions(partial) {
    this.options = { ...this.options, ...partial };
    const s = Math.max(0, Math.min(1, this.options.smoothing));
    this.speedKalman.r = 0.12 + s * 1.1;
    this.altKalman.r = 0.10 + s * 0.85;
    if (partial.slopeThresholdPct !== undefined && this.points.length > 0) {
      this._reclassifySlopes();
      this.descents = this.detectDescentsAndPeaks();
    }
  }

  reset() {
    this.points = [];
    this.origin = null;
    this.speedKalman.reset();
    this.altKalman.reset();

    this.currentSpeedKmh = 0;
    this.currentSpeed2DKmh = 0;
    this.maxSpeedKmh = 0;
    this.maxSpeedPointIndex = -1;

    this.totalDistanceM = 0;
    this.descentDistanceM = 0;
    this.ascentDistanceM = 0;

    this.totalVerticalDropM = 0;
    this.totalVerticalClimbM = 0;

    this.movingTimeSec = 0;
    this.descentTimeSec = 0;
    this.elapsedTimeSec = 0;
    this.stationaryTimerSec = 0;
    this.isAutoPaused = false;

    this.currentAltitudeM = 0;
    this.currentSlopePct = 0;
    this.currentSlopeDeg = 0;
    this.currentTerrain = 'flat';
    this.gpsAccuracyM = null;
    this.hasBarometer = false;
    this.rejectedSpikes = 0;

    this._recentConfirmedSpeeds = [];
    this.descents = [];
  }

  /**
   * Ingest a sensor sample from Native iOS Swift Bridge, Web GPS, or Simulator.
   * sample: {
   *   lat, lon, altitude, baroRelativeAlt?, hasBarometer?,
   *   timestamp, dopplerSpeedMs?, speedAccuracyMs?, accuracy?, verticalAccuracy?, source?
   * }
   */
  addSample(sample) {
    const {
      lat,
      lon,
      altitude = 0,
      hasBarometer = false,
      timestamp = Date.now(),
      dopplerSpeedMs = null,
      speedAccuracyMs = null,
      accuracy = 4,
      verticalAccuracy = null,
      source = 'gps',
    } = sample;

    this.gpsAccuracyM = accuracy;
    if (hasBarometer) this.hasBarometer = true;

    // Reject poor horizontal GPS fixes (> 25m in ski mode, > 30m in walk mode)
    const maxHorizAcc = this.options.activityMode === 'walk' ? 30 : 25;
    if (accuracy !== null && accuracy > maxHorizAcc && this.points.length > 0) {
      this.rejectedSpikes++;
      return null;
    }

    if (!this.origin) {
      this.origin = { lat, lon };
    }

    const { x, y } = projectToLocalXY(lat, lon, this.origin.lat, this.origin.lon);

    // Barometer gives ~10cm smooth precision; GPS altitude needs stronger smoothing
    const altNoiseR = hasBarometer || source === 'simulator' ? 0.08 : 0.95;
    const filteredAlt = this.altKalman.update(altitude, altNoiseR);

    if (this.points.length === 0) {
      const firstPt = {
        index: 0,
        timestamp,
        elapsedSec: 0,
        lat,
        lon,
        x,
        y,
        rawAltitude: altitude,
        altitude: filteredAlt,
        distanceM: 0,
        speed2DKmh: 0,
        speed3DKmh: 0,
        speedKmh: 0,
        slopePct: 0,
        slopeDeg: 0,
        terrain: 'flat',
        accuracy,
      };
      this.points.push(firstPt);
      this.currentAltitudeM = filteredAlt;
      return firstPt;
    }

    const prev = this.points[this.points.length - 1];
    const dt = (timestamp - prev.timestamp) / 1000;
    if (dt <= 0.04) return null;

    const dHoriz = haversineDistance(prev.lat, prev.lon, lat, lon);
    let dAlt = filteredAlt - prev.altitude;

    // Guard against GPS vertical drift when standing still or poor vertical fix without barometer
    if (!hasBarometer && source !== 'simulator') {
      if (verticalAccuracy !== null && verticalAccuracy > 20) {
        dAlt = 0;
      } else {
        // On any real skiable slope (< 52 deg), |dz| cannot physically exceed dHoriz * 1.28
        const maxPhysicalDz = Math.max(0.25, dHoriz * 1.28);
        dAlt = Math.max(-maxPhysicalDz, Math.min(maxPhysicalDz, dAlt));
      }
    }

    const d3D = Math.sqrt(dHoriz * dHoriz + dAlt * dAlt);

    // Blend Doppler speed (accurate on curves) with positional speed
    let rawVHorizMs = dHoriz / dt;
    if (dopplerSpeedMs !== null && Number.isFinite(dopplerSpeedMs) && dopplerSpeedMs >= 0) {
      // If iOS reports degraded speedAccuracy (> 3.5 m/s), trust it less
      const dopplerWeight =
        speedAccuracyMs !== null && speedAccuracyMs > 3.5 ? 0.45 : 0.82;
      rawVHorizMs = dopplerWeight * dopplerSpeedMs + (1 - dopplerWeight) * rawVHorizMs;
    }

    const rawVVertMs = dAlt / dt;
    const rawV3DMs = Math.sqrt(rawVHorizMs * rawVHorizMs + rawVVertMs * rawVVertMs);

    // Physical G-force spike rejection (prevents 190 km/h satellite jump under gondola towers)
    const prevSpeedMs = prev.speedKmh / 3.6;
    const accel = Math.abs(rawV3DMs - prevSpeedMs) / dt;
    if (accel > this.options.maxGForce * 9.81 && rawV3DMs > 5.5) {
      this.rejectedSpikes++;
      return null;
    }

    const chosenRawMs = this.options.use3DSpeed ? rawV3DMs : rawVHorizMs;
    const filteredSpeedMs = Math.max(0, this.speedKalman.update(chosenRawMs));
    let speedKmh = filteredSpeedMs * 3.6;

    // Dead-zone clamp when practically stationary so standing still reads clean 0.00 km/h
    if (speedKmh < this.profile.minMovingKmh * 0.45 && rawVHorizMs < 0.25) {
      speedKmh = 0;
    }

    const speed2DKmh = Math.max(0, rawVHorizMs * 3.6);
    const speed3DKmh = Math.max(0, rawV3DMs * 3.6);

    // Lift-queue Auto-Pause tracking
    const isMoving = speedKmh >= this.profile.minMovingKmh;
    if (!isMoving) {
      this.stationaryTimerSec += dt;
      if (this.stationaryTimerSec >= this.profile.autoPauseDelaySec) {
        this.isAutoPaused = true;
      }
    } else {
      this.stationaryTimerSec = 0;
      this.isAutoPaused = false;
    }

    // Ignore stationary GPS coordinate wander so queue waiting doesn't add fake distance!
    const effectiveDist = isMoving ? (this.options.use3DSpeed ? d3D : dHoriz) : 0;
    this.totalDistanceM += effectiveDist;
    this.elapsedTimeSec = (timestamp - this.points[0].timestamp) / 1000;

    if (isMoving) {
      this.movingTimeSec += dt;
    }

    if (isMoving && dAlt < -0.02) {
      this.totalVerticalDropM += Math.abs(dAlt);
    } else if (isMoving && dAlt > 0.02) {
      this.totalVerticalClimbM += dAlt;
    }

    const { slopePct, slopeDeg, terrain } = this._computeWindowSlope(
      x,
      y,
      filteredAlt,
      dHoriz,
      dAlt
    );

    if (terrain === 'downhill' && isMoving) {
      this.descentDistanceM += effectiveDist;
      this.descentTimeSec += dt;
    } else if (terrain === 'uphill' && isMoving) {
      this.ascentDistanceM += effectiveDist;
    }

    // Sustained Peak Validation ("Честный MAX"):
    // Use median-like confirmation over 2 consecutive samples so a 1-tick glitch never corrupts MAX
    this._recentConfirmedSpeeds.push(speedKmh);
    if (this._recentConfirmedSpeeds.length > 3) {
      this._recentConfirmedSpeeds.shift();
    }
    const sortedRecent = [...this._recentConfirmedSpeeds].sort((a, b) => a - b);
    const confirmedSpeedKmh =
      sortedRecent.length >= 2 ? sortedRecent[sortedRecent.length - 2] : speedKmh;

    const pt = {
      index: this.points.length,
      timestamp,
      elapsedSec: this.elapsedTimeSec,
      lat,
      lon,
      x,
      y,
      rawAltitude: altitude,
      altitude: filteredAlt,
      distanceM: this.totalDistanceM,
      speed2DKmh,
      speed3DKmh,
      speedKmh,
      confirmedSpeedKmh,
      slopePct,
      slopeDeg,
      terrain,
      accuracy,
    };

    // Only append point to spatial path if moving (or sparse anchor when stopped) to avoid map "spaghetti"
    if (isMoving || this.points.length < 3 || timestamp - prev.timestamp >= 4000) {
      this.points.push(pt);
    } else {
      // Update timestamp on last stationary anchor without adding jittery path segments
      prev.timestamp = timestamp;
      prev.elapsedSec = this.elapsedTimeSec;
    }

    this.currentSpeedKmh = speedKmh;
    this.currentSpeed2DKmh = speed2DKmh;
    this.currentAltitudeM = filteredAlt;
    this.currentSlopePct = isMoving ? slopePct : 0;
    this.currentSlopeDeg = isMoving ? slopeDeg : 0;
    this.currentTerrain = isMoving ? terrain : 'flat';

    // Don't let an uphill chairlift overwrite a skier's record once skiing, unless in walk/flat test
    const allowForMax =
      this.options.activityMode === 'walk' || terrain !== 'uphill' || this.maxSpeedKmh < 8;
    if (allowForMax && confirmedSpeedKmh > this.maxSpeedKmh) {
      this.maxSpeedKmh = confirmedSpeedKmh;
      this.maxSpeedPointIndex = this.points.length - 1;
    }

    if (this.points.length % 6 === 0 || terrain !== prev.terrain) {
      this.descents = this.detectDescentsAndPeaks();
    }

    return pt;
  }

  _computeWindowSlope(x, y, alt, fallbackDHoriz, fallbackDAlt) {
    const n = this.points.length;
    let ref = this.points[Math.max(0, n - 1)];
    const targetSpan = this.profile.lookbackSpanM;

    for (let i = n - 1; i >= Math.max(0, n - 24); i--) {
      const cand = this.points[i];
      const dx = x - cand.x;
      const dy = y - cand.y;
      const span = Math.sqrt(dx * dx + dy * dy);
      ref = cand;
      if (span >= targetSpan) break;
    }

    const dx = x - ref.x;
    const dy = y - ref.y;
    const horiz = Math.sqrt(dx * dx + dy * dy);
    const dz = alt - ref.altitude;

    let slopePct = 0;
    if (horiz > 1.2) {
      slopePct = (dz / horiz) * 100;
    } else if (fallbackDHoriz > 0.35) {
      slopePct = (fallbackDAlt / fallbackDHoriz) * 100;
    }

    slopePct = Math.max(-120, Math.min(120, slopePct));
    const slopeDeg = (Math.atan(slopePct / 100) * 180) / Math.PI;

    const thresh = this.options.slopeThresholdPct;
    let terrain = 'flat';
    if (slopePct >= thresh) terrain = 'uphill';
    else if (slopePct <= -thresh) terrain = 'downhill';

    return { slopePct, slopeDeg, terrain };
  }

  _reclassifySlopes() {
    const thresh = this.options.slopeThresholdPct;
    for (const pt of this.points) {
      if (pt.slopePct >= thresh) pt.terrain = 'uphill';
      else if (pt.slopePct <= -thresh) pt.terrain = 'downhill';
      else pt.terrain = 'flat';
    }
  }

  getAverageSpeedKmh() {
    if (this.movingTimeSec < 0.5) return 0;
    return (this.totalDistanceM / this.movingTimeSec) * 3.6;
  }

  getAverageDescentSpeedKmh() {
    if (this.descentTimeSec < 0.5) return 0;
    return (this.descentDistanceM / this.descentTimeSec) * 3.6;
  }

  detectDescentsAndPeaks() {
    const pts = this.points;
    if (pts.length < 4) return [];

    const smoothAlt = pts.map((p, idx) => {
      let sum = 0;
      let cnt = 0;
      for (let j = Math.max(0, idx - 3); j <= Math.min(pts.length - 1, idx + 3); j++) {
        sum += pts[j].altitude;
        cnt++;
      }
      return sum / cnt;
    });

    const descents = [];
    let inDescent = false;
    let startIdx = 0;
    let peakAlt = smoothAlt[0];
    let lowestAltInDescent = smoothAlt[0];
    let lowestIdx = 0;

    const MIN_DROP_M = this.profile.minDropM;
    const CLIMB_END_M = this.profile.climbEndM;
    const START_TRIGGER_M = Math.max(1.2, MIN_DROP_M * 0.4);

    const finalizeDescent = (sIdx, eIdx) => {
      const drop = smoothAlt[sIdx] - smoothAlt[eIdx];
      if (drop < MIN_DROP_M || eIdx - sIdx < 2) return;

      let maxSpd = -1;
      let maxIdx = sIdx;
      let speedSum = 0;
      let speedCnt = 0;

      for (let k = sIdx; k <= eIdx; k++) {
        const candidateSpd = pts[k].confirmedSpeedKmh ?? pts[k].speedKmh;
        if (candidateSpd > maxSpd) {
          maxSpd = candidateSpd;
          maxIdx = k;
        }
        if (pts[k].speedKmh >= this.profile.minMovingKmh) {
          speedSum += pts[k].speedKmh;
          speedCnt++;
        }
      }

      if (maxSpd < this.profile.minRunPeakKmh) return;

      const distM = Math.max(0, pts[eIdx].distanceM - pts[sIdx].distanceM);
      const durSec = Math.max(1, pts[eIdx].elapsedSec - pts[sIdx].elapsedSec);

      descents.push({
        id: descents.length + 1,
        startIndex: sIdx,
        endIndex: eIdx,
        maxPointIndex: maxIdx,
        maxPoint: pts[maxIdx],
        maxSpeedKmh: maxSpd,
        avgSpeedKmh: speedCnt > 0 ? speedSum / speedCnt : 0,
        verticalDropM: Math.round(drop),
        startAltitudeM: Math.round(pts[sIdx].altitude),
        endAltitudeM: Math.round(pts[eIdx].altitude),
        distanceM: distM,
        durationSec: durSec,
        isGlobalMax: false,
      });
    };

    for (let i = 1; i < pts.length; i++) {
      const alt = smoothAlt[i];
      if (!inDescent) {
        if (alt >= peakAlt) {
          peakAlt = alt;
          startIdx = i;
        } else if (peakAlt - alt >= START_TRIGGER_M) {
          inDescent = true;
          lowestAltInDescent = alt;
          lowestIdx = i;
        }
      } else {
        if (alt <= lowestAltInDescent) {
          lowestAltInDescent = alt;
          lowestIdx = i;
        } else if (alt - lowestAltInDescent >= CLIMB_END_M) {
          finalizeDescent(startIdx, lowestIdx);
          inDescent = false;
          peakAlt = alt;
          startIdx = i;
        }
      }
    }

    if (inDescent) {
      finalizeDescent(startIdx, lowestIdx);
    }

    if (descents.length > 0) {
      let best = descents[0];
      for (const d of descents) {
        if (d.maxSpeedKmh > best.maxSpeedKmh) best = d;
      }
      best.isGlobalMax = true;
    }

    return descents;
  }

  getSnapshot() {
    return {
      activityMode: this.options.activityMode,
      isAutoPaused: this.isAutoPaused,
      hasBarometer: this.hasBarometer,
      currentSpeedKmh: this.currentSpeedKmh,
      currentSpeed2DKmh: this.currentSpeed2DKmh,
      maxSpeedKmh: this.maxSpeedKmh,
      avgSpeedKmh: this.getAverageSpeedKmh(),
      avgDescentSpeedKmh: this.getAverageDescentSpeedKmh(),
      totalDistanceM: this.totalDistanceM,
      descentDistanceM: this.descentDistanceM,
      ascentDistanceM: this.ascentDistanceM,
      totalVerticalDropM: this.totalVerticalDropM,
      totalVerticalClimbM: this.totalVerticalClimbM,
      currentAltitudeM: this.currentAltitudeM,
      currentSlopePct: this.currentSlopePct,
      currentSlopeDeg: this.currentSlopeDeg,
      currentTerrain: this.currentTerrain,
      elapsedTimeSec: this.elapsedTimeSec,
      movingTimeSec: this.movingTimeSec,
      gpsAccuracyM: this.gpsAccuracyM,
      rejectedSpikes: this.rejectedSpikes,
      pointsCount: this.points.length,
      descents: this.descents,
    };
  }
}
