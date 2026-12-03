/**
 * SkiPulse Pro 3D Telemetry Engine (Instant Response + True Zero-Velocity Gate)
 *
 * - Zero-lag direct Doppler speed: uses 100% pure carrier-phase Doppler velocity from iPhone GPS
 *   (no slow Kalman lag and no coordinate-wander mixing that caused ~0.5 km/h bounce while standing!).
 * - Hard Stationary Zero Gate: speeds below the GPS noise floor (< 1.5 km/h) or flagged stationary
 *   by the 20Hz iPhone IMU snap strictly to 0.00 km/h!
 * - Barometer-first 3D vertical fusion + Sustained Peak Validation + Lift Queue Auto-Pause.
 */

const EARTH_RADIUS_M = 6371000;

const SKI_CONFIG = {
  minMovingKmh: 1.6,      // Strict dead-zone: below 1.6 km/h = 0.00 km/h (no 0.5 km/h GPS bounce!)
  minDropM: 15.0,         // Minimum vertical drop to count a real ski/snowboard descent
  climbEndM: 10.0,        // Climb gain that closes a completed descent
  minRunPeakKmh: 7.0,     // Minimum max speed for a valid descent
  slopeThresholdPct: 3.0, // ±3% slope threshold for Red/White/Blue track coloring
  autoPauseDelaySec: 3.5,
  lookbackSpanM: 14.0,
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
  constructor(processNoise = 0.25, measurementNoise = 0.25) {
    this.q = processNoise;
    this.r = measurementNoise;
    this.x = null;
    this.p = 1.0;
  }

  reset(val = null) {
    this.x = val;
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
    this.profile = { ...SKI_CONFIG };

    this.options = {
      use3DSpeed: true,
      slopeThresholdPct: SKI_CONFIG.slopeThresholdPct,
      maxGForce: 3.2,
      ...options,
    };

    this.altKalman = new Kalman1D(0.18, 0.28);
    this.fallbackSpeedKalman = new Kalman1D(1.2, 0.12); // Only used if device has no Doppler speed
    this.reset();
  }

  updateOptions(partial) {
    this.options = { ...this.options, ...partial };
    if (partial.slopeThresholdPct !== undefined && this.points.length > 0) {
      this._reclassifySlopes();
      this.descents = this.detectDescentsAndPeaks();
    }
  }

  reset() {
    this.points = [];
    this.origin = null;
    this.altKalman.reset();
    this.fallbackSpeedKalman.reset();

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

  addSample(sample) {
    const {
      lat,
      lon,
      altitude = 0,
      hasBarometer = false,
      isStationary = false,
      timestamp = Date.now(),
      dopplerSpeedMs = null,
      speedAccuracyMs = null,
      accuracy = 4,
      verticalAccuracy = null,
      source = 'gps',
    } = sample;

    this.gpsAccuracyM = accuracy;
    if (hasBarometer) this.hasBarometer = true;

    // Reject severely degraded horizontal fixes (> 25m) unless it's an explicit IMU zero-stop packet
    if (!isStationary && accuracy !== null && accuracy > 25 && this.points.length > 0) {
      this.rejectedSpikes++;
      return null;
    }

    if (!this.origin) {
      this.origin = { lat, lon };
    }

    const { x, y } = projectToLocalXY(lat, lon, this.origin.lat, this.origin.lon);
    const altNoiseR = hasBarometer || source === 'simulator' ? 0.06 : 0.85;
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
        confirmedSpeedKmh: 0,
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
    if (dt <= 0.02) return null;

    // Fast path: explicit stationary zero from 20Hz IMU or zero Doppler
    if (isStationary || (dopplerSpeedMs !== null && dopplerSpeedMs === 0)) {
      this.fallbackSpeedKalman.reset(0);
      this.currentSpeedKmh = 0;
      this.currentSpeed2DKmh = 0;
      this.currentSlopePct = 0;
      this.currentSlopeDeg = 0;
      this.currentTerrain = 'flat';
      this.stationaryTimerSec += dt;
      if (this.stationaryTimerSec >= this.profile.autoPauseDelaySec) {
        this.isAutoPaused = true;
      }
      this.elapsedTimeSec = (timestamp - this.points[0].timestamp) / 1000;
      prev.timestamp = timestamp;
      prev.elapsedSec = this.elapsedTimeSec;
      return {
        ...prev,
        speedKmh: 0,
        speed2DKmh: 0,
        speed3DKmh: 0,
      };
    }

    const dHoriz = haversineDistance(prev.lat, prev.lon, lat, lon);
    let dAlt = filteredAlt - prev.altitude;

    if (!hasBarometer && source !== 'simulator') {
      if (verticalAccuracy !== null && verticalAccuracy > 20) {
        dAlt = 0;
      } else {
        const maxPhysicalDz = Math.max(0.2, dHoriz * 1.28);
        dAlt = Math.max(-maxPhysicalDz, Math.min(maxPhysicalDz, dAlt));
      }
    }

    const d3D = Math.sqrt(dHoriz * dHoriz + dAlt * dAlt);

    // INSTANT SPEED CALCULATION:
    // When hardware Doppler speed is available (iPhone GPS / Simulator), use it 100% directly!
    // Never mix dHoriz/dt into Doppler — dHoriz/dt lags behind and creates ~0.5 km/h stationary noise!
    let hasDirectDoppler =
      dopplerSpeedMs !== null && Number.isFinite(dopplerSpeedMs) && dopplerSpeedMs >= 0;

    let rawVHorizMs;
    if (hasDirectDoppler) {
      rawVHorizMs = dopplerSpeedMs;
    } else {
      // Fallback only for desktop browsers without Doppler speed
      const posSpeedMs = dHoriz / dt;
      rawVHorizMs = this.fallbackSpeedKalman.update(posSpeedMs);
    }

    // Strict Noise-Floor Zero Gate: eliminate any < 1.6 km/h GPS wander!
    const minMovingMs = this.profile.minMovingKmh / 3.6; // ~0.44 m/s
    if (
      rawVHorizMs < minMovingMs ||
      (speedAccuracyMs !== null && speedAccuracyMs > 0 && rawVHorizMs < 0.75 && rawVHorizMs < speedAccuracyMs * 0.85)
    ) {
      rawVHorizMs = 0;
      dAlt = 0;
      this.fallbackSpeedKalman.reset(0);
    }

    const rawVVertMs = rawVHorizMs > 0 ? dAlt / dt : 0;
    const rawV3DMs = Math.sqrt(rawVHorizMs * rawVHorizMs + rawVVertMs * rawVVertMs);

    // Reject physically impossible satellite jumps (> 3.2G spike under lift towers)
    const prevSpeedMs = this.currentSpeedKmh / 3.6;
    const accel = Math.abs(rawV3DMs - prevSpeedMs) / Math.max(0.2, dt);
    if (source !== 'simulator' && accel > this.options.maxGForce * 9.81 && rawV3DMs > 6.0) {
      this.rejectedSpikes++;
      return null;
    }

    // Zero-lag instantaneous speed!
    const chosenMs = this.options.use3DSpeed ? rawV3DMs : rawVHorizMs;
    const speedKmh = chosenMs * 3.6 < this.profile.minMovingKmh ? 0 : chosenMs * 3.6;
    const speed2DKmh = rawVHorizMs * 3.6 < this.profile.minMovingKmh ? 0 : rawVHorizMs * 3.6;
    const speed3DKmh = rawV3DMs * 3.6 < this.profile.minMovingKmh ? 0 : rawV3DMs * 3.6;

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

    const effectiveDist = isMoving ? (this.options.use3DSpeed ? d3D : dHoriz) : 0;
    this.totalDistanceM += effectiveDist;
    this.elapsedTimeSec = (timestamp - this.points[0].timestamp) / 1000;

    if (isMoving) {
      this.movingTimeSec += dt;
      if (dAlt < -0.02) this.totalVerticalDropM += Math.abs(dAlt);
      else if (dAlt > 0.02) this.totalVerticalClimbM += dAlt;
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

    // Sustained Peak Validation ("Честный MAX")
    if (isMoving) {
      this._recentConfirmedSpeeds.push(speedKmh);
      if (this._recentConfirmedSpeeds.length > 3) {
        this._recentConfirmedSpeeds.shift();
      }
    } else {
      this._recentConfirmedSpeeds = [];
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

    if (isMoving || this.points.length < 2) {
      this.points.push(pt);
    } else {
      prev.timestamp = timestamp;
      prev.elapsedSec = this.elapsedTimeSec;
    }

    this.currentSpeedKmh = speedKmh;
    this.currentSpeed2DKmh = speed2DKmh;
    this.currentAltitudeM = filteredAlt;
    this.currentSlopePct = isMoving ? slopePct : 0;
    this.currentSlopeDeg = isMoving ? slopeDeg : 0;
    this.currentTerrain = isMoving ? terrain : 'flat';

    const allowForMax = terrain !== 'uphill' || this.maxSpeedKmh < 8;
    if (isMoving && allowForMax && confirmedSpeedKmh > this.maxSpeedKmh) {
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
    const START_TRIGGER_M = 6.0;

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
