(function () {
  'use strict';

  const API_ORIGIN = window.location.origin;
  const EDGE_API_FALLBACK = 'https://familycard-10n.pages.dev';
  const IS_STATIC_HOST = /github\.io$/i.test(window.location.hostname || '') || !/^https?:/i.test(API_ORIGIN);

  function normalizeRoomCode(room) {
    const clean = String(room || 'FC-101').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    return clean.length >= 2 ? clean : 'FC-101';
  }

  const SAJIB_DEFAULT_ADDRESS = {
    division: 'ঢাকা',
    district: 'রাজবাড়ী',
    areaType: 'উপজেলা',
    upazila: 'পাংশা',
    subLocation: 'ইউনিয়ন',
    union: 'কলিমহর',
    ward: 'ওয়ার্ড নং ০৭',
    postcode: '7721',
    village: 'বসাকুষ্টিয়া'
  };

  const CLONE_APP_VERSION = '3.2.0';

  const STORAGE_KEYS = {
    collector: 'fc_oa_collector_name',
    room: 'fc_room_code',
    draft: 'fc_oa_active_draft_v1',
    draftPrefix: 'fc_oa_active_draft_v2',
    draftPointerPrefix: 'fc_oa_active_draft_pointer_v2',
    surveyTimerPrefix: 'fc_oa_survey_timer_v1',
    surveyTimerPending: 'fc_oa_survey_timer_pending_v1',
    outbox: 'fc_oa_offline_outbox_v1',
    autoDraftCloud: 'fc_oa_auto_draft_cloud_v1',
    geminiKey: 'fc_gemini_api_key',
    deepseekKey: 'fc_deepseek_api_key',
    aiProvider: 'fc_ai_provider',
    geminiModel: 'fc_gemini_model',
    collectorToken: 'fc_collector_token',
    deviceSession: 'fc_oa_device_session_v1',
    customDefaults: 'fc_oa_custom_defaults_v1',
    villageList: 'fc_village_list',
    defaultVillage: 'fc_default_village',
    villageLocked: 'fc_oa_village_locked',
    lockedVillage: 'fc_oa_locked_village'
  };

  function getDeviceSession(room) {
    try {
      const targetRoom = normalizeRoomCode(room);
      const persistentKey = `fc_device_session_v1:${targetRoom}`;
      const isValid = (session) => session
        && session.token
        && Number(session.expiresAtMs || 0) > Date.now()
        && normalizeRoomCode(session.room) === targetRoom;
      const saved = JSON.parse(localStorage.getItem(persistentKey) || 'null');
      if (isValid(saved)) return saved;
      if (saved) localStorage.removeItem(persistentKey);
      const legacy = JSON.parse(sessionStorage.getItem(STORAGE_KEYS.deviceSession) || 'null');
      if (!isValid(legacy)) {
        if (legacy) sessionStorage.removeItem(STORAGE_KEYS.deviceSession);
        return null;
      }
      localStorage.setItem(persistentKey, JSON.stringify(legacy));
      sessionStorage.removeItem(STORAGE_KEYS.deviceSession);
      return legacy;
    } catch (_) {
      return null;
    }
  }

  function saveDeviceSession(room, session) {
    const targetRoom = normalizeRoomCode(room);
    localStorage.setItem(`fc_device_session_v1:${targetRoom}`, JSON.stringify(session));
    try { sessionStorage.removeItem(STORAGE_KEYS.deviceSession); } catch (_) {}
  }

  function getActiveRoomCode() {
    return normalizeRoomCode($('oaRoomCode')?.value || localStorage.getItem(STORAGE_KEYS.room) || 'FC-101');
  }

  function getCloneApiAuthHeaders(room) {
    const targetRoom = normalizeRoomCode(room || getActiveRoomCode());
    const headers = { 'x-fc-room': targetRoom };
    const sess = getDeviceSession(targetRoom);
    if (sess && sess.token) headers['x-device-session'] = sess.token;
    return headers;
  }

  let openCloneNearbyRadarPanel = () => {};

  function setApiConnectionStatus(kind, message) {
    const el = $('oaApiConnectionStatus');
    if (!el) return;
    el.className = `oa-alert ${kind}`;
    el.textContent = message;
    el.style.display = message ? 'block' : 'none';
  }

  let activeAppId = '';
  let activeMedia = { photoData: '', signatureData: '', houseData: '', nidFrontData: '' };
  let pendingOcrReviewGate = false;
  let currentActiveWizardStep = 1;
  let membersList = [];
  let selfMemberOverrides = {};
  const PORTAL_OCCUPATION_OPTIONS = [
    'গৃহিণী', 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)', 'দিনমজুর', 'ছাত্র/ছাত্রী', 'ব্যবসা',
    'বেসরকারি চাকরি', 'সরকারি চাকরি', 'রিকশা/ভ্যান/গাড়ি চালক',
    'প্রবাসী',
    'বয়স্ক/অক্ষম/অসুস্থ', 'কর্মহীন', 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)', 'অন্যান্য'
  ];
  function isProbashiOccupation(occ) {
    return /প্রবাসী|প্রবাসি|expat|abroad/i.test(String(occ || '').trim());
  }
  function computeAnnualIncome(rawAmount, period = 'yearly') {
    const cleaned = normalizeDigits(String(rawAmount ?? '0')).replace(/[^0-9.]/g, '');
    const n = Number(cleaned);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (period === 'daily') return Math.round(n * 30 * 12);
    if (period === 'monthly') return Math.round(n * 12);
    return Math.round(n);
  }
  function formatIncomeCalcHint(rawAmount, period, annualVal) {
    const rawNum = Number(normalizeDigits(String(rawAmount ?? '0')).replace(/[^0-9.]/g, '')) || 0;
    const annNum = Number(normalizeDigits(String(annualVal ?? '0')).replace(/[^0-9.]/g, '')) || 0;
    if (period === 'daily' && rawNum > 0) return `📅 বার্ষিক: ৳${toBnDigits(annNum)} (দৈনিক ৳${toBnDigits(rawNum)} × ৩৬০)`;
    if (period === 'monthly' && rawNum > 0) return `📅 বার্ষিক: ৳${toBnDigits(annNum)} (মাসিক ৳${toBnDigits(rawNum)} × ১২)`;
    return `📅 বার্ষিক: ৳${toBnDigits(annNum)}`;
  }
  const PORTAL_EDUCATION_OPTIONS = [
    'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি',
    'প্লে / নার্সারি / কেজি / প্রাক-প্রাথমিক',
    '১ম শ্রেণির শিক্ষার্থী',
    '১ম–৪র্থ শ্রেণি পাশ',
    '৫ম/পিইসি/ইবতেদায়ী',
    '৬ষ্ঠ–৭ম',
    'অষ্টম শ্রেণি / জেএসসি / জেডিসি',
    '৯ম',
    'এসএসসি / দাখিল / ও-লেভেল',
    'এইচএসসি / আলিম / এ-লেভেল',
    'স্নাতক (সম্মান)',
    'স্নাতকোত্তর / কামিল',
    'ছাত্র/ছাত্রী'
  ];
  const PORTAL_HEALTH_OPTIONS = ['কর্মক্ষম', 'আংশিক কর্মক্ষম', 'সম্পূর্ণ অক্ষম', 'প্রতিবন্ধী'];
  let activeGps = null;
  let camStream = null;
  let camTarget = 'applicant';
  let activeQueueFilter = 'all';
  let activeQueuePage = 1;
  let activeQueuePageSize = 25;
  let activeQueueSearch = '';
  let activeQueueDateFilter = '';
  let queuePaginationMeta = { page: 1, limit: 25, totalItems: 0, totalPages: 1, hasPrev: false, hasNext: false };
  let queueSummaryMeta = null;
  let queueItemsCache = [];
  let dupCheckTimer = null;
  let draftSaveTimer = null;
  let autoDraftCloudTimer = null;
  let isAutoDraftSyncing = false;
  let lastCloudDraftSignature = '';
  let lastCloudDraftSyncedAtMs = 0;
  let autoDraftTempAppId = '';
  let customizedStepsSet = new Set(['step8_eligibility']);
  let isHydratingForm = false;
  let isSubmitting = false;
  let isFlushingOutbox = false;
  let isLoadingQueue = false;
  let queueLoadSeq = 0;

  const CLONE_PEER_ID = (() => {
    try {
      let pid = localStorage.getItem('fc_oa_peer_id');
      if (!pid || !/^oa_[A-Za-z0-9_]+$/.test(pid)) {
        pid = `oa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        localStorage.setItem('fc_oa_peer_id', pid);
      }
      return pid;
    } catch (_) {
      return `oa_${Math.random().toString(36).slice(2, 9)}`;
    }
  })();
  const cloneBroadcastChan = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('fc_realtime_sync_v1') : null;
  let cloneEventSource = null;
  let cloneEventSourceRoom = '';
  let cloneSseUseEdgeFallback = false;
  let cloneSseLastAtMs = 0;
  let cloneSseReconnectTimer = null;
  let cloneLastMsgTs = 0;
  let cloneLastAppsVer = 0;
  let cloneLastCollectorsVer = 0;
  let cloneBlockedCollectors = [];
  let cloneQueueRefreshDebounce = null;
  let lastNotifiedFixSig = '';
  let lastNotifiedSubmittedId = '';

  let cloneApiAuthBlockedRoom = '';
  let cloneApiQuotaBackoffUntilMs = 0;
  let cloneSseConsecutiveErrors = 0;

  function resetCloneApiCircuitBreaker() {
    cloneApiAuthBlockedRoom = '';
    cloneApiQuotaBackoffUntilMs = 0;
    cloneSseConsecutiveErrors = 0;
  }

  function isCloneApiPausedForRoom(room, force = false) {
    if (force) return false;
    const norm = normalizeRoomCode(room || $('oaRoomCode')?.value || 'FC-101');
    if (cloneApiAuthBlockedRoom && cloneApiAuthBlockedRoom === norm) return true;
    if (Date.now() < cloneApiQuotaBackoffUntilMs) return true;
    const host = window.location.hostname || '';
    const isLocal = host === 'localhost' || host === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
    if (!isLocal && !getDeviceSession(norm)) return true;
    return false;
  }

  function emitCloneBroadcast(type, extra = {}) {
    try {
      if (cloneBroadcastChan) {
        cloneBroadcastChan.postMessage({
          type,
          room: normalizeRoomCode($('oaRoomCode')?.value || 'FC-101'),
          senderId: CLONE_PEER_ID,
          ts: Date.now(),
          ...extra
        });
      }
    } catch (_) {}
  }

  function scheduleCloneQueueRefresh(delayMs = 80) {
    if (cloneQueueRefreshDebounce) return;
    cloneQueueRefreshDebounce = setTimeout(() => {
      cloneQueueRefreshDebounce = null;
      loadQueueList(true).catch(() => {});
    }, delayMs);
  }
  let justSubmittedForm = false;
  let activeAppOriginalMeta = null;
  let activeDraftScope = null;
  let activeDraftSessionId = '';
  let activeDraftDirty = false;
  let isUntouchedBootDraft = false;
  let hasUnsavedFormEdits = false;
  let cloneSurveyTimer = null;
  let cloneSurveyTicker = null;
  let cloneTimerSyncChain = Promise.resolve();

  const $ = (id) => document.getElementById(id);

  let oaToastTimer = null;
  function showOaToast(msg, type = 'info') {
    const t = $('oaToast');
    if (!t) return;
    t.textContent = msg;
    t.className = `oa-toast show ${type === 'err' ? 'err' : (type === 'ok' ? 'ok' : (type === 'warn' ? 'warn' : ''))}`;
    clearTimeout(oaToastTimer);
    oaToastTimer = setTimeout(() => { t.classList.remove('show'); }, 3400);
  }

  function makeCloneSessionId(prefix) {
    const random = window.crypto?.randomUUID?.().replace(/-/g, '')
      || Math.random().toString(36).slice(2, 12);
    return `${prefix}_${Date.now().toString(36)}_${random}`;
  }

  function getCloneDraftScope(roomCode = $('oaRoomCode')?.value, collectorName = $('oaCollectorName')?.value) {
    return {
      roomCode: normalizeRoomCode(roomCode || localStorage.getItem(STORAGE_KEYS.room) || 'FC-101'),
      collectorName: String(collectorName || localStorage.getItem(STORAGE_KEYS.collector) || 'সজীব').trim().slice(0, 40) || 'সজীব'
    };
  }

  function encodeCloneDraftScope(scope) {
    return `${encodeURIComponent(scope.roomCode)}:${encodeURIComponent(scope.collectorName.toLocaleLowerCase())}`;
  }

  function getCloneDraftStorageKey(scope, sessionId) {
    return `${STORAGE_KEYS.draftPrefix}:${encodeCloneDraftScope(scope)}:${encodeURIComponent(sessionId)}`;
  }

  function getCloneDraftPointerKey(scope) {
    return `${STORAGE_KEYS.draftPointerPrefix}:${encodeCloneDraftScope(scope)}`;
  }

  function getCloneDraftIdbKey(scope, sessionId) {
    return `oa_active_draft_v2:${encodeCloneDraftScope(scope)}:${encodeURIComponent(sessionId)}`;
  }

  function getCloneSurveyTimerStorageKey(scope, sessionId) {
    return `${STORAGE_KEYS.surveyTimerPrefix}:${encodeCloneDraftScope(scope)}:${encodeURIComponent(sessionId)}`;
  }

  function ensureCloneDraftSession(scope = null, sessionId = '') {
    if (scope) activeDraftScope = getCloneDraftScope(scope.roomCode, scope.collectorName);
    if (!activeDraftScope) activeDraftScope = getCloneDraftScope();
    if (sessionId) activeDraftSessionId = String(sessionId);
    if (!activeDraftSessionId) activeDraftSessionId = makeCloneSessionId('oa');
    return { ...activeDraftScope, sessionId: activeDraftSessionId };
  }

  function formatCloneSurveyClock(totalSec = 0) {
    const sec = Math.max(0, Math.round(Number(totalSec) || 0));
    const pad = (n) => toBnDigits(String(n).padStart(2, '0'));
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
  }

  function getCloneSurveyElapsedSec(state = cloneSurveyTimer, nowMs = Date.now()) {
    if (!state?.startedAtMs) return 0;
    const end = state.status === 'ended' ? Number(state.endedAtMs || nowMs) : nowMs;
    return Math.max(0, Math.round((end - Number(state.startedAtMs)) / 1000));
  }

  function renderCloneSurveyStatus() {
    const status = $('oaSurveyStatus');
    const clock = $('oaSurveyClock');
    if (!status || !clock) return;
    const timer = cloneSurveyTimer;
    clock.textContent = formatCloneSurveyClock(getCloneSurveyElapsedSec(timer));
    if (!timer) {
      status.textContent = '⏱️ সার্ভে শুরু হয়নি';
      status.className = '';
    } else if (timer.status === 'running') {
      status.textContent = '🟢 সার্ভে চলছে';
      status.className = 'survey-running';
    } else {
      status.textContent = '✅ সার্ভে সম্পন্ন';
      status.className = 'survey-ended';
    }
  }

  function stopCloneSurveyTicker() {
    if (cloneSurveyTicker) clearInterval(cloneSurveyTicker);
    cloneSurveyTicker = null;
  }

  function activateCloneSurveyTimer(scope, sessionId) {
    stopCloneSurveyTicker();
    cloneSurveyTimer = null;
    if (!scope || !sessionId) {
      renderCloneSurveyStatus();
      return;
    }
    try {
      const saved = JSON.parse(localStorage.getItem(getCloneSurveyTimerStorageKey(scope, sessionId)) || 'null');
      if (saved && saved.sessionId === sessionId) cloneSurveyTimer = saved;
    } catch (error) {
      updateDraftSaveStatus('error', `টাইমারের অবস্থা পড়া যায়নি: ${error.message}`);
    }
    renderCloneSurveyStatus();
    if (cloneSurveyTimer?.status === 'running') {
      cloneSurveyTicker = setInterval(renderCloneSurveyStatus, 1000);
    }
  }

  function saveCloneSurveyTimer(state) {
    const key = getCloneSurveyTimerStorageKey(state, state.sessionId);
    try {
      localStorage.setItem(key, JSON.stringify(state));
      cloneSurveyTimer = state;
      renderCloneSurveyStatus();
      return true;
    } catch (error) {
      updateDraftSaveStatus('error', `সার্ভে টাইমার সেভ হয়নি: ${error.message}`);
      return false;
    }
  }

  function updateDraftSaveStatus(state, detail = '') {
    const el = $('oaDraftSaveStatus');
    if (!el) return;
    el.className = state === 'error'
      ? 'save-error'
      : ((state === 'saving' || state === 'cloud_saving') ? 'save-pending' : '');
    if (state === 'saving') el.textContent = '⏳ অটো-সেভ হচ্ছে…';
    else if (state === 'cloud_saving') el.textContent = '☁️ ড্রাফট ক্লাউডে সেভ হচ্ছে…';
    else if (state === 'error') el.textContent = `⚠️ ${detail || 'ড্রাফট সেভ হয়নি'}`;
    else if (state === 'deleted') el.textContent = '🗑️ ড্রাফট মুছে ফেলা হয়েছে';
    else if (state === 'cloud_saved') {
      const at = new Date(Number(detail) || Date.now()).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
      el.textContent = `☁️ অটো-ড্রাফট সিঙ্ক ${at}`;
    } else if (state === 'offline_saved') {
      const at = new Date(Number(detail) || Date.now()).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
      el.textContent = `📴 ডিভাইসে সেভ ${at} (অফলাইন)`;
    } else if (state === 'saved') {
      const at = new Date(Number(detail) || Date.now()).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
      el.textContent = `✅ ডিভাইসে সেভ ${at}`;
    } else el.textContent = 'অটো-সেভ চালু';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeDigits(str) {
    const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    return String(str || '').replace(/[০-৯]/g, (d) => {
      const idx = bn.indexOf(d);
      return idx !== -1 ? String(idx) : d;
    });
  }

  function normalizeBn(str) {
    if (!str) return '';
    let s = String(str)
      .normalize('NFC')
      .replace(/\u09A1\u09BC/g, '\u09DC')
      .replace(/\u09A2\u09BC/g, '\u09DD')
      .replace(/\u09AF\u09BC/g, '\u09DF')
      .replace(/[\u200B-\u200D\uFEFF]/g, '');
    for (let _p = 0; _p < 3; _p++) {
      const _next = s.replace(/(^|[\s(\["'‘“\-–—/:;,।\u0985-\u0994\u09BE-\u09CC\u09D7\u0981-\u0983\u09CE0-9০-৯])([\u09BF\u09C7\u09C8])([\u0995-\u09B9\u09DC-\u09DF](?:\u09CD[\u0995-\u09B9\u09DC-\u09DF])*)/g, '$1$3$2');
      if (_next === s) break;
      s = _next;
    }
    return s
      .replace(/\u09C7\u09BE/g, '\u09CB')
      .replace(/\u09C7\u09D7/g, '\u09CC')
      .replace(/\u0985\u09BE/g, '\u0986')
      .replace(/(^|\s)(মোছা|মোসা|মো|আ)\s*[:.](?=\s|[\u0980-\u09FF]|$)/g, '$1$2ঃ')
      .replace(/(^|\s)(মোছা|মোসা)ং(?=[\s.:\u0980-\u09FF]|$)/g, '$1$2ঃ')
      .replace(/(^|\s)মোং(?=[\s.:]|$)/g, '$1মোঃ')
      .replace(/(^|\s)(মোছা|মোসা|মো|আ)ঃ(?=[\u0980-\u09FF])/g, '$1$2ঃ ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function toBnDigits(str) {
    const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    return String(str ?? '').replace(/[0-9]/g, (d) => bn[Number(d)]);
  }

  function setSelectValueNormalized(el, val) {
    if (!el || val === undefined || val === null) return false;
    const raw = String(val);
    const opts = Array.from(el.options || []);
    const exact = opts.find((o) => o.value === raw);
    if (exact) {
      el.value = exact.value;
      return true;
    }
    const target = normalizeBn(raw);
    if (!target) return false;
    const normMatch = opts.find((o) => normalizeBn(o.value) === target || normalizeBn(o.textContent) === target);
    if (normMatch) {
      el.value = normMatch.value;
      return true;
    }
    return false;
  }

  function isValidCalendarDate(y, m, d) {
    const yy = Number(y);
    const mm = Number(m);
    const dd = Number(d);
    if (!Number.isInteger(yy) || !Number.isInteger(mm) || !Number.isInteger(dd)) return false;
    if (yy < 1900 || yy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return false;
    const dt = new Date(Date.UTC(yy, mm - 1, dd));
    return dt.getUTCFullYear() === yy && (dt.getUTCMonth() + 1) === mm && dt.getUTCDate() === dd;
  }

  function standardizeDate(raw) {
    let s = normalizeDigits(raw || '')
      .normalize('NFC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/^(?:তারিখ|জন্ম\s*তারিখ|date\s*of\s*birth|date|dob)\s*[:\-–]?\s*/i, '')
      .replace(/(\d{1,2})\s*(?:ইং|ই|শে|লা|রা|ঠা|st|nd|rd|th)(?=[\s,./\-\u0980-\u09FF])/gi, '$1 ')
      .replace(/[,]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s) return '';
    const formatIfValid = (y, m, d) => {
      const mm = String(m).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      return isValidCalendarDate(y, mm, dd) ? `${y}-${mm}-${dd}` : '';
    };
    const enMonths = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
    let em = s.match(/(?:^|\s)(\d{1,2})[\s\-,./]+([A-Za-z]{3,})\.?[\s\-,./]+(\d{4})(?:\b|$)/i);
    if (em) {
      const mm = enMonths[em[2].toLowerCase().slice(0, 3)];
      if (mm) return formatIfValid(em[3], mm, em[1]);
    }
    em = s.match(/(?:^|\s)([A-Za-z]{3,})\.?[\s\-,./]+(\d{1,2})[\s\-,./]+(\d{4})(?:\b|$)/i);
    if (em) {
      const mm = enMonths[em[1].toLowerCase().slice(0, 3)];
      if (mm) return formatIfValid(em[3], mm, em[2]);
    }
    const bnMonths = [
      ['জানু', '01'], ['ফেব', '02'], ['মার', '03'], ['এপ্রি', '04'],
      ['মে', '05'], ['জুন', '06'], ['জুল', '07'], ['আগ', '08'],
      ['সেপ', '09'], ['অক্ট', '10'], ['অক', '10'], ['নভ', '11'], ['ডিস', '12']
    ];
    const bm = s.match(/(?:^|\s)(\d{1,2})[\s\-,/.]+([\u0980-\u09FF]+)[\s\-,/.]+(\d{4})(?:\b|$)/);
    if (bm) {
      const hit = bnMonths.find(([pfx]) => bm[2].startsWith(pfx));
      if (hit) return formatIfValid(bm[3], hit[1], bm[1]);
    }
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) return formatIfValid(m[1], m[2], m[3]);
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) return formatIfValid(m[3], m[2], m[1]);
    return '';
  }

  function canonicalizeDocNumber(rawNum, dob, docType = 'nid') {
    let digits = normalizeDigits(rawNum || '').replace(/[^0-9]/g, '');
    if (!digits) return '';
    if (docType !== 'birth_certificate' && digits.length === 13) {
      const stdDob = standardizeDate(dob || '');
      const ym = stdDob.match(/^(\d{4})-/) || stdDob.match(/(\d{4})$/);
      if (ym) {
        digits = ym[1] + digits;
      }
    }
    return digits.slice(0, 20);
  }

  function normalizeMobile(raw) {
    let d = normalizeDigits(raw || '').replace(/[^0-9]/g, '');
    if (d.startsWith('8801') && d.length >= 13) d = d.slice(2);
    else if (d.length === 10 && /^1[3-9]\d{8}$/.test(d)) d = '0' + d;
    return d;
  }

  function computeAgeFromDob(dobStr) {
    const std = standardizeDate(dobStr);
    const m = std.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    let age = now.getFullYear() - d.getFullYear();
    const md = now.getMonth() - d.getMonth();
    if (md < 0 || (md === 0 && now.getDate() < d.getDate())) age--;
    return age >= 0 && age <= 125 ? String(age) : '';
  }

  function encodePlusCode(lat, lng) {
    try {
      if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return '';
      if (Number(lat) === 0 && Number(lng) === 0) return '';
      const CODE_ALPHABET = '23456789CFGHJMPQRVWX';
      const latitude = Math.min(89.999999, Math.max(-90, Number(lat))) + 90;
      const longitude = Math.min(179.999999, Math.max(-180, Number(lng))) + 180;
      let code = '';
      let latVal = latitude;
      let lngVal = longitude;
      for (let i = 0; i < 4; i++) {
        code += CODE_ALPHABET.charAt(Math.min(19, Math.floor(latVal / 20))) + CODE_ALPHABET.charAt(Math.min(19, Math.floor(lngVal / 20)));
        latVal = (latVal % 20) * 20;
        lngVal = (lngVal % 20) * 20;
        if (i === 3) code += '+';
      }
      code += CODE_ALPHABET.charAt(Math.min(19, Math.floor(latVal / 20))) + CODE_ALPHABET.charAt(Math.min(19, Math.floor(lngVal / 20)));
      return code;
    } catch (_) {
      return '';
    }
  }

  function formatGpsDisplayText(gps) {
    if (!gps || !Number.isFinite(Number(gps.lat)) || !Number.isFinite(Number(gps.lng))) return '';
    const plus = gps.plusCode || encodePlusCode(gps.lat, gps.lng);
    const accStr = gps.accuracy ? ` (±${gps.accuracy}m)` : '';
    return `${gps.lat}, ${gps.lng}${accStr}${plus ? ` • ${plus}` : ''}`;
  }

  function buildSmartStep11Note() {
    const allMembers = typeof getHouseholdWithSelfMembers === 'function' ? getHouseholdWithSelfMembers() : membersList;
    const total = $('s5Total')?.value || String(allMembers.length || 1);
    const studentCnt = allMembers.filter((m) => m.isStudent === 'হ্যাঁ' || /শিক্ষার্থী|ছাত্র|student/i.test(`${m.education || ''} ${m.occupation || ''}`)).length;
    const specialCnt = allMembers.filter((m) => m.disability === 'হ্যাঁ' || Number(m.age || 0) >= 60).length;
    const village = $('s4Village')?.value.trim() || '';
    const ward = $('s4Ward')?.value.trim() || '';
    const mobile = normalizeMobile($('s2Mobile')?.value || '');
    const accType = $('s6AccountType')?.value || '';
    const bankName = $('s6BankName')?.value.trim() || '';
    const branchName = $('s6Branch')?.value.trim() || '';

    const parts = [`সদস্য ${toBnDigits(total)} জন`];
    if (studentCnt > 0) parts.push(`শিক্ষার্থী ${toBnDigits(studentCnt)} জন`);
    if (specialCnt > 0) parts.push(`প্রবীণ/বিশেষ চাহিদা ${toBnDigits(specialCnt)} জন`);
    if (mobile) parts.push(`মোবাইল ${mobile}`);
    if (village) {
      const wardNorm = typeof normalizeBn === 'function' ? normalizeBn(ward) : String(ward || '').trim();
      const hasWardWord = wardNorm.startsWith('ওয়ার্ড') || wardNorm.startsWith('ওয়ার্ড') || /^ward(?:\s|$)/i.test(ward);
      const wardLabel = ward ? (hasWardWord ? ward : `ওয়ার্ড ${ward}`) : '';
      parts.push(`${village}${wardLabel ? ` (${wardLabel})` : ''}`);
    }
    if (bankName) {
      const bankLabel = (accType === 'ব্যাংক অ্যাকাউন্ট' || accType === 'ব্যাংক হিসাব')
        ? `${bankName}${branchName ? ` (${branchName})` : ''}`
        : bankName;
      parts.push(bankLabel);
    }
    if (activeGps && Number.isFinite(Number(activeGps.lat)) && Number.isFinite(Number(activeGps.lng))) {
      const plus = activeGps.plusCode || encodePlusCode(activeGps.lat, activeGps.lng);
      parts.push(`GPS: ${activeGps.lat}, ${activeGps.lng}${plus ? ` (${plus})` : ''}`);
    }
    return parts.join(' • ');
  }

  function simpleBnToEnUpper(bnText) {
    const wordMap = {
      'মোঃ': 'MD.', 'মো:': 'MD.', 'মো.': 'MD.', 'মোং': 'MD.', 'মোহাম্মদ': 'MOHAMMAD', 'মোহাম্মাদ': 'MOHAMMAD', 'মুহাম্মদ': 'MUHAMMAD', 'মুহাম্মাদ': 'MUHAMMAD',
      'মোছাঃ': 'MST.', 'মোছা:': 'MST.', 'মোছা.': 'MST.', 'মোছাং': 'MST.', 'মোসাম্মাৎ': 'MOSAMMAT', 'মোসাম্মৎ': 'MOSAMMAT', 'মোসাম্মত': 'MOSAMMAT',
      'মোসাঃ': 'MOSA.', 'মোসা:': 'MOSA.', 'মোসা.': 'MOSA.', 'মোসাং': 'MOSA.',
      'আঃ': 'ABDUL', 'আ:': 'ABDUL', 'আ.': 'ABDUL', 'মৃত': 'LATE', 'লেট': 'LATE', 'হাজী': 'HAJI', 'হাজি': 'HAJI', 'শ্রী': 'SRI', 'শ্রীমতী': 'SRIMOTI',
      'আব্দুল': 'ABDUL', 'আবদুল': 'ABDUL', 'আব্দুর': 'ABDUR', 'আবদুর': 'ABDUR', 'আব্দুস': 'ABDUS', 'আবুল': 'ABUL', 'আবু': 'ABU',
      'রহমান': 'RAHMAN', 'ইসলাম': 'ISLAM', 'খাতুন': 'KHATUN', 'বেগম': 'BEGUM', 'আক্তার': 'AKTER', 'আখতার': 'AKHTAR', 'সুলতানা': 'SULTANA',
      'হোসেন': 'HOSSAIN', 'হোসাইন': 'HOSSAIN', 'আহমেদ': 'AHMED', 'আহম্মেদ': 'AHMED', 'আহমদ': 'AHMED', 'আলী': 'ALI', 'আলি': 'ALI',
      'শেখ': 'SHEIKH', 'মিয়া': 'MIA', 'মিয়া': 'MIA', 'বিবি': 'BIBI', 'হক': 'HAQUE', 'খান': 'KHAN', 'উদ্দিন': 'UDDIN', 'উদ্দীন': 'UDDIN',
      'হাসান': 'HASAN', 'হাছান': 'HASAN', 'রহিম': 'RAHIM', 'করিম': 'KARIM', 'সালাম': 'SALAM', 'কামাল': 'KAMAL', 'জামাল': 'JAMAL',
      'আলম': 'ALAM', 'নজরুল': 'NAZRUL', 'রফিক': 'RAFIQ', 'রফিকুল': 'RAFIQUL', 'শফিক': 'SHAFIQ', 'শফিকুল': 'SHAFIQUL',
      'সুমন': 'SUMON', 'সুজন': 'SUJAN', 'মামুন': 'MAMUN', 'রাসেল': 'RASEL', 'সজীব': 'SAJIB', 'সজিব': 'SAJIB', 'আরিফ': 'ARIF', 'আরিফুল': 'ARIFUL',
      'জাহিদ': 'ZAHID', 'জাহিদুল': 'ZAHIDUL', 'নাজমুল': 'NAZMUL', 'কামরুল': 'KAMRUL', 'সাইফুল': 'SAIFUL', 'মনির': 'MONIR', 'মনিরুল': 'MONIRUL',
      'নূর': 'NUR', 'নুর': 'NUR', 'নূরুল': 'NURUL', 'শহীদ': 'SHAHID', 'শহিদ': 'SHAHID', 'মাহমুদ': 'MAHMUD', 'ইমরান': 'IMRAN', 'ফয়সাল': 'FAISAL',
      'ফাতেমা': 'FATEMA', 'আয়েশা': 'AYESHA', 'আয়েশা': 'AYESHA', 'খাদিজা': 'KHADIJA', 'মরিয়ম': 'MARIYAM', 'মরিয়ম': 'MARIYAM',
      'সুমাইয়া': 'SUMAIYA', 'সুমাইয়া': 'SUMAIYA', 'তাসনিম': 'TASNIM', 'নুসরাত': 'NUSRAT', 'শারমিন': 'SHARMIN', 'ফারজানা': 'FARZANA',
      'তানিয়া': 'TANIA', 'তানিয়া': 'TANIA', 'সালমা': 'SALMA', 'হালিমা': 'HALIMA', 'সখিনা': 'SAKHINA', 'সকিনা': 'SAKINA', 'জাহানারা': 'JAHANARA',
      'আনোয়ারা': 'ANOWARA', 'আনোয়ারা': 'ANOWARA', 'মনোয়ারা': 'MONOWARA', 'মনোয়ারা': 'MONOWARA', 'রেহানা': 'REHANA', 'রাবেয়া': 'RABEYA', 'রাবেয়া': 'RABEYA',
      'সাহা': 'SAHA', 'দাস': 'DAS', 'দাশ': 'DAS', 'পাল': 'PAL', 'রায়': 'ROY', 'রায়': 'ROY', 'সরকার': 'SARKAR', 'মন্ডল': 'MONDAL', 'মণ্ডল': 'MONDAL',
      'বিশ্বাস': 'BISWAS', 'চৌধুরী': 'CHOWDHURY', 'ভূঁইয়া': 'BHUIYAN', 'ভুইয়া': 'BHUIYAN', 'শিকদার': 'SHIKDER', 'মোল্লা': 'MOLLA', 'রানী': 'RANI', 'রাণী': 'RANI', 'দেবী': 'DEVI'
    };
    const raw = normalizeBn(bnText || '');
    if (!raw) return '';
    if (!/[\u0980-\u09FF]/.test(raw)) return raw.toUpperCase();
    const vowels = { 'অ': 'O', 'আ': 'A', 'ই': 'I', 'ঈ': 'I', 'উ': 'U', 'ঊ': 'U', 'ঋ': 'RI', 'এ': 'E', 'ঐ': 'OI', 'ও': 'O', 'ঔ': 'OU' };
    const kars = { 'া': 'A', 'ি': 'I', 'ী': 'I', 'ু': 'U', 'ূ': 'U', 'ৃ': 'RI', 'ে': 'E', 'ৈ': 'OI', 'ো': 'O', 'ৌ': 'OU' };
    const cons = {
      'ক': 'K', 'খ': 'KH', 'গ': 'G', 'ঘ': 'GH', 'ঙ': 'NG', 'চ': 'CH', 'ছ': 'CHH', 'জ': 'J', 'ঝ': 'JH', 'ঞ': 'N',
      'ট': 'T', 'ঠ': 'TH', 'ড': 'D', 'ঢ': 'DH', 'ণ': 'N', 'ত': 'T', 'থ': 'TH', 'দ': 'D', 'ধ': 'DH', 'ন': 'N',
      'প': 'P', 'ফ': 'F', 'ব': 'B', 'ভ': 'BH', 'ম': 'M', 'য': 'J', 'র': 'R', 'ল': 'L', 'শ': 'SH', 'ষ': 'SH', 'স': 'S', 'হ': 'H',
      'ড়': 'R', 'ঢ়': 'RH', 'য়': 'Y'
    };
    const codas = { 'ৎ': 'T', 'ং': 'NG', 'ঃ': 'H', 'ঁ': '' };
    const oDefaultCons = new Set(['ব', 'ম', 'ন', 'ল', 'হ', 'স', 'প', 'য', 'র']);
    return raw.split(/\s+/).map((w) => {
      if (wordMap[w]) return wordMap[w];
      const chars = Array.from(w);
      let out = '';
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const next = chars[i + 1] || '';
        const prev = chars[i - 1] || '';
        if (vowels[ch] !== undefined) { out += vowels[ch]; continue; }
        if (kars[ch] !== undefined) { out += kars[ch]; continue; }
        if (codas[ch] !== undefined) { out += codas[ch]; continue; }
        if (ch === '্') continue;
        if (cons[ch] !== undefined) {
          if (ch === 'য' && prev === '্') {
            out += kars[next] ? '' : 'Y';
            continue;
          }
          if (ch === 'ব' && prev === '্') {
            out += 'W';
            continue;
          }
          out += cons[ch];
          const hasExplicitVowelOrJoin = Boolean(kars[next] !== undefined || next === '্' || codas[next] !== undefined);
          if (!hasExplicitVowelOrJoin) {
            const atWordEnd = i === chars.length - 1;
            const beforeWordEndCons = i === chars.length - 2 && cons[next] !== undefined;
            if (!atWordEnd && !beforeWordEndCons) {
              out += 'A';
            } else if (beforeWordEndCons) {
              out += oDefaultCons.has(ch) ? 'O' : 'A';
            }
          }
          continue;
        }
        out += ch;
      }
      return out.toUpperCase();
    }).join(' ').replace(/\s+/g, ' ').trim();
  }

  async function apiFetchJson(pathAndQuery, options = {}) {
    const urls = [];
    if (!IS_STATIC_HOST) urls.push(`${API_ORIGIN}${pathAndQuery}`);
    if (!urls.includes(`${EDGE_API_FALLBACK}${pathAndQuery}`)) urls.push(`${EDGE_API_FALLBACK}${pathAndQuery}`);
    const isOcrCall = /\/api\/(?:ocr|extract)-nid/i.test(String(pathAndQuery));
    const timeoutMs = Number(options.timeoutMs || (isOcrCall ? 45000 : 18000));
    const mergedHeaders = { ...(options.headers || {}) };
    const requestRoom = normalizeRoomCode(
      mergedHeaders['x-fc-room']
      || $('oaRoomCode')?.value
      || localStorage.getItem(STORAGE_KEYS.room)
      || 'FC-101'
    );
    mergedHeaders['x-fc-room'] = requestRoom;
    const deviceSession = getDeviceSession(requestRoom);
    if (deviceSession && !mergedHeaders['x-device-session']) {
      mergedHeaders['x-device-session'] = deviceSession.token;
    }
    let lastErr = null;
    const maxTransientAttempts = isOcrCall ? 1 : 2;
    for (let attempt = 0; attempt < maxTransientAttempts; attempt++) {
      for (let i = 0; i < urls.length; i++) {
        const u = urls[i];
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
          const res = await fetch(u, { cache: 'no-store', ...options, headers: mergedHeaders, ...(ctrl ? { signal: ctrl.signal } : {}) });
          const json = await res.json().catch(() => null);
          const isTransient5xx = res.status === 502 || res.status === 503 || res.status === 504;
          if (isTransient5xx && !isOcrCall && attempt < maxTransientAttempts - 1) {
            lastErr = new Error(json?.error || `HTTP ${res.status}`);
            continue;
          }
          if (res.status === 401 || res.status === 403) {
            cloneApiAuthBlockedRoom = requestRoom;
            setApiConnectionStatus('warn', `🔒 ${requestRoom} রুমে API অনুমতি নেই। সেটিংসে সঠিক রুম কোড ও অ্যাক্সেস টোকেন দিন, তারপর “এই ডিভাইস সংযোগ করুন” চাপুন।`);
          } else if (res.status === 405 || (res.ok && !json)) {
            cloneApiQuotaBackoffUntilMs = Date.now() + 90000;
            setApiConnectionStatus('err', '⚠️ সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে বা API সাময়িকভাবে বন্ধ আছে (HTTP 405)। ভোর ৬:০০ টায় কোটা রিসেট হবে।');
          } else if (res.status === 429) {
            cloneApiQuotaBackoffUntilMs = Date.now() + 60000;
            setApiConnectionStatus('warn', `⏳ অতিরিক্ত অনুরোধ (429)${json?.error ? `: ${json.error}` : ' — কিছুক্ষণ পরে চেষ্টা করুন।'}`);
          } else if (res.status >= 500) {
            setApiConnectionStatus('err', `⚠️ সার্ভার ত্রুটি (${res.status})${json?.error ? `: ${json.error}` : ''}`);
          } else if (res.ok) {
            cloneApiAuthBlockedRoom = '';
            if (deviceSession) {
              setApiConnectionStatus('ok', `✅ ${requestRoom} রুমের সার্ভারে সংযুক্ত।`);
            } else {
              setApiConnectionStatus('ok', '');
            }
          }
          if (json && (res.status !== 404 || i === urls.length - 1)) {
            if (res.status >= 500 && i < urls.length - 1) {
              lastErr = new Error(json?.error || `HTTP ${res.status}`);
              continue;
            }
            return { ok: res.ok, status: res.status, json };
          }
          if (i === urls.length - 1) return { ok: res.ok, status: res.status, json };
        } catch (e) {
          const isAbort = Boolean(e && e.name === 'AbortError');
          lastErr = isAbort ? new Error('নেটওয়ার্ক টাইমআউট হয়েছে') : e;
          // Avoid retrying non-idempotent OCR POST after a timeout (prevents double billing)
          if (isOcrCall && isAbort) break;
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      if (isOcrCall || attempt >= maxTransientAttempts - 1) break;
      await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 250)));
    }
    if (lastErr) setApiConnectionStatus('err', `⚠️ সার্ভারের সাথে সংযোগ হয়নি: ${lastErr.message}`);
    throw lastErr || new Error('সার্ভারের সাথে সংযোগ হয়নি');
  }

  function cloneSurveyTimerPayload(state) {
    const elapsedSec = getCloneSurveyElapsedSec(state, state.endedAtMs || Date.now());
    return {
      sessionId: state.sessionId,
      roomCode: state.roomCode,
      collectorName: state.collectorName,
      familyId: state.docId || '',
      docId: state.docId || '',
      applicantName: state.applicantName || '',
      docType: state.docType || '',
      source: 'clone_app',
      status: state.status,
      surveyStatus: state.status === 'ended' ? 'COMPLETED' : 'IN_PROGRESS',
      startReason: state.startReason || 'first_interaction',
      endReason: state.endReason || 'survey_ended',
      startedAtMs: state.startedAtMs,
      endedAtMs: state.endedAtMs || state.startedAtMs,
      durationSec: elapsedSec,
      durationMs: elapsedSec * 1000,
      durationLabel: formatCloneSurveyClock(elapsedSec),
      skipDocPatch: true
    };
  }

  function updatePendingCloneTimer(payload, remove = false) {
    try {
      const current = JSON.parse(localStorage.getItem(STORAGE_KEYS.surveyTimerPending) || '[]');
      const pending = Array.isArray(current) ? current.filter((item) => item?.sessionId !== payload.sessionId) : [];
      if (!remove) pending.push(payload);
      localStorage.setItem(STORAGE_KEYS.surveyTimerPending, JSON.stringify(pending.slice(-30)));
    } catch (error) {
      updateDraftSaveStatus('error', `টাইমার সিঙ্ক কিউ সেভ হয়নি: ${error.message}`);
    }
  }

  function syncCloneSurveyTimerState(state) {
    const payload = cloneSurveyTimerPayload(state);
    updatePendingCloneTimer(payload);
    cloneTimerSyncChain = cloneTimerSyncChain.catch(() => false).then(async () => {
      if (navigator.onLine === false) return false;
      try {
        const result = await apiFetchJson('/api/survey-timer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!result.ok || !result.json?.success) throw new Error(result.json?.error || `HTTP ${result.status}`);
        updatePendingCloneTimer(payload, true);
        if (cloneSurveyTimer?.sessionId === payload.sessionId) {
          cloneSurveyTimer = { ...cloneSurveyTimer, syncedToDb: true };
          saveCloneSurveyTimer(cloneSurveyTimer);
        }
        return true;
      } catch (error) {
        if (cloneSurveyTimer?.sessionId === payload.sessionId) {
          cloneSurveyTimer = { ...cloneSurveyTimer, syncedToDb: false };
          saveCloneSurveyTimer(cloneSurveyTimer);
        }
        updateDraftSaveStatus('error', `টাইমার সার্ভারে সিঙ্ক হয়নি; অনলাইনে/রুমে সংযুক্ত হলে আবার চেষ্টা হবে: ${error.message}`);
        return false;
      }
    });
    return cloneTimerSyncChain;
  }

  async function flushPendingCloneSurveyTimers() {
    if (navigator.onLine === false) return;
    let pending = [];
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.surveyTimerPending) || '[]');
      pending = Array.isArray(raw) ? raw : [];
    } catch (error) {
      updateDraftSaveStatus('error', `টাইমার সিঙ্ক কিউ পড়া যায়নি: ${error.message}`);
      return;
    }
    const scope = getCloneDraftScope();
    for (const payload of pending) {
      if (normalizeRoomCode(payload?.roomCode || '') !== scope.roomCode
        || String(payload?.collectorName || '').trim().toLocaleLowerCase() !== scope.collectorName.toLocaleLowerCase()) continue;
      await syncCloneSurveyTimerState(payload);
    }
  }

  function ensureCloneSurveyStarted(startReason = 'first_interaction') {
    const session = ensureCloneDraftSession();
    if (cloneSurveyTimer?.sessionId === session.sessionId && cloneSurveyTimer.status === 'running') return cloneSurveyTimer;
    const timer = {
      sessionId: makeCloneSessionId('oa_survey'),
      roomCode: session.roomCode,
      collectorName: session.collectorName,
      docId: '',
      applicantName: '',
      docType: '',
      status: 'running',
      startedAtMs: Date.now(),
      endedAtMs: 0,
      startReason,
      endReason: '',
      syncedToDb: false
    };
    activeDraftSessionId = timer.sessionId;
    saveCloneSurveyTimer(timer);
    try {
      localStorage.setItem(getCloneDraftPointerKey(activeDraftScope), activeDraftSessionId);
    } catch (error) {
      updateDraftSaveStatus('error', `ড্রাফট সেশন সেভ হয়নি: ${error.message}`);
    }
    stopCloneSurveyTicker();
    cloneSurveyTicker = setInterval(renderCloneSurveyStatus, 1000);
    syncCloneSurveyTimerState(timer);
    return timer;
  }

  async function clearCloneDraftStorage(scope, sessionId, clearTimer = true) {
    if (!scope || !sessionId) return false;
    let cleared = true;
    try {
      localStorage.removeItem(getCloneDraftStorageKey(scope, sessionId));
      const pointerKey = getCloneDraftPointerKey(scope);
      if (localStorage.getItem(pointerKey) === sessionId) localStorage.removeItem(pointerKey);
      if (clearTimer) localStorage.removeItem(getCloneSurveyTimerStorageKey(scope, sessionId));
    } catch (error) {
      updateDraftSaveStatus('error', `ড্রাফট মুছতে সমস্যা হয়েছে: ${error.message}`);
      cleared = false;
    }
    if (!(await removeDraftIdb(scope, sessionId))) cleared = false;
    return cleared;
  }

  async function removeMatchingOutboxEntries({ appId = '', canonicalDoc = '', draftSessionId = '', draftOnly = true } = {}) {
    const cleanDoc = normalizeDigits(canonicalDoc || '').replace(/[^0-9]/g, '');
    const matches = (entry) => {
      if (!entry || typeof entry !== 'object') return false;
      if (draftOnly && entry.queue_status !== 'draft') return false;
      if (appId && (entry.app_id === appId || entry.appId === appId)) return true;
      if (draftSessionId && entry.draft_session_id === draftSessionId) return true;
      if (cleanDoc && entry.canonical_doc_number === cleanDoc) return true;
      return false;
    };
    try {
      const arr = getOutboxLocal();
      const filtered = arr.filter((it) => !matches(it));
      if (filtered.length !== arr.length) {
        localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify(filtered));
      }
    } catch (_) {}
    try {
      if (typeof listOutboxItemsIdb === 'function' && typeof removeOutboxItemIdb === 'function') {
        const rows = await listOutboxItemsIdb();
        for (const r of rows) {
          if (matches(r?.item)) await removeOutboxItemIdb(r.fid).catch(() => {});
        }
      }
    } catch (_) {}
    if (typeof updateOutboxBadge === 'function') await updateOutboxBadge().catch(() => {});
  }

  async function clearAllLocalDraftsForDevice() {
    let removed = 0;
    try {
      const keysToRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k === STORAGE_KEYS.draft || k.startsWith(`${STORAGE_KEYS.draftPrefix}:`) || k.startsWith(`${STORAGE_KEYS.draftPointerPrefix}:`)) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => {
        localStorage.removeItem(k);
        removed++;
      });
    } catch (_) {}
    try {
      const db = await openCloneOfflineIdb();
      if (db) {
        await new Promise((resolve) => {
          try {
            const tx = db.transaction('offline_backups', 'readwrite');
            const st = tx.objectStore('offline_backups');
            const req = st.getAll();
            req.onsuccess = () => {
              const rows = Array.isArray(req.result) ? req.result : [];
              rows.filter((r) => r && r.kind === 'clone_draft').forEach((r) => st.delete(r.fid));
            };
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
          } catch (_) { resolve(false); }
        });
      }
    } catch (_) {}
    await removeMatchingOutboxEntries({ appId: activeAppId, draftSessionId: activeDraftSessionId, draftOnly: true });
    if (!activeAppId || !activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft') {
      resetBlankForm({ preserveDraft: false });
    } else {
      activeDraftDirty = false;
    }
    updateDraftSaveStatus('deleted');
    renderStartDraftCard();
    syncActionButtonsForActiveApp();
    return removed;
  }

  function endCloneSurveyTimer(body, endReason = 'application_queued') {
    if (!cloneSurveyTimer || cloneSurveyTimer.status !== 'running') return false;
    const endedAtMs = Math.max(cloneSurveyTimer.startedAtMs, Date.now());
    const timer = {
      ...cloneSurveyTimer,
      status: 'ended',
      endedAtMs,
      docId: body?.canonical_doc_number || cloneSurveyTimer.docId || '',
      applicantName: body?.name_bn || cloneSurveyTimer.applicantName || '',
      docType: body?.doc_type || cloneSurveyTimer.docType || '',
      endReason,
      syncedToDb: false
    };
    const saved = saveCloneSurveyTimer(timer);
    stopCloneSurveyTicker();
    if (saved) syncCloneSurveyTimerState(timer);
    return saved;
  }

  function hydrateDevicePairingFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const qRoom = params.get('room');
      const qCollector = params.get('collector');
      const qEntryUser = params.get('entryUser');
      const qToken = params.get('token');
      let urlDirty = false;
      if (qRoom) localStorage.setItem(STORAGE_KEYS.room, normalizeRoomCode(qRoom));
      if (qCollector) localStorage.setItem(STORAGE_KEYS.collector, qCollector.trim());
      if (qEntryUser) localStorage.setItem('fc_oa_entry_user', qEntryUser.trim());
      if (qToken) {
        params.delete('token');
        urlDirty = true;
      }
      try { localStorage.removeItem(STORAGE_KEYS.collectorToken); } catch (_) {}

      let pairCode = '';
      const rawHash = String(window.location.hash || '').replace(/^#/, '');
      if (rawHash) {
        const hParams = new URLSearchParams(rawHash);
        const pcode = hParams.get('pair');
        if (pcode) { pairCode = pcode.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); urlDirty = true; }
        urlDirty = true;
      }
      if (urlDirty && window.history?.replaceState) {
        const cleanSearch = params.toString();
        window.history.replaceState(null, '', window.location.pathname + (cleanSearch ? `?${cleanSearch}` : ''));
      }
      if (pairCode) {
        apiFetchJson(`/api/pairing-code?code=${encodeURIComponent(pairCode)}`).then(({ ok, json }) => {
          if (!ok || !json?.success || !json.sessionToken) {
            if (typeof showOaToast === 'function') showOaToast(json?.error || 'পেয়ারিং কোড অবৈধ বা মেয়াদ শেষ।', 'warn');
            return;
          }
          const pairedRoom = normalizeRoomCode(json.room || 'FC-101');
          saveDeviceSession(pairedRoom, {
            token: json.sessionToken,
            room: pairedRoom,
            expiresAtMs: Number(json.expiresAtMs || 0)
          });
          localStorage.setItem(STORAGE_KEYS.room, pairedRoom);
          if ($('oaRoomCode')) $('oaRoomCode').value = pairedRoom;
          if (json.collectorName) {
            localStorage.setItem(STORAGE_KEYS.collector, json.collectorName.trim());
            if ($('oaCollectorName')) $('oaCollectorName').value = json.collectorName.trim();
          }
          if (!activeAppId && !activeDraftDirty) activeDraftScope = getCloneDraftScope(pairedRoom, json.collectorName || $('oaCollectorName')?.value);
          if (typeof updateStartRoomSummary === 'function') updateStartRoomSummary();
          showOaToast('✅ সীমিত-মেয়াদের ডিভাইস সেশন এই ব্রাউজারে যুক্ত হয়েছে!', 'ok');
          if ($('oaPairingHint')) $('oaPairingHint').textContent = '✅ এই ব্রাউজারে নির্দিষ্ট রুমের সেশন সংরক্ষিত হয়েছে; ৮ ঘণ্টা পর মেয়াদ শেষ হবে।';
          refreshCloneBlockedCollectors().then(() => loadQueueList(true));
          connectCloneEventStream(true);
        }).catch((error) => {
          showOaToast(`পেয়ারিং সেশন সেভ হয়নি: ${String(error?.message || error)}`, 'warn');
        });
      }
    } catch (_) {}
  }

  function buildDevicePairingUrl(opts = {}) {
    const origin = (window.location.origin && window.location.origin.startsWith('http'))
      ? window.location.origin
      : EDGE_API_FALLBACK;
    const base = `${origin}/online-application-family-card/`;
    const q = new URLSearchParams();
    const room = normalizeRoomCode(opts.room || $('oaRoomCode')?.value || 'FC-101');
    const collector = (opts.collectorName !== undefined ? opts.collectorName : ($('oaAssistantInviteName')?.value || $('oaCollectorName')?.value || '')).trim();
    if (room) q.set('room', room);
    if (collector) q.set('collector', collector);
    return `${base}?${q.toString()}`;
  }

  async function createShortLivedPairingUrl(opts = {}) {
    const origin = (window.location.origin && window.location.origin.startsWith('http'))
      ? window.location.origin
      : EDGE_API_FALLBACK;
    const base = `${origin}/online-application-family-card/`;
    const room = normalizeRoomCode(opts.room || $('oaRoomCode')?.value || 'FC-101');
    const collectorName = (opts.collectorName !== undefined ? opts.collectorName : ($('oaAssistantInviteName')?.value || $('oaCollectorName')?.value || '')).trim();
    const token = (opts.token !== undefined ? opts.token : ($('oaCollectorToken')?.value || localStorage.getItem(STORAGE_KEYS.collectorToken) || '')).trim();

    const q = new URLSearchParams();
    if (room) q.set('room', room);
    if (collectorName) q.set('collector', collectorName);
    const safeUrl = `${base}?${q.toString()}`;

    const hasPairingAuthorization = Boolean(token || getDeviceSession(room));
    if (!hasPairingAuthorization) {
      return { url: safeUrl, isShortLived: false, expiresAtMs: 0, warning: '' };
    }
    try {
      const headers = { 'Content-Type': 'application/json', 'x-fc-room': room };
      if (token) headers['x-collector-token'] = token;
      const { ok, json } = await apiFetchJson('/api/pairing-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({ room, collectorName })
      });
      if (ok && json?.success && json.code) {
        return {
          url: `${safeUrl}#pair=${encodeURIComponent(json.code)}`,
          isShortLived: true,
          code: json.code,
          expiresAtMs: Number(json.expiresAtMs || 0),
          warning: ''
        };
      }
      return {
        url: safeUrl,
        isShortLived: false,
        expiresAtMs: 0,
        warning: json?.error || 'সার্ভারে পেয়ারিং কোড তৈরি হয়নি — API কী ছাড়া নিরাপদ লিংক তৈরি হয়েছে।'
      };
    } catch (_) {
      return {
        url: safeUrl,
        isShortLived: false,
        expiresAtMs: 0,
        warning: 'সার্ভার সংযোগ না থাকায় API কী ছাড়া নিরাপদ রুম লিংক তৈরি হয়েছে।'
      };
    }
  }

  async function connectCurrentDevice() {
    const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
    const token = String($('oaCollectorToken')?.value || '').trim();
    const collectorName = String($('oaCollectorName')?.value || '').trim();
    const button = $('btnConnectThisDevice');
    if (!token) {
      setApiConnectionStatus('warn', '🔑 এই রুমের অ্যাক্সেস টোকেন দিন।');
      return false;
    }

    const sessionKey = `fc_device_session_v1:${room}`;
    const previousSession = localStorage.getItem(sessionKey);
    if (button) button.disabled = true;
    try {
      const createResult = await apiFetchJson('/api/pairing-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-fc-room': room, 'x-collector-token': token },
        body: JSON.stringify({ room, collectorName })
      });
      if (!createResult.ok || !createResult.json?.success || !createResult.json.code) {
        if (createResult.status === 405 || (createResult.ok && !createResult.json)) {
          throw new Error('সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে বা API সাময়িকভাবে বন্ধ আছে (HTTP 405)। ভোর ৬:০০ টায় কোটা রিসেট হবে।');
        }
        throw new Error(createResult.json?.error || `HTTP ${createResult.status || 'unknown'}`);
      }

      const pairResult = await apiFetchJson(`/api/pairing-code?code=${encodeURIComponent(createResult.json.code)}`, {
        headers: { 'x-fc-room': room }
      });
      const pairedRoom = normalizeRoomCode(pairResult.json?.room || '');
      const expiresAtMs = Number(pairResult.json?.expiresAtMs || 0);
      if (!pairResult.ok || !pairResult.json?.success || !pairResult.json.sessionToken || pairedRoom !== room || expiresAtMs <= Date.now()) {
        if (pairResult.status === 405 || (pairResult.ok && !pairResult.json)) {
          throw new Error('সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে বা API সাময়িকভাবে বন্ধ আছে (HTTP 405)।');
        }
        throw new Error(pairResult.json?.error || `HTTP ${pairResult.status || 'unknown'}`);
      }

      saveDeviceSession(pairedRoom, {
        token: pairResult.json.sessionToken,
        room: pairedRoom,
        expiresAtMs
      });
      if (typeof resetCloneApiCircuitBreaker === 'function') resetCloneApiCircuitBreaker();
      if (typeof flushPendingCloneSurveyTimers === 'function') flushPendingCloneSurveyTimers();
      localStorage.setItem(STORAGE_KEYS.room, pairedRoom);
      if (collectorName) localStorage.setItem(STORAGE_KEYS.collector, collectorName);
      $('oaCollectorToken').value = '';
      setApiConnectionStatus('ok', `✅ ${pairedRoom} রুমের সার্ভারে সংযুক্ত। এই ব্রাউজার সেশন ৮ ঘণ্টা বৈধ।`);
      if ($('oaPairingHint')) $('oaPairingHint').textContent = '✅ এই ডিভাইসটি নিরাপদ স্বল্পমেয়াদি সেশনে যুক্ত হয়েছে।';

      if (typeof refreshCloneBlockedCollectors === 'function') {
        Promise.resolve(refreshCloneBlockedCollectors()).catch(() => {
          setApiConnectionStatus('err', '⚠️ রুম সংযুক্ত হয়েছে, কিন্তু সহকারী তালিকা লোড করা যায়নি।');
        });
      }
      if (typeof loadQueueList === 'function') {
        Promise.resolve(loadQueueList(true)).catch(() => {
          setApiConnectionStatus('err', '⚠️ রুম সংযুক্ত হয়েছে, কিন্তু আবেদন কিউ লোড করা যায়নি।');
        });
      }
      if (typeof connectCloneEventStream === 'function') {
        Promise.resolve(connectCloneEventStream(true)).catch(() => {
          setApiConnectionStatus('warn', '⚠️ রুম সংযুক্ত হয়েছে; লাইভ আপডেট না এলে পোলিং চালু থাকবে।');
        });
      }
      return true;
    } catch (err) {
      if (previousSession) localStorage.setItem(sessionKey, previousSession);
      else localStorage.removeItem(sessionKey);
      const message = String(err?.message || err || 'connection_failed');
      setApiConnectionStatus('err', `❌ ${room} রুমে সংযোগ ব্যর্থ: ${message}`);
      if ($('oaPairingHint')) $('oaPairingHint').textContent = `❌ সংযোগ ব্যর্থ: ${message}`;
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  function makeCompactNidRef(dataUrl, maxBase64Chars = 160 * 1024) {
    if (!dataUrl || !String(dataUrl).startsWith('data:image/')) return Promise.resolve('');
    const hardCap = Math.min(Number(maxBase64Chars) || 160 * 1024, 380 * 1024);
    if (String(dataUrl).length <= hardCap) return Promise.resolve(String(dataUrl));
    return new Promise((resolve) => {
      const img = new Image();
      img.onerror = () => resolve('');
      img.onload = () => {
        try {
          let curMaxEdge = 900;
          let lastOut = '';
          for (let pass = 0; pass < 6; pass++) {
            const scale = Math.min(1, curMaxEdge / Math.max(img.width || 1, img.height || 1));
            const w = Math.max(64, Math.round(img.width * scale));
            const h = Math.max(64, Math.round(img.height * scale));
            const cv = document.createElement('canvas');
            cv.width = w;
            cv.height = h;
            const ctx = cv.getContext('2d');
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, w, h);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, w, h);
            for (const q of [0.72, 0.56, 0.42, 0.30, 0.20]) {
              const out = cv.toDataURL('image/jpeg', q);
              lastOut = out;
              if (out.length <= hardCap) return resolve(out);
            }
            curMaxEdge = Math.max(120, Math.round(curMaxEdge * 0.70));
          }
          resolve(lastOut.length <= hardCap ? lastOut : '');
        } catch (_) { resolve(''); }
      };
      img.src = dataUrl;
    });
  }

  function focusFieldAndExpandStep(el) {
    if (!el) return;
    const card = el.closest?.('.oa-step-card');
    if (card) {
      if (typeof window.__oaActivateStepCard === 'function') {
        window.__oaActivateStepCard(card);
      } else {
        card.classList.remove('collapsed');
        if (card.classList.contains('oa-hidden-auto')) {
          document.querySelector('.oa-wrap')?.classList.add('oa-show-all-defaults');
        }
      }
    }
    let cur = el.parentElement;
    while (cur) {
      if (cur.id === 's2AutoIdentityWrap' && cur.classList?.contains('is-collapsed')) {
        cur.classList.remove('is-collapsed', 'oa-hidden-auto');
        updateS2ScannedSummary();
      } else if (cur.classList?.contains('oa-hidden-auto')) {
        if (cur.id === 's2AutoIdentityWrap') {
          cur.classList.remove('oa-hidden-auto', 'is-collapsed');
          updateS2ScannedSummary();
        } else if (cur.classList.contains('oa-step-card') || cur.id === 's8AutoFieldsWrap') {
          document.querySelector('.oa-wrap')?.classList.add('oa-show-all-defaults');
        } else {
          cur.classList.remove('oa-hidden-auto');
        }
      }
      cur = cur.parentElement;
    }
    el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    setTimeout(() => { try { el.focus(); } catch (_) {} }, 120);
  }

  function isCloudAutoDraftEnabled() {
    try {
      return localStorage.getItem(STORAGE_KEYS.autoDraftCloud) !== '0';
    } catch (_) {
      return true;
    }
  }

  function computeAutoDraftSignature(body) {
    if (!body || typeof body !== 'object') return '';
    try {
      const m = body.media || {};
      const mediaSig = ['photoData', 'signatureData', 'houseData', 'nidFrontData'].map((k) => {
        const v = String(m[k] || '');
        return v ? `${v.length}:${v.slice(0, 20)}:${v.slice(-16)}` : '0';
      }).join('|');
      return `${JSON.stringify({
        doc: body.canonical_doc_number || '',
        dob: body.dob || '',
        name: body.name_bn || '',
        mobile: body.mobile_number || '',
        village: body.village || '',
        col: body.collector_name || '',
        room: body.room_code || '',
        lat: body.lat ?? null,
        lng: body.lng ?? null,
        payload: body.payload || {}
      })}#${mediaSig}`;
    } catch (_) {
      return `${Date.now()}`;
    }
  }

  function hasMeaningfulFormWork(body = null) {
    const b = body || (() => { try { return collectFormPayload(); } catch (_) { return null; } })();
    if (!b || typeof b !== 'object') return false;
    const p = b.payload || {};
    const s1 = p.step1 || {};
    const s2 = p.step2 || {};
    const s6 = p.step6 || {};
    const s7 = p.step7_nominee || {};
    const s11 = p.step11_notes || {};
    const canon = normalizeDigits(b.canonical_doc_number || b.canonicalDocNumber || s1.docNumber || '').replace(/[^0-9]/g, '');
    const rawDoc = String(s1.docNumber || $('s1DocNumber')?.value || '').trim();
    const dob = String(b.dob || s1.dob || $('s1Dob')?.value || '').trim();
    const nameBn = String(b.name_bn || b.applicantNameBn || s2.nameBn || '').trim();
    const nameEn = String(b.name_en || b.applicantNameEn || s2.nameEn || $('s2NameEn')?.value || '').trim();
    const mob = normalizeDigits(String(b.mobile_number || b.mobileNumber || s2.mobile || $('s2Mobile')?.value || '')).replace(/[^0-9]/g, '');
    const hasParentsOrSpouse = Boolean(
      String(s2.fatherBn || '').trim() || String(s2.fatherEn || '').trim()
      || String(s2.motherBn || '').trim() || String(s2.motherEn || '').trim()
      || String(s2.spouseBn || '').trim() || String(s2.spouseEn || '').trim()
    );
    const hasBankAcc = Boolean(String(s6.accountNumber || $('s6AccountNumber')?.value || '').trim());
    const hasNominee = Boolean(
      String(s7.nameBn || '').trim() || String(s7.docNumber || '').trim() || String(s7.mobile || '').trim()
    );
    const hasNotes = Boolean(String(s11.notes || $('s11Notes')?.value || '').trim());
    const memCount = Array.isArray(p.step9_members) ? p.step9_members.length : 0;
    const hasMedia = Boolean(b.media && Object.values(b.media).some(Boolean))
      || Boolean(activeMedia && Object.values(activeMedia).some(Boolean));
    const hasGps = Boolean(b.lat != null && b.lng != null)
      || Boolean(s11.gps && s11.gps.lat != null)
      || Boolean(activeGps);
    return Boolean(
      canon.length >= 1 || rawDoc.length >= 1 || dob || nameBn || nameEn || mob.length >= 1
      || hasParentsOrSpouse || hasBankAcc || hasNominee || hasNotes || memCount > 0 || hasMedia || hasGps
    );
  }

  function canCloudAutoSyncCurrentForm(body) {
    if (!body || typeof body !== 'object') return false;
    if (isHydratingForm || isSubmitting || !isCloudAutoDraftEnabled()) return false;
    if (isUntouchedBootDraft) return false;
    if (activeAppOriginalMeta && activeAppOriginalMeta.queueStatus && activeAppOriginalMeta.queueStatus !== 'draft') {
      return false;
    }
    if (!hasMeaningfulFormWork(body)) return false;
    const canon = normalizeDigits(body.canonical_doc_number || '').replace(/[^0-9]/g, '');
    const nameBn = String(body.name_bn || '').trim();
    const mob = String(body.mobile_number || '').trim();
    const memCount = Array.isArray(body.payload?.step9_members) ? body.payload.step9_members.length : 0;
    return Boolean(activeAppId || canon.length >= 10 || nameBn.length >= 2 || mob.length >= 6 || memCount > 0);
  }

  async function syncCloudAutoDraftNow(reason = 'auto') {
    clearTimeout(autoDraftCloudTimer);
    autoDraftCloudTimer = null;
    if (isAutoDraftSyncing || isSubmitting || isHydratingForm) return false;
    if (!isCloudAutoDraftEnabled()) return false;
    let body = null;
    try { body = collectFormPayload(); } catch (_) { return false; }
    if (!canCloudAutoSyncCurrentForm(body)) return false;

    if (navigator.onLine === false) {
      updateDraftSaveStatus('offline_saved', Date.now());
      renderStartDraftCard();
      return false;
    }

    const sig = computeAutoDraftSignature(body);
    if (reason !== 'force' && sig && sig === lastCloudDraftSignature && activeAppId) {
      return true;
    }

    const canon = normalizeDigits(body.canonical_doc_number || '').replace(/[^0-9]/g, '');
    const isCurrentTempId = Boolean(activeAppId && /^(oa_|DRAFT_)/.test(activeAppId));
    const isEditingDraft = Boolean(activeAppId && (!activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft'));
    const targetDraftId = (canon.length >= 10 && (!activeAppId || isCurrentTempId || isEditingDraft))
      ? `APP_${canon}`
      : (activeAppId || (activeDraftSessionId || ensureCloneDraftSession().sessionId));
    const prevTempDraftId = ((isCurrentTempId || isEditingDraft) && activeAppId && activeAppId !== targetDraftId)
      ? activeAppId
      : ((autoDraftTempAppId && autoDraftTempAppId !== targetDraftId && /^(oa_|DRAFT_)/.test(autoDraftTempAppId)) ? autoDraftTempAppId : '');
    const draftPayload = {
      ...body,
      app_id: targetDraftId,
      queue_status: 'draft'
    };
    if (prevTempDraftId) {
      draftPayload.replaces_draft_id = prevTempDraftId;
    }

    isAutoDraftSyncing = true;
    updateDraftSaveStatus('cloud_saving');
    try {
      const { ok, status, json } = await apiFetchJson('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftPayload),
        timeoutMs: 12000
      });
      if (!ok || !json?.success || !json.application) {
        if (status === 409 || status === 403 || (status >= 400 && status < 500)) {
          lastCloudDraftSignature = sig;
          updateDraftSaveStatus('error', json?.error || `অটো-ড্রাফট সিঙ্ক হয়নি (${status})`);
          if (status === 409 && json?.application) {
            if (json.application.queueStatus === 'queued' || json.application.queueStatus === 'submitted') {
              activeAppOriginalMeta = {
                collectorName: json.application.collectorName || '',
                roomCode: json.application.roomCode || draftPayload.room_code,
                canonicalDocNumber: json.application.canonicalDocNumber || canon,
                queueStatus: json.application.queueStatus
              };
            }
          }
          renderStartDraftCard();
          return false;
        }
        throw new Error(json?.error || `HTTP ${status}`);
      }

      const savedApp = json.application;
      activeAppId = savedApp.appId || targetDraftId;
      autoDraftTempAppId = /^(oa_|DRAFT_)/.test(activeAppId) ? activeAppId : '';
      activeAppOriginalMeta = {
        collectorName: savedApp.collectorName || draftPayload.collector_name || '',
        roomCode: savedApp.roomCode ? normalizeRoomCode(savedApp.roomCode) : normalizeRoomCode(draftPayload.room_code),
        canonicalDocNumber: savedApp.canonicalDocNumber || canon,
        queueStatus: savedApp.queueStatus || 'draft'
      };
      draftPayload.app_id = activeAppId;
      persistDraftSafe({ ...draftPayload, _savedAtMs: Date.now(), _cloudSyncedAtMs: Date.now() }, { skipCloudSync: true });
      hasUnsavedFormEdits = false;
      isUntouchedBootDraft = false;
      lastCloudDraftSignature = sig;
      lastCloudDraftSyncedAtMs = Date.now();
      updateDraftSaveStatus('cloud_saved', lastCloudDraftSyncedAtMs);
      emitCloneBroadcast('apps_changed', { appId: activeAppId, queueStatus: 'draft', source: 'auto_draft' });
      scheduleCloneQueueRefresh(300);
      syncActionButtonsForActiveApp();
      renderStartDraftCard();
      return true;
    } catch (_) {
      updateDraftSaveStatus(navigator.onLine === false ? 'offline_saved' : 'saved', Date.now());
      renderStartDraftCard();
      return false;
    } finally {
      isAutoDraftSyncing = false;
    }
  }

  function scheduleCloudAutoDraftSync(delayMs = 3000) {
    clearTimeout(autoDraftCloudTimer);
    if (!isCloudAutoDraftEnabled() || isHydratingForm || isSubmitting) return;
    autoDraftCloudTimer = setTimeout(() => {
      autoDraftCloudTimer = null;
      syncCloudAutoDraftNow('idle').catch(() => {});
    }, delayMs);
  }

  async function deleteApplicationDraft(opts = {}) {
    const targetAppId = String(opts.appId !== undefined ? opts.appId : activeAppId || '').trim();
    const targetScope = opts.scope || activeDraftScope || getCloneDraftScope();
    const targetSessionId = String(opts.sessionId !== undefined ? opts.sessionId : activeDraftSessionId || '').trim();
    const displayName = String(opts.label || $('s2NameBn')?.value?.trim() || targetAppId || 'বর্তমান ড্রাফট').trim();

    if (!opts.skipConfirm) {
      const okConfirm = window.confirm(`আপনি কি নিশ্চিতভাবে "${displayName}" ড্রাফটটি স্থায়ীভাবে মুছে ফেলতে চান?`);
      if (!okConfirm) return false;
    }

    let serverDeleted = false;
    if (targetAppId) {
      if (navigator.onLine === false) {
        if (!opts.allowLocalOnlyWhenOffline) {
          const onlyLocal = window.confirm('ইন্টারনেট সংযোগ নেই — ক্লাউডের ড্রাফট এখনই মোছা যাবে না। শুধু এই ডিভাইসের স্থানীয় কপি মুছবেন?');
          if (!onlyLocal) return false;
        }
      } else {
        try {
          const rm = normalizeRoomCode(targetScope?.roomCode || $('oaRoomCode')?.value || 'FC-101');
          const col = String(targetScope?.collectorName || $('oaCollectorName')?.value || '').trim();
          const { ok, status, json } = await apiFetchJson(
            `/api/applications?id=${encodeURIComponent(targetAppId)}&room=${encodeURIComponent(rm)}&collector_name=${encodeURIComponent(col)}`,
            { method: 'DELETE', timeoutMs: 10000 }
          );
          if (!ok && status !== 404) {
            const msg = json?.error || `ড্রাফট মোছা যায়নি (HTTP ${status})`;
            alert(msg);
            showBanner($('oaSaveStatusBanner'), `🚫 ${escapeHtml(msg)}`, 'err');
            return false;
          }
          serverDeleted = Boolean(ok);
        } catch (err) {
          alert(`ড্রাফট মোছা যায়নি: ${err.message}`);
          return false;
        }
      }
    }

    if (targetScope && targetSessionId) {
      await clearCloneDraftStorage(targetScope, targetSessionId, true);
    }
    try {
      const legacy = JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) || 'null');
      if (legacy && (!targetAppId || legacy.app_id === targetAppId || !legacy.app_id)) {
        localStorage.removeItem(STORAGE_KEYS.draft);
      }
    } catch (_) {}
    await removeMatchingOutboxEntries({
      appId: targetAppId,
      canonicalDoc: opts.canonicalDoc || '',
      draftSessionId: targetSessionId,
      draftOnly: true
    });

    if (targetAppId) {
      queueItemsCache = queueItemsCache.filter((a) => a && a.appId !== targetAppId);
      if (queueSummaryMeta && serverDeleted) {
        queueSummaryMeta.draft = Math.max(0, Number(queueSummaryMeta.draft || 0) - 1);
        queueSummaryMeta.total = Math.max(0, Number(queueSummaryMeta.total || 0) - 1);
      }
      renderQueueListFromCache();
    }

    const isDeletingCurrent = (targetAppId && targetAppId === activeAppId)
      || (targetSessionId && targetSessionId === activeDraftSessionId)
      || Boolean(opts.currentForm);
    if (isDeletingCurrent) {
      resetBlankForm({ preserveDraft: false });
      updateDraftSaveStatus('deleted');
      if (document.querySelector('.oa-wrap')?.getAttribute('data-wizard-view') === 'steps' && typeof window.__oaActivateStepCard === 'function') {
        window.__oaActivateStepCard(document.querySelector('.oa-step-card[data-step="1"]'));
      }
    }

    syncActionButtonsForActiveApp();
    renderStartDraftCard();
    if (targetAppId) {
      emitCloneBroadcast('apps_changed', { appId: targetAppId, queueStatus: 'deleted', source: 'draft_delete' });
      scheduleCloneQueueRefresh(80);
    }
    showOaToast('🗑️ ড্রাফট মুছে ফেলা হয়েছে।', 'ok');
    return true;
  }

  function persistDraftSafe(body, opts = {}) {
    if (!body || typeof body !== 'object') return false;
    if (!opts.force && !activeAppId && !hasMeaningfulFormWork(body)) {
      if (activeDraftScope && activeDraftSessionId) {
        clearCloneDraftStorage(activeDraftScope, activeDraftSessionId, false);
      }
      activeDraftDirty = false;
      hasUnsavedFormEdits = false;
      if (!opts.skipStatusUpdate) updateDraftSaveStatus('idle');
      if (!opts.skipStartCardRefresh) {
        renderStartDraftCard();
        syncActionButtonsForActiveApp();
      }
      return false;
    }
    activeDraftDirty = true;
    if (!opts.skipCloudSync && !isHydratingForm) {
      isUntouchedBootDraft = false;
      hasUnsavedFormEdits = true;
    }
    const session = ensureCloneDraftSession(activeDraftScope, body.draft_session_id);
    const scope = { roomCode: session.roomCode, collectorName: session.collectorName };
    body.draft_session_id = session.sessionId;
    body._savedAtMs = Number(body._savedAtMs || Date.now());
    const storageKey = getCloneDraftStorageKey(scope, session.sessionId);
    const pointerKey = getCloneDraftPointerKey(scope);
    const hasMedia = Boolean(body.media && Object.values(body.media).some(Boolean));
    const idbSave = hasMedia && typeof saveDraftIdb === 'function'
      ? saveDraftIdb(body, scope, session.sessionId)
      : Promise.resolve(false);
    const liteBody = { ...body, media: {}, ...(hasMedia ? { _hasIdbMedia: true } : {}) };
    let storedWithMedia = false;
    try {
      localStorage.setItem(storageKey, JSON.stringify(body));
      localStorage.setItem(pointerKey, session.sessionId);
      storedWithMedia = hasMedia;
    } catch (_) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(liteBody));
        localStorage.setItem(pointerKey, session.sessionId);
      } catch (error) {
        updateDraftSaveStatus('error', `স্থানীয় ড্রাফট সেভ হয়নি: ${error.message}`);
        return false;
      }
    }
    if (!opts.skipStatusUpdate) {
      const doneStatus = navigator.onLine === false ? 'offline_saved' : 'saved';
      if (hasMedia) {
        updateDraftSaveStatus('saving');
        idbSave.then((saved) => {
          if (saved || storedWithMedia) {
            updateDraftSaveStatus(doneStatus, body._savedAtMs);
          } else {
            updateDraftSaveStatus('error', 'ফর্মের তথ্য সেভ হয়েছে, কিন্তু ছবি IndexedDB-তে সেভ হয়নি। অনলাইনে ছবি আবার যুক্ত করুন।');
          }
        }).catch((error) => {
          updateDraftSaveStatus('error', `ফর্ম সেভ হয়েছে, কিন্তু ছবি ব্যাকআপ হয়নি: ${error.message}`);
        });
      } else {
        updateDraftSaveStatus(doneStatus, body._savedAtMs);
      }
    }
    if (!opts.skipStartCardRefresh) {
      renderStartDraftCard();
      syncActionButtonsForActiveApp();
    }
    return true;
  }

  function flushScheduledDraftSave() {
    if (draftSaveTimer) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
    if (!activeDraftDirty) return false;
    try {
      return persistDraftSafe(collectFormPayload());
    } catch (error) {
      updateDraftSaveStatus('error', `ড্রাফট তৈরি করা যায়নি: ${error.message}`);
      return false;
    }
  }

  function scheduleDraftSaveAndReadiness() {
    clearTimeout(draftSaveTimer);
    if (!activeAppId && !hasMeaningfulFormWork()) {
      clearTimeout(autoDraftCloudTimer);
      autoDraftCloudTimer = null;
      if (activeDraftDirty && activeDraftScope && activeDraftSessionId) {
        clearCloneDraftStorage(activeDraftScope, activeDraftSessionId, false);
      }
      activeDraftDirty = false;
      hasUnsavedFormEdits = false;
      updateDraftSaveStatus('idle');
      renderStartDraftCard();
      syncActionButtonsForActiveApp();
      return;
    }
    updateDraftSaveStatus('saving');
    draftSaveTimer = setTimeout(() => {
      draftSaveTimer = null;
      try {
        const body = collectFormPayload();
        if (!activeAppId && !hasMeaningfulFormWork(body)) {
          persistDraftSafe(body);
          return;
        }
        const saved = persistDraftSafe(body);
        if (!saved) updateDraftSaveStatus('error', 'ড্রাফট সেভ হয়নি। স্টোরেজ খালি করে আবার চেষ্টা করুন।');
        else scheduleCloudAutoDraftSync(3000);
      } catch (error) {
        updateDraftSaveStatus('error', `ড্রাফট সেভ হয়নি: ${error.message}`);
      }
    }, 260);
  }

  function updateReadinessAndCollect() {
    try {
      const body = collectFormPayload();
      persistDraftSafe(body);
      if (!isHydratingForm && !isSubmitting) scheduleCloudAutoDraftSync(3200);
      return body;
    } catch (error) {
      updateDraftSaveStatus('error', `ফর্ম সেভ হয়নি: ${error.message}`);
      return null;
    }
  }

  function showBanner(el, msg, type = 'ok') {
    if (!el) return;
    if (!msg) {
      el.className = 'oa-alert';
      el.style.display = 'none';
      el.innerHTML = '';
      return;
    }
    el.className = `oa-alert show ${type}`;
    el.style.display = 'block';
    el.innerHTML = msg;
  }

  function startFreshFormAtStep1(options = {}) {
    resetBlankForm(options);
    if (typeof window.__oaActivateStepCard === 'function') {
      const step1Card = document.querySelector('.oa-step-card[data-step="1"]');
      if (step1Card) window.__oaActivateStepCard(step1Card);
    } else {
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
    }
  }

  function requestNewBlankForm() {
    if (justSubmittedForm) {
      startFreshFormAtStep1();
      return;
    }
    const meaningfulWork = hasMeaningfulFormWork();
    if (isUntouchedBootDraft || (!activeAppId && !meaningfulWork) || (!hasUnsavedFormEdits && (activeAppId || !meaningfulWork))) {
      startFreshFormAtStep1({ preserveDraft: false });
      return;
    }
    const serverDraftWrap = $('oaDiscardServerDraftWrap');
    const serverDraftChk = $('chkDeleteServerDraftToo');
    const hasCloudDraft = Boolean(activeAppId && (!activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft'));
    if (serverDraftWrap) serverDraftWrap.style.display = hasCloudDraft ? 'flex' : 'none';
    if (serverDraftChk) serverDraftChk.checked = hasCloudDraft;
    const dialog = $('oaNewFormDialog');
    if (dialog?.showModal) {
      dialog.showModal();
      return;
    }
    if (window.confirm('বর্তমান ড্রাফট বাতিল করে নতুন ফর্ম শুরু করবেন?')) {
      if (hasCloudDraft) {
        deleteApplicationDraft({ appId: activeAppId, currentForm: true, skipConfirm: true }).then((ok) => {
          if (ok) startFreshFormAtStep1({ preserveDraft: false });
        });
      } else {
        startFreshFormAtStep1({ preserveDraft: false });
      }
    }
  }

  async function saveAndStartNewForm() {
    const dialog = $('oaNewFormDialog');
    clearTimeout(autoDraftCloudTimer);
    autoDraftCloudTimer = null;
    if (!activeAppId && !hasMeaningfulFormWork()) {
      dialog?.close?.();
      startFreshFormAtStep1({ preserveDraft: false });
      return;
    }
    if (activeAppId && activeAppOriginalMeta && activeAppOriginalMeta.queueStatus !== 'draft') {
      const saved = persistDraftSafe(collectFormPayload());
      if (saved || !hasMeaningfulFormWork()) {
        dialog?.close?.();
        startFreshFormAtStep1({ preserveDraft: false });
      }
      return;
    }
    const saved = await submitApplication('draft');
    if (saved) {
      dialog?.close?.();
      startFreshFormAtStep1({ preserveDraft: false });
      showOaToast('💾 ড্রাফট সেভ হয়েছে — ধাপ ১ থেকে নতুন ফর্ম শুরু হয়েছে।', 'ok');
    }
  }

  async function discardAndStartNewForm() {
    const dialog = $('oaNewFormDialog');
    dialog?.close?.();
    const shouldDeleteServer = Boolean($('chkDeleteServerDraftToo')?.checked && activeAppId && (!activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft'));
    if (shouldDeleteServer) {
      const ok = await deleteApplicationDraft({ appId: activeAppId, currentForm: true, skipConfirm: true });
      if (ok) startFreshFormAtStep1({ preserveDraft: false });
    } else {
      startFreshFormAtStep1({ preserveDraft: false });
      updateDraftSaveStatus('deleted');
      showOaToast('🗑️ ডিভাইসের ড্রাফট বাতিল করা হয়েছে — নতুন ফর্ম (ধাপ ১) শুরু হয়েছে।', 'ok');
    }
  }

  function updateNetPill() {
    const el = $('oaNetStatus');
    if (!el) return;
    if (navigator.onLine !== false) {
      el.textContent = '🟢 অনলাইন';
      el.className = 'oa-pill online';
    } else {
      el.textContent = '🔴 অফলাইন (ড্রাফট মোড)';
      el.className = 'oa-pill offline';
    }
  }

  function updateStartRoomSummary() {
    const sumEl = $('oaStartRoomSummary');
    if (!sumEl) return;
    const rm = normalizeRoomCode($('oaRoomCode')?.value?.trim() || 'FC-101');
    const col = $('oaCollectorName')?.value?.trim() || 'সহকারী';
    sumEl.textContent = `রুম: ${rm} • সংগ্রহকারী: ${col}`;
  }

  function syncActionButtonsForActiveApp() {
    const sendBtn = $('btnSendToQueue');
    const delBtn = $('btnDeleteActiveDraft');
    const st = activeAppOriginalMeta?.queueStatus || '';
    if (sendBtn) {
      if (activeAppId && (st === 'queued' || st === 'needs_fix')) {
        sendBtn.textContent = '🔄 আপডেট কিউতে পাঠান';
      } else {
        sendBtn.textContent = '🚀 বুকমার্কলেটে পাঠান';
      }
    }
    if (delBtn) {
      const canDelete = Boolean(
        (!st || st === 'draft')
        && (activeDraftDirty || Boolean(activeAppId))
      );
      delBtn.style.display = canDelete ? 'inline-flex' : 'none';
    }
  }

  function renderStartDraftCard() {
    const card = $('oaStartDraftCard');
    if (!card) return;
    const scope = activeDraftScope || getCloneDraftScope();
    let localDraft = null;
    try {
      const sId = activeDraftSessionId || localStorage.getItem(getCloneDraftPointerKey(scope)) || '';
      if (sId) {
        localDraft = JSON.parse(localStorage.getItem(getCloneDraftStorageKey(scope, sId)) || 'null');
      }
    } catch (_) {}

    const hasMeaningfulActive = Boolean(activeAppId || (activeDraftDirty && hasMeaningfulFormWork()));
    const hasMeaningfulLocal = Boolean(localDraft?.payload && (localDraft.app_id || hasMeaningfulFormWork(localDraft)));
    const hasActiveFormDraft = Boolean(hasMeaningfulActive || hasMeaningfulLocal);
    const cloudDraftCount = Number(queueSummaryMeta?.draft || 0);
    if (!hasActiveFormDraft && cloudDraftCount <= 0) {
      card.style.display = 'none';
      card.innerHTML = '';
      return;
    }

    if (hasActiveFormDraft) {
      const name = $('s2NameBn')?.value?.trim()
        || localDraft?.name_bn
        || localDraft?.payload?.step2?.nameBn
        || 'নামবিহীন অটো-ড্রাফট';
      const doc = normalizeDigits($('s1DocNumber')?.value || localDraft?.canonical_doc_number || '').trim();
      const readiness = $('oaReadinessText')?.textContent || `${toBnDigits(Number(localDraft?.readiness_pct || 0))}%`;
      const savedMs = Number(localDraft?._savedAtMs || lastCloudDraftSyncedAtMs || 0);
      const timeStr = savedMs ? new Date(savedMs).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' }) : '';
      const isCloudSynced = Boolean(activeAppId && (!activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft'));
      const syncTag = isCloudSynced ? '☁️ ক্লাউড + ডিভাইস সিঙ্কড' : '💾 ডিভাইসে অটো-সেভ';
      card.style.display = 'block';
      card.innerHTML = `
        <div class="oa-start-draft-head">
          <span>📝 অসমাপ্ত অটো-ড্রাফট পাওয়া গেছে</span>
          <span style="font-size:0.72rem; color:${isCloudSynced ? '#0f766e' : '#b45309'};">${escapeHtml(syncTag)}${timeStr ? ` • ${escapeHtml(timeStr)}` : ''}</span>
        </div>
        <div class="oa-start-draft-meta">
          <b>${escapeHtml(name)}</b>${doc ? ` • ID: <b>${escapeHtml(doc)}</b>` : ''} • প্রস্তুতি: <b>${escapeHtml(readiness)}</b>
          ${cloudDraftCount > 0 ? `<br><span style="color:#475569;">☁️ এই রুমে মোট ${toBnDigits(cloudDraftCount)}টি ক্লাউড ড্রাফট আছে।</span>` : ''}
        </div>
        <div class="oa-start-draft-actions">
          <button type="button" id="btnResumeStartDraft" class="oa-btn oa-btn-primary oa-btn-sm">▶️ ড্রাফট থেকে চালিয়ে যান</button>
          <button type="button" id="btnDeleteStartDraft" class="oa-btn oa-btn-outline oa-btn-danger-outline oa-btn-sm">🗑️ এই ড্রাফট মুছুন</button>
        </div>
      `;
      const resumeBtn = $('btnResumeStartDraft');
      if (resumeBtn) {
        resumeBtn.onclick = () => {
          isUntouchedBootDraft = false;
          const step1Card = document.querySelector('.oa-step-card[data-step="1"]');
          if (typeof window.__oaActivateStepCard === 'function' && step1Card) {
            window.__oaActivateStepCard(step1Card);
          }
        };
      }
      const delBtn = $('btnDeleteStartDraft');
      if (delBtn) {
        delBtn.onclick = () => deleteApplicationDraft({
          appId: activeAppId || localDraft?.app_id || '',
          scope,
          sessionId: activeDraftSessionId || localDraft?.draft_session_id || '',
          canonicalDoc: doc,
          label: name,
          currentForm: true
        });
      }
      return;
    }

    card.style.display = 'block';
    card.innerHTML = `
      <div class="oa-start-draft-head">
        <span>☁️ ক্লাউডে ${toBnDigits(cloudDraftCount)}টি সেভ করা ড্রাফট আছে</span>
      </div>
      <div class="oa-start-draft-meta">তালিকা থেকে ড্রাফট খুলে সম্পূর্ণ করতে বা অপ্রয়োজনীয় ড্রাফট মুছতে নিচের বাটনে চাপুন।</div>
      <div class="oa-start-draft-actions">
        <button type="button" id="btnOpenCloudDraftsFilter" class="oa-btn oa-btn-outline oa-btn-sm">📝 ড্রাফট তালিকা দেখুন</button>
      </div>
    `;
    const openBtn = $('btnOpenCloudDraftsFilter');
    if (openBtn) {
      openBtn.onclick = () => {
        const draftTab = document.querySelector('#oaQueueFilters [data-q-filter="draft"]');
        const qp = $('oaQueuePanel');
        if (qp) qp.style.display = 'block';
        if (draftTab) draftTab.click();
        else loadQueueList(true);
        qp?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      };
    }
  }

  function compareCloneSemver(a = '', b = '') {
    const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    if (!pa.length || !pb.length || (!pa[0] && !pb[0])) return 0;
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const av = pa[i] || 0;
      const bv = pb[i] || 0;
      if (av > bv) return 1;
      if (av < bv) return -1;
    }
    return 0;
  }

  async function checkCloneAppUpdate() {
    if (navigator.onLine === false) return;
    if (isCloneApiPausedForRoom($('oaRoomCode')?.value || 'FC-101', false)) return;
    try {
      const { ok, json } = await apiFetchJson(`/api/info?t=${Date.now()}`, { timeoutMs: 7000 });
      const serverVer = String(json?.cloneAppVersion || '').trim();
      if (!ok || !serverVer) return;
      if (compareCloneSemver(serverVer, CLONE_APP_VERSION) > 0) {
        showBanner(
          $('oaAppUpdateBanner'),
          `🔄 ফ্যামিলি কার্ড অ্যাপের নতুন আপডেট (v${escapeHtml(serverVer)}) পাওয়া গেছে! <button type="button" id="btnReloadForAppUpdate" class="oa-btn oa-btn-primary oa-btn-sm" style="margin-left:6px;">এখনই আপডেট করুন</button>`,
          'warn'
        );
        const btn = $('btnReloadForAppUpdate');
        if (btn) {
          btn.onclick = async () => {
            try {
              flushScheduledDraftSave();
              if (navigator.onLine !== false) await syncCloudAutoDraftNow('force').catch(() => {});
            } catch (_) {}
            window.location.reload();
          };
        }
      } else {
        showBanner($('oaAppUpdateBanner'), '');
      }
    } catch (_) {}
  }

  // Accordion & Step Jump Navigation (ARIA-accessible + scroll-spy)
  function initStepNavigation() {
    const cards = Array.from(document.querySelectorAll('.oa-step-card'));
    const getVisibleWizardCards = () => {
      const showAll = document.querySelector('.oa-wrap')?.classList.contains('oa-show-all-defaults');
      return cards.filter((c) => showAll || !c.classList.contains('oa-hidden-auto'));
    };

    const setWizardView = (view = 'start', meta = null) => {
      const wrap = document.querySelector('.oa-wrap');
      if (!wrap) return;
      wrap.setAttribute('data-wizard-view', view);
      document.body?.setAttribute?.('data-wizard-view', view);
      if (view === 'start') {
        updateStartRoomSummary();
      } else if (view === 'submitted' && meta) {
        const iconEl = $('oaSuccessIcon');
        const titleEl = $('oaSuccessTitle');
        const metaEl = $('oaSuccessMeta');
        const warnEl = $('oaSuccessWarnBox');
        if (iconEl) iconEl.textContent = meta.offline ? '📴' : '✅';
        if (titleEl) titleEl.textContent = meta.offline
          ? 'আবেদন অফলাইন আউটবক্সে সংরক্ষিত হয়েছে!'
          : 'আবেদন সফলভাবে কিউতে পাঠানো হয়েছে!';
        if (metaEl) {
          metaEl.innerHTML = `আবেদনকারী: <b>${escapeHtml(meta.name || 'নাম নেই')}</b> • NID/BRC: <b>${escapeHtml(meta.doc || '—')}</b><br>${meta.offline ? 'ইন্টারনেট সংযোগ ফিরলেই স্বয়ংক্রিয়ভাবে সার্ভারে সিঙ্ক হবে।' : 'এখন আপনি পরবর্তী ব্যক্তির জন্য নতুন আবেদন শুরু করতে পারেন।'}`;
        }
        if (warnEl) warnEl.innerHTML = meta.warnHtml || '';
      }
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
    };
    window.__oaSetWizardView = setWizardView;

    const activateStepCard = (card) => {
      if (!card) return;
      const wrap = document.querySelector('.oa-wrap');
      if (wrap) wrap.setAttribute('data-wizard-view', 'steps');
      document.body?.setAttribute?.('data-wizard-view', 'steps');
      cards.forEach((c) => c.classList.toggle('oa-wizard-active', c === card));
      card.classList.remove('collapsed');
      if (card.classList.contains('oa-hidden-auto')) {
        wrap?.classList.add('oa-show-all-defaults');
      }
      const visCards = getVisibleWizardCards();
      const pos = visCards.indexOf(card);
      const isLast = visCards.length > 0 && pos === visCards.length - 1;
      wrap?.classList.toggle('oa-wizard-last-step', isLast);
      const prevBtn = card.querySelector('.oa-step-actions .oa-btn-outline');
      const nextBtn = card.querySelector('.oa-step-actions .oa-btn-primary');
      if (prevBtn) prevBtn.textContent = pos === 0 ? '🏠 স্টার্ট' : '← আগের ধাপ';
      if (nextBtn) nextBtn.textContent = isLast ? '🚀 কিউতে পাঠান ↓' : 'পরের ধাপ →';
      card.querySelector('.oa-step-hdr')?.setAttribute('aria-expanded', 'true');
      const step = card.getAttribute('data-step');
      currentActiveWizardStep = Number(step) || 1;
      const pill = document.querySelector(`#oaStepPills [data-jump-step="${step}"]`);
      if (pill) {
        document.querySelectorAll('#oaStepPills .oa-step-pill').forEach((btn) => {
          btn.classList.toggle('active', btn === pill);
          btn.setAttribute('aria-selected', btn === pill ? 'true' : 'false');
        });
      }
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
    };
    window.__oaActivateStepCard = activateStepCard;
    document.querySelectorAll('.oa-step-card .oa-step-hdr').forEach((hdr) => {
      const card = hdr.closest('.oa-step-card');
      hdr.setAttribute('role', 'button');
      hdr.setAttribute('tabindex', '0');
      hdr.setAttribute('aria-expanded', card && !card.classList.contains('collapsed') ? 'true' : 'false');
      const toggleCard = () => {
        if (!card) return;
        const curView = document.querySelector('.oa-wrap')?.getAttribute('data-wizard-view');
        if (curView === 'steps' && card.classList.contains('oa-wizard-active')) {
          card.classList.remove('collapsed');
          hdr.setAttribute('aria-expanded', 'true');
          return;
        }
        const isCol = card.classList.toggle('collapsed');
        hdr.setAttribute('aria-expanded', isCol ? 'false' : 'true');
      };
      hdr.addEventListener('click', toggleCard);
      hdr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleCard();
        }
      });
    });
    document.querySelectorAll('#oaStepPills [data-jump-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const step = btn.getAttribute('data-jump-step');
        document.querySelectorAll('#oaStepPills .oa-step-pill').forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
        });
        const card = document.querySelector(`.oa-step-card[data-step="${step}"]`);
        activateStepCard(card);
      });
    });
    cards.forEach((card) => {
      const actions = document.createElement('div');
      actions.className = 'oa-step-actions';
      const previous = document.createElement('button');
      previous.type = 'button';
      previous.className = 'oa-btn oa-btn-outline oa-btn-sm';
      previous.textContent = '← আগের ধাপ';
      previous.addEventListener('click', () => {
        const vis = getVisibleWizardCards();
        const pos = vis.indexOf(card);
        if (pos > 0) activateStepCard(vis[pos - 1]);
        else setWizardView('start');
      });
      actions.appendChild(previous);

      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'oa-btn oa-btn-primary oa-btn-sm';
      next.textContent = 'পরের ধাপ →';
      next.addEventListener('click', () => {
        const vis = getVisibleWizardCards();
        const pos = vis.indexOf(card);
        if (pos >= 0 && pos < vis.length - 1) {
          activateStepCard(vis[pos + 1]);
        } else {
          const sendBtn = $('btnSendToQueue');
          if (sendBtn) {
            sendBtn.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            sendBtn.focus?.();
          }
        }
      });
      actions.appendChild(next);
      card.querySelector('.oa-step-body')?.appendChild(actions);
    });
    if ($('btnWizardStartNew')) {
      $('btnWizardStartNew').addEventListener('click', () => {
        if (justSubmittedForm
          || isUntouchedBootDraft
          || (activeAppOriginalMeta?.queueStatus && activeAppOriginalMeta.queueStatus !== 'draft')
          || !hasMeaningfulFormWork()
          || !hasUnsavedFormEdits) {
          resetBlankForm({ preserveDraft: false });
        } else {
          requestNewBlankForm();
          return;
        }
        activateStepCard(cards[0]);
      });
    }
    if ($('btnWizardOpenQueue')) {
      $('btnWizardOpenQueue').addEventListener('click', () => {
        const qp = $('oaQueuePanel');
        if (qp) {
          const show = qp.style.display === 'none';
          qp.style.display = show ? 'block' : 'none';
          if (show) {
            loadQueueList(true);
            qp.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          }
        }
      });
    }
    if ($('btnWizardOpenNearby')) {
      $('btnWizardOpenNearby').addEventListener('click', () => {
        openCloneNearbyRadarPanel(true);
      });
    }
    if ($('btnWizardOpenSettings')) {
      $('btnWizardOpenSettings').addEventListener('click', () => {
        const sp = $('oaDeviceConfigPanel');
        if (sp) {
          const show = sp.style.display === 'none';
          sp.style.display = show ? 'block' : 'none';
          if (show) sp.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        }
      });
    }
    if ($('btnWizardNewAfterSubmit')) {
      $('btnWizardNewAfterSubmit').addEventListener('click', () => {
        if (typeof resetBlankForm === 'function') resetBlankForm();
        activateStepCard(cards[0]);
      });
    }
    if ($('btnWizardGoStart')) {
      $('btnWizardGoStart').addEventListener('click', () => {
        if (typeof resetBlankForm === 'function') resetBlankForm();
        setWizardView('start');
      });
    }
    setWizardView('start');
    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver((entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (!vis.length) return;
        const step = vis[0].target.getAttribute('data-step');
        if (!step) return;
        const pill = document.querySelector(`#oaStepPills [data-jump-step="${step}"]`);
        if (!pill) return;
        document.querySelectorAll('#oaStepPills .oa-step-pill').forEach((b) => {
          b.classList.toggle('active', b === pill);
          b.setAttribute('aria-selected', b === pill ? 'true' : 'false');
        });
      }, { rootMargin: '-120px 0px -65% 0px', threshold: 0.05 });
      document.querySelectorAll('.oa-step-card[data-step]').forEach((card) => io.observe(card));
    }
  }

  function getCloneBrcWarningText(docType, rawDocNum, dobStr) {
    if (docType !== 'birth_certificate') return '';
    const digits = normalizeDigits(String(rawDocNum || '')).replace(/[^0-9]/g, '');
    const stdDob = standardizeDate(dobStr || '') || String(dobStr || '').trim();
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.validateBdrisAgainstDob === 'function') {
      const chk = FC_HOUSEHOLD_DAG.validateBdrisAgainstDob(digits, stdDob);
      if (!chk.valid || chk.warning || chk.yearMatchesDob === false || chk.mmddMismatch) {
        return `⚠️ ${chk.reason}`;
      }
      return '';
    }
    if (digits.length !== 17) {
      return digits.length
        ? `⚠️ জন্মনিবন্ধন নম্বর অবশ্যই ১৭ ডিজিট হতে হবে (পাওয়া গেছে ${toBnDigits(digits.length)} ডিজিট)`
        : '⚠️ জন্মনিবন্ধন নম্বর খালি (১৭ ডিজিট প্রয়োজন)';
    }
    const ym = stdDob.match(/^(\d{4})-/);
    if (ym && digits.slice(0, 4) !== ym[1]) {
      return `⚠️ জন্ম নিবন্ধনের সাল (${toBnDigits(digits.slice(0, 4))}) ও জন্ম তারিখের সাল (${toBnDigits(ym[1])}) মিলছে না`;
    }
    return '';
  }

  function updateNomineeBrcPreview() {
    const warnEl = $('s7NomBrcWarn');
    if (!warnEl) return;
    const docType = $('s7NomDocType')?.value || 'nid';
    const rawNum = $('s7NomDoc')?.value || '';
    const dob = $('s7NomDob')?.value || '';
    const hasNomInput = Boolean(rawNum.trim() || $('s7NomNameBn')?.value.trim() || docType === 'birth_certificate');
    const warn = (docType === 'birth_certificate' && hasNomInput)
      ? getCloneBrcWarningText(docType, rawNum, dob)
      : '';
    warnEl.textContent = warn;
    warnEl.style.display = warn ? 'block' : 'none';
  }

  function updateCanonicalDocPreview() {
    const docType = $('s1DocType').value;
    const rawNum = $('s1DocNumber').value;
    const dob = $('s1Dob').value;
    const canon = canonicalizeDocNumber(rawNum, dob, docType);
    const prev = $('s1CanonicalPreview');
    if (!prev) return;
    if (!canon) {
      prev.textContent = docType === 'birth_certificate'
        ? '⚠️ জন্মনিবন্ধন নম্বর অবশ্যই ১৭ ডিজিট হতে হবে এবং প্রথম ৪ ডিজিট জন্মসালের সাথে মিলতে হবে'
        : '';
      prev.style.color = docType === 'birth_certificate' ? '#b45309' : '';
    } else if (docType === 'birth_certificate' && typeof FC_HOUSEHOLD_DAG !== 'undefined') {
      const bdris = FC_HOUSEHOLD_DAG.validateBdrisAgainstDob(canon, dob);
      if (!bdris.valid || bdris.warning || bdris.yearMatchesDob === false || bdris.mmddMismatch) {
        prev.textContent = `⚠️ ${bdris.reason}`;
        prev.style.color = '#b91c1c';
      } else {
        prev.textContent = `✅ ১৭-ডিজিট BDRIS সঠিক${bdris.rmoLabel ? ` (${bdris.rmoLabel})` : ''}: ${canon}`;
        prev.style.color = '#15803d';
        if (bdris.inferredResidenceLocation && $('s8Location') && $('s8Location').dataset?.userEdited !== 'true' && !isHydratingForm) {
          setSelectValueNormalized($('s8Location'), bdris.inferredResidenceLocation);
        }
      }
    } else if (normalizeDigits(rawNum).replace(/[^0-9]/g, '').length === 13 && canon.length === 17) {
      prev.textContent = `✅ ১৭-ডিজিট কনভার্টেড: ${canon}`;
      prev.style.color = '#15803d';
    } else {
      prev.textContent = `নম্বর (${canon.length} সংখ্যা): ${canon}`;
      prev.style.color = '';
    }
  }

  function updateSpouseVisibility() {
    const m = $('s2Marital').value;
    const row = $('s2SpouseRow');
    if (row) row.style.display = (m === 'অবিবাহিত') ? 'none' : 'grid';
    syncSmartStep8Marital();
  }

  function syncSmartStep8Marital() {
    if (typeof isHydratingForm !== 'undefined' && isHydratingForm) return;
    const m = $('s2Marital')?.value || '';
    const appGender = typeof normalizeBn === 'function' ? normalizeBn($('s1Gender')?.value || '') : String($('s1Gender')?.value || '').trim();
    const noSpouse = /বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(m) || appGender === 'পুরুষ';
    // Guard Step 6 account ownership: never keep 'স্বামী' when widowed/unmarried/divorced/male
    const s6Own = $('s6Ownership');
    const s6OwnVal = s6Own ? (typeof normalizeBn === 'function' ? normalizeBn(s6Own.value) : String(s6Own.value || '').trim()) : '';
    if (s6Own && noSpouse && s6OwnVal === 'স্বামী') {
      s6Own.value = 'নিজ';
      if (typeof updateStep6Badge === 'function') updateStep6Badge();
    }
    const spEdu = $('s8SpouseEdu');
    if (!spEdu || spEdu.dataset.userEdited === 'true') return;
    if (noSpouse) {
      spEdu.value = 'স্বামী নেই/ প্রযোজ্য নয়';
    } else if (m === 'বিবাহিত' && spEdu.value === 'স্বামী নেই/ প্রযোজ্য নয়') {
      spEdu.value = 'নিরক্ষর';
    }
    updateStep8Badge();
  }

  function syncSmartStep8Children() {
    if (typeof isHydratingForm !== 'undefined' && isHydratingForm) return;
    const chEl = $('s8Children');
    if (!chEl || chEl.dataset.userEdited === 'true') return;
    const allMembers = getHouseholdWithSelfMembers();
    let minors = 0;
    let known = 0;
    for (const m of allMembers) {
      const ageNum = parseInt(normalizeDigits(String(m?.age ?? '')).replace(/[^0-9]/g, ''), 10);
      if (!isNaN(ageNum)) {
        known++;
        if (ageNum < 18) minors++;
      }
    }
    if (known > 0) {
      chEl.value = minors >= 5 ? '৫+' : toBnDigits(minors);
      updateStep8Badge();
    }
  }

  function updateStep8Badge() {
    const badge = $('badgeStep8');
    if (!badge) return;
    const rooms = $('s8Rooms')?.value || '2';
    const toilet = $('s8Toilet')?.value || 'পিট/গর্ত';
    const assets = document.querySelectorAll('.s8-asset-cb:checked').length;
    badge.textContent = `${toBnDigits(rooms)} কক্ষ • ${toilet.split(' ')[0]} • ${toBnDigits(assets)} সম্পদ`;
  }

  function updatePermAddressVisibility() {
    const same = $('s4PermSame').checked;
    const badge = $('s4PermModeBadge');
    if (badge) {
      badge.textContent = same ? 'চালু (একই)' : 'বন্ধ (আলাদা)';
      badge.className = `oa-step-badge ${same ? 'ok' : 'warn'}`;
    }
    const pairs = [
      ['s4Division', 's4PermDivision'],
      ['s4District', 's4PermDistrict'],
      ['s4AreaType', 's4PermAreaType'],
      ['s4Upazila', 's4PermUpazila'],
      ['s4SubLocation', 's4PermSubLocation'],
      ['s4Union', 's4PermUnion'],
      ['s4Ward', 's4PermWard'],
      ['s4Postcode', 's4PermPostcode'],
      ['s4Village', 's4PermVillage']
    ];
    for (const [srcId, dstId] of pairs) {
      const src = $(srcId);
      const dst = $(dstId);
      if (!dst) continue;
      if (same && src) dst.value = src.value;
      dst.readOnly = true;
      dst.style.background = same ? '#f1f5f9' : '#fff';
      dst.style.color = same ? '#475569' : '#0f172a';
    }
    const b4 = $('badgeStep4');
    if (b4) {
      const u = $('s4Union')?.value.trim() || SAJIB_DEFAULT_ADDRESS.union;
      const w = $('s4Ward')?.value.trim() || SAJIB_DEFAULT_ADDRESS.ward;
      const v = $('s4Village')?.value.trim() || SAJIB_DEFAULT_ADDRESS.village;
      const p = normalizeDigits($('s4Postcode')?.value || '').replace(/[^0-9]/g, '');
      b4.textContent = `${u} • ${w} • ${v}${p ? ` (${toBnDigits(p)})` : ''}`;
      b4.className = `oa-step-badge ${(u && w && v && p.length >= 4) ? 'ok' : 'warn'}`;
    }
    // Auto-derive Step 8 residence_location from Step 4 areaType/subLocation
    if (typeof isHydratingForm !== 'undefined' && !isHydratingForm && $('s8Location') && $('s8Location').dataset?.userEdited !== 'true' && typeof FC_HOUSEHOLD_DAG !== 'undefined') {
      const loc = FC_HOUSEHOLD_DAG.deriveResidenceLocation({
        areaType: $('s4AreaType')?.value || '',
        subLocation: $('s4SubLocation')?.value || '',
        union: $('s4Union')?.value || ''
      });
      if (loc) setSelectValueNormalized($('s8Location'), loc);
    }
  }

  function getCloneVillageConfig(fallbackVillage = SAJIB_DEFAULT_ADDRESS.village) {
    const defaults = [SAJIB_DEFAULT_ADDRESS.village, 'কলিমহর', 'চর কলিমহর'];
    let rawList = defaults;
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.villageList) || 'null');
      if (Array.isArray(parsed) && parsed.length) rawList = parsed;
    } catch (_) {}
    const villages = [];
    const seen = new Set();
    for (const raw of [...rawList, fallbackVillage]) {
      const name = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const key = name.toLocaleLowerCase();
      if (name && !seen.has(key)) {
        seen.add(key);
        villages.push(name);
      }
    }
    if (!villages.length) villages.push(SAJIB_DEFAULT_ADDRESS.village);
    let requestedDefault = '';
    try { requestedDefault = String(localStorage.getItem(STORAGE_KEYS.defaultVillage) || '').trim(); } catch (_) {}
    const defaultVillage = villages.includes(requestedDefault)
      ? requestedDefault
      : (villages.includes(fallbackVillage) ? fallbackVillage : villages[0]);
    let locked = false;
    let lockedVillage = '';
    try {
      locked = localStorage.getItem(STORAGE_KEYS.villageLocked) === 'true';
      lockedVillage = String(localStorage.getItem(STORAGE_KEYS.lockedVillage) || '').trim();
    } catch (_) {}
    if (locked && lockedVillage && !villages.includes(lockedVillage)) villages.unshift(lockedVillage);
    return {
      villages,
      defaultVillage,
      locked,
      lockedVillage: locked && lockedVillage ? lockedVillage : defaultVillage
    };
  }

  function renderCloneVillageControls(selectedVillage = null) {
    const select = $('s4Village');
    if (!select) return;
    const cfg = getCloneVillageConfig();
    const selected = String(selectedVillage ?? select.value ?? cfg.lockedVillage).replace(/\s+/g, ' ').trim() || cfg.lockedVillage;
    const villages = cfg.villages.includes(selected) ? cfg.villages : [selected, ...cfg.villages];
    select.innerHTML = villages.map((name) =>
      `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`
    ).join('');
    select.value = selected;
    select.disabled = cfg.locked;

    const lockButton = $('btnToggleVillageLock');
    if (lockButton) {
      lockButton.textContent = cfg.locked ? `🔓 গ্রাম আনলক (${cfg.lockedVillage})` : '🔒 এই গ্রাম লক করুন';
      lockButton.setAttribute('aria-pressed', cfg.locked ? 'true' : 'false');
    }
    const lockStatus = $('villageLockStatus');
    if (lockStatus) {
      lockStatus.textContent = cfg.locked
        ? `🔒 নতুন আবেদনের জন্য ${cfg.lockedVillage} লক করা আছে`
        : 'গ্রাম তালিকা এই ডিভাইসে সেভ থাকে';
    }
    const chips = $('villageListChips');
    if (chips) {
      chips.innerHTML = cfg.villages.map((name) => {
        const isCurrent = name === selected;
        const canRemove = cfg.villages.length > 1 && !(cfg.locked && name === cfg.lockedVillage);
        return `<span class="oa-village-chip${isCurrent ? ' active' : ''}">
          <button type="button" class="oa-village-chip-btn" data-select-village="${escapeHtml(name)}">${escapeHtml(name)}</button>
          ${canRemove ? `<button type="button" class="oa-village-chip-del" data-remove-village="${escapeHtml(name)}" aria-label="${escapeHtml(name)} তালিকা থেকে মুছুন">×</button>` : ''}
        </span>`;
      }).join('');
    }
  }

  function persistCloneVillageConfig(villages, defaultVillage) {
    try {
      localStorage.setItem(STORAGE_KEYS.villageList, JSON.stringify(villages));
      localStorage.setItem(STORAGE_KEYS.defaultVillage, defaultVillage);
      return true;
    } catch (error) {
      showBanner($('oaSaveStatusBanner'), `গ্রামের সেটিংস সেভ করা যায়নি: ${String(error?.message || error)}`, 'err');
      return false;
    }
  }

  function setCloneVillageValue(village) {
    const name = String(village || '').replace(/\s+/g, ' ').trim() || SAJIB_DEFAULT_ADDRESS.village;
    renderCloneVillageControls(name);
  }

  function addCloneVillage() {
    const input = $('newVillageName');
    const name = String(input?.value || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      input?.focus();
      return;
    }
    if (name.length > 80) {
      showBanner($('oaSaveStatusBanner'), 'গ্রামের নাম ৮০ অক্ষরের মধ্যে দিন।', 'err');
      return;
    }
    const cfg = getCloneVillageConfig();
    const duplicate = cfg.villages.find((v) => v.toLocaleLowerCase() === name.toLocaleLowerCase());
    const villages = duplicate ? cfg.villages : [...cfg.villages, name];
    const selected = cfg.locked ? cfg.lockedVillage : (duplicate || name);
    const nextDefault = cfg.locked ? cfg.defaultVillage : (duplicate || name);
    if (!persistCloneVillageConfig(villages, nextDefault)) return;
    if (input) input.value = '';
    if (!cfg.locked) setCloneVillageValue(selected);
    else renderCloneVillageControls(selected);
    updatePermAddressVisibility();
    collectFormPayload();
  }

  function removeCloneVillage(name) {
    const cfg = getCloneVillageConfig();
    if (cfg.villages.length <= 1 || (cfg.locked && name === cfg.lockedVillage)) return;
    const villages = cfg.villages.filter((v) => v !== name);
    const current = $('s4Village')?.value || cfg.defaultVillage;
    const selected = cfg.locked
      ? cfg.lockedVillage
      : (current === name ? villages[0] : current);
    const nextDefault = cfg.defaultVillage === name ? villages[0] : cfg.defaultVillage;
    if (!persistCloneVillageConfig(villages, nextDefault)) return;
    setCloneVillageValue(selected);
    updatePermAddressVisibility();
    collectFormPayload();
  }

  function toggleCloneVillageLock() {
    const cfg = getCloneVillageConfig();
    if (cfg.locked) {
      try {
        localStorage.setItem(STORAGE_KEYS.villageLocked, 'false');
        localStorage.removeItem(STORAGE_KEYS.lockedVillage);
      } catch (error) {
        showBanner($('oaSaveStatusBanner'), `গ্রাম আনলক করা যায়নি: ${String(error?.message || error)}`, 'err');
        return;
      }
      renderCloneVillageControls($('s4Village')?.value || cfg.lockedVillage);
      return;
    }
    const selected = String($('s4Village')?.value || cfg.defaultVillage).trim();
    const villages = cfg.villages.includes(selected) ? cfg.villages : [...cfg.villages, selected];
    if (!persistCloneVillageConfig(villages, selected)) return;
    try {
      localStorage.setItem(STORAGE_KEYS.villageLocked, 'true');
      localStorage.setItem(STORAGE_KEYS.lockedVillage, selected);
    } catch (error) {
      showBanner($('oaSaveStatusBanner'), `গ্রাম লক করা যায়নি: ${String(error?.message || error)}`, 'err');
      return;
    }
    renderCloneVillageControls(selected);
  }

  function getOaCustomDefaults() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.customDefaults) || '{}');
      return (raw && typeof raw === 'object') ? raw : {};
    } catch (_) {
      return {};
    }
  }

  function saveOaCustomDefaultsFromForm() {
    const next = {
      step1: { gender: $('s1Gender')?.value || 'নারী' },
      step2: {
        marital: $('s2Marital')?.value || 'বিবাহিত',
        religion: $('s2Religion')?.value || 'ইসলাম'
      },
      step4: {
        division: $('s4Division')?.value.trim() || SAJIB_DEFAULT_ADDRESS.division,
        district: $('s4District')?.value.trim() || SAJIB_DEFAULT_ADDRESS.district,
        areaType: $('s4AreaType')?.value.trim() || SAJIB_DEFAULT_ADDRESS.areaType,
        upazila: $('s4Upazila')?.value.trim() || SAJIB_DEFAULT_ADDRESS.upazila,
        subLocation: $('s4SubLocation')?.value.trim() || SAJIB_DEFAULT_ADDRESS.subLocation,
        union: $('s4Union')?.value.trim() || SAJIB_DEFAULT_ADDRESS.union,
        ward: $('s4Ward')?.value.trim() || SAJIB_DEFAULT_ADDRESS.ward,
        postcode: normalizeDigits($('s4Postcode')?.value || '').replace(/[^0-9]/g, '') || SAJIB_DEFAULT_ADDRESS.postcode,
        village: $('s4Village')?.value.trim() || SAJIB_DEFAULT_ADDRESS.village
      },
      step5: {
        mfs: $('s5Mfs')?.value || 'না',
        training: $('s5Training')?.value || 'না'
      },
      step6: {
        accountType: $('s6AccountType')?.value || 'ব্যাংক অ্যাকাউন্ট',
        ownership: $('s6Ownership')?.value || 'নিজ',
        bankName: $('s6BankName')?.value.trim() || 'সোনালী ব্যাংক',
        branchText: $('s6Branch')?.value.trim() || 'মাছপাড়া শাখা'
      },
      step8: {
        ethnic: $('s8Ethnic')?.value || 'না',
        location: $('s8Location')?.value || 'ইউনিয়ন/পল্লী এলাকায়',
        ownership: $('s8Ownership')?.value || 'নিজস্ব',
        rooms: $('s8Rooms')?.value || '2',
        headEdu: $('s8HeadEdu')?.value || 'নিরক্ষর',
        totalLand: $('s8TotalLand')?.value || '০.৫০ একর বা তার কম',
        kitchen: $('s8Kitchen')?.value || 'হ্যাঁ',
        dining: $('s8Dining')?.value || 'না',
        roof: $('s8Roof')?.value || 'টিন/কাঠ',
        wall: $('s8Wall')?.value || 'টিন/কাঠের',
        water: $('s8Water')?.value || 'টিউবওয়েল',
        toilet: $('s8Toilet')?.value || 'পিট/গর্ত',
        fuel: $('s8Fuel')?.value || 'খড়/পাতা/তুষ/ভূষি',
        electricity: $('s8Electricity')?.value || 'জাতীয় গ্রিড',
        labor: $('s8Labor')?.value || 'কৃষি খাতে শ্রম',
        safetyNet: $('s8SafetyNet')?.value || 'না',
        floors: Array.from(document.querySelectorAll('.s8-floor-cb:checked')).map((c) => c.value),
        assets: Array.from(document.querySelectorAll('.s8-asset-cb:checked')).map((c) => c.value)
      }
    };
    localStorage.setItem(STORAGE_KEYS.customDefaults, JSON.stringify(next));
    return next;
  }

  function applyDefaultSajibAddressToForm(forcePermanent = true) {
    const saved = getOaCustomDefaults().step4 || {};
    const addr = { ...SAJIB_DEFAULT_ADDRESS, ...saved };
    const villageConfig = getCloneVillageConfig(addr.village);
    addr.village = villageConfig.locked ? villageConfig.lockedVillage : villageConfig.defaultVillage;
    if ($('s4Division')) $('s4Division').value = addr.division;
    if ($('s4District')) $('s4District').value = addr.district;
    if ($('s4AreaType')) $('s4AreaType').value = addr.areaType;
    if ($('s4Upazila')) $('s4Upazila').value = addr.upazila;
    if ($('s4SubLocation')) $('s4SubLocation').value = addr.subLocation;
    if ($('s4Union')) $('s4Union').value = addr.union;
    if ($('s4Ward')) $('s4Ward').value = addr.ward;
    if ($('s4Postcode')) $('s4Postcode').value = addr.postcode;
    setCloneVillageValue(addr.village);
    if (forcePermanent) {
      if ($('s4PermSame')) $('s4PermSame').checked = true;
      if ($('s4PermDivision')) $('s4PermDivision').value = addr.division;
      if ($('s4PermDistrict')) $('s4PermDistrict').value = addr.district;
      if ($('s4PermAreaType')) $('s4PermAreaType').value = addr.areaType;
      if ($('s4PermUpazila')) $('s4PermUpazila').value = addr.upazila;
      if ($('s4PermSubLocation')) $('s4PermSubLocation').value = addr.subLocation;
      if ($('s4PermUnion')) $('s4PermUnion').value = addr.union;
      if ($('s4PermWard')) $('s4PermWard').value = addr.ward;
      if ($('s4PermPostcode')) $('s4PermPostcode').value = addr.postcode;
      if ($('s4PermVillage')) $('s4PermVillage').value = addr.village;
    }
    updatePermAddressVisibility();
  }

  function syncStep10IfAuto() {
    if (isHydratingForm) return;
    const manual = Array.from(document.querySelectorAll('.s10-money')).some((inp) => inp.dataset?.userEdited === 'true');
    if (!manual) autoDistribute2500();
  }

  function syncS2MobileDependents() {
    const mob = normalizeMobile($('s2Mobile')?.value || '');
    const accType = $('s6AccountType')?.value || '';
    const isMfs = /এমএফএস|mfs/i.test(accType);
    if (isMfs && $('s6AccountNumber') && ($('s6AccountNumber').dataset.userEdited !== 'true' || !$('s6AccountNumber').value.trim())) {
      $('s6AccountNumber').value = mob;
    }
    if ($('s7NomMobile') && ($('s7NomMobile').dataset.userEdited !== 'true' || !$('s7NomMobile').value.trim())) {
      $('s7NomMobile').value = mob;
    }
    // Valid applicant mobile automatically implies 'মোবাইল ফোন' asset ownership (PMT-7)
    if (/^01[3-9]\d{8}$/.test(mob) && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      const mobAsset = Array.from(document.querySelectorAll('.s8-asset-cb')).find((cb) => normalizeBn(cb.value) === 'মোবাইল ফোন');
      if (mobAsset && !mobAsset.checked && mobAsset.dataset?.userEdited !== 'true') {
        mobAsset.checked = true;
        if (typeof updateStep8Badge === 'function') updateStep8Badge();
      }
    }
  }

  function updateStep6Labels() {
    const accType = $('s6AccountType')?.value || 'ব্যাংক অ্যাকাউন্ট';
    const isMfs = /এমএফএস|mfs/i.test(accType);
    const bankLbl = $('s6BankNameLabel');
    const branchLbl = $('s6BranchLabel');
    if (bankLbl) bankLbl.textContent = isMfs ? 'MFS সেবাদাতার নাম*' : 'ব্যাংকের নাম*';
    if (branchLbl) branchLbl.textContent = isMfs ? 'এজেন্ট / শাখার তথ্য (ঐচ্ছিক)' : 'ব্যাংক শাখার নাম*';
  }

  function syncStep5MfsToStep6() {
    const s5Mfs = $('s5Mfs')?.value || '';
    const isNegativeMfs = ['না', 'নেই', 'প্রযোজ্য নয়', 'প্রযোজ্য নয়'].includes(normalizeBn(s5Mfs));
    const accType = $('s6AccountType')?.value || '';
    const isBank = accType === 'ব্যাংক অ্যাকাউন্ট' || accType === 'ব্যাংক হিসাব';
    if (isNegativeMfs && !isBank && $('s6AccountType') && $('s6AccountType').dataset?.userEdited !== 'true') {
      $('s6AccountType').value = 'ব্যাংক অ্যাকাউন্ট';
      if ($('s6BankName') && $('s6BankName').dataset?.userEdited !== 'true') $('s6BankName').value = 'সোনালী ব্যাংক';
      if (typeof updateStep6Labels === 'function') updateStep6Labels();
      updateStep6Badge();
      return;
    }
    if (!isNegativeMfs && isBank && $('s6AccountType') && $('s6AccountType').dataset?.userEdited !== 'true') {
      $('s6AccountType').value = 'এমএফএস';
      if ($('s6BankName') && $('s6BankName').dataset?.userEdited !== 'true') $('s6BankName').value = s5Mfs;
      syncS2MobileDependents();
      if (typeof updateStep6Labels === 'function') updateStep6Labels();
      updateStep6Badge();
      return;
    }
    if (isBank || !$('s6BankName')) {
      if (typeof updateStep6Labels === 'function') updateStep6Labels();
      return;
    }
    if (s5Mfs && !isNegativeMfs && $('s6BankName').dataset.userEdited !== 'true') {
      $('s6BankName').value = s5Mfs;
      if (typeof updateStep6Labels === 'function') updateStep6Labels();
      updateStep6Badge();
    }
  }

  function updateSection5Totals() {
    const m = Math.max(0, Number($('s5Male').value || 0));
    const f = Math.max(0, Number($('s5Female').value || 0));
    const t = Math.max(0, Number($('s5Trans').value || 0));
    if ($('s5AbroadMale') && Number($('s5AbroadMale').value || 0) > m) $('s5AbroadMale').value = String(m);
    if ($('s5AbroadFemale') && Number($('s5AbroadFemale').value || 0) > f) $('s5AbroadFemale').value = String(f);
    if ($('s5AbroadTrans') && Number($('s5AbroadTrans').value || 0) > t) $('s5AbroadTrans').value = String(t);
    const total = m + f + t;
    $('s5Total').value = String(total);
    $('badgeStep5').textContent = `${toBnDigits(total)} জন • ${$('s5Mfs').value}`;
    const abroad = Math.max(0, Number($('s5AbroadMale').value || 0))
      + Math.max(0, Number($('s5AbroadFemale').value || 0))
      + Math.max(0, Number($('s5AbroadTrans')?.value || 0));
    if (!isHydratingForm && $('s8Remittance') && $('s8Remittance').dataset.userEdited !== 'true') {
      if (abroad > 0) $('s8Remittance').value = 'হ্যাঁ';
      else if ($('s8Remittance').value === 'হ্যাঁ' && abroad === 0) $('s8Remittance').value = 'না';
    }
    if (!isHydratingForm && $('s8Rooms') && $('s8Rooms').dataset.userEdited !== 'true' && total > 0) {
      $('s8Rooms').value = total >= 5 ? '3' : '2';
    }
    updateStep8Badge();
    syncStep10IfAuto();
  }

  function updateStep6Badge() {
    const badge = $('badgeStep6');
    if (!badge) return;
    const accType = $('s6AccountType')?.value || 'ব্যাংক অ্যাকাউন্ট';
    const own = $('s6Ownership')?.value || 'নিজ';
    const bank = $('s6BankName')?.value.trim() || 'সোনালী ব্যাংক';
    const branch = $('s6Branch')?.value.trim() || '';
    if (accType === 'ব্যাংক অ্যাকাউন্ট' || accType === 'ব্যাংক হিসাব') {
      badge.textContent = `${own} • ${bank}${branch ? ` (${branch})` : ''}`;
    } else {
      badge.textContent = `${accType} • ${own} • ${bank}`;
    }
  }

  function updateStep10Total() {
    const inputs = Array.from(document.querySelectorAll('.s10-money'));
    const sum = inputs.reduce((acc, inp) => acc + Math.max(0, Number(inp.value || 0)), 0);
    const ok = sum === 2500;
    const st = $('s10TotalStatus');
    const badge = $('badgeStep10');
    if (st) {
      st.textContent = ok
        ? `মোট বরাদ্দ: ${toBnDigits(sum)}৳ ✅`
        : `মোট বরাদ্দ: ${toBnDigits(sum)}৳ ⚠️ (ঠিক ২,৫০০৳ হতে হবে)`;
      st.style.color = ok ? '#15803d' : '#b91c1c';
    }
    if (badge) {
      badge.textContent = `${toBnDigits(sum)} / ২,৫০০৳`;
      badge.className = `oa-step-badge ${ok ? 'ok' : 'warn'}`;
    }
    return sum;
  }

  function balanceMoneyBucketsTo2500(raw = {}) {
    const keys = ['food', 'health', 'education', 'housing', 'clothing', 'income', 'savings', 'debt', 'other'];
    const dist = {};
    for (const k of keys) {
      const n = Number(raw[k] ?? 0);
      dist[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
    }
    const sum = keys.reduce((acc, k) => acc + dist[k], 0);
    const diff = 2500 - sum;
    if (diff > 0) {
      dist.income += diff;
    } else if (diff < 0) {
      let excess = -diff;
      const trimOrder = ['income', 'other', 'savings', 'clothing', 'housing', 'debt', 'education', 'health', 'food'];
      for (const k of trimOrder) {
        if (excess <= 0) break;
        const take = Math.min(dist[k], excess);
        dist[k] -= take;
        excess -= take;
      }
    }
    return dist;
  }

  function applyStep10MoneyValues(dist) {
    $('s10Food').value = String(dist.food);
    $('s10Health').value = String(dist.health);
    $('s10Edu').value = String(dist.education);
    $('s10Income').value = String(dist.income);
    $('s10Housing').value = String(dist.housing);
    $('s10Clothing').value = String(dist.clothing);
    $('s10Debt').value = String(dist.debt);
    $('s10Savings').value = String(dist.savings);
    $('s10Other').value = String(dist.other);
    updateStep10Total();
  }

  function balanceStep10To2500() {
    const current = {
      food: $('s10Food').value,
      health: $('s10Health').value,
      education: $('s10Edu').value,
      housing: $('s10Housing').value,
      clothing: $('s10Clothing').value,
      income: $('s10Income').value,
      savings: $('s10Savings').value,
      debt: $('s10Debt').value,
      other: $('s10Other').value
    };
    applyStep10MoneyValues(balanceMoneyBucketsTo2500(current));
  }

  function autoDistribute2500() {
    const allMembers = typeof getHouseholdWithSelfMembers === 'function' ? getHouseholdWithSelfMembers() : membersList;
    const totalMembers = Math.max(1, Number($('s5Total')?.value || allMembers.length || 1));
    const childrenCount = parseInt(normalizeDigits(String($('s8Children')?.value || '0')).replace(/[^0-9]/g, ''), 10) || 0;
    const studentCount = allMembers.filter((m) => m.isStudent === 'হ্যাঁ' || /শিক্ষার্থী|ছাত্র|student/i.test(`${m.education || ''} ${m.occupation || ''}`)).length;
    const hasStudent = studentCount > 0;
    const hasMedicalNeed = allMembers.some((m) => m.disability === 'হ্যাঁ' || m.chronicIllness === 'হ্যাঁ' || Number(m.age || 0) >= 60);
    const hasInfant = allMembers.some((m) => {
      const a = parseInt(normalizeDigits(String(m.age ?? '')).replace(/[^0-9]/g, ''), 10);
      return Number.isFinite(a) && a < 5;
    });
    const landOwnership = $('s8Ownership')?.value || '';
    const laborVal = normalizeBn(String($('s8Labor')?.value || ''));
    const isAgriLabor = /^হ্যাঁ?$/.test(laborVal) || (laborVal.includes('কৃষি') && !laborVal.includes('অকৃষি'));
    const hasRemittance = /^হ্যাঁ?$/.test(normalizeBn(String($('s8Remittance')?.value || '')));

    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.computeWeighted2500Plan === 'function') {
      const plan = FC_HOUSEHOLD_DAG.computeWeighted2500Plan({
        totalMembers,
        studentCount,
        hasStudents: hasStudent,
        hasDisabledOrElderly: hasMedicalNeed,
        hasInfant,
        landOwnership,
        isAgriLabor
      });
      applyStep10MoneyValues(balanceMoneyBucketsTo2500(plan));
      return;
    }

    const dist = {
      food: hasStudent ? 500 : 600,
      health: 500,
      education: hasStudent ? 300 : 0,
      housing: normalizeBn(landOwnership) === 'ভাড়া' || normalizeBn(landOwnership) === 'ভাড়া' ? 400 : 0,
      clothing: 200,
      income: hasStudent ? 1000 : 1200,
      savings: 0,
      debt: 0,
      other: 0
    };
    if (hasStudent && studentCount >= 3) {
      dist.education = 400;
      dist.clothing = 250;
      dist.income = 850;
    } else if (!hasStudent && childrenCount > 0) {
      dist.food += 100;
      dist.clothing += 100;
      dist.income = Math.max(400, dist.income - 200);
    }
    if (hasMedicalNeed) {
      dist.health += 200;
      dist.income = Math.max(400, dist.income - 200);
    }
    if (totalMembers >= 7 && dist.food < 700) {
      dist.food += 100;
      dist.income = Math.max(400, dist.income - 100);
    }
    if (isAgriLabor && !hasRemittance && dist.income >= 500) {
      dist.food += 100;
      dist.income -= 100;
    }
    applyStep10MoneyValues(balanceMoneyBucketsTo2500(dist));
  }

  function normalizeStep8Education(raw, isSpouse = false) {
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.mapMemberEduToStep8Bucket === 'function') {
      const mapped = FC_HOUSEHOLD_DAG.mapMemberEduToStep8Bucket(raw, isSpouse);
      if (mapped) return mapped;
    }
    const v = normalizeBn(String(raw || ''));
    if (!v) return '';
    if (isSpouse && (v === 'প্রযোজ্য নয়' || v.includes('স্বামী নেই'))) return 'স্বামী নেই/ প্রযোজ্য নয়';
    if (v === 'নিরক্ষর' || v === 'অক্ষরজ্ঞানহীন' || v.includes('নিরক্ষর/') || v.includes('কোনো শিক্ষা প্রতিষ্ঠানে যায়নি') || v.includes('কোনো প্রাতিষ্ঠানিক শিক্ষা নেই')) return 'নিরক্ষর';
    if (v === 'ক্লাস ১-৫ এর মধ্যে' || v === 'প্রাথমিক' || v.includes('৫ম') || v.includes('পিইসি') || v.includes('ইবতেদ') || v.includes('১ম') || v.includes('৪র্থ') || v.includes('নার্সারি') || v.includes('প্রাক-প্রাথমিক')) return 'ক্লাস ১-৫ এর মধ্যে';
    if (v === 'ক্লাস ৬-১২ এর মধ্যে' || v === 'মাধ্যমিক' || v === 'উচ্চ মাধ্যমিক' || v.includes('৬ষ্ঠ') || v.includes('৭ম') || v.includes('অষ্টম') || v.includes('জেএসসি') || v.includes('৯ম') || v.includes('এসএসসি') || v.includes('দাখিল') || v.includes('এইচএসসি') || v.includes('আলিম')) return 'ক্লাস ৬-১২ এর মধ্যে';
    if (v === 'ক্লাস ১৩ এর উপরে' || v.includes('স্নাতক') || v.includes('স্নাতকোত্তর') || v.includes('কামিল') || v.includes('ফাজিল') || v.includes('মাস্টার্স')) return 'ক্লাস ১৩ এর উপরে';
    return v;
  }

  function mapHeadEduToMemberEdu(headEdu) {
    const v = normalizeBn(String(headEdu || ''));
    if (!v || v === 'নিরক্ষর' || v === 'কোনো প্রাতিষ্ঠানিক শিক্ষা নেই') return 'অক্ষরজ্ঞানহীন';
    if (v === 'ক্লাস ১-৫ এর মধ্যে' || v === 'প্রাথমিক') return 'প্রাথমিক';
    if (v === 'ক্লাস ৬-১২ এর মধ্যে' || v === 'মাধ্যমিক' || v === 'এসএসসি / সমমান') return 'মাধ্যমিক';
    if (v === 'এইচএসসি / সমমান') return 'উচ্চ মাধ্যমিক';
    if (v === 'ক্লাস ১৩ এর উপরে' || v === 'স্নাতক / তদূর্ধ্ব') return 'স্নাতক';
    return v;
  }

  function isCloneIlliterateEdu(eduRaw) {
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.isIlliterateEducation === 'function') {
      return FC_HOUSEHOLD_DAG.isIlliterateEducation(eduRaw);
    }
    const e = normalizeBn(String(eduRaw || ''));
    return !e || e === 'নিরক্ষর' || e === 'অক্ষরজ্ঞানহীন' || e.includes('নিরক্ষর/') || e.includes('কোনো শিক্ষা প্রতিষ্ঠানে যায়নি') || e.includes('কোনো প্রাতিষ্ঠানিক শিক্ষা নেই');
  }

  function deriveCloneLiteracyFromEdu(eduRaw) {
    return isCloneIlliterateEdu(eduRaw) ? 'কোনোটিই পারেন না' : 'পড়তে ও লিখতে পারেন';
  }

  function mapStep8EduToPortalMemberEdu(step8Edu) {
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.mapStep8BucketToMemberEdu === 'function') {
      const mapped = FC_HOUSEHOLD_DAG.mapStep8BucketToMemberEdu(step8Edu);
      if (mapped !== undefined) return mapped;
    }
    const v = normalizeBn(String(step8Edu || ''));
    if (!v || v.includes('স্বামী নেই') || v === 'প্রযোজ্য নয়') return '';
    if (isCloneIlliterateEdu(v)) return 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
    if (v === 'ক্লাস ১-৫ এর মধ্যে' || v === 'প্রাথমিক') return '৫ম/পিইসি/ইবতেদায়ী';
    if (v === 'ক্লাস ৬-১২ এর মধ্যে' || v === 'মাধ্যমিক' || v === 'উচ্চ মাধ্যমিক') return 'এসএসসি / দাখিল / ও-লেভেল';
    if (v === 'ক্লাস ১৩ এর উপরে' || v === 'স্নাতক') return 'স্নাতক (সম্মান)';
    return v;
  }

  function syncSelfMemberFromStep8HeadEdu() {
    const headBucket = normalizeStep8Education($('s8HeadEdu')?.value || 'নিরক্ষর', false) || 'নিরক্ষর';
    const curSelfEdu = selfMemberOverrides.education || '';
    const curSelfBucket = curSelfEdu ? normalizeStep8Education(curSelfEdu, false) : '';
    if (!curSelfEdu || curSelfBucket !== headBucket) {
      selfMemberOverrides.education = mapStep8EduToPortalMemberEdu(headBucket) || 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
    }
    selfMemberOverrides.literacy = deriveCloneLiteracyFromEdu(selfMemberOverrides.education);
  }

  function syncStep8HeadEduFromSelfMember(eduVal) {
    const bucket = normalizeStep8Education(eduVal, false);
    if (bucket && $('s8HeadEdu')) {
      setSelectValueNormalized($('s8HeadEdu'), bucket);
      updateStep8Badge();
    }
  }

  function syncHusbandMembersFromStep8SpouseEdu() {
    const spBucket = normalizeStep8Education($('s8SpouseEdu')?.value || '', true);
    if (!spBucket || spBucket === 'স্বামী নেই/ প্রযোজ্য নয়') return false;
    let touched = false;
    membersList.forEach((m) => {
      if (!m || normalizeBn(m.relation) !== 'স্বামী') return;
      if (m.maritalStatus !== 'বিবাহিত') { m.maritalStatus = 'বিবাহিত'; touched = true; }
      if (m.gender !== 'পুরুষ') { m.gender = 'পুরুষ'; touched = true; }
      const curBucket = m.education ? normalizeStep8Education(m.education, true) : '';
      if (!m.education || curBucket !== spBucket) {
        m.education = mapStep8EduToPortalMemberEdu(spBucket) || 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
        touched = true;
      }
      const nextLit = deriveCloneLiteracyFromEdu(m.education);
      if (m.literacy !== nextLit) {
        m.literacy = nextLit;
        touched = true;
      }
    });
    return touched;
  }

  function syncStep8SpouseEduFromHusbandMember(m, forceOverrideUserEdited = false) {
    if (!m || normalizeBn(m.relation) !== 'স্বামী' || !$('s8SpouseEdu')) return false;
    if (!forceOverrideUserEdited && $('s8SpouseEdu').dataset?.userEdited === 'true') return false;
    const bucket = normalizeStep8Education(m.education || 'নিরক্ষর', true);
    if (bucket && bucket !== 'স্বামী নেই/ প্রযোজ্য নয়') {
      const ok = setSelectValueNormalized($('s8SpouseEdu'), bucket);
      if (ok) updateStep8Badge();
      return ok;
    }
    return false;
  }

  function updateS2ScannedSummary() {
    const box = $('s2ScannedSummary');
    if (!box) return;
    const nameBn = $('s2NameBn')?.value.trim() || '';
    const fatherBn = $('s2FatherBn')?.value.trim() || '';
    const motherBn = $('s2MotherBn')?.value.trim() || '';
    const isUnmarried = $('s2Marital')?.value === 'অবিবাহিত';
    const spouseBn = isUnmarried ? '' : ($('s2SpouseBn')?.value.trim() || '');
    const docNum = canonicalizeDocNumber($('s1DocNumber')?.value || '', $('s1Dob')?.value || '', $('s1DocType')?.value || 'nid');
    const dob = standardizeDate($('s1Dob')?.value || '');
    const age = computeAgeFromDob(dob);
    const gender = $('s1Gender')?.value || '';
    const wrapEl = $('s2AutoIdentityWrap');
    const isOpen = wrapEl && !wrapEl.classList.contains('is-collapsed') && !wrapEl.classList.contains('oa-hidden-auto');

    if (!nameBn && !docNum) {
      box.className = 'oa-scanned-summary empty';
      box.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <span>🪪 ধাপ ১ থেকে NID/BRC স্ক্যান করলে আবেদনকারীর নাম, পিতা-মাতা ও বয়স এখানে অটো দেখাবে।</span>
        <button type="button" id="btnToggleS2Edit" class="oa-btn oa-btn-outline oa-btn-sm">${isOpen ? '🙈 পরিচয় লুকান' : '✏️ ম্যানুয়ালি লিখুন'}</button>
      </div>`;
      return;
    }
    box.className = 'oa-scanned-summary';
    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <strong>🪪 স্ক্যান থেকে প্রাপ্ত পরিচয় (${escapeHtml(docNum || 'নম্বর বাকি')})</strong>
        <button type="button" id="btnToggleS2Edit" class="oa-btn oa-btn-outline oa-btn-sm">${isOpen ? '✅ সম্পাদনা শেষ' : '✏️ নাম/পিতা ঠিক করুন'}</button>
      </div>
      <div class="oa-scanned-grid">
        <div><small style="color:#64748b;">নাম:</small> <b>${escapeHtml(nameBn || '-')}</b></div>
        <div><small style="color:#64748b;">পিতা:</small> ${escapeHtml(fatherBn || '-')}</div>
        <div><small style="color:#64748b;">মাতা:</small> ${escapeHtml(motherBn || '-')}</div>
        <div><small style="color:#64748b;">জন্ম ও বয়স:</small> ${escapeHtml(dob || '-')} ${age ? `(${toBnDigits(age)} বছর)` : ''}</div>
        <div><small style="color:#64748b;">লিঙ্গ/ধর্ম:</small> ${escapeHtml(gender || '-')} / ${escapeHtml($('s2Religion')?.value || 'ইসলাম')}</div>
        <div><small style="color:#64748b;">স্বামী/স্ত্রী:</small> ${escapeHtml(spouseBn || '-')}</div>
      </div>
    `;
  }

  function buildSelfMemberEntry(existing = {}) {
    const canonDoc = canonicalizeDocNumber($('s1DocNumber')?.value || '', $('s1Dob')?.value || '', $('s1DocType')?.value || 'nid');
    const gender = $('s1Gender')?.value || existing.gender || 'নারী';
    const nameBn = $('s2NameBn')?.value.trim() || existing.nameBn || '';
    const nameEn = ($('s2NameEn')?.value.trim() || simpleBnToEnUpper(nameBn) || existing.nameEn || '').toUpperCase();
    const headBucket = normalizeStep8Education($('s8HeadEdu')?.value || '', false);
    const mappedPortalHeadEdu = mapStep8EduToPortalMemberEdu(headBucket) || mapHeadEduToMemberEdu($('s8HeadEdu')?.value);
    const overrideEdu = selfMemberOverrides.education || existing.education || '';
    const overrideMatchesHead = overrideEdu && headBucket && normalizeStep8Education(overrideEdu, false) === headBucket;
    const defaultEdu = (overrideMatchesHead ? overrideEdu : (mappedPortalHeadEdu || overrideEdu)) || 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
    const derivedLit = deriveCloneLiteracyFromEdu(defaultEdu);
    const isSelfStu = (selfMemberOverrides.isStudent || existing.isStudent || (defaultEdu === 'ছাত্র/ছাত্রী' ? 'হ্যাঁ' : 'না'));
    return {
      ...existing,
      relation: 'নিজে',
      nameBn,
      nameEn,
      fatherBn: $('s2FatherBn')?.value.trim() || existing.fatherBn || '',
      motherBn: $('s2MotherBn')?.value.trim() || existing.motherBn || '',
      docType: $('s1DocType')?.value || existing.docType || 'nid',
      docNum: canonDoc || existing.docNum || '',
      dob: standardizeDate($('s1Dob')?.value || '') || existing.dob || '',
      age: computeAgeFromDob($('s1Dob')?.value || '') || existing.age || '',
      gender,
      maritalStatus: $('s2Marital')?.value || existing.maritalStatus || 'বিবাহিত',
      religion: $('s2Religion')?.value || existing.religion || 'ইসলাম',
      literacy: derivedLit,
      education: defaultEdu,
      isStudent: isSelfStu,
      healthStatus: selfMemberOverrides.healthStatus || existing.healthStatus || (selfMemberOverrides.disability === 'হ্যাঁ' ? 'প্রতিবন্ধী' : 'কর্মক্ষম'),
      occupation: isSelfStu === 'হ্যাঁ'
        ? 'ছাত্র/ছাত্রী'
        : (selfMemberOverrides.occupation || existing.occupation || (gender === 'পুরুষ' ? 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)' : 'গৃহিণী')),
      annualIncome: isSelfStu === 'হ্যাঁ' ? '0' : (selfMemberOverrides.annualIncome ?? existing.annualIncome ?? '0'),
      incomePeriod: selfMemberOverrides.incomePeriod || existing.incomePeriod || 'yearly',
      incomeRawAmount: isSelfStu === 'হ্যাঁ' ? '0' : (selfMemberOverrides.incomeRawAmount ?? selfMemberOverrides.annualIncome ?? existing.incomeRawAmount ?? existing.annualIncome ?? '0'),
      livingAbroad: (selfMemberOverrides.livingAbroad || existing.livingAbroad || (/প্রবাসী|প্রবাসি|expat|abroad/i.test(String(selfMemberOverrides.occupation || existing.occupation || '')) ? 'হ্যাঁ' : 'না')),
      govtJob: isSelfStu === 'হ্যাঁ' ? 'না' : (selfMemberOverrides.govtJob || existing.govtJob || 'না'),
      disability: selfMemberOverrides.disability || existing.disability || 'না',
      safetyNet: selfMemberOverrides.safetyNet || existing.safetyNet || 'না',
      govCardType: selfMemberOverrides.govCardType ?? existing.govCardType ?? '',
      socialTraining: selfMemberOverrides.socialTraining || existing.socialTraining || 'না'
    };
  }

  function ensureMainApplicantAsMember1() {
    // Member 1 (নিজে) is auto-loaded from Main Applicant data; membersList stores dependents (Member 2+) only
    const canonDoc = canonicalizeDocNumber($('s1DocNumber')?.value || '', $('s1Dob')?.value || '', $('s1DocType')?.value || 'nid');
    membersList = (Array.isArray(membersList) ? membersList : []).filter((m) => {
      if (!m) return false;
      const rel = String(m.relation || '').trim();
      const mDoc = normalizeDigits(String(m.docNum || '')).replace(/[^0-9]/g, '');
      return !(rel === 'নিজে' || rel === 'নিজ' || (canonDoc && mDoc && mDoc === canonDoc));
    });
    return buildSelfMemberEntry({});
  }

  function getHouseholdWithSelfMembers() {
    const selfMem = buildSelfMemberEntry({});
    const deps = (Array.isArray(membersList) ? membersList : []).filter(
      (m) => m && m.relation !== 'নিজে' && m.relation !== 'নিজ'
    );
    return [selfMem, ...deps];
  }

  function renderMembers() {
    const selfMem = ensureMainApplicantAsMember1();
    const listEl = $('oaMembersList');
    const selfBoxEl = $('oaSelfMemberAutoCard');
    const badge = $('badgeStep9');
    const summaryEl = $('oaStep9MemberSummary');
    const totalHousehold = 1 + membersList.length;
    if (badge) badge.textContent = `${toBnDigits(totalHousehold)} জন (মূল + ${toBnDigits(membersList.length)} সদস্য)`;
    syncSmartStep8Children();

    const allHousehold = [selfMem, ...membersList];
    const docCounts = new Map();
    let minorCnt = 0;
    let missingDocCnt = 0;
    for (const m of allHousehold) {
      const d = normalizeDigits(String(m.docNum || '')).replace(/[^0-9]/g, '');
      if (d) docCounts.set(d, (docCounts.get(d) || 0) + 1);
      else missingDocCnt++;
      const ageN = parseInt(normalizeDigits(String(m.age || computeAgeFromDob(m.dob) || '')).replace(/[^0-9]/g, ''), 10);
      if (!isNaN(ageN) && ageN < 18) minorCnt++;
    }
    const dupDocs = Array.from(docCounts.entries()).filter(([, c]) => c > 1).map(([d]) => d);
    const s5TotalVal = Number($('s5Total')?.value || 0);
    const selfPopulated = Boolean((selfMem.nameBn || '').trim() || (selfMem.docNum || '').trim());
    const hasMismatch = (selfPopulated || membersList.length > 0) && s5TotalVal !== totalHousehold;
    const logicWarns = [];
    const appAgeNum = parseInt(normalizeDigits(String(selfMem.age || computeAgeFromDob(selfMem.dob) || '')).replace(/[^0-9]/g, ''), 10);
    membersList.forEach((m, i) => {
      const mAgeNum = parseInt(normalizeDigits(String(m.age || computeAgeFromDob(m.dob) || '')).replace(/[^0-9]/g, ''), 10);
      const rel = String(m.relation || '').trim();
      if (!isNaN(appAgeNum) && !isNaN(mAgeNum)) {
        if ((rel === 'পুত্র' || rel === 'কন্যা') && appAgeNum - mAgeNum < 12) {
          logicWarns.push(`সদস্য ${toBnDigits(i + 2)} (${rel}): বয়সের পার্থক্য ১২ বছরের কম`);
        }
        if ((rel === 'পিতা' || rel === 'মাতা') && mAgeNum - appAgeNum < 12) {
          logicWarns.push(`সদস্য ${toBnDigits(i + 2)} (${rel}): পিতা/মাতার বয়স ১২+ বেশি হওয়া উচিত`);
        }
      }
      if (!isNaN(mAgeNum) && mAgeNum < 14 && m.maritalStatus === 'বিবাহিত') {
        logicWarns.push(`সদস্য ${toBnDigits(i + 2)}: বয়স ${toBnDigits(mAgeNum)} অথচ বিবাহিত`);
      }
      if (m.docType === 'birth_certificate') {
        const bw = getCloneBrcWarningText('birth_certificate', m.docNum, m.dob);
        if (bw) logicWarns.push(`সদস্য ${toBnDigits(i + 2)}: ${bw.replace(/^⚠️\s*/, '')}`);
      }
    });

    if (summaryEl) {
      const warnState = dupDocs.length > 0 || hasMismatch || logicWarns.length > 0 || (selfPopulated && missingDocCnt > 0);
      summaryEl.className = `oa-member-summary-bar${warnState ? ' warn' : ''}`;
      const hints = [];
      if (dupDocs.length > 0) hints.push(`⚠️ ডুপ্লিকেট ID: ${dupDocs.join(', ')}`);
      if (hasMismatch) hints.push(`⚠️ ধাপ ৫-এ ${toBnDigits(s5TotalVal)} জন কিন্তু তালিকায় ${toBnDigits(totalHousehold)} জন`);
      if (logicWarns.length > 0) hints.push(`⚠️ ${logicWarns[0]}`);
      if (selfPopulated && missingDocCnt > 0) hints.push(`ℹ️ ${toBnDigits(missingDocCnt)} জনের NID/BRC বাকি`);
      summaryEl.innerHTML = `
        <span>👨‍👩‍👧‍👦 মোট খানা সদস্য: <b>${toBnDigits(totalHousehold)}</b> জন (১ম: মূল আবেদনকারী + ${toBnDigits(membersList.length)} জন সদস্য ২+) • শিশু (&lt;১৮): <b>${toBnDigits(minorCnt)}</b> জন</span>
        <span>${hints.length ? hints.map((h) => escapeHtml(h)).join(' • ') : '✅ সদস্য ১ অটো লোড — নির্ভরশীল সদস্য ২ থেকে যোগ করুন'}</span>
      `;
    }

    if (selfBoxEl) {
      const selfSafetyYes = selfMem.safetyNet === 'হ্যাঁ' || selfMem.safetyNet === 'হ্যা';
      const selfOccOpts = PORTAL_OCCUPATION_OPTIONS.includes(selfMem.occupation)
        ? PORTAL_OCCUPATION_OPTIONS
        : [selfMem.occupation, ...PORTAL_OCCUPATION_OPTIONS].filter(Boolean);
      const selfEduOpts = PORTAL_EDUCATION_OPTIONS.includes(selfMem.education)
        ? PORTAL_EDUCATION_OPTIONS
        : [selfMem.education, ...PORTAL_EDUCATION_OPTIONS].filter(Boolean);
      const selfCardOpts = ['', 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)', 'টিসিবি কার্ড', 'উপবৃত্তি কার্ড (শিক্ষা)', 'বয়স্ক ভাতা', 'বিধবা ভাতা', 'প্রতিবন্ধী ভাতা', 'ভিজিএফ / খাদ্য সহায়তা'];
      selfBoxEl.innerHTML = `
        <div class="oa-self-auto-hdr">
          <div class="oa-self-auto-title">
            <span class="oa-avatar-badge oa-avatar-badge--self">১</span>
            <div>
              <strong>সদস্য ১: ${escapeHtml(selfMem.nameBn || 'মূল আবেদনকারী (ধাপ ১/২ থেকে অটো লোড)')}</strong>
              <small>${escapeHtml(selfMem.nameEn || 'AUTO-SYNCED FROM STEP 1 & 2')}</small>
            </div>
          </div>
          <span class="oa-step-badge ok">✏️ মূল আবেদনকারী সম্পাদনাযোগ্য</span>
        </div>
        <div class="oa-self-auto-pills">
          <span>🪪 ID: <b>${escapeHtml(selfMem.docNum || 'বাকি')}</b></span>
          <span>🎂 জন্ম: <b>${escapeHtml(selfMem.dob || '-')}</b>${selfMem.age ? ` (${toBnDigits(selfMem.age)} বছর)` : ''}</span>
          <span>⚧ লিঙ্গ: <b>${escapeHtml(selfMem.gender || 'নারী')}</b></span>
          <span>💍 বৈবাহিক: <b>${escapeHtml(selfMem.maritalStatus || 'বিবাহিত')}</b></span>
        </div>
        <div class="oa-row-3" style="margin-top:8px; padding-top:8px; border-top:1px dashed #cbd5e1;">
          <div class="oa-field">
            <label>শিক্ষাগত যোগ্যতা* (খানা প্রধান সিঙ্ক)</label>
            <select data-self-field="education">
              ${selfEduOpts.map((ed) => `<option value="${escapeHtml(ed)}" ${selfMem.education === ed ? 'selected' : ''}>${escapeHtml(ed)}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>পড়তে লিখতে পারেন*</label>
            <select data-self-field="literacy">
              ${['পড়তে ও লিখতে পারেন', 'কোনোটিই পারেন না'].map((lit) => `<option value="${lit}" ${selfMem.literacy === lit ? 'selected' : ''}>${lit}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>নিজের পেশা</label>
            <select data-self-field="occupation">
              ${selfOccOpts.map((o) => `<option value="${escapeHtml(o)}" ${selfMem.occupation === o ? 'selected' : ''}>${escapeHtml(o === 'প্রবাসী' ? '✈️ প্রবাসী (অটো প্রবাসী গণনা)' : o)}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>নিজে বর্তমানে শিক্ষার্থী?</label>
            <select data-self-field="isStudent">
              <option value="না" ${selfMem.isStudent !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
              <option value="হ্যাঁ" ${selfMem.isStudent === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
            </select>
          </div>
          <div class="oa-field">
            <label>আয়ের ধরন ও পরিমাণ (৳ → বার্ষিক অটো)</label>
            <div style="display:flex; gap:4px;">
              <select data-self-field="incomePeriod" style="flex:0 0 92px; padding:4px;" ${selfMem.isStudent === 'হ্যাঁ' ? 'disabled' : ''}>
                <option value="yearly" ${(selfMem.incomePeriod || 'yearly') === 'yearly' ? 'selected' : ''}>বার্ষিক</option>
                <option value="monthly" ${selfMem.incomePeriod === 'monthly' ? 'selected' : ''}>মাসিক (×১২)</option>
                <option value="daily" ${selfMem.incomePeriod === 'daily' ? 'selected' : ''}>দৈনিক (×৩৬০)</option>
              </select>
              <input type="number" min="0" step="50" inputmode="numeric" data-self-field="incomeRawAmount" value="${escapeHtml(normalizeDigits(String(selfMem.incomeRawAmount ?? selfMem.annualIncome ?? '0')))}" ${selfMem.isStudent === 'হ্যাঁ' ? 'disabled' : ''} style="flex:1; min-width:72px;">
              <input type="hidden" data-self-field="annualIncome" value="${escapeHtml(normalizeDigits(String(selfMem.annualIncome ?? '0')))}">
            </div>
            <small data-self-income-hint style="font-size:0.7rem; color:#0f766e; font-weight:700; display:block; margin-top:2px;">${escapeHtml(formatIncomeCalcHint(selfMem.incomeRawAmount ?? selfMem.annualIncome ?? '0', selfMem.incomePeriod || 'yearly', selfMem.annualIncome ?? '0'))}</small>
          </div>
          <div class="oa-field">
            <label>নিজের স্বাস্থ্য অবস্থা</label>
            <select data-self-field="healthStatus">
              ${PORTAL_HEALTH_OPTIONS.map((status) => `<option value="${escapeHtml(status)}" ${selfMem.healthStatus === status ? 'selected' : ''}>${escapeHtml(status)}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>সরকারি চাকরি / এমপিও?</label>
            <select data-self-field="govtJob">
              <option value="না" ${selfMem.govtJob !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
              <option value="হ্যাঁ" ${selfMem.govtJob === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
            </select>
          </div>
          <div class="oa-field">
            <label>প্রতিবন্ধী?</label>
            <select data-self-field="disability">
              <option value="না" ${selfMem.disability !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
              <option value="হ্যাঁ" ${selfMem.disability === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
            </select>
          </div>
        </div>
        <div class="oa-row-3" style="margin-top:6px;">
          <div class="oa-field">
            <label>সামাজিক নিরাপত্তা ভাতা?</label>
            <select data-self-field="safetyNet">
              <option value="না" ${!selfSafetyYes ? 'selected' : ''}>নিরাপত্তা ভাতা: না</option>
              <option value="হ্যাঁ" ${selfSafetyYes ? 'selected' : ''}>নিরাপত্তা ভাতা: হ্যাঁ</option>
            </select>
          </div>
          <div class="oa-field" style="${selfSafetyYes ? '' : 'opacity:0.65;'}">
            <label>নিজের সরকারি কার্ড</label>
            <select data-self-field="govCardType">
              ${selfCardOpts.map((g) => `<option value="${escapeHtml(g)}" ${(selfMem.govCardType || '') === g ? 'selected' : ''}>${escapeHtml(g || 'প্রযোজ্য নয়')}</option>`).join('')}
            </select>
          </div>
        </div>
      `;
    }

    if (!listEl) return;
    if (membersList.length === 0) {
      listEl.innerHTML = `
        <div class="oa-members-empty">
          <div style="font-size:1.4rem;">👨‍👩‍👧‍👦</div>
          <div><b>এখনো কোনো অতিরিক্ত সদস্য (সদস্য ২+) যোগ করা হয়নি</b></div>
          <div style="font-size:0.78rem; color:#64748b;">সদস্য ১ (মূল আবেদনকারী) ধাপ ১ ও ২ থেকে অটো লোড হবে। স্বামী/স্ত্রী, সন্তান বা পিতা-মাতা যোগ করতে উপরের <b>"➕ নতুন সদস্য যোগ (সদস্য ২+)"</b> বা <b>"📷 সদস্য ২+ ক্যামেরা স্ক্যান"</b> চাপুন।</div>
        </div>
      `;
      return;
    }

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusedMidx = activeEl && listEl.contains?.(activeEl) ? activeEl.getAttribute?.('data-midx') : null;
    const focusedField = activeEl && listEl.contains?.(activeEl) ? activeEl.getAttribute?.('data-m-field') : null;
    const openExtraIdxSet = new Set();
    listEl.querySelectorAll('.oa-member-card').forEach((cardEl) => {
      const idxAttr = cardEl.getAttribute('data-midx');
      if (idxAttr !== null && cardEl.querySelector('.oa-member-extra-details')?.open) {
        openExtraIdxSet.add(Number(idxAttr));
      }
    });
    const depRelOptions = ['পিতা', 'মাতা', 'স্বামী', 'পুত্র', 'কন্যা', 'দাদা', 'দাদী', 'ভাই', 'বোন', 'শ্বশুর', 'শ্বাশুড়ি', 'দেবর', 'ননদ', 'ছেলের বউ', 'নাতি', 'নাতিন', 'জামাতা', 'বেতনভুক্ত গৃহকর্মী', 'অন্যান্য আত্মীয়', 'অনাত্মীয়'];
    listEl.innerHTML = membersList.map((m, idx) => {
      const memNum = idx + 2;
      const isHusbandRel = normalizeBn(m.relation || '') === 'স্বামী';
      if (isHusbandRel) {
        m.maritalStatus = 'বিবাহিত';
        m.gender = 'পুরুষ';
      }
      const isSafetyYes = m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা';
      const brcWarn = getCloneBrcWarningText(m.docType, m.docNum, m.dob);
      const eduOptions = PORTAL_EDUCATION_OPTIONS.includes(m.education) || !m.education
        ? PORTAL_EDUCATION_OPTIONS
        : [m.education, ...PORTAL_EDUCATION_OPTIONS];
      const curHealth = m.healthStatus || (m.disability === 'হ্যাঁ' ? 'প্রতিবন্ধী' : 'কর্মক্ষম');
      const healthOptions = PORTAL_HEALTH_OPTIONS.includes(curHealth)
        ? PORTAL_HEALTH_OPTIONS
        : [curHealth, ...PORTAL_HEALTH_OPTIONS];
      const relOptionsHtml = depRelOptions
        .concat(m.relation && m.relation !== 'নিজে' && m.relation !== 'নিজ' && !depRelOptions.includes(m.relation) ? [m.relation] : [])
        .map((rel) => `<option value="${escapeHtml(rel)}" ${m.relation === rel ? 'selected' : ''}>${escapeHtml(rel)}</option>`).join('');
      return `
      <div class="oa-member-card" data-midx="${idx}">
        <div class="oa-member-hdr">
          <span class="oa-member-title"><span class="oa-avatar-badge">${toBnDigits(memNum)}</span> সদস্য ${toBnDigits(memNum)}: ${escapeHtml(m.nameBn || 'নাম ফাঁকা')}</span>
          <button type="button" class="oa-btn oa-btn-danger oa-btn-sm" data-m-act="remove" data-midx="${idx}">🗑️ মুছুন</button>
        </div>
        <div class="oa-row-3">
          <div class="oa-field">
            <label>নাম (বাংলা)*</label>
            <input type="text" data-m-field="nameBn" data-midx="${idx}" value="${escapeHtml(m.nameBn)}">
          </div>
          <div class="oa-field">
            <label>নাম (ইংরেজি)</label>
            <input type="text" data-m-field="nameEn" data-midx="${idx}" value="${escapeHtml(m.nameEn)}" ${m.nameEnEdited ? 'data-user-edited="true"' : ''} style="text-transform:uppercase;">
          </div>
          <div class="oa-field">
            <label>সম্পর্ক*</label>
            <select data-m-field="relation" data-midx="${idx}">
              ${relOptionsHtml}
            </select>
          </div>
        </div>
        <div class="oa-row-3">
          <div class="oa-field">
            <label>সনদের ধরন</label>
            <select data-m-field="docType" data-midx="${idx}">
              <option value="nid" ${m.docType !== 'birth_certificate' ? 'selected' : ''}>NID</option>
              <option value="birth_certificate" ${m.docType === 'birth_certificate' ? 'selected' : ''}>জন্মনিবন্ধন নম্বর</option>
            </select>
          </div>
          <div class="oa-field">
            <label>NID / BRC নম্বর</label>
            <input type="text" data-m-field="docNum" data-midx="${idx}" value="${escapeHtml(m.docNum)}" inputmode="numeric">
            <small class="oa-brc-warn" data-brc-warn="${idx}" style="color:#b91c1c; font-weight:700; font-size:0.73rem; display:${brcWarn ? 'block' : 'none'}; margin-top:3px;">${escapeHtml(brcWarn)}</small>
          </div>
          <div class="oa-field">
            <label>জন্ম তারিখ</label>
            <input type="text" data-m-field="dob" data-midx="${idx}" value="${escapeHtml(m.dob)}" placeholder="DD/MM/YYYY">
          </div>
        </div>
        <div class="oa-row-3 oa-safety-box ${isSafetyYes ? 'active' : ''}">
          <div class="oa-field">
            <label>সামাজিক নিরাপত্তা কর্মসূচির আওতাভুক্ত?*</label>
            <select data-m-field="safetyNet" data-midx="${idx}">
              <option value="না" ${!isSafetyYes ? 'selected' : ''}>না</option>
              <option value="হ্যাঁ" ${isSafetyYes ? 'selected' : ''}>হ্যাঁ</option>
            </select>
          </div>
          <div class="oa-field" style="${isSafetyYes ? '' : 'opacity:0.65;'}">
            <label>সরকারি কার্ডের ধরণ*</label>
            <select data-m-field="govCardType" data-midx="${idx}">
              ${['', 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)', 'টিসিবি কার্ড', 'উপবৃত্তি কার্ড (শিক্ষা)', 'বয়স্ক ভাতা', 'বিধবা ভাতা', 'প্রতিবন্ধী ভাতা', 'ভিজিএফ / খাদ্য সহায়তা']
                .concat(m.govCardType && !['', 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)', 'টিসিবি কার্ড', 'উপবৃত্তি কার্ড (শিক্ষা)', 'বয়স্ক ভাতা', 'বিধবা ভাতা', 'প্রতিবন্ধী ভাতা', 'ভিজিএফ / খাদ্য সহায়তা'].includes(m.govCardType) ? [m.govCardType] : [])
                .map((g) => `<option value="${escapeHtml(g)}" ${(m.govCardType || '') === g ? 'selected' : ''}>${escapeHtml(g || 'প্রযোজ্য নয় / নির্বাচন করুন')}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>বয়স</label>
            <input type="number" data-m-field="age" data-midx="${idx}" value="${escapeHtml(m.age)}" min="0" max="125">
          </div>
        </div>
        <details class="oa-member-extra-details" ${isSafetyYes || isHusbandRel || openExtraIdxSet.has(idx) ? 'open' : ''}>
          <summary>⚙️ অতিরিক্ত তথ্য (লিঙ্গ, বৈবাহিক, শিক্ষা, স্বাস্থ্য, পেশা, পিতা-মাতা ও আয়)</summary>
          <div class="oa-member-extra-body">
            <div class="oa-row-3">
              <div class="oa-field">
                <label>লিঙ্গ</label>
                <select data-m-field="gender" data-midx="${idx}">
                  <option value="নারী" ${normalizeBn(m.gender) === 'নারী' ? 'selected' : ''}>নারী</option>
                  <option value="পুরুষ" ${normalizeBn(m.gender) === 'পুরুষ' ? 'selected' : ''}>পুরুষ</option>
                  <option value="হিজড়া" ${normalizeBn(m.gender) === normalizeBn('হিজড়া') ? 'selected' : ''}>হিজড়া</option>
                </select>
              </div>
              <div class="oa-field">
                <label>বৈবাহিক অবস্থা${isHusbandRel ? ' (স্বামী লকড)' : ''}</label>
                <select data-m-field="maritalStatus" data-midx="${idx}" ${isHusbandRel ? 'disabled title="খানাপ্রধানের সাথে সম্পর্ক স্বামী হলে বৈবাহিক অবস্থা সর্বদা বিবাহিত"' : ''}>
                  ${['বিবাহিত', 'অবিবাহিত', 'বিধবা', 'বিপত্নীক', 'তালাকপ্রাপ্ত']
                    .map((ms) => `<option value="${ms}" ${(isHusbandRel ? 'বিবাহিত' : m.maritalStatus) === ms ? 'selected' : ''}>${ms}</option>`).join('')}
                </select>
              </div>
              <div class="oa-field">
                <label>শিক্ষাগত যোগ্যতা*${isHusbandRel ? ' (স্বামীর শিক্ষা সিঙ্ক)' : ''}</label>
                <select data-m-field="education" data-midx="${idx}">
                  ${eduOptions
                    .map((ed) => `<option value="${escapeHtml(ed)}" ${m.education === ed ? 'selected' : ''}>${escapeHtml(ed)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="oa-row-3">
              <div class="oa-field">
                <label>জীবিকা / পেশা*</label>
                <select data-m-field="occupation" data-midx="${idx}">
                  ${(() => {
                    const occVal = m.occupation === 'ছাত্র' ? 'ছাত্র/ছাত্রী' : (m.occupation === 'শিশু' ? 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)' : (m.occupation === 'কৃষি' ? 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)' : (m.occupation || '')));
                    const opts = ['', ...PORTAL_OCCUPATION_OPTIONS];
                    if (occVal && !opts.includes(occVal)) opts.push(occVal);
                    return opts.map((o) => `<option value="${escapeHtml(o)}" ${occVal === o ? 'selected' : ''}>${escapeHtml(o === 'প্রবাসী' ? '✈️ প্রবাসী (অটো প্রবাসী গণনা)' : (o || 'নির্বাচন করুন'))}</option>`).join('');
                  })()}
                </select>
              </div>
              <div class="oa-field">
                <label>পিতার নাম (বাংলা)</label>
                <input type="text" data-m-field="fatherBn" data-midx="${idx}" value="${escapeHtml(m.fatherBn || '')}" placeholder="পিতার নাম (পোর্টাল *)">
              </div>
              <div class="oa-field">
                <label>মাতার নাম (বাংলা)</label>
                <input type="text" data-m-field="motherBn" data-midx="${idx}" value="${escapeHtml(m.motherBn || '')}" placeholder="মাতার নাম (পোর্টাল *)">
              </div>
            </div>
            <div class="oa-row-3">
              <div class="oa-field">
                <label>পড়তে লিখতে পারেন*</label>
                <select data-m-field="literacy" data-midx="${idx}">
                  ${['', 'পড়তে ও লিখতে পারেন', 'কোনোটিই পারেন না']
                    .map((l) => `<option value="${l}" ${(m.literacy || '') === l ? 'selected' : ''}>${l || 'স্বয়ংক্রিয়'}</option>`).join('')}
                </select>
              </div>
              <div class="oa-field">
                <label>বর্তমানে শিক্ষার্থী? (৩–৩৪ বছর)*</label>
                <select data-m-field="isStudent" data-midx="${idx}">
                  <option value="না" ${(m.isStudent !== 'হ্যাঁ' && m.isStudent !== 'হ্যা') ? 'selected' : ''}>না</option>
                  <option value="হ্যাঁ" ${(m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা') ? 'selected' : ''}>হ্যাঁ</option>
                </select>
              </div>
              <div class="oa-field">
                <label>স্বাস্থ্য অবস্থা/কর্মক্ষমতা*</label>
                <select data-m-field="healthStatus" data-midx="${idx}">
                  ${healthOptions
                    .map((hs) => `<option value="${escapeHtml(hs)}" ${curHealth === hs ? 'selected' : ''}>${escapeHtml(hs)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="oa-row-3">
              <div class="oa-field">
                <label>আয় — দৈনিক / মাসিক / বার্ষিক (৳)</label>
                <div style="display:flex; gap:4px;">
                  <select data-m-field="incomePeriod" data-midx="${idx}" style="flex:0 0 90px; padding:4px;">
                    <option value="yearly" ${(m.incomePeriod || 'yearly') === 'yearly' ? 'selected' : ''}>বার্ষিক</option>
                    <option value="monthly" ${m.incomePeriod === 'monthly' ? 'selected' : ''}>মাসিক (×১২)</option>
                    <option value="daily" ${m.incomePeriod === 'daily' ? 'selected' : ''}>দৈনিক (×৩৬০)</option>
                  </select>
                  <input type="number" data-m-field="incomeRawAmount" data-midx="${idx}" value="${escapeHtml(m.incomeRawAmount ?? m.annualIncome ?? '')}" min="0" placeholder="0" style="flex:1; min-width:68px;">
                </div>
                <small data-m-income-hint="${idx}" style="font-size:0.7rem; color:#0f766e; font-weight:700; display:block; margin-top:2px;">${escapeHtml(formatIncomeCalcHint(m.incomeRawAmount ?? m.annualIncome ?? '0', m.incomePeriod || 'yearly', m.annualIncome ?? '0'))}</small>
              </div>
              <div class="oa-field">
                <label>সরকারি চাকুরিজীবী/MPO?</label>
                <select data-m-field="govtJob" data-midx="${idx}">
                  <option value="না" ${m.govtJob !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
                  <option value="হ্যাঁ" ${m.govtJob === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
                </select>
              </div>
              <div class="oa-field">
                <label>প্রতিবন্ধী / রোগী?</label>
                <select data-m-field="disability" data-midx="${idx}">
                  <option value="না" ${m.disability !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
                  <option value="হ্যাঁ" ${m.disability === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
                </select>
              </div>
            </div>
            <div class="oa-row-3">
              <div class="oa-field">
                <label>সমাজসেবা প্রশিক্ষণ/সুবিধা?</label>
                <select data-m-field="socialTraining" data-midx="${idx}">
                  <option value="না" ${m.socialTraining !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
                  <option value="হ্যাঁ" ${m.socialTraining === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
                </select>
              </div>
              <div class="oa-field">
                <label>বিদেশে বসবাসরত?</label>
                <select data-m-field="livingAbroad" data-midx="${idx}">
                  <option value="না" ${m.livingAbroad !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
                  <option value="হ্যাঁ" ${m.livingAbroad === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
                </select>
              </div>
            </div>
          </div>
        </details>
      </div>
      `;
    }).join('');
    if (focusedMidx !== null && focusedField) {
      const nextEl = listEl.querySelector?.(`[data-midx="${focusedMidx}"][data-m-field="${focusedField}"]`);
      if (nextEl && typeof nextEl.focus === 'function') nextEl.focus();
    }
  }

  function smartSyncMemberEntry(m, changedField) {
    if (!m) return false;
    let reRender = false;
    const isIllitEdu = (rawEd) => {
      const e = normalizeBn(String(rawEd || ''));
      return !e || e === 'নিরক্ষর' || e === 'অক্ষরজ্ঞানহীন' || e.includes('নিরক্ষর/') || e.includes('কোনো শিক্ষা প্রতিষ্ঠানে যায়নি') || e.includes('কোনো প্রাতিষ্ঠানিক শিক্ষা নেই');
    };
    const r = normalizeBn(m.relation || '');
    // Rule 3: খানাপ্রধানের সাথে সম্পর্ক == স্বামী -> বৈবাহিক অবস্থা সর্বদা বিবাহিত
    if (r === 'স্বামী') {
      if (m.gender !== 'পুরুষ') { m.gender = 'পুরুষ'; reRender = true; }
      if (m.maritalStatus !== 'বিবাহিত') { m.maritalStatus = 'বিবাহিত'; reRender = true; }
    }
    if (changedField === 'relation') {
      if (['স্বামী', 'পুত্র', 'ছেলে', 'পিতা', 'বাবা', 'ভাই', 'দাদা', 'নানা', 'নাতি', 'শ্বশুর', 'চাচা', 'মামা', 'ফুফা', 'খালু', 'দেবর', 'ভাশুর', 'ভাসুর', 'জামাই', 'জামাতা'].includes(r) && m.gender !== 'পুরুষ') { m.gender = 'পুরুষ'; reRender = true; }
      else if (['স্ত্রী', 'কন্যা', 'মেয়ে', 'মেয়ে', 'মাতা', 'মা', 'বোন', 'দাদী', 'নানী', 'নাতিন', 'নাতনি', 'নাতনী', 'শাশুড়ি', 'শ্বাশুড়ি', 'শ্বাশুড়ি', 'শাশুড়ি', 'ছেলের বউ', 'পুত্রবধূ', 'বউমা', 'ননদ', 'জা'].includes(r) && m.gender !== 'নারী') { m.gender = 'নারী'; reRender = true; }
      if (r === 'স্বামী') {
        m.maritalStatus = 'বিবাহিত';
        reRender = true;
      } else if (['স্ত্রী', 'পিতা', 'মাতা', 'শ্বশুর', 'শ্বাশুড়ি', 'শ্বাশুড়ি', 'শাশুড়ি', 'শাশুড়ি', 'দাদা', 'দাদী', 'ছেলের বউ', 'জামাতা'].includes(r) && (!m.maritalStatus || m.maritalStatus === 'অবিবাহিত')) {
        m.maritalStatus = 'বিবাহিত';
        reRender = true;
      } else if (['পুত্র', 'ছেলে', 'কন্যা', 'মেয়ে', 'মেয়ে', 'নাতি', 'নাতিন', 'নাতনি', 'ভাই', 'বোন', 'দেবর', 'ননদ'].includes(r)) {
        const curAgeStr = normalizeDigits(String(m.age ?? '')).replace(/[^0-9]/g, '');
        const curAgeNum = curAgeStr !== '' ? parseInt(curAgeStr, 10) : NaN;
        if ((Number.isNaN(curAgeNum) || curAgeNum < 18) && m.maritalStatus === 'বিবাহিত') {
          m.maritalStatus = 'অবিবাহিত';
          reRender = true;
        }
      }
      if (['স্ত্রী', 'মাতা', 'ছেলের বউ', 'শ্বাশুড়ি', 'শ্বাশুড়ি'].includes(r) && (!m.occupation || m.occupation === 'ছাত্র' || m.occupation === 'ছাত্র/ছাত্রী')) {
        m.occupation = 'গৃহিণী';
        if (m.education === 'ছাত্র/ছাত্রী') m.education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
        if (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা') m.isStudent = 'না';
        reRender = true;
      } else if (['স্বামী', 'পিতা', 'জামাতা'].includes(r) && (m.occupation === 'ছাত্র' || m.occupation === 'ছাত্র/ছাত্রী')) {
        m.occupation = 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)';
        if (m.education === 'ছাত্র/ছাত্রী') m.education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
        if (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা') m.isStudent = 'না';
        reRender = true;
      } else if (r === 'বেতনভুক্ত গৃহকর্মী') {
        if (m.govtJob === 'হ্যাঁ') { m.govtJob = 'না'; reRender = true; }
      }
      if ((r === 'পুত্র' || r === 'কন্যা')) {
        const appGender = $('s1Gender')?.value || 'নারী';
        const appName = $('s2NameBn')?.value.trim() || '';
        const spouseName = $('s2SpouseBn')?.value.trim() || '';
        if (appGender === 'নারী') {
          if (!m.motherBn && appName) { m.motherBn = appName; reRender = true; }
          if (!m.fatherBn && spouseName) { m.fatherBn = spouseName; reRender = true; }
        } else {
          if (!m.fatherBn && appName) { m.fatherBn = appName; reRender = true; }
          if (!m.motherBn && spouseName) { m.motherBn = spouseName; reRender = true; }
        }
      }
      if ((r === 'স্বামী' || r === 'স্ত্রী') && m.nameBn && $('s2SpouseBn') && !$('s2SpouseBn').value.trim()) {
        $('s2SpouseBn').value = m.nameBn;
        if ($('s2SpouseEn')) $('s2SpouseEn').value = (m.nameEn || simpleBnToEnUpper(m.nameBn)).toUpperCase();
        updateS2ScannedSummary();
      }
    }

    const rawAgeStr = normalizeDigits(String(m.age ?? '')).replace(/[^0-9]/g, '');
    const ageNum = rawAgeStr !== '' ? parseInt(rawAgeStr, 10) : NaN;
    const isAge0To4 = !Number.isNaN(ageNum) && ageNum >= 0 && ageNum <= 4;

    // Rule 5: Age 0 to 4 year rules (infants 0-4 are NOT students)
    if (isAge0To4 && (changedField === 'dob' || changedField === 'age' || !changedField || changedField === 'isStudent' || changedField === 'education')) {
      if (r !== 'স্বামী' && r !== 'ছেলের বউ' && m.maritalStatus !== 'অবিবাহিত') m.maritalStatus = 'অবিবাহিত';
      m.literacy = 'কোনোটিই পারেন না';
      m.education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
      m.isStudent = 'না';
      m.occupation = 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)';
      m.healthStatus = (m.disability === 'হ্যাঁ' || normalizeBn(m.healthStatus || '') === 'প্রতিবন্ধী')
        ? 'প্রতিবন্ধী'
        : (ageNum <= 2 ? 'সম্পূর্ণ অক্ষম' : 'আংশিক কর্মক্ষম');
      m.annualIncome = '0';
      m.govtJob = 'না';
      reRender = true;
      return reRender;
    }
    if (r === 'ছেলের বউ') {
      if (m.gender !== 'নারী') { m.gender = 'নারী'; reRender = true; }
      if (!m.maritalStatus || m.maritalStatus === 'অবিবাহিত') { m.maritalStatus = 'বিবাহিত'; reRender = true; }
    }
    if (/বেসরকারি/.test(String(m.occupation || '')) && m.govtJob === 'হ্যাঁ') {
      m.govtJob = 'না';
      reRender = true;
    }

    if (changedField === 'education') {
      m.literacy = isIllitEdu(m.education) ? 'কোনোটিই পারেন না' : 'পড়তে ও লিখতে পারেন';
      if (m.education === 'ছাত্র/ছাত্রী') {
        m.isStudent = 'হ্যাঁ';
        m.occupation = 'ছাত্র/ছাত্রী';
        m.healthStatus = (m.disability === 'হ্যাঁ' || normalizeBn(m.healthStatus || '') === 'প্রতিবন্ধী') ? 'প্রতিবন্ধী' : 'কর্মক্ষম';
        m.annualIncome = '0';
        m.govtJob = 'না';
        if (m.safetyNet === 'হ্যাঁ' && !m.govCardType) m.govCardType = 'উপবৃত্তি কার্ড (শিক্ষা)';
      }
      reRender = true;
    }
    if (changedField === 'isStudent' || (!changedField && (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা'))) {
      if (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা') {
        // Rule 6: বর্তমানে শিক্ষার্থী? (৩–৩৪ বছর)* == হ্যা -> জীবিকা=ছাত্র/ছাত্রী, স্বাস্থ্য=কর্মক্ষম, আয়=0, সরকারি চাকরি=না
        m.literacy = 'পড়তে ও লিখতে পারেন';
        m.occupation = 'ছাত্র/ছাত্রী';
        m.healthStatus = (m.disability === 'হ্যাঁ' || normalizeBn(m.healthStatus || '') === 'প্রতিবন্ধী') ? 'প্রতিবন্ধী' : 'কর্মক্ষম';
        m.annualIncome = '0';
        m.govtJob = 'না';
        if (isIllitEdu(m.education)) m.education = 'ছাত্র/ছাত্রী';
        if (changedField === 'isStudent' && m.safetyNet !== 'না' && !m.govCardType) m.govCardType = 'উপবৃত্তি কার্ড (শিক্ষা)';
        reRender = true;
      } else if (changedField === 'isStudent' && m.isStudent === 'না') {
        if (m.occupation === 'ছাত্র' || m.occupation === 'ছাত্র/ছাত্রী') m.occupation = '';
        reRender = true;
      }
    }
    if (changedField === 'occupation') {
      if (isProbashiOccupation(m.occupation)) {
        m.livingAbroad = 'হ্যাঁ';
        m._abroadFromProbashi = true;
        m.govtJob = 'না';
        reRender = true;
      } else if (m._abroadFromProbashi) {
        m.livingAbroad = 'না';
        m._abroadFromProbashi = false;
        reRender = true;
      }
      if (/বেসরকারি|দিনমজুর|শ্রম|ব্যবসা|গৃহিণী|কৃষি|প্রযোজ্য|প্রবাসী|প্রবাসি|রিকশা|কর্মহীন/.test(String(m.occupation || '')) && m.govtJob === 'হ্যাঁ') {
        m.govtJob = 'না';
        reRender = true;
      }
      if (m.occupation === 'ছাত্র' || m.occupation === 'ছাত্র/ছাত্রী') {
        m.isStudent = 'হ্যাঁ';
        m.occupation = 'ছাত্র/ছাত্রী';
        m.healthStatus = (m.disability === 'হ্যাঁ' || normalizeBn(m.healthStatus || '') === 'প্রতিবন্ধী') ? 'প্রতিবন্ধী' : 'কর্মক্ষম';
        m.annualIncome = '0';
        m.incomeRawAmount = '0';
        m.govtJob = 'না';
        m.literacy = 'পড়তে ও লিখতে পারেন';
        reRender = true;
      } else if (['গৃহিণী', 'শিশু', 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)', 'কর্মহীন'].includes(m.occupation) && !m.annualIncome) {
        m.annualIncome = '0';
        m.incomeRawAmount = '0';
        reRender = true;
      }
    }
    if (changedField === 'incomePeriod' || changedField === 'incomeRawAmount') {
      const period = m.incomePeriod || 'yearly';
      const rawAmt = m.incomeRawAmount ?? m.annualIncome ?? '0';
      m.annualIncome = String(computeAnnualIncome(rawAmt, period));
    }
    if (changedField === 'disability') {
      if (m.disability === 'হ্যাঁ') {
        m.healthStatus = 'প্রতিবন্ধী';
        reRender = true;
      } else if (normalizeBn(m.healthStatus || '') === 'প্রতিবন্ধী') {
        m.healthStatus = 'কর্মক্ষম';
        reRender = true;
      }
    }
    if (changedField === 'safetyNet') {
      if (m.safetyNet === 'না' && m.govCardType) {
        m.govCardType = '';
        reRender = true;
      } else if ((m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা') && !m.govCardType) {
        m.govCardType = (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা')
          ? 'উপবৃত্তি কার্ড (শিক্ষা)'
          : 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)';
        reRender = true;
      }
    }
    if (changedField === 'govCardType' && m.govCardType && m.safetyNet !== 'হ্যাঁ') {
      m.safetyNet = 'হ্যাঁ';
      reRender = true;
    }
    if (changedField === 'dob' || changedField === 'age') {
      if (!Number.isNaN(ageNum)) {
        // Keep child marriages (<18 বিবাহিত) and ছেলের বউ intact for human confirmation instead of overwriting silently
        if (ageNum > 34 && (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা')) {
          m.isStudent = 'না';
          reRender = true;
        }
        if (ageNum >= 5 && ageNum <= 18 && (!m.occupation || m.occupation === 'শিশু' || m.occupation === 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)')) {
          m.education = 'ছাত্র/ছাত্রী';
          m.occupation = 'ছাত্র/ছাত্রী';
          m.healthStatus = (m.disability === 'হ্যাঁ') ? 'প্রতিবন্ধী' : 'কর্মক্ষম';
          m.annualIncome = '0';
          m.govtJob = 'না';
          m.literacy = 'পড়তে ও লিখতে পারেন';
          m.isStudent = 'হ্যাঁ';
          reRender = true;
        }
      }
    }
    return reRender;
  }

  function syncMemberCountsToStep5() {
    const selfMem = buildSelfMemberEntry({});
    const hasPopulatedMember = membersList.length > 0 || Boolean((selfMem.nameBn || '').trim() || (selfMem.docNum || '').trim());
    if (!hasPopulatedMember) return;
    const allMembers = getHouseholdWithSelfMembers();
    let male = 0, female = 0, trans = 0;
    let abroadMale = 0, abroadFemale = 0, abroadTrans = 0;
    let anyTraining = false;
    let anySafety = false;
    for (const m of allMembers) {
      const isAbroad = m.livingAbroad === 'হ্যাঁ' || m.livingAbroad === 'হ্যা' || isProbashiOccupation(m.occupation);
      const gNorm = normalizeBn(m.gender || '');
      if (gNorm === 'পুরুষ') { male++; if (isAbroad) abroadMale++; }
      else if (gNorm === normalizeBn('হিজড়া') || gNorm.includes('তৃতীয়') || gNorm.includes('তৃতীয়') || gNorm === 'অন্যান্য') { trans++; if (isAbroad) abroadTrans++; }
      else { female++; if (isAbroad) abroadFemale++; }
      if (m.socialTraining === 'হ্যাঁ' || m.socialTraining === 'হ্যা' || normalizeBn(m.govCardType || '').includes('সমাজসেবা ভাতা কার্ড')) anyTraining = true;
      if (m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা' || Boolean(String(m.govCardType || '').trim())) anySafety = true;
    }
    if ($('s5Male')) $('s5Male').value = String(male);
    if ($('s5Female')) $('s5Female').value = String(female);
    if ($('s5Trans')) $('s5Trans').value = String(trans);
    if ($('s5AbroadMale') && $('s5AbroadMale').dataset?.userEdited !== 'true') $('s5AbroadMale').value = String(abroadMale);
    if ($('s5AbroadFemale') && $('s5AbroadFemale').dataset?.userEdited !== 'true') $('s5AbroadFemale').value = String(abroadFemale);
    if ($('s5AbroadTrans') && $('s5AbroadTrans').dataset?.userEdited !== 'true') $('s5AbroadTrans').value = String(abroadTrans);
    if ($('s5Training') && $('s5Training').dataset?.userEdited !== 'true') $('s5Training').value = anyTraining ? 'হ্যাঁ' : 'না';
    if ($('s8SafetyNet') && $('s8SafetyNet').dataset?.userEdited !== 'true') $('s8SafetyNet').value = anySafety ? 'হ্যাঁ' : 'না';
    if ($('s8Labor') && $('s8Labor').dataset?.userEdited !== 'true' && typeof FC_HOUSEHOLD_DAG !== 'undefined') {
      const derivedLabor = FC_HOUSEHOLD_DAG.deriveLaborSectorFromMembers(allMembers);
      if (derivedLabor) setSelectValueNormalized($('s8Labor'), derivedLabor);
    }

    const husbandMem = membersList.find((m) => normalizeBn(m.relation) === 'স্বামী');
    if (husbandMem?.education && $('s8SpouseEdu') && $('s8SpouseEdu').dataset?.userEdited !== 'true') {
      const spBucket = normalizeStep8Education(husbandMem.education, true);
      if (spBucket) setSelectValueNormalized($('s8SpouseEdu'), spBucket);
    } else if (!husbandMem && $('s8SpouseEdu') && $('s8SpouseEdu').dataset?.userEdited !== 'true') {
      syncSmartStep8Marital();
    }
    syncSmartStep8Children();
    updateSection5Totals();
  }

  function collectFormPayload() {
    const docType = $('s1DocType').value;
    const dob = standardizeDate($('s1Dob').value);
    const canonDoc = canonicalizeDocNumber($('s1DocNumber').value, dob, docType);
    const ageComputed = dob ? computeAgeFromDob(dob) : '';
    if ($('s2Age')) $('s2Age').value = ageComputed ? `${toBnDigits(ageComputed)} বছর` : '';
    const nameBn = $('s2NameBn').value.trim();
    const nameEn = ($('s2NameEn').value.trim() || simpleBnToEnUpper(nameBn)).toUpperCase();
    const mobile = normalizeMobile($('s2Mobile').value);
    const permSame = $('s4PermSame').checked;

    const money = {
      food: Math.max(0, Number($('s10Food').value || 0) || 0),
      health: Math.max(0, Number($('s10Health').value || 0) || 0),
      education: Math.max(0, Number($('s10Edu').value || 0) || 0),
      income: Math.max(0, Number($('s10Income').value || 0) || 0),
      housing: Math.max(0, Number($('s10Housing').value || 0) || 0),
      clothing: Math.max(0, Number($('s10Clothing').value || 0) || 0),
      debt: Math.max(0, Number($('s10Debt').value || 0) || 0),
      savings: Math.max(0, Number($('s10Savings').value || 0) || 0),
      other: Math.max(0, Number($('s10Other').value || 0) || 0)
    };
    money.total = Object.values(money).reduce((a, b) => a + b, 0);

    const step1Done = Boolean(canonDoc.length >= 10 && dob);
    const step2Done = Boolean(nameBn && mobile.length === 11);
    const step4Done = Boolean($('s4Village').value.trim() && $('s4Postcode').value.trim());
    const step5Done = Number($('s5Total')?.value || 0) > 0;
    const step8Done = Number($('s8Rooms')?.value || 0) > 0 && Boolean($('s8TotalLand')?.value);
    const step9Done = Boolean(nameBn && canonDoc.length >= 10) || membersList.length > 0;
    const step10Done = money.total === 2500;
    let score = 0;
    if (step1Done) score += 15;
    if (step2Done) score += 15;
    if (Boolean(activeMedia.photoData)) score += 10;
    if (step4Done) score += 10;
    if (step5Done) score += 10;
    if (Boolean($('s6AccountType')?.value.trim())) score += 10;
    if (step8Done) score += 10;
    if (step9Done) score += 10;
    if (step10Done) score += 5;
    if (Boolean($('s12Consent')?.checked !== false)) score += 5;

    updateS2ScannedSummary();
    $('badgeStep1').textContent = step1Done ? 'সম্পন্ন ✅' : 'বাকি';
    $('badgeStep1').className = `oa-step-badge ${step1Done ? 'ok' : 'warn'}`;
    $('badgeStep2').textContent = step2Done
      ? 'সম্পন্ন ✅'
      : (!nameBn ? 'ধাপ ১ স্ক্যান বাকি' : '১১ ডিজিট মোবাইল দিন');
    $('badgeStep2').className = `oa-step-badge ${step2Done ? 'ok' : 'warn'}`;
    const hasUserPhoto = Boolean(activeMedia.photoData);
    const photoCount = [activeMedia.photoData, activeMedia.signatureData, activeMedia.houseData].filter(Boolean).length;
    $('badgeStep3').textContent = hasUserPhoto
      ? `ছবি প্রস্তুত (${toBnDigits(photoCount)}/৩) ✅`
      : (photoCount > 0 ? `আবেদনকারীর ছবি বাকি (${toBnDigits(photoCount)}/৩)` : 'ছবি বাকি');
    $('badgeStep3').className = `oa-step-badge ${hasUserPhoto ? 'ok' : 'warn'}`;
    const badge7 = $('badgeStep7');
    if (badge7) {
      const nomName = $('s7NomNameBn')?.value.trim() || '';
      badge7.textContent = nomName ? `✅ ${nomName}` : 'ঐচ্ছিক';
      badge7.className = `oa-step-badge ${nomName ? 'ok' : ''}`;
    }
    const consentAgreed = Boolean($('s12Consent')?.checked !== false);
    const badge11 = $('badgeStep11');
    if (badge11) {
      badge11.textContent = consentAgreed ? (activeGps ? 'GPS ও সম্মতি ✅' : 'সম্মতি ✅') : 'সম্মতি বাকি ⚠️';
      badge11.className = `oa-step-badge ${consentAgreed ? 'ok' : 'warn'}`;
    }
    $('oaReadinessText').textContent = `${toBnDigits(score)}%`;
    const fillEl = $('oaFooterProgressFill');
    if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, score))}%`;
    $('oaFooterAppId').textContent = canonDoc ? `ID: ${canonDoc}` : 'নতুন আবেদন';
    const doneFlags = {
      '1': step1Done,
      '2': step2Done,
      '3': Boolean(activeMedia.photoData),
      '4': step4Done,
      '5': Number($('s5Total')?.value || 0) > 0,
      '6': Boolean($('s6BankName')?.value.trim()),
      '7': Boolean($('s7NomNameBn')?.value.trim()),
      '8': step8Done,
      '9': membersList.length > 0,
      '10': step10Done,
      '11': consentAgreed
    };
    document.querySelectorAll('#oaStepPills [data-jump-step]').forEach((pill) => {
      const k = pill.getAttribute('data-jump-step');
      if (k && Object.prototype.hasOwnProperty.call(doneFlags, k)) {
        pill.classList.toggle('done', Boolean(doneFlags[k]));
      }
    });

    const effectiveCollector = (activeAppId && activeAppOriginalMeta?.collectorName)
      ? activeAppOriginalMeta.collectorName
      : ($('oaCollectorName').value.trim() || 'সজীব');
    const effectiveRoom = normalizeRoomCode((activeAppId && activeAppOriginalMeta?.roomCode)
      ? activeAppOriginalMeta.roomCode
      : ($('oaRoomCode').value.trim() || 'FC-101'));
    const totalHouseholdCount = Math.max(Number($('s5Total')?.value || 0) || 0, (nameBn || canonDoc) ? (1 + membersList.length) : membersList.length);
    const isEditingDraft = Boolean(activeAppId && (!activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft'));
    const resolvedAppId = (canonDoc.length >= 10 && (!activeAppId || /^(oa_|DRAFT_)/.test(activeAppId) || isEditingDraft))
      ? `APP_${canonDoc}`
      : (activeAppId || '');
    return {
      app_id: resolvedAppId,
      queue_status: activeAppOriginalMeta?.queueStatus || '',
      canonical_doc_number: canonDoc,
      doc_type: docType,
      dob,
      name_bn: nameBn,
      name_en: nameEn,
      mobile_number: mobile,
      draft_session_id: activeDraftSessionId || '',
      survey_session_id: cloneSurveyTimer?.sessionId || '',
      survey_started_at_ms: cloneSurveyTimer?.startedAtMs || 0,
      collector_name: effectiveCollector,
      room_code: effectiveRoom,
      readiness_pct: score,
      member_count: totalHouseholdCount,
      village: $('s4Village').value.trim(),
      lat: activeGps?.lat ?? null,
      lng: activeGps?.lng ?? null,
      accuracy: activeGps?.accuracy ?? null,
      geo_recorded_at: activeGps?.timestamp ? new Date(Number(activeGps.timestamp)).toISOString() : '',
      plus_code: activeGps?.plusCode ?? '',
      payload: {
        _manualOnlyMode: true,
        _customizedSteps: Array.from(customizedStepsSet),
        selfMember: (() => {
          const sm = buildSelfMemberEntry({});
          return {
            ...selfMemberOverrides,
            education: sm.education,
            literacy: sm.literacy,
            occupation: sm.occupation,
            healthStatus: sm.healthStatus,
            isStudent: sm.isStudent,
            annualIncome: sm.annualIncome,
            incomePeriod: sm.incomePeriod,
            incomeRawAmount: sm.incomeRawAmount,
            govtJob: sm.govtJob,
            disability: sm.disability,
            safetyNet: sm.safetyNet,
            govCardType: sm.govCardType,
            socialTraining: sm.socialTraining,
            livingAbroad: sm.livingAbroad
          };
        })(),
        step1: { docType, docNumber: canonDoc, dob, gender: $('s1Gender').value },
        step2: {
          nameBn,
          nameEn,
          fatherBn: $('s2FatherBn').value.trim(),
          fatherEn: ($('s2FatherEn').value.trim() || simpleBnToEnUpper($('s2FatherBn').value)).toUpperCase(),
          motherBn: $('s2MotherBn').value.trim(),
          motherEn: ($('s2MotherEn').value.trim() || simpleBnToEnUpper($('s2MotherBn').value)).toUpperCase(),
          spouseBn: $('s2Marital').value === 'অবিবাহিত' ? '' : $('s2SpouseBn').value.trim(),
          spouseEn: $('s2Marital').value === 'অবিবাহিত' ? '' : ($('s2SpouseEn').value.trim() || simpleBnToEnUpper($('s2SpouseBn').value)).toUpperCase(),
          maritalStatus: $('s2Marital').value,
          religion: $('s2Religion').value,
          mobile
        },
        step4: {
          division: $('s4Division').value.trim(),
          district: $('s4District').value.trim(),
          areaType: $('s4AreaType')?.value.trim() || SAJIB_DEFAULT_ADDRESS.areaType,
          upazila: $('s4Upazila').value.trim(),
          subLocation: $('s4SubLocation')?.value.trim() || SAJIB_DEFAULT_ADDRESS.subLocation,
          union: $('s4Union').value.trim(),
          ward: $('s4Ward').value.trim(),
          postcode: normalizeDigits($('s4Postcode').value).replace(/[^0-9]/g, ''),
          village: $('s4Village').value.trim(),
          permSame,
          permDivision: permSame ? $('s4Division').value.trim() : ($('s4PermDivision')?.value.trim() || ''),
          permDistrict: permSame ? $('s4District').value.trim() : ($('s4PermDistrict')?.value.trim() || ''),
          permAreaType: permSame ? ($('s4AreaType')?.value.trim() || SAJIB_DEFAULT_ADDRESS.areaType) : ($('s4PermAreaType')?.value.trim() || ''),
          permUpazila: permSame ? $('s4Upazila').value.trim() : ($('s4PermUpazila')?.value.trim() || ''),
          permSubLocation: permSame ? ($('s4SubLocation')?.value.trim() || SAJIB_DEFAULT_ADDRESS.subLocation) : ($('s4PermSubLocation')?.value.trim() || ''),
          permUnion: permSame ? $('s4Union').value.trim() : ($('s4PermUnion')?.value.trim() || ''),
          permWard: permSame ? $('s4Ward').value.trim() : ($('s4PermWard')?.value.trim() || ''),
          permPostcode: permSame ? normalizeDigits($('s4Postcode').value).replace(/[^0-9]/g, '') : normalizeDigits($('s4PermPostcode').value).replace(/[^0-9]/g, ''),
          permVillage: permSame ? $('s4Village').value.trim() : $('s4PermVillage').value.trim()
        },
        step5: {
          maleCount: Number($('s5Male').value || 0),
          femaleCount: Number($('s5Female').value || 0),
          transCount: Number($('s5Trans').value || 0),
          abroadMale: Number($('s5AbroadMale').value || 0),
          abroadFemale: Number($('s5AbroadFemale').value || 0),
          abroadTrans: Number($('s5AbroadTrans')?.value || 0),
          totalMembers: Number($('s5Total').value || 0),
          mfsAccount: $('s5Mfs').value,
          socialTraining: $('s5Training').value
        },
        step6: {
          accountType: $('s6AccountType').value,
          isBankAccount: $('s6AccountType').value === 'ব্যাংক অ্যাকাউন্ট' || $('s6AccountType').value === 'ব্যাংক হিসাব',
          ownership: $('s6Ownership').value,
          bankName: $('s6BankName').value.trim(),
          branchText: $('s6Branch').value.trim(),
          accountNumber: normalizeDigits($('s6AccountNumber').value).trim(),
          email: ($('s6Email')?.value || '').trim()
        },
        step7_nominee: {
          nameBn: $('s7NomNameBn').value.trim(),
          nameEn: ($('s7NomNameEn').value.trim() || simpleBnToEnUpper($('s7NomNameBn').value)).toUpperCase(),
          relation: $('s7NomRelation').value,
          docType: $('s7NomDocType')?.value || 'nid',
          docNumber: normalizeDigits($('s7NomDoc').value).replace(/[^0-9]/g, ''),
          dob: standardizeDate($('s7NomDob').value),
          mobile: normalizeMobile($('s7NomMobile').value)
        },
        step8_eligibility: {
          ethnic_minority: $('s8Ethnic').value,
          residence_location: $('s8Location').value,
          land_ownership: $('s8Ownership').value,
          rooms_val: $('s8Rooms').value,
          children_count: $('s8Children')?.value || '০',
          head_education: $('s8HeadEdu')?.value || 'নিরক্ষর',
          spouse_education: $('s8SpouseEdu')?.value || 'নিরক্ষর',
          total_land: $('s8TotalLand')?.value || '০.৫০ একর বা তার কম',
          separate_kitchen: $('s8Kitchen').value,
          separate_dining: $('s8Dining').value,
          floor_materials: Array.from(document.querySelectorAll('.s8-floor-cb:checked')).map((c) => c.value),
          roof_material: $('s8Roof').value,
          wall_material: $('s8Wall').value,
          water_source: $('s8Water').value,
          toilet_type: $('s8Toilet').value,
          cooking_fuel: $('s8Fuel').value,
          lpg_usage: $('s8LpgKg').value.trim(),
          electricity_source: $('s8Electricity').value,
          foreign_remittance: $('s8Remittance').value,
          labor_sector: $('s8Labor').value,
          diesel_usage: $('s8Diesel').value.trim(),
          safety_net: $('s8SafetyNet').value,
          assets_owned: Array.from(document.querySelectorAll('.s8-asset-cb:checked')).map((c) => c.value)
        },
        step9_members: membersList.map((m) => {
          const mDob = standardizeDate(m?.dob || '');
          const mDocType = m?.docType === 'birth_certificate' ? 'birth_certificate' : 'nid';
          const mDocNum = canonicalizeDocNumber(m?.docNum || '', mDob, mDocType);
          const isHus = normalizeBn(m?.relation || '') === 'স্বামী';
          return {
            ...m,
            docType: mDocType,
            docNum: mDocNum,
            dob: mDob,
            age: m?.age || computeAgeFromDob(mDob) || '',
            gender: isHus ? 'পুরুষ' : normalizeBn(m?.gender || 'নারী'),
            maritalStatus: isHus ? 'বিবাহিত' : (m?.maritalStatus || 'অবিবাহিত')
          };
        }),
        step10_money: money,
        step11_notes: {
          notes: $('s11Notes').value.trim(),
          entryUser: ($('s11EntryUser')?.value || '').trim() || $('oaCollectorName')?.value.trim() || '',
          gps: activeGps
        },
        step12_consent: {
          agreed: Boolean($('s12Consent')?.checked !== false)
        },
        _ocrStats: (typeof buildCloneOcrCorrectionStats === 'function' ? buildCloneOcrCorrectionStats({
          name_bn: nameBn,
          name_en: nameEn,
          father_name_bn: $('s2FatherBn')?.value.trim() || '',
          mother_name_bn: $('s2MotherBn')?.value.trim() || '',
          spouse_name_bn: $('s2SpouseBn')?.value.trim() || '',
          doc_number: canonDoc,
          dob
        }) : null)
      },
      media: { ...activeMedia }
    };
  }

  function clearAllUserEditedFlags() {
    document.querySelectorAll('.oa-wrap input, .oa-wrap select, .oa-wrap textarea').forEach((el) => {
      if (el.dataset) {
        delete el.dataset.userEdited;
        delete el.dataset.autoFilled;
      }
    });
  }

  function normalizeLoadedApplicationPayload(app, media = null) {
    const rawPayload = (app && typeof app.payload === 'object' && app.payload) ? app.payload : {};
    const s1Raw = rawPayload.step1 || {};
    const s2Raw = rawPayload.step2 || {};
    const s4Raw = rawPayload.step4 || {};
    const s5Raw = rawPayload.step5 || {};
    const s6Raw = rawPayload.step6 || {};
    const s7NomRaw = rawPayload.step7_nominee || {};

    // Normalize Step 8 eligibility from Clone schema (step8_eligibility) OR Portal backup schema (step7)
    const s8 = { ...(rawPayload.step8_eligibility && typeof rawPayload.step8_eligibility === 'object' ? rawPayload.step8_eligibility : {}) };
    if (rawPayload.step7 && typeof rawPayload.step7 === 'object') {
      const p7 = rawPayload.step7;
      if (!s8.rooms_val && p7.roomsVal !== undefined && p7.roomsVal !== '') s8.rooms_val = String(p7.roomsVal);
      if (!s8.head_education && p7.headEducation) s8.head_education = String(p7.headEducation);
      if (!s8.spouse_education && p7.spouseEducation) s8.spouse_education = String(p7.spouseEducation);
      const ans = p7.answers;
      if (ans && typeof ans === 'object' && !Array.isArray(ans)) {
        for (const [k, v] of Object.entries(ans)) {
          if (v === undefined || v === null || v === '') continue;
          if (s8[k] === undefined || s8[k] === '') s8[k] = v;
        }
      } else if (Array.isArray(ans)) {
        for (const row of ans) {
          const q = normalizeBn(String(row?.question || row?.label || ''));
          const val = row?.value ?? row?.answer ?? '';
          if (!q || !val) continue;
          if (!s8.ethnic_minority && q.includes('নৃগোষ্ঠী')) s8.ethnic_minority = String(val);
          else if (!s8.residence_location && (q.includes('বাসস্থান') || q.includes('অবস্থান'))) s8.residence_location = String(val);
          else if (!s8.land_ownership && q.includes('মালিকানা') && !q.includes('মোট জমি')) s8.land_ownership = String(val);
          else if (!s8.total_land && q.includes('জমি')) s8.total_land = String(val);
          else if (!s8.children_count && q.includes('শিশু')) s8.children_count = String(val);
          else if (!s8.separate_kitchen && q.includes('রান্নাঘর')) s8.separate_kitchen = String(val);
          else if (!s8.separate_dining && q.includes('খাবার ঘর')) s8.separate_dining = String(val);
          else if (!s8.roof_material && q.includes('ছাদ')) s8.roof_material = String(val);
          else if (!s8.wall_material && q.includes('দেয়াল')) s8.wall_material = String(val);
          else if (!s8.water_source && q.includes('পানি')) s8.water_source = String(val);
          else if (!s8.toilet_type && (q.includes('পায়খানা') || q.includes('ল্যাট্রিন'))) s8.toilet_type = String(val);
          else if (!s8.cooking_fuel && q.includes('জ্বালানি')) s8.cooking_fuel = String(val);
          else if (!s8.electricity_source && q.includes('বিদ্যুৎ')) s8.electricity_source = String(val);
          else if (!s8.foreign_remittance && (q.includes('বিদেশ') || q.includes('রেমিট্যান্স'))) s8.foreign_remittance = String(val);
          else if (!s8.labor_sector && q.includes('শ্রমিক')) s8.labor_sector = String(val);
          else if (!s8.safety_net && q.includes('ভাতা')) s8.safety_net = String(val);
          else if (!s8.floor_materials && (q.includes('মেঝে') || q.includes('ফ্লোর'))) s8.floor_materials = Array.isArray(val) ? val : String(val).split(',').map((x) => x.trim()).filter(Boolean);
          else if (!s8.assets_owned && q.includes('পরিসম্পদ')) s8.assets_owned = Array.isArray(val) ? val : String(val).split(',').map((x) => x.trim()).filter(Boolean);
        }
      }
    }

    // Normalize Members from step9_members OR step8_members (array or { members: [...] }) OR members
    const rawMembersSource = (Array.isArray(rawPayload.step9_members) && rawPayload.step9_members.length)
      ? rawPayload.step9_members
      : (Array.isArray(rawPayload.step8_members) && rawPayload.step8_members.length)
        ? rawPayload.step8_members
        : (Array.isArray(rawPayload.step8_members?.members) && rawPayload.step8_members.members.length)
          ? rawPayload.step8_members.members
          : (Array.isArray(rawPayload.members) ? rawPayload.members : []);

    const normMember = (m) => {
      if (!m || typeof m !== 'object') return null;
      const docType = (m.docType || m.doc_type) === 'birth_certificate' ? 'birth_certificate' : 'nid';
      const dob = standardizeDate(m.dob || m.birth_date || '');
      const rawDoc = String(m.docNum || m.docNumber || m.doc_number || m.nid || m.birth_reg_no || '').trim();
      const docNum = rawDoc ? canonicalizeDocNumber(rawDoc, dob, docType) : '';
      const nameBn = String(m.nameBn || m.name_bn || '').trim();
      const nameEn = String(m.nameEn || m.name_en || '').trim().toUpperCase();
      return {
        ...m,
        nameBn,
        nameEn,
        nameEnEdited: Boolean(nameEn),
        relation: String(m.relation || '').trim() || 'অন্যান্য আত্মীয়',
        docType,
        docNum,
        dob,
        age: m.age || (dob ? computeAgeFromDob(dob) : '') || '',
        gender: normalizeBn(m.gender || 'নারী'),
        maritalStatus: String(m.maritalStatus || m.marital_status || 'অবিবাহিত').trim(),
        education: String(m.education || '').trim(),
        literacy: String(m.literacy || '').trim(),
        occupation: String(m.occupation || '').trim(),
        isStudent: String(m.isStudent || m.is_student || 'না').trim(),
        annualIncome: String(m.annualIncome ?? m.annual_income ?? '0'),
        incomePeriod: m.incomePeriod || 'yearly',
        incomeRawAmount: String(m.incomeRawAmount ?? m.annualIncome ?? m.annual_income ?? '0'),
        healthStatus: String(m.healthStatus || m.health_status || '').trim(),
        govtJob: String(m.govtJob || m.govt_job || 'না').trim(),
        disability: String(m.disability || 'না').trim(),
        safetyNet: String(m.safetyNet || m.safety_net || 'না').trim(),
        govCardType: String(m.govCardType || m.gov_card_type || '').trim(),
        fatherBn: String(m.fatherBn || m.father_name_bn || '').trim(),
        motherBn: String(m.motherBn || m.mother_name_bn || '').trim(),
        livingAbroad: String(m.livingAbroad || m.living_abroad || 'না').trim()
      };
    };

    const normalizedAllMembers = rawMembersSource.map(normMember).filter(Boolean);
    const appCanonDoc = canonicalizeDocNumber(
      s1Raw.docNumber || app.canonicalDocNumber || app.canonical_doc_number || '',
      s1Raw.dob || app.dob || '',
      s1Raw.docType || app.docType || app.doc_type || 'nid'
    );
    let selfFromList = null;
    const dependents = [];
    for (const m of normalizedAllMembers) {
      const rel = String(m.relation || '').trim();
      const mDoc = normalizeDigits(String(m.docNum || '')).replace(/[^0-9]/g, '');
      const isSelf = rel === 'নিজে' || rel === 'নিজ' || (appCanonDoc && mDoc && mDoc === appCanonDoc);
      if (isSelf) {
        if (!selfFromList) selfFromList = m;
      } else {
        dependents.push(m);
      }
    }

    const selfMember = (rawPayload.selfMember && typeof rawPayload.selfMember === 'object')
      ? { ...rawPayload.selfMember }
      : (selfFromList ? {
          education: selfFromList.education || '',
          literacy: selfFromList.literacy || '',
          occupation: selfFromList.occupation || '',
          healthStatus: selfFromList.healthStatus || '',
          isStudent: selfFromList.isStudent || 'না',
          annualIncome: selfFromList.annualIncome || '0',
          incomePeriod: selfFromList.incomePeriod || 'yearly',
          incomeRawAmount: selfFromList.incomeRawAmount || selfFromList.annualIncome || '0',
          govtJob: selfFromList.govtJob || 'না',
          disability: selfFromList.disability || 'না',
          safetyNet: selfFromList.safetyNet || 'না',
          govCardType: selfFromList.govCardType || '',
          livingAbroad: selfFromList.livingAbroad || 'না'
        } : {});

    // Normalize Step 10 money from step10_money OR portal backup step9_money
    const rawMoney = (rawPayload.step10_money && typeof rawPayload.step10_money === 'object')
      ? rawPayload.step10_money
      : ((rawPayload.step9_money && typeof rawPayload.step9_money === 'object') ? rawPayload.step9_money : {});
    const moneySum = ['food', 'health', 'education', 'income', 'housing', 'clothing', 'debt', 'savings', 'other']
      .reduce((acc, k) => acc + Math.max(0, Number(rawMoney[k] || 0) || 0), 0);
    const s10 = moneySum > 0 ? rawMoney : null;

    // Normalize Step 11 notes / entryUser / gps from step11_notes OR portal backup step10_user / payload.gps
    const s11 = { ...(rawPayload.step11_notes && typeof rawPayload.step11_notes === 'object' ? rawPayload.step11_notes : {}) };
    if (!s11.entryUser && rawPayload.step10_user && typeof rawPayload.step10_user === 'object') {
      const f = rawPayload.step10_user.fields || {};
      s11.entryUser = String(rawPayload.step10_user.entryUser || f.entryUser || f.name || '').trim();
    }
    if (!s11.gps && rawPayload.gps && typeof rawPayload.gps === 'object') {
      s11.gps = rawPayload.gps;
    }

    // Normalize media across explicit media arg, app.media, payload.media, or payload.step3
    const pMedia = (rawPayload.media && typeof rawPayload.media === 'object') ? rawPayload.media : {};
    const aMedia = (app.media && typeof app.media === 'object') ? app.media : {};
    const s3 = (rawPayload.step3 && typeof rawPayload.step3 === 'object') ? rawPayload.step3 : {};
    const pickMedia = (val) => {
      const s = String(val || '').trim();
      if (!s || s === '[cached]') return '';
      if (s.startsWith('data:image/') || /^https?:\/\//i.test(s)) return s;
      return '';
    };
    const resolvedMedia = {
      photoData: pickMedia(media?.photoData || media?.photo_data || aMedia.photoData || pMedia.photoData || s3.photoUrl),
      signatureData: pickMedia(media?.signatureData || media?.signature_data || aMedia.signatureData || pMedia.signatureData || s3.signatureUrl),
      houseData: pickMedia(media?.houseData || media?.house_data || aMedia.houseData || pMedia.houseData || s3.houseUrl),
      nidFrontData: pickMedia(media?.nidFrontData || media?.nid_front_data || aMedia.nidFrontData || pMedia.nidFrontData)
    };

    const s6AccountType = s6Raw.accountType
      || s6Raw.accountTypeText
      || (s6Raw.isBankAccount === false ? 'এমএফএস' : (s6Raw.isBankAccount === true ? 'ব্যাংক অ্যাকাউন্ট' : ''));

    const consentAgreed = rawPayload.step12_consent?.agreed !== undefined
      ? rawPayload.step12_consent.agreed !== false
      : (rawPayload.step11_consent?.agreed !== undefined ? rawPayload.step11_consent.agreed !== false : true);

    return {
      rawPayload,
      s1: s1Raw,
      s2: s2Raw,
      s4: s4Raw,
      s5: s5Raw,
      s6: { ...s6Raw, accountType: s6AccountType },
      s7: s7NomRaw,
      s8,
      s10,
      s11,
      selfMember,
      dependents,
      consentAgreed,
      resolvedMedia,
      appCanonDoc
    };
  }

  function applyApplicationToForm(app, media = null, options = {}) {
    if (!app) return;
    isHydratingForm = true;
    try {
      const norm = normalizeLoadedApplicationPayload(app, media);
      const p = norm.rawPayload;
      const s1 = norm.s1;
      const s2 = norm.s2;
      const s4 = norm.s4;
      const s5 = norm.s5;
      const s6 = norm.s6;
      selfMemberOverrides = norm.selfMember;
      const s7 = norm.s7;
      const s8 = norm.s8;
      const s10 = norm.s10;
      const s11 = norm.s11;

      clearAllUserEditedFlags();
      pendingOcrReviewGate = false;
      oaApplicantOcrSnapshot = null;
      if ($('oaOcrVerifyGate')) $('oaOcrVerifyGate').style.display = 'none';
      if ($('chkOcrVerifiedGate')) $('chkOcrVerifiedGate').checked = false;
      showBanner($('oaOcrStatus'), '');
      showBanner($('oaDupWarning'), '');
      showBanner($('oaSaveStatusBanner'), '');
      showBanner($('oaMemberOcrStatus'), '');

      activeAppId = app.appId || app.app_id || '';
      justSubmittedForm = false;
      const loadedRoom = app.roomCode || app.room_code ? normalizeRoomCode(app.roomCode || app.room_code) : '';
      const loadedCollector = String(app.collectorName || app.collector_name || '').trim();
      activeAppOriginalMeta = activeAppId ? {
        collectorName: loadedCollector,
        roomCode: loadedRoom,
        canonicalDocNumber: norm.appCanonDoc || normalizeDigits(app.canonicalDocNumber || app.canonical_doc_number || s1.docNumber || '').replace(/[^0-9]/g, ''),
        queueStatus: app.queueStatus || app.queue_status || 'draft'
      } : null;
      activeDraftScope = getCloneDraftScope(
        loadedRoom || $('oaRoomCode')?.value,
        loadedCollector || $('oaCollectorName')?.value
      );
      activeDraftSessionId = app.draft_session_id || p.draft_session_id || makeCloneSessionId('oa');
      isUntouchedBootDraft = Boolean(options?.isBootHydration);
      hasUnsavedFormEdits = false;
      activeDraftDirty = Boolean(activeAppId || hasMeaningfulFormWork({ ...app, payload: p, media: norm.resolvedMedia }));
      activateCloneSurveyTimer(activeDraftScope, activeDraftSessionId);
      customizedStepsSet = new Set(Array.isArray(p._customizedSteps) ? p._customizedSteps : []);
      customizedStepsSet.add('step8_eligibility');

      // Step 1
      $('s1DocType').value = s1.docType || app.docType || app.doc_type || 'nid';
      $('s1DocNumber').value = s1.docNumber || app.canonicalDocNumber || app.canonical_doc_number || '';
      $('s1Dob').value = s1.dob || app.dob || '';
      setSelectValueNormalized($('s1Gender'), s1.gender || 'নারী');

      // Step 2
      $('s2NameBn').value = s2.nameBn || app.applicantNameBn || app.applicant_name_bn || app.name_bn || '';
      $('s2NameEn').value = s2.nameEn || app.applicantNameEn || app.applicant_name_en || app.name_en || '';
      $('s2FatherBn').value = s2.fatherBn || '';
      $('s2FatherEn').value = s2.fatherEn || '';
      $('s2MotherBn').value = s2.motherBn || '';
      $('s2MotherEn').value = s2.motherEn || '';
      setSelectValueNormalized($('s2Marital'), s2.maritalStatus || 'বিবাহিত');
      setSelectValueNormalized($('s2Religion'), s2.religion || 'ইসলাম');
      $('s2Mobile').value = s2.mobile || app.mobileNumber || app.mobile_number || '';
      $('s2SpouseBn').value = s2.spouseBn || '';
      $('s2SpouseEn').value = s2.spouseEn || '';
      if ($('s2Nationality')) $('s2Nationality').value = 'বাংলাদেশী';
      const computedAge = computeAgeFromDob($('s1Dob').value);
      if ($('s2Age')) $('s2Age').value = computedAge ? `${toBnDigits(computedAge)} বছর` : '';

      // Step 4 (Address)
      $('s4Division').value = s4.division || SAJIB_DEFAULT_ADDRESS.division;
      $('s4District').value = s4.district || SAJIB_DEFAULT_ADDRESS.district;
      if ($('s4AreaType')) $('s4AreaType').value = s4.areaType || SAJIB_DEFAULT_ADDRESS.areaType;
      $('s4Upazila').value = s4.upazila || SAJIB_DEFAULT_ADDRESS.upazila;
      if ($('s4SubLocation')) $('s4SubLocation').value = s4.subLocation || SAJIB_DEFAULT_ADDRESS.subLocation;
      $('s4Union').value = s4.union || SAJIB_DEFAULT_ADDRESS.union;
      $('s4Ward').value = s4.ward || SAJIB_DEFAULT_ADDRESS.ward;
      $('s4Postcode').value = s4.postcode || SAJIB_DEFAULT_ADDRESS.postcode;
      setCloneVillageValue(s4.village || app.village || SAJIB_DEFAULT_ADDRESS.village);
      $('s4PermSame').checked = s4.permSame !== false;
      if ($('s4PermDivision')) $('s4PermDivision').value = s4.permDivision || s4.division || SAJIB_DEFAULT_ADDRESS.division;
      if ($('s4PermDistrict')) $('s4PermDistrict').value = s4.permDistrict || s4.district || SAJIB_DEFAULT_ADDRESS.district;
      if ($('s4PermAreaType')) $('s4PermAreaType').value = s4.permAreaType || s4.areaType || SAJIB_DEFAULT_ADDRESS.areaType;
      if ($('s4PermUpazila')) $('s4PermUpazila').value = s4.permUpazila || s4.upazila || SAJIB_DEFAULT_ADDRESS.upazila;
      if ($('s4PermSubLocation')) $('s4PermSubLocation').value = s4.permSubLocation || s4.subLocation || SAJIB_DEFAULT_ADDRESS.subLocation;
      if ($('s4PermUnion')) $('s4PermUnion').value = s4.permUnion || s4.union || SAJIB_DEFAULT_ADDRESS.union;
      if ($('s4PermWard')) $('s4PermWard').value = s4.permWard || s4.ward || SAJIB_DEFAULT_ADDRESS.ward;
      $('s4PermPostcode').value = s4.permPostcode || s4.postcode || SAJIB_DEFAULT_ADDRESS.postcode;
      $('s4PermVillage').value = s4.permVillage || s4.village || app.village || SAJIB_DEFAULT_ADDRESS.village;

      // Members first so Step 5 counts can cleanly derive if portal backup stored 0/0/0
      membersList = norm.dependents;
      const hydratedSelf = ensureMainApplicantAsMember1({ syncPrimary: true });
      const rawS5Sum = Math.max(0, Number(s5.maleCount || 0)) + Math.max(0, Number(s5.femaleCount || 0)) + Math.max(0, Number(s5.transCount || 0));
      if (rawS5Sum > 0) {
        $('s5Male').value = String(Math.max(0, Number(s5.maleCount ?? 0)));
        $('s5Female').value = String(Math.max(0, Number(s5.femaleCount ?? 0)));
        $('s5Trans').value = String(Math.max(0, Number(s5.transCount ?? 0)));
      } else {
        const allM = [hydratedSelf, ...membersList];
        let mCnt = 0; let fCnt = 0; let tCnt = 0;
        for (const mem of allM) {
          const g = normalizeBn(mem?.gender || 'নারী');
          if (g === 'পুরুষ') mCnt++;
          else if (g.includes('হিজ')) tCnt++;
          else fCnt++;
        }
        $('s5Male').value = String(mCnt);
        $('s5Female').value = String(fCnt);
        $('s5Trans').value = String(tCnt);
      }
      $('s5AbroadMale').value = String(Math.max(0, Number(s5.abroadMale ?? 0)));
      $('s5AbroadFemale').value = String(Math.max(0, Number(s5.abroadFemale ?? 0)));
      if ($('s5AbroadTrans')) $('s5AbroadTrans').value = String(Math.max(0, Number(s5.abroadTrans ?? 0)));
      setSelectValueNormalized($('s5Mfs'), s5.mfsAccount || 'নগদ');
      setSelectValueNormalized($('s5Training'), s5.socialTraining || 'না');

      // Step 6 (always reset to defaults before applying so no stale values leak from previous form)
      const defAccType = s6.accountType || 'ব্যাংক অ্যাকাউন্ট';
      setSelectValueNormalized($('s6AccountType'), defAccType);
      setSelectValueNormalized($('s6Ownership'), s6.ownership || 'নিজ');
      $('s6BankName').value = s6.bankName || (/এমএফএস|mfs/i.test(defAccType) ? ($('s5Mfs')?.value || 'নগদ') : 'সোনালী ব্যাংক');
      $('s6Branch').value = s6.branchText || (/এমএফএস|mfs/i.test(defAccType) ? '' : 'মাছপাড়া শাখা');
      $('s6AccountNumber').value = s6.accountNumber || '';
      if ($('s6Email')) $('s6Email').value = s6.email || '';

      // Step 7 (Nominee — reset relation cleanly)
      $('s7NomNameBn').value = s7.nameBn || '';
      $('s7NomNameEn').value = s7.nameEn || '';
      setSelectValueNormalized($('s7NomRelation'), s7.relation || 'স্বামী');
      if ($('s7NomDocType')) $('s7NomDocType').value = s7.docType || 'nid';
      $('s7NomDoc').value = s7.docNumber || '';
      $('s7NomDob').value = s7.dob || '';
      $('s7NomMobile').value = s7.mobile || '';

      // Step 8 (Eligibility — always reset every dropdown to baseline default when omitted so no stale leakage occurs)
      const noSpouseNow = /বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test($('s2Marital')?.value || '') || normalizeBn($('s1Gender')?.value || '') === 'পুরুষ';
      setSelectValueNormalized($('s8Ethnic'), s8.ethnic_minority || 'না');
      setSelectValueNormalized($('s8Location'), s8.residence_location || 'ইউনিয়ন/পল্লী এলাকায়');
      setSelectValueNormalized($('s8Ownership'), s8.land_ownership || 'নিজস্ব');
      $('s8Rooms').value = s8.rooms_val || '2';
      if ($('s8Children')) setSelectValueNormalized($('s8Children'), s8.children_count || '০');
      if ($('s8HeadEdu')) setSelectValueNormalized($('s8HeadEdu'), normalizeStep8Education(s8.head_education || 'নিরক্ষর', false));
      if ($('s8SpouseEdu')) {
        setSelectValueNormalized($('s8SpouseEdu'), normalizeStep8Education(s8.spouse_education || (noSpouseNow ? 'স্বামী নেই/ প্রযোজ্য নয়' : 'নিরক্ষর'), true));
      }
      if ($('s8TotalLand')) setSelectValueNormalized($('s8TotalLand'), s8.total_land || '০.৫০ একর বা তার কম');
      setSelectValueNormalized($('s8Kitchen'), s8.separate_kitchen || 'হ্যাঁ');
      setSelectValueNormalized($('s8Dining'), s8.separate_dining || 'না');
      const normFloors = new Set((Array.isArray(s8.floor_materials) && s8.floor_materials.length ? s8.floor_materials : ['মাটি']).map((v) => normalizeBn(v)));
      document.querySelectorAll('.s8-floor-cb').forEach((cb) => {
        cb.checked = normFloors.has(normalizeBn(cb.value));
      });
      setSelectValueNormalized($('s8Roof'), s8.roof_material || 'টিন/কাঠ');
      setSelectValueNormalized($('s8Wall'), s8.wall_material || 'টিন/কাঠের');
      setSelectValueNormalized($('s8Water'), s8.water_source || 'টিউবওয়েল');
      setSelectValueNormalized($('s8Toilet'), s8.toilet_type || 'পিট/গর্ত');
      setSelectValueNormalized($('s8Fuel'), s8.cooking_fuel || 'খড়/পাতা/তুষ/ভূষি');
      $('s8LpgKg').value = s8.lpg_usage || '০ কেজি';
      if ($('s8LpgFieldWrap')) $('s8LpgFieldWrap').style.display = normalizeBn($('s8Fuel')?.value || '').includes('এলপিজি') ? '' : 'none';
      setSelectValueNormalized($('s8Electricity'), s8.electricity_source || 'জাতীয় গ্রিড');
      setSelectValueNormalized($('s8Remittance'), s8.foreign_remittance || 'না');
      setSelectValueNormalized($('s8Labor'), s8.labor_sector || 'কৃষি খাতে শ্রম');
      $('s8Diesel').value = s8.diesel_usage || '০ কেজি';
      setSelectValueNormalized($('s8SafetyNet'), s8.safety_net || 'না');
      const normAssets = new Set((Array.isArray(s8.assets_owned) && s8.assets_owned.length ? s8.assets_owned : ['মোবাইল ফোন', 'বৈদ্যুতিক পাখা', 'খাট']).map((v) => normalizeBn(v)));
      document.querySelectorAll('.s8-asset-cb').forEach((cb) => {
        cb.checked = normAssets.has(normalizeBn(cb.value));
      });
      if ($('s12Consent')) $('s12Consent').checked = norm.consentAgreed;

      // Step 10 (2,500 BDT allocation — fallback to valid default split if empty/all-zero)
      if (s10) {
        $('s10Food').value = String(s10.food ?? 0);
        $('s10Health').value = String(s10.health ?? 0);
        $('s10Edu').value = String(s10.education ?? 0);
        $('s10Income').value = String(s10.income ?? 0);
        $('s10Housing').value = String(s10.housing ?? 0);
        $('s10Clothing').value = String(s10.clothing ?? 0);
        $('s10Debt').value = String(s10.debt ?? 0);
        $('s10Savings').value = String(s10.savings ?? 0);
        $('s10Other').value = String(s10.other ?? 0);
      } else {
        $('s10Food').value = '600';
        $('s10Health').value = '500';
        $('s10Edu').value = '0';
        $('s10Income').value = '1200';
        $('s10Housing').value = '0';
        $('s10Clothing').value = '200';
        $('s10Debt').value = '0';
        $('s10Savings').value = '0';
        $('s10Other').value = '0';
      }

      // Step 11 (Notes, EntryUser, GPS)
      $('s11Notes').value = s11.notes || '';
      if ($('s11EntryUser')) {
        $('s11EntryUser').value = s11.entryUser || localStorage.getItem('fc_oa_entry_user') || $('oaCollectorName')?.value.trim() || '';
      }
      const rawGps = s11.gps || (app.lat && app.lng ? { lat: Number(app.lat), lng: Number(app.lng), accuracy: app.accuracy || undefined, plusCode: app.plusCode || app.plus_code || '' } : null);
      activeGps = rawGps && Number.isFinite(Number(rawGps.lat)) && Number.isFinite(Number(rawGps.lng)) && !(Number(rawGps.lat) === 0 && Number(rawGps.lng) === 0)
        ? { ...rawGps, lat: Number(rawGps.lat), lng: Number(rawGps.lng), plusCode: rawGps.plusCode || encodePlusCode(rawGps.lat, rawGps.lng) }
        : null;
      $('s11GpsDisplay').value = formatGpsDisplayText(activeGps);

      activeMedia = norm.resolvedMedia;
      updatePhotoPreviews();
      updateCanonicalDocPreview();
      updateNomineeBrcPreview();
      updateSpouseVisibility();
      updatePermAddressVisibility();
      updateSection5Totals();
      updateStep6Labels();
      updateStep6Badge();
      updateStep8Badge();
      updateStep10Total();
      renderMembers();
      const hydratedPayload = collectFormPayload();

      if (app.queueStatus === 'needs_fix' && app.fixNote) {
        showBanner($('oaNeedsFixBanner'), `⚠️ অপারেটর সংশোধনের জন্য ফেরত পাঠিয়েছেন: <b>${escapeHtml(app.fixNote)}</b> — সংশোধন করে আবার "আপডেট কিউতে পাঠান" চাপুন।`, 'warn');
      } else if (app.queueStatus === 'submitted') {
        showBanner($('oaNeedsFixBanner'), `✅ এই আবেদনটি ইতিমধ্যেই সরকারি পোর্টালে সাবমিট করা হয়েছে${app.govFamilyId ? ` (Family ID: <b>${escapeHtml(app.govFamilyId)}</b>)` : ''} — ডুপ্লিকেট এড়াতে নতুন ফর্ম ব্যবহার করুন।`, 'ok');
      } else {
        const hasPendingFix = Array.isArray(queueItemsCache) && queueItemsCache.some((a) => a && a.appId !== app.appId && a.queueStatus === 'needs_fix');
        if (!hasPendingFix) showBanner($('oaNeedsFixBanner'), '');
      }
      autoDraftTempAppId = /^(oa_|DRAFT_)/.test(activeAppId) ? activeAppId : '';
      lastCloudDraftSignature = (app.queueStatus === 'draft' && activeAppId) ? computeAutoDraftSignature(hydratedPayload) : '';
      syncActionButtonsForActiveApp();
      renderStartDraftCard();
    } finally {
      isHydratingForm = false;
    }
  }

  function resetBlankForm(options = {}) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    clearTimeout(autoDraftCloudTimer);
    autoDraftCloudTimer = null;
    const previousScope = activeDraftScope;
    const previousSessionId = activeDraftSessionId;
    const preserveDraft = Boolean(options.preserveDraft);
    if (!preserveDraft && previousScope && previousSessionId) {
      clearCloneDraftStorage(previousScope, previousSessionId, true);
    }
    stopCloneSurveyTicker();
    cloneSurveyTimer = null;
    renderCloneSurveyStatus();
    activeAppId = '';
    justSubmittedForm = false;
    activeAppOriginalMeta = null;
    lastCloudDraftSignature = '';
    lastCloudDraftSyncedAtMs = 0;
    autoDraftTempAppId = '';
    activeDraftScope = getCloneDraftScope();
    activeDraftSessionId = '';
    activeDraftDirty = false;
    isUntouchedBootDraft = false;
    hasUnsavedFormEdits = false;
    pendingOcrReviewGate = false;
    oaApplicantOcrSnapshot = null;
    if ($('oaOcrVerifyGate')) $('oaOcrVerifyGate').style.display = 'none';
    if ($('chkOcrVerifiedGate')) $('chkOcrVerifiedGate').checked = false;
    clearAllUserEditedFlags();
    customizedStepsSet.clear();
    customizedStepsSet.add('step8_eligibility');
    const customDef = getOaCustomDefaults();
    if (customDef.step4 && Object.keys(customDef.step4).length > 0) customizedStepsSet.add('step4');
    if (customDef.step6 && Object.keys(customDef.step6).length > 0) customizedStepsSet.add('step6');
    activeMedia = { photoData: '', signatureData: '', houseData: '', nidFrontData: '' };
    membersList = [];
    selfMemberOverrides = {};
    ensureMainApplicantAsMember1({ syncPrimary: true });
    activeGps = null;
    ['s1DocNumber', 's1Dob', 's2NameBn', 's2NameEn', 's2FatherBn', 's2FatherEn', 's2MotherBn', 's2MotherEn', 's2Mobile', 's2Age', 's2SpouseBn', 's2SpouseEn', 's6AccountNumber', 's6Email', 's7NomNameBn', 's7NomNameEn', 's7NomDoc', 's7NomDob', 's7NomMobile', 's11GpsDisplay', 's11Notes'].forEach((id) => {
      if ($(id)) {
        $(id).value = '';
        delete $(id).dataset.userEdited;
      }
    });
    if ($('s11EntryUser')) {
      $('s11EntryUser').value = localStorage.getItem('fc_oa_entry_user') || $('oaCollectorName')?.value.trim() || '';
    }
    if ($('s2Nationality')) $('s2Nationality').value = 'বাংলাদেশী';
    $('s1DocType').value = 'nid';
    const initGender = customDef.step1?.gender || 'নারী';
    setSelectValueNormalized($('s1Gender'), initGender);
    setSelectValueNormalized($('s2Marital'), customDef.step2?.marital || 'বিবাহিত');
    setSelectValueNormalized($('s2Religion'), customDef.step2?.religion || 'ইসলাম');
    const isInitMale = normalizeBn(initGender) === 'পুরুষ';
    const isInitTrans = normalizeBn(initGender).includes('হিজ');
    $('s5Male').value = isInitMale ? '1' : '0';
    $('s5Female').value = (!isInitMale && !isInitTrans) ? '1' : '0';
    $('s5Trans').value = isInitTrans ? '1' : '0';
    $('s5AbroadMale').value = '0';
    $('s5AbroadFemale').value = '0';
    if ($('s5AbroadTrans')) $('s5AbroadTrans').value = '0';
    if ($('s5Mfs')) setSelectValueNormalized($('s5Mfs'), customDef.step5?.mfs || 'নগদ');
    if ($('s5Training')) setSelectValueNormalized($('s5Training'), customDef.step5?.training || 'না');
    $('s6AccountType').value = 'ব্যাংক অ্যাকাউন্ট';
    if (customDef.step6?.accountType) setSelectValueNormalized($('s6AccountType'), customDef.step6.accountType);
    setSelectValueNormalized($('s6Ownership'), customDef.step6?.ownership || 'নিজ');
    $('s6BankName').value = customDef.step6?.bankName || 'সোনালী ব্যাংক';
    $('s6Branch').value = customDef.step6?.branchText || 'মাছপাড়া শাখা';
    syncStep5MfsToStep6();
    if ($('s7NomRelation')) setSelectValueNormalized($('s7NomRelation'), 'স্বামী');
    if ($('s7NomDocType')) $('s7NomDocType').value = 'nid';
    const d8 = customDef.step8 || {};
    if ($('s8Rooms')) $('s8Rooms').value = d8.rooms || '2';
    if ($('s8Ethnic')) setSelectValueNormalized($('s8Ethnic'), d8.ethnic || 'না');
    if ($('s8Location')) setSelectValueNormalized($('s8Location'), d8.location || 'ইউনিয়ন/পল্লী এলাকায়');
    if ($('s8Ownership')) setSelectValueNormalized($('s8Ownership'), d8.ownership || 'নিজস্ব');
    if ($('s8Kitchen')) setSelectValueNormalized($('s8Kitchen'), d8.kitchen || 'হ্যাঁ');
    if ($('s8Dining')) setSelectValueNormalized($('s8Dining'), d8.dining || 'না');
    if ($('s8Water')) setSelectValueNormalized($('s8Water'), d8.water || 'টিউবওয়েল');
    if ($('s8Fuel')) setSelectValueNormalized($('s8Fuel'), d8.fuel || 'খড়/পাতা/তুষ/ভূষি');
    if ($('s8LpgKg')) $('s8LpgKg').value = '০ কেজি';
    if ($('s8LpgFieldWrap')) $('s8LpgFieldWrap').style.display = normalizeBn($('s8Fuel')?.value || '').includes('এলপিজি') ? '' : 'none';
    if ($('s8Electricity')) setSelectValueNormalized($('s8Electricity'), d8.electricity || 'জাতীয় গ্রিড');
    if ($('s8Labor')) setSelectValueNormalized($('s8Labor'), d8.labor || 'কৃষি খাতে শ্রম');
    if ($('s8Diesel')) $('s8Diesel').value = '০ কেজি';
    if ($('s8SafetyNet')) setSelectValueNormalized($('s8SafetyNet'), d8.safetyNet || 'না');
    if ($('s8HeadEdu')) setSelectValueNormalized($('s8HeadEdu'), normalizeStep8Education(d8.headEdu || 'নিরক্ষর', false));
    if ($('s8SpouseEdu')) setSelectValueNormalized($('s8SpouseEdu'), 'নিরক্ষর');
    if ($('s8Children')) setSelectValueNormalized($('s8Children'), '০');
    if ($('s8TotalLand')) setSelectValueNormalized($('s8TotalLand'), d8.totalLand || '০.৫০ একর বা তার কম');
    if ($('s8Roof')) setSelectValueNormalized($('s8Roof'), d8.roof || 'টিন/কাঠ');
    if ($('s8Wall')) setSelectValueNormalized($('s8Wall'), d8.wall || 'টিন/কাঠের');
    if ($('s8Toilet')) setSelectValueNormalized($('s8Toilet'), d8.toilet || 'পিট/গর্ত');
    if ($('s8Remittance')) setSelectValueNormalized($('s8Remittance'), 'না');
    const defFloors = new Set((Array.isArray(d8.floors) && d8.floors.length ? d8.floors : ['মাটি']).map((v) => normalizeBn(v)));
    document.querySelectorAll('.s8-floor-cb').forEach((cb) => {
      cb.checked = defFloors.has(normalizeBn(cb.value));
    });
    const defAssets = new Set((Array.isArray(d8.assets) && d8.assets.length ? d8.assets : ['মোবাইল ফোন', 'বৈদ্যুতিক পাখা', 'খাট']).map((v) => normalizeBn(v)));
    document.querySelectorAll('.s8-asset-cb').forEach((cb) => {
      cb.checked = defAssets.has(normalizeBn(cb.value));
    });
    if ($('s12Consent')) $('s12Consent').checked = true;
    autoDistribute2500();
    applyDefaultSajibAddressToForm(true);
    updatePhotoPreviews();
    updateCanonicalDocPreview();
    updateNomineeBrcPreview();
    updateSpouseVisibility();
    updateSection5Totals();
    updateStep6Badge();
    updateStep8Badge();
    renderMembers();
    collectFormPayload();
    showBanner($('oaOcrStatus'), '');
    showBanner($('oaDupWarning'), '');
    showBanner($('oaNeedsFixBanner'), '');
    showBanner($('oaSaveStatusBanner'), '');
    showBanner($('oaMemberOcrStatus'), '');
    if (!preserveDraft) updateDraftSaveStatus('idle');
    syncActionButtonsForActiveApp();
    renderStartDraftCard();
  }

  function updatePhotoPreviews() {
    const map = [
      ['photoData', 'prevPhoto', 'prevPhotoEmpty', 'slotPhotoBox', 'photo', 'prevPhotoMeta', '১:১ · ≤ ২০০ KB'],
      ['signatureData', 'prevSignature', 'prevSignatureEmpty', 'slotSignatureBox', 'signature', 'prevSignatureMeta', '৫:২ · ≤ ২০০ KB'],
      ['houseData', 'prevHouse', 'prevHouseEmpty', 'slotHouseBox', 'house', 'prevHouseMeta', '৩:২ · ৬০০×৪০০ · ≤ ২০০ KB']
    ];
    for (const [k, imgId, emptyId, slotId, actionKey, metaId, hint] of map) {
      const img = $(imgId);
      const emptyBox = $(emptyId);
      const slotBox = $(slotId);
      const clearBtn = document.querySelector(`[data-clear-photo="${actionKey}"]`);
      const meta = $(metaId);
      const hasVal = Boolean(activeMedia[k]);
      if (slotBox) slotBox.classList.toggle('has-img', hasVal);
      if (emptyBox) emptyBox.style.display = hasVal ? 'none' : 'flex';
      if (clearBtn) clearBtn.style.display = hasVal ? 'inline-flex' : 'none';
      if (!img) continue;
      if (hasVal) {
        img.src = activeMedia[k];
        img.style.display = 'block';
        if (meta) {
          const kb = Math.max(1, Math.round(((String(activeMedia[k]).split(',')[1] || '').length * 0.75) / 1024));
          meta.textContent = `প্রস্তুত (~${toBnDigits(kb)} KB) ✅`;
        }
      } else {
        img.removeAttribute('src');
        img.style.display = 'none';
        if (meta) meta.textContent = hint;
      }
    }
    collectFormPayload();
  }

  function parseJpegExifOrientation(arrayBuffer) {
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

  function applyCanvasExifOrientation(ctx, width, height, orientation) {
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

  function rotateImageDataUrl(dataUrl, degrees = 90) {
    if (!dataUrl || !/^data:image\//i.test(String(dataUrl))) return Promise.resolve('');
    return new Promise((resolve) => {
      const img = new Image();
      img.onerror = () => resolve('');
      img.onload = () => {
        try {
          const deg = ((Number(degrees) % 360) + 360) % 360;
          const swap = deg === 90 || deg === 270;
          const cv = document.createElement('canvas');
          cv.width = swap ? (img.height || 1) : (img.width || 1);
          cv.height = swap ? (img.width || 1) : (img.height || 1);
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, cv.width, cv.height);
          ctx.translate(cv.width / 2, cv.height / 2);
          ctx.rotate((deg * Math.PI) / 180);
          ctx.drawImage(img, -img.width / 2, -img.height / 2);
          resolve(cv.toDataURL('image/jpeg', 0.86));
        } catch (_) { resolve(''); }
      };
      img.src = dataUrl;
    });
  }

  function encodeCanvasUnderBase64Cap(canvas, qualities = [0.96, 0.94, 0.92, 0.90, 0.88, 0.86, 0.84, 0.81, 0.78, 0.74, 0.70, 0.64, 0.56, 0.46, 0.36], hardCap = 252 * 1024) {
    let lastOut = '';
    const uniqueQ = Array.from(new Set(qualities.filter((q) => Number.isFinite(q) && q > 0 && q <= 1)));
    for (let i = 0; i < uniqueQ.length; i++) {
      const out = canvas.toDataURL('image/jpeg', uniqueQ[i]);
      lastOut = out;
      if (out.length <= hardCap) return out;
    }
    return lastOut;
  }

  function compressImageFile(file, maxW = 480, maxH = 480, quality = 0.95, maxBase64Chars = 252 * 1024, opts = {}) {
    const hardCap = Number(maxBase64Chars) > 0 ? Number(maxBase64Chars) : 380 * 1024;
    const cropAspect = Number(opts?.cropAspect) > 0 ? Number(opts.cropAspect) : 0;
    const enhanceDoc = opts?.enhanceDoc !== undefined ? Boolean(opts.enhanceDoc) : (maxW >= 1200 && !cropAspect);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি'));
      reader.onload = async () => {
        let orientation = 1;
        try {
          if (/jpe?g/i.test(file.type || file.name || '') && typeof file.arrayBuffer === 'function') {
            orientation = parseJpegExifOrientation(await file.arrayBuffer());
          }
        } catch (_) {}
        const swapDims = orientation >= 5 && orientation <= 8;
        const img = new Image();
        img.onerror = () => reject(new Error('ইমেজ লোড হয়নি'));
        img.onload = () => {
          const natW = img.naturalWidth || img.width || 1;
          const natH = img.naturalHeight || img.height || 1;
          const srcW = swapDims ? natH : natW;
          const srcH = swapDims ? natW : natH;

          // Normalize EXIF orientation onto an upright offscreen canvas so crop math is always exact
          const uprightCv = document.createElement('canvas');
          uprightCv.width = srcW;
          uprightCv.height = srcH;
          const uCtx = uprightCv.getContext('2d');
          uCtx.fillStyle = '#FFFFFF';
          uCtx.fillRect(0, 0, srcW, srcH);
          uCtx.imageSmoothingEnabled = true;
          uCtx.imageSmoothingQuality = 'high';
          uCtx.save();
          applyCanvasExifOrientation(uCtx, natW, natH, orientation);
          uCtx.drawImage(img, 0, 0, natW, natH);
          uCtx.restore();

          // Optional center-crop region matching portal aspect ratio (1:1 applicant, 5:2 sig, 3:2 house)
          let sx = 0, sy = 0, sw = srcW, sh = srcH;
          if (cropAspect > 0) {
            const curAspect = srcW / srcH;
            if (curAspect > cropAspect * 1.01) {
              sw = Math.max(1, Math.round(srcH * cropAspect));
              sx = Math.max(0, Math.round((srcW - sw) / 2));
            } else if (curAspect < cropAspect * 0.99) {
              sh = Math.max(1, Math.round(srcW / cropAspect));
              sy = Math.max(0, Math.round((srcH - sh) / 2));
            }
          }

          let curMaxW = maxW;
          let curMaxH = maxH;
          let lastOut = '';
          const qualities = Array.from(new Set([quality, 0.94, 0.92, 0.90, 0.88, 0.86, 0.84, 0.81, 0.78, 0.74, 0.70, 0.64, 0.56, 0.46]));
          for (let pass = 0; pass < 6; pass++) {
            const scale = Math.min(1, curMaxW / sw, curMaxH / sh);
            const w = Math.max(64, Math.round(sw * scale));
            const h = Math.max(48, Math.round(sh * scale));
            const cv = document.createElement('canvas');
            cv.width = w;
            cv.height = h;
            const ctx = cv.getContext('2d');
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, w, h);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            if (enhanceDoc && 'filter' in ctx) ctx.filter = 'contrast(1.08) brightness(1.02) saturate(1.04)';
            ctx.drawImage(uprightCv, sx, sy, sw, sh, 0, 0, w, h);
            if ('filter' in ctx) ctx.filter = 'none';
            const out = encodeCanvasUnderBase64Cap(cv, qualities, hardCap);
            lastOut = out;
            if (out && out.length <= hardCap) {
              return resolve(out);
            }
            curMaxW = Math.max(160, Math.round(curMaxW * 0.8));
            curMaxH = Math.max(100, Math.round(curMaxH * 0.8));
          }
          if (lastOut && lastOut.length <= hardCap) return resolve(lastOut);
          return reject(new Error(`ইমেজটি সর্বোচ্চ সীমা (${Math.round(hardCap / 1024)} KB)-এর নিচে কম্প্রেস করা যায়নি`));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function normalizePersonNameForMatch(raw, isEn = false) {
    let s = isEn ? String(raw || '').toUpperCase().trim() : normalizeBn(String(raw || ''));
    if (!s) return '';
    s = s.replace(/[.,:ঃ\-_()[\]{}'"`/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
    const bnPrefixes = ['মোছাঃ', 'মোছা', 'মোসাঃ', 'মোসা', 'মোসাম্মাৎ', 'মোসাম্মৎ', 'মোসাম্মত', 'মোঃ', 'মো', 'মোহাম্মদ', 'মোহাম্মাদ', 'মুহাম্মদ', 'আঃ', 'আ', 'মৃত', 'হাজী', 'আলহাজ্ব', 'আলহাজ', 'শ্রীমতী', 'শ্রী'];
    const enPrefixes = ['MST', 'MRS', 'MR', 'MS', 'MISS', 'MD', 'MOHAMMAD', 'MOHAMMED', 'MUHAMMAD', 'LATE', 'HAJI'];
    const prefixes = isEn ? enPrefixes : bnPrefixes;
    let changed = true;
    while (changed && s) {
      changed = false;
      for (const p of prefixes) {
        if (s === p) break;
        if (s.startsWith(p + ' ')) {
          s = s.slice(p.length + 1).trim();
          changed = true;
          break;
        }
      }
    }
    if (!isEn) s = s.replace(/ী/g, 'ি').replace(/ূ/g, 'ু');
    return s.replace(/\s+/g, ' ').trim();
  }

  function isSamePersonName(nameBnA, nameBnB, nameEnA = '', nameEnB = '') {
    const bnA = normalizePersonNameForMatch(nameBnA, false);
    const bnB = normalizePersonNameForMatch(nameBnB, false);
    if (bnA.length >= 3 && bnB.length >= 3) {
      if (bnA === bnB) return true;
      const tokA = bnA.split(' ').filter(Boolean);
      const tokB = bnB.split(' ').filter(Boolean);
      const [shorter, longer] = tokA.length <= tokB.length ? [tokA, tokB] : [tokB, tokA];
      if (shorter.length >= 2 && shorter.every((t) => longer.includes(t))) return true;
    }
    const enA = normalizePersonNameForMatch(nameEnA, true);
    const enB = normalizePersonNameForMatch(nameEnB, true);
    if (enA.length >= 3 && enB.length >= 3) {
      if (enA === enB) return true;
      const tokA = enA.split(' ').filter(Boolean);
      const tokB = enB.split(' ').filter(Boolean);
      const [shorter, longer] = tokA.length <= tokB.length ? [tokA, tokB] : [tokB, tokA];
      if (shorter.length >= 2 && shorter.every((t) => longer.includes(t))) return true;
    }
    return false;
  }

  function inferSmartMemberRelation(d = {}, applicant = {}, existingMembers = []) {
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.inferKinshipRelationGraph === 'function') {
      return FC_HOUSEHOLD_DAG.inferKinshipRelationGraph(d, applicant, existingMembers);
    }
    const genderRaw = normalizeBn(String(d.gender || ''));
    const memNameBn = d.name_bn || d.nameBn || '';
    const memNameEn = d.name_en || d.nameEn || '';
    const isFemale = genderRaw.includes('নারী') || genderRaw.includes('মহিলা') || genderRaw === 'female' || genderRaw === 'f'
      || (!genderRaw && /^(?:মোছা|মোসা|mst\.?|mrs\.?|ms\.?)(?:\s|[.:ঃ]|$)/i.test(`${memNameBn} ${memNameEn}`.trim()));
    const childRel = isFemale ? 'কন্যা' : 'পুত্র';

    const appNameBn = applicant.nameBn || applicant.name_bn || '';
    const appNameEn = applicant.nameEn || applicant.name_en || '';
    const appGender = normalizeBn(applicant.gender || 'নারী');
    const mMotherBn = d.mother_name_bn || d.motherBn || '';
    const mMotherEn = d.mother_name_en || d.motherEn || '';
    const mFatherBn = d.father_name_bn || d.fatherBn || '';
    const mFatherEn = d.father_name_en || d.fatherEn || '';

    // Auto-detect Daughter / Son if member's Mother's Name matches Main Applicant's Name
    if ((mMotherBn || mMotherEn) && (appNameBn || appNameEn) && isSamePersonName(mMotherBn, appNameBn, mMotherEn, appNameEn)) {
      return childRel;
    }
    if (appGender.includes('পুরুষ') && (mFatherBn || mFatherEn) && (appNameBn || appNameEn) && isSamePersonName(mFatherBn, appNameBn, mFatherEn, appNameEn)) {
      return childRel;
    }

    const appSpouseBn = applicant.spouseBn || applicant.spouse_name_bn || '';
    const appSpouseEn = applicant.spouseEn || applicant.spouse_name_en || '';
    if ((appSpouseBn || appSpouseEn) && (memNameBn || memNameEn) && isSamePersonName(memNameBn, appSpouseBn, memNameEn, appSpouseEn)) {
      return isFemale ? 'স্ত্রী' : 'স্বামী';
    }

    const appFatherBn = applicant.fatherBn || applicant.father_name_bn || '';
    const appFatherEn = applicant.fatherEn || applicant.father_name_en || '';
    const appMotherBn = applicant.motherBn || applicant.mother_name_bn || '';
    const appMotherEn = applicant.motherEn || applicant.mother_name_en || '';
    if ((appFatherBn || appFatherEn) && (memNameBn || memNameEn) && isSamePersonName(memNameBn, appFatherBn, memNameEn, appFatherEn)) return 'পিতা';
    if ((appMotherBn || appMotherEn) && (memNameBn || memNameEn) && isSamePersonName(memNameBn, appMotherBn, memNameEn, appMotherEn)) return 'মাতা';

    const dob = d.dob ? standardizeDate(d.dob) : '';
    const ageStr = computeAgeFromDob(dob);
    const ageNum = ageStr ? parseInt(ageStr, 10) : (Number.isFinite(Number(d.age)) ? Number(d.age) : null);
    const appMarital = normalizeBn(applicant.maritalStatus || '');
    const appAge = applicant.age ? parseInt(applicant.age, 10) : null;
    const hasSpouseInList = Array.isArray(existingMembers) && existingMembers.some((m) => ['স্বামী', 'স্ত্রী'].includes(m?.relation));

    if (isFemale) {
      if (appMarital === 'বিবাহিত' && appGender === 'পুরুষ' && !hasSpouseInList && (ageNum === null || ageNum >= 18)) return 'স্ত্রী';
      if (appAge !== null && ageNum !== null && ageNum - appAge >= 18) return 'মাতা';
      return 'কন্যা';
    }
    if (appMarital === 'বিবাহিত' && appGender === 'নারী' && !hasSpouseInList && (ageNum === null || ageNum >= 18)) return 'স্বামী';
    if (appAge !== null && ageNum !== null && ageNum - appAge >= 18) return 'পিতা';
    return 'পুত্র';
  }

  function inferScannedMemberDefaults(d = {}, applicant = {}) {
    const dob = d.dob ? standardizeDate(d.dob) : '';
    const ageStr = computeAgeFromDob(dob);
    const ageNum = ageStr ? parseInt(ageStr, 10) : null;
    const gender = d.gender || 'পুরুষ';
    const appMarital = normalizeBn(applicant.maritalStatus || '');
    const appGender = normalizeBn(applicant.gender || 'নারী');
    const appAge = applicant.age ? parseInt(applicant.age, 10) : null;
    const hasSpouseInList = membersList.some((m) => ['স্বামী', 'স্ত্রী'].includes(m.relation));

    let relation = 'পুত্র';
    if (typeof inferSmartMemberRelation === 'function') {
      relation = inferSmartMemberRelation(d, applicant, membersList);
    } else if (gender === 'নারী') {
      if (appMarital === 'বিবাহিত' && appGender === 'পুরুষ' && !hasSpouseInList && (ageNum === null || ageNum >= 18)) relation = 'স্ত্রী';
      else if (appAge !== null && ageNum !== null && ageNum - appAge >= 18) relation = 'মাতা';
      else relation = 'কন্যা';
    } else {
      if (appMarital === 'বিবাহিত' && appGender === 'নারী' && !hasSpouseInList && (ageNum === null || ageNum >= 18)) relation = 'স্বামী';
      else if (appAge !== null && ageNum !== null && ageNum - appAge >= 18) relation = 'পিতা';
      else relation = 'পুত্র';
    }

    let maritalStatus = 'অবিবাহিত';
    if (normalizeBn(relation) === 'স্বামী') maritalStatus = 'বিবাহিত';
    else if (['ছেলের বউ', 'জামাতা'].includes(normalizeBn(relation))) maritalStatus = 'বিবাহিত';
    else if (ageNum !== null && ageNum < 18) maritalStatus = 'অবিবাহিত';
    else if (['স্বামী', 'স্ত্রী', 'পিতা', 'মাতা', 'শ্বশুর', 'শ্বাশুড়ি', 'দাদা', 'দাদী'].includes(normalizeBn(relation))) maritalStatus = 'বিবাহিত';
    else if (ageNum !== null && ageNum >= 26 && relation === 'পুত্র') maritalStatus = 'বিবাহিত';

    let education = '৫ম/পিইসি/ইবতেদায়ী';
    let occupation = gender === 'নারী' ? 'গৃহিণী' : 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)';
    let isStudent = 'না';
    let literacy = 'পড়তে ও লিখতে পারেন';
    let healthStatus = 'কর্মক্ষম';
    let annualIncome = occupation === 'গৃহিণী' ? '0' : '';
    let govtJob = 'না';
    let govCardType = '';

    if (normalizeBn(relation) === 'স্বামী') {
      const spEduVal = typeof $ === 'function' ? $('s8SpouseEdu')?.value : '';
      const mappedSpEdu = spEduVal ? mapStep8EduToPortalMemberEdu(spEduVal) : '';
      education = mappedSpEdu || 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
      literacy = deriveCloneLiteracyFromEdu(education);
    } else if (ageNum !== null && ageNum < 5) {
      education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
      occupation = 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)';
      literacy = 'কোনোটিই পারেন না';
      isStudent = 'না';
      healthStatus = ageNum <= 2 ? 'সম্পূর্ণ অক্ষম' : 'আংশিক কর্মক্ষম';
      annualIncome = '0';
      govtJob = 'না';
    } else if (ageNum !== null && ageNum >= 5 && ageNum <= 18) {
      education = 'ছাত্র/ছাত্রী';
      occupation = 'ছাত্র/ছাত্রী';
      isStudent = 'হ্যাঁ';
      healthStatus = 'কর্মক্ষম';
      annualIncome = '0';
      govtJob = 'না';
      govCardType = 'উপবৃত্তি কার্ড (শিক্ষা)';
    } else if (ageNum !== null && ageNum >= 60) {
      education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
      literacy = 'কোনোটিই পারেন না';
    }

    return {
      nameBn: d.name_bn || '',
      nameEn: String(d.name_en || '').toUpperCase(),
      nameEnEdited: Boolean(d.name_en && String(d.name_en).trim()),
      fatherBn: d.father_name_bn || '',
      motherBn: d.mother_name_bn || '',
      relation,
      docType: d.doc_type === 'birth_certificate' ? 'birth_certificate' : 'nid',
      docNum: canonicalizeDocNumber(d.doc_number || d.nid_number || d.birth_reg_no || '', dob, d.doc_type || 'nid'),
      dob,
      age: ageStr,
      gender: normalizeBn(relation) === 'স্বামী' ? 'পুরুষ' : normalizeBn(gender),
      maritalStatus,
      literacy,
      education,
      isStudent,
      healthStatus,
      occupation,
      annualIncome,
      govtJob,
      disability: 'না',
      safetyNet: govCardType ? 'হ্যাঁ' : 'না',
      govCardType
    };
  }

  function focusFirstValidationBlocker(blockers) {
    const target = getValidationBlockerFocusTarget(blockers?.[0]);
    if (target) focusFieldAndExpandStep(target);
    else $('btnSendToQueue')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }

  function validateCloneFormEssentials(built = collectFormPayload()) {
    const p = built.payload || {};
    const blockers = [];
    const docNumber = normalizeDigits(built.canonical_doc_number || '').replace(/[^0-9]/g, '');
    const applicantDocType = p.step1?.docType || built.doc_type || 'nid';
    const isValidDocumentNumber = (number, docType) => (
      docType === 'birth_certificate' ? /^\d{17}$/.test(number) : /^(?:\d{10}|\d{13}|\d{17})$/.test(number)
    );
    if (!isValidDocumentNumber(docNumber, applicantDocType)) {
      blockers.push({ id: 'SUP-IDENTITY', step: 1, text: 'NID/BRC অবশ্যই সঠিক ১০, ১৩ বা ১৭ ডিজিটের হতে হবে।' });
    }
    if (
      typeof activeAppOriginalMeta !== 'undefined'
      && activeAppOriginalMeta?.canonicalDocNumber
      && activeAppOriginalMeta.queueStatus !== 'draft'
      && docNumber !== activeAppOriginalMeta.canonicalDocNumber
    ) {
      blockers.push({
        id: 'SUP-IDENTITY-REPLACEMENT',
        step: 1,
        fieldId: 's1DocNumber',
        text: 'লোড করা আবেদনের NID/BRC পরিবর্তিত হয়েছে। পুরোনো আবেদন আপডেট হবে না—নতুন ফর্ম শুরু করুন বা মূল আবেদনকারীর নম্বর ফিরিয়ে দিন।'
      });
    }
    if (typeof activeDraftScope !== 'undefined' && activeDraftScope && (
      normalizeRoomCode(built.room_code || '') !== activeDraftScope.roomCode
      || String(built.collector_name || '').trim().toLocaleLowerCase() !== activeDraftScope.collectorName.toLocaleLowerCase()
    )) {
      blockers.push({
        id: 'SUP-DRAFT-SCOPE',
        step: 1,
        fieldId: 'oaRoomCode',
        text: 'এই ড্রাফট অন্য রুম/সংগ্রহকারীর নামে শুরু হয়েছে। বর্তমান জরিপ সেভ বা বাতিল করে নতুন রুমে শুরু করুন।'
      });
    }
    if (!built.dob || !computeAgeFromDob(built.dob)) {
      blockers.push({ id: 'SUP-DOB', step: 1, text: 'জন্ম তারিখ দিন এবং ক্যালেন্ডারের বৈধ তারিখ নিশ্চিত করুন।' });
    }
    if (!String(built.name_bn || '').trim()) {
      blockers.push({ id: 'SUP-NAME', step: 2, text: 'আবেদনকারীর বাংলা নাম পূরণ করুন।' });
    }
    if (!/^01[3-9]\d{8}$/.test(normalizeMobile(built.mobile_number || ''))) {
      blockers.push({ id: 'SUP-MOBILE', step: 2, text: 'বাংলাদেশি মোবাইল নম্বরটি ১১ ডিজিটের বৈধ নম্বর হতে হবে।' });
    }
    if (!String(p.step4?.village || '').trim()) {
      blockers.push({ id: 'SUP-VILLAGE', step: 4, text: 'গ্রাম/বাড়ি/রোড/ব্লক/সেকশন ঠিকানা পূরণ করুন।' });
    }
    if (p.step12_consent?.agreed === false) {
      blockers.push({ id: 'SUP-CONSENT', step: 11, text: 'আবেদনকারীর সম্মতি না থাকলে কিউতে পাঠানো যাবে না।' });
    }
    const members = Array.isArray(p.step9_members) ? p.step9_members : [];
    const step5 = p.step5 || {};
    const countKeys = ['totalMembers', 'maleCount', 'femaleCount', 'transCount', 'abroadMale', 'abroadFemale', 'abroadTrans'];
    const counts = Object.fromEntries(countKeys.map((key) => [key, Number(step5[key] || 0)]));
    const declaredMembers = Number.isFinite(counts.totalMembers) ? counts.totalMembers : 0;
    const genderCount = ['maleCount', 'femaleCount', 'transCount'].reduce((sum, key) => sum + (Number.isFinite(counts[key]) ? counts[key] : 0), 0);
    const expectedMembers = 1 + members.length;
    if (countKeys.some((key) => !Number.isInteger(counts[key]) || counts[key] < 0)) {
      blockers.push({ id: 'SUP-MEMBER-COUNT', step: 5, text: 'সদস্য ও বিদেশে থাকা সদস্যের সংখ্যা শূন্য বা তার বেশি পূর্ণসংখ্যা হতে হবে।' });
    }
    if (!Number.isInteger(declaredMembers) || declaredMembers !== expectedMembers) {
      blockers.push({ id: 'SUP-MEMBER-TOTAL', step: 5, text: `মোট সদস্য ${toBnDigits(declaredMembers)} জন, কিন্তু আবেদনকারীসহ তালিকায় ${toBnDigits(expectedMembers)} জন।` });
    }
    if (genderCount !== declaredMembers) {
      blockers.push({ id: 'SUP-MEMBER-GENDER', step: 5, text: `পুরুষ/নারী/তৃতীয় লিঙ্গের যোগফল ${toBnDigits(genderCount)}; ঘোষিত মোট সদস্য ${toBnDigits(declaredMembers)}।` });
    }
    const seenDocuments = new Set();
    for (const [index, member] of [p.step1, ...members].entries()) {
      const number = normalizeDigits(member?.docNumber || member?.docNum || '').replace(/[^0-9]/g, '');
      if (!number) continue;
      if (!isValidDocumentNumber(number, member?.docType || 'nid')) {
        blockers.push({ id: `SUP-MEMBER-DOC-${index}`, step: index === 0 ? 1 : 9, text: `সদস্য ${toBnDigits(index + 1)}-এর NID/BRC নম্বরের দৈর্ঘ্য সনদের ধরনের সাথে মেলে না।` });
      }
      if (seenDocuments.has(number)) {
        blockers.push({ id: `SUP-DUPLICATE-ID-${index}`, step: index === 0 ? 1 : 9, text: `একই NID/BRC একাধিক সদস্যের জন্য ব্যবহৃত হয়েছে (সদস্য ${toBnDigits(index + 1)})।` });
      }
      seenDocuments.add(number);
    }
    const nominee = p.step7_nominee || {};
    const nomineeDoc = normalizeDigits(nominee.docNumber || '').replace(/[^0-9]/g, '');
    if (nomineeDoc && !isValidDocumentNumber(nomineeDoc, nominee.docType || 'nid')) {
      blockers.push({ id: 'SUP-NOMINEE-DOC', step: 7, text: 'নমিনীর NID/BRC নম্বরের দৈর্ঘ্য সনদের ধরনের সাথে মেলে না।' });
    }
    let warnings = [];
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.validateHouseholdGate === 'function') {
      const gate = FC_HOUSEHOLD_DAG.validateHouseholdGate({
        step1: p.step1,
        step2: p.step2,
        step4: p.step4,
        step5: p.step5,
        step6: p.step6,
        step7_nominee: p.step7_nominee,
        step8_eligibility: p.step8_eligibility,
        step10_money: p.step10_money,
        selfMember: typeof selfMemberOverrides !== 'undefined' ? selfMemberOverrides : {},
        members
      });
      if (Array.isArray(gate?.blockers)) {
        blockers.push(...gate.blockers);
        const hasSupMemberTotal = blockers.some((b) => b.id === 'SUP-MEMBER-TOTAL');
        if (hasSupMemberTotal) {
          for (let bi = blockers.length - 1; bi >= 0; bi--) {
            if (blockers[bi].id === 'BLK-1') blockers.splice(bi, 1);
          }
        }
      }
      if (Array.isArray(gate?.pmtWarnings)) {
        warnings = [...gate.pmtWarnings];
      }
    }
    return { blockers, warnings };
  }

  function getValidationBlockerFocusTarget(blocker) {
    if (blocker?.fieldId) return $(blocker.fieldId);
    const id = String(blocker?.id || '');
    const fieldById = {
      'SUP-IDENTITY': 's1DocNumber',
      'SUP-DOB': 's1Dob',
      'SUP-NAME': 's2NameBn',
      'SUP-MOBILE': 's2Mobile',
      'SUP-VILLAGE': 's4Village',
      'SUP-S8-LOCATION': 's8Location',
      'SUP-CONSENT': 's12Consent'
    };
    if (fieldById[id]) return $(fieldById[id]);
    if (id.indexOf('SUP-MEMBER') === 0) return $('s5Total');
    if (id.indexOf('SUP-NOMINEE') === 0) return $('s7NomDoc');
    if (id.indexOf('SUP-DUPLICATE-ID') === 0) return $('s1DocNumber');
    const step = document.querySelector(`.oa-step-card[data-step="${Number(blocker?.step) || 1}"]`);
    return step?.querySelector('input:not([type="hidden"]), select, textarea, .oa-step-hdr') || step?.querySelector('.oa-step-hdr');
  }

  function applySmartNomineeFromFamily() {
    if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.selectBestNominee === 'function') {
      const picked = FC_HOUSEHOLD_DAG.selectBestNominee({
        step1: {
          docType: $('s1DocType')?.value || 'nid',
          docNumber: $('s1DocNumber')?.value || '',
          dob: $('s1Dob')?.value || '',
          gender: $('s1Gender')?.value || 'নারী'
        },
        step2: {
          nameBn: $('s2NameBn')?.value.trim() || '',
          spouseBn: $('s2SpouseBn')?.value.trim() || '',
          spouseEn: $('s2SpouseEn')?.value.trim() || '',
          maritalStatus: $('s2Marital')?.value || '',
          mobile: $('s2Mobile')?.value || ''
        },
        members: membersList
      });
      if (picked && picked.nameBn) {
        $('s7NomNameBn').value = picked.nameBn;
        $('s7NomNameEn').value = (picked.nameEn || simpleBnToEnUpper(picked.nameBn)).toUpperCase();
        if (picked.relation) setSelectValueNormalized($('s7NomRelation'), picked.relation);
        if ($('s7NomDocType')) $('s7NomDocType').value = picked.docType === 'birth_certificate' ? 'birth_certificate' : 'nid';
        if (picked.docNumber) $('s7NomDoc').value = picked.docNumber;
        if (picked.dob) $('s7NomDob').value = picked.dob;
        if (picked.mobile && !$('s7NomMobile').value.trim()) $('s7NomMobile').value = picked.mobile;
      }
      const step7Card = document.querySelector('.oa-step-card[data-step="7"]');
      if (step7Card) step7Card.classList.remove('collapsed');
      updateNomineeBrcPreview();
      updateReadinessAndCollect();
      if (picked?.warnings?.length) {
        showBanner($('oaSaveStatusBanner'), `⚠️ ${picked.warnings[0]}`, 'warn');
      } else if ($('s7NomNameBn')?.value.trim()) {
        showBanner($('oaSaveStatusBanner'), `✅ নমিনী অটো-পূরণ হয়েছে: ${$('s7NomNameBn').value}`, 'ok');
      } else {
        showBanner($('oaSaveStatusBanner'), '⚠️ সদস্য তালিকা বা স্বামীর নাম থেকে কোনো প্রাপ্তবয়স্ক নমিনী পাওয়া যায়নি।', 'warn');
      }
      return;
    }
    const spBn = $('s2SpouseBn')?.value.trim() || '';
    const spEn = $('s2SpouseEn')?.value.trim() || '';
    const candidate = membersList.find((m) => ['স্বামী', 'স্ত্রী'].includes(m.relation))
      || membersList.find((m) => m.relation !== 'নিজে' && (Number(m.age || 0) >= 18 || m.nameBn))
      || null;
    if (candidate) {
      $('s7NomNameBn').value = candidate.nameBn || spBn || '';
      $('s7NomNameEn').value = (candidate.nameEn || spEn || simpleBnToEnUpper(candidate.nameBn || spBn)).toUpperCase();
      if (candidate.relation) {
        setSelectValueNormalized($('s7NomRelation'), candidate.relation);
      }
      if ($('s7NomDocType')) $('s7NomDocType').value = candidate.docType === 'birth_certificate' ? 'birth_certificate' : 'nid';
      if (candidate.docNum) $('s7NomDoc').value = candidate.docNum;
      if (candidate.dob) $('s7NomDob').value = candidate.dob;
    } else if (spBn) {
      $('s7NomNameBn').value = spBn;
      $('s7NomNameEn').value = (spEn || simpleBnToEnUpper(spBn)).toUpperCase();
      $('s7NomRelation').value = $('s1Gender')?.value === 'পুরুষ' ? 'স্ত্রী' : 'স্বামী';
      if ($('s7NomDocType')) $('s7NomDocType').value = 'nid';
    }
    if (!$('s7NomMobile').value.trim()) {
      $('s7NomMobile').value = normalizeMobile($('s2Mobile')?.value || '');
    }
    const step7Card = document.querySelector('.oa-step-card[data-step="7"]');
    if (step7Card) step7Card.classList.remove('collapsed');
    updateReadinessAndCollect();
    if ($('s7NomNameBn')?.value.trim()) {
      showBanner($('oaSaveStatusBanner'), `✅ নমিনী অটো-সেট হয়েছে: <b>${escapeHtml($('s7NomNameBn').value.trim())}</b> (${escapeHtml($('s7NomRelation').value)})`, 'ok');
    }
  }

  let oaApplicantOcrSnapshot = null;
  let oaOfflineDbPromise = null;
  function openCloneOfflineIdb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (oaOfflineDbPromise) return oaOfflineDbPromise;
    oaOfflineDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open('fc_offline_idb_v1', 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('scan_images')) {
            const st = db.createObjectStore('scan_images', { keyPath: 'key' });
            st.createIndex('by_ts', 'createdAtMs', { unique: false });
          }
          if (!db.objectStoreNames.contains('offline_backups')) {
            db.createObjectStore('offline_backups', { keyPath: 'fid' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { try { db.close(); } catch (_) {} oaOfflineDbPromise = null; };
          resolve(db);
        };
        req.onblocked = () => { oaOfflineDbPromise = null; resolve(null); };
        req.onerror = () => { oaOfflineDbPromise = null; resolve(null); };
      } catch (_) {
        oaOfflineDbPromise = null;
        resolve(null);
      }
    });
    return oaOfflineDbPromise;
  }

  async function saveDraftIdb(item, scope = activeDraftScope, sessionId = activeDraftSessionId) {
    const db = await openCloneOfflineIdb();
    if (!db || !item) return false;
    const targetScope = scope || getCloneDraftScope(item.room_code, item.collector_name);
    const targetSession = sessionId || item.draft_session_id || makeCloneSessionId('oa');
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readwrite');
        tx.objectStore('offline_backups').put({
          fid: getCloneDraftIdbKey(targetScope, targetSession),
          kind: 'clone_draft',
          savedAt: Date.now(),
          item
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  async function loadDraftIdb(scope, sessionId) {
    const db = await openCloneOfflineIdb();
    if (!db || !scope || !sessionId) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readonly');
        const req = tx.objectStore('offline_backups').get(getCloneDraftIdbKey(scope, sessionId));
        req.onsuccess = () => resolve(req.result?.item || null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }

  async function removeDraftIdb(scope = activeDraftScope, sessionId = activeDraftSessionId) {
    const db = await openCloneOfflineIdb();
    if (!db || !scope || !sessionId) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readwrite');
        tx.objectStore('offline_backups').delete(getCloneDraftIdbKey(scope, sessionId));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  async function saveOutboxItemIdb(item) {
    const db = await openCloneOfflineIdb();
    if (!db || !item) return false;
    const key = String(item.canonical_doc_number || item.app_id || `outbox_${Date.now()}`);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readwrite');
        tx.objectStore('offline_backups').put({
          fid: `oa_outbox_${key}`,
          kind: 'clone_outbox',
          queuedAt: Date.now(),
          item
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  async function listOutboxItemsIdb() {
    const db = await openCloneOfflineIdb();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readonly');
        const req = tx.objectStore('offline_backups').getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          resolve(rows.filter((r) => r && r.kind === 'clone_outbox' && r.item).sort((a, b) => (b.queuedAt || 0) - (a.queuedAt || 0)));
        };
        req.onerror = () => resolve([]);
      } catch (_) { resolve([]); }
    });
  }

  async function removeOutboxItemIdb(fid) {
    const db = await openCloneOfflineIdb();
    if (!db || !fid) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readwrite');
        tx.objectStore('offline_backups').delete(fid);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  async function saveCloneOfflineScanImage(key, docNum, memberName, dataUrl) {
    const db = await openCloneOfflineIdb();
    if (!db || !dataUrl) return;
    try {
      let safeDataUrl = String(dataUrl);
      if (safeDataUrl.length > 420000) {
        const compacted = await makeCompactNidRef(safeDataUrl);
        safeDataUrl = (compacted && compacted.length <= 420000) ? compacted : '';
      }
      if (!safeDataUrl) return;
      const safeThumbUrl = safeDataUrl.length <= 240000 ? safeDataUrl : '';
      await new Promise((resolve) => {
        const tx = db.transaction('scan_images', 'readwrite');
        tx.objectStore('scan_images').put({
          key: String(key || `clone_${Date.now()}`),
          fid: 'clone_app',
          docNum: String(docNum || ''),
          memberName: String(memberName || ''),
          thumbUrl: safeThumbUrl,
          dataUrl: safeDataUrl,
          createdAtMs: Date.now()
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (_) {}
  }

  function buildCloneOcrCorrectionStats(curFields = {}) {
    if (!oaApplicantOcrSnapshot) return null;
    const fields = ['name_bn', 'name_en', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn', 'doc_number', 'dob'];
    const correctedFields = [];
    const norm = (k, v) => {
      const s = String(v || '').trim();
      if (!s) return '';
      if (k === 'doc_number') return normalizeDigits(s).replace(/[^0-9]/g, '');
      if (k === 'dob') return standardizeDate(s);
      if (k === 'name_en') return s.toUpperCase().replace(/\s+/g, ' ');
      return normalizeBn(s);
    };
    for (const f of fields) {
      const a = norm(f, oaApplicantOcrSnapshot[f]);
      const b = norm(f, curFields[f]);
      if (a && b && a !== b) correctedFields.push(f);
    }
    return {
      ocrModel: String(oaApplicantOcrSnapshot.ocr_model_used || ''),
      totalFields: fields.length,
      correctedCount: correctedFields.length,
      correctedFields,
      hadWarnings: Boolean(oaApplicantOcrSnapshot.hadWarnings),
      wasCleanOcr: correctedFields.length === 0 && !oaApplicantOcrSnapshot.hadWarnings,
      capturedAtMs: oaApplicantOcrSnapshot.capturedAtMs || Date.now()
    };
  }

  function playCloneFeedbackTone(kind = 'ok') {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(kind === 'warn' || kind === 'dup' ? [95, 50, 95] : [35]);
      }
      const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = kind === 'warn' || kind === 'dup' ? 320 : 880;
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.14);
      setTimeout(() => { try { ctx.close(); } catch (_) {} }, 200);
    } catch (_) {}
  }

  // OCR Scanning (Applicant or Member)
  async function runOcrForDataUrl(dataUrl, target = 'applicant', opts = {}) {
    const statusEl = (target === 'member' && $('oaMemberOcrStatus')) ? $('oaMemberOcrStatus') : $('oaOcrStatus');
    if (!opts.silentStatus) showBanner(statusEl, '⏳ AI (DeepSeek Flash মূল) দিয়ে ডকুমেন্ট স্ক্যান হচ্ছে...', 'warn');
    try {
      const { json } = await apiFetchJson('/api/ocr-nid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image: dataUrl,
          room: normalizeRoomCode($('oaRoomCode').value || 'FC-101'),
          aiProvider: localStorage.getItem(STORAGE_KEYS.aiProvider) || 'economy',
          defaultKeySlot: localStorage.getItem('fc_default_key_slot') || 'deepseek',
          geminiModel: localStorage.getItem(STORAGE_KEYS.geminiModel) || 'gemini-3.5-flash-lite',
          deepseekModel: localStorage.getItem('fc_deepseek_model') || 'deepseek-flash',
          apiKey: localStorage.getItem(STORAGE_KEYS.geminiKey) || '',
          deepseekApiKey: localStorage.getItem(STORAGE_KEYS.deepseekKey) || '',
          collectorName: ($('oaCollectorName')?.value || '').trim(),
          docType: target === 'applicant' ? $('s1DocType').value : 'auto',
          maritalStatus: $('s2Marital').value,
          religion: $('s2Religion').value,
          mobileNumber: normalizeMobile($('s2Mobile').value)
        })
      });

      if (!json?.success || !json?.data) {
        const errMsg = json?.error || 'OCR সফল হয়নি';
        if (/API Key/i.test(errMsg) && $('oaDeviceConfigPanel')) {
          $('oaDeviceConfigPanel').style.display = 'block';
          $('oaGeminiKey')?.focus();
        }
        throw new Error(errMsg);
      }
      let d = json.data;
      const isUnreadableCloneScan = !d || d.doc_type === 'unknown' || (d.confidence === 'low' && !d.name_bn && !d.name_en && !d.doc_number);
      if (isUnreadableCloneScan && !opts._rotRetrying && !opts.silentStatus && /^data:image\//i.test(String(dataUrl || ''))) {
        for (const rotDeg of [90, 270, 180]) {
          showBanner(statusEl, `🔄 ছবিটি ঘোরানো আছে কি না যাচাই (${toBnDigits(rotDeg)}° রোটেশন) হচ্ছে...`, 'warn');
          const rotatedUrl = await rotateImageDataUrl(dataUrl, rotDeg);
          if (!rotatedUrl) continue;
          const rotResp = await apiFetchJson('/api/ocr-nid', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              image: rotatedUrl,
              room: normalizeRoomCode($('oaRoomCode').value || 'FC-101'),
              aiProvider: localStorage.getItem(STORAGE_KEYS.aiProvider) || 'economy',
              defaultKeySlot: localStorage.getItem('fc_default_key_slot') || 'deepseek',
              geminiModel: localStorage.getItem(STORAGE_KEYS.geminiModel) || 'gemini-3.5-flash-lite',
              deepseekModel: localStorage.getItem('fc_deepseek_model') || 'deepseek-flash',
              apiKey: localStorage.getItem(STORAGE_KEYS.geminiKey) || '',
              deepseekApiKey: localStorage.getItem(STORAGE_KEYS.deepseekKey) || '',
              collectorName: ($('oaCollectorName')?.value || '').trim(),
              docType: target === 'applicant' ? $('s1DocType').value : 'auto',
              maritalStatus: $('s2Marital').value,
              religion: $('s2Religion').value,
              mobileNumber: normalizeMobile($('s2Mobile').value)
            })
          }).catch(() => null);
          const rd = rotResp?.json?.data;
          if (rotResp?.json?.success && rd && rd.doc_type !== 'unknown' && (rd.name_bn || rd.name_en || rd.doc_number)) {
            rd.ocr_rotated_deg = rotDeg;
            d = rd;
            break;
          }
        }
      }
      if (d.doc_type === 'unknown') {
        const msg = '⚠️ ছবিটিতে কোনো বৈধ বাংলাদেশি NID বা জন্ম নিবন্ধন শনাক্ত হয়নি — স্পষ্ট ছবি তুলে আবার চেষ্টা করুন।';
        if (!opts.silentStatus) showBanner(statusEl, msg, 'err');
        return null;
      }
      if (d.name_bn) d.name_bn = normalizeBn(d.name_bn);
      if (d.father_name_bn) d.father_name_bn = normalizeBn(d.father_name_bn);
      if (d.mother_name_bn) d.mother_name_bn = normalizeBn(d.mother_name_bn);
      if (d.spouse_name_bn) d.spouse_name_bn = normalizeBn(d.spouse_name_bn);
      if (target === 'applicant') {
        const incomingDocNum = canonicalizeDocNumber(d.doc_number || d.nid_number || d.birth_reg_no || '', d.dob || '', d.doc_type || 'nid');
        const currentDocNum = canonicalizeDocNumber($('s1DocNumber')?.value || '', $('s1Dob')?.value || '', $('s1DocType')?.value || 'nid');
        const hasPreviousAppState = Boolean(
          activeAppId
          || activeMedia.photoData
          || activeMedia.signatureData
          || activeMedia.houseData
          || membersList.length > 0
        );
        if (justSubmittedForm || (incomingDocNum.length >= 10 && incomingDocNum !== currentDocNum && (currentDocNum.length >= 10 || hasPreviousAppState))) {
          const confirmed = typeof window.confirm === 'function'
            && window.confirm('⚠️ বর্তমান আবেদনকারীর তথ্য বদলে যাবে। বর্তমান ফর্মের স্থানীয় ড্রাফট আগে সেভ করে নতুন আবেদনকারীর ফর্ম শুরু করবেন?');
          if (!confirmed) {
            if (!opts.silentStatus) showBanner(statusEl, 'বর্তমান আবেদনকারীর তথ্য অপরিবর্তিত রাখা হয়েছে। নতুন আবেদন শুরু করে আবার স্ক্যান করুন।', 'warn');
            return { ok: false, replacementCancelled: true };
          }
          if (!justSubmittedForm && activeDraftDirty) persistDraftSafe(collectFormPayload());
          resetBlankForm({ preserveDraft: !justSubmittedForm });
        }
        ensureCloneSurveyStarted('applicant_ocr');
        const compactNidRef = await makeCompactNidRef(dataUrl);
        if (compactNidRef) activeMedia.nidFrontData = compactNidRef;
        oaApplicantOcrSnapshot = {
          name_bn: d.name_bn || '',
          name_en: d.name_en || '',
          father_name_bn: d.father_name_bn || '',
          mother_name_bn: d.mother_name_bn || '',
          spouse_name_bn: d.spouse_name_bn || '',
          doc_number: d.doc_number || d.nid_number || d.birth_reg_no || '',
          dob: standardizeDate(d.dob || ''),
          ocr_model_used: d.ocr_model_used || '',
          hadWarnings: Boolean(d.needs_review || (Array.isArray(d.ocr_warnings) && d.ocr_warnings.length)),
          capturedAtMs: Date.now()
        };
        saveCloneOfflineScanImage(`img_clone_${oaApplicantOcrSnapshot.doc_number || 'applicant'}`, oaApplicantOcrSnapshot.doc_number, d.name_bn || d.name_en || '', compactNidRef || dataUrl).catch(() => {});
        pendingOcrReviewGate = Boolean(d.needs_review || (Array.isArray(d.ocr_warnings) && d.ocr_warnings.length));
        if ($('oaOcrVerifyGate')) $('oaOcrVerifyGate').style.display = pendingOcrReviewGate ? 'block' : 'none';
        if ($('chkOcrVerifiedGate')) $('chkOcrVerifiedGate').checked = false;
        $('s1DocType').value = d.doc_type === 'birth_certificate' ? 'birth_certificate' : 'nid';
        $('s1Dob').value = standardizeDate(d.dob || $('s1Dob').value);
        $('s1DocNumber').value = d.doc_number || d.nid_number || d.birth_reg_no || '';
        if (d.gender) $('s1Gender').value = d.gender;
        if (d.name_bn) $('s2NameBn').value = d.name_bn;
        if (d.name_en) $('s2NameEn').value = String(d.name_en).toUpperCase();
        if (d.father_name_bn) $('s2FatherBn').value = d.father_name_bn;
        if (d.father_name_en) $('s2FatherEn').value = String(d.father_name_en).toUpperCase();
        if (d.mother_name_bn) $('s2MotherBn').value = d.mother_name_bn;
        if (d.mother_name_en) $('s2MotherEn').value = String(d.mother_name_en).toUpperCase();
        if (d.spouse_name_bn) {
          $('s2SpouseBn').value = d.spouse_name_bn;
          if ($('s2Marital') && $('s2Marital').value === 'অবিবাহিত') $('s2Marital').value = 'বিবাহিত';
        }
        if (d.spouse_name_en) $('s2SpouseEn').value = String(d.spouse_name_en).toUpperCase();
        if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && $('s2Religion') && $('s2Religion').dataset?.userEdited !== 'true') {
          const relInf = FC_HOUSEHOLD_DAG.inferReligionFromNames(d);
          if (relInf && relInf.confidence === 'high' && relInf.religion) {
            setSelectValueNormalized($('s2Religion'), relInf.religion);
          }
        }
        if (d.marital_status_suggestion && $('s2Marital') && $('s2Marital').value === 'বিবাহিত' && d.marital_status_suggestion !== 'বিবাহিত') {
          // Keep user's explicit choice unless spouse already forced married
        } else if (d.marital_status_suggestion && $('s2Marital') && !$('s2Marital').dataset.userEdited) {
          $('s2Marital').value = d.marital_status_suggestion;
        }

        updateSpouseVisibility();
        updateCanonicalDocPreview();
        ensureMainApplicantAsMember1({ syncPrimary: true });
        renderMembers();
        syncMemberCountsToStep5();
        autoDistribute2500();
        const ocrBody = collectFormPayload();
        persistDraftSafe(ocrBody);
        if (!activeGps && navigator.geolocation && $('btnCaptureGps')) {
          try { $('btnCaptureGps').click(); } catch (_) {}
        }
        await checkDuplicateNid(true);
        if (!opts.silentStatus) {
          playCloneFeedbackTone((d.needs_review || (Array.isArray(d.ocr_warnings) && d.ocr_warnings.length)) ? 'warn' : 'ok');
          const ocrWarnText = Array.isArray(d.ocr_warnings) && d.ocr_warnings.length
            ? ` ⚠️ ${escapeHtml(d.ocr_warnings[0])}`
            : (d.needs_review ? ' ⚠️ কিছু অংশ ঝাপসা — অনুগ্রহ করে মিলিয়ে নিন' : '');
          showBanner(
            statusEl,
            `✅ স্ক্যান ও ১ম সদস্য যুক্ত সম্পন্ন (${escapeHtml(d.ocr_model_used || 'AI')}): <b>${escapeHtml(d.name_bn || d.name_en || '')}</b> (${escapeHtml($('s1DocNumber').value)})${ocrWarnText}`,
            (d.needs_review || (Array.isArray(d.ocr_warnings) && d.ocr_warnings.length)) ? 'warn' : 'ok'
          );
        }
        if (!$('s2Mobile')?.value.trim()) {
          focusFieldAndExpandStep($('s2Mobile'));
        }
        return { ok: true, data: d };
      } else {
        ensureCloneSurveyStarted('member_ocr');
        const scanApplicantCtx = {
          nameBn: $('s2NameBn')?.value.trim() || '',
          nameEn: $('s2NameEn')?.value.trim() || '',
          fatherBn: $('s2FatherBn')?.value.trim() || '',
          fatherEn: $('s2FatherEn')?.value.trim() || '',
          motherBn: $('s2MotherBn')?.value.trim() || '',
          motherEn: $('s2MotherEn')?.value.trim() || '',
          spouseBn: $('s2SpouseBn')?.value.trim() || '',
          spouseEn: $('s2SpouseEn')?.value.trim() || '',
          gender: $('s1Gender')?.value || 'নারী',
          maritalStatus: $('s2Marital')?.value || 'বিবাহিত',
          dob: $('s1Dob')?.value || '',
          age: computeAgeFromDob($('s1Dob')?.value || '')
        };
        const memObj = inferScannedMemberDefaults(d, scanApplicantCtx);
        if (memObj.relation === 'পুত্র' || memObj.relation === 'কন্যা') {
          const appGender = $('s1Gender')?.value || 'নারী';
          const appName = $('s2NameBn')?.value.trim() || '';
          const spouseName = $('s2SpouseBn')?.value.trim() || '';
          if (appGender === 'নারী') {
            if (!memObj.motherBn && appName) memObj.motherBn = appName;
            if (!memObj.fatherBn && spouseName) memObj.fatherBn = spouseName;
          } else {
            if (!memObj.fatherBn && appName) memObj.fatherBn = appName;
            if (!memObj.motherBn && spouseName) memObj.motherBn = spouseName;
          }
        }
        if ((memObj.relation === 'স্বামী' || memObj.relation === 'স্ত্রী') && memObj.nameBn && $('s2SpouseBn') && !$('s2SpouseBn').value.trim()) {
          $('s2SpouseBn').value = memObj.nameBn;
          if ($('s2SpouseEn')) $('s2SpouseEn').value = (memObj.nameEn || simpleBnToEnUpper(memObj.nameBn)).toUpperCase();
        }
        ensureMainApplicantAsMember1();
        if (memObj.relation === 'নিজে' || memObj.relation === 'নিজ') memObj.relation = 'অন্যান্য';
        const selfDoc = canonicalizeDocNumber($('s1DocNumber')?.value || '', $('s1Dob')?.value || '', $('s1DocType')?.value || 'nid');
        const selfNameBn = $('s2NameBn')?.value.trim() || '';
        const selfNameEn = $('s2NameEn')?.value.trim() || '';
        const selfDob = $('s1Dob')?.value || '';
        const isSelfByNameDob = Boolean(memObj.dob && selfDob && memObj.dob === selfDob && isSamePersonName(memObj.nameBn, selfNameBn, memObj.nameEn, selfNameEn));
        if ((memObj.docNum && selfDoc && memObj.docNum === selfDoc) || isSelfByNameDob) {
          throw new Error('এই ব্যক্তি মূল আবেদনকারী (সদস্য ১) — একই ব্যক্তিকে দ্বিতীয়বার পরিবারের সদস্য হিসেবে যোগ করা যাবে না।');
        }
        const dupIdx = membersList.findIndex((m) => {
          if (memObj.docNum && m.docNum && m.docNum === memObj.docNum) return true;
          if (memObj.dob && m.dob && memObj.dob === m.dob && isSamePersonName(memObj.nameBn, m.nameBn, memObj.nameEn, m.nameEn)) return true;
          return false;
        });
        let wasRescanUpdate = false;
        if (dupIdx !== -1) {
          const exMem = membersList[dupIdx];
          const okRescan = typeof window !== 'undefined' && typeof window.confirm === 'function'
            ? window.confirm(`⚠️ সতর্কতা: সদস্য ${toBnDigits(dupIdx + 2)} (${exMem.nameBn || exMem.nameEn || exMem.docNum})-এর তথ্য ইতোমধ্যে পূরণ করা আছে!\n\nএকই সদস্য দুইবার যোগ করা যাবে না।\nআপনি কি পূর্বের তথ্য নতুন স্ক্যান দিয়ে আপডেট করতে চান?`)
            : true;
          if (!okRescan) {
            if (!opts.silentStatus) {
              showBanner(statusEl, `🚫 ডুপ্লিকেট প্রতিরোধ: সদস্য ${toBnDigits(dupIdx + 2)} (${escapeHtml(exMem.nameBn || exMem.docNum)}) অপরিবর্তিত রাখা হয়েছে।`, 'warn');
            }
            return { ok: false, duplicate: true, memberNum: dupIdx + 2 };
          }
          membersList[dupIdx] = { ...membersList[dupIdx], ...memObj };
          wasRescanUpdate = true;
        } else {
          membersList.push(memObj);
        }
        if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.reconcileHouseholdRelations === 'function') {
          const fixedIdxs = FC_HOUSEHOLD_DAG.reconcileHouseholdRelations(membersList, scanApplicantCtx);
          fixedIdxs.forEach((fi) => smartSyncMemberEntry(membersList[fi], 'relation'));
        }
        const memPos = dupIdx !== -1 ? dupIdx : membersList.indexOf(memObj);
        renderMembers();
        syncMemberCountsToStep5();
        autoDistribute2500();
        collectFormPayload();
        if (!opts.silentStatus) {
          playCloneFeedbackTone((wasRescanUpdate || d.needs_review || (Array.isArray(d.ocr_warnings) && d.ocr_warnings.length)) ? 'warn' : 'ok');
          const memWarnText = Array.isArray(d.ocr_warnings) && d.ocr_warnings.length
            ? ` ⚠️ ${escapeHtml(d.ocr_warnings[0])}`
            : (d.needs_review ? ' ⚠️ কিছু তথ্য মিলিয়ে নিন' : '');
          const prefixTxt = wasRescanUpdate
            ? `⚠️ রিস্ক্যান আপডেট — সদস্য ${toBnDigits(memPos + 2)}:`
            : `✅ সদস্য ${toBnDigits(memPos !== -1 ? memPos + 2 : membersList.length + 1)} স্ক্যান ও স্মার্ট অটো-ফিল সম্পন্ন:`;
          showBanner(
            statusEl,
            `${prefixTxt} <b>${escapeHtml(memObj.nameBn || memObj.docNum)}</b> (${escapeHtml(memObj.relation)})${memWarnText}`,
            (wasRescanUpdate || d.needs_review || (Array.isArray(d.ocr_warnings) && d.ocr_warnings.length)) ? 'warn' : 'ok'
          );
        }
        return { ok: true, member: memObj, wasRescanUpdate };
      }
    } catch (err) {
      if (!opts.silentStatus) showBanner(statusEl, `❌ স্ক্যান ব্যর্থ: ${escapeHtml(err.message)}`, 'err');
      return { ok: false, error: err.message };
    }
  }

  const CLONE_DOC_HASHES_KEY = 'fc_clone_doc_hashes_v1';

  async function checkDuplicateNid(quietIfClean = false) {
    const docType = $('s1DocType').value;
    const dob = $('s1Dob').value;
    const canon = canonicalizeDocNumber($('s1DocNumber').value, dob, docType);
    if (canon.length < 10) {
      if (!quietIfClean) {
        showBanner($('oaDupWarning'), 'ℹ️ ডুপ্লিকেট যাচাই করতে কমপক্ষে ১০ ডিজিটের NID / BRC নম্বর দিন।', 'warn');
      }
      return null;
    }
    try {
      const localHashes = JSON.parse(localStorage.getItem(CLONE_DOC_HASHES_KEY) || '[]');
      const hitLocal = Array.isArray(localHashes) && localHashes.includes(canon);
      if (hitLocal && !activeAppId) {
        playCloneFeedbackTone('dup');
        showBanner(
          $('oaDupWarning'),
          `⚠️ <b>অফলাইন ডুপ্লিকেট সতর্কতা!</b> NID/BRC <b>${escapeHtml(canon)}</b> আগেই সরকারি পোর্টালে (Gov ID সহ) সাবমিট করা আছে বলে লোকাল ক্যাশে পাওয়া গেছে — যাচাই চলছে...`,
          'warn'
        );
      }
    } catch (_) {}
    try {
      const { json } = await apiFetchJson(`/api/applications?nid=${encodeURIComponent(canon)}`);
      if (json?.exists && json?.application && json.application.appId !== activeAppId) {
        const ex = json.application;
        const isRealGovSubmitted = ex.queueStatus === 'submitted' && Boolean(String(ex.govFamilyId || '').trim());
        if (isRealGovSubmitted) {
          playCloneFeedbackTone('dup');
          showBanner(
            $('oaDupWarning'),
            `🚫 <b>ডুপ্লিকেট সতর্কতা!</b> NID/BRC <b>${escapeHtml(canon)}</b> (${escapeHtml(ex.applicantNameBn || '')}) ইতিমধ্যেই সরকারি পোর্টালে সাবমিট সম্পন্ন (Gov ID: <b>${escapeHtml(ex.govFamilyId)}</b>)। <button type="button" id="btnLoadExistingDup" class="oa-btn oa-btn-outline oa-btn-sm" style="margin-left:6px;">📂 এই ফর্মটি লোড করুন</button>`,
            'err'
          );
        } else {
          showBanner(
            $('oaDupWarning'),
            `ℹ️ NID/BRC <b>${escapeHtml(canon)}</b> (${escapeHtml(ex.applicantNameBn || '')}) এখনো সরকারি সার্ভারে (Gov ID সহ) সাবমিট হয়নি (স্ট্যাটাস: ${escapeHtml(ex.queueStatus)} • সংগ্রহকারী: ${escapeHtml(ex.collectorName || 'অজানা')})। <button type="button" id="btnLoadExistingDup" class="oa-btn oa-btn-outline oa-btn-sm" style="margin-left:6px;">📂 এই ফর্মটি খুলুন</button>`,
            'ok'
          );
        }
        const btn = $('btnLoadExistingDup');
        if (btn) {
          btn.onclick = () => loadSingleApplication(ex.appId);
        }
        return ex;
      }
      if (json?.memberMatch?.application && json.memberMatch.application.appId !== activeAppId) {
        const ma = json.memberMatch.application;
        const isRealMemberGovDup = ma.queueStatus === 'submitted' && Boolean(String(ma.govFamilyId || '').trim());
        if (isRealMemberGovDup) {
          playCloneFeedbackTone('dup');
          showBanner(
            $('oaDupWarning'),
            `⚠️ <b>সদস্য হিসেবে সরকারি ডুপ্লিকেট!</b> NID/BRC <b>${escapeHtml(canon)}</b> (${escapeHtml(json.memberMatch.memberName || '')}) ইতিমধ্যেই <b>${escapeHtml(ma.applicantNameBn || ma.canonicalDocNumber)}</b> (Gov ID: <b>${escapeHtml(ma.govFamilyId)}</b>)-এর পরিবারে সাবমিট করা আছে। <button type="button" id="btnLoadExistingDup" class="oa-btn oa-btn-outline oa-btn-sm" style="margin-left:6px;">📂 ওই পরিবার দেখুন</button>`,
            'warn'
          );
          const btn = $('btnLoadExistingDup');
          if (btn) btn.onclick = () => loadSingleApplication(ma.appId);
        } else if (!quietIfClean) {
          showBanner(
            $('oaDupWarning'),
            `ℹ️ <b>${escapeHtml(canon)}</b> রুমের অন্য একটি অসাবমিট/Gov-ID-বিহীন আবেদনে (${escapeHtml(ma.applicantNameBn || ma.canonicalDocNumber)}) সদস্য হিসেবে রয়েছে।`,
            'ok'
          );
        }
        return ma;
      }
      if (!quietIfClean) {
        showBanner($('oaDupWarning'), `✅ <b>${escapeHtml(canon)}</b> — সরকারি সার্ভারে (Gov ID সহ) কোনো ডুপ্লিকেট পাওয়া যায়নি।`, 'ok');
      } else {
        showBanner($('oaDupWarning'), '');
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  let loadSingleAppSeq = 0;

  async function loadSingleApplication(appId, triggerBtn = null) {
    if (!appId) return false;
    const myLoadSeq = ++loadSingleAppSeq;
    const origBtnText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = '⏳ লোড...';
    }
    showOaToast('⏳ কিউ থেকে আবেদনের সম্পূর্ণ তথ্য ও ছবি লোড হচ্ছে...', 'info');
    try {
      const { ok, status, json } = await apiFetchJson(`/api/applications?id=${encodeURIComponent(appId)}&includeMedia=1`);
      if (myLoadSeq !== loadSingleAppSeq) return false;
      if (ok && json?.application) {
        applyApplicationToForm(json.application, json.media || null);
        if (typeof window.__oaActivateStepCard === 'function') {
          window.__oaActivateStepCard(document.querySelector('.oa-step-card[data-step="1"]'));
        }
        if ($('oaQueuePanel')) $('oaQueuePanel').style.display = 'none';
        if ($('oaNearbyPanel')) $('oaNearbyPanel').style.display = 'none';
        if ($('oaDeviceConfigPanel')) $('oaDeviceConfigPanel').style.display = 'none';
        const loadedName = json.application.applicantNameBn || json.application.canonicalDocNumber || appId;
        const memCnt = 1 + (Array.isArray(membersList) ? membersList.length : 0);
        showOaToast(`✅ লোড সম্পন্ন: ${loadedName} (${toBnDigits(memCnt)} জন সদস্য)`, 'ok');
        window.scrollTo?.({ top: 0, behavior: 'smooth' });
        return true;
      } else {
        const errMsg = status === 401 || status === 403
          ? '🔒 রুমের অ্যাক্সেস টোকেন/সেশন নেই — সেটিংস থেকে সংযোগ করুন।'
          : (status === 405
            ? '⚠️ সার্ভারের দৈনিক ফ্রি কোটা শেষ (HTTP 405) — ভোর ৬:০০ টায় রিসেট হবে।'
            : (json?.error || `আবেদনটি পাওয়া যায়নি বা লোড করা যায়নি (HTTP ${status})।`));
        showBanner($('oaSaveStatusBanner'), errMsg, 'err');
        showOaToast(errMsg, 'err');
        if (status === 404) loadQueueList(true);
        return false;
      }
    } catch (err) {
      if (myLoadSeq !== loadSingleAppSeq) return false;
      const errMsg = `⚠️ আবেদন লোড করা যায়নি: ${err?.message || 'নেটওয়ার্ক ত্রুটি'}`;
      showBanner($('oaSaveStatusBanner'), errMsg, 'err');
      showOaToast(errMsg, 'err');
      return false;
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origBtnText || '✏️ খুলুন';
      }
    }
  }

  async function saveOutboxLocal(item) {
    const idbOk = await saveOutboxItemIdb(item).catch(() => false);
    let localSaved = false;
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEYS.outbox) || '[]');
      const key = item.canonical_doc_number || item.app_id || '';
      const idx = key ? arr.findIndex((x) => (x.canonical_doc_number || x.app_id || '') === key) : -1;
      const compactItem = { ...item, media: {}, ...(item.media && Object.values(item.media).some(Boolean) ? { _hasIdbMedia: true } : {}) };
      if (idx !== -1) arr[idx] = compactItem;
      else arr.unshift(compactItem);
      localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify(arr.slice(0, 40)));
      localSaved = true;
      await updateOutboxBadge();
    } catch (error) {
      updateDraftSaveStatus('error', `অফলাইন আবেদন সংরক্ষণ হয়নি: ${error.message}`);
      await updateOutboxBadge();
    }
    const hasMedia = Boolean(item.media && Object.values(item.media).some(Boolean));
    return { accepted: idbOk || localSaved, mediaSaved: idbOk || !hasMedia };
  }

  function getOutboxLocal() {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEYS.outbox) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) { return []; }
  }

  async function updateOutboxBadge() {
    const localArr = getOutboxLocal();
    const idbArr = await listOutboxItemsIdb().catch(() => []);
    const count = Math.max(localArr.length, idbArr.length);
    const btn = $('btnFlushOffline');
    const cnt = $('oaOfflineCount');
    if (cnt) cnt.textContent = toBnDigits(count);
    if (btn) btn.style.display = count > 0 ? 'inline-flex' : 'none';
  }

  async function submitApplication(targetStatus = 'queued') {
    if (isSubmitting) return false;
    isSubmitting = true;
    const sendBtn = $('btnSendToQueue');
    const draftBtn = $('btnSaveDraft');
    if (sendBtn) sendBtn.disabled = true;
    if (draftBtn) draftBtn.disabled = true;
    try {
      if (Array.isArray(membersList) && membersList.length > 0) {
        membersList.forEach((m) => {
          if (m && typeof smartSyncMemberEntry === 'function') smartSyncMemberEntry(m);
        });
      }
      const body = collectFormPayload();
      body.queue_status = targetStatus;
      if (targetStatus === 'draft' && !activeAppId && !hasMeaningfulFormWork(body)) {
        showBanner($('oaSaveStatusBanner'), 'ℹ️ এখনো কোনো আবেদনকারীর তথ্য পূরণ করা হয়নি — আগে NID বা নাম দিন, তারপর ড্রাফট সেভ করুন।', 'warn');
        showOaToast('ℹ️ আগে তথ্য পূরণ করুন, তারপর ড্রাফট সেভ করুন।', 'warn');
        return false;
      }
      const canonDigits = normalizeDigits(body.canonical_doc_number || '').replace(/[^0-9]/g, '');
      const isCurrentTempId = Boolean(activeAppId && /^(oa_|DRAFT_)/.test(activeAppId));
      const isEditingDraft = Boolean(activeAppId && (!activeAppOriginalMeta || activeAppOriginalMeta.queueStatus === 'draft'));
      const intendedTargetId = (canonDigits.length >= 10 && (!activeAppId || isCurrentTempId || isEditingDraft))
        ? `APP_${canonDigits}`
        : (activeAppId || (canonDigits.length >= 10 ? `APP_${canonDigits}` : ''));
      const prevTempId = ((isCurrentTempId || isEditingDraft) && activeAppId && activeAppId !== intendedTargetId)
        ? activeAppId
        : ((autoDraftTempAppId && intendedTargetId && autoDraftTempAppId !== intendedTargetId && /^(oa_|DRAFT_)/.test(autoDraftTempAppId)) ? autoDraftTempAppId : '');
      if (prevTempId) {
        body.replaces_draft_id = prevTempId;
      }
      if (canonDigits.length >= 10 && isEditingDraft) {
        body.app_id = intendedTargetId;
      }
      const review = validateCloneFormEssentials(body);
      const protectedBlockers = review.blockers.filter((item) => item.id === 'SUP-IDENTITY-REPLACEMENT' || item.id === 'SUP-DRAFT-SCOPE');
      if (protectedBlockers.length) {
        showBanner($('oaSaveStatusBanner'), `⛔ ${escapeHtml(protectedBlockers[0].text)}`, 'err');
        focusFirstValidationBlocker(protectedBlockers);
        return false;
      }

      if (targetStatus === 'queued') {
        if (pendingOcrReviewGate && $('oaOcrVerifyGate')?.style.display !== 'none' && !$('chkOcrVerifiedGate')?.checked) {
          alert('OCR সতর্কতা আছে — অনুগ্রহ করে মূল NID / জন্ম সনদের সাথে মিলিয়ে চেকবক্সে টিক দিন।');
          focusFieldAndExpandStep($('chkOcrVerifiedGate'));
          return false;
        }
        if (review.blockers.length) {
          showBanner($('oaSaveStatusBanner'), `⛔ আবশ্যক ${toBnDigits(review.blockers.length)}টি তথ্য ঠিক না করা পর্যন্ত কিউতে পাঠানো যাবে না: ${escapeHtml(review.blockers[0].text)}`, 'err');
          focusFirstValidationBlocker(review.blockers);
          return false;
        }
      }

      try {
        localStorage.setItem(STORAGE_KEYS.collector, $('oaCollectorName').value.trim() || 'সজীব');
        localStorage.setItem(STORAGE_KEYS.room, normalizeRoomCode($('oaRoomCode').value || 'FC-101'));
      } catch (_) {}
      persistDraftSafe(body);

      if (navigator.onLine === false) {
        const outboxResult = await saveOutboxLocal(body);
        if (!outboxResult.accepted) {
          showBanner($('oaSaveStatusBanner'), '🚫 অফলাইনে আবেদনটি সংরক্ষণ করা যায়নি। স্টোরেজ খালি করুন এবং আবার চেষ্টা করুন।', 'err');
          return false;
        }
        if (targetStatus === 'queued') {
          endCloneSurveyTimer(body, 'offline_outbox_accepted');
          if (typeof window.__oaSetWizardView === 'function') {
            window.__oaSetWizardView('submitted', {
              offline: true,
              name: body.name_bn,
              doc: body.canonical_doc_number,
              warnHtml: !outboxResult.mediaSaved ? '<div style="color:#b45309;">⚠️ IndexedDB-তে ছবি সেভ করা যায়নি — অনলাইন হলে ছবি আবার সংযুক্ত করতে হতে পারে।</div>' : ''
            });
          }
        }
        const mediaNote = !outboxResult.mediaSaved
          ? ' (⚠️ সতর্কতা: IndexedDB-তে ছবি সেভ করা যায়নি — অনলাইন হলে ছবি আবার সংযুক্ত করতে হতে পারে)'
          : '';
        showBanner($('oaSaveStatusBanner'), `📴 ইন্টারনেট নেই — আবেদনটি অফলাইন আউটবক্সে সংরক্ষিত হয়েছে। নেট ফিরলেই সিঙ্ক হবে!${mediaNote}`, 'warn');
        return true;
      }

      try {
        showBanner($('oaSaveStatusBanner'), '⏳ সার্ভারে সংরক্ষণ হচ্ছে...', 'warn');
        const { ok, status, json } = await apiFetchJson('/api/applications', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });

        if (status === 409 && json?.duplicate) {
          showBanner($('oaDupWarning'), `🚫 ${escapeHtml(json.error)}`, 'err');
          showBanner($('oaSaveStatusBanner'), '');
          return false;
        }
        // Terminal 4xx errors (400 bad request, 403 blocked, 409 locked, 413 too large): NEVER poison-pill offline outbox
        if (!ok && status >= 400 && status < 500) {
          showBanner($('oaSaveStatusBanner'), `🚫 সার্ভার অনুরোধ গ্রহণ করেনি (HTTP ${status}): ${escapeHtml(json?.error || 'তথ্য যাচাই করুন')}`, 'err');
          return false;
        }
        if (!ok || !json?.success) {
          throw new Error(json?.error || `HTTP ${status}`);
        }

        clearTimeout(draftSaveTimer);
        draftSaveTimer = null;
        clearTimeout(autoDraftCloudTimer);
        autoDraftCloudTimer = null;
        activeAppId = json.application.appId;
        autoDraftTempAppId = (targetStatus === 'draft' && /^(oa_|DRAFT_)/.test(activeAppId)) ? activeAppId : '';
        activeAppOriginalMeta = {
          collectorName: json.application.collectorName || body.collector_name || '',
          roomCode: json.application.roomCode ? normalizeRoomCode(json.application.roomCode) : normalizeRoomCode(body.room_code),
          canonicalDocNumber: json.application.canonicalDocNumber || body.canonical_doc_number || '',
          queueStatus: json.application.queueStatus || targetStatus
        };
        justSubmittedForm = targetStatus === 'queued';
        if (targetStatus === 'queued') {
          if (activeDraftScope && activeDraftSessionId) clearCloneDraftStorage(activeDraftScope, activeDraftSessionId, false);
          await removeMatchingOutboxEntries({ appId: activeAppId, canonicalDoc: body.canonical_doc_number, draftSessionId: activeDraftSessionId, draftOnly: true });
          endCloneSurveyTimer(body);
        } else {
          body.app_id = activeAppId;
          lastCloudDraftSignature = computeAutoDraftSignature(body);
          lastCloudDraftSyncedAtMs = Date.now();
          persistDraftSafe({ ...body, _savedAtMs: lastCloudDraftSyncedAtMs }, { skipCloudSync: true });
          hasUnsavedFormEdits = false;
          isUntouchedBootDraft = false;
          updateDraftSaveStatus('cloud_saved', lastCloudDraftSyncedAtMs);
        }
        syncActionButtonsForActiveApp();
        renderStartDraftCard();
        emitCloneBroadcast('apps_changed', { appId: activeAppId, queueStatus: targetStatus });
        loadQueueList(true).catch((e) => console.warn('[CloneQueue] refresh error:', e?.message || e));

        const sentAnyMedia = Boolean(body.media && Object.values(body.media).some(Boolean));
        const mediaSaveWarn = (sentAnyMedia && json.mediaSaved === false)
          ? `<div style="margin-top:4px; color:#b91c1c; font-size:0.78rem;">⚠️ ছবি ক্লাউডে সংরক্ষণ ব্যর্থ: ${escapeHtml(json.mediaError || 'ছবি সীমা বা সার্ভার ত্রুটি')}</div>`
          : '';
        const omittedWarn = Array.isArray(json.omittedMediaFields) && json.omittedMediaFields.length
          ? `<div style="margin-top:4px; color:#b45309; font-size:0.78rem;">⚠️ সাইজ বড় হওয়ায় কিছু ছবি বাদ পড়েছে: ${escapeHtml(json.omittedMediaFields.join(', '))}</div>`
          : '';
        const reviewWarnsHtml = Array.isArray(review.warnings) && review.warnings.length
          ? `<div style="margin-top:4px; color:#b45309; font-size:0.78rem;">⚠️ যাচাই নোট: ${escapeHtml(review.warnings.map((w) => w.text).slice(0, 2).join(' • '))}</div>`
          : '';
        const combinedMediaWarn = `${mediaSaveWarn}${omittedWarn}${reviewWarnsHtml}`;
        if (targetStatus === 'queued') {
          if (typeof window.__oaSetWizardView === 'function') {
            window.__oaSetWizardView('submitted', {
              offline: false,
              name: body.name_bn,
              doc: body.canonical_doc_number,
              warnHtml: combinedMediaWarn
            });
          }
          showBanner(
            $('oaSaveStatusBanner'),
            `✅ <b>${escapeHtml(body.name_bn)}</b> (${escapeHtml(body.canonical_doc_number)}) বুকমার্কলেটের উপরের কিউতে পাঠানো হয়েছে! <button type="button" id="btnStartNextApp" class="oa-btn oa-btn-primary oa-btn-sm" style="margin-left:8px;">🆕 পরের ব্যক্তির ফর্ম শুরু করুন</button>${combinedMediaWarn}`,
            combinedMediaWarn ? 'warn' : 'ok'
          );
          if ($('btnStartNextApp')) {
            $('btnStartNextApp').onclick = () => {
              startFreshFormAtStep1({ preserveDraft: false });
            };
          }
        } else {
          showBanner(
            $('oaSaveStatusBanner'),
            `💾 ড্রাফট ক্লাউডে সেভ হয়েছে (${escapeHtml(activeAppId)})। <button type="button" id="btnDraftSavedStartNew" class="oa-btn oa-btn-primary oa-btn-sm" style="margin-left:8px;">🆕 নতুন ফর্ম শুরু করুন</button>${combinedMediaWarn}`,
            combinedMediaWarn ? 'warn' : 'ok'
          );
          if ($('btnDraftSavedStartNew')) {
            $('btnDraftSavedStartNew').onclick = () => {
              startFreshFormAtStep1({ preserveDraft: false });
            };
          }
        }
        return true;
      } catch (err) {
        const outboxResult = await saveOutboxLocal(body);
        if (!outboxResult.accepted) {
          showBanner($('oaSaveStatusBanner'), `🚫 সার্ভার সংযোগ ব্যর্থ (${escapeHtml(err.message)}) এবং অফলাইন সংরক্ষণও ব্যর্থ হয়েছে.`, 'err');
          return false;
        }
        if (targetStatus === 'queued') endCloneSurveyTimer(body, 'offline_outbox_accepted');
        const mediaNote = !outboxResult.mediaSaved
          ? ' (⚠️ ছবি IndexedDB-তে সংরক্ষণ ব্যর্থ)'
          : '';
        showBanner($('oaSaveStatusBanner'), `⚠️ সার্ভার সংযোগ ব্যর্থ (${escapeHtml(err.message)}) — অফলাইন আউটবক্সে সংরক্ষিত হয়েছে।${mediaNote}`, 'warn');
        return true;
      }
    } finally {
      isSubmitting = false;
      if (sendBtn) sendBtn.disabled = false;
      if (draftBtn) draftBtn.disabled = false;
    }
  }

  async function flushOfflineOutbox() {
    if (isFlushingOutbox || navigator.onLine === false) return;
    isFlushingOutbox = true;
    try {
      const idbRows = await listOutboxItemsIdb().catch(() => []);
      const localRows = getOutboxLocal();
      const mergedMap = new Map();
      for (const r of localRows) {
        const k = r?.canonical_doc_number || r?.app_id || '';
        if (k) mergedMap.set(k, { idbFid: '', item: r });
      }
      for (const row of idbRows) {
        const k = row?.item?.canonical_doc_number || row?.item?.app_id || row.fid;
        if (k) mergedMap.set(k, { idbFid: row.fid, item: row.item });
      }
      if (mergedMap.size === 0) return;
      const remainingLocal = [];
      for (const entry of mergedMap.values()) {
        try {
          const { ok, status, json } = await apiFetchJson('/api/applications', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(entry.item)
          });
          // Drop on success OR permanent 4xx rejection (avoid infinite poison-pill retries)
          if ((ok && json?.success) || (status >= 400 && status < 500 && status !== 429)) {
            if (entry.idbFid) await removeOutboxItemIdb(entry.idbFid).catch(() => {});
          } else {
            remainingLocal.push({ ...entry.item, media: {} });
          }
        } catch (_) {
          remainingLocal.push({ ...entry.item, media: {} });
        }
      }
      try { localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify(remainingLocal)); } catch (_) {}
      emitCloneBroadcast('apps_changed', { source: 'outbox_flush' });
      await updateOutboxBadge();
      await loadQueueList(true);
    } finally {
      isFlushingOutbox = false;
    }
  }

  function getCloneAppEventTimestamp(app) {
    return Number(app?.updatedAtMs || app?.submittedAtMs || app?.createdAtMs || 0) || 0;
  }

  function formatCloneDhakaDateTime(tsMs) {
    const ms = Number(tsMs || 0);
    if (!ms || !Number.isFinite(ms)) {
      return { dayKey: 'unknown', dayLabel: 'তারিখ অজানা', fullDate: 'তারিখ নেই', time: 'সময় নেই' };
    }
    const d = new Date(ms);
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(d);
      const pv = {};
      parts.forEach((p) => { if (p.type !== 'literal') pv[p.type] = p.value; });
      const dayKey = `${pv.year}-${pv.month}-${pv.day}`;
      const todayKey = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
      const yestKey = new Date(Date.now() + 6 * 3600000 - 86400000).toISOString().slice(0, 10);
      const bnDate = d.toLocaleDateString('bn-BD', { timeZone: 'Asia/Dhaka', year: 'numeric', month: 'long', day: 'numeric' });
      const prefix = dayKey === todayKey ? 'আজ · ' : (dayKey === yestKey ? 'গতকাল · ' : '');
      const time = d.toLocaleTimeString('bn-BD', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit' });
      return { dayKey, dayLabel: `${prefix}${bnDate}`, fullDate: bnDate, time };
    } catch (_) {
      return {
        dayKey: d.toISOString().slice(0, 10),
        dayLabel: d.toLocaleDateString('bn-BD'),
        fullDate: d.toLocaleDateString('bn-BD'),
        time: d.toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' })
      };
    }
  }

  function updateQueueFilterTabCounts(summary = null) {
    const sm = summary || queueSummaryMeta;
    if (!sm) return;
    const countMap = {
      all: sm.total ?? 0,
      queued: sm.queued ?? 0,
      in_progress: sm.in_progress ?? 0,
      needs_fix: sm.needs_fix ?? 0,
      submitted: sm.submitted ?? 0,
      draft: sm.draft ?? 0
    };
    document.querySelectorAll('#oaQueueFilters [data-q-count]').forEach((el) => {
      const key = el.getAttribute('data-q-count');
      if (key && countMap[key] !== undefined) {
        el.textContent = `(${toBnDigits(countMap[key])})`;
      }
    });
    const dateSel = $('oaQueueDateFilter');
    if (dateSel && Array.isArray(sm.availableDates)) {
      const prev = activeQueueDateFilter || dateSel.value || '';
      const sig = sm.availableDates.join('|');
      if (dateSel.dataset.lastDatesSig !== sig) {
        dateSel.dataset.lastDatesSig = sig;
        dateSel.innerHTML = '<option value="">📅 সব তারিখ</option>' + sm.availableDates.map((dayKey) => {
          const d = new Date(`${dayKey}T12:00:00+06:00`);
          const label = Number.isFinite(d.getTime())
            ? d.toLocaleDateString('bn-BD', { timeZone: 'Asia/Dhaka', year: 'numeric', month: 'short', day: 'numeric' })
            : dayKey;
          return `<option value="${escapeHtml(dayKey)}">📅 ${escapeHtml(label)}</option>`;
        }).join('');
      }
      if (prev && sm.availableDates.includes(prev)) dateSel.value = prev;
    }
  }

  function renderQueueListFromCache() {
    const listEl = $('oaQueueList');
    if (!listEl) return;
    updateQueueFilterTabCounts();

    const qNorm = activeQueueSearch ? normalizeDigits(activeQueueSearch).toLowerCase() : '';
    const visibleApps = queueItemsCache.filter((a) => {
      if (activeQueueFilter !== 'all' && a.queueStatus !== activeQueueFilter) return false;
      if (activeQueueDateFilter) {
        const dt = formatCloneDhakaDateTime(getCloneAppEventTimestamp(a));
        if (dt.dayKey !== activeQueueDateFilter) return false;
      }
      if (qNorm) {
        const hay = normalizeDigits(`${a.applicantNameBn || ''} ${a.applicantNameEn || ''} ${a.canonicalDocNumber || ''} ${a.collectorName || ''} ${a.mobileNumber || ''} ${a.govFamilyId || ''} ${a.village || ''}`).toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    }).sort((a, b) => getCloneAppEventTimestamp(b) - getCloneAppEventTimestamp(a));

    const pagWrap = $('oaQueuePagination');
    const prevBtn = $('btnQueuePrevPage');
    const nextBtn = $('btnQueueNextPage');
    const pageInfo = $('oaQueuePageInfo');
    if (pagWrap && pageInfo && prevBtn && nextBtn) {
      const pg = queuePaginationMeta || {};
      const curPage = Math.max(1, Number(pg.page || activeQueuePage || 1));
      const totalPages = Math.max(1, Number(pg.totalPages || 1));
      const totalItems = Number(pg.totalItems ?? visibleApps.length);
      pagWrap.style.display = (totalItems > 0 || totalPages > 1) ? 'flex' : 'none';
      pageInfo.textContent = `পৃষ্ঠা ${toBnDigits(curPage)} / ${toBnDigits(totalPages)} • মোট ${toBnDigits(totalItems)}টি`;
      prevBtn.disabled = curPage <= 1;
      nextBtn.disabled = curPage >= totalPages;
    }

    if (visibleApps.length === 0) {
      listEl.innerHTML = '<div style="text-align:center; color:#64748b; font-size:0.8rem; padding:14px;">এই ফিল্টারে কোনো আবেদন বা কাজের হিস্টোরি নেই।</div>';
      return;
    }
    const stLabels = {
      queued: '⏳ কিউতে',
      in_progress: '✍️ এন্ট্রি চলছে',
      needs_fix: '⚠️ সংশোধন বাকি',
      submitted: '✅ শেষ',
      draft: '📝 ড্রাফট'
    };

    const groups = new Map();
    const startSerial = (Math.max(1, Number(queuePaginationMeta?.page || activeQueuePage || 1)) - 1) * activeQueuePageSize;
    visibleApps.forEach((a, idx) => {
      const evTs = getCloneAppEventTimestamp(a);
      const dt = formatCloneDhakaDateTime(evTs);
      if (!groups.has(dt.dayKey)) groups.set(dt.dayKey, { dayLabel: dt.dayLabel, items: [] });
      groups.get(dt.dayKey).items.push({ a, dt, serial: startSerial + idx + 1 });
    });

    listEl.innerHTML = Array.from(groups.values()).map((grp) => `
      <div class="oa-queue-date-group">
        <div class="oa-queue-date-hdr">
          <span>📅 ${escapeHtml(grp.dayLabel)}</span>
          <span>${toBnDigits(grp.items.length)}টি কাজ</span>
        </div>
        ${grp.items.map(({ a, dt, serial }) => {
          const createdInfo = (a.createdAtMs && a.updatedAtMs && Math.abs(a.updatedAtMs - a.createdAtMs) > 60000)
            ? ` • তৈরি: ${formatCloneDhakaDateTime(a.createdAtMs).time}`
            : '';
          return `
            <div class="oa-queue-item">
              <div style="flex:1; min-width:200px;">
                <div style="font-weight:800; font-size:0.84rem;">
                  <span style="color:#64748b;">${toBnDigits(serial)}.</span>
                  ${escapeHtml(a.applicantNameBn || 'নাম নেই')}
                  <span class="oa-status-tag st-${escapeHtml(a.queueStatus)}">${stLabels[a.queueStatus] || a.queueStatus}</span>
                </div>
                <div class="oa-queue-time">📅 ${escapeHtml(dt.fullDate)} • 🕒 ${escapeHtml(dt.time)}${escapeHtml(createdInfo)}</div>
                <div style="font-size:0.74rem; color:#475569;">ID: <b>${escapeHtml(a.canonicalDocNumber || '-')}</b> • সংগ্রহ: ${escapeHtml(a.collectorName || '-')} • সদস্য: ${toBnDigits(Math.max(1, Number(a.memberCount || 0)))}জন${a.village ? ` • গ্রাম: ${escapeHtml(a.village)}` : ''}${a.govFamilyId ? ` • Gov ID: <b>${escapeHtml(a.govFamilyId)}</b>` : ''}</div>
                ${a.fixNote ? `<div style="font-size:0.74rem; color:#b91c1c; font-weight:700;">নোট: ${escapeHtml(a.fixNote)}</div>` : ''}
              </div>
              <div class="oa-queue-actions">
                <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-load-app="${escapeHtml(a.appId)}">✏️ খুলুন</button>
                ${a.queueStatus === 'draft' ? `<button type="button" class="oa-btn oa-btn-outline oa-btn-danger-outline oa-btn-sm" data-delete-app="${escapeHtml(a.appId)}" data-delete-name="${escapeHtml(a.applicantNameBn || a.canonicalDocNumber || a.appId)}">🗑️ মুছুন</button>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `).join('');
  }

  function renderQueueStatusMessage(html, tone = 'info') {
    const listEl = $('oaQueueList');
    if (!listEl) return;
    const bg = tone === 'err' ? '#fef2f2' : (tone === 'warn' ? '#fffbeb' : '#f8fafc');
    const bd = tone === 'err' ? '#fecaca' : (tone === 'warn' ? '#fcd34d' : '#cbd5e1');
    const fg = tone === 'err' ? '#991b1b' : (tone === 'warn' ? '#92400e' : '#334155');
    listEl.innerHTML = `<div style="text-align:center; background:${bg}; border:1px solid ${bd}; color:${fg}; border-radius:10px; font-size:0.82rem; font-weight:600; padding:14px 12px;">${html}</div>`;
    listEl.querySelector('[data-queue-action="settings"]')?.addEventListener('click', () => {
      if ($('oaDeviceConfigPanel')) $('oaDeviceConfigPanel').style.display = 'block';
    });
    listEl.querySelector('[data-queue-action="retry"]')?.addEventListener('click', () => loadQueueList(true));
  }

  async function loadQueueList(force = false) {
    const isPanelOpen = Boolean($('oaQueuePanel') && $('oaQueuePanel').style.display !== 'none');
    if (navigator.onLine === false) {
      if (force && isPanelOpen && queueItemsCache.length === 0) {
        renderQueueStatusMessage('📴 ইন্টারনেট সংযোগ নেই — অফলাইন থাকায় সার্ভারের কিউ লোড করা যাচ্ছে না।', 'warn');
      }
      return;
    }
    if (!force && document.hidden) return;
    if (isCloneApiPausedForRoom($('oaRoomCode')?.value || 'FC-101', force)) {
      if (isPanelOpen && queueItemsCache.length === 0) {
        const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
        renderQueueStatusMessage(
          cloneApiAuthBlockedRoom === room
            ? `🔒 রুম <b>${escapeHtml(room)}</b>-এ সংযুক্ত নন। <button type="button" class="oa-btn oa-btn-primary oa-btn-sm" data-queue-action="settings" style="margin-left:6px;">⚙️ সেটিংস খুলুন</button>`
            : '⏳ সার্ভার সাময়িকভাবে বিরতিতে আছে — কিছুক্ষণ পরে রিফ্রেশ করুন। <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-queue-action="retry" style="margin-left:6px;">🔄 আবার চেষ্টা</button>',
          'warn'
        );
      }
      return;
    }
    if (isLoadingQueue && !force) return;
    isLoadingQueue = true;
    const mySeq = ++queueLoadSeq;
    if (force && isPanelOpen) {
      renderQueueStatusMessage('⏳ সার্ভার থেকে কাজের তালিকা ও কিউ লোড হচ্ছে...', 'info');
    }
    try {
      const room = normalizeRoomCode($('oaRoomCode').value || 'FC-101');
      const qs = new URLSearchParams({
        room,
        status: activeQueueFilter || 'all',
        page: String(Math.max(1, activeQueuePage || 1)),
        limit: String(activeQueuePageSize || 25)
      });
      if (activeQueueDateFilter) qs.set('date', activeQueueDateFilter);
      if (activeQueueSearch) qs.set('q', activeQueueSearch);
      const { ok, status, json } = await apiFetchJson(`/api/applications?${qs.toString()}&lite=1`);
      if (mySeq !== queueLoadSeq) return;
      if (!ok || !json?.success) {
        if (isPanelOpen) {
          if (status === 401 || status === 403) {
            renderQueueStatusMessage(`🔒 রুম <b>${escapeHtml(room)}</b>-এ অ্যাক্সেস নেই (HTTP ${status}) — সেটিংস থেকে রুম টোকেন বা পেয়ারিং লিংক দিয়ে সংযোগ করুন। <button type="button" class="oa-btn oa-btn-primary oa-btn-sm" data-queue-action="settings" style="margin-left:6px;">⚙️ সেটিংস খুলুন</button>`, 'warn');
          } else if (status === 405) {
            renderQueueStatusMessage('⚠️ সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে (HTTP 405)। ভোর ৬:০০ টায় কোটা রিসেট হবে। <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-queue-action="retry" style="margin-left:6px;">🔄 আবার চেষ্টা</button>', 'err');
          } else {
            renderQueueStatusMessage(`⚠️ কিউ লোড ব্যর্থ (HTTP ${status}): ${escapeHtml(json?.error || 'সার্ভার ত্রুটি')} <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-queue-action="retry" style="margin-left:6px;">🔄 আবার চেষ্টা</button>`, 'err');
          }
        }
        return;
      }
      queueItemsCache = Array.isArray(json.applications) ? json.applications : [];
      queueSummaryMeta = json.summary || null;
      if (json.pagination && typeof json.pagination === 'object') {
        queuePaginationMeta = json.pagination;
        activeQueuePage = Number(json.pagination.page || activeQueuePage || 1);
      } else {
        queuePaginationMeta = {
          page: 1,
          limit: activeQueuePageSize || 25,
          totalItems: queueItemsCache.length,
          totalPages: 1,
          hasPrev: false,
          hasNext: false
        };
      }
      try {
        const hashes = Array.isArray(json?.summary?.submittedGovDocHashes)
          ? json.summary.submittedGovDocHashes
          : queueItemsCache
            .filter((a) => a && a.queueStatus === 'submitted' && Boolean(String(a.govFamilyId || '').trim()))
            .map((a) => a.canonicalDocNumber)
            .filter(Boolean);
        localStorage.setItem(CLONE_DOC_HASHES_KEY, JSON.stringify(hashes));
      } catch (_) {}
      const smCounts = json.summary || null;
      const activeCount = smCounts
        ? Number((smCounts.queued || 0) + (smCounts.needs_fix || 0) + (smCounts.in_progress || 0))
        : queueItemsCache.filter((a) => a.queueStatus === 'queued' || a.queueStatus === 'needs_fix' || a.queueStatus === 'in_progress').length;
      if ($('oaQueueCountBadge')) $('oaQueueCountBadge').textContent = toBnDigits(activeCount);

      const myColRaw = ($('oaCollectorName').value || '').trim();
      const myNameNorm = normalizeBn(myColRaw);
      const isMeBlocked = Boolean(myColRaw && cloneBlockedCollectors.some((b) => String(b || '').toLowerCase() === myColRaw.toLowerCase()));
      const currentOpenApp = activeAppId ? queueItemsCache.find((a) => a.appId === activeAppId) : null;
      if (currentOpenApp && currentOpenApp.queueStatus) {
        if (activeAppOriginalMeta) {
          activeAppOriginalMeta.queueStatus = currentOpenApp.queueStatus;
        } else {
          activeAppOriginalMeta = {
            collectorName: currentOpenApp.collectorName || '',
            roomCode: currentOpenApp.roomCode ? normalizeRoomCode(currentOpenApp.roomCode) : normalizeRoomCode($('oaRoomCode')?.value || 'FC-101'),
            canonicalDocNumber: currentOpenApp.canonicalDocNumber || '',
            queueStatus: currentOpenApp.queueStatus
          };
        }
        syncActionButtonsForActiveApp();
      }
      const myFix = queueItemsCache.find((a) => a.queueStatus === 'needs_fix' && (!myNameNorm || normalizeBn(a.collectorName || '') === myNameNorm));
      if (isMeBlocked) {
        showBanner(
          $('oaNeedsFixBanner'),
          `🚫 এই রুমে <b>${escapeHtml(myColRaw)}</b>-এর এক্সেস কোঅর্ডিনেটর কর্তৃক সাময়িকভাবে স্থগিত করা হয়েছে।`,
          'err'
        );
      } else if (currentOpenApp && currentOpenApp.queueStatus === 'submitted' && !justSubmittedForm) {
        if (lastNotifiedSubmittedId !== currentOpenApp.appId) {
          lastNotifiedSubmittedId = currentOpenApp.appId;
          try { playCloneFeedbackTone('ok'); } catch (_) {}
        }
        showBanner(
          $('oaNeedsFixBanner'),
          `✅ আপনার খোলা ফর্মটি ইতিমধ্যেই সরকারি পোর্টালে সাবমিট সম্পন্ন হয়েছে${currentOpenApp.govFamilyId ? ` (Family ID: <b>${escapeHtml(currentOpenApp.govFamilyId)}</b>)` : ''}! ডুপ্লিকেট এড়াতে নতুন ফর্ম শুরু করুন। <button type="button" class="oa-btn oa-btn-primary oa-btn-sm" id="btnCloneResetAfterSubmit" style="margin-left:6px;">🆕 নতুন ফর্ম</button>`,
          'ok'
        );
        const rBtn = $('btnCloneResetAfterSubmit');
        if (rBtn) rBtn.onclick = () => resetBlankForm();
      } else if (currentOpenApp && currentOpenApp.queueStatus === 'needs_fix') {
        const fixSig = `${currentOpenApp.appId}|${currentOpenApp.fixNote || ''}|${currentOpenApp.updatedAtMs || 0}`;
        if (lastNotifiedFixSig !== fixSig) {
          lastNotifiedFixSig = fixSig;
          try { playCloneFeedbackTone('dup'); } catch (_) {}
        }
        showBanner(
          $('oaNeedsFixBanner'),
          `⚠️ আপনার খোলা ফর্মটি অপারেটর সংশোধনের জন্য ফেরত পাঠিয়েছেন: "${escapeHtml(currentOpenApp.fixNote || 'তথ্য যাচাই করুন')}"`,
          'warn'
        );
      } else if (currentOpenApp && currentOpenApp.queueStatus === 'in_progress' && currentOpenApp.claimedBy) {
        showBanner(
          $('oaNeedsFixBanner'),
          `✍️ অপারেটর <b>${escapeHtml(currentOpenApp.claimedBy)}</b> এই মুহূর্তে আপনার খোলা ফর্মটি পোর্টালে এন্ট্রি করছেন।`,
          'ok'
        );
      } else if (myFix && myFix.appId !== activeAppId) {
        const fixSig = `${myFix.appId}|${myFix.fixNote || ''}|${myFix.updatedAtMs || 0}`;
        if (lastNotifiedFixSig !== fixSig) {
          lastNotifiedFixSig = fixSig;
          try { playCloneFeedbackTone('dup'); } catch (_) {}
        }
        showBanner(
          $('oaNeedsFixBanner'),
          `⚠️ অপারেটর <b>${escapeHtml(myFix.applicantNameBn || myFix.canonicalDocNumber)}</b>-এর ফর্ম সংশোধনের জন্য ফেরত পাঠিয়েছেন: "${escapeHtml(myFix.fixNote || 'তথ্য যাচাই করুন')}" <button type="button" class="oa-btn oa-btn-warn oa-btn-sm" id="btnQuickLoadFix">✏️ এখনই ঠিক করুন</button>`,
          'warn'
        );
        const qBtn = $('btnQuickLoadFix');
        if (qBtn) qBtn.onclick = () => loadSingleApplication(myFix.appId);
      } else if (!(activeQueueFilter !== 'all' || activeQueueDateFilter || activeQueueSearch) || Number(smCounts?.needs_fix || 0) === 0) {
        showBanner($('oaNeedsFixBanner'), '');
      }

      if ($('oaQueueSummaryPill') && json?.summary) {
        const sm = json.summary;
        const accPart = sm.ocrAnalytics && sm.ocrAnalytics.totalTracked > 0 ? ` • 🎯 OCR: ${toBnDigits(sm.ocrAnalytics.accuracyPct)}%` : '';
        $('oaQueueSummaryPill').textContent = `মোট: ${toBnDigits(sm.total || 0)} • কিউ: ${toBnDigits(sm.queued || 0)} • চলমান: ${toBnDigits(sm.in_progress || 0)} • সংশোধন: ${toBnDigits(sm.needs_fix || 0)} • শেষ: ${toBnDigits(sm.submitted || 0)} • ড্রাফট: ${toBnDigits(sm.draft || 0)}${accPart}`;
      }
      renderQueueListFromCache();
      renderStartDraftCard();
    } catch (err) {
      if (isPanelOpen && mySeq === queueLoadSeq) {
        renderQueueStatusMessage(`⚠️ সার্ভার থেকে কিউ লোড করা যায়নি: ${escapeHtml(err?.message || 'নেটওয়ার্ক ত্রুটি')} <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-queue-action="retry" style="margin-left:6px;">🔄 আবার চেষ্টা</button>`, 'err');
      }
    }
    finally {
      if (mySeq === queueLoadSeq) isLoadingQueue = false;
    }
  }

  async function refreshCloneBlockedCollectors() {
    try {
      const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
      const { ok, json } = await apiFetchJson(`/api/collectors?room=${encodeURIComponent(room)}`, { timeoutMs: 8000 });
      if (ok && Array.isArray(json?.blocked)) {
        cloneBlockedCollectors = json.blocked;
      }
    } catch (_) {}
  }

  let _lastAppliedCloneRemoteCfgVer = 0;

  function applyCloneRemoteAdminConfig(cfg) {
    if (!cfg || typeof cfg !== 'object' || typeof document === 'undefined') return;
    const ver = Number(cfg.configVer || 0);
    if (ver > 0 && ver === _lastAppliedCloneRemoteCfgVer) return;
    _lastAppliedCloneRemoteCfgVer = ver;
    window.__fcRemoteConfig = cfg;

    // 1. Surface Kill-Switch (Clone App Maintenance Mode)
    const maintId = 'fcCloneAdminMaintOverlay';
    let maintEl = document.getElementById(maintId);
    if (cfg.surfaces && cfg.surfaces.clone === false) {
      if (!maintEl) {
        maintEl = document.createElement('div');
        maintEl.id = maintId;
        maintEl.style.cssText = 'position:fixed;inset:0;z-index:999999;background:rgba(11,30,59,0.97);color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;font-family:inherit;';
        document.body.appendChild(maintEl);
      }
      const msg = String(cfg.maintenanceMessage || 'সিস্টেম রক্ষণাবেক্ষণের কাজ চলছে।');
      maintEl.innerHTML = `<div style="max-width:440px;background:#16325c;border:1.5px solid rgba(45,212,191,0.45);border-radius:18px;padding:26px 22px;"><div style="font-size:40px;margin-bottom:8px;">🛠️</div><h2 style="margin:0 0 10px;font-size:20px;">ফিল্ড সার্ভে অ্যাপ সাময়িকভাবে বন্ধ</h2><p style="margin:0;font-size:14.5px;color:#e2e8f0;line-height:1.6;"></p></div>`;
      const p = maintEl.querySelector('p');
      if (p) p.textContent = msg;
    } else if (maintEl) {
      maintEl.remove();
    }

    // 2. Global Announcement Banner
    const banId = 'fcCloneAdminBanner';
    let banEl = document.getElementById(banId);
    const ann = cfg.announcement || {};
    const dismissedTs = Number(sessionStorage.getItem('fc_clone_ann_dismissed_ts') || 0);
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
      banEl.style.cssText = `position:sticky;top:0;z-index:9999;background:${colors.bg};color:${colors.fg};border-bottom:2px solid ${colors.bd};padding:9px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:13px;font-weight:700;`;
      banEl.innerHTML = `<div><span>📢 </span><span class="fc-ann-title"></span><span class="fc-ann-body" style="font-weight:500;"></span></div><button type="button" style="border:none;background:rgba(0,0,0,0.08);color:inherit;border-radius:6px;padding:3px 9px;cursor:pointer;font-weight:800;">✕</button>`;
      banEl.querySelector('.fc-ann-title').textContent = ann.title ? `${ann.title}: ` : '';
      banEl.querySelector('.fc-ann-body').textContent = ann.text || '';
      banEl.querySelector('button').onclick = () => {
        try { sessionStorage.setItem('fc_clone_ann_dismissed_ts', String(ann.updatedAtMs || Date.now())); } catch (_) {}
        banEl.remove();
      };
    } else if (banEl && !ann.enabled) {
      banEl.remove();
    }

    // 3. Feature Flags & AI Policy
    const feats = cfg.features || {};
    window.__fcDisableAutoDraftCloud = feats.autoDraftCloud === false;
    window.__fcAllowNewSubmissions = feats.allowNewSubmissions !== false;
    const sendBtn = document.getElementById('btnSendToQueue');
    if (sendBtn) sendBtn.disabled = feats.allowNewSubmissions === false;
    const radarPanel = document.getElementById('oaNearbyPanel');
    const radarToggle = document.getElementById('btnToggleNearbyRadar');
    const wizNearbyBtn = document.getElementById('btnWizardOpenNearby');
    if (radarPanel && feats.nearbyRadar === false) radarPanel.style.display = 'none';
    if (radarToggle) radarToggle.style.display = feats.nearbyRadar === false ? 'none' : '';
    if (wizNearbyBtn) wizNearbyBtn.style.display = feats.nearbyRadar === false ? 'none' : '';
    const pSel = document.getElementById('oaAiProvider');
    const mSel = document.getElementById('oaGeminiModel');
    if (cfg.ai && cfg.ai.forceProvider) {
      if (pSel && cfg.ai.defaultProvider) { pSel.value = cfg.ai.defaultProvider; pSel.disabled = true; }
      if (mSel && cfg.ai.defaultGeminiModel) { mSel.value = cfg.ai.defaultGeminiModel; mSel.disabled = true; }
    } else {
      if (pSel) pSel.disabled = false;
      if (mSel) mSel.disabled = false;
    }
  }

  function applyCloneMetaSync(meta = {}, msgs = []) {
    if (meta && meta.remoteConfig && typeof applyCloneRemoteAdminConfig === 'function') {
      applyCloneRemoteAdminConfig(meta.remoteConfig);
    }
    const appsV = Number(meta.apps_ver || 0);
    const colV = Number(meta.collectors_ver || 0);
    let needQueue = false;
    let needBlocked = false;
    if (appsV > 0) {
      if (cloneLastAppsVer > 0 && appsV > cloneLastAppsVer) needQueue = true;
      if (appsV > cloneLastAppsVer) cloneLastAppsVer = appsV;
    }
    if (colV > 0) {
      if (cloneLastCollectorsVer > 0 && colV > cloneLastCollectorsVer) needBlocked = true;
      if (colV > cloneLastCollectorsVer) cloneLastCollectorsVer = colV;
    }
    if (Array.isArray(msgs)) {
      for (const m of msgs) {
        const mts = Number(m?.ts || 0);
        if (mts > cloneLastMsgTs) cloneLastMsgTs = mts;
        if (m?.type === 'application_status' || m?.type === 'application_queued') {
          needQueue = true;
          if (m?.payload?.queueStatus === 'deleted' && m?.payload?.appId && m.payload.appId === activeAppId) {
            showBanner(
              $('oaNeedsFixBanner'),
              '🗑️ খোলা ড্রাফটটি অন্য ডিভাইস থেকে মুছে ফেলা হয়েছে। চাইলে আবার সেভ করতে পারেন বা নতুন ফর্ম শুরু করুন।',
              'warn'
            );
          }
        }
        if (m?.type === 'collector_access') {
          if (Array.isArray(m.payload?.blocked)) {
            cloneBlockedCollectors = m.payload.blocked;
            needQueue = true;
          } else {
            needBlocked = true;
          }
        }
      }
    }
    if (needBlocked) {
      refreshCloneBlockedCollectors().then(() => scheduleCloneQueueRefresh(40));
    } else if (needQueue) {
      scheduleCloneQueueRefresh(60);
    }
  }

  function disconnectCloneEventStream() {
    if (cloneSseReconnectTimer) {
      clearTimeout(cloneSseReconnectTimer);
      cloneSseReconnectTimer = null;
    }
    if (cloneEventSource) {
      try { cloneEventSource.close(); } catch (_) {}
      cloneEventSource = null;
    }
    cloneEventSourceRoom = '';
  }

  async function connectCloneEventStream(forceReconnect = false) {
    if (typeof EventSource === 'undefined' || document.hidden || navigator.onLine === false) return;
    const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
    if (isCloneApiPausedForRoom(room, false)) return;
    if (!forceReconnect && cloneEventSource && cloneEventSourceRoom === room && cloneEventSource.readyState !== 2) {
      return;
    }
    disconnectCloneEventStream();
    const colName = ($('oaCollectorName')?.value || '').trim() || 'সহকারী';
    const baseOrigin = (!IS_STATIC_HOST && !cloneSseUseEdgeFallback) ? API_ORIGIN : EDGE_API_FALLBACK;
    let ticket = '';
    try {
      const { ok, json } = await apiFetchJson('/api/events-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-fc-room': room },
        body: JSON.stringify({ room })
      });
      if (!ok || !json?.success || !json.ticket) throw new Error(json?.error || 'ইভেন্ট টিকিট পাওয়া যায়নি।');
      ticket = json.ticket;
    } catch (_) {
      return;
    }
    if (room !== normalizeRoomCode($('oaRoomCode')?.value || 'FC-101')) return;
    const url = `${baseOrigin}/api/events?room=${encodeURIComponent(room)}&ticket=${encodeURIComponent(ticket)}&since=${encodeURIComponent(cloneLastMsgTs)}&peerId=${encodeURIComponent(CLONE_PEER_ID)}&peerName=${encodeURIComponent(colName)}&peerClient=clone_app`;
    try {
      const es = new EventSource(url);
      cloneEventSource = es;
      cloneEventSourceRoom = room;
      es.addEventListener('sync', (ev) => {
        if (normalizeRoomCode($('oaRoomCode')?.value || 'FC-101') !== room) return;
        cloneSseLastAtMs = Date.now();
        cloneSseConsecutiveErrors = 0;
        cloneApiAuthBlockedRoom = '';
        let data = null;
        try { data = JSON.parse(ev.data || '{}'); } catch (_) { return; }
        if (!data || !data.success) return;
        applyCloneMetaSync(data.meta || {}, data.messages || []);
      });
      es.onerror = () => {
        if (es.readyState === 2 && cloneEventSource === es) {
          cloneEventSource = null;
          cloneSseConsecutiveErrors = Math.min(5, cloneSseConsecutiveErrors + 1);
          const delayMs = Math.min(60000, 3500 * Math.pow(2, Math.max(0, cloneSseConsecutiveErrors - 1)));
          if (!IS_STATIC_HOST && !cloneSseUseEdgeFallback && API_ORIGIN !== EDGE_API_FALLBACK) {
            cloneSseUseEdgeFallback = true;
          }
          if (!document.hidden && navigator.onLine !== false && !isCloneApiPausedForRoom(room, false)) {
            cloneSseReconnectTimer = setTimeout(() => connectCloneEventStream(true), delayMs);
          }
        }
      };
    } catch (_) {}
  }

  async function pollCloneRoomMetaFallback() {
    if (document.hidden || navigator.onLine === false) return;
    const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
    if (isCloneApiPausedForRoom(room, false)) return;
    if (cloneEventSource && cloneEventSource.readyState === 1 && (Date.now() - cloneSseLastAtMs) < 20000) return;
    try {
      const colName = ($('oaCollectorName')?.value || '').trim() || 'সহকারী';
      const { ok, json } = await apiFetchJson(
        `/api/room-messages?room=${encodeURIComponent(room)}&metaOnly=1&peerId=${encodeURIComponent(CLONE_PEER_ID)}&peerName=${encodeURIComponent(colName)}&peerClient=clone_app&t=${Date.now()}`,
        { timeoutMs: 7000 }
      );
      if (ok && json?.success && json.meta) {
        applyCloneMetaSync(json.meta, []);
      }
    } catch (_) {}
  }

  // Event bindings
  function init() {
    hydrateDevicePairingFromUrl();
    updateNetPill();
    window.addEventListener('online', () => {
      updateNetPill();
      connectCloneEventStream(true);
      flushOfflineOutbox();
      flushPendingCloneSurveyTimers();
      scheduleCloudAutoDraftSync(800);
      loadQueueList(true);
      checkCloneAppUpdate();
    });
    window.addEventListener('offline', () => {
      updateNetPill();
      if (activeDraftDirty) updateDraftSaveStatus('offline_saved', Date.now());
    });

    $('oaCollectorName').value = localStorage.getItem(STORAGE_KEYS.collector) || 'সজীব';
    $('oaRoomCode').value = localStorage.getItem(STORAGE_KEYS.room) || 'FC-101';
    try { localStorage.removeItem(STORAGE_KEYS.collectorToken); } catch (_) {}
    if ($('oaCollectorToken')) $('oaCollectorToken').value = '';
    const syncCollectorToEntry = () => {
      const colName = $('oaCollectorName').value.trim() || 'সজীব';
      localStorage.setItem(STORAGE_KEYS.collector, colName);
      if (!activeAppId) activeDraftScope = getCloneDraftScope($('oaRoomCode')?.value, colName);
      updateStartRoomSummary();
      renderStartDraftCard();
      if ($('s11EntryUser') && !$('s11EntryUser').dataset.userEdited) {
        $('s11EntryUser').value = colName;
      }
    };
    $('oaCollectorName').addEventListener('input', syncCollectorToEntry);
    $('oaCollectorName').addEventListener('change', () => {
      syncCollectorToEntry();
      connectCloneEventStream(true);
      loadQueueList(true);
    });
    $('oaRoomCode').addEventListener('input', () => {
      if (!activeAppId) activeDraftScope = getCloneDraftScope($('oaRoomCode').value, $('oaCollectorName')?.value);
      updateStartRoomSummary();
      renderStartDraftCard();
    });
    $('oaRoomCode').addEventListener('change', () => {
      const cleanRoom = normalizeRoomCode($('oaRoomCode').value || 'FC-101');
      $('oaRoomCode').value = cleanRoom;
      localStorage.setItem(STORAGE_KEYS.room, cleanRoom);
      if (!activeAppId) activeDraftScope = getCloneDraftScope(cleanRoom, $('oaCollectorName')?.value);
      updateStartRoomSummary();
      cloneLastMsgTs = 0;
      cloneLastAppsVer = 0;
      cloneLastCollectorsVer = 0;
      cloneBlockedCollectors = [];
      refreshCloneBlockedCollectors().then(() => loadQueueList(true));
      connectCloneEventStream(true);
    });

    // Device pairing & AI config controls
    if ($('oaGeminiKey')) $('oaGeminiKey').value = localStorage.getItem(STORAGE_KEYS.geminiKey) || '';
    if ($('oaDeepseekKey')) $('oaDeepseekKey').value = localStorage.getItem(STORAGE_KEYS.deepseekKey) || '';
    if ($('oaAiProvider')) $('oaAiProvider').value = localStorage.getItem(STORAGE_KEYS.aiProvider) || 'economy';
    if ($('oaGeminiModel')) {
      const savedOaGem = localStorage.getItem(STORAGE_KEYS.geminiModel) || 'gemini-3.1-flash-lite';
      const hasOpt = Array.from($('oaGeminiModel').options || []).some((o) => o.value === savedOaGem);
      $('oaGeminiModel').value = hasOpt ? savedOaGem : 'gemini-3.1-flash-lite';
    }
    if ($('btnOaFreeGeminiPreset')) {
      $('btnOaFreeGeminiPreset').addEventListener('click', () => {
        if ($('oaAiProvider')) $('oaAiProvider').value = 'gemini_free';
        if ($('oaGeminiModel')) $('oaGeminiModel').value = 'gemini-3.1-flash-lite';
        localStorage.setItem(STORAGE_KEYS.aiProvider, 'gemini_free');
        localStorage.setItem(STORAGE_KEYS.geminiModel, 'gemini-3.1-flash-lite');
        localStorage.setItem(STORAGE_KEYS.geminiKey, ($('oaGeminiKey')?.value || '').trim());
        if ($('oaPairingHint')) {
          $('oaPairingHint').textContent = ($('oaGeminiKey')?.value || '').trim()
            ? '🆓 ফ্রি Gemini মোড সংরক্ষিত (3.1 + 3.5 Lite: ১,০০০/দিন + Gemma 4)!'
            : '🆓 ফ্রি Gemini মোড সেট হয়েছে — উপরে আপনার ফ্রি Gemini API Key (AIza... বা AQ....) দিয়ে সেভ করুন!';
        }
        if ($('oaGeminiKey') && !$('oaGeminiKey').value.trim()) $('oaGeminiKey').focus();
      });
    }
    if ($('oaAutoDraftCloudToggle')) {
      $('oaAutoDraftCloudToggle').checked = isCloudAutoDraftEnabled();
      $('oaAutoDraftCloudToggle').addEventListener('change', () => {
        try { localStorage.setItem(STORAGE_KEYS.autoDraftCloud, $('oaAutoDraftCloudToggle').checked ? '1' : '0'); } catch (_) {}
        if ($('oaAutoDraftCloudToggle').checked && activeDraftDirty) scheduleCloudAutoDraftSync(600);
      });
    }
    if ($('btnClearAllLocalDrafts')) {
      $('btnClearAllLocalDrafts').addEventListener('click', async () => {
        if (!window.confirm('এই ডিভাইসে সংরক্ষিত সব স্থানীয় অটো-ড্রাফট মুছে ফেলবেন? (সার্ভারে আগে সেভ থাকা কিউ আবেদন মুছবে না)')) return;
        await clearAllLocalDraftsForDevice();
        showOaToast('🗑️ এই ডিভাইসের সব লোকাল ড্রাফট মুছে ফেলা হয়েছে।', 'ok');
      });
    }
    if ($('btnOpenDeviceConfig') && $('oaDeviceConfigPanel')) {
      $('btnOpenDeviceConfig').addEventListener('click', () => {
        const panel = $('oaDeviceConfigPanel');
        panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      });
    }
    if ($('btnCloseDeviceConfig') && $('oaDeviceConfigPanel')) {
      $('btnCloseDeviceConfig').addEventListener('click', () => { $('oaDeviceConfigPanel').style.display = 'none'; });
    }
    if ($('btnSaveDeviceConfig')) {
      $('btnSaveDeviceConfig').addEventListener('click', () => {
        localStorage.setItem(STORAGE_KEYS.geminiKey, ($('oaGeminiKey')?.value || '').trim());
        localStorage.setItem(STORAGE_KEYS.deepseekKey, ($('oaDeepseekKey')?.value || '').trim());
        localStorage.setItem(STORAGE_KEYS.aiProvider, $('oaAiProvider')?.value || 'economy');
        if ($('oaGeminiModel')) localStorage.setItem(STORAGE_KEYS.geminiModel, $('oaGeminiModel').value || 'gemini-3.1-flash-lite');
        if ($('oaPairingHint')) $('oaPairingHint').textContent = '✅ এই ডিভাইসের AI সেটিংস সংরক্ষিত হয়েছে।';
      });
    }
    if ($('btnConnectThisDevice')) {
      $('btnConnectThisDevice').addEventListener('click', () => { connectCurrentDevice(); });
    }
    if ($('btnOaSecureLogout')) {
      $('btnOaSecureLogout').addEventListener('click', async () => {
        const curRoom = getActiveRoomCode();
        try {
          const hdrs = typeof getCloneApiAuthHeaders === 'function' ? getCloneApiAuthHeaders(curRoom) : {};
          await fetch('/api/auth/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...hdrs },
            body: JSON.stringify({ room: curRoom })
          }).catch(() => {});
        } catch (_) {}
        if ($('oaGeminiKey')) $('oaGeminiKey').value = '';
        if ($('oaDeepseekKey')) $('oaDeepseekKey').value = '';
        if ($('oaCollectorToken')) $('oaCollectorToken').value = '';
        try {
          for (const k of Object.keys(localStorage || {})) {
            if (/^(?:fc_device_session_v1:|fc_gemini_api_key|fc_deepseek_api_key)/.test(k)) {
              localStorage.removeItem(k);
            }
          }
        } catch (_) {}
        if ($('oaPairingHint')) $('oaPairingHint').textContent = '🔒 নিরাপদ লগআউট সম্পন্ন — ডিভাইস সেশন ও API কী মুছে ফেলা হয়েছে!';
        showOaToast('🔒 নিরাপদ লগআউট সম্পন্ন!', 'ok');
      });
    }
    if ($('btnOaRevokeAllRoomDevices')) {
      $('btnOaRevokeAllRoomDevices').addEventListener('click', async () => {
        const curRoom = getActiveRoomCode();
        const coordTok = ($('oaCollectorToken')?.value || '').trim();
        if (!coordTok) {
          if ($('oaPairingHint')) $('oaPairingHint').textContent = '🔑 সব ডিভাইস লগআউট করতে উপরে এই রুমের কোঅর্ডিনেটর অ্যাক্সেস টোকেন দিন।';
          $('oaCollectorToken')?.focus();
          return;
        }
        if (!window.confirm(`রুম ${curRoom}-এর সকল ডিভাইস সেশন তাৎক্ষণিকভাবে বাতিল করবেন?`)) return;
        try {
          const res = await fetch('/api/auth/revoke-room', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-fc-room': curRoom, 'x-collector-token': coordTok },
            body: JSON.stringify({ room: curRoom })
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok || !j.success) {
            showOaToast(`❌ ${j.error || 'সেশন বাতিল ব্যর্থ হয়েছে'}`, 'err');
            return;
          }
          if ($('oaPairingHint')) $('oaPairingHint').textContent = `🚫 রুম ${curRoom}-এর সব ডিভাইস সেশন বাতিল করা হয়েছে!`;
          showOaToast(`🚫 রুম ${curRoom}-এর সব ডিভাইস লগআউট করা হয়েছে!`, 'ok');
        } catch (err) {
          showOaToast(`❌ নেটওয়ার্ক ত্রুটি: ${err?.message || ''}`, 'err');
        }
      });
    }
    if ($('btnCopyPairingLink')) {
      $('btnCopyPairingLink').addEventListener('click', async () => {
        localStorage.setItem(STORAGE_KEYS.geminiKey, ($('oaGeminiKey')?.value || '').trim());
        localStorage.setItem(STORAGE_KEYS.deepseekKey, ($('oaDeepseekKey')?.value || '').trim());
        localStorage.setItem(STORAGE_KEYS.aiProvider, $('oaAiProvider')?.value || 'economy');
        if ($('oaGeminiModel')) localStorage.setItem(STORAGE_KEYS.geminiModel, $('oaGeminiModel').value || 'gemini-3.1-flash-lite');
        const targetCol = ($('oaAssistantInviteName')?.value || '').trim() || $('oaCollectorName').value.trim();
        const pairingRes = await createShortLivedPairingUrl({
          collectorName: targetCol,
          token: ($('oaCollectorToken')?.value || '').trim()
        });
        const link = pairingRes.url;
        const safeQrLink = buildDevicePairingUrl({
          collectorName: targetCol,
          token: ''
        });
        if ($('oaInviteQrWrap') && $('oaInviteQrImg') && $('oaInviteUrlPreview')) {
          // Never send plaintext API keys or pairing codes to third-party QR servers
          $('oaInviteQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(safeQrLink)}`;
          $('oaInviteUrlPreview').textContent = link;
          $('oaInviteQrWrap').style.display = 'flex';
        }
        if ($('btnInviteWhatsapp')) {
          $('btnInviteWhatsapp').style.display = 'inline-flex';
          $('btnInviteWhatsapp').onclick = () => {
            const msg = `ফ্যামিলি কার্ড তথ্য সংগ্রহ লিংক (${targetCol || 'সহকারী'}):\n${link}`;
            window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
          };
        }
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(link);
          const hintMsg = pairingRes.isShortLived
            ? `✅ "${targetCol || 'সহকারী'}"-এর জন্য নিরাপদ পেয়ারিং লিংক তৈরি হয়েছে (QR শুধু রুম কোড বহন করে; পূর্ণ অ্যাক্সেসের জন্য পেয়ারিং লিংক বা কোড: ${pairingRes.code} দিন)।`
            : (pairingRes.warning || `✅ "${targetCol || 'সহকারী'}"-এর জন্য পেয়ারিং লিংক ও QR তৈরি হয়েছে!`);
          if ($('oaPairingHint')) $('oaPairingHint').textContent = hintMsg;
          showOaToast('🔗 পেয়ারিং লিংক তৈরি ও কপি হয়েছে!', 'ok');
        } catch (_) {
          if ($('oaPairingHint')) $('oaPairingHint').textContent = link;
          showOaToast('🔗 পেয়ারিং লিংক তৈরি হয়েছে (ম্যানুয়ালি কপি করুন)', 'ok');
        }
      });
    }

    initStepNavigation();

    // Auto live draft & readiness sync across any form edit (+ track manual overrides of hidden default steps)
    const formWrap = document.querySelector('.oa-wrap');
    if (formWrap) {
      const markStepEdited = (e) => {
        if (!e.isTrusted) return;
        const stepSec = e.target?.closest?.('[data-step]');
        const st = stepSec?.getAttribute('data-step');
        const map = { '4': 'step4', '6': 'step6', '8': 'step8_eligibility', '10': 'step10_money' };
        if (st && map[st]) customizedStepsSet.add(map[st]);
      };
      const handleSurveyEdit = (e) => {
        const target = e.target;
        if (!target?.closest?.('[data-step]')) return;
        markStepEdited(e);
        if (e.isTrusted && !isHydratingForm && target.matches?.('input, select, textarea')) {
          isUntouchedBootDraft = false;
          if (activeAppId || hasMeaningfulFormWork()) {
            hasUnsavedFormEdits = true;
            ensureCloneSurveyStarted('first_edit');
          }
        }
        scheduleDraftSaveAndReadiness();
      };
      formWrap.addEventListener('input', handleSurveyEdit);
      formWrap.addEventListener('change', handleSurveyEdit);
    }
    if ($('btnToggleAllDefaults') && formWrap) {
      $('btnToggleAllDefaults').addEventListener('click', () => {
        const shown = formWrap.classList.toggle('oa-show-all-defaults');
        $('btnToggleAllDefaults').textContent = shown ? '🙈 ডিফল্ট ধাপ লুকান' : '🎛️ সব ডিফল্ট দেখুন/বদলান';
        if ($('btnSaveOaDefaults')) $('btnSaveOaDefaults').style.display = shown ? 'inline-flex' : 'none';
      });
    }
    if ($('btnSaveOaDefaults')) {
      $('btnSaveOaDefaults').addEventListener('click', () => {
        saveOaCustomDefaultsFromForm();
        showBanner($('oaSaveStatusBanner'), '✅ আপনার নির্বাচিত সব ডিফল্ট মান সংরক্ষিত হয়েছে! নতুন ফর্মে এগুলো স্বয়ংক্রিয়ভাবে লোড হবে।', 'ok');
      });
    }

    // Live Bangla -> English UPPERCASE transliteration
    const translitPairs = [
      ['s2NameBn', 's2NameEn'],
      ['s2FatherBn', 's2FatherEn'],
      ['s2MotherBn', 's2MotherEn'],
      ['s2SpouseBn', 's2SpouseEn'],
      ['s7NomNameBn', 's7NomNameEn']
    ];
    for (const [bnId, enId] of translitPairs) {
      const bnEl = $(bnId);
      const enEl = $(enId);
      if (!bnEl || !enEl) continue;
      enEl.addEventListener('input', (e) => { if (e.isTrusted) enEl.dataset.userEdited = 'true'; });
      bnEl.addEventListener('input', () => {
        if (!enEl.value.trim()) delete enEl.dataset.userEdited;
        if (enEl.dataset.userEdited !== 'true') enEl.value = simpleBnToEnUpper(bnEl.value);
      });
    }
    document.querySelectorAll('.js-auto-nominee, #btnAutoNominee').forEach((btn) => {
      if (btn.__fcAutoNomBound) return;
      btn.__fcAutoNomBound = true;
      btn.addEventListener('click', applySmartNomineeFromFamily);
    });

    const syncSelfMemberFromPrimary = () => {
      ensureMainApplicantAsMember1({ syncPrimary: true });
      renderMembers();
      syncMemberCountsToStep5();
    };
    ['s1DocType', 's1DocNumber', 's1Dob', 's1Gender', 's2NameBn', 's2NameEn', 's2FatherBn', 's2MotherBn', 's2Marital', 's2Religion', 's2SpouseBn', 's8HeadEdu'].forEach((id) => {
      if (!$(id)) return;
      const onPrimarySync = () => {
        if (id === 's8HeadEdu') {
          syncSelfMemberFromStep8HeadEdu();
        }
        if (id === 's1Gender') {
          syncSmartStep8Marital();
          if (membersList.length === 0 && !$('s2NameBn')?.value.trim() && !$('s1DocNumber')?.value.trim()) {
            const gNorm = normalizeBn($('s1Gender')?.value || 'নারী');
            const isM = gNorm === 'পুরুষ';
            const isT = gNorm.includes('হিজ');
            if ($('s5Male')) $('s5Male').value = isM ? '1' : '0';
            if ($('s5Female')) $('s5Female').value = (!isM && !isT) ? '1' : '0';
            if ($('s5Trans')) $('s5Trans').value = isT ? '1' : '0';
            updateSection5Totals();
          }
        }
        syncSelfMemberFromPrimary();
        const appGender = $('s1Gender')?.value || 'নারী';
        const appName = $('s2NameBn')?.value.trim() || '';
        const spName = $('s2SpouseBn')?.value.trim() || '';
        const appReligion = $('s2Religion')?.value || 'ইসলাম';
        let touchedChild = false;
        membersList.forEach((m, idx) => {
          if (id === 's2Religion' && m && m.religion !== appReligion) {
            m.religion = appReligion;
            touchedChild = true;
          }
          if (idx > 0 && (m.relation === 'পুত্র' || m.relation === 'কন্যা')) {
            if (appGender === 'নারী') {
              if (!m.motherBn && appName) { m.motherBn = appName; touchedChild = true; }
              if (!m.fatherBn && spName) { m.fatherBn = spName; touchedChild = true; }
            } else {
              if (!m.fatherBn && appName) { m.fatherBn = appName; touchedChild = true; }
              if (!m.motherBn && spName) { m.motherBn = spName; touchedChild = true; }
            }
          }
        });
        if (touchedChild) renderMembers();
      };
      $(id).addEventListener('change', onPrimarySync);
      if (['s1DocNumber', 's1Dob', 's2NameBn', 's2NameEn', 's2FatherBn', 's2MotherBn'].includes(id)) {
        $(id).addEventListener('input', () => {
          clearTimeout(window.__fcSelfInputSyncTimer);
          window.__fcSelfInputSyncTimer = setTimeout(onPrimarySync, 180);
        });
      }
    });
    if ($('s2ScannedSummary')) {
      $('s2ScannedSummary').addEventListener('click', (e) => {
        const btn = e.target.closest('#btnToggleS2Edit');
        if (!btn || !$('s2AutoIdentityWrap')) return;
        $('s2AutoIdentityWrap').classList.toggle('is-collapsed');
        updateS2ScannedSummary();
      });
    }

    const handleManualPrimaryDocChange = () => {
      const typedCanon = canonicalizeDocNumber($('s1DocNumber').value, $('s1Dob').value, $('s1DocType').value);
      if (typedCanon.length >= 10) {
        const expectedAppId = `APP_${typedCanon}`;
        const hasOtherAppId = Boolean(activeAppId && activeAppId.startsWith('APP_') && activeAppId !== expectedAppId);
        const hasOtherMembers = Boolean(membersList.length > 0 && hasOtherAppId);
        if (justSubmittedForm) {
          const keepNum = $('s1DocNumber').value;
          const keepType = $('s1DocType').value;
          const keepDob = $('s1Dob').value;
          if (activeDraftDirty) persistDraftSafe(collectFormPayload());
          resetBlankForm({ preserveDraft: true });
          $('s1DocNumber').value = keepNum;
          $('s1DocType').value = keepType;
          $('s1Dob').value = keepDob;
        } else if (hasOtherAppId || hasOtherMembers) {
          showBanner(
            $('oaDupWarning'),
            `⚠️ <b>নতুন NID (${escapeHtml(typedCanon)}) টাইপ করা হয়েছে</b> কিন্তু ফর্মে আগের আবেদনের তথ্য/সদস্য রয়ে গেছে! <button type="button" id="btnResetForNewTypedNid" class="oa-btn oa-btn-warn oa-btn-sm" style="margin-left:6px;">🆕 আগের তথ্য মুছে নতুন ফর্ম করুন</button>`,
            'warn'
          );
          const rstBtn = $('btnResetForNewTypedNid');
          if (rstBtn) {
            rstBtn.onclick = () => {
              const keepNum = $('s1DocNumber').value;
              const keepType = $('s1DocType').value;
              const keepDob = $('s1Dob').value;
              resetBlankForm();
              $('s1DocNumber').value = keepNum;
              $('s1DocType').value = keepType;
              $('s1Dob').value = keepDob;
              updateCanonicalDocPreview();
              collectFormPayload();
            };
          }
        }
      }
      updateCanonicalDocPreview();
      clearTimeout(dupCheckTimer);
      dupCheckTimer = setTimeout(() => checkDuplicateNid(true), 500);
      collectFormPayload();
    };

    $('s1DocNumber').addEventListener('input', handleManualPrimaryDocChange);
    $('s1Dob').addEventListener('input', () => {
      updateCanonicalDocPreview();
      const rawDigits = normalizeDigits($('s1DocNumber')?.value || '').replace(/[^0-9]/g, '');
      if (rawDigits.length === 13) {
        clearTimeout(dupCheckTimer);
        dupCheckTimer = setTimeout(() => checkDuplicateNid(true), 500);
      }
      collectFormPayload();
    });
    $('s1DocType').addEventListener('change', () => { updateCanonicalDocPreview(); collectFormPayload(); });
    $('btnCheckDupNid').addEventListener('click', () => checkDuplicateNid(false));

    $('s2Marital').addEventListener('change', updateSpouseVisibility);
    if ($('s2Mobile')) {
      $('s2Mobile').addEventListener('input', syncS2MobileDependents);
      $('s2Mobile').addEventListener('change', syncS2MobileDependents);
    }
    ['s7NomDocType', 's7NomDoc', 's7NomDob'].forEach((id) => {
      if (!$(id)) return;
      $(id).addEventListener('input', updateNomineeBrcPreview);
      $(id).addEventListener('change', updateNomineeBrcPreview);
    });
    if ($('s7NomMobile')) {
      $('s7NomMobile').addEventListener('input', (e) => {
        if (e.isTrusted) {
          if (e.target.value.trim()) e.target.dataset.userEdited = 'true';
          else delete e.target.dataset.userEdited;
        }
      });
    }
    $('s4PermSame').addEventListener('change', () => {
      updatePermAddressVisibility();
      collectFormPayload();
    });
    if ($('s4Village')) {
      const villageConfig = getCloneVillageConfig();
      renderCloneVillageControls(villageConfig.locked ? villageConfig.lockedVillage : villageConfig.defaultVillage);
      $('s4Village').addEventListener('change', () => {
        const cfg = getCloneVillageConfig();
        const selected = $('s4Village').value;
        if (cfg.locked && selected !== cfg.lockedVillage) {
          setCloneVillageValue(cfg.lockedVillage);
          return;
        }
        if (!persistCloneVillageConfig(cfg.villages, selected)) return;
        renderCloneVillageControls(selected);
        updatePermAddressVisibility();
        collectFormPayload();
      });
      $('s4Village').addEventListener('input', () => {
        updatePermAddressVisibility();
        collectFormPayload();
      });
    }
    if ($('btnToggleVillageLock')) {
      $('btnToggleVillageLock').addEventListener('click', toggleCloneVillageLock);
    }
    if ($('btnAddVillage')) {
      $('btnAddVillage').addEventListener('click', addCloneVillage);
    }
    if ($('newVillageName')) {
      $('newVillageName').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          addCloneVillage();
        }
      });
    }
    if ($('villageListChips')) {
      $('villageListChips').addEventListener('click', (event) => {
        const removeButton = event.target.closest('[data-remove-village]');
        if (removeButton) {
          removeCloneVillage(removeButton.getAttribute('data-remove-village'));
          return;
        }
        const selectButton = event.target.closest('[data-select-village]');
        if (!selectButton) return;
        const cfg = getCloneVillageConfig();
        if (cfg.locked) return;
        const selected = selectButton.getAttribute('data-select-village');
        if (!persistCloneVillageConfig(cfg.villages, selected)) return;
        setCloneVillageValue(selected);
        updatePermAddressVisibility();
        collectFormPayload();
      });
    }

    ['s5Male', 's5Female', 's5Trans', 's5AbroadMale', 's5AbroadFemale', 's5AbroadTrans', 's5Mfs'].forEach((id) => {
      if (!$(id)) return;
      $(id).addEventListener('input', updateSection5Totals);
      $(id).addEventListener('change', updateSection5Totals);
    });
    if ($('s5Mfs')) $('s5Mfs').addEventListener('change', syncStep5MfsToStep6);
    $('s6AccountType').addEventListener('change', (e) => {
      if (e.isTrusted) $('s6AccountType').dataset.userEdited = 'true';
      const isBank = $('s6AccountType').value === 'ব্যাংক অ্যাকাউন্ট';
      const curBank = $('s6BankName').value.trim();
      if (isBank && (!curBank || ['নগদ', 'বিকাশ', 'রকেট', 'উপায়'].includes(curBank))) {
        $('s6BankName').value = 'সোনালী ব্যাংক';
      } else if (!isBank && (!curBank || curBank === 'সোনালী ব্যাংক')) {
        $('s6BankName').value = ($('s5Mfs').value && !['না', 'নেই', 'প্রযোজ্য নয়'].includes($('s5Mfs').value)) ? $('s5Mfs').value : 'নগদ';
      }
      updateStep6Labels();
      syncStep5MfsToStep6();
      syncS2MobileDependents();
      updateStep6Badge();
    });
    ['s6Ownership', 's6BankName', 's6Branch', 's6Email', 's6AccountNumber'].forEach((id) => {
      if (!$(id)) return;
      $(id).addEventListener('input', (e) => {
        if (e.isTrusted && (id === 's6BankName' || id === 's6AccountNumber')) {
          if (e.target.value.trim()) e.target.dataset.userEdited = 'true';
          else delete e.target.dataset.userEdited;
        }
        updateStep6Badge();
      });
      $(id).addEventListener('change', updateStep6Badge);
    });
    $('btnCopyMobileToS6').addEventListener('click', () => {
      const m = normalizeMobile($('s2Mobile').value);
      if (m) $('s6AccountNumber').value = m;
    });

    $('btnResetS8Defaults').addEventListener('click', () => {
      ['s8Rooms', 's8Location', 's8Children', 's8SpouseEdu', 's8LpgKg', 's8Labor', 's8Remittance'].forEach((id) => {
        if ($(id)?.dataset) delete $(id).dataset.userEdited;
      });
      if ($('s8Rooms')) $('s8Rooms').value = '2';
      $('s8Ethnic').value = 'না';
      setSelectValueNormalized($('s8Location'), 'ইউনিয়ন/পল্লী এলাকায়');
      $('s8Ownership').value = 'নিজস্ব';
      if ($('s8Children')) $('s8Children').value = '০';
      if ($('s8HeadEdu')) $('s8HeadEdu').value = 'নিরক্ষর';
      if ($('s8SpouseEdu')) $('s8SpouseEdu').value = 'নিরক্ষর';
      if ($('s8TotalLand')) $('s8TotalLand').value = '০.৫০ একর বা তার কম';
      $('s8Kitchen').value = 'হ্যাঁ';
      $('s8Dining').value = 'না';
      $('s8Roof').value = 'টিন/কাঠ';
      $('s8Wall').value = 'টিন/কাঠের';
      $('s8Water').value = 'টিউবওয়েল';
      $('s8Toilet').value = 'পিট/গর্ত';
      $('s8Fuel').value = 'খড়/পাতা/তুষ/ভূষি';
      $('s8LpgKg').value = '০ কেজি';
      if ($('s8LpgFieldWrap')) $('s8LpgFieldWrap').style.display = 'none';
      $('s8Electricity').value = 'জাতীয় গ্রিড';
      $('s8Labor').value = 'কৃষি খাতে শ্রম';
      $('s8Diesel').value = '০ কেজি';
      $('s8SafetyNet').value = 'না';
      document.querySelectorAll('.s8-floor-cb').forEach((cb) => {
        cb.checked = normalizeBn(cb.value) === 'মাটি';
      });
      const defAssets = new Set(['মোবাইল ফোন', 'বৈদ্যুতিক পাখা', 'খাট'].map((v) => normalizeBn(v)));
      document.querySelectorAll('.s8-asset-cb').forEach((cb) => {
        if (cb.dataset) delete cb.dataset.userEdited;
        cb.checked = defAssets.has(normalizeBn(cb.value));
      });
      syncSmartStep8Marital();
      syncSmartStep8Children();
      updateStep8Badge();
      scheduleDraftSaveAndReadiness();
    });
    if ($('s8Rooms')) {
      $('s8Rooms').addEventListener('input', (e) => { if (e.isTrusted) $('s8Rooms').dataset.userEdited = 'true'; updateStep8Badge(); });
      $('s8Rooms').addEventListener('change', (e) => { if (e.isTrusted) $('s8Rooms').dataset.userEdited = 'true'; updateStep8Badge(); });
    }
    if ($('s8SpouseEdu')) {
      $('s8SpouseEdu').addEventListener('change', () => {
        $('s8SpouseEdu').dataset.userEdited = 'true';
        if (syncHusbandMembersFromStep8SpouseEdu()) {
          renderMembers();
        }
        updateStep8Badge();
        updateReadinessAndCollect();
      });
    }
    if ($('s8Children')) $('s8Children').addEventListener('change', () => { $('s8Children').dataset.userEdited = 'true'; updateStep8Badge(); syncStep10IfAuto(); });
    if ($('s8Labor')) $('s8Labor').addEventListener('change', () => {
      const lv = $('s8Labor').value;
      if ($('s8Diesel') && (lv.includes('অকৃষি') || lv === 'না' || lv.includes('প্রযোজ্য নয়'))) {
        $('s8Diesel').value = '০ কেজি';
      }
      updateStep8Badge();
      syncStep10IfAuto();
    });
    if ($('s8Remittance')) $('s8Remittance').addEventListener('change', () => { updateStep8Badge(); syncStep10IfAuto(); });
    if ($('s8Fuel')) {
      $('s8Fuel').addEventListener('change', () => {
        const isLpg = normalizeBn($('s8Fuel').value).includes('এলপিজি');
        if ($('s8LpgFieldWrap')) $('s8LpgFieldWrap').style.display = isLpg ? '' : 'none';
        if ($('s8LpgKg') && $('s8LpgKg').dataset?.userEdited !== 'true') {
          if (isLpg && /^[০0]\s*কেজি/i.test($('s8LpgKg').value.trim())) $('s8LpgKg').value = '১২ কেজি';
          else if (!isLpg) $('s8LpgKg').value = '০ কেজি';
        }
        updateStep8Badge();
      });
    }
    if ($('s8LpgKg')) {
      $('s8LpgKg').addEventListener('change', (e) => {
        if (e.isTrusted) $('s8LpgKg').dataset.userEdited = 'true';
        updateStep8Badge();
      });
    }
    if ($('s8Ownership')) $('s8Ownership').addEventListener('change', () => { updateStep8Badge(); syncStep10IfAuto(); });
    if ($('oaSelfMemberAutoCard')) {
      $('oaSelfMemberAutoCard').addEventListener('input', (e) => {
        const f = e.target?.getAttribute?.('data-self-field');
        if (f !== 'incomeRawAmount') return;
        const raw = normalizeDigits(e.target.value).replace(/[^0-9.]/g, '') || '0';
        const period = selfMemberOverrides.incomePeriod || 'yearly';
        selfMemberOverrides.incomeRawAmount = raw;
        selfMemberOverrides.annualIncome = String(computeAnnualIncome(raw, period));
        const hidAnn = $('oaSelfMemberAutoCard').querySelector('input[type="hidden"][data-self-field="annualIncome"]');
        if (hidAnn) hidAnn.value = selfMemberOverrides.annualIncome;
        const hint = $('oaSelfMemberAutoCard').querySelector('[data-self-income-hint]');
        if (hint) hint.textContent = formatIncomeCalcHint(raw, period, selfMemberOverrides.annualIncome);
      });
      $('oaSelfMemberAutoCard').addEventListener('change', (e) => {
        const f = e.target?.getAttribute?.('data-self-field');
        if (!f) return;
        if (f === 'incomeRawAmount' || f === 'incomePeriod' || f === 'annualIncome') {
          if (f === 'incomePeriod') selfMemberOverrides.incomePeriod = e.target.value || 'yearly';
          else selfMemberOverrides.incomeRawAmount = normalizeDigits(e.target.value).replace(/[^0-9.]/g, '') || '0';
          const period = selfMemberOverrides.incomePeriod || 'yearly';
          const raw = selfMemberOverrides.incomeRawAmount ?? selfMemberOverrides.annualIncome ?? '0';
          selfMemberOverrides.annualIncome = String(computeAnnualIncome(raw, period));
        } else {
          selfMemberOverrides[f] = e.target.value;
        }
        if (f === 'occupation') {
          if (isProbashiOccupation(e.target.value)) {
            selfMemberOverrides.livingAbroad = 'হ্যাঁ';
            selfMemberOverrides._abroadFromProbashi = true;
            selfMemberOverrides.govtJob = 'না';
          } else if (selfMemberOverrides._abroadFromProbashi) {
            selfMemberOverrides.livingAbroad = 'না';
            selfMemberOverrides._abroadFromProbashi = false;
          }
        }
        if (f === 'isStudent') {
          if (e.target.value === 'হ্যাঁ') {
            selfMemberOverrides.annualIncome = '0';
            selfMemberOverrides.occupation = 'ছাত্র/ছাত্রী';
            selfMemberOverrides.govtJob = 'না';
            if (isCloneIlliterateEdu(selfMemberOverrides.education || buildSelfMemberEntry({}).education)) {
              selfMemberOverrides.education = 'ছাত্র/ছাত্রী';
              selfMemberOverrides.literacy = 'পড়তে ও লিখতে পারেন';
              syncStep8HeadEduFromSelfMember(selfMemberOverrides.education);
            }
          } else if (selfMemberOverrides.occupation === 'ছাত্র/ছাত্রী') {
            selfMemberOverrides.occupation = $('s1Gender')?.value === 'পুরুষ' ? 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)' : 'গৃহিণী';
          }
        }
        if (f === 'occupation' && e.target.value === 'ছাত্র/ছাত্রী') {
          selfMemberOverrides.isStudent = 'হ্যাঁ';
          selfMemberOverrides.annualIncome = '0';
          selfMemberOverrides.govtJob = 'না';
          selfMemberOverrides.literacy = 'পড়তে ও লিখতে পারেন';
          if (isCloneIlliterateEdu(selfMemberOverrides.education || buildSelfMemberEntry({}).education)) {
            selfMemberOverrides.education = 'ছাত্র/ছাত্রী';
            syncStep8HeadEduFromSelfMember(selfMemberOverrides.education);
          }
        }
        if (f === 'disability') {
          if (e.target.value === 'হ্যাঁ') {
            selfMemberOverrides.healthStatus = 'প্রতিবন্ধী';
          } else if (normalizeBn(selfMemberOverrides.healthStatus || '') === 'প্রতিবন্ধী') {
            selfMemberOverrides.healthStatus = 'কর্মক্ষম';
          }
        }
        if (f === 'education') {
          selfMemberOverrides.literacy = deriveCloneLiteracyFromEdu(e.target.value);
          syncStep8HeadEduFromSelfMember(e.target.value);
        } else if (f === 'literacy') {
          if (e.target.value === 'কোনোটিই পারেন না') {
            selfMemberOverrides.education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
            syncStep8HeadEduFromSelfMember(selfMemberOverrides.education);
          } else if (isCloneIlliterateEdu(selfMemberOverrides.education || buildSelfMemberEntry({}).education)) {
            selfMemberOverrides.education = '৫ম/পিইসি/ইবতেদায়ী';
            syncStep8HeadEduFromSelfMember(selfMemberOverrides.education);
          }
        }
        if (f === 'safetyNet') {
          if (e.target.value === 'না') selfMemberOverrides.govCardType = '';
          else if (!selfMemberOverrides.govCardType) selfMemberOverrides.govCardType = 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)';
        }
        if (f === 'govCardType' && e.target.value) {
          selfMemberOverrides.safetyNet = 'হ্যাঁ';
          if (normalizeBn(e.target.value).includes('সমাজসেবা ভাতা কার্ড')) selfMemberOverrides.socialTraining = 'হ্যাঁ';
        }
        renderMembers();
        syncMemberCountsToStep5();
        updateReadinessAndCollect();
      });
    }
    // Removed duplicate #s8Fuel change listener (merged above)
    ['s8Toilet', 's8Roof', 's8Wall', 's8Water', 's8TotalLand'].forEach((id) => {
      if (!$(id)) return;
      $(id).addEventListener('input', updateStep8Badge);
      $(id).addEventListener('change', updateStep8Badge);
    });
    document.querySelectorAll('.s8-floor-cb, .s8-asset-cb').forEach((cb) => {
      cb.addEventListener('change', updateStep8Badge);
    });

    document.querySelectorAll('.s10-money').forEach((inp) => inp.addEventListener('input', (e) => {
      if (e.isTrusted) inp.dataset.userEdited = 'true';
      updateStep10Total();
    }));
    $('btnAutoDistribute2500').addEventListener('click', () => {
      document.querySelectorAll('.s10-money').forEach((inp) => { delete inp.dataset.userEdited; });
      autoDistribute2500();
    });
    if ($('btnBalanceStep10')) $('btnBalanceStep10').addEventListener('click', balanceStep10To2500);

    // Members (Step 2 quick-add buttons + Step 2A / data-step="9")
    if ($('btnStep2ScanMember')) {
      $('btnStep2ScanMember').addEventListener('click', () => {
        const memCard = document.querySelector('[data-step="9"]');
        if (memCard && typeof window.__oaActivateStepCard === 'function') {
          window.__oaActivateStepCard(memCard);
        } else if (memCard) {
          memCard.classList.remove('collapsed');
        }
        $('btnScanMemberCam')?.click();
      });
    }
    if ($('btnStep2AddMember')) {
      $('btnStep2AddMember').addEventListener('click', () => {
        const memCard = document.querySelector('[data-step="9"]');
        if (memCard && typeof window.__oaActivateStepCard === 'function') {
          window.__oaActivateStepCard(memCard);
        } else if (memCard) {
          memCard.classList.remove('collapsed');
        }
        $('btnAddMemberManual')?.click();
      });
    }

    $('btnAddMemberManual').addEventListener('click', () => {
      ensureMainApplicantAsMember1();
      const appGender = $('s1Gender')?.value || 'নারী';
      const appName = $('s2NameBn')?.value.trim() || '';
      const spouseName = $('s2SpouseBn')?.value.trim() || '';
      const hasSpouseAlready = membersList.some((m) => ['স্বামী', 'স্ত্রী'].includes(m.relation));
      const appMarital = normalizeBn($('s2Marital')?.value || 'বিবাহিত');
      const preferSpouse = !hasSpouseAlready && appMarital === 'বিবাহিত' && membersList.length === 0;
      const nextRel = preferSpouse ? (appGender === 'পুরুষ' ? 'স্ত্রী' : 'স্বামী') : 'পুত্র';
      const nextGender = nextRel === 'স্বামী' || nextRel === 'পুত্র' ? 'পুরুষ' : 'নারী';
      const initSpouseEdu = nextRel === 'স্বামী'
        ? (mapStep8EduToPortalMemberEdu($('s8SpouseEdu')?.value || 'নিরক্ষর') || 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি')
        : 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
      membersList.push({
        nameBn: '', nameEn: '',
        fatherBn: nextRel === 'পুত্র' ? (appGender === 'পুরুষ' ? appName : spouseName) : '',
        motherBn: nextRel === 'পুত্র' ? (appGender === 'নারী' ? appName : spouseName) : '',
        relation: nextRel, docType: preferSpouse ? 'nid' : 'birth_certificate',
        docNum: '', dob: '', age: '', gender: nextGender, maritalStatus: preferSpouse ? 'বিবাহিত' : 'অবিবাহিত',
        literacy: preferSpouse ? deriveCloneLiteracyFromEdu(initSpouseEdu) : 'পড়তে ও লিখতে পারেন',
        education: preferSpouse ? initSpouseEdu : 'ছাত্র/ছাত্রী',
        isStudent: preferSpouse ? 'না' : 'হ্যাঁ',
        healthStatus: 'কর্মক্ষম',
        occupation: preferSpouse ? (nextGender === 'নারী' ? 'গৃহিণী' : 'কৃষিকাজ (শস্য/মৎস্য/প্রাণি/বন)') : 'ছাত্র/ছাত্রী',
        annualIncome: '0', govtJob: 'না', disability: 'না',
        safetyNet: preferSpouse ? 'না' : 'হ্যাঁ',
        govCardType: preferSpouse ? '' : 'উপবৃত্তি কার্ড (শিক্ষা)'
      });
      renderMembers();
      syncMemberCountsToStep5();
      autoDistribute2500();
      collectFormPayload();
    });

    $('btnSyncMemberCounts').addEventListener('click', syncMemberCountsToStep5);

    $('oaMembersList').addEventListener('input', (e) => {
      const idx = Number(e.target.getAttribute('data-midx'));
      const field = e.target.getAttribute('data-m-field');
      if (Number.isInteger(idx) && field && membersList[idx]) {
        if (field === 'relation' && (e.target.value === 'নিজে' || e.target.value === 'নিজ')) {
          e.target.value = 'অন্যান্য';
        }
        membersList[idx][field] = e.target.value;
        if (field === 'nameEn' && e.isTrusted) e.target.dataset.userEdited = 'true';
        if (field === 'nameBn') {
          const card = e.target.closest('.oa-member-card');
          const enInp = card?.querySelector('[data-m-field="nameEn"]');
          if (enInp && enInp.dataset.userEdited !== 'true') {
            const enVal = simpleBnToEnUpper(e.target.value);
            membersList[idx].nameEn = enVal;
            enInp.value = enVal;
          }
        }
        if (field === 'dob') {
          const age = computeAgeFromDob(e.target.value);
          if (age !== '') {
            membersList[idx].age = age;
            const ageInp = e.target.closest('.oa-member-card')?.querySelector('[data-m-field="age"]');
            if (ageInp) ageInp.value = age;
          }
        }
        if (field === 'incomeRawAmount' || field === 'incomePeriod') {
          const period = membersList[idx].incomePeriod || 'yearly';
          const rawAmt = membersList[idx].incomeRawAmount ?? membersList[idx].annualIncome ?? '0';
          membersList[idx].annualIncome = String(computeAnnualIncome(rawAmt, period));
          const card = e.target.closest('.oa-member-card');
          const hintEl = card?.querySelector(`[data-m-income-hint="${idx}"]`);
          if (hintEl) hintEl.textContent = formatIncomeCalcHint(rawAmt, period, membersList[idx].annualIncome);
        }
        if (field === 'docNum' || field === 'dob' || field === 'docType') {
          const card = e.target.closest('.oa-member-card');
          const warnEl = card?.querySelector(`[data-brc-warn="${idx}"]`);
          if (warnEl) {
            const bw = getCloneBrcWarningText(membersList[idx].docType, membersList[idx].docNum, membersList[idx].dob);
            warnEl.textContent = bw;
            warnEl.style.display = bw ? 'block' : 'none';
          }
        }
      }
    });
    $('oaMembersList').addEventListener('change', (e) => {
      const idx = Number(e.target.getAttribute('data-midx'));
      const field = e.target.getAttribute('data-m-field');
      if (Number.isInteger(idx) && field && membersList[idx]) {
        if (field === 'relation' && (e.target.value === 'নিজে' || e.target.value === 'নিজ')) {
          e.target.value = 'অন্যান্য';
        }
        membersList[idx][field] = e.target.value;
        if (field === 'dob') {
          const age = computeAgeFromDob(e.target.value);
          if (age !== '') {
            membersList[idx].age = age;
            const ageInp = e.target.closest('.oa-member-card')?.querySelector('[data-m-field="age"]');
            if (ageInp) ageInp.value = age;
          }
        }
        let needRender = smartSyncMemberEntry(membersList[idx], field);
        if (field === 'incomePeriod' || field === 'incomeRawAmount') {
          const card = e.target.closest('.oa-member-card');
          const hintEl = card?.querySelector(`[data-m-income-hint="${idx}"]`);
          if (hintEl) hintEl.textContent = formatIncomeCalcHint(membersList[idx].incomeRawAmount ?? membersList[idx].annualIncome ?? '0', membersList[idx].incomePeriod || 'yearly', membersList[idx].annualIncome ?? '0');
        }
        if (field === 'docType') needRender = true;
        if (normalizeBn(membersList[idx].relation) === 'স্বামী') {
          if (field === 'education') {
            syncStep8SpouseEduFromHusbandMember(membersList[idx], true);
          } else if (field === 'relation') {
            if ($('s8SpouseEdu')?.dataset?.userEdited === 'true') {
              syncHusbandMembersFromStep8SpouseEdu();
            } else {
              syncStep8SpouseEduFromHusbandMember(membersList[idx], true);
            }
            needRender = true;
          }
        }
        if (field === 'relation' && e.isTrusted) {
          membersList[idx].relationUserEdited = true;
        }
        if ((field === 'motherBn' || field === 'fatherBn' || field === 'gender' || field === 'nameBn' || field === 'relation') && typeof inferSmartMemberRelation === 'function') {
          const liveAppCtx = {
            nameBn: $('s2NameBn')?.value.trim() || '',
            nameEn: $('s2NameEn')?.value.trim() || '',
            fatherBn: $('s2FatherBn')?.value.trim() || '',
            fatherEn: $('s2FatherEn')?.value.trim() || '',
            motherBn: $('s2MotherBn')?.value.trim() || '',
            motherEn: $('s2MotherEn')?.value.trim() || '',
            spouseBn: $('s2SpouseBn')?.value.trim() || '',
            spouseEn: $('s2SpouseEn')?.value.trim() || '',
            gender: $('s1Gender')?.value || 'নারী',
            maritalStatus: $('s2Marital')?.value || 'বিবাহিত',
            dob: $('s1Dob')?.value || '',
            age: computeAgeFromDob($('s1Dob')?.value || '')
          };
          const m = membersList[idx];
          if (field !== 'relation' && !m.relationUserEdited) {
            const peers = membersList.filter((_, j) => j !== idx);
            const nextRel = inferSmartMemberRelation(m, liveAppCtx, peers);
            if (nextRel && nextRel !== m.relation) {
              m.relation = nextRel;
              smartSyncMemberEntry(m, 'relation');
              needRender = true;
            }
          }
          if (typeof FC_HOUSEHOLD_DAG !== 'undefined' && typeof FC_HOUSEHOLD_DAG.reconcileHouseholdRelations === 'function') {
            const fixedIdxs = FC_HOUSEHOLD_DAG.reconcileHouseholdRelations(membersList, liveAppCtx);
            if (fixedIdxs.length > 0) {
              fixedIdxs.forEach((fi) => smartSyncMemberEntry(membersList[fi], 'relation'));
              needRender = true;
            }
          }
        }
        if (needRender) renderMembers();
        if (['gender', 'relation', 'livingAbroad', 'socialTraining', 'safetyNet', 'govCardType', 'occupation', 'education', 'isStudent', 'disability', 'healthStatus', 'dob', 'age'].includes(field)) {
          syncMemberCountsToStep5();
        }
        if (field === 'dob' || field === 'age') syncSmartStep8Children();
        syncStep10IfAuto();
      }
    });
    $('oaMembersList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-m-act="remove"]');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-midx'));
      if (Number.isInteger(idx) && idx >= 0 && idx < membersList.length) {
        membersList.splice(idx, 1);
        renderMembers();
        syncMemberCountsToStep5();
        syncSmartStep8Children();
        syncStep10IfAuto();
      }
    });

    // Camera & File OCR
    const isPdfFile = (file) => Boolean(file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')));
    const readOcrFileToDataUrl = (file) => {
      if (isPdfFile(file)) {
        if (file.size > 4.2 * 1024 * 1024) {
          return Promise.reject(new Error('PDF ফাইল ৪ MB-এর ছোট হতে হবে (সার্ভার সীমা ৫ MB)।'));
        }
        return new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = () => res(reader.result);
          reader.onerror = () => rej(new Error('PDF পড়া যায়নি'));
          reader.readAsDataURL(file);
        });
      }
      return compressImageFile(file, 1600, 1600, 0.90, 650 * 1024, { enhanceDoc: true });
    };

    $('btnScanApplicantFile').addEventListener('click', () => $('oaOcrFileInput').click());
    $('oaOcrFileInput').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      e.target.value = '';
      try {
        const dataUrl = await readOcrFileToDataUrl(f);
        runOcrForDataUrl(dataUrl, 'applicant');
      } catch (err) {
        showBanner($('oaOcrStatus'), `❌ ফাইল পড়া যায়নি: ${escapeHtml(err?.message || 'অবৈধ ফাইল')}`, 'err');
      }
    });

    $('btnScanMemberFile').addEventListener('click', () => $('oaMemberFileInput').click());
    $('oaMemberFileInput').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;
      e.target.value = '';
      if (files.length === 1) {
        try {
          const dataUrl = await readOcrFileToDataUrl(files[0]);
          runOcrForDataUrl(dataUrl, 'member');
        } catch (err) {
          showBanner($('oaMemberOcrStatus') || $('oaOcrStatus'), `❌ ফাইল পড়া যায়নি: ${escapeHtml(err?.message || 'অবৈধ ফাইল')}`, 'err');
        }
        return;
      }
      const statusEl = $('oaMemberOcrStatus') || $('oaOcrStatus');
      let okCount = 0;
      let doneCount = 0;
      for (let i = 0; i < files.length; i += 2) {
        const chunk = files.slice(i, i + 2);
        showBanner(statusEl, `⏳ ব্যাচ সদস্য স্ক্যান চলছে (${toBnDigits(doneCount)}/${toBnDigits(files.length)})...`, 'warn');
        const results = await Promise.all(chunk.map(async (file) => {
          try {
            const dataUrl = await readOcrFileToDataUrl(file);
            return await runOcrForDataUrl(dataUrl, 'member', { silentStatus: true });
          } catch (err) {
            return { ok: false, error: err.message };
          }
        }));
        results.forEach((r) => {
          doneCount++;
          if (r && r.ok) okCount++;
        });
      }
      showBanner(statusEl, `✅ ব্যাচ স্ক্যান সম্পন্ন: ${toBnDigits(okCount)}/${toBnDigits(files.length)} জন সদস্য যোগ হয়েছে!`, okCount > 0 ? 'ok' : 'err');
    });

    // showOaToast hoisted to outer IIFE scope

    let camTorchEnabled = false;
    function stopLiveOcrCamera() {
      if (camStream) {
        try { camStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      }
      camStream = null;
      camTorchEnabled = false;
      const box = $('oaCamBox');
      if (box) {
        box.classList.remove('is-open');
        box.style.display = 'none';
      }
      document.body.classList.remove('oa-cam-open');
      const torchBtn = $('btnToggleCamTorch');
      if (torchBtn) {
        torchBtn.style.display = 'none';
        torchBtn.classList.remove('active');
        torchBtn.setAttribute('aria-pressed', 'false');
      }
    }

    // Step 3 photos: 1:1 sharp applicant photo (up to 1000x1000), 5:2 sharp signature (up to 1000x400), 3:2 house (portal max 600x400), all < 200 KB binary
    const photoInputs = {
      photo: ['inpPhoto', 'photoData', 1000, 1000, 1, 252 * 1024],
      signature: ['inpSignature', 'signatureData', 1000, 400, 2.5, 220 * 1024],
      house: ['inpHouse', 'houseData', 600, 400, 1.5, 252 * 1024]
    };
    let ocrCamFrameMode = 'id';

    function applyOaCamGuideMode(target = camTarget, explicitFrame = null) {
      const guide = $('oaCamGuide') || document.querySelector('#oaCamBox .oa-cam-guide');
      const switcher = $('oaCamFrameSwitch');
      const isStep3Photo = Boolean(photoInputs[target]);
      if (switcher) switcher.style.display = isStep3Photo ? 'none' : 'inline-flex';
      if (!isStep3Photo && explicitFrame) {
        ocrCamFrameMode = explicitFrame === 'a4' ? 'a4' : 'id';
      }
      const modeClass = target === 'photo'
        ? 'mode-photo'
        : (target === 'signature'
          ? 'mode-signature'
          : (target === 'house'
            ? 'mode-house'
            : (ocrCamFrameMode === 'a4' ? 'mode-a4' : 'mode-id')));
      if (guide) {
        guide.classList.remove('mode-id', 'mode-a4', 'mode-photo', 'mode-signature', 'mode-house');
        guide.classList.add(modeClass);
        const guideTxt = guide.querySelector('span');
        if (guideTxt) {
          guideTxt.textContent = target === 'photo'
            ? 'আবেদনকারীর মুখমণ্ডল ১:১ বর্গাকার ফ্রেমে রাখুন'
            : (target === 'signature'
              ? 'সাদা কাগজে স্বাক্ষরটি ৫:২ ফ্রেমের ভেতর রাখুন'
              : (target === 'house'
                ? 'পুরো বসতঘর ৩:২ ফ্রেমের ভেতর রাখুন'
                : (ocrCamFrameMode === 'a4'
                  ? 'A4 জন্ম নিবন্ধন সনদ নীল ফ্রেমে রাখুন (বাইরের অংশ ক্রপ হবে)'
                  : 'NID কার্ড নীল ফ্রেমের ভেতর রাখুন (বাইরের অংশ ক্রপ হবে)')));
        }
      }
      document.querySelectorAll('#oaCamFrameSwitch [data-cam-frame]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-cam-frame') === ocrCamFrameMode);
      });
    }

    async function processStep3PhotoFile(key, file) {
      const cfg = photoInputs[key];
      if (!cfg || !file) return false;
      const [, dataKey, w, h, cropAspect, maxChars] = cfg;
      try {
        activeMedia[dataKey] = await compressImageFile(file, w, h, 0.95, maxChars, { cropAspect, enhanceDoc: false });
        updatePhotoPreviews();
        persistDraftSafe(collectFormPayload());
        showOaToast('✅ ছবি ক্রপ ও হাই-রেজ অপ্টিমাইজ হয়েছে!', 'ok');
        return true;
      } catch (err) {
        showBanner($('oaSaveStatusBanner'), `⚠️ ছবি প্রসেসিং ব্যর্থ: ${escapeHtml(err?.message || 'অনুগ্রহ করে ছোট/স্পষ্ট ছবি দিন')}`, 'err');
        return false;
      }
    }

    async function startLiveOcrCamera(target = 'applicant') {
      camTarget = target;
      const box = $('oaCamBox');
      const targetLbl = $('oaCamTargetLabel');
      const snapBtn = $('btnSnapCam');
      const camLabels = {
        member: '👨‍👩‍👧 সদস্য ২+ এর NID / জন্ম সনদ স্ক্যান',
        photo: '👤 আবেদনকারীর ছবি (১:১)',
        signature: '✍️ স্বাক্ষর তুলুন (৫:২)',
        house: '🏠 বাড়ির ছবি তুলুন (৩:২)'
      };
      if (targetLbl) {
        targetLbl.textContent = camLabels[target] || '🪪 মূল আবেদনকারীর NID/BRC স্ক্যান';
      }
      applyOaCamGuideMode(target);
      if (snapBtn) {
        snapBtn.textContent = target === 'member'
          ? '📸 সদস্যের ছবি তুলুন'
          : (target === 'photo' || target === 'signature' || target === 'house' ? '📸 ক্রপ ও সেভ করুন' : '📸 ছবি তুলুন');
        snapBtn.disabled = false;
      }
      try {
        if (camStream) camStream.getTracks().forEach((t) => t.stop());
        const camConstraints = [
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } }, audio: false },
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
          { video: { facingMode: 'environment' }, audio: false },
          { video: true, audio: false }
        ];
        camStream = null;
        for (const c of camConstraints) {
          try {
            camStream = await navigator.mediaDevices.getUserMedia(c);
            if (camStream) break;
          } catch (ce) {
            if (ce && (ce.name === 'NotAllowedError' || ce.name === 'NotFoundError' || ce.name === 'PermissionDeniedError')) break;
          }
        }
        if (!camStream) throw new Error('No camera stream');
        $('oaVideo').srcObject = camStream;
        try { await $('oaVideo').play(); } catch (_) {}
        if (box) {
          box.style.display = 'flex';
          box.classList.add('is-open');
        }
        document.body.classList.add('oa-cam-open');
        // Enable torch button when hardware supports flash
        const track = camStream.getVideoTracks?.()[0];
        const caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
        const torchBtn = $('btnToggleCamTorch');
        if (torchBtn && caps && caps.torch) {
          torchBtn.style.display = 'inline-flex';
        }
      } catch (err) {
        showOaToast('ক্যামেরা চালু হয়নি — গ্যালারি থেকে ছবি নির্বাচন করুন', 'warn');
        if (target === 'member') $('oaMemberFileInput')?.click();
        else if (photoInputs[target]) $(photoInputs[target][0])?.click();
        else $('oaOcrFileInput')?.click();
      }
    }
    document.querySelectorAll('#oaCamFrameSwitch [data-cam-frame]').forEach((btn) => {
      btn.addEventListener('click', () => applyOaCamGuideMode(camTarget, btn.getAttribute('data-cam-frame') || 'id'));
    });
    $('btnScanApplicantCam').addEventListener('click', () => startLiveOcrCamera('applicant'));
    if ($('btnScanMemberCam')) {
      $('btnScanMemberCam').addEventListener('click', () => startLiveOcrCamera('member'));
    }
    $('btnCloseCam').addEventListener('click', stopLiveOcrCamera);
    if ($('btnCloseCamTop')) $('btnCloseCamTop').addEventListener('click', stopLiveOcrCamera);
    if ($('btnCamFallbackFile')) {
      $('btnCamFallbackFile').addEventListener('click', () => {
        const curTarget = camTarget;
        stopLiveOcrCamera();
        if (curTarget === 'member') $('oaMemberFileInput')?.click();
        else if (photoInputs[curTarget]) $(photoInputs[curTarget][0])?.click();
        else $('oaOcrFileInput')?.click();
      });
    }
    if ($('btnToggleCamTorch')) {
      $('btnToggleCamTorch').addEventListener('click', async () => {
        const track = camStream?.getVideoTracks?.()[0];
        if (!track || typeof track.applyConstraints !== 'function') return;
        camTorchEnabled = !camTorchEnabled;
        try {
          await track.applyConstraints({ advanced: [{ torch: camTorchEnabled }] });
          $('btnToggleCamTorch').classList.toggle('active', camTorchEnabled);
          $('btnToggleCamTorch').setAttribute('aria-pressed', String(camTorchEnabled));
        } catch (_) {
          camTorchEnabled = false;
        }
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('oaCamBox')?.classList.contains('is-open')) {
        stopLiveOcrCamera();
      }
    });
    function computeGuideCropRect(vid, guideEl) {
      const natW = vid.videoWidth || 1;
      const natH = vid.videoHeight || 1;
      const vRect = vid.getBoundingClientRect();
      const fRect = guideEl ? guideEl.getBoundingClientRect() : null;
      if (fRect && vRect.width > 0 && vRect.height > 0 && fRect.width > 0 && fRect.height > 0) {
        const scale = Math.max(vRect.width / natW, vRect.height / natH);
        const offsetX = (natW * scale - vRect.width) / 2;
        const offsetY = (natH * scale - vRect.height) / 2;
        const sx = Math.max(0, Math.min(natW - 1, Math.round((fRect.left - vRect.left + offsetX) / scale)));
        const sy = Math.max(0, Math.min(natH - 1, Math.round((fRect.top - vRect.top + offsetY) / scale)));
        const sw = Math.max(1, Math.min(natW - sx, Math.round(fRect.width / scale)));
        const sh = Math.max(1, Math.min(natH - sy, Math.round(fRect.height / scale)));
        return { sx, sy, sw, sh };
      }
      return { sx: 0, sy: 0, sw: natW, sh: natH };
    }

    $('btnSnapCam').addEventListener('click', () => {
      const vid = $('oaVideo');
      if (!vid.videoWidth) return;
      const snapBtn = $('btnSnapCam');
      if (snapBtn) snapBtn.disabled = true;
      const flash = $('oaCamFlash');
      if (flash) {
        flash.classList.add('active');
        setTimeout(() => flash.classList.remove('active'), 160);
      }
      const curTarget = camTarget;
      const step3Cfg = photoInputs[curTarget] || null;
      const guideEl = $('oaCamGuide') || document.querySelector('#oaCamBox .oa-cam-guide');
      let { sx, sy, sw, sh } = computeGuideCropRect(vid, guideEl);

      // Enforce exact portal aspect ratio (1:1 photo, 5:2 sig, 3:2 house)
      if (step3Cfg) {
        const targetAspect = step3Cfg[4];
        const curAspect = sw / Math.max(1, sh);
        if (curAspect > targetAspect * 1.02) {
          const nw = Math.max(1, Math.round(sh * targetAspect));
          sx += Math.round((sw - nw) / 2);
          sw = nw;
        } else if (curAspect < targetAspect * 0.98) {
          const nh = Math.max(1, Math.round(sw / targetAspect));
          sy += Math.round((sh - nh) / 2);
          sh = nh;
        }
      }

      const cv = document.createElement('canvas');
      let outW, outH;
      if (step3Cfg) {
        const downScale = Math.min(1, step3Cfg[2] / sw, step3Cfg[3] / sh);
        outW = Math.max(64, Math.round(sw * downScale));
        outH = Math.max(48, Math.round(sh * downScale));
      } else {
        const maxEdge = ocrCamFrameMode === 'a4' ? 2200 : 1800;
        const downScale = Math.min(1, maxEdge / Math.max(sw, sh));
        outW = Math.max(1, Math.round(sw * downScale));
        outH = Math.max(1, Math.round(sh * downScale));
      }
      cv.width = outW;
      cv.height = outH;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, outW, outH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (!step3Cfg && 'filter' in ctx) ctx.filter = 'contrast(1.08) brightness(1.02) saturate(1.04)';
      ctx.drawImage(vid, sx, sy, sw, sh, 0, 0, outW, outH);
      if ('filter' in ctx) ctx.filter = 'none';

      if (step3Cfg) {
        const [, dataKey, , , , maxChars] = step3Cfg;
        const encoded = encodeCanvasUnderBase64Cap(cv, [0.92, 0.86, 0.80, 0.72, 0.62, 0.50, 0.38], maxChars);
        stopLiveOcrCamera();
        if (encoded && encoded.length <= maxChars) {
          activeMedia[dataKey] = encoded;
          updatePhotoPreviews();
          persistDraftSafe(collectFormPayload());
          showOaToast(`✅ ক্রপকৃত ছবি (${outW}×${outH}) হাই-রেজে সংযুক্ত হয়েছে!`, 'ok');
        } else {
          showBanner($('oaSaveStatusBanner'), '⚠️ ছবিটি ২০০ KB সীমার মধ্যে রাখা যায়নি — আবার তুলুন', 'err');
        }
        return;
      }
      const dataUrl = encodeCanvasUnderBase64Cap(cv, [0.92, 0.86, 0.78], 650 * 1024);
      stopLiveOcrCamera();
      runOcrForDataUrl(dataUrl, curTarget);
    });

    // Photos Step 3
    document.querySelectorAll('[data-cam-photo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-cam-photo');
        if (photoInputs[key]) startLiveOcrCamera(key);
      });
    });
    document.querySelectorAll('[data-pick-photo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-pick-photo');
        const cfg = photoInputs[key];
        if (cfg && $(cfg[0])) $(cfg[0]).click();
      });
    });
    document.querySelectorAll('[data-clear-photo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-clear-photo');
        const cfg = photoInputs[key];
        if (!cfg) return;
        activeMedia[cfg[1]] = '';
        updatePhotoPreviews();
        persistDraftSafe(collectFormPayload());
      });
    });
    Object.entries(photoInputs).forEach(([key, [inpId]]) => {
      $(inpId).addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        e.target.value = '';
        await processStep3PhotoFile(key, f);
      });
    });

    // GPS Step 11
    if ($('s11EntryUser')) {
      if (!$('s11EntryUser').value.trim()) {
        $('s11EntryUser').value = localStorage.getItem('fc_oa_entry_user') || $('oaCollectorName')?.value.trim() || '';
      }
      $('s11EntryUser').addEventListener('change', () => {
        localStorage.setItem('fc_oa_entry_user', $('s11EntryUser').value.trim());
      });
    }
    if ($('btnSmartNoteStep11')) {
      $('btnSmartNoteStep11').addEventListener('click', () => {
        $('s11Notes').value = buildSmartStep11Note();
        updateReadinessAndCollect();
      });
    }
    if ($('s12Consent')) {
      $('s12Consent').addEventListener('change', updateReadinessAndCollect);
    }

    let activeGpsWatchId = null;
    let activeGpsTimer = null;
    let gpsReqSeq = 0;
    $('btnCaptureGps').addEventListener('click', () => {
      if (!navigator.geolocation) return alert('ব্রাউজারে GPS নেই।');
      const myGpsSeq = ++gpsReqSeq;
      if (activeGpsWatchId !== null) {
        try { navigator.geolocation.clearWatch(activeGpsWatchId); } catch (_) {}
        activeGpsWatchId = null;
      }
      if (activeGpsTimer !== null) {
        clearTimeout(activeGpsTimer);
        activeGpsTimer = null;
      }
      $('s11GpsDisplay').value = 'লোকেশন ধরা হচ্ছে...';
      let bestSample = null;
      let samples = 0;
      let watchId = null;
      let settled = false;

      const commitSample = (loc) => {
        if (myGpsSeq !== gpsReqSeq) return;
        activeGps = loc;
        $('s11GpsDisplay').value = formatGpsDisplayText(activeGps);
        updateReadinessAndCollect();
      };

      const finish = (errMsg = '') => {
        if (settled || myGpsSeq !== gpsReqSeq) return;
        settled = true;
        if (watchId !== null) {
          try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
          if (activeGpsWatchId === watchId) activeGpsWatchId = null;
          watchId = null;
        }
        if (activeGpsTimer !== null) {
          clearTimeout(activeGpsTimer);
          activeGpsTimer = null;
        }
        if (bestSample) {
          commitSample(bestSample);
          return;
        }
        if (errMsg) $('s11GpsDisplay').value = errMsg;
      };

      const toGpsObj = (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        return {
          lat,
          lng,
          accuracy: Math.max(1, Math.round(pos.coords.accuracy || 10)),
          plusCode: encodePlusCode(lat, lng),
          timestamp: Date.now()
        };
      };

      const runNetworkFallback = (origErr) => {
        if (bestSample) return finish();
        if (typeof navigator.geolocation?.getCurrentPosition !== 'function') {
          return finish('⚠️ GPS লোকেশন পাওয়া যায়নি');
        }
        navigator.geolocation.getCurrentPosition(
          (pos2) => {
            bestSample = toGpsObj(pos2);
            finish();
          },
          (err2) => {
            const code = err2?.code || origErr?.code;
            const msg = code === 1
              ? 'GPS পারমিশন বন্ধ — ব্রাউজার থেকে Allow দিন'
              : (code === 2 ? 'GPS/লোকেশন সিগন্যাল পাওয়া যায়নি (ফোনের Location অন করুন)' : `GPS টাইমআউট: ${err2?.message || origErr?.message || ''}`);
            finish('⚠️ ' + msg);
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 180000 }
        );
      };

      const timer = setTimeout(() => {
        if (bestSample) finish();
        else runNetworkFallback({ code: 3, message: 'timeout' });
      }, 9000);
      activeGpsTimer = timer;

      if (typeof navigator.geolocation.watchPosition === 'function') {
        watchId = navigator.geolocation.watchPosition(
          (pos) => {
            samples++;
            const loc = toGpsObj(pos);
            if (!bestSample || loc.accuracy < bestSample.accuracy) bestSample = loc;
            if (loc.accuracy <= 15 || samples >= 3) {
              clearTimeout(timer);
              finish();
            }
          },
          (err) => {
            clearTimeout(timer);
            if (watchId !== null) {
              try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
              if (activeGpsWatchId === watchId) activeGpsWatchId = null;
              watchId = null;
            }
            if (err?.code === 1) finish('⚠️ GPS পারমিশন বন্ধ — ব্রাউজার থেকে Allow দিন');
            else runNetworkFallback(err);
          },
          { enableHighAccuracy: true, timeout: 9000, maximumAge: 15000 }
        );
        activeGpsWatchId = watchId;
      } else {
        navigator.geolocation.getCurrentPosition(
          (pos) => { clearTimeout(timer); bestSample = toGpsObj(pos); finish(); },
          (err) => { clearTimeout(timer); if (err?.code === 1) finish('⚠️ GPS পারমিশন বন্ধ'); else runNetworkFallback(err); },
          { enableHighAccuracy: true, timeout: 9000, maximumAge: 15000 }
        );
      }
    });

    if ($('oaQueueFilters')) {
      $('oaQueueFilters').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-q-filter]');
        if (!btn) return;
        activeQueueFilter = btn.getAttribute('data-q-filter') || 'all';
        activeQueuePage = 1;
        $('oaQueueFilters').querySelectorAll('[data-q-filter]').forEach((b) => {
          b.className = `oa-btn ${b === btn ? 'oa-btn-primary' : 'oa-btn-outline'} oa-btn-sm`;
        });
        loadQueueList(true);
      });
    }
    let queueSearchDebounceTimer = null;
    $('oaQueueSearch')?.addEventListener('input', (e) => {
      activeQueueSearch = String(e.target.value || '').trim();
      activeQueuePage = 1;
      clearTimeout(queueSearchDebounceTimer);
      queueSearchDebounceTimer = setTimeout(() => {
        loadQueueList(true);
      }, 220);
    });
    $('oaQueueDateFilter')?.addEventListener('change', (e) => {
      activeQueueDateFilter = String(e.target.value || '').trim();
      activeQueuePage = 1;
      loadQueueList(true);
    });
    $('oaQueuePageSize')?.addEventListener('change', (e) => {
      activeQueuePageSize = Math.min(100, Math.max(10, parseInt(e.target.value || '25', 10) || 25));
      activeQueuePage = 1;
      loadQueueList(true);
    });
    $('btnQueuePrevPage')?.addEventListener('click', () => {
      if (activeQueuePage > 1) {
        activeQueuePage -= 1;
        loadQueueList(true);
      }
    });
    $('btnQueueNextPage')?.addEventListener('click', () => {
      const maxP = Math.max(1, Number(queuePaginationMeta?.totalPages || 1));
      if (activeQueuePage < maxP) {
        activeQueuePage += 1;
        loadQueueList(true);
      }
    });

    // Queue panel & Save actions
    $('btnToggleQueueList').addEventListener('click', () => {
      const p = $('oaQueuePanel');
      const show = p.style.display === 'none';
      p.style.display = show ? 'block' : 'none';
      if (show) loadQueueList(true);
    });
    $('btnRefreshQueue').addEventListener('click', () => loadQueueList(true));
    $('oaQueueList').addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-delete-app]');
      if (delBtn) {
        const delId = delBtn.getAttribute('data-delete-app');
        const delName = delBtn.getAttribute('data-delete-name') || delId;
        const matched = queueItemsCache.find((a) => a && a.appId === delId);
        deleteApplicationDraft({
          appId: delId,
          canonicalDoc: matched?.canonicalDocNumber || '',
          label: delName
        });
        return;
      }
      const btn = e.target.closest('[data-load-app]');
      if (btn) loadSingleApplication(btn.getAttribute('data-load-app'), btn);
    });

    $('btnNewBlankForm').addEventListener('click', requestNewBlankForm);
    $('btnSaveAndNewForm')?.addEventListener('click', saveAndStartNewForm);
    $('btnDiscardAndNewForm')?.addEventListener('click', discardAndStartNewForm);
    $('btnCancelNewForm')?.addEventListener('click', () => $('oaNewFormDialog')?.close?.());
    $('btnDeleteActiveDraft')?.addEventListener('click', () => {
      deleteApplicationDraft({
        appId: activeAppId,
        scope: activeDraftScope,
        sessionId: activeDraftSessionId,
        canonicalDoc: normalizeDigits($('s1DocNumber')?.value || ''),
        label: $('s2NameBn')?.value?.trim() || activeAppId || 'বর্তমান ড্রাফট',
        currentForm: true
      });
    });
    $('btnSaveDraft').addEventListener('click', () => submitApplication('draft'));
    $('btnSendToQueue').addEventListener('click', () => submitApplication('queued'));
    $('btnFlushOffline').addEventListener('click', flushOfflineOutbox);

    // =========================================================================
    // Live Nearby Applications & House Info Radar (Clone App)
    // =========================================================================
    const OA_NEARBY_CACHE_KEY = 'fc_oa_nearby_cache_v1';
    let oaNearbySpatialPoints = [];
    let oaNearbyLastFetchMs = 0;
    let oaNearbyFetching = false;
    let oaNearbyLivePos = null;
    let oaNearbyWatchId = null;
    let oaNearbyIsTracking = false;
    let oaNearbyWakeLock = null;
    let oaNearbyLastRenderPos = null;
    let oaNearbyLastRenderAtMs = 0;
    const oaNearbyVibratedIds = new Set();
    let oaNearbyRadiusMeters = (() => {
      try {
        const v = Number(localStorage.getItem('fc_oa_nearby_radius_m') || 50);
        return [25, 50, 100, 200].includes(v) ? v : 50;
      } catch (_) { return 50; }
    })();
    let oaNearbyStatusFilter = 'all';
    let oaNearbyHideOffice = (() => {
      try { return localStorage.getItem('fc_oa_nearby_hide_office') !== '0'; } catch (_) { return true; }
    })();
    let oaNearbyVibrate = (() => {
      try { return localStorage.getItem('fc_oa_nearby_vibrate') === '1'; } catch (_) { return false; }
    })();
    // Clone App Live Map State
    let oaLeafletMap = null;
    let oaMapTileLayer = null;
    let oaMapMarkersLayer = null;
    let oaMapMyMarker = null;
    let oaMapAccCircle = null;
    let oaMapInnerRing = null;
    let oaMapOuterRing = null;
    let oaMapIsSatellite = false;
    let oaMapAutoFollow = true;
    let oaMapOnlyInRadius = false;
    let oaMapHasFitted = false;
    const oaMapMarkersByKey = new Map();

    function syncOaMapToolbarUI() {
      const fBtn = $('btnOaMapAutoFollow');
      if (fBtn) {
        fBtn.className = `oa-btn ${oaMapAutoFollow ? 'oa-btn-primary' : 'oa-btn-outline'} oa-btn-sm`;
        fBtn.setAttribute('aria-pressed', oaMapAutoFollow ? 'true' : 'false');
        fBtn.textContent = oaMapAutoFollow ? '🧲 অটো-ফলো চালু' : '🧲 অটো-ফলো';
      }
      const sBtn = $('btnOaMapSatellite');
      if (sBtn) sBtn.textContent = oaMapIsSatellite ? '🗺️ রোডম্যাপ' : '🛰️ স্যাটেলাইট';
      const scBtn = $('btnOaMapScope');
      if (scBtn) {
        scBtn.className = `oa-btn ${oaMapOnlyInRadius ? 'oa-btn-primary' : 'oa-btn-outline'} oa-btn-sm`;
        scBtn.textContent = oaMapOnlyInRadius ? '⭕ শুধু রাডার' : '🗺️ সব পিন';
      }
    }

    function createOaRoadmapLayer() {
      let fellBackToCarto = false;
      const road = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&hl=bn&x={x}&y={y}&z={z}', {
        subdomains: ['0', '1', '2', '3'],
        maxZoom: 20,
        attribution: '&copy; Google Maps'
      });
      road.on('tileerror', () => {
        if (fellBackToCarto || oaMapIsSatellite || !oaLeafletMap || oaMapTileLayer !== road) return;
        fellBackToCarto = true;
        try { oaLeafletMap.removeLayer(road); } catch (_) {}
        oaMapTileLayer = L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png', {
          subdomains: 'abcd',
          maxZoom: 20,
          attribution: '&copy; CARTO'
        }).addTo(oaLeafletMap);
      });
      return road;
    }

    function createOaSatelliteLayer() {
      let esriFallback = false;
      const sat = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&hl=bn&x={x}&y={y}&z={z}', {
        subdomains: ['0', '1', '2', '3'],
        maxZoom: 20,
        attribution: '&copy; Google Satellite'
      });
      sat.on('tileerror', () => {
        if (esriFallback || !oaMapIsSatellite || !oaLeafletMap || oaMapTileLayer !== sat) return;
        esriFallback = true;
        try { oaLeafletMap.removeLayer(sat); } catch (_) {}
        oaMapTileLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 19,
          attribution: '&copy; Esri'
        }).addTo(oaLeafletMap);
      });
      return sat;
    }

    function initOaNearbyMap() {
      if (oaLeafletMap || typeof L === 'undefined') return oaLeafletMap;
      const mapEl = $('oaNearbyMap');
      if (!mapEl) return null;
      const startLat = oaNearbyLivePos?.lat || 23.771944;
      const startLng = oaNearbyLivePos?.lng || 89.324396;
      oaLeafletMap = L.map(mapEl, { zoomControl: true, attributionControl: true }).setView([startLat, startLng], 16);
      oaMapTileLayer = createOaRoadmapLayer().addTo(oaLeafletMap);
      oaMapMarkersLayer = L.layerGroup().addTo(oaLeafletMap);
      oaLeafletMap.on('dragstart', () => {
        if (oaMapAutoFollow) {
          oaMapAutoFollow = false;
          syncOaMapToolbarUI();
        }
      });
      oaLeafletMap.on('popupopen', (ev) => {
        const popEl = ev?.popup?.getElement?.();
        if (!popEl) return;
        popEl.querySelectorAll('[data-oa-nearby-open-app]').forEach((btn) => {
          if (btn.dataset.oaBound === '1') return;
          btn.dataset.oaBound = '1';
          btn.addEventListener('click', () => {
            const appId = btn.getAttribute('data-oa-nearby-open-app');
            if (appId) {
              const p = $('oaNearbyPanel');
              if (p) p.style.display = 'none';
              loadSingleApplication(appId);
            }
          });
        });
        popEl.querySelectorAll('[data-oa-nearby-repin]').forEach((btn) => {
          if (btn.dataset.oaBound === '1') return;
          btn.dataset.oaBound = '1';
          btn.addEventListener('click', () => {
            repinOaNearbyHouseToLiveGps(btn.getAttribute('data-oa-nearby-repin'));
          });
        });
      });
      syncOaMapToolbarUI();
      return oaLeafletMap;
    }

    function toggleOaMapSatellite() {
      if (!oaLeafletMap || !oaMapTileLayer) return;
      oaMapIsSatellite = !oaMapIsSatellite;
      oaLeafletMap.removeLayer(oaMapTileLayer);
      if (oaMapIsSatellite) {
        oaMapTileLayer = createOaSatelliteLayer().addTo(oaLeafletMap);
        showOaToast('🛰️ স্যাটেলাইট ম্যাপ চালু', 'info');
      } else {
        oaMapTileLayer = createOaRoadmapLayer().addTo(oaLeafletMap);
        showOaToast('🗺️ সাধারণ রোডম্যাপ চালু', 'info');
      }
      syncOaMapToolbarUI();
    }

    function oaBuildPinSvg(colorHex, symbol) {
      return `<svg width="28" height="36" viewBox="0 0 32 42" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M16 0C7.163 0 0 7.163 0 16C0 27.2 14.5 40.8 15.1 41.4C15.6 41.8 16.4 41.8 16.9 41.4C17.5 40.8 32 27.2 32 16C32 7.163 24.837 0 16 0Z" fill="${colorHex}" stroke="#ffffff" stroke-width="1.8"/><circle cx="16" cy="15" r="8.5" fill="#ffffff"/><text x="16" y="19" font-size="11" font-weight="bold" fill="${colorHex}" text-anchor="middle">${symbol}</text></svg>`;
    }

    function oaBuildClusterPopupHtml(items, distM, bearing, isOffice) {
      const hdr = items.length > 1
        ? (isOffice ? `⚠️ অফিস/একই পিন (${toBnDigits(items.length)}টি)` : `🏘️ একই বাড়ি কম্পাউন্ড (${toBnDigits(items.length)}টি পরিবার)`)
        : `👩 ${escapeHtml(items[0].name)}`;
      const distBadge = Number.isFinite(distM)
        ? `<div style="font-size:11px;font-weight:800;color:#0e7490;margin-bottom:5px;">📏 ${escapeHtml(oaFormatDistBn(distM))}${bearing?.labelBn ? ` • ${escapeHtml(bearing.labelBn)} ${bearing.arrow}` : ''}</div>`
        : '';
      const rowsHtml = items.slice(0, 8).map((r) => {
        const st = oaClassifyNearbyStatus(r);
        const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(r.lat)},${encodeURIComponent(r.lng)}`;
        return `
          <div style="border-top:1px solid #e2e8f0;padding:6px 0;font-size:11.5px;">
            <div style="display:flex;justify-content:space-between;gap:5px;align-items:center;flex-wrap:wrap;">
              <b>${escapeHtml(r.name)}</b>
              <span class="oa-nearby-st-pill ${st.pillCls}">${escapeHtml(st.label)}</span>
            </div>
            <div style="color:#475569;font-size:11px;margin-top:2px;">
              ${r.govFamilyId ? `Gov: <code>${escapeHtml(r.govFamilyId)}</code> • ` : ''}
              ${r.nid ? `NID: <code>${escapeHtml(r.nid)}</code>` : ''}
              ${r.village ? ` • 🏠 ${escapeHtml(r.village)}` : ''}
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">
              ${r.appId ? `<button type="button" class="oa-btn oa-btn-primary oa-btn-sm" style="min-height:26px;padding:2px 7px;font-size:11px;" data-oa-nearby-open-app="${escapeHtml(r.appId)}">✏️ ফর্ম</button>` : ''}
              ${r.mobile ? `<a href="tel:${escapeHtml(r.mobile)}" class="oa-btn oa-btn-outline oa-btn-sm" style="min-height:26px;padding:2px 7px;font-size:11px;text-decoration:none;">📞 কল</a>` : ''}
              <a href="${navUrl}" target="_blank" rel="noopener" class="oa-btn oa-btn-outline oa-btn-sm" style="min-height:26px;padding:2px 7px;font-size:11px;text-decoration:none;">🧭 পথ</a>
              ${oaNearbyLivePos ? `<button type="button" class="oa-btn oa-btn-outline oa-btn-sm" style="min-height:26px;padding:2px 7px;font-size:11px;" data-oa-nearby-repin="${escapeHtml(r.key)}">📍 রিপিন</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
      const moreHtml = items.length > 8 ? `<div style="font-size:11px;color:#64748b;padding-top:4px;">+ আরও ${toBnDigits(items.length - 8)}টি রেকর্ড নিচের তালিকায় দেখুন</div>` : '';
      return `<div style="min-width:215px;max-width:270px;max-height:260px;overflow-y:auto;"><div style="font-size:12.5px;font-weight:800;color:#0f172a;margin-bottom:3px;">${hdr}</div>${distBadge}${rowsHtml}${moreHtml}</div>`;
    }

    function renderOaNearbyMap(atHouseList = [], opts = {}) {
      const panelEl = $('oaNearbyPanel');
      if (!panelEl || panelEl.style.display === 'none') return;
      const map = initOaNearbyMap();
      if (!map || !oaMapMarkersLayer || typeof L === 'undefined') return;
      if (opts.invalidate) {
        setTimeout(() => { try { map.invalidateSize(); } catch (_) {} }, 120);
      }

      const pos = oaNearbyLivePos && oaIsValidLatLng(oaNearbyLivePos.lat, oaNearbyLivePos.lng) ? oaNearbyLivePos : null;
      const innerR = pos ? oaAdaptiveAtHouseRadius(pos.accuracy) : 25;
      const outerR = Math.max(innerR, Number(oaNearbyRadiusMeters) || 50);

      // 1. Live GPS pulsing blue dot + accuracy + inner green (25-40m) & outer blue radar rings
      if (pos) {
        if (oaMapMyMarker) {
          oaMapMyMarker.setLatLng([pos.lat, pos.lng]);
        } else {
          const dotIcon = L.divIcon({
            html: `<div style="position:relative;width:22px;height:22px;"><div style="position:absolute;inset:0;background:rgba(2,132,199,0.35);border-radius:50%;animation:oaGpsPing 1.4s ease-out infinite;"></div><div style="position:absolute;top:4px;left:4px;width:14px;height:14px;background:#0284c7;border:2.5px solid #fff;border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.35);"></div></div>`,
            className: '',
            iconSize: [22, 22],
            iconAnchor: [11, 11]
          });
          oaMapMyMarker = L.marker([pos.lat, pos.lng], { icon: dotIcon, zIndexOffset: 600 }).addTo(map);
        }
        const accR = Math.max(5, Math.min(200, Number(pos.accuracy) || 15));
        if (oaMapAccCircle) { oaMapAccCircle.setLatLng([pos.lat, pos.lng]); oaMapAccCircle.setRadius(accR); }
        else { oaMapAccCircle = L.circle([pos.lat, pos.lng], { radius: accR, color: '#0284c7', weight: 1, fillColor: '#38bdf8', fillOpacity: 0.12, interactive: false }).addTo(map); }

        if (oaMapInnerRing) { oaMapInnerRing.setLatLng([pos.lat, pos.lng]); oaMapInnerRing.setRadius(innerR); }
        else { oaMapInnerRing = L.circle([pos.lat, pos.lng], { radius: innerR, color: '#10b981', weight: 2, fillColor: '#10b981', fillOpacity: 0.12, interactive: false }).addTo(map); }

        if (oaMapOuterRing) { oaMapOuterRing.setLatLng([pos.lat, pos.lng]); oaMapOuterRing.setRadius(outerR); }
        else { oaMapOuterRing = L.circle([pos.lat, pos.lng], { radius: outerR, color: '#0369a1', weight: 1.8, dashArray: '6 5', fillColor: '#0ea5e9', fillOpacity: 0.05, interactive: false }).addTo(map); }

        if (oaMapAutoFollow || opts.centerOnUser) {
          const targetZoom = outerR <= 50 ? 18 : (outerR <= 100 ? 17 : 16);
          if (opts.centerOnUser || !oaMapHasFitted) {
            map.setView([pos.lat, pos.lng], Math.max(map.getZoom(), targetZoom));
            oaMapHasFitted = true;
          } else {
            map.panTo([pos.lat, pos.lng], { animate: true, duration: 0.4 });
          }
        }
      }

      // 2. Render clustered house/application pins on the Live Map
      oaMapMarkersLayer.clearLayers();
      oaMapMarkersByKey.clear();
      const clusters = new Map();
      for (const p of oaNearbySpatialPoints) {
        if (!p || !oaIsValidLatLng(p.lat, p.lng)) continue;
        const st = oaClassifyNearbyStatus(p);
        if (oaNearbyStatusFilter === 'pending' && st.bucket !== 'pending' && st.bucket !== 'house') continue;
        if (oaNearbyStatusFilter === 'submitted' && st.bucket !== 'submitted') continue;
        if (oaNearbyStatusFilter === 'issues' && st.bucket !== 'issues') continue;
        if (p.isOfficeCluster && oaNearbyHideOffice) continue;

        const distM = pos ? oaCalcDistanceMeters(pos.lat, pos.lng, p.lat, p.lng) : null;
        if (oaMapOnlyInRadius && pos && (distM === null || distM > outerR)) continue;

        const ck = p.clusterKey || p.key;
        if (!clusters.has(ck)) {
          clusters.set(ck, { lat: p.lat, lng: p.lng, isOffice: p.isOfficeCluster, minDist: distM, items: [] });
        }
        const g = clusters.get(ck);
        g.items.push(p);
        if (distM !== null && (g.minDist === null || distM < g.minDist)) g.minDist = distM;
      }

      const latLngBounds = [];
      clusters.forEach((g) => {
        const insideRadar = !pos || (g.minDist !== null && g.minDist <= outerR);
        const atThisHouse = pos && g.minDist !== null && g.minDist <= innerR;
        const hasIssues = g.items.some((x) => oaClassifyNearbyStatus(x).bucket === 'issues');
        const allSub = g.items.every((x) => oaClassifyNearbyStatus(x).bucket === 'submitted');
        const hasPending = g.items.some((x) => oaClassifyNearbyStatus(x).bucket === 'pending');

        let color = '#d97706';
        let sym = g.items.length > 1 ? toBnDigits(g.items.length) : '🏠';
        if (g.isOffice) { color = '#b45309'; sym = toBnDigits(g.items.length); }
        else if (hasIssues) { color = '#dc2626'; sym = g.items.length > 1 ? toBnDigits(g.items.length) : '!'; }
        else if (allSub) { color = '#16a34a'; sym = g.items.length > 1 ? toBnDigits(g.items.length) : '✓'; }
        else if (hasPending) { color = '#0284c7'; sym = g.items.length > 1 ? toBnDigits(g.items.length) : '⏳'; }

        const opacity = (pos && !insideRadar) ? 0.45 : 1;
        const scale = atThisHouse ? 'transform:scale(1.14);' : '';
        const icon = L.divIcon({
          html: `<div style="opacity:${opacity};${scale}filter:drop-shadow(0 2px 5px rgba(0,0,0,0.38));">${oaBuildPinSvg(color, sym)}</div>`,
          className: '',
          iconSize: [28, 36],
          iconAnchor: [14, 36],
          popupAnchor: [0, -34]
        });
        const bearing = pos ? oaCalcBearingBn(pos.lat, pos.lng, g.lat, g.lng) : null;
        const marker = L.marker([g.lat, g.lng], { icon, zIndexOffset: atThisHouse ? 350 : (insideRadar ? 200 : 0) });
        marker.bindPopup(oaBuildClusterPopupHtml(g.items, g.minDist, bearing, g.isOffice));
        if (pos && insideRadar && g.minDist !== null && !g.isOffice) {
          const shortName = g.items.length > 1
            ? `${toBnDigits(g.items.length)} পরিবার • ${oaFormatDistBn(g.minDist)}`
            : `${String(g.items[0].name || '').split(' ').slice(0, 2).join(' ')} • ${oaFormatDistBn(g.minDist)}`;
          marker.bindTooltip(shortName, { permanent: atThisHouse || g.items.length <= 1 && g.minDist <= 45, direction: 'top', offset: [0, -34], className: 'oa-map-pin-lbl' });
        }
        oaMapMarkersLayer.addLayer(marker);
        g.items.forEach((it) => oaMapMarkersByKey.set(it.key, marker));
        latLngBounds.push([g.lat, g.lng]);
      });

      if (!pos && !oaMapHasFitted && latLngBounds.length > 0) {
        try {
          map.fitBounds(L.latLngBounds(latLngBounds).pad(0.1));
          oaMapHasFitted = true;
        } catch (_) {}
      }

      // 3. Floating Live HUD directly over the Live Map when inside a house (<=25-40m)
      const hud = $('oaMapLiveHud');
      if (hud) {
        if (pos && atHouseList.length > 0) {
          const first = atHouseList[0];
          const preview = atHouseList.slice(0, 2).map((x) => `${x.name} (${oaClassifyNearbyStatus(x).label})`).join(' • ');
          const extra = atHouseList.length > 2 ? ` +${toBnDigits(atHouseList.length - 2)}` : '';
          hud.style.display = 'block';
          hud.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <div style="min-width:0;flex:1;">
                <strong>🏠 এখন এই বাড়িতে (≤${toBnDigits(innerR)}মি. • ${toBnDigits(atHouseList.length)} পরিবার)</strong>
                <div style="color:#0f172a;font-size:0.73rem;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(preview)}${escapeHtml(extra)}</div>
              </div>
              ${first.appId ? `<button type="button" class="oa-btn oa-btn-primary oa-btn-sm" style="min-height:28px;padding:3px 9px;font-size:0.72rem;" data-oa-nearby-open-app="${escapeHtml(first.appId)}">✏️ ফর্ম</button>` : ''}
            </div>
          `;
        } else {
          hud.style.display = 'none';
          hud.innerHTML = '';
        }
      }
    }

    function oaIsValidLatLng(lat, lng) {
      if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return false;
      const la = Number(lat);
      const ln = Number(lng);
      return Number.isFinite(la) && Number.isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180 && !(la === 0 && ln === 0);
    }

    function oaCalcDistanceMeters(lat1, lng1, lat2, lng2) {
      if (!oaIsValidLatLng(lat1, lng1) || !oaIsValidLatLng(lat2, lng2)) return null;
      const R = 6371000;
      const toRad = (d) => (Number(d) * Math.PI) / 180;
      const dLat = toRad(Number(lat2) - Number(lat1));
      const dLng = toRad(Number(lng2) - Number(lng1));
      const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
      return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
    }

    function oaFormatDistBn(m) {
      if (!Number.isFinite(m) || m < 0) return '';
      return m < 1000 ? `${toBnDigits(Math.round(m))} মিঃ` : `${toBnDigits((m / 1000).toFixed(2))} কিমি`;
    }

    function oaCalcBearingBn(lat1, lng1, lat2, lng2) {
      if (!oaIsValidLatLng(lat1, lng1) || !oaIsValidLatLng(lat2, lng2)) return { arrow: '•', labelBn: '' };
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
      return dirs[Math.round(deg / 45) % 8];
    }

    function oaAdaptiveAtHouseRadius(acc) {
      const a = Number(acc);
      if (!Number.isFinite(a) || a <= 0) return 25;
      return Math.min(40, Math.max(25, Math.round(a + 8)));
    }

    function oaNormNid(v) {
      const d = normalizeDigits(String(v || '')).replace(/[^0-9]/g, '');
      return (d.length === 10 || d.length === 13 || d.length === 17) ? d : '';
    }

    function oaClassifyNearbyStatus(rec) {
      const qs = String(rec.queueStatus || '');
      const ss = String(rec.surveyStatus || '');
      const hasIssues = Array.isArray(rec.issues) && rec.issues.length > 0;
      if (qs === 'needs_fix' || ss === 'INCOMPLETE_BLOCKED' || (ss === 'INCOMPLETE_ACTIONABLE' && hasIssues)) {
        return { bucket: 'issues', cardCls: 'st-issues', pillCls: 'err', label: qs === 'needs_fix' ? '⚠️ সংশোধন বাকি' : (ss === 'INCOMPLETE_BLOCKED' ? '🔴 ব্লকড' : '🟠 সমস্যা বাকি') };
      }
      if (qs === 'submitted' || ss === 'COMPLETED') {
        return { bucket: 'submitted', cardCls: 'st-submitted', pillCls: 'ok', label: rec.govFamilyId ? '✅ সাবমিট (Gov ID)' : '✅ সাবমিট সম্পন্ন' };
      }
      if (qs === 'in_progress' || ss === 'IN_PROGRESS') {
        return { bucket: 'pending', cardCls: 'st-pending', pillCls: 'warn', label: '✍️ এন্ট্রি চলছে' };
      }
      if (qs === 'queued') {
        return { bucket: 'pending', cardCls: 'st-pending', pillCls: 'warn', label: '⏳ কিউতে বাকি' };
      }
      if (qs === 'draft') {
        return { bucket: 'pending', cardCls: 'st-pending', pillCls: 'warn', label: '📝 ড্রাফট' };
      }
      return { bucket: 'house', cardCls: 'st-house', pillCls: 'warn', label: '🏠 ম্যাপ পিন' };
    }

    function tagOaNearbyClusters(points) {
      const bMap = new Map();
      points.forEach((p) => {
        const bk = `${Math.round(p.lat * 12500)}_${Math.round(p.lng * 12500)}`;
        if (!bMap.has(bk)) bMap.set(bk, []);
        bMap.get(bk).push(p);
      });
      bMap.forEach((grp, bk) => {
        const cnt = grp.length;
        const isOffice = cnt >= 10;
        grp.forEach((p) => {
          p.clusterKey = bk;
          p.clusterCount = cnt;
          p.isOfficeCluster = isOffice;
        });
      });
      return points;
    }

    function loadOaNearbyFromCache() {
      try {
        const cached = JSON.parse(localStorage.getItem(OA_NEARBY_CACHE_KEY) || 'null');
        if (cached && Array.isArray(cached.points) && cached.points.length > 0) {
          oaNearbySpatialPoints = tagOaNearbyClusters(cached.points.filter((p) => p && oaIsValidLatLng(p.lat, p.lng)));
          return oaNearbySpatialPoints.length;
        }
      } catch (_) {}
      return 0;
    }

    let oaNearbyLastAttemptMs = 0;

    async function fetchCloneNearbySpatialData(force = false) {
      if (oaNearbyFetching && !force) return oaNearbySpatialPoints;
      const roomForNearby = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
      if (isCloneApiPausedForRoom(roomForNearby, force)) {
        if (oaNearbySpatialPoints.length === 0) loadOaNearbyFromCache();
        renderCloneNearbyRadar();
        return oaNearbySpatialPoints;
      }
      if (!force && oaNearbySpatialPoints.length > 0 && (Date.now() - oaNearbyLastFetchMs) < 60000) {
        return oaNearbySpatialPoints;
      }
      if (!force && oaNearbyLastAttemptMs > 0 && (Date.now() - oaNearbyLastAttemptMs) < 30000) {
        return oaNearbySpatialPoints;
      }
      if (oaNearbySpatialPoints.length === 0) loadOaNearbyFromCache();
      if (navigator.onLine === false) {
        renderCloneNearbyRadar();
        return oaNearbySpatialPoints;
      }
      oaNearbyFetching = true;
      oaNearbyLastAttemptMs = Date.now();
      try {
        const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
        const [appsRes, housesRes] = await Promise.all([
          apiFetchJson(`/api/applications?room=${encodeURIComponent(room)}&status=all&page=1&limit=500&lite=1`, { timeoutMs: 12000 }).catch(() => ({ ok: false })),
          apiFetchJson(`/api/houses?t=${Date.now()}`, { timeoutMs: 12000 }).catch(() => ({ ok: false }))
        ]);
        const appsArr = (appsRes.ok && Array.isArray(appsRes.json?.applications)) ? appsRes.json.applications : [];
        const housesArr = (housesRes.ok && Array.isArray(housesRes.json?.houses)) ? housesRes.json.houses : [];
        const cardsArr = (housesRes.ok && Array.isArray(housesRes.json?.cards)) ? housesRes.json.cards : [];

        // Build lookup of houses by nid / docId to enrich apps that lack direct lat/lng
        const houseLookup = new Map();
        [...cardsArr, ...housesArr].forEach((h) => {
          if (!h) return;
          const nid = oaNormNid(h.nid_number || (String(h.docId || '').startsWith('nid_') ? String(h.docId).slice(4) : h.docId));
          if (h.docId) houseLookup.set(String(h.docId), h);
          if (h.family_id) houseLookup.set(String(h.family_id), h);
          if (nid) houseLookup.set(`nid_${nid}`, h);
        });

        const byKey = new Map();
        const nidToKey = new Map();

        for (const a of appsArr) {
          if (!a) continue;
          const cleanNid = oaNormNid(a.canonicalDocNumber);
          const matchedH = (a.govFamilyId && houseLookup.get(String(a.govFamilyId)))
            || (cleanNid && houseLookup.get(`nid_${cleanNid}`))
            || (a.appId && houseLookup.get(String(a.appId)))
            || null;
          const srcCoord = oaIsValidLatLng(a.lat, a.lng)
            ? a
            : (matchedH && oaIsValidLatLng(matchedH.lat, matchedH.lng) ? matchedH : null);
          if (!srcCoord) continue;
          const key = cleanNid ? `nid_${cleanNid}` : (a.appId || a.govFamilyId || '');
          if (!key) continue;
          const lat = Number(srcCoord.lat);
          const lng = Number(srcCoord.lng);
          const rec = {
            key,
            appId: String(a.appId || ''),
            docId: String(a.govFamilyId || (cleanNid ? `nid_${cleanNid}` : a.appId || '')),
            govFamilyId: String(a.govFamilyId || '').trim(),
            nid: cleanNid || String(a.canonicalDocNumber || '').trim(),
            name: String(a.applicantNameBn || a.applicantNameEn || a.canonicalDocNumber || 'নামবিহীন').trim(),
            mobile: String(a.mobileNumber || matchedH?.contactPhone || matchedH?.mobile_number || '').trim(),
            village: String(a.village || matchedH?.village || '').trim(),
            ward: String(a.ward || '').trim(),
            lat,
            lng,
            accuracy: Number(srcCoord.accuracy || 15),
            plusCode: String(srcCoord.plusCode || srcCoord.plus_code || '').trim() || encodePlusCode(lat, lng),
            queueStatus: String(a.queueStatus || 'queued'),
            surveyStatus: a.queueStatus === 'submitted' ? 'COMPLETED' : (a.queueStatus === 'needs_fix' ? 'INCOMPLETE_ACTIONABLE' : 'IN_PROGRESS'),
            collectorName: String(a.collectorName || '').trim(),
            readinessPct: Number(a.readinessPct || 0),
            fixNote: String(a.fixNote || '').trim(),
            notes: String(matchedH?.notes || '').trim(),
            issues: Array.isArray(matchedH?.issues) ? matchedH.issues : [],
            updatedAtMs: Number(a.updatedAtMs || 0)
          };
          byKey.set(key, rec);
          if (cleanNid) nidToKey.set(cleanNid, key);
        }

        [...cardsArr, ...housesArr].forEach((h) => {
          if (!h || !oaIsValidLatLng(h.lat, h.lng)) return;
          const cleanNid = oaNormNid(h.nid_number || (String(h.docId || '').startsWith('nid_') ? String(h.docId).slice(4) : h.docId));
          const existingKey = (cleanNid && nidToKey.get(cleanNid))
            || (h.docId && byKey.has(String(h.docId)) ? String(h.docId) : '')
            || (h.family_id && byKey.has(String(h.family_id)) ? String(h.family_id) : '');
          if (existingKey && byKey.has(existingKey)) {
            const cur = byKey.get(existingKey);
            const hMs = Date.parse(h.updated_at || '') || 0;
            if (hMs > cur.updatedAtMs) {
              cur.lat = Number(h.lat);
              cur.lng = Number(h.lng);
              cur.accuracy = Number(h.accuracy || cur.accuracy || 15);
              cur.plusCode = String(h.plusCode || h.plus_code || '').trim() || encodePlusCode(h.lat, h.lng);
            }
            if (!cur.notes && h.notes) cur.notes = String(h.notes).trim();
            if (!cur.village && h.village) cur.village = String(h.village).trim();
            return;
          }
          const key = cleanNid ? `nid_${cleanNid}` : String(h.docId || `house_${byKey.size}`);
          const lat = Number(h.lat);
          const lng = Number(h.lng);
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
            lat,
            lng,
            accuracy: Number(h.accuracy || 15),
            plusCode: String(h.plusCode || h.plus_code || '').trim() || encodePlusCode(lat, lng),
            queueStatus: '',
            surveyStatus: String(h.survey_status || 'INCOMPLETE_ACTIONABLE'),
            collectorName: String(h.surveyor_name || '').trim(),
            readinessPct: Number(h.summary_readiness_pct || 0),
            fixNote: '',
            notes: String(h.notes || '').trim(),
            issues: Array.isArray(h.issues) ? h.issues : [],
            updatedAtMs: Date.parse(h.updated_at || '') || 0
          };
          byKey.set(key, rec);
          if (cleanNid) nidToKey.set(cleanNid, key);
        });

        const merged = tagOaNearbyClusters(Array.from(byKey.values()));
        if (merged.length > 0) {
          oaNearbySpatialPoints = merged;
          oaNearbyLastFetchMs = Date.now();
          try {
            localStorage.setItem(OA_NEARBY_CACHE_KEY, JSON.stringify({
              savedAt: oaNearbyLastFetchMs,
              points: merged.slice(0, 1200)
            }));
          } catch (_) {}
        }
      } catch (_) {}
      finally {
        oaNearbyFetching = false;
        renderCloneNearbyRadar();
      }
      return oaNearbySpatialPoints;
    }

    function syncOaNearbyButtonsUI() {
      const topBtn = $('btnToggleNearbyRadar');
      if (topBtn) topBtn.classList.toggle('tracking-on', oaNearbyIsTracking);
      const liveBtn = $('btnOaNearbyLiveToggle');
      if (liveBtn) {
        liveBtn.className = `oa-btn ${oaNearbyIsTracking ? 'oa-btn-warn' : 'oa-btn-primary'} oa-btn-sm`;
        liveBtn.textContent = oaNearbyIsTracking ? '⏹️ লাইভ বন্ধ' : '📡 লাইভ চালু';
      }
    }

    async function acquireOaNearbyWakeLock() {
      try {
        if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && !oaNearbyWakeLock && !document.hidden) {
          oaNearbyWakeLock = await navigator.wakeLock.request('screen');
          oaNearbyWakeLock.addEventListener?.('release', () => { oaNearbyWakeLock = null; });
        }
      } catch (_) {}
    }

    function releaseOaNearbyWakeLock() {
      if (oaNearbyWakeLock) {
        try { oaNearbyWakeLock.release(); } catch (_) {}
        oaNearbyWakeLock = null;
      }
    }

    function stopCloneNearbyLiveWatch() {
      if (oaNearbyWatchId !== null) {
        try { navigator.geolocation.clearWatch(oaNearbyWatchId); } catch (_) {}
        oaNearbyWatchId = null;
      }
      oaNearbyIsTracking = false;
      releaseOaNearbyWakeLock();
      syncOaNearbyButtonsUI();
    }

    function startCloneNearbyLiveWatch() {
      if (!navigator.geolocation) {
        showOaToast('⚠️ এই ব্রাউজারে লাইভ GPS সাপোর্ট নেই', 'warn');
        return false;
      }
      if (oaNearbyWatchId !== null) return true;
      oaNearbyIsTracking = true;
      syncOaNearbyButtonsUI();
      acquireOaNearbyWakeLock();
      fetchCloneNearbySpatialData(false);
      showOaToast('📡 লাইভ কাছাকাছি রাডার চালু হয়েছে...', 'ok');

      oaNearbyWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          const sample = {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracy: Math.max(1, Math.round(pos.coords.accuracy || 15)),
            plusCode: encodePlusCode(pos.coords.latitude, pos.coords.longitude),
            timestamp: Date.now()
          };
          if (oaNearbyLivePos && sample.accuracy > 80 && oaNearbyLivePos.accuracy <= 40 && (sample.timestamp - oaNearbyLivePos.timestamp) < 45000) {
            return;
          }
          oaNearbyLivePos = sample;
          const movedM = oaNearbyLastRenderPos
            ? oaCalcDistanceMeters(oaNearbyLastRenderPos.lat, oaNearbyLastRenderPos.lng, sample.lat, sample.lng)
            : 999;
          if (movedM === null || movedM >= 4 || (Date.now() - oaNearbyLastRenderAtMs) >= 2500) {
            oaNearbyLastRenderPos = { lat: sample.lat, lng: sample.lng };
            oaNearbyLastRenderAtMs = Date.now();
            renderCloneNearbyRadar({ fromLiveWatch: true });
          }
        },
        (err) => {
          if (err?.code === 1) {
            stopCloneNearbyLiveWatch();
            showOaToast('⚠️ লোকেশন পারমিশন বন্ধ — ব্রাউজার সেটিংস থেকে Allow দিন', 'err');
          }
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 2000 }
      );
      return true;
    }

    function locateCloneNearbyOnce() {
      if (!navigator.geolocation) {
        showOaToast('⚠️ এই ব্রাউজারে GPS নেই', 'warn');
        return;
      }
      fetchCloneNearbySpatialData(false);
      const pill = $('oaNearbyGpsPill');
      if (pill) pill.textContent = '🎯 GPS লক হচ্ছে...';
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          oaNearbyLivePos = {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracy: Math.max(1, Math.round(pos.coords.accuracy || 15)),
            plusCode: encodePlusCode(pos.coords.latitude, pos.coords.longitude),
            timestamp: Date.now()
          };
          oaNearbyLastRenderPos = { lat: oaNearbyLivePos.lat, lng: oaNearbyLivePos.lng };
          oaNearbyLastRenderAtMs = Date.now();
          renderCloneNearbyRadar();
          showOaToast(`✅ অবস্থান লক (±${oaNearbyLivePos.accuracy}m • ${oaNearbyLivePos.plusCode})`, 'ok');
        },
        (err) => {
          showOaToast(err?.code === 1 ? '⚠️ লোকেশন পারমিশন দেওয়া হয়নি' : '⚠️ GPS সিগন্যাল পাওয়া যায়নি', 'warn');
          renderCloneNearbyRadar();
        },
        { enableHighAccuracy: true, timeout: 9000, maximumAge: 5000 }
      );
    }

    function buildOaNearbyCardHtml(rec, isAtHouse = false) {
      const st = oaClassifyNearbyStatus(rec);
      const distStr = oaFormatDistBn(rec.distM);
      const dirStr = rec.bearing ? `${rec.bearing.labelBn} ${rec.bearing.arrow}` : '';
      const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(rec.lat)},${encodeURIComponent(rec.lng)}`;
      const notes = [rec.fixNote ? `⚠️ ${rec.fixNote}` : '', rec.notes ? `📝 ${rec.notes}` : ''].filter(Boolean).join(' • ');
      return `
        <div class="oa-nearby-card ${st.cardCls}">
          <div class="oa-nearby-card-top">
            <span class="oa-nearby-card-name">👩 ${escapeHtml(rec.name)}</span>
            <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
              <span class="oa-nearby-dist ${isAtHouse ? 'at-house' : ''}">${isAtHouse ? '🏠 এই বাড়িতে' : '📏'} ${escapeHtml(distStr)}${dirStr ? ` • ${escapeHtml(dirStr)}` : ''}</span>
              <span class="oa-nearby-st-pill ${st.pillCls}">${escapeHtml(st.label)}</span>
            </div>
          </div>
          <div class="oa-nearby-meta">
            ${rec.govFamilyId ? `<span>🆔 Gov: <code>${escapeHtml(rec.govFamilyId)}</code></span>` : ''}
            ${rec.nid ? `<span>🪪 NID: <code>${escapeHtml(rec.nid)}</code></span>` : ''}
            ${rec.mobile ? `<span>📱 <a href="tel:${escapeHtml(rec.mobile)}">${escapeHtml(rec.mobile)}</a></span>` : ''}
            ${rec.village ? `<span>🏠 ${escapeHtml([rec.village, rec.ward].filter(Boolean).join(', '))}</span>` : ''}
            ${rec.collectorName ? `<span>👤 ${escapeHtml(rec.collectorName)}</span>` : ''}
          </div>
          ${notes ? `<div class="oa-nearby-note">${escapeHtml(notes)}</div>` : ''}
          <div class="oa-nearby-actions">
            ${rec.appId ? `<button type="button" class="oa-btn oa-btn-primary oa-btn-sm" data-oa-nearby-open-app="${escapeHtml(rec.appId)}">✏️ ফর্মে খুলুন</button>` : ''}
            <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-oa-nearby-focus-map="${escapeHtml(rec.key)}">🗺️ ম্যাপ</button>
            ${rec.mobile ? `<a href="tel:${escapeHtml(rec.mobile)}" class="oa-btn oa-btn-outline oa-btn-sm" style="text-decoration:none;">📞 কল</a>` : ''}
            <a href="${navUrl}" target="_blank" rel="noopener" class="oa-btn oa-btn-outline oa-btn-sm" style="text-decoration:none;">🧭 পথ</a>
            ${oaNearbyLivePos ? `<button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-oa-nearby-repin="${escapeHtml(rec.key)}" title="এই বাড়ির লোকেশন আপনার বর্তমান GPS-এ সেভ করুন">📍 GPS রিপিন</button>` : ''}
          </div>
        </div>
      `;
    }

    function renderCloneNearbyRadar(opts = {}) {
      const pill = $('oaNearbyGpsPill');
      const meta = $('oaNearbyGpsMeta');
      const atBox = $('oaNearbyAtHouseBox');
      const sumBar = $('oaNearbySummaryBar');
      const feed = $('oaNearbyFeed');
      const liveBar = $('oaLiveAtHouseBar');
      const topBadge = $('oaNearbyBadge');
      const hiddenCntEl = $('oaNearbyHiddenOfficeCnt');
      if (!pill || !sumBar || !feed) return;

      const totalOffice = oaNearbySpatialPoints.filter((p) => p.isOfficeCluster).length;
      if (hiddenCntEl) hiddenCntEl.textContent = totalOffice > 0 ? `(${toBnDigits(totalOffice)}টি)` : '';

      const pos = oaNearbyLivePos;
      if (!pos || !oaIsValidLatLng(pos.lat, pos.lng)) {
        pill.className = 'oa-nearby-gps-pill';
        pill.textContent = '📍 GPS অপেক্ষমাণ';
        if (meta) meta.textContent = `মোট ${toBnDigits(oaNearbySpatialPoints.length)}টি লোকেশন প্রস্তুত — "লাইভ চালু" বা "এখনই খুঁজুন" চাপুন`;
        if (atBox) { atBox.style.display = 'none'; atBox.innerHTML = ''; }
        if (liveBar) { liveBar.style.display = 'none'; liveBar.innerHTML = ''; }
        if (topBadge) topBadge.style.display = 'none';
        sumBar.innerHTML = `📡 মোট <b>${toBnDigits(oaNearbySpatialPoints.length)}</b>টি GPS-যুক্ত বাড়ি/আবেদন লোড আছে।`;
        feed.innerHTML = '';
        renderOaNearbyMap([], opts);
        return;
      }

      const acc = Math.max(1, Math.round(Number(pos.accuracy) || 15));
      const innerR = oaAdaptiveAtHouseRadius(acc);
      const outerR = Math.max(innerR, Number(oaNearbyRadiusMeters) || 50);
      const qCls = acc <= 15 ? 'good' : (acc <= 35 ? 'mid' : 'weak');
      const qTxt = acc <= 15 ? 'চমৎকার' : (acc <= 35 ? 'ভালো' : 'দুর্বল');
      pill.className = `oa-nearby-gps-pill ${qCls}`;
      pill.textContent = `${oaNearbyIsTracking ? '📡 লাইভ' : '🎯 লকড'} • ±${toBnDigits(acc)}মি. (${qTxt})`;
      if (meta) meta.textContent = `${pos.plusCode} • বাড়িতে: ≤${toBnDigits(innerR)}মি. | রাডার: ${toBnDigits(outerR)}মি.`;

      let hiddenOfficeNear = 0;
      let nearestOutside = null;
      const inRadius = [];
      for (const p of oaNearbySpatialPoints) {
        const distM = oaCalcDistanceMeters(pos.lat, pos.lng, p.lat, p.lng);
        if (distM === null) continue;
        const st = oaClassifyNearbyStatus(p);
        if (oaNearbyStatusFilter === 'pending' && st.bucket !== 'pending' && st.bucket !== 'house') continue;
        if (oaNearbyStatusFilter === 'submitted' && st.bucket !== 'submitted') continue;
        if (oaNearbyStatusFilter === 'issues' && st.bucket !== 'issues') continue;
        if (p.isOfficeCluster && oaNearbyHideOffice) {
          if (distM <= outerR) hiddenOfficeNear++;
          continue;
        }
        if (distM <= outerR) {
          inRadius.push({ ...p, distM, bearing: oaCalcBearingBn(pos.lat, pos.lng, p.lat, p.lng) });
        } else if (!nearestOutside || distM < nearestOutside.distM) {
          nearestOutside = { ...p, distM, bearing: oaCalcBearingBn(pos.lat, pos.lng, p.lat, p.lng) };
        }
      }
      inRadius.sort((a, b) => a.distM - b.distM);

      const atHouse = inRadius.filter((r) => r.distM <= innerR);
      const surrounding = inRadius.filter((r) => r.distM > innerR);

      if (topBadge) {
        topBadge.textContent = toBnDigits(inRadius.length);
        topBadge.style.display = inRadius.length > 0 ? 'inline-block' : 'none';
      }

      if (oaNearbyVibrate && opts.fromLiveWatch && typeof navigator.vibrate === 'function') {
        const hit = atHouse.find((r) => {
          const b = oaClassifyNearbyStatus(r).bucket;
          return (b === 'pending' || b === 'issues' || b === 'house') && !oaNearbyVibratedIds.has(r.key);
        });
        if (hit) {
          oaNearbyVibratedIds.add(hit.key);
          try { navigator.vibrate([70, 50, 70]); } catch (_) {}
        }
      }

      // Sticky mini live bar visible even when Nearby Panel is collapsed
      const panelOpen = $('oaNearbyPanel')?.style.display !== 'none';
      if (liveBar) {
        if (atHouse.length > 0 && !panelOpen) {
          const namesPreview = atHouse.slice(0, 2).map((x) => `${x.name} (${oaClassifyNearbyStatus(x).label})`).join(' • ');
          const extra = atHouse.length > 2 ? ` +আরও ${toBnDigits(atHouse.length - 2)}টি` : '';
          liveBar.style.display = 'block';
          liveBar.innerHTML = `
            <div class="oa-live-house-bar-top">
              <div>
                <strong>🏠 এখন এই বাড়িতে আছেন (≤${toBnDigits(innerR)}মি. • ${toBnDigits(atHouse.length)}টি পরিবার):</strong>
                <div style="margin-top:2px; font-size:0.76rem; color:#0f172a;">${escapeHtml(namesPreview)}${escapeHtml(extra)}</div>
              </div>
              <button type="button" class="oa-btn oa-btn-primary oa-btn-sm" id="btnOaOpenNearbyFromBar">📡 বিস্তারিত দেখুন</button>
            </div>
          `;
        } else {
          liveBar.style.display = 'none';
          liveBar.innerHTML = '';
        }
      }

      if (atBox) {
        if (atHouse.length > 0) {
          const subCnt = atHouse.filter((r) => oaClassifyNearbyStatus(r).bucket === 'submitted').length;
          atBox.style.display = 'block';
          atBox.innerHTML = `
            <div class="oa-nearby-at-house-hdr">
              <span>🏠 এখন এই বাড়িতে আছেন (≤${toBnDigits(innerR)}মি. • ${toBnDigits(atHouse.length)}টি পরিবার)</span>
              <span style="font-size:0.74rem;">✅ ${toBnDigits(subCnt)} • ⏳/⚠️ ${toBnDigits(atHouse.length - subCnt)}</span>
            </div>
            <div style="display:flex; flex-direction:column; gap:7px;">
              ${atHouse.map((r) => buildOaNearbyCardHtml(r, true)).join('')}
            </div>
          `;
        } else {
          atBox.style.display = 'none';
          atBox.innerHTML = '';
        }
      }

      const offNote = hiddenOfficeNear > 0 ? ` • 🏢 ${toBnDigits(hiddenOfficeNear)}টি অফিস পিন লুকানো` : '';
      sumBar.innerHTML = `📍 ${toBnDigits(outerR)} মিটারের মধ্যে <b>${toBnDigits(inRadius.length)}</b>টি পরিবার/আবেদন (বাড়িতে: ${toBnDigits(atHouse.length)} • আশেপাশে: ${toBnDigits(surrounding.length)})${offNote}`;
      renderOaNearbyMap(atHouse, opts);

      if (surrounding.length === 0) {
        if (atHouse.length > 0) {
          feed.innerHTML = `<div style="text-align:center; font-size:0.76rem; color:#475569; padding:8px;">✅ ${toBnDigits(innerR)}–${toBnDigits(outerR)} মি. দূরত্বে আর কোনো বাড়ি নেই।</div>`;
        } else if (nearestOutside) {
          feed.innerHTML = `
            <div style="text-align:center; font-size:0.78rem; color:#475569; padding:12px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px;">
              <div>${toBnDigits(outerR)} মিটারের মধ্যে কোনো বাড়ি পাওয়া যায়নি।</div>
              <div style="margin-top:4px; font-weight:700; color:#0f172a;">সবচেয়ে কাছে: <b>${escapeHtml(nearestOutside.name)}</b> — ${escapeHtml(oaFormatDistBn(nearestOutside.distM))} (${escapeHtml(nearestOutside.bearing.labelBn)} ${nearestOutside.bearing.arrow})</div>
              ${outerR < 200 ? `<button type="button" class="oa-btn oa-btn-primary oa-btn-sm" id="btnOaNearbyExpand" style="margin-top:7px;">📏 ব্যাসার্ধ ${toBnDigits(outerR < 100 ? 100 : 200)} মি. করুন</button>` : ''}
            </div>
          `;
        } else {
          feed.innerHTML = `<div style="text-align:center; font-size:0.78rem; color:#64748b; padding:10px;">এই ফিল্টারে কোনো GPS-যুক্ত বাড়ি পাওয়া যায়নি।</div>`;
        }
        return;
      }

      const groups = [];
      const seen = new Map();
      for (const item of surrounding) {
        const ck = item.clusterKey || item.key;
        if (!seen.has(ck)) {
          const g = { clusterKey: ck, minDist: item.distM, bearing: item.bearing, isOffice: item.isOfficeCluster, items: [] };
          seen.set(ck, g);
          groups.push(g);
        }
        seen.get(ck).items.push(item);
      }

      feed.innerHTML = groups.map((g) => {
        if (g.items.length === 1) return buildOaNearbyCardHtml(g.items[0], false);
        const vill = g.items.find((x) => x.village)?.village || '';
        const title = g.isOffice
          ? `⚠️ অফিস/একই পিন (${toBnDigits(g.items.length)}টি)`
          : `🏘️ একই বাড়ি কম্পাউন্ড (${toBnDigits(g.items.length)}টি পরিবার)`;
        return `
          <details class="oa-nearby-compound ${g.isOffice ? 'is-office' : ''}" ${!g.isOffice && g.items.length <= 4 ? 'open' : ''}>
            <summary>
              <span>${title}${vill ? ` • ${escapeHtml(vill)}` : ''}</span>
              <span class="oa-nearby-dist">📏 ${escapeHtml(oaFormatDistBn(g.minDist))} • ${escapeHtml(g.bearing.labelBn)} ${g.bearing.arrow}</span>
            </summary>
            <div class="oa-nearby-compound-body">
              ${g.items.map((r) => buildOaNearbyCardHtml(r, false)).join('')}
            </div>
          </details>
        `;
      }).join('');
    }

    async function repinOaNearbyHouseToLiveGps(recKey) {
      if (!oaNearbyLivePos || !oaIsValidLatLng(oaNearbyLivePos.lat, oaNearbyLivePos.lng)) {
        showOaToast('⚠️ আগে লাইভ GPS লক করুন', 'warn');
        return;
      }
      const rec = oaNearbySpatialPoints.find((p) => p && p.key === recKey);
      if (!rec) return;
      const plus = oaNearbyLivePos.plusCode || encodePlusCode(oaNearbyLivePos.lat, oaNearbyLivePos.lng);
      const okConfirm = confirm(
        `📍 "${rec.name}"-এর লোকেশন আপনার বর্তমান GPS-এ আপডেট করবেন?\n\nনতুন অবস্থান: ${oaNearbyLivePos.lat}, ${oaNearbyLivePos.lng} (±${oaNearbyLivePos.accuracy}m • ${plus})`
      );
      if (!okConfirm) return;

      const room = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
      const docId = rec.docId || rec.govFamilyId || (rec.nid ? `nid_${rec.nid}` : rec.key);
      const { ok } = await apiFetchJson('/api/houses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docId,
          room,
          emitRoom: false,
          house: {
            docId,
            family_id: rec.govFamilyId || '',
            ladyName: rec.name,
            primary_lady_name_bn: rec.name,
            nid_number: rec.nid || '',
            contactPhone: rec.mobile || '',
            mobile_number: rec.mobile || '',
            village: rec.village || '',
            notes: rec.notes || '',
            lat: oaNearbyLivePos.lat,
            lng: oaNearbyLivePos.lng,
            accuracy: oaNearbyLivePos.accuracy,
            plusCode: plus,
            room_code: room,
            surveyor_name: ($('oaCollectorName')?.value || '').trim() || 'সহকারী',
            updated_at: new Date().toISOString()
          }
        })
      }).catch(() => ({ ok: false }));

      rec.lat = oaNearbyLivePos.lat;
      rec.lng = oaNearbyLivePos.lng;
      rec.accuracy = oaNearbyLivePos.accuracy;
      rec.plusCode = plus;
      tagOaNearbyClusters(oaNearbySpatialPoints);
      renderCloneNearbyRadar();
      showOaToast(ok ? `✅ "${rec.name}"-এর GPS আপডেট হয়েছে (${plus})` : '⚠️ সার্ভার আপডেট ব্যর্থ — পরে আবার চেষ্টা করুন', ok ? 'ok' : 'warn');
    }

    openCloneNearbyRadarPanel = function (autoStartLive = false) {
      const p = $('oaNearbyPanel');
      if (!p) return;
      p.style.display = 'block';
      p.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      initOaNearbyMap();
      setTimeout(() => { try { oaLeafletMap?.invalidateSize(); } catch (_) {} }, 160);
      fetchCloneNearbySpatialData(false);
      if (autoStartLive && !oaNearbyIsTracking) {
        startCloneNearbyLiveWatch();
      } else if (!oaNearbyLivePos) {
        locateCloneNearbyOnce();
      } else {
        renderCloneNearbyRadar({ invalidate: true, centerOnUser: true });
      }
    }

    $('btnOaMapCenter')?.addEventListener('click', () => {
      oaMapAutoFollow = true;
      syncOaMapToolbarUI();
      if (oaNearbyLivePos && oaIsValidLatLng(oaNearbyLivePos.lat, oaNearbyLivePos.lng)) {
        renderOaNearbyMap([], { centerOnUser: true });
      } else {
        locateCloneNearbyOnce();
      }
    });
    $('btnOaMapAutoFollow')?.addEventListener('click', () => {
      oaMapAutoFollow = !oaMapAutoFollow;
      syncOaMapToolbarUI();
      if (oaMapAutoFollow && oaNearbyLivePos) renderOaNearbyMap([], { centerOnUser: true });
    });
    $('btnOaMapSatellite')?.addEventListener('click', toggleOaMapSatellite);
    $('btnOaMapScope')?.addEventListener('click', () => {
      oaMapOnlyInRadius = !oaMapOnlyInRadius;
      syncOaMapToolbarUI();
      renderCloneNearbyRadar();
    });

    $('btnToggleNearbyRadar')?.addEventListener('click', () => {
      const p = $('oaNearbyPanel');
      if (!p) return;
      const opening = p.style.display === 'none';
      if (opening) {
        openCloneNearbyRadarPanel(true);
      } else {
        p.style.display = 'none';
        renderCloneNearbyRadar();
      }
    });
    $('btnOaNearbyClose')?.addEventListener('click', () => {
      const p = $('oaNearbyPanel');
      if (p) p.style.display = 'none';
      renderCloneNearbyRadar();
    });
    $('btnOaNearbyLiveToggle')?.addEventListener('click', () => {
      if (oaNearbyIsTracking) {
        stopCloneNearbyLiveWatch();
        showOaToast('⏹️ লাইভ কাছাকাছি রাডার বন্ধ হয়েছে', 'info');
        renderCloneNearbyRadar();
      } else {
        startCloneNearbyLiveWatch();
      }
    });
    $('btnOaNearbyLocateNow')?.addEventListener('click', locateCloneNearbyOnce);
    $('btnOaNearbyRefresh')?.addEventListener('click', () => {
      showOaToast('🔄 সার্ভার থেকে সব লোকেশন রিফ্রেশ হচ্ছে...', 'info');
      fetchCloneNearbySpatialData(true);
    });
    document.querySelectorAll('#oaNearbyRadiusGroup [data-oa-radius]').forEach((btn) => {
      const rVal = Number(btn.getAttribute('data-oa-radius') || 50);
      btn.classList.toggle('active', rVal === oaNearbyRadiusMeters);
      btn.addEventListener('click', () => {
        oaNearbyRadiusMeters = rVal;
        try { localStorage.setItem('fc_oa_nearby_radius_m', String(rVal)); } catch (_) {}
        document.querySelectorAll('#oaNearbyRadiusGroup [data-oa-radius]').forEach((b) => b.classList.toggle('active', b === btn));
        renderCloneNearbyRadar();
      });
    });
    document.querySelectorAll('#oaNearbyStatusGroup [data-oa-nst]').forEach((btn) => {
      btn.addEventListener('click', () => {
        oaNearbyStatusFilter = btn.getAttribute('data-oa-nst') || 'all';
        document.querySelectorAll('#oaNearbyStatusGroup [data-oa-nst]').forEach((b) => b.classList.toggle('active', b === btn));
        renderCloneNearbyRadar();
      });
    });
    if ($('chkOaNearbyHideOffice')) {
      $('chkOaNearbyHideOffice').checked = oaNearbyHideOffice;
      $('chkOaNearbyHideOffice').addEventListener('change', () => {
        oaNearbyHideOffice = Boolean($('chkOaNearbyHideOffice').checked);
        try { localStorage.setItem('fc_oa_nearby_hide_office', oaNearbyHideOffice ? '1' : '0'); } catch (_) {}
        renderCloneNearbyRadar();
      });
    }
    if ($('chkOaNearbyVibrate')) {
      $('chkOaNearbyVibrate').checked = oaNearbyVibrate;
      $('chkOaNearbyVibrate').addEventListener('change', () => {
        oaNearbyVibrate = Boolean($('chkOaNearbyVibrate').checked);
        try { localStorage.setItem('fc_oa_nearby_vibrate', oaNearbyVibrate ? '1' : '0'); } catch (_) {}
      });
    }
    $('oaLiveAtHouseBar')?.addEventListener('click', (e) => {
      if (e.target.closest('#btnOaOpenNearbyFromBar')) openCloneNearbyRadarPanel(false);
    });
    $('oaNearbyPanel')?.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-oa-nearby-open-app]');
      if (openBtn) {
        const appId = openBtn.getAttribute('data-oa-nearby-open-app');
        if (appId) {
          const p = $('oaNearbyPanel');
          if (p) p.style.display = 'none';
          loadSingleApplication(appId);
        }
        return;
      }
      const focusBtn = e.target.closest('[data-oa-nearby-focus-map]');
      if (focusBtn) {
        const key = focusBtn.getAttribute('data-oa-nearby-focus-map');
        const rec = oaNearbySpatialPoints.find((p) => p && p.key === key);
        if (rec && oaLeafletMap) {
          oaMapAutoFollow = false;
          syncOaMapToolbarUI();
          oaLeafletMap.setView([rec.lat, rec.lng], 19, { animate: true });
          const mk = oaMapMarkersByKey.get(key);
          if (mk) { try { mk.openPopup(); } catch (_) {} }
          $('oaNearbyMapWrap')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
      const repinBtn = e.target.closest('[data-oa-nearby-repin]');
      if (repinBtn) {
        repinOaNearbyHouseToLiveGps(repinBtn.getAttribute('data-oa-nearby-repin'));
        return;
      }
      if (e.target.closest('#btnOaNearbyExpand')) {
        const nextR = oaNearbyRadiusMeters < 100 ? 100 : 200;
        oaNearbyRadiusMeters = nextR;
        try { localStorage.setItem('fc_oa_nearby_radius_m', String(nextR)); } catch (_) {}
        document.querySelectorAll('#oaNearbyRadiusGroup [data-oa-radius]').forEach((b) => {
          b.classList.toggle('active', Number(b.getAttribute('data-oa-radius')) === nextR);
        });
        renderCloneNearbyRadar();
      }
    });
    loadOaNearbyFromCache();
    syncOaNearbyButtonsUI();

    // Hydrate from ?edit=<appId> or saved local draft
    syncStep5MfsToStep6();
    updateStep6Labels();
    updatePermAddressVisibility();
    updateOutboxBadge();
    updateSection5Totals();
    updateStep10Total();
    ensureMainApplicantAsMember1({ syncPrimary: true });
    renderMembers();
    if (cloneBroadcastChan) {
      cloneBroadcastChan.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg || msg.senderId === CLONE_PEER_ID) return;
        const curRoom = normalizeRoomCode($('oaRoomCode')?.value || 'FC-101');
        if (msg.room && normalizeRoomCode(msg.room) !== curRoom) return;
        if (msg.type === 'apps_changed') {
          scheduleCloneQueueRefresh(50);
        }
      };
    }
    if (!isCloneApiPausedForRoom($('oaRoomCode')?.value || 'FC-101', false)) {
      refreshCloneBlockedCollectors().then(() => loadQueueList(true));
    }
    connectCloneEventStream(true);
    setInterval(() => pollCloneRoomMetaFallback(), 12000);
    setInterval(() => {
      if (cloneEventSource && cloneEventSource.readyState === 1 && (Date.now() - cloneSseLastAtMs) < 25000) return;
      loadQueueList(false);
    }, 25000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        flushScheduledDraftSave();
        if (navigator.onLine !== false && activeDraftDirty) syncCloudAutoDraftNow('auto').catch(() => {});
        if (oaNearbyIsTracking) stopCloneNearbyLiveWatch();
        disconnectCloneEventStream();
      } else {
        flushPendingCloneSurveyTimers();
        connectCloneEventStream(true);
        if (!isCloneApiPausedForRoom($('oaRoomCode')?.value || 'FC-101', false)) {
          refreshCloneBlockedCollectors().then(() => loadQueueList(true));
        }
      }
    });
    window.addEventListener('pagehide', flushScheduledDraftSave);
    checkCloneAppUpdate();

    const params = new URLSearchParams(window.location.search);
    const editId = params.get('edit');
    if (editId) {
      loadSingleApplication(editId);
    } else {
      try {
        const currentScope = getCloneDraftScope();
        activeDraftScope = currentScope;
        const pointerKey = getCloneDraftPointerKey(currentScope);
        let sessionId = localStorage.getItem(pointerKey) || '';
        let savedDraft = null;
        if (sessionId) {
          savedDraft = JSON.parse(localStorage.getItem(getCloneDraftStorageKey(currentScope, sessionId)) || 'null');
        }
        if (!savedDraft) {
          const legacyDraft = JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) || 'null');
          if (legacyDraft?.payload) {
            const legacyScope = getCloneDraftScope(
              legacyDraft.room_code || legacyDraft.roomCode || currentScope.roomCode,
              legacyDraft.collector_name || legacyDraft.collectorName || currentScope.collectorName
            );
            if (encodeCloneDraftScope(legacyScope) === encodeCloneDraftScope(currentScope)) {
              activeDraftSessionId = legacyDraft.draft_session_id || makeCloneSessionId('oa');
              savedDraft = { ...legacyDraft, draft_session_id: activeDraftSessionId };
              if (persistDraftSafe(savedDraft)) localStorage.removeItem(STORAGE_KEYS.draft);
              sessionId = activeDraftSessionId;
            }
          }
        }
        if (savedDraft && savedDraft.payload && !savedDraft.app_id && !hasMeaningfulFormWork(savedDraft)) {
          if (sessionId) clearCloneDraftStorage(currentScope, sessionId, true);
          savedDraft = null;
          sessionId = '';
          activeDraftSessionId = '';
        }
        if (sessionId) {
          activeDraftSessionId = sessionId;
          activateCloneSurveyTimer(currentScope, sessionId);
        }
        const hydrateDraft = (draftObj) => {
          if (!draftObj || !draftObj.payload) return;
          const s4Old = draftObj.payload.step4 || {};
          if (!draftObj.app_id && !draftObj.canonical_doc_number && (s4Old.union === 'কসবামাজাইল' || s4Old.ward === '০৩')) {
            draftObj.payload.step4 = {
              ...SAJIB_DEFAULT_ADDRESS,
              permSame: true,
              permDivision: SAJIB_DEFAULT_ADDRESS.division,
              permDistrict: SAJIB_DEFAULT_ADDRESS.district,
              permAreaType: SAJIB_DEFAULT_ADDRESS.areaType,
              permUpazila: SAJIB_DEFAULT_ADDRESS.upazila,
              permSubLocation: SAJIB_DEFAULT_ADDRESS.subLocation,
              permUnion: SAJIB_DEFAULT_ADDRESS.union,
              permWard: SAJIB_DEFAULT_ADDRESS.ward,
              permPostcode: SAJIB_DEFAULT_ADDRESS.postcode,
              permVillage: SAJIB_DEFAULT_ADDRESS.village
            };
          }
          applyApplicationToForm(draftObj, draftObj.media || null, { isBootHydration: true });
        };
        const hasLocalMedia = Boolean(savedDraft?.media && Object.values(savedDraft.media).some(Boolean));
        if (savedDraft && savedDraft.payload) {
          hydrateDraft(savedDraft);
        }
        renderStartDraftCard();
        syncActionButtonsForActiveApp();
        if ((!savedDraft || !hasLocalMedia) && typeof loadDraftIdb === 'function') {
          loadDraftIdb(currentScope, sessionId || savedDraft?.draft_session_id || '').then((idbDraft) => {
            if (!idbDraft || !idbDraft.payload) return;
            if (hasUnsavedFormEdits || document.querySelector('.oa-wrap')?.getAttribute('data-wizard-view') !== 'start') return;
            if (!savedDraft) {
              if (!idbDraft.app_id && !hasMeaningfulFormWork(idbDraft)) return;
              hydrateDraft(idbDraft);
            } else if (!hasLocalMedia && idbDraft.media && Object.values(idbDraft.media).some(Boolean)) {
              const curDoc = $('s1DocNumber')?.value || '';
              if (!curDoc || !idbDraft.canonical_doc_number || curDoc === idbDraft.canonical_doc_number) {
                activeMedia = {
                  photoData: idbDraft.media.photoData || activeMedia.photoData || '',
                  signatureData: idbDraft.media.signatureData || activeMedia.signatureData || '',
                  houseData: idbDraft.media.houseData || activeMedia.houseData || '',
                  nidFrontData: idbDraft.media.nidFrontData || activeMedia.nidFrontData || ''
                };
                updatePhotoPreviews();
                updateReadinessAndCollect();
              }
            }
          }).catch((error) => {
            updateDraftSaveStatus('error', `IndexedDB ড্রাফট পড়া যায়নি: ${error.message}`);
          });
        }
      } catch (error) {
        updateDraftSaveStatus('error', `ড্রাফট পুনরুদ্ধার করা যায়নি: ${error.message}`);
      }
    }
    flushPendingCloneSurveyTimers();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
