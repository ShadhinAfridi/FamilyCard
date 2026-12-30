// Cloudflare Worker for familycard-10n.pages.dev
// Edge API (Gemini & DeepSeek OCR + Cloudflare R2 Storage + Pages Edge Assets)

const PRIMARY_ORIGIN = 'https://familycard-10n.pages.dev';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://familycard-10n.pages.dev',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, If-None-Match, x-collector-token, x-device-session, x-fc-room, x-fc-client, x-admin-token, x-admin-session, x-migrate-secret',
  'Access-Control-Expose-Headers': 'ETag, X-FC-Cache, X-FC-Shard, X-FC-AI-Key-Pool',
  'Access-Control-Max-Age': '86400',
  'Vary': 'Origin'
};

function isAllowedCorsOrigin(origin, env = {}) {
  const o = String(origin || '').trim();
  if (!o) return true;
  if (o === PRIMARY_ORIGIN || o === 'https://fc.bhata.gov.bd') return true;
  if (/^https:\/\/[a-z0-9-]+\.familycard-10n\.pages\.dev$/i.test(o)) return true;
  if (/^chrome-extension:\/\/[a-p]{32}$/i.test(o)) return true;
  const isDev = String(env?.FC_ENVIRONMENT || '').toLowerCase() === 'development'
    && String(env?.FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV || '').toLowerCase() === 'true';
  if (isDev && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(o)) return true;
  const extras = String(env?.FC_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (extras.includes(o)) return true;
  return false;
}

function buildSecurityResponseHeaders(baseHeaders, request, env = {}, isBookmarkletAsset = false) {
  const out = new Headers(baseHeaders || {});
  const reqOrigin = String(request?.headers?.get?.('Origin') || '').trim();
  if (reqOrigin) {
    if (isAllowedCorsOrigin(reqOrigin, env) || (isBookmarkletAsset && reqOrigin === 'https://fc.bhata.gov.bd')) {
      out.set('Access-Control-Allow-Origin', reqOrigin);
    } else {
      out.delete('Access-Control-Allow-Origin');
    }
  } else {
    out.set('Access-Control-Allow-Origin', PRIMARY_ORIGIN);
  }
  const prevVary = out.get('Vary') || '';
  if (!/\borigin\b/i.test(prevVary)) {
    out.set('Vary', prevVary ? `${prevVary}, Origin` : 'Origin');
  }
  out.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  out.set('X-Content-Type-Options', 'nosniff');
  out.set('Referrer-Policy', 'no-referrer');
  out.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (!isBookmarkletAsset) {
    out.set('X-Frame-Options', 'DENY');
  }
  return out;
}

async function timingSafeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(sa)),
    crypto.subtle.digest('SHA-256', enc.encode(sb))
  ]);
  const ua = new Uint8Array(ha);
  const ub = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= (ua[i] ^ ub[i]);
  return diff === 0;
}

const R2_HOUSES_INDEX_KEY = 'indexes/houses_compact.json';
const R2_APPS_INDEX_KEY = 'indexes/apps_summary.json';
const R2_TIMERS_RECENT_KEY = 'indexes/timers_recent.json';
const R2_LOGS_RECENT_KEY = 'indexes/logs_recent.json';
const R2_ADMIN_CONFIG_KEY = 'admin/remote_config.json';
const R2_ADMIN_ROOM_TOKENS_KEY = 'admin/room_tokens.json';
const R2_ADMIN_AUDIT_LOG_KEY = 'admin/audit_log.json';

const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const DEVICE_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const EVENT_TICKET_TTL_MS = 60 * 1000;
let _lastAuthArtifactSweepMs = 0;

const _adminConfigBucketCache = new WeakMap();
const _adminRoomRegBucketCache = new WeakMap();
const _authLookupBucketCache = new WeakMap();
const AUTH_ISOLATE_CACHE_TTL_MS = 25 * 1000;

function getAuthBucketCacheMap(env) {
  const bucket = env && env.FC_MEDIA;
  if (!bucket || (bucket._store && typeof bucket._store.get === 'function')) return null;
  let map = _authLookupBucketCache.get(bucket);
  if (!map) {
    map = new Map();
    _authLookupBucketCache.set(bucket, map);
  }
  return map;
}

function readAuthIsolateCache(env, cacheKey) {
  const map = getAuthBucketCacheMap(env);
  if (!map) return { hit: false, value: null };
  const entry = map.get(cacheKey);
  if (!entry) return { hit: false, value: null };
  if ((Date.now() - entry.atMs) > AUTH_ISOLATE_CACHE_TTL_MS) {
    map.delete(cacheKey);
    return { hit: false, value: null };
  }
  return { hit: true, value: entry.value };
}

function writeAuthIsolateCache(env, cacheKey, value) {
  const map = getAuthBucketCacheMap(env);
  if (!map) return;
  if (map.size > 400) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(cacheKey, { atMs: Date.now(), value });
}

function invalidateAuthIsolateCache(env, cacheKey = '') {
  const map = getAuthBucketCacheMap(env);
  if (!map) return;
  if (!cacheKey) { map.clear(); return; }
  map.delete(cacheKey);
}

function defaultAdminRemoteConfig() {
  return {
    configVer: 1,
    updatedAtMs: 0,
    updatedBy: 'system',
    surfaces: {
      web: true,
      clone: true,
      bookmarklet: true,
      extension: true
    },
    maintenanceMessage: 'সিস্টেম রক্ষণাবেক্ষণের কাজ চলছে। অনুগ্রহ করে কিছুক্ষণ পরে চেষ্টা করুন।',
    announcement: {
      enabled: false,
      level: 'info',
      title: '',
      text: '',
      updatedAtMs: 0
    },
    features: {
      ocrEnabled: true,
      autoPilot: true,
      aiSupervisor: true,
      nearbyRadar: true,
      csvExport: true,
      autoDraftCloud: true,
      allowNewSubmissions: true
    },
    ai: {
      defaultProvider: 'economy',
      defaultGeminiModel: 'gemini-3.1-flash-lite',
      forceProvider: false,
      serverOcrEnabled: true,
      maxOcrPerHour: 60
    },
    defaults: {
      division: '',
      district: '',
      upazila: '',
      union: '',
      ward: '',
      villages: []
    },
    versions: {
      minBookmarkletVersion: '',
      minCloneVersion: ''
    }
  };
}

function sanitizeAdminRemoteConfig(raw = {}, prev = null) {
  const base = prev ? { ...defaultAdminRemoteConfig(), ...prev } : defaultAdminRemoteConfig();
  const src = raw && typeof raw === 'object' ? raw : {};
  const surfacesSrc = src.surfaces && typeof src.surfaces === 'object' ? src.surfaces : {};
  const annSrc = src.announcement && typeof src.announcement === 'object' ? src.announcement : {};
  const featSrc = src.features && typeof src.features === 'object' ? src.features : {};
  const aiSrc = src.ai && typeof src.ai === 'object' ? src.ai : {};
  const defSrc = src.defaults && typeof src.defaults === 'object' ? src.defaults : {};
  const verSrc = src.versions && typeof src.versions === 'object' ? src.versions : {};
  const allowedProviders = ['economy', 'gemini', 'gemini_lite', 'gemini_free', 'deepseek', 'auto'];
  const allowedLevels = ['info', 'warning', 'urgent', 'success'];
  const rawVillages = Array.isArray(defSrc.villages)
    ? defSrc.villages
    : (typeof defSrc.villages === 'string' ? defSrc.villages.split(/[\n,]+/) : (base.defaults?.villages || []));
  const villages = Array.from(new Set(rawVillages.map((v) => String(v || '').trim().slice(0, 80)).filter(Boolean))).slice(0, 120);
  const maxOcr = Math.min(500, Math.max(5, Math.round(Number(aiSrc.maxOcrPerHour ?? base.ai?.maxOcrPerHour ?? 60) || 60)));
  return {
    configVer: Math.max(1, Number(src.configVer ?? base.configVer ?? 1) || 1),
    updatedAtMs: Number(src.updatedAtMs ?? base.updatedAtMs ?? 0) || 0,
    updatedBy: String(src.updatedBy ?? base.updatedBy ?? 'admin').slice(0, 64),
    surfaces: {
      web: surfacesSrc.web !== undefined ? Boolean(surfacesSrc.web) : Boolean(base.surfaces.web),
      clone: surfacesSrc.clone !== undefined ? Boolean(surfacesSrc.clone) : Boolean(base.surfaces.clone),
      bookmarklet: surfacesSrc.bookmarklet !== undefined ? Boolean(surfacesSrc.bookmarklet) : Boolean(base.surfaces.bookmarklet),
      extension: surfacesSrc.extension !== undefined ? Boolean(surfacesSrc.extension) : Boolean(base.surfaces.extension)
    },
    maintenanceMessage: String(src.maintenanceMessage ?? base.maintenanceMessage ?? '').trim().slice(0, 500) || defaultAdminRemoteConfig().maintenanceMessage,
    announcement: {
      enabled: annSrc.enabled !== undefined ? Boolean(annSrc.enabled) : Boolean(base.announcement.enabled),
      level: allowedLevels.includes(annSrc.level) ? annSrc.level : (allowedLevels.includes(base.announcement.level) ? base.announcement.level : 'info'),
      title: String(annSrc.title ?? base.announcement.title ?? '').trim().slice(0, 120),
      text: String(annSrc.text ?? base.announcement.text ?? '').trim().slice(0, 600),
      updatedAtMs: Number(annSrc.updatedAtMs ?? base.announcement.updatedAtMs ?? 0) || 0
    },
    features: {
      ocrEnabled: featSrc.ocrEnabled !== undefined ? Boolean(featSrc.ocrEnabled) : Boolean(base.features.ocrEnabled),
      autoPilot: featSrc.autoPilot !== undefined ? Boolean(featSrc.autoPilot) : Boolean(base.features.autoPilot),
      aiSupervisor: featSrc.aiSupervisor !== undefined ? Boolean(featSrc.aiSupervisor) : Boolean(base.features.aiSupervisor),
      nearbyRadar: featSrc.nearbyRadar !== undefined ? Boolean(featSrc.nearbyRadar) : Boolean(base.features.nearbyRadar),
      csvExport: featSrc.csvExport !== undefined ? Boolean(featSrc.csvExport) : Boolean(base.features.csvExport),
      autoDraftCloud: featSrc.autoDraftCloud !== undefined ? Boolean(featSrc.autoDraftCloud) : Boolean(base.features.autoDraftCloud),
      allowNewSubmissions: featSrc.allowNewSubmissions !== undefined ? Boolean(featSrc.allowNewSubmissions) : Boolean(base.features.allowNewSubmissions)
    },
    ai: {
      defaultProvider: allowedProviders.includes(aiSrc.defaultProvider) ? aiSrc.defaultProvider : (base.ai.defaultProvider || 'economy'),
      defaultGeminiModel: String(aiSrc.defaultGeminiModel ?? base.ai.defaultGeminiModel ?? 'gemini-3.1-flash-lite').trim().slice(0, 64) || 'gemini-3.1-flash-lite',
      forceProvider: aiSrc.forceProvider !== undefined ? Boolean(aiSrc.forceProvider) : Boolean(base.ai.forceProvider),
      serverOcrEnabled: aiSrc.serverOcrEnabled !== undefined ? Boolean(aiSrc.serverOcrEnabled) : Boolean(base.ai.serverOcrEnabled),
      maxOcrPerHour: maxOcr
    },
    defaults: {
      division: String(defSrc.division ?? base.defaults.division ?? '').trim().slice(0, 80),
      district: String(defSrc.district ?? base.defaults.district ?? '').trim().slice(0, 80),
      upazila: String(defSrc.upazila ?? base.defaults.upazila ?? '').trim().slice(0, 80),
      union: String(defSrc.union ?? base.defaults.union ?? '').trim().slice(0, 80),
      ward: String(defSrc.ward ?? base.defaults.ward ?? '').trim().slice(0, 40),
      villages
    },
    versions: {
      minBookmarkletVersion: String(verSrc.minBookmarkletVersion ?? base.versions.minBookmarkletVersion ?? '').trim().slice(0, 32),
      minCloneVersion: String(verSrc.minCloneVersion ?? base.versions.minCloneVersion ?? '').trim().slice(0, 32)
    }
  };
}

async function readAdminRemoteConfig(env, opts = {}) {
  const bucket = env && env.FC_MEDIA;
  const now = Date.now();
  if (!opts.bypassCache && bucket && _adminConfigBucketCache.has(bucket)) {
    const cached = _adminConfigBucketCache.get(bucket);
    if (cached && (now - cached.atMs) < 5000) return cached.data;
  }
  try {
    const raw = await r2ReadJson(env, R2_ADMIN_CONFIG_KEY, null);
    const data = sanitizeAdminRemoteConfig(raw || {});
    if (bucket) _adminConfigBucketCache.set(bucket, { atMs: now, data });
    return data;
  } catch (_) {
    return defaultAdminRemoteConfig();
  }
}

async function writeAdminRemoteConfig(env, nextRaw, updatedBy = 'admin') {
  const now = Date.now();
  const res = await r2UpdateJsonWithCas(env, R2_ADMIN_CONFIG_KEY, () => defaultAdminRemoteConfig(), (cur) => {
    const prev = sanitizeAdminRemoteConfig(cur || {});
    const merged = sanitizeAdminRemoteConfig(nextRaw, prev);
    merged.configVer = Math.max(prev.configVer + 1, now);
    merged.updatedAtMs = now;
    merged.updatedBy = String(updatedBy || 'admin').slice(0, 64);
    return { data: merged, result: { ok: true, config: merged } };
  });
  const saved = res?.config || sanitizeAdminRemoteConfig(nextRaw);
  if (env && env.FC_MEDIA) _adminConfigBucketCache.set(env.FC_MEDIA, { atMs: now, data: saved });
  return saved;
}

async function readAdminRoomRegistry(env, opts = {}) {
  const bucket = env && env.FC_MEDIA;
  const now = Date.now();
  if (!opts.bypassCache && bucket && _adminRoomRegBucketCache.has(bucket)) {
    const cached = _adminRoomRegBucketCache.get(bucket);
    if (cached && (now - cached.atMs) < 5000) return cached.data;
  }
  try {
    const doc = await r2ReadJson(env, R2_ADMIN_ROOM_TOKENS_KEY, () => ({ rooms: {} }));
    const rooms = (doc && doc.rooms && typeof doc.rooms === 'object' && !Array.isArray(doc.rooms)) ? doc.rooms : {};
    const normalized = { rooms: {} };
    for (const [k, v] of Object.entries(rooms)) {
      if (!v || typeof v !== 'object') continue;
      const rc = normalizeWorkerRoomCode(k);
      normalized.rooms[rc] = {
        label: String(v.label || '').trim().slice(0, 80),
        paused: Boolean(v.paused),
        tokens: Array.from(new Set((Array.isArray(v.tokens) ? v.tokens : []).map((t) => String(t || '').trim()).filter((t) => t.length >= 6))).slice(0, 20),
        createdAtMs: Number(v.createdAtMs || 0),
        updatedAtMs: Number(v.updatedAtMs || 0)
      };
    }
    if (bucket) _adminRoomRegBucketCache.set(bucket, { atMs: now, data: normalized });
    return normalized;
  } catch (_) {
    return { rooms: {} };
  }
}

async function getEffectiveRoomAuthInfo(env, roomCode) {
  const rc = normalizeWorkerRoomCode(roomCode);
  const envMap = parseWorkerRoomTokenMap(env.FC_COLLECTOR_ROOM_TOKENS);
  const envTokens = envMap.get(rc) ? Array.from(envMap.get(rc)) : [];
  const reg = await readAdminRoomRegistry(env);
  const regEntry = reg.rooms[rc] || null;
  const dynamicTokens = Array.isArray(regEntry?.tokens) ? regEntry.tokens : [];
  const tokens = new Set([...envTokens, ...dynamicTokens]);
  return {
    room: rc,
    tokens,
    envTokenCount: envTokens.length,
    dynamicTokenCount: dynamicTokens.length,
    paused: Boolean(regEntry?.paused),
    label: String(regEntry?.label || '')
  };
}

async function appendAdminAuditLog(env, entry = {}) {
  try {
    const now = Date.now();
    const rec = {
      id: `aud_${now}_${Math.random().toString(36).slice(2, 7)}`,
      ts: now,
      iso: new Date(now).toISOString(),
      action: String(entry.action || 'admin_action').slice(0, 64),
      target: String(entry.target || '').slice(0, 120),
      detail: String(entry.detail || '').slice(0, 400),
      actor: String(entry.actor || 'admin').slice(0, 64)
    };
    await r2UpdateJsonWithCas(env, R2_ADMIN_AUDIT_LOG_KEY, () => ({ logs: [] }), (cur) => {
      const prev = Array.isArray(cur?.logs) ? cur.logs : [];
      return { data: { logs: [rec, ...prev].slice(0, 250) }, result: { ok: true } };
    }, 4);
  } catch (_) {}
}

async function sweepExpiredR2AuthArtifacts(env, opts = {}) {
  const now = Date.now();
  const force = Boolean(opts && opts.force);
  if (!force && (now - _lastAuthArtifactSweepMs) < 30 * 60 * 1000) return 0;
  _lastAuthArtifactSweepMs = now;
  let deleted = 0;
  try {
    const bucket = getMediaBucket(env);
    if (typeof bucket.list !== 'function' || typeof bucket.delete !== 'function') return 0;
    const limit = force ? 200 : 40;
    for (const prefix of ['auth/event-tickets/', 'pairing/', 'auth/sessions/', 'auth/admin-sessions/']) {
      const listing = await bucket.list({ prefix, limit }).catch(() => null);
      const objs = Array.isArray(listing?.objects) ? listing.objects : [];
      for (const obj of objs) {
        if (!obj?.key) continue;
        const rec = await r2ReadJson(env, obj.key, null).catch(() => null);
        if (!rec || (Number(rec.expiresAtMs || 0) > 0 && Number(rec.expiresAtMs) < now) || rec.used === true) {
          await bucket.delete(obj.key).catch(() => {});
          deleted++;
        }
      }
    }
  } catch (_) {}
  return deleted;
}

function parseWorkerRoomTokenMap(raw = '') {
  let parsed;
  try { parsed = JSON.parse(String(raw || '{}')); } catch (_) { return new Map(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
  const result = new Map();
  for (const [room, values] of Object.entries(parsed)) {
    const tokens = Array.isArray(values) ? values : [values];
    const clean = tokens.map((v) => String(v || '').trim()).filter(Boolean);
    if (clean.length) result.set(normalizeWorkerRoomCode(room), new Set(clean));
  }
  return result;
}

function generateWorkerDeviceSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashWorkerDeviceSessionToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token || '')));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function getMediaBucket(env = {}) {
  const bucket = env && env.FC_MEDIA;
  if (!bucket || typeof bucket.get !== 'function' || typeof bucket.put !== 'function') {
    const err = new Error('Cloudflare R2 binding (FC_MEDIA) অনুপস্থিত।');
    err.statusCode = 500;
    throw err;
  }
  return bucket;
}

async function r2ReadWithEtag(env, key, defaultVal = null) {
  const bucket = getMediaBucket(env);
  const obj = await bucket.get(key);
  if (!obj) return { exists: false, etag: '', data: typeof defaultVal === 'function' ? defaultVal() : defaultVal };
  let data = null;
  try {
    data = typeof obj.json === 'function' ? await obj.json() : JSON.parse(await obj.text());
  } catch (_) {
    data = typeof defaultVal === 'function' ? defaultVal() : defaultVal;
  }
  return { exists: true, etag: obj.etag || '', data };
}

const _r2IndexIsolateCache = new WeakMap();
const _r2InFlightReads = new WeakMap();
const R2_INDEX_CACHE_TTL_MS = 15 * 1000;
const R2_ROOM_STATE_CACHE_TTL_MS = 4 * 1000;
const R2_ROOM_PEERS_CACHE_TTL_MS = 8 * 1000;
const R2_CACHEABLE_INDEX_KEYS = new Set([R2_APPS_INDEX_KEY, R2_HOUSES_INDEX_KEY]);

function roomAppsIndexKey(room) {
  return `indexes/rooms/${normalizeWorkerRoomCode(room)}/apps_summary.json`;
}

function roomHousesIndexKey(room) {
  return `indexes/rooms/${normalizeWorkerRoomCode(room)}/houses_compact.json`;
}

function getR2KeyCacheTtlMs(key) {
  const k = String(key || '');
  if (!k) return 0;
  if (R2_CACHEABLE_INDEX_KEYS.has(k)) return R2_INDEX_CACHE_TTL_MS;
  if (/^indexes\/rooms\/[A-Z0-9_-]+\/(?:apps_summary|houses_compact)\.json$/.test(k)) return R2_INDEX_CACHE_TTL_MS;
  if (/^rooms\/[A-Z0-9_-]+\/state\.json$/.test(k)) return R2_ROOM_STATE_CACHE_TTL_MS;
  if (/^rooms\/[A-Z0-9_-]+\/peers\.json$/.test(k)) return R2_ROOM_PEERS_CACHE_TTL_MS;
  if (/^collectors\/[A-Z0-9_-]+\.json$/.test(k)) return R2_INDEX_CACHE_TTL_MS;
  return 0;
}

function getR2IndexCacheMap(env) {
  const bucket = env && env.FC_MEDIA;
  if (!bucket || (bucket._store && typeof bucket._store.get === 'function')) return null;
  let map = _r2IndexIsolateCache.get(bucket);
  if (!map) {
    map = new Map();
    _r2IndexIsolateCache.set(bucket, map);
  }
  return map;
}

function getR2InFlightMap(env) {
  const bucket = env && env.FC_MEDIA;
  if (!bucket) return null;
  let map = _r2InFlightReads.get(bucket);
  if (!map) {
    map = new Map();
    _r2InFlightReads.set(bucket, map);
  }
  return map;
}

function invalidateR2IsolateCache(env, key) {
  const map = getR2IndexCacheMap(env);
  if (map) map.delete(String(key || ''));
}

async function r2ReadJson(env, key, defaultVal = null) {
  const ttlMs = getR2KeyCacheTtlMs(key);
  if (ttlMs > 0) {
    const map = getR2IndexCacheMap(env);
    if (map) {
      const hit = map.get(key);
      if (hit && (Date.now() - hit.atMs) <= ttlMs) {
        return hit.data;
      }
    }
  }
  // Singleflight in-flight read coalescing: deduplicate concurrent R2 GETs for the same key
  const inFlight = getR2InFlightMap(env);
  if (inFlight && inFlight.has(key)) {
    const shared = await inFlight.get(key);
    return shared.exists ? shared.data : (typeof defaultVal === 'function' ? defaultVal() : defaultVal);
  }
  const readPromise = r2ReadWithEtag(env, key, defaultVal);
  if (inFlight) inFlight.set(key, readPromise);
  let res;
  try {
    res = await readPromise;
  } finally {
    if (inFlight && inFlight.get(key) === readPromise) inFlight.delete(key);
  }
  if (ttlMs > 0 && res.exists && res.data) {
    const map = getR2IndexCacheMap(env);
    if (map) {
      if (map.size > 200) {
        const oldestKey = map.keys().next().value;
        if (oldestKey) map.delete(oldestKey);
      }
      map.set(key, { atMs: Date.now(), data: res.data });
    }
  }
  return res.data;
}

async function r2PutJson(env, key, data, opts = {}) {
  const bucket = getMediaBucket(env);
  const body = JSON.stringify(data);
  const putOpts = {
    httpMetadata: { contentType: 'application/json' },
    ...(opts.onlyIf ? { onlyIf: opts.onlyIf } : {})
  };
  try {
    const res = await bucket.put(key, body, putOpts);
    if (getR2KeyCacheTtlMs(key) > 0) {
      const map = getR2IndexCacheMap(env);
      if (map) map.set(key, { atMs: Date.now(), data });
    }
    return res;
  } catch (err) {
    if (opts.onlyIf && /precondition|412|etag|conflict/i.test(String(err?.message || err))) {
      return null;
    }
    throw err;
  }
}

// Per-room index sharding with transparent zero-downtime fallback to legacy global index
async function r2ReadRoomAppsIndex(env, roomFilter = '', ctx = null) {
  const cleanRoom = roomFilter ? normalizeWorkerRoomCode(roomFilter) : '';
  if (!cleanRoom) {
    const globalIdx = await r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }));
    return { apps: globalIdx?.apps || {}, sharded: false, shardKey: R2_APPS_INDEX_KEY };
  }
  const sKey = roomAppsIndexKey(cleanRoom);
  const shard = await r2ReadJson(env, sKey, null).catch(() => null);
  if (shard && shard.sharded === true && shard.apps && typeof shard.apps === 'object') {
    return { apps: shard.apps, sharded: true, shardKey: sKey };
  }
  const globalIdx = await r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }));
  const roomApps = {};
  for (const [id, rawApp] of Object.entries(globalIdx?.apps || {})) {
    const rc = normalizeWorkerRoomCode(rawApp?.roomCode || rawApp?.room_code || 'FC-101');
    if (rc === cleanRoom) roomApps[id] = rawApp;
  }
  if (Object.keys(roomApps).length > 0 && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(
      r2PutJson(env, sKey, { room: cleanRoom, sharded: true, updatedAtMs: Date.now(), apps: roomApps }).catch(() => {})
    );
  }
  return { apps: roomApps, sharded: false, shardKey: R2_APPS_INDEX_KEY };
}

async function r2SyncRoomAppsShard(env, room, mutatorFn, ctx = null) {
  const cleanRoom = normalizeWorkerRoomCode(room || 'FC-101');
  const sKey = roomAppsIndexKey(cleanRoom);
  const work = (async () => {
    const existing = await r2ReadWithEtag(env, sKey, null).catch(() => ({ exists: false, etag: '', data: null }));
    let seedRead = existing;
    if (!existing?.exists || !existing?.data?.sharded) {
      const globalIdx = await r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} })).catch(() => ({ apps: {} }));
      const roomApps = {};
      for (const [id, rawApp] of Object.entries(globalIdx?.apps || {})) {
        if (normalizeWorkerRoomCode(rawApp?.roomCode || rawApp?.room_code || 'FC-101') === cleanRoom) {
          roomApps[id] = rawApp;
        }
      }
      seedRead = { exists: Boolean(existing?.exists), etag: existing?.etag || '', data: { room: cleanRoom, sharded: true, apps: roomApps } };
    }
    await r2UpdateJsonWithCas(env, sKey, () => ({ room: cleanRoom, sharded: true, apps: {} }), (doc) => {
      const nextMap = { ...(doc?.apps || {}) };
      mutatorFn(nextMap);
      return { data: { room: cleanRoom, sharded: true, updatedAtMs: Date.now(), apps: nextMap }, result: { ok: true } };
    }, 4, seedRead).catch(() => {});
  })();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
  else await work;
}

async function r2ReadRoomHousesIndex(env, roomFilter = '', ctx = null) {
  const cleanRoom = roomFilter ? normalizeWorkerRoomCode(roomFilter) : '';
  if (!cleanRoom) {
    const globalIdx = await r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }));
    return { houses: globalIdx?.houses || {}, cards: globalIdx?.cards || {}, sharded: false, shardKey: R2_HOUSES_INDEX_KEY };
  }
  const sKey = roomHousesIndexKey(cleanRoom);
  const shard = await r2ReadJson(env, sKey, null).catch(() => null);
  if (shard && shard.sharded === true && shard.houses && typeof shard.houses === 'object') {
    return { houses: shard.houses, cards: shard.cards || {}, sharded: true, shardKey: sKey };
  }
  const globalIdx = await r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }));
  const roomHouses = {};
  const roomCards = {};
  for (const [id, h] of Object.entries(globalIdx?.houses || {})) {
    if (normalizeWorkerRoomCode(h?.room_code || '') === cleanRoom) roomHouses[id] = h;
  }
  for (const [id, c] of Object.entries(globalIdx?.cards || {})) {
    if (normalizeWorkerRoomCode(c?.room_code || '') === cleanRoom) roomCards[id] = c;
  }
  if ((Object.keys(roomHouses).length > 0 || Object.keys(roomCards).length > 0) && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(
      r2PutJson(env, sKey, { room: cleanRoom, sharded: true, updatedAtMs: Date.now(), houses: roomHouses, cards: roomCards }).catch(() => {})
    );
  }
  return { houses: roomHouses, cards: roomCards, sharded: false, shardKey: R2_HOUSES_INDEX_KEY };
}

async function r2SyncRoomHousesShard(env, room, mutatorFn, ctx = null) {
  const cleanRoom = normalizeWorkerRoomCode(room || 'FC-101');
  const sKey = roomHousesIndexKey(cleanRoom);
  const work = (async () => {
    const existing = await r2ReadWithEtag(env, sKey, null).catch(() => ({ exists: false, etag: '', data: null }));
    let seedRead = existing;
    if (!existing?.exists || !existing?.data?.sharded) {
      const globalIdx = await r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} })).catch(() => ({ houses: {}, cards: {} }));
      const roomHouses = {};
      const roomCards = {};
      for (const [id, h] of Object.entries(globalIdx?.houses || {})) {
        if (normalizeWorkerRoomCode(h?.room_code || '') === cleanRoom) roomHouses[id] = h;
      }
      for (const [id, c] of Object.entries(globalIdx?.cards || {})) {
        if (normalizeWorkerRoomCode(c?.room_code || '') === cleanRoom) roomCards[id] = c;
      }
      seedRead = { exists: Boolean(existing?.exists), etag: existing?.etag || '', data: { room: cleanRoom, sharded: true, houses: roomHouses, cards: roomCards } };
    }
    await r2UpdateJsonWithCas(env, sKey, () => ({ room: cleanRoom, sharded: true, houses: {}, cards: {} }), (doc) => {
      const houses = { ...(doc?.houses || {}) };
      const cards = { ...(doc?.cards || {}) };
      mutatorFn(houses, cards);
      return { data: { room: cleanRoom, sharded: true, updatedAtMs: Date.now(), houses, cards }, result: { ok: true } };
    }, 4, seedRead).catch(() => {});
  })();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
  else await work;
}

// Fast deterministic Weak ETag + Conditional 304 Not Modified helpers
function fnv1aHex(str = '') {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ ((c + i) & 0xff), 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0')) + ((h2 >>> 0).toString(16).padStart(8, '0'));
}

function makeWeakEtag(prefix, parts = []) {
  const sig = fnv1aHex(parts.map((p) => String(p ?? '')).join('|'));
  return `W/"${String(prefix || 'fc')}-${sig}"`;
}

function checkConditionalNotModified(request, etag, baseHeaders = {}) {
  if (!request || !etag) return null;
  const inm = String(request.headers?.get?.('If-None-Match') || '').trim();
  if (!inm) return null;
  const cleanTarget = etag.replace(/^W\//i, '').trim();
  const candidates = inm.split(',').map((s) => s.trim());
  const matched = candidates.some((c) => c === '*' || c === etag || c.replace(/^W\//i, '').trim() === cleanTarget);
  if (!matched) return null;
  return new Response(null, {
    status: 304,
    headers: {
      ...baseHeaders,
      ETag: etag,
      'X-FC-Cache': 'REVALIDATED'
    }
  });
}

function computeMediaBundleHash(mediaObj = {}) {
  if (!mediaObj || typeof mediaObj !== 'object') return '';
  const keys = ['photoData', 'signatureData', 'houseData', 'nidFrontData', 'nidBackData'];
  const parts = [];
  for (const k of keys) {
    const v = String(mediaObj[k] || '').trim();
    if (!v) continue;
    const len = v.length;
    const mid = Math.floor(len / 2);
    parts.push(`${k}:${len}:${v.slice(0, 48)}:${v.slice(mid, mid + 32)}:${v.slice(-32)}`);
  }
  return parts.length ? fnv1aHex(parts.join('|')) : '';
}

// AI Provider Multi-Key Pool, Adaptive Health Router & SHA-256 OCR Deduplication Cache
const _aiKeyCooldowns = new Map();
const _aiKeyRrCursor = { gemini: 0, deepseek: 0 };
const _aiProviderHealth = {
  gemini: { ewmaMs: 2200, errStreak: 0, degradedUntilMs: 0 },
  deepseek: { ewmaMs: 1800, errStreak: 0, degradedUntilMs: 0 }
};
const _ocrResultDedupCache = new Map();
const OCR_DEDUP_CACHE_TTL_MS = 15 * 60 * 1000;
const OCR_DEDUP_CACHE_MAX = 120;

function parseWorkerKeyPool(userKey = '', envPrimary = '', envPool = '') {
  const seen = new Set();
  const out = [];
  const pushMany = (raw) => {
    for (const part of String(raw || '').split(/[\s,;]+/)) {
      const k = part.trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
  };
  if (userKey && String(userKey).trim()) {
    pushMany(userKey);
  }
  pushMany(envPrimary);
  pushMany(envPool);
  return out;
}

function getOrderedHealthyKeyPool(provider, keys = []) {
  if (!Array.isArray(keys) || keys.length <= 1) return Array.isArray(keys) ? [...keys] : [];
  const now = Date.now();
  const healthy = [];
  const cooled = [];
  for (const k of keys) {
    const cdKey = `${provider}:${fnv1aHex(k)}`;
    const until = Number(_aiKeyCooldowns.get(cdKey) || 0);
    if (until > now) cooled.push({ k, until });
    else healthy.push(k);
  }
  if (healthy.length > 1) {
    const start = (_aiKeyRrCursor[provider] || 0) % healthy.length;
    _aiKeyRrCursor[provider] = (start + 1) % healthy.length;
    const rotated = [...healthy.slice(start), ...healthy.slice(0, start)];
    cooled.sort((a, b) => a.until - b.until);
    return [...rotated, ...cooled.map((x) => x.k)];
  }
  cooled.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooled.map((x) => x.k)];
}

function markAiKeyCooldown(provider, key, durationMs = 60000) {
  if (!key) return;
  const cdKey = `${provider}:${fnv1aHex(key)}`;
  _aiKeyCooldowns.set(cdKey, Date.now() + Math.max(5000, Number(durationMs) || 60000));
  if (_aiKeyCooldowns.size > 64) {
    const now = Date.now();
    for (const [k, until] of _aiKeyCooldowns.entries()) {
      if (until <= now) _aiKeyCooldowns.delete(k);
    }
  }
}

function recordAiProviderOutcome(provider, ok, latencyMs = 0) {
  const st = _aiProviderHealth[provider];
  if (!st) return;
  if (ok) {
    st.errStreak = 0;
    st.degradedUntilMs = 0;
    if (latencyMs > 0) st.ewmaMs = Math.round(st.ewmaMs * 0.7 + latencyMs * 0.3);
  } else {
    st.errStreak += 1;
    if (st.errStreak >= 2) {
      st.degradedUntilMs = Date.now() + Math.min(120000, 20000 * st.errStreak);
    }
  }
}

function isAiProviderDegraded(provider) {
  const st = _aiProviderHealth[provider];
  return Boolean(st && st.degradedUntilMs > Date.now());
}

function getCachedOcrResult(cacheKey) {
  if (!cacheKey) return null;
  const hit = _ocrResultDedupCache.get(cacheKey);
  if (!hit) return null;
  if ((Date.now() - hit.atMs) > OCR_DEDUP_CACHE_TTL_MS) {
    _ocrResultDedupCache.delete(cacheKey);
    return null;
  }
  return hit.data ? JSON.parse(JSON.stringify(hit.data)) : null;
}

function setCachedOcrResult(cacheKey, data) {
  if (!cacheKey || !data || typeof data !== 'object') return;
  if (_ocrResultDedupCache.size >= OCR_DEDUP_CACHE_MAX) {
    const oldest = _ocrResultDedupCache.keys().next().value;
    if (oldest) _ocrResultDedupCache.delete(oldest);
  }
  _ocrResultDedupCache.set(cacheKey, { atMs: Date.now(), data: JSON.parse(JSON.stringify(data)) });
}

async function r2UpdateJsonWithCas(env, key, defaultFactory, mutatorFn, maxRetries = 6, initialRead = null) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const cur = (attempt === 0 && initialRead) ? initialRead : await r2ReadWithEtag(env, key, defaultFactory);
    const out = await mutatorFn(cur.data, cur);
    if (out && out.abort) {
      return out.result !== undefined ? out.result : { ok: false, aborted: true, conflict: Boolean(out.conflict), status: out.status || 409, data: cur.data, error: out.error };
    }
    const nextData = out && 'data' in out ? out.data : out;
    const onlyIf = cur.exists && cur.etag
      ? { etagMatches: cur.etag }
      : { etagDoesNotMatch: '*' };
    const putRes = await r2PutJson(env, key, nextData, { onlyIf });
    if (putRes) {
      return out && out.result !== undefined ? out.result : { ok: true, data: nextData, etag: putRes.etag || '' };
    }
    const waitMs = 15 + Math.floor(Math.random() * 35) * (attempt + 1);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  const conflictErr = new Error('একই সময়ে একাধিক আপডেটের কারণে রাইট কনফ্লিক্ট হয়েছে — আবার চেষ্টা করুন।');
  conflictErr.statusCode = 409;
  throw conflictErr;
}

function parseRetryAfterMs(headersOrRes, retryIdx = 0, maxCapMs = 6000) {
  const hdrs = headersOrRes && headersOrRes.headers ? headersOrRes.headers : headersOrRes;
  let headerVal = '';
  try {
    if (hdrs && typeof hdrs.get === 'function') {
      headerVal = String(hdrs.get('retry-after') || hdrs.get('Retry-After') || '').trim();
    } else if (hdrs && typeof hdrs === 'object') {
      headerVal = String(hdrs['retry-after'] || hdrs['Retry-After'] || '').trim();
    }
  } catch (_) {}
  if (headerVal) {
    const asNum = Number(headerVal);
    if (Number.isFinite(asNum) && asNum >= 0) {
      return { delayMs: Math.min(maxCapMs, Math.max(250, Math.round(asNum * 1000))), rawMs: Math.round(asNum * 1000), fromHeader: true };
    }
    const parsedDate = Date.parse(headerVal);
    if (Number.isFinite(parsedDate)) {
      const rawMs = Math.max(0, parsedDate - Date.now());
      return { delayMs: Math.min(maxCapMs, Math.max(250, rawMs)), rawMs, fromHeader: true };
    }
  }
  const baseMs = Math.min(maxCapMs, 600 * Math.pow(2, Math.max(0, retryIdx)));
  const jitter = Math.floor(Math.random() * 250);
  const delayMs = Math.min(maxCapMs, baseMs + jitter);
  return { delayMs, rawMs: delayMs, fromHeader: false };
}

function generateWorkerPairingCode(len = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  } else {
    for (let i = 0; i < len; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function base64UrlEncodeBytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function normalizeWorkerRoomCode(room) {
  const clean = String(room || 'FC-101').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
  return clean || 'FC-101';
}

function makeWorkerRoomMsgId(ts = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 7);
  return `m_${String(ts).padStart(14, '0')}_${rand}`;
}

function utf8ByteLength(str) {
  return new TextEncoder().encode(String(str || '')).length;
}

function clampUtf8String(str, maxBytes) {
  const s = String(str || '');
  if (utf8ByteLength(s) <= maxBytes) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8ByteLength(s.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo);
}

const WORKER_SILENT_SIGNAL_TYPES = new Set([
  'survey_house_saved',
  'survey_timer_ended',
  'application_queued',
  'application_status',
  'collector_access',
  'remote_config_updated'
]);

function compactWorkerRoomMessages(msgs = [], maxChat = 140, maxSignals = 40) {
  const sorted = (Array.isArray(msgs) ? msgs : [])
    .filter((m) => m && m.id)
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
  const chatMsgs = [];
  const sigMsgs = [];
  for (const m of sorted) {
    if (WORKER_SILENT_SIGNAL_TYPES.has(m.type)) sigMsgs.push(m);
    else chatMsgs.push(m);
  }
  return [...chatMsgs.slice(-maxChat), ...sigMsgs.slice(-maxSignals)]
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
}

function normalizeWorkerRoomMsg(raw = {}, fallbackRoom = 'FC-101', opts = {}) {
  const nowMs = Number(opts.authoritativeTs) > 0 ? Number(opts.authoritativeTs) : Date.now();
  const rawTs = Number(raw.ts) > 0 ? Number(raw.ts) : nowMs;
  const ts = opts.useServerTs ? nowMs : rawTs;
  const room = normalizeWorkerRoomCode(raw.room || fallbackRoom);
  const type = ['text', 'nid_data', 'summary', 'system', 'survey_house_saved', 'survey_timer_ended', 'application_queued', 'application_status', 'collector_access', 'remote_config_updated'].includes(raw.type) ? raw.type : 'text';
  const id = String(raw.id || makeWorkerRoomMsgId(ts)).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || makeWorkerRoomMsgId(ts);
  let payload = raw.payload || null;
  if (!payload && raw.payloadJson && typeof raw.payloadJson === 'string') {
    try { payload = JSON.parse(raw.payloadJson); } catch (_) { payload = null; }
  }
  let replyTo = raw.replyTo || null;
  if (!replyTo && raw.replyToJson && typeof raw.replyToJson === 'string') {
    try { replyTo = JSON.parse(raw.replyToJson); } catch (_) { replyTo = null; }
  }
  return {
    id,
    room,
    type,
    text: clampUtf8String(String(raw.text || '').slice(0, 4000), 11500),
    payload: payload && typeof payload === 'object' ? payload : null,
    senderName: clampUtf8String(String(raw.senderName || 'অজানা ডিভাইস').slice(0, 60), 170),
    senderClient: String(raw.senderClient || 'web').slice(0, 30),
    senderId: String(raw.senderId || '').slice(0, 64),
    replyTo: replyTo && typeof replyTo === 'object' ? {
      id: String(replyTo.id || ''),
      senderName: String(replyTo.senderName || ''),
      preview: String(replyTo.preview || '').slice(0, 120)
    } : null,
    ts,
    clientTs: rawTs,
    createdAt: raw.createdAt || new Date(ts).toISOString()
  };
}

function sanitizeWorkerPeerId(peerId) {
  const clean = String(peerId || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 30);
  if (!clean) return '';
  return /^[0-9]/.test(clean) ? `p_${clean}` : clean;
}

function roomStateKey(room) {
  return `rooms/${normalizeWorkerRoomCode(room)}/state.json`;
}

function roomPeersKey(room) {
  return `rooms/${normalizeWorkerRoomCode(room)}/peers.json`;
}

function defaultRoomMeta(room) {
  const cleanRoom = normalizeWorkerRoomCode(room);
  return {
    room: cleanRoom,
    last_msg_id: '',
    last_msg_ts: 0,
    last_sender: '',
    last_preview: '',
    cleared_at_ms: 0,
    sync_seq: 0,
    chat_ver: 0,
    apps_ver: 0,
    houses_ver: 0,
    timers_ver: 0,
    collectors_ver: 0,
    config_ver: 0
  };
}

function formatWorkerRoomMeta(room, mf = {}) {
  const cleanRoom = normalizeWorkerRoomCode(room);
  return {
    room: cleanRoom,
    last_msg_id: String(mf.last_msg_id || ''),
    last_msg_ts: Number(mf.last_msg_ts || 0),
    last_sender: String(mf.last_sender || ''),
    last_preview: String(mf.last_preview || ''),
    cleared_at_ms: Number(mf.cleared_at_ms || 0),
    sync_seq: Number(mf.sync_seq || 0),
    chat_ver: Number(mf.chat_ver || 0),
    apps_ver: Number(mf.apps_ver || 0),
    houses_ver: Number(mf.houses_ver || 0),
    timers_ver: Number(mf.timers_ver || 0),
    collectors_ver: Number(mf.collectors_ver || 0),
    config_ver: Number(mf.config_ver || 0)
  };
}

function defaultRoomState(room) {
  const cleanRoom = normalizeWorkerRoomCode(room);
  return {
    room: cleanRoom,
    meta: defaultRoomMeta(cleanRoom),
    peers: {},
    messages: []
  };
}

function extractWorkerActivePeers(peersMap = {}, nowMs = Date.now()) {
  if (!peersMap || typeof peersMap !== 'object') return [];
  const src = peersMap.peers && typeof peersMap.peers === 'object' ? peersMap.peers : peersMap;
  const out = [];
  for (const [id, pf] of Object.entries(src)) {
    if (!pf || typeof pf !== 'object') continue;
    const seenAt = Number(pf.seenAt || 0);
    if (nowMs - seenAt <= 90000) {
      out.push({
        id,
        name: String(pf.name || 'ডিভাইস'),
        client: String(pf.client || ''),
        seenAt
      });
    }
  }
  return out.sort((a, b) => b.seenAt - a.seenAt).slice(0, 20);
}

function prunePeersObj(peersObj = {}, nowMs = Date.now()) {
  const entries = Object.entries(peersObj || {})
    .filter(([, v]) => v && typeof v === 'object' && (nowMs - Number(v.seenAt || 0)) <= 120000)
    .sort((a, b) => (Number(b[1].seenAt) || 0) - (Number(a[1].seenAt) || 0))
    .slice(0, 24);
  const out = {};
  for (const [k, v] of entries) out[k] = v;
  return out;
}

async function readWorkerRoomPeersList(room, nowMs = Date.now(), env = {}, legacyPeers = {}) {
  const cleanRoom = normalizeWorkerRoomCode(room);
  const peersDoc = await r2ReadJson(env, roomPeersKey(cleanRoom), () => ({ room: cleanRoom, peers: {} })).catch(() => ({ room: cleanRoom, peers: {} }));
  const merged = { ...(legacyPeers || {}), ...(peersDoc?.peers || {}) };
  return extractWorkerActivePeers(merged, nowMs);
}

async function touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs = Date.now(), env = {}, legacyPeers = {}) {
  const cleanRoom = normalizeWorkerRoomCode(room);
  const cleanId = sanitizeWorkerPeerId(peerId);
  if (!cleanId) {
    return readWorkerRoomPeersList(cleanRoom, nowMs, env, legacyPeers);
  }
  const safeName = clampUtf8String(String(peerName || 'ডিভাইস').slice(0, 50), 140);
  const safeClient = String(peerClient || 'web').slice(0, 24);
  const pKey = roomPeersKey(cleanRoom);
  const cur = await r2ReadWithEtag(env, pKey, () => ({ room: cleanRoom, peers: {} })).catch(() => ({ exists: false, etag: '', data: { room: cleanRoom, peers: {} } }));
  const curPeers = { ...(legacyPeers || {}), ...(cur.data?.peers || {}) };
  const prev = curPeers[cleanId];
  // Throttle R2 peer writes to once per 60s per peer unless name/client changed (cuts Class-A peer write storms by ~80%)
  if (prev && prev.name === safeName && prev.client === safeClient && (nowMs - Number(prev.seenAt || 0)) < 60000) {
    return extractWorkerActivePeers({ ...curPeers, [cleanId]: { ...prev, seenAt: nowMs } }, nowMs);
  }
  const updatedDoc = await r2UpdateJsonWithCas(env, pKey, () => ({ room: cleanRoom, peers: {} }), (doc) => {
    const base = { ...(legacyPeers || {}), ...(doc?.peers || {}) };
    base[cleanId] = { name: safeName, client: safeClient, seenAt: nowMs };
    return {
      data: { room: cleanRoom, peers: prunePeersObj(base, nowMs), updated_at_ms: nowMs },
      result: base
    };
  }, 4).catch(() => null);
  if (updatedDoc && typeof updatedDoc === 'object') {
    return extractWorkerActivePeers(updatedDoc, nowMs);
  }
  // On CAS contention, read latest peers without ever returning a blank room state
  const latest = await r2ReadJson(env, pKey, () => ({ room: cleanRoom, peers: curPeers })).catch(() => ({ peers: curPeers }));
  return extractWorkerActivePeers({ ...(latest?.peers || curPeers), [cleanId]: { name: safeName, client: safeClient, seenAt: nowMs } }, nowMs);
}

const BDT_PER_USD = 122;

const DEFAULT_MAIN_MODEL = 'deepseek-flash';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const INTERACTIONS_API_MODELS = new Set(['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-argon']);

const AI_MODEL_CATALOG = {
  'gemini-3.1-flash-lite': {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    provider: 'gemini',
    freeTier: true,
    freeQuota: '15 RPM / 500 RPD',
    inputPer1M: 0.25,
    outputPer1M: 1.50,
    cacheReadPer1M: 0.025,
    rpm: '4K',
    tpm: '4M',
    rpd: '150K',
    estPer1kUsd: 0.78
  },
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    provider: 'gemini',
    freeTier: true,
    freeQuota: '15 RPM / 500 RPD',
    inputPer1M: 0.30,
    outputPer1M: 2.50,
    cacheReadPer1M: 0.03,
    rpm: '4K',
    tpm: '4M',
    rpd: '150K',
    estPer1kUsd: 1.11
  },
  'gemini-3-flash-preview': {
    id: 'gemini-3-flash-preview',
    label: 'Gemini 3 Flash (Free)',
    provider: 'gemini',
    freeTier: true,
    freeQuota: '5 RPM / 20 RPD',
    inputPer1M: 0.50,
    outputPer1M: 3.00,
    cacheReadPer1M: 0.05,
    rpm: '5 (Free)',
    tpm: '250K',
    rpd: '20 (Free)',
    estPer1kUsd: 1.50
  },
  'gemma-4-26b-a4b-it': {
    id: 'gemma-4-26b-a4b-it',
    label: 'Gemma 4 26B (Free 14.4K/d)',
    provider: 'gemini',
    freeTier: true,
    freeQuota: '30 RPM / 14.4K RPD',
    inputPer1M: 0,
    outputPer1M: 0,
    cacheReadPer1M: 0,
    rpm: '30 (Free)',
    tpm: '16K',
    rpd: '14.4K (Free)',
    estPer1kUsd: 0
  },
  'gemma-4-31b-it': {
    id: 'gemma-4-31b-it',
    label: 'Gemma 4 31B (Free 14.4K/d)',
    provider: 'gemini',
    freeTier: true,
    freeQuota: '30 RPM / 14.4K RPD',
    inputPer1M: 0,
    outputPer1M: 0,
    cacheReadPer1M: 0,
    rpm: '30 (Free)',
    tpm: '16K',
    rpd: '14.4K (Free)',
    estPer1kUsd: 0
  },
  'gemini-3.8-flash': {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    provider: 'gemini',
    freeTier: true,
    freeQuota: '5 RPM / 20 RPD',
    inputPer1M: 0.75,
    outputPer1M: 3.75,
    cacheReadPer1M: 0.075,
    stdInputPer1M: 1.50,
    stdOutputPer1M: 7.50,
    stdCacheReadPer1M: 0.15,
    introUntilUtcMs: Date.UTC(2027, 0, 1),
    rpm: '1K',
    tpm: '2M',
    rpd: '10K',
    estPer1kUsd: 2.53
  },
  'gemini-4-argon': {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    provider: 'gemini',
    inputPer1M: 2.00,
    outputPer1M: 10.00,
    cacheReadPer1M: 0.10,
    stdInputPer1M: 4.00,
    stdOutputPer1M: 20.00,
    stdCacheReadPer1M: 0.20,
    introUntilUtcMs: Date.UTC(2026, 11, 1),
    rpm: '500',
    tpm: '2M',
    rpd: '5K',
    estPer1kUsd: 6.50
  },
  'deepseek-flash': {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    provider: 'deepseek',
    offPeakInPer1M: 0.15,
    offPeakOutPer1M: 0.60,
    offPeakCachePer1M: 0.003,
    peakInPer1M: 0.30,
    peakOutPer1M: 1.20,
    peakCachePer1M: 0.006,
    rpm: 'Pay-as-you-go',
    tpm: 'Uncapped Tier',
    rpd: 'Balance-based',
    estPer1kUsd: 0.38
  }
};

function isDeepSeekPeakUtc(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  if (day < 1 || day > 5) return false;
  const hour = d.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

function normalizeModelId(modelId) {
  const raw = String(modelId || '').toLowerCase();
  if (raw.includes('deepseek')) return 'deepseek-flash';
  if (raw.includes('gemma-4-31b') || raw.includes('gemma-31b')) return 'gemma-4-31b-it';
  if (raw.includes('gemma-4-26b') || raw.includes('gemma-26b') || raw.includes('gemma')) return 'gemma-4-26b-a4b-it';
  if (raw.includes('3-flash') || raw.includes('3.0-flash')) return 'gemini-3-flash-preview';
  if (raw.includes('4-argon') || raw.includes('argon')) return 'gemini-4-argon';
  if (raw.includes('3.8-flash') || raw.includes('3.8')) return 'gemini-3.8-flash';
  if (raw.includes('3.1-flash-lite') || raw.includes('3.1')) return 'gemini-3.1-flash-lite';
  return 'gemini-3.5-flash-lite';
}

function computeScanUsageAndCost(modelId, rawApiRes = {}, nowMs = Date.now()) {
  const key = normalizeModelId(modelId);
  const spec = AI_MODEL_CATALOG[key] || AI_MODEL_CATALOG[DEFAULT_GEMINI_MODEL];
  let inputTokens = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  let estimated = false;

  if (spec.provider === 'deepseek') {
    const u = rawApiRes && rawApiRes.usage;
    if (u && (u.prompt_tokens != null || u.completion_tokens != null)) {
      cachedTokens = Number(u.prompt_cache_hit_tokens || 0);
      inputTokens = Number(u.prompt_tokens || ((u.prompt_cache_miss_tokens || 0) + cachedTokens));
      outputTokens = Number(u.completion_tokens || 0);
    } else {
      estimated = true;
      inputTokens = 1524;
      outputTokens = 250;
    }
    const peak = isDeepSeekPeakUtc(nowMs);
    const inRate = peak ? spec.peakInPer1M : spec.offPeakInPer1M;
    const cacheRate = peak ? spec.peakCachePer1M : spec.offPeakCachePer1M;
    const outRate = peak ? spec.peakOutPer1M : spec.offPeakOutPer1M;
    const uncachedIn = Math.max(0, inputTokens - cachedTokens);
    const costUsd = (uncachedIn * inRate + cachedTokens * cacheRate + outputTokens * outRate) / 1e6;
    return {
      model: key,
      label: spec.label,
      provider: 'deepseek',
      tierWindow: peak ? 'peak' : 'off_peak',
      inputTokens,
      cachedTokens,
      uncachedInputTokens: uncachedIn,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      estimated,
      inputRatePer1M: inRate,
      outputRatePer1M: outRate,
      cacheRatePer1M: cacheRate,
      estPer1kUsd: peak ? 0.76 : spec.estPer1kUsd,
      costUsd: Number(costUsd.toFixed(7)),
      costBdt: Number((costUsd * BDT_PER_USD).toFixed(4))
    };
  }

  const um = rawApiRes && rawApiRes.usageMetadata;
  const iu = rawApiRes && rawApiRes.usage;
  if (um && (um.promptTokenCount != null || um.candidatesTokenCount != null)) {
    inputTokens = Number(um.promptTokenCount || 0);
    cachedTokens = Number(um.cachedContentTokenCount || 0);
    outputTokens = Number(um.candidatesTokenCount || 0) + Number(um.thoughtsTokenCount || 0);
  } else if (iu && (iu.total_input_tokens != null || iu.total_output_tokens != null)) {
    inputTokens = Number(iu.total_input_tokens || 0);
    cachedTokens = Number(iu.total_cached_tokens || 0);
    outputTokens = Number(iu.total_output_tokens || 0);
  } else {
    estimated = true;
    inputTokens = 1620;
    outputTokens = 250;
  }

  const hasStdRates = Boolean(spec.introUntilUtcMs && spec.stdInputPer1M);
  const isIntro = hasStdRates && nowMs < spec.introUntilUtcMs;
  const inRate = hasStdRates ? (isIntro ? spec.inputPer1M : spec.stdInputPer1M) : spec.inputPer1M;
  const outRate = hasStdRates ? (isIntro ? spec.outputPer1M : spec.stdOutputPer1M) : spec.outputPer1M;
  const cacheRate = hasStdRates ? (isIntro ? spec.cacheReadPer1M : spec.stdCacheReadPer1M) : spec.cacheReadPer1M;
  const uncachedIn = Math.max(0, inputTokens - cachedTokens);
  const costUsd = (uncachedIn * inRate + cachedTokens * cacheRate + outputTokens * outRate) / 1e6;

  return {
    model: key,
    label: spec.label,
    provider: 'gemini',
    tierWindow: hasStdRates ? (isIntro ? 'intro_2026' : 'standard') : 'tier1',
    inputTokens,
    cachedTokens,
    uncachedInputTokens: uncachedIn,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    estimated,
    inputRatePer1M: inRate,
    outputRatePer1M: outRate,
    cacheRatePer1M: cacheRate,
    estPer1kUsd: spec.estPer1kUsd,
    costUsd: Number(costUsd.toFixed(7)),
    costBdt: Number((costUsd * BDT_PER_USD).toFixed(4))
  };
}

function normalizeDigits(str) {
  if (!str) return '';
  const bn = ['০','১','২','৩','৪','৫','৬','৭','৮','৯'];
  return String(str).replace(/[০-৯]/g, d => {
    const idx = bn.indexOf(d);
    return idx !== -1 ? idx : d;
  });
}

function hasBengaliScript(str) {
  return /[\u0980-\u09FF]/.test(String(str || ''));
}

const BN_NAME_WORD_MAP = {
  'মোঃ': 'MD.', 'মো:': 'MD.', 'মো.': 'MD.', 'মোহাম্মদ': 'MOHAMMAD', 'মোহাম্মাদ': 'MOHAMMAD', 'মুহাম্মদ': 'MUHAMMAD', 'মুহাম্মাদ': 'MUHAMMAD',
  'মোছাঃ': 'MST.', 'মোছা:': 'MST.', 'মোছা.': 'MST.', 'মোসাম্মাৎ': 'MOSAMMAT', 'মোসাম্মৎ': 'MOSAMMAT', 'মোসাম্মত': 'MOSAMMAT', 'মোসাঃ': 'MOSA.', 'মোসা.': 'MOSA.', 'মোসা:': 'MOSA.',
  'শ্রী': 'SRI', 'শ্রীমতী': 'SRIMOTI', 'মৃত': 'LATE', 'লেট': 'LATE', 'হাজী': 'HAJI', 'হাজি': 'HAJI',
  'সাগর': 'SAGAR', 'গঞ্জ': 'GANJ', 'পুর': 'PUR', 'বাজার': 'BAZAR', 'ব্রাহ্মণবাড়িয়া': 'BRAHMANBARIA', 'ময়মনসিংহ': 'MYMENSINGH', 'উত্তর': 'UTTAR',
  'শেখ': 'SHEIKH', 'সৈয়দ': 'SYED', 'সৈয়দ': 'SYED', 'কাজী': 'KAZI', 'কাজি': 'KAZI', 'মির্জা': 'MIRZA', 'গাজী': 'GAZI', 'গাজি': 'GAZI',
  'খন্দকার': 'KHANDAKER', 'খোন্দকার': 'KHONDKER', 'চৌধুরী': 'CHOWDHURY', 'মজুমদার': 'MAJUMDER', 'তালুকদার': 'TALUKDER',
  'সরকার': 'SARKAR', 'মন্ডল': 'MONDAL', 'মণ্ডল': 'MONDAL', 'বিশ্বাস': 'BISWAS', 'শিকদার': 'SHIKDER', 'সিকদার': 'SIKDER',
  'ভূঁইয়া': 'BHUIYAN', 'ভুইয়া': 'BHUIYAN', 'ভূইয়া': 'BHUIYAN', 'ভূঁইয়া': 'BHUIYAN', 'ভুঁইয়া': 'BHUIYAN', 'পাটোয়ারী': 'PATWARY', 'পাটোয়ারী': 'PATWARY',
  'মোল্লা': 'MOLLA', 'বেপারী': 'BEPARI', 'ব্যাপারী': 'BEPARI', 'মাতুব্বর': 'MATUBBAR', 'সাহা': 'SAHA', 'বড়ুয়া': 'BARUA', 'বড়ুয়া': 'BARUA',
  'হোসেন': 'HOSSAIN', 'হোসাইন': 'HOSSAIN', 'হোসনে': 'HOSNE', 'ইসলাম': 'ISLAM', 'আহমেদ': 'AHMED',
  'আহম্মেদ': 'AHMED', 'আহমদ': 'AHMED', 'আহম্মদ': 'AHMED', 'রহমান': 'RAHMAN', 'করিম': 'KARIM',
  'রহিম': 'RAHIM', 'আলী': 'ALI', 'আলি': 'ALI', 'খাতুন': 'KHATUN', 'বেগম': 'BEGUM', 'বিবি': 'BIBI', 'বানু': 'BANU', 'নেছা': 'NESSA', 'নেসা': 'NESA',
  'আক্তার': 'AKTER', 'আখতার': 'AKHTAR', 'সুলতানা': 'SULTANA', 'জাহান': 'JAHAN',
  'ইয়াসমিন': 'YASMIN', 'ইয়াসমিন': 'YASMIN', 'পারভীন': 'PARVIN', 'পারভিন': 'PARVIN',
  'নাহার': 'NAHAR', 'রফিকুল': 'RAFIQUL', 'শফিকুল': 'SHAFIQUL', 'তরিকুল': 'TARIQUL', 'তৌহিদুল': 'TOUHIDUL', 'সিরাজুল': 'SIRAJUL', 'রফিক': 'RAFIQ', 'শফিক': 'SHAFIQ',
  'আব্দুল': 'ABDUL', 'আবদুল': 'ABDUL', 'আব্দুর': 'ABDUR', 'আবদুর': 'ABDUR', 'আব্দুস': 'ABDUS', 'আবুল': 'ABUL',
  'আব্দুল্লাহ': 'ABDULLAH', 'আবদুল্লাহ': 'ABDULLAH', 'আবু': 'ABU', 'হাসান': 'HASAN', 'হাছান': 'HASAN',
  'হাবিব': 'HABIB', 'হাবিবুর': 'HABIBUR', 'কবির': 'KABIR', 'হুমায়ুন': 'HUMAYUN', 'হুমায়ুন': 'HUMAYUN', 'নজরুল': 'NAZRUL', 'কামাল': 'KAMAL',
  'জামাল': 'JAMAL', 'আলম': 'ALAM', 'মিয়া': 'MIA', 'মিয়া': 'MIA', 'মিঞা': 'MIA', 'মুন্সি': 'MUNSHI',
  'মুন্সী': 'MUNSHI', 'মোস্তফা': 'MOSTAFA', 'সালাম': 'SALAM', 'মজিদ': 'MAJID',
  'হাকিম': 'HAKIM', 'হালিম': 'HALIM', 'রশিদ': 'RASHID', 'লতিফ': 'LATIF', 'খালিদ': 'KHALID', 'খালেদ': 'KHALED',
  'জব্বার': 'JABBAR', 'সাত্তার': 'SATTAR', 'গফুর': 'GAFUR', 'মান্নান': 'MANNAN',
  'হান্নান': 'HANNAN', 'মনির': 'MONIR', 'মনিরুল': 'MONIRUL', 'নূর': 'NUR', 'নুর': 'NUR', 'নূরুল': 'NURUL', 'নুরুল': 'NURUL',
  'রুহুল': 'RUHUL', 'আমিন': 'AMIN', 'আমিনুল': 'AMINUL', 'শহীদ': 'SHAHID', 'শহিদ': 'SHAHID', 'শহীদুল': 'SHAHIDUL', 'শহিদুল': 'SHAHIDUL',
  'মাহমুদ': 'MAHMUD', 'মাহমুদুল': 'MAHMUDUL', 'রাসেল': 'RASEL', 'রিপন': 'RIPON', 'সজীব': 'SAJIB', 'সজিব': 'SAJIB',
  'তানভীর': 'TANVIR', 'তানভির': 'TANVIR', 'সাকিব': 'SAKIB', 'শাকিব': 'SAKIB', 'শাকিল': 'SHAKIL',
  'আরিফ': 'ARIF', 'আরিফুল': 'ARIFUL', 'আশরাফ': 'ASHRAF', 'আশরাফুল': 'ASHRAFUL', 'ফারুক': 'FARUK', 'ফজলুল': 'FAZLUL',
  'মশিউর': 'MOSHIUR', 'মাহবুব': 'MAHBUB', 'মাহবুবুর': 'MAHBUBUR', 'আনোয়ার': 'ANOWAR', 'আনোয়ার': 'ANOWAR',
  'দেলোয়ার': 'DELOWAR', 'দেলোয়ার': 'DELOWAR', 'মনোয়ার': 'MONOWAR', 'মনোয়ার': 'MONOWAR',
  'সরোয়ার': 'SAROWAR', 'সরোয়ার': 'SAROWAR', 'জাহাঙ্গীর': 'JAHANGIR', 'জাহাংগীর': 'JAHANGIR',
  'আলমগীর': 'ALAMGIR', 'শাহীন': 'SHAHIN', 'শাহিন': 'SHAHIN', 'শাহজাহান': 'SHAHJAHAN', 'সোহাগ': 'SOHAG',
  'ইব্রাহিম': 'IBRAHIM', 'ইব্রাহীম': 'IBRAHIM', 'ইসমাইল': 'ISMAIL', 'ইউসুফ': 'YUSUF',
  'ইউনুস': 'YUNUS', 'ইয়াকুব': 'YAKUB', 'ইয়াকুব': 'YAKUB', 'সোলাইমান': 'SULAIMAN', 'হক': 'HAQUE',
  'বেলাল': 'BELAL', 'জালাল': 'JALAL', 'দুলাল': 'DULAL',
  'ফাতেমা': 'FATEMA', 'আয়েশা': 'AYESHA', 'আয়েশা': 'AYESHA', 'খাদিজা': 'KHADIJA',
  'মরিয়ম': 'MARIYAM', 'মরিয়ম': 'MARIYAM', 'সুমাইয়া': 'SUMAIYA', 'সুমাইয়া': 'SUMAIYA',
  'তাসনিম': 'TASNIM', 'নুসরাত': 'NUSRAT', 'শারমিন': 'SHARMIN', 'রোকসানা': 'ROKSANA', 'ফারজানা': 'FARZANA', 'তানিয়া': 'TANIA', 'তানিয়া': 'TANIA',
  'সালমা': 'SALMA', 'হালিমা': 'HALIMA', 'সখিনা': 'SAKHINA', 'সকিনা': 'SAKINA', 'জামিলা': 'JAMILA', 'জাহানারা': 'JAHANARA', 'সাহারা': 'SAHARA',
  'আনোয়ারা': 'ANOWARA', 'আনোয়ারা': 'ANOWARA', 'মনোয়ারা': 'MONOWARA', 'মনোয়ারা': 'MONOWARA',
  'রেহানা': 'REHANA', 'শাহানা': 'SHAHANA', 'রুবিনা': 'RUBINA', 'শিরিন': 'SHIRIN',
  'তাসলিমা': 'TASLIMA', 'বিলকিস': 'BILKIS', 'রাবেয়া': 'RABEYA', 'রাবেয়া': 'RABEYA', 'সালেহা': 'SALEHA', 'নূরজাহান': 'NURJAHAN', 'নুরজাহান': 'NURJAHAN',
  'লায়লা': 'LAYLA', 'লায়লা': 'LAYLA', 'রানী': 'RANI', 'রাণী': 'RANI', 'দেবী': 'DEVI',
  'দাস': 'DAS', 'দাশ': 'DAS', 'পাল': 'PAL', 'রায়': 'ROY', 'রায়': 'ROY', 'সেন': 'SEN', 'ঘোষ': 'GHOSH', 'বসু': 'BASU', 'বর্মন': 'BARMAN',
  'দত্ত': 'DUTTA', 'হালদার': 'HALDER', 'মল্লিক': 'MALLICK', 'প্রামাণিক': 'PRAMANIK', 'শর্মা': 'SHARMA', 'চক্রবর্তী': 'CHAKRABORTY', 'চন্দ্র': 'CHANDRA',
  'ফকির': 'FAKIR', 'মৃধা': 'MRIDHA', 'হাওলাদার': 'HOWLADER', 'সরদার': 'SARDAR', 'তরফদার': 'TARAFDAR',
  'খান': 'KHAN', 'খাঁ': 'KHAN', 'উদ্দিন': 'UDDIN', 'উদ্দীন': 'UDDIN', 'আহসান': 'AHSAN', 'সাঈদ': 'SAID',
  'বাচ্চু': 'BACHCHU', 'বাবুল': 'BABUL', 'মিজানুর': 'MIZANUR', 'মজিবুর': 'MUJIBUR', 'আনিছুর': 'ANISUR', 'আনিসুর': 'ANISUR', 'সাইফুল': 'SAIFUL',
  'নাজমুল': 'NAZMUL', 'কামরুল': 'KAMRUL', 'জহিরুল': 'ZAHIRUL', 'জহির': 'ZAHIR',
  'আজিজ': 'AZIZ', 'আজিজুল': 'AZIZUL', 'তৌহিদ': 'TOWHID',
  'হামিদ': 'HAMID', 'হামিদুল': 'HAMIDUL', 'খালেক': 'KHALEQ', 'মালেক': 'MALEK',
  'সিদ্দিক': 'SIDDIK', 'সিদ্দিকুর': 'SIDDIQUR', 'মোতালেব': 'MOTALEB', 'মোশাররফ': 'MOSHARRAF',
  'সেলিম': 'SELIM', 'সোহেল': 'SOHEL', 'সুমন': 'SUMON', 'মাসুদ': 'MASUD', 'জসিম': 'JASIM', 'হেলাল': 'HELAL',
  'সুজন': 'SUJAN', 'পলাশ': 'PALASH', 'জহুরুল': 'ZAHURUL', 'আকবর': 'AKBAR', 'আসাদ': 'ASAD', 'আসলাম': 'ASLAM',
  'বোরহান': 'BORHAN', 'বশির': 'BASHIR', 'কাদের': 'KADER', 'রেজা': 'REZA', 'রেজাউল': 'REZAUL',
  'রবিউল': 'RABIUL', 'শামীম': 'SHAMIM', 'শামিম': 'SHAMIM', 'শরীফ': 'SHARIF', 'শরিফ': 'SHARIF', 'শরিফুল': 'SHARIFUL',
  'জিয়া': 'ZIA', 'জিয়া': 'ZIA', 'জিয়াউর': 'ZIAUR', 'জিয়াউর': 'ZIAUR', 'খলিল': 'KHALIL', 'খলিলুর': 'KHALILUR',
  'ফয়সাল': 'FAISAL', 'ফয়সাল': 'FAISAL', 'ইমরান': 'IMRAN', 'মেহেদী': 'MEHEDI', 'মেহেদি': 'MEHEDI',
  'রাকিব': 'RAKIB', 'রাকিবুল': 'RAKIBUL', 'মামুন': 'MAMUN', 'সোহান': 'SOHAN', 'সোহানুর': 'SOHANUR',
  'ফারহানা': 'FARHANA', 'রুমানা': 'RUMANA', 'সাবিনা': 'SABINA', 'তাহমিনা': 'TAHMINA', 'রাজিয়া': 'RAZIA', 'রাজিয়া': 'RAZIA',
  'নাজমা': 'NAZMA', 'সাজিদা': 'SAJIDA', 'ফরিদা': 'FARIDA', 'মাহফুজা': 'MAHFUZA', 'নাসরিন': 'NASRIN', 'নাসরীন': 'NASRIN',
  'জোহরা': 'ZOHRA', 'মমতাজ': 'MOMTAZ', 'আমেনা': 'AMENA', 'হাজেরা': 'HAJERA', 'খোদেজা': 'KHODEJA', 'রাহেলা': 'RAHELA', 'শামসুল': 'SHAMSUL',
  'শামসুন্নাহার': 'SHAMSUNNAHAR', 'রোকেয়া': 'ROKEYA', 'রোকেয়া': 'ROKEYA', 'জান্নাত': 'JANNAT', 'জান্নাতুল': 'JANNATUL',
  'ফেরদৌস': 'FERDOUS', 'ফেরদৌসী': 'FERDOUSI', 'আসমা': 'ASMA', 'নাসিমা': 'NASIMA', 'হাসিনা': 'HASINA',
  'জাকির': 'ZAKIR', 'জাহিদ': 'ZAHID', 'জাহিদুল': 'ZAHIDUL', 'জোনায়েদ': 'ZUNAID', 'জুনায়েদ': 'ZUNAID',
  'খায়রুল': 'KHAYRUL', 'খায়রুল': 'KHAYRUL', 'বদরুল': 'BADRUL', 'মফিজ': 'MAFIZ', 'মফিজুল': 'MAFIZUL',
  'চাকমা': 'CHAKMA', 'মারমা': 'MARMA', 'ত্রিপুরা': 'TRIPURA', 'তঞ্চঙ্গ্যা': 'TANCHANGYA'
};

function transliterateBnWordToEn(word) {
  if (!word) return '';
  let nfc = String(word)
    .normalize('NFC')
    .replace(/ড\u09BC/g, 'ড়')
    .replace(/ঢ\u09BC/g, 'ঢ়')
    .replace(/য\u09BC/g, 'য়')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
  for (let _p = 0; _p < 3; _p++) {
    const _next = nfc.replace(/(^|[\s(\["'‘“\-–—/:;,।\u0985-\u0994\u09BE-\u09CC\u09D7\u0981-\u0983\u09CE0-9০-৯])([\u09BF\u09C7\u09C8])([\u0995-\u09B9\u09DC-\u09DF](?:\u09CD[\u0995-\u09B9\u09DC-\u09DF])*)/g, '$1$3$2');
    if (_next === nfc) break;
    nfc = _next;
  }
  nfc = nfc.replace(/\u09C7\u09BE/g, '\u09CB').replace(/\u09C7\u09D7/g, '\u09CC').trim();
  if (!nfc) return '';
  if (BN_NAME_WORD_MAP[nfc]) return BN_NAME_WORD_MAP[nfc];
  const bare = nfc.replace(/[।,;:!?'"()\[\]]+/g, '');
  if (BN_NAME_WORD_MAP[bare]) return BN_NAME_WORD_MAP[bare];
  if (!hasBengaliScript(bare)) return normalizeDigits(bare).toUpperCase();

  const indVowels = { 'অ':'O', 'আ':'A', 'ই':'I', 'ঈ':'I', 'উ':'U', 'ঊ':'U', 'ঋ':'RI', 'এ':'E', 'ঐ':'OI', 'ও':'O', 'ঔ':'OU' };
  const kars = { 'া':'A', 'ি':'I', 'ী':'I', 'ু':'U', 'ূ':'U', 'ৃ':'RI', 'ে':'E', 'ৈ':'OI', 'ো':'O', 'ৌ':'OU' };
  const cons = {
    'ক':'K', 'খ':'KH', 'গ':'G', 'ঘ':'GH', 'ঙ':'NG', 'চ':'CH', 'ছ':'CHH', 'জ':'J', 'ঝ':'JH', 'ঞ':'N',
    'ট':'T', 'ঠ':'TH', 'ড':'D', 'ঢ':'DH', 'ণ':'N', 'ত':'T', 'থ':'TH', 'দ':'D', 'ধ':'DH', 'ন':'N',
    'প':'P', 'ফ':'F', 'ব':'B', 'ভ':'BH', 'ম':'M', 'য':'J', 'র':'R', 'ল':'L', 'শ':'SH', 'ষ':'SH', 'স':'S', 'হ':'H',
    'ড়':'R', 'ঢ়':'RH', 'য়':'Y', 'ৎ':'T'
  };
  const jukto5 = {
    'ক্ষ্ম':'KSHM', 'স্ত্র':'STR', 'ন্ত্র':'NTR', 'ন্দ্র':'NDR', 'ন্দ্ব':'NDW',
    'ম্প্র':'MPR', 'ম্ব্র':'MBR', 'ষ্ট্র':'SHTR', 'স্ক্র':'SKR', 'স্প্র':'SPR',
    'ঙ্ক্ষ':'NGKSH', 'ঞ্জ্য':'NJY', 'চ্ছ্ব':'CHHW', 'ত্ত্ব':'TTW', 'দ্ধ্ব':'DDHW',
    'জ্জ্ব':'JJW', 'ঙ্গ্য':'NGGY'
  };
  const jukto3 = {
    'হ্ম':'HM', 'ঞ্চ':'NCH', 'ঞ্জ':'NJ', 'ঞ্ছ':'NCHH', 'ঙ্গ':'NG', 'ঙ্ক':'NK',
    'ঙ্খ':'NKH', 'ঙ্ঘ':'NGH', 'ষ্ণ':'SHN', 'ষ্ট':'SHT', 'ষ্ঠ':'SHTH', 'শ্চ':'SHCH',
    'শ্র':'SHR', 'ক্ত':'KT', 'ত্ত':'TT', 'ত্র':'TR', 'দ্দ':'DD', 'দ্ধ':'DDH',
    'দ্র':'DR', 'ব্দ':'BD', 'ণ্ড':'ND', 'ন্ড':'ND', 'ন্ত':'NT', 'ন্দ':'ND',
    'ন্ধ':'NDH', 'ন্ন':'NN', 'ন্স':'NS', 'ম্প':'MP', 'ম্ব':'MB', 'ম্ভ':'MBH',
    'ম্ম':'MM', 'স্ত':'ST', 'স্থ':'STH', 'স্প':'SP', 'স্ম':'SM', 'স্ব':'SW', 'শ্ব':'SHW',
    'ল্ল':'LL', 'ল্প':'LP', 'চ্ছ':'CHH', 'জ্জ':'JJ', 'ট্ট':'TT', 'ত্ম':'TM',
    'দ্ভ':'DBH', 'হ্ণ':'HN', 'হ্ন':'HN', 'হ্য':'HY'
  };
  const finalAJukto = new Set(['স্ত্র', 'ন্ত্র', 'ন্দ্র', 'ষ্ণ', 'ষ্ঠ', 'ক্ত', 'ত্ত', 'ত্র', 'দ্ধ', 'দ্র', 'ন্ত', 'ন্দ', 'ন্ধ', 'স্থ']);
  let out = '';
  let i = 0;
  let lastConsStartIdx = 0;
  let lastWasVowel = true;
  while (i < bare.length) {
    const ch = bare[i];
    if (ch >= '০' && ch <= '৯') {
      out += String(ch.charCodeAt(0) - 0x09E6);
      lastWasVowel = false;
      i++;
      continue;
    }
    const s5 = bare.slice(i, i + 5);
    if (jukto5[s5]) {
      out += jukto5[s5];
      i += 5;
      const nextCh = bare[i] || '';
      if ((!kars[nextCh] && nextCh !== '্' && nextCh !== 'ং' && nextCh !== 'ঃ' && i < bare.length && cons[nextCh])
          || (i === bare.length && finalAJukto.has(s5))) {
        out += 'A';
        lastWasVowel = true;
      } else {
        lastWasVowel = Boolean(kars[nextCh]);
      }
      continue;
    }
    const s3 = bare.slice(i, i + 3);
    if (s3 === 'ক্ষ') {
      out += i === 0 ? 'KH' : 'KSH';
      i += 3;
      const nextCh = bare[i] || '';
      if (!kars[nextCh] && nextCh !== '্' && nextCh !== 'ং' && nextCh !== 'ঃ' && i < bare.length && cons[nextCh]) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = Boolean(kars[nextCh]); }
      continue;
    }
    if (s3 === 'জ্ঞ') {
      out += 'GY';
      i += 3;
      const nextCh = bare[i] || '';
      if (!kars[nextCh] && nextCh !== '্' && nextCh !== 'ং' && nextCh !== 'ঃ' && i < bare.length && cons[nextCh]) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = Boolean(kars[nextCh]); }
      continue;
    }
    if (jukto3[s3]) {
      out += jukto3[s3];
      i += 3;
      const nextCh = bare[i] || '';
      if ((!kars[nextCh] && nextCh !== '্' && nextCh !== 'ং' && nextCh !== 'ঃ' && i < bare.length && cons[nextCh])
          || (i === bare.length && finalAJukto.has(s3))) {
        out += 'A';
        lastWasVowel = true;
      } else {
        lastWasVowel = Boolean(kars[nextCh]);
      }
      continue;
    }
    if (indVowels[ch]) { out += indVowels[ch]; lastWasVowel = true; i++; continue; }
    if (kars[ch]) { out += kars[ch]; lastWasVowel = true; i++; continue; }
    if (ch === 'ং') { out += 'NG'; lastWasVowel = false; i++; continue; }
    if (ch === 'ঃ') { out += i === bare.length - 1 ? '' : 'H'; lastWasVowel = false; i++; continue; }
    if (ch === 'ঁ') { i++; continue; }
    if (ch === '্') {
      const nextC = bare[i + 1] || '';
      if (nextC === 'য') { out += 'Y'; i += 2; lastWasVowel = false; continue; }
      if (nextC === 'র') {
        out += 'R';
        i += 2;
        const afterCluster = bare[i] || '';
        if (!kars[afterCluster] && afterCluster !== '্' && afterCluster !== 'ং' && afterCluster !== 'ঃ' && i < bare.length && cons[afterCluster]) {
          out += 'A';
          lastWasVowel = true;
        } else {
          lastWasVowel = false;
        }
        continue;
      }
      if (nextC === 'ব') {
        if (lastConsStartIdx === 0 || (lastConsStartIdx > 0 && cons[bare[i - 1]])) out += 'W';
        i += 2;
        const afterCluster = bare[i] || '';
        if (lastConsStartIdx === 0 && !kars[afterCluster] && afterCluster !== '্' && afterCluster !== 'ং' && afterCluster !== 'ঃ' && i < bare.length && cons[afterCluster]) {
          out += 'A';
          lastWasVowel = true;
        } else {
          lastWasVowel = false;
        }
        continue;
      }
      lastWasVowel = false;
      i++;
      continue;
    }
    if (cons[ch]) {
      if (ch === 'র' && bare[i + 1] === '্' && cons[bare[i + 2]]) {
        out += 'R' + cons[bare[i + 2]];
        i += 3;
        const afterCluster = bare[i] || '';
        if (!kars[afterCluster] && afterCluster !== '্' && afterCluster !== 'ং' && afterCluster !== 'ঃ' && i < bare.length && cons[afterCluster]) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = false; }
        continue;
      }
      lastConsStartIdx = i;
      out += (ch === 'য' && i > 0) ? 'J' : cons[ch];
      const nextCh = bare[i + 1] || '';
      if (!kars[nextCh] && nextCh !== '্' && nextCh !== 'ং' && nextCh !== 'ঃ' && ch !== 'ৎ') {
        const afterNext = bare[i + 2] || '';
        const shouldInsertInherentA =
          i + 1 < bare.length &&
          (cons[nextCh] || (!indVowels[nextCh] && i + 2 < bare.length)) &&
          !(nextCh === 'ম' && !afterNext && bare[i] !== 'ত' && out.length > 2) &&
          !(lastWasVowel === false && i > 1 && !kars[bare[i - 1]]);
        if (shouldInsertInherentA) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = false; }
      } else {
        lastWasVowel = false;
      }
      i++;
      continue;
    }
    out += /[A-Za-z0-9.\-]/.test(ch) ? ch.toUpperCase() : '';
    i++;
  }
  return out.replace(/AAA+/g, 'A').replace(/AA+/g, 'A').trim();
}

function normalizeEnglishHonorificPrefix(enName, bnName) {
  if (!enName) return enName;
  let res = String(enName).trim();
  const bn = String(bnName || '').trim();
  const fullFemaleWordRe = /^(?:MOSAMMAT|MOSAMMOT)\b/i;
  const fullMaleWordRe = /^(?:MOHAMMAD|MOHAMMED|MUHAMMAD|MUHAMMED)\b/i;
  const mstPrefixRe = /^(?:(?:MOST|MST|MOSA)\s+|(?:MOST|MST|MOSA)\.(?:\s*|(?=[A-Z])))/i;
  const mdPrefixRe = /^(?:(?:MD|MOHD)\s+|(?:MD|MOHD)\.(?:\s*|(?=[A-Z])))/i;
  const mosaPrefixRe = /^(?:MOSA\s+|MOSA\.(?:\s*|(?=[A-Z])))/i;

  // Preserve full printed legal honorific words (MOHAMMAD / MOSAMMAT) verbatim
  if (fullFemaleWordRe.test(res) || fullMaleWordRe.test(res)) {
    return res.toUpperCase().replace(/\s+/g, ' ').trim();
  }

  // 1. If Bengali starts with মোছাঃ / মোছা: / মোছা. / মোছা
  if (/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/.test(bn)) {
    if (mstPrefixRe.test(res)) {
      res = res.replace(mstPrefixRe, 'MST. ');
    } else {
      res = 'MST. ' + res;
    }
  }
  // 2. Else if Bengali starts with মোঃ / মো: / মো. / মো
  else if (/^(?:মোঃ|মো:|মো\.|মো\s+)/.test(bn)) {
    if (mdPrefixRe.test(res)) {
      res = res.replace(mdPrefixRe, 'MD. ');
    } else {
      res = 'MD. ' + res;
    }
  }
  // 3. Else if Bengali starts with মোসাঃ / মোসা: / মোসা. / মোসা
  else if (/^(?:মোসাঃ|মোসা:|মোসা\.|মোসা\s+)/.test(bn)) {
    if (mosaPrefixRe.test(res)) {
      res = res.replace(mosaPrefixRe, 'MOSA. ');
    } else if (!/^MST\.(?:\s*|(?=[A-Z]))/i.test(res)) {
      res = 'MOSA. ' + res;
    }
  }
  // 4. Standalone abbreviated English prefixes without Bengali match
  else if (/^(?:MOST\s+|(?:MOST|MST)\.(?:\s*|(?=[A-Z])))/i.test(res)) {
    res = res.replace(/^(?:MOST\s+|(?:MOST|MST)\.(?:\s*|(?=[A-Z])))/i, 'MST. ');
  } else if (/^(?:MD\s+|MD\.(?:\s*|(?=[A-Z])))/i.test(res)) {
    res = res.replace(/^(?:MD\s+|MD\.(?:\s*|(?=[A-Z])))/i, 'MD. ');
  }

  return res.toUpperCase().replace(/\s+/g, ' ').trim();
}

function transliterateBnToEn(bnText) {
  if (!bnText) return '';
  const cleaned = String(bnText).normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!cleaned) return '';
  if (!hasBengaliScript(cleaned)) return normalizeDigits(cleaned).toUpperCase().replace(/\s+/g, ' ').trim();

  let working = cleaned;
  let prefix = '';
  if (/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/.test(working)) {
    prefix = 'MST. ';
    working = working.replace(/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/, '');
  } else if (/^(?:মোঃ|মো:|মো\.|মো\s+)/.test(working)) {
    prefix = 'MD. ';
    working = working.replace(/^(?:মোঃ|মো:|মো\.|মো\s+)/, '');
  } else if (/^(?:মোসাঃ|মোসা:|মোসা\.|মোসা\s+)/.test(working)) {
    prefix = 'MOSA. ';
    working = working.replace(/^(?:মোসাঃ|মোসা:|মোসা\.|মোসা\s+)/, '');
  }

  const converted = working
    .split(/\s+/)
    .map(transliterateBnWordToEn)
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (prefix + converted).trim();
}

const EN_NAME_WORD_MAP = (() => {
  const m = {};
  for (const [bnW, enW] of Object.entries(BN_NAME_WORD_MAP)) {
    const key = String(enW || '').toUpperCase().trim();
    const cleanKey = key.replace(/\.+$/, '');
    if (key && !m[key]) m[key] = bnW;
    if (cleanKey && !m[cleanKey]) m[cleanKey] = bnW;
  }
  return {
    ...m,
    'MD.': 'মোঃ', 'MD': 'মোঃ', 'MOHAMMAD': 'মোহাম্মদ', 'MOHAMMED': 'মোহাম্মদ', 'MUHAMMAD': 'মুহাম্মদ',
    'MOSAMMAT': 'মোছাঃ', 'MOST.': 'মোছাঃ', 'MOST': 'মোছাঃ', 'MST.': 'মোছাঃ', 'MST': 'মোছাঃ',
    'SRI': 'শ্রী', 'SRIMOTI': 'শ্রীমতী', 'SHREE': 'শ্রী', 'LATE': 'মৃত', 'HAJI': 'হাজী',
    'HOSSAIN': 'হোসেন', 'HOSSAINE': 'হোসেন', 'HOSEN': 'হোসেন', 'HASAN': 'হাসান', 'HASSAN': 'হাসান',
    'RAHMAN': 'রহমান', 'ROHMAN': 'রহমান', 'ISLAM': 'ইসলাম', 'AHMED': 'আহমেদ', 'AHMAD': 'আহমদ', 'AHAMMED': 'আহম্মেদ',
    'KARIM': 'করিম', 'RAHIM': 'রহিম', 'ALI': 'আলী', 'KHAN': 'খান', 'UDDIN': 'উদ্দিন',
    'ABDUL': 'আব্দুল', 'ABDUR': 'আব্দুর', 'ABDULLAH': 'আব্দুল্লাহ', 'ABU': 'আবু', 'ABUL': 'আবুল',
    'CHOWDHURY': 'চৌধুরী', 'SARKAR': 'সরকার', 'SARKER': 'সরকার', 'SERKER': 'সরকার',
    'TALUKDER': 'তালুকদার', 'TALUKDAR': 'তালুকদার', 'MAJUMDER': 'মজুমদার', 'MOZUMDER': 'মজুমদার', 'MAJUMDAR': 'মজুমদার',
    'MONDAL': 'মন্ডল', 'MANDAL': 'মন্ডল', 'BISWAS': 'বিশ্বাস', 'SHEIKH': 'শেখ', 'SYED': 'সৈয়দ',
    'KHANDAKER': 'খন্দকার', 'KHONDKER': 'খোন্দকার', 'KHONDAKAR': 'খন্দকার', 'KAZI': 'কাজী', 'MIRZA': 'মির্জা', 'GAZI': 'গাজী',
    'SHIKDER': 'শিকদার', 'SIKDER': 'সিকদার', 'SIKDAR': 'সিকদার', 'BHUIYAN': 'ভূঁইয়া', 'BHUIYA': 'ভুইয়া',
    'PATWARY': 'পাটোয়ারী', 'HOWLADER': 'হাওলাদার', 'HAWLADAR': 'হাওলাদার', 'SARDAR': 'সরদার', 'SARDER': 'সরদার',
    'FAKIR': 'ফকির', 'MRIDHA': 'মৃধা', 'PRAMANIK': 'প্রামাণিক', 'MALLICK': 'মল্লিক', 'MOLLA': 'মোল্লা', 'MOLLAH': 'মোল্লা',
    'BEPARI': 'বেপারী', 'MATUBBAR': 'মাতুব্বর', 'SAHA': 'সাহা', 'BARUA': 'বড়ুয়া', 'BORUA': 'বড়ুয়া',
    'KHATUN': 'খাতুন', 'BEGUM': 'বেগম', 'AKTER': 'আক্তার', 'AKHTER': 'আক্তার', 'AKTAR': 'আক্তার', 'AKHTAR': 'আক্তার',
    'SULTANA': 'সুলতানা', 'JAHAN': 'জাহান', 'YASMIN': 'ইয়াসমিন', 'YEASMIN': 'ইয়াসমিন', 'YESMIN': 'ইয়াসমিন',
    'PARVIN': 'পারভীন', 'PARVEEN': 'পারভীন', 'NAHAR': 'নাহার', 'FATEMA': 'ফাতেমা', 'FATIMA': 'ফাতিমা',
    'AYESHA': 'আয়েশা', 'AISHA': 'আয়েশা', 'KHADIJA': 'খাদিজা', 'MARIYAM': 'মরিয়ম', 'MORIOM': 'মরিয়ম', 'MARYAM': 'মরিয়ম',
    'SUMAIYA': 'সুমাইয়া', 'SUMIYA': 'সুমাইয়া', 'TASNIM': 'তাসনিম', 'NUSRAT': 'নুসরাত', 'SHARMIN': 'শারমিন',
    'ROKSANA': 'রোকসানা', 'ROKHSANA': 'রোখসানা', 'SALMA': 'সালমা', 'HALIMA': 'হালিমা', 'SAKHINA': 'সখিনা', 'SOKHINA': 'সখিনা',
    'JAMILA': 'জামিলা', 'ANOWARA': 'আনোয়ারা', 'ANWARA': 'আনোয়ারা', 'MONOWARA': 'মনোয়ারা', 'REHANA': 'রেহানা',
    'SHAHANA': 'শাহানা', 'RUBINA': 'রুবিনা', 'SHIRIN': 'শিরিন', 'LAYLA': 'লায়লা', 'LAILA': 'লায়লা',
    'RANI': 'রানী', 'DEVI': 'দেবী', 'DAS': 'দাস', 'PAL': 'পাল', 'PAUL': 'পাল', 'ROY': 'রায়', 'SEN': 'সেন',
    'GHOSH': 'ঘোষ', 'DUTTA': 'দত্ত', 'HALDER': 'হালদার', 'KARMAKAR': 'কর্মকার', 'KUMAR': 'কুমার', 'CHANDRA': 'চন্দ্র', 'NATH': 'নাথ',
    'MIA': 'মিয়া', 'MIYA': 'মিয়া', 'MIAH': 'মিয়া', 'MUNSHI': 'মুন্সি', 'MOSTAFA': 'মোস্তফা', 'MUSTAFA': 'মোস্তফা',
    'ALAM': 'আলম', 'ALAMGIR': 'আলমগীর', 'JAHANGIR': 'জাহাঙ্গীর', 'KAMAL': 'কামাল', 'JAMAL': 'জামাল',
    'NAZRUL': 'নজরুল', 'RAFIQUL': 'রফিকুল', 'SHAFIQUL': 'শফিকুল', 'TARIQUL': 'তরিকুল', 'RAFIQ': 'রফিক', 'SHAFIQ': 'শফিক',
    'AMIN': 'আমিন', 'AMINUL': 'আমিনুল', 'RUHUL': 'রুহুল', 'SHAHID': 'শহীদ', 'SHAHIDUL': 'শহীদুল',
    'MAHMUD': 'মাহমুদ', 'MAHMUDUL': 'মাহমুদুল', 'RASEL': 'রাসেল', 'RASHEL': 'রাসেল', 'RIPON': 'রিপন',
    'SAJIB': 'সজীব', 'SOJIB': 'সজীব', 'TANVIR': 'তানভীর', 'SAKIB': 'সাকিব', 'SHAKIB': 'শাকিব',
    'ARIF': 'আরিফ', 'ARIFUL': 'আরিফুল', 'ASHRAF': 'আশরাফ', 'ASHRAFUL': 'আশরাফুল', 'FARUK': 'ফারুক', 'FARUQ': 'ফারুক',
    'FAZLUL': 'ফজলুল', 'MOSHIUR': 'মশিউর', 'MASHIUR': 'মশিউর', 'MAHBUB': 'মাহবুব', 'MAHBUBUR': 'মাহবুবুর',
    'ANOWAR': 'আনোয়ার', 'ANWAR': 'আনোয়ার', 'DELOWAR': 'দেলোয়ার', 'DELWAR': 'দেলোয়ার',
    'MONOWAR': 'মনোয়ার', 'SAROWAR': 'সরোয়ার', 'SHAHIN': 'শাহীন', 'SHAHJAHAN': 'শাহজাহান',
    'IBRAHIM': 'ইব্রাহিম', 'ISMAIL': 'ইসমাইল', 'YUSUF': 'ইউসুফ', 'YUNUS': 'ইউনুস', 'YAKUB': 'ইয়াকুব', 'SULAIMAN': 'সোলাইমান', 'SOLAIMAN': 'সোলাইমান',
    'MIZANUR': 'মিজানুর', 'SAIFUL': 'সাইফুল', 'NAZMUL': 'নাজমুল', 'KAMRUL': 'কামরুল', 'ZAHIRUL': 'জহিরুল', 'ZAHIR': 'জহির',
    'AZIZ': 'আজিজ', 'AZIZUL': 'আজিজুল', 'TOWHID': 'তৌহিদ', 'TOWHIDUL': 'তৌহিদুল', 'HAMID': 'হামিদ', 'HAMIDUL': 'হামিদুল',
    'KHALEQ': 'খালেক', 'KHALEK': 'খালেক', 'MALEK': 'মালেক', 'SIDDIK': 'সিদ্দিক', 'SIDDIQ': 'সিদ্দিক', 'SIDDIQUR': 'সিদ্দিকুর',
    'MOTALEB': 'মোতালেব', 'MOSHARRAF': 'মোশাররফ', 'MONIR': 'মনির', 'MONIRUL': 'মনিরুল', 'NUR': 'নূর', 'NOOR': 'নূর', 'NURUL': 'নূরুল',
    'SALAM': 'সালাম', 'MAJID': 'মজিদ', 'HAKIM': 'হাকিম', 'HALIM': 'হালিম', 'RASHID': 'রশিদ', 'LATIF': 'লতিফ',
    'JABBAR': 'জব্বার', 'SATTAR': 'সাত্তার', 'GAFUR': 'গফুর', 'MANNAN': 'মান্নান', 'HANNAN': 'হান্নান',
    'KABIR': 'কবির', 'HABIB': 'হাবিব', 'AHSAN': 'আহসান', 'SAID': 'সাঈদ', 'BACHCHU': 'বাচ্চু', 'BABUL': 'বাবুল',
    'SOHEL': 'সোহেল', 'SELIM': 'সেলিম', 'SALIM': 'সলিম', 'SUMON': 'সুমন', 'MASUD': 'মাসুদ', 'JASIM': 'জসিম', 'JASHIM': 'জসিম',
    'HELAL': 'হেলাল', 'SUJON': 'সুজন', 'SUJAN': 'সুজন', 'PALASH': 'পলাশ', 'ZAHURUL': 'জহুরুল',
    'AKBAR': 'আকবর', 'ASAD': 'আসাদ', 'ASADUL': 'আসাদুল', 'ASLAM': 'আসলাম', 'BORHAN': 'বোরহান',
    'BASHIR': 'বশির', 'KADER': 'কাদের', 'QADER': 'কাদের', 'REZA': 'রেজা', 'REZAUL': 'রেজাউল', 'RABIUL': 'রবিউল', 'ROBIUL': 'রবিউল',
    'SHAMIM': 'শামীম', 'SHARIF': 'শরীফ', 'SHARIFUL': 'শরিফুল', 'ZIA': 'জিয়া', 'ZIAUR': 'জিয়াউর', 'KHALIL': 'খলিল', 'KHALILUR': 'খলিলুর',
    'FAISAL': 'ফয়সাল', 'FOYSAL': 'ফয়সাল', 'IMRAN': 'ইমরান', 'MEHEDI': 'মেহেদী', 'RAKIB': 'রাকিব', 'RAKIBUL': 'রাকিবুল',
    'MAMUN': 'মামুন', 'SOHAG': 'সোহাগ', 'SHOHAG': 'সোহাগ', 'NAHID': 'নাহিদ', 'FAHAD': 'ফাহাদ', 'EMON': 'ইমন', 'SHANTO': 'শান্ত', 'HRIDOY': 'হৃদয়',
    'FARHANA': 'ফারহানা', 'RUMANA': 'রুমানা', 'SABINA': 'সাবিনা', 'TAHMINA': 'তাহমিনা', 'RAZIA': 'রাজিয়া', 'RAZIYA': 'রাজিয়া',
    'NAZMA': 'নাজমা', 'SAJIDA': 'সাজিদা', 'FARIDA': 'ফরিদা', 'MAHFUZA': 'মাহফুজা', 'NASRIN': 'নাসরিন',
    'ZOHRA': 'জোহরা', 'MOMTAZ': 'মমতাজ', 'AMENA': 'আমেনা', 'HAJERA': 'হাজেরা', 'KHODEJA': 'খোদেজা', 'RAHELA': 'রাহেলা',
    'SHAMSUNNAHAR': 'শামসুন্নাহার', 'ROKEYA': 'রোকেয়া', 'JANNAT': 'জান্নাত', 'JANNATUL': 'জান্নাতুল',
    'FERDOUS': 'ফেরদৌস', 'FERDOUSI': 'ফেরদৌসী', 'ASMA': 'আসমা', 'NASIMA': 'নাসিমা', 'HASINA': 'হাসিনা',
    'SADIA': 'সাদিয়া', 'SADIYA': 'সাদিয়া', 'TANIA': 'তানিয়া', 'SONIA': 'সোনিয়া', 'LAMIA': 'লামিয়া', 'AFRIN': 'আফরিন',
    'SHILPI': 'শিল্পী', 'SWAPNA': 'স্বপ্না', 'REKHA': 'রেখা', 'SHIKHA': 'শিখা', 'MINA': 'মিনা', 'DIPA': 'দীপা', 'SIMA': 'সীমা',
    'BIBI': 'বিবি', 'BANU': 'বানু', 'NESSA': 'নেছা', 'NESA': 'নেসা', 'CHAKMA': 'চাকমা', 'MARMA': 'মারমা', 'TRIPURA': 'ত্রিপুরা', 'TANCHANGYA': 'তঞ্চঙ্গ্যা'
  };
})();

function transliterateEnWordToBn(word) {
  if (!word) return '';
  const raw = String(word).trim();
  if (!raw) return '';
  if (hasBengaliScript(raw)) return raw;
  const bare = raw.toUpperCase().replace(/[^A-Z.]/g, '');
  if (!bare) return raw;
  if (EN_NAME_WORD_MAP[bare]) return EN_NAME_WORD_MAP[bare];
  const noDot = bare.replace(/\.+$/, '');
  if (EN_NAME_WORD_MAP[noDot]) return EN_NAME_WORD_MAP[noDot];

  const vInit = [
    ['OUI', 'ঔই'], ['OU', 'ঔ'], ['OI', 'ঐ'], ['AA', 'আ'], ['AE', 'আ'], ['AI', 'আই'],
    ['EA', 'ইয়া'], ['EE', 'ঈ'], ['EI', 'এই'], ['EO', 'ইও'], ['IA', 'ইয়া'], ['IE', 'ই'],
    ['IO', 'ইও'], ['OO', 'উ'], ['OA', 'ও'], ['OY', 'অয়'], ['A', 'আ'], ['E', 'এ'],
    ['I', 'ই'], ['O', 'ও'], ['U', 'উ'], ['Y', 'ইয়']
  ];
  const vKar = [
    ['OU', 'ৌ'], ['OI', 'ৈ'], ['AA', 'া'], ['AE', 'ে'], ['AI', 'াই'], ['AY', 'ায়'],
    ['EE', 'ী'], ['EI', 'েই'], ['EY', 'ে'], ['OO', 'ূ'], ['OU', 'ৌ'], ['OW', 'ো'],
    ['OA', 'ো'], ['OY', 'য়'], ['A', 'া'], ['E', 'ে'], ['I', 'ি'], ['O', 'ো'], ['U', 'ু'], ['Y', 'ি']
  ];
  const cMap = [
    ['KSHM', 'ক্ষ্ম'], ['SHTH', 'ষ্ঠ'], ['SHCH', 'শ্চ'],
    ['CHH', 'ছ'], ['KSH', 'ক্ষ'], ['SHR', 'শ্র'], ['STR', 'স্ত্র'], ['NTR', 'ন্ত্র'], ['NDR', 'ন্দ্র'],
    ['SHT', 'ষ্ট'], ['SHN', 'ষ্ণ'], ['NCH', 'ঞ্চ'],
    ['CH', 'চ'], ['SH', 'শ'], ['ZH', 'জ'], ['KH', 'খ'], ['GH', 'ঘ'], ['TH', 'থ'],
    ['DH', 'ধ'], ['PH', 'ফ'], ['BH', 'ভ'], ['JH', 'ঝ'], ['RH', 'ঢ়'], ['NG', 'ং'],
    ['GY', 'জ্ঞ'], ['NJ', 'ঞ্জ'], ['HM', 'হ্ম'],
    ['KK', 'ক্ক'], ['GG', 'গ্গ'], ['JJ', 'জ্জ'], ['TT', 'ত্ত'], ['DD', 'দ্দ'], ['NN', 'ন্ন'], ['PP', 'প্প'], ['BB', 'ব্ব'], ['MM', 'ম্ম'], ['LL', 'ল্ল'], ['SS', 'স'], ['ZZ', 'জ্জ'], ['CK', 'ক'],
    ['K', 'ক'], ['C', 'ক'], ['G', 'গ'], ['J', 'জ'], ['Z', 'জ'], ['T', 'ত'],
    ['D', 'দ'], ['N', 'ন'], ['P', 'প'], ['F', 'ফ'], ['B', 'ব'], ['V', 'ভ'],
    ['M', 'ম'], ['R', 'র'], ['L', 'ল'], ['S', 'স'], ['H', 'হ'], ['Q', 'ক'],
    ['W', 'ওয়'], ['X', 'ক্স'], ['Y', 'য়']
  ];

  let out = '';
  let i = 0;
  let afterCons = false;
  while (i < noDot.length) {
    let matched = false;
    if (afterCons) {
      for (const [k, v] of vKar) {
        if (noDot.startsWith(k, i)) {
          out += v;
          i += k.length;
          afterCons = false;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    } else {
      for (const [k, v] of vInit) {
        if (noDot.startsWith(k, i)) {
          out += v;
          i += k.length;
          afterCons = false;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }
    for (const [k, v] of cMap) {
      if (noDot.startsWith(k, i)) {
        out += v;
        i += k.length;
        afterCons = (k !== 'NG');
        matched = true;
        break;
      }
    }
    if (!matched) {
      out += noDot[i];
      i++;
      afterCons = false;
    }
  }
  return out.trim();
}

function transliterateEnToBn(enText) {
  if (!enText) return '';
  const cleaned = String(enText).trim();
  if (!cleaned) return '';
  if (hasBengaliScript(cleaned)) return cleaned.normalize('NFC').replace(/\s+/g, ' ').trim();
  return cleaned
    .split(/\s+/)
    .map(transliterateEnWordToBn)
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPersonPrefixes(str) {
  return String(str || '')
    .normalize('NFC')
    .replace(/^(?:মোঃ|মো:|মো\.|মোহাম্মদ|মোহাম্মাদ|মুহাম্মদ|মোছাঃ|মোছা:|মোছা\.|মোসাঃ|মোসা\.|মোসাম্মৎ|মোসাম্মত|শ্রী|শ্রীমতী|মৃত|md\.?|mohammad|mohammed|muhammad|mosammat|most\.?|mst\.?|sri|late)\s+/i, '')
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, '')
    .toLowerCase();
}

function cleanOcrFieldText(val) {
  if (val === null || val === undefined) return '';
  let s = String(val)
    .normalize('NFC')
    .replace(/ড\u09BC/g, 'ড়')
    .replace(/ঢ\u09BC/g, 'ঢ়')
    .replace(/য\u09BC/g, 'য়')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
  for (let _p = 0; _p < 3; _p++) {
    const _next = s.replace(/(^|[\s(\["'‘“\-–—/:;,।\u0985-\u0994\u09BE-\u09CC\u09D7\u0981-\u0983\u09CE0-9০-৯])([\u09BF\u09C7\u09C8])([\u0995-\u09B9\u09DC-\u09DF](?:\u09CD[\u0995-\u09B9\u09DC-\u09DF])*)/g, '$1$3$2');
    if (_next === s) break;
    s = _next;
  }
  s = s
    .replace(/\u09C7\u09BE/g, '\u09CB')
    .replace(/\u09C7\u09D7/g, '\u09CC')
    .replace(/\u0985\u09BE/g, '\u0986')
    .replace(/(^|\s)(মোছা|মোসা|মো|আ)\s*[:.](?=\s|[\u0980-\u09FF]|$)/g, '$1$2ঃ')
    .replace(/(^|\s)(মোছা|মোসা)ং(?=[\s.:\u0980-\u09FF]|$)/g, '$1$2ঃ')
    .replace(/(^|\s)মোং(?=[\s.:]|$)/g, '$1মোঃ')
    .replace(/(^|\s)(মোছা|মোসা|মো|আ)ঃ(?=[\u0980-\u09FF])/g, '$1$2ঃ ')
    .replace(/\b(MD|MST|MOSA|MRS|MR|DR|LATE)\.{2,}(?=\s|$)/gi, '$1.')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^(?:null|none|nil|n\/a|na|undefined|unknown|unreadable|illegible|blurry|unclear|blank|empty|missing|redacted|sample|example|placeholder|dummy|not\s+(?:available|printed|found|visible|clear|legible|applicable|provided|specified)|[-—–_.?*]+|x{3,}|নেই|নাই|অজানা|অস্পষ্ট|খালি|বাংলাদেশ[ীি]|bangladeshi|জাত[ীি]য়তা|nationality|পা[ওো](?:য়া|য\u09BCা)\s*যা(?:য়|য\u09BC)নি|প(?:ড়|ড\u09BC|র)া\s*যা(?:য়|য\u09BC)নি|প্রযোজ্য\s*ন(?:য়|য\u09BC|য))$/i.test(s)) {
    return '';
  }
  s = s.replace(/^(?:নিবন্ধিত\s*ব্যক্তির\s*নাম|সন্তানের?\s*নাম|আবেদনকারীর\s*নাম|নাম\s*\(বাংলা\)|নাম\s*\(ইংরেজি\)|নাম|registered\s*person(?:'s)?\s*name|child(?:'s)?\s*name|applicant(?:'s)?\s*name|name\s*of\s*(?:the\s*)?(?:child|person)|name(?:\s*\(in\s*english\))?|পিতার?\s*নাম|পিতা|father(?:'s)?\s*name|মাতার?\s*নাম|মাতা|mother(?:'s)?\s*name|স্বামী\s*\/\s*স্ত্রী(?:র\s*নাম)?|স্বামী(?:র\s*নাম)?|স্ত্রী(?:র\s*নাম)?|spouse(?:'s)?\s*name|husband(?:'s)?\s*name|wife(?:'s)?\s*name|জন্ম\s*তারিখ|date\s*of\s*birth|dob|id\s*no\.?|nid\s*no\.?|জন্ম\s*নিবন্ধন\s*ন(?:ং|ম্বর)|জাতীয়?\s*পরিচ(?:য়|য়)(?:পত্র)?\s*ন(?:ং|ম্বর)|birth\s*registration\s*no\.?)\s*[:ঃ\-–]+\s*/i, '').trim();
  if (!s || /^(?:null|none|nil|n\/a|na|undefined|unknown|unreadable|illegible|blurry|unclear|blank|empty|missing|redacted|not\s+(?:available|printed|found|visible|clear|legible|applicable|provided|specified)|[-—–_.?*]+|x{3,}|নেই|নাই|অজানা|অস্পষ্ট|খালি|পা[ওো](?:য়া|য\u09BCা)\s*যা(?:য়|য\u09BC)নি|প(?:ড়|ড\u09BC|র)া\s*যা(?:য়|য\u09BC)নি|প্রযোজ্য\s*ন(?:য়|য\u09BC|য))$/i.test(s)) {
    return '';
  }
  return s;
}

function normalizeOcrKeyAliases(rawObj) {
  let obj = rawObj;
  if (Array.isArray(obj)) obj = obj[0] || {};
  if (obj && typeof obj === 'object') {
    for (const wrapKey of ['data', 'result', 'extracted_data', 'ocr_data', 'output', 'response', 'document', 'fields']) {
      if (obj[wrapKey] && typeof obj[wrapKey] === 'object' && !Array.isArray(obj[wrapKey]) && !obj.name_bn && !obj.name_en && !obj.nid_number && !obj.birth_reg_no) {
        obj = obj[wrapKey];
        break;
      }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('AI থেকে প্রাপ্ত JSON ফরম্যাট পড়া যায়নি।');
  }
  const out = { ...obj };
  const pickAlias = (aliases) => {
    for (const k of aliases) {
      if (obj[k] !== undefined && obj[k] !== null) {
        const cleaned = cleanOcrFieldText(obj[k]);
        if (cleaned) return cleaned;
      }
    }
    return '';
  };

  if (!cleanOcrFieldText(out.doc_type)) {
    const dt = pickAlias(['document_type', 'docType', 'type']).toLowerCase();
    if (/birth|brc|নিবন্ধন/.test(dt)) out.doc_type = 'birth_certificate';
    else if (/nid|national|জাতীয়|জাতীয়/.test(dt)) out.doc_type = 'nid';
  }
  if (!cleanOcrFieldText(out.nid_number)) out.nid_number = pickAlias(['nid', 'nid_no', 'nidNo', 'nidNumber', 'national_id', 'national_id_no', 'id_no', 'id_number']);
  if (!cleanOcrFieldText(out.birth_reg_no)) out.birth_reg_no = pickAlias(['brc', 'brc_no', 'brcNo', 'brc_number', 'birth_reg', 'birth_reg_number', 'birth_registration_no', 'birth_registration_number', 'brn', 'registration_no', 'registration_number']);
  if (!cleanOcrFieldText(out.father_nid)) out.father_nid = pickAlias(['fatherNid', 'father_nid_no', 'father_national_id', 'pita_nid']);
  if (!cleanOcrFieldText(out.mother_nid)) out.mother_nid = pickAlias(['motherNid', 'mother_nid_no', 'mother_national_id', 'mata_nid']);
  if (!cleanOcrFieldText(out.registration_date)) out.registration_date = pickAlias(['reg_date', 'date_of_registration', 'issue_date', 'date_of_issuance']);
  if (!cleanOcrFieldText(out.detected_language)) out.detected_language = pickAlias(['language', 'doc_language', 'script']);
  if (!cleanOcrFieldText(out.doc_number)) out.doc_number = pickAlias(['doc_no', 'docNumber', 'document_number', 'document_no', 'id']) || out.birth_reg_no || out.nid_number || '';

  if (!cleanOcrFieldText(out.name_bn)) out.name_bn = pickAlias(['nameBn', 'name_bangla', 'bangla_name', 'full_name_bn', 'applicant_name_bn']);
  if (!cleanOcrFieldText(out.name_en)) out.name_en = pickAlias(['nameEn', 'name_english', 'english_name', 'full_name_en', 'applicant_name_en']);
  const genericName = pickAlias(['name', 'full_name', 'applicant_name', 'registered_name']);
  if (genericName) {
    if (hasBengaliScript(genericName) && !cleanOcrFieldText(out.name_bn)) out.name_bn = genericName;
    else if (!hasBengaliScript(genericName) && !cleanOcrFieldText(out.name_en)) out.name_en = genericName;
  }

  for (const [prefix, genKeys] of [
    ['father', ['father_name', 'father', 'pita']],
    ['mother', ['mother_name', 'mother', 'mata']],
    ['spouse', ['spouse_name', 'spouse', 'husband_name', 'husband_name_bn', 'wife_name', 'wife_name_bn']]
  ]) {
    const camel = prefix[0].toUpperCase() + prefix.slice(1);
    if (!cleanOcrFieldText(out[`${prefix}_name_bn`])) out[`${prefix}_name_bn`] = pickAlias([`${prefix}NameBn`, `${prefix}_bn`, `${prefix}_name_bangla`, `${camel}NameBn`]);
    if (!cleanOcrFieldText(out[`${prefix}_name_en`])) out[`${prefix}_name_en`] = pickAlias([`${prefix}NameEn`, `${prefix}_en`, `${prefix}_name_english`, `${camel}NameEn`]);
    const genVal = pickAlias(genKeys);
    if (genVal) {
      if (hasBengaliScript(genVal) && !cleanOcrFieldText(out[`${prefix}_name_bn`])) out[`${prefix}_name_bn`] = genVal;
      else if (!hasBengaliScript(genVal) && !cleanOcrFieldText(out[`${prefix}_name_en`])) out[`${prefix}_name_en`] = genVal;
    }
  }

  if (!cleanOcrFieldText(out.dob)) out.dob = pickAlias(['date_of_birth', 'birth_date', 'dob_en', 'dob_bn', 'dateOfBirth']);
  if (!cleanOcrFieldText(out.gender)) out.gender = pickAlias(['sex', 'gender_bn', 'gender_en', 'lingo']);
  if (!cleanOcrFieldText(out.marital_status_suggestion)) out.marital_status_suggestion = pickAlias(['marital_status', 'maritalStatus', 'marital']);
  if (!cleanOcrFieldText(out.relation_suggestion)) out.relation_suggestion = pickAlias(['relation', 'relationship', 'relation_to_head']);

  for (const k of [
    'doc_type', 'doc_number', 'nid_number', 'birth_reg_no', 'father_nid', 'mother_nid',
    'registration_date', 'detected_language',
    'name_bn', 'name_en', 'dob', 'gender',
    'father_name_bn', 'father_name_en', 'mother_name_bn', 'mother_name_en',
    'spouse_name_bn', 'spouse_name_en', 'relation_suggestion',
    'marital_status_suggestion', 'confidence'
  ]) {
    out[k] = cleanOcrFieldText(out[k] ?? '');
  }
  if (!['high', 'medium', 'low'].includes(String(out.confidence || '').toLowerCase())) {
    out.confidence = (out.name_bn || out.name_en) && out.doc_number && out.dob ? 'medium' : 'low';
  } else {
    out.confidence = String(out.confidence).toLowerCase();
  }
  if (out.needs_review !== undefined && out.needs_review !== null) {
    out.needs_review = out.needs_review === true || String(out.needs_review).toLowerCase() === 'true';
  }
  return out;
}

function needsIntelligentCompletion(data = {}) {
  if (!data || typeof data !== 'object') return false;
  // Strictly transliterate ONLY already-extracted non-empty names missing their paired language script.
  // Never call AI for a field that already has BOTH valid Bangla & English, or when both are empty.
  return [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ].some(([bnK, enK]) => {
    const bn = cleanOcrFieldText(data[bnK] || '');
    const en = normalizeDigits(cleanOcrFieldText(data[enK] || ''));
    const hasValidBn = Boolean(bn && hasBengaliScript(bn));
    const hasValidEn = Boolean(en && !hasBengaliScript(en));
    return (hasValidBn && !hasValidEn) || (hasValidEn && !hasValidBn);
  });
}

function needsEnglishCompletion(data = {}) {
  return needsIntelligentCompletion(data);
}

function parseOcrJsonText(rawInput) {
  if (Array.isArray(rawInput)) {
    rawInput = rawInput.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('\n');
  } else if (rawInput && typeof rawInput === 'object') {
    return normalizeOcrKeyAliases(rawInput);
  }
  let raw = String(rawInput || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^<think>[\s\S]*?(?=\{)/i, '')
    .trim();
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  let cleanText = fenceMatch ? fenceMatch[1].trim() : raw;
  const objStart = cleanText.indexOf('{');
  const objEnd = cleanText.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    cleanText = cleanText.slice(objStart, objEnd + 1);
  } else if (objStart !== -1) {
    cleanText = cleanText.slice(objStart);
  }
  const tryParse = (s) => {
    try { return JSON.parse(s); } catch (_) { return null; }
  };
  let parsed = tryParse(cleanText);
  if (!parsed) {
    let repaired = cleanText
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/:\s*'([^']*)'/g, ': "$1"')
      .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":');
    const openBraces = (repaired.match(/\{/g) || []).length;
    const closeBraces = (repaired.match(/\}/g) || []).length;
    if (openBraces > closeBraces) {
      repaired = repaired.replace(/,\s*$/, '') + '}'.repeat(openBraces - closeBraces);
    }
    parsed = tryParse(repaired);
  }
  if (!parsed || typeof parsed !== 'object') {
    const fallback = {};
    const keys = [
      'doc_type', 'doc_number', 'nid_number', 'birth_reg_no', 'father_nid', 'mother_nid', 'registration_date',
      'name_bn', 'name_en', 'dob', 'gender',
      'father_name_bn', 'father_name_en', 'mother_name_bn', 'mother_name_en',
      'spouse_name_bn', 'spouse_name_en', 'relation_suggestion',
      'marital_status_suggestion', 'confidence'
    ];
    for (const k of keys) {
      const m = cleanText.match(new RegExp(`["']?${k}["']?\\s*:\\s*(?:"([^"]*)"|'([^']*)'|([0-9]+))`, 'i'));
      if (m) fallback[k] = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    }
    if (Object.keys(fallback).length > 0) {
      fallback._json_repaired = true;
      parsed = fallback;
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI থেকে প্রাপ্ত JSON ফরম্যাট পড়া যায়নি।');
  }
  return normalizeOcrKeyAliases(parsed);
}

async function logWorkerErrorToR2(entry = {}, env = {}) {
  try {
    if (!env || !env.FC_MEDIA) return;
    const nowMs = Date.now();
    const id = String(entry.id || `err_${nowMs}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 64);
    const logItem = {
      id,
      source: String(entry.source || 'cloudflare-worker').slice(0, 60),
      level: String(entry.level || 'error').slice(0, 20),
      stage: String(entry.stage || 'ocr').slice(0, 80),
      message: String(entry.message || 'Unknown error').slice(0, 800),
      detail: String(entry.detail || '').slice(0, 1500),
      model: String(entry.model || '').slice(0, 80),
      ts: Number(entry.ts) || nowMs,
      createdAt: entry.createdAt || new Date(nowMs).toISOString()
    };
    await r2UpdateJsonWithCas(env, R2_LOGS_RECENT_KEY, () => ({ logs: [] }), (cur) => {
      const list = Array.isArray(cur?.logs) ? cur.logs.filter((x) => x && x.id !== id) : [];
      list.unshift(logItem);
      list.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
      return { data: { logs: list.slice(0, 200) }, result: logItem };
    });
  } catch (_) {}
}

function isValidCalendarDate(d, m, y, allowFuture = false) {
  const day = Number(d);
  const month = Number(m);
  const year = Number(y);
  if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return false;
  const now = new Date();
  const maxYear = allowFuture ? 2100 : now.getFullYear();
  if (year < 1850 || year > maxYear || month < 1 || month > 12 || day < 1) return false;
  const maxDays = [31, (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day > maxDays) return false;
  if (!allowFuture) {
    const dt = new Date(year, month - 1, day);
    if (dt.getTime() > now.getTime() + 86400000) return false;
  }
  return true;
}

function standardizeDate(dobStr) {
  if (!dobStr) return '';
  let str = normalizeDigits(dobStr)
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/^(?:তারিখ|জন্ম\s*তারিখ|date\s*of\s*birth|date|dob)\s*[:\-–]?\s*/i, '')
    .replace(/(\d{1,2})\s*(?:ইং|ই|শে|লা|রা|ঠা|st|nd|rd|th)(?=[\s,./\-\u0980-\u09FF])/gi, '$1 ')
    .replace(/[,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isoMatch = str.match(/(?:^|\s)(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[T\s]|$|\b)/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    return isValidCalendarDate(d, m, y)
      ? `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
      : '';
  }
  const enMonths = { jan:'01', feb:'02', mar:'03', apr:'04', may:'05', jun:'06', jul:'07', aug:'08', sep:'09', oct:'10', nov:'11', dec:'12' };
  const enMatch = str.match(/(?:^|\s)(\d{1,2})[\s\-,.]+([a-zA-Z]{3,})\.?[\s\-,.]+(\d{4})(?:\b|$)/i);
  if (enMatch) {
    const d = parseInt(enMatch[1], 10);
    const mStr = enMonths[enMatch[2].toLowerCase().substring(0, 3)] || '';
    const y = parseInt(enMatch[3], 10);
    if (mStr && isValidCalendarDate(d, parseInt(mStr, 10), y)) {
      return `${String(d).padStart(2, '0')}/${mStr}/${y}`;
    }
    if (mStr) return '';
  }
  const enMonthFirst = str.match(/(?:^|\s)([a-zA-Z]{3,})\.?[\s\-,.]+(\d{1,2})[\s\-,.]+(\d{4})(?:\b|$)/i);
  if (enMonthFirst) {
    const mStr = enMonths[enMonthFirst[1].toLowerCase().substring(0, 3)] || '';
    const d = parseInt(enMonthFirst[2], 10);
    const y = parseInt(enMonthFirst[3], 10);
    if (mStr && isValidCalendarDate(d, parseInt(mStr, 10), y)) {
      return `${String(d).padStart(2, '0')}/${mStr}/${y}`;
    }
    if (mStr) return '';
  }
  const bnPrefixes = [
    ['জানু','01'],['ফেব','02'],['মার','03'],['এপ্রি','04'],['মে','05'],['জুন','06'],
    ['জুল','07'],['আগ','08'],['সেপ','09'],['অক্ট','10'],['অক','10'],['নভ','11'],['ডিস','12']
  ];
  const bnMatch = str.match(/(?:^|\s)(\d{1,2})[\s\-,/.]+([\u0980-\u09FF]+)[\s\-,/.]+(\d{4})(?:\b|$)/);
  if (bnMatch) {
    const d = parseInt(bnMatch[1], 10);
    const hit = bnPrefixes.find(([p]) => bnMatch[2].startsWith(p));
    const y = parseInt(bnMatch[3], 10);
    if (hit && isValidCalendarDate(d, parseInt(hit[1], 10), y)) {
      return `${String(d).padStart(2, '0')}/${hit[1]}/${y}`;
    }
    if (hit) return '';
  }
  str = str.replace(/[-\.]/g, '/');
  const dmyMatch = str.match(/(?:^|[^\d])(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[^\d]|$)/);
  if (dmyMatch) {
    let d = parseInt(dmyMatch[1], 10);
    let m = parseInt(dmyMatch[2], 10);
    const y = parseInt(dmyMatch[3], 10);
    if (d <= 12 && m > 12 && m <= 31) {
      const tmp = d; d = m; m = tmp;
    }
    return isValidCalendarDate(d, m, y)
      ? `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
      : '';
  }
  return '';
}

const OCR_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    doc_type: { type: 'string', enum: ['nid', 'birth_certificate', 'unknown'] },
    doc_number: { type: 'string' },
    nid_number: { type: 'string' },
    birth_reg_no: { type: 'string' },
    father_nid: { type: 'string' },
    mother_nid: { type: 'string' },
    registration_date: { type: 'string' },
    detected_language: { type: 'string', enum: ['bilingual', 'bn_only', 'en_only', 'unknown'] },
    name_bn: { type: 'string' },
    name_en: { type: 'string' },
    dob: { type: 'string' },
    gender: { type: 'string' },
    father_name_bn: { type: 'string' },
    father_name_en: { type: 'string' },
    mother_name_bn: { type: 'string' },
    mother_name_en: { type: 'string' },
    spouse_name_bn: { type: 'string' },
    spouse_name_en: { type: 'string' },
    mrz_text: { type: 'string' },
    relation_suggestion: { type: 'string' },
    marital_status_suggestion: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    needs_review: { type: 'boolean' }
  },
  required: ['doc_type']
};

function buildGeminiPrompt(docTypeHint = 'auto') {
  const hintLine = docTypeHint === 'nid'
    ? 'HINT: User selected Bangladeshi NID Card. Still verify visually first — if it is clearly a Birth Registration Certificate (জন্ম নিবন্ধন সনদপত্র / 17-digit Birth Registration No), set "doc_type": "birth_certificate" and put the 17 digits into "birth_reg_no" and "doc_number".'
    : docTypeHint === 'birth_certificate'
      ? 'HINT: User selected Bangladeshi Digital/Manual Birth Registration Certificate (জন্ম নিবন্ধন সনদপত্র). Focus on the 17-digit Birth Registration Number (starts with birth year YYYY), Date of Birth (NOT Registration Date), and parent names (put Father/Mother NID into father_nid/mother_nid, NEVER into doc_number/nid_number/birth_reg_no).'
      : 'Detect automatically whether this is a Bangladeshi NID Card or a Birth Registration Certificate.';

  return `
You are a deterministic bilingual (Bangla and English) document OCR and structured extraction engine for Bangladeshi official documents:
1. Bangladeshi National Identity (NID) Cards (Smart Cards and classic laminated paper NID cards).
2. Bangladeshi Birth Registration Certificates (জন্ম নিবন্ধন সনদপত্র / BRC — bilingual, Bangla-only, or English-only).

${hintLine}

1. VISUAL & RAW-OCR REPAIR RULES (CRITICAL — 100% DOCUMENT VERBATIM):
   - UNREADABLE OR OCCLUDED TEXT: If any character, digit, or field is blurred, stamped over, glared, or cut off, return "" for that value and set "needs_review": true and "confidence": "low". NEVER guess, pad, or autocomplete missing NID/BRC digits or names!
   - IGNORE NOISE & ARTIFACTS: Ignore cursive handwritten signatures ("স্বাক্ষর"), red/blue rubber stamps, circular officer seals, hologram/guilloche watermarks, QR codes, barcodes, dotted form underlines ("......"), blood group labels ("রক্তের গ্রুপ"), address lines, nationality labels ("বাংলাদেশী", "BANGLADESHI", "জাতীয়তা"), and headers ("গণপ্রজাতন্ত্রী বাংলাদেশ সরকার", "Government of the People's Republic of Bangladesh").
   - If the image is blank, dark, blurry, or NOT a Bangladeshi NID / Birth Registration Certificate, set "doc_type": "unknown", return "" for all person/number/date fields, and set "confidence": "low", "needs_review": true.
   - NEVER output placeholder strings like "unknown", "unreadable", "N/A", "null", "নেই", "বাংলাদেশী", or sequential dummy digits.
   - MANDATORY HONORIFIC VISARGA (ঃ) RULE: Bangladeshi names use Bengali Visarga "ঃ" (U+0983) followed by ONE space — NEVER colon ":", dot ".", or Anusvara "ং":
     * "মো:" / "মো." / "মোং" -> "মোঃ " (e.g., "মো:আব্দুল" -> "মোঃ আব্দুল")
     * "মোছা:" / "মোছা." / "মোছাং" -> "মোছাঃ " (e.g., "মোছা: নুরজাহান" -> "মোছাঃ নুরজাহান")
     * "মোসা:" / "মোসা." / "মোসাং" -> "মোসাঃ "
     * "আ:" / "আ." -> "আঃ " (e.g., "আ: খালেক" -> "আঃ খালেক")
     * (If printed in full as "মোহাম্মদ", "মোসাম্মাৎ", or "আব্দুল", keep the full word verbatim.)
   - UNICODE NFC NORMALIZATION: Merge decomposed nukta pairs (ড+় -> ড়, ঢ+় -> ঢ়, য+় -> য়), fix broken অ+া -> আ (never "অা"), merge split two-part vowel signs (ে+া -> ো, ে+ৗ -> ৌ), and keep pre-base signs (ি, ে, ৈ) in logical Unicode order after their consonant or Juktoborno.
   - STRICT BANGLA GLYPH & JUKTOBORNO (যুক্তবর্ণ) INTEGRITY:
     * Preserve all 11 vowels (অ–ঔ), 10 dependent kar signs (া–ৌ), 39 consonants (ক–ঁ), Fola modifiers (্য, ্র, ্ল, ্ব, ্ম, ্ন), রেফ (র্), and Hasanta (্) inside conjuncts (ক্ষ, ক্ষ্ম, জ্ঞ, ঞ্জ, ঞ্চ, ঞ্ছ, ঙ্গ, ঙ্ক, ঙ্ঘ, হ্ম, ত্ত, ত্র, দ্দ, দ্ধ, দ্র, ব্দ, শ্র, প্র, স্ত, স্থ, স্প, স্ম, স্ব, স্ত্র, ন্ত্র, ন্দ্র, ক্ত, ষ্ট, ষ্ঠ, ষ্ণ, ণ্ড, ন্ড, ন্ত, ন্দ, ন্ধ, ন্ন, ন্স, ম্প, ম্ব, ম্ভ, ম্ম, ল্ল, ল্প, শ্চ, চ্ছ, জ্জ, ট্ট, ত্ম, দ্ভ).
     * Disambiguate visually similar Bangla/English optical traps using Bangladeshi context: মোঃ vs মোং (use মোঃ / মোছাঃ / মোসাঃ with Visarga ঃ + space, never মোং), ক্ষ vs হ্ম (ব্রাহ্মণবাড়িয়া), জ্ঞ vs ঞ্জ vs ঙ্গ (গঞ্জ, ময়মনসিংহ), ত্ত vs ত্থ vs ঙ (উত্তর, সাত্তার), ব vs র vs ক (রহমান, করিম), ঘ vs ধ, ণ vs ন, খ vs থ, Khanda Ta (ৎ) vs ত্, Bangla ৪ vs English 8, ও vs ০ vs 0 vs O, 1 vs I/l, 5 vs S, 8 vs B.
   - STRICT SCRIPT ISOLATION: Keep Bangla digits (০–৯) ONLY inside Bangla fields (*_bn) and ASCII digits (0–9) ONLY inside English (*_en), ID, and Date fields. Never mix ০/0 or ৪/8. NEVER put Bengali characters in *_en or Latin letters in *_bn.
2. PRESERVE EXISTING VALUES, DOCUMENT LAYOUTS & CONDITIONAL BILINGUAL EXTRACTION:
   - NEW SMART NID (10-digit Plastic Chip Card): Prints "নাম:" + "Name:" (bilingual applicant), "পিতা:" (Bangla only), "মাতা:" (Bangla only), "Date of Birth:" (e.g., "15 Aug 1985" -> "15/08/1985"), and 10-digit "NID No" (strip internal spaces like "123 456 7890" -> "1234567890"). If the Smart NID back side shows 3-line ICAO MRZ ("I<BGD..."), transcribe those 3 lines verbatim separated by "\n" into "mrz_text".
   - OLD CLASSIC LAMINATED NID (13- or 17-digit Paper Card): Prints "নাম:", "Name:", "পিতা:" OR "স্বামী:" (put স্বামী ONLY into "spouse_name_bn", NEVER into "father_name_*"), "মাতা:", "Date of Birth:", and 13- or 17-digit "ID NO:".
   - OLD MANUAL / HANDWRITTEN BIRTH CERTIFICATE (ফরম-৩): Handwritten/typed Bangla-only form on ruled/dotted lines. Convert 17-digit "জন্ম নিবন্ধন নম্বর" (Bangla or ASCII digits) to 17 ASCII digits starting with birth year YYYY. Father/Mother NIDs are often absent -> return "" (NEVER fabricate). Read handwritten "জন্ম তারিখ" into "dob" and "নিবন্ধনের/প্রদানের তারিখ" into "registration_date".
   - NEW DIGITAL ONLINE BRC (BDRIS 2-Column Bilingual Sheet with QR/Barcode): Left column = Bangla, Right column = English. Top header has "নিবন্ধনের তারিখ / Date of Registration" & "সনদ প্রদানের তারিখ / Date of Issuance" -> put into "registration_date". Table has "Birth Registration Number / জন্ম নিবন্ধন নম্বর" (17 digits starting with YYYY), "জন্ম তারিখ / Date of Birth" -> "dob", "Sex / লিঙ্গ" -> "gender", Father/Mother Name & "Father's/Mother's NID" -> "father_nid"/"mother_nid". NEVER copy nationality ("বাংলাদেশী"/"BANGLADESHI") as a person's name!
   - BOTH LANGUAGES PRINTED: Keep BOTH exact OCR-extracted values verbatim as printed (fixing only broken Unicode & colon-vs-visarga মোঃ/মোছাঃ/মোসাঃ/আঃ artifacts). NEVER overwrite, translate, or alter root spelling ("মন্ডল" vs "মণ্ডল", "মোসাঃ" vs "মোছাঃ", "নুর" vs "নূর", "MOHAMMAD", "MOSAMMAT").
   - ONLY BANGLA PRINTED: Extract exact Bangla verbatim into *_bn and return "" for *_en (missing English will be generated separately).
   - ONLY ENGLISH PRINTED: Extract exact English verbatim into *_en and return "" for *_bn.
   - Set "detected_language" to "bilingual", "bn_only", "en_only", or "unknown".
3. NON-TRANSLITERABLE FIELDS (DOCUMENT NUMBERS, DATES, GENDER & SPOUSE):
   - Birth Registration Certificates: strictly 17 ASCII digits starting with the 4-digit birth year (YYYY...). Put Father's/Mother's NID ONLY into "father_nid" and "mother_nid", NEVER into "birth_reg_no"/"doc_number".
   - NID Cards: 10 ASCII digits (Smart NID) or 13/17 ASCII digits (Classic NID). Extract ONLY clearly visible digits.
   - Extract "dob" and "registration_date" in strict ASCII DD/MM/YYYY format (convert English/Bangla month names like "05 JAN 1990" or "১৪ মে ১৯৯০" -> "05/01/1990", "14/05/1990"). On Birth Certificates, NEVER copy registration_date into dob.
   - Set "gender" to "পুরুষ", "নারী", or "হিজড়া" ONLY if printed or clearly evident; otherwise return "".
   - If classic laminated NID prints "স্বামী:" (Husband), put that name into "spouse_name_bn" (and "spouse_name_en" only if printed). NEVER copy husband's name into father fields!
   - Leave "relation_suggestion" and "marital_status_suggestion" as "" unless directly evidenced on the document (e.g. "স্বামী:" implies "বিবাহিত").
   - Set "confidence" strictly to "high", "medium", or "low".
   - FEW-SHOT PATTERN REFERENCE:
     * Classic NID ("স্বামী:" present): {"doc_type":"nid","detected_language":"bn_only","nid_number":"19852694501234567","name_bn":"মোছাঃ নুরজাহান","name_en":"MST. NURJAHAN","spouse_name_bn":"মোঃ খালেক","father_name_bn":"","marital_status_suggestion":"বিবাহিত"}
     * Digital BRC (2-column bilingual): {"doc_type":"birth_certificate","detected_language":"bilingual","birth_reg_no":"20122694501098765","dob":"15/03/2012","registration_date":"10/08/2014","father_nid":"19822694501123456","name_bn":"আঃ কাদের","name_en":"ABDUL KADER"}

Return strictly ONE valid minified JSON object with ONLY these keys (use "" for any absent or unreadable field):
doc_type, detected_language, doc_number, nid_number, birth_reg_no, father_nid, mother_nid, registration_date, name_bn, name_en, dob, gender, father_name_bn, father_name_en, mother_name_bn, mother_name_en, spouse_name_bn, spouse_name_en, mrz_text, relation_suggestion, marital_status_suggestion, confidence, needs_review.
`;
}

function extractTextFromGemini(res) {
  if (Array.isArray(res?.steps)) {
    for (let i = res.steps.length - 1; i >= 0; i--) {
      const s = res.steps[i];
      if (s?.type === 'model_output' && Array.isArray(s.content)) {
        const txt = s.content.map(c => (c && c.text) ? c.text : '').join('').trim();
        if (txt) return txt;
      }
    }
  }
  if (typeof res?.output_text === 'string' && res.output_text.trim()) return res.output_text.trim();
  const parts = res?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) ? parts.map(p => p?.text || '').join('').trim() : '';
}

const GENDER_ALIAS_MAP = {
  'তৃতীয় লিঙ্গ': 'হিজড়া', 'তৃতীয় লিঙ্গ': 'হিজড়া', 'হিজড়া': 'হিজড়া', 'হিজড়া': 'হিজড়া',
  'third gender': 'হিজড়া', 'hijra': 'হিজড়া', 'other': 'হিজড়া',
  'male': 'পুরুষ', 'm': 'পুরুষ', 'man': 'পুরুষ', 'পুরুষ': 'পুরুষ', 'ছেলে': 'পুরুষ',
  'female': 'নারী', 'f': 'নারী', 'woman': 'নারী', 'নারী': 'নারী', 'মহিলা': 'নারী', 'মেয়ে': 'নারী', 'মেয়ে': 'নারী'
};

function normalizeGenderValue(gender) {
  const g = String(gender || '').trim();
  if (!g) return '';
  if (GENDER_ALIAS_MAP[g]) return GENDER_ALIAS_MAP[g];
  const low = g.toLowerCase();
  if (GENDER_ALIAS_MAP[low]) return GENDER_ALIAS_MAP[low];
  if (/নারী|মহিলা|female/i.test(g)) return 'নারী';
  if (/পুরুষ|male/i.test(g)) return 'পুরুষ';
  if (/হিজ|তৃতীয়|তৃতীয়|third|hijra/i.test(g)) return 'হিজড়া';
  return g;
}

function extractDigitCandidate(raw) {
  return normalizeDigits(raw || '').replace(/[^0-9]/g, '');
}

function isDummyDocNumber(digits) {
  if (!digits) return true;
  if (/^(\d)\1{7,}$/.test(digits)) return true;
  if (/^(?:1234567890|0123456789|9876543210|1234567890123|12345678901234567)$/.test(digits)) return true;
  return false;
}

function pickBestDocDigits(candidates, preferredLengths, opts = {}) {
  const { excludeSet = null, birthYear = '' } = opts || {};
  const isExcludedOrDummy = (d) => !d || isDummyDocNumber(d) || (excludeSet && excludeSet.has(d));
  const rawList = candidates.map(extractDigitCandidate).filter((d) => !isExcludedOrDummy(d));
  const active = rawList.filter((d) => !/^(?:(?:19|20)\d{6}|(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])(?:19|20)\d{2})$/.test(d));
  for (const len of preferredLengths) {
    const matches = active.filter((c) => c.length === len);
    if (matches.length) {
      if (len === 17 && birthYear) {
        const yrHit = matches.find((c) => c.startsWith(birthYear));
        if (yrHit) return yrHit;
      }
      return matches[0];
    }
    if (len === 17) {
      for (const cand of candidates) {
        if (!cand) continue;
        const norm = normalizeDigits(String(cand));
        if (birthYear) {
          const m = norm.match(new RegExp(`(?:^|[^0-9])(${birthYear}\\d{13})(?:[^0-9]|$)`));
          if (m && !isExcludedOrDummy(m[1])) return m[1];
        }
        const mGen = norm.match(/(?:^|[^0-9])((?:19|20)\d{15})(?:[^0-9]|$)/);
        if (mGen && !isExcludedOrDummy(mGen[1])) return mGen[1];
      }
    } else if (len === 10) {
      for (const cand of candidates) {
        if (!cand) continue;
        const norm = normalizeDigits(String(cand));
        const m10 = norm.match(/(?:^|[^0-9])(\d{10})(?:[^0-9]|$)/);
        if (m10 && !isExcludedOrDummy(m10[1])) return m10[1];
      }
    } else if (len === 13) {
      for (const cand of candidates) {
        if (!cand) continue;
        const norm = normalizeDigits(String(cand));
        const m13 = norm.match(/(?:^|[^0-9])(\d{13})(?:[^0-9]|$)/);
        if (m13 && !isExcludedOrDummy(m13[1])) return m13[1];
      }
    }
  }
  const longCand = active.find((d) => d.length >= 10 && d.length <= 17);
  return longCand || '';
}

function getDobYear(dobStr) {
  const m = String(standardizeDate(dobStr || '') || dobStr || '').match(/\b(19\d{2}|20\d{2})\b/);
  return m ? m[1] : '';
}

function isDocDigitsValidForType(docType, parsed, extraExclude = null) {
  if (!parsed || typeof parsed !== 'object') return false;
  const birthYear = getDobYear(parsed.dob || '');
  const regDigits = extractDigitCandidate(parsed.registration_date);
  const excludeSet = new Set([
    extractDigitCandidate(parsed.father_nid),
    extractDigitCandidate(parsed.mother_nid),
    regDigits,
    ...(extraExclude instanceof Set ? Array.from(extraExclude) : [])
  ].filter(Boolean));
  if (docType === 'birth_certificate') {
    return pickBestDocDigits([parsed.birth_reg_no, parsed.doc_number, parsed.nid_number], [17], { excludeSet, birthYear }).length === 17;
  }
  const d = pickBestDocDigits([parsed.nid_number, parsed.doc_number, parsed.birth_reg_no], [10, 17, 13], { excludeSet, birthYear });
  return d.length === 10 || d.length === 13 || d.length === 17;
}

function inferBangladeshiGender(data = {}) {
  const norm = normalizeGenderValue(data.gender || '');
  if (['পুরুষ', 'নারী', 'হিজড়া'].includes(norm)) return norm;
  const nameBn = String(data.name_bn || '').normalize('NFC').trim();
  const nameEn = String(data.name_en || '').toUpperCase().trim();
  if (/(?:^|\s)(?:মোছাঃ|মোছা:|মোসাম্মৎ|মোসাম্মত|শ্রীমতী|বেগম|খাতুন|আক্তার|আখতার|সুলতানা|পারভীন|পারভিন|নাহার|ইয়াসমিন|ইয়াসমিন|রানী|রাণী|দেবী|ফাতেমা|আয়েশা|আয়েশা|খাদিজা|মরিয়ম|মরিয়ম|সুমাইয়া|সুমাইয়া|সালমা|হালিমা|সখিনা|রেহানা|রোকসানা|বিবি)(?:\s|$)/.test(nameBn)
    || /\b(?:MOSAMMAT|MST\.?|BEGUM|KHATUN|AKTER|AKHTAR|SULTANA|PARVIN|NAHAR|YASMIN|RANI|DEVI|FATEMA|AYESHA|KHADIJA|MARIYAM|SUMAIYA|BIBI)\b/.test(nameEn)) {
    return 'নারী';
  }
  if ((/(?:^|\s)(?:মোঃ|মো:|মোহাম্মদ|মোহাম্মাদ|শ্রী|আব্দুল|আবদুল|আব্দুর|আবদুর|আবু)(?:\s|$)/.test(nameBn)
      || /(?:^|\s)(?:উদ্দিন|উদ্দীন)(?:\s|$)/.test(nameBn)
      || /\b(?:MD\.?|MOHAMMAD|ABDUL|ABDUR|ABU|UDDIN)\b/.test(nameEn))
    && !data.spouse_name_bn) {
    return 'পুরুষ';
  }
  return '';
}

function calcMrzCheckDigit(fieldStr = '') {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < fieldStr.length; i++) {
    const ch = fieldStr[i];
    let val = 0;
    if (ch >= '0' && ch <= '9') val = ch.charCodeAt(0) - 48;
    else if (ch >= 'A' && ch <= 'Z') val = ch.charCodeAt(0) - 55;
    else val = 0;
    sum += val * weights[i % 3];
  }
  return sum % 10;
}

function normMrzNumericSubstr(s = '') {
  return String(s || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/B/g, '8').replace(/S/g, '5').replace(/Z/g, '2').replace(/G/g, '6');
}

function parseBangladeshiTd1Mrz(rawMrzText = '', ocrData = {}) {
  const cleanRaw = normalizeDigits(String(rawMrzText || '')).toUpperCase().replace(/[^A-Z0-9<\r\n]+/g, '');
  if (!cleanRaw || cleanRaw.length < 25) return null;
  let lines = cleanRaw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 1 && cleanRaw.length >= 60) {
    lines = cleanRaw.match(/.{1,30}/g) || [];
  }
  const l1Idx = lines.findIndex(l => /^I[<A-Z0-9]BGD/.test(l));
  const l1 = l1Idx !== -1 ? lines[l1Idx] : (lines[0] || '');
  const l2 = l1Idx !== -1 ? (lines[l1Idx + 1] || '') : (lines[1] || '');
  const l3 = l1Idx !== -1 ? (lines[l1Idx + 2] || '') : (lines[2] || '');
  if (!/^I[<A-Z0-9]BGD/.test(l1) && !/^\d{6}[0-9OIBS][MFX<]/.test(normMrzNumericSubstr(l2))) return null;

  let mrzNid = '';
  let nidCheckValid = false;
  if (/^I[<A-Z0-9]BGD/.test(l1) && l1.length >= 16) {
    const rest10 = normMrzNumericSubstr(l1.slice(5, 15));
    const chk10 = normMrzNumericSubstr(l1[15] || '');
    if (/^\d{10}$/.test(rest10) && /^\d$/.test(chk10) && calcMrzCheckDigit(rest10) === Number(chk10)) {
      mrzNid = rest10;
      nidCheckValid = true;
    } else {
      const rest9 = normMrzNumericSubstr(l1.slice(5, 14));
      const chk9 = normMrzNumericSubstr(l1[14] || '');
      const tail1 = normMrzNumericSubstr(l1[15] || '');
      if (/^\d{9}$/.test(rest9) && /^\d$/.test(chk9) && calcMrzCheckDigit(rest9) === Number(chk9)) {
        mrzNid = /^\d$/.test(tail1) ? (rest9 + tail1) : rest9;
        nidCheckValid = true;
      }
    }
  }

  let mrzDob = '';
  let dobCheckValid = false;
  let mrzGender = '';
  const l2Norm = normMrzNumericSubstr(l2.slice(0, 7)) + l2.slice(7);
  if (/^\d{7}[MFX<]/.test(l2Norm)) {
    const dob6 = l2Norm.slice(0, 6);
    const dobChk = Number(l2Norm[6]);
    if (calcMrzCheckDigit(dob6) === dobChk) {
      const yy = Number(dob6.slice(0, 2));
      const mm = Number(dob6.slice(2, 4));
      const dd = Number(dob6.slice(4, 6));
      const ocrY = Number(getDobYear(ocrData?.dob || '') || 0);
      const curYY = new Date().getFullYear() % 100;
      const year = (ocrY && (ocrY % 100 === yy || Math.abs((ocrY % 100) - yy) <= 1))
        ? Math.floor(ocrY / 100) * 100 + yy
        : (yy > curYY ? 1900 + yy : 2000 + yy);
      if (isValidCalendarDate(dd, mm, year)) {
        mrzDob = `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${year}`;
        dobCheckValid = true;
      }
    }
    const sx = l2Norm[7];
    if (sx === 'M') mrzGender = 'পুরুষ';
    else if (sx === 'F') mrzGender = 'নারী';
  }

  let mrzNameEn = '';
  if (l3 && /[A-Z]{2,}<<[A-Z<]+/.test(l3)) {
    mrzNameEn = l3.replace(/<+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  return {
    mrzNid,
    nidCheckValid,
    mrzDob,
    dobCheckValid,
    mrzGender,
    mrzNameEn,
    verified: Boolean(nidCheckValid || dobCheckValid)
  };
}

function validateAndNormalizeOcrData(parsed, body = {}) {
  const warnings = [];
  for (const k of ['name_bn', 'name_en', 'father_name_bn', 'father_name_en', 'mother_name_bn', 'mother_name_en', 'spouse_name_bn', 'spouse_name_en', 'dob', 'gender', 'relation_suggestion', 'marital_status_suggestion', 'father_nid', 'mother_nid', 'registration_date', 'detected_language']) {
    parsed[k] = cleanOcrFieldText(parsed[k] ?? '');
  }
  for (const [bnKey, enKey] of [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ]) {
    let bnV = String(parsed[bnKey] || '').trim();
    let enV = normalizeDigits(String(parsed[enKey] || '').trim());
    if (enV !== String(parsed[enKey] || '').trim()) parsed[enKey] = enV;
    if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV) && enV && hasBengaliScript(enV)) {
      parsed[bnKey] = enV;
      parsed[enKey] = bnV.toUpperCase();
    } else {
      if (!bnV && hasBengaliScript(enV)) {
        parsed[bnKey] = enV;
        parsed[enKey] = '';
        bnV = enV;
        enV = '';
      }
      if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV)) {
        if (!enV || hasBengaliScript(enV)) parsed[enKey] = bnV.toUpperCase();
        parsed[bnKey] = '';
      }
      if (enV && hasBengaliScript(enV)) {
        if (!parsed[bnKey]) parsed[bnKey] = enV;
        parsed[enKey] = '';
      }
    }
  }

  if (parsed.dob) parsed.dob = standardizeDate(parsed.dob);
  const mrzInfo = typeof parseBangladeshiTd1Mrz === 'function' ? parseBangladeshiTd1Mrz(parsed.mrz_text || '', parsed) : null;
  if (mrzInfo && mrzInfo.verified) {
    parsed.mrz_verified = true;
    if (mrzInfo.dobCheckValid && mrzInfo.mrzDob) {
      if (!parsed.dob) {
        parsed.dob = mrzInfo.mrzDob;
      } else if (parsed.dob !== mrzInfo.mrzDob) {
        const isDayMonthSwap = parsed.dob.slice(0, 2) === mrzInfo.mrzDob.slice(3, 5) && parsed.dob.slice(3, 5) === mrzInfo.mrzDob.slice(0, 2) && parsed.dob.slice(6) === mrzInfo.mrzDob.slice(6);
        parsed.dob = mrzInfo.mrzDob;
        if (!isDayMonthSwap) {
          warnings.push(`স্মার্ট NID MRZ ও ফ্রন্টের জন্ম তারিখ অসামঞ্জস্য ছিল (${mrzInfo.mrzDob} ব্যবহার হয়েছে) — যাচাই করুন।`);
          parsed.needs_review = true;
        }
      }
    }
    if (mrzInfo.nidCheckValid && mrzInfo.mrzNid) {
      const curNidDigits = extractDigitCandidate(parsed.nid_number || parsed.doc_number);
      if (!curNidDigits) {
        parsed.nid_number = mrzInfo.mrzNid;
        parsed.doc_number = mrzInfo.mrzNid;
      } else if (curNidDigits !== mrzInfo.mrzNid) {
        warnings.push(`স্মার্ট NID MRZ ও নম্বরে পার্থক্য পাওয়া গেছে (MRZ: ${mrzInfo.mrzNid}) — NID নম্বর যাচাই করুন।`);
        parsed.nid_number = mrzInfo.mrzNid;
        parsed.doc_number = mrzInfo.mrzNid;
        parsed.needs_review = true;
      }
    }
    if (mrzInfo.mrzGender && !parsed.gender) parsed.gender = mrzInfo.mrzGender;
    if (mrzInfo.mrzNameEn && !parsed.name_en) parsed.name_en = mrzInfo.mrzNameEn;
  }
  const birthYear = getDobYear(parsed.dob);
  const regDigits = extractDigitCandidate(parsed.registration_date);
  const dobDigits = extractDigitCandidate(parsed.dob);
  const fatherNid = extractDigitCandidate(parsed.father_nid);
  const motherNid = extractDigitCandidate(parsed.mother_nid);
  parsed.father_nid = fatherNid;
  parsed.mother_nid = motherNid;
  const parentExclude = new Set([fatherNid, motherNid, dobDigits, regDigits].filter(Boolean));
  const rawDocType = String(parsed.doc_type || '').toLowerCase().trim();
  const rawAiNid = extractDigitCandidate(parsed.nid_number);
  const rawAiBrc = extractDigitCandidate(parsed.birth_reg_no);
  const rawAiDoc = extractDigitCandidate(parsed.doc_number);
  if (rawDocType === 'unknown' && !rawAiNid && !rawAiBrc && !rawAiDoc && !String(parsed.name_bn || '').trim() && !String(parsed.name_en || '').trim()) {
    parsed.doc_type = 'unknown';
    parsed.doc_number = '';
    parsed.nid_number = '';
    parsed.birth_reg_no = '';
    warnings.push('ছবিটি বৈধ বাংলাদেশী NID বা জন্ম নিবন্ধন সনদ নয় অথবা পড়া যাচ্ছে না — স্পষ্ট ছবি তুলুন।');
    parsed.ocr_warnings = warnings;
    parsed.confidence = 'low';
    parsed.needs_review = true;
    parsed.ocr_completeness = { valid: false, scorePct: 0, filledCore: 0, totalCore: 7, missingFields: ['doc_type', 'name_bn', 'name_en', 'doc_number', 'dob', 'gender', 'mother_name', 'father_or_spouse'], repaired: false };
    return parsed;
  }
  const cleanNidNotParent = rawAiNid && !parentExclude.has(rawAiNid) ? rawAiNid : '';
  const hasStrongBrcMetadata = Boolean(fatherNid || motherNid || parsed.registration_date);
  const hasBrcEvidence =
    parsed.doc_type === 'birth_certificate' ||
    hasStrongBrcMetadata ||
    (!cleanNidNotParent && rawAiBrc.length === 17);

  if (body.docType === 'birth_certificate') {
    parsed.doc_type = 'birth_certificate';
  } else if (body.docType === 'nid') {
    if (parsed.doc_type === 'birth_certificate' && rawAiBrc.length === 17 && (!cleanNidNotParent || hasStrongBrcMetadata)) {
      parsed.doc_type = 'birth_certificate';
      warnings.push('ডকুমেন্ট ধরন NID থাকলেও ছবিটি জন্ম নিবন্ধন (১৭ ডিজিট BRC) হিসেবে শনাক্ত হয়েছে।');
    } else {
      parsed.doc_type = 'nid';
    }
  } else {
    const hasSpouseOnDoc = Boolean(String(parsed.spouse_name_bn || parsed.spouse_name_en || '').trim());
    if (
      (parsed.doc_type === 'birth_certificate' && (!cleanNidNotParent || hasStrongBrcMetadata || (rawAiBrc.length === 17 && !hasSpouseOnDoc && cleanNidNotParent.length !== 10 && cleanNidNotParent.length !== 13))) ||
      (hasBrcEvidence && (!cleanNidNotParent || (rawAiBrc.length === 17 && hasStrongBrcMetadata)))
    ) {
      parsed.doc_type = 'birth_certificate';
    } else {
      parsed.doc_type = parsed.doc_type === 'birth_certificate' ? 'nid' : (parsed.doc_type || 'nid');
    }
  }

  if (parsed.gender) parsed.gender = normalizeGenderValue(parsed.gender);
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(parsed.gender || '').trim())) {
    const infG = inferBangladeshiGender(parsed);
    if (infG) { parsed.gender = infG; parsed.gender_inferred = true; }
  }
  const relMap = { 'ছেলে': 'পুত্র', 'মেয়ে': 'কন্যা', 'মেয়ে': 'কন্যা', 'বাবা': 'পিতা', 'মা': 'মাতা' };
  if (parsed.relation_suggestion) parsed.relation_suggestion = relMap[String(parsed.relation_suggestion).trim()] || String(parsed.relation_suggestion).trim();

  const spouseBn = String(parsed.spouse_name_bn || '').trim();
  const fatherBn = String(parsed.father_name_bn || '').trim();
  const spouseEn = String(parsed.spouse_name_en || '').trim();
  const fatherEn = String(parsed.father_name_en || '').trim();
  const normBnSame = spouseBn && fatherBn && stripPersonPrefixes(spouseBn) === stripPersonPrefixes(fatherBn);
  const normEnSame = spouseEn && fatherEn && stripPersonPrefixes(spouseEn) === stripPersonPrefixes(fatherEn);
  if (normBnSame || normEnSame) {
    parsed.father_name_bn = '';
    parsed.father_name_en = '';
  }
  if ((spouseBn || spouseEn) && !parsed.father_name_bn && !parsed.father_name_en) {
    warnings.push("পুরাতন NID-তে 'স্বামী' নাম পাওয়া গেছে (পিতার নাম ছাপা নেই) — পিতার নামের ঘরে স্বামী বসেনি, প্রয়োজনে পিতার নাম যাচাই/লিখুন।");
    if (!parsed.relation_suggestion) parsed.relation_suggestion = 'স্ত্রী';
  }

  if (parsed.doc_type === 'birth_certificate') {
    const cleanDoc = pickBestDocDigits([rawAiBrc, rawAiDoc, rawAiNid], [17], { excludeSet: parentExclude, birthYear });
    parsed.doc_number = cleanDoc;
    parsed.birth_reg_no = cleanDoc;
    parsed.nid_number = '';
    if (parentExclude.has(rawAiBrc) || parentExclude.has(rawAiDoc)) {
      warnings.push('জন্ম নিবন্ধন নম্বর থেকে পিতা/মাতার NID নম্বর বাদ দিয়ে সঠিক নম্বর বাছাই করা হয়েছে।');
    }
    if (cleanDoc.length === 17 && birthYear && !cleanDoc.startsWith(birthYear)) {
      const brcY = Number(cleanDoc.slice(0, 4));
      const dobY = Number(birthYear);
      if (brcY > dobY && (dobY < 2012 || brcY <= 2012)) {
        warnings.push(`পুরনো BRC-র প্রথম ৪ অঙ্ক (${cleanDoc.slice(0, 4)}) নিবন্ধনের সাল হতে পারে (জন্মসাল ${birthYear}) — সনদ মিলিয়ে নিন।`);
      } else {
        warnings.push(`জন্ম নিবন্ধনের প্রথম ৪ অঙ্ক (${cleanDoc.slice(0, 4)}) জন্মসাল (${birthYear})-এর সাথে মিলছে না — ১৭ ডিজিট নম্বর যাচাই করুন।`);
      }
    }
    if (cleanDoc.length !== 17) warnings.push(`জন্ম নিবন্ধন নম্বরটি ${cleanDoc.length || 0} সংখ্যার (১৭ সংখ্যা প্রয়োজন) — যাচাই করুন।`);
    const dobP = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(parsed.dob || ''));
    const stdReg = parsed.registration_date ? (standardizeDate(parsed.registration_date) || parsed.registration_date) : '';
    const regP = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(stdReg || ''));
    if (dobP && regP) {
      const dobT = new Date(Number(dobP[3]), Number(dobP[2]) - 1, Number(dobP[1])).getTime();
      const regT = new Date(Number(regP[3]), Number(regP[2]) - 1, Number(regP[1])).getTime();
      if (regT < dobT) warnings.push('জন্ম তারিখ ও নিবন্ধনের তারিখ অসামঞ্জস্যপূর্ণ (নিবন্ধনের তারিখ জন্ম তারিখের আগে) — তারিখ যাচাই করুন।');
    }
  } else {
    let cleanDoc = pickBestDocDigits([rawAiNid, rawAiDoc, rawAiBrc], [10, 17, 13], { excludeSet: parentExclude, birthYear });
    if (cleanDoc.length === 13) {
      if (birthYear) { cleanDoc = birthYear + cleanDoc; parsed.nid_converted_to_17 = true; }
      else warnings.push('১৩ সংখ্যার NID-র জন্মসাল না পাওয়ায় ১৭ সংখ্যায় রূপান্তর করা যায়নি।');
    }
    parsed.doc_type = parsed.doc_type || 'nid';
    parsed.doc_number = cleanDoc;
    parsed.nid_number = cleanDoc;
    parsed.birth_reg_no = '';
    if (cleanDoc.length !== 10 && cleanDoc.length !== 17) {
      warnings.push(`NID নম্বরটি ${cleanDoc.length || 0} সংখ্যার (১০ বা ১৭ সংখ্যা প্রয়োজন) — যাচাই করুন।`);
    }
  }

  const selfNormWk = stripPersonPrefixes(parsed.name_bn || '');
  const fNormWk = stripPersonPrefixes(parsed.father_name_bn || '');
  const mNormWk = stripPersonPrefixes(parsed.mother_name_bn || '');
  if (selfNormWk && selfNormWk.length >= 4 && (selfNormWk === fNormWk || selfNormWk === mNormWk)) {
    warnings.push('নাম এবং পিতা/মাতার নাম হুবহু এক — স্ক্যান লাইন শিফট হয়েছে কি না যাচাই করুন।');
  }

  const enAutoFilled = [];
  const bnAutoFilled = [];
  const bnDigitMap = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  if (!parsed.field_sources || typeof parsed.field_sources !== 'object') {
    parsed.field_sources = {};
  }
  for (const [baseKey, bnKey, enKey] of [
    ['name', 'name_bn', 'name_en'],
    ['father_name', 'father_name_bn', 'father_name_en'],
    ['mother_name', 'mother_name_bn', 'mother_name_en'],
    ['spouse_name', 'spouse_name_bn', 'spouse_name_en']
  ]) {
    const bnVal = String(parsed[bnKey] || '').trim();
    const enVal = String(parsed[enKey] || '').trim();
    const existingSrc = parsed.field_sources[baseKey] || {};
    const srcEntry = {
      bn_source: existingSrc.bn_source || (bnVal && hasBengaliScript(bnVal) ? 'ocr' : null),
      en_source: existingSrc.en_source || (enVal && !hasBengaliScript(enVal) ? 'ocr' : null)
    };
    if (bnVal && (!enVal || hasBengaliScript(enVal))) {
      const tr = transliterateBnToEn(bnVal);
      if (tr) {
        parsed[enKey] = tr;
        enAutoFilled.push(enKey);
        srcEntry.en_source = 'generated';
      }
    } else if (enVal && (!bnVal || !hasBengaliScript(bnVal))) {
      const trBn = transliterateEnToBn(enVal);
      if (trBn && hasBengaliScript(trBn)) {
        parsed[bnKey] = trBn;
        bnAutoFilled.push(bnKey);
        srcEntry.bn_source = 'generated';
      }
    }
    if (parsed[bnKey] && hasBengaliScript(parsed[bnKey])) {
      parsed[bnKey] = String(parsed[bnKey]).replace(/[0-9]/g, d => bnDigitMap[Number(d)]);
    }
    if (parsed[enKey] && !hasBengaliScript(parsed[enKey])) {
      parsed[enKey] = normalizeDigits(parsed[enKey]);
    }
    parsed.field_sources[baseKey] = srcEntry;
  }
  if (enAutoFilled.length > 0) {
    parsed.auto_transliterated_en = true;
    warnings.push('বাংলা-অনলি সনদ থেকে ইংরেজি নাম স্বয়ংক্রিয়ভাবে রূপান্তর করা হয়েছে — বানান যাচাই করুন।');
  }
  if (bnAutoFilled.length > 0) {
    parsed.auto_transliterated_bn = true;
    warnings.push('ইংরেজি-অনলি সনদ থেকে বাংলা নাম স্বয়ংক্রিয়ভাবে রূপান্তর করা হয়েছে — বানান যাচাই করুন।');
  }

  if (!parsed.marital_status_suggestion) {
    if (parsed.spouse_name_bn || parsed.spouse_name_en) parsed.marital_status_suggestion = 'বিবাহিত';
  }

  if (!String(parsed.name_bn || '').trim()) warnings.push('বাংলা নাম পড়া যায়নি।');
  if (!String(parsed.name_en || '').trim()) warnings.push('ইংরেজি নাম পড়া যায়নি।');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(parsed.dob || ''))) warnings.push('জন্ম তারিখ (DD/MM/YYYY) স্পষ্ট নয় — মিলিয়ে নিন।');
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(parsed.gender || '').trim())) warnings.push('লিঙ্গ স্পষ্ট নয় — নির্বাচন যাচাই করুন।');
  if (!String(parsed.mother_name_bn || '').trim() && !String(parsed.mother_name_en || '').trim()) warnings.push('মাতার নাম পড়া যায়নি — প্রয়োজনে হাতে লিখুন।');
  const rawConf = parsed.confidence;
  const numConf = typeof rawConf === 'number' ? rawConf : (/^\d+(?:\.\d+)?$/.test(String(rawConf || '').trim()) ? Number(rawConf) : NaN);
  if ((Number.isFinite(numConf) && numConf > 0 && numConf < 0.6) || /^(?:low|very_low|poor)$/i.test(String(rawConf || '').trim())) {
    parsed.confidence = 'low';
  } else if (Number.isFinite(numConf) && numConf >= 0.6) {
    parsed.confidence = numConf >= 0.85 ? 'high' : 'medium';
  } else if (typeof rawConf === 'string' && rawConf.trim()) {
    parsed.confidence = rawConf.trim().toLowerCase();
  }
  if (parsed.confidence === 'low') warnings.push('ছবিটি কিছুটা ঝাপসা/অস্পষ্ট — সাবমিটের আগে তথ্য মিলিয়ে নিন।');

  for (const [bnKey, enKey] of [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ]) {
    if (parsed[enKey]) {
      parsed[enKey] = normalizeEnglishHonorificPrefix(parsed[enKey], parsed[bnKey]);
    }
  }

  const missingFields = [];
  if (!String(parsed.name_bn || '').trim() || !hasBengaliScript(parsed.name_bn)) missingFields.push('name_bn');
  if (!String(parsed.name_en || '').trim() || hasBengaliScript(parsed.name_en)) missingFields.push('name_en');
  const validDoc = parsed.doc_type === 'birth_certificate'
    ? String(parsed.birth_reg_no || '').length === 17
    : [10, 17].includes(String(parsed.nid_number || '').length);
  if (!validDoc) missingFields.push('doc_number');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(parsed.dob || ''))) missingFields.push('dob');
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(parsed.gender || '').trim())) missingFields.push('gender');
  if (!String(parsed.mother_name_bn || '').trim() && !String(parsed.mother_name_en || '').trim()) missingFields.push('mother_name');
  if (!String(parsed.father_name_bn || '').trim() && !String(parsed.father_name_en || '').trim() && !String(parsed.spouse_name_bn || '').trim() && !String(parsed.spouse_name_en || '').trim()) {
    missingFields.push('father_or_spouse');
  }
  const filledCore = Math.max(0, 7 - missingFields.length);
  parsed.ocr_completeness = {
    valid: missingFields.length === 0,
    scorePct: Math.round((filledCore / 7) * 100),
    filledCore,
    totalCore: 7,
    missingFields,
    repaired: Boolean(parsed.auto_transliterated_en || parsed.auto_transliterated_bn || parsed.deepseek_en_completed || parsed.gemini_bilingual_completed || parsed._json_repaired || parsed.gender_inferred)
  };

  const normMob = body.mobileNumber ? normalizeDigits(body.mobileNumber).replace(/[^0-9]/g, '').trim() : '';
  if (normMob && !/^01[3-9]\d{8}$/.test(normMob)) warnings.push('মোবাইল নম্বরটি সঠিক ১১ সংখ্যার নয়।');

  parsed.marital_status = body.maritalStatus || parsed.marital_status_suggestion || '';
  parsed.religion = body.religion || '';
  parsed.mobile_number = normMob;
  parsed.ocr_warnings = warnings;
  parsed.needs_review = Boolean(
    parsed.needs_review === true ||
    parsed.confidence === 'low' ||
    missingFields.length > 0 ||
    warnings.some(w => /যাচাই|পড়া যায়নি|স্পষ্ট নয়|ঝাপসা|মিলছে না/.test(w))
  );
  return parsed;
}

const COMPACT_SUMMARY_STRIP_KEYS = new Set([
  'latest_backup_json', 'backup_json', 'payload_json', 'payload', 'media', 'latestBackup',
  'applicant_photo_url', 'house_photo_url', 'signature_url',
  'photo_data', 'house_data', 'signature_data', 'nid_front_data', 'nid_back_data',
  'photoData', 'houseData', 'signatureData', 'nidFrontData', 'nidBackData',
  'docPhotoData', 'imageBase64'
]);

function isRawEntryNeedingCompaction(obj = {}) {
  if (!obj || typeof obj !== 'object') return false;
  for (const [k, v] of Object.entries(obj)) {
    if (COMPACT_SUMMARY_STRIP_KEYS.has(k)) return true;
    if (typeof v === 'string' && (v.startsWith('data:') || v.length > 4096)) return true;
  }
  return false;
}

function compactSummaryEntry(docId, obj = {}) {
  const out = {};
  let detectedPhoto = Boolean(obj && (obj.has_photos || obj.hasPhotos));
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    if (k === 'applicant_photo_url' || k === 'house_photo_url' || k === 'signature_url' || k === 'photo_data' || k === 'photoData') {
      if (typeof v === 'string' && v.trim().length > 10) detectedPhoto = true;
      continue;
    }
    if (COMPACT_SUMMARY_STRIP_KEYS.has(k)) continue;
    if (typeof v === 'string' && (v.startsWith('data:') || (v.length > 4096 && /^[A-Za-z0-9+/=\s]+$/.test(v.slice(0, 256))))) {
      continue;
    }
    out[k] = v;
  }
  if (detectedPhoto && out.has_photos === undefined) out.has_photos = true;
  out.docId = String(obj?.docId || docId || out.family_id || out.nid_number || '');
  return out;
}

async function bumpWorkerRoomVersion(env, roomCode, verPatch = {}) {
  try {
    if (!env || !env.FC_MEDIA) return;
    const now = Date.now();
    const room = normalizeWorkerRoomCode(roomCode || 'FC-101');
    await r2UpdateJsonWithCas(env, roomStateKey(room), () => defaultRoomState(room), (state) => {
      const next = state && typeof state === 'object' ? { ...defaultRoomState(room), ...state } : defaultRoomState(room);
      const prevMeta = next.meta || {};
      next.meta = {
        ...defaultRoomMeta(room),
        ...prevMeta,
        room,
        ...verPatch,
        sync_seq: (Number(prevMeta.sync_seq) || 0) + 1,
        updated_at: new Date(now).toISOString()
      };
      return { data: next, result: next.meta };
    }, 8);
  } catch (err) {
    console.warn('[WorkerRoomVersion] warning:', err?.message || err);
  }
}

async function emitWorkerRoomSyncSignal(env, roomCode, type, text, payloadObj = {}, senderOpts = {}) {
  try {
    if (!env || !env.FC_MEDIA) return;
    const now = Date.now();
    const room = normalizeWorkerRoomCode(roomCode || 'FC-101');
    const msgId = makeWorkerRoomMsgId(now);
    const sigType = type || 'application_status';
    const preview = clampUtf8String(String(text || sigType || 'sync').slice(0, 200), 200);
    const msg = normalizeWorkerRoomMsg({
      id: msgId,
      room,
      type: sigType,
      text: clampUtf8String(String(text || '').slice(0, 1200), 1200),
      payload: payloadObj && typeof payloadObj === 'object' ? payloadObj : {},
      senderName: String(senderOpts.senderName || 'সিস্টেম সিঙ্ক').slice(0, 60),
      senderClient: String(senderOpts.senderClient || 'server').slice(0, 30),
      senderId: String(senderOpts.senderId || 'worker_sync').slice(0, 64),
      ts: now,
      createdAt: new Date(now).toISOString()
    }, room, { useServerTs: true, authoritativeTs: now });
    await r2UpdateJsonWithCas(env, roomStateKey(room), () => defaultRoomState(room), (state) => {
      const next = state && typeof state === 'object' ? { ...defaultRoomState(room), ...state } : defaultRoomState(room);
      const msgs = Array.isArray(next.messages) ? next.messages.filter((m) => m && m.id !== msg.id) : [];
      msgs.push(msg);
      next.messages = compactWorkerRoomMessages(msgs);
      const prevMeta = next.meta || {};
      const verUpdates = {};
      if (sigType === 'application_queued' || sigType === 'application_status' || sigType === 'collector_access') {
        verUpdates.apps_ver = now;
      }
      if (sigType === 'survey_house_saved' || sigType === 'application_queued' || sigType === 'application_status') {
        verUpdates.houses_ver = now;
      }
      if (sigType === 'survey_timer_ended') {
        verUpdates.timers_ver = now;
      }
      if (sigType === 'collector_access') {
        verUpdates.collectors_ver = now;
      }
      if (!WORKER_SILENT_SIGNAL_TYPES.has(sigType)) {
        verUpdates.chat_ver = now;
      }
      next.meta = {
        ...defaultRoomMeta(room),
        ...prevMeta,
        ...verUpdates,
        room,
        last_msg_id: msg.id,
        last_msg_ts: Math.max(now, Number(prevMeta.last_msg_ts || 0)),
        last_sender: msg.senderName || 'সিস্টেম সিঙ্ক',
        last_preview: preview,
        cleared_at_ms: Number(prevMeta.cleared_at_ms || 0),
        sync_seq: (Number(prevMeta.sync_seq) || 0) + 1,
        updated_at: new Date(now).toISOString()
      };
      return { data: next, result: msg };
    }, 8);
    return true;
  } catch (err) {
    console.warn('[WorkerRoomSignal] error:', err?.message || err);
    return false;
  }
}

async function mirrorApplicationStatusToHouseAndCard(env, app = {}, extra = {}) {
  try {
    if (!env || !env.FC_MEDIA) return;
    if (!app || (!app.canonicalDocNumber && !app.govFamilyId && !app.appId)) return;
    const statusMap = {
      submitted: 'COMPLETED',
      needs_fix: 'INCOMPLETE_ACTIONABLE',
      in_progress: 'IN_PROGRESS',
      queued: 'INCOMPLETE_ACTIONABLE'
    };
    const houseStatus = statusMap[String(app.queueStatus || '')] || 'IN_PROGRESS';
    const nowIso = new Date().toISOString();
    const appRoom = normalizeWorkerRoomCode(app.roomCode || app.room_code || 'FC-101');
    const candHouseIds = [];
    if (app.canonicalDocNumber) candHouseIds.push(`nid_${app.canonicalDocNumber}`, app.canonicalDocNumber);
    if (app.govFamilyId) candHouseIds.push(app.govFamilyId);
    if (app.appId && !candHouseIds.includes(app.appId)) candHouseIds.push(app.appId);
    const uniqIds = Array.from(new Set(candHouseIds));

    await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (idx) => {
      const houses = { ...(idx?.houses || {}) };
      const cards = { ...(idx?.cards || {}) };
      let changed = false;
      for (const hId of uniqIds) {
        if (houses[hId] && normalizeWorkerRoomCode(houses[hId].room_code || '') === appRoom) {
          houses[hId] = {
            ...houses[hId],
            survey_status: houseStatus,
            updated_at: nowIso,
            ...(app.govFamilyId ? { family_id: String(app.govFamilyId).slice(0, 64) } : {}),
            ...(extra.fixNote ? { notes: String(extra.fixNote).slice(0, 300) } : {})
          };
          changed = true;
        }
        if (cards[hId] && normalizeWorkerRoomCode(cards[hId].room_code || '') === appRoom) {
          cards[hId] = {
            ...cards[hId],
            survey_status: houseStatus,
            updated_at: nowIso,
            ...(app.govFamilyId ? { family_id: String(app.govFamilyId).slice(0, 64) } : {}),
            ...(extra.fixNote ? { notes: String(extra.fixNote).slice(0, 300) } : {})
          };
          changed = true;
        }
      }
      if (!changed) return { abort: true, result: { ok: true, skipped: true } };
      return { data: { houses, cards }, result: { ok: true } };
    }).catch(() => {});

    for (const hId of uniqIds) {
      const card = await r2ReadJson(env, `cards/docs/${hId}.json`, null).catch(() => null);
      if (card && normalizeWorkerRoomCode(card.room_code || '') === appRoom) {
        await r2PutJson(env, `cards/docs/${hId}.json`, {
          ...card,
          survey_status: houseStatus,
          updated_at: nowIso,
          ...(app.govFamilyId ? { family_id: String(app.govFamilyId).slice(0, 64) } : {}),
          ...(extra.fixNote ? { notes: String(extra.fixNote).slice(0, 300) } : {})
        }).catch(() => {});
      }
      const house = await r2ReadJson(env, `houses/docs/${hId}.json`, null).catch(() => null);
      if (house && normalizeWorkerRoomCode(house.room_code || '') === appRoom) {
        await r2PutJson(env, `houses/docs/${hId}.json`, {
          ...house,
          survey_status: houseStatus,
          updated_at: nowIso,
          ...(app.govFamilyId ? { family_id: String(app.govFamilyId).slice(0, 64) } : {}),
          ...(extra.fixNote ? { notes: String(extra.fixNote).slice(0, 300) } : {})
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[WorkerStatusMirror] error:', err?.message || err);
  }
}

async function syncWorkerToR2(data = {}, body = {}, env = {}) {
  try {
    if (!env || !env.FC_MEDIA) return false;
    const rawId = normalizeDigits(body.familyId || data.family_id || data.nid_number || data.birth_reg_no || data.doc_number || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!rawId || (!data.name_bn && !data.name_en)) return false;
    const nowIso = new Date().toISOString();
    const existing = await r2ReadJson(env, `cards/docs/${rawId}.json`, null).catch(() => null);
    const roomCode = (body.roomCode || body.room_code || body.room)
      ? normalizeWorkerRoomCode(body.roomCode || body.room_code || body.room)
      : '';
    if (!roomCode) return false;
    if (existing && normalizeWorkerRoomCode(existing.room_code || '') !== roomCode) return false;
    const patch = {
      ...(existing && typeof existing === 'object' ? existing : {}),
      docId: rawId,
      doc_type: data.doc_type || 'nid',
      updated_at: nowIso
    };
    if (roomCode) patch.room_code = roomCode;
    const optionalKeys = [
      'name_bn', 'name_en', 'dob', 'gender', 'nid_number', 'birth_reg_no',
      'father_nid', 'mother_nid', 'father_name_bn', 'father_name_en',
      'mother_name_bn', 'mother_name_en', 'spouse_name_bn', 'spouse_name_en',
      'marital_status', 'religion', 'mobile_number', 'ocr_model_used'
    ];
    for (const k of optionalKeys) {
      const clean = String(data[k] || '').trim();
      if (clean) patch[k] = clean;
    }
    const famId = normalizeDigits(body.familyId || data.family_id || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (famId) patch.family_id = famId;
    if (Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lng)) && !(Number(body.lat) === 0 && Number(body.lng) === 0)) {
      patch.lat = Number(body.lat);
      patch.lng = Number(body.lng);
      patch.accuracy = Math.max(1, Math.round(Number(body.accuracy) || 10));
      if (body.plusCode) patch.plus_code = String(body.plusCode).slice(0, 32);
      patch.geo_recorded_at = new Date(body.geoRecordedAt || Date.now()).toISOString();
      patch.location_source = String(body.locationSource || 'application_start').slice(0, 40);
    }
    await r2PutJson(env, `cards/docs/${rawId}.json`, patch);
    return true;
  } catch (err) {
    console.error('[WorkerR2] family_cards sync error:', err?.message || err);
    return false;
  }
}

const ALLOWED_APPLICATION_STATUSES = new Set(['draft', 'queued', 'in_progress', 'needs_fix', 'submitted']);

function canonicalizeApplicationDocNumber(rawDocNumber = '', dob = '', docType = 'auto') {
  let digits = normalizeDigits(rawDocNumber || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (docType !== 'birth_certificate' && digits.length === 13) {
    const stdDob = standardizeDate(dob || '');
    const ym = stdDob.match(/(\d{4})$/) || stdDob.match(/^(\d{4})-/);
    if (ym && !digits.startsWith(ym[1])) {
      digits = ym[1] + digits;
    }
  }
  return digits.slice(0, 20);
}

function makeApplicationId(canonicalDocNumber = '', fallbackId = '') {
  const cleanDoc = normalizeDigits(canonicalDocNumber || '').replace(/[^0-9]/g, '');
  if (cleanDoc.length >= 10) return `APP_${cleanDoc}`;
  const cleanFallback = String(fallbackId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  if (cleanFallback) return cleanFallback;
  return `DRAFT_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function parseSurveyApplicationDoc(doc = {}) {
  if (!doc || typeof doc !== 'object') return {};
  if (!doc.fields) {
    let payload = doc.payload && typeof doc.payload === 'object' ? doc.payload : {};
    if (!Object.keys(payload).length && typeof doc.payload_json === 'string' && doc.payload_json) {
      try { payload = JSON.parse(doc.payload_json); } catch (_) { payload = {}; }
    }
    const appId = String(doc.appId || doc.app_id || doc._docId || '');
    const canon = String(doc.canonicalDocNumber || doc.canonical_doc_number || '');
    const dType = String(doc.docType || doc.doc_type || 'nid');
    const nBn = String(doc.applicantNameBn || doc.applicant_name_bn || doc.name_bn || '');
    const nEn = String(doc.applicantNameEn || doc.applicant_name_en || doc.name_en || '');
    const mob = String(doc.mobileNumber || doc.mobile_number || '');
    const qSt = String(doc.queueStatus || doc.queue_status || 'queued');
    const cName = String(doc.collectorName || doc.collector_name || '');
    const cId = String(doc.collectorId || doc.collector_id || '');
    const rCode = normalizeWorkerRoomCode(doc.roomCode || doc.room_code || 'FC-101');
    const clBy = String(doc.claimedBy || doc.claimed_by || '');
    const gFid = String(doc.govFamilyId || doc.gov_family_id || '');
    const fNote = String(doc.fixNote || doc.fix_note || '');
    const rPct = Number(doc.readinessPct ?? doc.readiness_pct ?? 0) || 0;
    const mCnt = Number(doc.memberCount ?? doc.member_count ?? 0) || 0;
    const hPh = Boolean(doc.hasPhotos ?? doc.has_photos);
    const pFlg = String(doc.photoFlags || doc.photo_flags || '');
    const s4 = payload.step4 && typeof payload.step4 === 'object' ? payload.step4 : {};
    const s11Gps = payload.step11_notes?.gps && typeof payload.step11_notes.gps === 'object' ? payload.step11_notes.gps : null;
    const rawLat = doc.lat !== null && doc.lat !== undefined && doc.lat !== '' ? Number(doc.lat) : (s11Gps && s11Gps.lat !== undefined && s11Gps.lat !== null ? Number(s11Gps.lat) : null);
    const rawLng = doc.lng !== null && doc.lng !== undefined && doc.lng !== '' ? Number(doc.lng) : (s11Gps && s11Gps.lng !== undefined && s11Gps.lng !== null ? Number(s11Gps.lng) : null);
    const validLatLng = Number.isFinite(rawLat) && Number.isFinite(rawLng) && !(rawLat === 0 && rawLng === 0);
    return {
      appId,
      app_id: appId,
      canonicalDocNumber: canon,
      canonical_doc_number: canon,
      docType: dType,
      doc_type: dType,
      applicantNameBn: nBn,
      name_bn: nBn,
      applicantNameEn: nEn,
      name_en: nEn,
      dob: String(doc.dob || ''),
      mobileNumber: mob,
      mobile_number: mob,
      queueStatus: qSt,
      queue_status: qSt,
      collectorName: cName,
      collector_name: cName,
      collectorId: cId,
      collector_id: cId,
      roomCode: rCode,
      room_code: rCode,
      claimedBy: clBy,
      claimed_by: clBy,
      claimedAtMs: Number(doc.claimedAtMs ?? doc.claimed_at_ms ?? 0) || 0,
      submittedAtMs: Number(doc.submittedAtMs ?? doc.submitted_at_ms ?? 0) || 0,
      govFamilyId: gFid,
      gov_family_id: gFid,
      fixNote: fNote,
      fix_note: fNote,
      readinessPct: rPct,
      readiness_pct: rPct,
      memberCount: mCnt,
      member_count: mCnt,
      hasPhotos: hPh,
      has_photos: hPh,
      photoFlags: pFlg,
      photo_flags: pFlg,
      ...(doc.mediaHash || doc.media_hash ? { mediaHash: String(doc.mediaHash || doc.media_hash).slice(0, 32) } : {}),
      village: String(doc.village || s4.village || ''),
      ward: String(doc.ward || s4.ward || ''),
      union: String(doc.union || s4.union || ''),
      upazila: String(doc.upazila || s4.upazila || ''),
      district: String(doc.district || s4.district || ''),
      postcode: String(doc.postcode || s4.postcode || ''),
      lat: validLatLng ? rawLat : null,
      lng: validLatLng ? rawLng : null,
      plusCode: String(doc.plusCode || doc.plus_code || s11Gps?.plusCode || s11Gps?.plus_code || ''),
      ...(Number.isFinite(Number(doc.accuracy ?? s11Gps?.accuracy)) && Number(doc.accuracy ?? s11Gps?.accuracy) > 0 ? { accuracy: Math.round(Number(doc.accuracy ?? s11Gps?.accuracy)) } : {}),
      ...(doc.geo_recorded_at ? { geo_recorded_at: String(doc.geo_recorded_at) } : {}),
      createdAtMs: Number(doc.createdAtMs ?? doc.created_at_ms ?? 0) || 0,
      updatedAtMs: Number(doc.updatedAtMs ?? doc.updated_at_ms ?? 0) || 0,
      ...(doc.ocrStats && typeof doc.ocrStats === 'object' ? { ocrStats: doc.ocrStats } : (payload._ocrStats && typeof payload._ocrStats === 'object' ? { ocrStats: payload._ocrStats } : {})),
      ...(Array.isArray(doc.memberDocs) && doc.memberDocs.length ? { memberDocs: doc.memberDocs } : {}),
      payload
    };
  }
  return {};
}

function extractAppMemberDocs(doc = {}) {
  if (Array.isArray(doc.memberDocs) && doc.memberDocs.length) {
    return doc.memberDocs.map((d) => normalizeDigits(d).replace(/[^0-9]/g, '')).filter((d) => d.length >= 10).slice(0, 40);
  }
  const mems = Array.isArray(doc.payload?.step9_members)
    ? doc.payload.step9_members
    : (Array.isArray(doc.payload?.members) ? doc.payload.members : []);
  return Array.from(new Set(
    mems.map((m) => normalizeDigits(m?.docNumber || m?.docNum || '').replace(/[^0-9]/g, '')).filter((d) => d.length >= 10)
  )).slice(0, 40);
}

function compactAppSummaryEntry(doc = {}) {
  const p = parseSurveyApplicationDoc(doc);
  const s1 = p.payload?.step1 || {};
  const s2 = p.payload?.step2 || {};
  const s4 = p.payload?.step4 || {};
  const ocrStats = (doc.ocrStats && typeof doc.ocrStats === 'object')
    ? doc.ocrStats
    : (p.ocrStats && typeof p.ocrStats === 'object' ? p.ocrStats : (p.payload?._ocrStats && typeof p.payload._ocrStats === 'object' ? p.payload._ocrStats : null));
  const memberDocs = extractAppMemberDocs(doc.memberDocs ? doc : p);
  const lightPayload = {};
  if (p.docType || p.canonicalDocNumber || p.dob || s1.docNumber) {
    lightPayload.step1 = {
      docType: s1.docType || p.docType || 'nid',
      docNumber: s1.docNumber || p.canonicalDocNumber || '',
      dob: s1.dob || p.dob || ''
    };
  }
  if (p.applicantNameBn || p.applicantNameEn || p.mobileNumber || s2.nameBn) {
    lightPayload.step2 = {
      ...(s2.nameBn || p.applicantNameBn ? { nameBn: s2.nameBn || p.applicantNameBn } : {}),
      ...(s2.nameEn || p.applicantNameEn ? { nameEn: s2.nameEn || p.applicantNameEn } : {}),
      ...(s2.mobile || p.mobileNumber ? { mobile: s2.mobile || p.mobileNumber } : {})
    };
  }
  if (s4.village || p.village || s4.ward || p.ward || s4.union || p.union || s4.upazila || p.upazila || s4.postcode || p.postcode) {
    lightPayload.step4 = {
      ...(s4.village || p.village ? { village: s4.village || p.village } : {}),
      ...(s4.ward || p.ward ? { ward: s4.ward || p.ward } : {}),
      ...(s4.union || p.union ? { union: s4.union || p.union } : {}),
      ...(s4.upazila || p.upazila ? { upazila: s4.upazila || p.upazila } : {}),
      ...(s4.district || p.district ? { district: s4.district || p.district } : {}),
      ...(s4.postcode || p.postcode ? { postcode: s4.postcode || p.postcode } : {})
    };
  }
  const out = {
    appId: p.appId || '',
    canonicalDocNumber: p.canonicalDocNumber || '',
    docType: p.docType || 'nid',
    applicantNameBn: p.applicantNameBn || '',
    applicantNameEn: p.applicantNameEn || '',
    dob: p.dob || '',
    mobileNumber: p.mobileNumber || '',
    queueStatus: p.queueStatus || 'queued',
    collectorName: p.collectorName || '',
    collectorId: p.collectorId || '',
    roomCode: p.roomCode || 'FC-101',
    claimedBy: p.claimedBy || '',
    claimedAtMs: Number(p.claimedAtMs || 0) || 0,
    submittedAtMs: Number(p.submittedAtMs || 0) || 0,
    govFamilyId: p.govFamilyId || '',
    fixNote: p.fixNote || '',
    readinessPct: Number(p.readinessPct || 0) || 0,
    memberCount: Number(p.memberCount || 0) || 0,
    hasPhotos: Boolean(p.hasPhotos),
    photoFlags: p.photoFlags || '',
    ...(p.mediaHash ? { mediaHash: p.mediaHash } : {}),
    village: p.village || '',
    ...(p.ward ? { ward: p.ward } : {}),
    ...(p.union ? { union: p.union } : {}),
    ...(p.upazila ? { upazila: p.upazila } : {}),
    ...(p.postcode ? { postcode: p.postcode } : {}),
    createdAtMs: Number(p.createdAtMs || 0) || 0,
    updatedAtMs: Number(p.updatedAtMs || 0) || 0
  };
  if (Object.keys(lightPayload).length) out.payload = lightPayload;
  if (p.lat !== null && p.lng !== null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))) {
    out.lat = Number(p.lat);
    out.lng = Number(p.lng);
    if (p.plusCode) out.plusCode = p.plusCode;
    if (doc.accuracy !== undefined && doc.accuracy !== null) out.accuracy = Number(doc.accuracy);
    if (doc.geo_recorded_at) out.geo_recorded_at = String(doc.geo_recorded_at);
  }
  if (ocrStats) out.ocrStats = ocrStats;
  if (memberDocs.length) out.memberDocs = memberDocs;
  return out;
}

function stripLargePayloadFields(obj, depth = 0) {
  if (depth > 8 || obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => stripLargePayloadFields(item, depth + 1));
  }
  const out = {};
  const mediaKeys = new Set(['media', 'photoData', 'signatureData', 'houseData', 'nidFrontData', 'nidBackData', 'photo_data', 'signature_data', 'house_data', 'nid_front_data', 'nid_back_data', 'imageBase64']);
  for (const [k, v] of Object.entries(obj)) {
    if (mediaKeys.has(k)) continue;
    if (typeof v === 'string' && v.length > 12000 && (/^data:[^;]+;base64,/i.test(v) || /^[A-Za-z0-9+/=\s]{12000,}$/.test(v))) {
      continue;
    }
    out[k] = stripLargePayloadFields(v, depth + 1);
  }
  return out;
}

function serializeSafePayloadJson(payloadObj) {
  let json = JSON.stringify(payloadObj || {});
  if (utf8ByteLength(json) <= 380000) return { ok: true, json };
  const stripped = stripLargePayloadFields(payloadObj || {});
  json = JSON.stringify(stripped);
  const strippedBytes = utf8ByteLength(json);
  if (strippedBytes <= 430000) return { ok: true, json, stripped: true };
  return { ok: false, size: strippedBytes };
}

function buildSurveyApplicationRecord(app) {
  let payloadJsonStr = typeof app.payload_json_str === 'string' ? app.payload_json_str : '';
  if (!payloadJsonStr) {
    const ser = serializeSafePayloadJson(app.payload || {});
    if (!ser.ok) {
      const err = new Error('আবেদনের পেলোড ডেটা অতিরিক্ত বড় (সর্বোচ্চ সীমা অতিক্রম করেছে)।');
      err.statusCode = 413;
      throw err;
    }
    payloadJsonStr = ser.json;
  }
  let parsedPayload = app.payload && typeof app.payload === 'object' ? stripLargePayloadFields(app.payload) : {};
  if (!Object.keys(parsedPayload).length && payloadJsonStr) {
    try { parsedPayload = JSON.parse(payloadJsonStr); } catch (_) { parsedPayload = {}; }
  }
  const appId = String(app.app_id || '').slice(0, 96);
  const canon = String(app.canonical_doc_number || '').slice(0, 32);
  const dType = String(app.doc_type || 'nid').slice(0, 32);
  const nBn = String(app.applicant_name_bn || '').slice(0, 160);
  const nEn = String(app.applicant_name_en || '').slice(0, 160);
  const mob = String(app.mobile_number || '').slice(0, 24);
  const qSt = String(app.queue_status || 'queued').slice(0, 24);
  const cName = String(app.collector_name || 'ফিল্ড সহকারী').slice(0, 64);
  const cId = String(app.collector_id || '').slice(0, 64);
  const rCode = normalizeWorkerRoomCode(app.room_code || 'FC-101');
  const clBy = String(app.claimed_by || '').slice(0, 64);
  const clAt = Math.max(0, Math.round(Number(app.claimed_at_ms) || 0));
  const subAt = Math.max(0, Math.round(Number(app.submitted_at_ms) || 0));
  const gFid = String(app.gov_family_id || '').slice(0, 64);
  const fNote = clampUtf8String(String(app.fix_note || '').slice(0, 400), 1400);
  const rPct = Math.max(0, Math.min(100, Math.round(Number(app.readiness_pct) || 0)));
  const mCnt = Math.max(0, Math.round(Number(app.member_count) || 0));
  const hPh = Boolean(app.has_photos);
  const pFlg = String(app.photo_flags || '').slice(0, 80);
  const mHash = String(app.media_hash || app.mediaHash || '').slice(0, 32);
  const village = String(app.village || '').slice(0, 120);
  const plusCode = String(app.plus_code || '').slice(0, 32);
  const createdAtMs = Math.max(0, Math.round(Number(app.created_at_ms) || Date.now()));
  const updatedAtMs = Math.max(0, Math.round(Number(app.updated_at_ms) || Date.now()));
  const hasGps = app.lat !== null && app.lat !== undefined && app.lat !== '' && app.lng !== null && app.lng !== undefined && app.lng !== '' && Number.isFinite(Number(app.lat)) && Number.isFinite(Number(app.lng)) && !(Number(app.lat) === 0 && Number(app.lng) === 0);
  return {
    appId, app_id: appId,
    canonicalDocNumber: canon, canonical_doc_number: canon,
    docType: dType, doc_type: dType,
    applicantNameBn: nBn, name_bn: nBn,
    applicantNameEn: nEn, name_en: nEn,
    dob: String(app.dob || '').slice(0, 24),
    mobileNumber: mob, mobile_number: mob,
    queueStatus: qSt, queue_status: qSt,
    collectorName: cName, collector_name: cName,
    collectorId: cId, collector_id: cId,
    roomCode: rCode, room_code: rCode,
    claimedBy: clBy, claimed_by: clBy,
    claimedAtMs: clAt, submittedAtMs: subAt,
    govFamilyId: gFid, gov_family_id: gFid,
    fixNote: fNote, fix_note: fNote,
    readinessPct: rPct, readiness_pct: rPct,
    memberCount: mCnt, member_count: mCnt,
    hasPhotos: hPh, has_photos: hPh,
    photoFlags: pFlg, photo_flags: pFlg,
    ...(mHash ? { mediaHash: mHash, media_hash: mHash } : {}),
    village,
    lat: hasGps ? Number(app.lat) : null,
    lng: hasGps ? Number(app.lng) : null,
    ...(Number.isFinite(Number(app.accuracy)) && Number(app.accuracy) > 0 ? { accuracy: Math.round(Number(app.accuracy)) } : {}),
    ...(app.geo_recorded_at ? { geo_recorded_at: String(app.geo_recorded_at).slice(0, 40) } : {}),
    plusCode,
    createdAtMs, updatedAtMs,
    payload: parsedPayload
  };
}

function normalizeSupervisorDigits(v = '') {
  return String(v || '').replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
}

function isSupervisorAffirmative(v = '') {
  const s = String(v || '').trim().toLowerCase();
  return s === 'হ্যাঁ' || s === 'হ্যা' || s === 'yes' || s === 'true' || s === '1';
}

const SUPERVISOR_STEP_FIX_KEYS = {
  1: ['step1'],
  2: ['step2'],
  3: [],
  4: ['step4'],
  5: ['step5'],
  6: ['step6'],
  7: ['step7_nominee'],
  8: ['step8_eligibility'],
  9: ['step9_members'],
  10: ['step10_money'],
  11: ['step11']
};

const SUPERVISOR_STEP_LABELS_BN = {
  1: 'প্রাথমিক যাচাইকরণ (NID/জন্ম তারিখ/লিঙ্গ)',
  2: 'ব্যক্তিগত তথ্য ও মোবাইল',
  3: 'ছবি, স্বাক্ষর ও বাড়ির ছবি',
  4: 'যোগাযোগ ও স্থায়ী ঠিকানা',
  5: 'ফ্যামিলি কার্ড বিস্তারিত ও সদস্য সংখ্যা',
  6: 'ব্যাংক / এমএফএস তথ্য',
  7: 'নমিনীর তথ্য',
  8: 'যোগ্যতা ও বাড়ির তথ্য',
  9: 'পরিবারের সদস্য তালিকা',
  10: 'অর্থ ব্যবহারের পরিকল্পনা (২,৫০০ টাকা)',
  11: 'এন্ট্রি ব্যবহারকারী ও সম্মতি'
};

function parseSupervisorTargetStep(context = {}) {
  const raw = context?.step ?? context?.activeStep ?? context?.page ?? null;
  if (raw === null || raw === undefined || raw === '' || raw === 'all') return null;
  const num = Number(raw);
  return (Number.isInteger(num) && num >= 1 && num <= 11) ? num : null;
}

function scopeSupervisorAutoFixes(autoFixes = {}, targetStep = null) {
  if (!autoFixes || typeof autoFixes !== 'object') return {};
  if (!targetStep) return { ...autoFixes };
  const allowedKeys = SUPERVISOR_STEP_FIX_KEYS[targetStep] || [];
  const out = {};
  for (const key of allowedKeys) {
    if (autoFixes[key] !== undefined) out[key] = autoFixes[key];
  }
  return out;
}

function scopeDeterministicSupervisorAudit(detResult, targetStep = null) {
  if (!targetStep || !detResult) return detResult;
  const stripPts = ({ _pts, ...rest }) => rest;
  const blockers = (detResult.blockers || []).filter((b) => Number(b.step) === targetStep);
  const warnings = (detResult.warnings || []).filter((w) => Number(w.step) === targetStep);
  const autoFixes = scopeSupervisorAutoFixes(detResult.auto_fixes || {}, targetStep);
  const penalty = blockers.reduce((acc, b) => acc + (Number(b._pts) || 15), 0)
    + warnings.reduce((acc, w) => acc + (Number(w._pts) || 5), 0);
  const clampedScore = Math.max(0, Math.min(100, 100 - penalty));
  const risk_level = blockers.length > 0
    ? 'critical'
    : (clampedScore < 60 ? 'high' : (clampedScore < 85 ? 'medium' : 'low'));
  return {
    approval_score: clampedScore,
    risk_level,
    blockers: blockers.map(stripPts),
    warnings: warnings.map(stripPts),
    auto_fixes: autoFixes
  };
}

function computeExactSupervisorAge(dobStr = '', fallbackAge = '') {
  const raw = normalizeSupervisorDigits(dobStr || '').trim();
  if (raw) {
    let y = 0, m = 0, d = 0;
    const iso = raw.match(/\b(19\d\d|20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/);
    const dmy = !iso ? raw.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](19\d\d|20\d\d)\b/) : null;
    if (iso) { y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]); }
    else if (dmy) { d = Number(dmy[1]); m = Number(dmy[2]); y = Number(dmy[3]); }
    else {
      const yrOnly = raw.match(/\b(19\d\d|20\d\d)\b/);
      if (yrOnly) return new Date().getFullYear() - Number(yrOnly[1]);
    }
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const now = new Date();
      let age = now.getFullYear() - y;
      const curM = now.getMonth() + 1;
      const curD = now.getDate();
      if (curM < m || (curM === m && curD < d)) age--;
      return age;
    }
  }
  const fb = normalizeSupervisorDigits(String(fallbackAge ?? '')).replace(/[^0-9]/g, '');
  return fb ? Number(fb) : null;
}

function runDeterministicSupervisorAudit(payload = {}, context = {}) {
  const targetStep = parseSupervisorTargetStep(context);
  const p = (payload && typeof payload === 'object') ? payload : {};
  const s1 = p.step1 || {};
  const s2 = p.step2 || {};
  const s4 = p.step4 || {};
  const s5 = p.step5 || {};
  const s6 = p.step6 || {};
  const s7 = p.step7_nominee || {};
  const s8 = p.step8_eligibility || {};
  const s9 = Array.isArray(p.step9_members) ? p.step9_members : [];
  const s10 = p.step10_money || {};
  const s11 = p.step11 || p.step11_notes || {};
  const selfMem = (p.selfMember && typeof p.selfMember === 'object') ? p.selfMember : {};

  const blockers = [];
  const warnings = [];
  const autoFixes = {};
  let score = 100;

  // 1. Identity & Contact (grounded in real applications: 10/13/17 NID, 17 BRC matching birth year, 01[3-9] mobile)
  const docNum = normalizeSupervisorDigits(s1.docNumber || s1.docNum || '').replace(/[^0-9]/g, '');
  const docType = String(s1.docType || 'nid').toLowerCase();
  const validDoc = docType === 'birth_certificate'
    ? /^\d{17}$/.test(docNum)
    : /^(?:\d{10}|\d{13}|\d{17})$/.test(docNum);
  if (!validDoc) {
    blockers.push({ step: 1, field: 'docNumber', _pts: 25, reason_bn: 'NID (১০/১৩/১৭ ডিজিট) বা জন্ম নিবন্ধন (১৭ ডিজিট) সঠিক নয়।', fix_hint_bn: 'মূল কার্ড দেখে নম্বর যাচাই করুন।' });
    score -= 25;
  }
  const appAge = computeExactSupervisorAge(s1.dob, '');
  const appDobYear = s1.dob ? (normalizeSupervisorDigits(s1.dob).match(/\b(19\d\d|20\d\d)\b/)?.[1] || '') : '';
  if (!String(s1.dob || '').trim()) {
    blockers.push({ step: 1, field: 'dob', _pts: 20, reason_bn: 'আবেদনকারীর জন্ম তারিখ খালি রয়েছে।', fix_hint_bn: 'NID/জন্ম সনদ দেখে জন্ম তারিখ দিন।' });
    score -= 20;
  } else if (appAge !== null && appAge < 18) {
    blockers.push({ step: 1, field: 'dob', _pts: 25, reason_bn: `আবেদনকারীর বয়স ১৮ বছরের কম (${appAge} বছর) — অপ্রাপ্তবয়স্ক প্রধান আবেদনকারী হতে পারেন না।`, fix_hint_bn: '১৮+ প্রাপ্তবয়স্ক নারীকে আবেদনকারী করুন।' });
    score -= 25;
  } else if (appAge !== null && appAge > 110) {
    warnings.push({ step: 1, field: 'dob', _pts: 6, reason_bn: `আবেদনকারীর বয়স ${appAge} বছর — জন্ম সাল যাচাই করুন।` });
    score -= 6;
  }
  if (docType === 'birth_certificate' && docNum.length === 17 && appDobYear && docNum.slice(0, 4) !== appDobYear) {
    const appDobYrNum = Number(appDobYear);
    if (Number.isFinite(appDobYrNum) && appDobYrNum < 2012) {
      warnings.push({ step: 1, field: 'docNumber', _pts: 4, reason_bn: `জন্ম নিবন্ধন নম্বরের প্রথম ৪ ডিজিট (${docNum.slice(0, 4)}) জন্ম সাল (${appDobYear})-এর সাথে মিলছে না (২০১২ পূর্ববর্তী লিগ্যাসি সনদ হলে স্বাভাবিক)।` });
      score -= 4;
    } else {
      blockers.push({ step: 1, field: 'docNumber', _pts: 18, reason_bn: `জন্ম নিবন্ধন নম্বরের প্রথম ৪ ডিজিট (${docNum.slice(0, 4)}) জন্ম সাল (${appDobYear})-এর সাথে মিলছে না।`, fix_hint_bn: 'জন্ম নিবন্ধন নম্বর ও জন্ম তারিখ যাচাই করুন।' });
      score -= 18;
    }
  }
  const mobile = normalizeSupervisorDigits(s2.mobile || '').replace(/[^0-9]/g, '');
  if (!/^01[3-9]\d{8}$/.test(mobile)) {
    blockers.push({ step: 2, field: 'mobile', _pts: 15, reason_bn: 'মোবাইল নম্বর অবশ্যই ১১ ডিজিটের বৈধ বাংলাদেশি নম্বর (013-019) হতে হবে।', fix_hint_bn: 'সঠিক মোবাইল নম্বর দিন।' });
    score -= 15;
  }
  if (!String(s2.nameBn || '').trim()) {
    blockers.push({ step: 2, field: 'nameBn', _pts: 15, reason_bn: 'আবেদনকারীর বাংলা নাম খালি রয়েছে।', fix_hint_bn: 'NID অনুযায়ী বাংলা নাম পূরণ করুন।' });
    score -= 15;
  }
  if (!String(s4.village || '').trim()) {
    blockers.push({ step: 4, field: 'village', _pts: 10, reason_bn: 'গ্রাম/বাড়ি/রোড ঠিকানা খালি রয়েছে।', fix_hint_bn: 'সংগ্রহ ও স্থায়ী ঠিকানা পূরণ করুন।' });
    score -= 10;
  }
  if (s4.permSame === false && !String(s4.permVillage || '').trim()) {
    warnings.push({ step: 4, field: 'permVillage', _pts: 6, reason_bn: 'স্থায়ী ঠিকানা আলাদা নির্বাচন করা আছে কিন্তু স্থায়ী গ্রাম/বাড়ি খালি রয়েছে।' });
    score -= 6;
  }

  // 2. Member Count & Gender Parity
  const expectedTotal = 1 + s9.length;
  const declaredTotal = Number(s5.totalMembers || 0);
  const male = Number(s5.maleCount || 0);
  const female = Number(s5.femaleCount || 0);
  const trans = Number(s5.transCount || 0);
  const normalizedAbroadTrans = (s5.abroadTrans !== undefined && s5.abroadTrans !== null && String(s5.abroadTrans).trim() !== '' && String(s5.abroadTrans).trim() !== 'না')
    ? s5.abroadTrans
    : '0';
  if (declaredTotal !== expectedTotal || (male + female + trans) !== expectedTotal) {
    const fixedMale = [s1, ...s9].filter((m) => String(m?.gender || '').includes('পুরুষ')).length;
    const fixedTrans = [s1, ...s9].filter((m) => /হিজ|তৃত[ীি]য়|তৃতীয়|অন্যান্য/.test(String(m?.gender || ''))).length;
    const fixedFemale = Math.max(0, expectedTotal - fixedMale - fixedTrans);
    autoFixes.step5 = {
      ...(s5 || {}),
      totalMembers: expectedTotal,
      maleCount: fixedMale,
      femaleCount: fixedFemale,
      transCount: fixedTrans,
      abroadTrans: normalizedAbroadTrans
    };
    blockers.push({
      step: 5,
      field: 'totalMembers',
      _pts: 15,
      reason_bn: `খানার মোট সদস্য (${declaredTotal}) ও তালিকাভুক্ত সদস্য (${expectedTotal}) অথবা লিঙ্গভিত্তিক যোগফল মিলছে না।`,
      fix_hint_bn: `মোট ${expectedTotal} জন (পুরুষ ${fixedMale}, নারী ${fixedFemale}) সেট করুন।`
    });
    score -= 15;
  } else if (s5.abroadTrans === undefined || s5.abroadTrans === null || String(s5.abroadTrans).trim() === '' || String(s5.abroadTrans).trim() === 'না') {
    autoFixes.step5 = { ...(s5 || {}), abroadTrans: '0' };
  }

  // 3. Money Usage Exact 2500 BDT (reject negative buckets too)
  const moneyKeys = ['food', 'health', 'education', 'income', 'housing', 'clothing', 'debt', 'savings', 'other'];
  const hasNegMoney = moneyKeys.some((k) => Number(s10[k] || 0) < 0);
  const moneySum = moneyKeys.reduce((acc, k) => acc + (Number(s10[k] || 0) || 0), 0);
  if (moneySum !== 2500 || hasNegMoney) {
    const hasChild = s9.some((m) => /সন্তান|ছেলে|মেয়ে|পুত্র|কন্যা|নাতি|নাতিন/.test(String(m?.relation || '')) || m?.isStudent === 'হ্যাঁ' || m?.isStudent === 'হ্যা');
    autoFixes.step10_money = {
      food: hasChild ? 1000 : 1200,
      health: 500,
      education: hasChild ? 500 : 0,
      income: hasChild ? 500 : 800,
      housing: 0,
      clothing: 0,
      debt: 0,
      savings: 0,
      other: 0
    };
    blockers.push({
      step: 10,
      field: 'step10_money',
      _pts: 15,
      reason_bn: hasNegMoney ? 'অর্থ ব্যবহারের কোনো খাতে ঋণাত্মক মান থাকতে পারে না — মোট ঠিক ৳২,৫০০ হতে হবে।' : `অর্থ ব্যবহারের যোগফল ৳${moneySum} — অবশ্যই ঠিক ৳২,৫০০ হতে হবে।`,
      fix_hint_bn: 'অটো-ফিক্স দিয়ে ৳২,৫০০ ব্যালেন্স করুন।'
    });
    score -= 15;
  }

  // 4. Duplicate IDs, Exact Calendar Age & Applicant Female Gender Check
  const seenDocs = new Set();
  for (const [idx, mem] of [s1, ...s9].entries()) {
    const num = normalizeSupervisorDigits(mem?.docNumber || mem?.docNum || '').replace(/[^0-9]/g, '');
    if (!num) continue;
    if (seenDocs.has(num)) {
      blockers.push({ step: idx === 0 ? 1 : 9, field: 'docNumber', _pts: 20, reason_bn: `একই NID/BRC (${num}) একাধিক সদস্যের জন্য ব্যবহৃত হয়েছে।`, fix_hint_bn: 'প্রকৃত সদস্যের আলাদা সনদ নম্বর দিন।' });
      score -= 20;
    }
    seenDocs.add(num);
  }
  if (s1.gender && !String(s1.gender).includes('নারী')) {
    autoFixes.step1 = { ...(s1 || {}), gender: 'নারী' };
    blockers.push({ step: 1, field: 'gender', _pts: 25, reason_bn: 'প্রধান আবেদনকারী অবশ্যই "নারী" হতে হবে — পুরুষ হলে সুপারভাইজার/পোর্টাল আবেদন রিজেক্ট করবে।', fix_hint_bn: 'আবেদনকারীর লিঙ্গ নারী করুন।' });
    score -= 25;
  }
  const appMaritalStr = String(s2.maritalStatus || '').trim();
  const appHasNoSpouse = /বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(appMaritalStr);
  if (appMaritalStr.includes('বিবাহিত') && !appMaritalStr.includes('অবিবাহিত') && !String(s2.spouseBn || '').trim()) {
    warnings.push({ step: 2, field: 'spouseBn', _pts: 5, reason_bn: 'বৈবাহিক অবস্থা "বিবাহিত" কিন্তু স্বামীর নাম খালি রয়েছে।' });
    score -= 5;
  }

  // 5. Household Data Consistency Rules (Kinship Typo/Gender Lock, Married Guard, Infant Cascade, Religion Lock, Daughter-in-law, Child Marriage Confirm, Private!=Govt, Infant!=Student)
  const householdReligion = String(s2.religion || '').trim();
  const REL_TYPO_MAP_SRV = { 'নাতনি': 'নাতিন', 'নাতনী': 'নাতিন', 'নাতী': 'নাতি', 'ছেলে': 'পুত্র', 'মেয়ে': 'কন্যা', 'মেয়ে': 'কন্যা', 'শাশুড়ি': 'শ্বাশুড়ি', 'শাশুড়ি': 'শ্বাশুড়ি', 'শ্বাশুড়ি': 'শ্বাশুড়ি', 'শশুর': 'শ্বশুর', 'ভাশুর': 'দেবর', 'ভাসুর': 'দেবর', 'পুত্রবধূ': 'ছেলের বউ', 'বউমা': 'ছেলের বউ' };
  const MALE_RELS_SRV = new Set(['স্বামী', 'পুত্র', 'পিতা', 'শ্বশুর', 'দেবর', 'জামাতা', 'নাতি', 'দাদা', 'ভাই']);
  const FEMALE_RELS_SRV = new Set(['কন্যা', 'মাতা', 'শ্বাশুড়ি', 'ননদ', 'ছেলের বউ', 'নাতিন', 'দাদী', 'বোন']);
  const MARRIED_RELS_SRV = new Set(['স্বামী', 'পিতা', 'মাতা', 'শ্বশুর', 'শ্বাশুড়ি', 'ছেলের বউ', 'জামাতা', 'দাদা', 'দাদী']);
  const memberFixes = [];
  let hasMemberFix = false;
  let husbandEduSrv = '';
  const currentYear = new Date().getFullYear();

  for (let idx = 0; idx < s9.length; idx++) {
    const m = s9[idx] || {};
    const mFix = { ...m };
    let fixedThis = false;
    const rawRel = String(m.relation || m.relationship || '').trim();
    const rel = REL_TYPO_MAP_SRV[rawRel] || rawRel;
    if (REL_TYPO_MAP_SRV[rawRel] && rawRel !== rel) {
      mFix.relation = rel;
      fixedThis = true;
      warnings.push({ step: 9, field: `member_${idx}_relation`, _pts: 3, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর সম্পর্ক "${rawRel}" → "${rel}" করা উচিত।` });
      score -= 3;
    }
    const mGenSrv = String(m.gender || '').trim();
    if (MALE_RELS_SRV.has(rel) && mGenSrv && mGenSrv !== 'পুরুষ') {
      mFix.gender = 'পুরুষ';
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_gender`, _pts: 12, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর সম্পর্ক "${rel}" কিন্তু লিঙ্গ "${mGenSrv}" (সঠিক: পুরুষ)।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে "পুরুষ" সেট করুন।' });
      score -= 12;
    } else if (FEMALE_RELS_SRV.has(rel) && mGenSrv && mGenSrv !== 'নারী') {
      mFix.gender = 'নারী';
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_gender`, _pts: 12, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর সম্পর্ক "${rel}" কিন্তু লিঙ্গ "${mGenSrv}" (সঠিক: নারী)।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে "নারী" সেট করুন।' });
      score -= 12;
    }
    const marital = String(m.maritalStatus || '').trim();
    const mRel = String(m.religion || '').trim();
    const occ = String(m.occupation || '').trim();
    const edu = String(m.education || '').trim();
    const lit = String(m.literacy || '').trim();
    const stuYes = m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা';
    const mAge = computeExactSupervisorAge(m.dob, m.age);
    if (rel === 'স্বামী' && edu) husbandEduSrv = edu;

    // 5.0 Dependent member doc format & BRC birth-year check + age gap checks
    const mDocNum = normalizeSupervisorDigits(m.docNumber || m.docNum || '').replace(/[^0-9]/g, '');
    const mDocType = String(m.docType || 'nid').toLowerCase();
    if (mDocNum) {
      const mValidDoc = mDocType === 'birth_certificate' ? /^\d{17}$/.test(mDocNum) : /^(?:\d{10}|\d{13}|\d{17})$/.test(mDocNum);
      if (!mValidDoc) {
        blockers.push({ step: 9, field: `member_${idx}_doc`, _pts: 14, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর সনদ নম্বর (${mDocNum}) বৈধ ১০/১৩/১৭ ডিজিট নয়।`, fix_hint_bn: 'সঠিক NID/BRC নম্বর দিন।' });
        score -= 14;
      } else if (mDocType === 'birth_certificate' && m.dob) {
        const mYr = normalizeSupervisorDigits(m.dob).match(/\b(19\d\d|20\d\d)\b/)?.[1] || '';
        if (mYr && mDocNum.slice(0, 4) !== mYr) {
          const mYrNum = Number(mYr);
          if (Number.isFinite(mYrNum) && mYrNum < 2012) {
            warnings.push({ step: 9, field: `member_${idx}_brc_year`, _pts: 4, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর BRC প্রথম ৪ ডিজিট (${mDocNum.slice(0, 4)}) জন্ম সাল (${mYr})-এর সাথে মিলছে না (২০১২ পূর্ববর্তী লিগ্যাসি সনদ হলে স্বাভাবিক)।` });
            score -= 4;
          } else {
            blockers.push({ step: 9, field: `member_${idx}_brc_year`, _pts: 14, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর BRC প্রথম ৪ ডিজিট (${mDocNum.slice(0, 4)}) জন্ম সাল (${mYr})-এর সাথে মিলছে না।`, fix_hint_bn: 'BRC নম্বর ও জন্ম তারিখ মিলিয়ে নিন।' });
            score -= 14;
          }
        }
      }
    }
    if (appAge !== null && mAge !== null) {
      if ((rel === 'পুত্র' || rel === 'কন্যা') && (appAge - mAge) < 13) {
        blockers.push({ step: 9, field: `member_${idx}_age_gap`, _pts: 15, reason_bn: `আবেদনকারী (${appAge} বছর) ও সন্তান "${m.nameBn || (idx + 2)}" (${mAge} বছর)-এর বয়সের ব্যবধান ১৩ বছরের কম।`, fix_hint_bn: 'জন্ম তারিখ বা সম্পর্ক যাচাই করুন।' });
        score -= 15;
      } else if ((rel === 'পিতা' || rel === 'মাতা') && (mAge - appAge) < 13) {
        blockers.push({ step: 9, field: `member_${idx}_age_gap`, _pts: 15, reason_bn: `"${rel}" "${m.nameBn || (idx + 2)}" (${mAge} বছর) আবেদনকারীর (${appAge} বছর) চেয়ে কমপক্ষে ১৩ বছর বড় হওয়া উচিত।`, fix_hint_bn: 'জন্ম তারিখ বা সম্পর্ক যাচাই করুন।' });
        score -= 15;
      } else if ((rel === 'দাদা' || rel === 'দাদী') && (mAge - appAge) < 26) {
        warnings.push({ step: 9, field: `member_${idx}_age_gap`, _pts: 5, reason_bn: `"${rel}" "${m.nameBn || (idx + 2)}" (${mAge} বছর) ও আবেদনকারীর (${appAge} বছর) বয়সের ব্যবধান ২৬ বছরের কম।` });
        score -= 5;
      }
    }
    if (isSupervisorAffirmative(m.safetyNet) && !String(m.govCardType || '').trim()) {
      warnings.push({ step: 9, field: `member_${idx}_govCard`, _pts: 4, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}" সামাজিক নিরাপত্তা ভাতা "হ্যাঁ" কিন্তু সরকারি কার্ডের ধরন নির্বাচন করা হয়নি।` });
      score -= 4;
    }

    // 5a. Religion Lock (Hindu family -> all Hindu, Muslim family -> all Muslim)
    if (householdReligion && mRel && mRel !== householdReligion) {
      mFix.religion = householdReligion;
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_religion`, _pts: 15, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর ধর্ম (${mRel}) পরিবারের ধর্ম (${householdReligion})-এর সাথে মিলছে না।`, fix_hint_bn: `অটো-ফিক্স দিয়ে "${householdReligion}" লক করুন।` });
      score -= 15;
    } else if (householdReligion && !mRel) {
      mFix.religion = householdReligion;
      fixedThis = true;
    }

    // 5b. Daughter-in-law & married-by-definition relations cannot be unmarried
    if (rel === 'ছেলের বউ' && marital === 'অবিবাহিত') {
      mFix.maritalStatus = 'বিবাহিত';
      mFix.gender = 'নারী';
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_marital`, _pts: 15, reason_bn: `ছেলের বউ "${m.nameBn || (idx + 2)}" কখনো "অবিবাহিত" হতে পারেন না।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে "বিবাহিত" সেট করুন।' });
      score -= 15;
    } else if (MARRIED_RELS_SRV.has(rel) && marital === 'অবিবাহিত') {
      mFix.maritalStatus = 'বিবাহিত';
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_marital`, _pts: 12, reason_bn: `"${rel}" ("${m.nameBn || (idx + 2)}") কখনো "অবিবাহিত" হতে পারেন না।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে "বিবাহিত" সেট করুন।' });
      score -= 12;
    }

    // 5c. Child marriage (<18 & বিবাহিত): DO NOT auto-reject — require confirmation
    if (mAge !== null && mAge < 18 && marital.includes('বিবাহিত') && !marital.includes('অবিবাহিত')) {
      warnings.push({ step: 9, field: `member_${idx}_child_marriage`, _pts: 4, confirm_required: true, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর বয়স ${mAge} বছর (<১৮) এবং বৈবাহিক অবস্থা "বিবাহিত" — বাল্যবিবাহ সত্যি হলে যাচাই করে কনফার্ম করুন, নতুবা "অবিবাহিত" করুন।` });
      score -= 4;
    }

    // 5d. Private job / probashi / non-govt occupation must NEVER set govtJob = হ্যাঁ
    if (isSupervisorAffirmative(m.govtJob) && /বেসরকারি|দিনমজুর|শ্রম|ব্যবসা|গৃহিণী|ছাত্র|কৃষি|প্রযোজ্য|প্রবাসী|প্রবাসি|রিকশা|কর্মহীন/.test(occ)) {
      mFix.govtJob = 'না';
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_govtJob`, _pts: 15, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর পেশা "${occ}" (সরকারি চাকরি নয়), কিন্তু সরকারি চাকরিজীবী "হ্যাঁ" দেওয়া আছে।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে "না" করুন।' });
      score -= 15;
    }

    // 5e. Infant (0-4) or >34 or non-student illiterate must NOT be "বর্তমান শিক্ষার্থী = হ্যাঁ"
    const isIllit = /নিরক্ষর|শিক্ষা\s*প্রতিষ্ঠানে\s*যায়নি|শিক্ষা\s*প্রতিষ্ঠানে\s*যায়নি/.test(edu);
    if (stuYes && ((mAge !== null && (mAge <= 4 || mAge > 34)) || isIllit)) {
      mFix.isStudent = 'না';
      fixedThis = true;
      blockers.push({ step: 9, field: `member_${idx}_isStudent`, _pts: 12, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}" পড়াশোনা করেন না বা বয়সসীমার (৩–৩৪) বাইরে, তবুও "বর্তমান শিক্ষার্থী = হ্যাঁ" দেওয়া।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে "না" করুন।' });
      score -= 12;
    }

    // 5f. Literacy vs Education consistency
    if ((isIllit && lit.includes('পড়তে ও লিখতে')) || (isIllit && lit.includes('পড়তে ও লিখতে'))) {
      mFix.literacy = 'কোনোটিই পারেন না';
      fixedThis = true;
      warnings.push({ step: 9, field: `member_${idx}_literacy`, _pts: 5, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}" নিরক্ষর কিন্তু "পড়তে ও লিখতে পারেন" দেওয়া।` });
      score -= 5;
    }

    memberFixes.push(mFix);
    if (fixedThis) hasMemberFix = true;
  }
  if (hasMemberFix) {
    autoFixes.step9_members = memberFixes;
  }

  // 5f-bis. Self-member (Applicant as Member 1) consistency checks
  if (selfMem && Object.keys(selfMem).length) {
    const selfOcc = String(selfMem.occupation || '').trim();
    const selfEdu = String(selfMem.education || '').trim();
    const selfLit = String(selfMem.literacy || '').trim();
    if (isSupervisorAffirmative(selfMem.govtJob) && /বেসরকারি|দিনমজুর|শ্রম|ব্যবসা|গৃহিণী|ছাত্র|কৃষি|প্রযোজ্য|প্রবাসী|প্রবাসি|রিকশা|কর্মহীন/.test(selfOcc)) {
      blockers.push({ step: 9, field: 'self_govtJob', _pts: 12, reason_bn: `মূল আবেদনকারীর পেশা "${selfOcc}" (সরকারি চাকরি নয়), কিন্তু সরকারি চাকরিজীবী "হ্যাঁ" দেওয়া আছে।`, fix_hint_bn: 'সদস্য ১-এ সরকারি চাকরিজীবী "না" করুন।' });
      score -= 12;
    }
    if (isSupervisorAffirmative(selfMem.isStudent) && appAge !== null && appAge > 34) {
      warnings.push({ step: 9, field: 'self_isStudent', _pts: 5, reason_bn: `মূল আবেদনকারীর বয়স ${appAge} বছর (>৩৪), কিন্তু "বর্তমান শিক্ষার্থী = হ্যাঁ" দেওয়া।` });
      score -= 5;
    }
    const selfIllit = /নিরক্ষর|শিক্ষা\s*প্রতিষ্ঠানে\s*যায়নি|শিক্ষা\s*প্রতিষ্ঠানে\s*যায়নি/.test(selfEdu);
    if (selfIllit && (selfLit.includes('পড়তে ও লিখতে') || selfLit.includes('পড়তে ও লিখতে'))) {
      warnings.push({ step: 9, field: 'self_literacy', _pts: 4, reason_bn: 'মূল আবেদনকারী নিরক্ষর কিন্তু সাক্ষরতা "পড়তে ও লিখতে পারেন" দেওয়া।' });
      score -= 4;
    }
  }

  // 5g. Step 5 abroad subset & Step 8 physical/logical & cross-step consistency (supports camelCase + snake_case)
  const pickS8 = (...keys) => {
    for (const k of keys) {
      if (s8 && s8[k] !== undefined && s8[k] !== null && String(s8[k]).trim() !== '') return s8[k];
    }
    return '';
  };
  if (Number(s5.abroadMale || 0) > Number(s5.maleCount || 0) || Number(s5.abroadFemale || 0) > Number(s5.femaleCount || 0) || Number(s5.abroadTrans || 0) > Number(s5.transCount || 0)) {
    blockers.push({ step: 5, field: 'abroad', _pts: 12, reason_bn: 'বিদেশে থাকা সদস্য সংখ্যা মোট সদস্যের চেয়ে বেশি হতে পারে না।', fix_hint_bn: 'বিদেশে থাকা সদস্য সংখ্যা ঠিক করুন।' });
    score -= 12;
  }
  const childUnder18Count = s9.reduce((acc, m) => {
    const ageVal = computeExactSupervisorAge(m?.dob, m?.age);
    return acc + (ageVal !== null && ageVal < 18 ? 1 : 0);
  }, 0);
  const s8ChildRaw = pickS8('childrenCount', 'children_count');
  const s8ChildDigits = normalizeSupervisorDigits(s8ChildRaw).replace(/[^0-9]/g, '');
  if (s8ChildDigits && Number(s8ChildDigits) !== childUnder18Count && !(childUnder18Count >= 5 && String(s8ChildRaw).includes('৫+'))) {
    autoFixes.step8_eligibility = {
      ...(autoFixes.step8_eligibility || {}),
      childrenCount: childUnder18Count >= 5 ? '৫+' : String(childUnder18Count),
      children_count: childUnder18Count >= 5 ? '৫+' : String(childUnder18Count)
    };
    warnings.push({ step: 8, field: 'childrenCount', _pts: 6, reason_bn: `ধাপ ৮: খানার শিশু সংখ্যা (${s8ChildRaw}) ও ধাপ ৯-এর ১৮ বছরের কম সদস্য (${childUnder18Count} জন) মিলছে না।` });
    score -= 6;
  }
  // Cross-step: Step 2 Marital (no spouse) -> Step 8 spouseEducation & Step 6 ownership
  if (appHasNoSpouse) {
    const curSpEduNo = String(pickS8('spouseEducation', 'spouse_education')).trim();
    if (curSpEduNo && !curSpEduNo.includes('স্বামী নেই') && !curSpEduNo.includes('প্রযোজ্য নয়')) {
      autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), spouseEducation: 'স্বামী নেই/ প্রযোজ্য নয়', spouse_education: 'স্বামী নেই/ প্রযোজ্য নয়' };
      warnings.push({ step: 8, field: 'spouseEducation', _pts: 5, reason_bn: `ধাপ ২-এ "${appMaritalStr}" কিন্তু ধাপ ৮-এ স্বামীর শিক্ষা "${curSpEduNo}" দেওয়া — "স্বামী নেই/ প্রযোজ্য নয়" করুন।` });
      score -= 5;
    }
    if (String(s6.ownership || '').trim() === 'স্বামী') {
      autoFixes.step6 = { ...(autoFixes.step6 || {}), ownership: 'নিজ' };
      blockers.push({ step: 6, field: 'ownership', _pts: 12, reason_bn: `ধাপ ২-এ "${appMaritalStr}" কিন্তু ধাপ ৬-এ হিসাবের মালিকানা "স্বামী" দেওয়া — "নিজ" করুন।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে মালিকানা "নিজ" সেট করুন।' });
      score -= 12;
    }
  }
  // Cross-step: Step 4 areaType/subLocation -> Step 8 residenceLocation
  const areaHint = `${s4.areaType || ''} ${s4.subLocation || ''} ${s4.union || ''}`;
  const expectedResLoc = /সিটি\s*কর্পোরেশন|city/i.test(areaHint)
    ? 'সিটি কর্পোরেশন এলাকায়'
    : (/পৌরসভা|municipality/i.test(areaHint) ? 'পৌরসভা এলাকায়' : (/ইউনিয়ন|ইউনিয়ন|union/i.test(areaHint) ? 'ইউনিয়ন/পল্লী এলাকায়' : ''));
  const curResLoc = String(pickS8('residenceLocation', 'residence_location')).trim();
  if (expectedResLoc && curResLoc && curResLoc !== expectedResLoc) {
    autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), residenceLocation: expectedResLoc, residence_location: expectedResLoc };
    warnings.push({ step: 8, field: 'residenceLocation', _pts: 5, reason_bn: `ধাপ ৪ ঠিকানা অনুযায়ী বাসস্থান "${expectedResLoc}" হওয়া উচিত (বর্তমানে "${curResLoc}")।` });
    score -= 5;
  }
  // Cross-step: Any member safetyNet = হ্যাঁ -> Step 8 safetyNet = হ্যাঁ
  const anySafetyMemberSrv = [selfMem, ...s9].some((m) => m && isSupervisorAffirmative(m.safetyNet));
  const curS8Safety = String(pickS8('safetyNet', 'safety_net')).trim();
  if (anySafetyMemberSrv && curS8Safety && !isSupervisorAffirmative(curS8Safety)) {
    autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), safetyNet: 'হ্যাঁ', safety_net: 'হ্যাঁ' };
    warnings.push({ step: 8, field: 'safetyNet', _pts: 5, reason_bn: 'ধাপ ৯-এ সামাজিক নিরাপত্তা ভাতাভোগী সদস্য আছে কিন্তু ধাপ ৮-এ ভাতা "না" দেওয়া — "হ্যাঁ" করুন।' });
    score -= 5;
  }
  const roof = String(pickS8('roofMaterial', 'roof_material'));
  const wall = String(pickS8('wallMaterial', 'wall_material'));
  if (/পাকা|ছাদ/.test(roof) && /মাটি|বাঁশ/.test(wall)) {
    autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), wallMaterial: 'ইট/সিমেন্ট', wall_material: 'ইট/সিমেন্ট' };
    warnings.push({ step: 8, field: 'wallMaterial', _pts: 6, reason_bn: 'ছাদ পাকা/কংক্রিট অথচ ঘরের দেয়াল মাটি/বাঁশ দেওয়া — ঘরের ছবি অনুযায়ী দেয়াল যাচাই করুন।' });
    score -= 6;
  }
  if (husbandEduSrv) {
    const mapMemberEduToStep8BucketSrv = (rawEdu) => {
      const e = String(rawEdu || '').trim();
      if (!e) return '';
      if (/স্বামী\s*নেই|প্রযোজ্য\s*নয়/.test(e)) return 'স্বামী নেই/ প্রযোজ্য নয়';
      if (/নিরক্ষর|প্রাক-প্রাথমিক|প্লে|নার্সারি|কেজি/.test(e)) return 'নিরক্ষর';
      if (/স্নাতক|স্নাতকোত্তর|কামিল|অনার্স|মাস্টার্স|১৩\s*এর\s*উপরে/.test(e)) return 'ক্লাস ১৩ এর উপরে';
      if (/৬ষ্ঠ|৭ম|অষ্টম|জেএসসি|জেডিসি|৯ম|এসএসসি|দাখিল|ও-লেভেল|এইচএসসি|আলিম|এ-লেভেল|৬-১২|৬–১২/.test(e)) return 'ক্লাস ৬-১২ এর মধ্যে';
      if (/১ম|৪র্থ|৫ম|পিইসি|ইবতেদ|১-৫|১–৫/.test(e)) return 'ক্লাস ১-৫ এর মধ্যে';
      return '';
    };
    const mappedHusbandEduSrv = mapMemberEduToStep8BucketSrv(husbandEduSrv);
    const curSpEduSrv = String(pickS8('spouseEducation', 'spouse_education')).trim();
    if (mappedHusbandEduSrv && (!curSpEduSrv || curSpEduSrv !== mappedHusbandEduSrv)) {
      autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), spouseEducation: mappedHusbandEduSrv, spouse_education: mappedHusbandEduSrv };
    }
  }
  const hasProbashiMemberSrv = [selfMem, ...s9].some((m) => m && (m.livingAbroad === 'হ্যাঁ' || m.livingAbroad === 'হ্যা' || /প্রবাসী|প্রবাসি|expat|abroad/i.test(String(m.occupation || ''))));
  const abroadTotalSrv = Number(s5.abroadMale || 0) + Number(s5.abroadFemale || 0) + Number(s5.abroadTrans || 0);
  if ((hasProbashiMemberSrv || abroadTotalSrv > 0) && String(pickS8('foreignRemittance', 'foreign_remittance')).trim() !== 'হ্যাঁ') {
    autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), foreignRemittance: 'হ্যাঁ', foreign_remittance: 'হ্যাঁ' };
  }
  const fuel = String(pickS8('cookingFuel', 'cooking_fuel'));
  const lpgAmt = normalizeSupervisorDigits(pickS8('lpgUsage', 'lpg_usage')).replace(/[^0-9]/g, '');
  if (fuel.includes('এলপিজি') && (!lpgAmt || Number(lpgAmt) === 0)) {
    autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), lpgUsage: '১২ কেজি', lpg_usage: '১২ কেজি' };
    warnings.push({ step: 8, field: 'lpgUsage', _pts: 5, reason_bn: 'রান্নার জ্বালানি এলপিজি গ্যাস কিন্তু গ্যাসের পরিমাণ ০ কেজি দেওয়া — ১২ কেজি প্রস্তাবিত।' });
    score -= 5;
  }
  const elecSrc = String(pickS8('electricitySource', 'electricity_source')).trim();
  const s8Assets = Array.isArray(s8.assets_owned) ? s8.assets_owned : (Array.isArray(s8.assetsOwned) ? s8.assetsOwned : []);
  if (elecSrc.includes('বিদ্যুৎ নেই') && s8Assets.some((a) => /বৈদ্যুতিক\s*পাখা|রেফ্রিজারেটর|টেলিভিশন|কম্পিউটার|হিটার/.test(String(a || '')))) {
    warnings.push({ step: 8, field: 'electricitySource', _pts: 5, reason_bn: 'ধাপ ৮-এ "বিদ্যুৎ নেই" দেওয়া কিন্তু বৈদ্যুতিক পাখা/টিভি/ফ্রিজ নির্বাচিত আছে — যাচাই করুন।' });
    score -= 5;
  }
  const s8RoomsRaw = pickS8('rooms', 'roomsVal', 'rooms_val');
  const s8RoomsDigits = s8RoomsRaw !== '' ? normalizeSupervisorDigits(s8RoomsRaw).replace(/[^0-9]/g, '') : '';
  if (s8RoomsDigits !== '' && Number(s8RoomsDigits) < 1) {
    autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), rooms: '1', rooms_val: '1' };
    warnings.push({ step: 8, field: 'rooms', _pts: 5, reason_bn: 'খানায় মোট রুম/কক্ষ সংখ্যা কমপক্ষে ১ হতে হবে।' });
    score -= 5;
  }

  // 6. Nominee (Step 7) & Bank/MFS (Step 6) & Consent (Step 11)
  if (!context?.isMigrated) {
    if (!String(s7.nameBn || '').trim() && s9.length > 0) {
      warnings.push({ step: 7, field: 'nominee', _pts: 5, reason_bn: 'নমিনীর তথ্য খালি রয়েছে; পরিবারের প্রাপ্তবয়স্ক সদস্যকে নমিনী হিসেবে যোগ করা নিরাপদ।' });
      score -= 5;
    } else if (String(s7.nameBn || '').trim()) {
      const nomDocNum = normalizeSupervisorDigits(s7.docNumber || '').replace(/[^0-9]/g, '');
      const nomType = String(s7.docType || 'nid').toLowerCase();
      if (nomDocNum && docNum && nomDocNum === docNum) {
        blockers.push({ step: 7, field: 'docNumber', _pts: 15, reason_bn: 'আবেদনকারী নিজেই নমিনী হতে পারবেন না।', fix_hint_bn: 'পরিবারের অন্য প্রাপ্তবয়স্ক সদস্যকে নমিনী করুন।' });
        score -= 15;
      } else if (nomDocNum) {
        const nomValid = nomType === 'birth_certificate' ? /^\d{17}$/.test(nomDocNum) : /^(?:\d{10}|\d{13}|\d{17})$/.test(nomDocNum);
        if (!nomValid) {
          blockers.push({ step: 7, field: 'docNumber', _pts: 12, reason_bn: 'নমিনীর NID/BRC নম্বরের ডিজিট সংখ্যা সঠিক নয়।', fix_hint_bn: '১০/১৩/১৭ ডিজিটের সঠিক সনদ দিন।' });
          score -= 12;
        }
      }
      const nomAge = computeExactSupervisorAge(s7.dob, '');
      if (nomAge !== null && nomAge < 18) {
        warnings.push({ step: 7, field: 'dob', _pts: 6, reason_bn: `নমিনীর বয়স ১৮ বছরের কম (${nomAge} বছর) — প্রাপ্তবয়স্ক নমিনী নির্বাচন করা নিরাপদ।` });
        score -= 6;
      }
      if (appHasNoSpouse && String(s7.relation || '').trim() === 'স্বামী') {
        warnings.push({ step: 7, field: 'relation', _pts: 6, reason_bn: `ধাপ ২-এ "${appMaritalStr}" কিন্তু ধাপ ৭ নমিনীর সম্পর্ক "স্বামী" দেওয়া।` });
        score -= 6;
      }
    }
  }
  if (!String(s6.accountType || '').trim()) {
    warnings.push({ step: 6, field: 'accountType', _pts: 5, reason_bn: 'ব্যাংক বা এমএফএস হিসাবের ধরন নির্বাচন করা হয়নি।' });
    score -= 5;
  } else if (/এমএফএস|বিকাশ|নগদ|রকেট|mfs/i.test(String(s6.accountType || ''))) {
    const mfsNum = normalizeSupervisorDigits(s6.accountNumber || '').replace(/[^0-9]/g, '');
    if (!/^01[3-9]\d{8}$/.test(mfsNum)) {
      blockers.push({ step: 6, field: 'accountNumber', _pts: 12, reason_bn: 'এমএফএস (বিকাশ/নগদ/রকেট) নম্বরটি অবশ্যই ১১ ডিজিটের বৈধ মোবাইল নম্বর হতে হবে।', fix_hint_bn: '১১ ডিজিটের MFS নম্বর দিন।' });
      score -= 12;
    }
  } else if (/ব্যাংক|bank/i.test(String(s6.accountType || ''))) {
    if (!String(s6.accountNumber || '').trim() || !String(s6.bankName || '').trim()) {
      warnings.push({ step: 6, field: 'accountNumber', _pts: 8, reason_bn: 'ব্যাংক নাম বা হিসাব নম্বর খালি রয়েছে।' });
      score -= 8;
    }
  }
  if (s11 && s11.consentAgreed === false) {
    autoFixes.step11 = { ...(autoFixes.step11 || {}), consentAgreed: true };
    blockers.push({ step: 11, field: 'consentAgreed', _pts: 15, reason_bn: 'ধাপ ১১: ঘোষণা ও সম্মতি চেকবক্সে টিক দেওয়া হয়নি।', fix_hint_bn: 'সম্মতি চেকবক্সে টিক দিন।' });
    score -= 15;
  }
  if (context?.mediaFlags) {
    const mf = context.mediaFlags;
    const missingMedia = [!mf.photo && 'আবেদনকারীর ছবি', !mf.signature && 'স্বাক্ষর', !mf.house && 'বাড়ির ছবি'].filter(Boolean);
    if (missingMedia.length) {
      warnings.push({ step: 3, field: 'media', _pts: mf.photo ? 4 : 10, reason_bn: `ধাপ ৩-এ ${missingMedia.join(', ')} সংযুক্ত নেই — পোর্টালে সাবমিটের আগে অবশ্যই লাগবে।` });
      score -= (mf.photo ? 4 : 10);
    }
  }

  const clampedScore = Math.max(0, Math.min(100, score));
  const risk_level = blockers.length > 0
    ? 'critical'
    : (clampedScore < 60 ? 'high' : (clampedScore < 85 ? 'medium' : 'low'));

  const stripPts = ({ _pts, ...rest }) => rest;
  const fullAudit = {
    approval_score: clampedScore,
    risk_level,
    blockers,
    warnings,
    auto_fixes: autoFixes
  };
  if (targetStep !== null) {
    return scopeDeterministicSupervisorAudit(fullAudit, targetStep);
  }
  return {
    approval_score: clampedScore,
    risk_level,
    blockers: blockers.map(stripPts),
    warnings: warnings.map(stripPts),
    auto_fixes: autoFixes
  };
}

async function callSupervisorAiModel(payload, detResult, env = {}, targetStep = null, context = {}) {
  const geminiKey = String(context?.geminiApiKey || env.GEMINI_API_KEY || '').trim();
  const deepseekKey = String(context?.deepseekApiKey || env.DEEPSEEK_API_KEY || '').trim();
  if (!geminiKey && !deepseekKey) return null;

  const prefProvider = String(context?.aiProvider || 'economy').toLowerCase();
  const prefGemModel = normalizeModelId(context?.geminiModel || DEFAULT_GEMINI_MODEL);
  const prefDsModel = /deepseek-chat/i.test(String(context?.deepseekModel || '')) ? 'deepseek-chat' : 'deepseek-flash';

  const compact = {
    step1: {
      docType: payload?.step1?.docType,
      docNumber: payload?.step1?.docNumber,
      dob: payload?.step1?.dob,
      exactAge: computeExactSupervisorAge(payload?.step1?.dob, ''),
      gender: payload?.step1?.gender
    },
    step2: {
      nameBn: payload?.step2?.nameBn,
      nameEn: payload?.step2?.nameEn,
      fatherBn: payload?.step2?.fatherBn,
      motherBn: payload?.step2?.motherBn,
      spouseBn: payload?.step2?.spouseBn,
      mobile: payload?.step2?.mobile,
      marital: payload?.step2?.maritalStatus,
      religion: payload?.step2?.religion
    },
    step3_media: context?.mediaFlags || null,
    step4_address: payload?.step4 ? {
      division: payload.step4.division,
      district: payload.step4.district,
      areaType: payload.step4.areaType,
      upazila: payload.step4.upazila,
      subLocation: payload.step4.subLocation,
      union: payload.step4.union,
      ward: payload.step4.ward,
      postcode: payload.step4.postcode,
      village: payload.step4.village,
      permSame: payload.step4.permSame,
      permVillage: payload.step4.permVillage
    } : null,
    step5_counts: payload?.step5,
    step6_bank: payload?.step6 ? {
      type: payload.step6.accountType || payload.step6.accountTypeText,
      ownership: payload.step6.ownership,
      provider: payload.step6.bankName || payload.step6.mfsName,
      branch: payload.step6.branchText,
      accountNumber: payload.step6.accountNumber
    } : null,
    step7_nominee: payload?.step7_nominee ? {
      nameBn: payload.step7_nominee.nameBn,
      relation: payload.step7_nominee.relation,
      docType: payload.step7_nominee.docType,
      docNumber: payload.step7_nominee.docNumber,
      dob: payload.step7_nominee.dob,
      exactAge: computeExactSupervisorAge(payload.step7_nominee.dob, '')
    } : null,
    step8_eligibility: payload?.step8_eligibility,
    selfMember: payload?.selfMember || null,
    step9_memberCount: Array.isArray(payload?.step9_members) ? payload.step9_members.length : 0,
    step9_members: (Array.isArray(payload?.step9_members) ? payload.step9_members : []).slice(0, 12).map((m) => ({
      nameBn: m?.nameBn,
      relation: m?.relation,
      gender: m?.gender,
      marital: m?.maritalStatus,
      religion: m?.religion,
      dob: m?.dob,
      exactAge: computeExactSupervisorAge(m?.dob, m?.age),
      docType: m?.docType,
      docNum: m?.docNum || m?.docNumber,
      education: m?.education,
      literacy: m?.literacy,
      occupation: m?.occupation,
      govtJob: m?.govtJob,
      safetyNet: m?.safetyNet,
      govCardType: m?.govCardType,
      disability: m?.disability,
      healthStatus: m?.healthStatus,
      student: m?.isStudent,
      livingAbroad: m?.livingAbroad,
      income: m?.annualIncome
    })),
    step10_money: payload?.step10_money,
    step11_entry: payload?.step11 || payload?.step11_notes || null,
    deterministic: {
      score: detResult.approval_score,
      blockersCount: detResult.blockers.length,
      warningsCount: detResult.warnings.length,
      alreadyCaughtFields: [...detResult.blockers, ...detResult.warnings].map((x) => `${x.step}:${x.field || ''}`).slice(0, 12)
    }
  };

  const scopeInstruction = targetStep
    ? `STRICT PAGE SCOPE: You are supervising ONLY Step ${targetStep} (${SUPERVISOR_STEP_LABELS_BN[targetStep] || ''}). Inspect and report ONLY issues belonging to Step ${targetStep}. Do NOT mention or flag missing fields or errors from any other step. Every item in extra_warnings MUST have "step": ${targetStep}.`
    : '';
  const migratedInstruction = context?.isMigrated
    ? 'PORTAL MODE: Migrated Application Update (পরিবার কার্ড তথ্য হালনাগাদ). Step 0 (NID Verify), Step 7 (Nominee), and Step 11 Entry User are portal-managed/omitted — do NOT warn about missing nominee or entry user.'
    : '';
  const systemPrompt = [
    'You are an expert Bangladesh DSS Family Card (ফ্যামিলি কার্ড) Full-Form (Steps 1-11) Data Consistency Supervisor AI.',
    'CRITICAL: Do NOT judge poverty or card eligibility (never warn about owning land, motorbike, TV, pension, or govt job). Only catch DATA ERRORS & CROSS-STEP CONTRADICTIONS.',
    'Cross-step dependency graph to verify across Steps 1-11:',
    '1. Step 1: Applicant MUST be নারী (Female), exact calendar age >= 18, valid 10/13/17 NID or 17-digit BRC whose first 4 digits match DOB birth year.',
    '2. Step 2 <-> 6 <-> 8 <-> 9: Bangla vs ALL-CAPS English purity, self != parent name, 11-digit 01[3-9] mobile; widowed/unmarried/divorced cannot have Step 6 ownership=স্বামী, Step 7 relation=স্বামী, Step 8 spouseEducation!=স্বামী নেই, or active স্বামী member; household religion must match across all members.',
    '3. Step 4 <-> 8: Address completeness + 4-digit postcode; Step 4 areaType (Union/Pourashava/City Corp) must match Step 8 residenceLocation.',
    '4. Step 5 <-> 6 <-> 8 <-> 9: totalMembers = 1 + step9_members.length = male+female+trans; abroad counts <= gender counts and >= probashi members -> Step 8 foreignRemittance=হ্যাঁ; Step 5 MFS matches Step 6 MFS provider & 11-digit accountNumber.',
    '5. Step 7: Nominee cannot be applicant (self-nominee), should be age >= 18, valid NID/BRC.',
    '6. Step 8 <-> 9: headAge matches Step 1 age, childrenCount matches under-18 count, spouseEducation matches husband card, headEducation matches selfMember, any safetyNet=হ্যাঁ member -> Step 8 safetyNet=হ্যাঁ; paka roof != mud wall; LPG fuel != 0 kg; no-electricity != electric fan/TV/fridge.',
    '7. Step 9: Kinship gender lock, daughter-in-law/parents/grandparents never unmarried, <18 married = confirm_required (never hard-reject), parent age >= applicant+13, child age <= applicant-13, private/housewife/probashi != govtJob, 0-4/>34/illiterate != student, illiterate != can-read-write, disability=হ্যাঁ -> healthStatus=প্রতিবন্ধী.',
    '8. Step 10 & 11: Money plan sum MUST equal exactly 2500 BDT with no negatives and no education spend if 0 children/students; consent MUST be agreed.',
    'Do NOT duplicate issues already listed in deterministic.alreadyCaughtFields; report ONLY subtle cross-step inconsistencies missed by rules.',
    ...(migratedInstruction ? [migratedInstruction] : []),
    ...(scopeInstruction ? [scopeInstruction] : []),
    'Return ONLY valid JSON: { "approval_score": number(0-100), "risk_level": "low"|"medium"|"high"|"critical", "summary_bn": "concise Bangla summary (max 2 sentences)", "extra_warnings": [{"step": number, "reason_bn": "..."}] }'
  ].join('\n');

  const userMsg = targetStep
    ? `Audit ONLY Step ${targetStep} (${SUPERVISOR_STEP_LABELS_BN[targetStep] || ''}) for this Family Card application:\n${JSON.stringify(compact)}`
    : `Analyze this Family Card application:\n${JSON.stringify(compact)}`;

  const parseAiJson = (rawText) => {
    const cleaned = String(rawText || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]);
  };

  const tryDeepSeek = async () => {
    if (!deepseekKey) return null;
    const dsBase = (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
    const dsModels = prefDsModel === 'deepseek-chat'
      ? ['deepseek-chat', 'deepseek-flash']
      : ['deepseek-flash', 'deepseek-chat'];
    for (const model of dsModels) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      try {
        const res = await fetch(`${dsBase}/chat/completions`, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${deepseekKey}` },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            max_tokens: 450,
            thinking: { type: 'disabled' },
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userMsg }
            ]
          })
        });
        if (res.ok) {
          const data = await res.json();
          const txt = data?.choices?.[0]?.message?.content || data?.choices?.[0]?.message?.reasoning_content || '';
          const parsed = parseAiJson(txt);
          if (parsed && typeof parsed === 'object') {
            return { ...parsed, model_used: model };
          }
        }
      } catch (_) {
      } finally {
        clearTimeout(t);
      }
    }
    return null;
  };

  const tryGemini = async () => {
    if (!geminiKey) return null;
    const isFreeMode = prefProvider === 'gemini_free';
    const gemModels = Array.from(new Set(isFreeMode ? [
      prefGemModel === 'deepseek-flash' ? 'gemini-3.1-flash-lite' : prefGemModel,
      'gemini-3.1-flash-lite',
      'gemini-3.5-flash-lite',
      'gemma-4-26b-a4b-it',
      'gemini-3-flash-preview'
    ] : [
      prefGemModel === 'deepseek-flash' ? DEFAULT_GEMINI_MODEL : prefGemModel,
      'gemini-3.1-flash-lite',
      'gemini-3.5-flash-lite',
      'gemma-4-26b-a4b-it',
      'gemini-3-flash-preview'
    ])).filter(Boolean);
    for (const model of gemModels) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userMsg }] }],
            generationConfig: { maxOutputTokens: 450, responseMimeType: 'application/json' }
          })
        });
        if (res.ok) {
          const data = await res.json();
          const txt = (data?.candidates?.[0]?.content?.parts || []).filter(p => !p?.thought).map(p => p?.text || '').join('') || '';
          const parsed = parseAiJson(txt);
          if (parsed && typeof parsed === 'object') {
            return { ...parsed, model_used: model };
          }
        }
      } catch (_) {
      } finally {
        clearTimeout(t);
      }
    }
    return null;
  };

  const geminiFirst = prefProvider === 'gemini' || prefProvider === 'gemini_lite' || prefProvider === 'gemini_free';
  if (geminiFirst) {
    return (await tryGemini()) || (await tryDeepSeek());
  }
  if (prefProvider === 'deepseek') {
    return (await tryDeepSeek()) || (await tryGemini());
  }
  // Default 'economy' / 'auto': DeepSeek Flash first if available, else Gemini Flash-Lite
  return (await tryDeepSeek()) || (await tryGemini());
}

async function scanHouseWallWithVision(houseImageDataUrl, currentWall = '', env = {}, context = {}) {
  const geminiKey = String(context?.geminiApiKey || env.GEMINI_API_KEY || '').trim();
  const rawImg = String(houseImageDataUrl || '');
  if (!geminiKey || rawImg.length > 2500000) return null;
  const m = rawImg.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  for (const model of ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it', 'gemini-3-flash-preview']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: 'Inspect this house photo and identify the main exterior WALL material. Reply ONLY with valid JSON: { "wall_material": "ইট/সিমেন্ট" | "টিন/কাঠ" | "মাটি/বাঁশ/ছন", "confidence": "high" | "medium" | "low" }' },
              { inline_data: { mime_type: m[1], data: m[2] } }
            ]
          }],
          generationConfig: { maxOutputTokens: 120, responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) continue;
      const data = await res.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = JSON.parse(txt.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim().match(/\{[\s\S]*\}/)?.[0] || '{}');
      if (parsed.wall_material) {
        return { detected_wall_material: parsed.wall_material, confidence: parsed.confidence || 'medium', current_wall: currentWall };
      }
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function handleSupervisorReview(payload, context = {}, env = {}) {
  const targetStep = parseSupervisorTargetStep(context);
  const det = runDeterministicSupervisorAudit(payload, context);
  const houseImage = (!targetStep || targetStep === 3 || targetStep === 8) ? (context?.houseImage || context?.house_image || '') : '';
  const currentWall = String(payload?.step8_eligibility?.wallMaterial || payload?.step8_eligibility?.wall_material || '');
  const [ai, wallVision] = await Promise.all([
    callSupervisorAiModel(payload, det, env, targetStep, context),
    houseImage ? scanHouseWallWithVision(houseImage, currentWall, env, context) : Promise.resolve(null)
  ]);
  const mergedWarnings = [...det.warnings];
  const mergedAutoFixes = scopeSupervisorAutoFixes(det.auto_fixes || {}, targetStep);
  if (wallVision && wallVision.detected_wall_material && (!targetStep || targetStep === 8 || targetStep === 3)) {
    const curWall = currentWall.trim();
    const detWall = String(wallVision.detected_wall_material).trim();
    if (!curWall || (curWall !== detWall && !curWall.includes(detWall.split('/')[0]))) {
      if (!targetStep || targetStep === 8) {
        mergedAutoFixes.step8_eligibility = {
          ...(mergedAutoFixes.step8_eligibility || {}),
          wallMaterial: detWall,
          wall_material: detWall
        };
      }
      mergedWarnings.unshift({
        step: targetStep === 3 ? 3 : 8,
        field: 'wallMaterial',
        reason_bn: `ঘরের ছবি স্ক্যান করে দেয়াল "${detWall}" পাওয়া গেছে (ফর্মে "${curWall || 'খালি'}") — অটো-ফিক্স দিয়ে আপডেট করুন।`
      });
    }
  }
  if (ai && Array.isArray(ai.extra_warnings)) {
    for (const w of ai.extra_warnings.slice(0, 4)) {
      const wStep = Number(w?.step) || targetStep || 8;
      if (targetStep && wStep !== targetStep) continue;
      if (w && w.reason_bn && !mergedWarnings.some((x) => x.reason_bn === w.reason_bn)) {
        mergedWarnings.push({ step: wStep, field: 'ai_review', reason_bn: String(w.reason_bn) });
      }
    }
  }
  const blended = (ai && Number.isFinite(Number(ai.approval_score)))
    ? Math.round((det.approval_score * 0.65) + (Math.max(0, Math.min(100, Number(ai.approval_score))) * 0.35))
    : det.approval_score;
  const finalScore = det.blockers.length > 0 ? Math.min(det.approval_score, blended) : blended;
  const finalRisk = det.blockers.length > 0
    ? 'critical'
    : (finalScore < 60 ? 'high' : (finalScore < 85 ? 'medium' : 'low'));

  const stepPrefix = targetStep ? `ধাপ ${targetStep}: ` : '';
  return {
    approval_score: finalScore,
    risk_level: finalRisk,
    summary_bn: (ai && ai.summary_bn) || (det.blockers.length
      ? `${stepPrefix}${det.blockers.length}টি তথ্যের অসঙ্গতি ঠিক করলে ${targetStep ? 'এই ধাপ' : 'আবেদনটি সুপারভাইজারের কাছে পাঠানোর জন্য'} প্রস্তুত হবে।`
      : (mergedWarnings.length ? `${stepPrefix}ব্লকার নেই, তবে সতর্কতাগুলো যাচাই/কনফার্ম করুন।` : `${targetStep ? `ধাপ ${targetStep} অনুযায়ী সব তথ্য সামঞ্জস্যপূর্ণ ও প্রস্তুত।` : 'ধাপ ১–১১ অনুযায়ী সব তথ্য সামঞ্জস্যপূর্ণ ও প্রস্তুত।'}`)),
    blockers: det.blockers,
    warnings: mergedWarnings,
    auto_fixes: mergedAutoFixes,
    detected_wall_material: wallVision?.detected_wall_material || null,
    scoped_step: targetStep,
    model_used: (ai && ai.model_used) || 'deterministic-consistency-v4',
    context_mode: context?.mode || 'default'
  };
}

async function handleWorkerFetch(request, env, ctx) {
    const url = new URL(request.url);
    const rawPath = url.pathname;
    const path = rawPath.startsWith('/api/v2/') ? (`/api/${rawPath.slice('/api/v2/'.length)}`) : rawPath;
    const reqOrigin = String(request.headers.get('Origin') || '').trim();
    const originAllowed = isAllowedCorsOrigin(reqOrigin, env);

    // CORS preflight (strict origin allowlist)
    if (request.method === 'OPTIONS') {
      if (reqOrigin && !originAllowed) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Block cross-origin browser API calls from untrusted origins immediately
    if (path.startsWith('/api/') && reqOrigin && !originAllowed) {
      return Response.json(
        { success: false, error: 'Cross-origin API access from this origin is not allowed.' },
        { status: 403 }
      );
    }

    const protectedPaths = new Set([
      '/api/cards', '/api/sync-card', '/api/houses', '/api/applications',
      '/api/room-messages', '/api/rooms', '/api/survey-timer', '/api/error-logs',
      '/api/events', '/api/events-ticket', '/api/pairing-code', '/api/collectors', '/api/ocr-nid', '/api/extract-nid',
      '/api/supervisor-review', '/api/auth/logout', '/api/auth/revoke-room'
    ]);
    let authRoom = '';
    let authIsAdmin = false;
    let authMethod = '';
    let authSessionHash = '';
    let authAdminSessionHash = '';
    let authSessionCollector = '';
    let authSessionScopes = [];

    // Collector access control helpers (stored in Cloudflare R2 collector_access/{room}.json)
    async function getRoomBlockedCollectors(roomCode) {
      const cleanRoom = normalizeWorkerRoomCode(roomCode || 'FC-101');
      const cacheKey = `blocked:${cleanRoom}`;
      const cached = readAuthIsolateCache(env, cacheKey);
      if (cached.hit) return Array.isArray(cached.value) ? cached.value : [];
      try {
        const doc = await r2ReadJson(env, `collector_access/${cleanRoom}.json`, null);
        const list = (doc && Array.isArray(doc.blocked_collectors))
          ? doc.blocked_collectors.map((x) => String(x || '').trim()).filter(Boolean)
          : [];
        writeAuthIsolateCache(env, cacheKey, list);
        return list;
      } catch (err) {
        console.warn('[CollectorAccess] read warning:', err?.message || err);
        return [];
      }
    }

    async function saveRoomBlockedCollectors(roomCode, list) {
      const cleanRoom = normalizeWorkerRoomCode(roomCode || 'FC-101');
      const unique = Array.from(new Set((list || []).map((x) => String(x || '').trim()).filter(Boolean))).slice(0, 60);
      try {
        await r2PutJson(env, `collector_access/${cleanRoom}.json`, {
          room_code: cleanRoom,
          blocked_collectors: unique,
          updated_at_ms: Date.now()
        });
        writeAuthIsolateCache(env, `blocked:${cleanRoom}`, unique);
        return { ok: true, blocked: unique };
      } catch (err) {
        return { ok: false, blocked: unique, error: err?.message || 'collector_access R2 write failure' };
      }
    }

    // Default-deny ALL /api/* routes (including /api/info): every server API requires a room-scoped session/token or admin token
    // Only GET /api/pairing-code?code=... (single-use 12-char pairing code exchange) and POST /api/admin/login (verifies FC_ADMIN_TOKEN itself) bypass pre-auth
    if (path.startsWith('/api/')) {
      const isPairingExchange = path === '/api/pairing-code' && request.method === 'GET';
      const isAdminLogin = path === '/api/admin/login' && request.method === 'POST';
      const adminToken = String(env.FC_ADMIN_TOKEN || '').trim();
      const suppliedAdmin = String(request.headers.get('x-admin-token') || '').trim();
      const suppliedAdminSession = String(request.headers.get('x-admin-session') || '').trim();
      let supplied = String(request.headers.get('x-device-session') || request.headers.get('x-collector-token') || '').trim();
      let authBody = {};
      if (!supplied && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) {
        try {
          authBody = await request.clone().json();
        } catch (_) {}
      }
      if (!supplied) {
        supplied = String(authBody.collectorToken || authBody.collector_token || '').trim();
      }
      const authRoomRaw = String(
        request.headers.get('x-fc-room')
        || url.searchParams.get('room')
        || authBody.room
        || authBody.roomCode
        || authBody.room_code
        || ''
      ).trim();
      authRoom = authRoomRaw ? normalizeWorkerRoomCode(authRoomRaw) : '';
      const requiredScope = (path.startsWith('/api/applications') || path.startsWith('/api/supervisor-review'))
        ? 'applications'
        : (path.startsWith('/api/cards') || path.startsWith('/api/sync-card'))
          ? 'cards'
          : path.startsWith('/api/houses')
            ? 'houses'
            : (path.startsWith('/api/ocr-nid') || path.startsWith('/api/extract-nid'))
              ? 'ocr'
              : 'room';
      authIsAdmin = Boolean(adminToken && suppliedAdmin && await timingSafeEqualStr(suppliedAdmin, adminToken));
      if (!authIsAdmin && suppliedAdminSession) {
        try {
          const admHash = await hashWorkerDeviceSessionToken(suppliedAdminSession);
          const admSess = await r2ReadJson(env, `auth/admin-sessions/${admHash}.json`, null);
          if (admSess && admSess.isAdmin === true && Number(admSess.expiresAtMs || 0) > Date.now()) {
            authIsAdmin = true;
            authMethod = 'admin_session';
            authAdminSessionHash = admHash;
          }
        } catch (_) {}
      }
      const localDevelopmentAllowed = String(env.FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV || '').toLowerCase() === 'true'
        && String(env.FC_ENVIRONMENT || '').toLowerCase() === 'development';
      let authorized = false;
      if (isPairingExchange) { authorized = true; authMethod = 'pairing_exchange'; }
      else if (isAdminLogin) { authorized = true; authMethod = 'admin_login'; }
      else if (authIsAdmin) { authorized = true; if (!authMethod) authMethod = 'admin'; }
      else if (localDevelopmentAllowed) { authorized = true; authMethod = 'local_dev'; }
      const isLogoutPath = path === '/api/auth/logout';
      if (!authorized && supplied && authRoom) {
        const roomAuthInfo = await getEffectiveRoomAuthInfo(env, authRoom);
        if (roomAuthInfo.paused && !isLogoutPath) {
          return Response.json(
            { success: false, roomPaused: true, error: `রুম "${authRoom}" অ্যাডমিন কর্তৃক সাময়িকভাবে স্থগিত করা হয়েছে।` },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        if (request.headers.get('x-device-session')) {
          try {
            const tokenHash = await hashWorkerDeviceSessionToken(supplied);
            const sessCacheKey = `sess:${tokenHash}`;
            const cachedSess = readAuthIsolateCache(env, sessCacheKey);
            let session = cachedSess.hit ? cachedSess.value : undefined;
            if (!cachedSess.hit) {
              session = await r2ReadJson(env, `auth/sessions/${tokenHash}.json`, null);
              writeAuthIsolateCache(env, sessCacheKey, session || null);
            }
            const baseValid = Boolean(
              session
              && normalizeWorkerRoomCode(session.room) === authRoom
              && Number(session.expiresAtMs || 0) > Date.now()
              && (isLogoutPath || (Array.isArray(session.scopes) && session.scopes.includes(requiredScope)))
            );
            if (baseValid) {
              // Enforce room-wide revocation timestamp & instant blocked-collector revocation (isolate-cached to prevent R2 404 storm)
              const revCacheKey = `rev:${authRoom}`;
              const cachedRev = readAuthIsolateCache(env, revCacheKey);
              let revDoc = cachedRev.hit ? cachedRev.value : undefined;
              if (!cachedRev.hit) {
                revDoc = await r2ReadJson(env, `auth/room_revocations/${authRoom}.json`, null).catch(() => null);
                writeAuthIsolateCache(env, revCacheKey, revDoc || null);
              }
              const revokedBeforeMs = Number(revDoc?.revokedBeforeMs || 0);
              const sessionRevokedByRoom = revokedBeforeMs > 0 && Number(session.createdAtMs || 0) < revokedBeforeMs;
              const sessCol = String(session.collectorName || '').trim();
              let sessBlocked = false;
              if (!isLogoutPath && sessCol) {
                const blockedList = await getRoomBlockedCollectors(authRoom);
                sessBlocked = blockedList.some((b) => b.toLowerCase() === sessCol.toLowerCase());
              }
              if (sessionRevokedByRoom || sessBlocked) {
                invalidateAuthIsolateCache(env, sessCacheKey);
                const delRevoked = getMediaBucket(env).delete(`auth/sessions/${tokenHash}.json`).catch(() => {});
                if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(delRevoked);
                else await delRevoked;
                return Response.json(
                  { success: false, error: sessBlocked ? `সহকারী "${sessCol}"-এর অ্যাক্সেস কোঅর্ডিনেটর কর্তৃক স্থগিত করা হয়েছে।` : 'সেশনটি বাতিল করা হয়েছে — অনুগ্রহ করে পুনরায় পেয়ার করুন।' },
                  { status: 403, headers: CORS_HEADERS }
                );
              }
              authorized = true;
              authMethod = 'device_session';
              authSessionHash = tokenHash;
              authSessionCollector = sessCol;
              authSessionScopes = Array.isArray(session.scopes) ? session.scopes : [];
            }
          } catch (_) {
            authorized = false;
          }
        } else {
          const roomTokens = roomAuthInfo.tokens;
          if (roomTokens && roomTokens.size > 0) {
            for (const candidateTok of roomTokens) {
              if (await timingSafeEqualStr(supplied, candidateTok)) {
                authorized = true;
                authMethod = 'collector_token';
                break;
              }
            }
          }
        }
      }
      if (!authorized && path === '/api/events' && request.method === 'GET' && url.searchParams.get('ticket') && authRoom) {
        try {
          const roomAuthInfo = await getEffectiveRoomAuthInfo(env, authRoom);
          if (roomAuthInfo.paused) {
            return Response.json(
              { success: false, roomPaused: true, error: `রুম "${authRoom}" অ্যাডমিন কর্তৃক সাময়িকভাবে স্থগিত করা হয়েছে।` },
              { status: 403, headers: CORS_HEADERS }
            );
          }
          const ticketHash = await hashWorkerDeviceSessionToken(url.searchParams.get('ticket'));
          const ticketKey = `auth/event-tickets/${ticketHash}.json`;
          const ticket = await r2ReadWithEtag(env, ticketKey, null);
          if (
            ticket.exists
            && ticket.data
            && !ticket.data.used
            && normalizeWorkerRoomCode(ticket.data.room) === authRoom
            && Number(ticket.data.expiresAtMs || 0) > Date.now()
          ) {
            const consumed = await r2PutJson(env, ticketKey, { ...ticket.data, used: true }, {
              onlyIf: ticket.etag ? { etagMatches: ticket.etag } : undefined
            }).catch(() => null);
            authorized = Boolean(consumed);
            if (consumed) {
              authMethod = 'event_ticket';
              const removeTicket = getMediaBucket(env).delete(ticketKey).catch(() => {});
              if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(removeTicket);
              else await removeTicket;
            }
          }
        } catch (_) {
          authorized = false;
        }
      }
      if (!authorized) {
        return Response.json(
          { success: false, error: 'Protected API access requires a valid room-scoped device session or collector token.' },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      if (path === '/api/error-logs' && !authIsAdmin) {
        return Response.json({ success: false, error: 'Admin access is required.' }, { status: 403, headers: CORS_HEADERS });
      }
      if (path.startsWith('/api/admin/') && !isAdminLogin && !authIsAdmin) {
        return Response.json({ success: false, error: 'অ্যাডমিন অ্যাক্সেস প্রয়োজন।' }, { status: 403, headers: CORS_HEADERS });
      }
    }

    // Global API write body-size guard (prevents oversized payload memory/R2 abuse)
    if (path.startsWith('/api/') && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) {
      const contentLen = Number(request.headers.get('content-length') || 0);
      const isMediaPath = path === '/api/applications' || path === '/api/ocr-nid' || path === '/api/extract-nid' || path === '/api/houses';
      const maxBodyBytes = isMediaPath ? (6 * 1024 * 1024) : (path === '/api/supervisor-review' ? (3 * 1024 * 1024) : (512 * 1024));
      if (Number.isFinite(contentLen) && contentLen > maxBodyBytes) {
        return Response.json(
          { success: false, error: `Request payload exceeds ${Math.round(maxBodyBytes / 1024)} KB limit.` },
          { status: 413, headers: CORS_HEADERS }
        );
      }
    }

    // Immediate session logout (deletes active R2 session token + opportunistic expired-token sweep)
    if (path === '/api/auth/logout' && request.method === 'POST') {
      if (authSessionHash) {
        invalidateAuthIsolateCache(env, `sess:${authSessionHash}`);
        try { await getMediaBucket(env).delete(`auth/sessions/${authSessionHash}.json`); } catch (_) {}
      }
      const sweepPromise = sweepExpiredR2AuthArtifacts(env);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(sweepPromise);
      return Response.json({ success: true, loggedOut: true }, {
        headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      });
    }

    // Coordinator/Admin instant room-wide session revocation ("Logout All Devices")
    if (path === '/api/auth/revoke-room' && request.method === 'POST') {
      if (!authIsAdmin && authMethod !== 'collector_token' && authMethod !== 'local_dev') {
        return Response.json({ success: false, error: 'সকল ডিভাইস লগআউট করতে কোঅর্ডিনেটর টোকেন প্রয়োজন।' }, { status: 403, headers: CORS_HEADERS });
      }
      const body = await request.json().catch(() => ({}));
      const targetRoom = normalizeWorkerRoomCode(body.room || body.roomCode || authRoom);
      if (!authIsAdmin && targetRoom !== authRoom) {
        return Response.json({ success: false, error: 'অন্য রুমের সেশন বাতিল করার অনুমতি নেই।' }, { status: 403, headers: CORS_HEADERS });
      }
      const revokedBeforeMs = Date.now();
      await r2PutJson(env, `auth/room_revocations/${targetRoom}.json`, { room: targetRoom, revokedBeforeMs });
      writeAuthIsolateCache(env, `rev:${targetRoom}`, { room: targetRoom, revokedBeforeMs });
      return Response.json({ success: true, room: targetRoom, revokedBeforeMs }, {
        headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      });
    }

    if (path === '/api/events-ticket' && request.method === 'POST') {
      try {
        const body = await request.json().catch(() => ({}));
        const requestedRoom = normalizeWorkerRoomCode(body.room || body.roomCode || authRoom);
        if (!authIsAdmin && requestedRoom !== authRoom) {
          return Response.json({ success: false, error: 'এই রুমের ইভেন্ট স্ট্রিম অনুমোদিত নয়।' }, { status: 403, headers: CORS_HEADERS });
        }
        if (authMethod !== 'local_dev') {
          const nowT = Date.now();
          const ipHashT = await hashWorkerDeviceSessionToken(String(request.headers.get('CF-Connecting-IP') || 'unknown'));
          const rateT = await r2UpdateJsonWithCas(env, `security/rate/events_ticket/${ipHashT}.json`, () => ({ windowStartMs: nowT, count: 0 }), (cur) => {
            const ws = Number(cur?.windowStartMs || 0);
            const cnt = nowT - ws >= 5 * 60 * 1000 ? 0 : Number(cur?.count || 0);
            if (cnt >= 90) return { abort: true, result: { limited: true } };
            return { data: { windowStartMs: cnt ? ws : nowT, count: cnt + 1 }, result: { limited: false } };
          }).catch(() => ({ limited: false }));
          if (rateT?.limited) {
            return Response.json({ success: false, error: 'অতিরিক্ত ইভেন্ট সংযোগ অনুরোধ — কিছুক্ষণ পরে চেষ্টা করুন।' }, { status: 429, headers: { ...CORS_HEADERS, 'Retry-After': '300' } });
          }
        }
        const ticket = generateWorkerDeviceSessionToken();
        const ticketHash = await hashWorkerDeviceSessionToken(ticket);
        const expiresAtMs = Date.now() + EVENT_TICKET_TTL_MS;
        await r2PutJson(env, `auth/event-tickets/${ticketHash}.json`, {
          room: requestedRoom,
          expiresAtMs,
          used: false
        });
        return Response.json({ success: true, ticket, room: requestedRoom, expiresAtMs }, {
          headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store, no-cache, must-revalidate' }
        });
      } catch (err) {
        console.error('[WorkerEvents] Could not issue event ticket:', err?.message || err);
        return Response.json({ success: false, error: 'ইভেন্ট সংযোগ টিকিট তৈরি করা যায়নি।' }, { status: 503, headers: CORS_HEADERS });
      }
    }

    // API: OCR Endpoint (supports both /api/extract-nid and /api/ocr-nid; Gemini + DeepSeek)
    if ((path === '/api/extract-nid' || path === '/api/ocr-nid') && request.method === 'POST') {
      try {
        let body;
        try {
          const contentLength = Number(request.headers.get('content-length') || 0);
          if (contentLength > 5 * 1024 * 1024) {
            return Response.json({ success: false, error: 'Request body exceeds the 5 MB limit.' }, { status: 413, headers: CORS_HEADERS });
          }
          const rawBody = await request.text();
          if (utf8ByteLength(rawBody) > 5 * 1024 * 1024) {
            return Response.json({ success: false, error: 'Request body exceeds the 5 MB limit.' }, { status: 413, headers: CORS_HEADERS });
          }
          body = JSON.parse(rawBody);
        } catch (_) {
          return Response.json(
            { success: false, error: 'invalid_json', detail: 'Request body must contain valid JSON.' },
            { status: 400, headers: CORS_HEADERS }
          );
        }
        const ocrRemoteCfg = await readAdminRemoteConfig(env);
        if (!authIsAdmin && (ocrRemoteCfg.ai?.serverOcrEnabled === false || ocrRemoteCfg.features?.ocrEnabled === false)) {
          return Response.json(
            { success: false, error: 'সার্ভার OCR সাময়িকভাবে অ্যাডমিন কর্তৃক বন্ধ রাখা হয়েছে।' },
            { status: 503, headers: CORS_HEADERS }
          );
        }
        const ocrHourlyLimit = Math.min(500, Math.max(5, Number(ocrRemoteCfg.ai?.maxOcrPerHour || 60)));
        const ocrIpHash = await hashWorkerDeviceSessionToken(String(request.headers.get('CF-Connecting-IP') || 'unknown'));
        const ocrRateKey = `security/rate/ocr/${authRoom}/${ocrIpHash}.json`;
        const ocrNow = Date.now();
        const ocrRate = await r2UpdateJsonWithCas(env, ocrRateKey, () => ({ windowStartMs: ocrNow, count: 0 }), (current) => {
          const windowStartMs = Number(current?.windowStartMs || 0);
          const count = ocrNow - windowStartMs >= 60 * 60 * 1000 ? 0 : Number(current?.count || 0);
          if (count >= ocrHourlyLimit) return { abort: true, result: { limited: true } };
          return { data: { windowStartMs: count ? windowStartMs : ocrNow, count: count + 1 }, result: { limited: false } };
        });
        if (ocrRate?.limited) {
          return Response.json({ success: false, error: 'OCR request limit reached. Try again later.' }, {
            status: 429,
            headers: { ...CORS_HEADERS, 'Retry-After': '3600' }
          });
        }
        const allowedProviders = ['economy', 'gemini', 'gemini_lite', 'gemini_free', 'deepseek', 'auto'];
        let aiProvider = allowedProviders.includes(body.aiProvider) ? body.aiProvider : 'economy';
        const keySlot = ['auto', 'gemini', 'deepseek'].includes(body.defaultKeySlot) ? body.defaultKeySlot : 'deepseek';
        const rawUserApiKey = String(body.apiKey || '').trim();
        const rawUserDsKey = String(body.deepseekApiKey || '').trim();
        const looksLikeDsInGeneric = Boolean(rawUserApiKey && (/^sk-/i.test(rawUserApiKey) || (aiProvider === 'deepseek' && !/^AIza/i.test(rawUserApiKey))));
        const userGKey = looksLikeDsInGeneric ? '' : rawUserApiKey;
        const userDKey = rawUserDsKey || (looksLikeDsInGeneric ? rawUserApiKey : '');
        const envGKey = String(env.GEMINI_API_KEY || '').trim();
        const envDKey = String(env.DEEPSEEK_API_KEY || '').trim();
        const geminiKeyPool = getOrderedHealthyKeyPool('gemini', parseWorkerKeyPool(userGKey, envGKey, env.GEMINI_API_KEYS || ''));
        const deepseekKeyPool = getOrderedHealthyKeyPool('deepseek', parseWorkerKeyPool(userDKey, envDKey, env.DEEPSEEK_API_KEYS || ''));
        let geminiKeyIdx = 0;
        let deepseekKeyIdx = 0;
        const suppliedOcrRooms = [body.room, body.roomCode, body.room_code].filter((r) => String(r || '').trim());
        if (!authIsAdmin && suppliedOcrRooms.some((r) => normalizeWorkerRoomCode(r) !== authRoom)) {
          return Response.json({ success: false, error: 'এই রুমের OCR অনুমোদিত নয়।' }, { status: 403, headers: CORS_HEADERS });
        }
        const ocrRoom = authIsAdmin
          ? normalizeWorkerRoomCode(body.room || body.roomCode || body.room_code || authRoom || 'FC-101')
          : (authRoom || 'FC-101');

        const reqColName = String(body.collectorName || body.collector_name || '').trim();
        if (reqColName && ocrRoom) {
          const blocked = await getRoomBlockedCollectors(ocrRoom);
          if (blocked.some(b => b.toLowerCase() === reqColName.toLowerCase())) {
            return Response.json({ success: false, error: `সহকারী "${reqColName}"-এর এক্সেস কোঅর্ডিনেটর কর্তৃক স্থগিত করা হয়েছে।` }, { status: 403, headers: CORS_HEADERS });
          }
        }
        let gKey = geminiKeyPool[0] || '';
        let dKey = deepseekKeyPool[0] || '';
        const rotateGeminiKey = (coolMs = 60000) => {
          if (gKey) markAiKeyCooldown('gemini', gKey, coolMs);
          if (geminiKeyIdx + 1 < geminiKeyPool.length) {
            geminiKeyIdx += 1;
            gKey = geminiKeyPool[geminiKeyIdx];
            return true;
          }
          return false;
        };
        const rotateDeepSeekKey = (coolMs = 60000) => {
          if (dKey) markAiKeyCooldown('deepseek', dKey, coolMs);
          if (deepseekKeyIdx + 1 < deepseekKeyPool.length) {
            deepseekKeyIdx += 1;
            dKey = deepseekKeyPool[deepseekKeyIdx];
            return true;
          }
          return false;
        };
        const ocrDeadlineMs = Date.now() + 55000;
        let dsCompletionAlreadyRan = false;
        let gemCompletionAlreadyRan = false;
        const docType = body.docType || 'auto';
        let prefGemRaw = normalizeModelId(body.geminiModel || DEFAULT_GEMINI_MODEL);
        if (!authIsAdmin && ocrRemoteCfg.ai?.forceProvider) {
          if (allowedProviders.includes(ocrRemoteCfg.ai.defaultProvider)) {
            aiProvider = ocrRemoteCfg.ai.defaultProvider;
          }
          if (ocrRemoteCfg.ai.defaultGeminiModel) {
            prefGemRaw = normalizeModelId(ocrRemoteCfg.ai.defaultGeminiModel);
          }
        }
        const prefGemModel = /^(?:gemini-|gemma-)/i.test(prefGemRaw) ? prefGemRaw : DEFAULT_GEMINI_MODEL;
        const prefDsModel = /chat/i.test(String(body.deepseekModel || '')) ? 'deepseek-chat' : DEFAULT_MAIN_MODEL;

        if (aiProvider === 'deepseek' && !dKey) {
          return Response.json({ success: false, error: 'DeepSeek API Key প্রয়োজন।' }, { status: 400, headers: CORS_HEADERS });
        }
        if ((aiProvider === 'gemini' || aiProvider === 'gemini_lite' || aiProvider === 'gemini_free') && !gKey) {
          return Response.json({ success: false, error: 'Gemini API Key প্রয়োজন।' }, { status: 400, headers: CORS_HEADERS });
        }
        if (!gKey && !dKey) {
          return Response.json({ success: false, error: 'Gemini বা DeepSeek API Key প্রয়োজন।' }, { status: 400, headers: CORS_HEADERS });
        }

        const rawInput = body.imageBase64 || body.image || '';
        if (!rawInput) {
          return Response.json({ success: false, error: 'Image is required' }, { status: 400, headers: CORS_HEADERS });
        }

        let mimeType = body.mimeType || 'image/jpeg';
        let rawBase64 = String(rawInput).trim();
        const uriMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/s);
        if (uriMatch) {
          mimeType = uriMatch[1] || mimeType;
          rawBase64 = uriMatch[2];
        }
        rawBase64 = rawBase64.replace(/\s+/g, '');
        if (!rawBase64 || rawBase64.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
          return Response.json({ success: false, error: 'অবৈধ বা খালি ডকুমেন্ট ইমেজ ডেটা।' }, { status: 400, headers: CORS_HEADERS });
        }

        // SHA-256 Image Deduplication Cache (15-min isolate cache: 0 AI calls on retried/duplicate scans)
        let ocrDedupKey = '';
        const bypassOcrCache = body.bypassCache === true || url.searchParams.get('nocache') === '1';
        if (!bypassOcrCache) {
          try {
            const imgDigest = await hashWorkerDeviceSessionToken(`${rawBase64.length}:${rawBase64.slice(0, 4096)}:${rawBase64.slice(-2048)}:${fnv1aHex(rawBase64)}`);
            ocrDedupKey = `${imgDigest.slice(0, 24)}:${docType}:${aiProvider}:${prefGemModel}:${prefDsModel}`;
            const cachedOcr = getCachedOcrResult(ocrDedupKey);
            if (cachedOcr) {
              cachedOcr.ocr_cache_hit = true;
              return Response.json({ success: true, data: cachedOcr, cacheHit: true }, {
                headers: { ...CORS_HEADERS, 'X-FC-Cache': 'HIT', 'X-FC-AI-Key-Pool': `g:${geminiKeyPool.length},d:${deepseekKeyPool.length}` }
              });
            }
          } catch (_) {}
        }

        const promptText = buildGeminiPrompt(docType);

        function needsWorkerEscalation(p) {
          if (!p || typeof p !== 'object') return true;
          const confRaw = p.confidence;
          const confNum = typeof confRaw === 'number' ? confRaw : (/^\d+(?:\.\d+)?$/.test(String(confRaw || '').trim()) ? Number(confRaw) : NaN);
          if (confRaw === 'low' || /^(?:low|very_low|poor)$/i.test(String(confRaw || '').trim()) || (Number.isFinite(confNum) && confNum > 0 && confNum < 0.6)) return true;
          const nb = String(p.name_bn || '').trim();
          const ne = normalizeDigits(String(p.name_en || '').trim());
          const lang = String(p.detected_language || '').toLowerCase();
          if (!nb && !ne) return true;
          if (lang !== 'en_only' && (!nb || !hasBengaliScript(nb))) return true;
          if (lang !== 'bn_only' && (!ne || hasBengaliScript(ne))) return true;
          if (!/^\d{2}\/\d{2}\/\d{4}$/.test(standardizeDate(p.dob || ''))) return true;
          const rawFn = extractDigitCandidate(p.father_nid);
          const rawMn = extractDigitCandidate(p.mother_nid);
          const exc = new Set([rawFn, rawMn, extractDigitCandidate(p.registration_date)].filter(Boolean));
          const inferredBrc = p.doc_type === 'birth_certificate' || Boolean(rawFn || rawMn || p.registration_date);
          const effectiveType = (docType === 'birth_certificate' || (docType === 'nid' && inferredBrc && extractDigitCandidate(p.birth_reg_no).length === 17 && !extractDigitCandidate(p.nid_number)))
            ? 'birth_certificate'
            : ((docType && docType !== 'auto') ? docType : (inferredBrc ? 'birth_certificate' : (p.doc_type || 'nid')));
          if (!isDocDigitsValidForType(effectiveType, p, exc)) return true;
          if (effectiveType === 'birth_certificate') {
            const by = getDobYear(p.dob);
            const brc = pickBestDocDigits([p.birth_reg_no, p.doc_number, p.nid_number], [17], { excludeSet: exc, birthYear: by });
            const brcY = Number(brc.slice(0, 4));
            const dobY = Number(by || 0);
            const legacyRegOk = Boolean(by && brc.length === 17 && brcY > dobY && (dobY < 2012 || brcY <= 2012));
            if (by && brc.length === 17 && !brc.startsWith(by) && !legacyRegOk) return true;
          }
          if (!String(p.mother_name_bn || '').trim() && !String(p.mother_name_en || '').trim()) return true;
          const hasFatherOrSpouse =
            String(p.father_name_bn || '').trim() ||
            String(p.father_name_en || '').trim() ||
            String(p.spouse_name_bn || '').trim() ||
            String(p.spouse_name_en || '').trim();
          if (!hasFatherOrSpouse) return true;
          return false;
        }

        function mergeWorkerOcrResults(primary, escalated) {
          if (!primary) return escalated;
          if (!escalated) return primary;
          const escHasBrc = escalated.doc_type === 'birth_certificate' || Boolean(escalated.father_nid || escalated.mother_nid || escalated.registration_date);
          const priHasBrc = primary.doc_type === 'birth_certificate' || Boolean(primary.father_nid || primary.mother_nid || primary.registration_date);
          const effectiveType = docType === 'birth_certificate'
            ? 'birth_certificate'
            : ((escHasBrc || (priHasBrc && !extractDigitCandidate(escalated.nid_number))) ? 'birth_certificate' : (docType !== 'auto' ? docType : (escalated.doc_type || primary.doc_type || 'nid')));
          const merged = { ...primary, ...escalated, doc_type: effectiveType };
          for (const f of ['name_bn', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn']) {
            const ev = String(escalated[f] || '').trim();
            const pv = String(primary[f] || '').trim();
            merged[f] = (ev && hasBengaliScript(ev)) ? ev : ((pv && hasBengaliScript(pv)) ? pv : (ev || pv));
          }
          for (const f of ['name_en', 'father_name_en', 'mother_name_en', 'spouse_name_en']) {
            const ev = normalizeDigits(String(escalated[f] || '').trim());
            const pv = normalizeDigits(String(primary[f] || '').trim());
            merged[f] = (ev && !hasBengaliScript(ev)) ? ev.toUpperCase() : ((pv && !hasBengaliScript(pv)) ? pv.toUpperCase() : (ev || pv));
          }
          delete merged.field_sources;
          merged.needs_review = Boolean(escalated.needs_review === true);
          for (const f of ['relation_suggestion', 'marital_status_suggestion', 'father_nid', 'mother_nid', 'registration_date', 'detected_language']) {
            merged[f] = String(escalated[f] || '').trim() || String(primary[f] || '').trim();
          }
          const escDob = standardizeDate(escalated.dob || '');
          const priDob = standardizeDate(primary.dob || '');
          merged.dob = /^\d{2}\/\d{2}\/\d{4}$/.test(escDob)
            ? escDob
            : (/^\d{2}\/\d{2}\/\d{4}$/.test(priDob) ? priDob : (escDob || priDob));
          const escG = normalizeGenderValue(escalated.gender);
          const priG = normalizeGenderValue(primary.gender);
          merged.gender = ['পুরুষ', 'নারী', 'হিজড়া'].includes(escG)
            ? escG
            : (['পুরুষ', 'নারী', 'হিজড়া'].includes(priG) ? priG : (escG || priG));
          const exc = new Set([extractDigitCandidate(merged.father_nid), extractDigitCandidate(merged.mother_nid)].filter(Boolean));
          if (!isDocDigitsValidForType(effectiveType, escalated, exc) && isDocDigitsValidForType(effectiveType, primary, exc)) {
            merged.doc_number = primary.doc_number || '';
            merged.nid_number = primary.nid_number || '';
            merged.birth_reg_no = primary.birth_reg_no || '';
          } else {
            merged.doc_number = escalated.doc_number || primary.doc_number || '';
            merged.nid_number = escalated.nid_number || primary.nid_number || '';
            merged.birth_reg_no = escalated.birth_reg_no || primary.birth_reg_no || '';
          }
          if (primary.ocr_model_used && escalated.ocr_model_used && escalated.ocr_model_used !== primary.ocr_model_used) {
            merged.ocr_model_used = `${escalated.ocr_model_used} + ${primary.ocr_model_used}`;
          }
          if (primary.ocr_usage && escalated.ocr_usage) {
            merged.ocr_usage = {
              ...escalated.ocr_usage,
              inputTokens: (primary.ocr_usage.inputTokens || 0) + (escalated.ocr_usage.inputTokens || 0),
              outputTokens: (primary.ocr_usage.outputTokens || 0) + (escalated.ocr_usage.outputTokens || 0),
              totalTokens: (primary.ocr_usage.totalTokens || 0) + (escalated.ocr_usage.totalTokens || 0),
              costUsd: Number(((primary.ocr_usage.costUsd || 0) + (escalated.ocr_usage.costUsd || 0)).toFixed(6)),
              costBdt: Number(((primary.ocr_usage.costBdt || 0) + (escalated.ocr_usage.costBdt || 0)).toFixed(4))
            };
          }
          return merged;
        }

        function getWorkerGeminiOrder(profile = 'accurate') {
          let base;
          if (profile === 'flash38_only') {
            base = ['gemini-3.8-flash', 'gemini-3-flash-preview'];
          } else if (profile === 'free_escalate') {
            base = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];
          } else if (profile === 'free_ocr') {
            base = [prefGemModel, 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview'];
          } else if (profile === 'lite_only') {
            base = prefGemModel === 'gemini-3.1-flash-lite'
              ? ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']
              : ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
          } else if (profile === 'preferred') {
            base = [prefGemModel, 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.8-flash'];
          } else {
            base = prefGemModel === 'gemini-4-argon'
              ? ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
              : ['gemini-3.8-flash', prefGemModel, 'gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
          }
          return Array.from(new Set(base));
        }

        async function runWorkerGemini(profile = 'accurate', isEscalation = false) {
          const modelsOrder = getWorkerGeminiOrder(profile);
          const isPdf = /pdf/i.test(String(mimeType || ''));
          const attempts = [];
          for (const model of modelsOrder) {
            const isGemma = /^gemma-/i.test(model);
            if (isGemma && isPdf) continue;
            if (INTERACTIONS_API_MODELS.has(model) && !isPdf) {
              const useUltraHigh = (model === 'gemini-3.8-flash' || model === 'gemini-4-argon') && (docType === 'birth_certificate' || docType === 'auto' || isEscalation);
              const imageResolution = useUltraHigh ? 'ultra_high' : 'high';
              const ibody = {
                model,
                input: [
                  { type: 'text', text: promptText },
                  { type: 'image', data: rawBase64, mime_type: mimeType, resolution: imageResolution }
                ],
                response_format: { type: 'text', mime_type: 'application/json', schema: OCR_RESPONSE_SCHEMA },
                generation_config: { thinking_level: (isEscalation || docType === 'birth_certificate') ? 'medium' : 'low' },
                store: false
              };
              attempts.push({
                model,
                timeoutMs: useUltraHigh || isEscalation ? 38000 : 28000,
                label: `${model} (interactions/${imageResolution})`,
                url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gKey, 'Api-Revision': '2026-05-20' },
                body: ibody
              });
            }
            const gc = isGemma
              ? { response_mime_type: 'application/json' }
              : { response_mime_type: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA };
            attempts.push({
              model,
              timeoutMs: isEscalation ? 38000 : 28000,
              label: `${model} (generateContent)`,
              url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gKey },
              body: {
                systemInstruction: {
                  parts: [{ text: 'You are a deterministic bilingual (Bangla NFC & English) OCR engine for Bangladeshi NID cards and Birth Registration Certificates. Output 100% verbatim text, strict Visarga (মোঃ/মোছাঃ/মোসাঃ/আঃ), never fabricate unreadable fields, and return valid JSON matching schema.' }]
                },
                contents: [{ parts: [{ text: promptText }, { inline_data: { mime_type: mimeType, data: rawBase64 } }] }],
                generationConfig: gc
              }
            });
          }

          const calc429Backoff = (res, retryIdx) => typeof parseRetryAfterMs === 'function'
            ? parseRetryAfterMs(res, retryIdx, 6000)
            : { delayMs: Math.min(6000, 600 * Math.pow(2, retryIdx) + Math.floor(Math.random() * 250)), rawMs: 600 * Math.pow(2, retryIdx), fromHeader: false };
          let lastErr = 'Gemini OCR থেকে উত্তর পাওয়া যায়নি।';
          for (const attempt of attempts) {
            for (let retry429 = 0; retry429 < 3; retry429++) {
              const remainingMs = ocrDeadlineMs - Date.now();
              if (remainingMs <= 1500) {
                lastErr = `${attempt.label}: OCR সময়সীমা অতিক্রম করেছে`;
                break;
              }
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), Math.min(attempt.timeoutMs || 28000, remainingMs));
              const reqStartedMs = Date.now();
              try {
                const reqHeaders = { ...attempt.headers, 'x-goog-api-key': gKey };
                const geminiRes = await fetch(attempt.url, {
                  method: 'POST',
                  headers: reqHeaders,
                  body: JSON.stringify(attempt.body),
                  signal: controller.signal
                });
                clearTimeout(timer);
                const gJson = await geminiRes.json().catch(() => ({}));
                if (!geminiRes.ok) {
                  const msg = gJson?.error?.message || gJson?.message || `HTTP ${geminiRes.status}`;
                  if (
                    (geminiRes.status === 400 && /API[_\s]?key/i.test(msg)) ||
                    geminiRes.status === 401 ||
                    (geminiRes.status === 403 && /API[_\s]?key|permission|unregistered|invalid|denied|forbidden/i.test(msg))
                  ) {
                    if (rotateGeminiKey(300000)) continue;
                    const err = new Error('Gemini API Key সঠিক নয় বা অনুমতি নেই।');
                    err.statusCode = geminiRes.status === 400 ? 400 : geminiRes.status;
                    err.isAuthError = true;
                    throw err;
                  }
                  if (geminiRes.status === 429 || geminiRes.status === 503) {
                    recordAiProviderOutcome('gemini', false, Date.now() - reqStartedMs);
                    if (rotateGeminiKey(60000)) continue;
                    if (geminiRes.status === 429 && retry429 < 2) {
                      const { delayMs, rawMs } = calc429Backoff(geminiRes, retry429);
                      const remBudget = ocrDeadlineMs - Date.now();
                      if (rawMs <= 8000 && delayMs + 1500 <= remBudget) {
                        await new Promise((r) => setTimeout(r, delayMs));
                        continue;
                      }
                    }
                  }
                  lastErr = `${attempt.label}: ${msg}`;
                  break;
                }
                const outText = extractTextFromGemini(gJson);
                if (!outText) { lastErr = `${attempt.label}: খালি উত্তর`; break; }
                const p = parseOcrJsonText(outText);
                p.ocr_model_used = attempt.label;
                p.ocr_usage = computeScanUsageAndCost(attempt.model, gJson);
                recordAiProviderOutcome('gemini', true, Date.now() - reqStartedMs);
                return p;
              } catch (e) {
                clearTimeout(timer);
                if (e.isAuthError || e.statusCode === 400 || e.statusCode === 401 || e.statusCode === 403) throw e;
                lastErr = e.name === 'AbortError' ? `${attempt.label}: Timeout` : `${attempt.label}: ${e.message}`;
                break;
              }
            }
            if (ocrDeadlineMs - Date.now() <= 1500) break;
          }
          throw new Error(`Gemini Error: ${lastErr}`);
        }

        function buildWorkerBilingualPrompt(partialData) {
          const sourceOnly = {};
          const missingTargets = [];
          for (const [bnK, enK] of [
            ['name_bn', 'name_en'],
            ['father_name_bn', 'father_name_en'],
            ['mother_name_bn', 'mother_name_en'],
            ['spouse_name_bn', 'spouse_name_en']
          ]) {
            const bn = cleanOcrFieldText(partialData[bnK] || '');
            const en = normalizeDigits(cleanOcrFieldText(partialData[enK] || ''));
            const hasValidBn = Boolean(bn && hasBengaliScript(bn));
            const hasValidEn = Boolean(en && !hasBengaliScript(en));
            if (hasValidBn && hasValidEn) continue; // Already bilingual: never send or alter!
            if (hasValidBn && !hasValidEn) {
              sourceOnly[bnK] = bn;
              missingTargets.push(enK);
            } else if (hasValidEn && !hasValidBn) {
              sourceOnly[enK] = en;
              missingTargets.push(bnK);
            }
          }
          if (!missingTargets.length) return '';
          return `You are a deterministic bilingual (Bangla and English) phonetic transliteration engine for Bangladeshi official documents.
STRICT RULES:
1. GENERATE ONLY THE MISSING TARGET KEYS: ${missingTargets.join(', ')}. Already-complete bilingual fields are intentionally excluded — never invent or return unrequested keys.
2. BANGLA -> ENGLISH (*_bn to *_en): Keep source Bangla untouched and output ONLY standard ALL-CAPS Bangladeshi phonetic English transliteration — NEVER literal meaning translation (e.g. "সাগর" -> "SAGAR" not "SEA", "আকাশ" -> "AKASH" not "SKY", "মুক্তা" -> "MUKTA" not "PEARL", "সুরমা" -> "SURMA" not "EYELINER", "গোলাপ" -> "GOLAP" not "ROSE").
   - Standard prefixes: "মোঃ"/"মো:"/"মোং" -> "MD.", "মোছাঃ"/"মোছাং" -> "MST.", "মোসাঃ"/"মোসাং" -> "MOSA.", "আঃ" -> "ABDUL", "মৃত"/"লেট" -> "LATE", "হাজী" -> "HAZI", "শ্রী" -> "SRI", "শ্রীমতী" -> "SRIMOTI".
   - Standard local spellings: আব্দুল -> ABDUL, আবুল -> ABUL, আব্দুর -> ABDUR, হোসেন -> HOSSAIN, রহমান -> RAHMAN, রহিম -> RAHIM, করিম -> KARIM, ইসলাম -> ISLAM, আক্তার -> AKTER, খাতুন -> KHATUN, বেগম -> BEGUM, চৌধুরী -> CHOWDHURY, ভূঁইয়া -> BHUIYAN, মণ্ডল/মন্ডল -> MONDAL, সরকার -> SARKAR, উদ্দিন -> UDDIN, মিয়া -> MIA, শেখ -> SHEIKH, গঞ্জ -> GANJ, পুর -> PUR, বাজার -> BAZAR.
   - Use strictly ASCII digits (0-9) and single-space formatting inside *_en (never duplicate periods like "MD..").
3. ENGLISH -> BANGLA (*_en to *_bn): Keep source English untouched and output ONLY accurate Bangladeshi Bengali Unicode (NFC, precomposed ড়/ঢ়/য়, আ not অা, single-codepoint ো/ৌ) phonetic transliteration preserving proper vowels, consonants, diacritics (কার/ফলা/রেফ), double-consonant geminates (JANNAT -> জান্নাত, ABBAS -> আব্বাস, MANNAN -> মান্নান, SATTAR -> সাত্তার, SAIFULLAH -> সাইফুল্লাহ), Bangla digits (০–৯), and conjuncts (যুক্তবর্ণ: ক্ষ, ক্ষ্ম, জ্ঞ, ঞ্জ, ঞ্চ, হ্ম, ত্ত, ত্র, দ্দ, দ্ধ, ব্দ, শ্র, স্ত্র, ন্দ্র, ষ্ণ, ষ্ট, ষ্ঠ, ণ্ড, ন্ড, ন্ত, ন্দ, ন্ন, ম্প, ম্ব, ম্ম, স্ত, স্ব, ল্ল).
   - English prefix transliteration: "MD." -> "মোঃ", "MST." -> "মোছাঃ", "MOSA." -> "মোসাঃ", "LATE" -> "মৃত".
4. Return strictly ONE valid JSON object containing ONLY these keys: ${missingTargets.join(', ')}.
Source fields (READ-ONLY):
${JSON.stringify(sourceOnly)}`;
        }

        function applyWorkerBilingualCompletion(partialData, completed, addCost, tagKey) {
          const out = { ...partialData };
          const fieldSources = (out.field_sources && typeof out.field_sources === 'object') ? { ...out.field_sources } : {};
          // Strictly allow transliteration ONLY when the paired source-language field already exists from Vision OCR
          for (const [baseKey, bnK, enK] of [
            ['name', 'name_bn', 'name_en'],
            ['father_name', 'father_name_bn', 'father_name_en'],
            ['mother_name', 'mother_name_bn', 'mother_name_en'],
            ['spouse_name', 'spouse_name_bn', 'spouse_name_en']
          ]) {
            const curBn = cleanOcrFieldText(out[bnK] || '');
            const curEn = normalizeDigits(cleanOcrFieldText(out[enK] || ''));
            if (curEn && !hasBengaliScript(curEn)) out[enK] = curEn;
            const candEn = cleanOcrFieldText(completed[enK] || '');
            const candBn = cleanOcrFieldText(completed[bnK] || '');
            const prev = fieldSources[baseKey] || {};
            const entry = {
              bn_source: prev.bn_source || (curBn && hasBengaliScript(curBn) ? 'ocr' : null),
              en_source: prev.en_source || (curEn && !hasBengaliScript(curEn) ? 'ocr' : null)
            };
            if (curBn && hasBengaliScript(curBn) && (!curEn || hasBengaliScript(curEn)) && candEn && !hasBengaliScript(candEn)) {
              out[enK] = normalizeDigits(candEn).toUpperCase();
              entry.en_source = 'generated';
            }
            if (curEn && !hasBengaliScript(curEn) && (!curBn || !hasBengaliScript(curBn)) && candBn && hasBengaliScript(candBn)) {
              out[bnK] = candBn;
              entry.bn_source = 'generated';
            }
            fieldSources[baseKey] = entry;
          }
          out.field_sources = fieldSources;
          if (addCost) {
            if (out.ocr_usage) {
              out.ocr_usage = {
                ...out.ocr_usage,
                inputTokens: (out.ocr_usage.inputTokens || 0) + (addCost.inputTokens || 0),
                outputTokens: (out.ocr_usage.outputTokens || 0) + (addCost.outputTokens || 0),
                totalTokens: (out.ocr_usage.totalTokens || 0) + (addCost.totalTokens || 0),
                costUsd: Number(((out.ocr_usage.costUsd || 0) + (addCost.costUsd || 0)).toFixed(7)),
                costBdt: Number(((out.ocr_usage.costBdt || 0) + (addCost.costBdt || 0)).toFixed(4))
              };
            } else {
              out.ocr_usage = addCost;
            }
          }
          out[tagKey] = true;
          return out;
        }

        async function completeWorkerBilingualWithGemini(partialData) {
          if (!gKey || !partialData || gemCompletionAlreadyRan || !needsIntelligentCompletion(partialData)) return partialData;
          if (ocrDeadlineMs - Date.now() <= 2000) return partialData;
          gemCompletionAlreadyRan = true;
          const compPrompt = buildWorkerBilingualPrompt(partialData);
          if (!compPrompt) return partialData;
          const compModels = Array.from(new Set(['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it', 'gemini-3-flash-preview', prefGemModel || DEFAULT_GEMINI_MODEL])).filter(Boolean);
          for (const model of compModels) {
            const remainingMs = ocrDeadlineMs - Date.now();
            if (remainingMs <= 1500) break;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), Math.min(16000, remainingMs));
            try {
              const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gKey },
                body: JSON.stringify({
                  contents: [{ parts: [{ text: compPrompt }] }],
                  generationConfig: { response_mime_type: 'application/json' }
                }),
                signal: controller.signal
              });
              clearTimeout(timer);
              if (!res.ok) {
                if (res.status === 401 || res.status === 403) break;
                continue;
              }
              const j = await res.json().catch(() => ({}));
              const txt = extractTextFromGemini(j);
              if (!txt) continue;
              const completed = parseOcrJsonText(txt);
              const addCost = j?.usageMetadata ? computeScanUsageAndCost(model, j) : null;
              const out = applyWorkerBilingualCompletion(partialData, completed, addCost, 'gemini_bilingual_completed');
              out.gemini_bilingual_completed = model;
              return out;
            } catch (_) { clearTimeout(timer); }
          }
          return partialData;
        }

        function extractWorkerDeepSeekText(dsJson) {
          const msg = dsJson?.choices?.[0]?.message || {};
          let content = '';
          if (typeof msg.content === 'string') {
            content = msg.content;
          } else if (Array.isArray(msg.content)) {
            content = msg.content.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('\n');
          }
          content = String(content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          if (content) return content;

          const reasoning = typeof msg.reasoning_content === 'string'
            ? msg.reasoning_content
            : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
          if (reasoning) {
            const hasOcrKey = (obj) => obj && typeof obj === 'object' && !Array.isArray(obj) && [
              'doc_type', 'doc_number', 'nid_number', 'birth_reg_no',
              'name_bn', 'name_en', 'dob', 'father_name_bn', 'mother_name_bn'
            ].some(k => obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '');

            const fences = [...reasoning.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)];
            for (let i = fences.length - 1; i >= 0; i--) {
              try {
                const cand = JSON.parse(fences[i][1].trim());
                if (hasOcrKey(cand)) return JSON.stringify(cand);
              } catch (_) {}
            }
            const endIdx = reasoning.lastIndexOf('}');
            if (endIdx !== -1) {
              let searchFrom = endIdx;
              for (let depth = 0; depth < 12 && searchFrom >= 0; depth++) {
                const startIdx = reasoning.lastIndexOf('{', searchFrom);
                if (startIdx === -1) break;
                try {
                  const cand = JSON.parse(reasoning.slice(startIdx, endIdx + 1));
                  if (hasOcrKey(cand)) return JSON.stringify(cand);
                } catch (_) {}
                searchFrom = startIdx - 1;
              }
            }
          }
          return '';
        }

        async function completeWorkerBanglaWithDeepSeek(partialData, preferredModel = 'deepseek-flash') {
          if (!dKey || !partialData || dsCompletionAlreadyRan || partialData._dsCompletionDone || !needsIntelligentCompletion(partialData)) return partialData;
          if (ocrDeadlineMs - Date.now() <= 2000) return partialData;
          dsCompletionAlreadyRan = true;
          partialData._dsCompletionDone = true;
          const models = preferredModel === 'deepseek-chat'
            ? ['deepseek-chat', 'deepseek-flash']
            : ['deepseek-flash', 'deepseek-chat'];
          const compPrompt = buildWorkerBilingualPrompt(partialData);
          if (!compPrompt) return partialData;
          const dsBase = (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
          const attemptModes = [
            { disableThinking: true, useJsonMode: true, maxTokens: 2048 },
            { disableThinking: false, useJsonMode: false, maxTokens: 4096 }
          ];
          for (const model of models) {
            for (const cfg of attemptModes) {
              const remainingMs = ocrDeadlineMs - Date.now();
              if (remainingMs <= 1500) return partialData;
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), Math.min(14000, remainingMs));
              try {
                const payload = {
                  model,
                  temperature: 0,
                  messages: [
                    { role: 'system', content: 'You are a high-precision bilingual (Bangla & English) phonetic transliteration assistant for Bangladeshi identity documents. Fill ONLY the requested missing target-language keys using accurate Bangla letters, digits, and juktoborno (যুক্তবর্ণ) phonetic transliteration (never literal meaning translation). Never alter existing values or invent empty pairs. Output strictly one valid JSON object.' },
                    { role: 'user', content: compPrompt }
                  ],
                  max_tokens: cfg.maxTokens
                };
                if (cfg.disableThinking) payload.thinking = { type: 'disabled' };
                if (cfg.useJsonMode) payload.response_format = { type: 'json_object' };
                const res = await fetch(`${dsBase}/chat/completions`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${dKey}` },
                  body: JSON.stringify(payload),
                  signal: controller.signal
                });
                clearTimeout(timer);
                if (!res.ok) {
                  if (res.status === 401 || res.status === 402 || res.status === 403) return partialData;
                  continue;
                }
                const j = await res.json().catch(() => ({}));
                const txt = extractWorkerDeepSeekText(j);
                if (!txt) continue;
                const completed = parseOcrJsonText(txt);
                const addCost = j?.usage ? computeScanUsageAndCost(model, j) : null;
                const out = applyWorkerBilingualCompletion(partialData, completed, addCost, 'deepseek_en_completed');
                out.deepseek_en_completed = model;
                out._dsCompletionDone = true;
                return out;
              } catch (_) { clearTimeout(timer); }
            }
          }
          return partialData;
        }

        async function runWorkerDeepSeek() {
          if (/pdf/i.test(String(mimeType || ''))) {
            const err = new Error('DeepSeek Vision সরাসরি PDF ফাইল সাপোর্ট করে না (JPEG/PNG প্রয়োজন)।');
            err.isVisionUnsupported = true;
            err.statusCode = 400;
            throw err;
          }
          const modelsToTry = ['deepseek-flash'];
          let lastErr = 'DeepSeek থেকে কোনো উত্তর পাওয়া যায়নি।';
          const dsBase = (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
          const attemptConfigs = [
            { disableThinking: true, useJsonMode: true, maxTokens: 4096, timeoutMs: 35000 },
            { disableThinking: true, useJsonMode: false, maxTokens: 4096, timeoutMs: 35000 },
            { disableThinking: false, useJsonMode: false, maxTokens: 8192, timeoutMs: 45000 }
          ];
          const calc429Backoff = (res, retryIdx) => typeof parseRetryAfterMs === 'function'
            ? parseRetryAfterMs(res, retryIdx, 6000)
            : { delayMs: Math.min(6000, 600 * Math.pow(2, retryIdx) + Math.floor(Math.random() * 250)), rawMs: 600 * Math.pow(2, retryIdx), fromHeader: false };
          for (const model of modelsToTry) {
            for (const cfg of attemptConfigs) {
              let shouldBreakModel = false;
              for (let retry429 = 0; retry429 < 3; retry429++) {
                const remainingMs = ocrDeadlineMs - Date.now();
                if (remainingMs <= 1500) {
                  lastErr = `${model}: DeepSeek OCR সময়সীমা অতিক্রম করেছে`;
                  shouldBreakModel = true;
                  break;
                }
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, remainingMs));
                try {
                  const payload = {
                    model,
                    messages: [
                      {
                        role: 'system',
                        content: 'You are a deterministic Bangladeshi document OCR specialist for Smart NID cards (10 digits), Classic Laminated NID cards (13/17 digits), Old Manual Birth Certificates (ফরম-৩), and New Online Digital BDRIS Birth Certificates (17-digit BRN starting with YYYY). Output 100% document-verbatim Bangla (NFC, ড়/ঢ়/য়, আ never অা, strictly Visarga "মোঃ ", "মোছাঃ ", "মোসাঃ ", "আঃ " — NEVER "মো:", "মোছা:", or "মোং", exact যুক্তবর্ণ) and English. Ignore stamps, seals, watermarks, signatures, dotted lines, and nationality labels ("বাংলাদেশী"/"BANGLADESHI"). Put "স্বামী:" strictly in "spouse_name_bn" (never father_name_bn), keep registration_date separate from dob (DD/MM/YYYY ASCII), and keep father_nid/mother_nid separate from doc_number. If blurry or unreadable, return "" with "confidence": "low" and "needs_review": true — NEVER guess. Output strictly one valid JSON object.'
                      },
                      {
                        role: 'user',
                        content: [
                          { type: 'text', text: promptText },
                          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${rawBase64}` } }
                        ]
                      }
                    ],
                    temperature: 0,
                    max_tokens: cfg.maxTokens
                  };
                  if (cfg.disableThinking) payload.thinking = { type: 'disabled' };
                  if (cfg.useJsonMode) payload.response_format = { type: 'json_object' };
                  const dsReqStartedMs = Date.now();
                  const dsRes = await fetch(`${dsBase}/chat/completions`, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'Authorization': `Bearer ${dKey}`
                    },
                    body: JSON.stringify(payload),
                    signal: controller.signal
                  });
                  clearTimeout(timer);
                  const dsJson = await dsRes.json().catch(() => ({}));
                  if (!dsRes.ok) {
                    const msg = dsJson?.error?.message || dsJson?.message || `HTTP ${dsRes.status}`;
                    if (dsRes.status === 401 || dsRes.status === 403) {
                      if (rotateDeepSeekKey(300000)) continue;
                      const err = new Error('DeepSeek API Key সঠিক নয় বা অনুমতি নেই (platform.deepseek.com থেকে সঠিক sk-... কী দিন)।');
                      err.statusCode = dsRes.status === 401 ? 400 : 403;
                      err.isAuthError = true;
                      throw err;
                    }
                    if (dsRes.status === 402) {
                      if (rotateDeepSeekKey(300000)) continue;
                      const err = new Error('DeepSeek অ্যাকাউন্টে ব্যালেন্স শেষ।');
                      err.statusCode = 402;
                      throw err;
                    }
                    if (dsRes.status === 429 || dsRes.status === 503) {
                      recordAiProviderOutcome('deepseek', false, Date.now() - dsReqStartedMs);
                      if (rotateDeepSeekKey(60000)) continue;
                      if (dsRes.status === 429 && retry429 < 2) {
                        const { delayMs, rawMs } = calc429Backoff(dsRes, retry429);
                        const remBudget = ocrDeadlineMs - Date.now();
                        if (rawMs <= 8000 && delayMs + 1500 <= remBudget) {
                          await new Promise((r) => setTimeout(r, delayMs));
                          continue;
                        }
                      }
                    }
                    lastErr = `${model}: DeepSeek Error (${dsRes.status}): ${msg}`;
                    if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|unsupported\s*model/i.test(msg) && !/thinking|reasoning|response_format/i.test(msg)) {
                      shouldBreakModel = true;
                    }
                    break;
                  }
                  const outText = extractWorkerDeepSeekText(dsJson);
                  if (!outText) {
                    lastErr = `${model}: DeepSeek থেকে কোনো উত্তর পাওয়া যায়নি।`;
                    break;
                  }
                  let p = parseOcrJsonText(outText);
                  const hasAnyField = p && [
                    'name_bn', 'name_en', 'doc_number', 'nid_number', 'birth_reg_no', 'dob', 'father_name_bn', 'mother_name_bn'
                  ].some(k => String(p[k] || '').trim() !== '');
                  if (!p || (!hasAnyField && !/\{[\s\S]*\}/.test(outText))) {
                    lastErr = `${model}: DeepSeek থেকে বৈধ ডকুমেন্ট তথ্য পাওয়া যায়নি।`;
                    break;
                  }
                  p.ocr_model_used = `${model} (api.deepseek.com)`;
                  p.ocr_usage = computeScanUsageAndCost(model, dsJson);
                  recordAiProviderOutcome('deepseek', true, Date.now() - dsReqStartedMs);
                  return p;
                } catch (e) {
                  clearTimeout(timer);
                  if (e.isAuthError || e.statusCode === 400 || e.statusCode === 401 || e.statusCode === 402 || e.statusCode === 403) throw e;
                  lastErr = e.name === 'AbortError' ? `${model}: DeepSeek Timeout` : `${model}: ${e.message}`;
                  break;
                }
              }
              if (shouldBreakModel || ocrDeadlineMs - Date.now() <= 1500) break;
            }
          }
          const finalErr = new Error(lastErr);
          if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|unsupported\s*model/i.test(lastErr)) {
            finalErr.isVisionUnsupported = true;
            finalErr.statusCode = 400;
          }
          throw finalErr;
        }

        function throwCombinedOcrError(errs, lastStatusCode) {
          const err = new Error(errs.join(' | '));
          if (lastStatusCode && [400, 401, 402, 403].includes(lastStatusCode)) {
            err.statusCode = lastStatusCode;
          }
          throw err;
        }

        let parsed = null;
        if (aiProvider === 'deepseek') {
          try {
            parsed = await runWorkerDeepSeek();
          } catch (dsErr) {
            const isAuthOrBal = dsErr.isAuthError || (!dsErr.isVisionUnsupported && dsErr.statusCode === 400) || dsErr.statusCode === 401 || dsErr.statusCode === 402 || dsErr.statusCode === 403 || /Key সঠিক নয়|ব্যালেন্স শেষ/i.test(dsErr.message || '');
            if (gKey && !isAuthOrBal) {
              const gRes = await runWorkerGemini('preferred', docType === 'birth_certificate');
              parsed = gRes;
              parsed.ocr_model_used = `${gRes.ocr_model_used || 'gemini'} -> ${prefDsModel || 'deepseek-flash'}`;
            } else if (dsErr.isVisionUnsupported) {
              const err = new Error(`DeepSeek API সরাসরি ইমেজ OCR (image_url) সাপোর্ট করে না — অনুগ্রহ করে Gemini API Key যুক্ত করুন, তাহলে Gemini ছবি পড়ে DeepSeek-এর বুদ্ধিমত্তায় সম্পূর্ণ বাংলা ও ইংরেজি JSON তৈরি করবে। (${dsErr.message})`);
              err.statusCode = 400;
              throw err;
            } else {
              throw dsErr;
            }
          }
        } else if (aiProvider === 'gemini_free') {
          const primaryFree = await runWorkerGemini('free_ocr', false);
          if (!needsWorkerEscalation(primaryFree)) {
            parsed = primaryFree;
          } else {
            try {
              const escFree = await runWorkerGemini('free_escalate', true);
              parsed = mergeWorkerOcrResults(primaryFree, escFree);
            } catch (_) {
              parsed = primaryFree;
            }
          }
        } else if (aiProvider === 'gemini_lite') {
          parsed = await runWorkerGemini('lite_only', false);
        } else if (aiProvider === 'gemini') {
          parsed = await runWorkerGemini('preferred', docType === 'birth_certificate');
        } else if (
          ((keySlot === 'deepseek' && dKey && !(gKey && isAiProviderDegraded('deepseek') && !isAiProviderDegraded('gemini')))
            || (aiProvider !== 'gemini_lite' && aiProvider !== 'gemini_free' && dKey && gKey && isAiProviderDegraded('gemini') && !isAiProviderDegraded('deepseek')))
        ) {
          const errs = [];
          let errStatus = 0;
          const isPdfInput = /pdf/i.test(String(mimeType || ''));
          if (isPdfInput && gKey) {
            try {
              const gPdfRes = await runWorkerGemini(docType === 'birth_certificate' ? 'flash38_only' : 'preferred', docType === 'birth_certificate');
              parsed = gPdfRes;
              parsed.ocr_model_used = `${gPdfRes.ocr_model_used || 'gemini'} -> ${prefDsModel || 'deepseek-flash'}`;
            } catch (e) {
              if (e.statusCode) errStatus = e.statusCode;
              errs.push(e.message);
            }
          } else {
            try {
              const dsRes = await runWorkerDeepSeek();
              if (aiProvider === 'deepseek' || !needsWorkerEscalation(dsRes) || !gKey) {
                parsed = dsRes;
              } else {
                try {
                  const escProfile = docType === 'birth_certificate' ? 'flash38_only' : 'preferred';
                  const escRes = await runWorkerGemini(escProfile, true);
                  parsed = mergeWorkerOcrResults(dsRes, escRes);
                } catch (_) { parsed = dsRes; }
              }
            } catch (e) {
              if ((e.isAuthError || e.statusCode === 400 || e.statusCode === 402 || e.statusCode === 403) && !gKey) throw e;
              if (e.statusCode) errStatus = e.statusCode;
              errs.push(e.message);
            }
            if (!parsed && gKey) {
              try {
                parsed = await runWorkerGemini(docType === 'birth_certificate' ? 'flash38_only' : 'preferred', docType === 'birth_certificate');
              } catch (e) {
                if (e.statusCode) errStatus = e.statusCode;
                errs.push(e.message);
              }
            }
          }
          if (!parsed) throwCombinedOcrError(errs, errStatus);
        } else if (aiProvider === 'economy') {
          const errs = [];
          let errStatus = 0;
          if (gKey) {
            try {
              const isFlagship = prefGemModel === 'gemini-3.8-flash' || prefGemModel === 'gemini-4-argon';
              const firstProfile = isFlagship ? 'preferred' : 'lite_only';
              const primaryRes = await runWorkerGemini(firstProfile, false);
              if (!needsWorkerEscalation(primaryRes) || isFlagship) {
                parsed = primaryRes;
              } else {
                try {
                  const escRes = await runWorkerGemini('flash38_only', true);
                  parsed = mergeWorkerOcrResults(primaryRes, escRes);
                } catch (_) {
                  if (dKey) {
                    try {
                      const dsEsc = await runWorkerDeepSeek();
                      parsed = mergeWorkerOcrResults(primaryRes, dsEsc);
                    } catch (__) {}
                  }
                  if (!parsed) parsed = primaryRes;
                }
              }
            } catch (e) {
              if ((e.isAuthError || e.statusCode === 400 || e.statusCode === 403) && !dKey) throw e;
              if (e.statusCode) errStatus = e.statusCode;
              errs.push(e.message);
            }
          }
          if (!parsed && dKey) {
            try { parsed = await runWorkerDeepSeek(); }
            catch (e) {
              if (e.statusCode) errStatus = e.statusCode;
              errs.push(e.message);
            }
          }
          if (!parsed) throwCombinedOcrError(errs, errStatus);
        } else {
          const errs = [];
          let errStatus = 0;
          if (gKey) {
            try {
              parsed = await runWorkerGemini('accurate', docType === 'birth_certificate');
            }
            catch (e) {
              if ((e.isAuthError || e.statusCode === 400 || e.statusCode === 403) && !dKey) throw e;
              if (e.statusCode) errStatus = e.statusCode;
              errs.push(e.message);
            }
          }
          if (!parsed && dKey) {
            try { parsed = await runWorkerDeepSeek(); }
            catch (e) {
              if (e.statusCode) errStatus = e.statusCode;
              errs.push(e.message);
            }
          }
          if (!parsed) throwCombinedOcrError(errs, errStatus);
        }

        if (dKey && (keySlot === 'deepseek' || aiProvider === 'deepseek' || !gKey) && needsIntelligentCompletion(parsed)) {
          parsed = await completeWorkerBanglaWithDeepSeek(parsed, prefDsModel);
        }
        if (gKey && needsIntelligentCompletion(parsed)) {
          parsed = await completeWorkerBilingualWithGemini(parsed);
        }
        if (dKey && !dsCompletionAlreadyRan && needsIntelligentCompletion(parsed)) {
          parsed = await completeWorkerBanglaWithDeepSeek(parsed, prefDsModel);
        }
        if (parsed && '_dsCompletionDone' in parsed) delete parsed._dsCompletionDone;
        validateAndNormalizeOcrData(parsed, body);
        if (ocrDedupKey && !parsed.needs_review) {
          setCachedOcrResult(ocrDedupKey, parsed);
        }
        const syncPromise = syncWorkerToR2(parsed, { ...body, roomCode: ocrRoom, room: ocrRoom }, env);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(syncPromise);
        return Response.json({ success: true, data: parsed }, {
          headers: { ...CORS_HEADERS, 'X-FC-Cache': 'MISS', 'X-FC-AI-Key-Pool': `g:${geminiKeyPool.length},d:${deepseekKeyPool.length}` }
        });
      } catch (err) {
        const logPromise = logWorkerErrorToR2({
          source: 'cloudflare-worker',
          level: 'error',
          stage: 'api-extract-nid',
          message: err.message || 'Worker OCR error'
        }, env);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(logPromise);
        return Response.json({ success: false, error: err.message }, { status: err.statusCode || 500, headers: CORS_HEADERS });
      }
    }

    // Edge API: Real-Time Server-Sent Events Stream (/api/events -> SSE Delta Push)
    if (path === '/api/events' && request.method === 'GET') {
      const SSE_HEADERS = {
        ...CORS_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform, must-revalidate',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      };
      const room = authIsAdmin
        ? normalizeWorkerRoomCode(url.searchParams.get('room'))
        : authRoom;
      const lastEventHdr = Number(request.headers.get('last-event-id') || 0);
      const initialSince = Math.max(Number(url.searchParams.get('since') || 0), Number.isFinite(lastEventHdr) ? lastEventHdr : 0);
      const peerId = sanitizeWorkerPeerId(url.searchParams.get('peerId') || '');
      const peerName = String(url.searchParams.get('peerName') || 'ডিভাইস').slice(0, 50);
      const peerClient = String(url.searchParams.get('peerClient') || 'web').slice(0, 24);
      const onceOnly = url.searchParams.get('once') === '1';

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const sendRaw = (txt) => {
            try { controller.enqueue(encoder.encode(txt)); } catch (_) {}
          };
          try {
            let cursorTs = initialSince;
            let lastSentSig = '';
            let idleTicks = 0;
            const maxTicks = onceOnly ? 1 : 18;

            for (let tick = 0; tick < maxTicks; tick++) {
              if (request.signal && request.signal.aborted) break;
              const nowMs = Date.now();
              const [state, remoteCfg] = await Promise.all([
                r2ReadJson(env, roomStateKey(room), () => defaultRoomState(room)).catch(() => defaultRoomState(room)),
                readAdminRemoteConfig(env)
              ]);
              const meta = formatWorkerRoomMeta(room, state?.meta || {});
              meta.config_ver = Number(remoteCfg?.configVer || 1);
              meta.remoteConfig = remoteCfg;
              const clearedAtMs = meta.cleared_at_ms;
              if (clearedAtMs > cursorTs) cursorTs = clearedAtMs;

              const sig = `${meta.sync_seq}|${meta.last_msg_id}|${meta.cleared_at_ms}|${meta.apps_ver}|${meta.houses_ver}|${meta.timers_ver}|${meta.collectors_ver}|${meta.config_ver}`;
              if (tick === 0 || sig !== lastSentSig) {
                idleTicks = 0;
                const peers = (tick === 0 && peerId)
                  ? await touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs, env, state?.peers || {})
                  : await readWorkerRoomPeersList(room, nowMs, env, state?.peers || {});
                const rawMsgs = Array.isArray(state?.messages) ? state.messages : [];
                const messages = rawMsgs
                  .map((m) => normalizeWorkerRoomMsg(m, room))
                  .filter((m) => m.ts > clearedAtMs && (cursorTs <= 0 || m.ts > cursorTs))
                  .sort((a, b) => a.ts - b.ts);
                if (messages.length > 0) {
                  cursorTs = Math.max(cursorTs, messages[messages.length - 1].ts);
                } else if (meta.last_msg_ts > cursorTs) {
                  cursorTs = meta.last_msg_ts;
                }
                lastSentSig = sig;
                const frameData = JSON.stringify({
                  success: true,
                  room,
                  meta,
                  peers,
                  messages,
                  serverTime: nowMs
                });
                sendRaw(`id: ${cursorTs || nowMs}\nevent: sync\ndata: ${frameData}\n\n`);
              } else {
                idleTicks += 1;
                if (tick % 4 === 0) sendRaw(`: keepalive ${nowMs}\n\n`);
              }

              if (onceOnly || tick === maxTicks - 1) {
                if (!onceOnly) {
                  sendRaw(`event: reconnect\ndata: ${JSON.stringify({ reason: 'cycle_end', cursorTs: cursorTs || nowMs })}\n\n`);
                }
                break;
              }
              // Adaptive idle backoff: 6s active -> 12s after 3 idle ticks -> 18s after 6 idle ticks (stretches idle cycle to ~4 min)
              const nextWaitMs = idleTicks < 3 ? 6000 : (idleTicks < 6 ? 12000 : 18000);
              await new Promise((r) => setTimeout(r, nextWaitMs));
            }
          } catch (err) {
            sendRaw(`event: error\ndata: ${JSON.stringify({ error: err?.message || 'sse_error' })}\n\n`);
          } finally {
            try { controller.close(); } catch (_) {}
          }
        }
      });
      return new Response(stream, { headers: SSE_HEADERS });
    }

    // Edge API: Cross-Device Room Messaging & Data Sharing (/api/room-messages -> Cloudflare R2 CAS)
    if (path === '/api/room-messages') {
      const ROOM_RESP_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache'
      };
      try {
        if (request.method === 'GET') {
          const room = authIsAdmin
            ? normalizeWorkerRoomCode(url.searchParams.get('room'))
            : authRoom;
          const since = Number(url.searchParams.get('since') || 0);
          const metaOnly = url.searchParams.get('metaOnly') === '1';
          const peerId = sanitizeWorkerPeerId(url.searchParams.get('peerId') || '');
          const peerName = String(url.searchParams.get('peerName') || 'ডিভাইস').slice(0, 50);
          const peerClient = String(url.searchParams.get('peerClient') || 'web').slice(0, 24);
          const nowMs = Date.now();

          const [state, remoteCfg] = await Promise.all([
            r2ReadJson(env, roomStateKey(room), () => defaultRoomState(room)),
            readAdminRemoteConfig(env)
          ]);
          const meta = formatWorkerRoomMeta(room, state?.meta || {});
          meta.config_ver = Number(remoteCfg?.configVer || 1);
          meta.remoteConfig = remoteCfg;
          const clearedAtMs = meta.cleared_at_ms;
          const peers = peerId
            ? await touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs, env, state?.peers || {})
            : await readWorkerRoomPeersList(room, nowMs, env, state?.peers || {});
          if (metaOnly) {
            const metaEtag = makeWeakEtag('rm-meta', [room, meta.sync_seq, meta.last_msg_id, meta.cleared_at_ms, meta.apps_ver, meta.houses_ver, meta.config_ver, peers.length]);
            const notMod = checkConditionalNotModified(request, metaEtag, ROOM_RESP_HEADERS);
            if (notMod) return notMod;
            return Response.json({ success: true, room, meta, peers, serverTime: nowMs }, { headers: { ...ROOM_RESP_HEADERS, ETag: metaEtag } });
          }
          const rawMsgs = Array.isArray(state?.messages) ? state.messages : [];
          const messages = rawMsgs
            .map((m) => normalizeWorkerRoomMsg(m, room))
            .filter((m) => m.ts > clearedAtMs && (since <= 0 || m.ts > since))
            .sort((a, b) => a.ts - b.ts);
          const msgEtag = makeWeakEtag('rm', [room, since, meta.sync_seq, meta.last_msg_id, meta.cleared_at_ms, meta.config_ver, messages.length, peers.length]);
          const notMod = checkConditionalNotModified(request, msgEtag, ROOM_RESP_HEADERS);
          if (notMod) return notMod;
          return Response.json({ success: true, room, meta, peers, messages, serverTime: nowMs }, { headers: { ...ROOM_RESP_HEADERS, ETag: msgEtag } });
        }

        if (request.method === 'POST') {
          if (authMethod !== 'local_dev') {
            const nowRm = Date.now();
            const ipHashRm = await hashWorkerDeviceSessionToken(String(request.headers.get('CF-Connecting-IP') || authRoom || 'unknown'));
            const rateRm = await r2UpdateJsonWithCas(env, `security/rate/room_msg/${ipHashRm}.json`, () => ({ windowStartMs: nowRm, count: 0 }), (cur) => {
              const ws = Number(cur?.windowStartMs || 0);
              const cnt = nowRm - ws >= 5 * 60 * 1000 ? 0 : Number(cur?.count || 0);
              if (cnt >= 120) return { abort: true, result: { limited: true } };
              return { data: { windowStartMs: cnt ? ws : nowRm, count: cnt + 1 }, result: { limited: false } };
            }).catch(() => ({ limited: false }));
            if (rateRm?.limited) {
              return Response.json({ success: false, error: 'অতিরিক্ত বার্তা পাঠানো হয়েছে — কিছুক্ষণ পরে চেষ্টা করুন।' }, { status: 429, headers: { ...ROOM_RESP_HEADERS, 'Retry-After': '300' } });
            }
          }
          const body = await request.json();
          const requestedRoom = body.room || url.searchParams.get('room');
          if (!authIsAdmin && requestedRoom && normalizeWorkerRoomCode(requestedRoom) !== authRoom) {
            return Response.json({ success: false, error: 'এই রুমের বার্তার অনুমতি নেই।' }, { status: 403, headers: ROOM_RESP_HEADERS });
          }
          const room = authIsAdmin ? normalizeWorkerRoomCode(requestedRoom) : authRoom;
          const nowMs = Date.now();
          const peerId = sanitizeWorkerPeerId(body.peerId || body.senderId || '');
          const peerName = clampUtf8String(String(body.peerName || body.senderName || 'ডিভাইস').slice(0, 50), 140);
          const peerClient = String(body.peerClient || body.senderClient || 'web').slice(0, 24);

          if (body.type === 'presence' || body.presenceOnly) {
            const state = await r2ReadJson(env, roomStateKey(room), () => defaultRoomState(room));
            const meta = formatWorkerRoomMeta(room, state?.meta || {});
            const peers = peerId
              ? await touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs, env, state?.peers || {})
              : await readWorkerRoomPeersList(room, nowMs, env, state?.peers || {});
            return Response.json({ success: true, room, presence: true, meta, peers, serverTime: nowMs }, { headers: ROOM_RESP_HEADERS });
          }

          const sanitizedRoomBody = { ...body, room };
          if (!authIsAdmin) {
            const rawType = String(sanitizedRoomBody.type || '').trim();
            if (rawType === 'remote_config_updated' || rawType === 'collector_access') {
              sanitizedRoomBody.type = 'text';
            }
            if (sanitizedRoomBody.payload && typeof sanitizedRoomBody.payload === 'object' && sanitizedRoomBody.payload.adminBroadcast) {
              sanitizedRoomBody.payload = { ...sanitizedRoomBody.payload, adminBroadcast: false };
            }
          }
          const msg = normalizeWorkerRoomMsg(sanitizedRoomBody, room, { useServerTs: true, authoritativeTs: nowMs });
          const preview = clampUtf8String((msg.text || (msg.type === 'nid_data' ? (msg.payload?.name_bn || msg.payload?.doc_number || 'NID ডেটা') : 'বার্তা')).slice(0, 120), 340);
          const savedState = await r2UpdateJsonWithCas(env, roomStateKey(msg.room), () => defaultRoomState(msg.room), (state) => {
            const next = state && typeof state === 'object' ? { ...defaultRoomState(msg.room), ...state } : defaultRoomState(msg.room);
            const curMsgs = Array.isArray(next.messages) ? next.messages : [];
            if (curMsgs.some((m) => m && m.id === msg.id)) {
              return { abort: true, result: next };
            }
            const msgs = curMsgs.slice();
            msgs.push(msg);
            next.messages = compactWorkerRoomMessages(msgs);
            const prevMeta = next.meta || {};
            const verUpdates = {};
            if (msg.type === 'application_queued' || msg.type === 'application_status' || msg.type === 'collector_access') verUpdates.apps_ver = nowMs;
            if (msg.type === 'survey_house_saved') verUpdates.houses_ver = nowMs;
            if (msg.type === 'survey_timer_ended') verUpdates.timers_ver = nowMs;
            if (!WORKER_SILENT_SIGNAL_TYPES.has(msg.type)) verUpdates.chat_ver = nowMs;
            next.meta = {
              ...defaultRoomMeta(msg.room),
              ...prevMeta,
              ...verUpdates,
              room: msg.room,
              last_msg_id: msg.id,
              last_msg_ts: Math.max(nowMs, Number(prevMeta.last_msg_ts || 0)),
              last_sender: msg.senderName || '',
              last_preview: preview,
              cleared_at_ms: Number(prevMeta.cleared_at_ms || 0),
              sync_seq: (Number(prevMeta.sync_seq) || 0) + 1,
              updated_at: new Date(nowMs).toISOString()
            };
            return { data: next, result: next };
          }, 8);
          const peers = peerId
            ? await touchWorkerRoomPeer(msg.room, peerId, peerName, peerClient, nowMs, env, savedState?.peers || {})
            : await readWorkerRoomPeersList(msg.room, nowMs, env, savedState?.peers || {});
          const meta = formatWorkerRoomMeta(msg.room, savedState?.meta || {});
          return Response.json({ success: true, room: msg.room, message: msg, meta, peers, serverTime: nowMs }, { headers: ROOM_RESP_HEADERS });
        }

        if (request.method === 'DELETE') {
          if (!authIsAdmin && authMethod !== 'collector_token' && authMethod !== 'local_dev') {
            return Response.json({ success: false, error: 'রুমের চ্যাট মুছতে কোঅর্ডিনেটর বা অ্যাডমিন অনুমতি প্রয়োজন।' }, { status: 403, headers: ROOM_RESP_HEADERS });
          }
          const requestedRoom = url.searchParams.get('room');
          if (!authIsAdmin && requestedRoom && normalizeWorkerRoomCode(requestedRoom) !== authRoom) {
            return Response.json({ success: false, error: 'এই রুমের বার্তা মুছতে অনুমতি নেই।' }, { status: 403, headers: ROOM_RESP_HEADERS });
          }
          const room = authIsAdmin ? normalizeWorkerRoomCode(requestedRoom) : authRoom;
          const clearedAt = Date.now();
          await r2UpdateJsonWithCas(env, roomStateKey(room), () => defaultRoomState(room), (state) => {
            const next = state && typeof state === 'object' ? { ...defaultRoomState(room), ...state } : defaultRoomState(room);
            const prevMeta = next.meta || {};
            next.messages = [];
            next.meta = {
              ...defaultRoomMeta(room),
              ...prevMeta,
              room,
              last_msg_id: '',
              last_msg_ts: clearedAt,
              chat_ver: clearedAt,
              cleared_at_ms: clearedAt,
              sync_seq: (Number(prevMeta.sync_seq) || 0) + 1,
              updated_at: new Date(clearedAt).toISOString()
            };
            return { data: next, result: next };
          }, 8);
          return Response.json({ success: true, room, cleared: true, clearedAt, serverTime: clearedAt }, { headers: ROOM_RESP_HEADERS });
        }
      } catch (err) {
        return Response.json({ success: false, error: err.message }, { status: err.statusCode || 500, headers: ROOM_RESP_HEADERS });
      }
    }

    if (path === '/api/error-logs') {
      const LOG_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      };
      if (request.method === 'POST') {
        try {
          const entry = await request.json().catch(() => ({}));
          await logWorkerErrorToR2({ ...entry, source: entry.source || 'client-telemetry' }, env);
          return Response.json({ success: true }, { headers: LOG_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 500, headers: LOG_HEADERS });
        }
      }
      if (request.method === 'GET') {
        try {
          const rec = await r2ReadJson(env, R2_LOGS_RECENT_KEY, () => ({ logs: [] }));
          const logs = (Array.isArray(rec?.logs) ? rec.logs : [])
            .slice()
            .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
          return Response.json({ success: true, logs: logs.slice(0, 50) }, { headers: LOG_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message, logs: [] }, { status: 500, headers: LOG_HEADERS });
        }
      }
    }

    // Survey Timer API (detect, store, and fetch per-survey durations in Cloudflare R2)
    if (path === '/api/survey-timer') {
      const TIMER_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      };
      const fmtShort = (totalSec = 0) => {
        const sec = Math.max(0, Math.round(Number(totalSec) || 0));
        const hrs = Math.floor(sec / 3600);
        const mins = Math.floor((sec % 3600) / 60);
        const rem = sec % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
      };

      if (request.method === 'POST') {
        try {
          const raw = await request.json();
          const suppliedRoom = raw.roomCode || raw.room_code || '';
          if (!authIsAdmin && suppliedRoom && normalizeWorkerRoomCode(suppliedRoom) !== authRoom) {
            return Response.json({ success: false, error: 'এই রুমের টাইমার ডেটা অনুমোদিত নয়।' }, { status: 403, headers: TIMER_HEADERS });
          }
          const now = Date.now();
          const rawStart = Number(raw.startedAtMs ?? raw.started_at_ms ?? 0);
          const rawEnd = Number(raw.endedAtMs ?? raw.ended_at_ms ?? now);
          const startedAtMs = rawStart > 0 && rawStart <= now + 60000 ? rawStart : now;
          const endedAtMs = rawEnd >= startedAtMs ? rawEnd : startedAtMs;
          const durationMs = Math.max(0, endedAtMs - startedAtMs);
          const computedSec = Math.round(durationMs / 1000);
          const rawDurationSec = Number(raw.durationSec ?? raw.duration_sec);
          const durationSec = Math.min(86400, Math.max(0, Number.isFinite(rawDurationSec) && rawDurationSec >= 0 && Math.abs(rawDurationSec - computedSec) <= 2
            ? Math.round(rawDurationSec)
            : computedSec));
          const skipDocPatch = Boolean(raw.skipDocPatch || raw.skip_doc_patch);

          const cleanId = (v, m = 96) => String(v || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, m);
          const sessionId = cleanId(raw.sessionId || raw.session_id || `srv_${startedAtMs}_${Math.random().toString(36).slice(2, 7)}`, 96);
          const familyId = cleanId(normalizeDigits(raw.familyId || raw.family_id || ''), 64);
          const docId = cleanId(normalizeDigits(raw.docId || raw.doc_id || familyId || ''), 96);
          const statusRaw = String(raw.status || raw.timerStatus || raw.survey_timer_status || 'ended').toLowerCase();
          const status = ['running', 'ended', 'completed'].includes(statusRaw) ? statusRaw : 'ended';

          const entry = {
            sessionId,
            familyId,
            docId,
            applicantName: String(raw.applicantName || raw.applicant_name || '').trim().slice(0, 120),
            docType: String(raw.docType || raw.doc_type || '').trim().slice(0, 40),
            source: String(raw.source || 'web').trim().slice(0, 40),
            roomCode: authIsAdmin
              ? (suppliedRoom ? normalizeWorkerRoomCode(suppliedRoom) : '')
              : authRoom,
            collectorName: String(raw.collectorName || raw.collector_name || raw.deviceName || raw.device_name || '').trim().slice(0, 64),
            deviceName: String(raw.deviceName || raw.device_name || '').trim().slice(0, 60),
            surveyStatus: String(raw.surveyStatus || raw.survey_status || 'COMPLETED').trim().slice(0, 40),
            status,
            readinessPct: Math.max(0, Math.min(100, Math.round(Number(raw.readinessPct ?? raw.readiness_pct ?? 0) || 0))),
            startReason: String(raw.startReason || raw.start_reason || 'new_survey').trim().slice(0, 60),
            endReason: String(raw.endReason || raw.end_reason || 'survey_ended').trim().slice(0, 60),
            startedAtMs,
            endedAtMs,
            startedAt: new Date(startedAtMs).toISOString(),
            endedAt: new Date(endedAtMs).toISOString(),
            durationMs,
            durationSec,
            durationLabel: String(raw.durationLabel || raw.duration_label || fmtShort(durationSec)).trim().slice(0, 40)
          };

          const syncPromise = (async () => {
            await r2UpdateJsonWithCas(env, R2_TIMERS_RECENT_KEY, () => ({ timers: [] }), (cur) => {
              const list = Array.isArray(cur?.timers) ? cur.timers.filter((x) => x && x.sessionId !== entry.sessionId) : [];
              list.unshift(entry);
              list.sort((a, b) => (Number(b.endedAtMs) || 0) - (Number(a.endedAtMs) || 0));
              return { data: { timers: list.slice(0, 500) }, result: entry };
            }).catch(() => {});

            const targetDocIds = skipDocPatch ? [] : Array.from(new Set([entry.familyId, entry.docId].filter((id) => id && id !== 'SURVEY_TIMERS')));
            if (targetDocIds.length > 0) {
              const timerMeta = {
                survey_session_id: entry.sessionId,
                survey_started_at: entry.startedAt,
                survey_ended_at: entry.endedAt,
                survey_duration_sec: entry.durationSec,
                survey_duration_label: entry.durationLabel,
                survey_timer_status: entry.status
              };
              await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (idx) => {
                const houses = { ...(idx?.houses || {}) };
                const cards = { ...(idx?.cards || {}) };
                let changed = false;
                for (const tid of targetDocIds) {
                  if (houses[tid] && (authIsAdmin || normalizeWorkerRoomCode(houses[tid].room_code || '') === entry.roomCode)) {
                    houses[tid] = { ...houses[tid], ...timerMeta };
                    changed = true;
                  }
                  if (cards[tid] && (authIsAdmin || normalizeWorkerRoomCode(cards[tid].room_code || '') === entry.roomCode)) {
                    cards[tid] = { ...cards[tid], ...timerMeta };
                    changed = true;
                  }
                }
                if (!changed) return { abort: true, result: { ok: true } };
                return { data: { houses, cards }, result: { ok: true } };
              }).catch(() => {});
              for (const tid of targetDocIds) {
                const c = await r2ReadJson(env, `cards/docs/${tid}.json`, null).catch(() => null);
                if (c && (authIsAdmin || normalizeWorkerRoomCode(c.room_code || '') === entry.roomCode)) {
                  await r2PutJson(env, `cards/docs/${tid}.json`, { ...c, ...timerMeta }).catch(() => {});
                }
                const h = await r2ReadJson(env, `houses/docs/${tid}.json`, null).catch(() => null);
                if (h && (authIsAdmin || normalizeWorkerRoomCode(h.room_code || '') === entry.roomCode)) {
                  await r2PutJson(env, `houses/docs/${tid}.json`, { ...h, ...timerMeta }).catch(() => {});
                }
              }
            }
            if (entry.roomCode) {
              await bumpWorkerRoomVersion(env, entry.roomCode, { timers_ver: now, ...(targetDocIds.length ? { houses_ver: now } : {}) });
            }
          })();
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(syncPromise);
          } else {
            await syncPromise;
          }

          return Response.json({ success: true, entry }, { headers: TIMER_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 400, headers: TIMER_HEADERS });
        }
      }

      if (request.method === 'GET') {
        try {
          const parsedTimerLimit = parseInt(url.searchParams.get('limit') || '40', 10);
          const limit = Math.min(100, Math.max(1, Number.isFinite(parsedTimerLimit) ? parsedTimerLimit : 40));
          const roomFilter = authIsAdmin
            ? (url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '')
            : authRoom;
          const rec = await r2ReadJson(env, R2_TIMERS_RECENT_KEY, () => ({ timers: [] }));
          let timers = Array.isArray(rec?.timers) ? rec.timers.slice() : [];
          if (roomFilter) {
            timers = timers.filter((t) => String(t.roomCode || '') === roomFilter);
          }
          timers.sort((a, b) => (Number(b.endedAtMs) || 0) - (Number(a.endedAtMs) || 0));
          const sliced = timers.slice(0, limit);
          const completed = sliced.filter((t) => t.status === 'ended' || t.status === 'completed');
          const totalSec = completed.reduce((acc, t) => acc + (Number(t.durationSec) || 0), 0);
          const stats = {
            count: completed.length,
            avgDurationSec: completed.length ? Math.round(totalSec / completed.length) : 0,
            minDurationSec: completed.length ? Math.min(...completed.map((t) => Number(t.durationSec) || 0)) : 0,
            maxDurationSec: completed.length ? Math.max(...completed.map((t) => Number(t.durationSec) || 0)) : 0
          };
          return Response.json({ success: true, timers: sliced, stats }, { headers: TIMER_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message, timers: [] }, { status: 500, headers: TIMER_HEADERS });
        }
      }
    }

    // Authenticated Family Cards & Cloud Backup API (/api/cards, /api/sync-card -> Cloudflare R2)
    if (path === '/api/cards' || path === '/api/sync-card') {
      const CARD_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      };
      if (request.method === 'GET') {
        try {
          const rawId = normalizeDigits(url.searchParams.get('id') || url.searchParams.get('fid') || '').replace(/[^0-9A-Za-z_-]/g, '');
          const rawNid = normalizeDigits(url.searchParams.get('nid') || '').replace(/[^0-9]/g, '');
          const candIds = [];
          const pushCand = (c) => {
            const clean = String(c || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
            if (clean && !candIds.includes(clean)) candIds.push(clean);
          };
          if (rawId) {
            pushCand(rawId);
            if (!rawId.startsWith('nid_') && /^\d{10,20}$/.test(rawId)) pushCand(`nid_${rawId}`);
          }
          if (rawNid) {
            pushCand(`nid_${rawNid}`);
            pushCand(rawNid);
            if (rawNid.length === 17) {
              pushCand(`nid_${rawNid.slice(4)}`);
              pushCand(rawNid.slice(4));
            }
          }
          if (!candIds.length) {
            const listRoomRaw = url.searchParams.get('room');
            const isListMode = Boolean(listRoomRaw) || url.searchParams.get('list') === '1';
            if (isListMode) {
              const roomFilter = authIsAdmin
                ? (listRoomRaw ? normalizeWorkerRoomCode(listRoomRaw) : '')
                : authRoom;
              const limit = Math.min(300, Math.max(1, parseInt(url.searchParams.get('limit') || '150', 10) || 150));
              const idx = await r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }));
              let cards = Object.entries(idx?.cards || {}).map(([id, c]) => compactSummaryEntry(id, c));
              if (roomFilter) {
                cards = cards.filter((c) => authIsAdmin
                  ? (!c.room_code || normalizeWorkerRoomCode(c.room_code) === roomFilter)
                  : normalizeWorkerRoomCode(c.room_code || '') === roomFilter);
              }
              return Response.json({ success: true, ...(roomFilter ? { room: roomFilter } : {}), cards: cards.slice(0, limit) }, { headers: CARD_HEADERS });
            }
            return Response.json({ success: false, error: 'id, fid বা nid প্যারামিটার দিন।' }, { status: 400, headers: CARD_HEADERS });
          }
          for (const cand of candIds) {
            const cardDoc = await r2ReadJson(env, `cards/docs/${cand}.json`, null).catch(() => null);
            if (cardDoc && typeof cardDoc === 'object') {
              if (!authIsAdmin && normalizeWorkerRoomCode(cardDoc.room_code || '') !== authRoom) continue;
              const parsed = { ...cardDoc, docId: cardDoc.docId || cand };
              let latestBackup = parsed.latestBackup || null;
              if (!latestBackup && parsed.latest_backup_json) {
                try { latestBackup = JSON.parse(parsed.latest_backup_json); } catch (_) { latestBackup = null; }
              }
              return Response.json({ success: true, found: true, docId: cand, card: parsed, latestBackup }, { headers: CARD_HEADERS });
            }
          }
          return Response.json({ success: false, found: false, error: 'কার্ড/ব্যাকআপ পাওয়া যায়নি।' }, { status: 404, headers: CARD_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 500, headers: CARD_HEADERS });
        }
      }
      if (request.method === 'DELETE') {
        return Response.json({ success: false, error: 'কার্ড রেকর্ড মোছার অনুমতি নেই।' }, { status: 405, headers: CARD_HEADERS });
      }

      if (request.method === 'POST' || request.method === 'PATCH') {
        try {
          const body = await request.json().catch(() => ({}));
          const requestedRoom = normalizeWorkerRoomCode(body.room || body.roomCode || body.room_code || authRoom);
          if (!authIsAdmin && requestedRoom !== authRoom) {
            return Response.json({ success: false, error: 'এই রুমের রেকর্ড সম্পাদনার অনুমতি নেই।' }, { status: 403, headers: CARD_HEADERS });
          }
          const rawFid = normalizeDigits(body.fid || body.familyId || body.docId || body.data?.family_id || body.backup?.familyId || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
          const rawNid = normalizeDigits(body.nid || body.data?.nid_number || body.data?.birth_reg_no || body.data?.doc_number || body.backup?.nid || body.backup?.step1?.docNumber || '').replace(/[^0-9]/g, '').slice(0, 24);
          const docId = rawFid || (rawNid ? `nid_${rawNid}` : '');
          if (!docId) {
            return Response.json({ success: false, error: 'docId/familyId বা nid প্রয়োজন।' }, { status: 400, headers: CARD_HEADERS });
          }

          const nowIso = new Date().toISOString();
          const existing = await r2ReadJson(env, `cards/docs/${docId}.json`, null).catch(() => null);
          if (!authIsAdmin && existing && normalizeWorkerRoomCode(existing.room_code || '') !== authRoom) {
            return Response.json({ success: false, error: 'এই রুমের রেকর্ড সম্পাদনার অনুমতি নেই।' }, { status: 403, headers: CARD_HEADERS });
          }
          let nextCard = { ...(existing && typeof existing === 'object' ? existing : {}), docId, updated_at: nowIso };
          if (body.fields && typeof body.fields === 'object') {
            for (const [k, v] of Object.entries(body.fields)) {
              if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
              if (!authIsAdmin && (k === 'room_code' || k === 'docId')) continue;
              if (v && typeof v === 'object' && ('stringValue' in v || 'integerValue' in v || 'doubleValue' in v || 'booleanValue' in v || 'timestampValue' in v)) {
                if (v.stringValue !== undefined) nextCard[k] = v.stringValue;
                else if (v.integerValue !== undefined) nextCard[k] = Number(v.integerValue);
                else if (v.doubleValue !== undefined) nextCard[k] = Number(v.doubleValue);
                else if (v.booleanValue !== undefined) nextCard[k] = Boolean(v.booleanValue);
                else if (v.timestampValue !== undefined) nextCard[k] = v.timestampValue;
              } else if (v !== undefined && v !== null) {
                nextCard[k] = v;
              }
            }
          } else if (body.backup && typeof body.backup === 'object') {
            const d = body.data || {};
            const bk = body.backup;
            const s1 = bk.step1 || {};
            const s2 = bk.step2 || {};
            const setStr = (k, v, max = 400) => {
              const s = String(v ?? '').trim();
              if (s) nextCard[k] = s.slice(0, max);
            };
            setStr('family_id', bk.familyId || rawFid || docId, 64);
            setStr('nid_number', rawNid || s1.docNumber || bk.nid || '', 32);
            setStr('name_bn', s2.nameBn || d.name_bn || '', 150);
            setStr('name_en', s2.nameEn || d.name_en || '', 150);
            setStr('dob', s1.dob || d.dob || '', 32);
            setStr('mobile_number', s2.mobile || d.mobile_number || '', 24);
            nextCard.backup_timestamp = bk.backupTimestamp || nowIso;
            nextCard.summary_readiness_pct = Math.round(Number(bk.readinessPct) || 0);
            if (bk.gps && typeof bk.gps.lat === 'number' && typeof bk.gps.lng === 'number') {
              nextCard.lat = Number(bk.gps.lat);
              nextCard.lng = Number(bk.gps.lng);
              nextCard.accuracy = Math.max(1, Math.round(Number(bk.gps.accuracy) || 10));
              setStr('plus_code', bk.gps.plusCode || '', 32);
              nextCard.geo_recorded_at = new Date(bk.gps.timestamp || Date.now()).toISOString();
            }
            if (Number(bk.readinessPct || 0) >= 85 && (!Array.isArray(bk.blockers) || bk.blockers.length === 0)) {
              nextCard.survey_status = 'COMPLETED';
            }
            const serializedBk = body.latestBackupJson || JSON.stringify(bk);
            nextCard.latest_backup_json = clampUtf8String(String(serializedBk), 420000);
          } else {
            const syncedOk = await syncWorkerToR2(body.data || {}, {
              familyId: rawFid || docId,
              roomCode: requestedRoom,
              lat: body.lat,
              lng: body.lng,
              accuracy: body.accuracy,
              plusCode: body.plusCode,
              geoRecordedAt: body.geoRecordedAt,
              locationSource: body.locationSource
            }, env);
            return Response.json({ success: syncedOk, docId }, { status: syncedOk ? 200 : 502, headers: CARD_HEADERS });
          }

          nextCard.docId = docId;
          if (requestedRoom) nextCard.room_code = requestedRoom;
          await r2PutJson(env, `cards/docs/${docId}.json`, nextCard);

          // Lightweight background mirror for nid_ key only; do NOT bloat indexes/houses_compact.json or write legacy cards/backups/* snapshots
          const bgWork = (async () => {
            if (rawNid.length >= 10 && docId !== `nid_${rawNid}`) {
              const prevNidDoc = await r2ReadJson(env, `cards/docs/nid_${rawNid}.json`, null).catch(() => null);
              const canUpdateNidDoc = authIsAdmin || !prevNidDoc || normalizeWorkerRoomCode(prevNidDoc.room_code || '') === requestedRoom;
              if (canUpdateNidDoc) {
                await r2PutJson(env, `cards/docs/nid_${rawNid}.json`, {
                  ...(prevNidDoc && typeof prevNidDoc === 'object' ? prevNidDoc : {}),
                  docId: `nid_${rawNid}`,
                  ...(requestedRoom ? { room_code: requestedRoom } : {}),
                  nid_number: rawNid,
                  family_id: docId,
                  ...(nextCard.name_bn ? { name_bn: nextCard.name_bn } : {}),
                  ...(nextCard.dob ? { dob: nextCard.dob } : {}),
                  ...(nextCard.mobile_number ? { mobile_number: nextCard.mobile_number } : {}),
                  ...(nextCard.summary_readiness_pct !== undefined ? { summary_readiness_pct: nextCard.summary_readiness_pct } : {}),
                  backup_timestamp: nextCard.backup_timestamp || nowIso
                }).catch(() => {});
              }
            }
          })();
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(bgWork);
          else await bgWork;

          return Response.json({ success: true, docId }, { headers: CARD_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 400, headers: CARD_HEADERS });
        }
      }
    }

    // Authenticated Survey Houses & Map Data API (/api/houses -> Cloudflare R2)
    if (path === '/api/houses') {
      const HOUSE_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      };
      if (request.method === 'GET') {
        try {
          const sinceRaw = url.searchParams.get('since') || '';
          const sinceMs = /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : (Date.parse(sinceRaw) || 0);
          const roomParam = url.searchParams.get('room');
          const onlyRoom = url.searchParams.get('onlyRoom') === '1';
          const roomFilter = authIsAdmin
            ? ((roomParam && onlyRoom) ? normalizeWorkerRoomCode(roomParam) : '')
            : authRoom;
          const idx = await r2ReadRoomHousesIndex(env, roomFilter, ctx);
          const rawHouses = idx?.houses || {};
          const rawCards = idx?.cards || {};
          const shardHdr = idx?.sharded ? `room:${roomFilter}` : 'global';
          let needsSelfHeal = false;
          let houses = Object.entries(rawHouses).map(([id, h]) => {
            if (!needsSelfHeal && isRawEntryNeedingCompaction(h)) needsSelfHeal = true;
            return compactSummaryEntry(id, h);
          });
          let cards = Object.entries(rawCards).map(([id, c]) => {
            if (!needsSelfHeal && isRawEntryNeedingCompaction(c)) needsSelfHeal = true;
            return compactSummaryEntry(id, c);
          });
          if (needsSelfHeal) {
            const healWork = r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (curIdx) => {
              const nextH = {};
              const nextC = {};
              for (const [id, h] of Object.entries(curIdx?.houses || {})) nextH[id] = compactSummaryEntry(id, h);
              for (const [id, c] of Object.entries(curIdx?.cards || {})) nextC[id] = compactSummaryEntry(id, c);
              return { data: { houses: nextH, cards: nextC }, result: { ok: true } };
            }, 4).catch(() => {});
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(healWork);
          }
          let housesVer = 0;
          const getEntryMs = (item) => Date.parse(item?.updated_at || item?.backup_timestamp || item?.geo_recorded_at || '') || 0;
          for (const h of houses) { const t = getEntryMs(h); if (t > housesVer) housesVer = t; }
          for (const c of cards) { const t = getEntryMs(c); if (t > housesVer) housesVer = t; }
          if (roomFilter) {
            houses = houses.filter((h) => authIsAdmin
              ? (!h.room_code || normalizeWorkerRoomCode(h.room_code) === roomFilter)
              : normalizeWorkerRoomCode(h.room_code || '') === roomFilter);
            cards = cards.filter((c) => authIsAdmin
              ? (!c.room_code || normalizeWorkerRoomCode(c.room_code) === roomFilter)
              : normalizeWorkerRoomCode(c.room_code || '') === roomFilter);
          }
          if (sinceMs > 0) {
            houses = houses.filter((h) => getEntryMs(h) >= sinceMs);
            cards = cards.filter((c) => getEntryMs(c) >= sinceMs);
          }
          const houseEtag = makeWeakEtag('houses', [roomFilter || 'ALL', sinceMs, housesVer, houses.length, cards.length]);
          const notModHouses = checkConditionalNotModified(request, houseEtag, { ...HOUSE_HEADERS, 'X-FC-Shard': shardHdr });
          if (notModHouses) return notModHouses;
          return Response.json({
            success: true,
            delta: sinceMs > 0,
            housesVer,
            serverTime: Date.now(),
            houses,
            cards
          }, { headers: { ...HOUSE_HEADERS, ETag: houseEtag, 'X-FC-Shard': shardHdr } });
        } catch (err) {
          return Response.json({ success: false, error: err.message, houses: [], cards: [] }, { status: 500, headers: HOUSE_HEADERS });
        }
      }
      if (request.method === 'DELETE') {
        return Response.json({ success: false, error: 'বাড়ির রেকর্ড মোছার অনুমতি নেই।' }, { status: 405, headers: HOUSE_HEADERS });
      }

      if (request.method === 'POST' || request.method === 'PATCH') {
        try {
          const body = await request.json().catch(() => ({}));
          const raw = (body.house && typeof body.house === 'object') ? body.house : body;
          const docId = String(raw.docId || raw.doc_id || raw.family_id || (raw.nid_number ? `nid_${normalizeDigits(raw.nid_number).replace(/[^0-9]/g, '')}` : '')).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
          if (!docId) {
            return Response.json({ success: false, error: 'house docId প্রয়োজন।' }, { status: 400, headers: HOUSE_HEADERS });
          }
          const suppliedHouseRooms = [raw.room_code, body.room, body.roomCode].filter((r) => String(r || '').trim());
          if (!authIsAdmin && suppliedHouseRooms.some((r) => normalizeWorkerRoomCode(r) !== authRoom)) {
            return Response.json({ success: false, error: 'এই রুমের রেকর্ড সম্পাদনার অনুমতি নেই।' }, { status: 403, headers: HOUSE_HEADERS });
          }
          const suppliedRoom = raw.room_code || body.room || body.roomCode || '';
          const requestedRoom = authIsAdmin
            ? normalizeWorkerRoomCode(suppliedRoom || 'FC-101')
            : authRoom;
          const existingHouse = await r2ReadJson(env, `houses/docs/${docId}.json`, null).catch(() => null);
          const existingCard = await r2ReadJson(env, `cards/docs/${docId}.json`, null).catch(() => null);
          if (!authIsAdmin && [existingHouse, existingCard].some((entry) => entry && normalizeWorkerRoomCode(entry.room_code || '') !== authRoom)) {
            return Response.json({ success: false, error: 'এই রুমের রেকর্ড সম্পাদনার অনুমতি নেই।' }, { status: 403, headers: HOUSE_HEADERS });
          }
          const nowIso = raw.updated_at || new Date().toISOString();
          const cleanName = String(raw.ladyName || raw.lady_name || raw.primary_lady_name_bn || '').trim().slice(0, 140);
          const cleanNid = normalizeDigits(raw.nid_number || raw.nid || '').replace(/[^0-9]/g, '').slice(0, 24);
          const cleanFid = normalizeDigits(raw.family_id || raw.familyId || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 64);
          const patch = {
            docId,
            updated_at: nowIso,
            survey_status: String(raw.survey_status || 'INCOMPLETE_ACTIONABLE').slice(0, 48),
            room_code: requestedRoom
          };
          if (cleanName) {
            patch.lady_name = cleanName;
            patch.primary_lady_name_bn = cleanName;
          }
          if (cleanNid) patch.nid_number = cleanNid;
          if (cleanFid) patch.family_id = cleanFid;
          if (raw.contactPhone || raw.contact_phone || raw.mobile_number) {
            patch.contact_phone = String(raw.contactPhone || raw.contact_phone || raw.mobile_number).trim().slice(0, 32);
          }
          if (raw.village) patch.village = String(raw.village).trim().slice(0, 120);
          if (raw.notes) patch.notes = String(raw.notes).trim().slice(0, 600);
          if (raw.source) patch.source = String(raw.source).trim().slice(0, 48);
          if (raw.collector_name || raw.collectorName) patch.collector_name = String(raw.collector_name || raw.collectorName).trim().slice(0, 64);
          if (Array.isArray(raw.missing_items) && raw.missing_items.length) {
            patch.missing_items = raw.missing_items.slice(0, 20).join(',');
          } else if (typeof raw.missing_items === 'string' && raw.missing_items.trim()) {
            patch.missing_items = raw.missing_items.trim().slice(0, 300);
          }
          const lat = Number(raw.lat);
          const lng = Number(raw.lng);
          if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
            patch.lat = lat;
            patch.lng = lng;
            patch.accuracy = Math.max(1, Math.round(Number(raw.accuracy) || 15));
            if (raw.plusCode || raw.plus_code) patch.plus_code = String(raw.plusCode || raw.plus_code).slice(0, 32);
            patch.geo_recorded_at = raw.geo_recorded_at || nowIso;
          }

          const indexWrite = await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (idx) => {
            const houses = { ...(idx?.houses || {}) };
            const cards = { ...(idx?.cards || {}) };
            if (!authIsAdmin && [houses[docId], cards[docId]].some((entry) => entry && normalizeWorkerRoomCode(entry.room_code || '') !== authRoom)) {
              return { abort: true, result: { ok: false } };
            }
            const nextH = compactSummaryEntry(docId, { ...(houses[docId] || {}), ...patch });
            const nextC = compactSummaryEntry(docId, { ...(cards[docId] || {}), ...patch });
            houses[docId] = nextH;
            cards[docId] = nextC;
            if (cleanFid && cleanNid && docId !== `nid_${cleanNid}` && houses[`nid_${cleanNid}`]) {
              if (authIsAdmin || normalizeWorkerRoomCode(houses[`nid_${cleanNid}`].room_code || '') === requestedRoom) {
                houses[`nid_${cleanNid}`] = { ...houses[`nid_${cleanNid}`], family_id: cleanFid, updated_at: nowIso };
              }
            }
            return { data: { houses, cards }, result: { ok: true, nextH, nextC } };
          });
          if (!indexWrite?.ok) {
            return Response.json({ success: false, error: 'এই রুমের রেকর্ড সম্পাদনার অনুমতি নেই।' }, { status: 403, headers: HOUSE_HEADERS });
          }
          await r2SyncRoomHousesShard(env, requestedRoom, (hMap, cMap) => {
            if (indexWrite.nextH) hMap[docId] = indexWrite.nextH;
            if (indexWrite.nextC) cMap[docId] = indexWrite.nextC;
            if (cleanFid && cleanNid && docId !== `nid_${cleanNid}` && hMap[`nid_${cleanNid}`]) {
              hMap[`nid_${cleanNid}`] = { ...hMap[`nid_${cleanNid}`], family_id: cleanFid, updated_at: nowIso };
            }
          }, ctx);

          try {
            const requiredWrites = [
              r2PutJson(env, `houses/docs/${docId}.json`, { ...(existingHouse || {}), ...patch }),
              r2PutJson(env, `cards/docs/${docId}.json`, { ...(existingCard || {}), ...patch })
            ];
            const results = await Promise.all(requiredWrites);
            if (results.some((result) => !result)) {
              throw new Error('Required R2 document write was rejected.');
            }
          } catch (err) {
            return Response.json(
              { success: false, error: 'Required house/card persistence failed.', detail: err.message },
              { status: 502, headers: HOUSE_HEADERS }
            );
          }

          const postWork = (async () => {
            if (cleanFid && cleanNid && docId !== `nid_${cleanNid}`) {
              const nidHouse = await r2ReadJson(env, `houses/docs/nid_${cleanNid}.json`, null).catch(() => null);
              if (nidHouse && (authIsAdmin || normalizeWorkerRoomCode(nidHouse.room_code || '') === requestedRoom)) {
                await r2PutJson(env, `houses/docs/nid_${cleanNid}.json`, { ...nidHouse, family_id: cleanFid, updated_at: nowIso }).catch(() => {});
              }
            }
            if (body.room || raw.room_code) {
              const rCode = requestedRoom;
              if (body.emitRoom !== false) {
                await emitWorkerRoomSyncSignal(env, rCode, 'survey_house_saved', `📍 লোকেশন আপডেট: ${cleanName || docId}`, {
                  docId,
                  family_id: cleanFid,
                  nid_number: cleanNid,
                  ladyName: cleanName || docId,
                  primary_lady_name_bn: cleanName || docId,
                  contactPhone: raw.contactPhone || raw.contact_phone || raw.mobile_number || '',
                  village: raw.village || '',
                  ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, accuracy: Math.max(1, Math.round(Number(raw.accuracy) || 15)), plusCode: raw.plusCode || raw.plus_code || '' } : {}),
                  survey_status: patch.survey_status,
                  updated_at: nowIso
                }, {
                  senderName: body.senderName || raw.collector_name || 'ফিল্ড ডিভাইস',
                  senderClient: body.senderClient || raw.source || 'bookmarklet',
                  senderId: body.senderId || 'house_sync'
                });
              } else {
                await bumpWorkerRoomVersion(env, rCode, { houses_ver: Date.now() });
              }
            }
          })();
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(postWork);
          else await postWork;

          return Response.json({ success: true, docId, house: { ...raw, ...patch } }, { headers: HOUSE_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 400, headers: HOUSE_HEADERS });
        }
      }
    }

    // Multi-Device Application Queue API (Web Clone Form <-> Bookmarklet Top Queue Bar -> Cloudflare R2 CAS)
    if (path === '/api/applications') {
      const APP_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      };

      if (request.method === 'GET') {
        try {
          const singleId = String(url.searchParams.get('id') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
          const rawDocParam = url.searchParams.get('doc') || '';
          const nidCheck = normalizeDigits(url.searchParams.get('nid') || rawDocParam || '').replace(/[^0-9]/g, '');
          const includeMedia = url.searchParams.get('includeMedia') === '1';

          if (singleId) {
            let docObj = await r2ReadJson(env, `apps/docs/${singleId}.json`, null).catch(() => null);
            if (!docObj) {
              const idx = await r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }));
              docObj = idx?.apps?.[singleId] || null;
            }
            if (!docObj) {
              return Response.json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
            }
            const application = parseSurveyApplicationDoc(docObj);
            if (!authIsAdmin && normalizeWorkerRoomCode(application.roomCode || 'FC-101') !== authRoom) {
              return Response.json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
            }
            let media = null;
            if (includeMedia) {
              const mDoc = await r2ReadJson(env, `apps/media/${singleId}.json`, null).catch(() => null);
              const fallbackMedia = (docObj?.media && typeof docObj.media === 'object')
                ? docObj.media
                : ((application.payload?.media && typeof application.payload.media === 'object') ? application.payload.media : null);
              const srcMedia = (mDoc && typeof mDoc === 'object') ? mDoc : fallbackMedia;
              if (srcMedia && typeof srcMedia === 'object') {
                media = {
                  photoData: srcMedia.photoData || srcMedia.photo_data || '',
                  signatureData: srcMedia.signatureData || srcMedia.signature_data || '',
                  houseData: srcMedia.houseData || srcMedia.house_data || '',
                  nidFrontData: srcMedia.nidFrontData || srcMedia.nid_front_data || '',
                  nidBackData: srcMedia.nidBackData || srcMedia.nid_back_data || ''
                };
              }
            }
            return Response.json({ success: true, application, media }, { headers: APP_HEADERS });
          }

          const govFidCheck = normalizeDigits(url.searchParams.get('govFamilyId') || url.searchParams.get('gov_family_id') || '').replace(/[^0-9]/g, '');
          const memberDocsParam = String(url.searchParams.get('memberDocs') || '').trim();
          const excludeAppId = String(url.searchParams.get('excludeAppId') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
          const preRoomFilter = authIsAdmin
            ? (url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '')
            : authRoom;

          const idx = await r2ReadRoomAppsIndex(env, preRoomFilter, ctx);
          const allAppsRaw = Object.values(idx?.apps || {});
          const appShardHdr = idx?.sharded ? `room:${preRoomFilter}` : 'global';

          const docsMatchVariants = (a, b) => {
            if (!a || !b) return false;
            if (a === b) return true;
            if (a.length === 13 && b.length === 17 && b.endsWith(a)) return true;
            if (b.length === 13 && a.length === 17 && a.endsWith(b)) return true;
            return false;
          };

          if (memberDocsParam) {
            const checkDocs = Array.from(new Set(memberDocsParam.split(',').map((d) => normalizeDigits(d).replace(/[^0-9]/g, '')).filter((d) => d.length >= 10))).slice(0, 40);
            const conflicts = [];
            if (checkDocs.length) {
              const roomApps = allAppsRaw.map((a) => parseSurveyApplicationDoc(a)).filter((a) => authIsAdmin || a.roomCode === authRoom);
              for (const app of roomApps) {
                if (excludeAppId && app.appId === excludeAppId) continue;
                const appDoc = normalizeDigits(app.canonicalDocNumber || '').replace(/[^0-9]/g, '');
                for (const md of checkDocs) {
                  if (appDoc && docsMatchVariants(md, appDoc)) {
                    conflicts.push({
                      memberDoc: md,
                      matchedRole: 'applicant',
                      matchedMemberName: app.applicantNameBn || app.applicantNameEn || '',
                      matchedAppId: app.appId,
                      matchedApplicantName: app.applicantNameBn || app.applicantNameEn || '',
                      matchedApplicantDoc: appDoc,
                      matchedQueueStatus: app.queueStatus || 'queued',
                      matchedGovFamilyId: app.govFamilyId || ''
                    });
                  }
                  const mDocs = extractAppMemberDocs(app);
                  if (mDocs.length) {
                    const mems = Array.isArray(app.payload?.step9_members) ? app.payload.step9_members : [];
                    for (const mDoc of mDocs) {
                      for (const md of checkDocs) {
                        if (docsMatchVariants(md, mDoc)) {
                          const mem = mems.find((m) => normalizeDigits(m?.docNumber || m?.docNum || '').replace(/[^0-9]/g, '') === mDoc);
                          conflicts.push({
                            memberDoc: md,
                            matchedRole: 'member',
                            matchedMemberName: mem?.nameBn || mem?.nameEn || '',
                            matchedAppId: app.appId,
                            matchedApplicantName: app.applicantNameBn || app.applicantNameEn || '',
                            matchedApplicantDoc: appDoc,
                            matchedQueueStatus: app.queueStatus || 'queued',
                            matchedGovFamilyId: app.govFamilyId || '',
                            matchedHasGovId: Boolean(app.queueStatus === 'submitted' && String(app.govFamilyId || '').trim())
                          });
                        }
                      }
                    }
                  }
                }
              }
              const hIdx = await r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} })).catch(() => ({ cards: {} }));
              const cardsList = Object.entries(hIdx?.cards || {}).map(([id, c]) => compactSummaryEntry(id, c)).filter((c) => authIsAdmin || normalizeWorkerRoomCode(c.room_code || '') === authRoom);
              for (const c of cardsList) {
                const cNid = normalizeDigits(c.nid_number || c.doc_number || '').replace(/[^0-9]/g, '');
                if (!cNid) continue;
                for (const md of checkDocs) {
                  if (docsMatchVariants(md, cNid) && !conflicts.some((x) => x.memberDoc === md && x.matchedApplicantDoc === cNid)) {
                    conflicts.push({
                      memberDoc: md,
                      matchedRole: 'card',
                      matchedMemberName: c.name_bn || c.name_en || '',
                      matchedAppId: c.id || '',
                      matchedApplicantName: c.name_bn || c.name_en || '',
                      matchedApplicantDoc: cNid,
                      matchedQueueStatus: 'submitted',
                      matchedGovFamilyId: c.family_id || ''
                    });
                  }
                }
              }
            }
            return Response.json({ success: true, conflicts }, { headers: APP_HEADERS });
          }

          if (nidCheck || govFidCheck || String(rawDocParam || '').trim()) {
            let foundApp = null;
            let memberMatch = null;
            if (nidCheck) {
              const directIds = [`APP_${nidCheck}`];
              if (nidCheck.length === 17) directIds.push(`APP_${nidCheck.slice(4)}`);
              for (const candId of directIds) {
                if (idx?.apps?.[candId]) {
                  foundApp = parseSurveyApplicationDoc(idx.apps[candId]);
                  break;
                }
              }
            }
            if (!foundApp) {
              for (const rawApp of allAppsRaw) {
                const parsedApp = parseSurveyApplicationDoc(rawApp);
                if (!authIsAdmin && parsedApp.roomCode !== authRoom) continue;
                const cDoc = parsedApp.canonicalDocNumber || '';
                const gFid = normalizeDigits(parsedApp.govFamilyId || '').replace(/[^0-9]/g, '');
                if ((nidCheck && docsMatchVariants(nidCheck, cDoc)) || (govFidCheck && gFid && gFid === govFidCheck)) {
                  foundApp = parsedApp;
                  break;
                }
                if (nidCheck && !memberMatch) {
                  const mDocs = extractAppMemberDocs(parsedApp);
                  if (mDocs.some((d) => docsMatchVariants(nidCheck, d))) {
                    const fullParsed = Object.keys(parsedApp.payload || {}).length
                      ? parsedApp
                      : parseSurveyApplicationDoc(await r2ReadJson(env, `apps/docs/${parsedApp.appId}.json`, parsedApp).catch(() => parsedApp));
                    const mems = Array.isArray(fullParsed.payload?.step9_members) ? fullParsed.payload.step9_members : [];
                    const hit = mems.find((m) => docsMatchVariants(nidCheck, normalizeDigits(m?.docNumber || m?.docNum || '').replace(/[^0-9]/g, '')));
                    memberMatch = {
                      memberName: hit?.nameBn || hit?.nameEn || '',
                      relation: hit?.relation || '',
                      application: fullParsed
                    };
                  }
                }
              }
            }
            if (foundApp && !authIsAdmin && foundApp.roomCode !== authRoom) foundApp = null;
            if (foundApp && foundApp.appId && (!foundApp.payload || (!foundApp.payload._manualOnlyMode && !foundApp.payload.step5 && !foundApp.payload.step8_eligibility && !foundApp.payload.step9_members))) {
              const fullRaw = await r2ReadJson(env, `apps/docs/${foundApp.appId}.json`, null).catch(() => null);
              if (fullRaw) foundApp = parseSurveyApplicationDoc(fullRaw);
            }
            let media = null;
            if (foundApp && includeMedia) {
              const mDoc = await r2ReadJson(env, `apps/media/${foundApp.appId}.json`, null).catch(() => null);
              if (mDoc && typeof mDoc === 'object') {
                media = {
                  photoData: mDoc.photoData || mDoc.photo_data || '',
                  signatureData: mDoc.signatureData || mDoc.signature_data || '',
                  houseData: mDoc.houseData || mDoc.house_data || '',
                  nidFrontData: mDoc.nidFrontData || mDoc.nid_front_data || '',
                  nidBackData: mDoc.nidBackData || mDoc.nid_back_data || ''
                };
              }
            }
            return Response.json({
              success: true,
              exists: Boolean(foundApp),
              application: foundApp,
              media,
              memberMatch,
              applications: foundApp ? [foundApp] : []
            }, { headers: APP_HEADERS });
          }

          const liteMode = url.searchParams.get('lite') === '1';
          const skipSummary = url.searchParams.get('skipSummary') === '1';
          const summaryOnly = url.searchParams.get('summaryOnly') === '1';
          const docsParamRaw = String(url.searchParams.get('docs') || '').trim();
          const parsedAppLimit = parseInt(url.searchParams.get('limit') || '120', 10);
          const maxAppLimit = liteMode ? 2000 : 500;
          const limit = Math.min(maxAppLimit, Math.max(1, Number.isFinite(parsedAppLimit) ? parsedAppLimit : 120));
          const parsedPage = parseInt(url.searchParams.get('page') || '1', 10);
          const page = Math.max(1, Number.isFinite(parsedPage) ? parsedPage : 1);
          const statusFilter = String(url.searchParams.get('status') || 'all').trim().toLowerCase();
          const roomFilter = authIsAdmin
            ? (url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '')
            : authRoom;
          const collectorFilter = String(url.searchParams.get('collector') || '').trim();
          const dateFilter = String(url.searchParams.get('date') || '').trim();
          const searchFilter = normalizeDigits(String(url.searchParams.get('q') || '').trim()).toLowerCase();

          let allApps = allAppsRaw.map((a) => parseSurveyApplicationDoc(a));
          if (roomFilter) {
            allApps = allApps.filter((a) => a.roomCode === roomFilter);
          }
          let maxAppUpdatedMs = 0;
          for (const a of allApps) {
            const ts = Number(a?.updatedAtMs || a?.submittedAtMs || a?.createdAtMs || 0) || 0;
            if (ts > maxAppUpdatedMs) maxAppUpdatedMs = ts;
          }
          const appListEtag = makeWeakEtag('apps', [
            roomFilter || 'ALL',
            allApps.length,
            maxAppUpdatedMs,
            liteMode ? 1 : 0,
            skipSummary ? 1 : 0,
            summaryOnly ? 1 : 0,
            docsParamRaw,
            page,
            limit,
            statusFilter,
            collectorFilter,
            dateFilter,
            searchFilter
          ]);
          const notModApps = checkConditionalNotModified(request, appListEtag, { ...APP_HEADERS, 'X-FC-Shard': appShardHdr });
          if (notModApps) return notModApps;
          const APP_RESP_HEADERS = { ...APP_HEADERS, ETag: appListEtag, 'X-FC-Shard': appShardHdr };

          // Targeted batch lookup for portal table paging (?docs=nid1,nid2,... up to 60 visible rows -> ~3 KB instead of 400+ KB)
          if (docsParamRaw) {
            const reqDocs = Array.from(new Set(
              docsParamRaw.split(',')
                .map((s) => normalizeDigits(s).replace(/[^0-9]/g, ''))
                .filter((s) => s.length >= 6 && s.length <= 24)
            )).slice(0, 60);
            const matchedApps = reqDocs.length
              ? allApps.filter((a) => {
                  const aDoc = normalizeDigits(a.canonicalDocNumber || '').replace(/[^0-9]/g, '');
                  const aGid = normalizeDigits(a.govFamilyId || '').replace(/[^0-9]/g, '');
                  return reqDocs.some((d) => (
                    (aDoc && docsMatchVariants(aDoc, d))
                    || (aGid && aGid === d)
                  ));
                })
              : [];
            return Response.json({
              success: true,
              batchMode: true,
              requestedCount: reqDocs.length,
              roomTotal: allApps.length,
              applications: matchedApps,
              summary: { total: allApps.length }
            }, { headers: APP_RESP_HEADERS });
          }

          const todayDhakaKey = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
          const toDhakaDayKey = (ms) => {
            const n = Number(ms) || 0;
            return n > 0 ? new Date(n + 6 * 3600000).toISOString().slice(0, 10) : '';
          };
          const getAppEventTs = (a) => Number(a?.updatedAtMs || a?.submittedAtMs || a?.createdAtMs || 0) || 0;
          const summary = {
            total: allApps.length,
            draft: 0,
            queued: 0,
            in_progress: 0,
            needs_fix: 0,
            submitted: 0,
            submittedNoGid: 0,
            todayTotal: 0,
            todaySubmitted: 0,
            docHashes: [],
            submittedGovDocHashes: [],
            byCollector: {},
            ocrAnalytics: {
              totalTracked: 0,
              cleanCount: 0,
              correctedCount: 0,
              accuracyPct: 100,
              todayTotal: 0,
              fieldCorrectionCounts: {},
              topFields: []
            }
          };
          const availableDatesSet = new Set();
          if (!skipSummary) {
            for (const a of allApps) {
              if (!summaryOnly && a.canonicalDocNumber) summary.docHashes.push(a.canonicalDocNumber);
              const st = ALLOWED_APPLICATION_STATUSES.has(a.queueStatus) ? a.queueStatus : 'queued';
              summary[st] = (summary[st] || 0) + 1;
              if (st === 'submitted') {
                if (String(a.govFamilyId || '').trim()) {
                  if (!summaryOnly && a.canonicalDocNumber) summary.submittedGovDocHashes.push(a.canonicalDocNumber);
                } else {
                  summary.submittedNoGid += 1;
                }
              }
              const appDay = toDhakaDayKey(getAppEventTs(a) || Date.now());
              if (appDay) availableDatesSet.add(appDay);
              if (appDay === todayDhakaKey) {
                summary.todayTotal += 1;
                if (st === 'submitted') summary.todaySubmitted += 1;
              }
              if (summaryOnly) continue;
              const cName = a.collectorName || 'অজানা';
              if (!summary.byCollector[cName]) {
                summary.byCollector[cName] = {
                  total: 0, draft: 0, queued: 0, in_progress: 0, needs_fix: 0, submitted: 0,
                  todayTotal: 0, todaySubmitted: 0,
                  ocrTracked: 0, cleanOcrCount: 0, ocrCorrectedCount: 0, totalCorrectedFields: 0,
                  accuracyPct: null, topCorrectedFields: {}
                };
              }
              const cRec = summary.byCollector[cName];
              cRec.total += 1;
              if (cRec[st] !== undefined) cRec[st] += 1;
              if (appDay === todayDhakaKey) {
                cRec.todayTotal += 1;
                if (st === 'submitted') cRec.todaySubmitted += 1;
              }
              const oStats = a.ocrStats || (a.payload && typeof a.payload === 'object' ? a.payload._ocrStats : null);
              if (oStats && typeof oStats === 'object') {
                const corrList = Array.isArray(oStats.correctedFields) ? oStats.correctedFields.filter(Boolean) : [];
                const hadWarn = Boolean(oStats.hadWarnings);
                const isClean = corrList.length === 0 && !hadWarn && oStats.wasCleanOcr !== false;
                summary.ocrAnalytics.totalTracked += 1;
                cRec.ocrTracked += 1;
                if (appDay === todayDhakaKey) summary.ocrAnalytics.todayTotal += 1;
                if (isClean) {
                  summary.ocrAnalytics.cleanCount += 1;
                  cRec.cleanOcrCount += 1;
                } else {
                  summary.ocrAnalytics.correctedCount += 1;
                  cRec.ocrCorrectedCount += 1;
                }
                cRec.totalCorrectedFields += corrList.length;
                for (const f of corrList) {
                  summary.ocrAnalytics.fieldCorrectionCounts[f] = (summary.ocrAnalytics.fieldCorrectionCounts[f] || 0) + 1;
                  cRec.topCorrectedFields[f] = (cRec.topCorrectedFields[f] || 0) + 1;
                }
              }
            }
            for (const cRec of Object.values(summary.byCollector)) {
              if (cRec.ocrTracked > 0) {
                cRec.accuracyPct = Math.round((cRec.cleanOcrCount / cRec.ocrTracked) * 100);
              }
            }
            if (summary.ocrAnalytics.totalTracked > 0) {
              summary.ocrAnalytics.accuracyPct = Math.round((summary.ocrAnalytics.cleanCount / summary.ocrAnalytics.totalTracked) * 100);
            }
            summary.ocrAnalytics.topFields = Object.entries(summary.ocrAnalytics.fieldCorrectionCounts)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 6)
              .map(([field, count]) => ({ field, count }));
          }
          if (summaryOnly) {
            summary.availableDates = Array.from(availableDatesSet).sort((a, b) => b.localeCompare(a));
            return Response.json({
              success: true,
              summaryOnly: true,
              applications: [],
              summary
            }, { headers: APP_RESP_HEADERS });
          }

          let filtered = allApps;
          if (statusFilter === 'submitted_no_gid') {
            filtered = filtered.filter((a) => a.queueStatus === 'submitted' && !String(a.govFamilyId || '').trim());
          } else if (statusFilter && statusFilter !== 'all') {
            filtered = filtered.filter((a) => a.queueStatus === statusFilter);
          }
          if (collectorFilter) {
            filtered = filtered.filter((a) => a.collectorName === collectorFilter);
          }
          if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
            filtered = filtered.filter((a) => toDhakaDayKey(getAppEventTs(a)) === dateFilter);
          }
          if (searchFilter) {
            filtered = filtered.filter((a) => {
              const hay = normalizeDigits(`${a.applicantNameBn || ''} ${a.applicantNameEn || ''} ${a.canonicalDocNumber || ''} ${a.collectorName || ''} ${a.mobileNumber || ''} ${a.govFamilyId || ''} ${a.village || ''} ${a.ward || ''} ${a.union || ''} ${a.plusCode || ''}`).toLowerCase();
              return hay.includes(searchFilter);
            });
          }
          filtered.sort((a, b) => getAppEventTs(b) - getAppEventTs(a));
          summary.docHashes = Array.from(new Set(summary.docHashes));
          summary.submittedGovDocHashes = Array.from(new Set(summary.submittedGovDocHashes));
          summary.availableDates = Array.from(availableDatesSet).sort((a, b) => b.localeCompare(a));
          const totalItems = filtered.length;
          const totalPages = Math.max(1, Math.ceil(totalItems / limit));
          const safePage = Math.min(page, totalPages);
          const startIdx = (safePage - 1) * limit;
          const stripMediaForLite = (app) => {
            if (!liteMode || !app || typeof app !== 'object') return app;
            const copy = { ...app };
            if (copy.payload && typeof copy.payload === 'object') {
              const p = { ...copy.payload };
              if (p._ocrStats) copy.ocrStats = p._ocrStats;
              if (p.media && typeof p.media === 'object') {
                const liteMedia = {};
                for (const [mk, mv] of Object.entries(p.media)) {
                  liteMedia[mk] = (typeof mv === 'string' && (mv.startsWith('data:') || mv.length > 64)) ? '[cached]' : mv;
                }
                p.media = liteMedia;
              }
              for (const mKey of ['step9_members', 'step8_members', 'members']) {
                if (Array.isArray(p[mKey])) {
                  p[mKey] = p[mKey].map((m) => {
                    if (!m || typeof m !== 'object') return m;
                    const mc = { ...m };
                    if (typeof mc.docPhotoData === 'string' && (mc.docPhotoData.startsWith('data:') || mc.docPhotoData.length > 64)) mc.docPhotoData = '[cached]';
                    if (typeof mc.photoData === 'string' && (mc.photoData.startsWith('data:') || mc.photoData.length > 64)) mc.photoData = '[cached]';
                    return mc;
                  });
                }
              }
              copy.payload = p;
            }
            return copy;
          };

          let pageApps = filtered.slice(startIdx, startIdx + limit);
          if (!liteMode && pageApps.some((a) => !a.payload || (!a.payload.step5 && !a.payload.step8_eligibility && !a.payload.step9_members))) {
            let hydrateCount = 0;
            pageApps = await Promise.all(pageApps.map(async (a) => {
              if (a.payload && (a.payload.step5 || a.payload.step8_eligibility || a.payload.step9_members)) return a;
              if (hydrateCount >= 25) return a;
              hydrateCount += 1;
              const fullRaw = await r2ReadJson(env, `apps/docs/${a.appId}.json`, null).catch(() => null);
              return fullRaw ? parseSurveyApplicationDoc(fullRaw) : a;
            }));
          }

          return Response.json({
            success: true,
            applications: pageApps.map(stripMediaForLite),
            pagination: {
              page: safePage,
              limit,
              totalItems,
              totalPages,
              hasPrev: safePage > 1,
              hasNext: safePage < totalPages
            },
            summary
          }, { headers: APP_RESP_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message, applications: [] }, { status: 500, headers: APP_HEADERS });
        }
      }

      if (request.method === 'DELETE') {
        try {
          const raw = await request.json().catch(() => ({}));
          const targetId = String(
            url.searchParams.get('id')
            || url.searchParams.get('appId')
            || raw.id
            || raw.appId
            || raw.app_id
            || ''
          ).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
          if (!targetId) {
            return Response.json({ success: false, error: 'ড্রাফট ID দেওয়া হয়নি।' }, { status: 400, headers: APP_HEADERS });
          }

          const idxReadBefore = await r2ReadWithEtag(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }));
          const idxBefore = idxReadBefore?.data || { apps: {} };
          let existingRaw = idxBefore?.apps?.[targetId] || null;
          if (!existingRaw) {
            existingRaw = await r2ReadJson(env, `apps/docs/${targetId}.json`, null).catch(() => null);
          }
          if (!existingRaw) {
            return Response.json({ success: false, error: 'ড্রাফটটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
          }
          const existing = parseSurveyApplicationDoc(existingRaw);
          if (!authIsAdmin && existing.roomCode !== authRoom) {
            return Response.json({ success: false, error: 'ড্রাফটটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
          }

          const actorName = String(
            url.searchParams.get('collector_name')
            || url.searchParams.get('collectorName')
            || raw.collector_name
            || raw.collectorName
            || ''
          ).trim();
          if (actorName) {
            const blocked = await getRoomBlockedCollectors(existing.roomCode || authRoom);
            if (blocked.some((b) => b.toLowerCase() === actorName.toLowerCase())) {
              return Response.json({ success: false, error: `সহকারী "${actorName}"-এর এক্সেস স্থগিত করা হয়েছে।` }, { status: 403, headers: APP_HEADERS });
            }
          }

          const forceDelete = (url.searchParams.get('force') === '1' || raw.force === true) && authIsAdmin;
          if (existing.queueStatus !== 'draft' && !forceDelete) {
            return Response.json({
              success: false,
              status: existing.queueStatus,
              error: 'শুধুমাত্র ড্রাফট আবেদন মুছে ফেলা যাবে (কিউ বা সাবমিট হওয়া আবেদন নয়)।'
            }, { status: 409, headers: APP_HEADERS });
          }

          const now = Date.now();
          await r2UpdateJsonWithCas(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }), (idx) => {
            const appsMap = { ...(idx?.apps || {}) };
            delete appsMap[targetId];
            return { data: { apps: appsMap }, result: { ok: true } };
          });
          await r2SyncRoomAppsShard(env, existing.roomCode || 'FC-101', (roomMap) => {
            delete roomMap[targetId];
          }, ctx);
          const bucket = getMediaBucket(env);
          if (bucket && typeof bucket.delete === 'function') {
            await Promise.allSettled([
              bucket.delete(`apps/docs/${targetId}.json`),
              bucket.delete(`apps/media/${targetId}.json`)
            ]);
          }
          await emitWorkerRoomSyncSignal(
            env,
            existing.roomCode || 'FC-101',
            'application_status',
            `🗑️ ড্রাফট মুছে ফেলা হয়েছে: ${existing.applicantNameBn || existing.canonicalDocNumber || targetId}`,
            {
              appId: targetId,
              canonicalDocNumber: existing.canonicalDocNumber || '',
              queueStatus: 'deleted',
              deleted: true,
              updatedAtMs: now
            },
            {
              senderName: actorName || existing.collectorName || 'ফিল্ড সহকারী',
              senderClient: 'clone_app',
              senderId: 'clone_draft_delete'
            }
          ).catch(() => {});

          return Response.json({
            success: true,
            deletedId: targetId,
            roomCode: existing.roomCode || authRoom
          }, { headers: APP_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err?.message || 'ড্রাফট মুছতে সমস্যা হয়েছে।' }, { status: 400, headers: APP_HEADERS });
        }
      }

      if (request.method === 'POST' || request.method === 'PATCH') {
        try {
          const raw = await request.json();
          const action = String(raw.action || 'upsert').trim().toLowerCase();
          const clientHeader = String(request.headers.get('x-fc-client') || '').trim().toLowerCase();
          const isBookmarkletClient = clientHeader === 'bookmarklet' || String(raw.source || '').trim().toLowerCase() === 'bookmarklet';
          const now = Date.now();
          const STATUS_ONLY_ACTIONS = new Set(['claim', 'release', 'needs_fix', 'submitted', 'link_family_id']);

          if (isBookmarkletClient && !STATUS_ONLY_ACTIONS.has(action)) {
            return Response.json({
              success: false,
              readOnly: true,
              error: 'বুকমার্কলেট থেকে আবেদনের তথ্য এডিট বা পরিবর্তন বন্ধ আছে — শুধু স্ট্যাটাস আপডেট করা যাবে। তথ্য এডিট করতে Clone App ব্যবহার করুন।'
            }, { status: 403, headers: APP_HEADERS });
          }

          if (!authIsAdmin && !STATUS_ONLY_ACTIONS.has(action)) {
            const appRemoteCfg = await readAdminRemoteConfig(env);
            if (appRemoteCfg.features?.allowNewSubmissions === false) {
              return Response.json({
                success: false,
                submissionsPaused: true,
                error: 'নতুন আবেদন জমা দেয়া সাময়িকভাবে অ্যাডমিন কর্তৃক বন্ধ রাখা হয়েছে।'
              }, { status: 403, headers: APP_HEADERS });
            }
          }

          if (STATUS_ONLY_ACTIONS.has(action)) {
            const targetId = String(raw.appId || raw.app_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
            if (!targetId) {
              return Response.json({ success: false, error: 'appId প্রয়োজন।' }, { status: 400, headers: APP_HEADERS });
            }

            const casOutcome = await r2UpdateJsonWithCas(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }), async (idx) => {
              const appsMap = { ...(idx?.apps || {}) };
              const rawExisting = appsMap[targetId];
              if (!rawExisting) {
                return { abort: true, result: { ok: false, status: 404, error: 'আবেদনটি পাওয়া যায়নি।' } };
              }
              const existing = parseSurveyApplicationDoc(rawExisting);
              if (!authIsAdmin && existing.roomCode !== authRoom) {
                return { abort: true, result: { ok: false, status: 404, error: 'আবেদনটি পাওয়া যায়নি।' } };
              }
              const expectedMs = Number(raw.expectedUpdatedAtMs ?? raw.expected_updated_at_ms ?? 0);
              if (!raw.force && expectedMs > 0 && existing.updatedAtMs && Number(existing.updatedAtMs) !== expectedMs) {
                return {
                  abort: true,
                  result: {
                    ok: false,
                    status: 409,
                    conflict: true,
                    locked: action === 'claim',
                    error: 'এই আবেদনটি একই সময়ে অন্য ডিভাইসে ক্লেইম বা আপডেট হয়েছে — রিফ্রেশ করে আবার চেষ্টা করুন।',
                    application: existing
                  }
                };
              }
              const actionColName = String(raw.collector_name || raw.collectorName || '').trim();
              if (actionColName) {
                const actionRoom = authIsAdmin
                  ? normalizeWorkerRoomCode(raw.room_code || raw.roomCode || existing.roomCode || 'FC-101')
                  : authRoom;
                const blocked = await getRoomBlockedCollectors(actionRoom);
                if (blocked.some(b => b.toLowerCase() === actionColName.toLowerCase())) {
                  return { abort: true, result: { ok: false, status: 403, error: `সহকারী "${actionColName}"-এর এক্সেস স্থগিত করা হয়েছে।` } };
                }
              }

              const nextRec = { ...existing, updatedAtMs: now };
              if (action === 'claim') {
                const actor = String(raw.claimedBy || raw.claimed_by || 'operator').slice(0, 64);
                const lockAgeMs = now - (existing.claimedAtMs || 0);
                if (
                  !raw.force
                  && existing.queueStatus === 'in_progress'
                  && existing.claimedBy
                  && existing.claimedBy !== actor
                  && lockAgeMs < 15 * 60 * 1000
                ) {
                  return {
                    abort: true,
                    result: {
                      ok: false,
                      status: 409,
                      locked: true,
                      error: `এই আবেদনটি ইতিমধ্যেই অন্য ডিভাইসে (${existing.claimedBy}) চলমান আছে।`,
                      application: existing
                    }
                  };
                }
                nextRec.queueStatus = nextRec.queue_status = 'in_progress';
                nextRec.claimedBy = nextRec.claimed_by = actor;
                nextRec.claimedAtMs = now;
                nextRec.fixNote = nextRec.fix_note = '';
              } else if (action === 'release') {
                nextRec.queueStatus = nextRec.queue_status = 'queued';
                nextRec.claimedBy = nextRec.claimed_by = '';
                nextRec.claimedAtMs = 0;
              } else if (action === 'needs_fix') {
                nextRec.queueStatus = nextRec.queue_status = 'needs_fix';
                nextRec.claimedBy = nextRec.claimed_by = '';
                const fNote = String(raw.fixNote || raw.fix_note || 'তথ্য সংশোধন প্রয়োজন').slice(0, 400);
                nextRec.fixNote = nextRec.fix_note = fNote;
              } else if (action === 'link_family_id') {
                const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id || '').replace(/[^0-9]/g, '').slice(0, 64);
                if (gfid) nextRec.govFamilyId = nextRec.gov_family_id = gfid;
              } else if (action === 'submitted') {
                const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id || existing.govFamilyId || '').replace(/[^0-9]/g, '').slice(0, 64);
                nextRec.queueStatus = nextRec.queue_status = 'submitted';
                nextRec.submittedAtMs = now;
                if (gfid) nextRec.govFamilyId = nextRec.gov_family_id = gfid;
                // Bookmarklet has read-only access to application fields; only Clone App may supply payload updates
                if (!isBookmarkletClient && raw.payload && typeof raw.payload === 'object') {
                  nextRec.payload = stripLargePayloadFields({ ...(existing.payload || {}), ...raw.payload });
                }
                if (!isBookmarkletClient && Number.isFinite(Number(raw.memberCount)) && Number(raw.memberCount) > 0) {
                  const mc = Math.round(Number(raw.memberCount));
                  nextRec.memberCount = nextRec.member_count = mc;
                }
              }
              appsMap[targetId] = compactAppSummaryEntry(nextRec);
              return { data: { apps: appsMap }, result: { ok: true, application: nextRec } };
            });

            if (!casOutcome || !casOutcome.ok) {
              return Response.json({
                success: false,
                ...(casOutcome?.conflict ? { conflict: true } : {}),
                ...(casOutcome?.locked ? { locked: true } : {}),
                error: casOutcome?.error || 'আবেদন আপডেট ব্যর্থ হয়েছে।',
                ...(casOutcome?.application ? { application: casOutcome.application } : {})
              }, { status: casOutcome?.status || 409, headers: APP_HEADERS });
            }

            const updatedIndexDoc = casOutcome.application;
            const hasFullIdxPayload = Boolean(updatedIndexDoc.payload && (updatedIndexDoc.payload._manualOnlyMode || updatedIndexDoc.payload.step5 || updatedIndexDoc.payload.step8_eligibility || updatedIndexDoc.payload.step9_members));
            const prevFullDoc = hasFullIdxPayload
              ? null
              : await r2ReadJson(env, `apps/docs/${targetId}.json`, null).catch(() => null);
            const updatedDoc = prevFullDoc
              ? parseSurveyApplicationDoc({
                  ...prevFullDoc,
                  ...updatedIndexDoc,
                  payload: (action === 'submitted' && !isBookmarkletClient && raw.payload && typeof raw.payload === 'object')
                    ? stripLargePayloadFields({ ...(prevFullDoc.payload || {}), ...raw.payload })
                    : (prevFullDoc.payload || updatedIndexDoc.payload || {})
                })
              : updatedIndexDoc;
            const actionRoom = authIsAdmin
              ? normalizeWorkerRoomCode(raw.room_code || raw.roomCode || updatedDoc.roomCode || 'FC-101')
              : authRoom;
            // Commit per-app doc + room shard + room realtime signal synchronously for read-after-write consistency
            const compactActionEntry = compactAppSummaryEntry(updatedDoc);
            await Promise.all([
              r2PutJson(env, `apps/docs/${targetId}.json`, updatedDoc).catch(() => {}),
              r2SyncRoomAppsShard(env, actionRoom, (roomMap) => {
                roomMap[targetId] = compactActionEntry;
              }, ctx),
              emitWorkerRoomSyncSignal(env, actionRoom, 'application_status', `🔄 কিউ আপডেট: ${updatedDoc.applicantNameBn || updatedDoc.canonicalDocNumber || updatedDoc.appId} (${updatedDoc.queueStatus})`, {
                appId: updatedDoc.appId,
                canonicalDocNumber: updatedDoc.canonicalDocNumber,
                govFamilyId: updatedDoc.govFamilyId,
                queueStatus: updatedDoc.queueStatus,
                claimedBy: updatedDoc.claimedBy,
                fixNote: updatedDoc.fixNote,
                updatedAtMs: updatedDoc.updatedAtMs
              }, {
                senderName: updatedDoc.claimedBy || updatedDoc.collectorName || 'পোর্টাল অপারেটর',
                senderClient: 'bookmarklet',
                senderId: updatedDoc.claimedBy || 'portal_sync'
              })
            ]);
            const bgSync = mirrorApplicationStatusToHouseAndCard(env, updatedDoc, { fixNote: updatedDoc.fixNote });
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(bgSync);
            else await bgSync;
            return Response.json({ success: true, application: updatedDoc }, { headers: APP_HEADERS });
          }

          // Upsert full application payload (from Web Clone Form / Scanner)
          const payload = (raw.payload && typeof raw.payload === 'object') ? raw.payload : raw;
          const suppliedRoomRaw = raw.room_code || raw.roomCode || payload.room_code || payload.roomCode || '';
          const requestedRoom = normalizeWorkerRoomCode(suppliedRoomRaw || authRoom);
          if (!authIsAdmin && requestedRoom !== authRoom) {
            return Response.json({ success: false, error: 'এই রুমের আবেদন সম্পাদনার অনুমতি নেই।' }, { status: 403, headers: APP_HEADERS });
          }
          const step1 = payload.step1 || {};
          const step2 = payload.step2 || {};
          const step4 = payload.step4 || {};
          const members = Array.isArray(payload.step9_members) ? payload.step9_members : (Array.isArray(payload.members) ? payload.members : []);

          const docType = String(step1.docType || raw.doc_type || payload.doc_type || 'nid') === 'birth_certificate' ? 'birth_certificate' : 'nid';
          const dob = standardizeDate(step1.dob || raw.dob || payload.dob || '');
          const canonicalDoc = canonicalizeApplicationDocNumber(
            step1.docNumber || raw.canonical_doc_number || raw.doc_number || raw.nid_number || raw.birth_reg_no || payload.doc_number || '',
            dob,
            docType
          );

          const requestedStatus = String(raw.queue_status || raw.queueStatus || 'queued').toLowerCase();
          const queueStatus = ALLOWED_APPLICATION_STATUSES.has(requestedStatus) ? requestedStatus : 'queued';
          if (queueStatus !== 'draft' && canonicalDoc.length < 10) {
            return Response.json({
              success: false,
              error: 'কিউতে পাঠাতে সঠিক ১০ বা ১৭ ডিজিটের NID / জন্ম নিবন্ধন নম্বর দিন (অথবা ১৩ ডিজিট হলে জন্ম তারিখ দিন)।'
            }, { status: 400, headers: APP_HEADERS });
          }

          const rawAppId = String(raw.appId || raw.app_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
          const appId = makeApplicationId(canonicalDoc, rawAppId);
          const replacesDraftRaw = String(raw.replaces_draft_id || raw.replacesDraftId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
          const replacesDraftId = replacesDraftRaw || ((rawAppId && rawAppId !== appId && /^(oa_|DRAFT_)/.test(rawAppId)) ? rawAppId : '');
          const idxReadBefore = await r2ReadWithEtag(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }));
          const idxBefore = idxReadBefore?.data || { apps: {} };
          const existingApp = idxBefore?.apps?.[appId] ? parseSurveyApplicationDoc(idxBefore.apps[appId]) : null;
          if (existingApp && !authIsAdmin && existingApp.roomCode !== authRoom) {
            return Response.json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
          }
          let migratedPrevMedia = null;
          let shouldDeleteReplacedDraft = false;
          if (
            replacesDraftId
            && replacesDraftId !== appId
            && /^(oa_|DRAFT_|APP_)/.test(replacesDraftId)
            && idxBefore?.apps?.[replacesDraftId]
          ) {
            const prevDraft = parseSurveyApplicationDoc(idxBefore.apps[replacesDraftId]);
            if (prevDraft.queueStatus === 'draft' && (authIsAdmin || prevDraft.roomCode === authRoom)) {
              shouldDeleteReplacedDraft = true;
              migratedPrevMedia = await r2ReadJson(env, `apps/media/${replacesDraftId}.json`, null).catch(() => null);
            }
          }

          if (raw.checkDuplicateOnly) {
            return Response.json({ success: true, exists: Boolean(existingApp), application: existingApp }, { headers: APP_HEADERS });
          }

          if (existingApp && existingApp.queueStatus === 'submitted' && !raw.forceOverwrite) {
            if (raw.source === 'bookmarklet' && (raw.govFamilyId || raw.gov_family_id)) {
              const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id).replace(/[^0-9]/g, '').slice(0, 64);
              if (gfid && gfid !== existingApp.govFamilyId) {
                await r2UpdateJsonWithCas(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }), (idx) => {
                  const appsMap = { ...(idx?.apps || {}) };
                  if (appsMap[appId]) {
                    appsMap[appId] = compactAppSummaryEntry({ ...parseSurveyApplicationDoc(appsMap[appId]), govFamilyId: gfid, gov_family_id: gfid, updatedAtMs: now });
                  }
                  return { data: { apps: appsMap }, result: { ok: true } };
                }, 6, idxReadBefore).catch(() => {});
                existingApp.govFamilyId = gfid;
                await r2PutJson(env, `apps/docs/${appId}.json`, existingApp).catch(() => {});
              }
              return Response.json({ success: true, updatedExisting: true, application: existingApp }, { headers: APP_HEADERS });
            }
            return Response.json({
              success: false,
              duplicate: true,
              error: `এই NID/BRC (${canonicalDoc}) ইতিমধ্যেই সরকারি পোর্টালে সাবমিট করা হয়েছে (Family ID: ${existingApp.govFamilyId || 'সংরক্ষিত'})।`,
              application: existingApp
            }, { status: 409, headers: APP_HEADERS });
          }
          if (
            existingApp
            && existingApp.queueStatus === 'queued'
            && queueStatus === 'draft'
            && !raw.forceOverwrite
          ) {
            return Response.json({
              success: false,
              duplicate: true,
              error: `এই NID/BRC (${canonicalDoc}) ইতিমধ্যেই কিউতে পাঠানো হয়েছে — ড্রাফট হিসেবে ওভাররাইট করা যাবে না।`,
              application: existingApp
            }, { status: 409, headers: APP_HEADERS });
          }
          const existingLockAgeMs = now - (existingApp?.claimedAtMs || 0);
          if (
            existingApp
            && existingApp.queueStatus === 'in_progress'
            && existingApp.claimedBy
            && (queueStatus === 'queued' || queueStatus === 'draft')
            && existingLockAgeMs < 15 * 60 * 1000
            && !raw.forceOverwrite
          ) {
            return Response.json({
              success: false,
              locked: true,
              error: `এই আবেদনটি বর্তমানে অপারেটর (${existingApp.claimedBy}) পূরণ করছেন — এখন ওভাররাইট করা যাবে না।`,
              application: existingApp
            }, { status: 409, headers: APP_HEADERS });
          }

          const colNameForCheck = String(raw.collector_name || raw.collectorName || '').trim();
          const roomForCheck = requestedRoom;
          if (colNameForCheck && roomForCheck) {
            const blocked = await getRoomBlockedCollectors(roomForCheck);
            if (blocked.some(b => b.toLowerCase() === colNameForCheck.toLowerCase())) {
              return Response.json({ success: false, error: `সহকারী "${colNameForCheck}"-এর এক্সেস স্থগিত করা হয়েছে।` }, { status: 403, headers: APP_HEADERS });
            }
          }

          const media = raw.media && typeof raw.media === 'object' ? raw.media : null;
          const existingFlagsSet = new Set(String(existingApp?.photoFlags || '').split(',').map(s => s.trim()).filter(Boolean));
          const MEDIA_FIELD_SPECS = [
            { key: 'photo_data', camel: 'photoData', flag: 'photo' },
            { key: 'signature_data', camel: 'signatureData', flag: 'signature' },
            { key: 'house_data', camel: 'houseData', flag: 'house' },
            { key: 'nid_front_data', camel: 'nidFrontData', flag: 'nid_ref' },
            { key: 'nid_back_data', camel: 'nidBackData', flag: 'nid_back' }
          ];
          const clearedMediaSpecs = media
            ? MEDIA_FIELD_SPECS.filter((sp) => (
              (Object.prototype.hasOwnProperty.call(media, sp.camel) || Object.prototype.hasOwnProperty.call(media, sp.key))
              && !String(media[sp.camel] ?? media[sp.key] ?? '').trim()
            ))
            : [];
          for (const sp of clearedMediaSpecs) existingFlagsSet.delete(sp.flag);
          let mediaSavedOk = false;
          let mediaError = '';
          const mediaErrors = [];
          const uploadedMediaFlags = [];
          const omittedMediaFields = [];
          if (migratedPrevMedia && !(media && (media.photoData || media.signatureData || media.houseData || media.nidFrontData || media.nidBackData))) {
            const migratedPayload = { ...migratedPrevMedia, appId, updatedAtMs: now };
            for (const sp of clearedMediaSpecs) {
              delete migratedPayload[sp.key];
              delete migratedPayload[sp.camel];
            }
            const migratedOk = await r2PutJson(env, `apps/media/${appId}.json`, migratedPayload).catch(() => false);
            if (migratedOk) {
              mediaSavedOk = true;
              if (migratedPayload.photoData || migratedPayload.photo_data) existingFlagsSet.add('photo');
              if (migratedPayload.signatureData || migratedPayload.signature_data) existingFlagsSet.add('signature');
              if (migratedPayload.houseData || migratedPayload.house_data) existingFlagsSet.add('house');
              if (migratedPayload.nidFrontData || migratedPayload.nid_front_data) existingFlagsSet.add('nid_ref');
              if (migratedPayload.nidBackData || migratedPayload.nid_back_data) existingFlagsSet.add('nid_back');
            }
          }
          if ((media && (media.photoData || media.signatureData || media.houseData || media.nidFrontData || media.nidBackData)) || (existingApp && clearedMediaSpecs.length > 0)) {
            const MEDIA_BUDGET_BYTES = 900000;
            const PER_FIELD_CAP_BYTES = {
              photo_data: 380 * 1024,
              signature_data: 230 * 1024,
              house_data: 380 * 1024,
              nid_front_data: 380 * 1024,
              nid_back_data: 380 * 1024
            };
            const rawMediaItems = [
              { key: 'photo_data', camel: 'photoData', flag: 'photo', val: media.photoData ? String(media.photoData) : '' },
              { key: 'signature_data', camel: 'signatureData', flag: 'signature', val: media.signatureData ? String(media.signatureData) : '' },
              { key: 'house_data', camel: 'houseData', flag: 'house', val: media.houseData ? String(media.houseData) : '' },
              { key: 'nid_front_data', camel: 'nidFrontData', flag: 'nid_ref', val: media.nidFrontData ? String(media.nidFrontData) : '' },
              { key: 'nid_back_data', camel: 'nidBackData', flag: 'nid_back', val: media.nidBackData ? String(media.nidBackData) : '' }
            ].filter((it) => Boolean(it.val));

            const byteLen = (s) => new TextEncoder().encode(s).length;
            const isValidStoredImageMediaValue = (val) => {
              const s = String(val || '').trim();
              if (!s) return false;
              if (/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) return true;
              if (/^https:\/\/[^\s"'<>]+$/i.test(s)) return true;
              return false;
            };
            const keptItems = [];
            for (const it of rawMediaItems) {
              if (!isValidStoredImageMediaValue(it.val)) {
                omittedMediaFields.push(it.flag);
                mediaErrors.push(`${it.flag} (invalid image format — JPG/PNG/WebP required)`);
                continue;
              }
              const sz = byteLen(it.val);
              const cap = PER_FIELD_CAP_BYTES[it.key] || 380 * 1024;
              if (sz > cap) {
                omittedMediaFields.push(it.flag);
                mediaErrors.push(`${it.flag} (${Math.round(sz / 1024)}KB > ${Math.round(cap / 1024)}KB limit)`);
              } else {
                keptItems.push(it);
              }
            }
            let totalMediaBytes = keptItems.reduce((sum, it) => sum + byteLen(it.val), 0);
            const dropOrder = ['nid_back_data', 'nid_front_data', 'house_data', 'signature_data', 'photo_data'];
            for (const dropKey of dropOrder) {
              if (totalMediaBytes <= MEDIA_BUDGET_BYTES) break;
              const idx = keptItems.findIndex((it) => it.key === dropKey);
              if (idx !== -1) {
                totalMediaBytes -= byteLen(keptItems[idx].val);
                omittedMediaFields.push(keptItems[idx].flag);
                mediaErrors.push(`${keptItems[idx].flag} (total > 900KB budget)`);
                keptItems.splice(idx, 1);
              }
            }
            let savedMediaHash = String(existingApp?.mediaHash || existingApp?.media_hash || '').trim();
            if (keptItems.length > 0 || (existingApp && clearedMediaSpecs.length > 0)) {
              try {
                const prevMedia = await r2ReadJson(env, `apps/media/${appId}.json`, () => ({ app_id: appId })).catch(() => ({ app_id: appId }));
                const nextMedia = { ...(prevMedia || {}), app_id: appId, updated_at_ms: now };
                // Migrate any legacy snake_case keys to canonical camelCase to eliminate 2x R2 storage bloat
                for (const sp of MEDIA_FIELD_SPECS) {
                  if (!nextMedia[sp.camel] && nextMedia[sp.key]) nextMedia[sp.camel] = nextMedia[sp.key];
                  delete nextMedia[sp.key];
                }
                for (const sp of clearedMediaSpecs) {
                  delete nextMedia[sp.key];
                  delete nextMedia[sp.camel];
                }
                for (const it of keptItems) {
                  nextMedia[it.camel] = it.val;
                  delete nextMedia[it.key];
                }
                savedMediaHash = computeMediaBundleHash(nextMedia);
                nextMedia.mediaHash = savedMediaHash;
                const putRes = await r2PutJson(env, `apps/media/${appId}.json`, nextMedia);
                if (putRes) {
                  mediaSavedOk = true;
                  for (const it of keptItems) uploadedMediaFlags.push(it.flag);
                } else {
                  mediaError = 'Cloudflare R2 media bundle save failed';
                }
              } catch (mErr) {
                mediaError = `R2 media save error: ${mErr?.message || mErr}`;
                console.error('[WorkerApplications] Media bundle save error:', mediaError);
              }
            } else if (mediaErrors.length) {
              mediaError = mediaErrors.join('; ');
            }
            if (savedMediaHash) raw._computedMediaHash = savedMediaHash;
          }

          const photoFlagsSet = new Set([...existingFlagsSet, ...uploadedMediaFlags]);
          const photoFlagsList = ['photo', 'signature', 'house', 'nid_ref', 'nid_back'].filter((f) => photoFlagsSet.has(f));
          const photoFlags = photoFlagsList.join(',');

          const nameBn = String(step2.nameBn || raw.applicant_name_bn || raw.name_bn || payload.name_bn || '').trim();
          const nameEn = String(step2.nameEn || raw.applicant_name_en || raw.name_en || payload.name_en || '').trim().toUpperCase();
          const mobileNumber = normalizeDigits(step2.mobile || raw.mobile_number || payload.mobile_number || '').replace(/[^0-9]/g, '').slice(0, 15);
          const village = String(step4.village || raw.village || '').trim();

          const normalizedPayload = stripLargePayloadFields({
            ...payload,
            app_id: appId,
            canonical_doc_number: canonicalDoc,
            doc_type: docType,
            dob,
            step1: { ...step1, docType, docNumber: canonicalDoc, dob },
            step2: { ...step2, nameBn, nameEn, mobile: mobileNumber },
            step9_members: members
          });
          const serializedPayload = serializeSafePayloadJson(normalizedPayload);
          if (!serializedPayload.ok) {
            return Response.json({
              success: false,
              error: 'আবেদনের পেলোড ডেটা অতিরিক্ত বড় (সর্বোচ্চ সীমা অতিক্রম করেছে)।'
            }, { status: 413, headers: APP_HEADERS });
          }

          const declaredTotal = Number(raw.member_count ?? raw.memberCount ?? payload.step5?.totalMembers ?? 0) || 0;
          const computedMemberCount = Math.max(declaredTotal, (nameBn || nameEn || canonicalDoc) ? (members.length + 1) : members.length);
          const savedParsed = buildSurveyApplicationRecord({
            app_id: appId,
            canonical_doc_number: canonicalDoc,
            doc_type: docType,
            applicant_name_bn: nameBn,
            applicant_name_en: nameEn,
            dob,
            mobile_number: mobileNumber,
            queue_status: queueStatus,
            collector_name: String(raw.collector_name || raw.collectorName || existingApp?.collectorName || 'ফিল্ড সহকারী').trim().slice(0, 64),
            collector_id: String(raw.collector_id || raw.collectorId || existingApp?.collectorId || '').trim().slice(0, 64),
            room_code: requestedRoom,
            claimed_by: queueStatus === 'queued' ? '' : (existingApp?.claimedBy || ''),
            claimed_at_ms: queueStatus === 'queued' ? 0 : (existingApp?.claimedAtMs || 0),
            submitted_at_ms: queueStatus === 'submitted' ? (existingApp?.submittedAtMs || now) : (existingApp?.submittedAtMs || 0),
            gov_family_id: String(raw.gov_family_id || raw.govFamilyId || existingApp?.govFamilyId || '').trim(),
            fix_note: queueStatus === 'queued' ? '' : (existingApp?.fixNote || ''),
            readiness_pct: Number(raw.readiness_pct ?? raw.readinessPct ?? existingApp?.readinessPct ?? 0) || 0,
            member_count: computedMemberCount,
            has_photos: photoFlagsList.length > 0,
            photo_flags: photoFlags,
            media_hash: String(raw._computedMediaHash || existingApp?.mediaHash || existingApp?.media_hash || ''),
            village,
            lat: raw.lat ?? existingApp?.lat ?? null,
            lng: raw.lng ?? existingApp?.lng ?? null,
            accuracy: raw.accuracy ?? payload.step11_notes?.gps?.accuracy ?? null,
            geo_recorded_at: String(raw.geo_recorded_at || raw.geoRecordedAt || (payload.step11_notes?.gps?.timestamp ? new Date(Number(payload.step11_notes.gps.timestamp)).toISOString() : '') || '').trim(),
            plus_code: String(raw.plus_code || raw.plusCode || existingApp?.plusCode || '').trim(),
            created_at_ms: existingApp?.createdAtMs || now,
            updated_at_ms: now,
            payload: normalizedPayload,
            payload_json_str: serializedPayload.json
          });

          await r2PutJson(env, `apps/docs/${appId}.json`, savedParsed);
          const compactSaved = compactAppSummaryEntry(savedParsed);
          await r2UpdateJsonWithCas(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }), (idx) => {
            const appsMap = { ...(idx?.apps || {}) };
            if (shouldDeleteReplacedDraft && replacesDraftId) delete appsMap[replacesDraftId];
            appsMap[appId] = compactSaved;
            return { data: { apps: appsMap }, result: { ok: true } };
          }, 6, idxReadBefore);
          await r2SyncRoomAppsShard(env, requestedRoom, (roomMap) => {
            if (shouldDeleteReplacedDraft && replacesDraftId) delete roomMap[replacesDraftId];
            roomMap[appId] = compactSaved;
          }, ctx);
          if (shouldDeleteReplacedDraft && replacesDraftId) {
            const bucket = getMediaBucket(env);
            if (bucket && typeof bucket.delete === 'function') {
              await Promise.allSettled([
                bucket.delete(`apps/docs/${replacesDraftId}.json`),
                bucket.delete(`apps/media/${replacesDraftId}.json`)
              ]);
            }
          }

          const validLat = savedParsed.lat !== null && Number.isFinite(Number(savedParsed.lat)) && Number(savedParsed.lat) >= -90 && Number(savedParsed.lat) <= 90;
          const validLng = savedParsed.lng !== null && Number.isFinite(Number(savedParsed.lng)) && Number(savedParsed.lng) >= -180 && Number(savedParsed.lng) <= 180;
          const hasValidGps = validLat && validLng && !(Number(savedParsed.lat) === 0 && Number(savedParsed.lng) === 0) && Boolean(nameBn || nameEn);
          const houseStatus = queueStatus === 'submitted' ? 'COMPLETED' : (queueStatus === 'needs_fix' ? 'INCOMPLETE_ACTIONABLE' : 'IN_PROGRESS');
          const houseDocId = canonicalDoc ? `nid_${canonicalDoc}` : appId;
          if (queueStatus === 'queued') {
            await emitWorkerRoomSyncSignal(env, savedParsed.roomCode || 'FC-101', hasValidGps ? 'survey_house_saved' : 'application_queued', `📋 নতুন কিউ আবেদন: ${nameBn || nameEn || canonicalDoc}${village ? ` (${village})` : ''}`, {
              docId: houseDocId,
              appId: savedParsed.appId,
              canonicalDocNumber: canonicalDoc,
              ladyName: nameBn || nameEn,
              nid: canonicalDoc,
              contactPhone: mobileNumber,
              village,
              ...(hasValidGps ? { lat: Number(savedParsed.lat), lng: Number(savedParsed.lng), plusCode: savedParsed.plusCode || '' } : {}),
              survey_status: houseStatus,
              queueStatus: 'queued',
              collectorName: savedParsed.collectorName || '',
              updatedAtMs: now,
              source: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app'
            }, {
              senderName: savedParsed.collectorName || 'ফিল্ড সহকারী',
              senderClient: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app',
              senderId: `clone_${savedParsed.collectorId || 'app'}`
            });
          } else if (queueStatus === 'submitted' || queueStatus === 'needs_fix') {
            await emitWorkerRoomSyncSignal(env, savedParsed.roomCode || 'FC-101', 'application_status', `🔄 আবেদন আপডেট: ${nameBn || nameEn || canonicalDoc} (${queueStatus})`, {
              appId: savedParsed.appId,
              canonicalDocNumber: canonicalDoc,
              govFamilyId: savedParsed.govFamilyId,
              queueStatus,
              updatedAtMs: now
            }, {
              senderName: savedParsed.collectorName || savedParsed.claimedBy || 'অপারেটর',
              senderClient: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app',
              senderId: raw.source === 'bookmarklet' ? 'bookmarklet_sync' : `clone_${savedParsed.collectorId || 'app'}`
            });
          } else {
            await bumpWorkerRoomVersion(env, savedParsed.roomCode || 'FC-101', { apps_ver: now });
          }

          if (hasValidGps || queueStatus !== 'draft') {
            const mirrorTask = (async () => {
              if (hasValidGps) {
                const housePatch = {
                  docId: houseDocId,
                  lady_name: (nameBn || nameEn).slice(0, 120),
                  primary_lady_name_bn: (nameBn || nameEn).slice(0, 120),
                  nid_number: canonicalDoc,
                  ...(savedParsed.govFamilyId ? { family_id: savedParsed.govFamilyId } : {}),
                  contact_phone: mobileNumber,
                  village: village.slice(0, 120),
                  lat: Number(savedParsed.lat),
                  lng: Number(savedParsed.lng),
                  plus_code: savedParsed.plusCode || '',
                  survey_status: houseStatus,
                  room_code: savedParsed.roomCode || 'FC-101',
                  collector_name: savedParsed.collectorName || '',
                  source: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app',
                  geo_recorded_at: savedParsed.geo_recorded_at || new Date(now).toISOString(),
                  updated_at: new Date(now).toISOString(),
                  ...(Number.isFinite(Number(savedParsed.accuracy)) && Number(savedParsed.accuracy) > 0 ? { accuracy: Math.round(Number(savedParsed.accuracy)) } : {})
                };
                const prevH = await r2ReadJson(env, `houses/docs/${houseDocId}.json`, null).catch(() => null);
                const appHouseRoom = normalizeWorkerRoomCode(savedParsed.roomCode || 'FC-101');
                if (authIsAdmin || !prevH || normalizeWorkerRoomCode(prevH.room_code || '') === appHouseRoom) {
                  await r2PutJson(env, `houses/docs/${houseDocId}.json`, { ...(prevH || {}), ...housePatch }).catch(() => {});
                  await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (idx) => {
                    const houses = { ...(idx?.houses || {}) };
                    const cards = { ...(idx?.cards || {}) };
                    const existingIdxH = houses[houseDocId];
                    if (!authIsAdmin && existingIdxH && normalizeWorkerRoomCode(existingIdxH.room_code || '') !== appHouseRoom) {
                      return { abort: true, result: { ok: false } };
                    }
                    houses[houseDocId] = compactSummaryEntry(houseDocId, { ...(existingIdxH || {}), ...housePatch });
                    return { data: { houses, cards }, result: { ok: true } };
                  }).catch(() => {});
                }
              } else {
                await mirrorApplicationStatusToHouseAndCard(env, savedParsed);
              }
            })();
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(mirrorTask);
            else await mirrorTask;
          }
          return Response.json({
            success: true,
            updatedExisting: Boolean(existingApp),
            mediaSaved: mediaSavedOk,
            ...(mediaError ? { mediaError } : {}),
            ...(mediaErrors.length ? { mediaErrors } : {}),
            omittedMediaFields,
            application: savedParsed
          }, { headers: APP_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: err.statusCode || 400, headers: APP_HEADERS });
        }
      }
    }

    // Collector Roster Block/Unblock API
    if (path === '/api/collectors') {
      if (request.method === 'GET') {
        const room = authIsAdmin
          ? normalizeWorkerRoomCode(url.searchParams.get('room') || 'FC-101')
          : authRoom;
        const blocked = await getRoomBlockedCollectors(room);
        const colEtag = makeWeakEtag('collectors', [room, blocked.join(',')]);
        const notModCol = checkConditionalNotModified(request, colEtag, CORS_HEADERS);
        if (notModCol) return notModCol;
        return Response.json({ success: true, room, blocked }, { headers: { ...CORS_HEADERS, ETag: colEtag } });
      }
      if (request.method === 'POST') {
        if (!authIsAdmin) {
          return Response.json({ success: false, error: 'কোঅর্ডিনেটর অ্যাডমিন অ্যাক্সেস প্রয়োজন।' }, { status: 403, headers: CORS_HEADERS });
        }
        const body = await request.json().catch(() => ({}));
        const room = normalizeWorkerRoomCode(body.room || body.roomCode || 'FC-101');
        const action = String(body.action || '').trim().toLowerCase();
        const collector = String(body.collector || body.collectorName || '').trim().slice(0, 64);
        if (!collector || !['block', 'unblock'].includes(action)) {
          return Response.json({ success: false, error: 'collector এবং action (block/unblock) প্রয়োজন।' }, { status: 400, headers: CORS_HEADERS });
        }
        const cur = await getRoomBlockedCollectors(room);
        const next = action === 'block'
          ? [...cur.filter(x => x.toLowerCase() !== collector.toLowerCase()), collector]
          : cur.filter(x => x.toLowerCase() !== collector.toLowerCase());
        const saved = await saveRoomBlockedCollectors(room, next);
        if (saved.ok) {
          await emitWorkerRoomSyncSignal(env, room, 'collector_access', `🛡️ সহকারী এক্সেস আপডেট: ${collector} (${action})`, {
            collector,
            action,
            blocked: saved.blocked
          }, {
            senderName: 'কোঅর্ডিনেটর',
            senderClient: 'bookmarklet',
            senderId: 'collector_admin'
          });
        }
        return Response.json({
          success: saved.ok,
          room,
          blocked: saved.blocked,
          ...(saved.error ? { error: saved.error } : {})
        }, { status: saved.ok ? 200 : 502, headers: CORS_HEADERS });
      }
    }

    if (path === '/api/pairing-code') {
      const PAIR_HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'no-store, no-cache, must-revalidate' };
      const now = Date.now();
      const ipHash = await hashWorkerDeviceSessionToken(String(request.headers.get('CF-Connecting-IP') || 'unknown'));
      const rateKey = `security/rate/pairing/${ipHash}.json`;
      const rateResult = await r2UpdateJsonWithCas(env, rateKey, () => ({ windowStartMs: now, count: 0 }), (current) => {
        const windowStartMs = Number(current?.windowStartMs || 0);
        const count = now - windowStartMs >= 5 * 60 * 1000 ? 0 : Number(current?.count || 0);
        if (count >= 12) return { abort: true, result: { limited: true } };
        return { data: { windowStartMs: count ? windowStartMs : now, count: count + 1 }, result: { limited: false } };
      });
      if (rateResult?.limited) {
        return Response.json({ success: false, error: 'অনেকবার পেয়ারিং চেষ্টা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।' }, {
          status: 429,
          headers: { ...PAIR_HEADERS, 'Retry-After': '300' }
        });
      }

      if (request.method === 'POST') {
        const canMintPairing = authIsAdmin || authMethod === 'collector_token' || authMethod === 'local_dev' || authSessionScopes.includes('invite');
        if (!canMintPairing) {
          return Response.json({ success: false, error: 'পেয়ারিং কোড তৈরি করতে কোঅর্ডিনেটর রুম টোকেন প্রয়োজন।' }, { status: 403, headers: PAIR_HEADERS });
        }
        const body = await request.json().catch(() => ({}));
        const requestedRoom = normalizeWorkerRoomCode(body.room || body.roomCode || authRoom);
        if (!authIsAdmin && requestedRoom !== authRoom) {
          return Response.json({ success: false, error: 'এই রুমের পেয়ারিং অনুমোদিত নয়।' }, { status: 403, headers: PAIR_HEADERS });
        }
        const pairing = {
          room: requestedRoom,
          collectorName: String(body.collectorName || '').trim().slice(0, 64),
          createdAtMs: now,
          expiresAtMs: now + PAIRING_CODE_TTL_MS,
          used: false
        };
        const code = generateWorkerPairingCode(12);
        const putRes = await r2PutJson(env, `pairing/${code}.json`, pairing).catch((err) => {
          console.error('[WorkerPairing] Could not persist pairing code:', err?.message || err);
          return null;
        });
        if (!putRes) {
          return Response.json({ success: false, error: 'পেয়ারিং কোড সংরক্ষণ করা যায়নি। আবার চেষ্টা করুন।' }, { status: 503, headers: PAIR_HEADERS });
        }
        const sweepP = sweepExpiredR2AuthArtifacts(env);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(sweepP);
        return Response.json({
          success: true,
          code,
          expiresAtMs: pairing.expiresAtMs,
          ttlSeconds: Math.round(PAIRING_CODE_TTL_MS / 1000)
        }, { headers: PAIR_HEADERS });
      }

      if (request.method === 'GET') {
        const code = String(url.searchParams.get('code') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!code || code.length < 4 || code.length > 16) {
          return Response.json({ success: false, error: 'সঠিক পেয়ারিং কোড দিন।' }, { status: 400, headers: PAIR_HEADERS });
        }
        const pKey = `pairing/${code}.json`;
        const cur = await r2ReadWithEtag(env, pKey, null);
        const rec = cur.exists ? cur.data : null;
        if (!rec || rec.used) {
          return Response.json({ success: false, error: 'পেয়ারিং কোড পাওয়া যায়নি বা ইতিমধ্যে ব্যবহৃত হয়েছে।' }, { status: 404, headers: PAIR_HEADERS });
        }
        if (now > Number(rec.expiresAtMs || 0)) {
          return Response.json({ success: false, error: 'পেয়ারিং কোডের মেয়াদ (৫ মিনিট) শেষ হয়েছে।' }, { status: 410, headers: PAIR_HEADERS });
        }
        const pairRoomInfo = await getEffectiveRoomAuthInfo(env, rec.room);
        if (pairRoomInfo.paused) {
          return Response.json({ success: false, roomPaused: true, error: `রুম "${pairRoomInfo.room}" সাময়িকভাবে স্থগিত করা হয়েছে।` }, { status: 403, headers: PAIR_HEADERS });
        }
        const consumedPut = await r2PutJson(env, pKey, { ...rec, used: true, usedAtMs: now }, {
          onlyIf: cur.etag ? { etagMatches: cur.etag } : undefined
        }).catch((err) => {
          console.error('[WorkerPairing] Could not consume pairing code:', err?.message || err);
          return null;
        });
        if (!consumedPut) {
          return Response.json({ success: false, error: 'পেয়ারিং কোড ইতিমধ্যে ব্যবহৃত হয়েছে।' }, { status: 409, headers: PAIR_HEADERS });
        }
        const sessionToken = generateWorkerDeviceSessionToken();
        const tokenHash = await hashWorkerDeviceSessionToken(sessionToken);
        const expiresAtMs = now + DEVICE_SESSION_TTL_MS;
        try {
          await r2PutJson(env, `auth/sessions/${tokenHash}.json`, {
            room: normalizeWorkerRoomCode(rec.room),
            collectorName: String(rec.collectorName || '').slice(0, 64),
            scopes: ['applications', 'cards', 'houses', 'room', 'ocr'],
            createdAtMs: now,
            expiresAtMs
          });
        } catch (err) {
          console.error('[WorkerPairing] Could not persist device session:', err?.message || err);
          return Response.json({ success: false, error: 'ডিভাইস সেশন তৈরি করা যায়নি। পুনরায় পেয়ার করুন।' }, { status: 503, headers: PAIR_HEADERS });
        }
        return Response.json({
          success: true,
          sessionToken,
          expiresAtMs,
          room: normalizeWorkerRoomCode(rec.room),
          collectorName: String(rec.collectorName || '').slice(0, 64)
        }, { headers: PAIR_HEADERS });
      }
    }

    // AI-Powered Rejection-Prevention Supervisor Review (strictly token-authorized, admin kill-switch aware, rate-limited & size-capped)
    if (path === '/api/supervisor-review' && request.method === 'POST') {
      try {
        const supAuthorized = authIsAdmin || authMethod === 'device_session' || authMethod === 'collector_token' || authMethod === 'local_dev';
        if (!supAuthorized) {
          return Response.json({ success: false, authRequired: true, error: '🔒 AI সুপারভাইজার ব্যবহার করতে বৈধ রুম টোকেন বা ডিভাইস সেশন প্রয়োজন।' }, { status: 403, headers: CORS_HEADERS });
        }
        if (!authIsAdmin) {
          const supRemoteCfg = await readAdminRemoteConfig(env);
          if (supRemoteCfg.features?.aiSupervisor === false) {
            return Response.json({ success: false, disabled: true, error: 'AI সুপারভাইজার সাময়িকভাবে অ্যাডমিন কর্তৃক বন্ধ রাখা হয়েছে।' }, { status: 503, headers: CORS_HEADERS });
          }
        }
        const clSup = Number(request.headers.get('content-length') || 0);
        if (clSup > 3 * 1024 * 1024) {
          return Response.json({ success: false, error: 'Supervisor payload exceeds 3 MB limit.' }, { status: 413, headers: CORS_HEADERS });
        }
        if (authMethod !== 'local_dev') {
          const nowS = Date.now();
          const ipHashS = await hashWorkerDeviceSessionToken(String(request.headers.get('CF-Connecting-IP') || authRoom || 'unknown'));
          const rateS = await r2UpdateJsonWithCas(env, `security/rate/supervisor/${ipHashS}.json`, () => ({ windowStartMs: nowS, count: 0 }), (cur) => {
            const ws = Number(cur?.windowStartMs || 0);
            const cnt = nowS - ws >= 60 * 60 * 1000 ? 0 : Number(cur?.count || 0);
            if (cnt >= 90) return { abort: true, result: { limited: true } };
            return { data: { windowStartMs: cnt ? ws : nowS, count: cnt + 1 }, result: { limited: false } };
          }).catch(() => ({ limited: false }));
          if (rateS?.limited) {
            return Response.json({ success: false, error: 'সুপারভাইজার রিভিউ রেট লিমিট অতিক্রম করেছে — পরে চেষ্টা করুন।' }, { status: 429, headers: { ...CORS_HEADERS, 'Retry-After': '1800' } });
          }
        }
        const rawSupText = await request.text();
        if (rawSupText.length > 3 * 1024 * 1024) {
          return Response.json({ success: false, error: 'Supervisor payload exceeds 3 MB limit.' }, { status: 413, headers: CORS_HEADERS });
        }
        const body = JSON.parse(rawSupText || '{}');
        const payload = (body && typeof body.payload === 'object' && body.payload) ? body.payload : (body || {});
        const context = (body && typeof body.context === 'object' && body.context) ? body.context : {};
        const result = await handleSupervisorReview(payload, context, env);
        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json({
          success: false,
          error: err?.message || 'Supervisor review failed'
        }, { status: 400, headers: CORS_HEADERS });
      }
    }

    // ==================== ADMIN CONTROL PLANE API (/api/admin/*) ====================
    if (path.startsWith('/api/admin/')) {
      const ADMIN_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache'
      };
      const now = Date.now();

      // Helper to collect all known rooms across env tokens, dynamic registry, R2 rooms/, and apps index
      const buildAdminRoomRoster = async (appsListOpt = null) => {
        const envMap = parseWorkerRoomTokenMap(env.FC_COLLECTOR_ROOM_TOKENS);
        const reg = await readAdminRoomRegistry(env, { bypassCache: true });
        const roomNames = new Set([...envMap.keys(), ...Object.keys(reg.rooms || {})]);
        const bucket = getMediaBucket(env);
        if (typeof bucket.list === 'function') {
          const listing = await bucket.list({ prefix: 'rooms/', limit: 200 }).catch(() => null);
          for (const obj of (listing?.objects || [])) {
            const m = String(obj?.key || '').match(/^rooms\/([^/]+)\//);
            if (m && m[1]) roomNames.add(normalizeWorkerRoomCode(m[1]));
          }
        }
        let appsArr = appsListOpt;
        if (!Array.isArray(appsArr)) {
          const appIdx = await r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} })).catch(() => ({ apps: {} }));
          appsArr = Object.values(appIdx?.apps || {}).map((a) => parseSurveyApplicationDoc(a));
        }
        const appCountByRoom = {};
        for (const a of appsArr) {
          const rc = normalizeWorkerRoomCode(a.roomCode || 'FC-101');
          roomNames.add(rc);
          appCountByRoom[rc] = (appCountByRoom[rc] || 0) + 1;
        }
        const roomsOut = [];
        for (const rc of Array.from(roomNames).sort()) {
          const envToks = envMap.get(rc) ? Array.from(envMap.get(rc)) : [];
          const regEntry = reg.rooms[rc] || {};
          const dynToks = Array.isArray(regEntry.tokens) ? regEntry.tokens : [];
          const [stateDoc, peersList, blockedList] = await Promise.all([
            r2ReadJson(env, roomStateKey(rc), null).catch(() => null),
            readWorkerRoomPeersList(rc, now, env, {}).catch(() => []),
            getRoomBlockedCollectors(rc).catch(() => [])
          ]);
          const meta = stateDoc?.meta || {};
          const lastActivityMs = Math.max(
            Number(meta.last_msg_ts || 0),
            Number(meta.apps_ver || 0),
            Number(meta.houses_ver || 0),
            Number(regEntry.updatedAtMs || 0)
          );
          roomsOut.push({
            room: rc,
            label: String(regEntry.label || ''),
            paused: Boolean(regEntry.paused),
            envTokenCount: envToks.length,
            hasEnvTokens: envToks.length > 0,
            dynamicTokens: dynToks,
            dynamicTokenCount: dynToks.length,
            totalTokenCount: envToks.length + dynToks.length,
            onlinePeers: peersList.length,
            peers: peersList,
            blockedCollectors: blockedList,
            appCount: appCountByRoom[rc] || 0,
            lastActivityMs,
            isStrayTestRoom: envToks.length === 0 && (appCountByRoom[rc] || 0) === 0 && (/^(DIAG|VERIFY|TEST|QXMW)/i.test(rc) || !regEntry.label)
          });
        }
        return roomsOut;
      };

      const listActiveDeviceSessions = async () => {
        const bucket = getMediaBucket(env);
        if (typeof bucket.list !== 'function') return [];
        const listing = await bucket.list({ prefix: 'auth/sessions/', limit: 200 }).catch(() => null);
        const out = [];
        for (const obj of (listing?.objects || [])) {
          const key = String(obj?.key || '');
          const m = key.match(/^auth\/sessions\/([a-f0-9]+)\.json$/i);
          if (!m) continue;
          const doc = await r2ReadJson(env, key, null).catch(() => null);
          if (!doc || Number(doc.expiresAtMs || 0) <= now) continue;
          out.push({
            tokenHash: m[1],
            room: normalizeWorkerRoomCode(doc.room || 'FC-101'),
            collectorName: String(doc.collectorName || ''),
            scopes: Array.isArray(doc.scopes) ? doc.scopes : [],
            createdAtMs: Number(doc.createdAtMs || 0),
            expiresAtMs: Number(doc.expiresAtMs || 0)
          });
        }
        return out.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      };

      // 1. Admin Login (verifies FC_ADMIN_TOKEN, rate-limited 6 tries / 15 min per IP, issues 4h session)
      if (path === '/api/admin/login' && request.method === 'POST') {
        const expectedAdmin = String(env.FC_ADMIN_TOKEN || '').trim();
        if (!expectedAdmin) {
          return Response.json({ success: false, error: 'সার্ভারে FC_ADMIN_TOKEN কনফিগার করা নেই।' }, { status: 503, headers: ADMIN_HEADERS });
        }
        const ipHash = await hashWorkerDeviceSessionToken(String(request.headers.get('CF-Connecting-IP') || 'unknown'));
        const rateKey = `security/rate/admin_login/${ipHash}.json`;
        let rateRes = null;
        try {
          rateRes = await r2UpdateJsonWithCas(env, rateKey, () => ({ windowStartMs: now, count: 0 }), (cur) => {
            const ws = Number(cur?.windowStartMs || 0);
            const cnt = now - ws >= 15 * 60 * 1000 ? 0 : Number(cur?.count || 0);
            if (cnt >= 6) return { abort: true, result: { limited: true } };
            return { data: { windowStartMs: cnt ? ws : now, count: cnt + 1 }, result: { limited: false } };
          });
        } catch (_) {
          return Response.json(
            { success: false, error: 'লগইন রেট-লিমিট যাচাই সাময়িকভাবে ব্যর্থ — কিছুক্ষণ পর চেষ্টা করুন।' },
            { status: 503, headers: { ...ADMIN_HEADERS, 'Retry-After': '15' } }
          );
        }
        if (rateRes?.limited) {
          return Response.json(
            { success: false, error: 'অতিরিক্ত ভুল লগইন চেষ্টা — ১৫ মিনিট পর আবার চেষ্টা করুন।' },
            { status: 429, headers: { ...ADMIN_HEADERS, 'Retry-After': '900' } }
          );
        }
        const body = await request.json().catch(() => ({}));
        const candidate = String(body.token || body.adminToken || request.headers.get('x-admin-token') || '').trim();
        const valid = Boolean(candidate && await timingSafeEqualStr(candidate, expectedAdmin));
        if (!valid) {
          return Response.json({ success: false, error: 'ভুল অ্যাডমিন টোকেন।' }, { status: 403, headers: ADMIN_HEADERS });
        }
        const sessionToken = generateWorkerDeviceSessionToken();
        const sessionHash = await hashWorkerDeviceSessionToken(sessionToken);
        const expiresAtMs = now + ADMIN_SESSION_TTL_MS;
        await r2PutJson(env, `auth/admin-sessions/${sessionHash}.json`, {
          isAdmin: true,
          createdAtMs: now,
          expiresAtMs
        });
        await appendAdminAuditLog(env, { action: 'admin_login', target: 'admin_panel', detail: 'Admin session issued (4h)' });
        const sweepP = sweepExpiredR2AuthArtifacts(env);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(sweepP);
        return Response.json({
          success: true,
          sessionToken,
          expiresAtMs,
          ttlSeconds: Math.round(ADMIN_SESSION_TTL_MS / 1000)
        }, { headers: ADMIN_HEADERS });
      }

      // 2. Admin Logout
      if (path === '/api/admin/logout' && request.method === 'POST') {
        if (authAdminSessionHash) {
          try { await getMediaBucket(env).delete(`auth/admin-sessions/${authAdminSessionHash}.json`); } catch (_) {}
        }
        await appendAdminAuditLog(env, { action: 'admin_logout', target: 'admin_panel', detail: 'Admin signed out' });
        return Response.json({ success: true, loggedOut: true }, { headers: ADMIN_HEADERS });
      }

      // 3. Batched Overview Dashboard
      if (path === '/api/admin/overview' && request.method === 'GET') {
        try {
          const [config, appIdx, houseIdx, sessions, auditDoc, bucketList] = await Promise.all([
            readAdminRemoteConfig(env, { bypassCache: true }),
            r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} })).catch(() => ({ apps: {} })),
            r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} })).catch(() => ({ houses: {}, cards: {} })),
            listActiveDeviceSessions(),
            r2ReadJson(env, R2_ADMIN_AUDIT_LOG_KEY, () => ({ logs: [] })).catch(() => ({ logs: [] })),
            (typeof getMediaBucket(env).list === 'function'
              ? getMediaBucket(env).list({ prefix: 'indexes/', limit: 50 }).catch(() => null)
              : Promise.resolve(null))
          ]);
          const appsArr = Object.values(appIdx?.apps || {}).map((a) => parseSurveyApplicationDoc(a));
          const rooms = await buildAdminRoomRoster(appsArr);
          const byStatus = { draft: 0, queued: 0, in_progress: 0, submitted: 0, needs_fix: 0 };
          const appsByRoom = {};
          for (const a of appsArr) {
            const st = String(a.queueStatus || 'queued');
            byStatus[st] = (byStatus[st] || 0) + 1;
            const rc = normalizeWorkerRoomCode(a.roomCode || 'FC-101');
            appsByRoom[rc] = (appsByRoom[rc] || 0) + 1;
          }
          const rawHouses = houseIdx?.houses || {};
          const rawCards = houseIdx?.cards || {};
          const houseVals = Object.values(rawHouses);
          let withGps = 0;
          let needsCompactCount = 0;
          for (const h of houseVals) {
            const lat = Number(h?.lat);
            const lng = Number(h?.lng);
            if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) withGps++;
            if (isRawEntryNeedingCompaction(h)) needsCompactCount++;
          }
          for (const c of Object.values(rawCards)) {
            if (isRawEntryNeedingCompaction(c)) needsCompactCount++;
          }
          const indexObjects = (bucketList?.objects || []).map((o) => ({
            key: o.key,
            size: Number(o.size || 0),
            uploaded: o.uploaded ? new Date(o.uploaded).toISOString() : ''
          }));
          const backupArtifacts = indexObjects.filter((o) => /\.backup/i.test(o.key));
          const housesIndexBytes = indexObjects.find((o) => o.key === R2_HOUSES_INDEX_KEY)?.size || utf8ByteLength(JSON.stringify(houseIdx || {}));
          const appsIndexBytes = indexObjects.find((o) => o.key === R2_APPS_INDEX_KEY)?.size || utf8ByteLength(JSON.stringify(appIdx || {}));
          return Response.json({
            success: true,
            serverTime: now,
            config,
            rooms,
            sessions,
            appStats: { total: appsArr.length, byStatus, byRoom: appsByRoom },
            houseStats: {
              total: houseVals.length,
              cardCount: Object.keys(rawCards).length,
              withGps,
              withoutGps: Math.max(0, houseVals.length - withGps),
              needsCompactCount,
              indexBytes: housesIndexBytes
            },
            r2Stats: {
              indexes: indexObjects,
              appsIndexBytes,
              housesIndexBytes,
              backupArtifacts,
              strayTestRooms: rooms.filter((r) => r.isStrayTestRoom).map((r) => r.room)
            },
            envStatus: {
              hasGeminiKey: Boolean(env.GEMINI_API_KEY),
              hasDeepSeekKey: Boolean(env.DEEPSEEK_API_KEY),
              hasAdminToken: Boolean(env.FC_ADMIN_TOKEN),
              hasR2Storage: Boolean(env.FC_MEDIA),
              envRoomCount: parseWorkerRoomTokenMap(env.FC_COLLECTOR_ROOM_TOKENS).size,
              environment: String(env.FC_ENVIRONMENT || 'production'),
              cloneAppVersion: '3.2.0'
            },
            auditLogs: (Array.isArray(auditDoc?.logs) ? auditDoc.logs : []).slice(0, 30)
          }, { headers: ADMIN_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err?.message || 'Overview load failed' }, { status: 500, headers: ADMIN_HEADERS });
        }
      }

      // 4. Remote Config (GET / PUT / POST)
      if (path === '/api/admin/config') {
        if (request.method === 'GET') {
          const config = await readAdminRemoteConfig(env, { bypassCache: true });
          return Response.json({ success: true, config }, { headers: ADMIN_HEADERS });
        }
        if (request.method === 'PUT' || request.method === 'POST' || request.method === 'PATCH') {
          const body = await request.json().catch(() => ({}));
          const payload = (body && typeof body.config === 'object' && body.config) ? body.config : body;
          const saved = await writeAdminRemoteConfig(env, payload, 'admin');
          // Notify active rooms silently so SSE clients refresh config immediately
          const rooms = await buildAdminRoomRoster([]);
          await Promise.allSettled(
            rooms.filter((r) => r.hasEnvTokens || r.dynamicTokenCount > 0 || r.onlinePeers > 0).slice(0, 20).map((r) =>
              emitWorkerRoomSyncSignal(env, r.room, 'remote_config_updated', '', { configVer: saved.configVer }, {
                senderName: 'অ্যাডমিন',
                senderClient: 'admin',
                senderId: 'admin_panel'
              })
            )
          );
          await appendAdminAuditLog(env, {
            action: 'config_updated',
            target: `v${saved.configVer}`,
            detail: `Surfaces: web=${saved.surfaces.web}, clone=${saved.surfaces.clone}, bm=${saved.surfaces.bookmarklet}, ext=${saved.surfaces.extension}; OCR=${saved.features.ocrEnabled}/${saved.ai.serverOcrEnabled}; NewSub=${saved.features.allowNewSubmissions}`
          });
          return Response.json({ success: true, config: saved }, { headers: ADMIN_HEADERS });
        }
      }

      // 5. Room & Dynamic Token Registry Management
      if (path === '/api/admin/rooms') {
        if (request.method === 'GET') {
          const rooms = await buildAdminRoomRoster();
          return Response.json({ success: true, rooms, serverTime: now }, { headers: ADMIN_HEADERS });
        }
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          const action = String(body.action || 'upsert_room').trim().toLowerCase();
          const room = normalizeWorkerRoomCode(body.room || body.roomCode || '');
          if (!room) {
            return Response.json({ success: false, error: 'রুম কোড প্রয়োজন।' }, { status: 400, headers: ADMIN_HEADERS });
          }

          if (action === 'mint_pairing') {
            const code = generateWorkerPairingCode(12);
            const collectorName = String(body.collectorName || '').trim().slice(0, 64);
            const pairing = {
              room,
              collectorName,
              createdAtMs: now,
              expiresAtMs: now + PAIRING_CODE_TTL_MS,
              used: false
            };
            await r2PutJson(env, `pairing/${code}.json`, pairing);
            await appendAdminAuditLog(env, { action: 'mint_pairing', target: room, detail: collectorName ? `Collector: ${collectorName}` : 'General device pairing' });
            return Response.json({
              success: true,
              room,
              code,
              collectorName,
              expiresAtMs: pairing.expiresAtMs,
              pairUrl: `${PRIMARY_ORIGIN}/online-application-family-card/?pair=${code}`
            }, { headers: ADMIN_HEADERS });
          }

          if (action === 'revoke_sessions') {
            await r2PutJson(env, `auth/room_revocations/${room}.json`, { room, revokedBeforeMs: now });
            writeAuthIsolateCache(env, `rev:${room}`, { room, revokedBeforeMs: now });
            const allSess = await listActiveDeviceSessions();
            let kicked = 0;
            for (const s of allSess) {
              if (s.room === room) {
                invalidateAuthIsolateCache(env, `sess:${s.tokenHash}`);
                await getMediaBucket(env).delete(`auth/sessions/${s.tokenHash}.json`).catch(() => {});
                kicked++;
              }
            }
            await appendAdminAuditLog(env, { action: 'revoke_room_sessions', target: room, detail: `Kicked ${kicked} active sessions` });
            return Response.json({ success: true, room, kicked, revokedBeforeMs: now }, { headers: ADMIN_HEADERS });
          }

          if (action === 'set_blocked_collectors') {
            const list = Array.isArray(body.blocked) ? body.blocked : [];
            const saved = await saveRoomBlockedCollectors(room, list);
            await emitWorkerRoomSyncSignal(env, room, 'collector_access', `🚫 অ্যাডমিন সহকারী তালিকা আপডেট করেছেন (${saved.blocked.length} জন স্থগিত)`, { blocked: saved.blocked }, {
              senderName: 'অ্যাডমিন',
              senderClient: 'admin',
              senderId: 'admin_panel'
            }).catch(() => {});
            await appendAdminAuditLog(env, { action: 'set_blocked_collectors', target: room, detail: saved.blocked.join(', ') || '(none)' });
            return Response.json({ success: saved.ok, room, blocked: saved.blocked }, { headers: ADMIN_HEADERS });
          }

          let generatedToken = '';
          const mutRes = await r2UpdateJsonWithCas(env, R2_ADMIN_ROOM_TOKENS_KEY, () => ({ rooms: {} }), (cur) => {
            const roomsMap = { ...(cur?.rooms || {}) };
            const prev = roomsMap[room] && typeof roomsMap[room] === 'object' ? { ...roomsMap[room] } : { label: '', paused: false, tokens: [], createdAtMs: now, updatedAtMs: now };
            const tokens = Array.isArray(prev.tokens) ? [...prev.tokens] : [];

            if (action === 'upsert_room') {
              if (body.label !== undefined) prev.label = String(body.label || '').trim().slice(0, 80);
              if (body.paused !== undefined) prev.paused = Boolean(body.paused);
              const initTok = String(body.token || '').trim();
              if (initTok && initTok.length >= 6 && !tokens.includes(initTok)) tokens.push(initTok);
              if (body.generateToken === true) {
                generatedToken = `FC_${room}_${generateWorkerPairingCode(12)}`;
                tokens.push(generatedToken);
              }
            } else if (action === 'add_token') {
              const tok = String(body.token || '').trim();
              if (tok.length < 6) return { abort: true, status: 400, error: 'টোকেন কমপক্ষে ৬ অক্ষরের হতে হবে।' };
              if (!tokens.includes(tok)) tokens.push(tok);
            } else if (action === 'generate_token') {
              generatedToken = `FC_${room}_${generateWorkerPairingCode(12)}`;
              tokens.push(generatedToken);
            } else if (action === 'remove_token') {
              const tok = String(body.token || '').trim();
              const idxT = tokens.indexOf(tok);
              if (idxT >= 0) tokens.splice(idxT, 1);
            } else if (action === 'toggle_pause') {
              prev.paused = body.paused !== undefined ? Boolean(body.paused) : !prev.paused;
            }
            prev.tokens = Array.from(new Set(tokens)).slice(0, 20);
            prev.updatedAtMs = now;
            if (!prev.createdAtMs) prev.createdAtMs = now;
            roomsMap[room] = prev;
            return { data: { rooms: roomsMap }, result: { ok: true, entry: prev } };
          });
          if (mutRes?.ok === false && mutRes?.error) {
            return Response.json({ success: false, error: mutRes.error }, { status: mutRes.status || 400, headers: ADMIN_HEADERS });
          }
          if (env && env.FC_MEDIA) _adminRoomRegBucketCache.delete(env.FC_MEDIA);
          await appendAdminAuditLog(env, {
            action: `room_${action}`,
            target: room,
            detail: action === 'toggle_pause' ? `paused=${Boolean(mutRes?.entry?.paused)}` : (generatedToken ? 'Generated dynamic token' : `label=${mutRes?.entry?.label || ''}`)
          });
          return Response.json({
            success: true,
            room,
            entry: mutRes?.entry || null,
            ...(generatedToken ? { generatedToken } : {})
          }, { headers: ADMIN_HEADERS });
        }
        if (request.method === 'DELETE') {
          const room = normalizeWorkerRoomCode(url.searchParams.get('room') || '');
          const force = url.searchParams.get('force') === '1';
          if (!room) {
            return Response.json({ success: false, error: 'room কোড দিন।' }, { status: 400, headers: ADMIN_HEADERS });
          }
          const envMap = parseWorkerRoomTokenMap(env.FC_COLLECTOR_ROOM_TOKENS);
          if (envMap.has(room) && !force) {
            return Response.json({ success: false, error: 'এই রুমটি Cloudflare ENV secret-এ আছে — কেবল ডাইনামিক কনফিগ ও স্টেট মুছতে force=1 দিন।' }, { status: 409, headers: ADMIN_HEADERS });
          }
          await r2UpdateJsonWithCas(env, R2_ADMIN_ROOM_TOKENS_KEY, () => ({ rooms: {} }), (cur) => {
            const roomsMap = { ...(cur?.rooms || {}) };
            delete roomsMap[room];
            return { data: { rooms: roomsMap }, result: { ok: true } };
          });
          if (env && env.FC_MEDIA) _adminRoomRegBucketCache.delete(env.FC_MEDIA);
          const bucket = getMediaBucket(env);
          if (typeof bucket.delete === 'function') {
            await Promise.allSettled([
              bucket.delete(roomStateKey(room)),
              bucket.delete(roomPeersKey(room)),
              bucket.delete(`collector_access/${room}.json`),
              bucket.delete(`auth/room_revocations/${room}.json`)
            ]);
          }
          await appendAdminAuditLog(env, { action: 'room_deleted', target: room, detail: force ? 'Force deleted' : 'Deleted room state & dynamic config' });
          return Response.json({ success: true, deletedRoom: room }, { headers: ADMIN_HEADERS });
        }
      }

      // 6. Active Sessions & Instant Device Kick
      if (path === '/api/admin/sessions') {
        if (request.method === 'GET') {
          const sessions = await listActiveDeviceSessions();
          return Response.json({ success: true, sessions, serverTime: now }, { headers: ADMIN_HEADERS });
        }
        if (request.method === 'DELETE') {
          const hash = String(url.searchParams.get('hash') || '').replace(/[^a-f0-9]/gi, '');
          const room = url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '';
          const all = url.searchParams.get('all') === '1';
          const bucket = getMediaBucket(env);
          if (hash) {
            invalidateAuthIsolateCache(env, `sess:${hash}`);
            await bucket.delete(`auth/sessions/${hash}.json`).catch(() => {});
            await appendAdminAuditLog(env, { action: 'kick_session', target: hash.slice(0, 12), detail: 'Single device session terminated' });
            return Response.json({ success: true, kicked: 1, hash }, { headers: ADMIN_HEADERS });
          }
          if (room) {
            await r2PutJson(env, `auth/room_revocations/${room}.json`, { room, revokedBeforeMs: now });
            writeAuthIsolateCache(env, `rev:${room}`, { room, revokedBeforeMs: now });
            const list = await listActiveDeviceSessions();
            let kicked = 0;
            for (const s of list) {
              if (s.room === room) {
                invalidateAuthIsolateCache(env, `sess:${s.tokenHash}`);
                await bucket.delete(`auth/sessions/${s.tokenHash}.json`).catch(() => {});
                kicked++;
              }
            }
            await appendAdminAuditLog(env, { action: 'revoke_room_sessions', target: room, detail: `Kicked ${kicked} devices` });
            return Response.json({ success: true, kicked, room }, { headers: ADMIN_HEADERS });
          }
          if (all) {
            invalidateAuthIsolateCache(env);
            const list = await listActiveDeviceSessions();
            const touchedRooms = new Set();
            for (const s of list) {
              touchedRooms.add(s.room);
              await bucket.delete(`auth/sessions/${s.tokenHash}.json`).catch(() => {});
            }
            for (const rc of touchedRooms) {
              await r2PutJson(env, `auth/room_revocations/${rc}.json`, { room: rc, revokedBeforeMs: now }).catch(() => {});
            }
            await appendAdminAuditLog(env, { action: 'revoke_all_sessions', target: 'ALL', detail: `Kicked ${list.length} sessions across ${touchedRooms.size} rooms` });
            return Response.json({ success: true, kicked: list.length }, { headers: ADMIN_HEADERS });
          }
          return Response.json({ success: false, error: 'hash, room, অথবা all=1 দিন।' }, { status: 400, headers: ADMIN_HEADERS });
        }
      }

      // 7. Global Announcement Banner & Instant Room Broadcast
      if (path === '/api/admin/broadcast' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const clearBanner = body.clearBanner === true;
        const updateBanner = body.updateBanner !== false;
        const pushToRooms = body.pushToRooms === true;
        const level = ['info', 'warning', 'urgent', 'success'].includes(body.level) ? body.level : 'info';
        const title = String(body.title || '').trim().slice(0, 120);
        const text = String(body.text || '').trim().slice(0, 600);
        const targetRoom = String(body.targetRoom || 'ALL').trim().toUpperCase();

        let savedConfig = null;
        if (updateBanner || clearBanner) {
          const curCfg = await readAdminRemoteConfig(env, { bypassCache: true });
          const nextAnn = clearBanner
            ? { enabled: false, level: 'info', title: '', text: '', updatedAtMs: now }
            : { enabled: Boolean(text || title), level, title, text, updatedAtMs: now };
          savedConfig = await writeAdminRemoteConfig(env, { ...curCfg, announcement: nextAnn }, 'admin');
        }

        const pushedRooms = [];
        if (pushToRooms && (text || title)) {
          const rooms = targetRoom === 'ALL'
            ? (await buildAdminRoomRoster([])).filter((r) => r.hasEnvTokens || r.dynamicTokenCount > 0 || r.onlinePeers > 0).map((r) => r.room)
            : [normalizeWorkerRoomCode(targetRoom)];
          const formattedText = `📢 ${title ? `[${title}] ` : ''}${text}`;
          for (const rc of rooms.slice(0, 25)) {
            const pushed = await emitWorkerRoomSyncSignal(env, rc, 'system', formattedText, {
              adminBroadcast: true,
              level,
              title,
              text
            }, {
              senderName: '🛡️ অ্যাডমিন',
              senderClient: 'admin',
              senderId: 'admin_broadcast'
            }).catch(() => null);
            if (pushed) pushedRooms.push(rc);
          }
        }
        await appendAdminAuditLog(env, {
          action: clearBanner ? 'clear_announcement' : 'admin_broadcast',
          target: targetRoom,
          detail: clearBanner ? 'Banner cleared' : `${title ? title + ': ' : ''}${text.slice(0, 140)} (pushed: ${pushedRooms.length})`
        });
        return Response.json({ success: true, config: savedConfig, pushedRooms }, { headers: ADMIN_HEADERS });
      }

      // 8. Cross-Room Master Applications Control
      if (path === '/api/admin/applications') {
        if (request.method === 'GET') {
          const roomFilter = url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '';
          const statusFilter = String(url.searchParams.get('status') || '').trim().toLowerCase();
          const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
          const limit = Math.min(2500, Math.max(1, Number(url.searchParams.get('limit') || 50)));
          const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
          const idx = await r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }));
          let apps = Object.values(idx?.apps || {}).map((a) => parseSurveyApplicationDoc(a));
          if (roomFilter) apps = apps.filter((a) => normalizeWorkerRoomCode(a.roomCode || 'FC-101') === roomFilter);
          if (statusFilter && statusFilter !== 'all') apps = apps.filter((a) => String(a.queueStatus || '').toLowerCase() === statusFilter);
          if (q) {
            apps = apps.filter((a) => {
              const hay = `${a.appId} ${a.applicantNameBn} ${a.applicantNameEn} ${a.canonicalDocNumber} ${a.mobileNumber} ${a.govFamilyId} ${a.collectorName} ${a.village} ${a.roomCode}`.toLowerCase();
              return hay.includes(q);
            });
          }
          apps.sort((a, b) => (Number(b.updatedAtMs) || 0) - (Number(a.updatedAtMs) || 0));
          const total = apps.length;
          const totalPages = Math.max(1, Math.ceil(total / limit));
          const safePage = Math.min(page, totalPages);
          const start = (safePage - 1) * limit;
          return Response.json({
            success: true,
            total,
            page: safePage,
            limit,
            totalPages,
            hasPrev: safePage > 1,
            hasNext: safePage < totalPages,
            applications: apps.slice(start, start + limit)
          }, { headers: ADMIN_HEADERS });
        }

        if (request.method === 'PATCH') {
          const body = await request.json().catch(() => ({}));
          const targetIds = Array.isArray(body.appIds)
            ? body.appIds.map((x) => String(x || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96)).filter(Boolean)
            : (body.appId ? [String(body.appId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96)] : []);
          if (!targetIds.length) {
            return Response.json({ success: false, error: 'appId বা appIds প্রয়োজন।' }, { status: 400, headers: ADMIN_HEADERS });
          }
          const allowedStatuses = new Set(['draft', 'queued', 'in_progress', 'claimed', 'submitted', 'needs_fix']);
          const rawNextStatus = body.queueStatus !== undefined ? String(body.queueStatus || '').trim().toLowerCase() : null;
          if (rawNextStatus !== null && !allowedStatuses.has(rawNextStatus)) {
            return Response.json({ success: false, error: 'অবৈধ queueStatus।' }, { status: 400, headers: ADMIN_HEADERS });
          }
          const nextStatus = rawNextStatus === 'claimed' ? 'in_progress' : rawNextStatus;
          const nextRoom = body.roomCode !== undefined ? normalizeWorkerRoomCode(body.roomCode) : null;
          const nextGovId = body.govFamilyId !== undefined ? normalizeDigits(body.govFamilyId).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 64) : null;
          const nextFixNote = body.fixNote !== undefined ? String(body.fixNote || '').trim().slice(0, 400) : null;
          const nextClaimedBy = body.claimedBy !== undefined ? String(body.claimedBy || '').trim().slice(0, 64) : null;

          const casPatchRes = await r2UpdateJsonWithCas(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }), (idx) => {
            const appsMap = { ...(idx?.apps || {}) };
            const iterUpdated = [];
            const iterRooms = new Set();
            for (const tid of targetIds) {
              const cur = appsMap[tid];
              if (!cur) continue;
              const prevRoom = normalizeWorkerRoomCode(cur.room_code || cur.roomCode || 'FC-101');
              const nextEntry = { ...cur, updated_at_ms: now, updatedAtMs: now };
              if (nextStatus !== null) {
                nextEntry.queue_status = nextStatus;
                nextEntry.queueStatus = nextStatus;
                if (nextStatus === 'submitted' && !nextEntry.submitted_at_ms) {
                  nextEntry.submitted_at_ms = now;
                  nextEntry.submittedAtMs = now;
                }
              }
              if (nextRoom !== null) { nextEntry.room_code = nextRoom; nextEntry.roomCode = nextRoom; }
              if (nextGovId !== null) { nextEntry.gov_family_id = nextGovId; nextEntry.govFamilyId = nextGovId; }
              if (nextFixNote !== null) { nextEntry.fix_note = nextFixNote; nextEntry.fixNote = nextFixNote; }
              if (nextClaimedBy !== null) { nextEntry.claimed_by = nextClaimedBy; nextEntry.claimedBy = nextClaimedBy; }
              appsMap[tid] = nextEntry;
              iterUpdated.push(tid);
              iterRooms.add(prevRoom);
              iterRooms.add(normalizeWorkerRoomCode(nextEntry.room_code || nextEntry.roomCode || 'FC-101'));
            }
            return { data: { apps: appsMap }, result: { updatedIds: iterUpdated, touchedRooms: Array.from(iterRooms) } };
          });
          const updatedIds = Array.isArray(casPatchRes?.updatedIds) ? casPatchRes.updatedIds : [];
          const touchedRooms = new Set(Array.isArray(casPatchRes?.touchedRooms) ? casPatchRes.touchedRooms : []);

          for (const tid of updatedIds) {
            const fullDoc = await r2ReadJson(env, `apps/docs/${tid}.json`, null).catch(() => null);
            if (fullDoc) {
              const nextDoc = { ...fullDoc, updated_at_ms: now, updatedAtMs: now };
              if (nextStatus !== null) {
                nextDoc.queue_status = nextStatus;
                nextDoc.queueStatus = nextStatus;
                if (nextStatus === 'submitted' && !nextDoc.submitted_at_ms) {
                  nextDoc.submitted_at_ms = now;
                  nextDoc.submittedAtMs = now;
                }
              }
              if (nextRoom !== null) { nextDoc.room_code = nextRoom; nextDoc.roomCode = nextRoom; }
              if (nextGovId !== null) { nextDoc.gov_family_id = nextGovId; nextDoc.govFamilyId = nextGovId; }
              if (nextFixNote !== null) { nextDoc.fix_note = nextFixNote; nextDoc.fixNote = nextFixNote; }
              if (nextClaimedBy !== null) { nextDoc.claimed_by = nextClaimedBy; nextDoc.claimedBy = nextClaimedBy; }
              await r2PutJson(env, `apps/docs/${tid}.json`, nextDoc).catch(() => {});
              if (nextStatus !== null || nextGovId !== null) {
                await mirrorApplicationStatusToHouseAndCard(env, parseSurveyApplicationDoc(nextDoc)).catch(() => {});
              }
            }
          }
          for (const rc of touchedRooms) {
            await r2SyncRoomAppsShard(env, rc, (roomMap) => {
              for (const tid of updatedIds) {
                if (roomMap[tid]) {
                  if (nextRoom !== null && nextRoom !== rc) {
                    delete roomMap[tid];
                  } else {
                    const nextEntry = { ...roomMap[tid], updated_at_ms: now, updatedAtMs: now };
                    if (nextStatus !== null) { nextEntry.queue_status = nextStatus; nextEntry.queueStatus = nextStatus; }
                    if (nextRoom !== null) { nextEntry.room_code = nextRoom; nextEntry.roomCode = nextRoom; }
                    if (nextGovId !== null) { nextEntry.gov_family_id = nextGovId; nextEntry.govFamilyId = nextGovId; }
                    if (nextFixNote !== null) { nextEntry.fix_note = nextFixNote; nextEntry.fixNote = nextFixNote; }
                    if (nextClaimedBy !== null) { nextEntry.claimed_by = nextClaimedBy; nextEntry.claimedBy = nextClaimedBy; }
                    roomMap[tid] = nextEntry;
                  }
                }
              }
            }, ctx);
            await emitWorkerRoomSyncSignal(env, rc, 'application_status', `🛡️ অ্যাডমিন ${updatedIds.length}টি আবেদন আপডেট করেছেন`, { updatedIds, updatedAtMs: now }, {
              senderName: 'অ্যাডমিন', senderClient: 'admin', senderId: 'admin_panel'
            }).catch(() => {});
          }
          await appendAdminAuditLog(env, {
            action: 'admin_edit_applications',
            target: updatedIds.slice(0, 3).join(', ') + (updatedIds.length > 3 ? ` (+${updatedIds.length - 3})` : ''),
            detail: `status=${nextStatus ?? '-'}, room=${nextRoom ?? '-'}, govId=${nextGovId ?? '-'}`
          });
          return Response.json({ success: true, updatedCount: updatedIds.length, updatedIds }, { headers: ADMIN_HEADERS });
        }

        if (request.method === 'DELETE') {
          const body = await request.json().catch(() => ({}));
          const qId = url.searchParams.get('id') || url.searchParams.get('appId') || '';
          const targetIds = Array.isArray(body.appIds)
            ? body.appIds.map((x) => String(x || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96)).filter(Boolean)
            : [(qId || body.appId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96)].filter(Boolean);
          if (!targetIds.length) {
            return Response.json({ success: false, error: 'মুছতে appId বা appIds প্রয়োজন।' }, { status: 400, headers: ADMIN_HEADERS });
          }
          const casDelRes = await r2UpdateJsonWithCas(env, R2_APPS_INDEX_KEY, () => ({ apps: {} }), (idx) => {
            const appsMap = { ...(idx?.apps || {}) };
            const iterDeleted = [];
            const iterRooms = new Set();
            for (const tid of targetIds) {
              if (appsMap[tid]) {
                iterRooms.add(normalizeWorkerRoomCode(appsMap[tid].room_code || appsMap[tid].roomCode || 'FC-101'));
                delete appsMap[tid];
                iterDeleted.push(tid);
              }
            }
            return { data: { apps: appsMap }, result: { deletedIds: iterDeleted, touchedRooms: Array.from(iterRooms) } };
          });
          const deletedIds = Array.isArray(casDelRes?.deletedIds) ? casDelRes.deletedIds : [];
          const touchedRooms = new Set(Array.isArray(casDelRes?.touchedRooms) ? casDelRes.touchedRooms : []);
          const bucket = getMediaBucket(env);
          if (typeof bucket.delete === 'function') {
            for (const tid of targetIds) {
              await Promise.allSettled([
                bucket.delete(`apps/docs/${tid}.json`),
                bucket.delete(`apps/media/${tid}.json`)
              ]);
            }
          }
          for (const rc of touchedRooms) {
            await r2SyncRoomAppsShard(env, rc, (roomMap) => {
              for (const tid of deletedIds) delete roomMap[tid];
            }, ctx);
            await emitWorkerRoomSyncSignal(env, rc, 'application_status', `🗑️ অ্যাডমিন ${deletedIds.length}টি আবেদন মুছে ফেলেছেন`, { deletedIds, deleted: true, updatedAtMs: now }, {
              senderName: 'অ্যাডমিন', senderClient: 'admin', senderId: 'admin_panel'
            }).catch(() => {});
          }
          await appendAdminAuditLog(env, { action: 'admin_delete_applications', target: `${deletedIds.length} apps`, detail: deletedIds.slice(0, 8).join(', ') });
          return Response.json({ success: true, deletedCount: deletedIds.length, deletedIds }, { headers: ADMIN_HEADERS });
        }
      }

      // 9. Cross-Room Master Houses Control
      if (path === '/api/admin/houses') {
        if (request.method === 'GET') {
          const roomFilter = url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '';
          const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
          const gps = String(url.searchParams.get('gps') || 'all').trim().toLowerCase();
          const limit = Math.min(3000, Math.max(10, Number(url.searchParams.get('limit') || 500)));
          const idx = await r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }));
          let houses = Object.entries(idx?.houses || {}).map(([id, h]) => compactSummaryEntry(id, h));
          if (roomFilter) houses = houses.filter((h) => normalizeWorkerRoomCode(h.room_code || 'FC-101') === roomFilter);
          if (gps === 'with') houses = houses.filter((h) => Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng)) && !(Number(h.lat) === 0 && Number(h.lng) === 0));
          else if (gps === 'without') houses = houses.filter((h) => !Number.isFinite(Number(h.lat)) || !Number.isFinite(Number(h.lng)) || (Number(h.lat) === 0 && Number(h.lng) === 0));
          if (q) {
            houses = houses.filter((h) => `${h.docId} ${h.lady_name} ${h.nid_number} ${h.family_id} ${h.village} ${h.contact_phone} ${h.room_code} ${h.notes}`.toLowerCase().includes(q));
          }
          houses.sort((a, b) => (Date.parse(b.updated_at || '') || 0) - (Date.parse(a.updated_at || '') || 0));
          return Response.json({ success: true, total: houses.length, houses: houses.slice(0, limit) }, { headers: ADMIN_HEADERS });
        }

        if (request.method === 'PATCH') {
          const body = await request.json().catch(() => ({}));
          const docId = String(body.docId || body.doc_id || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
          if (!docId) return Response.json({ success: false, error: 'docId প্রয়োজন।' }, { status: 400, headers: ADMIN_HEADERS });
          const nowIso = new Date(now).toISOString();
          const patch = { docId, updated_at: nowIso };
          if (body.room_code !== undefined) patch.room_code = normalizeWorkerRoomCode(body.room_code);
          if (body.village !== undefined) patch.village = String(body.village || '').trim().slice(0, 120);
          if (body.notes !== undefined) patch.notes = String(body.notes || '').trim().slice(0, 600);
          if (body.survey_status !== undefined) patch.survey_status = String(body.survey_status || '').trim().slice(0, 48);
          if (body.lady_name !== undefined) { patch.lady_name = String(body.lady_name || '').trim().slice(0, 140); patch.primary_lady_name_bn = patch.lady_name; }
          if (body.nid_number !== undefined) patch.nid_number = normalizeDigits(body.nid_number).replace(/[^0-9]/g, '').slice(0, 24);
          if (body.contact_phone !== undefined) patch.contact_phone = String(body.contact_phone || '').trim().slice(0, 32);

          let updatedEntry = null;
          await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (idx) => {
            const houses = { ...(idx?.houses || {}) };
            const cards = { ...(idx?.cards || {}) };
            const merged = compactSummaryEntry(docId, { ...(houses[docId] || {}), ...patch });
            houses[docId] = merged;
            if (cards[docId]) cards[docId] = compactSummaryEntry(docId, { ...cards[docId], ...patch });
            updatedEntry = merged;
            return { data: { houses, cards }, result: { ok: true } };
          });
          const curDoc = await r2ReadJson(env, `houses/docs/${docId}.json`, null).catch(() => null);
          if (curDoc) {
            await r2PutJson(env, `houses/docs/${docId}.json`, { ...curDoc, ...patch }).catch(() => {});
          }
          await appendAdminAuditLog(env, { action: 'admin_edit_house', target: docId, detail: `room=${patch.room_code || '-'}, status=${patch.survey_status || '-'}` });
          return Response.json({ success: true, house: updatedEntry }, { headers: ADMIN_HEADERS });
        }

        if (request.method === 'DELETE') {
          const docId = String(url.searchParams.get('docId') || url.searchParams.get('id') || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
          if (!docId) return Response.json({ success: false, error: 'docId প্রয়োজন।' }, { status: 400, headers: ADMIN_HEADERS });
          let touchedRoom = 'FC-101';
          await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (idx) => {
            const houses = { ...(idx?.houses || {}) };
            const cards = { ...(idx?.cards || {}) };
            if (houses[docId]?.room_code) touchedRoom = normalizeWorkerRoomCode(houses[docId].room_code);
            delete houses[docId];
            delete cards[docId];
            return { data: { houses, cards }, result: { ok: true } };
          });
          const bucket = getMediaBucket(env);
          if (typeof bucket.delete === 'function') {
            await Promise.allSettled([
              bucket.delete(`houses/docs/${docId}.json`),
              bucket.delete(`cards/docs/${docId}.json`)
            ]);
          }
          await emitWorkerRoomSyncSignal(env, touchedRoom, 'survey_house_saved', `🗑️ অ্যাডমিন বাড়ির রেকর্ড মুছেছেন: ${docId}`, { docId, deleted: true }, {
            senderName: 'অ্যাডমিন', senderClient: 'admin', senderId: 'admin_panel'
          }).catch(() => {});
          await appendAdminAuditLog(env, { action: 'admin_delete_house', target: docId, detail: `Room ${touchedRoom}` });
          return Response.json({ success: true, deletedId: docId }, { headers: ADMIN_HEADERS });
        }
      }

      // 10. Telemetry, Survey Timer Analytics & Admin Audit Log
      if (path === '/api/admin/telemetry' && request.method === 'GET') {
        const [logsDoc, timersDoc, auditDoc] = await Promise.all([
          r2ReadJson(env, R2_LOGS_RECENT_KEY, () => ({ logs: [] })).catch(() => ({ logs: [] })),
          r2ReadJson(env, R2_TIMERS_RECENT_KEY, () => ({ timers: [] })).catch(() => ({ timers: [] })),
          r2ReadJson(env, R2_ADMIN_AUDIT_LOG_KEY, () => ({ logs: [] })).catch(() => ({ logs: [] }))
        ]);
        const timers = Array.isArray(timersDoc?.timers) ? timersDoc.timers : [];
        const byCol = new Map();
        for (const t of timers) {
          const name = String(t?.collector_name || t?.collectorName || t?.deviceName || t?.device_name || 'অজানা').trim() || 'অজানা';
          const dur = Math.max(0, Number(t?.duration_sec ?? t?.durationSec ?? 0) || 0);
          const rec = byCol.get(name) || { collectorName: name, count: 0, totalSec: 0, rooms: new Set(), lastAt: '' };
          rec.count += 1;
          rec.totalSec += dur;
          if (t?.room_code || t?.roomCode) rec.rooms.add(normalizeWorkerRoomCode(t.room_code || t.roomCode));
          const tsStr = String(t?.endedAt || t?.ended_at || t?.created_at || '');
          if (tsStr > rec.lastAt) rec.lastAt = tsStr;
          byCol.set(name, rec);
        }
        const collectorLeaderboard = Array.from(byCol.values())
          .map((c) => ({
            collectorName: c.collectorName,
            count: c.count,
            totalSec: Math.round(c.totalSec),
            avgSec: c.count ? Math.round(c.totalSec / c.count) : 0,
            rooms: Array.from(c.rooms),
            lastAt: c.lastAt
          }))
          .sort((a, b) => b.count - a.count);
        return Response.json({
          success: true,
          errorLogs: (Array.isArray(logsDoc?.logs) ? logsDoc.logs : []).slice(0, 150),
          timers: timers.slice(0, 200),
          collectorLeaderboard,
          auditLogs: (Array.isArray(auditDoc?.logs) ? auditDoc.logs : []).slice(0, 150)
        }, { headers: ADMIN_HEADERS });
      }

      // 11. R2 Storage Maintenance & Disaster-Recovery Backup
      if (path === '/api/admin/maintenance' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const action = String(body.action || '').trim().toLowerCase();
        const bucket = getMediaBucket(env);

        if (action === 'compact_houses') {
          let beforeBytes = 0;
          let afterBytes = 0;
          let houseCount = 0;
          let cardCount = 0;
          await r2UpdateJsonWithCas(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} }), (curIdx) => {
            beforeBytes = utf8ByteLength(JSON.stringify(curIdx || {}));
            const nextH = {};
            const nextC = {};
            for (const [id, h] of Object.entries(curIdx?.houses || {})) nextH[id] = compactSummaryEntry(id, h);
            for (const [id, c] of Object.entries(curIdx?.cards || {})) nextC[id] = compactSummaryEntry(id, c);
            houseCount = Object.keys(nextH).length;
            cardCount = Object.keys(nextC).length;
            const nextObj = { houses: nextH, cards: nextC };
            afterBytes = utf8ByteLength(JSON.stringify(nextObj));
            return { data: nextObj, result: { ok: true } };
          }, 5);
          const savedBytes = Math.max(0, beforeBytes - afterBytes);
          await appendAdminAuditLog(env, { action: 'compact_houses', target: R2_HOUSES_INDEX_KEY, detail: `${Math.round(beforeBytes / 1024)}KB -> ${Math.round(afterBytes / 1024)}KB (saved ${Math.round(savedBytes / 1024)}KB)` });
          return Response.json({ success: true, action, beforeBytes, afterBytes, savedBytes, houseCount, cardCount }, { headers: ADMIN_HEADERS });
        }

        if (action === 'sweep_auth') {
          const deleted = await sweepExpiredR2AuthArtifacts(env, { force: true });
          await appendAdminAuditLog(env, { action: 'sweep_auth', target: 'auth/*', detail: `Deleted ${deleted} expired auth artifacts` });
          return Response.json({ success: true, action, deleted }, { headers: ADMIN_HEADERS });
        }

        if (action === 'delete_backup_artifacts') {
          const deletedKeys = [];
          let reclaimedBytes = 0;
          if (typeof bucket.list === 'function' && typeof bucket.delete === 'function') {
            const listing = await bucket.list({ prefix: 'indexes/', limit: 100 }).catch(() => null);
            for (const obj of (listing?.objects || [])) {
              if (obj?.key && /\.backup/i.test(obj.key)) {
                await bucket.delete(obj.key).catch(() => {});
                deletedKeys.push(obj.key);
                reclaimedBytes += Number(obj.size || 0);
              }
            }
          }
          await appendAdminAuditLog(env, { action: 'delete_backup_artifacts', target: `${deletedKeys.length} files`, detail: `Reclaimed ${Math.round(reclaimedBytes / 1024)}KB` });
          return Response.json({ success: true, action, deletedKeys, reclaimedBytes }, { headers: ADMIN_HEADERS });
        }

        if (action === 'delete_test_rooms') {
          const roster = await buildAdminRoomRoster();
          const requested = Array.isArray(body.rooms) ? new Set(body.rooms.map((r) => normalizeWorkerRoomCode(r))) : null;
          const targets = roster.filter((r) => r.isStrayTestRoom && (!requested || requested.has(r.room)));
          const deletedRooms = [];
          for (const r of targets) {
            if (typeof bucket.delete === 'function') {
              await Promise.allSettled([
                bucket.delete(roomStateKey(r.room)),
                bucket.delete(roomPeersKey(r.room)),
                bucket.delete(`collector_access/${r.room}.json`),
                bucket.delete(`auth/room_revocations/${r.room}.json`)
              ]);
            }
            deletedRooms.push(r.room);
          }
          if (deletedRooms.length) {
            await r2UpdateJsonWithCas(env, R2_ADMIN_ROOM_TOKENS_KEY, () => ({ rooms: {} }), (cur) => {
              const roomsMap = { ...(cur?.rooms || {}) };
              for (const rc of deletedRooms) delete roomsMap[rc];
              return { data: { rooms: roomsMap }, result: { ok: true } };
            }).catch(() => {});
            if (env && env.FC_MEDIA) _adminRoomRegBucketCache.delete(env.FC_MEDIA);
          }
          await appendAdminAuditLog(env, { action: 'delete_test_rooms', target: `${deletedRooms.length} rooms`, detail: deletedRooms.join(', ') || '(none)' });
          return Response.json({ success: true, action, deletedRooms }, { headers: ADMIN_HEADERS });
        }

        if (action === 'clear_error_logs') {
          await r2PutJson(env, R2_LOGS_RECENT_KEY, { logs: [] });
          await appendAdminAuditLog(env, { action: 'clear_error_logs', target: R2_LOGS_RECENT_KEY, detail: 'Cleared all error logs' });
          return Response.json({ success: true, action }, { headers: ADMIN_HEADERS });
        }

        if (action === 'export_snapshot') {
          const [config, rooms, appIdx, houseIdx, timersDoc, auditDoc] = await Promise.all([
            readAdminRemoteConfig(env, { bypassCache: true }),
            buildAdminRoomRoster(),
            r2ReadJson(env, R2_APPS_INDEX_KEY, () => ({ apps: {} })).catch(() => ({ apps: {} })),
            r2ReadJson(env, R2_HOUSES_INDEX_KEY, () => ({ houses: {}, cards: {} })).catch(() => ({ houses: {}, cards: {} })),
            r2ReadJson(env, R2_TIMERS_RECENT_KEY, () => ({ timers: [] })).catch(() => ({ timers: [] })),
            r2ReadJson(env, R2_ADMIN_AUDIT_LOG_KEY, () => ({ logs: [] })).catch(() => ({ logs: [] }))
          ]);
          await appendAdminAuditLog(env, { action: 'export_snapshot', target: 'full_backup', detail: `Apps: ${Object.keys(appIdx?.apps || {}).length}, Houses: ${Object.keys(houseIdx?.houses || {}).length}` });
          return Response.json({
            success: true,
            exportedAt: new Date(now).toISOString(),
            config,
            rooms: rooms.map(({ dynamicTokens, ...safe }) => safe),
            applications: Object.values(appIdx?.apps || {}).map((a) => parseSurveyApplicationDoc(a)),
            houses: Object.entries(houseIdx?.houses || {}).map(([id, h]) => compactSummaryEntry(id, h)),
            timers: Array.isArray(timersDoc?.timers) ? timersDoc.timers : [],
            auditLogs: Array.isArray(auditDoc?.logs) ? auditDoc.logs : []
          }, { headers: ADMIN_HEADERS });
        }

        return Response.json({ success: false, error: 'অজানা maintenance action।' }, { status: 400, headers: ADMIN_HEADERS });
      }

      return Response.json({ success: false, error: 'Admin endpoint not found.' }, { status: 404, headers: ADMIN_HEADERS });
    }

    // Health check endpoint (minimal public surface; secret/storage flags only exposed to authenticated admins)
    if (path === '/api/info') {
      const infoRemoteCfg = await readAdminRemoteConfig(env);
      return Response.json({
        status: 'online',
        edge: 'cloudflare-worker',
        hosting: 'cloudflare-pages',
        storage: 'cloudflare-r2',
        cloneAppVersion: '3.2.0',
        primaryOrigin: PRIMARY_ORIGIN,
        remoteConfig: infoRemoteCfg,
        ...(authIsAdmin ? {
          hasEnvApiKey: Boolean(env.GEMINI_API_KEY),
          hasDeepSeekKey: Boolean(env.DEEPSEEK_API_KEY),
          hasR2Storage: Boolean(env.FC_MEDIA)
        } : {}),
        providers: ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemma-4-26b-a4b-it', 'gemma-4-31b-it', 'gemini-3.8-flash', 'deepseek-flash'],
        bdtPerUsd: BDT_PER_USD,
        deepSeekPeakNow: isDeepSeekPeakUtc(),
        pricing: AI_MODEL_CATALOG,
        features: ['room_messaging', 'cloud_room_sync', 'realtime_sse', 'nid_data_share', 'summary_share', 'survey_timer', 'survey_applications_queue', 'collector_roster_control', 'cloudflare_r2_storage', 'gemini_free_mode', 'admin_remote_control']
      }, { headers: CORS_HEADERS });
    }

    let targetPath = path;
    if (path === '/' || path === '') targetPath = '/index.html';
    else if (path === '/admin' || path === '/admin/') targetPath = '/admin/index.html';
    else if (path === '/bookmarklet' || path === '/bookmarklet/') targetPath = '/bookmarklet/index.html';
    else if (path === '/bookmarklet.min.js') targetPath = '/bookmarklet/bookmarklet.min.js';
    else if (path === '/online-application-family-card' || path === '/online-application-family-card/') targetPath = '/online-application-family-card/index.html';

    const shouldNoCache = (
      path === '/' ||
      path === '' ||
      path === '/admin' ||
      path.startsWith('/admin/') ||
      path === '/bookmarklet' ||
      path.startsWith('/online-application-family-card') ||
      targetPath.startsWith('/admin/') ||
      targetPath.startsWith('/bookmarklet/') ||
      targetPath.startsWith('/online-application-family-card/') ||
      targetPath === '/index.html' ||
      targetPath === '/app.js' ||
      targetPath === '/style.css'
    );

    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      // Cloudflare Pages ASSETS.fetch redirects /index.html -> 308 /, so keep directory paths canonical
      const assetsPath = path === '/bookmarklet.min.js'
        ? '/bookmarklet/bookmarklet.min.js'
        : (path === '/bookmarklet'
          ? '/bookmarklet/'
          : (path === '/admin'
            ? '/admin/'
            : (path === '/online-application-family-card' ? '/online-application-family-card/' : (path || '/'))));
      const assetReq = new Request(new URL(assetsPath + url.search, request.url), request);
      const assetRes = await env.ASSETS.fetch(assetReq);
      if (assetRes && assetRes.status !== 404) {
        const outHeaders = new Headers(assetRes.headers);
        if (shouldNoCache) {
          outHeaders.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
        return new Response(assetRes.body, {
          status: assetRes.status,
          headers: outHeaders
        });
      }
    }

    if ((path === '/bookmarklet/extension.zip' || path === '/extension.zip') && (url.origin !== PRIMARY_ORIGIN || path !== '/extension.zip')) {
      return Response.redirect(PRIMARY_ORIGIN + '/extension.zip', 302);
    }

    return Response.json({ success: false, error: 'Not Found' }, { status: 404, headers: CORS_HEADERS });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isBookmarkletAsset = url.pathname.startsWith('/bookmarklet/') || url.pathname === '/bookmarklet.min.js';
    let res;
    try {
      res = await handleWorkerFetch(request, env, ctx);
    } catch (err) {
      const status = Number(err?.statusCode) >= 400 && Number(err?.statusCode) < 600 ? Number(err.statusCode) : 500;
      res = Response.json(
        { success: false, error: String(err?.message || 'Internal Server Error').slice(0, 300) },
        { status }
      );
    }
    const secHeaders = buildSecurityResponseHeaders(res.headers, request, env, isBookmarkletAsset);
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: secHeaders
    });
  }
};
