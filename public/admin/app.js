// FamilyCard Zero-Trust Admin Control Panel (/admin)
(() => {
  'use strict';

  const SESSION_KEY = 'fc_admin_session_token_v1';
  const SESSION_EXP_KEY = 'fc_admin_session_exp_v1';

  const state = {
    sessionToken: '',
    sessionExpMs: 0,
    overview: null,
    config: null,
    rooms: [],
    sessions: [],
    apps: [],
    houses: [],
    selectedAppIds: new Set(),
    telemetry: null,
    activeTab: 'overview'
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fmtTime(msOrIso) {
    if (!msOrIso) return '—';
    const d = typeof msOrIso === 'number' ? new Date(msOrIso) : new Date(String(msOrIso));
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('bn-BD', { hour12: true, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}মি ${r}সে` : `${r}সে`;
  }

  let toastTimer = null;
  function showToast(msg, isError = false) {
    const el = $('adminToast');
    if (!el) return;
    el.textContent = msg;
    el.className = isError ? 'toast err' : 'toast';
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3800);
  }

  function loadStoredSession() {
    try {
      const tok = sessionStorage.getItem(SESSION_KEY) || '';
      const exp = Number(sessionStorage.getItem(SESSION_EXP_KEY) || 0);
      if (tok && exp > Date.now() + 5000) {
        state.sessionToken = tok;
        state.sessionExpMs = exp;
        return true;
      }
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_EXP_KEY);
    } catch (_) {}
    state.sessionToken = '';
    state.sessionExpMs = 0;
    return false;
  }

  function saveStoredSession(token, expMs) {
    state.sessionToken = token;
    state.sessionExpMs = Number(expMs || 0);
    try {
      sessionStorage.setItem(SESSION_KEY, token);
      sessionStorage.setItem(SESSION_EXP_KEY, String(state.sessionExpMs));
    } catch (_) {}
  }

  function clearStoredSession() {
    state.sessionToken = '';
    state.sessionExpMs = 0;
    try {
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_EXP_KEY);
    } catch (_) {}
  }

  async function adminApi(path, opts = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    };
    if (state.sessionToken && !opts.skipAuth) {
      headers['x-admin-session'] = state.sessionToken;
    }
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const data = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
    if ((res.status === 401 || res.status === 403) && !opts.skipAuth) {
      clearStoredSession();
      showLoginGate('সেশনের মেয়াদ শেষ হয়েছে বা বাতিল করা হয়েছে — আবার লগইন করুন।');
      throw new Error(data.error || 'অ্যাডমিন সেশন বাতিল হয়েছে।');
    }
    if (!res.ok || data.success === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function showLoginGate(errorText = '') {
    $('adminApp').style.display = 'none';
    $('adminLoginGate').style.display = 'flex';
    const errEl = $('adminLoginError');
    if (errorText) {
      errEl.textContent = errorText;
      errEl.style.display = 'block';
    } else {
      errEl.style.display = 'none';
    }
  }

  function showAdminShell() {
    $('adminLoginGate').style.display = 'none';
    $('adminApp').style.display = 'block';
    updateSessionCountdown();
  }

  function updateSessionCountdown() {
    const el = $('adminSessionCountdown');
    if (!el || !state.sessionExpMs) return;
    const remMs = Math.max(0, state.sessionExpMs - Date.now());
    const mins = Math.floor(remMs / 60000);
    el.textContent = mins > 0 ? `⏱️ সেশন বাকি: ${Math.floor(mins / 60)}ঘ ${mins % 60}মি` : '⏱️ মেয়াদ শেষ';
  }

  // ==================== MODAL HELPERS ====================
  function openModal(title, bodyHtml, footHtml = '') {
    $('adminModalTitle').textContent = title;
    $('adminModalBody').innerHTML = bodyHtml;
    $('adminModalFoot').innerHTML = footHtml;
    $('adminModalOverlay').style.display = 'flex';
  }
  function closeModal() {
    $('adminModalOverlay').style.display = 'none';
  }

  // ==================== TAB NAVIGATION ====================
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('#adminNav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `tab-${tabName}`);
    });
    if (tabName === 'data' && state.apps.length === 0) loadMasterApps();
    if (tabName === 'telemetry' && !state.telemetry) loadTelemetry();
  }

  // ==================== OVERVIEW & CONFIG RENDER ====================
  async function loadOverview() {
    $('adminStatusLine').textContent = 'সার্ভার থেকে লাইভ ডাটা লোড হচ্ছে...';
    try {
      const data = await adminApi('/api/admin/overview');
      state.overview = data;
      state.config = data.config;
      state.rooms = data.rooms || [];
      state.sessions = data.sessions || [];
      $('adminStatusLine').textContent = `সর্বশেষ সিঙ্ক: ${fmtTime(data.serverTime)} • Clone v${data.envStatus?.cloneAppVersion || '3.2.0'}`;
      renderOverview();
      renderRemoteConfigForm();
      renderRoomsTab();
      renderSessionsTab();
      populateRoomSelects();
      renderBannerPreview();
      renderMaintenanceTab();
    } catch (err) {
      $('adminStatusLine').textContent = `ত্রুটি: ${err.message}`;
      showToast(err.message, true);
    }
  }

  function renderOverview() {
    const ov = state.overview;
    if (!ov) return;
    $('ovConfigVerChip').textContent = `Config v${ov.config?.configVer || 1}`;
    const byS = ov.appStats?.byStatus || {};
    $('kpiTotalApps').textContent = ov.appStats?.total ?? 0;
    $('kpiAppsBreakdown').textContent = `সাবমিট: ${byS.submitted || 0} • কিউ: ${byS.queued || 0} • চলমান: ${(byS.in_progress || 0) + (byS.claimed || 0)} • ড্রাফট: ${byS.draft || 0} • ফিক্স: ${byS.needs_fix || 0}`;

    $('kpiTotalHouses').textContent = ov.houseStats?.total ?? 0;
    $('kpiHousesBreakdown').textContent = `GPS আছে: ${ov.houseStats?.withGps || 0} • কার্ড: ${ov.houseStats?.cardCount || 0}`;

    const totalOnline = (ov.rooms || []).reduce((acc, r) => acc + Number(r.onlinePeers || 0), 0);
    $('kpiRoomsOnline').textContent = `${(ov.rooms || []).length} রুম / ${totalOnline} অনলাইন`;
    $('kpiSessionsCount').textContent = `সক্রিয় ডিভাইস সেশন: ${(ov.sessions || []).length}টি`;

    const totalIdxBytes = (ov.r2Stats?.indexes || []).reduce((acc, i) => acc + Number(i.size || 0), 0);
    $('kpiR2Size').textContent = fmtBytes(totalIdxBytes);
    const bloatWarn = (ov.houseStats?.indexBytes || 0) > 1024 * 1024;
    $('kpiR2Health').textContent = bloatWarn
      ? `⚠️ houses_compact (${fmtBytes(ov.houseStats.indexBytes)}) কম্প্যাক্ট প্রয়োজন`
      : `✅ ইনডেক্স অপ্টিমাইজড (${(ov.r2Stats?.backupArtifacts || []).length} ব্যাকআপ)`;

    // Quick kill-switches
    const cfg = ov.config || {};
    const quickItems = [
      { key: 'surfaces.web', label: '🌐 মূল ওয়েব ড্যাশবোর্ড', val: cfg.surfaces?.web !== false },
      { key: 'surfaces.clone', label: '📱 Clone App (ফিল্ড সার্ভে)', val: cfg.surfaces?.clone !== false },
      { key: 'surfaces.bookmarklet', label: '🔖 Bookmarklet অটোপাইলট', val: cfg.surfaces?.bookmarklet !== false },
      { key: 'surfaces.extension', label: '🧩 Chrome Extension', val: cfg.surfaces?.extension !== false },
      { key: 'ai.serverOcrEnabled', label: '📷 সার্ভার NID OCR API', val: cfg.ai?.serverOcrEnabled !== false },
      { key: 'features.allowNewSubmissions', label: '📝 নতুন আবেদন জমা', val: cfg.features?.allowNewSubmissions !== false }
    ];
    $('ovQuickSwitches').innerHTML = quickItems.map((it) => `
      <label class="switch-row">
        <div><b>${esc(it.label)}</b><small>${it.val ? '🟢 চালু আছে' : '🔴 বন্ধ (রক্ষণাবেক্ষণ)'}</small></div>
        <input type="checkbox" data-quick-toggle="${esc(it.key)}" ${it.val ? 'checked' : ''}>
      </label>
    `).join('');

    $('ovQuickSwitches').querySelectorAll('input[data-quick-toggle]').forEach((inp) => {
      inp.addEventListener('change', async () => {
        const [group, field] = inp.dataset.quickToggle.split('.');
        const nextCfg = JSON.parse(JSON.stringify(state.config || {}));
        nextCfg[group] = { ...(nextCfg[group] || {}), [field]: inp.checked };
        try {
          const res = await adminApi('/api/admin/config', { method: 'PUT', body: { config: nextCfg } });
          state.config = res.config;
          state.overview.config = res.config;
          renderOverview();
          renderRemoteConfigForm();
          showToast(`✅ ${group}.${field} → ${inp.checked ? 'চালু' : 'বন্ধ'} করা হয়েছে!`);
        } catch (err) {
          inp.checked = !inp.checked;
          showToast(err.message, true);
        }
      });
    });

    // Env status
    const env = ov.envStatus || {};
    $('ovEnvMode').textContent = env.environment || 'production';
    const envRows = [
      ['GEMINI_API_KEY', env.hasGeminiKey],
      ['DEEPSEEK_API_KEY', env.hasDeepSeekKey],
      ['FC_ADMIN_TOKEN', env.hasAdminToken],
      ['Cloudflare R2 (FC_MEDIA)', env.hasR2Storage],
      ['ENV কনফিগার্ড রুম', `${env.envRoomCount || 0}টি`]
    ];
    $('ovEnvChecks').innerHTML = envRows.map(([k, v]) => `
      <div class="kv-row">
        <span>${esc(k)}</span>
        ${typeof v === 'boolean'
          ? `<span class="chip ${v ? 'chip-ok' : 'chip-danger'}">${v ? '✅ সংযুক্ত' : '❌ অনুপস্থিত'}</span>`
          : `<span class="chip chip-info">${esc(v)}</span>`}
      </div>
    `).join('');

    // Recent audit
    const audits = ov.auditLogs || [];
    $('ovRecentAudit').innerHTML = audits.length
      ? `<table><thead><tr><th>সময়</th><th>অ্যাকশন</th><th>টার্গেট</th><th>বিবরণ</th></tr></thead><tbody>${
          audits.slice(0, 10).map((a) => `<tr><td>${esc(fmtTime(a.ts || a.iso))}</td><td><code>${esc(a.action)}</code></td><td>${esc(a.target)}</td><td>${esc(a.detail)}</td></tr>`).join('')
        }</tbody></table>`
      : '<p class="help-text">এখনও কোনো অডিট রেকর্ড নেই।</p>';
  }

  function renderRemoteConfigForm() {
    const c = state.config;
    if (!c) return;
    $('cfgSurfWeb').checked = c.surfaces?.web !== false;
    $('cfgSurfClone').checked = c.surfaces?.clone !== false;
    $('cfgSurfBookmarklet').checked = c.surfaces?.bookmarklet !== false;
    $('cfgSurfExtension').checked = c.surfaces?.extension !== false;
    $('cfgMaintenanceMsg').value = c.maintenanceMessage || '';

    $('cfgFeatOcr').checked = c.features?.ocrEnabled !== false;
    $('cfgFeatAutopilot').checked = c.features?.autoPilot !== false;
    $('cfgFeatSupervisor').checked = c.features?.aiSupervisor !== false;
    $('cfgFeatRadar').checked = c.features?.nearbyRadar !== false;
    $('cfgFeatCsv').checked = c.features?.csvExport !== false;
    $('cfgFeatAutoDraft').checked = c.features?.autoDraftCloud !== false;
    $('cfgFeatAllowSub').checked = c.features?.allowNewSubmissions !== false;

    $('cfgAiProvider').value = c.ai?.defaultProvider || 'economy';
    $('cfgAiModel').value = c.ai?.defaultGeminiModel || 'gemini-3.1-flash-lite';
    $('cfgMaxOcr').value = c.ai?.maxOcrPerHour || 60;
    $('cfgServerOcr').checked = c.ai?.serverOcrEnabled !== false;
    $('cfgForceProvider').checked = Boolean(c.ai?.forceProvider);

    $('cfgDefDiv').value = c.defaults?.division || '';
    $('cfgDefDist').value = c.defaults?.district || '';
    $('cfgDefUpz').value = c.defaults?.upazila || '';
    $('cfgDefUni').value = c.defaults?.union || '';
    $('cfgDefWard').value = c.defaults?.ward || '';
    $('cfgDefVillages').value = Array.isArray(c.defaults?.villages) ? c.defaults.villages.join(', ') : '';
    $('cfgMinBmVer').value = c.versions?.minBookmarkletVersion || '';
    $('cfgMinCloneVer').value = c.versions?.minCloneVersion || '';
  }

  async function saveRemoteConfigFromForm() {
    const nextCfg = {
      ...(state.config || {}),
      surfaces: {
        web: $('cfgSurfWeb').checked,
        clone: $('cfgSurfClone').checked,
        bookmarklet: $('cfgSurfBookmarklet').checked,
        extension: $('cfgSurfExtension').checked
      },
      maintenanceMessage: $('cfgMaintenanceMsg').value.trim(),
      features: {
        ocrEnabled: $('cfgFeatOcr').checked,
        autoPilot: $('cfgFeatAutopilot').checked,
        aiSupervisor: $('cfgFeatSupervisor').checked,
        nearbyRadar: $('cfgFeatRadar').checked,
        csvExport: $('cfgFeatCsv').checked,
        autoDraftCloud: $('cfgFeatAutoDraft').checked,
        allowNewSubmissions: $('cfgFeatAllowSub').checked
      },
      ai: {
        defaultProvider: $('cfgAiProvider').value,
        defaultGeminiModel: $('cfgAiModel').value,
        maxOcrPerHour: Number($('cfgMaxOcr').value || 60),
        serverOcrEnabled: $('cfgServerOcr').checked,
        forceProvider: $('cfgForceProvider').checked
      },
      defaults: {
        division: $('cfgDefDiv').value.trim(),
        district: $('cfgDefDist').value.trim(),
        upazila: $('cfgDefUpz').value.trim(),
        union: $('cfgDefUni').value.trim(),
        ward: $('cfgDefWard').value.trim(),
        villages: $('cfgDefVillages').value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
      },
      versions: {
        minBookmarkletVersion: $('cfgMinBmVer').value.trim(),
        minCloneVersion: $('cfgMinCloneVer').value.trim()
      }
    };
    const btn = $('btnSaveRemoteConfig');
    btn.disabled = true;
    try {
      const res = await adminApi('/api/admin/config', { method: 'PUT', body: { config: nextCfg } });
      state.config = res.config;
      if (state.overview) state.overview.config = res.config;
      renderOverview();
      renderRemoteConfigForm();
      showToast(`✅ রিমোট কনফিগ (v${res.config.configVer}) সেভ ও সব রুমে পুশ হয়েছে!`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  // ==================== ROOMS & TOKENS ====================
  function renderRoomsTab() {
    const wrap = $('roomsListWrap');
    if (!wrap) return;
    if (!state.rooms.length) {
      wrap.innerHTML = '<div class="card"><p class="help-text">কোনো রুম পাওয়া যায়নি।</p></div>';
      return;
    }
    wrap.innerHTML = state.rooms.map((r) => `
      <div class="room-card ${r.paused ? 'paused' : ''}">
        <div class="room-head">
          <div>
            <div class="room-code">🔑 ${esc(r.room)} ${r.label ? `<span style="font-size:13px;color:#475569;font-weight:600;">— ${esc(r.label)}</span>` : ''}</div>
            <div style="font-size:11.5px;color:#64748b;">শেষ অ্যাক্টিভিটি: ${esc(fmtTime(r.lastActivityMs))}</div>
          </div>
          <span class="chip ${r.paused ? 'chip-danger' : 'chip-ok'}">${r.paused ? '⏸️ স্থগিত' : '🟢 সক্রিয়'}</span>
        </div>
        <div class="room-meta">
          <span class="chip chip-info">📝 আবেদন: ${r.appCount}</span>
          <span class="chip chip-ok">📡 অনলাইন: ${r.onlinePeers}</span>
          <span class="chip">🔐 ENV টোকেন: ${r.envTokenCount}</span>
          <span class="chip">⚡ ডাইনামিক টোকেন: ${r.dynamicTokenCount}</span>
          ${r.isStrayTestRoom ? '<span class="chip chip-warn">🧪 টেস্ট রুম</span>' : ''}
        </div>
        <div class="token-list">
          ${(r.dynamicTokens || []).map((t) => `
            <div class="token-pill">
              <span>${esc(t)}</span>
              <div style="display:flex;gap:4px;">
                <button type="button" class="btn btn-xs btn-ghost" data-copy-text="${esc(t)}">📋</button>
                <button type="button" class="btn btn-xs btn-danger" data-room-act="remove_token" data-room="${esc(r.room)}" data-token="${esc(t)}">✕</button>
              </div>
            </div>
          `).join('') || '<small style="color:#64748b;">কোনো ডাইনামিক টোকেন নেই (ENV টোকেন ব্যবহৃত হচ্ছে)।</small>'}
        </div>
        <div class="room-actions">
          <button type="button" class="btn btn-xs btn-primary" data-room-act="mint_pairing" data-room="${esc(r.room)}">📲 পেয়ারিং QR</button>
          <button type="button" class="btn btn-xs btn-ghost" data-room-act="generate_token" data-room="${esc(r.room)}">✨ নতুন টোকেন</button>
          <button type="button" class="btn btn-xs ${r.paused ? 'btn-success' : 'btn-warning'}" data-room-act="toggle_pause" data-room="${esc(r.room)}" data-paused="${r.paused ? '0' : '1'}">${r.paused ? '▶️ চালু করুন' : '⏸️ স্থগিত করুন'}</button>
          <button type="button" class="btn btn-xs btn-danger" data-room-act="revoke_sessions" data-room="${esc(r.room)}">🚪 সব সেশন বাতিল</button>
          ${!r.hasEnvTokens ? `<button type="button" class="btn btn-xs btn-danger" data-room-act="delete_room" data-room="${esc(r.room)}">🗑️ মুছুন</button>` : ''}
        </div>
      </div>
    `).join('');

    wrap.querySelectorAll('[data-copy-text]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigator.clipboard?.writeText(btn.dataset.copyText).then(() => showToast('📋 কপি হয়েছে!'));
      });
    });

    wrap.querySelectorAll('[data-room-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.roomAct;
        const room = btn.dataset.room;
        try {
          if (act === 'mint_pairing') {
            const collectorName = prompt(`"${room}" রুমের পেয়ারিং কোডে সহকারীর নাম (ঐচ্ছিক):`, '') ?? '';
            const res = await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'mint_pairing', room, collectorName } });
            // Never transmit live single-use pairing secrets (?pair=CODE) to third-party QR servers
            const safeQrUrl = `${location.origin}/online-application-family-card/?room=${encodeURIComponent(room)}${collectorName ? `&collector=${encodeURIComponent(collectorName)}` : ''}`;
            const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(safeQrUrl)}`;
            openModal(
              `📲 পেয়ারিং কোড — ${room}`,
              `<div class="qr-box">
                <img src="${esc(qrUrl)}" alt="Room QR" width="220" height="220">
                <div style="font-size:22px;font-weight:800;letter-spacing:0.12em;color:#0b1e3b;">${esc(res.code)}</div>
                <small style="color:#475569;">মেয়াদ: ৫ মিনিট (${esc(fmtTime(res.expiresAtMs))}) · নিরাপত্তার জন্য QR-এ পেয়ারিং কোড নেই; নিচের লিংক বা কোড দিন</small>
                <input type="text" id="adminPairUrlInput" readonly value="${esc(res.pairUrl)}">
              </div>`,
              `<button type="button" class="btn btn-primary" id="btnCopyPairUrl">📋 লিংক কপি</button>
               <button type="button" class="btn btn-ghost" id="btnCloseQrModal">বন্ধ করুন</button>`
            );
            $('adminPairUrlInput')?.addEventListener('click', (e) => e.currentTarget.select());
            $('btnCopyPairUrl')?.addEventListener('click', () => navigator.clipboard?.writeText(res.pairUrl).then(() => showToast('📋 পেয়ারিং লিংক কপি হয়েছে!')));
            $('btnCloseQrModal')?.addEventListener('click', closeModal);
            return;
          }
          if (act === 'generate_token') {
            const res = await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'generate_token', room } });
            showToast(`✨ নতুন টোকেন তৈরি হয়েছে: ${res.generatedToken}`);
          } else if (act === 'remove_token') {
            if (!confirm(`"${room}" রুম থেকে এই ডাইনামিক টোকেন মুছবেন?`)) return;
            await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'remove_token', room, token: btn.dataset.token } });
            showToast('🗑️ ডাইনামিক টোকেন মুছে ফেলা হয়েছে।');
          } else if (act === 'toggle_pause') {
            const paused = btn.dataset.paused === '1';
            await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'toggle_pause', room, paused } });
            showToast(paused ? `⏸️ রুম ${room} স্থগিত করা হয়েছে।` : `▶️ রুম ${room} পুনরায় চালু হয়েছে।`);
          } else if (act === 'revoke_sessions') {
            if (!confirm(`"${room}" রুমের সকল সংযুক্ত ডিভাইস লগআউট করবেন?`)) return;
            const res = await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'revoke_sessions', room } });
            showToast(`🚪 ${room}-এর ${res.kicked}টি সেশন বাতিল করা হয়েছে।`);
          } else if (act === 'delete_room') {
            if (!confirm(`রুম "${room}" স্থায়ীভাবে মুছে ফেলবেন?`)) return;
            await adminApi(`/api/admin/rooms?room=${encodeURIComponent(room)}`, { method: 'DELETE' });
            showToast(`🗑️ রুম ${room} মুছে ফেলা হয়েছে।`);
          }
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  // ==================== SESSIONS & COLLECTORS ====================
  function renderSessionsTab() {
    $('sessionsCountBadge').textContent = state.sessions.length;
    const wrap = $('sessionsTableWrap');
    wrap.innerHTML = state.sessions.length
      ? `<table><thead><tr><th>রুম</th><th>সহকারী</th><th>স্কোপ</th><th>তৈরির সময়</th><th>মেয়াদ</th><th>অ্যাকশন</th></tr></thead><tbody>${
          state.sessions.map((s) => `
            <tr>
              <td><b>${esc(s.room)}</b></td>
              <td>${esc(s.collectorName || '(নাম নেই)')}</td>
              <td><code>${esc((s.scopes || []).join(', '))}</code></td>
              <td>${esc(fmtTime(s.createdAtMs))}</td>
              <td>${esc(fmtTime(s.expiresAtMs))}</td>
              <td><button type="button" class="btn btn-xs btn-danger" data-kick-hash="${esc(s.tokenHash)}">🥾 কিক</button></td>
            </tr>
          `).join('')
        }</tbody></table>`
      : '<p class="help-text">বর্তমানে কোনো সক্রিয় ডিভাইস সেশন নেই।</p>';

    wrap.querySelectorAll('[data-kick-hash]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminApi(`/api/admin/sessions?hash=${encodeURIComponent(btn.dataset.kickHash)}`, { method: 'DELETE' });
          showToast('🥾 ডিভাইস সেশন বিচ্ছিন্ন করা হয়েছে!');
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    // Collector Access per room
    const colWrap = $('collectorAccessWrap');
    colWrap.innerHTML = state.rooms.map((r) => `
      <div class="room-card">
        <div class="room-head">
          <div class="room-code">${esc(r.room)}</div>
          <span class="chip">${(r.blockedCollectors || []).length} জন স্থগিত</span>
        </div>
        <div style="font-size:12.5px;">
          <b>অনলাইন পিয়ার:</b> ${(r.peers || []).map((p) => `${esc(p.name)} (${esc(p.client)})`).join(', ') || 'কেউ অনলাইন নেই'}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:5px;">
          ${(r.blockedCollectors || []).map((b) => `
            <span class="chip chip-danger">${esc(b)} <button type="button" style="border:none;background:none;color:inherit;cursor:pointer;font-weight:800;" data-unblock-col="${esc(b)}" data-room="${esc(r.room)}">✕</button></span>
          `).join('') || '<small style="color:#64748b;">কেউ ব্লক নেই।</small>'}
        </div>
        <div style="display:flex;gap:6px;">
          <input type="text" placeholder="সহকারীর নাম ব্লক করুন..." data-block-input="${esc(r.room)}">
          <button type="button" class="btn btn-sm btn-danger" data-block-btn="${esc(r.room)}">🚫 ব্লক</button>
        </div>
      </div>
    `).join('');

    colWrap.querySelectorAll('[data-block-btn]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const room = btn.dataset.blockBtn;
        const inp = colWrap.querySelector(`[data-block-input="${CSS.escape(room)}"]`);
        const name = String(inp?.value || '').trim();
        if (!name) return;
        const curRoom = state.rooms.find((x) => x.room === room);
        const nextList = Array.from(new Set([...(curRoom?.blockedCollectors || []), name]));
        try {
          await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'set_blocked_collectors', room, blocked: nextList } });
          showToast(`🚫 "${name}"-কে ${room} থেকে স্থগিত করা হয়েছে।`);
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    colWrap.querySelectorAll('[data-unblock-col]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const room = btn.dataset.room;
        const name = btn.dataset.unblockCol;
        const curRoom = state.rooms.find((x) => x.room === room);
        const nextList = (curRoom?.blockedCollectors || []).filter((x) => x !== name);
        try {
          await adminApi('/api/admin/rooms', { method: 'POST', body: { action: 'set_blocked_collectors', room, blocked: nextList } });
          showToast(`✅ "${name}"-কে আনব্লক করা হয়েছে।`);
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  // ==================== MASTER DATA (APPS & HOUSES) ====================
  function populateRoomSelects() {
    const opts = '<option value="">সকল রুম</option>' + state.rooms.map((r) => `<option value="${esc(r.room)}">${esc(r.room)}</option>`).join('');
    ['filterAppsRoom', 'filterHousesRoom'].forEach((id) => {
      const sel = $(id);
      if (!sel) return;
      const cur = sel.value;
      sel.innerHTML = opts;
      sel.value = cur;
    });
    const bcSel = $('bcTargetRoom');
    if (bcSel) {
      const cur = bcSel.value;
      bcSel.innerHTML = '<option value="ALL">সকল সক্রিয় রুম (ALL)</option>' + state.rooms.map((r) => `<option value="${esc(r.room)}">${esc(r.room)}</option>`).join('');
      if (cur) bcSel.value = cur;
    }
  }

  async function loadMasterApps(opts = {}) {
    if (!state.appsPageCache) state.appsPageCache = new Map();
    if (opts.page) state.appsPage = Math.max(1, Number(opts.page) || 1);
    else if (opts.resetPage !== false && !opts.keepPage) state.appsPage = 1;
    if (opts.force) state.appsPageCache.clear();
    const curPage = Math.max(1, Number(state.appsPage) || 1);
    const params = new URLSearchParams();
    const q = $('filterAppsSearch').value.trim();
    const room = $('filterAppsRoom').value;
    const status = $('filterAppsStatus').value;
    if (q) params.set('q', q);
    if (room) params.set('room', room);
    if (status && status !== 'all') params.set('status', status);
    params.set('page', String(curPage));
    params.set('limit', '50');
    const cacheKey = params.toString();
    if (!opts.force) {
      const hit = state.appsPageCache.get(cacheKey);
      if (hit && (Date.now() - hit.atMs) < 60000) {
        state.apps = hit.applications;
        state.appsPage = hit.page;
        state.appsTotalPages = hit.totalPages;
        state.appsTotal = hit.total;
        state.selectedAppIds.clear();
        $('masterAppsCount').textContent = hit.total;
        renderMasterAppsTable();
        return;
      }
    }
    try {
      const data = await adminApi(`/api/admin/applications?${params.toString()}`);
      state.apps = data.applications || [];
      state.appsPage = Number(data.page || curPage);
      state.appsTotalPages = Number(data.totalPages || 1);
      state.appsTotal = Number(data.total ?? state.apps.length);
      state.appsPageCache.set(cacheKey, {
        atMs: Date.now(),
        applications: state.apps,
        page: state.appsPage,
        totalPages: state.appsTotalPages,
        total: state.appsTotal
      });
      state.selectedAppIds.clear();
      $('masterAppsCount').textContent = state.appsTotal;
      renderMasterAppsTable();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function updateBulkAppsBar() {
    const count = state.selectedAppIds.size;
    $('bulkAppsSelectedCount').textContent = count;
    $('bulkAppsBar').style.display = count > 0 ? 'flex' : 'none';
  }

  function renderMasterAppsTable() {
    const wrap = $('masterAppsTableWrap');
    updateBulkAppsBar();
    if (!state.apps.length) {
      wrap.innerHTML = '<p class="help-text">কোনো আবেদন পাওয়া যায়নি।</p>';
      return;
    }
    const statusChip = (st) => {
      const map = { submitted: 'chip-ok', queued: 'chip-info', in_progress: 'chip-warn', claimed: 'chip-warn', needs_fix: 'chip-danger', draft: '' };
      return `<span class="chip ${map[st] || ''}">${esc(st || 'queued')}</span>`;
    };
    wrap.innerHTML = `<table><thead><tr>
      <th><input type="checkbox" id="chkAllMasterApps"></th>
      <th>রুম</th><th>আবেদনকারীর নাম</th><th>NID / সনদ</th><th>Govt ID</th><th>মোবাইল</th><th>স্ট্যাটাস</th><th>সহকারী</th><th>আপডেট</th><th>অ্যাকশন</th>
    </tr></thead><tbody>${
      state.apps.map((a) => `
        <tr>
          <td><input type="checkbox" data-sel-app="${esc(a.appId)}" ${state.selectedAppIds.has(a.appId) ? 'checked' : ''}></td>
          <td><b>${esc(a.roomCode)}</b></td>
          <td>${esc(a.applicantNameBn || a.applicantNameEn || '—')}<br><small style="color:#64748b;">${esc(a.village || '')}</small></td>
          <td><code>${esc(a.canonicalDocNumber || '—')}</code></td>
          <td><code>${esc(a.govFamilyId || '—')}</code></td>
          <td>${esc(a.mobileNumber || '—')}</td>
          <td>${statusChip(a.queueStatus)}</td>
          <td>${esc(a.collectorName || '—')}</td>
          <td>${esc(fmtTime(a.updatedAtMs))}</td>
          <td style="white-space:nowrap;">
            <button type="button" class="btn btn-xs btn-ghost" data-edit-app="${esc(a.appId)}">✏️</button>
            <button type="button" class="btn btn-xs btn-danger" data-del-app="${esc(a.appId)}">🗑️</button>
          </td>
        </tr>
      `).join('')
    }</tbody></table>${(state.appsTotalPages || 1) > 1 ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding:8px 10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;">
        <button type="button" class="btn btn-xs btn-ghost" data-admin-apps-page="prev" ${(state.appsPage || 1) > 1 ? '' : 'disabled'}>◀ পূর্বের পেজ</button>
        <span style="font-size:12px;font-weight:700;">পেজ ${state.appsPage || 1} / ${state.appsTotalPages || 1} (মোট ${state.appsTotal || state.apps.length})</span>
        <button type="button" class="btn btn-xs btn-ghost" data-admin-apps-page="next" ${(state.appsPage || 1) < (state.appsTotalPages || 1) ? '' : 'disabled'}>পরের পেজ ▶</button>
      </div>` : ''}`;
    wrap.querySelectorAll('[data-admin-apps-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const dir = btn.dataset.adminAppsPage;
        const nextP = dir === 'next' ? ((state.appsPage || 1) + 1) : Math.max(1, (state.appsPage || 1) - 1);
        loadMasterApps({ page: nextP, keepPage: true });
      });
    });

    $('chkAllMasterApps')?.addEventListener('change', (e) => {
      state.selectedAppIds.clear();
      if (e.target.checked) state.apps.forEach((a) => state.selectedAppIds.add(a.appId));
      wrap.querySelectorAll('[data-sel-app]').forEach((c) => { c.checked = e.target.checked; });
      updateBulkAppsBar();
    });
    wrap.querySelectorAll('[data-sel-app]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) state.selectedAppIds.add(chk.dataset.selApp);
        else state.selectedAppIds.delete(chk.dataset.selApp);
        updateBulkAppsBar();
      });
    });
    wrap.querySelectorAll('[data-edit-app]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const app = state.apps.find((x) => x.appId === btn.dataset.editApp);
        if (!app) return;
        openModal(
          `✏️ আবেদন সম্পাদনা — ${app.applicantNameBn || app.appId}`,
          `<div class="stack-form">
            <div class="field-group"><label>স্ট্যাটাস</label>
              <select id="editAppStatus">
                ${['draft', 'queued', 'in_progress', 'submitted', 'needs_fix'].map((s) => `<option value="${s}" ${(app.queueStatus === s || (s === 'in_progress' && app.queueStatus === 'claimed')) ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
            <div class="field-group"><label>রুম কোড</label><input id="editAppRoom" type="text" value="${esc(app.roomCode || 'FC-101')}"></div>
            <div class="field-group"><label>Govt Family ID</label><input id="editAppGovId" type="text" value="${esc(app.govFamilyId || '')}"></div>
            <div class="field-group"><label>সংশোধন নোট (Fix Note)</label><textarea id="editAppFixNote" rows="2">${esc(app.fixNote || '')}</textarea></div>
          </div>`,
          `<button type="button" class="btn btn-primary" id="btnSaveEditApp">💾 সেভ করুন</button>
           <button type="button" class="btn btn-ghost" id="btnCancelEditApp">বাতিল</button>`
        );
        $('btnCancelEditApp')?.addEventListener('click', closeModal);
        $('btnSaveEditApp')?.addEventListener('click', async () => {
          try {
            await adminApi('/api/admin/applications', {
              method: 'PATCH',
              body: {
                appId: app.appId,
                queueStatus: $('editAppStatus').value,
                roomCode: $('editAppRoom').value.trim(),
                govFamilyId: $('editAppGovId').value.trim(),
                fixNote: $('editAppFixNote').value.trim()
              }
            });
            closeModal();
            showToast('✅ আবেদন আপডেট হয়েছে!');
            await loadMasterApps();
            await loadOverview();
          } catch (err) {
            showToast(err.message, true);
          }
        });
      });
    });
    wrap.querySelectorAll('[data-del-app]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm(`আবেদন "${btn.dataset.delApp}" স্থায়ীভাবে মুছে ফেলবেন? (ড্রাফট/সাবমিট যাই হোক না কেন)`)) return;
        try {
          await adminApi(`/api/admin/applications?id=${encodeURIComponent(btn.dataset.delApp)}`, { method: 'DELETE' });
          showToast('🗑️ আবেদন মুছে ফেলা হয়েছে।');
          await loadMasterApps();
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  async function loadMasterHouses() {
    const params = new URLSearchParams();
    const q = $('filterHousesSearch').value.trim();
    const room = $('filterHousesRoom').value;
    const gps = $('filterHousesGps').value;
    if (q) params.set('q', q);
    if (room) params.set('room', room);
    if (gps && gps !== 'all') params.set('gps', gps);
    params.set('limit', '600');
    try {
      const data = await adminApi(`/api/admin/houses?${params.toString()}`);
      state.houses = data.houses || [];
      $('masterHousesCount').textContent = data.total ?? state.houses.length;
      renderMasterHousesTable();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function renderMasterHousesTable() {
    const wrap = $('masterHousesTableWrap');
    if (!state.houses.length) {
      wrap.innerHTML = '<p class="help-text">কোনো বাড়ির রেকর্ড পাওয়া যায়নি।</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr>
      <th>রুম</th><th>প্রধান নারী</th><th>NID</th><th>গ্রাম</th><th>GPS</th><th>স্ট্যাটাস</th><th>আপডেট</th><th>অ্যাকশন</th>
    </tr></thead><tbody>${
      state.houses.map((h) => {
        const hasGps = Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng)) && !(Number(h.lat) === 0 && Number(h.lng) === 0);
        return `<tr>
          <td><b>${esc(h.room_code || '—')}</b></td>
          <td>${esc(h.lady_name || h.primary_lady_name_bn || '—')}<br><small style="color:#64748b;">${esc(h.contact_phone || '')}</small></td>
          <td><code>${esc(h.nid_number || '—')}</code></td>
          <td>${esc(h.village || '—')}</td>
          <td>${hasGps ? `<span class="chip chip-ok">${Number(h.lat).toFixed(4)}, ${Number(h.lng).toFixed(4)}</span>` : '<span class="chip chip-warn">নেই</span>'}</td>
          <td><span class="chip">${esc(h.survey_status || '—')}</span></td>
          <td>${esc(fmtTime(h.updated_at))}</td>
          <td style="white-space:nowrap;">
            <button type="button" class="btn btn-xs btn-ghost" data-edit-house="${esc(h.docId)}">✏️</button>
            <button type="button" class="btn btn-xs btn-danger" data-del-house="${esc(h.docId)}">🗑️</button>
          </td>
        </tr>`;
      }).join('')
    }</tbody></table>`;

    wrap.querySelectorAll('[data-edit-house]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const h = state.houses.find((x) => x.docId === btn.dataset.editHouse);
        if (!h) return;
        openModal(
          `✏️ বাড়ি সম্পাদনা — ${h.lady_name || h.docId}`,
          `<div class="stack-form">
            <div class="field-group"><label>নাম</label><input id="editHouseName" type="text" value="${esc(h.lady_name || '')}"></div>
            <div class="field-group"><label>রুম কোড</label><input id="editHouseRoom" type="text" value="${esc(h.room_code || 'FC-101')}"></div>
            <div class="field-group"><label>গ্রাম</label><input id="editHouseVillage" type="text" value="${esc(h.village || '')}"></div>
            <div class="field-group"><label>স্ট্যাটাস</label><input id="editHouseStatus" type="text" value="${esc(h.survey_status || '')}"></div>
            <div class="field-group"><label>নোট</label><textarea id="editHouseNotes" rows="2">${esc(h.notes || '')}</textarea></div>
          </div>`,
          `<button type="button" class="btn btn-primary" id="btnSaveEditHouse">💾 সেভ করুন</button>
           <button type="button" class="btn btn-ghost" id="btnCancelEditHouse">বাতিল</button>`
        );
        $('btnCancelEditHouse')?.addEventListener('click', closeModal);
        $('btnSaveEditHouse')?.addEventListener('click', async () => {
          try {
            await adminApi('/api/admin/houses', {
              method: 'PATCH',
              body: {
                docId: h.docId,
                lady_name: $('editHouseName').value.trim(),
                room_code: $('editHouseRoom').value.trim(),
                village: $('editHouseVillage').value.trim(),
                survey_status: $('editHouseStatus').value.trim(),
                notes: $('editHouseNotes').value.trim()
              }
            });
            closeModal();
            showToast('✅ বাড়ির তথ্য আপডেট হয়েছে!');
            await loadMasterHouses();
          } catch (err) {
            showToast(err.message, true);
          }
        });
      });
    });

    wrap.querySelectorAll('[data-del-house]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm(`বাড়ির রেকর্ড "${btn.dataset.delHouse}" স্থায়ীভাবে মুছে ফেলবেন?`)) return;
        try {
          await adminApi(`/api/admin/houses?docId=${encodeURIComponent(btn.dataset.delHouse)}`, { method: 'DELETE' });
          showToast('🗑️ বাড়ির রেকর্ড মুছে ফেলা হয়েছে।');
          await loadMasterHouses();
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  function downloadCsv(filename, headers, rows) {
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const csv = '\uFEFF' + [headers.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  // ==================== BROADCAST ====================
  function renderBannerPreview() {
    const ann = state.config?.announcement || {};
    const box = $('currentBannerPreview');
    if (!ann.enabled || (!ann.title && !ann.text)) {
      box.className = 'banner-preview';
      box.textContent = 'কোনো সক্রিয় গ্লোবাল ব্যানার নেই।';
      return;
    }
    box.className = `banner-preview level-${ann.level || 'info'}`;
    box.innerHTML = `
      <div style="font-weight:800;margin-bottom:4px;">📢 ${esc(ann.title || 'অ্যাডমিন ঘোষণা')}</div>
      <div>${esc(ann.text || '')}</div>
      <div style="font-size:11.5px;opacity:0.75;margin-top:6px;">আপডেট: ${esc(fmtTime(ann.updatedAtMs))}</div>
    `;
  }

  // ==================== TELEMETRY & AUDIT ====================
  async function loadTelemetry() {
    try {
      const data = await adminApi('/api/admin/telemetry');
      state.telemetry = data;
      const lb = data.collectorLeaderboard || [];
      $('telemetryLeaderboard').innerHTML = lb.length
        ? `<table><thead><tr><th>#</th><th>ফিল্ড সহকারী</th><th>মোট সার্ভে</th><th>গড় সময়</th><th>মোট সময়</th><th>রুম</th><th>শেষ সার্ভে</th></tr></thead><tbody>${
            lb.map((c, idx) => `<tr><td>${idx + 1}</td><td><b>${esc(c.collectorName)}</b></td><td>${c.count}</td><td>${esc(fmtDuration(c.avgSec))}</td><td>${esc(fmtDuration(c.totalSec))}</td><td>${esc((c.rooms || []).join(', '))}</td><td>${esc(fmtTime(c.lastAt))}</td></tr>`).join('')
          }</tbody></table>`
        : '<p class="help-text">কোনো সার্ভে টাইমার ডাটা পাওয়া যায়নি।</p>';

      const errs = data.errorLogs || [];
      $('errorLogsCount').textContent = errs.length;
      $('telemetryErrorLogs').innerHTML = errs.length
        ? errs.map((e) => `<div class="log-item err"><div class="log-top"><span>${esc(e.source || e.client || 'client')} — ${esc(e.code || e.type || 'error')}</span><span>${esc(fmtTime(e.ts || e.timestamp || e.created_at))}</span></div><div class="log-detail">${esc(e.message || e.error || JSON.stringify(e).slice(0, 220))}</div></div>`).join('')
        : '<p class="help-text">কোনো এরর লগ নেই।</p>';

      const aud = data.auditLogs || [];
      $('auditLogsCount').textContent = aud.length;
      $('telemetryAuditLogs').innerHTML = aud.length
        ? aud.map((a) => `<div class="log-item"><div class="log-top"><span><code>${esc(a.action)}</code> • ${esc(a.target)}</span><span>${esc(fmtTime(a.ts || a.iso))}</span></div><div class="log-detail">${esc(a.detail)}</div></div>`).join('')
        : '<p class="help-text">কোনো অডিট লগ নেই।</p>';
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // ==================== MAINTENANCE ====================
  function renderMaintenanceTab() {
    const ov = state.overview;
    if (!ov) return;
    $('maintHousesStat').textContent = `বর্তমান সাইজ: ${fmtBytes(ov.houseStats?.indexBytes || 0)} (${ov.houseStats?.total || 0} বাড়ি, ${ov.houseStats?.needsCompactCount || 0}টি কম্প্যাক্টযোগ্য)`;
    const backups = ov.r2Stats?.backupArtifacts || [];
    const bkBytes = backups.reduce((a, b) => a + Number(b.size || 0), 0);
    $('maintBackupStat').textContent = `${backups.length}টি ফাইল (${fmtBytes(bkBytes)})`;
    const stray = ov.r2Stats?.strayTestRooms || [];
    $('maintTestRoomsStat').textContent = stray.length ? `${stray.length}টি: ${stray.join(', ')}` : 'কোনো অপ্রয়োজনীয় টেস্ট রুম নেই';

    const idxs = ov.r2Stats?.indexes || [];
    $('r2IndexTableWrap').innerHTML = idxs.length
      ? `<table><thead><tr><th>R2 Key</th><th>সাইজ</th><th>সর্বশেষ আপলোড</th></tr></thead><tbody>${
          idxs.map((o) => `<tr><td><code>${esc(o.key)}</code></td><td><b>${esc(fmtBytes(o.size))}</b></td><td>${esc(fmtTime(o.uploaded))}</td></tr>`).join('')
        }</tbody></table>`
      : '<p class="help-text">কোনো ইনডেক্স অবজেক্ট তালিকাভুক্ত হয়নি।</p>';
  }

  // ==================== EVENT WIRING ====================
  function initEvents() {
    $('btnToggleAdminToken')?.addEventListener('click', () => {
      const inp = $('adminTokenInput');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    $('adminLoginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = $('adminTokenInput').value.trim();
      if (!token) return;
      const btn = $('btnAdminLogin');
      btn.disabled = true;
      $('adminLoginError').style.display = 'none';
      try {
        const res = await adminApi('/api/admin/login', {
          method: 'POST',
          skipAuth: true,
          body: { token }
        });
        $('adminTokenInput').value = '';
        saveStoredSession(res.sessionToken, res.expiresAtMs);
        showAdminShell();
        showToast('🛡️ অ্যাডমিন সেশন চালু হয়েছে!');
        await loadOverview();
      } catch (err) {
        $('adminLoginError').textContent = err.message;
        $('adminLoginError').style.display = 'block';
      } finally {
        btn.disabled = false;
      }
    });

    $('btnAdminLogout')?.addEventListener('click', async () => {
      try { await adminApi('/api/admin/logout', { method: 'POST' }); } catch (_) {}
      clearStoredSession();
      showLoginGate();
      showToast('🚪 সুরক্ষিতভাবে লগআউট হয়েছেন।');
    });

    $('btnRefreshAll')?.addEventListener('click', async () => {
      await loadOverview();
      if (state.activeTab === 'data') await loadMasterApps();
      if (state.activeTab === 'telemetry') await loadTelemetry();
      showToast('🔄 সব ডাটা রিফ্রেশ হয়েছে!');
    });

    document.querySelectorAll('#adminNav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll('[data-jump-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.jumpTab));
    });

    $('btnSaveRemoteConfig')?.addEventListener('click', saveRemoteConfigFromForm);

    // Create Room
    $('createRoomForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const room = $('newRoomCode').value.trim();
      const label = $('newRoomLabel').value.trim();
      const token = $('newRoomToken').value.trim();
      if (!room) return;
      try {
        const res = await adminApi('/api/admin/rooms', {
          method: 'POST',
          body: { action: 'upsert_room', room, label, token, generateToken: !token }
        });
        $('newRoomCode').value = '';
        $('newRoomLabel').value = '';
        $('newRoomToken').value = '';
        showToast(res.generatedToken ? `✨ রুম ${res.room} তৈরি! টোকেন: ${res.generatedToken}` : `✅ রুম ${res.room} সংরক্ষিত!`);
        await loadOverview();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btnReloadRooms')?.addEventListener('click', loadOverview);
    $('btnReloadSessions')?.addEventListener('click', loadOverview);
    $('btnKickAllSessions')?.addEventListener('click', async () => {
      if (!confirm('সকল রুমের সব সংযুক্ত ডিভাইস তাৎক্ষণিকভাবে লগআউট করবেন?')) return;
      try {
        const res = await adminApi('/api/admin/sessions?all=1', { method: 'DELETE' });
        showToast(`🚨 ${res.kicked}টি ডিভাইস সেশন বাতিল করা হয়েছে।`);
        await loadOverview();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Master Data Subtabs & Filters
    document.querySelectorAll('.subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.subtab;
        document.querySelectorAll('.subtab').forEach((b) => b.classList.toggle('active', b.dataset.subtab === st));
        document.querySelectorAll('.subpane').forEach((p) => p.classList.toggle('active', p.id === `subpane-${st}`));
        if (st === 'houses' && state.houses.length === 0) loadMasterHouses();
      });
    });

    $('btnLoadMasterApps')?.addEventListener('click', loadMasterApps);
    $('btnLoadMasterHouses')?.addEventListener('click', loadMasterHouses);

    $('btnBulkAppsApply')?.addEventListener('click', async () => {
      const nextStatus = $('bulkAppsStatusSel').value;
      const appIds = Array.from(state.selectedAppIds);
      if (!nextStatus || !appIds.length) return;
      try {
        const res = await adminApi('/api/admin/applications', { method: 'PATCH', body: { appIds, queueStatus: nextStatus } });
        showToast(`✅ ${res.updatedCount}টি আবেদন "${nextStatus}" করা হয়েছে!`);
        await loadMasterApps();
        await loadOverview();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btnBulkAppsDelete')?.addEventListener('click', async () => {
      const appIds = Array.from(state.selectedAppIds);
      if (!appIds.length) return;
      if (!confirm(`নির্বাচিত ${appIds.length}টি আবেদন স্থায়ীভাবে মুছে ফেলবেন?`)) return;
      try {
        const res = await adminApi('/api/admin/applications', { method: 'DELETE', body: { appIds } });
        showToast(`🗑️ ${res.deletedCount}টি আবেদন মুছে ফেলা হয়েছে।`);
        await loadMasterApps();
        await loadOverview();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btnExportAppsCsv')?.addEventListener('click', async () => {
      if (!state.apps.length) await loadMasterApps();
      downloadCsv(
        `familycard_admin_apps_${new Date().toISOString().slice(0, 10)}.csv`,
        ['AppID', 'Room', 'NameBn', 'NameEn', 'NID', 'GovtFamilyID', 'Mobile', 'Status', 'Collector', 'Village', 'UpdatedAt'],
        state.apps.map((a) => [a.appId, a.roomCode, a.applicantNameBn, a.applicantNameEn, a.canonicalDocNumber, a.govFamilyId, a.mobileNumber, a.queueStatus, a.collectorName, a.village, a.updatedAtMs ? new Date(a.updatedAtMs).toISOString() : ''])
      );
      showToast('📥 আবেদন CSV ডাউনলোড হয়েছে!');
    });

    $('btnExportHousesCsv')?.addEventListener('click', async () => {
      if (!state.houses.length) await loadMasterHouses();
      downloadCsv(
        `familycard_admin_houses_${new Date().toISOString().slice(0, 10)}.csv`,
        ['DocID', 'Room', 'LadyName', 'NID', 'Phone', 'Village', 'Lat', 'Lng', 'Status', 'Notes', 'UpdatedAt'],
        state.houses.map((h) => [h.docId, h.room_code, h.lady_name || h.primary_lady_name_bn, h.nid_number, h.contact_phone, h.village, h.lat ?? '', h.lng ?? '', h.survey_status, h.notes, h.updated_at])
      );
      showToast('📥 বাড়ির তালিকা CSV ডাউনলোড হয়েছে!');
    });

    // Broadcast
    $('broadcastForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await adminApi('/api/admin/broadcast', {
          method: 'POST',
          body: {
            level: $('bcLevel').value,
            targetRoom: $('bcTargetRoom').value,
            title: $('bcTitle').value.trim(),
            text: $('bcText').value.trim(),
            updateBanner: $('bcUpdateBanner').checked,
            pushToRooms: $('bcPushRooms').checked
          }
        });
        if (res.config) {
          state.config = res.config;
          if (state.overview) state.overview.config = res.config;
          renderBannerPreview();
        }
        showToast(`📢 ব্রডকাস্ট সফল! (${(res.pushedRooms || []).length}টি রুমে পুশ হয়েছে)`);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btnClearBanner')?.addEventListener('click', async () => {
      try {
        const res = await adminApi('/api/admin/broadcast', { method: 'POST', body: { clearBanner: true } });
        if (res.config) {
          state.config = res.config;
          if (state.overview) state.overview.config = res.config;
          renderBannerPreview();
        }
        showToast('🧹 গ্লোবাল ব্যানার মুছে ফেলা হয়েছে।');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Telemetry
    $('btnReloadTelemetry')?.addEventListener('click', loadTelemetry);
    $('btnClearErrorLogs')?.addEventListener('click', async () => {
      if (!confirm('সকল এরর লগ মুছে ফেলবেন?')) return;
      try {
        await adminApi('/api/admin/maintenance', { method: 'POST', body: { action: 'clear_error_logs' } });
        showToast('🗑️ এরর লগ ক্লিয়ার হয়েছে।');
        await loadTelemetry();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Maintenance actions
    document.querySelectorAll('[data-maint]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.maint;
        if (!confirm(`মেইনটেন্যান্স অ্যাকশন "${action}" চালাবেন?`)) return;
        btn.disabled = true;
        try {
          const res = await adminApi('/api/admin/maintenance', { method: 'POST', body: { action } });
          if (action === 'compact_houses') {
            showToast(`🗜️ কম্প্যাক্ট সম্পন্ন: ${fmtBytes(res.beforeBytes)} → ${fmtBytes(res.afterBytes)} (${fmtBytes(res.savedBytes)} সাশ্রয়)`);
          } else if (action === 'sweep_auth') {
            showToast(`🧹 ${res.deleted}টি মেয়াদোত্তীর্ণ Auth ফাইল মুছে ফেলা হয়েছে।`);
          } else if (action === 'delete_backup_artifacts') {
            showToast(`🗑️ ${(res.deletedKeys || []).length}টি ব্যাকআপ ফাইল মুছে ${fmtBytes(res.reclaimedBytes)} খালি করা হয়েছে।`);
          } else if (action === 'delete_test_rooms') {
            showToast(`🧹 ${(res.deletedRooms || []).length}টি টেস্ট রুম মুছে ফেলা হয়েছে।`);
          }
          await loadOverview();
        } catch (err) {
          showToast(err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    });

    $('btnExportFullBackup')?.addEventListener('click', async () => {
      const btn = $('btnExportFullBackup');
      btn.disabled = true;
      try {
        const snap = await adminApi('/api/admin/maintenance', { method: 'POST', body: { action: 'export_snapshot' } });
        const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `familycard_full_backup_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        showToast('💾 সম্পূর্ণ R2 ব্যাকআপ ডাউনলোড হয়েছে!');
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    $('btnCloseAdminModal')?.addEventListener('click', closeModal);
    $('adminModalOverlay')?.addEventListener('click', (e) => {
      if (e.target === $('adminModalOverlay')) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('adminModalOverlay')?.style.display !== 'none') closeModal();
    });
  }

  initEvents();
  setInterval(updateSessionCountdown, 30000);
  if (loadStoredSession()) {
    showAdminShell();
    loadOverview();
  } else {
    showLoginGate();
  }
})();
