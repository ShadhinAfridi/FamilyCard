// Helper to normalize Bengali numerals (০-৯) to English (0-9)
function normalizeDigits(str) {
  if (!str) return '';
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(str).replace(/[০-৯]/g, d => {
    const idx = bn.indexOf(d);
    return idx !== -1 ? idx : d;
  });
}

function toBnDigits(num) {
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(num ?? '').replace(/[0-9]/g, (d) => bn[Number(d)] ?? d);
}

// Client Application for Mobile NID Scanner
let socket = null;
let currentStream = null;
let currentMode = 'camera'; // 'camera' or 'gallery'
let selectedFileBase64 = null;

const elStatus = document.getElementById('connectionStatus');
const elRoomCode = document.getElementById('roomCode');
const elDeviceName = document.getElementById('deviceName');
const elBtnCopyRoomLink = document.getElementById('btnCopyRoomLink');
const elProvider = document.getElementById('aiProvider');
const elDefaultKeySlot = document.getElementById('defaultKeySlot');
const elGeminiModel = document.getElementById('geminiModel');
const elDeepSeekModel = document.getElementById('deepseekModel');
const elCostPreview = document.getElementById('aiCostPreview');
const elApiKey = document.getElementById('apiKey');
const elDeepSeekKey = document.getElementById('deepseekApiKey');
const elBtnSaveDefaults = document.getElementById('btnSaveDefaults');
const elSaveDefaultsMsg = document.getElementById('saveDefaultsMsg');
const btnConnect = document.getElementById('btnConnect');

const elChatRoomLabel = document.getElementById('chatRoomLabel');
const elChatPeersPill = document.getElementById('chatPeersPill');
const elRoomPeersStatus = document.getElementById('roomPeersStatus');
const elBtnJumpChat = document.getElementById('btnJumpChat');
const elChatUnreadBadge = document.getElementById('chatUnreadBadge');
const elRoomChatFeed = document.getElementById('roomChatFeed');
const elChatMsgInput = document.getElementById('chatMsgInput');
const elBtnChatSend = document.getElementById('btnChatSend');
const elBtnChatRefresh = document.getElementById('btnChatRefresh');
const elBtnChatClear = document.getElementById('btnChatClear');
const elBtnChatShareLastNid = document.getElementById('btnChatShareLastNid');
const elBtnShareResultRoom = document.getElementById('btnShareResultRoom');
const elChatReplyBar = document.getElementById('chatReplyBar');
const elChatReplyText = document.getElementById('chatReplyText');
const elBtnChatCancelReply = document.getElementById('btnChatCancelReply');

const EDGE_ROOM_API = 'https://familycard-10n.pages.dev/api/v2/room-messages';
const EDGE_EVENTS_API = 'https://familycard-10n.pages.dev/api/v2/events';
const EDGE_EVENTS_TICKET_API = 'https://familycard-10n.pages.dev/api/v2/events-ticket';
const EDGE_PAIRING_API = 'https://familycard-10n.pages.dev/api/pairing-code';
const EDGE_ERROR_LOGS_API = 'https://familycard-10n.pages.dev/api/v2/error-logs';
const EDGE_SURVEY_TIMER_API = 'https://familycard-10n.pages.dev/api/v2/survey-timer';
const EDGE_HOUSES_API = 'https://familycard-10n.pages.dev/api/v2/houses';
const WEB_DEVICE_SESSION_KEY = 'fc_web_device_session_v1';
const ROOM_DEVICE_SESSION_PREFIX = 'fc_device_session_v1:';
const isStaticHost = /(?:^|\.)github\.io$/i.test(window.location.hostname || '');
const fcBroadcastChan = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('fc_realtime_sync_v1') : null;

function getStoredRoomSession(room, legacyKey) {
  const targetRoom = normalizeRoomCode(room);
  const persistentKey = `${ROOM_DEVICE_SESSION_PREFIX}${targetRoom}`;
  const isValid = (session) => session
    && session.token
    && Number(session.expiresAtMs || 0) > Date.now()
    && normalizeRoomCode(session.room) === targetRoom;
  try {
    const saved = JSON.parse(localStorage.getItem(persistentKey) || 'null');
    if (isValid(saved)) return saved;
    if (saved) localStorage.removeItem(persistentKey);
    const legacy = JSON.parse(sessionStorage.getItem(legacyKey) || 'null');
    if (!isValid(legacy)) {
      if (legacy) sessionStorage.removeItem(legacyKey);
      return null;
    }
    localStorage.setItem(persistentKey, JSON.stringify(legacy));
    sessionStorage.removeItem(legacyKey);
    return legacy;
  } catch (_) {
    return null;
  }
}

function saveStoredRoomSession(room, session, legacyKey) {
  const targetRoom = normalizeRoomCode(room);
  localStorage.setItem(`${ROOM_DEVICE_SESSION_PREFIX}${targetRoom}`, JSON.stringify(session));
  try { sessionStorage.removeItem(legacyKey); } catch (_) {}
}

function getRoomApiHeaders(room, extraHeaders = {}) {
  const savedRoom = typeof elRoomCode !== 'undefined' ? elRoomCode?.value : '';
  const targetRoom = normalizeRoomCode(room || savedRoom || 'FC-101');
  const headers = { ...extraHeaders, 'x-fc-room': targetRoom };
  const session = getStoredRoomSession(targetRoom, WEB_DEVICE_SESSION_KEY);
  if (session) headers['x-device-session'] = session.token;
  return headers;
}

function isLocalRoomRelay() {
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

function getRoomAuthRequiredMessage(room = normalizeRoomCode(elRoomCode?.value || 'FC-101')) {
  return `🔒 রুম ${room} সুরক্ষিত। অ্যাক্সেস টোকেন দিন এবং “নিরাপদে যুক্ত করুন” চাপুন।`;
}

function showRoomAuthRequired(room) {
  if (!elRoomPeersStatus) return;
  elRoomPeersStatus.style.background = '#fffbeb';
  elRoomPeersStatus.style.borderColor = '#fcd34d';
  elRoomPeersStatus.style.color = '#92400e';
  elRoomPeersStatus.textContent = getRoomAuthRequiredMessage(room);
}

const SURVEY_TIMER_STORAGE_KEY = 'fc_mobile_active_survey_timer_v1';
const SURVEY_TIMER_PENDING_KEY = 'fc_mobile_pending_survey_timers_v1';
const SURVEY_TIMER_HISTORY_KEY = 'fc_mobile_survey_timer_history_v1';

let activeWebSurveyTimer = null;
let webSurveyTickInterval = null;

function formatWebSurveyClock(totalSec = 0) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n) => toBnDigits(String(n).padStart(2, '0'));
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(rem)}`;
  return `${pad(mins)}:${pad(rem)}`;
}

function formatWebSurveyDurationLabel(totalSec = 0) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) return `${toBnDigits(hrs)} ঘঃ ${toBnDigits(mins)} মিঃ ${toBnDigits(rem)} সেঃ`;
  if (mins > 0) return `${toBnDigits(mins)} মিঃ ${toBnDigits(rem)} সেঃ`;
  return `${toBnDigits(sec)} সেঃ`;
}

function loadActiveWebSurveyTimer() {
  try {
    const raw = localStorage.getItem(SURVEY_TIMER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.sessionId ? parsed : null;
  } catch (_) {
    return null;
  }
}

function saveActiveWebSurveyTimer(state) {
  activeWebSurveyTimer = state;
  try {
    if (state) localStorage.setItem(SURVEY_TIMER_STORAGE_KEY, JSON.stringify(state));
    else localStorage.removeItem(SURVEY_TIMER_STORAGE_KEY);
  } catch (_) {}
}

function getWebSurveyElapsedSec(state = activeWebSurveyTimer, nowMs = Date.now()) {
  if (!state || !state.startedAtMs) return 0;
  if (state.status === 'ended') {
    if (typeof state.durationSec === 'number') return Math.max(0, state.durationSec);
    if (state.endedAtMs) return Math.max(0, Math.round((state.endedAtMs - state.startedAtMs) / 1000));
  }
  return Math.max(0, Math.round((nowMs - state.startedAtMs) / 1000));
}

function recordLocalSurveyTimerHistory(entry) {
  if (!entry || !entry.sessionId) return;
  try {
    const arr = JSON.parse(localStorage.getItem(SURVEY_TIMER_HISTORY_KEY) || '[]');
    const filtered = Array.isArray(arr) ? arr.filter((x) => x && x.sessionId !== entry.sessionId) : [];
    filtered.unshift(entry);
    localStorage.setItem(SURVEY_TIMER_HISTORY_KEY, JSON.stringify(filtered.slice(0, 60)));
  } catch (_) {}
}

function renderWebSurveyTimerUI() {
  const bar = document.getElementById('surveyTimerBar');
  const statusEl = document.getElementById('surveyTimerStatusText');
  const metaEl = document.getElementById('surveyTimerMeta');
  const clockEl = document.getElementById('surveyTimerClock');
  const btnEnd = document.getElementById('btnSurveyEnd');
  const btnStart = document.getElementById('btnSurveyStart');
  const modalBadge = document.getElementById('modalSurveyTimerBadge');

  const st = activeWebSurveyTimer;
  const elapsedSec = getWebSurveyElapsedSec(st);
  const clockText = formatWebSurveyClock(elapsedSec);
  const labelText = formatWebSurveyDurationLabel(elapsedSec);

  if (clockEl) clockEl.textContent = clockText;
  if (modalBadge) {
    modalBadge.textContent = st && st.status === 'running'
      ? `⏱️ চলমান জরিপ সময়কাল: ${clockText} (${labelText})`
      : (st && st.status === 'ended' ? `✅ পূর্ববর্তী জরিপ সময়: ${labelText}` : '⏱️ সার্ভে সময়কাল: ০০:০০');
  }

  if (!bar) return;
  bar.classList.remove('running', 'ended');
  if (st && st.status === 'running') {
    bar.classList.add('running');
    if (statusEl) statusEl.textContent = '⏱️ জরিপ চলছে (লাইভ)';
    const who = st.applicantName || st.docId || st.docNumber || '';
    if (metaEl) metaEl.textContent = who ? `${who} — সময় গণনা চলছে` : 'জরিপ শেষে "⏹️ শেষ" বা বাড়ি সেভ করুন';
    if (btnEnd) btnEnd.disabled = false;
    if (btnStart) btnStart.textContent = '🔄 রিস্টার্ট';
  } else if (st && st.status === 'ended') {
    bar.classList.add('ended');
    if (statusEl) statusEl.textContent = st.syncedToDb ? '✅ জরিপ সম্পন্ন (ডাটাবেসে সেভ)' : '✅ জরিপ সম্পন্ন';
    const who = st.applicantName || st.docId || st.docNumber || '';
    if (metaEl) metaEl.textContent = `${who ? `${who} • ` : ''}সময়: ${labelText}`;
    if (btnEnd) btnEnd.disabled = true;
    if (btnStart) btnStart.textContent = '▶️ নতুন সার্ভে';
  } else {
    if (statusEl) statusEl.textContent = '⏱️ নতুন জরিপের জন্য প্রস্তুত';
    if (metaEl) metaEl.textContent = 'নতুন বাড়ি যাচাই বা NID স্ক্যান শুরু করলেই সময় গণনা শুরু হবে';
    if (btnEnd) btnEnd.disabled = true;
    if (btnStart) btnStart.textContent = '▶️ শুরু';
  }
}

function stopWebSurveyTicker() {
  if (webSurveyTickInterval) {
    clearInterval(webSurveyTickInterval);
    webSurveyTickInterval = null;
  }
}

function startWebSurveyTicker() {
  stopWebSurveyTicker();
  if (!activeWebSurveyTimer || activeWebSurveyTimer.status !== 'running') return;
  webSurveyTickInterval = setInterval(() => {
    if (activeWebSurveyTimer && activeWebSurveyTimer.status === 'running') {
      renderWebSurveyTimerUI();
    } else {
      stopWebSurveyTicker();
    }
  }, 1000);
}

function startNewWebSurveyTimer(meta = {}) {
  const now = Date.now();
  const state = {
    sessionId: meta.sessionId || `srv_${now}_${Math.random().toString(36).slice(2, 7)}`,
    status: 'running',
    startedAtMs: Number(meta.startedAtMs) > 0 ? Number(meta.startedAtMs) : now,
    endedAtMs: null,
    durationSec: 0,
    durationMs: 0,
    durationLabel: '০ সেঃ',
    familyId: String(meta.familyId || '').trim(),
    docId: String(meta.docId || '').trim(),
    docNumber: String(meta.docNumber || '').trim(),
    applicantName: String(meta.applicantName || '').trim(),
    docType: String(meta.docType || '').trim(),
    startReason: String(meta.startReason || 'new_survey'),
    endReason: '',
    syncedToDb: false
  };
  saveActiveWebSurveyTimer(state);
  startWebSurveyTicker();
  renderWebSurveyTimerUI();
  return state;
}

function ensureWebSurveyTimerStarted(meta = {}) {
  const isStaleRunning = activeWebSurveyTimer
    && activeWebSurveyTimer.status === 'running'
    && activeWebSurveyTimer.startedAtMs > 1700000000000
    && (Date.now() - activeWebSurveyTimer.startedAtMs) > 6 * 3600 * 1000;
  if (!activeWebSurveyTimer || activeWebSurveyTimer.status === 'ended' || isStaleRunning) {
    return startNewWebSurveyTimer(meta);
  }
  let changed = false;
  for (const k of ['familyId', 'docId', 'docNumber', 'applicantName', 'docType']) {
    if (meta[k] && !activeWebSurveyTimer[k]) {
      activeWebSurveyTimer[k] = String(meta[k]).trim();
      changed = true;
    }
  }
  if (changed) {
    saveActiveWebSurveyTimer(activeWebSurveyTimer);
    renderWebSurveyTimerUI();
  }
  return activeWebSurveyTimer;
}

let isFlushingWebTimers = false;

async function syncWebSurveyTimerToDb(entry, opts = {}) {
  if (!entry || !entry.sessionId) return false;
  const clampedSec = Math.min(86400, Math.max(0, Math.round(Number(entry.durationSec) || 0)));
  const payload = {
    sessionId: entry.sessionId,
    familyId: entry.familyId || '',
    docId: entry.docId || entry.docNumber || entry.familyId || '',
    applicantName: entry.applicantName || '',
    docType: entry.docType || '',
    source: 'mobile_web',
    roomCode: normalizeRoomCode(elRoomCode?.value),
    deviceName: getDeviceName(),
    surveyStatus: entry.surveyStatus || 'COMPLETED',
    status: 'ended',
    readinessPct: entry.readinessPct || 0,
    startReason: entry.startReason || 'new_survey',
    endReason: entry.endReason || 'survey_ended',
    startedAtMs: entry.startedAtMs,
    endedAtMs: entry.endedAtMs,
    durationMs: entry.durationMs,
    durationSec: clampedSec,
    durationLabel: entry.durationLabel,
    skipDocPatch: Boolean(opts.skipDocPatch)
  };

  try {
    const q = JSON.parse(localStorage.getItem(SURVEY_TIMER_PENDING_KEY) || '[]');
    const next = q.filter((x) => x && x.sessionId !== payload.sessionId);
    next.push(payload);
    localStorage.setItem(SURVEY_TIMER_PENDING_KEY, JSON.stringify(next.slice(-30)));
  } catch (_) {}

  if (!opts.forceCloud) return false;
  let synced = false;
  try {
    const isLocalRelay = isLocalRoomRelay();
    const endpoints = isLocalRelay ? ['/api/v2/survey-timer', EDGE_SURVEY_TIMER_API] : [EDGE_SURVEY_TIMER_API];
    for (const apiEndpoint of endpoints) {
      const apiRes = await fetch(apiEndpoint, {
        method: 'POST',
        headers: getRoomApiHeaders(payload.room, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
        keepalive: true
      }).catch(() => null);
      if (apiRes && apiRes.ok) {
        synced = true;
        break;
      }
    }
  } catch (_) {}

  if (synced) {
    try {
      const q = JSON.parse(localStorage.getItem(SURVEY_TIMER_PENDING_KEY) || '[]');
      localStorage.setItem(SURVEY_TIMER_PENDING_KEY, JSON.stringify(q.filter((x) => x && x.sessionId !== payload.sessionId)));
    } catch (_) {}
  }
  return synced;
}

async function flushPendingWebSurveyTimers() {
  // Local-only survey timer mode (no background cloud POSTs)
}

async function endWebSurveyTimer(endReason = 'survey_ended', opts = {}) {
  if (!activeWebSurveyTimer) return null;
  if (activeWebSurveyTimer.status === 'ended' && !opts.forceUpdate) return activeWebSurveyTimer;

  const now = Number(opts.endedAtMs) > 0 ? Number(opts.endedAtMs) : Date.now();
  const endedAtMs = Math.max(activeWebSurveyTimer.startedAtMs, now);
  const durationMs = Math.max(0, endedAtMs - activeWebSurveyTimer.startedAtMs);
  const durationSec = Math.round(durationMs / 1000);
  const durationLabel = formatWebSurveyDurationLabel(durationSec);

  const finalState = {
    ...activeWebSurveyTimer,
    status: 'ended',
    endedAtMs,
    durationMs,
    durationSec,
    durationLabel,
    familyId: String(opts.familyId || activeWebSurveyTimer.familyId || '').trim(),
    docId: String(opts.docId || activeWebSurveyTimer.docId || activeWebSurveyTimer.docNumber || '').trim(),
    applicantName: String(opts.applicantName || activeWebSurveyTimer.applicantName || '').trim(),
    surveyStatus: String(opts.surveyStatus || activeWebSurveyTimer.surveyStatus || 'COMPLETED').trim(),
    endReason: String(endReason || 'survey_ended'),
    syncedToDb: false
  };
  saveActiveWebSurveyTimer(finalState);
  stopWebSurveyTicker();
  recordLocalSurveyTimerHistory(finalState);
  renderWebSurveyTimerUI();

  if (!opts.skipRemoteSync) {
    try {
      sendRoomMessage({
        type: 'survey_timer_ended',
        text: `⏱️ জরিপ সম্পন্ন: ${finalState.applicantName || finalState.docId || 'জরিপ'} (${finalState.durationLabel})`,
        payload: {
          sessionId: finalState.sessionId,
          familyId: finalState.familyId,
          docId: finalState.docId,
          applicantName: finalState.applicantName,
          endedAtMs: finalState.endedAtMs,
          durationSec: finalState.durationSec,
          durationLabel: finalState.durationLabel,
          endReason: finalState.endReason
        },
        silent: true
      });
    } catch (_) {}
    const synced = await syncWebSurveyTimerToDb(finalState, { skipDocPatch: Boolean(opts.skipDocPatch) });
    if (activeWebSurveyTimer && activeWebSurveyTimer.sessionId === finalState.sessionId) {
      activeWebSurveyTimer.syncedToDb = synced;
      saveActiveWebSurveyTimer(activeWebSurveyTimer);
      renderWebSurveyTimerUI();
    }
  }
  return finalState;
}

function renderWebSurveyTimerHistoryList(timers = []) {
  const statsEl = document.getElementById('surveyTimerStatsRow');
  const listEl = document.getElementById('surveyTimerHistoryList');
  if (!listEl || !statsEl) return;
  const list = Array.isArray(timers) ? timers : [];
  if (list.length === 0) {
    statsEl.textContent = '⏱️ এখনো কোনো সার্ভের সময় সংরক্ষিত হয়নি';
    listEl.innerHTML = '<div style="text-align:center; color:#64748b; font-size:0.75rem; padding:10px;">প্রথম সার্ভে সম্পন্ন হলে এখানে তালিকা দেখাবে</div>';
    return;
  }
  const totalSec = list.reduce((acc, t) => acc + (Number(t.durationSec) || 0), 0);
  const avgSec = Math.round(totalSec / list.length);
  statsEl.textContent = `📊 মোট ${toBnDigits(list.length)}টি জরিপ • গড় সময়: ${formatWebSurveyDurationLabel(avgSec)}`;
  listEl.innerHTML = list.slice(0, 20).map((t) => {
    const name = t.applicantName || t.docId || t.familyId || 'জরিপ';
    const timeStr = t.endedAtMs ? new Date(t.endedAtMs).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' }) : '';
    const dur = t.durationLabel || formatWebSurveyDurationLabel(t.durationSec || 0);
    return `
      <div class="timer-history-item">
        <div style="min-width:0;">
          <div style="font-weight:700; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">👤 ${escapeHtml(name)}${t.docId ? ` <small style="color:#64748b;">(${escapeHtml(t.docId)})</small>` : ''}</div>
          <div style="font-size:0.68rem; color:#64748b;">${escapeHtml(t.source || '')} • ${escapeHtml(timeStr)}</div>
        </div>
        <span style="font-weight:800; color:#0369a1; white-space:nowrap;">⏱️ ${escapeHtml(dur)}</span>
      </div>
    `;
  }).join('');
}

async function fetchWebSurveyTimerHistory() {
  let localHist = [];
  try {
    const raw = JSON.parse(localStorage.getItem(SURVEY_TIMER_HISTORY_KEY) || '[]');
    if (Array.isArray(raw)) localHist = raw;
  } catch (_) {}
  try {
    const isLocalRelay = isLocalRoomRelay();
    const endpoints = isLocalRelay ? ['/api/v2/survey-timer', EDGE_SURVEY_TIMER_API] : [EDGE_SURVEY_TIMER_API];
    let remote = [];
    for (const baseEp of endpoints) {
      const room = normalizeRoomCode(elRoomCode?.value || 'FC-101');
      const r = await fetch(`${baseEp}?limit=100`, {
        cache: 'no-store',
        headers: getRoomApiHeaders(room)
      }).catch(() => null);
      if (!r || !r.ok) continue;
      const data = await r.json().catch(() => ({}));
      if (data && data.success && Array.isArray(data.timers)) {
        remote = data.timers;
        break;
      }
    }
    const merged = new Map();
    for (const item of [...localHist, ...remote]) {
      if (item && item.sessionId) merged.set(item.sessionId, item);
    }
    const sorted = Array.from(merged.values()).sort((a, b) => (b.endedAtMs || 0) - (a.endedAtMs || 0));
    renderWebSurveyTimerHistoryList(sorted);
  } catch (_) {
    renderWebSurveyTimerHistoryList(localHist);
  }
}

const MY_CLIENT_ID = (() => {
  let rawSaved = '';
  try { rawSaved = String(localStorage.getItem('fc_client_id') || ''); } catch (_) {}
  const saved = rawSaved.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24);
  if (saved && saved.startsWith('web_')) {
    if (saved !== rawSaved) {
      try { localStorage.setItem('fc_client_id', saved); } catch (_) {}
    }
    return saved;
  }
  const id = 'web_' + Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(0, 8).padEnd(6, '0');
  try { localStorage.setItem('fc_client_id', id); } catch (_) {}
  return id;
})();

const _telemetryErrorCooldown = new Map();
const TELEMETRY_COOLDOWN_MS = 10000;

async function logTelemetryError(level = 'error', stage = 'general', message = '', detail = '') {
  try {
    const normStage = String(stage || 'general');
    const normMsg = String(message || 'Unknown error').slice(0, 800);
    const dedupeKey = `${normStage}|${normMsg}`;
    const now = Date.now();
    const lastSent = _telemetryErrorCooldown.get(dedupeKey) || 0;
    if (now - lastSent < TELEMETRY_COOLDOWN_MS) return;
    _telemetryErrorCooldown.set(dedupeKey, now);
    if (_telemetryErrorCooldown.size > 60) {
      for (const [k, ts] of _telemetryErrorCooldown.entries()) {
        if (now - ts >= TELEMETRY_COOLDOWN_MS) _telemetryErrorCooldown.delete(k);
      }
    }
    const entry = {
      id: `web_${now}_${Math.random().toString(36).slice(2, 6)}`,
      source: 'web-scanner',
      level: String(level || 'error'),
      stage: normStage,
      message: normMsg,
      detail: String(detail || '').slice(0, 1200),
      ts: now,
      createdAt: new Date(now).toISOString()
    };
    try {
      const list = JSON.parse(localStorage.getItem('fc_error_logs') || '[]');
      list.unshift(entry);
      if (list.length > 50) list.length = 50;
      localStorage.setItem('fc_error_logs', JSON.stringify(list));
    } catch (_) {}
    // /api/error-logs is strictly admin-only on Worker; keep non-admin telemetry local-only to avoid 403 noise
  } catch (_) {}
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('error', (ev) => {
    const stack = (ev?.error && ev.error.stack) ? ` | ${String(ev.error.stack).slice(0, 700)}` : '';
    logTelemetryError('error', 'window.onerror', ev?.message || 'Script error', `${ev?.filename || ''}:${ev?.lineno || ''}:${ev?.colno || ''}${stack}`);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason;
    const stack = (reason && typeof reason === 'object' && reason.stack) ? String(reason.stack).slice(0, 700) : '';
    logTelemetryError('error', 'unhandledrejection', (reason && reason.message) || String(reason || 'Promise rejection'), stack);
  });
}

let lastExtractedNid = null;
const roomMsgMap = new Map();
let lastRoomMetaSig = '';
let lastClearedAtMs = 0;
let lastSeenRoomMsgTs = 0;
let lastSeenAppsVer = 0;
let lastSeenHousesVer = 0;
let lastSeenTimersVer = 0;
let roomBootstrapped = false;
let roomJoinDebounce = null;
let pendingReplyMsg = null;
let roomPollTimer = null;
let roomEventSource = null;
let roomEventSourceRoom = '';
let sseLastEventAtMs = 0;
let sseReconnectTimer = null;
let observerRefreshDebounce = null;
let housesRefreshDebounce = null;
let unreadBadgeTimer = null;
let roomFetchInFlight = false;
let roomFetchTarget = '';
let roomFetchSeq = 0;
let lastJoinedRoom = '';
let socketOcrTimeout = null;

function scheduleObserverRefresh(delayMs = 100) {
  if (observerRefreshDebounce) return;
  observerRefreshDebounce = setTimeout(() => {
    observerRefreshDebounce = null;
    if (typeof fetchTeamObserverApplications === 'function') {
      fetchTeamObserverApplications();
    }
  }, delayMs);
}

function scheduleHousesDeltaRefresh(delayMs = 180) {
  if (housesRefreshDebounce) return;
  housesRefreshDebounce = setTimeout(() => {
    housesRefreshDebounce = null;
    if (typeof fetchAllSurveyHouses === 'function') {
      fetchAllSurveyHouses({ deltaOnly: typeof surveyHousesMap !== 'undefined' && surveyHousesMap.size > 0 });
    }
  }, delayMs);
}

function emitLocalBroadcast(type, extra = {}) {
  try {
    if (fcBroadcastChan) {
      fcBroadcastChan.postMessage({
        type,
        room: normalizeRoomCode(elRoomCode?.value || 'FC-101'),
        senderId: MY_CLIENT_ID,
        ts: Date.now(),
        ...extra
      });
    }
  } catch (_) {}
}

function clearSocketOcrTimeout() {
  if (socketOcrTimeout) {
    clearTimeout(socketOcrTimeout);
    socketOcrTimeout = null;
  }
}

function normalizeRoomCode(room) {
  const clean = String(room || 'FC-101').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
  return clean || 'FC-101';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getDeviceName() {
  let saved = '';
  try { saved = localStorage.getItem('fc_device_name') || ''; } catch (_) {}
  return (elDeviceName && elDeviceName.value.trim()) || saved || 'মোবাইল-স্ক্যানার';
}

const BDT_PER_USD = 122;
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const MODEL_PRICING = {
  'gemini-3.1-flash-lite': { label: 'Gemini 3.1 Flash-Lite', inM: 0.25, outM: 1.50, est1k: 0.78, quota: '15 RPM / 500 RPD ফ্রি' },
  'gemini-3.5-flash-lite': { label: 'Gemini 3.5 Flash-Lite', inM: 0.30, outM: 2.50, est1k: 1.11, quota: '15 RPM / 500 RPD ফ্রি' },
  'gemini-3-flash-preview': { label: 'Gemini 3 Flash (Free)', inM: 0.50, outM: 3.00, est1k: 1.50, quota: '5 RPM / 20 RPD ফ্রি' },
  'gemma-4-26b-a4b-it': { label: 'Gemma 4 26B (Free)', inM: 0, outM: 0, est1k: 0, quota: '30 RPM / 14.4K RPD ফ্রি' },
  'gemma-4-31b-it': { label: 'Gemma 4 31B (Free)', inM: 0, outM: 0, est1k: 0, quota: '30 RPM / 14.4K RPD ফ্রি' },
  'gemini-3.8-flash': { label: 'Gemini 3.8 Flash', inM: 0.75, outM: 3.75, est1k: 2.53, quota: '5 RPM / 20 RPD ফ্রি' },
  'gemini-4-argon': { label: 'Gemini 4 Argon', inM: 2.00, outM: 10.00, est1k: 6.50, quota: '500 RPM / 5K RPD' },
  'deepseek-flash': { label: 'DeepSeek Flash', offInM: 0.15, offOutM: 0.60, peakInM: 0.30, peakOutM: 1.20 }
};

function isDeepSeekPeakNow() {
  const d = new Date();
  const day = d.getUTCDay();
  if (day < 1 || day > 5) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

function getSavedCostStats() {
  try {
    return JSON.parse(localStorage.getItem('fc_ocr_cost_stats') || '{}');
  } catch (_) {
    return {};
  }
}

function recordScanCostUsage(usage) {
  if (!usage || typeof usage.costUsd !== 'number') return null;
  const stats = getSavedCostStats();
  stats.totalScans = Number(stats.totalScans || 0) + 1;
  stats.totalUsd = Number((Number(stats.totalUsd || 0) + usage.costUsd).toFixed(7));
  stats.totalTokens = Number(stats.totalTokens || 0) + Number(usage.totalTokens || 0);
  stats.lastUsage = usage;
  try { localStorage.setItem('fc_ocr_cost_stats', JSON.stringify(stats)); } catch (_) {}
  renderCostPreview();
  return stats;
}

function renderCostPreview() {
  if (!elCostPreview) return;
  const strategy = elProvider ? elProvider.value : 'economy';
  const keySlot = elDefaultKeySlot ? elDefaultKeySlot.value : 'deepseek';
  const gemModel = elGeminiModel ? elGeminiModel.value : DEFAULT_GEMINI_MODEL;
  const gemSpec = MODEL_PRICING[gemModel] || MODEL_PRICING[DEFAULT_GEMINI_MODEL];
  const peak = isDeepSeekPeakNow();
  const ds1k = peak ? 0.76 : 0.38;
  const dsIn = peak ? 0.30 : 0.15;
  const dsOut = peak ? 1.20 : 0.60;
  const stats = getSavedCostStats();

  const useDsPrimary = strategy === 'deepseek' || (keySlot === 'deepseek' && (strategy === 'economy' || strategy === 'auto'));
  const isFreeMode = strategy === 'gemini_free' || gemSpec.est1k === 0;
  const activeTxt = useDsPrimary
    ? `<b>প্রাথমিক:</b> DeepSeek Flash (${peak ? '🟠 Peak' : '🟢 Off-Peak'}) • ~$${ds1k.toFixed(2)} (~৳${Math.round(ds1k * BDT_PER_USD)}) / ১,০০০ NID`
    : (isFreeMode
      ? `<b>🆓 ফ্রি মোড (৳০):</b> ${gemSpec.label} (${gemSpec.quota}) • অটো ফলব্যাক: 3.1 + 3.5 Lite (১,০০০/দিন) → 3 Flash / Gemma 4 (১৪.৪K/দিন)`
      : `<b>প্রাথমিক:</b> ${gemSpec.label} • ~$${gemSpec.est1k.toFixed(2)} (~৳${Math.round(gemSpec.est1k * BDT_PER_USD)}) / ১,০০০ NID (${gemSpec.quota})`);

  const rateTxt = isFreeMode
    ? '✨ ফ্রি Gemini API Key (AIzaSy... বা AQ....) দিয়ে ইমেজ/PDF OCR ও রুম স্ক্যান চলবে'
    : `💵 রেট/1M: ${gemSpec.label} <b>$${gemSpec.inM}/$${gemSpec.outM}</b> • DeepSeek <b>$${dsIn}/$${dsOut}</b>`;
  const spentTxt = stats.totalScans > 0
    ? `<br>📊 সেশন মোট: <b>$${Number(stats.totalUsd || 0).toFixed(5)}</b> (~৳${(Number(stats.totalUsd || 0) * BDT_PER_USD).toFixed(2)}) | ${stats.totalScans} স্ক্যান`
    : '';
  elCostPreview.innerHTML = `${activeTxt}<br>${rateTxt}${spentTxt}`;
}

function saveAiPreferences(showNotice = false) {
  try {
    if (elProvider) localStorage.setItem('fc_ai_provider', elProvider.value);
    if (elDefaultKeySlot) localStorage.setItem('fc_default_key_slot', elDefaultKeySlot.value);
    if (elGeminiModel) localStorage.setItem('fc_gemini_model', elGeminiModel.value);
    if (elDeepSeekModel) localStorage.setItem('fc_deepseek_model', elDeepSeekModel.value);
    if (elApiKey) localStorage.setItem('fc_gemini_api_key', elApiKey.value.trim());
    if (elDeepSeekKey) localStorage.setItem('fc_deepseek_api_key', elDeepSeekKey.value.trim());
  } catch (_) {
    if (showNotice && elSaveDefaultsMsg) {
      elSaveDefaultsMsg.textContent = '⚠️ ব্রাউজার সেটিংস সেভ করতে পারেনি। স্টোরেজ অনুমতি পরীক্ষা করুন।';
      elSaveDefaultsMsg.style.color = '#b91c1c';
      elSaveDefaultsMsg.style.display = 'block';
    }
    return;
  }
  renderCostPreview();
  if (showNotice && elSaveDefaultsMsg) {
    elSaveDefaultsMsg.textContent = '✅ ডিফল্ট API কী ও মডেল সেভ হয়েছে!';
    elSaveDefaultsMsg.style.color = '#15803d';
    elSaveDefaultsMsg.style.display = 'block';
    setTimeout(() => { elSaveDefaultsMsg.style.display = 'none'; }, 2200);
  }
}

const tabCamera = document.getElementById('tabCamera');
const tabGallery = document.getElementById('tabGallery');
const cameraContainer = document.getElementById('cameraContainer');
const uploadContainer = document.getElementById('uploadContainer');

const videoElement = document.getElementById('videoElement');
const photoCanvas = document.getElementById('photoCanvas');
const fileInput = document.getElementById('fileInput');
const dropZone = document.getElementById('dropZone');
const filePreview = document.getElementById('filePreview');
const filePreviewContainer = document.getElementById('filePreviewContainer');

const btnCapture = document.getElementById('btnCapture');
const loadingIndicator = document.getElementById('loadingIndicator');
const loadingMsg = document.getElementById('loadingMsg');

const resultCard = document.getElementById('resultCard');
const btnDismissResult = document.getElementById('btnDismissResult');

// Load saved room code (with ?room= URL override), device name, model defaults & API keys
try {
  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) {
    const cleanUrlRoom = normalizeRoomCode(urlRoom);
    elRoomCode.value = cleanUrlRoom;
    try { localStorage.setItem('fc_room_code', cleanUrlRoom); } catch (_) {}
  } else {
    const savedRoom = localStorage.getItem('fc_room_code');
    if (savedRoom) elRoomCode.value = normalizeRoomCode(savedRoom);
  }
} catch (_) {
  try {
    const savedRoom = localStorage.getItem('fc_room_code');
    if (savedRoom) elRoomCode.value = normalizeRoomCode(savedRoom);
  } catch (__) {}
}
lastJoinedRoom = normalizeRoomCode(elRoomCode.value);
if (elDeviceName) {
  try {
    elDeviceName.value = localStorage.getItem('fc_device_name') || 'মোবাইল-স্ক্যানার';
  } catch (_) {
    elDeviceName.value = 'মোবাইল-স্ক্যানার';
  }
  elDeviceName.addEventListener('change', () => {
    try { localStorage.setItem('fc_device_name', elDeviceName.value.trim() || 'মোবাইল-স্ক্যানার'); } catch (_) {}
  });
}
if (elChatRoomLabel) elChatRoomLabel.textContent = normalizeRoomCode(elRoomCode.value);
try {
  if (elApiKey) elApiKey.value = localStorage.getItem('fc_gemini_api_key') || '';
  if (elDeepSeekKey) elDeepSeekKey.value = localStorage.getItem('fc_deepseek_api_key') || '';
  if (localStorage.getItem('fc_ai_provider') && elProvider) {
    elProvider.value = localStorage.getItem('fc_ai_provider');
  }
  if (localStorage.getItem('fc_default_key_slot') && elDefaultKeySlot) {
    elDefaultKeySlot.value = localStorage.getItem('fc_default_key_slot');
  } else if (elDefaultKeySlot) {
    elDefaultKeySlot.value = 'deepseek';
  }
  if (!localStorage.getItem('fc_model_default_v2')) {
    const prevGem = localStorage.getItem('fc_gemini_model');
    if (!prevGem || prevGem === 'gemini-3.1-flash-lite') {
      localStorage.setItem('fc_gemini_model', DEFAULT_GEMINI_MODEL);
    }
    localStorage.setItem('fc_model_default_v2', '1');
  }
  const savedGemModel = localStorage.getItem('fc_gemini_model');
  if (elGeminiModel) {
    elGeminiModel.value = (savedGemModel && MODEL_PRICING[savedGemModel]) ? savedGemModel : DEFAULT_GEMINI_MODEL;
  }
  if (localStorage.getItem('fc_deepseek_model') && elDeepSeekModel) {
    elDeepSeekModel.value = localStorage.getItem('fc_deepseek_model');
  }
} catch (_) {
  if (elDefaultKeySlot) elDefaultKeySlot.value = 'deepseek';
  if (elGeminiModel) elGeminiModel.value = DEFAULT_GEMINI_MODEL;
}
[elProvider, elDefaultKeySlot, elGeminiModel, elDeepSeekModel].forEach((el) => {
  if (el) el.addEventListener('change', () => saveAiPreferences(false));
});
[elApiKey, elDeepSeekKey].forEach((el) => {
  if (el) el.addEventListener('change', () => saveAiPreferences(false));
});
const elBtnFreeGeminiPreset = document.getElementById('btnFreeGeminiPreset');
if (elBtnFreeGeminiPreset) {
  elBtnFreeGeminiPreset.addEventListener('click', () => {
    if (elProvider) elProvider.value = 'gemini_free';
    if (elDefaultKeySlot) elDefaultKeySlot.value = 'gemini';
    if (elGeminiModel) elGeminiModel.value = 'gemini-3.1-flash-lite';
    saveAiPreferences(true);
    if (elApiKey && !elApiKey.value.trim()) {
      elApiKey.focus();
      if (elSaveDefaultsMsg) {
        elSaveDefaultsMsg.textContent = '🆓 ফ্রি Gemini মোড চালু — নিচে আপনার ফ্রি Gemini API Key (AIza... বা AQ....) বসিয়ে সেভ করুন!';
        elSaveDefaultsMsg.style.color = '#0369a1';
        elSaveDefaultsMsg.style.display = 'block';
      }
    }
  });
}
if (elBtnSaveDefaults) {
  elBtnSaveDefaults.addEventListener('click', () => saveAiPreferences(true));
}
const elBtnPickUploadFile = document.getElementById('btnPickUploadFile');
if (elBtnPickUploadFile) {
  elBtnPickUploadFile.addEventListener('click', () => {
    const fi = document.getElementById('fileInput');
    if (fi) fi.click();
  });
}
const elBtnSecureLogoutWeb = document.getElementById('btnSecureLogoutWeb');
if (elBtnSecureLogoutWeb) {
  elBtnSecureLogoutWeb.addEventListener('click', async () => {
    const curRoom = normalizeRoomCode(elRoomCode ? elRoomCode.value : 'FC-101');
    try {
      const hdrs = getRoomApiHeaders(curRoom);
      const logoutUrl = isStaticHost ? 'https://familycard-10n.pages.dev/api/auth/logout' : '/api/auth/logout';
      await fetch(logoutUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...hdrs },
        body: JSON.stringify({ room: curRoom })
      }).catch(() => {});
    } catch (_) {}
    if (elApiKey) elApiKey.value = '';
    if (elDeepSeekKey) elDeepSeekKey.value = '';
    try {
      for (const k of Object.keys(localStorage || {})) {
        if (/^(?:fc_device_session_v1:|fc_gemini_api_key|fc_deepseek_api_key|fc_room_messages_)/.test(k)) {
          localStorage.removeItem(k);
        }
      }
      sessionStorage.removeItem('fc_gemini_api_key');
      sessionStorage.removeItem('fc_deepseek_api_key');
    } catch (_) {}
    if (elSaveDefaultsMsg) {
      elSaveDefaultsMsg.textContent = '🔒 নিরাপদ লগআউট সম্পন্ন — সেশন ও API কী মুছে ফেলা হয়েছে!';
      elSaveDefaultsMsg.style.color = '#991b1b';
      elSaveDefaultsMsg.style.display = 'block';
    }
  });
}
renderCostPreview();

function clearChatUnreadBadge() {
  if (!elChatUnreadBadge) return;
  elChatUnreadBadge.dataset.count = '0';
  elChatUnreadBadge.textContent = '0';
  elChatUnreadBadge.style.display = 'none';
}

function renderRoomChat() {
  if (!elRoomChatFeed) return;
  const wasNearBottom = elRoomChatFeed.scrollHeight <= elRoomChatFeed.clientHeight + 24
    || (elRoomChatFeed.scrollHeight - elRoomChatFeed.scrollTop - elRoomChatFeed.clientHeight) < 64;
  const msgs = Array.from(roomMsgMap.values())
    .filter(m => m.ts > lastClearedAtMs && m.type !== 'application_queued' && m.type !== 'application_status' && m.type !== 'collector_access')
    .sort((a, b) => a.ts - b.ts);
  if (msgs.length === 0) {
    elRoomChatFeed.innerHTML = '<div style="text-align:center; color:#475569; font-size:0.82rem; padding:18px 8px;">এখনো কোনো মেসেজ নেই। নিচে লিখে বা NID স্ক্যান শেয়ার করুন!</div>';
    return;
  }
  elRoomChatFeed.innerHTML = msgs.map((m) => {
    const isMine = m.senderId === MY_CLIENT_ID;
    const cls = m.type === 'nid_data' ? 'nid' : (m.type === 'summary' ? 'summary' : (isMine ? 'mine' : ''));
    const timeStr = new Date(m.ts).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
    let bodyHtml = '';
    if (m.replyTo && m.replyTo.preview) {
      bodyHtml += `<div style="font-size:0.73rem; color:#4338ca; background:#eef2ff; padding:3px 6px; border-left:2px solid #4f46e5; border-radius:4px; margin-bottom:4px;">↩️ <b>${escapeHtml(m.replyTo.senderName || '')}:</b> ${escapeHtml(m.replyTo.preview)}</div>`;
    }
    if (m.type === 'nid_data' && m.payload) {
      const p = m.payload;
      bodyHtml += `
        <div style="font-weight:700; color:#0f766e;">🪪 ${escapeHtml(p.name_bn || p.name_en || 'NID/BRC কার্ড')}</div>
        <div style="font-size:0.78rem; color:#334155;">নম্বর: <b>${escapeHtml(p.doc_number || p.nid_number || p.birth_reg_no || '-')}</b> • জন্ম: ${escapeHtml(p.dob || '-')}${p.mobile_number ? ` • 📱 ${escapeHtml(p.mobile_number)}` : ''}</div>
      `;
    } else if (m.type === 'summary' && m.payload) {
      const s = m.payload;
      bodyHtml += `<div style="font-weight:700; color:#1e40af;">📊 সারসংক্ষেপ (${escapeHtml(s.familyId || '-')}) • প্রস্তুতি ${escapeHtml(String(s.readinessPct ?? '-'))}%</div><div style="font-size:0.78rem; white-space:pre-wrap; margin-top:2px;">${escapeHtml(m.text)}</div>`;
    } else if (m.type === 'survey_house_saved' && m.payload) {
      const h = m.payload;
      const stTxt = h.survey_status === 'COMPLETED' ? '🟢 সম্পন্ন' : (h.survey_status === 'INCOMPLETE_BLOCKED' ? '🔴 ব্লকড' : (h.survey_status === 'IN_PROGRESS' ? '🔵 চলমান' : '🟠 বাকি সমস্যা'));
      bodyHtml += `
        <div style="font-weight:700; color:#0f766e;">📍 ${escapeHtml(h.ladyName || h.primary_lady_name_bn || 'বাড়ি সংরক্ষিত')} <span style="font-size:0.72rem;">(${stTxt})</span></div>
        <div style="font-size:0.76rem; color:#334155;">${h.village ? `🏠 ${escapeHtml(h.village)} • ` : ''}${h.contactPhone || h.mobile_number ? `📱 ${escapeHtml(h.contactPhone || h.mobile_number)} • ` : ''}${h.plusCode || h.plus_code ? `📍 ${escapeHtml(h.plusCode || h.plus_code)}` : ''}</div>
      `;
    } else {
      bodyHtml += `<div style="white-space:pre-wrap;">${escapeHtml(m.text)}</div>`;
    }
    const actionBtns = [];
    if (m.type === 'nid_data' && m.payload) {
      actionBtns.push(`<button type="button" class="chat-chip-btn primary" data-act="preview" data-mid="${escapeHtml(m.id)}">👁️ দেখুন</button>`);
    }
    if (m.type === 'survey_house_saved' && m.payload && Number.isFinite(Number(m.payload.lat)) && Number.isFinite(Number(m.payload.lng))) {
      actionBtns.push(`<button type="button" class="chat-chip-btn primary" data-act="view_house" data-mid="${escapeHtml(m.id)}">🗺️ ম্যাপে দেখুন</button>`);
    }
    actionBtns.push(`<button type="button" class="chat-chip-btn" data-act="copy" data-mid="${escapeHtml(m.id)}">📋 কপি</button>`);
    actionBtns.push(`<button type="button" class="chat-chip-btn" data-act="reply" data-mid="${escapeHtml(m.id)}">↩️</button>`);
    return `
      <div class="chat-bubble ${cls}">
        <div class="chat-meta">
          <b>${isMine ? 'আমি' : escapeHtml(m.senderName || 'ডিভাইস')} (${escapeHtml(m.senderClient || '')})</b>
          <span>${escapeHtml(timeStr)}</span>
        </div>
        ${bodyHtml}
        <div class="chat-actions">${actionBtns.join('')}</div>
      </div>
    `;
  }).join('');
  if (wasNearBottom) {
    elRoomChatFeed.scrollTop = elRoomChatFeed.scrollHeight;
  }
}

function handleIncomingRoomMessage(rawMsg, opts = {}) {
  if (!rawMsg || !rawMsg.id) return false;
  const ts = Number(rawMsg.ts || 0);
  if (ts <= lastClearedAtMs) return false;
  const isBootstrap = Boolean(opts && opts.isBootstrap);
  const skipRender = Boolean(opts && opts.skipRender);
  const existed = roomMsgMap.has(rawMsg.id);
  let mergedHouse = false;

  if (rawMsg.type === 'survey_house_saved' && rawMsg.payload && typeof rawMsg.payload === 'object') {
    const p = rawMsg.payload;
    const docId = String(p.docId || p.doc_id || p.family_id || p.nid_number || '').trim();
    if (docId && typeof mergeHouseIntoMap === 'function') {
      const existingHouse = typeof surveyHousesMap !== 'undefined' ? surveyHousesMap.get(docId) : null;
      const existingUpdMs = Date.parse(existingHouse?.updated_at || '') || 0;
      const incomingUpdMs = Date.parse(p.updated_at || '') || ts || 0;
      if (!existingHouse || !existingUpdMs || incomingUpdMs >= existingUpdMs) {
        mergeHouseIntoMap({ ...p, docId }, { preferIncoming: true });
        mergedHouse = true;
        if (!skipRender && typeof renderMapHouses === 'function') renderMapHouses();
        if (!existed && !isBootstrap && rawMsg.senderId !== MY_CLIENT_ID && typeof showMapToast === 'function') {
          showMapToast(`📍 লাইভ সিঙ্ক: ${p.ladyName || p.primary_lady_name_bn || docId}`);
        }
      }
    }
  }
  if (rawMsg.type === 'survey_timer_ended' && rawMsg.payload && rawMsg.senderId !== MY_CLIENT_ID) {
    const p = rawMsg.payload;
    if (
      !isBootstrap
      && activeWebSurveyTimer
      && activeWebSurveyTimer.status === 'running'
      && Number(p.endedAtMs || ts || 0) >= Number(activeWebSurveyTimer.startedAtMs || 0)
    ) {
      const sameSession = p.sessionId && p.sessionId === activeWebSurveyTimer.sessionId;
      const sameDoc = p.docId && (p.docId === activeWebSurveyTimer.docId || p.docId === activeWebSurveyTimer.docNumber);
      if (sameSession || sameDoc) {
        endWebSurveyTimer(p.endReason || 'portal_submitted', {
          endedAtMs: p.endedAtMs || ts || Date.now(),
          familyId: p.familyId || '',
          docId: p.docId || '',
          applicantName: p.applicantName || '',
          skipRemoteSync: true
        });
      }
    }
  }
  if ((rawMsg.type === 'application_queued' || rawMsg.type === 'application_status' || rawMsg.type === 'survey_house_saved' || rawMsg.type === 'collector_access') && !existed && !isBootstrap) {
    if (typeof scheduleObserverRefresh === 'function') {
      scheduleObserverRefresh(100);
    } else if (typeof fetchTeamObserverApplications === 'function') {
      fetchTeamObserverApplications();
    }
  }
  if (typeof lastSeenRoomMsgTs !== 'undefined' && ts > lastSeenRoomMsgTs) lastSeenRoomMsgTs = ts;
  roomMsgMap.set(rawMsg.id, rawMsg);
  if (!existed) {
    if (!skipRender) renderRoomChat();
    if (!isBootstrap && rawMsg.senderId !== MY_CLIENT_ID && elChatUnreadBadge && rawMsg.type !== 'survey_house_saved' && rawMsg.type !== 'survey_timer_ended' && rawMsg.type !== 'application_queued' && rawMsg.type !== 'application_status' && rawMsg.type !== 'collector_access') {
      const cur = Number(elChatUnreadBadge.dataset.count || 0) + 1;
      elChatUnreadBadge.dataset.count = String(cur);
      elChatUnreadBadge.textContent = String(cur);
      elChatUnreadBadge.style.display = 'inline-block';
    }
  }
  return mergedHouse;
}

function renderPeersStatus(peers = [], roomCode = normalizeRoomCode(elRoomCode.value)) {
  const list = Array.isArray(peers) ? peers : [];
  const hasSelf = list.some(p => p.id === MY_CLIENT_ID);
  const totalCount = hasSelf ? list.length : (list.length + 1);
  const others = list.filter(p => p.id !== MY_CLIENT_ID);

  if (others.length > 0) {
    const summaryNames = others.slice(0, 3).map((p) => {
      const tag = p.client === 'bookmarklet' ? 'বুকমার্কলেট' : (p.client === 'clone_app' ? 'ক্লোন ফর্ম' : (p.client === 'extension' ? 'এক্সটেনশন' : (p.client || 'ওয়েব')));
      return `${p.name || 'ডিভাইস'} (${tag})`;
    }).join(', ');
    const more = others.length > 3 ? ` +${others.length - 3}` : '';
    if (elRoomPeersStatus) {
      elRoomPeersStatus.style.background = '#ecfdf5';
      elRoomPeersStatus.style.borderColor = '#6ee7b7';
      elRoomPeersStatus.style.color = '#065f46';
      elRoomPeersStatus.textContent = `🟢 রুম ${roomCode}: ${totalCount}টি ডিভাইস যুক্ত — ${summaryNames}${more}`;
    }
    if (elChatPeersPill) {
      elChatPeersPill.style.background = '#dcfce7';
      elChatPeersPill.style.color = '#166534';
      elChatPeersPill.textContent = `🟢 ${totalCount} অনলাইন`;
    }
    updateStatus(true, socket && socket.connected ? `সার্ভার + রুম (${totalCount})` : `রুম সক্রিয় (${totalCount} ডিভাইস)`);
  } else {
    if (elRoomPeersStatus) {
      elRoomPeersStatus.style.background = '#fffbeb';
      elRoomPeersStatus.style.borderColor = '#fde68a';
      elRoomPeersStatus.style.color = '#92400e';
      elRoomPeersStatus.textContent = `🟡 রুম ${roomCode}-এ আপনি যুক্ত আছেন — বুকমার্কলেট/অন্য ব্রাউজারে একই রুম কোড লিখুন।`;
    }
    if (elChatPeersPill) {
      elChatPeersPill.style.background = '#fef3c7';
      elChatPeersPill.style.color = '#92400e';
      elChatPeersPill.textContent = '🟡 ১ অনলাইন';
    }
    updateStatus(true, socket && socket.connected ? 'সার্ভার + ক্লাউড' : `ক্লাউড রুম: ${roomCode}`);
  }
}

let _lastAppliedWebRemoteCfgVer = 0;

function applyWebRemoteAdminConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || typeof document === 'undefined') return;
  const ver = Number(cfg.configVer || 0);
  if (ver > 0 && ver === _lastAppliedWebRemoteCfgVer) return;
  _lastAppliedWebRemoteCfgVer = ver;
  window.__fcRemoteConfig = cfg;

  // 1. Surface Kill-Switch (Web App Maintenance Lock)
  const maintId = 'fcWebAdminMaintOverlay';
  let maintEl = document.getElementById(maintId);
  if (cfg.surfaces && cfg.surfaces.web === false) {
    if (!maintEl) {
      maintEl = document.createElement('div');
      maintEl.id = maintId;
      maintEl.style.cssText = 'position:fixed;inset:0;z-index:999999;background:rgba(11,30,59,0.96);color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;font-family:inherit;';
      document.body.appendChild(maintEl);
    }
    const msg = String(cfg.maintenanceMessage || 'সিস্টেম রক্ষণাবেক্ষণের কাজ চলছে।');
    maintEl.innerHTML = `<div style="max-width:460px;background:#16325c;border:1.5px solid rgba(45,212,191,0.45);border-radius:18px;padding:28px 24px;box-shadow:0 24px 60px rgba(0,0,0,0.45);"><div style="font-size:40px;margin-bottom:8px;">🛠️</div><h2 style="margin:0 0 10px;font-size:21px;">সিস্টেম সাময়িকভাবে বন্ধ আছে</h2><p style="margin:0 0 18px;font-size:14.5px;color:#e2e8f0;line-height:1.6;"></p><a href="/admin/" style="display:inline-block;padding:8px 14px;border-radius:9px;background:rgba(255,255,255,0.14);color:#99f6e4;text-decoration:none;font-size:12.5px;font-weight:700;">🛡️ অ্যাডমিন লগইন</a></div>`;
    const p = maintEl.querySelector('p');
    if (p) p.textContent = msg;
  } else if (maintEl) {
    maintEl.remove();
  }

  // 2. Global Announcement Banner
  const banId = 'fcWebAdminBanner';
  let banEl = document.getElementById(banId);
  const ann = cfg.announcement || {};
  const dismissedTs = Number(sessionStorage.getItem('fc_web_ann_dismissed_ts') || 0);
  if (ann.enabled && (ann.title || ann.text) && Number(ann.updatedAtMs || 0) !== dismissedTs) {
    const colors = {
      info: { bg: '#eff6ff', bd: '#93c5fd', fg: '#1e3a8a' },
      warning: { bg: '#fffbeb', bd: '#fcd34d', fg: '#92400e' },
      urgent: { bg: '#fef2f2', bd: '#f87171', fg: '#991b1b' },
      success: { bg: '#f0fdf4', bd: '#86efac', fg: '#166534' }
    }[ann.level] || { bg: '#eff6ff', bd: '#93c5fd', fg: '#1e3a8a' };
    if (!banEl) {
      banEl = document.createElement('div');
      banEl.id = banId;
      document.body.prepend(banEl);
    }
    banEl.style.cssText = `position:sticky;top:0;z-index:9999;background:${colors.bg};color:${colors.fg};border-bottom:2px solid ${colors.bd};padding:10px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13.5px;font-weight:700;`;
    banEl.innerHTML = `<div><span>📢 </span><span class="fc-ann-title"></span><span class="fc-ann-body" style="font-weight:500;"></span></div><button type="button" style="border:none;background:rgba(0,0,0,0.08);color:inherit;border-radius:6px;padding:3px 9px;cursor:pointer;font-weight:800;">✕</button>`;
    banEl.querySelector('.fc-ann-title').textContent = ann.title ? `${ann.title}: ` : '';
    banEl.querySelector('.fc-ann-body').textContent = ann.text || '';
    banEl.querySelector('button').onclick = () => {
      try { sessionStorage.setItem('fc_web_ann_dismissed_ts', String(ann.updatedAtMs || Date.now())); } catch (_) {}
      banEl.remove();
    };
  } else if (banEl && !ann.enabled) {
    banEl.remove();
  }

  // 3. Feature Flags & Forced AI Policy
  const feats = cfg.features || {};
  const radarSec = document.getElementById('liveNearbyRadarCard');
  if (radarSec) radarSec.style.display = feats.nearbyRadar === false ? 'none' : '';
  const ocrBtn = document.getElementById('btnCapture');
  if (ocrBtn) ocrBtn.disabled = feats.ocrEnabled === false;
  const provSel = document.getElementById('aiProvider');
  const modSel = document.getElementById('geminiModel');
  if (cfg.ai && cfg.ai.forceProvider) {
    if (provSel && cfg.ai.defaultProvider) {
      provSel.value = cfg.ai.defaultProvider;
      provSel.disabled = true;
    }
    if (modSel && cfg.ai.defaultGeminiModel) {
      modSel.value = cfg.ai.defaultGeminiModel;
      modSel.disabled = true;
    }
  } else {
    if (provSel) provSel.disabled = false;
    if (modSel) modSel.disabled = false;
  }
}

function reconcileServerMetaVersions(metaObj = {}, isInitial = false) {
  if (!metaObj || typeof metaObj !== 'object') return;
  if (metaObj.remoteConfig && typeof applyWebRemoteAdminConfig === 'function') {
    applyWebRemoteAdminConfig(metaObj.remoteConfig);
  }
  const appsV = Number(metaObj.apps_ver || 0);
  const housesV = Number(metaObj.houses_ver || 0);
  const timersV = Number(metaObj.timers_ver || 0);
  if (appsV > 0) {
    if (!isInitial && lastSeenAppsVer > 0 && appsV > lastSeenAppsVer) {
      scheduleObserverRefresh(90);
    }
    if (appsV > lastSeenAppsVer) lastSeenAppsVer = appsV;
  }
  if (housesV > 0) {
    if (!isInitial && lastSeenHousesVer > 0 && housesV > lastSeenHousesVer) {
      scheduleHousesDeltaRefresh(150);
    }
    if (housesV > lastSeenHousesVer) lastSeenHousesVer = housesV;
  }
  if (timersV > 0) {
    if (!isInitial && lastSeenTimersVer > 0 && timersV > lastSeenTimersVer) {
      const histPanel = document.getElementById('surveyTimerHistoryPanel');
      if (histPanel && histPanel.style.display !== 'none' && typeof fetchWebSurveyTimerHistory === 'function') {
        fetchWebSurveyTimerHistory();
      }
    }
    if (timersV > lastSeenTimersVer) lastSeenTimersVer = timersV;
  }
}

async function applyCloudMetaAndMaybeFetchMessages({ targetRoom, metaObj = null, peers = null, forceFull = false, source = 'edge' }) {
  const clearedAt = Number(metaObj?.cleared_at_ms ?? 0);
  const lastId = String(metaObj?.last_msg_id ?? '');
  const syncSeq = Number(metaObj?.sync_seq ?? 0);
  const sig = `${targetRoom}|${lastId}|${clearedAt}|${syncSeq}`;
  if (clearedAt > lastClearedAtMs) {
    lastClearedAtMs = clearedAt;
    if (clearedAt > lastSeenRoomMsgTs) lastSeenRoomMsgTs = clearedAt;
    for (const [k, v] of roomMsgMap.entries()) {
      if (v.ts <= lastClearedAtMs) roomMsgMap.delete(k);
    }
    renderRoomChat();
  }
  reconcileServerMetaVersions(metaObj || {}, !roomBootstrapped);
  const activePeers = Array.isArray(peers) ? peers : [];
  renderPeersStatus(activePeers, targetRoom);

  const needMessages = forceFull || !roomBootstrapped || sig !== lastRoomMetaSig;
  if (!needMessages) return true;

  if (source === 'edge' && roomBootstrapped && !forceFull) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tmr = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
    const sinceParam = lastSeenRoomMsgTs > 0 ? `&since=${encodeURIComponent(lastSeenRoomMsgTs)}` : '';
    const fullRes = await fetch(
      `${EDGE_ROOM_API}?room=${encodeURIComponent(targetRoom)}&metaOnly=0${sinceParam}`,
      {
        cache: 'no-store',
        headers: getRoomApiHeaders(targetRoom),
        ...(ctrl ? { signal: ctrl.signal } : {})
      }
    ).catch(() => null);
    if (tmr) clearTimeout(tmr);
    if (normalizeRoomCode(elRoomCode.value) !== targetRoom) return true;
    if (fullRes && fullRes.ok) {
      const fullJson = await fullRes.json().catch(() => ({}));
      if (Array.isArray(fullJson.messages)) {
        let anyHouse = false;
        fullJson.messages.forEach((m) => {
          if (handleIncomingRoomMessage(m, { isBootstrap: false, skipRender: true })) anyHouse = true;
        });
        renderRoomChat();
        if (anyHouse && typeof renderMapHouses === 'function') renderMapHouses();
      }
      if (Array.isArray(fullJson.peers)) {
        renderPeersStatus(fullJson.peers, targetRoom);
      }
      reconcileServerMetaVersions(fullJson.meta || {}, false);
      const fLast = String(fullJson.meta?.last_msg_id ?? lastId);
      const fCleared = Number(fullJson.meta?.cleared_at_ms ?? clearedAt);
      const fSeq = Number(fullJson.meta?.sync_seq ?? syncSeq);
      lastRoomMetaSig = `${targetRoom}|${fLast}|${fCleared}|${fSeq}`;
      roomBootstrapped = true;
      return true;
    }
  }
  return false;
}

function disconnectRoomEventStream() {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (roomEventSource) {
    try { roomEventSource.close(); } catch (_) {}
    roomEventSource = null;
  }
  roomEventSourceRoom = '';
}

let mainApiAuthBlockedRoom = '';
let mainApiQuotaBackoffUntilMs = 0;
let mainSseConsecutiveErrors = 0;

function resetMainApiCircuitBreaker() {
  mainApiAuthBlockedRoom = '';
  mainApiQuotaBackoffUntilMs = 0;
  mainSseConsecutiveErrors = 0;
}

function isMainApiPausedForRoom(targetRoom, force = false) {
  if (force) return false;
  const norm = normalizeRoomCode(targetRoom || elRoomCode?.value || 'FC-101');
  if (mainApiAuthBlockedRoom && mainApiAuthBlockedRoom === norm) return true;
  if (Date.now() < mainApiQuotaBackoffUntilMs) return true;
  if (!isLocalRoomRelay() && !getStoredRoomSession(norm, WEB_DEVICE_SESSION_KEY)) return true;
  return false;
}

function connectRoomEventStream(forceReconnect = false) {
  if (typeof EventSource === 'undefined' || document.hidden || navigator.onLine === false) return;
  const targetRoom = normalizeRoomCode(elRoomCode?.value || 'FC-101');
  if (isMainApiPausedForRoom(targetRoom, false)) {
    if (!isLocalRoomRelay() && !getStoredRoomSession(targetRoom, WEB_DEVICE_SESSION_KEY)) showRoomAuthRequired(targetRoom);
    return;
  }
  if (!forceReconnect && roomEventSource && roomEventSourceRoom === targetRoom && roomEventSource.readyState !== 2) {
    return;
  }
  disconnectRoomEventStream();
  const host = window.location.hostname;
  const isLocalRelay = host === 'localhost' || host === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  const sseBase = isLocalRelay ? '/api/events' : EDGE_EVENTS_API;
  const ticketApi = isLocalRelay ? '/api/events-ticket' : EDGE_EVENTS_TICKET_API;
  const peerName = getDeviceName();
  const headers = getRoomApiHeaders(targetRoom, { 'Content-Type': 'application/json' });
  if (!headers['x-device-session']) {
    showRoomAuthRequired(targetRoom);
    return;
  }
  fetch(ticketApi, {
    method: 'POST',
    headers,
    body: JSON.stringify({ room: targetRoom }),
    cache: 'no-store'
  }).then(async (ticketResponse) => {
    const ticketResult = await ticketResponse.json().catch(() => null);
    if (!ticketResponse.ok || !ticketResult?.success || !ticketResult.ticket) {
      if (ticketResponse.status === 401 || ticketResponse.status === 403) {
        mainApiAuthBlockedRoom = targetRoom;
        showRoomAuthRequired(targetRoom);
      } else if (ticketResponse.status === 405 || ticketResponse.status === 429 || (ticketResponse.ok && !ticketResult)) {
        mainApiQuotaBackoffUntilMs = Date.now() + 90000;
      }
      return;
    }
    if (normalizeRoomCode(elRoomCode?.value || 'FC-101') !== targetRoom) return;
    const sseUrl = `${sseBase}?room=${encodeURIComponent(targetRoom)}&ticket=${encodeURIComponent(ticketResult.ticket)}&since=${encodeURIComponent(lastSeenRoomMsgTs)}&peerId=${encodeURIComponent(MY_CLIENT_ID)}&peerName=${encodeURIComponent(peerName)}&peerClient=companion`;
    const es = new EventSource(sseUrl);
    roomEventSource = es;
    roomEventSourceRoom = targetRoom;
    es.addEventListener('sync', (ev) => {
      if (normalizeRoomCode(elRoomCode?.value || 'FC-101') !== targetRoom) return;
      sseLastEventAtMs = Date.now();
      mainSseConsecutiveErrors = 0;
      mainApiAuthBlockedRoom = '';
      let data = null;
      try { data = JSON.parse(ev.data || '{}'); } catch (_) { return; }
      if (!data || !data.success) return;
      const wasBoot = roomBootstrapped;
      const meta = data.meta || {};
      const clearedAt = Number(meta.cleared_at_ms || 0);
      if (clearedAt > lastClearedAtMs) {
        lastClearedAtMs = clearedAt;
        if (clearedAt > lastSeenRoomMsgTs) lastSeenRoomMsgTs = clearedAt;
        for (const [k, v] of roomMsgMap.entries()) {
          if (v.ts <= lastClearedAtMs) roomMsgMap.delete(k);
        }
        renderRoomChat();
      }
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        let anyHouse = false;
        data.messages.forEach((m) => {
          if (handleIncomingRoomMessage(m, { isBootstrap: !wasBoot, skipRender: true })) anyHouse = true;
        });
        renderRoomChat();
        if (anyHouse && typeof renderMapHouses === 'function') renderMapHouses();
      } else if (!wasBoot) {
        renderRoomChat();
      }
      reconcileServerMetaVersions(meta, !wasBoot);
      roomBootstrapped = true;
      lastRoomMetaSig = `${targetRoom}|${String(meta.last_msg_id || '')}|${clearedAt}|${Number(meta.sync_seq || 0)}`;
      if (Array.isArray(data.peers)) {
        renderPeersStatus(data.peers, targetRoom);
      }
    });
    es.addEventListener('reconnect', () => {
      if (roomEventSource === es) {
        disconnectRoomEventStream();
        mainSseConsecutiveErrors = 0;
        if (!document.hidden && navigator.onLine !== false && !isMainApiPausedForRoom(targetRoom, false)) {
          sseReconnectTimer = setTimeout(() => connectRoomEventStream(true), 12000);
        }
      }
    });
    es.onerror = () => {
      // Exponential backoff reconnect so closed/error streams never spam /api/events-ticket
      if (es.readyState === 2 && roomEventSource === es) {
        roomEventSource = null;
        mainSseConsecutiveErrors = Math.min(5, mainSseConsecutiveErrors + 1);
        const delayMs = Math.min(60000, 3500 * Math.pow(2, Math.max(0, mainSseConsecutiveErrors - 1)));
        if (!document.hidden && navigator.onLine !== false && !isMainApiPausedForRoom(targetRoom, false)) {
          sseReconnectTimer = setTimeout(() => connectRoomEventStream(true), delayMs);
        }
      }
    };
  }).catch(() => {
    if (normalizeRoomCode(elRoomCode?.value || 'FC-101') === targetRoom) {
      showRoomAuthRequired(targetRoom);
    }
  });
}

async function fetchCloudRoomMessages(forceFull = false) {
  if (document.hidden && !forceFull) return;
  const targetRoom = normalizeRoomCode(elRoomCode.value);
  if (isMainApiPausedForRoom(targetRoom, forceFull)) {
    if (!isLocalRoomRelay() && !getStoredRoomSession(targetRoom, WEB_DEVICE_SESSION_KEY)) showRoomAuthRequired(targetRoom);
    return;
  }
  // Skip redundant background HTTP poll when SSE delivered a fresh sync event within the last 18s
  if (!forceFull && roomBootstrapped && roomEventSource && roomEventSource.readyState === 1 && (Date.now() - sseLastEventAtMs) < 18000) {
    return;
  }
  if (roomFetchInFlight && (!forceFull || roomFetchTarget === targetRoom)) return;
  roomFetchInFlight = true;
  roomFetchTarget = targetRoom;
  const mySeq = ++roomFetchSeq;
  const peerName = getDeviceName();
  const isBootstrap = !roomBootstrapped;
  const useMetaOnly = roomBootstrapped && !forceFull;

  const fetchWithTimeout = async (u, init = {}, ms = 8000) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tmr = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    try {
      return await fetch(u, { ...init, ...(ctrl ? { signal: ctrl.signal } : {}) });
    } finally {
      if (tmr) clearTimeout(tmr);
    }
  };

  try {
    // 1. Primary: Cloudflare Edge API (zero 404s on brand-new rooms + atomic peer heartbeat)
    try {
      const edgeUrl = `${EDGE_ROOM_API}?room=${encodeURIComponent(targetRoom)}&metaOnly=${useMetaOnly ? '1' : '0'}&peerId=${encodeURIComponent(MY_CLIENT_ID)}&peerName=${encodeURIComponent(peerName)}&peerClient=companion`;
      const er = await fetchWithTimeout(edgeUrl, {
        cache: 'no-store',
        headers: getRoomApiHeaders(targetRoom)
      }, 8000);
      if (mySeq !== roomFetchSeq || normalizeRoomCode(elRoomCode.value) !== targetRoom) return;
      if (er.ok) {
        const ej = await er.json().catch(() => null);
        if (!ej) {
          mainApiQuotaBackoffUntilMs = Date.now() + 90000;
          return;
        }
        if (ej && ej.success) {
          mainApiAuthBlockedRoom = '';
          if (!useMetaOnly && Array.isArray(ej.messages)) {
            const mCleared = Number(ej.meta?.cleared_at_ms || 0);
            const mLast = String(ej.meta?.last_msg_id || '');
            if (mCleared > lastClearedAtMs) {
              lastClearedAtMs = mCleared;
              for (const [k, v] of roomMsgMap.entries()) {
                if (v.ts <= lastClearedAtMs) roomMsgMap.delete(k);
              }
            }
            let anyHouse = false;
            ej.messages.forEach((m) => {
              if (handleIncomingRoomMessage(m, { isBootstrap, skipRender: true })) anyHouse = true;
            });
            reconcileServerMetaVersions(ej.meta || {}, isBootstrap);
            roomBootstrapped = true;
            lastRoomMetaSig = `${targetRoom}|${mLast}|${mCleared}|${Number(ej.meta?.sync_seq || 0)}`;
            renderRoomChat();
            if (anyHouse && typeof renderMapHouses === 'function') renderMapHouses();
            renderPeersStatus(ej.peers || [], targetRoom);
            return;
          }
          const handled = await applyCloudMetaAndMaybeFetchMessages({
            targetRoom,
            metaObj: ej.meta || {},
            peers: ej.peers || [],
            forceFull,
            source: 'edge'
          });
          if (handled) return;
        }
      } else if (er.status === 401 || er.status === 403) {
        mainApiAuthBlockedRoom = targetRoom;
        showRoomAuthRequired(targetRoom);
        return;
      } else if (er.status === 405 || er.status === 429) {
        mainApiQuotaBackoffUntilMs = Date.now() + 90000;
        return;
      }
    } catch (_) {}

    if (elRoomPeersStatus) {
      elRoomPeersStatus.style.background = '#fef2f2';
      elRoomPeersStatus.style.borderColor = '#fecaca';
      elRoomPeersStatus.style.color = '#991b1b';
      elRoomPeersStatus.textContent = '⚠️ ক্লাউড রুমে সংযোগ করা যাচ্ছে না — ইন্টারনেট সংযোগ দেখুন।';
    }
    updateStatus(false, 'সংযোগ বিচ্ছিন্ন');
  } finally {
    if (mySeq === roomFetchSeq) {
      roomFetchInFlight = false;
    }
  }
}

async function sendRoomMessage({ type = 'text', text = '', payload = null, silent = false } = {}) {
  const room = normalizeRoomCode(elRoomCode.value);
  const ts = Date.now();
  const id = `m_${String(ts).padStart(14, '0')}_${Math.random().toString(36).slice(2, 7)}`;
  const deviceName = getDeviceName();
  const msg = {
    id,
    room,
    type,
    text: String(text || '').trim(),
    payload,
    senderName: deviceName,
    senderClient: 'companion',
    senderId: MY_CLIENT_ID,
    peerId: MY_CLIENT_ID,
    peerName: deviceName,
    peerClient: 'companion',
    replyTo: pendingReplyMsg,
    ts,
    createdAt: new Date(ts).toISOString()
  };
  pendingReplyMsg = null;
  if (elChatReplyBar) elChatReplyBar.style.display = 'none';
  handleIncomingRoomMessage(msg);

  let delivered = false;
  if (socket && socket.connected) {
    delivered = await new Promise((resolve) => {
      let done = false;
      const tmr = setTimeout(() => { if (!done) { done = true; resolve(false); } }, 2500);
      socket.emit('room-message', msg, (ack) => {
        if (!done) {
          done = true;
          clearTimeout(tmr);
          resolve(Boolean(ack && ack.success));
        }
      });
    });
  }

  if (!delivered) {
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tmr = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
      const er = await fetch(EDGE_ROOM_API, {
        method: 'POST',
        headers: getRoomApiHeaders(room, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(msg),
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (tmr) clearTimeout(tmr);
      if (er.ok) {
        const ej = await er.json().catch(() => null);
        if (!ej) {
          mainApiQuotaBackoffUntilMs = Date.now() + 90000;
        } else if (ej.success) {
          mainApiAuthBlockedRoom = '';
          delivered = true;
          if (ej.message?.ts && ej.message.ts > lastSeenRoomMsgTs) lastSeenRoomMsgTs = ej.message.ts;
          if (ej.meta) {
            reconcileServerMetaVersions(ej.meta, false);
            lastRoomMetaSig = `${room}|${String(ej.meta.last_msg_id || msg.id)}|${Number(ej.meta.cleared_at_ms || lastClearedAtMs)}|${Number(ej.meta.sync_seq || 0)}`;
          }
          if (Array.isArray(ej.peers)) renderPeersStatus(ej.peers, room);
        }
      } else if (er.status === 401 || er.status === 403) {
        mainApiAuthBlockedRoom = room;
        showRoomAuthRequired(room);
      } else if (er.status === 405 || er.status === 429) {
        mainApiQuotaBackoffUntilMs = Date.now() + 90000;
      }
    } catch (_) {}
  }

  if (!delivered && !silent) {
    alert('❌ মেসেজটি ক্লাউড রুমে পাঠানো যায়নি! আপনার ইন্টারনেট বা রুম কোড পরীক্ষা করে আবার চেষ্টা করুন।');
  }
  return delivered;
}

// Initialize Socket.io connection ONLY when running under local Express relay (no 404 on static CDNs)
function initSocket() {
  const host = window.location.hostname;
  const isLocalRelay = host === 'localhost' || host === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  if (!isLocalRelay) {
    updateStatus(true, 'ক্লাউড রুম সক্রিয়');
    return;
  }
  if (typeof io === 'undefined') {
    const s = document.createElement('script');
    s.src = '/socket.io/socket.io.js';
    s.onload = () => initSocket();
    s.onerror = () => updateStatus(true, 'ক্লাউড রুম সক্রিয়');
    document.head.appendChild(s);
    return;
  }
  try {
    socket = io();

    socket.on('connect', () => {
      updateStatus(true, 'সার্ভার + ক্লাউড');
      const curRoom = normalizeRoomCode(elRoomCode.value);
      if (lastJoinedRoom && lastJoinedRoom === curRoom) {
        socket.emit('join-room', { room: curRoom, clientId: MY_CLIENT_ID, clientName: getDeviceName(), clientType: 'companion' });
        fetchCloudRoomMessages(false);
      } else {
        joinCurrentRoom();
      }
    });

    socket.on('disconnect', () => {
      updateStatus(true, 'ক্লাউড রুম সক্রিয়');
      if (socketOcrTimeout) {
        clearSocketOcrTimeout();
        showLoading(false);
      }
    });

    socket.on('room-joined', (data) => {
      const curRoom = normalizeRoomCode(elRoomCode.value);
      if (data?.room && normalizeRoomCode(data.room) !== curRoom) return;
      if (data && Array.isArray(data.history)) {
        let anyHouse = false;
        data.history.forEach((m) => {
          if (m?.room && normalizeRoomCode(m.room) !== curRoom) return;
          if (handleIncomingRoomMessage(m, { isBootstrap: true, skipRender: true })) anyHouse = true;
        });
        renderRoomChat();
        if (anyHouse && typeof renderMapHouses === 'function') renderMapHouses();
      }
    });

    socket.on('room-message', (msg) => {
      const curRoom = normalizeRoomCode(elRoomCode.value);
      if (msg?.room && normalizeRoomCode(msg.room) !== curRoom) return;
      handleIncomingRoomMessage(msg);
    });

    socket.on('applications-updated', (appObj) => {
      const curRoom = normalizeRoomCode(elRoomCode.value);
      if (appObj?.roomCode && normalizeRoomCode(appObj.roomCode) !== curRoom) return;
      scheduleObserverRefresh(60);
    });

    socket.on('houses-updated', (houseObj) => {
      if (!houseObj || !houseObj.docId) return;
      if (typeof mergeHouseIntoMap === 'function') {
        mergeHouseIntoMap(houseObj, { preferIncoming: true });
        if (typeof renderMapHouses === 'function') renderMapHouses();
      }
    });

    socket.on('room-presence', (info) => {
      const curRoom = normalizeRoomCode(elRoomCode.value);
      if (info?.room && normalizeRoomCode(info.room) !== curRoom) return;
      if (Array.isArray(info?.peers)) renderPeersStatus(info.peers, curRoom);
    });

    socket.on('survey-timer-saved', (entry) => {
      if (!entry || !entry.sessionId) return;
      recordLocalSurveyTimerHistory(entry);
      const histPanel = document.getElementById('surveyTimerHistoryPanel');
      if (histPanel && histPanel.style.display !== 'none') fetchWebSurveyTimerHistory();
    });

    socket.on('room-cleared', (info) => {
      const curRoom = normalizeRoomCode(elRoomCode.value);
      if (info?.room && normalizeRoomCode(info.room) !== curRoom) return;
      lastClearedAtMs = Number(info?.ts || Date.now());
      roomMsgMap.clear();
      clearChatUnreadBadge();
      renderRoomChat();
    });

    socket.on('ocr-status', (payload) => {
      if (payload.status === 'processing') {
        showLoading(true, payload.message || 'AI ডকুমেন্ট বিশ্লেষণ করা হচ্ছে...');
      } else if (payload.status === 'completed') {
        clearSocketOcrTimeout();
        showLoading(false);
        displayResults(payload.data);
      } else if (payload.status === 'error') {
        clearSocketOcrTimeout();
        showLoading(false);
        alert('OCR ত্রুটি: ' + (payload.error || 'অজানা সমস্যা'));
      }
    });
  } catch (_) {
    updateStatus(true, 'ক্লাউড রুম সক্রিয়');
  }
}

function updateStatus(connected, labelText) {
  if (connected) {
    elStatus.className = 'status-pill status-connected';
    elStatus.querySelector('.label').textContent = labelText || 'সংযুক্ত';
  } else {
    elStatus.className = 'status-pill status-disconnected';
    elStatus.querySelector('.label').textContent = labelText || 'বিচ্ছিন্ন';
  }
}

async function connectMainRoomWithToken() {
  const room = normalizeRoomCode(elRoomCode?.value || 'FC-101');
  const tokenInput = document.getElementById('roomAccessToken');
  const button = document.getElementById('btnPairRoomToken');
  const token = String(tokenInput?.value || '').trim();
  if (!token) {
    showRoomAuthRequired(room);
    tokenInput?.focus();
    return false;
  }
  if (button) button.disabled = true;
  const pairingApi = isLocalRoomRelay() ? '/api/pairing-code' : EDGE_PAIRING_API;
  try {
    const createResponse = await fetch(pairingApi, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fc-room': room,
        'x-collector-token': token
      },
      body: JSON.stringify({ room, collectorName: getDeviceName() }),
      cache: 'no-store'
    });
    const createResult = await createResponse.json().catch(() => null);
    if (!createResponse.ok || !createResult?.success || !createResult.code) {
      if (createResponse.status === 405 || (createResponse.ok && !createResult)) {
        throw new Error('সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে বা API সাময়িকভাবে বন্ধ আছে (HTTP 405)। ভোর ৬:০০ টায় কোটা রিসেট হবে।');
      }
      throw new Error(createResult?.error || `HTTP ${createResponse.status}`);
    }

    const pairResponse = await fetch(`${pairingApi}?code=${encodeURIComponent(createResult.code)}`, {
      headers: { 'x-fc-room': room },
      cache: 'no-store'
    });
    const pairResult = await pairResponse.json().catch(() => null);
    const pairedRoom = normalizeRoomCode(pairResult?.room || '');
    const expiresAtMs = Number(pairResult?.expiresAtMs || 0);
    if (!pairResponse.ok || !pairResult?.success || !pairResult.sessionToken || pairedRoom !== room || expiresAtMs <= Date.now()) {
      if (pairResponse.status === 405 || (pairResponse.ok && !pairResult)) {
        throw new Error('সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে বা API সাময়িকভাবে বন্ধ আছে (HTTP 405)।');
      }
      throw new Error(pairResult?.error || `HTTP ${pairResponse.status}`);
    }

    saveStoredRoomSession(pairedRoom, {
      token: pairResult.sessionToken,
      room: pairedRoom,
      expiresAtMs
    }, WEB_DEVICE_SESSION_KEY);
    if (typeof resetMainApiCircuitBreaker === 'function') resetMainApiCircuitBreaker();
    localStorage.setItem('fc_room_code', pairedRoom);
    if (elRoomCode) elRoomCode.value = pairedRoom;
    if (tokenInput) tokenInput.value = '';
    joinCurrentRoom(true);
    return true;
  } catch (error) {
    if (elRoomPeersStatus) {
      elRoomPeersStatus.style.background = '#fef2f2';
      elRoomPeersStatus.style.borderColor = '#fecaca';
      elRoomPeersStatus.style.color = '#991b1b';
      elRoomPeersStatus.textContent = `❌ ${room} রুমে সংযোগ ব্যর্থ: ${String(error?.message || error)}`;
    }
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}

function joinCurrentRoom(showToast = false) {
  const room = normalizeRoomCode(elRoomCode.value);
  const roomChanged = Boolean(lastJoinedRoom && lastJoinedRoom !== room);
  elRoomCode.value = room;
  lastJoinedRoom = room;
  try { localStorage.setItem('fc_room_code', room); } catch (_) {}
  if (elChatRoomLabel) elChatRoomLabel.textContent = room;
  roomMsgMap.clear();
  clearChatUnreadBadge();
  lastRoomMetaSig = '';
  lastClearedAtMs = 0;
  lastSeenRoomMsgTs = 0;
  lastSeenAppsVer = 0;
  lastSeenHousesVer = 0;
  lastSeenTimersVer = 0;
  roomBootstrapped = false;
  pendingReplyMsg = null;
  if (elChatReplyBar) elChatReplyBar.style.display = 'none';
  if (roomChanged) {
    lastExtractedNid = null;
    if (typeof observerAppsList !== 'undefined') observerAppsList = [];
    if (typeof observerQueueBadge !== 'undefined' && observerQueueBadge) observerQueueBadge.textContent = '০';
    emitLocalBroadcast('room_changed', { room });
  }
  renderRoomChat();
  if (elRoomPeersStatus) {
    elRoomPeersStatus.style.background = '#eff6ff';
    elRoomPeersStatus.style.borderColor = '#bfdbfe';
    elRoomPeersStatus.style.color = '#1e40af';
    elRoomPeersStatus.textContent = `⏳ রুম ${room}-এ যুক্ত হচ্ছে...`;
  }
  if (socket && socket.connected) {
    socket.emit('join-room', { room, clientId: MY_CLIENT_ID, clientName: getDeviceName(), clientType: 'companion' });
  }
  connectRoomEventStream(true);
  fetchCloudRoomMessages(true);
  if (typeof fetchTeamObserverApplications === 'function') {
    fetchTeamObserverApplications();
  }
  if (showToast && btnConnect) {
    btnConnect.textContent = `✅ সংযুক্ত (${room})`;
    setTimeout(() => { btnConnect.textContent = '🔗 রুম কানেক্ট করুন'; }, 1800);
  }
}

btnConnect.addEventListener('click', () => {
  joinCurrentRoom(true);
});

const btnPairRoomToken = document.getElementById('btnPairRoomToken');
if (btnPairRoomToken) {
  btnPairRoomToken.addEventListener('click', () => { connectMainRoomWithToken(); });
}

if (elRoomCode) {
  elRoomCode.addEventListener('input', () => {
    clearTimeout(roomJoinDebounce);
    roomJoinDebounce = setTimeout(() => {
      const next = normalizeRoomCode(elRoomCode.value);
      if (next !== lastJoinedRoom) {
        joinCurrentRoom(false);
      }
    }, 550);
  });
  elRoomCode.addEventListener('change', () => {
    clearTimeout(roomJoinDebounce);
    const next = normalizeRoomCode(elRoomCode.value);
    if (next !== lastJoinedRoom) {
      joinCurrentRoom(false);
    }
  });
}

if (elBtnJumpChat) {
  elBtnJumpChat.addEventListener('click', () => {
    clearChatUnreadBadge();
    const card = document.getElementById('roomChatCard');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

if (elBtnCopyRoomLink) {
  elBtnCopyRoomLink.addEventListener('click', async () => {
    const room = normalizeRoomCode(elRoomCode.value);
    const url = `${window.location.origin}/?room=${encodeURIComponent(room)}`;
    try {
      await navigator.clipboard.writeText(url);
      elBtnCopyRoomLink.textContent = '✅ লিংক কপি হয়েছে!';
    } catch (_) {
      prompt('এই রুম লিংকটি কপি করুন:', url);
    }
    setTimeout(() => { elBtnCopyRoomLink.textContent = '📋 রুম লিংক কপি'; }, 1800);
  });
}

if (elBtnChatSend && elChatMsgInput) {
  const submitMsg = () => {
    const val = elChatMsgInput.value.trim();
    if (!val) return;
    elChatMsgInput.value = '';
    sendRoomMessage({ type: 'text', text: val });
  };
  elBtnChatSend.addEventListener('click', submitMsg);
  elChatMsgInput.addEventListener('focus', () => clearChatUnreadBadge());
  elChatMsgInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitMsg(); }
  });
}
if (elBtnChatRefresh) elBtnChatRefresh.addEventListener('click', () => fetchCloudRoomMessages(true));
if (elBtnChatClear) {
  elBtnChatClear.addEventListener('click', async () => {
    const room = normalizeRoomCode(elRoomCode.value);
    if (!confirm(`রুম "${room}"-এর সব মেসেজ মুছে ফেলবেন?`)) return;
    const clearedAt = Date.now();
    lastClearedAtMs = clearedAt;
    roomMsgMap.clear();
    clearChatUnreadBadge();
    renderRoomChat();
    if (socket && socket.connected) socket.emit('clear-room-messages', { room });
    await fetch(`${EDGE_ROOM_API}?room=${encodeURIComponent(room)}`, {
      method: 'DELETE',
      headers: getRoomApiHeaders(room),
      cache: 'no-store'
    }).catch(() => null);
    lastRoomMetaSig = `${room}||${clearedAt}`;
  });
}
if (elBtnChatCancelReply) {
  elBtnChatCancelReply.addEventListener('click', () => {
    pendingReplyMsg = null;
    if (elChatReplyBar) elChatReplyBar.style.display = 'none';
  });
}
if (elBtnChatShareLastNid) {
  elBtnChatShareLastNid.addEventListener('click', () => {
    if (!lastExtractedNid) {
      alert('আগে একটি NID / জন্ম নিবন্ধন স্ক্যান করুন।');
      return;
    }
    sendRoomMessage({
      type: 'nid_data',
      text: `🪪 ${lastExtractedNid.name_bn || lastExtractedNid.name_en || ''} (${lastExtractedNid.doc_number || lastExtractedNid.nid_number || ''})`,
      payload: lastExtractedNid
    });
  });
}
if (elBtnShareResultRoom) {
  elBtnShareResultRoom.addEventListener('click', async () => {
    if (!lastExtractedNid) return;
    const ok = await sendRoomMessage({
      type: 'nid_data',
      text: `🪪 ${lastExtractedNid.name_bn || lastExtractedNid.name_en || ''} (${lastExtractedNid.doc_number || lastExtractedNid.nid_number || ''})`,
      payload: lastExtractedNid
    });
    if (ok) {
      elBtnShareResultRoom.textContent = '✅ শেয়ার হয়েছে!';
      setTimeout(() => { elBtnShareResultRoom.textContent = '💬 রুমে শেয়ার'; }, 1600);
    }
  });
}
document.querySelectorAll('[data-quick-msg]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const txt = btn.getAttribute('data-quick-msg');
    if (txt) sendRoomMessage({ type: 'text', text: txt });
  });
});
if (elRoomChatFeed) {
  elRoomChatFeed.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const mid = btn.getAttribute('data-mid');
    const act = btn.getAttribute('data-act');
    const msg = roomMsgMap.get(mid);
    if (!msg) return;
    if (act === 'preview' && msg.payload) {
      displayResults(msg.payload);
    } else if (act === 'view_house' && msg.payload) {
      const lat = Number(msg.payload.lat);
      const lng = Number(msg.payload.lng);
      const docId = String(msg.payload.docId || msg.payload.doc_id || '').trim();
      if (Number.isFinite(lat) && Number.isFinite(lng) && typeof window.__centerMapOnHouse === 'function') {
        window.__centerMapOnHouse(lat, lng, docId);
      }
    } else if (act === 'reply') {
      pendingReplyMsg = {
        id: msg.id,
        senderName: msg.senderName || 'ডিভাইস',
        preview: (msg.text || msg.payload?.name_bn || 'ডেটা').slice(0, 80)
      };
      if (elChatReplyText) elChatReplyText.textContent = `↩️ ${pendingReplyMsg.senderName}: ${pendingReplyMsg.preview}`;
      if (elChatReplyBar) elChatReplyBar.style.display = 'flex';
      if (elChatMsgInput) elChatMsgInput.focus();
    } else if (act === 'copy') {
      const txt = msg.type === 'nid_data' && msg.payload
        ? `${msg.payload.name_bn || ''}\n${msg.payload.name_en || ''}\nNID/BRC: ${msg.payload.doc_number || msg.payload.nid_number || ''}\nDOB: ${msg.payload.dob || ''}`
        : (msg.text || '');
      try {
        await navigator.clipboard.writeText(txt);
        btn.textContent = '✅';
        setTimeout(() => { btn.textContent = '📋 কপি'; }, 1200);
      } catch (_) {}
    }
  });
}

if (elProvider) {
  elProvider.addEventListener('change', () => {
    try { localStorage.setItem('fc_ai_provider', elProvider.value); } catch (_) {}
  });
}

const elDocType = document.getElementById('docType');
const elCameraCropFrame = document.getElementById('cameraCropFrame');
const elCameraOverlayHint = document.getElementById('cameraOverlayHint');
const docFramePills = Array.from(document.querySelectorAll('.doc-frame-bar .frame-pill'));
const btnCropUploadId = document.getElementById('btnCropUploadId');
const btnCropUploadA4 = document.getElementById('btnCropUploadA4');
const btnResetUpload = document.getElementById('btnResetUpload');
let currentFrameMode = 'id';
let originalUploadDataUrl = null;

const btnToggleTorch = document.getElementById('btnToggleTorch');
const lblTorchText = document.getElementById('lblTorchText');
const btnToggleZoom = document.getElementById('btnToggleZoom');
const lblZoomText = document.getElementById('lblZoomText');
const btnFlipCamera = document.getElementById('btnFlipCamera');
const cameraStabilityBadge = document.getElementById('cameraStabilityBadge');
const cameraStabilityText = document.getElementById('cameraStabilityText');

let isTorchOn = false;
let currentZoom = 1.0;
let cameraFacingMode = 'environment';
let stabilityCheckTimer = null;
let isCapturingBurst = false;
let prevSharpness = 0;
let consecutiveSteadyFrames = 0;

// High-speed offscreen canvas for edge-sharpness & stability detection
const _stabilityCanvas = document.createElement('canvas');
_stabilityCanvas.width = 160;
_stabilityCanvas.height = 120;
const _stabilityCtx = _stabilityCanvas.getContext('2d', { willReadFrequently: true });

function calculateCameraSharpness(videoElem) {
  try {
    const natW = videoElem.videoWidth;
    const natH = videoElem.videoHeight;
    if (!natW || !natH) return 0;
    const sw = Math.round(natW * 0.6);
    const sh = Math.round(natH * 0.6);
    const sx = Math.round((natW - sw) / 2);
    const sy = Math.round((natH - sh) / 2);

    _stabilityCtx.drawImage(videoElem, sx, sy, sw, sh, 0, 0, 160, 120);
    const imgData = _stabilityCtx.getImageData(0, 0, 160, 120);
    const d = imgData.data;
    const gray = new Float32Array(160 * 120);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      gray[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
    let sum = 0, sumSq = 0, count = 0;
    for (let y = 1; y < 119; y++) {
      const row = y * 160;
      for (let x = 1; x < 159; x++) {
        const idx = row + x;
        const lap = gray[idx - 160] + gray[idx + 160] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
    }
    if (count === 0) return 0;
    const mean = sum / count;
    return (sumSq / count) - (mean * mean);
  } catch (_) {
    return 0;
  }
}

function calculateCanvasSharpness(srcCanvas) {
  try {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    if (!w || !h) return 0;
    const sw = Math.round(w * 0.6);
    const sh = Math.round(h * 0.6);
    const sx = Math.round((w - sw) / 2);
    const sy = Math.round((h - sh) / 2);

    _stabilityCtx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, 160, 120);
    const imgData = _stabilityCtx.getImageData(0, 0, 160, 120);
    const d = imgData.data;
    const gray = new Float32Array(160 * 120);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      gray[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
    let sum = 0, sumSq = 0, count = 0;
    for (let y = 1; y < 119; y++) {
      const row = y * 160;
      for (let x = 1; x < 159; x++) {
        const idx = row + x;
        const lap = gray[idx - 160] + gray[idx + 160] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
    }
    if (count === 0) return 0;
    const mean = sum / count;
    return (sumSq / count) - (mean * mean);
  } catch (_) {
    return 0;
  }
}

function startStabilityDetector() {
  stopStabilityDetector();
  stabilityCheckTimer = setInterval(() => {
    if (
      document.hidden
      || (typeof viewScanner !== 'undefined' && viewScanner && viewScanner.style.display === 'none')
      || isCapturingBurst
      || currentMode !== 'camera'
      || !currentStream
      || !videoElement.videoWidth
    ) {
      return;
    }
    const sharpness = calculateCameraSharpness(videoElement);
    const isSharp = sharpness >= 36;
    const delta = Math.abs(sharpness - prevSharpness);
    prevSharpness = sharpness;

    if (isSharp && delta < 28) {
      consecutiveSteadyFrames++;
    } else {
      consecutiveSteadyFrames = Math.max(0, consecutiveSteadyFrames - 1);
    }

    const isSteady = consecutiveSteadyFrames >= 2;
    if (cameraStabilityBadge) {
      if (isSteady) {
        cameraStabilityBadge.className = 'camera-stability-badge ready';
        if (cameraStabilityText) cameraStabilityText.textContent = '🟢 স্থির ও স্পষ্ট';
        if (elCameraCropFrame) elCameraCropFrame.classList.add('sharp-focus');
      } else {
        cameraStabilityBadge.className = 'camera-stability-badge shaky';
        if (cameraStabilityText) cameraStabilityText.textContent = '🟠 হাত স্থির রাখুন';
        if (elCameraCropFrame) elCameraCropFrame.classList.remove('sharp-focus');
      }
    }
  }, 280);
}

function stopStabilityDetector() {
  if (stabilityCheckTimer) {
    clearInterval(stabilityCheckTimer);
    stabilityCheckTimer = null;
  }
  if (elCameraCropFrame) elCameraCropFrame.classList.remove('sharp-focus');
}

async function toggleTorch() {
  if (!currentStream) return;
  const track = currentStream.getVideoTracks()[0];
  if (!track) return;
  try {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    if (!caps.torch) {
      if (lblTorchText) lblTorchText.textContent = 'নেই';
      if (btnToggleTorch) btnToggleTorch.disabled = true;
      return;
    }
    isTorchOn = !isTorchOn;
    await track.applyConstraints({
      advanced: [{ torch: isTorchOn }]
    });
    if (btnToggleTorch) btnToggleTorch.classList.toggle('active', isTorchOn);
    if (lblTorchText) lblTorchText.textContent = isTorchOn ? 'চালু' : 'টর্চ';
  } catch (err) {
    console.warn('Torch toggle failed:', err);
  }
}

async function toggleZoom() {
  const nextZoom = currentZoom === 1.0 ? 2.0 : 1.0;
  let hardwareZoomApplied = false;

  if (currentStream) {
    const track = currentStream.getVideoTracks()[0];
    if (track && track.getCapabilities) {
      const caps = track.getCapabilities();
      if (caps.zoom && caps.zoom.max >= 2.0) {
        try {
          await track.applyConstraints({
            advanced: [{ zoom: nextZoom }]
          });
          hardwareZoomApplied = true;
        } catch (err) {
          console.warn('Hardware zoom failed:', err);
        }
      }
    }
  }

  currentZoom = nextZoom;
  if (btnToggleZoom) btnToggleZoom.classList.toggle('active', currentZoom > 1.0);
  if (lblZoomText) lblZoomText.textContent = `${currentZoom}x`;

  if (!hardwareZoomApplied && videoElement) {
    videoElement.style.transform = currentZoom > 1.0 ? `scale(${currentZoom})` : 'none';
    videoElement.style.transition = 'transform 0.2s ease-out';
  } else if (videoElement) {
    videoElement.style.transform = 'none';
  }
}

async function flipCamera() {
  cameraFacingMode = (cameraFacingMode === 'environment') ? 'user' : 'environment';
  isTorchOn = false;
  currentZoom = 1.0;
  if (btnToggleTorch) btnToggleTorch.classList.remove('active');
  if (lblTorchText) lblTorchText.textContent = 'টর্চ';
  if (btnToggleZoom) btnToggleZoom.classList.remove('active');
  if (lblZoomText) lblZoomText.textContent = '1x';
  if (videoElement) videoElement.style.transform = 'none';
  await startCamera();
}

if (btnToggleTorch) btnToggleTorch.addEventListener('click', toggleTorch);
if (btnToggleZoom) btnToggleZoom.addEventListener('click', toggleZoom);
if (btnFlipCamera) btnFlipCamera.addEventListener('click', flipCamera);

function applyDocumentFrameMode(docChoice, explicitFrameMode = null) {
  const normalizedChoice = docChoice || 'auto';
  if (elDocType && elDocType.value !== normalizedChoice) {
    elDocType.value = normalizedChoice;
  }
  if (explicitFrameMode) {
    currentFrameMode = explicitFrameMode;
  } else if (normalizedChoice === 'birth_certificate') {
    currentFrameMode = 'a4';
  } else if (normalizedChoice === 'nid') {
    currentFrameMode = 'id';
  }
  if (cameraContainer) {
    cameraContainer.classList.toggle('mode-a4', currentFrameMode === 'a4');
    cameraContainer.classList.toggle('mode-id', currentFrameMode !== 'a4');
  }
  if (elCameraOverlayHint) {
    elCameraOverlayHint.textContent = currentFrameMode === 'a4'
      ? 'A4 জন্ম নিবন্ধন সনদ নীল ফ্রেমে রাখুন (বাইরের অংশ ক্রপ হবে)'
      : 'NID কার্ডটি নীল ফ্রেমের ভেতর রাখুন (বাইরের অংশ ক্রপ হবে)';
  }
  docFramePills.forEach((pill) => {
    pill.classList.toggle('active', pill.dataset.docChoice === normalizedChoice);
  });
}

docFramePills.forEach((pill) => {
  pill.addEventListener('click', () => {
    const choice = pill.dataset.docChoice || 'auto';
    const nextFrame = pill.dataset.frameMode || (choice === 'birth_certificate' ? 'a4' : (choice === 'nid' ? 'id' : currentFrameMode));
    applyDocumentFrameMode(choice, nextFrame);
  });
});

if (elDocType) {
  elDocType.addEventListener('change', () => {
    applyDocumentFrameMode(elDocType.value);
  });
  applyDocumentFrameMode(elDocType.value || 'auto');
}

// Camera Stream Setup with progressive high-res constraints and facing mode
async function startCamera() {
  try {
    stopStabilityDetector();
    if (currentStream) {
      currentStream.getTracks().forEach(t => t.stop());
    }
    const candidates = [
      { video: { facingMode: { ideal: cameraFacingMode }, width: { ideal: 2560 }, height: { ideal: 1920 } }, audio: false },
      { video: { facingMode: { ideal: cameraFacingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
      { video: { facingMode: cameraFacingMode }, audio: false },
      { video: true, audio: false }
    ];
    let stream = null;
    for (const c of candidates) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(c);
        if (stream) break;
      } catch (_) {}
    }
    if (!stream) throw new Error('No camera stream available');
    currentStream = stream;
    videoElement.srcObject = currentStream;

    // Check device capabilities for torch
    const track = stream.getVideoTracks()[0];
    if (track && track.getCapabilities) {
      const caps = track.getCapabilities();
      if (btnToggleTorch) {
        btnToggleTorch.disabled = !caps.torch;
        if (!caps.torch && lblTorchText) lblTorchText.textContent = 'টর্চ';
      }
    }
    startStabilityDetector();
  } catch (err) {
    console.warn('Camera error:', err);
    // Switch to gallery upload if camera is not accessible
    switchMode('gallery');
  }
}

function stopCamera() {
  stopStabilityDetector();
  if (currentStream) {
    currentStream.getTracks().forEach(t => t.stop());
    currentStream = null;
  }
  isTorchOn = false;
  if (btnToggleTorch) btnToggleTorch.classList.remove('active');
  if (lblTorchText) lblTorchText.textContent = 'টর্চ';
  currentZoom = 1.0;
  if (btnToggleZoom) btnToggleZoom.classList.remove('active');
  if (lblZoomText) lblZoomText.textContent = '1x';
  if (videoElement) videoElement.style.transform = 'none';
}

function switchMode(mode) {
  currentMode = mode;
  const camToolbar = document.getElementById('cameraFloatingToolbar');
  if (mode === 'camera') {
    tabCamera.classList.add('active');
    tabGallery.classList.remove('active');
    cameraContainer.style.display = 'flex';
    if (camToolbar) camToolbar.style.display = 'grid';
    uploadContainer.style.display = 'none';
    startCamera();
  } else {
    tabGallery.classList.add('active');
    tabCamera.classList.remove('active');
    cameraContainer.style.display = 'none';
    if (camToolbar) camToolbar.style.display = 'none';
    uploadContainer.style.display = 'block';
    stopCamera();
  }
}

tabCamera.addEventListener('click', () => switchMode('camera'));
tabGallery.addEventListener('click', () => switchMode('gallery'));

// Adaptive mid-tone contrast stretch using robust 1%-99% luminance percentiles (no white-paper graying)
function enhanceDocumentCanvas(canvas, ctx) {
  try {
    const w = canvas.width;
    const h = canvas.height;
    if (w <= 0 || h <= 0) return;
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const len = d.length;

    const hist = new Uint32Array(256);
    let sampleCount = 0;
    for (let i = 0; i < len; i += 16) {
      const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      hist[lum]++;
      sampleCount++;
    }
    if (sampleCount === 0) return;

    const lowTarget = Math.max(1, Math.floor(sampleCount * 0.01));
    const highTarget = Math.max(1, Math.floor(sampleCount * 0.99));
    let acc = 0;
    let minLum = 0;
    let maxLum = 255;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= lowTarget) { minLum = v; break; }
    }
    acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= highTarget) { maxLum = v; break; }
    }

    const range = maxLum - minLum;
    const stretch = range > 45 && range < 215;
    if (!stretch) return;

    for (let i = 0; i < len; i += 4) {
      d[i] = Math.min(255, Math.max(0, Math.round(((d[i] - minLum) * 255) / range)));
      d[i + 1] = Math.min(255, Math.max(0, Math.round(((d[i + 1] - minLum) * 255) / range)));
      d[i + 2] = Math.min(255, Math.max(0, Math.round(((d[i + 2] - minLum) * 255) / range)));
    }
    ctx.putImageData(imgData, 0, 0);
  } catch (err) {
    console.warn('enhanceDocumentCanvas error:', err);
  }
}

// Smart upscale for low-res inputs (< 1600px width) before sending to OCR (single clean resample — enhancement runs once in downscaleImage)
function smartUpscaleIfNeeded(imgOrCanvas, minWidth = 1600) {
  const natW = imgOrCanvas.videoWidth || imgOrCanvas.naturalWidth || imgOrCanvas.width;
  const natH = imgOrCanvas.videoHeight || imgOrCanvas.naturalHeight || imgOrCanvas.height;
  if (!natW || !natH || natW >= minWidth) return imgOrCanvas;

  const scale = minWidth / natW;
  const upW = Math.round(natW * scale);
  const upH = Math.round(natH * scale);
  const upCanvas = document.createElement('canvas');
  upCanvas.width = upW;
  upCanvas.height = upH;
  const upCtx = upCanvas.getContext('2d');
  upCtx.fillStyle = '#FFFFFF';
  upCtx.fillRect(0, 0, upW, upH);
  upCtx.imageSmoothingEnabled = true;
  upCtx.imageSmoothingQuality = 'high';
  upCtx.drawImage(imgOrCanvas, 0, 0, upW, upH);
  return upCanvas;
}

// Crop strictly to visible inner guide frame (compensating object-fit: cover scaling and digital zoom)
function captureCroppedCameraFrame(videoElem, frameEl, frameMode = 'id', quality = 0.92) {
  const natW = videoElem.videoWidth;
  const natH = videoElem.videoHeight;
  if (!natW || !natH) return null;

  const vRect = videoElem.getBoundingClientRect();
  const fRect = frameEl ? frameEl.getBoundingClientRect() : null;
  let sx = 0, sy = 0, sw = natW, sh = natH;

  if (fRect && vRect.width > 0 && vRect.height > 0 && fRect.width > 0 && fRect.height > 0) {
    const scale = Math.max(vRect.width / natW, vRect.height / natH);
    const offsetX = (natW * scale - vRect.width) / 2;
    const offsetY = (natH * scale - vRect.height) / 2;
    sx = Math.round((fRect.left - vRect.left + offsetX) / scale);
    sy = Math.round((fRect.top - vRect.top + offsetY) / scale);
    sw = Math.round(fRect.width / scale);
    sh = Math.round(fRect.height / scale);
    sx = Math.max(0, Math.min(natW - 1, sx));
    sy = Math.max(0, Math.min(natH - 1, sy));
    sw = Math.max(1, Math.min(natW - sx, sw));
    sh = Math.max(1, Math.min(natH - sy, sh));
  }

  // Note: videoElem.getBoundingClientRect() already includes active CSS transform scale(),
  // and hardware zoom modifies the video track directly, so no extra sw/sh division is needed.

  const maxDim = frameMode === 'a4' ? 2200 : 1800;
  const downScale = Math.min(1, maxDim / Math.max(sw, sh));
  const outW = Math.max(1, Math.round(sw * downScale));
  const outH = Math.max(1, Math.round(sh * downScale));

  photoCanvas.width = outW;
  photoCanvas.height = outH;
  const ctx = photoCanvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if ('filter' in ctx) ctx.filter = 'contrast(1.08) brightness(1.03)';
  ctx.drawImage(videoElem, sx, sy, sw, sh, 0, 0, outW, outH);
  if ('filter' in ctx) ctx.filter = 'none';
  enhanceDocumentCanvas(photoCanvas, ctx);
  return photoCanvas.toDataURL('image/jpeg', quality);
}

// Rapid Best-of-3 Burst Capture: takes 3 frames across ~160ms, evaluates sharpness, and picks best
async function captureBestOfThree(videoElem, frameEl, frameMode = 'id', quality = 0.92) {
  if (cameraContainer) {
    cameraContainer.classList.remove('flash-shutter');
    void cameraContainer.offsetWidth; // force reflow
    cameraContainer.classList.add('flash-shutter');
    setTimeout(() => cameraContainer.classList.remove('flash-shutter'), 320);
  }

  if (cameraStabilityBadge) {
    cameraStabilityBadge.className = 'camera-stability-badge capturing';
    if (cameraStabilityText) cameraStabilityText.textContent = '📸 শ্রেষ্ঠ ফ্রেম বাছাই হচ্ছে...';
  }

  const samples = [];
  for (let i = 0; i < 3; i++) {
    const dataUrl = captureCroppedCameraFrame(videoElem, frameEl, frameMode, quality);
    if (dataUrl) {
      const score = calculateCanvasSharpness(photoCanvas);
      samples.push({ dataUrl, score });
    }
    if (i < 2) {
      await new Promise(r => setTimeout(r, 65));
    }
  }

  setTimeout(() => {
    if (cameraStabilityBadge) {
      cameraStabilityBadge.className = 'camera-stability-badge ready';
      if (cameraStabilityText) cameraStabilityText.textContent = '🟢 স্থির ও স্পষ্ট';
    }
  }, 400);

  if (samples.length === 0) return null;
  samples.sort((a, b) => b.score - a.score);
  return samples[0].dataUrl;
}

// Resize, enhance contrast & downscale image via Canvas for accurate Bengali OCR
function downscaleImage(imgOrVideo, maxDim = 1440, quality = 0.86, targetAspect = null) {
  const processedSource = smartUpscaleIfNeeded(imgOrVideo, 1600);
  const natW = processedSource.videoWidth || processedSource.naturalWidth || processedSource.width;
  const natH = processedSource.videoHeight || processedSource.naturalHeight || processedSource.height;

  let sx = 0, sy = 0, sw = natW, sh = natH;
  if (targetAspect && natW > 0 && natH > 0) {
    const curAspect = natW / natH;
    if (curAspect > targetAspect) {
      sw = Math.round(natH * targetAspect);
      sx = Math.round((natW - sw) / 2);
    } else {
      sh = Math.round(natW / targetAspect);
      sy = Math.round((natH - sh) / 2);
    }
  }

  const downScale = Math.min(1, maxDim / Math.max(sw, sh));
  const targetWidth = Math.max(1, Math.round(sw * downScale));
  const targetHeight = Math.max(1, Math.round(sh * downScale));

  photoCanvas.width = targetWidth;
  photoCanvas.height = targetHeight;
  const ctx = photoCanvas.getContext('2d');
  // Fill opaque white background so transparent PNGs never turn black in JPEG
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if ('filter' in ctx) {
    ctx.filter = 'contrast(1.06) brightness(1.02)';
  }
  ctx.drawImage(processedSource, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight);
  if ('filter' in ctx) ctx.filter = 'none';
  enhanceDocumentCanvas(photoCanvas, ctx);

  return photoCanvas.toDataURL('image/jpeg', quality);
}

function applyUploadAspectCrop(targetAspect, maxDim, docChoice = null) {
  if (!originalUploadDataUrl) return;
  const img = new Image();
  img.onload = () => {
    selectedFileBase64 = downscaleImage(img, maxDim, 0.92, targetAspect);
    filePreview.src = selectedFileBase64;
    if (docChoice) applyDocumentFrameMode(docChoice);
  };
  img.src = originalUploadDataUrl;
}

if (btnCropUploadId) btnCropUploadId.addEventListener('click', () => applyUploadAspectCrop(85.6 / 53.98, 1800, 'nid'));
if (btnCropUploadA4) btnCropUploadA4.addEventListener('click', () => applyUploadAspectCrop(210 / 297, 2400, 'birth_certificate'));
if (btnResetUpload) btnResetUpload.addEventListener('click', () => applyUploadAspectCrop(null, currentFrameMode === 'a4' ? 2400 : 1800));

// Shared robust handler for file selection & drag-and-drop (Images & PDF)
async function processIncomingFile(file) {
  if (!file) return;

  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    if (typeof window.pdfjsLib === 'undefined') {
      alert('PDF প্রসেসিং লাইব্রেরি লোড হয়নি। অনুগ্রহ করে পেজটি রিলোড করুন অথবা ছবির ফরম্যাট (JPG/PNG) ব্যবহার করুন।');
      return;
    }
    try {
      showLoading(true, 'PDF থেকে হাই-রেজ্যুলেশন পেজ লোড হচ্ছে...');
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      const arrayBuffer = await file.arrayBuffer();
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
      const pdf = await loadingTask.promise;
      const page = await pdf.getPage(1);
      // High-resolution rendering with max-dimension cap for mobile memory safety
      const baseViewport = page.getViewport({ scale: 1 });
      const targetScale = Math.min(2.8, 2600 / Math.max(baseViewport.width, baseViewport.height, 1));
      const viewport = page.getViewport({ scale: Math.max(1.25, targetScale) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      enhanceDocumentCanvas(canvas, ctx);
      selectedFileBase64 = canvas.toDataURL('image/jpeg', 0.94);
      originalUploadDataUrl = selectedFileBase64;
      filePreview.src = selectedFileBase64;
      filePreviewContainer.style.display = 'block';
      dropZone.style.display = 'none';
      showLoading(false);
      return;
    } catch (pdfErr) {
      console.warn('PDF.js render failed:', pdfErr);
      showLoading(false);
      alert('PDF ফাইলটি রেন্ডার করা যায়নি: ' + (pdfErr?.message || 'Unsupported PDF'));
      return;
    }
  }

function parseWebJpegExifOrientation(arrayBuffer) {
  try {
    const view = new DataView(arrayBuffer);
    if (view.byteLength < 4 || view.getUint16(0, false) !== 0xFFD8) return 1;
    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xFFE1) {
        if (offset + 8 > view.byteLength || view.getUint32(offset + 2, false) !== 0x45786966) return 1;
        const tiffStart = offset + 8;
        const little = view.getUint16(tiffStart, false) === 0x4949;
        const ifdOffset = view.getUint32(tiffStart + 4, little);
        const dirStart = tiffStart + ifdOffset;
        if (dirStart + 2 > view.byteLength) return 1;
        const entries = view.getUint16(dirStart, little);
        for (let i = 0; i < entries; i++) {
          const ent = dirStart + 2 + i * 12;
          if (ent + 10 > view.byteLength) break;
          if (view.getUint16(ent, little) === 0x0112) {
            const val = view.getUint16(ent + 8, little);
            return (val >= 1 && val <= 8) ? val : 1;
          }
        }
        return 1;
      } else if ((marker & 0xFF00) !== 0xFF00) break;
      else {
        if (offset + 2 > view.byteLength) break;
        offset += view.getUint16(offset, false);
      }
    }
  } catch (_) {}
  return 1;
}

function applyWebCanvasExifOrientation(ctx, width, height, orientation) {
  if (!ctx || !orientation || orientation === 1) return;
  switch (orientation) {
    case 2: ctx.transform(-1, 0, 0, 1, width, 0); break;
    case 3: ctx.transform(-1, 0, 0, -1, width, height); break;
    case 4: ctx.transform(1, 0, 0, -1, 0, height); break;
    case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
    case 6: ctx.transform(0, 1, -1, 0, height, 0); break;
    case 7: ctx.transform(0, -1, -1, 0, height, width); break;
    case 8: ctx.transform(0, -1, 1, 0, 0, width); break;
    default: break;
  }
}

  const reader = new FileReader();
  reader.onerror = () => alert('ফাইল পড়া যায়নি।');
  reader.onload = async (event) => {
    let rawDataUrl = event.target.result;
    let exifOrientation = 1;
    try {
      if (/jpe?g/i.test(file.type || file.name || '') && typeof file.arrayBuffer === 'function') {
        exifOrientation = parseWebJpegExifOrientation(await file.arrayBuffer());
      }
    } catch (_) {}
    const img = new Image();
    img.onerror = () => alert('ছবিটি পড়া যাচ্ছে না — অনুগ্রহ করে সঠিক JPG বা PNG দিন।');
    img.onload = () => {
      let uprightSource = img;
      if (exifOrientation > 1) {
        const swap = exifOrientation >= 5 && exifOrientation <= 8;
        const w0 = img.naturalWidth || img.width || 1;
        const h0 = img.naturalHeight || img.height || 1;
        const uCv = document.createElement('canvas');
        uCv.width = swap ? h0 : w0;
        uCv.height = swap ? w0 : h0;
        const uCtx = uCv.getContext('2d');
        uCtx.fillStyle = '#FFFFFF';
        uCtx.fillRect(0, 0, uCv.width, uCv.height);
        uCtx.save();
        applyWebCanvasExifOrientation(uCtx, w0, h0, exifOrientation);
        uCtx.drawImage(img, 0, 0, w0, h0);
        uCtx.restore();
        uprightSource = uCv;
        rawDataUrl = uCv.toDataURL('image/jpeg', 0.94);
      }
      originalUploadDataUrl = rawDataUrl;
      const maxDim = currentFrameMode === 'a4' ? 2200 : 1800;
      selectedFileBase64 = downscaleImage(uprightSource, maxDim, 0.90);
      filePreview.src = selectedFileBase64;
      filePreviewContainer.style.display = 'block';
      dropZone.style.display = 'none';
    };
    img.src = rawDataUrl;
  };
  reader.readAsDataURL(file);
}

// File picker event
fileInput.addEventListener('change', (e) => {
  if (e.target.files && e.target.files[0]) {
    processIncomingFile(e.target.files[0]);
  }
});

// Drag and drop events on dropZone
if (dropZone) {
  dropZone.addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') {
      fileInput.click();
    }
  });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add('dragover');
  });

  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('dragover');
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      processIncomingFile(e.dataTransfer.files[0]);
    }
  });
}

// Change File Button handler
const btnChangeUpload = document.getElementById('btnChangeUpload');
if (btnChangeUpload) {
  btnChangeUpload.addEventListener('click', () => {
    fileInput.value = '';
    selectedFileBase64 = null;
    originalUploadDataUrl = null;
    filePreviewContainer.style.display = 'none';
    dropZone.style.display = 'flex';
    fileInput.click();
  });
}

// Capture or Send Action
btnCapture.addEventListener('click', async () => {
  if (btnCapture.disabled) return;
  btnCapture.disabled = true;
  let handedOffToLoading = false;

  try {
    let base64Data = null;

    if (currentMode === 'camera') {
      if (!videoElement.videoWidth) {
        alert('ক্যামেরা চালু নেই। অনুগ্রহ করে পারমিশন দিন বা ফাইল মোড বেছে নিন।');
        return;
      }
      try {
        isCapturingBurst = true;
        base64Data = await captureBestOfThree(videoElement, elCameraCropFrame, currentFrameMode, 0.92);
      } finally {
        isCapturingBurst = false;
      }
      if (!base64Data) {
        base64Data = captureCroppedCameraFrame(videoElement, elCameraCropFrame, currentFrameMode, 0.92);
      }
    } else {
      if (!selectedFileBase64) {
        alert('অনুগ্রহ করে এনআইডি বা জন্ম নিবন্ধনের একটি ছবি নির্বাচন করুন।');
        return;
      }
      base64Data = selectedFileBase64;
    }

    handedOffToLoading = true;
    showLoading(true, 'AI ডকুমেন্ট বিশ্লেষণ করা হচ্ছে (Gemini / DeepSeek)...');
    const activeTimerForScan = ensureWebSurveyTimerStarted({ startReason: 'ocr_scan' });

    const room = normalizeRoomCode(elRoomCode.value);
    const apiKey = elApiKey.value.trim();
    const deepseekApiKey = elDeepSeekKey ? elDeepSeekKey.value.trim() : '';
    const aiProvider = elProvider ? elProvider.value : 'economy';
    const defaultKeySlot = elDefaultKeySlot ? elDefaultKeySlot.value : 'deepseek';
    const geminiModel = elGeminiModel ? elGeminiModel.value : DEFAULT_GEMINI_MODEL;
    const deepseekModel = elDeepSeekModel ? elDeepSeekModel.value : 'deepseek-flash';
    const docType = elDocType?.value || 'auto';
    const maritalStatus = document.getElementById('maritalStatus')?.value || 'বিবাহিত';
    const religion = document.getElementById('religion')?.value || 'ইসলাম';
    const mobileNumber = normalizeDigits(document.getElementById('mobileNumber')?.value?.trim() || '');

    saveAiPreferences(false);

    // Send over Socket.io
    if (socket && socket.connected) {
      clearSocketOcrTimeout();
      socketOcrTimeout = setTimeout(() => {
        socketOcrTimeout = null;
        showLoading(false);
        alert('OCR সার্ভার সাড়া দিতে অনেক সময় নিচ্ছে (৪৫ সেকেন্ড টাইমআউট)। অনুগ্রহ করে আবার চেষ্টা করুন।');
      }, 45000);
      socket.emit('scan-nid', {
        image: base64Data,
        room: room,
        senderName: getDeviceName(),
        apiKey: apiKey,
        deepseekApiKey: deepseekApiKey,
        aiProvider: aiProvider,
        defaultKeySlot: defaultKeySlot,
        geminiModel: geminiModel,
        deepseekModel: deepseekModel,
        docType: docType,
        maritalStatus: maritalStatus,
        religion: religion,
        mobileNumber: mobileNumber,
        survey_started_at_ms: activeTimerForScan?.startedAtMs || undefined,
        survey_session_id: activeTimerForScan?.sessionId || undefined
      });
    } else {
      // Direct HTTP POST (local Express -> Cloudflare Edge -> Direct Client AI fallback)
      try {
        const payload = JSON.stringify({
          image: base64Data,
          room,
          apiKey,
          deepseekApiKey,
          aiProvider,
          defaultKeySlot,
          geminiModel,
          deepseekModel,
          docType,
          maritalStatus,
          religion,
          mobileNumber
        });
        let resp = null;
        if (!isStaticHost) {
          updateWebScanProgress(32, 'AI সার্ভারে ছবি পাঠানো হচ্ছে...', 'ধাপ: OCR রিকোয়েস্ট প্রসেস হচ্ছে');
          resp = await fetch('/api/v2/ocr-nid', {
            method: 'POST',
            headers: getRoomApiHeaders(room, { 'Content-Type': 'application/json' }),
            body: payload
          }).catch(() => null);
        }
        if (!resp || resp.status === 404 || resp.status === 405 || !/application\/json/i.test(resp.headers.get('content-type') || '')) {
          updateWebScanProgress(48, 'Cloudflare Edge OCR-এ পাঠানো হচ্ছে...', 'ধাপ: Edge রুট প্রসেসিং');
          resp = await fetch('https://familycard-10n.pages.dev/api/v2/ocr-nid', {
            method: 'POST',
            headers: getRoomApiHeaders(room, { 'Content-Type': 'application/json' }),
            body: payload
          }).catch(() => null);
        }
        let data = null;
        if (resp && resp.status < 500 && /application\/json/i.test(resp.headers.get('content-type') || '')) {
          data = await resp.json().catch(() => null);
        }
        if ((!data || (resp && resp.status >= 500)) && (apiKey || deepseekApiKey)) {
          updateWebScanProgress(64, 'ডাইরেক্ট ব্রাউজার AI OCR চলছে...', 'ধাপ: Gemini / DeepSeek সরাসরি বিশ্লেষণ');
          data = await runDirectWebBrowserOcrFallback({
            imageBase64: base64Data,
            apiKey,
            deepseekApiKey,
            aiProvider,
            defaultKeySlot,
            geminiModel,
            deepseekModel,
            docType,
            maritalStatus,
            religion,
            mobileNumber
          });
        } else if (!data && resp && /application\/json/i.test(resp.headers.get('content-type') || '')) {
          data = await resp.json().catch(() => null);
        }
        if (!data) {
          throw new Error(`OCR API সাড়া দেয়নি (HTTP ${resp ? resp.status : 'Network Error'}) — অনুগ্রহ করে Gemini বা DeepSeek API Key সেটিংসে দিন।`);
        }
        updateWebScanProgress(86, 'ফলাফল যাচাই ও ইংরেজি সমন্বয় হচ্ছে...', 'ধাপ: JSON পার্সিং ও নাম যাচাই');
        if (data.success) {
          updateWebScanProgress(100, 'বিশ্লেষণ সম্পন্ন!', 'ধাপ: সম্পূর্ণ');
          showLoading(false);
          const enrichedData = {
            ...data.data,
            ...(activeTimerForScan?.startedAtMs ? { survey_started_at_ms: activeTimerForScan.startedAtMs } : {}),
            ...(activeTimerForScan?.sessionId ? { survey_session_id: activeTimerForScan.sessionId } : {})
          };
          displayResults(enrichedData);
          sendRoomMessage({
            type: 'nid_data',
            text: `🪪 স্ক্যান: ${enrichedData.name_bn || enrichedData.name_en || ''} (${enrichedData.doc_number || enrichedData.nid_number || enrichedData.birth_reg_no || ''})`,
            payload: enrichedData
          });
        } else {
          showLoading(false);
          logTelemetryError('error', 'web-ocr-response', data.error || 'Unknown OCR error', `provider=${aiProvider}`);
          alert('ত্রুটি: ' + data.error);
        }
      } catch (err) {
        showLoading(false);
        logTelemetryError('error', 'web-ocr-fetch', err.message || 'Fetch error', `provider=${aiProvider}`);
        alert('সার্ভার যোগাযোগে ত্রুটি: ' + err.message);
      }
    }
  } finally {
    if (!handedOffToLoading) {
      btnCapture.disabled = false;
    }
  }
});

function normalizeDirectWebPrefix(enName, bnName) {
  if (!enName) return enName;
  let res = String(enName).trim();
  const bn = String(bnName || '').trim();
  const fullFemaleRe = /^(?:MOSAMMAT|MOSAMMOT)\s+/i;
  const fullMaleRe = /^(?:MOHAMMAD|MOHAMMED|MUHAMMAD)\s+/i;
  const abbrMstRe = /^(?:(?:MOST|MST|MOSA)\s+|(?:MOST|MST|MOSA)\.(?:\s*|(?=[A-Z])))/i;
  const abbrMdRe = /^(?:(?:MD|MOHD)\s+|(?:MD|MOHD)\.(?:\s*|(?=[A-Z])))/i;
  // Preserve full printed legal words verbatim (MOHAMMAD/MOSAMMAT)
  if (fullFemaleRe.test(res) || fullMaleRe.test(res)) {
    return res.toUpperCase().replace(/\s+/g, ' ').trim();
  }
  if (/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/.test(bn)) {
    res = abbrMstRe.test(res) ? res.replace(abbrMstRe, 'MST. ') : 'MST. ' + res;
  } else if (/^(?:মোঃ|মো:|মো\.|মো\s+)/.test(bn)) {
    res = abbrMdRe.test(res) ? res.replace(abbrMdRe, 'MD. ') : 'MD. ' + res;
  } else if (/^(?:মোসাঃ|মোসা:|মোসা\.|মোসা\s+)/.test(bn)) {
    if (/^(?:MOSA\s+|MOSA\.(?:\s*|(?=[A-Z])))/i.test(res)) {
      res = res.replace(/^(?:MOSA\s+|MOSA\.(?:\s*|(?=[A-Z])))/i, 'MOSA. ');
    }
  } else if (/^(?:MOST\s+|(?:MOST|MST)\.(?:\s*|(?=[A-Z])))/i.test(res)) {
    res = res.replace(/^(?:MOST\s+|(?:MOST|MST)\.(?:\s*|(?=[A-Z])))/i, 'MST. ');
  } else if (/^(?:MD\s+|MD\.(?:\s*|(?=[A-Z])))/i.test(res)) {
    res = res.replace(/^(?:MD\s+|MD\.(?:\s*|(?=[A-Z])))/i, 'MD. ');
  }
  return res.toUpperCase().replace(/\s+/g, ' ').trim();
}

function standardizeWebDate(raw, allowFuture = false) {
  if (!raw) return '';
  let str = normalizeDigits(raw).normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const maxYear = allowFuture ? 2100 : new Date().getFullYear();
  const isOk = (d, m, y) => {
    if (y < 1850 || y > maxYear || m < 1 || m > 12 || d < 1) return false;
    const maxD = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    if (d > maxD) return false;
    if (!allowFuture) {
      const dt = new Date(y, m - 1, d);
      if (dt.getTime() > Date.now() + 86400000) return false;
    }
    return true;
  };
  const enMonths = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
  };
  const bnMonths = {
    'জানুয়ারি': 1, 'জানুয়ারি': 1, 'জানু': 1, 'ফেব্রুয়ারি': 2, 'ফেব্রুয়ারি': 2, 'ফেব্রু': 2,
    'মার্চ': 3, 'এপ্রিল': 4, 'মে': 5, 'জুন': 6, 'জুলাই': 7, 'আগস্ট': 8, 'আগষ্ট': 8,
    'সেপ্টেম্বর': 9, 'সেপ্টে': 9, 'অক্টোবর': 10, 'অক্টো': 10, 'নভেম্বর': 11, 'নভে': 11, 'ডিসেম্বর': 12, 'ডিসে': 12
  };
  const enDayFirst = str.match(/(\d{1,2})[\s,\-\.\/]+([A-Za-z]{3,9})[\s,\-\.\/]+(\d{4})/);
  if (enDayFirst) {
    const m = enMonths[enDayFirst[2].toLowerCase()];
    const d = +enDayFirst[1], y = +enDayFirst[3];
    if (m && isOk(d, m, y)) return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  }
  const enMonthFirst = str.match(/([A-Za-z]{3,9})[\s,\-\.\/]+(\d{1,2})[\s,\-\.\/]+(\d{4})/);
  if (enMonthFirst) {
    const m = enMonths[enMonthFirst[1].toLowerCase()];
    const d = +enMonthFirst[2], y = +enMonthFirst[3];
    if (m && isOk(d, m, y)) return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  }
  const bnMatch = str.match(/(\d{1,2})[\s,\-\.\/]+([\u0980-\u09FF]+)[\s,\-\.\/]+(\d{4})/);
  if (bnMatch) {
    const m = bnMonths[bnMatch[2]];
    const d = +bnMatch[1], y = +bnMatch[3];
    if (m && isOk(d, m, y)) return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  }
  str = str.replace(/[-\.]/g, '/');
  const iso = str.match(/(?:^|\s)(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\b|$)/);
  if (iso) {
    const y = +iso[1], m = +iso[2], d = +iso[3];
    return isOk(d, m, y) ? `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}` : '';
  }
  const dmy = str.match(/(?:^|[^\d])(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[^\d]|$)/);
  if (dmy) {
    let d = +dmy[1], m = +dmy[2];
    const y = +dmy[3];
    if (d <= 12 && m > 12 && m <= 31) [d, m] = [m, d];
    return isOk(d, m, y) ? `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}` : '';
  }
  return '';
}

async function runDirectWebBrowserOcrFallback({
  imageBase64,
  apiKey = '',
  deepseekApiKey = '',
  aiProvider = 'economy',
  defaultKeySlot = 'deepseek',
  geminiModel = DEFAULT_GEMINI_MODEL,
  deepseekModel = 'deepseek-flash',
  docType = 'auto',
  maritalStatus = '',
  religion = '',
  mobileNumber = ''
}) {
  let gKey = String(apiKey || '').trim();
  let dKey = String(deepseekApiKey || '').trim();
  if (!dKey && /^sk-/i.test(gKey)) { dKey = gKey; gKey = ''; }
  let mimeType = 'image/jpeg';
  let cleanBase64 = String(imageBase64 || '').trim();
  const m = cleanBase64.match(/^data:([^;]+);base64,(.+)$/s);
  if (m) { mimeType = m[1] || mimeType; cleanBase64 = m[2]; }
  cleanBase64 = cleanBase64.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    throw new Error('ছবি বা ডকুমেন্ট ডেটা সঠিক নয়। অনুগ্রহ করে আবার স্পষ্ট ছবি তুলুন।');
  }

  const prompt = `You are a deterministic Bangladeshi document OCR specialist for ALL 4 official document types: Smart NID (10 digits), Classic Laminated NID (13/17 digits), Old Manual Birth Certificate (ফরম-৩), and New Online Digital BDRIS Birth Certificate (17 digits starting with YYYY).
1. VISUAL & RAW-OCR REPAIR RULES (100% DOCUMENT VERBATIM):
   - UNREADABLE OR OCCLUDED TEXT: If any character, digit, or field is blurred, stamped over, or cut off, return "" for that value and set "needs_review": true and confidence=0. NEVER guess, pad, or autocomplete missing NID/BRC digits or names!
   - IGNORE NOISE & ARTIFACTS: Ignore cursive signatures ("স্বাক্ষর"), red/blue rubber stamps, circular seals, watermarks/holograms, QR codes, barcodes, dotted form underlines ("......"), blood group, address lines, nationality ("বাংলাদেশী"/"BANGLADESHI"), and headers ("গণপ্রজাতন্ত্রী বাংলাদেশ সরকার").
   - If the image is blank, unreadable, or NOT an identity document, set doc_type="unknown", confidence=0, needs_review=true, and return "" for all fields.
   - MANDATORY VISARGA (ঃ) HONORIFICS: Use Bengali Visarga "ঃ" + space ("মোঃ ", "মোছাঃ ", "মোসাঃ ", "আঃ ") — NEVER colon "মো:", "মোছা:", "মোসা:", "আ:", dot ".", or "মোং"/"মোছাং".
   - UNICODE NFC NORMALIZATION: Merge decomposed nukta pairs (ড+় -> ড়, ঢ+় -> ঢ়, য+় -> য়), fix broken অ+া -> আ (never অা), merge split vowel signs (ে+া -> ো, ে+ৗ -> ৌ), and keep pre-base signs (ি, ে, ৈ) in logical Unicode order after their consonant or Juktoborno.
   - STRICT BANGLA GLYPH & JUKTOBORNO (যুক্তবর্ণ) INTEGRITY: Preserve all 11 vowels (অ–ঔ), 10 kar signs (া–ৌ), 39 consonants (ক–ঁ), Fola modifiers (্য, ্র, ্ল, ্ব, ্ম, ্ন), রেফ (র্), and conjuncts (ক্ষ, ক্ষ্ম, জ্ঞ, ঞ্জ, ঞ্চ, হ্ম, ত্ত, ত্র, দ্দ, দ্ধ, ব্দ, শ্র, স্ত্র, ন্দ্র, ষ্ণ, ষ্ট, ষ্ঠ, ণ্ড, ন্ড, ন্ত, ন্দ, ন্ন, ম্প, ম্ব, ম্ম, স্ত, স্ব, ল্ল). Disambiguate মোঃ vs মোং (never মোং), ক্ষ vs হ্ম (ব্রাহ্মণবাড়িয়া), জ্ঞ vs ঞ্জ vs ঙ্গ (গঞ্জ, ময়মনসিংহ), ত্ত vs ত্থ vs ঙ (উত্তর, সাত্তার), ব vs র vs ক (রহমান, করিম), ঘ vs ধ, ণ vs ন, ৎ vs ত্, ৪ vs 8, ও/০ vs 0/O.
   - STRICT SCRIPT ISOLATION: Bangla digits (০–৯) ONLY in *_bn; ASCII digits (0–9) ONLY in *_en, IDs, and Dates. Never mix ০/0 or ৪/8.
2. PRESERVE EXISTING VALUES, DOCUMENT LAYOUTS & CONDITIONAL BILINGUAL EXTRACTION:
   - NEW SMART NID: 10 ASCII digits ("NID No" without spaces), DD Mon YYYY -> DD/MM/YYYY, Father/Mother in Bangla only.
   - OLD CLASSIC NID: 13/17 digits ("ID NO"), "স্বামী:" -> put ONLY into "spouse_name_bn" (NEVER father_name_bn!).
   - OLD MANUAL BRC (ফরম-৩): Handwritten/typed Bangla on ruled/dotted lines, 17-digit BRN (Bangla ০-৯ -> ASCII), missing parent NIDs -> "".
   - NEW ONLINE BDRIS BRC (2-column bilingual): 17-digit Birth Registration No starting with birth year YYYY; Date of Birth -> "dob", Date of Registration / Issuance -> "registration_date" (NEVER copy registration_date into dob); Parent NIDs -> father_nid/mother_nid. NEVER copy "বাংলাদেশী"/"BANGLADESHI" as a person's name!
   - BOTH LANGUAGES PRINTED: Keep BOTH exact OCR-extracted values verbatim as printed ("মন্ডল" stays "মন্ডল", "মোসাঃ" stays "মোসাঃ", "নুর" stays "নুর", "MOHAMMAD" stays "MOHAMMAD", fixing only colon-vs-visarga মোঃ/মোছাঃ/আঃ). NEVER overwrite or re-translate either field.
   - ONLY BANGLA PRINTED: Keep exact Bangla in *_bn and return "" for *_en.
   - ONLY ENGLISH PRINTED: Keep exact English in *_en and return "" for *_bn.
   - FEW-SHOT PATTERN: Classic NID "নাম: মোছা: নুরজাহান / স্বামী: মো: খালেক" -> {"doc_type":"nid","name_bn":"মোছাঃ নুরজাহান","spouse_name_bn":"মোঃ খালেক","father_name_bn":"","marital_status_suggestion":"বিবাহিত"}.
Return strictly ONE JSON object with keys: doc_type, doc_number, nid_number, birth_reg_no, father_nid, mother_nid, registration_date, name_bn, name_en, dob, gender, father_name_bn, father_name_en, mother_name_bn, mother_name_en, spouse_name_bn, spouse_name_en, relation_suggestion, marital_status_suggestion, confidence, needs_review.`;

  const webOcrSchema = {
    type: 'OBJECT',
    properties: {
      doc_type: { type: 'STRING', enum: ['nid', 'birth_certificate', 'unknown'] },
      doc_number: { type: 'STRING' },
      nid_number: { type: 'STRING' },
      birth_reg_no: { type: 'STRING' },
      father_nid: { type: 'STRING' },
      mother_nid: { type: 'STRING' },
      registration_date: { type: 'STRING' },
      name_bn: { type: 'STRING' },
      name_en: { type: 'STRING' },
      dob: { type: 'STRING' },
      gender: { type: 'STRING' },
      father_name_bn: { type: 'STRING' },
      father_name_en: { type: 'STRING' },
      mother_name_bn: { type: 'STRING' },
      mother_name_en: { type: 'STRING' },
      spouse_name_bn: { type: 'STRING' },
      spouse_name_en: { type: 'STRING' },
      relation_suggestion: { type: 'STRING' },
      marital_status_suggestion: { type: 'STRING' },
      confidence: { type: 'NUMBER' },
      needs_review: { type: 'BOOLEAN' }
    },
    required: ['doc_type']
  };

  const placeholderRe = /^(?:null|undefined|none|n\/?a|nan|nil|unknown|unreadable|illegible|blurry|unclear|blank|empty|missing|redacted|sample|example|placeholder|dummy|not\s+(?:visible|clear|legible|available|applicable|provided|specified|found|printed|given)|cannot\s+read|can't\s+read|no\s+data|অজানা|অস্পষ্ট|খালি|প্রযোজ্য\s*ন(?:য়|য\u09BC|য)|নেই|নাই|প(?:ড়|ড\u09BC|র)া\s*যা(?:য়|য\u09BC)নি|পা[ওো](?:য়া|য\u09BCা)\s*যা(?:য়|য\u09BC)নি|[-_./\\?؟*#]+|x{3,})$/i;
  const cleanField = (val) => {
    if (val == null) return '';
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
    if (!s || placeholderRe.test(s) || /^(?:বাংলাদেশ[ীি]|bangladeshi|জাত[ীি]য়তা|nationality)$/i.test(s)) return '';
    s = s.replace(/^(?:নিবন্ধিত\s*ব্যক্তির\s*নাম|সন্তানের?\s*নাম|নাম|registered\s*person(?:'s)?\s*name|child(?:'s)?\s*name|applicant(?:'s)?\s*name|Name|পিতার?\s*নাম|পিতা|Father(?:'s Name)?|মাতার?\s*নাম|মাতা|Mother(?:'s Name)?|স্বামী(?:র\s*নাম)?|স্ত্রী(?:র\s*নাম)?|Spouse(?:'s Name)?|Husband(?:'s Name)?|ID\s*NO|NID\s*NO)\s*[:ঃ\-–]+\s*/i, '').trim();
    if (!s || placeholderRe.test(s)) return '';
    return s;
  };
  const isDummyDoc = (d) => {
    if (!d) return true;
    if (/^(\d)\1{7,}$/.test(d)) return true;
    return /^(?:1234567890|0123456789|9876543210|1234567890123|12345678901234567)$/.test(d);
  };
  const pickBestWebDigits = (candidates, expectedType, excludeSet = new Set()) => {
    const clean = (candidates || [])
      .map(c => normalizeDigits(c || '').replace(/[^0-9]/g, ''))
      .filter(Boolean);
    const filtered = clean.filter(d => !excludeSet.has(d) && !isDummyDoc(d));
    if (filtered.length === 0) return '';
    if (expectedType === 'birth_certificate') {
      const brc17 = filtered.find(d => d.length === 17 && /^(19|20)\d{2}/.test(d));
      if (brc17) return brc17;
      const any17 = filtered.find(d => d.length === 17);
      if (any17) return any17;
    } else {
      const exactNid = filtered.find(d => d.length === 10 || d.length === 13 || d.length === 17);
      if (exactNid) return exactNid;
    }
    const longCand = filtered.find(d => d.length >= 10 && d.length <= 17);
    return longCand || '';
  };

  const extractJsonObj = (rawTxt) => {
    let clean = String(rawTxt || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const fence = clean.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fence) clean = fence[1].trim();
    const s = clean.indexOf('{');
    const e = clean.lastIndexOf('}');
    if (s !== -1 && e > s) clean = clean.slice(s, e + 1);
    return JSON.parse(clean);
  };

  const fetchWithTimeout = async (url, options = {}, timeoutMs = 28000) => {
    if (typeof AbortController === 'undefined') return fetch(url, options);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: ac.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const callGem = async () => {
    const isPdfMime = /pdf/i.test(String(mimeType || ''));
    const rawModels = aiProvider === 'gemini_free'
      ? [geminiModel || 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemma-4-26b-a4b-it']
      : [geminiModel || DEFAULT_GEMINI_MODEL, 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.8-flash'];
    const models = Array.from(new Set(rawModels)).filter((m) => !(isPdfMime && /^gemma-/i.test(m)));
    let lastErr = 'Gemini request failed';
    for (const mdl of models) {
      const isGemma = /^gemma-/i.test(mdl);
      try {
        const res = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gKey },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: 'You are a deterministic bilingual (Bangla NFC & English) OCR engine for Bangladeshi NID cards and Birth Registration Certificates. Output 100% verbatim text, strict Visarga (মোঃ/মোছাঃ/মোসাঃ/আঃ), never fabricate unreadable fields, and return valid JSON matching schema.' }]
            },
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: cleanBase64 } }] }],
            generationConfig: isGemma
              ? { response_mime_type: 'application/json' }
              : { response_mime_type: 'application/json', response_schema: webOcrSchema }
          })
        }, 28000);
        const j = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = j?.error?.message || `HTTP ${res.status}`;
          if (res.status === 400 && /API[_\s]?key/i.test(msg)) throw new Error('Gemini API Key সঠিক নয়। অনুগ্রহ করে সঠিক API Key দিন।');
          lastErr = msg;
          continue;
        }
        const txt = (j?.candidates?.[0]?.content?.parts || []).map(p => p?.text || '').join('').trim();
        if (!txt) { lastErr = `${mdl}: খালি উত্তর`; continue; }
        const obj = extractJsonObj(txt);
        obj.ocr_model_used = `${mdl} (browser-direct)`;
        return obj;
      } catch (attemptErr) {
        if (/Gemini API Key সঠিক নয়/.test(attemptErr?.message || '')) throw attemptErr;
        lastErr = `${mdl}: ${attemptErr?.name === 'AbortError' ? 'সময়সীমা শেষ (Timeout)' : (attemptErr?.message || 'request failed')}`;
        continue;
      }
    }
    throw new Error(lastErr);
  };

  const extractDsText = (jsonRes) => {
    const msg = jsonRes?.choices?.[0]?.message || {};
    let content = typeof msg.content === 'string'
      ? msg.content
      : (Array.isArray(msg.content) ? msg.content.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('\n') : '');
    content = String(content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (content) return content;
    const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
    if (reasoning) {
      const endIdx = reasoning.lastIndexOf('}');
      if (endIdx !== -1) {
        let searchFrom = endIdx;
        for (let depth = 0; depth < 12 && searchFrom >= 0; depth++) {
          const startIdx = reasoning.lastIndexOf('{', searchFrom);
          if (startIdx === -1) break;
          try {
            const cand = JSON.parse(reasoning.slice(startIdx, endIdx + 1));
            if (cand && typeof cand === 'object' && !Array.isArray(cand) && (cand.name_bn || cand.name_en || cand.nid_number || cand.birth_reg_no || cand.doc_number)) {
              return JSON.stringify(cand);
            }
          } catch (_) {}
          searchFrom = startIdx - 1;
        }
      }
    }
    return '';
  };

  const callDs = async () => {
    if (/pdf/i.test(String(mimeType || ''))) {
      const err = new Error('DeepSeek Vision সরাসরি PDF ফাইল সাপোর্ট করে না (JPEG/PNG প্রয়োজন)।');
      err.isVisionUnsupported = true;
      throw err;
    }
    const targetModel = 'deepseek-flash';
    let lastErr = 'DeepSeek থেকে কোনো উত্তর পাওয়া যায়নি।';
    const attemptConfigs = [
      { disableThinking: true, useJsonMode: true, maxTokens: 4096 },
      { disableThinking: true, useJsonMode: false, maxTokens: 4096 },
      { disableThinking: false, useJsonMode: false, maxTokens: 8192 }
    ];
    for (const cfg of attemptConfigs) {
      const payload = {
        model: targetModel,
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are a deterministic Bangladeshi document OCR specialist for Smart NID cards (10 digits), Classic Laminated NID cards (13/17 digits), Old Manual Birth Certificates (ফরম-৩), and New Online Digital BDRIS Birth Certificates (17-digit BRN starting with YYYY). Output 100% document-verbatim Bangla (NFC, ড়/ঢ়/য়, আ never অা, strictly Visarga "মোঃ ", "মোছাঃ ", "মোসাঃ ", "আঃ " — NEVER "মো:", "মোছা:", or "মোং", exact যুক্তবর্ণ) and English. Ignore stamps, seals, watermarks, signatures, dotted lines, and nationality labels ("বাংলাদেশী"/"BANGLADESHI"). Put "স্বামী:" strictly into "spouse_name_bn" (never father_name_bn) and keep registration_date separate from dob (DD/MM/YYYY ASCII). Leave unreadable/missing fields as "" with needs_review: true. Output strictly one valid JSON object.' },
          { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${mimeType};base64,${cleanBase64}` } }] }
        ],
        max_tokens: cfg.maxTokens
      };
      if (cfg.disableThinking) payload.thinking = { type: 'disabled' };
      if (cfg.useJsonMode) payload.response_format = { type: 'json_object' };
      let res;
      try {
        res = await fetchWithTimeout('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${dKey}` },
          body: JSON.stringify(payload)
        }, 28000);
      } catch (netErr) {
        lastErr = `${targetModel}: ${netErr?.name === 'AbortError' ? 'সময়সীমা শেষ (Timeout)' : (netErr?.message || 'Network error')}`;
        continue;
      }
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = j?.error?.message || j?.message || `DeepSeek HTTP ${res.status}`;
        if (res.status === 401) throw new Error('DeepSeek API Key সঠিক নয়।');
        if (res.status === 402) throw new Error('DeepSeek অ্যাকাউন্টে ব্যালেন্স শেষ।');
        lastErr = `${targetModel}: ${msg}`;
        if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|unsupported\s*model/i.test(msg) && !/thinking|reasoning|response_format/i.test(msg)) {
          break;
        }
        continue;
      }
      const txt = extractDsText(j);
      if (!txt) { lastErr = `${targetModel}: DeepSeek থেকে কোনো উত্তর পাওয়া যায়নি।`; continue; }
      try {
        const obj = extractJsonObj(txt);
        obj.ocr_model_used = `${targetModel} (${deepseekModel === 'deepseek-chat' ? 'vision' : deepseekModel}, browser-direct)`;
        return obj;
      } catch (parseErr) {
        lastErr = `${targetModel}: ${parseErr.message}`;
        continue;
      }
    }
    const finalErr = new Error(lastErr);
    if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|unsupported\s*model/i.test(lastErr)) {
      finalErr.isVisionUnsupported = true;
    }
    throw finalErr;
  };

  let parsed = null;
  const preferDs = aiProvider === 'deepseek' || (defaultKeySlot === 'deepseek' && Boolean(dKey) && (aiProvider === 'economy' || aiProvider === 'auto'));
  const allowGemFallback = aiProvider !== 'deepseek';
  const allowDsFallback = aiProvider !== 'gemini' && aiProvider !== 'gemini_lite' && aiProvider !== 'gemini_free';
  let dsAttempted = false;
  let gemAttempted = false;
  let gemErr = null;

  if (preferDs && dKey) {
    dsAttempted = true;
    try {
      parsed = await callDs();
    } catch (e) {
      const isAuthOrBal = /Key সঠিক নয়|ব্যালেন্স শেষ/i.test(e.message || '');
      if ((allowGemFallback || e.isVisionUnsupported) && gKey && !isAuthOrBal) {
        gemAttempted = true;
        parsed = await callGem();
        parsed.ocr_model_used = `${parsed.ocr_model_used || 'gemini'} (DeepSeek ব্যাকআপ Gemini Fallback)`;
      } else if (e.isVisionUnsupported) {
        throw new Error(`DeepSeek API সরাসরি ইমেজ OCR (image_url) সাপোর্ট করে না — অনুগ্রহ করে Gemini API Key যুক্ত করুন। (${e.message})`);
      } else {
        throw e;
      }
    }
  }
  if (!parsed && !gemAttempted && gKey && allowGemFallback) {
    gemAttempted = true;
    try {
      parsed = await callGem();
    } catch (e) {
      gemErr = e;
      if (!dKey || !allowDsFallback || dsAttempted) throw e;
    }
  }
  if (!parsed && !dsAttempted && dKey && allowDsFallback) {
    dsAttempted = true;
    try {
      parsed = await callDs();
    } catch (dsBackupErr) {
      if (gemErr && dsBackupErr?.isVisionUnsupported) throw gemErr;
      throw dsBackupErr;
    }
  }

  if (parsed) {
    for (const k of ['name_bn', 'name_en', 'father_name_bn', 'father_name_en', 'mother_name_bn', 'mother_name_en', 'spouse_name_bn', 'spouse_name_en', 'gender', 'relation_suggestion', 'marital_status_suggestion']) {
      parsed[k] = cleanField(parsed[k]);
    }
    if (parsed.gender) {
      const gNorm = String(parsed.gender).trim().toLowerCase();
      if (/^(?:male|m|man|boy|পুরুষ|ছেলে)$/i.test(gNorm)) parsed.gender = 'পুরুষ';
      else if (/^(?:female|f|woman|girl|নারী|মহিলা|মেয়ে|স্ত্রী)$/i.test(gNorm)) parsed.gender = 'নারী';
      else if (/^(?:third|other|hijra|transgender|হিজড়া|হিজড়া|তৃতীয়|অন্যান্য)$/i.test(gNorm)) parsed.gender = 'হিজড়া';
    }
    const hasBnRe = /[\u0980-\u09FF]/;
    const bnDigitMap = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    const namePairs = [
      ['name', 'name_bn', 'name_en'],
      ['father_name', 'father_name_bn', 'father_name_en'],
      ['mother_name', 'mother_name_bn', 'mother_name_en'],
      ['spouse_name', 'spouse_name_bn', 'spouse_name_en']
    ];
    const fieldSources = {};
    const sourceOnly = {};
    const missingTargets = [];
    for (const [baseK, bnK, enK] of namePairs) {
      const bnV = parsed[bnK] || '';
      const enV = normalizeDigits(parsed[enK] || '');
      if (enV && !hasBnRe.test(enV)) parsed[enK] = enV;
      const hasValidBn = Boolean(bnV && hasBnRe.test(bnV));
      const hasValidEn = Boolean(enV && !hasBnRe.test(enV));
      fieldSources[baseK] = {
        bn_source: hasValidBn ? 'ocr' : null,
        en_source: hasValidEn ? 'ocr' : null
      };
      if (hasValidBn && hasValidEn) continue; // Already bilingual: preserve untouched, never call API!
      if (hasValidBn && !hasValidEn) {
        sourceOnly[bnK] = bnV;
        missingTargets.push(enK);
      } else if (hasValidEn && !hasValidBn) {
        sourceOnly[enK] = enV;
        missingTargets.push(bnK);
      }
    }
    if (missingTargets.length > 0 && (gKey || dKey)) {
      const missingPrompt = `You are a deterministic bilingual (Bangla and English) phonetic transliteration engine for Bangladeshi official documents.
STRICT RULES:
1. GENERATE ONLY THE MISSING TARGET KEYS: ${missingTargets.join(', ')}. Already-complete bilingual fields are intentionally excluded — never return or alter unrequested keys.
2. BANGLA -> ENGLISH (*_bn to *_en): Keep source Bangla untouched and output standard ALL-CAPS Bangladeshi phonetic English transliteration — NEVER literal meaning translation (e.g. "সাগর" -> "SAGAR" not "SEA", "আকাশ" -> "AKASH" not "SKY", "মুক্তা" -> "MUKTA" not "PEARL"). Standard prefixes: মোঃ/মো:/মোং -> MD., মোছাঃ/মোছাং -> MST., মোসাঃ/মোসাং -> MOSA., আঃ -> ABDUL, মৃত/লেট -> LATE. Standard local spellings: আব্দুল -> ABDUL, হোসেন -> HOSSAIN, রহমান -> RAHMAN, ইসলাম -> ISLAM, আক্তার -> AKTER, বেগম -> BEGUM, চৌধুরী -> CHOWDHURY, ভূঁইয়া -> BHUIYAN, উদ্দিন -> UDDIN, গঞ্জ -> GANJ, পুর -> PUR, বাজার -> BAZAR. Use ASCII digits (0-9) and single spaces only.
3. ENGLISH -> BANGLA (*_en to *_bn): Keep source English untouched and output accurate Bangladeshi Bengali Unicode (NFC, precomposed ড়/ঢ়/য়, আ not অা, single-codepoint ো/ৌ) phonetic transliteration preserving proper vowels, consonants, diacritics (কার/ফলা/রেফ), double-consonant geminates (JANNAT -> জান্নাত, ABBAS -> আব্বাস, MANNAN -> মান্নান, SATTAR -> সাত্তার, SAIFULLAH -> সাইফুল্লাহ), Bangla digits (০–৯), and conjuncts (যুক্তবর্ণ: ক্ষ, ক্ষ্ম, জ্ঞ, ঞ্জ, ঞ্চ, হ্ম, ত্ত, ত্র, দ্দ, দ্ধ, ব্দ, শ্র, স্ত্র, ন্দ্র, ষ্ণ, ষ্ট, ষ্ঠ, ণ্ড, ন্ড, ন্ত, ন্দ, ন্ন, ম্প, ম্ব, ম্ম, স্ত, স্ব, ল্ল). "MD." -> "মোঃ", "MST." -> "মোছাঃ", "MOSA." -> "মোসাঃ", "LATE" -> "মৃত".
4. Return strictly ONE valid JSON object containing ONLY these keys: ${missingTargets.join(', ')}.
Source fields (READ-ONLY):
${JSON.stringify(sourceOnly)}`;
      let completedObj = null;
      let dsTranslitAttempted = false;
      const runDsTranslit = async () => {
        dsTranslitAttempted = true;
        const cRes = await fetchWithTimeout('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${dKey}` },
          body: JSON.stringify({
            model: deepseekModel === 'deepseek-chat' ? 'deepseek-chat' : 'deepseek-flash',
            temperature: 0,
            thinking: { type: 'disabled' },
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: 'You are a high-precision bilingual (Bangla & English) phonetic transliteration assistant. Fill ONLY the requested missing target-language keys using accurate phonetic transliteration and Bangla juktoborno. Never alter existing values. Output strictly one valid JSON object.' },
              { role: 'user', content: missingPrompt }
            ],
            max_tokens: 1024
          })
        }, 20000);
        if (cRes.ok) {
          const cj = await cRes.json().catch(() => ({}));
          const cTxt = extractDsText(cj);
          if (cTxt) completedObj = extractJsonObj(cTxt);
        }
      };
      if (dKey && allowDsFallback && (preferDs || !gKey || !allowGemFallback)) {
        try { await runDsTranslit(); } catch (_) {}
      }
      if (!completedObj && gKey && allowGemFallback) {
        try {
          const mdl = geminiModel || DEFAULT_GEMINI_MODEL;
          const cRes = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gKey },
            body: JSON.stringify({
              contents: [{ parts: [{ text: missingPrompt }] }],
              generationConfig: { response_mime_type: 'application/json' }
            })
          }, 20000);
          if (cRes.ok) {
            const cj = await cRes.json().catch(() => ({}));
            const cTxt = (cj?.candidates?.[0]?.content?.parts || []).map(p => p?.text || '').join('').trim();
            if (cTxt) completedObj = extractJsonObj(cTxt);
          }
        } catch (_) {}
      }
      if (!completedObj && dKey && allowDsFallback && !dsTranslitAttempted) {
        try { await runDsTranslit(); } catch (_) {}
      }
      if (completedObj && typeof completedObj === 'object') {
        for (const [baseK, bnK, enK] of namePairs) {
          const curBn = parsed[bnK] || '';
          const curEn = parsed[enK] || '';
          const candEn = cleanField(completedObj[enK]);
          const candBn = cleanField(completedObj[bnK]);
          if (curBn && hasBnRe.test(curBn) && (!curEn || hasBnRe.test(curEn)) && candEn && !hasBnRe.test(candEn)) {
            parsed[enK] = normalizeDigits(candEn).toUpperCase();
            fieldSources[baseK].en_source = 'generated';
          }
          if (curEn && !hasBnRe.test(curEn) && (!curBn || !hasBnRe.test(curBn)) && candBn && hasBnRe.test(candBn)) {
            parsed[bnK] = candBn;
            fieldSources[baseK].bn_source = 'generated';
          }
        }
      }
    }
    for (const [, bnK, enK] of namePairs) {
      if (parsed[bnK] && hasBnRe.test(parsed[bnK])) {
        parsed[bnK] = String(parsed[bnK]).replace(/[0-9]/g, d => bnDigitMap[Number(d)]);
      }
      if (parsed[enK] && !hasBnRe.test(parsed[enK])) {
        parsed[enK] = normalizeDigits(parsed[enK]);
      }
    }
    parsed.field_sources = fieldSources;
    parsed.dob = parsed.dob ? standardizeWebDate(parsed.dob) : '';
    const regDateNorm = parsed.registration_date ? standardizeWebDate(parsed.registration_date, true) : '';
    const dobDigits = parsed.dob ? parsed.dob.replace(/\D/g, '') : '';
    const regDigits = regDateNorm ? regDateNorm.replace(/\D/g, '') : '';
    const fNid = normalizeDigits(parsed.father_nid || '').replace(/[^0-9]/g, '');
    const mNid = normalizeDigits(parsed.mother_nid || '').replace(/[^0-9]/g, '');
    parsed.father_nid = fNid;
    parsed.mother_nid = mNid;
    const excludeSet = new Set([fNid, mNid, dobDigits, regDigits].filter(Boolean));
    const rawNid = normalizeDigits(parsed.nid_number || '').replace(/[^0-9]/g, '');
    const rawBrc = normalizeDigits(parsed.birth_reg_no || '').replace(/[^0-9]/g, '');
    const rawDoc = normalizeDigits(parsed.doc_number || '').replace(/[^0-9]/g, '');
    const cleanNid = pickBestWebDigits(
      parsed.doc_type === 'birth_certificate' ? [rawNid] : [rawNid, rawDoc],
      'nid',
      excludeSet
    );
    const cleanBrc = pickBestWebDigits([rawBrc, rawDoc], 'birth_certificate', excludeSet);
    const hasBrcMeta = Boolean(fNid || mNid || regDateNorm);
    const warnings = [];
    if (docType === 'birth_certificate' || (parsed.doc_type === 'birth_certificate' && cleanBrc.length === 17 && (hasBrcMeta || !rawNid || rawNid === cleanBrc))) {
      parsed.doc_type = 'birth_certificate';
      parsed.birth_reg_no = cleanBrc;
      parsed.doc_number = parsed.birth_reg_no;
      parsed.nid_number = '';
      if (!parsed.birth_reg_no || parsed.birth_reg_no.length !== 17) {
        warnings.push('জন্ম নিবন্ধন নম্বর ১৭ সংখ্যার নয় বা পড়া যায়নি — অনুগ্রহ করে যাচাই করুন।');
      }
    } else {
      parsed.doc_type = parsed.doc_type === 'unknown' ? 'unknown' : 'nid';
      let finalNid = cleanNid;
      const webBirthYear = (String(parsed.dob || '').match(/\b(19\d{2}|20\d{2})\b/) || [])[1] || '';
      if (finalNid.length === 13) {
        if (webBirthYear) {
          finalNid = webBirthYear + finalNid;
          parsed.nid_converted_to_17 = true;
        } else {
          warnings.push('১৩ সংখ্যার NID-র জন্মসাল না পাওয়ায় ১৭ সংখ্যায় রূপান্তর করা যায়নি — জন্মতারিখ যাচাই করুন।');
        }
      }
      parsed.nid_number = finalNid;
      parsed.doc_number = parsed.nid_number;
      parsed.birth_reg_no = '';
      if (parsed.doc_type === 'unknown' || (!parsed.name_bn && !parsed.name_en && !parsed.nid_number)) {
        warnings.push('ছবিটি স্পষ্ট আইডি/জন্ম সনদ হিসেবে পড়া যায়নি — অনুগ্রহ করে স্পষ্ট ছবি দিন।');
      } else if (!parsed.nid_number || ![10, 17].includes(parsed.nid_number.length)) {
        warnings.push('NID নম্বরটি ১০ বা ১৭ সংখ্যার নয় — অনুগ্রহ করে যাচাই করুন।');
      }
    }
    if (!parsed.dob) warnings.push('জন্ম তারিখ সঠিকভাবে পড়া যায়নি (DD/MM/YYYY)।');
    for (const [bk, ek] of [['name_bn', 'name_en'], ['father_name_bn', 'father_name_en'], ['mother_name_bn', 'mother_name_en'], ['spouse_name_bn', 'spouse_name_en']]) {
      if (parsed[ek]) parsed[ek] = normalizeDirectWebPrefix(parsed[ek], parsed[bk]);
    }
    parsed.marital_status = maritalStatus || parsed.marital_status_suggestion || ((parsed.spouse_name_bn || parsed.spouse_name_en) ? 'বিবাহিত' : '');
    parsed.religion = religion || '';
    parsed.mobile_number = normalizeDigits(mobileNumber || '').replace(/[^0-9]/g, '');
    const rawWebConf = parsed.confidence;
    const numWebConf = typeof rawWebConf === 'number' ? rawWebConf : (/^\d+(?:\.\d+)?$/.test(String(rawWebConf || '').trim()) ? Number(rawWebConf) : NaN);
    if ((Number.isFinite(numWebConf) && numWebConf > 0 && numWebConf < 0.6) || /^(?:low|very_low|poor)$/i.test(String(rawWebConf || '').trim())) {
      parsed.confidence = 'low';
      warnings.push('ছবিটি কিছুটা ঝাপসা/অস্পষ্ট মনে হচ্ছে — সাবমিটের আগে সব তথ্য মিলিয়ে নিন।');
    } else if (Number.isFinite(numWebConf) && numWebConf >= 0.6) {
      parsed.confidence = numWebConf >= 0.85 ? 'high' : 'medium';
    }
    parsed.ocr_warnings = warnings;
    parsed.needs_review = Boolean(
      parsed.needs_review === true ||
      String(parsed.needs_review || '').toLowerCase() === 'true' ||
      parsed.confidence === 'low' ||
      (typeof parsed.confidence === 'number' && parsed.confidence > 0 && parsed.confidence < 0.6) ||
      parsed.doc_type === 'unknown' ||
      warnings.length > 0
    );
    return { success: true, data: parsed };
  }
  return null;
}

let _fcWebProgressTimer = null;
let _fcWebProgressStart = 0;

function updateWebScanProgress(pct, message, subText) {
  const fill = document.getElementById('loadingProgressBar');
  const pctEl = document.getElementById('loadingPct');
  const subEl = document.getElementById('loadingSubText');
  const elapsedEl = document.getElementById('loadingElapsed');
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (fill) fill.style.width = `${p}%`;
  if (pctEl) pctEl.textContent = `${p}%`;
  if (message && loadingMsg) loadingMsg.textContent = message;
  if (subText && subEl) subEl.textContent = subText;
  if (elapsedEl && _fcWebProgressStart) {
    elapsedEl.textContent = `${Math.max(0, Math.round((Date.now() - _fcWebProgressStart) / 1000))}s`;
  }
}

function showLoading(show, message) {
  if (_fcWebProgressTimer) {
    clearInterval(_fcWebProgressTimer);
    _fcWebProgressTimer = null;
  }
  if (show) {
    loadingIndicator.style.display = 'flex';
    btnCapture.disabled = true;
    _fcWebProgressStart = Date.now();
    let pct = 10;
    updateWebScanProgress(pct, message || 'প্রসেসিং হচ্ছে...', 'ধাপ: ছবি অপ্টিমাইজ ও পাঠানো হচ্ছে');
    _fcWebProgressTimer = setInterval(() => {
      if (pct < 84) {
        pct = Math.min(84, pct + (pct < 40 ? 9 : pct < 68 ? 5 : 2));
        const sub = pct < 35 ? 'ধাপ: ছবি কম্প্রেশন ও আপলোড'
          : pct < 65 ? 'ধাপ: AI OCR বাংলা ও ইংরেজি বিশ্লেষণ'
            : 'ধাপ: বাংলা সনদ ইংরেজি রূপান্তর ও যাচাই';
        updateWebScanProgress(pct, null, sub);
      } else {
        updateWebScanProgress(pct);
      }
    }, 600);
  } else {
    updateWebScanProgress(100);
    loadingIndicator.style.display = 'none';
    btnCapture.disabled = false;
  }
}

function displayResults(data) {
  if (!data) return;
  lastExtractedNid = data;
  if (typeof ensureWebSurveyTimerStarted === 'function') {
    ensureWebSurveyTimerStarted({
      startReason: 'ocr_result',
      docNumber: data.doc_number || data.nid_number || data.birth_reg_no || '',
      docId: data.family_id || data.doc_number || data.nid_number || data.birth_reg_no || '',
      applicantName: data.name_bn || data.name_en || '',
      docType: data.doc_type || 'nid'
    });
  }
  resultCard.style.display = 'block';

  const resDocType = document.getElementById('resDocType');
  if (resDocType) {
    const label = data.doc_type === 'birth_certificate' ? 'ডিজিটাল জন্ম নিবন্ধন (BRC)' : 'জাতীয় পরিচয়পত্র (NID)';
    resDocType.textContent = data.ocr_model_used ? `${label} • ${data.ocr_model_used}` : label;
  }

  const cleanDispBn = (v) => String(v || '')
    .replace(/\u0985\u09BE/g, '\u0986')
    .replace(/(^|\s)(মোছা|মোসা|মো|আ)\s*[:.](?=\s|[\u0980-\u09FF]|$)/g, '$1$2ঃ')
    .replace(/(^|\s)(মোছা|মোসা)ং(?=[\s.:\u0980-\u09FF]|$)/g, '$1$2ঃ')
    .replace(/(^|\s)মোং(?=[\s.:]|$)/g, '$1মোঃ')
    .replace(/(^|\s)(মোছা|মোসা|মো|আ)ঃ(?=[\u0980-\u09FF])/g, '$1$2ঃ ')
    .replace(/\s+/g, ' ').trim();
  const dispNameBn = cleanDispBn(data.name_bn);
  const dispFatherBn = cleanDispBn(data.father_name_bn);
  const dispMotherBn = cleanDispBn(data.mother_name_bn);
  const dispSpouseBn = cleanDispBn(data.spouse_name_bn);

  document.getElementById('resNameBn').textContent = (dispNameBn || 'পাওয়া যায়নি') + (data.auto_transliterated_bn ? ' (স্বয়ংক্রিয় বাংলা)' : '');
  document.getElementById('resNameEn').textContent = (data.name_en || 'পাওয়া যায়নি') + (data.auto_transliterated_en ? ' (স্বয়ংক্রিয় ইংরেজি)' : '');
  let nidDisplay = data.doc_number || data.nid_number || data.birth_reg_no || 'পাওয়া যায়নি';
  if (data.nid_converted_to_17) {
    nidDisplay += ' (১৭ ডিজিট করা হয়েছে)';
  }
  document.getElementById('resNid').textContent = nidDisplay;
  document.getElementById('resDob').textContent = data.dob || 'পাওয়া যায়নি';
  document.getElementById('resGender').textContent = data.gender || 'পাওয়া যায়নি';
  document.getElementById('resFatherBn').textContent = dispFatherBn || 'পাওয়া যায়নি';
  document.getElementById('resFatherEn').textContent = data.father_name_en || 'পাওয়া যায়নি';
  document.getElementById('resMotherBn').textContent = dispMotherBn || 'পাওয়া যায়নি';
  document.getElementById('resMotherEn').textContent = data.mother_name_en || 'পাওয়া যায়নি';

  const spouseRow = document.getElementById('resSpouseRow');
  const spouseBn = document.getElementById('resSpouseBn');
  if (spouseRow && spouseBn) {
    if (dispSpouseBn) {
      spouseBn.textContent = data.spouse_name_en ? `${dispSpouseBn} (${data.spouse_name_en})` : dispSpouseBn;
      spouseRow.style.display = 'flex';
    } else {
      spouseRow.style.display = 'none';
    }
  }

  const resCost = document.getElementById('resCost');
  if (data.ocr_usage) {
    const stats = recordScanCostUsage(data.ocr_usage);
    if (resCost) {
      const u = data.ocr_usage;
      const tot = stats ? ` | সেশন: $${Number(stats.totalUsd || 0).toFixed(5)}` : '';
      const dsTag = data.deepseek_en_completed ? ` + ${data.deepseek_en_completed}` : '';
      const compTag = data.ocr_completeness && typeof data.ocr_completeness.scorePct === 'number'
        ? ` • ${data.ocr_completeness.scorePct}% সম্পূর্ণ`
        : '';
      resCost.textContent = `$${Number(u.costUsd || 0).toFixed(5)} (~৳${Number(u.costBdt || 0).toFixed(3)}) • ${u.totalTokens || 0} tok${u.estimated ? ' (est)' : ''}${dsTag}${compTag}${tot}`;
    }
  } else if (resCost) {
    resCost.textContent = data.ocr_model_used || 'Standard';
  }

  const resWarnings = document.getElementById('resWarnings');
  if (resWarnings) {
    const uiWarnings = Array.isArray(data.ocr_warnings) ? [...data.ocr_warnings] : [];
    if (data.needs_review === true && !uiWarnings.some(w => /যাচাই|Needs Review|পড়া যায়নি|ঝাপসা/i.test(w))) {
      uiWarnings.unshift('যাচাই প্রয়োজন (Needs Review): ডকুমেন্টের কিছু অংশ অস্পষ্ট বা অসম্পূর্ণ — সাবমিটের আগে তথ্য মিলিয়ে নিন।');
    }
    if (uiWarnings.length > 0) {
      resWarnings.textContent = '';
      uiWarnings.forEach((w, idx) => {
        if (idx > 0) resWarnings.appendChild(document.createElement('br'));
        resWarnings.appendChild(document.createTextNode('⚠️ ' + w));
      });
      resWarnings.style.display = 'block';
    } else {
      resWarnings.style.display = 'none';
    }
  }

  // Smooth scroll into view
  resultCard.scrollIntoView({ behavior: 'smooth' });
}

btnDismissResult.addEventListener('click', () => {
  resultCard.style.display = 'none';
  lastExtractedNid = null;
  const mobEl = document.getElementById('mobileNumber');
  if (mobEl) mobEl.value = '';
});

// ==========================================================================
// 🗺️ Survey Map & Pre-Survey Quick Check Module (v2.0.0)
// ==========================================================================

const PENDING_HOUSES_STORAGE_KEY = 'fc_pending_survey_houses_v1';

const TAG_CONFIG = {
  no_female_nid: { label: '🪪 প্রধান নারীর NID নেই', cls: 'tag-danger', isBlocked: true },
  female_under_18: { label: '🔞 বয়স ১৮-এর কম', cls: 'tag-danger', isBlocked: true },
  sim_not_own_nid: { label: '📱 সিম নিজ NID-তে নেই', cls: 'tag-warn', isFixable: true },
  child_brc_missing: { label: '👶 জন্ম নিবন্ধন (BRC) নেই', cls: 'tag-warn', isFixable: true },
  member_doc_missing: { label: '👥 সদস্য ডকুমেন্ট নেই', cls: 'tag-info', isFixable: true }
};

let surveyHousesMap = new Map();
let houseMarkersById = new Map();
let currentLiveGps = null; // Actual device GPS position only
let selectedPinGps = null; // Manual map-tap or edited-house pin coordinates
let liveGpsWatchId = null;
let isLiveGpsTracking = false;
let leafletMap = null;
let leafletMarkersLayer = null;
let leafletTileLayer = null;
let myLocationMarker = null;
let myLocationAccuracyCircle = null;
let myLocationInnerRadarCircle = null;
let myLocationOuterRadarCircle = null;
let manualPinMarker = null;
let mapToastTimer = null;
let isSatellite = false;
let activeMapFilter = 'all';
let activeHouseSort = 'newest';
let mapSearchQuery = '';
let hasAutoFittedMapBounds = false;
let modalGpsReqSeq = 0;
let isSavingHouse = false;

// Live Nearby Applications & House Info Radar State
const NEARBY_SPATIAL_CACHE_KEY = 'fc_nearby_spatial_cache_v1';
let nearbyRadarRadiusMeters = (() => {
  try {
    const v = Number(localStorage.getItem('fc_nearby_radius_m') || 50);
    return [25, 50, 100, 200].includes(v) ? v : 50;
  } catch (_) { return 50; }
})();
let nearbyRadarStatusFilter = 'all';
let nearbyHideOfficeClusters = (() => {
  try { return localStorage.getItem('fc_nearby_hide_office') !== '0'; } catch (_) { return true; }
})();
let nearbyVibrateEnabled = (() => {
  try { return localStorage.getItem('fc_nearby_vibrate') === '1'; } catch (_) { return false; }
})();
let nearbyLastRenderPos = null;
let nearbyLastRenderAtMs = 0;
const nearbyVibratedIds = new Set();
let nearbyWakeLock = null;
let mapAutoFollowEnabled = true;

function syncMapAutoFollowBtnUI() {
  const btn = document.getElementById('btnMapAutoFollow');
  if (!btn) return;
  btn.classList.toggle('btn-primary', mapAutoFollowEnabled);
  btn.classList.toggle('btn-outline', !mapAutoFollowEnabled);
  btn.setAttribute('aria-pressed', mapAutoFollowEnabled ? 'true' : 'false');
  btn.textContent = mapAutoFollowEnabled ? '🧲 অটো-ফলো চালু' : '🧲 অটো-ফলো';
}

// DOM Elements for Navigation & View
const navTabScanner = document.getElementById('navTabScanner');
const navTabMap = document.getElementById('navTabMap');
const navTabObserver = document.getElementById('navTabObserver');
const btnOpenQuickCheck = document.getElementById('btnOpenQuickCheck');
const viewScanner = document.getElementById('viewScanner');
const viewMap = document.getElementById('viewMap');
const viewObserver = document.getElementById('viewObserver');
const mapHouseCountBadge = document.getElementById('mapHouseCountBadge');
const observerQueueBadge = document.getElementById('observerQueueBadge');

// DOM Elements for Map View
const statTotalHouses = document.getElementById('statTotalHouses');
const statCompletedHouses = document.getElementById('statCompletedHouses');
const statFixableHouses = document.getElementById('statFixableHouses');
const statBlockedHouses = document.getElementById('statBlockedHouses');
const houseSearchInput = document.getElementById('houseSearchInput');
const houseSortSelect = document.getElementById('houseSortSelect');
const btnMapNewHouse = document.getElementById('btnMapNewHouse');
const btnCenterMyLocation = document.getElementById('btnCenterMyLocation');
const btnLiveGpsTrack = document.getElementById('btnLiveGpsTrack');
const btnToggleSatellite = document.getElementById('btnToggleSatellite');
const btnRefreshHouses = document.getElementById('btnRefreshHouses');
const mapLocationToast = document.getElementById('mapLocationToast');
const houseListFeed = document.getElementById('houseListFeed');
const filteredHouseCount = document.getElementById('filteredHouseCount');

// DOM Elements for Modal
const quickHouseModal = document.getElementById('quickHouseModal');
const btnModalCloseHouse = document.getElementById('btnModalCloseHouse');
const modalHouseDocId = document.getElementById('modalHouseDocId');
const modalLadyName = document.getElementById('modalLadyName');
const modalLadyNid = document.getElementById('modalLadyNid');
const modalContactPhone = document.getElementById('modalContactPhone');
const modalVillage = document.getElementById('modalVillage');
const modalGpsStatusText = document.getElementById('modalGpsStatusText');
const modalGpsCoords = document.getElementById('modalGpsCoords');
const btnModalRefreshGps = document.getElementById('btnModalRefreshGps');
const modalGpsAccuracyBadge = document.getElementById('modalGpsAccuracyBadge');
const modalPlusCodeBadge = document.getElementById('modalPlusCodeBadge');
const chkLadyNid = document.getElementById('chkLadyNid');
const chkLadyAge = document.getElementById('chkLadyAge');
const chkLadySim = document.getElementById('chkLadySim');
const chkChildBrc = document.getElementById('chkChildBrc');
const chkMembersDoc = document.getElementById('chkMembersDoc');
const modalMissingTagsPreview = document.getElementById('modalMissingTagsPreview');
const modalMissingTagsList = document.getElementById('modalMissingTagsList');
const modalHouseNotes = document.getElementById('modalHouseNotes');
const btnSaveHouseRecord = document.getElementById('btnSaveHouseRecord');
const btnLaunchPortalEligible = document.getElementById('btnLaunchPortalEligible');

function isValidLatLng(lat, lng) {
  if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return false;
  const la = Number(lat);
  const ln = Number(lng);
  return Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180 && !(la === 0 && ln === 0);
}

function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
  if (!isValidLatLng(lat1, lng1) || !isValidLatLng(lat2, lng2)) return null;
  const R = 6371000;
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const dLat = toRad(Number(lat2) - Number(lat1));
  const dLng = toRad(Number(lng2) - Number(lng1));
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatDistanceBn(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 1000) return `${toBnDigits(Math.round(meters))} মিঃ`;
  return `${toBnDigits((meters / 1000).toFixed(2))} কিমি`;
}

function calculateBearingBn(lat1, lng1, lat2, lng2) {
  if (!isValidLatLng(lat1, lng1) || !isValidLatLng(lat2, lng2)) return { deg: 0, arrow: '•', labelBn: '' };
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dLng = toRad(Number(lng2) - Number(lng1));
  const y = Math.sin(dLng) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLng);
  const deg = (toDeg(Math.atan2(y, x)) + 360) % 360;
  const dirs = [
    { arrow: '⬆️', labelBn: 'উত্তর' },
    { arrow: '↗️', labelBn: 'উত্তর-পূর্ব' },
    { arrow: '➡️', labelBn: 'পূর্ব' },
    { arrow: '↘️', labelBn: 'দক্ষিণ-পূর্ব' },
    { arrow: '⬇️', labelBn: 'দক্ষিণ' },
    { arrow: '↙️', labelBn: 'দক্ষিণ-পশ্চিম' },
    { arrow: '⬅️', labelBn: 'পশ্চিম' },
    { arrow: '↖️', labelBn: 'উত্তর-পশ্চিম' }
  ];
  const idx = Math.round(deg / 45) % 8;
  return { deg: Math.round(deg), ...dirs[idx] };
}

function getAdaptiveAtHouseRadius(accuracy) {
  const acc = Number(accuracy);
  if (!Number.isFinite(acc) || acc <= 0) return 25;
  return Math.min(40, Math.max(25, Math.round(acc + 8)));
}

async function acquireNearbyWakeLock() {
  try {
    if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && !nearbyWakeLock && !document.hidden) {
      nearbyWakeLock = await navigator.wakeLock.request('screen');
      nearbyWakeLock.addEventListener?.('release', () => { nearbyWakeLock = null; });
    }
  } catch (_) {}
}

function releaseNearbyWakeLock() {
  if (nearbyWakeLock) {
    try { nearbyWakeLock.release(); } catch (_) {}
    nearbyWakeLock = null;
  }
}

function syncNearbyRadarButtonsUI() {
  if (btnLiveGpsTrack) {
    btnLiveGpsTrack.classList.toggle('tracking-active', isLiveGpsTracking);
    btnLiveGpsTrack.textContent = isLiveGpsTracking ? '📡 ট্র্যাকিং চালু' : '📡 লাইভ ট্র্যাক';
  }
  const btnRadar = document.getElementById('btnNearbyToggleRadar');
  if (btnRadar) {
    btnRadar.classList.toggle('btn-danger', isLiveGpsTracking);
    btnRadar.classList.toggle('btn-primary', !isLiveGpsTracking);
    btnRadar.textContent = isLiveGpsTracking ? '⏹️ লাইভ রাডার বন্ধ' : '📡 লাইভ রাডার চালু';
  }
}

// Open Location Code (Plus Code) Standalone Encoder
function encodePlusCode(lat, lng) {
  try {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return '';
    const CODE_ALPHABET = '23456789CFGHJMPQRVWX';
    const latitude = Math.min(89.999999, Math.max(-90, Number(lat))) + 90;
    const longitude = Math.min(179.999999, Math.max(-180, Number(lng))) + 180;
    let code = '';
    let latVal = latitude;
    let lngVal = longitude;
    const latGrid = 20;
    const lngGrid = 20;
    for (let i = 0; i < 4; i++) {
      const latDigit = Math.min(19, Math.floor(latVal / latGrid));
      const lngDigit = Math.min(19, Math.floor(lngVal / lngGrid));
      code += CODE_ALPHABET.charAt(latDigit) + CODE_ALPHABET.charAt(lngDigit);
      latVal = (latVal % latGrid) * 20;
      lngVal = (lngVal % lngGrid) * 20;
      if (i === 3) code += '+';
    }
    const latDigit = Math.min(19, Math.floor(latVal / latGrid));
    const lngDigit = Math.min(19, Math.floor(lngVal / lngGrid));
    code += CODE_ALPHABET.charAt(latDigit) + CODE_ALPHABET.charAt(lngDigit);
    return code;
  } catch (_) {
    return '';
  }
}

// Multi-sampling High-Accuracy GPS Locator (never overwrites real GPS with fallback)
function acquireHighAccuracyLocation(maxWaitMs = 6000, opts = {}) {
  const maxStaleMs = Number(opts.maxStaleMs || 120000);
  return new Promise((resolve) => {
    const freshLive = currentLiveGps && !currentLiveGps.isFallback && (Date.now() - (currentLiveGps.timestamp || 0)) <= maxStaleMs
      ? currentLiveGps
      : null;
    if (!navigator.geolocation) {
      return resolve(freshLive || { lat: 23.757, lng: 89.644, accuracy: 50, plusCode: encodePlusCode(23.757, 89.644), isFallback: true, reason: 'unsupported' });
    }

    let bestSample = null;
    let samplesCount = 0;
    let watchId = null;
    let done = false;

    const toSampleObj = (pos) => ({
      lat: Number(pos.coords.latitude.toFixed(6)),
      lng: Number(pos.coords.longitude.toFixed(6)),
      accuracy: Math.max(1, Math.round(pos.coords.accuracy || 15)),
      plusCode: encodePlusCode(pos.coords.latitude, pos.coords.longitude),
      timestamp: Date.now(),
      isFallback: false
    });

    const finalize = (errReason = '', overrideSample = null) => {
      if (done) return;
      done = true;
      if (watchId !== null) {
        try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
        watchId = null;
      }
      const winner = overrideSample || bestSample;
      if (winner) {
        currentLiveGps = winner;
        return resolve(winner);
      }
      if (freshLive) return resolve(freshLive);
      resolve({ lat: 23.757, lng: 89.644, accuracy: 50, plusCode: encodePlusCode(23.757, 89.644), isFallback: true, reason: errReason || 'timeout' });
    };

    const runNetworkFallback = (origReason = 'timeout') => {
      if (bestSample) return finalize();
      if (origReason === 'denied') return finalize('denied');
      if (watchId !== null) {
        try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
        watchId = null;
      }
      if (typeof navigator.geolocation?.getCurrentPosition !== 'function') return finalize(origReason);
      navigator.geolocation.getCurrentPosition(
        (pos2) => finalize('', toSampleObj(pos2)),
        (err2) => {
          const reason = err2?.code === 1 ? 'denied' : (err2?.code === 2 ? 'unavailable' : origReason);
          finalize(reason);
        },
        { enableHighAccuracy: false, timeout: 4500, maximumAge: 180000 }
      );
    };

    const timer = setTimeout(() => {
      if (bestSample) finalize();
      else runNetworkFallback('timeout');
    }, maxWaitMs);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        samplesCount++;
        const sample = toSampleObj(pos);

        if (!bestSample || sample.accuracy < bestSample.accuracy) {
          bestSample = sample;
        }

        // If high precision attained (<= 8 meters) or enough samples collected, resolve early
        if (sample.accuracy <= 8 || samplesCount >= 4) {
          clearTimeout(timer);
          finalize();
        }
      },
      (err) => {
        console.warn('[Geolocation] notice:', err.message);
        clearTimeout(timer);
        const reason = err.code === 1 ? 'denied' : (err.code === 2 ? 'unavailable' : 'timeout');
        if (reason === 'denied') finalize('denied');
        else runNetworkFallback(reason);
      },
      {
        enableHighAccuracy: true,
        timeout: maxWaitMs,
        maximumAge: opts.forceFresh ? 0 : 2000
      }
    );
  });
}

function startLiveGpsTracking() {
  if (!navigator.geolocation) {
    showMapToast('⚠️ এই ব্রাউজারে লাইভ জিপিএস সাপোর্ট নেই');
    return false;
  }
  if (liveGpsWatchId !== null) return true;
  isLiveGpsTracking = true;
  mapAutoFollowEnabled = true;
  syncMapAutoFollowBtnUI();
  syncNearbyRadarButtonsUI();
  acquireNearbyWakeLock();
  showMapToast('📡 লাইভ জিপিএস ও কাছাকাছি রাডার চালু হয়েছে...');
  liveGpsWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      const sample = {
        lat: Number(pos.coords.latitude.toFixed(6)),
        lng: Number(pos.coords.longitude.toFixed(6)),
        accuracy: Math.max(1, Math.round(pos.coords.accuracy || 15)),
        plusCode: encodePlusCode(pos.coords.latitude, pos.coords.longitude),
        timestamp: Date.now(),
        isFallback: false
      };
      // Accuracy gate: ignore sudden poor GPS spikes (>80m) when a recent precise fix exists
      const prev = currentLiveGps && !currentLiveGps.isFallback ? currentLiveGps : null;
      if (prev && sample.accuracy > 80 && prev.accuracy <= 40 && (sample.timestamp - (prev.timestamp || 0)) < 45000) {
        updateNearbyGpsHeader(sample, { ignoredSpike: true });
        return;
      }
      currentLiveGps = sample;
      renderMyLocationMarker(sample);
      if (leafletMap && mapAutoFollowEnabled && viewMap && viewMap.style.display !== 'none') {
        leafletMap.panTo([sample.lat, sample.lng], { animate: true, duration: 0.45 });
      }
      const movedM = nearbyLastRenderPos
        ? calculateDistanceMeters(nearbyLastRenderPos.lat, nearbyLastRenderPos.lng, sample.lat, sample.lng)
        : 999;
      const elapsedMs = Date.now() - nearbyLastRenderAtMs;
      if (movedM === null || movedM >= 15 || elapsedMs >= 10000) {
        nearbyLastRenderPos = { lat: sample.lat, lng: sample.lng };
        nearbyLastRenderAtMs = Date.now();
        renderLiveNearbyRadar({ fromLiveWatch: true });
        if (leafletMap && viewMap && viewMap.style.display !== 'none') {
          renderMapHouses({ skipNearbyRadar: true });
        }
      } else {
        updateNearbyGpsHeader(sample);
      }
    },
    (err) => {
      console.warn('[LiveTrack] notice:', err.message);
      if (err.code === 1) {
        stopLiveGpsTracking();
        showMapToast('⚠️ লোকেশন পারমিশন দেওয়া হয়নি — ব্রাউজার সেটিংস থেকে Allow করুন');
      }
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 2000 }
  );
  return true;
}

function stopLiveGpsTracking() {
  if (liveGpsWatchId !== null) {
    try { navigator.geolocation.clearWatch(liveGpsWatchId); } catch (_) {}
    liveGpsWatchId = null;
  }
  isLiveGpsTracking = false;
  releaseNearbyWakeLock();
  syncNearbyRadarButtonsUI();
}

function toggleLiveGpsTracking() {
  if (isLiveGpsTracking) {
    stopLiveGpsTracking();
    showMapToast('⏹️ লাইভ জিপিএস রাডার বন্ধ হয়েছে');
  } else {
    startLiveGpsTracking();
    if (currentLiveGps && !currentLiveGps.isFallback) {
      renderMyLocationMarker(currentLiveGps);
      renderLiveNearbyRadar({ force: true });
      if (leafletMap) {
        leafletMap.setView([currentLiveGps.lat, currentLiveGps.lng], Math.max(leafletMap.getZoom(), 18));
      }
    }
  }
}

function showMapToast(msg, durationMs = 2800) {
  if (!mapLocationToast) return;
  if (mapToastTimer) {
    clearTimeout(mapToastTimer);
    mapToastTimer = null;
  }
  mapLocationToast.textContent = msg;
  mapLocationToast.style.display = 'block';
  mapToastTimer = setTimeout(() => {
    mapLocationToast.style.display = 'none';
    mapToastTimer = null;
  }, durationMs);
}

function isGhostTimerOnlyDoc(out) {
  if (!out || typeof out !== 'object') return true;
  if (out.docId === 'SURVEY_TIMERS') return true;
  const hasRealName = Boolean(
    (out.primary_lady_name_bn && String(out.primary_lady_name_bn).trim())
    || (out.name_bn && String(out.name_bn).trim())
    || (out.name_en && String(out.name_en).trim())
    || (out.lady_name && String(out.lady_name).trim())
  );
  const hasCoords = isValidLatLng(out.lat, out.lng);
  const hasIssues = Array.isArray(out.issues) && out.issues.length > 0;
  const hasMeta = Boolean(
    out.nid_number || out.birth_reg_no || out.mobile_number || out.contact_phone
    || out.village || out.notes || out.survey_status
    || Number(out.summary_readiness_pct) > 0 || Number(out.section3_completed_count) > 0
  );
  return !hasRealName && !hasCoords && !hasIssues && !hasMeta;
}

function mergeHouseIntoMap(incoming, opts = {}) {
  if (!incoming || !incoming.docId) return null;
  if (isGhostTimerOnlyDoc(incoming)) return null;
  const rawDocId = String(incoming.docId).trim();
  const cleanFamilyId = String(incoming.family_id || '').trim();
  const cleanNid = String(incoming.nid_number || '').trim();
  const docId = (cleanFamilyId && (rawDocId.startsWith('nid_') || (cleanNid && rawDocId === cleanNid)))
    ? cleanFamilyId
    : rawDocId;

  let existing = surveyHousesMap.get(docId);
  if (cleanFamilyId && cleanNid) {
    const legacyKeys = [`nid_${cleanNid}`, cleanNid].filter(k => k !== docId && surveyHousesMap.has(k));
    legacyKeys.forEach((lk) => {
      const legacy = surveyHousesMap.get(lk);
      if (legacy && !existing) existing = legacy;
      surveyHousesMap.delete(lk);
    });
  }
  const preferIncoming = Boolean(opts.preferIncoming);
  const explicitEdit = Boolean(opts.explicitEdit);

  const pickStr = (a, b) => (preferIncoming ? (a || b || '') : (b || a || ''));
  const pickEditableStr = (inVal, exVal) => {
    if (explicitEdit) return String(inVal ?? '');
    return pickStr(inVal, exVal);
  };
  const hasInCoords = isValidLatLng(incoming.lat, incoming.lng);
  const hasExCoords = existing && isValidLatLng(existing.lat, existing.lng);

  let lat;
  let lng;
  let accuracy;
  if (preferIncoming && hasInCoords) {
    lat = Number(incoming.lat);
    lng = Number(incoming.lng);
    accuracy = Number(incoming.accuracy) || existing?.accuracy || 15;
  } else if (hasExCoords && !hasInCoords) {
    lat = Number(existing.lat);
    lng = Number(existing.lng);
    accuracy = Number(existing.accuracy) || 15;
  } else if (hasInCoords) {
    lat = Number(incoming.lat);
    lng = Number(incoming.lng);
    accuracy = Number(incoming.accuracy) || existing?.accuracy || 15;
  }

  const mergedIssues = ((preferIncoming || explicitEdit) && Array.isArray(incoming.issues))
    ? incoming.issues
    : (Array.isArray(existing?.issues) && existing.issues.length > 0
      ? existing.issues
      : (Array.isArray(incoming.issues) ? incoming.issues : []));

  const mergedStatus = preferIncoming
    ? (incoming.survey_status || existing?.survey_status || '')
    : (existing?.survey_status || incoming.survey_status || '');

  const merged = {
    ...(existing || {}),
    ...incoming,
    docId,
    family_id: pickStr(cleanFamilyId, existing?.family_id),
    ladyName: pickStr(incoming.ladyName || incoming.primary_lady_name_bn || incoming.name_bn || incoming.lady_name, existing?.ladyName),
    primary_lady_name_bn: pickStr(incoming.primary_lady_name_bn || incoming.ladyName || incoming.name_bn, existing?.primary_lady_name_bn),
    nid_number: pickEditableStr(cleanNid, existing?.nid_number),
    contactPhone: pickEditableStr(incoming.contactPhone ?? incoming.mobile_number, existing?.contactPhone || existing?.mobile_number),
    mobile_number: pickEditableStr(incoming.mobile_number ?? incoming.contactPhone, existing?.mobile_number || existing?.contactPhone),
    village: pickEditableStr(incoming.village, existing?.village),
    notes: pickEditableStr(incoming.notes, existing?.notes),
    surveyor_name: pickStr(incoming.surveyor_name, existing?.surveyor_name),
    survey_duration_sec: Number(incoming.survey_duration_sec) > 0 ? Number(incoming.survey_duration_sec) : (Number(existing?.survey_duration_sec) || 0),
    survey_duration_label: pickStr(incoming.survey_duration_label, existing?.survey_duration_label),
    issues: mergedIssues,
    survey_status: mergedStatus,
    updated_at: pickStr(incoming.updated_at, existing?.updated_at)
  };

  if (isValidLatLng(lat, lng)) {
    merged.lat = lat;
    merged.lng = lng;
    merged.accuracy = accuracy;
    merged.plusCode = incoming.plusCode || incoming.plus_code || existing?.plusCode || existing?.plus_code || encodePlusCode(lat, lng);
  } else {
    delete merged.lat;
    delete merged.lng;
    merged.plusCode = incoming.plusCode || incoming.plus_code || existing?.plusCode || existing?.plus_code || '';
  }

  if (!explicitEdit && (Number(merged.summary_readiness_pct) >= 90 || Number(merged.section3_completed_count) >= 3)) {
    merged.survey_status = 'COMPLETED';
  } else if (!merged.survey_status) {
    const hasBlocked = merged.issues.some(i => i === 'no_female_nid' || i === 'female_under_18');
    merged.survey_status = hasBlocked ? 'INCOMPLETE_BLOCKED' : 'INCOMPLETE_ACTIONABLE';
  }

  surveyHousesMap.set(docId, merged);
  return merged;
}

function renderManualPinMarker(pos) {
  if (!leafletMap || !pos || !isValidLatLng(pos.lat, pos.lng)) return;
  if (manualPinMarker) {
    manualPinMarker.setLatLng([pos.lat, pos.lng]);
  } else {
    const pinIcon = L.divIcon({
      html: `<div style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.4));">${getMarkerPinSvg('#7c3aed', '📌')}</div>`,
      className: '',
      iconSize: [32, 42],
      iconAnchor: [16, 42]
    });
    manualPinMarker = L.marker([pos.lat, pos.lng], { icon: pinIcon, draggable: true }).addTo(leafletMap);
    manualPinMarker.bindTooltip('📌 নির্বাচিত বাড়ির পিন (ড্র্যাগ করে সরানো যাবে)', { direction: 'top', offset: [0, -38] });
    manualPinMarker.on('dragend', () => {
      const ll = manualPinMarker.getLatLng();
      selectedPinGps = {
        lat: Number(ll.lat.toFixed(6)),
        lng: Number(ll.lng.toFixed(6)),
        accuracy: 3,
        plusCode: encodePlusCode(ll.lat, ll.lng),
        timestamp: Date.now(),
        isManualPin: true,
        isFallback: false
      };
      showMapToast(`📌 পিন সরানো হয়েছে (${selectedPinGps.plusCode})`);
    });
  }
}

let isMapPinMode = false;

function setMapPinMode(enabled) {
  isMapPinMode = Boolean(enabled);
  const btnPin = document.getElementById('btnToggleMapPinMode');
  if (btnPin) {
    btnPin.classList.toggle('active', isMapPinMode);
    btnPin.setAttribute('aria-pressed', isMapPinMode ? 'true' : 'false');
    btnPin.textContent = isMapPinMode ? '📌 পিন মোড চালু' : '📌 পিন মোড';
  }
  const mapEl = document.getElementById('surveyMap');
  if (mapEl) mapEl.style.cursor = isMapPinMode ? 'crosshair' : '';
}

function dropManualPinAtLatLng(latlng) {
  if (!latlng) return;
  selectedPinGps = {
    lat: Number(latlng.lat.toFixed(6)),
    lng: Number(latlng.lng.toFixed(6)),
    accuracy: 5,
    plusCode: encodePlusCode(latlng.lat, latlng.lng),
    timestamp: Date.now(),
    isManualPin: true,
    isFallback: false
  };
  renderManualPinMarker(selectedPinGps);
  setMapPinMode(false);
  showMapToast(`📌 ম্যাপ পিন সেট হয়েছে (${selectedPinGps.plusCode}) — "📍 নতুন বাড়ি ট্যাগ" চাপুন`);
}

// Leaflet Map Initialization
function initLeafletMap() {
  if (leafletMap || typeof L === 'undefined') return;

  const mapEl = document.getElementById('surveyMap');
  if (!mapEl) return;

  // Default coordinate (Rajbari, Bangladesh)
  const defaultLat = (currentLiveGps && isValidLatLng(currentLiveGps.lat, currentLiveGps.lng)) ? currentLiveGps.lat : 23.757;
  const defaultLng = (currentLiveGps && isValidLatLng(currentLiveGps.lat, currentLiveGps.lng)) ? currentLiveGps.lng : 89.644;

  leafletMap = L.map(mapEl, {
    zoomControl: true,
    attributionControl: true
  }).setView([defaultLat, defaultLng], 15);

  leafletTileLayer = createRoadmapTileLayer().addTo(leafletMap);
  leafletMarkersLayer = L.layerGroup().addTo(leafletMap);

  leafletMap.on('popupopen', (ev) => {
    const popupEl = ev?.popup?.getElement?.();
    if (!popupEl) return;
    popupEl.querySelectorAll('.fc-popup-edit-btn[data-doc-id]').forEach((btn) => {
      if (btn.dataset.fcEditBound === '1') return;
      btn.dataset.fcEditBound = '1';
      btn.addEventListener('click', () => {
        const docId = btn.getAttribute('data-doc-id');
        if (docId) window.__editHouseRecord(docId);
      });
    });
  });

  // Guarded manual pin drop: only drops on regular click when Pin Mode is active (prevents accidental taps while panning)
  leafletMap.on('click', (e) => {
    if (!isMapPinMode) return;
    dropManualPinAtLatLng(e.latlng);
  });
  // Long-press / right-click drops a manual pin directly anytime
  leafletMap.on('contextmenu', (e) => {
    dropManualPinAtLatLng(e.latlng);
  });
  // Pause auto-follow when user drags the map manually so the map never fights user panning
  leafletMap.on('dragstart', () => {
    if (mapAutoFollowEnabled) {
      mapAutoFollowEnabled = false;
      syncMapAutoFollowBtnUI();
    }
  });

  const handleResize = () => {
    if (leafletMap && viewMap && viewMap.style.display !== 'none') {
      leafletMap.invalidateSize();
    }
  };
  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', () => setTimeout(handleResize, 250));
}

function createRoadmapTileLayer() {
  let fellBackToCarto = false;
  const roadLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&hl=bn&x={x}&y={y}&z={z}', {
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Maps'
  });
  roadLayer.on('tileerror', () => {
    if (fellBackToCarto || isSatellite || !leafletMap || leafletTileLayer !== roadLayer) return;
    fellBackToCarto = true;
    try { leafletMap.removeLayer(roadLayer); } catch (_) {}
    leafletTileLayer = L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png', {
      subdomains: 'abcd',
      maxZoom: 20,
      attribution: '&copy; CARTO &copy; OpenStreetMap'
    }).addTo(leafletMap);
    showMapToast('🗺️ ব্যাকআপ রোডম্যাপ (CARTO) সক্রিয়');
  });
  return roadLayer;
}

function createSatelliteTileLayer() {
  let fellBackToEsri = false;
  const satLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&hl=bn&x={x}&y={y}&z={z}', {
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 20,
    attribution: '&copy; Google Satellite'
  });
  satLayer.on('tileerror', () => {
    if (fellBackToEsri || !isSatellite || !leafletMap || leafletTileLayer !== satLayer) return;
    fellBackToEsri = true;
    try { leafletMap.removeLayer(satLayer); } catch (_) {}
    leafletTileLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: '&copy; Esri'
    }).addTo(leafletMap);
    showMapToast('🛰️ Esri স্যাটেলাইট ব্যাকআপ লেয়ার সক্রিয়');
  });
  return satLayer;
}

function toggleMapSatelliteLayer() {
  if (!leafletMap || !leafletTileLayer) return;
  isSatellite = !isSatellite;
  leafletMap.removeLayer(leafletTileLayer);

  if (isSatellite) {
    leafletTileLayer = createSatelliteTileLayer().addTo(leafletMap);
    if (btnToggleSatellite) btnToggleSatellite.textContent = '🗺️ সাধারণ ভিউ';
    showMapToast('🛰️ গুগল স্যাটেলাইট হাইব্রিড ম্যাপ সক্রিয়');
  } else {
    leafletTileLayer = createRoadmapTileLayer().addTo(leafletMap);
    if (btnToggleSatellite) btnToggleSatellite.textContent = '🛰️ স্যাটেলাইট';
    showMapToast('🗺️ সাধারণ রোডম্যাপ ভিউ সক্রিয়');
  }
}

function renderMyLocationMarker(pos) {
  if (!leafletMap || !pos || !isValidLatLng(pos.lat, pos.lng)) return;
  if (myLocationMarker) {
    myLocationMarker.setLatLng([pos.lat, pos.lng]);
  } else {
    const pulseHtml = `
      <div style="position:relative; width:22px; height:22px;">
        <div style="position:absolute; width:22px; height:22px; background:rgba(2,132,199,0.35); border-radius:50%; animation:ping 1.4s cubic-bezier(0,0,0.2,1) infinite;"></div>
        <div style="position:absolute; top:4px; left:4px; width:14px; height:14px; background:#0284c7; border:2.5px solid #fff; border-radius:50%; box-shadow:0 2px 5px rgba(0,0,0,0.3);"></div>
      </div>
    `;
    const pulseIcon = L.divIcon({
      html: pulseHtml,
      className: '',
      iconSize: [22, 22],
      iconAnchor: [11, 11]
    });
    myLocationMarker = L.marker([pos.lat, pos.lng], { icon: pulseIcon, zIndexOffset: 500 }).addTo(leafletMap);
  }
  const accRadius = Math.max(5, Math.min(250, Number(pos.accuracy) || 15));
  if (typeof L.circle === 'function') {
    if (myLocationAccuracyCircle) {
      myLocationAccuracyCircle.setLatLng([pos.lat, pos.lng]);
      myLocationAccuracyCircle.setRadius(accRadius);
    } else {
      myLocationAccuracyCircle = L.circle([pos.lat, pos.lng], {
        radius: accRadius,
        color: '#0284c7',
        weight: 1,
        fillColor: '#38bdf8',
        fillOpacity: 0.12,
        interactive: false
      }).addTo(leafletMap);
    }

    // Live Proximity Radar Rings: inner adaptive At-House ring (25-40m) + outer Nearby ring (default 50m)
    const innerR = getAdaptiveAtHouseRadius(pos.accuracy);
    const outerR = Math.max(innerR, Number(nearbyRadarRadiusMeters) || 50);
    if (myLocationInnerRadarCircle) {
      myLocationInnerRadarCircle.setLatLng([pos.lat, pos.lng]);
      myLocationInnerRadarCircle.setRadius(innerR);
    } else {
      myLocationInnerRadarCircle = L.circle([pos.lat, pos.lng], {
        radius: innerR,
        color: '#10b981',
        weight: 2,
        fillColor: '#10b981',
        fillOpacity: 0.1,
        interactive: false
      }).addTo(leafletMap);
    }
    if (myLocationOuterRadarCircle) {
      myLocationOuterRadarCircle.setLatLng([pos.lat, pos.lng]);
      myLocationOuterRadarCircle.setRadius(outerR);
    } else {
      myLocationOuterRadarCircle = L.circle([pos.lat, pos.lng], {
        radius: outerR,
        color: '#0369a1',
        weight: 1.8,
        dashArray: '6 5',
        fillColor: '#0ea5e9',
        fillOpacity: 0.05,
        interactive: false
      }).addTo(leafletMap);
    }
  }
}

function getMarkerPinSvg(colorHex, symbol) {
  return `
    <svg width="32" height="42" viewBox="0 0 32 42" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M16 0C7.163 0 0 7.163 0 16C0 27.2 14.5 40.8 15.1 41.4C15.6 41.8 16.4 41.8 16.9 41.4C17.5 40.8 32 27.2 32 16C32 7.163 24.837 0 16 0Z" fill="${colorHex}" stroke="#ffffff" stroke-width="1.5"/>
      <circle cx="16" cy="15" r="8.5" fill="#ffffff"/>
      <text x="16" y="19" font-size="11" font-weight="bold" fill="${colorHex}" text-anchor="middle">${symbol}</text>
    </svg>
  `;
}

function createHouseMarkerIcon(house) {
  let color = '#f59e0b';
  let symbol = '⚠️';

  if (house.survey_status === 'COMPLETED') {
    color = '#16a34a';
    symbol = '✓';
  } else if (house.survey_status === 'INCOMPLETE_BLOCKED') {
    color = '#dc2626';
    symbol = '✕';
  } else if (house.survey_status === 'IN_PROGRESS') {
    color = '#2563eb';
    symbol = '⏳';
  } else if (house.issues?.includes('sim_not_own_nid')) {
    color = '#d97706';
    symbol = '📱';
  } else if (house.issues?.includes('child_brc_missing')) {
    color = '#0284c7';
    symbol = '👶';
  }

  const svg = getMarkerPinSvg(color, symbol);
  return L.divIcon({
    html: `<div style="filter: drop-shadow(0 3px 6px rgba(0,0,0,0.35));">${svg}</div>`,
    className: '',
    iconSize: [32, 42],
    iconAnchor: [16, 42],
    popupAnchor: [0, -40]
  });
}

function buildHousePopupHtml(h) {
  const isDone = h.survey_status === 'COMPLETED';
  const isBlocked = h.survey_status === 'INCOMPLETE_BLOCKED';
  const isInProgress = h.survey_status === 'IN_PROGRESS';
  const badgeCls = isDone ? 'badge-green' : (isBlocked ? 'badge-red' : 'badge-orange');
  const badgeText = isDone ? '🟢 সম্পন্ন' : (isBlocked ? '🔴 ব্লকড' : (isInProgress ? '🔵 পোর্টালে চলমান' : '🟠 বাকি সমস্যা'));

  let tagsHtml = '';
  if (Array.isArray(h.issues) && h.issues.length > 0) {
    tagsHtml = h.issues.map(tKey => {
      const cfg = TAG_CONFIG[tKey] || { label: tKey, cls: 'tag-warn' };
      return `<span class="tag-badge ${cfg.cls}">${escapeHtml(cfg.label)}</span>`;
    }).join(' ');
  } else if (isDone) {
    tagsHtml = '<span class="tag-badge tag-info">✅ ফ্যামিলি কার্ড সম্পূর্ণ</span>';
  }

  const hasCoords = Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng)) && !(Number(h.lat) === 0 && Number(h.lng) === 0);
  const latNum = hasCoords ? Number(h.lat) : null;
  const lngNum = hasCoords ? Number(h.lng) : null;
  const navUrl = hasCoords ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(latNum)},${encodeURIComponent(lngNum)}` : '';
  const hasDuration = Number(h.survey_duration_sec) > 0;
  const durationLabel = h.survey_duration_label || (hasDuration ? `${toBnDigits(h.survey_duration_sec)} সেঃ` : '');
  const plusCodeVal = h.plusCode || h.plus_code || '';

  const famIdDisp = h.family_id || (h.docId && !String(h.docId).startsWith('nid_') && String(h.docId) !== String(h.nid_number || '') ? h.docId : '');
  const nidDisp = h.nid_number || '';

  return `
    <div class="fc-popup-content">
      <div class="fc-popup-hdr">
        <b>👩 ${escapeHtml(h.ladyName || 'নামবিহীন')}</b>
        <span class="status-badge ${badgeCls}">${badgeText}</span>
      </div>
      <div style="font-size:0.75rem; color:#475569; margin-bottom:4px;">
        ${famIdDisp ? `পরিবার আইডি: <code>${escapeHtml(famIdDisp)}</code> • ` : ''}
        ${nidDisp ? `NID: <code>${escapeHtml(nidDisp)}</code> • ` : ''}
        ${(!famIdDisp && !nidDisp && h.docId) ? `আইডি: <code>${escapeHtml(h.docId)}</code> • ` : ''}
        ${h.contactPhone ? `মোবাইল: <a href="tel:${escapeHtml(h.contactPhone)}">${escapeHtml(h.contactPhone)}</a>` : 'মোবাইল: নেই'}
        ${hasDuration ? ` • ⏱️ সময়: <b>${escapeHtml(durationLabel)}</b>` : ''}
      </div>
      ${h.village ? `<div style="font-size:0.74rem; color:#64748b; margin-bottom:4px;">🏠 ${escapeHtml(h.village)}</div>` : ''}
      ${hasCoords ? `<div style="font-size:0.72rem; color:#0f766e; margin-bottom:4px;">🛰️ ${escapeHtml(String(latNum))}, ${escapeHtml(String(lngNum))}${plusCodeVal ? ` (${escapeHtml(plusCodeVal)})` : ''}</div>` : ''}
      ${tagsHtml ? `<div class="fc-popup-tags">${tagsHtml}</div>` : ''}
      ${h.notes ? `<div class="fc-popup-notes">📝 ${escapeHtml(h.notes)}</div>` : ''}
      <div style="display:flex; gap:5px; margin-top:8px;">
        ${navUrl ? `<a href="${navUrl}" target="_blank" rel="noopener" class="fc-popup-btn" style="flex:1;">🧭 দিকনির্দেশনা</a>` : ''}
        <button type="button" class="fc-popup-btn fc-popup-edit-btn" data-doc-id="${escapeHtml(h.docId)}">✏️ এডিট</button>
      </div>
    </div>
  `;
}

// Render markers on Leaflet map & house list feed
function renderMapHouses(opts = {}) {
  const allHouses = Array.from(surveyHousesMap.values());
  if (mapHouseCountBadge) mapHouseCountBadge.textContent = toBnDigits(allHouses.length);
  const canRenderMapLayers = Boolean(leafletMap && leafletMarkersLayer && typeof L !== 'undefined');
  if (canRenderMapLayers) {
    leafletMarkersLayer.clearLayers();
    if (typeof houseMarkersById !== 'undefined' && houseMarkersById) houseMarkersById.clear();
  }

  let countDone = 0;
  let countFixable = 0;
  let countBlocked = 0;
  let countSim = 0;
  let countBrc = 0;
  let countNoGps = 0;

  allHouses.forEach(h => {
    if (h.survey_status === 'COMPLETED') countDone++;
    else if (h.survey_status === 'INCOMPLETE_BLOCKED') countBlocked++;
    else countFixable++;

    if (h.issues?.includes('sim_not_own_nid')) countSim++;
    if (h.issues?.includes('child_brc_missing')) countBrc++;
    if (!isValidLatLng(h.lat, h.lng)) countNoGps++;
  });

  // Update Stats Box
  if (statTotalHouses) statTotalHouses.textContent = toBnDigits(allHouses.length);
  if (statCompletedHouses) statCompletedHouses.textContent = toBnDigits(countDone);
  if (statFixableHouses) statFixableHouses.textContent = toBnDigits(countFixable);
  if (statBlockedHouses) statBlockedHouses.textContent = toBnDigits(countBlocked);
  if (mapHouseCountBadge) mapHouseCountBadge.textContent = toBnDigits(allHouses.length);

  // Update Filter Badges
  const fAll = document.getElementById('countFilterAll');
  const fDone = document.getElementById('countFilterDone');
  const fSim = document.getElementById('countFilterSim');
  const fBrc = document.getElementById('countFilterBrc');
  const fBlocked = document.getElementById('countFilterBlocked');
  const fNoGps = document.getElementById('countFilterNoGps');
  if (fAll) fAll.textContent = toBnDigits(allHouses.length);
  if (fDone) fDone.textContent = toBnDigits(countDone);
  if (fSim) fSim.textContent = toBnDigits(countSim);
  if (fBrc) fBrc.textContent = toBnDigits(countBrc);
  if (fBlocked) fBlocked.textContent = toBnDigits(countBlocked);
  if (fNoGps) fNoGps.textContent = toBnDigits(countNoGps);

  // Filter & Search Logic
  const query = normalizeDigits((mapSearchQuery || '').trim().toLowerCase());
  const filtered = allHouses.filter(h => {
    // 1. Filter match
    if (activeMapFilter === 'completed' && h.survey_status !== 'COMPLETED') return false;
    if (activeMapFilter === 'blocked' && h.survey_status !== 'INCOMPLETE_BLOCKED') return false;
    if (activeMapFilter === 'sim_missing' && !h.issues?.includes('sim_not_own_nid')) return false;
    if (activeMapFilter === 'brc_missing' && !h.issues?.includes('child_brc_missing')) return false;
    if (activeMapFilter === 'no_gps' && isValidLatLng(h.lat, h.lng)) return false;

    // 2. Search query match
    if (query) {
      const hay = normalizeDigits([
        h.ladyName,
        h.contactPhone,
        h.docId,
        h.nid_number,
        h.family_id,
        h.notes,
        h.village,
        h.plusCode || h.plus_code
      ].filter(Boolean).join(' ')).toLowerCase();
      if (!hay.includes(query)) {
        return false;
      }
    }
    return true;
  });

  // Sort houses (newest / nearest / status)
  const sortMode = typeof activeHouseSort === 'string' ? activeHouseSort : 'newest';
  const refGps = (typeof currentLiveGps !== 'undefined' && currentLiveGps && !currentLiveGps.isFallback && isValidLatLng(currentLiveGps.lat, currentLiveGps.lng))
    ? currentLiveGps
    : null;
  filtered.sort((a, b) => {
    if (sortMode === 'nearest' && refGps) {
      const da = calculateDistanceMeters(refGps.lat, refGps.lng, a.lat, a.lng);
      const db = calculateDistanceMeters(refGps.lat, refGps.lng, b.lat, b.lng);
      const va = da === null ? Number.MAX_SAFE_INTEGER : da;
      const vb = db === null ? Number.MAX_SAFE_INTEGER : db;
      if (va !== vb) return va - vb;
    }
    if (sortMode === 'status') {
      const rank = (s) => (s === 'INCOMPLETE_BLOCKED' ? 0 : (s === 'INCOMPLETE_ACTIONABLE' ? 1 : (s === 'IN_PROGRESS' ? 2 : 3)));
      const rDiff = rank(a.survey_status) - rank(b.survey_status);
      if (rDiff !== 0) return rDiff;
    }
    const ta = Date.parse(a.updated_at || '') || 0;
    const tb = Date.parse(b.updated_at || '') || 0;
    return tb - ta;
  });

  if (filteredHouseCount) {
    filteredHouseCount.textContent = `${toBnDigits(filtered.length)}টি বাড়ি দেখানো হচ্ছে`;
  }

  const validGeoHouses = [];

  // Add markers to map when Leaflet is ready
  const livePos = (typeof currentLiveGps !== 'undefined' && currentLiveGps && !currentLiveGps.isFallback && isValidLatLng(currentLiveGps.lat, currentLiveGps.lng))
    ? currentLiveGps
    : null;
  const innerR = (livePos && typeof getAdaptiveAtHouseRadius === 'function') ? getAdaptiveAtHouseRadius(livePos.accuracy) : 25;
  const outerR = Math.max(innerR, (typeof nearbyRadarRadiusMeters !== 'undefined' ? Number(nearbyRadarRadiusMeters) : 50) || 50);
  const trackingActive = typeof isLiveGpsTracking !== 'undefined' && Boolean(isLiveGpsTracking);

  if (canRenderMapLayers) {
    filtered.forEach(h => {
      if (isValidLatLng(h.lat, h.lng)) {
        validGeoHouses.push(h);
        const distM = (livePos && typeof calculateDistanceMeters === 'function') ? calculateDistanceMeters(livePos.lat, livePos.lng, h.lat, h.lng) : null;
        const insideRadar = !livePos || (distM !== null && distM <= outerR);
        const atHouse = Boolean(livePos && distM !== null && distM <= innerR);
        const icon = createHouseMarkerIcon(h);
        const marker = L.marker([h.lat, h.lng], {
          icon,
          opacity: (livePos && trackingActive && !insideRadar) ? 0.48 : 1,
          zIndexOffset: atHouse ? 380 : (insideRadar && livePos ? 200 : 0)
        });
        marker.bindPopup(buildHousePopupHtml(h));
        if (livePos && distM !== null && distM <= outerR && typeof formatDistanceBn === 'function') {
          const shortName = String(h.ladyName || '').trim().split(/\s+/).slice(0, 2).join(' ') || 'বাড়ি';
          marker.bindTooltip(`${shortName} • ${formatDistanceBn(distM)}`, {
            permanent: atHouse || distM <= 45,
            direction: 'top',
            offset: [0, -38],
            className: 'fc-map-near-lbl'
          });
        }
        leafletMarkersLayer.addLayer(marker);
        if (typeof houseMarkersById !== 'undefined' && houseMarkersById && h.docId) {
          houseMarkersById.set(h.docId, marker);
        }
      }
    });
  }

  // Render list feed
  renderHouseListFeed(filtered);

  // Keep Live Nearby Radar synced with latest merged map & application records
  if (!opts.skipNearbyRadar && typeof renderLiveNearbyRadar === 'function') {
    renderLiveNearbyRadar({ silent: true });
  }

  // Auto-center bounds only once on initial render when no live GPS yet
  if (canRenderMapLayers && !hasAutoFittedMapBounds && validGeoHouses.length > 0 && !currentLiveGps && !selectedPinGps) {
    const group = L.featureGroup(validGeoHouses.map(h => L.marker([h.lat, h.lng])));
    try {
      leafletMap.fitBounds(group.getBounds().pad(0.12));
      hasAutoFittedMapBounds = true;
    } catch (_) {}
  }
}

let activeHouseViewMode = 'cards';
const houseViewToggleBtn = document.getElementById('houseViewToggleBtn');
if (houseViewToggleBtn) {
  houseViewToggleBtn.addEventListener('click', () => {
    activeHouseViewMode = activeHouseViewMode === 'tree' ? 'cards' : 'tree';
    houseViewToggleBtn.classList.toggle('active', activeHouseViewMode === 'tree');
    houseViewToggleBtn.textContent = activeHouseViewMode === 'tree' ? '📋 কার্ড ভিউ' : '🌳 ট্রি ভিউ';
    renderMapHouses();
  });
}

function renderHouseTreeView(houses) {
  if (!houseListFeed) return;
  const groups = new Map();
  houses.forEach((h) => {
    const branchName = String(h.village || '').trim() || 'অজানা গ্রাম/এলাকা';
    if (!groups.has(branchName)) groups.set(branchName, []);
    groups.get(branchName).push(h);
  });

  const branchesHtml = Array.from(groups.entries()).map(([village, items]) => {
    const leavesHtml = items.map((h) => {
      const isDone = h.survey_status === 'COMPLETED';
      const isBlocked = h.survey_status === 'INCOMPLETE_BLOCKED';
      const isInProgress = h.survey_status === 'IN_PROGRESS';
      const dot = isDone ? '🟢' : (isBlocked ? '🔴' : (isInProgress ? '🔵' : '🟠'));
      const famIdDisp = h.family_id || (h.docId && !String(h.docId).startsWith('nid_') && String(h.docId) !== String(h.nid_number || '') ? h.docId : '');
      const nidDisp = h.nid_number || '';
      const hasCoords = Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng)) && !(Number(h.lat) === 0 && Number(h.lng) === 0);
      const plusCodeVal = h.plusCode || h.plus_code || '';
      return `
        <li class="house-tree-leaf" data-doc-id="${escapeHtml(h.docId)}" data-lat="${hasCoords ? Number(h.lat) : ''}" data-lng="${hasCoords ? Number(h.lng) : ''}">
          <div class="house-tree-leaf-top">
            <span>${dot} ${escapeHtml(h.ladyName || 'নামবিহীন')}</span>
            <span style="font-size:0.72rem; color:#64748b;">${hasCoords ? '📍 ম্যাপে দেখুন' : '⚠️ GPS নেই'}</span>
          </div>
          <div class="house-tree-leaf-ids">
            ${famIdDisp ? `<span>পরিবার আইডি: <code>${escapeHtml(famIdDisp)}</code></span>` : ''}
            ${nidDisp ? `<span>NID: <code>${escapeHtml(nidDisp)}</code></span>` : ''}
            ${!famIdDisp && !nidDisp && h.docId ? `<span>আইডি: <code>${escapeHtml(h.docId)}</code></span>` : ''}
          </div>
          ${hasCoords ? `<div class="house-tree-leaf-geo">${escapeHtml(String(h.lat))}, ${escapeHtml(String(h.lng))}${plusCodeVal ? ` (${escapeHtml(plusCodeVal)})` : ''}</div>` : ''}
        </li>
      `;
    }).join('');

    return `
      <div class="house-tree-branch">
        <div class="house-tree-branch-title">
          <span>📁 ${escapeHtml(village)}</span>
          <span class="badge-sub">${toBnDigits(items.length)}টি পরিবার</span>
        </div>
        <ul class="house-tree-leaves">${leavesHtml}</ul>
      </div>
    `;
  }).join('');

  houseListFeed.innerHTML = `
    <div class="house-tree-root">
      <div class="house-tree-header">🌳 লোকেশন ট্রি — মোট ${toBnDigits(houses.length)}টি পরিবার (${toBnDigits(groups.size)}টি গ্রাম/এলাকা)</div>
      ${branchesHtml}
    </div>
  `;
}

function renderHouseListFeed(houses) {
  if (!houseListFeed) return;
  if (!houses || houses.length === 0) {
    houseListFeed.innerHTML = '<div style="text-align:center; color:#64748b; font-size:0.82rem; padding:20px;">কোনো বাড়ি পাওয়া যায়নি। নতুন বাড়ি যোগ করতে "📍 নতুন বাড়ি ট্যাগ" চাপুন।</div>';
    return;
  }

  if (typeof activeHouseViewMode !== 'undefined' && activeHouseViewMode === 'tree' && typeof renderHouseTreeView === 'function') {
    renderHouseTreeView(houses);
    return;
  }

  const refGps = (typeof currentLiveGps !== 'undefined' && currentLiveGps && !currentLiveGps.isFallback && Number.isFinite(Number(currentLiveGps.lat)) && Number.isFinite(Number(currentLiveGps.lng)))
    ? currentLiveGps
    : null;

  houseListFeed.innerHTML = '';
  if (Array.isArray(houseListFeed.children)) houseListFeed.children.length = 0;
  houses.forEach(h => {
    const card = document.createElement('div');
    const isDone = h.survey_status === 'COMPLETED';
    const isBlocked = h.survey_status === 'INCOMPLETE_BLOCKED';
    const isInProgress = h.survey_status === 'IN_PROGRESS';
    const statusCls = isDone ? 'status-completed' : (isBlocked ? 'status-blocked' : 'status-fixable');
    const badgeCls = isDone ? 'badge-green' : (isBlocked ? 'badge-red' : 'badge-orange');
    const badgeText = isDone ? '🟢 সম্পন্ন' : (isBlocked ? '🔴 ব্লকড' : (isInProgress ? '🔵 চলমান' : '🟠 বাকি সমস্যা'));

    card.className = `house-item-card ${statusCls}`;

    let tagsHtml = '';
    if (Array.isArray(h.issues) && h.issues.length > 0) {
      tagsHtml = h.issues.map(tKey => {
        const cfg = TAG_CONFIG[tKey] || { label: tKey, cls: 'tag-warn' };
        return `<span class="tag-badge ${cfg.cls}">${escapeHtml(cfg.label)}</span>`;
      }).join(' ');
    }

    const hasCoords = Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng)) && !(Number(h.lat) === 0 && Number(h.lng) === 0);
    const latNum = hasCoords ? Number(h.lat) : '';
    const lngNum = hasCoords ? Number(h.lng) : '';
    const navUrl = hasCoords ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(latNum)},${encodeURIComponent(lngNum)}` : '';
    const hasDuration = Number(h.survey_duration_sec) > 0;
    const durationLabel = h.survey_duration_label || (hasDuration ? `${toBnDigits(h.survey_duration_sec)} সেঃ` : '');
    const plusCodeVal = h.plusCode || h.plus_code || '';
    let distText = '';
    if (hasCoords && refGps && typeof calculateDistanceMeters === 'function' && typeof formatDistanceBn === 'function') {
      const dm = calculateDistanceMeters(refGps.lat, refGps.lng, latNum, lngNum);
      if (dm !== null) distText = formatDistanceBn(dm);
    }

    card.innerHTML = `
      <div class="house-item-top">
        <span class="house-lady-name">👩 ${escapeHtml(h.ladyName || 'নামবিহীন বাড়ি')}</span>
        <span class="status-badge ${badgeCls}">${badgeText}${h._pendingOffline ? ' ☁️⏳' : ''}</span>
      </div>
      <div class="house-meta-line">
        ${h.docId ? `<span>🆔 ${escapeHtml(h.docId)}</span>` : ''}
        ${h.contactPhone ? `<span>📱 ${escapeHtml(h.contactPhone)}</span>` : ''}
        ${h.village ? `<span>🏠 ${escapeHtml(h.village)}</span>` : ''}
        ${plusCodeVal ? `<span>📍 Plus Code: <code>${escapeHtml(plusCodeVal)}</code></span>` : ''}
        ${distText ? `<span>📏 দূরত্ব: <b>${escapeHtml(distText)}</b></span>` : ''}
        ${!hasCoords ? `<span style="color:#b45309;">⚠️ GPS পিন নেই</span>` : ''}
        ${hasDuration ? `<span>⏱️ সময়: <b>${escapeHtml(durationLabel)}</b></span>` : ''}
      </div>
      ${tagsHtml ? `<div class="house-tags-line">${tagsHtml}</div>` : ''}
      ${h.notes ? `<div class="house-notes-text">📝 ${escapeHtml(h.notes)}</div>` : ''}
      <div class="house-actions-row">
        ${navUrl ? `<a href="${navUrl}" target="_blank" rel="noopener" class="btn-gnav">🧭 গুগল ম্যাপ দিকনির্দেশনা</a>` : ''}
        ${hasCoords ? `<button type="button" class="btn btn-outline btn-sm fc-house-center-btn" data-lat="${latNum}" data-lng="${lngNum}" data-doc-id="${escapeHtml(h.docId)}">🗺️ ম্যাপে দেখুন</button>` : ''}
        <button type="button" class="btn btn-secondary btn-sm fc-house-edit-btn" data-doc-id="${escapeHtml(h.docId)}">✏️ এডিট</button>
      </div>
    `;

    houseListFeed.appendChild(card);
  });
}

if (typeof houseListFeed !== 'undefined' && houseListFeed) {
  houseListFeed.addEventListener('click', (e) => {
    const centerBtn = e.target.closest('.fc-house-center-btn');
    if (centerBtn) {
      const lat = Number(centerBtn.getAttribute('data-lat'));
      const lng = Number(centerBtn.getAttribute('data-lng'));
      const docId = centerBtn.getAttribute('data-doc-id') || '';
      window.__centerMapOnHouse(lat, lng, docId);
      return;
    }
    const editBtn = e.target.closest('.fc-house-edit-btn');
    if (editBtn) {
      const docId = editBtn.getAttribute('data-doc-id');
      if (docId) window.__editHouseRecord(docId);
      return;
    }
    const treeLeaf = e.target.closest('.house-tree-leaf');
    if (treeLeaf) {
      const lat = Number(treeLeaf.getAttribute('data-lat'));
      const lng = Number(treeLeaf.getAttribute('data-lng'));
      const docId = treeLeaf.getAttribute('data-doc-id') || '';
      if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) {
        window.__centerMapOnHouse(lat, lng, docId);
      } else if (docId) {
        window.__editHouseRecord(docId);
      }
    }
  });
}

// Global functions for inline HTML buttons
window.__centerMapOnHouse = function(lat, lng, docId = '') {
  if (!isValidLatLng(lat, lng)) return;
  if (viewMap && viewMap.style.display === 'none') {
    switchView('map', { skipAutoCenterGps: true });
  } else {
    initLeafletMap();
  }
  const focusMarker = () => {
    if (!leafletMap) return;
    leafletMap.invalidateSize();
    leafletMap.setView([Number(lat), Number(lng)], 18);
    const mapEl = document.getElementById('surveyMap');
    if (mapEl && typeof mapEl.scrollIntoView === 'function') {
      mapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (docId && houseMarkersById && houseMarkersById.has(docId)) {
      try { houseMarkersById.get(docId).openPopup(); } catch (_) {}
    }
  };
  setTimeout(focusMarker, 180);
};

window.__editHouseRecord = function(docId) {
  const h = surveyHousesMap.get(docId);
  if (h) openQuickHouseModal(h);
};

function loadPendingOfflineHouses() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_HOUSES_STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch (_) {
    return [];
  }
}

function savePendingOfflineHouses(list) {
  try {
    localStorage.setItem(PENDING_HOUSES_STORAGE_KEY, JSON.stringify((list || []).slice(-50)));
  } catch (_) {}
}

async function syncHouseRecordToCloud(houseObj) {
  if (!houseObj || !houseObj.docId) return false;
  const endpoints = [];
  if (!isStaticHost && typeof window !== 'undefined' && window.location?.origin) {
    endpoints.push(`${window.location.origin}/api/v2/houses`);
  }
  endpoints.push(EDGE_HOUSES_API);
  const room = normalizeRoomCode(elRoomCode?.value || houseObj.room_code || 'FC-101');
  const bodyStr = JSON.stringify({
    docId: houseObj.docId,
    room,
    emitRoom: false,
    house: {
      ...houseObj,
      room_code: houseObj.room_code || room,
      updated_at: houseObj.updated_at || new Date().toISOString()
    }
  });
  for (const ep of endpoints) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: getRoomApiHeaders(room, { 'Content-Type': 'application/json' }),
        body: bodyStr
      });
      if (res && res.ok) return true;
      console.warn('[Cloudflare] House sync HTTP notice:', ep, res?.status);
    } catch (err) {
      console.warn('[Cloudflare] House sync endpoint error:', ep, err?.message || err);
    }
  }
  return false;
}

let isFlushingSurveyHouses = false;
let lastMapFetchAtMs = 0;

async function flushPendingSurveyHouses() {
  if (isFlushingSurveyHouses || navigator.onLine === false) return 0;
  isFlushingSurveyHouses = true;
  try {
    const flushStartedAt = Date.now();
    const pending = loadPendingOfflineHouses();
    if (pending.length === 0) return 0;
    const syncedDocIds = new Set();
    const failedItems = [];
    let syncedCount = 0;
    for (const item of pending) {
      const ok = await syncHouseRecordToCloud(item);
      if (ok) {
        syncedCount++;
        if (item.docId) syncedDocIds.add(item.docId);
        const clean = { ...item };
        delete clean._pendingOffline;
        mergeHouseIntoMap(clean, { preferIncoming: true, explicitEdit: true });
        try {
          sendRoomMessage({
            type: 'survey_house_saved',
            text: `📍 অফলাইন বাড়ি সিঙ্ক: ${clean.ladyName || clean.docId}`,
            payload: clean,
            silent: true
          });
        } catch (_) {}
      } else {
        failedItems.push(item);
      }
    }
    // Re-read localStorage so houses queued mid-flush are NEVER deleted!
    const latestPending = loadPendingOfflineHouses();
    const midFlushNew = latestPending.filter((x) => x && !syncedDocIds.has(x.docId) && !failedItems.some((f) => f.docId === x.docId));
    savePendingOfflineHouses([...failedItems, ...midFlushNew]);
    if (syncedCount > 0) {
      renderMapHouses();
      showMapToast(`☁️ অফলাইনে থাকা ${toBnDigits(syncedCount)}টি বাড়ি ক্লাউডে সিঙ্ক হয়েছে!`);
    }
    return syncedCount;
  } finally {
    isFlushingSurveyHouses = false;
  }
}

function mergeCloneApplicationsIntoMap(apps = []) {
  let mergedAny = false;
  for (const a of (Array.isArray(apps) ? apps : [])) {
    if (!a || !isValidLatLng(a.lat, a.lng)) continue;
    const docId = a.govFamilyId || (a.canonicalDocNumber ? `nid_${a.canonicalDocNumber}` : a.appId);
    if (!docId) continue;
    const status = a.queueStatus === 'submitted'
      ? 'COMPLETED'
      : (a.queueStatus === 'needs_fix' ? 'INCOMPLETE_ACTIONABLE' : 'IN_PROGRESS');
    const existing = surveyHousesMap.get(docId)
      || (a.canonicalDocNumber ? surveyHousesMap.get(`nid_${a.canonicalDocNumber}`) : null);
    const existingMs = Date.parse(existing?.updated_at || '') || 0;
    const incomingMs = Number(a.updatedAtMs || 0);
    // Prefer incoming application state whenever it is newer, upgrades to COMPLETED, links govFamilyId, or updates an earlier clone_app entry
    const shouldPreferIncoming = !existing
      || existing.source === 'clone_app'
      || (incomingMs > 0 && (!existingMs || incomingMs >= existingMs))
      || (status === 'COMPLETED' && existing.survey_status !== 'COMPLETED')
      || Boolean(a.govFamilyId && !existing.family_id);
    mergeHouseIntoMap({
      docId,
      family_id: a.govFamilyId || '',
      nid_number: a.canonicalDocNumber || '',
      ladyName: a.applicantNameBn || a.applicantNameEn || a.canonicalDocNumber || docId,
      primary_lady_name_bn: a.applicantNameBn || a.applicantNameEn || '',
      contactPhone: a.mobileNumber || '',
      mobile_number: a.mobileNumber || '',
      village: a.village || '',
      lat: Number(a.lat),
      lng: Number(a.lng),
      plusCode: a.plusCode || encodePlusCode(a.lat, a.lng),
      survey_status: status,
      notes: a.fixNote || (a.collectorName ? `ক্লোন আবেদন (${a.collectorName})` : ''),
      updated_at: a.updatedAtMs ? new Date(Number(a.updatedAtMs)).toISOString() : '',
      source: 'clone_app'
    }, { preferIncoming: shouldPreferIncoming });
    mergedAny = true;
  }
  return mergedAny;
}

let lastHousesServerSyncMs = 0;

// Fetch all surveyed houses, family cards & Clone App GPS applications via authenticated /api/houses
async function fetchAllSurveyHouses(opts = {}) {
  const deltaOnly = Boolean(opts && opts.deltaOnly && lastHousesServerSyncMs > 0 && surveyHousesMap.size > 0);
  const reqRoom = normalizeRoomCode(elRoomCode?.value || 'FC-101');
  if (!opts.force && typeof isMainApiPausedForRoom === 'function' && isMainApiPausedForRoom(reqRoom, false)) {
    return;
  }
  lastMapFetchAtMs = Date.now();
  try {
    const pendingOffline = loadPendingOfflineHouses();
    const endpoints = [];
    if (!isStaticHost && typeof window !== 'undefined' && window.location?.origin) {
      endpoints.push(`${window.location.origin}/api/v2/houses`);
    }
    endpoints.push(EDGE_HOUSES_API);

    let housesList = [];
    let cardsList = [];
    const sinceQuery = deltaOnly ? `?since=${encodeURIComponent(Math.max(0, lastHousesServerSyncMs - 5000))}` : '';
    for (const ep of endpoints) {
      try {
        const room = normalizeRoomCode(elRoomCode?.value || 'FC-101');
        const res = await fetch(`${ep}${sinceQuery}`, {
          cache: 'no-store',
          headers: getRoomApiHeaders(room)
        }).catch(() => null);
        if (!res) continue;
        if (res.status === 401 || res.status === 403) {
          if (typeof mainApiAuthBlockedRoom !== 'undefined') mainApiAuthBlockedRoom = room;
          break;
        }
        if (res.status === 405 || res.status === 429) {
          if (typeof mainApiQuotaBackoffUntilMs !== 'undefined') mainApiQuotaBackoffUntilMs = Date.now() + 90000;
          break;
        }
        if (!res.ok) continue;
        const j = await res.json().catch(() => null);
        if (!j) {
          if (typeof mainApiQuotaBackoffUntilMs !== 'undefined') mainApiQuotaBackoffUntilMs = Date.now() + 90000;
          continue;
        }
        if (j && j.success && (Array.isArray(j.houses) || Array.isArray(j.cards))) {
          if (typeof mainApiAuthBlockedRoom !== 'undefined') mainApiAuthBlockedRoom = '';
          housesList = Array.isArray(j.houses) ? j.houses : [];
          cardsList = Array.isArray(j.cards) ? j.cards : [];
          lastHousesServerSyncMs = Number(j.serverTime) || Date.now();
          break;
        }
      } catch (_) {}
    }

    // 1. Load surveyed_houses first
    housesList.forEach(parsed => {
      if (parsed && parsed.docId) mergeHouseIntoMap(parsed, { preferIncoming: true });
    });

    // 2. Merge family_cards WITHOUT clobbering newer surveyed_houses edits
    cardsList.forEach(parsed => {
      if (parsed && parsed.docId) mergeHouseIntoMap(parsed, { preferIncoming: false });
    });

    // 3. Merge Clone App GPS applications so Clone App houses are visible on the Survey Map
    if (typeof observerAppsList !== 'undefined' && Array.isArray(observerAppsList) && observerAppsList.length > 0 && typeof mergeCloneApplicationsIntoMap === 'function') {
      mergeCloneApplicationsIntoMap(observerAppsList);
    }

    // 4. Apply unsynced local offline houses LAST so stale remote docs never clobber local edits
    pendingOffline.forEach(item => {
      if (item && item.docId) mergeHouseIntoMap({ ...item, _pendingOffline: true }, { preferIncoming: true, explicitEdit: true });
    });

    renderMapHouses();
    if (pendingOffline.length > 0 && navigator.onLine !== false) {
      flushPendingSurveyHouses();
    }
  } catch (err) {
    console.warn('[SurveyMap] Fetch notice:', err.message);
    if (houseListFeed && surveyHousesMap.size === 0) {
      houseListFeed.innerHTML = `<div class="fc-error-state"><div>⚠️ ম্যাপের ডাটা লোড করা যায়নি। ইন্টারনেট সংযোগ পরীক্ষা করুন।</div><button type="button" class="btn btn-outline btn-sm" onclick="fetchAllSurveyHouses()">🔄 আবার চেষ্টা করুন</button></div>`;
    }
  }
}

// Modal Checklist & Tag Update
function buildSmartDashboardHouseNote(issues = []) {
  const mapText = {
    no_female_nid: 'প্রধান নারীর NID কার্ড অনুপস্থিত',
    female_under_18: 'প্রধান নারীর বয়স ১৮ বছরের কম',
    sim_not_own_nid: 'সিম নিজ NID-তে বায়োমেট্রিক ট্রান্সফার বাকি',
    child_brc_missing: 'শিশুদের ১৭ ডিজিট BRC সংগ্রহ বাকি',
    member_doc_missing: 'সদস্যদের NID/জন্ম সনদ অপূর্ণ'
  };
  const parts = issues.map(k => mapText[k]).filter(Boolean);
  if (parts.length === 0) parts.push('সকল প্রাথমিক শর্ত যাচাই সম্পন্ন');
  const vill = (modalVillage?.value || '').trim();
  if (vill) parts.push(`গ্রাম: ${vill}`);
  if (selectedPinGps && !selectedPinGps.isFallback && selectedPinGps.plusCode) {
    parts.push(`পিন: ${selectedPinGps.plusCode}`);
  }
  return parts.join(' • ');
}

function updateModalChecklistPreview() {
  const issues = [];
  if (!chkLadyNid.checked) issues.push('no_female_nid');
  if (!chkLadyAge.checked) issues.push('female_under_18');
  if (!chkLadySim.checked) issues.push('sim_not_own_nid');
  if (!chkChildBrc.checked) issues.push('child_brc_missing');
  if (!chkMembersDoc.checked) issues.push('member_doc_missing');

  if (modalHouseNotes && !modalHouseNotes.dataset.userEdited && (!modalHouseNotes.value.trim() || modalHouseNotes.dataset.autoNote === 'true')) {
    modalHouseNotes.value = buildSmartDashboardHouseNote(issues);
    modalHouseNotes.dataset.autoNote = 'true';
  }

  if (issues.length > 0) {
    modalMissingTagsPreview.style.display = 'block';
    modalMissingTagsList.innerHTML = issues.map(k => {
      const cfg = TAG_CONFIG[k] || { label: k, cls: 'tag-warn' };
      return `<span class="tag-badge ${cfg.cls}">${escapeHtml(cfg.label)}</span>`;
    }).join(' ');

    const hasBlocked = issues.includes('no_female_nid') || issues.includes('female_under_18');
    btnSaveHouseRecord.textContent = hasBlocked
      ? '🔴 ব্লকড বাড়ি হিসেবে সেভ করুন'
      : '🟠 সমাধানযোগ্য সমস্যা হিসেবে সেভ করুন';
    btnSaveHouseRecord.className = hasBlocked ? 'btn btn-danger flex-1' : 'btn btn-warning flex-1';
  } else {
    modalMissingTagsPreview.style.display = 'none';
    modalMissingTagsList.innerHTML = '';
    btnSaveHouseRecord.textContent = '💾 বাড়িটি সেভ করুন';
    btnSaveHouseRecord.className = 'btn btn-secondary flex-1';
  }
}

// Open Pre-Survey Quick Check Modal
async function openQuickHouseModal(existingHouse = null) {
  if (!quickHouseModal) return;

  if (!existingHouse) {
    ensureWebSurveyTimerStarted({ startReason: 'quick_house_new' });
  }
  renderWebSurveyTimerUI();

  // Reset fields (NEVER copy house_<timestamp> docId into the NID input!)
  const existingNid = existingHouse?.nid_number
    || (/^\d{10,17}$/.test(String(existingHouse?.docId || '')) ? String(existingHouse.docId) : '');
  modalHouseDocId.value = existingHouse?.docId || '';
  modalLadyName.value = existingHouse?.ladyName || existingHouse?.name_bn || '';
  modalLadyNid.value = existingNid;
  modalContactPhone.value = existingHouse?.contactPhone || existingHouse?.mobile_number || '';
  modalVillage.value = existingHouse?.village || '';
  modalHouseNotes.value = existingHouse?.notes || '';
  if (existingHouse?.notes) {
    modalHouseNotes.dataset.userEdited = 'true';
    delete modalHouseNotes.dataset.autoNote;
  } else {
    delete modalHouseNotes.dataset.userEdited;
    modalHouseNotes.dataset.autoNote = 'true';
  }
  if (!modalHouseNotes.__fcNoteListener) {
    modalHouseNotes.__fcNoteListener = true;
    modalHouseNotes.addEventListener('input', () => {
      modalHouseNotes.dataset.userEdited = modalHouseNotes.value.trim() ? 'true' : '';
      delete modalHouseNotes.dataset.autoNote;
    });
  }

  // Set Checkboxes
  if (existingHouse) {
    chkLadyNid.checked = !existingHouse.issues?.includes('no_female_nid');
    chkLadyAge.checked = !existingHouse.issues?.includes('female_under_18');
    chkLadySim.checked = !existingHouse.issues?.includes('sim_not_own_nid');
    chkChildBrc.checked = !existingHouse.issues?.includes('child_brc_missing');
    chkMembersDoc.checked = !existingHouse.issues?.includes('member_doc_missing');
  } else {
    // Defaults: assuming lady has NID & 18+, but SIM or BRC might be unchecked
    chkLadyNid.checked = true;
    chkLadyAge.checked = true;
    chkLadySim.checked = false;
    chkChildBrc.checked = false;
    chkMembersDoc.checked = true;
  }

  updateModalChecklistPreview();
  quickHouseModal.style.display = 'flex';
  document.body.classList.add('fc-modal-open');

  // Acquire or display pin GPS WITHOUT overwriting real currentLiveGps
  const reqSeq = ++modalGpsReqSeq;
  modalGpsStatusText.textContent = 'জিপিএস অবস্থান যাচাই হচ্ছে...';
  if (existingHouse && isValidLatLng(existingHouse.lat, existingHouse.lng)) {
    selectedPinGps = {
      lat: Number(existingHouse.lat),
      lng: Number(existingHouse.lng),
      accuracy: Number(existingHouse.accuracy) || 8,
      plusCode: existingHouse.plusCode || existingHouse.plus_code || encodePlusCode(existingHouse.lat, existingHouse.lng),
      timestamp: Date.now(),
      isExistingHousePin: true,
      isFallback: false
    };
    renderGpsInModal(selectedPinGps);
  } else if (!existingHouse && selectedPinGps && selectedPinGps.isManualPin && (Date.now() - (selectedPinGps.timestamp || 0)) < 180000) {
    renderGpsInModal(selectedPinGps);
  } else {
    selectedPinGps = null;
    const loc = await acquireHighAccuracyLocation(5500, { forceFresh: !existingHouse });
    if (reqSeq !== modalGpsReqSeq || quickHouseModal.style.display === 'none') return;
    selectedPinGps = loc;
    renderGpsInModal(loc);
  }
}

function closeQuickHouseModal() {
  modalGpsReqSeq++;
  if (quickHouseModal) quickHouseModal.style.display = 'none';
  document.body.classList.remove('fc-modal-open');
  if (selectedPinGps && selectedPinGps.isExistingHousePin) selectedPinGps = null;
}

function renderGpsInModal(loc) {
  if (!loc) return;
  const geoBox = modalGpsStatusText ? modalGpsStatusText.closest('.geo-status-box') : null;
  if (geoBox) {
    geoBox.classList.toggle('is-warning', Boolean(loc.isFallback));
    geoBox.classList.toggle('is-manual', Boolean(!loc.isFallback && loc.isManualPin));
  }
  if (loc.isFallback) {
    modalGpsStatusText.textContent = loc.reason === 'denied'
      ? '⚠️ জিপিএস পারমিশন বন্ধ (ম্যাপে পিন মোড চালু করে ট্যাপ করুন)'
      : '⚠️ জিপিএস আনলকড (ম্যাপে পিন মোড দিয়ে চিহ্নিত করুন)';
    modalGpsStatusText.style.color = '#92400e';
  } else if (loc.isManualPin) {
    modalGpsStatusText.textContent = '📌 ম্যাপে নির্বাচিত পিন সক্রিয়';
    modalGpsStatusText.style.color = '#5b21b6';
  } else {
    modalGpsStatusText.textContent = '✅ জিপিএস অবস্থান সফলভাবে লকড';
    modalGpsStatusText.style.color = '#15803d';
  }
  modalGpsCoords.textContent = `অক্ষাংশ: ${loc.lat}, দ্রাঘিমাংশ: ${loc.lng}`;
  modalGpsAccuracyBadge.textContent = `নির্ভুলতা: ±${loc.accuracy}m`;
  modalPlusCodeBadge.textContent = `প্লাস কোড: ${loc.plusCode || encodePlusCode(loc.lat, loc.lng)}`;
  if (!loc.isFallback && modalHouseNotes && !modalHouseNotes.dataset.userEdited && modalHouseNotes.dataset.autoNote === 'true') {
    updateModalChecklistPreview();
  }
}

// Save House Record to Cloudflare R2 & Sync with Tablet (returns true if saved, false if cancelled/invalid)
async function saveHouseSurveyRecord(forceEligible = false) {
  if (isSavingHouse) return false;
  isSavingHouse = true;
  if (btnSaveHouseRecord) btnSaveHouseRecord.disabled = true;
  if (btnLaunchPortalEligible) btnLaunchPortalEligible.disabled = true;

  try {
    const ladyName = (modalLadyName.value || '').trim();
    if (!ladyName) {
      alert('দয়া করে প্রধান নারীর নাম অথবা পরিবারের নাম লিখুন!');
      modalLadyName.focus();
      return false;
    }

    const activePin = selectedPinGps || currentLiveGps;
    if (!activePin || activePin.isFallback || !isValidLatLng(activePin.lat, activePin.lng)) {
      const okFallback = confirm(
        '⚠️ লাইভ জিপিএস সিগন্যাল পাওয়া যায়নি (ডিফল্ট কোঅর্ডিনেট সক্রিয়)!\n\nআপনি কি নিশ্চিত যে এই অবস্থানে বাড়িটি সেভ করবেন?\n\nটিপ: বাতিল করে ম্যাপে আপনার কাঙ্ক্ষিত বাড়ির ছাদে/উঠানে ট্যাপ করে সঠিক অবস্থান চিহ্নিত করতে পারেন।'
      );
      if (!okFallback) return false;
    }

    const rawNid = normalizeDigits(modalLadyNid.value || '').replace(/[^0-9]/g, '');
    const rawPhone = normalizeDigits(modalContactPhone.value || '').replace(/[^0-9]/g, '');
    const village = (modalVillage.value || '').trim();
    const notes = (modalHouseNotes.value || '').trim();

    const issues = [];
    if (!chkLadyNid.checked) issues.push('no_female_nid');
    if (!chkLadyAge.checked) issues.push('female_under_18');
    if (!chkLadySim.checked) issues.push('sim_not_own_nid');
    if (!chkChildBrc.checked) issues.push('child_brc_missing');
    if (!chkMembersDoc.checked) issues.push('member_doc_missing');

    const existingId = modalHouseDocId.value;
    const existingRecord = existingId ? surveyHousesMap.get(existingId) : null;
    let surveyStatus = 'COMPLETED';
    if (forceEligible) {
      // Keep IN_PROGRESS until portal submission completes (don't prematurely mark COMPLETED)
      surveyStatus = existingRecord?.survey_status === 'COMPLETED' ? 'COMPLETED' : 'IN_PROGRESS';
    } else if (issues.length === 0) {
      surveyStatus = 'COMPLETED';
    } else if (issues.includes('no_female_nid') || issues.includes('female_under_18')) {
      surveyStatus = 'INCOMPLETE_BLOCKED';
    } else {
      surveyStatus = 'INCOMPLETE_ACTIONABLE';
    }

    const docId = existingId || rawNid || `house_${Date.now()}`;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const timerSnapshot = ensureWebSurveyTimerStarted({
      startReason: 'house_save',
      docId,
      applicantName: ladyName
    });
    const timerStartMs = timerSnapshot?.startedAtMs || nowMs;
    const timerDurationSec = Math.max(0, Math.round((nowMs - timerStartMs) / 1000));
    const timerDurationLabel = formatWebSurveyDurationLabel(timerDurationSec);
    const timerStatusValue = forceEligible ? (timerSnapshot?.status || 'running') : 'ended';

    const useFallbackCoords = !activePin || activePin.isFallback || !isValidLatLng(activePin.lat, activePin.lng);
    const lat = useFallbackCoords ? null : Number(activePin.lat);
    const lng = useFallbackCoords ? null : Number(activePin.lng);
    const accuracy = useFallbackCoords ? 0 : (Number(activePin.accuracy) || 15);
    const plusCode = (!useFallbackCoords && activePin.plusCode) ? activePin.plusCode : (useFallbackCoords ? '' : encodePlusCode(lat, lng));

    const houseObj = {
      docId,
      ladyName,
      primary_lady_name_bn: ladyName,
      nid_number: rawNid,
      mobile_number: rawPhone,
      contactPhone: rawPhone,
      village,
      notes,
      issues,
      survey_status: surveyStatus,
      survey_session_id: timerSnapshot?.sessionId || '',
      survey_started_at: new Date(timerStartMs).toISOString(),
      survey_ended_at: forceEligible ? '' : nowIso,
      survey_duration_sec: timerDurationSec,
      survey_duration_label: timerDurationLabel,
      survey_timer_status: timerStatusValue,
      lat,
      lng,
      accuracy,
      plusCode,
      surveyor_id: MY_CLIENT_ID,
      surveyor_name: elDeviceName?.value || 'সার্ভেয়ার',
      updated_at: nowIso
    };

    // 1. Optimistic local update
    mergeHouseIntoMap(houseObj, { preferIncoming: true, explicitEdit: true });
    renderMapHouses();
    closeQuickHouseModal();
    if (manualPinMarker && leafletMap) {
      try { leafletMap.removeLayer(manualPinMarker); } catch (_) {}
      manualPinMarker = null;
    }
    selectedPinGps = null;

    // 2. Await Cloudflare R2 persistence; queue offline in localStorage if network/server fails
    let synced = false;
    try {
      synced = await syncHouseRecordToCloud(houseObj);
    } catch (err) {
      console.warn('[Cloudflare] House save error:', err.message);
    }

    if (!synced) {
      const pending = loadPendingOfflineHouses().filter(x => x && x.docId !== docId);
      pending.push({ ...houseObj, _pendingOffline: true });
      savePendingOfflineHouses(pending);
      mergeHouseIntoMap({ ...houseObj, _pendingOffline: true }, { preferIncoming: true, explicitEdit: true });
      renderMapHouses();
    } else {
      const pending = loadPendingOfflineHouses().filter(x => x && x.docId !== docId);
      savePendingOfflineHouses(pending);
    }

    // 3. Broadcast to room channel for tablets
    try {
      sendRoomMessage({
        type: 'survey_house_saved',
        text: `📍 বাড়ি সংরক্ষিত: ${ladyName} (${surveyStatus === 'COMPLETED' ? '🟢 সম্পন্ন' : (surveyStatus === 'IN_PROGRESS' ? '🔵 পোর্টালে চলমান' : '⚠️ সমস্যাযুক্ত')}) • ⏱️ ${timerDurationLabel}`,
        payload: houseObj,
        silent: true
      });
    } catch (_) {}

    if (!forceEligible) {
      await endWebSurveyTimer('house_saved', {
        endedAtMs: nowMs,
        docId,
        applicantName: ladyName,
        surveyStatus,
        skipDocPatch: true
      });
    }

    if (synced) {
      emitLocalBroadcast('houses_changed', { docId });
      showMapToast(`✅ ${ladyName}-এর বাড়ি ম্যাপে সংরক্ষিত হয়েছে! (⏱️ ${timerDurationLabel})`);
    } else {
      showMapToast(`⚠️ অফলাইনে সংরক্ষিত (${ladyName}) — ইন্টারনেট এলেই অটো-সিঙ্ক হবে`);
    }
    return true;
  } finally {
    isSavingHouse = false;
    if (btnSaveHouseRecord) btnSaveHouseRecord.disabled = false;
    if (btnLaunchPortalEligible) btnLaunchPortalEligible.disabled = false;
  }
}

// View Switching Logic
function switchView(target, opts = {}) {
  if (navTabScanner) {
    navTabScanner.classList.toggle('active', target === 'scanner');
    navTabScanner.setAttribute('aria-selected', target === 'scanner' ? 'true' : 'false');
  }
  if (navTabMap) {
    navTabMap.classList.toggle('active', target === 'map');
    navTabMap.setAttribute('aria-selected', target === 'map' ? 'true' : 'false');
  }
  if (navTabObserver) {
    navTabObserver.classList.toggle('active', target === 'observer');
    navTabObserver.setAttribute('aria-selected', target === 'observer' ? 'true' : 'false');
  }
  if (viewScanner) viewScanner.style.display = target === 'scanner' ? 'flex' : 'none';
  if (viewMap) viewMap.style.display = target === 'map' ? 'flex' : 'none';
  if (viewObserver) viewObserver.style.display = target === 'observer' ? 'flex' : 'none';

  if (target !== 'scanner') {
    stopCamera();
  } else if (currentMode === 'camera' && !currentStream) {
    startCamera();
  }

  if (target !== 'map' && isLiveGpsTracking && typeof stopLiveGpsTracking === 'function') {
    stopLiveGpsTracking();
  }

  if (target === 'map') {
    initLeafletMap();
    const curRoomForMap = normalizeRoomCode(elRoomCode?.value || 'FC-101');
    if (!isMainApiPausedForRoom(curRoomForMap, false)) {
      if (Date.now() - lastMapFetchAtMs > 8000) {
        fetchAllSurveyHouses();
      }
      if (observerAppsList.length === 0) {
        fetchTeamObserverApplications();
      }
    }
    setTimeout(() => {
      if (leafletMap) {
        leafletMap.invalidateSize();
      }
      renderMapHouses();
      if (!currentLiveGps || currentLiveGps.isFallback) {
        acquireHighAccuracyLocation(5000).then(pos => {
          if (!pos.isFallback) {
            renderMyLocationMarker(pos);
            renderLiveNearbyRadar({ force: true });
            if (!opts.skipAutoCenterGps && leafletMap) leafletMap.setView([pos.lat, pos.lng], 17);
          } else {
            renderLiveNearbyRadar({ silent: true });
          }
        });
      } else {
        renderMyLocationMarker(currentLiveGps);
        renderLiveNearbyRadar({ force: true });
      }
    }, 150);
  } else if (target === 'observer') {
    fetchTeamObserverApplications();
  }
}

// Live Team Observer Module (Survey Applications Queue & Collector Monitor)
const EDGE_APPLICATIONS_API = 'https://familycard-10n.pages.dev/api/v2/applications';
let observerAppsList = [];
let observerSummaryCache = null;
let observerFilterStatus = 'all';
let observerFilterLocation = 'all';
let observerViewMode = localStorage.getItem('fc_obs_view_mode') || 'table';
let observerFetchSeq = 0;

function resolveObserverAppLocation(a) {
  if (!a || typeof a !== 'object') return { hasCoords: false, lat: null, lng: null, plusCode: '', addressLine: '', village: '', ward: '', union: '', mapsUrl: '', houseNotes: '' };
  const s4 = a.payload?.step4 || {};
  const mapCandidates = [];
  if (typeof surveyHousesMap !== 'undefined' && surveyHousesMap instanceof Map) {
    if (a.govFamilyId && surveyHousesMap.has(a.govFamilyId)) mapCandidates.push(surveyHousesMap.get(a.govFamilyId));
    if (a.canonicalDocNumber && surveyHousesMap.has(`nid_${a.canonicalDocNumber}`)) mapCandidates.push(surveyHousesMap.get(`nid_${a.canonicalDocNumber}`));
    if (a.appId && surveyHousesMap.has(a.appId)) mapCandidates.push(surveyHousesMap.get(a.appId));
  }
  const h = mapCandidates.find(Boolean) || null;
  let lat = null, lng = null, plusCode = '', accuracy = null;
  for (const src of [a, h, a.payload?.step11_notes?.gps]) {
    if (src && isValidLatLng(src.lat, src.lng)) {
      lat = Number(src.lat);
      lng = Number(src.lng);
      accuracy = Number.isFinite(Number(src.accuracy)) && Number(src.accuracy) > 0 ? Math.round(Number(src.accuracy)) : null;
      plusCode = String(src.plusCode || src.plus_code || '').trim() || (typeof encodePlusCode === 'function' ? encodePlusCode(lat, lng) : '');
      break;
    }
  }
  const hasCoords = isValidLatLng(lat, lng);
  const village = String(a.village || s4.village || h?.village || '').trim();
  const ward = String(a.ward || s4.ward || h?.ward || '').trim();
  const union = String(a.union || s4.union || h?.union || '').trim();
  const upazila = String(a.upazila || s4.upazila || h?.upazila || '').trim();
  const district = String(a.district || s4.district || h?.district || '').trim();
  const postcode = String(a.postcode || s4.postcode || h?.postcode || '').trim();
  const addressLine = [village, ward, union].filter(Boolean).join(', ');
  return {
    hasCoords,
    lat,
    lng,
    accuracy,
    plusCode,
    village,
    ward,
    union,
    upazila,
    district,
    postcode,
    addressLine,
    mapsUrl: hasCoords ? `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}` : '',
    houseNotes: String(h?.notes || '').trim()
  };
}

const OBS_SERVER_STATUS_SPECS = [
  { key: 'submitted', fileKey: 'submitted', labelBn: '✅ সরকারি পোর্টালে সম্পন্ন (Submitted)', badgeBg: '#dcfce7', badgeFg: '#15803d' },
  { key: 'submitted_no_gid', fileKey: 'submitted_no_gid', labelBn: '🔗 সম্পন্ন (Gov ID লিংক বাকি)', badgeBg: '#e0f2fe', badgeFg: '#0369a1' },
  { key: 'queued', fileKey: 'queued', labelBn: '⏳ কিউতে অপেক্ষমাণ (Queued)', badgeBg: '#dbeafe', badgeFg: '#1d4ed8' },
  { key: 'in_progress', fileKey: 'in_progress', labelBn: '✍️ এন্ট্রি চলছে (In Progress)', badgeBg: '#fef3c7', badgeFg: '#b45309' },
  { key: 'needs_fix', fileKey: 'needs_fix', labelBn: '⚠️ সংশোধন বাকি (Needs Fix)', badgeBg: '#fee2e2', badgeFg: '#b91c1c' },
  { key: 'draft', fileKey: 'draft', labelBn: '📝 ড্রাফট (Draft)', badgeBg: '#f1f5f9', badgeFg: '#475569' }
];

function obsCsvSafeCell(v) {
  let s = String(v ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function filterObserverAppsByStatusKey(appsList, statusKey = 'all') {
  const list = Array.isArray(appsList) ? appsList : [];
  if (!statusKey || statusKey === 'all') return list;
  if (statusKey === 'submitted_no_gid') {
    return list.filter((a) => a && a.queueStatus === 'submitted' && !String(a.govFamilyId || '').trim());
  }
  return list.filter((a) => a && String(a.queueStatus || 'queued') === statusKey);
}

function getFilteredObserverEntries() {
  const qEl = document.getElementById('obsSearchInput');
  const query = normalizeDigits((qEl?.value || '').trim().toLowerCase());
  const enrichedAll = observerAppsList.map((a) => ({ app: a, loc: resolveObserverAppLocation(a) }));
  return enrichedAll.filter(({ app: a, loc }) => {
    if (observerFilterStatus !== 'all' && a.queueStatus !== observerFilterStatus) return false;
    if (observerFilterLocation === 'has_loc' && !loc.hasCoords) return false;
    if (observerFilterLocation === 'no_loc' && loc.hasCoords) return false;
    if (!query) return true;
    const hay = normalizeDigits(`${a.applicantNameBn} ${a.applicantNameEn} ${a.canonicalDocNumber} ${a.mobileNumber} ${a.collectorName} ${a.govFamilyId} ${loc.village} ${loc.ward} ${loc.union} ${loc.plusCode}`).toLowerCase();
    return hay.includes(query);
  });
}

function buildObserverAppsCsv(appsList, statusKey = 'all') {
  const stBnMap = {
    submitted: 'সরকারি পোর্টালে সম্পন্ন',
    queued: 'কিউতে অপেক্ষমাণ',
    in_progress: 'এন্ট্রি চলছে',
    needs_fix: 'সংশোধন বাকি',
    draft: 'ড্রাফট'
  };
  const filtered = filterObserverAppsByStatusKey(appsList, statusKey);
  const hdr = [
    '#', 'App ID', 'স্ট্যাটাস কোড', 'স্ট্যাটাস (বাংলা)', 'Gov Family ID',
    'নাম (বাংলা)', 'নাম (ইংরেজি)', 'NID / জন্ম নম্বর', 'জন্ম তারিখ', 'মোবাইল',
    'সদস্য সংখ্যা', 'প্রস্তুতি (%)', 'ছবি ফ্ল্যাগ', 'সংগ্রহকারী', 'অপারেটর (Claimed By)',
    'গ্রাম', 'ওয়ার্ড', 'ইউনিয়ন', 'উপজেলা', 'জেলা', 'পোস্টকোড',
    'Latitude', 'Longitude', 'GPS নির্ভুলতা (m)', 'Plus Code', 'Google Maps',
    'সর্বশেষ আপডেট', 'সংশোধন/বাড়ির নোট'
  ];
  const lines = [hdr.map(obsCsvSafeCell).join(',')];
  filtered.forEach((a, idx) => {
    const loc = resolveObserverAppLocation(a);
    const st = String(a.queueStatus || 'queued');
    const updIso = a.updatedAtMs ? new Date(a.updatedAtMs).toISOString() : '';
    const note = [a.fixNote, loc.houseNotes && loc.houseNotes !== a.fixNote ? loc.houseNotes : ''].filter(Boolean).join(' | ');
    lines.push([
      idx + 1,
      a.appId || '',
      st,
      stBnMap[st] || st,
      a.govFamilyId || '',
      a.applicantNameBn || '',
      a.applicantNameEn || '',
      a.canonicalDocNumber || '',
      a.dob || '',
      a.mobileNumber || '',
      Math.max(1, Number(a.memberCount || 0)),
      a.readinessPct || '',
      a.photoFlags || '',
      a.collectorName || '',
      a.claimedBy || '',
      loc.village || '',
      loc.ward || '',
      loc.union || '',
      loc.upazila || '',
      loc.district || '',
      loc.postcode || '',
      loc.hasCoords ? loc.lat.toFixed(6) : '',
      loc.hasCoords ? loc.lng.toFixed(6) : '',
      loc.hasCoords && loc.accuracy ? loc.accuracy : '',
      loc.plusCode || '',
      loc.mapsUrl || '',
      updIso,
      note
    ].map(obsCsvSafeCell).join(','));
  });
  return '\uFEFF' + lines.join('\r\n');
}

function triggerObsCsvDownload(csvText, filename) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const u = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = u;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(u), 1500);
}

function triggerObsStaggeredCsvDownloads(items) {
  const valid = (Array.isArray(items) ? items : []).filter((x) => x && x.csv && x.filename);
  valid.forEach((item, idx) => {
    setTimeout(() => triggerObsCsvDownload(item.csv, item.filename), idx * 380);
  });
  return valid.length;
}

function closeObserverCsvExportModal() {
  const modal = document.getElementById('obsCsvExportModal');
  if (modal) modal.style.display = 'none';
}

function openObserverCsvExportModal() {
  const modal = document.getElementById('obsCsvExportModal');
  const body = document.getElementById('obsCsvExportModalBody');
  if (!modal || !body) return;
  const dateStamp = new Date().toISOString().slice(0, 10);
  const roomTag = normalizeRoomCode(elRoomCode?.value || 'FC-101').replace(/[^A-Za-z0-9_-]/g, '');
  const filteredApps = getFilteredObserverEntries().map((x) => x.app);
  const withGpsApps = observerAppsList.filter((a) => resolveObserverAppLocation(a).hasCoords);
  const noGpsApps = observerAppsList.filter((a) => !resolveObserverAppLocation(a).hasCoords);

  const statusRowsHtml = OBS_SERVER_STATUS_SPECS.map((sp) => {
    const cnt = filterObserverAppsByStatusKey(observerAppsList, sp.key).length;
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:800;background:${sp.badgeBg};color:${sp.badgeFg};">${escapeHtml(sp.labelBn)}</span>
          <span style="font-size:0.78rem;font-weight:700;color:#334155;">${toBnDigits(cnt)}টি</span>
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-obs-csv-status="${escapeHtml(sp.key)}" ${cnt === 0 ? 'disabled' : ''}>📥 CSV</button>
      </div>
    `;
  }).join('');

  body.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:12px;">
      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:10px;">
        <div style="font-size:0.82rem;font-weight:800;color:#0f172a;margin-bottom:8px;">📋 মাস্টার ও ফিল্টার এক্সপোর্ট (মোট ${toBnDigits(observerAppsList.length)}টি আবেদন)</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button type="button" class="btn btn-primary btn-sm" id="btnObsCsvMasterAll" ${observerAppsList.length === 0 ? 'disabled' : ''}>📥 সব আবেদন একত্রে (${toBnDigits(observerAppsList.length)})</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnObsCsvFiltered" ${filteredApps.length === 0 ? 'disabled' : ''}>🔍 বর্তমান ফিল্টার (${toBnDigits(filteredApps.length)})</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnObsCsvWithGps" ${withGpsApps.length === 0 ? 'disabled' : ''}>📍 শুধু GPS আছে (${toBnDigits(withGpsApps.length)})</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnObsCsvNoGps" ${noGpsApps.length === 0 ? 'disabled' : ''}>⚠️ GPS নেই (${toBnDigits(noGpsApps.length)})</button>
        </div>
      </div>

      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div style="font-size:0.82rem;font-weight:800;color:#0f172a;">🗂️ প্রতিটি স্ট্যাটাস আলাদা CSV ফাইল</div>
          <button type="button" class="btn btn-secondary btn-sm" id="btnObsCsvBatchAllStatuses" ${observerAppsList.length === 0 ? 'disabled' : ''}>⚡ সব স্ট্যাটাস আলাদা CSV ডাউনলোড</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${statusRowsHtml}
        </div>
      </div>
    </div>
  `;

  const bindBtn = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
  bindBtn('btnObsCsvMasterAll', () => {
    const csv = buildObserverAppsCsv(observerAppsList, 'all');
    triggerObsCsvDownload(csv, `familycard_${roomTag}_all_statuses_${dateStamp}.csv`);
    showMapToast(`📥 মোট ${toBnDigits(observerAppsList.length)}টি আবেদনের মাস্টার CSV ডাউনলোড হয়েছে`);
  });
  bindBtn('btnObsCsvFiltered', () => {
    const csv = buildObserverAppsCsv(filteredApps, 'all');
    triggerObsCsvDownload(csv, `familycard_${roomTag}_filtered_${dateStamp}.csv`);
    showMapToast(`📥 ফিল্টারকৃত ${toBnDigits(filteredApps.length)}টি আবেদনের CSV ডাউনলোড হয়েছে`);
  });
  bindBtn('btnObsCsvWithGps', () => {
    const csv = buildObserverAppsCsv(withGpsApps, 'all');
    triggerObsCsvDownload(csv, `familycard_${roomTag}_with_gps_${dateStamp}.csv`);
    showMapToast(`📥 GPS-সহ ${toBnDigits(withGpsApps.length)}টি আবেদনের CSV ডাউনলোড হয়েছে`);
  });
  bindBtn('btnObsCsvNoGps', () => {
    const csv = buildObserverAppsCsv(noGpsApps, 'all');
    triggerObsCsvDownload(csv, `familycard_${roomTag}_no_gps_${dateStamp}.csv`);
    showMapToast(`📥 GPS-বিহীন ${toBnDigits(noGpsApps.length)}টি আবেদনের CSV ডাউনলোড হয়েছে`);
  });
  bindBtn('btnObsCsvBatchAllStatuses', () => {
    const batch = [];
    OBS_SERVER_STATUS_SPECS.forEach((sp) => {
      const sub = filterObserverAppsByStatusKey(observerAppsList, sp.key);
      if (sub.length > 0) {
        batch.push({
          filename: `familycard_${roomTag}_status_${sp.fileKey}_${dateStamp}.csv`,
          csv: buildObserverAppsCsv(sub, 'all')
        });
      }
    });
    if (batch.length === 0) {
      showMapToast('⚠️ এক্সপোর্ট করার মতো কোনো আবেদন নেই');
      return;
    }
    const count = triggerObsStaggeredCsvDownloads(batch);
    showMapToast(`⚡ ${toBnDigits(count)}টি স্ট্যাটাসের আলাদা CSV ডাউনলোড শুরু হয়েছে`);
  });

  body.querySelectorAll('[data-obs-csv-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-obs-csv-status') || 'all';
      const spec = OBS_SERVER_STATUS_SPECS.find((s) => s.key === key);
      const sub = filterObserverAppsByStatusKey(observerAppsList, key);
      if (sub.length === 0) return;
      const csv = buildObserverAppsCsv(sub, 'all');
      triggerObsCsvDownload(csv, `familycard_${roomTag}_status_${spec?.fileKey || key}_${dateStamp}.csv`);
      showMapToast(`📥 ${spec?.labelBn || key}: ${toBnDigits(sub.length)}টি আবেদনের CSV ডাউনলোড হয়েছে`);
    });
  });

  modal.style.display = 'flex';
}

function renderTeamObserverUI() {
  const feed = document.getElementById('obsApplicationsFeed');
  const breakdownEl = document.getElementById('obsCollectorBreakdown');
  const filtered = getFilteredObserverEntries();

  const btnTbl = document.getElementById('btnObsViewTable');
  const btnCrd = document.getElementById('btnObsViewCards');
  if (btnTbl && btnCrd) {
    btnTbl.classList.toggle('btn-primary', observerViewMode === 'table');
    btnTbl.classList.toggle('btn-outline', observerViewMode !== 'table');
    btnCrd.classList.toggle('btn-primary', observerViewMode === 'cards');
    btnCrd.classList.toggle('btn-outline', observerViewMode !== 'cards');
  }

  const stCounts = observerSummaryCache
    ? {
        total: Number(observerSummaryCache.total || observerAppsList.length),
        queued: Number(observerSummaryCache.queued || 0),
        in_progress: Number(observerSummaryCache.in_progress || 0),
        needs_fix: Number(observerSummaryCache.needs_fix || 0),
        submitted: Number(observerSummaryCache.submitted || 0)
      }
    : { total: observerAppsList.length, queued: 0, in_progress: 0, needs_fix: 0, submitted: 0 };
  const byCollector = {};
  if (observerSummaryCache && observerSummaryCache.byCollector && Object.keys(observerSummaryCache.byCollector).length > 0) {
    for (const [name, info] of Object.entries(observerSummaryCache.byCollector)) {
      byCollector[name] = { total: Number(info.total || 0), submitted: Number(info.submitted || 0) };
    }
  } else {
    for (const a of observerAppsList) {
      if (stCounts[a.queueStatus] !== undefined) stCounts[a.queueStatus] += 1;
      const c = a.collectorName || 'অজানা';
      if (!byCollector[c]) byCollector[c] = { total: 0, submitted: 0 };
      byCollector[c].total += 1;
      if (a.queueStatus === 'submitted') byCollector[c].submitted += 1;
    }
  }

  const setNum = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = toBnDigits(v); };
  setNum('obsStatTotal', stCounts.total);
  setNum('obsStatQueued', stCounts.queued);
  setNum('obsStatProgress', stCounts.in_progress);
  setNum('obsStatFix', stCounts.needs_fix);
  setNum('obsStatSubmitted', stCounts.submitted);
  if (observerQueueBadge) observerQueueBadge.textContent = toBnDigits(stCounts.queued + stCounts.in_progress + stCounts.needs_fix);

  if (breakdownEl) {
    const parts = Object.entries(byCollector).map(([name, info]) =>
      `👤 ${escapeHtml(name)}: ${toBnDigits(info.total)}টি (সাবমিট ${toBnDigits(info.submitted)})`
    );
    breakdownEl.innerHTML = parts.length ? parts.join(' • ') : 'এখনো কোনো আবেদন জমা হয়নি।';
  }

  if (!feed) return;
  if (filtered.length === 0) {
    feed.innerHTML = '<div class="empty-state">এই ফিল্টারে কোনো আবেদন পাওয়া যায়নি।</div>';
    return;
  }

  const stMap = {
    queued: { label: '⏳ কিউতে অপেক্ষমাণ', bg: '#e0f2fe', fg: '#0369a1' },
    in_progress: { label: '✍️ এন্ট্রি চলছে', bg: '#fef3c7', fg: '#b45309' },
    needs_fix: { label: '⚠️ সংশোধন বাকি', bg: '#fee2e2', fg: '#b91c1c' },
    submitted: { label: '✅ সরকারি পোর্টালে সম্পন্ন', bg: '#dcfce7', fg: '#15803d' },
    draft: { label: '📝 ড্রাফট', bg: '#f1f5f9', fg: '#475569' }
  };

  if (observerViewMode === 'table') {
    const locCount = filtered.filter((x) => x.loc.hasCoords).length;
    feed.innerHTML = `
      <div style="font-size:0.78rem;color:#475569;margin-bottom:6px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <span>📋 প্রদর্শিত: <b>${toBnDigits(filtered.length)}</b>টি আবেদন • 📍 GPS লোকেশন আছে: <b>${toBnDigits(locCount)}</b>টি</span>
      </div>
      <div class="obs-apps-table-wrap">
        <table class="obs-apps-table">
          <thead>
            <tr>
              <th>#</th>
              <th>আবেদনকারী ও Gov ID</th>
              <th>NID / জন্ম নম্বর</th>
              <th>অবস্থা ও সংগ্রহকারী</th>
              <th>📍 লোকেশন ও GPS</th>
              <th>অ্যাকশন</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map(({ app: a, loc }, idx) => {
              const st = stMap[a.queueStatus] || stMap.queued;
              const updStr = a.updatedAtMs ? new Date(a.updatedAtMs).toLocaleString('bn-BD', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
              const mapDocId = a.govFamilyId || (a.canonicalDocNumber ? `nid_${a.canonicalDocNumber}` : a.appId);
              return `
                <tr>
                  <td>${toBnDigits(idx + 1)}</td>
                  <td>
                    <div style="font-weight:700;color:#0f172a;">${escapeHtml(a.applicantNameBn || a.applicantNameEn || 'নাম নেই')}</div>
                    ${a.applicantNameEn ? `<div style="font-size:0.7rem;color:#64748b;">${escapeHtml(a.applicantNameEn)}</div>` : ''}
                    ${a.govFamilyId ? `<div style="font-size:0.72rem;color:#0f766e;font-weight:700;">🏛️ Gov ID: ${escapeHtml(a.govFamilyId)}</div>` : ''}
                    ${a.mobileNumber ? `<div style="font-size:0.72rem;color:#475569;">📱 ${escapeHtml(a.mobileNumber)}</div>` : ''}
                  </td>
                  <td>
                    <div style="font-family:monospace;font-weight:700;">${escapeHtml(a.canonicalDocNumber || '-')}</div>
                    <div style="font-size:0.7rem;color:#64748b;">👨‍👩‍👧 ${toBnDigits(Math.max(1, Number(a.memberCount || 0)))}জন${a.readinessPct ? ` • ${toBnDigits(a.readinessPct)}%` : ''}${a.photoFlags ? ` • 📷 ${escapeHtml(a.photoFlags)}` : ''}</div>
                  </td>
                  <td>
                    <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:0.7rem;font-weight:800;background:${st.bg};color:${st.fg};">${st.label}</span>
                    <div style="font-size:0.72rem;color:#475569;margin-top:3px;">👤 ${escapeHtml(a.collectorName || '-')}${a.claimedBy ? ` • 🔒 ${escapeHtml(a.claimedBy)}` : ''}</div>
                    ${updStr ? `<div style="font-size:0.68rem;color:#64748b;">🕒 ${escapeHtml(updStr)}</div>` : ''}
                    ${a.fixNote ? `<div style="font-size:0.7rem;color:#b91c1c;font-weight:700;margin-top:2px;">⚠️ ${escapeHtml(a.fixNote)}</div>` : ''}
                  </td>
                  <td>
                    ${loc.addressLine ? `<div style="font-weight:700;color:#1e293b;">📍 ${escapeHtml(loc.addressLine)}</div>` : ''}
                    ${loc.hasCoords
                      ? `<div style="font-family:monospace;font-size:0.72rem;color:#0369a1;">
                           <a href="${escapeHtml(loc.mapsUrl)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;font-weight:700;">🗺️ ${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}</a>${loc.accuracy ? ` (±${toBnDigits(loc.accuracy)}m)` : ''}
                         </div>
                         ${loc.plusCode ? `<div style="font-size:0.68rem;color:#0f766e;font-weight:700;">Plus: ${escapeHtml(loc.plusCode)}</div>` : ''}`
                      : `<div style="font-size:0.72rem;color:#94a3b8;font-style:italic;">GPS সংরক্ষিত নেই</div>`}
                    ${loc.houseNotes && loc.houseNotes !== a.fixNote ? `<div style="font-size:0.7rem;color:#475569;margin-top:2px;">📝 ${escapeHtml(loc.houseNotes.slice(0, 90))}</div>` : ''}
                  </td>
                  <td>
                    <div style="display:flex;gap:4px;flex-wrap:wrap;">
                      ${loc.hasCoords ? `<button type="button" class="btn btn-outline btn-sm" onclick="window.__centerMapOnHouse(${Number(loc.lat)}, ${Number(loc.lng)}, '${escapeHtml(mapDocId)}')">📍 ম্যাপে</button>` : ''}
                      <a href="/online-application-family-card?edit=${encodeURIComponent(a.appId)}" class="btn btn-outline btn-sm" style="text-decoration:none;">✏️ ফর্ম</a>
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
    return;
  }

  feed.innerHTML = filtered.map(({ app: a, loc }) => {
    const st = stMap[a.queueStatus] || stMap.queued;
    const updStr = a.updatedAtMs ? new Date(a.updatedAtMs).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' }) : '';
    const hasCoords = loc.hasCoords;
    const mapDocId = a.govFamilyId || (a.canonicalDocNumber ? `nid_${a.canonicalDocNumber}` : a.appId);
    return `
      <div class="house-card" style="border-left:4px solid ${st.fg};">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap;">
          <div>
            <strong style="font-size:0.95rem;">👩 ${escapeHtml(a.applicantNameBn || a.applicantNameEn || 'নাম নেই')}</strong>
            <span style="display:inline-block; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:800; background:${st.bg}; color:${st.fg}; margin-left:4px;">${st.label}</span>
            <div style="font-size:0.78rem; color:#475569; margin-top:3px;">
              🪪 <b>${escapeHtml(a.canonicalDocNumber || '-')}</b> • 📱 ${escapeHtml(a.mobileNumber || '-')} • 👨‍👩‍👧 সদস্য: ${toBnDigits(Math.max(1, Number(a.memberCount || 0)))}জন${a.readinessPct ? ` • 📊 ${toBnDigits(a.readinessPct)}%` : ''}${a.photoFlags ? ` • 📷 ${escapeHtml(a.photoFlags)}` : ''}
            </div>
            <div style="font-size:0.74rem; color:#64748b; margin-top:2px;">
              👤 সংগ্রহ: <b>${escapeHtml(a.collectorName || '-')}</b>${a.claimedBy ? ` • 🔒 অপারেটর: <b>${escapeHtml(a.claimedBy)}</b>` : ''} ${loc.addressLine ? `• 📍 ${escapeHtml(loc.addressLine)}` : ''} ${a.govFamilyId ? `• 🏛️ Gov ID: <b>${escapeHtml(a.govFamilyId)}</b>` : ''} ${updStr ? `• 🕒 ${escapeHtml(updStr)}` : ''}
            </div>
            ${hasCoords ? `<div style="font-size:0.74rem; color:#0369a1; margin-top:2px;">🗺️ <a href="${escapeHtml(loc.mapsUrl)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;font-weight:700;">${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}</a>${loc.plusCode ? ` • Plus: <b>${escapeHtml(loc.plusCode)}</b>` : ''}</div>` : ''}
            ${a.fixNote ? `<div style="font-size:0.76rem; color:#b91c1c; font-weight:700; margin-top:3px;">⚠️ নোট: ${escapeHtml(a.fixNote)}</div>` : ''}
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            ${hasCoords ? `<button type="button" class="btn btn-outline btn-sm" onclick="window.__centerMapOnHouse(${Number(loc.lat)}, ${Number(loc.lng)}, '${escapeHtml(mapDocId)}')">📍 ম্যাপে</button>` : ''}
            <a href="/online-application-family-card?edit=${encodeURIComponent(a.appId)}" class="btn btn-outline btn-sm" style="text-decoration:none;">✏️ ফর্ম দেখুন</a>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function fetchTeamObserverApplications(opts = {}) {
  const room = normalizeRoomCode(elRoomCode?.value || 'FC-101');
  if (isMainApiPausedForRoom(room, Boolean(opts.force))) return;
  const mySeq = ++observerFetchSeq;
  const endpoints = [];
  if (!isStaticHost) {
    endpoints.push(`${window.location.origin}/api/v2/applications?room=${encodeURIComponent(room)}&limit=2000&lite=1`);
  }
  endpoints.push(`${EDGE_APPLICATIONS_API}?room=${encodeURIComponent(room)}&limit=2000&lite=1`);
  for (const ep of endpoints) {
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tmr = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
      const res = await fetch(ep, {
        cache: 'no-store',
        headers: getRoomApiHeaders(room),
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (tmr) clearTimeout(tmr);
      if (mySeq !== observerFetchSeq || normalizeRoomCode(elRoomCode?.value || 'FC-101') !== room) return;
      if (res.status === 401 || res.status === 403) {
        mainApiAuthBlockedRoom = room;
        showRoomAuthRequired(room);
        return;
      }
      if (res.status === 405 || res.status === 429) {
        mainApiQuotaBackoffUntilMs = Date.now() + 90000;
        return;
      }
      if (!res.ok) continue;
      const json = await res.json().catch(() => null);
      if (!json) {
        mainApiQuotaBackoffUntilMs = Date.now() + 90000;
        continue;
      }
      if (json && json.success && Array.isArray(json.applications)) {
        mainApiAuthBlockedRoom = '';
        observerAppsList = json.applications;
        observerSummaryCache = json.summary || null;
        renderTeamObserverUI();
        if (mergeCloneApplicationsIntoMap(observerAppsList)) {
          renderMapHouses();
        } else if (typeof renderLiveNearbyRadar === 'function') {
          renderLiveNearbyRadar({ silent: true });
        }
        return;
      }
    } catch (_) {}
  }
  // All endpoints failed — show actionable error state instead of infinite loading text
  const obsFeed = document.getElementById('obsApplicationsFeed');
  const obsBrk = document.getElementById('obsCollectorBreakdown');
  if (obsFeed && observerAppsList.length === 0) {
    obsFeed.innerHTML = `<div class="fc-error-state"><div>⚠️ লাইভ কিউ ডাটা লোড করা যায়নি (অফলাইন বা সার্ভার সংযোগ বিচ্ছিন্ন)।</div><button type="button" class="btn btn-outline btn-sm" onclick="fetchTeamObserverApplications()">🔄 আবার চেষ্টা করুন</button></div>`;
  }
  if (obsBrk && observerAppsList.length === 0) {
    obsBrk.textContent = '⚠️ সার্ভারের সাথে সংযোগ হয়নি';
  }
}

// =========================================================================
// Live Nearby Applications & House Info Radar Engine (Main Dashboard)
// =========================================================================
function normalizeNearbyNid(v) {
  const digits = normalizeDigits(String(v || '')).replace(/[^0-9]/g, '');
  return (digits.length === 10 || digits.length === 13 || digits.length === 17) ? digits : '';
}

function classifyNearbyRecordBucket(rec) {
  const qs = String(rec.queueStatus || '');
  const ss = String(rec.surveyStatus || '');
  const hasIssues = Array.isArray(rec.issues) && rec.issues.length > 0;
  if (qs === 'needs_fix' || ss === 'INCOMPLETE_BLOCKED' || (ss === 'INCOMPLETE_ACTIONABLE' && hasIssues)) {
    return { bucket: 'issues', cardCls: 'st-issues', badgeCls: 'badge-red', label: qs === 'needs_fix' ? '⚠️ সংশোধন বাকি' : (ss === 'INCOMPLETE_BLOCKED' ? '🔴 ব্লকড' : '🟠 তথ্য/সিম বাকি') };
  }
  if (qs === 'submitted' || ss === 'COMPLETED') {
    return { bucket: 'submitted', cardCls: 'st-submitted', badgeCls: 'badge-green', label: rec.govFamilyId ? '✅ সাবমিট (Gov ID)' : '✅ সাবমিট সম্পন্ন' };
  }
  if (qs === 'in_progress' || ss === 'IN_PROGRESS') {
    return { bucket: 'pending', cardCls: 'st-pending', badgeCls: 'badge-orange', label: '✍️ এন্ট্রি চলছে' };
  }
  if (qs === 'queued') {
    return { bucket: 'pending', cardCls: 'st-pending', badgeCls: 'badge-orange', label: '⏳ কিউতে বাকি' };
  }
  if (qs === 'draft') {
    return { bucket: 'pending', cardCls: 'st-pending', badgeCls: 'badge-orange', label: '📝 ড্রাফট' };
  }
  return { bucket: 'house', cardCls: 'st-house', badgeCls: 'badge-orange', label: '🏠 ম্যাপ পিন' };
}

function buildUnifiedNearbySpatialPoints() {
  const byKey = new Map();
  const nidToKey = new Map();

  // 1. Add all server applications first (richest workflow/status data)
  for (const a of (Array.isArray(observerAppsList) ? observerAppsList : [])) {
    if (!a) continue;
    const loc = resolveObserverAppLocation(a);
    if (!loc.hasCoords) continue;
    const cleanNid = normalizeNearbyNid(a.canonicalDocNumber);
    const key = cleanNid ? `nid_${cleanNid}` : (a.appId || a.govFamilyId || '');
    if (!key) continue;
    const rec = {
      key,
      appId: String(a.appId || ''),
      docId: String(a.govFamilyId || (cleanNid ? `nid_${cleanNid}` : a.appId || '')),
      govFamilyId: String(a.govFamilyId || '').trim(),
      nid: cleanNid || String(a.canonicalDocNumber || '').trim(),
      name: String(a.applicantNameBn || a.applicantNameEn || a.canonicalDocNumber || 'নামবিহীন').trim(),
      mobile: String(a.mobileNumber || '').trim(),
      village: loc.village,
      ward: loc.ward,
      union: loc.union,
      lat: Number(loc.lat),
      lng: Number(loc.lng),
      accuracy: Number(loc.accuracy || 15),
      plusCode: loc.plusCode || encodePlusCode(loc.lat, loc.lng),
      queueStatus: String(a.queueStatus || 'queued'),
      surveyStatus: a.queueStatus === 'submitted' ? 'COMPLETED' : (a.queueStatus === 'needs_fix' ? 'INCOMPLETE_ACTIONABLE' : 'IN_PROGRESS'),
      collectorName: String(a.collectorName || '').trim(),
      readinessPct: Number(a.readinessPct || 0),
      fixNote: String(a.fixNote || '').trim(),
      notes: loc.houseNotes || '',
      issues: [],
      updatedAtMs: Number(a.updatedAtMs || 0),
      hasApp: true
    };
    byKey.set(key, rec);
    if (cleanNid) nidToKey.set(cleanNid, key);
  }

  // 2. Merge all surveyed houses & family cards
  for (const h of surveyHousesMap.values()) {
    if (!h || !isValidLatLng(h.lat, h.lng)) continue;
    const cleanNid = normalizeNearbyNid(h.nid_number || (String(h.docId || '').startsWith('nid_') ? String(h.docId).slice(4) : h.docId));
    const existingKey = (cleanNid && nidToKey.get(cleanNid))
      || (h.docId && byKey.has(h.docId) ? h.docId : '')
      || (h.family_id && byKey.has(h.family_id) ? h.family_id : '');
    if (existingKey && byKey.has(existingKey)) {
      const cur = byKey.get(existingKey);
      if (!cur.govFamilyId && h.family_id && String(h.family_id) !== cur.nid) cur.govFamilyId = String(h.family_id).trim();
      if (!cur.mobile && (h.contactPhone || h.mobile_number)) cur.mobile = String(h.contactPhone || h.mobile_number).trim();
      if (!cur.village && h.village) cur.village = String(h.village).trim();
      if (!cur.notes && h.notes) cur.notes = String(h.notes).trim();
      if (Array.isArray(h.issues) && h.issues.length > 0) cur.issues = h.issues;
      if (!cur.docId && h.docId) cur.docId = String(h.docId);
      // If house record has a newer explicit pin update, use its coordinates
      const hMs = Date.parse(h.updated_at || '') || 0;
      if (hMs > cur.updatedAtMs && isValidLatLng(h.lat, h.lng)) {
        cur.lat = Number(h.lat);
        cur.lng = Number(h.lng);
        cur.accuracy = Number(h.accuracy || cur.accuracy || 15);
        cur.plusCode = h.plusCode || h.plus_code || encodePlusCode(h.lat, h.lng);
        cur.docId = String(h.docId || cur.docId);
      }
      continue;
    }
    const key = cleanNid ? `nid_${cleanNid}` : String(h.docId || `house_${byKey.size}`);
    const rec = {
      key,
      appId: '',
      docId: String(h.docId || key),
      govFamilyId: (h.family_id && String(h.family_id) !== cleanNid) ? String(h.family_id).trim() : '',
      nid: cleanNid || String(h.nid_number || '').trim(),
      name: String(h.ladyName || h.primary_lady_name_bn || h.name_bn || h.docId || 'নামবিহীন বাড়ি').trim(),
      mobile: String(h.contactPhone || h.mobile_number || '').trim(),
      village: String(h.village || '').trim(),
      ward: '',
      union: '',
      lat: Number(h.lat),
      lng: Number(h.lng),
      accuracy: Number(h.accuracy || 15),
      plusCode: String(h.plusCode || h.plus_code || '').trim() || encodePlusCode(h.lat, h.lng),
      queueStatus: '',
      surveyStatus: String(h.survey_status || 'INCOMPLETE_ACTIONABLE'),
      collectorName: String(h.surveyor_name || '').trim(),
      readinessPct: Number(h.summary_readiness_pct || 0),
      fixNote: '',
      notes: String(h.notes || '').trim(),
      issues: Array.isArray(h.issues) ? h.issues : [],
      updatedAtMs: Date.parse(h.updated_at || '') || 0,
      hasApp: false
    };
    byKey.set(key, rec);
    if (cleanNid) nidToKey.set(cleanNid, key);
  }

  let points = Array.from(byKey.values());
  if (points.length > 0) {
    try {
      localStorage.setItem(NEARBY_SPATIAL_CACHE_KEY, JSON.stringify({
        savedAt: Date.now(),
        points: points.slice(0, 1200)
      }));
    } catch (_) {}
  } else {
    try {
      const cached = JSON.parse(localStorage.getItem(NEARBY_SPATIAL_CACHE_KEY) || 'null');
      if (cached && Array.isArray(cached.points) && cached.points.length > 0) {
        points = cached.points.filter((p) => p && isValidLatLng(p.lat, p.lng));
      }
    } catch (_) {}
  }

  // Detect co-located clusters (~8m grid buckets) to collapse compounds & flag >=10 office/base pin stacks
  const bucketMap = new Map();
  points.forEach((p) => {
    const bKey = `${Math.round(p.lat * 12500)}_${Math.round(p.lng * 12500)}`;
    if (!bucketMap.has(bKey)) bucketMap.set(bKey, []);
    bucketMap.get(bKey).push(p);
  });
  bucketMap.forEach((group, bKey) => {
    const cnt = group.length;
    const isOffice = cnt >= 10;
    group.forEach((p) => {
      p.clusterKey = bKey;
      p.clusterCount = cnt;
      p.isOfficeCluster = isOffice;
    });
  });

  return points;
}

function updateNearbyGpsHeader(pos, opts = {}) {
  const pill = document.getElementById('nearbyGpsQualityBadge');
  const summary = document.getElementById('nearbyGpsCoordsSummary');
  if (!pill || !summary) return;
  if (!pos || pos.isFallback || !isValidLatLng(pos.lat, pos.lng)) {
    pill.className = 'nearby-gps-pill';
    pill.textContent = '📍 GPS অপেক্ষমাণ';
    summary.textContent = 'অবস্থান পেতে "লাইভ রাডার চালু" বা "এখনই খুঁজুন" চাপুন';
    return;
  }
  const acc = Math.max(1, Math.round(Number(pos.accuracy) || 15));
  const innerR = getAdaptiveAtHouseRadius(acc);
  const qCls = acc <= 15 ? 'good' : (acc <= 35 ? 'mid' : 'weak');
  const qTxt = acc <= 15 ? 'চমৎকার' : (acc <= 35 ? 'ভালো' : 'দুর্বল');
  pill.className = `nearby-gps-pill ${qCls}`;
  pill.textContent = `${isLiveGpsTracking ? '📡 লাইভ' : '🎯 লকড'} • ±${toBnDigits(acc)}মি. (${qTxt})`;
  const spikeHint = opts.ignoredSpike ? ' • (দুর্বল সিগন্যাল উপেক্ষিত)' : '';
  summary.textContent = `${pos.plusCode || encodePlusCode(pos.lat, pos.lng)} • বাড়ির সীমা: ${toBnDigits(innerR)}মি. | রাডার: ${toBnDigits(nearbyRadarRadiusMeters)}মি.${spikeHint}`;
}

function buildNearbyRecordCardHtml(rec, isAtHouse = false) {
  const meta = classifyNearbyRecordBucket(rec);
  const distStr = formatDistanceBn(rec.distM);
  const dirStr = rec.bearing ? `${rec.bearing.labelBn} ${rec.bearing.arrow}` : '';
  const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(rec.lat)},${encodeURIComponent(rec.lng)}`;
  const formUrl = rec.appId ? `/online-application-family-card?edit=${encodeURIComponent(rec.appId)}` : '';
  const noteParts = [];
  if (rec.fixNote) noteParts.push(`⚠️ সংশোধন নোট: ${rec.fixNote}`);
  if (rec.notes) noteParts.push(`📝 ${rec.notes}`);
  if (Array.isArray(rec.issues) && rec.issues.length > 0) {
    const issueLabels = rec.issues.map((k) => (TAG_CONFIG[k]?.label || k)).join(', ');
    noteParts.push(`সমস্যা: ${issueLabels}`);
  }
  const canRepin = Boolean(currentLiveGps && !currentLiveGps.isFallback && isValidLatLng(currentLiveGps.lat, currentLiveGps.lng));

  return `
    <div class="nearby-item-card ${meta.cardCls}">
      <div class="nearby-item-top">
        <span class="nearby-item-name">👩 ${escapeHtml(rec.name)}</span>
        <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
          <span class="nearby-dist-pill ${isAtHouse ? 'at-house' : ''}">${isAtHouse ? '🏠 এই বাড়িতে' : '📏'} ${escapeHtml(distStr)}${dirStr ? ` • ${escapeHtml(dirStr)}` : ''}</span>
          <span class="status-badge ${meta.badgeCls}">${escapeHtml(meta.label)}</span>
        </div>
      </div>
      <div class="nearby-item-meta">
        ${rec.govFamilyId ? `<span>🆔 Gov ID: <code>${escapeHtml(rec.govFamilyId)}</code></span>` : ''}
        ${rec.nid ? `<span>🪪 NID: <code>${escapeHtml(rec.nid)}</code></span>` : ''}
        ${rec.mobile ? `<span>📱 <a href="tel:${escapeHtml(rec.mobile)}">${escapeHtml(rec.mobile)}</a></span>` : ''}
        ${rec.village ? `<span>🏠 ${escapeHtml([rec.village, rec.ward].filter(Boolean).join(', '))}</span>` : ''}
        ${rec.collectorName ? `<span>👤 ${escapeHtml(rec.collectorName)}</span>` : ''}
        ${rec.readinessPct > 0 ? `<span>📊 ${toBnDigits(rec.readinessPct)}%</span>` : ''}
      </div>
      ${noteParts.length > 0 ? `<div class="nearby-item-note">${escapeHtml(noteParts.join(' • '))}</div>` : ''}
      <div class="nearby-item-actions">
        ${rec.mobile ? `<a href="tel:${escapeHtml(rec.mobile)}" class="btn btn-outline btn-sm">📞 কল</a>` : ''}
        <a href="${navUrl}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">🧭 পথ</a>
        <button type="button" class="btn btn-outline btn-sm fc-nearby-map-btn" data-lat="${rec.lat}" data-lng="${rec.lng}" data-doc-id="${escapeHtml(rec.docId)}">🗺️ ম্যাপ</button>
        ${rec.docId && surveyHousesMap.has(rec.docId) ? `<button type="button" class="btn btn-secondary btn-sm fc-nearby-edit-btn" data-doc-id="${escapeHtml(rec.docId)}">✏️ এডিট</button>` : ''}
        ${formUrl ? `<a href="${formUrl}" class="btn btn-primary btn-sm">📝 ফর্ম</a>` : ''}
        ${canRepin ? `<button type="button" class="btn btn-outline btn-sm fc-nearby-repin-btn" data-doc-id="${escapeHtml(rec.docId || rec.key)}" title="এই বাড়ির পিনটি আপনার বর্তমান সঠিক GPS-এ আপডেট করুন">📍 GPS রিপিন</button>` : ''}
      </div>
    </div>
  `;
}

function renderLiveNearbyRadar(opts = {}) {
  const atHouseBox = document.getElementById('nearbyAtHouseBox');
  const summaryBar = document.getElementById('nearbySummaryBar');
  const feedEl = document.getElementById('nearbySurroundingFeed');
  const hiddenOfficeEl = document.getElementById('nearbyHiddenOfficeCount');
  if (!atHouseBox || !summaryBar || !feedEl) return;

  const pos = (currentLiveGps && !currentLiveGps.isFallback && isValidLatLng(currentLiveGps.lat, currentLiveGps.lng))
    ? currentLiveGps
    : null;
  updateNearbyGpsHeader(pos);

  const allPoints = buildUnifiedNearbySpatialPoints();
  const totalOfficePins = allPoints.filter((p) => p.isOfficeCluster).length;
  if (hiddenOfficeEl) {
    hiddenOfficeEl.textContent = totalOfficePins > 0 ? `(${toBnDigits(totalOfficePins)}টি)` : '';
  }

  if (!pos) {
    atHouseBox.style.display = 'none';
    atHouseBox.innerHTML = '';
    summaryBar.innerHTML = `<span>📡 মোট <b>${toBnDigits(allPoints.length)}</b>টি GPS-যুক্ত বাড়ি/আবেদন প্রস্তুত। লাইভ লোকেশন চালু করলে আপনার কাছাকাছি সব তথ্য দেখাবে।</span>`;
    feedEl.innerHTML = '';
    return;
  }

  const innerR = getAdaptiveAtHouseRadius(pos.accuracy);
  const outerR = Math.max(innerR, Number(nearbyRadarRadiusMeters) || 50);

  let hiddenOfficeNearbyCount = 0;
  let nearestOutside = null;
  const inRadius = [];

  for (const p of allPoints) {
    const distM = calculateDistanceMeters(pos.lat, pos.lng, p.lat, p.lng);
    if (distM === null) continue;
    const bucketInfo = classifyNearbyRecordBucket(p);
    if (nearbyRadarStatusFilter === 'pending' && bucketInfo.bucket !== 'pending' && bucketInfo.bucket !== 'house') continue;
    if (nearbyRadarStatusFilter === 'submitted' && bucketInfo.bucket !== 'submitted') continue;
    if (nearbyRadarStatusFilter === 'issues' && bucketInfo.bucket !== 'issues') continue;

    if (p.isOfficeCluster && nearbyHideOfficeClusters) {
      if (distM <= outerR) hiddenOfficeNearbyCount++;
      continue;
    }

    if (distM <= outerR) {
      inRadius.push({
        ...p,
        distM,
        bearing: calculateBearingBn(pos.lat, pos.lng, p.lat, p.lng)
      });
    } else if (!nearestOutside || distM < nearestOutside.distM) {
      nearestOutside = {
        ...p,
        distM,
        bearing: calculateBearingBn(pos.lat, pos.lng, p.lat, p.lng)
      };
    }
  }

  inRadius.sort((a, b) => a.distM - b.distM);

  const atHouseItems = inRadius.filter((r) => r.distM <= innerR);
  const surroundingItems = inRadius.filter((r) => r.distM > innerR);

  // Optional gentle haptic buzz when approaching a pending/issues house within innerR
  if (nearbyVibrateEnabled && opts.fromLiveWatch && typeof navigator.vibrate === 'function') {
    const alertHit = atHouseItems.find((r) => {
      const b = classifyNearbyRecordBucket(r).bucket;
      return (b === 'pending' || b === 'issues' || b === 'house') && !nearbyVibratedIds.has(r.key);
    });
    if (alertHit) {
      nearbyVibratedIds.add(alertHit.key);
      try { navigator.vibrate([70, 50, 70]); } catch (_) {}
    }
  }

  // Render Auto-Surfacing "At This House" Panel + Floating Live Map HUD
  const mapHudEl = document.getElementById('mapLiveAtHouseHud');
  if (atHouseItems.length > 0) {
    atHouseBox.style.display = 'block';
    const submittedCnt = atHouseItems.filter((r) => classifyNearbyRecordBucket(r).bucket === 'submitted').length;
    const pendingCnt = atHouseItems.length - submittedCnt;
    atHouseBox.innerHTML = `
      <div class="nearby-at-house-title">
        <span>🏠 এখন এই বাড়িতে আছেন (≤${toBnDigits(innerR)} মি. • ${toBnDigits(atHouseItems.length)}টি পরিবার)</span>
        <span style="font-size:0.74rem; font-weight:700;">✅ ${toBnDigits(submittedCnt)} • ⏳/⚠️ ${toBnDigits(pendingCnt)}</span>
      </div>
      <div style="display:flex; flex-direction:column; gap:7px;">
        ${atHouseItems.map((r) => buildNearbyRecordCardHtml(r, true)).join('')}
      </div>
    `;
    if (mapHudEl) {
      const first = atHouseItems[0];
      const preview = atHouseItems.slice(0, 2).map((x) => `${x.name} (${classifyNearbyRecordBucket(x).label})`).join(' • ');
      const extra = atHouseItems.length > 2 ? ` +${toBnDigits(atHouseItems.length - 2)}` : '';
      const formUrl = first.appId ? `/online-application-family-card?edit=${encodeURIComponent(first.appId)}` : '';
      mapHudEl.style.display = 'block';
      mapHudEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="min-width:0;flex:1;">
            <strong>🏠 এখন এই বাড়িতে (≤${toBnDigits(innerR)}মি. • ${toBnDigits(atHouseItems.length)} পরিবার)</strong>
            <div style="color:#0f172a;font-size:0.74rem;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(preview)}${escapeHtml(extra)}</div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            ${formUrl ? `<a href="${formUrl}" class="btn btn-primary btn-sm" style="min-height:28px;padding:3px 9px;font-size:0.72rem;text-decoration:none;">📝 ফর্ম</a>` : ''}
            <button type="button" class="btn btn-outline btn-sm" id="btnHudScrollToRadar" style="min-height:28px;padding:3px 9px;font-size:0.72rem;">📋 বিস্তারিত</button>
          </div>
        </div>
      `;
    }
  } else {
    atHouseBox.style.display = 'none';
    atHouseBox.innerHTML = '';
    if (mapHudEl) {
      mapHudEl.style.display = 'none';
      mapHudEl.innerHTML = '';
    }
  }

  // Render Summary Bar
  const officeHiddenNote = hiddenOfficeNearbyCount > 0
    ? ` • 🏢 ${toBnDigits(hiddenOfficeNearbyCount)}টি অফিস পিন লুকানো`
    : '';
  summaryBar.innerHTML = `
    <span>📍 ${toBnDigits(outerR)} মিটারের মধ্যে মোট <b>${toBnDigits(inRadius.length)}</b>টি পরিবার/আবেদন (বাড়িতে: ${toBnDigits(atHouseItems.length)} • আশেপাশে: ${toBnDigits(surroundingItems.length)})${officeHiddenNote}</span>
  `;

  // Render Surrounding List (grouped by <=8m homestead compounds)
  if (surroundingItems.length === 0) {
    if (atHouseItems.length > 0) {
      feedEl.innerHTML = `<div style="text-align:center; font-size:0.78rem; color:#475569; padding:8px;">✅ ${toBnDigits(innerR)}–${toBnDigits(outerR)} মি. দূরত্বে আর কোনো বাড়ি নেই।</div>`;
    } else if (nearestOutside) {
      const nDist = formatDistanceBn(nearestOutside.distM);
      const nDir = `${nearestOutside.bearing.labelBn} ${nearestOutside.bearing.arrow}`;
      feedEl.innerHTML = `
        <div style="text-align:center; font-size:0.8rem; color:#475569; padding:12px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px;">
          <div>${toBnDigits(outerR)} মিটারের মধ্যে কোনো বাড়ি পাওয়া যায়নি।</div>
          <div style="margin-top:4px; font-weight:700; color:#0f172a;">সবচেয়ে কাছের বাড়ি: <b>${escapeHtml(nearestOutside.name)}</b> — ${escapeHtml(nDist)} (${escapeHtml(nDir)})</div>
          <div style="margin-top:6px; display:flex; gap:6px; justify-content:center; flex-wrap:wrap;">
            <button type="button" class="btn btn-outline btn-sm fc-nearby-map-btn" data-lat="${nearestOutside.lat}" data-lng="${nearestOutside.lng}" data-doc-id="${escapeHtml(nearestOutside.docId)}">🗺️ ম্যাপে দেখুন</button>
            ${outerR < 200 ? `<button type="button" class="btn btn-primary btn-sm" id="btnNearbyExpandRadius">📏 ব্যাসার্ধ ${toBnDigits(outerR < 100 ? 100 : 200)} মি. করুন</button>` : ''}
          </div>
        </div>
      `;
    } else {
      feedEl.innerHTML = `<div style="text-align:center; font-size:0.8rem; color:#64748b; padding:12px;">এই ফিল্টারে কোনো GPS-যুক্ত বাড়ি পাওয়া যায়নি।</div>`;
    }
    return;
  }

  // Group surrounding items by clusterKey
  const clusterGroups = [];
  const seenCluster = new Map();
  for (const item of surroundingItems) {
    const ck = item.clusterKey || item.key;
    if (!seenCluster.has(ck)) {
      const grp = { clusterKey: ck, minDist: item.distM, bearing: item.bearing, isOffice: item.isOfficeCluster, items: [] };
      seenCluster.set(ck, grp);
      clusterGroups.push(grp);
    }
    seenCluster.get(ck).items.push(item);
  }

  feedEl.innerHTML = clusterGroups.map((grp) => {
    if (grp.items.length === 1) {
      return buildNearbyRecordCardHtml(grp.items[0], false);
    }
    const distLabel = formatDistanceBn(grp.minDist);
    const dirLabel = `${grp.bearing.labelBn} ${grp.bearing.arrow}`;
    const vill = grp.items.find((x) => x.village)?.village || '';
    const hdrTitle = grp.isOffice
      ? `⚠️ অফিস/একই পিন (${toBnDigits(grp.items.length)}টি)`
      : `🏘️ একই বাড়ি কম্পাউন্ড (${toBnDigits(grp.items.length)}টি পরিবার)`;
    return `
      <details class="nearby-compound-group ${grp.isOffice ? 'is-office' : ''}" ${!grp.isOffice && grp.items.length <= 4 ? 'open' : ''}>
        <summary>
          <span>${hdrTitle}${vill ? ` • ${escapeHtml(vill)}` : ''}</span>
          <span class="nearby-dist-pill">📏 ${escapeHtml(distLabel)} • ${escapeHtml(dirLabel)}</span>
        </summary>
        <div class="nearby-compound-body">
          ${grp.items.map((r) => buildNearbyRecordCardHtml(r, false)).join('')}
        </div>
      </details>
    `;
  }).join('');
}

window.__repinNearbyRecordToLiveGps = async function(docId) {
  if (!currentLiveGps || currentLiveGps.isFallback || !isValidLatLng(currentLiveGps.lat, currentLiveGps.lng)) {
    showMapToast('⚠️ রিপিন করার আগে লাইভ GPS লক করুন');
    return;
  }
  const existing = surveyHousesMap.get(docId)
    || Array.from(surveyHousesMap.values()).find((h) => h && (h.docId === docId || `nid_${normalizeNearbyNid(h.nid_number)}` === docId));
  const appRec = observerAppsList.find((a) => a && (a.govFamilyId === docId || a.appId === docId || `nid_${normalizeNearbyNid(a.canonicalDocNumber)}` === docId));
  const targetName = existing?.ladyName || appRec?.applicantNameBn || docId;
  const plus = currentLiveGps.plusCode || encodePlusCode(currentLiveGps.lat, currentLiveGps.lng);
  const okConfirm = confirm(
    `📍 "${targetName}"-এর লোকেশন আপনার বর্তমান GPS-এ আপডেট করবেন?\n\nনতুন অবস্থান: ${currentLiveGps.lat}, ${currentLiveGps.lng} (±${currentLiveGps.accuracy}m • ${plus})`
  );
  if (!okConfirm) return;

  const finalDocId = existing?.docId || appRec?.govFamilyId || (appRec?.canonicalDocNumber ? `nid_${normalizeNearbyNid(appRec.canonicalDocNumber)}` : docId);
  const updatedHouse = {
    ...(existing || {}),
    docId: finalDocId,
    family_id: existing?.family_id || appRec?.govFamilyId || '',
    ladyName: targetName,
    primary_lady_name_bn: targetName,
    nid_number: existing?.nid_number || appRec?.canonicalDocNumber || '',
    contactPhone: existing?.contactPhone || appRec?.mobileNumber || '',
    mobile_number: existing?.mobile_number || appRec?.mobileNumber || '',
    village: existing?.village || appRec?.village || '',
    lat: Number(currentLiveGps.lat),
    lng: Number(currentLiveGps.lng),
    accuracy: Number(currentLiveGps.accuracy) || 10,
    plusCode: plus,
    updated_at: new Date().toISOString()
  };
  mergeHouseIntoMap(updatedHouse, { preferIncoming: true, explicitEdit: true });
  renderMapHouses();
  const synced = await syncHouseRecordToCloud(updatedHouse);
  showMapToast(synced
    ? `✅ "${targetName}"-এর GPS বর্তমান অবস্থানে আপডেট হয়েছে (${plus})`
    : `⚠️ অফলাইনে আপডেট হয়েছে — ইন্টারনেট এলে সিঙ্ক হবে`);
};

// Setup Event Listeners for Map & Modals
function setupSurveyMapEventListeners() {
  if (navTabScanner) navTabScanner.addEventListener('click', () => switchView('scanner'));
  if (navTabMap) navTabMap.addEventListener('click', () => switchView('map'));
  if (navTabObserver) navTabObserver.addEventListener('click', () => switchView('observer'));
  const btnRefreshObs = document.getElementById('btnRefreshObserver');
  if (btnRefreshObs) {
    btnRefreshObs.addEventListener('click', async () => {
      const orig = btnRefreshObs.textContent;
      btnRefreshObs.disabled = true;
      btnRefreshObs.textContent = '⏳ লোড হচ্ছে...';
      try {
        await fetchTeamObserverApplications();
        showMapToast(`✅ অবজারভার আপডেট হয়েছে (${toBnDigits(observerAppsList.length)}টি আবেদন)`);
      } finally {
        btnRefreshObs.disabled = false;
        btnRefreshObs.textContent = orig;
      }
    });
  }
  const obsSearch = document.getElementById('obsSearchInput');
  const btnClearObsSearch = document.getElementById('btnClearObsSearch');
  if (obsSearch) {
    obsSearch.addEventListener('input', () => {
      if (btnClearObsSearch) btnClearObsSearch.style.display = obsSearch.value ? 'inline-flex' : 'none';
      renderTeamObserverUI();
    });
  }
  if (btnClearObsSearch && obsSearch) {
    btnClearObsSearch.addEventListener('click', () => {
      obsSearch.value = '';
      btnClearObsSearch.style.display = 'none';
      renderTeamObserverUI();
      obsSearch.focus();
    });
  }
  const btnTogglePinMode = document.getElementById('btnToggleMapPinMode');
  if (btnTogglePinMode) {
    btnTogglePinMode.addEventListener('click', () => {
      setMapPinMode(!isMapPinMode);
      if (isMapPinMode) {
        showMapToast('📌 পিন মোড চালু — ম্যাপে বাড়ির অবস্থানে ট্যাপ করুন');
      }
    });
  }
  // Dismissible Bookmarklet Banner
  const bmBanner = document.getElementById('bmNoticeBanner');
  const btnDismissBm = document.getElementById('btnDismissBmNotice');
  try {
    if (bmBanner && localStorage.getItem('fc_bm_notice_dismissed') === '1') {
      bmBanner.style.display = 'none';
    }
  } catch (_) {}
  if (btnDismissBm && bmBanner) {
    btnDismissBm.addEventListener('click', () => {
      bmBanner.style.display = 'none';
      try { localStorage.setItem('fc_bm_notice_dismissed', '1'); } catch (_) {}
    });
  }
  // API Key Visibility Toggles
  [
    ['btnToggleGemKey', 'apiKey'],
    ['btnToggleDsKey', 'deepseekApiKey']
  ].forEach(([btnId, inpId]) => {
    const btn = document.getElementById(btnId);
    const inp = document.getElementById(inpId);
    if (btn && inp) {
      btn.addEventListener('click', () => {
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        btn.textContent = show ? '🙈' : '👁️';
      });
    }
  });
  document.querySelectorAll('#obsFilterBar [data-obs-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      observerFilterStatus = btn.getAttribute('data-obs-filter') || 'all';
      document.querySelectorAll('#obsFilterBar [data-obs-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderTeamObserverUI();
    });
  });
  document.querySelectorAll('#obsFilterBar [data-obs-loc-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      observerFilterLocation = btn.getAttribute('data-obs-loc-filter') || 'all';
      document.querySelectorAll('#obsFilterBar [data-obs-loc-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderTeamObserverUI();
    });
  });
  const btnObsViewTable = document.getElementById('btnObsViewTable');
  const btnObsViewCards = document.getElementById('btnObsViewCards');
  if (btnObsViewTable) {
    btnObsViewTable.addEventListener('click', () => {
      observerViewMode = 'table';
      try { localStorage.setItem('fc_obs_view_mode', 'table'); } catch (_) {}
      renderTeamObserverUI();
    });
  }
  if (btnObsViewCards) {
    btnObsViewCards.addEventListener('click', () => {
      observerViewMode = 'cards';
      try { localStorage.setItem('fc_obs_view_mode', 'cards'); } catch (_) {}
      renderTeamObserverUI();
    });
  }
  const btnObsExportCsv = document.getElementById('btnObsExportCsv');
  if (btnObsExportCsv) {
    btnObsExportCsv.addEventListener('click', () => {
      openObserverCsvExportModal();
    });
  }
  const btnCloseObsCsvModal = document.getElementById('btnCloseObsCsvModal');
  if (btnCloseObsCsvModal) {
    btnCloseObsCsvModal.addEventListener('click', closeObserverCsvExportModal);
  }
  const obsCsvExportModal = document.getElementById('obsCsvExportModal');
  if (obsCsvExportModal) {
    obsCsvExportModal.addEventListener('click', (e) => {
      if (e.target === obsCsvExportModal) closeObserverCsvExportModal();
    });
  }
  if (btnOpenQuickCheck) btnOpenQuickCheck.addEventListener('click', () => openQuickHouseModal());
  if (btnMapNewHouse) btnMapNewHouse.addEventListener('click', () => openQuickHouseModal());

  if (btnCenterMyLocation) {
    btnCenterMyLocation.addEventListener('click', async () => {
      showMapToast('🎯 জিপিএস অবস্থান যাচাই হচ্ছে...');
      const pos = await acquireHighAccuracyLocation(5000, { forceFresh: true });
      if (pos.isFallback) {
        showMapToast(pos.reason === 'denied'
          ? '⚠️ লোকেশন পারমিশন বন্ধ — ব্রাউজার সেটিংস থেকে Allow দিন'
          : '⚠️ লাইভ জিপিএস সিগন্যাল পাওয়া যায়নি (খোলা জায়গায় আবার চেষ্টা করুন)');
        return;
      }
      renderMyLocationMarker(pos);
      if (leafletMap) leafletMap.setView([pos.lat, pos.lng], 17);
      showMapToast(`✅ অবস্থান পাওয়া গেছে (±${pos.accuracy}m • ${pos.plusCode})`);
    });
  }

  if (btnLiveGpsTrack) {
    btnLiveGpsTrack.addEventListener('click', toggleLiveGpsTracking);
  }
  const btnMapAutoFollow = document.getElementById('btnMapAutoFollow');
  if (btnMapAutoFollow) {
    syncMapAutoFollowBtnUI();
    btnMapAutoFollow.addEventListener('click', () => {
      mapAutoFollowEnabled = !mapAutoFollowEnabled;
      syncMapAutoFollowBtnUI();
      if (mapAutoFollowEnabled && currentLiveGps && !currentLiveGps.isFallback && leafletMap) {
        leafletMap.setView([currentLiveGps.lat, currentLiveGps.lng], Math.max(leafletMap.getZoom(), 18), { animate: true });
      }
    });
  }
  const mapLiveAtHouseHud = document.getElementById('mapLiveAtHouseHud');
  if (mapLiveAtHouseHud) {
    mapLiveAtHouseHud.addEventListener('click', (e) => {
      if (e.target.closest('#btnHudScrollToRadar')) {
        document.getElementById('liveNearbyRadarCard')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  // Live Nearby Radar Controls & Delegated Actions
  const btnNearbyToggleRadar = document.getElementById('btnNearbyToggleRadar');
  if (btnNearbyToggleRadar) {
    btnNearbyToggleRadar.addEventListener('click', toggleLiveGpsTracking);
  }
  const btnNearbyLocateNow = document.getElementById('btnNearbyLocateNow');
  if (btnNearbyLocateNow) {
    btnNearbyLocateNow.addEventListener('click', async () => {
      showMapToast('🎯 বর্তমান GPS ও কাছাকাছি বাড়ি খোঁজা হচ্ছে...');
      const pos = await acquireHighAccuracyLocation(5500, { forceFresh: true });
      if (pos.isFallback) {
        showMapToast(pos.reason === 'denied'
          ? '⚠️ লোকেশন পারমিশন বন্ধ — ব্রাউজার সেটিংস থেকে Allow দিন'
          : '⚠️ লাইভ GPS পাওয়া যায়নি (খোলা জায়গায় আবার চেষ্টা করুন)');
        return;
      }
      renderMyLocationMarker(pos);
      if (leafletMap) leafletMap.setView([pos.lat, pos.lng], Math.max(leafletMap.getZoom(), 18));
      renderLiveNearbyRadar({ force: true });
      showMapToast(`✅ অবস্থান লক (±${pos.accuracy}m • ${pos.plusCode})`);
    });
  }
  document.querySelectorAll('#nearbyRadiusGroup [data-radius]').forEach((btn) => {
    const rVal = Number(btn.getAttribute('data-radius') || 50);
    btn.classList.toggle('active', rVal === nearbyRadarRadiusMeters);
    btn.addEventListener('click', () => {
      nearbyRadarRadiusMeters = rVal;
      try { localStorage.setItem('fc_nearby_radius_m', String(rVal)); } catch (_) {}
      document.querySelectorAll('#nearbyRadiusGroup [data-radius]').forEach((b) => b.classList.toggle('active', b === btn));
      if (currentLiveGps && !currentLiveGps.isFallback) renderMyLocationMarker(currentLiveGps);
      renderLiveNearbyRadar({ force: true });
    });
  });
  document.querySelectorAll('#nearbyStatusGroup [data-nearby-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      nearbyRadarStatusFilter = btn.getAttribute('data-nearby-status') || 'all';
      document.querySelectorAll('#nearbyStatusGroup [data-nearby-status]').forEach((b) => b.classList.toggle('active', b === btn));
      renderLiveNearbyRadar({ force: true });
    });
  });
  const chkNearbyHideOffice = document.getElementById('chkNearbyHideOffice');
  if (chkNearbyHideOffice) {
    chkNearbyHideOffice.checked = nearbyHideOfficeClusters;
    chkNearbyHideOffice.addEventListener('change', () => {
      nearbyHideOfficeClusters = Boolean(chkNearbyHideOffice.checked);
      try { localStorage.setItem('fc_nearby_hide_office', nearbyHideOfficeClusters ? '1' : '0'); } catch (_) {}
      renderLiveNearbyRadar({ force: true });
    });
  }
  const chkNearbyVibrate = document.getElementById('chkNearbyVibrate');
  if (chkNearbyVibrate) {
    chkNearbyVibrate.checked = nearbyVibrateEnabled;
    chkNearbyVibrate.addEventListener('change', () => {
      nearbyVibrateEnabled = Boolean(chkNearbyVibrate.checked);
      try { localStorage.setItem('fc_nearby_vibrate', nearbyVibrateEnabled ? '1' : '0'); } catch (_) {}
    });
  }
  const liveNearbyRadarCard = document.getElementById('liveNearbyRadarCard');
  if (liveNearbyRadarCard) {
    liveNearbyRadarCard.addEventListener('click', (e) => {
      const mapBtn = e.target.closest('.fc-nearby-map-btn');
      if (mapBtn) {
        const lat = Number(mapBtn.getAttribute('data-lat'));
        const lng = Number(mapBtn.getAttribute('data-lng'));
        const docId = mapBtn.getAttribute('data-doc-id') || '';
        window.__centerMapOnHouse(lat, lng, docId);
        return;
      }
      const editBtn = e.target.closest('.fc-nearby-edit-btn');
      if (editBtn) {
        const docId = editBtn.getAttribute('data-doc-id');
        if (docId) window.__editHouseRecord(docId);
        return;
      }
      const repinBtn = e.target.closest('.fc-nearby-repin-btn');
      if (repinBtn) {
        const docId = repinBtn.getAttribute('data-doc-id');
        if (docId) window.__repinNearbyRecordToLiveGps(docId);
        return;
      }
      if (e.target.closest('#btnNearbyExpandRadius')) {
        const nextR = nearbyRadarRadiusMeters < 100 ? 100 : 200;
        nearbyRadarRadiusMeters = nextR;
        try { localStorage.setItem('fc_nearby_radius_m', String(nextR)); } catch (_) {}
        document.querySelectorAll('#nearbyRadiusGroup [data-radius]').forEach((b) => {
          b.classList.toggle('active', Number(b.getAttribute('data-radius')) === nextR);
        });
        if (currentLiveGps && !currentLiveGps.isFallback) renderMyLocationMarker(currentLiveGps);
        renderLiveNearbyRadar({ force: true });
      }
    });
  }
  syncNearbyRadarButtonsUI();

  if (btnToggleSatellite) {
    btnToggleSatellite.addEventListener('click', toggleMapSatelliteLayer);
  }

  if (btnRefreshHouses) {
    btnRefreshHouses.addEventListener('click', async () => {
      showMapToast('🔄 ক্লাউড থেকে তথ্য রিফ্রেশ হচ্ছে...');
      await flushPendingSurveyHouses();
      await fetchAllSurveyHouses();
      showMapToast(`✅ মোট ${toBnDigits(surveyHousesMap.size)}টি বাড়ি আপডেট হয়েছে`);
    });
  }

  if (houseSortSelect) {
    houseSortSelect.addEventListener('change', () => {
      activeHouseSort = houseSortSelect.value || 'newest';
      if (activeHouseSort === 'nearest' && (!currentLiveGps || currentLiveGps.isFallback)) {
        acquireHighAccuracyLocation(4000).then(() => renderMapHouses());
      } else {
        renderMapHouses();
      }
    });
  }

  // Filter chips clicks (strictly scoped to Map view so Observer chips don't collide)
  const mapFilterChips = document.querySelectorAll('#viewMap .filter-chip[data-filter]');
  mapFilterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      mapFilterChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      activeMapFilter = chip.getAttribute('data-filter') || 'all';
      renderMapHouses();
    });
  });

  // Search input + Clear button
  const btnClearHouseSearch = document.getElementById('btnClearHouseSearch');
  if (houseSearchInput) {
    let searchDebounce = null;
    houseSearchInput.addEventListener('input', () => {
      if (btnClearHouseSearch) btnClearHouseSearch.style.display = houseSearchInput.value ? 'inline-flex' : 'none';
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        mapSearchQuery = houseSearchInput.value;
        renderMapHouses();
      }, 200);
    });
  }
  if (btnClearHouseSearch && houseSearchInput) {
    btnClearHouseSearch.addEventListener('click', () => {
      houseSearchInput.value = '';
      mapSearchQuery = '';
      btnClearHouseSearch.style.display = 'none';
      renderMapHouses();
      houseSearchInput.focus();
    });
  }

  // Modal Checklist Reactivity
  [chkLadyNid, chkLadyAge, chkLadySim, chkChildBrc, chkMembersDoc].forEach(chk => {
    if (chk) chk.addEventListener('change', updateModalChecklistPreview);
  });

  if (btnModalRefreshGps) {
    btnModalRefreshGps.addEventListener('click', async () => {
      const reqSeq = ++modalGpsReqSeq;
      modalGpsStatusText.textContent = '🔄 পুনরায় জিপিএস লক হচ্ছে...';
      const loc = await acquireHighAccuracyLocation(6000, { forceFresh: true });
      if (reqSeq !== modalGpsReqSeq || quickHouseModal.style.display === 'none') return;
      if (manualPinMarker && leafletMap) {
        try { leafletMap.removeLayer(manualPinMarker); } catch (_) {}
        manualPinMarker = null;
      }
      selectedPinGps = loc;
      renderGpsInModal(loc);
    });
  }

  if (btnModalCloseHouse) {
    btnModalCloseHouse.addEventListener('click', closeQuickHouseModal);
  }
  if (quickHouseModal) {
    quickHouseModal.addEventListener('click', (e) => {
      if (e.target === quickHouseModal) closeQuickHouseModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && quickHouseModal && quickHouseModal.style.display !== 'none') {
      closeQuickHouseModal();
    }
  });

  if (btnSaveHouseRecord) {
    btnSaveHouseRecord.addEventListener('click', () => saveHouseSurveyRecord(false));
  }

  if (btnLaunchPortalEligible) {
    btnLaunchPortalEligible.addEventListener('click', async () => {
      if (!(modalLadyName.value || '').trim()) {
        alert('দয়া করে প্রধান নারীর নাম অথবা পরিবারের নাম লিখুন!');
        modalLadyName.focus();
        return;
      }
      const prevChecks = [chkLadyNid.checked, chkLadyAge.checked, chkLadySim.checked, chkChildBrc.checked, chkMembersDoc.checked];
      chkLadyNid.checked = true;
      chkLadyAge.checked = true;
      chkLadySim.checked = true;
      chkChildBrc.checked = true;
      chkMembersDoc.checked = true;
      const saved = await saveHouseSurveyRecord(true);
      if (!saved) {
        [chkLadyNid.checked, chkLadyAge.checked, chkLadySim.checked, chkChildBrc.checked, chkMembersDoc.checked] = prevChecks;
        updateModalChecklistPreview();
        return;
      }
      switchView('scanner');
      showMapToast('⚡ যোগ্য পরিবার! এবার NID স্ক্যান বা পোর্টালে কাজ শুরু করুন');
    });
  }

  window.addEventListener('online', () => {
    flushPendingSurveyHouses();
    flushPendingWebSurveyTimers();
    connectRoomEventStream(true);
    fetchCloudRoomMessages(true);
    fetchTeamObserverApplications();
    fetchAllSurveyHouses();
  });
}

// Survey Timer Controls & Initialization
function setupWebSurveyTimer() {
  activeWebSurveyTimer = loadActiveWebSurveyTimer();
  startWebSurveyTicker();
  renderWebSurveyTimerUI();
  flushPendingWebSurveyTimers();

  const btnStart = document.getElementById('btnSurveyStart');
  const btnEnd = document.getElementById('btnSurveyEnd');
  const btnHist = document.getElementById('btnSurveyHistory');
  const btnRefreshHist = document.getElementById('btnRefreshTimerHistory');
  const histPanel = document.getElementById('surveyTimerHistoryPanel');

  if (btnStart) {
    btnStart.addEventListener('click', () => {
      startNewWebSurveyTimer({ startReason: 'manual_start' });
      showMapToast('⏱️ নতুন সার্ভে টাইমার শুরু হয়েছে!');
    });
  }
  if (btnEnd) {
    btnEnd.addEventListener('click', async () => {
      const done = await endWebSurveyTimer('manual_end', {
        docId: lastExtractedNid?.family_id || lastExtractedNid?.doc_number || lastExtractedNid?.nid_number || lastExtractedNid?.birth_reg_no || '',
        applicantName: lastExtractedNid?.name_bn || lastExtractedNid?.name_en || ''
      });
      if (done) {
        showMapToast(done.syncedToDb
          ? `✅ জরিপ শেষ: ${done.durationLabel} (ডাটাবেসে সেভ হয়েছে)`
          : `📴 জরিপ শেষ: ${done.durationLabel} (অফলাইনে সংরক্ষিত — পরে সিঙ্ক হবে)`);
        if (histPanel && histPanel.style.display !== 'none') fetchWebSurveyTimerHistory();
      }
    });
  }
  if (btnHist && histPanel) {
    btnHist.addEventListener('click', () => {
      const opening = histPanel.style.display === 'none';
      histPanel.style.display = opening ? 'block' : 'none';
      if (opening) fetchWebSurveyTimerHistory();
    });
  }
  if (btnRefreshHist) {
    btnRefreshHist.addEventListener('click', fetchWebSurveyTimerHistory);
  }
}

setupWebSurveyTimer();

// Initial Map Module Boot (lazy-load houses only when Map view is opened to save Worker quota)
setupSurveyMapEventListeners();
if (!isMainApiPausedForRoom(elRoomCode?.value || 'FC-101', false)) {
  if (viewMap && viewMap.style.display !== 'none') fetchAllSurveyHouses();
  fetchTeamObserverApplications();
}
setInterval(() => {
  if (document.hidden || navigator.onLine === false) return;
  if (isMainApiPausedForRoom(elRoomCode?.value || 'FC-101', false)) return;
  if (roomEventSource && roomEventSource.readyState === 1 && (Date.now() - sseLastEventAtMs) < 50000) return;
  const obsOpen = Boolean(viewObserver && viewObserver.style.display !== 'none');
  if (obsOpen) {
    fetchTeamObserverApplications();
  }
}, 60000);
setInterval(() => {
  if (!document.hidden && navigator.onLine !== false && viewMap && viewMap.style.display !== 'none' && !isMainApiPausedForRoom(elRoomCode?.value || 'FC-101', false)) {
    fetchAllSurveyHouses({ deltaOnly: true });
  }
}, 120000);

if (fcBroadcastChan) {
  fcBroadcastChan.onmessage = (ev) => {
    const msg = ev?.data;
    if (!msg || msg.senderId === MY_CLIENT_ID) return;
    const curRoom = normalizeRoomCode(elRoomCode?.value || 'FC-101');
    if (msg.room && normalizeRoomCode(msg.room) !== curRoom) return;
    if (msg.type === 'apps_changed') {
      scheduleObserverRefresh(40);
    } else if (msg.type === 'houses_changed') {
      scheduleHousesDeltaRefresh(60);
    }
  };
}

// Boot up
initSocket();
connectRoomEventStream(true);
fetchCloudRoomMessages(true);
roomPollTimer = setInterval(() => fetchCloudRoomMessages(false), 30000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (isLiveGpsTracking && typeof stopLiveGpsTracking === 'function') stopLiveGpsTracking();
    disconnectRoomEventStream();
  } else {
    connectRoomEventStream(true);
    fetchCloudRoomMessages(false);
    fetchTeamObserverApplications();
    if (viewMap && viewMap.style.display !== 'none' && !isMainApiPausedForRoom(elRoomCode?.value || 'FC-101', false) && Date.now() - lastMapFetchAtMs > 15000) {
      fetchAllSurveyHouses({ deltaOnly: true });
    }
    renderWebSurveyTimerUI();
  }
});
startCamera();

