/**
 * SkiPulse Social & Unique Nicknames Service (Supabase REST + Local Demo Fallback)
 *
 * - Enforces unique nicknames (`nick_lower`), rejecting taken nicknames unless owned by this device's token.
 * - Syncs user stats (runs_count, total_time_sec, total_dist_km, max_speed_kmh, recent_runs).
 * - Sends friend requests by nickname, fetches incoming pending requests (for red "+1" badge),
 *   accepts/declines requests, and loads accepted friends with their live stats & recent runs!
 */

import { SUPABASE_DEFAULT_CONFIG } from './supabase-config.js';

const STORAGE_CLOUD_CFG = 'skipulse_supabase_cfg_v1';
const STORAGE_DEVICE_TOKEN = 'skipulse_device_token_v1';
const STORAGE_DEMO_DB = 'skipulse_demo_social_db_v1';

function getOrCreateDeviceToken() {
  try {
    let tok = localStorage.getItem(STORAGE_DEVICE_TOKEN);
    if (!tok) {
      tok = 'dev_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem(STORAGE_DEVICE_TOKEN, tok);
    }
    return tok;
  } catch {
    return 'dev_fallback';
  }
}

export function normalizeNick(raw) {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\s+/g, '_');
}

/**
 * Approved Respect Rating speed multipliers per 1 km ridden:
 * <10: x1 | 10-20: x2 | 20-30: x3 | 30-40: x4 | 40-55: x6 | 55-70: x8 | 70-85: x12 | 85+: x15
 */
export function getRespectMultiplier(maxKmh) {
  const s = Number(maxKmh) || 0;
  if (s < 10) return 1;
  if (s < 20) return 2;
  if (s < 30) return 3;
  if (s < 40) return 4;
  if (s < 55) return 6;
  if (s < 70) return 8;
  if (s < 85) return 12;
  return 15;
}

export function computeRunRespectPoints(distanceKm, maxKmh) {
  const d = Math.max(0, Number(distanceKm) || 0);
  if (d <= 0.005) return 0;
  const mult = getRespectMultiplier(maxKmh);
  return Math.max(1, Math.round(d * mult));
}

export function computeTotalRespectFromTrips(trips) {
  let sum = 0;
  for (const t of trips || []) {
    if (Number.isFinite(t.respectPts)) {
      sum += t.respectPts;
    } else {
      const dist = Number(t.distanceKmNum) || parseFloat(t.distanceKm) || 0;
      const maxS = Number(t.maxKmhNum) || parseFloat(t.maxKmh) || 0;
      sum += computeRunRespectPoints(dist, maxS);
    }
  }
  return Math.round(sum);
}

export class SkiSocialService {
  constructor() {
    this.deviceToken = getOrCreateDeviceToken();
    this.config = this._loadConfig();
    this._ensureDemoDb();
  }

  _loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_CLOUD_CFG) || 'null');
      const url = (saved?.url || SUPABASE_DEFAULT_CONFIG.url || '').trim().replace(/\/+$/, '');
      const anonKey = (saved?.anonKey || SUPABASE_DEFAULT_CONFIG.anonKey || '').trim();
      return { url, anonKey };
    } catch {
      return { url: '', anonKey: '' };
    }
  }

  saveCloudConfig(url, anonKey) {
    this.config = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      anonKey: String(anonKey || '').trim(),
    };
    try {
      localStorage.setItem(STORAGE_CLOUD_CFG, JSON.stringify(this.config));
    } catch { /* ignore */ }
  }

  isOnlineCloudConfigured() {
    return Boolean(this.config.url && this.config.anonKey);
  }

  async _sbFetch(path, options = {}) {
    const res = await fetch(`${this.config.url}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: this.config.anonKey,
        Authorization: `Bearer ${this.config.anonKey}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(txt || `HTTP ${res.status}`);
    }
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return res.json();
    }
    return null;
  }

  // ---------------- Demo Local Fallback DB (when Supabase URL not entered yet) ----------------

  _ensureDemoDb() {
    try {
      const raw = localStorage.getItem(STORAGE_DEMO_DB);
      if (raw) {
        const parsed = JSON.parse(raw);
        let mutated = false;
        if (parsed?.profiles?.maksim_ski) {
          if (!parsed.profiles.maksim_ski.respect_score) {
            parsed.profiles.maksim_ski.respect_score = 412;
            mutated = true;
          }
          if (parsed.profiles.maksim_ski.avatar === '⛷') {
            parsed.profiles.maksim_ski.avatar = 'helmet_male';
            mutated = true;
          }
        }
        if (parsed?.profiles?.katya_snow) {
          if (!parsed.profiles.katya_snow.respect_score) {
            parsed.profiles.katya_snow.respect_score = 138;
            mutated = true;
          }
          if (parsed.profiles.katya_snow.avatar === '🏂') {
            parsed.profiles.katya_snow.avatar = 'helmet_female';
            mutated = true;
          }
        }
        if (mutated) localStorage.setItem(STORAGE_DEMO_DB, JSON.stringify(parsed));
        return parsed;
      }
      const seed = {
        profiles: {
          maksim_ski: {
            nick_lower: 'maksim_ski',
            nickname: 'maksim_ski',
            device_token: 'demo_1',
            avatar: 'helmet_male',
            skill_level: 'pro',
            runs_count: 14,
            total_time_sec: 4920,
            total_dist_km: 42.6,
            max_speed_kmh: 81.45,
            respect_score: 412,
            recent_runs: [
              { date: '03 дек., 15:20', runTime: '04:12', distanceKm: '3.40', maxKmh: '81.45', respectPts: 41 },
              { date: '03 дек., 14:35', runTime: '03:48', distanceKm: '2.95', maxKmh: '74.18', respectPts: 35 },
              { date: '03 дек., 13:50', runTime: '04:05', distanceKm: '3.12', maxKmh: '69.30', respectPts: 25 },
            ],
          },
          katya_snow: {
            nick_lower: 'katya_snow',
            nickname: 'katya_snow',
            device_token: 'demo_2',
            avatar: 'helmet_female',
            skill_level: 'amateur',
            runs_count: 8,
            total_time_sec: 2640,
            total_dist_km: 19.8,
            max_speed_kmh: 58.92,
            respect_score: 138,
            recent_runs: [
              { date: '03 дек., 16:05', runTime: '03:55', distanceKm: '2.60', maxKmh: '58.92', respectPts: 21 },
              { date: '03 дек., 15:10', runTime: '04:20', distanceKm: '2.45', maxKmh: '53.10', respectPts: 15 },
            ],
          },
        },
        friendships: [],
      };
      localStorage.setItem(STORAGE_DEMO_DB, JSON.stringify(seed));
      return seed;
    } catch {
      return { profiles: {}, friendships: [] };
    }
  }

  _saveDemoDb(db) {
    try {
      localStorage.setItem(STORAGE_DEMO_DB, JSON.stringify(db));
    } catch { /* ignore */ }
  }

  // ---------------- 1. Register / Claim Unique Nickname ----------------

  /**
   * Checks if `nickname` is available (or already owned by this device) and registers/updates profile.
   * Returns { ok: true, profile } or { ok: false, error: '...' }
   */
  async claimNickname({ nickname, avatar, level, oldNickname = null, stats = null }) {
    const cleanNick = normalizeNick(nickname);
    if (cleanNick.length < 2) {
      return { ok: false, error: 'Ник должен быть минимум из 2 символов' };
    }
    if (!/^[a-zA-Zа-яА-ЯёЁ0-9_.-]+$/.test(cleanNick)) {
      return { ok: false, error: 'Используйте буквы, цифры или символ _ без пробелов' };
    }

    const nickLower = cleanNick.toLowerCase();
    const oldLower = oldNickname ? normalizeNick(oldNickname).toLowerCase() : null;

    if (this.isOnlineCloudConfigured()) {
      try {
        const existing = await this._sbFetch(
          `profiles?nick_lower=eq.${encodeURIComponent(nickLower)}&select=nick_lower,device_token`
        );
        if (existing && existing.length > 0 && existing[0].device_token !== this.deviceToken) {
          return { ok: false, error: `Ник @${cleanNick} уже занят другим райдером!` };
        }

        const payload = {
          nick_lower: nickLower,
          nickname: cleanNick,
          device_token: this.deviceToken,
          avatar: avatar || 'helmet_male',
          skill_level: level || 'amateur',
          updated_at: new Date().toISOString(),
          ...(stats || {}),
        };

        if (existing && existing.length > 0) {
          await this._sbFetch(`profiles?nick_lower=eq.${encodeURIComponent(nickLower)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload),
          });
        } else {
          // If changing nickname from oldLower on same device, remove or migrate old entry
          if (oldLower && oldLower !== nickLower) {
            await this._sbFetch(
              `profiles?nick_lower=eq.${encodeURIComponent(oldLower)}&device_token=eq.${encodeURIComponent(this.deviceToken)}`,
              { method: 'DELETE' }
            ).catch(() => {});
          }
          await this._sbFetch('profiles', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify(payload),
          });
        }

        return { ok: true, nickname: cleanNick, nickLower };
      } catch (err) {
        return { ok: false, error: `Ошибка связи с облаком: ${err.message}` };
      }
    }

    // Local Demo Cloud Fallback
    const db = this._ensureDemoDb();
    const found = db.profiles[nickLower];
    if (found && found.device_token !== this.deviceToken) {
      return { ok: false, error: `Ник @${cleanNick} уже занят! Попробуйте другой.` };
    }

    if (oldLower && oldLower !== nickLower && db.profiles[oldLower]?.device_token === this.deviceToken) {
      delete db.profiles[oldLower];
    }

    db.profiles[nickLower] = {
      ...(db.profiles[nickLower] || {
        runs_count: 0,
        total_time_sec: 0,
        total_dist_km: 0,
        max_speed_kmh: 0,
        recent_runs: [],
      }),
      nick_lower: nickLower,
      nickname: cleanNick,
      device_token: this.deviceToken,
      avatar: avatar || 'helmet_male',
      skill_level: level || 'amateur',
      ...(stats || {}),
    };

    // Seed one friendly incoming request from @katya_snow on very first registration in demo mode
    // so user can see how the "+1" notification & accept flow works right away!
    const hasAnyRelation = db.friendships.some(
      (f) => f.from_nick === nickLower || f.to_nick === nickLower
    );
    if (!hasAnyRelation && nickLower !== 'katya_snow') {
      db.friendships.push({
        id: Date.now(),
        from_nick: 'katya_snow',
        to_nick: nickLower,
        status: 'pending',
        created_at: new Date().toISOString(),
      });
    }

    this._saveDemoDb(db);
    return { ok: true, nickname: cleanNick, nickLower };
  }

  // ---------------- 2. Sync Own Stats to Cloud ----------------

  async syncMyStats(userProfile, trips) {
    if (!userProfile?.nickname) return;
    const nickLower = normalizeNick(userProfile.nickname).toLowerCase();

    let totalSec = 0;
    let totalDistKm = 0;
    let maxSpeedKmh = 0;
    for (const t of trips) {
      totalSec += Number(t.durationSec) || 0;
      totalDistKm += Number(t.distanceKmNum) || parseFloat(t.distanceKm) || 0;
      const m = Number(t.maxKmhNum) || parseFloat(t.maxKmh) || 0;
      if (m > maxSpeedKmh) maxSpeedKmh = m;
    }

    const respectScore = computeTotalRespectFromTrips(trips);

    const recentRuns = trips.slice(0, 10).map((t) => {
      const dist = Number(t.distanceKmNum || t.distanceKm || 0);
      const maxS = Number(t.maxKmhNum || t.maxKmh || 0);
      return {
        date: t.date,
        runTime: t.runTime,
        distanceKm: dist.toFixed(2),
        maxKmh: maxS.toFixed(2),
        respectPts: Number.isFinite(t.respectPts) ? t.respectPts : computeRunRespectPoints(dist, maxS),
      };
    });

    const statsPayload = {
      avatar: userProfile.avatar || 'helmet_male',
      skill_level: userProfile.level || 'amateur',
      runs_count: trips.length,
      total_time_sec: Math.round(totalSec),
      total_dist_km: Number(totalDistKm.toFixed(2)),
      max_speed_kmh: Number(maxSpeedKmh.toFixed(2)),
      respect_score: respectScore,
      recent_runs: recentRuns,
      updated_at: new Date().toISOString(),
    };

    if (this.isOnlineCloudConfigured()) {
      try {
        await this._sbFetch(`profiles?nick_lower=eq.${encodeURIComponent(nickLower)}`, {
          method: 'PATCH',
          body: JSON.stringify(statsPayload),
        });
      } catch { /* silent offline tolerance */ }
      return;
    }

    const db = this._ensureDemoDb();
    if (db.profiles[nickLower]) {
      db.profiles[nickLower] = { ...db.profiles[nickLower], ...statsPayload };
      this._saveDemoDb(db);
    }
  }

  // ---------------- 3. Send Friend Request by Nickname ----------------

  async sendFriendRequest(myNickname, targetNicknameRaw) {
    const me = normalizeNick(myNickname).toLowerCase();
    const target = normalizeNick(targetNicknameRaw).toLowerCase();

    if (!target) return { ok: false, error: 'Введите ник друга' };
    if (target === me) return { ok: false, error: 'Нельзя добавить самого себя' };

    if (this.isOnlineCloudConfigured()) {
      try {
        const targetProf = await this._sbFetch(
          `profiles?nick_lower=eq.${encodeURIComponent(target)}&select=nick_lower,nickname`
        );
        if (!targetProf || targetProf.length === 0) {
          return { ok: false, error: `Игрок @${target} не найден` };
        }

        const existing = await this._sbFetch(
          `friendships?or=(and(from_nick.eq.${encodeURIComponent(me)},to_nick.eq.${encodeURIComponent(target)}),and(from_nick.eq.${encodeURIComponent(target)},to_nick.eq.${encodeURIComponent(me)}))&select=id,status,from_nick`
        );
        if (existing && existing.length > 0) {
          const rel = existing[0];
          if (rel.status === 'accepted') {
            return { ok: false, error: `@${targetProf[0].nickname} уже у вас в друзьях!` };
          }
          if (rel.from_nick === target) {
            // They already sent us a request -> auto-accept!
            await this._sbFetch(`friendships?id=eq.${rel.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: 'accepted' }),
            });
            return { ok: true, message: `Встречная заявка принята! @${targetProf[0].nickname} теперь в друзьях.` };
          }
          return { ok: false, error: `Заявка @${targetProf[0].nickname} уже отправлена` };
        }

        await this._sbFetch('friendships', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ from_nick: me, to_nick: target, status: 'pending' }),
        });
        return { ok: true, message: `Заявка в друзья отправлена @${targetProf[0].nickname}!` };
      } catch (err) {
        return { ok: false, error: `Ошибка сети: ${err.message}` };
      }
    }

    // Local Demo Mode
    const db = this._ensureDemoDb();
    const targetProf = db.profiles[target];
    if (!targetProf) {
      return { ok: false, error: `Ник @${target} не найден (для теста попробуйте @maksim_ski)` };
    }

    const existing = db.friendships.find(
      (f) =>
        (f.from_nick === me && f.to_nick === target) ||
        (f.from_nick === target && f.to_nick === me)
    );
    if (existing) {
      if (existing.status === 'accepted') {
        return { ok: false, error: `@${targetProf.nickname} уже в списке друзей` };
      }
      existing.status = 'accepted';
      this._saveDemoDb(db);
      return { ok: true, message: `@${targetProf.nickname} добавлен в друзья!` };
    }

    // In demo mode with bots (@maksim_ski), auto-accept after 1.5s or immediately mark accepted so user can inspect!
    const isDemoBot = targetProf.device_token?.startsWith('demo_');
    db.friendships.push({
      id: Date.now(),
      from_nick: me,
      to_nick: target,
      status: isDemoBot ? 'accepted' : 'pending',
      created_at: new Date().toISOString(),
    });
    this._saveDemoDb(db);
    return {
      ok: true,
      message: isDemoBot
        ? `Заявка отправлена и принята @${targetProf.nickname}!`
        : `Заявка отправлена @${targetProf.nickname}!`,
    };
  }

  // ---------------- 4. Respond to Incoming Request ----------------

  async respondToRequest(requestId, accept = true) {
    if (this.isOnlineCloudConfigured()) {
      try {
        if (accept) {
          await this._sbFetch(`friendships?id=eq.${requestId}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'accepted' }),
          });
        } else {
          await this._sbFetch(`friendships?id=eq.${requestId}`, { method: 'DELETE' });
        }
        return true;
      } catch {
        return false;
      }
    }

    const db = this._ensureDemoDb();
    const idx = db.friendships.findIndex((f) => f.id === requestId);
    if (idx >= 0) {
      if (accept) db.friendships[idx].status = 'accepted';
      else db.friendships.splice(idx, 1);
      this._saveDemoDb(db);
    }
    return true;
  }

  // ---------------- 5. Fetch Friends & Pending Incoming Requests ----------------

  async fetchSocialState(myNickname) {
    if (!myNickname) return { incoming: [], outgoing: [], friends: [] };
    const me = normalizeNick(myNickname).toLowerCase();

    if (this.isOnlineCloudConfigured()) {
      try {
        const rels = await this._sbFetch(
          `friendships?or=(from_nick.eq.${encodeURIComponent(me)},to_nick.eq.${encodeURIComponent(me)})&select=id,from_nick,to_nick,status`
        );
        if (!rels || rels.length === 0) {
          return { incoming: [], outgoing: [], friends: [] };
        }

        const otherNicks = Array.from(
          new Set(rels.map((r) => (r.from_nick === me ? r.to_nick : r.from_nick)))
        );
        const inList = otherNicks.map((n) => `"${n.replace(/"/g, '')}"`).join(',');
        const profiles = otherNicks.length
          ? await this._sbFetch(`profiles?nick_lower=in.(${inList})&select=*`)
          : [];
        const profMap = {};
        for (const p of profiles || []) profMap[p.nick_lower] = p;

        const incoming = [];
        const outgoing = [];
        const friends = [];

        for (const r of rels) {
          const otherKey = r.from_nick === me ? r.to_nick : r.from_nick;
          const prof = profMap[otherKey] || { nick_lower: otherKey, nickname: otherKey, avatar: '⛷', skill_level: 'amateur' };
          if (r.status === 'accepted') {
            friends.push({ friendshipId: r.id, ...prof });
          } else if (r.to_nick === me) {
            incoming.push({ requestId: r.id, ...prof });
          } else {
            outgoing.push({ requestId: r.id, ...prof });
          }
        }
        return { incoming, outgoing, friends };
      } catch {
        return { incoming: [], outgoing: [], friends: [] };
      }
    }

    // Local Demo Mode
    const db = this._ensureDemoDb();
    const incoming = [];
    const outgoing = [];
    const friends = [];

    for (const r of db.friendships) {
      if (r.from_nick !== me && r.to_nick !== me) continue;
      const otherKey = r.from_nick === me ? r.to_nick : r.from_nick;
      const prof = db.profiles[otherKey] || { nick_lower: otherKey, nickname: otherKey, avatar: '⛷', skill_level: 'amateur' };
      if (r.status === 'accepted') {
        friends.push({ friendshipId: r.id, ...prof });
      } else if (r.to_nick === me) {
        incoming.push({ requestId: r.id, ...prof });
      } else {
        outgoing.push({ requestId: r.id, ...prof });
      }
    }

    return { incoming, outgoing, friends };
  }
}
