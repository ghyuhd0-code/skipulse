/**
 * SkiPulse Pro Main Application Controller
 * - Skill-inspired Profile Screen over Alpine Glass:
 *     - Big centered circular avatar + crossed-skis emblem
 *     - Top-right Light/Dark (☀️/🌙) sliding theme switch (main header hidden on Profile tab)
 *     - 3 Counters under Nickname: Friends | Consecutive Login Days | Respect Rating (★)
 *     - Season Overall Statistics Card ("СЕЗОН" ribbon: Max Speed, Total Time, Distance)
 *     - 3 Dedicated Sub-Screens: Друзья | Редактирование профиля | Настройки
 * - Respect Rating with Speed Multipliers (x1..x15 per km) + Run Summary Earned Badge
 */

import { SkiTelemetryEngine } from './physics.js';
import { SkiVoiceEngine } from './voice.js';
import { SkiNativeBridge } from './native-bridge.js';
import {
  SkiSocialService,
  normalizeNick,
  getRespectMultiplier,
  computeRunRespectPoints,
  computeTotalRespectFromTrips,
} from './social.js';
import {
  AVATAR_MALE,
  AVATAR_FEMALE,
  isCustomPhotoAvatar,
  normalizeAvatarValue,
  renderAvatarHTML,
  processUploadedAvatarFile,
} from './avatars.js';
import { LiveGpsMap } from './gps-map.js';
import { triggerGpxDownload } from './gpx.js';
import { ElevationProfileChart } from './elevation-chart.js';
import { FlatTrackMap } from './track-map.js';
import { GentleSnowfall } from './snowfall.js';
import { generateMultiPeakTrip, generateQuickSprintRun } from './simulator.js';

const STORAGE_PROFILE_KEY = 'skipulse_profile_v2';
const STORAGE_SETTINGS_KEY = 'skipulse_settings_v5';
const STORAGE_TRIPS_KEY = 'skipulse_trips_v1';
const STORAGE_CHECKPOINT_KEY = 'skipulse_crash_checkpoint_v1';
const STORAGE_STREAK_KEY = 'skipulse_login_streak_v1';
const HOLD_DURATION_MS = 1300;

const LEVEL_LABELS = {
  beginner: 'Начинающий',
  amateur: 'Любитель',
  pro: 'Профессионал',
};

const nativeBridge = new SkiNativeBridge();
const social = new SkiSocialService();

const defaultSettings = {
  theme: 'snow',
  source: nativeBridge.isMobileApp ? 'gps' : 'simulator',
  stepKmh: 5,
  style: 'short',
  use3DSpeed: true,
  slopeThresholdPct: 3.0,
  keepAwake: false,
};

function formatDateYMD(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Tracks consecutive calendar days the user has opened SkiPulse.
 */
function updateAndGetLoginStreak() {
  try {
    const now = new Date();
    const today = formatDateYMD(now);
    const yestDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterday = formatDateYMD(yestDate);

    const raw = JSON.parse(localStorage.getItem(STORAGE_STREAK_KEY) || 'null');
    let streak = 1;
    if (raw && raw.lastDate) {
      if (raw.lastDate === today) {
        streak = Math.max(1, Number(raw.streak) || 1);
      } else if (raw.lastDate === yesterday) {
        streak = Math.max(1, Number(raw.streak) || 1) + 1;
      } else {
        streak = 1;
      }
    }
    localStorage.setItem(STORAGE_STREAK_KEY, JSON.stringify({ lastDate: today, streak }));
    return streak;
  } catch {
    return 1;
  }
}

function pluralDaysStreak(n) {
  if (n % 10 === 1 && n % 100 !== 11) return 'день подряд';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'дня подряд';
  return 'дней подряд';
}

function pluralFriends(n) {
  if (n % 10 === 1 && n % 100 !== 11) return 'друг';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'друга';
  return 'друзей';
}

function pluralRuns(n) {
  if (n % 10 === 1 && n % 100 !== 11) return 'спуск';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'спуска';
  return 'спусков';
}

function pluralRides(n) {
  if (n % 10 === 1 && n % 100 !== 11) return 'заезд';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'заезда';
  return 'заездов';
}

function getFriendRespectScore(f) {
  const explicit = Number(f?.respect_score);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);
  if (Array.isArray(f?.recent_runs) && f.recent_runs.length > 0) {
    return computeTotalRespectFromTrips(f.recent_runs);
  }
  return computeRunRespectPoints(f?.total_dist_km || 0, f?.max_speed_kmh || 0);
}

function loadProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed) {
      parsed.avatar = normalizeAvatarValue(parsed.avatar);
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveProfile(profile) {
  try {
    localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
  } catch { /* ignore */ }
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return { ...defaultSettings };
    return { ...defaultSettings, ...JSON.parse(raw) };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(s) {
  try {
    localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(s));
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

function compactTrackForStorage(points, descents, maxPts = 240) {
  if (!points || points.length < 2) return { trackPts: [], trackDescents: [] };
  const step = Math.max(1, Math.ceil(points.length / maxPts));
  const trackPts = [];
  for (let i = 0; i < points.length; i += step) {
    const p = points[i];
    trackPts.push({
      lat: Number(p.lat.toFixed(6)),
      lon: Number(p.lon.toFixed(6)),
      x: Number(p.x.toFixed(1)),
      y: Number(p.y.toFixed(1)),
      altitude: Number((p.altitude || 0).toFixed(1)),
      distanceM: Number(p.distanceM.toFixed(1)),
      speedKmh: Number(p.speedKmh.toFixed(2)),
      terrain: p.terrain,
    });
  }
  const lastOrig = points[points.length - 1];
  if (trackPts[trackPts.length - 1].distanceM !== Number(lastOrig.distanceM.toFixed(1))) {
    trackPts.push({
      lat: Number(lastOrig.lat.toFixed(6)),
      lon: Number(lastOrig.lon.toFixed(6)),
      x: Number(lastOrig.x.toFixed(1)),
      y: Number(lastOrig.y.toFixed(1)),
      altitude: Number((lastOrig.altitude || 0).toFixed(1)),
      distanceM: Number(lastOrig.distanceM.toFixed(1)),
      speedKmh: Number(lastOrig.speedKmh.toFixed(2)),
      terrain: lastOrig.terrain,
    });
  }

  const trackDescents = (descents || []).map((d) => ({
    id: d.id,
    maxSpeedKmh: d.maxSpeedKmh,
    isGlobalMax: Boolean(d.isGlobalMax),
    maxPoint: d.maxPoint
      ? {
          lat: Number(d.maxPoint.lat.toFixed(6)),
          lon: Number(d.maxPoint.lon.toFixed(6)),
          x: Number(d.maxPoint.x.toFixed(1)),
          y: Number(d.maxPoint.y.toFixed(1)),
          distanceM: Number(d.maxPoint.distanceM.toFixed(1)),
          altitude: Number((d.maxPoint.altitude || 0).toFixed(1)),
        }
      : null,
  }));

  return { trackPts, trackDescents };
}

function saveTripsList(trips) {
  try {
    const trimmed = trips.slice(0, 80).map((t, idx) => {
      if (idx >= 20 && t.trackPts) {
        const copy = { ...t };
        delete copy.trackPts;
        delete copy.trackDescents;
        return copy;
      }
      return t;
    });
    localStorage.setItem(STORAGE_TRIPS_KEY, JSON.stringify(trimmed));
  } catch { /* ignore */ }
}

function saveCrashCheckpoint(summary) {
  try {
    if (!summary) localStorage.removeItem(STORAGE_CHECKPOINT_KEY);
    else localStorage.setItem(STORAGE_CHECKPOINT_KEY, JSON.stringify(summary));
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
      trips.unshift({ ...data, date: `${data.date} (авто)` });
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

function parseDurationToSec(str) {
  if (!str) return 0;
  const parts = String(str).split(':').map((n) => parseInt(n, 10) || 0);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function buildRunRoastQuote(maxKmh, profile) {
  const nick = profile?.nickname || 'Райдер';
  const lvl = profile?.level;

  if (lvl === 'pro' && maxKmh < 20) {
    return `@${nick}, в профиле написано «Профессионал», а скатился как бабуля за хлебом!`;
  }
  if (lvl === 'beginner' && maxKmh >= 50) {
    return `@${nick}, какой же ты «Начинающий»?! Скромняга на ракете!`;
  }

  if (maxKmh < 10) {
    return 'Сегодня вы ехали со скоростью осторожной бабули по гололёду у поликлиники.';
  }
  if (maxKmh < 20) {
    return 'Скорость сонного пингвина. Склон даже не понял, что по нему кто-то съехал.';
  }
  if (maxKmh < 30) {
    return 'Даже упавшая с ёлки шишка катится вниз по склону чуть бодрее.';
  }
  if (maxKmh < 40) {
    return 'Неплохая разминка! В следующем заезде попробуй наконец снять с ручника.';
  }
  if (maxKmh < 55) {
    return 'Красиво прошёл! Канты работают, снег летит как надо.';
  }
  if (maxKmh < 70) {
    return 'Чистый адреналин! Режешь склон как по рельсам — красавчик!';
  }
  if (maxKmh < 85) {
    return 'Режим истребителя! На таком ходу снег под скользяком начинает плавиться.';
  }
  return 'Абсолютный космос! Спасатели на склоне только что уронили рации.';
}

// ---------------- Init ----------------

let userProfile = loadProfile();
const settings = loadSettings();
let currentStreakDays = updateAndGetLoginStreak();

const engine = new SkiTelemetryEngine({
  use3DSpeed: settings.use3DSpeed,
  slopeThresholdPct: settings.slopeThresholdPct,
});

const $ = (id) => document.getElementById(id);

const ui = {
  appShell: $('appShell'),
  appMain: document.querySelector('.app-main'),
  snowCanvas: $('snowCanvas'),
  btnToggleWide: $('btnToggleWide'),
  btnMicToggle: $('btnMicToggle'),
  micBtnLabel: $('micBtnLabel'),
  btnOpenProfile: $('btnOpenProfile'),
  hdrProfileAvatar: $('hdrProfileAvatar'),
  hdrProfileName: $('hdrProfileName'),
  hdrFriendBadge: $('hdrFriendBadge'),

  navProfileAvatar: $('navProfileAvatar'),
  navFriendBadge: $('navFriendBadge'),

  btnQuickAddFriend: $('btnQuickAddFriend'),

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
  btnPause: $('btnPause'),
  btnHoldFinish: $('btnHoldFinish'),
  holdProgressRect: $('holdProgressRect'),
  holdLabelMain: $('holdLabelMain'),
  holdLabelSub: $('holdLabelSub'),

  hudRunsBadge: $('hudRunsBadge'),
  hudElevationCanvas: $('hudElevationCanvas'),

  pcTestBar: $('pcTestBar'),
  btnTest3Peaks: $('btnTest3Peaks'),
  btnTest10Peaks: $('btnTest10Peaks'),
  btnRunLive3Peaks: $('btnRunLive3Peaks'),

  // Track Tab + Distance Measure
  trackSourceSub: $('trackSourceSub'),
  btnToggleMeasure: $('btnToggleMeasure'),
  measureHintBanner: $('measureHintBanner'),
  measureHintIcon: $('measureHintIcon'),
  measureHintText: $('measureHintText'),
  measureResultSheet: $('measureResultSheet'),
  measureDistMain: $('measureDistMain'),
  measureDistSub: $('measureDistSub'),
  btnMeasureReset: $('btnMeasureReset'),
  btnMeasureClose: $('btnMeasureClose'),

  gpsMapWrap: $('gpsMapWrap'),
  gpsMapContainer: $('gpsMapContainer'),
  btnLocateMe: $('btnLocateMe'),
  btnGpsFitTrack: $('btnGpsFitTrack'),
  schemeMapWrap: $('schemeMapWrap'),
  trackCanvas: $('trackCanvas'),
  btnZoomIn: $('btnZoomIn'),
  btnZoomOut: $('btnZoomOut'),
  btnZoomFit: $('btnZoomFit'),
  chkMapPeaks: $('chkMapPeaks'),
  tstatDown: $('tstatDown'),
  tstatUp: $('tstatUp'),
  tstatFlat: $('tstatFlat'),

  // Runs & Cumulative Totals
  totalsRunsCount: $('totalsRunsCount'),
  totAllTime: $('totAllTime'),
  totAllDist: $('totAllDist'),
  totAllMax: $('totAllMax'),
  btnClearTrips: $('btnClearTrips'),
  savedTripsList: $('savedTripsList'),

  // Profile Hub & Sub-Pages
  profileViewMain: $('profileViewMain'),
  profileViewFriends: $('profileViewFriends'),
  profileViewEdit: $('profileViewEdit'),
  profileViewSettings: $('profileViewSettings'),

  btnThemeSwitch: $('btnThemeSwitch'),
  accAvatarBig: $('accAvatarBig'),
  accNameBig: $('accNameBig'),
  accLevelBadge: $('accLevelBadge'),
  btnCounterFriends: $('btnCounterFriends'),
  profStatFriends: $('profStatFriends'),
  profStatFriendsLbl: $('profStatFriendsLbl'),
  profStatStreak: $('profStatStreak'),
  profStatStreakLbl: $('profStatStreakLbl'),
  profStatRespect: $('profStatRespect'),

  seasonRunsSub: $('seasonRunsSub'),
  accStatMax: $('accStatMax'),
  accStatTime: $('accStatTime'),
  accStatDist: $('accStatDist'),

  menuBtnFriends: $('menuBtnFriends'),
  profMenuFriendBadge: $('profMenuFriendBadge'),
  menuBtnEditProfile: $('menuBtnEditProfile'),
  menuBtnSettings: $('menuBtnSettings'),

  // Friends Sub-Screen
  btnBackFromFriends: $('btnBackFromFriends'),
  btnRefreshFriends: $('btnRefreshFriends'),
  incomingRequestsBox: $('incomingRequestsBox'),
  incomingCountNum: $('incomingCountNum'),
  incomingList: $('incomingList'),
  inpFriendNick: $('inpFriendNick'),
  btnSendFriendReq: $('btnSendFriendReq'),
  friendStatusMsg: $('friendStatusMsg'),
  friendsSubCountBadge: $('friendsSubCountBadge'),
  friendsList: $('friendsList'),

  // Edit Profile Sub-Screen
  btnBackFromEdit: $('btnBackFromEdit'),
  editLiveAvatarPreview: $('editLiveAvatarPreview'),
  editPickMale: $('editPickMale'),
  editPickFemale: $('editPickFemale'),
  editPickCustomPhoto: $('editPickCustomPhoto'),
  editPrevMaleSvg: $('editPrevMaleSvg'),
  editPrevFemaleSvg: $('editPrevFemaleSvg'),
  editPrevCustomThumb: $('editPrevCustomThumb'),
  editLblCustomPhoto: $('editLblCustomPhoto'),
  inpEditAvatarFile: $('inpEditAvatarFile'),
  inpEditNick: $('inpEditNick'),
  editNickError: $('editNickError'),
  btnSaveEditSubpage: $('btnSaveEditSubpage'),
  editSavedToast: $('editSavedToast'),

  // Settings Sub-Screen
  btnBackFromSettings: $('btnBackFromSettings'),
  cloudSetupSummary: $('cloudSetupSummary'),
  inpSbUrl: $('inpSbUrl'),
  inpSbKey: $('inpSbKey'),
  btnSaveSbConfig: $('btnSaveSbConfig'),
  sbStatusMsg: $('sbStatusMsg'),

  btnSimWakeStart: $('btnSimWakeStart'),
  inpSimThreshold: $('inpSimThreshold'),
  btnSimSayNumber: $('btnSimSayNumber'),

  chk3DSpeed: $('chk3DSpeed'),
  rngSlopeThresh: $('rngSlopeThresh'),
  lblSlopeThresh: $('lblSlopeThresh'),
  chkKeepAwake: $('chkKeepAwake'),

  // Run Summary Modal
  summaryModal: $('summaryModal'),
  summaryRoastText: $('summaryRoastText'),
  sumRespectBanner: $('sumRespectBanner'),
  sumRespectPts: $('sumRespectPts'),
  sumRespectMult: $('sumRespectMult'),
  sumMaxSpeed: $('sumMaxSpeed'),
  sumAvgSpeed: $('sumAvgSpeed'),
  sumDistance: $('sumDistance'),
  sumRunTime: $('sumRunTime'),
  sumRuns: $('sumRuns'),
  btnSummaryGpx: $('btnSummaryGpx'),
  btnSummaryClose: $('btnSummaryClose'),

  // Friend Stats Modal
  friendStatsModal: $('friendStatsModal'),
  frModalAvatar: $('frModalAvatar'),
  frModalNick: $('frModalNick'),
  frModalLevel: $('frModalLevel'),
  frModalTime: $('frModalTime'),
  frModalDist: $('frModalDist'),
  frModalMax: $('frModalMax'),
  frModalRespect: $('frModalRespect'),
  frModalRunsCount: $('frModalRunsCount'),
  frModalRunsList: $('frModalRunsList'),
  btnCloseFriendModal: $('btnCloseFriendModal'),
  btnFriendModalDone: $('btnFriendModalDone'),

  // First-Launch Registration Overlay
  onboardingOverlay: $('onboardingOverlay'),
  onboardTitle: $('onboardTitle'),
  btnPickMale: $('btnPickMale'),
  btnPickFemale: $('btnPickFemale'),
  btnPickCustomPhoto: $('btnPickCustomPhoto'),
  prevMaleSvg: $('prevMaleSvg'),
  prevFemaleSvg: $('prevFemaleSvg'),
  prevCustomThumb: $('prevCustomThumb'),
  lblCustomPhoto: $('lblCustomPhoto'),
  inpAvatarFile: $('inpAvatarFile'),
  inpProfileName: $('inpProfileName'),
  nickErrorMsg: $('nickErrorMsg'),
  btnSaveProfile: $('btnSaveProfile'),
};

// Runtime state
let currentTab = 'hud';
let currentProfSubview = 'main'; // 'main' | 'friends' | 'edit' | 'settings'
let sessionState = 'idle';
let runElapsedSec = 0;
let lastFinishedSummary = null;
let lastFinishedPoints = [];
let wakeLockSentinel = null;

let persistedTrack = { points: [], descents: [], label: '' };

const measureState = {
  active: false,
  idxA: null,
  idxB: null,
  calcTimer: null,
};

let targetSpeedKmh = 0;
let displayedSpeedKmh = 0;
let lastAnimTs = performance.now();
let isPageHidden = false;

let simRate = 1;
let simStepHz = 5;
let simSamples = [];
let simCursor = 0;
let simTimerId = null;
let gpsWatchId = null;
let voiceBannerTimeout = null;
let trackViewMode = 'gpsmap';

// Onboarding state
let draftAvatar = AVATAR_MALE;
let draftCustomPhoto = null;
let draftLevel = 'amateur';

// Edit Sub-Page state
let editDraftAvatar = AVATAR_MALE;
let editDraftCustomPhoto = null;
let editDraftLevel = 'amateur';

let cachedFriends = [];

// Populate static cartoon helmet previews
ui.prevMaleSvg.innerHTML = renderAvatarHTML(AVATAR_MALE);
ui.prevFemaleSvg.innerHTML = renderAvatarHTML(AVATAR_FEMALE);
ui.editPrevMaleSvg.innerHTML = renderAvatarHTML(AVATAR_MALE);
ui.editPrevFemaleSvg.innerHTML = renderAvatarHTML(AVATAR_FEMALE);

// ---------------- Visual Effects, Charts & Maps ----------------

const snowfall = new GentleSnowfall(ui.snowCanvas, settings.theme);

const hudElevationChart = new ElevationProfileChart(ui.hudElevationCanvas, null, {
  compact: true,
  theme: settings.theme,
});

const trackMap = new FlatTrackMap(ui.trackCanvas, {
  theme: settings.theme,
  onPickPoint: (idx) => handleTrackPointPicked(idx),
});

const liveGpsMap = new LiveGpsMap(ui.gpsMapContainer, {
  onPickPoint: (idx) => handleTrackPointPicked(idx),
});

// ---------------- Profile Sub-Screen Navigation ----------------

function openProfileSubview(viewName) {
  currentProfSubview = viewName;
  ui.profileViewMain.classList.toggle('active', viewName === 'main');
  ui.profileViewFriends.classList.toggle('active', viewName === 'friends');
  ui.profileViewEdit.classList.toggle('active', viewName === 'edit');
  ui.profileViewSettings.classList.toggle('active', viewName === 'settings');

  if (ui.appMain) ui.appMain.scrollTop = 0;

  if (viewName === 'edit') {
    populateEditSubpageFromProfile();
  } else if (viewName === 'friends') {
    refreshSocialUI();
  }
}

ui.menuBtnFriends.addEventListener('click', () => openProfileSubview('friends'));
ui.btnCounterFriends.addEventListener('click', () => openProfileSubview('friends'));
ui.menuBtnEditProfile.addEventListener('click', () => openProfileSubview('edit'));
ui.accAvatarBig.addEventListener('click', () => openProfileSubview('edit'));
ui.menuBtnSettings.addEventListener('click', () => openProfileSubview('settings'));

ui.btnBackFromFriends.addEventListener('click', () => openProfileSubview('main'));
ui.btnBackFromEdit.addEventListener('click', () => openProfileSubview('main'));
ui.btnBackFromSettings.addEventListener('click', () => openProfileSubview('main'));

// ---------------- Active Track Helper & 2-Point Distance Calculator ----------------

function getDisplayedTrackData() {
  if (engine.points.length >= 2) {
    return {
      points: engine.points,
      descents: engine.descents,
      label: sessionState === 'idle' ? 'Текущий маршрут на экране' : 'Идёт запись маршрута…',
    };
  }
  if (persistedTrack.points.length >= 2) {
    return persistedTrack;
  }
  return { points: [], descents: [], label: 'Где вы находитесь по GPS и цветной маршрут' };
}

function computeTerrainBreakdown(points) {
  let downM = 0;
  let upM = 0;
  let flatM = 0;
  for (let i = 1; i < points.length; i++) {
    const segM = Math.max(0, points[i].distanceM - points[i - 1].distanceM);
    if (points[i].terrain === 'downhill') downM += segM;
    else if (points[i].terrain === 'uphill') upM += segM;
    else flatM += segM;
  }
  return { downM, upM, flatM };
}

function syncMeasureUI() {
  ui.btnToggleMeasure.classList.toggle('active', measureState.active);
  ui.btnToggleMeasure.textContent = measureState.active
    ? '✕ Завершить замер'
    : '📏 Посчитать расстояние';

  trackMap.setMeasureState(measureState);
  liveGpsMap.setMeasureState(measureState);

  if (!measureState.active) {
    ui.measureHintBanner.classList.add('hidden');
    ui.measureResultSheet.classList.add('hidden');
    return;
  }

  ui.measureHintBanner.classList.remove('hidden');

  if (measureState.idxA === null) {
    ui.measureHintIcon.textContent = 'А';
    ui.measureHintIcon.className = 'measure-step-dot';
    ui.measureHintText.textContent = 'Нажмите на трассу, чтобы поставить первую точку А';
    ui.measureResultSheet.classList.add('hidden');
  } else if (measureState.idxB === null) {
    ui.measureHintIcon.textContent = 'Б';
    ui.measureHintIcon.className = 'measure-step-dot step-b';
    ui.measureHintText.textContent = 'Точка А выбрана — поставьте вторую точку Б на трассе';
    ui.measureResultSheet.classList.add('hidden');
  } else {
    ui.measureHintIcon.textContent = '✓';
    ui.measureHintIcon.className = 'measure-step-dot step-done';
    ui.measureHintText.textContent = 'Участок А → Б рассчитан (нажмите на трассу для новых точек)';
  }
}

function handleTrackPointPicked(idx) {
  if (!measureState.active) return;
  const { points } = getDisplayedTrackData();
  if (!points || points.length < 2) return;

  nativeBridge.haptic('light');

  if (measureState.idxA === null || (measureState.idxA !== null && measureState.idxB !== null)) {
    measureState.idxA = idx;
    measureState.idxB = null;
    if (measureState.calcTimer) clearTimeout(measureState.calcTimer);
    syncMeasureUI();
    return;
  }

  measureState.idxB = idx;
  syncMeasureUI();

  const ptA = points[measureState.idxA];
  const ptB = points[measureState.idxB];
  const distMeters = Math.abs((ptB?.distanceM || 0) - (ptA?.distanceM || 0));

  ui.measureResultSheet.classList.remove('hidden');
  ui.measureDistMain.textContent = 'Считаем…';
  ui.measureDistSub.textContent = '';

  if (measureState.calcTimer) clearTimeout(measureState.calcTimer);
  measureState.calcTimer = setTimeout(() => {
    const roundedM = Math.round(distMeters);
    if (distMeters < 1000) {
      ui.measureDistMain.textContent = `${roundedM} м`;
      ui.measureDistSub.textContent = `(${(distMeters / 1000).toFixed(2)} км)`;
    } else {
      ui.measureDistMain.textContent = `${(distMeters / 1000).toFixed(2)} км`;
      ui.measureDistSub.textContent = `(${roundedM.toLocaleString('ru-RU')} м)`;
    }
    nativeBridge.haptic('success');
    ui.measureResultSheet.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, 220);
}

function clearMeasurePoints(keepModeActive = true) {
  if (measureState.calcTimer) clearTimeout(measureState.calcTimer);
  measureState.active = Boolean(keepModeActive);
  measureState.idxA = null;
  measureState.idxB = null;
  syncMeasureUI();
}

ui.btnToggleMeasure.addEventListener('click', () => {
  if (measureState.active) {
    clearMeasurePoints(false);
    return;
  }
  const { points } = getDisplayedTrackData();
  if (!points || points.length < 2) {
    showVoiceBanner('Сначала проедьте заезд или откройте прошлый во вкладке «Заезды»', 'warning');
    return;
  }
  measureState.active = true;
  measureState.idxA = null;
  measureState.idxB = null;
  syncMeasureUI();
});

ui.btnMeasureReset.addEventListener('click', () => clearMeasurePoints(true));
ui.btnMeasureClose.addEventListener('click', () => clearMeasurePoints(false));

// ---------------- Cold-Weather Pocket Battery Saver ----------------

document.addEventListener('visibilitychange', () => {
  isPageHidden = document.hidden;
  if (isPageHidden) {
    snowfall.stop();
  } else {
    snowfall.start();
    currentStreakDays = updateAndGetLoginStreak();
    renderProfileUI();
    lastAnimTs = performance.now();
    displayedSpeedKmh = targetSpeedKmh;
    refreshAllUI();
    refreshSocialUI();
  }
});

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

// ---------------- Instant Zero-Lag Speedometer Loop ----------------

function speedRenderLoop(now) {
  if (!isPageHidden) {
    const dt = Math.min(0.1, (now - lastAnimTs) / 1000);
    lastAnimTs = now;

    if (targetSpeedKmh === 0 && displayedSpeedKmh < 1.1) {
      displayedSpeedKmh = 0;
    } else {
      const alpha = 1 - Math.exp(-dt * 30);
      displayedSpeedKmh += (targetSpeedKmh - displayedSpeedKmh) * alpha;
      if (Math.abs(targetSpeedKmh - displayedSpeedKmh) < 0.005) {
        displayedSpeedKmh = targetSpeedKmh;
      }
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

// ---------------- Theme Management (Top-Right Switch + Settings Segmented) ----------------

function applyTheme(themeName) {
  const th = themeName === 'sunset' ? 'sunset' : 'snow';
  settings.theme = th;
  saveSettings(settings);

  document.documentElement.setAttribute('data-theme', th);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', th === 'sunset' ? '#1E0E33' : '#2E7CE6');

  document.querySelectorAll('#segTheme .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.themeChoice === th);
  });

  snowfall.setTheme(th);
  hudElevationChart.setTheme(th);
  trackMap.setTheme(th);
}

ui.btnThemeSwitch.addEventListener('click', () => {
  nativeBridge.haptic('light');
  applyTheme(settings.theme === 'snow' ? 'sunset' : 'snow');
});

// ---------------- 1. First-Launch Onboarding Overlay ----------------

function openOnboardingModal() {
  draftAvatar = AVATAR_MALE;
  draftCustomPhoto = null;
  draftLevel = 'amateur';
  ui.inpProfileName.value = '';
  ui.nickErrorMsg.classList.add('hidden');
  ui.inpProfileName.style.borderColor = '';
  syncOnboardingControls();
  ui.onboardingOverlay.classList.remove('hidden');
}

function syncOnboardingControls() {
  const isCustom = isCustomPhotoAvatar(draftAvatar);
  ui.btnPickMale.classList.toggle('active', draftAvatar === AVATAR_MALE);
  ui.btnPickFemale.classList.toggle('active', draftAvatar === AVATAR_FEMALE);
  ui.btnPickCustomPhoto.classList.toggle('active', isCustom);

  if (draftCustomPhoto) {
    ui.prevCustomThumb.classList.remove('upload-placeholder');
    ui.prevCustomThumb.innerHTML = renderAvatarHTML(draftCustomPhoto);
    ui.lblCustomPhoto.textContent = 'Ваше фото';
  } else {
    ui.prevCustomThumb.classList.add('upload-placeholder');
    ui.prevCustomThumb.textContent = '📷';
    ui.lblCustomPhoto.textContent = 'Своё фото';
  }

  document.querySelectorAll('#levelPicker .level-opt').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.level === draftLevel);
  });
}

ui.btnPickMale.addEventListener('click', () => {
  draftAvatar = AVATAR_MALE;
  syncOnboardingControls();
});

ui.btnPickFemale.addEventListener('click', () => {
  draftAvatar = AVATAR_FEMALE;
  syncOnboardingControls();
});

ui.btnPickCustomPhoto.addEventListener('click', () => ui.inpAvatarFile.click());

ui.inpAvatarFile.addEventListener('change', async () => {
  const file = ui.inpAvatarFile.files?.[0];
  if (!file) return;
  try {
    const cropped = await processUploadedAvatarFile(file, 160);
    draftCustomPhoto = cropped;
    draftAvatar = cropped;
    ui.nickErrorMsg.classList.add('hidden');
    syncOnboardingControls();
  } catch (err) {
    ui.nickErrorMsg.textContent = err.message || 'Не удалось загрузить фото';
    ui.nickErrorMsg.classList.remove('hidden');
  } finally {
    ui.inpAvatarFile.value = '';
  }
});

document.querySelectorAll('#levelPicker .level-opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    draftLevel = btn.dataset.level;
    syncOnboardingControls();
  });
});

ui.btnSaveProfile.addEventListener('click', async () => {
  const rawNick = normalizeNick(ui.inpProfileName.value);
  if (!rawNick) {
    ui.nickErrorMsg.textContent = 'Введите ваш ник';
    ui.nickErrorMsg.classList.remove('hidden');
    ui.inpProfileName.focus();
    return;
  }

  ui.btnSaveProfile.disabled = true;
  ui.btnSaveProfile.textContent = 'Проверяем ник…';

  const result = await social.claimNickname({
    nickname: rawNick,
    avatar: draftAvatar,
    level: draftLevel,
    oldNickname: null,
  });

  ui.btnSaveProfile.disabled = false;
  ui.btnSaveProfile.textContent = 'Создать аккаунт';

  if (!result.ok) {
    ui.nickErrorMsg.textContent = result.error;
    ui.nickErrorMsg.classList.remove('hidden');
    ui.inpProfileName.style.borderColor = 'var(--red)';
    return;
  }

  ui.nickErrorMsg.classList.add('hidden');
  ui.inpProfileName.style.borderColor = '';

  userProfile = {
    nickname: result.nickname,
    avatar: draftAvatar,
    level: draftLevel,
    createdAt: Date.now(),
  };
  saveProfile(userProfile);
  renderProfileUI();
  ui.onboardingOverlay.classList.add('hidden');

  await social.syncMyStats(userProfile, loadSavedTrips());
  await refreshSocialUI();
});

ui.inpProfileName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    ui.btnSaveProfile.click();
  }
});

// ---------------- 2. Dedicated "Редактирование профиля" Sub-Screen ----------------

function populateEditSubpageFromProfile() {
  editDraftAvatar = normalizeAvatarValue(userProfile?.avatar);
  editDraftCustomPhoto = isCustomPhotoAvatar(editDraftAvatar) ? editDraftAvatar : null;
  editDraftLevel = userProfile?.level || 'amateur';
  ui.inpEditNick.value = userProfile?.nickname || '';
  ui.editNickError.classList.add('hidden');
  ui.editSavedToast.classList.add('hidden');
  ui.inpEditNick.style.borderColor = '';
  syncEditSubpageControls();
}

function syncEditSubpageControls() {
  const isCustom = isCustomPhotoAvatar(editDraftAvatar);
  ui.editLiveAvatarPreview.innerHTML = renderAvatarHTML(editDraftAvatar);

  ui.editPickMale.classList.toggle('active', editDraftAvatar === AVATAR_MALE);
  ui.editPickFemale.classList.toggle('active', editDraftAvatar === AVATAR_FEMALE);
  ui.editPickCustomPhoto.classList.toggle('active', isCustom);

  if (editDraftCustomPhoto) {
    ui.editPrevCustomThumb.classList.remove('upload-placeholder');
    ui.editPrevCustomThumb.innerHTML = renderAvatarHTML(editDraftCustomPhoto);
    ui.editLblCustomPhoto.textContent = 'Ваше фото';
  } else {
    ui.editPrevCustomThumb.classList.add('upload-placeholder');
    ui.editPrevCustomThumb.textContent = '📷';
    ui.editLblCustomPhoto.textContent = 'Своё фото';
  }

  document.querySelectorAll('#editLevelPicker .level-opt').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.editLevel === editDraftLevel);
  });
}

ui.editPickMale.addEventListener('click', () => {
  editDraftAvatar = AVATAR_MALE;
  syncEditSubpageControls();
});

ui.editPickFemale.addEventListener('click', () => {
  editDraftAvatar = AVATAR_FEMALE;
  syncEditSubpageControls();
});

ui.editPickCustomPhoto.addEventListener('click', () => ui.inpEditAvatarFile.click());

ui.inpEditAvatarFile.addEventListener('change', async () => {
  const file = ui.inpEditAvatarFile.files?.[0];
  if (!file) return;
  try {
    const cropped = await processUploadedAvatarFile(file, 160);
    editDraftCustomPhoto = cropped;
    editDraftAvatar = cropped;
    ui.editNickError.classList.add('hidden');
    syncEditSubpageControls();
  } catch (err) {
    ui.editNickError.textContent = err.message || 'Не удалось загрузить фото';
    ui.editNickError.classList.remove('hidden');
  } finally {
    ui.inpEditAvatarFile.value = '';
  }
});

document.querySelectorAll('#editLevelPicker .level-opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    editDraftLevel = btn.dataset.editLevel;
    syncEditSubpageControls();
  });
});

ui.btnSaveEditSubpage.addEventListener('click', async () => {
  const rawNick = normalizeNick(ui.inpEditNick.value);
  if (!rawNick) {
    ui.editNickError.textContent = 'Введите ваш ник';
    ui.editNickError.classList.remove('hidden');
    ui.inpEditNick.focus();
    return;
  }

  ui.btnSaveEditSubpage.disabled = true;
  ui.btnSaveEditSubpage.textContent = 'Сохраняем…';

  const result = await social.claimNickname({
    nickname: rawNick,
    avatar: editDraftAvatar,
    level: editDraftLevel,
    oldNickname: userProfile?.nickname || null,
  });

  ui.btnSaveEditSubpage.disabled = false;
  ui.btnSaveEditSubpage.textContent = 'Сохранить изменения';

  if (!result.ok) {
    ui.editNickError.textContent = result.error;
    ui.editNickError.classList.remove('hidden');
    ui.inpEditNick.style.borderColor = 'var(--red)';
    return;
  }

  ui.editNickError.classList.add('hidden');
  ui.inpEditNick.style.borderColor = '';

  userProfile = {
    nickname: result.nickname,
    avatar: editDraftAvatar,
    level: editDraftLevel,
    createdAt: userProfile?.createdAt || Date.now(),
  };
  saveProfile(userProfile);
  renderProfileUI();

  await social.syncMyStats(userProfile, loadSavedTrips());
  await refreshSocialUI();

  nativeBridge.haptic('success');
  ui.editSavedToast.classList.remove('hidden');
  setTimeout(() => {
    openProfileSubview('main');
  }, 550);
});

ui.inpEditNick.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    ui.btnSaveEditSubpage.click();
  }
});

function renderProfileUI() {
  const nick = userProfile?.nickname ? `@${userProfile.nickname}` : '@райдер';
  const avatar = normalizeAvatarValue(userProfile?.avatar);
  const level = userProfile?.level || 'amateur';
  const avatarMarkup = renderAvatarHTML(avatar);

  ui.hdrProfileAvatar.innerHTML = avatarMarkup;
  ui.hdrProfileName.textContent = nick;
  ui.navProfileAvatar.innerHTML = avatarMarkup;

  ui.accAvatarBig.innerHTML = avatarMarkup;
  ui.accNameBig.textContent = nick;
  ui.accLevelBadge.textContent = LEVEL_LABELS[level] || 'Любитель';
  ui.accLevelBadge.className = `account-level-pill ${level}`;

  ui.profStatStreak.textContent = String(currentStreakDays);
  ui.profStatStreakLbl.textContent = pluralDaysStreak(currentStreakDays);
}

// ---------------- Friends, Requests & "+1" Notification Badges ----------------

function showFriendMsg(text, isError = false) {
  ui.friendStatusMsg.textContent = text;
  ui.friendStatusMsg.className = `friend-status-msg ${isError ? 'error' : ''}`;
}

async function refreshSocialUI() {
  ui.cloudSetupSummary.textContent = social.isOnlineCloudConfigured()
    ? '☁️ Облако Supabase подключено ✓'
    : '☁️ Онлайн-база друзей Supabase (локальный тест)';

  if (!userProfile?.nickname) {
    ui.hdrFriendBadge.classList.add('hidden');
    ui.navFriendBadge.classList.add('hidden');
    ui.profMenuFriendBadge.classList.add('hidden');
    return;
  }

  const { incoming, friends } = await social.fetchSocialState(userProfile.nickname);
  cachedFriends = friends;

  // Update Friends Counter under Big Avatar & in Friends sub-screen!
  ui.profStatFriends.textContent = String(friends.length);
  ui.profStatFriendsLbl.textContent = pluralFriends(friends.length);
  ui.friendsSubCountBadge.textContent = `${friends.length} ${pluralFriends(friends.length)}`;

  // Sync Incoming Request Badges across Header, Bottom Nav, and Profile "Друзья" Menu Row
  if (incoming.length > 0) {
    const cnt = String(incoming.length);
    ui.hdrFriendBadge.textContent = cnt;
    ui.hdrFriendBadge.classList.remove('hidden');
    ui.navFriendBadge.textContent = cnt;
    ui.navFriendBadge.classList.remove('hidden');
    ui.profMenuFriendBadge.textContent = cnt;
    ui.profMenuFriendBadge.classList.remove('hidden');

    ui.incomingCountNum.textContent = cnt;
    ui.incomingRequestsBox.classList.remove('hidden');
    ui.incomingList.innerHTML = incoming
      .map(
        (req) => `
        <div class="incoming-row">
          <div class="incoming-user">
            <span class="incoming-ava">${renderAvatarHTML(req.avatar)}</span>
            <span>@${req.nickname}</span>
          </div>
          <div class="incoming-actions">
            <button type="button" class="btn-accept" data-req-accept="${req.requestId}">Принять</button>
            <button type="button" class="btn-decline" data-req-decline="${req.requestId}">✕</button>
          </div>
        </div>
      `
      )
      .join('');

    ui.incomingList.querySelectorAll('[data-req-accept]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await social.respondToRequest(Number(btn.dataset.reqAccept), true);
        showFriendMsg('Друг добавлен! Теперь вы видите статистику друг друга.');
        await refreshSocialUI();
      });
    });

    ui.incomingList.querySelectorAll('[data-req-decline]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await social.respondToRequest(Number(btn.dataset.reqDecline), false);
        await refreshSocialUI();
      });
    });
  } else {
    ui.hdrFriendBadge.classList.add('hidden');
    ui.navFriendBadge.classList.add('hidden');
    ui.profMenuFriendBadge.classList.add('hidden');
    ui.incomingRequestsBox.classList.add('hidden');
  }

  if (friends.length === 0) {
    ui.friendsList.innerHTML =
      '<div class="empty-note">Пока нет друзей. Введите @ник друга выше и отправьте заявку!</div>';
    return;
  }

  ui.friendsList.innerHTML = friends
    .map((f, idx) => {
      const lvlName = LEVEL_LABELS[f.skill_level] || 'Любитель';
      const dist = Number(f.total_dist_km || 0).toFixed(2);
      const maxS = Number(f.max_speed_kmh || 0).toFixed(2);
      const respect = getFriendRespectScore(f);
      return `
        <div class="friend-card" data-friend-idx="${idx}">
          <div class="friend-card-left">
            <div class="friend-ava">${renderAvatarHTML(f.avatar)}</div>
            <div style="min-width:0;">
              <div class="friend-nick">@${f.nickname}</div>
              <div class="friend-meta">${lvlName} · ${dist} км · ★ ${respect} уваж.</div>
            </div>
          </div>
          <div class="friend-right">
            <div class="friend-max">${maxS}</div>
            <div class="friend-max-lbl">MAX км/ч</div>
          </div>
        </div>
      `;
    })
    .join('');

  ui.friendsList.querySelectorAll('.friend-card').forEach((el) => {
    el.addEventListener('click', () => {
      const f = cachedFriends[Number(el.dataset.friendIdx)];
      if (f) openFriendStatsModal(f);
    });
  });
}

function openFriendStatsModal(friend) {
  ui.frModalAvatar.innerHTML = renderAvatarHTML(friend.avatar);
  ui.frModalNick.textContent = `@${friend.nickname}`;
  const lvl = friend.skill_level || 'amateur';
  ui.frModalLevel.textContent = LEVEL_LABELS[lvl] || 'Любитель';
  ui.frModalLevel.className = `account-level-pill ${lvl}`;

  const totalSec = Number(friend.total_time_sec || 0);
  ui.frModalTime.textContent = formatDuration(totalSec, totalSec >= 3600);
  ui.frModalDist.textContent = `${Number(friend.total_dist_km || 0).toFixed(2)} км`;
  ui.frModalMax.textContent = `${Number(friend.max_speed_kmh || 0).toFixed(2)} км/ч`;
  ui.frModalRespect.textContent = `★ ${getFriendRespectScore(friend)}`;

  const runs = Array.isArray(friend.recent_runs) ? friend.recent_runs : [];
  ui.frModalRunsCount.textContent = String(friend.runs_count || runs.length);

  if (runs.length === 0) {
    ui.frModalRunsList.innerHTML = '<div class="empty-note">У друга пока нет записанных заездов.</div>';
  } else {
    ui.frModalRunsList.innerHTML = runs
      .map((r, i) => {
        const pts = Number.isFinite(r.respectPts)
          ? r.respectPts
          : computeRunRespectPoints(r.distanceKm, r.maxKmh);
        return `
        <div class="run-strip">
          <div class="run-strip-left">
            <span class="run-strip-num">#${runs.length - i}</span>
            <span class="run-strip-date">${r.date || ''}</span>
          </div>
          <div class="run-strip-metrics">
            <span class="run-strip-time">⏱ ${r.runTime || '00:00'}</span>
            <span class="run-strip-dist">${r.distanceKm || '0.00'} км</span>
            <span class="run-strip-max">${r.maxKmh || '0.00'} км/ч</span>
            <span class="run-strip-respect">+${pts} ★</span>
          </div>
        </div>
      `;
      })
      .join('');
  }

  ui.friendStatsModal.classList.remove('hidden');
}

function closeFriendStatsModal() {
  ui.friendStatsModal.classList.add('hidden');
}

ui.btnCloseFriendModal.addEventListener('click', closeFriendStatsModal);
ui.btnFriendModalDone.addEventListener('click', closeFriendStatsModal);
ui.friendStatsModal.addEventListener('click', (e) => {
  if (e.target === ui.friendStatsModal) closeFriendStatsModal();
});

// Quick "+ Добавить друга" on Main HUD -> jumps straight into Profile -> Друзья!
ui.btnQuickAddFriend.addEventListener('click', () => {
  switchToTab('profile', 'friends');
  setTimeout(() => {
    ui.inpFriendNick.focus();
  }, 80);
});

ui.btnSendFriendReq.addEventListener('click', async () => {
  if (!userProfile?.nickname) {
    openOnboardingModal();
    return;
  }
  const target = ui.inpFriendNick.value.trim();
  const res = await social.sendFriendRequest(userProfile.nickname, target);
  if (!res.ok) {
    showFriendMsg(res.error, true);
    return;
  }
  ui.inpFriendNick.value = '';
  showFriendMsg(res.message, false);
  await refreshSocialUI();
});

ui.inpFriendNick.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    ui.btnSendFriendReq.click();
  }
});

ui.btnRefreshFriends.addEventListener('click', () => refreshSocialUI());

ui.inpSbUrl.value = social.config.url || '';
ui.inpSbKey.value = social.config.anonKey || '';
ui.btnSaveSbConfig.addEventListener('click', async () => {
  social.saveCloudConfig(ui.inpSbUrl.value, ui.inpSbKey.value);
  if (userProfile) {
    await social.claimNickname({
      nickname: userProfile.nickname,
      avatar: userProfile.avatar,
      level: userProfile.level,
    });
    await social.syncMyStats(userProfile, loadSavedTrips());
  }
  await refreshSocialUI();
  ui.sbStatusMsg.textContent = social.isOnlineCloudConfigured()
    ? 'Онлайн-облако Supabase подключено!'
    : 'Включён локальный тестовый режим.';
  ui.sbStatusMsg.classList.remove('hidden');
});

setInterval(() => {
  if (!isPageHidden && userProfile?.nickname) {
    refreshSocialUI();
  }
}, 20000);

// ---------------- Voice Engine ----------------

const voice = new SkiVoiceEngine({
  ttsEnabled: false,
  startThresholdKmh: 30,
  stepKmh: settings.stepKmh,
  style: settings.style,
  nativeBridge,
  onSpoken: (text, kind) => showVoiceBanner(text, kind),
  onWakeStart: () => {
    showVoiceBanner('🔔 Слушаю! Назовите число (например, «30»)', 'command');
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

// ---------------- Run Timer ----------------

setInterval(() => {
  if (sessionState !== 'recording') return;
  runElapsedSec += 1;

  if (runElapsedSec % 15 === 0 && engine.points.length >= 8) {
    const snap = engine.getSnapshot();
    const distKm = snap.totalDistanceM / 1000;
    saveCrashCheckpoint({
      date: new Date().toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
      maxKmh: snap.maxSpeedKmh.toFixed(2),
      maxKmhNum: snap.maxSpeedKmh,
      avgKmh: snap.avgSpeedKmh.toFixed(2),
      distanceKm: distKm.toFixed(2),
      distanceKmNum: distKm,
      runTime: formatDuration(runElapsedSec),
      durationSec: runElapsedSec,
      runsCount: snap.descents.length,
      respectPts: computeRunRespectPoints(distKm, snap.maxSpeedKmh),
      respectMult: getRespectMultiplier(snap.maxSpeedKmh),
      pointsCount: snap.pointsCount,
    });
  }

  if (!isPageHidden) {
    ui.valRunTime.textContent = formatDuration(runElapsedSec);
  }
}, 1000);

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
  stopSensors();
  clearMeasurePoints(false);
  persistedTrack = { points: [], descents: [], label: '' };
  engine.reset();
  voice.resetRunState();
  saveCrashCheckpoint(null);
  runElapsedSec = 0;
  ui.valRunTime.textContent = '00:00';
  targetSpeedKmh = 0;
  displayedSpeedKmh = 0;
  sessionState = 'recording';

  if (settings.keepAwake) applyKeepAwake(true);
  nativeBridge.haptic('medium');

  updateControlsVisibility();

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
    displayedSpeedKmh = 0;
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
  displayedSpeedKmh = 0;

  nativeBridge.haptic('success');
  if (navigator.vibrate) {
    try { navigator.vibrate([40, 40, 80]); } catch { /* ignore */ }
  }
  voice.playChime('confirm');

  lastFinishedPoints = [...engine.points];
  const snap = engine.getSnapshot();
  const distKm = snap.totalDistanceM / 1000;
  const respectMult = getRespectMultiplier(snap.maxSpeedKmh);
  const respectPts = computeRunRespectPoints(distKm, snap.maxSpeedKmh);

  const dateLabel = new Date().toLocaleString('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  const { trackPts, trackDescents } = compactTrackForStorage(engine.points, snap.descents);
  persistedTrack = {
    points: trackPts,
    descents: trackDescents,
    label: `Последний заезд · ${dateLabel}`,
  };

  lastFinishedSummary = {
    id: Date.now(),
    date: dateLabel,
    maxKmh: snap.maxSpeedKmh.toFixed(2),
    maxKmhNum: snap.maxSpeedKmh,
    avgKmh: snap.avgSpeedKmh.toFixed(2),
    distanceKm: distKm.toFixed(2),
    distanceKmNum: distKm,
    runTime: formatDuration(finalRunSec),
    durationSec: finalRunSec,
    runsCount: snap.descents.length,
    respectPts,
    respectMult,
    trackPts,
    trackDescents,
  };

  const trips = loadSavedTrips();
  trips.unshift(lastFinishedSummary);
  saveTripsList(trips);
  renderRunsAndTotals();
  social.syncMyStats(userProfile, trips);

  updateControlsVisibility();
  openSummaryModal(lastFinishedSummary);
}

function openSummaryModal(summary) {
  ui.summaryRoastText.textContent = buildRunRoastQuote(summary.maxKmhNum || 0, userProfile);
  const pts = Number.isFinite(summary.respectPts)
    ? summary.respectPts
    : computeRunRespectPoints(summary.distanceKmNum, summary.maxKmhNum);
  const mult = summary.respectMult || getRespectMultiplier(summary.maxKmhNum);

  ui.sumRespectPts.textContent = String(pts);
  ui.sumRespectMult.textContent = `×${mult}`;
  ui.sumMaxSpeed.textContent = `${summary.maxKmh} км/ч`;
  ui.sumAvgSpeed.textContent = `${summary.avgKmh} км/ч`;
  ui.sumDistance.textContent = `${summary.distanceKm} км`;
  ui.sumRunTime.textContent = summary.runTime;
  ui.sumRuns.textContent = String(summary.runsCount);
  ui.btnSummaryGpx.disabled = lastFinishedPoints.length < 2;
  ui.summaryModal.classList.remove('hidden');
}

function closeSummaryAndResetHUD() {
  ui.summaryModal.classList.add('hidden');
  resetHUDOnly();
}

function resetHUDOnly() {
  stopSensors();
  applyKeepAwake(false);
  saveCrashCheckpoint(null);
  cancelHoldFinish();
  sessionState = 'idle';
  runElapsedSec = 0;
  ui.valRunTime.textContent = '00:00';
  targetSpeedKmh = 0;
  displayedSpeedKmh = 0;
  simSamples = [];
  simCursor = 0;
  engine.reset();
  voice.resetRunState();
  trackMap.resetView();
  updateControlsVisibility();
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
  clearMeasurePoints(false);
  cancelHoldFinish();
  sessionState = 'idle';
  engine.reset();
  voice.resetRunState();

  const samples = generateMultiPeakTrip(numPeaks, Date.now() - 900 * 1000, 1);
  for (const s of samples) {
    engine.addSample(s);
  }
  engine.descents = engine.detectDescentsAndPeaks();
  targetSpeedKmh = 0;
  displayedSpeedKmh = 0;

  const { trackPts, trackDescents } = compactTrackForStorage(engine.points, engine.descents, 320);
  persistedTrack = {
    points: trackPts,
    descents: trackDescents,
    label: `Демо-маршрут (${numPeaks} гор)`,
  };

  updateControlsVisibility();
  trackMap.resetView();
  liveGpsMap.fitTrackBounds(engine.points);
  refreshAllUI();
}

// ---------------- Real Sensors ----------------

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
          isStationary: Boolean(nativeSample.isStationary),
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

  if (!('geolocation' in navigator)) {
    showVoiceBanner('GPS недоступен в браузере.', 'warning');
    return;
  }

  gpsWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (sessionState !== 'recording') return;
      const c = pos.coords;
      const rawSpd = c.speed !== null && c.speed >= 0 ? c.speed : null;
      const cleanSpd = rawSpd !== null && rawSpd < 0.45 ? 0 : rawSpd;

      const pt = engine.addSample({
        lat: c.latitude,
        lon: c.longitude,
        altitude: c.altitude !== null ? c.altitude : engine.currentAltitudeM,
        hasBarometer: false,
        isStationary: cleanSpd === 0,
        timestamp: pos.timestamp || Date.now(),
        dopplerSpeedMs: cleanSpd,
        accuracy: c.accuracy || 8,
        verticalAccuracy: c.altitudeAccuracy ?? null,
        source: 'gps',
      });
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
      ui.recordingPill.textContent = '⏸ Стоянка';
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
    ui.recordingPill.textContent = 'Готов к старту';
    ui.recordingPill.className = 'rec-pill idle';
  }
}

function refreshAllUI() {
  const snap = engine.getSnapshot();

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
  hudElevationChart.setData(engine.points, snap.descents);

  const trackData = getDisplayedTrackData();
  ui.trackSourceSub.textContent = trackData.label;

  const { downM, upM, flatM } = computeTerrainBreakdown(trackData.points);
  ui.tstatDown.textContent = `${(downM / 1000).toFixed(2)} км`;
  ui.tstatUp.textContent = `${(upM / 1000).toFixed(2)} км`;
  ui.tstatFlat.textContent = `${(flatM / 1000).toFixed(2)} км`;

  trackMap.setData(trackData.points, trackData.descents);
  liveGpsMap.setTrackData(trackData.points, trackData.descents, ui.chkMapPeaks.checked);
}

// ---------------- Runs, Season Stats & Respect Rating ----------------

function renderRunsAndTotals() {
  const trips = loadSavedTrips();
  const count = trips.length;

  let totalSec = 0;
  let totalDistKm = 0;
  let globalMaxKmh = 0;

  for (const t of trips) {
    const sec = Number.isFinite(t.durationSec) ? t.durationSec : parseDurationToSec(t.runTime);
    const dist = Number.isFinite(t.distanceKmNum) ? t.distanceKmNum : parseFloat(t.distanceKm) || 0;
    const maxS = Number.isFinite(t.maxKmhNum) ? t.maxKmhNum : parseFloat(t.maxKmh) || 0;

    totalSec += sec;
    totalDistKm += dist;
    if (maxS > globalMaxKmh) globalMaxKmh = maxS;
  }

  const totalRespect = computeTotalRespectFromTrips(trips);
  const formattedTotalTime = formatDuration(totalSec, totalSec >= 3600);

  // Tab 3 ("Заезды") Banner
  ui.totalsRunsCount.textContent = `${count} ${pluralRides(count)}`;
  ui.totAllTime.textContent = formattedTotalTime;
  ui.totAllDist.textContent = `${totalDistKm.toFixed(2)} км`;
  ui.totAllMax.textContent = `${globalMaxKmh.toFixed(2)} км/ч`;

  // Tab 4 ("Профиль"): Respect Rating + Season Overall Statistics Card!
  ui.profStatRespect.textContent = String(totalRespect);
  ui.seasonRunsSub.textContent = `Всего заездов за сезон: ${count}`;
  ui.accStatMax.textContent = globalMaxKmh.toFixed(2);
  ui.accStatTime.textContent = formattedTotalTime;
  ui.accStatDist.textContent = totalDistKm.toFixed(2);

  if (persistedTrack.points.length < 2 && trips.length > 0) {
    const latestWithTrack = trips.find((t) => Array.isArray(t.trackPts) && t.trackPts.length >= 2);
    if (latestWithTrack) {
      persistedTrack = {
        points: latestWithTrack.trackPts,
        descents: latestWithTrack.trackDescents || [],
        label: `Заезд · ${latestWithTrack.date || ''}`,
      };
    }
  }

  if (count === 0) {
    ui.savedTripsList.innerHTML =
      '<div class="empty-note">Завершённые заезды будут появляться здесь тонкими полосками со временем, дистанцией и MAX скоростью.</div>';
    return;
  }

  ui.savedTripsList.innerHTML = trips
    .map((t, idx) => {
      const runNum = count - idx;
      const timeStr = t.runTime || formatDuration(t.durationSec || 0);
      const distNum = Number.isFinite(t.distanceKmNum) ? t.distanceKmNum : parseFloat(t.distanceKm) || 0;
      const maxNum = Number.isFinite(t.maxKmhNum) ? t.maxKmhNum : parseFloat(t.maxKmh) || 0;
      const pts = Number.isFinite(t.respectPts) ? t.respectPts : computeRunRespectPoints(distNum, maxNum);
      const hasTrack = Array.isArray(t.trackPts) && t.trackPts.length >= 2;

      return `
        <div class="run-strip ${hasTrack ? 'clickable' : ''}" data-trip-idx="${idx}" title="${hasTrack ? 'Открыть трассу этого заезда' : ''}">
          <div class="run-strip-left">
            <span class="run-strip-num">#${runNum}</span>
            <span class="run-strip-date">${t.date || ''}</span>
          </div>
          <div class="run-strip-metrics">
            <span class="run-strip-time">⏱ ${timeStr}</span>
            <span class="run-strip-dist">${distNum.toFixed(2)} км</span>
            <span class="run-strip-max">${maxNum.toFixed(2)} км/ч</span>
            <span class="run-strip-respect">+${pts} ★</span>
            ${hasTrack ? '<span class="run-strip-map-hint">🗺</span>' : ''}
          </div>
        </div>
      `;
    })
    .join('');

  ui.savedTripsList.querySelectorAll('.run-strip.clickable').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.tripIdx);
      const trip = trips[idx];
      if (!trip || !Array.isArray(trip.trackPts) || trip.trackPts.length < 2) return;

      if (sessionState === 'idle') {
        engine.reset();
      }
      clearMeasurePoints(false);
      persistedTrack = {
        points: trip.trackPts,
        descents: trip.trackDescents || [],
        label: `Заезд #${count - idx} · ${trip.date || ''}`,
      };
      trackMap.resetView();
      refreshAllUI();
      switchToTab('track');
      setTimeout(() => liveGpsMap.fitTrackBounds(trip.trackPts), 90);
    });
  });
}

// ---------------- Navigation & Event Wiring ----------------

function switchToTab(tabName, profileSubview = 'main') {
  // If user taps "Профиль" on bottom nav while already inside a profile sub-page, pop back to Profile Hub!
  if (tabName === 'profile' && currentTab === 'profile' && profileSubview === 'main' && currentProfSubview !== 'main') {
    openProfileSubview('main');
    return;
  }

  currentTab = tabName;
  ui.appShell.classList.toggle('profile-tab-active', tabName === 'profile');

  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  ui.btnOpenProfile.classList.toggle('active', tabName === 'profile');

  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });

  if (tabName === 'profile') {
    openProfileSubview(profileSubview);
    refreshSocialUI();
  }
  if (tabName === 'track' && trackViewMode === 'gpsmap') {
    liveGpsMap.invalidateSize();
    const { points } = getDisplayedTrackData();
    if (points.length >= 2) {
      setTimeout(() => liveGpsMap.fitTrackBounds(points), 80);
    } else if (settings.source === 'gps' && !liveGpsMap.lastKnownLatLon) {
      liveGpsMap.locateUserNow();
    }
  }

  requestAnimationFrame(() => {
    hudElevationChart.render();
    trackMap.render();
  });
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchToTab(btn.dataset.tab));
});
ui.btnOpenProfile.addEventListener('click', () => switchToTab('profile', 'main'));

document.querySelectorAll('#segTheme .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => applyTheme(btn.dataset.themeChoice));
});

ui.btnToggleWide.addEventListener('click', () => {
  const wide = ui.appShell.classList.toggle('wide-mode');
  ui.btnToggleWide.textContent = wide ? 'Формат iPhone 14 Plus' : 'Развернуть на весь экран';
  requestAnimationFrame(() => {
    hudElevationChart.render();
    trackMap.render();
    liveGpsMap.invalidateSize();
  });
});

ui.btnStart.addEventListener('click', () => startRecording('sprint'));
ui.btnPause.addEventListener('click', togglePause);

// Summary Modal
ui.btnSummaryClose.addEventListener('click', closeSummaryAndResetHUD);
ui.summaryModal.addEventListener('click', (e) => {
  if (e.target === ui.summaryModal) closeSummaryAndResetHUD();
});
ui.btnSummaryGpx.addEventListener('click', () => {
  if (triggerGpxDownload(lastFinishedPoints, lastFinishedSummary || {})) {
    showVoiceBanner('GPX-трек выгружен', 'command');
  }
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

// Track View Switcher: GPS Map <-> Offline Scheme
document.querySelectorAll('#segTrackView .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    trackViewMode = btn.dataset.trackView;
    document.querySelectorAll('#segTrackView .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    ui.gpsMapWrap.classList.toggle('hidden', trackViewMode !== 'gpsmap');
    ui.schemeMapWrap.classList.toggle('hidden', trackViewMode !== 'scheme');
    if (trackViewMode === 'gpsmap') {
      liveGpsMap.invalidateSize();
    } else {
      requestAnimationFrame(() => trackMap.render());
    }
  });
});

document.querySelectorAll('[data-map-style]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-map-style]').forEach((b) => b.classList.toggle('active', b === btn));
    liveGpsMap.setMapStyle(btn.dataset.mapStyle);
  });
});
ui.btnLocateMe.addEventListener('click', () => {
  liveGpsMap.locateUserNow((msg) => showVoiceBanner(msg, 'info'));
});
ui.btnGpsFitTrack.addEventListener('click', () => {
  const { points } = getDisplayedTrackData();
  if (points.length >= 2) liveGpsMap.fitTrackBounds(points);
  else liveGpsMap.locateUserNow();
});

ui.btnZoomIn.addEventListener('click', () => trackMap.zoomBy(1.35));
ui.btnZoomOut.addEventListener('click', () => trackMap.zoomBy(1 / 1.35));
ui.btnZoomFit.addEventListener('click', () => trackMap.resetView());
ui.chkMapPeaks.addEventListener('change', () => {
  trackMap.setShowPeakBadges(ui.chkMapPeaks.checked);
  const { points, descents } = getDisplayedTrackData();
  liveGpsMap.setTrackData(points, descents, ui.chkMapPeaks.checked);
});

// Voice test buttons
ui.btnSimWakeStart.addEventListener('click', () => voice.handleVoiceInput('старт'));
ui.btnSimSayNumber.addEventListener('click', () => {
  const num = Number(ui.inpSimThreshold.value) || 30;
  if (!voice.awaitingNumber) voice.handleVoiceInput(`старт ${num}`);
  else voice.handleVoiceInput(String(num));
});

// Settings controls
function syncSettingsUI() {
  ui.pcTestBar.style.display = settings.source === 'simulator' ? 'block' : 'none';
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
  if (sessionState === 'recording') applyKeepAwake(settings.keepAwake);
});

ui.btnClearTrips.addEventListener('click', () => {
  saveTripsList([]);
  persistedTrack = { points: [], descents: [], label: '' };
  clearMeasurePoints(false);
  renderRunsAndTotals();
  refreshAllUI();
  social.syncMyStats(userProfile, []);
});

window.addEventListener('resize', () => {
  hudElevationChart.render();
  trackMap.render();
  liveGpsMap.invalidateSize();
});

// Boot
initHoldRect();
applyTheme(settings.theme);
renderProfileUI();
syncSettingsUI();
updateControlsVisibility();

const recovered = recoverCrashCheckpointIfAny();
renderRunsAndTotals();
refreshAllUI();
refreshSocialUI();

if (!userProfile) {
  openOnboardingModal();
} else if (recovered) {
  showVoiceBanner(`Восстановлен заезд (${recovered.distanceKm} км)`, 'command');
}
