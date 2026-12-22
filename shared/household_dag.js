// FamilyCard Shared Reactive Household DAG & Validation Engine (v2.0)
// Pure, zero-DOM, deterministic engine shared across Clone App, Bookmarklet, Chrome Extension, and Tests.
// 4-Tier Provenance Precedence: Tier 1 (user) > Tier 2 (verified/OCR) > Tier 3 (derived) > Tier 4 (default)
(function (root) {
  'use strict';

  const _DAG_BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

  function _dagNormalizeDigits(str) {
    if (str === undefined || str === null) return '';
    return String(str).replace(/[০-৯]/g, (d) => String(_DAG_BN_DIGITS.indexOf(d)));
  }

  function _dagToBnDigits(str) {
    if (str === undefined || str === null) return '';
    return String(str).replace(/[0-9]/g, (d) => _DAG_BN_DIGITS[Number(d)]);
  }

  function _dagNormalizeBn(str) {
    if (!str) return '';
    return String(str)
      .normalize('NFC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/ড়/g, 'ড়')
      .replace(/ঢ়/g, 'ঢ়')
      .replace(/য়/g, 'য়')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function _dagStripPersonNameForMatch(raw) {
    return _dagNormalizeBn(raw || '')
      .replace(/[.:ঃ,'"()\-_/]+/g, ' ')
      .replace(/(?:^|\s)(?:মোঃ|মো|মোছাঃ|মোছা|মোসাঃ|মোসা|মোসাম্মৎ|মোসাম্মত|মৃত|হাজী|আলহাজ্ব|শ্রী|শ্রীমতী|শ্রীমতি|মিসেস|মিস|ডাঃ|ডা|ইঞ্জিঃ|md|mst|most|mosa|mosammat|mrs|ms|mr|late|haji|sri|srimati)(?=\s|$)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  const _DAG_GENERIC_SURNAME_TOKENS = new Set([
    'বেগম', 'খাতুন', 'আক্তার', 'আকতার', 'ইসলাম', 'হোসেন', 'হোসাইন', 'উদ্দিন', 'উদ্দীন',
    'রহমান', 'আহমেদ', 'আহম্মদ', 'আলী', 'আলি', 'মিয়া', 'মিয়া', 'শেখ', 'খান', 'দাস', 'দাশ',
    'রানী', 'রাণী', 'দেবী', 'পাল', 'রায়', 'রায়', 'begum', 'khatun', 'akter', 'akhter',
    'islam', 'hossain', 'hosen', 'uddin', 'rahman', 'ahmed', 'ali', 'mia', 'miah', 'sheikh',
    'khan', 'das', 'rani', 'devi', 'pal', 'roy'
  ]);

  function _dagIsSamePersonName(bn1, bn2, en1 = '', en2 = '') {
    const checkPair = (aRaw, bRaw) => {
      const a = _dagStripPersonNameForMatch(aRaw);
      const b = _dagStripPersonNameForMatch(bRaw);
      if (!a || !b || a.length < 3 || b.length < 3) return false;
      if (a === b) return true;
      const ta = a.split(' ').filter((t) => t.length >= 2);
      const tb = b.split(' ').filter((t) => t.length >= 2);
      if (!ta.length || !tb.length) return false;
      const setB = new Set(tb);
      const shared = ta.filter((t) => setB.has(t));
      const distinctiveShared = shared.filter((t) => !_DAG_GENERIC_SURNAME_TOKENS.has(t));
      if (shared.length >= 2 && distinctiveShared.length >= 1) return true;
      if (distinctiveShared.length === 1 && (ta.length === 1 || tb.length === 1) && distinctiveShared[0].length >= 4) {
        return true;
      }
      return false;
    };
    return checkPair(bn1, bn2) || checkPair(en1, en2);
  }

  function _dagParseDobParts(dobStr) {
    const clean = _dagNormalizeDigits(String(dobStr || '')).trim();
    if (!clean) return null;
    let y = 0, m = 0, d = 0;
    let match = clean.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
    if (match) {
      y = Number(match[1]); m = Number(match[2]); d = Number(match[3]);
    } else {
      match = clean.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
      if (match) {
        d = Number(match[1]); m = Number(match[2]); y = Number(match[3]);
      }
    }
    if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return { year: y, month: m, day: d };
  }

  function computeAgeYears(dobStr, fallbackAge = '') {
    const p = _dagParseDobParts(dobStr);
    if (p) {
      const now = new Date();
      let age = now.getFullYear() - p.year;
      const md = now.getMonth() + 1 - p.month;
      if (md < 0 || (md === 0 && now.getDate() < p.day)) age--;
      if (age >= 0 && age <= 125) return age;
    }
    const n = parseInt(_dagNormalizeDigits(String(fallbackAge ?? '')).replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n >= 0 && n <= 125 ? n : null;
  }

  // --- 1. BDRIS 17-Digit Birth Registration Structural Validator ---
  // Standard BDRIS layout: YYYY (0..3) + MM (4..5) + DD (6..7) + RMO (8) + GeoCode/Seq (9..16)
  // Note: Older legacy BDRIS numbers may have YYYY (0..3) + 2-digit District + 2-digit Upazila + ...
  const BDRIS_RMO_MAP = {
    '1': { label: 'ইউনিয়ন পরিষদ', residenceLocation: 'ইউনিয়ন/পল্লী এলাকায়' },
    '2': { label: 'পৌরসভা', residenceLocation: 'পৌরসভা এলাকায়' },
    '3': { label: 'উপজেলা পরিষদ', residenceLocation: 'ইউনিয়ন/পল্লী এলাকায়' },
    '5': { label: 'ক্যান্টনমেন্ট বোর্ড', residenceLocation: 'পৌরসভা এলাকায়' },
    '9': { label: 'সিটি কর্পোরেশন', residenceLocation: 'সিটি কর্পোরেশন এলাকায়' },
    '0': { label: 'বিদেশি মিশন', residenceLocation: '' }
  };

  function validateBdrisAgainstDob(rawDoc, dobStr = '') {
    const digits = _dagNormalizeDigits(String(rawDoc || '')).replace(/[^0-9]/g, '');
    const dob = _dagParseDobParts(dobStr);
    if (digits.length !== 17) {
      const partialFirst4 = digits.length >= 4 ? Number(digits.slice(0, 4)) : null;
      const partialYearMismatch = Boolean(dob && partialFirst4 !== null && partialFirst4 !== dob.year);
      const countMsg = digits.length
        ? `জন্মনিবন্ধন নম্বর অবশ্যই ১৭ ডিজিট হতে হবে (পাওয়া গেছে ${_dagToBnDigits(digits.length)} ডিজিট)`
        : 'জন্মনিবন্ধন নম্বর খালি (১৭ ডিজিট প্রয়োজন)';
      const yearMsg = partialYearMismatch
        ? ` এবং প্রথম ৪ ডিজিট (${_dagToBnDigits(digits.slice(0, 4))}) জন্ম তারিখের সালের (${_dagToBnDigits(dob.year)}) সাথে মিলছে না`
        : '';
      return {
        valid: false,
        is17: false,
        digitCount: digits.length,
        brcYear: partialFirst4,
        dobYear: dob ? dob.year : null,
        yearMatchesDob: dob && partialFirst4 !== null ? !partialYearMismatch : true,
        reason: `${countMsg}${yearMsg}`
      };
    }
    const brcYear = Number(digits.slice(0, 4));
    const curYear = new Date().getFullYear();
    if (brcYear < 1900 || brcYear > curYear) {
      return {
        valid: false,
        is17: true,
        digitCount: 17,
        brcYear,
        dobYear: dob ? dob.year : null,
        yearMatchesDob: false,
        reason: `জন্ম নিবন্ধনের প্রথম ৪ ডিজিট (${digits.slice(0, 4)}) সঠিক জন্মসাল নয়`
      };
    }
    const yearMatchesDob = dob ? (brcYear === dob.year) : true;
    const isLegacyRegYearPrefix = Boolean(dob && brcYear > dob.year && (dob.year < 2012 || brcYear <= 2012));
    if (dob && !yearMatchesDob && !isLegacyRegYearPrefix) {
      return {
        valid: false,
        is17: true,
        digitCount: 17,
        brcYear,
        dobYear: dob.year,
        yearMatchesDob: false,
        reason: `জন্ম নিবন্ধনের সাল (${_dagToBnDigits(brcYear)}) ও জন্ম তারিখের সাল (${_dagToBnDigits(dob.year)}) মিলছে না`
      };
    }
    if (isLegacyRegYearPrefix) {
      return {
        valid: true,
        warning: true,
        legacyRegYear: true,
        is17: true,
        digitCount: 17,
        brcYear,
        dobYear: dob.year,
        yearMatchesDob: false,
        isModernDateEncoded: false,
        mmddMismatch: false,
        rmoCode: '',
        rmoLabel: '',
        inferredResidenceLocation: '',
        reason: `জন্ম নিবন্ধনের প্রথম ৪ অঙ্ক (${_dagToBnDigits(brcYear)}) ও জন্মসাল (${_dagToBnDigits(dob.year)}) মিলছে না (পুরনো নিবন্ধন সাল হতে পারে — যাচাই করুন)`
      };
    }

    // Modern BDRIS encodes YYYYMMDD + RMO in digits 0..8; legacy BDRIS encodes YYYY + BBS GeoCode (e.g., 2014269450...)
    const candMonth = Number(digits.slice(4, 6));
    const candDay = Number(digits.slice(6, 8));
    const rmoChar = digits.charAt(8);
    const isModernDateEncoded = candMonth >= 1 && candMonth <= 12 && candDay >= 1 && candDay <= 31 && Boolean(BDRIS_RMO_MAP[rmoChar]);
    const rmoInfo = isModernDateEncoded ? BDRIS_RMO_MAP[rmoChar] : null;

    let mmddMismatch = false;
    if (dob && isModernDateEncoded && (candMonth !== dob.month || candDay !== dob.day)) {
      // Only treat as mismatch if digits 4..7 look like a valid calendar date AND RMO is valid (some legacy GeoCodes like 04/12 can overlap, so emit soft warning)
      mmddMismatch = true;
    }

    return {
      valid: true,
      is17: true,
      digitCount: 17,
      brcYear,
      dobYear: dob ? dob.year : null,
      yearMatchesDob,
      isModernDateEncoded,
      mmddMismatch,
      rmoCode: rmoInfo ? rmoChar : '',
      rmoLabel: rmoInfo ? rmoInfo.label : '',
      inferredResidenceLocation: rmoInfo ? rmoInfo.residenceLocation : '',
      reason: mmddMismatch ? `BDRIS তারিখ অংশ (${digits.slice(4, 8)}) ও জন্ম তারিখ যাচাই করুন` : ''
    };
  }

  // --- 2. Religion Classifier (Prevents silent 'ইসলাম' leakage onto Hindu/Sanatan households) ---
  const ISLAMIC_NAME_RE = /(?:^|\s)(?:মোঃ|মো:|মোছাঃ|মোছা:|মোসাঃ|মোসা:|মোসাম্মৎ|মোসাম্মত|ইসলাম|খাতুন|বেগম|আক্তার|আকতার|হোসেন|হোসাইন|রহমান|উদ্দিন|উদ্দীন|আহমেদ|আহম্মদ|আলী|আলি|মিয়া|মিয়া|শেখ|ফাতেমা|আয়েশা|খাদিজা|সালমা|হালিমা|রহিমা|আমেনা|নুরজাহান|নূরজাহান|সুমাইয়া|আব্দুল|আবদুল|মাহমুদ|ইব্রাহিম|ইসমাইল|ইউসুফ|আবুল|md\.?|mst\.?|most\.?|islam|khatun|begum|akter|akhter|hossain|rahman|uddin|ahmed|sheikh|fatema|ayesha|khadija|abdul)(?=\s|$)/i;
  const HINDU_NAME_RE = /(?:^|\s)(?:শ্রী|শ্রীমতী|শ্রীমতি|দেবী|রানী|রাণী|দাস|দাশ|পাল|রায়|রায়|সেন|ঘোষ|বসু|বর্মন|দত্ত|হালদার|চক্রবর্তী|শর্মা|ভট্টাচার্য|মুখার্জি|ব্যানার্জি|চ্যাটার্জি|ঠাকুর|সাহা|কুন্ডু|মজুমদার|সূত্রধর|কর্মকার|কুমার|চন্দ্র|নারায়ণ|নারায়ন|গোপাল|কৃষ্ণ|সুশান্ত|সুবল|সুব্রত|অমিত|অনিতা|সুনীতা|সবিতা|কবিতা|মমতা|লক্ষ্মী|দুর্গা|সরস্বতী|sri|srimati|devi|rani|das|dash|pal|roy|sen|ghosh|basu|barman|dutta|halder|chakraborty|sharma|saha|kundu|kumar|chandra)(?=\s|$)/i;
  const CHRISTIAN_NAME_RE = /(?:^|\s)(?:রোজারিও|ডি\s*কস্তা|গোমেজ|পেরেরা|ক্রুজ|ডিকস্তা|কস্তা|গমেজ|rosario|costa|gomes|pereira|cruz|gregory|francis|joseph|maria)(?=\s|$)/i;
  const BUDDHIST_NAME_RE = /(?:^|\s)(?:বড়ুয়া|বড়ুয়া|চাকমা|মারমা|ত্রিপুরা|তঞ্চঙ্গ্যা|barua|chakma|marma|tripura)(?=\s|$)/i;

  function inferReligionFromNames(profile = {}) {
    const blob = _dagNormalizeBn([
      profile.name_bn, profile.nameBn, profile.name_en, profile.nameEn,
      profile.father_name_bn, profile.fatherBn, profile.mother_name_bn, profile.motherBn,
      profile.spouse_name_bn, profile.spouseBn
    ].filter(Boolean).join(' '));
    if (!blob) return { religion: 'ইসলাম', confidence: 'default', aliases: ['ইসলাম'] };
    if (ISLAMIC_NAME_RE.test(blob)) return { religion: 'ইসলাম', confidence: 'high', aliases: ['ইসলাম'] };
    if (CHRISTIAN_NAME_RE.test(blob)) return { religion: 'খ্রিস্টান', confidence: 'high', aliases: ['খ্রিস্টান', 'খ্রিষ্টান'] };
    if (BUDDHIST_NAME_RE.test(blob)) return { religion: 'বৌদ্ধ', confidence: 'high', aliases: ['বৌদ্ধ'] };
    if (HINDU_NAME_RE.test(blob)) return { religion: 'হিন্দু', confidence: 'high', aliases: ['হিন্দু', 'সনাতন'] };
    return { religion: 'ইসলাম', confidence: 'default', aliases: ['ইসলাম'] };
  }

  function expandOptionAliases(kind, rawVal) {
    const n = _dagNormalizeBn(rawVal || '');
    if (!n) return [];
    if (kind === 'religion') {
      if (n === 'হিন্দু' || n === 'সনাতন') return ['হিন্দু', 'সনাতন'];
      if (n === 'খ্রিস্টান' || n === 'খ্রিষ্টান') return ['খ্রিস্টান', 'খ্রিষ্টান'];
      return [rawVal];
    }
    if (kind === 'relation') {
      if (n === 'ছেলে' || n === 'পুত্র') return ['পুত্র', 'ছেলে'];
      if (n === 'মেয়ে' || n === 'কন্যা') return ['কন্যা', 'মেয়ে', 'মেয়ে'];
      if (n === 'ছেলের বউ' || n === 'পুত্রবধূ' || n === 'বউমা') return ['ছেলের বউ', 'পুত্রবধূ', 'বউমা'];
      if (n === 'শ্বাশুড়ি' || n === 'শাশুড়ি' || n === 'শাশুড়ী' || n === 'শ্বাশুড়ী') return ['শ্বাশুড়ি', 'শাশুড়ি', 'শ্বাশুড়ি', 'শাশুড়ি'];
      if (n === 'শ্বশুর' || n === 'শশুর') return ['শ্বশুর', 'শশুর'];
      if (n === 'নিজে' || n === 'নিজ') return ['নিজ', 'নিজে'];
      return [rawVal];
    }
    if (kind === 'occupation') {
      if (n === 'ছাত্র' || n === 'ছাত্রী' || n === 'ছাত্র/ছাত্রী' || n === 'শিক্ষার্থী') return ['ছাত্র/ছাত্রী', 'শিক্ষার্থী', 'ছাত্র', 'ছাত্রী'];
      if (n === 'গৃহিণী' || n === 'গৃহিনী') return ['গৃহিণী', 'গৃহিনী', 'গৃহস্থালি'];
      if (n === 'কৃষি' || n === 'কৃষক') return ['কৃষি', 'কৃষক', 'কৃষি কাজ'];
      if (n === 'দিনমজুর' || n === 'শ্রমজীবী') return ['দিনমজুর', 'শ্রমজীবী', 'অকৃষি শ্রমিক'];
      if (n === 'শিশু' || n.includes('শিশুদের ক্ষেত্রে')) return ['প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)', 'প্রযোজ্য নয় (শিশুদের ক্ষেত্রে)', 'প্রযোজ্য নয়', 'শিশু'];
      if (n.includes('অক্ষম') || n.includes('অসুস্থ') || n === 'কর্মহীন') return ['বয়স্ক/অক্ষম/অসুস্থ', 'বয়স্ক/অক্ষম/অসুস্থ', 'কর্মহীন', 'অন্যান্য'];
      return [rawVal];
    }
    if (kind === 'lpg') {
      const d = _dagNormalizeDigits(n).replace(/[^0-9]/g, '');
      if (d === '0' || !d) return ['০ কেজি', '0 কেজি', '০', 'না'];
      const bn = _dagToBnDigits(d);
      return [`${bn} কেজি`, `${d} কেজি`, rawVal];
    }
    if (kind === 'diesel') {
      const d = _dagNormalizeDigits(n).replace(/[^0-9]/g, '');
      if (d === '0' || !d) return ['০ কেজি', '0 কেজি', '০ লিটার', '0 লিটার', '০'];
      const bn = _dagToBnDigits(d);
      return [`${bn} কেজি`, `${bn} লিটার`, `${d} কেজি`, `${d} লিটার`, rawVal];
    }
    return [rawVal];
  }

  // --- 3. 10-Edge Deterministic NID/BRC Kinship Graph ---
  function inferKinshipRelationGraph(memberData = {}, applicantData = {}, existingMembers = []) {
    const mGenderRaw = _dagNormalizeBn(String(memberData.gender || ''));
    const mNameBn = memberData.name_bn || memberData.nameBn || '';
    const mNameEn = memberData.name_en || memberData.nameEn || '';
    const isFemale = mGenderRaw.includes('নারী') || mGenderRaw.includes('মহিলা') || mGenderRaw === 'female' || mGenderRaw === 'f'
      || (!mGenderRaw && /^(?:মোছাঃ?|মোসাঃ?|শ্রীমতী|mst\.?|mrs\.?|ms\.?)(?:\s|[.:ঃ]|$)/i.test(`${mNameBn} ${mNameEn}`.trim()));
    const childRel = isFemale ? 'কন্যা' : 'পুত্র';
    const grandChildRel = isFemale ? 'নাতনি' : 'নাতি';
    const siblingRel = isFemale ? 'বোন' : 'ভাই';

    const appNameBn = applicantData.nameBn || applicantData.name_bn || '';
    const appNameEn = applicantData.nameEn || applicantData.name_en || '';
    const appGender = _dagNormalizeBn(applicantData.gender || 'নারী');
    const appIsMale = appGender.includes('পুরুষ');
    const appSpouseBn = applicantData.spouseBn || applicantData.spouse_name_bn || '';
    const appSpouseEn = applicantData.spouseEn || applicantData.spouse_name_en || '';
    const appFatherBn = applicantData.fatherBn || applicantData.father_name_bn || '';
    const appFatherEn = applicantData.fatherEn || applicantData.father_name_en || '';
    const appMotherBn = applicantData.motherBn || applicantData.mother_name_bn || '';
    const appMotherEn = applicantData.motherEn || applicantData.mother_name_en || '';

    const mFatherBn = memberData.father_name_bn || memberData.fatherBn || '';
    const mFatherEn = memberData.father_name_en || memberData.fatherEn || '';
    const mMotherBn = memberData.mother_name_bn || memberData.motherBn || '';
    const mMotherEn = memberData.mother_name_en || memberData.motherEn || '';
    const mSpouseBn = memberData.spouse_name_bn || memberData.spouseBn || '';
    const mSpouseEn = memberData.spouse_name_en || memberData.spouseEn || '';

    const list = Array.isArray(existingMembers) ? existingMembers : [];
    const spouseCard = list.find((m) => ['স্বামী', 'স্ত্রী'].includes(_dagNormalizeBn(m?.relation || m?.relationship || ''))) || null;
    const sonCards = list.filter((m) => ['পুত্র', 'ছেলে'].includes(_dagNormalizeBn(m?.relation || m?.relationship || '')));
    const daughterOrDilCards = list.filter((m) => ['কন্যা', 'মেয়ে', 'ছেলের বউ', 'পুত্রবধূ', 'বউমা'].includes(_dagNormalizeBn(m?.relation || m?.relationship || '')));

    // Edge 1: Member's Mother == Female Applicant OR Member's Father == Male Applicant -> Son/Daughter
    if (!appIsMale && (mMotherBn || mMotherEn) && (appNameBn || appNameEn) && _dagIsSamePersonName(mMotherBn, appNameBn, mMotherEn, appNameEn)) {
      return childRel;
    }
    if (appIsMale && (mFatherBn || mFatherEn) && (appNameBn || appNameEn) && _dagIsSamePersonName(mFatherBn, appNameBn, mFatherEn, appNameEn)) {
      return childRel;
    }

    // Edge 2: Member's Father == Female Applicant's Husband (from Step 2 or Spouse Card) -> Son/Daughter
    const spouseRefBn = appSpouseBn || spouseCard?.nameBn || spouseCard?.name_bn || '';
    const spouseRefEn = appSpouseEn || spouseCard?.nameEn || spouseCard?.name_en || '';
    if (!appIsMale && (mFatherBn || mFatherEn) && (spouseRefBn || spouseRefEn) && _dagIsSamePersonName(mFatherBn, spouseRefBn, mFatherEn, spouseRefEn)) {
      return childRel;
    }
    if (appIsMale && (mMotherBn || mMotherEn) && (spouseRefBn || spouseRefEn) && _dagIsSamePersonName(mMotherBn, spouseRefBn, mMotherEn, spouseRefEn)) {
      return childRel;
    }

    // Edge 3: Member's Name == Applicant's Spouse OR Member's Spouse == Applicant's Name -> Spouse
    if ((spouseRefBn || spouseRefEn) && (mNameBn || mNameEn) && _dagIsSamePersonName(mNameBn, spouseRefBn, mNameEn, spouseRefEn)) {
      return isFemale ? 'স্ত্রী' : 'স্বামী';
    }
    if ((mSpouseBn || mSpouseEn) && (appNameBn || appNameEn) && _dagIsSamePersonName(mSpouseBn, appNameBn, mSpouseEn, appNameEn)) {
      return isFemale ? 'স্ত্রী' : 'স্বামী';
    }

    // Edge 4: Member's Name == Applicant's Father or Mother -> Father / Mother
    if ((appFatherBn || appFatherEn) && (mNameBn || mNameEn) && _dagIsSamePersonName(mNameBn, appFatherBn, mNameEn, appFatherEn)) return 'পিতা';
    if ((appMotherBn || appMotherEn) && (mNameBn || mNameEn) && _dagIsSamePersonName(mNameBn, appMotherBn, mNameEn, appMotherEn)) return 'মাতা';

    // Edge 5 (NEW): Member's Name == Spouse Card's Father or Mother -> Father-in-law / Mother-in-law
    if (spouseCard) {
      const spFbn = spouseCard.fatherBn || spouseCard.father_name_bn || '';
      const spFen = spouseCard.fatherEn || spouseCard.father_name_en || '';
      const spMbn = spouseCard.motherBn || spouseCard.mother_name_bn || '';
      const spMen = spouseCard.motherEn || spouseCard.mother_name_en || '';
      if ((spFbn || spFen) && (mNameBn || mNameEn) && _dagIsSamePersonName(mNameBn, spFbn, mNameEn, spFen)) return 'শ্বশুর';
      if ((spMbn || spMen) && (mNameBn || mNameEn) && _dagIsSamePersonName(mNameBn, spMbn, mNameEn, spMen)) return 'শ্বাশুড়ি';
    }

    // Edge 6 (NEW): Female Member's Spouse == Any Son Card's Name -> ছেলের বউ
    if (isFemale && (mSpouseBn || mSpouseEn) && sonCards.some((s) => _dagIsSamePersonName(mSpouseBn, s.nameBn || s.name_bn, mSpouseEn, s.nameEn || s.name_en))) {
      return 'ছেলের বউ';
    }

    // Edge 7 (NEW): Member's Father == Son Card OR Member's Mother == Daughter / Daughter-in-law -> Grandchild (নাতি/নাতনি)
    if ((mFatherBn || mFatherEn) && sonCards.some((s) => _dagIsSamePersonName(mFatherBn, s.nameBn || s.name_bn, mFatherEn, s.nameEn || s.name_en))) {
      return grandChildRel;
    }
    if ((mMotherBn || mMotherEn) && daughterOrDilCards.some((d) => _dagIsSamePersonName(mMotherBn, d.nameBn || d.name_bn, mMotherEn, d.nameEn || d.name_en))) {
      return grandChildRel;
    }

    // Edge 8 (NEW): Shared Father AND Mother with Applicant -> Sibling (ভাই/বোন)
    if ((mFatherBn || mFatherEn) && (mMotherBn || mMotherEn) && (appFatherBn || appFatherEn) && (appMotherBn || appMotherEn) &&
        _dagIsSamePersonName(mFatherBn, appFatherBn, mFatherEn, appFatherEn) &&
        _dagIsSamePersonName(mMotherBn, appMotherBn, mMotherEn, appMotherEn) &&
        !_dagIsSamePersonName(mNameBn, appNameBn, mNameEn, appNameEn)) {
      return siblingRel;
    }

    // Edge 9: OCR explicit relation suggestion (excluding self)
    const docSug = _dagNormalizeBn(memberData.relation_suggestion || '');
    if (docSug && docSug !== 'নিজে' && docSug !== 'নিজ') {
      return memberData.relation_suggestion;
    }

    // Edge 10: Safe age-bracket fallback
    const memAge = computeAgeYears(memberData.dob || '', memberData.age ?? '');
    const appAge = computeAgeYears(applicantData.dob || '', applicantData.age ?? applicantData.ageText ?? '');
    const appMarital = _dagNormalizeBn(applicantData.maritalStatus || applicantData.marital_status || '');
    const hasSpouseInList = Boolean(spouseCard);
    const noSpouseAllowed = /বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(appMarital);

    if (memAge !== null && memAge < 18) return childRel;
    if (appAge !== null && memAge !== null && memAge - appAge >= 18) {
      return isFemale ? (appIsMale ? 'মাতা' : 'শ্বাশুড়ি') : (appIsMale ? 'পিতা' : 'শ্বশুর');
    }
    if (!hasSpouseInList && !noSpouseAllowed && (memAge === null || memAge >= 18)) {
      if (!appIsMale && !isFemale && (appAge === null || memAge === null || Math.abs(memAge - appAge) <= 18)) return 'স্বামী';
      if (appIsMale && isFemale && (appAge === null || memAge === null || Math.abs(memAge - appAge) <= 18)) return 'স্ত্রী';
    }
    if (appAge !== null && memAge !== null && appAge - memAge >= 14) return childRel;
    if (isFemale && !appIsMale && hasSpouseInList && memAge !== null && memAge >= 18 && memAge <= 36) return 'ছেলের বউ';
    return childRel;
  }

  // --- 4. Ranked Adult Non-Self Nominee Selector (Fixes D1 & D13) ---
  function selectBestNominee(model = {}) {
    const s1 = model.step1 || {};
    const s2 = model.step2 || {};
    const existing = model.step7_nominee || {};
    const appDoc = _dagNormalizeDigits(s1.docNumber || '').replace(/[^0-9]/g, '');
    const appNameBn = s2.nameBn || '';
    const appMobile = _dagNormalizeDigits(s2.mobile || '').replace(/[^0-9]/g, '');

    // Respect explicit user-filled nominee (must have real nameBn AND either docNumber or relation — NOT just auto-copied mobile!)
    const exDoc = _dagNormalizeDigits(existing.docNumber || '').replace(/[^0-9]/g, '');
    if (existing.nameBn && (exDoc || existing.userEdited) && (!appDoc || !exDoc || exDoc !== appDoc)) {
      return {
        ...existing,
        mobile: existing.mobile || appMobile,
        source: 'explicit',
        warnings: []
      };
    }

    const rawMembers = Array.isArray(model.members) ? model.members : (Array.isArray(model.step9_members) ? model.step9_members : []);
    const candidates = rawMembers.filter((m) => {
      if (!m || (!m.nameBn && !m.docNum)) return false;
      const rel = _dagNormalizeBn(m.relation || m.relationship || '');
      if (rel === 'নিজে' || rel === 'নিজ') return false;
      const mDoc = _dagNormalizeDigits(m.docNum || m.doc_number || '').replace(/[^0-9]/g, '');
      if (appDoc && mDoc && mDoc === appDoc) return false;
      if (appNameBn && m.nameBn && _dagIsSamePersonName(m.nameBn, appNameBn)) return false;
      return true;
    }).map((m) => {
      const rel = _dagNormalizeBn(m.relation || m.relationship || '');
      const age = computeAgeYears(m.dob || '', m.age ?? '');
      const abroad = m.livingAbroad === 'হ্যাঁ' || m.livingAbroad === 'হ্যা';
      const isAdult = age === null ? (m.docType !== 'birth_certificate') : age >= 18;
      let rank = 50;
      if (!abroad && isAdult && (rel === 'স্বামী' || rel === 'স্ত্রী')) rank = 1;
      else if (!abroad && isAdult && (rel === 'পুত্র' || rel === 'কন্যা' || rel === 'ছেলে' || rel === 'মেয়ে')) rank = 2;
      else if (!abroad && isAdult) rank = 3;
      else if (abroad && isAdult && (rel === 'স্বামী' || rel === 'স্ত্রী')) rank = 4;
      else if (abroad && isAdult) rank = 5;
      else rank = 10; // minor (<18) — never preferred over any adult
      return { m, rel, age, abroad, isAdult, rank };
    }).sort((a, b) => a.rank - b.rank);

    const best = candidates[0] || null;
    if (best) {
      const warnings = [];
      if (!best.isAdult) warnings.push(`নমিনী "${best.m.nameBn}"-এর বয়স ১৮ বছরের কম (${_dagToBnDigits(best.age)} বছর) — প্রাপ্তবয়স্ক নমিনী নির্বাচন করুন`);
      if (best.abroad) warnings.push(`নমিনী "${best.m.nameBn}" বিদেশে বসবাসরত — সম্ভব হলে দেশে থাকা প্রাপ্তবয়স্ক সদস্য দিন`);
      return {
        nameBn: best.m.nameBn || '',
        nameEn: (best.m.nameEn || '').toUpperCase(),
        relation: best.m.relation || best.m.relationship || 'অন্যান্য',
        docType: best.m.docType || 'nid',
        docNumber: _dagNormalizeDigits(best.m.docNum || best.m.doc_number || '').replace(/[^0-9]/g, ''),
        dob: best.m.dob || '',
        mobile: best.m.mobile || existing.mobile || appMobile,
        age: best.age,
        isAdult: best.isAdult,
        source: 'member_graph',
        warnings
      };
    }

    // Fallback to Step 2 Spouse name (only if marital allows spouse)
    const appMarital = _dagNormalizeBn(s2.maritalStatus || '');
    if (s2.spouseBn && !/বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(appMarital)) {
      return {
        nameBn: s2.spouseBn,
        nameEn: (s2.spouseEn || '').toUpperCase(),
        relation: _dagNormalizeBn(s1.gender || '').includes('পুরুষ') ? 'স্ত্রী' : 'স্বামী',
        docType: 'nid',
        docNumber: '',
        dob: '',
        mobile: existing.mobile || appMobile,
        isAdult: true,
        source: 'step2_spouse',
        warnings: ['নমিনীর NID নম্বর ও জন্ম তারিখ এখনো পাওয়া যায়নি']
      };
    }

    return {
      nameBn: '',
      nameEn: '',
      relation: '',
      docType: 'nid',
      docNumber: '',
      dob: '',
      mobile: existing.mobile || appMobile,
      isAdult: false,
      source: 'none',
      warnings: ['প্রাপ্তবয়স্ক কোনো নমিনী পাওয়া যায়নি — বিকল্প প্রাপ্তবয়স্ক নমিনী দিন']
    };
  }

  // --- 5. Exact Weighted 2,500 BDT Money Distribution (Fixes D15) ---
  function computeWeighted2500Plan(ctx = {}) {
    const totalMembers = Math.max(1, Number(ctx.totalMembers || 1));
    const studentCount = Math.max(0, Number(ctx.studentCount || 0));
    const hasStudents = ctx.hasStudents !== undefined ? Boolean(ctx.hasStudents) : studentCount > 0;
    const hasDisabledOrElderly = Boolean(ctx.hasDisabledOrElderly);
    const hasInfant = Boolean(ctx.hasInfant);
    const isRented = Boolean(ctx.isRented || _dagNormalizeBn(ctx.landOwnership || '') === 'ভাড়া' || _dagNormalizeBn(ctx.landOwnership || '') === 'ভাড়া');
    const isAgriLabor = Boolean(ctx.isAgriLabor);

    const dist = {
      food: hasStudents ? 500 : 600,
      health: 500,
      education: hasStudents ? (studentCount >= 3 ? 400 : 300) : 0,
      housing: isRented ? 400 : 0,
      clothing: hasStudents && studentCount >= 3 ? 250 : 200,
      income: 0,
      savings: 0,
      debt: 0,
      other: 0
    };

    if (totalMembers >= 6) dist.food += 200;
    if (hasDisabledOrElderly) dist.health += 200;
    else if (hasInfant) dist.health += 100;

    // Balance exact remainder into income (or adjust food/health if over 2500)
    const nonIncomeSum = dist.food + dist.health + dist.education + dist.housing + dist.clothing + dist.savings + dist.debt + dist.other;
    if (nonIncomeSum <= 2500) {
      dist.income = 2500 - nonIncomeSum;
    } else {
      let overflow = nonIncomeSum - 2500;
      const trimOrder = ['clothing', 'housing', 'education', 'health', 'food'];
      for (const k of trimOrder) {
        if (overflow <= 0) break;
        const cut = Math.min(dist[k], overflow);
        dist[k] -= cut;
        overflow -= cut;
      }
      dist.income = 2500 - (dist.food + dist.health + dist.education + dist.housing + dist.clothing + dist.savings + dist.debt + dist.other);
    }

    if (isAgriLabor && dist.income < 600 && dist.clothing >= 100) {
      dist.clothing -= 100;
      dist.income += 100;
    }

    dist.total = dist.food + dist.health + dist.education + dist.housing + dist.clothing + dist.income + dist.savings + dist.debt + dist.other;
    return dist;
  }

  // --- 6. Education Bucket, Literacy, Husband Marital & Age/Student Domain Helpers ---
  function isIlliterateEducation(rawEdu = '') {
    const n = _dagNormalizeBn(rawEdu || '');
    if (!n) return false;
    return n.includes('নিরক্ষর') || n.includes('অক্ষরজ্ঞানহীন') || n.includes('কোনো শিক্ষা') || n.includes('কোনো প্রাতিষ্ঠানিক') || n.includes('যায়নি') || n.includes('যায়নি');
  }

  function deriveLiteracyFromEducation(rawEdu = '') {
    const n = _dagNormalizeBn(rawEdu || '');
    if (!n) return '';
    return isIlliterateEducation(n) ? 'কোনোটিই পারেন না' : 'পড়তে ও লিখতে পারেন';
  }

  function mapMemberEduToStep8Bucket(rawEdu = '') {
    const n = _dagNormalizeBn(rawEdu || '');
    if (!n) return '';
    if (isIlliterateEducation(n)) return 'নিরক্ষর';
    if (n.includes('১-৫') || n.includes('1-5') || n.includes('প্রাথমিক') || /প্রাক-প্রাথমিক|প্লে|নার্সারি|কেজি|১ম|২য়|২য়|৩য়|৩য়|৪র্থ|৫ম|পিইসি|ইবতেদা|প্রথম|দ্বিতীয়|দ্বিতীয়|তৃতীয়|তৃতীয়|চতুর্থ|পঞ্চম/.test(n)) {
      return 'ক্লাস ১-৫ এর মধ্যে';
    }
    if (n.includes('১৩') || n.includes('13') || /স্নাতক|স্নাতকোত্তর|ডিগ্রি|ডিগ্রী|মাস্টার্স|অনার্স|সম্মান|ফাজিল|কামিল|পিএইচডি|এমফিল|ইঞ্জিনি|এমবিবিএস/.test(n)) {
      return 'ক্লাস ১৩ এর উপরে';
    }
    if (n.includes('৬-১২') || n.includes('6-12') || n.includes('মাধ্যমিক') || n.includes('উচ্চ মাধ্যমিক') || n.includes('ছাত্র') || n.includes('শিক্ষার্থী') || /৬ষ্ঠ|৭ম|৮ম|৯ম|১০ম|১১শ|১২শ|ষষ্ঠ|সপ্তম|অষ্টম|নবম|দশম|একাদশ|দ্বাদশ|জেএসসি|জেডিসি|এসএসসি|দাখিল|ও-লেভেল|এইচএসসি|আলিম|এ-লেভেল|ডিপ্লোমা|ভোকেশনাল/.test(n)) {
      return 'ক্লাস ৬-১২ এর মধ্যে';
    }
    return '';
  }

  function mapStep8BucketToMemberEdu(bucket = '') {
    const n = _dagNormalizeBn(bucket || '');
    if (!n || n.includes('স্বামী নেই') || n.includes('প্রযোজ্য নয়') || n.includes('প্রযোজ্য নয়')) return '';
    if (isIlliterateEducation(n)) return 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
    if (n.includes('১-৫') || n.includes('1-5') || n.includes('প্রাথমিক')) return '৫ম/পিইসি/ইবতেদায়ী';
    if (n.includes('১৩') || n.includes('13') || n.includes('স্নাতক') || n.includes('উপরে') || n.includes('বেশি')) return 'স্নাতক (সম্মান)';
    if (n.includes('৬-১২') || n.includes('6-12') || n.includes('মাধ্যমিক')) return 'এসএসসি / দাখিল / ও-লেভেল';
    return '';
  }

  function applyMemberDomainRules(rawMember = {}, opts = {}) {
    const m = { ...rawMember };
    const isSelf = Boolean(opts && opts.isSelf);
    const relNorm = _dagNormalizeBn(m.relation || m.relationship || '');
    const age = computeAgeYears(m.dob || '', m.age ?? '');
    const isDisabled = m.disability === 'হ্যাঁ' || m.disability === 'হ্যা';

    // Rule: খানাপ্রধানের সাথে সম্পর্ক == স্বামী -> বৈবাহিক অবস্থা ALWAYS বিবাহিত (and লিঙ্গ = পুরুষ)
    if (!isSelf && relNorm === 'স্বামী') {
      m.gender = 'পুরুষ';
      m.maritalStatus = 'বিবাহিত';
    }

    if (relNorm === 'ছেলের বউ') {
      m.gender = 'নারী';
      if (!m.maritalStatus || _dagNormalizeBn(m.maritalStatus) === 'অবিবাহিত') {
        m.maritalStatus = 'বিবাহিত';
      }
    }
    if (/বেসরকারি/i.test(_dagNormalizeBn(m.occupation || ''))) {
      m.govtJob = 'না';
    }

    // Rule: Age 0 to 4 years (never a current student; not in school)
    if (age !== null && age >= 0 && age <= 4) {
      m.literacy = 'কোনোটিই পারেন না';
      m.education = 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি';
      m.isStudent = 'না';
      m.occupation = 'প্রযোজ্য নয়(শিশুদের ক্ষেত্রে)';
      m.healthStatus = isDisabled ? 'প্রতিবন্ধী' : (age <= 2 ? 'সম্পূর্ণ অক্ষম' : 'আংশিক কর্মক্ষম');
      m.annualIncome = '0';
      m.govtJob = 'না';
      if (!isSelf && relNorm !== 'স্বামী' && relNorm !== 'ছেলের বউ') {
        m.maritalStatus = 'অবিবাহিত';
      }
      return m;
    }

    if (age !== null && age > 34 && (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা')) {
      m.isStudent = 'না';
    }

    // Rule: বর্তমানে শিক্ষার্থী? (৩–৩৪ বছর) == হ্যাঁ/হ্যা (for age >= 5 or unknown age)
    const isStuYes = m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা';
    if (isStuYes) {
      m.occupation = 'ছাত্র/ছাত্রী';
      m.healthStatus = isDisabled ? 'প্রতিবন্ধী' : 'কর্মক্ষম';
      m.annualIncome = '0';
      m.govtJob = 'না';
      if (m.education && !isIlliterateEducation(m.education)) {
        m.literacy = 'পড়তে ও লিখতে পারেন';
      } else {
        m.literacy = 'পড়তে ও লিখতে পারেন';
      }
      return m;
    }

    // Rule: শিক্ষাগত যোগ্যতা -> পড়তে লিখতে পারেন sync
    if (m.education) {
      m.literacy = deriveLiteracyFromEducation(m.education);
    }
    return m;
  }

  function deriveResidenceLocation(step4 = {}, bdrisHint = '') {
    const sub = _dagNormalizeBn(`${step4.subLocation || ''} ${step4.areaType || ''} ${step4.union || ''}`);
    if (sub.includes('সিটি কর্পোরেশন') || sub.includes('সিটি করপোরেশন')) return 'সিটি কর্পোরেশন এলাকায়';
    if (sub.includes('পৌরসভা')) return 'পৌরসভা এলাকায়';
    if (sub.includes('ইউনিয়ন') || sub.includes('ইউনিয়ন') || sub.includes('উপজেলা')) return 'ইউনিয়ন/পল্লী এলাকায়';
    return bdrisHint || 'ইউনিয়ন/পল্লী এলাকায়';
  }

  function deriveLaborSectorFromMembers(allMembers = []) {
    const adults = allMembers.filter((m) => {
      const age = computeAgeYears(m.dob || '', m.age ?? '');
      return age === null || age >= 15;
    });
    if (!adults.length) return 'প্রযোজ্য নয়';
    const occs = adults.map((m) => _dagNormalizeBn(m.occupation || ''));
    if (occs.some((o) => /কৃষি|কৃষক/.test(o))) return 'কৃষি খাতে শ্রম';
    if (occs.some((o) => /দিনমজুর|শ্রম|রিকশা|ভ্যান|ব্যবসা|বেসরকারি|মিস্ত্রি|দর্জি|চালক/.test(o))) return 'অকৃষি খাতে শ্রম';
    if (occs.every((o) => !o || /গৃহিণী|গৃহিনী|ছাত্র|শিক্ষার্থী|বয়স্ক|বয়স্ক|অক্ষম|অসুস্থ|শিশু|প্রযোজ্য/.test(o))) return 'প্রযোজ্য নয়';
    return 'অকৃষি খাতে শ্রম';
  }

  // --- 7. Full Topological Household Projection (Layer 0 -> Layer 3) ---
  function deriveHouseholdProjections(model = {}) {
    const s1 = model.step1 || {};
    const s2 = model.step2 || {};
    const s4 = model.step4 || {};
    const s5In = model.step5 || {};
    const s6In = model.step6 || {};
    const s8In = model.step8_eligibility || {};
    const selfOverrides = model.selfMember || {};
    const depMembers = Array.isArray(model.members) ? model.members : (Array.isArray(model.step9_members) ? model.step9_members : []);

    const appAge = computeAgeYears(s1.dob || '', s2.age ?? '');
    const appDoc = _dagNormalizeDigits(s1.docNumber || '').replace(/[^0-9]/g, '');
    const bdrisCheck = s1.docType === 'birth_certificate' ? validateBdrisAgainstDob(appDoc, s1.dob || '') : null;

    // Layer 1: Canonical full member array [Member 1 (Self), ...Dependents 2..N]
    const selfInitEdu = selfOverrides.education || mapStep8BucketToMemberEdu(s8In.head_education || '');
    const selfMember = {
      relation: 'নিজে',
      nameBn: s2.nameBn || '',
      nameEn: s2.nameEn || '',
      docType: s1.docType || 'nid',
      docNum: appDoc,
      dob: s1.dob || '',
      age: appAge,
      gender: _dagNormalizeBn(s1.gender || 'নারী') || 'নারী',
      maritalStatus: s2.maritalStatus || 'বিবাহিত',
      religion: s2.religion || inferReligionFromNames({ ...s2, ...s1 }).religion,
      occupation: selfOverrides.occupation || (_dagNormalizeBn(s1.gender || '') === 'পুরুষ' ? 'কৃষি' : 'গৃহিণী'),
      education: selfInitEdu,
      literacy: selfInitEdu ? deriveLiteracyFromEducation(selfInitEdu) : (selfOverrides.literacy || ''),
      healthStatus: selfOverrides.healthStatus || 'কর্মক্ষম',
      isStudent: selfOverrides.isStudent || 'না',
      disability: selfOverrides.disability || 'না',
      govtJob: selfOverrides.govtJob || 'না',
      safetyNet: selfOverrides.safetyNet || 'না',
      govCardType: selfOverrides.govCardType || '',
      socialTraining: selfOverrides.socialTraining || 'না',
      livingAbroad: selfOverrides.livingAbroad || 'না',
      annualIncome: selfOverrides.annualIncome ?? '0'
    };
    const filteredDeps = depMembers.filter((m) => {
      if (!m) return false;
      const rel = _dagNormalizeBn(m.relation || m.relationship || '');
      const mDoc = _dagNormalizeDigits(m.docNum || m.doc_number || '').replace(/[^0-9]/g, '');
      return rel !== 'নিজে' && rel !== 'নিজ' && (!appDoc || !mDoc || mDoc !== appDoc);
    }).map((m) => {
      const relNorm = _dagNormalizeBn(m.relation || m.relationship || '');
      if (relNorm === 'স্বামী') {
        return { ...m, gender: 'পুরুষ', maritalStatus: 'বিবাহিত' };
      }
      return m;
    });
    const allMembers = [selfMember, ...filteredDeps];

    // Layer 2A: Step 5 Counts & DSS Training
    let maleCount = 0, femaleCount = 0, transCount = 0;
    let abroadMale = 0, abroadFemale = 0, abroadTrans = 0;
    let minorCount = 0, studentCount = 0, infantCount = 0, disabledOrElderlyCount = 0;
    let anyTraining = false, anySafetyNet = false, anyGovtJob = false;
    let totalAnnualIncome = 0;

    for (const m of allMembers) {
      const g = _dagNormalizeBn(m.gender || '');
      const abroad = m.livingAbroad === 'হ্যাঁ' || m.livingAbroad === 'হ্যা';
      if (g.includes('পুরুষ')) { maleCount++; if (abroad) abroadMale++; }
      else if (g.includes('হিজ') || g.includes('তৃতীয়') || g.includes('তৃতীয়')) { transCount++; if (abroad) abroadTrans++; }
      else { femaleCount++; if (abroad) abroadFemale++; }

      const age = computeAgeYears(m.dob || '', m.age ?? '');
      if (age !== null && age < 18) minorCount++;
      if (age !== null && age < 5) infantCount++;
      const isInfant0To4 = age !== null && age >= 0 && age <= 4;
      if (!isInfant0To4 && (m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা' || /ছাত্র|শিক্ষার্থী/.test(_dagNormalizeBn(`${m.education || ''} ${m.occupation || ''}`)))) {
        studentCount++;
      }
      if (m.disability === 'হ্যাঁ' || m.disability === 'হ্যা' || (age !== null && age >= 60)) {
        disabledOrElderlyCount++;
      }
      if (m.socialTraining === 'হ্যাঁ' || m.socialTraining === 'হ্যা' || _dagNormalizeBn(m.govCardType || '').includes('সমাজসেবা ভাতা কার্ড')) {
        anyTraining = true;
      }
      if (m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা' || Boolean(String(m.govCardType || '').trim())) {
        anySafetyNet = true;
      }
      if (m.govtJob === 'হ্যাঁ' || m.govtJob === 'হ্যা' || (!/বেসরকারি/i.test(_dagNormalizeBn(m.occupation || '')) && /(?:^|[^ে])সরকারি\s*চাক|mpo|এমপিও/i.test(_dagNormalizeBn(m.occupation || '')))) {
        anyGovtJob = true;
      }
      const inc = Number(_dagNormalizeDigits(String(m.annualIncome ?? '0')).replace(/[^0-9.]/g, '')) || 0;
      totalAnnualIncome += inc;
    }

    const totalMembers = allMembers.length;
    const abroadTotal = abroadMale + abroadFemale + abroadTrans;

    // Layer 2B: Step 6 Guardrails (Ownership + MFS bidirectional coupling)
    const appMarital = _dagNormalizeBn(s2.maritalStatus || '');
    const noSpouse = /বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(appMarital) || _dagNormalizeBn(s1.gender || '') === 'পুরুষ';
    let safeOwnership = s6In.ownership || 'নিজ';
    if (_dagNormalizeBn(safeOwnership) === 'স্বামী' && noSpouse) safeOwnership = 'নিজ';

    const s5MfsNorm = _dagNormalizeBn(s5In.mfsAccount || '');
    const isNegativeMfs = /^(না|প্রযোজ্য নয়|প্রযোজ্য নয়|নেই|নাই|কোনোটিই নয়|কোনটিই নয়)$/.test(s5MfsNorm);
    const derivedAccountType = isNegativeMfs ? 'ব্যাংক অ্যাকাউন্ট' : (s6In.accountType || 'ব্যাংক অ্যাকাউন্ট');

    // Layer 2C: Step 7 Nominee
    const nominee = selectBestNominee({ step1: s1, step2: s2, step7_nominee: model.step7_nominee, members: filteredDeps });

    // Layer 2D: Step 8 PMT Derived Projections (Strict one-way DAG!)
    const spouseMember = filteredDeps.find((m) => ['স্বামী', 'স্ত্রী'].includes(_dagNormalizeBn(m.relation || m.relationship || ''))) || null;
    const derivedHeadEdu = mapMemberEduToStep8Bucket(selfMember.education) || s8In.head_education || 'নিরক্ষর';
    const derivedSpouseEdu = noSpouse
      ? 'স্বামী নেই/ প্রযোজ্য নয়'
      : (mapMemberEduToStep8Bucket(spouseMember?.education || '') || s8In.spouse_education || 'নিরক্ষর');

    const derivedLocation = deriveResidenceLocation(s4, bdrisCheck?.inferredResidenceLocation || '');
    const derivedRemittance = abroadTotal > 0 ? 'হ্যাঁ' : (s8In.foreign_remittance || 'না');
    const derivedSafetyNet = anySafetyNet ? 'হ্যাঁ' : (s8In.safety_net || 'না');
    const derivedLabor = deriveLaborSectorFromMembers(allMembers);
    const fuelNorm = _dagNormalizeBn(s8In.cooking_fuel || '');
    const derivedLpg = fuelNorm.includes('এলপিজি')
      ? (s8In.lpg_usage && !/^[০0]\s*কেজি/.test(_dagNormalizeBn(s8In.lpg_usage)) ? s8In.lpg_usage : '১২ কেজি')
      : '০ কেজি';
    const validMobile = /^01[3-9]\d{8}$/.test(_dagNormalizeDigits(s2.mobile || '').replace(/[^0-9]/g, ''));
    const autoAssets = Array.from(new Set([
      ...(Array.isArray(s8In.assets_owned) ? s8In.assets_owned : []),
      ...(validMobile ? ['মোবাইল ফোন'] : [])
    ]));

    // Layer 3: Weighted 2,500 BDT Plan
    const moneyPlan = computeWeighted2500Plan({
      totalMembers,
      studentCount,
      hasStudents: studentCount > 0,
      hasDisabledOrElderly: disabledOrElderlyCount > 0,
      hasInfant: infantCount > 0,
      landOwnership: s8In.land_ownership || '',
      isAgriLabor: derivedLabor === 'কৃষি খাতে শ্রম'
    });

    return {
      bdrisCheck,
      religionInference: inferReligionFromNames({ ...s2, ...s1 }),
      allMembers,
      step5: {
        totalMembers,
        maleCount,
        femaleCount,
        transCount,
        abroadMale,
        abroadFemale,
        abroadTrans,
        abroadTotal,
        socialTraining: anyTraining ? 'হ্যাঁ' : 'না'
      },
      step6: {
        ownership: safeOwnership,
        accountType: derivedAccountType,
        mfsProvider: !isNegativeMfs ? s5In.mfsAccount : ''
      },
      step7_nominee: nominee,
      step8_eligibility: {
        residence_location: derivedLocation,
        household_members: totalMembers >= 10 ? '১০+' : _dagToBnDigits(totalMembers),
        children_count: minorCount >= 5 ? '৫+' : _dagToBnDigits(minorCount),
        head_education: derivedHeadEdu,
        spouse_education: derivedSpouseEdu,
        foreign_remittance: derivedRemittance,
        safety_net: derivedSafetyNet,
        labor_sector: derivedLabor,
        lpg_usage: derivedLpg,
        assets_owned: autoAssets
      },
      step10_money: moneyPlan,
      metrics: {
        totalMembers,
        minorCount,
        studentCount,
        infantCount,
        disabledOrElderlyCount,
        anyTraining,
        anySafetyNet,
        anyGovtJob,
        totalAnnualIncome
      }
    };
  }

  // --- 8. Pre-Submit Quality, Contradiction & Policy Disqualifier Gate ---
  function validateHouseholdGate(model = {}) {
    const blockers = [];
    const disqualifiers = [];
    const pmtWarnings = [];

    const s1 = model.step1 || {};
    const s2 = model.step2 || {};
    const s5 = model.step5 || {};
    const s6 = model.step6 || {};
    const s7 = model.step7_nominee || {};
    const s8 = model.step8_eligibility || {};
    const s10 = model.step10_money || {};
    const proj = deriveHouseholdProjections(model);

    // BLK-1: Step 5 count vs Step 9 members
    const s5Sum = Number(s5.maleCount || 0) + Number(s5.femaleCount || 0) + Number(s5.transCount || 0);
    if (s5Sum > 0 && s5Sum !== proj.metrics.totalMembers) {
      blockers.push({
        id: 'BLK-1',
        step: 5,
        text: `ধাপ ৫ মোট সদস্য (${_dagToBnDigits(s5Sum)}) ও সদস্য তালিকা (${_dagToBnDigits(proj.metrics.totalMembers)} জন) মিলছে না!`
      });
    }

    // BLK-2: Abroad subset check
    if (Number(s5.abroadMale || 0) > Number(s5.maleCount || 0) ||
        Number(s5.abroadFemale || 0) > Number(s5.femaleCount || 0) ||
        Number(s5.abroadTrans || 0) > Number(s5.transCount || 0)) {
      blockers.push({ id: 'BLK-2', step: 5, text: 'বিদেশে বসবাসরত সদস্য সংখ্যা মোট সদস্য সংখ্যার চেয়ে বেশি হতে পারে না!' });
    }

    // BLK-4: Exact 2500 BDT sum
    if (s10 && Object.keys(s10).length > 0) {
      const mSum = ['food', 'health', 'education', 'income', 'housing', 'clothing', 'debt', 'savings', 'other']
        .reduce((acc, k) => acc + (Number(s10[k] || 0) || 0), 0);
      if (mSum > 0 && mSum !== 2500) {
        blockers.push({ id: 'BLK-4', step: 10, text: `অর্থ ব্যবহারের যোগফল ৳${_dagToBnDigits(mSum)} (অবশ্যই ঠিক ৳২,৫০০ হতে হবে)` });
      }
    }

    // BLK-5: Self-nomination guard
    const appDoc = _dagNormalizeDigits(s1.docNumber || '').replace(/[^0-9]/g, '');
    const nomDoc = _dagNormalizeDigits(s7.docNumber || '').replace(/[^0-9]/g, '');
    if (appDoc && nomDoc && appDoc === nomDoc) {
      blockers.push({ id: 'BLK-5', step: 7, text: 'মূল আবেদনকারী নিজেই নিজের নমিনী হতে পারবেন না!' });
    }

    // BLK-6: Member safetyNet <-> govCardType consistency + BDRIS DOB check
    for (let i = 0; i < proj.allMembers.length; i++) {
      const m = proj.allMembers[i];
      const isYes = m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা';
      const hasCard = Boolean(String(m.govCardType || '').trim());
      if (isYes && !hasCard) {
        blockers.push({ id: 'BLK-6', step: 9, text: `সদস্য "${m.nameBn || (i + 1)}" সামাজিক নিরাপত্তার আওতাভুক্ত, কিন্তু সরকারি কার্ডের ধরণ খালি!` });
      } else if (!isYes && hasCard) {
        pmtWarnings.push({ id: 'BLK-6W', step: 9, text: `সদস্য "${m.nameBn || (i + 1)}"-এর সরকারি কার্ড ("${m.govCardType}") আছে কিন্তু নিরাপত্তা কর্মসূচি "না" দেওয়া!` });
      }
      if (m.docType === 'birth_certificate' && m.docNum) {
        const chk = validateBdrisAgainstDob(m.docNum, m.dob || '');
        if (!chk.valid) {
          blockers.push({ id: 'BLK-7', step: i === 0 ? 1 : 9, text: `সদস্য "${m.nameBn || (i + 1)}": ${chk.reason}` });
        } else if (chk.warning || chk.yearMatchesDob === false || chk.mmddMismatch) {
          pmtWarnings.push({ id: 'BLK-7W', step: i === 0 ? 1 : 9, text: `সদস্য "${m.nameBn || (i + 1)}": ${chk.reason}` });
        }
      }
    }
    if (s7.docType === 'birth_certificate' && nomDoc) {
      const nomChk = validateBdrisAgainstDob(nomDoc, s7.dob || '');
      if (!nomChk.valid) {
        blockers.push({ id: 'BLK-7N', step: 7, text: `নমিনী "${s7.nameBn || ''}": ${nomChk.reason}`.trim() });
      } else if (nomChk.warning || nomChk.yearMatchesDob === false) {
        pmtWarnings.push({ id: 'BLK-7NW', step: 7, text: `নমিনী "${s7.nameBn || ''}": ${nomChk.reason}`.trim() });
      }
    }

    // Data Consistency & Anti-Rejection Rules (Zero card-eligibility/PMT rejection scoring)
    const appGenderNorm = _dagNormalizeBn(s1.gender || '');
    if (appGenderNorm && !appGenderNorm.includes('নারী')) {
      blockers.push({
        id: 'SUP-GENDER-FEMALE',
        step: 1,
        text: 'মূল আবেদনকারী অবশ্যই নারী হতে হবে — পুরুষ আবেদনকারী হলে সুপারভাইজার/পোর্টাল রিজেক্ট করবে!'
      });
    }

    const householdRelNorm = _dagNormalizeBn(s2.religion || '');
    for (let i = 0; i < proj.allMembers.length; i++) {
      const m = proj.allMembers[i];
      const mAge = computeAgeYears(m.dob || '', m.age ?? '');
      const mRelNorm = _dagNormalizeBn(m.relation || m.relationship || '');
      const mMaritalNorm = _dagNormalizeBn(m.maritalStatus || '');
      const mReligionNorm = _dagNormalizeBn(m.religion || '');
      const mOccNorm = _dagNormalizeBn(m.occupation || '');
      const mStuYes = m.isStudent === 'হ্যাঁ' || m.isStudent === 'হ্যা';

      if (i > 0 && householdRelNorm && mReligionNorm && mReligionNorm !== householdRelNorm) {
        blockers.push({
          id: 'SUP-RELIGION-LOCK',
          step: 9,
          text: `সদস্য "${m.nameBn || (i + 1)}"-এর ধর্ম (${m.religion}) পরিবারের প্রধানের ধর্ম (${s2.religion})-এর সাথে মিলছে না!`
        });
      }
      if (mRelNorm === 'ছেলের বউ' && mMaritalNorm === 'অবিবাহিত') {
        blockers.push({
          id: 'SUP-DAUGHTER-IN-LAW',
          step: 9,
          text: `ছেলের বউ "${m.nameBn || (i + 1)}" কখনো "অবিবাহিত" হতে পারেন না — অবশ্যই বিবাহিত বা তালাকপ্রাপ্তা/বিধবা হবে!`
        });
      }
      if (mAge !== null && mAge < 18 && mMaritalNorm.includes('বিবাহিত') && !mMaritalNorm.includes('অবিবাহিত')) {
        pmtWarnings.push({
          id: 'SUP-CHILD-MARRIAGE',
          step: i === 0 ? 2 : 9,
          text: `সদস্য "${m.nameBn || (i + 1)}"-এর বয়স ${_dagToBnDigits(mAge)} বছর (<১৮) কিন্তু বৈবাহিক অবস্থা "বিবাহিত" — বাল্যবিবাহ সত্যি হলে যাচাই করে টিক দিন, নতুবা "অবিবাহিত" করুন।`
        });
      }
      if ((m.govtJob === 'হ্যাঁ' || m.govtJob === 'হ্যা') && /বেসরকারি|দিনমজুর|শ্রম|ব্যবসা|গৃহিণী|ছাত্র|কৃষি|প্রযোজ্য/.test(mOccNorm)) {
        blockers.push({
          id: 'SUP-GOVT-JOB-GUARD',
          step: 9,
          text: `সদস্য "${m.nameBn || (i + 1)}"-এর পেশা "${m.occupation}" (সরকারি চাকরি নয়), কিন্তু সরকারি চাকরিজীবী "হ্যাঁ" দেওয়া আছে!`
        });
      }
      if (mStuYes && ((mAge !== null && (mAge <= 4 || mAge > 34)) || isIlliterateEducation(m.education || ''))) {
        blockers.push({
          id: 'SUP-STUDENT-CHILD',
          step: 9,
          text: `সদস্য "${m.nameBn || (i + 1)}" পড়াশোনা করেন না বা বয়সসীমার (৩–৩৪) বাইরে — "বর্তমান শিক্ষার্থী" অবশ্যই "না" হবে!`
        });
      }
    }

    // Physical & Logical Data Consistency Checks (Anti-Rejection)
    const assets = Array.isArray(s8.assets_owned) ? s8.assets_owned.map(_dagNormalizeBn) : [];
    const fuelNorm = _dagNormalizeBn(s8.cooking_fuel || '');
    const lpgDigits = _dagNormalizeDigits(s8.lpg_usage || '').replace(/[^0-9]/g, '');
    if (fuelNorm.includes('এলপিজি') && (!lpgDigits || Number(lpgDigits) === 0)) {
      pmtWarnings.push({ id: 'PMT-1', step: 8, text: 'রান্নার জ্বালানি "এলপিজি গ্যাস" কিন্তু এলপিজি পরিমাণ ০ কেজি দেওয়া!' });
    }
    const roofNorm = _dagNormalizeBn(s8.roof_material || '');
    const wallNorm = _dagNormalizeBn(s8.wall_material || '');
    if (roofNorm.includes('পাকা') && (wallNorm.includes('মাটি') || wallNorm.includes('বাঁশ'))) {
      pmtWarnings.push({ id: 'PMT-2', step: 8, text: 'পাকা/ছাদের ঘরের দেয়াল মাটি/বাঁশ হতে পারে না — ছাদ বা দেয়াল যাচাই করুন' });
    }
    const elecNorm = _dagNormalizeBn(s8.electricity_source || '');
    if (elecNorm.includes('বিদ্যুৎ নেই') && assets.some((a) => /বৈদ্যুতিক পাখা|টেলিভিশন|রেফ্রিজারেটর|হিটার|কম্পিউটার/.test(a))) {
      pmtWarnings.push({ id: 'PMT-3', step: 8, text: 'বিদ্যুৎ নেই অথচ ফ্যান/টিভি/ফ্রিজ টিক দেওয়া আছে!' });
    }
    const waterNorm = _dagNormalizeBn(s8.water_source || '');
    if (assets.includes(_dagNormalizeBn('টিউবওয়েল')) && waterNorm.includes('পুকুর')) {
      pmtWarnings.push({ id: 'PMT-4', step: 8, text: 'নিজস্ব টিউবওয়েল আছে অথচ খাবার পানির উৎস পুকুর/নদী দেওয়া!' });
    }
    const abrSum = Number(s5.abroadMale || 0) + Number(s5.abroadFemale || 0) + Number(s5.abroadTrans || 0);
    if (abrSum > 0 && _dagNormalizeBn(s8.foreign_remittance || '') === 'না') {
      pmtWarnings.push({ id: 'PMT-5', step: 8, text: `বিদেশে ${_dagToBnDigits(abrSum)} জন সদস্য আছেন অথচ রেমিট্যান্স "না" দেওয়া!` });
    }
    if (s7.dob && !s7.isAdult) {
      const nAge = computeAgeYears(s7.dob, '');
      if (nAge !== null && nAge < 18) {
        pmtWarnings.push({ id: 'PMT-9', step: 7, text: `নমিনীর বয়স ${_dagToBnDigits(nAge)} বছর (<১৮) — প্রাপ্তবয়স্ক নমিনী দেওয়া উত্তম` });
      }
    }
    const appGender = _dagNormalizeBn(s1.gender || '');
    const appMarital = _dagNormalizeBn(s2.maritalStatus || '');
    if (_dagNormalizeBn(s6.ownership || '') === 'স্বামী' && (/বিধবা|অবিবাহিত|তালাক|পরিত্যক্ত/.test(appMarital) || appGender === 'পুরুষ')) {
      pmtWarnings.push({ id: 'PMT-10', step: 6, text: `বৈবাহিক অবস্থা "${s2.maritalStatus}" / লিঙ্গ "${s1.gender}"-এর সাথে অ্যাকাউন্ট মালিকানা "স্বামী" অসামঞ্জস্যপূর্ণ` });
    }
    const relInf = proj.religionInference;
    if (relInf.confidence === 'high' && relInf.religion !== 'ইসলাম' && _dagNormalizeBn(s2.religion || '') === 'ইসলাম') {
      pmtWarnings.push({ id: 'PMT-11', step: 2, text: `নাম অনুযায়ী ধর্ম "${relInf.religion}" হতে পারে, কিন্তু "ইসলাম" নির্বাচিত আছে — যাচাই করুন` });
    }

    return {
      ok: blockers.length === 0,
      blockers,
      disqualifiers,
      pmtWarnings,
      projections: proj
    };
  }

  const api = {
    VERSION: '2.0.0',
    normalizeDigits: _dagNormalizeDigits,
    toBnDigits: _dagToBnDigits,
    normalizeBn: _dagNormalizeBn,
    stripPersonNameForMatch: _dagStripPersonNameForMatch,
    isSamePersonName: _dagIsSamePersonName,
    parseDobParts: _dagParseDobParts,
    computeAgeYears,
    validateBdrisAgainstDob,
    inferReligionFromNames,
    expandOptionAliases,
    inferKinshipRelationGraph,
    selectBestNominee,
    computeWeighted2500Plan,
    isIlliterateEducation,
    deriveLiteracyFromEducation,
    mapMemberEduToStep8Bucket,
    mapStep8BucketToMemberEdu,
    applyMemberDomainRules,
    deriveResidenceLocation,
    deriveLaborSectorFromMembers,
    deriveHouseholdProjections,
    validateHouseholdGate
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.FC_HOUSEHOLD_DAG = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
