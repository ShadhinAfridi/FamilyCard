import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as acorn from 'acorn';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function sha256File(relPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, relPath))).digest('hex');
}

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

/**
 * Extracts first matching named FunctionDeclaration or VariableDeclaration from JS source.
 * Also rewrites `const`/`let` at declaration root to `var` when running in vm so all helpers become sandbox properties.
 */
function extractDeclCode(src, targetNames, sourceType = 'script', options = {}) {
  const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType, allowReturnOutsideFunction: true });
  const wanted = new Set(targetNames);
  const found = new Map();
  const minPos = options.minPos || 0;

  walkAst(ast, (node) => {
    if (node.start < minPos) return;
    if (node.type === 'FunctionDeclaration' && node.id && wanted.has(node.id.name)) {
      if (!found.has(node.id.name)) {
        found.set(node.id.name, { start: node.start, code: src.slice(node.start, node.end) });
      }
    } else if (node.type === 'VariableDeclaration') {
      if (node.declarations.length === 1) {
        const d = node.declarations[0];
        if (d.id && d.id.type === 'Identifier' && wanted.has(d.id.name) && !found.has(d.id.name)) {
          let code = src.slice(node.start, node.end);
          code = code.replace(/^(const|let)\s+/, 'var ');
          found.set(d.id.name, { start: node.start, code });
        }
      } else {
        for (const d of node.declarations) {
          if (d.id && d.id.type === 'Identifier' && wanted.has(d.id.name) && !found.has(d.id.name)) {
            found.set(d.id.name, { start: d.start, code: 'var ' + src.slice(d.start, d.end) + ';' });
          }
        }
      }
    }
  });

  const missing = [...wanted].filter((n) => !found.has(n));
  if (missing.length > 0) {
    throw new Error(`Missing declarations: ${missing.join(', ')}`);
  }

  return [...found.values()]
    .sort((a, b) => a.start - b.start)
    .map((entry) => entry.code)
    .join('\n\n');
}

function createSandbox(extra = {}) {
  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    URL,
    URLSearchParams,
    Set,
    Map,
    Date,
    Math,
    RegExp,
    Error,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    process: { env: {} },
    ...extra,
  };
  vm.createContext(ctx);
  return ctx;
}

// ============================================================================
// 1. Syntax checks & build sync parity
// ============================================================================

test('All JavaScript source files pass node --check', () => {
  const files = [
    'app.js',
    'server/server.js',
    'cloudflare/worker.js',
    'public/_worker.js',
    'extension/background.js',
    'extension/content.js',
    'extension/popup.js',
    'bookmarklet/bookmarklet.js',
    'scripts/build_worker.js',
    'scripts/build_bookmarklet.js',
    'scripts/deploy_cloudflare_pages.js',
  ];
  for (const rel of files) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
  }
});

test('Build & deploy parity: root/public web assets, worker, bookmarklet, and all 4 extension.zip archives match', () => {
  const pairs = [
    ['index.html', 'public/index.html'],
    ['app.js', 'public/app.js'],
    ['style.css', 'public/style.css'],
    ['cloudflare/worker.js', 'public/_worker.js'],
    ['bookmarklet/index.html', 'public/bookmarklet/index.html'],
    ['bookmarklet/bookmarklet.js', 'public/bookmarklet/bookmarklet.js'],
    ['bookmarklet/bookmarklet.min.js', 'public/bookmarklet/bookmarklet.min.js'],
  ];
  for (const [src, dst] of pairs) {
    assert.equal(sha256File(src), sha256File(dst), `${src} and ${dst} must be byte-identical`);
  }

  for (const extra of [
    'public/bookmarklet/app.min.js',
    'public/bookmarklet/loader.min.js',
    'public/bookmarklet/familycard.user.js',
    'scripts/worker.min.js',
  ]) {
    assert.ok(fs.statSync(path.join(ROOT, extra)).size > 500, `${extra} must exist and be non-empty`);
  }

  const zipTargets = [
    'extension.zip',
    'bookmarklet/extension.zip',
    'public/extension.zip',
    'public/bookmarklet/extension.zip',
  ];
  const expectedHash = sha256File(zipTargets[0]);
  for (const z of zipTargets.slice(1)) {
    assert.equal(sha256File(z), expectedHash, `${z} must match extension.zip`);
  }

  // Verify extension.zip entries match extension/* files byte-for-byte via python zipfile
  const pyCheck = `
import os, zipfile, hashlib
zf = zipfile.ZipFile('extension.zip', 'r')
z_names = sorted(zf.namelist())
d_names = sorted(os.path.relpath(os.path.join(r, f), 'extension').replace(os.sep, '/') for r, _, fs in os.walk('extension') for f in fs)
assert z_names == d_names, (z_names, d_names)
for n in d_names:
    zh = hashlib.sha256(zf.read(n)).hexdigest()
    dh = hashlib.sha256(open(os.path.join('extension', n), 'rb').read()).hexdigest()
    assert zh == dh, n
print('ZIP_OK', len(d_names))
`;
  const out = execFileSync('python', ['-c', pyCheck], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /ZIP_OK \d+/);
});

test('Security & config checks: capture/PDF inputs, manifest host_permissions, firebase ignore, loader cleanups', () => {
  const indexHtml = readRepoFile('index.html');
  assert.ok(!/capture\s*=\s*["']environment["']/i.test(indexHtml), 'index.html must not force capture="environment" on file input');
  assert.match(indexHtml, /id="fileInput"[^>]*application\/pdf/i, 'index.html fileInput must accept application/pdf');

  const manifest = JSON.parse(readRepoFile('extension/manifest.json'));
  for (const wildcard of ['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*']) {
    assert.ok(!manifest.host_permissions.includes(wildcard), `manifest.host_permissions must not contain ${wildcard}`);
  }
  assert.ok(manifest.optional_host_permissions.includes('http://*/*') && manifest.optional_host_permissions.includes('https://*/*'));

  const firebaseJson = JSON.parse(readRepoFile('firebase.json'));
  assert.ok(
    Array.isArray(firebaseJson.hosting?.ignore) &&
      firebaseJson.hosting.ignore.some((p) => p === '_worker.js' || p === '**/_worker.js')
  );

  const bmHtml = readRepoFile('bookmarklet/index.html');
  assert.ok(bmHtml.includes("localStorage.removeItem('fc_app_v18')"), 'bookmarklet/index.html should clean up legacy fc_app_v18 cache');
  assert.ok(bmHtml.includes("localStorage.removeItem('fc_app_v15')"), 'bookmarklet/index.html should clean up legacy fc_app_v15 cache');
  assert.ok(bmHtml.includes("var k='fc_app_v19'"), 'bookmarklet/index.html shortLoaderCode should preserve fc_app_v19 cache key');
});

// ============================================================================
// 2. Shared OCR / Transliteration / Date / Validation suite across codebases
// ============================================================================

const CORE_TRANSLIT_DATE_SYMBOLS = [
  'normalizeDigits',
  'hasBengaliScript',
  'BN_NAME_WORD_MAP',
  'EN_NAME_WORD_MAP',
  'transliterateBnWordToEn',
  'normalizeEnglishHonorificPrefix',
  'transliterateBnToEn',
  'isValidCalendarDate',
  'standardizeDate',
];

const OCR_PIPELINE_SYMBOLS = [
  ...CORE_TRANSLIT_DATE_SYMBOLS,
  'BDT_PER_USD',
  'DEFAULT_GEMINI_MODEL',
  'INTERACTIONS_API_MODELS',
  'AI_MODEL_CATALOG',
  'isDeepSeekPeakUtc',
  'normalizeModelId',
  'computeScanUsageAndCost',
  'transliterateEnWordToBn',
  'transliterateEnToBn',
  'stripPersonPrefixes',
  'cleanOcrFieldText',
  'normalizeOcrKeyAliases',
  'needsIntelligentCompletion',
  'needsEnglishCompletion',
  'OCR_RESPONSE_SCHEMA',
  'buildGeminiPrompt',
  'parseOcrJsonText',
  'GENDER_ALIAS_MAP',
  'normalizeGenderValue',
  'inferBangladeshiGender',
  'extractDigitCandidate',
  'isDummyDocNumber',
  'pickBestDocDigits',
  'getDobYear',
  'isDocDigitsValidForType',
  'validateAndNormalizeOcrData',
];

function loadServerOcrSandbox(mockFetch = async () => ({ ok: true, json: async () => ({}) })) {
  const src = readRepoFile('server/server.js');
  const code = extractDeclCode(src, [
    ...OCR_PIPELINE_SYMBOLS,
    'extractTextFromGeminiResponse',
    'applyBilingualCompletionResult',
    'buildBilingualCompletionPrompt',
    'completeBanglaOnlyOcrWithDeepSeek',
    'completeBilingualWithGemini',
    'callDeepSeekVisionOCR',
    'needsAccurateEscalation',
    'mergeOcrResults',
    'getOrderedGeminiModels',
    'buildGeminiAttemptsForModels',
    'runGeminiCascade',
    'extractNidWithAI',
  ], 'module');
  const ctx = createSandbox({ fetch: mockFetch });
  vm.runInContext(code, ctx, { filename: 'server/server.js' });
  return ctx;
}

function loadWorkerOcrSandbox() {
  const src = readRepoFile('cloudflare/worker.js');
  const code = extractDeclCode(src, [
    ...OCR_PIPELINE_SYMBOLS,
    'extractTextFromGemini',
  ], 'module');
  const ctx = createSandbox({ fetch: async () => ({ ok: true, json: async () => ({}) }) });
  vm.runInContext(code, ctx, { filename: 'cloudflare/worker.js' });
  return ctx;
}

function loadBackgroundOcrSandbox(mockFetch = async () => ({ ok: true, json: async () => ({}) })) {
  const src = readRepoFile('extension/background.js');
  const code = extractDeclCode(src, [
    ...OCR_PIPELINE_SYMBOLS,
    'extractTextFromGeminiResponse',
    'FIRESTORE_ERROR_LOGS_BASE',
    'logBackendErrorToFirebase',
    'applyBilingualCompletionResult',
    'buildBilingualCompletionPrompt',
    'completeBanglaOnlyOcrWithDeepSeek',
    'completeBilingualWithGemini',
    'callDeepSeekVisionOCR',
    'needsAccurateEscalation',
    'mergeOcrResults',
    'getOrderedGeminiModels',
    'buildGeminiAttemptsForModels',
    'callGeminiResilientOCR',
    'runMultiProviderOCR',
  ], 'script');
  const ctx = createSandbox({ fetch: mockFetch, chrome: { storage: { local: { set: () => {} } } } });
  vm.runInContext(code, ctx, { filename: 'extension/background.js' });
  return ctx;
}

function loadContentSandbox() {
  const src = readRepoFile('extension/content.js');
  // Need normalizeDigits & hasBengaliScript if present; inspect what helpers content.js uses
  const extraNeeded = [];
  for (const sym of ['normalizeDigits', 'hasBengaliScript', 'transliterateEnWordToBn', 'transliterateEnToBn', 'stripPersonPrefixes', 'toBnDigits', 'normalizeApplicantPayload']) {
    if (new RegExp(`(?:function|const|let|var)\\s+${sym}\\b`).test(src)) extraNeeded.push(sym);
  }
  const code = extractDeclCode(src, [...CORE_TRANSLIT_DATE_SYMBOLS.filter((s) => new RegExp(`(?:function|const|let|var)\\s+${s}\\b`).test(src)), ...extraNeeded], 'script');
  const ctx = createSandbox();
  vm.runInContext(code, ctx, { filename: 'extension/content.js' });
  return ctx;
}

function loadBookmarkletSandbox(mockFetch = async () => ({ ok: true, json: async () => ({}) })) {
  const src = readRepoFile('bookmarklet/bookmarklet.js');
  // Check exact helper names present in bookmarklet.js
  const code = extractDeclCode(src, [
    ...OCR_PIPELINE_SYMBOLS,
    'extractTextFromGeminiResponse',
    'FIRESTORE_ERROR_LOGS_BASE',
    'normalizeApplicantPayload',
    'buildGeminiAttemptsForModels',
    'callDeepSeekVisionOCR',
    'buildBilingualCompletionPrompt',
    'completeBanglaOnlyOcrWithDeepSeek',
    'toBnDigits',
  ], 'script');
  const ctx = createSandbox({
    fetch: mockFetch,
    window: { location: { origin: 'https://fc.bhata.gov.bd' } },
  });
  vm.runInContext(code, ctx, { filename: 'bookmarklet/bookmarklet.js' });
  return ctx;
}

test('Transliteration, honorific prefixes, word maps & date validation work consistently across all 5 codebases', () => {
  const targets = [
    ['server/server.js', loadServerOcrSandbox()],
    ['cloudflare/worker.js', loadWorkerOcrSandbox()],
    ['extension/background.js', loadBackgroundOcrSandbox()],
    ['extension/content.js', loadContentSandbox()],
    ['bookmarklet/bookmarklet.js', loadBookmarkletSandbox()],
  ];

  for (const [label, ctx] of targets) {
    assert.equal(ctx.BN_NAME_WORD_MAP['মোছাঃ'], 'MST.', `${label}: মোছাঃ -> MST.`);
    assert.equal(ctx.BN_NAME_WORD_MAP['মোসাম্মৎ'], 'MOSAMMAT', `${label}: মোসাম্মৎ -> MOSAMMAT`);
    assert.equal(ctx.BN_NAME_WORD_MAP['মোসাঃ'], 'MOSA.', `${label}: মোসাঃ -> MOSA.`);
    assert.equal(ctx.EN_NAME_WORD_MAP.MONDAL, 'মন্ডল', `${label}: MONDAL -> মন্ডল`);
    assert.equal(ctx.EN_NAME_WORD_MAP.MANDAL, 'মন্ডল', `${label}: MANDAL -> মন্ডল`);
    assert.equal(ctx.EN_NAME_WORD_MAP.SOHAG, 'সোহাগ', `${label}: SOHAG -> সোহাগ`);

    assert.equal(ctx.transliterateBnWordToEn('প্রধান'), 'PRADHAN', `${label}: প্রধান -> PRADHAN`);
    assert.equal(ctx.transliterateBnWordToEn('স্বপন'), 'SWAPAN', `${label}: স্বপন -> SWAPAN`);

    assert.equal(ctx.normalizeEnglishHonorificPrefix('MST.RAHIMA', 'মোছাঃ রহিমা'), 'MST. RAHIMA', `${label}: MST.RAHIMA`);
    assert.equal(ctx.normalizeEnglishHonorificPrefix('MD.RAHIM', 'মোঃ রহিম'), 'MD. RAHIM', `${label}: MD.RAHIM`);
    assert.equal(ctx.normalizeEnglishHonorificPrefix('MOST. SALMA', 'মোছাঃ সালমা'), 'MST. SALMA', `${label}: MOST. SALMA -> MST. SALMA`);
    assert.equal(ctx.normalizeEnglishHonorificPrefix('RAHIMA KHATUN', 'মোছাঃ রহিমা খাতুন'), 'MST. RAHIMA KHATUN', `${label}: prepends MST.`);
    assert.equal(ctx.normalizeEnglishHonorificPrefix('MST. RAHIMA', 'মোছাঃ রহিমা'), 'MST. RAHIMA', `${label}: no double prefix`);

    assert.equal(ctx.standardizeDate('29/02/2000'), '29/02/2000', `${label}: leap day valid`);
    assert.equal(ctx.standardizeDate('29/02/1999'), '', `${label}: non-leap 29/02 rejected`);
    assert.equal(ctx.standardizeDate('99/45/1990'), '', `${label}: impossible date 99/45/1990 -> ''`);
    assert.equal(ctx.standardizeDate('00/00/1990'), '', `${label}: 00/00/1990 -> ''`);
    assert.equal(ctx.standardizeDate('তারিখঃ ১২/০৫/১৯৮৮'), '12/05/1988', `${label}: Bengali label + digits`);
    assert.equal(ctx.standardizeDate('05/28/1992'), '28/05/1992', `${label}: MM/DD swap`);
    assert.equal(ctx.standardizeDate('DOB: 1995-07-04'), '04/07/1995', `${label}: YYYY-MM-DD`);
  }
});

test('pickBestDocDigits & validateAndNormalizeOcrData work across server, worker, background & bookmarklet', () => {
  const pipelines = [
    ['server', loadServerOcrSandbox()],
    ['worker', loadWorkerOcrSandbox()],
    ['background', loadBackgroundOcrSandbox()],
    ['bookmarklet', loadBookmarkletSandbox()],
  ];

  for (const [label, ctx] of pipelines) {
    // Priority order strictly respects preferredLengths order ([10, 17, 13] picks 10 over 17)
    const picked10 = ctx.pickBestDocDigits(['BRN 20011234567890123', 'NID: ৫৫৫১২৩৪৫৬৭'], [10, 17, 13]);
    assert.equal(picked10, '5551234567', `${label}: prefers 10 digits when [10,17,13]`);

    const picked17 = ctx.pickBestDocDigits(['BRN: ২০০১১২৩৪৫৬৭৮৯০১২৩.'], [17]);
    assert.equal(picked17, '20011234567890123', `${label}: extracts embedded 17 digits`);

    // validateAndNormalizeOcrData: father/mother NID sanitized writeback, BRC preserved with strong metadata, honorific normalized across all 4 pairs
    const res = ctx.validateAndNormalizeOcrData({
      doc_type: 'birth_certificate',
      name_bn: 'মোছাঃ রহিমা খাতুন',
      name_en: 'MST.RAHIMA KHATUN',
      father_name_bn: 'মোঃ করিম উদ্দিন',
      father_name_en: 'MD.KARIM UDDIN',
      mother_name_bn: 'মোছাঃ আমেনা বেগম',
      mother_name_en: 'MOST. AMENA BEGUM',
      spouse_name_bn: '',
      spouse_name_en: '',
      nid_number: '1234567890',
      birth_reg_no: '20101234567890123',
      father_nid: '১৯৮০১২৩৪৫৬৭৮৯০১২৩',
      mother_nid: '8881234567',
      registration_date: '15/06/2012',
      dob: '01/03/2010',
    }, {});

    assert.equal(res.doc_type, 'birth_certificate', `${label}: BRC preserved when strong metadata present`);
    assert.equal(res.father_nid, '19801234567890123', `${label}: father_nid sanitized & written back`);
    assert.equal(res.mother_nid, '8881234567', `${label}: mother_nid sanitized & written back`);
    assert.equal(res.name_en, 'MST. RAHIMA KHATUN', `${label}: applicant honorific fixed`);
    assert.equal(res.father_name_en, 'MD. KARIM UDDIN', `${label}: father honorific fixed`);
    assert.equal(res.mother_name_en, 'MST. AMENA BEGUM', `${label}: mother honorific fixed`);
  }
});

// ============================================================================
// 3. Model Escalation, PDF Guards, DeepSeek Flash Priority (server, bg, bm, worker)
// ============================================================================

test('server.js: skips Interactions on PDF, rejects PDF on DeepSeek, prioritizes deepseek-flash, keeps gemini-4-argon in economy mode', async () => {
  const requests = [];
  const mockFetch = async (url, init = {}) => {
    requests.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    if (String(url).includes(':generateContent')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ doc_type: 'nid', name_bn: 'মোছাঃ সালমা', name_en: 'MST. SALMA', nid_number: '5551234567', dob: '01/02/1990', confidence: 0.99 }) }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
        }),
      };
    }
    if (String(url).includes('api.deepseek.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ name_bn: 'মোছাঃ সালমা', name_en: 'MST. SALMA' }) } }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const ctx = loadServerOcrSandbox(mockFetch);

  // 1) buildGeminiAttemptsForModels skips Interactions endpoints when mimeType is application/pdf
  const pdfAttempts = ctx.buildGeminiAttemptsForModels(['gemini-4-argon', 'gemini-3.8-flash'], 'AIza-test', 'JVBERi0xLjQ=', 'application/pdf', 'OCR');
  assert.ok(pdfAttempts.length > 0);
  assert.ok(pdfAttempts.every((a) => !a.url.includes('/interactions')), 'PDF must never target /interactions endpoint');
  assert.ok(pdfAttempts.every((a) => a.url.includes(':generateContent')), 'PDF must use :generateContent');

  // Image attempts SHOULD include /interactions for INTERACTIONS_API_MODELS
  const imgAttempts = ctx.buildGeminiAttemptsForModels(['gemini-3.8-flash'], 'AIza-test', '/9j/4AAQ', 'image/jpeg', 'OCR');
  assert.ok(imgAttempts.some((a) => a.url.includes('/interactions')), 'Image can use /interactions for supported models');

  // 2) callDeepSeekVisionOCR throws isVisionUnsupported on application/pdf
  await assert.rejects(
    () => ctx.callDeepSeekVisionOCR('sk-test', 'JVBERi0xLjQ=', 'application/pdf', 'OCR', 'deepseek-flash'),
    (err) => err && err.isVisionUnsupported === true
  );

  // 3) callDeepSeekVisionOCR prioritizes deepseek-flash even when deepseek-chat is passed
  requests.length = 0;
  await ctx.callDeepSeekVisionOCR('sk-test', '/9j/4AAQ', 'image/jpeg', 'OCR', 'deepseek-chat');
  assert.equal(requests[0].body.model, 'deepseek-flash');

  // 4) extractNidWithAI in economy mode with geminiModel: 'gemini-4-argon' does NOT downgrade to flash38_only
  requests.length = 0;
  await ctx.extractNidWithAI('data:image/jpeg;base64,/9j/4AAQ', 'AIza-test', {
    aiProvider: 'economy',
    geminiModel: 'gemini-4-argon',
    docType: 'nid',
  });
  assert.ok(
    requests[0].body?.model === 'gemini-4-argon' || requests[0].url.includes('gemini-4-argon'),
    `Expected gemini-4-argon first in economy mode, got model=${requests[0].body?.model} url=${requests[0].url}`
  );
});

test('extension/background.js & bookmarklet/bookmarklet.js: PDF/DeepSeek/economy flagship behavior', async () => {
  // Background.js checks
  const bgReqs = [];
  const bgFetch = async (url, init = {}) => {
    bgReqs.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    if (String(url).includes(':generateContent') || String(url).includes('/interactions')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ doc_type: 'nid', name_bn: 'মোছাঃ সালমা', name_en: 'MST. SALMA', nid_number: '5551234567', dob: '01/02/1990', confidence: 0.99 }) }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ choices: [{ message: { content: '{}' } }], usage: {} }),
    };
  };
  const bg = loadBackgroundOcrSandbox(bgFetch);
  const bgPdfAttempts = bg.buildGeminiAttemptsForModels(['gemini-4-argon', 'gemini-3.8-flash'], 'AIza-test', 'JVBERi', 'application/pdf', 'OCR');
  assert.ok(bgPdfAttempts.every((a) => !a.url.includes('/interactions')));

  await assert.rejects(
    () => bg.callDeepSeekVisionOCR('sk-test', 'JVBERi', 'application/pdf', 'OCR', 'deepseek-flash'),
    (err) => err && err.isVisionUnsupported === true
  );
  bgReqs.length = 0;
  await bg.callDeepSeekVisionOCR('sk-test', '/9j/4AAQ', 'image/jpeg', 'OCR', 'deepseek-chat');
  assert.equal(bgReqs[0].body.model, 'deepseek-flash');

  bgReqs.length = 0;
  await bg.runMultiProviderOCR({
    aiProvider: 'economy',
    geminiModel: 'gemini-4-argon',
    geminiKey: 'AIza-test',
    rawBase64: '/9j/4AAQ',
    detectedMime: 'image/jpeg',
    promptText: 'OCR',
    docType: 'nid',
  });
  assert.ok(
    bgReqs[0].body?.model === 'gemini-4-argon' || bgReqs[0].url.includes('gemini-4-argon'),
    `background economy flagship got model=${bgReqs[0].body?.model} url=${bgReqs[0].url}`
  );

  // Bookmarklet.js checks
  const bmReqs = [];
  const bmFetch = async (url, init = {}) => {
    bmReqs.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ choices: [{ message: { content: '{}' } }], usage: {} }),
    };
  };
  const bm = loadBookmarkletSandbox(bmFetch);
  const bmPdfAttempts = bm.buildGeminiAttemptsForModels(['gemini-4-argon', 'gemini-3.8-flash'], 'AIza-test', 'JVBERi', 'application/pdf', 'OCR');
  assert.ok(bmPdfAttempts.every((a) => !a.url.includes('/interactions')));

  await assert.rejects(
    () => bm.callDeepSeekVisionOCR('sk-test', 'JVBERi', 'application/pdf', 'OCR', 'deepseek-flash'),
    (err) => err && err.isVisionUnsupported === true
  );
  bmReqs.length = 0;
  await bm.callDeepSeekVisionOCR('sk-test', '/9j/4AAQ', 'image/jpeg', 'OCR', 'deepseek-chat');
  assert.equal(bmReqs[0].body.model, 'deepseek-flash');

  // Verify economy flagship check in bookmarklet source code directly
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /isFlagship\s*=\s*prefGemModel\s*===\s*['"]gemini-3\.8-flash['"]\s*\|\|\s*prefGemModel\s*===\s*['"]gemini-4-argon['"]/);
  assert.match(bmSrc, /firstProfile\s*=\s*isFlagship\s*\?\s*['"]preferred['"]\s*:\s*['"]lite_only['"]/);
});

// ============================================================================
// 4. Cloudflare Worker fetch() end-to-end & server room sync tests
// ============================================================================

test('cloudflare/worker.js fetch(): PDF/DeepSeek/economy flagship, survey_house_saved room sync & Firestore waitUntil', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js').replace(/\bexport\s+default\s*\{/, 'globalThis.__worker = {');
  const outboundCalls = [];
  const waitUntilPromises = [];

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    outboundCalls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (u.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ doc_type: 'nid', name_bn: 'মোছাঃ রহিমা', name_en: 'MST.RAHIMA', nid_number: '5551234567', dob: '05/06/1991', confidence: 0.99 }) }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 12 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('api.deepseek.com')) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ doc_type: 'nid', name_bn: 'মোছাঃ রহিমা', name_en: 'MST. RAHIMA', nid_number: '5551234567', dob: '05/06/1991' }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 12 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('firestore.googleapis.com')) {
      return new Response(JSON.stringify({ fields: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('OK', { status: 200 });
  };

  const ctxSandbox = createSandbox({ fetch: mockFetch, Request, Response, Headers });
  vm.runInContext(workerSrc, ctxSandbox, { filename: 'cloudflare/worker.js' });
  const worker = ctxSandbox.__worker;
  const mockCtx = { waitUntil: (p) => waitUntilPromises.push(p) };
  const mockEnv = { ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } };

  // A) PDF + Gemini + economyMode + gemini-4-argon
  outboundCalls.length = 0;
  waitUntilPromises.length = 0;
  const pdfRes = await worker.fetch(new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:application/pdf;base64,JVBERi0xLjQ=',
      provider: 'gemini',
      apiKey: 'AIza-worker',
      geminiModel: 'gemini-4-argon',
      economyMode: true,
    }),
  }), mockEnv, mockCtx);
  const pdfJson = await pdfRes.json();
  assert.equal(pdfJson.success, true);
  assert.equal(pdfJson.data.name_en, 'MST. RAHIMA');
  const gemCalls = outboundCalls.filter((c) => c.url.includes('generativelanguage.googleapis.com'));
  assert.ok(gemCalls[0].url.includes('gemini-4-argon'), `Worker economy flagship called ${gemCalls[0].url}`);
  assert.ok(gemCalls.every((c) => !c.url.includes('/interactions')), 'Worker PDF must not use /interactions');
  assert.ok(waitUntilPromises.length > 0, 'Worker must schedule Firestore sync via ctx.waitUntil');
  await Promise.all(waitUntilPromises);

  // B) PDF + DeepSeek rejects cleanly
  outboundCalls.length = 0;
  const dsPdfRes = await worker.fetch(new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:application/pdf;base64,JVBERi0xLjQ=',
      provider: 'deepseek',
      deepseekApiKey: 'sk-worker',
    }),
  }), mockEnv, mockCtx);
  const dsPdfJson = await dsPdfRes.json();
  assert.equal(dsPdfJson.success, false);
  assert.ok(outboundCalls.filter((c) => c.url.includes('api.deepseek.com')).length === 0, 'DeepSeek must not be called for PDF');

  // C) Image + DeepSeek calls deepseek-flash
  outboundCalls.length = 0;
  await worker.fetch(new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQ',
      provider: 'deepseek',
      deepseekApiKey: 'sk-worker',
      deepseekModel: 'deepseek-chat',
    }),
  }), mockEnv, mockCtx);
  const dsCall = outboundCalls.find((c) => c.url.includes('api.deepseek.com'));
  assert.ok(dsCall);
  assert.equal(dsCall.body.model, 'deepseek-flash');

  // D) survey_house_saved retained in normalizeWorkerRoomMsg
  const msg = ctxSandbox.normalizeWorkerRoomMsg({ type: 'survey_house_saved', text: 'saved', house_record: { docId: 'H1' } }, 'FC-101');
  assert.equal(msg.type, 'survey_house_saved');
});

test('server/server.js room sync: retains survey_house_saved and loadCloudRoomMessages enforces pageSize=200 & cleared_at_ms filtering', async () => {
  const src = readRepoFile('server/server.js');
  const code = extractDeclCode(src, [
    'normalizeDigits',
    'FIRESTORE_ROOMS_BASE',
    'MAX_ROOM_MESSAGES',
    'normalizeRoomCode',
    'makeRoomMsgId',
    'normalizeRoomMessage',
    'syncRoomClearedAtToFirestore',
    'loadCloudRoomMessages',
  ], 'module');

  const fetchedUrls = [];
  const mockFetch = async (url) => {
    const u = String(url);
    fetchedUrls.push(u);
    if (u.endsWith('/room_channels/FC-999')) {
      return {
        ok: true,
        json: async () => ({ fields: { cleared_at_ms: { integerValue: '2000' } } }),
      };
    }
    if (u.includes('/room_channels/FC-999/messages?')) {
      return {
        ok: true,
        json: async () => ({
          documents: [
            { fields: { id: { stringValue: 'm1' }, ts: { integerValue: '1000' }, type: { stringValue: 'text' }, text: { stringValue: 'old' } } },
            { fields: { id: { stringValue: 'm2' }, ts: { integerValue: '2000' }, type: { stringValue: 'text' }, text: { stringValue: 'boundary' } } },
            { fields: { id: { stringValue: 'm3' }, ts: { integerValue: '3000' }, type: { stringValue: 'survey_house_saved' }, text: { stringValue: 'house' } } },
          ],
        }),
      };
    }
    return { ok: false, json: async () => ({}) };
  };

  const ctx = createSandbox({ fetch: mockFetch });
  vm.runInContext(code, ctx, { filename: 'server/server.js' });

  const norm = ctx.normalizeRoomMessage({ type: 'survey_house_saved', text: 'house' }, 'FC-999');
  assert.equal(norm.type, 'survey_house_saved');

  const loaded = await ctx.loadCloudRoomMessages('FC-999');
  assert.ok(fetchedUrls.some((u) => u.includes('pageSize=200')), 'Must request pageSize=200 from Firestore messages');
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'm3');
  assert.equal(loaded[0].type, 'survey_house_saved');
});

// ============================================================================
// 5. app.js client web companion tests (toBnDigits, prefix/date, XSS-safe map UI, fallback)
// ============================================================================

test('app.js: toBnDigits, normalizeDirectWebPrefix, standardizeWebDate, map badge update when !leafletMap, XSS-safe house HTML', () => {
  const src = readRepoFile('app.js');
  const code = extractDeclCode(src, [
    'normalizeDigits',
    'toBnDigits',
    'escapeHtml',
    'normalizeDirectWebPrefix',
    'standardizeWebDate',
    'TAG_CONFIG',
    'buildHousePopupHtml',
    'renderMapHouses',
    'renderHouseListFeed',
  ], 'script');

  const badgeEl = { textContent: '' };
  const makeMockEl = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    className: '',
    dataset: {},
    innerHTML: '',
    textContent: '',
    style: {},
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    setAttribute(k, v) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(v);
      }
      this[k] = String(v);
    },
  });
  const feedEl = makeMockEl('div');
  const mapObj = new Map([
    ['xss1', {
      docId: `h1"><script>alert(1)</script>`,
      ladyName: `<img src=x onerror=alert(2)>`,
      village: `"'onclick=alert(3)`,
      contactPhone: '01700000000',
      survey_status: 'COMPLETED',
      issues: [],
      lat: 23.75,
      lng: 89.65,
    }],
    ['badgeo', {
      docId: 'h2',
      ladyName: 'Normal',
      survey_status: 'INCOMPLETE_BLOCKED',
      issues: [],
      lat: 'invalid<script>',
      lng: NaN,
    }],
  ]);

  const ctx = createSandbox({
    mapHouseCountBadge: badgeEl,
    leafletMap: null,
    leafletMarkersLayer: null,
    surveyHousesMap: mapObj,
    houseListFeed: feedEl,
    activeMapFilter: 'all',
    mapSearchQuery: '',
    selectedHouseId: '',
    statTotalHouses: null,
    statCompletedHouses: null,
    statFixableHouses: null,
    statBlockedHouses: null,
    filteredHouseCount: null,
    document: {
      getElementById: () => null,
      createElement: (tag) => makeMockEl(tag),
    },
  });
  vm.runInContext(code, ctx, { filename: 'app.js' });

  assert.equal(ctx.toBnDigits(12340), '১২৩৪০');
  assert.equal(ctx.toBnDigits(null), '');

  assert.equal(ctx.normalizeDirectWebPrefix('MST.RAHIMA', 'মোছাঃ রহিমা'), 'MST. RAHIMA');
  assert.equal(ctx.normalizeDirectWebPrefix('MOST. SALMA', 'মোছাঃ সালমা'), 'MST. SALMA');
  assert.equal(ctx.normalizeDirectWebPrefix('MD.RAHIM', 'মোঃ রহিম'), 'MD. RAHIM');
  assert.equal(ctx.normalizeDirectWebPrefix('RAHIMA', 'মোছাঃ রহিমা'), 'MST. RAHIMA');

  assert.equal(ctx.standardizeWebDate('তারিখঃ ১২/০৩/১৯৮৫'), '12/03/1985');
  assert.equal(ctx.standardizeWebDate('02/25/1990'), '25/02/1990');
  assert.equal(ctx.standardizeWebDate('99/45/1990'), '');
  assert.equal(ctx.standardizeWebDate('00/00/1990'), '');

  // renderMapHouses updates mapHouseCountBadge BEFORE returning early when !leafletMap
  ctx.renderMapHouses();
  assert.equal(badgeEl.textContent, '২');

  // XSS immunity in buildHousePopupHtml and renderHouseListFeed
  const popupHtml = ctx.buildHousePopupHtml(mapObj.get('xss1'));
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(popupHtml), 'Popup HTML must never contain unescaped inline event handler attributes');
  assert.ok(!popupHtml.includes('<script>'), 'Popup HTML must escape <script>');
  assert.ok(!popupHtml.includes('<img src=x onerror='), 'Popup HTML must escape <img> injection');
  assert.match(popupHtml, /data-doc-id="/);

  ctx.renderHouseListFeed([mapObj.get('xss1'), mapObj.get('badgeo')]);
  const serializedCards = feedEl.children.map((c) => c.innerHTML).join('\n');
  assert.equal(feedEl.children.length, 2, 'House feed must render 2 card elements');
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(serializedCards), 'House feed must never contain unescaped inline event handler attributes');
  assert.ok(!serializedCards.includes('<script>'), 'House feed must escape <script>');
  assert.ok(!serializedCards.includes('<img src=x onerror='), 'House feed must escape <img> injection');
  assert.match(feedEl.children[0].innerHTML, /data-doc-id="h1&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(feedEl.children[0].innerHTML, /data-lat="23\.75"/);
  assert.match(feedEl.children[0].innerHTML, /data-lng="89\.65"/);
  assert.ok(!feedEl.children[1].innerHTML.includes('fc-house-center-btn'), 'Invalid lat/lng house must not emit map center button');
  assert.ok(!feedEl.children[1].innerHTML.includes('data-lat='), 'Invalid lat/lng house must not emit data-lat');
});

// ============================================================================
// 6. Single-Survey Timer Lifecycle, DB Sync & Stats Tests
// ============================================================================

test('firestore.rules & HTML/CSS expose survey timer controls cleanly', () => {
  const rules = readRepoFile('firestore.rules');
  assert.match(rules, /match\s+\/survey_timers\/\{timerId\}/);
  assert.match(rules, /function\s+isReasonableFamilyCardDoc\(\)/);
  assert.match(rules, /keys\(\)\.size\(\)\s*<=\s*85/);

  const indexHtml = readRepoFile('index.html');
  assert.match(indexHtml, /id="surveyTimerBar"/);
  assert.match(indexHtml, /id="surveyTimerClock"/);
  assert.match(indexHtml, /id="btnSurveyStart"/);
  assert.match(indexHtml, /id="btnSurveyEnd"/);
  assert.match(indexHtml, /id="modalSurveyTimerBadge"/);

  const extCss = readRepoFile('extension/content.css');
  assert.match(extCss, /#fc-timer-btn/);
});

test('server/server.js & cloudflare/worker.js: /api/survey-timer POST/GET & Firestore sync', async () => {
  const srvSrc = readRepoFile('server/server.js');
  const srvCode = extractDeclCode(srvSrc, [
    'normalizeDigits',
    'normalizeRoomCode',
    'makeRoomMsgId',
    'normalizeRoomMessage',
    'FIRESTORE_CARDS_BASE',
    'FIRESTORE_SURVEY_TIMERS_LOG_BASE',
    'FIRESTORE_SURVEY_TIMERS_COLLECTION_BASE',
    'FIRESTORE_HOUSES_BASE',
    'formatSurveyDurationShort',
    'normalizeSurveyTimerPayload',
    'buildSurveyTimerFirestoreFields',
    'syncSurveyTimerToFirestore',
    'fetchSurveyTimersFromFirestore',
  ], 'module');

  const srvCalls = [];
  const srvSandbox = createSandbox({
    fetch: async (url, init = {}) => {
      srvCalls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (String(url).includes('/SURVEY_TIMERS/logs?pageSize=')) {
        return {
          ok: true,
          json: async () => ({
            documents: [{
              fields: {
                session_id: { stringValue: 'srv_db_1' },
                family_id: { stringValue: '900111' },
                doc_id: { stringValue: '5551234567' },
                applicant_name: { stringValue: 'মোছাঃ সালমা' },
                ended_at_ms: { integerValue: '1700000120000' },
                duration_sec: { integerValue: '120' },
                duration_label: { stringValue: '২ মিঃ ০ সেঃ' }
              }
            }]
          })
        };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  vm.runInContext(srvCode, srvSandbox, { filename: 'server/server.js' });

  // normalizeRoomMessage allows survey_timer_ended
  assert.equal(srvSandbox.normalizeRoomMessage({ type: 'survey_timer_ended', text: 'done' }, 'FC-101').type, 'survey_timer_ended');

  const entry = srvSandbox.normalizeSurveyTimerPayload({
    sessionId: 'srv_test_1',
    familyId: '987654',
    docId: '5551234567',
    applicantName: 'মোছাঃ রহিমা',
    startedAtMs: 1700000000000,
    endedAtMs: 1700000135000,
    source: 'extension',
    endReason: 'portal_submit',
  });
  assert.equal(entry.durationSec, 135);
  assert.equal(entry.durationLabel, '02:15');
  assert.equal(entry.docId, '5551234567');

  srvCalls.length = 0;
  await srvSandbox.syncSurveyTimerToFirestore(entry);
  assert.ok(srvCalls.some((c) => c.url.includes('/family_cards/SURVEY_TIMERS/logs/srv_test_1') && c.body.fields.duration_sec.integerValue === '135'));
  assert.ok(srvCalls.some((c) => c.url.includes('/family_cards/5551234567?') && c.body.fields.survey_duration_sec.integerValue === '135'));
  assert.ok(srvCalls.some((c) => c.url.includes('/family_cards/5551234567/logs/timer_srv_test_1')));
  assert.ok(srvCalls.some((c) => c.url.includes('/survey_timers/srv_test_1')));

  const listed = await srvSandbox.fetchSurveyTimersFromFirestore(20);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].durationSec, 120);

  // Worker POST + GET /api/survey-timer end-to-end
  const workerSrc = readRepoFile('cloudflare/worker.js').replace(/\bexport\s+default\s*\{/, 'globalThis.__worker = {');
  const wCalls = [];
  const wWaits = [];
  const wSandbox = createSandbox({
    Request,
    Response,
    Headers,
    fetch: async (url, init = {}) => {
      const u = String(url);
      wCalls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (u.includes('/SURVEY_TIMERS/logs?pageSize=')) {
        return new Response(JSON.stringify({
          documents: [
            { fields: { session_id: { stringValue: 'w1' }, timer_status: { stringValue: 'ended' }, ended_at_ms: { integerValue: '2000' }, duration_sec: { integerValue: '60' }, duration_label: { stringValue: '০১:০০' } } },
            { fields: { session_id: { stringValue: 'w2' }, timer_status: { stringValue: 'ended' }, ended_at_ms: { integerValue: '3000' }, duration_sec: { integerValue: '180' }, duration_label: { stringValue: '০৩:০০' } } },
          ]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ fields: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  vm.runInContext(workerSrc, wSandbox, { filename: 'cloudflare/worker.js' });
  const worker = wSandbox.__worker;
  const wCtx = { waitUntil: (p) => wWaits.push(p) };
  const wEnv = { ASSETS: { fetch: async () => new Response('ok', { status: 200 }) } };

  assert.equal(wSandbox.normalizeWorkerRoomMsg({ type: 'survey_timer_ended', text: 'done' }, 'FC-101').type, 'survey_timer_ended');

  const postRes = await worker.fetch(new Request('https://familycard-10n.pages.dev/api/survey-timer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: 'w_srv_1',
      familyId: '888111',
      docId: '888111',
      applicantName: 'মোছাঃ আসমা',
      startedAtMs: 10000,
      endedAtMs: 135000,
      source: 'mobile_web',
    }),
  }), wEnv, wCtx);
  const postJson = await postRes.json();
  assert.equal(postJson.success, true);
  assert.equal(postJson.entry.durationSec, 125);
  assert.ok(wWaits.length > 0);
  await Promise.all(wWaits);
  assert.ok(wCalls.some((c) => c.url.includes('/SURVEY_TIMERS/logs/w_srv_1')));
  assert.ok(wCalls.some((c) => c.url.includes('/family_cards/888111?')));

  const getRes = await worker.fetch(new Request('https://familycard-10n.pages.dev/api/survey-timer?limit=10'), wEnv, wCtx);
  const getJson = await getRes.json();
  assert.equal(getJson.success, true);
  assert.equal(getJson.stats.count, 2);
  assert.equal(getJson.stats.avgDurationSec, 120);
  assert.equal(getJson.stats.minDurationSec, 60);
  assert.equal(getJson.stats.maxDurationSec, 180);
});

test('app.js: Mobile survey timer starts, stops on survey end, stores to Firestore, and renders safe duration badge on house map cards', async () => {
  const src = readRepoFile('app.js');
  const code = extractDeclCode(src, [
    'normalizeDigits',
    'toBnDigits',
    'escapeHtml',
    'normalizeRoomCode',
    'getDeviceName',
    'FIRESTORE_SURVEY_TIMERS_LOG_BASE',
    'FIRESTORE_SURVEY_TIMERS_COLLECTION_BASE',
    'EDGE_SURVEY_TIMER_API',
    'SURVEY_TIMER_STORAGE_KEY',
    'SURVEY_TIMER_PENDING_KEY',
    'SURVEY_TIMER_HISTORY_KEY',
    'activeWebSurveyTimer',
    'webSurveyTickInterval',
    'formatWebSurveyClock',
    'formatWebSurveyDurationLabel',
    'loadActiveWebSurveyTimer',
    'saveActiveWebSurveyTimer',
    'getWebSurveyElapsedSec',
    'recordLocalSurveyTimerHistory',
    'renderWebSurveyTimerUI',
    'startWebSurveyTicker',
    'startNewWebSurveyTimer',
    'ensureWebSurveyTimerStarted',
    'syncWebSurveyTimerToDb',
    'endWebSurveyTimer',
    'TAG_CONFIG',
    'buildHousePopupHtml',
    'renderHouseListFeed',
  ], 'script');

  const storage = new Map();
  const calls = [];
  const makeMockEl = () => ({ innerHTML: '', textContent: '', className: '', children: [], classList: { remove() {}, add() {} }, appendChild(c) { this.children.push(c); return c; } });
  const clockEl = makeMockEl();
  const feedEl = makeMockEl();

  const ctx = createSandbox({
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    window: { location: { hostname: 'binary-ict.web.app' } },
    elRoomCode: { value: 'FC-101' },
    elDeviceName: { value: 'Phone-1' },
    houseListFeed: feedEl,
    document: {
      getElementById: (id) => (id === 'surveyTimerClock' ? clockEl : null),
      createElement: () => makeMockEl(),
    },
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  vm.runInContext(code, ctx, { filename: 'app.js' });

  // 1) Start first survey timer
  const t1 = ctx.startNewWebSurveyTimer({ startReason: 'quick_house_new', startedAtMs: 1000000 });
  assert.equal(t1.status, 'running');
  // Calling ensureWebSurveyTimerStarted while running does NOT reset startedAtMs
  const t1Again = ctx.ensureWebSurveyTimerStarted({ docId: '555999', applicantName: 'রহিমা' });
  assert.equal(t1Again.sessionId, t1.sessionId);
  assert.equal(t1Again.startedAtMs, 1000000);

  // 2) End survey and store in DB
  const ended1 = await ctx.endWebSurveyTimer('house_saved', { endedAtMs: 1125000, docId: '555999', applicantName: 'রহিমা' });
  assert.equal(ended1.status, 'ended');
  assert.equal(ended1.durationSec, 125);
  assert.equal(ended1.syncedToDb, true);
  assert.ok(calls.some((c) => c.url.includes('/SURVEY_TIMERS/logs/' + t1.sessionId)));
  assert.ok(calls.some((c) => c.url.includes('/family_cards/555999?')));

  // 3) Starting next new survey after previous ended creates a fresh sessionId
  const t2 = ctx.ensureWebSurveyTimerStarted({ startReason: 'ocr_scan', docNumber: '777888' });
  assert.equal(t2.status, 'running');
  assert.notEqual(t2.sessionId, t1.sessionId);

  // 4) XSS-safe duration label on popup & card
  const popup = ctx.buildHousePopupHtml({
    docId: '555999',
    ladyName: 'রহিমা',
    survey_status: 'COMPLETED',
    survey_duration_sec: 125,
    survey_duration_label: `২ মিঃ ৫ সেঃ<img src=x onerror=alert(1)>`,
    issues: [],
  });
  assert.ok(!popup.includes('<img src=x onerror='));
  assert.match(popup, /⏱️ সময়:/);

  ctx.renderHouseListFeed([{
    docId: '555999',
    ladyName: 'রহিমা',
    survey_status: 'COMPLETED',
    survey_duration_sec: 125,
    survey_duration_label: '২ মিঃ ৫ সেঃ',
    issues: [],
  }]);
  assert.match(feedEl.children[0].innerHTML, /⏱️ সময়: <b>২ মিঃ ৫ সেঃ<\/b>/);
});

test('extension/content.js & bookmarklet/bookmarklet.js: portal survey timer auto-starts, survives Step 0->1 ID creation, stops on submit, handles confirm/cancel, & resets for next survey', async () => {
  const configs = [
    ['extension/content.js', [
      'normalizeBn', 'toBnDigits', 'normalizeDigits', 'PORTAL_TIMER_STORAGE_KEY', 'PORTAL_TIMER_PENDING_KEY',
      'PORTAL_TIMER_HISTORY_KEY', 'FIRESTORE_SURVEY_TIMERS_LOG_BASE', 'FIRESTORE_SURVEY_TIMERS_COLLECTION_BASE',
      'EDGE_SURVEY_TIMER_API', 'activePortalTimer', 'portalTimerTickInterval', 'portalTimerHooksAttached',
      'pendingPortalSubmitAt', 'formatPortalTimerClock', 'formatPortalTimerDurationLabel', 'getPortalTimerElapsedSec',
      'getPortalSurveyTimerState', 'savePortalSurveyTimerState', 'pushPortalTimerLocalHistory',
      'updateExtTimerBadgeUI', 'startPortalTimerTicker', 'startPortalSurveyTimer', 'adoptOrStartPortalTimerForScan',
      'persistPortalSurveyTimerToDb', 'flushPendingPortalTimers', 'endPortalSurveyTimer', 'isPortalSurveyFormVisible',
      'isStep0BlankForNewSurvey', 'syncPortalSurveyLifecycle', 'attachPortalSubmitTimerHooks',
    ]],
    ['bookmarklet/bookmarklet.js', [
      'normalizeBn', 'toBnDigits', 'normalizeDigits', 'PORTAL_TIMER_STORAGE_KEY', 'PORTAL_TIMER_PENDING_KEY',
      'PORTAL_TIMER_HISTORY_KEY', 'FIRESTORE_SURVEY_TIMERS_LOG_BASE', 'FIRESTORE_SURVEY_TIMERS_COLLECTION_BASE',
      'EDGE_SURVEY_TIMER_API', 'activePortalTimer', 'portalTimerTickInterval', 'portalTimerHooksAttached',
      'pendingPortalSubmitAt', 'formatPortalTimerClock', 'formatPortalTimerDurationLabel', 'getPortalTimerElapsedSec',
      'getPortalSurveyTimerState', 'savePortalSurveyTimerState', 'pushPortalTimerLocalHistory',
      'updateBmTimerBadgeUI', 'startPortalTimerTicker', 'startPortalSurveyTimer', 'adoptOrStartPortalTimerForScan',
      'persistPortalSurveyTimerToDb', 'flushPendingPortalTimers', 'endPortalSurveyTimer', 'isPortalSurveyFormVisible',
      'isStep0BlankForNewSurvey', 'syncPortalSurveyLifecycle', 'attachPortalSubmitTimerHooks',
    ]],
  ];

  for (const [relPath, symNames] of configs) {
    const src = readRepoFile(relPath);
    const code = extractDeclCode(src, symNames, 'script');
    const storage = new Map();
    const clickListeners = [];
    const fetchCalls = [];
    const roomMsgs = [];

    let domFormOpen = true;
    let domFid = '';
    let domStep0Blank = false;
    let urlPath = '/applications/create';

    const ctx = createSandbox({
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      window: {
        get location() { return { pathname: urlPath, search: '' }; },
        addEventListener: () => {},
      },
      history: { pushState: () => {}, replaceState: () => {} },
      document: {
        getElementById: () => null,
        querySelector: (sel) => {
          if (sel.includes('[data-family-card-tab],') && domFormOpen) return {};
          if (sel === '[data-family-card-tab="0"]' && domStep0Blank) return { querySelectorAll: () => [{ value: '', type: 'text' }] };
          return null;
        },
        addEventListener: (ev, fn) => { if (ev === 'click') clickListeners.push(fn); },
      },
      setInterval: () => 1,
      clearInterval: () => {},
      scrapeFamilyId: () => domFid,
      isPanelActiveVisible: () => true,
      lastExtractedData: null,
      roomCode: 'FC-101',
      myDeviceName: 'Tablet-1',
      collectFullFamilyCardSummary: () => ({ familyId: domFid, readinessPct: 95, blockers: [], applicant: { nameBn: 'মোছাঃ সালমা', nid: '5551234567' } }),
      sendRoomMessage: async (m) => { roomMsgs.push(m); },
      showToast: () => {},
      timerDockBtn: null,
      fetch: async (url, init = {}) => {
        fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    vm.runInContext(code, ctx, { filename: relPath });

    ctx.attachPortalSubmitTimerHooks();

    // 1) Portal form opens -> auto-starts timer
    ctx.syncPortalSurveyLifecycle();
    const s1 = ctx.getPortalSurveyTimerState();
    assert.ok(s1 && s1.status === 'running', `${relPath}: timer must start on portal form open`);

    // 2) Step 0 mobile scan adopted -> adopts earlier mobile timestamp WITHOUT creating new session
    const remoteStart = Date.now() - 45000;
    ctx.adoptOrStartPortalTimerForScan({ doc_number: '5551234567', name_bn: 'মোছাঃ সালমা' }, { remoteStartedAtMs: remoteStart, remoteSessionId: 'mob_1' });
    assert.equal(ctx.getPortalSurveyTimerState().startedAtMs, remoteStart, `${relPath}: adopts mobile scan start time`);

    // 3) Portal creates familyId after Step 0 -> keeps same timer & binds familyId!
    domFid = '987654';
    ctx.syncPortalSurveyLifecycle();
    assert.equal(ctx.getPortalSurveyTimerState().familyId, '987654', `${relPath}: binds Step 1 familyId`);
    assert.equal(ctx.getPortalSurveyTimerState().startedAtMs, remoteStart, `${relPath}: Step 0->1 ID bind does NOT reset startedAtMs`);

    // 4) Clicking enabled submit button -> ends timer, stores to DB & broadcasts survey_timer_ended
    const fakeSubmitBtn = {
      disabled: false,
      textContent: 'সাবমিট করুন',
      classList: { contains: () => false },
      closest: (s) => (s.includes('[id^="fc-"]') || s.includes('dialog') ? null : null),
      matches: (s) => s.includes('btn--submit'),
    };
    clickListeners[0]({ target: { closest: () => fakeSubmitBtn } });
    await new Promise((r) => setTimeout(r, 25));

    const ended = ctx.getPortalSurveyTimerState();
    assert.equal(ended.status, 'ended', `${relPath}: timer must stop on portal submit click`);
    assert.ok(ended.durationSec >= 44, `${relPath}: durationSec preserves total elapsed time`);
    assert.ok(fetchCalls.some((c) => c.url.includes('/SURVEY_TIMERS/logs/mob_1')), `${relPath}: persists timer log to Firestore`);
    assert.ok(fetchCalls.some((c) => c.url.includes('/family_cards/987654?')), `${relPath}: persists survey_duration_sec on family_card 987654`);
    assert.ok(fetchCalls.some((c) => c.url.includes('/family_cards/5551234567?')), `${relPath}: persists survey_duration_sec on NID card 5551234567`);
    assert.ok(roomMsgs.some((m) => m.type === 'survey_timer_ended'), `${relPath}: broadcasts survey_timer_ended`);

    // 5) Confirmation modal Cancel ("না") resumes active timer; Confirm ("হ্যাঁ") re-ends cleanly
    const cancelBtn = {
      disabled: false,
      textContent: 'না / বাতিল',
      classList: { contains: () => false },
      closest: (s) => (s.includes('.v-dialog') ? {} : null),
      matches: () => false,
    };
    clickListeners[0]({ target: { closest: () => cancelBtn } });
    assert.equal(ctx.getPortalSurveyTimerState().status, 'running', `${relPath}: dialog cancel resumes running timer`);

    clickListeners[0]({ target: { closest: () => fakeSubmitBtn } });
    await new Promise((r) => setTimeout(r, 15));
    const confirmBtn = {
      disabled: false,
      textContent: 'হ্যাঁ, নিশ্চিত',
      classList: { contains: () => false },
      closest: (s) => (s.includes('.v-dialog') ? {} : null),
      matches: () => false,
    };
    clickListeners[0]({ target: { closest: () => confirmBtn } });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(ctx.getPortalSurveyTimerState().status, 'ended', `${relPath}: dialog confirm ends timer again`);

    // 6) Staying on ended survey does NOT restart, but opening next survey familyId starts fresh timer
    ctx.getPortalSurveyTimerState().endedAtMs = Date.now() - 5000;
    ctx.syncPortalSurveyLifecycle();
    assert.equal(ctx.getPortalSurveyTimerState().status, 'ended', `${relPath}: stays ended until new survey starts`);

    domFid = '987999';
    ctx.syncPortalSurveyLifecycle();
    const s2 = ctx.getPortalSurveyTimerState();
    assert.equal(s2.status, 'running', `${relPath}: new familyId starts fresh survey timer`);
    assert.notEqual(s2.sessionId, 'mob_1', `${relPath}: new survey gets fresh sessionId`);
    assert.equal(s2.familyId, '987999');
  }
});

// ============================================================================
// 8. OCR DeepSeek Failover, Browser CORS, Undefined Elements & Step-8 Backup
// ============================================================================

test('bookmarklet: DeepSeek OCR failure does not throw prefModel ReferenceError and falls back to Gemini cleanly', async () => {
  const telemetry = [];
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    if (u.includes('fc_error_logs') || u.includes('FC_SYSTEM_LOGS')) {
      telemetry.push(init.body ? JSON.parse(init.body) : null);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (u.includes('api.deepseek.com/chat/completions')) {
      const body = JSON.parse(init.body);
      // Fail on vision request; succeed on text bilingual completion
      const hasImg = Array.isArray(body.messages?.[1]?.content);
      if (hasImg) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'Failed to deserialize: unknown variant `image_url`' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ name_bn: 'মোছাঃ সালমা', name_en: 'MST. SALMA', doc_type: 'nid' }) } }],
          usage: { prompt_tokens: 15, completion_tokens: 20 },
        }),
      };
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ doc_type: 'nid', name_bn: 'মোছাঃ সালমা', nid_number: '5551234567', dob: '01/02/1990', confidence: 0.98 }) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30 },
        }),
      };
    }
    return { ok: false, status: 405, headers: { get: () => 'text/html' }, json: async () => ({}) };
  };

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const code = extractDeclCode(bmSrc, [
    'safeJsonParse', 'normalizeDigits', 'hasBengaliScript', 'BN_NAME_WORD_MAP', 'EN_NAME_WORD_MAP',
    'transliterateBnWordToEn', 'normalizeEnglishHonorificPrefix', 'transliterateBnToEn',
    'transliterateEnWordToBn', 'transliterateEnToBn', 'stripPersonPrefixes',
    'isValidCalendarDate', 'standardizeDate', 'GENDER_ALIAS_MAP', 'normalizeGenderValue',
    'inferBangladeshiGender', 'cleanOcrFieldText', 'normalizeOcrKeyAliases',
    'needsIntelligentCompletion', 'needsEnglishCompletion', 'OCR_RESPONSE_SCHEMA',
    'buildGeminiPrompt', 'parseOcrJsonText', 'extractDigitCandidate', 'pickBestDocDigits',
    'getDobYear', 'isDocDigitsValidForType', 'validateAndNormalizeOcrData',
    'BDT_PER_USD', 'DEFAULT_GEMINI_MODEL', 'INTERACTIONS_API_MODELS', 'AI_MODEL_CATALOG',
    'isDeepSeekPeakUtc', 'normalizeModelId', 'computeScanUsageAndCost',
    'FIRESTORE_ERROR_LOGS_BASE', 'FIRESTORE_LOG_CHANNEL_BASE', 'FC_ERROR_LOGS_KEY',
    '__fcRecentLogDedup', '__fcLogFallbackChannelOnly', 'getLocalErrorLogs', 'fcLogTelemetry',
    'extractTextFromGeminiResponse', 'applyBilingualCompletionResult', 'buildBilingualCompletionPrompt',
    'completeBanglaOnlyOcrWithDeepSeek', 'completeBilingualWithGemini', 'callDeepSeekVisionOCR',
    'needsAccurateEscalation', 'mergeOcrResults', 'getOrderedGeminiModels',
    'buildGeminiAttemptsForModels', 'callGeminiResilientOCR', 'runMultiProviderOCR',
  ], 'script');

  const ctx = createSandbox({
    fetch: mockFetch,
    window: { location: { origin: 'https://fc.bhata.gov.bd' } },
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  vm.runInContext(code, ctx, { filename: 'bookmarklet/bookmarklet.js' });

  // 1) Browser attempts must never send Api-Revision header on /interactions (avoids HTTP 403 CORS preflight)
  const gemAttempts = ctx.buildGeminiAttemptsForModels(['gemini-3.8-flash', 'gemini-3.5-flash-lite'], 'AIza-t', '/9j/4AAQ', 'image/jpeg', 'OCR');
  assert.ok(gemAttempts.every((a) => !a.url.includes('/interactions') && !a.headers['Api-Revision']), 'bookmarklet must avoid CORS-blocked /interactions Api-Revision header');

  // 2) callDeepSeekVisionOCR rejects with isVisionUnsupported (not ReferenceError: prefModel is not defined)
  await assert.rejects(
    () => ctx.callDeepSeekVisionOCR('sk-t', '/9j/4AAQ', 'image/jpeg', 'OCR', 'deepseek-flash'),
    (err) => err && err.isVisionUnsupported === true && !/prefModel/.test(err.message)
  );
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(telemetry.length > 0 && telemetry[0].fields?.model?.stringValue === 'deepseek-flash', 'Logs exact DeepSeek model without prefModel ReferenceError');

  // 3) runMultiProviderOCR in deepseek mode seamlessly falls back to Gemini Vision + DeepSeek JSON when Gemini key exists
  const multiRes = await ctx.runMultiProviderOCR({
    aiProvider: 'deepseek',
    geminiKey: 'AIza-t',
    deepseekKey: 'sk-t',
    rawBase64: '/9j/4AAQ',
    detectedMime: 'image/jpeg',
    promptText: 'OCR',
    docType: 'nid',
  });
  assert.equal(multiRes.nid_number, '5551234567');
  assert.equal(multiRes.name_en, 'MST. SALMA');
  assert.match(multiRes.ocr_model_used, /gemini.*DeepSeek/i);
});

test('app.js runDirectWebBrowserOcrFallback handles DeepSeek fallback & JSON extraction cleanly', async () => {
  const appSrc = readRepoFile('app.js');
  const code = extractDeclCode(appSrc, [
    'normalizeDigits', 'DEFAULT_GEMINI_MODEL', 'normalizeDirectWebPrefix',
    'standardizeWebDate', 'runDirectWebBrowserOcrFallback',
  ], 'script');

  const calls = [];
  const ctx = createSandbox({
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      if (String(url).includes('api.deepseek.com')) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'Model Not Exist' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Here is JSON:\n```json\n{"doc_type":"nid","name_bn":"মোছাঃ রহিমা","name_en":"MOST. RAHIMA","nid_number":"5551234567","dob":"01/02/1990"}\n```' }] } }],
        }),
      };
    },
  });
  vm.runInContext(code, ctx, { filename: 'app.js' });

  const out = await ctx.runDirectWebBrowserOcrFallback({
    imageBase64: 'data:image/jpeg;base64,/9j/4AAQ',
    apiKey: 'AIza-web',
    deepseekApiKey: 'sk-web',
    aiProvider: 'deepseek',
  });
  assert.equal(out.success, true);
  assert.equal(out.data.name_en, 'MST. RAHIMA');
  assert.equal(out.data.nid_number, '5551234567');
  assert.match(out.data.ocr_model_used, /Gemini Fallback/i);
});

test('Zero missing self-defined fc-* DOM IDs and Step-8 object s8Members backup regression fixed in bookmarklet & extension', () => {
  for (const rel of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(rel);
    const defined = new Set([
      ...[...src.matchAll(/\bid\s*=\s*["']([A-Za-z0-9_-]+)["']/g)].map((m) => m[1]),
      ...[...src.matchAll(/\.id\s*=\s*["']([A-Za-z0-9_-]+)["']/g)].map((m) => m[1]),
    ]);
    const usedFc = new Set([...src.matchAll(/getElementById\(\s*["'](fc-[^"']+)["']\s*\)/g)].map((m) => m[1]));
    const missing = [...usedFc].filter((id) => !defined.has(id));
    assert.deepEqual(missing, [], `${rel} must define every self fc-* element ID it queries`);

    // Verify extractFullStepsBackupData safely handles scanFamilyMembers returning an object
    assert.ok(!/step8_members:\s*\(s8Members\s*\|\|\s*\[\]\)\.map/.test(src), `${rel}: must guard Array.isArray(s8Members) instead of (s8Members || []).map`);
    const backupCode = extractDeclCode(src, ['extractFullStepsBackupData'], 'script');
    const stubCtx = createSandbox({
      document: { querySelector: () => null },
      scrapeFamilyId: () => '12345',
      lastExtractedData: null,
      lastCapturedHouseGps: null,
      readStep2FieldState: () => ({}),
      inspectSection3Media: () => ({}),
      inspectSection4Address: () => ({}),
      inspectSection5Details: () => ({ data: {} }),
      inspectSection6Bank: () => ({}),
      inspectSection7Eligibility: () => ({}),
      scanFamilyMembers: () => ({ totalMembers: 1, membersDetail: [{ index: 1, relationship: 'স্বামী', gender: 'পুরুষ' }] }),
      getSection9MoneyElements: () => null,
      inspectSection10EntryUser: () => ({}),
      inspectSection11Consent: () => ({}),
      collectFullFamilyCardSummary: () => ({
        readinessPct: 50,
        blockers: [],
        applicant: {},
        members: [{ index: 1, title: 'সদস্য - ১', nameBn: 'মোঃ করিম', docType: 'nid', docNum: '1234567890', rel: 'নিজ', age: 35, gender: 'পুরুষ' }],
      }),
    });
    vm.runInContext(backupCode, stubCtx);
    const snap = stubCtx.extractFullStepsBackupData();
    assert.equal(snap.step8_members.length, 1);
    assert.equal(snap.step8_members[0].relation, 'নিজ');
    assert.equal(snap.step8_members[0].docNum, '1234567890');
  }
});

test('cloudflare/worker.js keeps Pages ASSETS directory paths canonical without 308 loop', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'var __workerExport = {');
  const seenUrls = [];
  const ctx = createSandbox({
    fetch: async () => new Response('upstream', { status: 200 }),
    Request,
    Response,
    Headers,
  });
  vm.runInContext(modBody, ctx);

  const assetsEnv = {
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(req.url);
        seenUrls.push(u.pathname);
        if (u.pathname === '/index.html' || u.pathname === '/bookmarklet/index.html') {
          return new Response(null, { status: 308, headers: { Location: u.pathname === '/index.html' ? '/' : '/bookmarklet/' } });
        }
        return new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    },
  };

  for (const [reqPath, expectedAssetPath] of [
    ['/', '/'],
    ['/bookmarklet', '/bookmarklet/'],
    ['/bookmarklet/', '/bookmarklet/'],
    ['/bookmarklet.min.js', '/bookmarklet/bookmarklet.min.js'],
  ]) {
    const res = await ctx.__workerExport.fetch(new Request(`https://familycard-10n.pages.dev${reqPath}`), assetsEnv, { waitUntil() {} });
    assert.equal(res.status, 200, `${reqPath} should return 200 instead of 308 redirect loop`);
    assert.match(res.headers.get('Cache-Control') || '', /no-store/i);
    assert.equal(seenUrls.at(-1), expectedAssetPath);
  }
});

test('deepseek-flash OCR disables thinking mode, retries on empty content, and salvages JSON from reasoning_content', async () => {
  for (const relPath of [
    'bookmarklet/bookmarklet.js',
    'app.js',
    'extension/background.js',
    'server/server.js',
    'cloudflare/worker.js',
  ]) {
    const src = readRepoFile(relPath);
    assert.match(src, /thinking\s*=\s*\{\s*type:\s*['"]disabled['"]\s*\}/, `${relPath} should disable DeepSeek thinking mode for fast deterministic OCR`);
    assert.match(src, /maxTokens:\s*8192/, `${relPath} should provide 8192-token fallback for DeepSeek thinking responses`);
  }

  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'var __workerExport = {');
  const dsPayloads = [];
  let callIdx = 0;

  const ctx = createSandbox({
    fetch: async (url, opts) => {
      const u = String(url);
      if (u.includes('chat/completions')) {
        const parsedBody = JSON.parse(opts.body);
        dsPayloads.push(parsedBody);
        callIdx += 1;
        if (callIdx === 1) {
          // Simulate empty content (e.g. truncated length) with no usable JSON yet -> must retry instead of breaking
          return new Response(JSON.stringify({
            choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'Analyzing birth certificate...' } }],
            usage: { prompt_tokens: 1200, completion_tokens: 2048 }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (callIdx === 2) {
          // Simulate JSON landing inside reasoning_content while content is empty -> must salvage JSON cleanly
          return new Response(JSON.stringify({
            choices: [{
              finish_reason: 'stop',
              message: {
                content: '',
                reasoning_content: 'Final extracted fields: {"doc_type":"birth_certificate","birth_reg_no":"19782691234567890","name_bn":"মোছাঃ মনোয়ারা","name_en":"MST. MONOWARA","dob":"10/10/1978","gender":"নারী","father_name_bn":"মমিন মন্ডল","father_name_en":"MOMIN MONDAL","mother_name_bn":"শরিফা খাতুন","mother_name_en":"SHORIFA KHATUN","marital_status_suggestion":"বিবাহিত"}'
              }
            }],
            usage: { prompt_tokens: 1200, completion_tokens: 320 }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    Request,
    Response,
    Headers,
  });
  vm.runInContext(modBody, ctx);

  const ocrReq = new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      aiProvider: 'deepseek',
      deepseekModel: 'deepseek-flash',
      deepseekApiKey: 'sk-test-deepseek-key',
      docType: 'birth_certificate'
    })
  });
  const res = await ctx.__workerExport.fetch(ocrReq, {}, { waitUntil() {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(dsPayloads.length, 2, 'should retry after empty first DeepSeek response instead of breaking');
  assert.deepEqual(dsPayloads[0].thinking, { type: 'disabled' });
  assert.equal(dsPayloads[0].max_tokens, 4096);
  assert.equal(body.data.doc_type, 'birth_certificate');
  assert.equal(body.data.birth_reg_no, '19782691234567890');
  assert.equal(body.data.name_en, 'MST. MONOWARA');
  assert.equal(body.data.father_name_bn, 'মমিন মন্ডল');
});

test('Zero-hallucination OCR invariants & Gemini 3.x/4 compliance hold across all 6 OCR files', async () => {
  const ocrFiles = [
    'cloudflare/worker.js',
    'server/server.js',
    'extension/background.js',
    'bookmarklet/bookmarklet.js',
    'app.js',
  ];

  // 1. Static invariants across all 5 OCR API engines
  for (const rel of ocrFiles) {
    const src = readRepoFile(rel);
    assert.ok(!src.includes('মোছাঃ রহিমা খাতুন'), `${rel} must not contain fake person prompt example "মোছাঃ রহিমা খাতুন"`);
    assert.ok(!src.includes('সুভাষ মন্ডল'), `${rel} must not contain fake person prompt example "সুভাষ মন্ডল"`);
    assert.ok(!src.includes('জাহানারা বেগম'), `${rel} must not contain fake person prompt example "জাহানারা বেগম"`);
    assert.ok(!/generationConfig\s*:\s*\{[^}]*\btemperature\s*:\s*0\b/.test(src), `${rel} must not pass deprecated temperature: 0 to Gemini generationConfig`);
    assert.ok(/required\s*:\s*\[\s*['"]doc_type['"]\s*\]/.test(src), `${rel} OCR_RESPONSE_SCHEMA must only require doc_type so blank fields are not forced`);
  }

  // 2. Transparent PNG white-background fill & preprocessing guards
  for (const rel of ['app.js', 'bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(rel);
    assert.match(src, /fillStyle\s*=\s*['"]#FFFFFF['"]/, `${rel} must fill white canvas background before JPEG drawImage`);
  }
  const appSrc = readRepoFile('app.js');
  assert.ok(!/function smartUpscaleIfNeeded[\s\S]{0,600}enhanceDocumentCanvas\(/.test(appSrc), 'app.js smartUpscaleIfNeeded must not double-enhance before downscaleImage');
  assert.match(readRepoFile('extension/background.js'), /function forwardToServer[\s\S]*\bapiKey\b[\s\S]*\bdeepseekApiKey\b/, 'extension/background.js forwardToServer must forward Gemini apiKey and deepseekApiKey');

  // 3. Runtime behavioral verification on server.js OCR sandbox
  const srv = loadServerOcrSandbox();
  assert.equal(srv.cleanOcrFieldText('unknown'), '');
  assert.equal(srv.cleanOcrFieldText('unreadable'), '');
  assert.equal(srv.cleanOcrFieldText('not visible'), '');
  assert.equal(srv.cleanOcrFieldText('অস্পষ্ট'), '');
  assert.equal(srv.cleanOcrFieldText('পড়া যায়নি'), '');
  assert.equal(srv.cleanOcrFieldText('XXXX'), '');
  assert.equal(srv.cleanOcrFieldText('রহিম উদ্দিন'), 'রহিম উদ্দিন');

  // Dummy, excluded parent NID, 8-digit date, and <10-digit garbage MUST return empty string
  const excl = new srv.Set(['5559876543', '15082015']);
  assert.equal(srv.pickBestDocDigits(['1234567890'], [10, 17, 13], { excludeSet: excl }), '');
  assert.equal(srv.pickBestDocDigits(['0000000000'], [10, 17, 13], { excludeSet: excl }), '');
  assert.equal(srv.pickBestDocDigits(['5559876543'], [10, 17, 13], { excludeSet: excl }), '');
  assert.equal(srv.pickBestDocDigits(['15082015'], [10, 17, 13], { excludeSet: excl }), '');
  assert.equal(srv.pickBestDocDigits(['12345'], [10, 17, 13], { excludeSet: excl }), '');
  assert.equal(srv.pickBestDocDigits(['5551234567'], [10, 17, 13], { excludeSet: excl }), '5551234567');

  // Full printed legal words MOHAMMAD / MOSAMMAT must be preserved verbatim
  assert.equal(srv.normalizeEnglishHonorificPrefix('MOHAMMAD KARIM UDDIN', 'মোঃ করিম উদ্দিন'), 'MOHAMMAD KARIM UDDIN');
  assert.equal(srv.normalizeEnglishHonorificPrefix('MOSAMMAT RAHIMA BEGUM', 'মোছাঃ রহিমা বেগম'), 'MOSAMMAT RAHIMA BEGUM');
  assert.equal(srv.normalizeEnglishHonorificPrefix('MOST RAHIMA', 'মোছাঃ রহিমা'), 'MST. RAHIMA');
  assert.equal(srv.normalizeEnglishHonorificPrefix('MD KARIM', 'মোঃ করিম'), 'MD. KARIM');

  // Future DOB rejected; English month-first accepted
  assert.equal(srv.standardizeDate('15/08/2099'), '');
  assert.equal(srv.standardizeDate('Aug 15, 1990'), '15/08/1990');
  assert.equal(srv.standardizeDate('August 15, 1990'), '15/08/1990');

  // Fast first OCR: clean classic NID without printed gender must NOT trigger extra completion or escalation calls
  const cleanClassicNid = {
    doc_type: 'nid',
    detected_language: 'bilingual',
    nid_number: '5551234567',
    doc_number: '5551234567',
    name_bn: 'মোঃ করিম উদ্দিন',
    name_en: 'MD. KARIM UDDIN',
    father_name_bn: 'আব্দুল জব্বার',
    father_name_en: 'ABDUL JABBAR',
    mother_name_bn: 'আয়েশা বেগম',
    mother_name_en: 'AYESHA BEGUM',
    dob: '12/05/1988',
    gender: '',
    confidence: 0.96,
  };
  assert.equal(srv.needsIntelligentCompletion(cleanClassicNid), false, 'clean bilingual NID without printed gender must not trigger extra LLM completion');
  assert.equal(srv.needsAccurateEscalation(cleanClassicNid, 'nid'), false, 'clean classic NID without printed gender must not trigger 2nd Vision escalation');

  // Text-only bilingual completion MUST NOT accept hallucinated blank fields (parent, dob, gender, marital_status, relation)
  const partialScan = {
    doc_type: 'nid',
    name_bn: 'রহিম উদ্দিন',
    name_en: '',
    father_name_bn: '',
    father_name_en: '',
    mother_name_bn: '',
    mother_name_en: '',
    dob: '',
    gender: '',
    marital_status_suggestion: '',
    relation_suggestion: '',
  };
  const completedScan = srv.applyBilingualCompletionResult(partialScan, {
    name_en: 'RAHIM UDDIN',
    father_name_bn: 'কাল্পনিক পিতা',
    father_name_en: 'IMAGINARY FATHER',
    mother_name_bn: 'কাল্পনিক মাতা',
    dob: '01/01/1980',
    gender: 'পুরুষ',
    marital_status_suggestion: 'বিবাহিত',
    relation_suggestion: 'স্বামী',
  });
  assert.equal(completedScan.name_en, 'RAHIM UDDIN', 'valid transliteration for existing source name must apply');
  assert.equal(completedScan.father_name_bn, '', 'hallucinated father_name_bn must be rejected');
  assert.equal(completedScan.father_name_en, '', 'hallucinated father_name_en must be rejected');
  assert.equal(completedScan.mother_name_bn, '', 'hallucinated mother_name_bn must be rejected');
  assert.equal(completedScan.dob, '', 'hallucinated dob must be rejected');
  assert.equal(completedScan.gender, '', 'hallucinated gender must be rejected');
  assert.equal(completedScan.marital_status_suggestion, '', 'hallucinated marital_status_suggestion must be rejected');
  assert.equal(completedScan.relation_suggestion, '', 'hallucinated relation_suggestion must be rejected');

  // validateAndNormalizeOcrData must NOT fabricate marital_status or religion when omitted
  const validated = srv.validateAndNormalizeOcrData({
    doc_type: 'nid',
    nid_number: '5551234567',
    name_bn: 'রহিম উদ্দিন',
    name_en: 'RAHIM UDDIN',
    dob: '10/10/2012',
    father_name_bn: 'unknown',
    mother_name_bn: 'unreadable',
  }, 'nid');
  assert.equal(validated.father_name_bn, '', 'placeholder "unknown" must become empty string, not Bengali transliteration');
  assert.equal(validated.mother_name_bn, '', 'placeholder "unreadable" must become empty string');
  assert.equal(validated.marital_status, '', 'marital_status must remain empty when not provided or printed');
  assert.equal(validated.religion, '', 'religion must remain empty when not provided');

  // 4. Cloudflare worker /api/ocr-nid rejects empty/corrupt base64 with HTTP 400 and never hallucinates on clean mock
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'var __workerExport = {');
  const wCtx = createSandbox({
    fetch: async () => new Response('{}', { status: 200 }),
    Request,
    Response,
    Headers,
  });
  vm.runInContext(modBody, wCtx);
  const badReq = new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageBase64: 'not-valid!!!', apiKey: 'AIza-test' }),
  });
  const badRes = await wCtx.__workerExport.fetch(badReq, {}, { waitUntil() {} });
  assert.equal(badRes.status, 400, 'corrupt base64 image must return HTTP 400');

  // 5. app.js runDirectWebBrowserOcrFallback rejects dummy NID & placeholders, attaches ocr_warnings, and omits temperature:0
  const appCode = extractDeclCode(appSrc, [
    'normalizeDigits', 'DEFAULT_GEMINI_MODEL', 'normalizeDirectWebPrefix',
    'standardizeWebDate', 'runDirectWebBrowserOcrFallback',
  ], 'script');
  let capturedGeminiBody = null;
  const appCtx = createSandbox({
    fetch: async (_url, init = {}) => {
      capturedGeminiBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            doc_type: 'nid',
            nid_number: '1234567890',
            name_bn: 'মোঃ করিম উদ্দিন',
            name_en: 'MOHAMMAD KARIM UDDIN',
            father_name_bn: 'unreadable',
            dob: '15/08/2099',
          }) }] } }],
        }),
      };
    },
  });
  vm.runInContext(appCode, appCtx, { filename: 'app.js' });
  const appOut = await appCtx.runDirectWebBrowserOcrFallback({
    imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    apiKey: 'AIza-web-test',
  });
  assert.equal(capturedGeminiBody.generationConfig.temperature, undefined, 'app.js Gemini payload must omit deprecated temperature: 0');
  assert.deepEqual(capturedGeminiBody.generationConfig.response_schema.required, ['doc_type']);
  assert.equal(appOut.data.nid_number, '', 'app.js must reject dummy NID 1234567890');
  assert.equal(appOut.data.name_en, 'MOHAMMAD KARIM UDDIN', 'app.js must preserve printed MOHAMMAD verbatim');
  assert.equal(appOut.data.father_name_bn, '', 'app.js must strip placeholder "unreadable"');
  assert.equal(appOut.data.dob, '', 'app.js must reject future DOB 15/08/2099');
  assert.equal(appOut.data.marital_status, '', 'app.js must not fabricate marital_status when omitted');
  assert.equal(appOut.data.religion, '', 'app.js must not fabricate religion when omitted');
  assert.ok(Array.isArray(appOut.data.ocr_warnings) && appOut.data.ocr_warnings.length >= 2, 'app.js must attach ocr_warnings');
});

test('Map system & GPS tracking audit fixes: ghost prevention, pagination, lossless merge, live sync, offline queue & portal GPS safety', async () => {
  const appSrc = readRepoFile('app.js');
  const htmlSrc = readRepoFile('index.html');
  const cssSrc = readRepoFile('style.css');
  const rulesSrc = readRepoFile('firestore.rules');
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const serverSrc = readRepoFile('server/server.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');

  // 1. Static invariants: currentDocument.exists=true on timer PATCHes, @keyframes ping, live track button, Esri fallback, Firestore rules bounds
  assert.match(workerSrc, /HOUSES_BASE\}\/\$\{encodeURIComponent\(targetId\)\}\?\$\{docMask\}&currentDocument\.exists=true/, 'worker.js must use currentDocument.exists=true on surveyed_houses timer PATCH');
  assert.match(serverSrc, /FIRESTORE_HOUSES_BASE\}\/\$\{encodeURIComponent\(targetId\)\}\?\$\{docMask\}&currentDocument\.exists=true/, 'server.js must use currentDocument.exists=true on surveyed_houses timer PATCH');
  assert.match(appSrc, /family_cards\/\$\{encodeURIComponent\(targetId\)\}\?\$\{docMask\}&currentDocument\.exists=true/, 'app.js must use currentDocument.exists=true on family_cards timer PATCH');
  assert.match(bmSrc, /family_cards\/\$\{encodeURIComponent\(targetId\)\}\?\$\{docMask\}&currentDocument\.exists=true/, 'bookmarklet.js must use currentDocument.exists=true on family_cards timer PATCH');
  assert.match(extSrc, /family_cards\/\$\{encodeURIComponent\(targetId\)\}\?\$\{docMask\}&currentDocument\.exists=true/, 'content.js must use currentDocument.exists=true on family_cards timer PATCH');

  assert.match(cssSrc, /@keyframes\s+ping\s*\{/, 'style.css must define @keyframes ping for pulsing GPS marker');
  assert.match(htmlSrc, /id="btnLiveGpsTrack"/, 'index.html must include live GPS tracking toggle button');
  assert.match(htmlSrc, /id="houseSortSelect"/, 'index.html must include house sort selector');
  assert.match(htmlSrc, /data-filter="no_gps"/, 'index.html must include no_gps filter chip');
  assert.match(appSrc, /server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery/, 'app.js satellite layer must include Esri World Imagery tileerror fallback');
  assert.match(appSrc, /socket\.on\(['"]survey-timer-saved['"]/, 'app.js must listen for Socket.io survey-timer-saved');
  assert.match(rulesSrc, /function\s+hasValidHouseCoords\(\)/, 'firestore.rules must validate house coordinate bounds');
  assert.match(rulesSrc, /function\s+hasHouseIdentity\(\)/, 'firestore.rules must require house identity on create to block ghost stubs');

  // 2. Runtime verification on app.js map parsing, ghost filtering, lossless merge, pagination, Plus Code & distance
  const mapCode = extractDeclCode(appSrc, [
    'toBnDigits', 'escapeHtml', 'TAG_CONFIG', 'isValidLatLng', 'calculateDistanceMeters',
    'formatDistanceBn', 'encodePlusCode', 'isGhostTimerOnlyDoc', 'parseFirestoreDoc',
    'mergeHouseIntoMap', 'fetchFirestoreCollectionAll', 'fetchAllSurveyHouses',
  ], 'script');

  const housesMap = new Map();
  let renderCalled = 0;
  let pageCalls = 0;
  const mapCtx = createSandbox({
    surveyHousesMap: housesMap,
    FIRESTORE_HOUSES_BASE: 'https://fs.test/surveyed_houses',
    FIRESTORE_CARDS_BASE: 'https://fs.test/family_cards',
    PENDING_HOUSES_STORAGE_KEY: 'fc_pending_survey_houses_v1',
    navigator: { onLine: true },
    loadPendingOfflineHouses: () => [],
    flushPendingSurveyHouses: async () => 0,
    renderMapHouses: () => { renderCalled++; },
    fetch: async (url) => {
      const u = String(url);
      pageCalls++;
      if (u.includes('/surveyed_houses') && !u.includes('pageToken=')) {
        return {
          ok: true,
          json: async () => ({
            documents: [
              // Ghost timer-only stub (must be filtered out!)
              {
                name: 'projects/p/databases/(default)/documents/surveyed_houses/ghost_1',
                fields: {
                  survey_session_id: { stringValue: 'srv_1' },
                  survey_duration_sec: { integerValue: '45' },
                  survey_timer_status: { stringValue: 'ended' },
                },
              },
              // Real house with village, notes, plus_code, coords
              {
                name: 'projects/p/databases/(default)/documents/surveyed_houses/5551234567',
                fields: {
                  lady_name: { stringValue: 'মোছাঃ রহিমা' },
                  village: { stringValue: 'ভবানীপুর' },
                  notes: { stringValue: 'সিম বায়োমেট্রিক বাকি' },
                  mobile_number: { stringValue: '01711000000' },
                  lat: { doubleValue: 23.757 },
                  lng: { doubleValue: 89.644 },
                  plus_code: { stringValue: '7MMFQJ4V+RJ' },
                  issues: { arrayValue: { values: [{ stringValue: 'sim_not_own_nid' }] } },
                },
              },
            ],
            nextPageToken: 'pg2',
          }),
        };
      }
      if (u.includes('/surveyed_houses') && u.includes('pageToken=pg2')) {
        return {
          ok: true,
          json: async () => ({
            documents: [{
              name: 'projects/p/databases/(default)/documents/surveyed_houses/house_pg2',
              fields: {
                lady_name: { stringValue: 'সালমা খাতুন' },
                lat: { doubleValue: 23.758 },
                lng: { doubleValue: 89.645 },
              },
            }],
          }),
        };
      }
      if (u.includes('/family_cards')) {
        return {
          ok: true,
          json: async () => ({
            documents: [{
              name: 'projects/p/databases/(default)/documents/family_cards/5551234567',
              fields: {
                name_bn: { stringValue: 'মোছাঃ রহিমা' },
                summary_readiness_pct: { integerValue: '95' },
              },
            }],
          }),
        };
      }
      return { ok: true, json: async () => ({ documents: [] }) };
    },
  });
  vm.runInContext(mapCode, mapCtx, { filename: 'app.js' });

  // Plus Code boundary safety & accuracy
  assert.equal(mapCtx.encodePlusCode(23.757, 89.644), '7MMFQJ4V+RJ');
  assert.equal(mapCtx.encodePlusCode(90, 180).length, 11, 'Extreme pole/antimeridian Plus Code must remain valid 11-char code');
  assert.ok(mapCtx.calculateDistanceMeters(23.757, 89.644, 23.758, 89.644) > 90);
  assert.ok(mapCtx.calculateDistanceMeters(23.757, 89.644, 23.758, 89.644) < 130);

  // Paginated fetch filters ghost stub, loads page 2, maps plus_code -> plusCode, and preserves village/notes/coords on merge
  await mapCtx.fetchAllSurveyHouses();
  assert.equal(housesMap.has('ghost_1'), false, 'Ghost timer-only stub must be filtered out');
  assert.equal(housesMap.has('house_pg2'), true, 'Page 2 house via nextPageToken must be loaded');
  const mergedHouse = housesMap.get('5551234567');
  assert.ok(mergedHouse, 'Merged house 5551234567 must exist');
  assert.equal(mergedHouse.village, 'ভবানীপুর', 'family_cards merge must preserve village from surveyed_houses');
  assert.equal(mergedHouse.notes, 'সিম বায়োমেট্রিক বাকি', 'family_cards merge must preserve notes from surveyed_houses');
  assert.equal(mergedHouse.plusCode, '7MMFQJ4V+RJ', 'snake_case plus_code must map to plusCode');
  assert.equal(mergedHouse.lat, 23.757);
  assert.equal(mergedHouse.survey_status, 'COMPLETED', '95% readiness family_cards record must mark house COMPLETED');
  assert.ok(renderCalled >= 1 && pageCalls >= 3);

  // 3. Real-time room message handler applies survey_house_saved into surveyHousesMap
  const roomCode = extractDeclCode(appSrc, ['handleIncomingRoomMessage'], 'script');
  let mapSyncedHouse = null;
  let toastText = '';
  const roomCtx = createSandbox({
    lastClearedAtMs: 0,
    roomMsgMap: new Map(),
    MY_CLIENT_ID: 'me_1',
    activeWebSurveyTimer: null,
    elChatUnreadBadge: null,
    renderRoomChat: () => {},
    renderMapHouses: () => {},
    mergeHouseIntoMap: (h) => { mapSyncedHouse = h; },
    showMapToast: (t) => { toastText = t; },
  });
  vm.runInContext(roomCode, roomCtx, { filename: 'app.js' });
  roomCtx.handleIncomingRoomMessage({
    id: 'm_house_1',
    type: 'survey_house_saved',
    senderId: 'tablet_2',
    ts: Date.now(),
    payload: { docId: 'house_live_1', ladyName: 'আয়েশা বেগম', lat: 23.76, lng: 89.65, plus_code: '7MMFQJ6W+22' },
  });
  assert.equal(mapSyncedHouse?.docId, 'house_live_1', 'handleIncomingRoomMessage must sync survey_house_saved into map');
  assert.match(toastText, /আয়েশা বেগম/);

  // 4. Portal & Extension GPS capture rejects stale coordinates and retries after failure
  for (const [label, src] of [['bookmarklet.js', bmSrc], ['content.js', extSrc]]) {
    const gpsCode = extractDeclCode(src, [
      'lastCapturedHouseGps', 'hasGeoCapturedForFid', 'geoCaptureInFlightFid',
      'encodePlusCode', 'isFreshPortalGps', 'acquirePortalGpsLocation', 'autoCaptureHouseLocationOnStep2',
    ], 'script');
    let geoShouldFail = true;
    const patchUrls = [];
    const gCtx = createSandbox({
      normalizeDigits: (s) => String(s || ''),
      document: { getElementById: () => null },
      fetch: async (u) => { patchUrls.push(String(u)); return { ok: true }; },
      navigator: {
        geolocation: {
          watchPosition: (ok, err) => {
            if (geoShouldFail) {
              setTimeout(() => err({ code: 3, message: 'timeout' }), 5);
            } else {
              setTimeout(() => ok({ coords: { latitude: 23.7571, longitude: 89.6441, accuracy: 8 } }), 5);
            }
            return 1;
          },
          clearWatch: () => {},
        },
      },
    });
    vm.runInContext(gpsCode, gCtx, { filename: label });

    // Pre-seed stale GPS (10 minutes old) -> must NOT be reused on timeout!
    gCtx.lastCapturedHouseGps = { lat: 23.1, lng: 89.1, accuracy: 10, timestamp: Date.now() - 600000 };
    await gCtx.autoCaptureHouseLocationOnStep2('fid_retry_1', 'রহিমা');
    assert.equal(patchUrls.length, 0, `${label}: must NOT write stale GPS from 10 min ago on timeout`);
    assert.equal(gCtx.hasGeoCapturedForFid, '', `${label}: must NOT lock hasGeoCapturedForFid when GPS capture failed`);

    // Retry once GPS recovers -> must capture & lock!
    geoShouldFail = false;
    await gCtx.autoCaptureHouseLocationOnStep2('fid_retry_1', 'রহিমা');
    assert.equal(gCtx.hasGeoCapturedForFid, 'fid_retry_1', `${label}: must lock hasGeoCapturedForFid after valid GPS capture`);
    assert.ok(patchUrls.some(u => u.includes('/family_cards/fid_retry_1?')), `${label}: must PATCH family_cards with GPS`);
    assert.ok(patchUrls.some(u => u.includes('/surveyed_houses/fid_retry_1?') && u.includes('currentDocument.exists=true')), `${label}: must PATCH surveyed_houses only if exists`);
  }
});

test('Bilingual preserve-existing rules, missing-only API completion & Bangla juktoborno accuracy across all modules', async () => {
  // 1. Bangla character, NFC-decomposed nukta (ড়/ঢ়/য়), digits (০-৯), and juktoborno (যুক্তবর্ণ) accuracy across ALL 5 codebases
  const translitFiles = [
    ['cloudflare/worker.js', 'module'],
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
    ['extension/content.js', 'script'],
  ];

  const juktoCases = [
    ['প\u09BEড\u09BC\u09BE', 'PARA'],           // NFC decomposed ড় (ড + \u09BC)
    ['আষ\u09BEঢ\u09BC', 'ASHARH'],               // NFC decomposed ঢ় (ঢ + \u09BC)
    ['ন\u09BEর\u09BEয\u09BCণ', 'NARAYAN'],       // NFC decomposed য় (য + \u09BC)
    ['০৫', '05'],                                 // Bangla digits only
    ['ওয়ার্ড-০৫', 'OYARD-05'],                    // Mixed Bangla word + Bangla digits
    ['লক্ষ্মী', 'LAKSHMI'],                       // 3-consonant jukto ক্ষ্ম
    ['স্ত্রী', 'STRI'],                           // 3-consonant jukto স্ত্র
    ['নরেন্দ্র', 'NARENDRA'],                    // 3-consonant jukto ন্দ্র
    ['মঞ্জুর', 'MANJUR'],                         // জুক্ট ঞ্জ
    ['সঞ্জয়', 'SANJAY'],                          // ঞ্জ + য়
    ['আহ্মদ', 'AHMAD'],                           // হ্ম
    ['ব্রহ্মপুত্র', 'BRAHMAPUTRA'],               // ব্র + হ্ম + ত্র
    ['শ্রীমতী', 'SRIMOTI'],                       // BN_NAME_WORD_MAP honorific
    ['শ্রেষ্ঠ', 'SHRESHTHA'],                     // শ্র + ষ্ঠ juktobornos
    ['শ্রাবণ', 'SHRABAN'],                        // শ্র juktoborno (algorithmic)
    ['কৃষ্ণ', 'KRISHNA'],                         // ষ্ণ
    ['মুক্তা', 'MUKTA'],                          // ক্ত
    ['জ্ঞান', 'GYAN'],                            // জ্ঞ
    ['ক্ষমা', 'KHAMA'],                           // ক্ষ (initial)
    ['রক্ষা', 'RAKSHA'],                          // ক্ষ (medial)
    ['পঞ্চগড়', 'PANCHAGAR'],                      // ঞ্চ + ড়
    ['চট্টগ্রাম', 'CHATTAGRAM'],                  // ট্ট + গ্র
    ['সন্ধ্যা', 'SANDHYA'],                       // ন্ধ + য-ফলা
    ['জান্নাত', 'JANNAT'],                        // ন্ন
    ['উত্তম', 'UTTAM'],                           // ত্ত
    ['স্বপন', 'SWAPAN'],                          // স্ব (existing invariant)
    ['প্রধান', 'PRADHAN'],                        // প্র (existing invariant)
  ];

  for (const [rel, sourceType] of translitFiles) {
    const src = readRepoFile(rel);
    const code = extractDeclCode(src, [
      'normalizeDigits', 'hasBengaliScript', 'BN_NAME_WORD_MAP', 'transliterateBnWordToEn',
    ], sourceType);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    for (const [bnInput, expectedEn] of juktoCases) {
      assert.equal(
        ctx.transliterateBnWordToEn(bnInput),
        expectedEn,
        `${rel}: transliterateBnWordToEn(${JSON.stringify(bnInput)}) expected ${expectedEn}`,
      );
    }
  }

  // 2. Missing-only bilingual prompt & preserve-existing enforcement across server.js, background.js, bookmarklet.js
  const classicNidPartial = {
    doc_type: 'nid',
    detected_language: 'bilingual',
    name_bn: 'মোঃ করিম উদ্দিন',
    name_en: 'MOHAMMAD KARIM UDDIN',
    father_name_bn: 'আব্দুল জব্বার',
    father_name_en: '',
    mother_name_bn: 'মঞ্জুয়ারা খাতুন',
    mother_name_en: '',
    spouse_name_bn: '',
    spouse_name_en: '',
  };
  const englishOnlyDoc = {
    doc_type: 'birth_certificate',
    detected_language: 'en_only',
    name_bn: '',
    name_en: 'SANJOY KUMAR',
    father_name_bn: '',
    father_name_en: '',
    mother_name_bn: '',
    mother_name_en: '',
    spouse_name_bn: '',
    spouse_name_en: '',
  };
  const fullyBilingualDoc = {
    doc_type: 'birth_certificate',
    detected_language: 'bilingual',
    name_bn: 'আকাশ দাস',
    name_en: 'AKASH DAS',
    father_name_bn: 'স্বপন দাস',
    father_name_en: 'SWAPAN DAS',
    mother_name_bn: 'মুক্তা রানী',
    mother_name_en: 'MUKTA RANI',
    spouse_name_bn: '',
    spouse_name_en: '',
  };

  for (const [rel, sourceType] of [
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
  ]) {
    const src = readRepoFile(rel);
    const code = extractDeclCode(src, [
      'normalizeDigits', 'hasBengaliScript', 'cleanOcrFieldText', 'needsIntelligentCompletion',
      'buildBilingualCompletionPrompt', 'applyBilingualCompletionResult', 'buildGeminiPrompt',
    ], sourceType);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });

    // Vision prompt must explicitly state preserve-existing & juktoborno rules
    const visionPrompt = ctx.buildGeminiPrompt('auto');
    assert.match(visionPrompt, /PRESERVE EXISTING VALUES/i, `${rel}: Vision prompt must include PRESERVE EXISTING VALUES`);
    assert.match(visionPrompt, /যুক্তবর্ণ/, `${rel}: Vision prompt must explicitly include জুক্টবর্ণ (যুক্তবর্ণ)`);

    // Classic NID: applicant already bilingual -> MUST NOT be sent in completion prompt!
    assert.equal(ctx.needsIntelligentCompletion(classicNidPartial), true, `${rel}: classic NID with Bangla-only parents needs completion`);
    const nidPrompt = ctx.buildBilingualCompletionPrompt(classicNidPartial);
    assert.ok(!nidPrompt.includes('MOHAMMAD KARIM UDDIN'), `${rel}: already-bilingual name_en must NOT be sent to completion API`);
    assert.ok(!nidPrompt.includes('"name_bn"'), `${rel}: already-bilingual name_bn must NOT be sent to completion API`);
    assert.ok(nidPrompt.includes('"father_name_bn":"আব্দুল জব্বার"'), `${rel}: Bangla-only father_name_bn must be sent`);
    assert.ok(nidPrompt.includes('"mother_name_bn":"মঞ্জুয়ারা খাতুন"'), `${rel}: Bangla-only mother_name_bn must be sent`);
    assert.ok(nidPrompt.includes('father_name_en, mother_name_en'), `${rel}: must request ONLY missing target keys`);

    // Even if AI attempts to overwrite existing printed MOHAMMAD KARIM UDDIN, applyBilingualCompletionResult must preserve it!
    const mergedNid = ctx.applyBilingualCompletionResult(classicNidPartial, {
      name_en: 'MD. KARIM UDDIN',
      name_bn: 'মোঃ করিম উদ্দীন',
      father_name_en: 'ABDUL JABBAR',
      mother_name_en: 'MANJUARA KHATUN',
      spouse_name_en: 'IMAGINARY SPOUSE',
    }, null, 'gemini');
    assert.equal(mergedNid.name_en, 'MOHAMMAD KARIM UDDIN', `${rel}: printed name_en must NEVER be overwritten`);
    assert.equal(mergedNid.name_bn, 'মোঃ করিম উদ্দিন', `${rel}: printed name_bn must NEVER be overwritten`);
    assert.equal(mergedNid.father_name_en, 'ABDUL JABBAR', `${rel}: missing father_name_en must be populated`);
    assert.equal(mergedNid.mother_name_en, 'MANJUARA KHATUN', `${rel}: missing mother_name_en must be populated`);
    assert.equal(mergedNid.spouse_name_en, '', `${rel}: empty spouse pair must stay empty`);

    // English-only doc: requests ONLY name_bn and preserves name_en untouched
    assert.equal(ctx.needsIntelligentCompletion(englishOnlyDoc), true, `${rel}: English-only doc needs missing Bangla`);
    const enPrompt = ctx.buildBilingualCompletionPrompt(englishOnlyDoc);
    assert.ok(enPrompt.includes('"name_en":"SANJOY KUMAR"'), `${rel}: English-only name_en must be source`);
    assert.ok(enPrompt.includes('ONLY these keys: name_bn'), `${rel}: must request ONLY name_bn`);
    const mergedEn = ctx.applyBilingualCompletionResult(englishOnlyDoc, {
      name_en: 'OVERWRITTEN NAME',
      name_bn: 'সঞ্জয় কুমার',
    }, null, 'gemini');
    assert.equal(mergedEn.name_en, 'SANJOY KUMAR', `${rel}: existing English name_en must stay untouched`);
    assert.equal(mergedEn.name_bn, 'সঞ্জয় কুমার', `${rel}: missing name_bn must be populated`);

    // Fully bilingual doc: needsIntelligentCompletion=false and prompt=''
    assert.equal(ctx.needsIntelligentCompletion(fullyBilingualDoc), false, `${rel}: fully bilingual doc must NOT trigger completion API`);
    assert.equal(ctx.buildBilingualCompletionPrompt(fullyBilingualDoc), '', `${rel}: fully bilingual doc must produce empty completion prompt`);
  }

  // 3. End-to-end Cloudflare Worker /api/ocr-nid test: classic NID calls completion ONLY for parents; fully bilingual BRC makes ZERO completion calls
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'var __workerExport = {');
  const workerFetchLog = [];
  let workerScenario = 'nid_missing_parents';
  const wCtx = createSandbox({
    fetch: async (url, init = {}) => {
      const u = String(url);
      if (u.includes('firestore.googleapis.com')) {
        return new Response('{}', { status: 200 });
      }
      const parsedBody = init.body ? JSON.parse(init.body) : {};
      workerFetchLog.push({ url: u, body: parsedBody });
      if (workerFetchLog.length === 1) {
        const visionPayload = workerScenario === 'nid_missing_parents'
          ? {
            doc_type: 'nid',
            detected_language: 'bilingual',
            nid_number: '5551234567',
            doc_number: '5551234567',
            name_bn: 'মোঃ করিম উদ্দিন',
            name_en: 'MOHAMMAD KARIM UDDIN',
            father_name_bn: 'আব্দুল জব্বার',
            father_name_en: '',
            mother_name_bn: 'মঞ্জুয়ারা খাতুন',
            mother_name_en: '',
            dob: '12/05/1988',
            confidence: 'high',
          }
          : {
            doc_type: 'birth_certificate',
            detected_language: 'bilingual',
            birth_reg_no: '19952691234567890',
            doc_number: '19952691234567890',
            name_bn: 'আকাশ দাস',
            name_en: 'AKASH DAS',
            father_name_bn: 'স্বপন দাস',
            father_name_en: 'SWAPAN DAS',
            mother_name_bn: 'মুক্তা রানী',
            mother_name_en: 'MUKTA RANI',
            dob: '10/04/1995',
            gender: 'পুরুষ',
            confidence: 'high',
          };
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(visionPayload) }] } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      // 2nd call: missing-only completion (intentionally tries to overwrite name_en to verify preservation!)
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          name_en: 'MD. KARIM UDDIN',
          father_name_en: 'ABDUL JABBAR',
          mother_name_en: 'MANJUARA KHATUN',
        }) }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    Request,
    Response,
    Headers,
  });
  vm.runInContext(modBody, wCtx);

  // Scenario A: Classic NID (bilingual applicant + Bangla-only parents)
  const nidReq = new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      apiKey: 'AIza-worker-test',
      aiProvider: 'gemini_lite',
      docType: 'nid',
    }),
  });
  const nidRes = await wCtx.__workerExport.fetch(nidReq, {}, { waitUntil() {} });
  const nidJson = await nidRes.json();
  assert.equal(nidJson.success, true);
  assert.equal(workerFetchLog.length, 2, 'Worker must make 1 Vision call + 1 missing-only completion call');
  const workerCompPrompt = workerFetchLog[1].body.contents[0].parts[0].text;
  assert.ok(!workerCompPrompt.includes('MOHAMMAD KARIM UDDIN'), 'Worker completion prompt must NOT include already-bilingual name_en');
  assert.ok(!workerCompPrompt.includes('"name_bn"'), 'Worker completion prompt must NOT include already-bilingual name_bn');
  assert.ok(workerCompPrompt.includes('"father_name_bn":"আব্দুল জব্বার"'));
  assert.ok(workerCompPrompt.includes('"mother_name_bn":"মঞ্জুয়ারা খাতুন"'));
  assert.equal(nidJson.data.name_en, 'MOHAMMAD KARIM UDDIN', 'Worker must preserve printed applicant name_en verbatim');
  assert.equal(nidJson.data.father_name_en, 'ABDUL JABBAR', 'Worker must fill missing father_name_en');
  assert.equal(nidJson.data.mother_name_en, 'MANJUARA KHATUN', 'Worker must fill missing mother_name_en');

  // Scenario B: Fully bilingual BRC -> ZERO completion calls!
  workerFetchLog.length = 0;
  workerScenario = 'fully_bilingual_brc';
  const brcReq = new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      apiKey: 'AIza-worker-test',
      aiProvider: 'gemini_lite',
      docType: 'birth_certificate',
    }),
  });
  const brcRes = await wCtx.__workerExport.fetch(brcReq, {}, { waitUntil() {} });
  const brcJson = await brcRes.json();
  assert.equal(brcJson.success, true);
  assert.equal(workerFetchLog.length, 1, 'Fully bilingual BRC must make ZERO extra completion API calls');
  assert.equal(brcJson.data.name_en, 'AKASH DAS');

  // 4. End-to-end app.js runDirectWebBrowserOcrFallback missing-only bilingual completion test
  const appSrc = readRepoFile('app.js');
  const appCode = extractDeclCode(appSrc, [
    'normalizeDigits', 'DEFAULT_GEMINI_MODEL', 'normalizeDirectWebPrefix',
    'standardizeWebDate', 'runDirectWebBrowserOcrFallback',
  ], 'script');
  const appCalls = [];
  const appCtx = createSandbox({
    fetch: async (_url, init = {}) => {
      const body = JSON.parse(init.body);
      appCalls.push(body);
      if (appCalls.length === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
              doc_type: 'nid',
              nid_number: '5551234567',
              name_bn: 'মোঃ করিম উদ্দিন',
              name_en: 'MOHAMMAD KARIM UDDIN',
              father_name_bn: 'আব্দুল জব্বার',
              father_name_en: '',
              mother_name_bn: 'মঞ্জুয়ারা খাতুন',
              mother_name_en: '',
              dob: '12/05/1988',
            }) }] } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            name_en: 'MD. KARIM UDDIN',
            father_name_en: 'ABDUL JABBAR',
            mother_name_en: 'MANJUARA KHATUN',
          }) }] } }],
        }),
      };
    },
  });
  vm.runInContext(appCode, appCtx, { filename: 'app.js' });
  const webOut = await appCtx.runDirectWebBrowserOcrFallback({
    imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    apiKey: 'AIza-web-test',
  });
  assert.equal(appCalls.length, 2, 'app.js must run 1 Vision OCR + 1 missing-only completion call for Bangla-only parents');
  const appCompPrompt = appCalls[1].contents[0].parts[0].text;
  assert.ok(!appCompPrompt.includes('MOHAMMAD KARIM UDDIN'), 'app.js completion prompt must NOT send already-bilingual name_en');
  assert.ok(!appCompPrompt.includes('"name_bn"'), 'app.js completion prompt must NOT send already-bilingual name_bn');
  assert.equal(webOut.data.name_en, 'MOHAMMAD KARIM UDDIN', 'app.js must preserve printed MOHAMMAD KARIM UDDIN verbatim');
  assert.equal(webOut.data.father_name_en, 'ABDUL JABBAR', 'app.js must fill missing father_name_en');
  assert.equal(webOut.data.mother_name_en, 'MANJUARA KHATUN', 'app.js must fill missing mother_name_en');
});

test('Deterministic Bangla Unicode repair, strict digit isolation, field_sources provenance & needs_review across all modules', async () => {
  // 1. Unicode NFC repair: decomposed nukta (ড়/ঢ়/য়), split two-part vowel signs (ে+া->ো, ে+ৗ->ৌ), and reversed pre-base signs (ি, ে, ৈ)
  const repairCases = [
    ['ব্রাহ্মণবাড\u09BC\u09BFয\u09BCা', 'ব্রাহ্মণবাড়িয়া'],
    ['আষ\u09BEঢ\u09BC', 'আষাঢ়'],
    ['ক\u09C7\u09BEল', 'কোল'],
    ['চ\u09C7\u09D7ধুরী', 'চৌধুরী'],
    ['\u09C7ম\u09BEঃ', 'মোঃ'],
    ['\u09C7ম\u09BEছ\u09BEঃ', 'মোছাঃ'],
    ['\u09C7ক\u09D7শিক', 'কৌশিক'],
    ['\u09BFপ্রয়\u09BE', 'প্রিয়া'],
    ['\u09C8সয়দ', 'সৈয়দ'],
    ['\u09C7বগম', 'বেগম'],
    ['আ\u09C7য়শ\u09BE', 'আয়েশা'],
    ['র\u09BE\u09BFহ', 'রাহি'],
    // Zero false positives on already-valid logical Unicode
    ['মোছাঃ মঞ্জুয়ারা খাতুন', 'মোছাঃ মঞ্জুয়ারা খাতুন'],
    ['সৈয়দ ব্রাহ্মণবাড়িয়া', 'সৈয়দ ব্রাহ্মণবাড়িয়া'],
    ['রেহানা বেগম', 'রেহানা বেগম'],
    ['ময়মনসিংহ উত্তর', 'ময়মনসিংহ উত্তর'],
  ];

  for (const [rel, sourceType] of [
    ['cloudflare/worker.js', 'module'],
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
  ]) {
    const src = readRepoFile(rel);
    const code = extractDeclCode(src, ['cleanOcrFieldText', 'normalizeDigits', 'hasBengaliScript', 'BN_NAME_WORD_MAP', 'transliterateBnWordToEn'], sourceType);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    for (const [broken, expected] of repairCases) {
      assert.equal(ctx.cleanOcrFieldText(broken), expected, `${rel}: cleanOcrFieldText(${JSON.stringify(broken)}) -> ${expected}`);
    }
    // Bangladeshi transliteration standards (never literal meaning translation)
    assert.equal(ctx.transliterateBnWordToEn('সাগর'), 'SAGAR', `${rel}: সাগর -> SAGAR`);
    assert.equal(ctx.transliterateBnWordToEn('লেট'), 'LATE', `${rel}: লেট -> LATE`);
    assert.equal(ctx.transliterateBnWordToEn('মৃত'), 'LATE', `${rel}: মৃত -> LATE`);
    assert.equal(ctx.transliterateBnWordToEn('গঞ্জ'), 'GANJ', `${rel}: গঞ্জ -> GANJ`);
    assert.equal(ctx.transliterateBnWordToEn('পুর'), 'PUR', `${rel}: পুর -> PUR`);
    assert.equal(ctx.transliterateBnWordToEn('বাজার'), 'BAZAR', `${rel}: বাজার -> BAZAR`);
    assert.equal(ctx.transliterateBnWordToEn('ব্রাহ্মণবাড়িয়া'), 'BRAHMANBARIA', `${rel}: ব্রাহ্মণবাড়িয়া -> BRAHMANBARIA`);
    assert.equal(ctx.transliterateBnWordToEn('ময়মনসিংহ'), 'MYMENSINGH', `${rel}: ময়মনসিংহ -> MYMENSINGH`);
    assert.equal(ctx.transliterateBnWordToEn('উত্তর'), 'UTTAR', `${rel}: উত্তর -> UTTAR`);
  }

  // 2. Provenance tracking (bn_source / en_source: 'ocr' vs 'generated'), strict digit isolation, and needs_review on server.js
  const srv = loadServerOcrSandbox();
  const nidWithMixedDigitsAndBrokenBn = {
    doc_type: 'nid',
    nid_number: '৫৫৫১২৩৪৫৬৭',
    name_bn: '\u09C7ম\u09BEঃ সাগর ওয়ার্ড 05',
    name_en: 'MD. SAGAR WARD ০৫',
    father_name_bn: 'আব্দুল রহমান',
    father_name_en: '',
    mother_name_bn: 'রেহানা বেগম',
    mother_name_en: '',
    spouse_name_bn: '',
    spouse_name_en: '',
    dob: '১২/০৫/১৯৮৮',
    gender: 'পুরুষ',
    confidence: 'high',
  };
  const completedNid = srv.applyBilingualCompletionResult(nidWithMixedDigitsAndBrokenBn, {
    father_name_en: 'ABDUL RAHMAN',
    mother_name_en: 'REHANA BEGUM',
  }, null, 'gemini');
  const validatedNid = srv.validateAndNormalizeOcrData(completedNid, { docType: 'nid' });
  assert.equal(validatedNid.name_bn, 'মোঃ সাগর ওয়ার্ড ০৫', 'Bangla field must repair reversed ে+া and convert ASCII 05 -> ০৫');
  assert.equal(validatedNid.name_en, 'MD. SAGAR WARD 05', 'English field must convert Bangla ০৫ -> ASCII 05');
  assert.equal(validatedNid.nid_number, '5551234567', 'NID number must be ASCII digits');
  assert.equal(validatedNid.dob, '12/05/1988', 'DOB must be ASCII DD/MM/YYYY');
  assert.deepEqual({ ...validatedNid.field_sources.name }, { bn_source: 'ocr', en_source: 'ocr' });
  assert.deepEqual({ ...validatedNid.field_sources.father_name }, { bn_source: 'ocr', en_source: 'generated' });
  assert.deepEqual({ ...validatedNid.field_sources.mother_name }, { bn_source: 'ocr', en_source: 'generated' });
  assert.deepEqual({ ...validatedNid.field_sources.spouse_name }, { bn_source: null, en_source: null });
  assert.equal(validatedNid.needs_review, false, 'Complete clean NID with AI-completed parents must have needs_review=false');

  // Occluded/unreadable document with null fields must NOT guess values and MUST set needs_review=true
  const occludedDoc = srv.validateAndNormalizeOcrData({
    doc_type: 'nid',
    nid_number: null,
    name_bn: 'সাগর',
    name_en: null,
    dob: null,
    father_name_bn: null,
    mother_name_bn: null,
    needs_review: true,
    confidence: 'low',
  }, { docType: 'nid' });
  assert.equal(occludedDoc.nid_number, '', 'Occluded null NID must remain empty, never guessed');
  assert.equal(occludedDoc.dob, '', 'Occluded null DOB must remain empty, never guessed');
  assert.equal(occludedDoc.needs_review, true, 'Occluded/low-confidence document must set needs_review=true');

  // 3. app.js runDirectWebBrowserOcrFallback repairs reversed Unicode, enforces script digit isolation, and populates field_sources + needs_review
  const appSrc = readRepoFile('app.js');
  const appCode = extractDeclCode(appSrc, [
    'normalizeDigits', 'DEFAULT_GEMINI_MODEL', 'normalizeDirectWebPrefix',
    'standardizeWebDate', 'runDirectWebBrowserOcrFallback',
  ], 'script');
  let callNum = 0;
  const appCtx = createSandbox({
    fetch: async () => {
      callNum++;
      if (callNum === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
              doc_type: 'nid',
              nid_number: '৫৫৫১২৩৪৫৬৭',
              name_bn: '\u09C7ম\u09BEঃ সাগর 05',
              name_en: 'MD. SAGAR ০৫',
              father_name_bn: 'আব্দুল রহমান',
              father_name_en: '',
              dob: '12/05/1988',
              confidence: 0.95,
              needs_review: false,
            }) }] } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            father_name_en: 'ABDUL RAHMAN',
          }) }] } }],
        }),
      };
    },
  });
  vm.runInContext(appCode, appCtx, { filename: 'app.js' });
  const webRes = await appCtx.runDirectWebBrowserOcrFallback({
    imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    apiKey: 'AIza-web-test',
  });
  assert.equal(webRes.data.name_bn, 'মোঃ সাগর ০৫');
  assert.equal(webRes.data.name_en, 'MD. SAGAR 05');
  assert.deepEqual({ ...webRes.data.field_sources.name }, { bn_source: 'ocr', en_source: 'ocr' });
  assert.deepEqual({ ...webRes.data.field_sources.father_name }, { bn_source: 'ocr', en_source: 'generated' });
  assert.equal(webRes.data.needs_review, false);
});

test('Adversarial OCR audit: 5-file BN_NAME_WORD_MAP parity, Juktoborno reversal idempotency, mixed digits, 10/13/17 NIDs, DeepSeek null fallback & UI review alerts', async () => {
  // 1. Strict 5-file BN_NAME_WORD_MAP parity (zero drift across worker, server, background, content, bookmarklet)
  const mapFiles = [
    ['cloudflare/worker.js', 'module'],
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['extension/content.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
  ];
  const loadedMaps = mapFiles.map(([rel, st]) => {
    const code = extractDeclCode(readRepoFile(rel), ['BN_NAME_WORD_MAP'], st);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    return [rel, { ...ctx.BN_NAME_WORD_MAP }];
  });
  const baseMap = loadedMaps[0][1];
  for (const [rel, mapObj] of loadedMaps.slice(1)) {
    assert.deepEqual(mapObj, baseMap, `${rel}: BN_NAME_WORD_MAP must match cloudflare/worker.js with zero drift`);
  }
  assert.equal(baseMap['ভূঁইয়া'], 'BHUIYAN', 'Precomposed ভূঁইয়া must exist in all 5 word maps');
  assert.equal(baseMap['মোসাঃ'], 'MOSA.');
  assert.equal(baseMap['মোছাঃ'], 'MST.');
  assert.equal(baseMap['মোঃ'], 'MD.');
  assert.equal(baseMap['মৃত'], 'LATE');
  assert.equal(baseMap['লেট'], 'LATE');

  // 2. Adversarial Juktoborno pre-base reversal & idempotency (clean(clean(x)) === clean(x))
  const advCases = [
    ['\u09BFপ্রয\u09BC\u09BE', 'প্রিয়া'],        // িপ্রয়া (decomposed য় + conjunct প্র)
    ['\u09BFষ্ণ\u09C1', 'ষ্ণিু'],                 // িষ্ণু (conjunct ষ্ণ)
    ['\u09BFবষ্ণ\u09C1', 'বিষ্ণু'],               // িবষ্ণু -> বিষ্ণু
    ['\u09C7ক্ষত্র', 'ক্ষেত্র'],                  // েক্ষত্র -> ক্ষেত্র
    ['\u09C7ক\u09D7শিক', 'কৌশিক'],                // েকৗশিক -> কৌশিক
    ['\u09C7ম\u09BEঃ', 'মোঃ'],                    // েমাঃ -> মোঃ
    ['ইসলাম', 'ইসলাম'],                           // valid initial ই
    ['একতা', 'একতা'],                             // valid initial এ
    ['ঐক্য', 'ঐক্য'],                             // valid initial ঐ
    ['আয\u09BC\u09C7শ\u09BE', 'আয়েশা'],          // আয়েশা -> আয়েশা
    ['কৌশিক', 'কৌশিক'],                           // already valid
    ['প্রিয\u09BC\u09BE', 'প্রিয়া'],              // already logical with decomposed য়
  ];
  for (const [rel, st] of [
    ['cloudflare/worker.js', 'module'],
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
  ]) {
    const code = extractDeclCode(readRepoFile(rel), ['cleanOcrFieldText'], st);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    for (const [input, expected] of advCases) {
      const once = ctx.cleanOcrFieldText(input);
      const twice = ctx.cleanOcrFieldText(once);
      assert.equal(once, expected, `${rel}: cleanOcrFieldText(${JSON.stringify(input)}) -> ${expected}`);
      assert.equal(twice, once, `${rel}: cleanOcrFieldText must be idempotent on ${JSON.stringify(input)}`);
    }
  }
  for (const rel of ['extension/content.js', 'bookmarklet/bookmarklet.js']) {
    const code = extractDeclCode(readRepoFile(rel), ['normalizeBn'], 'script');
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    for (const [input, expected] of advCases) {
      const once = ctx.normalizeBn(input);
      assert.equal(once, expected, `${rel}: normalizeBn(${JSON.stringify(input)}) -> ${expected}`);
      assert.equal(ctx.normalizeBn(once), once, `${rel}: normalizeBn must be idempotent`);
    }
  }

  // 3. Mixed Bangla/ASCII digits in English fields MUST NOT trigger false completion/escalation or overwrite!
  const mixedDigitDoc = {
    doc_type: 'nid',
    detected_language: 'bilingual',
    nid_number: '২৬৯৪৫০১২৩৪৫৬৭', // 13-digit Bangla NID
    name_bn: 'বাড়ি-12/A, ওয়ার্ড 05: রোড-3.',
    name_en: 'HOUSE ১২/A, WARD ০৫',
    father_name_bn: 'আব্দুল রহমান',
    father_name_en: 'ABDUL RAHMAN',
    mother_name_bn: 'রেহানা বেগম',
    mother_name_en: 'REHANA BEGUM',
    dob: '১২/০৫/১৯৮৫',
    gender: 'পুরুষ',
    confidence: 'high',
  };
  for (const [rel, st] of [
    ['cloudflare/worker.js', 'module'],
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
  ]) {
    const decls = ['normalizeDigits', 'hasBengaliScript', 'cleanOcrFieldText', 'needsIntelligentCompletion'];
    const code = extractDeclCode(readRepoFile(rel), decls, st);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    assert.equal(
      ctx.needsIntelligentCompletion(mixedDigitDoc),
      false,
      `${rel}: English field with stray Bangla digits ("HOUSE ১২/A, WARD ০৫") must NOT trigger unnecessary completion API`,
    );
  }

  // Server validation: 13-digit Bangla NID + DOB -> 17 digits; Bangla punctuation preserved; English kept intact; invalid length -> needs_review=true
  const srv = loadServerOcrSandbox();
  assert.equal(srv.needsAccurateEscalation(mixedDigitDoc, 'nid'), false, 'Mixed Bangla digits in English name must NOT trigger 2nd Vision escalation');
  const normMixed = srv.validateAndNormalizeOcrData({ ...mixedDigitDoc }, { docType: 'nid' });
  assert.equal(normMixed.name_bn, 'বাড়ি-১২/A, ওয়ার্ড ০৫: রোড-৩.', 'Bangla digits isolated while preserving punctuation (-, /, :, , .)');
  assert.equal(normMixed.name_en, 'HOUSE 12/A, WARD 05', 'Mixed-digit English text must be preserved intact, not re-transliterated');
  assert.equal(normMixed.nid_number, '19852694501234567', '13-digit Bangla NID + 1985 DOB must convert cleanly to 17 digits');
  assert.equal(normMixed.nid_converted_to_17, true);
  assert.equal(normMixed.needs_review, false);

  const thirteenNoDob = srv.validateAndNormalizeOcrData({
    doc_type: 'nid', nid_number: '২৬৯৪৫০১২৩৪৫৬৭', name_bn: 'সাগর', name_en: 'SAGAR',
    father_name_bn: 'রহমান', father_name_en: 'RAHMAN', mother_name_bn: 'বেগম', mother_name_en: 'BEGUM', dob: '', gender: 'পুরুষ',
  }, { docType: 'nid' });
  assert.equal(thirteenNoDob.nid_number, '2694501234567', '13-digit NID without DOB must NOT guess a birth year');
  assert.equal(thirteenNoDob.needs_review, true, '13-digit NID without DOB must set needs_review=true');

  const truncatedNid = srv.validateAndNormalizeOcrData({
    doc_type: 'nid', nid_number: '555123456', name_bn: 'সাগর', name_en: 'SAGAR',
    father_name_bn: 'রহমান', father_name_en: 'RAHMAN', mother_name_bn: 'বেগম', mother_name_en: 'BEGUM', dob: '12/05/1985', gender: 'পুরুষ',
  }, { docType: 'nid' });
  assert.equal(truncatedNid.nid_number, '', 'Invalid 9-digit NID must NOT be padded or guessed');
  assert.equal(truncatedNid.needs_review, true, 'Invalid 9-digit NID must set needs_review=true');

  // Extension content.js normalizeApplicantPayload must NOT wipe mixed-digit English field
  const contentSrc = readRepoFile('extension/content.js');
  const normCode = extractDeclCode(contentSrc, [
    'normalizeDigits', 'normalizeBn', 'GENDER_ALIAS_MAP', 'normalizeGenderValue',
    'hasBengaliScript', 'BN_NAME_WORD_MAP', 'EN_NAME_WORD_MAP', 'transliterateBnWordToEn',
    'normalizeEnglishHonorificPrefix', 'transliterateBnToEn', 'transliterateEnWordToBn',
    'transliterateEnToBn', 'stripPersonPrefixes', 'isValidCalendarDate', 'standardizeDate',
    'normalizeMobileNumber', 'normalizeApplicantPayload',
  ], 'script');
  const cCtx = createSandbox();
  vm.runInContext(normCode, cCtx, { filename: 'extension/content.js' });
  const cOut = cCtx.normalizeApplicantPayload({ ...mixedDigitDoc });
  assert.equal(cOut.name_en, 'HOUSE 12/A, WARD 05', 'extension/content.js normalizeApplicantPayload must preserve mixed-digit English verbatim');
  assert.equal(cOut.name_bn, 'বাড়ি-১২/A, ওয়ার্ড ০৫: রোড-৩.', 'extension/content.js normalizeApplicantPayload must isolate Bangla digits');

  // 4. End-to-end DeepSeek missing-metadata fallback & occluded null fields in cloudflare/worker.js
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'var __workerExport = {');
  const dsCalls = [];
  const wCtx = createSandbox({
    fetch: async (url, init = {}) => {
      const u = String(url);
      if (u.includes('firestore.googleapis.com')) return new Response('{}', { status: 200 });
      const body = JSON.parse(init.body);
      dsCalls.push(body);
      if (dsCalls.length === 1) {
        // DeepSeek raw OCR response: omits field_sources & needs_review, returns null for occluded fields
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                doc_type: 'nid',
                nid_number: null,
                name_bn: '\u09C7ম\u09BEঃ সাগর',
                name_en: 'MD. SAGAR WARD ০৫',
                father_name_bn: 'আব্দুল রহমান',
                father_name_en: null,
                mother_name_bn: null,
                mother_name_en: null,
                dob: null,
              }),
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      // 2nd call: DeepSeek missing-only completion (should ONLY receive father_name_bn!)
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              name_en: 'SHOULD NOT OVERWRITE',
              father_name_en: 'ABDUL RAHMAN',
              mother_name_bn: 'IMAGINARY MOTHER',
              mother_name_en: 'IMAGINARY MOTHER',
            }),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    Request,
    Response,
    Headers,
  });
  vm.runInContext(modBody, wCtx);

  const dsReq = new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      deepseekApiKey: 'sk-test-deepseek',
      aiProvider: 'deepseek',
      docType: 'nid',
    }),
  });
  const dsRes = await wCtx.__workerExport.fetch(dsReq, {}, { waitUntil() {} });
  const dsJson = await dsRes.json();
  assert.equal(dsJson.success, true);
  assert.equal(dsCalls.length, 2, 'DeepSeek path must make 1 Vision call + 1 missing-only completion call');
  const dsCompUserPrompt = dsCalls[1].messages.find(m => m.role === 'user').content;
  assert.ok(!dsCompUserPrompt.includes('"name_bn"') && !dsCompUserPrompt.includes('"name_en"') && !dsCompUserPrompt.includes('WARD'), 'DeepSeek completion must NOT re-send already-bilingual name with stray Bangla digits');
  assert.ok(dsCompUserPrompt.includes('"father_name_bn":"আব্দুল রহমান"'), 'DeepSeek completion must send Bangla-only father_name_bn');
  assert.equal(dsJson.data.name_bn, 'মোঃ সাগর', 'Reversed েমাঃ must be repaired to মোঃ');
  assert.equal(dsJson.data.name_en, 'MD. SAGAR WARD 05', 'Mixed-digit printed English must be preserved verbatim (never overwritten)');
  assert.equal(dsJson.data.father_name_en, 'ABDUL RAHMAN');
  assert.equal(dsJson.data.mother_name_bn, '', 'Occluded null mother_name_bn must NOT be hallucinated');
  assert.equal(dsJson.data.mother_name_en, '', 'Occluded null mother_name_en must NOT be hallucinated');
  assert.equal(dsJson.data.nid_number, '', 'Occluded null nid_number must remain empty');
  assert.equal(dsJson.data.dob, '', 'Occluded null dob must remain empty');
  assert.deepEqual({ ...dsJson.data.field_sources.name }, { bn_source: 'ocr', en_source: 'ocr' });
  assert.deepEqual({ ...dsJson.data.field_sources.father_name }, { bn_source: 'ocr', en_source: 'generated' });
  assert.deepEqual({ ...dsJson.data.field_sources.mother_name }, { bn_source: null, en_source: null });
  assert.equal(dsJson.data.needs_review, true, 'Missing/occluded NID & DOB must force needs_review=true even if DeepSeek omitted it');

  // 5. UI needs_review alert wiring assertions across app.js, extension/content.js, and bookmarklet/bookmarklet.js
  assert.match(readRepoFile('app.js'), /if\s*\(\s*data\.needs_review\s*===\s*true/, 'app.js showResult must alert operator on needs_review=true');
  assert.match(contentSrc, /data\.needs_review\s*===\s*true/, 'extension/content.js must alert operator on needs_review=true');
  assert.match(readRepoFile('bookmarklet/bookmarklet.js'), /data\.needs_review\s*===\s*true/, 'bookmarklet/bookmarklet.js must alert operator on needs_review=true');
});
