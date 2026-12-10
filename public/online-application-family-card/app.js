(function () {
  'use strict';

  const API_ORIGIN = window.location.origin;
  const EDGE_API_FALLBACK = 'https://familycard-10n.pages.dev';
  const FIRESTORE_APPS_BASE = 'https://firestore.googleapis.com/v1/projects/rajbari-city-app-16601/databases/(default)/documents/survey_applications';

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

  const STORAGE_KEYS = {
    collector: 'fc_oa_collector_name',
    room: 'fc_room_code',
    draft: 'fc_oa_active_draft_v1',
    outbox: 'fc_oa_offline_outbox_v1',
    geminiKey: 'fc_gemini_api_key',
    deepseekKey: 'fc_deepseek_api_key',
    aiProvider: 'fc_ai_provider',
    geminiModel: 'fc_gemini_model',
    collectorToken: 'fc_collector_token',
    customDefaults: 'fc_oa_custom_defaults_v1'
  };

  let activeAppId = '';
  let activeMedia = { photoData: '', signatureData: '', houseData: '', nidFrontData: '' };
  let pendingOcrReviewGate = false;
  let membersList = [];
  let activeGps = null;
  let camStream = null;
  let camTarget = 'applicant';
  let activeQueueFilter = 'all';
  let queueItemsCache = [];
  let dupCheckTimer = null;
  let draftSaveTimer = null;
  let customizedStepsSet = new Set();

  const $ = (id) => document.getElementById(id);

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
    const enMonths = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
    let em = s.match(/(?:^|\s)(\d{1,2})[\s\-,.]+([A-Za-z]{3,})\.?[\s\-,.]+(\d{4})(?:\b|$)/i);
    if (em) {
      const mm = enMonths[em[2].toLowerCase().slice(0, 3)];
      if (mm) return `${em[3]}-${mm}-${em[1].padStart(2, '0')}`;
    }
    em = s.match(/(?:^|\s)([A-Za-z]{3,})\.?[\s\-,.]+(\d{1,2})[\s\-,.]+(\d{4})(?:\b|$)/i);
    if (em) {
      const mm = enMonths[em[1].toLowerCase().slice(0, 3)];
      if (mm) return `${em[3]}-${mm}-${em[2].padStart(2, '0')}`;
    }
    const bnMonths = [
      ['জানু', '01'], ['ফেব', '02'], ['মার', '03'], ['এপ্রি', '04'],
      ['মে', '05'], ['জুন', '06'], ['জুল', '07'], ['আগ', '08'],
      ['সেপ', '09'], ['অক্ট', '10'], ['অক', '10'], ['নভ', '11'], ['ডিস', '12']
    ];
    const bm = s.match(/(?:^|\s)(\d{1,2})[\s\-,/.]+([\u0980-\u09FF]+)[\s\-,/.]+(\d{4})(?:\b|$)/);
    if (bm) {
      const hit = bnMonths.find(([pfx]) => bm[2].startsWith(pfx));
      if (hit) return `${bm[3]}-${hit[1]}-${bm[1].padStart(2, '0')}`;
    }
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return s;
  }

  function canonicalizeDocNumber(rawNum, dob, docType = 'nid') {
    let digits = normalizeDigits(rawNum || '').replace(/[^0-9]/g, '');
    if (!digits) return '';
    if (docType !== 'birth_certificate' && digits.length === 13) {
      const stdDob = standardizeDate(dob || '');
      const ym = stdDob.match(/^(\d{4})-/) || stdDob.match(/(\d{4})$/);
      if (ym && !digits.startsWith(ym[1])) {
        digits = ym[1] + digits;
      }
    }
    return digits.slice(0, 20);
  }

  function normalizeMobile(raw) {
    let d = normalizeDigits(raw || '').replace(/[^0-9]/g, '');
    if (d.length === 13 && d.startsWith('8801')) d = d.slice(2);
    else if (d.length === 10 && /^1[3-9]\d{8}$/.test(d)) d = '0' + d;
    return d.slice(0, 11);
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
    if (village) parts.push(`${village}${ward ? ` (ওয়ার্ড ${ward})` : ''}`);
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
    const raw = normalizeBn(bnText || '');
    if (!raw) return '';
    if (!/[\u0980-\u09FF]/.test(raw)) return raw.toUpperCase();
    const map = {
      'মোঃ': 'MD.', 'মো:': 'MD.', 'মো.': 'MD.', 'মোং': 'MD.',
      'মোছাঃ': 'MST.', 'মোছা:': 'MST.', 'মোছা.': 'MST.', 'মোছাং': 'MST.',
      'মোসাঃ': 'MOSA.', 'মোসা:': 'MOSA.', 'মোসা.': 'MOSA.', 'মোসাং': 'MOSA.',
      'আঃ': 'ABDUL', 'আ:': 'ABDUL', 'আ.': 'ABDUL', 'মৃত': 'LATE', 'শ্রী': 'SRI', 'শ্রীমতী': 'SRIMOTI',
      'আব্দুল': 'ABDUL', 'আবদুল': 'ABDUL', 'রহমান': 'RAHMAN', 'ইসলাম': 'ISLAM', 'খাতুন': 'KHATUN',
      'বেগম': 'BEGUM', 'আক্তার': 'AKTER', 'আখতার': 'AKHTAR', 'হোসেন': 'HOSSAIN', 'আহমেদ': 'AHMED',
      'আলী': 'ALI', 'শেখ': 'SHEIKH', 'মিয়া': 'MIA', 'মিয়া': 'MIA', 'বিবি': 'BIBI', 'হক': 'HAQUE',
      'খান': 'KHAN', 'উদ্দিন': 'UDDIN', 'উদ্দীন': 'UDDIN', 'হাসান': 'HASAN', 'রহিম': 'RAHIM', 'করিম': 'KARIM',
      'অ': 'O', 'আ': 'A', 'ই': 'I', 'ঈ': 'I', 'উ': 'U', 'ঊ': 'U', 'এ': 'E', 'ঐ': 'OI', 'ও': 'O', 'ঔ': 'OU',
      'ক': 'K', 'খ': 'KH', 'গ': 'G', 'ঘ': 'GH', 'ঙ': 'NG', 'চ': 'CH', 'ছ': 'CHH', 'জ': 'J', 'ঝ': 'JH',
      'ট': 'T', 'ঠ': 'TH', 'ড': 'D', 'ঢ': 'DH', 'ণ': 'N', 'ত': 'T', 'থ': 'TH', 'দ': 'D', 'ধ': 'DH', 'ন': 'N',
      'প': 'P', 'ফ': 'F', 'ব': 'B', 'ভ': 'BH', 'ম': 'M', 'য': 'J', 'র': 'R', 'ল': 'L', 'শ': 'SH', 'ষ': 'SH', 'স': 'S', 'হ': 'H',
      'ড়': 'R', 'ঢ়': 'RH', 'য়': 'Y', 'ৎ': 'T', 'ং': 'NG', 'ঃ': 'H', 'ঁ': '',
      'া': 'A', 'ি': 'I', 'ী': 'I', 'ু': 'U', 'ূ': 'U', 'ে': 'E', 'ৈ': 'OI', 'ো': 'O', 'ৌ': 'OU', '্': ''
    };
    return raw.split(/\s+/).map((w) => {
      if (map[w]) return map[w];
      let out = '';
      for (const ch of w) out += map[ch] !== undefined ? map[ch] : ch;
      return out.toUpperCase();
    }).join(' ').replace(/\s+/g, ' ').trim();
  }

  async function apiFetchJson(pathAndQuery, options = {}) {
    const urls = [`${API_ORIGIN}${pathAndQuery}`];
    if (API_ORIGIN !== EDGE_API_FALLBACK) urls.push(`${EDGE_API_FALLBACK}${pathAndQuery}`);
    const timeoutMs = Number(options.timeoutMs || (String(pathAndQuery).includes('ocr') ? 45000 : 18000));
    let lastErr = null;
    for (const u of urls) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      try {
        const res = await fetch(u, { cache: 'no-store', ...options, ...(ctrl ? { signal: ctrl.signal } : {}) });
        if (timer) clearTimeout(timer);
        const json = await res.json().catch(() => null);
        if (json && res.status !== 404) return { ok: res.ok, status: res.status, json };
      } catch (e) {
        if (timer) clearTimeout(timer);
        lastErr = e && e.name === 'AbortError' ? new Error('নেটওয়ার্ক টাইমআউট হয়েছে') : e;
      }
    }
    throw lastErr || new Error('সার্ভারের সাথে সংযোগ হয়নি');
  }

  function hydrateDevicePairingFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const qRoom = params.get('room');
      const qCollector = params.get('collector');
      const qEntryUser = params.get('entryUser');
      const qToken = params.get('token');
      if (qRoom) localStorage.setItem(STORAGE_KEYS.room, qRoom.trim().toUpperCase());
      if (qCollector) localStorage.setItem(STORAGE_KEYS.collector, qCollector.trim());
      if (qEntryUser) localStorage.setItem('fc_oa_entry_user', qEntryUser.trim());
      if (qToken) localStorage.setItem(STORAGE_KEYS.collectorToken, qToken.trim());

      const rawHash = String(window.location.hash || '').replace(/^#/, '');
      if (rawHash) {
        const hParams = new URLSearchParams(rawHash);
        const gkey = hParams.get('gkey');
        const dkey = hParams.get('dkey');
        const prov = hParams.get('provider');
        const gmodel = hParams.get('gmodel');
        const htoken = hParams.get('token');
        let changed = false;
        if (gkey) { localStorage.setItem(STORAGE_KEYS.geminiKey, gkey.trim()); changed = true; }
        if (dkey) { localStorage.setItem(STORAGE_KEYS.deepseekKey, dkey.trim()); changed = true; }
        if (prov) { localStorage.setItem(STORAGE_KEYS.aiProvider, prov.trim()); changed = true; }
        if (gmodel) { localStorage.setItem(STORAGE_KEYS.geminiModel, gmodel.trim()); changed = true; }
        if (htoken) { localStorage.setItem(STORAGE_KEYS.collectorToken, htoken.trim()); changed = true; }
        if (changed && window.history?.replaceState) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
      }
    } catch (_) {}
  }

  function buildDevicePairingUrl(opts = {}) {
    const origin = (window.location.origin && window.location.origin.startsWith('http'))
      ? window.location.origin
      : EDGE_API_FALLBACK;
    const base = `${origin}/online-application-family-card/`;
    const q = new URLSearchParams();
    const room = (opts.room || $('oaRoomCode')?.value || 'FC-101').trim().toUpperCase();
    const collector = (opts.collectorName !== undefined ? opts.collectorName : ($('oaAssistantInviteName')?.value || $('oaCollectorName')?.value || '')).trim();
    const token = (opts.token !== undefined ? opts.token : ($('oaCollectorToken')?.value || localStorage.getItem(STORAGE_KEYS.collectorToken) || '')).trim();
    const shareKeys = opts.shareKeys !== undefined
      ? Boolean(opts.shareKeys)
      : ($('oaShareApiKeysInLink') ? Boolean($('oaShareApiKeysInLink').checked) : true);
    if (room) q.set('room', room);
    if (collector) q.set('collector', collector);
    const h = new URLSearchParams();
    if (token) h.set('token', token);
    if (shareKeys) {
      const gKey = localStorage.getItem(STORAGE_KEYS.geminiKey) || '';
      const dKey = localStorage.getItem(STORAGE_KEYS.deepseekKey) || '';
      const prov = localStorage.getItem(STORAGE_KEYS.aiProvider) || '';
      if (gKey) h.set('gkey', gKey);
      if (dKey) h.set('dkey', dKey);
      if (prov) h.set('provider', prov);
    }
    const hashStr = h.toString();
    return `${base}?${q.toString()}${hashStr ? `#${hashStr}` : ''}`;
  }

  function makeCompactNidRef(dataUrl) {
    if (!dataUrl || !String(dataUrl).startsWith('data:image/')) return Promise.resolve('');
    return new Promise((resolve) => {
      const img = new Image();
      img.onerror = () => resolve('');
      img.onload = () => {
        try {
          const maxEdge = 900;
          const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement('canvas');
          cv.width = w;
          cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, w, h);
          for (const q of [0.74, 0.58, 0.45]) {
            const out = cv.toDataURL('image/jpeg', q);
            const bytes = Math.ceil((out.split(',')[1] || '').length * 0.75);
            if (bytes <= 170 * 1024 || q === 0.45) return resolve(out);
          }
          resolve('');
        } catch (_) { resolve(''); }
      };
      img.src = dataUrl;
    });
  }

  function focusFieldAndExpandStep(el) {
    if (!el) return;
    const card = el.closest?.('.oa-step-card');
    if (card) card.classList.remove('collapsed');
    el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    setTimeout(() => { try { el.focus(); } catch (_) {} }, 120);
  }

  function scheduleDraftSaveAndReadiness() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      try {
        const body = collectFormPayload();
        localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify(body));
      } catch (_) {}
    }, 260);
  }

  function updateReadinessAndCollect() {
    try {
      const body = collectFormPayload();
      localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify(body));
      return body;
    } catch (_) {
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

  // Accordion & Step Jump Navigation
  function initStepNavigation() {
    document.querySelectorAll('.oa-step-card .oa-step-hdr').forEach((hdr) => {
      hdr.addEventListener('click', () => {
        const card = hdr.closest('.oa-step-card');
        if (card) card.classList.toggle('collapsed');
      });
    });
    document.querySelectorAll('#oaStepPills [data-jump-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const step = btn.getAttribute('data-jump-step');
        document.querySelectorAll('#oaStepPills .oa-step-pill').forEach((b) => b.classList.toggle('active', b === btn));
        const card = document.querySelector(`.oa-step-card[data-step="${step}"]`);
        if (card) {
          card.classList.remove('collapsed');
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  function updateCanonicalDocPreview() {
    const docType = $('s1DocType').value;
    const rawNum = $('s1DocNumber').value;
    const dob = $('s1Dob').value;
    const canon = canonicalizeDocNumber(rawNum, dob, docType);
    const prev = $('s1CanonicalPreview');
    if (!prev) return;
    if (!canon) {
      prev.textContent = '';
    } else if (normalizeDigits(rawNum).replace(/[^0-9]/g, '').length === 13 && canon.length === 17) {
      prev.textContent = `✅ ১৭-ডিজিট কনভার্টেড: ${canon}`;
    } else {
      prev.textContent = `নম্বর (${canon.length} সংখ্যা): ${canon}`;
    }
  }

  function updateSpouseVisibility() {
    const m = $('s2Marital').value;
    const row = $('s2SpouseRow');
    if (row) row.style.display = (m === 'অবিবাহিত') ? 'none' : 'grid';
    syncSmartStep8Marital();
  }

  function syncSmartStep8Marital() {
    const m = $('s2Marital')?.value || '';
    const spEdu = $('s8SpouseEdu');
    if (!spEdu || spEdu.dataset.userEdited === 'true') return;
    if (/বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(m)) {
      spEdu.value = 'স্বামী নেই/ প্রযোজ্য নয়';
    } else if (m === 'বিবাহিত' && spEdu.value === 'স্বামী নেই/ প্রযোজ্য নয়') {
      spEdu.value = 'নিরক্ষর';
    }
    updateStep8Badge();
  }

  function syncSmartStep8Children() {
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
    if (known > 0 && membersList.length > 0) {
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
      dst.readOnly = same;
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
    if ($('s4Division')) $('s4Division').value = addr.division;
    if ($('s4District')) $('s4District').value = addr.district;
    if ($('s4AreaType')) $('s4AreaType').value = addr.areaType;
    if ($('s4Upazila')) $('s4Upazila').value = addr.upazila;
    if ($('s4SubLocation')) $('s4SubLocation').value = addr.subLocation;
    if ($('s4Union')) $('s4Union').value = addr.union;
    if ($('s4Ward')) $('s4Ward').value = addr.ward;
    if ($('s4Postcode')) $('s4Postcode').value = addr.postcode;
    if ($('s4Village')) $('s4Village').value = addr.village;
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
  }

  function syncStep5MfsToStep6() {
    const accType = $('s6AccountType')?.value || '';
    const isBank = accType === 'ব্যাংক অ্যাকাউন্ট' || accType === 'ব্যাংক হিসাব';
    if (isBank || !$('s6BankName')) return;
    const s5Mfs = $('s5Mfs')?.value || '';
    if (s5Mfs && !['না', 'নেই', 'প্রযোজ্য নয়'].includes(s5Mfs) && $('s6BankName').dataset.userEdited !== 'true') {
      $('s6BankName').value = s5Mfs;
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
    if (abroad > 0) $('s8Remittance').value = 'হ্যাঁ';
    else if ($('s8Remittance').value === 'হ্যাঁ' && abroad === 0) $('s8Remittance').value = 'না';
    if ($('s8Rooms') && $('s8Rooms').dataset.userEdited !== 'true' && total > 0) {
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
    const laborVal = normalizeBn(String($('s8Labor')?.value || ''));
    const isAgriLabor = /^হ্যাঁ?$/.test(laborVal) || (laborVal.includes('কৃষি') && !laborVal.includes('অকৃষি'));
    const hasRemittance = /^হ্যাঁ?$/.test(normalizeBn(String($('s8Remittance')?.value || '')));

    const dist = {
      food: hasStudent ? 500 : 600,
      health: 500,
      education: hasStudent ? 300 : 0,
      housing: 0,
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

  function mapHeadEduToMemberEdu(headEdu) {
    const v = String(headEdu || '').trim();
    if (!v || v === 'নিরক্ষর' || v === 'কোনো প্রাতিষ্ঠানিক শিক্ষা নেই') return 'অক্ষরজ্ঞানহীন';
    if (v === 'এসএসসি / সমমান') return 'মাধ্যমিক';
    if (v === 'এইচএসসি / সমমান') return 'উচ্চ মাধ্যমিক';
    if (v === 'স্নাতক / তদূর্ধ্ব') return 'স্নাতক';
    return v;
  }

  function updateS2ScannedSummary() {
    const box = $('s2ScannedSummary');
    if (!box) return;
    const nameBn = $('s2NameBn')?.value.trim() || '';
    const fatherBn = $('s2FatherBn')?.value.trim() || '';
    const motherBn = $('s2MotherBn')?.value.trim() || '';
    const spouseBn = $('s2SpouseBn')?.value.trim() || '';
    const docNum = canonicalizeDocNumber($('s1DocNumber')?.value || '', $('s1Dob')?.value || '', $('s1DocType')?.value || 'nid');
    const dob = standardizeDate($('s1Dob')?.value || '');
    const age = computeAgeFromDob(dob);
    const gender = $('s1Gender')?.value || '';
    const isOpen = $('s2AutoIdentityWrap') && !$('s2AutoIdentityWrap').classList.contains('oa-hidden-auto');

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
    const selfHeadEdu = mapHeadEduToMemberEdu($('s8HeadEdu')?.value);
    const defaultEdu = selfHeadEdu || existing.education || 'অক্ষরজ্ঞানহীন';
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
      literacy: existing.literacy || (defaultEdu === 'অক্ষরজ্ঞানহীন' ? 'কোনোটিই পারেন না' : 'পড়তে ও লিখতে পারেন'),
      education: defaultEdu,
      isStudent: existing.isStudent || (defaultEdu === 'ছাত্র/ছাত্রী' ? 'হ্যাঁ' : 'না'),
      occupation: existing.occupation || (gender === 'পুরুষ' ? 'কৃষি' : 'গৃহিণী'),
      annualIncome: existing.annualIncome ?? '0',
      govtJob: existing.govtJob || 'না',
      disability: existing.disability || 'না',
      safetyNet: existing.safetyNet || 'না',
      govCardType: existing.govCardType || '',
      socialTraining: existing.socialTraining || 'না',
      livingAbroad: existing.livingAbroad || 'না'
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
        <span>${hints.length ? hints.join(' • ') : '✅ সদস্য ১ অটো লোড — নির্ভরশীল সদস্য ২ থেকে যোগ করুন'}</span>
      `;
    }

    if (selfBoxEl) {
      selfBoxEl.innerHTML = `
        <div class="oa-self-auto-hdr">
          <div class="oa-self-auto-title">
            <span class="oa-avatar-badge oa-avatar-badge--self">১</span>
            <div>
              <strong>সদস্য ১: ${escapeHtml(selfMem.nameBn || 'মূল আবেদনকারী (ধাপ ১/২ থেকে অটো লোড)')}</strong>
              <small>${escapeHtml(selfMem.nameEn || 'AUTO-SYNCED FROM STEP 1 & 2')}</small>
            </div>
          </div>
          <span class="oa-step-badge ok">🔒 অটো লোড (নিজ)</span>
        </div>
        <div class="oa-self-auto-pills">
          <span>🪪 ID: <b>${escapeHtml(selfMem.docNum || 'বাকি')}</b></span>
          <span>🎂 জন্ম: <b>${escapeHtml(selfMem.dob || '-')}</b>${selfMem.age ? ` (${toBnDigits(selfMem.age)} বছর)` : ''}</span>
          <span>⚧ লিঙ্গ: <b>${escapeHtml(selfMem.gender || 'নারী')}</b></span>
          <span>💍 বৈবাহিক: <b>${escapeHtml(selfMem.maritalStatus || 'বিবাহিত')}</b></span>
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

    const depRelOptions = ['স্বামী', 'স্ত্রী', 'পুত্র', 'কন্যা', 'ছেলের বউ', 'শ্বাশুড়ি', 'শ্বশুর', 'পিতা', 'মাতা', 'ভাই', 'বোন', 'নাতি', 'নাতনি', 'অন্যান্য'];
    listEl.innerHTML = membersList.map((m, idx) => {
      const memNum = idx + 2;
      const isSafetyYes = m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা';
      const relOptionsHtml = depRelOptions
        .concat(m.relation && m.relation !== 'নিজে' && m.relation !== 'নিজ' && !depRelOptions.includes(m.relation) ? [m.relation] : [])
        .map((rel) => `<option value="${rel}" ${m.relation === rel ? 'selected' : ''}>${rel}</option>`).join('');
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
            <input type="text" data-m-field="nameEn" data-midx="${idx}" value="${escapeHtml(m.nameEn)}" style="text-transform:uppercase;">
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
              <option value="birth_certificate" ${m.docType === 'birth_certificate' ? 'selected' : ''}>জন্ম নিবন্ধন</option>
            </select>
          </div>
          <div class="oa-field">
            <label>NID / BRC নম্বর</label>
            <input type="text" data-m-field="docNum" data-midx="${idx}" value="${escapeHtml(m.docNum)}" inputmode="numeric">
          </div>
          <div class="oa-field">
            <label>জন্ম তারিখ</label>
            <input type="text" data-m-field="dob" data-midx="${idx}" value="${escapeHtml(m.dob)}" placeholder="DD/MM/YYYY">
          </div>
        </div>
        <div class="oa-row-3">
          <div class="oa-field">
            <label>লিঙ্গ</label>
            <select data-m-field="gender" data-midx="${idx}">
              <option value="নারী" ${m.gender === 'নারী' ? 'selected' : ''}>নারী</option>
              <option value="পুরুষ" ${m.gender === 'পুরুষ' ? 'selected' : ''}>পুরুষ</option>
              <option value="হিজড়া" ${m.gender === 'হিজড়া' ? 'selected' : ''}>হিজড়া</option>
            </select>
          </div>
          <div class="oa-field">
            <label>বয়স</label>
            <input type="number" data-m-field="age" data-midx="${idx}" value="${escapeHtml(m.age)}" min="0" max="125">
          </div>
          <div class="oa-field">
            <label>বৈবাহিক অবস্থা</label>
            <select data-m-field="maritalStatus" data-midx="${idx}">
              ${['বিবাহিত', 'অবিবাহিত', 'বিধবা', 'বিপত্নীক', 'তালাকপ্রাপ্ত']
                .map((ms) => `<option value="${ms}" ${m.maritalStatus === ms ? 'selected' : ''}>${ms}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="oa-row-3">
          <div class="oa-field">
            <label>শিক্ষা / ছাত্র অবস্থা</label>
            <select data-m-field="education" data-midx="${idx}">
              ${['অক্ষরজ্ঞানহীন', 'প্রাথমিক', 'মাধ্যমিক', 'উচ্চ মাধ্যমিক', 'স্নাতক', 'ছাত্র/ছাত্রী']
                .map((ed) => `<option value="${ed}" ${m.education === ed ? 'selected' : ''}>${ed}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>পেশা</label>
            <input type="text" data-m-field="occupation" data-midx="${idx}" value="${escapeHtml(m.occupation || '')}" placeholder="গৃহিণী / কৃষি / ছাত্র...">
          </div>
          <div class="oa-field">
            <label>পিতার নাম (বাংলা)</label>
            <input type="text" data-m-field="fatherBn" data-midx="${idx}" value="${escapeHtml(m.fatherBn || '')}" placeholder="পিতার নাম (পোর্টাল *)">
          </div>
          <div class="oa-field">
            <label>মাতার নাম (বাংলা)</label>
            <input type="text" data-m-field="motherBn" data-midx="${idx}" value="${escapeHtml(m.motherBn || '')}" placeholder="মাতার নাম (পোর্টাল *)">
          </div>
          <div class="oa-field">
            <label>পড়তে লিখতে পারেন?</label>
            <select data-m-field="literacy" data-midx="${idx}">
              ${['', 'পড়তে ও লিখতে পারেন', 'কোনোটিই পারেন না']
                .map((l) => `<option value="${l}" ${(m.literacy || '') === l ? 'selected' : ''}>${l || 'স্বয়ংক্রিয়'}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>বর্তমানে শিক্ষার্থী? (৩–৩৪ বছর)</label>
            <select data-m-field="isStudent" data-midx="${idx}">
              <option value="না" ${m.isStudent !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
              <option value="হ্যাঁ" ${m.isStudent === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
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
                .map((g) => `<option value="${g}" ${(m.govCardType || '') === g ? 'selected' : ''}>${g || 'প্রযোজ্য নয় / নির্বাচন করুন'}</option>`).join('')}
            </select>
          </div>
          <div class="oa-field">
            <label>বাৎসরিক আয় (৳)</label>
            <input type="number" data-m-field="annualIncome" data-midx="${idx}" value="${escapeHtml(m.annualIncome ?? '')}" min="0" placeholder="0">
          </div>
        </div>
        <div class="oa-row-3">
          <div class="oa-field">
            <label>সরকারি চাকুরিজীবী/MPO?</label>
            <select data-m-field="govtJob" data-midx="${idx}">
              <option value="না" ${m.govtJob !== 'হ্যাঁ' ? 'selected' : ''}>না</option>
              <option value="হ্যাঁ" ${m.govtJob === 'হ্যাঁ' ? 'selected' : ''}>হ্যাঁ</option>
            </select>
          </div>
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
      `;
    }).join('');
  }

  function smartSyncMemberEntry(m, changedField) {
    if (!m) return false;
    let reRender = false;
    if (changedField === 'relation') {
      const r = m.relation || '';
      if (['স্বামী', 'পুত্র', 'ছেলে', 'পিতা', 'বাবা', 'ভাই', 'দাদা', 'নানা', 'নাতি', 'শ্বশুর', 'চাচা', 'মামা', 'ফুফা', 'খালু', 'দেবর', 'ভাসুর', 'জামাই', 'জামাতা'].includes(r) && m.gender !== 'পুরুষ') { m.gender = 'পুরুষ'; reRender = true; }
      else if (['স্ত্রী', 'কন্যা', 'মেয়ে', 'মেয়ে', 'মাতা', 'মা', 'বোন', 'দাদী', 'নানী', 'নাতনি', 'শাশুড়ি', 'শাশুড়ি', 'ছেলের বউ', 'পুত্রবধূ', 'বউমা', 'ননদ', 'জা'].includes(r) && m.gender !== 'নারী') { m.gender = 'নারী'; reRender = true; }
      if (['স্বামী', 'স্ত্রী', 'পিতা', 'মাতা', 'ছেলের বউ'].includes(r) && (!m.maritalStatus || m.maritalStatus === 'অবিবাহিত')) {
        m.maritalStatus = 'বিবাহিত';
        reRender = true;
      }
      if (['স্ত্রী', 'মাতা', 'ছেলের বউ'].includes(r) && (!m.occupation || m.occupation === 'ছাত্র')) {
        m.occupation = 'গৃহিণী';
        if (m.education === 'ছাত্র/ছাত্রী') m.education = 'অক্ষরজ্ঞানহীন';
        reRender = true;
      } else if (['স্বামী', 'পিতা'].includes(r) && m.occupation === 'ছাত্র') {
        m.occupation = 'কৃষি';
        if (m.education === 'ছাত্র/ছাত্রী') m.education = 'অক্ষরজ্ঞানহীন';
        reRender = true;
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
    if (changedField === 'education') {
      if (m.education === 'অক্ষরজ্ঞানহীন') m.literacy = 'কোনোটিই পারেন না';
      else if (m.education) m.literacy = 'পড়তে ও লিখতে পারেন';
      if (m.education === 'ছাত্র/ছাত্রী') {
        m.isStudent = 'হ্যাঁ';
        if (!m.govCardType) m.govCardType = 'উপবৃত্তি কার্ড (শিক্ষা)';
      }
    }
    if (changedField === 'isStudent') {
      if (m.isStudent === 'হ্যাঁ') {
        m.literacy = 'পড়তে ও লিখতে পারেন';
        if (!m.occupation || m.occupation === 'শিশু' || m.occupation === 'কর্মহীন') m.occupation = 'ছাত্র';
        if (!m.education || m.education === 'অক্ষরজ্ঞানহীন') m.education = 'ছাত্র/ছাত্রী';
        if (!m.govCardType) m.govCardType = 'উপবৃত্তি কার্ড (শিক্ষা)';
        reRender = true;
      } else if (m.isStudent === 'না') {
        if (m.occupation === 'ছাত্র' || m.occupation === 'ছাত্র/ছাত্রী') m.occupation = '';
        reRender = true;
      }
    }
    if (changedField === 'occupation') {
      if (m.occupation === 'ছাত্র' || m.occupation === 'ছাত্র/ছাত্রী') {
        m.isStudent = 'হ্যাঁ';
        m.annualIncome = '0';
        m.literacy = 'পড়তে ও লিখতে পারেন';
        reRender = true;
      } else if (['গৃহিণী', 'শিশু', 'কর্মহীন'].includes(m.occupation) && !m.annualIncome) {
        m.annualIncome = '0';
        reRender = true;
      }
    }
    if (changedField === 'safetyNet') {
      if (m.safetyNet === 'না' && m.govCardType) {
        m.govCardType = '';
        reRender = true;
      } else if ((m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা') && !m.govCardType) {
        m.govCardType = m.isStudent === 'হ্যাঁ'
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
      const ageNum = parseInt(normalizeDigits(String(m.age ?? '')).replace(/[^0-9]/g, ''), 10);
      if (!isNaN(ageNum)) {
        if (ageNum < 18 && m.maritalStatus !== 'অবিবাহিত') { m.maritalStatus = 'অবিবাহিত'; reRender = true; }
        if (ageNum >= 5 && ageNum <= 18 && (!m.occupation || m.occupation === 'শিশু')) {
          m.education = 'ছাত্র/ছাত্রী';
          m.occupation = 'ছাত্র';
          m.literacy = 'পড়তে ও লিখতে পারেন';
          m.isStudent = 'হ্যাঁ';
          reRender = true;
        } else if (ageNum < 5 && (m.education === 'ছাত্র/ছাত্রী' || m.occupation === 'ছাত্র')) {
          m.education = 'অক্ষরজ্ঞানহীন';
          m.occupation = 'শিশু';
          m.literacy = 'কোনোটিই পারেন না';
          m.isStudent = 'না';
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
      const isAbroad = m.livingAbroad === 'হ্যাঁ' || m.livingAbroad === 'হ্যা';
      if (m.gender === 'পুরুষ') { male++; if (isAbroad) abroadMale++; }
      else if (m.gender === 'হিজড়া') { trans++; if (isAbroad) abroadTrans++; }
      else { female++; if (isAbroad) abroadFemale++; }
      if (m.socialTraining === 'হ্যাঁ' || m.socialTraining === 'হ্যা') anyTraining = true;
      if (m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা') anySafety = true;
    }
    if ($('s5Male')) $('s5Male').value = String(male);
    if ($('s5Female')) $('s5Female').value = String(female);
    if ($('s5Trans')) $('s5Trans').value = String(trans);
    if ($('s5AbroadMale') && $('s5AbroadMale').dataset?.userEdited !== 'true') $('s5AbroadMale').value = String(abroadMale);
    if ($('s5AbroadFemale') && $('s5AbroadFemale').dataset?.userEdited !== 'true') $('s5AbroadFemale').value = String(abroadFemale);
    if ($('s5AbroadTrans') && $('s5AbroadTrans').dataset?.userEdited !== 'true') $('s5AbroadTrans').value = String(abroadTrans);
    if ($('s5Training') && $('s5Training').dataset?.userEdited !== 'true') $('s5Training').value = anyTraining ? 'হ্যাঁ' : 'না';
    if (anySafety && $('s8SafetyNet') && $('s8SafetyNet').value === 'না') $('s8SafetyNet').value = 'হ্যাঁ';

    const spouseMem = membersList.find((m) => m.relation === 'স্বামী' || m.relation === 'স্ত্রী');
    if (spouseMem?.education && $('s8SpouseEdu') && $('s8SpouseEdu').dataset?.userEdited !== 'true') {
      const ed = spouseMem.education;
      if (ed === 'অক্ষরজ্ঞানহীন') $('s8SpouseEdu').value = 'নিরক্ষর';
      else if (ed === 'প্রাথমিক') $('s8SpouseEdu').value = 'ক্লাস ১-৫ এর মধ্যে';
      else if (ed === 'মাধ্যমিক' || ed === 'উচ্চ মাধ্যমিক') $('s8SpouseEdu').value = 'ক্লাস ৬-১২ এর মধ্যে';
      else if (ed === 'স্নাতক') $('s8SpouseEdu').value = 'ক্লাস ১৩ এর উপরে';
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
      food: Number($('s10Food').value || 0),
      health: Number($('s10Health').value || 0),
      education: Number($('s10Edu').value || 0),
      income: Number($('s10Income').value || 0),
      housing: Number($('s10Housing').value || 0),
      clothing: Number($('s10Clothing').value || 0),
      debt: Number($('s10Debt').value || 0),
      savings: Number($('s10Savings').value || 0),
      other: Number($('s10Other').value || 0)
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
    if (step1Done) score += 25;
    if (step2Done) score += 25;
    if (step5Done) score += 15;
    if (step8Done) score += 15;
    if (step9Done) score += 20;

    updateS2ScannedSummary();
    $('badgeStep1').textContent = step1Done ? 'সম্পন্ন ✅' : 'বাকি';
    $('badgeStep1').className = `oa-step-badge ${step1Done ? 'ok' : 'warn'}`;
    $('badgeStep2').textContent = step2Done
      ? 'সম্পন্ন ✅'
      : (!nameBn ? 'ধাপ ১ স্ক্যান বাকি' : '১১ ডিজিট মোবাইল দিন');
    $('badgeStep2').className = `oa-step-badge ${step2Done ? 'ok' : 'warn'}`;
    const photoCount = [activeMedia.photoData, activeMedia.signatureData, activeMedia.houseData].filter(Boolean).length;
    $('badgeStep3').textContent = `${toBnDigits(photoCount)}/৩`;
    $('badgeStep3').className = `oa-step-badge ${photoCount >= 2 ? 'ok' : ''}`;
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
    $('oaFooterAppId').textContent = canonDoc ? `ID: ${canonDoc}` : 'নতুন আবেদন';
    const doneFlags = {
      '1': step1Done,
      '2': step2Done,
      '3': photoCount >= 2,
      '4': step4Done,
      '5': Number($('s5Total')?.value || 0) > 0,
      '6': Boolean($('s6BankName')?.value.trim()),
      '7': Boolean($('s7NomNameBn')?.value.trim()),
      '8': true,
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

    return {
      app_id: activeAppId || (canonDoc.length >= 10 ? `APP_${canonDoc}` : ''),
      canonical_doc_number: canonDoc,
      doc_type: docType,
      dob,
      name_bn: nameBn,
      name_en: nameEn,
      mobile_number: mobile,
      collector_name: $('oaCollectorName').value.trim() || 'সজীব',
      room_code: ($('oaRoomCode').value.trim() || 'FC-101').toUpperCase(),
      readiness_pct: score,
      village: $('s4Village').value.trim(),
      lat: activeGps?.lat ?? null,
      lng: activeGps?.lng ?? null,
      plus_code: activeGps?.plusCode ?? '',
      payload: {
        _manualOnlyMode: true,
        _customizedSteps: Array.from(customizedStepsSet),
        step1: { docType, docNumber: canonDoc, dob, gender: $('s1Gender').value },
        step2: {
          nameBn,
          nameEn,
          fatherBn: $('s2FatherBn').value.trim(),
          fatherEn: ($('s2FatherEn').value.trim() || simpleBnToEnUpper($('s2FatherBn').value)).toUpperCase(),
          motherBn: $('s2MotherBn').value.trim(),
          motherEn: ($('s2MotherEn').value.trim() || simpleBnToEnUpper($('s2MotherBn').value)).toUpperCase(),
          spouseBn: $('s2SpouseBn').value.trim(),
          spouseEn: ($('s2SpouseEn').value.trim() || simpleBnToEnUpper($('s2SpouseBn').value)).toUpperCase(),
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
        step9_members: membersList.slice(),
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

  function applyApplicationToForm(app, media = null) {
    if (!app) return;
    const p = app.payload || {};
    const s1 = p.step1 || {};
    const s2 = p.step2 || {};
    const s4 = p.step4 || {};
    const s5 = p.step5 || {};
    const s6 = p.step6 || {};
    const s7 = p.step7_nominee || {};
    const s8 = p.step8_eligibility || {};
    const s10 = p.step10_money || {};
    const s11 = p.step11_notes || {};

    activeAppId = app.appId || app.app_id || '';
    customizedStepsSet = new Set(Array.isArray(p._customizedSteps) ? p._customizedSteps : []);
    $('s1DocType').value = s1.docType || app.docType || 'nid';
    $('s1DocNumber').value = s1.docNumber || app.canonicalDocNumber || '';
    $('s1Dob').value = s1.dob || app.dob || '';
    $('s1Gender').value = s1.gender || 'নারী';

    $('s2NameBn').value = s2.nameBn || app.applicantNameBn || '';
    $('s2NameEn').value = s2.nameEn || app.applicantNameEn || '';
    $('s2FatherBn').value = s2.fatherBn || '';
    $('s2FatherEn').value = s2.fatherEn || '';
    $('s2MotherBn').value = s2.motherBn || '';
    $('s2MotherEn').value = s2.motherEn || '';
    $('s2Marital').value = s2.maritalStatus || 'বিবাহিত';
    $('s2Religion').value = s2.religion || 'ইসলাম';
    $('s2Mobile').value = s2.mobile || app.mobileNumber || '';
    $('s2SpouseBn').value = s2.spouseBn || '';
    $('s2SpouseEn').value = s2.spouseEn || '';

    $('s4Division').value = s4.division || SAJIB_DEFAULT_ADDRESS.division;
    $('s4District').value = s4.district || SAJIB_DEFAULT_ADDRESS.district;
    if ($('s4AreaType')) $('s4AreaType').value = s4.areaType || SAJIB_DEFAULT_ADDRESS.areaType;
    $('s4Upazila').value = s4.upazila || SAJIB_DEFAULT_ADDRESS.upazila;
    if ($('s4SubLocation')) $('s4SubLocation').value = s4.subLocation || SAJIB_DEFAULT_ADDRESS.subLocation;
    $('s4Union').value = s4.union || SAJIB_DEFAULT_ADDRESS.union;
    $('s4Ward').value = s4.ward || SAJIB_DEFAULT_ADDRESS.ward;
    $('s4Postcode').value = s4.postcode || SAJIB_DEFAULT_ADDRESS.postcode;
    $('s4Village').value = s4.village || SAJIB_DEFAULT_ADDRESS.village;
    $('s4PermSame').checked = s4.permSame !== false;
    if ($('s4PermDivision')) $('s4PermDivision').value = s4.permDivision || s4.division || SAJIB_DEFAULT_ADDRESS.division;
    if ($('s4PermDistrict')) $('s4PermDistrict').value = s4.permDistrict || s4.district || SAJIB_DEFAULT_ADDRESS.district;
    if ($('s4PermAreaType')) $('s4PermAreaType').value = s4.permAreaType || s4.areaType || SAJIB_DEFAULT_ADDRESS.areaType;
    if ($('s4PermUpazila')) $('s4PermUpazila').value = s4.permUpazila || s4.upazila || SAJIB_DEFAULT_ADDRESS.upazila;
    if ($('s4PermSubLocation')) $('s4PermSubLocation').value = s4.permSubLocation || s4.subLocation || SAJIB_DEFAULT_ADDRESS.subLocation;
    if ($('s4PermUnion')) $('s4PermUnion').value = s4.permUnion || s4.union || SAJIB_DEFAULT_ADDRESS.union;
    if ($('s4PermWard')) $('s4PermWard').value = s4.permWard || s4.ward || SAJIB_DEFAULT_ADDRESS.ward;
    $('s4PermPostcode').value = s4.permPostcode || s4.postcode || SAJIB_DEFAULT_ADDRESS.postcode;
    $('s4PermVillage').value = s4.permVillage || s4.village || SAJIB_DEFAULT_ADDRESS.village;

    $('s5Male').value = String(s5.maleCount ?? 1);
    $('s5Female').value = String(s5.femaleCount ?? 1);
    $('s5Trans').value = String(s5.transCount ?? 0);
    $('s5AbroadMale').value = String(s5.abroadMale ?? 0);
    $('s5AbroadFemale').value = String(s5.abroadFemale ?? 0);
    if ($('s5AbroadTrans')) $('s5AbroadTrans').value = String(s5.abroadTrans ?? 0);
    if (s5.mfsAccount) $('s5Mfs').value = s5.mfsAccount;
    if (s5.socialTraining) $('s5Training').value = s5.socialTraining;

    if (s6.accountType) $('s6AccountType').value = s6.accountType;
    if (s6.ownership) $('s6Ownership').value = s6.ownership;
    if (s6.bankName) $('s6BankName').value = s6.bankName;
    if (s6.branchText) $('s6Branch').value = s6.branchText;
    $('s6AccountNumber').value = s6.accountNumber || '';
    if ($('s6Email')) $('s6Email').value = s6.email || '';

    $('s7NomNameBn').value = s7.nameBn || '';
    $('s7NomNameEn').value = s7.nameEn || '';
    if (s7.relation) $('s7NomRelation').value = s7.relation;
    if ($('s7NomDocType')) $('s7NomDocType').value = s7.docType || 'nid';
    $('s7NomDoc').value = s7.docNumber || '';
    $('s7NomDob').value = s7.dob || '';
    $('s7NomMobile').value = s7.mobile || '';

    if (s8.ethnic_minority) $('s8Ethnic').value = s8.ethnic_minority;
    if (s8.residence_location) $('s8Location').value = s8.residence_location;
    if (s8.land_ownership) $('s8Ownership').value = s8.land_ownership;
    if (s8.rooms_val) $('s8Rooms').value = s8.rooms_val;
    if (s8.children_count && $('s8Children')) $('s8Children').value = s8.children_count;
    if (s8.head_education && $('s8HeadEdu')) {
      $('s8HeadEdu').value = s8.head_education === 'কোনো প্রাতিষ্ঠানিক শিক্ষা নেই' ? 'নিরক্ষর' : s8.head_education;
    }
    if (s8.spouse_education && $('s8SpouseEdu')) {
      const mappedSp = s8.spouse_education === 'কোনো প্রাতিষ্ঠানিক শিক্ষা নেই'
        ? 'নিরক্ষর'
        : (s8.spouse_education === 'প্রযোজ্য নয়' ? 'স্বামী নেই/ প্রযোজ্য নয়' : s8.spouse_education);
      $('s8SpouseEdu').value = mappedSp;
    }
    if (s8.total_land && $('s8TotalLand')) $('s8TotalLand').value = s8.total_land;
    if (s8.separate_kitchen) $('s8Kitchen').value = s8.separate_kitchen;
    if (s8.separate_dining) $('s8Dining').value = s8.separate_dining;
    if (Array.isArray(s8.floor_materials)) {
      document.querySelectorAll('.s8-floor-cb').forEach((cb) => {
        cb.checked = s8.floor_materials.includes(cb.value);
      });
    }
    if (s8.roof_material) $('s8Roof').value = s8.roof_material;
    if (s8.wall_material) $('s8Wall').value = s8.wall_material;
    if (s8.water_source) $('s8Water').value = s8.water_source;
    if (s8.toilet_type) $('s8Toilet').value = s8.toilet_type;
    if (s8.cooking_fuel) $('s8Fuel').value = s8.cooking_fuel;
    if (s8.lpg_usage) $('s8LpgKg').value = s8.lpg_usage;
    if (s8.electricity_source) $('s8Electricity').value = s8.electricity_source;
    if (s8.foreign_remittance) $('s8Remittance').value = s8.foreign_remittance;
    if (s8.labor_sector) $('s8Labor').value = s8.labor_sector;
    if (s8.diesel_usage) $('s8Diesel').value = s8.diesel_usage;
    if (s8.safety_net) $('s8SafetyNet').value = s8.safety_net;
    if (Array.isArray(s8.assets_owned)) {
      document.querySelectorAll('.s8-asset-cb').forEach((cb) => {
        cb.checked = s8.assets_owned.includes(cb.value);
      });
    }
    if ($('s12Consent')) $('s12Consent').checked = p.step12_consent?.agreed !== false;

    membersList = Array.isArray(p.step9_members) ? p.step9_members.map((m) => ({ ...m })) : [];
    ensureMainApplicantAsMember1({ syncPrimary: true });
    $('s10Food').value = String(s10.food ?? 600);
    $('s10Health').value = String(s10.health ?? 500);
    $('s10Edu').value = String(s10.education ?? 0);
    $('s10Income').value = String(s10.income ?? 1200);
    $('s10Housing').value = String(s10.housing ?? 0);
    $('s10Clothing').value = String(s10.clothing ?? 200);
    $('s10Debt').value = String(s10.debt ?? 0);
    $('s10Savings').value = String(s10.savings ?? 0);
    $('s10Other').value = String(s10.other ?? 0);

    $('s11Notes').value = s11.notes || '';
    if ($('s11EntryUser')) {
      $('s11EntryUser').value = s11.entryUser || localStorage.getItem('fc_oa_entry_user') || $('oaCollectorName')?.value.trim() || '';
    }
    const rawGps = s11.gps || (app.lat && app.lng ? { lat: Number(app.lat), lng: Number(app.lng), plusCode: app.plusCode || '' } : null);
    activeGps = rawGps && Number.isFinite(Number(rawGps.lat)) && Number.isFinite(Number(rawGps.lng))
      ? { ...rawGps, lat: Number(rawGps.lat), lng: Number(rawGps.lng), plusCode: rawGps.plusCode || encodePlusCode(rawGps.lat, rawGps.lng) }
      : null;
    $('s11GpsDisplay').value = formatGpsDisplayText(activeGps);

    if (media) {
      activeMedia = {
        photoData: media.photoData || '',
        signatureData: media.signatureData || '',
        houseData: media.houseData || '',
        nidFrontData: media.nidFrontData || ''
      };
      updatePhotoPreviews();
    }
    updateCanonicalDocPreview();
    updateSpouseVisibility();
    updatePermAddressVisibility();
    updateSection5Totals();
    updateStep6Badge();
    updateStep8Badge();
    updateStep10Total();
    renderMembers();
    collectFormPayload();

    if (app.queueStatus === 'needs_fix' && app.fixNote) {
      showBanner($('oaNeedsFixBanner'), `⚠️ অপারেটর সংশোধনের জন্য ফেরত পাঠিয়েছেন: <b>${escapeHtml(app.fixNote)}</b> — সংশোধন করে আবার "বুকমার্কলেটে পাঠান" চাপুন।`, 'warn');
    } else {
      showBanner($('oaNeedsFixBanner'), '');
    }
  }

  function resetBlankForm() {
    activeAppId = '';
    pendingOcrReviewGate = false;
    if ($('oaOcrVerifyGate')) $('oaOcrVerifyGate').style.display = 'none';
    if ($('chkOcrVerifiedGate')) $('chkOcrVerifiedGate').checked = false;
    customizedStepsSet.clear();
    const customDef = getOaCustomDefaults();
    activeMedia = { photoData: '', signatureData: '', houseData: '', nidFrontData: '' };
    membersList = [];
    ensureMainApplicantAsMember1({ syncPrimary: true });
    activeGps = null;
    ['s1DocNumber', 's1Dob', 's2NameBn', 's2NameEn', 's2FatherBn', 's2FatherEn', 's2MotherBn', 's2MotherEn', 's2Mobile', 's2Age', 's2SpouseBn', 's2SpouseEn', 's6AccountNumber', 's6Email', 's7NomNameBn', 's7NomNameEn', 's7NomDoc', 's7NomDob', 's7NomMobile', 's11GpsDisplay', 's11Notes'].forEach((id) => {
      if ($(id)) {
        $(id).value = '';
        delete $(id).dataset.userEdited;
      }
    });
    if ($('s2Nationality')) $('s2Nationality').value = 'বাংলাদেশী';
    $('s1DocType').value = 'nid';
    $('s1Gender').value = customDef.step1?.gender || 'নারী';
    $('s2Marital').value = customDef.step2?.marital || 'বিবাহিত';
    $('s2Religion').value = customDef.step2?.religion || 'ইসলাম';
    $('s5Male').value = '1';
    $('s5Female').value = '1';
    $('s5Trans').value = '0';
    $('s5AbroadMale').value = '0';
    $('s5AbroadFemale').value = '0';
    if ($('s5AbroadTrans')) $('s5AbroadTrans').value = '0';
    if (customDef.step5?.mfs && $('s5Mfs')) $('s5Mfs').value = customDef.step5.mfs;
    if (customDef.step5?.training && $('s5Training')) $('s5Training').value = customDef.step5.training;
    $('s6AccountType').value = 'ব্যাংক অ্যাকাউন্ট';
    if (customDef.step6?.accountType) $('s6AccountType').value = customDef.step6.accountType;
    $('s6Ownership').value = customDef.step6?.ownership || 'নিজ';
    $('s6BankName').value = customDef.step6?.bankName || 'সোনালী ব্যাংক';
    $('s6Branch').value = customDef.step6?.branchText || 'মাছপাড়া শাখা';
    const d8 = customDef.step8 || {};
    if ($('s8Rooms')) { delete $('s8Rooms').dataset.userEdited; $('s8Rooms').value = d8.rooms || '2'; }
    document.querySelectorAll('.s10-money').forEach((inp) => { delete inp.dataset.userEdited; });
    if ($('s8Ethnic') && d8.ethnic) $('s8Ethnic').value = d8.ethnic;
    if ($('s8Location') && d8.location) $('s8Location').value = d8.location;
    if ($('s8Ownership') && d8.ownership) $('s8Ownership').value = d8.ownership;
    if ($('s8Kitchen') && d8.kitchen) $('s8Kitchen').value = d8.kitchen;
    if ($('s8Dining') && d8.dining) $('s8Dining').value = d8.dining;
    if ($('s8Water') && d8.water) $('s8Water').value = d8.water;
    if ($('s8Fuel') && d8.fuel) $('s8Fuel').value = d8.fuel;
    if ($('s8Electricity') && d8.electricity) $('s8Electricity').value = d8.electricity;
    if ($('s8Labor') && d8.labor) $('s8Labor').value = d8.labor;
    if ($('s8SafetyNet') && d8.safetyNet) $('s8SafetyNet').value = d8.safetyNet;
    if ($('s8Children')) $('s8Children').value = '০';
    if ($('s8HeadEdu')) $('s8HeadEdu').value = d8.headEdu || 'নিরক্ষর';
    if ($('s8SpouseEdu')) { delete $('s8SpouseEdu').dataset.userEdited; $('s8SpouseEdu').value = 'নিরক্ষর'; }
    if ($('s8Children')) { delete $('s8Children').dataset.userEdited; $('s8Children').value = '০'; }
    if ($('s8TotalLand')) $('s8TotalLand').value = d8.totalLand || '০.৫০ একর বা তার কম';
    if ($('s8Roof')) $('s8Roof').value = d8.roof || 'টিন/কাঠ';
    if ($('s8Wall')) $('s8Wall').value = d8.wall || 'টিন/কাঠের';
    if ($('s8Toilet')) $('s8Toilet').value = d8.toilet || 'পিট/গর্ত';
    if ($('s8Remittance')) $('s8Remittance').value = 'না';
    const defFloors = new Set(Array.isArray(d8.floors) && d8.floors.length ? d8.floors : ['মাটি']);
    document.querySelectorAll('.s8-floor-cb').forEach((cb) => {
      cb.checked = defFloors.has(cb.value);
    });
    const defAssets = new Set(Array.isArray(d8.assets) && d8.assets.length ? d8.assets : ['মোবাইল ফোন', 'বৈদ্যুতিক পাখা', 'খাট']);
    document.querySelectorAll('.s8-asset-cb').forEach((cb) => {
      cb.checked = defAssets.has(cb.value);
    });
    if ($('s12Consent')) $('s12Consent').checked = true;
    autoDistribute2500();
    if ($('s7NomDocType')) $('s7NomDocType').value = 'nid';
    applyDefaultSajibAddressToForm(true);
    if ($('s2AutoIdentityWrap')) $('s2AutoIdentityWrap').classList.add('oa-hidden-auto');
    updatePhotoPreviews();
    updateCanonicalDocPreview();
    updateSpouseVisibility();
    updateSection5Totals();
    updateStep6Badge();
    updateStep8Badge();
    renderMembers();
    collectFormPayload();
    showBanner($('oaDupWarning'), '');
    showBanner($('oaNeedsFixBanner'), '');
    showBanner($('oaSaveStatusBanner'), '');
    showBanner($('oaMemberOcrStatus'), '');
  }

  function updatePhotoPreviews() {
    const map = [
      ['photoData', 'prevPhoto', 'prevPhotoMeta', '≤ ২০০ KB'],
      ['signatureData', 'prevSignature', 'prevSignatureMeta', '≤ ২০০ KB'],
      ['houseData', 'prevHouse', 'prevHouseMeta', '≤ ২০০ KB · ৬০০×৪০০']
    ];
    for (const [k, imgId, metaId, hint] of map) {
      const img = $(imgId);
      const meta = $(metaId);
      if (!img) continue;
      if (activeMedia[k]) {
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

  function compressImageFile(file, maxW = 480, maxH = 480, quality = 0.68, maxBytes = 188 * 1024) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('ইমেজ লোড হয়নি'));
        img.onload = () => {
          const scale = Math.min(1, maxW / img.width, maxH / img.height);
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement('canvas');
          cv.width = w;
          cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          if (maxW >= 1200 && 'filter' in ctx) ctx.filter = 'contrast(1.10) brightness(1.03) saturate(1.04)';
          ctx.drawImage(img, 0, 0, w, h);
          if ('filter' in ctx) ctx.filter = 'none';
          const qualities = Array.from(new Set([quality, 0.56, 0.44, 0.34]));
          for (let i = 0; i < qualities.length; i++) {
            const out = cv.toDataURL('image/jpeg', qualities[i]);
            const bytes = Math.ceil(((out.split(',')[1] || '').length) * 0.75);
            if (bytes <= maxBytes || i === qualities.length - 1) {
              return resolve(out);
            }
          }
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
    const bnPrefixes = ['মোছাঃ', 'মোছা', 'মোসাঃ', 'মোসা', 'মোসাম্মাৎ', 'মোসাম্মৎ', 'মোসাম্মত', 'মোঃ', 'মোহাম্মদ', 'মোহাম্মাদ', 'মুহাম্মদ', 'আঃ', 'মৃত', 'হাজী', 'আলহাজ্ব', 'আলহাজ', 'শ্রীমতী', 'শ্রী'];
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
    const genderRaw = normalizeBn(String(d.gender || ''));
    const memNameBn = d.name_bn || d.nameBn || '';
    const memNameEn = d.name_en || d.nameEn || '';
    const isFemale = genderRaw.includes('নারী') || genderRaw.includes('মহিলা') || genderRaw === 'female' || genderRaw === 'f'
      || (!genderRaw && /^(?:মোছা|মোসা|mst\.?|mrs\.?|ms\.?)\b/i.test(`${memNameBn} ${memNameEn}`.trim()));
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
    if (ageNum !== null && ageNum < 18) maritalStatus = 'অবিবাহিত';
    else if (['স্বামী', 'স্ত্রী', 'পিতা', 'মাতা'].includes(relation)) maritalStatus = 'বিবাহিত';
    else if (ageNum !== null && ageNum >= 26 && relation === 'পুত্র') maritalStatus = 'বিবাহিত';

    let education = 'প্রাথমিক';
    let occupation = gender === 'নারী' ? 'গৃহিণী' : 'কৃষি';
    let isStudent = 'না';
    let literacy = 'পড়তে ও লিখতে পারেন';
    let govCardType = '';

    if (ageNum !== null && ageNum < 5) {
      education = 'অক্ষরজ্ঞানহীন';
      occupation = 'শিশু';
      literacy = 'কোনোটিই পারেন না';
    } else if (ageNum !== null && ageNum >= 5 && ageNum <= 18) {
      education = 'ছাত্র/ছাত্রী';
      occupation = 'ছাত্র';
      isStudent = 'হ্যাঁ';
      govCardType = 'উপবৃত্তি কার্ড (শিক্ষা)';
    } else if (ageNum !== null && ageNum >= 60) {
      education = 'অক্ষরজ্ঞানহীন';
      literacy = 'কোনোটিই পারেন না';
      govCardType = 'বয়স্ক ভাতা';
    }

    return {
      nameBn: d.name_bn || '',
      nameEn: String(d.name_en || '').toUpperCase(),
      fatherBn: d.father_name_bn || '',
      motherBn: d.mother_name_bn || '',
      relation,
      docType: d.doc_type === 'birth_certificate' ? 'birth_certificate' : 'nid',
      docNum: canonicalizeDocNumber(d.doc_number || d.nid_number || d.birth_reg_no || '', dob, d.doc_type || 'nid'),
      dob,
      age: ageStr,
      gender,
      maritalStatus,
      literacy,
      education,
      isStudent,
      occupation,
      annualIncome: ['শিশু', 'ছাত্র', 'গৃহিণী'].includes(occupation) ? '0' : '',
      disability: 'না',
      govCardType
    };
  }

  function applySmartNomineeFromFamily() {
    const spBn = $('s2SpouseBn')?.value.trim() || '';
    const spEn = $('s2SpouseEn')?.value.trim() || '';
    const candidate = membersList.find((m) => ['স্বামী', 'স্ত্রী'].includes(m.relation))
      || membersList.find((m) => m.relation !== 'নিজে' && (Number(m.age || 0) >= 18 || m.nameBn))
      || null;
    if (candidate) {
      $('s7NomNameBn').value = candidate.nameBn || spBn || '';
      $('s7NomNameEn').value = (candidate.nameEn || spEn || simpleBnToEnUpper(candidate.nameBn || spBn)).toUpperCase();
      if (candidate.relation && Array.from($('s7NomRelation').options).some(o => o.value === candidate.relation)) {
        $('s7NomRelation').value = candidate.relation;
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
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return oaOfflineDbPromise;
  }

  async function saveCloneOfflineScanImage(key, docNum, memberName, dataUrl) {
    const db = await openCloneOfflineIdb();
    if (!db || !dataUrl) return;
    try {
      await new Promise((resolve) => {
        const tx = db.transaction('scan_images', 'readwrite');
        tx.objectStore('scan_images').put({
          key: String(key || `clone_${Date.now()}`),
          fid: 'clone_app',
          docNum: String(docNum || ''),
          memberName: String(memberName || ''),
          thumbUrl: String(dataUrl).slice(0, 120000),
          dataUrl: String(dataUrl).slice(0, 420000),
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
          room: ($('oaRoomCode').value || 'FC-101').trim(),
          aiProvider: localStorage.getItem(STORAGE_KEYS.aiProvider) || 'economy',
          defaultKeySlot: localStorage.getItem('fc_default_key_slot') || 'deepseek',
          geminiModel: localStorage.getItem(STORAGE_KEYS.geminiModel) || 'gemini-3.5-flash-lite',
          deepseekModel: localStorage.getItem('fc_deepseek_model') || 'deepseek-flash',
          apiKey: localStorage.getItem(STORAGE_KEYS.geminiKey) || '',
          deepseekApiKey: localStorage.getItem(STORAGE_KEYS.deepseekKey) || '',
          collectorName: ($('oaCollectorName')?.value || '').trim(),
          collectorToken: localStorage.getItem(STORAGE_KEYS.collectorToken) || '',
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
      const d = json.data;
      if (d.name_bn) d.name_bn = normalizeBn(d.name_bn);
      if (d.father_name_bn) d.father_name_bn = normalizeBn(d.father_name_bn);
      if (d.mother_name_bn) d.mother_name_bn = normalizeBn(d.mother_name_bn);
      if (d.spouse_name_bn) d.spouse_name_bn = normalizeBn(d.spouse_name_bn);
      if (target === 'applicant') {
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
        collectFormPayload();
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
        const memObj = inferScannedMemberDefaults(d, {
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
        });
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
      if (!quietIfClean) showBanner($('oaDupWarning'), '');
      return null;
    }
    try {
      const localHashes = JSON.parse(localStorage.getItem(CLONE_DOC_HASHES_KEY) || '[]');
      const hitLocal = Array.isArray(localHashes) && localHashes.includes(canon);
      if (hitLocal && !activeAppId) {
        playCloneFeedbackTone('dup');
        showBanner(
          $('oaDupWarning'),
          `⚠️ <b>অফলাইন ডুপ্লিকেট সতর্কতা!</b> NID/BRC <b>${escapeHtml(canon)}</b> এই রুমে আগেই নিবন্ধিত আছে বলে লোকাল ক্যাশে পাওয়া গেছে — যাচাই চলছে...`,
          'warn'
        );
      }
    } catch (_) {}
    try {
      const { json } = await apiFetchJson(`/api/applications?nid=${encodeURIComponent(canon)}`);
      if (json?.exists && json?.application && json.application.appId !== activeAppId) {
        const ex = json.application;
        playCloneFeedbackTone('dup');
        const stLabel = ex.queueStatus === 'submitted'
          ? `✅ ইতিমধ্যেই সরকারি পোর্টালে সাবমিট সম্পন্ন (Family ID: ${escapeHtml(ex.govFamilyId || '-')})`
          : `⏳ ইতিমধ্যেই কিউতে আছে (সংগ্রহকারী: ${escapeHtml(ex.collectorName || 'অজানা')} • স্ট্যাটাস: ${escapeHtml(ex.queueStatus)})`;
        showBanner(
          $('oaDupWarning'),
          `⚠️ <b>ডুপ্লিকেট সতর্কতা!</b> NID/BRC <b>${escapeHtml(canon)}</b> (${escapeHtml(ex.applicantNameBn || '')}) ${stLabel}। <button type="button" id="btnLoadExistingDup" class="oa-btn oa-btn-outline oa-btn-sm" style="margin-left:6px;">📂 এই ফর্মটি লোড করুন</button>`,
          'err'
        );
        const btn = $('btnLoadExistingDup');
        if (btn) {
          btn.onclick = () => loadSingleApplication(ex.appId);
        }
        return ex;
      }
      showBanner($('oaDupWarning'), '');
      return null;
    } catch (_) {
      return null;
    }
  }

  async function loadSingleApplication(appId) {
    try {
      const { ok, json } = await apiFetchJson(`/api/applications?id=${encodeURIComponent(appId)}&includeMedia=1`);
      if (ok && json?.application) {
        applyApplicationToForm(json.application, json.media || null);
        $('oaQueuePanel').style.display = 'none';
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err) {
      alert('আবেদন লোড করা যায়নি: ' + err.message);
    }
  }

  function saveOutboxLocal(item) {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEYS.outbox) || '[]');
      const idx = arr.findIndex((x) => x.canonical_doc_number === item.canonical_doc_number && item.canonical_doc_number);
      if (idx !== -1) arr[idx] = item;
      else arr.unshift(item);
      localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify(arr.slice(0, 40)));
      updateOutboxBadge();
    } catch (_) {}
  }

  function getOutboxLocal() {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEYS.outbox) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) { return []; }
  }

  function updateOutboxBadge() {
    const arr = getOutboxLocal();
    const btn = $('btnFlushOffline');
    const cnt = $('oaOfflineCount');
    if (cnt) cnt.textContent = toBnDigits(arr.length);
    if (btn) btn.style.display = arr.length > 0 ? 'inline-flex' : 'none';
  }

  async function submitApplication(targetStatus = 'queued') {
    if (Array.isArray(membersList) && membersList.length > 0) {
      membersList.forEach((m) => {
        if (m && typeof smartSyncMemberEntry === 'function') smartSyncMemberEntry(m);
      });
    }
    const body = collectFormPayload();
    body.queue_status = targetStatus;

    if (targetStatus === 'queued') {
      if (pendingOcrReviewGate && $('oaOcrVerifyGate')?.style.display !== 'none' && !$('chkOcrVerifiedGate')?.checked) {
        alert('OCR সতর্কতা আছে — অনুগ্রহ করে মূল NID / জন্ম সনদের সাথে মিলিয়ে চেকবক্সে টিক দিন।');
        focusFieldAndExpandStep($('chkOcrVerifiedGate'));
        return;
      }
      if (!/^(?:\d{10}|\d{13}|\d{17})$/.test(body.canonical_doc_number || '')) {
        alert('বুকমার্কলেটে পাঠাতে সঠিক ১০, ১৩ বা ১৭ ডিজিটের NID / BRC নম্বর দিন (১৩ ডিজিট হলে জন্ম তারিখও দিন)।');
        focusFieldAndExpandStep($('s1DocNumber'));
        return;
      }
      if (!body.dob) {
        alert('জন্ম তারিখ দিন।');
        focusFieldAndExpandStep($('s1Dob'));
        return;
      }
      if (!body.name_bn) {
        alert('আবেদনকারীর বাংলা নাম দিন।');
        focusFieldAndExpandStep($('s2NameBn'));
        return;
      }
      if (!/^01[3-9]\d{8}$/.test(body.mobile_number || '')) {
        alert('সঠিক ১১ ডিজিটের বাংলাদেশি মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।');
        focusFieldAndExpandStep($('s2Mobile'));
        return;
      }
      const nomDoc = normalizeDigits(body.payload?.step7_nominee?.docNumber || '').replace(/[^0-9]/g, '');
      if (nomDoc && nomDoc === body.canonical_doc_number) {
        alert('আবেদনকারী ও নমিনীর NID/জন্ম নিবন্ধন নম্বর একই হতে পারবে না। অনুগ্রহ করে পরিবারের অন্য সদস্যকে নমিনী দিন।');
        if ($('s7NomDoc')) focusFieldAndExpandStep($('s7NomDoc'));
        return;
      }
      const s5TotalNum = Number($('s5Total')?.value || 0);
      if (membersList.length > 0 && s5TotalNum !== membersList.length) {
        syncMemberCountsToStep5();
        Object.assign(body, collectFormPayload(), { queue_status: targetStatus });
      }
      const sum10 = updateStep10Total();
      if (sum10 !== 2500) {
        autoDistribute2500();
        Object.assign(body, collectFormPayload(), { queue_status: targetStatus });
      }
    }

    localStorage.setItem(STORAGE_KEYS.collector, body.collector_name);
    localStorage.setItem(STORAGE_KEYS.room, body.room_code);
    localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify(body));

    if (navigator.onLine === false) {
      saveOutboxLocal(body);
      showBanner($('oaSaveStatusBanner'), '📴 ইন্টারনেট নেই — আবেদনটি অফলাইন আউটবক্সে নিরাপদে সংরক্ষিত হয়েছে। নেট ফিরলেই সিঙ্ক হবে!', 'warn');
      return;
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
        return;
      }
      if (!ok || !json?.success) {
        throw new Error(json?.error || `HTTP ${status}`);
      }

      activeAppId = json.application.appId;
      localStorage.removeItem(STORAGE_KEYS.draft);
      loadQueueList().catch(() => {});

      if (targetStatus === 'queued') {
        showBanner(
          $('oaSaveStatusBanner'),
          `✅ <b>${escapeHtml(body.name_bn)}</b> (${escapeHtml(body.canonical_doc_number)}) বুকমার্কলেটের উপরের কিউতে পাঠানো হয়েছে! <button type="button" id="btnStartNextApp" class="oa-btn oa-btn-primary oa-btn-sm" style="margin-left:8px;">🆕 পরের ব্যক্তির ফর্ম শুরু করুন</button>`,
          'ok'
        );
        if ($('btnStartNextApp')) {
          $('btnStartNextApp').onclick = () => {
            resetBlankForm();
            window.scrollTo?.({ top: 0, behavior: 'smooth' });
          };
        }
      } else {
        showBanner($('oaSaveStatusBanner'), `💾 ড্রাফট ক্লাউডে সেভ হয়েছে (${escapeHtml(activeAppId)})।`, 'ok');
      }
    } catch (err) {
      saveOutboxLocal(body);
      showBanner($('oaSaveStatusBanner'), `⚠️ সার্ভার সংযোগ ব্যর্থ (${escapeHtml(err.message)}) — অফলাইন আউটবক্সে সংরক্ষিত হয়েছে।`, 'warn');
    }
  }

  async function flushOfflineOutbox() {
    const outbox = getOutboxLocal();
    if (outbox.length === 0) return;
    const remaining = [];
    for (const item of outbox) {
      try {
        const { ok, json } = await apiFetchJson('/api/applications', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item)
        });
        if (!ok || !json?.success) remaining.push(item);
      } catch (_) {
        remaining.push(item);
      }
    }
    localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify(remaining));
    updateOutboxBadge();
    await loadQueueList();
  }

  async function loadQueueList() {
    try {
      const room = ($('oaRoomCode').value || 'FC-101').trim().toUpperCase();
      const { ok, json } = await apiFetchJson(`/api/applications?room=${encodeURIComponent(room)}&limit=80&lite=1`);
      if (!ok || !json?.success) return;
      queueItemsCache = Array.isArray(json.applications) ? json.applications : [];
      try {
        const hashes = Array.isArray(json?.summary?.docHashes)
          ? json.summary.docHashes
          : queueItemsCache.map(a => a.canonicalDocNumber).filter(Boolean);
        localStorage.setItem(CLONE_DOC_HASHES_KEY, JSON.stringify(hashes));
      } catch (_) {}
      const activeCount = queueItemsCache.filter((a) => a.queueStatus === 'queued' || a.queueStatus === 'needs_fix' || a.queueStatus === 'in_progress').length;
      if ($('oaQueueCountBadge')) $('oaQueueCountBadge').textContent = toBnDigits(activeCount);

      const myName = ($('oaCollectorName').value || '').trim();
      const myFix = queueItemsCache.find((a) => a.queueStatus === 'needs_fix' && (!myName || a.collectorName === myName));
      if (myFix && myFix.appId !== activeAppId) {
        showBanner(
          $('oaNeedsFixBanner'),
          `⚠️ অপারেটর <b>${escapeHtml(myFix.applicantNameBn || myFix.canonicalDocNumber)}</b>-এর ফর্ম সংশোধনের জন্য ফেরত পাঠিয়েছেন: "${escapeHtml(myFix.fixNote || 'তথ্য যাচাই করুন')}" <button type="button" class="oa-btn oa-btn-warn oa-btn-sm" id="btnQuickLoadFix">✏️ এখনই ঠিক করুন</button>`,
          'warn'
        );
        const qBtn = $('btnQuickLoadFix');
        if (qBtn) qBtn.onclick = () => loadSingleApplication(myFix.appId);
      }

      const listEl = $('oaQueueList');
      if ($('oaQueueSummaryPill') && json?.summary) {
        const sm = json.summary;
        const accPart = sm.ocrAnalytics && sm.ocrAnalytics.totalTracked > 0 ? ` • 🎯 OCR: ${toBnDigits(sm.ocrAnalytics.accuracyPct)}%` : '';
        $('oaQueueSummaryPill').textContent = `কিউ: ${toBnDigits(sm.queued || 0)} • সংশোধন: ${toBnDigits(sm.needs_fix || 0)} • শেষ: ${toBnDigits(sm.submitted || 0)}${accPart}`;
      }
      if (!listEl) return;
      const visibleApps = activeQueueFilter === 'all'
        ? queueItemsCache
        : queueItemsCache.filter((a) => a.queueStatus === activeQueueFilter);
      if (visibleApps.length === 0) {
        listEl.innerHTML = '<div style="text-align:center; color:#64748b; font-size:0.8rem; padding:12px;">এই ফিল্টারে কোনো আবেদন নেই।</div>';
        return;
      }
      const stLabels = {
        queued: '⏳ কিউতে',
        in_progress: '✍️ এন্ট্রি চলছে',
        needs_fix: '⚠️ সংশোধন বাকি',
        submitted: '✅ সাবমিট শেষ',
        draft: '📝 ড্রাফট'
      };
      listEl.innerHTML = visibleApps.map((a) => `
        <div class="oa-queue-item">
          <div>
            <div style="font-weight:800; font-size:0.84rem;">${escapeHtml(a.applicantNameBn || 'নাম নেই')} <span class="oa-status-tag st-${escapeHtml(a.queueStatus)}">${stLabels[a.queueStatus] || a.queueStatus}</span></div>
            <div style="font-size:0.74rem; color:#475569;">ID: <b>${escapeHtml(a.canonicalDocNumber || '-')}</b> • সংগ্রহ: ${escapeHtml(a.collectorName || '-')} • সদস্য: ${toBnDigits(a.memberCount || 0)}জন ${a.govFamilyId ? `• Gov ID: <b>${escapeHtml(a.govFamilyId)}</b>` : ''}</div>
            ${a.fixNote ? `<div style="font-size:0.74rem; color:#b91c1c; font-weight:700;">নোট: ${escapeHtml(a.fixNote)}</div>` : ''}
          </div>
          <button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-load-app="${escapeHtml(a.appId)}">✏️ খুলুন</button>
        </div>
      `).join('');
    } catch (_) {}
  }

  // Event bindings
  function init() {
    hydrateDevicePairingFromUrl();
    updateNetPill();
    window.addEventListener('online', () => { updateNetPill(); flushOfflineOutbox(); });
    window.addEventListener('offline', updateNetPill);

    $('oaCollectorName').value = localStorage.getItem(STORAGE_KEYS.collector) || 'সজীব';
    $('oaRoomCode').value = localStorage.getItem(STORAGE_KEYS.room) || 'FC-101';
    if ($('oaCollectorToken')) $('oaCollectorToken').value = localStorage.getItem(STORAGE_KEYS.collectorToken) || '';
    const syncCollectorToEntry = () => {
      const colName = $('oaCollectorName').value.trim() || 'সজীব';
      localStorage.setItem(STORAGE_KEYS.collector, colName);
      if ($('s11EntryUser') && !$('s11EntryUser').dataset.userEdited) {
        $('s11EntryUser').value = colName;
      }
    };
    $('oaCollectorName').addEventListener('input', syncCollectorToEntry);
    $('oaCollectorName').addEventListener('change', syncCollectorToEntry);
    $('oaRoomCode').addEventListener('change', () => {
      localStorage.setItem(STORAGE_KEYS.room, ($('oaRoomCode').value || 'FC-101').trim().toUpperCase());
      loadQueueList();
    });

    // Device pairing & AI config controls
    if ($('oaGeminiKey')) $('oaGeminiKey').value = localStorage.getItem(STORAGE_KEYS.geminiKey) || '';
    if ($('oaDeepseekKey')) $('oaDeepseekKey').value = localStorage.getItem(STORAGE_KEYS.deepseekKey) || '';
    if ($('oaAiProvider')) $('oaAiProvider').value = localStorage.getItem(STORAGE_KEYS.aiProvider) || 'economy';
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
        if ($('oaCollectorToken')) localStorage.setItem(STORAGE_KEYS.collectorToken, ($('oaCollectorToken').value || '').trim());
        if ($('oaPairingHint')) $('oaPairingHint').textContent = '✅ এই ডিভাইসের AI সেটিংস ও টোকেন সংরক্ষিত হয়েছে!';
      });
    }
    if ($('btnCopyPairingLink')) {
      $('btnCopyPairingLink').addEventListener('click', async () => {
        localStorage.setItem(STORAGE_KEYS.geminiKey, ($('oaGeminiKey')?.value || '').trim());
        localStorage.setItem(STORAGE_KEYS.deepseekKey, ($('oaDeepseekKey')?.value || '').trim());
        localStorage.setItem(STORAGE_KEYS.aiProvider, $('oaAiProvider')?.value || 'economy');
        if ($('oaCollectorToken')) localStorage.setItem(STORAGE_KEYS.collectorToken, ($('oaCollectorToken').value || '').trim());
        const targetCol = ($('oaAssistantInviteName')?.value || '').trim() || $('oaCollectorName').value.trim();
        const link = buildDevicePairingUrl({
          collectorName: targetCol,
          shareKeys: Boolean($('oaShareApiKeysInLink')?.checked),
          token: ($('oaCollectorToken')?.value || '').trim()
        });
        if ($('oaInviteQrWrap') && $('oaInviteQrImg') && $('oaInviteUrlPreview')) {
          $('oaInviteQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(link)}`;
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
          if ($('oaPairingHint')) $('oaPairingHint').textContent = `✅ "${targetCol || 'সহকারী'}"-এর জন্য পেয়ারিং লিংক ও QR তৈরি হয়েছে!`;
        } catch (_) {
          if ($('oaPairingHint')) $('oaPairingHint').textContent = link;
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
      formWrap.addEventListener('input', (e) => { markStepEdited(e); scheduleDraftSaveAndReadiness(); });
      formWrap.addEventListener('change', (e) => { markStepEdited(e); scheduleDraftSaveAndReadiness(); });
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
        syncSelfMemberFromPrimary();
        const appGender = $('s1Gender')?.value || 'নারী';
        const appName = $('s2NameBn')?.value.trim() || '';
        const spName = $('s2SpouseBn')?.value.trim() || '';
        let touchedChild = false;
        membersList.forEach((m, idx) => {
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
        $('s2AutoIdentityWrap').classList.toggle('oa-hidden-auto');
        updateS2ScannedSummary();
      });
    }

    $('s1DocNumber').addEventListener('input', () => {
      updateCanonicalDocPreview();
      clearTimeout(dupCheckTimer);
      dupCheckTimer = setTimeout(() => checkDuplicateNid(true), 500);
      collectFormPayload();
    });
    $('s1Dob').addEventListener('input', () => { updateCanonicalDocPreview(); collectFormPayload(); });
    $('s1DocType').addEventListener('change', () => { updateCanonicalDocPreview(); collectFormPayload(); });
    $('btnCheckDupNid').addEventListener('click', () => checkDuplicateNid(false));

    $('s2Marital').addEventListener('change', updateSpouseVisibility);
    if ($('s2Mobile')) {
      $('s2Mobile').addEventListener('input', syncS2MobileDependents);
      $('s2Mobile').addEventListener('change', syncS2MobileDependents);
    }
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
    if ($('btnResetS4Sajib')) {
      $('btnResetS4Sajib').addEventListener('click', () => {
        applyDefaultSajibAddressToForm(true);
        collectFormPayload();
        showBanner($('oaSaveStatusBanner'), '✅ সজীব-পক্ষের ঠিকানা (পাংশা → কলিমহর → ওয়ার্ড নং ০৭, বসাকুষ্টিয়া, ৭৭২১) রিসেট হয়েছে।', 'ok');
      });
    }
    ['s4Division', 's4District', 's4AreaType', 's4Upazila', 's4SubLocation', 's4Union', 's4Ward', 's4Postcode', 's4Village'].forEach((id) => {
      if ($(id)) {
        $(id).addEventListener('input', () => {
          updatePermAddressVisibility();
          collectFormPayload();
        });
      }
    });
    document.querySelectorAll('[data-village-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('s4Village').value = btn.getAttribute('data-village-pick');
        if ($('s4PermSame').checked) updatePermAddressVisibility();
        collectFormPayload();
      });
    });

    ['s5Male', 's5Female', 's5Trans', 's5AbroadMale', 's5AbroadFemale', 's5AbroadTrans', 's5Mfs'].forEach((id) => {
      if (!$(id)) return;
      $(id).addEventListener('input', updateSection5Totals);
      $(id).addEventListener('change', updateSection5Totals);
    });
    if ($('s5Mfs')) $('s5Mfs').addEventListener('change', syncStep5MfsToStep6);
    $('s6AccountType').addEventListener('change', () => {
      const isBank = $('s6AccountType').value === 'ব্যাংক অ্যাকাউন্ট';
      const curBank = $('s6BankName').value.trim();
      if (isBank && (!curBank || ['নগদ', 'বিকাশ', 'রকেট', 'উপায়'].includes(curBank))) {
        $('s6BankName').value = 'সোনালী ব্যাংক';
      } else if (!isBank && (!curBank || curBank === 'সোনালী ব্যাংক')) {
        $('s6BankName').value = ($('s5Mfs').value && !['না', 'নেই', 'প্রযোজ্য নয়'].includes($('s5Mfs').value)) ? $('s5Mfs').value : 'নগদ';
      }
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
      $('s8Ethnic').value = 'না';
      $('s8Location').value = 'ইউনিয়ন/পল্লী এলাকায়';
      $('s8Ownership').value = 'নিজস্ব';
      if ($('s8Children')) { delete $('s8Children').dataset.userEdited; $('s8Children').value = '০'; }
      if ($('s8HeadEdu')) $('s8HeadEdu').value = 'নিরক্ষর';
      if ($('s8SpouseEdu')) { delete $('s8SpouseEdu').dataset.userEdited; $('s8SpouseEdu').value = 'নিরক্ষর'; }
      if ($('s8TotalLand')) $('s8TotalLand').value = '০.৫০ একর বা তার কম';
    if ($('s8Toilet')) $('s8Toilet').value = 'পিট/গর্ত';
      $('s8Kitchen').value = 'হ্যাঁ';
      $('s8Dining').value = 'না';
      $('s8Roof').value = 'টিন/কাঠ';
      $('s8Wall').value = 'টিন/কাঠের';
      $('s8Water').value = 'টিউবওয়েল';
      $('s8Toilet').value = 'পিট/গর্ত';
      $('s8Fuel').value = 'খড়/পাতা/তুষ/ভূষি';
      $('s8LpgKg').value = '০ কেজি';
      $('s8Electricity').value = 'জাতীয় গ্রিড';
      $('s8Labor').value = 'কৃষি খাতে শ্রম';
      $('s8Diesel').value = '০ কেজি';
      $('s8SafetyNet').value = 'না';
      syncSmartStep8Marital();
      syncSmartStep8Children();
      updateStep8Badge();
    });
    if ($('s8Rooms')) {
      $('s8Rooms').addEventListener('input', (e) => { if (e.isTrusted) $('s8Rooms').dataset.userEdited = 'true'; updateStep8Badge(); });
      $('s8Rooms').addEventListener('change', (e) => { if (e.isTrusted) $('s8Rooms').dataset.userEdited = 'true'; updateStep8Badge(); });
    }
    if ($('s8SpouseEdu')) $('s8SpouseEdu').addEventListener('change', () => { $('s8SpouseEdu').dataset.userEdited = 'true'; updateStep8Badge(); });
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
        const isLpg = $('s8Fuel').value.includes('এলপিজি');
        if (isLpg && /^[০0]\s*কেজি/i.test($('s8LpgKg').value.trim())) $('s8LpgKg').value = '১২ কেজি';
        else if (!isLpg) $('s8LpgKg').value = '০ কেজি';
        updateStep8Badge();
      });
    }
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
        if (memCard) memCard.classList.remove('collapsed');
        $('btnScanMemberCam')?.click();
      });
    }
    if ($('btnStep2AddMember')) {
      $('btnStep2AddMember').addEventListener('click', () => {
        const memCard = document.querySelector('[data-step="9"]');
        if (memCard) memCard.classList.remove('collapsed');
        $('btnAddMemberManual')?.click();
        memCard?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      });
    }
    if ($('btnAddSelfMember')) {
      $('btnAddSelfMember').addEventListener('click', () => {
        ensureMainApplicantAsMember1();
        renderMembers();
        syncMemberCountsToStep5();
        autoDistribute2500();
        collectFormPayload();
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
      membersList.push({
        nameBn: '', nameEn: '',
        fatherBn: nextRel === 'পুত্র' ? (appGender === 'পুরুষ' ? appName : spouseName) : '',
        motherBn: nextRel === 'পুত্র' ? (appGender === 'নারী' ? appName : spouseName) : '',
        relation: nextRel, docType: preferSpouse ? 'nid' : 'birth_certificate',
        docNum: '', dob: '', age: '', gender: nextGender, maritalStatus: preferSpouse ? 'বিবাহিত' : 'অবিবাহিত',
        literacy: preferSpouse ? 'কোনোটিই পারেন না' : 'পড়তে ও লিখতে পারেন',
        education: preferSpouse ? 'অক্ষরজ্ঞানহীন' : 'ছাত্র/ছাত্রী',
        isStudent: preferSpouse ? 'না' : 'হ্যাঁ',
        occupation: preferSpouse ? (nextGender === 'নারী' ? 'গৃহিণী' : 'কৃষি') : 'ছাত্র',
        annualIncome: '0', disability: 'না', govCardType: preferSpouse ? '' : 'উপবৃত্তি কার্ড (শিক্ষা)'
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
          if (age) membersList[idx].age = age;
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
        let needRender = smartSyncMemberEntry(membersList[idx], field);
        if ((field === 'motherBn' || field === 'fatherBn' || field === 'gender') && typeof isSamePersonName === 'function') {
          const appNameBn = $('s2NameBn')?.value.trim() || '';
          const appNameEn = $('s2NameEn')?.value.trim() || '';
          const appGender = normalizeBn($('s1Gender')?.value || 'নারী');
          const m = membersList[idx];
          const childRel = m.gender === 'নারী' ? 'কন্যা' : 'পুত্র';
          const matchedMother = Boolean(m.motherBn && appNameBn && isSamePersonName(m.motherBn, appNameBn, m.motherEn || '', appNameEn));
          const matchedFather = Boolean(appGender.includes('পুরুষ') && m.fatherBn && appNameBn && isSamePersonName(m.fatherBn, appNameBn, m.fatherEn || '', appNameEn));
          if ((matchedMother || matchedFather) && m.relation !== childRel) {
            m.relation = childRel;
            smartSyncMemberEntry(m, 'relation');
            needRender = true;
          }
        }
        if (needRender) renderMembers();
        if (field === 'gender' || field === 'relation') syncMemberCountsToStep5();
        if (field === 'dob' || field === 'age') syncSmartStep8Children();
        if (field === 'safetyNet' || field === 'govCardType') {
          const anyMemSafety = membersList.some((m) => m.safetyNet === 'হ্যাঁ');
          if (anyMemSafety && $('s8SafetyNet') && $('s8SafetyNet').value === 'না') $('s8SafetyNet').value = 'হ্যাঁ';
        }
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
    $('btnScanApplicantFile').addEventListener('click', () => $('oaOcrFileInput').click());
    $('oaOcrFileInput').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      e.target.value = '';
      if (f.type === 'application/pdf') {
        const reader = new FileReader();
        reader.onload = () => runOcrForDataUrl(reader.result, 'applicant');
        reader.readAsDataURL(f);
      } else {
        const dataUrl = await compressImageFile(f, 1440, 1440, 0.86, 650 * 1024);
        runOcrForDataUrl(dataUrl, 'applicant');
      }
    });

    $('btnScanMemberFile').addEventListener('click', () => $('oaMemberFileInput').click());
    $('oaMemberFileInput').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;
      e.target.value = '';
      const readOcrInput = (file) => (
        file.type === 'application/pdf'
          ? new Promise((res, rej) => {
            const reader = new FileReader();
            reader.onload = () => res(reader.result);
            reader.onerror = () => rej(new Error('PDF পড়া যায়নি'));
            reader.readAsDataURL(file);
          })
          : compressImageFile(file, 1440, 1440, 0.86, 650 * 1024)
      );
      if (files.length === 1) {
        const dataUrl = await readOcrInput(files[0]);
        runOcrForDataUrl(dataUrl, 'member');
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
            const dataUrl = await readOcrInput(file);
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

    async function startLiveOcrCamera(target = 'applicant') {
      camTarget = target;
      const box = $('oaCamBox');
      let step9Bar = $('oaStep9CamActionBar');
      if (target === 'member' && $('oaStep9CamAnchor') && box) {
        $('oaStep9CamAnchor').appendChild(box);
        if (!step9Bar) {
          step9Bar = document.createElement('div');
          step9Bar.id = 'oaStep9CamActionBar';
          step9Bar.className = 'oa-chips';
          step9Bar.style.marginTop = '6px';
          step9Bar.innerHTML = '<button type="button" class="oa-btn oa-btn-warn oa-btn-sm" data-cam-proxy="snap">⚡ সদস্যের ছবি তুলুন</button><button type="button" class="oa-btn oa-btn-outline oa-btn-sm" data-cam-proxy="close">✕ ক্যামেরা বন্ধ</button>';
          step9Bar.addEventListener('click', (ev) => {
            const act = ev.target.closest('[data-cam-proxy]')?.getAttribute('data-cam-proxy');
            if (act === 'snap') $('btnSnapCam')?.click();
            if (act === 'close') $('btnCloseCam')?.click();
          });
          $('oaStep9CamAnchor').appendChild(step9Bar);
        }
        step9Bar.style.display = 'flex';
      } else if (box && $('oaOcrStatus')?.parentNode) {
        if (step9Bar) step9Bar.style.display = 'none';
        $('oaOcrStatus').parentNode.insertBefore(box, $('oaOcrStatus'));
      }
      try {
        camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }
        });
        $('oaVideo').srcObject = camStream;
        box.style.display = 'block';
        $('btnSnapCam').style.display = 'inline-flex';
        $('btnCloseCam').style.display = 'inline-flex';
      } catch (err) {
        alert('ক্যামেরা চালু করা যায়নি: ' + err.message);
      }
    }
    $('btnScanApplicantCam').addEventListener('click', () => startLiveOcrCamera('applicant'));
    if ($('btnScanMemberCam')) {
      $('btnScanMemberCam').addEventListener('click', () => {
        if ($('btnScanMemberFile')?.closest('.oa-step-card')) {
          // Capture snap button also stays accessible at top or auto-triggers in member flow
        }
        startLiveOcrCamera('member');
      });
    }
    $('btnCloseCam').addEventListener('click', () => {
      if (camStream) camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
      $('oaCamBox').style.display = 'none';
      $('btnSnapCam').style.display = 'none';
      $('btnCloseCam').style.display = 'none';
      if ($('oaStep9CamActionBar')) $('oaStep9CamActionBar').style.display = 'none';
    });
    $('btnSnapCam').addEventListener('click', () => {
      const vid = $('oaVideo');
      if (!vid.videoWidth) return;
      const maxEdge = 1600;
      const scale = Math.min(1, maxEdge / Math.max(vid.videoWidth, vid.videoHeight));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(vid.videoWidth * scale));
      cv.height = Math.max(1, Math.round(vid.videoHeight * scale));
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if ('filter' in ctx) ctx.filter = 'contrast(1.10) brightness(1.03) saturate(1.04)';
      ctx.drawImage(vid, 0, 0, cv.width, cv.height);
      if ('filter' in ctx) ctx.filter = 'none';
      const dataUrl = cv.toDataURL('image/jpeg', 0.86);
      const curTarget = camTarget;
      $('btnCloseCam').click();
      runOcrForDataUrl(dataUrl, curTarget);
    });

    // Photos Step 3
    const photoInputs = { photo: ['inpPhoto', 'photoData', 360, 440], signature: ['inpSignature', 'signatureData', 360, 160], house: ['inpHouse', 'houseData', 600, 400] };
    document.querySelectorAll('[data-pick-photo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-pick-photo');
        const cfg = photoInputs[key];
        if (cfg && $(cfg[0])) $(cfg[0]).click();
      });
    });
    Object.values(photoInputs).forEach(([inpId, dataKey, w, h]) => {
      $(inpId).addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        e.target.value = '';
        activeMedia[dataKey] = await compressImageFile(f, w, h, 0.68);
        updatePhotoPreviews();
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

    $('btnCaptureGps').addEventListener('click', () => {
      if (!navigator.geolocation) return alert('ব্রাউজারে GPS নেই।');
      $('s11GpsDisplay').value = 'লোকেশন ধরা হচ্ছে...';
      let bestSample = null;
      let samples = 0;
      let watchId = null;
      let settled = false;

      const commitSample = (loc) => {
        activeGps = loc;
        $('s11GpsDisplay').value = formatGpsDisplayText(activeGps);
        updateReadinessAndCollect();
      };

      const finish = (errMsg = '') => {
        if (settled) return;
        settled = true;
        if (watchId !== null) {
          try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
          watchId = null;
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
              watchId = null;
            }
            if (err?.code === 1) finish('⚠️ GPS পারমিশন বন্ধ — ব্রাউজার থেকে Allow দিন');
            else runNetworkFallback(err);
          },
          { enableHighAccuracy: true, timeout: 9000, maximumAge: 15000 }
        );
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
        $('oaQueueFilters').querySelectorAll('[data-q-filter]').forEach((b) => {
          b.className = `oa-btn ${b === btn ? 'oa-btn-primary' : 'oa-btn-outline'} oa-btn-sm`;
        });
        loadQueueList();
      });
    }

    // Queue panel & Save actions
    $('btnToggleQueueList').addEventListener('click', () => {
      const p = $('oaQueuePanel');
      const show = p.style.display === 'none';
      p.style.display = show ? 'block' : 'none';
      if (show) loadQueueList();
    });
    $('btnRefreshQueue').addEventListener('click', loadQueueList);
    $('oaQueueList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-load-app]');
      if (btn) loadSingleApplication(btn.getAttribute('data-load-app'));
    });

    $('btnNewBlankForm').addEventListener('click', resetBlankForm);
    $('btnSaveDraft').addEventListener('click', () => submitApplication('draft'));
    $('btnSendToQueue').addEventListener('click', () => submitApplication('queued'));
    $('btnFlushOffline').addEventListener('click', flushOfflineOutbox);

    // Hydrate from ?edit=<appId> or saved local draft
    updatePermAddressVisibility();
    updateOutboxBadge();
    updateSection5Totals();
    updateStep10Total();
    ensureMainApplicantAsMember1({ syncPrimary: true });
    renderMembers();
    loadQueueList();
    setInterval(loadQueueList, 12000);

    const params = new URLSearchParams(window.location.search);
    const editId = params.get('edit');
    if (editId) {
      loadSingleApplication(editId);
    } else {
      try {
        const savedDraft = JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) || 'null');
        if (savedDraft && savedDraft.payload) {
          const s4Old = savedDraft.payload.step4 || {};
          if (!savedDraft.app_id && !savedDraft.canonical_doc_number && (s4Old.union === 'কসবামাজাইল' || s4Old.ward === '০৩')) {
            savedDraft.payload.step4 = {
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
          applyApplicationToForm(savedDraft, savedDraft.media || null);
        }
      } catch (_) {}
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
