import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import crypto from 'crypto';
import { Readable } from 'stream';

dotenv.config();

const productionMode = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: (origin, cb) => cb(null, isAllowedServerCorsOrigin(origin)),
    methods: ['GET', 'POST']
  },
  maxHttpBufferSize: 25 * 1024 * 1024 // 25 MB for high-res images
});
io.use((socket, next) => {
  if (productionMode) return next(new Error('Production realtime connections use the authenticated Cloudflare event stream.'));
  return next();
});

const PORT = process.env.PORT || 3000;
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

function timingSafeEqualServerStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ha = crypto.createHash('sha256').update(sa).digest();
  const hb = crypto.createHash('sha256').update(sb).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isAllowedServerCorsOrigin(origin) {
  const o = String(origin || '').trim();
  if (!o) return true;
  if (o === 'https://familycard-10n.pages.dev' || o === 'https://fc.bhata.gov.bd') return true;
  if (/^https:\/\/[a-z0-9-]+\.familycard-10n\.pages\.dev$/i.test(o)) return true;
  if (/^chrome-extension:\/\/[a-p]{32}$/i.test(o)) return true;
  if (!productionMode && /^https?:\/\/(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?$/i.test(o)) return true;
  const extras = String(process.env.FC_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return extras.includes(o);
}

app.use(cors({
  origin: (origin, cb) => cb(null, isAllowedServerCorsOrigin(origin)),
  allowedHeaders: ['Content-Type', 'Authorization', 'If-None-Match', 'x-collector-token', 'x-device-session', 'x-fc-room', 'x-fc-client', 'x-admin-token', 'x-admin-session', 'x-migrate-secret'],
  exposedHeaders: ['ETag', 'X-FC-Cache', 'X-FC-Shard'],
  maxAge: 86400
}));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
const PROTECTED_API_PREFIXES = [
  '/api/cards', '/api/sync-card', '/api/houses', '/api/applications',
  '/api/room-messages', '/api/rooms', '/api/survey-timer', '/api/error-logs',
  '/api/events', '/api/events-ticket', '/api/pairing-code', '/api/collectors', '/api/ocr-nid', '/api/extract-nid',
  '/api/supervisor-review', '/api/auth/logout', '/api/auth/revoke-room', '/api/info'
];
const localDeviceSessions = new Map();
const localEventTickets = new Map();

// Transparent /api/v2/* -> /api/* alias so local server matches Cloudflare Worker v2 shield
app.use((req, res, next) => {
  if (typeof req.url === 'string' && req.url.startsWith('/api/v2/')) {
    req.url = '/api/' + req.url.slice('/api/v2/'.length);
    if (typeof req.originalUrl === 'string' && req.originalUrl.startsWith('/api/v2/')) {
      req.originalUrl = '/api/' + req.originalUrl.slice('/api/v2/'.length);
    }
  }
  next();
});

app.use('/api', async (req, res, next) => {
  const requestPath = String(req.originalUrl || req.url || '').split('?')[0];
  const reqOrigin = String(req.headers.origin || '').trim();
  if (reqOrigin && !isAllowedServerCorsOrigin(reqOrigin)) {
    return res.status(403).json({ success: false, error: 'Cross-origin API access from this origin is not allowed.' });
  }
  if (requestPath === '/api/pairing-code' && String(req.method || 'GET').toUpperCase() === 'GET') {
    if (!productionMode) return next();
  }

  if (productionMode) {
    const edgeOrigin = String(process.env.FC_EDGE_API_ORIGIN || '').trim().replace(/\/+$/, '');
    if (!edgeOrigin) {
      return res.status(503).json({ success: false, error: 'Production data APIs require FC_EDGE_API_ORIGIN.' });
    }
    try {
      const target = new URL(req.originalUrl || req.url, `${edgeOrigin}/`);
      const headers = {};
      for (const name of ['content-type', 'authorization', 'x-admin-token', 'x-admin-session', 'x-collector-token', 'x-device-session', 'x-fc-room', 'x-fc-client', 'last-event-id']) {
        const value = req.headers[name];
        if (value) headers[name] = value;
      }
      const method = String(req.method || 'GET').toUpperCase();
      const body = ['GET', 'HEAD'].includes(method) ? undefined : JSON.stringify(req.body || {});
      const isLongEdgeRoute = requestPath === '/api/events' || requestPath === '/api/ocr-nid' || requestPath === '/api/extract-nid';
      const proxyCtrl = new AbortController();
      const proxyTimeout = setTimeout(() => proxyCtrl.abort(), isLongEdgeRoute ? 65000 : 30000);
      req.on('close', () => { try { proxyCtrl.abort(); } catch (_) {} });
      let edgeResponse;
      try {
        edgeResponse = await fetch(target, {
          method,
          headers,
          body,
          signal: proxyCtrl.signal
        });
      } finally {
        clearTimeout(proxyTimeout);
      }
      res.status(edgeResponse.status);
      for (const name of ['content-type', 'cache-control', 'retry-after']) {
        const value = edgeResponse.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      if (String(edgeResponse.headers.get('content-type') || '').includes('text/event-stream') && edgeResponse.body) {
        const nodeStream = Readable.fromWeb(edgeResponse.body);
        nodeStream.on('error', () => { try { res.end(); } catch (_) {} });
        req.on('close', () => { try { nodeStream.destroy(); } catch (_) {} });
        nodeStream.pipe(res);
        return;
      }
      return res.send(await edgeResponse.text());
    } catch (err) {
      console.error('[Edge API proxy] Request failed:', err?.message || err);
      return res.status(502).json({ success: false, error: 'Shared edge data service is unavailable.' });
    }
  }

  const isPairingExchange = requestPath === '/api/pairing-code' && String(req.method).toUpperCase() === 'GET';
  if (isPairingExchange) return next();

  const pathRoomMatch = requestPath.match(/^\/api\/rooms\/([^/]+)\//i);
  const pathRoomRaw = pathRoomMatch ? decodeURIComponent(pathRoomMatch[1]) : '';
  const roomRaw = String(
    req.headers['x-fc-room'] ||
    pathRoomRaw ||
    req.query?.room ||
    req.body?.room ||
    req.body?.roomCode ||
    req.body?.room_code ||
    ''
  ).trim();
  const room = roomRaw ? normalizeRoomCode(roomRaw) : '';
  const adminToken = String(process.env.FC_ADMIN_TOKEN || '').trim();
  const suppliedAdmin = String(req.headers['x-admin-token'] || '').trim();
  const isAdmin = Boolean(adminToken && suppliedAdmin && timingSafeEqualServerStr(suppliedAdmin, adminToken));
  const requestedRoomRaw = String(
    pathRoomRaw ||
    req.query?.room ||
    req.body?.room ||
    req.body?.roomCode ||
    req.body?.room_code ||
    ''
  ).trim();
  if (!isAdmin && room && requestedRoomRaw && normalizeRoomCode(requestedRoomRaw) !== room) {
    return res.status(403).json({ success: false, error: 'Requested room does not match the authorized room.' });
  }
  const requiredScope = (requestPath.startsWith('/api/applications') || requestPath.startsWith('/api/supervisor-review'))
    ? 'applications'
    : (requestPath.startsWith('/api/cards') || requestPath.startsWith('/api/sync-card'))
      ? 'cards'
      : requestPath.startsWith('/api/houses')
        ? 'houses'
        : (requestPath.startsWith('/api/ocr-nid') || requestPath.startsWith('/api/extract-nid'))
          ? 'ocr'
          : 'room';
  const localDevelopmentAllowed = !productionMode
    && String(process.env.FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV || '').toLowerCase() === 'true';
  let authorized = isAdmin || localDevelopmentAllowed;
  const suppliedSession = String(req.headers['x-device-session'] || '').trim();
  if (!authorized && suppliedSession && room) {
    const tokenHash = crypto.createHash('sha256').update(suppliedSession).digest('hex');
    const session = localDeviceSessions.get(tokenHash);
    authorized = Boolean(
      session
      && session.room === room
      && session.expiresAtMs > Date.now()
      && Array.isArray(session.scopes)
      && session.scopes.includes(requiredScope)
    );
  }
  if (!authorized && requestPath === '/api/events' && String(req.method).toUpperCase() === 'GET' && req.query?.ticket && room) {
    const ticketHash = crypto.createHash('sha256').update(String(req.query.ticket)).digest('hex');
    const ticket = localEventTickets.get(ticketHash);
    if (ticket && ticket.room === room && ticket.expiresAtMs > Date.now()) {
      localEventTickets.delete(ticketHash);
      authorized = true;
    }
  }
  const tokenMapRaw = String(process.env.FC_COLLECTOR_ROOM_TOKENS || '{}');
  let tokenMap = {};
  try {
    const parsed = JSON.parse(tokenMapRaw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) tokenMap = parsed;
  } catch (_) {}
  const roomTokens = room
    ? Object.entries(tokenMap).find(([roomKey]) => normalizeRoomCode(roomKey) === room)?.[1]
    : null;
  const allowed = (Array.isArray(roomTokens) ? roomTokens : [roomTokens])
    .map((token) => String(token || '').trim())
    .filter(Boolean);
  const suppliedCollector = String(req.headers['x-collector-token'] || '').trim();
  const isCollectorAuth = Boolean(room && suppliedCollector && allowed.some((tok) => timingSafeEqualServerStr(suppliedCollector, tok)));
  if (!authorized && isCollectorAuth) authorized = true;
  if (!authorized) {
    return res.status(403).json({ success: false, error: 'Protected API access requires a valid room-scoped device session or collector token.' });
  }
  req.authRoom = room || 'FC-101';
  req.authIsAdmin = isAdmin;
  req.authMethod = isAdmin ? 'admin' : (isCollectorAuth ? 'collector_token' : (localDevelopmentAllowed ? 'local_dev' : 'device_session'));
  if (requestPath === '/api/error-logs' && !isAdmin) {
    return res.status(403).json({ success: false, error: 'Admin access is required.' });
  }
  return next();
});
app.use((req, res, next) => {
  if (/^\/_worker\.js(?:$|\?)/i.test(req.path || '')) {
    return res.status(404).send('Not Found');
  }
  next();
});
app.use(express.static(path.join(__dirname, '../public')));
app.use('/bookmarklet', express.static(path.join(__dirname, '../public/bookmarklet')));
app.use('/bookmarklet', express.static(path.join(__dirname, '../bookmarklet')));
app.use('/online-application-family-card', express.static(path.join(__dirname, '../public/online-application-family-card')));

// Helper to get local Wi-Fi / LAN IP addresses
function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

// Helper to normalize Bengali numerals (০-৯) to English (0-9)
function normalizeDigits(str) {
  if (!str) return '';
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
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

const EN_NAME_WORD_MAP = {
  'MD.': 'মোঃ', 'MD': 'মোঃ', 'MOHD': 'মোঃ', 'MOHAMMAD': 'মোহাম্মদ', 'MOHAMMED': 'মোহাম্মদ', 'MUHAMMAD': 'মুহাম্মদ',
  'MST.': 'মোছাঃ', 'MST': 'মোছাঃ', 'MOSAMMAT': 'মোছাঃ', 'MOSAMMOT': 'মোছাঃ', 'MRS': 'বেগম',
  'SRI': 'শ্রী', 'SHREE': 'শ্রী', 'SRIMOTI': 'শ্রীমতী', 'SHRIMATI': 'শ্রীমতী',
  'SHEIKH': 'শেখ', 'SK': 'শেখ', 'SYED': 'সৈয়দ', 'KHANDAKER': 'খন্দকার', 'CHOWDHURY': 'চৌধুরী',
  'MAJUMDER': 'মজুমদার', 'TALUKDER': 'তালুকদার', 'SARKAR': 'সরকার', 'SARKER': 'সরকার',
  'MONDAL': 'মন্ডল', 'MANDAL': 'মন্ডল', 'BISWAS': 'বিশ্বাস', 'BHUIYAN': 'ভূঁইয়া',
  'HOSSAIN': 'হোসেন', 'HOSEN': 'হোসেন', 'HUSSAIN': 'হোসেন', 'ISLAM': 'ইসলাম',
  'AHMED': 'আহমেদ', 'AHMAD': 'আহমেদ', 'RAHMAN': 'রহমান', 'ROHMAN': 'রহমান',
  'KARIM': 'করিম', 'KORIM': 'করিম', 'RAHIM': 'রহিম', 'ROHIM': 'রহিম',
  'ALI': 'আলী', 'KHATUN': 'খাতুন', 'BEGUM': 'বেগম', 'AKTER': 'আক্তার', 'AKHTAR': 'আখতার', 'AKHTER': 'আক্তার',
  'SULTANA': 'সুলতানা', 'JAHAN': 'জাহান', 'YASMIN': 'ইয়াসমিন', 'YESMIN': 'ইয়াসমিন', 'PARVIN': 'পারভীন', 'PARVEEN': 'পারভীন',
  'NAHAR': 'নাহার', 'RAFIQUL': 'রফিকুল', 'RAFIQ': 'রফিক', 'SHAFIQUL': 'শফিকুল', 'SHAFIQ': 'শফিক', 'TARIQUL': 'তরিকুল', 'TARIQ': 'তারিক',
  'ABDUL': 'আব্দুল', 'ABDUR': 'আব্দুর', 'ABDUS': 'আব্দুস', 'ABUL': 'আবুল', 'ABDULLAH': 'আব্দুল্লাহ', 'ABU': 'আবু',
  'HASAN': 'হাসান', 'HASSAN': 'হাসান', 'HABIB': 'হাবিব', 'HABIBUR': 'হাবিবুর', 'KABIR': 'কবির',
  'NAZRUL': 'নজরুল', 'SAIFUL': 'সাইফুল', 'SIRAJUL': 'সিরাজুল', 'TOUHIDUL': 'তৌহিদুল',
  'KAMAL': 'কামাল', 'JAMAL': 'জামাল', 'ALAM': 'আলম', 'MIA': 'মিয়া', 'MIAH': 'মিয়া', 'MIYA': 'মিয়া',
  'MUNSHI': 'মুন্সী', 'MOSTAFA': 'মোস্তফা', 'MUSTAFA': 'মোস্তফা', 'SALAM': 'সালাম', 'MAJID': 'মজিদ',
  'HAKIM': 'হাকিম', 'HALIM': 'হালিম', 'RASHID': 'রশিদ', 'LATIF': 'লতিফ', 'KHALID': 'খালিদ', 'KHALED': 'খালেদ',
  'JABBAR': 'জব্বার', 'SATTAR': 'সাত্তার', 'GAFUR': 'গফুর', 'MANNAN': 'মান্নান', 'HANNAN': 'হান্নান',
  'MONIR': 'মনির', 'MONIRUL': 'মনিরুল', 'NUR': 'নূর', 'NOOR': 'নূর', 'NURUL': 'নূরুল', 'RUHUL': 'রুহুল',
  'AMIN': 'আমিন', 'AMINUL': 'আমিনুল', 'SHAHID': 'শহীদ', 'SHAHIDUL': 'শহীদুল', 'MAHMUD': 'মাহমুদ', 'MAHMUDUL': 'মাহমুদুল',
  'RASEL': 'রাসেল', 'RIPON': 'রিপন', 'SAJIB': 'সজীব', 'SUJAN': 'সুজন', 'SUJON': 'সুজন',
  'TANVIR': 'তানভীর', 'SAKIB': 'সাকিব', 'SHAKIB': 'শাকিব', 'SHAKIL': 'শাকিল',
  'ARIF': 'আরিফ', 'ARIFUL': 'আরিফুল', 'ASHRAF': 'আশরাফ', 'ASHRAFUL': 'আশরাফুল', 'FARUK': 'ফারুক', 'FARUQ': 'ফারুক', 'FAZLUL': 'ফজলুল',
  'MOSHIUR': 'মশিউর', 'MAHBUB': 'মাহবুব', 'MIZANUR': 'মিজানুর', 'MUJIBUR': 'মজিবুর', 'ANISUR': 'আনিসুর',
  'AZIZ': 'আজিজ', 'AZIZUL': 'আজিজুল', 'REZAUL': 'রেজাউল', 'SHAMSUL': 'শামসুল', 'ZAHIRUL': 'জহিরুল', 'ZAHID': 'জাহিদ', 'ZAHIDUL': 'জাহিদুল',
  'ANOWAR': 'আনোয়ার', 'ANWAR': 'আনোয়ার', 'DELOWAR': 'দেলোয়ার', 'MONOWAR': 'মনোয়ার', 'SAROWAR': 'সরোয়ার',
  'JAHANGIR': 'জাহাঙ্গীর', 'ALAMGIR': 'আলমগীর', 'SHAHIN': 'শাহীন', 'SHAHJAHAN': 'শাহজাহান', 'SOHAG': 'সোহাগ', 'SOHEL': 'সোহেল',
  'IBRAHIM': 'ইব্রাহিম', 'ISMAIL': 'ইসমাইল', 'YUSUF': 'ইউসুফ', 'YUNUS': 'ইউনুস', 'YAKUB': 'ইয়াকুব', 'SULAIMAN': 'সোলাইমান',
  'HAQUE': 'হক', 'HOQUE': 'হক', 'BELAL': 'বেলাল', 'JALAL': 'জালাল', 'HELAL': 'হেলাল', 'DULAL': 'দুলাল', 'HUMAYUN': 'হুমায়ুন',
  'FATEMA': 'ফাতেমা', 'FATIMA': 'ফাতেমা', 'AYESHA': 'আয়েশা', 'KHADIJA': 'খাদিজা', 'MARIYAM': 'মরিয়ম', 'MORIUM': 'মরিয়ম',
  'SUMAIYA': 'সুমাইয়া', 'TASNIM': 'তাসনিম', 'NUSRAT': 'নুসরাত', 'SHARMIN': 'শারমিন', 'ROKSANA': 'রোকসানা', 'FARZANA': 'ফারজানা',
  'TANIA': 'তানিয়া', 'SONIA': 'সোনিয়া', 'SALMA': 'সালমা', 'HALIMA': 'হালিমা', 'SAKHINA': 'সখিনা', 'SAKINA': 'সকিনা',
  'JAMILA': 'জামিলা', 'ROKEYA': 'রোকেয়া', 'ANOWARA': 'আনোয়ারা', 'MONOWARA': 'মনোয়ারা', 'JAHANARA': 'জাহানারা',
  'REHANA': 'রেহানা', 'SHAHANA': 'শাহানা', 'RUBINA': 'রুবিনা', 'SHIRIN': 'শিরিন', 'NAZMA': 'নাজমা', 'NASRIN': 'নাসরিন',
  'TAHMINA': 'তাহমিনা', 'TASLIMA': 'তাসলিমা', 'BILKIS': 'বিলকিস', 'RABEYA': 'রাবেয়া', 'SALEHA': 'সালেহা', 'LAYLA': 'লায়লা',
  'NURJAHAN': 'নূরজাহান', 'RANI': 'রাণী', 'DEVI': 'দেবী', 'DEBI': 'দেবী', 'BIBI': 'বিবি', 'NESSA': 'নেছা', 'BANU': 'বানু',
  'DAS': 'দাস', 'PAL': 'পাল', 'PAUL': 'পাল', 'ROY': 'রায়', 'RAY': 'রায়', 'SEN': 'সেন', 'GHOSH': 'ঘোষ',
  'DUTTA': 'দত্ত', 'HALDER': 'হালদার', 'MALLICK': 'মল্লিক', 'PRAMANIK': 'প্রামাণিক', 'SHARMA': 'শর্মা',
  'CHAKRABORTY': 'চক্রবর্তী', 'CHANDRA': 'চন্দ্র', 'BARMAN': 'বর্মন', 'FAKIR': 'ফকির', 'MRIDHA': 'মৃধা',
  'HOWLADER': 'হাওলাদার', 'SARDAR': 'সরদার', 'SIKDER': 'সিকদার', 'PATWARY': 'পাটোয়ারী',
  'MOLLA': 'মোল্লা', 'MOLLAH': 'মোল্লা', 'KAZI': 'কাজী', 'GAZI': 'গাজী', 'BEPARI': 'ব্যাপারী', 'TARAFDAR': 'তরফদার',
  'KHAN': 'খান', 'UDDIN': 'উদ্দিন', 'AHSAN': 'আহসান', 'SAID': 'সাঈদ'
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

  const indVowels = { 'অ': 'O', 'আ': 'A', 'ই': 'I', 'ঈ': 'I', 'উ': 'U', 'ঊ': 'U', 'ঋ': 'RI', 'এ': 'E', 'ঐ': 'OI', 'ও': 'O', 'ঔ': 'OU' };
  const kars = { 'া': 'A', 'ি': 'I', 'ী': 'I', 'ু': 'U', 'ূ': 'U', 'ৃ': 'RI', 'ে': 'E', 'ৈ': 'OI', 'ো': 'O', 'ৌ': 'OU' };
  const cons = {
    'ক': 'K', 'খ': 'KH', 'গ': 'G', 'ঘ': 'GH', 'ঙ': 'NG', 'চ': 'CH', 'ছ': 'CHH', 'জ': 'J', 'ঝ': 'JH', 'ঞ': 'N',
    'ট': 'T', 'ঠ': 'TH', 'ড': 'D', 'ঢ': 'DH', 'ণ': 'N', 'ত': 'T', 'থ': 'TH', 'দ': 'D', 'ধ': 'DH', 'ন': 'N',
    'প': 'P', 'ফ': 'F', 'ব': 'B', 'ভ': 'BH', 'ম': 'M', 'য': 'J', 'র': 'R', 'ল': 'L', 'শ': 'SH', 'ষ': 'SH', 'স': 'S', 'হ': 'H',
    'ড়': 'R', 'ঢ়': 'RH', 'য়': 'Y', 'ৎ': 'T'
  };
  const jukto5 = {
    'ক্ষ্ম': 'KSHM', 'স্ত্র': 'STR', 'ন্ত্র': 'NTR', 'ন্দ্র': 'NDR', 'ন্দ্ব': 'NDW',
    'ম্প্র': 'MPR', 'ম্ব্র': 'MBR', 'ষ্ট্র': 'SHTR', 'স্ক্র': 'SKR', 'স্প্র': 'SPR',
    'ঙ্ক্ষ': 'NGKSH', 'ঞ্জ্য': 'NJY', 'চ্ছ্ব': 'CHHW', 'ত্ত্ব': 'TTW', 'দ্ধ্ব': 'DDHW',
    'জ্জ্ব': 'JJW', 'ঙ্গ্য': 'NGGY'
  };
  const jukto3 = {
    'হ্ম': 'HM', 'ঞ্চ': 'NCH', 'ঞ্জ': 'NJ', 'ঞ্ছ': 'NCHH', 'ঙ্গ': 'NG', 'ঙ্ক': 'NK',
    'ঙ্খ': 'NKH', 'ঙ্ঘ': 'NGH', 'ষ্ণ': 'SHN', 'ষ্ট': 'SHT', 'ষ্ঠ': 'SHTH', 'শ্চ': 'SHCH',
    'শ্র': 'SHR', 'ক্ত': 'KT', 'ত্ত': 'TT', 'ত্র': 'TR', 'দ্দ': 'DD', 'দ্ধ': 'DDH',
    'দ্র': 'DR', 'ব্দ': 'BD', 'ণ্ড': 'ND', 'ন্ড': 'ND', 'ন্ত': 'NT', 'ন্দ': 'ND',
    'ন্ধ': 'NDH', 'ন্ন': 'NN', 'ন্স': 'NS', 'ম্প': 'MP', 'ম্ব': 'MB', 'ম্ভ': 'MBH',
    'ম্ম': 'MM', 'স্ত': 'ST', 'স্থ': 'STH', 'স্প': 'SP', 'স্ম': 'SM', 'স্ব': 'SW', 'শ্ব': 'SHW',
    'ল্ল': 'LL', 'ল্প': 'LP', 'চ্ছ': 'CHH', 'জ্জ': 'JJ', 'ট্ট': 'TT', 'ত্ম': 'TM',
    'দ্ভ': 'DBH', 'হ্ণ': 'HN', 'হ্ন': 'HN', 'হ্য': 'HY'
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

  if (fullFemaleWordRe.test(res) || fullMaleWordRe.test(res)) {
    return res.toUpperCase().replace(/\s+/g, ' ').trim();
  }

  // 1. If Bengali starts with মোছাঃ / মোছা: / মোছা. / মোছা -> English MUST start with MST.
  if (/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/.test(bn)) {
    if (mstPrefixRe.test(res)) {
      res = res.replace(mstPrefixRe, 'MST. ');
    } else {
      res = 'MST. ' + res;
    }
  }
  // 2. Else if Bengali starts with মোঃ / মো: / মো. / মো -> English MUST start with MD.
  else if (/^(?:মোঃ|মো:|মো\.|মো\s+)/.test(bn)) {
    if (mdPrefixRe.test(res)) {
      res = res.replace(mdPrefixRe, 'MD. ');
    } else {
      res = 'MD. ' + res;
    }
  }
  // 3. Else if Bengali starts with মোসাঃ / মোসা: / মোসা. / মোসা -> preserve MOSA.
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

  const converted = working.split(/\s+/).map(transliterateBnWordToEn).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return (prefix + converted).trim();
}

function transliterateEnWordToBn(word) {
  if (!word) return '';
  const raw = String(word).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!raw) return '';
  if (hasBengaliScript(raw)) return raw;
  const upper = raw.toUpperCase().replace(/[,;!?'"()\[\]]+/g, '');
  if (!upper) return '';
  if (EN_NAME_WORD_MAP[upper]) return EN_NAME_WORD_MAP[upper];
  const bare = upper.replace(/\.+$/g, '');
  if (EN_NAME_WORD_MAP[bare]) return EN_NAME_WORD_MAP[bare];
  if (/^\d+$/.test(bare)) return bare;
  const s = bare.replace(/[^A-Z]/g, '');
  if (!s) return raw;
  const consRules = [
    ['KSHM', 'ক্ষ্ম'], ['SHTH', 'ষ্ঠ'], ['SHCH', 'শ্চ'],
    ['CHH', 'ছ'], ['KSH', 'ক্ষ'], ['SHR', 'শ্র'], ['STR', 'স্ত্র'], ['NTR', 'ন্ত্র'], ['NDR', 'ন্দ্র'],
    ['SHT', 'ষ্ট'], ['SHN', 'ষ্ণ'], ['NCH', 'ঞ্চ'],
    ['BH', 'ভ'], ['PH', 'ফ'], ['TH', 'থ'], ['DH', 'ধ'], ['KH', 'খ'], ['GH', 'ঘ'],
    ['JH', 'ঝ'], ['CH', 'চ'], ['SH', 'শ'], ['ZH', 'জ'], ['NG', 'ং'], ['GY', 'জ্ঞ'], ['NJ', 'ঞ্জ'], ['HM', 'হ্ম'],
    ['KK', 'ক্ক'], ['GG', 'গ্গ'], ['JJ', 'জ্জ'], ['TT', 'ত্ত'], ['DD', 'দ্দ'], ['NN', 'ন্ন'], ['PP', 'প্প'], ['BB', 'ব্ব'], ['MM', 'ম্ম'], ['LL', 'ল্ল'], ['SS', 'স'], ['ZZ', 'জ্জ'], ['CK', 'ক'],
    ['K', 'ক'], ['G', 'গ'], ['C', 'স'], ['J', 'জ'], ['Z', 'জ'],
    ['T', 'ত'], ['D', 'দ'], ['N', 'ন'], ['P', 'প'], ['F', 'ফ'],
    ['B', 'ব'], ['V', 'ভ'], ['M', 'ম'], ['R', 'র'], ['L', 'ল'],
    ['S', 'স'], ['H', 'হ'], ['Q', 'ক'], ['W', 'ও'], ['Y', 'য়'], ['X', 'ক্স']
  ];
  const initVowels = [
    ['AA', 'আ'], ['EE', 'ঈ'], ['OO', 'উ'], ['AI', 'আই'], ['OI', 'ঐ'], ['AU', 'ঔ'], ['OU', 'ঔ'], ['EA', 'ই'],
    ['A', 'আ'], ['I', 'ই'], ['U', 'উ'], ['E', 'এ'], ['O', 'ও']
  ];
  const matras = [
    ['AA', 'া'], ['EE', 'ী'], ['OO', 'ু'], ['AI', 'াই'], ['OI', 'ৈ'], ['AU', 'ৌ'], ['OU', 'ৌ'], ['EA', 'ি'],
    ['A', 'া'], ['I', 'ি'], ['U', 'ু'], ['E', 'ে'], ['O', 'ো']
  ];
  let out = '', i = 0, afterConsonant = false;
  while (i < s.length) {
    let matched = false;
    if (afterConsonant) {
      for (const [pat, matra] of matras) {
        if (s.startsWith(pat, i)) { out += matra; i += pat.length; afterConsonant = false; matched = true; break; }
      }
      if (matched) continue;
    } else {
      for (const [pat, v] of initVowels) {
        if (s.startsWith(pat, i)) { out += v; i += pat.length; afterConsonant = false; matched = true; break; }
      }
      if (matched) continue;
    }
    for (const [pat, c] of consRules) {
      if (s.startsWith(pat, i)) {
        out += (c === 'ং' && !afterConsonant && i === 0) ? 'নগ' : c;
        i += pat.length;
        afterConsonant = c !== 'ং';
        matched = true;
        break;
      }
    }
    if (!matched) i++;
  }
  return out || raw;
}

function transliterateEnToBn(enText) {
  if (!enText) return '';
  const cleaned = String(enText).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (hasBengaliScript(cleaned)) return cleaned;
  return cleaned.split(/\s+/).map(transliterateEnWordToBn).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function stripPersonPrefixes(str) {
  return String(str || '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/^(?:মৃত|মরহুম|আলহাজ্ব|মোঃ|মো:|মো\.|মোহাম্মদ|মোহাম্মাদ|মোছাঃ|মোছা:|মোছা\.|মোসাম্মৎ|মোসাম্মত|শ্রী|শ্রীমতী|late|md\.?|mohammad|mohammed|mst\.?|mosammat|sri|srimoti)\s+/gi, '')
    .replace(/[^A-Za-z\u0980-\u09FF0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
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
  s = s.replace(/^(?:নিবন্ধিত\s*ব্যক্তির\s*নাম(?:\s*\((?:বাংলা|ইংরেজি)\))?|সন্তানের?\s*নাম(?:\s*\((?:বাংলা|ইংরেজি)\))?|আবেদনকারীর\s*নাম(?:\s*\((?:বাংলা|ইংরেজি)\))?|নাম\s*\((?:বাংলা|ইংরেজি)\)|নাম|registered\s*person(?:'s)?\s*name(?:\s*\(in\s*(?:english|bangla)\))?|child(?:'s)?\s*name(?:\s*\(in\s*(?:english|bangla)\))?|applicant(?:'s)?\s*name|name(?:\s*\(in\s*(?:english|bangla)\))?|পিতার?\s*নাম(?:\s*\((?:বাংলা|ইংরেজি)\))?|পিতা|father(?:'s)?\s*name(?:\s*\((?:english|bangla)\))?|মাতার?\s*নাম(?:\s*\((?:বাংলা|ইংরেজি)\))?|মাতা|mother(?:'s)?\s*name(?:\s*\((?:english|bangla)\))?|স্বামী\s*\/\s*স্ত্রী(?:র\s*নাম)?|স্বামী(?:র\s*নাম)?|স্ত্রী(?:র\s*নাম)?|spouse(?:'s)?\s*name|husband(?:'s)?\s*name|wife(?:'s)?\s*name|জন্ম\s*তারিখ|date\s*of\s*birth|dob|id\s*no\.?|nid\s*no\.?|জাত[ীি]য়\s*পরিচ(?:য়|য়)(?:পত্র)?\s*ন(?:ং|ম্বর)|জন্ম\s*নিবন্ধন\s*ন(?:ং|ম্বর)|birth\s*registration\s*no\.?)\s*[:ঃ\-–]+\s*/i, '').trim();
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
  if (!cleanOcrFieldText(out.doc_number)) out.doc_number = pickAlias(['doc_no', 'docNumber', 'document_number', 'document_no', 'id']) || out.birth_reg_no || out.nid_number || '';
  if (!cleanOcrFieldText(out.father_nid)) out.father_nid = pickAlias(['fatherNid', 'father_nid_no', 'father_national_id', 'father_brc', 'pitar_nid']);
  if (!cleanOcrFieldText(out.mother_nid)) out.mother_nid = pickAlias(['motherNid', 'mother_nid_no', 'mother_national_id', 'mother_brc', 'matar_nid']);
  if (!cleanOcrFieldText(out.registration_date)) out.registration_date = pickAlias(['reg_date', 'date_of_registration', 'issue_date', 'date_of_issuance']);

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
    'doc_type', 'detected_language', 'doc_number', 'nid_number', 'birth_reg_no',
    'father_nid', 'mother_nid', 'registration_date',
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

// Helper to standardize Date of Birth (supports English & Bengali months/digits/ordinals) to DD/MM/YYYY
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

  // ISO: YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/(?:^|\s)(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:\b|$)/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (isValidCalendarDate(d, m, y)) {
      return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
    }
    return '';
  }

  // English month names: 15 Aug 1985 / 15-August-1985 / Aug 15, 1985
  const enMonths = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
  };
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

  // Bengali month names: ১৪ মে ১৯৮৫ / ০৫ জানুয়ারি ২০১০ / ০২-মার্চ-১৯৯০
  const bnMonthPrefixes = [
    ['জানু', '01'], ['ফেব', '02'], ['মার', '03'], ['এপ্রি', '04'],
    ['মে', '05'], ['জুন', '06'], ['জুল', '07'], ['আগ', '08'],
    ['সেপ', '09'], ['অক', '10'], ['নভ', '11'], ['ডিস', '12']
  ];
  const bnMatch = str.match(/(?:^|\s)(\d{1,2})[\s\-,/.]+([\u0980-\u09FF]+)[\s\-,/.]+(\d{4})(?:\b|$)/);
  if (bnMatch) {
    const d = parseInt(bnMatch[1], 10);
    const tok = bnMatch[2];
    const hit = bnMonthPrefixes.find(([prefix]) => tok.startsWith(prefix));
    const y = parseInt(bnMatch[3], 10);
    if (hit && isValidCalendarDate(d, parseInt(hit[1], 10), y)) {
      return `${String(d).padStart(2, '0')}/${hit[1]}/${y}`;
    }
    if (hit) return '';
  }

  // Standard DD/MM/YYYY with swapped MM/DD/YYYY auto-correction
  str = str.replace(/[-\.]/g, '/');
  const dmyMatch = str.match(/(?:^|[^\d])(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[^\d]|$)/);
  if (dmyMatch) {
    let d = parseInt(dmyMatch[1], 10);
    let m = parseInt(dmyMatch[2], 10);
    const y = parseInt(dmyMatch[3], 10);
    if (d <= 12 && m > 12 && m <= 31) {
      const tmp = d; d = m; m = tmp;
    }
    if (!isValidCalendarDate(d, m, y)) return '';
    return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  }

  return '';
}

const OCR_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    doc_type: { type: 'string', enum: ['nid', 'birth_certificate', 'unknown'] },
    detected_language: { type: 'string', enum: ['bilingual', 'bn_only', 'en_only', 'unknown'] },
    doc_number: { type: 'string' },
    nid_number: { type: 'string' },
    birth_reg_no: { type: 'string' },
    father_nid: { type: 'string' },
    mother_nid: { type: 'string' },
    registration_date: { type: 'string' },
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

function extractTextFromGeminiResponse(res) {
  if (Array.isArray(res?.steps)) {
    for (let i = res.steps.length - 1; i >= 0; i--) {
      const step = res.steps[i];
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        const txt = step.content.map(c => (c && c.text) ? c.text : '').join('').trim();
        if (txt) return txt;
      }
    }
  }
  if (typeof res?.output_text === 'string' && res.output_text.trim()) {
    return res.output_text.trim();
  }
  const parts = res?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const txt = parts.map(p => p?.text || '').join('').trim();
    if (txt) return txt;
  }
  return '';
}

function parseOcrJsonText(textOutput) {
  if (Array.isArray(textOutput)) {
    textOutput = textOutput.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('\n');
  } else if (textOutput && typeof textOutput === 'object') {
    return normalizeOcrKeyAliases(textOutput);
  }
  const raw = String(textOutput || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^<think>[\s\S]*?(?=\{)/i, '')
    .trim();
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  let cleaned = fenceMatch ? fenceMatch[1].trim() : raw;
  const objStart = cleaned.indexOf('{');
  const objEnd = cleaned.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    cleaned = cleaned.slice(objStart, objEnd + 1);
  } else if (objStart !== -1) {
    cleaned = cleaned.slice(objStart);
  }
  const tryParse = (s) => {
    try { return JSON.parse(s); } catch (_) { return null; }
  };
  let parsed = tryParse(cleaned);
  if (!parsed) {
    let repaired = cleaned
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
      const m = cleaned.match(new RegExp(`["']?${k}["']?\\s*:\\s*(?:"([^"]*)"|'([^']*)'|([0-9]+))`, 'i'));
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

  // Strictly respect preferredLengths order (e.g. [10, 17, 13] for NID vs [17] for BRC)
  for (const len of preferredLengths) {
    const matches = active.filter((c) => c.length === len);
    if (matches.length) {
      if (len === 17 && birthYear) {
        const yrHit = matches.find((c) => c.startsWith(birthYear));
        if (yrHit) return yrHit;
      }
      return matches[0];
    }

    // Embedded substring extraction fallback ONLY when exact match wasn't found for this length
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

function isDocDigitsValidForType(docType, parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  const birthYear = getDobYear(parsed.dob || '');
  const excludeSet = new Set([extractDigitCandidate(parsed.father_nid), extractDigitCandidate(parsed.mother_nid)].filter(Boolean));
  if (docType === 'birth_certificate') {
    return pickBestDocDigits([parsed.birth_reg_no, parsed.doc_number, parsed.nid_number], [17], { excludeSet, birthYear }).length === 17;
  }
  const d = pickBestDocDigits([parsed.nid_number, parsed.doc_number, parsed.birth_reg_no], [10, 17, 13], { excludeSet, birthYear });
  return d.length === 10 || d.length === 13 || d.length === 17;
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

function validateAndNormalizeOcrData(data, options = {}) {
  const { docType = 'auto', maritalStatus = '', religion = '', mobileNumber = '', familyId = '' } = options;
  const warnings = [];

  for (const k of ['name_bn', 'name_en', 'father_name_bn', 'father_name_en', 'mother_name_bn', 'mother_name_en', 'spouse_name_bn', 'spouse_name_en', 'dob', 'gender', 'relation_suggestion', 'marital_status_suggestion', 'father_nid', 'mother_nid', 'registration_date', 'detected_language']) {
    if (data[k] !== undefined && data[k] !== null) {
      data[k] = cleanOcrFieldText(data[k]);
    } else {
      data[k] = '';
    }
  }

  for (const [bnKey, enKey] of [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ]) {
    let bnV = String(data[bnKey] || '').trim();
    let enV = normalizeDigits(String(data[enKey] || '').trim());
    if (enV !== String(data[enKey] || '').trim()) data[enKey] = enV;
    if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV) && enV && hasBengaliScript(enV)) {
      data[bnKey] = enV;
      data[enKey] = bnV.toUpperCase();
    } else {
      if (!bnV && hasBengaliScript(enV)) {
        data[bnKey] = enV;
        data[enKey] = '';
        bnV = enV;
        enV = '';
      }
      if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV)) {
        if (!enV || hasBengaliScript(enV)) data[enKey] = bnV.toUpperCase();
        data[bnKey] = '';
      }
      if (enV && hasBengaliScript(enV)) {
        if (!data[bnKey]) data[bnKey] = enV;
        data[enKey] = '';
      }
    }
  }

  if (data.dob) data.dob = standardizeDate(data.dob);

  const mrzInfo = typeof parseBangladeshiTd1Mrz === 'function' ? parseBangladeshiTd1Mrz(data.mrz_text || '', data) : null;
  if (mrzInfo && mrzInfo.verified) {
    data.mrz_verified = true;
    if (mrzInfo.dobCheckValid && mrzInfo.mrzDob) {
      if (!data.dob) {
        data.dob = mrzInfo.mrzDob;
      } else if (data.dob !== mrzInfo.mrzDob) {
        const isDayMonthSwap = data.dob.slice(0, 2) === mrzInfo.mrzDob.slice(3, 5) && data.dob.slice(3, 5) === mrzInfo.mrzDob.slice(0, 2) && data.dob.slice(6) === mrzInfo.mrzDob.slice(6);
        data.dob = mrzInfo.mrzDob;
        if (!isDayMonthSwap) {
          warnings.push(`স্মার্ট NID MRZ ও ফ্রন্টের জন্ম তারিখ অসামঞ্জস্য ছিল (${mrzInfo.mrzDob} ব্যবহার হয়েছে) — যাচাই করুন।`);
          data.needs_review = true;
        }
      }
    }
    if (mrzInfo.nidCheckValid && mrzInfo.mrzNid) {
      const curNidDigits = extractDigitCandidate(data.nid_number || data.doc_number);
      if (!curNidDigits) {
        data.nid_number = mrzInfo.mrzNid;
        data.doc_number = mrzInfo.mrzNid;
      } else if (curNidDigits !== mrzInfo.mrzNid) {
        warnings.push(`স্মার্ট NID MRZ ও নম্বরে পার্থক্য পাওয়া গেছে (MRZ: ${mrzInfo.mrzNid}) — NID নম্বর যাচাই করুন।`);
        data.nid_number = mrzInfo.mrzNid;
        data.doc_number = mrzInfo.mrzNid;
        data.needs_review = true;
      }
    }
    if (mrzInfo.mrzGender && !data.gender) data.gender = mrzInfo.mrzGender;
    if (mrzInfo.mrzNameEn && !data.name_en) data.name_en = mrzInfo.mrzNameEn;
  }

  const birthYear = getDobYear(data.dob);
  const dobDigits = extractDigitCandidate(data.dob);
  const regDigits = extractDigitCandidate(data.registration_date);
  if (data.father_nid) data.father_nid = extractDigitCandidate(data.father_nid);
  if (data.mother_nid) data.mother_nid = extractDigitCandidate(data.mother_nid);
  const fatherNid = data.father_nid || '';
  const motherNid = data.mother_nid || '';
  const parentExclude = new Set([fatherNid, motherNid, dobDigits, regDigits].filter(Boolean));

  const rawDocType = String(data.doc_type || '').toLowerCase().trim();
  const rawAiNid = extractDigitCandidate(data.nid_number);
  const rawAiBrc = extractDigitCandidate(data.birth_reg_no);
  if (rawDocType === 'unknown' && !rawAiNid && !rawAiBrc && !String(data.name_bn || '').trim() && !String(data.name_en || '').trim()) {
    data.doc_type = 'unknown';
    data.doc_number = '';
    data.nid_number = '';
    data.birth_reg_no = '';
    warnings.push('ছবিটি বৈধ বাংলাদেশী NID বা জন্ম নিবন্ধন সনদ নয় অথবা পড়া যাচ্ছে না — স্পষ্ট ছবি তুলুন।');
    data.ocr_warnings = warnings;
    data.confidence = 'low';
    data.needs_review = true;
    data.ocr_completeness = { valid: false, scorePct: 0, filledCore: 0, totalCore: 7, missingFields: ['doc_type', 'name_bn', 'name_en', 'doc_number', 'dob', 'gender', 'mother_name', 'father_or_spouse'], repaired: false };
    return data;
  }
  const cleanNidNotParent = rawAiNid && !parentExclude.has(rawAiNid) ? rawAiNid : '';
  const hasStrongBrcMetadata = Boolean(fatherNid || motherNid || data.registration_date);
  const hasBrcEvidence =
    data.doc_type === 'birth_certificate' ||
    hasStrongBrcMetadata ||
    (!cleanNidNotParent && rawAiBrc.length === 17);

  if (docType === 'birth_certificate') {
    data.doc_type = 'birth_certificate';
  } else if (docType === 'nid') {
    if (data.doc_type === 'birth_certificate' && rawAiBrc.length === 17 && (!cleanNidNotParent || hasStrongBrcMetadata)) {
      data.doc_type = 'birth_certificate';
      warnings.push('ডকুমেন্ট ধরন NID থাকলেও ছবিটি জন্ম নিবন্ধন (১৭ ডিজিট BRC) হিসেবে শনাক্ত হয়েছে।');
    } else {
      data.doc_type = 'nid';
    }
  } else {
    const hasSpouseOnDoc = Boolean(String(data.spouse_name_bn || data.spouse_name_en || '').trim());
    if (
      (data.doc_type === 'birth_certificate' && (!cleanNidNotParent || hasStrongBrcMetadata || (rawAiBrc.length === 17 && !hasSpouseOnDoc && cleanNidNotParent.length !== 10 && cleanNidNotParent.length !== 13))) ||
      (hasBrcEvidence && (!cleanNidNotParent || (rawAiBrc.length === 17 && hasStrongBrcMetadata)))
    ) {
      data.doc_type = 'birth_certificate';
    } else {
      data.doc_type = data.doc_type === 'birth_certificate' ? 'nid' : (data.doc_type || 'nid');
    }
  }

  if (data.gender) {
    data.gender = normalizeGenderValue(data.gender);
  }
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(data.gender || '').trim())) {
    const infG = inferBangladeshiGender(data);
    if (infG) {
      data.gender = infG;
      data.gender_inferred = true;
    }
  }
  const relMap = { 'ছেলে': 'পুত্র', 'মেয়ে': 'কন্যা', 'মেয়ে': 'কন্যা', 'বাবা': 'পিতা', 'মা': 'মাতা' };
  if (data.relation_suggestion) {
    const r = String(data.relation_suggestion).trim();
    data.relation_suggestion = relMap[r] || r;
  }

  const spouseBnNorm = stripPersonPrefixes(data.spouse_name_bn || '');
  const fatherBnNorm = stripPersonPrefixes(data.father_name_bn || '');
  const spouseEnNorm = stripPersonPrefixes(data.spouse_name_en || '');
  const fatherEnNorm = stripPersonPrefixes(data.father_name_en || '');
  if ((spouseBnNorm && fatherBnNorm && spouseBnNorm === fatherBnNorm)
      || (spouseEnNorm && fatherEnNorm && spouseEnNorm === fatherEnNorm)) {
    data.father_name_bn = '';
    data.father_name_en = '';
  }
  if (String(data.spouse_name_bn || data.spouse_name_en || '').trim() && !data.father_name_bn && !data.father_name_en) {
    warnings.push("পুরাতন NID-তে 'স্বামী' নাম পাওয়া গেছে (পিতার নাম ছাপা নেই) — প্রয়োজনে পিতার নাম যাচাই/লিখুন।");
    if (!data.relation_suggestion) data.relation_suggestion = 'স্ত্রী';
  }

  if (data.doc_type === 'birth_certificate') {
    const brcExclude = new Set([...parentExclude]);
    if (cleanNidNotParent && (cleanNidNotParent.length === 10 || cleanNidNotParent.length === 13) && !data.birth_reg_no) {
      brcExclude.add(cleanNidNotParent);
    }
    const rawDigits = pickBestDocDigits([data.birth_reg_no, data.doc_number, data.nid_number], [17], { excludeSet: brcExclude, birthYear });
    data.doc_number = rawDigits;
    data.birth_reg_no = rawDigits;
    data.nid_number = '';
    if (rawDigits.length !== 17) {
      warnings.push(`জন্ম নিবন্ধন নম্বরটি ${rawDigits.length || 0} সংখ্যার (অবশ্যই ১৭ সংখ্যার হতে হবে) — নম্বরটি যাচাই করুন।`);
    } else if (birthYear && !rawDigits.startsWith(birthYear)) {
      const brcY = Number(rawDigits.slice(0, 4));
      const dobY = Number(birthYear);
      if (brcY > dobY && (dobY < 2012 || brcY <= 2012)) {
        warnings.push(`পুরনো BRC-র প্রথম ৪ অঙ্ক (${rawDigits.slice(0, 4)}) নিবন্ধনের সাল হতে পারে (জন্মসাল ${birthYear}) — সনদ মিলিয়ে নিন।`);
      } else {
        warnings.push(`জন্ম নিবন্ধনের প্রথম ৪ সংখ্যা জন্মসালের (${birthYear}) সাথে মিলছে না — বাবা/মায়ের নম্বর বা জন্মতারিখ যাচাই করুন।`);
      }
    }
    const dobP = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(data.dob || ''));
    const stdReg = data.registration_date ? (standardizeDate(data.registration_date) || data.registration_date) : '';
    const regP = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(stdReg || ''));
    if (dobP && regP) {
      const dobT = new Date(Number(dobP[3]), Number(dobP[2]) - 1, Number(dobP[1])).getTime();
      const regT = new Date(Number(regP[3]), Number(regP[2]) - 1, Number(regP[1])).getTime();
      if (regT < dobT) warnings.push('জন্ম তারিখ ও নিবন্ধনের তারিখ অসামঞ্জস্যপূর্ণ (নিবন্ধনের তারিখ জন্ম তারিখের আগে) — তারিখ যাচাই করুন।');
    }
  } else {
    let rawDigits = pickBestDocDigits([data.nid_number, data.doc_number, data.birth_reg_no], [10, 17, 13], { excludeSet: parentExclude, birthYear });
    if (rawDigits.length === 13) {
      if (birthYear) {
        rawDigits = birthYear + rawDigits;
        data.nid_converted_to_17 = true;
      } else {
        warnings.push('১৩ সংখ্যার NID-র জন্মসাল না পাওয়ায় ১৭ সংখ্যায় রূপান্তর করা যায়নি — জন্মতারিখ যাচাই করুন।');
      }
    }
    data.doc_type = 'nid';
    data.doc_number = rawDigits;
    data.nid_number = rawDigits;
    data.birth_reg_no = '';
    if (rawDigits.length !== 10 && rawDigits.length !== 17) {
      warnings.push(`NID নম্বরটি ${rawDigits.length || 0} সংখ্যার (১০ বা ১৭ সংখ্যার হতে হবে) — নম্বরটি যাচাই করুন।`);
    }
  }

  const selfNormSrv = stripPersonPrefixes(data.name_bn || '');
  const fNormSrv = stripPersonPrefixes(data.father_name_bn || '');
  const mNormSrv = stripPersonPrefixes(data.mother_name_bn || '');
  if (selfNormSrv && selfNormSrv.length >= 4 && (selfNormSrv === fNormSrv || selfNormSrv === mNormSrv)) {
    warnings.push('নাম এবং পিতা/মাতার নাম হুবহু এক — স্ক্যান লাইন শিফট হয়েছে কি না যাচাই করুন।');
  }

  const enAutoFilled = [];
  const bnAutoFilled = [];
  const bnDigitMap = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  if (!data.field_sources || typeof data.field_sources !== 'object') {
    data.field_sources = {};
  }
  for (const [baseKey, bnKey, enKey] of [
    ['name', 'name_bn', 'name_en'],
    ['father_name', 'father_name_bn', 'father_name_en'],
    ['mother_name', 'mother_name_bn', 'mother_name_en'],
    ['spouse_name', 'spouse_name_bn', 'spouse_name_en']
  ]) {
    const bnVal = String(data[bnKey] || '').trim();
    const enVal = String(data[enKey] || '').trim();
    const existingSrc = data.field_sources[baseKey] || {};
    const srcEntry = {
      bn_source: existingSrc.bn_source || (bnVal && hasBengaliScript(bnVal) ? 'ocr' : null),
      en_source: existingSrc.en_source || (enVal && !hasBengaliScript(enVal) ? 'ocr' : null)
    };
    if (bnVal && (!enVal || hasBengaliScript(enVal))) {
      const tr = transliterateBnToEn(bnVal);
      if (tr && !hasBengaliScript(tr)) {
        data[enKey] = tr;
        enAutoFilled.push(enKey);
        srcEntry.en_source = 'generated';
      }
    } else if (enVal && (!bnVal || !hasBengaliScript(bnVal))) {
      const trBn = transliterateEnToBn(enVal);
      if (trBn && hasBengaliScript(trBn)) {
        data[bnKey] = trBn;
        bnAutoFilled.push(bnKey);
        srcEntry.bn_source = 'generated';
      }
    }
    if (data[bnKey] && hasBengaliScript(data[bnKey])) {
      data[bnKey] = String(data[bnKey]).replace(/[0-9]/g, d => bnDigitMap[Number(d)]);
    }
    if (data[enKey] && !hasBengaliScript(data[enKey])) {
      data[enKey] = normalizeDigits(data[enKey]);
    }
    data.field_sources[baseKey] = srcEntry;
  }
  if (enAutoFilled.length > 0) {
    data.auto_transliterated_en = true;
    warnings.push('বাংলা-অনলি সনদ থেকে ইংরেজি নাম স্বয়ংক্রিয়ভাবে রূপান্তর করা হয়েছে — বানান যাচাই করুন।');
  }
  if (bnAutoFilled.length > 0) {
    data.auto_transliterated_bn = true;
    warnings.push('ইংরেজি-অনলি সনদ থেকে বাংলা নাম স্বয়ংক্রিয়ভাবে রূপান্তর করা হয়েছে — বানান যাচাই করুন।');
  }

  if (!data.marital_status_suggestion) {
    if (data.spouse_name_bn || data.spouse_name_en) {
      data.marital_status_suggestion = 'বিবাহিত';
    }
  }

  if (!String(data.name_bn || '').trim()) warnings.push('বাংলা নাম পড়া যায়নি।');
  if (!String(data.name_en || '').trim()) warnings.push('ইংরেজি নাম পড়া যায়নি।');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(data.dob || ''))) {
    warnings.push('জন্ম তারিখ (DD/MM/YYYY) স্পষ্ট নয় — হাতে মিলিয়ে নিন।');
  }
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(data.gender || '').trim())) {
    warnings.push('লিঙ্গ স্পষ্ট নয় — নির্বাচন যাচাই করুন।');
  }
  if (!String(data.mother_name_bn || '').trim() && !String(data.mother_name_en || '').trim()) {
    warnings.push('মাতার নাম পড়া যায়নি — প্রয়োজনে হাতে লিখুন।');
  }
  const rawConf = data.confidence;
  const numConf = typeof rawConf === 'number' ? rawConf : (/^\d+(?:\.\d+)?$/.test(String(rawConf || '').trim()) ? Number(rawConf) : NaN);
  if ((Number.isFinite(numConf) && numConf > 0 && numConf < 0.6) || /^(?:low|very_low|poor)$/i.test(String(rawConf || '').trim())) {
    data.confidence = 'low';
  } else if (Number.isFinite(numConf) && numConf >= 0.6) {
    data.confidence = numConf >= 0.85 ? 'high' : 'medium';
  } else if (typeof rawConf === 'string' && rawConf.trim()) {
    data.confidence = rawConf.trim().toLowerCase();
  }
  if (data.confidence === 'low') {
    warnings.push('ছবিটি কিছুটা ঝাপসা/অস্পষ্ট মনে হচ্ছে — সাবমিটের আগে সব তথ্য মিলিয়ে নিন।');
  }

  for (const [bnKey, enKey] of [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ]) {
    if (data[enKey]) {
      data[enKey] = normalizeEnglishHonorificPrefix(data[enKey], data[bnKey]);
    }
  }

  const missingFields = [];
  if (!String(data.name_bn || '').trim() || !hasBengaliScript(data.name_bn)) missingFields.push('name_bn');
  if (!String(data.name_en || '').trim() || hasBengaliScript(data.name_en)) missingFields.push('name_en');
  const validDoc = data.doc_type === 'birth_certificate'
    ? String(data.birth_reg_no || '').length === 17
    : [10, 17].includes(String(data.nid_number || '').length);
  if (!validDoc) missingFields.push('doc_number');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(data.dob || ''))) missingFields.push('dob');
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(data.gender || '').trim())) missingFields.push('gender');
  if (!String(data.mother_name_bn || '').trim() && !String(data.mother_name_en || '').trim()) missingFields.push('mother_name');
  if (!String(data.father_name_bn || '').trim() && !String(data.father_name_en || '').trim() && !String(data.spouse_name_bn || '').trim() && !String(data.spouse_name_en || '').trim()) {
    missingFields.push('father_or_spouse');
  }
  const totalCore = 7;
  const filledCore = Math.max(0, totalCore - missingFields.length);
  data.ocr_completeness = {
    valid: missingFields.length === 0,
    scorePct: Math.round((filledCore / totalCore) * 100),
    filledCore,
    totalCore,
    missingFields,
    repaired: Boolean(data.auto_transliterated_en || data.auto_transliterated_bn || data.deepseek_en_completed || data.gemini_bilingual_completed || data._json_repaired || data.gender_inferred)
  };

  const normMob = mobileNumber ? normalizeDigits(mobileNumber).replace(/[^0-9]/g, '').trim() : '';
  if (normMob && !/^01[3-9]\d{8}$/.test(normMob)) {
    warnings.push('মোবাইল নম্বরটি সঠিক ১১ সংখ্যার (01XXXXXXXXX) নয়।');
  }

  data.marital_status = maritalStatus || data.marital_status_suggestion || '';
  data.religion = religion || '';
  data.mobile_number = normMob;
  data.family_id = normalizeDigits(familyId || data.family_id || '');
  data.ocr_warnings = warnings;
  data.needs_review = Boolean(
    data.needs_review === true ||
    data.confidence === 'low' ||
    missingFields.length > 0 ||
    warnings.some(w => /যাচাই|পড়া যায়নি|স্পষ্ট নয়|ঝাপসা|মিলছে না/.test(w))
  );
  return data;
}

// Local JSON persistence store (replaces removed Firebase Firestore sync)
const SERVER_STORE_DIR = path.join(__dirname, 'data');
const SERVER_STORE_PATH = path.join(SERVER_STORE_DIR, 'fc_store.json');
let serverStoreCache = null;

function createEmptyServerStore() {
  return {
    cards: {},
    houses: {},
    apps: {},
    appMedia: {},
    rooms: {},
    collectorAccess: {},
    timers: [],
    errorLogs: []
  };
}

function loadServerStore() {
  if (serverStoreCache) return serverStoreCache;
  const base = createEmptyServerStore();
  try {
    if (fs.existsSync(SERVER_STORE_PATH)) {
      const raw = fs.readFileSync(SERVER_STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      if (parsed && typeof parsed === 'object') {
        if (parsed.cards && typeof parsed.cards === 'object') base.cards = parsed.cards;
        if (parsed.houses && typeof parsed.houses === 'object') base.houses = parsed.houses;
        if (parsed.apps && typeof parsed.apps === 'object') base.apps = parsed.apps;
        if (parsed.appMedia && typeof parsed.appMedia === 'object') base.appMedia = parsed.appMedia;
        if (parsed.rooms && typeof parsed.rooms === 'object') base.rooms = parsed.rooms;
        if (parsed.collectorAccess && typeof parsed.collectorAccess === 'object') base.collectorAccess = parsed.collectorAccess;
        if (Array.isArray(parsed.timers)) base.timers = parsed.timers;
        if (Array.isArray(parsed.errorLogs)) base.errorLogs = parsed.errorLogs;
      }
    }
  } catch (err) {
    console.warn('[LocalStore] Could not read fc_store.json:', err?.message || err);
  }
  serverStoreCache = base;
  return serverStoreCache;
}

function saveServerStore() {
  const store = loadServerStore();
  try {
    if (!fs.existsSync(SERVER_STORE_DIR)) {
      fs.mkdirSync(SERVER_STORE_DIR, { recursive: true });
    }
    const tmpPath = `${SERVER_STORE_PATH}.tmp_${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(store), 'utf8');
    fs.renameSync(tmpPath, SERVER_STORE_PATH);
    return true;
  } catch (err) {
    console.error('[LocalStore] Atomic write failed:', err?.message || err);
    return false;
  }
}

function flattenFieldMapToPlain(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (v.stringValue !== undefined) { out[k] = String(v.stringValue); continue; }
      if (v.integerValue !== undefined) { out[k] = Number(v.integerValue); continue; }
      if (v.doubleValue !== undefined) { out[k] = Number(v.doubleValue); continue; }
      if (v.booleanValue !== undefined) { out[k] = Boolean(v.booleanValue); continue; }
      if (v.timestampValue !== undefined) { out[k] = String(v.timestampValue); continue; }
    }
    out[k] = v;
  }
  return out;
}

async function syncCardToStore(data = {}, extra = {}) {
  try {
    const rawId = normalizeDigits(extra.familyId || data.family_id || data.nid_number || data.birth_reg_no || data.doc_number || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!rawId || (!data.name_bn && !data.name_en)) {
      return;
    }

    const nowIso = new Date().toISOString();
    const record = {
      docId: rawId,
      doc_type: data.doc_type || 'nid',
      updated_at: nowIso,
      synced_at: nowIso
    };
    const optionalStrings = [
      ['name_bn', data.name_bn],
      ['name_en', data.name_en],
      ['dob', data.dob],
      ['gender', data.gender],
      ['father_name_bn', data.father_name_bn],
      ['father_name_en', data.father_name_en],
      ['mother_name_bn', data.mother_name_bn],
      ['mother_name_en', data.mother_name_en],
      ['spouse_name_bn', data.spouse_name_bn],
      ['spouse_name_en', data.spouse_name_en],
      ['marital_status', data.marital_status],
      ['religion', data.religion],
      ['mobile_number', data.mobile_number],
      ['father_nid', data.father_nid],
      ['mother_nid', data.mother_nid],
      ['ocr_model_used', data.ocr_model_used],
      ['nid_number', data.nid_number],
      ['birth_reg_no', data.birth_reg_no]
    ];
    for (const [k, v] of optionalStrings) {
      const clean = String(v || '').trim();
      if (clean) record[k] = clean;
    }
    const famId = normalizeDigits(extra.familyId || data.family_id || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (famId) record.family_id = famId;

    const store = loadServerStore();
    store.cards[rawId] = { ...(store.cards[rawId] || {}), ...record, docId: rawId };
    saveServerStore();
  } catch (err) {
    console.warn('[LocalStore] Card sync warning:', err.message);
  }
}

function applyBilingualCompletionResult(partialData, completed, addCost = null, completionTag = '') {
  const out = { ...partialData };
  const fieldSources = (out.field_sources && typeof out.field_sources === 'object') ? { ...out.field_sources } : {};
  // Strictly transliterate ONLY when the opposite-language source field already exists from Vision OCR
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
  if (completionTag === 'gemini') out.gemini_bilingual_completed = true;
  else if (completionTag) out.deepseek_en_completed = completionTag;
  return out;
}

function buildBilingualCompletionPrompt(partialData) {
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

async function completeBanglaOnlyOcrWithDeepSeek(deepseekKey, partialData, preferredModel = 'deepseek-flash') {
  if (!deepseekKey || !partialData || partialData._dsCompletionSucceeded || !needsIntelligentCompletion(partialData)) return partialData;
  const extractDsMsg = (resObj) => {
    const msg = resObj?.choices?.[0]?.message || {};
    let c = typeof msg.content === 'string' ? msg.content : (Array.isArray(msg.content) ? msg.content.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('\n') : '');
    c = String(c || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (c) return c;
    const r = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
    if (r) {
      const endIdx = r.lastIndexOf('}');
      for (let sFrom = endIdx, d = 0; endIdx !== -1 && d < 12 && sFrom >= 0; d++) {
        const st = r.lastIndexOf('{', sFrom);
        if (st === -1) break;
        try {
          const cand = JSON.parse(r.slice(st, endIdx + 1));
          if (cand && typeof cand === 'object' && !Array.isArray(cand) && (cand.name_en || cand.name_bn || cand.father_name_en || cand.mother_name_en || cand.doc_type)) return JSON.stringify(cand);
        } catch (_) {}
        sFrom = st - 1;
      }
    }
    return '';
  };
  const models = preferredModel === 'deepseek-chat'
    ? ['deepseek-chat', 'deepseek-flash']
    : ['deepseek-flash', 'deepseek-chat'];
  const compPrompt = buildBilingualCompletionPrompt(partialData);
  if (!compPrompt) return partialData;
  const dsBase = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const attemptModes = [
    { disableThinking: true, useJsonMode: true, maxTokens: 2048 },
    { disableThinking: false, useJsonMode: false, maxTokens: 4096 }
  ];

  for (const model of models) {
    for (const cfg of attemptModes) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14000);
      try {
        const payload = {
          model,
          messages: [
            { role: 'system', content: 'You are a high-precision bilingual (Bangla & English) phonetic transliteration assistant for Bangladeshi identity documents. Fill ONLY the requested missing target-language keys using accurate Bangla letters, digits, and juktoborno (যুক্তবর্ণ) phonetic transliteration (never literal meaning translation). Never alter existing values or invent empty pairs. Output strictly one valid JSON object.' },
            { role: 'user', content: compPrompt }
          ],
          temperature: 0,
          max_tokens: cfg.maxTokens
        };
        if (cfg.disableThinking) payload.thinking = { type: 'disabled' };
        if (cfg.useJsonMode) payload.response_format = { type: 'json_object' };
        const response = await fetch(`${dsBase}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${deepseekKey}`
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const resData = await response.json().catch(() => ({}));
        const content = extractDsMsg(resData);
        if (!content) continue;
        const completed = parseOcrJsonText(content);
        const addCost = resData?.usage ? computeScanUsageAndCost(model, resData) : null;
        const out = applyBilingualCompletionResult(partialData, completed, addCost, model);
        Object.defineProperty(out, '_dsCompletionSucceeded', { value: true, enumerable: false, configurable: true });
        return out;
      } catch (_) {
        clearTimeout(timer);
      }
    }
  }
  return partialData;
}

async function completeBilingualWithGemini(geminiKey, partialData, preferredModel = DEFAULT_GEMINI_MODEL) {
  if (!geminiKey || !partialData || !needsIntelligentCompletion(partialData)) return partialData;
  const models = [normalizeModelId(preferredModel || DEFAULT_GEMINI_MODEL), 'gemini-3.5-flash-lite', 'gemini-3.8-flash'].filter((v, i, a) => v && v.startsWith('gemini-') && a.indexOf(v) === i);
  const compPrompt = buildBilingualCompletionPrompt(partialData);
  if (!compPrompt) return partialData;

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16000);
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: compPrompt }] }],
          generationConfig: {
            response_mime_type: 'application/json'
          }
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!response.ok) continue;
      const resData = await response.json().catch(() => ({}));
      const txt = extractTextFromGeminiResponse(resData);
      if (!txt) continue;
      const completed = parseOcrJsonText(txt);
      const addCost = resData?.usageMetadata ? computeScanUsageAndCost(model, resData) : null;
      return applyBilingualCompletionResult(partialData, completed, addCost, 'gemini');
    } catch (_) {
      clearTimeout(timer);
    }
  }
  return partialData;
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

async function callDeepSeekVisionOCR(deepseekKey, cleanBase64, mimeType, promptText, deepseekModel = 'deepseek-flash') {
  if (/pdf/i.test(String(mimeType || ''))) {
    const err = new Error('DeepSeek Vision সরাসরি PDF ফাইল সাপোর্ট করে না (JPEG/PNG প্রয়োজন)।');
    err.isVisionUnsupported = true;
    throw err;
  }
  const normalizedPref = normalizeModelId(deepseekModel);
  const rawReq = String(deepseekModel || '').trim();
  const modelCandidates = ['deepseek-flash'];
  if (rawReq && normalizedPref !== 'deepseek-flash' && !/^deepseek-chat$/i.test(rawReq) && !modelCandidates.includes(rawReq)) {
    modelCandidates.push(rawReq);
  }
  let lastError = 'Empty response from DeepSeek OCR.';
  const dsBase = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const calc429Backoff = (res, retryIdx) => typeof parseRetryAfterMs === 'function'
    ? parseRetryAfterMs(res, retryIdx, 6000)
    : { delayMs: Math.min(6000, 600 * Math.pow(2, retryIdx) + Math.floor(Math.random() * 250)), rawMs: 600 * Math.pow(2, retryIdx), fromHeader: false };

  const attemptConfigs = [
    { disableThinking: true, useJsonMode: true, maxTokens: 4096, timeoutMs: 35000 },
    { disableThinking: true, useJsonMode: false, maxTokens: 4096, timeoutMs: 35000 },
    { disableThinking: false, useJsonMode: false, maxTokens: 8192, timeoutMs: 45000 }
  ];

  for (const targetModel of modelCandidates) {
    for (const cfg of attemptConfigs) {
      let shouldBreakModel = false;
      for (let retry429 = 0; retry429 < 3; retry429++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
        try {
          const payload = {
            model: targetModel,
            messages: [
              {
                role: 'system',
                content: 'You are a deterministic Bangladeshi document OCR specialist for Smart NID cards (10 digits), Classic Laminated NID cards (13/17 digits), Old Manual Birth Certificates (ফরম-৩), and New Online Digital BDRIS Birth Certificates (17-digit BRN starting with YYYY). Output 100% document-verbatim Bangla (NFC, ড়/ঢ়/য়, আ never অা, strictly Visarga "মোঃ ", "মোছাঃ ", "মোসাঃ ", "আঃ " — NEVER "মো:", "মোছা:", or "মোং", exact যুক্তবর্ণ) and English. Ignore stamps, seals, watermarks, signatures, dotted lines, and nationality labels ("বাংলাদেশী"/"BANGLADESHI"). Put "স্বামী:" strictly in "spouse_name_bn" (never father_name_bn), keep registration_date separate from dob (DD/MM/YYYY ASCII), and keep father_nid/mother_nid separate from doc_number. If blurry or unreadable, return "" with "confidence": "low" and "needs_review": true — NEVER guess. Output strictly one valid JSON object.'
              },
              {
                role: 'user',
                content: [
                  { type: 'text', text: promptText },
                  { type: 'image_url', image_url: { url: `data:${mimeType};base64,${cleanBase64}` } }
                ]
              }
            ],
            temperature: 0,
            max_tokens: cfg.maxTokens
          };
          if (cfg.disableThinking) payload.thinking = { type: 'disabled' };
          if (cfg.useJsonMode) payload.response_format = { type: 'json_object' };

          const response = await fetch(`${dsBase}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${deepseekKey}`
            },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          clearTimeout(timer);

          const resData = await response.json().catch(() => ({}));
          if (!response.ok) {
            const msg = resData?.error?.message || resData?.message || `HTTP ${response.status}`;
            if (response.status === 401) {
              const err = new Error('Invalid DeepSeek API Key.');
              err.statusCode = 400;
              throw err;
            }
            if (response.status === 402) throw new Error('DeepSeek insufficient balance.');
            if (response.status === 429 && retry429 < 2) {
              const { delayMs, rawMs } = calc429Backoff(response, retry429);
              if (rawMs <= 8000) {
                await new Promise((r) => setTimeout(r, delayMs));
                continue;
              }
            }
            lastError = `${targetModel}: DeepSeek API Error (${response.status}): ${msg}`;
            if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|unsupported\s*model/i.test(msg) && !/thinking|reasoning|response_format/i.test(msg)) {
              shouldBreakModel = true;
            }
            break;
          }

          const extractDsVisionText = (resObj) => {
            const msg = resObj?.choices?.[0]?.message || {};
            let c = typeof msg.content === 'string' ? msg.content : (Array.isArray(msg.content) ? msg.content.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('\n') : '');
            c = String(c || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
            if (c) return c;
            const r = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
            if (r) {
              const hasKey = (o) => o && typeof o === 'object' && !Array.isArray(o) && ['doc_type', 'doc_number', 'nid_number', 'birth_reg_no', 'name_bn', 'name_en', 'dob', 'father_name_bn', 'mother_name_bn'].some(k => String(o[k] || '').trim() !== '');
              const fences = [...r.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)];
              for (let i = fences.length - 1; i >= 0; i--) {
                try { const cand = JSON.parse(fences[i][1].trim()); if (hasKey(cand)) return JSON.stringify(cand); } catch (_) {}
              }
              const endIdx = r.lastIndexOf('}');
              for (let sFrom = endIdx, d = 0; endIdx !== -1 && d < 12 && sFrom >= 0; d++) {
                const st = r.lastIndexOf('{', sFrom);
                if (st === -1) break;
                try { const cand = JSON.parse(r.slice(st, endIdx + 1)); if (hasKey(cand)) return JSON.stringify(cand); } catch (_) {}
                sFrom = st - 1;
              }
            }
            return '';
          };
          const content = extractDsVisionText(resData);
          if (!content) {
            lastError = `${targetModel}: Empty response from DeepSeek OCR.`;
            break;
          }

          let parsed = parseOcrJsonText(content);
          const hasAnyField = parsed && [
            'name_bn', 'name_en', 'doc_number', 'nid_number', 'birth_reg_no', 'dob', 'father_name_bn', 'mother_name_bn'
          ].some(k => String(parsed[k] || '').trim() !== '');
          if (!parsed || (!hasAnyField && !/\{[\s\S]*\}/.test(content))) {
            lastError = `${targetModel}: DeepSeek returned no valid document fields.`;
            break;
          }
          parsed.ocr_model_used = `${targetModel} (api.deepseek.com)`;
          parsed.ocr_usage = computeScanUsageAndCost(targetModel, resData);
          if (needsEnglishCompletion(parsed)) {
            parsed = await completeBanglaOnlyOcrWithDeepSeek(deepseekKey, parsed, targetModel);
          }
          return parsed;
        } catch (err) {
          clearTimeout(timer);
          if (/Invalid DeepSeek API Key|insufficient balance/.test(err.message || '')) throw err;
          lastError = err.name === 'AbortError' ? `${targetModel}: DeepSeek OCR timed out.` : `${targetModel}: ${err.message}`;
          break;
        }
      }
      if (shouldBreakModel) break;
    }
  }

  const finalErr = new Error(lastError);
  if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|invalid_request_error|unsupported\s*model/i.test(lastError)) {
    finalErr.isVisionUnsupported = true;
  }
  throw finalErr;
}

function needsAccurateEscalation(parsed, docTypeHint = 'auto') {
  if (!parsed || typeof parsed !== 'object') return true;
  if (String(parsed.doc_type || '').toLowerCase() === 'unknown') return true;
  if (parsed.needs_review === true) return true;
  const confRaw = parsed.confidence;
  const confNum = typeof confRaw === 'number' ? confRaw : (/^\d+(?:\.\d+)?$/.test(String(confRaw || '').trim()) ? Number(confRaw) : NaN);
  if (confRaw === 'low' || /^(?:low|very_low|poor)$/i.test(String(confRaw || '').trim()) || (Number.isFinite(confNum) && confNum < 0.6)) return true;
  const nb = String(parsed.name_bn || '').trim();
  const ne = normalizeDigits(String(parsed.name_en || '').trim());
  const lang = String(parsed.detected_language || '').toLowerCase();
  if (!nb && !ne) return true;
  if (lang !== 'en_only' && (!nb || !hasBengaliScript(nb))) return true;
  if (lang !== 'bn_only' && (!ne || hasBengaliScript(ne))) return true;
  const stdDob = standardizeDate(parsed.dob || '');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(stdDob)) return true;
  const effectiveType = (docTypeHint && docTypeHint !== 'auto' && !(docTypeHint === 'nid' && parsed.doc_type === 'birth_certificate' && extractDigitCandidate(parsed.birth_reg_no).length === 17 && !extractDigitCandidate(parsed.nid_number)))
    ? docTypeHint
    : (parsed.doc_type || 'nid');
  if (!isDocDigitsValidForType(effectiveType, parsed)) return true;
  if (effectiveType === 'birth_certificate') {
    const brcDigits = extractDigitCandidate(parsed.birth_reg_no || parsed.doc_number);
    const dobYr = getDobYear(stdDob);
    if (brcDigits.length === 17 && dobYr && !brcDigits.startsWith(dobYr)) return true;
  }
  if (!String(parsed.mother_name_bn || '').trim() && !String(parsed.mother_name_en || '').trim()) return true;
  const hasFatherOrSpouse =
    String(parsed.father_name_bn || '').trim() ||
    String(parsed.father_name_en || '').trim() ||
    String(parsed.spouse_name_bn || '').trim() ||
    String(parsed.spouse_name_en || '').trim();
  if (!hasFatherOrSpouse) return true;
  return false;
}

function mergeOcrResults(primary, escalated, docTypeHint = 'auto') {
  if (!primary) return escalated;
  if (!escalated) return primary;

  const rawEscType = String(escalated.doc_type || '').toLowerCase().trim();
  const rawPriType = String(primary.doc_type || '').toLowerCase().trim();
  const escType = (rawEscType && rawEscType !== 'auto' && rawEscType !== 'unknown')
    ? rawEscType
    : ((rawPriType && rawPriType !== 'auto' && rawPriType !== 'unknown') ? rawPriType : (rawEscType || rawPriType || 'nid'));
  const effectiveType = (docTypeHint && docTypeHint !== 'auto' && !(docTypeHint === 'nid' && escType === 'birth_certificate' && extractDigitCandidate(escalated.birth_reg_no).length === 17 && !extractDigitCandidate(escalated.nid_number)))
    ? docTypeHint
    : escType;

  const merged = { ...primary, ...escalated };
  merged.doc_type = effectiveType;

  const pickBn = (escV, priV) => {
    const e = cleanOcrFieldText(escV || '');
    const p = cleanOcrFieldText(priV || '');
    if (e && hasBengaliScript(e)) return e;
    if (p && hasBengaliScript(p)) return p;
    return e || p;
  };
  const pickEn = (escV, priV) => {
    const e = normalizeDigits(cleanOcrFieldText(escV || ''));
    const p = normalizeDigits(cleanOcrFieldText(priV || ''));
    if (e && !hasBengaliScript(e)) return e;
    if (p && !hasBengaliScript(p)) return p;
    return e || p;
  };
  for (const field of ['name_bn', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn']) {
    merged[field] = pickBn(escalated[field], primary[field]);
  }
  for (const field of ['name_en', 'father_name_en', 'mother_name_en', 'spouse_name_en']) {
    merged[field] = pickEn(escalated[field], primary[field]);
  }
  delete merged.field_sources;
  merged.needs_review = Boolean(escalated.needs_review === true);
  for (const field of ['relation_suggestion', 'marital_status_suggestion', 'father_nid', 'mother_nid', 'registration_date']) {
    merged[field] = cleanOcrFieldText(escalated[field] || '') || cleanOcrFieldText(primary[field] || '');
  }

  const escDob = standardizeDate(escalated.dob || '');
  const priDob = standardizeDate(primary.dob || '');
  merged.dob = /^\d{2}\/\d{2}\/\d{4}$/.test(escDob)
    ? escDob
    : (/^\d{2}\/\d{2}\/\d{4}$/.test(priDob) ? priDob : (escDob || priDob));

  const escGender = normalizeGenderValue(escalated.gender);
  const priGender = normalizeGenderValue(primary.gender);
  merged.gender = ['পুরুষ', 'নারী', 'হিজড়া'].includes(escGender)
    ? escGender
    : (['পুরুষ', 'নারী', 'হিজড়া'].includes(priGender) ? priGender : (escGender || priGender));

  const escValidNum = isDocDigitsValidForType(effectiveType, escalated);
  const priValidNum = isDocDigitsValidForType(effectiveType, primary);
  if (!escValidNum && priValidNum) {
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

function getOrderedGeminiModels(profile = 'accurate', preferredGeminiModel = DEFAULT_GEMINI_MODEL) {
  const pref = normalizeModelId(preferredGeminiModel);
  const validPref = /^(?:gemini-|gemma-)/i.test(pref) ? pref : DEFAULT_GEMINI_MODEL;
  let base;
  if (profile === 'flash38_only') {
    base = ['gemini-3.8-flash', 'gemini-3-flash-preview'];
  } else if (profile === 'free_escalate') {
    base = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  } else if (profile === 'free_ocr') {
    base = [validPref, 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview'];
  } else if (profile === 'lite_only') {
    base = validPref === 'gemini-3.1-flash-lite'
      ? ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']
      : ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
  } else if (profile === 'preferred') {
    base = [validPref, 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.8-flash'];
  } else {
    base = validPref === 'gemini-4-argon'
      ? ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
      : ['gemini-3.8-flash', validPref, 'gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
  }
  return Array.from(new Set(base));
}

function buildGeminiAttemptsForModels(models, apiKey, cleanBase64, mimeType, promptText, opts = {}) {
  const { docType = 'auto', isEscalation = false } = opts;
  const isPdf = /pdf/i.test(String(mimeType || ''));
  const attempts = [];
  for (const model of models) {
    const isGemma = /^gemma-/i.test(model);
    if (isGemma && isPdf) continue;
    if (INTERACTIONS_API_MODELS.has(model) && !isPdf) {
      const useUltraHigh = (model === 'gemini-3.8-flash' || model === 'gemini-4-argon') && (docType === 'birth_certificate' || docType === 'auto' || isEscalation);
      const imageResolution = useUltraHigh ? 'ultra_high' : 'high';
      const body = {
        model,
        input: [
          { type: 'text', text: promptText },
          { type: 'image', data: cleanBase64, mime_type: mimeType, resolution: imageResolution }
        ],
        response_format: { type: 'text', mime_type: 'application/json', schema: OCR_RESPONSE_SCHEMA },
        generation_config: { thinking_level: (isEscalation || docType === 'birth_certificate') ? 'medium' : 'low' },
        store: false
      };
      attempts.push({
        model,
        timeoutMs: useUltraHigh || isEscalation ? 35000 : 28000,
        label: `${model} (interactions/${imageResolution})`,
        url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey, 'Api-Revision': '2026-05-20' },
        body
      });
    }
    const gc = isGemma
      ? { response_mime_type: 'application/json' }
      : { response_mime_type: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA };
    attempts.push({
      model,
      timeoutMs: isEscalation ? 35000 : 28000,
      label: `${model} (generateContent)`,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: {
        systemInstruction: {
          parts: [{ text: 'You are a deterministic bilingual (Bangla NFC & English) OCR engine for Bangladeshi NID cards and Birth Registration Certificates. Output 100% verbatim text, strict Visarga (মোঃ/মোছাঃ/মোসাঃ/আঃ), never fabricate unreadable fields, and return valid JSON matching schema.' }]
        },
        contents: [{ parts: [{ text: promptText }, { inline_data: { mime_type: mimeType, data: cleanBase64 } }] }],
        generationConfig: gc
      }
    });
  }
  return attempts;
}

async function runGeminiCascade(apiKey, cleanBase64, mimeType, promptText, profile = 'accurate', preferredGeminiModel = DEFAULT_GEMINI_MODEL, attemptOpts = {}) {
  const modelsOrder = getOrderedGeminiModels(profile, preferredGeminiModel);
  const attempts = buildGeminiAttemptsForModels(modelsOrder, apiKey, cleanBase64, mimeType, promptText, attemptOpts);
  const calc429Backoff = (res, retryIdx) => typeof parseRetryAfterMs === 'function'
    ? parseRetryAfterMs(res, retryIdx, 6000)
    : { delayMs: Math.min(6000, 600 * Math.pow(2, retryIdx) + Math.floor(Math.random() * 250)), rawMs: 600 * Math.pow(2, retryIdx), fromHeader: false };

  let lastError = 'No text generated by Gemini OCR.';
  for (const attempt of attempts) {
    for (let retry429 = 0; retry429 < 3; retry429++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), attempt.timeoutMs || 28000);
      try {
        const response = await fetch(attempt.url, {
          method: 'POST',
          headers: attempt.headers,
          body: JSON.stringify(attempt.body),
          signal: controller.signal
        });
        clearTimeout(timer);

        const resData = await response.json().catch(() => ({}));
        if (!response.ok) {
          const msg = resData?.error?.message || resData?.message || `HTTP ${response.status}`;
          if (response.status === 400 && /API[_\s]?key/i.test(msg)) {
            const err = new Error('Invalid Gemini API Key.');
            err.statusCode = 400;
            throw err;
          }
          if (response.status === 429 && retry429 < 2) {
            const { delayMs, rawMs } = calc429Backoff(response, retry429);
            if (rawMs <= 8000) {
              await new Promise((r) => setTimeout(r, delayMs));
              continue;
            }
          }
          lastError = `${attempt.label}: ${msg}`;
          break;
        }

        const textOutput = extractTextFromGeminiResponse(resData);
        if (!textOutput) { lastError = `${attempt.label}: Empty model response`; break; }

        const data = parseOcrJsonText(textOutput);
        data.ocr_model_used = attempt.label;
        data.ocr_usage = computeScanUsageAndCost(attempt.model, resData);
        return data;
      } catch (err) {
        clearTimeout(timer);
        if (/Invalid Gemini API Key/.test(err.message || '')) throw err;
        lastError = err.name === 'AbortError' ? `${attempt.label}: Request timed out` : `${attempt.label}: ${err.message}`;
        break;
      }
    }
  }
  throw new Error(`Gemini OCR Error: ${lastError}`);
}

// Resilient Multi-Provider OCR caller: Gemini 3.5/3.1 Lite, 3.8 Flash, 4 Argon + DeepSeek Vision (deepseek-flash)
async function extractNidWithAI(base64Image, customApiKey, options = {}) {
  let gKey = String(customApiKey || process.env.GEMINI_API_KEY || '').trim();
  let dKey = String(options.deepseekApiKey || process.env.DEEPSEEK_API_KEY || '').trim();
  if (!dKey && /^sk-/i.test(gKey)) {
    dKey = gKey;
    gKey = '';
  }

  const mode = ['economy', 'auto', 'gemini', 'gemini_lite', 'gemini_free', 'deepseek'].includes(options.aiProvider) ? options.aiProvider : 'economy';
  const keySlot = ['auto', 'gemini', 'deepseek'].includes(options.defaultKeySlot) ? options.defaultKeySlot : 'deepseek';
  const prefGemModel = normalizeModelId(options.geminiModel || DEFAULT_GEMINI_MODEL);
  const validPrefGemModel = /^(?:gemini-|gemma-)/i.test(prefGemModel) ? prefGemModel : DEFAULT_GEMINI_MODEL;
  const prefDsModel = /chat/i.test(String(options.deepseekModel || '')) ? 'deepseek-chat' : 'deepseek-flash';
  const docType = options.docType || 'auto';

  function badReqError(msg) {
    const err = new Error(msg);
    err.statusCode = 400;
    return err;
  }

  if ((mode === 'gemini' || mode === 'gemini_lite' || mode === 'gemini_free') && !gKey) throw badReqError('No Gemini API Key provided.');
  if (mode === 'deepseek' && !dKey) throw badReqError('No DeepSeek API Key provided.');
  if (!gKey && !dKey) {
    throw badReqError('No Gemini or DeepSeek API Key provided. Configure .env or provide an API key.');
  }

  let mimeType = options.mimeType || 'image/jpeg';
  let cleanBase64 = String(base64Image || '').trim();
  const dataUriMatch = cleanBase64.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUriMatch) {
    mimeType = dataUriMatch[1] || mimeType;
    cleanBase64 = dataUriMatch[2];
  }
  cleanBase64 = cleanBase64.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    throw badReqError('অবৈধ বা খালি ডকুমেন্ট ইমেজ ডেটা।');
  }

  const promptText = buildGeminiPrompt(docType);
  let rawParsed = null;

  if (mode === 'deepseek') {
    try {
      rawParsed = await callDeepSeekVisionOCR(dKey, cleanBase64, mimeType, promptText, prefDsModel);
    } catch (dsErr) {
      const isAuthOrBal = /Invalid DeepSeek API Key|insufficient balance/i.test(dsErr.message || '');
      if (gKey && !isAuthOrBal) {
        const gRes = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'preferred', validPrefGemModel, { docType });
        rawParsed = await completeBanglaOnlyOcrWithDeepSeek(dKey, gRes, prefDsModel);
        rawParsed.ocr_model_used = `${gRes.ocr_model_used || 'gemini'} + DeepSeek`;
      } else if (dsErr.isVisionUnsupported) {
        const err = new Error(`DeepSeek API সরাসরি ইমেজ OCR (image_url) সাপোর্ট করে না — অনুগ্রহ করে Gemini API Key যুক্ত করুন, তাহলে Gemini ছবি পড়ে DeepSeek-এর বুদ্ধিমত্তায় সম্পূর্ণ বাংলা ও ইংরেজি JSON তৈরি করবে। (${dsErr.message})`);
        err.statusCode = 400;
        throw err;
      } else {
        throw dsErr;
      }
    }
  } else if (mode === 'gemini_free') {
    const primaryFree = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'free_ocr', validPrefGemModel, { docType });
    if (!needsAccurateEscalation(primaryFree, docType)) {
      rawParsed = primaryFree;
    } else {
      try {
        const escFree = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'free_escalate', validPrefGemModel, { docType, isEscalation: true });
        rawParsed = mergeOcrResults(primaryFree, escFree, docType);
      } catch (_) {
        rawParsed = primaryFree;
      }
    }
  } else if (mode === 'gemini_lite') {
    rawParsed = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'lite_only', validPrefGemModel, { docType });
  } else if (mode === 'gemini') {
    rawParsed = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'preferred', validPrefGemModel, { docType });
  } else if (keySlot === 'deepseek' && dKey) {
    const errors = [];
    const isPdfInput = /pdf/i.test(String(mimeType || ''));
    if (isPdfInput && gKey) {
      try {
        const gPdfRes = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, docType === 'birth_certificate' ? 'flash38_only' : 'preferred', validPrefGemModel, { docType, isEscalation: docType === 'birth_certificate' });
        rawParsed = await completeBanglaOnlyOcrWithDeepSeek(dKey, gPdfRes, prefDsModel);
        rawParsed.ocr_model_used = `${gPdfRes.ocr_model_used || 'gemini'} -> ${prefDsModel || 'deepseek-flash'}`;
      } catch (err) {
        errors.push(err.message);
      }
    } else {
      try {
        const dsRes = await callDeepSeekVisionOCR(dKey, cleanBase64, mimeType, promptText, prefDsModel);
        if (!needsAccurateEscalation(dsRes, docType) || !gKey) {
          rawParsed = dsRes;
        } else {
          try {
            const escProfile = (docType === 'birth_certificate' || mode === 'auto') ? 'flash38_only' : 'preferred';
            const escRes = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, escProfile, validPrefGemModel, { docType, isEscalation: true });
            rawParsed = mergeOcrResults(dsRes, escRes, docType);
          } catch (_) {
            rawParsed = dsRes;
          }
        }
      } catch (err) {
        errors.push(err.message);
      }
      if (!rawParsed && gKey) {
        try {
          const gFallback = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, docType === 'birth_certificate' ? 'flash38_only' : 'preferred', validPrefGemModel, { docType, isEscalation: docType === 'birth_certificate' });
          rawParsed = await completeBanglaOnlyOcrWithDeepSeek(dKey, gFallback, prefDsModel);
        } catch (err) {
          errors.push(err.message);
        }
      }
    }
    if (!rawParsed) throw new Error(errors.join(' | '));
  } else if (mode === 'economy') {
    const errors = [];
    if (gKey) {
      try {
        const isFlagship = validPrefGemModel === 'gemini-3.8-flash' || validPrefGemModel === 'gemini-4-argon';
        const firstProfile = isFlagship ? 'preferred' : 'lite_only';
        const primaryRes = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, firstProfile, validPrefGemModel, { docType });
        if (!needsAccurateEscalation(primaryRes, docType) || isFlagship) {
          rawParsed = primaryRes;
        } else {
          try {
            const escRes = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'flash38_only', validPrefGemModel, { docType, isEscalation: true });
            rawParsed = mergeOcrResults(primaryRes, escRes, docType);
          } catch (_) {
            if (dKey) {
              try {
                const dsEsc = await callDeepSeekVisionOCR(dKey, cleanBase64, mimeType, promptText, prefDsModel);
                rawParsed = mergeOcrResults(primaryRes, dsEsc, docType);
              } catch (__) {}
            }
            if (!rawParsed) rawParsed = primaryRes;
          }
        }
      } catch (err) {
        errors.push(err.message);
      }
    }
    if (!rawParsed && dKey) {
      try {
        rawParsed = await callDeepSeekVisionOCR(dKey, cleanBase64, mimeType, promptText, prefDsModel);
      } catch (err) {
        errors.push(err.message);
      }
    }
    if (!rawParsed) throw new Error(errors.join(' | '));
  } else {
    const errors = [];
    if (gKey) {
      try {
        rawParsed = await runGeminiCascade(gKey, cleanBase64, mimeType, promptText, 'accurate', validPrefGemModel, { docType, isEscalation: docType === 'birth_certificate' });
      } catch (err) {
        errors.push(err.message);
      }
    }
    if (!rawParsed && dKey) {
      try {
        rawParsed = await callDeepSeekVisionOCR(dKey, cleanBase64, mimeType, promptText, prefDsModel);
      } catch (err) {
        errors.push(err.message);
      }
    }
    if (!rawParsed) throw new Error(errors.join(' | '));
  }

  let dsCompletionAlreadyRan = Boolean(rawParsed && rawParsed._dsCompletionSucceeded);
  if (dKey && !dsCompletionAlreadyRan && needsIntelligentCompletion(rawParsed)) {
    rawParsed = await completeBanglaOnlyOcrWithDeepSeek(dKey, rawParsed, prefDsModel);
    dsCompletionAlreadyRan = Boolean(rawParsed && rawParsed._dsCompletionSucceeded);
  }
  if (gKey && needsIntelligentCompletion(rawParsed)) {
    rawParsed = await completeBilingualWithGemini(gKey, rawParsed, validPrefGemModel);
  }
  return validateAndNormalizeOcrData(rawParsed, options);
}

// REST API for direct OCR (supports both /api/ocr-nid and /api/extract-nid)
const roomBlockedCollectorsStore = new Map();

async function getRoomBlockedCollectors(roomCode) {
  const cleanRoom = normalizeRoomCode(roomCode || 'FC-101');
  try {
    const store = loadServerStore();
    const rec = store.collectorAccess?.[cleanRoom];
    if (rec && Array.isArray(rec.blocked_collectors)) {
      const list = rec.blocked_collectors.map(x => String(x || '').trim()).filter(Boolean);
      roomBlockedCollectorsStore.set(cleanRoom, list);
      return list;
    }
  } catch (err) {
    console.warn('[ServerCollectorAccess] read warning:', err?.message || err);
  }
  return roomBlockedCollectorsStore.get(cleanRoom) || [];
}

async function saveRoomBlockedCollectors(roomCode, list) {
  const cleanRoom = normalizeRoomCode(roomCode || 'FC-101');
  const unique = Array.from(new Set((list || []).map(x => String(x || '').trim()).filter(Boolean))).slice(0, 60);
  roomBlockedCollectorsStore.set(cleanRoom, unique);
  try {
    const store = loadServerStore();
    store.collectorAccess[cleanRoom] = {
      room_code: cleanRoom,
      blocked_collectors: unique,
      updated_at_ms: Date.now()
    };
    const ok = saveServerStore();
    if (!ok) return { ok: false, blocked: unique, error: 'লোকার স্টোর সেভ ব্যর্থ।' };
    return { ok: true, blocked: unique };
  } catch (err) {
    return { ok: false, blocked: unique, error: err?.message || 'collector_access write failure' };
  }
}

async function handleExtractNidRoute(req, res) {
  try {
    const image = req.body.image || req.body.imageBase64;
    const { apiKey, deepseekApiKey, aiProvider, defaultKeySlot, geminiModel, deepseekModel, room, mimeType, docType } = req.body;
    if (!image) {
      return res.status(400).json({ success: false, error: 'No image provided.' });
    }
    const colName = String(req.body.collectorName || req.body.collector_name || '').trim();
    if (colName && room) {
      const blocked = await getRoomBlockedCollectors(room);
      if (blocked.some(b => b.toLowerCase() === colName.toLowerCase())) {
        return res.status(403).json({ success: false, error: `সহকারী "${colName}"-এর এক্সেস কোঅর্ডিনেটর কর্তৃক স্থগিত করা হয়েছে।` });
      }
    }

    const extracted = await extractNidWithAI(image, apiKey, {
      mimeType,
      docType,
      aiProvider,
      defaultKeySlot,
      geminiModel,
      deepseekModel,
      deepseekApiKey,
      maritalStatus: req.body.maritalStatus,
      religion: req.body.religion,
      mobileNumber: req.body.mobileNumber,
      familyId: req.body.familyId
    });

    // Persist card summary locally
    syncCardToStore(extracted, { familyId: req.body.familyId });

    // If a room is specified, broadcast to that room
    if (room) {
      const cleanBroadcastRoom = normalizeRoomCode(room);
      io.to(cleanBroadcastRoom).emit('nid-data-extracted', {
        success: true,
        data: extracted,
        timestamp: new Date().toISOString()
      });
    }

    res.json({ success: true, data: extracted });
  } catch (error) {
    console.error('OCR Error:', error);
    res.status(error.statusCode || 500).json({ success: false, error: error.message });
  }
}

app.post('/api/ocr-nid', handleExtractNidRoute);
app.post('/api/extract-nid', handleExtractNidRoute);

app.post('/api/supervisor-review', async (req, res) => {
  try {
    const body = req.body || {};
    const payload = (body && typeof body.payload === 'object' && body.payload) ? body.payload : body;
    const context = (body && typeof body.context === 'object' && body.context) ? body.context : {};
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
    const normDigits = (v = '') => String(v || '').replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
    const isYes = (v = '') => ['হ্যাঁ', 'হ্যা', 'yes', 'true', '1'].includes(String(v || '').trim().toLowerCase());
    const exactAge = (dobStr = '', fallback = '') => {
      const raw = normDigits(dobStr || '').trim();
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
          if ((now.getMonth() + 1) < m || ((now.getMonth() + 1) === m && now.getDate() < d)) age--;
          return age;
        }
      }
      const fb = normDigits(String(fallback ?? '')).replace(/[^0-9]/g, '');
      return fb ? Number(fb) : null;
    };
    const blockers = [];
    const warnings = [];
    const autoFixes = {};
    let score = 100;

    const docNum = normDigits(s1.docNumber || s1.docNum || '').replace(/[^0-9]/g, '');
    const validDoc = String(s1.docType || 'nid').toLowerCase() === 'birth_certificate'
      ? /^\d{17}$/.test(docNum)
      : /^(?:\d{10}|\d{13}|\d{17})$/.test(docNum);
    if (!validDoc) {
      blockers.push({ step: 1, field: 'docNumber', reason_bn: 'NID (১০/১৩/১৭ ডিজিট) বা জন্ম নিবন্ধন (১৭ ডিজিট) সঠিক নয়।', fix_hint_bn: 'মূল কার্ড দেখে নম্বর যাচাই করুন।' });
      score -= 25;
    }
    const mobile = normDigits(s2.mobile || '').replace(/[^0-9]/g, '');
    if (!/^01[3-9]\d{8}$/.test(mobile)) {
      blockers.push({ step: 2, field: 'mobile', reason_bn: 'মোবাইল নম্বর অবশ্যই ১১ ডিজিটের বৈধ বাংলাদেশি নম্বর (013-019) হতে হবে।', fix_hint_bn: 'সঠিক মোবাইল নম্বর দিন।' });
      score -= 15;
    }
    if (!String(s2.nameBn || '').trim()) {
      blockers.push({ step: 2, field: 'nameBn', reason_bn: 'আবেদনকারীর বাংলা নাম খালি রয়েছে।', fix_hint_bn: 'NID অনুযায়ী বাংলা নাম পূরণ করুন।' });
      score -= 15;
    }
    if (!String(s4.village || '').trim()) {
      blockers.push({ step: 4, field: 'village', reason_bn: 'গ্রাম/বাড়ি/রোড ঠিকানা খালি রয়েছে।', fix_hint_bn: 'সংগ্রহ ও স্থায়ী ঠিকানা পূরণ করুন।' });
      score -= 10;
    }
    const expectedTotal = 1 + s9.length;
    const normAbroadTrans = (s5.abroadTrans !== undefined && s5.abroadTrans !== null && String(s5.abroadTrans).trim() !== '' && String(s5.abroadTrans).trim() !== 'না')
      ? s5.abroadTrans
      : '0';
    if (Number(s5.totalMembers || 0) !== expectedTotal || (Number(s5.maleCount || 0) + Number(s5.femaleCount || 0) + Number(s5.transCount || 0)) !== expectedTotal) {
      const fixedMale = [s1, ...s9].filter((m) => String(m?.gender || '').includes('পুরুষ')).length;
      const fixedTrans = [s1, ...s9].filter((m) => /হিজ|তৃত[ীি]য়|তৃতীয়|অন্যান্য/.test(String(m?.gender || ''))).length;
      const fixedFemale = Math.max(0, expectedTotal - fixedMale - fixedTrans);
      autoFixes.step5 = { ...(s5 || {}), totalMembers: expectedTotal, maleCount: fixedMale, femaleCount: fixedFemale, transCount: fixedTrans, abroadTrans: normAbroadTrans };
      blockers.push({ step: 5, field: 'totalMembers', reason_bn: `খানার মোট সদস্য (${Number(s5.totalMembers || 0)}) ও তালিকাভুক্ত সদস্য (${expectedTotal}) মিলছে না।`, fix_hint_bn: `মোট ${expectedTotal} জন সেট করুন।` });
      score -= 15;
    } else if (s5.abroadTrans === undefined || s5.abroadTrans === null || String(s5.abroadTrans).trim() === '' || String(s5.abroadTrans).trim() === 'না') {
      autoFixes.step5 = { ...(s5 || {}), abroadTrans: '0' };
    }
    const moneySum = ['food', 'health', 'education', 'income', 'housing', 'clothing', 'debt', 'savings', 'other'].reduce((acc, k) => acc + (Number(s10[k] || 0) || 0), 0);
    if (moneySum !== 2500) {
      const hasChild = s9.some((m) => /সন্তান|ছেলে|মেয়ে|নাতি/.test(String(m?.relation || '')));
      autoFixes.step10_money = { food: hasChild ? 1000 : 1200, health: 500, education: hasChild ? 500 : 0, income: hasChild ? 500 : 800, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 };
      blockers.push({ step: 10, field: 'step10_money', reason_bn: `অর্থ ব্যবহারের যোগফল ৳${moneySum} — অবশ্যই ঠিক ৳২,৫০০ হতে হবে।`, fix_hint_bn: 'অটো-ফিক্স দিয়ে ৳২,৫০০ ব্যালেন্স করুন।' });
      score -= 15;
    }
    const seenDocs = new Set();
    for (const [idx, mem] of [s1, ...s9].entries()) {
      const num = normDigits(mem?.docNumber || mem?.docNum || '').replace(/[^0-9]/g, '');
      if (!num) continue;
      if (seenDocs.has(num)) {
        blockers.push({ step: idx === 0 ? 1 : 9, field: 'docNumber', reason_bn: `একই NID/BRC (${num}) একাধিক সদস্যের জন্য ব্যবহৃত হয়েছে।`, fix_hint_bn: 'প্রকৃত সদস্যের আলাদা সনদ নম্বর দিন।' });
        score -= 20;
      }
      seenDocs.add(num);
    }
    const appAgeSrv = exactAge(s1.dob, '');
    if (!String(s1.dob || '').trim()) {
      blockers.push({ step: 1, field: 'dob', reason_bn: 'আবেদনকারীর জন্ম তারিখ খালি রয়েছে।', fix_hint_bn: 'জন্ম তারিখ দিন।' });
      score -= 20;
    } else if (appAgeSrv !== null && appAgeSrv < 18) {
      blockers.push({ step: 1, field: 'dob', reason_bn: `আবেদনকারীর বয়স ১৮ বছরের কম (${appAgeSrv} বছর) — অপ্রাপ্তবয়স্ক প্রধান আবেদনকারী হতে পারেন না।`, fix_hint_bn: '১৮+ প্রাপ্তবয়স্ক নারীকে আবেদনকারী করুন।' });
      score -= 25;
    }
    const appNoSpouseSrv = /বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(String(s2.maritalStatus || ''));
    if (appNoSpouseSrv && String(s6.ownership || '').trim() === 'স্বামী') {
      autoFixes.step6 = { ...(autoFixes.step6 || {}), ownership: 'নিজ' };
      blockers.push({ step: 6, field: 'ownership', reason_bn: `ধাপ ২-এ "${s2.maritalStatus}" কিন্তু ধাপ ৬-এ হিসাবের মালিকানা "স্বামী" দেওয়া।` });
      score -= 12;
    }
    if (s1.gender && !String(s1.gender).includes('নারী')) {
      autoFixes.step1 = { ...(s1 || {}), gender: 'নারী' };
      blockers.push({ step: 1, field: 'gender', reason_bn: 'প্রধান আবেদনকারী অবশ্যই "নারী" হতে হবে — পুরুষ হলে সুপারভাইজার/পোর্টাল আবেদন রিজেক্ট করবে।', fix_hint_bn: 'আবেদনকারীর লিঙ্গ নারী করুন।' });
      score -= 25;
    }
    if (String(s2.maritalStatus || '').includes('বিবাহিত') && !String(s2.maritalStatus || '').includes('অবিবাহিত') && !String(s2.spouseBn || '').trim()) {
      warnings.push({ step: 2, field: 'spouseBn', reason_bn: 'বৈবাহিক অবস্থা "বিবাহিত" কিন্তু স্বামীর নাম খালি রয়েছে।' });
      score -= 5;
    }
    const householdReligion = String(s2.religion || '').trim();
    const memberFixes = [];
    let hasMemberFix = false;
    const currentYear = new Date().getFullYear();
    for (let idx = 0; idx < s9.length; idx++) {
      const m = s9[idx] || {};
      const mFix = { ...m };
      let fixedThis = false;
      const rel = String(m.relation || m.relationship || '').trim();
      const marital = String(m.maritalStatus || '').trim();
      const mRel = String(m.religion || '').trim();
      const occ = String(m.occupation || '').trim();
      const edu = String(m.education || '').trim();
      const lit = String(m.literacy || '').trim();
      const stuYes = m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা';
      const mAge = exactAge(m.dob, m.age);
      if (householdReligion && mRel && mRel !== householdReligion) {
        mFix.religion = householdReligion;
        fixedThis = true;
        blockers.push({ step: 9, field: `member_${idx}_religion`, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর ধর্ম (${mRel}) পরিবারের ধর্ম (${householdReligion})-এর সাথে মিলছে না।` });
        score -= 15;
      } else if (householdReligion && !mRel) {
        mFix.religion = householdReligion;
        fixedThis = true;
      }
      if (rel === 'ছেলের বউ' && marital === 'অবিবাহিত') {
        mFix.maritalStatus = 'বিবাহিত';
        mFix.gender = 'নারী';
        fixedThis = true;
        blockers.push({ step: 9, field: `member_${idx}_marital`, reason_bn: `ছেলের বউ "${m.nameBn || (idx + 2)}" কখনো "অবিবাহিত" হতে পারেন না।` });
        score -= 15;
      }
      if (mAge !== null && mAge < 18 && marital.includes('বিবাহিত') && !marital.includes('অবিবাহিত')) {
        warnings.push({ step: 9, field: `member_${idx}_child_marriage`, confirm_required: true, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর বয়স ${mAge} বছর (<১৮) এবং বৈবাহিক অবস্থা "বিবাহিত" — বাল্যবিবাহ সত্যি হলে যাচাই করে কনফার্ম করুন, নতুবা "অবিবাহিত" করুন।` });
        score -= 4;
      }
      if (isYes(m.govtJob) && /বেসরকারি|দিনমজুর|শ্রম|ব্যবসা|গৃহিণী|ছাত্র|কৃষি|প্রযোজ্য|প্রবাসী|প্রবাসি|রিকশা|কর্মহীন/.test(occ)) {
        mFix.govtJob = 'না';
        fixedThis = true;
        blockers.push({ step: 9, field: `member_${idx}_govtJob`, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}"-এর পেশা "${occ}" (সরকারি চাকরি নয়), কিন্তু সরকারি চাকরিজীবী "হ্যাঁ" দেওয়া আছে।` });
        score -= 15;
      }
      const isIllit = /নিরক্ষর|শিক্ষা\s*প্রতিষ্ঠানে\s*যায়নি|শিক্ষা\s*প্রতিষ্ঠানে\s*যায়নি/.test(edu);
      if (stuYes && ((mAge !== null && (mAge <= 4 || mAge > 34)) || isIllit)) {
        mFix.isStudent = 'না';
        fixedThis = true;
        blockers.push({ step: 9, field: `member_${idx}_isStudent`, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}" পড়াশোনা করেন না বা বয়সসীমার (৩–৩৪) বাইরে, তবুও "বর্তমান শিক্ষার্থী = হ্যাঁ" দেওয়া।` });
        score -= 12;
      }
      if (isIllit && (lit.includes('পড়তে ও লিখতে') || lit.includes('পড়তে ও লিখতে'))) {
        mFix.literacy = 'কোনোটিই পারেন না';
        fixedThis = true;
        warnings.push({ step: 9, field: `member_${idx}_literacy`, reason_bn: `সদস্য "${m.nameBn || (idx + 2)}" নিরক্ষর কিন্তু "পড়তে ও লিখতে পারেন" দেওয়া।` });
        score -= 5;
      }
      memberFixes.push(mFix);
      if (fixedThis) hasMemberFix = true;
    }
    if (hasMemberFix) autoFixes.step9_members = memberFixes;
    if (Number(s5.abroadMale || 0) > Number(s5.maleCount || 0) || Number(s5.abroadFemale || 0) > Number(s5.femaleCount || 0) || Number(s5.abroadTrans || 0) > Number(s5.transCount || 0)) {
      blockers.push({ step: 5, field: 'abroad', reason_bn: 'বিদেশে থাকা সদস্য সংখ্যা মোট সদস্যের চেয়ে বেশি হতে পারে না।' });
      score -= 12;
    }
    const pickS8 = (...keys) => {
      for (const k of keys) {
        if (s8 && s8[k] !== undefined && s8[k] !== null && String(s8[k]).trim() !== '') return s8[k];
      }
      return '';
    };
    const childUnder18Count = s9.reduce((acc, m) => {
      const ageVal = exactAge(m?.dob, m?.age);
      return acc + (ageVal !== null && ageVal < 18 ? 1 : 0);
    }, 0);
    const s8ChildRaw = pickS8('childrenCount', 'children_count');
    const s8ChildDigits = normDigits(s8ChildRaw).replace(/[^0-9]/g, '');
    if (s8ChildDigits && Number(s8ChildDigits) !== childUnder18Count && !(childUnder18Count >= 5 && String(s8ChildRaw).includes('৫+'))) {
      autoFixes.step8_eligibility = {
        ...(autoFixes.step8_eligibility || {}),
        childrenCount: childUnder18Count >= 5 ? '৫+' : String(childUnder18Count),
        children_count: childUnder18Count >= 5 ? '৫+' : String(childUnder18Count)
      };
      warnings.push({ step: 8, field: 'childrenCount', reason_bn: `ধাপ ৮: খানার শিশু সংখ্যা (${s8ChildRaw}) ও ধাপ ৯-এর ১৮ বছরের কম সদস্য (${childUnder18Count} জন) মিলছে না।` });
      score -= 6;
    }
    const roof = String(pickS8('roofMaterial', 'roof_material'));
    const wall = String(pickS8('wallMaterial', 'wall_material'));
    if (/পাকা|ছাদ/.test(roof) && /মাটি|বাঁশ/.test(wall)) {
      autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), wallMaterial: 'ইট/সিমেন্ট', wall_material: 'ইট/সিমেন্ট' };
      warnings.push({ step: 8, field: 'wallMaterial', reason_bn: 'ছাদ পাকা/কংক্রিট অথচ ঘরের দেয়াল মাটি/বাঁশ দেওয়া।' });
      score -= 6;
    }
    const fuel = String(pickS8('cookingFuel', 'cooking_fuel'));
    const lpgAmt = normDigits(pickS8('lpgUsage', 'lpg_usage')).replace(/[^0-9]/g, '');
    if (fuel.includes('এলপিজি') && (!lpgAmt || Number(lpgAmt) === 0)) {
      autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), lpgUsage: '১২ কেজি', lpg_usage: '১২ কেজি' };
      warnings.push({ step: 8, field: 'lpgUsage', reason_bn: 'রান্নার জ্বালানি এলপিজি গ্যাস কিন্তু গ্যাসের পরিমাণ ০ কেজি দেওয়া।' });
      score -= 5;
    }
    const anySafetySrv = [p.selfMember, ...s9].some((m) => m && isYes(m.safetyNet));
    const curS8SafetySrv = String(pickS8('safetyNet', 'safety_net')).trim();
    if (anySafetySrv && curS8SafetySrv && !isYes(curS8SafetySrv)) {
      autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), safetyNet: 'হ্যাঁ', safety_net: 'হ্যাঁ' };
      warnings.push({ step: 8, field: 'safetyNet', reason_bn: 'ধাপ ৯-এ ভাতাভোগী সদস্য আছে কিন্তু ধাপ ৮-এ ভাতা "না" দেওয়া।' });
      score -= 5;
    }
    const s8RoomsRaw = pickS8('rooms', 'roomsVal', 'rooms_val');
    const s8RoomsDigits = s8RoomsRaw !== '' ? normDigits(s8RoomsRaw).replace(/[^0-9]/g, '') : '';
    if (s8RoomsDigits !== '' && Number(s8RoomsDigits) < 1) {
      autoFixes.step8_eligibility = { ...(autoFixes.step8_eligibility || {}), rooms: '1', rooms_val: '1' };
      warnings.push({ step: 8, field: 'rooms', reason_bn: 'খানায় মোট রুম/কক্ষ সংখ্যা কমপক্ষে ১ হতে হবে।' });
      score -= 5;
    }
    if (!context?.isMigrated && !String(s7.nameBn || '').trim() && s9.length > 0) {
      warnings.push({ step: 7, field: 'nominee', reason_bn: 'নমিনীর তথ্য খালি রয়েছে।' });
      score -= 5;
    }
    if (!String(s6.accountType || '').trim()) {
      warnings.push({ step: 6, field: 'accountType', reason_bn: 'ব্যাংক বা এমএফএস হিসাবের ধরন নির্বাচন করা হয়নি।' });
      score -= 5;
    } else if (/এমএফএস|বিকাশ|নগদ|রকেট|mfs/i.test(String(s6.accountType || ''))) {
      const mfsNum = normDigits(s6.accountNumber || '').replace(/[^0-9]/g, '');
      if (!/^01[3-9]\d{8}$/.test(mfsNum)) {
        blockers.push({ step: 6, field: 'accountNumber', reason_bn: 'এমএফএস (বিকাশ/নগদ/রকেট) নম্বরটি অবশ্যই ১১ ডিজিটের বৈধ মোবাইল নম্বর হতে হবে।', fix_hint_bn: '১১ ডিজিটের MFS নম্বর দিন।' });
        score -= 12;
      }
    } else if (/ব্যাংক|bank/i.test(String(s6.accountType || ''))) {
      if (!String(s6.accountNumber || '').trim() || !String(s6.bankName || '').trim()) {
        warnings.push({ step: 6, field: 'accountNumber', reason_bn: 'ব্যাংক নাম বা হিসাব নম্বর খালি রয়েছে।' });
        score -= 8;
      }
    }
    if (context?.mediaFlags) {
      const mf = context.mediaFlags;
      const missingMedia = [!mf.photo && 'আবেদনকারীর ছবি', !mf.signature && 'স্বাক্ষর', !mf.house && 'বাড়ির ছবি'].filter(Boolean);
      if (missingMedia.length) {
        warnings.push({ step: 3, field: 'media', reason_bn: `ধাপ ৩-এ ${missingMedia.join(', ')} সংযুক্ত নেই — পোর্টালে সাবমিটের আগে অবশ্যই লাগবে।` });
        score -= (mf.photo ? 4 : 10);
      }
    }
    const rawStep = context?.step ?? context?.activeStep ?? context?.page ?? null;
    const targetStep = (rawStep !== null && rawStep !== undefined && rawStep !== '' && rawStep !== 'all' && Number.isInteger(Number(rawStep)) && Number(rawStep) >= 1 && Number(rawStep) <= 11)
      ? Number(rawStep)
      : null;
    const stepFixKeyMap = {
      1: ['step1'], 2: ['step2'], 3: [], 4: ['step4'], 5: ['step5'], 6: ['step6'],
      7: ['step7_nominee'], 8: ['step8_eligibility'], 9: ['step9_members'], 10: ['step10_money'], 11: ['step11']
    };
    const scopedBlockers = targetStep ? blockers.filter((b) => Number(b.step) === targetStep) : blockers;
    const scopedWarnings = targetStep ? warnings.filter((w) => Number(w.step) === targetStep) : warnings;
    const scopedAutoFixes = targetStep
      ? Object.fromEntries((stepFixKeyMap[targetStep] || []).filter((k) => autoFixes[k] !== undefined).map((k) => [k, autoFixes[k]]))
      : autoFixes;
    const scopedScore = targetStep
      ? Math.max(0, Math.min(100, 100 - (scopedBlockers.length * 18) - (scopedWarnings.length * 5)))
      : Math.max(0, Math.min(100, score));

    const geminiKey = String(context?.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
    const deepseekKey = String(context?.deepseekApiKey || process.env.DEEPSEEK_API_KEY || '').trim();
    const houseImage = (!targetStep || targetStep === 3 || targetStep === 8) ? String(context?.houseImage || context?.house_image || '') : '';
    let aiResult = null;
    let wallVision = null;
    const parseSrvAiJson = (rawText) => {
      const cleaned = String(rawText || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      const match = cleaned.match(/\{[\s\S]*\}/);
      return match ? JSON.parse(match[0]) : null;
    };
    const [aiOut, visionOut] = await Promise.all([
      (async () => {
        if (!geminiKey && !deepseekKey) return null;
        const prefProvider = String(context?.aiProvider || 'economy').toLowerCase();
        const prefDsModel = /deepseek-chat/i.test(String(context?.deepseekModel || '')) ? 'deepseek-chat' : 'deepseek-flash';
        const stepLabels = { 1: 'প্রাথমিক যাচাইকরণ', 2: 'ব্যক্তিগত তথ্য', 3: 'ছবি ও স্বাক্ষর', 4: 'ঠিকানা', 5: 'সদস্য সংখ্যা', 6: 'ব্যাংক/এমএফএস', 7: 'নমিনী', 8: 'যোগ্যতা ও বাড়ির তথ্য', 9: 'সদস্য তালিকা', 10: 'অর্থ ব্যবহার', 11: 'এন্ট্রি ও সম্মতি' };
        const scopeInstr = targetStep ? `STRICT PAGE SCOPE: Supervise ONLY Step ${targetStep} (${stepLabels[targetStep] || ''}).` : '';
        const migratedInstr = context?.isMigrated ? 'PORTAL MODE: Migrated Application Update (হালনাগাদ) — Step 0, Step 7 Nominee, and Step 11 Entry User are portal-managed.' : '';
        const sysP = [
          'You are an expert Bangladesh DSS Family Card Data Consistency Supervisor AI.',
          'Catch DATA ERRORS and INCONSISTENCIES only (never judge poverty eligibility).',
          ...(migratedInstr ? [migratedInstr] : []),
          ...(scopeInstr ? [scopeInstr] : []),
          'Return ONLY valid JSON: { "approval_score": number(0-100), "risk_level": "low"|"medium"|"high"|"critical", "summary_bn": "short Bangla summary", "extra_warnings": [{"step": number, "reason_bn": "..."}] }'
        ].join('\n');
        const usrM = JSON.stringify({ step: targetStep, applicant: s1, personal: { marital: s2.maritalStatus, religion: s2.religion }, counts: s5, eligibility: s8, memberCount: s9.length, money: s10 });
        const runDs = async () => {
          if (!deepseekKey) return null;
          const dsBase = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
          for (const model of (prefDsModel === 'deepseek-chat' ? ['deepseek-chat', 'deepseek-flash'] : ['deepseek-flash', 'deepseek-chat'])) {
            const c = new AbortController();
            const tm = setTimeout(() => c.abort(), 4500);
            try {
              const r = await fetch(`${dsBase}/chat/completions`, {
                method: 'POST', signal: c.signal,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${deepseekKey}` },
                body: JSON.stringify({ model, temperature: 0.1, max_tokens: 450, thinking: { type: 'disabled' }, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: sysP }, { role: 'user', content: usrM }] })
              });
              if (r.ok) {
                const d = await r.json();
                const parsed = parseSrvAiJson(d?.choices?.[0]?.message?.content || d?.choices?.[0]?.message?.reasoning_content || '');
                if (parsed && typeof parsed === 'object') return { ...parsed, model_used: model };
              }
            } catch (_) {
            } finally { clearTimeout(tm); }
          }
          return null;
        };
        const runGem = async () => {
          if (!geminiKey) return null;
          for (const model of ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it', 'gemini-3-flash-preview']) {
            const c = new AbortController();
            const tm = setTimeout(() => c.abort(), 5000);
            try {
              const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
                body: JSON.stringify({ systemInstruction: { parts: [{ text: sysP }] }, contents: [{ role: 'user', parts: [{ text: usrM }] }], generationConfig: { maxOutputTokens: 450, responseMimeType: 'application/json' } })
              });
              if (r.ok) {
                const d = await r.json();
                const txt = (d?.candidates?.[0]?.content?.parts || []).filter(p => !p?.thought).map(p => p?.text || '').join('') || '';
                const parsed = parseSrvAiJson(txt);
                if (parsed && typeof parsed === 'object') return { ...parsed, model_used: model };
              }
            } catch (_) {
            } finally { clearTimeout(tm); }
          }
          return null;
        };
        return (prefProvider === 'gemini' || prefProvider === 'gemini_lite' || prefProvider === 'gemini_free')
          ? ((await runGem()) || (await runDs()))
          : ((await runDs()) || (await runGem()));
      })(),
      (async () => {
        if (!geminiKey || !houseImage || houseImage.length > 2500000) return null;
        const m = houseImage.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
        if (!m) return null;
        for (const model of ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it', 'gemini-3-flash-preview']) {
          const c = new AbortController();
          const tm = setTimeout(() => c.abort(), 5000);
          try {
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
              method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
              body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: 'Inspect this house photo and identify exterior WALL material. Reply ONLY JSON: {"wall_material":"ইট/সিমেন্ট"|"টিন/কাঠ"|"মাটি/বাঁশ/ছন","confidence":"high"|"medium"|"low"}' }, { inline_data: { mime_type: m[1], data: m[2] } }] }],
                generationConfig: { maxOutputTokens: 120, responseMimeType: 'application/json' }
              })
            });
            if (!r.ok) continue;
            const d = await r.json();
            const parsed = parseSrvAiJson(d?.candidates?.[0]?.content?.parts?.[0]?.text || '');
            if (parsed?.wall_material) return { detected_wall_material: parsed.wall_material, confidence: parsed.confidence || 'medium' };
          } catch (_) {
          } finally { clearTimeout(tm); }
        }
        return null;
      })()
    ]);
    aiResult = aiOut;
    wallVision = visionOut;
    const finalWarnings = [...scopedWarnings];
    const finalAutoFixes = { ...scopedAutoFixes };
    if (wallVision?.detected_wall_material && (!targetStep || targetStep === 8 || targetStep === 3)) {
      const curW = wall.trim();
      const detW = String(wallVision.detected_wall_material).trim();
      if (!curW || (curW !== detW && !curW.includes(detW.split('/')[0]))) {
        if (!targetStep || targetStep === 8) {
          finalAutoFixes.step8_eligibility = { ...(finalAutoFixes.step8_eligibility || {}), wallMaterial: detW, wall_material: detW };
        }
        finalWarnings.unshift({ step: targetStep === 3 ? 3 : 8, field: 'wallMaterial', reason_bn: `ঘরের ছবি স্ক্যান করে দেয়াল "${detW}" পাওয়া গেছে (ফর্মে "${curW || 'খালি'}") — অটো-ফিক্স দিয়ে আপডেট করুন।` });
      }
    }
    if (aiResult && Array.isArray(aiResult.extra_warnings)) {
      for (const w of aiResult.extra_warnings.slice(0, 4)) {
        const wStep = Number(w?.step) || targetStep || 8;
        if (targetStep && wStep !== targetStep) continue;
        if (w?.reason_bn && !finalWarnings.some((x) => x.reason_bn === w.reason_bn)) {
          finalWarnings.push({ step: wStep, field: 'ai_review', reason_bn: String(w.reason_bn) });
        }
      }
    }
    const blended = (aiResult && Number.isFinite(Number(aiResult.approval_score)))
      ? Math.round((scopedScore * 0.65) + (Math.max(0, Math.min(100, Number(aiResult.approval_score))) * 0.35))
      : scopedScore;
    const clampedScore = scopedBlockers.length > 0 ? Math.min(scopedScore, blended) : blended;
    const risk_level = scopedBlockers.length > 0 ? 'critical' : (clampedScore < 60 ? 'high' : (clampedScore < 85 ? 'medium' : 'low'));
    const stepPrefix = targetStep ? `ধাপ ${targetStep}: ` : '';
    res.json({
      success: true,
      approval_score: clampedScore,
      risk_level,
      summary_bn: (aiResult && aiResult.summary_bn) || (scopedBlockers.length
        ? `${stepPrefix}${scopedBlockers.length}টি জরুরি ত্রুটি সংশোধন করলে ${targetStep ? 'এই ধাপ' : 'আবেদনটি সাবমিটের জন্য'} প্রস্তুত হবে।`
        : (finalWarnings.length ? `${stepPrefix}ব্লকার নেই, তবে সতর্কতাগুলো যাচাই করুন।` : `${targetStep ? `ধাপ ${targetStep}-এর সব তথ্য সামঞ্জস্যপূর্ণ ও প্রস্তুত।` : 'ধাপ ১–১১ অনুযায়ী সব তথ্য সামঞ্জস্যপূর্ণ ও প্রস্তুত।'}`)),
      blockers: scopedBlockers,
      warnings: finalWarnings,
      auto_fixes: finalAutoFixes,
      detected_wall_material: wallVision?.detected_wall_material || null,
      scoped_step: targetStep,
      model_used: (aiResult && aiResult.model_used) || 'deterministic-consistency-v3',
      context_mode: context?.mode || 'default'
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err?.message || 'Supervisor review failed' });
  }
});

const SERVER_ERROR_LOGS = [];
app.post('/api/error-logs', async (req, res) => {
  try {
    const entry = {
      id: `srv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      source: String(req.body?.source || 'client').slice(0, 60),
      level: String(req.body?.level || 'error').slice(0, 20),
      stage: String(req.body?.stage || 'general').slice(0, 60),
      message: String(req.body?.message || '').slice(0, 800),
      detail: String(req.body?.detail || '').slice(0, 1500),
      model: String(req.body?.model || '').slice(0, 80),
      ts: Date.now(),
      createdAt: new Date().toISOString()
    };
    SERVER_ERROR_LOGS.unshift(entry);
    if (SERVER_ERROR_LOGS.length > 60) SERVER_ERROR_LOGS.length = 60;
    const store = loadServerStore();
    store.errorLogs = [entry, ...(Array.isArray(store.errorLogs) ? store.errorLogs.filter((x) => x && x.id !== entry.id) : [])].slice(0, 200);
    saveServerStore();
    res.json({ success: true, entry });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/error-logs', async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const store = loadServerStore();
    const mergedMap = new Map();
    for (const item of [...SERVER_ERROR_LOGS, ...(Array.isArray(store.errorLogs) ? store.errorLogs : [])]) {
      if (item && item.id && !mergedMap.has(item.id)) mergedMap.set(item.id, item);
    }
    const logs = Array.from(mergedMap.values()).sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, limit);
    res.json({ success: true, logs });
  } catch (err) {
    res.json({ success: true, logs: SERVER_ERROR_LOGS });
  }
});

// --- Cross-Device Room Messaging & Data Sharing Store ---
const roomMessagesStore = new Map();
const roomClearedAtStore = new Map();
const roomCloudSyncedAtStore = new Map();
const MAX_ROOM_MESSAGES = 100;

function utf8ByteLength(str) {
  const s = String(str || '');
  return typeof Buffer !== 'undefined' ? Buffer.byteLength(s, 'utf8') : new TextEncoder().encode(s).length;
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

function normalizeRoomCode(room) {
  const clean = String(room || 'FC-101').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
  return clean || 'FC-101';
}

function makeRoomMsgId(ts = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 7);
  return `m_${String(ts).padStart(14, '0')}_${rand}`;
}

const SERVER_SILENT_SIGNAL_TYPES = new Set([
  'survey_house_saved',
  'survey_timer_ended',
  'application_queued',
  'application_status',
  'collector_access'
]);

const roomMetaVersionStore = new Map();
const sseClientsByRoom = new Map();

function getOrCreateServerRoomMeta(room) {
  const cleanRoom = normalizeRoomCode(room);
  let rec = roomMetaVersionStore.get(cleanRoom);
  if (!rec) {
    const store = loadServerStore();
    const sm = store.rooms?.[cleanRoom]?.meta || {};
    rec = {
      room: cleanRoom,
      last_msg_id: String(sm.last_msg_id || ''),
      last_msg_ts: Number(sm.last_msg_ts || 0),
      last_sender: String(sm.last_sender || ''),
      last_preview: String(sm.last_preview || ''),
      cleared_at_ms: Number(roomClearedAtStore.get(cleanRoom) || sm.cleared_at_ms || 0),
      sync_seq: Number(sm.sync_seq || 0),
      chat_ver: Number(sm.chat_ver || 0),
      apps_ver: Number(sm.apps_ver || 0),
      houses_ver: Number(sm.houses_ver || 0),
      timers_ver: Number(sm.timers_ver || 0),
      collectors_ver: Number(sm.collectors_ver || 0)
    };
    roomMetaVersionStore.set(cleanRoom, rec);
  }
  return rec;
}

function bumpServerRoomVersion(roomCode, patch = {}, newMsg = null) {
  const cleanRoom = normalizeRoomCode(roomCode || 'FC-101');
  const now = Date.now();
  const cur = getOrCreateServerRoomMeta(cleanRoom);
  const next = {
    ...cur,
    ...patch,
    room: cleanRoom,
    cleared_at_ms: Number(patch.cleared_at_ms ?? roomClearedAtStore.get(cleanRoom) ?? cur.cleared_at_ms ?? 0),
    sync_seq: (Number(cur.sync_seq) || 0) + 1
  };
  roomMetaVersionStore.set(cleanRoom, next);
  notifyServerSseRoom(cleanRoom, newMsg ? [newMsg] : [], now);
  return next;
}

function notifyServerSseRoom(roomCode, deltaMsgs = [], nowMs = Date.now()) {
  const cleanRoom = normalizeRoomCode(roomCode || 'FC-101');
  const clients = sseClientsByRoom.get(cleanRoom);
  if (!clients || clients.size === 0) return;
  const meta = getOrCreateServerRoomMeta(cleanRoom);
  const peers = getActiveRoomPeers(cleanRoom, nowMs);
  const cursorId = (deltaMsgs.length ? deltaMsgs[deltaMsgs.length - 1].ts : meta.last_msg_ts) || nowMs;
  const payload = JSON.stringify({
    success: true,
    room: cleanRoom,
    meta,
    peers,
    messages: deltaMsgs,
    serverTime: nowMs
  });
  const frame = `id: ${cursorId}\nevent: sync\ndata: ${payload}\n\n`;
  for (const clientRes of Array.from(clients)) {
    try {
      clientRes.write(frame);
    } catch (_) {
      clients.delete(clientRes);
    }
  }
}

function compactServerRoomMessages(list = [], maxChat = 100, maxSignals = 40) {
  const sorted = (Array.isArray(list) ? list : [])
    .filter((m) => m && m.id)
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
  const chat = [];
  const sigs = [];
  for (const m of sorted) {
    if (SERVER_SILENT_SIGNAL_TYPES.has(m.type)) sigs.push(m);
    else chat.push(m);
  }
  return [...chat.slice(-maxChat), ...sigs.slice(-maxSignals)]
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
}

function normalizeRoomMessage(raw = {}, fallbackRoom = 'FC-101', opts = {}) {
  const nowMs = Number(opts.authoritativeTs) > 0 ? Number(opts.authoritativeTs) : Date.now();
  const rawTs = Number(raw.ts) > 0 ? Number(raw.ts) : nowMs;
  const ts = opts.useServerTs ? nowMs : rawTs;
  const room = normalizeRoomCode(raw.room || fallbackRoom);
  const type = ['text', 'nid_data', 'summary', 'system', 'survey_house_saved', 'survey_timer_ended', 'application_queued', 'application_status', 'collector_access'].includes(raw.type) ? raw.type : 'text';
  const id = String(raw.id || makeRoomMsgId(ts)).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || makeRoomMsgId(ts);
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

function appendRoomMessageInMemory(rawMsg, fallbackRoom = 'FC-101') {
  const msg = normalizeRoomMessage(rawMsg, fallbackRoom);
  // Cap active rooms in memory to 200 (evict oldest room) to prevent unconstrained RAM exhaustion
  if (!roomMessagesStore.has(msg.room) && roomMessagesStore.size >= 200) {
    const oldestRoom = roomMessagesStore.keys().next().value;
    if (oldestRoom) roomMessagesStore.delete(oldestRoom);
  }
  const list = roomMessagesStore.get(msg.room) || [];
  if (!list.some((m) => m.id === msg.id)) {
    list.push(msg);
    const compacted = compactServerRoomMessages(list, MAX_ROOM_MESSAGES, 40);
    roomMessagesStore.set(msg.room, compacted);
  }
  return msg;
}

async function saveRoomMessageToStore(msg) {
  try {
    const store = loadServerStore();
    const roomRec = store.rooms[msg.room] && typeof store.rooms[msg.room] === 'object'
      ? store.rooms[msg.room]
      : { meta: { room: msg.room, last_msg_id: '', cleared_at_ms: 0 }, messages: [] };
    if (!Array.isArray(roomRec.messages)) roomRec.messages = [];
    if (!roomRec.messages.some((m) => m && m.id === msg.id)) {
      roomRec.messages.push(msg);
      roomRec.messages = compactServerRoomMessages(roomRec.messages, MAX_ROOM_MESSAGES, 40);
    }
    const preview = (msg.text || (msg.type === 'nid_data' ? (msg.payload?.name_bn || msg.payload?.doc_number || 'NID ডেটা') : 'বার্তা')).slice(0, 120);
    const verPatch = {
      last_msg_id: msg.id,
      last_msg_ts: Math.max(Number(msg.ts) || Date.now(), Number(roomRec.meta?.last_msg_ts || 0)),
      last_sender: msg.senderName || '',
      last_preview: preview
    };
    if (msg.type === 'application_queued' || msg.type === 'application_status' || msg.type === 'collector_access') verPatch.apps_ver = msg.ts;
    if (msg.type === 'survey_house_saved' || msg.type === 'application_queued' || msg.type === 'application_status') verPatch.houses_ver = msg.ts;
    if (msg.type === 'survey_timer_ended') verPatch.timers_ver = msg.ts;
    if (msg.type === 'collector_access') verPatch.collectors_ver = msg.ts;
    if (!SERVER_SILENT_SIGNAL_TYPES.has(msg.type)) verPatch.chat_ver = msg.ts;
    const liveMeta = bumpServerRoomVersion(msg.room, verPatch, msg);
    roomRec.meta = {
      ...(roomRec.meta || {}),
      ...liveMeta,
      updated_at: new Date().toISOString()
    };
    store.rooms[msg.room] = roomRec;
    saveServerStore();
  } catch (e) {
    console.warn('[LocalStore Room Sync notice]:', e.message);
  }
}

async function saveRoomClearedAtToStore(room, clearedAt = Date.now()) {
  try {
    const store = loadServerStore();
    const roomRec = store.rooms[room] && typeof store.rooms[room] === 'object'
      ? store.rooms[room]
      : { meta: {}, messages: [] };
    roomRec.meta = {
      ...(roomRec.meta || {}),
      room,
      last_msg_id: '',
      cleared_at_ms: clearedAt,
      updated_at: new Date(clearedAt).toISOString()
    };
    roomRec.messages = [];
    store.rooms[room] = roomRec;
    saveServerStore();
  } catch (e) {
    console.warn('[LocalStore Room Clear notice]:', e.message);
  }
}

const roomPeersStore = new Map();

function touchRoomPeer(room, peerId, peerName = '', peerClient = '') {
  const cleanId = String(peerId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  if (!cleanId) return getActiveRoomPeers(room);
  const now = Date.now();
  let map = roomPeersStore.get(room);
  if (!map) {
    map = new Map();
    roomPeersStore.set(room, map);
  }
  map.set(cleanId, {
    id: cleanId,
    name: String(peerName || 'ডিভাইস').slice(0, 50),
    client: String(peerClient || 'web').slice(0, 24),
    seenAt: now
  });
  return getActiveRoomPeers(room, now);
}

function getActiveRoomPeers(room, nowMs = Date.now()) {
  const map = roomPeersStore.get(room);
  if (!map) return [];
  const out = [];
  for (const [id, p] of map.entries()) {
    if (nowMs - p.seenAt <= 45000) out.push(p);
    else map.delete(id);
  }
  return out.sort((a, b) => b.seenAt - a.seenAt);
}

async function loadStoredRoomMessages(room) {
  const store = loadServerStore();
  const roomRec = store.rooms?.[room];
  if (!roomRec || typeof roomRec !== 'object') return [];
  const clearedAtMs = Number(roomRec.meta?.cleared_at_ms || 0);
  const msgs = Array.isArray(roomRec.messages) ? roomRec.messages : [];
  return msgs
    .map((m) => normalizeRoomMessage(m, room))
    .filter((m) => !(clearedAtMs > 0 && m.ts <= clearedAtMs))
    .sort((a, b) => a.ts - b.ts);
}

app.get('/api/events', async (req, res) => {
  const room = normalizeRoomCode(req.query.room);
  const lastEventHdr = Number(req.headers['last-event-id'] || 0);
  const since = Math.max(Number(req.query.since || 0), Number.isFinite(lastEventHdr) ? lastEventHdr : 0);
  const onceOnly = req.query.once === '1';
  const nowMs = Date.now();

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, no-transform, must-revalidate');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const peers = req.query.peerId
    ? touchRoomPeer(room, req.query.peerId, req.query.peerName, req.query.peerClient)
    : getActiveRoomPeers(room, nowMs);

  let memList = roomMessagesStore.get(room) || [];
  if (memList.length === 0) {
    const storedList = await loadStoredRoomMessages(room).catch(() => []);
    storedList.forEach((m) => appendRoomMessageInMemory(m, room));
    memList = roomMessagesStore.get(room) || [];
  }
  const meta = getOrCreateServerRoomMeta(room);
  const clearedAtMs = Math.max(roomClearedAtStore.get(room) || 0, Number(meta.cleared_at_ms || 0));
  const lastMsg = memList.length ? memList[memList.length - 1] : null;
  if (lastMsg && !meta.last_msg_id) {
    meta.last_msg_id = lastMsg.id;
    meta.last_msg_ts = lastMsg.ts;
  }
  const deltaMsgs = memList.filter((m) => m.ts > clearedAtMs && (since <= 0 || m.ts > since));
  const cursorId = (deltaMsgs.length ? deltaMsgs[deltaMsgs.length - 1].ts : meta.last_msg_ts) || nowMs;

  res.write('retry: 1500\n\n');
  res.write(`id: ${cursorId}\nevent: sync\ndata: ${JSON.stringify({ success: true, room, meta, peers, messages: deltaMsgs, serverTime: nowMs })}\n\n`);

  if (onceOnly) {
    res.end();
    return;
  }

  let roomSet = sseClientsByRoom.get(room);
  if (!roomSet) {
    roomSet = new Set();
    sseClientsByRoom.set(room, roomSet);
  }
  roomSet.add(res);

  const keepAliveTimer = setInterval(() => {
    try {
      if (req.query.peerId) touchRoomPeer(room, req.query.peerId, req.query.peerName, req.query.peerClient);
      res.write(`: keepalive ${Date.now()}\n\n`);
    } catch (_) {
      clearInterval(keepAliveTimer);
      roomSet.delete(res);
    }
  }, 12000);

  req.on('close', () => {
    clearInterval(keepAliveTimer);
    roomSet.delete(res);
  });
});

app.get(['/api/room-messages', '/api/rooms/:room/messages'], async (req, res) => {
  try {
    const room = normalizeRoomCode(req.params.room || req.query.room);
    const since = Number(req.query.since || 0);
    const metaOnly = req.query.metaOnly === '1';
    const nowMs = Date.now();
    const peers = req.query.peerId
      ? touchRoomPeer(room, req.query.peerId, req.query.peerName, req.query.peerClient)
      : getActiveRoomPeers(room);
    let memList = roomMessagesStore.get(room) || [];
    const lastSyncAt = roomCloudSyncedAtStore.get(room) || 0;
    if (memList.length === 0 || nowMs - lastSyncAt > 2500) {
      const store = loadServerStore();
      const storedCleared = Number(store.rooms?.[room]?.meta?.cleared_at_ms || 0);
      const localCleared = roomClearedAtStore.get(room) || 0;
      if (storedCleared > localCleared) {
        roomClearedAtStore.set(room, storedCleared);
        memList = memList.filter((m) => m.ts > storedCleared);
        roomMessagesStore.set(room, memList);
      }
      if (!metaOnly || memList.length === 0) {
        const storedList = await loadStoredRoomMessages(room);
        const effectiveCleared = roomClearedAtStore.get(room) || 0;
        storedList.filter((m) => m.ts > effectiveCleared).forEach((m) => appendRoomMessageInMemory(m, room));
        memList = (roomMessagesStore.get(room) || []).filter((m) => m.ts > effectiveCleared);
        roomMessagesStore.set(room, memList);
      }
      roomCloudSyncedAtStore.set(room, nowMs);
    }
    const clearedAtMs = roomClearedAtStore.get(room) || 0;
    memList = memList.filter((m) => m.ts > clearedAtMs);
    const lastMsg = memList.length ? memList[memList.length - 1] : null;
    const verMeta = getOrCreateServerRoomMeta(room);
    const meta = {
      ...verMeta,
      room,
      last_msg_id: lastMsg ? lastMsg.id : (verMeta.last_msg_id || ''),
      last_msg_ts: lastMsg ? lastMsg.ts : Number(verMeta.last_msg_ts || 0),
      cleared_at_ms: clearedAtMs
    };
    if (metaOnly) {
      return res.json({ success: true, room, meta, peers, serverTime: nowMs });
    }
    const filtered = since > 0 ? memList.filter((m) => m.ts > since) : memList;
    res.json({ success: true, room, meta, peers, messages: filtered, serverTime: nowMs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post(['/api/room-messages', '/api/rooms/:room/messages'], async (req, res) => {
  try {
    const room = normalizeRoomCode(req.params.room || req.body?.room);
    const nowMs = Date.now();
    const peers = req.body?.peerId
      ? touchRoomPeer(room, req.body.peerId, req.body.peerName || req.body.senderName, req.body.peerClient || req.body.senderClient)
      : getActiveRoomPeers(room);
    if (req.body?.type === 'presence' || req.body?.presenceOnly) {
      const memList = (roomMessagesStore.get(room) || []).filter((m) => m.ts > (roomClearedAtStore.get(room) || 0));
      const lastMsg = memList.length ? memList[memList.length - 1] : null;
      return res.json({
        success: true,
        room,
        presence: true,
        meta: { room, last_msg_id: lastMsg ? lastMsg.id : '', cleared_at_ms: roomClearedAtStore.get(room) || 0 },
        peers,
        serverTime: nowMs
      });
    }
    const msg = appendRoomMessageInMemory(normalizeRoomMessage(req.body || {}, room, { useServerTs: true, authoritativeTs: nowMs }), room);
    io.to(room).emit('room-message', msg);
    await saveRoomMessageToStore(msg);
    res.json({ success: true, room, peers, message: msg, serverTime: nowMs });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.delete(['/api/room-messages', '/api/rooms/:room/messages'], async (req, res) => {
  try {
    if (!req.authIsAdmin && req.authMethod !== 'collector_token' && req.authMethod !== 'local_dev') {
      return res.status(403).json({ success: false, error: 'রুমের চ্যাট মুছতে কোঅর্ডিনেটর বা অ্যাডমিন অনুমতি প্রয়োজন।' });
    }
    const room = normalizeRoomCode(req.params.room || req.query.room || req.body?.room);
    const clearedAt = Date.now();
    roomClearedAtStore.set(room, clearedAt);
    roomMessagesStore.set(room, []);
    roomCloudSyncedAtStore.set(room, clearedAt);
    io.to(room).emit('room-cleared', { room, ts: clearedAt });
    await saveRoomClearedAtToStore(room, clearedAt);
    bumpServerRoomVersion(room, { last_msg_id: '', last_msg_ts: clearedAt, chat_ver: clearedAt, cleared_at_ms: clearedAt });
    res.json({ success: true, room, clearedAt, serverTime: clearedAt });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Survey Duration Timer Persistence (Local JSON Store + In-Memory Cache)
const surveyTimerStore = [];

function formatSurveyDurationShort(totalSec = 0) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(rem)}`;
  return `${pad(mins)}:${pad(rem)}`;
}

function normalizeSurveyTimerPayload(raw = {}) {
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

  const cleanId = (val, maxLen = 100) => String(val || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, maxLen);
  const sessionId = cleanId(raw.sessionId || raw.session_id || `srv_${startedAtMs}_${Math.random().toString(36).slice(2, 7)}`, 96);
  const familyId = cleanId(normalizeDigits(raw.familyId || raw.family_id || ''), 64);
  const docId = cleanId(normalizeDigits(raw.docId || raw.doc_id || familyId || ''), 96);
  const statusRaw = String(raw.status || raw.timerStatus || raw.survey_timer_status || 'ended').toLowerCase();
  const status = ['running', 'ended', 'completed'].includes(statusRaw) ? statusRaw : 'ended';

  return {
    sessionId,
    familyId,
    docId,
    applicantName: String(raw.applicantName || raw.applicant_name || '').trim().slice(0, 120),
    docType: String(raw.docType || raw.doc_type || '').trim().slice(0, 40),
    source: String(raw.source || 'web').trim().slice(0, 40),
    roomCode: raw.roomCode || raw.room_code ? normalizeRoomCode(raw.roomCode || raw.room_code) : '',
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
    durationLabel: String(raw.durationLabel || raw.duration_label || formatSurveyDurationShort(durationSec)).trim().slice(0, 40)
  };
}

async function syncSurveyTimerToStore(entry, opts = {}) {
  try {
    const store = loadServerStore();
    if (!Array.isArray(store.timers)) store.timers = [];
    const tIdx = store.timers.findIndex((t) => t && t.sessionId === entry.sessionId);
    if (tIdx !== -1) store.timers[tIdx] = entry;
    else store.timers.unshift(entry);
    store.timers.sort((a, b) => (b.endedAtMs || 0) - (a.endedAtMs || 0));
    if (store.timers.length > 500) store.timers.length = 500;

    const targetDocIds = opts.skipDocPatch ? [] : Array.from(new Set([entry.familyId, entry.docId].filter((id) => id && id !== 'SURVEY_TIMERS')));
    for (const targetId of targetDocIds) {
      const meta = {
        survey_session_id: entry.sessionId,
        survey_started_at: entry.startedAt,
        survey_ended_at: entry.endedAt,
        survey_duration_sec: entry.durationSec,
        survey_duration_label: entry.durationLabel,
        survey_timer_status: entry.status
      };
      if (store.cards[targetId]) store.cards[targetId] = { ...store.cards[targetId], ...meta };
      if (store.houses[targetId]) store.houses[targetId] = { ...store.houses[targetId], ...meta };
    }
    saveServerStore();
  } catch (e) {
    console.warn('[LocalStore Survey Timer Sync notice]:', e.message);
  }
}

async function fetchSurveyTimersFromStore(limit = 50, roomFilter = '') {
  try {
    const store = loadServerStore();
    const list = Array.isArray(store.timers) ? store.timers : [];
    const filtered = roomFilter
      ? list.filter((t) => !t.roomCode || normalizeRoomCode(t.roomCode) === roomFilter)
      : list;
    return filtered
      .slice()
      .sort((a, b) => (b.endedAtMs || 0) - (a.endedAtMs || 0))
      .slice(0, Math.min(200, Math.max(1, limit)));
  } catch (_) {
    return [];
  }
}

app.get('/api/survey-timer', async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 40));
    const roomFilter = req.query.room ? normalizeRoomCode(req.query.room) : '';
    const stored = await fetchSurveyTimersFromStore(limit, roomFilter);
    const mergedMap = new Map();
    for (const item of [...stored, ...surveyTimerStore]) {
      if (!item || !item.sessionId) continue;
      if (roomFilter && item.roomCode && item.roomCode !== roomFilter) continue;
      mergedMap.set(item.sessionId, item);
    }
    const timers = Array.from(mergedMap.values())
      .sort((a, b) => (b.endedAtMs || 0) - (a.endedAtMs || 0))
      .slice(0, limit);
    const completed = timers.filter((t) => t.status === 'ended' || t.status === 'completed');
    const totalSec = completed.reduce((acc, t) => acc + (Number(t.durationSec) || 0), 0);
    const stats = {
      count: completed.length,
      avgDurationSec: completed.length ? Math.round(totalSec / completed.length) : 0,
      minDurationSec: completed.length ? Math.min(...completed.map((t) => Number(t.durationSec) || 0)) : 0,
      maxDurationSec: completed.length ? Math.max(...completed.map((t) => Number(t.durationSec) || 0)) : 0
    };
    res.json({ success: true, timers, stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, timers: [] });
  }
});

app.post('/api/survey-timer', async (req, res) => {
  try {
    const entry = normalizeSurveyTimerPayload(req.body || {});
    const idx = surveyTimerStore.findIndex((t) => t.sessionId === entry.sessionId);
    if (idx !== -1) surveyTimerStore[idx] = entry;
    else {
      surveyTimerStore.unshift(entry);
      if (surveyTimerStore.length > 200) surveyTimerStore.length = 200;
    }
    await syncSurveyTimerToStore(entry, { skipDocPatch: Boolean(req.body?.skipDocPatch || req.body?.skip_doc_patch) });
    if (entry.roomCode) {
      io.to(entry.roomCode).emit('survey-timer-saved', entry);
      bumpServerRoomVersion(entry.roomCode, { timers_ver: Date.now() });
    }
    res.json({ success: true, entry });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

async function emitServerRoomSyncSignal(roomCode, type, text, payloadObj = {}, senderOpts = {}) {
  try {
    const now = Date.now();
    const room = normalizeRoomCode(roomCode || 'FC-101');
    const msg = appendRoomMessageInMemory(normalizeRoomMessage({
      room,
      type: type || 'application_status',
      text: String(text || '').slice(0, 1200),
      payload: payloadObj || {},
      senderName: senderOpts.senderName || 'সিস্টেম সিঙ্ক',
      senderClient: senderOpts.senderClient || 'server',
      senderId: senderOpts.senderId || 'server_sync',
      ts: now
    }, room, { useServerTs: true, authoritativeTs: now }), room);
    if (typeof io !== 'undefined' && io) io.to(room).emit('room-message', msg);
    await saveRoomMessageToStore(msg);
  } catch (err) {
    console.warn('[ServerRoomSignal] notice:', err?.message || err);
  }
}

async function mirrorServerStatusToHouseAndCard(appRec = {}, extra = {}) {
  try {
    if (!appRec || (!appRec.canonicalDocNumber && !appRec.govFamilyId && !appRec.appId)) return;
    const statusMap = {
      submitted: 'COMPLETED',
      needs_fix: 'INCOMPLETE_ACTIONABLE',
      in_progress: 'IN_PROGRESS',
      queued: 'INCOMPLETE_ACTIONABLE'
    };
    const houseStatus = statusMap[String(appRec.queueStatus || '')] || 'IN_PROGRESS';
    const nowIso = new Date().toISOString();
    const patch = {
      survey_status: houseStatus,
      updated_at: nowIso
    };
    if (appRec.govFamilyId) patch.family_id = String(appRec.govFamilyId).slice(0, 64);
    if (extra.fixNote) patch.notes = String(extra.fixNote).slice(0, 300);
    const candHouseIds = [];
    if (appRec.canonicalDocNumber) candHouseIds.push(`nid_${appRec.canonicalDocNumber}`);
    if (appRec.govFamilyId) candHouseIds.push(appRec.govFamilyId);
    if (appRec.appId && !candHouseIds.includes(appRec.appId)) candHouseIds.push(appRec.appId);
    const store = loadServerStore();
    let changed = false;
    for (const hId of Array.from(new Set(candHouseIds))) {
      if (store.houses[hId]) { store.houses[hId] = { ...store.houses[hId], ...patch, docId: hId }; changed = true; }
      if (store.cards[hId]) { store.cards[hId] = { ...store.cards[hId], ...patch, docId: hId }; changed = true; }
    }
    if (changed) saveServerStore();
  } catch (err) {
    console.warn('[ServerStatusMirror] notice:', err?.message || err);
  }
}

const SERVER_COMPACT_STRIP_KEYS = new Set([
  'latest_backup_json', 'backup_json', 'payload_json', 'payload', 'media', 'latestBackup',
  'applicant_photo_url', 'house_photo_url', 'signature_url',
  'photo_data', 'house_data', 'signature_data', 'nid_front_data', 'nid_back_data',
  'photoData', 'houseData', 'signatureData', 'nidFrontData', 'nidBackData',
  'docPhotoData', 'imageBase64'
]);

function compactServerSummaryEntry(docId, obj = {}) {
  const out = {};
  let detectedPhoto = Boolean(obj && (obj.has_photos || obj.hasPhotos));
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    if (k === 'applicant_photo_url' || k === 'house_photo_url' || k === 'signature_url' || k === 'photo_data' || k === 'photoData') {
      if (typeof v === 'string' && v.trim().length > 10) detectedPhoto = true;
      continue;
    }
    if (SERVER_COMPACT_STRIP_KEYS.has(k)) continue;
    if (typeof v === 'string' && (v.startsWith('data:') || (v.length > 4096 && /^[A-Za-z0-9+/=\s]+$/.test(v.slice(0, 256))))) {
      continue;
    }
    out[k] = v;
  }
  if (detectedPhoto && out.has_photos === undefined) out.has_photos = true;
  out.docId = String(obj?.docId || docId || out.family_id || out.nid_number || '');
  return out;
}

app.get(['/api/cards', '/api/sync-card'], async (req, res) => {
  try {
    const rawId = normalizeDigits(req.query.id || req.query.fid || '').replace(/[^0-9A-Za-z_-]/g, '');
    const rawNid = normalizeDigits(req.query.nid || '').replace(/[^0-9]/g, '');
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
      const listRoomRaw = req.query.room;
      const isListMode = Boolean(listRoomRaw) || req.query.list === '1';
      if (isListMode) {
        const roomFilter = listRoomRaw ? normalizeRoomCode(listRoomRaw) : '';
        const limit = Math.min(300, Math.max(1, parseInt(req.query.limit, 10) || 150));
        const store = loadServerStore();
        let cards = Object.entries(store.cards || {}).map(([id, c]) => compactServerSummaryEntry(id, c));
        if (roomFilter) cards = cards.filter((c) => !c.room_code || normalizeRoomCode(c.room_code) === roomFilter);
        return res.json({ success: true, ...(roomFilter ? { room: roomFilter } : {}), cards: cards.slice(0, limit) });
      }
      return res.status(400).json({ success: false, error: 'id, fid বা nid প্যারামিটার দিন।' });
    }
    const store = loadServerStore();
    for (const cand of candIds) {
      const rec = store.cards[cand];
      if (rec && typeof rec === 'object') {
        const parsed = { ...rec, docId: rec.docId || cand };
        let latestBackup = null;
        if (parsed.latest_backup_json) {
          try { latestBackup = JSON.parse(parsed.latest_backup_json); } catch (_) { latestBackup = null; }
        }
        return res.json({ success: true, found: true, docId: cand, card: parsed, latestBackup });
      }
    }
    res.status(404).json({ success: false, found: false, error: 'কার্ড/ব্যাকআপ পাওয়া যায়নি।' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function handleCardsWriteRoute(req, res) {
  try {
    const body = req.body || {};
    const rawFid = normalizeDigits(body.fid || body.familyId || body.docId || body.data?.family_id || body.backup?.familyId || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
    const rawNid = normalizeDigits(body.nid || body.data?.nid_number || body.data?.birth_reg_no || body.data?.doc_number || body.backup?.nid || body.backup?.step1?.docNumber || '').replace(/[^0-9]/g, '').slice(0, 24);
    const docId = rawFid || (rawNid ? `nid_${rawNid}` : '');
    if (!docId) return res.status(400).json({ success: false, error: 'docId/familyId বা nid প্রয়োজন।' });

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
        setStr('doc_type', d.doc_type || 'nid', 32);
        setStr('family_id', rawFid || d.family_id || docId, 64);
        setStr('nid_number', d.nid_number || '', 32);
        setStr('birth_reg_no', d.birth_reg_no || '', 32);
        setStr('name_bn', d.name_bn || '', 150);
        setStr('name_en', d.name_en || '', 150);
        setStr('dob', d.dob || '', 32);
        setStr('gender', d.gender || '', 32);
        setStr('father_name_bn', d.father_name_bn || '', 150);
        setStr('father_name_en', d.father_name_en || '', 150);
        setStr('mother_name_bn', d.mother_name_bn || '', 150);
        setStr('mother_name_en', d.mother_name_en || '', 150);
        setStr('spouse_name_bn', d.spouse_name_bn || '', 150);
        setStr('spouse_name_en', d.spouse_name_en || '', 150);
        setStr('marital_status', d.marital_status || '', 40);
        setStr('religion', d.religion || '', 40);
        setStr('mobile_number', d.mobile_number || '', 24);
        setStr('ocr_model_used', d.ocr_model_used || '', 80);
        if (Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lng)) && !(Number(body.lat) === 0 && Number(body.lng) === 0)) {
          fields.lat = { doubleValue: Number(body.lat) };
          fields.lng = { doubleValue: Number(body.lng) };
          fields.accuracy = { integerValue: String(Math.max(1, Math.round(Number(body.accuracy) || 10))) };
          setStr('plus_code', body.plusCode || '', 32);
          fields.geo_recorded_at = { timestampValue: new Date(body.geoRecordedAt || Date.now()).toISOString() };
        }
      }
    }
    const store = loadServerStore();
    const plainFields = flattenFieldMapToPlain(fields);
    plainFields.docId = docId;
    store.cards[docId] = { ...(store.cards[docId] || {}), ...plainFields, docId };
    if (rawNid.length >= 10 && docId !== `nid_${rawNid}`) {
      const nidDocId = `nid_${rawNid}`;
      const nidPatch = {
        docId: nidDocId,
        nid_number: rawNid,
        family_id: docId,
        backup_timestamp: plainFields.backup_timestamp || nowIso
      };
      if (plainFields.name_bn) nidPatch.name_bn = plainFields.name_bn;
      if (plainFields.dob) nidPatch.dob = plainFields.dob;
      if (plainFields.mobile_number) nidPatch.mobile_number = plainFields.mobile_number;
      if (plainFields.summary_readiness_pct !== undefined) nidPatch.summary_readiness_pct = plainFields.summary_readiness_pct;
      if (plainFields.latest_backup_json) nidPatch.latest_backup_json = plainFields.latest_backup_json;
      store.cards[nidDocId] = { ...(store.cards[nidDocId] || {}), ...nidPatch, docId: nidDocId };
    }
    if (!saveServerStore()) {
      return res.status(502).json({ success: false, error: 'লোকার স্টোরে কার্ড সেভ ব্যর্থ।' });
    }
    res.json({ success: true, docId });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
}

app.post(['/api/cards', '/api/sync-card'], handleCardsWriteRoute);
app.patch(['/api/cards', '/api/sync-card'], handleCardsWriteRoute);

app.get('/api/houses', async (req, res) => {
  try {
    const sinceRaw = String(req.query?.since || '');
    const sinceMs = /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : (Date.parse(sinceRaw) || 0);
    const roomParam = req.query?.room;
    const onlyRoom = req.query?.onlyRoom === '1';
    const roomFilter = (roomParam && onlyRoom) ? normalizeRoomCode(roomParam) : '';
    const store = loadServerStore();
    let houses = Object.entries(store.houses || {}).map(([k, v]) => compactServerSummaryEntry(k, v));
    let cards = Object.entries(store.cards || {}).map(([k, v]) => compactServerSummaryEntry(k, v));
    let housesVer = 0;
    const getEntryMs = (item) => Date.parse(item?.updated_at || item?.backup_timestamp || item?.geo_recorded_at || '') || 0;
    for (const h of houses) { const t = getEntryMs(h); if (t > housesVer) housesVer = t; }
    for (const c of cards) { const t = getEntryMs(c); if (t > housesVer) housesVer = t; }
    if (roomFilter) {
      houses = houses.filter((h) => !h.room_code || normalizeRoomCode(h.room_code) === roomFilter);
      cards = cards.filter((c) => !c.room_code || normalizeRoomCode(c.room_code) === roomFilter);
    }
    if (sinceMs > 0) {
      houses = houses.filter((h) => getEntryMs(h) >= sinceMs);
      cards = cards.filter((c) => getEntryMs(c) >= sinceMs);
    }
    res.json({ success: true, delta: sinceMs > 0, housesVer, serverTime: Date.now(), houses, cards });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, houses: [], cards: [] });
  }
});

async function handleHousesWriteRoute(req, res) {
  try {
    const body = req.body || {};
    const raw = (body.house && typeof body.house === 'object') ? body.house : body;
    const docId = String(raw.docId || raw.doc_id || raw.family_id || (raw.nid_number ? `nid_${normalizeDigits(raw.nid_number).replace(/[^0-9]/g, '')}` : '')).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 96);
    if (!docId) return res.status(400).json({ success: false, error: 'house docId প্রয়োজন।' });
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
    if (raw.room_code || body.room) fields.room_code = { stringValue: normalizeRoomCode(raw.room_code || body.room) };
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
    const plainHouse = flattenFieldMapToPlain(fields);
    plainHouse.docId = docId;
    const store = loadServerStore();
    store.houses[docId] = { ...(store.houses[docId] || {}), ...plainHouse, docId };
    store.cards[docId] = { ...(store.cards[docId] || {}), ...plainHouse, docId };
    if (!saveServerStore()) {
      return res.status(502).json({ success: false, error: 'লোকার স্টোরে বাড়ি সেভ ব্যর্থ।' });
    }
    if (body.room || raw.room_code) {
      const rCode = normalizeRoomCode(body.room || raw.room_code);
      io.to(rCode).emit('houses-updated', { ...raw, ...plainHouse, docId, updated_at: nowIso });
      if (body.emitRoom !== false) {
        emitServerRoomSyncSignal(rCode, 'survey_house_saved', `📍 লোকেশন আপডেট: ${cleanName || docId}`, {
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
        }, { senderName: body.senderName || raw.collector_name || 'ফিল্ড ডিভাইস', senderClient: body.senderClient || raw.source || 'bookmarklet', senderId: body.senderId || 'house_sync' }).catch(() => {});
      } else {
        bumpServerRoomVersion(rCode, { houses_ver: Date.now() });
      }
    }
    res.json({ success: true, docId, house: { ...raw, docId, updated_at: nowIso } });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
}

app.post('/api/houses', handleHousesWriteRoute);
app.patch('/api/houses', handleHousesWriteRoute);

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

function buildSurveyApplicationFields(app) {
  const fields = {
    app_id: { stringValue: String(app.app_id || '').slice(0, 96) },
    canonical_doc_number: { stringValue: String(app.canonical_doc_number || '').slice(0, 32) },
    doc_type: { stringValue: String(app.doc_type || 'nid').slice(0, 32) },
    applicant_name_bn: { stringValue: String(app.applicant_name_bn || '').slice(0, 160) },
    applicant_name_en: { stringValue: String(app.applicant_name_en || '').slice(0, 160) },
    dob: { stringValue: String(app.dob || '').slice(0, 24) },
    mobile_number: { stringValue: String(app.mobile_number || '').slice(0, 24) },
    queue_status: { stringValue: String(app.queue_status || 'queued').slice(0, 24) },
    collector_name: { stringValue: String(app.collector_name || 'অজানা').slice(0, 64) },
    collector_id: { stringValue: String(app.collector_id || '').slice(0, 64) },
    room_code: { stringValue: normalizeRoomCode(app.room_code || 'FC-101') },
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
    payload_json: { stringValue: typeof app.payload_json_serialized === 'string' ? app.payload_json_serialized : JSON.stringify(app.payload || {}) }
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

function normalizeStoredSurveyApplication(app = {}, fallbackId = '') {
  if (!app || typeof app !== 'object') return null;
  if (app.fields) return parseSurveyApplicationDoc(app);
  const str = (v, fb = '') => String(v ?? fb);
  const num = (v, fb = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  let payload = app.payload && typeof app.payload === 'object' ? app.payload : {};
  if (!Object.keys(payload).length && typeof app.payload_json === 'string' && app.payload_json) {
    try { payload = JSON.parse(app.payload_json); } catch (_) { payload = {}; }
  }
  const appId = str(app.appId || app.app_id || fallbackId);
  const canonicalDocNumber = str(app.canonicalDocNumber || app.canonical_doc_number);
  const docType = str(app.docType || app.doc_type || 'nid');
  const applicantNameBn = str(app.applicantNameBn || app.applicant_name_bn || app.name_bn);
  const applicantNameEn = str(app.applicantNameEn || app.applicant_name_en || app.name_en);
  const dob = str(app.dob);
  const mobileNumber = str(app.mobileNumber || app.mobile_number);
  const queueStatus = str(app.queueStatus || app.queue_status || 'queued');
  const collectorName = str(app.collectorName || app.collector_name);
  const collectorId = str(app.collectorId || app.collector_id);
  const roomCode = str(app.roomCode || app.room_code || 'FC-101');
  const claimedBy = str(app.claimedBy || app.claimed_by);
  const claimedAtMs = num(app.claimedAtMs ?? app.claimed_at_ms, 0);
  const submittedAtMs = num(app.submittedAtMs ?? app.submitted_at_ms, 0);
  const govFamilyId = str(app.govFamilyId || app.gov_family_id);
  const fixNote = str(app.fixNote || app.fix_note);
  const readinessPct = num(app.readinessPct ?? app.readiness_pct, 0);
  const memberCount = num(app.memberCount ?? app.member_count, 0);
  const hasPhotos = Boolean(app.hasPhotos ?? app.has_photos);
  const photoFlags = str(app.photoFlags || app.photo_flags);
  const s4 = payload.step4 && typeof payload.step4 === 'object' ? payload.step4 : {};
  const s11Gps = payload.step11_notes?.gps && typeof payload.step11_notes.gps === 'object' ? payload.step11_notes.gps : null;
  const village = str(app.village || s4.village);
  const ward = str(app.ward || s4.ward);
  const union = str(app.union || s4.union);
  const upazila = str(app.upazila || s4.upazila);
  const district = str(app.district || s4.district);
  const postcode = str(app.postcode || s4.postcode);
  const lat = app.lat !== undefined && app.lat !== null && app.lat !== '' ? Number(app.lat) : (s11Gps && s11Gps.lat !== undefined && s11Gps.lat !== null ? Number(s11Gps.lat) : null);
  const lng = app.lng !== undefined && app.lng !== null && app.lng !== '' ? Number(app.lng) : (s11Gps && s11Gps.lng !== undefined && s11Gps.lng !== null ? Number(s11Gps.lng) : null);
  const validLatLng = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
  const plusCode = str(app.plusCode || app.plus_code || s11Gps?.plusCode || s11Gps?.plus_code);
  const accuracy = Number(app.accuracy ?? s11Gps?.accuracy ?? 0);
  const createdAtMs = num(app.createdAtMs ?? app.created_at_ms, 0);
  const updatedAtMs = num(app.updatedAtMs ?? app.updated_at_ms, 0);
  return {
    appId,
    app_id: appId,
    canonicalDocNumber,
    canonical_doc_number: canonicalDocNumber,
    docType,
    doc_type: docType,
    applicantNameBn,
    name_bn: applicantNameBn,
    applicantNameEn,
    name_en: applicantNameEn,
    dob,
    mobileNumber,
    mobile_number: mobileNumber,
    queueStatus,
    queue_status: queueStatus,
    collectorName,
    collector_name: collectorName,
    collectorId,
    collector_id: collectorId,
    roomCode,
    room_code: roomCode,
    claimedBy,
    claimed_by: claimedBy,
    claimedAtMs,
    submittedAtMs,
    govFamilyId,
    gov_family_id: govFamilyId,
    fixNote,
    fix_note: fixNote,
    readinessPct,
    readiness_pct: readinessPct,
    memberCount,
    member_count: memberCount,
    hasPhotos,
    has_photos: hasPhotos,
    photoFlags,
    photo_flags: photoFlags,
    village,
    ward,
    union,
    upazila,
    district,
    postcode,
    lat: validLatLng ? lat : null,
    lng: validLatLng ? lng : null,
    plusCode,
    ...(Number.isFinite(accuracy) && accuracy > 0 ? { accuracy: Math.round(accuracy) } : {}),
    ...(app.geo_recorded_at ? { geo_recorded_at: String(app.geo_recorded_at) } : {}),
    createdAtMs,
    updatedAtMs,
    payload
  };
}

app.get('/api/applications', async (req, res) => {
  try {
    const singleId = String(req.query.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
    const nidCheck = normalizeDigits(req.query.nid || req.query.doc || '').replace(/[^0-9]/g, '');
    const includeMedia = req.query.includeMedia === '1';
    const store = loadServerStore();

    if (singleId) {
      const stored = store.apps?.[singleId];
      if (!stored) return res.status(404).json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' });
      const application = normalizeStoredSurveyApplication(stored, singleId);
      let media = null;
      if (includeMedia) {
        const mf = store.appMedia?.[singleId];
        if (mf && typeof mf === 'object') {
          media = {
            photoData: mf.photo_data || mf.photoData || '',
            signatureData: mf.signature_data || mf.signatureData || '',
            houseData: mf.house_data || mf.houseData || '',
            nidFrontData: mf.nid_front_data || mf.nidFrontData || '',
            nidBackData: mf.nid_back_data || mf.nidBackData || ''
          };
        }
      }
      return res.json({ success: true, application, media });
    }

    const govFidCheck = normalizeDigits(req.query.govFamilyId || req.query.gov_family_id || '').replace(/[^0-9]/g, '');
    const memberDocsParam = String(req.query.memberDocs || '').trim();
    const excludeAppId = String(req.query.excludeAppId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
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
        for (const [k, rawDoc] of Object.entries(store.apps || {})) {
          const parsed = normalizeStoredSurveyApplication(rawDoc, k);
          if (!parsed || (excludeAppId && parsed.appId === excludeAppId)) continue;
          const appDoc = normalizeDigits(parsed.canonicalDocNumber || '').replace(/[^0-9]/g, '');
          for (const md of checkDocs) {
            if (appDoc && docsMatchVariants(md, appDoc)) {
              conflicts.push({
                memberDoc: md, matchedRole: 'applicant',
                matchedMemberName: parsed.applicantNameBn || parsed.applicantNameEn || '',
                matchedAppId: parsed.appId, matchedApplicantName: parsed.applicantNameBn || parsed.applicantNameEn || '',
                matchedApplicantDoc: appDoc, matchedQueueStatus: parsed.queueStatus || 'queued',
                matchedGovFamilyId: parsed.govFamilyId || ''
              });
            }
            const mems = Array.isArray(parsed.payload?.step9_members) ? parsed.payload.step9_members : [];
            for (const mem of mems) {
              const mDoc = normalizeDigits(mem?.docNumber || mem?.docNum || '').replace(/[^0-9]/g, '');
              if (mDoc && docsMatchVariants(md, mDoc)) {
                conflicts.push({
                  memberDoc: md, matchedRole: 'member',
                  matchedMemberName: mem.nameBn || mem.nameEn || '',
                  matchedAppId: parsed.appId, matchedApplicantName: parsed.applicantNameBn || parsed.applicantNameEn || '',
                  matchedApplicantDoc: appDoc, matchedQueueStatus: parsed.queueStatus || 'queued',
                  matchedGovFamilyId: parsed.govFamilyId || ''
                });
              }
            }
          }
        }
      }
      return res.json({ success: true, conflicts });
    }

    if (nidCheck || govFidCheck || String(req.query.doc || '').trim()) {
      const adminToken = String(process.env.FC_ADMIN_TOKEN || '').trim();
      const isAdmin = Boolean(adminToken && timingSafeEqualServerStr(String(req.headers['x-admin-token'] || '').trim(), adminToken));
      const nidRoomFilter = (!isAdmin && (req.headers['x-fc-room'] || req.query.room))
        ? normalizeRoomCode(req.headers['x-fc-room'] || req.query.room)
        : '';
      let foundApp = null;
      let memberMatch = null;
      if (nidCheck) {
        const directIds = [`APP_${nidCheck}`];
        if (nidCheck.length === 17) directIds.push(`APP_${nidCheck.slice(4)}`);
        for (const candId of directIds) {
          if (store.apps?.[candId]) {
            const parsedCand = normalizeStoredSurveyApplication(store.apps[candId], candId);
            if (parsedCand && (!nidRoomFilter || parsedCand.roomCode === nidRoomFilter)) {
              foundApp = parsedCand;
              break;
            }
          }
        }
      }
      if (!foundApp) {
        for (const [k, rawDoc] of Object.entries(store.apps || {})) {
          const parsed = normalizeStoredSurveyApplication(rawDoc, k);
          if (!parsed || (nidRoomFilter && parsed.roomCode !== nidRoomFilter)) continue;
          const gFid = normalizeDigits(parsed.govFamilyId || '').replace(/[^0-9]/g, '');
          if ((nidCheck && docsMatchVariants(nidCheck, parsed.canonicalDocNumber || '')) || (govFidCheck && gFid && gFid === govFidCheck)) {
            foundApp = parsed;
            break;
          }
          if (nidCheck && !memberMatch) {
            const mems = Array.isArray(parsed.payload?.step9_members) ? parsed.payload.step9_members : [];
            const hit = mems.find((m) => docsMatchVariants(nidCheck, normalizeDigits(m?.docNumber || m?.docNum || '').replace(/[^0-9]/g, '')));
            if (hit) {
              memberMatch = { memberName: hit.nameBn || hit.nameEn || '', relation: hit.relation || '', application: parsed };
            }
          }
        }
      }
      let media = null;
      if (foundApp && includeMedia) {
        const mf = store.appMedia?.[foundApp.appId];
        if (mf && typeof mf === 'object') {
          media = {
            photoData: mf.photo_data || mf.photoData || '',
            signatureData: mf.signature_data || mf.signatureData || '',
            houseData: mf.house_data || mf.houseData || '',
            nidFrontData: mf.nid_front_data || mf.nidFrontData || '',
            nidBackData: mf.nid_back_data || mf.nidBackData || ''
          };
        }
      }
      return res.json({ success: true, exists: Boolean(foundApp), application: foundApp, media, memberMatch, applications: foundApp ? [foundApp] : [] });
    }

    const liteMode = req.query.lite === '1';
    const maxAppLimit = liteMode ? 2000 : 500;
    const limit = Math.min(maxAppLimit, Math.max(1, parseInt(req.query.limit, 10) || 120));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
    const roomFilter = req.query.room ? normalizeRoomCode(req.query.room) : '';
    const collectorFilter = String(req.query.collector || '').trim();
    const dateFilter = String(req.query.date || '').trim();
    const searchFilter = normalizeDigits(String(req.query.q || '').trim()).toLowerCase();
    const skipSummary = req.query.skipSummary === '1';
    const summaryOnly = req.query.summaryOnly === '1';
    const docsParamRaw = String(req.query.docs || '').trim();

    let allApps = Object.entries(store.apps || {})
      .map(([k, v]) => normalizeStoredSurveyApplication(v, k))
      .filter(Boolean)
      .sort((a, b) => (b.updatedAtMs || b.submittedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.submittedAtMs || a.createdAtMs || 0));
    if (roomFilter) allApps = allApps.filter((a) => a.roomCode === roomFilter);
    const maxAppTs = allApps.length ? Number(allApps[0]?.updatedAtMs || allApps[0]?.submittedAtMs || allApps[0]?.createdAtMs || 0) : 0;
    const localAppsEtag = `W/"apps-${roomFilter || 'ALL'}-${allApps.length}-${maxAppTs}-${liteMode ? 1 : 0}-${skipSummary ? 1 : 0}-${summaryOnly ? 1 : 0}-${page}-${limit}-${statusFilter}-${docsParamRaw.length}"`;
    res.setHeader('ETag', localAppsEtag);
    const inmHdr = String(req.headers['if-none-match'] || '').trim();
    if (inmHdr && (inmHdr === '*' || inmHdr === localAppsEtag || inmHdr.replace(/^W\//i, '') === localAppsEtag.replace(/^W\//i, ''))) {
      res.setHeader('X-FC-Cache', 'REVALIDATED');
      return res.status(304).end();
    }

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
      return res.json({
        success: true,
        batchMode: true,
        requestedCount: reqDocs.length,
        roomTotal: allApps.length,
        applications: matchedApps,
        summary: { total: allApps.length }
      });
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
    }
    if (summaryOnly) {
      summary.availableDates = Array.from(availableDatesSet).sort((a, b) => b.localeCompare(a));
      return res.json({ success: true, summaryOnly: true, applications: [], summary });
    }

    let filtered = allApps;
    if (statusFilter === 'submitted_no_gid') filtered = filtered.filter((a) => a.queueStatus === 'submitted' && !String(a.govFamilyId || '').trim());
    else if (statusFilter && statusFilter !== 'all') filtered = filtered.filter((a) => a.queueStatus === statusFilter);
    if (collectorFilter) filtered = filtered.filter((a) => a.collectorName === collectorFilter);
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
    res.json({
      success: true,
      applications: filtered.slice(startIdx, startIdx + limit).map(stripMediaForLite),
      pagination: {
        page: safePage,
        limit,
        totalItems,
        totalPages,
        hasPrev: safePage > 1,
        hasNext: safePage < totalPages
      },
      summary
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, applications: [] });
  }
});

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

function verifyCollectorTokenIfConfigured(payload = {}, requireWhenConfigured = true) {
  const localDevOpen = !productionMode && String(process.env.FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV || '').toLowerCase() === 'true';
  if (localDevOpen) return true;
  const adminToken = String(process.env.FC_ADMIN_TOKEN || '').trim();
  const suppliedAdmin = String(payload.adminToken || payload.admin_token || '').trim();
  if (adminToken && suppliedAdmin && timingSafeEqualServerStr(suppliedAdmin, adminToken)) return true;

  const targetRoom = normalizeRoomCode(payload.room || payload.roomCode || payload.room_code || 'FC-101');
  const suppliedSession = String(payload.deviceSession || payload.device_session || '').trim();
  if (suppliedSession && targetRoom) {
    const tokenHash = crypto.createHash('sha256').update(suppliedSession).digest('hex');
    const sess = localDeviceSessions.get(tokenHash);
    if (sess && sess.room === targetRoom && sess.expiresAtMs > Date.now()) return true;
  }

  let tokenMap = {};
  try {
    const parsed = JSON.parse(String(process.env.FC_COLLECTOR_ROOM_TOKENS || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) tokenMap = parsed;
  } catch (_) {}
  const roomTokens = Object.entries(tokenMap).find(([k]) => normalizeRoomCode(k) === targetRoom)?.[1];
  const allowed = (Array.isArray(roomTokens) ? roomTokens : [roomTokens])
    .map((t) => String(t || '').trim())
    .filter(Boolean);
  if (!allowed.length) return !productionMode && !requireWhenConfigured;
  const suppliedTok = String(payload.collectorToken || payload.collector_token || '').trim();
  return Boolean(suppliedTok && allowed.some((tok) => timingSafeEqualServerStr(suppliedTok, tok)));
}

async function handleApplicationsWriteRoute(req, res) {
  try {
    const raw = req.body || {};
    const action = String(raw.action || 'upsert').trim().toLowerCase();
    const clientHeader = String(req.headers['x-fc-client'] || '').trim().toLowerCase();
    const isBookmarkletClient = clientHeader === 'bookmarklet' || String(raw.source || '').trim().toLowerCase() === 'bookmarklet';
    const now = Date.now();
    const STATUS_ONLY_ACTIONS = new Set(['claim', 'release', 'needs_fix', 'submitted', 'link_family_id']);

    if (isBookmarkletClient && !STATUS_ONLY_ACTIONS.has(action)) {
      return res.status(403).json({
        success: false,
        readOnly: true,
        error: 'বুকমার্কলেট থেকে আবেদনের তথ্য এডিট বা পরিবর্তন বন্ধ আছে — শুধু স্ট্যাটাস আপডেট করা যাবে। তথ্য এডিট করতে Clone App ব্যবহার করুন।'
      });
    }

    if (STATUS_ONLY_ACTIONS.has(action)) {
      const targetId = String(raw.appId || raw.app_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
      if (!targetId) return res.status(400).json({ success: false, error: 'appId প্রয়োজন।' });
      const store = loadServerStore();
      const curStored = store.apps?.[targetId];
      if (!curStored) return res.status(404).json({ success: false, error: 'আবেদনটি পাওয়া যায়নি।' });
      const existing = normalizeStoredSurveyApplication(curStored, targetId);
      const expectedUpdatedAtMs = Number(raw.expectedUpdatedAtMs ?? raw.expected_updated_at_ms ?? 0);
      if (!raw.force && expectedUpdatedAtMs > 0 && Number(existing.updatedAtMs || 0) !== expectedUpdatedAtMs) {
        return res.status(409).json({ success: false, conflict: true, locked: action === 'claim', error: 'অন্য ডিভাইস ঠিক এই মুহূর্তেই আবেদনটি আপডেট বা ক্লেইম করেছে — তালিকা রিফ্রেশ করুন।' });
      }
      const actionColName = String(raw.collector_name || raw.collectorName || '').trim();
      if (actionColName) {
        const actionRoom = normalizeRoomCode(raw.room_code || raw.roomCode || existing.roomCode || 'FC-101');
        const blocked = await getRoomBlockedCollectors(actionRoom);
        if (blocked.some(b => b.toLowerCase() === actionColName.toLowerCase())) {
          return res.status(403).json({ success: false, error: `সহকারী "${actionColName}"-এর এক্সেস স্থগিত করা হয়েছে।` });
        }
      }
      const nextRec = { ...curStored, updatedAtMs: now, updated_at_ms: now };

      if (action === 'claim') {
        const actor = String(raw.claimedBy || raw.claimed_by || 'operator').slice(0, 64);
        const lockAgeMs = now - (existing.claimedAtMs || 0);
        if (!raw.force && existing.queueStatus === 'in_progress' && existing.claimedBy && existing.claimedBy !== actor && lockAgeMs < 15 * 60 * 1000) {
          return res.status(409).json({ success: false, locked: true, error: `এই আবেদনটি ইতিমধ্যেই অন্য ডিভাইসে (${existing.claimedBy}) চলমান আছে।`, application: existing });
        }
        nextRec.queueStatus = 'in_progress';
        nextRec.queue_status = 'in_progress';
        nextRec.claimedBy = actor;
        nextRec.claimed_by = actor;
        nextRec.claimedAtMs = now;
        nextRec.claimed_at_ms = now;
        nextRec.fixNote = '';
        nextRec.fix_note = '';
      } else if (action === 'release') {
        nextRec.queueStatus = 'queued';
        nextRec.queue_status = 'queued';
        nextRec.claimedBy = '';
        nextRec.claimed_by = '';
        nextRec.claimedAtMs = 0;
        nextRec.claimed_at_ms = 0;
      } else if (action === 'needs_fix') {
        const fn = String(raw.fixNote || raw.fix_note || 'তথ্য সংশোধন প্রয়োজন').slice(0, 400);
        nextRec.queueStatus = 'needs_fix';
        nextRec.queue_status = 'needs_fix';
        nextRec.claimedBy = '';
        nextRec.claimed_by = '';
        nextRec.fixNote = fn;
        nextRec.fix_note = fn;
      } else if (action === 'link_family_id') {
        const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id || '').replace(/[^0-9]/g, '').slice(0, 64);
        if (gfid) {
          nextRec.govFamilyId = gfid;
          nextRec.gov_family_id = gfid;
        }
      } else if (action === 'submitted') {
        const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id || existing.govFamilyId || '').replace(/[^0-9]/g, '').slice(0, 64);
        nextRec.queueStatus = 'submitted';
        nextRec.queue_status = 'submitted';
        nextRec.submittedAtMs = now;
        nextRec.submitted_at_ms = now;
        if (gfid) {
          nextRec.govFamilyId = gfid;
          nextRec.gov_family_id = gfid;
        }
        if (!isBookmarkletClient && raw.payload && typeof raw.payload === 'object') {
          const mergedPayload = stripLargePayloadFields({ ...(existing.payload || {}), ...raw.payload });
          nextRec.payload = mergedPayload;
          delete nextRec.payload_json;
        }
        if (!isBookmarkletClient && Number.isFinite(Number(raw.memberCount)) && Number(raw.memberCount) > 0) {
          nextRec.memberCount = Math.round(Number(raw.memberCount));
          nextRec.member_count = nextRec.memberCount;
        }
      }

      store.apps[targetId] = nextRec;
      if (!saveServerStore()) {
        return res.status(502).json({ success: false, error: 'লোকার স্টোরে আবেদন আপডেট ব্যর্থ।' });
      }
      const updated = normalizeStoredSurveyApplication(nextRec, targetId);
      if (updated.roomCode) io.to(updated.roomCode).emit('applications-updated', updated);
      mirrorServerStatusToHouseAndCard(updated, { fixNote: updated.fixNote }).catch(() => {});
      emitServerRoomSyncSignal(updated.roomCode || 'FC-101', 'application_status', `🔄 কিউ আপডেট: ${updated.applicantNameBn || updated.canonicalDocNumber || updated.appId} (${updated.queueStatus})`, {
        appId: updated.appId,
        canonicalDocNumber: updated.canonicalDocNumber,
        govFamilyId: updated.govFamilyId,
        queueStatus: updated.queueStatus,
        claimedBy: updated.claimedBy,
        fixNote: updated.fixNote,
        updatedAtMs: updated.updatedAtMs
      }, { senderName: updated.claimedBy || updated.collectorName || 'পোর্টাল অপারেটর', senderClient: 'bookmarklet', senderId: updated.claimedBy || 'portal_sync' }).catch(() => {});
      return res.json({ success: true, application: updated });
    }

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
      return res.status(400).json({ success: false, error: 'কিউতে পাঠাতে সঠিক ১০ বা ১৭ ডিজিটের NID / জন্ম নিবন্ধন নম্বর দিন।' });
    }

    const rawAppId = String(req.body?.appId || raw.appId || raw.app_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
    const appId = makeApplicationId(canonicalDoc, rawAppId);
    const replacesDraftRaw = String(raw.replaces_draft_id || raw.replacesDraftId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
    const replacesDraftId = replacesDraftRaw || ((rawAppId && rawAppId !== appId && /^(oa_|DRAFT_)/.test(rawAppId)) ? rawAppId : '');
    const store = loadServerStore();
    const curRawStored = store.apps?.[appId] || null;
    let existingApp = curRawStored ? normalizeStoredSurveyApplication(curRawStored, appId) : null;
    const prevReplacedRaw = (replacesDraftId && replacesDraftId !== appId && /^(oa_|DRAFT_|APP_)/.test(replacesDraftId))
      ? (store.apps?.[replacesDraftId] || null)
      : null;
    const prevReplacedApp = prevReplacedRaw ? normalizeStoredSurveyApplication(prevReplacedRaw, replacesDraftId) : null;
    const shouldDeleteReplacedDraft = Boolean(prevReplacedApp && prevReplacedApp.queueStatus === 'draft');
    if (raw.checkDuplicateOnly) return res.json({ success: true, exists: Boolean(existingApp), application: existingApp });
    if (existingApp && existingApp.queueStatus === 'submitted' && !raw.forceOverwrite) {
      if (raw.source === 'bookmarklet' && (raw.govFamilyId || raw.gov_family_id)) {
        const gfid = normalizeDigits(raw.govFamilyId || raw.gov_family_id).replace(/[^0-9]/g, '').slice(0, 64);
        if (gfid && gfid !== existingApp.govFamilyId) {
          store.apps[appId] = { ...(curRawStored || {}), govFamilyId: gfid, gov_family_id: gfid, updatedAtMs: now, updated_at_ms: now };
          saveServerStore();
          existingApp.govFamilyId = gfid;
        }
        return res.json({ success: true, updatedExisting: true, application: existingApp });
      }
      return res.status(409).json({ success: false, duplicate: true, error: `এই NID/BRC (${canonicalDoc}) ইতিমধ্যেই সরকারি পোর্টালে সাবমিট করা হয়েছে।`, application: existingApp });
    }
    if (
      existingApp
      && existingApp.queueStatus === 'queued'
      && queueStatus === 'draft'
      && !raw.forceOverwrite
    ) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        error: `এই NID/BRC (${canonicalDoc}) ইতিমধ্যেই কিউতে পাঠানো হয়েছে — ড্রাফট হিসেবে ওভাররাইট করা যাবে না।`,
        application: existingApp
      });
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
      return res.status(409).json({
        success: false,
        locked: true,
        error: `এই আবেদনটি বর্তমানে অপারেটর (${existingApp.claimedBy}) পূরণ করছেন — এখন ওভাররাইট করা যাবে না।`,
        application: existingApp
      });
    }

    const colNameForCheck = String(raw.collector_name || raw.collectorName || '').trim();
    const roomForCheck = normalizeRoomCode(raw.room_code || raw.roomCode || existingApp?.roomCode || 'FC-101');
    if (colNameForCheck && roomForCheck) {
      const blocked = await getRoomBlockedCollectors(roomForCheck);
      if (blocked.some(b => b.toLowerCase() === colNameForCheck.toLowerCase())) {
        return res.status(403).json({ success: false, error: `সহকারী "${colNameForCheck}"-এর এক্সেস স্থগিত করা হয়েছে।` });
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
    if (shouldDeleteReplacedDraft && store.appMedia?.[replacesDraftId] && !(media && (media.photoData || media.signatureData || media.houseData || media.nidFrontData || media.nidBackData))) {
      const prevM = { ...store.appMedia[replacesDraftId] };
      for (const sp of clearedMediaSpecs) {
        delete prevM[sp.key];
        delete prevM[sp.camel];
      }
      store.appMedia[appId] = { ...prevM, app_id: appId, updated_at_ms: now };
      mediaSavedOk = true;
      if (prevM.photo_data || prevM.photoData) existingFlagsSet.add('photo');
      if (prevM.signature_data || prevM.signatureData) existingFlagsSet.add('signature');
      if (prevM.house_data || prevM.houseData) existingFlagsSet.add('house');
      if (prevM.nid_front_data || prevM.nidFrontData) existingFlagsSet.add('nid_ref');
      if (prevM.nid_back_data || prevM.nidBackData) existingFlagsSet.add('nid_back');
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
        { key: 'photo_data', flag: 'photo', val: media.photoData ? String(media.photoData) : '' },
        { key: 'signature_data', flag: 'signature', val: media.signatureData ? String(media.signatureData) : '' },
        { key: 'house_data', flag: 'house', val: media.houseData ? String(media.houseData) : '' },
        { key: 'nid_front_data', flag: 'nid_ref', val: media.nidFrontData ? String(media.nidFrontData) : '' },
        { key: 'nid_back_data', flag: 'nid_back', val: media.nidBackData ? String(media.nidBackData) : '' }
      ].filter((it) => Boolean(it.val));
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
        const sz = utf8ByteLength(it.val);
        const cap = PER_FIELD_CAP_BYTES[it.key] || 380 * 1024;
        if (sz > cap) {
          omittedMediaFields.push(it.flag);
          mediaErrors.push(`${it.flag} (${Math.round(sz / 1024)}KB > ${Math.round(cap / 1024)}KB limit)`);
        } else {
          keptItems.push(it);
        }
      }
      let totalMediaBytes = keptItems.reduce((sum, it) => sum + utf8ByteLength(it.val), 0);
      const dropOrder = ['nid_back_data', 'nid_front_data', 'house_data', 'signature_data', 'photo_data'];
      for (const dropKey of dropOrder) {
        if (totalMediaBytes <= MEDIA_BUDGET_BYTES) break;
        const idx = keptItems.findIndex((it) => it.key === dropKey);
        if (idx !== -1) {
          totalMediaBytes -= utf8ByteLength(keptItems[idx].val);
          omittedMediaFields.push(keptItems[idx].flag);
          mediaErrors.push(`${keptItems[idx].flag} (total > 900KB budget)`);
          keptItems.splice(idx, 1);
        }
      }
      if (keptItems.length > 0 || (existingApp && clearedMediaSpecs.length > 0)) {
        const prevMedia = (store.appMedia?.[appId] && typeof store.appMedia[appId] === 'object') ? store.appMedia[appId] : {};
        const nextMedia = { ...prevMedia, app_id: appId, updated_at_ms: now };
        for (const sp of clearedMediaSpecs) {
          delete nextMedia[sp.key];
          delete nextMedia[sp.camel];
        }
        for (const it of keptItems) nextMedia[it.key] = it.val;
        store.appMedia[appId] = nextMedia;
        if (saveServerStore()) {
          mediaSavedOk = true;
          for (const it of keptItems) uploadedMediaFlags.push(it.flag);
        } else {
          mediaError = 'লোকার স্টোরে মিডিয়া সেভ ব্যর্থ।';
        }
      } else if (mediaErrors.length) {
        mediaError = mediaErrors.join('; ');
      }
    }
    const photoFlagsSet = new Set([...existingFlagsSet, ...uploadedMediaFlags]);
    const photoFlagsList = ['photo', 'signature', 'house', 'nid_ref', 'nid_back'].filter((f) => photoFlagsSet.has(f));

    const nameBn = String(step2.nameBn || raw.applicant_name_bn || raw.name_bn || payload.name_bn || '').trim();
    const nameEn = String(step2.nameEn || raw.applicant_name_en || raw.name_en || payload.name_en || '').trim().toUpperCase();
    const mobileNumber = normalizeDigits(step2.mobile || raw.mobile_number || payload.mobile_number || '').replace(/[^0-9]/g, '').slice(0, 15);
    const village = String(step4.village || raw.village || '').trim();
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
      collector_name: String(raw.collector_name || raw.collectorName || existingApp?.collectorName || 'অজানা').trim().slice(0, 64),
      collector_id: String(raw.collector_id || raw.collectorId || existingApp?.collectorId || '').trim().slice(0, 64),
      room_code: normalizeRoomCode(raw.room_code || raw.roomCode || existingApp?.roomCode || 'FC-101'),
      claimed_by: queueStatus === 'queued' ? '' : (existingApp?.claimedBy || ''),
      claimed_at_ms: queueStatus === 'queued' ? 0 : (existingApp?.claimedAtMs || 0),
      submitted_at_ms: existingApp?.submittedAtMs || 0,
      gov_family_id: String(raw.gov_family_id || raw.govFamilyId || existingApp?.govFamilyId || '').trim(),
      fix_note: queueStatus === 'queued' ? '' : (existingApp?.fixNote || ''),
      readiness_pct: Number(raw.readiness_pct ?? raw.readinessPct ?? existingApp?.readinessPct ?? 0) || 0,
      member_count: computedMemberCount,
      has_photos: photoFlagsList.length > 0,
      photo_flags: photoFlagsList.join(','),
      village,
      lat: raw.lat ?? existingApp?.lat ?? null,
      lng: raw.lng ?? existingApp?.lng ?? null,
      accuracy: raw.accuracy ?? payload.step11_notes?.gps?.accuracy ?? null,
      geo_recorded_at: String(raw.geo_recorded_at || raw.geoRecordedAt || (payload.step11_notes?.gps?.timestamp ? new Date(Number(payload.step11_notes.gps.timestamp)).toISOString() : '') || '').trim(),
      plus_code: String(raw.plus_code || raw.plusCode || existingApp?.plusCode || '').trim(),
      created_at_ms: existingApp?.createdAtMs || now,
      updated_at_ms: now,
      payload: {
        ...payload,
        app_id: appId,
        canonical_doc_number: canonicalDoc,
        doc_type: docType,
        dob,
        step1: { ...step1, docType, docNumber: canonicalDoc, dob },
        step2: { ...step2, nameBn, nameEn, mobile: mobileNumber },
        step9_members: members
      }
    };

    const serializedPayload = JSON.stringify(appRecord.payload || {});
    if (utf8ByteLength(serializedPayload) > 430000) {
      return res.status(413).json({ success: false, error: `আবেদনের পেলোড সাইজ (${Math.round(utf8ByteLength(serializedPayload) / 1024)} KB) অনুমোদিত সীমার চেয়ে বড় — ছবির ডাটা আলাদাভাবে পাঠান।` });
    }
    if (shouldDeleteReplacedDraft && replacesDraftId) {
      delete store.apps[replacesDraftId];
      if (store.appMedia) delete store.appMedia[replacesDraftId];
    }
    store.apps[appId] = appRecord;
    if (!saveServerStore()) {
      return res.status(502).json({ success: false, error: 'ডাটাবেসে সেভ ব্যর্থ' });
    }

    const savedParsed = normalizeStoredSurveyApplication(appRecord, appId);
    const validLat = savedParsed.lat !== null && Number.isFinite(Number(savedParsed.lat)) && Number(savedParsed.lat) >= -90 && Number(savedParsed.lat) <= 90;
    const validLng = savedParsed.lng !== null && Number.isFinite(Number(savedParsed.lng)) && Number(savedParsed.lng) >= -180 && Number(savedParsed.lng) <= 180;
    const houseDocId = canonicalDoc ? `nid_${canonicalDoc}` : appId;
    const houseStatus = queueStatus === 'submitted' ? 'COMPLETED' : (queueStatus === 'needs_fix' ? 'INCOMPLETE_ACTIONABLE' : 'IN_PROGRESS');
    if (validLat && validLng && !(Number(savedParsed.lat) === 0 && Number(savedParsed.lng) === 0) && (nameBn || nameEn)) {
      store.houses[houseDocId] = {
        ...(store.houses[houseDocId] || {}),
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
        geo_recorded_at: appRecord.geo_recorded_at || new Date(now).toISOString(),
        updated_at: new Date(now).toISOString()
      };
      saveServerStore();
    } else {
      mirrorServerStatusToHouseAndCard(savedParsed).catch(() => {});
    }
    if (queueStatus === 'queued') {
      emitServerRoomSyncSignal(savedParsed.roomCode || 'FC-101', (validLat && validLng) ? 'survey_house_saved' : 'application_queued', `📋 নতুন কিউ আবেদন: ${nameBn || nameEn || canonicalDoc}${village ? ` (${village})` : ''}`, {
        docId: houseDocId,
        appId: savedParsed.appId,
        canonicalDocNumber: canonicalDoc,
        ladyName: nameBn || nameEn,
        nid: canonicalDoc,
        contactPhone: mobileNumber,
        village,
        ...(validLat && validLng ? { lat: Number(savedParsed.lat), lng: Number(savedParsed.lng), plusCode: savedParsed.plusCode || '' } : {}),
        survey_status: houseStatus,
        queueStatus: 'queued',
        collectorName: savedParsed.collectorName || '',
        source: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app'
      }, { senderName: savedParsed.collectorName || 'ফিল্ড সহকারী', senderClient: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app', senderId: `clone_${savedParsed.collectorId || 'app'}` }).catch(() => {});
    } else if (queueStatus === 'submitted' || queueStatus === 'needs_fix') {
      await emitServerRoomSyncSignal(savedParsed.roomCode || 'FC-101', 'application_status', `🔄 আবেদন আপডেট: ${nameBn || nameEn || canonicalDoc} (${queueStatus})`, {
        appId: savedParsed.appId,
        canonicalDocNumber: canonicalDoc,
        govFamilyId: savedParsed.govFamilyId,
        queueStatus,
        updatedAtMs: now
      }, { senderName: savedParsed.collectorName || savedParsed.claimedBy || 'অপারেটর', senderClient: raw.source === 'bookmarklet' ? 'bookmarklet' : 'clone_app', senderId: 'server_sync' });
    } else {
      bumpServerRoomVersion(savedParsed.roomCode || 'FC-101', { apps_ver: now });
    }
    if (savedParsed.roomCode) io.to(savedParsed.roomCode).emit('applications-updated', savedParsed);
    res.json({
      success: true,
      updatedExisting: Boolean(existingApp),
      mediaSaved: mediaSavedOk,
      ...(mediaError ? { mediaError } : {}),
      ...(mediaErrors.length ? { mediaErrors } : {}),
      omittedMediaFields,
      application: savedParsed
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
}

app.post('/api/applications', handleApplicationsWriteRoute);
app.patch('/api/applications', handleApplicationsWriteRoute);
app.delete('/api/applications', async (req, res) => {
  try {
    const raw = (req.body && typeof req.body === 'object') ? req.body : {};
    const targetId = String(
      req.query?.id
      || req.query?.appId
      || raw.id
      || raw.appId
      || raw.app_id
      || ''
    ).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'ড্রাফট ID দেওয়া হয়নি।' });
    }
    const store = loadServerStore();
    const existingRaw = store.apps?.[targetId] || null;
    if (!existingRaw) {
      return res.status(404).json({ success: false, error: 'ড্রাফটটি পাওয়া যায়নি।' });
    }
    const existing = normalizeStoredSurveyApplication(existingRaw, targetId);
    const adminToken = String(process.env.FC_ADMIN_TOKEN || '').trim();
    const isAdmin = Boolean(adminToken && timingSafeEqualServerStr(String(req.headers['x-admin-token'] || '').trim(), adminToken));
    const reqRoomRaw = String(req.headers['x-fc-room'] || req.query?.room || raw.room || '').trim();
    const reqRoom = reqRoomRaw ? normalizeRoomCode(reqRoomRaw) : '';
    if (!isAdmin && reqRoom && existing.roomCode !== reqRoom) {
      return res.status(404).json({ success: false, error: 'ড্রাফটটি পাওয়া যায়নি।' });
    }
    const actorName = String(req.query?.collector_name || req.query?.collectorName || raw.collector_name || raw.collectorName || '').trim();
    if (actorName && existing.roomCode) {
      const blocked = await getRoomBlockedCollectors(existing.roomCode);
      if (blocked.some((b) => b.toLowerCase() === actorName.toLowerCase())) {
        return res.status(403).json({ success: false, error: `সহকারী "${actorName}"-এর এক্সেস স্থগিত করা হয়েছে।` });
      }
    }
    const forceDelete = (req.query?.force === '1' || raw.force === true) && isAdmin;
    if (existing.queueStatus !== 'draft' && !forceDelete) {
      return res.status(409).json({
        success: false,
        status: existing.queueStatus,
        error: 'শুধুমাত্র ড্রাফট আবেদন মুছে ফেলা যাবে (কিউ বা সাবমিট হওয়া আবেদন নয়)।'
      });
    }
    delete store.apps[targetId];
    if (store.appMedia) delete store.appMedia[targetId];
    if (!saveServerStore()) {
      return res.status(502).json({ success: false, error: 'লোকার স্টোরে ড্রাফট মুছতে ব্যর্থ।' });
    }
    const now = Date.now();
    if (existing.roomCode) io.to(existing.roomCode).emit('applications-updated', { appId: targetId, queueStatus: 'deleted' });
    emitServerRoomSyncSignal(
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
      { senderName: actorName || existing.collectorName || 'ফিল্ড সহকারী', senderClient: 'clone_app', senderId: 'clone_draft_delete' }
    ).catch(() => {});
    return res.json({ success: true, deletedId: targetId, roomCode: existing.roomCode });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

app.get('/api/collectors', async (req, res) => {
  try {
    const adminToken = String(process.env.FC_ADMIN_TOKEN || '').trim();
    const isAdmin = Boolean(adminToken && timingSafeEqualServerStr(String(req.headers['x-admin-token'] || '').trim(), adminToken));
    const room = isAdmin
      ? normalizeRoomCode(req.query.room || 'FC-101')
      : normalizeRoomCode(req.headers['x-fc-room'] || req.query.room || 'FC-101');
    const blocked = await getRoomBlockedCollectors(room);
    res.json({ success: true, room, blocked });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, blocked: [] });
  }
});

app.post('/api/collectors', async (req, res) => {
  try {
    const body = req.body || {};
    const expectedAdminToken = String(process.env.FC_ADMIN_TOKEN || '').trim();
    const suppliedAdminToken = String(req.headers['x-admin-token'] || '').trim();
    const isAuthorizedAdmin = Boolean(expectedAdminToken && suppliedAdminToken && timingSafeEqualServerStr(suppliedAdminToken, expectedAdminToken));
    if (!isAuthorizedAdmin) {
      return res.status(403).json({ success: false, error: 'কোঅর্ডিনেটর অ্যাডমিন টোকেন সঠিক নয়।' });
    }
    const room = normalizeRoomCode(body.room || body.roomCode || 'FC-101');
    const action = String(body.action || '').trim().toLowerCase();
    const collector = String(body.collector || body.collectorName || '').trim().slice(0, 64);
    if (!collector || !['block', 'unblock'].includes(action)) {
      return res.status(400).json({ success: false, error: 'collector এবং action (block/unblock) প্রয়োজন।' });
    }
    const cur = await getRoomBlockedCollectors(room);
    const next = action === 'block'
      ? [...cur.filter(x => x.toLowerCase() !== collector.toLowerCase()), collector]
      : cur.filter(x => x.toLowerCase() !== collector.toLowerCase());
    const saved = await saveRoomBlockedCollectors(room, next);
    if (saved.ok) {
      io.to(room).emit('collectors-updated', { room, blocked: saved.blocked });
      await emitServerRoomSyncSignal(room, 'collector_access', `🛡️ সহকারী এক্সেস আপডেট: ${collector} (${action})`, {
        collector,
        action,
        blocked: saved.blocked
      }, { senderName: 'কোঅর্ডিনেটর', senderClient: 'bookmarklet', senderId: 'collector_admin' });
    }
    res.status(saved.ok ? 200 : 502).json({
      success: saved.ok,
      room,
      blocked: saved.blocked,
      ...(saved.error ? { error: saved.error } : {})
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/events-ticket', (req, res) => {
  const body = req.body || {};
  const room = normalizeRoomCode(body.room || body.roomCode || req.headers['x-fc-room'] || 'FC-101');
  const headerRoom = String(req.headers['x-fc-room'] || '').trim();
  if (headerRoom && normalizeRoomCode(headerRoom) !== room) {
    return res.status(403).json({ success: false, error: 'এই রুমের ইভেন্ট স্ট্রিম অনুমোদিত নয়।' });
  }
  const ticket = crypto.randomBytes(32).toString('hex');
  const ticketHash = crypto.createHash('sha256').update(ticket).digest('hex');
  const expiresAtMs = Date.now() + 60 * 1000;
  localEventTickets.set(ticketHash, { room, expiresAtMs });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ success: true, ticket, room, expiresAtMs });
});

const serverPairingCodeStore = new Map();
const pairingRateLimitStore = new Map();
const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const LOCAL_DEVICE_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function generateServerPairingCode(len = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
}

function allowPairingAttempt(req) {
  const key = String(req.ip || req.socket?.remoteAddress || 'unknown');
  const now = Date.now();
  const current = pairingRateLimitStore.get(key);
  if (!current || now - current.windowStartMs >= 5 * 60 * 1000) {
    pairingRateLimitStore.set(key, { windowStartMs: now, count: 1 });
    return true;
  }
  if (current.count >= 12) return false;
  current.count += 1;
  return true;
}

app.post('/api/pairing-code', (req, res) => {
  if (!allowPairingAttempt(req)) {
    res.setHeader('Retry-After', '300');
    return res.status(429).json({ success: false, error: 'অনেকবার পেয়ারিং চেষ্টা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।' });
  }
  const now = Date.now();
  for (const [k, v] of serverPairingCodeStore.entries()) {
    if (!v || now > Number(v.expiresAtMs || 0)) serverPairingCodeStore.delete(k);
  }
  const body = req.body || {};
  const room = normalizeRoomCode(body.room || body.roomCode || req.headers['x-fc-room'] || 'FC-101');
  if (req.authMethod === 'device_session') {
    return res.status(403).json({ success: false, error: 'পেয়ারিং কোড তৈরির জন্য কোঅর্ডিনেটর অ্যাক্সেস টোকেন প্রয়োজন।' });
  }
  if (!req.authIsAdmin) {
    const headerRoom = String(req.headers['x-fc-room'] || '').trim();
    if (headerRoom && normalizeRoomCode(headerRoom) !== room) {
      return res.status(403).json({ success: false, error: 'এই রুমের পেয়ারিং অনুমোদিত নয়।' });
    }
  }
  const pairing = {
    room,
    collectorName: String(body.collectorName || '').trim().slice(0, 64),
    createdAtMs: now,
    expiresAtMs: now + PAIRING_CODE_TTL_MS,
    used: false
  };
  const code = generateServerPairingCode(12);
  serverPairingCodeStore.set(code, pairing);
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ success: true, code, expiresAtMs: pairing.expiresAtMs, ttlSeconds: Math.round(PAIRING_CODE_TTL_MS / 1000) });
});

app.get('/api/pairing-code', (req, res) => {
  if (!allowPairingAttempt(req)) {
    res.setHeader('Retry-After', '300');
    return res.status(429).json({ success: false, error: 'অনেকবার পেয়ারিং চেষ্টা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।' });
  }
  res.setHeader('Cache-Control', 'no-store');
  const code = String(req.query.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code || code.length < 4 || code.length > 16) {
    return res.status(400).json({ success: false, error: 'সঠিক পেয়ারিং কোড দিন।' });
  }
  const rec = serverPairingCodeStore.get(code) || null;
  if (!rec) {
    return res.status(404).json({ success: false, error: 'পেয়ারিং কোড পাওয়া যায়নি বা ইতিমধ্যে ব্যবহৃত হয়েছে।' });
  }
  serverPairingCodeStore.delete(code);
  if (Date.now() > Number(rec.expiresAtMs || 0)) {
    return res.status(410).json({ success: false, error: 'পেয়ারিং কোডের মেয়াদ (৫ মিনিট) শেষ হয়েছে।' });
  }
  const sessionToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
  const expiresAtMs = Date.now() + LOCAL_DEVICE_SESSION_TTL_MS;
  localDeviceSessions.set(tokenHash, {
    room: normalizeRoomCode(rec.room),
    scopes: ['applications', 'cards', 'houses', 'room', 'ocr'],
    expiresAtMs
  });
  return res.json({
    success: true,
    sessionToken,
    expiresAtMs,
    room: normalizeRoomCode(rec.room),
    collectorName: String(rec.collectorName || '').slice(0, 64)
  });
});

// Get local server status and network info
app.get('/api/info', (req, res) => {
  res.json({
    status: 'online',
    storage: 'local-json',
    cloneAppVersion: '3.2.0',
    primaryOrigin: 'https://familycard-10n.pages.dev',
    port: PORT,
    ...(req.authIsAdmin ? {
      localIps: getLocalIpAddresses(),
      hasEnvApiKey: Boolean(process.env.GEMINI_API_KEY),
      hasDeepSeekKey: Boolean(process.env.DEEPSEEK_API_KEY)
    } : {}),
    bdtPerUsd: BDT_PER_USD,
    deepSeekPeakNow: isDeepSeekPeakUtc(),
    pricing: AI_MODEL_CATALOG,
    features: ['room_messaging', 'cloud_room_sync', 'realtime_sse', 'nid_data_share', 'summary_share', 'survey_timer', 'survey_applications_queue', 'collector_roster_control']
  });
});

app.use('/api', (req, res) => {
  res.status(404).json({ success: false, error: `Unknown API route: ${req.method} ${req.originalUrl}` });
});

// Socket.io Real-time connection for cross-device sync & room messaging
io.on('connection', (socket) => {
  console.log(`[Socket Connected] ID: ${socket.id}`);

  // Device joining a specific sync room
  socket.on('join-room', async (roomOrInfo) => {
    const rawRoom = typeof roomOrInfo === 'object' && roomOrInfo ? roomOrInfo.room : roomOrInfo;
    const cleanRoom = normalizeRoomCode(rawRoom);
    const sockPeerId = String((typeof roomOrInfo === 'object' && roomOrInfo?.clientId) || `sock_${socket.id}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    const sockPeerName = String((typeof roomOrInfo === 'object' && roomOrInfo?.clientName) || 'ডিভাইস').slice(0, 50);
    const sockPeerType = String((typeof roomOrInfo === 'object' && roomOrInfo?.clientType) || 'companion').slice(0, 24);
    socket.data.peerId = sockPeerId;
    // Leave any previously joined rooms so switching rooms never causes cross-room bleed
    for (const prevRoom of socket.rooms) {
      if (prevRoom !== socket.id && prevRoom !== cleanRoom) {
        socket.leave(prevRoom);
        roomPeersStore.get(prevRoom)?.delete(sockPeerId);
        const remPeers = getActiveRoomPeers(prevRoom);
        const rem = Math.max(io.sockets.adapter.rooms.get(prevRoom)?.size || 0, remPeers.length);
        io.to(prevRoom).emit('room-presence', { room: prevRoom, peerCount: rem, peers: remPeers });
      }
    }
    socket.join(cleanRoom);
    console.log(`[Socket ${socket.id}] joined room: ${cleanRoom}`);
    const mergedPeers = touchRoomPeer(cleanRoom, sockPeerId, sockPeerName, sockPeerType);
    const peerCount = Math.max(io.sockets.adapter.rooms.get(cleanRoom)?.size || 1, mergedPeers.length);
    let history = roomMessagesStore.get(cleanRoom) || [];
    if (history.length === 0) {
      const storedList = await loadStoredRoomMessages(cleanRoom).catch(() => []);
      storedList.forEach((m) => appendRoomMessageInMemory(m, cleanRoom));
      history = roomMessagesStore.get(cleanRoom) || [];
    }
    socket.emit('room-joined', { room: cleanRoom, peerCount, peers: mergedPeers, history });
    io.to(cleanRoom).emit('room-presence', { room: cleanRoom, peerCount, peers: mergedPeers });
    socket.to(cleanRoom).emit('peer-connected', { id: socket.id, room: cleanRoom, peerCount, peers: mergedPeers });
  });

  // Cross-device room chat / NID data / summary message
  socket.on('room-message', (rawPayload, ack) => {
    try {
      const msg = appendRoomMessageInMemory(rawPayload || {}, rawPayload?.room);
      io.to(msg.room).emit('room-message', msg);
      saveRoomMessageToStore(msg);
      if (typeof ack === 'function') ack({ success: true, message: msg });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, error: err.message });
    }
  });

  socket.on('clear-room-messages', (rawPayload) => {
    const room = normalizeRoomCode(typeof rawPayload === 'string' ? rawPayload : rawPayload?.room);
    const clearedAt = Date.now();
    roomMessagesStore.set(room, []);
    saveRoomClearedAtToStore(room, clearedAt);
    io.to(room).emit('room-cleared', { room, ts: clearedAt });
  });

  // Mobile device sending image for processing and forwarding
  socket.on('scan-nid', async (payload) => {
    let targetRoom = 'FC-101';
    try {
      if (!payload || typeof payload !== 'object') {
        socket.emit('ocr-status', { status: 'error', error: 'Invalid OCR payload.' });
        return;
      }
      const { image, room, apiKey, deepseekApiKey, aiProvider, defaultKeySlot, geminiModel, deepseekModel } = payload;
      targetRoom = normalizeRoomCode(room);
      if (!image) {
        socket.emit('ocr-status', { status: 'error', error: 'No image provided.' });
        return;
      }
      const usingServerKey = !String(apiKey || '').trim() && !String(deepseekApiKey || '').trim();
      if (!verifyCollectorTokenIfConfigured(payload, usingServerKey)) {
        socket.emit('ocr-status', { status: 'error', error: 'অ্যাসিস্ট্যান্ট টোকেন সঠিক নয় বা বাতিল করা হয়েছে।' });
        return;
      }
      const colName = String(payload.collectorName || payload.collector_name || payload.senderName || '').trim();
      if (colName && targetRoom) {
        const blocked = await getRoomBlockedCollectors(targetRoom).catch(() => []);
        if (blocked.some(b => b.toLowerCase() === colName.toLowerCase())) {
          socket.emit('ocr-status', { status: 'error', error: `সহকারী "${colName}"-এর এক্সেস কোঅর্ডিনেটর কর্তৃক স্থগিত করা হয়েছে।` });
          return;
        }
      }

      console.log(`[OCR Request] Received image for room: ${targetRoom}`);
      socket.emit('ocr-status', { status: 'processing', message: 'AI ডকুমেন্ট বিশ্লেষণ করছে...' });

      const extracted = await extractNidWithAI(image, apiKey, {
        mimeType: payload.mimeType,
        docType: payload.docType,
        aiProvider,
        defaultKeySlot,
        geminiModel,
        deepseekModel,
        deepseekApiKey,
        maritalStatus: payload.maritalStatus,
        religion: payload.religion,
        mobileNumber: payload.mobileNumber,
        familyId: payload.familyId
      });
      console.log(`[OCR Success] Extracted:`, extracted.name_bn || extracted.name_en, extracted.nid_number || extracted.birth_reg_no);

      // Persist card summary locally
      syncCardToStore(extracted);

      // Broadcast extracted data to all devices in the room (including extension on PC)
      const enrichedExtracted = {
        ...extracted,
        ...(payload.survey_started_at_ms ? { survey_started_at_ms: Number(payload.survey_started_at_ms) } : {}),
        ...(payload.survey_session_id ? { survey_session_id: String(payload.survey_session_id) } : {})
      };
      io.to(targetRoom).emit('nid-data-extracted', {
        success: true,
        data: enrichedExtracted,
        timestamp: new Date().toISOString()
      });

      // Share scanned card in room message stream as well
      const scanMsg = appendRoomMessageInMemory({
        room: targetRoom,
        type: 'nid_data',
        text: `🪪 স্ক্যান: ${enrichedExtracted.name_bn || enrichedExtracted.name_en || ''} (${enrichedExtracted.doc_number || enrichedExtracted.nid_number || enrichedExtracted.birth_reg_no || ''})`,
        payload: enrichedExtracted,
        senderName: payload.senderName || 'মোবাইল স্ক্যানার',
        senderClient: 'companion',
        senderId: String(payload.senderId || socket.id || '').slice(0, 64)
      }, targetRoom);
      io.to(targetRoom).emit('room-message', scanMsg);
      saveRoomMessageToStore(scanMsg);

      socket.emit('ocr-status', { status: 'completed', data: extracted });
    } catch (err) {
      console.error('[OCR Failure]:', err.message);
      socket.emit('ocr-status', { status: 'error', error: err.message });
      io.to(targetRoom).emit('nid-data-extracted', {
        success: false,
        error: err.message
      });
    }
  });

  socket.on('disconnecting', () => {
    const sockPeerId = socket.data?.peerId || `sock_${socket.id}`;
    for (const r of socket.rooms) {
      if (r === socket.id) continue;
      roomPeersStore.get(r)?.delete(sockPeerId);
      const remPeers = getActiveRoomPeers(r);
      const remaining = Math.max(0, (io.sockets.adapter.rooms.get(r)?.size || 1) - 1, remPeers.length);
      socket.to(r).emit('room-presence', { room: r, peerCount: remaining, peers: remPeers });
    }
  });

  socket.on('disconnect', () => {
    console.log(`[Socket Disconnected] ID: ${socket.id}`);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIpAddresses();
  console.log('====================================================');
  console.log('🚀 FamilyCard NID OCR & Auto-Fill Bridge is Running!');
  console.log(`📡 Local PC:     http://localhost:${PORT}`);
  ips.forEach((ip) => {
    console.log(`📱 Mobile Device: http://${ip}:${PORT}`);
  });
  console.log('====================================================');
});
