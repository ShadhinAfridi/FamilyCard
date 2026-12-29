// Background Service Worker for Family Card NID Auto-Filler
// Handles direct Gemini (3.5 Flash-Lite, 3.8 Flash, 4 Argon, 3.1 Flash-Lite) & DeepSeek Flash Vision OCR calls with cost tracking.

const BDT_PER_USD = 122;

const AI_MODEL_CATALOG = {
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
  'gemini-3-flash-preview': {
    id: 'gemini-3-flash-preview',
    label: 'Gemini 3 Flash (Free)',
    provider: 'gemini',
    freeTier: true,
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
    inputPer1M: 0,
    outputPer1M: 0,
    cacheReadPer1M: 0,
    rpm: '30 (Free)',
    tpm: '16K',
    rpd: '14.4K (Free)',
    estPer1kUsd: 0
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
  const spec = AI_MODEL_CATALOG[key] || AI_MODEL_CATALOG['gemini-3.5-flash-lite'];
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

  const hasIntro = Boolean(spec.introUntilUtcMs && spec.stdInputPer1M != null);
  const inIntro = hasIntro && nowMs < spec.introUntilUtcMs;
  const inRate = hasIntro ? (inIntro ? spec.inputPer1M : spec.stdInputPer1M) : spec.inputPer1M;
  const outRate = hasIntro ? (inIntro ? spec.outputPer1M : spec.stdOutputPer1M) : spec.outputPer1M;
  const cacheRate = hasIntro ? (inIntro ? spec.cacheReadPer1M : spec.stdCacheReadPer1M) : spec.cacheReadPer1M;
  const uncachedIn = Math.max(0, inputTokens - cachedTokens);
  const costUsd = (uncachedIn * inRate + cachedTokens * cacheRate + outputTokens * outRate) / 1e6;

  return {
    model: key,
    label: spec.label,
    provider: 'gemini',
    tierWindow: hasIntro ? (inIntro ? 'intro_2026' : 'standard') : 'tier1',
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
   - STRICT SCRIPT ISOLATION: Keep Bangla digits (০–৯) ONLY inside Bangla fields (*_bn) and ASCII digits (0–9) ONLY inside English (*_en), ID, and Date fields. Never mix ০/0 or ৪/8. NEVER put Bengali Unicode inside "*_en" fields, and NEVER put English/Latin letters inside "*_bn" fields.
2. PRESERVE EXISTING VALUES, DOCUMENT LAYOUTS & CONDITIONAL BILINGUAL EXTRACTION:
   - NEW SMART NID (10-digit Plastic Chip Card): Prints "নাম:" + "Name:" (bilingual applicant), "পিতা:" (Bangla only), "মাতা:" (Bangla only), "Date of Birth:" (e.g., "15 Aug 1985" -> "15/08/1985"), and 10-digit "NID No" (strip internal spaces like "123 456 7890" -> "1234567890"). If the Smart NID back side shows 3-line ICAO MRZ ("I<BGD..."), transcribe those 3 lines verbatim separated by "\n" into "mrz_text".
   - OLD CLASSIC LAMINATED NID (13- or 17-digit Paper Card): Prints "নাম:", "Name:", "পিতা:" OR "স্বামী:" (put স্বামী ONLY into "spouse_name_bn", NEVER into "father_name_*"), "মাতা:", "Date of Birth:", and 13- or 17-digit "ID NO:".
   - OLD MANUAL / HANDWRITTEN BIRTH CERTIFICATE (ফরম-৩): Handwritten/typed Bangla-only form on ruled/dotted lines. Convert 17-digit "জন্ম নিবন্ধন নম্বর" (Bangla or ASCII digits) to 17 ASCII digits starting with birth year YYYY. Father/Mother NIDs are often absent -> return "" (NEVER fabricate). Read handwritten "জন্ম তারিখ" into "dob" and "নিবন্ধনের/প্রদানের তারিখ" into "registration_date".
   - NEW DIGITAL ONLINE BRC (BDRIS 2-Column Bilingual Sheet with QR/Barcode): Left column = Bangla, Right column = English. Top header has "নিবন্ধনের তারিখ / Date of Registration" & "সনদ প্রদানের তারিখ / Date of Issuance" -> put into "registration_date". Table has "Birth Registration Number / জন্ম নিবন্ধন নম্বর" (17 digits starting with YYYY), "জন্ম তারিখ / Date of Birth" -> "dob", "Sex / লিঙ্গ" -> "gender", Father/Mother Name & "Father's/Mother's NID" -> "father_nid"/"mother_nid". NEVER copy nationality ("বাংলাদেশী"/"BANGLADESHI") as a person's name!
   - BOTH LANGUAGES PRINTED: Keep BOTH exact OCR-extracted values verbatim as printed (fixing only broken Unicode & colon-vs-visarga মোঃ/মোছাঃ/মোসাঃ/আঃ artifacts). NEVER overwrite, translate, or alter root spelling ("মন্ডল" vs "মণ্ডল", "মোসাঃ" vs "মোছাঃ", "নুর" vs "নূর", "MOHAMMAD", "MOSAMMAT").
   - ONLY BANGLA PRINTED: Extract exact Bangla verbatim into *_bn and return "" for *_en (missing English will be generated separately).
   - ONLY ENGLISH PRINTED: Extract exact English verbatim into *_en and return "" for *_bn.
   - Set "detected_language" strictly to "bilingual", "bn_only", "en_only", or "unknown".
3. NON-TRANSLITERABLE FIELDS (DOCUMENT NUMBERS, DATES, GENDER & SPOUSE):
   - Birth Registration Certificates: strictly 17 ASCII digits starting with the 4-digit birth year (YYYY...). Put Father's/Mother's NID ONLY into "father_nid" and "mother_nid", NEVER into "birth_reg_no"/"doc_number".
   - NID Cards: 10 ASCII digits (Smart NID) or 13/17 ASCII digits (Classic NID). Extract ONLY clearly visible digits.
   - Extract "dob" and "registration_date" in strict DD/MM/YYYY ASCII format (convert English/Bangla month names like "05 JAN 1990" or "১৪ মে ১৯৯০" -> "05/01/1990", "14/05/1990"). On Birth Certificates, extract "জন্ম তারিখ / Date of Birth" into "dob", and "নিবন্ধনের তারিখ / Date of Registration" into "registration_date" (NEVER put registration date into "dob").
   - Set "gender" to "পুরুষ", "নারী", or "হিজড়া" ONLY if printed or clearly evident; otherwise return "".
   - If classic laminated NID prints "স্বামী:" (Husband), put that name into "spouse_name_bn" (and "spouse_name_en" only if printed). NEVER copy husband's name into father fields!
   - Leave "relation_suggestion" and "marital_status_suggestion" as "" unless directly evidenced on the document (e.g. "স্বামী:" implies "বিবাহিত").
   - "confidence": Set strictly to "low" if glare, blur, partial cropping, or uncertain digits exist; "medium" if minor uncertainty; "high" only when every character and digit is crystal clear.
   - FEW-SHOT PATTERN REFERENCE:
     * Classic NID ("স্বামী:" present): {"doc_type":"nid","detected_language":"bn_only","nid_number":"19852694501234567","name_bn":"মোছাঃ নুরজাহান","name_en":"MST. NURJAHAN","spouse_name_bn":"মোঃ খালেক","father_name_bn":"","marital_status_suggestion":"বিবাহিত"}
     * Digital BRC (2-column bilingual): {"doc_type":"birth_certificate","detected_language":"bilingual","birth_reg_no":"20122694501098765","dob":"15/03/2012","registration_date":"10/08/2014","father_nid":"19822694501123456","name_bn":"আঃ কাদের","name_en":"ABDUL KADER"}

Return ONLY a single valid JSON object with keys: doc_type, detected_language, doc_number, nid_number, birth_reg_no, father_nid, mother_nid, registration_date, name_bn, name_en, dob, gender, father_name_bn, father_name_en, mother_name_bn, mother_name_en, spouse_name_bn, spouse_name_en, mrz_text, relation_suggestion, marital_status_suggestion, confidence, needs_review.
`;
}

// Normalize Bengali numerals (০-৯) to English (0-9)
function normalizeDigits(str) {
  if (!str) return '';
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(str).replace(/[০-৯]/g, d => {
    const idx = bn.indexOf(d);
    return idx !== -1 ? idx : d;
  });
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

// Standardize Date of Birth (supports English & Bengali months/digits/ordinals) to DD/MM/YYYY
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
    return isValidCalendarDate(d, m, y)
      ? `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
      : '';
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

  // Bengali month names: ১৪ মে ১৯৮৫ / ১২ই জানুয়ারি, ২০১২ / ০২-মার্চ-১৯৯০
  const bnMonthPrefixes = [
    ['জানু', '01'], ['ফেব', '02'], ['মার', '03'], ['এপ্রি', '04'],
    ['মে', '05'], ['জুন', '06'], ['জুল', '07'], ['আগ', '08'],
    ['সেপ', '09'], ['অক্ট', '10'], ['অক', '10'], ['নভ', '11'], ['ডিস', '12']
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
    return isValidCalendarDate(d, m, y)
      ? `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
      : '';
  }

  return '';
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

const EDGE_ERROR_LOGS_API = 'https://familycard-10n.pages.dev/api/v2/error-logs';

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
    if (indVowels[ch]) {
      out += indVowels[ch];
      lastWasVowel = true;
      i++;
      continue;
    }
    if (kars[ch]) {
      out += kars[ch];
      lastWasVowel = true;
      i++;
      continue;
    }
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
      i++;
      lastWasVowel = false;
      continue;
    }
    if (cons[ch]) {
      // Handle reph (র্ + Consonant)
      if (ch === 'র' && bare[i + 1] === '্' && cons[bare[i + 2]]) {
        out += 'R' + cons[bare[i + 2]];
        i += 3;
        const afterCluster = bare[i] || '';
        if (!kars[afterCluster] && afterCluster !== '্' && afterCluster !== 'ং' && afterCluster !== 'ঃ' && i < bare.length && cons[afterCluster]) {
          out += 'A';
          lastWasVowel = true;
        } else {
          lastWasVowel = false;
        }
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
        if (shouldInsertInherentA) {
          out += 'A';
          lastWasVowel = true;
        } else {
          lastWasVowel = false;
        }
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

  if (/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/.test(bn)) {
    if (mstPrefixRe.test(res)) res = res.replace(mstPrefixRe, 'MST. ');
    else res = 'MST. ' + res;
  } else if (/^(?:মোঃ|মো:|মো\.|মো\s+)/.test(bn)) {
    if (mdPrefixRe.test(res)) res = res.replace(mdPrefixRe, 'MD. ');
    else res = 'MD. ' + res;
  } else if (/^(?:মোসাঃ|মোসা:|মোসা\.|মোসা\s+)/.test(bn)) {
    if (mosaPrefixRe.test(res)) res = res.replace(mosaPrefixRe, 'MOSA. ');
    else if (!/^MST\.(?:\s*|(?=[A-Z]))/i.test(res)) res = 'MOSA. ' + res;
  } else if (/^(?:MOST\s+|(?:MOST|MST)\.(?:\s*|(?=[A-Z])))/i.test(res)) {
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

  // Phonetic English -> Bengali syllable transliterator for unseen names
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

  let out = '';
  let i = 0;
  let afterConsonant = false;
  while (i < s.length) {
    let matched = false;
    if (afterConsonant) {
      for (const [pat, matra] of matras) {
        if (s.startsWith(pat, i)) {
          out += matra;
          i += pat.length;
          afterConsonant = false;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    } else {
      for (const [pat, v] of initVowels) {
        if (s.startsWith(pat, i)) {
          out += v;
          i += pat.length;
          afterConsonant = false;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }

    for (const [pat, c] of consRules) {
      if (s.startsWith(pat, i)) {
        if (c === 'ং' && !afterConsonant && i === 0) { out += 'নগ'; }
        else { out += c; }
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

function sanitizeOcrSecretText(msg) {
  return String(msg || '')
    .replace(/AIza[0-9A-Za-z_-]{12,}/g, 'AIza***REDACTED***')
    .replace(/AQ\.[0-9A-Za-z_-]{16,}/g, 'AQ.***REDACTED***')
    .replace(/sk-[0-9A-Za-z_-]{10,}/g, 'sk-***REDACTED***')
    .replace(/(Bearer\s+)[0-9A-Za-z._-]{10,}/gi, '$1***REDACTED***')
    .replace(/([?&]key=)[^&\s]+/gi, '$1***REDACTED***');
}

async function logBackendErrorToFirebase(entry = {}) {
  try {
    if (typeof fetch !== 'function') return;
    const nowMs = Date.now();
    const id = `extbg_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
    const safeMsg = sanitizeOcrSecretText(entry.message || '').slice(0, 800);
    const safeDetail = sanitizeOcrSecretText(entry.detail || '').slice(0, 1500);
    const payload = {
      id,
      source: String(entry.source || 'extension-background').slice(0, 60),
      level: String(entry.level || 'error').slice(0, 20),
      stage: String(entry.stage || 'ocr').slice(0, 80),
      message: safeMsg,
      detail: safeDetail,
      model: String(entry.model || '').slice(0, 80),
      ts: nowMs,
      createdAt: new Date(nowMs).toISOString()
    };
    // /api/error-logs is strictly admin-only on Worker; only send network telemetry when an admin token is configured
    const adminToken = String(entry.adminToken || '').trim();
    if (!adminToken) return;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tm = ctrl ? setTimeout(() => ctrl.abort(), 6000) : null;
    try {
      await fetch(EDGE_ERROR_LOGS_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
        body: JSON.stringify(payload),
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
    } finally {
      if (tm) clearTimeout(tm);
    }
  } catch (_) {}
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

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const INTERACTIONS_API_MODELS = new Set(['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-argon']);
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
  for (const len of preferredLengths) {
    const matches = active.filter((c) => c.length === len);
    if (matches.length) {
      if (len === 17 && birthYear) {
        const yearHit = matches.find((c) => c.startsWith(birthYear));
        if (yearHit) return yearHit;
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

function isDocDigitsValidForType(docType, parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  const birthYear = getDobYear(parsed.dob || '');
  const excludeSet = new Set([extractDigitCandidate(parsed.father_nid), extractDigitCandidate(parsed.mother_nid)].filter(Boolean));
  if (docType === 'birth_certificate') {
    const d = pickBestDocDigits([parsed.birth_reg_no, parsed.doc_number, parsed.nid_number], [17], { excludeSet, birthYear });
    return d.length === 17;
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

function validateAndNormalizeOcrData(parsedData, opts = {}) {
  const { docType = 'auto', maritalStatus = '', religion = '', mobileNumber = '' } = opts;
  const warnings = [];

  for (const k of ['name_bn', 'name_en', 'father_name_bn', 'father_name_en', 'mother_name_bn', 'mother_name_en', 'spouse_name_bn', 'spouse_name_en', 'dob', 'gender', 'relation_suggestion', 'marital_status_suggestion', 'father_nid', 'mother_nid', 'registration_date', 'detected_language']) {
    if (parsedData[k] !== undefined && parsedData[k] !== null) {
      parsedData[k] = cleanOcrFieldText(parsedData[k]);
    } else {
      parsedData[k] = '';
    }
  }

  for (const [bnKey, enKey] of [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ]) {
    let bnV = String(parsedData[bnKey] || '').trim();
    let enV = normalizeDigits(String(parsedData[enKey] || '').trim());
    if (enV !== String(parsedData[enKey] || '').trim()) parsedData[enKey] = enV;
    if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV) && enV && hasBengaliScript(enV)) {
      parsedData[bnKey] = enV;
      parsedData[enKey] = bnV.toUpperCase();
    } else {
      if (!bnV && hasBengaliScript(enV)) {
        parsedData[bnKey] = enV;
        parsedData[enKey] = '';
        bnV = enV;
        enV = '';
      }
      if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV)) {
        if (!enV || hasBengaliScript(enV)) parsedData[enKey] = bnV.toUpperCase();
        parsedData[bnKey] = '';
      }
      if (enV && hasBengaliScript(enV)) {
        if (!parsedData[bnKey]) parsedData[bnKey] = enV;
        parsedData[enKey] = '';
      }
    }
  }

  if (parsedData.dob) {
    parsedData.dob = standardizeDate(parsedData.dob);
  }

  const mrzInfo = typeof parseBangladeshiTd1Mrz === 'function' ? parseBangladeshiTd1Mrz(parsedData.mrz_text || '', parsedData) : null;
  if (mrzInfo && mrzInfo.verified) {
    parsedData.mrz_verified = true;
    if (mrzInfo.dobCheckValid && mrzInfo.mrzDob) {
      if (!parsedData.dob) {
        parsedData.dob = mrzInfo.mrzDob;
      } else if (parsedData.dob !== mrzInfo.mrzDob) {
        const isDayMonthSwap = parsedData.dob.slice(0, 2) === mrzInfo.mrzDob.slice(3, 5) && parsedData.dob.slice(3, 5) === mrzInfo.mrzDob.slice(0, 2) && parsedData.dob.slice(6) === mrzInfo.mrzDob.slice(6);
        parsedData.dob = mrzInfo.mrzDob;
        if (!isDayMonthSwap) {
          warnings.push(`স্মার্ট NID MRZ ও ফ্রন্টের জন্ম তারিখ অসামঞ্জস্য ছিল (${mrzInfo.mrzDob} ব্যবহার হয়েছে) — যাচাই করুন।`);
          parsedData.needs_review = true;
        }
      }
    }
    if (mrzInfo.nidCheckValid && mrzInfo.mrzNid) {
      const curNidDigits = extractDigitCandidate(parsedData.nid_number || parsedData.doc_number);
      if (!curNidDigits) {
        parsedData.nid_number = mrzInfo.mrzNid;
        parsedData.doc_number = mrzInfo.mrzNid;
      } else if (curNidDigits !== mrzInfo.mrzNid) {
        warnings.push(`স্মার্ট NID MRZ ও নম্বরে পার্থক্য পাওয়া গেছে (MRZ: ${mrzInfo.mrzNid}) — NID নম্বর যাচাই করুন।`);
        parsedData.nid_number = mrzInfo.mrzNid;
        parsedData.doc_number = mrzInfo.mrzNid;
        parsedData.needs_review = true;
      }
    }
    if (mrzInfo.mrzGender && !parsedData.gender) parsedData.gender = mrzInfo.mrzGender;
    if (mrzInfo.mrzNameEn && !parsedData.name_en) parsedData.name_en = mrzInfo.mrzNameEn;
  }

  const birthYear = getDobYear(parsedData.dob);
  const dobDigits = extractDigitCandidate(parsedData.dob);
  const regDigits = extractDigitCandidate(parsedData.registration_date);
  const fatherNid = extractDigitCandidate(parsedData.father_nid);
  const motherNid = extractDigitCandidate(parsedData.mother_nid);
  parsedData.father_nid = fatherNid;
  parsedData.mother_nid = motherNid;
  const parentExclude = new Set([fatherNid, motherNid, dobDigits, regDigits].filter(Boolean));

  const rawDocType = String(parsedData.doc_type || '').toLowerCase().trim();
  const rawAiNid = extractDigitCandidate(parsedData.nid_number);
  const rawAiBrc = extractDigitCandidate(parsedData.birth_reg_no);
  if (rawDocType === 'unknown' && !rawAiNid && !rawAiBrc && !String(parsedData.name_bn || '').trim() && !String(parsedData.name_en || '').trim()) {
    parsedData.doc_type = 'unknown';
    parsedData.doc_number = '';
    parsedData.nid_number = '';
    parsedData.birth_reg_no = '';
    warnings.push('ছবিটি বৈধ বাংলাদেশী NID বা জন্ম নিবন্ধন সনদ নয় অথবা পড়া যাচ্ছে না — স্পষ্ট ছবি তুলুন।');
    parsedData.ocr_warnings = warnings;
    parsedData.confidence = 'low';
    parsedData.needs_review = true;
    parsedData.ocr_completeness = { valid: false, scorePct: 0, filledCore: 0, totalCore: 7, missingFields: ['doc_type', 'name_bn', 'name_en', 'doc_number', 'dob', 'gender', 'mother_name', 'father_or_spouse'], repaired: false };
    return parsedData;
  }
  const cleanNidNotParent = rawAiNid && !parentExclude.has(rawAiNid) ? rawAiNid : '';
  const hasStrongBrcMetadata = Boolean(fatherNid || motherNid || parsedData.registration_date);
  const hasBrcEvidence =
    parsedData.doc_type === 'birth_certificate' ||
    hasStrongBrcMetadata ||
    (!cleanNidNotParent && rawAiBrc.length === 17);

  if (docType === 'birth_certificate') {
    parsedData.doc_type = 'birth_certificate';
  } else if (docType === 'nid') {
    if (parsedData.doc_type === 'birth_certificate' && rawAiBrc.length === 17 && (!cleanNidNotParent || hasStrongBrcMetadata)) {
      parsedData.doc_type = 'birth_certificate';
      warnings.push('ডকুমেন্ট ধরন NID থাকলেও ছবিটি জন্ম নিবন্ধন (১৭ ডিজিট BRC) হিসেবে শনাক্ত হয়েছে।');
    } else {
      parsedData.doc_type = 'nid';
    }
  } else {
    const hasSpouseOnDoc = Boolean(String(parsedData.spouse_name_bn || parsedData.spouse_name_en || '').trim());
    if (
      (parsedData.doc_type === 'birth_certificate' && (!cleanNidNotParent || hasStrongBrcMetadata || (rawAiBrc.length === 17 && !hasSpouseOnDoc && cleanNidNotParent.length !== 10 && cleanNidNotParent.length !== 13))) ||
      (hasBrcEvidence && (!cleanNidNotParent || (rawAiBrc.length === 17 && hasStrongBrcMetadata)))
    ) {
      parsedData.doc_type = 'birth_certificate';
    } else {
      parsedData.doc_type = parsedData.doc_type === 'birth_certificate' ? 'nid' : (parsedData.doc_type || 'nid');
    }
  }

  if (parsedData.gender) {
    parsedData.gender = normalizeGenderValue(parsedData.gender);
  }
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(parsedData.gender || '').trim())) {
    const infG = inferBangladeshiGender(parsedData);
    if (infG) {
      parsedData.gender = infG;
      parsedData.gender_inferred = true;
    }
  }

  const relMap = { 'ছেলে': 'পুত্র', 'মেয়ে': 'কন্যা', 'মেয়ে': 'কন্যা', 'বাবা': 'পিতা', 'মা': 'মাতা' };
  if (parsedData.relation_suggestion) {
    const r = String(parsedData.relation_suggestion).trim();
    parsedData.relation_suggestion = relMap[r] || r;
  }

  // Prevent old laminated women's NID "স্বামী:" from polluting Father's name
  const spouseBnNorm = stripPersonPrefixes(parsedData.spouse_name_bn || '');
  const fatherBnNorm = stripPersonPrefixes(parsedData.father_name_bn || '');
  const spouseEnNorm = stripPersonPrefixes(parsedData.spouse_name_en || '');
  const fatherEnNorm = stripPersonPrefixes(parsedData.father_name_en || '');
  if ((spouseBnNorm && fatherBnNorm && spouseBnNorm === fatherBnNorm)
      || (spouseEnNorm && fatherEnNorm && spouseEnNorm === fatherEnNorm)) {
    parsedData.father_name_bn = '';
    parsedData.father_name_en = '';
  }
  if (String(parsedData.spouse_name_bn || parsedData.spouse_name_en || '').trim() && !parsedData.father_name_bn && !parsedData.father_name_en) {
    warnings.push("পুরাতন NID-তে 'স্বামী' নাম পাওয়া গেছে (পিতার নাম ছাপা নেই) — প্রয়োজনে পিতার নাম যাচাই/লিখুন।");
    if (!parsedData.relation_suggestion) parsedData.relation_suggestion = 'স্ত্রী';
  }

  if (parsedData.doc_type === 'birth_certificate') {
    const brcExclude = new Set([...parentExclude]);
    if (cleanNidNotParent && (cleanNidNotParent.length === 10 || cleanNidNotParent.length === 13) && !parsedData.birth_reg_no) {
      brcExclude.add(cleanNidNotParent);
    }
    const cleanDocNum = pickBestDocDigits([parsedData.birth_reg_no, parsedData.doc_number, parsedData.nid_number], [17], { excludeSet: brcExclude, birthYear });
    parsedData.doc_number = cleanDocNum;
    parsedData.birth_reg_no = cleanDocNum;
    parsedData.nid_number = '';
    if (cleanDocNum.length !== 17) {
      warnings.push(`জন্ম নিবন্ধন নম্বরটি ${cleanDocNum.length || 0} সংখ্যার (অবশ্যই ১৭ সংখ্যার হতে হবে) — নম্বরটি যাচাই করুন।`);
    } else if (birthYear && !cleanDocNum.startsWith(birthYear)) {
      const brcY = Number(cleanDocNum.slice(0, 4));
      const dobY = Number(birthYear);
      if (brcY > dobY && (dobY < 2012 || brcY <= 2012)) {
        warnings.push(`পুরনো BRC-র প্রথম ৪ অঙ্ক (${cleanDocNum.slice(0, 4)}) নিবন্ধনের সাল হতে পারে (জন্মসাল ${birthYear}) — সনদ মিলিয়ে নিন।`);
      } else {
        warnings.push(`জন্ম নিবন্ধনের প্রথম ৪ সংখ্যা জন্মসালের (${birthYear}) সাথে মিলছে না — বাবা/মায়ের নম্বর বা জন্মতারিখ যাচাই করুন।`);
      }
    }
    const dobP = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(parsedData.dob || ''));
    const stdReg = parsedData.registration_date ? (standardizeDate(parsedData.registration_date) || parsedData.registration_date) : '';
    const regP = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(stdReg || ''));
    if (dobP && regP) {
      const dobT = new Date(Number(dobP[3]), Number(dobP[2]) - 1, Number(dobP[1])).getTime();
      const regT = new Date(Number(regP[3]), Number(regP[2]) - 1, Number(regP[1])).getTime();
      if (regT < dobT) warnings.push('জন্ম তারিখ ও নিবন্ধনের তারিখ অসামঞ্জস্যপূর্ণ (নিবন্ধনের তারিখ জন্ম তারিখের আগে) — তারিখ যাচাই করুন।');
    }
  } else {
    let cleanDocNum = pickBestDocDigits([parsedData.nid_number, parsedData.doc_number, parsedData.birth_reg_no], [10, 17, 13], { excludeSet: parentExclude, birthYear });
    if (cleanDocNum.length === 13) {
      if (birthYear) {
        cleanDocNum = birthYear + cleanDocNum;
        parsedData.nid_converted_to_17 = true;
      } else {
        warnings.push('১৩ সংখ্যার NID-র জন্মসাল না পাওয়ায় ১৭ সংখ্যায় রূপান্তর করা যায়নি — জন্মতারিখ যাচাই করুন।');
      }
    }
    parsedData.doc_type = 'nid';
    parsedData.doc_number = cleanDocNum;
    parsedData.nid_number = cleanDocNum;
    parsedData.birth_reg_no = '';
    if (cleanDocNum.length !== 10 && cleanDocNum.length !== 17) {
      warnings.push(`NID নম্বরটি ${cleanDocNum.length || 0} সংখ্যার (১০ বা ১৭ সংখ্যার হতে হবে) — নম্বরটি যাচাই করুন।`);
    }
  }

  const selfNormBg = stripPersonPrefixes(parsedData.name_bn || '');
  const fNormBg = stripPersonPrefixes(parsedData.father_name_bn || '');
  const mNormBg = stripPersonPrefixes(parsedData.mother_name_bn || '');
  if (selfNormBg && selfNormBg.length >= 4 && (selfNormBg === fNormBg || selfNormBg === mNormBg)) {
    warnings.push('নাম এবং পিতা/মাতার নাম হুবহু এক — স্ক্যান লাইন শিফট হয়েছে কি না যাচাই করুন।');
  }

  const enAutoFilled = [];
  const bnAutoFilled = [];
  const bnDigitMap = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  if (!parsedData.field_sources || typeof parsedData.field_sources !== 'object') {
    parsedData.field_sources = {};
  }
  for (const [baseKey, bnKey, enKey] of [
    ['name', 'name_bn', 'name_en'],
    ['father_name', 'father_name_bn', 'father_name_en'],
    ['mother_name', 'mother_name_bn', 'mother_name_en'],
    ['spouse_name', 'spouse_name_bn', 'spouse_name_en']
  ]) {
    const bnVal = String(parsedData[bnKey] || '').trim();
    const enVal = String(parsedData[enKey] || '').trim();
    const existingSrc = parsedData.field_sources[baseKey] || {};
    const srcEntry = {
      bn_source: existingSrc.bn_source || (bnVal && hasBengaliScript(bnVal) ? 'ocr' : null),
      en_source: existingSrc.en_source || (enVal && !hasBengaliScript(enVal) ? 'ocr' : null)
    };
    if (bnVal && (!enVal || hasBengaliScript(enVal))) {
      const tr = transliterateBnToEn(bnVal);
      if (tr && !hasBengaliScript(tr)) {
        parsedData[enKey] = tr;
        enAutoFilled.push(enKey);
        srcEntry.en_source = 'generated';
      }
    } else if (enVal && (!bnVal || !hasBengaliScript(bnVal))) {
      const trBn = transliterateEnToBn(enVal);
      if (trBn && hasBengaliScript(trBn)) {
        parsedData[bnKey] = trBn;
        bnAutoFilled.push(bnKey);
        srcEntry.bn_source = 'generated';
      }
    }
    if (parsedData[bnKey] && hasBengaliScript(parsedData[bnKey])) {
      parsedData[bnKey] = String(parsedData[bnKey]).replace(/[0-9]/g, d => bnDigitMap[Number(d)]);
    }
    if (parsedData[enKey] && !hasBengaliScript(parsedData[enKey])) {
      parsedData[enKey] = normalizeDigits(parsedData[enKey]);
    }
    parsedData.field_sources[baseKey] = srcEntry;
  }
  if (enAutoFilled.length > 0) {
    parsedData.auto_transliterated_en = true;
    warnings.push('বাংলা-অনলি সনদ থেকে ইংরেজি নাম স্বয়ংক্রিয়ভাবে রূপান্তর করা হয়েছে — বানান যাচাই করুন।');
  }
  if (bnAutoFilled.length > 0) {
    parsedData.auto_transliterated_bn = true;
    warnings.push('ইংরেজি-অনলি সনদ থেকে বাংলা নাম স্বয়ংক্রিয়ভাবে রূপান্তর করা হয়েছে — বানান যাচাই করুন।');
  }

  if (!parsedData.marital_status_suggestion) {
    if (parsedData.spouse_name_bn || parsedData.spouse_name_en) {
      parsedData.marital_status_suggestion = 'বিবাহিত';
    }
  }

  if (!String(parsedData.name_bn || '').trim()) warnings.push('বাংলা নাম পড়া যায়নি।');
  if (!String(parsedData.name_en || '').trim()) warnings.push('ইংরেজি নাম পড়া যায়নি।');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(parsedData.dob || ''))) {
    warnings.push('জন্ম তারিখ (DD/MM/YYYY) স্পষ্ট নয় — হাতে মিলিয়ে নিন।');
  }
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(parsedData.gender || '').trim())) {
    warnings.push('লিঙ্গ স্পষ্ট নয় — নির্বাচন যাচাই করুন।');
  }
  if (!String(parsedData.mother_name_bn || '').trim() && !String(parsedData.mother_name_en || '').trim()) {
    warnings.push('মাতার নাম পড়া যায়নি — প্রয়োজনে হাতে লিখুন।');
  }
  const rawConf = parsedData.confidence;
  const numConf = typeof rawConf === 'number' ? rawConf : (/^\d+(?:\.\d+)?$/.test(String(rawConf || '').trim()) ? Number(rawConf) : NaN);
  if ((Number.isFinite(numConf) && numConf > 0 && numConf < 0.6) || /^(?:low|very_low|poor)$/i.test(String(rawConf || '').trim())) {
    parsedData.confidence = 'low';
  } else if (Number.isFinite(numConf) && numConf >= 0.6) {
    parsedData.confidence = numConf >= 0.85 ? 'high' : 'medium';
  } else if (typeof rawConf === 'string' && rawConf.trim()) {
    parsedData.confidence = rawConf.trim().toLowerCase();
  }
  if (parsedData.confidence === 'low') {
    warnings.push('ছবিটি কিছুটা ঝাপসা/অস্পষ্ট মনে হচ্ছে — সাবমিটের আগে সব তথ্য মিলিয়ে নিন।');
  }

  for (const [bnKey, enKey] of [
    ['name_bn', 'name_en'],
    ['father_name_bn', 'father_name_en'],
    ['mother_name_bn', 'mother_name_en'],
    ['spouse_name_bn', 'spouse_name_en']
  ]) {
    if (parsedData[enKey]) {
      parsedData[enKey] = normalizeEnglishHonorificPrefix(parsedData[enKey], parsedData[bnKey]);
    }
  }

  const missingFields = [];
  if (!String(parsedData.name_bn || '').trim() || !hasBengaliScript(parsedData.name_bn)) missingFields.push('name_bn');
  if (!String(parsedData.name_en || '').trim() || hasBengaliScript(parsedData.name_en)) missingFields.push('name_en');
  const validDoc = parsedData.doc_type === 'birth_certificate'
    ? String(parsedData.birth_reg_no || '').length === 17
    : [10, 17].includes(String(parsedData.nid_number || '').length);
  if (!validDoc) missingFields.push('doc_number');
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(String(parsedData.dob || ''))) missingFields.push('dob');
  if (!['পুরুষ', 'নারী', 'হিজড়া'].includes(String(parsedData.gender || '').trim())) missingFields.push('gender');
  if (!String(parsedData.mother_name_bn || '').trim() && !String(parsedData.mother_name_en || '').trim()) missingFields.push('mother_name');
  if (!String(parsedData.father_name_bn || '').trim() && !String(parsedData.father_name_en || '').trim() && !String(parsedData.spouse_name_bn || '').trim() && !String(parsedData.spouse_name_en || '').trim()) {
    missingFields.push('father_or_spouse');
  }
  const totalCore = 7;
  const filledCore = Math.max(0, totalCore - missingFields.length);
  parsedData.ocr_completeness = {
    valid: missingFields.length === 0,
    scorePct: Math.round((filledCore / totalCore) * 100),
    filledCore,
    totalCore,
    missingFields,
    repaired: Boolean(parsedData.auto_transliterated_en || parsedData.auto_transliterated_bn || parsedData.deepseek_en_completed || parsedData.gemini_bilingual_completed || parsedData._json_repaired || parsedData.gender_inferred)
  };

  const normMob = mobileNumber ? normalizeDigits(mobileNumber).replace(/[^0-9]/g, '').trim() : '';
  if (normMob && !/^01[3-9]\d{8}$/.test(normMob)) {
    warnings.push('মোবাইল নম্বরটি সঠিক ১১ সংখ্যার (01XXXXXXXXX) নয়।');
  }

  parsedData.marital_status = maritalStatus || parsedData.marital_status_suggestion || '';
  parsedData.religion = religion || '';
  parsedData.mobile_number = normMob;
  parsedData.ocr_warnings = warnings;
  parsedData.needs_review = Boolean(
    parsedData.needs_review === true ||
    parsedData.confidence === 'low' ||
    missingFields.length > 0 ||
    warnings.some(w => /যাচাই|পড়া যায়নি|স্পষ্ট নয়|ঝাপসা|মিলছে না/.test(w))
  );
  return parsedData;
}

function needsAccurateEscalation(parsed, docTypeHint = 'auto') {
  if (!parsed || typeof parsed !== 'object') return true;
  const confRaw = parsed.confidence;
  const confNum = typeof confRaw === 'number' ? confRaw : (/^\d+(?:\.\d+)?$/.test(String(confRaw || '').trim()) ? Number(confRaw) : NaN);
  if (confRaw === 'low' || /^(?:low|very_low|poor)$/i.test(String(confRaw || '').trim()) || (Number.isFinite(confNum) && confNum > 0 && confNum < 0.6)) return true;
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

  const escType = escalated.doc_type && escalated.doc_type !== 'auto' ? escalated.doc_type : (primary.doc_type || 'nid');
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

function buildGeminiAttemptsForModels(models, apiKey, rawBase64, detectedMime, promptText, opts = {}) {
  const { docType = 'auto', isEscalation = false } = opts;
  const isPdf = /pdf/i.test(String(detectedMime || ''));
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
          { type: 'image', data: rawBase64, mime_type: detectedMime, resolution: imageResolution }
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: OCR_RESPONSE_SCHEMA
        },
        generation_config: {
          thinking_level: isEscalation || docType === 'birth_certificate' ? 'medium' : 'low'
        },
        store: false
      };
      attempts.push({
        model,
        timeoutMs: useUltraHigh || isEscalation ? 38000 : 28000,
        label: `${model} (interactions/${imageResolution})`,
        url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
          'Api-Revision': '2026-05-20'
        },
        body
      });
    }
    const gc = isGemma
      ? { response_mime_type: 'application/json' }
      : { response_mime_type: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA };
    attempts.push({
      model,
      timeoutMs: isEscalation ? 38000 : 28000,
      label: `${model} (generateContent)`,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: {
        contents: [
          {
            parts: [
              { text: promptText },
              { inline_data: { mime_type: detectedMime, data: rawBase64 } }
            ]
          }
        ],
        generationConfig: gc
      }
    });
  }
  return attempts;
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

async function callGeminiResilientOCR(apiKey, rawBase64, detectedMime, promptText, profile = 'accurate', preferredGeminiModel = DEFAULT_GEMINI_MODEL, attemptOpts = {}) {
  const modelsOrder = getOrderedGeminiModels(profile, preferredGeminiModel);
  const attempts = buildGeminiAttemptsForModels(modelsOrder, apiKey, rawBase64, detectedMime, promptText, attemptOpts);
  const deadlineMs = Number(attemptOpts?.deadlineMs || 0);
  const calc429Backoff = (res, retryIdx) => typeof parseRetryAfterMs === 'function'
    ? parseRetryAfterMs(res, retryIdx, 6000)
    : { delayMs: Math.min(6000, 600 * Math.pow(2, retryIdx) + Math.floor(Math.random() * 250)), rawMs: 600 * Math.pow(2, retryIdx), fromHeader: false };

  let lastErrorMsg = 'Gemini API থেকে কোনো ফলাফল পাওয়া যায়নি।';

  for (const attempt of attempts) {
    for (let retry429 = 0; retry429 < 3; retry429++) {
      if (deadlineMs) {
        const rem = deadlineMs - Date.now();
        if (rem < 2500) {
          lastErrorMsg = `${attempt.label}: সামগ্রিক OCR সময়সীমা শেষ হয়েছে (Deadline)`;
          break;
        }
      }
      const controller = new AbortController();
      const baseTimeout = attempt.timeoutMs || 28000;
      const effectiveTimeout = deadlineMs ? Math.min(baseTimeout, Math.max(2500, deadlineMs - Date.now())) : baseTimeout;
      const timer = setTimeout(() => controller.abort(), effectiveTimeout);
      let shouldRetry429 = false;
      try {
        const response = await fetch(attempt.url, {
          method: 'POST',
          headers: attempt.headers,
          body: JSON.stringify(attempt.body),
          signal: controller.signal
        });

        const resData = await response.json().catch(() => ({}));
        if (!response.ok) {
          const msg = resData?.error?.message || resData?.message || `HTTP ${response.status}`;
          if (response.status === 401 || (response.status === 400 && /API[_\s]?key/i.test(msg))) {
            const authErr = new Error('Gemini API Key সঠিক নয়। অনুগ্রহ করে সঠিক API Key দিন।');
            authErr.isAuthError = true;
            throw authErr;
          }
          if (response.status === 403 && /permission|key|disabled|denied|unauthenticated/i.test(msg)) {
            const authErr = new Error(`Gemini API অনুমতি ত্রুটি: ${msg}`);
            authErr.isAuthError = true;
            throw authErr;
          }
          if (response.status === 429 && retry429 < 2) {
            const { delayMs, rawMs } = calc429Backoff(response, retry429);
            const remBudget = deadlineMs ? (deadlineMs - Date.now()) : 60000;
            if (rawMs <= 8000 && delayMs + 2500 <= remBudget) {
              await new Promise((r) => setTimeout(r, delayMs));
              shouldRetry429 = true;
            } else {
              lastErrorMsg = `${attempt.label}: ${msg}`;
            }
          } else {
            lastErrorMsg = `${attempt.label}: ${msg}`;
          }
          if (shouldRetry429) continue;
          break;
        }

        const textOutput = extractTextFromGeminiResponse(resData);
        if (!textOutput) {
          lastErrorMsg = `${attempt.label}: খালি উত্তর পাওয়া গেছে`;
          break;
        }

        const parsed = parseOcrJsonText(textOutput);
        parsed.ocr_model_used = attempt.label;
        parsed.ocr_usage = computeScanUsageAndCost(attempt.model, resData);
        return parsed;
      } catch (err) {
        if (err?.isAuthError || /API Key সঠিক নয়|অনুমতি ত্রুটি/.test(err.message || '')) throw err;
        lastErrorMsg = err.name === 'AbortError'
          ? `${attempt.label}: সময় শেষ হয়েছে (Timeout)`
          : `${attempt.label}: ${err.message}`;
        break;
      } finally {
        clearTimeout(timer);
      }
    }
    if (deadlineMs && deadlineMs - Date.now() < 2500) break;
  }

  throw new Error(`OCR ব্যর্থ: ${lastErrorMsg}`);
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

async function completeBanglaOnlyOcrWithDeepSeek(deepseekKey, partialData, preferredModel = 'deepseek-chat', deadlineMs = 0) {
  if (!deepseekKey || !partialData || partialData._dsCompletionDone || !needsIntelligentCompletion(partialData)) return partialData;
  Object.defineProperty(partialData, '_dsCompletionDone', { value: true, enumerable: false, configurable: true });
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
  const models = preferredModel === 'deepseek-flash'
    ? ['deepseek-flash', 'deepseek-chat']
    : ['deepseek-chat', 'deepseek-flash'];
  const compPrompt = buildBilingualCompletionPrompt(partialData);
  if (!compPrompt) return partialData;
  const attemptModes = [
    { disableThinking: true, useJsonMode: true, maxTokens: 2048 },
    { disableThinking: false, useJsonMode: false, maxTokens: 4096 }
  ];

  for (const model of models) {
    for (const cfg of attemptModes) {
      if (deadlineMs && deadlineMs - Date.now() < 2500) return partialData;
      const controller = new AbortController();
      const timeoutMs = deadlineMs ? Math.min(22000, Math.max(2500, deadlineMs - Date.now())) : 22000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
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
        const response = await fetch('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${deepseekKey}`
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        if (response.status === 401 || response.status === 402 || response.status === 403) return partialData;
        if (!response.ok) continue;
        const resData = await response.json().catch(() => ({}));
        const content = extractDsMsg(resData);
        if (!content) continue;
        const completed = parseOcrJsonText(content);
        const addCost = resData?.usage ? computeScanUsageAndCost(model, resData) : null;
        const out = applyBilingualCompletionResult(partialData, completed, addCost, model);
        Object.defineProperty(out, '_dsCompletionDone', { value: true, enumerable: false, configurable: true });
        return out;
      } catch (_) {
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return partialData;
}

async function completeBilingualWithGemini(geminiKey, partialData, preferredModel = DEFAULT_GEMINI_MODEL, deadlineMs = 0) {
  if (!geminiKey || !partialData || !needsIntelligentCompletion(partialData)) return partialData;
  const models = [normalizeModelId(preferredModel || DEFAULT_GEMINI_MODEL), 'gemini-3.5-flash-lite', 'gemini-3.8-flash'].filter((v, i, a) => v && v.startsWith('gemini-') && a.indexOf(v) === i);
  const compPrompt = buildBilingualCompletionPrompt(partialData);
  if (!compPrompt) return partialData;

  for (const model of models) {
    if (deadlineMs && deadlineMs - Date.now() < 2500) return partialData;
    const controller = new AbortController();
    const timeoutMs = deadlineMs ? Math.min(16000, Math.max(2500, deadlineMs - Date.now())) : 16000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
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
      if (response.status === 401 || response.status === 403) return partialData;
      if (!response.ok) continue;
      const resData = await response.json().catch(() => ({}));
      const txt = extractTextFromGeminiResponse(resData);
      if (!txt) continue;
      const completed = parseOcrJsonText(txt);
      const addCost = resData?.usageMetadata ? computeScanUsageAndCost(model, resData) : null;
      return applyBilingualCompletionResult(partialData, completed, addCost, 'gemini');
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }
  }
  return partialData;
}

async function callDeepSeekVisionOCR(deepseekKey, rawBase64, detectedMime, promptText, deepseekModel = 'deepseek-flash', deadlineMs = 0) {
  if (/pdf/i.test(String(detectedMime || ''))) {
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
  let lastErr = 'DeepSeek API থেকে কোনো ফলাফল পাওয়া যায়নি।';

  const attemptConfigs = [
    { disableThinking: true, useJsonMode: true, maxTokens: 4096, timeoutMs: 32000 },
    { disableThinking: true, useJsonMode: false, maxTokens: 4096, timeoutMs: 32000 },
    { disableThinking: false, useJsonMode: false, maxTokens: 8192, timeoutMs: 45000 }
  ];

  const calc429Backoff = (res, retryIdx) => typeof parseRetryAfterMs === 'function'
    ? parseRetryAfterMs(res, retryIdx, 6000)
    : { delayMs: Math.min(6000, 600 * Math.pow(2, retryIdx) + Math.floor(Math.random() * 250)), rawMs: 600 * Math.pow(2, retryIdx), fromHeader: false };

  for (const targetModel of modelCandidates) {
    for (const cfg of attemptConfigs) {
      for (let retry429 = 0; retry429 < 3; retry429++) {
        if (deadlineMs && deadlineMs - Date.now() < 2500) {
          lastErr = `${targetModel}: সামগ্রিক OCR সময়সীমা শেষ হয়েছে (Deadline)`;
          break;
        }
        const controller = new AbortController();
        const effectiveTimeout = deadlineMs ? Math.min(cfg.timeoutMs, Math.max(2500, deadlineMs - Date.now())) : cfg.timeoutMs;
        const timer = setTimeout(() => controller.abort(), effectiveTimeout);
        let shouldRetry429 = false;
        let shouldBreakModel = false;
        try {
          const payload = {
            model: targetModel,
            temperature: 0,
            messages: [
              {
                role: 'system',
                content: 'You are a deterministic Bangladeshi document OCR specialist for Smart NID cards (10 digits), Classic Laminated NID cards (13/17 digits), Old Manual Birth Certificates (ফরম-৩), and New Online Digital BDRIS Birth Certificates (17-digit BRN starting with YYYY). Output 100% document-verbatim Bangla (NFC, ড়/ঢ়/য়, আ never অা, strictly Visarga "মোঃ ", "মোছাঃ ", "মোসাঃ ", "আঃ " — NEVER "মো:", "মোছা:", or "মোং", exact যুক্তবর্ণ) and English. Ignore stamps, seals, watermarks, signatures, dotted lines, and nationality labels ("বাংলাদেশী"/"BANGLADESHI"). Put "স্বামী:" strictly in "spouse_name_bn" (never father_name_bn), keep registration_date separate from dob (DD/MM/YYYY ASCII), and keep father_nid/mother_nid separate from doc_number. If blurry or unreadable, return "" with "confidence": "low" and "needs_review": true — NEVER guess. Output strictly one valid JSON object.'
              },
              {
                role: 'user',
                content: [
                  { type: 'text', text: promptText },
                  {
                    type: 'image_url',
                    image_url: { url: `data:${detectedMime};base64,${rawBase64}` }
                  }
                ]
              }
            ],
            max_tokens: cfg.maxTokens
          };
          if (cfg.disableThinking) payload.thinking = { type: 'disabled' };
          if (cfg.useJsonMode) payload.response_format = { type: 'json_object' };

          const response = await fetch('https://api.deepseek.com/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${deepseekKey}`
            },
            body: JSON.stringify(payload),
            signal: controller.signal
          });

          const resData = await response.json().catch(() => ({}));
          if (!response.ok) {
            const msg = resData?.error?.message || resData?.message || `HTTP ${response.status}`;
            if (response.status === 401 || response.status === 403) {
              const authErr = new Error('DeepSeek API Key সঠিক নয় বা অনুমতি নেই। অনুগ্রহ করে সঠিক Key দিন।');
              authErr.isAuthError = true;
              throw authErr;
            }
            if (response.status === 402) {
              const balErr = new Error('DeepSeek অ্যাকাউন্টে ব্যালেন্স শেষ (Insufficient Balance)।');
              balErr.isAuthError = true;
              throw balErr;
            }
            if (response.status === 429 && retry429 < 2) {
              const { delayMs, rawMs } = calc429Backoff(response, retry429);
              const remBudget = deadlineMs ? (deadlineMs - Date.now()) : 60000;
              if (rawMs <= 8000 && delayMs + 2500 <= remBudget) {
                await new Promise((r) => setTimeout(r, delayMs));
                shouldRetry429 = true;
              } else {
                lastErr = `${targetModel}: DeepSeek API (${response.status}): ${msg}`;
              }
            } else {
              lastErr = `${targetModel}: DeepSeek API (${response.status}): ${msg}`;
              if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|unsupported\s*model/i.test(msg) && !/thinking|reasoning|response_format/i.test(msg)) {
                shouldBreakModel = true;
              }
            }
            if (shouldRetry429) continue;
            if (shouldBreakModel) break;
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
            const finishReason = resData?.choices?.[0]?.finish_reason || '';
            lastErr = finishReason === 'length'
              ? `${targetModel}: DeepSeek টোকেন সীমা পূর্ণ হওয়ায় উত্তর অসম্পূর্ণ।`
              : `${targetModel}: DeepSeek থেকে কোনো উত্তর পাওয়া যায়নি।`;
            break;
          }

          let parsed = parseOcrJsonText(content);
          const hasAnyField = parsed && [
            'name_bn', 'name_en', 'doc_number', 'nid_number', 'birth_reg_no', 'dob', 'father_name_bn', 'mother_name_bn'
          ].some(k => String(parsed[k] || '').trim() !== '');
          if (!parsed || (!hasAnyField && !/\{[\s\S]*\}/.test(content))) {
            lastErr = `${targetModel}: DeepSeek থেকে বৈধ ডকুমেন্ট তথ্য পাওয়া যায়নি।`;
            break;
          }
          parsed.ocr_model_used = `${targetModel} (api.deepseek.com)`;
          parsed.ocr_usage = computeScanUsageAndCost(targetModel, resData);
          if (needsEnglishCompletion(parsed)) {
            parsed = await completeBanglaOnlyOcrWithDeepSeek(deepseekKey, parsed, targetModel, deadlineMs);
          }
          return parsed;
        } catch (err) {
          if (err?.isAuthError || /Key সঠিক নয়|ব্যালেন্স শেষ/.test(err.message || '')) throw err;
          lastErr = err.name === 'AbortError' ? `${targetModel}: DeepSeek OCR সময় শেষ হয়েছে (Timeout)` : `${targetModel}: ${err.message}`;
          break;
        } finally {
          clearTimeout(timer);
        }
      }
      if (/model\s*(?:does\s*)?not\s*exist|unsupported\s*model|image_url|multimodal|vision|deserialize|unknown variant/i.test(lastErr) && !/thinking|reasoning|response_format/i.test(lastErr)) {
        break;
      }
      if (deadlineMs && deadlineMs - Date.now() < 2500) break;
    }
  }

  const finalErr = new Error(lastErr);
  if (/image_url|multimodal|vision|deserialize|unknown variant|model\s*(?:does\s*)?not\s*exist|invalid_request_error|unsupported\s*model/i.test(lastErr)) {
    finalErr.isVisionUnsupported = true;
  }
  throw finalErr;
}

async function runMultiProviderOCR({
  aiProvider = 'economy',
  defaultKeySlot = 'auto',
  geminiModel = DEFAULT_GEMINI_MODEL,
  deepseekModel = 'deepseek-flash',
  geminiKey = '',
  deepseekKey = '',
  rawBase64,
  detectedMime,
  promptText,
  docType = 'auto',
  onProgress = null
}) {
  const deadlineMs = Date.now() + 65000;
  const hasBudget = (minMs = 3000) => (deadlineMs - Date.now()) >= minMs;
  const emit = (pct, stage) => {
    try { if (typeof onProgress === 'function') onProgress(pct, stage); } catch (_) {}
  };
  let gKey = String(geminiKey || '').trim();
  let dKey = String(deepseekKey || '').trim();
  if (!dKey && /^sk-/i.test(gKey)) {
    dKey = gKey;
    gKey = '';
  }

  const mode = ['economy', 'auto', 'gemini', 'gemini_lite', 'gemini_free', 'deepseek'].includes(aiProvider) ? aiProvider : 'economy';
  const keySlot = ['auto', 'gemini', 'deepseek'].includes(defaultKeySlot) ? defaultKeySlot : 'auto';
  const normModel = normalizeModelId(geminiModel);
  const prefGemModel = /^(?:gemini-|gemma-)/i.test(normModel) ? normModel : DEFAULT_GEMINI_MODEL;

  const finalizeWithDeepSeekIfNeeded = async (resObj) => {
    let cur = resObj;
    if (dKey && needsEnglishCompletion(cur) && hasBudget(3500)) {
      emit(82, 'বাংলা/ইংরেজি নাম সম্পূর্ণ রূপান্তর হচ্ছে (DeepSeek)...');
      cur = await completeBanglaOnlyOcrWithDeepSeek(dKey, cur, deepseekModel, deadlineMs);
    }
    if (gKey && needsIntelligentCompletion(cur) && hasBudget(3500)) {
      emit(86, 'বাংলা ↔ ইংরেজি নাম যাচাই ও রূপান্তর হচ্ছে (Gemini)...');
      cur = await completeBilingualWithGemini(gKey, cur, prefGemModel, deadlineMs);
    }
    return cur;
  };

  if (mode === 'deepseek') {
    if (!dKey) throw new Error('DeepSeek API Key সেট করা নেই। সেটিংসে গিয়ে sk-... Key দিন।');
    emit(35, 'DeepSeek Vision দিয়ে ডকুমেন্ট বিশ্লেষণ চলছে...');
    try {
      const dsRes = await callDeepSeekVisionOCR(dKey, rawBase64, detectedMime, promptText, deepseekModel, deadlineMs);
      return await finalizeWithDeepSeekIfNeeded(dsRes);
    } catch (dsErr) {
      const isAuthOrBalanceErr = Boolean(dsErr?.isAuthError) || /Key সঠিক নয়|ব্যালেন্স শেষ/i.test(dsErr.message || '');
      if (gKey && !isAuthOrBalanceErr && hasBudget(4000)) {
        emit(55, dsErr.isVisionUnsupported
          ? 'DeepSeek ইমেজ সাপোর্ট সীমিত — Gemini Vision + DeepSeek JSON-এ রূপান্তর চলছে...'
          : 'DeepSeek সাড়া দেয়নি — Gemini ব্যাকআপ দিয়ে বিশ্লেষণ চলছে...');
        const gRes = await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'preferred', prefGemModel, { docType, deadlineMs });
        const mergedRes = await completeBanglaOnlyOcrWithDeepSeek(dKey, gRes, deepseekModel, deadlineMs);
        mergedRes.ocr_model_used = `${gRes.ocr_model_used || 'gemini'} + DeepSeek`;
        return mergedRes;
      }
      if (dsErr.isVisionUnsupported) {
        throw new Error(`DeepSeek API সরাসরি ইমেজ OCR (image_url) সাপোর্ট করে না — অনুগ্রহ করে Gemini API Key যুক্ত করুন, তাহলে Gemini ছবি পড়ে DeepSeek-এর বুদ্ধিমত্তায় সম্পূর্ণ বাংলা ও ইংরেজি JSON তৈরি করবে। (${dsErr.message})`);
      }
      throw dsErr;
    }
  }

  if (mode === 'gemini_free') {
    if (!gKey) throw new Error('ফ্রি Gemini API Key সেট করা নেই।');
    emit(35, '🆓 Gemini ফ্রি মডেল (3.1 / 3.5 Lite) দিয়ে বিশ্লেষণ চলছে...');
    const primaryFree = await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'free_ocr', prefGemModel, { docType, deadlineMs });
    if (!needsAccurateEscalation(primaryFree, docType)) return await finalizeWithDeepSeekIfNeeded(primaryFree);
    try {
      emit(72, '🆓 আরও নিখুঁত করতে Gemini 3 Flash (Free) দিয়ে যাচাই চলছে...');
      const escFree = await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'free_escalate', prefGemModel, { docType, isEscalation: true, deadlineMs });
      return await finalizeWithDeepSeekIfNeeded(mergeOcrResults(primaryFree, escFree, docType));
    } catch (_) {
      return await finalizeWithDeepSeekIfNeeded(primaryFree);
    }
  }

  if (mode === 'gemini_lite') {
    if (!gKey) throw new Error('Gemini API Key সেট করা নেই।');
    emit(35, 'Gemini Lite মডেল দিয়ে ডকুমেন্ট বিশ্লেষণ চলছে...');
    return await finalizeWithDeepSeekIfNeeded(await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'lite_only', prefGemModel, { docType, deadlineMs }));
  }

  if (mode === 'gemini') {
    if (!gKey) throw new Error('Gemini API Key সেট করা নেই।');
    emit(35, `${prefGemModel} দিয়ে ডকুমেন্ট বিশ্লেষণ চলছে...`);
    return await finalizeWithDeepSeekIfNeeded(await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'preferred', prefGemModel, { docType, deadlineMs }));
  }

  const errors = [];
  const preferDeepSeekFirst = keySlot === 'deepseek' && Boolean(dKey);

  if (preferDeepSeekFirst) {
    emit(35, 'DeepSeek দিয়ে ডকুমেন্ট বিশ্লেষণ চলছে...');
    try {
      const dsRes = await callDeepSeekVisionOCR(dKey, rawBase64, detectedMime, promptText, deepseekModel, deadlineMs);
      if (mode === 'auto' || !needsAccurateEscalation(dsRes, docType) || !gKey || !hasBudget(5000)) return await finalizeWithDeepSeekIfNeeded(dsRes);
      try {
        emit(72, 'নিখুঁত ফলাফলের জন্য Gemini দিয়ে ক্রস-চেক হচ্ছে...');
        const escRes = await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'preferred', prefGemModel, { docType, isEscalation: true, deadlineMs });
        return await finalizeWithDeepSeekIfNeeded(mergeOcrResults(dsRes, escRes, docType));
      } catch (_) {
        return await finalizeWithDeepSeekIfNeeded(dsRes);
      }
    } catch (err) {
      if (err?.isAuthError && !gKey) throw err;
      errors.push(`DeepSeek: ${err.message}`);
    }
    if (gKey && hasBudget(3500)) {
      try {
        emit(65, 'Gemini ব্যাকআপ মডেলে ডকুমেন্ট বিশ্লেষণ চলছে...');
        const gProfile = mode === 'economy' ? 'preferred' : 'accurate';
        return await finalizeWithDeepSeekIfNeeded(await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, gProfile, prefGemModel, { docType, deadlineMs }));
      } catch (err) {
        errors.push(`Gemini: ${err.message}`);
      }
    }
    throw new Error(errors.length ? errors.join(' | ') : 'Gemini বা DeepSeek API Key সেট করা নেই।');
  }

  // Economy mode: selected default Gemini model (3.5 Flash-Lite) first, auto-escalates & merges when blurry/incomplete
  if (mode === 'economy') {
    if (gKey) {
      emit(35, 'প্রাথমিক OCR স্ক্যান চলছে...');
      try {
        const isFlagship = prefGemModel === 'gemini-3.8-flash' || prefGemModel === 'gemini-4-argon';
        const firstProfile = isFlagship ? 'preferred' : 'lite_only';
        const primaryRes = await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, firstProfile, prefGemModel, { docType, deadlineMs });
        if (!needsAccurateEscalation(primaryRes, docType) || isFlagship || !hasBudget(5000)) return await finalizeWithDeepSeekIfNeeded(primaryRes);
        try {
          emit(70, 'তথ্য আরও নিখুঁত করতে Gemini 3.8 Flash দিয়ে যাচাই চলছে...');
          const escRes = await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'flash38_only', prefGemModel, { docType, isEscalation: true, deadlineMs });
          return await finalizeWithDeepSeekIfNeeded(mergeOcrResults(primaryRes, escRes, docType));
        } catch (escErr) {
          if (dKey && hasBudget(4000)) {
            try {
              emit(80, 'DeepSeek দিয়ে অতিরিক্ত তথ্য সংগ্রহ চলছে...');
              const dsEsc = await callDeepSeekVisionOCR(dKey, rawBase64, detectedMime, promptText, deepseekModel, deadlineMs);
              return await finalizeWithDeepSeekIfNeeded(mergeOcrResults(primaryRes, dsEsc, docType));
            } catch (_) {}
          }
          return await finalizeWithDeepSeekIfNeeded(primaryRes);
        }
      } catch (err) {
        if (err?.isAuthError && !dKey) throw err;
        errors.push(`Gemini: ${err.message}`);
      }
    }
    if (dKey && hasBudget(3500)) {
      try {
        emit(72, 'DeepSeek ব্যাকআপ OCR চলছে...');
        return await finalizeWithDeepSeekIfNeeded(await callDeepSeekVisionOCR(dKey, rawBase64, detectedMime, promptText, deepseekModel, deadlineMs));
      } catch (err) {
        errors.push(`DeepSeek: ${err.message}`);
      }
    }
    throw new Error(errors.length ? errors.join(' | ') : 'Gemini বা DeepSeek API Key সেট করা নেই।');
  }

  // Balanced auto mode: Gemini 3.8 Flash (or 4 Argon) primary -> selected model/Lite fallback -> DeepSeek failover
  if (gKey) {
    emit(40, 'সর্বোচ্চ মানের Gemini OCR চলছে...');
    try {
      return await finalizeWithDeepSeekIfNeeded(await callGeminiResilientOCR(gKey, rawBase64, detectedMime, promptText, 'accurate', prefGemModel, { docType, isEscalation: docType === 'birth_certificate', deadlineMs }));
    } catch (err) {
      if (err?.isAuthError && !dKey) throw err;
      errors.push(`Gemini: ${err.message}`);
    }
  }
  if (dKey && hasBudget(3500)) {
    try {
      emit(75, 'DeepSeek ব্যাকআপ OCR চলছে...');
      return await finalizeWithDeepSeekIfNeeded(await callDeepSeekVisionOCR(dKey, rawBase64, detectedMime, promptText, deepseekModel, deadlineMs));
    } catch (err) {
      errors.push(`DeepSeek: ${err.message}`);
    }
  }

  throw new Error(errors.length ? errors.join(' | ') : 'Gemini বা DeepSeek API Key সেট করা নেই।');
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
    if (!req || typeof req !== 'object') return false;
    if (sender && sender.id && chrome.runtime.id && sender.id !== chrome.runtime.id) return false;
    if (req.action === 'ocr_nid_direct') {
      handleDirectOCR(req, sender)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ success: false, error: err.message || 'Unknown OCR Error' }));
      return true;
    }
    if (req.action === 'log_error_firebase') {
      logBackendErrorToFirebase(req.entry || {}).then(() => sendResponse({ success: true })).catch(() => sendResponse({ success: false }));
      return true;
    }
  });
}

async function handleDirectOCR(req, sender = null) {
  const { imageBase64, mimeType = 'image/jpeg', maritalStatus = '', religion = '', mobileNumber = '', docType = 'auto' } = req;
  const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  const notifyProgress = (pct, stage) => {
    try {
      if (tabId !== null && typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.sendMessage) {
        chrome.tabs.sendMessage(tabId, { action: 'ocr_progress', pct, stage }).catch(() => {});
      }
    } catch (_) {}
  };

  try {
    notifyProgress(15, 'AI কনফিগারেশন ও ছবি প্রস্তুত হচ্ছে...');
    const [stored, localSecrets] = await Promise.all([
      chrome.storage.sync.get(['aiProvider', 'geminiModel', 'deepseekModel', 'defaultKeySlot', 'geminiApiKey', 'deepseekApiKey', 'serverUrl']),
      chrome.storage.local ? chrome.storage.local.get(['geminiApiKey', 'deepseekApiKey']) : Promise.resolve({})
    ]);
    const aiProvider = req.aiProvider || stored.aiProvider || 'economy';
    const geminiModel = req.geminiModel || stored.geminiModel || DEFAULT_GEMINI_MODEL;
    const deepseekModel = req.deepseekModel || stored.deepseekModel || 'deepseek-flash';
    const defaultKeySlot = req.defaultKeySlot || stored.defaultKeySlot || 'deepseek';
    const apiKey = req.apiKey || localSecrets?.geminiApiKey || stored.geminiApiKey || '';
    const deepseekApiKey = req.deepseekApiKey || localSecrets?.deepseekApiKey || stored.deepseekApiKey || '';
    const effectiveServerUrl = String(req.serverUrl || stored.serverUrl || '').trim();
    const isDefaultLocalServer = !effectiveServerUrl || /^https?:\/\/(localhost|127\.0\.0\.1)(:3000)?\/?$/i.test(effectiveServerUrl);

    if (!apiKey && !deepseekApiKey && !isDefaultLocalServer) {
      notifyProgress(45, 'সার্ভারে ডকুমেন্ট পাঠানো হচ্ছে...');
      const srvRes = await forwardToServer(effectiveServerUrl, imageBase64, mimeType, maritalStatus, religion, mobileNumber, docType, aiProvider, apiKey, deepseekApiKey, geminiModel, deepseekModel, defaultKeySlot);
      notifyProgress(100, 'স্ক্যান সম্পন্ন!');
      return srvRes;
    }

    if (!apiKey && !deepseekApiKey) {
      throw new Error('Gemini বা DeepSeek API Key সেট করা নেই। এক্সটেনশন আইকনে ক্লিক করে Key দিন।');
    }

    let detectedMime = mimeType;
    let rawBase64 = String(imageBase64 || '').trim();
    const dataUriMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUriMatch) {
      detectedMime = dataUriMatch[1] || detectedMime;
      rawBase64 = dataUriMatch[2];
    }
    rawBase64 = rawBase64.replace(/\s+/g, '');
    if (!rawBase64 || rawBase64.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
      throw new Error('অবৈধ বা খালি ডকুমেন্ট ইমেজ ডেটা। অনুগ্রহ করে পুনরায় ছবি তুলুন।');
    }

    const promptText = buildGeminiPrompt(docType);
    const parsedData = await runMultiProviderOCR({
      aiProvider,
      defaultKeySlot,
      geminiModel,
      deepseekModel,
      geminiKey: apiKey,
      deepseekKey: deepseekApiKey,
      rawBase64,
      detectedMime,
      promptText,
      docType,
      onProgress: notifyProgress
    });
    notifyProgress(92, 'তথ্য যাচাই ও ইংরেজি নাম সমন্বয় করা হচ্ছে...');
    validateAndNormalizeOcrData(parsedData, { docType, maritalStatus, religion, mobileNumber });
    notifyProgress(100, 'ডকুমেন্ট বিশ্লেষণ সম্পন্ন!');

    return {
      success: true,
      data: parsedData
    };
  } catch (err) {
    const safeMsg = sanitizeOcrSecretText(err.message || 'Unknown OCR error');
    logBackendErrorToFirebase({
      source: 'extension-background',
      level: 'error',
      stage: 'handleDirectOCR',
      message: safeMsg,
      detail: `docType=${docType}`
    });
    throw err;
  }
}

// Forward to backend server if user has a server configured
async function forwardToServer(serverUrl, imageBase64, mimeType, maritalStatus, religion, mobileNumber, docType = 'auto', aiProvider = 'economy', apiKey = '', deepseekApiKey = '', geminiModel = DEFAULT_GEMINI_MODEL, deepseekModel = 'deepseek-flash', defaultKeySlot = 'auto') {
  const url = `${serverUrl.replace(/\/+$/, '')}/api/v2/extract-nid`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64,
        mimeType,
        maritalStatus,
        religion,
        mobileNumber,
        docType,
        aiProvider,
        defaultKeySlot,
        geminiModel,
        deepseekModel,
        apiKey,
        deepseekApiKey
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`সার্ভার এরর (${response.status}): ${errorText}`);
    }

    return await response.json();
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('সার্ভার রেসপন্স সময়সীমা (25s) শেষ হয়েছে (Timeout)।');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
