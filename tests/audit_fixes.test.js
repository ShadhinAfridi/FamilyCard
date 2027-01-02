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
    crypto: crypto.webcrypto,
    setTimeout,
    clearTimeout,
    process: { env: {} },
    ...extra,
  };
  vm.createContext(ctx);
  return ctx;
}

function createMockR2Bucket(seed = {}) {
  const store = new Map();
  let seq = 1;
  for (const [k, v] of Object.entries(seed || {})) {
    const raw = typeof v === 'string' ? v : JSON.stringify(v);
    store.set(k, { body: raw, etag: `etag_${seq++}` });
  }
  return {
    _store: store,
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        etag: entry.etag,
        httpEtag: `"${entry.etag}"`,
        text: async () => entry.body,
        json: async () => JSON.parse(entry.body)
      };
    },
    async put(key, val, opts = {}) {
      const existing = store.get(key);
      if (opts?.onlyIf) {
        if (opts.onlyIf.etagDoesNotMatch === '*' && existing) return null;
        if (opts.onlyIf.etagMatches !== undefined && (!existing || existing.etag !== opts.onlyIf.etagMatches)) {
          return null;
        }
      }
      const raw = typeof val === 'string' ? val : (val instanceof Uint8Array ? Buffer.from(val).toString('utf8') : String(val));
      const etag = `etag_${seq++}`;
      store.set(key, { body: raw, etag });
      return { key, etag };
    },
    async delete(key) {
      if (Array.isArray(key)) {
        for (const k of key) store.delete(k);
      } else {
        store.delete(key);
      }
    },
    async list(opts = {}) {
      const prefix = String(opts.prefix || '');
      const limit = Number(opts.limit || 1000);
      const objects = [];
      for (const [key, entry] of store.entries()) {
        if (!prefix || key.startsWith(prefix)) {
          objects.push({ key, etag: entry.etag, size: Buffer.byteLength(entry.body, 'utf8') });
          if (objects.length >= limit) break;
        }
      }
      return { objects, truncated: false };
    }
  };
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
    'extension/household_dag.js',
    'extension/main_bridge.js',
    'extension/popup.js',
    'shared/household_dag.js',
    'public/online-application-family-card/household_dag.js',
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
    ['shared/household_dag.js', 'public/online-application-family-card/household_dag.js'],
    ['shared/household_dag.js', 'extension/household_dag.js'],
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

test('Security & config checks: capture/PDF inputs, manifest host_permissions, Cloudflare _headers, loader cleanups', () => {
  const indexHtml = readRepoFile('index.html');
  assert.ok(!/capture\s*=\s*["']environment["']/i.test(indexHtml), 'index.html must not force capture="environment" on file input');
  assert.match(indexHtml, /id="fileInput"[^>]*application\/pdf/i, 'index.html fileInput must accept application/pdf');

  const manifest = JSON.parse(readRepoFile('extension/manifest.json'));
  for (const wildcard of ['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*']) {
    assert.ok(!manifest.host_permissions.includes(wildcard), `manifest.host_permissions must not contain ${wildcard}`);
  }
  assert.ok(manifest.optional_host_permissions.includes('http://*/*') && manifest.optional_host_permissions.includes('https://*/*'));
  assert.ok(!manifest.host_permissions.some((h) => /firestore\.googleapis\.com|web\.app|firebaseapp\.com/i.test(h)), 'manifest.host_permissions must not retain removed Firebase hosts');

  const headersFile = readRepoFile('public/_headers');
  assert.doesNotMatch(headersFile, /Access-Control-Allow-Origin:\s*\*/, 'public/_headers must NOT expose wildcard CORS *');
  assert.match(headersFile, /Access-Control-Allow-Origin:\s*https:\/\/fc\.bhata\.gov\.bd/);
  assert.match(headersFile, /Strict-Transport-Security:/);
  assert.match(headersFile, /Content-Security-Policy:/);
  assert.match(headersFile, /X-Frame-Options:\s*DENY/);
  assert.match(headersFile, /X-Content-Type-Options:\s*nosniff/);
  assert.match(headersFile, /Referrer-Policy:\s*no-referrer/);
  assert.match(headersFile, /X-Robots-Tag:\s*noindex/);
  assert.match(headersFile, /\/bookmarklet\/\*/);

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
    'EDGE_ERROR_LOGS_API',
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
    'EDGE_ERROR_LOGS_API',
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

test('cloudflare/worker.js fetch(): PDF/DeepSeek/economy flagship, survey_house_saved room sync & R2 CAS persistence', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js').replace(/\bexport\s+default\s*\{/, 'globalThis.__worker = {');
  const outboundCalls = [];
  const waitUntilPromises = [];
  const r2 = createMockR2Bucket();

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
    return new Response('OK', { status: 200 });
  };

  const ctxSandbox = createSandbox({ fetch: mockFetch, Request, Response, Headers });
  vm.runInContext(workerSrc, ctxSandbox, { filename: 'cloudflare/worker.js' });
  const worker = ctxSandbox.__worker;
  const mockCtx = { waitUntil: (p) => waitUntilPromises.push(p) };
  const mockEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: r2, ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } };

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
  assert.ok(waitUntilPromises.length > 0, 'Worker must schedule R2 card sync via ctx.waitUntil');
  await Promise.all(waitUntilPromises);
  assert.ok(r2._store.has('cards/docs/5551234567.json'), 'Worker must persist scanned card into R2 FC_MEDIA');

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

test('server/server.js room sync: retains survey_house_saved and loadStoredRoomMessages enforces cleared_at_ms filtering', async () => {
  const src = readRepoFile('server/server.js');
  const code = extractDeclCode(src, [
    'normalizeDigits',
    'utf8ByteLength',
    'clampUtf8String',
    'MAX_ROOM_MESSAGES',
    'normalizeRoomCode',
    'makeRoomMsgId',
    'normalizeRoomMessage',
    'saveRoomClearedAtToStore',
    'loadStoredRoomMessages',
  ], 'module');

  const fakeStore = {
    rooms: {
      'FC-999': {
        meta: { room: 'FC-999', cleared_at_ms: 2000 },
        messages: [
          { id: 'm1', ts: 1000, type: 'text', text: 'old' },
          { id: 'm2', ts: 2000, type: 'text', text: 'boundary' },
          { id: 'm3', ts: 3000, type: 'survey_house_saved', text: 'house' },
        ]
      }
    }
  };
  const ctx = createSandbox({
    loadServerStore: () => fakeStore,
    saveServerStore: () => true
  });
  vm.runInContext(code, ctx, { filename: 'server/server.js' });

  const norm = ctx.normalizeRoomMessage({ type: 'survey_house_saved', text: 'house' }, 'FC-999');
  assert.equal(norm.type, 'survey_house_saved');

  const loaded = await ctx.loadStoredRoomMessages('FC-999');
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'm3');
  assert.equal(loaded[0].type, 'survey_house_saved');

  await ctx.saveRoomClearedAtToStore('FC-999', 5000);
  const afterClear = await ctx.loadStoredRoomMessages('FC-999');
  assert.equal(afterClear.length, 0);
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
    'isValidLatLng',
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

test('Worker R2 helpers & HTML/CSS expose survey timer controls cleanly', () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerSrc, /r2ReadWithEtag/);
  assert.match(workerSrc, /r2UpdateJsonWithCas/);
  assert.match(workerSrc, /env\.FC_MEDIA/);

  const indexHtml = readRepoFile('index.html');
  assert.match(indexHtml, /id="surveyTimerBar"/);
  assert.match(indexHtml, /id="surveyTimerClock"/);
  assert.match(indexHtml, /id="btnSurveyStart"/);
  assert.match(indexHtml, /id="btnSurveyEnd"/);
  assert.match(indexHtml, /id="modalSurveyTimerBadge"/);

  const extCss = readRepoFile('extension/content.css');
  assert.match(extCss, /#fc-timer-btn/);
});

test('server/server.js & cloudflare/worker.js: /api/survey-timer POST/GET & R2 CAS / local JSON store sync', async () => {
  const srvSrc = readRepoFile('server/server.js');
  const srvCode = extractDeclCode(srvSrc, [
    'normalizeDigits',
    'utf8ByteLength',
    'clampUtf8String',
    'normalizeRoomCode',
    'makeRoomMsgId',
    'normalizeRoomMessage',
    'formatSurveyDurationShort',
    'normalizeSurveyTimerPayload',
    'syncSurveyTimerToStore',
    'fetchSurveyTimersFromStore',
  ], 'module');

  const srvFakeStore = {
    timers: [{
      sessionId: 'srv_db_1',
      familyId: '900111',
      docId: '5551234567',
      applicantName: 'মোছাঃ সালমা',
      endedAtMs: 1700000120000,
      durationSec: 120,
      durationLabel: '২ মিঃ ০ সেঃ'
    }],
    cards: { '5551234567': { docId: '5551234567' } },
    houses: { '5551234567': { docId: '5551234567' } }
  };
  let srvSaved = 0;
  const srvSandbox = createSandbox({
    loadServerStore: () => srvFakeStore,
    saveServerStore: () => { srvSaved++; return true; },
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

  await srvSandbox.syncSurveyTimerToStore(entry);
  assert.ok(srvSaved >= 1);
  assert.equal(srvFakeStore.cards['5551234567'].survey_duration_sec, 135);
  assert.equal(srvFakeStore.houses['5551234567'].survey_duration_sec, 135);

  const listed = await srvSandbox.fetchSurveyTimersFromStore(20);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].sessionId, 'srv_test_1');

  // Worker POST + GET /api/survey-timer end-to-end backed by Mock R2 Bucket
  const workerSrc = readRepoFile('cloudflare/worker.js').replace(/\bexport\s+default\s*\{/, 'globalThis.__worker = {');
  const wR2 = createMockR2Bucket({
    'indexes/timers_recent.json': {
      timers: [
        { sessionId: 'w1', status: 'ended', endedAtMs: 2000, durationSec: 60, durationLabel: '০১:০০' },
        { sessionId: 'w2', status: 'ended', endedAtMs: 3000, durationSec: 180, durationLabel: '০৩:০০' },
      ]
    },
    'cards/docs/888111.json': { docId: '888111', name_bn: 'মোছাঃ আসমা', room_code: 'FC-101' }
  });
  const wWaits = [];
  const wSandbox = createSandbox({ Request, Response, Headers, fetch: async () => new Response('{}', { status: 200 }) });
  vm.runInContext(workerSrc, wSandbox, { filename: 'cloudflare/worker.js' });
  const worker = wSandbox.__worker;
  const wCtx = { waitUntil: (p) => wWaits.push(p) };
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: wR2, ASSETS: { fetch: async () => new Response('ok', { status: 200 }) } };

  assert.equal(wSandbox.normalizeWorkerRoomMsg({ type: 'survey_timer_ended', text: 'done' }, 'FC-101').type, 'survey_timer_ended');

  const postRes = await worker.fetch(new Request('https://familycard-10n.pages.dev/api/survey-timer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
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
  const updatedCard = JSON.parse(wR2._store.get('cards/docs/888111.json').body);
  assert.equal(updatedCard.survey_duration_sec, 125);

  const getRes = await worker.fetch(new Request('https://familycard-10n.pages.dev/api/survey-timer?limit=10'), wEnv, wCtx);
  const getJson = await getRes.json();
  assert.equal(getJson.success, true);
  assert.equal(getJson.stats.count, 3);
  assert.equal(getJson.stats.avgDurationSec, 122);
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
    'ROOM_DEVICE_SESSION_PREFIX',
    'getRoomApiHeaders',
    'getStoredRoomSession',
    'WEB_DEVICE_SESSION_KEY',
    'isLocalRoomRelay',
    'getDeviceName',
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
    'stopWebSurveyTicker',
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
    window: { location: { hostname: 'familycard-10n.pages.dev' } },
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

  // 2) End survey locally by default (zero automatic /api/survey-timer network writes), and support explicit forceCloud sync
  const ended1 = await ctx.endWebSurveyTimer('house_saved', { endedAtMs: 1125000, docId: '555999', applicantName: 'রহিমা' });
  assert.equal(ended1.status, 'ended');
  assert.equal(ended1.durationSec, 125);
  assert.equal(calls.length, 0, 'Default survey timer completion must stay local-only to protect Worker quota');
  const forceSynced = await ctx.syncWebSurveyTimerToDb(ended1, { forceCloud: true });
  assert.equal(forceSynced, true);
  assert.ok(calls.some((c) => /\/api\/(?:v2\/)?survey-timer/.test(c.url) && c.body?.sessionId === t1.sessionId && c.body?.docId === '555999'));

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
      'PORTAL_TIMER_HISTORY_KEY',
      'EDGE_SURVEY_TIMER_API', 'isFlushingPortalTimers', 'activePortalTimer', 'portalTimerTickInterval', 'portalTimerHooksAttached',
      'pendingPortalSubmitAt', 'formatPortalTimerClock', 'formatPortalTimerDurationLabel', 'getPortalTimerElapsedSec',
      'getPortalSurveyTimerState', 'savePortalSurveyTimerState', 'pushPortalTimerLocalHistory',
      'updateExtTimerBadgeUI', 'startPortalTimerTicker', 'startPortalSurveyTimer', 'adoptOrStartPortalTimerForScan',
      'persistPortalSurveyTimerToDb', 'beaconPendingPortalTimers', 'flushPendingPortalTimers', 'endPortalSurveyTimer', 'isPortalSurveyFormVisible',
      'isStep0BlankForNewSurvey', 'syncPortalSurveyLifecycle', 'attachPortalSubmitTimerHooks',
    ]],
    ['bookmarklet/bookmarklet.js', [
      'normalizeBn', 'toBnDigits', 'normalizeDigits', 'PORTAL_TIMER_STORAGE_KEY', 'PORTAL_TIMER_PENDING_KEY',
      'PORTAL_TIMER_HISTORY_KEY', 'MAX_PORTAL_TIMER_AGE_MS', 'MAX_ENDED_TIMER_BADGE_AGE_MS',
      'EDGE_SURVEY_TIMER_API', 'isFlushingPortalTimers', 'activePortalTimer', 'portalTimerTickInterval', 'portalTimerHooksAttached',
      'pendingPortalSubmitAt', 'formatPortalTimerClock', 'formatPortalTimerDurationLabel', 'getPortalTimerElapsedSec',
      'getPortalSurveyTimerState', 'savePortalSurveyTimerState', 'pushPortalTimerLocalHistory', 'removePortalTimerLocalHistory',
      'updateBmTimerBadgeUI', 'startPortalTimerTicker', 'startPortalSurveyTimer', 'adoptOrStartPortalTimerForScan',
      'persistPortalSurveyTimerToDb', 'beaconPendingPortalTimers', 'flushPendingPortalTimers', 'endPortalSurveyTimer', 'isPortalSurveyFormVisible',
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
      fetchBookmarkletApi: async (url, init = {}) => {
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
    assert.equal(fetchCalls.length, 0, `${relPath}: default timer completion must stay local-only (zero cloud /api/survey-timer spam)`);
    assert.equal(roomMsgs.filter((m) => m.type === 'survey_timer_ended').length, 0, `${relPath}: must not spam survey_timer_ended to room`);
    await ctx.persistPortalSurveyTimerToDb(ended, { forceCloud: true });
    assert.ok(
      fetchCalls.some((c) => /\/api\/(?:v2\/)?survey-timer/.test(c.url) && c.body?.sessionId === 'mob_1' && c.body?.familyId === '987654'),
      `${relPath}: explicit forceCloud persists timer log to Edge API`
    );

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
    if (/\/api\/(?:v2\/)?error-logs/.test(u)) {
      telemetry.push(init.body ? JSON.parse(init.body) : null);
      return { ok: true, status: 200, json: async () => ({ success: true }) };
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
    'EDGE_ERROR_LOGS_API', 'FC_ERROR_LOGS_KEY',
    '__fcRecentLogDedup', 'getLocalErrorLogs', 'fcLogTelemetry',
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
  assert.ok(telemetry.length > 0 && telemetry[0].model === 'deepseek-flash', 'Logs exact DeepSeek model without prefModel ReferenceError');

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
  const res = await ctx.__workerExport.fetch(ocrReq, { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: createMockR2Bucket() }, { waitUntil() {} });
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
  const badRes = await wCtx.__workerExport.fetch(badReq, { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: createMockR2Bucket() }, { waitUntil() {} });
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

test('Map system & GPS tracking audit fixes: ghost prevention, R2 lossless merge, live sync, offline queue & portal GPS safety', async () => {
  const appSrc = readRepoFile('app.js');
  const htmlSrc = readRepoFile('index.html');
  const cssSrc = readRepoFile('style.css');
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const serverSrc = readRepoFile('server/server.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');

  // 1. Static invariants: R2 / local-store timer persistence, @keyframes ping, live track button, Esri fallback
  assert.match(workerSrc, /cards\/docs\/\$\{tid\}\.json/, 'worker.js must update R2 card doc on timer sync');
  assert.match(workerSrc, /houses\/docs\/\$\{tid\}\.json/, 'worker.js must update R2 house doc on timer sync');
  assert.match(serverSrc, /store\.cards\[targetId\]/, 'server.js must update local store card on timer sync');
  assert.match(appSrc, /EDGE_SURVEY_TIMER_API/, 'app.js must route timer sync through Edge API');
  assert.match(bmSrc, /EDGE_SURVEY_TIMER_API/, 'bookmarklet.js must route timer sync through Edge API');
  assert.match(extSrc, /EDGE_SURVEY_TIMER_API/, 'content.js must route timer sync through Edge API');

  assert.match(cssSrc, /@keyframes\s+ping\s*\{/, 'style.css must define @keyframes ping for pulsing GPS marker');
  assert.match(htmlSrc, /id="btnCenterMyLocation"/, 'index.html must include one-tap GPS locate button');
  assert.match(htmlSrc, /id="houseSortSelect"/, 'index.html must include house sort selector');
  assert.match(htmlSrc, /data-filter="no_gps"/, 'index.html must include no_gps filter chip');
  assert.match(appSrc, /server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery/, 'app.js satellite layer must include Esri World Imagery tileerror fallback');
  assert.match(appSrc, /socket\.on\(['"]survey-timer-saved['"]/, 'app.js must listen for Socket.io survey-timer-saved');
  assert.match(workerSrc, /lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180/, 'worker.js must validate house coordinate bounds');

  // 2. Runtime verification on app.js map parsing, ghost filtering, lossless merge, Plus Code & distance
  const mapCode = extractDeclCode(appSrc, [
    'toBnDigits', 'escapeHtml', 'normalizeRoomCode', 'ROOM_DEVICE_SESSION_PREFIX', 'getRoomApiHeaders', 'getStoredRoomSession', 'WEB_DEVICE_SESSION_KEY', 'TAG_CONFIG', 'isValidLatLng', 'calculateDistanceMeters',
    'formatDistanceBn', 'encodePlusCode', 'isGhostTimerOnlyDoc',
    'mergeHouseIntoMap', 'fetchAllSurveyHouses',
  ], 'script');

  const housesMap = new Map();
  let renderCalled = 0;
  let housesApiCalls = 0;
  const mapCtx = createSandbox({
    surveyHousesMap: housesMap,
    isStaticHost: true,
    EDGE_HOUSES_API: 'https://fs.test/api/houses',
    elRoomCode: { value: 'FC-101' },
    sessionStorage: { getItem: () => null, removeItem: () => {} },
    houseListFeed: null,
    PENDING_HOUSES_STORAGE_KEY: 'fc_pending_survey_houses_v1',
    navigator: { onLine: true },
    loadPendingOfflineHouses: () => [],
    flushPendingSurveyHouses: async () => 0,
    renderMapHouses: () => { renderCalled++; },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/api/houses')) {
        housesApiCalls++;
        return {
          ok: true,
          json: async () => ({
            success: true,
            houses: [
              { docId: 'ghost_1', survey_session_id: 'srv_1', survey_duration_sec: 45, survey_timer_status: 'ended' },
              {
                docId: '5551234567',
                lady_name: 'মোছাঃ রহিমা',
                village: 'ভবানীপুর',
                notes: 'সিম বায়োমেট্রিক বাকি',
                mobile_number: '01711000000',
                lat: 23.757,
                lng: 89.644,
                plus_code: '7MMFQJ4V+RJ',
                issues: ['sim_not_own_nid'],
              },
              { docId: 'house_pg2', lady_name: 'সালমা খাতুন', lat: 23.758, lng: 89.645 },
            ],
            cards: [
              { docId: '5551234567', name_bn: 'মোছাঃ রহিমা', summary_readiness_pct: 95 },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ houses: [], cards: [] }) };
    },
  });
  vm.runInContext(mapCode, mapCtx, { filename: 'app.js' });

  // Plus Code boundary safety & accuracy
  assert.equal(mapCtx.encodePlusCode(23.757, 89.644), '7MMFQJ4V+RJ');
  assert.equal(mapCtx.encodePlusCode(90, 180).length, 11, 'Extreme pole/antimeridian Plus Code must remain valid 11-char code');
  assert.ok(mapCtx.calculateDistanceMeters(23.757, 89.644, 23.758, 89.644) > 90);
  assert.ok(mapCtx.calculateDistanceMeters(23.757, 89.644, 23.758, 89.644) < 130);

  // Authenticated /api/houses fetch filters ghost stub, maps plus_code -> plusCode, and preserves village/notes/coords on merge
  await mapCtx.fetchAllSurveyHouses();
  assert.equal(housesApiCalls, 1, 'fetchAllSurveyHouses must query /api/houses');
  assert.equal(housesMap.has('ghost_1'), false, 'Ghost timer-only stub must be filtered out');
  assert.equal(housesMap.has('house_pg2'), true, 'Second house from /api/houses must be loaded');
  const mergedHouse = housesMap.get('5551234567');
  assert.ok(mergedHouse, 'Merged house 5551234567 must exist');
  assert.equal(mergedHouse.village, 'ভবানীপুর', 'family_cards merge must preserve village from surveyed_houses');
  assert.equal(mergedHouse.notes, 'সিম বায়োমেট্রিক বাকি', 'family_cards merge must preserve notes from surveyed_houses');
  assert.equal(mergedHouse.plusCode, '7MMFQJ4V+RJ', 'snake_case plus_code must map to plusCode');
  assert.equal(mergedHouse.lat, 23.757);
  assert.equal(mergedHouse.survey_status, 'COMPLETED', '95% readiness family_cards record must mark house COMPLETED');
  assert.ok(renderCalled >= 1);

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
      'HOUSES_API_BASE', 'lastCapturedHouseGps', 'hasGeoCapturedForFid', 'geoCaptureInFlightFid',
      'encodePlusCode', 'isFreshPortalGps', 'acquirePortalGpsLocation', 'autoCaptureHouseLocationOnStep2',
    ], 'script');
    let geoShouldFail = true;
    const patchUrls = [];
    const gCtx = createSandbox({
      normalizeDigits: (s) => String(s || ''),
      document: { getElementById: () => null },
      fetch: async (u) => { patchUrls.push(String(u)); return { ok: true }; },
      fetchBookmarkletApi: async (u) => { patchUrls.push(String(u)); return { ok: true }; },
      fetchExtApi: async (u) => { patchUrls.push(String(u)); return { ok: true }; },
      navigator: {
        geolocation: {
          getCurrentPosition: (ok, err) => {
            if (geoShouldFail) {
              setTimeout(() => err({ code: 3, message: 'timeout' }), 5);
            } else {
              setTimeout(() => ok({ coords: { latitude: 23.7571, longitude: 89.6441, accuracy: 8 } }), 5);
            }
          },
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
    assert.ok(patchUrls.some(u => /\/api\/(?:v2\/)?houses/.test(u)), `${label}: must POST GPS house record to authenticated /api/v2/houses`);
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
    Response,
    Request,
    Headers,
    AbortController,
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
  const nidRes = await wCtx.__workerExport.fetch(nidReq, { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: createMockR2Bucket() }, { waitUntil() {} });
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
  const brcRes = await wCtx.__workerExport.fetch(brcReq, { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: createMockR2Bucket() }, { waitUntil() {} });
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
    Response,
    Request,
    Headers,
    AbortController,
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
  const dsRes = await wCtx.__workerExport.fetch(dsReq, { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: createMockR2Bucket() }, { waitUntil() {} });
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

test('Multi-device Application Queue (/online-application-family-card, /api/applications R2 & bookmarklet zero-mismatch guard)', async () => {
  // 1. Syntax check & parity for new web clone page
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public/online-application-family-card/app.js')], { stdio: 'pipe' });
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(oaHtml, /id="oaCollectorName"/);
  assert.match(oaHtml, /id="s1DocNumber"/);
  assert.match(oaHtml, /id="btnSendToQueue"/);
  assert.match(readRepoFile('index.html'), /id="navTabObserver"/);
  assert.match(readRepoFile('index.html'), /href="\/online-application-family-card"/);

  // 2. Worker /api/applications backed by R2 (apps/docs, apps/media, indexes/apps_summary.json)
  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerSrc, /apps\/docs\/\$\{/);
  assert.match(workerSrc, /apps\/media\/\$\{/);
  assert.match(workerSrc, /R2_APPS_INDEX_KEY/);

  // 3. Cloudflare Worker /online-application-family-card canonical routing & /api/applications lifecycle
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const r2 = createMockR2Bucket();
  const wCtx = createSandbox({
    Response,
    Request,
    Headers,
    AbortController,
    fetch: async () => new Response('ok', { status: 200 }),
  });
  vm.runInContext(modBody, wCtx);

  // 3a. Canonical ASSETS path for /online-application-family-card (no 308 loop)
  let requestedAssetsPath = '';
  const fakeEnv = {
    FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true',
    FC_ENVIRONMENT: 'development',
    FC_MEDIA: r2,
    ASSETS: {
      fetch: async (req) => {
        requestedAssetsPath = new URL(req.url).pathname;
        return new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    },
  };
  const routeRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/online-application-family-card'), fakeEnv, { waitUntil() {} });
  assert.equal(routeRes.status, 200);
  assert.equal(requestedAssetsPath, '/online-application-family-card/');

  // 3b. Upsert 13-digit NID -> canonicalizes to 17-digit APP_YYYY+13 + saves media bundle
  const upsertRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      collector_name: 'সজীব',
      room_code: 'FC-101',
      queue_status: 'queued',
      payload: {
        _manualOnlyMode: true,
        _customizedSteps: ['step4'],
        selfMember: { occupation: 'দর্জির কাজ', annualIncome: '123456' },
        step1: { docType: 'nid', docNumber: '2611234567890', dob: '1986-04-12', gender: 'নারী' },
        step2: { nameBn: 'মোছাঃ নুরজাহান নেছা', nameEn: 'MST. NURJAHAN NESA', mobile: '01711223344', religion: 'হিন্দু' },
        step4: { village: 'কৃষ্ণপুর, বাড়ি ১২, রোড ৩', postcode: '7721', permSame: true },
        step9_members: [],
      },
      media: { photoData: 'data:image/jpeg;base64,AAAA' },
    }),
  }), fakeEnv, { waitUntil() {} });
  const upsertJson = await upsertRes.json();
  assert.equal(upsertJson.success, true);
  assert.equal(upsertJson.application.appId, 'APP_19862611234567890');
  assert.equal(upsertJson.application.canonicalDocNumber, '19862611234567890');
  assert.equal(upsertJson.application.hasPhotos, true);

  const queueRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&limit=100&lite=1'), fakeEnv, { waitUntil() {} });
  const queueJson = await queueRes.json();
  assert.equal(queueJson.applications.length, 1);
  assert.equal(queueJson.applications[0].payload.step4.village, 'কৃষ্ণপুর, বাড়ি ১২, রোড ৩');

  // 3c. Claim lock conflict protection across devices
  const claim1 = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ action: 'claim', appId: 'APP_19862611234567890', claimedBy: 'bm_operator_1' }),
  }), fakeEnv, { waitUntil() {} });
  assert.equal((await claim1.json()).application.queueStatus, 'in_progress');

  const claimConflict = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ action: 'claim', appId: 'APP_19862611234567890', claimedBy: 'bm_other_device' }),
  }), fakeEnv, { waitUntil() {} });
  assert.equal(claimConflict.status, 409);

  // 3d. Link govFamilyId & mark submitted -> blocks accidental duplicate overwrite
  await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ action: 'submitted', appId: 'APP_19862611234567890', govFamilyId: '99887766' }),
  }), fakeEnv, { waitUntil() {} });

  const dupSubmitRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      queue_status: 'queued',
      payload: { step1: { docType: 'nid', docNumber: '19862611234567890', dob: '1986-04-12' }, step2: { nameBn: 'মোছাঃ নুরজাহান নেছা' } },
    }),
  }), fakeEnv, { waitUntil() {} });
  assert.equal(dupSubmitRes.status, 409);

  // 3e. Fetch single application with includeMedia=1
  const mediaRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?id=APP_19862611234567890&includeMedia=1&room=FC-101'), fakeEnv, { waitUntil() {} });
  const mediaJson = await mediaRes.json();
  assert.equal(mediaJson.media.photoData, 'data:image/jpeg;base64,AAAA');
  assert.equal(mediaJson.application.payload.step2.religion, 'হিন্দু');
  assert.equal(mediaJson.application.payload.step4.village, 'কৃষ্ণপুর, বাড়ি ১২, রোড ৩');
  assert.equal(mediaJson.application.payload.selfMember.annualIncome, '123456');

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const bmNormalizeCode = extractDeclCode(bmSrc, ['buildNormalizedStepDataFromApp']);
  const bmNormalizeSandbox = createSandbox({ normalizeApplicantPayload: (data) => data });
  vm.runInContext(bmNormalizeCode, bmNormalizeSandbox);
  const normalizedApplicant = bmNormalizeSandbox.buildNormalizedStepDataFromApp(mediaJson.application);
  assert.equal(normalizedApplicant.name_bn, 'মোছাঃ নুরজাহান নেছা');
  assert.equal(normalizedApplicant.religion, 'হিন্দু');

  const bmApplyCode = extractDeclCode(bmSrc, ['normalizeDigits', 'normalizeBn', 'pickNonEmptyServerStr', 'resolveEffectiveStep4Config', 'resolveEffectiveStep6Config', 'applyActiveAppForVisibleTabs']);
  const villageInput = {};
  const postCodeInput = {};
  const selfCard = {
    classList: { contains: (name) => name === 'fm-member-card--self' },
    dataset: {},
    textContent: 'সদস্য - ১ নিজ',
  };
  const tab2 = {};
  const tab6 = { querySelector: () => null };
  const addressWrites = [];
  const selfMemberWrites = [];
  const bmApplySandbox = createSandbox({
    SAJIB_PORTAL_ADDRESS_DEFAULTS: { division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা', subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া' },
    activeLockedApp: { ...mediaJson.application, queueStatus: 'in_progress' },
    isApplyingActiveStep: false,
    activeStepDoneFlags: {},
    verifyPortalMatchesActiveApp: () => true,
    isPanelActiveVisible: () => true,
    getPortalTabPanel: (tab) => (tab === '2' ? tab2 : (tab === '6' ? tab6 : null)),
    document: {
      querySelector: (selector) => selector.includes('="2"') ? tab2 : (selector.includes('="6"') ? tab6 : null),
      querySelectorAll: (selector) => selector.includes('fm-member-card') ? [selfCard] : [],
      createElement: () => ({}),
    },
    getSavedAddressConfig: () => ({ village: 'OTHER VILLAGE', postcode: '0000' }),
    syncCollectionAddressDropdowns: async () => {},
    getSection4AddressElements: () => ({ villageInput, postCodeInput }),
    normalizeDigits: (value) => String(value || '').replace(/\D/g, ''),
    normalizeBn: (value) => String(value || '').trim(),
    setReactiveValue: (input, value) => { addressWrites.push([input, value]); },
    syncPermanentAddressFromCollection: async () => {},
    fillMemberCard: async (_card, data) => { selfMemberWrites.push(data); },
    applyMemberSmartDefaults: async () => {},
    handleSection5AndCrossMatch: () => {},
    handleSection7Eligibility: async () => {},
  });
  vm.runInContext(bmApplyCode, bmApplySandbox);
  await bmApplySandbox.applyActiveAppForVisibleTabs(true);
  assert.ok(!addressWrites.some(([input, value]) => input === villageInput && value === 'OTHER VILLAGE'), 'server village must NEVER be replaced by bookmarklet fallback village');
  assert.ok(addressWrites.some(([input, value]) => input === villageInput && value === 'কৃষ্ণপুর, বাড়ি ১২, রোড ৩'));
  assert.equal(selfMemberWrites.length, 1, 'self-member edits must fill even when no dependents are queued');
  assert.equal(selfMemberWrites[0].annual_income, '123456');
  assert.equal(selfMemberWrites[0].religion, 'হিন্দু');

  // 4. Bookmarklet zero-mismatch identity guard verification
  assert.match(bmSrc, /fc-bm-top-queue-bar/);
  assert.match(bmSrc, /function verifyPortalMatchesActiveApp\(/);
  assert.match(bmSrc, /function setPortalMultiCheckboxes\(/);
  assert.match(bmSrc, /'house_image'/);
  assert.match(bmSrc, /if \(typeof activeLockedApp !== 'undefined' && activeLockedApp && activeLockedApp\.appId\)/);
  assert.match(oaHtml, /id="s8Children"/);
  assert.match(oaHtml, /id="s8HeadEdu"/);
  assert.match(oaHtml, /id="s8TotalLand"/);
  assert.match(oaHtml, /id="s6Email"/);

  const bmGuardCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'normOptionText',
    'FC_FIELD_SPECS',
    'getCanonicalDocVariants',
    'docVariantsOverlap',
    'verifyPortalMatchesActiveApp',
    'setPortalMultiCheckboxes',
  ]);
  let mockFid = '';
  let mockVisibleNid = '1111111111';
  const bmSandbox = createSandbox({
    activeLockedApp: {
      appId: 'APP_19862611234567890',
      canonicalDocNumber: '19862611234567890',
      applicantNameBn: 'মোছাঃ নুরজাহান নেছা',
      govFamilyId: '',
      _claimedOnEmptyFid: true,
    },
    activeAppMismatchMsg: '',
    lastExtractedData: null,
    scrapeFamilyId: () => mockFid,
    collectTabFieldEntries: () => (mockVisibleNid ? [{ label: 'জাতীয় পরিচয়পত্র নম্বর', value: mockVisibleNid }] : []),
    findEntryByKeywords: (entries) => entries[0] || null,
    saveActiveLockedApp: () => {},
    callAppsApi: async () => ({ ok: true, json: {} }),
    renderTopQueueBar: () => {},
    Event: class Event { constructor(t, o) { this.type = t; this.opts = o; } },
    document: {
      querySelector: (sel) => (sel.includes('"0"') ? {} : null),
    },
  });
  vm.runInContext(bmGuardCode, bmSandbox);

  // Mismatched NID on portal MUST return false and set activeAppMismatchMsg
  assert.equal(bmSandbox.verifyPortalMatchesActiveApp(), false);
  assert.match(bmSandbox.activeAppMismatchMsg, /মিসম্যাচ/);

  // Hijack guard: if claimed when fid already existed and visible NID is empty, MUST block
  mockVisibleNid = '';
  mockFid = '88887777';
  bmSandbox.activeLockedApp._claimedOnEmptyFid = false;
  assert.equal(bmSandbox.verifyPortalMatchesActiveApp(), false);
  bmSandbox.activeLockedApp._claimedOnEmptyFid = true;

  // Matching NID + newly linked govFamilyId succeeds, then a different govFamilyId is blocked
  mockVisibleNid = '19862611234567890';
  mockFid = '55443322';
  assert.equal(bmSandbox.verifyPortalMatchesActiveApp(), true);
  assert.equal(bmSandbox.activeLockedApp.govFamilyId, '55443322');
  assert.equal(bmSandbox.activeAppMismatchMsg, '');

  mockFid = '99999999';
  assert.equal(bmSandbox.verifyPortalMatchesActiveApp(), false);
  assert.match(bmSandbox.activeAppMismatchMsg, /মিসম্যাচ/);

  // 5. Multi-checkbox exact match check: 'মাটি' must NOT match 'ঢালাই (...পোড়ামাটি)'
  const mkBox = (text) => {
    const cb = { checked: false, getAttribute: () => 'false', click() { this.checked = !this.checked; }, dispatchEvent() {} };
    return {
      cb,
      querySelector: (sel) => (sel === 'label' ? { textContent: text } : (sel === 'input[type="checkbox"]' ? cb : null)),
    };
  };
  const dhalaiBox = mkBox('ঢালাই (সিমেন্ট/কংক্রিট/ইট /পোড়ামাটি)');
  const matiBox = mkBox('মাটি');
  const fakeFloorCol = {
    closest: () => null,
    querySelector: (sel) => (sel === 'label' ? { textContent: 'মেঝে বা ফ্লোর কি দিয়ে তৈরী' } : null),
    querySelectorAll: () => [dhalaiBox, matiBox],
  };
  const fakePanel = { querySelectorAll: () => [fakeFloorCol] };
  bmSandbox.setPortalMultiCheckboxes(fakePanel, ['মেঝে বা ফ্লোর'], ['মাটি'], true);
  assert.equal(dhalaiBox.cb.checked, false, 'মাটি must NEVER falsely check ঢালাই (...পোড়ামাটি)');
  assert.equal(matiBox.cb.checked, true, 'মাটি must check মাটি');
});

test('Post-verification Step 0 readonly NID guard, Step 5/8 option parity & option normalization', () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(oaHtml, /value="নিরক্ষর"/);
  assert.match(oaHtml, /value="স্বামী নেই\/ প্রযোজ্য নয়"/);
  assert.match(oaHtml, /value="০\.৫০ একর বা তার কম"/);
  assert.match(oaHtml, /value="পিট\/গর্ত"/);

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /function getVisiblePortalDocDigits\(/);
  assert.match(bmSrc, /step8ValAliases/);
  assert.match(bmSrc, /selectVuetifyRadio\(accRadioGroup, targetKeywords, \{ force: true \}\)/);

  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'normalizeLabelForMatch',
    'resolveFieldSpec',
    'matchesLabelSpec',
    'isFillableTextInput',
    'collectTabFieldEntries',
    'findEntryByKeywords',
    'normOptionText',
    'FC_FIELD_SPECS',
    'getVisiblePortalDocDigits',
  ]);
  const sandbox = createSandbox({
    document: { getElementById: () => null },
  });
  vm.runInContext(code, sandbox);

  // 'হ্যাঁ' (with chandrabindu) and 'হ্যা' (portal Step 5 DOM) must normalize equally
  assert.equal(sandbox.normOptionText('হ্যাঁ'), sandbox.normOptionText('হ্যা'));

  // Simulate post-verification tab="0" where #input-1148 has readonly="readonly" inside .v-input--is-readonly
  const readonlyNidInput = {
    type: 'text',
    disabled: false,
    readOnly: true,
    value: '7804207358',
    placeholder: '',
    getAttribute: () => '',
    closest: (sel) => (sel.includes('v-input--is-readonly') ? {} : null),
  };
  const labelNid = {
    htmlFor: 'input-1148',
    textContent: 'জাতীয় পরিচিতি নম্বর*',
    closest: () => null,
  };
  const nidVInput = {
    classList: { contains: (cls) => cls === 'v-input--is-readonly' },
    closest: (sel) => (sel.includes('v-radio') ? null : {}),
    querySelectorAll: (sel) => (sel === 'label' ? [labelNid] : (sel === 'input, textarea' ? [readonlyNidInput] : [])),
    querySelector: () => null,
  };
  const fakeTab0 = {
    contains: () => true,
    querySelectorAll: (sel) => (sel === '.v-input' ? [nidVInput] : []),
  };
  sandbox.document.getElementById = (id) => (id === 'input-1148' ? readonlyNidInput : null);

  assert.equal(sandbox.getVisiblePortalDocDigits(fakeTab0), '7804207358');
});

test('Step 2 (ব্যক্তিগত তথ্য / tab="1") 9-field detection, quirk-safe matching & default override', () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(oaHtml, /id="s2Nationality"/);
  assert.match(oaHtml, /id="s2Age"/);
  assert.match(oaHtml, /পিতার নাম \(ইংরেজি ALL CAPS\)\*/);
  assert.match(oaHtml, /মাতার নাম \(ইংরেজি ALL CAPS\)\*/);

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /respectUserOnly: true/);
  assert.match(bmSrc, /const nationality = val\(\['জাতীয়তা', 'জাতীয়তা'\]\);/);

  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'normalizeMobileNumber',
    'normalizeLabelForMatch',
    'resolveFieldSpec',
    'matchesLabelSpec',
    'isFillableTextInput',
    'collectTabFieldEntries',
    'findEntryByKeywords',
    'FC_FIELD_SPECS',
    'readStep2FieldState',
  ]);
  const elementsById = new Map();
  const sandbox = createSandbox({
    document: { getElementById: (id) => elementsById.get(id) || null },
  });
  vm.runInContext(code, sandbox);

  const makeTextCol = (id, labelText, val, readonly = false) => {
    const inp = {
      type: 'text',
      disabled: false,
      readOnly: readonly,
      value: val,
      placeholder: '',
      getAttribute: () => '',
      closest: (sel) => (readonly && sel.includes('v-input--is-readonly') ? {} : null),
    };
    elementsById.set(id, inp);
    const lbl = { htmlFor: id, textContent: labelText, closest: () => null };
    const vi = {
      classList: { contains: (cls) => readonly && cls === 'v-input--is-readonly' },
      closest: (sel) => (sel.includes('v-radio') ? null : col),
      querySelectorAll: (sel) => (sel === 'input, textarea' ? [inp] : []),
      querySelector: () => null,
    };
    const col = {
      contains: () => true,
      querySelectorAll: (sel) => (sel === '.v-input' ? [vi] : (sel === 'label' ? [lbl] : [])),
    };
    return vi;
  };

  const makeSelectCol = (id, labelText, selectedText) => {
    const inp = { type: 'text', disabled: false, readOnly: true, value: '', placeholder: '', getAttribute: () => '', closest: (sel) => (sel.includes('v-select') && !sel.includes('v-autocomplete') ? {} : null) };
    const lbl = { textContent: labelText, closest: () => null };
    const selValEl = { textContent: selectedText };
    const vi = {
      classList: { contains: (cls) => cls === 'v-select' },
      closest: (sel) => (sel.includes('v-radio') ? null : col),
      querySelectorAll: (sel) => (sel === 'input, textarea' ? [inp] : []),
      querySelector: (sel) => (sel === '.v-select__selection' ? selValEl : null),
    };
    const col = {
      contains: () => true,
      querySelectorAll: (sel) => (sel === '.v-input' ? [vi] : (sel === 'label' ? [lbl] : [])),
    };
    return vi;
  };

  const tab1VInputs = [
    makeTextCol('input-1175', 'পিতার নাম (বাংলা)', 'আবুল কালাম'),
    makeTextCol('input-1177', 'পিতার নাম (ইংরেজি)', 'ABUL KALAM'),
    makeTextCol('input-1179', 'মাতার নাম (বাংলা)', 'আমেনা বেগম'),
    makeTextCol('input-1181', 'মাতার নাম (ইংরেজি)', 'AMENA BEGUM'),
    makeTextCol('input-1183', 'মোবাইল নম্বর ', '01712345678'),
    makeSelectCol('input-1517', 'বৈবাহিক অবস্থা', 'বিবাহিত'),
    makeSelectCol('input-1185', 'ধর্ম', 'ইসলাম'),
    makeTextCol('input-1189', 'জাতীয়তা', 'বাংলাদেশী', true),
    makeTextCol('input-1191', 'বয়স', '২৬', true),
  ];
  const fakeTab1 = {
    contains: () => true,
    querySelectorAll: (sel) => (sel === '.v-input' ? tab1VInputs : []),
  };

  const st = sandbox.readStep2FieldState(fakeTab1);
  assert.equal(st.fatherBn, 'আবুল কালাম');
  assert.equal(st.fatherEn, 'ABUL KALAM');
  assert.equal(st.motherBn, 'আমেনা বেগম');
  assert.equal(st.motherEn, 'AMENA BEGUM');
  assert.equal(st.mobile, '01712345678');
  assert.equal(st.marital, 'বিবাহিত');
  assert.equal(st.religion, 'ইসলাম');
  assert.equal(st.nationality, 'বাংলাদেশী');
  assert.equal(st.age, '২৬');
  assert.equal(st.doneCount, 7);
  assert.equal(st.totalDetected, 9);
});

test('Step 3 (ছবি ও সনাক্তকরণ / tab="9") 3-slot inspection, auto-attach & 600x400/200KB guards', async () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(oaHtml, /id="prevPhotoMeta"/);
  assert.match(oaHtml, /id="prevSignatureMeta"/);
  assert.match(oaHtml, /id="prevHouseMeta"/);
  assert.match(oaHtml, /accept="image\/jpeg,image\/jpg,image\/png(?:,image\/webp)?,\.jpg,\.jpeg,\.png(?:,\.webp)?"/);

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /function fitDataUrlForPortalSlot\(/);
  assert.match(bmSrc, /function attachActiveAppMediaToTab9\(/);
  assert.match(bmSrc, /id: 'house_image'.*maxW: 600, maxH: 400/);

  const code = extractDeclCode(bmSrc, [
    'toBnDigits',
    'inspectMediaSlot',
    'inspectSection3Media',
    'attachActiveAppMediaToTab9',
  ]);

  const mkSlot = (previewCls, remoteUrl, pct, inputId) => {
    const inp = { id: inputId, files: [] };
    const imgDiv = { style: { backgroundImage: remoteUrl ? `url("${remoteUrl}")` : '' } };
    const progBar = { getAttribute: (a) => (a === 'aria-valuenow' ? String(pct) : null) };
    const col = {
      textContent: previewCls,
      querySelector: (sel) => {
        if (sel === '.v-image__image') return imgDiv;
        if (sel.includes('aria-valuenow')) return progBar;
        return null;
      },
    };
    inp.closest = () => col;
    const preview = {
      querySelector: (sel) => (sel === '.v-image__image' ? imgDiv : null),
      closest: (sel) => (sel === '.fc-pmt-multi-grid' ? null : col),
    };
    return { inp, preview };
  };

  const sPhoto = mkSlot('.fc-photo-preview', 'https://familycard-api.bhata.gov.bd/cloud/a.jpg', 100, 'image');
  const sSig = mkSlot('.fc-signature-preview', 'https://familycard-api.bhata.gov.bd/cloud/b.jpg', 100, 'signature');
  const sHouse = mkSlot('.fc-house-preview', '', 0, 'house_image');
  const slotById = { image: sPhoto, signature: sSig, house_image: sHouse };

  const attachedCalls = [];
  const sandbox = createSandbox({
    activeLockedMedia: {
      photoData: 'data:image/jpeg;base64,AAA',
      signatureData: 'data:image/jpeg;base64,BBB',
      houseData: 'data:image/jpeg;base64,CCC',
    },
    applyDataUrlToFileInput: async (target, _url, fname, opts) => {
      attachedCalls.push({ id: target.id, fname, opts });
      return true;
    },
    document: {
      getElementById: (id) => slotById[id]?.inp || null,
      querySelector: () => null,
    },
  });
  vm.runInContext(code, sandbox);

  const fakeTab9 = {
    querySelector: (sel) => {
      if (sel === '#image') return sPhoto.inp;
      if (sel === '#signature') return sSig.inp;
      if (sel === '#house_image') return sHouse.inp;
      if (sel === '.fc-photo-preview') return sPhoto.preview;
      if (sel === '.fc-signature-preview') return sSig.preview;
      if (sel === '.fc-house-preview') return sHouse.preview;
      return null;
    },
    querySelectorAll: (sel) => (sel === 'input[type="file"]' ? [sPhoto.inp, sSig.inp, sHouse.inp] : []),
  };

  const state = sandbox.inspectSection3Media(fakeTab9);
  assert.equal(state.photo.ok, true);
  assert.equal(state.signature.ok, true);
  assert.equal(state.house.status, 'missing');
  assert.equal(state.completedCount, 2);

  // Non-force auto-attach MUST skip already-uploaded #image & #signature and ONLY attach missing #house_image with 600x400 limits
  const attachedCount = await sandbox.attachActiveAppMediaToTab9(fakeTab9, { force: false });
  assert.equal(attachedCount, 1);
  assert.equal(attachedCalls.length, 1);
  assert.equal(attachedCalls[0].id, 'house_image');
  assert.equal(attachedCalls[0].opts.maxW, 600);
  assert.equal(attachedCalls[0].opts.maxH, 400);
});

test('Bookmarklet queue groups dates, displays household/submission state, and rejects noncompliant media fallbacks', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const queueCode = extractDeclCode(bmSrc, [
    'getQueueTimestamp',
    'getQueueDateInfo',
    'formatQueueCount',
    'getLockedAppHouseholdCounts',
    'getQueueStatusDisplay',
  ]);
  const queueSandbox = createSandbox({
    Intl,
    normalizeDigits: (value) => String(value),
    normalizeBn: (value) => String(value),
    toBnDigits: (value) => String(value).replace(/\d/g, (digit) => '০১২৩৪৫৬৭৮৯'[Number(digit)]),
    countMinorMembers: () => null,
  });
  vm.runInContext(queueCode, queueSandbox);

  const submittedAt = Date.parse('2024-01-01T18:30:00Z');
  assert.equal(queueSandbox.getQueueTimestamp({ queueStatus: 'submitted', submittedAtMs: submittedAt }), submittedAt);
  assert.equal(queueSandbox.getQueueDateInfo(submittedAt).key, '2024-01-02');
  const counts = queueSandbox.getLockedAppHouseholdCounts({
    payload: {
      step1: { gender: 'নারী' },
      step5: { totalMembers: 4, maleCount: 2, femaleCount: 2, transCount: 0 },
      step8_eligibility: { children_count: 2 },
      step9_members: [],
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(counts)), {
    total: '৪', male: '২', female: '২', trans: '০', children: '২',
  });
  assert.equal(
    queueSandbox.getQueueStatusDisplay({ queueStatus: 'in_progress' }, { syncState: 'pending' }).label,
    'সাবমিট হয়েছে · সার্ভার সিঙ্ক বাকি',
  );
  assert.equal(
    queueSandbox.getQueueStatusDisplay({ queueStatus: 'in_progress' }, { syncState: 'failed', lastError: 'HTTP 404' }).detail,
    'HTTP 404',
  );

  let pendingStorage = '';
  let syncAttempt = 0;
  const submissionSandbox = createSandbox({
    navigator: { onLine: true },
    localStorage: {
      getItem: () => pendingStorage,
      setItem: (_key, value) => { pendingStorage = value; },
    },
    safeJsonParse: (value, fallback) => {
      try { return JSON.parse(value || 'null') ?? fallback; } catch (_) { return fallback; }
    },
    callAppsApi: async () => {
      syncAttempt++;
      return syncAttempt === 1
        ? { ok: false, status: 503, json: { error: 'temporary outage' } }
        : { ok: true, status: 200, json: { success: true } };
    },
  });
  vm.runInContext(
    `var PENDING_SUBMITTED_APPS_KEY = 'pending'; var isFlushingPendingSubmitted = false;\n${extractDeclCode(bmSrc, [
      'queuePendingSubmittedApp',
      'getPendingSubmittedApps',
      'flushPendingSubmittedApps',
    ])}`,
    submissionSandbox,
  );
  assert.equal(submissionSandbox.queuePendingSubmittedApp({ appId: 'app-1' }), true);
  await submissionSandbox.flushPendingSubmittedApps();
  assert.equal(submissionSandbox.getPendingSubmittedApps()[0].syncState, 'pending');
  assert.equal(submissionSandbox.getPendingSubmittedApps()[0].attempts, 1);
  await submissionSandbox.flushPendingSubmittedApps();
  assert.deepEqual(JSON.parse(JSON.stringify(submissionSandbox.getPendingSubmittedApps())), []);

  const successfulCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toDataURL: () => 'data:image/jpeg;base64,AAAA',
  };
  class MockImage {
    set src(_value) {
      this.naturalWidth = 1200;
      this.naturalHeight = 800;
      this.onload();
    }
  }
  const mediaSandbox = createSandbox({
    Image: MockImage,
    document: { createElement: () => successfulCanvas },
  });
  vm.runInContext(extractDeclCode(bmSrc, ['fitDataUrlForPortalSlot']), mediaSandbox);
  const fitted = await mediaSandbox.fitDataUrlForPortalSlot(
    'data:image/png;base64,AAAA', 600, 400, 190 * 1024, { cropAspect: 1.5 },
  );
  assert.match(fitted, /^data:image\/jpeg;base64,/);
  assert.deepEqual([successfulCanvas.width, successfulCanvas.height], [600, 400]);

  const nonJpegCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toDataURL: () => 'data:image/png;base64,AAAA',
  };
  const nonJpegSandbox = createSandbox({
    Image: MockImage,
    document: { createElement: () => nonJpegCanvas },
  });
  vm.runInContext(extractDeclCode(bmSrc, ['fitDataUrlForPortalSlot']), nonJpegSandbox);
  await assert.rejects(
    nonJpegSandbox.fitDataUrlForPortalSlot('data:image/png;base64,AAAA', 600, 400, 190 * 1024, { cropAspect: 1.5 }),
  );

  const oversizedCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toDataURL: () => `data:image/jpeg;base64,${'A'.repeat(260000)}`,
  };
  const oversizedSandbox = createSandbox({
    Image: MockImage,
    document: { createElement: () => oversizedCanvas },
  });
  vm.runInContext(extractDeclCode(bmSrc, ['fitDataUrlForPortalSlot']), oversizedSandbox);
  await assert.rejects(
    oversizedSandbox.fitDataUrlForPortalSlot('data:image/png;base64,AAAA', 600, 400, 190 * 1024, { cropAspect: 1.5 }),
  );
  assert.match(bmSrc, /data-tq-filter="sync_pending"/);
  assert.match(bmSrc, /r && r\.ok && r\.json\?\.success === true/);
});

test('Step 4 (যোগাযোগের তথ্য / tab="2") 19-field detection, Same-as-Collection default ON/OFF & full permanent mirroring', async () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  ['s4PermDivision', 's4PermDistrict', 's4PermUpazila', 's4PermUnion', 's4PermWard', 's4PermPostcode', 's4PermVillage', 's4PermModeBadge'].forEach((id) => {
    assert.match(oaHtml, new RegExp(`id="${id}"`), `Clone missing ${id}`);
  });

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /fc_s4_perm_same_default/);
  assert.match(bmSrc, /async function syncPermanentAddressFromCollection\(/);
  assert.match(bmSrc, /data-s4-act="toggle-perm-same"/);

  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'safeJsonParse',
    'isPanelActiveVisible',
    'getSavedAddressConfig',
    'saveAddressConfig',
    'updateVillageSelectDropdown',
    'isNodeBetweenInOrder',
    'getSection4AddressElements',
    'isS4CheckboxChecked',
    'setS4CheckboxState',
    'syncAddressDropdownMap',
    'syncPermanentAddressFromCollection',
  ]);

  const storage = {};
  let permPostVal = '';
  let permVilVal = '';
  let permChecked = false;
  let permDistrictSel = '';

  const chipCollection = { textContent: 'ফ্যামিলি কার্ড তথ্য সংগ্রহের ঠিকানা', children: [] };
  const chipPerm = { textContent: 'স্থায়ী ঠিকানা', children: [] };

  const mkSelCol = (lbl, val, isDst = false) => ({
    children: [],
    _lbl: lbl,
    _val: val,
    _isDst: isDst,
    querySelector: (sel) => {
      if (sel === 'label') return { textContent: lbl };
      if (sel === '.v-select') return {};
      if (sel === '.v-select__selection') return { textContent: isDst ? permDistrictSel : val };
      return null;
    },
  });

  const colPostInp = {
    type: 'text', disabled: false, readOnly: false, value: '৭৭২১',
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড *' }) } : null),
  };
  const colVilInp = {
    type: 'text', disabled: false, readOnly: false, value: 'চর কলিমহর',
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং, রোড নং, ব্লক নং, সেকশন *' }) } : null),
  };
  const permCb = {
    type: 'checkbox',
    get checked() { return permChecked; },
    getAttribute: () => (permChecked ? 'true' : 'false'),
    click() { permChecked = !permChecked; },
    dispatchEvent() {},
    closest: () => null,
  };
  const permPostInp = {
    type: 'number', disabled: false, readOnly: false,
    get value() { return permPostVal; },
    set value(v) { permPostVal = v; },
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড *' }) } : null),
  };
  const permVilInp = {
    type: 'text', disabled: false, readOnly: false,
    get value() { return permVilVal; },
    set value(v) { permVilVal = v; },
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং, রোড নং, ব্লক নং, সেকশন *' }) } : null),
  };

  const colDist = mkSelCol('জেলা *', 'রাজবাড়ী', false);
  const permDist = mkSelCol('জেলা *', '', true);
  const orderedNodes = [chipCollection, colDist, colPostInp, colVilInp, chipPerm, permCb, permDist, permPostInp, permVilInp];

  const fakeTab2 = {
    children: orderedNodes,
    classList: { contains: () => true },
    getAttribute: () => 'true',
    style: {},
    querySelectorAll: (sel) => {
      if (sel.includes('.v-chip')) return [chipCollection, chipPerm];
      if (sel.includes('input:not([type="hidden"])')) return [colPostInp, colVilInp, permCb, permPostInp, permVilInp];
      if (sel.includes('.col')) return [colDist, permDist];
      return [];
    },
    querySelector: (sel) => (sel === 'input[type="checkbox"]' ? permCb : null),
  };

  const sandbox = createSandbox({
    savedVillageList: [],
    savedDefaultVillage: '',
    savedPostcode: '7721',
    inputPostcode: null,
    selectVillage: null,
    updateBmQuickChips: () => {},
    isElementVisible: () => true,
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    document: {
      body: { children: [fakeTab2] },
      getElementById: () => null,
      querySelector: (sel) => (sel.includes('"2"') ? fakeTab2 : null),
      querySelectorAll: () => [],
    },
    setReactiveValue: (el, val) => { el.value = val; return true; },
    selectSingleVuetifyOption: async (col, cands) => {
      if (col._isDst) permDistrictSel = cands[0];
      return true;
    },
    Event: class Event { constructor(t) { this.type = t; } },
  });
  vm.runInContext(code, sandbox);

  // Default permSameDefault MUST be ON (true) even before user toggles anything
  assert.equal(sandbox.getSavedAddressConfig().permSameDefault, true);

  // User can turn OFF & back ON
  sandbox.saveAddressConfig({ permSameDefault: false });
  assert.equal(sandbox.getSavedAddressConfig().permSameDefault, false);
  sandbox.saveAddressConfig({ permSameDefault: true });
  assert.equal(sandbox.getSavedAddressConfig().permSameDefault, true);

  // syncPermanentAddressFromCollection MUST check permSame, normalize Bengali digits -> ASCII 7721 for type="number", mirror village & copy dropdowns
  await sandbox.syncPermanentAddressFromCollection(fakeTab2, { force: true });
  assert.equal(permChecked, true);
  assert.equal(permPostVal, '7721');
  assert.equal(permVilVal, 'চর কলিমহর');
  assert.equal(permDistrictSel, 'রাজবাড়ী');
});

test('Step 5 (ফ্যামিলি কার্ড অনুযায়ী বিস্তারিত / tab="3"): detects all 8 live fields, supports abroadTrans & না MFS option', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const htmlSrc = readRepoFile('public/online-application-family-card/index.html');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');

  const code = extractDeclCode(bmSrc, [
    'SECTION5_FIELD_SPECS',
    'getSection5Elements',
    'NEGATIVE_MFS_OPTIONS',
    'resolveMfsCandidates',
  ]);

  const labels = [
    'পরিবারে পুরুষ সদস্য সংখ্যা *',
    'পরিবারে  নারী সদস্য সংখ্যা *',
    'পরিবারে হিজড়া সদস্য সংখ্যা *',
    'সমাজসেবা অধিদপ্তর থেকে কোন প্রশিক্ষণ বা আর্থিক সুবিধা গ্রহণ করেছেন *',
    'খানা প্রধানের প্রদত্ত মোবাইল নাম্বারটি  নিম্নবর্ণিত মোবাইল ব্যাংকিং-এ কোন হিসাব নম্বর আছে কি? *',
    'বিদেশে বসবাসরত পরিবারের পুরুষ সদস্য সংখ্যা *',
    'বিদেশে বসবাসরত পরিবারের মহিলা সদস্য সংখ্যা *',
    'বিদেশে বসবাসরত পরিবারের হিজড়া সদস্য সংখ্যা *',
  ];

  const cols = labels.map((lbl, idx) => {
    const inp = { id: `input-${1543 + idx * 4}`, value: '', type: 'text', getAttribute: (a) => (a === 'readonly' ? 'readonly' : null) };
    const col = {
      _label: lbl,
      querySelector: (sel) => {
        if (sel.includes('label')) return { innerText: lbl, textContent: lbl };
        if (sel.includes('.v-select__selection')) return null;
        if (sel.includes('input')) return inp;
        return null;
      },
      closest: (sel) => (sel === '.fc-pmt-multi-grid' ? null : col),
    };
    return col;
  });

  const fakeTab3 = {
    querySelectorAll: (sel) => {
      if (sel.includes('.col') || sel.includes('.v-input')) return cols;
      return [];
    },
  };

  const sandbox = createSandbox({
    isElementVisible: () => true,
    isPanelActiveVisible: () => true,
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    document: {
      querySelector: (sel) => (sel.includes('"3"') ? fakeTab3 : null),
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(code, sandbox);

  const detected = sandbox.getSection5Elements();
  assert.deepEqual(
    Object.keys(detected.cols).sort(),
    ['abroadFemale', 'abroadMale', 'abroadTrans', 'female', 'male', 'mfs', 'training', 'trans']
  );

  // 'না' MUST be in NEGATIVE_MFS_OPTIONS and resolveMfsCandidates('না') should include 'না' first
  assert.equal(sandbox.NEGATIVE_MFS_OPTIONS.includes('না'), true);
  assert.equal(sandbox.resolveMfsCandidates('না')[0], 'না');

  // applyActiveAppForVisibleTabs tab="3" MUST forward abroadTrans in overrides
  assert.match(bmSrc, /addOv\('abroadTrans',\s*p\.step5\.abroadTrans\)/);

  // Clone form index.html and app.js MUST include Step 5 abroadTrans (#s5AbroadTrans) and 'না' MFS option
  assert.match(htmlSrc, /id="s5AbroadTrans"/);
  assert.match(htmlSrc, /<option value="না">না<\/option>/);
  assert.match(appSrc, /abroadTrans:\s*Number\(\$\('s5AbroadTrans'\)\?\.value \|\| 0\)/);
  assert.match(appSrc, /'s5AbroadTrans'/);
});

test('Step 6 (ব্যাংক/এমএফএস তথ্য / tab="4"): detects all 5 live elements, v-autocomplete branch & bank default parity', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const htmlSrc = readRepoFile('public/online-application-family-card/index.html');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');

  const code = extractDeclCode(bmSrc, [
    'DEFAULT_BANK_BRANCH',
    'getDefaultBankBranch',
    'looseBranchKey',
    'branchMatches',
    'getSection6BankElements',
    'readSection6BranchState',
    'isSelectedBranchMatch',
    'inspectSection6Bank',
  ]);

  const radioBank = {
    querySelector: (sel) => (sel === 'label' ? { textContent: 'ব্যাংক অ্যাকাউন্ট' } : null),
    textContent: 'ব্যাংক অ্যাকাউন্ট',
  };
  const accGroup = {
    id: 'account_type',
    querySelectorAll: (sel) => (sel.includes('.v-radio') ? [radioBank] : []),
  };
  const ownSelect = {
    querySelector: (sel) => (sel.includes('.v-select__selection') ? { textContent: 'নিজ' } : null),
  };
  const bankSelect = {
    classList: { contains: (c) => c === 'v-input--is-disabled' },
    querySelector: (sel) => {
      if (sel.includes('input[disabled]')) return { disabled: true };
      if (sel.includes('.v-select__selection')) return { textContent: 'সোনালী ব্যাংক' };
      return null;
    },
  };
  const branchAutocomplete = {
    classList: { contains: (c) => c === 'v-autocomplete' || c === 'v-input--is-dirty' },
    dataset: {},
    querySelector: (sel) => {
      if (sel.includes('.v-select__selection')) return null;
      if (sel.includes('input[type="hidden"]')) return { value: '7680' };
      if (sel.includes('input:not([type="hidden"])') || sel === 'input') return { id: 'input-1523', value: 'মাছপাড়া শাখা' };
      return null;
    },
  };
  const emailInp = { id: 'input-1315', type: 'email', value: '' };

  const cols = [
    { querySelector: () => null, querySelectorAll: () => [] },
    { querySelector: (sel) => (sel === 'label' ? { textContent: 'অ্যাকাউন্টের মালিকানা *' } : sel === '.v-select' ? ownSelect : null) },
    { querySelector: (sel) => (sel === 'label' ? { textContent: 'ব্যাংকের নাম *' } : sel === '.v-select' ? bankSelect : null) },
    { querySelector: (sel) => (sel === 'label' ? { textContent: 'ব্যাংক শাখার নাম *' } : sel.includes('.v-autocomplete') ? branchAutocomplete : null) },
    { querySelector: (sel) => (sel === 'label' ? { textContent: 'ইমেইল (যদি থাকে)' } : sel.includes('input') ? emailInp : null) },
  ];

  const fakeTab4 = {
    querySelector: (sel) => {
      if (sel === '#account_type') return accGroup;
      if (sel.includes('.v-radio.v-item--active')) return { textContent: 'ব্যাংক অ্যাকাউন্ট' };
      return null;
    },
    querySelectorAll: (sel) => (sel.includes('.col') ? cols : []),
  };

  const sandbox = createSandbox({
    normalizeBn: (s) => String(s || '').replace(/[\u09DC\u09DD\u09DF]/g, (ch) => ({ 'ড়': 'ড়', 'ঢ়': 'ঢ়', 'য়': 'য়' }[ch] || ch)).replace(/\s+/g, ' ').trim(),
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      querySelector: (sel) => (sel.includes('"4"') ? fakeTab4 : null),
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(code, sandbox);

  const elems = sandbox.getSection6BankElements();
  assert.ok(elems);
  assert.equal(elems.hasBankRadio, true);
  assert.equal(elems.hasMfsRadio, false);
  assert.equal(elems.bankNameDisabled, true);
  assert.equal(elems.ownershipSelect, ownSelect);
  assert.equal(elems.bankNameSelect, bankSelect);
  assert.equal(elems.branchSelect, branchAutocomplete);
  assert.equal(elems.emailInput, emailInp);

  const status = sandbox.inspectSection6Bank();
  assert.equal(status.isBankAccount, true);
  assert.equal(status.ownershipOk, true);
  assert.equal(status.branchOk, true);
  assert.equal(status.branchHidden, '7680');
  assert.equal(status.allValid, true);

  // When MFS radio is absent on portal, applyActiveAppForVisibleTabs must still fill bank branch
  assert.match(bmSrc, /const effectiveUseBank = Boolean\(eff6\.isBankAccount && \(elems\?\.hasMfsRadio \|\| Boolean\(elems\?\.branchSelect\)\)\)/);

  // Clone form index.html and app.js default s6AccountType to 'ব্যাংক অ্যাকাউন্ট'
  assert.match(htmlSrc, /<select id="s6AccountType">\s*<option value="ব্যাংক অ্যাকাউন্ট">/);
  assert.match(appSrc, /\$\('s6AccountType'\)\.value = 'ব্যাংক অ্যাকাউন্ট';/);
  assert.match(appSrc, /function updateStep6Badge\(\)/);
});

test('Step 7 (যোগ্যতার অন্যান্য তথ্য / tab="5"): covers all 21 fillable dropdowns, 2 multi-grids & smart cross-field rules', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');

  const code = extractDeclCode(bmSrc, [
    'standardizeDate',
    'normOptionText',
    'countMinorMembers',
    'mapMemberEduToStep7Bucket',
    'resolveHeadAgeBand',
    'resolveSmartSpouseEducation',
    'getSection7Rules',
    'selectSingleVuetifyOption',
    'inspectSection7Eligibility',
  ]);

  const sandbox = createSandbox({
    normalizeDigits: (s) => String(s || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)),
    toBnDigits: (n) => String(n).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]),
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    safeJsonParse: (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } },
    trackSection5Data: () => ({ totalCount: 5, abroadMale: 1, abroadFemale: 0, abroadTrans: 0, filledCount: 8 }),
    localStorage: { getItem: () => null },
    document: { querySelector: () => null, querySelectorAll: () => [] },
  });
  vm.runInContext(code, sandbox);

  const rules = sandbox.getSection7Rules(
    { totalCount: 5, abroadMale: 1, abroadFemale: 0, abroadTrans: 0 },
    { maritalStatus: 'বিধবা', minorCount: 2 }
  );
  assert.equal(rules.length, 23);

  const byKey = Object.fromEntries(rules.map((r) => [r.key, r]));
  assert.equal(byKey.household_members.candidates[0], '৫');
  assert.equal(byKey.children_count.candidates[0], '২');
  assert.equal(byKey.spouse_education.candidates[0], 'স্বামী নেই/ প্রযোজ্য নয়');
  assert.equal(byKey.toilet_type.candidates[0], 'পিট/গর্ত');
  assert.equal(byKey.total_land.candidates[0], '০.৫০ একর বা তার কম');
  assert.equal(byKey.rooms_val.candidates[0], '৩');
  assert.equal(byKey.foreign_remittance.candidates[0], 'হ্যা');

  // Disabled field (e.g. খানার প্রধানের বয়স) MUST be skipped safely
  const disabledCol = {
    classList: { contains: (c) => c === 'v-input--is-disabled' },
    querySelector: () => ({ disabled: true }),
    dataset: {},
  };
  assert.equal(await sandbox.selectSingleVuetifyOption(disabledCol, ['২৫-৩০ বছর']), false);

  // inspectSection7Eligibility detects fuel vs LPG mismatch when non-LPG fuel has non-zero LPG kg
  const makeSelectCol = (lbl, val) => ({
    closest: (s) => (s === '.fc-pmt-multi-grid' ? null : this),
    querySelector: (sel) => {
      if (sel === 'label') return { textContent: lbl };
      if (sel === '.v-select') return {};
      if (sel === '.v-select__selection') return { textContent: val };
      return null;
    },
  });
  const fakeTab5 = {
    querySelectorAll: () => [
      makeSelectCol('রান্নার জ্বালানির প্রধান উপকরণ কি *', 'খড়/পাতা/তুষ/ভূষি'),
      makeSelectCol('এলপিজি গ্যাস ব্যবহারের পরিমান *', '১২ কেজি'),
    ],
  };
  const insp = sandbox.inspectSection7Eligibility(fakeTab5);
  assert.equal(insp.issues.some((x) => x.includes('এলপিজি না হলে')), true);

  // tab="5" queue sync MUST override default portal values cleanly (respectNonEmpty: false) & app.js includes smart sync helpers
  assert.match(bmSrc, /respectNonEmpty:\s*false,\s*ignoreUserGuard:\s*forceRefill/);
  assert.match(appSrc, /function syncSmartStep8Marital\(\)/);
  assert.match(appSrc, /function syncSmartStep8Children\(\)/);
  assert.match(appSrc, /function updateStep8Badge\(\)/);
});

test('Step 8 (ফ্যামিলি সদস্য / tab="6"): safe education label matching, infant vs school-age rules, self-card sync & age scanning', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');

  const code = extractDeclCode(bmSrc, [
    'standardizeDate',
    'normOptionText',
    'computeExactAgeFromDob',
    'scanFamilyMembers',
  ]);

  const selfCard = {
    classList: { contains: (c) => c === 'fm-member-card--self' },
    textContent: 'সদস্য - ১ (নিজ)',
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const makeDepCard = (rel, gender, age) => ({
    classList: { contains: () => false },
    textContent: 'সদস্য - ২',
    _rel: rel,
    _gender: gender,
    _age: age,
    querySelectorAll: (sel) => {
      if (sel === '.v-select') {
        const sRel = {
          closest: () => ({ querySelector: () => ({ textContent: 'সম্পর্ক *' }) }),
          querySelector: () => ({ textContent: rel }),
        };
        const sGen = {
          closest: () => ({ querySelector: () => ({ textContent: 'লিঙ্গ *' }) }),
          querySelector: () => ({ textContent: gender }),
        };
        return [sRel, sGen];
      }
      return [];
    },
    querySelector: () => null,
  });

  const depChild = makeDepCard('পুত্র', 'পুরুষ', '১০');
  const cards = [selfCard, depChild];

  const sandbox = createSandbox({
    lastExtractedData: { gender: 'নারী' },
    normalizeDigits: (s) => String(s || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)),
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    findLabelVal: (sc, kws) => {
      if (sc === depChild && kws.some((k) => k.includes('বয়স') || k.includes('বয়স'))) return '১০';
      return '';
    },
    document: {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('.fm-member-card') ? cards : []),
    },
  });
  vm.runInContext(code, sandbox);

  const scanned = sandbox.scanFamilyMembers();
  assert.equal(scanned.totalMembers, 2);
  assert.equal(scanned.actualFemale, 1);
  assert.equal(scanned.actualMale, 1);
  assert.equal(scanned.membersDetail[1].age, 10);

  // Verify bugfixes & smart automation rules in bookmarklet.js and app.js
  assert.match(bmSrc, /selectCardDropdown\(\['শিক্ষাগত', 'শিক্ষা'\], eduAliasCandidates\(data\.education\), \{ exclude: \['শিক্ষার্থী', 'শিক্ষক'\] \}\)/);
  assert.match(bmSrc, /isInfant = sig\.age !== null && sig\.age < 5/);
  assert.match(bmSrc, /isSchoolAge = sig\.age !== null && sig\.age >= 5 && sig\.age <= 18/);
  assert.match(bmSrc, /const targetMembers = appMembers\.filter\(\(m\) => !isSelfMemberEntry\(m\)\)/);
  assert.match(bmSrc, /religion: m\.religion \|\| p\.step2\?\.religion \|\| 'ইসলাম'/);
  assert.match(appSrc, /function smartSyncMemberEntry\(m, changedField\)/);
});

test('Step 9 (অর্থ ব্যবহার / tab="10"): detects 9 money fields, guarantees 2500 exact balancing on overflow & smart AI distribution', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');
  const htmlSrc = readRepoFile('public/online-application-family-card/index.html');

  const moneyCode = extractDeclCode(bmSrc, [
    'MONEY_BUCKET_KEYS',
    'balanceMoneyDistributionTo2500',
    'computeAIDemandDistribution',
    'getSection9MoneyElements',
  ]);

  const mkRow = (labelText, value = '0') => {
    const inp = { type: 'number', value, dataset: {} };
    const row = {
      querySelector: (sel) => (sel.includes('input') ? inp : null),
    };
    const lbl = {
      textContent: labelText,
      closest: (sel) => (sel === '.row' ? row : null),
    };
    return { lbl, inp };
  };

  const rows = [
    mkRow('খাদ্য ও ভরণপোষণ'),
    mkRow('স্বাস্থ্য / চিকিৎসা'),
    mkRow('সন্তানের শিক্ষা'),
    mkRow('বাসস্থান / মেরামত'),
    mkRow('পোশাক / বস্ত্র'),
    mkRow('আয়বর্ধক কর্মসূচি'),
    mkRow('সঞ্চয়'),
    mkRow('ঋণ পরিশোধ'),
    mkRow('অন্যান্য'),
    mkRow('মোট বরাদ্দ', '2500'),
  ];

  const tab10Panel = {
    querySelectorAll: () => rows.map((r) => r.lbl),
  };

  const sandbox = createSandbox({
    Event: function Event(t) { this.type = t; },
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    normalizeDigits: (s) => String(s || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)),
    document: {
      querySelector: (sel) => (sel.includes('data-family-card-tab="10"') ? tab10Panel : null),
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(moneyCode, sandbox);

  const detected = sandbox.getSection9MoneyElements();
  assert.ok(detected && detected.fields);
  assert.equal(detected.fields.food, rows[0].inp);
  assert.equal(detected.fields.health, rows[1].inp);
  assert.equal(detected.fields.education, rows[2].inp);
  assert.equal(detected.fields.housing, rows[3].inp);
  assert.equal(detected.fields.clothing, rows[4].inp);
  assert.equal(detected.fields.income, rows[5].inp);
  assert.equal(detected.fields.savings, rows[6].inp);
  assert.equal(detected.fields.debt, rows[7].inp);
  assert.equal(detected.fields.other, rows[8].inp);

  // Balancing down when income is 0 and total exceeds 2500
  const balancedOverflow = sandbox.balanceMoneyDistributionTo2500({
    food: 1500, health: 700, education: 500, housing: 0, clothing: 300, income: 0, savings: 200, debt: 0, other: 100,
  });
  const overflowSum = Object.values(balancedOverflow).reduce((a, b) => a + b, 0);
  assert.equal(overflowSum, 2500);
  assert.equal(balancedOverflow.other, 0);
  assert.equal(balancedOverflow.savings, 0);
  assert.equal(balancedOverflow.clothing, 0);

  // Smart AI distribution across family conditions always equals 2500
  const distBase = sandbox.computeAIDemandDistribution({ totalMembers: 4, hasStudents: false, hasDisabledOrElderly: false });
  assert.equal(distBase.education, 0);
  assert.equal(distBase.food, 600);
  assert.equal(distBase.income, 1200);
  assert.equal(Object.values(distBase).reduce((a, b) => a + b, 0), 2500);

  const distHeavy = sandbox.computeAIDemandDistribution({
    totalMembers: 8, studentCount: 3, hasStudents: true, hasDisabledOrElderly: true, isAgriLabor: true, hasRemittance: false,
  });
  assert.equal(distHeavy.education, 400);
  assert.equal(distHeavy.health, 700);
  assert.equal(distHeavy.food, 700);
  assert.equal(Object.values(distHeavy).reduce((a, b) => a + b, 0), 2500);

  // Verify queue sync respects user edit unless forced, and clone UI has balance button
  assert.match(bmSrc, /applyMoneyDistribution\(s9Elems\.fields, balancedDist, false, \{[\s\S]*forceOverwrite: forceRefill \|\| hasValidAppMoney,[\s\S]*silent: !forceRefill/);
  assert.match(appSrc, /function balanceStep10To2500\(/);
  assert.match(htmlSrc, /id="btnBalanceStep10"/);
});

test('Step 10 (এন্ট্রি ব্যবহারকারীর তথ্য / tab="7"): sibling-label Vuetify inspection, sidebar title map & smart enumerator auto-fill', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');
  const htmlSrc = readRepoFile('public/online-application-family-card/index.html');

  const s10Code = extractDeclCode(bmSrc, [
    'classifyS10FieldRole',
    'resolveS10BoxLabel',
    'inspectSection10EntryUser',
    'getEnumeratorDefaultsForS10',
  ]);

  const mkSiblingField = (labelText, opts = {}) => {
    const inp = {
      value: opts.value || '',
      type: opts.type || 'text',
      tagName: opts.tagName || 'INPUT',
      disabled: Boolean(opts.disabled),
      readOnly: Boolean(opts.readonly),
      required: Boolean(opts.required),
      getAttribute: () => (opts.required ? 'true' : null),
      closest: () => null,
    };
    const lbl = {
      textContent: labelText,
    };
    const vInput = {
      classList: { contains: (c) => (opts.disabled ? c === 'v-input--is-disabled' : false) },
      getAttribute: () => null,
      contains: (node) => node === inp,
      querySelector: (sel) => (sel.includes('input') ? inp : null),
      closest: () => null,
    };
    const wrapper = {
      querySelector: (sel) => (sel.includes('label') ? lbl : null),
    };
    vInput.parentElement = wrapper;
    return { vInput, inp };
  };

  const fName = mkSiblingField('ব্যবহারকারীর নাম *', { value: 'Afridi Hasan Shadhin', readonly: true, disabled: true });
  const fDesig = mkSiblingField('পদবি *', { value: '' });
  const fNote = mkSiblingField('অতিরিক্ত মন্তব্য', { tagName: 'TEXTAREA', value: '' });
  const fDate = mkSiblingField('সংগ্রহের তারিখ *', { value: '' });

  const tab7Panel = {
    querySelectorAll: (sel) => {
      if (sel.includes('[role="radiogroup"]')) return [];
      if (sel.includes('.v-input')) return [fName.vInput, fDesig.vInput, fNote.vInput, fDate.vInput];
      return [];
    },
  };

  const sandbox = createSandbox({
    Event: function Event(t) { this.type = t; },
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    safeJsonParse: (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } },
    localStorage: { getItem: () => null, setItem: () => {} },
    isFreshPortalGps: (loc) => Boolean(loc && typeof loc.lat === 'number'),
    lastCapturedHouseGps: { lat: 23.751234, lng: 89.423456, accuracy: 8 },
    activeLockedApp: { payload: { step11_notes: { notes: 'মাঠ যাচাই সম্পন্ন' } } },
    document: {
      querySelector: (sel) => {
        if (sel.includes('data-family-card-tab="7"')) return tab7Panel;
        if (sel === '.fc-bar__profile-name') return { textContent: 'Afridi Hasan Shadhin' };
        if (sel === '.family-card-sidebar__footer span:last-child') return { textContent: 'ইনুমারেটর' };
        return null;
      },
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(s10Code, sandbox);

  const inspected = sandbox.inspectSection10EntryUser();
  assert.equal(inspected.hasDom, true);
  assert.equal(inspected.totalFields, 4);
  assert.equal(inspected.filledCount, 1);
  assert.equal(inspected.allValid, false);
  assert.deepEqual(Array.from(inspected.missingLabels), ['পদবি', 'সংগ্রহের তারিখ']);
  assert.equal(inspected.fields[0].role, 'name');
  assert.equal(inspected.fields[1].role, 'designation');
  assert.equal(inspected.fields[2].role, 'notes');
  assert.equal(inspected.fields[3].role, 'date');

  const defs = sandbox.getEnumeratorDefaultsForS10();
  assert.equal(defs.name, 'Afridi Hasan Shadhin');
  assert.equal(defs.designation, 'ইনুমারেটর');
  assert.equal(defs.notes, 'মাঠ যাচাই সম্পন্ন');
  assert.equal(defs.gps.lat, 23.751234);

  // Verify sidebar navigation fix, tab7 handler & clone parity
  assert.match(bmSrc, /'7': \['অতিরিক্ত তথ্য', 'এন্ট্রি ব্যবহারকারীর তথ্য', 'ব্যবহারকারী'\]/);
  assert.match(bmSrc, /handleSection10EntryUser\(\);[\r\n\s]+(?:if \(isPanelVis\('11'\)\) )?handleSection11Consent\(\);/);
  assert.match(bmSrc, /data-family-card-tab="7"/);
  assert.match(htmlSrc, /id="s11EntryUser"/);
  assert.match(htmlSrc, /id="btnSmartNoteStep11"/);
  assert.match(appSrc, /entryUser: \(\$\('s11EntryUser'\)\?\.value \|\| ''\)\.trim\(\)/);
});

test('Step 11 (সম্মতি ও ঘোষণা / tab="11"): inspects multiple consent checkboxes, submit fallback selector & reCAPTCHA status safely', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');

  const s11Code = extractDeclCode(bmSrc, [
    'inspectSection11Consent',
    'checkAllSection11ConsentBoxes',
  ]);

  const mkCb = (labelText, initiallyChecked) => {
    let checked = initiallyChecked;
    return {
      el: {
        type: 'checkbox',
        get checked() { return checked; },
        getAttribute: () => (checked ? 'true' : 'false'),
        click: () => { checked = !checked; },
        dispatchEvent: () => {},
        closest: () => ({
          querySelector: () => ({ textContent: labelText }),
        }),
      },
      isChecked: () => checked,
    };
  };

  const cb1 = mkCb('আমি ঘোষণা করছি সকল তথ্য সঠিক', true);
  const cb2 = mkCb('৫টি গাছ লাগানোতে সম্মতি', false);
  const fallbackSubmitBtn = {
    textContent: 'আবেদন দাখিল করুন',
    disabled: true,
    classList: { contains: (c) => c === 'v-btn--disabled' },
  };
  const tab11Panel = {
    querySelectorAll: (sel) => (sel.includes('checkbox') ? [cb1.el, cb2.el] : []),
  };

  const sandbox = createSandbox({
    Event: function Event(t) { this.type = t; },
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    document: {
      querySelector: (sel) => {
        if (sel === '[data-family-card-tab="11"]') return tab11Panel;
        if (sel.includes('recaptcha')) return { className: 'g-recaptcha' };
        return null;
      },
      querySelectorAll: (sel) => (sel.includes('family-card-form-footer') ? [fallbackSubmitBtn] : []),
    },
  });
  vm.runInContext(s11Code, sandbox);

  const before = sandbox.inspectSection11Consent();
  assert.equal(before.hasDom, true);
  assert.equal(before.totalCheckboxes, 2);
  assert.equal(before.checkedCount, 1);
  assert.equal(before.agreed, false);
  assert.equal(before.hasSubmitBtn, true);
  assert.equal(before.submitDisabled, true);
  assert.equal(before.hasRecaptcha, true);
  assert.equal(before.checkbox, cb2.el);

  const clicked = sandbox.checkAllSection11ConsentBoxes(before);
  assert.equal(clicked, 1);
  assert.equal(cb2.isChecked(), true);

  const after = sandbox.inspectSection11Consent();
  assert.equal(after.agreed, true);
  assert.equal(after.checkedCount, 2);
  assert.equal(after.uncheckedCheckboxes.length, 0);

  // Verify blocker jump, auto-agree option & Step 11 clone badge wiring
  assert.match(bmSrc, /fc-s11-jump-blocker/);
  assert.match(bmSrc, /fc_auto_agree_s11/);
  assert.match(appSrc, /badgeStep11/);
  assert.match(appSrc, /\$\('s12Consent'\)\.addEventListener\('change', updateReadinessAndCollect\)/);
});

test('Step 8 live DOM (ফ্যামিলি সদস্য / tab="6"): reads span[value] & disabled DOB, multi-select gov card, exact literacy/illiteracy options & ছেলের বউ inference', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');

  const liveMemberCode = extractDeclCode(bmSrc, [
    'inferGenderFromRelation',
    'findMemberFieldControl',
    'readMemberControlValue',
    'computeExactAgeFromDob',
    'getApplicantProfileSignals',
    'getMemberCardSignals',
    'scanFamilyMembers',
  ]);

  const mkTextCol = (labelText, inpVal = '', spanValue = '', disabled = false) => {
    const inp = { type: 'text', value: inpVal, disabled, readOnly: false, placeholder: labelText.includes('জন্ম তারিখ') ? 'DD/MM/YYYY' : '', closest: () => null };
    const span = spanValue ? { getAttribute: (a) => (a === 'value' ? spanValue : null) } : null;
    const lbl = { textContent: labelText, closest: () => null };
    const col = {
      classList: { contains: () => false },
      closest: () => null,
      querySelectorAll: (sel) => {
        if (sel === 'label') return [lbl];
        if (sel.includes('input')) return [inp];
        return [];
      },
      querySelector: (sel) => {
        if (sel.includes('span[value]')) return span;
        if (sel.includes('input')) return inp;
        if (sel.includes('v-select')) return null;
        if (sel.includes('.v-radio') || sel.includes('radiogroup')) return null;
        return null;
      },
    };
    return col;
  };

  const mkSelectCol = (labelText, values = []) => {
    const lbl = { textContent: labelText, closest: () => null };
    const selNodes = values.map((v) => ({ textContent: v }));
    const col = {
      classList: { contains: () => false },
      closest: () => null,
      querySelectorAll: (sel) => {
        if (sel === 'label') return [lbl];
        if (sel.includes('.v-select__selection')) return selNodes;
        return [];
      },
      querySelector: (sel) => {
        if (sel === 'label') return lbl;
        if (sel === '.v-select') return { classList: { contains: () => false }, closest: () => col, querySelector: (s) => (s.includes('.v-select__selection') ? selNodes[0] : null) };
        if (sel.includes('.v-select__selection')) return selNodes[0] || null;
        return null;
      },
    };
    return col;
  };

  // Mimic exact live DOM from tab="6": disabled Self DOB + Member 2 বিধবা ছেলের বউ with span[value="1994-09-03"] & multi-select সরকারি কার্ডের ধরণ
  const selfCardCols = [
    mkSelectCol('খানাপ্রধানের সাথে সম্পর্ক*', ['নিজ']),
    mkSelectCol('লিঙ্গ*', ['নারী']),
    mkTextCol('জন্ম তারিখ*', '', '1972-09-28', true),
    mkSelectCol('সরকারি কার্ডের ধরণ*', ['টিসিবি কার্ড', 'ভিজিডি']),
  ];
  const selfCard = {
    textContent: 'সদস্য - ১ (নিজ / আবেদনকারী)',
    classList: { contains: (c) => c === 'fm-member-card--self' },
    querySelector: (sel) => {
      if (sel.includes('input[placeholder*="DD"]')) return { closest: () => ({ getAttribute: () => '1972-09-28' }) };
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel.includes('.col')) return selfCardCols;
      return [];
    },
  };

  const depCols = [
    mkSelectCol('খানাপ্রধানের সাথে সম্পর্ক*', ['ছেলের বউ']),
    mkSelectCol('বৈবাহিক অবস্থা*', ['বিধবা']),
    mkTextCol('জন্ম তারিখ*', '', '1994-09-03', false),
  ];
  const depCard = {
    textContent: 'সদস্য - ২',
    classList: { contains: () => false },
    querySelector: (sel) => {
      if (sel.includes('input[placeholder*="DD"]')) return { closest: () => ({ getAttribute: () => '1994-09-03' }) };
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel.includes('.col')) return depCols;
      if (sel === '.v-select') return [depCols[0].querySelector('.v-select')];
      return [];
    },
  };

  const sandbox = createSandbox({
    lastExtractedData: { gender: 'নারী', dob: '1972-09-28' },
    normalizeDigits: (s) => String(s || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)),
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    standardizeDate: (s) => s,
    isFillableTextInput: (inp) => Boolean(inp && !inp.disabled),
    findLabelVal: () => '',
    getFieldQuestionText: (col) => col.querySelectorAll('label')[0]?.textContent || '',
    getSelectedRadioText: () => '',
    document: {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('.fm-member-card') ? [selfCard, depCard] : []),
    },
  });
  vm.runInContext(liveMemberCode, sandbox);

  const selfSig = sandbox.getMemberCardSignals(selfCard);
  assert.equal(selfSig.dob, '1972-09-28');
  assert.ok(selfSig.age >= 50);
  assert.equal(selfSig.govCardVal, 'টিসিবি কার্ড, ভিজিডি');

  const depSig = sandbox.getMemberCardSignals(depCard);
  assert.equal(depSig.rel, 'ছেলের বউ');
  assert.equal(depSig.isFemale, true);
  assert.equal(depSig.maritalVal, 'বিধবা');
  assert.equal(depSig.dob, '1994-09-03');
  assert.ok(depSig.age >= 30);

  const scanned = sandbox.scanFamilyMembers();
  assert.equal(scanned.totalMembers, 2);
  assert.equal(scanned.actualFemale, 2);
  assert.ok(scanned.membersDetail[1].age >= 30);

  // Verify exact live-portal option strings & clone UI additions
  assert.match(bmSrc, /নিরক্ষর\/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি/);
  assert.match(bmSrc, /কোনোটিই পারেন না/);
  assert.match(bmSrc, /v-select--is-multi/);
  assert.match(appSrc, /'ছেলের বউ'/);
  assert.match(appSrc, /data-m-field="fatherBn"/);
  assert.match(appSrc, /data-m-field="govCardType"/);
});

test('Clone App (/online-application-family-card): room-scoped pairing, live translit, smart OCR member inference & GPS/draft sync', async () => {
  const appSrc = readRepoFile('public/online-application-family-card/app.js');
  const htmlSrc = readRepoFile('public/online-application-family-card/index.html');

  const cloneCode = extractDeclCode(appSrc, [
    'STORAGE_KEYS',
    'EDGE_API_FALLBACK',
    'normalizeRoomCode',
    'normalizeDigits',
    'normalizeBn',
    'isValidCalendarDate',
    'standardizeDate',
    'canonicalizeDocNumber',
    'computeAgeFromDob',
    'simpleBnToEnUpper',
    'hydrateDevicePairingFromUrl',
    'buildDevicePairingUrl',
    'normalizePersonNameForMatch',
    'isSamePersonName',
    'inferSmartMemberRelation',
    'inferScannedMemberDefaults',
  ]);

  const memStore = new Map();
  let replacedUrl = null;
  const fakeWindow = {
    location: {
      origin: 'https://familycard-10n.pages.dev',
      pathname: '/online-application-family-card',
      search: '?room=fc-202&collector=Karim&entryUser=Hasan',
      hash: '#gkey=AIzaTEST123&dkey=sk-TEST456&provider=gemini',
    },
    history: {
      replaceState: (_st, _t, u) => { replacedUrl = u; },
    },
  };
  const sandbox = createSandbox({
    window: fakeWindow,
    membersList: [],
    localStorage: {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => { memStore.set(k, String(v)); },
      removeItem: (k) => { memStore.delete(k); },
    },
    $: (id) => {
      if (id === 'oaRoomCode') return { value: memStore.get('fc_room_code') || 'FC-101' };
      if (id === 'oaCollectorName') return { value: memStore.get('fc_oa_collector_name') || 'সজীব' };
      return null;
    },
  });
  vm.runInContext(cloneCode, sandbox);

  sandbox.hydrateDevicePairingFromUrl();
  assert.equal(memStore.get('fc_room_code'), 'FC-202');
  assert.equal(memStore.get('fc_oa_collector_name'), 'Karim');
  assert.equal(memStore.get('fc_oa_entry_user'), 'Hasan');
  assert.equal(memStore.get('fc_gemini_api_key'), undefined, 'legacy key-bearing pairing hashes must not persist API keys');
  assert.equal(memStore.get('fc_deepseek_api_key'), undefined, 'legacy key-bearing pairing hashes must not persist API keys');
  assert.equal(memStore.get('fc_ai_provider'), undefined, 'legacy pairing hashes must not change AI settings');
  assert.equal(replacedUrl, '/online-application-family-card?room=fc-202&collector=Karim&entryUser=Hasan');

  const pairUrl = sandbox.buildDevicePairingUrl();
  assert.ok(pairUrl.startsWith('https://familycard-10n.pages.dev/online-application-family-card/?room=FC-202&collector=Karim'));
  assert.doesNotMatch(pairUrl, /gkey=|dkey=|#token=/);

  const connectCode = extractDeclCode(appSrc, [
    'STORAGE_KEYS',
    'normalizeRoomCode',
    'saveDeviceSession',
    'setApiConnectionStatus',
    'connectCurrentDevice'
  ]);
  const connectionStorage = new Map();
  const connectionSession = new Map();
  const connectionElements = {
    oaRoomCode: { value: 'QXMW8' },
    oaCollectorToken: { value: 'room-token-once' },
    oaCollectorName: { value: 'Test Operator' },
    btnConnectThisDevice: { disabled: false },
    oaApiConnectionStatus: { className: '', textContent: '', style: {} },
    oaPairingHint: { textContent: '' }
  };
  const apiCalls = [];
  let queueRefreshes = 0;
  let roomRefreshes = 0;
  let eventRefreshes = 0;
  const connectSandbox = createSandbox({
    $: (id) => connectionElements[id] || null,
    sessionStorage: {
      getItem: (key) => connectionSession.get(key) || null,
      setItem: (key, value) => connectionSession.set(key, String(value)),
      removeItem: (key) => connectionSession.delete(key)
    },
    localStorage: {
      getItem: (key) => connectionStorage.get(key) || null,
      setItem: (key, value) => connectionStorage.set(key, String(value))
    },
    apiFetchJson: async (url, options = {}) => {
      apiCalls.push({ url, options });
      if (url === '/api/pairing-code') {
        return { ok: true, status: 200, json: { success: true, code: 'PAIR1234' } };
      }
      return {
        ok: true,
        status: 200,
        json: { success: true, sessionToken: 'device-session', room: 'QXMW8', expiresAtMs: Date.now() + 8 * 60 * 60 * 1000 }
      };
    },
    refreshCloneBlockedCollectors: async () => { roomRefreshes++; },
    loadQueueList: async () => { queueRefreshes++; },
    connectCloneEventStream: async () => { eventRefreshes++; }
  });
  vm.runInContext(connectCode, connectSandbox);
  assert.equal(await connectSandbox.connectCurrentDevice(), true);
  assert.equal(apiCalls[0].options.headers['x-collector-token'], 'room-token-once');
  assert.match(apiCalls[1].url, /PAIR1234/);
  assert.equal(JSON.parse(connectionStorage.get('fc_device_session_v1:QXMW8')).room, 'QXMW8');
  assert.equal(connectionElements.oaCollectorToken.value, '');
  assert.equal(connectionElements.oaApiConnectionStatus.className, 'oa-alert ok');
  assert.equal(connectionStorage.get('fc_collector_token'), undefined);
  assert.equal(roomRefreshes, 1);
  assert.equal(queueRefreshes, 1);
  assert.equal(eventRefreshes, 1);

  // Smart transliteration & inferred scanned members (spouse vs school child)
  assert.equal(sandbox.simpleBnToEnUpper('মোঃ আব্দুল রহমান'), 'MD. ABDUL RAHMAN');
  assert.match(sandbox.simpleBnToEnUpper('মোছাঃ সখিনা খাতুন'), /^MST\..*KHATUN$/);

  const spouseMem = sandbox.inferScannedMemberDefaults(
    { name_bn: 'মোছাঃ সখিনা বেগম', name_en: 'MST. SAKHINA BEGUM', dob: '1988-05-10', gender: 'নারী', doc_type: 'nid', nid_number: '1234567890' },
    { gender: 'পুরুষ', maritalStatus: 'বিবাহিত', age: '42' }
  );
  assert.equal(spouseMem.relation, 'স্ত্রী');
  assert.equal(spouseMem.maritalStatus, 'বিবাহিত');
  assert.equal(spouseMem.occupation, 'গৃহিণী');

  const childMem = sandbox.inferScannedMemberDefaults(
    { name_bn: 'রিফাত হাসান', dob: '2014-03-15', gender: 'পুরুষ', doc_type: 'birth_certificate', birth_reg_no: '20143912345678901' },
    { gender: 'নারী', maritalStatus: 'বিবাহিত', age: '35' }
  );
  assert.equal(childMem.relation, 'পুত্র');
  assert.equal(childMem.maritalStatus, 'অবিবাহিত');
  assert.equal(childMem.education, 'ছাত্র/ছাত্রী');
  assert.equal(childMem.isStudent, 'হ্যাঁ');
  assert.equal(childMem.govCardType, 'উপবৃত্তি কার্ড (শিক্ষা)');

  // Verify UI & handler wiring
  assert.match(htmlSrc, /id="oaDeviceConfigPanel"/);
  assert.match(htmlSrc, /id="btnConnectThisDevice"/);
  assert.match(htmlSrc, /id="oaApiConnectionStatus"/);
  assert.match(htmlSrc, /id="oaRoomCode" value="FC-101"/);
  assert.match(htmlSrc, /id="btnCopyPairingLink"/);
  assert.match(htmlSrc, /id="btnScanMemberCam"/);
  assert.match(htmlSrc, /id="btnAutoNominee"/);
  assert.match(htmlSrc, /id="oaQueueFilters"/);
  assert.match(appSrc, /function updateReadinessAndCollect\(/);
  assert.match(appSrc, /enableHighAccuracy: false, timeout: 8000/);
  assert.match(appSrc, /scheduleDraftSaveAndReadiness/);
});

test('Pre-deploy audit: autoDistribute2500 reads #s8Children/#s8Labor, scrapeFamilyConditionsForAI reads step5 totalMembers & tab5 handles 10+/হ্যা aliases', () => {
  const appSrc = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Verify app.js autoDistribute2500 uses real IDs (#s8Children, #s8Labor='কৃষি খাতে শ্রম') and balances to 2500
  const appFields = {
    s5Total: { value: '5' },
    s8Children: { value: '2' },
    s8Labor: { value: 'কৃষি খাতে শ্রম' },
    s8Remittance: { value: 'না' },
    s10Food: { value: '0' },
    s10Health: { value: '0' },
    s10Edu: { value: '0' },
    s10Income: { value: '0' },
    s10Housing: { value: '0' },
    s10Clothing: { value: '0' },
    s10Debt: { value: '0' },
    s10Savings: { value: '0' },
    s10Other: { value: '0' },
    s10TotalStatus: { textContent: '', style: {} },
    badgeStep10: { textContent: '', className: '' },
  };
  const appCode = extractDeclCode(appSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'updateStep10Total',
    'balanceMoneyBucketsTo2500',
    'applyStep10MoneyValues',
    'autoDistribute2500',
  ]);
  const appSandbox = createSandbox({
    membersList: [],
    $: (id) => appFields[id] || null,
    document: {
      querySelectorAll: (sel) => (sel === '.s10-money' ? [
        appFields.s10Food, appFields.s10Health, appFields.s10Edu,
        appFields.s10Housing, appFields.s10Clothing, appFields.s10Income,
        appFields.s10Savings, appFields.s10Debt, appFields.s10Other,
      ] : []),
    },
  });
  vm.runInContext(appCode, appSandbox);

  appSandbox.autoDistribute2500();
  // No students + childrenCount=2 (#s8Children): +100 food, +100 clothing; plus agriLabor ('কৃষি খাতে শ্রম'): +100 food
  // Base 600 + 100 (child) + 100 (agri) = 800 food; 300 clothing; 500 health; 900 income => 2500
  assert.equal(Number(appFields.s10Food.value), 800);
  assert.equal(Number(appFields.s10Clothing.value), 300);
  assert.equal(Number(appFields.s10Income.value), 900);
  assert.equal(appSandbox.updateStep10Total(), 2500);

  // Non-agricultural labor must NOT trigger agri boost
  appFields.s8Labor.value = 'অকৃষি খাতে শ্রম';
  appFields.s8Children.value = '0';
  appSandbox.autoDistribute2500();
  assert.equal(Number(appFields.s10Food.value), 600);
  assert.equal(appSandbox.updateStep10Total(), 2500);

  // 2. Verify bookmarklet scrapeFamilyConditionsForAI reads app.js step5 keys & 'হ্যা' remittance
  const bmCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'scrapeFamilyConditionsForAI',
  ]);
  const bmSandbox = createSandbox({
    activeLockedApp: {
      payload: {
        step5: { totalMembers: 8, maleCount: 4, femaleCount: 4, transCount: 0, abroadMale: 0, abroadFemale: 0, abroadTrans: 0 },
        step8_eligibility: { children_count: '৩', labor_sector: 'কৃষি খাতে শ্রম', foreign_remittance: 'হ্যা' },
        step9_members: [],
      },
    },
    trackSection5Data: () => ({ totalCount: 0 }),
    trackSection8Data: () => ({ hasSec8Data: false, memberCount: 0 }),
    document: { querySelector: () => null },
  });
  vm.runInContext(bmCode, bmSandbox);

  const cond = bmSandbox.scrapeFamilyConditionsForAI();
  assert.equal(cond.totalMembers, 8);
  assert.equal(cond.childrenCount, 3);
  assert.equal(cond.isAgriLabor, true);
  assert.equal(cond.hasRemittance, true);

  // 3. Verify bookmarklet tab5 alias & 10+ member fallback
  assert.match(bmSrc, /'হ্যাঁ':\s*\['হ্যা',\s*'হ্যাঁ'\]/);
  assert.match(bmSrc, /memberTotal >= 10[\s\S]{0,120}'১০\+'/);
});

test('Speed, Accuracy, Unified Theme & Batch OCR upgrades: prefix-safe dropdowns, multi-select split, visibility gating, theme tokens & batch capture', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const bmHtml = readRepoFile('bookmarklet/index.html');
  const appSrc = readRepoFile('public/online-application-family-card/app.js');
  const appHtml = readRepoFile('public/online-application-family-card/index.html');

  // 1. VM test for selectSingleVuetifyOption: negative-prefix guard & multi-select split
  const selCode = extractDeclCode(bmSrc, [
    'normalizeBn',
    'normOptionText',
    'closeVuetifyMenuSafely',
    'setReactiveValue',
    'selectSingleVuetifyOption',
  ]);
  const clickedLabels = [];
  const makeMenuItems = (labels) => labels.map((text) => {
    const el = {
      textContent: text,
      classList: { contains: () => false },
      getAttribute: () => 'false',
      closest: (s) => (s === '.v-list-item' ? el : null),
      click: () => clickedLabels.push(text),
    };
    return el;
  });
  let currentMenu = [];
  const selSandbox = createSandbox({
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    KeyboardEvent: class KeyboardEvent { constructor(t, o) { this.type = t; this.o = o; } },
    document: { dispatchEvent: () => true },
    collectVuetifyMenuItems: () => currentMenu,
  });
  vm.runInContext(selCode, selSandbox);

  const makeCol = (isMulti = false) => ({
    dataset: {},
    classList: { contains: (c) => (isMulti ? c === 'v-select--is-multi' : false) },
    querySelector: (s) => {
      if (s === '.v-select') return {};
      if (s === '.v-select--is-multi') return isMulti ? {} : null;
      if (s === '.v-input__slot') return { getAttribute: () => null, click: () => {} };
      return null;
    },
    querySelectorAll: () => [],
  });

  // Negative-prefix guard: 'কৃষি' must NOT pick 'অকৃষি খাতে শ্রম'
  currentMenu = makeMenuItems(['অকৃষি খাতে শ্রম', 'ব্যবসা']);
  const prefixRes = await selSandbox.selectSingleVuetifyOption(makeCol(false), ['কৃষি']);
  assert.equal(prefixRes, false);
  assert.deepEqual(clickedLabels, []);

  // Multi-select comma-split: 'টিসিবি কার্ড, ভিজিডি' selects both items in one open menu
  currentMenu = makeMenuItems(['টিসিবি কার্ড', 'ভিজিডি', 'বয়স্ক ভাতা']);
  const multiRes = await selSandbox.selectSingleVuetifyOption(makeCol(true), ['টিসিবি কার্ড, ভিজিডি'], { selectAllMatches: true });
  assert.equal(multiRes, true);
  assert.deepEqual(clickedLabels, ['টিসিবি কার্ড', 'ভিজিডি']);

  // 2. Structural checks for speed, accuracy & UI theme
  assert.match(bmSrc, /waitForOptionsMs:\s*(1500|1800|2000|2200)/);
  assert.match(bmSrc, /if \(!force && tab2 && !isPanelActiveVisible\(tab2\)\) return;/);
  assert.match(bmSrc, /const isPanelVis = \(tabAttr\) =>/);
  assert.match(bmSrc, /data-s11-jump-tab=/);
  assert.match(bmSrc, /--fc-navy:\s*#0b1e3b/);
  assert.match(bmSrc, /--fc-teal:\s*#0f766e/);
  const bmCss = readRepoFile('bookmarklet/style.css');
  assert.match(bmHtml, /href="\/bookmarklet\/style\.css/);
  assert.match(bmCss, /border-bottom:\s*3px solid #2dd4bf/);

  // 3. Mobile camera HD + batch OCR checks
  assert.match(appSrc, /width:\s*\{\s*ideal:\s*2560\s*\},\s*height:\s*\{\s*ideal:\s*1920\s*\}/);
  assert.match(appSrc, /width:\s*\{\s*ideal:\s*1920\s*\},\s*height:\s*\{\s*ideal:\s*1080\s*\}/);
  assert.match(appSrc, /const maxEdge = ocrCamFrameMode === 'a4' \? 2200 : 1800;/);
  assert.match(appSrc, /ব্যাচ সদস্য স্ক্যান চলছে/);
  assert.match(appHtml, /id="oaMemberFileInput"[^>]*multiple/);
});

test('Location & Smart Notes upgrades: Plus Code generation, indoor network GPS fallback, plus_code role & smart follow-up notes', async () => {
  const oaSrc = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const dashSrc = readRepoFile('app.js');

  // 1. Clone app encodePlusCode, formatGpsDisplayText & buildSmartStep11Note
  const oaCode = extractDeclCode(oaSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeMobile',
    'encodePlusCode',
    'formatGpsDisplayText',
    'buildSmartStep11Note',
  ]);
  const oaFields = {
    s5Total: { value: '5' },
    s4Village: { value: 'বসাকুষ্টিয়া' },
    s4Ward: { value: '০৩' },
    s2Mobile: { value: '01711223344' },
    s6AccountType: { value: 'ব্যাংক অ্যাকাউন্ট' },
    s6BankName: { value: 'সোনালী ব্যাংক' },
    s6Branch: { value: 'মাছপাড়া শাখা' },
  };
  const oaSandbox = createSandbox({
    membersList: [{ isStudent: 'হ্যাঁ' }, { age: '66', disability: 'না' }],
    activeGps: { lat: 23.757, lng: 89.644, accuracy: 12, plusCode: '7MMFQJ4V+RJ' },
    $: (id) => oaFields[id] || null,
  });
  vm.runInContext(oaCode, oaSandbox);

  assert.equal(oaSandbox.encodePlusCode(23.757, 89.644), '7MMFQJ4V+RJ');
  assert.equal(oaSandbox.encodePlusCode(0, 0), '');
  assert.match(oaSandbox.formatGpsDisplayText(oaSandbox.activeGps), /23\.757, 89\.644 \(±12m\) • 7MMFQJ4V\+RJ/);
  const s11Note = oaSandbox.buildSmartStep11Note();
  assert.match(s11Note, /সদস্য ৫ জন/);
  assert.match(s11Note, /শিক্ষার্থী ১ জন/);
  assert.match(s11Note, /প্রবীণ\/বিশেষ চাহিদা ১ জন/);
  assert.match(s11Note, /সোনালী ব্যাংক \(মাছপাড়া শাখা\)/);
  assert.match(s11Note, /7MMFQJ4V\+RJ/);

  // 2. Bookmarklet indoor GPS network fallback & plus_code role separation
  const bmCode = extractDeclCode(bmSrc, [
    'normalizeBn',
    'encodePlusCode',
    'isFreshPortalGps',
    'acquirePortalGpsLocation',
    'classifyS10FieldRole',
  ]);
  let bmFallbackCalled = false;
  const bmSandbox = createSandbox({
    lastCapturedHouseGps: null,
    setTimeout,
    clearTimeout,
    navigator: {
      geolocation: {
        watchPosition: (_ok, err) => {
          setTimeout(() => err({ code: 2, message: 'Position unavailable' }), 5);
          return 1;
        },
        clearWatch: () => {},
        getCurrentPosition: (ok, _err, opts) => {
          if (opts && opts.enableHighAccuracy === false) {
            bmFallbackCalled = true;
            ok({ coords: { latitude: 23.7571, longitude: 89.6442, accuracy: 38 } });
          }
        },
      },
    },
  });
  vm.runInContext(bmCode, bmSandbox);

  const bmLoc = await bmSandbox.acquirePortalGpsLocation(200, { forceFresh: true });
  assert.equal(bmFallbackCalled, true);
  assert.equal(bmLoc.lat, 23.7571);
  assert.ok(bmLoc.plusCode && bmLoc.plusCode.includes('+'));
  assert.equal(bmSandbox.classifyS10FieldRole('প্লাস কোড (plus code)'), 'plus_code');
  assert.equal(bmSandbox.classifyS10FieldRole('জিপিএস অবস্থান'), 'gps');

  // 3. Dashboard acquireHighAccuracyLocation indoor fallback & buildSmartDashboardHouseNote
  const dashCode = extractDeclCode(dashSrc, [
    'encodePlusCode',
    'acquireHighAccuracyLocation',
    'buildSmartDashboardHouseNote',
  ]);
  let dashFallbackCalled = false;
  const dashSandbox = createSandbox({
    currentLiveGps: null,
    selectedPinGps: { plusCode: '7MMFQJ4V+RJ', isFallback: false },
    modalVillage: { value: 'বসাকুষ্টিয়া' },
    setTimeout,
    clearTimeout,
    navigator: {
      geolocation: {
        watchPosition: (_ok, err) => {
          setTimeout(() => err({ code: 3, message: 'Timeout' }), 5);
          return 1;
        },
        clearWatch: () => {},
        getCurrentPosition: (ok, _err, opts) => {
          if (opts && opts.enableHighAccuracy === false) {
            dashFallbackCalled = true;
            ok({ coords: { latitude: 23.7572, longitude: 89.6441, accuracy: 45 } });
          }
        },
      },
    },
  });
  vm.runInContext(dashCode, dashSandbox);

  const dashLoc = await dashSandbox.acquireHighAccuracyLocation(200, { forceFresh: true });
  assert.equal(dashFallbackCalled, true);
  assert.equal(dashLoc.isFallback, false);
  assert.equal(dashLoc.lat, 23.7572);
  const dashNote = dashSandbox.buildSmartDashboardHouseNote(['sim_not_own_nid', 'child_brc_missing']);
  assert.match(dashNote, /সিম নিজ NID-তে বায়োমেট্রিক ট্রান্সফার বাকি/);
  assert.match(dashNote, /শিশুদের ১৭ ডিজিট BRC সংগ্রহ বাকি/);
  assert.match(dashNote, /বসাকুষ্টিয়া/);
  assert.match(dashNote, /7MMFQJ4V\+RJ/);

  assert.match(bmSrc, /fc-s10-smart-note-btn/);
  assert.match(bmSrc, /fc-hn-auto-note-btn/);
});

test('Sajib-side address defaults (Pangsha/Kalimohar/Ward 07/Basakushtia), zero clone bugs, and full bookmarklet cascade sync', async () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Sajib-side Step 4 Collection & Permanent defaults in HTML + JS (zero stale কসবামাজাইল / ০৩ fallbacks)
  assert.doesNotMatch(oaHtml, /value="কসবামাজাইল"|value="০৩"/);
  assert.doesNotMatch(oaApp, /\|\|\s*'(?:কসবামাজাইল|০৩)'/);
  for (const id of ['s4Division', 's4PermDivision']) assert.match(oaHtml, new RegExp(`id="${id}" value="ঢাকা"`));
  for (const id of ['s4District', 's4PermDistrict']) assert.match(oaHtml, new RegExp(`id="${id}" value="রাজবাড়ী"`));
  for (const id of ['s4AreaType', 's4PermAreaType']) assert.match(oaHtml, new RegExp(`id="${id}" value="উপজেলা"`));
  for (const id of ['s4Upazila', 's4PermUpazila']) assert.match(oaHtml, new RegExp(`id="${id}" value="পাংশা"`));
  for (const id of ['s4SubLocation', 's4PermSubLocation']) assert.match(oaHtml, new RegExp(`id="${id}" value="ইউনিয়ন"`));
  for (const id of ['s4Union', 's4PermUnion']) assert.match(oaHtml, new RegExp(`id="${id}" value="কলিমহর"`));
  for (const id of ['s4Ward', 's4PermWard']) {
    assert.match(oaHtml, new RegExp(`<select id="${id}"[^>]*>[\\s\\S]*?<option value="ওয়ার্ড নং ০১">ওয়ার্ড নং ০১</option>[\\s\\S]*?<option value="ওয়ার্ড নং ০৭" selected>ওয়ার্ড নং ০৭</option>[\\s\\S]*?<option value="ওয়ার্ড নং ০৯">ওয়ার্ড নং ০৯</option>`));
  }
  for (const id of ['s4Postcode', 's4PermPostcode']) assert.match(oaHtml, new RegExp(`id="${id}" value="7721"`));
  assert.match(oaHtml, /<select id="s4Village" required>[\s\S]*?<option value="বসাকুষ্টিয়া">/);
  assert.match(oaHtml, /id="s4PermVillage" value="বসাকুষ্টিয়া"/);

  // 2. Duplicate ID & Step 3 photo preview fixes
  const nomIdMatches = oaHtml.match(/id="btnAutoNominee"/g) || [];
  assert.equal(nomIdMatches.length, 1, 'btnAutoNominee ID must be unique');
  const nomBtnMatches = oaHtml.match(/js-auto-nominee/g) || [];
  assert.equal(nomBtnMatches.length, 3, 'All 3 auto-nominee buttons must share .js-auto-nominee handler');
  assert.match(oaApp, /activeMedia\[dataKey\] = await compressImageFile[\s\S]{0,120}updatePhotoPreviews\(\);/);
  assert.match(oaApp, /EDGE_API_FALLBACK = 'https:\/\/familycard-10n\.pages\.dev'/);

  // 3. Bookmarklet updateVillageSelectDropdown must define `villages` cleanly (no ReferenceError)
  const vDropCode = extractDeclCode(bmSrc, [
    'SAJIB_PORTAL_ADDRESS_DEFAULTS',
    'normalizeDigits',
    'toBnDigits',
    'safeJsonParse',
    'escapeHtml',
    'getSavedAddressConfig',
    'updateVillageSelectDropdown',
  ]);
  const vSelMock = { innerHTML: '' };
  const vDropSandbox = createSandbox({
    savedVillageList: [],
    savedDefaultVillage: '',
    savedPostcode: '7721',
    inputPostcode: { value: '' },
    selectVillage: vSelMock,
    updateBmQuickChips: () => {},
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { getElementById: () => null },
  });
  vm.runInContext(vDropCode, vDropSandbox);
  assert.doesNotThrow(() => vDropSandbox.updateVillageSelectDropdown());
  assert.match(vSelMock.innerHTML, /বসাকুষ্টিয়া/);
  assert.match(vSelMock.innerHTML, /কলিমহর/);

  // 4. Ward & sub-location candidate generator + Collection->Permanent sync + API ordering + media reload
  const addrCandCode = extractDeclCode(bmSrc, ['normalizeBn', 'normalizeDigits', 'toBnDigits', 'buildAddressSelectCandidates']);
  const candSandbox = createSandbox();
  vm.runInContext(addrCandCode, candSandbox);
  const wardCands = candSandbox.buildAddressSelectCandidates('ward', '০৭');
  assert.ok(wardCands.includes('ওয়ার্ড নং ০৭'));
  assert.ok(wardCands.includes('ওয়ার্ড নং ০৭'));
  const subLocCands = candSandbox.buildAddressSelectCandidates('subLocation', 'ইউনিয়ন');
  assert.ok(subLocCands.includes('ইউনিয়ন') && subLocCands.includes('ইউনিয়ন'));

  assert.match(bmSrc, /APPS_API_BASES\s*=\s*\[\s*'https:\/\/familycard-10n\.pages\.dev\/api\/v2\/applications'/);
  assert.match(bmSrc, /if \(!activeLockedMedia && !activeMediaFetchAttempted\[appId\]\)/);
  assert.match(bmSrc, /applyActiveAppNominee\(tab8,\s*p\.step7_nominee,\s*\{\s*force:\s*forceRefill\s*\}\)/);
});

test('Clone App exposes applicant edits and only the village address field while keeping automated steps hidden', async () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // Address selection is an operator step; the other server-automated sections remain hidden.
  assert.match(oaHtml, /<section class="oa-step-card collapsed" data-step="4">/);
  assert.match(oaHtml, /<button type="button" class="oa-step-pill" data-jump-step="4">/);
  for (const stepNum of ['6', '7', '10', '11']) {
    assert.match(oaHtml, new RegExp(`<section class="oa-step-card[^>]*oa-hidden-auto" data-step="${stepNum}">`));
    assert.match(oaHtml, new RegExp(`<button type="button" class="oa-step-pill oa-hidden-auto" data-jump-step="${stepNum}">`));
  }
  assert.doesNotMatch(oaHtml, /<section class="oa-step-card[^>]*oa-hidden-auto" data-step="3">/);
  assert.doesNotMatch(oaHtml, /<button type="button" class="oa-step-pill oa-hidden-auto" data-jump-step="3">/);

  // Applicant identity and religion are editable by default rather than hidden behind manual mode.
  const step2Chunk = oaHtml.slice(oaHtml.indexOf('data-step="2"'), oaHtml.indexOf('data-step="3"'));
  const s2AutoIdx = step2Chunk.indexOf('id="s2AutoIdentityWrap"');
  assert.ok(s2AutoIdx > 0);
  assert.match(step2Chunk, /<div id="s2AutoIdentityWrap">/);
  for (const editableId of ['s2NameBn', 's2NameEn', 's2FatherBn', 's2MotherBn', 's2Religion']) {
    assert.match(step2Chunk, new RegExp(`id="${editableId}"`));
  }
  assert.doesNotMatch(oaApp, /\$\('s2AutoIdentityWrap'\)\.classList\.add\('oa-hidden-auto'\)/);

  // 3. Step 8 auto defaults remain behind the operator's "show all defaults" control.
  const step8Chunk = oaHtml.slice(oaHtml.indexOf('data-step="8"'), oaHtml.indexOf('data-step="10"'));
  const s8AutoIdx = step8Chunk.indexOf('id="s8AutoFieldsWrap"');
  assert.ok(s8AutoIdx > 0);
  const s8HiddenEnd = step8Chunk.indexOf('id="s8FloorGroup"');
  const s8Visible = step8Chunk.slice(0, s8AutoIdx) + step8Chunk.slice(s8HiddenEnd);
  const s8Hidden = step8Chunk.slice(s8AutoIdx, s8HiddenEnd);
  for (const manualId of ['s8Rooms', 's8Children', 's8HeadEdu', 's8SpouseEdu', 's8TotalLand', 's8Roof', 's8Wall', 's8Toilet', 's8Remittance', 's8FloorGroup', 's8AssetsGroup']) {
    assert.match(s8Visible, new RegExp(`id="${manualId}"`));
  }
  for (const autoId of ['s8Ethnic', 's8Location', 's8Ownership', 's8Kitchen', 's8Dining', 's8Water', 's8Fuel', 's8LpgKg', 's8Electricity', 's8Labor', 's8Diesel', 's8SafetyNet']) {
    assert.doesNotMatch(s8Visible, new RegExp(`id="${autoId}"`));
    assert.match(s8Hidden, new RegExp(`id="${autoId}"`));
  }
  assert.doesNotMatch(oaHtml, /s4ProfileSelect|btnAddrProf/);
  const step4Chunk = oaHtml.slice(oaHtml.indexOf('data-step="4"'), oaHtml.indexOf('data-step="5"'));
  assert.match(step4Chunk, /<select id="s4Ward" required>/);
  assert.doesNotMatch(step4Chunk, /id="s4Ward"[^>]*readonly/);
  assert.match(step4Chunk, /<select id="s4Village"[^>]*>/);
  assert.doesNotMatch(step4Chunk, /id="s4Village"[^>]*readonly/);
  for (const addrControl of ['btnToggleAddressLock', 'addressLockStatus', 'wardQuickChips', 'btnToggleWardLock', 'wardLockStatus', 'btnToggleVillageLock', 'villageLockStatus', 'newVillageName', 'btnAddVillage', 'villageListChips', 's4FullAddressDetails']) {
    assert.match(step4Chunk, new RegExp(`id="${addrControl}"`));
  }
  assert.match(oaApp, /function getCloneWardConfig\(/);
  assert.match(oaApp, /function toggleCloneWardLock\(/);
  assert.match(oaApp, /function getCloneAddressLockConfig\(/);
  assert.match(oaApp, /function toggleCloneAddressLock\(/);
  assert.match(oaApp, /function getCloneVillageConfig\(/);
  assert.match(oaApp, /function addCloneVillage\(/);
  assert.match(oaApp, /function removeCloneVillage\(/);
  assert.match(oaApp, /function toggleCloneVillageLock\(/);
  for (const unlockedId of ['s4Division', 's4District', 's4AreaType', 's4Upazila', 's4SubLocation', 's4Union', 's4Ward', 's4Postcode', 's4PermDivision', 's4PermDistrict', 's4PermAreaType', 's4PermUpazila', 's4PermSubLocation', 's4PermUnion', 's4PermWard', 's4PermPostcode', 's4PermVillage']) {
    assert.doesNotMatch(step4Chunk, new RegExp(`id="${unlockedId}"[^>]*readonly`), `${unlockedId} must be unlocked for operator selection`);
  }
  assert.match(step4Chunk, /id="s4PermSame" checked>/);
  assert.doesNotMatch(step4Chunk, /id="s4PermSame"[^>]*disabled/);
  assert.match(step4Chunk, /id="s4PermBox" style="display:none;/);
  assert.match(oaApp, /dst\.readOnly = same;/);
  for (const payloadValue of [
    "division: $('s4Division').value.trim()",
    "district: $('s4District').value.trim()",
    "upazila: $('s4Upazila').value.trim()",
    "union: $('s4Union').value.trim()",
    "ward: $('s4Ward').value.trim()",
    "postcode: normalizeDigits($('s4Postcode').value)",
    "village: $('s4Village').value.trim()",
    "permVillage: permSame ? $('s4Village').value.trim() : $('s4PermVillage').value.trim()",
  ]) {
    assert.ok(oaApp.includes(payloadValue), `Hidden/default address payload must retain ${payloadValue}`);
  }
  for (const applicantField of ['occupation', 'isStudent', 'annualIncome', 'healthStatus', 'govtJob', 'disability']) {
    assert.match(oaApp, new RegExp(`data-self-field="${applicantField}"`));
  }

  // 4. Step 9 improvements: member summary bar, inline OCR status & smart parent/spouse sync
  assert.match(oaHtml, /id="oaStep9MemberSummary"/);
  assert.match(oaHtml, /id="oaMemberOcrStatus"/);
  assert.doesNotMatch(oaApp, /confirm\(`ধাপ ১০-এর যোগফল/);

  // 5. VM check: Clone App smartSyncMemberEntry parent inference & mapHeadEduToMemberEdu
  const oaCode = extractDeclCode(oaApp, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'simpleBnToEnUpper',
    'updateS2ScannedSummary',
    'mapHeadEduToMemberEdu',
    'smartSyncMemberEntry',
  ]);
  const oaMockEls = {
    s1Gender: { value: 'নারী' },
    s2NameBn: { value: 'মোছাঃ নুরজাহান' },
    s2SpouseBn: { value: '' },
    s2SpouseEn: { value: '' },
  };
  const oaSandbox = createSandbox({
    canonicalizeDocNumber: () => '',
    standardizeDate: () => '',
    computeAgeFromDob: () => '',
    $: (id) => oaMockEls[id] || null,
  });
  vm.runInContext(oaCode, oaSandbox);
  assert.equal(oaSandbox.mapHeadEduToMemberEdu('নিরক্ষর'), 'অক্ষরজ্ঞানহীন');
  assert.equal(oaSandbox.mapHeadEduToMemberEdu('এসএসসি / সমমান'), 'মাধ্যমিক');

  const spouseEntry = { nameBn: 'মোঃ করিম মিয়া', relation: 'স্ত্রী', gender: 'নারী', occupation: '' };
  spouseEntry.relation = 'স্বামী';
  oaSandbox.smartSyncMemberEntry(spouseEntry, 'relation');
  assert.equal(oaMockEls.s2SpouseBn.value, 'মোঃ করিম মিয়া');

  const childEntry = { nameBn: 'সাকিব', relation: 'পুত্র', fatherBn: '', motherBn: '' };
  oaSandbox.smartSyncMemberEntry(childEntry, 'relation');
  assert.equal(childEntry.motherBn, 'মোছাঃ নুরজাহান');
  assert.equal(childEntry.fatherBn, 'মোঃ করিম মিয়া');

  // 6. VM check: Bookmarklet resolveSmartNomineeFromPayload & exact Step 8 alias ordering
  const bmCode = extractDeclCode(bmSrc, [
    'isValidCalendarDate',
    'normalizeDigits',
    'standardizeDate',
    'resolveSmartNomineeFromPayload',
  ]);
  const bmSandbox = createSandbox();
  vm.runInContext(bmCode, bmSandbox);
  const derivedSpouseNom = bmSandbox.resolveSmartNomineeFromPayload({
    step1: { docNumber: '1234567890', gender: 'নারী' },
    step2: { mobile: '01711000111' },
    step7_nominee: { nameBn: '', docNumber: '', mobile: '' },
    step9_members: [
      { relation: 'নিজে', docNum: '1234567890', nameBn: 'মোছাঃ নুরজাহান', age: '38' },
      { relation: 'পুত্র', docNum: '20161234567890123', nameBn: 'সাকিব', age: '10' },
      { relation: 'স্বামী', docNum: '9876543210', nameBn: 'মোঃ করিম', dob: '1982-04-01', age: '44' },
    ],
  });
  assert.equal(derivedSpouseNom.nameBn, 'মোঃ করিম');
  assert.equal(derivedSpouseNom.docNumber, '9876543210');
  assert.equal(derivedSpouseNom.relation, 'স্বামী');
  assert.equal(derivedSpouseNom.mobile, '01711000111');

  // Exact option priority check in Step 8 aliases (selected option must come first)
  assert.match(bmSrc, /'কাঁচা\/অস্বাস্থ্যকর':\s*\['কাঁচা\/অস্বাস্থ্যকর',\s*'পিট\/গর্ত'\]/);
  assert.match(bmSrc, /'ভূমিহীন \(০\.০০ একর\)':\s*\['ভূমিহীন \(০\.০০ একর\)',\s*'০\.৫০ একর বা তার কম'\]/);
});

test('Clone App village list supports persistent selection, add/remove, and a local village lock', () => {
  const src = readRepoFile('public/online-application-family-card/app.js');
  const code = extractDeclCode(src, [
    'SAJIB_DEFAULT_ADDRESS',
    'STORAGE_KEYS',
    'getCloneVillageConfig',
    'renderCloneVillageControls',
    'persistCloneVillageConfig',
    'setCloneVillageValue',
    'addCloneVillage',
    'removeCloneVillage',
    'toggleCloneVillageLock',
  ], 'script');
  const storage = new Map([
    ['fc_village_list', JSON.stringify(['বসাকুষ্টিয়া', 'কলিমহর'])],
    ['fc_default_village', 'বসাকুষ্টিয়া']
  ]);
  const villageSelect = {
    value: 'বসাকুষ্টিয়া',
    innerHTML: '',
    disabled: false,
    setAttribute() {}
  };
  const newVillageInput = { value: 'চর নতুনপাড়া', focus() {} };
  const elements = {
    s4Village: villageSelect,
    btnToggleVillageLock: { textContent: '', setAttribute() {} },
    villageLockStatus: { textContent: '' },
    villageListChips: { innerHTML: '' },
    newVillageName: newVillageInput
  };
  const sandbox = createSandbox({
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key)
    },
    $: (id) => elements[id] || null,
    escapeHtml: (value) => String(value),
    showBanner() {},
    updatePermAddressVisibility() {},
    collectFormPayload() {}
  });
  vm.runInContext(code, sandbox, { filename: 'clone-app.js' });

  sandbox.addCloneVillage();
  assert.equal(villageSelect.value, 'চর নতুনপাড়া');
  assert.equal(newVillageInput.value, '');
  assert.deepEqual(JSON.parse(storage.get('fc_village_list')), ['বসাকুষ্টিয়া', 'কলিমহর', 'চর নতুনপাড়া']);
  assert.equal(storage.get('fc_default_village'), 'চর নতুনপাড়া');

  sandbox.toggleCloneVillageLock();
  assert.equal(villageSelect.disabled, true);
  assert.equal(storage.get('fc_oa_village_locked'), 'true');
  assert.equal(storage.get('fc_oa_locked_village'), 'চর নতুনপাড়া');
  sandbox.removeCloneVillage('চর নতুনপাড়া');
  assert.ok(JSON.parse(storage.get('fc_village_list')).includes('চর নতুনপাড়া'), 'the active locked village must not be removable');

  villageSelect.value = 'কলিমহর';
  sandbox.removeCloneVillage('কলিমহর');
  assert.equal(villageSelect.value, 'চর নতুনপাড়া', 'removing another village must preserve the locked selection');
  assert.ok(!JSON.parse(storage.get('fc_village_list')).includes('কলিমহর'));

  villageSelect.value = 'কলিমহর';
  newVillageInput.value = 'আরেক গ্রাম';
  sandbox.addCloneVillage();
  assert.equal(villageSelect.value, 'চর নতুনপাড়া', 'adding a village while locked must not change the active village');
  assert.ok(JSON.parse(storage.get('fc_village_list')).includes('আরেক গ্রাম'));

  sandbox.toggleCloneVillageLock();
  assert.equal(villageSelect.disabled, false);
  sandbox.removeCloneVillage('চর নতুনপাড়া');
  assert.equal(villageSelect.value, 'বসাকুষ্টিয়া');
  assert.equal(storage.get('fc_default_village'), 'বসাকুষ্টিয়া');
});

test('Clone App unlocks Wards 1-9 & full address editing with independent Ward Lock and Full Address+Ward Lock', () => {
  const src = readRepoFile('public/online-application-family-card/app.js');
  const code = extractDeclCode(src, [
    'WARD_OPTIONS_1_TO_9',
    'normalizeWardOptionValue',
    'SAJIB_DEFAULT_ADDRESS',
    'STORAGE_KEYS',
    'getCloneAddressLockConfig',
    'getCloneWardConfig',
    'renderCloneWardControls',
    'persistCloneWardConfig',
    'setCloneWardValue',
    'toggleCloneWardLock',
    'renderCloneAddressLockControls',
    'toggleCloneAddressLock',
    'getCloneVillageConfig',
    'renderCloneVillageControls',
    'persistCloneVillageConfig',
    'setCloneVillageValue',
    'getOaCustomDefaults',
    'applyDefaultSajibAddressToForm',
  ], 'script');

  const storage = new Map();
  const makeField = (val = '') => ({ value: val, disabled: false, readOnly: false, style: {}, innerHTML: '', options: [], setAttribute() {} });
  const elements = {
    s4Division: makeField('ঢাকা'),
    s4District: makeField('রাজবাড়ী'),
    s4AreaType: makeField('উপজেলা'),
    s4Upazila: makeField('পাংশা'),
    s4SubLocation: makeField('ইউনিয়ন'),
    s4Union: makeField('কলিমহর'),
    s4Ward: makeField('ওয়ার্ড নং ০৭'),
    s4Postcode: makeField('7721'),
    s4Village: makeField('বসাকুষ্টিয়া'),
    s4PermSame: { checked: true },
    s4PermDivision: makeField('ঢাকা'),
    s4PermDistrict: makeField('রাজবাড়ী'),
    s4PermAreaType: makeField('উপজেলা'),
    s4PermUpazila: makeField('পাংশা'),
    s4PermSubLocation: makeField('ইউনিয়ন'),
    s4PermUnion: makeField('কলিমহর'),
    s4PermWard: makeField('ওয়ার্ড নং ০৭'),
    s4PermPostcode: makeField('7721'),
    s4PermVillage: makeField('বসাকুষ্টিয়া'),
    wardQuickChips: { innerHTML: '' },
    btnToggleWardLock: { textContent: '', setAttribute() {} },
    wardLockStatus: { textContent: '' },
    btnToggleAddressLock: { textContent: '', setAttribute() {}, closest: () => ({ classList: { toggle() {} } }) },
    addressLockStatus: { textContent: '' },
    btnToggleVillageLock: { textContent: '', setAttribute() {} },
    villageLockStatus: { textContent: '' },
    villageListChips: { innerHTML: '' }
  };
  const sandbox = createSandbox({
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key)
    },
    document: { createElement: () => ({ value: '', textContent: '' }) },
    $: (id) => elements[id] || null,
    escapeHtml: (value) => String(value),
    showBanner() {},
    updatePermAddressVisibility() {},
    collectFormPayload() {}
  });
  vm.runInContext(code, sandbox, { filename: 'clone-ward-lock.js' });

  // 1. All 9 wards normalized and rendered cleanly
  assert.equal(sandbox.WARD_OPTIONS_1_TO_9.length, 9);
  assert.equal(sandbox.normalizeWardOptionValue('1'), 'ওয়ার্ড নং ০১');
  assert.equal(sandbox.normalizeWardOptionValue('৯'), 'ওয়ার্ড নং ০৯');
  assert.equal(sandbox.normalizeWardOptionValue('ওয়ার্ড নং ০৪'), 'ওয়ার্ড নং ০৪');

  // 2. Select Ward 3 and lock ONLY ward
  sandbox.setCloneWardValue('ওয়ার্ড নং ০৩');
  assert.equal(elements.s4Ward.value, 'ওয়ার্ড নং ০৩');
  assert.match(elements.s4Ward.innerHTML, /ওয়ার্ড নং ০১/);
  assert.match(elements.s4Ward.innerHTML, /ওয়ার্ড নং ০৯/);
  sandbox.toggleCloneWardLock();
  assert.equal(elements.s4Ward.disabled, true);
  assert.equal(storage.get('fc_oa_ward_locked'), 'true');
  assert.equal(storage.get('fc_oa_locked_ward'), 'ওয়ার্ড নং ০৩');

  // New application reset must keep locked Ward 3 while village remains unlocked
  elements.s4Ward.value = 'ওয়ার্ড নং ০৭';
  sandbox.applyDefaultSajibAddressToForm(true);
  assert.equal(elements.s4Ward.value, 'ওয়ার্ড নং ০৩');
  assert.equal(elements.s4PermWard.value, 'ওয়ার্ড নং ০৩');
  assert.equal(elements.s4Village.disabled, false);

  // Unlock ward
  sandbox.toggleCloneWardLock();
  assert.equal(elements.s4Ward.disabled, false);

  // 3. Full Address + Ward Lock locks custom union, postcode, village, and ward 9 together
  elements.s4Union.value = 'হাবাসপুর';
  elements.s4Postcode.value = '7720';
  elements.s4Ward.value = 'ওয়ার্ড নং ০৯';
  elements.s4Village.value = 'চর হাবাসপুর';
  sandbox.toggleCloneAddressLock();
  assert.equal(storage.get('fc_oa_address_locked'), 'true');
  assert.equal(elements.s4Ward.disabled, true);
  assert.equal(elements.s4Village.disabled, true);
  assert.equal(elements.s4Union.readOnly, true);
  assert.equal(elements.s4Postcode.readOnly, true);

  // Resetting form restores the full locked address with ward 9
  elements.s4Union.value = 'কলিমহর';
  elements.s4Ward.value = 'ওয়ার্ড নং ০১';
  elements.s4Village.value = 'বসাকুষ্টিয়া';
  sandbox.applyDefaultSajibAddressToForm(true);
  assert.equal(elements.s4Union.value, 'হাবাসপুর');
  assert.equal(elements.s4Ward.value, 'ওয়ার্ড নং ০৯');
  assert.equal(elements.s4Village.value, 'চর হাবাসপুর');
  assert.equal(elements.s4Postcode.value, '7720');

  // Unlock full address restores editability
  sandbox.toggleCloneAddressLock();
  assert.equal(elements.s4Ward.disabled, false);
  assert.equal(elements.s4Village.disabled, false);
  assert.equal(elements.s4Union.readOnly, false);
});

test('Bookmarklet & Extension support Ward 1-9 selection, Ward Lock, Full Address+Ward Lock, and auto-sync unlocked portal Ward dropdowns', async () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(relPath);
    assert.match(src, /id="fc-s4-ward-sel"/, `${relPath} must expose Ward 1-9 select in Step 4 toolbar`);
    assert.match(src, /data-s4-act="toggle-ward-lock"/, `${relPath} must expose Ward Lock action in Step 4 toolbar`);
    assert.match(src, /data-s4-act="toggle-addr-lock"/, `${relPath} must expose Address+Ward Lock action in Step 4 toolbar`);

    const decls = [
      'normalizeDigits',
      'normalizeBn',
      'toBnDigits',
      'safeJsonParse',
      'getSavedAddressConfig',
      'saveAddressConfig',
      'isPanelActiveVisible',
      'isSection4PortalLoading',
      'waitForSection4LoadingDone',
      'buildAddressSelectCandidates',
      'isNodeBetweenInOrder',
      'getSection4AddressElements',
      'isS4CheckboxChecked',
      'setS4CheckboxState',
      'syncAddressDropdownMap',
      'syncCollectionAddressDropdowns',
      'syncPermanentAddressFromCollection',
      'inspectSection4Address',
      'attachSection4EditGuard',
      'handleSection4Address',
    ];
    const code = extractDeclCode(src, decls);
    const storage = {};
    const colVals = { division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা', subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭' };
    const permVals = { division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা', subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭' };
    let colPostVal = '7721';
    let colVilVal = 'বসাকুষ্টিয়া';
    let permPostVal = '7721';
    let permVilVal = 'বসাকুষ্টিয়া';
    let permChecked = true;

    const chipCol = { textContent: 'ফ্যামিলি কার্ড তথ্য সংগ্রহের ঠিকানা', classList: { contains: (c) => c === 'v-chip' }, children: [] };
    const chipPerm = { textContent: 'স্থায়ী ঠিকানা', classList: { contains: (c) => c === 'v-chip' }, children: [] };
    const mkSel = (lbl, key, isPerm) => ({
      children: [],
      dataset: {},
      classList: { contains: () => false },
      addEventListener() {},
      querySelector: (sel) => {
        if (sel === 'label') return { textContent: lbl };
        if (sel === '.v-select') return {};
        if (sel === '.v-select__selection') {
          const v = isPerm ? permVals[key] : colVals[key];
          return v ? { textContent: v } : null;
        }
        return null;
      }
    });
    const keys = ['division', 'district', 'areaType', 'upazila', 'subLocation', 'union', 'ward'];
    const labels = { division: 'বিভাগ *', district: 'জেলা *', areaType: 'এলাকার ধরন *', upazila: 'উপজেলা *', subLocation: 'সাব লোকেশন *', union: 'ইউনিয়ন *', ward: 'ওয়ার্ড *' };
    const colCols = keys.map((k) => mkSel(labels[k], k, false));
    const permCols = keys.map((k) => mkSel(labels[k], k, true));
    const colPostInp = { type: 'text', disabled: false, readOnly: false, dataset: {}, get value() { return colPostVal; }, set value(v) { colPostVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড' }) } : null) };
    const colVilInp = { type: 'text', disabled: false, readOnly: false, dataset: {}, get value() { return colVilVal; }, set value(v) { colVilVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং *' }) } : null) };
    const permPostInp = { type: 'number', disabled: false, readOnly: false, dataset: {}, get value() { return permPostVal; }, set value(v) { permPostVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড' }) } : null) };
    const permVilInp = { type: 'text', disabled: false, readOnly: false, dataset: {}, get value() { return permVilVal; }, set value(v) { permVilVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং *' }) } : null) };
    const permCb = {
      type: 'checkbox',
      get checked() { return permChecked; },
      set checked(v) { permChecked = Boolean(v); },
      getAttribute: (a) => (a === 'aria-checked' ? (permChecked ? 'true' : 'false') : null),
      click() { permChecked = !permChecked; },
      dispatchEvent() {},
      addEventListener() {},
      closest: () => null
    };
    const fakeTab2 = {
      children: [chipCol, ...colCols, colPostInp, colVilInp, chipPerm, permCb, ...permCols, permPostInp, permVilInp],
      dataset: {},
      classList: { contains: () => true },
      getAttribute: () => 'true',
      style: {},
      querySelectorAll: (sel) => {
        if (sel.includes('.v-chip')) return [chipCol, chipPerm];
        if (sel.includes('checkbox')) return [permCb];
        if (sel.includes('input:not([type="hidden"])')) return [colPostInp, colVilInp, permCb, permPostInp, permVilInp];
        if (sel.includes('.col')) return [...colCols, ...permCols];
        return [];
      },
      querySelector: (sel) => (sel.includes('checkbox') ? permCb : null)
    };

    const ctx = createSandbox({
      activeLockedApp: null,
      lastAddressToolbarTab: null,
      isSyncingSection4Dropdowns: false,
      isHandlingSection4: false,
      pendingSection4Force: false,
      lastClickedS4DropdownSection: '',
      injectSection4AddressToolbar: () => {},
      updateSummaryBadge: () => {},
      updateVillageSelectDropdown: () => {},
      updateModalVillageSelect: () => {},
      savedVillageList: [],
      savedDefaultVillage: '',
      savedPostcode: '7721',
      inputPostcode: null,
      selectVillage: null,
      isElementVisible: () => true,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      localStorage: {
        getItem: (k) => (k in storage ? storage[k] : null),
        setItem: (k, v) => { storage[k] = String(v); },
        removeItem: (k) => { delete storage[k]; }
      },
      document: {
        body: { children: [fakeTab2] },
        activeElement: null,
        getElementById: () => null,
        querySelector: (sel) => (sel.includes('"2"') ? fakeTab2 : null),
        querySelectorAll: () => []
      },
      setReactiveValue: (el, v) => { el.value = v; return true; },
      selectSingleVuetifyOption: async (col, cands) => {
        const ci = colCols.indexOf(col);
        if (ci >= 0) { colVals[keys[ci]] = cands[0]; return true; }
        const pi = permCols.indexOf(col);
        if (pi >= 0) { permVals[keys[pi]] = cands[0]; return true; }
        return false;
      },
      Event: class Event { constructor(t) { this.type = t; } }
    });
    vm.runInContext(code, ctx, { filename: relPath });

    // 1. Lock Ward 4 -> attempting to change ward while locked must keep Ward 4
    const lockedW = ctx.saveAddressConfig({ ward: '4', wardLocked: true });
    assert.equal(lockedW.ward, 'ওয়ার্ড নং ০৪');
    assert.equal(lockedW.wardLocked, true);
    const blockedChange = ctx.saveAddressConfig({ ward: 'ওয়ার্ড নং ০৯' });
    assert.equal(blockedChange.ward, 'ওয়ার্ড নং ০৪', `${relPath}: locked ward must reject accidental overwrite`);

    // 2. Non-forced handleSection4Address must update unlocked portal Collection Ward (from prefilled 07 -> 04) AND Permanent Ward!
    await ctx.handleSection4Address();
    assert.equal(colVals.ward, 'ওয়ার্ড নং ০৪', `${relPath}: unlocked Collection Ward must update to locked Ward 04`);
    assert.equal(permVals.ward, 'ওয়ার্ড নং ০৪', `${relPath}: Permanent Ward must mirror updated Ward 04`);

    // 3. Full Address + Ward Lock (Ward 8 + custom village & postcode)
    const lockedAddr = ctx.saveAddressConfig({
      union: 'যশাই',
      ward: '8',
      postcode: '7722',
      village: 'বালিয়াকান্দি পাড়া',
      addressLocked: true
    });
    assert.equal(lockedAddr.addressLocked, true);
    assert.equal(lockedAddr.wardLocked, true);
    assert.equal(lockedAddr.ward, 'ওয়ার্ড নং ০৮');
    assert.equal(lockedAddr.village, 'বালিয়াকান্দি পাড়া');
    const blockedAddrChange = ctx.saveAddressConfig({ village: 'অন্য গ্রাম', postcode: '9999', ward: '1' });
    assert.equal(blockedAddrChange.village, 'বালিয়াকান্দি পাড়া', `${relPath}: locked address must protect village`);
    assert.equal(blockedAddrChange.ward, 'ওয়ার্ড নং ০৮', `${relPath}: locked address must protect ward`);

    await ctx.handleSection4Address();
    assert.equal(colVals.union, 'যশাই');
    assert.equal(colVals.ward, 'ওয়ার্ড নং ০৮');
    assert.equal(colVilVal, 'বালিয়াকান্দি পাড়া');
    assert.equal(colPostVal, '7722');
    assert.equal(permVals.ward, 'ওয়ার্ড নং ০৮');
    assert.equal(permVilVal, 'বালিয়াকান্দি পাড়া');

    // 4. Unlocking allows free edits again
    const unlocked = ctx.saveAddressConfig({ addressLocked: false });
    assert.equal(unlocked.addressLocked, false);
    assert.equal(unlocked.wardLocked, false);
    const changedAfterUnlock = ctx.saveAddressConfig({ ward: '2', village: 'নতুন গ্রাম' });
    assert.equal(changedAfterUnlock.ward, 'ওয়ার্ড নং ০২');
    assert.equal(changedAfterUnlock.village, 'নতুন গ্রাম');

    // 5. Live portal parity: when Collection Ward is server-disabled at Ward 07 but Permanent Ward is enabled,
    // locking Ward 06 MUST apply Ward 06 to Permanent Ward instead of mirroring disabled Ward 07 back!
    colVals.ward = 'ওয়ার্ড নং ০৭';
    permVals.ward = 'ওয়ার্ড নং ০৭';
    const colWardCol = colCols[keys.indexOf('ward')];
    const origContains = colWardCol.classList.contains;
    colWardCol.classList.contains = (cls) => cls === 'v-input--is-disabled';
    ctx.saveAddressConfig({ ward: '6', wardLocked: true });
    delete fakeTab2.dataset.fcS4DropTries;
    delete fakeTab2.dataset.fcS4PermTries;
    await ctx.handleSection4Address({ force: true, preferSaved: true });
    assert.equal(colVals.ward, 'ওয়ার্ড নং ০৭', `${relPath}: server-disabled Collection Ward must stay untouched`);
    assert.equal(permVals.ward, 'ওয়ার্ড নং ০৬', `${relPath}: unlocked Permanent Ward must get locked Ward 06 instead of disabled Collection Ward 07`);
    colWardCol.classList.contains = origContains;
  }
});

test('Clone App essential field validation checks definite conflicts cleanly without AI supervisor gate', () => {
  const src = readRepoFile('public/online-application-family-card/app.js');
  const code = extractDeclCode(src, ['validateCloneFormEssentials']);
  const ctx = createSandbox({
    normalizeDigits: (value) => String(value || ''),
    normalizeMobile: (value) => String(value || ''),
    normalizeRoomCode: (value) => String(value || '').trim().toUpperCase(),
    computeAgeFromDob: (value) => value === '1984-05-06' ? '42' : '',
    toBnDigits: (value) => String(value)
  });
  vm.runInContext(code, ctx);

  const valid = {
    canonical_doc_number: '1234567890',
    dob: '1984-05-06',
    name_bn: 'আবেদনকারী',
    mobile_number: '01711000111',
    payload: {
      step1: { docNumber: '1234567890' },
      step4: { village: 'গ্রাম' },
      step5: { totalMembers: 2, maleCount: 1, femaleCount: 1, transCount: 0 },
      step9_members: [{ docNum: '1234567891' }],
      step10_money: { food: 2500 },
      step12_consent: { agreed: true }
    }
  };
  const validReview = ctx.validateCloneFormEssentials(valid);
  assert.equal(validReview.blockers.length, 0);

  ctx.activeAppOriginalMeta = { canonicalDocNumber: '1234567890' };
  const changedApplicant = { ...valid, canonical_doc_number: '1234567899' };
  assert.ok(ctx.validateCloneFormEssentials(changedApplicant).blockers.some((item) => item.id === 'SUP-IDENTITY-REPLACEMENT'));
  ctx.activeAppOriginalMeta = null;
  ctx.activeDraftScope = { roomCode: 'FC-101', collectorName: 'Collector A' };
  const changedScope = { ...valid, room_code: 'FC-102', collector_name: 'Collector A' };
  assert.ok(ctx.validateCloneFormEssentials(changedScope).blockers.some((item) => item.id === 'SUP-DRAFT-SCOPE'));
  ctx.activeDraftScope = null;

  const invalid = JSON.parse(JSON.stringify(valid));
  invalid.canonical_doc_number = '123';
  invalid.mobile_number = '000';
  invalid.payload.step4.village = '';
  invalid.payload.step5.totalMembers = 3;
  invalid.payload.step5.maleCount = 1.5;
  invalid.payload.step9_members[0].docNum = '1234567890';
  invalid.payload.step9_members[0].docType = 'birth_certificate';
  invalid.payload.step7_nominee = { docNumber: '123' };
  invalid.payload.step12_consent.agreed = false;
  const invalidReview = ctx.validateCloneFormEssentials(invalid);
  const blockerIds = new Set(invalidReview.blockers.map((item) => item.id));
  for (const id of ['SUP-IDENTITY', 'SUP-MOBILE', 'SUP-VILLAGE', 'SUP-MEMBER-COUNT', 'SUP-MEMBER-TOTAL', 'SUP-MEMBER-GENDER', 'SUP-DUPLICATE-ID-1', 'SUP-MEMBER-DOC-1', 'SUP-NOMINEE-DOC', 'SUP-CONSENT']) {
    assert.ok(blockerIds.has(id), `expected essential validation blocker ${id}`);
  }

  const submitCode = extractDeclCode(src, ['submitApplication']);
  assert.match(submitCode, /const review = validateCloneFormEssentials\(body\)/);
  assert.doesNotMatch(submitCode, /renderClonePmtGate|supervisorWarningsAcknowledged/);
  assert.doesNotMatch(submitCode, /autoDistribute2500\(\)/, 'submission must not silently rebalance household declarations');
  assert.match(submitCode, /protectedBlockers/, 'loaded applications must retain applicant and room identity on draft saves too');
  assert.match(submitCode, /endCloneSurveyTimer\(body/, 'the timer ends only after server/outbox queue acceptance');
});

test('Clone App local draft keys are isolated by room and collector', () => {
  const src = readRepoFile('public/online-application-family-card/app.js');
  const code = extractDeclCode(src, [
    'STORAGE_KEYS',
    'encodeCloneDraftScope',
    'getCloneDraftStorageKey',
    'getCloneDraftPointerKey',
    'getCloneDraftIdbKey'
  ]);
  const ctx = createSandbox();
  vm.runInContext(code, ctx);
  const scopeA = { roomCode: 'FC-101', collectorName: 'Collector A' };
  const scopeB = { roomCode: 'FC-102', collectorName: 'Collector A' };
  const scopeC = { roomCode: 'FC-101', collectorName: 'Collector B' };
  const keyA = ctx.getCloneDraftStorageKey(scopeA, 'session-1');
  assert.notEqual(keyA, ctx.getCloneDraftStorageKey(scopeB, 'session-1'));
  assert.notEqual(keyA, ctx.getCloneDraftStorageKey(scopeC, 'session-1'));
  assert.notEqual(ctx.getCloneDraftPointerKey(scopeA), ctx.getCloneDraftPointerKey(scopeB));
  assert.notEqual(ctx.getCloneDraftIdbKey(scopeA, 'session-1'), ctx.getCloneDraftIdbKey(scopeA, 'session-2'));
});

test('Clone App main applicant overrides preserve editable income and occupation, and zero student income', () => {
  const oaApp = readRepoFile('public/online-application-family-card/app.js');
  const builderCode = extractDeclCode(oaApp, ['buildSelfMemberEntry']);
  const fields = {
    s1DocNumber: { value: '1234567890' },
    s1Dob: { value: '1984-05-06' },
    s1DocType: { value: 'nid' },
    s1Gender: { value: 'নারী' },
    s2NameBn: { value: 'আবেদনকারী' },
    s2NameEn: { value: 'APPLICANT' },
    s2FatherBn: { value: 'পিতা' },
    s2MotherBn: { value: 'মাতা' },
    s2Marital: { value: 'বিবাহিত' },
    s2Religion: { value: 'হিন্দু' },
    s8HeadEdu: { value: 'নিরক্ষর' },
  };
  const sandbox = createSandbox({
    $: (id) => fields[id] || null,
    selfMemberOverrides: {
      occupation: 'ব্যবসা',
      isStudent: 'না',
      annualIncome: '135000',
      healthStatus: 'কর্মক্ষম',
      govtJob: 'না',
      disability: 'হ্যাঁ',
    },
    canonicalizeDocNumber: () => '1234567890',
    standardizeDate: (value) => value,
    normalizeStep8Education: (value) => value,
    mapStep8EduToPortalMemberEdu: () => 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি',
    mapHeadEduToMemberEdu: () => '',
    deriveCloneLiteracyFromEdu: () => 'কোনোটিই পারেন না',
    computeAgeFromDob: () => 42,
    simpleBnToEnUpper: (value) => String(value).toUpperCase(),
  });
  vm.runInContext(builderCode, sandbox);

  const applicant = sandbox.buildSelfMemberEntry({});
  assert.equal(applicant.religion, 'হিন্দু');
  assert.equal(applicant.occupation, 'ব্যবসা');
  assert.equal(applicant.annualIncome, '135000');
  assert.equal(applicant.healthStatus, 'কর্মক্ষম');
  assert.equal(applicant.govtJob, 'না');
  assert.equal(applicant.disability, 'হ্যাঁ');

  sandbox.selfMemberOverrides.isStudent = 'হ্যাঁ';
  sandbox.selfMemberOverrides.annualIncome = '50000';
  const student = sandbox.buildSelfMemberEntry({});
  assert.equal(student.isStudent, 'হ্যাঁ');
  assert.equal(student.annualIncome, '0');
  assert.equal(student.occupation, 'ছাত্র/ছাত্রী');
});

test('Full Step 1-11 Audit Fixes: Configurable defaults, speedups, loop guard, MFS fix, Nominee automation & Clone App customizer', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaCss = readRepoFile('public/online-application-family-card/style.css');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');

  // 1. VM test: Bookmarklet persisted defaults (Step 2, Step 4 full address, Step 6 Bank/MFS, Step 9 Member defaults)
  const defCode = extractDeclCode(bmSrc, [
    'SAJIB_PORTAL_ADDRESS_DEFAULTS',
    'DEFAULT_BANK_BRANCH',
    'normalizeDigits',
    'normalizeBn',
    'safeJsonParse',
    'updateVillageSelectDropdown',
    'getSavedAddressConfig',
    'saveAddressConfig',
    'getSavedStep2Defaults',
    'saveStep2Defaults',
    'getSavedStep6Defaults',
    'saveStep6Defaults',
    'getSavedMemberDefaults',
    'saveMemberDefaults',
  ]);
  const lsStore = new Map();
  const defSandbox = createSandbox({
    localStorage: {
      getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => lsStore.set(k, String(v)),
      removeItem: (k) => lsStore.delete(k),
    },
    document: {
      getElementById: () => null,
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(defCode, defSandbox);

  defSandbox.saveStep2Defaults({ marital: 'বিধবা', religion: 'সনাতন' });
  assert.deepEqual({ ...defSandbox.getSavedStep2Defaults() }, { marital: 'বিধবা', religion: 'সনাতন' });

  defSandbox.saveAddressConfig({ division: 'খুলনা', district: 'কুষ্টিয়া', upazila: 'কুমারখালী', union: 'যদুবয়রা', ward: 'ওয়ার্ড নং ০৩', postcode: '7010', village: 'জোতপাড়া', permSameDefault: false });
  const addrCfg = defSandbox.getSavedAddressConfig();
  assert.equal(addrCfg.division, 'খুলনা');
  assert.equal(addrCfg.district, 'কুষ্টিয়া');
  assert.equal(addrCfg.union, 'যদুবয়রা');
  assert.equal(addrCfg.postcode, '7010');
  assert.equal(addrCfg.village, 'জোতপাড়া');
  assert.equal(addrCfg.permSameDefault, false);

  defSandbox.saveStep6Defaults({ accountType: 'এমএফএস', ownership: 'স্বামী', bankName: 'জনতা ব্যাংক', mfsProvider: 'বিকাশ', branchText: 'পাংশা শাখা' });
  const s6Def = defSandbox.getSavedStep6Defaults();
  assert.equal(s6Def.accountType, 'এমএফএস');
  assert.equal(s6Def.ownership, 'স্বামী');
  assert.equal(s6Def.mfsProvider, 'বিকাশ');
  assert.equal(s6Def.branchText, 'পাংশা শাখা');

  defSandbox.saveMemberDefaults({ safetyNet: 'না', dssTraining: 'হ্যাঁ', govCardDefault: 'বয়স্ক ভাতা', adultStudent: 'না' });
  const memDef = defSandbox.getSavedMemberDefaults();
  assert.equal(memDef.religion, 'সনাতন'); // inherits Step 2 religion unless overridden
  assert.equal(memDef.safetyNet, 'না');
  assert.equal(memDef.dssTraining, 'হ্যাঁ');
  assert.equal(memDef.govCardDefault, 'বয়স্ক ভাতা');

  // 2. VM test: Step 6 MFS detection when branchSelect still lingers in DOM + Step 8 '১০+' rule
  const s6Code = extractDeclCode(bmSrc, [
    'normalizeBn',
    'DEFAULT_BANK_BRANCH',
    'getDefaultBankBranch',
    'looseBranchKey',
    'branchMatches',
    'readSection6BranchState',
    'isSelectedBranchMatch',
    'getSection6BankElements',
    'inspectSection6Bank',
  ]);
  const s6Panel = {
    querySelectorAll: () => [],
    querySelector: (sel) => {
      if (sel.includes('v-radio.v-item--active')) return { textContent: 'এমএফএস' };
      return null;
    },
  };
  const s6Sandbox = createSandbox({
    localStorage: { getItem: () => null },
    getDefaultBankBranch: () => 'মাছপাড়া শাখা',
    document: {
      querySelector: (sel) => (sel.includes('data-family-card-tab="4"') ? s6Panel : null),
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(s6Code, s6Sandbox);
  // Simulate branchSelect lingering in DOM while accountTypeText is এমএফএস
  s6Sandbox.getSection6BankElements = () => ({
    panel: s6Panel,
    hasBankRadio: true,
    hasMfsRadio: true,
    accountTypeText: 'এমএফএস',
    ownershipSelect: { querySelector: () => ({ textContent: 'নিজ' }) },
    bankNameSelect: null,
    mfsProviderSelect: { querySelector: () => ({ textContent: 'নগদ' }) },
    branchSelect: { querySelector: () => null, classList: { contains: () => false }, dataset: {} },
  });
  const mfsInsp = s6Sandbox.inspectSection6Bank();
  assert.equal(mfsInsp.isBankAccount, false);
  assert.equal(mfsInsp.branchOk, true);
  assert.equal(mfsInsp.allValid, true);

  // 3. VM test: Step 8 >=10 members includes '১০+'
  const rCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'toBnDigits',
    'safeJsonParse',
    'standardizeDate',
    'countMinorMembers',
    'mapMemberEduToStep7Bucket',
    'resolveHeadAgeBand',
    'resolveSmartSpouseEducation',
    'getSection7Rules',
  ]);
  const rSandbox = createSandbox({
    localStorage: { getItem: () => null },
    document: { querySelector: () => null, querySelectorAll: () => [] },
  });
  vm.runInContext(rCode, rSandbox);
  const rules11 = rSandbox.getSection7Rules({ totalCount: 11, abroadMale: 0, abroadFemale: 0, abroadTrans: 0 }, { maritalStatus: 'বিবাহিত', minorCount: 0 });
  const hmRule = rules11.find((r) => r.key === 'household_members');
  assert.ok(hmRule.candidates.includes('১১') && hmRule.candidates.includes('১০+'));

  // 4. VM test: Step 11 inspectSection10EntryUser classifies .v-select inside .col accurately
  const s10Code = extractDeclCode(bmSrc, [
    'normalizeBn',
    'classifyS10FieldRole',
    'resolveS10BoxLabel',
    'inspectSection10EntryUser',
  ]);
  const vSelInput = { type: 'text', value: '', readOnly: true, disabled: false, tagName: 'INPUT', required: true, getAttribute: () => null };
  const vSelInner = {
    classList: { contains: (c) => c === 'v-input' || c === 'v-select' },
    getAttribute: () => null,
    closest: (s) => (s.includes('.col') ? outerCol : null),
    previousElementSibling: null,
    parentElement: null,
    querySelector: (sel) => {
      if (sel.includes('label')) return { textContent: 'পদবী*', closest: () => null };
      if (sel.includes('input')) return vSelInput;
      if (sel.includes('.v-select__selection')) return { textContent: 'ইনুমারেটর' };
      return null;
    },
  };
  const outerCol = {
    classList: { contains: (c) => c === 'col' },
    getAttribute: () => null,
    closest: () => null,
    previousElementSibling: null,
    parentElement: null,
    querySelector: (sel) => {
      if (sel === '.v-select' || sel.includes('.v-select')) return sel === '.v-select' ? vSelInner : { textContent: 'ইনুমারেটর' };
      if (sel.includes('label')) return { textContent: 'পদবী*', closest: () => null };
      if (sel.includes('input')) return vSelInput;
      return null;
    },
  };
  const s10Panel = {
    querySelectorAll: (sel) => {
      if (sel === '[role="radiogroup"]') return [];
      if (sel === '.v-input') return [vSelInner];
      if (sel.includes('.col')) return [outerCol];
      return [];
    },
  };
  const s10Sandbox = createSandbox({
    document: { querySelector: (sel) => (sel.includes('data-family-card-tab="7"') ? s10Panel : null) },
  });
  vm.runInContext(s10Code, s10Sandbox);
  const s10Insp = s10Sandbox.inspectSection10EntryUser();
  assert.equal(s10Insp.fields.length, 1);
  assert.equal(s10Insp.fields[0].type, 'select');
  assert.equal(s10Insp.fields[0].readonly, false);
  assert.equal(s10Insp.fields[0].value, 'ইনুমারেটর');

  // 5. Structural contracts across Bookmarklet, Extension, and Clone App
  assert.match(bmSrc, /fcS4DropTries/);
  assert.match(bmSrc, /id="fc-s4-full-addr-details"/);
  assert.match(bmSrc, /id="fc-s9-btn-reset-def"/);
  assert.match(bmSrc, /function inspectSectionNominee/);
  assert.match(bmSrc, /if \(isPanelVis\('8'\)\) await handleSectionNominee\(\)/);
  assert.match(bmSrc, /TAB_STEP_FALLBACK_IDX\s*=\s*\{[^}]*'7':\s*10,\s*'11':\s*11/);
  assert.match(bmSrc, /__fcPreOptimized/);
  assert.match(bmSrc, /fcMemberDefaultsSig/);
  assert.match(bmSrc, /!opts\.waitForOptionsMs\s*&&\s*nonEmptyMisses\s*>=\s*2/);
  assert.match(bmSrc, /setTimeout\(runPortalAutomations,\s*250\)/);
  assert.match(extSrc, /setTimeout\(runExtensionAutomations,\s*250\)/);
  assert.match(extSrc, /explicitMfs/);

  // Clone App: no duplicate <section class="oa-step-card" data-step="2">, has customizer & manualOnlyMode
  const step2Matches = oaHtml.match(/<section class="oa-step-card" data-step="2">/g) || [];
  assert.equal(step2Matches.length, 1, 'Clone App must have exactly 1 <section data-step="2">');
  assert.match(oaHtml, /id="btnToggleAllDefaults"/);
  assert.match(oaHtml, /id="btnSaveOaDefaults"/);
  assert.match(oaCss, /\.oa-wrap\.oa-show-all-defaults \.oa-hidden-auto/);
  assert.match(oaApp, /_manualOnlyMode:\s*true/);
  assert.match(oaApp, /_customizedSteps:\s*Array\.from\(customizedStepsSet\)/);
  assert.match(oaApp, /fc_oa_custom_defaults_v1/);
});

test('Cross-Step Similar & Dependent Field Synchronization across Bookmarklet, Extension & Clone App', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');

  // 1. VM test: Bookmarklet mapHeadEduToMemberEdu & Clone App smartSyncMemberEntry (isStudent / occupation / safetyNet)
  const bmDepCode = extractDeclCode(bmSrc, ['normalizeBn', 'mapHeadEduToMemberEdu']);
  const bmDepSandbox = createSandbox();
  vm.runInContext(bmDepCode, bmDepSandbox);
  assert.equal(bmDepSandbox.mapHeadEduToMemberEdu('নিরক্ষর'), 'অক্ষরজ্ঞানহীন');
  assert.equal(bmDepSandbox.mapHeadEduToMemberEdu('কোনো প্রাতিষ্ঠানিক শিক্ষা নেই'), 'অক্ষরজ্ঞানহীন');
  assert.equal(bmDepSandbox.mapHeadEduToMemberEdu('এসএসসি / সমমান'), 'মাধ্যমিক');
  assert.equal(bmDepSandbox.mapHeadEduToMemberEdu('এইচএসসি / সমমান'), 'উচ্চ মাধ্যমিক');

  const oaDepCode = extractDeclCode(oaApp, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'simpleBnToEnUpper',
    'normalizeMobile',
    'updateS2ScannedSummary',
    'smartSyncMemberEntry',
    'syncS2MobileDependents',
    'syncStep5MfsToStep6',
  ]);
  const mockOaEls = {
    s1Gender: { value: 'নারী' },
    s2NameBn: { value: 'নুরজাহান' },
    s2SpouseBn: { value: 'করিম' },
    s2Mobile: { value: '01712345678' },
    s5Mfs: { value: 'বিকাশ' },
    s6AccountType: { value: 'এমএফএস' },
    s6BankName: { value: 'নগদ', dataset: {} },
    s6AccountNumber: { value: '', dataset: {} },
    s7NomMobile: { value: '', dataset: {} },
    badgeStep6: { textContent: '' },
  };
  const oaDepSandbox = createSandbox({
    canonicalizeDocNumber: () => '',
    standardizeDate: () => '',
    computeAgeFromDob: () => '',
    updateStep6Badge: () => {},
    $: (id) => mockOaEls[id] || null,
  });
  vm.runInContext(oaDepCode, oaDepSandbox);

  // Mobile -> Step 6 MFS Account & Step 7 Nominee Mobile sync
  oaDepSandbox.syncS2MobileDependents();
  assert.equal(mockOaEls.s6AccountNumber.value, '01712345678');
  assert.equal(mockOaEls.s7NomMobile.value, '01712345678');

  // Step 5 MFS -> Step 6 MFS provider sync
  oaDepSandbox.syncStep5MfsToStep6();
  assert.equal(mockOaEls.s6BankName.value, 'বিকাশ');

  // Member dependencies: isStudent, occupation, safetyNet
  const stuMem = { relation: 'পুত্র', isStudent: 'হ্যাঁ', occupation: '', education: 'অক্ষরজ্ঞানহীন', literacy: '', govCardType: '' };
  oaDepSandbox.smartSyncMemberEntry(stuMem, 'isStudent');
  assert.equal(stuMem.occupation, 'ছাত্র/ছাত্রী');
  assert.equal(stuMem.healthStatus, 'কর্মক্ষম');
  assert.equal(stuMem.annualIncome, '0');
  assert.equal(stuMem.govtJob, 'না');
  assert.equal(stuMem.govCardType, 'উপবৃত্তি কার্ড (শিক্ষা)');
  assert.equal(stuMem.literacy, 'পড়তে ও লিখতে পারেন');

  const safeMem = { safetyNet: 'না', govCardType: 'টিসিবি কার্ড' };
  oaDepSandbox.smartSyncMemberEntry(safeMem, 'safetyNet');
  assert.equal(safeMem.govCardType, '');

  // 2. Contract assertions across Bookmarklet, Extension, and Clone App
  assert.match(bmSrc, /function syncCrossStepDependencies/);
  assert.match(bmSrc, /mappedHeadEdu = mapHeadEduToMemberEdu/);
  assert.match(bmSrc, /s5LinkedMfs/);
  assert.match(bmSrc, /curCookingFuel\.includes\('এলপিজি'\)/);
  assert.match(bmSrc, /rule\.key === 'diesel_usage' && curLaborSector/);
  assert.match(extSrc, /s5LinkedMfs/);
  assert.match(extSrc, /curCookingFuel\.includes\('এলপিজি'\)/);
  assert.match(oaApp, /function syncStep10IfAuto/);
  assert.match(oaApp, /\$\('s8Rooms'\)\.value = total >= 5 \? '3' : '2'/);

  // 3. VM & structural tests for পরিত্যক্ত / বিপত্নীক marital edge cases, same-NID nominee guard, .v-select S10, and abroad clamping
  const marCode = extractDeclCode(bmSrc, ['normalizeBn', 'resolveSmartSpouseEducation']);
  const marSandbox = createSandbox();
  vm.runInContext(marCode, marSandbox);
  assert.equal(marSandbox.resolveSmartSpouseEducation('পরিত্যক্ত')[0], 'স্বামী নেই/ প্রযোজ্য নয়');
  assert.equal(marSandbox.resolveSmartSpouseEducation('বিপত্নীক')[0], 'স্বামী নেই/ প্রযোজ্য নয়');

  const oaMarCode = extractDeclCode(oaApp, ['syncSmartStep8Marital']);
  const oaMarEls = { s2Marital: { value: 'পরিত্যক্ত' }, s8SpouseEdu: { value: 'নিরক্ষর', dataset: {} } };
  const oaMarSandbox = createSandbox({ $: (id) => oaMarEls[id] || null, updateStep8Badge: () => {} });
  vm.runInContext(oaMarCode, oaMarSandbox);
  oaMarSandbox.syncSmartStep8Marital();
  assert.equal(oaMarEls.s8SpouseEdu.value, 'স্বামী নেই/ প্রযোজ্য নয়');
  oaMarEls.s2Marital.value = 'বিপত্নীক';
  oaMarEls.s8SpouseEdu.value = 'নিরক্ষর';
  oaMarSandbox.syncSmartStep8Marital();
  assert.equal(oaMarEls.s8SpouseEdu.value, 'স্বামী নেই/ প্রযোজ্য নয়');

  const nomCode = extractDeclCode(bmSrc, ['normalizeDigits', 'normalizeBn', 'normalizeMobileNumber', 'inspectSectionNominee']);
  const nomSandbox = createSandbox({
    lastExtractedData: { nid_number: '5551234567' },
    activeLockedApp: { canonicalDocNumber: '5551234567' },
    document: { querySelector: () => ({}) },
    collectTabFieldEntries: () => [],
    findEntryByKeywords: (_entries, kws) => {
      const k = Array.isArray(kws) ? kws.join(',') : (kws?.keys || []).join(',');
      if (k.includes('নমিনীর নাম')) return { value: 'করিম মিয়া' };
      if (k.includes('পরিচিতি')) return { value: '5551234567' };
      if (k.includes('সম্পর্ক')) return { value: 'স্বামী' };
      return null;
    },
  });
  vm.runInContext(nomCode, nomSandbox);
  const nomDupCheck = nomSandbox.inspectSectionNominee({});
  assert.equal(nomDupCheck.sameDocAsApplicant, true);
  assert.equal(nomDupCheck.ok, false);

  assert.match(bmSrc, /findEntryByKeywords\(ents, FC_FIELD_SPECS\.nameBn\)/);
  assert.match(bmSrc, /clampedAbroadKeys/);
  assert.match(extSrc, /clampedAbroadKeys/);
  assert.match(bmSrc, /__fcVMenuSyncAttached/);
  assert.match(bmSrc, /if \(f\.type === 'select'\)/);
  assert.match(oaApp, /blockers\.push\(\.\.\.gate\.blockers\)/, 'clone app must enforce shared household validation blockers');

  // 4. Deep research engine/concurrency/relation fixes
  const engCode = extractDeclCode(bmSrc, ['normalizeBn', 'inferGenderFromRelation', 'isMenuHostClosed', 'collectVuetifyMenuItems']);
  const unrelatedMenuItem = { classList: { contains: () => false }, textContent: 'ভুল মেনু অপশন', offsetParent: {} };
  const engSandbox = createSandbox({
    document: {
      getElementById: (id) => (id === 'my-list' ? { classList: { contains: () => false }, querySelectorAll: () => [] } : null),
      querySelectorAll: () => [unrelatedMenuItem],
    },
  });
  vm.runInContext(engCode, engSandbox);
  assert.equal(engSandbox.inferGenderFromRelation('পুত্রবধূ'), 'নারী');
  assert.equal(engSandbox.inferGenderFromRelation('শাশুড়ি'), 'নারী');
  assert.equal(engSandbox.inferGenderFromRelation('জামাতা'), 'পুরুষ');
  assert.equal(engSandbox.inferGenderFromRelation('শ্বশুর'), 'পুরুষ');
  assert.equal(engSandbox.inferGenderFromRelation('হিজড়া'), 'হিজড়া');
  // When boundListEl exists in DOM with 0 items, must NOT leak unrelated menu items
  assert.deepEqual([...engSandbox.collectVuetifyMenuItems('my-list', 5)], []);

  assert.match(bmSrc, /isRunningPortalAutomations/);
  assert.match(bmSrc, /await handleSection4Address\(\)/);
  assert.match(bmSrc, /await handleSection7Eligibility\(\)/);
  assert.match(bmSrc, /await fillPortalFields\(/);
  assert.match(extSrc, /isRunningExtAutomations/);
  assert.match(extSrc, /await handleSection7Eligibility\(\)/);
  assert.match(extSrc, /await fillFormFields\(/);
  const appSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(appSrc, /\/\^\(\?:\\d\{10\}\|\\d\{13\}\|\\d\{17\}\)\$\//);
  assert.match(appSrc, /\/\^01\[3-9\]\\d\{8\}\$\//);
  assert.match(bmSrc, /#fc-bm-top-queue-bar\s*\{\s*position:\s*fixed;\s*top:\s*64px;\s*right:\s*12px;\s*left:\s*auto;/);
  assert.match(bmSrc, /localStorage\.getItem\('fc_dock_collapsed'\)/);

  // 5. NID-based backup/restore + expanded Step 1-11 cross-step dependencies
  const depCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'resolveSmartStep6Ownership',
    'getPrimaryApplicantNid',
  ]);
  const depSandbox = createSandbox({
    lastExtractedData: { nid_number: '১৯৯০১২৩৪৫৬৭৮৯', gender: 'নারী' },
    activeLockedApp: null,
    getApplicantProfileSignals: () => ({ marital: 'বিধবা', gender: 'নারী' }),
    readStep2FieldState: () => ({ marital: 'বিধবা' }),
  });
  vm.runInContext(depCode, depSandbox);
  assert.equal(depSandbox.getPrimaryApplicantNid(), '1990123456789');
  assert.equal(depSandbox.resolveSmartStep6Ownership('স্বামী'), 'নিজ');
  assert.equal(depSandbox.resolveSmartStep6Ownership('নিজ'), 'নিজ');

  assert.match(bmSrc, /async function restoreSurveyBackupByNid\(/);
  assert.match(bmSrc, /fc_nid_backup_\$\{primaryNid\}/);
  assert.match(bmSrc, /id="fc-bm-btn-restore-nid"/);
  assert.match(bmSrc, /isRentedHouse/);
  assert.match(bmSrc, /ctx\.areaType/);
  assert.match(bmSrc, /ctx\.headEducation/);
  assert.match(extSrc, /async function restoreSurveyBackupByNid\(/);
  assert.match(extSrc, /fc_nid_backup_\$\{primaryNid\}/);
  assert.match(extSrc, /function resolveSmartStep6Ownership\(/);

  // 6. PDF-derived exact portal options & Step 7 head age/education bucket mapping
  const pdfCode = extractDeclCode(bmSrc, [
    'normalizeBn',
    'inferGenderFromRelation',
    'mapMemberEduToStep7Bucket',
    'resolveHeadAgeBand',
    'resolveSmartSpouseEducation',
  ]);
  const pdfSandbox = createSandbox({});
  vm.runInContext(pdfCode, pdfSandbox);
  assert.equal(pdfSandbox.inferGenderFromRelation('শ্বাশুড়ি'), 'নারী');
  assert.deepEqual([...pdfSandbox.resolveHeadAgeBand(21)], ['১৮-৪০ বছর']);
  assert.deepEqual([...pdfSandbox.resolveHeadAgeBand(49)], ['৪১-৫৯ বছর']);
  assert.deepEqual([...pdfSandbox.resolveHeadAgeBand(65)], ['৬০ বছরের বেশী', '৬০ বছরের বেশি']);
  assert.equal(pdfSandbox.mapMemberEduToStep7Bucket('এইচএসসি / আলিম / এ-লেভেল', 'head'), 'ক্লাস ৬-১২ এর মধ্যে');
  assert.equal(pdfSandbox.mapMemberEduToStep7Bucket('স্নাতক (সম্মান)', 'spouse'), 'ক্লাস ১৩ শ্রেণির বেশি');
  assert.equal(pdfSandbox.resolveSmartSpouseEducation('তালাকপ্রাপ্ত', '', 'স্নাতক')[0], 'স্বামী নেই/ প্রযোজ্য নয়');

  // 7. PDF-audited presets & Turbo Fill control
  assert.match(bmSrc, /FC_SURVEY_PRESETS\s*=\s*\{/);
  assert.match(bmSrc, /function applySurveyPreset\(/);
  assert.match(bmSrc, /fc-bm-turbo-btn/);
  assert.match(bmSrc, /সমাজসেবা ভাতা কার্ড \(বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার\)/);
});

test('Step 4 স্থায়ী ঠিকানা: prevents infinite loop on dropdown click, uncheck, and concurrent syncs', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  const code = extractDeclCode(bmSrc, [
    'isS4CheckboxChecked',
  ]);
  const sandbox = createSandbox({});
  vm.runInContext(code, sandbox);

  // aria-checked="false" MUST win over stale .checked=true during Vue nextTick
  assert.equal(sandbox.isS4CheckboxChecked({ checked: true, getAttribute: (a) => (a === 'aria-checked' ? 'false' : null) }), false);
  assert.equal(sandbox.isS4CheckboxChecked({ checked: false, getAttribute: (a) => (a === 'aria-checked' ? 'true' : null) }), true);
  assert.equal(sandbox.isS4CheckboxChecked({ checked: false, getAttribute: () => null, closest: () => ({}) }), true);

  // Re-entrancy mutex & permanent-section checkbox-only sync in bookmarklet.js
  assert.match(bmSrc, /if \(typeof isSyncingSection4Dropdowns !== 'undefined' && isSyncingSection4Dropdowns && !opts\.allowReentry\)/);
  assert.match(bmSrc, /if \(!explicitUserAction && dstCol\.dataset\?\.fcS4UserEdited === 'true'\) continue;/);
  assert.match(bmSrc, /After all Collection Address data is filled, simply check "তথ্য সংগ্রহের ঠিকানা একই হলে ক্লিক করুন"/);

  // Instant Vue/Vuetify dropdown selection without visual menu popup
  const instantCode = extractDeclCode(bmSrc, [
    'normalizeBn',
    'normOptionText',
    'findVuetifySelectVm',
    'tryInstantVuetifySelect',
  ]);
  const instantSandbox = createSandbox({});
  vm.runInContext(instantCode, instantSandbox);

  let selectedItem = null;
  const mockVm = {
    items: [
      { id: 1, text: 'ইসলাম' },
      { id: 2, text: 'হিন্দু' },
    ],
    isMenuActive: true,
    getText: (it) => it.text,
    selectItem: (it) => { selectedItem = it; },
  };
  const mockCol = {
    classList: { contains: () => true },
    __vue__: mockVm,
  };
  assert.equal(instantSandbox.tryInstantVuetifySelect(mockCol, ['হিন্দু']), true);
  assert.deepEqual(selectedItem, { id: 2, text: 'হিন্দু' });
  assert.equal(mockVm.isMenuActive, false);
  // Empty items falls back cleanly to DOM click path
  assert.equal(instantSandbox.tryInstantVuetifySelect({ classList: { contains: () => true }, __vue__: { items: [], selectItem: () => {} } }, ['ইসলাম']), false);
});

test('Step 7 education options (খানা প্রধানের শিক্ষা & স্বামীর শিক্ষা) stored & detected from listbox/selection', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  const code = extractDeclCode(bmSrc, [
    'normalizeBn',
    'mapMemberEduToStep7Bucket',
    'STEP7_EDUCATION_OPTIONS',
    'readSelectedVuetifyOption',
    'resolveSmartSpouseEducation',
  ]);
  const sandbox = createSandbox({});
  vm.runInContext(code, sandbox);

  assert.deepEqual([...sandbox.STEP7_EDUCATION_OPTIONS.head], [
    'ক্লাস ১-৫ এর মধ্যে',
    'ক্লাস ৬-১২ এর মধ্যে',
    'ক্লাস ১৩ এর উপরে',
    'নিরক্ষর',
  ]);
  assert.ok(sandbox.STEP7_EDUCATION_OPTIONS.spouse.includes('ক্লাস ৬-১২ এর মধ্যে'));
  assert.ok(sandbox.STEP7_EDUCATION_OPTIONS.spouse.includes('নিরক্ষর'));

  // Detect selected option from aria-owns listbox (aria-selected="true") when .v-select__selection is empty
  const fakeDoc = {
    getElementById: (id) => (id === 'list-291' ? {
      querySelector: (sel) => (sel.includes('aria-selected="true"') ? { textContent: 'নিরক্ষর' } : null),
    } : null),
  };
  const colFromListbox = {
    querySelector: (sel) => {
      if (sel === '[aria-owns]') return { getAttribute: () => 'list-291' };
      return null;
    },
  };
  assert.equal(sandbox.readSelectedVuetifyOption(colFromListbox, fakeDoc), 'নিরক্ষর');

  // Spouse candidates include both "শ্রেণি পর্যন্ত" and "এর মধ্যে" variants
  const spouseCands = [...sandbox.resolveSmartSpouseEducation('বিবাহিত', '', 'অষ্টম শ্রেণি')];
  assert.ok(spouseCands.includes('ক্লাস ৬-১২ শ্রেণি পর্যন্ত'));
  assert.ok(spouseCands.includes('ক্লাস ৬-১২ এর মধ্যে'));

  // inspectSection7Eligibility & backup store headEduVal / spouseEduVal
  assert.match(bmSrc, /fc_s7_education_detected/);
  assert.match(bmSrc, /headEduVal/);
  assert.match(bmSrc, /spouseEduVal/);

  // House presets: বিল্ডিং, টিনের ঘর মাটির ফ্লোর, টিনের ঘর ঢালাই ফ্লোর visible in modal & Step 7 toolbar
  const presetCode = extractDeclCode(bmSrc, ['FC_SURVEY_PRESETS']);
  const presetSandbox = createSandbox({});
  vm.runInContext(presetCode, presetSandbox);

  assert.equal(presetSandbox.FC_SURVEY_PRESETS.building.label, 'বিল্ডিং');
  assert.deepEqual([...presetSandbox.FC_SURVEY_PRESETS.building.s7.floor_materials], ['ঢালাই (সিমেন্ট/কংক্রিট/ইট /পোড়ামাটি)']);
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.building.s7.roof_material, 'ইট/সিমেন্ট');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.building.s7.wall_material, 'ইট/সিমেন্ট');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.building.s7.toilet_type, 'স্যানিটারি/ উন্নত ল্যাট্রিন');

  assert.equal(presetSandbox.FC_SURVEY_PRESETS.semi_building.label, 'সেমিবিল্ডিং');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.semi_building.s7.roof_material, 'টিন/কাঠ');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.semi_building.s7.wall_material, presetSandbox.FC_SURVEY_PRESETS.building.s7.wall_material);
  assert.deepEqual([...presetSandbox.FC_SURVEY_PRESETS.semi_building.s7.floor_materials], [...presetSandbox.FC_SURVEY_PRESETS.building.s7.floor_materials]);
  assert.deepEqual([...presetSandbox.FC_SURVEY_PRESETS.semi_building.s7.assets_owned], [...presetSandbox.FC_SURVEY_PRESETS.building.s7.assets_owned]);
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.semi_building.s7.toilet_type, presetSandbox.FC_SURVEY_PRESETS.building.s7.toilet_type);

  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_mud.label, 'টিনের ঘর মাটির ফ্লোর');
  assert.deepEqual([...presetSandbox.FC_SURVEY_PRESETS.tin_mud.s7.floor_materials], ['মাটি']);
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_mud.s7.roof_material, 'টিন/কাঠ');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_mud.s7.wall_material, 'টিন/কাঠের');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_mud.s7.toilet_type, 'পিট/গর্ত');

  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_concrete.label, 'টিনের ঘর ঢালাই ফ্লোর');
  assert.deepEqual([...presetSandbox.FC_SURVEY_PRESETS.tin_concrete.s7.floor_materials], ['ঢালাই (সিমেন্ট/কংক্রিট/ইট /পোড়ামাটি)']);
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_concrete.s7.roof_material, 'টিন/কাঠ');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_concrete.s7.wall_material, 'টিন/কাঠের');
  assert.equal(presetSandbox.FC_SURVEY_PRESETS.tin_concrete.s7.toilet_type, 'স্যানিটারি/ উন্নত ল্যাট্রিন');

  assert.match(bmSrc, /id="fc-s7-preset-bar"/);
  assert.match(bmSrc, /id="fc-s7-preset-select"/);
  assert.match(bmSrc, /data-s7-house-preset="building"/);
  assert.match(bmSrc, /data-s7-house-preset="semi_building"/);
  assert.match(bmSrc, /data-fc-preset="semi_building"/);
  assert.match(bmSrc, /data-s7-house-preset="tin_mud"/);
  assert.match(bmSrc, /data-s7-house-preset="tin_concrete"/);

  // Step 8 previous-page analyzer, skip-filled toolbar & spouse education mapping
  const s8EduCode = extractDeclCode(bmSrc, [
    'normalizeBn',
    'mapHeadEduToMemberEdu',
    'buildMemberEduCandidatesFromStep7',
  ]);
  const s8EduSandbox = createSandbox({});
  vm.runInContext(s8EduCode, s8EduSandbox);
  const headCands = [...s8EduSandbox.buildMemberEduCandidatesFromStep7('ক্লাস ১-৫ এর মধ্যে')];
  const spouseCands2 = [...s8EduSandbox.buildMemberEduCandidatesFromStep7('ক্লাস ১-৫ শ্রেণি পর্যন্ত')];
  assert.ok(headCands.includes('প্রাথমিক'));
  assert.ok(spouseCands2.includes('প্রাথমিক'));
  assert.match(bmSrc, /function analyzeSection8WithPreviousPages\(/);
  assert.match(bmSrc, /function injectSection8Toolbar\(/);
  assert.match(bmSrc, /id="fc-s8-fill-missing-btn"/);

  // Step 8 0-4 infant, সরকারি চাকরি, student-only & card-type rules
  assert.match(bmSrc, /প্রযোজ্য নয়\(শিশুদের ক্ষেত্রে\)/);
  assert.match(bmSrc, /আংশিক কর্মক্ষম/);
  assert.match(bmSrc, /isGovJobOcc\s*=\s*!\/বেসরকারি\/i\.test\(latestOccPre\)/);
  assert.match(bmSrc, /if \(isStudentOccPre && !isInfant/);
  assert.match(bmSrc, /'কৃষি কার্ড'/);
  assert.match(bmSrc, /'সম্পূর্ণ অক্ষম'/);
  assert.match(bmSrc, /জেলে কার্ড/);
  assert.match(bmSrc, /isGovEmpYesPre && occCtrl/);
  assert.match(bmSrc, /isDisYesPre && occCtrl/);
  assert.match(bmSrc, /latestGovCardAfter\.includes\('সমাজসেবা ভাতা কার্ড'\)/);
});

test('bookmarklet survey timer & time record handle stale timers, Step 0 reset, queue lock/complete, cancel rollback, and Edge fallback', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  assert.match(bmSrc, /MAX_PORTAL_TIMER_AGE_MS\s*=\s*2\s*\*\s*3600\s*\*\s*1000/);
  assert.match(bmSrc, /function removePortalTimerLocalHistory\(sessionId\)/);
  assert.match(bmSrc, /function formatPortalTimerTimestamp\(ms\)/);
  assert.match(bmSrc, /id="fc-bm-tm-reset"/);
  assert.match(bmSrc, /id="fc-bm-tm-sync"/);

  // Cancel confirmation dialog rolls back premature local history & pending queue entry
  assert.match(bmSrc, /removePortalTimerLocalHistory\(st\.sessionId\)/);

  // persistPortalSurveyTimerToDb calls Edge timer API cleanly
  assert.match(bmSrc, /for \(const apiUrl of \[EDGE_SURVEY_TIMER_API\]\)/);
  assert.match(bmSrc, /if \(edgeRes && edgeRes\.ok\)/);

  // loadBmTimerModalList falls back to EDGE_SURVEY_TIMER_API and merges local + remote cleanly
  assert.match(bmSrc, /const edgeResp = await fetchBookmarkletApi\(`\$\{EDGE_SURVEY_TIMER_API\}\?limit=100/);

  // Queue app claim adopts/starts timer; completeActiveLockedApp ends & records timer
  assert.match(bmSrc, /adoptOrStartPortalTimerForScan\(norm,\s*\{\s*startReason:\s*'queue_app_claim'\s*\}\)/);
  assert.match(bmSrc, /async function completeActiveLockedApp[\s\S]{0,900}endPortalSurveyTimer\(/);

  // Step 7 default owned assets: মোবাইল ফোন, বৈদ্যুতিক পাখা, টিউবওয়েল
  assert.match(bmSrc, /customDefaults\.assets_owned\s*\|\|\s*\['মোবাইল ফোন',\s*'বৈদ্যুতিক পাখা',\s*'টিউবওয়েল'\]/);

  // Step 7 preset multi-grid fix: passes col & forceAll to পরিসম্পদ, awaits Vue ticks, and supports pending preset when tab5 opens
  assert.match(bmSrc, /await setPortalMultiCheckboxes\(col,\s*\['পরিসম্পদ'\],\s*customDefaults\.assets_owned\s*\|\|\s*\['মোবাইল ফোন',\s*'বৈদ্যুতিক পাখা',\s*'টিউবওয়েল'\],\s*forceAll\)/);
  assert.match(bmSrc, /fc_pending_survey_preset/);
  const multiCode = extractDeclCode(bmSrc, ['normalizeBn', 'normOptionText', 'setPortalMultiCheckboxes']);
  const multiSandbox = createSandbox({ setTimeout });
  vm.runInContext(multiCode, multiSandbox);
  const makeBox = (labelText, initiallyChecked) => {
    let checked = initiallyChecked;
    let clicks = 0;
    let dispatches = 0;
    const cb = {
      get checked() { return checked; },
      getAttribute: (a) => (a === 'aria-checked' ? String(checked) : null),
      click: () => { clicks++; checked = !checked; },
      dispatchEvent: () => { dispatches++; checked = !checked; },
    };
    return {
      cb,
      get clicks() { return clicks; },
      get dispatches() { return dispatches; },
      box: {
        classList: { contains: (c) => c === 'v-input--is-dirty' && checked },
        querySelector: (sel) => (sel === 'label' ? { textContent: labelText } : cb),
      },
    };
  };
  const dhalai = makeBox('ঢালাই (সিমেন্ট/কংক্রিট/ইট /পোড়ামাটি)', false);
  const mati = makeBox('মাটি', true);
  const floorCol = {
    closest: () => null,
    querySelector: (sel) => (sel === '.fc-pmt-multi-grid' ? {} : { textContent: 'খানার প্রধান বসতঘরের মেঝে বা ফ্লোর কি দিয়ে তৈরী *' }),
    querySelectorAll: (sel) => (sel === '.fc-pmt-multi-checkbox' ? [dhalai.box, mati.box] : []),
  };
  const changedCount = await multiSandbox.setPortalMultiCheckboxes(floorCol, ['মেঝে বা ফ্লোর', 'ফ্লোর'], ['ঢালাই (সিমেন্ট/কংক্রিট/ইট /পোড়ামাটি)'], true);
  assert.equal(changedCount, 2);
  assert.equal(dhalai.cb.checked, true);
  assert.equal(mati.cb.checked, false);
  assert.equal(dhalai.dispatches, 0);
  assert.equal(mati.dispatches, 0);

  // Step 8 default safetyNet='না' & govCardDefault='' (no forced টিসিবি কার্ড)
  assert.match(bmSrc, /safetyNet:\s*\(raw && raw\.safetyNet\)\s*\|\|\s*'না'/);
  assert.match(bmSrc, /govCardDefault:\s*\(raw && typeof raw\.govCardDefault === 'string'\)\s*\?\s*raw\.govCardDefault\s*:\s*''/);
  assert.match(bmSrc, /let govCardCands = defaultGovCard \? \[defaultGovCard\] : \[\]/);

  // Step 8 age-based student class selection (age 5 = প্লে / নার্সারি / কেজি / প্রাক-প্রাথমিক, ages 6-18 = class 1-12)
  const ageClassCode = extractDeclCode(bmSrc, ['buildStudentClassCandidatesByAge']);
  const ageClassSandbox = createSandbox({});
  vm.runInContext(ageClassCode, ageClassSandbox);
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(4)[0], 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(5)[0], 'প্লে / নার্সারি / কেজি / প্রাক-প্রাথমিক');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(6)[0], '১ম শ্রেণির শিক্ষার্থী');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(7)[0], '১ম–৪র্থ শ্রেণি পাশ');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(9)[0], '১ম–৪র্থ শ্রেণি পাশ');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(10)[0], '৫ম/পিইসি/ইবতেদায়ী');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(11)[0], '৬ষ্ঠ–৭ম');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(12)[0], '৬ষ্ঠ–৭ম');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(13)[0], 'অষ্টম শ্রেণি / জেএসসি / জেডিসি');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(14)[0], '৯ম');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(15)[0], 'এসএসসি / দাখিল / ও-লেভেল');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(16)[0], 'এইচএসসি / আলিম / এ-লেভেল');
  assert.equal(ageClassSandbox.buildStudentClassCandidatesByAge(18)[0], 'এইচএসসি / আলিম / এ-লেভেল');
  assert.match(bmSrc, /fcS8AgeEduSig/);

  // Step 7 নিরক্ষর -> Step 8 self & স্বামী literacy="কোনোটিই পারেন না" and education="নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি"
  assert.match(bmSrc, /fcS8Step7EduSig/);
  assert.match(bmSrc, /fcS8Step7LitSig/);
  assert.match(bmSrc, /isStep7Illiterate/);
});


test('Step 1 fresh/draft timer start, start-location map sync, NID->familyId backup & map tree view', async () => {
  const bmSrc = fs.readFileSync(path.join(ROOT, 'bookmarklet/bookmarklet.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

  // 1. Bookmarklet opens/starts applicant scan -> starts timer & captures start location
  assert.match(bmSrc, /ensureApplicantScanTimerStarted\('bm_open_applicant'\)/);
  assert.match(bmSrc, /ensureApplicantScanTimerStarted\('bm_cam_applicant_scan'\)/);
  assert.match(bmSrc, /ensureApplicantScanTimerStarted\('bm_gallery_applicant_scan'\)/);
  assert.match(bmSrc, /ensureApplicantScanTimerStarted\('bm_ocr_scan_start'\)/);
  assert.match(bmSrc, /triggerSmartCloudBackup\('ocr_applicant_scan',\s*true\)/);

  // 2. syncApplicantMapLocation posts to authenticated /api/houses with applicant name, family_id, nid_number & application_start
  const patchedUrls = [];
  const patchedBodies = [];
  const mapCode = extractDeclCode(bmSrc, [
    'HOUSES_API_BASE', 'normalizeDigits', 'encodePlusCode', 'isFreshPortalGps', 'START_GPS_STORAGE_KEY',
    'lastCapturedHouseGps', 'startGpsCapturePromise', 'lastSyncedMapSig',
    'restorePersistedStartGps', 'persistStartGps', 'captureApplicationStartLocation', 'syncApplicantMapLocation'
  ]);
  const mapCtx = createSandbox({
    scrapeFamilyId: () => '',
    getPrimaryApplicantNid: () => '7762907660',
    scrapeStep1Identity: () => ({ nameBn: 'মোছাঃ রাহিমা খাতুন' }),
    getSavedAddressConfig: () => ({ village: 'বশকুষ্টিয়া' }),
    lastExtractedData: { name_bn: 'মোছাঃ রাহিমা খাতুন', mobile_number: '01711223344' },
    roomCode: 'FC-101',
    fetchBookmarkletApi: async (url, init = {}) => {
      patchedUrls.push(url);
      patchedBodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ success: true }) };
    },
    fetch: async (url, init) => {
      patchedUrls.push(url);
      patchedBodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ success: true }) };
    },
    localStorage: (() => {
      const s = new Map();
      return { getItem: (k) => s.get(k) || null, setItem: (k, v) => s.set(k, String(v)) };
    })()
  });
  vm.runInContext(mapCode, mapCtx);

  const okFresh = await mapCtx.syncApplicantMapLocation({
    familyId: '',
    nid: '7762907660',
    applicantName: 'মোছাঃ রাহিমা খাতুন',
    gps: { lat: 23.7921, lng: 89.4231, accuracy: 8, plusCode: '7MMFQCVC+R6', timestamp: Date.now() }
  });
  assert.equal(okFresh, true);
  assert.ok(patchedUrls.some(u => /\/api\/(?:v2\/)?houses/.test(u)));
  assert.equal(patchedBodies[0].docId, 'nid_7762907660');
  assert.equal(patchedBodies[0].house.primary_lady_name_bn, 'মোছাঃ রাহিমা খাতুন');
  assert.equal(patchedBodies[0].house.nid_number, '7762907660');
  assert.equal(patchedBodies[0].house.geo_recorded_at ? 'application_start' : '', 'application_start');

  // 3. Map deduplication & Tree View in public/app.js
  assert.match(appSrc, /houseViewToggleBtn/);
  assert.match(appSrc, /function renderHouseTreeView/);
  assert.match(appSrc, /house-tree-leaf/);
});


test('Step 3 inspectMediaSlot marks image complete when 100% uploaded even without preview url', () => {
  const bmSrc = fs.readFileSync(path.join(ROOT, 'bookmarklet/bookmarklet.js'), 'utf8');
  const mediaCode = extractDeclCode(bmSrc, ['inspectMediaSlot']);
  const colMock = {
    querySelector: (sel) => {
      if (sel.includes('[role="progressbar"]')) {
        return { hasAttribute: (a) => a === 'aria-valuenow', getAttribute: () => '100' };
      }
      if (sel === '.fc-media-upload-status') {
        return { textContent: '100%', querySelector: () => ({}) };
      }
      if (sel === '.v-progress-linear__determinate') {
        return { style: { width: '100%' } };
      }
      return null;
    }
  };
  const ctx = createSandbox({
    document: {
      getElementById: () => ({ files: [], closest: () => colMock }),
      querySelector: () => null
    }
  });
  vm.runInContext(mediaCode, ctx);
  const res = ctx.inspectMediaSlot(null, 'photo', 'image', '.fc-photo-preview', 'আবেদনকারীর ছবি');
  assert.equal(res.progressPct, 100);
  assert.equal(res.status, 'ok');
  assert.equal(res.ok, true);
});

test('Step 3 Empty State & Direct User Photo Capture: rejects portal profile.png/sign.png placeholders and enables capture in Bookmarklet, Extension & Clone App', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');

  for (const label of ['bookmarklet', 'extension']) {
    const src = label === 'bookmarklet' ? bmSrc : extSrc;
    const code = extractDeclCode(src, ['toBnDigits', 'inspectMediaSlot', 'inspectSection3Media']);
    const mkEmptySlot = (previewCls, placeholderUrl, inputId, extraCls = []) => {
      const inp = { id: inputId, files: [] };
      const imgDiv = { style: { backgroundImage: `url("${placeholderUrl}")` } };
      const col = {
        querySelector: (sel) => {
          if (sel === '.v-image__image') return imgDiv;
          if (sel === '.fc-media-upload-status') return { textContent: '', querySelector: () => null };
          return null;
        }
      };
      inp.closest = () => col;
      const preview = {
        classList: { contains: (c) => c === previewCls.replace(/^\./, '') || extraCls.includes(c) },
        querySelector: (sel) => (sel === '.v-image__image' ? imgDiv : null),
        closest: () => col
      };
      return { inp, preview };
    };
    const pSlot = mkEmptySlot('.fc-photo-preview', 'https://fc.bhata.gov.bd/assets/images/profile.png', 'image');
    const sSlot = mkEmptySlot('.fc-signature-preview', 'https://fc.bhata.gov.bd/assets/images/sign.png', 'signature', ['fc-signature-preview--placeholder']);
    const hSlot = mkEmptySlot('.fc-house-preview', 'https://fc.bhata.gov.bd/assets/images/profile.png', 'house_image');
    const byId = { image: pSlot.inp, signature: sSlot.inp, house_image: hSlot.inp };

    const ctx = createSandbox({
      document: {
        getElementById: (id) => byId[id] || null,
        querySelector: () => null
      }
    });
    vm.runInContext(code, ctx);
    const fakeTab9 = {
      querySelector: (sel) => {
        if (sel === '.fc-photo-preview') return pSlot.preview;
        if (sel === '.fc-signature-preview') return sSlot.preview;
        if (sel === '.fc-house-preview') return hSlot.preview;
        return null;
      }
    };
    const state = ctx.inspectSection3Media(fakeTab9);
    assert.equal(state.photo.status, 'missing', `${label}: profile.png placeholder must be missing`);
    assert.equal(state.photo.ok, false, `${label}: empty photo must not be ok`);
    assert.equal(state.signature.status, 'missing', `${label}: sign.png placeholder must be missing`);
    assert.equal(state.house.status, 'missing', `${label}: house profile.png placeholder must be missing`);
    assert.equal(state.completedCount, 0, `${label}: empty Step 3 must report 0/3`);
  }

  // Verify Bookmarklet attachActiveAppMediaToTab9 attaches photoData even when portal shows profile.png
  const attachCode = extractDeclCode(bmSrc, ['toBnDigits', 'inspectMediaSlot', 'inspectSection3Media', 'attachActiveAppMediaToTab9']);
  const attachedIds = [];
  const mkMockInp = (id, url) => ({
    id,
    files: [],
    closest: () => ({
      querySelector: (sel) => (sel === '.v-image__image' ? { style: { backgroundImage: `url("${url}")` } } : null)
    })
  });
  const inpImg = mkMockInp('image', 'https://fc.bhata.gov.bd/assets/images/profile.png');
  const inpSig = mkMockInp('signature', 'https://fc.bhata.gov.bd/assets/images/sign.png');
  const inpHouse = mkMockInp('house_image', 'https://fc.bhata.gov.bd/assets/images/profile.png');
  const bmCtx = createSandbox({
    activeLockedMedia: {
      photoData: 'data:image/jpeg;base64,PHOTO',
      signatureData: 'data:image/jpeg;base64,SIG',
      houseData: 'data:image/jpeg;base64,HOUSE'
    },
    applyDataUrlToFileInput: async (t) => { attachedIds.push(t.id); return true; },
    document: {
      getElementById: (id) => ({ image: inpImg, signature: inpSig, house_image: inpHouse }[id] || null),
      querySelector: () => null
    }
  });
  vm.runInContext(attachCode, bmCtx);
  const attachCount = await bmCtx.attachActiveAppMediaToTab9({
    querySelector: (s) => ({ '#image': inpImg, '#signature': inpSig, '#house_image': inpHouse }[s] || null),
    querySelectorAll: () => [inpImg, inpSig, inpHouse]
  }, { force: false });
  assert.equal(attachCount, 3);
  assert.deepEqual(attachedIds, ['image', 'signature', 'house_image']);

  // Verify Bookmarklet & Extension Step 3 validator bars expose user photo camera & gallery controls
  assert.match(bmSrc, /data-s3-act="capture-photo"/);
  assert.match(bmSrc, /data-s3-act="pick-photo"/);
  assert.match(bmSrc, /function openBmStep3PhotoCapture\(/);
  assert.match(extSrc, /data-s3-act="capture-photo"/);
  assert.match(extSrc, /data-s3-act="pick-photo"/);
  assert.match(extSrc, /function openExtStep3PhotoCapture\(/);

  // Verify Clone App Step 3 is visible (not oa-hidden-auto), expanded, and supports camera + gallery capture
  assert.match(oaHtml, /<section class="oa-step-card" data-step="3">/);
  assert.match(oaHtml, /data-cam-photo="photo"/);
  assert.match(oaHtml, /data-pick-photo="photo"/);
  assert.match(oaHtml, /data-clear-photo="photo"/);
  assert.match(oaApp, /startLiveOcrCamera\('applicant'\)|camLabels/);
  assert.match(oaApp, /'3': Boolean\(activeMedia\.photoData\)/);
});

test('Step 4 (tab="2"): inspectSection4Address flags empty permanent dropdowns even when checkbox is checked, handleSection4Address auto-syncs them, and extension/content.js has full parity', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');

  for (const sym of ['isSection4PortalLoading', 'waitForSection4LoadingDone', 'syncPermanentAddressFromCollection', 'syncCollectionAddressDropdowns', 'permSelects']) {
    assert.ok(bmSrc.includes(sym), `bookmarklet.js missing ${sym}`);
    assert.ok(extSrc.includes(sym), `extension/content.js missing ${sym}`);
  }

  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'toBnDigits',
    'safeJsonParse',
    'isPanelActiveVisible',
    'getSavedAddressConfig',
    'saveAddressConfig',
    'updateVillageSelectDropdown',
    'isNodeBetweenInOrder',
    'getSection4AddressElements',
    'isSection4PortalLoading',
    'waitForSection4LoadingDone',
    'buildAddressSelectCandidates',
    'isS4CheckboxChecked',
    'setS4CheckboxState',
    'syncAddressDropdownMap',
    'syncCollectionAddressDropdowns',
    'syncPermanentAddressFromCollection',
    'inspectSection4Address',
    'attachSection4EditGuard',
    'handleSection4Address',
  ]);

  const storage = {};
  const permSelVals = {
    division: 'ঢাকা',
    district: '',
    areaType: 'উপজেলা',
    upazila: 'পাংশা',
    subLocation: 'ইউনিয়ন',
    union: '',
    ward: ''
  };
  let colPostVal = '';
  let colVilVal = '';
  let permPostVal = '';
  let permVilVal = '';
  let loadingActive = true;

  const chipCollection = { textContent: 'ফ্যামিলি কার্ড তথ্য সংগ্রহের ঠিকানা', children: [] };
  const chipPerm = { textContent: 'স্থায়ী ঠিকানা', children: [] };

  const mkSelCol = (lbl, key, isPerm = false, initVal = '') => ({
    children: [],
    dataset: {},
    classList: { contains: () => false },
    addEventListener() {},
    querySelector: (sel) => {
      if (sel === 'label') return { textContent: lbl };
      if (sel === '.v-select') return {};
      if (sel === '.v-select__selection') {
        const v = isPerm ? permSelVals[key] : initVal;
        return v ? { textContent: v } : null;
      }
      return null;
    },
  });

  const colPostInp = {
    type: 'text', disabled: false, readOnly: false, dataset: {},
    get value() { return colPostVal; }, set value(v) { colPostVal = v; },
    addEventListener() {},
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড *' }) } : null),
  };
  const colVilInp = {
    type: 'text', disabled: false, readOnly: false, dataset: {},
    get value() { return colVilVal; }, set value(v) { colVilVal = v; },
    addEventListener() {},
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং, রোড নং, ব্লক নং, সেকশন *' }) } : null),
  };
  const permCb = {
    type: 'checkbox', checked: true, dataset: {},
    getAttribute: (a) => (a === 'aria-checked' ? 'true' : null),
    addEventListener() {},
    closest: () => null,
  };
  const permPostInp = {
    type: 'number', disabled: false, readOnly: false, dataset: {},
    get value() { return permPostVal; }, set value(v) { permPostVal = v; },
    addEventListener() {},
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড *' }) } : null),
  };
  const permVilInp = {
    type: 'text', disabled: false, readOnly: false, dataset: {},
    get value() { return permVilVal; }, set value(v) { permVilVal = v; },
    addEventListener() {},
    closest: (sel) => (sel.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং, রোড নং, ব্লক নং, সেকশন *' }) } : null),
  };

  const colDiv = mkSelCol('বিভাগ *', 'division', false, 'ঢাকা');
  const colDist = mkSelCol('জেলা *', 'district', false, 'রাজবাড়ী');
  const colArea = mkSelCol('এলাকার ধরন *', 'areaType', false, 'উপজেলা');
  const colUpa = mkSelCol('উপজেলা *', 'upazila', false, 'পাংশা');
  const colSub = mkSelCol('সাব লোকেশন *', 'subLocation', false, 'ইউনিয়ন');
  const colUni = mkSelCol('ইউনিয়ন *', 'union', false, 'কলিমহর');
  const colWard = mkSelCol('ওয়ার্ড *', 'ward', false, 'ওয়ার্ড নং ০৭');

  const permDiv = mkSelCol('বিভাগ *', 'division', true);
  const permDist = mkSelCol('জেলা *', 'district', true);
  const permArea = mkSelCol('এলাকার ধরন *', 'areaType', true);
  const permUpa = mkSelCol('উপজেলা *', 'upazila', true);
  const permSub = mkSelCol('সাব লোকেশন *', 'subLocation', true);
  const permUni = mkSelCol('ইউনিয়ন *', 'union', true);
  const permWard = mkSelCol('ওয়ার্ড *', 'ward', true);

  const allCols = [colDiv, colDist, colArea, colUpa, colSub, colUni, colWard, permDiv, permDist, permArea, permUpa, permSub, permUni, permWard];
  const orderedNodes = [
    chipCollection, colDiv, colDist, colArea, colUpa, colSub, colUni, colWard, colPostInp, colVilInp,
    chipPerm, permCb, permDiv, permDist, permArea, permUpa, permSub, permUni, permWard, permPostInp, permVilInp
  ];

  const fakeTab2 = {
    children: orderedNodes,
    dataset: {},
    classList: { contains: () => true },
    getAttribute: () => 'true',
    style: {},
    querySelectorAll: (sel) => {
      if (sel.includes('.v-chip')) return [chipCollection, chipPerm];
      if (sel.includes('input:not([type="hidden"])')) return [colPostInp, colVilInp, permCb, permPostInp, permVilInp];
      if (sel.includes('.col')) return allCols;
      return [];
    },
    querySelector: (sel) => {
      if (sel.includes('v-progress-linear')) return loadingActive ? {} : null;
      if (sel.includes('checkbox')) return permCb;
      return null;
    },
  };

  let lastAddressToolbarTab = null;
  let isSyncingSection4Dropdowns = false;
  const sandbox = createSandbox({
    savedVillageList: [],
    savedDefaultVillage: '',
    savedPostcode: '7721',
    inputPostcode: null,
    selectVillage: null,
    activeLockedApp: null,
    lastAddressToolbarTab,
    isSyncingSection4Dropdowns,
    isHandlingSection4: false,
    pendingSection4Force: false,
    updateBmQuickChips: () => {},
    injectSection4AddressToolbar: () => {},
    updateSummaryBadge: () => {},
    isElementVisible: () => true,
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    document: {
      body: { children: [fakeTab2] },
      activeElement: null,
      getElementById: () => null,
      querySelector: (sel) => (sel.includes('"2"') ? fakeTab2 : null),
      querySelectorAll: () => [],
    },
    setReactiveValue: (el, val) => { el.value = val; return true; },
    selectSingleVuetifyOption: async (col, cands) => {
      const entry = Object.entries({ district: permDist, union: permUni, ward: permWard }).find(([, c]) => c === col);
      if (entry) permSelVals[entry[0]] = cands[0];
      return true;
    },
    Event: class Event { constructor(t) { this.type = t; } },
  });
  vm.runInContext(code, sandbox);

  // 1. Before handleSection4Address runs, inspectSection4Address must detect loading & missing permanent dropdowns
  const before = sandbox.inspectSection4Address(fakeTab2);
  assert.equal(before.isLoading, true);
  assert.equal(before.permSameChecked, true);
  assert.equal(before.permDropdownsOk, false);
  assert.deepEqual(Array.from(before.missingPermKeys), ['district', 'union', 'ward']);
  assert.equal(before.allValid, false);

  // Simulate portal loader finishing right after
  loadingActive = false;
  await sandbox.handleSection4Address();

  assert.equal(colPostVal, '7721');
  assert.equal(colVilVal, 'বসাকুষ্টিয়া');
  assert.equal(permPostVal, '7721');
  assert.equal(permVilVal, 'বসাকুষ্টিয়া');
  assert.equal(permSelVals.district, 'রাজবাড়ী');
  assert.equal(permSelVals.union, 'কলিমহর');
  assert.equal(permSelVals.ward, 'ওয়ার্ড নং ০৭');

  const after = sandbox.inspectSection4Address(fakeTab2);
  assert.equal(after.isLoading, false);
  assert.equal(after.permDropdownsOk, true);
  assert.equal(after.allValid, true);
});

test('Step 2 Preloaded Family Members (Bookmarklet & Clone App): no upfront count, Add Family Member flow, safetyNet->govCardType & cross-step derivation', () => {
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Clone App: data-step="9" appears right after data-step="2" and before data-step="3"
  const idxStep2 = oaHtml.indexOf('data-step="2"');
  const idxStep9 = oaHtml.indexOf('data-step="9"');
  const idxStep3 = oaHtml.indexOf('data-step="3"');
  assert.ok(idxStep2 !== -1 && idxStep9 > idxStep2 && idxStep9 < idxStep3, 'Clone App family members section must be placed right after Step 2');
  assert.match(oaHtml, /id="btnStep2ScanMember"/);
  assert.match(oaHtml, /id="btnStep2AddMember"/);
  assert.match(oaApp, /data-m-field="safetyNet"/);
  assert.match(oaApp, /data-m-field="govCardType"/);
  assert.match(oaApp, /সমাজসেবা ভাতা কার্ড/);
  assert.match(oaApp, /data-m-field="isStudent"/);
  assert.match(oaApp, /data-m-field="socialTraining"/);

  // 2. Bookmarklet: Preloaded Family Members Engine & cross-step propagation
  assert.match(bmSrc, /id="fc-s2-scan-member-btn"/);
  assert.match(bmSrc, /id="fc-s2-add-member-btn"/);
  assert.match(bmSrc, /data-pre-field="safetyNet"/);
  assert.match(bmSrc, /data-pre-field="govCardType"/);

  const code = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'safeJsonParse',
    'safeSetLocalStorage',
    'isValidCalendarDate',
    'standardizeDate',
    'computeExactAgeFromDob',
    'getPreloadedMembersStorageKey',
    'isSelfPreloadedRecord',
    'buildMainApplicantPreloadedMember',
    'ensureMainApplicantInPreloadedMembers',
    'normalizePreloadedMemberRecord',
    'getPreloadedFamilyMembers',
    'savePreloadedFamilyMembers',
    'upsertPreloadedFamilyMember',
    'removePreloadedFamilyMember',
    'deriveStepMetricsFromPreloadedMembers',
  ]);

  const storage = {};
  const sandbox = createSandbox({
    lastExtractedData: {
      nid_number: '7762907660',
      name_bn: 'মোছাঃ রাহিমা খাতুন',
      dob: '03/01/1977',
      gender: 'নারী',
    },
    scrapeFamilyId: () => '8435787879',
    getPrimaryApplicantNid: () => '7762907660',
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    document: { querySelector: () => null },
  });
  vm.runInContext(code, sandbox);

  // Member 1 ('নিজে' / matching primary NID) must be ignored in preloaded storage (auto-loaded from Main Applicant)
  sandbox.upsertPreloadedFamilyMember({
    relation: 'নিজে',
    nameBn: 'মোছাঃ রাহিমা খাতুন',
    docNum: '7762907660',
    dob: '1977-01-03',
    gender: 'নারী',
    education: 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি'
  });
  assert.equal(sandbox.getPreloadedFamilyMembers().length, 0);

  sandbox.upsertPreloadedFamilyMember({
    relation: 'শ্বাশুড়ি',
    nameBn: 'আমেনা বেগম',
    docNum: '3712928791',
    dob: '1937-02-03',
    gender: 'নারী',
    safetyNet: 'হ্যাঁ',
    govCardType: 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)',
    socialTraining: 'হ্যাঁ'
  });
  sandbox.upsertPreloadedFamilyMember({
    relation: 'পুত্র',
    nameBn: 'মোঃ তানভীর',
    docNum: '20161234567890123',
    dob: '2016-05-10',
    gender: 'পুরুষ',
    livingAbroad: 'হ্যাঁ'
  });

  const list = sandbox.getPreloadedFamilyMembers();
  assert.equal(list.length, 2);
  assert.equal(list[0].safetyNet, 'হ্যাঁ');
  assert.match(list[0].govCardType, /সমাজসেবা ভাতা কার্ড/);

  const metrics = sandbox.deriveStepMetricsFromPreloadedMembers(list);
  assert.equal(metrics.totalMembers, 3);
  assert.equal(metrics.maleCount, 1);
  assert.equal(metrics.femaleCount, 2);
  assert.equal(metrics.transCount, 0);
  assert.equal(metrics.abroadMale, 1);
  assert.equal(metrics.minorCount, 1);
  assert.equal(metrics.socialTraining, 'হ্যা');
  assert.equal(metrics.anySafetyNet, true);

  // 3. Verify Bookmarklet & Extension parity for Step 5 override & Step 8 preload guard
  const extSrc = readRepoFile('extension/content.js');
  for (const sym of ['getPreloadedFamilyMembers', 'deriveStepMetricsFromPreloadedMembers', 'fc-s2-scan-member-btn', 'hasPreloadedMembers', 'fcPreloadSig']) {
    assert.ok(bmSrc.includes(sym), `bookmarklet.js missing ${sym}`);
    assert.ok(extSrc.includes(sym), `extension/content.js missing ${sym}`);
  }
});

test('OCR cleanup, English->Bangla geminate transliteration, numeric confidence, Classic 17-digit NID guard, and upgraded Gemini/DeepSeek prompts', () => {
  // 1. Bangla & English OCR cleanup fixes across worker, server, background, bookmarklet
  const cleanupCases = [
    ['অামেনা বেগম', 'আমেনা বেগম'],
    ['মোং করিম', 'মোঃ করিম'],
    ['মোছাং রাহিমা', 'মোছাঃ রাহিমা'],
    ['মোসাং খাতুন', 'মোসাঃ খাতুন'],
    ['মোছাঃরাহিমা', 'মোছাঃ রাহিমা'],
    ['মোঙ্গল মিয়া', 'মোঙ্গল মিয়া'],
    ['MD.. RAHIM', 'MD. RAHIM'],
    ['MST.. FATEMA', 'MST. FATEMA'],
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
    for (const [inp, exp] of cleanupCases) {
      const once = ctx.cleanOcrFieldText(inp);
      assert.equal(once, exp, `${rel}: cleanOcrFieldText(${JSON.stringify(inp)})`);
      assert.equal(ctx.cleanOcrFieldText(once), once, `${rel}: idempotent on ${JSON.stringify(inp)}`);
    }
  }

  // 2. English -> Bangla geminate conjunct transliteration across all 5 modules
  const geminateCases = [
    ['JANNAT', 'জান্নাত'],
    ['SAIFULLAH', 'সাইফুল্লাহ'],
    ['ABBAS', 'আব্বাস'],
    ['MANNAN', 'মান্নান'],
  ];
  for (const [rel, st] of [
    ['cloudflare/worker.js', 'module'],
    ['server/server.js', 'module'],
    ['extension/background.js', 'script'],
    ['extension/content.js', 'script'],
    ['bookmarklet/bookmarklet.js', 'script'],
  ]) {
    const src = readRepoFile(rel);
    const code = extractDeclCode(src, ['hasBengaliScript', 'BN_NAME_WORD_MAP', 'EN_NAME_WORD_MAP', 'transliterateEnWordToBn'], st);
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    for (const [enWord, bnExpected] of geminateCases) {
      assert.equal(ctx.transliterateEnWordToBn(enWord), bnExpected, `${rel}: transliterateEnWordToBn(${enWord})`);
    }
  }

  // 3. Server validateAndNormalizeOcrData: numeric confidence < 0.6 & Classic 17-digit NID guard
  const srv = loadServerOcrSandbox();
  const lowNumRes = srv.validateAndNormalizeOcrData({
    doc_type: 'nid',
    nid_number: '7762907660',
    name_bn: 'মোছাঃ রাহিমা খাতুন',
    name_en: 'MST. RAHIMA KHATUN',
    father_name_bn: 'আব্দুল করিম',
    father_name_en: 'ABDUL KARIM',
    mother_name_bn: 'আমেনা বেগম',
    mother_name_en: 'AMENA BEGUM',
    dob: '03/01/1977',
    gender: 'নারী',
    confidence: 0.3,
  }, { docType: 'nid' });
  assert.equal(lowNumRes.confidence, 'low');
  assert.equal(lowNumRes.needs_review, true);
  assert.ok(lowNumRes.ocr_warnings.some(w => /ঝাপসা/.test(w)), 'Numeric confidence 0.3 must push blurry warning');

  const classic17Res = srv.validateAndNormalizeOcrData({
    doc_type: 'birth_certificate',
    nid_number: '19852694501234567',
    birth_reg_no: '19852694501234567',
    name_bn: 'মোছাঃ রাহিমা খাতুন',
    name_en: 'MST. RAHIMA KHATUN',
    spouse_name_bn: 'মোঃ করিম',
    spouse_name_en: 'MD. KARIM',
    mother_name_bn: 'আমেনা বেগম',
    mother_name_en: 'AMENA BEGUM',
    dob: '12/05/1985',
    gender: 'নারী',
    confidence: 'high',
  }, { docType: 'auto' });
  assert.equal(classic17Res.doc_type, 'nid', 'Classic 17-digit NID with spouse & no BRC metadata must NOT misclassify as BRC');
  assert.equal(classic17Res.nid_number, '19852694501234567');

  // 4. Verify DeepSeek temperature: 0, Gemini 3.x/4 compliance & upgraded specialist prompts across all 5 OCR sources
  for (const rel of ['server/server.js', 'cloudflare/worker.js', 'extension/background.js', 'bookmarklet/bookmarklet.js', 'public/app.js']) {
    const src = readRepoFile(rel);
    assert.ok(!/generationConfig\s*:\s*\{[^}]*\btemperature\s*:\s*0\b/.test(src), `${rel} must keep Gemini generationConfig free of deprecated temperature: 0`);
    assert.ok(/temperature:\s*0/.test(src), `${rel} DeepSeek calls must set temperature: 0`);
    assert.ok(src.includes('IGNORE NOISE & ARTIFACTS'), `${rel} Gemini prompt must include noise/watermark guard`);
    assert.ok(src.includes('SMART NID'), `${rel} Gemini prompt must include Smart/Classic NID & BRC layout disambiguation`);
    assert.ok(src.includes('ফরম-৩') && src.includes('BDRIS'), `${rel} Gemini prompt must train old manual BRC (ফরম-৩) & new online BDRIS BRC`);
    assert.ok(/Ignore stamps, seals, watermarks/.test(src), `${rel} DeepSeek Vision system prompt must include watermark/stamp/seal guard`);
  }

  // 5. Verify Visarga fix (মো:, মোছা:, মোসা:, আ: -> মোঃ, মোছাঃ, মোসাঃ, আঃ) & nationality guard across cleanOcrFieldText, cleanField & normalizeBn
  const visargaCases = [
    ['মো: করিম', 'মোঃ করিম'],
    ['মোছা: রাহিমা', 'মোছাঃ রাহিমা'],
    ['মোসা: খাতুন', 'মোসাঃ খাতুন'],
    ['আ: খালেক', 'আঃ খালেক'],
    ['মো:আব্দুল', 'মোঃ আব্দুল'],
    ['মোছা:রাহিমা', 'মোছাঃ রাহিমা'],
    ['মো. করিম', 'মোঃ করিম'],
    ['মোছা. ফাতেমা', 'মোছাঃ ফাতেমা'],
    ['মোঙ্গল মিয়া', 'মোঙ্গল মিয়া'],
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
    for (const [inp, exp] of visargaCases) {
      assert.equal(ctx.cleanOcrFieldText(inp), exp, `${rel}: cleanOcrFieldText(${JSON.stringify(inp)})`);
    }
    assert.equal(ctx.cleanOcrFieldText('বাংলাদেশী'), '', `${rel}: must strip BRC nationality leak "বাংলাদেশী"`);
    assert.equal(ctx.cleanOcrFieldText('BANGLADESHI'), '', `${rel}: must strip BRC nationality leak "BANGLADESHI"`);
  }
  for (const rel of ['extension/content.js', 'bookmarklet/bookmarklet.js', 'public/online-application-family-card/app.js']) {
    const src = readRepoFile(rel);
    const code = extractDeclCode(src, ['normalizeBn'], 'script');
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    for (const [inp, exp] of [...visargaCases, ['অামেনা বেগম', 'আমেনা বেগম']]) {
      assert.equal(ctx.normalizeBn(inp), exp, `${rel}: normalizeBn(${JSON.stringify(inp)})`);
      assert.equal(ctx.normalizeBn(exp), exp, `${rel}: normalizeBn idempotent on ${JSON.stringify(exp)}`);
    }
  }

  // 6. Verify Clone App (/online-application-family-card/app.js) standardizeDate, simpleBnToEnUpper & needsAccurateEscalation numeric confidence
  const oaSrc = readRepoFile('public/online-application-family-card/app.js');
  const oaCode = extractDeclCode(oaSrc, ['normalizeDigits', 'normalizeBn', 'isValidCalendarDate', 'standardizeDate', 'simpleBnToEnUpper'], 'script');
  const oaCtx = createSandbox();
  vm.runInContext(oaCode, oaCtx, { filename: 'public/online-application-family-card/app.js' });
  assert.equal(oaCtx.standardizeDate('15 Aug 1985'), '1985-08-15', 'Clone App standardizeDate parses English month name');
  assert.equal(oaCtx.standardizeDate('১৪ মে ১৯৯০'), '1990-05-14', 'Clone App standardizeDate parses Bengali month & digits');
  assert.equal(oaCtx.simpleBnToEnUpper('মো: আব্দুল করিম'), 'MD. ABDUL KARIM', 'Clone App simpleBnToEnUpper normalizes মো: -> MD.');
  assert.equal(oaCtx.simpleBnToEnUpper('মোছা: ফাতেমা বেগম'), 'MST. FATEMA BEGUM', 'Clone App simpleBnToEnUpper normalizes মোছা: -> MST.');

  assert.equal(srv.needsAccurateEscalation({
    doc_type: 'nid', nid_number: '7762907660', name_bn: 'মোছাঃ নুরজাহান', name_en: 'MST. NURJAHAN',
    father_name_bn: 'আঃ খালেক', mother_name_bn: 'আমেনা বেগম', dob: '03/01/1977', confidence: 0.45,
  }, 'nid'), true, 'needsAccurateEscalation must escalate when numeric confidence < 0.6');
});

test('Multi-assistant system: collector tokens, block/unblock API, 15m lock expiry, NID ref viewer, invite QR, quality gate & Auto-Pilot', () => {
  // 1. Server & Worker multi-assistant endpoints, token protection, 15m lock & nid_ref flag
  for (const rel of ['server/server.js', 'cloudflare/worker.js']) {
    const src = readRepoFile(rel);
    assert.ok(src.includes('/api/collectors'), `${rel} must expose /api/collectors`);
    assert.ok(src.includes('getRoomBlockedCollectors') && src.includes('saveRoomBlockedCollectors'), `${rel} must manage blocked_collectors`);
    assert.ok(src.includes('FC_COLLECTOR_ROOM_TOKENS'), `${rel} must support per-room collector tokens`);
    assert.ok(src.includes('15 * 60 * 1000'), `${rel} claim lock expiry must be 15 minutes`);
    assert.ok(src.includes("'nid_ref'"), `${rel} must track nid_ref in photo_flags`);
    assert.ok(src.includes('collector_roster_control'), `${rel} /api/info features must list collector_roster_control`);
  }

  // 2. Clone App invite URL builder (key protection when shareKeys=false), HTML controls & quality gate
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaSrc = readRepoFile('public/online-application-family-card/app.js');
  for (const id of ['oaAssistantInviteName', 'oaCollectorToken', 'oaInviteQrWrap', 'oaOcrVerifyGate', 'chkOcrVerifiedGate']) {
    assert.ok(oaHtml.includes(id), `Clone HTML missing #${id}`);
  }
  assert.ok(oaSrc.includes('nidFrontData'), 'Clone app must store compact nidFrontData ref on applicant scan');
  assert.ok(oaSrc.includes('pendingOcrReviewGate'), 'Clone app must enforce OCR review gate before queuing blurry scans');

  const invCode = extractDeclCode(oaSrc, ['STORAGE_KEYS', 'EDGE_API_FALLBACK', 'normalizeRoomCode', 'buildDevicePairingUrl'], 'script');
  const oaStore = {
    fc_gemini_api_key: 'AIzaSecretTestKey',
    fc_deepseek_api_key: 'sk-SecretDsTestKey',
    fc_ai_provider: 'economy',
  };
  const invCtx = createSandbox({
    $: () => null,
    localStorage: { getItem: (k) => oaStore[k] || '' },
    document: { getElementById: () => null },
    window: { location: { origin: 'https://familycard-10n.pages.dev' } },
  });
  vm.runInContext(invCode, invCtx, { filename: 'public/online-application-family-card/app.js' });
  const safeUrl = invCtx.buildDevicePairingUrl({ collectorName: 'রহিম', room: 'FC-202', shareKeys: false, token: 'tok_r1' });
  assert.ok(!safeUrl.includes('AIzaSecretTestKey') && !safeUrl.includes('sk-SecretDsTestKey'), 'Server-key invite URL must NOT leak raw API keys');
  assert.ok(safeUrl.includes('room=FC-202') && !safeUrl.includes('#token=') && !safeUrl.includes('tok_r1'), 'Invite URL must never embed collector tokens');
  const keyUrl = invCtx.buildDevicePairingUrl({ collectorName: 'করিম', room: 'FC-202', shareKeys: true });
  assert.ok(!keyUrl.includes('gkey=') && !keyUrl.includes('AIzaSecretTestKey'), 'Pairing URLs must never embed raw AI keys');

  // 3. Bookmarklet dynamic collector labels, team panel, NID ref lightbox, Auto-Pilot
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.ok(!bmSrc.includes('সজীবকে ফেরত') && !bmSrc.includes('সজীবের ফোনে দেখাবে'), 'Bookmarklet must use dynamic collectorName instead of hardcoded Sajib return prompt');
  for (const sym of ['fc-tq-collector', 'fc-tq-team-btn', 'fc-tq-team-panel', 'fc-tq-btn-nidref', 'fc-tq-btn-autopilot', 'runGuidedAutoPilot', 'showNidRefLightbox', 'callCollectorsApi']) {
    assert.ok(bmSrc.includes(sym), `bookmarklet.js missing ${sym}`);
  }
});

test('Member 1 Auto-Load Ignore & Member 2+ Start across Bookmarklet, Extension & Clone App', () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(relPath);
    const code = extractDeclCode(src, [
      'normalizeDigits',
      'normalizeBn',
      'safeJsonParse',
      'isValidCalendarDate',
      'standardizeDate',
      'computeExactAgeFromDob',
      'getPreloadedMembersStorageKey',
      'isSelfPreloadedRecord',
      'buildMainApplicantPreloadedMember',
      'ensureMainApplicantInPreloadedMembers',
      'normalizePreloadedMemberRecord',
      'getPreloadedFamilyMembers',
      'safeSetLocalStorage',
      'savePreloadedFamilyMembers',
      'upsertPreloadedFamilyMember',
      'removePreloadedFamilyMember',
      'deriveStepMetricsFromPreloadedMembers',
    ]);
    const store = {};
    const ctx = createSandbox({
      localStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
      },
      window: { __fcActiveSurveyAppId: 'app_member1_lock' },
      lastExtractedData: {
        name_bn: 'ফাতেমা বেগম',
        name_en: 'FATEMA BEGUM',
        nid: '19881234567890123',
        dob: '15/03/1988',
        gender: 'নারী',
        marital_status: 'বিবাহিত',
      },
      readStep2FieldState: () => ({
        nameBn: 'ফাতেমা বেগম',
        nameEn: 'FATEMA BEGUM',
        nid: '19881234567890123',
        dob: '15/03/1988',
        gender: 'নারী',
        maritalStatus: 'বিবাহিত',
      }),
    });
    vm.runInContext(code, ctx, { filename: relPath });

    // Primary applicant / 'নিজে' must be ignored by preloaded storage (auto-loaded from Main Applicant data)
    const afterSelf = ctx.upsertPreloadedFamilyMember({
      nameBn: 'ফাতেমা বেগম',
      docNum: '19881234567890123',
      nid: '19881234567890123',
      gender: 'নারী',
      dob: '15/03/1988',
      relation: 'নিজে',
    });
    assert.equal(afterSelf.length, 0, `${relPath}: preloaded storage must ignore Member 1 ('নিজে')`);

    // Adding first dependent stores strictly Member 2+ (index 0 = Member 2), stripping 'নিজে' if passed on dependent
    const afterAdd = ctx.upsertPreloadedFamilyMember({
      nameBn: 'করিম উদ্দিন',
      docNum: '9876543210',
      nid: '9876543210',
      gender: 'পুরুষ',
      dob: '01/01/1982',
      relation: 'নিজে',
      safetyNet: 'হ্যাঁ',
      govCardType: 'টিসিবি',
    });

    assert.equal(afterAdd.length, 1, `${relPath}: preloaded storage holds dependents only (Member 2+)`);
    assert.equal(afterAdd[0].nameBn, 'করিম উদ্দিন', `${relPath}: index 0 in preloaded storage represents Member 2`);
    assert.notEqual(afterAdd[0].relation, 'নিজে', `${relPath}: Member 2+ must not keep 'নিজে' relation`);

    const metrics = ctx.deriveStepMetricsFromPreloadedMembers(afterAdd);
    assert.equal(metrics.totalMembers, 2, `${relPath}: derived household metrics must include Main Applicant + dependent`);
    assert.equal(metrics.femaleCount, 1);
    assert.equal(metrics.maleCount, 1);

    // Deleting Member 2 (index 0 in dependents) clears dependent preloaded list cleanly
    const afterDel0 = ctx.removePreloadedFamilyMember(0);
    assert.equal(afterDel0.length, 0, `${relPath}: removing first dependent clears dependent list`);

    assert.match(src, /restorePortalFromSmartBackup/, `${relPath}: includes restorePortalFromSmartBackup`);
  }

  // Clone App HTML & JS checks
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(oaHtml, /সদস্য ২\+/, 'Clone HTML must label family member add/scan buttons as সদস্য ২+');
  assert.match(oaHtml, /প্রধান আবেদনকারী = সদস্য ১/, 'Clone HTML must clarify Main Applicant = Member 1');
  assert.ok(oaHtml.includes('oaSelfMemberAutoCard'), 'Clone HTML must include the main applicant member card');

  const oaSrc = readRepoFile('public/online-application-family-card/app.js');
  for (const sym of ['buildSelfMemberEntry', 'ensureMainApplicantAsMember1', 'getHouseholdWithSelfMembers']) {
    assert.ok(oaSrc.includes(sym), `Clone app.js missing ${sym}`);
  }
  assert.match(oaSrc, /মূল আবেদনকারী সম্পাদনাযোগ্য/, 'Clone Member 1 card must expose editable applicant fields');
  assert.match(oaSrc, /const memNum = idx \+ 2;/, 'Clone renderMembers must number added family members starting from Member 2');
});

test('Step 4 Permanent Address autofill handles flexible headers, positional fallback, already-checked empty disabled fields & mismatched cascades', async () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(relPath);
    const code = extractDeclCode(src, [
      'normalizeDigits',
      'normalizeBn',
      'toBnDigits',
      'safeJsonParse',
      'getSavedAddressConfig',
      'isPanelActiveVisible',
      'isSection4PortalLoading',
      'waitForSection4LoadingDone',
      'buildAddressSelectCandidates',
      'isNodeBetweenInOrder',
      'getSection4AddressElements',
      'isS4CheckboxChecked',
      'setS4CheckboxState',
      'syncAddressDropdownMap',
      'syncCollectionAddressDropdowns',
      'syncPermanentAddressFromCollection',
      'inspectSection4Address',
      'attachSection4EditGuard',
      'handleSection4Address',
    ]);

    const storage = {};
    let colPostVal = '7721';
    let colVilVal = 'বসাকুষ্টিয়া';
    let permPostVal = '';
    let permVilVal = '';
    let permChecked = true; // Pre-checked before Collection finished loading
    const colVals = { division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা', subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭' };
    // Simulate stale wrong district + missing union/ward, AND child unlocks after division/district select
    const permVals = { division: 'চট্টগ্রাম', district: '', areaType: 'উপজেলা', upazila: 'পাংশা', subLocation: 'ইউনিয়ন', union: '', ward: '' };
    let districtUnlocked = false;
    let cbClicks = 0;

    // Intentionally test slightly varied header text ('আবেদনকারীর স্থায়ী ঠিকানা *') & no Perm chip for one input
    const chipCol = { textContent: 'ফ্যামিলি কার্ড তথ্য সংগ্রহের ঠিকানা :', classList: { contains: (c) => c === 'v-chip' }, children: [] };
    const chipPerm = { textContent: 'আবেদনকারীর স্থায়ী ঠিকানা *', classList: { contains: (c) => c === 'v-chip' }, children: [] };

    const mkSel = (lbl, key, isPerm = false) => ({
      children: [],
      dataset: {},
      classList: { contains: (c) => (isPerm && key === 'district' && !districtUnlocked && c === 'v-input--is-disabled') },
      addEventListener() {},
      querySelector: (sel) => {
        if (sel === 'label') return { textContent: lbl };
        if (sel === '.v-select') return {};
        if (sel === 'input[disabled]') return (isPerm && key === 'district' && !districtUnlocked) ? {} : null;
        if (sel === '.v-select__selection') {
          const v = isPerm ? permVals[key] : colVals[key];
          return v ? { textContent: v } : null;
        }
        return null;
      },
    });

    const colPostInp = { type: 'text', disabled: false, readOnly: false, dataset: {}, get value() { return colPostVal; }, set value(v) { colPostVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড *' }) } : null) };
    const colVilInp = { type: 'text', disabled: false, readOnly: false, dataset: {}, get value() { return colVilVal; }, set value(v) { colVilVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং *' }) } : null) };
    const permPostInp = { type: 'number', disabled: false, readOnly: false, dataset: {}, get value() { return permPostVal; }, set value(v) { permPostVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'পোস্ট কোড *' }) } : null) };
    const permVilInp = { type: 'text', disabled: false, readOnly: false, dataset: {}, get value() { return permVilVal; }, set value(v) { permVilVal = v; }, addEventListener() {}, closest: (s) => (s.includes('.col') ? { querySelector: () => ({ textContent: 'গ্রাম/বাড়ি নং *' }) } : null) };
    const permCb = {
      type: 'checkbox',
      get checked() { return permChecked; },
      set checked(v) { permChecked = Boolean(v); },
      getAttribute: (a) => (a === 'aria-checked' ? (permChecked ? 'true' : 'false') : null),
      click() { cbClicks++; permChecked = !permChecked; },
      dispatchEvent() {},
      addEventListener() {},
      closest: () => null,
    };

    const colCols = ['division', 'district', 'areaType', 'upazila', 'subLocation', 'union', 'ward'].map((k) => mkSel(k === 'division' ? 'বিভাগ' : k === 'district' ? 'জেলা' : k === 'areaType' ? 'এলাকার ধরন' : k === 'upazila' ? 'উপজেলা' : k === 'subLocation' ? 'সাব লোকেশন' : k === 'union' ? 'ইউনিয়ন' : 'ওয়ার্ড', k, false));
    const permCols = ['division', 'district', 'areaType', 'upazila', 'subLocation', 'union', 'ward'].map((k) => mkSel(k === 'division' ? 'বিভাগ' : k === 'district' ? 'জেলা' : k === 'areaType' ? 'এলাকার ধরন' : k === 'upazila' ? 'উপজেলা' : k === 'subLocation' ? 'সাব লোকেশন' : k === 'union' ? 'ইউনিয়ন' : 'ওয়ার্ড', k, true));
    const allCols = [...colCols, ...permCols];
    const ordered = [chipCol, ...colCols, colPostInp, colVilInp, chipPerm, permCb, ...permCols, permPostInp, permVilInp];

    const fakeTab2 = {
      children: ordered,
      dataset: {},
      classList: { contains: () => true },
      getAttribute: () => 'true',
      style: {},
      querySelectorAll: (sel) => {
        if (sel.includes('.v-chip')) return [chipCol, chipPerm];
        if (sel.includes('checkbox')) return [permCb];
        if (sel.includes('input:not([type="hidden"])')) return [colPostInp, colVilInp, permCb, permPostInp, permVilInp];
        if (sel.includes('.col')) return allCols;
        return [];
      },
      querySelector: (sel) => (sel.includes('checkbox') ? permCb : null),
    };

    const ctx = createSandbox({
      activeLockedApp: null,
      lastAddressToolbarTab: null,
      isSyncingSection4Dropdowns: false,
      isHandlingSection4: false,
      pendingSection4Force: false,
      lastClickedS4DropdownSection: '',
      injectSection4AddressToolbar: () => {},
      updateSummaryBadge: () => {},
      updateBmQuickChips: () => {},
      savedVillageList: [],
      savedDefaultVillage: '',
      savedPostcode: '7721',
      inputPostcode: null,
      selectVillage: null,
      isElementVisible: () => true,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      localStorage: {
        getItem: (k) => (k in storage ? storage[k] : null),
        setItem: (k, v) => { storage[k] = String(v); },
      },
      document: {
        body: { children: [fakeTab2] },
        activeElement: null,
        getElementById: () => null,
        querySelector: (sel) => (sel.includes('"2"') ? fakeTab2 : null),
        querySelectorAll: () => [],
      },
      setReactiveValue: (el, v) => { el.value = v; return true; },
      selectSingleVuetifyOption: async (col, cands) => {
        const permKey = ['division', 'district', 'areaType', 'upazila', 'subLocation', 'union', 'ward'][permCols.indexOf(col)];
        if (permKey) {
          permVals[permKey] = cands[0];
          if (permKey === 'division') districtUnlocked = true;
        }
        return true;
      },
      Event: class Event { constructor(t) { this.type = t; } },
    });
    vm.runInContext(code, ctx, { filename: relPath });

    await ctx.handleSection4Address();
    assert.equal(permChecked, true, `${relPath}: permSameCheckbox must stay checked once`);
    assert.equal(cbClicks, 0, `${relPath}: already-checked enabled box should not double-toggle`);
    assert.equal(permPostVal, '7721', `${relPath}: Permanent postcode synced`);
    assert.equal(permVilVal, 'বসাকুষ্টিয়া', `${relPath}: Permanent village synced`);
    assert.equal(permVals.division, 'ঢাকা', `${relPath}: stale division overwritten`);
    assert.equal(permVals.district, 'রাজবাড়ী', `${relPath}: unlocked child district synced`);
    assert.equal(permVals.union, 'কলিমহর', `${relPath}: Permanent union synced`);
    assert.equal(permVals.ward, 'ওয়ার্ড নং ০৭', `${relPath}: Permanent ward synced`);

    // Scenario 2: Checkbox already checked AND root permPostInp is disabled & empty -> re-toggles ONCE to trigger portal copy
    let lockedPermChecked = true;
    let lockedRetoggleClicks = 0;
    permPostInp.disabled = true;
    permPostVal = '';
    const origClick = permCb.click;
    permCb.click = () => {
      lockedRetoggleClicks++;
      lockedPermChecked = !lockedPermChecked;
      if (lockedPermChecked) permPostVal = '7721';
    };
    permCb.getAttribute = (a) => (a === 'aria-checked' ? (lockedPermChecked ? 'true' : 'false') : null);
    Object.defineProperty(permCb, 'checked', { get: () => lockedPermChecked, set: (v) => { lockedPermChecked = Boolean(v); }, configurable: true });
    delete fakeTab2.dataset.fcS4PermTries;
    delete fakeTab2.dataset.fcS4Retoggled;
    await ctx.handleSection4Address({ force: true });
    assert.equal(lockedRetoggleClicks, 2, `${relPath}: disabled empty Permanent root field triggers clean OFF->ON re-toggle`);
    assert.equal(lockedPermChecked, true);
    assert.equal(permPostVal, '7721');
    permCb.click = origClick;
  }
});

test('Member Relation Auto-Detection: Mother name matching Main Applicant detects Son/Daughter across Bookmarklet, Extension & Clone App', () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js', 'public/online-application-family-card/app.js']) {
    const src = readRepoFile(relPath);
    const decls = [
      'normalizeDigits',
      'normalizeBn',
      'normalizePersonNameForMatch',
      'isSamePersonName',
      'inferSmartMemberRelation',
    ];
    if (relPath.includes('online-application-family-card')) {
      decls.push('isValidCalendarDate', 'standardizeDate', 'computeAgeFromDob');
    } else {
      decls.push('isValidCalendarDate', 'standardizeDate', 'computeExactAgeFromDob');
    }
    const code = extractDeclCode(src, decls);
    const ctx = createSandbox({});
    vm.runInContext(code, ctx, { filename: relPath });

    const applicant = {
      nameBn: 'মোছাঃ ফাতেমা বেগম',
      nameEn: 'MST. FATEMA BEGUM',
      gender: 'নারী',
      maritalStatus: 'বিবাহিত',
      dob: '1980-05-10',
      age: 46,
    };

    // 1. Adult male (24y, no spouse added yet) whose mother is Main Applicant -> পুত্র (NOT স্বামী)
    assert.equal(
      ctx.inferSmartMemberRelation(
        { name_bn: 'মোঃ তানভীর আহমেদ', gender: 'পুরুষ', dob: '2002-01-01', mother_name_bn: 'মোছা: ফাতেমা বেগম' },
        applicant,
        []
      ),
      'পুত্র',
      `${relPath}: adult son with mother matching applicant must be পুত্র`
    );

    // 2. Daughter via Bangla prefix variation (মোসাঃ) or English name match -> কন্যা
    assert.equal(
      ctx.inferSmartMemberRelation(
        { name_bn: 'সাদিয়া আক্তার', gender: 'নারী', dob: '2005-03-15', mother_name_bn: 'মোসাঃ ফাতেমা বেগম' },
        applicant,
        []
      ),
      'কন্যা',
      `${relPath}: daughter with মোসাঃ prefix variation must be কন্যা`
    );
    assert.equal(
      ctx.inferSmartMemberRelation(
        { name_en: 'NUSRAT JAHAN', gender: 'নারী', mother_name_en: 'FATEMA BEGUM' },
        applicant,
        []
      ),
      'কন্যা',
      `${relPath}: daughter matched via English mother name must be কন্যা`
    );

    // 3. Different mother sharing only surname 'বেগম' must NOT trigger child relation
    assert.equal(
      ctx.inferSmartMemberRelation(
        { name_bn: 'মোঃ আব্দুল করিম', gender: 'পুরুষ', dob: '1975-02-02', mother_name_bn: 'মোছাঃ আমেনা বেগম' },
        applicant,
        []
      ),
      'স্বামী',
      `${relPath}: husband with different mother must detect স্বামী`
    );

    // 4. Male Main Applicant matched via father_name_bn -> পুত্র / কন্যা
    assert.equal(
      ctx.inferSmartMemberRelation(
        { name_bn: 'তাসনিম', gender: 'নারী', father_name_bn: 'আব্দুল করিম' },
        { nameBn: 'মোঃ আব্দুল করিম', gender: 'পুরুষ', maritalStatus: 'বিবাহিত', dob: '1975-01-01' },
        []
      ),
      'কন্যা',
      `${relPath}: male applicant matching father name detects কন্যা`
    );
  }
});

test('Auto-Route Subsequent Scans to Member Tab, Rescan Warning, Strict Member Deduplication & OCR Security Rules', () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(relPath);
    const code = extractDeclCode(src, [
      'normalizeDigits',
      'normalizeBn',
      'safeJsonParse',
      'stripPersonPrefixes',
      'normalizePersonNameForMatch',
      'isSamePersonName',
      'isValidCalendarDate',
      'standardizeDate',
      'computeExactAgeFromDob',
      'getPrimaryApplicantNid',
      'getApplicantProfileSignals',
      'getPreloadedMembersStorageKey',
      'normalizePreloadedMemberRecord',
      'isSelfPreloadedRecord',
      'getPreloadedFamilyMembers',
      'safeSetLocalStorage',
      'savePreloadedFamilyMembers',
      'upsertPreloadedFamilyMember',
      'getCanonicalDocVariants',
      'docVariantsOverlap',
      'getMainApplicantStoredInfo',
      'isMainApplicantScannedAndStored',
      'getMemberSlotFilledInfo',
      'findDuplicateMemberMatch',
      'sanitizeOcrSecretText',
      'validateOcrImageInput',
      'assessCanvasImageQuality',
    ]);

    const store = new Map();
    const ctx = createSandbox({
      FC_FIELD_SPECS: {
        nameBn: ['সম্পূর্ণ নাম (বাংলা)', 'নাম (বাংলা)', 'নাম'],
        nameEn: ['সম্পূর্ণ নাম (ইংরেজি)', 'নাম (ইংরেজি)', 'Name'],
        fatherBn: ['পিতার নাম (বাংলা)', 'পিতা'],
        motherBn: ['মাতার নাম (বাংলা)', 'মাতা'],
        dob: ['জন্ম তারিখ'],
        docNid: ['জাতীয় পরিচিতি নম্বর', 'NID'],
        docBrc: ['জন্ম নিবন্ধন'],
      },
      lastExtractedData: {
        family_id: '551100',
        doc_type: 'nid',
        nid_number: '19852694501234567',
        doc_number: '19852694501234567',
        name_bn: 'মোছাঃ ফাতেমা বেগম',
        name_en: 'MST. FATEMA BEGUM',
        dob: '10/05/1985',
        gender: 'নারী',
        ocr_model_used: 'gemini-3.8-flash',
      },
      window: { __fcMainApplicantStoredFid: '551100' },
      scrapeFamilyId: () => '551100',
      getPrimaryApplicantNid: () => '19852694501234567',
      findLabelVal: () => '',
      scrapeMemberCardSummary: () => ({}),
      injectSection2Toolbar: () => {},
      syncCrossStepDependencies: () => {},
      isPanelActiveVisible: () => false,
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
      },
      document: {
        querySelector: () => null,
        querySelectorAll: () => [],
      },
    });
    vm.runInContext(code, ctx, { filename: relPath });

    // 1. Main applicant scanned & stored -> isMainApplicantScannedAndStored returns true for this family
    assert.equal(ctx.isMainApplicantScannedAndStored(), true, `${relPath}: stored main applicant must return true`);
    ctx.scrapeFamilyId = () => '999888';
    ctx.lastExtractedData = null;
    ctx.window.__fcMainApplicantStoredFid = '';
    ctx.getPrimaryApplicantNid = () => '';
    assert.equal(ctx.isMainApplicantScannedAndStored(), false, `${relPath}: fresh unsaved family must start on applicant`);

    // Restore stored applicant for duplicate & slot tests
    ctx.scrapeFamilyId = () => '551100';
    ctx.getPrimaryApplicantNid = () => '19852694501234567';
    ctx.lastExtractedData = {
      family_id: '551100',
      nid_number: '19852694501234567',
      doc_number: '19852694501234567',
      name_bn: 'মোছাঃ ফাতেমা বেগম',
      name_en: 'MST. FATEMA BEGUM',
      dob: '10/05/1985',
      ocr_model_used: 'gemini-3.8-flash',
    };

    // 2. Strict deduplication across 13/17-digit variants, (name + dob), and Main Applicant
    const afterFirst = ctx.upsertPreloadedFamilyMember({
      relation: 'স্বামী',
      nameBn: 'মোঃ আব্দুল করিম',
      nameEn: 'MD. ABDUL KARIM',
      docNum: '2694501999888', // 13-digit
      dob: '01/01/1978',
      gender: 'পুরুষ',
    }, { rejectDuplicate: true });
    assert.equal(afterFirst.length, 1);

    // Same member scanned with 17-digit birthYear+13-digit NID MUST match as duplicate!
    const dup17 = ctx.findDuplicateMemberMatch({
      doc_number: '19782694501999888',
      dob: '01/01/1978',
      name_bn: 'মোঃ আব্দুল করিম',
    });
    assert.equal(dup17.matched, true, `${relPath}: 17-digit equivalent must match 13-digit preloaded member`);
    assert.equal(dup17.isSelf, false);
    assert.equal(dup17.memberNum, 2);

    // Try pushing a duplicate with rejectDuplicate: true -> must NOT add a 2nd entry
    const afterDupAttempt = ctx.upsertPreloadedFamilyMember({
      relation: 'স্বামী',
      nameBn: 'মোঃ আব্দুল করিম',
      docNum: '19782694501999888',
      dob: '01/01/1978',
      gender: 'পুরুষ',
    }, { rejectDuplicate: true });
    assert.equal(afterDupAttempt.length, 1, `${relPath}: duplicate member must never be added twice`);

    // Same name + dob without NID MUST also match as duplicate!
    const dupByNameDob = ctx.findDuplicateMemberMatch({
      name_bn: 'মো: আব্দুল করিম',
      dob: '01/01/1978',
      doc_number: '',
    });
    assert.equal(dupByNameDob.matched, true, `${relPath}: same normalized name + dob must be flagged as duplicate`);

    // Trying to add Main Applicant again as Member 2+ (even via 13-digit NID suffix) MUST block as self!
    const dupSelf = ctx.findDuplicateMemberMatch({
      doc_number: '2694501234567',
      dob: '10/05/1985',
      name_bn: 'মোসাঃ ফাতেমা বেগম',
    });
    assert.equal(dupSelf.matched, true);
    assert.equal(dupSelf.isSelf, true, `${relPath}: Main Applicant 13-digit variant must be blocked from member list`);

    // savePreloadedFamilyMembers deduplicates accidentally duplicated input arrays
    const afterBulkSave = ctx.savePreloadedFamilyMembers([
      { relation: 'স্বামী', nameBn: 'মোঃ আব্দুল করিম', docNum: '19782694501999888', dob: '01/01/1978' },
      { relation: 'স্বামী', nameBn: 'মোঃ আব্দুল করিম', docNum: '2694501999888', dob: '01/01/1978' },
      { relation: 'নিজে', nameBn: 'মোছাঃ ফাতেমা বেগম', docNum: '19852694501234567', dob: '10/05/1985' },
    ]);
    assert.equal(afterBulkSave.length, 1, `${relPath}: savePreloadedFamilyMembers must strip self & collapse duplicates`);

    // 3. Rescan warning helper detects filled preloaded slot
    const slotInfo = ctx.getMemberSlotFilledInfo(null, 2, 0);
    assert.equal(slotInfo.isFilled, true, `${relPath}: preloaded member 2 with data triggers filled rescan warning`);
    assert.equal(slotInfo.name, 'মোঃ আব্দুল করিম');

    // 4. OCR security & image quality guards
    assert.match(ctx.sanitizeOcrSecretText('Key AIzaSyDUMMYKEY1234567890 & sk-testSecretKey12345 failed'), /\*\*\*REDACTED\*\*\*/);
    assert.equal(ctx.validateOcrImageInput('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').ok, false, `${relPath}: SVG upload rejected`);
    assert.equal(ctx.validateOcrImageInput('data:text/html;base64,PGh0bWw+').ok, false, `${relPath}: HTML URI rejected`);
    assert.equal(ctx.validateOcrImageInput('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD=').ok, true);
    assert.equal(ctx.assessCanvasImageQuality({ width: 120, height: 80, meanLuma: 120, lumaStdDev: 30 }).qualityOk, false);
    assert.equal(ctx.assessCanvasImageQuality({ width: 1200, height: 800, meanLuma: 10, lumaStdDev: 25 }).qualityOk, false);
    assert.equal(ctx.assessCanvasImageQuality({ width: 1200, height: 800, meanLuma: 130, lumaStdDev: 3 }).qualityOk, false);
    assert.equal(ctx.assessCanvasImageQuality({ width: 1200, height: 800, meanLuma: 135, lumaStdDev: 42 }).qualityOk, true);

    // Static checks verifying wiring of UI banners & Clone/Room duplicate prevention
    assert.match(src, /fc-(?:bm|modal)-main-stored-banner/);
    assert.match(src, /fc-(?:bm|modal)-rescan-warn-box/);
    assert.match(src, /confirmMemberRescanIfNeeded/);
    assert.match(src, /পুনরায় স্ক্যান \(ডাটা আছে\)/);
  }

  // Verify OCR validation security rules across Server, Worker, Background & Bookmarklet
  const srv = loadServerOcrSandbox();
  const rejRes = srv.validateAndNormalizeOcrData({ doc_type: 'unknown', confidence: 'low' }, { docType: 'auto' });
  assert.equal(rejRes.doc_type, 'unknown', 'server validateAndNormalizeOcrData preserves unknown rejection');
  assert.equal(rejRes.needs_review, true);

  const badRegRes = srv.validateAndNormalizeOcrData({
    doc_type: 'birth_certificate',
    birth_reg_no: '20152694501122334',
    name_bn: 'মোঃ সাকিব আল হাসান',
    name_en: 'MD. SAKIB AL HASAN',
    father_name_bn: 'আব্দুল জব্বার',
    mother_name_bn: 'রাহেলা বেগম',
    dob: '15/06/2015',
    registration_date: '10/01/2014', // BEFORE DOB!
    gender: 'পুরুষ',
    confidence: 'high',
  }, { docType: 'birth_certificate' });
  assert.equal(badRegRes.needs_review, true);
  assert.ok(badRegRes.ocr_warnings.some(w => /নিবন্ধনের তারিখ জন্ম তারিখের আগে/.test(w)), 'BRC chronological guard triggers warning');

  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneSrc, /isSelfByNameDob/);
  assert.match(cloneSrc, /রিস্ক্যান আপডেট/);
});

test('Bookmarklet & Extension: findLabelVal handles FC_FIELD_SPECS objects, openAssistantModalForTab opens scan options without throwing, and geolocation/polling guards are wired', async () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(relPath);
    const fnSrc = extractDeclCode(src, ['readColVal', 'findLabelVal']);
    const runner = new Function(`
      const normalizeBn = (s) => String(s || '').trim();
      const isFillableTextInput = (el) => Boolean(el && el.tagName === 'INPUT');
      const document = { getElementById: () => null };
      ${fnSrc}
      return findLabelVal;
    `);
    const findLabelVal = runner();

    const makeMockCol = (labelText, valueText) => {
      const col = {
        matches: (sel) => sel.includes('col'),
        querySelectorAll: (sel) => {
          if (sel === '.v-select__selection') return [];
          if (sel.includes('input')) return [{ tagName: 'INPUT', value: valueText }];
          return [];
        },
        querySelector: () => null,
      };
      const lbl = {
        textContent: labelText,
        closest: () => null,
        htmlFor: '',
        parentElement: col,
      };
      return lbl;
    };
    const lblSpouse = makeMockCol('স্বামী/স্ত্রীর নাম (বাংলা)', 'মোঃ করিম মিয়া');
    const lblBn = makeMockCol('সম্পূর্ণ নাম (বাংলা) *', 'মোছাঃ রাহেলা খাতুন');
    const mockScope = {
      querySelectorAll: (sel) => (sel === 'label' ? [lblSpouse, lblBn] : []),
    };

    // Passing FC_FIELD_SPECS object { keys, exclude } MUST NOT throw keys.map is not a function
    const foundWithSpec = findLabelVal(mockScope, {
      keys: ['সম্পূর্ণ নাম (বাংলা)', 'নাম (বাংলা)'],
      exclude: ['পিতা', 'মাতা', 'স্বামী', 'স্ত্রী'],
    });
    assert.equal(foundWithSpec, 'মোছাঃ রাহেলা খাতুন', `${relPath}: findLabelVal must unwrap FC_FIELD_SPECS object cleanly`);

    const foundWithArray = findLabelVal(mockScope, ['সম্পূর্ণ নাম (বাংলা)']);
    assert.equal(foundWithArray, 'মোছাঃ রাহেলা খাতুন', `${relPath}: findLabelVal must still accept keyword arrays`);

    assert.equal(findLabelVal(null, { keys: ['নাম'] }), '', `${relPath}: findLabelVal null scope must return empty string`);
    assert.match(src, /dataset\.fcFilledState/, `${relPath}: injectMemberCardButtons caches button state`);
    assert.match(src, /typeof navigator\.geolocation\.getCurrentPosition === 'function'/, `${relPath}: acquirePortalGpsLocation guards missing getCurrentPosition`);
  }

  // Verify Bookmarklet UI modal opening & CSS specificity fixes
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /\.fc-bm-pane\.active\s*\{\s*display:\s*flex\s*!important;/, 'Active scan tab pane must force display:flex !important');
  assert.match(bmSrc, /function openAssistantModalForTab\(opts = \{\}\)/, 'openAssistantModalForTab must accept explicit options');
  assert.match(bmSrc, /openAssistantModalForTab\(\{\s*targetType:\s*'member',\s*targetIndex:\s*'new'\s*\}\)/, 'Step 2 Add Member Scan button passes explicit member/new target');
  assert.match(bmSrc, /isBmUiModalVisible\(\)/, 'runPortalAutomations yields while bookmarklet UI modal is open');

  const extSrc = readRepoFile('extension/content.js');
  assert.match(extSrc, /openScannerModal\(\{\s*targetType:\s*'member',\s*targetIndex:\s*'new'\s*\}\)/, 'Extension Step 2 scan_member uses openScannerModal');
  assert.match(extSrc, /isExtModalVisible\(\)/, 'runExtensionAutomations yields while extension modal is open');
});

test('Next-Phase Upgrades: Batch Member Preview Modal, IndexedDB Offline Image & Backup Cache, and Assistant-wise OCR Correction Analytics', async () => {
  for (const relPath of ['bookmarklet/bookmarklet.js', 'extension/content.js']) {
    const src = readRepoFile(relPath);
    assert.match(src, /fc_offline_idb_v1/, `${relPath}: IndexedDB DB name present`);
    assert.match(src, /function openPreloadedMembersModal\(/, `${relPath}: openPreloadedMembersModal present`);
    assert.match(src, /function computeOcrCorrectionStats\(/, `${relPath}: OCR correction stats helper present`);
    assert.match(src, /function recordOcrAnalyticsEvent\(/, `${relPath}: OCR analytics recorder present`);
    assert.match(src, /fc-s2-batch-edit-btn/, `${relPath}: Step 2 batch edit button present`);

    // Execute OCR Analytics & IndexedDB helper logic inside isolated sandbox
    const utilSrc = extractDeclCode(src, [
      'buildOfflineScanImageKey',
      'openFcOfflineDb',
      'getLocalDayKey',
      'rememberOcrSnapshot',
      'computeOcrCorrectionStats',
      'recordOcrAnalyticsEvent',
      'getOcrAnalyticsReport'
    ]);
    const storageMap = new Map();
    const runner = new Function(`
      const FC_OFFLINE_IDB_NAME = 'fc_offline_idb_v1';
      const FC_OFFLINE_IDB_VERSION = 1;
      const FC_OCR_ANALYTICS_KEY = 'fc_ocr_analytics_v1';
      const FC_OCR_COMPARE_FIELDS = ['name_bn', 'name_en', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn', 'doc_number', 'dob'];
      let fcOfflineDbPromise = null;
      const storageMap = arguments[0];
      const window = {};
      const localStorage = {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
      };
      const safeJsonParse = (s, fb) => { try { return JSON.parse(s); } catch (_) { return fb; } };
      const normalizeDigits = (s) => String(s || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d));
      const normalizeBn = (s) => String(s || '').trim().replace(/\s+/g, ' ');
      const cleanOcrFieldText = (s) => normalizeBn(s);
      const standardizeDate = (s) => String(s || '').trim();
      const indexedDB = undefined;
      ${utilSrc}
      return {
        buildOfflineScanImageKey,
        openFcOfflineDb,
        getLocalDayKey,
        rememberOcrSnapshot,
        computeOcrCorrectionStats,
        recordOcrAnalyticsEvent,
        getOcrAnalyticsReport
      };
    `);
    const storageArg = storageMap;
    const fns = runner.call(null, storageArg);
    assert.equal(fns.buildOfflineScanImageKey('FID123', '১৯৯০১২৩৪৫৬৭৮৯০১২৩', 'রহিম'), 'img_FID123_19901234567890123');
    assert.equal(await fns.openFcOfflineDb(), null, `${relPath}: openFcOfflineDb gracefully returns null when indexedDB undefined`);

    const snap = fns.rememberOcrSnapshot({
      name_bn: 'মোছাঃ ফাতেমা বেগম',
      name_en: 'MST. FATEMA BEGUM',
      father_name_bn: 'আব্দুল করিম',
      mother_name_bn: 'জাহানারা বেগম',
      doc_number: '5551234567',
      dob: '12/05/1988',
      ocr_model_used: 'gemini-3.5-flash-lite',
      needs_review: false,
      ocr_warnings: []
    });
    const diff = fns.computeOcrCorrectionStats(snap, {
      name_bn: 'মোছাঃ ফাতেমা খাতুন',
      name_en: 'MST. FATEMA BEGUM',
      father_name_bn: 'আব্দুল করিম',
      mother_name_bn: 'জাহানারা বেগম',
      doc_number: '5551234567',
      dob: '12/05/1988'
    });
    assert.equal(diff.correctedCount, 1);
    assert.deepEqual(diff.correctedFields, ['name_bn']);
    assert.equal(diff.wasCleanOcr, false);

    fns.recordOcrAnalyticsEvent({
      collectorName: 'রফিক',
      docNum: '5551234567',
      ocrModel: 'gemini-3.5-flash-lite',
      correctedFields: [],
      hadWarnings: false,
      ts: Date.now()
    });
    fns.recordOcrAnalyticsEvent({
      mode: 'correction',
      collectorName: 'রফিক',
      docNum: '5551234567',
      ocrModel: 'gemini-3.5-flash-lite',
      correctedFields: ['name_bn'],
      hadWarnings: false,
      ts: Date.now()
    });
    const rep = fns.getOcrAnalyticsReport();
    assert.equal(rep.totalScans, 1);
    assert.equal(rep.correctedScans, 1);
    assert.equal(rep.topFields[0][0], 'name_bn');
    assert.equal(rep.topFields[0][1], 1);
  }

  // Verify Bookmarklet & Extension modal guards include the new batch edit modal
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /'fc-bm-members-modal'/);
  assert.match(bmSrc, /renderBmAnalyticsCard/);
  const extSrc = readRepoFile('extension/content.js');
  assert.match(extSrc, /'fc-ext-members-modal'/);
  assert.match(extSrc, /renderExtAnalyticsCard/);

  // Verify Worker & Server aggregate _ocrStats + todayTotal in GET /api/applications backed by R2
  const appsR2 = createMockR2Bucket({
    'indexes/apps_summary.json': {
      apps: {
        APP_1000000001: {
          appId: 'APP_1000000001',
          app_id: 'APP_1000000001',
          canonicalDocNumber: '1000000001',
          canonical_doc_number: '1000000001',
          applicantNameBn: 'রহিম',
          applicant_name_bn: 'রহিম',
          queueStatus: 'submitted',
          queue_status: 'submitted',
          collectorName: 'সুমন',
          collector_name: 'সুমন',
          updatedAtMs: Date.now(),
          updated_at_ms: Date.now(),
          payload: { _ocrStats: { correctedFields: [], hadWarnings: false, wasCleanOcr: true } }
        },
        APP_1000000002: {
          appId: 'APP_1000000002',
          app_id: 'APP_1000000002',
          canonicalDocNumber: '1000000002',
          canonical_doc_number: '1000000002',
          applicantNameBn: 'করিম',
          applicant_name_bn: 'করিম',
          queueStatus: 'queued',
          queue_status: 'queued',
          collectorName: 'সুমন',
          collector_name: 'সুমন',
          updatedAtMs: Date.now(),
          updated_at_ms: Date.now(),
          payload: { _ocrStats: { correctedFields: ['dob'], hadWarnings: false, wasCleanOcr: false } }
        }
      }
    }
  });
  const workerSrc = readRepoFile('cloudflare/worker.js').replace(/\bexport\s+default\s*\{/, 'globalThis.__worker = {');
  const wSandbox = createSandbox({
    Request,
    Response,
    Headers,
    fetch: async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  vm.runInContext(workerSrc, wSandbox, { filename: 'cloudflare/worker.js' });
  const workerMod = wSandbox.__worker;
  const res = await workerMod.fetch(new Request('https://example.com/api/applications'), { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: appsR2, ASSETS: { fetch: async () => new Response('ok') } }, { waitUntil: () => {} });
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.summary.todayTotal, 2);
  assert.equal(data.summary.byCollector['সুমন'].todayTotal, 2);
  assert.equal(data.summary.byCollector['সুমন'].accuracyPct, 50);
  assert.equal(data.summary.ocrAnalytics.totalTracked, 2);
  assert.equal(data.summary.ocrAnalytics.accuracyPct, 50);
  assert.equal(data.summary.ocrAnalytics.topFields[0].field, 'dob');

  // Verify Server & Clone App parity
  const srvSrc = readRepoFile('server/server.js');
  assert.match(srvSrc, /ocrAnalytics:/);
  assert.match(srvSrc, /todayTotal:/);
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneSrc, /buildCloneOcrCorrectionStats/);
  assert.match(cloneSrc, /saveCloneOfflineScanImage/);
});

test('Full Audit Upgrades: deepseek-flash main model, lite=1 docHashes, learned corrections, burst scan, address cache & logic guard', async () => {
  // 1. Default main model deepseek-flash routing in Worker (both keys present -> DeepSeek first on image, Gemini->DeepSeek on PDF)
  const calls = [];
  const fullAuditR2 = createMockR2Bucket({
    'indexes/apps_summary.json': {
      apps: {
        APP_7770001112: {
          appId: 'APP_7770001112',
          canonicalDocNumber: '7770001112',
          applicantNameBn: 'মোছাঃ আমেনা',
          queueStatus: 'queued',
          updatedAtMs: Date.now(),
          payload: { media: { nidFrontData: 'data:image/jpeg;base64,HUGEBASE64' } }
        }
      }
    }
  });
  const workerSrc = readRepoFile('cloudflare/worker.js').replace(/\bexport\s+default\s*\{/, 'globalThis.__worker = {');
  const wCtx = createSandbox({
    Request,
    Response,
    Headers,
    fetch: async (url, init = {}) => {
      const u = String(url);
      const body = init.body ? JSON.parse(init.body) : {};
      calls.push({ url: u, body });
      if (u.includes('api.deepseek.com')) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                doc_type: 'nid',
                detected_language: 'bilingual',
                nid_number: '7770001112',
                name_bn: 'মোছাঃ আমেনা বেগম',
                name_en: 'MST. AMENA BEGUM',
                father_name_bn: 'মোঃ জসিম',
                father_name_en: 'MD. JASIM',
                mother_name_bn: 'মোছাঃ কুলসুম',
                mother_name_en: 'MST. KULSUM',
                dob: '10/03/1989',
                gender: 'নারী',
                confidence: 'high'
              })
            }
          }],
          usage: { prompt_tokens: 100, completion_tokens: 80 }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                doc_type: 'birth_certificate',
                birth_reg_no: '20142694501098765',
                name_bn: 'মোঃ রাকিব হাসান',
                name_en: 'MD. RAKIB HASAN',
                father_name_bn: 'মোঃ করিম',
                mother_name_bn: 'মোছাঃ মিনা',
                dob: '12/05/2014',
                gender: 'পুরুষ',
                confidence: 'high'
              })
            }]
          }
        }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 80 }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  });
  vm.runInContext(workerSrc, wCtx, { filename: 'cloudflare/worker.js' });
  const wMod = wCtx.__worker;

  // Image + economy + both keys (defaultKeySlot omitted -> defaults to deepseek-flash main)
  calls.length = 0;
  const imgRes = await wMod.fetch(new Request('https://example.com/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQ',
      aiProvider: 'economy',
      apiKey: 'AIza-test',
      deepseekApiKey: 'sk-test'
    })
  }), { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: fullAuditR2, ASSETS: { fetch: async () => new Response('ok') } }, { waitUntil: () => {} });
  const imgJson = await imgRes.json();
  assert.equal(imgJson.success, true);
  assert.ok(calls[0].url.includes('api.deepseek.com') && calls[0].body.model === 'deepseek-flash', 'Default economy mode with DeepSeek key must call deepseek-flash FIRST');

  // PDF + economy + both keys -> routes straight to Gemini then DeepSeek JSON without DeepSeek vision throw
  calls.length = 0;
  const pdfRes = await wMod.fetch(new Request('https://example.com/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: 'data:application/pdf;base64,JVBERi0xLjQ=',
      aiProvider: 'economy',
      docType: 'birth_certificate',
      apiKey: 'AIza-test',
      deepseekApiKey: 'sk-test'
    })
  }), { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: fullAuditR2, ASSETS: { fetch: async () => new Response('ok') } }, { waitUntil: () => {} });
  const pdfJson = await pdfRes.json();
  assert.equal(pdfJson.success, true);
  assert.ok(calls[0].url.includes('generativelanguage.googleapis.com') && calls[0].body.systemInstruction && calls[0].body.generationConfig?.response_mime_type === 'application/json' && !('temperature' in (calls[0].body.generationConfig || {})), 'PDF Gemini route must pass systemInstruction and omit deprecated temperature=0');

  // lite=1 returns docHashes & strips base64 media payloads
  const appsRes = await wMod.fetch(new Request('https://example.com/api/applications?lite=1'), { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: fullAuditR2, ASSETS: { fetch: async () => new Response('ok') } }, { waitUntil: () => {} });
  const appsJson = await appsRes.json();
  assert.ok(Array.isArray(appsJson.summary?.docHashes) && appsJson.summary.docHashes.includes('7770001112'));
  assert.equal(appsJson.applications[0].payload.media.nidFrontData, '[cached]');

  // 2. Bookmarklet: Learned OCR corrections (applies after >=2 corrections), Cross-member consistency guard, & automation markers
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  for (const sym of ['fc-bm-btn-burst', 'fc-tq-btn-cont-ap', 'continuousAutoPilot', 'FC_S4_ADDR_CACHE_KEY', 'recordLearnedCorrection', 'applyLearnedOcrCorrections', 'validateFamilyConsistency', 'playFcFeedbackTone']) {
    assert.ok(bmSrc.includes(sym), `bookmarklet.js missing ${sym}`);
  }
  const bmStore = new Map();
  const bmFnCode = extractDeclCode(bmSrc, [
    'safeJsonParse', 'normalizeDigits', 'toBnDigits', 'normalizeBn',
    'FC_LEARNED_CORR_KEY', 'loadLearnedCorrectionsMap', 'recordLearnedCorrection', 'applyLearnedOcrCorrections', 'validateFamilyConsistency'
  ], 'script');
  const bmCtx = createSandbox({
    localStorage: {
      getItem: (k) => (bmStore.has(k) ? bmStore.get(k) : null),
      setItem: (k, v) => { bmStore.set(k, String(v)); },
    }
  });
  vm.runInContext(bmFnCode, bmCtx);
  bmCtx.recordLearnedCorrection('আকলিম', 'আকলিমা');
  bmCtx.recordLearnedCorrection('আকলিম', 'আকলিমা');
  const learnedSample = { name_bn: 'মোছাঃ আকলিম বেগম' };
  bmCtx.applyLearnedOcrCorrections(learnedSample);
  assert.equal(learnedSample.name_bn, 'মোছাঃ আকলিমা বেগম', 'Learned correction (>=2 fixes) must auto-repair recurring typo');

  const ageIssues = bmCtx.validateFamilyConsistency([{ relation: 'পুত্র', nameBn: 'শফিক', age: '25', maritalStatus: 'অবিবাহিত' }], { age: 30 });
  assert.ok(ageIssues.some(w => w.includes('১২ বছরের কম')), 'validateFamilyConsistency must flag <12yr parent-child gap');

  // 3. Parity checks on extension, popup, server, web app, and clone app
  const extSrc = readRepoFile('extension/content.js');
  for (const sym of ['fc-modal-btn-burst', 'applyLearnedOcrCorrections', 'validateFamilyConsistency', 'FC_S4_ADDR_CACHE_KEY']) {
    assert.ok(extSrc.includes(sym), `extension/content.js missing ${sym}`);
  }
  assert.match(readRepoFile('extension/popup.js'), /elDefaultKeySlot\.value\s*:\s*['"]deepseek['"]/);
  assert.match(readRepoFile('server/server.js'), /DEFAULT_MAIN_MODEL\s*=\s*['"]deepseek-flash['"]/);
  assert.match(readRepoFile('app.js'), /temperature:\s*0/);
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.ok(cloneSrc.includes('fc_clone_doc_hashes_v1') && cloneSrc.includes('playCloneFeedbackTone') && cloneSrc.includes('&lite=1'));
});

test('Deep Line-by-Line Audit Regression Suite: Hang/Scroll, Dropdown Lock, Post-Submit Cleanup, Extension MAIN Bridge & Backend Parity', () => {
  // 1. Bookmarklet: hang/scroll guards, Step 4 lock & no double-toggle, Step 8 .col fix, post-submit cache cleanup, Smart Backup throttle
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /function resetPortalSessionCaches\(/, 'bookmarklet must define resetPortalSessionCaches()');
  assert.match(bmSrc, /function closeVuetifyMenuSafely\(/, 'bookmarklet must close Vuetify menus safely without blind Escape');
  assert.match(bmSrc, /let isHandlingSection4 = false;/, 'bookmarklet must serialize handleSection4Address');
  assert.match(bmSrc, /setS4CheckboxState\(curEls\.permSameCheckbox, false\)/, 'bookmarklet toggle-perm-same OFF must use setS4CheckboxState without double-toggle');
  assert.match(bmSrc, /if \(isRunningPortalAutomations \|\| isBmUiModalVisible\(\) \|\| document\.hidden\) return;/, 'bookmarklet MutationObserver must skip self-triggered/modal/hidden runs');
  assert.match(bmSrc, /if \(backupKeyId && !smartBackupThrottleTimer\)/, 'bookmarklet Smart Backup must use non-starving throttle');
  assert.ok(!bmSrc.includes('backdrop-filter: blur'), 'bookmarklet CSS must avoid expensive backdrop-filter blur during scroll');
  assert.match(bmSrc, /if \(s11Toolbar && typeof s11Toolbar\.contains === 'function' && s11Toolbar\.contains\(cb\)\) return false;/, 'bookmarklet Step 11 must exclude own toolbar checkbox');

  // 2. Chrome Extension: MAIN-world bridge wired in manifest & content.js, isTrusted click guard, resetActiveSurveyState, local API keys
  const extManifest = JSON.parse(readRepoFile('extension/manifest.json'));
  const hasMainBridge = Array.isArray(extManifest.content_scripts)
    && extManifest.content_scripts.some((cs) => cs.world === 'MAIN' && Array.isArray(cs.js) && cs.js.includes('main_bridge.js'));
  assert.ok(hasMainBridge, 'extension/manifest.json must register main_bridge.js in world: "MAIN"');

  const extSrc = readRepoFile('extension/content.js');
  assert.match(extSrc, /function tryBridgeVuetifySelect\(/, 'extension/content.js must use MAIN-world Vuetify select bridge');
  assert.match(extSrc, /function tryBridgeVueEmit\(/, 'extension/content.js must use MAIN-world Vue emit bridge');
  assert.match(extSrc, /function withVuetifyMenuLock\(/, 'extension/content.js must serialize Vuetify menu operations');
  assert.match(extSrc, /function resetActiveSurveyState\(/, 'extension/content.js must reset state after submit/new survey');
  assert.match(extSrc, /if \(!e\.isTrusted\) return;/, 'extension/content.js document click listener must ignore synthetic automation clicks');
  assert.match(extSrc, /chrome\.storage\.local\.get\(\['geminiApiKey', 'deepseekApiKey'\]/, 'extension/content.js must read API keys from chrome.storage.local');
  assert.match(extSrc, /chrome\.storage\.onChanged\.addListener/, 'extension/content.js must live-sync storage changes across tabs');
  assert.ok(!extSrc.includes("setModalTarget('member'"), 'extension/content.js must not call undefined setModalTarget()');
  assert.ok(!extSrc.includes('c11.box'), 'extension/content.js restore must use c11.checkbox, not c11.box');

  // 3. Clone App: unknown doc_type rejection, member count includes applicant + dependents, GPS cleanup
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneSrc, /d\.doc_type === 'unknown'/, 'clone app must reject unknown doc_type OCR responses');
  assert.match(cloneSrc, /const expectedMembers = 1 \+ members\.length;/, 'clone app supervisor check must count applicant (1) + dependents');
  assert.match(cloneSrc, /let activeGpsWatchId = null;/, 'clone app must track and clear active GPS watcher');
  assert.match(cloneSrc, /let isHydratingForm = false;/, 'clone app must guard draft autosave during form hydration');

  // 4. Main Web App: Team Observer room input guard + &lite=1
  const webAppSrc = readRepoFile('app.js');
  assert.match(webAppSrc, /elRoomCode\?\.value/, 'app.js must safely read elRoomCode?.value');
  assert.match(webAppSrc, /(?:&lite=1|lite:\s*'1')/, 'app.js Team Observer must use lite=1');

  // 5. Backend parity (cloudflare/worker.js & server/server.js): ?doc= lookup, 413 payload_json guard, unknown schema enum, persistent Room Chat
  for (const rel of ['cloudflare/worker.js', 'server/server.js']) {
    const bSrc = readRepoFile(rel);
    assert.match(bSrc, /'unknown'/, `${rel} OCR schema/guards must support 'unknown' doc_type`);
    assert.match(bSrc, /cleared_at_ms/, `${rel} Room Chat must track cleared_at_ms filtering`);
    assert.match(bSrc, /status(?:\s*:\s*|\()413/, `${rel} must return HTTP 413 instead of slicing payload_json`);
    assert.match(bSrc, /expectedUpdatedAtMs/, `${rel} claim/submit actions must enforce optimistic concurrency via expectedUpdatedAtMs`);
    assert.ok(!/collector_name[\s\S]{0,80}'সজীব'/.test(bSrc), `${rel} must not hardcode collector_name fallback to সজীব`);
  }
});

test('Shared Reactive Household DAG, 10-Edge Kinship Graph, BDRIS Validation, D1-D17 Fixes & 10 Household Stress Scenarios', () => {
  const dagSrc = readRepoFile('shared/household_dag.js');
  const dagSandbox = createSandbox({ window: {}, module: { exports: {} } });
  vm.runInContext(dagSrc, dagSandbox, { filename: 'shared/household_dag.js' });
  const dag = dagSandbox.window.FC_HOUSEHOLD_DAG;
  assert.ok(dag && dag.VERSION === '2.0.0', 'shared/household_dag.js must export FC_HOUSEHOLD_DAG v2.0.0');

  // 1. BDRIS 17-digit DOB + RMO validation
  const okBrc = dag.validateBdrisAgainstDob('20150412101234567', '12/04/2015');
  assert.equal(okBrc.valid, true);
  assert.equal(okBrc.rmoCode, '1');
  assert.equal(okBrc.inferredResidenceLocation, 'ইউনিয়ন/পল্লী এলাকায়');
  const badBrc = dag.validateBdrisAgainstDob('20120412101234567', '12/04/2015');
  assert.equal(badBrc.valid, false, 'Mismatched BDRIS birth year vs DOB must be rejected');

  // 2. 10-Edge Deterministic Kinship Graph (Joint Family Scenario #3)
  const appHead = {
    nameBn: 'মোছাঃ আমেনা বেগম',
    nameEn: 'MST. AMENA BEGUM',
    gender: 'নারী',
    maritalStatus: 'বিবাহিত',
    dob: '10/03/1980',
    fatherBn: 'মোঃ কাদের শেখ',
    motherBn: 'মোছাঃ সখিনা বেগম',
    spouseBn: 'মোঃ জসিম উদ্দিন'
  };
  const husband = { nameBn: 'মোঃ জসিম উদ্দিন', gender: 'পুরুষ', dob: '01/01/1975', fatherBn: 'মোঃ রহিম উদ্দিন', motherBn: 'মোছাঃ সালেহা খাতুন', relation: 'স্বামী' };
  const son = { nameBn: 'মোঃ রাকিব হাসান', gender: 'পুরুষ', dob: '15/06/2000', fatherBn: 'মোঃ জসিম উদ্দিন', motherBn: 'মোছাঃ আমেনা বেগম', relation: 'পুত্র' };
  const dil = { nameBn: 'মোছাঃ তানিয়া আক্তার', gender: 'নারী', dob: '05/08/2003', spouseBn: 'মোঃ রাকিব হাসান' };
  const grandson = { nameBn: 'আরিফ হাসান', gender: 'পুরুষ', dob: '10/02/2023', fatherBn: 'মোঃ রাকিব হাসান', motherBn: 'মোছাঃ তানিয়া আক্তার' };
  const mil = { nameBn: 'মোছাঃ সালেহা খাতুন', gender: 'নারী', dob: '01/01/1952' };
  const brother = { nameBn: 'মোঃ সাইফুল শেখ', gender: 'পুরুষ', dob: '02/05/1984', fatherBn: 'মোঃ কাদের শেখ', motherBn: 'মোছাঃ সখিনা বেগম' };

  assert.equal(dag.inferKinshipRelationGraph(dil, appHead, [husband, son]), 'ছেলের বউ', 'Spouse == Son -> ছেলের বউ');
  assert.equal(dag.inferKinshipRelationGraph(grandson, appHead, [husband, son, { ...dil, relation: 'ছেলের বউ' }]), 'নাতি', 'Father == Son -> নাতি');
  assert.equal(dag.inferKinshipRelationGraph(mil, appHead, [husband, son]), 'শ্বাশুড়ি', 'Name == Husband Mother -> শ্বাশুড়ি');
  assert.equal(dag.inferKinshipRelationGraph(brother, appHead, [husband, son]), 'ভাই', 'Shared parents -> ভাই');

  // 3. Scenario #1: Widowed mother + 2 school kids + widow allowance -> locks ownership=নিজ & spouse_education=স্বামী নেই
  const widowProj = dag.deriveHouseholdProjections({
    step1: { docType: 'nid', docNumber: '5551234567', dob: '10/05/1988', gender: 'নারী' },
    step2: { nameBn: 'মোছাঃ রহিমা খাতুন', maritalStatus: 'বিধবা', mobile: '01712345678' },
    step6: { ownership: 'স্বামী' },
    selfMember: { safetyNet: 'হ্যাঁ', govCardType: 'বিধবা ভাতা', socialTraining: 'হ্যাঁ' },
    members: [
      { nameBn: 'রিফাত', relation: 'পুত্র', gender: 'পুরুষ', dob: '01/01/2013', isStudent: 'হ্যাঁ', occupation: 'ছাত্র/ছাত্রী' },
      { nameBn: 'মীম', relation: 'কন্যা', gender: 'নারী', dob: '01/01/2017', isStudent: 'হ্যাঁ', occupation: 'ছাত্র/ছাত্রী' }
    ]
  });
  assert.equal(widowProj.step5.totalMembers, 3);
  assert.equal(widowProj.step5.maleCount, 1);
  assert.equal(widowProj.step5.femaleCount, 2);
  assert.equal(widowProj.step5.socialTraining, 'হ্যাঁ');
  assert.equal(widowProj.step6.ownership, 'নিজ', 'Widow ownership must never stay স্বামী');
  assert.equal(widowProj.step8_eligibility.spouse_education, 'স্বামী নেই/ প্রযোজ্য নয়');
  assert.equal(widowProj.step8_eligibility.children_count, '২');
  assert.equal(widowProj.step8_eligibility.safety_net, 'হ্যাঁ');
  assert.ok(widowProj.step8_eligibility.assets_owned.includes('মোবাইল ফোন'), 'Valid mobile must auto-check মোবাইল ফোন asset');

  // 4. Scenario #2 & #4: Abroad Husband skipped in favor of in-country Adult Son; auto-copied mobile never blocks Nominee derivation (Fix D13)
  const abroadNom = dag.selectBestNominee({
    step1: { docNumber: '7771112223', gender: 'নারী' },
    step2: { nameBn: 'মোছাঃ ফাতেমা', maritalStatus: 'বিবাহিত', mobile: '01711223344' },
    step7_nominee: { nameBn: '', docNumber: '', mobile: '01711223344' },
    members: [
      { nameBn: 'মোঃ কামাল', relation: 'স্বামী', docNum: '4441112223', dob: '01/01/1984', livingAbroad: 'হ্যাঁ' },
      { nameBn: 'মোঃ তানভীর', relation: 'পুত্র', docNum: '8881112223', dob: '01/01/2004', livingAbroad: 'না' }
    ]
  });
  assert.equal(abroadNom.nameBn, 'মোঃ তানভীর', 'Nominee must skip abroad husband & auto-copied mobile to pick in-country adult son');
  assert.equal(abroadNom.docNumber, '8881112223');

  // 5. Scenario #6: Rented house gets 400 BDT housing allocation & exact 2500 BDT sum (Fix D15)
  const rentPlan = dag.computeWeighted2500Plan({ totalMembers: 4, studentCount: 1, landOwnership: 'ভাড়া', isAgriLabor: false });
  assert.equal(rentPlan.housing, 400);
  assert.equal(rentPlan.total, 2500);

  // 6. Scenario #7: Hindu/Sanatan religion inference prevents silent 'ইসলাম' leakage (Fix D16)
  const hinduRel = dag.inferReligionFromNames({ name_bn: 'শ্রীমতী রানী দাস', father_name_bn: 'শ্রী সুবল দাস' });
  assert.equal(hinduRel.religion, 'হিন্দু');
  assert.equal(hinduRel.confidence, 'high');
  assert.deepEqual(Array.from(dag.expandOptionAliases('religion', 'হিন্দু')), ['হিন্দু', 'সনাতন']);

  // 7. Scenario #10: Data Consistency & Anti-Rejection Rules (DQ eligibility checks removed per supervisor spec)
  const badGate = dag.validateHouseholdGate({
    step1: { docType: 'nid', docNumber: '5551234567', gender: 'পুরুষ' },
    step2: { nameBn: 'শ্রীমতী রানী দাস', religion: 'হিন্দু', maritalStatus: 'বিধবা' },
    step5: { maleCount: 1, femaleCount: 1, transCount: 0, abroadMale: 1 },
    step6: { ownership: 'স্বামী' },
    step7_nominee: { docNumber: '5551234567' },
    step8_eligibility: {
      total_land: '১.০১ একর বা তদূর্ধ্ব',
      cooking_fuel: 'এলপিজি গ্যাস',
      lpg_usage: '০ কেজি',
      roof_material: 'পাকা/ছাদ',
      wall_material: 'মাটি/বাঁশ/বেড়া',
      foreign_remittance: 'না',
      assets_owned: ['গাড়ী']
    },
    step10_money: { food: 1000, health: 500, income: 500 },
    members: [
      { nameBn: 'সুবল দাস', relation: 'পুত্র', religion: 'ইসলাম', occupation: 'বেসরকারি চাকরি', govtJob: 'হ্যাঁ', safetyNet: 'হ্যাঁ', govCardType: '' },
      { nameBn: 'রীতা দাস', relation: 'ছেলের বউ', religion: 'হিন্দু', age: 16, maritalStatus: 'অবিবাহিত', isStudent: 'হ্যাঁ', education: 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি' }
    ]
  });
  assert.equal(badGate.ok, false);
  assert.equal(badGate.disqualifiers.length, 0, 'Card-eligibility DQ checks removed from supervisor gate');
  assert.ok(badGate.blockers.some((b) => b.id === 'SUP-GENDER-FEMALE'), 'Flags male primary applicant');
  assert.ok(badGate.blockers.some((b) => b.id === 'SUP-RELIGION-LOCK'), 'Flags mixed religion in Hindu family');
  assert.ok(badGate.blockers.some((b) => b.id === 'SUP-DAUGHTER-IN-LAW'), 'Flags unmarried daughter-in-law');
  assert.ok(badGate.blockers.some((b) => b.id === 'SUP-GOVT-JOB-GUARD'), 'Flags private job with govtJob=হ্যাঁ');
  assert.ok(badGate.blockers.some((b) => b.id === 'SUP-STUDENT-CHILD'), 'Flags illiterate member with isStudent=হ্যাঁ');
  assert.ok(badGate.blockers.some((b) => b.id === 'BLK-4'), 'Flags != 2500 BDT sum');
  assert.ok(badGate.blockers.some((b) => b.id === 'BLK-5'), 'Flags self-nomination');
  assert.ok(badGate.blockers.some((b) => b.id === 'BLK-6'), 'Flags safetyNet=হ্যাঁ with empty govCardType');
  assert.ok(badGate.pmtWarnings.some((w) => w.id === 'PMT-1'), 'Flags LPG fuel with 0 kg');
  assert.ok(badGate.pmtWarnings.some((w) => w.id === 'PMT-2'), 'Flags concrete roof on mud wall');
  assert.ok(badGate.pmtWarnings.some((w) => w.id === 'PMT-5'), 'Flags abroad > 0 with remittance=না');

  const childMarriageGate = dag.validateHouseholdGate({
    step1: { docType: 'nid', docNumber: '5551234567', gender: 'নারী' },
    step2: { nameBn: 'আয়েশা বেগম', religion: 'ইসলাম', maritalStatus: 'বিবাহিত' },
    step10_money: { food: 1200, health: 500, income: 800 },
    members: [{ nameBn: 'ফাতেমা খাতুন', relation: 'ছেলের বউ', religion: 'ইসলাম', age: 15, maritalStatus: 'বিবাহিত' }]
  });
  assert.ok(childMarriageGate.pmtWarnings.some((w) => w.id === 'SUP-CHILD-MARRIAGE'), 'Flags <18 married for confirmation instead of rejecting');

  // 8. Codebase wiring verification across Clone App, Bookmarklet & Chrome Extension (D1-D17 + full parity)
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(cloneHtml, /<select id="s8LpgKg">/);
  assert.match(cloneHtml, /<select id="s8Diesel">/);
  assert.ok(!cloneHtml.includes('id="oaPmtGateSection"'), 'Supervisor gate must live on Bookmarklet, not Clone Site');
  assert.match(cloneHtml, /household_dag\.js/);

  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneJs, /data-self-field="occupation"/);
  assert.match(cloneJs, /data-m-field="occupation"/);
  assert.doesNotMatch(cloneJs, /\/api\/supervisor-review/, 'Clone App must not call AI supervisor');

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /FC_HOUSEHOLD_DAG_START/);
  assert.match(bmSrc, /preloadedForNom/);
  assert.match(bmSrc, /1 \+ p\.step9_members\.length/);
  assert.match(bmSrc, /govt_job:\s*m\.govtJob/);
  assert.match(bmSrc, /social_training:\s*m\.socialTraining/);
  assert.match(bmSrc, /function capturePortalVuetifyOptionCatalog\(/);

  const extSrc = readRepoFile('extension/content.js');
  const extManifest = JSON.parse(readRepoFile('extension/manifest.json'));
  assert.ok(extManifest.content_scripts.some((cs) => Array.isArray(cs.js) && cs.js.includes('household_dag.js')), 'Extension manifest must load household_dag.js');
  assert.match(extSrc, /async function handleSectionNominee\(/, 'Extension must have Step 7 Nominee handler');
  assert.match(extSrc, /async function handleSection10EntryUser\(/, 'Extension must have Step 11 Entry User handler');
  assert.match(extSrc, /key:\s*'children_count'/, 'Extension Step 8 must include children_count');
  assert.match(extSrc, /key:\s*'head_age_band'/, 'Extension Step 8 must include head_age_band');
  assert.match(extSrc, /key:\s*'spouse_education'/, 'Extension Step 8 must include spouse_education');
  assert.match(extSrc, /key:\s*'safety_net'/, 'Extension Step 8 must include safety_net');
  assert.match(extSrc, /function captureExtPortalOptionCatalog\(/, 'Extension must support MAIN-world option catalog discovery');
});

// ============================================================================
// Wave 1-3 Audit Regression Suite: Data Sync, Room Messaging, Queue, Map & Backup
// ============================================================================

test('Wave 1-3 Sync, Room, Queue, Map & Smart Backup invariants across all surfaces', async () => {
  // 1. Worker R2 payload/budget guards & UTF-8 helpers
  const workerRulesCheckSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerRulesCheckSrc, /strippedBytes\s*<=\s*430000/, 'survey_applications payload_json UTF-8 byte cap enforced');
  assert.match(workerRulesCheckSrc, /PER_FIELD_CAP_BYTES/, 'Worker enforces per-field media caps');
  assert.match(workerRulesCheckSrc, /MEDIA_BUDGET_BYTES\s*=\s*900000/, 'Worker enforces total 900KB media budget');

  // 2. app.js: isValidLatLng rejects null/empty strings & no fake Rajbari fallback in saveHouseSurveyRecord
  const appSrc = readRepoFile('app.js');
  const latLngCode = extractDeclCode(appSrc, ['isValidLatLng'], 'script');
  const llCtx = createSandbox();
  vm.runInContext(latLngCode, llCtx, { filename: 'app.js' });
  assert.equal(llCtx.isValidLatLng(null, 89.64), false, 'null lat must be rejected');
  assert.equal(llCtx.isValidLatLng('', 89.64), false, 'empty string lat must be rejected');
  assert.equal(llCtx.isValidLatLng(23.75, null), false, 'null lng must be rejected');
  assert.equal(llCtx.isValidLatLng(0, 0), false, '0,0 Null Island must be rejected');
  assert.equal(llCtx.isValidLatLng(23.757, 89.644), true, 'valid coordinates accepted');
  assert.ok(appSrc.indexOf('const MY_CLIENT_ID') < appSrc.indexOf("window.addEventListener('error'"), 'MY_CLIENT_ID declared before error listener (no TDZ)');
  assert.match(appSrc, /function mergeCloneApplicationsIntoMap\(/, 'Main App merges Clone App GPS applications into Survey Map');

  // 3. Worker: stripMediaForLite strips step9_members & room POST uses authoritative server ts + serverTime
  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerSrc, /'application_queued'/, 'Worker allows application_queued room signal');
  assert.match(workerSrc, /'step9_members',\s*'step8_members',\s*'members'/, 'Worker stripMediaForLite strips step9_members, step8_members & members');
  assert.match(workerSrc, /serverTime:\s*nowMs/, 'Worker returns authoritative serverTime');
  assert.match(workerSrc, /houses\/docs\/\$\{houseDocId\}\.json/, 'Worker mirrors Clone App GPS to R2 houses store');

  // 4. Node server.js: Socket.IO room leave, UTF-8 helpers, blocked collector guard, surveyed_houses GPS mirror
  const srvSrc = readRepoFile('server/server.js');
  assert.match(srvSrc, /socket\.leave\(prevRoom\)/, 'Node Socket.IO leaves previous room on join-room');
  assert.match(srvSrc, /roomClearedAtStore/, 'Node tracks authoritative room cleared_at_ms');
  assert.match(srvSrc, /FC_ADMIN_TOKEN/, 'Node protects /api/collectors mutations when configured');

  // 5. Clone App: collectFormPayload fix, safe QR URL (no raw API keys to 3rd party), IndexedDB outbox, apiFetchJson 404 fix
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.ok(!cloneSrc.includes('buildApplicationPayload('), 'Clone App must not call undefined buildApplicationPayload');
  assert.match(cloneSrc, /safeQrLink/, 'Clone App strips raw API keys before calling external QR generator');
  assert.match(cloneSrc, /saveOutboxItemIdb/, 'Clone App stores offline application outbox in IndexedDB');
  assert.match(cloneSrc, /i === urls\.length - 1/, 'Clone App apiFetchJson retries mirror on 404');

  // 6. Bookmarklet: pending submitted retry queue, silent machine events, rollover order, direct-submit navigation fix
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /fc_bm_pending_submitted_apps_v1/, 'Bookmarklet queues failed submitted marks for retry');
  assert.match(bmSrc, /SILENT_ROOM_MSG_TYPES/, 'Bookmarklet silences machine room events in chat feed');
  assert.match(bmSrc, /beaconPendingPortalTimers/, 'Bookmarklet uses sendBeacon on pagehide for timer flush');

  // 7. Chrome Extension: popup saves before permissions.request, background 6s timeout, content.js Top Queue Bar parity
  const popSrc = readRepoFile('extension/popup.js');
  assert.ok(popSrc.indexOf('chrome.storage.local.set') < popSrc.indexOf('chrome.permissions.request'), 'Extension popup queues storage save before chrome.permissions.request');
  const bgSrc = readRepoFile('extension/background.js');
  assert.match(bgSrc, /ctrl\.abort\(\),\s*6000/, 'Extension background error logger enforces 6s timeout');
  const extSrc2 = readRepoFile('extension/content.js');
  assert.match(extSrc2, /fc-ext-top-queue-bar/, 'Extension has Top Queue Bar parity');
  assert.match(extSrc2, /async function selectAndClaimExtApplication\(/, 'Extension can claim & lock queue applications');
  assert.match(extSrc2, /async function completeExtActiveLockedApp\(/, 'Extension completes & clears locked applications on submit');
  assert.match(extSrc2, /'fc-ext-house-modal'/, 'Extension isExtModalVisible includes fc-ext-house-modal');
});

test('Wave 1-3 UI/UX Redesign invariants (Clone Site, Bookmarklet Installer, Main Web App, Bookmarklet Live UI)', () => {
  // 1. Wave 1A — Clone Site: unified OCR camera modal, checkbox CSS fix, visible PMT gate, aligned step pills
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');

  const camBoxMatch = cloneHtml.match(/<div[^>]*id="oaCamBox"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/);
  assert.ok(camBoxMatch, 'Clone Site must have #oaCamBox modal');
  assert.ok(camBoxMatch[0].includes('id="btnSnapCam"'), 'Clone Site #btnSnapCam must live inside #oaCamBox thumb footer');
  assert.ok(!cloneHtml.includes('id="oaStep9CamActionBar"'), 'Clone Site must remove mispositioned duplicate #oaStep9CamActionBar');
  assert.match(cloneCss, /\.oa-field\s+input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\)/, 'Clone Site CSS must not stretch checkboxes to 100% width');
  assert.ok(!cloneHtml.includes('id="oaPmtGateSection"'), 'Clone Site must not render AI supervisor gate section');
  assert.ok(!cloneHtml.includes('id="oaPmtGateBox"'), 'Clone Site must not render #oaPmtGateBox');
  const mobIdx = cloneHtml.indexOf('id="s2Mobile"');
  const mfsIdx = cloneHtml.indexOf('id="s5Mfs"');
  const step5Idx = cloneHtml.indexOf('data-step="5"');
  assert.ok(mobIdx > 0 && mfsIdx > mobIdx && mfsIdx < step5Idx, 'Clone Site MFS selector (#s5Mfs) must appear right after Applicant Mobile (#s2Mobile) in Step 2');
  const pillOrder = [...cloneHtml.matchAll(/class="oa-step-pill(?:\s+active)?"\s+data-jump-step="(\d+)"/g)].map(m => m[1]);
  assert.deepEqual(pillOrder, ['1', '2', '9', '3', '4', '5', '8'], 'Clone Site visible step pills must match actual DOM step order');
  assert.match(cloneJs, /oa-cam-open/, 'Clone Site JS must toggle body.oa-cam-open scroll lock');

  // 2. Wave 1B — Bookmarklet Installer: dedicated style.css, intact textarea code, no 180-char truncation, click guard on drag link
  const instHtml = readRepoFile('bookmarklet/index.html');
  const instCss = readRepoFile('bookmarklet/style.css');
  assert.match(instHtml, /href="\/bookmarklet\/style\.css/, 'Installer must link external /bookmarklet/style.css');
  assert.match(instCss, /\.mode-tabs\s*\{/, 'Installer style.css must style .mode-tabs');
  assert.match(instHtml, /href="\/favicon\.svg"/, 'Installer must link /favicon.svg');
  assert.match(instHtml, /<textarea[^>]*id="codePreview"/, 'Installer #codePreview must be a readonly textarea');
  assert.ok(!instHtml.includes('substring(0, 180)'), 'Installer must NOT truncate #codePreview to 180 chars');
  assert.match(instHtml, /dragLink\.addEventListener\('click'[\s\S]{0,160}preventDefault\(\)/, 'Installer drag link must prevent self-injection on click');
  assert.match(instHtml, /role="tablist"/, 'Installer must use proper ARIA tabs');
  assert.match(cloneCss, /\.oa-photo-placeholder--sig\s*\{/, 'Clone Site style.css must define .oa-photo-placeholder--sig');

  // 3. Wave 2 — Main Web App: scalable viewport, scanner first, capture above options, modal dialog & scroll lock, guarded map pin mode
  const mainHtml = readRepoFile('index.html');
  const mainCss = readRepoFile('style.css');
  assert.match(mainCss, /\.fc-popup-edit-btn\s*\{/, 'Main Web App style.css must define .fc-popup-edit-btn');
  const mainJs = readRepoFile('app.js');

  assert.ok(!/user-scalable=no|maximum-scale=1/.test(mainHtml), 'Main Web App viewport must allow pinch-to-zoom');
  assert.ok(!/<section[^>]*id="surveyTimerBar"[^>]*aria-live="polite"/.test(mainHtml), 'Main Web App #surveyTimerBar must not spam aria-live every second');
  assert.ok(mainHtml.indexOf('class="card scanner-card"') < mainHtml.indexOf('class="card pair-card"'), 'Main Web App must place scanner-card above pair-card');
  assert.ok(mainHtml.indexOf('id="btnCapture"') < mainHtml.indexOf('class="options-bar"'), 'Main Web App #btnCapture must precede .options-bar');
  assert.ok(!mainHtml.includes('class="check-box-custom"'), 'Main Web App #quickHouseModal must remove dead check-box-custom spans');
  assert.match(mainHtml, /id="quickHouseModal"[^>]*role="dialog"/, 'Main Web App #quickHouseModal must have role="dialog"');
  assert.match(mainCss, /\.map-toast\s*\{[\s\S]*?z-index:\s*10050/, 'Main Web App .map-toast must sit above .fc-modal-overlay (9999)');
  assert.match(mainJs, /function clearChatUnreadBadge\(/, 'Main Web App must define clearChatUnreadBadge()');
  assert.match(mainJs, /let isMapPinMode\s*=\s*false/, 'Main Web App must guard map clicks behind isMapPinMode');
  assert.match(mainJs, /function closeQuickHouseModal\(/, 'Main Web App must centralize modal close & scroll unlock');

  // 4. Wave 3 — Bookmarklet Live Portal UI: persisted dock collapse, sane z-index, Escape close, native select arrows
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.ok(!bmSrc.includes("localStorage.removeItem('fc_dock_collapsed')"), 'Bookmarklet must NOT wipe fc_dock_collapsed on boot');
  assert.match(bmSrc, /#fc-bm-dock\s*\{[\s\S]*?z-index:\s*190;/, 'Bookmarklet non-modal dock must sit at z-index 190 below Vuetify/Swal dialogs');
  assert.match(bmSrc, /\.fc-bm-overlay\s*\{[\s\S]*?z-index:\s*10050;/, 'Bookmarklet modals must sit at z-index 10050');
  assert.match(bmSrc, /\.fc-bm-toast\s*\{[\s\S]*?z-index:\s*2147483647;[\s\S]*?pointer-events:\s*none;/, 'Bookmarklet toast must sit above all modals at 2147483647 with pointer-events: none');
  assert.match(bmSrc, /appearance:\s*auto\s*!important/, 'Bookmarklet must restore native <select> arrows against Vuetify reset');
  assert.match(bmSrc, /'fc-bm-house-modal'/, 'Bookmarklet isBmUiModalVisible must include fc-bm-house-modal');
  assert.match(bmSrc, /'fc-bm-nidref-lightbox'/, 'Bookmarklet isBmUiModalVisible must include fc-bm-nidref-lightbox');
  assert.match(bmSrc, /if\s*\(e\.key\s*!==\s*'Escape'\)\s*return;/, 'Bookmarklet must have a global Escape key handler for modals');
});

test('Live Portal Bugfix Regression: keyboard-datepicker Vue/VeeValidate DOB sync, scroll lock removal & interaction lag guards', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Scroll lock bug: body.fc-bm-modal-open must NEVER freeze host body overflow
  assert.ok(!/body\.fc-bm-modal-open\s*\{[^}]*overflow:\s*hidden/i.test(bmSrc), 'Bookmarklet CSS must NOT lock host body overflow on fc-bm-modal-open');
  assert.match(bmSrc, /document\.body\.classList\.remove\('fc-bm-modal-open'\)/, 'syncBmModalBodyLock must always clear fc-bm-modal-open');
  assert.match(bmSrc, /document\.documentElement\.classList\.remove\('overflow-y-hidden'\)/, 'syncBmModalBodyLock must self-heal stray Vuetify html.overflow-y-hidden');

  // 2. Lag & smoothness guards: passive interaction pause, O(1) MutationObserver attribute gate, zero-reflow panel check, idle summary badge
  assert.match(bmSrc, /function isUserActivelyInteracting\(/, 'Bookmarklet must guard background automations during scroll/typing/open dropdowns');
  assert.match(bmSrc, /menuable__content__active/, 'isUserActivelyInteracting must yield while any Vuetify dropdown menu is open');
  assert.match(bmSrc, /window\.addEventListener\('scroll',[\s\S]{0,80}passive:\s*true/, 'Bookmarklet must use passive scroll listener');
  assert.match(bmSrc, /if \(m\.type === 'attributes'\)\s*\{\s*return Boolean\(\s*t\.hasAttribute\('data-family-card-tab'\)/, 'MutationObserver must filter attribute mutations in O(1) to panel/dialog visibility switches');
  assert.match(bmSrc, /if \(isPanelVis\('7'\)\) await handleSection10EntryUser\(\)/, 'runPortalAutomations must gate handleSection10EntryUser on tab 7 visibility');
  assert.match(bmSrc, /if \(isPanelVis\('11'\)\) handleSection11Consent\(\)/, 'runPortalAutomations must gate handleSection11Consent on tab 11 visibility');
  assert.match(bmSrc, /now - lastSummaryUpdateAt < 12000/, 'updateSummaryBadge passive refresh must throttle to >=12s');
  assert.match(bmSrc, /requestIdleCallback/, 'updateSummaryBadge passive refresh must defer to idle time');

  // 3. DOB keyboard-datepicker: functional VM execution test matching fc.bhata.gov.bd markup
  const dobCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'isValidCalendarDate',
    'standardizeDate',
    'parseDatePartsForPortal',
    'syncVueValidationProviders',
    'findDatepickerVueInstance',
    'isVueDatepickerModelInSync',
    'syncVueDatepickerValue',
    'isElementVisible',
    'setReactiveValue'
  ]);
  const helperFns = createSandbox({
    window: { HTMLInputElement: { prototype: {} }, HTMLTextAreaElement: { prototype: {} } },
    document: { activeElement: null, body: {}, querySelector: () => null },
    Event: class MockEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    InputEvent: class MockInputEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    KeyboardEvent: class MockKeyboardEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    FocusEvent: class MockFocusEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    setTimeout: () => 1,
    clearTimeout: () => {}
  });
  vm.runInContext(dobCode, helperFns);

  const emittedDp = [];
  const emittedTf = [];
  const providerCalls = [];
  const firedEvents = [];

  const providerVm = {
    errors: ['জন্ম তারিখ আবশ্যক'],
    syncValue(v) { providerCalls.push(['syncValue', v]); },
    setFlags(f) { providerCalls.push(['setFlags', f]); },
    validate(v) { providerCalls.push(['validate', v]); this.errors = []; return Promise.resolve({ valid: true }); }
  };
  const dpVm = {
    $parent: providerVm,
    value: '',
    displayDate: '',
    date: '',
    menu: true,
    $children: [{ isActive: true }],
    $emit(evt, val) {
      emittedDp.push([evt, val]);
      if (evt === 'input') {
        this.value = val;
        outerSpan._attrs.value = val;
      }
    }
  };
  const tfVm = {
    $parent: dpVm,
    lazyValue: '',
    internalValue: '',
    $emit(evt, val) { emittedTf.push([evt, val]); }
  };
  const outerSpan = {
    _attrs: { value: '' },
    getAttribute(k) { return this._attrs[k]; },
    __vue__: providerVm,
    parentElement: null
  };
  const dpWrap = {
    classList: { contains: (c) => c === 'keyboard-datepicker' },
    parentElement: outerSpan,
    __vue__: dpVm
  };
  const vInputEl = {
    classList: { contains: (c) => c === 'v-input' || c === 'error--text' },
    parentElement: dpWrap,
    style: {},
    dataset: {},
    __vue__: tfVm
  };
  const dobInput = {
    tagName: 'INPUT',
    value: '',
    disabled: false,
    readOnly: false,
    isConnected: true,
    placeholder: 'DD/MM/YYYY',
    dataset: {},
    style: {},
    getAttribute: (k) => (k === 'aria-haspopup' ? 'true' : null),
    closest(sel) {
      if (sel === '.keyboard-datepicker') return dpWrap;
      if (sel === '.v-input') return vInputEl;
      return null;
    },
    dispatchEvent(ev) { firedEvents.push(ev.type); },
    focus() {},
    blur() {}
  };

  // Pass ISO date (e.g. from member card or preloaded data)
  const ok1 = helperFns.setReactiveValue(dobInput, '1937-02-03');
  assert.equal(ok1, true, 'setReactiveValue must return true for keyboard-datepicker DOB');
  assert.equal(dobInput.value, '03/02/1937', 'input display value must be formatted as DD/MM/YYYY');
  assert.ok(firedEvents.includes('input') && firedEvents.includes('change') && firedEvents.includes('blur'), 'must dispatch input, change, and blur events');
  assert.ok(emittedTf.some(([e, v]) => e === 'input' && v === '03/02/1937'), 'inner VTextField must receive DD/MM/YYYY');
  assert.ok(emittedDp.some(([e, v]) => e === 'input' && v === '1937-02-03'), 'keyboard-datepicker must emit ISO YYYY-MM-DD to parent v-model');
  assert.ok(emittedDp.some(([e, v]) => e === 'change' && v === '1937-02-03'), 'keyboard-datepicker must emit change with ISO YYYY-MM-DD');
  assert.equal(dpVm.menu, false, 'keyboard-datepicker menu must stay closed');
  assert.equal(dpVm.$children[0].isActive, false, 'child v-menu must stay closed');
  assert.ok(providerCalls.some(([fn, v]) => fn === 'syncValue' && v === '1937-02-03'), 'VeeValidate ValidationProvider.syncValue must receive ISO date');
  assert.ok(providerCalls.some(([fn, v]) => fn === 'validate' && v === '1937-02-03'), 'VeeValidate ValidationProvider.validate must run with ISO date');
  assert.equal(providerVm.errors.length, 0, 'ValidationProvider errors must clear');

  // If input visually shows DD/MM/YYYY while outer span model value is still empty, re-fill MUST still sync Vue!
  outerSpan._attrs.value = '';
  dpVm.value = '';
  emittedDp.length = 0;
  const ok2 = helperFns.setReactiveValue(dobInput, '03/02/1937');
  assert.equal(ok2, true, 'must re-sync Vue model when input text matches but Vue model is out of sync');
  assert.ok(emittedDp.some(([e, v]) => e === 'input' && v === '1937-02-03'), 'must re-emit ISO date to keyboard-datepicker');
});

test('P0 Fixes: R2 collector_access storage, per-field media caps, IDB draft media & DeepSeek+PDF fallback', async () => {
  // 1. Verify Cloudflare Worker R2 collector_access & per-field media caps + MockR2Bucket ETag CAS
  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerSrc, /collector_access\/\$\{cleanRoom\}\.json/, 'collector_access must live in R2');

  // 2. Worker PDF + aiProvider='deepseek' falls back to Gemini when gKey exists, plus per-field media caps & mediaError propagation
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const r2 = createMockR2Bucket();
  let forceMediaFail = false;
  let geminiCalled = false;
  const origPut = r2.put.bind(r2);
  r2.put = async (key, val, opts) => {
    if (forceMediaFail && String(key).startsWith('apps/media/')) {
      throw new Error('R2 simulated media write error');
    }
    return origPut(key, val, opts);
  };
  const wCtx = createSandbox({
    Response,
    Request,
    Headers,
    AbortController,
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('generativelanguage.googleapis.com')) {
        geminiCalled = true;
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ doc_type: 'nid', nid_number: '1234567890', name_bn: 'মোছাঃ রাহেলা', name_en: 'MST. RAHELA', dob: '01/01/1980', father_name_bn: 'মোঃ করিম', mother_name_bn: 'সালমা বেগম', gender: 'নারী', confidence: 'high' }) }] } }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    }
  });
  vm.runInContext(modBody, wCtx);
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_ADMIN_TOKEN: 'test-admin', FC_MEDIA: r2, ASSETS: { fetch: async () => new Response('ok') } };

  // PDF with aiProvider='deepseek' + gKey must fallback to Gemini
  const pdfOcrRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': 'test-admin' },
    body: JSON.stringify({
      aiProvider: 'deepseek',
      apiKey: 'AIzaDummyGeminiKey',
      deepseekApiKey: 'sk-DummyDsKey',
      mimeType: 'application/pdf',
      image: 'data:application/pdf;base64,JVBERi0xLjQK'
    })
  }), wEnv, { waitUntil() {} });
  const pdfJson = await pdfOcrRes.json();
  assert.equal(pdfOcrRes.status, 200, 'DeepSeek + PDF with Gemini key must fallback to Gemini successfully');
  assert.equal(geminiCalled, true);
  assert.equal(pdfJson.success, true);

  // Collector block persists in R2 collector_access/{room}.json
  const colRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/collectors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': 'test-admin' },
    body: JSON.stringify({ room: 'FC-900', collector: 'BadActor', action: 'block' })
  }), wEnv, { waitUntil() {} });
  assert.equal(colRes.status, 200);
  assert.ok(r2._store.has('collector_access/FC-900.json'), 'blocked_collectors must be stored in R2 collector_access');

  // Oversized signature (>230KB) omitted independently without killing photo; R2 write error surfaced
  const oversizedSig = 'data:image/jpeg;base64,' + 'A'.repeat(240 * 1024);
  const validPhoto = 'data:image/jpeg;base64,' + 'B'.repeat(40 * 1024);
  const appSaveRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      canonical_doc_number: '1234567890',
      doc_type: 'nid',
      dob: '1980-01-01',
      name_bn: 'মোছাঃ রাহেলা',
      mobile_number: '01711111111',
      media: { photoData: validPhoto, signatureData: oversizedSig }
    })
  }), wEnv, { waitUntil() {} });
  const appSaveJson = await appSaveRes.json();
  assert.equal(appSaveJson.success, true);
  assert.equal(appSaveJson.mediaSaved, true, 'valid photo must still save when oversized signature is omitted');
  assert.ok(appSaveJson.omittedMediaFields.includes('signature'));

  forceMediaFail = true;
  const mediaErrRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      canonical_doc_number: '1234567891',
      doc_type: 'nid',
      dob: '1981-02-02',
      name_bn: 'মোছাঃ জরিনা',
      mobile_number: '01722222222',
      media: { photoData: validPhoto }
    })
  }), wEnv, { waitUntil() {} });
  const mediaErrJson = await mediaErrRes.json();
  assert.equal(mediaErrJson.mediaSaved, false);
  assert.match(mediaErrJson.mediaError || '', /R2/);

  // 3. Server & Clone App P0 invariants
  const srvSrc = readRepoFile('server/server.js');
  assert.match(srvSrc, /fc_store\.json/);
  assert.match(srvSrc, /signature_data:\s*230\s*\*\s*1024/);
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneSrc, /async function saveOutboxLocal\(/);
  assert.match(cloneSrc, /await saveOutboxLocal\(body\)/);
  assert.match(cloneSrc, /saveDraftIdb\(/);
  assert.match(cloneSrc, /lastOut\.length <= hardCap/);
});

test('P1 Fixes: Extension keyboard-datepicker ISO sync, interaction cooldown, scroll lock, Bookmarklet mutex & updateTime transitions', async () => {
  const extContent = readRepoFile('extension/content.js');
  const extBridge = readRepoFile('extension/main_bridge.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');

  // 1. Extension parity checks
  assert.match(extBridge, /fc-ext-vue-datepicker-check/);
  assert.match(extBridge, /req\.isDatepicker && req\.displayVal && req\.isoVal/);
  assert.match(extBridge, /syncVueValidationProviders\(/);
  assert.match(extContent, /parseDatePartsForPortal\(/);
  assert.match(extContent, /isVueDatepickerModelInSync\(/);
  assert.match(extContent, /syncExtModalBodyLock\(/);
  assert.match(extContent, /isUserActivelyInteracting\(/);

  // Runtime test on extension MAIN bridge keyboard-datepicker handling
  const dispatchedBridgeEvents = {};
  const bridgeCtx = createSandbox({
    document: { querySelector: () => null },
    window: {
      addEventListener: (name, fn) => { dispatchedBridgeEvents[name] = fn; }
    }
  });
  let providerSyncVal = '';
  let dpEmitted = [];
  const providerVm = { syncValue: (v) => { providerSyncVal = v; }, setFlags: () => {}, validate: () => Promise.resolve({ valid: true }) };
  const outerSpan = { _attrs: { value: '' }, getAttribute: (k) => outerSpan._attrs[k], __vue__: providerVm, parentElement: null };
  const dpVm = {
    $parent: providerVm,
    $options: { _componentTag: 'keyboard-datepicker' },
    $el: { classList: { contains: (c) => c === 'keyboard-datepicker' }, parentElement: outerSpan },
    value: '',
    menu: true,
    $children: [{ isActive: true }],
    $emit: (evt, val) => { dpEmitted.push([evt, val]); if (evt === 'input') { dpVm.value = val; outerSpan._attrs.value = val; } }
  };
  dpVm.$el.__vue__ = dpVm;
  const tfVm = { $parent: dpVm, lazyValue: '', internalValue: '', $emit: () => {} };
  const attrs = new Map();
  const targetEl = {
    setAttribute: (k, v) => attrs.set(k, v),
    getAttribute: (k) => attrs.get(k) || null,
    classList: { contains: (c) => c === 'v-input' },
    __vue__: tfVm,
    parentElement: dpVm.$el,
    closest: (sel) => (sel === '.keyboard-datepicker' ? dpVm.$el : (sel === '.v-input' ? targetEl : null))
  };
  bridgeCtx.document.querySelector = (sel) => (sel.includes('req_dp_1') ? targetEl : null);
  vm.runInContext(extBridge, bridgeCtx, { filename: 'extension/main_bridge.js' });
  dispatchedBridgeEvents['fc-ext-vue-emit']({
    detail: JSON.stringify({ reqId: 'req_dp_1', isDatepicker: true, value: '15/08/1988', displayVal: '15/08/1988', isoVal: '1988-08-15' })
  });
  const resEmit = JSON.parse(attrs.get('data-fc-vue-res') || '{}');
  assert.equal(resEmit.ok, true);
  assert.equal(resEmit.modelVal, '1988-08-15', 'Extension MAIN bridge must emit ISO YYYY-MM-DD to keyboard-datepicker');
  assert.equal(providerSyncVal, '1988-08-15', 'Extension MAIN bridge must sync ValidationProvider');
  assert.equal(dpVm.menu, false);

  // 2. Bookmarklet serialized menu mutex executes concurrent tasks sequentially without dropping either
  const mutexCode = extractDeclCode(bmSrc, ['_fcBmMenuQueue', 'withBookmarkletMenuLock'], 'script');
  const mCtx = createSandbox({ Promise });
  vm.runInContext(mutexCode, mCtx, { filename: 'bookmarklet/bookmarklet.js' });
  const events = [];
  await Promise.all([
    mCtx.withBookmarkletMenuLock(async () => { events.push('start1'); await new Promise(r => setTimeout(r, 25)); events.push('end1'); }),
    mCtx.withBookmarkletMenuLock(async () => { events.push('start2'); events.push('end2'); })
  ]);
  assert.deepEqual(events, ['start1', 'end1', 'start2', 'end2'], 'withBookmarkletMenuLock must serialize overlapping dropdown calls');
  assert.ok(!/if \(isSelectingOwnership\) return resolve\(false\)/.test(bmSrc), 'selectVuetifyDropdown must not drop calls with bare boolean');

  // 3. /api/applications optimistic updatedAtMs conflict enforcement via R2 CAS & local store
  assert.match(workerSrc, /const expectedMs = Number\(raw\.expectedUpdatedAtMs/);
  assert.match(srvSrc, /if \(!raw\.force && expectedUpdatedAtMs > 0 && Number\(existing\.updatedAtMs \|\| 0\) !== expectedUpdatedAtMs\)/);

  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const casR2 = createMockR2Bucket({
    'indexes/apps_summary.json': {
      apps: {
        APP_999: {
          appId: 'APP_999',
          app_id: 'APP_999',
          canonicalDocNumber: '9999999999',
          canonical_doc_number: '9999999999',
          queueStatus: 'queued',
          queue_status: 'queued',
          updatedAtMs: 2000000,
          updated_at_ms: 2000000
        }
      }
    }
  });
  const wCtx = createSandbox({
    Response, Request, Headers, AbortController,
    fetch: async () => new Response('{}', { status: 404 })
  });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const conflictRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ action: 'submitted', appId: 'APP_999', govFamilyId: '555555',     expectedUpdatedAtMs: 1000000 })
  }), { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: casR2, ASSETS: { fetch: async () => new Response('ok') } }, {});
  assert.equal(conflictRes.status, 409, 'stale expectedUpdatedAtMs on submitted action must return 409 conflict');

  // Verify ETag CAS retry logic on concurrent R2 mutation
  let casAttempt = 0;
  const raceR2 = createMockR2Bucket({ 'indexes/cas_test.json': { count: 0 } });
  const origRacePut = raceR2.put.bind(raceR2);
  raceR2.put = async (key, val, opts) => {
    if (casAttempt === 0 && opts?.onlyIf?.etagMatches) {
      casAttempt++;
      await origRacePut(key, JSON.stringify({ count: 10 }));
      return null; // Simulate concurrent ETag mismatch on first attempt
    }
    return origRacePut(key, val, opts);
  };
  const casOut = await wCtx.r2UpdateJsonWithCas(
    { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: raceR2 },
    'indexes/cas_test.json',
    () => ({ count: 0 }),
    (cur) => ({ count: Number(cur.count || 0) + 1 })
  );
  assert.equal(casOut.ok, true);
  assert.equal(casOut.data.count, 11, 'r2UpdateJsonWithCas must retry after ETag mismatch and increment latest value');
});

test('P2 Fixes: TD1 MRZ check-digit verification, legacy pre-2012 BRC warning relaxation, syllable translit & EXIF/rotation retry', () => {
  // 1. Legacy BRC registration-year relaxation in shared/household_dag.js (+ parity across all 3 copies)
  const hShared = sha256File('shared/household_dag.js');
  assert.equal(sha256File('public/online-application-family-card/household_dag.js'), hShared, 'Clone DAG must match shared DAG');
  assert.equal(sha256File('extension/household_dag.js'), hShared, 'Extension DAG must match shared DAG');

  const dagSrc = readRepoFile('shared/household_dag.js');
  const dagCtx = createSandbox({ window: {}, module: { exports: {} } });
  vm.runInContext(dagSrc, dagCtx, { filename: 'shared/household_dag.js' });
  const dag = dagCtx.window.FC_HOUSEHOLD_DAG;

  const legacyBrc = dag.validateBdrisAgainstDob('20092694501012345', '15/06/1992');
  assert.equal(legacyBrc.valid, true, 'Pre-2012 registration-year BRC (2009 reg for 1992 birth) must warn instead of hard block');
  assert.equal(legacyBrc.warning, true);
  assert.equal(legacyBrc.legacyRegYear, true);

  const impossibleBrc = dag.validateBdrisAgainstDob('20120412101234567', '12/04/2015');
  assert.equal(impossibleBrc.valid, false, 'BRC year earlier than DOB year must remain rejected');

  // 2. TD1 3-line MRZ check-digit verification across Worker, Server, Background & Bookmarklet
  const checkDigit = (s) => {
    const w = [7, 3, 1];
    return [...s].reduce((acc, ch, i) => acc + ((ch >= '0' && ch <= '9') ? (ch.charCodeAt(0) - 48) : (ch === '<' ? 0 : ch.charCodeAt(0) - 55)) * w[i % 3], 0) % 10;
  };
  const nid10 = '7762907660';
  const dob6 = '770103';
  const l1 = `I<BGD${nid10}${checkDigit(nid10)}<<<<<<<<<<<<<<`.slice(0, 30);
  const l2 = `${dob6}${checkDigit(dob6)}F3001010BGD<<<<<<<<<<<0`.slice(0, 30);
  const l3 = 'KHATUN<<NURJAHAN<<<<<<<<<<<<<<'.slice(0, 30);
  const sampleMrz = `${l1}\n${l2}\n${l3}`;

  for (const rel of ['cloudflare/worker.js', 'server/server.js', 'extension/background.js']) {
    const src = readRepoFile(rel);
    assert.match(src, /mrz_text:\s*\{\s*type:\s*'string'\s*\}/, `${rel} OCR_RESPONSE_SCHEMA must include mrz_text`);
    const code = extractDeclCode(src, [
      ...OCR_PIPELINE_SYMBOLS,
      'calcMrzCheckDigit', 'normMrzNumericSubstr', 'parseBangladeshiTd1Mrz'
    ].filter((fn) => src.includes(`function ${fn}`) || src.includes(`const ${fn}`)), rel === 'extension/background.js' ? 'script' : 'module');
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });
    const res = ctx.parseBangladeshiTd1Mrz(sampleMrz, { dob: '01/03/1977' });
    assert.equal(res.verified, true, `${rel}: MRZ must verify check digits`);
    assert.equal(res.mrzNid, '7762907660');
    assert.equal(res.mrzDob, '03/01/1977');
    assert.equal(res.mrzGender, 'নারী');
    assert.equal(res.mrzNameEn, 'KHATUN NURJAHAN');

    const normOut = ctx.validateAndNormalizeOcrData({
      doc_type: 'nid',
      nid_number: '',
      dob: '01/03/1977',
      name_bn: 'নুরজাহান খাতুন',
      name_en: '',
      father_name_bn: 'মোঃ করিম',
      mother_name_bn: 'মোছাঃ সালমা',
      mrz_text: sampleMrz
    });
    assert.equal(normOut.mrz_verified, true);
    assert.equal(normOut.nid_number, '7762907660', `${rel}: verified MRZ must populate missing NID`);
    assert.equal(normOut.dob, '03/01/1977', `${rel}: verified MRZ must fix MM/DD vs DD/MM swap`);
    assert.equal(normOut.name_en, 'KHATUN NURJAHAN', `${rel}: MRZ name_en fallback`);
  }

  // 3. Upgraded Clone App syllable-aware phonetic transliteration & EXIF + rotation retry
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  const trCode = extractDeclCode(cloneSrc, ['normalizeDigits', 'normalizeBn', 'simpleBnToEnUpper', 'parseJpegExifOrientation'], 'script');
  const trCtx = createSandbox();
  vm.runInContext(trCode, trCtx, { filename: 'public/online-application-family-card/app.js' });
  assert.equal(trCtx.simpleBnToEnUpper('সুমন'), 'SUMON');
  assert.equal(trCtx.simpleBnToEnUpper('রফিক'), 'RAFIQ');
  assert.equal(trCtx.simpleBnToEnUpper('কবিতা'), 'KABITA');
  assert.equal(trCtx.simpleBnToEnUpper('তাপস'), 'TAPOS');
  assert.equal(trCtx.simpleBnToEnUpper('মোঃ আব্দুল রহমান'), 'MD. ABDUL RAHMAN');

  // Verify EXIF parser parses Motorola TIFF (big-endian) Orientation=6
  const exifBuf = new Uint8Array([
    0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x1E,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00
  ]).buffer;
  assert.equal(trCtx.parseJpegExifOrientation(exifBuf), 6, 'EXIF orientation tag 6 must be detected');

  assert.match(cloneSrc, /rotateImageDataUrl\(/);
  assert.match(cloneSrc, /\[90,\s*270,\s*180\]/);
  assert.match(readRepoFile('bookmarklet/bookmarklet.js'), /parseBangladeshiTd1Mrz\(/);
  assert.match(readRepoFile('bookmarklet/bookmarklet.js'), /\[90,\s*270,\s*180\]/);
  assert.match(readRepoFile('extension/content.js'), /rotateImageDataUrl\(/);
  assert.match(readRepoFile('extension/content.js'), /\[90,\s*270,\s*180\]/);
});

test('P3: 429 Retry-After backoff, dead mirror removal, gitignore cleanup & short-lived pairing codes', async () => {
  // 1. parseRetryAfterMs header & exponential jitter verification across OCR engines
  for (const rel of ['cloudflare/worker.js', 'server/server.js', 'extension/background.js']) {
    const src = readRepoFile(rel);
    const code = extractDeclCode(src, ['parseRetryAfterMs'], rel === 'extension/background.js' ? 'script' : 'module');
    const ctx = createSandbox();
    vm.runInContext(code, ctx, { filename: rel });

    const rNum = ctx.parseRetryAfterMs({ headers: new Headers({ 'Retry-After': '2' }) }, 0, 6000);
    assert.equal(rNum.fromHeader, true);
    assert.equal(rNum.delayMs, 2000, `${rel}: numeric Retry-After must parse to ms`);

    const rCap = ctx.parseRetryAfterMs({ headers: { 'retry-after': '12' } }, 0, 6000);
    assert.equal(rCap.delayMs, 6000, `${rel}: Retry-After delay must cap at 6000ms`);
    assert.equal(rCap.rawMs, 12000);

    const rExp0 = ctx.parseRetryAfterMs({}, 0, 6000);
    const rExp1 = ctx.parseRetryAfterMs({}, 1, 6000);
    assert.equal(rExp0.fromHeader, false);
    assert.ok(rExp0.delayMs >= 600 && rExp0.delayMs < 850, `${rel}: retry 0 exponential jitter should be 600..849ms`);
    assert.ok(rExp1.delayMs >= 1200 && rExp1.delayMs < 1450, `${rel}: retry 1 exponential jitter should be 1200..1449ms`);

    assert.match(src, /429[\s\S]{0,400}calc429Backoff/, `${rel}: OCR loops must use 429 backoff before cascading`);
  }

  // Verify extension callGeminiResilientOCR retries 429 on SAME attempt before cascading to next model
  const bgSrc = readRepoFile('extension/background.js');
  const gemCode = extractDeclCode(bgSrc, [
    'DEFAULT_GEMINI_MODEL', 'INTERACTIONS_API_MODELS', 'normalizeModelId', 'getOrderedGeminiModels', 'OCR_RESPONSE_SCHEMA',
    'buildGeminiAttemptsForModels', 'extractTextFromGeminiResponse', 'parseOcrJsonText', 'AI_MODEL_CATALOG', 'BDT_PER_USD',
    'isDeepSeekPeakUtc', 'computeScanUsageAndCost', 'parseRetryAfterMs', 'callGeminiResilientOCR'
  ], 'script');
  const bgCtx = createSandbox();
  bgCtx.normalizeOcrKeyAliases = (o) => o;
  const seenUrls = [];
  bgCtx.fetch = async (url) => {
    seenUrls.push(url);
    if (seenUrls.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'Resource exhausted' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '0' }
      });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"doc_type":"nid","nid_number":"1234567890","name_bn":"মোঃ করিম"}' }] } }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  vm.runInContext(gemCode, bgCtx, { filename: 'extension/background.js' });
  const retryOut = await bgCtx.callGeminiResilientOCR('AIzaTestKey123', 'AAAA', 'image/jpeg', 'extract', 'fast', 'gemini-3.5-flash-lite', {});
  assert.equal(retryOut.nid_number, '1234567890');
  assert.equal(seenUrls.length, 2, '429 Retry-After must retry once and succeed on second try');
  assert.equal(seenUrls[0], seenUrls[1], '429 retry must hit the SAME model attempt before cascading');

  // 2. Dead familycard.afridi.app mirror removed from active clients & scripts
  for (const rel of [
    'cloudflare/worker.js',
    'scripts/build_bookmarklet.js',
    'bookmarklet/index.html',
    'bookmarklet/bookmarklet.js',
    'extension/content.js',
    'extension/popup.js',
    'app.js',
    'public/app.js',
    'public/online-application-family-card/app.js'
  ]) {
    const txt = readRepoFile(rel);
    assert.doesNotMatch(txt, /familycard\.afridi\.app/i, `${rel} must not contain dead familycard.afridi.app mirror`);
  }

  // 3. .gitignore covers build/deploy artifacts
  const gitignore = readRepoFile('.gitignore');
  assert.match(gitignore, /^scripts\/tool_args\.json$/m);
  assert.match(gitignore, /^scripts\/upload_code\.js$/m);
  const trackedSensitive = execFileSync('git', ['ls-files', 'scripts/tool_args.json', 'scripts/upload_code.js'], { cwd: ROOT, encoding: 'utf8' }).trim();
  assert.equal(trackedSensitive, '', 'scripts/tool_args.json and scripts/upload_code.js must be untracked in git');

  // 4. Short-lived pairing codes in Worker, Server & Clone App
  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerSrc, /if \(path === '\/api\/pairing-code'\)/);
  assert.match(workerSrc, /PAIRING_CODE_TTL_MS = 5 \* 60 \* 1000/);

  const serverSrc = readRepoFile('server/server.js');
  assert.match(serverSrc, /app\.post\('\/api\/pairing-code'/);
  assert.match(serverSrc, /app\.get\('\/api\/pairing-code'/);

  // Simulate Worker pairing helper
  const workerCtx = createSandbox();
  workerCtx.env = {};
  workerCtx.crypto = crypto.webcrypto;
  const routeCode = extractDeclCode(workerSrc, [
    'CORS_HEADERS', 'PAIRING_CODE_TTL_MS',
    'generateWorkerPairingCode', 'generateWorkerDeviceSessionToken', 'normalizeWorkerRoomCode'
  ], 'module');
  vm.runInContext(routeCode, workerCtx, { filename: 'cloudflare/worker.js' });
  const c1 = workerCtx.generateWorkerPairingCode(12);
  const c2 = workerCtx.generateWorkerPairingCode(12);
  assert.match(c1, /^[A-Z2-9]{12}$/);
  assert.notEqual(c1, c2);
  assert.match(workerCtx.generateWorkerDeviceSessionToken(), /^[a-f0-9]{64}$/);

  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneSrc, /async function createShortLivedPairingUrl\(/);
  assert.match(cloneSrc, /#pair=\$\{encodeURIComponent\(json\.code\)\}/);
  assert.match(cloneSrc, /const pcode = hParams\.get\('pair'\)/);
});

test('Main web app and bookmarklet persist expiring room sessions without retaining room secrets', () => {
  const mainHtml = readRepoFile('index.html');
  const mainSrc = readRepoFile('app.js');
  assert.match(mainHtml, /id="roomAccessToken"/);
  assert.match(mainHtml, /id="btnPairRoomToken"/);
  assert.match(mainSrc, /async function connectMainRoomWithToken\(/);
  assert.match(mainSrc, /'x-collector-token': token/);
  assert.match(mainSrc, /saveStoredRoomSession\(pairedRoom/);
  assert.match(mainSrc, /ROOM_DEVICE_SESSION_PREFIX = 'fc_device_session_v1:'/);
  assert.match(mainSrc, /headers: getRoomApiHeaders\(targetRoom\)/);
  assert.match(mainSrc, /EDGE_EVENTS_TICKET_API/);

  const bookmarkletSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bookmarkletSrc, /id="fc-bm-room-token"/);
  assert.match(bookmarkletSrc, /id="fc-bm-room-token-connect"/);
  assert.match(bookmarkletSrc, /'x-collector-token': token/);
  assert.match(bookmarkletSrc, /saveBookmarkletDeviceSession\(pairedRoom/);
  assert.match(bookmarkletSrc, /ROOM_DEVICE_SESSION_PREFIX = 'fc_device_session_v1:'/);
  assert.match(bookmarkletSrc, /headers\['x-device-session'\] = session\.token/);
});

test('Main web token pairing clears the submitted token and saves a room-scoped session', async () => {
  const src = readRepoFile('app.js');
  const code = extractDeclCode(src, [
    'normalizeRoomCode',
    'WEB_DEVICE_SESSION_KEY',
    'ROOM_DEVICE_SESSION_PREFIX',
    'saveStoredRoomSession',
    'EDGE_PAIRING_API',
    'isLocalRoomRelay',
    'connectMainRoomWithToken',
  ], 'script');
  const localValues = new Map();
  const tokenInput = { value: 'room-secret', focus() {} };
  const button = { disabled: false };
  const calls = [];
  let joined = false;
  const ctx = createSandbox({
    window: { location: { hostname: 'familycard-10n.pages.dev' } },
    document: {
      getElementById: (id) => id === 'roomAccessToken' ? tokenInput : id === 'btnPairRoomToken' ? button : null
    },
    elRoomCode: { value: 'qxmw8' },
    getDeviceName: () => 'Field tablet',
    joinCurrentRoom: () => { joined = true; },
    sessionStorage: {
      getItem: () => null,
      removeItem() {}
    },
    localStorage: {
      getItem: (key) => localValues.get(key) || null,
      setItem: (key, value) => localValues.set(key, String(value))
    },
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return calls.length === 1
        ? { ok: true, status: 200, json: async () => ({ success: true, code: 'PAIRCODE12345' }) }
        : { ok: true, status: 200, json: async () => ({ success: true, room: 'QXMW8', sessionToken: 'scoped-session', expiresAtMs: Date.now() + 8 * 60 * 60 * 1000 }) };
    }
  });
  vm.runInContext(code, ctx, { filename: 'app.js' });

  assert.equal(await ctx.connectMainRoomWithToken(), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers['x-collector-token'], 'room-secret');
  assert.equal(calls[1].init.method, undefined);
  assert.equal(tokenInput.value, '');
  assert.equal(localValues.get('fc_room_code'), 'QXMW8');
  const session = JSON.parse(localValues.get('fc_device_session_v1:QXMW8'));
  assert.equal(session.token, 'scoped-session');
  assert.equal(session.room, 'QXMW8');
  assert.ok(session.expiresAtMs > Date.now());
  assert.equal(joined, true);
  assert.equal(button.disabled, false);
});

test('AI API keys persist locally in the main app, Clone App, and bookmarklet origin', () => {
  const mainSrc = readRepoFile('app.js');
  assert.match(mainSrc, /elApiKey\.value = localStorage\.getItem\('fc_gemini_api_key'\)/);
  assert.match(mainSrc, /elDeepSeekKey\.value = localStorage\.getItem\('fc_deepseek_api_key'\)/);
  const saveCode = extractDeclCode(mainSrc, ['saveAiPreferences']);
  const values = new Map();
  const message = { textContent: '', style: {}, };
  const ctx = createSandbox({
    elProvider: { value: 'economy' },
    elDefaultKeySlot: { value: 'deepseek' },
    elGeminiModel: { value: 'gemini-3.5-flash-lite' },
    elDeepSeekModel: { value: 'deepseek-flash' },
    elApiKey: { value: ' gemini-test-key ' },
    elDeepSeekKey: { value: ' deepseek-test-key ' },
    elSaveDefaultsMsg: message,
    localStorage: { setItem: (key, value) => values.set(key, String(value)) },
    renderCostPreview() {}
  });
  vm.runInContext(saveCode, ctx);
  ctx.saveAiPreferences(true);
  assert.equal(values.get('fc_gemini_api_key'), 'gemini-test-key');
  assert.equal(values.get('fc_deepseek_api_key'), 'deepseek-test-key');
  assert.match(message.textContent, /সেভ হয়েছে/);

  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  assert.match(cloneSrc, /oaGeminiKey'\)\.value = localStorage\.getItem\(STORAGE_KEYS\.geminiKey\)/);
  assert.match(cloneSrc, /oaDeepseekKey'\)\.value = localStorage\.getItem\(STORAGE_KEYS\.deepseekKey\)/);
  const bookmarkletSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bookmarkletSrc, /savedApiKey = localStorage\.getItem\('fc_gemini_api_key'\)/);
  assert.match(bookmarkletSrc, /savedDeepSeekKey = localStorage\.getItem\('fc_deepseek_api_key'\)/);
  assert.match(bookmarkletSrc, /localStorage\.setItem\('fc_gemini_api_key', savedApiKey\)/);
  assert.match(bookmarkletSrc, /localStorage\.setItem\('fc_deepseek_api_key', savedDeepSeekKey\)/);
});

test('Cloudflare R2 & Pages Consolidation: familycard-10n.pages.dev only, zero Firebase/Firestore refs remain', () => {
  const filesToCheck = [
    'cloudflare/worker.js',
    'public/_worker.js',
    'app.js',
    'public/app.js',
    'public/online-application-family-card/app.js',
    'scripts/build_bookmarklet.js',
    'bookmarklet/index.html',
    'public/bookmarklet/index.html',
    'bookmarklet/familycard.user.js',
    'public/bookmarklet/familycard.user.js',
    'bookmarklet/loader.min.js',
    'public/bookmarklet/loader.min.js',
    'bookmarklet/bookmarklet.js',
    'extension/manifest.json',
    'extension/background.js',
    'extension/content.js',
    'server/server.js'
  ];
  for (const rel of filesToCheck) {
    const txt = readRepoFile(rel);
    assert.doesNotMatch(txt, /binary-ict/i, `${rel} must not reference legacy binary-ict project`);
    assert.doesNotMatch(txt, /firestore\.googleapis\.com/i, `${rel} must not reference removed firestore.googleapis.com`);
    assert.doesNotMatch(txt, /rajbari-city-app-16601\.web\.app|rajbari-city-app-16601\.firebaseapp\.com/i, `${rel} must not reference removed Firebase hosting URLs`);
  }
  for (const rel of ['app.js', 'public/app.js', 'bookmarklet/bookmarklet.js', 'bookmarklet/familycard.user.js', 'public/online-application-family-card/app.js', 'cloudflare/worker.js', 'server/server.js']) {
    const cleanTxt = readRepoFile(rel);
    assert.doesNotMatch(cleanTxt, /ROOM_FIRESTORE_BASE|extractActivePeersFromFields/i, `${rel} must not reference removed Firestore room helpers`);
    assert.doesNotMatch(cleanTxt, /\b(fetchFirestoreApplicant|syncToFirestore|syncMemberToFirestore|syncMediaToFirestore|syncCrossMatchToFirestore|syncMoneyDistributionToFirestore|syncHouseRecordToFirestore)\b/, `${rel} must not retain legacy Firestore function names`);
  }

  assert.equal(fs.existsSync(path.join(ROOT, 'firebase.json')), false, 'firebase.json must be removed after Cloudflare migration');
  assert.equal(fs.existsSync(path.join(ROOT, '.firebaserc')), false, '.firebaserc must be removed after Cloudflare migration');
  assert.equal(fs.existsSync(path.join(ROOT, 'firestore.rules')), false, 'firestore.rules must be removed after Cloudflare migration');
  assert.doesNotMatch(readRepoFile('cloudflare/worker.js'), /\/api\/_migrate-r2/, 'temporary migration route must be removed');
});

test('Server Sync Parity: Worker R2 & Node JSON Store expose /api/cards, /api/houses, and room-queue bridges', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.match(workerSrc, /if \(path === '\/api\/cards' \|\| path === '\/api\/sync-card'\)/);
  assert.match(workerSrc, /if \(path === '\/api\/houses'\)/);
  assert.match(workerSrc, /mirrorApplicationStatusToHouseAndCard/);
  assert.match(workerSrc, /emitWorkerRoomSyncSignal/);
  assert.match(workerSrc, /'application_queued', 'application_status'/);
  assert.match(workerSrc, /if \(queueStatus === 'queued'\)[\s\S]{0,600}emitWorkerRoomSyncSignal/);

  const serverSrc = readRepoFile('server/server.js');
  assert.match(serverSrc, /app\.get\(\['\/api\/cards', '\/api\/sync-card'\]/);
  assert.match(serverSrc, /app\.get\('\/api\/houses'/);
  assert.match(serverSrc, /app\.post\('\/api\/houses'/);
  assert.match(serverSrc, /emitServerRoomSyncSignal/);
  assert.match(serverSrc, /mirrorServerStatusToHouseAndCard/);
  assert.match(serverSrc, /storage:\s*'local-json'/);

  // Functional check of Worker normalizeStoredCardDoc / card fetch with MockR2Bucket
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const cardR2 = createMockR2Bucket({
    'cards/docs/nid_19901234567890123.json': {
      docId: 'nid_19901234567890123',
      name_bn: 'অঞ্জলী রানী',
      summary_readiness_pct: 92,
      lat: 23.758,
      has_photos: true,
      room_code: 'FC-101'
    }
  });
  const workerCtx = createSandbox({ Request, Response, Headers, fetch: async () => new Response('{}', { status: 200 }) });
  vm.runInContext(modBody, workerCtx, { filename: 'cloudflare/worker.js' });
  const cRes = await workerCtx.__workerExport.fetch(
    new Request('https://familycard-10n.pages.dev/api/cards?nid=19901234567890123&room=FC-101'),
    { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: cardR2, ASSETS: { fetch: async () => new Response('ok') } },
    {}
  );
  const cJson = await cRes.json();
  assert.equal(cJson.success, true);
  assert.equal(cJson.docId, 'nid_19901234567890123');
  assert.equal(cJson.card.name_bn, 'অঞ্জলী রানী');
  assert.equal(cJson.card.summary_readiness_pct, 92);
  assert.equal(cJson.card.lat, 23.758);
  assert.equal(cJson.card.has_photos, true);
});

test('Client Sync Parity: Bookmarklet, Extension & Web App route cards/houses through authenticated Edge APIs', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /CARDS_API_BASE = 'https:\/\/familycard-10n\.pages\.dev\/api\/v2\/cards'/);
  assert.match(bmSrc, /HOUSES_API_BASE = 'https:\/\/familycard-10n\.pages\.dev\/api\/v2\/houses'/);
  assert.match(bmSrc, /async function syncDirectPortalSubmissionToQueue\(/);
  assert.match(bmSrc, /lastKnownPortalFamilyId/);
  assert.match(bmSrc, /msg\.type === 'application_queued' \|\| msg\.type === 'application_status' \|\| msg\.type === 'survey_house_saved'/);

  const extSrc = readRepoFile('extension/content.js');
  assert.match(extSrc, /CARDS_API_BASE = 'https:\/\/familycard-10n\.pages\.dev\/api\/v2\/cards'/);
  assert.match(extSrc, /HOUSES_API_BASE = 'https:\/\/familycard-10n\.pages\.dev\/api\/v2\/houses'/);
  assert.match(extSrc, /async function syncExtDirectPortalSubmissionToQueue\(/);
  assert.match(extSrc, /lastKnownPortalFamilyId/);
  assert.match(extSrc, /msg\.type === 'application_queued' \|\| msg\.type === 'application_status' \|\| msg\.type === 'survey_house_saved'/);

  const webSrc = readRepoFile('app.js');
  const pubWebSrc = readRepoFile('public/app.js');
  assert.equal(webSrc, pubWebSrc, 'app.js and public/app.js must stay identical');
  assert.match(webSrc, /EDGE_HOUSES_API = 'https:\/\/familycard-10n\.pages\.dev\/api\/v2\/houses'/);
  assert.match(webSrc, /fetchTeamObserverApplications\(\)/);
  assert.doesNotMatch(extractDeclCode(webSrc, ['fetchAllSurveyHouses'], 'script'), /fetchFirestoreCollectionAll/);
  assert.doesNotMatch(extractDeclCode(webSrc, ['syncHouseRecordToCloud'], 'script'), /FIRESTORE_HOUSES_BASE/);
});

test('Step 3 & Camera Crop Parity: Clone App, Bookmarklet, and Web App enforce 1:1 applicant photo, guide-rect crop, EXIF normalization, and Member 1 ori.txt sync', () => {
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  assert.match(cloneJs, /photo:\s*\['inpPhoto',\s*'photoData',\s*1000,\s*1000,\s*1,\s*252 \* 1024\]/);
  assert.match(cloneJs, /signature:\s*\['inpSignature',\s*'signatureData',\s*1000,\s*400,\s*2\.5,\s*220 \* 1024\]/);
  assert.match(cloneJs, /house:\s*\['inpHouse',\s*'houseData',\s*600,\s*400,\s*1\.5,\s*252 \* 1024\]/);
  assert.match(cloneJs, /function computeGuideCropRect\(vid, guideEl\)/);
  assert.match(cloneJs, /function applyOaCamGuideMode\(target = camTarget/);
  assert.match(cloneCss, /\.oa-cam-guide\.mode-photo\s*\{[\s\S]*aspect-ratio:\s*1 \/ 1;/);
  assert.match(cloneCss, /\.oa-cam-guide\.mode-signature\s*\{[\s\S]*aspect-ratio:\s*5 \/ 2;/);
  assert.match(cloneCss, /\.oa-cam-guide\.mode-house\s*\{[\s\S]*aspect-ratio:\s*3 \/ 2;/);
  assert.match(cloneHtml, /id="oaCamFrameSwitch"/);

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(bmSrc, /const FC_S3_SLOT_SPECS = \{[\s\S]*cropAspect:\s*1[\s\S]*cropAspect:\s*2\.5[\s\S]*cropAspect:\s*1\.5/);
  assert.match(bmSrc, /async function openBmStep3PhotoCapture\(tab9Root, slotKey = 'photo'\)/);
  assert.match(bmSrc, /alreadyOptimized:\s*true/);
  assert.match(bmSrc, /const selfFillPayload = \{[\s\S]*literacy:[\s\S]*education: derivedSelfEdu[\s\S]*is_student:[\s\S]*health_status:[\s\S]*annual_income:/);

  const webSrc = readRepoFile('app.js');
  assert.match(webSrc, /function parseWebJpegExifOrientation\(arrayBuffer\)/);
  assert.match(webSrc, /const maxDim = frameMode === 'a4' \? 2200 : 1800;/);
});

test('Server Errors & Realtime Sync Upgrades: R2 index compaction, peer write decoupling, SSE /api/events, delta cursors & optimistic concurrency', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerRt = {');
  const waitPromises = [];
  const bloatedBase64 = 'data:image/jpeg;base64,' + 'A'.repeat(25000);
  const mockR2 = createMockR2Bucket({
    'indexes/houses_compact.json': {
      houses: {
        H1: { docId: 'H1', lady_name: 'রহিমা', lat: 23.75, lng: 89.43, survey_status: 'IN_PROGRESS', updated_at: '2026-12-14T10:00:00.000Z', house_photo_url: bloatedBase64 },
        H2: { docId: 'H2', lady_name: 'করিমুন', lat: 23.76, lng: 89.44, survey_status: 'COMPLETED', updated_at: '2026-12-14T16:00:00.000Z' }
      },
      cards: {
        C1: { docId: 'C1', name_bn: 'অঞ্জলী', room_code: 'FC-101', applicant_photo_url: bloatedBase64, signature_url: bloatedBase64, updated_at: '2026-12-14T15:00:00.000Z' }
      }
    }
  });
  const ctx = createSandbox({ Request, Response, Headers, ReadableStream, TextEncoder, TextDecoder, fetch: async () => new Response('{}', { status: 200 }) });
  vm.runInContext(modBody, ctx, { filename: 'cloudflare/worker.js' });
  const env = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: mockR2, ASSETS: { fetch: async () => new Response('ok') } };
  const wCtx = { waitUntil: (p) => waitPromises.push(p) };

  // 1. GET /api/houses strips base64 blobs, preserves has_photos, self-heals R2 index, and supports ?since= delta
  const hRes = await ctx.__workerRt.fetch(new Request('https://familycard-10n.pages.dev/api/houses'), env, wCtx);
  const hJson = await hRes.json();
  assert.equal(hJson.success, true);
  const h1 = hJson.houses.find((x) => x.docId === 'H1');
  const c1 = hJson.cards.find((x) => x.docId === 'C1');
  assert.equal(h1.house_photo_url, undefined, 'compactSummaryEntry must strip house_photo_url base64');
  assert.equal(h1.has_photos, true, 'compactSummaryEntry must set has_photos: true when photo existed');
  assert.equal(c1.applicant_photo_url, undefined, 'compactSummaryEntry must strip applicant_photo_url');
  assert.equal(c1.signature_url, undefined, 'compactSummaryEntry must strip signature_url');
  await Promise.all(waitPromises);
  const healedRaw = JSON.stringify(mockR2._store.get('indexes/houses_compact.json'));
  assert.ok(!healedRaw.includes('data:image/jpeg;base64,'), 'Self-heal must remove base64 blobs from R2 houses_compact.json');

  const deltaRes = await ctx.__workerRt.fetch(new Request('https://familycard-10n.pages.dev/api/houses?since=2026-12-14T15:30:00.000Z'), env, wCtx);
  const deltaJson = await deltaRes.json();
  assert.equal(deltaJson.delta, true);
  assert.equal(deltaJson.houses.length, 1);
  assert.equal(deltaJson.houses[0].docId, 'H2');
  assert.equal(deltaJson.cards.length, 0);

  // 2. GET /api/cards?room=FC-101 returns 200 list while bare GET /api/cards returns 400
  const cardsListRes = await ctx.__workerRt.fetch(new Request('https://familycard-10n.pages.dev/api/cards?room=FC-101'), env, wCtx);
  assert.equal(cardsListRes.status, 200);
  const cardsListJson = await cardsListRes.json();
  assert.equal(cardsListJson.success, true);
  assert.equal(cardsListJson.cards.length, 1);
  const bareCardsRes = await ctx.__workerRt.fetch(new Request('https://familycard-10n.pages.dev/api/cards'), env, wCtx);
  assert.equal(bareCardsRes.status, 400);

  // 3. Peer presence decoupled into rooms/{room}/peers.json without mutating state.json; signal bursts never evict real chat
  await ctx.__workerRt.fetch(new Request('https://familycard-10n.pages.dev/api/room-messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: 'FC-101', type: 'text', text: 'হ্যালো টিম', senderId: 'u1', senderName: 'সজীব' })
  }), env, wCtx);
  const stateBeforePoll = JSON.stringify(mockR2._store.get('rooms/FC-101/state.json'));

  const pollRes = await ctx.__workerRt.fetch(
    new Request('https://familycard-10n.pages.dev/api/room-messages?room=FC-101&metaOnly=1&peerId=bm_abc123&peerName=Op1&peerClient=bookmarklet'),
    env,
    wCtx
  );
  const pollJson = await pollRes.json();
  assert.equal(pollJson.success, true);
  assert.equal(pollJson.peers.length, 2, 'Both POST sender u1 and GET poller bm_abc123 must be active peers');
  assert.equal(JSON.stringify(mockR2._store.get('rooms/FC-101/state.json')), stateBeforePoll, 'GET /api/room-messages must NOT mutate rooms/FC-101/state.json');
  assert.ok(mockR2._store.has('rooms/FC-101/peers.json'), 'Peer presence must persist in separate peers.json');

  // Verify compactWorkerRoomMessages keeps real chat messages even if 60 silent signals arrive
  const mixedMsgs = [{ id: 'chat_1', ts: 1000, type: 'text', text: 'keep me' }];
  for (let i = 0; i < 60; i++) {
    mixedMsgs.push({ id: `sig_${i}`, ts: 2000 + i, type: 'survey_house_saved', text: 'sig' });
  }
  const compacted = ctx.compactWorkerRoomMessages(mixedMsgs, 140, 40);
  assert.ok(compacted.some((m) => m.id === 'chat_1'), 'Real chat message must survive silent signal bursts');
  assert.equal(compacted.filter((m) => m.type === 'survey_house_saved').length, 40, 'Silent signals must cap at 40');

  // 4. POST /api/applications synchronously bumps apps_ver and GET /api/events?once=1 streams SSE sync frame
  const appPostRes = await ctx.__workerRt.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      room_code: 'FC-101',
      collector_name: 'সজীব',
      queue_status: 'queued',
      payload: {
        step1: { docType: 'nid', docNumber: '5559876543', dob: '01/01/1990', gender: 'নারী' },
        step2: { nameBn: 'মোছাঃ সালমা', nameEn: 'MST. SALMA', mobile: '01712345678' }
      }
    })
  }), env, wCtx);
  const appPostJson = await appPostRes.json();
  assert.equal(appPostJson.success, true);

  const sseRes = await ctx.__workerRt.fetch(
    new Request('https://familycard-10n.pages.dev/api/events?room=FC-101&once=1&peerId=oa_test1&peerName=Sajib&peerClient=clone_app'),
    env,
    wCtx
  );
  assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
  const sseText = await sseRes.text();
  assert.match(sseText, /event: sync/);
  const dataLine = sseText.split('\n').find((l) => l.startsWith('data: '));
  assert.ok(dataLine, 'SSE stream must emit data line');
  const ssePayload = JSON.parse(dataLine.slice(6));
  assert.equal(ssePayload.success, true);
  assert.ok(Number(ssePayload.meta.apps_ver) > 0, 'SSE meta.apps_ver must reflect queued application synchronously');
  assert.ok(ssePayload.peers.some((p) => p.client === 'clone_app'), 'SSE connect must register clone_app peer presence');

  // 5. Client realtime & concurrency wiring checks
  const webJs = readRepoFile('app.js');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');
  assert.match(webJs, /connectRoomEventStream/);
  assert.match(webJs, /BroadcastChannel\('fc_realtime_sync_v1'\)/);
  assert.match(webJs, /shouldPreferIncoming/);
  assert.match(cloneJs, /connectCloneEventStream/);
  assert.match(cloneJs, /currentOpenApp\.queueStatus === 'submitted'/);
  assert.match(bmJs, /connectBmRoomEventStream/);
  assert.match(bmJs, /expectedUpdatedAtMs/);
  assert.match(bmJs, /\?room=\$\{encodeURIComponent\(targetRoom\)\}&limit=(?:100|150|500)&lite=1/);
});

test('Reactive Member & Education Domain Rules (Head/Husband Edu+Literacy Sync, Husband Married Lock, BRC 17-Digit+Year Match, Age 0-4 Infant & Current Student Rules)', () => {
  const dagSb = createSandbox();
  vm.runInContext(readRepoFile('shared/household_dag.js'), dagSb);
  const dag = dagSb.FC_HOUSEHOLD_DAG;
  const oaApp = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Shared DAG: Education <-> Step 8 buckets & Literacy
  assert.equal(dag.mapMemberEduToStep8Bucket('নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি', false), 'নিরক্ষর');
  assert.equal(dag.mapMemberEduToStep8Bucket('৫ম/পিইসি/ইবতেদায়ী', true), 'ক্লাস ১-৫ এর মধ্যে');
  assert.equal(dag.mapMemberEduToStep8Bucket('এইচএসসি / আলিম / এ-লেভেল', false), 'ক্লাস ৬-১২ এর মধ্যে');
  assert.equal(dag.mapMemberEduToStep8Bucket('স্নাতক (সম্মান)', false), 'ক্লাস ১৩ এর উপরে');
  assert.equal(dag.deriveLiteracyFromEducation('নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি'), 'কোনোটিই পারেন না');
  assert.equal(dag.deriveLiteracyFromEducation('৫ম/পিইসি/ইবতেদায়ী'), 'পড়তে ও লিখতে পারেন');

  // 2. Shared DAG: BRC 17-digit count + first 4 digits birth-year match
  const brcShortMismatch = dag.validateBdrisAgainstDob('2015123456', '2018-04-10');
  assert.equal(brcShortMismatch.valid, false);
  assert.equal(brcShortMismatch.digitCount, 10);
  assert.equal(brcShortMismatch.yearMatchesDob, false);
  assert.match(brcShortMismatch.reason, /১৭ ডিজিট/);
  assert.match(brcShortMismatch.reason, /মিলছে না/);

  const brcYearMismatch = dag.validateBdrisAgainstDob('20190512123456789', '2017-05-12');
  assert.equal(brcYearMismatch.valid, false);
  assert.equal(brcYearMismatch.yearMatchesDob, false);
  assert.match(brcYearMismatch.reason, /মিলছে না/);

  const brcValid = dag.validateBdrisAgainstDob('20170512123456789', '2017-05-12');
  assert.equal(brcValid.valid, true);
  assert.equal(brcValid.is17, true);
  assert.equal(brcValid.yearMatchesDob, true);

  // 3. Shared DAG: Age 0-2 vs 3-4 infant rules, Husband marital lock, and Current Student rules
  const infant2 = dag.applyMemberDomainRules({ relation: 'পুত্র', age: 2 });
  assert.equal(infant2.literacy, 'কোনোটিই পারেন না');
  assert.equal(infant2.education, 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি');
  assert.equal(infant2.isStudent, 'না');
  assert.equal(infant2.occupation, 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)');
  assert.equal(infant2.healthStatus, 'সম্পূর্ণ অক্ষম');

  const infant4 = dag.applyMemberDomainRules({ relation: 'কন্যা', age: 4 });
  assert.equal(infant4.literacy, 'কোনোটিই পারেন না');
  assert.equal(infant4.education, 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি');
  assert.equal(infant4.isStudent, 'না');
  assert.equal(infant4.occupation, 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)');
  assert.equal(infant4.healthStatus, 'আংশিক কর্মক্ষম');

  const husbandCard = dag.applyMemberDomainRules({ relation: 'স্বামী', maritalStatus: 'অবিবাহিত', education: '৫ম/পিইসি/ইবতেদায়ী', age: 17 });
  assert.equal(husbandCard.maritalStatus, 'বিবাহিত');
  assert.equal(husbandCard.gender, 'পুরুষ');
  assert.equal(husbandCard.literacy, 'পড়তে ও লিখতে পারেন');

  const activeStu = dag.applyMemberDomainRules({ relation: 'পুত্র', age: 19, isStudent: 'হ্যা', education: 'এইচএসসি / আলিম / এ-লেভেল', occupation: 'কৃষি', annualIncome: '50000', govtJob: 'হ্যা' });
  assert.equal(activeStu.occupation, 'ছাত্র/ছাত্রী');
  assert.equal(activeStu.healthStatus, 'কর্মক্ষম');
  assert.equal(activeStu.annualIncome, '0');
  assert.equal(activeStu.govtJob, 'না');

  // 4. Clone App VM verification for all 6 rules
  const oaCode = extractDeclCode(oaApp, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'isValidCalendarDate',
    'standardizeDate',
    'getCloneBrcWarningText',
    'smartSyncMemberEntry',
  ]);
  const oaSb = createSandbox({ FC_HOUSEHOLD_DAG: dag, $: () => null, updateS2ScannedSummary: () => {} });
  vm.runInContext(oaCode, oaSb);

  const cloneHusband = { relation: 'স্বামী', maritalStatus: 'অবিবাহিত', gender: 'নারী', age: '17' };
  oaSb.smartSyncMemberEntry(cloneHusband, 'maritalStatus');
  assert.equal(cloneHusband.maritalStatus, 'বিবাহিত');
  assert.equal(cloneHusband.gender, 'পুরুষ');

  const cloneAge1 = { relation: 'পুত্র', age: '1', literacy: '', education: '', isStudent: 'না', occupation: '' };
  oaSb.smartSyncMemberEntry(cloneAge1, 'age');
  assert.equal(cloneAge1.literacy, 'কোনোটিই পারেন না');
  assert.equal(cloneAge1.education, 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি');
  assert.equal(cloneAge1.isStudent, 'না');
  assert.equal(cloneAge1.occupation, 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)');
  assert.equal(cloneAge1.healthStatus, 'সম্পূর্ণ অক্ষম');

  const cloneAge3 = { relation: 'কন্যা', age: '3', literacy: '', education: '', isStudent: 'না', occupation: '' };
  oaSb.smartSyncMemberEntry(cloneAge3, 'age');
  assert.equal(cloneAge3.healthStatus, 'আংশিক কর্মক্ষম');
  assert.equal(cloneAge3.isStudent, 'না');
  assert.equal(cloneAge3.occupation, 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)');

  const cloneEduLit = { relation: 'স্ত্রী', age: '28', education: 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি', literacy: '' };
  oaSb.smartSyncMemberEntry(cloneEduLit, 'education');
  assert.equal(cloneEduLit.literacy, 'কোনোটিই পারেন না');
  cloneEduLit.education = '৫ম/পিইসি/ইবতেদায়ী';
  oaSb.smartSyncMemberEntry(cloneEduLit, 'education');
  assert.equal(cloneEduLit.literacy, 'পড়তে ও লিখতে পারেন');

  assert.match(oaSb.getCloneBrcWarningText('birth_certificate', '201812345', '2018-01-01'), /১৭ ডিজিট/);
  assert.match(oaSb.getCloneBrcWarningText('birth_certificate', '20190101123456789', '2018-01-01'), /মিলছে না/);
  assert.equal(oaSb.getCloneBrcWarningText('birth_certificate', '20180101123456789', '2018-01-01'), '');

  // 5. Bookmarklet VM & structural verification
  const bmCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'isValidCalendarDate',
    'standardizeDate',
    'computeExactAgeFromDob',
    'mapHeadEduToMemberEdu',
    'buildMemberEduCandidatesFromStep7',
    'isBmIlliterateEdu',
    'validatePortalBrcValue',
    'normalizePreloadedMemberRecord',
  ]);
  const bmSb = createSandbox({ window: { FC_HOUSEHOLD_DAG: dag } });
  vm.runInContext(bmCode, bmSb);

  assert.equal(bmSb.buildMemberEduCandidatesFromStep7('ক্লাস ১-৫ এর মধ্যে')[0], '৫ম/পিইসি/ইবতেদায়ী');
  assert.equal(bmSb.buildMemberEduCandidatesFromStep7('নিরক্ষর')[0], 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি');
  assert.equal(bmSb.validatePortalBrcValue('201601011234567', '2016-01-01').ok, false);
  assert.equal(bmSb.validatePortalBrcValue('20150101123456789', '2016-01-01').ok, false);
  assert.equal(bmSb.validatePortalBrcValue('20160101123456789', '2016-01-01').ok, true);

  const preHus = bmSb.normalizePreloadedMemberRecord({ relation: 'স্বামী', maritalStatus: 'অবিবাহিত', age: 17 });
  assert.equal(preHus.maritalStatus, 'বিবাহিত');
  assert.equal(preHus.gender, 'পুরুষ');

  assert.match(bmSrc, /function syncTab5EduFromMemberCard\(/);
  assert.match(bmSrc, /function validateAndRenderBrcWarningInScope\(/);
  assert.match(bmSrc, /জন্মনিবন্ধন নম্বর/);
});

test('Cross-applicant data isolation: unclaimed room/portal doc mismatch guard, session cache reset on claim, remote refresh refill, extra-card warning, heartbeat & Clone App manual NID guard', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const oaApp = readRepoFile('public/online-application-family-card/app.js');

  const bmCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'isValidCalendarDate',
    'standardizeDate',
    'getCanonicalDocVariants',
    'docVariantsOverlap',
    'getVisiblePortalDocDigits',
    'doesPortalDocMatchCandidate',
  ]);
  let mockFid = '';
  let mockVisibleDoc = '';
  const bmSb = createSandbox({
    FC_FIELD_SPECS: { docNid: ['nid'], docBrc: ['brc'] },
    scrapeFamilyId: () => mockFid,
    collectTabFieldEntries: () => [{ id: 'doc', value: mockVisibleDoc }],
    findEntryByKeywords: (entries) => (entries[0]?.value ? { value: entries[0].value } : null),
    document: { querySelector: (sel) => (sel === '[data-family-card-tab="0"]' ? {} : null) },
  });
  vm.runInContext(bmCode, bmSb);

  // Empty portal allows candidate
  assert.equal(bmSb.doesPortalDocMatchCandidate({ nid_number: '1234567890' }).ok, true);

  // Different Family ID is blocked
  mockFid = '9981005178';
  assert.deepEqual(
    bmSb.doesPortalDocMatchCandidate({ family_id: '1112223334', nid_number: '1234567890' }).reason,
    'family_id_mismatch'
  );

  // Different visible NID on portal is blocked
  mockFid = '';
  mockVisibleDoc = '9876543210';
  const docMismatch = bmSb.doesPortalDocMatchCandidate({ nid_number: '1234567890' });
  assert.equal(docMismatch.ok, false);
  assert.equal(docMismatch.reason, 'doc_mismatch');

  // Matching 13-digit vs 17-digit (with birth year) is allowed
  mockVisibleDoc = '19901234567890123';
  assert.equal(bmSb.doesPortalDocMatchCandidate({ nid_number: '1234567890123', dob: '1990-05-12' }).ok, true);

  // Structural verification of all 6 isolation guards
  assert.match(bmSrc, /if \(roomAutoFillEnabled && msg\.type === 'nid_data' && msg\.payload\)[\s\S]{0,600}doesPortalDocMatchCandidate\(msg\.payload\)/);
  assert.match(bmSrc, /resetPortalSessionCaches\(\{ clearGps: false \}\);[\s\S]{0,300}saveActiveLockedApp\(appObj\);/);
  assert.match(bmSrc, /if \(Number\(freshApp\.updatedAtMs \|\| 0\) > prevUpdatedAtMs\)[\s\S]{0,300}activeStepDoneFlags/);
  assert.match(bmSrc, /id\s*=\s*'fc-s6-extra-cards-warn'/);
  assert.match(bmSrc, /lastClaimHeartbeatAppId\s*!==\s*activeLockedApp\.appId/);
  assert.match(bmSrc, /unclaimedPortalMatch\.ok/);
  assert.match(bmSrc, /function showSwitchActiveAppGuardModal\(/);
  assert.match(bmSrc, /async function releaseActiveAppForLater\(/);
  assert.match(bmSrc, /id\s*=\s*'fc-s3-stale-media-warn'/);
  assert.match(oaApp, /const handleManualPrimaryDocChange\s*=\s*\(\)\s*=>/);
  assert.match(oaApp, /btnResetForNewTypedNid/);
  assert.match(oaApp, /const hasPreviousAppState = Boolean\(/);
});

test('bookmarklet supports Migrated Application (halnagad-tab-pane & identity block) DOM parity', () => {
  const bmSrc = fs.readFileSync(path.join(ROOT, 'bookmarklet', 'bookmarklet.js'), 'utf8');

  const extractFn = (name) => {
    const start = bmSrc.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `Expected function ${name} in bookmarklet.js`);
    let depth = 0;
    let inBrace = false;
    for (let i = start; i < bmSrc.length; i++) {
      const ch = bmSrc[i];
      if (ch === '{') { depth++; inBrace = true; }
      else if (ch === '}') { depth--; if (inBrace && depth === 0) return bmSrc.slice(start, i + 1); }
    }
    throw new Error(`Unclosed function ${name}`);
  };

  const halnagadConstMatch = bmSrc.match(/const HALNAGAD_HEADING_TO_TAB\s*=\s*\[[\s\S]*?\];/);
  assert.ok(halnagadConstMatch, 'HALNAGAD_HEADING_TO_TAB constant must exist');

  const makePane = (headingText, visible = false, fileCount = 0) => {
    const attrs = {};
    return {
      style: { display: visible ? '' : 'none', visibility: '' },
      hidden: false,
      isConnected: true,
      textContent: headingText || (fileCount ? 'ছবি স্বাক্ষর বাড়ির ছবি' : ''),
      hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k] || null,
      querySelector: (sel) => (sel.includes('h3') && headingText ? { textContent: headingText } : null),
      querySelectorAll: (sel) => (sel === 'input[type="file"]' ? new Array(fileCount).fill({}) : [])
    };
  };

  const panes = [
    makePane('ছবি *', false, 3),
    makePane('ব্যক্তিগত তথ্য', false, 0),
    makePane('যোগাযোগের তথ্য', false, 0),
    makePane('ফ্যামিলি কার্ড তথ্য', false, 0),
    makePane('ব্যাংক তথ্য', false, 0),
    makePane('নমিনীর তথ্য', false, 0),
    makePane('যোগ্যতার অন্যান্য তথ্য', true, 0),
    makePane('ফ্যামিলি সদস্য', false, 0),
    makePane('অর্থ ব্যবহার', false, 0),
    makePane('সম্মতি ও ঘোষণা', false, 0)
  ];

  const identityBlock = {
    querySelectorAll: (sel) => {
      if (sel !== '.halnagad-identity-item') return [];
      const mkItem = (lbl, val) => ({
        textContent: `${lbl} ${val}`,
        querySelector: (q) => (q.includes('first-child') ? { textContent: lbl } : { textContent: val })
      });
      return [
        mkItem('নাম (বাংলা)', 'মোছাঃ ছাকিরন নেছা'),
        mkItem('নাম (ইংরেজি)', 'MST. SAKIRON NESA'),
        mkItem('লিঙ্গ', 'নারী'),
        mkItem('এনআইডি নম্বর', '৫৫১২৯১২২৮৭'),
        mkItem('জন্ম তারিখ', '০২ জানু ১৯৩৭')
      ];
    }
  };

  const mockDoc = {
    querySelector: (sel) => {
      if (sel === '.halnagad-identity-block') return identityBlock;
      if (sel.includes('.halnagad-tab-pane')) return panes[0];
      const m = sel.match(/^\[data-family-card-tab="([^"]+)"\]$/);
      if (m) return panes.find(p => p.getAttribute('data-family-card-tab') === m[1]) || null;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '.halnagad-tab-pane') return panes;
      const m = sel.match(/^\[data-family-card-tab="([^"]+)"\]$/);
      if (m) return panes.filter(p => p.getAttribute('data-family-card-tab') === m[1]);
      return [];
    }
  };

  const sandbox = vm.createContext({
    document: mockDoc,
    normalizeBn: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    normalizeDigits: (s) => String(s || '').replace(/[০-৯]/g, d => '0123456789'['০১২৩৪৫৬৭৮৯'.indexOf(d)]),
    collectTabFieldEntries: () => [],
    findEntryByKeywords: () => null,
    FC_FIELD_SPECS: { docNid: [], docBrc: [] }
  });

  const script = [
    halnagadConstMatch[0],
    extractFn('isPanelActiveVisible'),
    extractFn('syncHalnagadTabAttributes'),
    extractFn('getPortalTabPanel'),
    extractFn('isPortalSurveyFormVisible'),
    extractFn('scrapeHalnagadIdentityBlock'),
    extractFn('getVisiblePortalDocDigits')
  ].join('\n');
  vm.runInContext(script, sandbox);

  assert.equal(sandbox.isPortalSurveyFormVisible(), true);
  assert.equal(panes[0].getAttribute('data-family-card-tab'), '9');
  assert.equal(panes[1].getAttribute('data-family-card-tab'), '1');
  assert.equal(panes[2].getAttribute('data-family-card-tab'), '2');
  assert.equal(panes[3].getAttribute('data-family-card-tab'), '3');
  assert.equal(panes[4].getAttribute('data-family-card-tab'), '4');
  assert.equal(panes[5].getAttribute('data-family-card-tab'), '8');
  assert.equal(panes[6].getAttribute('data-family-card-tab'), '5');
  assert.equal(panes[7].getAttribute('data-family-card-tab'), '6');
  assert.equal(panes[8].getAttribute('data-family-card-tab'), '10');
  assert.equal(panes[9].getAttribute('data-family-card-tab'), '11');

  const activeTab5 = sandbox.getPortalTabPanel('5');
  assert.equal(activeTab5, panes[6]);
  assert.equal(sandbox.isPanelActiveVisible(activeTab5), true);

  const idInfo = sandbox.scrapeHalnagadIdentityBlock();
  assert.equal(idInfo.nameBn, 'মোছাঃ ছাকিরন নেছা');
  assert.equal(idInfo.nameEn, 'MST. SAKIRON NESA');
  assert.equal(idInfo.docNumber, '5512912287');
  assert.equal(sandbox.getVisiblePortalDocDigits(null, panes[1]), '5512912287');

  assert.match(bmSrc, /'3':\s*\[[^\]]*'ফ্যামিলি কার্ড তথ্য'/);
  assert.match(bmSrc, /'9':\s*\[[^\]]*'ছবি ও স্বাক্ষর'/);
  assert.match(bmSrc, /scopeFileInputs\[slotIdx\]/);
});

test('Bookmarklet Hang Fix, DB Full Load & Clone App Paginated Date/Time Work History', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');

  // 1. Bookmarklet anti-hang / anti-recursion invariants
  const getTabMatch = bmSrc.match(/function getPortalTabPanel\([\s\S]*?\n  \}/);
  assert.ok(getTabMatch, 'getPortalTabPanel must exist');
  assert.ok(!getTabMatch[0].includes('checkPortalDraftAndMemberDbProtections'), 'getPortalTabPanel must NOT recursively invoke checkPortalDraftAndMemberDbProtections');

  const dbProtMatch = bmSrc.match(/async function checkPortalDraftAndMemberDbProtections\([\s\S]*?\n  \}/);
  assert.ok(dbProtMatch, 'checkPortalDraftAndMemberDbProtections must exist');
  assert.ok(dbProtMatch[0].includes('isCheckingDbProtections'), 'checkPortalDraftAndMemberDbProtections must have re-entrancy lock');
  assert.ok(dbProtMatch[0].includes('collectLightweightPortalDocDigits'), 'checkPortalDraftAndMemberDbProtections must use lightweight doc extractor');
  assert.ok(!dbProtMatch[0].includes('buildMergedBookmarkletPayload'), 'checkPortalDraftAndMemberDbProtections must NOT invoke heavy buildMergedBookmarkletPayload');

  const tqRenderMatch = bmSrc.match(/function renderTopQueueBar\([\s\S]*?\n  function /);
  assert.ok(tqRenderMatch && tqRenderMatch[0].includes('lastTopQueueSupBadgeCheckMs'), 'renderTopQueueBar must throttle/cache supervisor audit badge');
  assert.match(bmSrc, /limit=(?:150|500)&lite=1/, 'Bookmarklet loads paginated lite DB applications per room poll');
  assert.match(bmSrc, /data-tq-filter="draft"/, 'Bookmarklet queue bar exposes draft filter chip');
  assert.match(bmSrc, /observer\.takeRecords\(\)/, 'runPortalAutomations flushes own DOM mutations via observer.takeRecords()');

  // 2. Worker & Server /api/applications pagination + date/status/search filtering runtime test
  assert.match(workerSrc, /pagination:\s*\{/);
  assert.match(srvSrc, /pagination:\s*\{/);

  const seededApps = {};
  const baseDay1 = Date.UTC(2026, 11, 21, 9, 30, 0);
  const baseDay2 = Date.UTC(2026, 11, 20, 14, 15, 0);
  const statuses = ['queued', 'in_progress', 'needs_fix', 'submitted', 'draft'];
  for (let i = 0; i < 32; i++) {
    const st = statuses[i % statuses.length];
    const ts = (i < 18 ? baseDay1 : baseDay2) + (i * 60000);
    const id = `APP_77000000${String(i).padStart(2, '0')}`;
    seededApps[id] = {
      appId: id,
      app_id: id,
      canonicalDocNumber: `77000000${String(i).padStart(2, '0')}`,
      canonical_doc_number: `77000000${String(i).padStart(2, '0')}`,
      applicantNameBn: `আবেদনকারী ${i + 1}`,
      queueStatus: st,
      queue_status: st,
      collectorName: i % 2 === 0 ? 'সজীব' : 'রহিম',
      roomCode: 'FC-101',
      room_code: 'FC-101',
      createdAtMs: ts - 120000,
      updatedAtMs: ts,
      submittedAtMs: st === 'submitted' ? ts : 0,
      payload: { step1: { docNumber: `77000000${String(i).padStart(2, '0')}` } }
    };
  }
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const pagR2 = createMockR2Bucket({ 'indexes/apps_summary.json': { apps: seededApps } });
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: pagR2, ASSETS: { fetch: async () => new Response('ok') } };

  const p1Res = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&status=all&page=1&limit=10&lite=1'), wEnv, {});
  const p1 = await p1Res.json();
  assert.equal(p1.success, true);
  assert.equal(p1.applications.length, 10);
  assert.equal(p1.pagination.totalItems, 32);
  assert.equal(p1.pagination.totalPages, 4);
  assert.equal(p1.pagination.hasNext, true);
  assert.equal(p1.pagination.hasPrev, false);
  assert.equal(p1.summary.total, 32);
  assert.ok(p1.summary.draft >= 6 && p1.summary.submitted >= 6);
  assert.deepEqual(p1.summary.availableDates, ['2026-12-21', '2026-12-20']);

  const p4Res = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&status=all&page=4&limit=10&lite=1'), wEnv, {});
  const p4 = await p4Res.json();
  assert.equal(p4.applications.length, 2);
  assert.equal(p4.pagination.page, 4);
  assert.equal(p4.pagination.hasNext, false);
  assert.equal(p4.pagination.hasPrev, true);

  const draftRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&status=draft&date=2026-12-20&page=1&limit=25'), wEnv, {});
  const draftJson = await draftRes.json();
  assert.ok(draftJson.applications.length > 0);
  assert.ok(draftJson.applications.every((a) => a.queueStatus === 'draft'));

  // 3. Clone App Work History UI & Date/Time Pagination checks
  for (const [fKey, fLabel] of [
    ['all', 'সব'],
    ['queued', '⏳ কিউ'],
    ['in_progress', '✍️ এন্ট্রি চলছে'],
    ['needs_fix', '⚠️ সংশোধন'],
    ['submitted', '✅ শেষ'],
    ['draft', '📝 ড্রাফট']
  ]) {
    assert.ok(cloneHtml.includes(`data-q-filter="${fKey}"`), `Clone App must have ${fKey} filter button`);
    assert.ok(cloneHtml.includes(fLabel), `Clone App filter must display "${fLabel}"`);
  }
  assert.match(cloneHtml, /id="oaQueuePagination"/);
  assert.match(cloneHtml, /id="btnQueuePrevPage"/);
  assert.match(cloneHtml, /id="btnQueueNextPage"/);
  assert.match(cloneHtml, /id="oaQueueDateFilter"/);
  assert.match(cloneHtml, /id="oaQueueSearch"/);
  assert.match(cloneJs, /function formatCloneDhakaDateTime\(/);
  assert.match(cloneJs, /oa-queue-date-group/);
  assert.match(cloneCss, /\.oa-queue-pagination\s*\{/);
});

test('Bookmarklet Read-Only Data Lock, Status-Only API Access & Applicant NID Protection', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');

  // 1. Bookmarklet client locks
  assert.match(bmSrc, /'x-fc-client':\s*'bookmarklet'/);
  assert.ok(!bmSrc.includes('function readSupervisorInputsIntoApp') && !bmSrc.includes('readSupervisorInputsIntoApp('), 'Bookmarklet supervisor must NOT edit activeLockedApp.payload');
  assert.match(bmSrc, /readonly disabled title="লক করা আছে/);
  assert.match(bmSrc, /id="fc-sup-btn-open-clone"/);
  assert.match(bmSrc, /id="fc-sup-btn-needs-fix"/);
  assert.match(bmSrc, /step2DocLocked/);
  assert.match(bmSrc, /isVerifiedPortal0/);
  const completeFn = bmSrc.match(/async function completeActiveLockedApp\([\s\S]*?\n  \}/);
  assert.ok(completeFn && !completeFn[0].includes('payload: bk'), 'completeActiveLockedApp must only send status, not payload edits');
  const directSubFn = bmSrc.match(/async function syncDirectPortalSubmissionToQueue\([\s\S]*?\n  \}/);
  assert.ok(directSubFn && !directSubFn[0].includes("action: 'upsert'"), 'syncDirectPortalSubmissionToQueue must NEVER upsert/overwrite DB applications');

  // 2. Worker /api/applications enforces bookmarklet status-only access (rejects upsert/data edits with 403)
  assert.match(srvSrc, /isBookmarkletClient && !STATUS_ONLY_ACTIONS\.has\(action\)/);
  const seededApp = {
    appId: 'APP_19881234567890123',
    app_id: 'APP_19881234567890123',
    canonicalDocNumber: '19881234567890123',
    canonical_doc_number: '19881234567890123',
    applicantNameBn: 'মোছাঃ আমেনা',
    queueStatus: 'queued',
    queue_status: 'queued',
    roomCode: 'FC-101',
    room_code: 'FC-101',
    payload: { step1: { docNumber: '19881234567890123' }, step2: { nameBn: 'মোছাঃ আমেনা' } }
  };
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const lockR2 = createMockR2Bucket({ 'indexes/apps_summary.json': { apps: { [seededApp.appId]: seededApp } } });
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: lockR2, ASSETS: { fetch: async () => new Response('ok') } };

  // Upsert from bookmarklet must be blocked (403)
  const upsertRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-fc-client': 'bookmarklet' },
    body: JSON.stringify({
      action: 'upsert',
      source: 'bookmarklet',
      canonical_doc_number: '9999999999',
      payload: { step1: { docNumber: '9999999999' } }
    })
  }), wEnv, {});
  assert.equal(upsertRes.status, 403);
  const upsertJson = await upsertRes.json();
  assert.equal(upsertJson.readOnly, true);

  // Status-only 'submitted' from bookmarklet succeeds, updates status/govFamilyId ONLY, and ignores tampered payload
  const subRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-fc-client': 'bookmarklet' },
    body: JSON.stringify({
      action: 'submitted',
      source: 'bookmarklet',
      appId: seededApp.appId,
      govFamilyId: '55443322',
      payload: { step1: { docNumber: '9999999999' }, step2: { nameBn: 'TAMPERED' } }
    })
  }), wEnv, {});
  assert.equal(subRes.status, 200);
  const subJson = await subRes.json();
  assert.equal(subJson.application.queueStatus, 'submitted');
  assert.equal(subJson.application.govFamilyId, '55443322');
  assert.equal(subJson.application.canonicalDocNumber, '19881234567890123');
  assert.equal(subJson.application.payload.step1.docNumber, '19881234567890123');
  assert.equal(subJson.application.payload.step2.nameBn, 'মোছাঃ আমেনা');
});

test('Bookmarklet API Connectivity (CORS x-fc-client, Auth Headers) & Persistent Browser Key/Data Storage', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Worker CORS preflight allows x-fc-client & Server proxy forwards x-fc-client
  assert.match(workerSrc, /'Access-Control-Allow-Headers':[^;\n]*x-fc-client/);
  assert.match(srvSrc, /'x-fc-client'/);

  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const optRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101', {
    method: 'OPTIONS',
    headers: { Origin: 'https://fc.bhata.gov.bd', 'Access-Control-Request-Headers': 'x-fc-client, x-fc-room, x-device-session' }
  }), { ASSETS: { fetch: async () => new Response('ok') } }, {});
  assert.equal(optRes.status, 204);
  assert.match(optRes.headers.get('Access-Control-Allow-Headers') || '', /x-fc-client/);

  // 2. All bookmarklet /api/cards & /api/ocr-nid calls use fetchBookmarkletApi (no unauthenticated bare fetch)
  assert.doesNotMatch(bmSrc, /fetch\(`\$\{CARDS_API_BASE\}\?fid=/);
  assert.doesNotMatch(bmSrc, /fetch\(`\$\{CARDS_API_BASE\}\?nid=/);
  assert.doesNotMatch(bmSrc, /await fetch\('https:\/\/familycard-10n\.pages\.dev\/api\/ocr-nid'/);

  // 3. Browser persistent storage for keys, tokens, queue cache, locked app & IndexedDB bm_kv/bm_apps
  assert.match(bmSrc, /const FC_OFFLINE_IDB_VERSION = 2;/);
  assert.match(bmSrc, /objectStoreNames\.contains\('bm_kv'\)/);
  assert.match(bmSrc, /objectStoreNames\.contains\('bm_apps'\)/);
  assert.match(bmSrc, /ROOM_TOKEN_STORAGE_PREFIX = 'fc_bm_room_token_v1:'/);
  assert.match(bmSrc, /QUEUE_CACHE_STORAGE_PREFIX = 'fc_bm_queue_cache_v1:'/);
  assert.match(bmSrc, /localStorage\.setItem\(ACTIVE_APP_SESSION_KEY/);
  assert.match(bmSrc, /id="fc-tq-conn-banner"/);
  assert.match(bmSrc, /id="fc-bm-server-conn-card"/);
  assert.match(bmSrc, /async function hydrateBmBrowserStorageOnBoot\(/);
});

test('Page-Scoped AI Supervisor & Auto-Fixer across Worker, Clone App, and Bookmarklet', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Worker /api/supervisor-review scopes blockers, warnings, auto_fixes & score to requested step
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', ASSETS: { fetch: async () => new Response('ok') } };

  const multiErrorPayload = {
    step1: { docType: 'nid', docNumber: '1234567890', dob: '1990-01-01', gender: 'পুরুষ' },
    step2: { nameBn: '', mobile: '000', religion: 'হিন্দু' },
    step4: { village: '' },
    step5: { totalMembers: 9, maleCount: 0, femaleCount: 0, transCount: 0 },
    step9_members: [{ nameBn: 'পুত্র', religion: 'ইসলাম', occupation: 'বেসরকারি চাকরি', govtJob: 'হ্যাঁ' }],
    step10_money: { food: 100 }
  };

  const step1Res = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ payload: multiErrorPayload, context: { mode: 'clone', step: 1 } })
  }), wEnv, {});
  assert.equal(step1Res.status, 200);
  const step1Json = await step1Res.json();
  assert.equal(step1Json.scoped_step, 1);
  assert.ok(step1Json.blockers.every((b) => b.step === 1), 'Step 1 supervisor must NOT leak blockers from Steps 2..10');
  assert.ok(step1Json.warnings.every((w) => w.step === 1), 'Step 1 supervisor must NOT leak warnings from Steps 2..10');
  assert.deepEqual(Object.keys(step1Json.auto_fixes), ['step1'], 'Step 1 auto_fixes must ONLY contain step1');
  assert.equal(step1Json.auto_fixes.step1.gender, 'নারী');

  // Clean Step 1 should get 100 score even when Steps 2..10 have errors!
  const cleanStep1Payload = { ...multiErrorPayload, step1: { docType: 'nid', docNumber: '1234567890', dob: '1990-01-01', gender: 'নারী' } };
  const cleanStep1Res = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ payload: cleanStep1Payload, context: { mode: 'clone', step: 1 } })
  }), wEnv, {});
  const cleanStep1Json = await cleanStep1Res.json();
  assert.equal(cleanStep1Json.approval_score, 100);
  assert.equal(cleanStep1Json.blockers.length, 0);

  // Step 9 audit only returns Step 9 issues and step9_members auto_fixes
  const step9Res = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({ payload: multiErrorPayload, context: { mode: 'clone', step: 9 } })
  }), wEnv, {});
  const step9Json = await step9Res.json();
  assert.equal(step9Json.scoped_step, 9);
  assert.ok(step9Json.blockers.length > 0 && step9Json.blockers.every((b) => b.step === 9));
  assert.deepEqual(Object.keys(step9Json.auto_fixes), ['step9_members']);
  assert.match(srvSrc, /scoped_step:\s*targetStep/);

  // 2. Clone App: supervisor UI & AI removed from Clone App; MFS moved after mobile; essential validation retained
  assert.ok(!cloneHtml.includes('id="oaPmtGateSection"'));
  assert.doesNotMatch(cloneJs, /function renderClonePmtGate\(/);
  assert.doesNotMatch(cloneJs, /\/api\/supervisor-review/);
  assert.match(cloneJs, /function validateCloneFormEssentials\(/);

  // 3. Bookmarklet: page selector, active portal tab detection, step-scoped AI supervisor & portal-only auto-fix (keeps DB lock intact)
  assert.match(bmSrc, /id="fc-sup-page-pills"/);
  assert.match(bmSrc, /id="fc-sup-btn-autofix-portal"/);
  assert.match(bmSrc, /function getActivePortalStepNumber\(/);
  assert.match(bmSrc, /function scopeBmAuditToStep\(/);
  assert.match(bmSrc, /async function applyBmPageAutoFixToPortal\(/);
  assert.match(bmSrc, /step:\s*targetStep \|\| null/);
  assert.match(bmSrc, /🤖 AI সুপারভাইজার:/);
  assert.ok(!bmSrc.includes('readSupervisorInputsIntoApp'), 'Bookmarklet read-only DB lock remains enforced');
});

test('Clone App Real-User Audit Fixes: DOM IDs, showOaToast scope, Step 5/6/8/11 domain rules, wizard view transitions, draft overwrite 409 & sequence diagram', async () => {
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');
  const dagJs = readRepoFile('public/online-application-family-card/household_dag.js');
  const srvJs = readRepoFile('server/server.js');
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const archMd = readRepoFile('docs/ARCHITECTURE.md');

  // 1. Zero missing DOM IDs in clone app JS vs HTML, no undefined showToast(), hoisted showOaToast()
  const htmlIds = new Set([...cloneHtml.matchAll(/\bid=['"]([^'"]+)['"]/g)].map((m) => m[1]));
  const jsDynIds = new Set([...cloneJs.matchAll(/\bid=['"]([^'"]+)['"]/g)].map((m) => m[1]));
  const refIds = [...new Set([...cloneJs.matchAll(/(?:\$\(|getElementById\()['"]([^'"]+)['"]\)/g)].map((m) => m[1]))];
  const missingIds = refIds.filter((id) => !htmlIds.has(id) && !jsDynIds.has(id));
  assert.deepEqual(missingIds, [], `Clone app JS references missing HTML IDs: ${missingIds.join(', ')}`);
  assert.doesNotMatch(cloneJs, /\bshowToast\s*\(/, 'Undefined showToast() must not be called');
  const toastDefIdx = cloneJs.indexOf('function showOaToast(');
  const initDefIdx = cloneJs.indexOf('function init()');
  assert.ok(toastDefIdx > 0 && toastDefIdx < initDefIdx, 'showOaToast must be defined at outer IIFE scope before init()');

  // 2. Room code consistency (FC-101) and banner/wizard CSS fixes
  assert.match(cloneHtml, /id="oaRoomCode"[^>]*value="FC-101"/);
  assert.match(cloneJs, /localStorage\.getItem\(STORAGE_KEYS\.room\)\s*\|\|\s*'FC-101'/);
  assert.match(cloneHtml, /id="s5Male"[^>]*value="0"[\s\S]*id="s5Female"[^>]*value="1"[\s\S]*id="s5Total"[^>]*value="1"/);
  assert.match(cloneCss, /\.oa-wrap\[data-wizard-view="steps"\]\s*\.oa-step-card\.oa-wizard-active:not\(\.collapsed\)\s*\.oa-step-body\s*\{\s*display:\s*flex;/);
  assert.match(cloneCss, /#s2AutoIdentityWrap\.is-collapsed\s*\{\s*display:\s*none\s*!important;/);
  assert.match(cloneJs, /window\.__oaActivateStepCard\(document\.querySelector\('\.oa-step-card\[data-step="1"\]'\)\)/);
  assert.doesNotMatch(cloneJs, /ইউনিয়ন\/পল্লী এলাকায়/);
  assert.doesNotMatch(cloneJs, /s8Fix\.lpgUsage\s*=\s*'১টি সিলিন্ডার/);

  // 3. Unit execution: infant isStudent, Step 11 ward note, Step 8 LPG fix, duplicate blockers, empty s8Location
  const dagCtx = createSandbox({});
  vm.runInContext(dagJs, dagCtx);
  const elements = new Map();
  const makeEl = (id, val = '', opts = []) => {
    const el = {
      id,
      value: val,
      checked: id === 's12Consent' || id === 's4PermSame',
      dataset: {},
      style: {},
      className: '',
      textContent: '',
      innerHTML: '',
      options: opts.map((o) => ({ value: o, textContent: o })),
      classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => []
    };
    if (opts.length) {
      let _v = opts.includes(val) ? val : '';
      Object.defineProperty(el, 'value', {
        get: () => _v,
        set: (nv) => { _v = opts.includes(String(nv)) ? String(nv) : ''; }
      });
    }
    elements.set(id, el);
    return el;
  };
  makeEl('s1DocType', 'nid', ['nid', 'birth_certificate']);
  makeEl('s1DocNumber', '8743033825');
  makeEl('s1Dob', '1990-05-15');
  makeEl('s1Gender', 'নারী', ['নারী', 'পুরুষ', 'হিজড়া']);
  makeEl('s2NameBn', 'নুরজাহান বেগম');
  makeEl('s2NameEn', 'NURJAHAN BEGUM');
  makeEl('s2FatherBn', 'রহিম');
  makeEl('s2FatherEn', '');
  makeEl('s2MotherBn', 'আমেনা');
  makeEl('s2MotherEn', '');
  makeEl('s2SpouseBn', '');
  makeEl('s2SpouseEn', '');
  makeEl('s2Marital', 'বিবাহিত', ['বিবাহিত', 'অবিবাহিত', 'বিধবা', 'তালাকপ্রাপ্ত', 'পরিত্যক্ত', 'বিপত্নীক']);
  makeEl('s2Religion', 'ইসলাম', ['ইসলাম', 'হিন্দু', 'বৌদ্ধ', 'খ্রিস্টান', 'অন্যান্য']);
  makeEl('s2Mobile', '01712345678');
  makeEl('s2Age', '');
  makeEl('s4Division', 'ঢাকা');
  makeEl('s4District', 'রাজবাড়ী');
  makeEl('s4AreaType', 'উপজেলা');
  makeEl('s4Upazila', 'পাংশা');
  makeEl('s4SubLocation', 'ইউনিয়ন');
  makeEl('s4Union', 'কলিমহর');
  makeEl('s4Ward', 'ওয়ার্ড নং ০৭');
  makeEl('s4Postcode', '7721');
  makeEl('s4Village', 'বসাকুষ্টিয়া');
  makeEl('s4PermVillage', 'বসাকুষ্টিয়া');
  makeEl('s4PermPostcode', '7721');
  makeEl('s4PermSame', '');
  makeEl('s5Male', '0');
  makeEl('s5Female', '1');
  makeEl('s5Trans', '0');
  makeEl('s5AbroadMale', '0');
  makeEl('s5AbroadFemale', '0');
  makeEl('s5AbroadTrans', '0');
  makeEl('s5Total', '1');
  makeEl('s5Mfs', 'নগদ', ['নগদ', 'বিকাশ', 'রকেট', 'উপায়', 'না', 'প্রযোজ্য নয়']);
  makeEl('s5Training', 'না', ['না', 'হ্যাঁ']);
  makeEl('s6AccountType', 'এমএফএস', ['ব্যাংক অ্যাকাউন্ট', 'এমএফএস']);
  makeEl('s6Ownership', 'নিজ', ['নিজ', 'স্বামী', 'স্ত্রী']);
  makeEl('s6BankName', 'নগদ');
  makeEl('s6Branch', '');
  makeEl('s6AccountNumber', '01712345678');
  makeEl('s6Email', '');
  makeEl('s7NomNameBn', '');
  makeEl('s7NomNameEn', '');
  makeEl('s7NomRelation', 'স্বামী', ['স্বামী', 'স্ত্রী']);
  makeEl('s7NomDocType', 'nid', ['nid', 'birth_certificate']);
  makeEl('s7NomDoc', '');
  makeEl('s7NomDob', '');
  makeEl('s7NomMobile', '');
  makeEl('s8Ethnic', 'না');
  makeEl('s8Location', 'ইউনিয়ন/পল্লী এলাকায়', ['ইউনিয়ন/পল্লী এলাকায়', 'পৌরসভা এলাকায়', 'সিটি কর্পোরেশন এলাকায়']);
  makeEl('s8Ownership', 'নিজস্ব');
  makeEl('s8Rooms', '2');
  makeEl('s8Children', '০', ['০', '১', '২', '৩', '৪', '৫+']);
  makeEl('s8HeadEdu', 'নিরক্ষর', ['নিরক্ষর', 'ক্লাস ১-৫ এর মধ্যে']);
  makeEl('s8SpouseEdu', 'নিরক্ষর', ['নিরক্ষর', 'স্বামী নেই/ প্রযোজ্য নয়']);
  makeEl('s8TotalLand', '০.৫০ একর বা তার কম');
  makeEl('s8Kitchen', 'হ্যাঁ');
  makeEl('s8Dining', 'না');
  makeEl('s8Roof', 'টিন/কাঠ');
  makeEl('s8Wall', 'টিন/কাঠের', ['টিন/কাঠের', 'ইট/সিমেন্ট', 'মাটি/বাঁশ/বেড়া']);
  makeEl('s8Water', 'টিউবওয়েল');
  makeEl('s8Toilet', 'পিট/গর্ত');
  makeEl('s8Fuel', 'এলপিজি গ্যাস', ['খড়/পাতা/তুষ/ভূষি', 'কাঠ', 'এলপিজি গ্যাস', 'বিদ্যুৎ']);
  makeEl('s8LpgKg', '০ কেজি', ['০ কেজি', '১২ কেজি', '২৪ কেজি', '৩৬ কেজি', '৪৮ কেজি+']);
  makeEl('s8Electricity', 'জাতীয় গ্রিড');
  makeEl('s8Remittance', 'না');
  makeEl('s8Labor', 'কৃষি খাতে শ্রম');
  makeEl('s8Diesel', '০ কেজি');
  makeEl('s8SafetyNet', 'না');
  makeEl('s10Food', '600');
  makeEl('s10Health', '500');
  makeEl('s10Edu', '0');
  makeEl('s10Income', '1200');
  makeEl('s10Housing', '0');
  makeEl('s10Clothing', '200');
  makeEl('s10Debt', '0');
  makeEl('s10Savings', '0');
  makeEl('s10Other', '0');
  makeEl('s11Notes', '');
  makeEl('s11EntryUser', 'সজীব');
  makeEl('s11GpsDisplay', '');
  makeEl('s12Consent', '');
  makeEl('oaCollectorName', 'সজীব');
  makeEl('oaRoomCode', 'FC-101');
  makeEl('oaToast', '');
  makeEl('oaReadinessText', '');
  makeEl('oaFooterAppId', '');
  makeEl('badgeStep1', '');
  makeEl('badgeStep2', '');
  makeEl('badgeStep3', '');
  makeEl('badgeStep4', '');
  makeEl('badgeStep5', '');
  makeEl('badgeStep6', '');
  makeEl('badgeStep7', '');
  makeEl('badgeStep8', '');
  makeEl('badgeStep10', '');
  makeEl('badgeStep11', '');

  const unitCtx = createSandbox({
    location: { origin: 'http://localhost:3000', hostname: 'localhost', pathname: '/online-application-family-card/', search: '', hash: '' },
    navigator: { onLine: true },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    FC_HOUSEHOLD_DAG: dagCtx.FC_HOUSEHOLD_DAG,
    document: {
      hidden: false,
      body: { classList: { add() {}, remove() {} } },
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    }
  });
  unitCtx.window = unitCtx;
  unitCtx.globalThis = unitCtx;
  const instrumented = cloneJs.replace(
    /document\.addEventListener\('DOMContentLoaded',\s*init\);\s*\}\)\(\);\s*$/,
    `window.__UNIT__ = {
      inferScannedMemberDefaults, buildSmartStep11Note, collectFormPayload,
      validateCloneFormEssentials,
      syncSmartStep8Children, applyApplicationToForm,
      setMembers: (m) => { membersList = m; },
      setQueueState: (f, items = []) => { activeQueueFilter = f; queueItemsCache = items; }
    }; })();`
  );
  vm.runInContext(instrumented, unitCtx);
  const U = unitCtx.__UNIT__;

  const infantYr = new Date().getFullYear() - 3;
  const infMem = U.inferScannedMemberDefaults({
    name_bn: 'শিশু',
    dob: `${infantYr}-01-01`,
    gender: 'পুরুষ',
    doc_type: 'birth_certificate',
    doc_number: `${infantYr}0101123456789`
  }, { gender: 'নারী', maritalStatus: 'বিবাহিত', dob: '1990-05-15', age: '36' });
  assert.equal(infMem.isStudent, 'না', '0-4 year infant must never be inferred as student');

  const note = U.buildSmartStep11Note();
  assert.equal(note.includes('ওয়ার্ড ওয়ার্ড'), false, `Duplicate word in Step 11 note: ${note}`);

  U.setMembers([{ relation: 'পুত্র', dob: '2016-01-01', age: '10' }]);
  U.syncSmartStep8Children();
  assert.equal(elements.get('s8Children').value, '১');
  U.setMembers([]);
  U.syncSmartStep8Children();
  assert.equal(elements.get('s8Children').value, '০', 's8Children must reset to ০ when dependents are removed');

  elements.get('s5Male').value = '3';
  const badPayload = U.collectFormPayload();
  const rev = U.validateCloneFormEssentials(badPayload);
  assert.equal(rev.blockers.filter((b) => b.step === 5 && b.id === 'SUP-MEMBER-GENDER').length, 1);

  U.setQueueState('queued', [{ appId: 'APP_OTHER', queueStatus: 'queued' }]);
  assert.doesNotThrow(() => U.applyApplicationToForm({
    appId: 'APP_Q1',
    queueStatus: 'queued',
    payload: { step1: { docType: 'nid', docNumber: '1463045953', dob: '1992-01-01', gender: 'নারী' } }
  }, null), 'Opening queued app with queued filter active must not throw smCounts ReferenceError');

  // 4. Worker & Server guard against overwriting queued applications with draft
  const modBody = wrkJs.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const mockR2 = createMockR2Bucket({
    'indexes/apps_summary.json': {
      apps: {
        APP_8743033825: {
          appId: 'APP_8743033825',
          canonicalDocNumber: '8743033825',
          queueStatus: 'queued',
          roomCode: 'FC-101',
          collectorName: 'সজীব'
        }
      }
    }
  });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: mockR2, ASSETS: { fetch: async () => new Response('ok') } };
  const draftOverwriteRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      queue_status: 'draft',
      room_code: 'FC-101',
      payload: { step1: { docType: 'nid', docNumber: '8743033825', dob: '1990-05-15' } }
    })
  }), wEnv, {});
  assert.equal(draftOverwriteRes.status, 409, 'Draft save must not overwrite an existing queued application');
  assert.match(srvJs, /existingApp\.queueStatus === 'queued'\s*&&\s*queueStatus === 'draft'/);

  // 5. Updated Clone App sequence diagram in docs/ARCHITECTURE.md
  assert.match(archMd, /fc_device_session_v1:<room>/);
  assert.match(archMd, /action=needs_fix/);
  assert.match(archMd, /offline_outbox/);
});

test('Bookmarklet Real-User Audit Fixes: modal panes, scope/TDZ safety, z-index/HUD spacing, submit guard, and loader parity', () => {
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');
  const bmHtml = readRepoFile('bookmarklet/index.html');
  const bmCss = readRepoFile('bookmarklet/style.css');
  const loaderJs = readRepoFile('bookmarklet/loader.min.js');

  // 1. Modal tabs & panes match 1:1 with balanced divs inside modal.innerHTML
  const modalMatch = bmJs.match(/modal\.innerHTML\s*=\s*`([\s\S]*?)`;\s*document\.body\.appendChild\(modal\);/);
  assert.ok(modalMatch, 'Main bookmarklet modal HTML template must be appended to document.body');
  const tabs = [...modalMatch[1].matchAll(/data-bm-tab="([^"]+)"/g)].map((m) => m[1]);
  const panes = [...modalMatch[1].matchAll(/data-bm-pane="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['scan', 'supervisor', 'step2', 'trace', 'ai']);
  assert.deepEqual(panes, ['scan', 'supervisor', 'step2', 'trace', 'ai']);
  const cleanHtml = modalMatch[1].replace(/\$\{[^}]*\}/g, '');
  assert.equal((cleanHtml.match(/<div\b/gi) || []).length, (cleanHtml.match(/<\/div>/gi) || []).length, 'modal.innerHTML divs must be balanced');

  // 2. Shared helpers, outer-scope room connect/pair functions, and TDZ-safe async promises
  assert.ok(bmJs.indexOf('async function connectBmWithRoomToken(') < bmJs.indexOf('ensureChatModal()'), 'connectBmWithRoomToken must be in outer scope before AI tab handlers');
  assert.ok(bmJs.indexOf('async function promptAndRedeemPairingCode(') < bmJs.indexOf('ensureChatModal()'), 'promptAndRedeemPairingCode must be in outer scope before AI tab handlers');
  const sec8AndPreloadCode = extractDeclCode(bmJs, ['openPreloadedMembersModal', 'handleSection8Members']);
  assert.doesNotMatch(sec8AndPreloadCode, /\busedCards\.has\b/, 'usedCards typo must not remain in handleSection8Members or openPreloadedMembersModal');
  assert.doesNotMatch(bmJs, /\bsetModalTarget\b/, 'dead setModalTarget call must be replaced with setScanTarget');
  assert.doesNotMatch(bmJs, /\bsimpleBnToEnUpper\b/, 'dead simpleBnToEnUpper check must use transliterateBnToEn');
  for (const name of ['runPromise', 'runSec6', 'runSec7', 'runSec8']) {
    assert.match(bmJs, new RegExp(`let\\s+${name}\\s*=\\s*null;\\s*${name}\\s*=\\s*\\(async`), `${name} must be declared before async IIFE invocation to prevent TDZ`);
  }

  // 3. UI spacing, z-index, toast duration, polling visibility & copy fixes
  assert.match(bmJs, /\.fc-bm-toast\s*\{[^}]*z-index:\s*2147483647;/, 'Toast z-index must render above all fullscreen modals');
  assert.match(bmJs, /#fc-section3-hud\s*\{[^}]*bottom:\s*186px;/, 'Section 3 HUD must clear the expanded floating dock');
  assert.doesNotMatch(bmJs, /ফায়ারবেস ব্যাকআপ/, 'Dock toast must not contain stale Firebase label');
  assert.match(bmJs, /function showToast\(msg,\s*durationMs\s*=\s*4000\)/, 'showToast must honor durationMs');
  assert.match(bmJs, /openAssistantModalForTab\(\{\s*initialTab:\s*'supervisor'\s*\}\)/);
  assert.match(bmJs, /openAssistantModalForTab\(\{\s*initialTab:\s*'ai'\s*\}\)/);

  // 4. Unit test mergeScopedAutoFixes & clickPortalFinalSubmit (excludes draft/cancel buttons)
  const bmUnitCode = extractDeclCode(bmJs, ['mergeScopedAutoFixes', 'clickPortalFinalSubmit']);
  const bmCtx = createSandbox();
  vm.runInContext(bmUnitCode, bmCtx, { filename: 'bookmarklet_units.js' });
  const merged = bmCtx.mergeScopedAutoFixes(
    { step8_eligibility: { childrenCount: '১', headAge: '৩০-৪৫' } },
    { step8_eligibility: { rooms: '2' } }
  );
  assert.equal(merged.step8_eligibility.childrenCount, '১');
  assert.equal(merged.step8_eligibility.rooms, '2');

  let clickedLabel = '';
  const mockPanel = {
    querySelectorAll: () => [
      { disabled: false, getAttribute: () => null, textContent: 'চূড়ান্ত সাবমিট', click: () => { clickedLabel = 'চূড়ান্ত সাবমিট'; } },
      { disabled: false, getAttribute: () => null, textContent: 'খসড়া সংরক্ষণ', click: () => { clickedLabel = 'খসড়া সংরক্ষণ'; } }
    ]
  };
  assert.equal(bmCtx.clickPortalFinalSubmit(mockPanel), true);
  assert.equal(clickedLabel, 'চূড়ান্ত সাবমিট');

  // 5. Bookmarklet hub HTML/CSS & loader hardening
  assert.match(bmHtml, /৫-ট্যাব/);
  assert.doesNotMatch(bmHtml, /৪-ট্যাব/);
  assert.match(bmCss, /@media\s*\(max-width:\s*600px\),\s*\(pointer:\s*coarse\)\s*\{\s*\.drag-bar\s*\{\s*display:\s*none;\s*\}/);
  assert.match(loaderJs, /try\{c=localStorage\.getItem\(k\)\}catch\(e\)\{\}/, 'loader.min.js must wrap localStorage.getItem in try/catch');
});

test('Auto-Draft Sync, Draft Deletion, Pre-NID Migration & Clone App Updates', async () => {
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const srvJs = readRepoFile('server/server.js');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');

  // 1. Version parity & UI hooks
  assert.match(cloneJs, /const\s+CLONE_APP_VERSION\s*=\s*'3\.2\.0'/);
  assert.match(cloneHtml, /\/online-application-family-card\/app\.js\?v=3\.2\.0/);
  assert.match(cloneHtml, /\/online-application-family-card\/style\.css\?v=3\.2\.0/);
  assert.match(wrkJs, /cloneAppVersion:\s*'3\.2\.0'/);
  assert.match(srvJs, /cloneAppVersion:\s*'3\.2\.0'/);
  assert.match(cloneHtml, /id="oaStartDraftCard"/);
  assert.match(cloneHtml, /id="btnDeleteActiveDraft"/);
  assert.match(cloneHtml, /id="oaAutoDraftCloudToggle"/);
  assert.match(cloneHtml, /id="btnClearAllLocalDrafts"/);
  assert.match(cloneHtml, /id="oaAppUpdateBanner"/);
  assert.match(cloneJs, /scheduleCloudAutoDraftSync\(3000\)/);
  assert.match(cloneJs, /async\s+function\s+deleteApplicationDraft\(/);
  assert.match(cloneJs, /data-delete-app=/);

  // 2. Worker pre-NID draft -> NID draft migration + DELETE /api/applications guards & cleanup
  const modBody = wrkJs.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const mockR2 = createMockR2Bucket({});
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: mockR2, ASSETS: { fetch: async () => new Response('ok') } };

  // Create pre-NID auto-draft with media
  const resDraft1 = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      app_id: 'oa_temp_draft_1',
      queue_status: 'draft',
      room_code: 'FC-101',
      collector_name: 'সজীব',
      name_bn: 'রোকেয়া বেগম',
      media: { photoData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
      payload: { step2: { nameBn: 'রোকেয়া বেগম' } }
    })
  }), wEnv, {});
  assert.equal(resDraft1.status, 200);
  const jsonDraft1 = await resDraft1.json();
  assert.equal(jsonDraft1.application.appId, 'oa_temp_draft_1');

  // Migrate to NID-backed draft using replaces_draft_id (without resending media)
  const resDraft2 = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      app_id: 'APP_1990123456',
      replaces_draft_id: 'oa_temp_draft_1',
      queue_status: 'draft',
      room_code: 'FC-101',
      collector_name: 'সজীব',
      payload: {
        step1: { docType: 'nid', docNumber: '1990123456', dob: '1990-05-15' },
        step2: { nameBn: 'রোকেয়া বেগম' }
      }
    })
  }), wEnv, {});
  assert.equal(resDraft2.status, 200);
  const idxAfterMigrate = JSON.parse(await (await mockR2.get('indexes/apps_summary.json')).text());
  assert.equal(Boolean(idxAfterMigrate.apps.oa_temp_draft_1), false, 'Pre-NID draft must be deleted on NID transition');
  assert.equal(Boolean(idxAfterMigrate.apps.APP_1990123456), true);
  assert.equal(Boolean(await mockR2.get('apps/media/oa_temp_draft_1.json')), false, 'Old draft media must be removed');
  assert.equal(Boolean(await mockR2.get('apps/media/APP_1990123456.json')), true, 'Old draft media must migrate to new appId');

  // Seed a queued application to verify non-draft DELETE protection
  await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      queue_status: 'queued',
      room_code: 'FC-101',
      payload: { step1: { docType: 'nid', docNumber: '2222333344', dob: '1991-01-01' }, step2: { nameBn: 'করিম' } }
    })
  }), wEnv, {});

  const delQueuedRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?id=APP_2222333344&room=FC-101', {
    method: 'DELETE',
    headers: { 'x-fc-room': 'FC-101' }
  }), wEnv, {});
  assert.equal(delQueuedRes.status, 409, 'DELETE must refuse non-draft applications unless admin force');

  // Cross-room DELETE must return 404
  const delOtherRoomRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?id=APP_1990123456&room=FC-999', {
    method: 'DELETE',
    headers: { 'x-fc-room': 'FC-999' }
  }), wEnv, {});
  assert.equal(delOtherRoomRes.status, 404, 'Cross-room draft DELETE must return 404');

  // Valid draft DELETE clears index, doc, and media
  const delDraftRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?id=APP_1990123456&room=FC-101&collector_name=%E0%A6%B8%E0%A6%9C%E0%A7%80%E0%A6%AC', {
    method: 'DELETE',
    headers: { 'x-fc-room': 'FC-101' }
  }), wEnv, {});
  assert.equal(delDraftRes.status, 200);
  const delDraftJson = await delDraftRes.json();
  assert.equal(delDraftJson.deletedId, 'APP_1990123456');
  const idxAfterDelete = JSON.parse(await (await mockR2.get('indexes/apps_summary.json')).text());
  assert.equal(Boolean(idxAfterDelete.apps.APP_1990123456), false);
  assert.equal(Boolean(await mockR2.get('apps/docs/APP_1990123456.json')), false);
  assert.equal(Boolean(await mockR2.get('apps/media/APP_1990123456.json')), false);

  // Express server parity checks
  assert.match(srvJs, /app\.delete\('\/api\/applications'/);
  assert.match(srvJs, /replaces_draft_id/);
});

test('Bookmarklet Server-First Locked App Hydration (village/MFS/bank/step8 preserved before auto-fill), Bookmarklet-only AI Supervisor & Clone MFS after Mobile', () => {
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');

  // 1. Server-first locked app resolvers even when _manualOnlyMode === true and _customizedSteps === []
  const code = extractDeclCode(bmJs, [
    'normalizeDigits',
    'normalizeBn',
    'pickNonEmptyServerStr',
    'hydrateLockedAppServerFields',
    'resolveEffectiveStep4Config',
    'resolveEffectiveStep6Config'
  ]);
  const ctx = createSandbox({
    SAJIB_PORTAL_ADDRESS_DEFAULTS: {
      division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা',
      subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া'
    },
    getDefaultBankBranch: () => 'মাছপাড়া শাখা',
    getSavedAddressConfig: () => ({
      division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা',
      subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭', postcode: '7721', village: 'বসাকুষ্টিয়া',
      permSameDefault: true
    }),
    getSavedStep6Defaults: () => ({
      accountType: 'ব্যাংক অ্যাকাউন্ট', ownership: 'নিজ', bankName: 'সোনালী ব্যাংক', branchText: 'মাছপাড়া শাখা', mfsProvider: 'নগদ', email: ''
    })
  });
  vm.runInContext(code, ctx);

  // Server application with village from top-level/step4 & _manualOnlyMode: true + empty _customizedSteps
  const lockedServerApp = ctx.hydrateLockedAppServerFields({
    appId: 'APP_1122334455',
    village: 'দক্ষিণ খোর্দবসা',
    collectorName: 'আফ্রিদি',
    payload: {
      _manualOnlyMode: true,
      _customizedSteps: [],
      step2: { mobile: '01755443322', religion: 'হিন্দু' },
      step4: { village: 'দক্ষিণ খোর্দবসা', division: 'ঢাকা', district: 'রাজবাড়ী', postcode: '7721', permSame: true },
      step5: { mfsAccount: 'বিকাশ', totalMembers: 4 },
      step6: { accountType: 'এমএফএস', accountNumber: '01755443322' }
    }
  });
  const effS4 = ctx.resolveEffectiveStep4Config(lockedServerApp);
  assert.equal(effS4.village, 'দক্ষিণ খোর্দবসা', 'Bookmarklet must load server village even when _customizedSteps lacks step4');
  assert.equal(effS4.union, 'কলিমহর', 'Missing Step 4 fields on server still auto-fill from Bookmarklet defaults');

  const effS6 = ctx.resolveEffectiveStep6Config(lockedServerApp.payload);
  assert.equal(effS6.accountType, 'এমএফএস');
  assert.equal(effS6.isBankAccount, false);
  assert.equal(effS6.mfsProvider, 'বিকাশ', 'Step 6 MFS falls back cleanly to server Step 5 mfsAccount');
  assert.equal(effS6.accountNumber, '01755443322');

  // Verify Bookmarklet preserves server Step 8 + runs fillMissingOnly for remaining empty fields
  assert.doesNotMatch(bmJs, /useBookmarkletS4/);
  assert.doesNotMatch(bmJs, /useBmS6/);
  assert.doesNotMatch(bmJs, /useBmS8/);
  assert.match(bmJs, /window\.__fcActiveLockedApp\s*=\s*activeLockedApp/);
  assert.match(bmJs, /if\s*\(!m\.religion\s*&&\s*!p\.step2\?\.religion\)/);

  // 2. AI Supervisor exclusively on Bookmarklet, removed from Clone App
  assert.ok(!cloneHtml.includes('oaPmtGateSection'));
  assert.doesNotMatch(cloneJs, /oaPmtGate|\/api\/supervisor-review|supervisorWarnings/);
  assert.match(bmJs, /\/api\/v2\/supervisor-review/);
  assert.match(bmJs, /fc-bm-supervisor-pane/);

  // 3. MFS selector (#s5Mfs) placed directly after Applicant Mobile (#s2Mobile) in Clone App Step 2
  const s2BlockMatch = cloneHtml.match(/<section class="oa-step-card" data-step="2">([\s\S]*?)<\/section>/);
  assert.ok(s2BlockMatch, 'Clone App must have Step 2 section');
  const s2Html = s2BlockMatch[1];
  assert.ok(s2Html.includes('id="s2Mobile"') && s2Html.includes('id="s5Mfs"'), '#s5Mfs must live inside Step 2');
  assert.ok(s2Html.indexOf('id="s2Mobile"') < s2Html.indexOf('id="s5Mfs"'), '#s5Mfs must come right after #s2Mobile');
});

test('Bookmarklet Auto-Pilot & AI-Powered Supervisor Audit Fixes: Step 8 parity, deepseek routing, mutex/submit guards & image bounds', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Worker AI Supervisor: snake_case Step 8, numeric abroadTrans '0', DeepSeek-first routing in deepseek/economy, blocker score cap, per-call AbortController
  const fetchCalls = [];
  const wMod = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({
    Response,
    Request,
    Headers,
    AbortController,
    fetch: async (url, init = {}) => {
      const bodyObj = init?.body ? JSON.parse(init.body) : null;
      fetchCalls.push({ url: String(url), model: bodyObj?.model || null });
      if (String(url).includes('api.deepseek.com')) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                approval_score: 100,
                risk_level: 'low',
                summary_bn: 'AI ডিপসিক অডিট সম্পন্ন।',
                extra_warnings: [{ step: 2, reason_bn: 'মোবাইল যাচাই করুন' }]
              })
            }
          }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 500 });
    }
  });
  vm.runInContext(wMod, wCtx, { filename: 'cloudflare/worker.js' });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', ASSETS: { fetch: async () => new Response('ok') } };

  const snakePayload = {
    step1: { docType: 'nid', docNumber: '1234', dob: '1990-01-01', gender: 'নারী' }, // blocker -25
    step2: { nameBn: 'আমিনা', mobile: '01711223344', religion: 'ইসলাম' },
    step4: { village: 'রামপুর' },
    step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
    step6: { accountType: 'এমএফএস', accountNumber: '01711223344' },
    step8_eligibility: {
      roof_material: 'পাকা ছাদ',
      wall_material: 'মাটি/বাঁশ',
      cooking_fuel: 'এলপিজি',
      lpg_usage: '0',
      children_count: '2',
      rooms_val: '0'
    },
    step10_money: { food: 1500, health: 500, income: 500 }
  };
  const supRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      payload: snakePayload,
      context: { mode: 'autopilot', aiProvider: 'deepseek', deepseekApiKey: 'sk-test-ds', step: null }
    })
  }), wEnv, {});
  assert.equal(supRes.status, 200);
  const supJson = await supRes.json();
  assert.equal(supJson.auto_fixes?.step5?.abroadTrans, '0', 'abroadTrans auto-fix must be numeric "0" rather than "না"');
  assert.equal(supJson.auto_fixes?.step8_eligibility?.rooms_val, '1', 'Worker must inspect snake_case rooms_val');
  assert.ok(supJson.warnings.some((w) => w.field === 'wallMaterial'), 'Worker must detect roof_material/wall_material mismatch');
  assert.ok(supJson.warnings.some((w) => w.field === 'lpgUsage'), 'Worker must detect lpg_usage mismatch');
  assert.ok(supJson.warnings.some((w) => w.field === 'childrenCount'), 'Worker must detect children_count mismatch');
  assert.equal(fetchCalls.length, 1);
  assert.ok(fetchCalls[0].url.includes('api.deepseek.com') && fetchCalls[0].model === 'deepseek-flash', 'deepseek provider must prioritize deepseek-flash first without wasting Gemini call');
  assert.ok(supJson.approval_score <= 55, `Blocker must prevent AI score=100 inflation (got ${supJson.approval_score})`);
  assert.equal(supJson.risk_level, 'critical');

  // 2. Express server /api/supervisor-review parity checks
  const srvSlice = srvSrc.slice(srvSrc.indexOf("app.post('/api/supervisor-review'"));
  assert.match(srvSlice, /rooms_val/);
  assert.match(srvSlice, /abroadTrans:\s*'0'/);
  assert.match(srvSlice, /deepseek-flash/);
  assert.match(srvSlice, /wall_material/);

  // 3. Bookmarklet Auto-Pilot & AI Supervisor structural + runtime invariants
  assert.match(bmSrc, /function parseBmStepNum\(/);
  assert.match(bmSrc, /async function downscaleHouseImageForSupervisor\(/);
  assert.match(bmSrc, /async function waitForApplyingStepIdle\(/);
  assert.match(bmSrc, /function hasVisiblePortalErrorModalOrAlert\(/);
  assert.match(bmSrc, /!deferredLaterAppIds\.has\(a\.appId\)/);
  assert.match(bmSrc, /hasSelfEducationOrReligion/);
  assert.match(bmSrc, /const bmSupervisorReviewCache = new Map\(/);
});

test('Full Bookmarklet Audit Fixes: QuotaExceeded boot survival, self-healing boot lock, Bangla money balancing, XSS media guard, loader lock & ascii_only build', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const buildSrc = readRepoFile('scripts/build_bookmarklet.js');
  const loaderJs = readRepoFile('bookmarklet/loader.min.js');
  const bmHtml = readRepoFile('bookmarklet/index.html');
  const bmMinBytes = fs.statSync(path.join(ROOT, 'bookmarklet', 'bookmarklet.min.js')).size;
  const bmSrcBytes = fs.statSync(path.join(ROOT, 'bookmarklet', 'bookmarklet.js')).size;

  // 1. Self-healing boot lock & safeSetLocalStorage QuotaExceeded survival
  assert.match(bmSrc, /window\.__familyCardAssistantLoaded\s*=\s*'loading'/);
  assert.match(bmSrc, /if\s*\(window\.__familyCardAssistantLoaded\s*===\s*'loading'\)\s*\{\s*window\.__familyCardAssistantLoaded\s*=\s*false;/);
  assert.match(bmSrc, /safeSetLocalStorage\('fc_gemini_model'/);
  assert.match(bmSrc, /function safeSetLocalStorage\(key,\s*val\)[\s\S]*return true;[\s\S]*fc_queue_cache_/);
  assert.match(bmSrc, /safeSetLocalStorage\(rKey,\s*payloadStr\)/);
  assert.match(bmSrc, /safeSetLocalStorage\(PENDING_SUBMITTED_APPS_KEY,\s*ser\)/);

  // 2. Bangla digit support in balanceMoneyDistributionTo2500 & media URL XSS guard & z-index / touch targets
  assert.match(bmSrc, /function balanceMoneyDistributionTo2500[\s\S]*normalizeDigits\(String\(rawDist\[key\]/);
  assert.match(bmSrc, /isSafeMediaSrc/);
  assert.match(bmSrc, /fc-bm-nidref-lightbox[\s\S]{0,260}z-index:\s*2147483645/);
  assert.match(bmSrc, /#fc-bm-dock-toggle\s*\{\s*width:\s*42px;\s*height:\s*42px;/);
  assert.match(bmSrc, /\.fc-tq-btn\s*\{\s*min-height:\s*40px;/);

  // 3. Build optimization (ascii_only keeps bookmarklet.min.js <= raw source) & loader concurrency lock + Cache API
  assert.match(buildSrc, /ascii_only:\s*true/);
  assert.ok(bmMinBytes <= bmSrcBytes, `bookmarklet.min.js (${bmMinBytes}) must not exceed source (${bmSrcBytes}) once ascii_only is enabled`);
  assert.match(loaderJs, /__fcBmL=1/);
  assert.match(loaderJs, /caches\.open/);
  assert.ok(bmHtml.includes('__fcBmL=1'), 'bookmarklet/index.html loaders must keep in-flight lock');
});

test('Clone App Expert QA Fixes: draft delete visibility, NID typo draft migration, media deletion, reactive member sync, wizard collapse & layout guards', async () => {
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const dagJs = readRepoFile('public/online-application-family-card/household_dag.js');
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const srvJs = readRepoFile('server/server.js');

  // 1. HTML input maxlengths & CSS wizard/mobile/grid fixes
  assert.match(cloneHtml, /id="s1Dob"[^>]*maxlength="32"/);
  assert.match(cloneHtml, /id="s2Mobile"[^>]*maxlength="20"/);
  assert.match(cloneHtml, /id="s7NomMobile"[^>]*maxlength="20"/);
  assert.match(cloneCss, /body\[data-wizard-view="start"\] \.oa-sticky-footer/);
  assert.match(cloneCss, /\.oa-wrap\[data-wizard-view="steps"\] \.oa-step-hdr::after\s*\{\s*display:\s*none;/);
  assert.match(cloneCss, /\.oa-village-chip-del\s*\{/);

  // 2. App.js static & unit checks
  assert.match(cloneJs, /if \(!target\?\.closest\?\.\('\[data-step\]'\)\) return;/);
  assert.match(cloneJs, /document\.body\?\.setAttribute\?\.\('data-wizard-view',\s*'steps'\)/);
  assert.match(cloneJs, /\['gender',\s*'relation',\s*'livingAbroad',\s*'socialTraining',\s*'safetyNet'/);
  assert.match(cloneJs, /const isPdfFile = \(file\) =>/);

  const dagCtx = createSandbox({});
  vm.runInContext(dagJs, dagCtx);
  const delBtnEl = { style: { display: 'none' } };
  const sendBtnEl = { textContent: '' };
  const unitElements = new Map([
    ['btnDeleteActiveDraft', delBtnEl],
    ['btnSendToQueue', sendBtnEl],
    ['s2Marital', { value: 'অবিবাহিত' }],
    ['s2SpouseBn', { value: 'মোঃ মান্নান' }],
    ['s2SpouseEn', { value: 'MD. MANNAN' }],
    ['s1Gender', { value: 'নারী' }],
    ['s2NameBn', { value: 'নুরজাহান' }],
    ['s8SpouseEdu', { value: 'নিরক্ষর', dataset: {}, options: [{ value: 'নিরক্ষর', textContent: 'নিরক্ষর' }, { value: 'স্বামী নেই/ প্রযোজ্য নয়', textContent: 'স্বামী নেই/ প্রযোজ্য নয়' }] }]
  ]);
  const unitCtx = createSandbox({
    location: { origin: 'http://localhost:3000', hostname: 'localhost', pathname: '/online-application-family-card/', search: '', hash: '' },
    navigator: { onLine: true },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    FC_HOUSEHOLD_DAG: dagCtx.FC_HOUSEHOLD_DAG,
    document: {
      hidden: false,
      body: { classList: { add() {}, remove() {} }, setAttribute() {} },
      getElementById: (id) => unitElements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    }
  });
  unitCtx.window = unitCtx;
  unitCtx.globalThis = unitCtx;
  vm.runInContext(
    cloneJs.replace(
      /document\.addEventListener\('DOMContentLoaded',\s*init\);\s*\}\)\(\);\s*$/,
      `window.__QA__ = {
        syncActionButtonsForActiveApp, validateCloneFormEssentials, smartSyncMemberEntry,
        setActiveApp: (id, meta, dirty) => { activeAppId = id; activeAppOriginalMeta = meta; activeDraftDirty = dirty; }
      }; })();`
    ),
    unitCtx
  );
  const Q = unitCtx.__QA__;

  // 2a. Delete button must stay hidden when an already queued/submitted app is open (even with activeDraftDirty=true)
  Q.setActiveApp('APP_8743033825', { canonicalDocNumber: '8743033825', queueStatus: 'queued' }, true);
  Q.syncActionButtonsForActiveApp();
  assert.equal(delBtnEl.style.display, 'none', 'Queued application must NOT show active draft delete button');
  Q.setActiveApp('APP_8743033825', { canonicalDocNumber: '8743033825', queueStatus: 'draft' }, true);
  Q.syncActionButtonsForActiveApp();
  assert.equal(delBtnEl.style.display, 'inline-flex', 'Draft application must show delete button');

  // 2b. Fixing NID typo on a draft must NOT trigger SUP-IDENTITY-REPLACEMENT, while queued/loaded apps still block
  const validDraftPayload = {
    canonical_doc_number: '8743033826',
    dob: '1990-05-15',
    name_bn: 'নুরজাহান',
    mobile_number: '01712345678',
    payload: {
      step1: { docType: 'nid', docNumber: '8743033826', dob: '1990-05-15', gender: 'নারী' },
      step2: { nameBn: 'নুরজাহান', mobile: '01712345678', maritalStatus: 'বিবাহিত', religion: 'ইসলাম' },
      step4: { village: 'বসাকুষ্টিয়া' },
      step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
      step9_members: [],
      step10_money: { food: 2500 },
      step12_consent: { agreed: true }
    }
  };
  assert.equal(
    Q.validateCloneFormEssentials(validDraftPayload).blockers.some((b) => b.id === 'SUP-IDENTITY-REPLACEMENT'),
    false,
    'Editing NID typo on a draft must not trigger SUP-IDENTITY-REPLACEMENT'
  );
  Q.setActiveApp('APP_8743033825', { canonicalDocNumber: '8743033825', queueStatus: 'queued' }, false);
  assert.equal(
    Q.validateCloneFormEssentials(validDraftPayload).blockers.some((b) => b.id === 'SUP-IDENTITY-REPLACEMENT'),
    true,
    'Editing NID on a queued application must still trigger SUP-IDENTITY-REPLACEMENT'
  );

  // 2c. Switching member relation from স্বামী -> পুত্র resets maritalStatus from বিবাহিত -> অবিবাহিত
  const mSwitch = { relation: 'পুত্র', maritalStatus: 'বিবাহিত', gender: 'পুরুষ', age: '11' };
  Q.smartSyncMemberEntry(mSwitch, 'relation');
  assert.equal(mSwitch.maritalStatus, 'অবিবাহিত');

  // 3. Worker APP_* draft typo migration & explicit media deletion
  const modBody = wrkJs.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const mockR2 = createMockR2Bucket({});
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: mockR2, ASSETS: { fetch: async () => new Response('ok') } };

  await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      app_id: 'APP_1111111111',
      queue_status: 'draft',
      room_code: 'FC-101',
      media: { photoData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', signatureData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
      payload: { step1: { docType: 'nid', docNumber: '1111111111', dob: '1990-05-15' }, step2: { nameBn: 'রহিমা' } }
    })
  }), wEnv, {});

  // Migrate typo draft APP_1111111111 -> APP_1111111112 while explicitly clearing signatureData
  const migRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      app_id: 'APP_1111111112',
      replaces_draft_id: 'APP_1111111111',
      queue_status: 'draft',
      room_code: 'FC-101',
      media: { signatureData: '' },
      payload: { step1: { docType: 'nid', docNumber: '1111111112', dob: '1990-05-15' }, step2: { nameBn: 'রহিমা' } }
    })
  }), wEnv, {});
  assert.equal(migRes.status, 200);
  const migJson = await migRes.json();
  assert.equal(migJson.application.photoFlags, 'photo');
  const idxAfter = JSON.parse(await (await mockR2.get('indexes/apps_summary.json')).text());
  assert.equal(Boolean(idxAfter.apps.APP_1111111111), false, 'Old APP_* typo draft must be deleted on migration');
  assert.equal(Boolean(idxAfter.apps.APP_1111111112), true);

  // Express server parity
  assert.match(srvJs, /\^\(oa_\|DRAFT_\|APP_\)/);
  assert.match(srvJs, /clearedMediaSpecs/);
});

test('Bookmarklet Expert QA Fixes: safeSetLocalStorage coverage, isSafeMediaSrc lightbox/thumb guard, Supervisor Step 8/10 completeness, Auto-Fix Step 8 parity & AutoPilot timer/checkbox guards', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Zero unguarded localStorage.setItem calls outside safeSetLocalStorage / try blocks
  const safeSetStart = bmSrc.indexOf('function safeSetLocalStorage(');
  const safeSetEnd = bmSrc.indexOf('\n  function ', safeSetStart + 30);
  const lines = bmSrc.split('\n');
  const unguarded = [];
  let braceDepth = 0;
  const tryDepths = [];
  let charOffset = 0;
  lines.forEach((l, i) => {
    const lineStart = charOffset;
    charOffset += l.length + 1;
    const stripped = l.replace(/\/\/.*$/, '').replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`/g, '""');
    for (let j = 0; j < stripped.length; j++) {
      if (stripped.slice(j).match(/^try\s*\{/)) tryDepths.push(braceDepth + 1);
      if (stripped[j] === '{') braceDepth++;
      else if (stripped[j] === '}') {
        while (tryDepths.length && tryDepths[tryDepths.length - 1] >= braceDepth) tryDepths.pop();
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }
    const hadTryOnLine = /\btry\s*\{/.test(stripped);
    const inSafeSet = safeSetStart !== -1 && lineStart >= safeSetStart && (safeSetEnd === -1 || lineStart < safeSetEnd);
    if (/localStorage\.setItem\s*\(/.test(l) && !inSafeSet && !hadTryOnLine && tryDepths.length === 0) {
      unguarded.push(`L${i + 1}: ${l.trim()}`);
    }
  });
  assert.deepEqual(unguarded, [], `Unguarded localStorage.setItem calls found: ${unguarded.join('; ')}`);
  assert.match(bmSrc, /k\.startsWith\('fc_bm_queue_cache_'\)/, 'safeSetLocalStorage must evict fc_bm_queue_cache_* under QuotaExceeded');

  // 2. isSafeMediaSrc enforced in showNidRefLightbox & Top Queue thumbnails
  const unitCode = extractDeclCode(bmSrc, ['isSafeMediaSrc', 'applyBmPageAutoFixToPortal']);
  const uCtx = createSandbox({});
  vm.runInContext(unitCode, uCtx);
  assert.equal(uCtx.isSafeMediaSrc('javascript:alert(1)'), false);
  assert.equal(uCtx.isSafeMediaSrc('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(uCtx.isSafeMediaSrc('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(uCtx.isSafeMediaSrc('https://familycard-10n.pages.dev/img.jpg'), true);
  assert.match(bmSrc, /function showNidRefLightbox[\s\S]{0,120}if \(!isSafeMediaSrc\(imgSrc\)\) return;/);
  assert.match(bmSrc, /if \(!isSafeMediaSrc\(src\) \|\| !thumbs\) return;/);

  // 3. renderBmSupervisorTab reads floor_materials array & renders all 9 Step 10 money buckets
  assert.match(bmSrc, /Array\.isArray\(s8\.floor_materials\) \? s8\.floor_materials\.join\(', '\)/);
  for (const k of ['clothing', 'debt', 'other']) {
    assert.match(bmSrc, new RegExp(`step10_money\\.${k}`));
  }

  // 4. applyBmPageAutoFixToPortal Step 8 supports lpg_usage, head_education, spouse_education, electricity_source, etc.
  for (const key of ['lpg_usage', 'head_education', 'spouse_education', 'electricity_source', 'foreign_remittance', 'safety_net']) {
    assert.match(bmSrc, new RegExp(`applyBmPageAutoFixToPortal[\\s\\S]*${key}`));
  }

  // 5. Auto-Pilot Step 11 checkbox guard excludes [id^="fc-"] & setAutoPilotActiveState clears resume timers
  assert.match(bmSrc, /panel11\.querySelectorAll\('input\[type="checkbox"\]'\)\.forEach\(\(cb\) => \{\s*if \(!cb\.closest\('\[id\^="fc-"\], \[class\*="fc-bm-"\]'\)/);
  assert.match(bmSrc, /function setAutoPilotActiveState\(val\)[\s\S]*clearInterval\(turnstileResumeTimer\)[\s\S]*clearInterval\(keyboardResumeTimer\)/);
});

test('Clone App Empty-Draft & New-Form Step-1 Reset Fixes: no phantom auto-drafts on idle forms and new forms always reset to Step 1', () => {
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');

  // 1. Unit-test hasMeaningfulFormWork on empty/default vs real user data
  const unitCode = extractDeclCode(cloneJs, ['normalizeDigits', 'hasMeaningfulFormWork']);
  const cCtx = createSandbox({
    $: () => null,
    activeMedia: {},
    activeGps: null
  });
  vm.runInContext(unitCode, cCtx);
  assert.equal(cCtx.hasMeaningfulFormWork({
    collector_name: 'আফ্রিদী',
    room_code: 'FC-101',
    payload: {
      step4: { village: 'মাছপাড়া', union: 'মাছপাড়া' },
      step8_eligibility: { rooms: '2', safety_net: 'না' },
      step10_money: { food: 600, total: 2500 },
      step12_consent: { agreed: true }
    }
  }), false, 'Default/idle form payload must not count as meaningful user work');
  assert.equal(cCtx.hasMeaningfulFormWork({ canonical_doc_number: '1990123456' }), true);
  assert.equal(cCtx.hasMeaningfulFormWork({ name_bn: 'নিলা খাতুন' }), true);
  assert.equal(cCtx.hasMeaningfulFormWork({ payload: { step9_members: [{ nameBn: 'করিম' }] } }), true);
  assert.equal(cCtx.hasMeaningfulFormWork({ media: { photoData: 'data:image/jpeg;base64,/9j/4AAQ' } }), true);

  // 2. persistDraftSafe, scheduleDraftSaveAndReadiness, and submitApplication block blank auto-drafts
  assert.match(cloneJs, /function persistDraftSafe[\s\S]*if \(!opts\.force && !activeAppId && !hasMeaningfulFormWork\(body\)\)/);
  assert.match(cloneJs, /function scheduleDraftSaveAndReadiness[\s\S]*if \(!activeAppId && !hasMeaningfulFormWork\(\)\)/);
  assert.match(cloneJs, /if \(targetStatus === 'draft' && !activeAppId && !hasMeaningfulFormWork\(body\)\)/);

  // 3. Start-screen boot hydration is marked isUntouchedBootDraft & skipped cleanly when starting a new form
  assert.match(cloneJs, /applyApplicationToForm\(draftObj,\s*draftObj\.media \|\| null,\s*\{\s*isBootHydration:\s*true\s*\}\)/);
  assert.match(cloneJs, /function requestNewBlankForm\(\)[\s\S]*isUntouchedBootDraft \|\| \(!activeAppId && !meaningfulWork\) \|\| \(!hasUnsavedFormEdits/);
  assert.match(cloneJs, /btnWizardStartNew[\s\S]*isUntouchedBootDraft[\s\S]*activateStepCard\(cards\[0\]\)/);

  // 4. saveAndStartNewForm & discardAndStartNewForm always reset local draft pointer and jump back to Step 1
  assert.match(cloneJs, /function startFreshFormAtStep1\([\s\S]*resetBlankForm\(options\);[\s\S]*data-step="1"/);
  assert.match(cloneJs, /async function saveAndStartNewForm\(\)[\s\S]*startFreshFormAtStep1\(\{\s*preserveDraft:\s*false\s*\}\)/);
  assert.match(cloneJs, /async function discardAndStartNewForm\(\)[\s\S]*startFreshFormAtStep1\(\{\s*preserveDraft:\s*false\s*\}\)/);
});

test('Worker R2 apps_summary.json Compaction & 503 Resilience: compact index, single-read CAS, full docs preservation & client 503 retries', async () => {
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');

  const modBody = wrkJs.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const mockR2 = createMockR2Bucket({});
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: mockR2, ASSETS: { fetch: async () => new Response('ok') } };

  // 1. Draft without GPS skips houses_compact.json and writes compact apps_summary + full apps/docs
  const draftRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101' },
    body: JSON.stringify({
      queue_status: 'draft',
      room_code: 'FC-101',
      collector_name: 'আফ্রিদী',
      payload: {
        step1: { docType: 'nid', docNumber: '1991223344', dob: '1991-05-05' },
        step2: { nameBn: 'সালমা খাতুন', mobile: '01711223344' },
        step9_members: [{ nameBn: 'রহিম', docNumber: '1988001122', relation: 'স্বামী' }],
        _ocrStats: { correctedFields: ['dob'], hadWarnings: false, wasCleanOcr: false }
      }
    })
  }), wEnv, {});
  assert.equal(draftRes.status, 200);
  assert.equal(await mockR2.get('indexes/houses_compact.json'), null, 'Draft without GPS must not read/write houses_compact.json');

  const idxObj = JSON.parse(await (await mockR2.get('indexes/apps_summary.json')).text());
  const idxEntry = idxObj.apps.APP_1991223344;
  assert.ok(idxEntry, 'Compact index must contain APP_1991223344');
  assert.equal(idxEntry.payload?.step8_eligibility, undefined, 'Global index must strip heavy step5-12 payload fields');
  assert.equal(idxEntry.payload?.step9_members, undefined, 'Global index must strip heavy step9_members array');
  assert.deepEqual(idxEntry.memberDocs, ['1988001122']);
  assert.equal(idxEntry.ocrStats?.correctedFields?.[0], 'dob');

  const fullDoc = JSON.parse(await (await mockR2.get('apps/docs/APP_1991223344.json')).text());
  assert.equal(fullDoc.payload?.step2?.nameBn, 'সালমা খাতুন');

  // 2. memberDocs conflict detection works from compact index & ?id= returns full payload
  const memChk = await (await wCtx.__workerExport.fetch(
    new Request('https://familycard-10n.pages.dev/api/applications?memberDocs=1988001122&room=FC-101', { headers: { 'x-fc-room': 'FC-101' } }),
    wEnv,
    {}
  )).json();
  assert.equal(memChk.conflicts.length, 1);
  assert.equal(memChk.conflicts[0].matchedAppId, 'APP_1991223344');

  const singleGet = await (await wCtx.__workerExport.fetch(
    new Request('https://familycard-10n.pages.dev/api/applications?id=APP_1991223344', { headers: { 'x-fc-room': 'FC-101' } }),
    wEnv,
    {}
  )).json();
  assert.equal(singleGet.application.payload?.step2?.nameBn, 'সালমা খাতুন');

  // 3. STATUS_ONLY_ACTIONS (submitted) updates compact index while preserving full payload in apps/docs
  const subRes = await (await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-fc-client': 'bookmarklet' },
    body: JSON.stringify({ action: 'submitted', source: 'bookmarklet', appId: 'APP_1991223344', govFamilyId: '99887766' })
  }), wEnv, {})).json();
  assert.equal(subRes.success, true);
  assert.equal(subRes.application.queueStatus, 'submitted');
  assert.equal(subRes.application.payload?.step2?.nameBn, 'সালমা খাতুন');
  const fullDocAfter = JSON.parse(await (await mockR2.get('apps/docs/APP_1991223344.json')).text());
  assert.equal(fullDocAfter.queueStatus, 'submitted');
  assert.equal(fullDocAfter.payload?.step2?.nameBn, 'সালমা খাতুন');

  // 4. Client transient 502/503/504 retry guards in Clone App and Bookmarklet
  assert.match(cloneJs, /const isTransient5xx = res\.status === 502 \|\| res\.status === 503 \|\| res\.status === 504;/);
  assert.match(bmJs, /lastResp\.status !== 502 && lastResp\.status !== 503 && lastResp\.status !== 504/);
});

test('Hybrid AI Auto-Pilot, True Gov-ID Duplicate Check, Missing Gov-ID Tray Tab & Pending-Only Autofill Fixes', async () => {
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const srvJs = readRepoFile('server/server.js');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. Worker /api/applications tracks submittedNoGid, submittedGovDocHashes (only submitted WITH govFamilyId), and status=submitted_no_gid filter
  const modBody = wrkJs.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const seeded = {
    APP_1000000001: { appId: 'APP_1000000001', canonicalDocNumber: '1000000001', applicantNameBn: 'ক', queueStatus: 'queued', roomCode: 'FC-101', updatedAtMs: 100 },
    APP_1000000002: { appId: 'APP_1000000002', canonicalDocNumber: '1000000002', applicantNameBn: 'খ', queueStatus: 'submitted', govFamilyId: '', roomCode: 'FC-101', updatedAtMs: 200 },
    APP_1000000003: { appId: 'APP_1000000003', canonicalDocNumber: '1000000003', applicantNameBn: 'গ', queueStatus: 'submitted', govFamilyId: '55443322', roomCode: 'FC-101', updatedAtMs: 300 }
  };
  const mockR2 = createMockR2Bucket({ 'indexes/apps_summary.json': { apps: seeded } });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: mockR2, ASSETS: { fetch: async () => new Response('ok') } };

  const allJson = await (await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&lite=1'), wEnv, {})).json();
  assert.equal(allJson.summary.submittedNoGid, 1);
  assert.deepEqual(allJson.summary.submittedGovDocHashes, ['1000000003']);

  const noGidJson = await (await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&status=submitted_no_gid&lite=1'), wEnv, {})).json();
  assert.equal(noGidJson.applications.length, 1);
  assert.equal(noGidJson.applications[0].appId, 'APP_1000000002');
  assert.match(srvJs, /statusFilter === 'submitted_no_gid'/);
  assert.match(srvJs, /submittedGovDocHashes/);

  // 2. Clone App & Bookmarklet duplicate checks trigger red duplicate alert ONLY for gov-submitted records with govFamilyId
  assert.match(cloneJs, /const isRealGovSubmitted = ex\.queueStatus === 'submitted' && Boolean\(String\(ex\.govFamilyId \|\| ''\)\.trim\(\)\);/);
  assert.match(cloneJs, /json\?\.summary\?\.submittedGovDocHashes/);
  assert.match(bmJs, /const isRealGovDupApp = \(app\) => Boolean\(app && app\.queueStatus === 'submitted' && String\(app\.govFamilyId \|\| ''\)\.trim\(\)\);/);
  assert.match(bmJs, /rawCfs\.filter\(\(c\) => c && c\.matchedQueueStatus === 'submitted' && Boolean\(String\(c\.matchedGovFamilyId \|\| ''\)\.trim\(\)\)\)/);
  assert.match(bmJs, /topQueueSummary\?\.submittedGovDocHashes/);

  // 3. Bookmarklet Tray exposes "Gov ID নেই" tab & inline link button
  assert.match(bmJs, /data-tq-filter="submitted_no_gid"/);
  assert.match(bmJs, /data-tq-link-gid=/);

  // 4. applyActiveAppForVisibleTabs restricts auto-fill strictly to pending/locked states and runs applyMemberSmartDefaults on dependents
  assert.match(bmJs, /if \(activeLockedApp\.queueStatus && !\['queued', 'in_progress', 'needs_fix'\]\.includes\(activeLockedApp\.queueStatus\)\) return;/);
  assert.match(bmJs, /await fillMemberCard\(card, memberCardData\);\s*if \(typeof applyMemberSmartDefaults === 'function'\) \{\s*await applyMemberSmartDefaults\(card, \{ force: false \}\);/);

  // 5. Migrated Turnstile (.cf-turnstile-mount) & Hybrid Per-Step AI Supervisor Auto-Pilot + Continuous autoStartPilot
  const turnstileCode = extractDeclCode(bmJs, ['detectHumanVerificationChallenge']);
  const tCtx = createSandbox({ document: { querySelector: () => null } });
  vm.runInContext(turnstileCode, tCtx);
  const migratedUnsolvedPanel = {
    querySelector: (sel) => (sel.includes('.cf-turnstile-mount') ? {} : (sel.includes('cf-turnstile-response') ? { value: '' } : null))
  };
  const migratedSolvedPanel = {
    querySelector: (sel) => (sel.includes('.cf-turnstile-mount') ? {} : (sel.includes('cf-turnstile-response') ? { value: '0.turnstile_token_verified_12345' } : null))
  };
  assert.deepEqual({ ...tCtx.detectHumanVerificationChallenge(migratedUnsolvedPanel) }, { required: true, solved: false, type: 'cloudflare' });
  assert.deepEqual({ ...tCtx.detectHumanVerificationChallenge(migratedSolvedPanel) }, { required: true, solved: true, type: 'cloudflare' });
  assert.match(bmJs, /applyBmPageAutoFixToPortal\(stepNo, stepFixes\)/);
  assert.match(bmJs, /selectAndClaimApplication\(nextQueued\.appId,\s*\{\s*autoStartPilot:\s*true\s*\}\)/);
});

test('Bookmarklet Anti-Freeze Fixes: non-blocking image fitting, MutationObserver self-trigger/Turnstile guard, zero-reflow dropdowns & deduped audits', async () => {
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. fitDataUrlForPortalSlot uses binary-search + async toBlob / yieldTick instead of 256 sync toDataURL calls
  let encodeCalls = 0;
  class FastMockImage {
    set src(_v) {
      this.naturalWidth = 1000;
      this.naturalHeight = 1000;
      this.onload();
    }
  }
  const probeCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toDataURL: (_mime, q) => {
      encodeCalls++;
      // Simulate quality >= 0.85 overflowing 190KB while <= 0.80 fits
      const len = q >= 0.85 ? 270000 : 80000;
      return `data:image/jpeg;base64,${'A'.repeat(len)}`;
    }
  };
  const fitSandbox = createSandbox({
    Image: FastMockImage,
    setTimeout: (fn) => { fn(); return 1; },
    document: { createElement: () => probeCanvas }
  });
  vm.runInContext(extractDeclCode(bmJs, ['fitDataUrlForPortalSlot']), fitSandbox);
  const outUrl = await fitSandbox.fitDataUrlForPortalSlot('data:image/png;base64,AAAA', 600, 600, 190 * 1024, { cropAspect: 1 });
  assert.match(outUrl, /^data:image\/jpeg;base64,/);
  assert.ok(encodeCalls <= 6, `Expected binary-search <= 6 encodes, got ${encodeCalls}`);

  // 2. MutationObserver ignores document.body toast/fc-* mutations, caps batch inspection, and enforces automation cooldown
  assert.match(bmJs, /const isIgnoredObserverNode = \(node\) =>/);
  assert.match(bmJs, /cl\.contains\('fc-bm-toast'\)/);
  assert.match(bmJs, /cl\.contains\('cf-turnstile'\)/);
  assert.match(bmJs, /if \(t === document\.body \|\| t === document\.documentElement\)/);
  assert.match(bmJs, /const inspectLimit = Math\.min\(mutations\.length, 60\);/);
  assert.match(bmJs, /let lastPortalAutomationDoneAt = 0;/);

  // 3. Zero-reflow dropdown polling (40ms + deadlineAt, no offsetParent in collectVuetifyMenuItems / selectDropdown)
  assert.ok(!bmJs.includes('el.offsetParent !== null'), 'Dropdown menu polling must not force layout reflow via offsetParent');
  assert.match(bmJs, /const pollMs = 40;/);
  assert.match(bmJs, /Date\.now\(\) >= deadlineAt/);

  // 4. Deduplicated full-DOM scraping & idle supervisor badge + targeted resetPortalSessionCaches + compact queue cache + EXIF segLen guard
  assert.match(bmJs, /const s3Media = summary\?\.s3Media \|\|/);
  assert.match(bmJs, /let pendingTopQueueSupAuditHandle = null;/);
  assert.match(bmJs, /if \(activeAppMismatchMsg !== msg\)/);
  assert.ok(!bmJs.includes('[data-family-card-tab] *'), 'resetPortalSessionCaches must not scan every descendant with wildcard *');
  assert.match(bmJs, /let _lastSavedQueueCacheSig = '';/);
  assert.match(bmJs, /const segLen = view\.getUint16\(offset, false\);\s*if \(segLen < 2\) break;/);
});

test('Bangladeshi 20-Option Automatic Kinship Tracker: দেবর/ননদ, ভাই/বোন, জামাতা, দাদা/দাদী, নাতিন, শ্বশুর/শ্বাশুড়ি, অন্যান্য আত্মীয় & order-independent reconciliation', () => {
  const dagSrc = readRepoFile('shared/household_dag.js');
  const dagCtx = createSandbox({ window: {}, module: { exports: {} } });
  vm.runInContext(dagSrc, dagCtx, { filename: 'shared/household_dag.js' });
  const dag = dagCtx.window.FC_HOUSEHOLD_DAG;

  // 1. Exact 20 portal dropdown options match live DOM
  assert.deepEqual([...dag.PORTAL_RELATION_OPTIONS], [
    'পিতা', 'মাতা', 'স্বামী', 'পুত্র', 'কন্যা',
    'দাদা', 'দাদী', 'ভাই', 'বোন',
    'শ্বশুর', 'শ্বাশুড়ি', 'দেবর', 'ননদ',
    'ছেলের বউ', 'নাতি', 'নাতিন', 'জামাতা',
    'বেতনভুক্ত গৃহকর্মী', 'অন্যান্য আত্মীয়', 'অনাত্মীয়'
  ]);

  const applicant = {
    nameBn: 'মোছাঃ আমেনা বেগম',
    nameEn: 'MST. AMENA BEGUM',
    gender: 'নারী',
    maritalStatus: 'বিবাহিত',
    dob: '10/03/1982',
    fatherBn: 'মোঃ কাদের শেখ',
    motherBn: 'মোছাঃ সখিনা বেগম',
    spouseBn: 'মোঃ জসিম উদ্দিন'
  };
  const husband = { nameBn: 'মোঃ জসিম উদ্দিন', gender: 'পুরুষ', dob: '01/01/1976', fatherBn: 'মোঃ রহিম উদ্দিন', motherBn: 'মোছাঃ সালেহা খাতুন', relation: 'স্বামী' };
  const fil = { nameBn: 'মোঃ রহিম উদ্দিন', gender: 'পুরুষ', dob: '01/01/1950', fatherBn: 'মোঃ হাজী ইসমাইল উদ্দিন', motherBn: 'মোছাঃ জহুরা খাতুন', relation: 'শ্বশুর' };
  const mil = { nameBn: 'মোছাঃ সালেহা খাতুন', gender: 'নারী', dob: '01/01/1954', relation: 'শ্বাশুড়ি' };
  const son = { nameBn: 'মোঃ রাকিব হাসান', gender: 'পুরুষ', dob: '15/06/2000', fatherBn: 'মোঃ জসিম উদ্দিন', motherBn: 'মোছাঃ আমেনা বেগম', relation: 'পুত্র' };
  const daughter = { nameBn: 'মোছাঃ মিথিলা আক্তার', gender: 'নারী', dob: '12/08/2003', fatherBn: 'মোঃ জসিম উদ্দিন', motherBn: 'মোছাঃ আমেনা বেগম', relation: 'কন্যা' };
  const debor = { nameBn: 'মোঃ করিম উদ্দিন', gender: 'পুরুষ', dob: '05/05/1984', fatherBn: 'মোঃ রহিম উদ্দিন', motherBn: 'মোছাঃ সালেহা খাতুন' };
  const nonod = { nameBn: 'মোছাঃ রুবিনা খাতুন', gender: 'নারী', dob: '03/04/1987', fatherBn: 'মোঃ রহিম উদ্দিন', motherBn: 'মোছাঃ সালেহা খাতুন' };
  const appBrother = { nameBn: 'মোঃ সাইফুল শেখ', gender: 'পুরুষ', dob: '02/05/1985', fatherBn: 'মোঃ কাদের শেখ', motherBn: 'মোছাঃ সখিনা বেগম' };
  const appSister = { nameBn: 'মোছাঃ নাজমা আক্তার', gender: 'নারী', dob: '08/09/1989', fatherBn: 'মোঃ কাদের শেখ' }; // single-parent match!
  const sonInLaw = { nameBn: 'মোঃ আরমান হোসেন', gender: 'পুরুষ', dob: '01/02/1998', spouseBn: 'মোছাঃ মিথিলা আক্তার' };
  const grandDaughter = { nameBn: 'আয়েশা মনি', gender: 'নারী', dob: '04/07/2023', fatherBn: 'মোঃ আরমান হোসেন', motherBn: 'মোছাঃ মিথিলা আক্তার' };
  const grandpa = { nameBn: 'মোঃ হাজী ইসমাইল উদ্দিন', gender: 'পুরুষ', dob: '01/01/1926' };
  const grandma = { nameBn: 'মোছাঃ জহুরা খাতুন', gender: 'নারী', dob: '01/01/1930' };
  const deborWife = { nameBn: 'মোছাঃ সালমা খাতুন', gender: 'নারী', dob: '09/10/1989', spouseBn: 'মোঃ করিম উদ্দিন' };
  const nephew = { nameBn: 'মাহিন উদ্দিন', gender: 'পুরুষ', dob: '01/01/2014', fatherBn: 'মোঃ করিম উদ্দিন' };
  const maid = { nameBn: 'মোছাঃ জরিনা খাতুন', gender: 'নারী', dob: '01/01/1990', occupation: 'গৃহকর্মী' };

  const baseFamily = [husband, fil, mil, son, daughter];
  // Husband's parents match -> দেবর (brother) / ননদ (sister)
  assert.equal(dag.inferKinshipRelationGraph(debor, applicant, baseFamily), 'দেবর');
  assert.equal(dag.inferKinshipRelationGraph(nonod, applicant, baseFamily), 'ননদ');
  // Single-parent match against শ্বশুর even if husband card lacks motherBn
  assert.equal(dag.inferKinshipRelationGraph({ nameBn: 'মোঃ নাসির উদ্দিন', gender: 'পুরুষ', dob: '01/01/1986', fatherBn: 'মোঃ রহিম উদ্দিন' }, applicant, [fil]), 'দেবর');
  // Applicant's parents match -> ভাই / বোন (both parents and single-parent)
  assert.equal(dag.inferKinshipRelationGraph(appBrother, applicant, baseFamily), 'ভাই');
  assert.equal(dag.inferKinshipRelationGraph(appSister, applicant, baseFamily), 'বোন');
  // Son-in-law -> জামাতা, Granddaughter -> নাতিন (exact portal spelling!)
  assert.equal(dag.inferKinshipRelationGraph(sonInLaw, applicant, baseFamily), 'জামাতা');
  assert.equal(dag.inferKinshipRelationGraph(grandDaughter, applicant, [...baseFamily, { ...sonInLaw, relation: 'জামাতা' }]), 'নাতিন');
  // Grandparents -> দাদা / দাদী
  assert.equal(dag.inferKinshipRelationGraph(grandpa, applicant, baseFamily), 'দাদা');
  assert.equal(dag.inferKinshipRelationGraph(grandma, applicant, baseFamily), 'দাদী');
  // Extended relatives (জা / ভাতিজা) -> অন্যান্য আত্মীয়, Domestic worker -> বেতনভুক্ত গৃহকর্মী
  assert.equal(dag.inferKinshipRelationGraph(deborWife, applicant, [...baseFamily, { ...debor, relation: 'দেবর' }]), 'অন্যান্য আত্মীয়');
  assert.equal(dag.inferKinshipRelationGraph(nephew, applicant, [...baseFamily, { ...debor, relation: 'দেবর' }]), 'অন্যান্য আত্মীয়');
  assert.equal(dag.inferKinshipRelationGraph(maid, applicant, baseFamily), 'বেতনভুক্ত গৃহকর্মী');
  // Canonicalizer maps ভাশুর->দেবর, নাতনি->নাতিন, জামাই->জামাতা, শাশুড়ি->শ্বাশুড়ি
  assert.equal(dag.canonicalizePortalRelation('ভাশুর'), 'দেবর');
  assert.equal(dag.canonicalizePortalRelation('নাতনি'), 'নাতিন');
  assert.equal(dag.canonicalizePortalRelation('জামাই'), 'জামাতা');
  assert.equal(dag.canonicalizePortalRelation('শাশুড়ি'), 'শ্বাশুড়ি');
  // Order-independent reconciliation: দেবর scanned BEFORE স্বামী gets automatically upgraded once স্বামী arrives
  const reverseScan = [
    { ...debor, relation: 'অন্যান্য আত্মীয়' },
    { ...nonod, relation: 'কন্যা' },
    { ...husband, relation: 'স্বামী' }
  ];
  const fixed = dag.reconcileHouseholdRelations(reverseScan, applicant);
  assert.ok(fixed.includes(0) && fixed.includes(1));
  assert.equal(reverseScan[0].relation, 'দেবর');
  assert.equal(reverseScan[1].relation, 'ননদ');
});

test('Live Portal Auto-Pilot & Per-Page AI Supervisor: outer card tab="0" exclusion, footer Next/Submit, confirm dialog, #family-card-success & lossless Step 3 media', async () => {
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');

  // 1. getPortalTabPanel('0') ignores outer .family-card-form-card[data-family-card-tab="0"] and getActivePortalStepNumber returns Steps 2-11 accurately
  const makeClassList = (classes = []) => ({
    contains: (c) => classes.includes(c),
  });
  const outerCard = {
    classList: makeClassList(['family-card-form-card', 'v-card']),
    style: { display: '' },
    hidden: false,
    isConnected: true,
    querySelector: (s) => (s === '[data-family-card-tab]' ? {} : null),
  };
  const innerTab0Hidden = {
    classList: makeClassList(['v-expansion-panel']),
    style: { display: 'none' },
    hidden: false,
    isConnected: true,
    getAttribute: (a) => (a === 'data-family-card-tab' ? '0' : null),
    querySelector: () => null,
  };
  const innerTab9Visible = {
    classList: makeClassList(['v-expansion-panel']),
    style: { display: '' },
    hidden: false,
    isConnected: true,
    getAttribute: (a) => (a === 'data-family-card-tab' ? '9' : null),
    querySelector: () => null,
  };
  const innerTab11Visible = {
    classList: makeClassList(['v-expansion-panel']),
    style: { display: '' },
    hidden: false,
    isConnected: true,
    getAttribute: (a) => (a === 'data-family-card-tab' ? '11' : null),
    querySelector: () => null,
  };
  let activeInnerMap = { '0': [outerCard, innerTab0Hidden], '9': [innerTab9Visible] };
  const tabSandbox = createSandbox({
    document: {
      querySelectorAll: (sel) => {
        const m = sel.match(/data-family-card-tab="([^"]+)"/);
        return m ? (activeInnerMap[m[1]] || []) : [];
      },
      querySelector: () => null,
    },
    normalizeBn: (s) => String(s || '').trim(),
  });
  vm.runInContext(
    extractDeclCode(bmJs, [
      'isPanelActiveVisible',
      'getPortalTabPanel',
      'BM_PORTAL_TAB_TO_STEP',
      'getActivePortalTabAttr',
      'getActivePortalStepNumber',
    ]),
    tabSandbox
  );
  assert.strictEqual(tabSandbox.getPortalTabPanel('0'), innerTab0Hidden, 'Must return inner tab 0 panel, not outer .family-card-form-card');
  assert.equal(tabSandbox.getActivePortalTabAttr(), '9', 'Must detect visible Step 3 (tab 9) even when outer card has data-family-card-tab="0"');
  assert.equal(tabSandbox.getActivePortalStepNumber(), 3);

  activeInnerMap = { '0': [outerCard, innerTab0Hidden], '11': [innerTab11Visible] };
  assert.equal(tabSandbox.getActivePortalTabAttr(), '11');
  assert.equal(tabSandbox.getActivePortalStepNumber(), 11);

  // 2. detectPortalSuccessPage & scrapeFamilyId extract Gov Family ID from #family-card-success (.fc-success-id-box)
  const newSurveyAnchor = {
    getAttribute: (a) => (a === 'href' ? '/online-application-family-card' : null),
    textContent: 'নতুন শুমারি তৈরি করুন',
    closest: () => null,
    clicked: false,
    click() { this.clicked = true; },
  };
  const successRoot = {
    hidden: false,
    style: { display: '' },
    closest: () => null,
    textContent: 'ফ্যামিলি কার্ড শুমারি সফলভাবে জমা হয়েছে পরিবার আইডি ৬৪৭৫৮৮১৮৮০',
    querySelector: (sel) => {
      if (sel === '.fc-success-id-box') {
        return {
          textContent: 'পরিবার আইডি ৬৪৭৫৮৮১৮৮০',
          querySelector: () => ({ textContent: '৬৪৭৫৮৮১৮৮০' }),
        };
      }
      return null;
    },
    querySelectorAll: (sel) => (sel === 'a, button' ? [newSurveyAnchor] : []),
  };
  const succSandbox = createSandbox({
    document: {
      getElementById: (id) => (id === 'family-card-success' ? successRoot : null),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    normalizeBn: (s) => String(s || '').trim(),
    normalizeDigits: (s) => String(s || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)),
  });
  vm.runInContext(
    'let _cachedFidNode = null; let _cachedFidText = ""; let _cachedFidVal = null; let _cachedFidTs = 0; let lastKnownPortalFamilyId = "";\n'
    + extractDeclCode(bmJs, ['detectPortalSuccessPage', 'scrapeFamilyId']),
    succSandbox
  );
  const succInfo = succSandbox.detectPortalSuccessPage();
  assert.ok(succInfo, 'Must detect #family-card-success');
  assert.equal(succInfo.govFamilyId, '6475881880');
  assert.strictEqual(succInfo.newSurveyLink, newSurveyAnchor);
  assert.equal(succSandbox.scrapeFamilyId(true), '6475881880');

  // 3. clickPortalStepNext, clickPortalFinalSubmit, and clickPortalSubmitConfirmDialog target live portal buttons
  let verifyClicked = false;
  let footerNextClicked = false;
  let footerSubmitClicked = false;
  let confirmDialogClicked = false;
  let cancelDialogClicked = false;
  const mkBtn = (text, classes, onClick) => ({
    textContent: text,
    disabled: false,
    hidden: false,
    style: {},
    classList: makeClassList(classes),
    getAttribute: () => null,
    closest: () => null,
    click: onClick,
  });
  const verifyBtn = mkBtn('জাতীয় পরিচয়পত্র যাচাই করুন', ['verify-btn', 'v-btn'], () => { verifyClicked = true; });
  const footerNextBtn = mkBtn('পরবর্তী ধাপ', ['family-card-form-footer__btn--next', 'primary'], () => { footerNextClicked = true; });
  const footerSubmitBtn = mkBtn('সাবমিট করুন', ['family-card-form-footer__btn--submit', 'primary'], () => { footerSubmitClicked = true; });
  const cancelBtn = mkBtn('বাতিল করুন', ['v-btn'], () => { cancelDialogClicked = true; });
  const confirmBtn = mkBtn('নিশ্চিত করুন', ['v-btn', 'primary'], () => { confirmDialogClicked = true; });
  const activeConfirmDialog = {
    style: { display: '' },
    textContent: 'ফর্ম জমা দেওয়ার নিশ্চিতকরণ আপনি কি নিশ্চিত যে আপনি এই ফর্মটি জমা দিতে চান? বাতিল করুন নিশ্চিত করুন',
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [cancelBtn, confirmBtn],
  };
  const btnSandbox = createSandbox({
    document: {
      querySelector: (sel) => {
        if (sel.includes('.verify-btn')) return verifyBtn;
        if (sel === '.family-card-form-footer__btn--next') return footerNextBtn;
        if (sel === '.family-card-form-footer__btn--submit') return footerSubmitBtn;
        return null;
      },
      querySelectorAll: (sel) => (sel.includes('.v-dialog--active') ? [activeConfirmDialog] : []),
    },
    normalizeBn: (s) => String(s || '').trim(),
  });
  vm.runInContext(
    extractDeclCode(bmJs, ['isPortalButtonClickable', 'clickPortalStepNext', 'clickPortalFinalSubmit', 'clickPortalSubmitConfirmDialog']),
    btnSandbox
  );
  assert.equal(btnSandbox.clickPortalStepNext({ getAttribute: () => '0', querySelector: () => verifyBtn }), true);
  assert.equal(verifyClicked, true, 'Step 0 must click .verify-btn');
  assert.equal(btnSandbox.clickPortalStepNext({ getAttribute: () => '1', querySelector: () => null }), true);
  assert.equal(footerNextClicked, true, 'Steps 2-10 must click outer .family-card-form-footer__btn--next');
  assert.equal(btnSandbox.clickPortalFinalSubmit({ getAttribute: () => '11', querySelector: () => null }), true);
  assert.equal(footerSubmitClicked, true, 'Step 11 must click outer .family-card-form-footer__btn--submit');
  assert.equal(await btnSandbox.clickPortalSubmitConfirmDialog(0), true);
  assert.equal(confirmDialogClicked, true, 'Must click নিশ্চিত করুন inside confirmation dialog');
  assert.equal(cancelDialogClicked, false, 'Must NEVER click বাতিল করুন');

  // 4. fitDataUrlForPortalSlot with preserveQuality: true returns compliant server JPEG/PNG verbatim with ZERO re-encoding
  let canvasCreated = false;
  const losslessSandbox = createSandbox({
    document: { createElement: () => { canvasCreated = true; return {}; } },
  });
  vm.runInContext(extractDeclCode(bmJs, ['fitDataUrlForPortalSlot']), losslessSandbox);
  const rawServerJpeg = `data:image/jpeg;base64,${'ABCD'.repeat(500)}`;
  const rawServerPng = `data:image/png;base64,${'WXYZ'.repeat(500)}`;
  assert.equal(await losslessSandbox.fitDataUrlForPortalSlot(rawServerJpeg, 2000, 2000, 198 * 1024, { preserveQuality: true }), rawServerJpeg);
  assert.equal(await losslessSandbox.fitDataUrlForPortalSlot(rawServerPng, 2000, 2000, 198 * 1024, { preserveQuality: true }), rawServerPng);
  assert.equal(canvasCreated, false, 'Compliant server media must bypass canvas completely (zero quality loss)');

  // 5. Safety: Turnstile detection supports .captcha--turnstile / .manual-captcha and NEVER auto-clicks CAPTCHA widgets
  const turnSandbox = createSandbox({ document: { querySelector: () => null } });
  vm.runInContext(extractDeclCode(bmJs, ['detectHumanVerificationChallenge']), turnSandbox);
  const liveTurnstilePanel = {
    querySelector: (sel) => {
      if (sel.includes('verified') || sel.includes('checked')) return null;
      if (sel.includes('.captcha--turnstile') || sel.includes('.manual-captcha')) return { classList: makeClassList(['manual-captcha']) };
      if (sel.includes('cf-turnstile-response')) return { value: '' };
      return null;
    },
  };
  assert.deepEqual({ ...turnSandbox.detectHumanVerificationChallenge(liveTurnstilePanel) }, { required: true, solved: false, type: 'cloudflare' });
  assert.doesNotMatch(bmJs, /(?:captcha-checkbox|manual-captcha)[^;\n]*\.click\(/, 'Must NEVER auto-click CAPTCHA/Turnstile checkboxes');
});

test('Gemini Free Mode & Verified Free Models across Bookmarklet, Room, Clone App, Worker, Server & Extension', () => {
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const srvJs = readRepoFile('server/server.js');
  const bgJs = readRepoFile('extension/background.js');
  const webHtml = readRepoFile('public/index.html');
  const webJs = readRepoFile('public/app.js');
  const oaHtml = readRepoFile('public/online-application-family-card/index.html');
  const oaJs = readRepoFile('public/online-application-family-card/app.js');
  const popHtml = readRepoFile('extension/popup.html');

  // 1. UI exposes gemini_free strategy, 1-click free preset, and verified free models (3.1/3.5 Lite, 3 Flash Preview, Gemma 4)
  for (const src of [bmJs, webHtml, oaHtml, popHtml]) {
    assert.match(src, /value="gemini_free"/);
    assert.match(src, /value="gemini-3\.1-flash-lite"/);
    assert.match(src, /value="gemini-3\.5-flash-lite"/);
    assert.match(src, /value="gemini-3-flash-preview"/);
    assert.match(src, /value="gemma-4-26b-a4b-it"/);
    assert.match(src, /value="gemma-4-31b-it"/);
  }
  assert.match(bmJs, /id="fc-bm-btn-free-preset"/);
  assert.match(webHtml, /id="btnFreeGeminiPreset"/);
  assert.match(webJs, /getElementById\('btnFreeGeminiPreset'\)/);
  assert.match(oaHtml, /id="oaGeminiModel"/);
  assert.match(oaHtml, /id="btnOaFreeGeminiPreset"/);
  assert.match(oaJs, /\$\('oaGeminiModel'\)/);

  // 2. normalizeModelId, getOrderedGeminiModels ('free_ocr' / 'free_escalate'), Gemma PDF skip & AQ. key redaction
  const bmUnit = extractDeclCode(bmJs, [
    'DEFAULT_GEMINI_MODEL',
    'OCR_RESPONSE_SCHEMA',
    'normalizeModelId',
    'sanitizeOcrSecretText',
    'getOrderedGeminiModels',
    'buildGeminiAttemptsForModels',
  ]);
  const ctx = createSandbox();
  vm.runInContext(bmUnit, ctx);
  assert.equal(ctx.normalizeModelId('gemma-4-26b-a4b-it'), 'gemma-4-26b-a4b-it');
  assert.equal(ctx.normalizeModelId('gemma-4-31b-it'), 'gemma-4-31b-it');
  assert.equal(ctx.normalizeModelId('gemini-3-flash-preview'), 'gemini-3-flash-preview');
  assert.deepEqual(
    ctx.getOrderedGeminiModels('free_ocr', 'gemini-3.1-flash-lite'),
    ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview']
  );
  assert.deepEqual(
    ctx.getOrderedGeminiModels('free_escalate', 'gemini-3.1-flash-lite'),
    ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']
  );

  // Gemma 4 must be skipped for PDFs and omit responseSchema on images
  const pdfAttempts = ctx.buildGeminiAttemptsForModels(['gemma-4-26b-a4b-it', 'gemini-3.1-flash-lite'], 'AQ.TestFreeKey1234567890', 'AAAA', 'application/pdf', 'extract');
  assert.equal(pdfAttempts.length, 1);
  assert.equal(pdfAttempts[0].model, 'gemini-3.1-flash-lite');
  const imgAttempts = ctx.buildGeminiAttemptsForModels(['gemma-4-26b-a4b-it'], 'AQ.TestFreeKey1234567890', 'AAAA', 'image/jpeg', 'extract');
  assert.equal(imgAttempts.length, 1);
  assert.equal(imgAttempts[0].body.generationConfig.responseSchema, undefined);

  // Redacts both AIza... and AQ.... free API keys
  assert.match(ctx.sanitizeOcrSecretText('failed with AQ.FakeTestKey1234567890abcdef'), /AQ\.\*\*\*REDACTED\*\*\*/);
  assert.doesNotMatch(ctx.sanitizeOcrSecretText('failed with AQ.FakeTestKey1234567890abcdef'), /FakeTestKey/);

  // 3. Worker, Server & Extension all accept gemini_free in their provider whitelists & supervisor routing
  for (const src of [wrkJs, srvJs, bgJs]) {
    assert.match(src, /['"]gemini_free['"]/);
    assert.match(src, /free_ocr/);
    assert.match(src, /gemma-4-26b-a4b-it/);
  }
});

test('Security Hardening (Phases 1-3): strict CORS allowlist, security headers/CSP, bookmarklet domain+SHA256 integrity, instant collector revocation, coordinator-only pairing & /api/auth/logout', async () => {
  const wrkJs = readRepoFile('cloudflare/worker.js');
  const loaderJs = readRepoFile('public/bookmarklet/loader.min.js');
  const bmJs = readRepoFile('bookmarklet/bookmarklet.js');
  const manifestRaw = readRepoFile('public/bookmarklet/manifest.json');
  const appMinRaw = readRepoFile('public/bookmarklet/app.min.js');

  // 1. Bookmarklet manifest.json SHA-256 matches app.min.js exactly, and loader/bookmarklet enforce domain allowlist + SHA-256
  const manifest = JSON.parse(manifestRaw);
  const actualSha = crypto.createHash('sha256').update(appMinRaw, 'utf8').digest('hex');
  assert.equal(manifest.sha256, actualSha, 'public/bookmarklet/manifest.json sha256 must match app.min.js');
  assert.match(loaderJs, /fc\\\.bhata\\\.gov\\\.bd/);
  assert.match(loaderJs, /crypto\.subtle\.digest\('SHA-256'/);
  assert.match(bmJs, /fc\\\.bhata\\\.gov\\\.bd/);
  assert.match(bmJs, /id="fc-bm-btn-secure-logout"/);
  assert.match(bmJs, /id="fc-bm-ephemeral-keys"/);

  // 2. Worker live security tests via sandboxed fetch()
  const modBody = wrkJs.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = createSandbox({
    Response, Request, Headers, AbortController, crypto, TextEncoder,
    fetch: async () => new Response('{}', { status: 404 })
  });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });

  const mockR2 = createMockR2Bucket({});
  const secEnv = {
    FC_ENVIRONMENT: 'production',
    FC_ADMIN_TOKEN: 'admin-super-secret-999',
    FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['coord-token-101'] }),
    GEMINI_API_KEY: 'AIzaFakeEnvKeyForTestOnly',
    FC_MEDIA: mockR2,
    ASSETS: { fetch: async () => new Response('ok') }
  };

  // 2a. Disallowed Origin rejected with 403 and NO Access-Control-Allow-Origin header
  const badCorsRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/info', {
    method: 'GET',
    headers: { Origin: 'https://evil-phishing.example' }
  }), secEnv);
  assert.equal(badCorsRes.status, 403);
  assert.equal(badCorsRes.headers.get('Access-Control-Allow-Origin'), null);

  // 2b. Unauthenticated /api/info and arbitrary /api/* routes are REJECTED with 403 (100% default-deny without room auth)
  const unauthInfoRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/info', {
    method: 'GET',
    headers: { Origin: 'https://fc.bhata.gov.bd' }
  }), secEnv);
  assert.equal(unauthInfoRes.status, 403, 'Unauthenticated /api/info must be rejected with 403');
  assert.equal(unauthInfoRes.headers.get('Access-Control-Allow-Origin'), 'https://fc.bhata.gov.bd');
  assert.equal(unauthInfoRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(unauthInfoRes.headers.get('Referrer-Policy'), 'no-referrer');

  const unauthUnknownRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/unknown-future-route', {
    method: 'GET',
    headers: { Origin: 'https://fc.bhata.gov.bd' }
  }), secEnv);
  assert.equal(unauthUnknownRes.status, 403, 'Any unknown /api/* route must be default-denied with 403 without room auth');

  // Authenticated non-admin /api/info succeeds and still hides admin secret flags
  const goodInfoRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/info', {
    method: 'GET',
    headers: { Origin: 'https://fc.bhata.gov.bd', 'x-fc-room': 'FC-101', 'x-collector-token': 'coord-token-101' }
  }), secEnv);
  assert.equal(goodInfoRes.status, 200);
  assert.equal(goodInfoRes.headers.get('Access-Control-Allow-Origin'), 'https://fc.bhata.gov.bd');
  assert.equal(goodInfoRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(goodInfoRes.headers.get('Referrer-Policy'), 'no-referrer');
  const publicInfo = await goodInfoRes.json();
  assert.equal(publicInfo.hasEnvApiKey, undefined, 'Non-admin /api/info must not expose hasEnvApiKey');
  assert.equal(publicInfo.hasR2Storage, undefined, 'Non-admin /api/info must not expose hasR2Storage');

  // 2c. Coordinator mints pairing code -> collector redeems -> collector gets device session
  const pairMintRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/pairing-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'coord-token-101' },
    body: JSON.stringify({ room: 'FC-101', collectorName: 'রহিম' })
  }), secEnv);
  assert.equal(pairMintRes.status, 200);
  const { code } = await pairMintRes.json();
  assert.ok(code && code.length >= 8);

  const pairRedeemRes = await wCtx.__workerExport.fetch(new Request(`https://familycard-10n.pages.dev/api/pairing-code?code=${code}`), secEnv);
  assert.equal(pairRedeemRes.status, 200);
  const { sessionToken } = await pairRedeemRes.json();
  assert.ok(sessionToken);

  // 2d. Regular collector device session CANNOT mint new pairing codes (403)
  const colMintRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/pairing-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-device-session': sessionToken },
    body: JSON.stringify({ room: 'FC-101', collectorName: 'অন্যজন' })
  }), secEnv);
  assert.equal(colMintRes.status, 403, 'Regular collector device session must not mint pairing codes');

  // 2e. Blocking collector instantly invalidates their active device session (no 8-hour grace window!)
  await mockR2.put('collector_access/FC-101.json', JSON.stringify({ room_code: 'FC-101', blocked_collectors: ['রহিম'] }));
  const blockedRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101', {
    method: 'GET',
    headers: { 'x-fc-room': 'FC-101', 'x-device-session': sessionToken }
  }), secEnv);
  assert.equal(blockedRes.status, 403, 'Blocked collector active session must be rejected immediately');

  // 2f. /api/auth/logout deletes active session immediately
  const pairMint2 = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/pairing-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'coord-token-101' },
    body: JSON.stringify({ room: 'FC-101', collectorName: 'করিম' })
  }), secEnv);
  const { code: code2 } = await pairMint2.json();
  const { sessionToken: tok2 } = await (await wCtx.__workerExport.fetch(new Request(`https://familycard-10n.pages.dev/api/pairing-code?code=${code2}`), secEnv)).json();
  const logoutRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/auth/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-device-session': tok2 },
    body: JSON.stringify({ room: 'FC-101' })
  }), secEnv);
  assert.equal(logoutRes.status, 200);
  const afterLogoutRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101', {
    method: 'GET',
    headers: { 'x-fc-room': 'FC-101', 'x-device-session': tok2 }
  }), secEnv);
  assert.equal(afterLogoutRes.status, 403, 'Logged-out session token must be rejected immediately');

  // 2g. Global body size cap rejects >512 KB writes on /api/room-messages with 413
  const hugeMsgRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/room-messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(900 * 1024), 'x-fc-room': 'FC-101', 'x-collector-token': 'coord-token-101' },
    body: JSON.stringify({ room: 'FC-101', text: 'x' })
  }), secEnv);
  assert.equal(hugeMsgRes.status, 413, 'Oversized non-media API payload must be rejected with 413');

  // 2h. Coordinator /api/auth/revoke-room invalidates all existing sessions in that room instantly
  const pairMint3 = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/pairing-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'coord-token-101' },
    body: JSON.stringify({ room: 'FC-101', collectorName: 'সালাম' })
  }), secEnv);
  const { code: code3 } = await pairMint3.json();
  const { sessionToken: tok3 } = await (await wCtx.__workerExport.fetch(new Request(`https://familycard-10n.pages.dev/api/pairing-code?code=${code3}`), secEnv)).json();
  await new Promise((r) => setTimeout(r, 15));
  const revokeAllRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/auth/revoke-room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'coord-token-101' },
    body: JSON.stringify({ room: 'FC-101' })
  }), secEnv);
  assert.equal(revokeAllRes.status, 200);
  const afterRevokeAllRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101', {
    method: 'GET',
    headers: { 'x-fc-room': 'FC-101', 'x-device-session': tok3 }
  }), secEnv);
  assert.equal(afterRevokeAllRes.status, 403, 'Room-wide revocation must immediately reject pre-existing sessions');

  // 3. Server-key-first zero-key bookmarklet OCR bridge & Clone App revoke-all-devices control
  assert.match(bmJs, /function hasAuthenticatedEdgeRoomSession\(/);
  assert.match(bmJs, /https:\/\/familycard-10n\.pages\.dev\/api\/v2\/ocr-nid/);
  assert.match(readRepoFile('public/online-application-family-card/index.html'), /id="btnOaRevokeAllRoomDevices"/);
  assert.match(readRepoFile('public/online-application-family-card/app.js'), /\/api\/auth\/revoke-room/);
});

test('Portal Applications List Tables (Drafts, Migration Drafts, Applied, Migrated): Server Info, Locations, Sync & Dashboard Parity', async () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const srvSrc = readRepoFile('server/server.js');
  const appJsSrc = readRepoFile('app.js');
  const indexHtmlSrc = readRepoFile('index.html');

  // 1. Extract and test pure Bookmarklet portal table inspector functions in VM sandbox
  const extracted = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'toBnDigits',
    'normalizeBn',
    'escapeHtml',
    'encodePlusCode',
    'PORTAL_BN_MONTH_MAP',
    'parseBnPortalDateToIso',
    'buildPortalTableColumnMap',
    'extractPortalTableRowData',
    'isValidTableCoord',
    'buildServerPortalLookupIndex',
    'resolvePortalRowServerInfo',
    'buildPortalRowServerCellHtml',
    'PORTAL_LIST_STATUS_SPECS',
    'csvSafeCell',
    'buildPortalTableCsv'
  ], 'script');
  const ctx = createSandbox({});
  vm.runInContext(extracted, ctx, { filename: 'bookmarklet_table_inspector.js' });

  // 1a. Bengali date parser covers all live portal date formats
  assert.equal(ctx.parseBnPortalDateToIso('১৯ ডিসে ১৯৮০'), '1980-12-19');
  assert.equal(ctx.parseBnPortalDateToIso('০৩ এপ্রিল ১৯৮৭'), '1987-04-03');
  assert.equal(ctx.parseBnPortalDateToIso('০৭ সেপ্টে ১৯৫৮'), '1958-09-07');
  assert.equal(ctx.parseBnPortalDateToIso('১০ জুলাই ১৯৬০'), '1960-07-10');
  assert.equal(ctx.parseBnPortalDateToIso('০২ জানু ১৯৩৭'), '1937-01-02');

  // 1b. Build mock table rows matching exact ISPMIS portal DOM (Drafts, Migration Drafts, Applied, Migrated)
  const makeCell = (text, opts = {}) => ({
    tagName: 'TD',
    textContent: text,
    hasAttribute: (a) => Boolean(opts.attrs && opts.attrs[a]),
    getAttribute: (a) => (opts.attrs && opts.attrs[a]) || '',
    querySelector: (sel) => {
      if (sel === '.font-weight-bold' && opts.bold) return { textContent: opts.bold };
      if (sel === '.caption' && opts.caption) return { textContent: opts.caption };
      if (sel === '.v-chip' && opts.chip) return { textContent: opts.chip };
      if (sel === '.font-weight-medium' && opts.medium) return { textContent: opts.medium };
      return null;
    }
  });
  const makeHeaderTable = (labels) => ({
    querySelectorAll: (sel) => sel.includes('thead') ? labels.map((l) => ({
      textContent: l,
      hasAttribute: () => false,
      getAttribute: (a) => (a === 'aria-label' ? l : '')
    })) : []
  });

  // Applied table (8 columns)
  const appliedCols = ctx.buildPortalTableColumnMap(makeHeaderTable(['#', 'আবেদন আইডি', 'আবেদনকারীর নাম', 'পরিচয়পত্র/জন্ম নম্বর', 'জন্ম তারিখ', 'জমার তারিখ', 'যাচাই অবস্থা', 'অ্যাকশন']));
  assert.equal(appliedCols.portalId, 1);
  assert.equal(appliedCols.name, 2);
  assert.equal(appliedCols.doc, 3);
  assert.equal(appliedCols.dob, 4);
  assert.equal(appliedCols.verify, 6);

  const appliedTr = {
    children: [
      makeCell(' ১ '),
      makeCell('২৭২৩৭২৭৩৩১', { medium: '২৭২৩৭২৭৩৩১' }),
      makeCell('হাচিনা খাতুন HACHINA KHATUN', { bold: 'হাচিনা খাতুন', caption: 'HACHINA KHATUN' }),
      makeCell(' এনআইডি ৯১১২৯২০৪৪৩', { chip: 'এনআইডি', medium: '৯১১২৯২০৪৪৩' }),
      makeCell('০৩ এপ্রিল ১৯৮৭'),
      makeCell('২৭ ডিসে ২০২৬'),
      makeCell('যাচাই হয়নি'),
      makeCell('প্রিভিউ দেখুন')
    ]
  };
  const appliedRow = ctx.extractPortalTableRowData(appliedTr, appliedCols, 'applied');
  assert.equal(appliedRow.portalId, '2723727331');
  assert.equal(appliedRow.docNumber, '9112920443');
  assert.equal(appliedRow.nameBn, 'হাচিনা খাতুন');
  assert.equal(appliedRow.dobIso, '1987-04-03');

  // Migrated Draft table (11 columns with ফ্যামিলি কার্ড আইডি + উৎস + অগ্রগতি + শেষ ট্যাব)
  const migDraftCols = ctx.buildPortalTableColumnMap(makeHeaderTable(['#', 'ফ্যামিলি কার্ড আইডি', 'উৎস', 'আবেদনকারীর নাম', 'পরিচয়পত্র/জন্ম নম্বর', 'জন্ম তারিখ', 'অগ্রগতি', 'শেষ ট্যাব', 'সর্বশেষ আপডেট', 'মন্তব্য', 'অ্যাকশন']));
  assert.equal(migDraftCols.portalId, 1);
  assert.equal(migDraftCols.source, 2);
  assert.equal(migDraftCols.name, 3);
  assert.equal(migDraftCols.doc, 4);
  assert.equal(migDraftCols.progress, 6);
  assert.equal(migDraftCols.lastTab, 7);

  // 1c. Server index matching across apps + houses + cards (including 13<->17 digit NID & member cross-match)
  const srvApps = [
    {
      appId: 'APP_9112920443',
      canonicalDocNumber: '9112920443',
      applicantNameBn: 'হাচিনা খাতুন',
      applicantNameEn: 'HACHINA KHATUN',
      dob: '1987-04-03',
      mobileNumber: '01711223344',
      queueStatus: 'queued',
      collectorName: 'সজীব <script>',
      govFamilyId: '',
      memberCount: 4,
      readinessPct: 92,
      photoFlags: 'photo,signature,house',
      village: 'বসাকুষ্টিয়া',
      ward: 'ওয়ার্ড নং ০৭',
      union: 'কলিমহর',
      postcode: '7721',
      memberDocs: ['19582611038719194']
    }
  ];
  const srvHouses = [
    {
      docId: 'nid_9112920443',
      nid_number: '9112920443',
      village: 'বসাকুষ্টিয়া',
      lat: 23.794512,
      lng: 89.418224,
      accuracy: 9,
      notes: 'উত্তর পাড়া মসজিদের পাশে',
      survey_status: 'COMPLETED'
    }
  ];
  const idx = ctx.buildServerPortalLookupIndex(srvApps, srvHouses, []);
  const info = ctx.resolvePortalRowServerInfo(appliedRow, idx, 'applied');
  assert.equal(info.matched, true);
  assert.equal(info.hasLocation, true);
  assert.equal(info.village, 'বসাকুষ্টিয়া');
  assert.equal(info.ward, 'ওয়ার্ড নং ০৭');
  assert.equal(info.union, 'কলিমহর');
  assert.match(info.mapsUrl, /^https:\/\/www\.google\.com\/maps\?q=23\.794512,89\.418224$/);
  assert.ok(info.plusCode.length >= 8, 'Must compute Plus Code from lat/lng');
  assert.equal(info.needsSubmittedSync, true, 'Row on /applied with queued server status must flag needsSubmittedSync');
  assert.equal(info.needsGovIdLink, true, 'Row with portalId and empty server govFamilyId must flag needsGovIdLink');

  // Member cross-match on another portal row
  const memberRow = { portalId: '9828309141', docNumber: '19582611038719194', canonicalDocNumber: '19582611038719194', nameBn: 'মনোয়ারা খাতুন', dobIso: '1958-09-07', listType: 'applied' };
  const memberInfo = ctx.resolvePortalRowServerInfo(memberRow, idx, 'applied');
  assert.equal(memberInfo.matched, false);
  assert.ok(memberInfo.memberMatch && memberInfo.memberMatch.app.appId === 'APP_9112920443');

  // 1d. XSS-safe cell rendering & CSV export
  const cellHtml = ctx.buildPortalRowServerCellHtml(appliedRow, info, 'applied');
  assert.ok(!cellHtml.includes('<script>'), 'Collector name must be HTML-escaped');
  assert.match(cellHtml, /সজীব &lt;script&gt;/);
  assert.match(cellHtml, /বসাকুষ্টিয়া, ওয়ার্ড নং ০৭, কলিমহর/);
  assert.match(cellHtml, /23\.79451, 89\.41822/);
  assert.match(cellHtml, /data-fc-tbl-act="sync"/);
  assert.match(cellHtml, /data-fc-tbl-act="gps"/);
  assert.match(cellHtml, /data-fc-tbl-act="detail"/);

  const csvOut = ctx.buildPortalTableCsv([{ rowData: appliedRow, info }], { title: 'জমাকৃত নতুন এন্ট্রি তালিকা' });
  assert.ok(csvOut.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Excel Bangla support');
  assert.match(csvOut, /2723727331/);
  assert.match(csvOut, /9112920443/);
  assert.match(csvOut, /23\.794512/);
  assert.match(csvOut, /https:\/\/www\.google\.com\/maps\?q=23\.794512,89\.418224/);

  // 2. Worker lite=1 2000-row capacity & compact location fields (ward, union, postcode)
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const seeded = {};
  for (let i = 0; i < 560; i++) {
    const id = `APP_880000${String(i).padStart(4, '0')}`;
    seeded[id] = {
      appId: id,
      canonicalDocNumber: `880000${String(i).padStart(4, '0')}`,
      applicantNameBn: `আবেদন ${i}`,
      queueStatus: 'submitted',
      govFamilyId: `990000${String(i).padStart(4, '0')}`,
      roomCode: 'FC-101',
      village: 'বসাকুষ্টিয়া',
      ward: 'ওয়ার্ড নং ০৭',
      union: 'কলিমহর',
      postcode: '7721',
      lat: 23.79,
      lng: 89.41,
      updatedAtMs: 1735000000000 + i
    };
  }
  const bigR2 = createMockR2Bucket({ 'indexes/apps_summary.json': { apps: seeded } });
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('{}', { status: 404 }) });
  vm.runInContext(modBody, wCtx, { filename: 'cloudflare/worker.js' });
  const wEnv = { FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV: 'true', FC_ENVIRONMENT: 'development', FC_MEDIA: bigR2, ASSETS: { fetch: async () => new Response('ok') } };
  const bigRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&limit=2000&lite=1', {
    headers: { 'x-fc-room': 'FC-101' }
  }), wEnv, {});
  assert.equal(bigRes.status, 200);
  const bigJson = await bigRes.json();
  assert.equal(bigJson.applications.length, 560, 'Worker lite=1 must return >500 applications when requested');
  assert.equal(bigJson.applications[0].ward, 'ওয়ার্ড নং ০৭');
  assert.equal(bigJson.applications[0].union, 'কলিমহর');
  assert.equal(bigJson.applications[0].postcode, '7721');

  // 3. Server, Extension, and Companion Dashboard parity checks
  assert.match(srvSrc, /const maxAppLimit = liteMode \? 2000 : 500;/);
  assert.match(extSrc, /function enhanceExtPortalApplicationsTable\(/);
  assert.match(extSrc, /function callExtHousesApi\(/);
  assert.match(appJsSrc, /function resolveObserverAppLocation\(/);
  assert.match(appJsSrc, /obs-apps-table/);
  assert.match(indexHtmlSrc, /id="btnObsViewTable"/);
  assert.match(indexHtmlSrc, /id="btnObsExportCsv"/);
  assert.match(indexHtmlSrc, /data-obs-loc-filter="has_loc"/);
});

test('Multi-Page & Per-Status CSV Export Center: Formula-Injection Guard, Pagination Parser, Per-Status Filtering & Cross-Surface Parity', () => {
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const appJsSrc = readRepoFile('app.js');
  const indexHtmlSrc = readRepoFile('index.html');

  // 1. Extract and execute Bookmarklet CSV export helpers
  const bmCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'toBnDigits',
    'encodePlusCode',
    'PORTAL_BN_MONTH_MAP',
    'parseBnPortalDateToIso',
    'isValidTableCoord',
    'PORTAL_LIST_STATUS_SPECS',
    'SERVER_APP_STATUS_SPECS',
    'buildServerPortalLookupIndex',
    'resolvePortalRowServerInfo',
    'parseVuetifyPaginationText',
    'csvSafeCell',
    'buildPortalTableCsv',
    'buildServerAppsByStatusCsv',
    'groupPortalRowsByStatus'
  ], 'script');
  const ctx = createSandbox({
    window: { location: { pathname: '/online-application-family-card/applied' } }
  });
  vm.runInContext(bmCode, ctx);

  // 1a. Vuetify pagination text parsing (English & Bangla digits)
  assert.deepEqual({ ...ctx.parseVuetifyPaginationText('1-10 of 552') }, { start: 1, end: 10, total: 552 });
  assert.deepEqual({ ...ctx.parseVuetifyPaginationText('১১-২০ এর ৭১') }, { start: 11, end: 20, total: 71 });
  assert.deepEqual({ ...ctx.parseVuetifyPaginationText('—') }, { start: 0, end: 0, total: 0 });

  // 1b. CSV formula-injection guard & RFC-4180 escaping
  assert.equal(ctx.csvSafeCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(ctx.csvSafeCell('+12345'), `'+12345`);
  assert.equal(ctx.csvSafeCell('-100'), `'-100`);
  assert.equal(ctx.csvSafeCell('@SUM(A1:A2)'), `'@SUM(A1:A2)`);
  assert.equal(ctx.csvSafeCell('বসাকুষ্টিয়া, ওয়ার্ড ০৭'), `"বসাকুষ্টিয়া, ওয়ার্ড ০৭"`);

  // 1c. Per-status server CSV filtering (including submitted_no_gid) & house GPS merge
  const sampleApps = [
    {
      appId: 'APP_1', queueStatus: 'submitted', govFamilyId: '2723727331',
      canonicalDocNumber: '9112920443', applicantNameBn: 'হাচিনা খাতুন', village: 'বসাকুষ্টিয়া',
      ward: 'ওয়ার্ড নং ০৭', union: 'কলিমহর', collectorName: 'সজীব'
    },
    {
      appId: 'APP_2', queueStatus: 'submitted', govFamilyId: '',
      canonicalDocNumber: '19901234567890123', applicantNameBn: '=EVIL()', village: 'রামপুর',
      collectorName: 'আফ্রিদি'
    },
    {
      appId: 'APP_3', queueStatus: 'queued', govFamilyId: '',
      canonicalDocNumber: '1988123456', applicantNameBn: 'রহিমা বেগম', village: 'পাংশা',
      lat: 23.795, lng: 89.419, collectorName: 'রফিক'
    },
    {
      appId: 'APP_4', queueStatus: 'needs_fix', govFamilyId: '',
      canonicalDocNumber: '1995123456', applicantNameBn: 'সালমা খাতুন', fixNote: 'ছবি ঝাপসা'
    }
  ];
  const sampleHouses = [
    { docId: 'nid_9112920443', nid_number: '9112920443', lat: 23.794512, lng: 89.418224, accuracy: 8, notes: 'মসজিদের পাশে' }
  ];

  const allRes = ctx.buildServerAppsByStatusCsv(sampleApps, sampleHouses, [], 'all');
  assert.equal(allRes.count, 4);
  assert.ok(allRes.csv.startsWith('\uFEFF'));
  assert.ok(allRes.csv.includes("'=EVIL()"), 'Formula injection in applicant name must be neutralized');
  assert.ok(allRes.csv.includes('23.794512'), 'House GPS must merge into server status CSV');

  const subNoGidRes = ctx.buildServerAppsByStatusCsv(sampleApps, sampleHouses, [], 'submitted_no_gid');
  assert.equal(subNoGidRes.count, 1);
  assert.ok(subNoGidRes.csv.includes('APP_2') && !subNoGidRes.csv.includes('APP_1'));

  const fixRes = ctx.buildServerAppsByStatusCsv(sampleApps, sampleHouses, [], 'needs_fix');
  assert.equal(fixRes.count, 1);
  assert.ok(fixRes.csv.includes('APP_4') && fixRes.csv.includes('ছবি ঝাপসা'));

  // 1d. Grouping scraped portal rows by listType, verifyStatus, and serverStatus
  const grouped = ctx.groupPortalRowsByStatus([
    { rowData: { listType: 'applied', verifyStatus: 'যাচাইকৃত' }, info: { app: sampleApps[0], queueStatus: 'submitted' } },
    { rowData: { listType: 'applied', verifyStatus: 'যাচাই হয়নি' }, info: { app: sampleApps[2], queueStatus: 'queued' } },
    { rowData: { listType: 'drafts', verifyStatus: '' }, info: { app: null, house: sampleHouses[0] } },
    { rowData: { listType: 'migrated', verifyStatus: 'যাচাইকৃত' }, info: { app: null, house: null, card: null } }
  ]);
  assert.equal(grouped.byListType.applied.length, 2);
  assert.equal(grouped.byListType.drafts.length, 1);
  assert.equal(grouped.byListType.migrated.length, 1);
  assert.equal(grouped.byVerifyStatus.verified.length, 2);
  assert.equal(grouped.byVerifyStatus.unverified.length, 1);
  assert.equal(grouped.byServerStatus.submitted.length, 1);
  assert.equal(grouped.byServerStatus.queued.length, 1);
  assert.equal(grouped.byServerStatus.map_only.length, 1);
  assert.equal(grouped.byServerStatus.not_on_server.length, 1);

  // 2. Companion Web Dashboard CSV helpers (app.js)
  const appCode = extractDeclCode(appJsSrc, [
    'normalizeDigits',
    'isValidLatLng',
    'encodePlusCode',
    'resolveObserverAppLocation',
    'OBS_SERVER_STATUS_SPECS',
    'obsCsvSafeCell',
    'filterObserverAppsByStatusKey',
    'buildObserverAppsCsv'
  ]);
  const appCtx = createSandbox({ surveyHousesMap: new Map([['nid_9112920443', sampleHouses[0]]]) });
  vm.runInContext(appCode, appCtx);
  assert.equal(appCtx.obsCsvSafeCell('=1+1'), `'=1+1`);
  assert.equal(appCtx.filterObserverAppsByStatusKey(sampleApps, 'submitted_no_gid').length, 1);
  const dashCsv = appCtx.buildObserverAppsCsv(sampleApps, 'submitted');
  assert.ok(dashCsv.startsWith('\uFEFF'));
  assert.ok(dashCsv.includes('APP_1') && dashCsv.includes('APP_2') && !dashCsv.includes('APP_3'));
  assert.ok(dashCsv.includes('23.794512'));
  assert.ok(dashCsv.includes("'=EVIL()"));

  // 3. Cross-surface parity checks (Bookmarklet, Extension, Web Dashboard)
  assert.match(bmSrc, /function openPortalCsvExportModal\(/);
  assert.match(bmSrc, /async function scrapeAllPagesOfCurrentPortalTable\(/);
  assert.match(bmSrc, /async function scrapeAllPortalListsAllStatuses\(/);
  assert.match(extSrc, /function extCsvSafeCell\(/);
  assert.match(extSrc, /function buildExtPortalRowsCsv\(/);
  assert.match(extSrc, /function buildExtServerAppsByStatusCsv\(/);
  assert.match(extSrc, /async function scrapeExtAllPagesOfCurrentTable\(/);
  assert.match(extSrc, /async function scrapeExtAllPortalLists\(/);
  assert.match(extSrc, /function openExtPortalCsvExportModal\(/);
  assert.match(appJsSrc, /function openObserverCsvExportModal\(/);
  assert.match(indexHtmlSrc, /id="obsCsvExportModal"/);
  assert.match(indexHtmlSrc, /id="obsCsvExportModalBody"/);

  // 4. Not Submitted Yet (Valid NID + 18+ Age + Locations) in Bookmarklet & Extension
  const nsCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'toBnDigits',
    'encodePlusCode',
    'PORTAL_BN_MONTH_MAP',
    'parseBnPortalDateToIso',
    'isValidTableCoord',
    'buildServerPortalLookupIndex',
    'resolvePortalRowServerInfo',
    'csvSafeCell',
    'parseFlexibleDobToUtcDate',
    'validateAdultNid18Plus',
    'collectNotSubmitted18PlusApps',
    'buildNotSubmitted18PlusCsv'
  ], 'script');
  const nsCtx = createSandbox({});
  vm.runInContext(nsCode, nsCtx);

  const asOf = new Date('2026-12-27T00:00:00Z');
  // Valid adult 10-digit Smart NID + 18+ DOB
  const ok10 = nsCtx.validateAdultNid18Plus('1912913801', '03/04/1952', asOf);
  assert.equal(ok10.valid, true);
  assert.equal(ok10.nidKind, 'smart_10');
  assert.equal(ok10.age, 74);

  // Reject under-18 minor even with 10-digit ID
  const minor = nsCtx.validateAdultNid18Plus('1912913802', '2012-05-01', asOf);
  assert.equal(minor.valid, false);
  assert.equal(minor.reason, 'under_18');

  // Reject 17-digit child BRC (prefix 2023 > 2026-18)
  const childBrc = nsCtx.validateAdultNid18Plus('20238217335108670', '2002-10-15', asOf);
  assert.equal(childBrc.valid, false);
  assert.equal(childBrc.reason, 'child_brc_under_18');

  // Reject Unix timestamp auto-draft ID
  const tsDraft = nsCtx.validateAdultNid18Plus('17970554036338', '', asOf);
  assert.equal(tsDraft.valid, false);
  assert.equal(tsDraft.reason, 'timestamp_draft_id');

  // Collect unsubmitted 18+ apps with merged house GPS & duplicate-mobile detection
  const nsApps = [
    { appId: 'APP_1912913801', canonicalDocNumber: '1912913801', applicantNameBn: 'অঞ্জলী', dob: '03/04/1952', queueStatus: 'queued', village: 'বসাকুষ্টিয়া', collectorName: 'সজীব', mobileNumber: '01816336237' },
    { appId: 'APP_9112920443', canonicalDocNumber: '9112920443', applicantNameBn: 'হাচিনা খাতুন', dob: '1987-04-03', queueStatus: 'submitted', govFamilyId: '2723727331', mobileNumber: '01989877096' },
    { appId: 'APP_20238217335108670', canonicalDocNumber: '20238217335108670', applicantNameBn: 'শিশু বিআরসি', dob: '2002-10-15', queueStatus: 'queued' },
    { appId: 'DRAFT_1797055403633_8xll', canonicalDocNumber: '17970554036338', applicantNameBn: '', queueStatus: 'draft' },
    { appId: 'APP_2812926315', canonicalDocNumber: '2812926315', applicantNameBn: 'আবিরন নেছা', dob: '02/07/1959', queueStatus: 'submitted', govFamilyId: '', village: 'বসাকুষ্টিয়া', collectorName: 'আফ্রিদী' }
  ];
  const nsHouses = [
    { docId: 'nid_1912913801', nid_number: '1912913801', lat: 23.773257, lng: 89.320394, accuracy: 5, village: 'বসাকুষ্টিয়া' }
  ];
  const scraped = {
    migration_drafts: { rows: [{ rowData: { docNumber: '2812926315', canonicalDocNumber: '2812926315', progressText: '৫/১০' } }] }
  };
  const nsOut = nsCtx.collectNotSubmitted18PlusApps(nsApps, nsHouses, [], scraped, asOf);
  assert.equal(nsOut.length, 2, 'Must keep only 2 valid 18+ unsubmitted NIDs (excluding Gov-ID submitted, child BRC, and blank timestamp draft)');
  assert.equal(nsOut[0].nid, '1912913801');
  assert.equal(nsOut[0].hasLocation, true);
  assert.match(nsOut[0].mapsUrl, /23\.773257,89\.320394/);
  assert.equal(nsOut[1].nid, '2812926315');
  assert.match(nsOut[1].portalDraftLabel, /স্থানান্তরিত ড্রাফট/);

  const nsCsv = nsCtx.buildNotSubmitted18PlusCsv(nsOut);
  assert.ok(nsCsv.startsWith('\uFEFF'));
  assert.ok(nsCsv.includes('1912913801') && nsCsv.includes('23.773257') && nsCsv.includes('অঞ্জলী'));

  assert.match(bmSrc, /data-tq-filter="not_submitted_18"/);
  assert.match(bmSrc, /data-fc-tbl-bar-act="not_submitted_18"/);
  assert.match(bmSrc, /function openNotSubmitted18PlusModal\(/);
  assert.match(extSrc, /data-etq-filter="not_submitted_18"/);
  assert.match(extSrc, /data-fc-ext-bar="not_submitted_18"/);
  assert.match(extSrc, /function openExtNotSubmitted18PlusModal\(/);

  // 5. Not-Listed (তালিকাভুক্ত নয় তালিকা / বাদ পড়া) Dialog Scanner & Auto-Fill
  const nlCode = extractDeclCode(bmSrc, [
    'normalizeDigits',
    'normalizeBn',
    'PORTAL_BN_MONTH_MAP',
    'parseBnPortalDateToIso',
    'parseFlexibleDobToUtcDate',
    'getActiveNotListedDialog',
    'collectNotListedDialogInputs',
    'fillNotListedEntryDialog'
  ], 'script');
  const nlCtx = createSandbox({
    Event: class { constructor(t) { this.type = t; } },
    location: { pathname: '/online-application-family-card/not-listed' },
    getSavedAddressConfig: () => ({ village: 'বসাকুষ্টিয়া', postcode: '7721' })
  });
  vm.runInContext(nlCode, nlCtx);

  const makeMockField = (labelText, opts = {}) => {
    const ctrl = {
      value: opts.initial || '',
      disabled: Boolean(opts.disabled),
      readOnly: Boolean(opts.readOnly),
      events: [],
      dispatchEvent(ev) { this.events.push(ev.type); }
    };
    return {
      ctrl,
      wrapper: {
        querySelector: (sel) => {
          if (sel.includes('label')) return { textContent: labelText };
          if (sel.includes('textarea') || sel.includes('input')) return ctrl;
          return null;
        }
      }
    };
  };
  const fName = makeMockField('নাম (বাংলা) *');
  const fFather = makeMockField('পিতার নাম (বাংলা)');
  const fMother = makeMockField('মাতার নাম (বাংলা)');
  const fSpouse = makeMockField('স্বামীর নাম (বাংলা)');
  const fNid = makeMockField('এনআইডি');
  const fDob = makeMockField('জন্ম তারিখ');
  const fMobile = makeMockField('মোবাইল');
  const fMembers = makeMockField('পরিবারের সদস্য সংখ্যা');
  const fFixedAddr = makeMockField('ঠিকানা (নির্ধারিত এলাকা) *', { readOnly: true, initial: 'ঢাকা, রাজবাড়ী, পাংশা' });
  const fWard = makeMockField('ওয়ার্ড *', { disabled: true, initial: 'ওয়ার্ড নং ০৭' });
  const fDetailAddr = makeMockField('বিস্তারিত ঠিকানা (ঐচ্ছিক)');
  const fReason = makeMockField('মন্তব্য / কারণ');
  const allWrappers = [fName, fFather, fMother, fSpouse, fNid, fDob, fMobile, fMembers, fFixedAddr, fWard, fDetailAddr, fReason];

  const mockForm = {
    querySelectorAll: (sel) => {
      if (sel.includes('label')) return allWrappers.map((w) => w.wrapper.querySelector('label'));
      if (sel.includes('.v-input')) return allWrappers.map((w) => w.wrapper);
      return [];
    }
  };
  const mockDlg = {
    querySelector: (sel) => (sel.includes('form') ? mockForm : null),
    querySelectorAll: (sel) => mockForm.querySelectorAll(sel)
  };
  const mockDoc = {
    querySelector: (sel) => (sel.includes('#family-card-not-listed-list') ? {} : null),
    querySelectorAll: (sel) => (sel.includes('.v-dialog') ? [mockDlg] : [])
  };

  assert.equal(nlCtx.getActiveNotListedDialog(mockDoc), mockDlg, 'Must detect active Not-Listed নতুন এন্ট্রি dialog');
  const filledCount = nlCtx.fillNotListedEntryDialog({
    name_bn: 'মোছাঃ ফাতেমা খাতুন',
    father_name_bn: 'স্বামী: মোঃ করিম মিয়া',
    mother_name_bn: 'হালিমা খাতুন',
    nid_number: '১৯৮৭২৩৪৫৬৭',
    dob: '০৩/০৪/১৯৮৭',
    mobile_number: '০১৭১১-২২৩৩৪৪',
    memberCount: 4,
    reason: 'সিম নিজের এনআইডিতে নয়'
  }, mockDlg);

  assert.ok(filledCount >= 7, `Must fill all mapped Not-Listed dialog fields (filled=${filledCount})`);
  assert.equal(fName.ctrl.value, 'মোছাঃ ফাতেমা খাতুন');
  assert.equal(fFather.ctrl.value, '', 'Husband-prefixed father string must route cleanly to spouse field');
  assert.equal(fSpouse.ctrl.value, 'মোঃ করিম মিয়া');
  assert.equal(fMother.ctrl.value, 'হালিমা খাতুন');
  assert.equal(fNid.ctrl.value, '1987234567');
  assert.equal(fDob.ctrl.value, '1987-04-03');
  assert.equal(fMobile.ctrl.value, '01711223344');
  assert.equal(fMembers.ctrl.value, '4');
  assert.equal(fDetailAddr.ctrl.value, 'বসাকুষ্টিয়া, 7721');
  assert.equal(fReason.ctrl.value, 'সিম নিজের এনআইডিতে নয়');
  assert.equal(fFixedAddr.ctrl.value, 'ঢাকা, রাজবাড়ী, পাংশা', 'Readonly address must never be overwritten');
  assert.equal(fWard.ctrl.value, 'ওয়ার্ড নং ০৭', 'Disabled ward must never be overwritten');

  assert.match(bmSrc, /function enhanceNotListedDialog\(/);
  assert.match(bmSrc, /#family-card-not-listed-list/);
  assert.match(extSrc, /function enhanceExtNotListedDialog\(/);
  assert.match(extSrc, /function fillExtNotListedEntryDialog\(/);
  assert.match(extSrc, /#family-card-not-listed-list/);

  // 6. QA Regression: card.family_id === NID must NEVER pollute govFamilyId or hide needsGovIdLink
  const qaIdx = nsCtx.buildServerPortalLookupIndex(
    [{ appId: 'APP_8256316079', canonicalDocNumber: '8256316079', applicantNameBn: 'মোছাঃ শিমা খাতুন', queueStatus: 'submitted', govFamilyId: '' }],
    [{ docId: 'nid_8256316079', nid_number: '8256316079', family_id: '8256316079', lat: 23.77, lng: 89.33 }],
    [{ family_id: '8256316079', nid_number: '8256316079' }]
  );
  const qaRow = { portalId: '4592355773', docNumber: '8256316079', canonicalDocNumber: '8256316079', nameBn: 'মোছাঃ শিমা খাতুন', listType: 'applied' };
  const qaInfo = nsCtx.resolvePortalRowServerInfo(qaRow, qaIdx, 'applied');
  assert.equal(qaInfo.govFamilyId, '', 'Must reject fallback house/card family_id that equals the applicant NID');
  assert.equal(qaInfo.needsGovIdLink, true, 'Must still flag needsGovIdLink when app.govFamilyId is empty even if card.family_id equals NID');
  assert.match(extSrc, /pickExtGovId/);
  assert.match(extSrc, /fresh\.setSelectionRange\(pos, pos\)/);

  // 7. Regression: Zero stale portalTableServerCache refs & zero TDZ boot crashes
  assert.doesNotMatch(bmSrc, /\bportalTableServerCache\b/, 'Must never reference undefined portalTableServerCache');
  const bmBootIdx = bmSrc.indexOf('// Boot Top Queue Tray & Live Sync AFTER all Section 12A/12B/12C declarations');
  assert.ok(bmBootIdx > bmSrc.indexOf('let portalScrapedListsCache = {};'), 'Bookmarklet boot must run after portalScrapedListsCache declaration');
  assert.ok(bmBootIdx > bmSrc.indexOf('let portalTableHousesCache ='), 'Bookmarklet boot must run after portalTableHousesCache declaration');
  assert.ok(bmBootIdx > bmSrc.indexOf('let portalTableAllAppsCache ='), 'Bookmarklet boot must run after portalTableAllAppsCache declaration');
  assert.ok(bmBootIdx > bmSrc.indexOf('const PORTAL_BN_MONTH_MAP ='), 'Bookmarklet boot must run after PORTAL_BN_MONTH_MAP declaration');

  const extBootIdx = extSrc.indexOf('// Boot Extension Top Queue Tray AFTER all Portal Table');
  assert.ok(extBootIdx > extSrc.indexOf('let extScrapedListsCache = {};'), 'Extension boot must run after extScrapedListsCache declaration');
  assert.ok(extBootIdx > extSrc.indexOf('let extPortalHousesCache ='), 'Extension boot must run after extPortalHousesCache declaration');
  assert.ok(extBootIdx > extSrc.indexOf('const EXT_PORTAL_BN_MONTHS ='), 'Extension boot must run after EXT_PORTAL_BN_MONTHS declaration');

  // Execute full bookmarklet.js in a minimal DOM sandbox to guarantee zero boot-time ReferenceError/TDZ
  const elById = new Map();
  const makeEl = (tag = 'div') => {
    const attrs = new Map();
    const children = [];
    return {
      tagName: tag.toUpperCase(), id: '', className: '', style: { cssText: '' }, dataset: {}, value: '', textContent: '', _innerHTML: '',
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v) {
        this._innerHTML = String(v || '');
        const re = /\bid="([^"]+)"/g;
        let m;
        while ((m = re.exec(this._innerHTML)) !== null) {
          if (!elById.has(m[1])) { const st = makeEl('div'); st.id = m[1]; elById.set(m[1], st); }
        }
      },
      children, childNodes: children, parentNode: null, isConnected: true,
      classList: { _s: new Set(), add(...a) { a.forEach((x) => this._s.add(x)); }, remove(...a) { a.forEach((x) => this._s.delete(x)); }, toggle(x, f) { if (f === undefined) { if (this._s.has(x)) this._s.delete(x); else this._s.add(x); } else if (f) this._s.add(x); else this._s.delete(x); }, contains(x) { return this._s.has(x); } },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { if (c) { c.parentNode = this; children.push(c); if (c.id) elById.set(c.id, c); } return c; },
      append(...cs) { cs.forEach((c) => this.appendChild(c)); },
      insertBefore(c) { return this.appendChild(c); },
      remove() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
      querySelector(sel) { if (sel?.startsWith('#')) { const id = sel.slice(1).split(/[\s.:[]/)[0]; if (elById.has(id)) return elById.get(id); const s = makeEl('div'); s.id = id; elById.set(id, s); return s; } return null; },
      querySelectorAll() { return []; }, closest() { return null; },
      getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 40, right: 100, bottom: 40 }; },
      focus() {}, blur() {}, click() {}
    };
  };
  const head = makeEl('head');
  const body = makeEl('body');
  const docEl = makeEl('html');
  docEl.appendChild(head); docEl.appendChild(body);
  const mkStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } }; };
  const bootFetches = [];
  const bootDoc = { head, body, documentElement: docEl, hidden: false, readyState: 'complete', createElement: makeEl, createTextNode: (t) => ({ textContent: String(t) }), getElementById: (id) => elById.get(id) || null, querySelector: (sel) => (sel?.startsWith('#') ? (elById.get(sel.slice(1)) || null) : null), querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
  const bootStore = mkStore();
  bootStore.setItem('fc_device_session_v1:FC-101', JSON.stringify({ room: 'FC-101', token: 'boot-test-session', expiresAtMs: Date.now() + 3600000 }));
  const bootWin = {
    document: bootDoc,
    location: { href: 'https://fc.bhata.gov.bd/online-application-family-card/applied', hostname: 'fc.bhata.gov.bd', pathname: '/online-application-family-card/applied', origin: 'https://fc.bhata.gov.bd', search: '' },
    history: { pushState() {}, replaceState() {} },
    navigator: { userAgent: 'Mozilla/5.0', onLine: true, clipboard: { writeText: async () => {} } },
    localStorage: bootStore, sessionStorage: mkStore(),
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(t) { this.type = t; } },
    CustomEvent: class { constructor(t, d) { this.type = t; this.detail = d?.detail; } },
    Blob, URL, FormData, Headers, AbortController, Response, Request,
    fetch: async (url) => {
      bootFetches.push(String(url));
      return new Response(JSON.stringify({ success: true, applications: [], houses: [], cards: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    console: { log() {}, warn() {}, error() {}, info() {} }
  };
  bootWin.window = bootWin; bootWin.self = bootWin; bootWin.globalThis = bootWin;
  vm.runInContext(bmSrc, vm.createContext(bootWin), { filename: 'bookmarklet_full_boot.js' });
  assert.equal(bootWin.__familyCardAssistantLoaded, true, 'Full bookmarklet boot must reach completion without TDZ/ReferenceError');
  assert.ok(elById.has('fc-bm-top-queue-bar'), 'Top queue bar must mount on boot');
  assert.ok(bootFetches.some((u) => u.includes('/api/v2/applications')), 'Bookmarklet must immediately fetch /api/v2/applications on boot when authorized');
});

test('Lightweight Location Mode: Live Nearby Radar & continuous watchPosition removed from Main App and Clone App (one-tap GPS + Google Maps preserved)', () => {
  const mainHtml = readRepoFile('index.html');
  const mainJs = readRepoFile('app.js');
  const mainCss = readRepoFile('style.css');
  const cloneHtml = readRepoFile('public/online-application-family-card/index.html');
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  const cloneCss = readRepoFile('public/online-application-family-card/style.css');

  // 1. Main App: Nearby Radar & continuous watchPosition removed; one-tap locate + map preserved
  for (const id of ['liveNearbyRadarCard', 'btnNearbyToggleRadar', 'btnLiveGpsTrack', 'btnMapAutoFollow', 'mapLiveAtHouseHud']) {
    assert.ok(!mainHtml.includes(`id="${id}"`), `Main index.html must not contain removed radar element #${id}`);
  }
  assert.ok(mainHtml.includes('id="btnCenterMyLocation"') && mainHtml.includes('id="surveyMap"'), 'Main index.html must preserve one-tap locate button and map');
  assert.ok(!mainCss.includes('.nearby-radar-card') && !mainCss.includes('.map-live-house-hud'), 'Main style.css must not carry unused nearby radar CSS');
  assert.ok(!mainJs.includes('navigator.geolocation.watchPosition'), 'Main app.js must not run continuous watchPosition');
  assert.ok(mainJs.includes('navigator.geolocation.getCurrentPosition'), 'Main app.js must preserve single-shot getCurrentPosition');
  assert.ok(!mainJs.includes('tile.openstreetmap.org'), 'Main app.js must not use Referer-blocked tile.openstreetmap.org');

  // 2. Clone App: Nearby Radar panel, Leaflet map & continuous watchPosition removed; one-tap form GPS preserved
  assert.ok(!cloneHtml.includes('leaflet@1.9.4'), 'Clone index.html must not load heavy Leaflet library after radar removal');
  for (const id of ['btnToggleNearbyRadar', 'oaLiveAtHouseBar', 'oaNearbyPanel', 'btnWizardOpenNearby', 'oaNearbyMap']) {
    assert.ok(!cloneHtml.includes(`id="${id}"`), `Clone index.html must not contain removed radar element #${id}`);
  }
  assert.ok(!cloneCss.includes('.oa-nearby-panel') && !cloneCss.includes('.oa-live-house-bar'), 'Clone style.css must not carry unused nearby radar CSS');
  assert.ok(!cloneJs.includes('navigator.geolocation.watchPosition'), 'Clone app.js must not run continuous watchPosition');
  assert.ok(cloneJs.includes('navigator.geolocation.getCurrentPosition'), 'Clone app.js must preserve single-shot form GPS capture');
  assert.ok(!cloneJs.includes('fetchCloneNearbySpatialData') && !cloneJs.includes('renderOaNearbyMap'), 'Clone app.js must not include removed radar functions');
  assert.ok(!readRepoFile('bookmarklet/bookmarklet.js').includes('navigator.geolocation.watchPosition'), 'Bookmarklet must not use watchPosition');
  assert.ok(!readRepoFile('extension/content.js').includes('navigator.geolocation.watchPosition'), 'Extension must not use watchPosition');
});

test('Cloudflare quota protection: no 403 infinite recursion, _routes.json v2 zombie shield, CORS preflight cache, SSE clean reconnect, isolate auth cache & client circuit breakers', () => {
  const routesJson = JSON.parse(readRepoFile('public/_routes.json'));
  assert.equal(routesJson.version, 1);
  assert.ok(Array.isArray(routesJson.include) && routesJson.include.includes('/api/v2/*'), 'public/_routes.json must route /api/v2/* to Worker');
  assert.ok(!routesJson.include.includes('/api/*'), 'public/_routes.json must NOT route legacy /api/* zombie-extension paths to Worker');
  assert.ok(!routesJson.include.includes('/*'), 'public/_routes.json must not wildcard all static assets');

  const workerSrc = readRepoFile('cloudflare/worker.js');
  assert.ok(workerSrc.includes("'Access-Control-Max-Age': '86400'"), 'worker.js CORS_HEADERS must cache preflights for 24h');
  assert.ok(workerSrc.includes("rawPath.startsWith('/api/v2/')"), 'worker.js must normalize /api/v2/* to /api/*');
  assert.ok(workerSrc.includes('AUTH_ISOLATE_CACHE_TTL_MS') && workerSrc.includes('readAuthIsolateCache'), 'worker.js must isolate-cache auth/revocation/collector R2 lookups');
  assert.ok(workerSrc.includes('event: reconnect\\ndata:'), 'worker.js SSE must send clean reconnect event instead of triggering 403 retry on consumed one-time ticket');
  assert.ok(!workerSrc.includes('cards/backups/${docId}'), 'worker.js must not write legacy cards/backups/* snapshots');
  assert.match(workerSrc, /setTimeout\(r,\s*(?:3000|6000|nextWaitMs)\)/, 'worker.js SSE must tick at >=3s or adaptive intervals to save R2 reads');

  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  assert.ok(bmSrc.includes('enhancePortalApplicationsTable(true, { skipFetch: true })'), 'Bookmarklet fetchPortalTableServerData must pass skipFetch:true to prevent infinite recursion');
  assert.ok(bmSrc.includes('portalTableLastAttemptMs') && bmSrc.includes('isBmApiPausedForRoom'), 'Bookmarklet must enforce cooldown & 403/405 circuit breaker');
  assert.ok(!bmSrc.includes('&t=${Date.now()}'), 'Bookmarklet must not bust CORS preflight cache with &t=Date.now()');
  assert.ok(bmSrc.includes("es.addEventListener('reconnect'"), 'Bookmarklet SSE must handle clean reconnect event');

  const extSrc = readRepoFile('extension/content.js');
  assert.ok(extSrc.includes('enhanceExtPortalApplicationsTable(true, { skipFetch: true })'), 'Extension fetchExtPortalTableServerData must pass skipFetch:true to prevent infinite recursion');
  assert.ok(extSrc.includes('extPortalTableLastAttemptMs') && extSrc.includes('isExtApiPausedForRoom'), 'Extension must enforce cooldown & 403/405 circuit breaker');
  assert.ok(!extSrc.includes('&t=${Date.now()}'), 'Extension must not bust CORS preflight cache with &t=Date.now()');
  assert.ok(!extSrc.includes("const liteParam = forceRefresh ? '' : '&lite=1'"), 'Extension must always request &lite=1 to avoid 10ms CPU limit breaches');
  assert.ok(extSrc.includes('if (document.hidden || isExtApiPausedForRoom(roomCode, false)) return;'), 'Extension intervals must pause in hidden tabs and when auth-blocked');

  const mainJs = readRepoFile('app.js');
  assert.ok(mainJs.includes('isMainApiPausedForRoom') && mainJs.includes('resetMainApiCircuitBreaker'), 'Main app.js must include auth/405 circuit breaker');
  assert.ok(!mainJs.includes('&t=${Date.now()}') && !mainJs.includes('?t=${Date.now()}'), 'Main app.js must not bust CORS preflight cache with t=Date.now()');

  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  assert.ok(cloneJs.includes('isCloneApiPausedForRoom') && cloneJs.includes('resetCloneApiCircuitBreaker'), 'Clone app.js must include auth/405 circuit breaker');
  assert.ok(cloneJs.includes('mapCloneApiPathToV2'), 'Clone app.js must route data calls through /api/v2/* and strip cache-busters');

  // Strict full-server access-token security audit invariants
  assert.ok(workerSrc.includes("if (path.startsWith('/api/'))"), 'worker.js must default-deny ALL /api/* routes');
  assert.ok(!workerSrc.includes("|| String(env?.FC_ALLOW_UNAUTHENTICATED_LOCAL_DEV"), 'worker.js CORS dev check must require && FC_ENVIRONMENT === development');
  assert.ok(!bmSrc.includes("headers['x-collector-token'] = fallbackToken"), 'Bookmarklet must not persist/fallback to raw room access token');
  assert.ok(!extSrc.includes("headers['x-collector-token'] = fallbackToken"), 'Extension must not persist/fallback to raw room access token');
  assert.ok(!extSrc.includes('navigator.sendBeacon(EDGE_SURVEY_TIMER_API'), 'Extension must not send unauthenticated sendBeacon to /api/survey-timer');
  const srvSrc = readRepoFile('server/server.js');
  assert.ok(srvSrc.includes('timingSafeEqualServerStr') && srvSrc.includes('isAllowedServerCorsOrigin'), 'server.js must use timing-safe token comparison and strict CORS allowlist');
});

test('Full /admin Control Panel: zero-trust auth, dynamic room tokens, room pause, remote config kill-switches, master CRUD, R2 maintenance & UI parity', async () => {
  // 1. Static UI & security checks
  const adminHtml = readRepoFile('public/admin/index.html');
  const adminJs = readRepoFile('public/admin/app.js');
  const adminCss = readRepoFile('public/admin/style.css');
  assert.match(adminHtml, /id="adminLoginGate"/);
  assert.match(adminHtml, /data-tab="overview"/);
  assert.match(adminHtml, /data-tab="remote"/);
  assert.match(adminHtml, /data-tab="rooms"/);
  assert.match(adminHtml, /data-tab="sessions"/);
  assert.match(adminHtml, /data-tab="data"/);
  assert.match(adminHtml, /data-tab="broadcast"/);
  assert.match(adminHtml, /data-tab="telemetry"/);
  assert.match(adminHtml, /data-tab="maintenance"/);
  assert.ok(adminCss.includes('.login-gate') && adminCss.includes('.rooms-grid'));
  assert.ok(adminJs.includes('sessionStorage.setItem(SESSION_KEY') && !adminJs.includes('localStorage'), '/admin must only store short-lived admin session in sessionStorage, never localStorage');
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public/admin/app.js')], { stdio: 'pipe' });

  // 2. Worker /api/admin/* end-to-end tests in sandbox with mock R2
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const r2 = createMockR2Bucket();
  // Seed a bloated houses index, a backup artifact, and a stray test room to verify maintenance
  await r2.put('indexes/houses_compact.json', JSON.stringify({
    houses: {
      h_1: { docId: 'h_1', lady_name: 'রাহেলা বেগম', room_code: 'FC-101', lat: 23.77, lng: 89.32, photo_data: 'data:image/jpeg;base64,' + 'A'.repeat(2500) }
    },
    cards: {}
  }));
  await r2.put('indexes/apps_summary.backup_pre_compact.json', JSON.stringify({ apps: {} }));
  await r2.put('rooms/DIAG-99/state.json', JSON.stringify({ room: 'DIAG-99', meta: {}, peers: {}, messages: [] }));

  const wCtx = createSandbox({
    Response,
    Request,
    Headers,
    AbortController,
    fetch: async () => new Response('ok', { status: 200 }),
  });
  vm.runInContext(modBody, wCtx);

  const env = {
    FC_ENVIRONMENT: 'production',
    FC_ADMIN_TOKEN: 'SUPER_ADMIN_SECRET_999',
    FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['ROOM_101_TOKEN'] }),
    FC_MEDIA: r2,
    ASSETS: { fetch: async () => new Response('<html>admin</html>', { status: 200 }) }
  };
  const callWorker = (u, init = {}) => wCtx.__workerExport.fetch(new Request(`https://familycard-10n.pages.dev${u}`, init), env, { waitUntil() {} });

  // 2a. Default-deny /api/admin/* for unauthenticated & regular room tokens
  assert.equal((await callWorker('/api/admin/overview')).status, 403);
  assert.equal((await callWorker('/api/admin/overview', { headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'ROOM_101_TOKEN' } })).status, 403);
  assert.equal((await callWorker('/api/admin/config', { method: 'PUT', headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'ROOM_101_TOKEN', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);

  // 2b. Login rejects wrong token, accepts valid FC_ADMIN_TOKEN and returns 4h x-admin-session
  const badLogin = await callWorker('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'WRONG' }) });
  assert.equal(badLogin.status, 403);
  const okLogin = await callWorker('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'SUPER_ADMIN_SECRET_999' }) });
  assert.equal(okLogin.status, 200);
  const loginJson = await okLogin.json();
  assert.equal(loginJson.success, true);
  assert.ok(loginJson.sessionToken && loginJson.sessionToken.length >= 32);
  const adminHdrs = { 'x-admin-session': loginJson.sessionToken, 'Content-Type': 'application/json' };

  // 2c. Overview loads cleanly with x-admin-session
  const ovRes = await callWorker('/api/admin/overview', { headers: adminHdrs });
  assert.equal(ovRes.status, 200);
  const ovJson = await ovRes.json();
  assert.equal(ovJson.success, true);
  assert.equal(ovJson.houseStats.total, 1);
  assert.ok(ovJson.r2Stats.backupArtifacts.some((b) => b.key.includes('backup_pre_compact')));

  // 2d. Dynamic room creation + token auth + room pause enforcement
  const createRoomRes = await callWorker('/api/admin/rooms', {
    method: 'POST',
    headers: adminHdrs,
    body: JSON.stringify({ action: 'upsert_room', room: 'FC-202', label: 'Ward 2', token: 'DYN_TOK_202_SECRET' })
  });
  assert.equal(createRoomRes.status, 200);
  const dynRoomPing = await callWorker('/api/room-messages?room=FC-202&metaOnly=1', {
    headers: { 'x-fc-room': 'FC-202', 'x-collector-token': 'DYN_TOK_202_SECRET' }
  });
  assert.equal(dynRoomPing.status, 200);

  // Pause FC-202 -> room client immediately gets 403
  await callWorker('/api/admin/rooms', {
    method: 'POST',
    headers: adminHdrs,
    body: JSON.stringify({ action: 'toggle_pause', room: 'FC-202', paused: true })
  });
  const pausedPing = await callWorker('/api/room-messages?room=FC-202&metaOnly=1', {
    headers: { 'x-fc-room': 'FC-202', 'x-collector-token': 'DYN_TOK_202_SECRET' }
  });
  assert.equal(pausedPing.status, 403);
  assert.equal((await pausedPing.json()).roomPaused, true);

  // 2e. Remote Config save + piggyback on /api/room-messages & /api/info + server-side kill-switch enforcement
  const cfgPut = await callWorker('/api/admin/config', {
    method: 'PUT',
    headers: adminHdrs,
    body: JSON.stringify({
      config: {
        surfaces: { web: true, clone: true, bookmarklet: false, extension: true },
        features: { allowNewSubmissions: false, ocrEnabled: true },
        ai: { serverOcrEnabled: false, defaultProvider: 'gemini_free', forceProvider: true },
        announcement: { enabled: true, level: 'warning', title: 'নোটিশ', text: 'সন্ধ্যা ৬টায় সার্ভার আপডেট' }
      }
    })
  });
  assert.equal(cfgPut.status, 200);
  const cfgSaved = (await cfgPut.json()).config;
  assert.equal(cfgSaved.surfaces.bookmarklet, false);

  const roomMetaRes = await callWorker('/api/room-messages?room=FC-101&metaOnly=1', {
    headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'ROOM_101_TOKEN' }
  });
  const roomMetaJson = await roomMetaRes.json();
  assert.equal(roomMetaJson.meta.remoteConfig.surfaces.bookmarklet, false);
  assert.equal(roomMetaJson.meta.remoteConfig.announcement.title, 'নোটিশ');

  // Server-side kill-switch blocks non-admin new submission & server OCR
  const blockedSub = await callWorker('/api/applications', {
    method: 'POST',
    headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'ROOM_101_TOKEN', 'Content-Type': 'application/json' },
    body: JSON.stringify({ room_code: 'FC-101', payload: { step1: { docNumber: '19901234567890123' } } })
  });
  assert.equal(blockedSub.status, 403);

  const blockedOcr = await callWorker('/api/ocr-nid', {
    method: 'POST',
    headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'ROOM_101_TOKEN', 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageBase64: 'AAAA' })
  });
  assert.equal(blockedOcr.status, 503);

  // 2f. Pairing mint + single-session instant kick
  const mintRes = await callWorker('/api/admin/rooms', {
    method: 'POST',
    headers: adminHdrs,
    body: JSON.stringify({ action: 'mint_pairing', room: 'FC-101', collectorName: 'রহিম' })
  });
  const mintJson = await mintRes.json();
  assert.ok(mintJson.code && mintJson.code.length === 12);
  const exchJson = await (await callWorker(`/api/pairing-code?code=${mintJson.code}`)).json();
  assert.ok(exchJson.sessionToken);
  const sessListJson = await (await callWorker('/api/admin/sessions', { headers: adminHdrs })).json();
  assert.equal(sessListJson.sessions.length, 1);
  const targetHash = sessListJson.sessions[0].tokenHash;
  await callWorker(`/api/admin/sessions?hash=${targetHash}`, { method: 'DELETE', headers: adminHdrs });
  const kickedRes = await callWorker('/api/room-messages?room=FC-101&metaOnly=1', {
    headers: { 'x-fc-room': 'FC-101', 'x-device-session': exchJson.sessionToken }
  });
  assert.equal(kickedRes.status, 403);

  // 2g. R2 Maintenance: compact_houses, delete_backup_artifacts, delete_test_rooms
  const compRes = await (await callWorker('/api/admin/maintenance', { method: 'POST', headers: adminHdrs, body: JSON.stringify({ action: 'compact_houses' }) })).json();
  assert.equal(compRes.success, true);
  assert.ok(compRes.afterBytes < compRes.beforeBytes, 'compact_houses should shrink bloated houses_compact.json');

  const delBkRes = await (await callWorker('/api/admin/maintenance', { method: 'POST', headers: adminHdrs, body: JSON.stringify({ action: 'delete_backup_artifacts' }) })).json();
  assert.ok(delBkRes.deletedKeys.includes('indexes/apps_summary.backup_pre_compact.json'));

  const delTestRoomsRes = await (await callWorker('/api/admin/maintenance', { method: 'POST', headers: adminHdrs, body: JSON.stringify({ action: 'delete_test_rooms' }) })).json();
  assert.ok(delTestRoomsRes.deletedRooms.includes('DIAG-99'));

  // 2h. Admin logout invalidates x-admin-session immediately
  const logoutRes = await callWorker('/api/admin/logout', { method: 'POST', headers: adminHdrs });
  assert.equal(logoutRes.status, 200);
  const afterLogoutRes = await callWorker('/api/admin/overview', { headers: adminHdrs });
  assert.equal(afterLogoutRes.status, 403);

  // 2i. All 4 clients contain remote admin config hooks
  assert.ok(readRepoFile('app.js').includes('applyWebRemoteAdminConfig'));
  assert.ok(readRepoFile('public/online-application-family-card/app.js').includes('applyCloneRemoteAdminConfig'));
  assert.ok(readRepoFile('bookmarklet/bookmarklet.js').includes('applyBmRemoteAdminConfig'));
  assert.ok(readRepoFile('extension/content.js').includes('applyExtRemoteAdminConfig'));
});

test('Clone App Full QA: Queue plate hydration (Portal & Clone schemas), zero stale field leakage, selfMember livingAbroad & Worker fallback', async () => {
  const cloneJs = readRepoFile('public/online-application-family-card/app.js');
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'public/online-application-family-card/app.js')], { stdio: 'pipe' });

  // 1. Verify duplicate livingAbroad key bug is fixed in buildSelfMemberEntry
  const selfEntryCode = extractDeclCode(cloneJs, ['buildSelfMemberEntry']);
  const livingAbroadMatches = selfEntryCode.match(/\blivingAbroad\s*:/g) || [];
  assert.equal(livingAbroadMatches.length, 1, 'buildSelfMemberEntry must not duplicate livingAbroad key and overwrite প্রবাসী auto-detection');

  // 2. Verify normalizeLoadedApplicationPayload adapts Portal/Bookmarklet backup schema seamlessly
  const normSnippet = extractDeclCode(cloneJs, [
    'normalizeDigits',
    'normalizeBn',
    'isValidCalendarDate',
    'standardizeDate',
    'computeAgeFromDob',
    'canonicalizeDocNumber',
    'normalizeLoadedApplicationPayload'
  ]);
  const normSandbox = createSandbox({});
  vm.runInContext(normSnippet, normSandbox);

  const portalBackupApp = {
    appId: 'APP_19862611234567890',
    canonicalDocNumber: '19862611234567890',
    queueStatus: 'queued',
    roomCode: 'fc-101',
    payload: {
      step1: { docType: 'nid', docNumber: '2611234567890', dob: '1986-04-12', gender: 'নারী' },
      step2: { nameBn: 'রাহেলা বেগম', nameEn: 'RAHELA BEGUM', mobile: '01711223344', maritalStatus: 'বিবাহিত' },
      step3: { photoUrl: 'data:image/jpeg;base64,PORTALPHOTO' },
      step4: { village: 'চর কলিমহর', postcode: '7721' },
      step5: { totalMembers: 0, maleCount: 0, femaleCount: 0, transCount: 0, abroadMale: 0, abroadFemale: 0, abroadTrans: 0 },
      step6: { isBankAccount: false, accountTypeText: 'এমএফএস', bankName: 'বিকাশ', accountNumber: '01711223344' },
      step7: {
        roomsVal: '4',
        headEducation: 'মাধ্যমিক',
        spouseEducation: 'প্রাথমিক',
        answers: [
          { question: 'পায়খানার ধরন', value: 'স্যানিটারি ল্যাট্রিন (রিং স্ল্যাব)' },
          { question: 'অন্য কোনো ভাতা পান?', value: 'হ্যাঁ' }
        ]
      },
      step8_members: {
        members: [
          { relation: 'নিজে', name_bn: 'রাহেলা বেগম', docNumber: '19862611234567890', occupation: 'দর্জির কাজ', annual_income: '96000' },
          { relation: 'স্বামী', name_bn: 'করিম মিয়া', name_en: 'KARIM MIA', docNumber: '19801234567890123', dob: '1980-05-10', gender: 'পুরুষ', occupation: 'কৃষিকাজ' }
        ]
      },
      step9_money: { total: 0, food: 0, health: 0, education: 0, income: 0, housing: 0, clothing: 0, debt: 0, savings: 0, other: 0 },
      step10_user: { fields: { entryUser: 'Afridi' } },
      step11_consent: { agreed: true },
      gps: { lat: 23.7712, lng: 89.3245, accuracy: 12 }
    }
  };

  const normalized = normSandbox.normalizeLoadedApplicationPayload(portalBackupApp, null);
  assert.equal(normalized.appCanonDoc, '19862611234567890');
  assert.equal(normalized.s6.accountType, 'এমএফএস');
  assert.equal(normalized.s8.rooms_val, '4');
  assert.equal(normalized.s8.head_education, 'মাধ্যমিক');
  assert.equal(normalized.s8.toilet_type, 'স্যানিটারি ল্যাট্রিন (রিং স্ল্যাব)');
  assert.equal(normalized.s8.safety_net, 'হ্যাঁ');
  assert.equal(normalized.selfMember.occupation, 'দর্জির কাজ');
  assert.equal(normalized.selfMember.annualIncome, '96000');
  assert.equal(normalized.dependents.length, 1);
  assert.equal(normalized.dependents[0].nameBn, 'করিম মিয়া');
  assert.equal(normalized.dependents[0].docNum, '19801234567890123');
  assert.equal(normalized.s10, null, 'All-zero portal step9_money should fall back to default 2500 split');
  assert.equal(normalized.s11.entryUser, 'Afridi');
  assert.equal(normalized.s11.gps.lat, 23.7712);
  assert.equal(normalized.resolvedMedia.photoData, 'data:image/jpeg;base64,PORTALPHOTO');

  // 3. Verify Queue Plate error & loading UX and concurrency lock exist
  assert.ok(cloneJs.includes('function renderQueueStatusMessage('), 'Queue plate must render explicit loading/auth/error states');
  assert.ok(cloneJs.includes('let loadSingleAppSeq = 0;'), 'loadSingleApplication must guard against race conditions');
  assert.ok(cloneJs.includes('data-queue-action="settings"') && cloneJs.includes('data-queue-action="retry"'), 'Queue plate errors must expose Settings & Retry actions');

  // 4. Verify Worker GET /api/applications?id=... normalizes roomCode & falls back to doc.media
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const r2 = createMockR2Bucket();
  await r2.put('apps/docs/APP_9991112223.json', JSON.stringify({
    appId: 'APP_9991112223',
    canonicalDocNumber: '9991112223',
    roomCode: 'fc-101',
    queueStatus: 'queued',
    media: { photoData: 'data:image/jpeg;base64,FALLBACKMEDIA' },
    payload: { step1: { docNumber: '9991112223' } }
  }));
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('ok') });
  vm.runInContext(modBody, wCtx);
  const res = await wCtx.__workerExport.fetch(
    new Request('https://familycard-10n.pages.dev/api/applications?id=APP_9991112223&includeMedia=1&room=FC-101', {
      headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'TOK_101' }
    }),
    { FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['TOK_101'] }), FC_MEDIA: r2 },
    { waitUntil() {} }
  );
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.application.roomCode, 'FC-101');
  assert.equal(j.media.photoData, 'data:image/jpeg;base64,FALLBACKMEDIA');
});

test('Full-Project Expert QA Regressions: Cross-room isolation, ReferenceError fixes, DAG, Admin, Bookmarklet & Extension', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const serverSrc = readRepoFile('server/server.js');
  const appSrc = readRepoFile('app.js');
  const indexHtml = readRepoFile('index.html');
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  const adminJs = readRepoFile('public/admin/app.js');
  const adminHtml = readRepoFile('public/admin/index.html');
  const adminCss = readRepoFile('public/admin/style.css');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const bgSrc = readRepoFile('extension/background.js');
  const mbSrc = readRepoFile('extension/main_bridge.js');
  const popupHtml = readRepoFile('extension/popup.html');

  // 1. Worker cross-room isolation, admin status parity, broadcast return & supervisor bucket mapping
  const modBody = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const r2 = createMockR2Bucket();
  await r2.put('cards/docs/nid_1234567890.json', JSON.stringify({ docId: 'nid_1234567890', room_code: 'FC-202', name_bn: 'অন্য রুম' }));
  await r2.put('indexes/houses_compact.json', JSON.stringify({
    houses: { nid_1234567890: { docId: 'nid_1234567890', room_code: 'FC-202', lady_name: 'অন্য রুম' } },
    cards: { nid_1234567890: { docId: 'nid_1234567890', room_code: 'FC-202', nid_number: '1234567890', name_bn: 'অন্য রুম' } }
  }));
  const wCtx = createSandbox({ Response, Request, Headers, AbortController, fetch: async () => new Response('ok') });
  vm.runInContext(modBody, wCtx);
  const env = {
    FC_ADMIN_TOKEN: 'ADM_SECRET_TEST',
    FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['TOK_101'], 'FC-202': ['TOK_202'] }),
    FC_MEDIA: r2
  };
  const waitList = [];
  const ctx = { waitUntil(p) { if (p) waitList.push(p); } };

  // 1a. POST /api/cards cannot hijack room_code via body.fields
  const cardHijackRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'TOK_101' },
    body: JSON.stringify({ familyId: 'FAM_101', nid: '9876543210', fields: { room_code: 'FC-202', name_bn: 'রুম ১০১' } })
  }), env, ctx);
  assert.equal(cardHijackRes.status, 200);
  await Promise.all(waitList);
  const readR2Obj = (k) => {
    const raw = r2._store.get(k);
    return JSON.parse(typeof raw === 'string' ? raw : raw.body);
  };
  const savedCard101 = readR2Obj('cards/docs/FAM_101.json');
  assert.equal(savedCard101.room_code, 'FC-101', 'body.fields.room_code must NOT override authorized room');
  const savedNid101 = readR2Obj('cards/docs/nid_9876543210.json');
  assert.equal(savedNid101.room_code, 'FC-101', 'Secondary nid_* backup doc must carry room_code');

  // 1b. POST /api/houses rejects conflicting body.room vs raw.room_code
  const houseConflictRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/houses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'TOK_101' },
    body: JSON.stringify({ room: 'FC-202', house: { docId: 'nid_1111111111', room_code: 'FC-101', lady_name: 'টেস্ট' } })
  }), env, ctx);
  assert.equal(houseConflictRes.status, 403, 'Conflicting body.room vs authorized room must be rejected with 403');

  // 1c. POST /api/ocr-nid rejects mismatched body.roomCode
  const ocrConflictRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/ocr-nid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'TOK_101' },
    body: JSON.stringify({ roomCode: 'FC-202', imageBase64: 'data:image/jpeg;base64,/9j/4AAQ' })
  }), env, ctx);
  assert.equal(ocrConflictRes.status, 403, 'Mismatched body.roomCode on /api/ocr-nid must be rejected with 403');

  // 1d. GET /api/applications?memberDocs=... does not leak cards from another room
  const memLeakRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/applications?room=FC-101&memberDocs=1234567890', {
    headers: { 'x-fc-room': 'FC-101', 'x-collector-token': 'TOK_101' }
  }), env, ctx);
  assert.equal(memLeakRes.status, 200);
  const memLeakJson = await memLeakRes.json();
  assert.equal(memLeakJson.conflicts.length, 0, 'Cross-room card must not leak into FC-101 memberDocs check');

  // 1e. Worker Supervisor Review maps spouseEducation to Step 8 bucket & recognizes হিজড়া
  const supRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/supervisor-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-fc-room': 'FC-101', 'x-collector-token': 'TOK_101' },
    body: JSON.stringify({
      room: 'FC-101',
      payload: {
        step1: { docType: 'nid', docNumber: '1234567890', dob: '1988-05-10', gender: 'নারী' },
        step2: { nameBn: 'ফাতেমা বেগম', mobile: '01711112222', maritalStatus: 'বিবাহিত', religion: 'ইসলাম', spouseBn: 'আব্দুল করিম' },
        step4: { village: 'বসাকুষ্টিয়া' },
        step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
        step8_eligibility: { spouseEducation: '' },
        step9_members: [
          { relation: 'স্বামী', nameBn: 'আব্দুল করিম', gender: 'পুরুষ', dob: '1982-01-01', maritalStatus: 'বিবাহিত', religion: 'ইসলাম', education: 'এসএসসি / দাখিল / ও-লেভেল' },
          { relation: 'অন্যান্য', nameBn: 'রানা', gender: 'হিজড়া', dob: '1995-03-04', maritalStatus: 'অবিবাহিত', religion: 'ইসলাম' }
        ],
        step10_money: { food: 1500, health: 500, education: 500 }
      }
    })
  }), env, ctx);
  assert.equal(supRes.status, 200);
  const supJson = await supRes.json();
  assert.equal(supJson.auto_fixes?.step8_eligibility?.spouseEducation, 'ক্লাস ৬-১২ এর মধ্যে', 'spouseEducation must map to valid Step 8 bucket');
  assert.equal(supJson.auto_fixes?.step5?.transCount, 1, 'হিজড়া must be counted in transCount');

  // 2. shared/household_dag.js regressions
  const dagCtx = createSandbox({ module: { exports: {} } });
  vm.runInContext(readRepoFile('shared/household_dag.js'), dagCtx, { filename: 'shared/household_dag.js' });
  const dag = dagCtx.module.exports;
  const bdrisGeo = dag.validateBdrisAgainstDob('20150412199912345', '2015-08-20');
  assert.equal(bdrisGeo.valid, true);
  assert.equal(bdrisGeo.mmddMismatch, false, 'BBS District/Upazila digits 0412 must not trigger false MMDD mismatch');
  assert.ok(dag.computeAgeYears('15.06.1990') >= 35, 'Dot-separated DD.MM.YYYY DOB must parse');
  const negGate = dag.validateHouseholdGate({
    step1: { docType: 'nid', docNumber: '1234567890', dob: '1988-05-10', gender: 'নারী' },
    step2: { nameBn: 'ফাতেমা', maritalStatus: 'বিবাহিত', religion: 'ইসলাম' },
    step5: { totalMembers: 1, maleCount: 0, femaleCount: 1, transCount: 0 },
    step7_nominee: { dob: '2016-05-10', isAdult: true },
    step8_eligibility: { cookingFuel: 'এলপিজি গ্যাস', lpgUsage: '0' },
    step10_money: { food: 3000, health: -500 }
  });
  assert.ok(negGate.blockers.some((b) => b.id === 'BLK-4'), 'Negative money buckets must trigger BLK-4');
  assert.ok(negGate.pmtWarnings.some((w) => w.id === 'PMT-1'), 'camelCase Step 8 cookingFuel/lpgUsage must trigger PMT-1');
  assert.ok(negGate.pmtWarnings.some((w) => w.id === 'PMT-9'), 'Stale isAdult=true must not suppress minor nominee PMT-9');

  // 3. Server, Web App, Clone App, Admin Panel, Bookmarklet & Extension regression checks
  assert.ok(serverSrc.includes('function stripLargePayloadFields('), 'server.js must define stripLargePayloadFields');
  assert.ok(serverSrc.includes('function verifyCollectorTokenIfConfigured('), 'server.js must define verifyCollectorTokenIfConfigured');
  assert.ok(serverSrc.includes("'x-admin-session'"), 'server.js production edge proxy must forward x-admin-session');
  assert.ok(!appSrc.includes('EDGE_BASE') && !appSrc.includes('getWebApiAuthHeaders'), 'app.js must not reference undefined EDGE_BASE/getWebApiAuthHeaders');
  assert.ok(appSrc.includes("getElementById('btnCapture')"), 'app.js remote config must target real DOM IDs');
  assert.ok(!indexHtml.includes('onclick='), 'index.html must have zero inline onclick handlers');
  assert.ok(cloneSrc.includes('function getActiveRoomCode()') && cloneSrc.includes('function getCloneApiAuthHeaders('), 'Clone App must define hoisted logout/auth helpers');
  assert.ok(adminJs.includes('/^[=+\\-@\\t\\r]/'), 'Admin CSV export must guard against Excel formula injection');
  assert.ok(adminHtml.includes('value="in_progress"') && adminCss.includes(':focus-visible'), 'Admin panel must use canonical in_progress status and :focus-visible styles');
  assert.ok(!bmSrc.includes('if (!st.required || st.solved || scrapeFamilyId())'), 'Bookmarklet Step 11 Turnstile timer must not re-trigger infinitely via scrapeFamilyId()');
  assert.ok(bmSrc.includes('.fc-bm-tbl-modal-ov') && !bmSrc.includes("localStorage.setItem('fc_bm_ai_provider'"), 'Bookmarklet must define 18+ modal CSS and use fc_ai_provider');
  assert.ok(!extSrc.includes('(topQueueApps || [])') && extSrc.includes('(extTopQueueApps || [])'), 'Extension must use extTopQueueApps, not undefined topQueueApps');
  assert.ok(extSrc.includes('async function fetchExtApi(') && extSrc.includes('async function promptAndRedeemExtPairingCode('), 'Extension must wrap API calls with auth & expose pairing flow');
  assert.ok(bgSrc.includes('/^(?:gemini-|gemma-)/i.test(normModel)'), 'Extension background.js must allow Gemma 4 models');
  assert.ok(mbSrc.includes('function findReqEl('), 'Extension main_bridge.js must sanitize reqId selectors');
  assert.ok(popupHtml.includes('name="viewport"'), 'Extension popup.html must include viewport meta');
});

test('Image Fields & Media Pipeline QA: EXIF auto-orientation guard, 600x400 house enforcement, single-copy R2 storage & SVG/XSS rejection', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const serverSrc = readRepoFile('server/server.js');
  const appSrc = readRepoFile('app.js');
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');

  // 1. All 4 frontends guard manual EXIF rotation with CSS.supports('image-orientation', 'from-image')
  for (const [label, src] of [
    ['app.js', appSrc],
    ['clone app.js', cloneSrc],
    ['bookmarklet.js', bmSrc],
    ['extension/content.js', extSrc],
  ]) {
    assert.match(src, /CSS\.supports\('image-orientation',\s*'from-image'\)/, `${label} must skip manual EXIF rotation when browser auto-orients`);
  }

  // 2. House photo 600x400 dimension guard present in bookmarklet & extension
  assert.match(bmSrc, /if \(isHouse \|\| file\.size > maxBytes \|\| needsFormatConvert\)/, 'Bookmarklet attachMediaGuardian must inspect house photo dimensions even when <=198KB');
  assert.match(bmSrc, /const hasStrictDimCap = targetW <= 600 \|\| targetH <= 400;/, 'Bookmarklet fitDataUrlForPortalSlot must check pixel dimensions on strict-cap slots');
  assert.match(extSrc, /if \(isHouse \|\| file\.size > maxBytes \|\| needsFormatConvert\)/, 'Extension attachMediaGuardian must inspect house photo dimensions even when <=190KB');
  assert.match(extSrc, /styleAttrBg/, 'Extension inspectMediaSlot must extract inline base64 background-image previews');

  // 3. Backend raster image validation & zero 2x snake_case+camelCase R2 storage duplication
  assert.match(workerSrc, /const isValidStoredImageMediaValue = /, 'Worker must validate raster image format on media save');
  assert.match(serverSrc, /const isValidStoredImageMediaValue = /, 'Local server must validate raster image format on media save');
  assert.doesNotMatch(workerSrc, /nextMedia\[it\.key\] = it\.val;\s*nextMedia\[it\.camel\] = it\.val;/, 'Worker must not store duplicate snake_case + camelCase copies in R2');

  // 4. Clone App blocks SVG data URLs in pickMedia and displays clean HTTPS server preview label
  assert.ok(cloneSrc.includes('data:image\\/(?:jpeg|jpg|png|webp);base64,'), 'Clone App pickMedia must restrict data URLs to raster images');
  assert.match(cloneSrc, /প্রস্তুত \(সার্ভার ছবি\) ✅/, 'Clone App preview must show clean label for HTTPS server photos');
});

test('On-Demand Paging, Batch ?docs= Lookup & Smart Caching across Worker, Server, Bookmarklet, Extension, Web, Clone & Admin', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const serverSrc = readRepoFile('server/server.js');
  const appSrc = readRepoFile('app.js');
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  const adminSrc = readRepoFile('public/admin/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');

  // 1. Live Worker test: ?docs=, ?summaryOnly=1, ?skipSummary=1 & Admin pagination
  const store = new Map();
  const mockR2 = {
    _store: store,
    async get(k) { return store.has(k) ? { etag: 'e1', text: async () => store.get(k), json: async () => JSON.parse(store.get(k)) } : null; },
    async put(k, v) { store.set(k, typeof v === 'string' ? v : JSON.stringify(v)); return { etag: 'e2' }; },
    async delete(k) { store.delete(k); },
    async list() { return { objects: [], truncated: false }; }
  };
  const appsMap = {};
  for (let i = 1; i <= 5; i++) {
    const id = `APP_100000000${i}`;
    appsMap[id] = {
      app_id: id,
      canonical_doc_number: `100000000${i}`,
      applicant_name_bn: `আবেদনকারী ${i}`,
      room_code: 'FC-101',
      queue_status: i <= 3 ? 'queued' : 'submitted',
      gov_family_id: i > 3 ? `9000${i}` : '',
      updated_at_ms: 1700000000000 + i * 1000
    };
  }
  store.set('indexes/apps_summary.json', JSON.stringify({ apps: appsMap }));
  const wCtx = createSandbox({
    Response, Request, Headers, ReadableStream, AbortController, crypto, TextEncoder, TextDecoder, URL, URLSearchParams,
    fetch: async () => new Response('{}', { status: 200 })
  });
  vm.runInContext(workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {'), wCtx);
  const wEnv = {
    FC_ENVIRONMENT: 'production',
    FC_ADMIN_TOKEN: 'adm-page-tok',
    FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['col-page-tok'] }),
    FC_MEDIA: mockR2,
    ASSETS: { fetch: async () => new Response('ok') }
  };
  const hCol = { 'x-fc-room': 'FC-101', 'x-collector-token': 'col-page-tok' };

  // 1a. Batch ?docs= returns ONLY the 2 requested NIDs (plus roomTotal=5)
  const batchRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/v2/applications?room=FC-101&docs=1000000001,1000000004&lite=1&skipSummary=1', { headers: hCol }), wEnv, { waitUntil() {} });
  const batchJson = await batchRes.json();
  assert.equal(batchRes.status, 200);
  assert.equal(batchJson.batchMode, true);
  assert.equal(batchJson.roomTotal, 5);
  assert.equal(batchJson.applications.length, 2, 'Batch ?docs= must return ONLY matching visible page rows');

  // 1b. ?summaryOnly=1 returns tiny counts with empty applications[]
  const sumRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/v2/applications?room=FC-101&summaryOnly=1', { headers: hCol }), wEnv, { waitUntil() {} });
  const sumJson = await sumRes.json();
  assert.equal(sumRes.status, 200);
  assert.equal(sumJson.summaryOnly, true);
  assert.equal(sumJson.applications.length, 0);
  assert.equal(sumJson.summary.queued, 3);
  assert.equal(sumJson.summary.submitted, 2);

  // 1c. ?skipSummary=1 omits full-room docHashes on page 2+
  const p2Res = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/v2/applications?room=FC-101&page=2&limit=2&lite=1&skipSummary=1', { headers: hCol }), wEnv, { waitUntil() {} });
  const p2Json = await p2Res.json();
  assert.equal(p2Res.status, 200);
  assert.equal(p2Json.applications.length, 2);
  assert.equal(p2Json.pagination.page, 2);
  assert.equal(p2Json.pagination.totalPages, 3);
  assert.equal(p2Json.summary.docHashes.length, 0, 'skipSummary=1 must omit docHashes array');

  // 1d. Admin /api/admin/applications supports page & limit
  const admRes = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/admin/applications?page=2&limit=2', { headers: { 'x-admin-token': 'adm-page-tok' } }), wEnv, { waitUntil() {} });
  const admJson = await admRes.json();
  assert.equal(admRes.status, 200);
  assert.equal(admJson.page, 2);
  assert.equal(admJson.total, 5);
  assert.equal(admJson.applications.length, 2);

  // 2. Client smart caching & on-demand paging checks
  assert.match(serverSrc, /req\.query\.docs/, 'Local server must mirror ?docs= batch lookup');
  assert.match(bmSrc, /async function fetchPortalTablePageDocs\(/, 'Bookmarklet must support page-only batch lookup');
  assert.match(extSrc, /async function fetchExtPortalTablePageDocs\(/, 'Extension must support page-only batch lookup');
  assert.match(appSrc, /observerPageCache/, 'Main Web App Observer must use paginated smart cache');
  assert.match(cloneSrc, /cloneQueuePageCache/, 'Clone App Queue must use paginated smart cache & lazy badge-only boot');
  assert.match(adminSrc, /appsPageCache/, 'Admin Panel must paginate master apps (50/page) with smart cache');
});

test('Load Balancing & Edge Engineering: Singleflight R2 coalescing, room index sharding, ETag 304, adaptive SSE, AI key pool, static offload & multi-tab SSE leader mux', async () => {
  const workerSrc = readRepoFile('cloudflare/worker.js');
  const routesJson = JSON.parse(readRepoFile('public/_routes.json'));
  const headersTxt = readRepoFile('public/_headers');
  const appSrc = readRepoFile('app.js');
  const cloneSrc = readRepoFile('public/online-application-family-card/app.js');
  const bmSrc = readRepoFile('bookmarklet/bookmarklet.js');
  const extSrc = readRepoFile('extension/content.js');
  const d1Sql = readRepoFile('cloudflare/d1_schema.sql');
  const doSrc = readRepoFile('cloudflare/room_hub_do.js');

  // 1. Static zero-Worker asset delivery
  assert.ok(!routesJson.include.includes('/bookmarklet.min.js'), '/bookmarklet.min.js must be served statically with 0 Worker invocations');
  assert.ok(!routesJson.include.includes('/extension.zip'), '/extension.zip must be served statically with 0 Worker invocations');
  assert.match(headersTxt, /\/bookmarklet\.min\.js[\s\S]*Access-Control-Allow-Origin:/, '_headers must carry CORS for static /bookmarklet.min.js');
  assert.match(d1Sql, /CREATE TABLE IF NOT EXISTS applications/, 'D1 scaling schema must be present');
  assert.match(doSrc, /export class RoomHubDO/, 'Durable Object WebSocket Hibernation hub must be present');

  // 2. Worker Singleflight R2 Coalescing + Per-Room Sharding + ETag 304 live execution
  let r2GetCalls = 0;
  const backing = new Map();
  backing.set('indexes/apps_summary.json', JSON.stringify({
    apps: {
      APP_A1: { appId: 'APP_A1', canonicalDocNumber: '2000000001', applicantNameBn: 'আলেয়া', roomCode: 'FC-101', queueStatus: 'queued', updatedAtMs: 1700000001000 },
      APP_B1: { appId: 'APP_B1', canonicalDocNumber: '2000000002', applicantNameBn: 'বেগম', roomCode: 'FC-202', queueStatus: 'queued', updatedAtMs: 1700000002000 }
    }
  }));
  const countingR2 = {
    async get(k) {
      r2GetCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      if (!backing.has(k)) return null;
      const raw = backing.get(k);
      return { etag: `e_${raw.length}`, text: async () => raw, json: async () => JSON.parse(raw) };
    },
    async put(k, v) {
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      backing.set(k, s);
      return { etag: `e_${s.length}` };
    },
    async delete(k) { backing.delete(k); },
    async list() { return { objects: [] }; }
  };

  const wCode = workerSrc.replace(/export\s+default\s+\{/, 'globalThis.__workerExport = {');
  const wCtx = vm.createContext({
    console, URL, URLSearchParams, Request, Response, Headers, ReadableStream, TextEncoder, TextDecoder,
    crypto: globalThis.crypto, fetch: globalThis.fetch, setTimeout, clearTimeout, Date, Math, JSON, Object, Array, Set, Map, WeakMap, RegExp, Error, Promise, Number, String, Boolean, parseInt, parseFloat, isNaN, isFinite, btoa, atob
  });
  vm.runInContext(wCode, wCtx);
  const wEnv = {
    FC_ENVIRONMENT: 'production',
    FC_MEDIA: countingR2,
    FC_ADMIN_TOKEN: 'adm-lb-tok',
    FC_COLLECTOR_ROOM_TOKENS: JSON.stringify({ 'FC-101': ['col-lb-101'], 'FC-202': ['col-lb-202'] }),
    ASSETS: { fetch: async () => new Response('ok') }
  };
  const h101 = { 'x-fc-room': 'FC-101', 'x-collector-token': 'col-lb-101' };

  // 2a. Singleflight coalescing: 5 parallel reads of the same key should trigger 1 R2 GET, not 5
  const pendingWaitUntils = [];
  const execCtx = { waitUntil(p) { pendingWaitUntils.push(Promise.resolve(p)); } };
  const callsBefore = r2GetCalls;
  const burstRes = await Promise.all(
    Array.from({ length: 5 }, () => wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/v2/applications?room=FC-101&lite=1', { headers: h101 }), wEnv, execCtx))
  );
  await Promise.all(pendingWaitUntils);
  assert.ok(burstRes.every((r) => r.status === 200), 'All 5 burst requests must succeed');
  const burstReads = r2GetCalls - callsBefore;
  assert.ok(burstReads <= 4, `Singleflight + isolate cache must coalesce parallel R2 reads (got ${burstReads})`);

  // 2b. Lazy room shard created for FC-101 containing ONLY FC-101 apps
  assert.ok(backing.has('indexes/rooms/FC-101/apps_summary.json'), 'FC-101 room shard must be lazily materialized');
  const shard101 = JSON.parse(backing.get('indexes/rooms/FC-101/apps_summary.json'));
  assert.ok(shard101.apps.APP_A1 && !shard101.apps.APP_B1, 'FC-101 room shard must contain ONLY FC-101 apps');

  // 2c. Weak ETag + Conditional 304 Not Modified
  const etag = burstRes[0].headers.get('ETag');
  assert.ok(etag && etag.startsWith('W/"apps-'), `Response must emit weak ETag (got ${etag})`);
  const res304 = await wCtx.__workerExport.fetch(new Request('https://familycard-10n.pages.dev/api/v2/applications?room=FC-101&lite=1', {
    headers: { ...h101, 'If-None-Match': etag }
  }), wEnv, execCtx);
  assert.equal(res304.status, 304, 'Matching If-None-Match must return HTTP 304 Not Modified');
  assert.equal(res304.headers.get('X-FC-Cache'), 'REVALIDATED');

  // 2d. Adaptive SSE backoff, 60s peer write throttle, AI key pool & OCR dedup cache present
  assert.match(workerSrc, /idleTicks < 3 \? 6000 : \(idleTicks < 6 \? 12000 : 18000\)/, 'SSE must use adaptive idle backoff (6s->12s->18s)');
  assert.match(workerSrc, /nowMs - Number\(prev\.seenAt \|\| 0\)\) < 60000/, 'Peer presence R2 writes must throttle to 60s');
  assert.match(workerSrc, /parseWorkerKeyPool\(/, 'Worker must support multi-key AI key pools');
  assert.match(workerSrc, /getCachedOcrResult\(/, 'Worker must support SHA-256 OCR deduplication cache');
  assert.match(workerSrc, /computeMediaBundleHash\(/, 'Worker must compute mediaHash for IDB skip');

  // 3. Client-side SSE leader election, ETag 304 & failover router checks across all 4 clients
  assert.match(appSrc, /navigator\.locks\.request\(`fc_sse_leader_/, 'Main Web App must elect single SSE leader tab');
  assert.match(appSrc, /fetchWebJsonWithEtag/, 'Main Web App must send If-None-Match and handle 304');
  assert.match(cloneSrc, /navigator\.locks\.request\(`fc_sse_leader_/, 'Clone App must share SSE leader lock with Web App');
  assert.match(cloneSrc, /If-None-Match/, 'Clone App must send If-None-Match and handle 304');
  assert.match(bmSrc, /navigator\.locks\.request\(`fc_bm_sse_leader_/, 'Bookmarklet must elect single SSE leader tab across portal tabs');
  assert.match(bmSrc, /canReuseIdbMedia/, 'Bookmarklet must skip &includeMedia=1 when IndexedDB mediaHash matches');
  assert.match(extSrc, /extEtagCache/, 'Extension must send If-None-Match and handle 304 with multi-origin cooldown');
});
















