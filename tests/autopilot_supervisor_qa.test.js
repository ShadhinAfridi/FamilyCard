import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';
import * as acorn from 'acorn';

const ROOT = process.cwd();
const bmSrc = fs.readFileSync(path.join(ROOT, 'bookmarklet', 'bookmarklet.js'), 'utf8');
const workerSrc = fs.readFileSync(path.join(ROOT, 'cloudflare', 'worker.js'), 'utf8');
const bmAst = acorn.parse(bmSrc, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });

function walkAst(node, visitor) {
  if (!node || typeof node !== 'object') return;
  visitor(node);
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item.type === 'string') walkAst(item, visitor);
      }
    } else if (val && typeof val.type === 'string') {
      walkAst(val, visitor);
    }
  }
}

function extractDeclCode(source, targetNames) {
  const ast = source === bmSrc
    ? bmAst
    : acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
  const wanted = new Set(targetNames);
  const found = new Map();
  walkAst(ast, (node) => {
    if (node.type === 'FunctionDeclaration' && node.id && wanted.has(node.id.name)) {
      if (!found.has(node.id.name)) found.set(node.id.name, { start: node.start, code: source.slice(node.start, node.end) });
    } else if (node.type === 'VariableDeclaration') {
      if (node.declarations.length === 1) {
        const d = node.declarations[0];
        if (d.id && d.id.type === 'Identifier' && wanted.has(d.id.name) && !found.has(d.id.name)) {
          found.set(d.id.name, { start: node.start, code: source.slice(node.start, node.end).replace(/^(const|let)\s+/, 'var ') });
        }
      } else {
        for (const d of node.declarations) {
          if (d.id && d.id.type === 'Identifier' && wanted.has(d.id.name) && !found.has(d.id.name)) {
            found.set(d.id.name, { start: node.start, code: 'var ' + source.slice(d.start, d.end) + ';' });
          }
        }
      }
    }
  });
  const missing = [...wanted].filter((n) => !found.has(n));
  if (missing.length) throw new Error(`Missing declarations: ${missing.join(', ')}`);
  return [...found.values()].sort((a, b) => a.start - b.start).map((e) => e.code).join('\n\n');
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    contains: (c) => set.has(c),
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    toggle: (c, f) => (f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : (f ? set.add(c) : set.delete(c))),
  };
}

function createSandbox(overrides = {}) {
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    Error,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    window: { location: { pathname: '/online-application-family-card', search: '', hostname: 'fc.bhata.gov.bd' } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ...overrides,
  };
  return vm.createContext(ctx);
}

// ============================================================================
// PART 1: UNIT TESTS — NEW & MIGRATED APPLICATIONS (AUTO-PILOT + AI SUPERVISOR)
// ============================================================================

test('[UNIT] Migrated (.halnagad-tab-pane) & New (data-family-card-tab) tab mapping, outer-card exclusion & active step detection', () => {
  const code = extractDeclCode(bmSrc, [
    'normalizeBn',
    'TAB_STEP_TITLE_MAP',
    'HALNAGAD_HEADING_TO_TAB',
    'syncHalnagadTabAttributes',
    'isPanelActiveVisible',
    'getPortalTabPanel',
    'BM_PORTAL_TAB_TO_STEP',
    'getActivePortalTabAttr',
    'getActivePortalStepNumber',
  ]);

  // A. Migrated Application: 10 real .halnagad-tab-pane panels from migrated applicatio.txt
  const migratedSpecs = [
    { heading: 'ছবি *', fileCount: 3, expectedTab: '9', expectedStep: 3 },
    { heading: 'ব্যক্তিগত তথ্য', fileCount: 0, expectedTab: '1', expectedStep: 2 },
    { heading: 'যোগাযোগের তথ্য', fileCount: 0, expectedTab: '2', expectedStep: 4 },
    { heading: 'ফ্যামিলি কার্ড তথ্য', fileCount: 0, expectedTab: '3', expectedStep: 5 },
    { heading: 'ব্যাংক তথ্য', fileCount: 0, expectedTab: '4', expectedStep: 6 },
    { heading: 'নমিনীর তথ্য', fileCount: 0, expectedTab: '8', expectedStep: 7 },
    { heading: 'যোগ্যতার অন্যান্য তথ্য', fileCount: 0, expectedTab: '5', expectedStep: 8 },
    { heading: 'ফ্যামিলি সদস্য', fileCount: 0, expectedTab: '6', expectedStep: 9 },
    { heading: 'অর্থ ব্যবহার', fileCount: 0, expectedTab: '10', expectedStep: 10 },
    { heading: 'সম্মতি ও ঘোষণা', fileCount: 0, expectedTab: '11', expectedStep: 11 },
  ];

  const migPanes = migratedSpecs.map((sp) => {
    const attrs = {};
    return {
      _spec: sp,
      classList: makeClassList(['halnagad-tab-pane']),
      style: { display: 'none' },
      hidden: false,
      isConnected: true,
      textContent: sp.heading,
      hasAttribute: (k) => k in attrs,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      querySelector: (sel) => (sel.includes('h3') ? { textContent: sp.heading } : null),
      querySelectorAll: (sel) => (sel === 'input[type="file"]' ? new Array(sp.fileCount).fill({}) : []),
    };
  });

  const migCtx = createSandbox({
    document: {
      querySelectorAll: (sel) => {
        if (sel === '.halnagad-tab-pane') return migPanes;
        const m = sel.match(/data-family-card-tab="([^"]+)"/);
        if (m) return migPanes.filter((p) => p.getAttribute('data-family-card-tab') === m[1]);
        return [];
      },
      querySelector: () => null,
    },
  });
  vm.runInContext(code, migCtx);

  const mappedFirst = migCtx.syncHalnagadTabAttributes();
  assert.equal(mappedFirst, 10, 'All 10 Migrated .halnagad-tab-pane panels must map to canonical tabs');
  assert.equal(migCtx.syncHalnagadTabAttributes(), 0, 'Second sync must be idempotent (0 remapped)');

  for (let i = 0; i < migPanes.length; i++) {
    migPanes.forEach((p, j) => { p.style.display = i === j ? '' : 'none'; });
    assert.equal(migCtx.getActivePortalTabAttr(), migratedSpecs[i].expectedTab, `Migrated pane[${i}] tab mismatch`);
    assert.equal(migCtx.getActivePortalStepNumber(), migratedSpecs[i].expectedStep, `Migrated pane[${i}] step mismatch`);
  }

  // B. New Application: outer .family-card-form-card ALSO carries data-family-card-tab="0"
  const newTabOrder = ['0', '1', '9', '2', '3', '4', '8', '5', '6', '10', '7', '11'];
  const outerCard = {
    classList: makeClassList(['family-card-form-card', 'v-card']),
    style: { display: '' },
    hidden: false,
    isConnected: true,
    getAttribute: (k) => (k === 'data-family-card-tab' ? '0' : null),
    querySelector: (s) => (s === '[data-family-card-tab]' ? {} : null),
  };
  const newPanels = newTabOrder.map((t) => ({
    _tab: t,
    classList: makeClassList(['v-expansion-panel']),
    style: { display: 'none' },
    hidden: false,
    isConnected: true,
    getAttribute: (k) => (k === 'data-family-card-tab' ? t : null),
    querySelector: () => null,
  }));
  const newCtx = createSandbox({
    document: {
      querySelectorAll: (sel) => {
        if (sel === '.halnagad-tab-pane') return [];
        const m = sel.match(/data-family-card-tab="([^"]+)"/);
        if (!m) return [];
        const hits = newPanels.filter((p) => p._tab === m[1]);
        return m[1] === '0' ? [outerCard, ...hits] : hits;
      },
      querySelector: () => null,
    },
  });
  vm.runInContext(code, newCtx);

  for (let i = 0; i < newPanels.length; i++) {
    newPanels.forEach((p, j) => { p.style.display = i === j ? '' : 'none'; });
    const tab = newTabOrder[i];
    assert.equal(newCtx.getActivePortalTabAttr(), tab, `New App tab="${tab}" detection failed`);
    assert.equal(newCtx.getActivePortalStepNumber(), newCtx.BM_PORTAL_TAB_TO_STEP[tab]);
  }
});

test('[UNIT] Migrated .halnagad-identity-block scraper & .v-card Step 3 media slot inspection', () => {
  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'toBnDigits',
    'isValidCalendarDate',
    'standardizeDate',
    'scrapeHalnagadIdentityBlock',
    'inspectMediaSlot',
    'inspectSection3Media',
  ]);

  // Live DOM replica from migrated applicatio.txt (BEM classes + Bangla date "০২ জানু ১৯৩৭" + Bangla NID "৫৫১২৯১২২৮৭")
  const mkIdItem = (label, val) => ({
    textContent: `${label} ${val}`,
    querySelector: (sel) => {
      if (sel.includes('.halnagad-identity-item__label')) return { textContent: label };
      if (sel.includes('.halnagad-identity-item__value')) return { textContent: val };
      return null;
    },
  });
  const idBlock = {
    querySelectorAll: (sel) => (sel === '.halnagad-identity-item' ? [
      mkIdItem('নাম (বাংলা)', 'মোছাঃ ছাকিরন নেছা'),
      mkIdItem('নাম (ইংরেজি)', 'MST. SAKIRON NESA'),
      mkIdItem('লিঙ্গ', 'নারী'),
      mkIdItem('এনআইডি নম্বর', '৫৫১২৯১২২৮৭'),
      mkIdItem('জন্ম তারিখ', '০২ জানু ১৯৩৭'),
    ] : []),
  };

  // Live Migrated pane[0] media cards: input inside .col-6, sibling .v-image inside parent .v-card!
  const mkMigratedMediaCard = (inputId, dataImg) => {
    const imgDiv = { style: { backgroundImage: `url("${dataImg}")` } };
    const vImage = {
      classList: makeClassList(['v-image']),
      querySelector: (s) => (s === '.v-image__image' ? imgDiv : null),
    };
    const vCard = {
      querySelector: (s) => {
        if (s === '.v-image') return vImage;
        if (s === '.v-image__image') return imgDiv;
        return null;
      },
    };
    const innerCol6 = {
      querySelector: () => null, // NO .v-image inside col-6!
    };
    const input = {
      id: inputId,
      files: [],
      closest: (sel) => {
        if (sel.includes('.v-card')) return vCard;
        if (sel.includes('.col')) return innerCol6;
        return null;
      },
    };
    return input;
  };
  const migMediaInputs = [
    mkMigratedMediaCard('input-1928', 'data:image/jpeg;base64,/9j/PHOTO'),
    mkMigratedMediaCard('input-1936', 'data:image/jpeg;base64,/9j/SIGN'),
    mkMigratedMediaCard('input-1942', 'data:image/jpeg;base64,/9j/HOUSE'),
  ];
  const migTab9 = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === 'input[type="file"]' ? migMediaInputs : []),
  };

  const ctx = createSandbox({
    document: {
      getElementById: () => null,
      querySelector: (sel) => (sel === '.halnagad-identity-block' ? idBlock : null),
    },
  });
  vm.runInContext(code, ctx);

  const id = ctx.scrapeHalnagadIdentityBlock();
  assert.equal(id.nameBn, 'মোছাঃ ছাকিরন নেছা');
  assert.equal(id.nameEn, 'MST. SAKIRON NESA');
  assert.equal(id.gender, 'নারী');
  assert.equal(id.docNumber, '5512912287');
  assert.equal(id.dob, '02/01/1937', 'Bangla date ০২ জানু ১৯৩৭ must normalize to 02/01/1937');

  // Verify Migrated .halnagad-identity-block cross-applicant NID match & mismatch guard
  const verifyCode = extractDeclCode(bmSrc, ['normalizeDigits', 'normalizeBn', 'isValidCalendarDate', 'standardizeDate', 'scrapeHalnagadIdentityBlock', 'verifyPortalMatchesActiveApp']);
  let lastMismatch = '';
  const mkVerifyCtx = (portalNid, lockedNid) => {
    const c = createSandbox({
      document: {
        querySelector: (sel) => (sel === '.halnagad-identity-block' ? {
          querySelectorAll: () => [
            { querySelector: (s) => (s.includes('label') ? { textContent: 'এনআইডি নম্বর' } : { textContent: portalNid }) },
            { querySelector: (s) => (s.includes('label') ? { textContent: 'জন্ম তারিখ' } : { textContent: '০২ জানু ১৯৩৭' }) },
          ],
          textContent: `এনআইডি নম্বর ${portalNid}`,
        } : null),
      },
      activeLockedApp: { appId: 'mig-1', canonicalDocNumber: lockedNid, applicantNameBn: 'মোছাঃ ছাকিরন নেছা', dob: '02/01/1937', govFamilyId: '' },
      activeAppMismatchMsg: '',
      scrapeFamilyId: () => '9001122334',
      getPortalTabPanel: () => null,
      collectTabFieldEntries: () => [],
      findEntryByKeywords: () => null,
      docVariantsOverlap: (a, _da, b) => a === b,
      renderTopQueueBar: () => { lastMismatch = c.activeAppMismatchMsg; },
      saveActiveLockedApp: () => {},
      lastExtractedData: null,
      callAppsApi: () => Promise.resolve({ ok: true }),
    });
    vm.runInContext(verifyCode, c);
    return c;
  };
  const vMatch = mkVerifyCtx('৫৫১২৯১২২৮৭', '5512912287');
  assert.equal(vMatch.verifyPortalMatchesActiveApp(), true, 'Matching Migrated .halnagad-identity-block NID must pass even when URL Family ID is present');
  const vMismatch = mkVerifyCtx('৯৯৯৯৯৯৯৯৯৯', '5512912287');
  assert.equal(vMismatch.verifyPortalMatchesActiveApp(), false, 'Mismatched Migrated .halnagad-identity-block NID must immediately block auto-fill/auto-pilot');
  assert.ok(lastMismatch.includes('মিসম্যাচ'), 'Mismatch banner must warn user');

  const mediaState = ctx.inspectSection3Media(migTab9);
  assert.equal(mediaState.completedCount, 3, 'All 3 Migrated .v-card media slots must be detected as uploaded');
  assert.equal(mediaState.allValid, true);
  assert.equal(mediaState.photo.status, 'ok');
  assert.equal(mediaState.signature.status, 'ok');
  assert.equal(mediaState.house.status, 'ok');
});

test('[UNIT] Portal action clickers: Migrated Draft (সংরক্ষণ) never mistaken for Submit (জমা দিন) & already-verified Step 0 Next button', () => {
  const code = extractDeclCode(bmSrc, [
    'normalizeBn',
    'isPortalButtonClickable',
    'clickPortalStepNext',
    'clickPortalFinalSubmit',
    'clickPortalSubmitConfirmDialog',
  ]);

  let draftClicked = false;
  let submitClicked = false;
  let nextClicked = false;
  const mkBtn = (txt, classes, disabled, onClick) => ({
    textContent: txt,
    disabled,
    hidden: false,
    style: {},
    classList: makeClassList(classes),
    getAttribute(a) { return (a === 'aria-disabled' && this.disabled) ? 'true' : null; },
    closest: () => null,
    click: onClick,
  });

  // Scenario A: Migrated Snap #9 before consent checkbox — "সংরক্ষণ" enabled, "জমা দিন" DISABLED
  const draftBtn = mkBtn('সংরক্ষণ', ['family-card-form-footer__btn', 'primary--text'], false, () => { draftClicked = true; });
  const migSubmitBtn = mkBtn('জমা দিন', ['family-card-form-footer__btn--submit', 'v-btn--disabled'], true, () => { submitClicked = true; });
  const cancelBtn = mkBtn('বাতিল', ['family-card-form-footer__btn'], false, () => {});
  const footerNextBtn = mkBtn('পরবর্তী ধাপ', ['family-card-form-footer__btn--next', 'primary'], false, () => { nextClicked = true; });

  const ctx = createSandbox({
    document: {
      querySelector: (sel) => {
        if (sel === '.family-card-form-footer__btn--submit') return migSubmitBtn;
        if (sel === '.family-card-form-footer__btn--next') return footerNextBtn;
        return null;
      },
      querySelectorAll: (sel) => (sel.includes('.family-card-form-footer') ? [draftBtn, migSubmitBtn, cancelBtn] : []),
    },
  });
  vm.runInContext(code, ctx);

  // Disabled submit must NOT fall back to clicking "সংরক্ষণ" (Save Draft)
  assert.equal(ctx.clickPortalFinalSubmit({ querySelectorAll: () => [draftBtn, migSubmitBtn] }), false);
  assert.equal(draftClicked, false, 'Must NEVER click সংরক্ষণ (Save Draft) as Final Submit');
  assert.equal(submitClicked, false);

  // Once consent checkbox enables "জমা দিন", clickPortalFinalSubmit clicks it cleanly
  migSubmitBtn.disabled = false;
  migSubmitBtn.classList.remove('v-btn--disabled');
  assert.equal(ctx.clickPortalFinalSubmit({ querySelectorAll: () => [] }), true);
  assert.equal(submitClicked, true);
  assert.equal(draftClicked, false);

  // Scenario B: New App Snap #1 where NID is ALREADY verified (no .verify-btn, only footer পরবর্তী ধাপ)
  assert.equal(ctx.clickPortalStepNext({ getAttribute: () => '0', querySelector: () => null, querySelectorAll: () => [] }), true);
  assert.equal(nextClicked, true, 'Already-verified Step 0 must click footer পরবর্তী ধাপ');
});

test('[UNIT] AI-Powered Supervisor: deterministic rules, page scoping, auto-fix generation & Worker handleSupervisorReview parity', async () => {
  // 1. Bookmarklet local supervisor + scoping
  const bmUnit = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'BM_SUP_STEP_FIX_KEYS',
    'parseBmStepNum',
    'scopeBmAutoFixes',
    'scopeBmAuditToStep',
    'runBookmarkletFullHumanAudit',
  ]);
  const bCtx = createSandbox({
    buildMergedBookmarkletPayload: () => ({}),
    activeLockedApp: { appId: 'app-qa-1' },
    activeLockedMedia: { photoData: 'data:image/jpeg;base64,A', signatureData: 'data:image/jpeg;base64,B', houseData: 'data:image/jpeg;base64,C' },
    topQueueApps: [],
    dbMemberProtectState: { conflicts: [] },
    dbMatchedDraftState: { memberMatch: null },
  });
  vm.runInContext(bmUnit, bCtx);

  const flawedPayload = {
    step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'পুরুষ' }, // blocker: must be নারী
    step2: { nameBn: 'মোছাঃ ছাকিরন নেছা', nameEn: 'MST. SAKIRON NESA', fatherBn: 'মোঃ রহিম', motherBn: 'মোছাঃ সালেহা', mobile: '01712345678', maritalStatus: 'বিবাহিত', spouseBn: 'মোঃ করিম' },
    step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
    step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 }, // blocker: mismatch with 2 total (self + 1 member)
    step6: { accountType: 'ব্যাংক অ্যাকাউন্ট', accountNumber: '01712345678' },
    step8_eligibility: { wallMaterial: 'ইট/সিমেন্ট', roofMaterial: 'টিন/কাঠ', rooms: '2' },
    step9_members: [{ nameBn: 'মোঃ করিম', relation: 'স্বামী', gender: 'পুরুষ', dob: '01/01/1975', maritalStatus: 'বিবাহিত', docNumber: '1234567890' }],
    step10_money: { food: 1000, health: 500, education: 0, income: 500, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 }, // sum=2000 != 2500
    step11: { entryMobile: '01712345678' },
  };
  const full = bCtx.runBookmarkletFullHumanAudit(flawedPayload);
  assert.ok(full.blockers.some((b) => b.id === 'SUP-GENDER-FEMALE' && b.step === 1));
  assert.ok(full.blockers.some((b) => b.id === 'SUP-MEMBER-TOTAL' && b.step === 5));
  assert.ok(full.blockers.some((b) => b.id === 'SUP-MONEY-2500' && b.step === 10));
  assert.equal(full.auto_fixes.step1.gender, 'নারী');
  assert.equal(full.auto_fixes.step5.totalMembers, 2);
  const fixedMoneySum = Object.values(full.auto_fixes.step10_money).reduce((a, b) => a + Number(b || 0), 0);
  assert.equal(fixedMoneySum, 2500, 'Step 10 auto-fix must balance exactly to 2500');

  // Verify strict per-page scoping (Step 5 audit ONLY contains Step 5 blockers & Step 5 auto_fixes!)
  const step5Scoped = bCtx.scopeBmAuditToStep(full, 5);
  assert.equal(step5Scoped.scoped_step, 5);
  assert.ok(step5Scoped.blockers.every((b) => b.step === 5));
  assert.deepEqual(Object.keys(step5Scoped.auto_fixes), ['step5']);

  // 2. Worker AI Supervisor endpoint (page-scoped deterministic + mocked Gemini free model)
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const aiUrlsCalled = [];
  const wCtx = createSandbox({
    Response, Request, Headers, AbortController, crypto: globalThis.crypto, TextEncoder,
    fetch: async (url) => {
      aiUrlsCalled.push(String(url));
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ approval_score: 92, risk_level: 'low', summary_bn: 'ধাপ ১০ অটো-ব্যালেন্স হয়েছে', blockers: [], warnings: [], auto_fixes: {} }) }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', GEMINI_API_KEY: 'AIzaFakeKey', FC_MEDIA: { get: async () => null, put: async () => ({ etag: 'e1' }) } };
  const supRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ payload: flawedPayload, context: { step: 10, aiProvider: 'gemini_free', geminiModel: 'gemini-3.1-flash-lite' } })
  }), wEnv);
  assert.equal(supRes.status, 200);
  const supJson = await supRes.json();
  assert.equal(supJson.success, true);
  assert.ok(aiUrlsCalled.some((u) => u.includes('gemini-3.1-flash-lite')), 'Worker supervisor in gemini_free mode must route to gemini-3.1-flash-lite first');
  assert.ok(supJson.auto_fixes?.step10_money, 'Worker supervisor must return Step 10 auto_fix');

  // Migrated mode (context.isMigrated = true) must suppress hidden Step 7 empty-nominee warning
  const migSupRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ payload: flawedPayload, context: { isMigrated: true, aiProvider: 'gemini_free', geminiModel: 'gemini-3.1-flash-lite' } })
  }), wEnv);
  assert.equal(migSupRes.status, 200);
  const migSupJson = await migSupRes.json();
  assert.equal(migSupJson.warnings.some((w) => Number(w.step) === 7), false, 'Migrated mode must not emit empty-nominee warning for hidden Step 7');
});

// ============================================================================
// PART 2: FUNCTIONAL END-TO-END FLOW TESTS (NEW & MIGRATED APPLICATIONS)
// ============================================================================

function createAutoPilotHarness({ mode = 'new', unsolvedTurnstile = false, alreadyVerifiedStep0 = false, unfixableStep2Blocker = false, autoSubmit = true, continuous = true, aiSupervisorFail = false, stuckOnTab = '' } = {}) {
  const stepOrder = mode === 'migrated'
    ? ['1', '2', '9', '3', '4', '5', '6', '10', '11'] // Exact live Migrated order (skips hidden tab 8, no tab 0 or 7!)
    : ['0', '1', '9', '2', '3', '4', '5', '6', '10', '7', '11']; // Exact live New App order (skips hidden tab 8!)

  let activeIdx = 0;
  let onSuccessPage = false;
  let confirmDialogOpen = false;
  let confirmDialogClicked = false;
  let submitClicked = false;
  let draftClicked = false;
  let captchaClicked = false;
  let newSurveyLinkClicked = false;
  let completedWith = null;
  let consentChecked = false;
  let moneyFixed = false;
  const visitedTabs = [];
  const toasts = [];
  const autoFixesApplied = [];

  const outerCard = mode === 'new' ? {
    classList: makeClassList(['family-card-form-card', 'v-card']),
    style: { display: '' }, hidden: false, isConnected: true,
    getAttribute: (k) => (k === 'data-family-card-tab' ? '0' : null),
    querySelector: (s) => (s === '[data-family-card-tab]' ? {} : null),
  } : null;

  const panels = stepOrder.map((tab) => {
    const attrs = mode === 'new' ? { 'data-family-card-tab': tab } : {};
    const headingsMap = {
      '9': 'ছবি *', '1': 'ব্যক্তিগত তথ্য', '2': 'যোগাযোগের তথ্য', '3': 'ফ্যামিলি কার্ড তথ্য',
      '4': 'ব্যাংক তথ্য', '5': 'যোগ্যতার অন্যান্য তথ্য', '6': 'ফ্যামিলি সদস্য',
      '10': 'অর্থ ব্যবহার', '11': 'সম্মতি ও ঘোষণা',
    };
    const consentCb = {
      type: 'checkbox',
      checked: false,
      disabled: false,
      closest: () => null,
      click() { this.checked = true; consentChecked = true; },
      dispatchEvent() {},
    };
    const captchaEl = {
      classList: makeClassList(['manual-captcha']),
      scrollIntoView() {},
      click() { captchaClicked = true; },
    };
    const turnstileInp = { value: unsolvedTurnstile ? '' : '0.valid_turnstile_token_xyz_12345' };
    return {
      _tab: tab,
      classList: makeClassList(mode === 'migrated' ? ['halnagad-tab-pane'] : ['v-expansion-panel']),
      style: { display: 'none' },
      hidden: false,
      isConnected: true,
      textContent: headingsMap[tab] || '',
      hasAttribute: (k) => k in attrs,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      scrollIntoView() {},
      querySelector: (sel) => {
        if (sel.includes('h3') && headingsMap[tab]) return { textContent: headingsMap[tab] };
        if (tab === '0') {
          if (sel.includes('verified') || sel.includes('checked')) return null;
          if (sel.includes('cf-turnstile-response')) return turnstileInp;
          if (sel.includes('.captcha--turnstile') || sel.includes('.manual-captcha') || sel.includes('.cf-turnstile')) return captchaEl;
          if (sel.includes('.verify-btn')) return alreadyVerifiedStep0 ? null : verifyBtn;
        }
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === 'input[type="checkbox"]' && tab === '11') return [consentCb];
        if (sel === 'input[type="file"]' && tab === '9') return [{}, {}, {}];
        return [];
      },
    };
  });

  const syncDisplay = () => {
    panels.forEach((p, i) => { p.style.display = (!onSuccessPage && i === activeIdx) ? '' : 'none'; });
  };
  syncDisplay();

  const advanceTab = () => {
    const curTab = stepOrder[activeIdx];
    if (stuckOnTab && curTab === stuckOnTab) return; // simulate portal validation stuck!
    if (activeIdx < stepOrder.length - 1) {
      activeIdx++;
      syncDisplay();
    }
  };

  const verifyBtn = {
    textContent: 'জাতীয় পরিচয়পত্র যাচাই করুন',
    get disabled() { return unsolvedTurnstile; },
    hidden: false,
    style: {},
    classList: { contains: (c) => (c === 'v-btn--disabled' ? unsolvedTurnstile : c === 'verify-btn') },
    getAttribute: (a) => (a === 'aria-disabled' && unsolvedTurnstile ? 'true' : null),
    closest: () => null,
    click() { advanceTab(); },
  };
  const footerNextBtn = {
    textContent: 'পরবর্তী ধাপ',
    disabled: false, hidden: false, style: {},
    classList: makeClassList(['family-card-form-footer__btn--next', 'primary']),
    getAttribute: () => null,
    closest: () => null,
    click() { advanceTab(); },
  };
  const footerDraftBtn = {
    textContent: 'সংরক্ষণ',
    disabled: false, hidden: false, style: {},
    classList: makeClassList(['family-card-form-footer__btn', 'primary--text']),
    getAttribute: () => null,
    closest: () => null,
    click() { draftClicked = true; },
  };
  const footerSubmitBtn = {
    textContent: mode === 'migrated' ? 'জমা দিন' : 'সাবমিট করুন',
    get disabled() { return mode === 'migrated' ? !consentChecked : false; },
    hidden: false, style: {},
    classList: { contains: (c) => (c === 'v-btn--disabled' ? (mode === 'migrated' && !consentChecked) : c === 'family-card-form-footer__btn--submit') },
    getAttribute: () => null,
    closest: () => null,
    click() {
      submitClicked = true;
      if (mode === 'new') confirmDialogOpen = true;
      else { onSuccessPage = true; syncDisplay(); }
    },
  };
  const confirmOkBtn = {
    textContent: 'নিশ্চিত করুন',
    disabled: false, hidden: false, style: {},
    classList: makeClassList(['primary']),
    getAttribute: () => null,
    closest: () => null,
    click() {
      confirmDialogClicked = true;
      confirmDialogOpen = false;
      onSuccessPage = true;
      syncDisplay();
    },
  };
  const confirmDialogEl = {
    style: { display: '' },
    textContent: 'ফর্ম জমা দেওয়ার নিশ্চিতকরণ আপনি কি নিশ্চিত? বাতিল করুন নিশ্চিত করুন',
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [confirmOkBtn],
  };
  const newSurveyLink = {
    getAttribute: (a) => (a === 'href' ? '/online-application-family-card' : null),
    textContent: 'নতুন শুমারি তৈরি করুন',
    closest: () => null,
    click() { newSurveyLinkClicked = true; },
  };
  const successRoot = {
    hidden: false,
    style: { display: '' },
    closest: () => null,
    textContent: 'ফ্যামিলি কার্ড শুমারি সফলভাবে জমা হয়েছে পরিবার আইডি ৬৪৭৫৮৮১৮৮০',
    querySelector: (sel) => (sel === '.fc-success-id-box' ? { textContent: 'পরিবার আইডি ৬৪৭৫৮৮১৮৮০', querySelector: () => ({ textContent: '৬৪৭৫৮৮১৮৮০' }) } : null),
    querySelectorAll: () => [newSurveyLink],
  };

  const doc = {
    getElementById: (id) => (id === 'family-card-success' && onSuccessPage ? successRoot : null),
    querySelector: (sel) => {
      if (sel === '.fc-success-card' && onSuccessPage) return successRoot;
      if (sel.includes('.verify-btn') && stepOrder[activeIdx] === '0') return verifyBtn;
      if (sel === '.family-card-form-footer__btn--next' && stepOrder[activeIdx] !== '11' && !onSuccessPage) return footerNextBtn;
      if (sel === '.family-card-form-footer__btn--submit' && stepOrder[activeIdx] === '11' && !onSuccessPage) return footerSubmitBtn;
      if (sel.includes('.v-messages.error--text') && stuckOnTab && stepOrder[activeIdx] === stuckOnTab) return {};
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '.halnagad-tab-pane') return mode === 'migrated' ? panels : [];
      const m = sel.match(/data-family-card-tab="([^"]+)"/);
      if (m) {
        const hits = panels.filter((p) => p.getAttribute('data-family-card-tab') === m[1]);
        return (mode === 'new' && m[1] === '0' && outerCard) ? [outerCard, ...hits] : hits;
      }
      if (sel.includes('.v-dialog--active')) return confirmDialogOpen ? [confirmDialogEl] : [];
      if (sel.includes('.family-card-form-footer')) {
        return stepOrder[activeIdx] === '11' ? [footerDraftBtn, footerSubmitBtn] : [footerDraftBtn, footerNextBtn];
      }
      return [];
    },
  };

  const originalPayload = {
    step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'নারী' },
    step2: { nameBn: 'মোছাঃ ছাকিরন নেছা', mobile: unfixableStep2Blocker ? '12345' : '01712345678' },
    step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
    step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
    step6: { accountType: 'ব্যাংক অ্যাকাউন্ট', accountNumber: '01712345678' },
    step8_eligibility: { wallMaterial: 'ইট/সিমেন্ট', roofMaterial: 'টিন/কাঠ', rooms: '2' },
    step9_members: [],
    step10_money: { food: 1000, health: 500, education: 0, income: 500 }, // intentionally 2000 -> auto-fixed by supervisor!
    step11: { entryMobile: '01712345678' },
  };
  const payloadSnapshotBefore = JSON.stringify(originalPayload);

  const timers = [];
  const fastSetTimeout = (fn, ms) => {
    const id = setTimeout(fn, Math.min(ms || 0, 5));
    timers.push(id);
    return id;
  };
  const fastSetInterval = (fn, ms) => {
    const id = setInterval(fn, Math.min(ms || 20, 20));
    timers.push(id);
    return id;
  };

  const sandbox = createSandbox({
    document: doc,
    setTimeout: fastSetTimeout,
    setInterval: fastSetInterval,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    activeLockedApp: { appId: 'app-e2e-1', canonicalDocNumber: '5512912287', applicantNameBn: 'মোছাঃ ছাকিরন নেছা', payload: originalPayload },
    activeLockedMedia: { photoData: 'data:image/jpeg;base64,A', signatureData: 'data:image/jpeg;base64,B', houseData: 'data:image/jpeg;base64,C' },
    autoPilotActive: true,
    autoPilotAutoSubmit: autoSubmit,
    continuousAutoPilot: continuous,
    isApplyingActiveStep: false,
    topQueueApps: [],
    dbMemberProtectState: { conflicts: [] },
    dbMatchedDraftState: { memberMatch: null },
    setAutoPilotActiveState(v) { sandbox.autoPilotActive = Boolean(v); },
    verifyPortalMatchesActiveApp: () => true,
    isUserActivelyInteracting: () => false,
    renderTopQueueBar: () => {},
    showToast: (msg) => toasts.push(String(msg)),
    scrapeFamilyId: () => (onSuccessPage ? '6475881880' : ((alreadyVerifiedStep0 || activeIdx > 0) ? '9001122334' : '')),
    applyActiveAppForVisibleTabs: async () => { visitedTabs.push(stepOrder[activeIdx]); },
    attachActiveAppMediaToTab9: async () => 3,
    inspectSection3Media: () => ({ photo: { status: 'ok', ok: true }, signature: { status: 'ok', ok: true }, house: { status: 'ok', ok: true }, allValid: true }),
    buildMergedBookmarkletPayload: () => ({
      ...originalPayload,
      step10_money: moneyFixed
        ? { food: 1200, health: 500, education: 0, income: 800, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 }
        : originalPayload.step10_money,
    }),
    applyBmPageAutoFixToPortal: async (stepNo, fixes) => {
      autoFixesApplied.push({ stepNo, fixes });
      if (stepNo === 10 && fixes.step10_money) moneyFixed = true;
      return 1;
    },
    runBookmarkletAiSupervisorCheck: async (stepNo) => {
      if (aiSupervisorFail) throw new Error('Simulated 503');
      return { success: true, scoped_step: stepNo, approval_score: 98, blockers: [], warnings: [], auto_fixes: {}, model_used: 'gemini-3.1-flash-lite' };
    },
    showBmPreSubmitConfirmModal: () => {},
    completeActiveLockedApp: (reason, opts) => {
      completedWith = { reason, govFamilyId: opts?.govFamilyId || '' };
      if (continuous && onSuccessPage) newSurveyLink.click();
    },
  });

  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'TAB_STEP_TITLE_MAP',
    'HALNAGAD_HEADING_TO_TAB',
    'syncHalnagadTabAttributes',
    'isPanelActiveVisible',
    'getPortalTabPanel',
    'detectPortalSuccessPage',
    'BM_PORTAL_TAB_TO_STEP',
    'BM_SUP_STEP_FIX_KEYS',
    'getActivePortalTabAttr',
    'getActivePortalStepNumber',
    'mergeScopedAutoFixes',
    'parseBmStepNum',
    'scopeBmAutoFixes',
    'scopeBmAuditToStep',
    'runBookmarkletFullHumanAudit',
    'detectHumanVerificationChallenge',
    'isPortalButtonClickable',
    'clickPortalStepNext',
    'clickPortalFinalSubmit',
    'clickPortalSubmitConfirmDialog',
    'hasVisiblePortalErrorModalOrAlert',
    'schedulePostSubmitCompletionCheck',
    'isRunningAutoPilot',
    'turnstileResumeTimer',
    'keyboardResumeTimer',
    'waitForApplyingStepIdle',
    'runGuidedAutoPilot',
  ]);
  vm.runInContext(code, sandbox);

  return {
    sandbox,
    cleanup: () => { timers.forEach((id) => { clearTimeout(id); clearInterval(id); }); },
    getState: () => ({
      activeTab: stepOrder[activeIdx],
      visitedTabs,
      onSuccessPage,
      confirmDialogClicked,
      submitClicked,
      draftClicked,
      captchaClicked,
      newSurveyLinkClicked,
      completedWith,
      autoFixesApplied,
      toasts,
      autoPilotActive: sandbox.autoPilotActive,
      payloadMutated: JSON.stringify(originalPayload) !== payloadSnapshotBefore,
    }),
  };
}

test('[FUNCTIONAL] New Application End-to-End Auto-Pilot + Per-Page AI Supervisor (Steps 1→11 → Auto-Fix Step 10 → Submit → Confirm → #family-card-success → Next Survey)', async () => {
  const h = createAutoPilotHarness({ mode: 'new', unsolvedTurnstile: false, autoSubmit: true, continuous: true });
  try {
    await h.sandbox.runGuidedAutoPilot();
    await new Promise((r) => setTimeout(r, 60));
    const st = h.getState();
    assert.deepEqual(st.visitedTabs, ['0', '1', '9', '2', '3', '4', '5', '6', '10', '7', '11'], 'Must traverse all 11 visible New App steps dynamically (skipping hidden tab 8)');
    assert.ok(st.autoFixesApplied.some((f) => f.stepNo === 10), 'Per-page AI Supervisor must auto-fix Step 10 money imbalance');
    assert.equal(st.submitClicked, true, 'Must click সাবমিট করুন on Step 11');
    assert.equal(st.confirmDialogClicked, true, 'Must click নিশ্চিত করুন in confirmation dialog');
    assert.equal(st.onSuccessPage, true, 'Must reach #family-card-success');
    assert.equal(st.completedWith?.govFamilyId, '6475881880', 'Must extract real Gov Family ID ৬৪৭৫৮৮১৮৮০');
    assert.equal(st.newSurveyLinkClicked, true, 'Continuous Auto-Pilot must click নতুন শুমারি তৈরি করুন');
    assert.equal(st.captchaClicked, false, 'Must NEVER auto-click CAPTCHA');
    assert.equal(st.payloadMutated, false, 'Read-only data lock: must NEVER mutate activeLockedApp.payload');
  } finally {
    h.cleanup();
  }
});

test('[FUNCTIONAL] Migrated Application End-to-End Auto-Pilot + Per-Page AI Supervisor (All 9 Halnagad Panes → Consent → জমা দিন → Complete)', async () => {
  const h = createAutoPilotHarness({ mode: 'migrated', autoSubmit: true, continuous: false });
  try {
    await h.sandbox.runGuidedAutoPilot();
    await new Promise((r) => setTimeout(r, 60));
    const st = h.getState();
    assert.deepEqual(st.visitedTabs, ['1', '2', '9', '3', '4', '5', '6', '10', '11'], 'Must traverse exact 9-step Migrated Halnagad order (including pane[0] media at position 3)');
    assert.ok(st.autoFixesApplied.some((f) => f.stepNo === 10), 'Per-page AI Supervisor must auto-fix Step 10 on Migrated form too');
    assert.equal(st.draftClicked, false, 'Must NEVER click সংরক্ষণ (Save Draft) instead of জমা দিন');
    assert.equal(st.submitClicked, true, 'Must wait for consent checkbox to enable জমা দিন and click it');
    assert.equal(st.completedWith?.govFamilyId, '6475881880');
    assert.equal(st.payloadMutated, false, 'Read-only data lock must hold on Migrated apps');
  } finally {
    h.cleanup();
  }
});

test('[FUNCTIONAL] Step 0 Cloudflare Turnstile pause-for-human & AI Supervisor blocker halt', async () => {
  // 1. Unsolved Turnstile -> pauses cleanly without clicking CAPTCHA
  const hCap = createAutoPilotHarness({ mode: 'new', unsolvedTurnstile: true });
  try {
    await hCap.sandbox.runGuidedAutoPilot();
    const st = hCap.getState();
    assert.equal(st.activeTab, '0', 'Must stay on Step 0 until human completes Turnstile');
    assert.equal(st.captchaClicked, false, 'CRITICAL SAFETY: must NEVER auto-click .manual-captcha');
    assert.equal(st.autoPilotActive, true, 'Must stay armed to auto-resume once human solves Turnstile');
  } finally {
    hCap.cleanup();
  }

  // 2. Unfixable Step 2 blocker (bad mobile) -> halts Auto-Pilot immediately on Step 2
  const hBlk = createAutoPilotHarness({ mode: 'migrated', unfixableStep2Blocker: true });
  try {
    await hBlk.sandbox.runGuidedAutoPilot();
    const st = hBlk.getState();
    assert.equal(st.activeTab, '1', 'Must halt immediately on Step 2 (tab 1) when unfixable mobile blocker exists');
    assert.equal(st.autoPilotActive, false, 'Auto-Pilot must deactivate on unfixable blocker');
    assert.equal(st.submitClicked, false);
  } finally {
    hBlk.cleanup();
  }

  // 3. Already-verified Step 0 (new application.txt Snap #1: scrapeFamilyId() already present, .verify-btn hidden, footer পরবর্তী ধাপ visible)
  const hPreVer = createAutoPilotHarness({ mode: 'new', alreadyVerifiedStep0: true, unsolvedTurnstile: false, autoSubmit: true, continuous: false });
  try {
    await hPreVer.sandbox.runGuidedAutoPilot();
    await new Promise((r) => setTimeout(r, 60));
    const st = hPreVer.getState();
    assert.deepEqual(st.visitedTabs, ['0', '1', '9', '2', '3', '4', '5', '6', '10', '7', '11'], 'Already-verified Step 0 must click পরবর্তী ধাপ and traverse all 11 tabs without stalling');
    assert.equal(st.submitClicked, true);
    assert.equal(st.onSuccessPage, true);
  } finally {
    hPreVer.cleanup();
  }
});

// ============================================================================
// PART 3: NON-FUNCTIONAL TESTS (PERFORMANCE, RESILIENCE, LOOP-GUARD, SECURITY)
// ============================================================================

test('[NON-FUNCTIONAL] Performance & Zero-Freeze Benchmarks (Active-Step Detection, 500x Full Human Audits, Lossless Media Bypass)', async (t) => {
  const perfCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'TAB_STEP_TITLE_MAP',
    'HALNAGAD_HEADING_TO_TAB',
    'syncHalnagadTabAttributes',
    'isPanelActiveVisible',
    'getPortalTabPanel',
    'BM_PORTAL_TAB_TO_STEP',
    'getActivePortalTabAttr',
    'getActivePortalStepNumber',
    'runBookmarkletFullHumanAudit',
    'scopeBmAuditToStep',
    'BM_SUP_STEP_FIX_KEYS',
    'parseBmStepNum',
    'scopeBmAutoFixes',
    'fitDataUrlForPortalSlot',
  ]);

  const panel5 = { classList: makeClassList(['v-expansion-panel']), style: { display: '' }, hidden: false, isConnected: true, getAttribute: () => '5', querySelector: () => null };
  const pCtx = createSandbox({
    document: {
      querySelectorAll: (sel) => (sel.includes('data-family-card-tab="5"') ? [panel5] : []),
      querySelector: () => null,
      createElement: () => { throw new Error('Canvas must not be touched for lossless server media'); },
    },
    activeLockedApp: { appId: 'perf-1' },
    activeLockedMedia: { photoData: 'data:image/jpeg;base64,A', signatureData: 'data:image/jpeg;base64,B', houseData: 'data:image/jpeg;base64,C' },
    topQueueApps: [],
    dbMemberProtectState: { conflicts: [] },
    dbMatchedDraftState: { memberMatch: null },
  });
  vm.runInContext(perfCode, pCtx);

  // 1. 1,000x getActivePortalStepNumber calls < 150ms (zero-reflow)
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    assert.equal(pCtx.getActivePortalStepNumber(), 8);
  }
  const stepDetectMs = performance.now() - t0;
  assert.ok(stepDetectMs < 150, `1,000x step detection took ${stepDetectMs.toFixed(1)}ms (budget < 150ms)`);

  // 2. 500x full 11-step audit (6 family members, including 02/01/1980 DOB boundary regression check) < 500ms (< 1ms per audit)
  const bigPayload = {
    step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'নারী' },
    step2: { nameBn: 'মোছাঃ আমেনা বেগম', nameEn: 'MST. AMENA BEGUM', fatherBn: 'মোঃ কাদের', motherBn: 'মোছাঃ সখিনা', mobile: '01712345678', maritalStatus: 'বিবাহিত', spouseBn: 'মোঃ জসিম' },
    step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
    step5: { totalMembers: 6, maleCount: 3, femaleCount: 3, transCount: 0 },
    step6: { accountType: 'ব্যাংক অ্যাকাউন্ট', accountNumber: '01712345678' },
    step8_eligibility: { wallMaterial: 'ইট/সিমেন্ট', roofMaterial: 'টিন/কাঠ', rooms: '3' },
    step9_members: [
      { nameBn: 'মোঃ জসিম', relation: 'স্বামী', gender: 'পুরুষ', dob: '01/01/1976', maritalStatus: 'বিবাহিত', docNumber: '1234567890', annualIncome: '60000' },
      { nameBn: 'মোঃ রাকিব', relation: 'পুত্র', gender: 'পুরুষ', dob: '01/01/2012', maritalStatus: 'অবিবাহিত', isStudent: 'হ্যাঁ', education: 'প্রাথমিক', docNumber: '20121234567890123', annualIncome: '0' },
      { nameBn: 'মোছাঃ মিথিলা', relation: 'কন্যা', gender: 'নারী', dob: '01/01/2015', maritalStatus: 'অবিবাহিত', isStudent: 'হ্যাঁ', education: 'প্রাথমিক', docNumber: '20151234567890123', annualIncome: '0' },
      { nameBn: 'মোঃ করিম', relation: 'দেবর', gender: 'পুরুষ', dob: '01/01/1984', maritalStatus: 'অবিবাহিত', docNumber: '1234567891', annualIncome: '30000' },
      { nameBn: 'মোছাঃ রুবিনা', relation: 'ননদ', gender: 'নারী', dob: '01/01/1987', maritalStatus: 'অবিবাহিত', docNumber: '1234567892', annualIncome: '0' },
    ],
    step10_money: { food: 1000, health: 500, education: 500, income: 500, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 },
    step11: { entryMobile: '01712345678' },
  };
  const t1 = performance.now();
  for (let i = 0; i < 500; i++) {
    const r = pCtx.scopeBmAuditToStep(pCtx.runBookmarkletFullHumanAudit(bigPayload), 9);
    assert.equal(r.blockers.length, 0);
  }
  const auditMs = performance.now() - t1;
  assert.ok(auditMs < 500, `500x 6-member audits took ${auditMs.toFixed(1)}ms (budget < 500ms)`);

  // 3. 100x lossless server image passthrough < 50ms & ZERO canvas creation
  const sampleJpg = `data:image/jpeg;base64,${'ABCD'.repeat(2000)}`;
  const t2 = performance.now();
  for (let i = 0; i < 100; i++) {
    const out = await pCtx.fitDataUrlForPortalSlot(sampleJpg, 1000, 1000, 198 * 1024, { preserveQuality: true });
    assert.equal(out, sampleJpg);
  }
  const mediaMs = performance.now() - t2;
  assert.ok(mediaMs < 50, `100x lossless media passthrough took ${mediaMs.toFixed(1)}ms (budget < 50ms)`);
  t.diagnostic(`Benchmarks: 1000x stepDetect=${stepDetectMs.toFixed(2)}ms | 500x 6-member audit=${auditMs.toFixed(2)}ms (${(auditMs / 500).toFixed(3)}ms/audit) | 100x lossless media=${mediaMs.toFixed(2)}ms`);
});

test('[NON-FUNCTIONAL] Resilience: Remote AI 503 Graceful Degradation & Infinite-Loop Guard on Stuck Portal Tab', async () => {
  // 1. Remote AI Supervisor fails (503) -> Auto-Pilot still completes cleanly using local deterministic supervisor
  const hFail = createAutoPilotHarness({ mode: 'migrated', aiSupervisorFail: true, autoSubmit: true, continuous: false });
  try {
    await hFail.sandbox.runGuidedAutoPilot();
    await new Promise((r) => setTimeout(r, 60));
    const st = hFail.getState();
    assert.equal(st.submitClicked, true, 'Auto-Pilot must degrade gracefully and still complete if remote AI returns 503');
  } finally {
    hFail.cleanup();
  }

  // 2. Portal validation blocks transition on tab="4" -> Auto-Pilot halts cleanly (no infinite loop!)
  const hStuck = createAutoPilotHarness({ mode: 'new', stuckOnTab: '4', autoSubmit: true });
  try {
    await hStuck.sandbox.runGuidedAutoPilot();
    const st = hStuck.getState();
    assert.equal(st.activeTab, '4');
    assert.equal(st.autoPilotActive, false, 'Auto-Pilot must halt cleanly on stuck portal tab');
    assert.equal(st.submitClicked, false);
    assert.ok(st.visitedTabs.filter((t) => t === '4').length <= 2, 'Must never loop infinitely on a stuck tab');
  } finally {
    hStuck.cleanup();
  }
});

test('[UNIT] Upgraded AI-Powered Supervisor Auto-Fixers (Relation Fixer, Gender Lock, Lifecycle Cascade, Cross-Step Sync, Nominee, Semantic Money & Fix Diffs)', async () => {
  const dagSrc = fs.readFileSync(path.join(ROOT, 'shared/household_dag.js'), 'utf8');
  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'isValidCalendarDate',
    'standardizeDate',
    'BM_PORTAL_TAB_TO_STEP',
    'BM_STEP_TO_PORTAL_TAB',
    'BM_SUP_STEP_FIX_KEYS',
    'parseBmStepNum',
    'scopeBmAutoFixes',
    'scopeBmAuditToStep',
    'runBookmarkletFullHumanAudit',
    'applyBmPageAutoFixToPortal',
  ]);

  const filledMemberPayloads = [];
  const ctx = createSandbox({
    window: {},
    document: {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('fm-member-card') ? [
        { classList: makeClassList(['fm-member-card', 'fm-member-card--self']), textContent: 'সদস্য - ১ (নিজ)' },
        { classList: makeClassList(['fm-member-card']), textContent: 'সদস্য - ২' },
      ] : []),
    },
    transliterateBnToEn: (bn) => (bn.includes('আব্দুল') ? 'MD. ABDUL KARIM' : 'MST. FATEMA BEGUM'),
    isSamePersonName: () => true,
    activeLockedApp: { appId: 'fix-suite-1' },
    activeLockedMedia: null,
    topQueueApps: [],
    dbMemberProtectState: { conflicts: [] },
    dbMatchedDraftState: { memberMatch: null },
    getPortalTabPanel: () => null,
    fillMemberCard: async (_card, payload) => { filledMemberPayloads.push(payload); },
  });
  vm.runInContext(dagSrc, ctx, { filename: 'shared/household_dag.js' });
  ctx.FC_HOUSEHOLD_DAG = ctx.window.FC_HOUSEHOLD_DAG || ctx.FC_HOUSEHOLD_DAG;
  vm.runInContext(code, ctx);

  const testPayload = {
    step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'নারী' },
    step2: {
      nameBn: 'মোছাঃ ফাতেমা বেগম',
      nameEn: 'ফাতেমা', // Bangla leaked into English field!
      fatherBn: 'মোঃ আব্দুল করিম',
      fatherEn: '', // Missing English father name!
      motherBn: 'মোছাঃ রহিমা',
      motherEn: 'MST. RAHIMA',
      maritalStatus: 'বিবাহিত',
      spouseBn: '', // Missing spouseBn — should sync from Step 9 স্বামী!
      mobile: '+8801712-345678', // Needs 11-digit normalization!
      religion: 'ইসলাম',
    },
    step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '৭৭২১', village: 'বসাকুষ্টিয়া' },
    step5: { totalMembers: 5, maleCount: 3, femaleCount: 2, transCount: 0, abroadMale: 4, abroadFemale: 0, abroadTrans: 0 }, // abroadMale > maleCount!
    step6: { accountType: 'বিকাশ (MFS)', accountNumber: '' }, // Empty MFS -> suggest valid Step 2 mobile!
    step7_nominee: { nameBn: 'মোছাঃ ফাতেমা বেগম', docNumber: '5512912287' }, // Self-nominee -> suggest adult স্বামী!
    step8_eligibility: { headAge: '৩০ বছরের নিচে', spouseEducation: 'নিরক্ষর', foreignRemittance: 'না', roofMaterial: 'পাকা/ছাদ', wallMaterial: 'বাঁশ/মাটি', rooms: '0' },
    step9_members: [
      { nameBn: 'মোঃ রফিকুল ইসলাম', fatherBn: 'মোঃ শামসুল হক', motherBn: 'মোছাঃ আনোয়ারা বেগম', spouseBn: 'মোছাঃ ফাতেমা বেগম', relation: 'স্বামী', gender: 'নারী', dob: '01/01/1975', maritalStatus: 'অবিবাহিত', education: 'এসএসসি/সমমান', religion: 'ইসলাম', docNumber: '1234567890' },
      { nameBn: 'মোঃ সোহেল', fatherBn: 'মোঃ শামসুল হক', motherBn: 'মোছাঃ আনোয়ারা বেগম', relation: 'ভাই', gender: 'পুরুষ', dob: '01/01/1986', maritalStatus: 'অবিবাহিত', religion: 'ইসলাম', docNumber: '1234567891' }, // Husband's brother wrongly tagged ভাই -> must fix to দেবর!
      { nameBn: 'মোছাঃ নুসরাত', relation: 'নাতনি', gender: 'নারী', dob: '01/01/2023', maritalStatus: 'বিবাহিত', isStudent: 'হ্যাঁ', education: 'প্রাথমিক', annualIncome: '3000', govtJob: 'হ্যাঁ', religion: 'ইসলাম', docNumber: '20231234567890123' }, // Typo নাতনি -> নাতিন + infant 0-4 cascade!
    ],
    step10_money: { food: 1000, health: 500, education: 500, income: 500, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 },
    step11: { entryMobile: '01712345678' },
  };

  const audit = ctx.runBookmarkletFullHumanAudit(testPayload);

  // 1. Relation Auto-Fixer + Typo Fixer + Gender Lock + Married Guard + Infant Cascade
  assert.ok(Array.isArray(audit.auto_fixes.step9_members), 'Must generate step9_members auto-fixes');
  assert.equal(audit.auto_fixes.step9_members[0].gender, 'পুরুষ', 'স্বামী relation must lock gender to পুরুষ');
  assert.equal(audit.auto_fixes.step9_members[0].maritalStatus, 'বিবাহিত', 'স্বামী cannot be অবিবাহিত');
  assert.equal(audit.auto_fixes.step9_members[1].relation, 'দেবর', 'Husband brother (parents match husband) wrongly marked ভাই must auto-fix to দেবর');
  assert.equal(audit.auto_fixes.step9_members[2].relation, 'নাতিন', 'Portal typo নাতনি must auto-fix to নাতিন');
  assert.equal(audit.auto_fixes.step9_members[2].education, 'প্রতিষ্ঠানে যায়নি', 'Infant 0-4 cascade must fix education');
  assert.equal(audit.auto_fixes.step9_members[2].isStudent, 'না', 'Infant 0-4 cascade must fix isStudent');
  assert.equal(audit.auto_fixes.step9_members[2].annualIncome, '0', 'Infant 0-4 cascade must fix annualIncome');

  // 2. Step 2 auto-fixes (English translit + spouse sync from স্বামী + mobile normalization)
  assert.equal(audit.auto_fixes.step2.nameEn, 'MST. FATEMA BEGUM');
  assert.equal(audit.auto_fixes.step2.fatherEn, 'MD. ABDUL KARIM');
  assert.equal(audit.auto_fixes.step2.spouseBn, 'মোঃ রফিকুল ইসলাম');
  assert.equal(audit.auto_fixes.step2.mobile, '01712345678');

  // 3. Step 4 Bangla postcode normalization
  assert.equal(audit.auto_fixes.step4.postcode, '7721');

  // 4. Step 5 abroad clamp + Step 6 MFS fallback + Step 7 smart adult nominee replacement
  assert.ok(audit.auto_fixes.step5.abroadMale <= audit.auto_fixes.step5.maleCount, 'Abroad male must be clamped to <= total male');
  assert.equal(audit.auto_fixes.step6.accountNumber, '01712345678', 'Empty MFS account should suggest valid Step 2 mobile');
  assert.equal(audit.auto_fixes.step7_nominee?.nameBn, 'মোঃ রফিকুল ইসলাম', 'Self-nominee must auto-suggest adult স্বামী');

  // 5. Step 8 headAge bucket (live portal bands: ১৮-৪০ / ৪১-৫৯ / ৬০ বছরের বেশী) + spouseEducation sync + foreignRemittance sync + roof/wall fix + rooms=1
  assert.equal(audit.auto_fixes.step8_eligibility.headAge, '৪১-৫৯ বছর');
  assert.equal(audit.auto_fixes.step8_eligibility.spouseEducation, 'এসএসসি/সমমান');
  assert.equal(audit.auto_fixes.step8_eligibility.foreignRemittance, 'হ্যাঁ');
  assert.equal(audit.auto_fixes.step8_eligibility.wallMaterial, 'ইট/সিমেন্ট');
  assert.equal(audit.auto_fixes.step8_eligibility.rooms, '1');

  // 6. Step 10 semantic money rebalancer when 0 children/students
  const noChildAudit = ctx.runBookmarkletFullHumanAudit({
    ...testPayload,
    step9_members: [testPayload.step9_members[0]], // only adult স্বামী -> 0 children/students
  });
  assert.equal(noChildAudit.auto_fixes.step10_money.education, 0, '0 children/students must zero out education spend');
  assert.equal(noChildAudit.auto_fixes.step10_money.income, 1000, 'Moved 500 from education -> income keeping exact 2500');

  // 7. Visual Before -> After fix_diffs populated & properly page-scoped
  assert.ok(Array.isArray(audit.fix_diffs) && audit.fix_diffs.length >= 10, `Expected >=10 fix diffs, got ${audit.fix_diffs?.length}`);
  const scoped9 = ctx.scopeBmAuditToStep(audit, 9);
  assert.ok(scoped9.fix_diffs.every((d) => d.step === 9), 'Scoped fix_diffs must contain only Step 9 diffs');

  // 8. applyBmPageAutoFixToPortal(9) passes BOTH relation and education to fillMemberCard!
  const appliedCnt = await ctx.applyBmPageAutoFixToPortal(9, { step9_members: [audit.auto_fixes.step9_members[1]] });
  assert.equal(appliedCnt, 1);
  assert.equal(filledMemberPayloads[0].relation, 'দেবর', 'applyBmPageAutoFixToPortal(9) must pass relation to fillMemberCard');
});

test('[UNIT] Clone App Cross-Check: Land Tiers, Daily/Monthly/Yearly Income Calculator & প্রবাসী → Abroad/Remittance + Real-Server অন্যান্য Mapping', () => {
  const cloneHtml = fs.readFileSync(path.join(ROOT, 'public/online-application-family-card/index.html'), 'utf8');
  const cloneAppJs = fs.readFileSync(path.join(ROOT, 'public/online-application-family-card/app.js'), 'utf8');
  const dagSrc = fs.readFileSync(path.join(ROOT, 'shared/household_dag.js'), 'utf8');

  // 1. Verify updated DSS Land tiers in Clone App index.html
  for (const landOpt of ['০.৫০ একর বা তার কম', 'ভূমিহীন (০.০০ একর)', '০.৫১ থেকে ১.০০ একর', '১.০১ থেকে ২.৫০ একর', '২.৫১ থেকে ৫.০০ একর', '৫.০০ একরের বেশি']) {
    assert.ok(cloneHtml.includes(landOpt), `Clone App #s8TotalLand must include "${landOpt}"`);
  }

  // 2. Verify Clone App income calculator (daily × 360, monthly × 12, yearly × 1)
  const incCode = extractDeclCode(cloneAppJs, ['normalizeDigits', 'toBnDigits', 'isProbashiOccupation', 'computeAnnualIncome', 'formatIncomeCalcHint']);
  const incCtx = createSandbox({});
  vm.runInContext(incCode, incCtx);
  assert.equal(incCtx.computeAnnualIncome('500', 'daily'), 180000, 'Daily 500 BDT -> 180,000 BDT/year');
  assert.equal(incCtx.computeAnnualIncome('১৫০০০', 'monthly'), 180000, 'Monthly ১৫০০০ BDT -> 180,000 BDT/year');
  assert.equal(incCtx.computeAnnualIncome('240000', 'yearly'), 240000, 'Yearly 240,000 -> 240,000');
  assert.ok(incCtx.formatIncomeCalcHint('500', 'daily', 180000).includes('১৮০০০০'));
  assert.equal(incCtx.isProbashiOccupation('প্রবাসী'), true);
  assert.equal(incCtx.isProbashiOccupation('প্রবাসি'), true);

  // 3. Verify DAG: প্রবাসী counts abroadMale / abroadFemale / abroadTrans by gender, sets foreign_remittance = হ্যাঁ, and maps real-server occupation -> অন্যান্য!
  const dagCtx = createSandbox({ window: {} });
  vm.runInContext(dagSrc, dagCtx);
  const DAG = dagCtx.window.FC_HOUSEHOLD_DAG;
  assert.deepEqual(Array.from(DAG.expandOptionAliases('occupation', 'প্রবাসী')), ['অন্যান্য'], 'Real portal occupation for প্রবাসী MUST select অন্যান্য');
  assert.deepEqual(Array.from(DAG.expandOptionAliases('occupation', 'প্রবাসি')), ['অন্যান্য'], 'Spelling variant প্রবাসি MUST also select অন্যান্য on real portal');

  const derived = DAG.deriveHouseholdProjections({
    step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'নারী' },
    step2: { nameBn: 'মোছাঃ আমেনা', maritalStatus: 'বিবাহিত', mobile: '01712345678' },
    step5: { mfsAccount: 'বিকাশ' },
    step8_eligibility: { foreign_remittance: 'না' },
    members: [
      { nameBn: 'মোঃ রফিক', relation: 'স্বামী', gender: 'পুরুষ', dob: '01/01/1976', occupation: 'প্রবাসী', annualIncome: '360000' },
      { nameBn: 'মোছাঃ মিম', relation: 'কন্যা', gender: 'নারী', dob: '01/01/2001', occupation: 'প্রবাসী', annualIncome: '240000' },
      { nameBn: 'আকাশ', relation: 'অন্যান্য আত্মীয়', gender: 'হিজড়া', dob: '01/01/1995', occupation: 'প্রবাসি', annualIncome: '180000' },
    ],
  });
  assert.equal(derived.step5.abroadMale, 1, 'Male প্রবাসী must increment abroadMale');
  assert.equal(derived.step5.abroadFemale, 1, 'Female প্রবাসী must increment abroadFemale');
  assert.equal(derived.step5.abroadTrans, 1, 'Third-gender প্রবাসী must increment abroadTrans');
  assert.equal(derived.step8_eligibility.foreign_remittance, 'হ্যাঁ', 'Any প্রবাসী member must auto-set foreign_remittance = হ্যাঁ');

  // 4. Verify Bookmarklet Supervisor detects & auto-fixes Step 5 প্রবাসী counts & Step 8 foreignRemittance = হ্যাঁ
  const supCode = extractDeclCode(bmSrc, ['normalizeDigits', 'toBnDigits', 'normalizeBn', 'isValidCalendarDate', 'standardizeDate', 'runBookmarkletFullHumanAudit']);
  const supCtx = createSandbox({
    document: { querySelector: () => null },
    activeLockedApp: null, activeLockedMedia: null, topQueueApps: [],
    dbMemberProtectState: { conflicts: [] }, dbMatchedDraftState: { memberMatch: null },
  });
  vm.runInContext(supCode, supCtx);
  const probAudit = supCtx.runBookmarkletFullHumanAudit({
    step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'নারী' },
    step2: { nameBn: 'মোছাঃ আমেনা', mobile: '01712345678', maritalStatus: 'বিবাহিত', spouseBn: 'মোঃ রফিক' },
    step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
    step5: { totalMembers: 3, maleCount: 1, femaleCount: 2, transCount: 0, abroadMale: 0, abroadFemale: 0, abroadTrans: 0 },
    step8_eligibility: { foreignRemittance: 'না', rooms: '2' },
    step9_members: [
      { nameBn: 'মোঃ রফিক', relation: 'স্বামী', gender: 'পুরুষ', dob: '01/01/1976', maritalStatus: 'বিবাহিত', occupation: 'প্রবাসী', govtJob: 'হ্যাঁ', docNumber: '1234567890' },
      { nameBn: 'মোছাঃ মিম', relation: 'কন্যা', gender: 'নারী', dob: '01/01/2001', maritalStatus: 'অবিবাহিত', occupation: 'প্রবাসী', docNumber: '1234567891' },
    ],
    step10_money: { food: 1200, health: 500, education: 0, income: 800, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 },
  });
  assert.equal(probAudit.auto_fixes.step5.abroadMale, 1, 'Supervisor must auto-fix Step 5 abroadMale from প্রবাসী member');
  assert.equal(probAudit.auto_fixes.step5.abroadFemale, 1, 'Supervisor must auto-fix Step 5 abroadFemale from প্রবাসী member');
  assert.equal(probAudit.auto_fixes.step8_eligibility.foreignRemittance, 'হ্যাঁ', 'Supervisor must auto-fix Step 8 foreignRemittance = হ্যাঁ');
  assert.equal(probAudit.auto_fixes.step9_members[0].govtJob, 'না', 'প্রবাসী must never have govtJob = হ্যাঁ');
});

test('[SECURITY + QA] AI-Powered Supervisor v4: strict token-only auth (client + Worker + kill-switch) & full Steps 1-11 cross-step dependencies', async () => {
  // 1. Bookmarklet client-side token-only auth enforcement (NO unauthenticated local fallback, NO wasted 403 call!)
  const authBmCode = extractDeclCode(bmSrc, [
    'normalizeRoomCode',
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'BM_SUP_STEP_FIX_KEYS',
    'parseBmStepNum',
    'scopeBmAutoFixes',
    'scopeBmAuditToStep',
    'isBmRoomFeatureAuthorized',
    'isBmSupervisorAuthorized',
    'runBookmarkletFullHumanAudit',
    'applyBmPageAutoFixToPortal',
    'bmSupervisorReviewCache',
    'downscaleHouseImageForSupervisor',
    'runBookmarkletAiSupervisorCheck',
  ]);
  let fetchCalledCount = 0;
  let mockSession = '';
  let mockFetchStatus = 200;
  const authCtx = createSandbox({
    window: {},
    document: { querySelector: () => null },
    roomCode: 'FC-101',
    bmApiAuthBlockedRoom: '',
    bmApiQuotaBackoffUntilMs: 0,
    lastSupervisorReview: null,
    activeLockedApp: { appId: 'APP_1' },
    activeLockedMedia: null,
    topQueueApps: [],
    dbMemberProtectState: { conflicts: [] },
    dbMatchedDraftState: { memberMatch: null },
    buildMergedBookmarkletPayload: () => ({
      step1: { docType: 'nid', docNumber: '5512912287', dob: '1985-01-01', gender: 'নারী' },
      step2: { nameBn: 'মোছাঃ রাহেলা', mobile: '01712345678', maritalStatus: 'বিবাহিত', spouseBn: 'করিম' },
      step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: '০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
      step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
      step10_money: { food: 1200, health: 500, education: 0, income: 800, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 },
    }),
    getBookmarkletApiHeaders: () => (mockSession ? { 'x-fc-room': 'FC-101', 'x-device-session': mockSession } : { 'x-fc-room': 'FC-101' }),
    showToast: () => {},
    fetch: async () => {
      fetchCalledCount++;
      return new Response(JSON.stringify(mockFetchStatus === 200
        ? { success: true, approval_score: 96, risk_level: 'low', blockers: [], warnings: [], auto_fixes: {}, model_used: 'gemini-3.1-flash-lite' }
        : { success: false, error: 'Unauthorized session' }), { status: mockFetchStatus, headers: { 'Content-Type': 'application/json' } });
    },
  });
  vm.runInContext(authBmCode, authCtx);

  // 1a. No room token/session -> strictly blocked locally with ZERO fetch calls and NO local fallback
  assert.equal(authCtx.isBmSupervisorAuthorized('FC-101'), false);
  const unauthRes = await authCtx.runBookmarkletAiSupervisorCheck(null, { forceRefresh: true });
  assert.equal(unauthRes.success, false);
  assert.equal(unauthRes.authRequired, true);
  assert.equal(unauthRes.model_used, 'auth-locked');
  assert.equal(fetchCalledCount, 0, 'Unauthenticated client must not waste API quota');
  assert.equal(await authCtx.applyBmPageAutoFixToPortal(1, { step1: { gender: 'নারী' } }), 0, 'Auto-fix must refuse unauthenticated caller');

  // 1b. Revoked session (server 403) -> must NOT fall back to local human supervisor
  mockSession = 'revoked_session_tok';
  mockFetchStatus = 403;
  const revokedRes = await authCtx.runBookmarkletAiSupervisorCheck(null, { forceRefresh: true });
  assert.equal(revokedRes.success, false);
  assert.equal(revokedRes.authRequired, true);
  assert.equal(revokedRes.model_used, 'auth-rejected');
  assert.equal(authCtx.bmApiAuthBlockedRoom, 'FC-101');

  // 1c. Admin remote kill-switch -> blocked cleanly
  authCtx.bmApiAuthBlockedRoom = '';
  authCtx.window.__fcDisableAiSupervisor = true;
  const killedRes = await authCtx.runBookmarkletAiSupervisorCheck(null, { forceRefresh: true });
  assert.equal(killedRes.success, false);
  assert.equal(killedRes.disabled, true);
  authCtx.window.__fcDisableAiSupervisor = false;

  // 1d. Valid authorized session -> succeeds cleanly
  mockSession = 'valid_session_tok';
  mockFetchStatus = 200;
  const okRes = await authCtx.runBookmarkletAiSupervisorCheck(null, { forceRefresh: true });
  assert.equal(okRes.success, true);
  assert.equal(okRes.model_used, 'gemini-3.1-flash-lite');

  // 2. Full Steps 1-11 Cross-Step Dependencies (Bookmarklet + Worker parity)
  const now = new Date();
  const futureMonth = now.getMonth() === 11 ? 12 : (now.getMonth() + 2);
  const turning18LaterThisYearDob = `${now.getFullYear() - (now.getMonth() === 11 ? 17 : 18)}-${String(futureMonth).padStart(2, '0')}-28`;

  const crossStepPayload = {
    selfMember: { occupation: 'গৃহিণী', govtJob: 'হ্যাঁ', education: 'নিরক্ষর', literacy: 'পড়তে ও লিখতে পারেন', safetyNet: 'হ্যাঁ' },
    step1: { docType: 'birth_certificate', docNumber: '19991234567890123', dob: turning18LaterThisYearDob, gender: 'নারী' }, // exact age 17 + BRC year mismatch!
    step2: { nameBn: 'মোছাঃ রাহেলা', nameEn: 'MST. RAHELA', mobile: '01712345678', maritalStatus: 'বিধবা', religion: 'ইসলাম' },
    step4: { division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'পৌরসভা', upazila: 'পাংশা', union: 'পাংশা পৌরসভা', ward: '০১', postcode: '7721', village: 'পাংশা', permSame: false, permVillage: '' },
    step5: { totalMembers: 2, maleCount: 1, femaleCount: 1, transCount: 0, mfsAccount: 'বিকাশ' },
    step6: { accountType: 'এমএফএস', ownership: 'স্বামী', bankName: 'নগদ', accountNumber: '01712345678' }, // widowed cannot have স্বামী ownership + MFS mismatch!
    step7_nominee: { nameBn: 'করিম', relation: 'স্বামী', docType: 'nid', docNumber: '12345', dob: `${now.getFullYear() - 15}-01-10` }, // invalid doc + minor nominee + widowed স্বামী!
    step8_eligibility: {
      residenceLocation: 'ইউনিয়ন/পল্লী এলাকায়', // mismatches পৌরসভা!
      spouseEducation: 'মাধ্যমিক', // widowed must be স্বামী নেই/ প্রযোজ্য নয়!
      safetyNet: 'না', // mismatches selfMember safetyNet=হ্যাঁ!
      cookingFuel: 'এলপিজি গ্যাস',
      lpgUsage: '০ কেজি',
      electricitySource: 'বিদ্যুৎ নেই',
      assets_owned: ['বৈদ্যুতিক পাখা', 'মোবাইল ফোন'],
      rooms: '2'
    },
    step9_members: [
      { nameBn: 'আব্দুল হক', relation: 'পিতা', gender: 'পুরুষ', dob: `${now.getFullYear() - 25}-01-01`, maritalStatus: 'বিবাহিত', religion: 'ইসলাম', docType: 'nid', docNumber: '123456', safetyNet: 'হ্যাঁ', govCardType: '' } // invalid doc + father age gap < 13 + empty govCardType!
    ],
    step10_money: { food: -100, health: 600, education: 0, income: 2000, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 }, // negative bucket!
    step11: { entryMobile: '01712345678', consentAgreed: false }
  };

  const bmAudit = authCtx.runBookmarkletFullHumanAudit(crossStepPayload);
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-APPLICANT-MINOR'), 'Exact calendar age must catch 17-year-old minor');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-BRC-YEAR'), 'Step 1 BRC birth-year prefix mismatch must block');
  assert.ok(bmAudit.warnings.some((w) => w.id === 'SUP-PERM-ADDRESS'), 'Step 4 permSame=false with empty permVillage must warn');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-S6-OWNERSHIP') && bmAudit.auto_fixes.step6.ownership === 'নিজ', 'Widowed Step 6 ownership=স্বামী must block & auto-fix to নিজ');
  assert.equal(bmAudit.auto_fixes.step6.bankName, 'বিকাশ', 'Step 5 MFS বিকাশ must auto-sync Step 6 bankName');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-NOMINEE-DOC'), 'Invalid nominee doc length must block');
  assert.ok(bmAudit.warnings.some((w) => w.id === 'SUP-NOMINEE-MINOR'), 'Minor nominee (<18) must warn');
  assert.ok(bmAudit.warnings.some((w) => w.id === 'SUP-NOMINEE-SPOUSE'), 'Widowed applicant with nominee relation=স্বামী must warn');
  assert.equal(bmAudit.auto_fixes.step8_eligibility.residenceLocation, 'পৌরসভা এলাকায়', 'Step 4 পৌরসভা must auto-fix Step 8 residenceLocation');
  assert.equal(bmAudit.auto_fixes.step8_eligibility.spouseEducation, 'স্বামী নেই/ প্রযোজ্য নয়', 'Widowed Step 2 must auto-fix Step 8 spouseEducation');
  assert.equal(bmAudit.auto_fixes.step8_eligibility.safetyNet, 'হ্যাঁ', 'Member safetyNet=হ্যাঁ must auto-fix Step 8 safetyNet');
  assert.equal(bmAudit.auto_fixes.step8_eligibility.lpgUsage, '১২ কেজি', 'LPG fuel with 0 kg must auto-fix to ১২ কেজি');
  assert.ok(bmAudit.warnings.some((w) => w.id === 'SUP-ELEC-ASSETS'), 'No-electricity with electric fan must warn');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-SELF-GOVT-JOB'), 'selfMember housewife with govtJob=হ্যাঁ must block');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-MEMBER-DOC'), 'Dependent member invalid doc length must block');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-AGE-GAP'), 'Father age gap < 13 years must block');
  assert.ok(bmAudit.warnings.some((w) => w.id === 'SUP-MEMBER-GOVCARD'), 'Member safetyNet=হ্যাঁ without govCardType must warn');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-MONEY-2500'), 'Negative money bucket must block & rebalance');
  assert.ok(bmAudit.blockers.some((b) => b.id === 'SUP-CONSENT'), 'Unchecked Step 11 consent must block');

  // 3. Worker /api/supervisor-review strict auth + full Steps 1-11 prompt payload + Admin kill-switch
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  let capturedAiPromptBody = '';
  const wCtx = createSandbox({
    Response, Request, Headers, AbortController, crypto: globalThis.crypto, TextEncoder,
    fetch: async (_url, init) => {
      capturedAiPromptBody = String(init?.body || '');
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ approval_score: 70, risk_level: 'critical', summary_bn: 'ধাপ ১–১১ অসঙ্গতি পাওয়া গেছে', extra_warnings: [] }) }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const r2Store = new Map();
  const mockR2 = {
    get: async (k) => (r2Store.has(k) ? { etag: 'e1', json: async () => JSON.parse(r2Store.get(k)), text: async () => r2Store.get(k) } : null),
    put: async (k, v) => { r2Store.set(k, typeof v === 'string' ? v : JSON.stringify(v)); return { etag: 'e2' }; },
    delete: async (k) => { r2Store.delete(k); }
  };
  const prodEnv = {
    FC_ENVIRONMENT: 'production',
    FC_ADMIN_TOKEN: 'TEST_ADM_SECRET',
    FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['AUTH_TOK_101'] }),
    GEMINI_API_KEY: 'AIzaTestKey',
    FC_MEDIA: mockR2
  };
  const callSup = (hdrs = {}, bodyObj = { payload: crossStepPayload, context: { aiProvider: 'gemini_free' } }) =>
    wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...hdrs },
      body: JSON.stringify(bodyObj)
    }), prodEnv, { waitUntil() {} });

  // 3a. Unauthenticated & wrong token strictly rejected (403)
  assert.equal((await callSup({})).status, 403);
  assert.equal((await callSup({ 'x-fc-room': 'FC-101', 'x-collector-token': 'WRONG' })).status, 403);

  // 3b. Authorized token succeeds (200), catches cross-step rules, and sends rich Steps 1-11 snapshot to AI model
  const srvRes = await callSup({ 'x-fc-room': 'FC-101', 'x-collector-token': 'AUTH_TOK_101' });
  assert.equal(srvRes.status, 200);
  const srvJson = await srvRes.json();
  assert.equal(srvJson.success, true);
  assert.equal(srvJson.auto_fixes.step6.ownership, 'নিজ');
  assert.equal(srvJson.auto_fixes.step8_eligibility.residenceLocation, 'পৌরসভা এলাকায়');
  assert.equal(srvJson.auto_fixes.step8_eligibility.safetyNet, 'হ্যাঁ');
  assert.equal(srvJson.auto_fixes.step8_eligibility.lpgUsage, '১২ কেজি');
  assert.ok(capturedAiPromptBody.includes('step4_address') && capturedAiPromptBody.includes('step7_nominee') && capturedAiPromptBody.includes('selfMember'), 'AI Supervisor prompt must receive complete Steps 1-11 context');

  // 3c. Admin remote kill-switch (PUT /api/admin/config features.aiSupervisor = false) returns 503 for non-admin immediately
  const killPut = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': 'TEST_ADM_SECRET' },
    body: JSON.stringify({ config: { features: { aiSupervisor: false } } })
  }), prodEnv, { waitUntil() {} });
  assert.equal(killPut.status, 200);
  const disabledSrvRes = await callSup({ 'x-fc-room': 'FC-101', 'x-collector-token': 'AUTH_TOK_101' });
  assert.equal(disabledSrvRes.status, 503);
});

test('[SECURITY] Unauthorized Users Ignore ALL Yesterday & Today Updates (Portal Tables, CSV Export, 18+ Not-Submitted, Not-Listed Scanner, AI Supervisor) in Bookmarklet & Extension', async () => {
  const extSrc = fs.readFileSync(path.join(ROOT, 'extension/content.js'), 'utf8');

  // --- 1. Bookmarklet unauthorized lockout + DOM cleanup ---
  let bmFetchCount = 0;
  let bmRemovedIds = [];
  let bmModals = {
    'fc-bm-tbl-export-modal': { style: { display: 'flex' } },
    'fc-bm-not-submitted-modal': { style: { display: 'flex' } },
  };
  let bmCreatedEls = 0;
  const makeRemovable = (id) => ({ id, remove: () => bmRemovedIds.push(id), classList: makeClassList(['fc-bm-tbl-row-hidden']), dataset: { fcTblSig: 'old' } });
  const bmAuthCtx = createSandbox({
    roomCode: 'FC-101',
    bmApiAuthBlockedRoom: '',
    window: { __fcDisableAiSupervisor: false },
    portalTableHousesCache: { houses: [], cards: [], room: '', fetchedAtMs: 0 },
    portalTableAllAppsCache: { apps: [], room: '', fetchedAtMs: 0 },
    portalTableLastAttemptMs: 0,
    portalTableFailCount: 0,
    portalTableHousesPromise: null,
    getBookmarkletApiHeaders: () => ({ 'x-fc-room': 'FC-101' }), // NO x-device-session!
    isBmApiPausedForRoom: () => false,
    fetchBookmarkletApi: async () => { bmFetchCount++; return { ok: true, status: 200, json: async () => ({}) }; },
    callAppsApi: async () => { bmFetchCount++; return { ok: true, status: 200, json: {} }; },
    detectPortalListPageContext: () => ({ listType: 'drafts', tableEl: {}, wrapEl: {} }),
    getActiveNotListedDialog: () => ({ querySelector: () => ({ querySelector: () => null }) }),
    ensurePortalTableStyles: () => { bmCreatedEls++; },
    document: {
      hidden: false,
      body: { appendChild: () => { bmCreatedEls++; } },
      createElement: () => { bmCreatedEls++; return { style: {}, querySelector: () => ({}) }; },
      getElementById: (id) => bmModals[id] || null,
      querySelectorAll: (sel) => {
        if (sel.includes('#fc-bm-tbl-summary-bar')) return [makeRemovable('fc-bm-tbl-summary-bar'), makeRemovable('data-fc-tbl-col')];
        if (sel.includes('#fc-bm-not-listed-toolbar')) return [makeRemovable('fc-bm-not-listed-toolbar')];
        return [];
      },
    },
  });
  vm.runInContext(extractDeclCode(bmSrc, [
    'normalizeRoomCode',
    'isBmRoomFeatureAuthorized',
    'isBmSupervisorAuthorized',
    'openNotSubmitted18PlusModal',
    'fillNotListedEntryDialog',
    'enhanceNotListedDialog',
    'openPortalCsvExportModal',
    'fetchPortalTableServerData',
    'enhancePortalApplicationsTable',
  ]), bmAuthCtx);

  assert.equal(bmAuthCtx.isBmRoomFeatureAuthorized('FC-101'), false);
  assert.equal(bmAuthCtx.isBmSupervisorAuthorized('FC-101'), false);
  assert.equal(bmAuthCtx.enhancePortalApplicationsTable(true), false, 'Portal table overlay must be ignored when unauthorized');
  assert.ok(bmRemovedIds.includes('fc-bm-tbl-summary-bar') && bmRemovedIds.includes('data-fc-tbl-col'), 'Previously injected table bar/columns must be cleaned up');
  assert.equal(bmModals['fc-bm-tbl-export-modal'].style.display, 'none', 'Export modal must be hidden when unauthorized');
  assert.equal(bmModals['fc-bm-not-submitted-modal'].style.display, 'none', '18+ Not-Submitted modal must be hidden when unauthorized');
  await bmAuthCtx.fetchPortalTableServerData(true);
  bmAuthCtx.openPortalCsvExportModal();
  bmAuthCtx.openNotSubmitted18PlusModal();
  assert.equal(bmAuthCtx.enhanceNotListedDialog(), false, 'Not-Listed dialog scanner toolbar must be ignored when unauthorized');
  assert.ok(bmRemovedIds.includes('fc-bm-not-listed-toolbar'), 'Pre-existing Not-Listed toolbar must be removed');
  assert.equal(bmAuthCtx.fillNotListedEntryDialog({ name_bn: 'টেস্ট', doc_number: '1234567890' }), 0, 'Not-Listed auto-fill must be ignored when unauthorized');
  assert.equal(bmFetchCount, 0, 'Unauthorized user must trigger ZERO table/server API fetches');
  assert.equal(bmCreatedEls, 0, 'Unauthorized user must create ZERO modal/style DOM elements');

  // Authorized session unlocks room features; Admin aiSupervisor=false disables only supervisor, NOT portal tables/CSV
  bmAuthCtx.getBookmarkletApiHeaders = () => ({ 'x-fc-room': 'FC-101', 'x-device-session': 'valid-sess-token' });
  assert.equal(bmAuthCtx.isBmRoomFeatureAuthorized('FC-101'), true);
  assert.equal(bmAuthCtx.isBmSupervisorAuthorized('FC-101'), true);
  bmAuthCtx.window.__fcDisableAiSupervisor = true;
  assert.equal(bmAuthCtx.isBmSupervisorAuthorized('FC-101'), false, 'Admin kill-switch must still block AI Supervisor');
  assert.equal(bmAuthCtx.isBmRoomFeatureAuthorized('FC-101'), true, 'Admin AI Supervisor kill-switch must not break authorized portal tables/CSV');
  bmAuthCtx.bmApiAuthBlockedRoom = 'FC-101';
  assert.equal(bmAuthCtx.isBmRoomFeatureAuthorized('FC-101'), false, '403 circuit breaker must immediately re-lock all yesterday/today features');

  // --- 2. Chrome Extension unauthorized lockout + DOM cleanup ---
  let extFetchCount = 0;
  let extRemovedIds = [];
  let extModals = {
    'fc-ext-tbl-export-modal': { style: { display: 'flex' } },
    'fc-ext-not-submitted-modal': { style: { display: 'flex' } },
  };
  let extCreatedEls = 0;
  const makeExtRemovable = (id) => ({ id, remove: () => extRemovedIds.push(id), classList: makeClassList(['fc-ext-tbl-hidden']), dataset: { fcExtSig: 'old' } });
  const extAuthCtx = createSandbox({
    roomCode: 'FC-101',
    extApiAuthBlockedRoom: '',
    extPortalHousesCache: { houses: [], cards: [], room: '', fetchedAtMs: 0 },
    extPortalAllAppsCache: { apps: [], room: '', fetchedAtMs: 0 },
    extPortalTableLastAttemptMs: 0,
    extPortalTableFailCount: 0,
    extPortalTablePromise: null,
    getExtApiHeaders: () => ({ 'x-fc-room': 'FC-101' }), // NO x-device-session!
    isExtApiPausedForRoom: () => false,
    callExtHousesApi: async () => { extFetchCount++; return { ok: true, status: 200, json: {} }; },
    callExtAppsApi: async () => { extFetchCount++; return { ok: true, status: 200, json: {} }; },
    detectExtPortalListContext: () => ({ listType: 'drafts', tableEl: {}, wrapEl: {} }),
    getActiveExtNotListedDialog: () => ({ querySelector: () => ({ querySelector: () => null }) }),
    ensureExtPortalTableStyles: () => { extCreatedEls++; },
    document: {
      hidden: false,
      body: { appendChild: () => { extCreatedEls++; } },
      createElement: () => { extCreatedEls++; return { style: {}, querySelector: () => ({}) }; },
      getElementById: (id) => extModals[id] || null,
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel.includes('#fc-ext-tbl-summary-bar')) return [makeExtRemovable('fc-ext-tbl-summary-bar'), makeExtRemovable('data-fc-tbl-col')];
        if (sel.includes('#fc-ext-not-listed-toolbar')) return [makeExtRemovable('fc-ext-not-listed-toolbar')];
        return [];
      },
    },
  });
  vm.runInContext(extractDeclCode(extSrc, [
    'normalizeRoomCode',
    'isExtRoomFeatureAuthorized',
    'fetchExtPortalTableServerData',
    'enhanceExtPortalApplicationsTable',
    'openExtPortalCsvExportModal',
    'fillExtNotListedEntryDialog',
    'enhanceExtNotListedDialog',
    'openExtNotSubmitted18PlusModal',
  ]), extAuthCtx);

  assert.equal(extAuthCtx.isExtRoomFeatureAuthorized('FC-101'), false);
  assert.equal(extAuthCtx.enhanceExtPortalApplicationsTable(true), false);
  assert.ok(extRemovedIds.includes('fc-ext-tbl-summary-bar'));
  assert.equal(extModals['fc-ext-tbl-export-modal'].style.display, 'none');
  assert.equal(extModals['fc-ext-not-submitted-modal'].style.display, 'none');
  await extAuthCtx.fetchExtPortalTableServerData(true);
  extAuthCtx.openExtPortalCsvExportModal();
  extAuthCtx.openExtNotSubmitted18PlusModal();
  assert.equal(extAuthCtx.enhanceExtNotListedDialog(), false);
  assert.ok(extRemovedIds.includes('fc-ext-not-listed-toolbar'));
  assert.equal(extAuthCtx.fillExtNotListedEntryDialog({ name_bn: 'টেস্ট', doc_number: '1234567890' }), 0);
  assert.equal(extFetchCount, 0);
  assert.equal(extCreatedEls, 0);

  // Verify extension getPrimaryApplicantNid no longer contains stray fillExtNotListedEntryDialog reference
  const extGetNid = extractDeclCode(extSrc, ['getPrimaryApplicantNid']);
  assert.ok(!extGetNid.includes('fillExtNotListedEntryDialog'), 'getPrimaryApplicantNid must not contain stray Not-Listed dialog fill code');

  // --- 3. Hide ALL unauthorized UI tabs, Top Queue Bar, Supervisor Tab & Server Dock Buttons (Bookmarklet + Extension) ---
  const mkEl = (extra = {}) => ({ style: { display: '' }, classList: makeClassList(extra.classes || []), ...extra });
  const bmRestoreCard = mkEl();
  const bmSupTabBtn = mkEl();
  const bmTabsEl = mkEl({ querySelector: (s) => (s.includes('supervisor') ? bmSupTabBtn : null) });
  const bmUiEls = {
    'fc-bm-top-queue-bar': mkEl(),
    'fc-tq-btn-supervisor': mkEl(),
    'fc-bm-tabs': bmTabsEl,
    'fc-bm-supervisor-pane': mkEl({ classes: ['active'] }),
    'fc-bm-hdr-chat': mkEl(),
    'fc-bm-chat-btn': mkEl(),
    'fc-bm-house-dock-btn': mkEl(),
    'fc-bm-backup-dock-btn': mkEl(),
    'fc-bm-btn-flush-offline': mkEl(),
    'fc-bm-log-card': mkEl(),
    'fc-bm-restore-nid-input': mkEl({ closest: () => bmRestoreCard }),
    'fc-bm-chat-modal': mkEl({ style: { display: 'flex' } }),
    'fc-bm-house-modal': mkEl({ style: { display: 'flex' } }),
    'fc-bm-tbl-export-modal': mkEl({ style: { display: 'flex' } }),
    'fc-bm-not-submitted-modal': mkEl({ style: { display: 'flex' } }),
  };
  let switchedTabTo = '';
  const bmVisCtx = createSandbox({
    roomCode: 'FC-101',
    bmApiAuthBlockedRoom: '',
    window: { __fcDisableAiSupervisor: false, __fcAdminKillSwitch: false },
    getBookmarkletApiHeaders: () => ({ 'x-fc-room': 'FC-101' }),
    switchBmTab: (t) => { switchedTabTo = t; bmUiEls['fc-bm-supervisor-pane'].classList.remove('active'); },
    document: { getElementById: (id) => bmUiEls[id] || null },
  });
  vm.runInContext(extractDeclCode(bmSrc, [
    'normalizeRoomCode',
    'isBmRoomFeatureAuthorized',
    'isBmSupervisorAuthorized',
    'syncBmUnauthorizedUiVisibility',
  ]), bmVisCtx);

  bmVisCtx.syncBmUnauthorizedUiVisibility();
  assert.equal(bmUiEls['fc-bm-top-queue-bar'].style.display, 'none', 'Top Queue Bar must be hidden for unauthorized user');
  assert.equal(bmUiEls['fc-tq-btn-supervisor'].style.display, 'none', 'Top Supervisor button must be hidden');
  assert.equal(bmSupTabBtn.style.display, 'none', 'Supervisor modal tab must be hidden');
  assert.equal(bmTabsEl.style.gridTemplateColumns, 'repeat(4, minmax(0, 1fr))', 'Remaining 4 tabs must rebalance cleanly');
  assert.equal(switchedTabTo, 'scan', 'Active supervisor pane must redirect to scan tab');
  for (const id of ['fc-bm-hdr-chat', 'fc-bm-chat-btn', 'fc-bm-house-dock-btn', 'fc-bm-backup-dock-btn', 'fc-bm-btn-flush-offline', 'fc-bm-log-card', 'fc-bm-chat-modal', 'fc-bm-house-modal', 'fc-bm-tbl-export-modal', 'fc-bm-not-submitted-modal']) {
    assert.equal(bmUiEls[id].style.display, 'none', `${id} must be hidden when unauthorized`);
  }
  assert.equal(bmRestoreCard.style.display, 'none', 'DB backup restore card must be hidden when unauthorized');

  // Once authorized, all room tabs/buttons reappear immediately
  bmVisCtx.getBookmarkletApiHeaders = () => ({ 'x-fc-room': 'FC-101', 'x-device-session': 'valid-sess' });
  bmVisCtx.syncBmUnauthorizedUiVisibility();
  assert.equal(bmUiEls['fc-bm-top-queue-bar'].style.display, '');
  assert.equal(bmSupTabBtn.style.display, '');
  assert.equal(bmTabsEl.style.gridTemplateColumns, 'repeat(5, minmax(0, 1fr))');
  assert.equal(bmUiEls['fc-bm-chat-btn'].style.display, '');
  assert.equal(bmRestoreCard.style.display, '');

  // Extension UI visibility parity
  const extUiEls = {
    'fc-ext-top-queue-bar': mkEl(),
    'fc-chat-btn': mkEl(),
    'fc-house-note-btn': mkEl(),
    'fc-backup-btn': mkEl(),
    'fc-chat-modal': mkEl({ style: { display: 'flex' } }),
    'fc-ext-house-modal': mkEl({ style: { display: 'flex' } }),
    'fc-house-note-modal': mkEl({ style: { display: 'flex' } }),
    'fc-ext-tbl-export-modal': mkEl({ style: { display: 'flex' } }),
    'fc-ext-not-submitted-modal': mkEl({ style: { display: 'flex' } }),
  };
  const extVisCtx = createSandbox({
    roomCode: 'FC-101',
    extApiAuthBlockedRoom: '',
    window: { __fcAdminKillSwitch: false },
    getExtApiHeaders: () => ({ 'x-fc-room': 'FC-101' }),
    document: { getElementById: (id) => extUiEls[id] || null },
  });
  vm.runInContext(extractDeclCode(extSrc, [
    'normalizeRoomCode',
    'isExtRoomFeatureAuthorized',
    'syncExtUnauthorizedUiVisibility',
  ]), extVisCtx);

  extVisCtx.syncExtUnauthorizedUiVisibility();
  for (const id of Object.keys(extUiEls)) {
    assert.equal(extUiEls[id].style.display, 'none', `Extension ${id} must be hidden when unauthorized`);
  }
  extVisCtx.getExtApiHeaders = () => ({ 'x-fc-room': 'FC-101', 'x-device-session': 'valid-sess' });
  extVisCtx.syncExtUnauthorizedUiVisibility();
  assert.equal(extUiEls['fc-ext-top-queue-bar'].style.display, '');
  assert.equal(extUiEls['fc-chat-btn'].style.display, '');
  assert.equal(extUiEls['fc-house-note-btn'].style.display, '');
  assert.equal(extUiEls['fc-backup-btn'].style.display, '');
});

test('[REGRESSION] Step 3 Migrated House Slot Isolation & attachMediaGuardian Valid-File Passthrough', async () => {
  // 1. Live Migrated DOM replica: Photo & Signature inside inner .v-card; House (#input-103) inside .row.mt-4 > .col.col-12 with NO inner .v-card (only outer .family-card-form-card.v-card!)
  const photoImgDiv = { style: { backgroundImage: 'url("https://familycard-api.bhata.gov.bd/storage/photo.jpg")' } };
  const photoVImg = { classList: makeClassList(['v-image']), querySelector: (s) => (s === '.v-image__image' ? photoImgDiv : null) };
  const houseEmptyDiv = { style: { backgroundImage: '' } };
  const houseVImg = { classList: makeClassList(['v-image']), querySelector: (s) => (s === '.v-image__image' ? houseEmptyDiv : null) };

  const outerFormCard = {
    classList: makeClassList(['family-card-form-card', 'v-card']),
    querySelector: (s) => (s.includes('.v-image') ? photoVImg : null),
  };
  const houseCol12 = {
    classList: makeClassList(['col', 'col-12']),
    parentElement: outerFormCard,
    querySelector: (s) => (s.includes('.v-image') ? houseVImg : null),
  };
  const houseRowInner = { classList: makeClassList(['row']), parentElement: houseCol12, querySelector: () => null };
  const houseInput = {
    id: 'input-103',
    files: [],
    parentElement: houseRowInner,
    closest: (s) => (s.includes('.v-card') ? outerFormCard : (s.includes('.col') ? houseCol12 : null)),
  };
  const photoCard = {
    classList: makeClassList(['v-card']),
    parentElement: outerFormCard,
    querySelector: (s) => (s.includes('.v-image') ? photoVImg : null),
  };
  const photoInput = {
    id: 'input-89',
    files: [],
    parentElement: photoCard,
    closest: (s) => (s.includes('.v-card') ? photoCard : null),
  };
  const sigCard = {
    classList: makeClassList(['v-card']),
    parentElement: outerFormCard,
    querySelector: () => null,
  };
  const sigInput = { id: 'input-97', files: [], parentElement: sigCard, closest: () => sigCard };
  const tab9 = {
    classList: makeClassList(['halnagad-tab-pane']),
    querySelector: () => null,
    querySelectorAll: (s) => (s === 'input[type="file"]' ? [photoInput, sigInput, houseInput] : []),
  };

  const ctx = createSandbox({
    document: { getElementById: () => null, querySelector: () => null },
    Event: class MockEvent { constructor(t, o) { this.type = t; this.bubbles = Boolean(o?.bubbles); } },
    traceSection3Media: () => {},
    showToast: () => {},
    compressAndFitImage: async () => { throw new Error('Should not run for valid small JPG'); },
  });
  vm.runInContext(extractDeclCode(bmSrc, [
    'toBnDigits',
    'FC_S3_SLOT_SPECS',
    'attachMediaGuardian',
    'inspectMediaSlot',
    'inspectSection3Media',
  ]), ctx);

  const s3 = ctx.inspectSection3Media(tab9);
  assert.equal(s3.photo.ok, true, 'Photo inside its own .v-card must be detected as uploaded');
  assert.equal(s3.house.ok, false, 'Empty house slot must NEVER mistakenly read photo .v-image from outer .family-card-form-card.v-card');
  assert.equal(s3.house.status, 'missing');

  // 2. attachMediaGuardian must NOT call stopImmediatePropagation() on a valid <=198KB JPG upload
  let changeHandler = null;
  let stopped = false;
  const mockInp = {
    files: [{ name: 'applicant.jpg', type: 'image/jpeg', size: 65 * 1024 }],
    addEventListener: (ev, fn) => { if (ev === 'change') changeHandler = fn; },
    dispatchEvent: () => {},
  };
  ctx.attachMediaGuardian(mockInp, 'photo');
  await changeHandler({ stopImmediatePropagation: () => { stopped = true; } });
  assert.equal(stopped, false, 'Valid <=198KB JPG must pass natively to Vuetify without stopImmediatePropagation');
});

test('[FULL AUTO-PILOT QA] Strict AI-Supervisor Gate (Zero-Issue Next & Auto-Submit) + Tablet Keyboard Suppression & Auto-Dismiss', async () => {
  // --- 1. Per-step AI Supervisor MUST run on EVERY step (2..11), halt on ANY AI warning/blocker, and ONLY auto-submit when 0 issues ---
  const buildStrictApHarness = ({ aiMock, autoSubmit = true, simulateFocusedPortalInput = false } = {}) => {
    const stepOrder = ['1', '2', '9', '3', '4', '5', '6', '10', '11'];
    let activeIdx = 0;
    let submitClicked = false;
    let confirmClicked = false;
    let preSubmitModalOpened = false;
    let onSuccessPage = false;
    const aiStepsChecked = [];
    const blurredEls = [];
    const toasts = [];
    const menuVms = [{ isActive: true, $parent: { isMenuActive: true } }];

    const portalInput = {
      tagName: 'INPUT',
      closest: () => null,
      blur: () => { blurredEls.push('portalInput'); doc.activeElement = doc.body; },
    };
    const panels = stepOrder.map((t) => {
      const cb = { checked: false, disabled: false, closest: () => null, click() { this.checked = true; }, dispatchEvent() {} };
      return {
        getAttribute: (a) => (a === 'data-family-card-tab' ? t : null),
        hasAttribute: (a) => a === 'data-family-card-tab',
        classList: makeClassList(['halnagad-tab-pane']),
        style: { display: '' },
        hidden: false,
        isConnected: true,
        querySelector: () => null,
        querySelectorAll: (sel) => (sel === 'input[type="checkbox"]' && t === '11' ? [cb] : []),
        scrollIntoView() {},
      };
    });
    const syncVis = () => panels.forEach((p, idx) => { p.style.display = idx === activeIdx ? '' : 'none'; });
    syncVis();

    const nextBtn = {
      disabled: false,
      textContent: 'পরবর্তী ধাপ',
      classList: makeClassList(['family-card-form-footer__btn--next']),
      getAttribute: () => null,
      closest: () => null,
      click: () => {
        if (activeIdx + 1 < stepOrder.length) { activeIdx++; syncVis(); }
      },
    };
    const submitBtn = {
      disabled: false,
      textContent: 'জমা দিন',
      classList: makeClassList(['family-card-form-footer__btn--submit']),
      getAttribute: () => null,
      closest: () => null,
      click: () => { submitClicked = true; confirmDialogActive = true; },
    };
    let confirmDialogActive = false;
    const confirmOkBtn = {
      disabled: false,
      textContent: 'নিশ্চিত করুন',
      classList: makeClassList(['primary']),
      getAttribute: () => null,
      closest: () => null,
      click: () => { confirmClicked = true; confirmDialogActive = false; onSuccessPage = true; },
    };
    const confirmDlg = {
      style: { display: '' },
      textContent: 'আবেদন জমা দেওয়ার নিশ্চিতকরণ',
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [confirmOkBtn],
    };
    const successCard = {
      hidden: false,
      style: { display: '' },
      closest: () => null,
      textContent: 'পরিবার আইডি ৬৪৭৫৮৮১৮৮০',
      querySelector: () => ({ textContent: '৬৪৭৫৮৮১৮৮০', querySelector: () => ({ textContent: '৬৪৭৫৮৮১৮৮০' }) }),
      querySelectorAll: () => [],
    };
    const doc = {
      body: { tagName: 'BODY' },
      documentElement: { tagName: 'HTML' },
      activeElement: simulateFocusedPortalInput ? portalInput : { tagName: 'BODY' },
      getElementById: (id) => (id === 'family-card-success' && onSuccessPage ? successCard : null),
      querySelector: (sel) => {
        if (sel === '.fc-success-card' && onSuccessPage) return successCard;
        if (sel === '.family-card-form-footer__btn--next' && stepOrder[activeIdx] !== '11' && !onSuccessPage) return nextBtn;
        if (sel === '.family-card-form-footer__btn--submit' && stepOrder[activeIdx] === '11' && !onSuccessPage) return submitBtn;
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === '.halnagad-tab-pane') return panels;
        const m = sel.match(/data-family-card-tab="([^"]+)"/);
        if (m) return panels.filter((p) => p.getAttribute('data-family-card-tab') === m[1]);
        if (sel.includes('.v-dialog--active')) return confirmDialogActive ? [confirmDlg] : [];
        if (sel.includes('.v-menu__content.menuable__content__active')) return simulateFocusedPortalInput ? [{ __vue__: menuVms[0], closest: () => null }] : [];
        return [];
      },
    };
    const cleanPayload = {
      step1: { docType: 'nid', docNumber: '5512912287', dob: '02/01/1980', gender: 'নারী' },
      step2: { nameBn: 'মোছাঃ ছাকিরন নেছা', mobile: '01712345678' },
      step4: { division: 'ঢাকা', district: 'রাজবাড়ী', upazila: 'পাংশা', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
      step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
      step6: { accountType: 'ব্যাংক অ্যাকাউন্ট', accountNumber: '01712345678' },
      step8_eligibility: { wallMaterial: 'ইট/সিমেন্ট', roofMaterial: 'টিন/কাঠ', rooms: '2' },
      step9_members: [],
      step10_money: { food: 1200, health: 500, education: 0, income: 800, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 },
      step11: { entryMobile: '01712345678' },
    };
    const timers = [];
    const ctx = createSandbox({
      document: doc,
      setTimeout: (fn, ms) => { const id = setTimeout(fn, Math.min(ms || 0, 5)); timers.push(id); return id; },
      setInterval: (fn, ms) => { const id = setInterval(fn, Math.min(ms || 20, 20)); timers.push(id); return id; },
      Event: class MockEvent { constructor(t) { this.type = t; } },
      activeLockedApp: { appId: 'strict-1', canonicalDocNumber: '5512912287', applicantNameBn: 'মোছাঃ ছাকিরন নেছা', payload: cleanPayload },
      activeLockedMedia: { photoData: 'data:image/jpeg;base64,A', signatureData: 'data:image/jpeg;base64,B', houseData: 'data:image/jpeg;base64,C' },
      autoPilotActive: true,
      autoPilotAutoSubmit: autoSubmit,
      continuousAutoPilot: false,
      isApplyingActiveStep: false,
      topQueueApps: [],
      dbMemberProtectState: { conflicts: [] },
      dbMatchedDraftState: { memberMatch: null },
      lastUserScrollTs: Date.now(), // Simulates keyboard-resize scroll event right before Auto-Pilot runs!
      lastUserTypeTs: 0,
      lastUserDropdownClickTs: 0,
      setAutoPilotActiveState(v) { ctx.autoPilotActive = Boolean(v); },
      verifyPortalMatchesActiveApp: () => true,
      renderTopQueueBar: () => {},
      showToast: (m) => toasts.push(String(m)),
      scrapeFamilyId: () => '6475881880',
      applyActiveAppForVisibleTabs: async () => {
        // Simulate tablet focusing a text input while Vue mounts fields
        if (simulateFocusedPortalInput) doc.activeElement = portalInput;
      },
      attachActiveAppMediaToTab9: async () => 3,
      inspectSection3Media: () => ({ photo: { status: 'ok', ok: true }, signature: { status: 'ok', ok: true }, house: { status: 'ok', ok: true }, allValid: true }),
      buildMergedBookmarkletPayload: () => cleanPayload,
      runBookmarkletAiSupervisorCheck: async (stepNo) => {
        aiStepsChecked.push(stepNo);
        return aiMock ? aiMock(stepNo) : { success: true, scoped_step: stepNo, approval_score: 99, blockers: [], warnings: [], auto_fixes: {}, model_used: 'gemini-3.1-flash-lite' };
      },
      showBmPreSubmitConfirmModal: () => { preSubmitModalOpened = true; },
      completeActiveLockedApp: () => {},
    });
    vm.runInContext(extractDeclCode(bmSrc, [
      'normalizeDigits',
      'toBnDigits',
      'normalizeBn',
      'TAB_STEP_TITLE_MAP',
      'HALNAGAD_HEADING_TO_TAB',
      'syncHalnagadTabAttributes',
      'isPanelActiveVisible',
      'getPortalTabPanel',
      'detectPortalSuccessPage',
      'BM_PORTAL_TAB_TO_STEP',
      'BM_SUP_STEP_FIX_KEYS',
      'getActivePortalTabAttr',
      'getActivePortalStepNumber',
      'mergeScopedAutoFixes',
      'parseBmStepNum',
      'scopeBmAutoFixes',
      'scopeBmAuditToStep',
      'runBookmarkletFullHumanAudit',
      'detectHumanVerificationChallenge',
      'isPortalButtonClickable',
      'dismissTabletKeyboardForAutoPilot',
      'clickPortalStepNext',
      'clickPortalFinalSubmit',
      'clickPortalSubmitConfirmDialog',
      'hasVisiblePortalErrorModalOrAlert',
      'schedulePostSubmitCompletionCheck',
      'isRunningAutoPilot',
      'turnstileResumeTimer',
      'keyboardResumeTimer',
      'waitForApplyingStepIdle',
      'runGuidedAutoPilot',
      'isUserActivelyInteracting',
    ]), ctx);
    return {
      ctx,
      cleanup: () => timers.forEach((id) => { clearTimeout(id); clearInterval(id); }),
      getState: () => ({
        activeTab: stepOrder[activeIdx],
        aiStepsChecked,
        submitClicked,
        confirmClicked,
        preSubmitModalOpened,
        onSuccessPage,
        blurredEls,
        menuClosed: menuVms[0].isActive === false && menuVms[0].$parent.isMenuActive === false,
        autoPilotActive: ctx.autoPilotActive,
        toasts,
      }),
    };
  };

  // Case 1A: Clean data + simulated tablet keyboard popup & scroll resize -> Auto-blurs keyboard, verifies EVERY step with AI Supervisor, and auto-submits!
  const hClean = buildStrictApHarness({ autoSubmit: true, simulateFocusedPortalInput: true });
  try {
    await hClean.ctx.runGuidedAutoPilot();
    await new Promise((r) => setTimeout(r, 60));
    const st = hClean.getState();
    assert.deepEqual(st.aiStepsChecked, [2, 4, 3, 5, 6, 8, 9, 10, 11], 'AI Supervisor must verify EVERY single step (2..11) before advancing');
    assert.ok(st.blurredEls.length >= 1, 'Tablet keyboard focused input must be auto-blurred so it never breaks Auto-Pilot');
    assert.equal(st.menuClosed, true, 'Stray Vuetify dropdown menus must be closed before step transitions');
    assert.equal(st.submitClicked, true, 'Clean AI-approved form must auto-submit');
    assert.equal(st.confirmClicked, true, 'Confirmation dialog must be clicked automatically');
    assert.equal(st.onSuccessPage, true, 'Must reach success page');
  } finally {
    hClean.cleanup();
  }

  // Case 1B: AI Supervisor detects a WARNING on Step 4 (even with 0 local issues!) -> MUST HALT on Step 4, NEVER click Next, NEVER submit!
  const hWarnStep4 = buildStrictApHarness({
    autoSubmit: true,
    aiMock: (stepNo) => (stepNo === 4
      ? { success: true, scoped_step: 4, approval_score: 78, blockers: [], warnings: [{ step: 4, reason_bn: 'গ্রামের নাম অস্পষ্ট' }], auto_fixes: {} }
      : { success: true, scoped_step: stepNo, approval_score: 99, blockers: [], warnings: [], auto_fixes: {} }),
  });
  try {
    await hWarnStep4.ctx.runGuidedAutoPilot();
    const st = hWarnStep4.getState();
    assert.equal(st.activeTab, '2', 'Auto-Pilot must HALT on Step 4 (tab 2) when AI Supervisor detects ANY warning');
    assert.equal(st.autoPilotActive, false);
    assert.equal(st.submitClicked, false);
    assert.ok(st.toasts.some((t) => t.includes('গ্রামের নাম অস্পষ্ট')), 'User must be notified of the exact AI Supervisor finding');
  } finally {
    hWarnStep4.cleanup();
  }

  // Case 1C: AI Supervisor detects a WARNING on Step 11 -> MUST NOT auto-submit; must open human confirmation modal!
  const hWarnStep11 = buildStrictApHarness({
    autoSubmit: true,
    aiMock: (stepNo) => (stepNo === 11
      ? { success: true, scoped_step: 11, approval_score: 82, blockers: [], warnings: [{ step: 11, reason_bn: 'চূড়ান্ত তথ্য পুনরায় যাচাই করুন' }], auto_fixes: {} }
      : { success: true, scoped_step: stepNo, approval_score: 99, blockers: [], warnings: [], auto_fixes: {} }),
  });
  try {
    await hWarnStep11.ctx.runGuidedAutoPilot();
    const st = hWarnStep11.getState();
    assert.equal(st.activeTab, '11');
    assert.equal(st.submitClicked, false, 'Auto-Pilot must NEVER auto-submit when Step 11 AI Supervisor returns a warning');
    assert.equal(st.preSubmitModalOpened, true, 'Must open pre-submit human confirmation modal on Step 11 warning');
  } finally {
    hWarnStep11.cleanup();
  }

  // Case 1D: Zero-keyboard focus suppression in setReactiveValue during Auto-Pilot
  let focusCalls = 0;
  let blurCalls = 0;
  const fakeTextInput = {
    tagName: 'INPUT',
    value: '',
    readOnly: false,
    disabled: false,
    dataset: {},
    style: {},
    getAttribute: () => null,
    closest: () => null,
    focus: () => { focusCalls++; },
    blur: () => { blurCalls++; },
    dispatchEvent: () => {},
  };
  const reactiveCtx = createSandbox({
    autoPilotActive: true,
    isRunningAutoPilot: true,
    window: { HTMLInputElement: { prototype: {} }, HTMLTextAreaElement: { prototype: {} } },
    document: { activeElement: fakeTextInput, body: {} },
    isElementVisible: () => true,
    Event: class MockEvent { constructor(t) { this.type = t; } },
  });
  vm.runInContext(extractDeclCode(bmSrc, ['setReactiveValue']), reactiveCtx);
  const changed = reactiveCtx.setReactiveValue(fakeTextInput, 'বসাকুষ্টিয়া', { ignoreUserGuard: true });
  assert.equal(changed, true);
  assert.equal(fakeTextInput.value, 'বসাকুষ্টিয়া');
  assert.equal(focusCalls, 0, 'setReactiveValue must NEVER call input.focus() during Auto-Pilot (prevents tablet keyboard popup)');
  assert.equal(blurCalls, 1, 'If portal input was already focused during Auto-Pilot, setReactiveValue must blur it');
});
