/**
 * Smooth High-Frequency (5 Hz) Multi-Mountain Ski Simulator
 *
 * Emits samples every 200ms (5 Hz) so speed accelerates smoothly by ~0.1–0.3 km/h
 * per tick without jumpy 1-second steps.
 * Supports:
 *   - Smooth Sprint Run (continuous acceleration 0 -> 64 km/h for live speed & voice tests)
 *   - Multi-Mountain Trip (3 peaks or 10 peaks! All fitted cleanly into one wave)
 */

const BASE_LAT = 43.6712;
const BASE_LON = 40.3125;

function metersToLatLon(xMeters, yMeters) {
  const lat = BASE_LAT + yMeters / 111320;
  const lon = BASE_LON + xMeters / (111320 * Math.cos((BASE_LAT * Math.PI) / 180));
  return { lat, lon };
}

function cosineBell(t) {
  const c = Math.max(0, Math.min(1, t));
  return 0.5 * (1 - Math.cos(Math.PI * c));
}

/**
 * Generates a realistic multi-mountain ski trip with `numPeaks` mountains (e.g. 3 or 10).
 * Default stepHz = 5 (200ms ticks) for silky smooth live playback, or 1 Hz for instant batch load.
 */
export function generateMultiPeakTrip(numPeaks = 3, startTimestamp = Date.now(), stepHz = 2) {
  const samples = [];
  const dt = 1 / stepHz;
  let x = 0;
  let y = 0;
  let alt = 1150;
  let tSec = 0;

  let seed = 4219 + numPeaks * 97;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const addSegment = ({ durationSec, headingFn, speedKmhFn, altDeltaTotal, altCurveFn = (p) => p }) => {
    const startAlt = alt;
    const steps = Math.max(2, Math.round(durationSec * stepHz));
    for (let i = 0; i < steps; i++) {
      const p = i / Math.max(1, steps - 1);
      const nextP = Math.min(1, (i + 1) / Math.max(1, steps - 1));

      const targetAlt = startAlt + altDeltaTotal * altCurveFn(p);
      const nextAlt = startAlt + altDeltaTotal * altCurveFn(nextP);
      const dz = nextAlt - targetAlt; // meters over dt

      const jitter = (rand() - 0.5) * 0.14;
      const v3DMs = Math.max(0.4, (speedKmhFn(p) + jitter) / 3.6);
      const step3D = v3DMs * dt;
      const stepHoriz = Math.sqrt(Math.max(0.01, step3D * step3D - dz * dz));
      const vHorizMs = stepHoriz / dt;
      const heading = headingFn(p);

      const { lat, lon } = metersToLatLon(x, y);
      samples.push({
        lat,
        lon,
        altitude: targetAlt + (rand() - 0.5) * 0.08,
        timestamp: startTimestamp + Math.round(tSec * 1000),
        dopplerSpeedMs: vHorizMs,
        accuracy: 3.2,
        source: 'simulator',
      });

      x += Math.cos(heading) * stepHoriz;
      y += Math.sin(heading) * stepHoriz;
      alt = nextAlt;
      tSec += dt;
    }
  };

  // Presets for up to 10 distinct peaks with varied heights & peak speeds
  const peakProfiles = [
    { climbM: 420, maxKmh: 56.4, liftAngle: 1.15, runAngle: -1.05 },
    { climbM: 760, maxKmh: 76.8, liftAngle: 2.05, runAngle: -0.82 },
    { climbM: 530, maxKmh: 65.2, liftAngle: 0.85, runAngle: -2.2 },
    { climbM: 610, maxKmh: 69.5, liftAngle: 1.55, runAngle: -1.4 },
    { climbM: 470, maxKmh: 59.1, liftAngle: 2.35, runAngle: -0.6 },
    { climbM: 820, maxKmh: 81.4, liftAngle: 1.0,  runAngle: -1.95 },
    { climbM: 500, maxKmh: 62.7, liftAngle: 1.75, runAngle: -1.15 },
    { climbM: 680, maxKmh: 72.3, liftAngle: 0.65, runAngle: -2.4 },
    { climbM: 440, maxKmh: 54.9, liftAngle: 2.2,  runAngle: -0.75 },
    { climbM: 590, maxKmh: 68.1, liftAngle: 1.35, runAngle: -1.65 },
  ];

  // Warmup flat stretch (WHITE)
  addSegment({
    durationSec: 6,
    headingFn: () => 0.2,
    speedKmhFn: (p) => 6 + 6 * cosineBell(p),
    altDeltaTotal: 0.2,
  });

  const count = Math.max(1, Math.min(10, numPeaks));

  for (let m = 0; m < count; m++) {
    const prof = peakProfiles[m % peakProfiles.length];
    const climbSec = Math.round(prof.climbM / 8.5);
    const descentSec = Math.round(prof.climbM / 7.5);

    // Climb (RED) — smooth rounded cosine curve into the peak
    addSegment({
      durationSec: climbSec,
      headingFn: (p) => prof.liftAngle + 0.06 * Math.sin(p * Math.PI),
      speedKmhFn: () => 17.5,
      altDeltaTotal: prof.climbM,
      altCurveFn: (p) => cosineBell(p),
    });

    // Rounded summit ridge (WHITE)
    addSegment({
      durationSec: 7,
      headingFn: (p) => prof.runAngle + 0.4 * (1 - p),
      speedKmhFn: (p) => 12 + 8 * cosineBell(p),
      altDeltaTotal: -0.6,
    });

    // Smooth Carving Descent (BLUE) — smooth rounded cosine curve into the valley
    const peakBoost = prof.maxKmh - 17;
    addSegment({
      durationSec: descentSec,
      headingFn: (p) => prof.runAngle + 0.55 * Math.sin(p * Math.PI * 4.5),
      speedKmhFn: (p) => {
        const bell = Math.pow(Math.sin(Math.min(1, p * 1.06) * Math.PI), 0.72);
        const carve = -2.2 * Math.abs(Math.cos(p * Math.PI * 4.5));
        return Math.max(13, 17 + peakBoost * bell + carve);
      },
      altDeltaTotal: -(prof.climbM - 8 + (m % 2 === 0 ? 12 : -6)),
      altCurveFn: (p) => cosineBell(p),
    });

    // Flat base run-out (WHITE)
    addSegment({
      durationSec: 8,
      headingFn: (p) => prof.runAngle - 0.3 * p,
      speedKmhFn: (p) => Math.max(4, 15 * (1 - 0.65 * p)),
      altDeltaTotal: -0.4,
    });
  }

  return samples;
}

/**
 * High-frequency 5 Hz smooth downhill sprint (~55s) where speed glides continuously
 * 0 -> 10 -> 20 -> 30 -> 35 -> 40 -> 45 -> 50 -> 55 -> 62 km/h without any jumps!
 */
export function generateQuickSprintRun(startTimestamp = Date.now()) {
  const samples = [];
  const stepHz = 5; // 200ms per sample -> buttery smooth real-time acceleration!
  const dt = 1 / stepHz;
  let x = 0;
  let y = 0;
  let alt = 1720;
  let tSec = 0;

  let seed = 9001;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const totalSec = 56;
  const totalSteps = totalSec * stepHz;

  for (let i = 0; i < totalSteps; i++) {
    const sec = i * dt;
    const p = i / (totalSteps - 1);

    // Smooth continuous speed curve: 0 -> 63 km/h -> gentle brake to 8 km/h
    let speedKmh;
    if (sec < 38) {
      const accelT = sec / 38;
      // Smooth S-curve acceleration: ~1.6 km/h per second -> ~0.32 km/h per 200ms tick!
      speedKmh = 2 + 61.5 * Math.pow(Math.sin(accelT * (Math.PI / 2)), 1.15);
    } else {
      const brakeT = (sec - 38) / (totalSec - 38);
      speedKmh = 63.5 * (1 - cosineBell(brakeT)) + 6 * cosineBell(brakeT);
    }

    speedKmh = Math.max(0.5, speedKmh + (rand() - 0.5) * 0.12);

    const v3DMs = speedKmh / 3.6;
    const slopeFraction = sec < 2 || sec > 51 ? -0.01 : -0.25;
    const step3D = v3DMs * dt;
    const dz = step3D * slopeFraction;
    const stepHoriz = Math.sqrt(Math.max(0.01, step3D * step3D - dz * dz));
    const vHorizMs = stepHoriz / dt;
    const heading = -0.9 + 0.42 * Math.sin(p * Math.PI * 4);

    const { lat, lon } = metersToLatLon(x, y);
    samples.push({
      lat,
      lon,
      altitude: alt + (rand() - 0.5) * 0.06,
      timestamp: startTimestamp + Math.round(tSec * 1000),
      dopplerSpeedMs: vHorizMs,
      accuracy: 3.0,
      source: 'simulator',
    });

    x += Math.cos(heading) * stepHoriz;
    y += Math.sin(heading) * stepHoriz;
    alt += dz;
    tSec += dt;
  }

  return samples;
}
