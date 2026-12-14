// Cloudflare Worker for familycard-10n.pages.dev & familycard.fourdevs-pro.workers.dev
// Edge API (Gemini NID & Birth Certificate OCR) + Zero-Lag Edge CDN Proxy backed by rajbari-city-app-16601.web.app

const ORIGIN_BASE = 'https://rajbari-city-app-16601.web.app';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-collector-token, x-admin-token'
};

const FIRESTORE_DOCS_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents';
const FIRESTORE_ROOMS_BASE = `${FIRESTORE_DOCS_BASE}/room_channels`;
const FIRESTORE_COLLECTOR_ACCESS_BASE = `${FIRESTORE_DOCS_BASE}/collector_access`;

const WORKER_FS_TOKEN_CACHE = { token: '', expMs: 0, credKey: '' };
const WORKER_PAIRING_CACHE = new Map();
const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;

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

function resolveWorkerServiceAccount(env = {}) {
  try {
    const rawJson = String(env.FIREBASE_SERVICE_ACCOUNT_JSON || env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
    if (rawJson) {
      const parsed = JSON.parse(rawJson);
      if (parsed?.client_email && parsed?.private_key) {
        return { clientEmail: String(parsed.client_email).trim(), privateKey: String(parsed.private_key).replace(/\\n/g, '\n') };
      }
    }
    const clientEmail = String(env.FIREBASE_CLIENT_EMAIL || '').trim();
    const privateKey = String(env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
    if (clientEmail && privateKey) return { clientEmail, privateKey };
  } catch (e) {
    console.error('[WorkerAuth] Invalid service account config:', e?.message || e);
  }
  return null;
}

async function getWorkerFirestoreAccessToken(env = {}) {
  const sa = resolveWorkerServiceAccount(env);
  if (!sa || !globalThis.crypto?.subtle) return '';
  const nowSec = Math.floor(Date.now() / 1000);
  if (WORKER_FS_TOKEN_CACHE.token && WORKER_FS_TOKEN_CACHE.credKey === sa.clientEmail && Date.now() < WORKER_FS_TOKEN_CACHE.expMs - 60000) {
    return WORKER_FS_TOKEN_CACHE.token;
  }
  try {
    const pemBody = sa.privateKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const keyBytes = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'pkcs8',
      keyBytes.buffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const enc = new TextEncoder();
    const hdrB64 = base64UrlEncodeBytes(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claimB64 = base64UrlEncodeBytes(enc.encode(JSON.stringify({
      iss: sa.clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600
    })));
    const signingInput = `${hdrB64}.${claimB64}`;
    const sigBuf = await globalThis.crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, enc.encode(signingInput));
    const jwt = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(sigBuf))}`;
    const tokRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(jwt)}`
    });
    const tokJson = tokRes.ok ? await tokRes.json().catch(() => null) : null;
    if (tokJson?.access_token) {
      WORKER_FS_TOKEN_CACHE.token = tokJson.access_token;
      WORKER_FS_TOKEN_CACHE.credKey = sa.clientEmail;
      WORKER_FS_TOKEN_CACHE.expMs = Date.now() + (Number(tokJson.expires_in || 3600) * 1000);
      return WORKER_FS_TOKEN_CACHE.token;
    }
  } catch (err) {
    console.error('[WorkerAuth] OAuth token mint failed:', err?.message || err);
  }
  return '';
}

async function workerFirestoreFetch(env, url, init = {}) {
  const tok = await getWorkerFirestoreAccessToken(env);
  if (!tok) return fetch(url, init);
  const headers = new Headers(init.headers || {});
  if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${tok}`);
  return fetch(url, { ...init, headers });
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

function normalizeWorkerRoomMsg(raw = {}, fallbackRoom = 'FC-101', opts = {}) {
  const nowMs = Number(opts.authoritativeTs) > 0 ? Number(opts.authoritativeTs) : Date.now();
  const rawTs = Number(raw.ts) > 0 ? Number(raw.ts) : nowMs;
  const ts = opts.useServerTs ? nowMs : rawTs;
  const room = normalizeWorkerRoomCode(raw.room || fallbackRoom);
  const type = ['text', 'nid_data', 'summary', 'system', 'survey_house_saved', 'survey_timer_ended', 'application_queued', 'application_status'].includes(raw.type) ? raw.type : 'text';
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

function extractWorkerActivePeers(mf = {}, nowMs = Date.now()) {
  const peerFields = mf?.peers?.mapValue?.fields;
  if (!peerFields || typeof peerFields !== 'object') return [];
  const out = [];
  for (const [id, val] of Object.entries(peerFields)) {
    const pf = val?.mapValue?.fields;
    if (!pf) continue;
    const seenAt = Number(pf.seenAt?.integerValue || pf.seenAt?.doubleValue || 0);
    if (nowMs - seenAt <= 45000) {
      out.push({
        id,
        name: pf.name?.stringValue || 'ডিভাইস',
        client: pf.client?.stringValue || '',
        seenAt
      });
    }
  }
  return out.sort((a, b) => b.seenAt - a.seenAt).slice(0, 20);
}

async function pruneWorkerPeersMapIfNeeded(room, peerFieldsObj, env = {}) {
  if (!peerFieldsObj || typeof peerFieldsObj !== 'object') return;
  const entries = Object.entries(peerFieldsObj);
  if (entries.length <= 20) return;
  const sorted = entries
    .map(([id, val]) => ({
      id,
      val,
      seenAt: Number(val?.mapValue?.fields?.seenAt?.integerValue || val?.mapValue?.fields?.seenAt?.doubleValue || 0)
    }))
    .sort((a, b) => b.seenAt - a.seenAt)
    .slice(0, 20);
  const prunedFields = {};
  for (const item of sorted) prunedFields[item.id] = item.val;
  await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?updateMask.fieldPaths=peers`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { peers: { mapValue: { fields: prunedFields } } } })
  }).catch(() => null);
}

async function touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs = Date.now(), env = {}) {
  const cleanId = sanitizeWorkerPeerId(peerId);
  if (!cleanId) return null;
  const peerEntry = {
    mapValue: {
      fields: {
        name: { stringValue: clampUtf8String(String(peerName || 'ডিভাইস').slice(0, 50), 140) },
        client: { stringValue: String(peerClient || 'web').slice(0, 24) },
        seenAt: { integerValue: String(nowMs) }
      }
    }
  };
  const fields = {
    room: { stringValue: room },
    peers: {
      mapValue: {
        fields: {
          [cleanId]: peerEntry
        }
      }
    }
  };
  const res = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?updateMask.fieldPaths=room&updateMask.fieldPaths=peers.${encodeURIComponent(cleanId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields })
  }).catch(() => null);
  if (res && res.ok) {
    const json = await res.json().catch(() => null);
    if (json?.fields?.peers?.mapValue?.fields && Object.keys(json.fields.peers.mapValue.fields).length > 20) {
      await pruneWorkerPeersMapIfNeeded(room, json.fields.peers.mapValue.fields, env);
    }
    return json;
  }
  // Recover from 25-peer firestore.rules cap (HTTP 403/400) by pruning stale peers atomically
  if (res && (res.status === 403 || res.status === 400)) {
    const getRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?t=${nowMs}`).catch(() => null);
    const curDoc = getRes && getRes.ok ? await getRes.json().catch(() => null) : null;
    const existingPeers = curDoc?.fields?.peers?.mapValue?.fields || {};
    const sorted = Object.entries(existingPeers)
      .filter(([id]) => id !== cleanId)
      .map(([id, val]) => ({
        id,
        val,
        seenAt: Number(val?.mapValue?.fields?.seenAt?.integerValue || val?.mapValue?.fields?.seenAt?.doubleValue || 0)
      }))
      .sort((a, b) => b.seenAt - a.seenAt)
      .slice(0, 19);
    const prunedFields = { [cleanId]: peerEntry };
    for (const item of sorted) prunedFields[item.id] = item.val;
    const retryRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?updateMask.fieldPaths=room&updateMask.fieldPaths=peers`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { room: { stringValue: room }, peers: { mapValue: { fields: prunedFields } } } })
    }).catch(() => null);
    if (retryRes && retryRes.ok) return await retryRes.json().catch(() => curDoc);
    return curDoc;
  }
  return null;
}

async function fetchWorkerRoomMessageDocs(room, nowMs = Date.now(), env = {}) {
  try {
    const qRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}:runQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'messages' }],
          orderBy: [{ field: { fieldPath: 'ts' }, direction: 'DESCENDING' }],
          limit: 120
        }
      })
    }).catch(() => null);
    if (qRes && qRes.ok) {
      const rows = await qRes.json().catch(() => null);
      if (Array.isArray(rows)) {
        return rows.map((r) => r && r.document).filter(Boolean);
      }
    }
  } catch (_) {}
  const listRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}/messages?pageSize=200&t=${nowMs}`, {
    headers: { 'Cache-Control': 'no-cache' }
  }).catch(() => null);
  const listJson = listRes && listRes.ok ? await listRes.json().catch(() => ({})) : {};
  return Array.isArray(listJson.documents) ? listJson.documents : [];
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
    inputPer1M: 0.30,
    outputPer1M: 2.50,
    cacheReadPer1M: 0.03,
    rpm: '4K',
    tpm: '4M',
    rpd: '150K',
    estPer1kUsd: 1.11
  },
  'gemini-3.8-flash': {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    provider: 'gemini',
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

const FIRESTORE_ERROR_LOGS_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/fc_error_logs';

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

async function logWorkerErrorToFirebase(entry = {}, env = {}) {
  try {
    const nowMs = Date.now();
    const id = `err_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
    const fields = {
      id: { stringValue: id },
      source: { stringValue: String(entry.source || 'cloudflare-worker').slice(0, 60) },
      level: { stringValue: String(entry.level || 'error').slice(0, 20) },
      stage: { stringValue: String(entry.stage || 'ocr').slice(0, 80) },
      message: { stringValue: String(entry.message || 'Unknown error').slice(0, 800) },
      detail: { stringValue: String(entry.detail || '').slice(0, 1500) },
      model: { stringValue: String(entry.model || '').slice(0, 80) },
      ts: { integerValue: String(nowMs) },
      createdAt: { stringValue: new Date(nowMs).toISOString() }
    };
    const res = await workerFirestoreFetch(env, `${FIRESTORE_ERROR_LOGS_BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields })
    }).catch(() => null);
    if (!res || res.status === 403 || !res.ok) {
      await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/FC_SYSTEM_LOGS/messages/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            id: { stringValue: id },
            room: { stringValue: 'FC_SYSTEM_LOGS' },
            type: { stringValue: 'system' },
            text: { stringValue: `[${entry.level || 'error'}][${entry.source || 'worker'}] ${entry.message || ''}`.slice(0, 800) },
            payloadJson: { stringValue: JSON.stringify({ ...entry, id, ts: nowMs }) },
            senderName: { stringValue: String(entry.source || 'cloudflare-worker') },
            senderClient: { stringValue: 'worker' },
            senderId: { stringValue: 'worker' },
            replyToJson: { stringValue: '' },
            ts: { integerValue: String(nowMs) },
            createdAt: { stringValue: new Date(nowMs).toISOString() }
          }
        })
      }).catch(() => {});
    }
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

const FIRESTORE_CARDS_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/family_cards';
const FIRESTORE_HOUSES_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/surveyed_houses';

function parseWorkerFirestoreFields(doc = {}) {
  const f = doc?.fields || {};
  const out = {};
  for (const [k, v] of Object.entries(f)) {
    if (!v || typeof v !== 'object') continue;
    if (v.stringValue !== undefined) out[k] = v.stringValue;
    else if (v.integerValue !== undefined) out[k] = Number(v.integerValue);
    else if (v.doubleValue !== undefined) out[k] = Number(v.doubleValue);
    else if (v.booleanValue !== undefined) out[k] = Boolean(v.booleanValue);
    else if (v.timestampValue !== undefined) out[k] = v.timestampValue;
  }
  out.docId = doc?.name ? doc.name.split('/').pop() : (out.family_id || out.nid_number || '');
  return out;
}

async function emitWorkerRoomSyncSignal(env, roomCode, type, text, payloadObj = {}, senderOpts = {}) {
  try {
    const now = Date.now();
    const room = normalizeWorkerRoomCode(roomCode || 'FC-101');
    const msgId = makeWorkerRoomMsgId(now);
    const preview = clampUtf8String(String(text || type || 'sync').slice(0, 200), 200);
    const msgFields = {
      id: { stringValue: msgId },
      room: { stringValue: room },
      type: { stringValue: type || 'application_status' },
      text: { stringValue: clampUtf8String(String(text || '').slice(0, 1200), 1200) },
      payloadJson: { stringValue: JSON.stringify(payloadObj || {}) },
      senderName: { stringValue: String(senderOpts.senderName || 'সিস্টেম সিঙ্ক').slice(0, 60) },
      senderClient: { stringValue: String(senderOpts.senderClient || 'server').slice(0, 30) },
      senderId: { stringValue: String(senderOpts.senderId || 'worker_sync').slice(0, 64) },
      replyToJson: { stringValue: '' },
      ts: { integerValue: String(now) },
      createdAt: { stringValue: new Date(now).toISOString() }
    };
    await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}/messages/${encodeURIComponent(msgId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: msgFields })
    }).catch(() => {});
    const metaFields = {
      room: { stringValue: room },
      last_msg_id: { stringValue: msgId },
      last_sender: { stringValue: String(senderOpts.senderName || 'সিস্টেম সিঙ্ক').slice(0, 60) },
      last_preview: { stringValue: preview },
      updated_at: { timestampValue: new Date(now).toISOString() }
    };
    const metaMask = Object.keys(metaFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?${metaMask}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: metaFields })
    }).catch(() => {});
  } catch (err) {
    console.warn('[WorkerRoomSignal] error:', err?.message || err);
  }
}

async function mirrorApplicationStatusToHouseAndCard(env, app = {}, extra = {}) {
  try {
    if (!app || (!app.canonicalDocNumber && !app.govFamilyId && !app.appId)) return;
    const statusMap = {
      submitted: 'COMPLETED',
      needs_fix: 'INCOMPLETE_ACTIONABLE',
      in_progress: 'IN_PROGRESS',
      queued: 'INCOMPLETE_ACTIONABLE'
    };
    const houseStatus = statusMap[String(app.queueStatus || '')] || 'IN_PROGRESS';
    const nowIso = new Date().toISOString();
    const baseFields = {
      survey_status: { stringValue: houseStatus },
      updated_at: { timestampValue: nowIso }
    };
    if (app.govFamilyId) baseFields.family_id = { stringValue: String(app.govFamilyId).slice(0, 64) };
    if (extra.fixNote) baseFields.notes = { stringValue: String(extra.fixNote).slice(0, 300) };
    const mask = Object.keys(baseFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    const ops = [];
    const candHouseIds = [];
    if (app.canonicalDocNumber) candHouseIds.push(`nid_${app.canonicalDocNumber}`);
    if (app.govFamilyId) candHouseIds.push(app.govFamilyId);
    if (app.appId && !candHouseIds.includes(app.appId)) candHouseIds.push(app.appId);
    for (const hId of Array.from(new Set(candHouseIds))) {
      ops.push(
        workerFirestoreFetch(env, `${FIRESTORE_HOUSES_BASE}/${encodeURIComponent(hId)}?${mask}&currentDocument.exists=true`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: baseFields })
        }).catch(() => null),
        workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(hId)}?${mask}&currentDocument.exists=true`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: baseFields })
        }).catch(() => null)
      );
    }
    await Promise.all(ops);
  } catch (err) {
    console.warn('[WorkerStatusMirror] error:', err?.message || err);
  }
}

async function syncWorkerToFirestore(data = {}, body = {}, env = {}) {
  try {
    const rawId = normalizeDigits(body.familyId || data.family_id || data.nid_number || data.birth_reg_no || data.doc_number || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!rawId || (!data.name_bn && !data.name_en)) return false;
    const fields = {
      doc_type: { stringValue: data.doc_type || 'nid' },
      updated_at: { timestampValue: new Date().toISOString() }
    };
    const optionalStrings = [
      ['name_bn', data.name_bn],
      ['name_en', data.name_en],
      ['dob', data.dob],
      ['gender', data.gender],
      ['nid_number', data.nid_number],
      ['birth_reg_no', data.birth_reg_no],
      ['father_nid', data.father_nid],
      ['mother_nid', data.mother_nid],
      ['father_name_bn', data.father_name_bn],
      ['father_name_en', data.father_name_en],
      ['mother_name_bn', data.mother_name_bn],
      ['mother_name_en', data.mother_name_en],
      ['spouse_name_bn', data.spouse_name_bn],
      ['spouse_name_en', data.spouse_name_en],
      ['marital_status', data.marital_status],
      ['religion', data.religion],
      ['mobile_number', data.mobile_number],
      ['ocr_model_used', data.ocr_model_used]
    ];
    for (const [k, v] of optionalStrings) {
      const clean = String(v || '').trim();
      if (clean) fields[k] = { stringValue: clean };
    }
    const famId = normalizeDigits(body.familyId || data.family_id || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (famId) fields.family_id = { stringValue: famId };
    if (Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lng)) && !(Number(body.lat) === 0 && Number(body.lng) === 0)) {
      fields.lat = { doubleValue: Number(body.lat) };
      fields.lng = { doubleValue: Number(body.lng) };
      fields.accuracy = { integerValue: String(Math.max(1, Math.round(Number(body.accuracy) || 10))) };
      if (body.plusCode) fields.plus_code = { stringValue: String(body.plusCode).slice(0, 32) };
      fields.geo_recorded_at = { timestampValue: new Date(body.geoRecordedAt || Date.now()).toISOString() };
      fields.location_source = { stringValue: String(body.locationSource || 'application_start').slice(0, 40) };
    }
    const mask = Object.keys(fields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    const syncRes = await workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(rawId)}?${mask}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields })
    });
    if (!syncRes.ok) {
      console.warn('[WorkerFirestore] family_cards sync HTTP', syncRes.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[WorkerFirestore] family_cards sync error:', err?.message || err);
    return false;
  }
}

const FIRESTORE_APPLICATIONS_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/survey_applications';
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
  const f = doc?.fields || {};
  const str = (k) => String(f[k]?.stringValue || '');
  const num = (k) => Number(f[k]?.integerValue ?? f[k]?.doubleValue ?? 0) || 0;
  const bool = (k) => Boolean(f[k]?.booleanValue);
  let payload = {};
  const rawPayload = str('payload_json');
  if (rawPayload) {
    try { payload = JSON.parse(rawPayload); } catch (_) { payload = {}; }
  }
  const appId = str('app_id') || (doc.name ? doc.name.split('/').pop() : '');
  return {
    appId,
    app_id: appId,
    canonicalDocNumber: str('canonical_doc_number'),
    canonical_doc_number: str('canonical_doc_number'),
    docType: str('doc_type') || 'nid',
    doc_type: str('doc_type') || 'nid',
    applicantNameBn: str('applicant_name_bn'),
    name_bn: str('applicant_name_bn'),
    applicantNameEn: str('applicant_name_en'),
    name_en: str('applicant_name_en'),
    dob: str('dob'),
    mobileNumber: str('mobile_number'),
    mobile_number: str('mobile_number'),
    queueStatus: str('queue_status') || 'queued',
    queue_status: str('queue_status') || 'queued',
    collectorName: str('collector_name'),
    collector_name: str('collector_name'),
    collectorId: str('collector_id'),
    collector_id: str('collector_id'),
    roomCode: str('room_code') || 'FC-101',
    room_code: str('room_code') || 'FC-101',
    claimedBy: str('claimed_by'),
    claimed_by: str('claimed_by'),
    claimedAtMs: num('claimed_at_ms'),
    submittedAtMs: num('submitted_at_ms'),
    govFamilyId: str('gov_family_id'),
    gov_family_id: str('gov_family_id'),
    fixNote: str('fix_note'),
    fix_note: str('fix_note'),
    readinessPct: num('readiness_pct'),
    readiness_pct: num('readiness_pct'),
    memberCount: num('member_count'),
    member_count: num('member_count'),
    hasPhotos: bool('has_photos'),
    has_photos: bool('has_photos'),
    photoFlags: str('photo_flags'),
    photo_flags: str('photo_flags'),
    village: str('village'),
    lat: f.lat?.doubleValue !== undefined ? Number(f.lat.doubleValue) : null,
    lng: f.lng?.doubleValue !== undefined ? Number(f.lng.doubleValue) : null,
    plusCode: str('plus_code'),
    createdAtMs: num('created_at_ms'),
    updatedAtMs: num('updated_at_ms'),
    payload
  };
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

function buildSurveyApplicationFields(app) {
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
  const fields = {
    app_id: { stringValue: String(app.app_id || '').slice(0, 96) },
    canonical_doc_number: { stringValue: String(app.canonical_doc_number || '').slice(0, 32) },
    doc_type: { stringValue: String(app.doc_type || 'nid').slice(0, 32) },
    applicant_name_bn: { stringValue: String(app.applicant_name_bn || '').slice(0, 160) },
    applicant_name_en: { stringValue: String(app.applicant_name_en || '').slice(0, 160) },
    dob: { stringValue: String(app.dob || '').slice(0, 24) },
    mobile_number: { stringValue: String(app.mobile_number || '').slice(0, 24) },
    queue_status: { stringValue: String(app.queue_status || 'queued').slice(0, 24) },
    collector_name: { stringValue: String(app.collector_name || 'ফিল্ড সহকারী').slice(0, 64) },
    collector_id: { stringValue: String(app.collector_id || '').slice(0, 64) },
    room_code: { stringValue: normalizeWorkerRoomCode(app.room_code || 'FC-101') },
    claimed_by: { stringValue: String(app.claimed_by || '').slice(0, 64) },
    claimed_at_ms: { integerValue: String(Math.max(0, Math.round(Number(app.claimed_at_ms) || 0))) },
    submitted_at_ms: { integerValue: String(Math.max(0, Math.round(Number(app.submitted_at_ms) || 0))) },
    gov_family_id: { stringValue: String(app.gov_family_id || '').slice(0, 64) },
    fix_note: { stringValue: clampUtf8String(String(app.fix_note || '').slice(0, 400), 1400) },
    readiness_pct: { integerValue: String(Math.max(0, Math.min(100, Math.round(Number(app.readiness_pct) || 0)))) },
    member_count: { integerValue: String(Math.max(0, Math.round(Number(app.member_count) || 0))) },
    has_photos: { booleanValue: Boolean(app.has_photos) },
    photo_flags: { stringValue: String(app.photo_flags || '').slice(0, 80) },
    village: { stringValue: String(app.village || '').slice(0, 120) },
    plus_code: { stringValue: String(app.plus_code || '').slice(0, 32) },
    created_at_ms: { integerValue: String(Math.max(0, Math.round(Number(app.created_at_ms) || Date.now()))) },
    updated_at_ms: { integerValue: String(Math.max(0, Math.round(Number(app.updated_at_ms) || Date.now()))) },
    payload_json: { stringValue: payloadJsonStr }
  };
  if (app.lat !== null && app.lat !== undefined && app.lat !== '' && app.lng !== null && app.lng !== undefined && app.lng !== '' && Number.isFinite(Number(app.lat)) && Number.isFinite(Number(app.lng)) && !(Number(app.lat) === 0 && Number(app.lng) === 0)) {
    fields.lat = { doubleValue: Number(app.lat) };
    fields.lng = { doubleValue: Number(app.lng) };
  }
  if (Number.isFinite(Number(app.accuracy)) && Number(app.accuracy) > 0) {
    fields.accuracy = { doubleValue: Math.round(Number(app.accuracy)) };
  }
  if (app.geo_recorded_at) {
    fields.geo_recorded_at = { stringValue: String(app.geo_recorded_at).slice(0, 40) };
  }
  return fields;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Collector access control helpers (server-side collector_access collection; fallback read legacy room_channels)
    const parseBlockedField = (docJson) => {
      const rawList = docJson?.fields?.blocked_collectors?.stringValue || '';
      if (!rawList) return [];
      try {
        const arr = JSON.parse(rawList);
        return Array.isArray(arr) ? arr.map(x => String(x || '').trim()).filter(Boolean) : [];
      } catch (_) {
        return rawList.split(',').map(x => x.trim()).filter(Boolean);
      }
    };

    async function getRoomBlockedCollectors(roomCode) {
      const cleanRoom = normalizeWorkerRoomCode(roomCode || 'FC-101');
      try {
        const accRes = await workerFirestoreFetch(env, `${FIRESTORE_COLLECTOR_ACCESS_BASE}/${encodeURIComponent(cleanRoom)}?t=${Date.now()}`);
        if (accRes && accRes.ok) {
          const accJson = await accRes.json().catch(() => ({}));
          if (accJson?.fields?.blocked_collectors) return parseBlockedField(accJson);
        }
        const rRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(cleanRoom)}?t=${Date.now()}`);
        if (!rRes || !rRes.ok) return [];
        const rJson = await rRes.json().catch(() => ({}));
        return parseBlockedField(rJson);
      } catch (err) {
        console.warn('[CollectorAccess] read warning:', err?.message || err);
        return [];
      }
    }

    async function saveRoomBlockedCollectors(roomCode, list) {
      const cleanRoom = normalizeWorkerRoomCode(roomCode || 'FC-101');
      const unique = Array.from(new Set((list || []).map(x => String(x || '').trim()).filter(Boolean))).slice(0, 60);
      const patchFields = {
        room_code: { stringValue: cleanRoom },
        blocked_collectors: { stringValue: JSON.stringify(unique) },
        updated_at_ms: { integerValue: String(Date.now()) }
      };
      const mask = Object.keys(patchFields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      try {
        const pRes = await workerFirestoreFetch(env, `${FIRESTORE_COLLECTOR_ACCESS_BASE}/${encodeURIComponent(cleanRoom)}?${mask}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: patchFields })
        });
        if (!pRes.ok) {
          const errTxt = await pRes.text().catch(() => '');
          return { ok: false, blocked: unique, error: `collector_access HTTP ${pRes.status}: ${errTxt.slice(0, 120)}` };
        }
        return { ok: true, blocked: unique };
      } catch (err) {
        return { ok: false, blocked: unique, error: err?.message || 'collector_access network failure' };
      }
    }

    // API: OCR Endpoint (supports both /api/extract-nid and /api/ocr-nid; Gemini + DeepSeek)
    if ((path === '/api/extract-nid' || path === '/api/ocr-nid') && request.method === 'POST') {
      try {
        const body = await request.json();
        const aiProvider = ['economy', 'gemini', 'gemini_lite', 'deepseek', 'auto'].includes(body.aiProvider) ? body.aiProvider : 'economy';
        const keySlot = ['auto', 'gemini', 'deepseek'].includes(body.defaultKeySlot) ? body.defaultKeySlot : 'deepseek';
        const rawUserApiKey = String(body.apiKey || '').trim();
        const rawUserDsKey = String(body.deepseekApiKey || '').trim();
        const userGKey = /^sk-/i.test(rawUserApiKey) ? '' : rawUserApiKey;
        const userDKey = rawUserDsKey || (/^sk-/i.test(rawUserApiKey) ? rawUserApiKey : '');
        const envGKey = String(env.GEMINI_API_KEY || '').trim();
        const envDKey = String(env.DEEPSEEK_API_KEY || '').trim();

        const allowedTokensRaw = String(env.FC_COLLECTOR_TOKENS || '').trim();
        const allowedTokens = allowedTokensRaw ? allowedTokensRaw.split(',').map(s => s.trim()).filter(Boolean) : [];
        const suppliedToken = String(body.collectorToken || body.collector_token || request.headers.get('x-collector-token') || '').trim();
        const hasValidCollectorToken = !allowedTokens.length || Boolean(suppliedToken && allowedTokens.includes(suppliedToken));
        const usingEnvGemini = !userGKey && Boolean(envGKey);
        const usingEnvDeepSeek = !userDKey && Boolean(envDKey);
        const needsServerKey =
          (aiProvider === 'deepseek' && usingEnvDeepSeek) ||
          ((aiProvider === 'gemini' || aiProvider === 'gemini_lite') && usingEnvGemini) ||
          (!['deepseek', 'gemini', 'gemini_lite'].includes(aiProvider) && (usingEnvGemini || usingEnvDeepSeek));
        if (needsServerKey && !hasValidCollectorToken) {
          return Response.json({ success: false, error: 'অ্যাসিস্ট্যান্ট টোকেন সঠিক নয় বা বাতিল করা হয়েছে।' }, { status: 403, headers: CORS_HEADERS });
        }
        const reqColName = String(body.collectorName || body.collector_name || '').trim();
        if (reqColName && body.room) {
          const blocked = await getRoomBlockedCollectors(body.room);
          if (blocked.some(b => b.toLowerCase() === reqColName.toLowerCase())) {
            return Response.json({ success: false, error: `সহকারী "${reqColName}"-এর এক্সেস কোঅর্ডিনেটর কর্তৃক স্থগিত করা হয়েছে।` }, { status: 403, headers: CORS_HEADERS });
          }
        }
        let gKey = userGKey || (hasValidCollectorToken ? envGKey : '');
        let dKey = userDKey || (hasValidCollectorToken ? envDKey : '');
        const ocrDeadlineMs = Date.now() + 55000;
        let dsCompletionAlreadyRan = false;
        let gemCompletionAlreadyRan = false;
        const docType = body.docType || 'auto';
        const prefGemRaw = normalizeModelId(body.geminiModel || DEFAULT_GEMINI_MODEL);
        const prefGemModel = prefGemRaw.startsWith('gemini-') ? prefGemRaw : DEFAULT_GEMINI_MODEL;
        const prefDsModel = /chat/i.test(String(body.deepseekModel || '')) ? 'deepseek-chat' : DEFAULT_MAIN_MODEL;

        if (aiProvider === 'deepseek' && !dKey) {
          return Response.json({ success: false, error: 'DeepSeek API Key প্রয়োজন।' }, { status: 400, headers: CORS_HEADERS });
        }
        if ((aiProvider === 'gemini' || aiProvider === 'gemini_lite') && !gKey) {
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
            base = ['gemini-3.8-flash'];
          } else if (profile === 'lite_only') {
            base = prefGemModel === 'gemini-3.1-flash-lite'
              ? ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']
              : ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
          } else if (profile === 'preferred') {
            base = [prefGemModel, 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite'];
          } else {
            base = prefGemModel === 'gemini-4-argon'
              ? ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
              : ['gemini-3.8-flash', prefGemModel, 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
          }
          return Array.from(new Set(base));
        }

        async function runWorkerGemini(profile = 'accurate', isEscalation = false) {
          const modelsOrder = getWorkerGeminiOrder(profile);
          const isPdf = /pdf/i.test(String(mimeType || ''));
          const attempts = [];
          for (const model of modelsOrder) {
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
                generationConfig: { response_mime_type: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA }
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
              try {
                const geminiRes = await fetch(attempt.url, {
                  method: 'POST',
                  headers: attempt.headers,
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
                    const err = new Error('Gemini API Key সঠিক নয় বা অনুমতি নেই।');
                    err.statusCode = geminiRes.status === 400 ? 400 : geminiRes.status;
                    err.isAuthError = true;
                    throw err;
                  }
                  if (geminiRes.status === 429 && retry429 < 2) {
                    const { delayMs, rawMs } = calc429Backoff(geminiRes, retry429);
                    const remBudget = ocrDeadlineMs - Date.now();
                    if (rawMs <= 8000 && delayMs + 1500 <= remBudget) {
                      await new Promise((r) => setTimeout(r, delayMs));
                      continue;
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
          const compModels = Array.from(new Set(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', prefGemModel || DEFAULT_GEMINI_MODEL])).filter(Boolean);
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
                      const err = new Error('DeepSeek API Key সঠিক নয় বা অনুমতি নেই।');
                      err.statusCode = dsRes.status === 401 ? 400 : 403;
                      err.isAuthError = true;
                      throw err;
                    }
                    if (dsRes.status === 402) {
                      const err = new Error('DeepSeek অ্যাকাউন্টে ব্যালেন্স শেষ।');
                      err.statusCode = 402;
                      throw err;
                    }
                    if (dsRes.status === 429 && retry429 < 2) {
                      const { delayMs, rawMs } = calc429Backoff(dsRes, retry429);
                      const remBudget = ocrDeadlineMs - Date.now();
                      if (rawMs <= 8000 && delayMs + 1500 <= remBudget) {
                        await new Promise((r) => setTimeout(r, delayMs));
                        continue;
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
        } else if (aiProvider === 'gemini_lite') {
          parsed = await runWorkerGemini('lite_only', false);
        } else if (aiProvider === 'gemini') {
          parsed = await runWorkerGemini('preferred', docType === 'birth_certificate');
        } else if (keySlot === 'deepseek' && dKey) {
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
        const syncPromise = syncWorkerToFirestore(parsed, body, env);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(syncPromise);
        return Response.json({ success: true, data: parsed }, { headers: CORS_HEADERS });
      } catch (err) {
        const logPromise = logWorkerErrorToFirebase({
          source: 'cloudflare-worker',
          level: 'error',
          stage: 'api-extract-nid',
          message: err.message || 'Worker OCR error'
        }, env);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(logPromise);
        return Response.json({ success: false, error: err.message }, { status: err.statusCode || 500, headers: CORS_HEADERS });
      }
    }

    // Edge API: Cross-Device Room Messaging & Data Sharing (/api/room-messages)
    if (path === '/api/room-messages') {
      const ROOM_RESP_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache'
      };
      try {
        if (request.method === 'GET') {
          const room = normalizeWorkerRoomCode(url.searchParams.get('room'));
          const since = Number(url.searchParams.get('since') || 0);
          const metaOnly = url.searchParams.get('metaOnly') === '1';
          const peerId = sanitizeWorkerPeerId(url.searchParams.get('peerId') || '');
          const peerName = String(url.searchParams.get('peerName') || 'ডিভাইস').slice(0, 50);
          const peerClient = String(url.searchParams.get('peerClient') || 'web').slice(0, 24);
          const nowMs = Date.now();

          let metaJson = null;
          if (peerId) {
            metaJson = await touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs, env);
          }
          if (!metaJson) {
            const metaRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?t=${nowMs}`, {
              headers: { 'Cache-Control': 'no-cache' }
            });
            metaJson = metaRes.ok ? await metaRes.json().catch(() => ({})) : {};
          }
          const mf = metaJson?.fields || {};
          const clearedAtMs = Number(mf.cleared_at_ms?.integerValue || 0);
          const meta = {
            room,
            last_msg_id: mf.last_msg_id?.stringValue || '',
            last_sender: mf.last_sender?.stringValue || '',
            last_preview: mf.last_preview?.stringValue || '',
            cleared_at_ms: clearedAtMs
          };
          const peers = extractWorkerActivePeers(mf, nowMs);
          if (metaOnly) {
            return Response.json({ success: true, room, meta, peers, serverTime: nowMs }, { headers: ROOM_RESP_HEADERS });
          }
          const docs = await fetchWorkerRoomMessageDocs(room, nowMs, env);
          let messages = docs.map((d) => {
            const f = d.fields || {};
            return normalizeWorkerRoomMsg({
              id: f.id?.stringValue || d.name?.split('/').pop(),
              room: f.room?.stringValue || room,
              type: f.type?.stringValue || 'text',
              text: f.text?.stringValue || '',
              payloadJson: f.payloadJson?.stringValue || '',
              senderName: f.senderName?.stringValue || '',
              senderClient: f.senderClient?.stringValue || '',
              senderId: f.senderId?.stringValue || '',
              replyToJson: f.replyToJson?.stringValue || '',
              ts: Number(f.ts?.integerValue || f.ts?.doubleValue || 0),
              createdAt: f.createdAt?.stringValue || ''
            }, room);
          }).filter((m) => m.ts > clearedAtMs && (since <= 0 || m.ts > since)).sort((a, b) => a.ts - b.ts);
          return Response.json({ success: true, room, meta, peers, messages, serverTime: nowMs }, { headers: ROOM_RESP_HEADERS });
        }

        if (request.method === 'POST') {
          const body = await request.json();
          const room = normalizeWorkerRoomCode(body.room || url.searchParams.get('room'));
          const nowMs = Date.now();
          const peerId = sanitizeWorkerPeerId(body.peerId || body.senderId || '');
          const peerName = clampUtf8String(String(body.peerName || body.senderName || 'ডিভাইস').slice(0, 50), 140);
          const peerClient = String(body.peerClient || body.senderClient || 'web').slice(0, 24);

          if (body.type === 'presence' || body.presenceOnly) {
            let metaJson = peerId ? await touchWorkerRoomPeer(room, peerId, peerName, peerClient, nowMs, env) : null;
            if (!metaJson) {
              const metaRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?t=${nowMs}`, {
                headers: { 'Cache-Control': 'no-cache' }
              });
              metaJson = metaRes.ok ? await metaRes.json().catch(() => ({})) : {};
            }
            const mf = metaJson?.fields || {};
            const meta = {
              room,
              last_msg_id: mf.last_msg_id?.stringValue || '',
              last_sender: mf.last_sender?.stringValue || '',
              last_preview: mf.last_preview?.stringValue || '',
              cleared_at_ms: Number(mf.cleared_at_ms?.integerValue || 0)
            };
            const peers = extractWorkerActivePeers(mf, nowMs);
            return Response.json({ success: true, room, presence: true, meta, peers, serverTime: nowMs }, { headers: ROOM_RESP_HEADERS });
          }

          const msg = normalizeWorkerRoomMsg(body, room, { useServerTs: true, authoritativeTs: nowMs });
          const rawPayloadJson = msg.payload ? JSON.stringify(msg.payload) : '';
          const safePayloadJson = utf8ByteLength(rawPayloadJson) <= 125000 ? rawPayloadJson : '';
          const fields = {
            id: { stringValue: msg.id },
            room: { stringValue: msg.room },
            type: { stringValue: msg.type },
            text: { stringValue: msg.text || '' },
            payloadJson: { stringValue: safePayloadJson },
            senderName: { stringValue: msg.senderName || '' },
            senderClient: { stringValue: msg.senderClient || '' },
            senderId: { stringValue: msg.senderId || '' },
            replyToJson: { stringValue: msg.replyTo ? JSON.stringify(msg.replyTo) : '' },
            ts: { integerValue: String(msg.ts) },
            createdAt: { stringValue: msg.createdAt }
          };
          const writeRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(msg.room)}/messages/${encodeURIComponent(msg.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
          });
          if (!writeRes.ok) {
            const errTxt = await writeRes.text().catch(() => '');
            return Response.json({ success: false, error: `Room store error (${writeRes.status}): ${errTxt}` }, { status: 502, headers: ROOM_RESP_HEADERS });
          }
          const preview = clampUtf8String((msg.text || (msg.type === 'nid_data' ? (msg.payload?.name_bn || msg.payload?.doc_number || 'NID ডেটা') : 'বার্তা')).slice(0, 120), 340);
          const metaFields = {
            room: { stringValue: msg.room },
            last_msg_id: { stringValue: msg.id },
            last_sender: { stringValue: msg.senderName || '' },
            last_preview: { stringValue: preview },
            updated_at: { timestampValue: new Date(nowMs).toISOString() }
          };
          const maskPaths = ['room', 'last_msg_id', 'last_sender', 'last_preview', 'updated_at'];
          if (peerId) {
            metaFields.peers = {
              mapValue: {
                fields: {
                  [peerId]: {
                    mapValue: {
                      fields: {
                        name: { stringValue: peerName },
                        client: { stringValue: peerClient },
                        seenAt: { integerValue: String(nowMs) }
                      }
                    }
                  }
                }
              }
            };
            maskPaths.push('peers.' + peerId);
          }
          const metaMask = maskPaths.map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
          let metaPatchRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(msg.room)}?${metaMask}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: metaFields })
          }).catch(() => null);
          if (metaPatchRes && (metaPatchRes.status === 403 || metaPatchRes.status === 400) && peerId) {
            await touchWorkerRoomPeer(msg.room, peerId, peerName, peerClient, nowMs, env);
            const fallbackMask = ['room', 'last_msg_id', 'last_sender', 'last_preview', 'updated_at'].map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
            const fallbackFields = { ...metaFields };
            delete fallbackFields.peers;
            metaPatchRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(msg.room)}?${fallbackMask}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ fields: fallbackFields })
            }).catch(() => null);
          }
          const metaPatchJson = metaPatchRes && metaPatchRes.ok ? await metaPatchRes.json().catch(() => ({})) : {};
          if (metaPatchJson?.fields?.peers?.mapValue?.fields && Object.keys(metaPatchJson.fields.peers.mapValue.fields).length > 20) {
            const prunePromise = pruneWorkerPeersMapIfNeeded(msg.room, metaPatchJson.fields.peers.mapValue.fields, env);
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(prunePromise);
            else await prunePromise;
          }
          const peers = extractWorkerActivePeers(metaPatchJson?.fields || {}, nowMs);
          return Response.json({ success: true, room: msg.room, message: msg, peers, serverTime: nowMs }, { headers: ROOM_RESP_HEADERS });
        }

        if (request.method === 'DELETE') {
          const room = normalizeWorkerRoomCode(url.searchParams.get('room'));
          const clearedAt = Date.now();
          const metaFields = {
            room: { stringValue: room },
            last_msg_id: { stringValue: '' },
            cleared_at_ms: { integerValue: String(clearedAt) },
            updated_at: { timestampValue: new Date(clearedAt).toISOString() }
          };
          const metaMask = Object.keys(metaFields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
          await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/${encodeURIComponent(room)}?${metaMask}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: metaFields })
          });
          return Response.json({ success: true, room, cleared: true, clearedAt, serverTime: clearedAt }, { headers: ROOM_RESP_HEADERS });
        }
      } catch (err) {
        return Response.json({ success: false, error: err.message }, { status: 500, headers: ROOM_RESP_HEADERS });
      }
    }

    if (path === '/api/error-logs') {
      const LOG_HEADERS = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      };
      if (request.method === 'POST') {
        try {
          const entry = await request.json().catch(() => ({}));
          await logWorkerErrorToFirebase({ ...entry, source: entry.source || 'client-telemetry' }, env);
          return Response.json({ success: true }, { headers: LOG_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 500, headers: LOG_HEADERS });
        }
      }
      if (request.method === 'GET') {
        try {
          let logs = [];
          const qRes = await workerFirestoreFetch(env, `${FIRESTORE_DOCS_BASE}:runQuery`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'fc_error_logs' }],
                orderBy: [{ field: { fieldPath: 'ts' }, direction: 'DESCENDING' }],
                limit: 50
              }
            })
          }).catch(() => null);
          if (qRes && qRes.ok) {
            const rows = await qRes.json().catch(() => null);
            const docs = Array.isArray(rows) ? rows.map((r) => r && r.document).filter(Boolean) : [];
            logs = docs.map((d) => {
              const f = d.fields || {};
              return {
                id: f.id?.stringValue || d.name?.split('/').pop(),
                source: f.source?.stringValue || '',
                level: f.level?.stringValue || 'error',
                stage: f.stage?.stringValue || '',
                message: f.message?.stringValue || '',
                detail: f.detail?.stringValue || '',
                model: f.model?.stringValue || '',
                ts: Number(f.ts?.integerValue || f.ts?.doubleValue || 0),
                createdAt: f.createdAt?.stringValue || ''
              };
            });
          }
          if (!logs.length) {
            const res = await workerFirestoreFetch(env, `${FIRESTORE_ERROR_LOGS_BASE}?pageSize=50&t=${Date.now()}`).catch(() => null);
            if (res && res.ok) {
              const j = await res.json().catch(() => ({}));
              const docs = Array.isArray(j.documents) ? j.documents : [];
              logs = docs.map((d) => {
                const f = d.fields || {};
                return {
                  id: f.id?.stringValue || d.name?.split('/').pop(),
                  source: f.source?.stringValue || '',
                  level: f.level?.stringValue || 'error',
                  stage: f.stage?.stringValue || '',
                  message: f.message?.stringValue || '',
                  detail: f.detail?.stringValue || '',
                  model: f.model?.stringValue || '',
                  ts: Number(f.ts?.integerValue || f.ts?.doubleValue || 0),
                  createdAt: f.createdAt?.stringValue || ''
                };
              });
            }
          }
          // Also merge recent FC_SYSTEM_LOGS fallback entries so fallback logs are never invisible
          const fbRes = await workerFirestoreFetch(env, `${FIRESTORE_ROOMS_BASE}/FC_SYSTEM_LOGS:runQuery`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'messages' }],
                orderBy: [{ field: { fieldPath: 'ts' }, direction: 'DESCENDING' }],
                limit: 25
              }
            })
          }).catch(() => null);
          if (fbRes && fbRes.ok) {
            const rows = await fbRes.json().catch(() => null);
            const docs = Array.isArray(rows) ? rows.map((r) => r && r.document).filter(Boolean) : [];
            const seen = new Set(logs.map((l) => l.id));
            for (const d of docs) {
              const f = d.fields || {};
              const id = f.id?.stringValue || d.name?.split('/').pop();
              if (!id || seen.has(id)) continue;
              seen.add(id);
              let payload = {};
              try { payload = JSON.parse(f.payloadJson?.stringValue || '{}'); } catch (_) {}
              logs.push({
                id,
                source: payload.source || f.senderName?.stringValue || 'system',
                level: payload.level || 'error',
                stage: payload.stage || '',
                message: payload.message || f.text?.stringValue || '',
                detail: payload.detail || '',
                model: payload.model || '',
                ts: Number(f.ts?.integerValue || f.ts?.doubleValue || 0),
                createdAt: f.createdAt?.stringValue || ''
              });
            }
          }
          logs.sort((a, b) => (b.ts || 0) - (a.ts || 0));
          return Response.json({ success: true, logs: logs.slice(0, 50) }, { headers: LOG_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message, logs: [] }, { status: 500, headers: LOG_HEADERS });
        }
      }
    }

    // Survey Timer API (detect, store, and fetch per-survey durations in Firestore)
    if (path === '/api/survey-timer') {
      const TIMER_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      };
      const TIMERS_LOG_BASE = `${FIRESTORE_CARDS_BASE}/SURVEY_TIMERS/logs`;
      const TIMERS_TOP_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/survey_timers';
      const HOUSES_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/surveyed_houses';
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
            roomCode: raw.roomCode || raw.room_code ? normalizeWorkerRoomCode(raw.roomCode || raw.room_code) : '',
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

          const fields = {
            session_id: { stringValue: entry.sessionId },
            family_id: { stringValue: entry.familyId || '' },
            doc_id: { stringValue: entry.docId || '' },
            applicant_name: { stringValue: entry.applicantName || '' },
            doc_type: { stringValue: entry.docType || '' },
            source: { stringValue: entry.source || '' },
            room_code: { stringValue: entry.roomCode || '' },
            device_name: { stringValue: entry.deviceName || '' },
            survey_status: { stringValue: entry.surveyStatus || '' },
            timer_status: { stringValue: entry.status },
            readiness_pct: { integerValue: String(entry.readinessPct) },
            start_reason: { stringValue: entry.startReason },
            end_reason: { stringValue: entry.endReason },
            started_at_ms: { integerValue: String(entry.startedAtMs) },
            ended_at_ms: { integerValue: String(entry.endedAtMs) },
            started_at: { timestampValue: entry.startedAt },
            ended_at: { timestampValue: entry.endedAt },
            duration_ms: { integerValue: String(entry.durationMs) },
            duration_sec: { integerValue: String(entry.durationSec) },
            duration_label: { stringValue: entry.durationLabel }
          };
          const mask = Object.keys(fields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
          const syncPromise = (async () => {
            const ops = [
              workerFirestoreFetch(env, `${TIMERS_LOG_BASE}/${encodeURIComponent(entry.sessionId)}?${mask}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields })
              }).catch(() => null),
              workerFirestoreFetch(env, `${TIMERS_TOP_BASE}/${encodeURIComponent(entry.sessionId)}?${mask}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields })
              }).catch(() => null)
            ];
            const targetDocIds = skipDocPatch ? [] : Array.from(new Set([entry.familyId, entry.docId].filter((id) => id && id !== 'SURVEY_TIMERS')));
            if (targetDocIds.length > 0) {
              const docFields = {
                survey_session_id: { stringValue: entry.sessionId },
                survey_started_at: { timestampValue: entry.startedAt },
                survey_ended_at: { timestampValue: entry.endedAt },
                survey_duration_sec: { integerValue: String(entry.durationSec) },
                survey_duration_label: { stringValue: entry.durationLabel },
                survey_timer_status: { stringValue: entry.status }
              };
              const docMask = Object.keys(docFields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
              for (const targetId of targetDocIds) {
                ops.push(
                  workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(targetId)}?${docMask}&currentDocument.exists=true`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fields: docFields })
                  }).catch(() => null),
                  workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(targetId)}/logs/${encodeURIComponent(`timer_${entry.sessionId}`)}?${mask}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fields })
                  }).catch(() => null),
                  workerFirestoreFetch(env, `${HOUSES_BASE}/${encodeURIComponent(targetId)}?${docMask}&currentDocument.exists=true`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fields: docFields })
                  }).catch(() => null)
                );
              }
            }
            await Promise.all(ops);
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
          const roomFilter = url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '';
          let timers = [];
          const parseTimerDoc = (d) => {
            const f = d.fields || {};
            return {
              sessionId: f.session_id?.stringValue || d.name?.split('/').pop() || '',
              familyId: f.family_id?.stringValue || '',
              docId: f.doc_id?.stringValue || '',
              applicantName: f.applicant_name?.stringValue || '',
              docType: f.doc_type?.stringValue || '',
              source: f.source?.stringValue || '',
              roomCode: f.room_code?.stringValue || '',
              deviceName: f.device_name?.stringValue || '',
              surveyStatus: f.survey_status?.stringValue || '',
              status: f.timer_status?.stringValue || 'ended',
              readinessPct: Number(f.readiness_pct?.integerValue || 0),
              startReason: f.start_reason?.stringValue || '',
              endReason: f.end_reason?.stringValue || '',
              startedAtMs: Number(f.started_at_ms?.integerValue || f.started_at_ms?.doubleValue || 0),
              endedAtMs: Number(f.ended_at_ms?.integerValue || f.ended_at_ms?.doubleValue || 0),
              startedAt: f.started_at?.timestampValue || '',
              endedAt: f.ended_at?.timestampValue || '',
              durationMs: Number(f.duration_ms?.integerValue || 0),
              durationSec: Number(f.duration_sec?.integerValue || 0),
              durationLabel: f.duration_label?.stringValue || ''
            };
          };
          const qRes = await workerFirestoreFetch(env, `${FIRESTORE_DOCS_BASE}:runQuery`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'survey_timers' }],
                orderBy: [{ field: { fieldPath: 'ended_at_ms' }, direction: 'DESCENDING' }],
                limit: 300
              }
            })
          }).catch(() => null);
          if (qRes && qRes.ok) {
            const rows = await qRes.json().catch(() => null);
            if (Array.isArray(rows)) {
              timers = rows.map((r) => r && r.document).filter(Boolean).map(parseTimerDoc);
            }
          }
          if (!timers.length) {
            let pageToken = '';
            for (let page = 0; page < 10; page++) {
              const pageUrl = `${TIMERS_LOG_BASE}?pageSize=300&t=${Date.now()}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
              const fsRes = await workerFirestoreFetch(env, pageUrl).catch(() => null);
              if (!fsRes || !fsRes.ok) break;
              const j = await fsRes.json().catch(() => ({}));
              const docs = Array.isArray(j.documents) ? j.documents : [];
              for (const d of docs) timers.push(parseTimerDoc(d));
              if (!j.nextPageToken) break;
              pageToken = j.nextPageToken;
            }
          }
          if (roomFilter) {
            timers = timers.filter((t) => t.roomCode === roomFilter);
          }
          timers.sort((a, b) => (b.endedAtMs || 0) - (a.endedAtMs || 0));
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

    // Authenticated Family Cards & Cloud Backup API (/api/cards, /api/sync-card)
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
            return Response.json({ success: false, error: 'id, fid বা nid প্যারামিটার দিন।' }, { status: 400, headers: CARD_HEADERS });
          }
          for (const cand of candIds) {
            const res = await workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(cand)}?t=${Date.now()}`).catch(() => null);
            if (res && res.ok) {
              const docJson = await res.json().catch(() => null);
              if (docJson && docJson.fields) {
                const parsed = parseWorkerFirestoreFields(docJson);
                let latestBackup = null;
                if (parsed.latest_backup_json) {
                  try { latestBackup = JSON.parse(parsed.latest_backup_json); } catch (_) { latestBackup = null; }
                }
                return Response.json({ success: true, found: true, docId: cand, card: parsed, latestBackup }, { headers: CARD_HEADERS });
              }
            }
          }
          return Response.json({ success: false, found: false, error: 'কার্ড/ব্যাকআপ পাওয়া যায়নি।' }, { status: 404, headers: CARD_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 500, headers: CARD_HEADERS });
        }
      }
      if (request.method === 'POST' || request.method === 'PATCH') {
        try {
          const body = await request.json().catch(() => ({}));
          const rawFid = normalizeDigits(body.fid || body.familyId || body.docId || body.data?.family_id || body.backup?.familyId || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
          const rawNid = normalizeDigits(body.nid || body.data?.nid_number || body.data?.birth_reg_no || body.data?.doc_number || body.backup?.nid || body.backup?.step1?.docNumber || '').replace(/[^0-9]/g, '').slice(0, 24);
          const docId = rawFid || (rawNid ? `nid_${rawNid}` : '');
          if (!docId) {
            return Response.json({ success: false, error: 'docId/familyId বা nid প্রয়োজন।' }, { status: 400, headers: CARD_HEADERS });
          }

          let fields = (body.fields && typeof body.fields === 'object') ? body.fields : null;
          const nowIso = new Date().toISOString();
          if (!fields) {
            fields = { updated_at: { timestampValue: nowIso } };
            const d = body.data || {};
            const bk = body.backup || null;
            const setStr = (k, v, max = 400) => {
              const s = String(v ?? '').trim();
              if (s) fields[k] = { stringValue: s.slice(0, max) };
            };
            if (bk && typeof bk === 'object') {
              const s1 = bk.step1 || {};
              const s2 = bk.step2 || {};
              setStr('family_id', bk.familyId || rawFid || docId, 64);
              setStr('nid_number', rawNid || s1.docNumber || bk.nid || '', 32);
              setStr('name_bn', s2.nameBn || d.name_bn || '', 150);
              setStr('name_en', s2.nameEn || d.name_en || '', 150);
              setStr('dob', s1.dob || d.dob || '', 32);
              setStr('mobile_number', s2.mobile || d.mobile_number || '', 24);
              setStr('backup_timestamp', bk.backupTimestamp || nowIso, 64);
              fields.backup_timestamp = { timestampValue: bk.backupTimestamp || nowIso };
              fields.summary_readiness_pct = { integerValue: String(Math.round(Number(bk.readinessPct) || 0)) };
              if (bk.gps && typeof bk.gps.lat === 'number' && typeof bk.gps.lng === 'number') {
                fields.lat = { doubleValue: Number(bk.gps.lat) };
                fields.lng = { doubleValue: Number(bk.gps.lng) };
                fields.accuracy = { integerValue: String(Math.max(1, Math.round(Number(bk.gps.accuracy) || 10))) };
                setStr('plus_code', bk.gps.plusCode || '', 32);
                fields.geo_recorded_at = { timestampValue: new Date(bk.gps.timestamp || Date.now()).toISOString() };
              }
              if (Number(bk.readinessPct || 0) >= 85 && (!Array.isArray(bk.blockers) || bk.blockers.length === 0)) {
                fields.survey_status = { stringValue: 'COMPLETED' };
              }
              const serializedBk = body.latestBackupJson || JSON.stringify(bk);
              fields.latest_backup_json = { stringValue: clampUtf8String(String(serializedBk), 420000) };
            } else {
              const syncedOk = await syncWorkerToFirestore(d, {
                familyId: rawFid || docId,
                lat: body.lat,
                lng: body.lng,
                accuracy: body.accuracy,
                plusCode: body.plusCode,
                geoRecordedAt: body.geoRecordedAt,
                locationSource: body.locationSource
              }, env);
              return Response.json({ success: syncedOk, docId }, { status: syncedOk ? 200 : 502, headers: CARD_HEADERS });
            }
          }
          const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
          const pRes = await workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(docId)}?${mask}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
          });
          if (!pRes.ok) {
            const errTxt = await pRes.text().catch(() => '');
            return Response.json({ success: false, error: `Firestore card save HTTP ${pRes.status}: ${errTxt.slice(0, 140)}` }, { status: pRes.status === 400 || pRes.status === 403 || pRes.status === 413 ? pRes.status : 502, headers: CARD_HEADERS });
          }

          const bgWork = (async () => {
            if (rawNid.length >= 10 && docId !== `nid_${rawNid}`) {
              const nidFields = {
                nid_number: { stringValue: rawNid },
                family_id: { stringValue: docId },
                ...(fields.name_bn ? { name_bn: fields.name_bn } : {}),
                ...(fields.dob ? { dob: fields.dob } : {}),
                ...(fields.mobile_number ? { mobile_number: fields.mobile_number } : {}),
                ...(fields.summary_readiness_pct ? { summary_readiness_pct: fields.summary_readiness_pct } : {}),
                backup_timestamp: fields.backup_timestamp || { timestampValue: nowIso },
                ...(fields.latest_backup_json ? { latest_backup_json: fields.latest_backup_json } : {})
              };
              const nMask = Object.keys(nidFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
              await workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(`nid_${rawNid}`)}?${nMask}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: nidFields })
              }).catch(() => {});
            }
            if (body.snapshot !== false && body.backup && typeof body.backup === 'object') {
              const subUrl = `${FIRESTORE_CARDS_BASE}/${encodeURIComponent(docId)}/backups/bk_${Date.now()}?updateMask.fieldPaths=backup_json&updateMask.fieldPaths=timestamp&updateMask.fieldPaths=readiness_pct`;
              await workerFirestoreFetch(env, subUrl, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  fields: {
                    backup_json: { stringValue: clampUtf8String(JSON.stringify(body.backup), 420000) },
                    timestamp: { timestampValue: body.backup.backupTimestamp || nowIso },
                    readiness_pct: { integerValue: String(Math.round(Number(body.backup.readinessPct) || 0)) }
                  }
                })
              }).catch(() => {});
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

    // Authenticated Survey Houses & Map Data API (/api/houses)
    if (path === '/api/houses') {
      const HOUSE_HEADERS = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      };
      if (request.method === 'GET') {
        try {
          const fetchCollectionCompact = async (baseUrl, maxPages = 10) => {
            const list = [];
            let pageToken = '';
            for (let p = 0; p < maxPages; p++) {
              const reqUrl = `${baseUrl}?pageSize=200&t=${Date.now()}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
              const r = await workerFirestoreFetch(env, reqUrl).catch(() => null);
              if (!r || !r.ok) break;
              const j = await r.json().catch(() => ({}));
              const docs = Array.isArray(j.documents) ? j.documents : [];
              for (const d of docs) {
                const parsed = parseWorkerFirestoreFields(d);
                delete parsed.latest_backup_json;
                delete parsed.backup_json;
                if (parsed.docId) list.push(parsed);
              }
              if (!j.nextPageToken) break;
              pageToken = j.nextPageToken;
            }
            return list;
          };
          const [houses, cards] = await Promise.all([
            fetchCollectionCompact(FIRESTORE_HOUSES_BASE, 10),
            fetchCollectionCompact(FIRESTORE_CARDS_BASE, 10)
          ]);
          return Response.json({ success: true, houses, cards }, { headers: HOUSE_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message, houses: [], cards: [] }, { status: 500, headers: HOUSE_HEADERS });
        }
      }
      if (request.method === 'POST' || request.method === 'PATCH') {
        try {
          const body = await request.json().catch(() => ({}));
          const raw = (body.house && typeof body.house === 'object') ? body.house : body;
          const docId = String(raw.docId || raw.doc_id || raw.family_id || (raw.nid_number ? `nid_${normalizeDigits(raw.nid_number).replace(/[^0-9]/g, '')}` : '')).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
          if (!docId) {
            return Response.json({ success: false, error: 'house docId প্রয়োজন।' }, { status: 400, headers: HOUSE_HEADERS });
          }
          const nowIso = raw.updated_at || new Date().toISOString();
          const fields = {
            updated_at: { timestampValue: nowIso },
            survey_status: { stringValue: String(raw.survey_status || 'INCOMPLETE_ACTIONABLE').slice(0, 48) }
          };
          const cleanName = String(raw.ladyName || raw.lady_name || raw.primary_lady_name_bn || '').trim().slice(0, 140);
          if (cleanName) {
            fields.lady_name = { stringValue: cleanName };
            fields.primary_lady_name_bn = { stringValue: cleanName };
          }
          const cleanNid = normalizeDigits(raw.nid_number || raw.nid || '').replace(/[^0-9]/g, '').slice(0, 24);
          const cleanFid = normalizeDigits(raw.family_id || raw.familyId || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 64);
          if (cleanNid) fields.nid_number = { stringValue: cleanNid };
          if (cleanFid) fields.family_id = { stringValue: cleanFid };
          if (raw.contactPhone || raw.contact_phone || raw.mobile_number) {
            fields.contact_phone = { stringValue: String(raw.contactPhone || raw.contact_phone || raw.mobile_number).trim().slice(0, 32) };
          }
          if (raw.village) fields.village = { stringValue: String(raw.village).trim().slice(0, 120) };
          if (raw.notes) fields.notes = { stringValue: String(raw.notes).trim().slice(0, 600) };
          if (raw.source) fields.source = { stringValue: String(raw.source).trim().slice(0, 48) };
          if (raw.room_code || body.room) fields.room_code = { stringValue: normalizeWorkerRoomCode(raw.room_code || body.room) };
          if (raw.collector_name || raw.collectorName) fields.collector_name = { stringValue: String(raw.collector_name || raw.collectorName).trim().slice(0, 64) };
          if (Array.isArray(raw.missing_items) && raw.missing_items.length) {
            fields.missing_items = { stringValue: raw.missing_items.slice(0, 20).join(',') };
          } else if (typeof raw.missing_items === 'string' && raw.missing_items.trim()) {
            fields.missing_items = { stringValue: raw.missing_items.trim().slice(0, 300) };
          }
          const lat = Number(raw.lat);
          const lng = Number(raw.lng);
          if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
            fields.lat = { doubleValue: lat };
            fields.lng = { doubleValue: lng };
            fields.accuracy = { integerValue: String(Math.max(1, Math.round(Number(raw.accuracy) || 15))) };
            if (raw.plusCode || raw.plus_code) fields.plus_code = { stringValue: String(raw.plusCode || raw.plus_code).slice(0, 32) };
            fields.geo_recorded_at = { timestampValue: raw.geo_recorded_at || nowIso };
          }
          const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
          const encId = encodeURIComponent(docId);
          const [hRes, cRes] = await Promise.all([
            workerFirestoreFetch(env, `${FIRESTORE_HOUSES_BASE}/${encId}?${mask}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ fields })
            }).catch(() => null),
            workerFirestoreFetch(env, `${FIRESTORE_CARDS_BASE}/${encId}?${mask}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ fields })
            }).catch(() => null)
          ]);
          if (!(hRes && hRes.ok) && !(cRes && cRes.ok)) {
            return Response.json({ success: false, error: `বাড়ি সেভ ব্যর্থ (HTTP ${hRes?.status || cRes?.status || 502})` }, { status: 502, headers: HOUSE_HEADERS });
          }

          const postWork = (async () => {
            if (cleanFid && cleanNid && docId !== `nid_${cleanNid}`) {
              const linkFields = { family_id: { stringValue: cleanFid }, updated_at: { timestampValue: nowIso } };
              const linkMask = Object.keys(linkFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
              await workerFirestoreFetch(env, `${FIRESTORE_HOUSES_BASE}/${encodeURIComponent(`nid_${cleanNid}`)}?${linkMask}&currentDocument.exists=true`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: linkFields })
              }).catch(() => {});
            }
            if (body.emitRoom !== false && (body.room || raw.room_code)) {
              const rCode = normalizeWorkerRoomCode(body.room || raw.room_code);
              await emitWorkerRoomSyncSignal(env, rCode, 'survey_house_saved', `📍 লোকেশন আপডেট: ${cleanName || docId}`, {
                docId,
                family_id: cleanFid,
                nid_number: cleanNid,
                ladyName: cleanName || docId,
                primary_lady_name_bn: cleanName || docId,
                contactPhone: raw.contactPhone || raw.contact_phone || raw.mobile_number || '',
                village: raw.village || '',
                ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, accuracy: Math.max(1, Math.round(Number(raw.accuracy) || 15)), plusCode: raw.plusCode || raw.plus_code || '' } : {}),
                survey_status: fields.survey_status.stringValue,
                updated_at: nowIso
              }, {
                senderName: body.senderName || raw.collector_name || 'ফিল্ড ডিভাইস',
                senderClient: body.senderClient || raw.source || 'bookmarklet',
                senderId: body.senderId || 'house_sync'
              });
            }
          })();
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(postWork);
          else await postWork;

          return Response.json({ success: true, docId, house: { ...raw, docId, updated_at: nowIso } }, { headers: HOUSE_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message }, { status: 400, headers: HOUSE_HEADERS });
        }
      }
    }

    // Multi-Device Application Queue API (Web Clone Form <-> Bookmarklet Top Queue Bar)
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
            const docRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(singleId)}?t=${Date.now()}`).catch(() => null);
            if (!docRes || !docRes.ok) {
              return Response.json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
            }
            const docJson = await docRes.json().catch(() => null);
            const application = parseSurveyApplicationDoc(docJson);
            let media = null;
            if (includeMedia) {
              const mRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(singleId)}/media/bundle?t=${Date.now()}`).catch(() => null);
              if (mRes && mRes.ok) {
                const mDoc = await mRes.json().catch(() => null);
                const mf = mDoc?.fields || {};
                media = {
                  photoData: mf.photo_data?.stringValue || '',
                  signatureData: mf.signature_data?.stringValue || '',
                  houseData: mf.house_data?.stringValue || '',
                  nidFrontData: mf.nid_front_data?.stringValue || '',
                  nidBackData: mf.nid_back_data?.stringValue || ''
                };
              }
            }
            return Response.json({ success: true, application, media }, { headers: APP_HEADERS });
          }

          if (nidCheck || String(rawDocParam || '').trim()) {
            let foundApp = null;
            if (nidCheck) {
              const directIds = [`APP_${nidCheck}`];
              if (nidCheck.length === 17) directIds.push(`APP_${nidCheck.slice(4)}`);
              for (const candId of directIds) {
                const docRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(candId)}?t=${Date.now()}`).catch(() => null);
                if (docRes && docRes.ok) {
                  const docJson = await docRes.json().catch(() => null);
                  if (docJson && docJson.fields) {
                    foundApp = parseSurveyApplicationDoc(docJson);
                    break;
                  }
                }
              }
              if (!foundApp) {
                const qRes = await workerFirestoreFetch(env, `${FIRESTORE_DOCS_BASE}:runQuery`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    structuredQuery: {
                      from: [{ collectionId: 'survey_applications' }],
                      where: {
                        fieldFilter: {
                          field: { fieldPath: 'canonical_doc_number' },
                          op: 'EQUAL',
                          value: { stringValue: nidCheck }
                        }
                      },
                      limit: 1
                    }
                  })
                }).catch(() => null);
                if (qRes && qRes.ok) {
                  const rows = await qRes.json().catch(() => null);
                  const hitDoc = Array.isArray(rows) ? rows.find((r) => r && r.document)?.document : null;
                  if (hitDoc) foundApp = parseSurveyApplicationDoc(hitDoc);
                }
              }
              if (!foundApp && (nidCheck.length === 13 || nidCheck.length === 17)) {
                let pageToken = '';
                for (let page = 0; page < 8 && !foundApp; page++) {
                  const pageUrl = `${FIRESTORE_APPLICATIONS_BASE}?pageSize=200&t=${Date.now()}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
                  const fsRes = await workerFirestoreFetch(env, pageUrl).catch(() => null);
                  if (!fsRes || !fsRes.ok) break;
                  const j = await fsRes.json().catch(() => ({}));
                  const docs = Array.isArray(j.documents) ? j.documents : [];
                  for (const d of docs) {
                    const parsedApp = parseSurveyApplicationDoc(d);
                    const cDoc = parsedApp.canonicalDocNumber || '';
                    if (
                      cDoc === nidCheck ||
                      (nidCheck.length === 13 && cDoc.length === 17 && cDoc.endsWith(nidCheck)) ||
                      (nidCheck.length === 17 && cDoc.length === 13 && nidCheck.endsWith(cDoc))
                    ) {
                      foundApp = parsedApp;
                      break;
                    }
                  }
                  if (!j.nextPageToken) break;
                  pageToken = j.nextPageToken;
                }
              }
            }
            return Response.json({
              success: true,
              exists: Boolean(foundApp),
              application: foundApp,
              applications: foundApp ? [foundApp] : []
            }, { headers: APP_HEADERS });
          }

          const parsedAppLimit = parseInt(url.searchParams.get('limit') || '120', 10);
          const limit = Math.min(300, Math.max(1, Number.isFinite(parsedAppLimit) ? parsedAppLimit : 120));
          const statusFilter = String(url.searchParams.get('status') || 'all').trim().toLowerCase();
          const roomFilter = url.searchParams.get('room') ? normalizeWorkerRoomCode(url.searchParams.get('room')) : '';
          const collectorFilter = String(url.searchParams.get('collector') || '').trim();
          const liteMode = url.searchParams.get('lite') === '1';

          let allApps = [];
          const qAppsRes = await workerFirestoreFetch(env, `${FIRESTORE_DOCS_BASE}:runQuery`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'survey_applications' }],
                orderBy: [{ field: { fieldPath: 'updated_at_ms' }, direction: 'DESCENDING' }],
                limit: 600
              }
            })
          }).catch(() => null);
          if (qAppsRes && qAppsRes.ok) {
            const rows = await qAppsRes.json().catch(() => null);
            if (Array.isArray(rows)) {
              for (const r of rows) {
                if (r && r.document) allApps.push(parseSurveyApplicationDoc(r.document));
              }
            }
          }
          if (!allApps.length) {
            let pageToken = '';
            for (let page = 0; page < 8; page++) {
              const pageUrl = `${FIRESTORE_APPLICATIONS_BASE}?pageSize=200&t=${Date.now()}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
              const fsRes = await workerFirestoreFetch(env, pageUrl).catch(() => null);
              if (!fsRes || !fsRes.ok) break;
              const j = await fsRes.json().catch(() => ({}));
              const docs = Array.isArray(j.documents) ? j.documents : [];
              for (const d of docs) {
                allApps.push(parseSurveyApplicationDoc(d));
              }
              if (!j.nextPageToken) break;
              pageToken = j.nextPageToken;
            }
          }

          if (roomFilter) {
            allApps = allApps.filter((a) => a.roomCode === roomFilter);
          }

          const todayDhakaKey = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
          const toDhakaDayKey = (ms) => new Date((Number(ms) || Date.now()) + 6 * 3600000).toISOString().slice(0, 10);
          const summary = {
            total: allApps.length,
            draft: 0,
            queued: 0,
            in_progress: 0,
            needs_fix: 0,
            submitted: 0,
            todayTotal: 0,
            todaySubmitted: 0,
            docHashes: [],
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
          for (const a of allApps) {
            if (a.canonicalDocNumber) summary.docHashes.push(a.canonicalDocNumber);
            const st = ALLOWED_APPLICATION_STATUSES.has(a.queueStatus) ? a.queueStatus : 'queued';
            summary[st] = (summary[st] || 0) + 1;
            const cName = a.collectorName || 'অজানা';
            if (!summary.byCollector[cName]) {
              summary.byCollector[cName] = {
                total: 0, queued: 0, in_progress: 0, needs_fix: 0, submitted: 0,
                todayTotal: 0, todaySubmitted: 0,
                ocrTracked: 0, cleanOcrCount: 0, ocrCorrectedCount: 0, totalCorrectedFields: 0,
                accuracyPct: null, topCorrectedFields: {}
              };
            }
            const cRec = summary.byCollector[cName];
            cRec.total += 1;
            if (cRec[st] !== undefined) cRec[st] += 1;
            const appDay = toDhakaDayKey(a.updatedAtMs || a.createdAtMs || 0);
            if (appDay === todayDhakaKey) {
              summary.todayTotal += 1;
              cRec.todayTotal += 1;
              if (st === 'submitted') {
                summary.todaySubmitted += 1;
                cRec.todaySubmitted += 1;
              }
            }
            const oStats = a.payload && typeof a.payload === 'object' ? a.payload._ocrStats : null;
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

          let filtered = allApps;
          if (statusFilter && statusFilter !== 'all') {
            filtered = filtered.filter((a) => a.queueStatus === statusFilter);
          }
          if (collectorFilter) {
            filtered = filtered.filter((a) => a.collectorName === collectorFilter);
          }
          filtered.sort((a, b) => (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0));
          summary.docHashes = Array.from(new Set(summary.docHashes));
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

          return Response.json({
            success: true,
            applications: filtered.slice(0, limit).map(stripMediaForLite),
            summary
          }, { headers: APP_HEADERS });
        } catch (err) {
          return Response.json({ success: false, error: err.message, applications: [] }, { status: 500, headers: APP_HEADERS });
        }
      }

      if (request.method === 'POST' || request.method === 'PATCH') {
        try {
          const raw = await request.json();
          const action = String(raw.action || 'upsert').trim().toLowerCase();
          const now = Date.now();

          if (['claim', 'release', 'needs_fix', 'submitted', 'link_family_id'].includes(action)) {
            const targetId = String(raw.appId || raw.app_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
            if (!targetId) {
              return Response.json({ success: false, error: 'appId প্রয়োজন।' }, { status: 400, headers: APP_HEADERS });
            }
            const curRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(targetId)}?t=${now}`).catch(() => null);
            if (!curRes || !curRes.ok) {
              return Response.json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' }, { status: 404, headers: APP_HEADERS });
            }
            const curDocJson = await curRes.json().catch(() => ({}));
            const existing = parseSurveyApplicationDoc(curDocJson);
            const expectedUpdateTime = typeof curDocJson?.updateTime === 'string' ? curDocJson.updateTime : '';

            const actionColName = String(raw.collector_name || raw.collectorName || '').trim();
            if (actionColName) {
              const actionRoom = normalizeWorkerRoomCode(raw.room_code || raw.roomCode || existing.roomCode || 'FC-101');
              const blocked = await getRoomBlockedCollectors(actionRoom);
              if (blocked.some(b => b.toLowerCase() === actionColName.toLowerCase())) {
                return Response.json({ success: false, error: `সহকারী "${actionColName}"-এর এক্সেস স্থগিত করা হয়েছে।` }, { status: 403, headers: APP_HEADERS });
              }
            }

            const patchFields = { updated_at_ms: { integerValue: String(now) } };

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
                return Response.json({
                  success: false,
                  locked: true,
                  error: `এই আবেদনটি ইতিমধ্যেই অন্য ডিভাইসে (${existing.claimedBy}) চলমান আছে।`,
                  application: existing
                }, { status: 409, headers: APP_HEADERS });
              }
              patchFields.queue_status = { stringValue: 'in_progress' };
              patchFields.claimed_by = { stringValue: actor };
              patchFields.claimed_at_ms = { integerValue: String(now) };
              patchFields.fix_note = { stringValue: '' };
            } else if (action === 'release') {
              patchFields.queue_status = { stringValue: 'queued' };
              patchFields.claimed_by = { stringValue: '' };
              patchFields.claimed_at_ms = { integerValue: '0' };
            } else if (action === 'needs_fix') {
              patchFields.queue_status = { stringValue: 'needs_fix' };
              patchFields.claimed_by = { stringValue: '' };
              patchFields.fix_note = { stringValue: String(raw.fixNote || raw.fix_note || 'তথ্য সংশোধন প্রয়োজন').slice(0, 400) };
            } else if (action === 'link_family_id') {
              const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id || '').replace(/[^0-9]/g, '').slice(0, 64);
              if (gfid) patchFields.gov_family_id = { stringValue: gfid };
            } else if (action === 'submitted') {
              const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id || existing.govFamilyId || '').replace(/[^0-9]/g, '').slice(0, 64);
              patchFields.queue_status = { stringValue: 'submitted' };
              patchFields.submitted_at_ms = { integerValue: String(now) };
              if (gfid) patchFields.gov_family_id = { stringValue: gfid };
              if (raw.payload && typeof raw.payload === 'object') {
                const mergedPayload = stripLargePayloadFields({ ...(existing.payload || {}), ...raw.payload });
                const serialized = serializeBoundedPayload(mergedPayload);
                patchFields.payload_json = { stringValue: serialized.json };
              }
              if (Number.isFinite(Number(raw.memberCount)) && Number(raw.memberCount) > 0) {
                patchFields.member_count = { integerValue: String(Math.round(Number(raw.memberCount))) };
              }
            }

            const mask = Object.keys(patchFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
            const precondition = (!raw.force && expectedUpdateTime)
              ? `&currentDocument.updateTime=${encodeURIComponent(expectedUpdateTime)}`
              : '';
            const pRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(targetId)}?${mask}${precondition}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ fields: patchFields })
            });
            if (!pRes.ok) {
              if ([400, 409, 412].includes(pRes.status)) {
                return Response.json({
                  success: false,
                  conflict: true,
                  locked: action === 'claim',
                  error: 'এই আবেদনটি একই সময়ে অন্য ডিভাইসে ক্লেইম বা আপডেট হয়েছে — রিফ্রেশ করে আবার চেষ্টা করুন।'
                }, { status: 409, headers: APP_HEADERS });
              }
              return Response.json({ success: false, error: `Firestore HTTP ${pRes.status}` }, { status: 502, headers: APP_HEADERS });
            }
            const updatedDoc = parseSurveyApplicationDoc(await pRes.json().catch(() => ({})));
            const actionRoom = normalizeWorkerRoomCode(raw.room_code || raw.roomCode || updatedDoc.roomCode || 'FC-101');
            const bgSync = (async () => {
              await mirrorApplicationStatusToHouseAndCard(env, updatedDoc, { fixNote: updatedDoc.fixNote });
              await emitWorkerRoomSyncSignal(env, actionRoom, 'application_status', `🔄 কিউ আপডেট: ${updatedDoc.applicantNameBn || updatedDoc.canonicalDocNumber || updatedDoc.appId} (${updatedDoc.queueStatus})`, {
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
              });
            })();
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(bgSync);
            else await bgSync;
            return Response.json({ success: true, application: updatedDoc }, { headers: APP_HEADERS });
          }

          // Upsert full application payload (from Web Clone Form / Scanner)
          const payload = (raw.payload && typeof raw.payload === 'object') ? raw.payload : raw;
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

          const appId = makeApplicationId(canonicalDoc, raw.appId || raw.app_id);
          const existingRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(appId)}?t=${now}`).catch(() => null);
          let existingApp = null;
          if (existingRes && existingRes.ok) {
            existingApp = parseSurveyApplicationDoc(await existingRes.json().catch(() => ({})));
          }

          if (raw.checkDuplicateOnly) {
            return Response.json({ success: true, exists: Boolean(existingApp), application: existingApp }, { headers: APP_HEADERS });
          }

          if (existingApp && existingApp.queueStatus === 'submitted' && !raw.forceOverwrite) {
            if (raw.source === 'bookmarklet' && (raw.govFamilyId || raw.gov_family_id)) {
              const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id).replace(/[^0-9]/g, '').slice(0, 64);
              if (gfid && gfid !== existingApp.govFamilyId) {
                await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(appId)}?updateMask.fieldPaths=gov_family_id&updateMask.fieldPaths=updated_at_ms`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ fields: { gov_family_id: { stringValue: gfid }, updated_at_ms: { integerValue: String(now) } } })
                }).catch(() => {});
                existingApp.govFamilyId = gfid;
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
          const roomForCheck = normalizeWorkerRoomCode(raw.room_code || raw.roomCode || existingApp?.roomCode || 'FC-101');
          if (colNameForCheck && roomForCheck) {
            const blocked = await getRoomBlockedCollectors(roomForCheck);
            if (blocked.some(b => b.toLowerCase() === colNameForCheck.toLowerCase())) {
              return Response.json({ success: false, error: `সহকারী "${colNameForCheck}"-এর এক্সেস স্থগিত করা হয়েছে।` }, { status: 403, headers: APP_HEADERS });
            }
          }

          const media = raw.media && typeof raw.media === 'object' ? raw.media : null;
          const existingFlagsSet = new Set(String(existingApp?.photoFlags || '').split(',').map(s => s.trim()).filter(Boolean));
          let mediaSavedOk = false;
          let mediaError = '';
          const mediaErrors = [];
          const uploadedMediaFlags = [];
          const omittedMediaFields = [];
          if (media && (media.photoData || media.signatureData || media.houseData || media.nidFrontData || media.nidBackData)) {
            const MEDIA_BUDGET_BYTES = 900000;
            const PER_FIELD_CAP_BYTES = {
              photo_data: 380 * 1024,
              signature_data: 230 * 1024,
              house_data: 380 * 1024,
              nid_front_data: 380 * 1024,
              nid_back_data: 380 * 1024
            };
            const rawMediaItems = [
              { key: 'photo_data', flag: 'photo', val: media.photoData ? String(media.photoData) : '' },
              { key: 'signature_data', flag: 'signature', val: media.signatureData ? String(media.signatureData) : '' },
              { key: 'house_data', flag: 'house', val: media.houseData ? String(media.houseData) : '' },
              { key: 'nid_front_data', flag: 'nid_ref', val: media.nidFrontData ? String(media.nidFrontData) : '' },
              { key: 'nid_back_data', flag: 'nid_back', val: media.nidBackData ? String(media.nidBackData) : '' }
            ].filter((it) => Boolean(it.val));

            const byteLen = (s) => new TextEncoder().encode(s).length;
            const keptItems = [];
            for (const it of rawMediaItems) {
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
            if (keptItems.length > 0) {
              const mediaFields = {
                app_id: { stringValue: appId },
                updated_at_ms: { integerValue: String(now) }
              };
              for (const it of keptItems) {
                mediaFields[it.key] = { stringValue: it.val };
              }
              const mMask = Object.keys(mediaFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
              try {
                const mRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(appId)}/media/bundle?${mMask}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ fields: mediaFields })
                });
                if (mRes && mRes.ok) {
                  mediaSavedOk = true;
                  for (const it of keptItems) uploadedMediaFlags.push(it.flag);
                } else {
                  const errTxt = mRes ? await mRes.text().catch(() => '') : '';
                  mediaError = `Firestore media PATCH HTTP ${mRes ? mRes.status : 'unknown'}${errTxt ? `: ${errTxt.slice(0, 120)}` : ''}`;
                  console.error('[WorkerApplications] Media bundle save failed:', mediaError);
                }
              } catch (mErr) {
                mediaError = `Firestore media PATCH network error: ${mErr?.message || mErr}`;
                console.error('[WorkerApplications] Media bundle save error:', mediaError);
              }
            } else if (mediaErrors.length) {
              mediaError = mediaErrors.join('; ');
            }
          }

          const photoFlagsSet = new Set([...existingFlagsSet, ...uploadedMediaFlags]);
          const photoFlagsList = ['photo', 'signature', 'house', 'nid_ref', 'nid_back'].filter((f) => photoFlagsSet.has(f));
          const photoFlags = photoFlagsList.join(',');

          const nameBn = String(step2.nameBn || raw.applicant_name_bn || raw.name_bn || payload.name_bn || '').trim();
          const nameEn = String(step2.nameEn || raw.applicant_name_en || raw.name_en || payload.name_en || '').trim().toUpperCase();
          const mobileNumber = normalizeDigits(step2.mobile || raw.mobile_number || payload.mobile_number || '').replace(/[^0-9]/g, '').slice(0, 15);
          const village = String(step4.village || raw.village || '').trim();

          const normalizedPayload = {
            ...payload,
            app_id: appId,
            canonical_doc_number: canonicalDoc,
            doc_type: docType,
            dob,
            step1: { ...step1, docType, docNumber: canonicalDoc, dob },
            step2: { ...step2, nameBn, nameEn, mobile: mobileNumber },
            step9_members: members
          };
          const serializedPayload = serializeSafePayloadJson(normalizedPayload);
          if (!serializedPayload.ok) {
            return Response.json({
              success: false,
              error: 'আবেদনের পেলোড ডেটা অতিরিক্ত বড় (সর্বোচ্চ সীমা অতিক্রম করেছে)।'
            }, { status: 413, headers: APP_HEADERS });
          }

          const declaredTotal = Number(raw.member_count ?? raw.memberCount ?? payload.step5?.totalMembers ?? 0) || 0;
          const computedMemberCount = Math.max(declaredTotal, (nameBn || nameEn || canonicalDoc) ? (members.length + 1) : members.length);
          const appRecord = {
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
            room_code: normalizeWorkerRoomCode(raw.room_code || raw.roomCode || existingApp?.roomCode || 'FC-101'),
            claimed_by: queueStatus === 'queued' ? '' : (existingApp?.claimedBy || ''),
            claimed_at_ms: queueStatus === 'queued' ? 0 : (existingApp?.claimedAtMs || 0),
            submitted_at_ms: existingApp?.submittedAtMs || 0,
            gov_family_id: String(raw.gov_family_id || raw.govFamilyId || existingApp?.govFamilyId || '').trim(),
            fix_note: queueStatus === 'queued' ? '' : (existingApp?.fixNote || ''),
            readiness_pct: Number(raw.readiness_pct ?? raw.readinessPct ?? existingApp?.readinessPct ?? 0) || 0,
            member_count: computedMemberCount,
            has_photos: photoFlagsList.length > 0,
            photo_flags: photoFlags,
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
          };

          const fields = buildSurveyApplicationFields(appRecord);
          const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
          const saveRes = await workerFirestoreFetch(env, `${FIRESTORE_APPLICATIONS_BASE}/${encodeURIComponent(appId)}?${mask}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
          });
          if (!saveRes.ok) {
            const errTxt = await saveRes.text().catch(() => '');
            return Response.json({ success: false, error: `ডাটাবেসে সেভ ব্যর্থ (HTTP ${saveRes.status}): ${errTxt.slice(0, 140)}` }, { status: 502, headers: APP_HEADERS });
          }

          const savedParsed = parseSurveyApplicationDoc(await saveRes.json().catch(() => ({})));
          // Live map & room bridge: mirror valid Clone App GPS coordinates to surveyed_houses + room signal
          const validLat = savedParsed.lat !== null && Number.isFinite(Number(savedParsed.lat)) && Number(savedParsed.lat) >= -90 && Number(savedParsed.lat) <= 90;
          const validLng = savedParsed.lng !== null && Number.isFinite(Number(savedParsed.lng)) && Number(savedParsed.lng) >= -180 && Number(savedParsed.lng) <= 180;
          const hasValidGps = validLat && validLng && !(Number(savedParsed.lat) === 0 && Number(savedParsed.lng) === 0) && Boolean(nameBn || nameEn);
          const houseStatus = queueStatus === 'submitted' ? 'COMPLETED' : (queueStatus === 'needs_fix' ? 'INCOMPLETE_ACTIONABLE' : 'IN_PROGRESS');
          const houseDocId = canonicalDoc ? `nid_${canonicalDoc}` : appId;
          const mirrorTask = (async () => {
            if (hasValidGps) {
              const houseFields = {
                lady_name: { stringValue: (nameBn || nameEn).slice(0, 120) },
                primary_lady_name_bn: { stringValue: (nameBn || nameEn).slice(0, 120) },
                nid_number: { stringValue: canonicalDoc },
                ...(savedParsed.govFamilyId ? { family_id: { stringValue: savedParsed.govFamilyId } } : {}),
                contact_phone: { stringValue: mobileNumber },
                village: { stringValue: village.slice(0, 120) },
                lat: { doubleValue: Number(savedParsed.lat) },
                lng: { doubleValue: Number(savedParsed.lng) },
                plus_code: { stringValue: savedParsed.plusCode || '' },
                survey_status: { stringValue: houseStatus },
                room_code: { stringValue: savedParsed.roomCode || 'FC-101' },
                collector_name: { stringValue: savedParsed.collectorName || '' },
                source: { stringValue: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app' },
                geo_recorded_at: { stringValue: appRecord.geo_recorded_at || new Date(now).toISOString() },
                updated_at: { timestampValue: new Date(now).toISOString() }
              };
              if (Number.isFinite(Number(appRecord.accuracy)) && Number(appRecord.accuracy) > 0) {
                houseFields.accuracy = { doubleValue: Math.round(Number(appRecord.accuracy)) };
              }
              const hMask = Object.keys(houseFields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
              const hRes = await workerFirestoreFetch(env, `${FIRESTORE_DOCS_BASE}/surveyed_houses/${encodeURIComponent(houseDocId)}?${hMask}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: houseFields })
              }).catch((err) => { console.error('[WorkerMirror] surveyed_houses error:', err?.message || err); return null; });
              if (hRes && !hRes.ok) console.warn('[WorkerMirror] surveyed_houses HTTP', hRes.status);
            } else {
              await mirrorApplicationStatusToHouseAndCard(env, savedParsed);
            }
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
            }
          })();
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(mirrorTask);
          else await mirrorTask;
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
        const room = normalizeWorkerRoomCode(url.searchParams.get('room') || 'FC-101');
        const blocked = await getRoomBlockedCollectors(room);
        return Response.json({ success: true, room, blocked }, { headers: CORS_HEADERS });
      }
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const expectedAdminToken = String(env.FC_ADMIN_TOKEN || '').trim();
        const suppliedAdminToken = String(request.headers.get('x-admin-token') || body.adminToken || body.admin_token || '').trim();
        let isAuthorizedAdmin = false;
        if (expectedAdminToken) {
          if (!suppliedAdminToken || suppliedAdminToken !== expectedAdminToken) {
            return Response.json({ success: false, error: 'কোঅর্ডিনেটর অ্যাডমিন টোকেন সঠিক নয়।' }, { status: 403, headers: CORS_HEADERS });
          }
          isAuthorizedAdmin = true;
        }
        const allowedColTokensRaw = String(env.FC_COLLECTOR_TOKENS || '').trim();
        if (!isAuthorizedAdmin && allowedColTokensRaw) {
          const allowed = allowedColTokensRaw.split(',').map(s => s.trim()).filter(Boolean);
          const suppliedCol = String(request.headers.get('x-collector-token') || body.collectorToken || body.collector_token || '').trim();
          if (allowed.length && (!suppliedCol || !allowed.includes(suppliedCol))) {
            return Response.json({ success: false, error: 'অ্যাসিস্ট্যান্ট/কোঅর্ডিনেটর টোকেন সঠিক নয়।' }, { status: 403, headers: CORS_HEADERS });
          }
        }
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
      for (const [k, v] of WORKER_PAIRING_CACHE.entries()) {
        if (!v || now > Number(v.expiresAtMs || 0)) WORKER_PAIRING_CACHE.delete(k);
      }

      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const pairing = {
          room: normalizeWorkerRoomCode(body.room || 'FC-101'),
          collectorName: String(body.collectorName || '').trim().slice(0, 64),
          gkey: String(body.gkey || '').trim().slice(0, 256),
          dkey: String(body.dkey || '').trim().slice(0, 256),
          provider: String(body.provider || '').trim().slice(0, 40),
          gmodel: String(body.gmodel || '').trim().slice(0, 64),
          token: String(body.token || '').trim().slice(0, 128),
          createdAtMs: now,
          expiresAtMs: now + PAIRING_CODE_TTL_MS
        };
        if (!pairing.gkey && !pairing.dkey && !pairing.token && !pairing.collectorName) {
          return Response.json({ success: false, error: 'পেয়ারিং তথ্য খালি।' }, { status: 400, headers: PAIR_HEADERS });
        }
        const code = generateWorkerPairingCode(8);
        WORKER_PAIRING_CACHE.set(code, pairing);

        const fsDocUrl = `${FIRESTORE_COLLECTOR_ACCESS_BASE}/pair_${encodeURIComponent(code)}`;
        const fsRes = await workerFirestoreFetch(env, fsDocUrl, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              room: { stringValue: pairing.room },
              collector_name: { stringValue: pairing.collectorName },
              gkey: { stringValue: pairing.gkey },
              dkey: { stringValue: pairing.dkey },
              provider: { stringValue: pairing.provider },
              gmodel: { stringValue: pairing.gmodel },
              token: { stringValue: pairing.token },
              created_at_ms: { integerValue: String(pairing.createdAtMs) },
              expires_at_ms: { integerValue: String(pairing.expiresAtMs) }
            }
          })
        }).catch(() => null);
        return Response.json({
          success: true,
          code,
          expiresAtMs: pairing.expiresAtMs,
          ttlSeconds: Math.round(PAIRING_CODE_TTL_MS / 1000),
          persisted: Boolean(fsRes && fsRes.ok)
        }, { headers: PAIR_HEADERS });
      }

      if (request.method === 'GET') {
        const code = String(url.searchParams.get('code') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!code || code.length < 4 || code.length > 16) {
          return Response.json({ success: false, error: 'সঠিক পেয়ারিং কোড দিন।' }, { status: 400, headers: PAIR_HEADERS });
        }
        let rec = WORKER_PAIRING_CACHE.get(code) || null;
        if (rec) WORKER_PAIRING_CACHE.delete(code);

        const fsDocUrl = `${FIRESTORE_COLLECTOR_ACCESS_BASE}/pair_${encodeURIComponent(code)}`;
        const fsRead = await workerFirestoreFetch(env, fsDocUrl, { cache: 'no-store' }).catch(() => null);
        if (fsRead && fsRead.ok) {
          const doc = await fsRead.json().catch(() => null);
          const f = doc?.fields;
          if (f) {
            const expMs = Number(f.expires_at_ms?.integerValue || 0);
            const delUrl = doc.updateTime
              ? `${fsDocUrl}?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`
              : fsDocUrl;
            const delRes = await workerFirestoreFetch(env, delUrl, { method: 'DELETE' }).catch(() => null);
            if (delRes && (delRes.status === 404 || delRes.status === 409 || delRes.status === 412)) {
              return Response.json({ success: false, error: 'পেয়ারিং কোড ইতিমধ্যে ব্যবহৃত হয়েছে।' }, { status: 409, headers: PAIR_HEADERS });
            }
            rec = {
              room: f.room?.stringValue || 'FC-101',
              collectorName: f.collector_name?.stringValue || '',
              gkey: f.gkey?.stringValue || '',
              dkey: f.dkey?.stringValue || '',
              provider: f.provider?.stringValue || '',
              gmodel: f.gmodel?.stringValue || '',
              token: f.token?.stringValue || '',
              createdAtMs: Number(f.created_at_ms?.integerValue || 0),
              expiresAtMs: expMs
            };
          }
        }
        if (!rec) {
          return Response.json({ success: false, error: 'পেয়ারিং কোড পাওয়া যায়নি বা ইতিমধ্যে ব্যবহৃত হয়েছে।' }, { status: 404, headers: PAIR_HEADERS });
        }
        if (Date.now() > Number(rec.expiresAtMs || 0)) {
          return Response.json({ success: false, error: 'পেয়ারিং কোডের মেয়াদ (৫ মিনিট) শেষ হয়েছে।' }, { status: 410, headers: PAIR_HEADERS });
        }
        return Response.json({ success: true, pairing: rec }, { headers: PAIR_HEADERS });
      }
    }

    // Health check endpoint
    if (path === '/api/info') {
      return Response.json({
        status: 'online',
        edge: 'cloudflare-worker',
        hasEnvApiKey: Boolean(env.GEMINI_API_KEY),
        hasDeepSeekKey: Boolean(env.DEEPSEEK_API_KEY),
        providers: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-argon', 'gemini-3.1-flash-lite', 'deepseek-flash'],
        bdtPerUsd: BDT_PER_USD,
        deepSeekPeakNow: isDeepSeekPeakUtc(),
        pricing: AI_MODEL_CATALOG,
        features: ['room_messaging', 'cloud_room_sync', 'nid_data_share', 'summary_share', 'survey_timer', 'survey_applications_queue', 'collector_roster_control'],
        upstream: ORIGIN_BASE
      }, { headers: CORS_HEADERS });
    }

    let targetPath = path;
    if (path === '/' || path === '') targetPath = '/index.html';
    else if (path === '/bookmarklet' || path === '/bookmarklet/') targetPath = '/bookmarklet/index.html';
    else if (path === '/bookmarklet.min.js') targetPath = '/bookmarklet/bookmarklet.min.js';
    else if (path === '/online-application-family-card' || path === '/online-application-family-card/') targetPath = '/online-application-family-card/index.html';

    const shouldNoCache = (
      path === '/' ||
      path === '' ||
      path === '/bookmarklet' ||
      path.startsWith('/online-application-family-card') ||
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
          : (path === '/online-application-family-card' ? '/online-application-family-card/' : (path || '/')));
      const assetReq = new Request(new URL(assetsPath + url.search, request.url), request);
      const assetRes = await env.ASSETS.fetch(assetReq);
      if (assetRes && assetRes.status !== 404) {
        const outHeaders = new Headers(assetRes.headers);
        outHeaders.set('Access-Control-Allow-Origin', '*');
        if (shouldNoCache) {
          outHeaders.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
        return new Response(assetRes.body, {
          status: assetRes.status,
          headers: outHeaders
        });
      }
    }

    // Static & Bookmarklet Assets via global Firebase CDN upstream with full CORS (Worker mode)
    if (path === '/bookmarklet/extension.zip' || path === '/extension.zip') {
      return Response.redirect(ORIGIN_BASE + '/extension.zip', 302);
    }

    const upstreamRes = await fetch(ORIGIN_BASE + targetPath + url.search);
    const outHeaders = new Headers(upstreamRes.headers);
    outHeaders.set('Access-Control-Allow-Origin', '*');
    if (shouldNoCache) {
      outHeaders.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders
    });
  }
};
