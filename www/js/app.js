/**
 * SkiPulse Pro Main Application Controller
 * - Connects Native iOS Swift Bridge (`SkiNativeBridge`) + Web Fallback + PC Simulator
 * - Activity Sensitivity Profiles: `ski` (Лыжи / Сноуборд) vs `walk` (Пеший тест)
 * - Auto-Pause indicator in lift queues, Pocket Battery Optimization (pauses GPU when locked),
 *   Cold-weather Crash-Safe Checkpointing, and GPX 1.1 Track Export
 */

import { SkiTelemetryEngine } from './physics.js';
import { SkiVoiceEngine } from './voice.js';
import { SkiNativeBridge } from './native-bridge.js';
import { triggerGpxDownload } from './gpx.js';
import { ElevationProfileChart } from './elevation-chart.js';
import { FlatTrackMap } from './track-map.js';
import { GentleSnowfall } from './snowfall.js';
import { generateMultiPeakTrip, generateQuickSprintRun } from './simulator.js';

const STORAGE_SETTINGS_KEY = 'skipulse_settings_v4';
const STORAGE_TRIPS_KEY = 'skipulse_trips_v1';
const STORAGE_DAY_KEY = 'skipulse_day_tracker_v1';
const STORAGE_CHECKPOINT_KEY = 'skipulse_crash_checkpoint_v1';
const HOLD_DURATION_MS = 1300;

const nativeBridge = new SkiNativeBridge();

const defaultSettings = {
  theme: 'snow',
  activityMode: 'ski', // 'ski' | 'walk'
  // On actual iPhone (.ipa), default automatically to real GPS + Barometer!
  source: nativeBridge.isNative ? 'gps' : 'simulator',
  stepKmh: 5,
  style: 'short',
  use3DSpeed: true,
  slopeThresholdPct: 3.0,
  keepAwake: false,
};

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return { ...defaultSettings };
    const parsed = JSON.parse(raw);
    return { ...defaultSettings, ...parsed };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(s) {
  try {
    localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(s));
  } catch { /* ignore */ }
}

function loadDayTracker() {
  try {
    const raw = localStorage.getItem(STORAGE_DAY_KEY);
    if (!raw) return { date: todayKey(), elapsedSec: 0, active: false };
    const data = JSON.parse(raw);
    if (data.date !== todayKey()) {
      return { date: todayKey(), elapsedSec: 0, active: false };
    }
    return {
      date: data.date,
      elapsedSec: Number(data.elapsedSec) || 0,
      active: Boolean(data.active),
    };
  } catch {
    return { date: todayKey(), elapsedSec: 0, active: false };
  }
}

function saveDayTracker(state) {
  try {
    localStorage.setItem(STORAGE_DAY_KEY, JSON.stringify(state));
  } catch { /* ignore */ }
}

function loadSavedTrips() {
  try {
    const raw = localStorage.getItem(STORAGE_TRIPS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveTripsList(trips) {
  try {
    localStorage.setItem(STORAGE_TRIPS_KEY, JSON.stringify(trips.slice(0, 30)));
  } catch { /* ignore */ }
}

function saveCrashCheckpoint(summary) {
  try {
    if (!summary) {
      localStorage.removeItem(STORAGE_CHECKPOINT_KEY);
    } else {
      localStorage.setItem(STORAGE_CHECKPOINT_KEY, JSON.stringify(summary));
    }
  } catch { /* ignore */ }
}

function recoverCrashCheckpointIfAny() {
  try {
    const raw = localStorage.getItem(STORAGE_CHECKPOINT_KEY);
    if (!raw) return null;
    localStorage.removeItem(STORAGE_CHECKPOINT_KEY);
    const data = JSON.parse(raw);
    if (data && Number(data.pointsCount) >= 8) {
      const trips = loadSavedTrips();
      trips.unshift({
        ...data,
        date: `${data.date} (автосохр.)`,
      });
      saveTripsList(trips);
      return data;
    }
  } catch { /* ignore */ }
  return null;
}

function formatDuration(sec, forceHours = false) {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0 || forceHours) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function pluralRuns(n) {
  if (n % 10 === 1 && n % 100 !== 11) return 'спуск';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'спуска';
  return 'спусков';
}

// ---------------- Init ----------------

const settings = loadSettings();
const dayTracker = loadDayTracker();

const engine = new SkiTelemetryEngine({
  activityMode: settings.activityMode,
  use3DSpeed: settings.use3DSpeed,
  smoothing: 0.3,
  slopeThresholdPct: settings.slopeThresholdPct,
});

const $ = (id) => document.getElementById(id);

const ui = {
  appShell: $('appShell'),
  snowCanvas: $('snowCanvas'),
  btnToggleWide: $('btnToggleWide'),
  hdrDayChip: $('hdrDayChip'),
  btnThemeToggle: $('btnThemeToggle'),
  themeIcon: $('themeIcon'),
  btnMicToggle: $('btnMicToggle'),
  micBtnLabel: $('micBtnLabel'),

  voiceBanner: $('voiceBanner'),
  voiceBannerIcon: $('voiceBannerIcon'),
  voiceBannerText: $('voiceBannerText'),

  heroCard: $('heroCard'),
  terrainPill: $('terrainPill'),
  recordingPill: $('recordingPill'),
  speedWhole: $('speedWhole'),
  speedFrac: $('speedFrac'),
  activeRunTimeBar: $('activeRunTimeBar'),
  valRunTime: $('valRunTime'),
  valDayTimeInline: $('valDayTimeInline'),
  voiceArmedHint: $('voiceArmedHint'),
  lblArmedThreshold: $('lblArmedThreshold'),
  lblArmedStep: $('lblArmedStep'),

  valMaxSpeed: $('valMaxSpeed'),
  valAvgSpeed: $('valAvgSpeed'),
  subAvgDescent: $('subAvgDescent'),
  valDistance: $('valDistance'),

  controlsIdle: $('controlsIdle'),
  controlsActive: $('controlsActive'),
  btnStart: $('btnStart'),
  btnReset: $('btnReset'),
  btnPause: $('btnPause'),
  btnHoldFinish: $('btnHoldFinish'),
  holdProgressRect: $('holdProgressRect'),
  holdLabelMain: $('holdLabelMain'),
  holdLabelSub: $('holdLabelSub'),

  hudRunsBadge: $('hudRunsBadge'),
  hudElevationCanvas: $('hudElevationCanvas'),
  btnOpenElevationTab: $('btnOpenElevationTab'),

  pcTestBar: $('pcTestBar'),
  btnTest3Peaks: $('btnTest3Peaks'),
  btnTest10Peaks: $('btnTest10Peaks'),
  btnRunLive3Peaks: $('btnRunLive3Peaks'),

  elevationCanvas: $('elevationCanvas'),
  inspSpeed: $('inspSpeed'),
  inspSlope: $('inspSlope'),
  inspDist: $('inspDist'),
  descentsCountBadge: $('descentsCountBadge'),
  descentsList: $('descentsList'),

  trackCanvas: $('trackCanvas'),
  btnZoomIn: $('btnZoomIn'),
  btnZoomOut: $('btnZoomOut'),
  btnZoomFit: $('btnZoomFit'),
  chkMapPeaks: $('chkMapPeaks'),
  tstatDown: $('tstatDown'),
  tstatUp: $('tstatUp'),
  tstatFlat: $('tstatFlat'),

  lblActivityDesc: $('lblActivityDesc'),
  settingsDayTime: $('settingsDayTime'),
  settingsDayStatus: $('settingsDayStatus'),
  btnEndDayTracker: $('btnEndDayTracker'),
  btnResetDayTime: $('btnResetDayTime'),

  btnSimWakeStart: $('btnSimWakeStart'),
  inpSimThreshold: $('inpSimThreshold'),
  btnSimSayNumber: $('btnSimSayNumber'),

  chk3DSpeed: $('chk3DSpeed'),
  rngSlopeThresh: $('rngSlopeThresh'),
  lblSlopeThresh: $('lblSlopeThresh'),
  chkKeepAwake: $('chkKeepAwake'),
  btnClearTrips: $('btnClearTrips'),
  savedTripsList: $('savedTripsList'),

  summaryModal: $('summaryModal'),
  sumMaxSpeed: $('sumMaxSpeed'),
  sumAvgSpeed: $('sumAvgSpeed'),
  sumDistance: $('sumDistance'),
  sumRunTime: $('sumRunTime'),
  sumRuns: $('sumRuns'),
  sumDayTime: $('sumDayTime'),
  btnSummarySave: $('btnSummarySave'),
  btnSummaryGpx: $('btnSummaryGpx'),
  btnSummaryClose: $('btnSummaryClose'),
};

// Runtime state
let sessionState = 'idle'; // 'idle' | 'recording' | 'paused'
let runElapsedSec = 0;
let lastFinishedSummary = null;
let wakeLockSentinel = null;

// 60fps smooth speedometer display state
let targetSpeedKmh = 0;
let displayedSpeedKmh = 0;
let lastAnimTs = performance.now();
let isPageHidden = false;

// Simulator state
let simRate = 1;
let simStepHz = 5;
let simSamples = [];
let simCursor = 0;
let simTimerId = null;
let gpsWatchId = null;
let voiceBannerTimeout = null;
let selectedDescentId = null;

// ---------------- Visual Effects & Charts ----------------

const snowfall = new GentleSnowfall(ui.snowCanvas, settings.theme);

const hudElevationChart = new ElevationProfileChart(ui.hudElevationCanvas, null, {
  compact: true,
  theme: settings.theme,
});

const fullElevationChart = new ElevationProfileChart(
  ui.elevationCanvas,
  (pt) => {
    if (!pt) {
      ui.inspSpeed.textContent = '—';
      ui.inspSlope.textContent = '—';
      ui.inspDist.textContent = '—';
      return;
    }
    ui.inspSpeed.textContent = `${pt.speedKmh.toFixed(2)} км/ч`;
    const sign = pt.slopePct > 0 ? '+' : '';
    ui.inspSlope.textContent = `${sign}${pt.slopePct.toFixed(1)}%`;
    ui.inspDist.textContent = `${(pt.distanceM / 1000).toFixed(2)} км`;
  },
  { compact: false, theme: settings.theme }
);

const trackMap = new FlatTrackMap(ui.trackCanvas, { theme: settings.theme });

// ---------------- Cold-Weather Pocket Battery Saver ----------------
// When iPhone screen is locked in jacket pocket, pause GPU animations (snowfall & canvas redraws)
// while native GPS + Barometer + Voice continue at 100% precision in the background!

document.addEventListener('visibilitychange', () => {
  isPageHidden = document.hidden;
  if (isPageHidden) {
    snowfall.stop();
  } else {
    snowfall.start();
    lastAnimTs = performance.now();
    displayedSpeedKmh = targetSpeedKmh;
    refreshAllUI();
  }
});

// ---------------- Screen Wake Lock (optional mount mode) ----------------

async function applyKeepAwake(shouldWake) {
  if (nativeBridge.isNative) {
    await nativeBridge.setKeepScreenOn(shouldWake);
    return;
  }
  if (!('wakeLock' in navigator)) return;
  try {
    if (shouldWake && !wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    } else if (!shouldWake && wakeLockSentinel) {
      await wakeLockSentinel.release();
      wakeLockSentinel = null;
    }
  } catch { /* ignore */ }
}

// ---------------- 60 FPS Smooth Speedometer Loop ----------------

function speedRenderLoop(now) {
  if (!isPageHidden) {
    const dt = Math.min(0.1, (now - lastAnimTs) / 1000);
    lastAnimTs = now;

    const alpha = 1 - Math.exp(-dt * 8.5);
    displayedSpeedKmh += (targetSpeedKmh - displayedSpeedKmh) * alpha;
    if (Math.abs(targetSpeedKmh - displayedSpeedKmh) < 0.005) {
      displayedSpeedKmh = targetSpeedKmh;
    }

    const fixed = Math.max(0, displayedSpeedKmh).toFixed(2);
    const [whole, frac] = fixed.split('.');
    if (ui.speedWhole.textContent !== whole) ui.speedWhole.textContent = whole;
    const fracStr = `.${frac}`;
    if (ui.speedFrac.textContent !== fracStr) ui.speedFrac.textContent = fracStr;
  }

  requestAnimationFrame(speedRenderLoop);
}
requestAnimationFrame(speedRenderLoop);

// ---------------- Theme Management ----------------

function applyTheme(themeName) {
  const th = themeName === 'sunset' ? 'sunset' : 'snow';
  settings.theme = th;
  saveSettings(settings);

  document.documentElement.setAttribute('data-theme', th);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', th === 'sunset' ? '#160D1E' : '#DCEFF9');

  ui.themeIcon.textContent = th === 'sunset' ? '🧊' : '🌅';
  ui.btnThemeToggle.title = th === 'sunset' ? 'Переключить на ледяную тему' : 'Переключить на закатную тему';

  document.querySelectorAll('#segTheme .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.themeChoice === th);
  });

  snowfall.setTheme(th);
  hudElevationChart.setTheme(th);
  fullElevationChart.setTheme(th);
  trackMap.setTheme(th);
}

// ---------------- Voice Engine ----------------

const voice = new SkiVoiceEngine({
  ttsEnabled: false,
  startThresholdKmh: settings.activityMode === 'walk' ? 3 : 30,
  stepKmh: settings.stepKmh,
  style: settings.style,
  nativeBridge,
  onSpoken: (text, kind) => showVoiceBanner(text, kind),
  onWakeStart: () => {
    const hintNum = settings.activityMode === 'walk' ? '3' : '30';
    showVoiceBanner(`🔔 Слушаю! Назовите число (например, «${hintNum}»)`, 'command');
  },
  onThresholdSet: (thresholdKmh) => {
    ui.lblArmedThreshold.textContent = String(thresholdKmh);
    ui.lblArmedStep.textContent = String(settings.stepKmh);
    ui.voiceArmedHint.classList.remove('hidden');

    if (sessionState !== 'recording') {
      startRecording('sprint');
    }
  },
  onListenState: (mode, statusText) => {
    ui.btnMicToggle.classList.remove('wake', 'awaiting');
    if (mode === 'wake') {
      ui.btnMicToggle.classList.add('wake');
      ui.micBtnLabel.textContent = 'Жду «Старт»';
    } else if (mode === 'awaiting_number') {
      ui.btnMicToggle.classList.add('awaiting');
      ui.micBtnLabel.textContent = 'Число…';
    } else {
      ui.micBtnLabel.textContent = 'Голос';
    }
    if (mode !== 'off' && statusText) {
      showVoiceBanner(statusText, mode === 'awaiting_number' ? 'command' : 'info');
    }
  },
});

function showVoiceBanner(text, kind = 'info') {
  const icons = { milestone: '🔊', command: '🔔', warning: '⚠️', info: '🎙' };
  ui.voiceBannerIcon.textContent = icons[kind] || '🔊';
  ui.voiceBannerText.textContent = text;
  ui.voiceBanner.className = `voice-banner ${kind}`;

  if (voiceBannerTimeout) clearTimeout(voiceBannerTimeout);
  voiceBannerTimeout = setTimeout(() => {
    ui.voiceBanner.classList.add('hidden');
  }, 4500);
}

// ---------------- Automatic Run & Daily Timers + Cold Crash Checkpoint ----------------

setInterval(() => {
  let changed = false;

  if (sessionState === 'recording') {
    runElapsedSec += 1;
    changed = true;

    // Crash-safe auto-checkpoint every 15s (protects data if iPhone shuts down on freezing slope)
    if (runElapsedSec % 15 === 0 && engine.points.length >= 8) {
      const snap = engine.getSnapshot();
      saveCrashCheckpoint({
        date: new Date().toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
        maxKmh: snap.maxSpeedKmh.toFixed(2),
        avgKmh: snap.avgSpeedKmh.toFixed(2),
        distanceKm: (snap.totalDistanceM / 1000).toFixed(2),
        runTime: formatDuration(runElapsedSec),
        runsCount: snap.descents.length,
        pointsCount: snap.pointsCount,
      });
    }
  }

  if (dayTracker.active) {
    dayTracker.elapsedSec += 1;
    if (dayTracker.elapsedSec % 5 === 0) saveDayTracker(dayTracker);
    changed = true;
  }

  if (changed && !isPageHidden) refreshTimersUI();
}, 1000);

function refreshTimersUI() {
  ui.valRunTime.textContent = formatDuration(runElapsedSec);
  ui.valDayTimeInline.textContent = formatDuration(dayTracker.elapsedSec);
  ui.settingsDayTime.textContent = formatDuration(dayTracker.elapsedSec, true);

  if (dayTracker.active) {
    ui.hdrDayChip.textContent = `За день: ${formatDuration(dayTracker.elapsedSec)}`;
    ui.settingsDayStatus.textContent = '● Трекер дня активен — считает до выключения';
    ui.btnEndDayTracker.textContent = 'Выключить трекер';
    ui.btnEndDayTracker.disabled = false;
  } else {
    ui.hdrDayChip.textContent =
      dayTracker.elapsedSec > 0
        ? `За день: ${formatDuration(dayTracker.elapsedSec)} (выкл.)`
        : 'Трекер дня: выкл.';
    ui.settingsDayStatus.textContent =
      dayTracker.elapsedSec > 0
        ? 'Трекер дня выключен'
        : 'Включится автоматически при нажатии «Старт»';
    ui.btnEndDayTracker.textContent = 'Трекер выключен';
    ui.btnEndDayTracker.disabled = true;
  }
}

// ---------------- Hold-to-Finish Perimeter Ring ----------------

let holdPerimeter = 520;
let holdRafId = null;
let holdStartMs = 0;
let isHoldingFinish = false;

function initHoldRect() {
  try {
    holdPerimeter = ui.holdProgressRect.getTotalLength() || 520;
  } catch {
    holdPerimeter = 520;
  }
  ui.holdProgressRect.style.strokeDasharray = `${holdPerimeter}`;
  ui.holdProgressRect.style.strokeDashoffset = `${holdPerimeter}`;
}

function setHoldProgress(progress) {
  const clamped = Math.max(0, Math.min(1, progress));
  ui.holdProgressRect.style.strokeDashoffset = `${holdPerimeter * (1 - clamped)}`;
  if (clamped > 0 && clamped < 1) {
    ui.holdLabelSub.textContent = `Удерживайте… ${Math.round(clamped * 100)}%`;
  } else {
    ui.holdLabelSub.textContent = 'Удерживайте';
  }
}

function startHoldFinish(e) {
  if (sessionState === 'idle') return;
  e.preventDefault();
  isHoldingFinish = true;
  holdStartMs = performance.now();
  ui.btnHoldFinish.classList.add('holding');
  nativeBridge.haptic('light');

  const tick = (now) => {
    if (!isHoldingFinish) return;
    const progress = (now - holdStartMs) / HOLD_DURATION_MS;
    setHoldProgress(progress);

    if (progress >= 1) {
      cancelHoldFinish();
      completeRunAndShowSummary();
      return;
    }
    holdRafId = requestAnimationFrame(tick);
  };
  holdRafId = requestAnimationFrame(tick);
}

function cancelHoldFinish() {
  isHoldingFinish = false;
  if (holdRafId !== null) {
    cancelAnimationFrame(holdRafId);
    holdRafId = null;
  }
  ui.btnHoldFinish.classList.remove('holding');
  setHoldProgress(0);
}

ui.btnHoldFinish.addEventListener('pointerdown', startHoldFinish);
ui.btnHoldFinish.addEventListener('pointerup', cancelHoldFinish);
ui.btnHoldFinish.addEventListener('pointerleave', cancelHoldFinish);
ui.btnHoldFinish.addEventListener('pointercancel', cancelHoldFinish);
ui.btnHoldFinish.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------- Session Control ----------------

function startRecording(scenario = 'sprint') {
  if (!dayTracker.active) {
    dayTracker.date = todayKey();
    dayTracker.active = true;
    saveDayTracker(dayTracker);
  }

  stopSensors();
  engine.reset();
  voice.resetRunState();
  saveCrashCheckpoint(null);
  selectedDescentId = null;
  runElapsedSec = 0;
  targetSpeedKmh = 0;
  displayedSpeedKmh = 0;
  sessionState = 'recording';

  if (settings.keepAwake) {
    applyKeepAwake(true);
  }
  nativeBridge.haptic('medium');

  updateControlsVisibility();
  refreshTimersUI();

  if (settings.source === 'simulator') {
    simStepHz = 5;
    simSamples =
      scenario === 'resort3'
        ? generateMultiPeakTrip(3, Date.now(), simStepHz)
        : generateQuickSprintRun(Date.now());
    simCursor = 0;
    scheduleSimTick();
  } else {
    startRealSensors();
  }

  refreshAllUI();
}

function togglePause() {
  if (sessionState === 'recording') {
    sessionState = 'paused';
    stopSensors();
    targetSpeedKmh = 0;
  } else if (sessionState === 'paused') {
    sessionState = 'recording';
    if (settings.source === 'simulator') scheduleSimTick();
    else startRealSensors();
  }
  nativeBridge.haptic('light');
  updateControlsVisibility();
}

function completeRunAndShowSummary() {
  stopSensors();
  applyKeepAwake(false);
  saveCrashCheckpoint(null);

  const finalRunSec = runElapsedSec;
  sessionState = 'idle';
  engine.descents = engine.detectDescentsAndPeaks();
  targetSpeedKmh = 0;
  saveDayTracker(dayTracker);

  nativeBridge.haptic('success');
  if (navigator.vibrate) {
    try { navigator.vibrate([40, 40, 80]); } catch { /* ignore */ }
  }
  voice.playChime('confirm');

  updateControlsVisibility();
  refreshTimersUI();
  refreshAllUI();

  const snap = engine.getSnapshot();
  lastFinishedSummary = {
    date: new Date().toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
    maxKmh: snap.maxSpeedKmh.toFixed(2),
    avgKmh: snap.avgSpeedKmh.toFixed(2),
    distanceKm: (snap.totalDistanceM / 1000).toFixed(2),
    runTime: formatDuration(finalRunSec),
    dayTime: formatDuration(dayTracker.elapsedSec),
    runsCount: snap.descents.length,
  };

  openSummaryModal(lastFinishedSummary);
}

function openSummaryModal(summary) {
  ui.sumMaxSpeed.textContent = `${summary.maxKmh} км/ч`;
  ui.sumAvgSpeed.textContent = `${summary.avgKmh} км/ч`;
  ui.sumDistance.textContent = `${summary.distanceKm} км`;
  ui.sumRunTime.textContent = summary.runTime;
  ui.sumRuns.textContent = String(summary.runsCount);
  ui.sumDayTime.textContent = summary.dayTime;
  ui.btnSummarySave.disabled = false;
  ui.btnSummarySave.textContent = 'Сохранить';
  ui.btnSummaryGpx.disabled = engine.points.length < 2;
  ui.summaryModal.classList.remove('hidden');
}

function closeSummaryModal() {
  ui.summaryModal.classList.add('hidden');
}

function resetTrip() {
  stopSensors();
  applyKeepAwake(false);
  saveCrashCheckpoint(null);
  cancelHoldFinish();
  sessionState = 'idle';
  runElapsedSec = 0;
  targetSpeedKmh = 0;
  displayedSpeedKmh = 0;
  simSamples = [];
  simCursor = 0;
  selectedDescentId = null;
  engine.reset();
  voice.resetRunState();
  fullElevationChart.highlightDescent(null);
  trackMap.resetView();
  updateControlsVisibility();
  refreshTimersUI();
  refreshAllUI();
}

function stopSensors() {
  if (simTimerId !== null) {
    clearTimeout(simTimerId);
    simTimerId = null;
  }
  if (nativeBridge.isNative) {
    nativeBridge.stopTracking();
  }
  if (gpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }
}

// ---------------- Simulator Runner (5 Hz) ----------------

function scheduleSimTick() {
  if (sessionState !== 'recording') return;
  const baseMs = Math.round(1000 / simStepHz);
  const intervalMs = Math.max(30, Math.round(baseMs / simRate));

  simTimerId = setTimeout(() => {
    if (sessionState !== 'recording') return;

    const batch = simRate >= 10 ? 3 : 1;
    for (let b = 0; b < batch; b++) {
      if (simCursor >= simSamples.length) {
        completeRunAndShowSummary();
        return;
      }
      const sample = simSamples[simCursor++];
      const pt = engine.addSample(sample);
      if (pt) {
        targetSpeedKmh = pt.speedKmh;
        voice.processTelemetry(engine.getSnapshot(), { isFastForward: simRate > 4 });
      }
    }

    if (!isPageHidden) refreshAllUI();
    scheduleSimTick();
  }, intervalMs);
}

function loadInstantPeaksDemo(numPeaks) {
  stopSensors();
  cancelHoldFinish();
  sessionState = 'idle';
  engine.reset();
  voice.resetRunState();
  selectedDescentId = null;

  const samples = generateMultiPeakTrip(numPeaks, Date.now() - 900 * 1000, 1);
  for (const s of samples) {
    engine.addSample(s);
  }
  engine.descents = engine.detectDescentsAndPeaks();
  targetSpeedKmh = 0;
  displayedSpeedKmh = 0;

  updateControlsVisibility();
  trackMap.resetView();
  refreshTimersUI();
  refreshAllUI();
}

// ---------------- Real Sensors (Native iPhone GPS+Barometer OR Web Geolocation) ----------------

async function startRealSensors() {
  if (nativeBridge.isNative) {
    const started = await nativeBridge.startTracking(
      (nativeSample) => {
        if (sessionState !== 'recording') return;
        const pt = engine.addSample({
          lat: nativeSample.lat,
          lon: nativeSample.lon,
          altitude: nativeSample.altitude ?? engine.currentAltitudeM,
          hasBarometer: Boolean(nativeSample.hasBarometer),
          timestamp: nativeSample.timestamp || Date.now(),
          dopplerSpeedMs:
            nativeSample.dopplerSpeedMs !== undefined && nativeSample.dopplerSpeedMs >= 0
              ? nativeSample.dopplerSpeedMs
              : null,
          speedAccuracyMs: nativeSample.speedAccuracyMs ?? null,
          accuracy: nativeSample.accuracy ?? 5,
          verticalAccuracy: nativeSample.verticalAccuracy ?? null,
          source: 'ios-native',
        });
        if (pt) {
          targetSpeedKmh = pt.speedKmh;
          voice.processTelemetry(engine.getSnapshot(), { isFastForward: false });
          if (!isPageHidden) refreshAllUI();
        }
      },
      (errMsg) => showVoiceBanner(errMsg, 'warning')
    );
    if (started) return;
  }

  // Browser Web Geolocation fallback
  if (!('geolocation' in navigator)) {
    showVoiceBanner('GPS недоступен в браузере. Используйте «Тест на ПК» в Настройках.', 'warning');
    return;
  }

  gpsWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (sessionState !== 'recording') return;
      const c = pos.coords;
      const sample = {
        lat: c.latitude,
        lon: c.longitude,
        altitude: c.altitude !== null ? c.altitude : engine.currentAltitudeM,
        hasBarometer: false,
        timestamp: pos.timestamp || Date.now(),
        dopplerSpeedMs: c.speed !== null && c.speed >= 0 ? c.speed : null,
        accuracy: c.accuracy || 8,
        verticalAccuracy: c.altitudeAccuracy ?? null,
        source: 'gps',
      };
      const pt = engine.addSample(sample);
      if (pt) {
        targetSpeedKmh = pt.speedKmh;
        voice.processTelemetry(engine.getSnapshot(), { isFastForward: false });
        if (!isPageHidden) refreshAllUI();
      }
    },
    (err) => {
      showVoiceBanner(`Ошибка GPS: ${err.message}`, 'warning');
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
  );
}

// ---------------- UI Updates ----------------

function updateControlsVisibility() {
  const isActive = sessionState === 'recording' || sessionState === 'paused';

  ui.activeRunTimeBar.classList.toggle('hidden', !isActive);
  ui.controlsIdle.classList.toggle('hidden', isActive);
  ui.controlsActive.classList.toggle('hidden', !isActive);

  if (sessionState === 'recording') {
    if (engine.isAutoPaused) {
      ui.recordingPill.textContent = '⏸ Авто-пауза';
      ui.recordingPill.className = 'rec-pill paused';
    } else {
      ui.recordingPill.textContent = '● Заезд';
      ui.recordingPill.className = 'rec-pill active';
    }
    ui.btnPause.textContent = '⏸ Пауза';
    ui.btnPause.classList.remove('paused');
  } else if (sessionState === 'paused') {
    ui.recordingPill.textContent = 'Пауза';
    ui.recordingPill.className = 'rec-pill paused';
    ui.btnPause.textContent = '▶ Далее';
    ui.btnPause.classList.add('paused');
  } else {
    ui.recordingPill.textContent = engine.points.length > 0 ? 'Завершено' : 'Ожидание';
    ui.recordingPill.className = 'rec-pill idle';
  }
}

function refreshAllUI() {
  const snap = engine.getSnapshot();

  // Reflect live auto-pause badge if recording
  if (sessionState === 'recording') {
    if (snap.isAutoPaused) {
      ui.recordingPill.textContent = '⏸ Стоянка';
      ui.recordingPill.className = 'rec-pill paused';
    } else {
      ui.recordingPill.textContent = '● Заезд';
      ui.recordingPill.className = 'rec-pill active';
    }
  }

  const deg = Math.abs(snap.currentSlopeDeg).toFixed(1);
  if (snap.currentTerrain === 'downhill') {
    ui.terrainPill.textContent = `↘ Спуск · −${deg}°`;
    ui.terrainPill.className = 'terrain-pill downhill';
    ui.heroCard.className = 'hero-card terrain-downhill';
  } else if (snap.currentTerrain === 'uphill') {
    ui.terrainPill.textContent = `↗ Подъём · +${deg}°`;
    ui.terrainPill.className = 'terrain-pill uphill';
    ui.heroCard.className = 'hero-card terrain-uphill';
  } else {
    ui.terrainPill.textContent = `→ Ровно · ${deg}°`;
    ui.terrainPill.className = 'terrain-pill flat';
    ui.heroCard.className = 'hero-card terrain-flat';
  }

  ui.valMaxSpeed.textContent = snap.maxSpeedKmh.toFixed(2);
  ui.valAvgSpeed.textContent = snap.avgSpeedKmh.toFixed(2);
  ui.subAvgDescent.textContent = `Спуск: ${snap.avgDescentSpeedKmh.toFixed(1)}`;
  ui.valDistance.textContent = (snap.totalDistanceM / 1000).toFixed(2);

  ui.hudRunsBadge.textContent = `${snap.descents.length} ${pluralRuns(snap.descents.length)}`;

  const flatDistM = Math.max(0, snap.totalDistanceM - snap.descentDistanceM - snap.ascentDistanceM);
  ui.tstatDown.textContent = `${(snap.descentDistanceM / 1000).toFixed(2)} км`;
  ui.tstatUp.textContent = `${(snap.ascentDistanceM / 1000).toFixed(2)} км`;
  ui.tstatFlat.textContent = `${(flatDistM / 1000).toFixed(2)} км`;

  hudElevationChart.setData(engine.points, snap.descents);
  fullElevationChart.setData(engine.points, snap.descents);
  trackMap.setData(engine.points, snap.descents);

  renderDescentsList(snap.descents);
}

function renderDescentsList(descents) {
  ui.descentsCountBadge.textContent = `${descents.length} ${pluralRuns(descents.length)}`;
  if (!descents || descents.length === 0) {
    ui.descentsList.innerHTML =
      '<div class="empty-note">Нажмите «СТАРТ» или выберите «🏔 3 горы» / «🌊 10 гор», чтобы увидеть все спуски и их рекорды.</div>';
    return;
  }

  ui.descentsList.innerHTML = descents
    .map((d) => {
      const classes = [
        'descent-item',
        d.isGlobalMax ? 'global-max' : '',
        d.id === selectedDescentId ? 'selected' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const crown = d.isGlobalMax ? '🏆 ' : '';
      return `
        <div class="${classes}" data-descent-id="${d.id}">
          <div class="descent-left">
            <div class="descent-name">${crown}Спуск #${d.id}</div>
            <div class="descent-meta">
              ${(d.distanceM / 1000).toFixed(2)} км · ср. ${d.avgSpeedKmh.toFixed(1)} км/ч
            </div>
          </div>
          <div class="descent-right">
            <div class="descent-max-val">${d.maxSpeedKmh.toFixed(2)}</div>
            <div class="descent-max-lbl">MAX км/ч</div>
          </div>
        </div>
      `;
    })
    .join('');

  ui.descentsList.querySelectorAll('.descent-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = Number(el.dataset.descentId);
      selectedDescentId = selectedDescentId === id ? null : id;
      fullElevationChart.highlightDescent(selectedDescentId);
      renderDescentsList(engine.descents);
    });
  });
}

function renderSavedTrips() {
  const trips = loadSavedTrips();
  if (trips.length === 0) {
    ui.savedTripsList.innerHTML = '<div class="empty-note">Пока нет сохранённых заездов.</div>';
    return;
  }
  ui.savedTripsList.innerHTML = trips
    .map(
      (t) => `
      <div class="saved-trip-row">
        <div>
          <strong>${t.date}</strong>
          <div style="color: var(--text-secondary); font-size: 11px;">
            ${t.distanceKm} км · ср. ${t.avgKmh} км/ч · ${t.runTime} · ${t.runsCount} ${pluralRuns(t.runsCount)}
          </div>
        </div>
        <strong style="color: var(--gold); font-variant-numeric: tabular-nums;">${t.maxKmh} км/ч</strong>
      </div>
    `
    )
    .join('');
}

// ---------------- Navigation & Event Wiring ----------------

function switchToTab(tabName) {
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  requestAnimationFrame(() => {
    hudElevationChart.render();
    fullElevationChart.render();
    trackMap.render();
  });
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchToTab(btn.dataset.tab));
});
ui.btnOpenElevationTab.addEventListener('click', () => switchToTab('elevation'));

ui.btnThemeToggle.addEventListener('click', () => {
  applyTheme(settings.theme === 'snow' ? 'sunset' : 'snow');
});
document.querySelectorAll('#segTheme .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => applyTheme(btn.dataset.themeChoice));
});

ui.btnToggleWide.addEventListener('click', () => {
  const wide = ui.appShell.classList.toggle('wide-mode');
  ui.btnToggleWide.textContent = wide ? 'Формат iPhone 14 Plus' : 'Развернуть на весь экран';
  requestAnimationFrame(() => {
    hudElevationChart.render();
    fullElevationChart.render();
    trackMap.render();
  });
});

ui.btnStart.addEventListener('click', () => startRecording('sprint'));
ui.btnPause.addEventListener('click', togglePause);
ui.btnReset.addEventListener('click', resetTrip);

// Summary modal actions (Save + GPX Export + Close)
ui.btnSummarySave.addEventListener('click', () => {
  if (!lastFinishedSummary) return;
  const trips = loadSavedTrips();
  trips.unshift(lastFinishedSummary);
  saveTripsList(trips);
  renderSavedTrips();
  ui.btnSummarySave.textContent = '✓ Сохранено';
  ui.btnSummarySave.disabled = true;
});

ui.btnSummaryGpx.addEventListener('click', () => {
  if (triggerGpxDownload(engine.points, lastFinishedSummary || {})) {
    showVoiceBanner('GPX-трек выгружен', 'command');
  }
});

ui.btnSummaryClose.addEventListener('click', closeSummaryModal);
ui.summaryModal.addEventListener('click', (e) => {
  if (e.target === ui.summaryModal) closeSummaryModal();
});

// Voice mic toggle
ui.btnMicToggle.addEventListener('click', () => {
  if (voice.isListening) voice.stopListening();
  else voice.startListening();
});

// PC Test bar
document.querySelectorAll('[data-sim-rate]').forEach((btn) => {
  btn.addEventListener('click', () => {
    simRate = Number(btn.dataset.simRate);
    document.querySelectorAll('[data-sim-rate]').forEach((b) => b.classList.toggle('active', b === btn));
  });
});
ui.btnTest3Peaks.addEventListener('click', () => loadInstantPeaksDemo(3));
ui.btnTest10Peaks.addEventListener('click', () => loadInstantPeaksDemo(10));
ui.btnRunLive3Peaks.addEventListener('click', () => startRecording('resort3'));

// 2D Map controls
ui.btnZoomIn.addEventListener('click', () => trackMap.zoomBy(1.35));
ui.btnZoomOut.addEventListener('click', () => trackMap.zoomBy(1 / 1.35));
ui.btnZoomFit.addEventListener('click', () => trackMap.resetView());
ui.chkMapPeaks.addEventListener('change', () => trackMap.setShowPeakBadges(ui.chkMapPeaks.checked));

// Day tracker controls
ui.btnEndDayTracker.addEventListener('click', () => {
  dayTracker.active = false;
  saveDayTracker(dayTracker);
  refreshTimersUI();
  showVoiceBanner('Трекер дня выключен', 'info');
});

ui.btnResetDayTime.addEventListener('click', () => {
  dayTracker.active = false;
  dayTracker.elapsedSec = 0;
  dayTracker.date = todayKey();
  saveDayTracker(dayTracker);
  refreshTimersUI();
  showVoiceBanner('Счётчик дня сброшен', 'info');
});

// Voice test buttons in Settings
ui.btnSimWakeStart.addEventListener('click', () => voice.handleVoiceInput('старт'));
ui.btnSimSayNumber.addEventListener('click', () => {
  const num = Number(ui.inpSimThreshold.value) || 30;
  if (!voice.awaitingNumber) voice.handleVoiceInput(`старт ${num}`);
  else voice.handleVoiceInput(String(num));
});

// Settings controls
function syncSettingsUI() {
  ui.pcTestBar.style.display = settings.source === 'simulator' ? 'block' : 'none';

  document.querySelectorAll('#segActivity .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.activity === settings.activityMode);
  });
  ui.lblActivityDesc.textContent =
    settings.activityMode === 'walk'
      ? 'Пеший тест: ловит горки и лестницы от 2 м перепада, чувствителен к шагу от 0.6 км/ч (можно сказать «Старт» → «3» с шагом +1 км/ч).'
      : 'Лыжи / Сноуборд: отсекает дрейф GPS в очередях, считает спуски от 15 м перепада высоты и защищает MAX от радиопомех.';

  document.querySelectorAll('#segSource .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.source === settings.source);
  });
  document.querySelectorAll('#segStep .mini-seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.step) === settings.stepKmh);
  });
  document.querySelectorAll('#segStyle .mini-seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.style === settings.style);
  });

  ui.chk3DSpeed.checked = settings.use3DSpeed;
  ui.rngSlopeThresh.value = settings.slopeThresholdPct;
  ui.lblSlopeThresh.textContent = `±${settings.slopeThresholdPct.toFixed(1)}% (ниже — белая линия)`;
  ui.chkKeepAwake.checked = Boolean(settings.keepAwake);
}

// Activity Profile Switcher (Ski/Snowboard vs Walk Test)
document.querySelectorAll('#segActivity .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.activity === 'walk' ? 'walk' : 'ski';
    settings.activityMode = mode;
    engine.setActivityMode(mode);
    settings.slopeThresholdPct = engine.options.slopeThresholdPct;

    // Suggest sensible voice step & test input default for each mode
    if (mode === 'walk') {
      settings.stepKmh = 1;
      ui.inpSimThreshold.value = '3';
    } else if (settings.stepKmh === 1) {
      settings.stepKmh = 5;
      ui.inpSimThreshold.value = '30';
    }
    voice.updateOptions({ stepKmh: settings.stepKmh });
    ui.lblArmedStep.textContent = String(settings.stepKmh);

    saveSettings(settings);
    syncSettingsUI();
    refreshAllUI();
  });
});

document.querySelectorAll('#segSource .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.source = btn.dataset.source;
    saveSettings(settings);
    syncSettingsUI();
  });
});

document.querySelectorAll('#segStep .mini-seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.stepKmh = Number(btn.dataset.step);
    voice.updateOptions({ stepKmh: settings.stepKmh });
    ui.lblArmedStep.textContent = String(settings.stepKmh);
    saveSettings(settings);
    syncSettingsUI();
  });
});

document.querySelectorAll('#segStyle .mini-seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.style = btn.dataset.style;
    voice.updateOptions({ style: settings.style });
    saveSettings(settings);
    syncSettingsUI();
  });
});

ui.chk3DSpeed.addEventListener('change', () => {
  settings.use3DSpeed = ui.chk3DSpeed.checked;
  engine.updateOptions({ use3DSpeed: settings.use3DSpeed });
  saveSettings(settings);
  refreshAllUI();
});

ui.rngSlopeThresh.addEventListener('input', () => {
  settings.slopeThresholdPct = Number(ui.rngSlopeThresh.value);
  engine.updateOptions({ slopeThresholdPct: settings.slopeThresholdPct });
  saveSettings(settings);
  syncSettingsUI();
  refreshAllUI();
});

ui.chkKeepAwake.addEventListener('change', () => {
  settings.keepAwake = ui.chkKeepAwake.checked;
  saveSettings(settings);
  if (sessionState === 'recording') {
    applyKeepAwake(settings.keepAwake);
  }
});

ui.btnClearTrips.addEventListener('click', () => {
  saveTripsList([]);
  renderSavedTrips();
});

window.addEventListener('resize', () => {
  hudElevationChart.render();
  fullElevationChart.render();
  trackMap.render();
});

// Boot
initHoldRect();
applyTheme(settings.theme);
syncSettingsUI();
updateControlsVisibility();
refreshTimersUI();

const recovered = recoverCrashCheckpointIfAny();
renderSavedTrips();
refreshAllUI();
if (recovered) {
  showVoiceBanner(`Восстановлен незавершённый заезд (${recovered.distanceKm} км)`, 'command');
}
