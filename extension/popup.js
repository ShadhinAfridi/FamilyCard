const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const MODEL_RATES = {
  'gemini-3.1-flash-lite': { label: 'Gemini 3.1 Flash-Lite', inM: 0.25, outM: 1.50, est1k: 0.78, rpm: '15 RPM / 500 RPD ফ্রি' },
  'gemini-3.5-flash-lite': { label: 'Gemini 3.5 Flash-Lite', inM: 0.30, outM: 2.50, est1k: 1.11, rpm: '15 RPM / 500 RPD ফ্রি' },
  'gemini-3-flash-preview': { label: 'Gemini 3 Flash (Free)', inM: 0.50, outM: 3.00, est1k: 1.50, rpm: '5 RPM / 20 RPD ফ্রি' },
  'gemma-4-26b-a4b-it': { label: 'Gemma 4 26B (Free)', inM: 0, outM: 0, est1k: 0, rpm: '30 RPM / 14.4K RPD ফ্রি' },
  'gemma-4-31b-it': { label: 'Gemma 4 31B (Free)', inM: 0, outM: 0, est1k: 0, rpm: '30 RPM / 14.4K RPD ফ্রি' },
  'gemini-3.8-flash': { label: 'Gemini 3.8 Flash', inM: 0.75, outM: 3.75, est1k: 2.53, rpm: '5 RPM / 20 RPD ফ্রি' },
  'gemini-4-argon': { label: 'Gemini 4 Argon', inM: 2.00, outM: 10.00, est1k: 6.50, rpm: '500 RPM / 5K RPD' },
  'deepseek-flash': { label: 'DeepSeek Flash', offIn: 0.15, offOut: 0.60, peakIn: 0.30, peakOut: 1.20 }
};

function isDeepSeekPeakNow() {
  const d = new Date();
  const day = d.getUTCDay();
  if (day < 1 || day > 5) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

document.addEventListener('DOMContentLoaded', () => {
  const elProvider = document.getElementById('aiProvider');
  const elDefaultKeySlot = document.getElementById('defaultKeySlot');
  const elGeminiModel = document.getElementById('geminiModel');
  const elDeepSeekModel = document.getElementById('deepseekModel');
  const elCostCard = document.getElementById('popupCostCard');
  const elApiKey = document.getElementById('geminiApiKey');
  const elDeepSeekKey = document.getElementById('deepseekApiKey');
  const elServerUrl = document.getElementById('serverUrl');
  const elRoomCode = document.getElementById('roomCode');
  const elDeviceName = document.getElementById('deviceName');
  const elS5Mfs = document.getElementById('s5MfsAccount');
  const elS5Training = document.getElementById('s5Training');
  const elS5Trans = document.getElementById('s5TransCount');
  const elS5Abroad = document.getElementById('s5AbroadDefault');
  const elS5AutoFill = document.getElementById('s5AutoFill');
  const btnCopyRoomLink = document.getElementById('btnCopyRoomLink');
  const btnSave = document.getElementById('btnSave');

  let loadedCostStats = null;

  function updateCostPreview(stats = loadedCostStats) {
    if (!elCostCard) return;
    const strategy = elProvider ? elProvider.value : 'economy';
    const keySlot = elDefaultKeySlot ? elDefaultKeySlot.value : 'deepseek';
    const gemId = elGeminiModel ? elGeminiModel.value : DEFAULT_GEMINI_MODEL;
    const gem = MODEL_RATES[gemId] || MODEL_RATES[DEFAULT_GEMINI_MODEL];
    const peak = isDeepSeekPeakNow();
    const dsIn = peak ? 0.30 : 0.15;
    const dsOut = peak ? 1.20 : 0.60;
    const ds1k = peak ? 0.76 : 0.38;

    const useDeepSeekPrimary = strategy === 'deepseek' || (keySlot === 'deepseek' && (strategy === 'economy' || strategy === 'auto'));
    const isFreeMode = strategy === 'gemini_free' || gem.est1k === 0;
    const primaryLine = useDeepSeekPrimary
      ? `<b>সক্রিয়:</b> DeepSeek Flash (${peak ? '🟠 Peak' : '🟢 Off-Peak'}) — <b>~$${ds1k.toFixed(2)}</b> (~৳${Math.round(ds1k * 122)}) / ১,০০০ NID`
      : (isFreeMode
        ? `<b>🆓 ফ্রি মোড (৳০):</b> ${gem.label} (${gem.rpm}) • 3.1 + 3.5 Lite (১,০০০/দিন) + Gemma 4`
        : `<b>সক্রিয়:</b> ${gem.label} — <b>~$${gem.est1k.toFixed(2)}</b> (~৳${Math.round(gem.est1k * 122)}) / ১,০০০ NID (${gem.rpm})`);

    const spendLine = stats && Number(stats.totalScans || 0) > 0
      ? `<br>💰 মোট খরচ: <b>$${Number(stats.totalUsd || 0).toFixed(5)}</b> (~৳${(Number(stats.totalUsd || 0) * 122).toFixed(2)}) • ${Number(stats.totalScans || 0)} স্ক্যান`
      : `<br>📉 তুলনা: DeepSeek $${dsIn}/$${dsOut} প্রতি 1M | ${gem.label} $${gem.inM}/$${gem.outM} প্রতি 1M`;

    elCostCard.innerHTML = `${primaryLine}${spendLine}`;
  }

  chrome.storage.sync.get([
    'aiProvider', 'defaultKeySlot', 'geminiModel', 'deepseekModel', 'geminiApiKey',
    'deepseekApiKey', 'serverUrl', 'roomCode', 'deviceName', 'fc_model_default_v2',
    's5MfsAccount', 's5Training', 's5TransCount', 's5AbroadDefault', 's5AutoFill'
  ], (res) => {
    if (elProvider) elProvider.value = res.aiProvider || 'economy';
    if (elDefaultKeySlot) elDefaultKeySlot.value = res.defaultKeySlot || 'deepseek';
    let resolvedGemModel = res.geminiModel || DEFAULT_GEMINI_MODEL;
    if (!res.fc_model_default_v2) {
      if (!res.geminiModel || res.geminiModel === 'gemini-3.1-flash-lite') {
        resolvedGemModel = DEFAULT_GEMINI_MODEL;
      }
      chrome.storage.sync.set({ geminiModel: resolvedGemModel, fc_model_default_v2: '1' });
    }
    if (elGeminiModel) elGeminiModel.value = MODEL_RATES[resolvedGemModel] ? resolvedGemModel : DEFAULT_GEMINI_MODEL;
    if (res.deepseekModel && elDeepSeekModel) elDeepSeekModel.value = res.deepseekModel;
    if (res.serverUrl) elServerUrl.value = res.serverUrl;
    if (res.roomCode) elRoomCode.value = res.roomCode;
    if (res.deviceName && elDeviceName) elDeviceName.value = res.deviceName;
    if (res.s5MfsAccount && elS5Mfs) elS5Mfs.value = res.s5MfsAccount;
    if (res.s5Training && elS5Training) elS5Training.value = res.s5Training;
    if (res.s5TransCount && elS5Trans) elS5Trans.value = res.s5TransCount;
    if (res.s5AbroadDefault && elS5Abroad) elS5Abroad.value = res.s5AbroadDefault;
    if (res.s5AutoFill !== undefined && elS5AutoFill) elS5AutoFill.checked = Boolean(res.s5AutoFill);
    chrome.storage.local.get(['geminiApiKey', 'deepseekApiKey', 'fcOcrCostStats'], (loc) => {
      const resolvedGemKey = (loc && loc.geminiApiKey) || res.geminiApiKey || '';
      const resolvedDsKey = (loc && loc.deepseekApiKey) || res.deepseekApiKey || '';
      if (resolvedGemKey && elApiKey) elApiKey.value = resolvedGemKey;
      if (resolvedDsKey && elDeepSeekKey) elDeepSeekKey.value = resolvedDsKey;
      if ((!loc?.geminiApiKey && res.geminiApiKey) || (!loc?.deepseekApiKey && res.deepseekApiKey)) {
        chrome.storage.local.set({ geminiApiKey: resolvedGemKey, deepseekApiKey: resolvedDsKey });
      }
      loadedCostStats = loc?.fcOcrCostStats || null;
      updateCostPreview(loadedCostStats);
    });
  });

  [elProvider, elDefaultKeySlot, elGeminiModel, elDeepSeekModel].forEach((el) => {
    if (el) el.addEventListener('change', () => updateCostPreview(loadedCostStats));
  });

  if (btnCopyRoomLink) {
    btnCopyRoomLink.addEventListener('click', async () => {
      const r = (elRoomCode.value.trim() || 'FC-101').toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'FC-101';
      const link = `https://familycard-10n.pages.dev/?room=${encodeURIComponent(r)}`;
      try {
        await navigator.clipboard.writeText(link);
        btnCopyRoomLink.textContent = '✅ রুম লিংক কপি হয়েছে!';
      } catch (_) {
        btnCopyRoomLink.textContent = link;
      }
      setTimeout(() => { btnCopyRoomLink.textContent = '🔗 রুম লিংক কপি (ফোনে খুলুন)'; }, 1800);
    });
  }

  btnSave.addEventListener('click', () => {
    const aiProvider = elProvider ? elProvider.value : 'economy';
    const defaultKeySlot = elDefaultKeySlot ? elDefaultKeySlot.value : 'deepseek';
    const geminiModel = elGeminiModel ? elGeminiModel.value : DEFAULT_GEMINI_MODEL;
    const deepseekModel = elDeepSeekModel ? elDeepSeekModel.value : 'deepseek-flash';
    const geminiApiKey = elApiKey.value.trim();
    const deepseekApiKey = elDeepSeekKey ? elDeepSeekKey.value.trim() : '';
    const serverUrl = elServerUrl.value.trim() || 'http://localhost:3000';
    const roomCode = ((elRoomCode.value.trim() || 'FC-101').toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'FC-101');
    const deviceName = (elDeviceName ? elDeviceName.value.trim() : '') || 'পিসি-এক্সটেনশন';
    const s5MfsAccount = elS5Mfs ? elS5Mfs.value : 'নগদ';
    const s5Training = elS5Training ? elS5Training.value : 'না';
    const s5TransCount = elS5Trans ? elS5Trans.value : '০';
    const s5AbroadDefault = elS5Abroad ? elS5Abroad.value : '০';
    const s5AutoFill = elS5AutoFill ? elS5AutoFill.checked : true;

    const payload = {
      action: 'config_updated',
      aiProvider,
      defaultKeySlot,
      geminiModel,
      deepseekModel,
      geminiApiKey,
      deepseekApiKey,
      serverUrl,
      roomCode,
      deviceName,
      s5MfsAccount,
      s5Training,
      s5TransCount,
      s5AbroadDefault,
      s5AutoFill
    };

    const broadcastToTabs = (tabs) => {
      (Array.isArray(tabs) ? tabs : []).forEach((t) => {
        if (t && typeof t.id === 'number') {
          chrome.tabs.sendMessage(t.id, payload, () => {
            if (chrome.runtime.lastError) {}
          });
        }
      });
    };

    // Persist storage & broadcast config_updated BEFORE chrome.permissions.request()
    // so an optional-permission dialog closing the popup can never drop saved settings.
    chrome.storage.local.set({ geminiApiKey, deepseekApiKey }, () => {
      if (chrome.runtime.lastError) {}
    });
    chrome.storage.sync.set({
      aiProvider, defaultKeySlot, geminiModel, deepseekModel,
      serverUrl, roomCode, deviceName,
      s5MfsAccount, s5Training, s5TransCount, s5AbroadDefault, s5AutoFill
    }, () => {
      if (chrome.runtime.lastError) {}
      if (chrome.storage.sync.remove) {
        chrome.storage.sync.remove(['geminiApiKey', 'deepseekApiKey'], () => {
          if (chrome.runtime.lastError) {}
        });
      }
      btnSave.textContent = 'ডিফল্ট সংরক্ষিত হয়েছে! ✓';
      setTimeout(() => {
        btnSave.textContent = 'সেটিংস সংরক্ষণ করুন';
      }, 1500);
    });
    chrome.tabs.query({ url: 'https://fc.bhata.gov.bd/*' }, (portalTabs) => {
      if (portalTabs && portalTabs.length > 0) {
        broadcastToTabs(portalTabs);
      } else {
        chrome.tabs.query({ active: true, currentWindow: true }, broadcastToTabs);
      }
    });

    // Request optional host permission synchronously inside the user gesture after queueing saves
    try {
      const parsedSrv = new URL(serverUrl);
      if (!['localhost', '127.0.0.1'].includes(parsedSrv.hostname) && chrome.permissions && chrome.permissions.request) {
        chrome.permissions.request({ origins: [`${parsedSrv.origin}/*`] }, () => {
          if (chrome.runtime.lastError) {}
        });
      }
    } catch (_) {}
  });
});
