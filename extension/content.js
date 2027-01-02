// Content Script injected into https://fc.bhata.gov.bd/*
// Supports both Single-Device (WebRTC Live Camera + Gallery Scanner) & Cross-Device (WebSocket + Cloud Room Bridge)
(function () {
  console.log('[FamilyCard Assistant v2.0.0] Content Script Loaded.');

  function safeJsonParse(raw, fallback) {
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed !== null && parsed !== undefined ? parsed : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  const GENDER_ALIAS_MAP = {
    'তৃতীয় লিঙ্গ': 'হিজড়া', 'তৃতীয় লিঙ্গ': 'হিজড়া', 'হিজড়া': 'হিজড়া', 'হিজড়া': 'হিজড়া',
    'third gender': 'হিজড়া', 'hijra': 'হিজড়া', 'other': 'হিজড়া',
    'পুরুষ': 'পুরুষ', 'male': 'পুরুষ', 'm': 'পুরুষ', 'man': 'পুরুষ', 'ছেলে': 'পুরুষ',
    'নারী': 'নারী', 'মহিলা': 'নারী', 'female': 'নারী', 'f': 'নারী', 'woman': 'নারী', 'মেয়ে': 'নারী', 'মেয়ে': 'নারী'
  };

  function normalizeGenderValue(g) {
    if (!g) return '';
    const s = String(g).trim();
    const ng = normalizeBn(s);
    if (GENDER_ALIAS_MAP[ng]) return GENDER_ALIAS_MAP[ng];
    if (GENDER_ALIAS_MAP[s]) return GENDER_ALIAS_MAP[s];
    const low = s.toLowerCase();
    if (GENDER_ALIAS_MAP[low]) return GENDER_ALIAS_MAP[low];
    if (/নারী|মহিলা|female/i.test(s)) return 'নারী';
    if (/পুরুষ|male/i.test(s)) return 'পুরুষ';
    if (/হিজ|তৃতীয়|তৃতীয়|third|hijra/i.test(s)) return 'হিজড়া';
    return ng;
  }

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
    let out = '', i = 0, lastConsStartIdx = 0, lastWasVowel = true;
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
        const nc = bare[i] || '';
        if ((!kars[nc] && nc !== '্' && nc !== 'ং' && nc !== 'ঃ' && i < bare.length && cons[nc])
            || (i === bare.length && finalAJukto.has(s5))) {
          out += 'A';
          lastWasVowel = true;
        } else {
          lastWasVowel = Boolean(kars[nc]);
        }
        continue;
      }
      const s3 = bare.slice(i, i + 3);
      if (s3 === 'ক্ষ') {
        out += i === 0 ? 'KH' : 'KSH';
        i += 3;
        const nc = bare[i] || '';
        if (!kars[nc] && nc !== '্' && nc !== 'ং' && nc !== 'ঃ' && i < bare.length && cons[nc]) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = Boolean(kars[nc]); }
        continue;
      }
      if (s3 === 'জ্ঞ') {
        out += 'GY';
        i += 3;
        const nc = bare[i] || '';
        if (!kars[nc] && nc !== '্' && nc !== 'ং' && nc !== 'ঃ' && i < bare.length && cons[nc]) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = Boolean(kars[nc]); }
        continue;
      }
      if (jukto3[s3]) {
        out += jukto3[s3];
        i += 3;
        const nc = bare[i] || '';
        if ((!kars[nc] && nc !== '্' && nc !== 'ং' && nc !== 'ঃ' && i < bare.length && cons[nc])
            || (i === bare.length && finalAJukto.has(s3))) {
          out += 'A';
          lastWasVowel = true;
        } else {
          lastWasVowel = Boolean(kars[nc]);
        }
        continue;
      }
      if (indVowels[ch]) { out += indVowels[ch]; lastWasVowel = true; i++; continue; }
      if (kars[ch]) { out += kars[ch]; lastWasVowel = true; i++; continue; }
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
        if (ch === 'র' && bare[i + 1] === '্' && cons[bare[i + 2]]) {
          out += 'R' + cons[bare[i + 2]];
          i += 3;
          const afterC = bare[i] || '';
          if (!kars[afterC] && afterC !== '্' && afterC !== 'ং' && afterC !== 'ঃ' && i < bare.length && cons[afterC]) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = false; }
          continue;
        }
        lastConsStartIdx = i;
        out += (ch === 'য' && i > 0) ? 'J' : cons[ch];
        const nc = bare[i + 1] || '';
        if (!kars[nc] && nc !== '্' && nc !== 'ং' && nc !== 'ঃ' && ch !== 'ৎ') {
          const afterN = bare[i + 2] || '';
          const addA =
            i + 1 < bare.length &&
            (cons[nc] || (!indVowels[nc] && i + 2 < bare.length)) &&
            !(nc === 'ম' && !afterN && bare[i] !== 'ত' && out.length > 2) &&
            !(lastWasVowel === false && i > 1 && !kars[bare[i - 1]]);
          if (addA) { out += 'A'; lastWasVowel = true; } else { lastWasVowel = false; }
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

  // 1. If Bengali starts with মোছাঃ / মোছা: / মোছা. / মোছা
  if (/^(?:মোছাঃ|মোছা:|মোছা\.|মোছা\s+)/.test(bn)) {
    if (mstPrefixRe.test(res)) {
      res = res.replace(mstPrefixRe, 'MST. ');
    } else {
      res = 'MST. ' + res;
    }
  }
  // 2. Else if Bengali starts with মোঃ / মো: / মো. / মো
  else if (/^(?:মোঃ|মো:|মো\.|মো\s+)/.test(bn)) {
    if (mdPrefixRe.test(res)) {
      res = res.replace(mdPrefixRe, 'MD. ');
    } else {
      res = 'MD. ' + res;
    }
  }
  // 3. Else if Bengali starts with মোসাঃ / মোসা: / মোসা. / মোসা
  else if (/^(?:মোসাঃ|মোসা:|মোসা\.|মোসা\s+)/.test(bn)) {
    if (mosaPrefixRe.test(res)) {
      res = res.replace(mosaPrefixRe, 'MOSA. ');
    } else if (!/^MST\.(?:\s*|(?=[A-Z]))/i.test(res)) {
      res = 'MOSA. ' + res;
    }
  }
  // 4. Standalone abbreviated English prefixes without Bengali match
  else if (/^(?:MOST\s+|(?:MOST|MST)\.(?:\s*|(?=[A-Z])))/i.test(res)) {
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
    if (!hasBengaliScript(cleaned)) return (typeof normalizeDigits === 'function' ? normalizeDigits(cleaned) : cleaned).toUpperCase().replace(/\s+/g, ' ').trim();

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
    let out = '', i = 0, afterConsonant = false;
    while (i < s.length) {
      let matched = false;
      if (afterConsonant) {
        for (const [pat, matra] of matras) {
          if (s.startsWith(pat, i)) { out += matra; i += pat.length; afterConsonant = false; matched = true; break; }
        }
        if (matched) continue;
      } else {
        for (const [pat, v] of initVowels) {
          if (s.startsWith(pat, i)) { out += v; i += pat.length; afterConsonant = false; matched = true; break; }
        }
        if (matched) continue;
      }
      for (const [pat, c] of consRules) {
        if (s.startsWith(pat, i)) {
          out += (c === 'ং' && !afterConsonant && i === 0) ? 'নগ' : c;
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

  const FC_FIELD_SPECS = {
    docNid: {
      keys: ['আবেদনকারীর জাতীয় পরিচয়পত্র নম্বর', 'জাতীয় পরিচিতি নম্বর (এনআইডি)', 'জাতীয় পরিচিতি নম্বর (এনআইডি)', 'জাতীয় পরিচিতি নম্বর', 'জাতীয় পরিচিতি নম্বর', 'জাতীয় পরিচয়পত্র নম্বর', 'জাতীয় পরিচয়পত্র নম্বর', 'পরিচিতি নম্বর (এনআইডি)', 'এনআইডি নম্বর', 'পরিচিতি নম্বর', 'nid number', 'national id'],
      exclude: ['পিতা', 'মাতা', 'স্বামী', 'স্ত্রী', 'নমিনী', 'নমিনি', 'জন্ম নিবন্ধন', 'রেফারেন্স', 'ক্রমিক', 'father', 'mother', 'spouse', 'nominee', 'reference', 'serial']
    },
    docBrc: {
      keys: ['আবেদনকারীর জন্ম নিবন্ধন নম্বর', 'জন্ম নিবন্ধন নম্বর', 'জন্ম নিবন্ধন নং', 'নিবন্ধন নম্বর', 'জন্ম নিবন্ধন', 'birth registration number', 'birth reg'],
      exclude: ['পিতা', 'মাতা', 'স্বামী', 'স্ত্রী', 'নমিনী', 'নমিনি', 'তারিখ', 'এনআইডি', 'রেফারেন্স', 'ক্রমিক', 'father', 'mother', 'spouse', 'nominee', 'date', 'reference', 'serial']
    },
    nameBn: {
      keys: ['আবেদনকারীর নাম (বাংলা)', 'আবেদনকারীর নাম বাংলায়', 'আবেদনকারীর নাম বাংলায়', 'সম্পূর্ণ নাম (বাংলা)', 'পূর্ণ নাম (বাংলা)', 'নাম বাংলায়', 'নাম বাংলায়', 'নাম (বাংলা)'],
      exclude: ['পিতা', 'মাতা', 'স্বামী', 'স্ত্রী', 'নমিনী', 'নমিনি', 'ইংরেজি', 'english', 'father', 'mother', 'spouse', 'nominee']
    },
    nameEn: {
      keys: ['আবেদনকারীর নাম (ইংরেজি)', 'আবেদনকারীর নাম ইংরেজিতে', 'সম্পূর্ণ নাম (ইংরেজি)', 'পূর্ণ নাম (ইংরেজি)', 'নাম ইংরেজিতে', 'নাম (ইংরেজি)'],
      exclude: ['পিতা', 'মাতা', 'স্বামী', 'স্ত্রী', 'নমিনী', 'নমিনি', 'বাংলা', 'bangla', 'father', 'mother', 'spouse', 'nominee']
    },
    fatherBn: {
      keys: ['পিতার নাম (বাংলা)', 'পিতার নাম বাংলায়', 'পিতার নাম বাংলায়', 'পিতার নাম(বাংলা)', 'পিতা (বাংলা)', 'পিতার বাংলা নাম', 'পিতার নাম', 'father name bangla', "father's name (bangla)"],
      exclude: ['ইংরেজি', 'english', 'এনআইডি', 'nid', 'পরিচিতি', 'নিবন্ধন', 'বয়স', 'বয়স', 'পেশা', 'আয়', 'আয়', 'মোবাইল', 'মাতা', 'mother', 'স্বামী', 'স্ত্রী', 'spouse']
    },
    fatherEn: {
      keys: ['পিতার নাম (ইংরেজি)', 'পিতার নাম ইংরেজিতে', 'পিতার নাম(ইংরেজি)', 'পিতা (ইংরেজি)', 'পিতার ইংরেজি নাম', "father's name (english)", 'father name english', 'father name'],
      exclude: ['বাংলা', 'bangla', 'এনআইডি', 'nid', 'পরিচিতি', 'নিবন্ধন', 'বয়স', 'বয়স', 'মাতা', 'mother']
    },
    motherBn: {
      keys: ['মাতার নাম (বাংলা)', 'মাতার নাম বাংলায়', 'মাতার নাম বাংলায়', 'মাতার নাম(বাংলা)', 'মাতা (বাংলা)', 'মাতার বাংলা নাম', 'মাতার নাম', 'mother name bangla', "mother's name (bangla)"],
      exclude: ['ইংরেজি', 'english', 'এনআইডি', 'nid', 'পরিচিতি', 'নিবন্ধন', 'বয়স', 'বয়স', 'পেশা', 'আয়', 'আয়', 'মোবাইল', 'পিতা', 'father', 'স্বামী', 'স্ত্রী', 'spouse']
    },
    motherEn: {
      keys: ['মাতার নাম (ইংরেজি)', 'মাতার নাম ইংরেজিতে', 'মাতার নাম(ইংরেজি)', 'মাতা (ইংরেজি)', 'মাতার ইংরেজি নাম', "mother's name (english)", 'mother name english', 'mother name'],
      exclude: ['বাংলা', 'bangla', 'এনআইডি', 'nid', 'পরিচিতি', 'নিবন্ধন', 'বয়স', 'বয়স', 'পিতা', 'father']
    },
    spouseBn: {
      keys: ['স্বামীর নাম (বাংলা)', 'স্ত্রীর নাম (বাংলা)', 'স্বামী/স্ত্রীর নাম (বাংলা)', 'স্বামী বা স্ত্রীর নাম (বাংলা)', 'স্বামীর নাম', 'স্ত্রীর নাম', 'স্বামী/স্ত্রীর নাম'],
      exclude: ['ইংরেজি', 'english', 'এনআইডি', 'nid', 'পরিচিতি']
    },
    spouseEn: {
      keys: ['স্বামীর নাম (ইংরেজি)', 'স্ত্রীর নাম (ইংরেজি)', 'স্বামী/স্ত্রীর নাম (ইংরেজি)', 'স্বামী বা স্ত্রীর নাম (ইংরেজি)'],
      exclude: ['বাংলা', 'bangla', 'এনআইডি', 'nid', 'পরিচিতি']
    },
    dob: {
      keys: ['জন্ম তারিখ', 'জন্মতারিখ', 'date of birth'],
      exclude: ['নিবন্ধন', 'প্রদান', 'registration', 'issue']
    },
    mobile: {
      keys: ['মোবাইল নম্বর', 'মোবাইল নং', 'মোবাইল', 'mobile number', 'mobile'],
      exclude: ['জরুরি', 'বিকল্প', 'নমিনী', 'নমিনি', 'পিতা', 'মাতা']
    }
  };

  const FC_ERROR_LOGS_KEY = 'fc_error_logs';
  const CARDS_API_BASE = 'https://familycard-10n.pages.dev/api/v2/cards';
  const HOUSES_API_BASE = 'https://familycard-10n.pages.dev/api/v2/houses';
  const EDGE_ERROR_LOGS_API = 'https://familycard-10n.pages.dev/api/v2/error-logs';
  const __fcExtRecentDedup = new Map();

  function getLocalErrorLogs() {
    const list = safeJsonParse(localStorage.getItem(FC_ERROR_LOGS_KEY), []);
    return Array.isArray(list) ? list : [];
  }

  function clearLocalErrorLogs() {
    try {
      if (typeof localStorage !== 'undefined') {
        if (typeof localStorage.removeItem === 'function') localStorage.removeItem(FC_ERROR_LOGS_KEY);
        else if (typeof localStorage.setItem === 'function') localStorage.setItem(FC_ERROR_LOGS_KEY, '[]');
      }
    } catch (_) {}
    if (typeof renderExtLogList === 'function') {
      try { renderExtLogList(); } catch (_) {}
    }
  }

  function scrubTelemetrySecrets(str) {
    return String(str || '')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GEMINI_KEY]')
      .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]')
      .replace(/Bearer\s+[0-9A-Za-z._-]{16,}/gi, 'Bearer [REDACTED]')
      .replace(/(api[_-]?key|token|secret)\s*[:=]\s*[^\s,;}"']+/gi, '$1=[REDACTED]');
  }

  async function fcLogTelemetry(level = 'error', stage = 'general', message = '', detail = '', extra = {}) {
    try {
      const msgStr = scrubTelemetrySecrets(message || 'Unknown error').slice(0, 800);
      const stageStr = String(stage || 'general').slice(0, 80);
      const sig = `${level}|${stageStr}|${msgStr.slice(0, 140)}`;
      const nowMs = Date.now();
      const prevTs = __fcExtRecentDedup.get(sig) || 0;
      if (nowMs - prevTs < 2500) return null;
      __fcExtRecentDedup.set(sig, nowMs);
      if (__fcExtRecentDedup.size > 40) {
        __fcExtRecentDedup.delete(__fcExtRecentDedup.keys().next().value);
      }
      const fid = (typeof scrapeFamilyId === 'function' ? scrapeFamilyId() : '') || extra.familyId || '';
      const entry = {
        id: `extlog_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        source: 'extension-content',
        level: String(level || 'error').slice(0, 20),
        stage: stageStr,
        message: msgStr,
        detail: scrubTelemetrySecrets(detail || '').slice(0, 1200),
        model: String(extra.model || '').slice(0, 80),
        familyId: String(fid || '').slice(0, 40),
        ts: nowMs,
        createdAt: new Date(nowMs).toISOString(),
        synced: false
      };
      const cur = getLocalErrorLogs();
      cur.unshift(entry);
      if (cur.length > 50) cur.length = 50;
      try { localStorage.setItem(FC_ERROR_LOGS_KEY, JSON.stringify(cur)); } catch (_) {}
      if (typeof renderExtLogList === 'function') {
        try { renderExtLogList(); } catch (_) {}
      }
      // /api/error-logs is admin-only on Worker; keep extension error logs local-only to avoid 403 noise
      return entry;
    } catch (_) {
      return null;
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__fcExtTelemetryListenersBound) {
    window.__fcExtTelemetryListenersBound = true;
    window.addEventListener('error', (ev) => {
      const stack = (ev?.error && ev.error.stack) ? ` | ${String(ev.error.stack).slice(0, 700)}` : '';
      fcLogTelemetry('error', 'window.onerror', ev?.message || 'Script error', `${ev?.filename || ''}:${ev?.lineno || ''}:${ev?.colno || ''}${stack}`);
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const reason = ev?.reason;
      const stack = (reason && typeof reason === 'object' && reason.stack) ? String(reason.stack).slice(0, 700) : '';
      fcLogTelemetry('error', 'unhandledrejection', (reason && reason.message) || String(reason || 'Promise rejection'), stack);
    });
  }

  function normalizeMobileNumber(mob) {
    if (!mob) return '';
    let clean = normalizeDigits(mob).replace(/[^0-9]/g, '');
    if (clean.startsWith('8801') && clean.length === 13) clean = clean.slice(2);
    if (clean.startsWith('008801') && clean.length === 15) clean = clean.slice(4);
    if (clean.length === 10 && clean.startsWith('1')) clean = '0' + clean;
    return clean;
  }

  function normalizeApplicantPayload(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = { ...raw };
    const cleanDigits = (v) => normalizeDigits(v || '').replace(/[^0-9]/g, '');
    const fatherNid = cleanDigits(out.father_nid);
    const motherNid = cleanDigits(out.mother_nid);
    if (out.dob) out.dob = standardizeDate(out.dob);
    const birthYear = (String(out.dob || '').match(/\b(19\d{2}|20\d{2})\b/) || [])[1] || '';
    const dobDigits = cleanDigits(out.dob);
    const regDigits = cleanDigits(out.registration_date);
    const excludeSet = new Set([fatherNid, motherNid, dobDigits, regDigits].filter(Boolean));
    const rawNidAll = cleanDigits(out.nid_number);
    const rawBrc = cleanDigits(out.birth_reg_no || out.brc_number);
    const rawDoc = cleanDigits(out.doc_number);
    const rawNid = rawNidAll && !excludeSet.has(rawNidAll) ? rawNidAll : '';

    if (out.gender) out.gender = normalizeGenderValue(out.gender);
    if (out.mobile_number) out.mobile_number = normalizeMobileNumber(out.mobile_number);

    ['name_bn', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn'].forEach((k) => {
      if (out[k] && typeof out[k] === 'string') out[k] = normalizeBn(out[k]);
    });
    const bnDigitMap = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    for (const [bnK, enK] of [
      ['name_bn', 'name_en'],
      ['father_name_bn', 'father_name_en'],
      ['mother_name_bn', 'mother_name_en'],
      ['spouse_name_bn', 'spouse_name_en']
    ]) {
      let bnV = String(out[bnK] || '').trim();
      let enV = normalizeDigits(String(out[enK] || '').trim());
      if (enV !== String(out[enK] || '').trim()) out[enK] = enV;
      if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV) && enV && hasBengaliScript(enV)) {
        out[bnK] = normalizeBn(enV);
        out[enK] = bnV.toUpperCase();
        bnV = out[bnK];
        enV = out[enK];
      } else {
        if (!bnV && hasBengaliScript(enV)) {
          out[bnK] = normalizeBn(enV);
          out[enK] = '';
          bnV = out[bnK];
          enV = '';
        }
        if (bnV && !hasBengaliScript(bnV) && /[A-Za-z]/.test(bnV)) {
          if (!enV || hasBengaliScript(enV)) out[enK] = bnV.toUpperCase();
          out[bnK] = '';
          bnV = '';
        }
        if (enV && hasBengaliScript(enV)) {
          if (!bnV) out[bnK] = normalizeBn(enV);
          out[enK] = '';
        }
      }
      if (out[bnK] && hasBengaliScript(out[bnK])) {
        out[bnK] = String(out[bnK]).replace(/[0-9]/g, d => bnDigitMap[Number(d)]);
      }
      if (out[enK]) out[enK] = normalizeEnglishHonorificPrefix(normalizeDigits(out[enK]), out[bnK]);
    }

    // Prevent married women's "স্বামী:" from polluting Father's name
    const spBnN = stripPersonPrefixes(out.spouse_name_bn || '');
    const ftBnN = stripPersonPrefixes(out.father_name_bn || '');
    const spEnN = stripPersonPrefixes(out.spouse_name_en || '');
    const ftEnN = stripPersonPrefixes(out.father_name_en || '');
    if ((spBnN && ftBnN && spBnN === ftBnN) || (spEnN && ftEnN && spEnN === ftEnN)) {
      out.father_name_bn = '';
      out.father_name_en = '';
    }

    for (const [bnK, enK] of [
      ['name_bn', 'name_en'],
      ['father_name_bn', 'father_name_en'],
      ['mother_name_bn', 'mother_name_en'],
      ['spouse_name_bn', 'spouse_name_en']
    ]) {
      const bnV = String(out[bnK] || '').trim();
      const enV = String(out[enK] || '').trim();
      if (bnV && (!enV || hasBengaliScript(enV))) {
        const tr = transliterateBnToEn(bnV);
        if (tr && !hasBengaliScript(tr)) {
          out[enK] = tr;
          out.auto_transliterated_en = true;
        }
      } else if (enV && (!bnV || !hasBengaliScript(bnV))) {
        const trBn = transliterateEnToBn(enV);
        if (trBn && hasBengaliScript(trBn)) {
          out[bnK] = trBn;
          out.auto_transliterated_bn = true;
        }
      }
    }
    for (const [bnK, enK] of [
      ['name_bn', 'name_en'],
      ['father_name_bn', 'father_name_en'],
      ['mother_name_bn', 'mother_name_en'],
      ['spouse_name_bn', 'spouse_name_en']
    ]) {
      if (out[enK]) out[enK] = normalizeEnglishHonorificPrefix(out[enK], out[bnK]);
    }

    const isUnknownDoc = out.doc_type === 'unknown' || (!rawNid && !rawBrc && !rawDoc && !out.name_bn && !out.name_en);
    const isBrc = !isUnknownDoc && (out.doc_type === 'birth_certificate' || (!rawNid && rawBrc.length === 17));
    out.doc_type = isUnknownDoc ? 'unknown' : (isBrc ? 'birth_certificate' : 'nid');
    const pickNums = (cands, lens) => {
      const list = cands.map(cleanDigits).filter(Boolean).filter(x => !excludeSet.has(x));
      for (const l of lens) {
        const exact = list.filter(x => x.length === l);
        if (exact.length) {
          if (l === 17 && birthYear) {
            const byYr = exact.find(x => x.startsWith(birthYear));
            if (byYr) return byYr;
          }
          return exact[0];
        }
      }
      return list[0] || '';
    };
    if (isUnknownDoc) {
      out.nid_number = '';
      out.birth_reg_no = '';
      out.doc_number = '';
    } else if (isBrc) {
      const brcVal = pickNums([rawBrc, rawDoc, rawNid], [17]);
      out.birth_reg_no = brcVal;
      out.doc_number = brcVal;
      out.nid_number = '';
    } else {
      let nidVal = pickNums([rawNid, rawDoc, rawBrc], [10, 17, 13]);
      if (nidVal.length === 13 && birthYear) nidVal = birthYear + nidVal;
      out.nid_number = nidVal;
      out.doc_number = nidVal;
      out.birth_reg_no = '';
    }

    const parsedAge = typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(out.dob || '') : null;
    if (!out.marital_status) {
      out.marital_status = out.marital_status_suggestion || ((parsedAge !== null && parsedAge < 18) ? 'অবিবাহিত' : 'বিবাহিত');
    }
    if (!out.religion) {
      out.religion = (typeof window !== 'undefined' && window.FC_HOUSEHOLD_DAG)
        ? window.FC_HOUSEHOLD_DAG.inferReligionFromNames(out).religion
        : 'ইসলাম';
    }
    if (out.family_id) out.family_id = normalizeDigits(out.family_id).replace(/[^0-9]/g, '');
    return out;
  }

  function cacheFamilyScan(data) {
    const clean = normalizeApplicantPayload(data);
    if (!clean) return;
    const fid = clean.family_id || (typeof scrapeFamilyId === 'function' ? scrapeFamilyId() : '') || '';
    const cacheKey = fid || clean.doc_number || clean.nid_number || clean.birth_reg_no || '';
    if (!cacheKey) return;
    try {
      const store = safeJsonParse(localStorage.getItem('fc_scan_cache_v1'), { byFamily: {}, latestKey: '' });
      if (!store.byFamily || typeof store.byFamily !== 'object') store.byFamily = {};
      store.byFamily[cacheKey] = {
        ...clean,
        family_id: fid || clean.family_id || '',
        _cachedAt: Date.now()
      };
      store.latestKey = cacheKey;
      const entries = Object.entries(store.byFamily);
      if (entries.length > 25) {
        entries.sort((a, b) => (b[1]?._cachedAt || 0) - (a[1]?._cachedAt || 0));
        store.byFamily = Object.fromEntries(entries.slice(0, 25));
      }
      localStorage.setItem('fc_scan_cache_v1', JSON.stringify(store));
    } catch (_) {}
  }

  function getCachedFamilyScan(familyId = null, allowLatestFallback = false) {
    try {
      const store = safeJsonParse(localStorage.getItem('fc_scan_cache_v1'), null);
      if (!store || !store.byFamily) return null;
      const fid = normalizeDigits(familyId || (typeof scrapeFamilyId === 'function' ? scrapeFamilyId() : '') || '').replace(/[^0-9]/g, '');
      if (fid && store.byFamily[fid]) return store.byFamily[fid];
      if (!allowLatestFallback) return null;
      return (store.latestKey && store.byFamily[store.latestKey]) || null;
    } catch (_) {
      return null;
    }
  }

  async function fetchFirestoreApplicant(familyId) {
    const fid = normalizeDigits(familyId || '').replace(/[^0-9A-Za-z_-]/g, '');
    if (!fid) return null;
    try {
      const res = await fetchExtApi(`${CARDS_API_BASE}?fid=${encodeURIComponent(fid)}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const json = await res.json().catch(() => null);
      const f = json?.card;
      if (!f) return null;
      const str = (k) => String(f[k] || '');
      const loaded = normalizeApplicantPayload({
        family_id: str('family_id') || fid,
        doc_type: str('doc_type') || 'nid',
        nid_number: str('nid_number'),
        birth_reg_no: str('birth_reg_no'),
        doc_number: str('nid_number') || str('birth_reg_no'),
        name_bn: str('name_bn'),
        name_en: str('name_en'),
        dob: str('dob'),
        gender: str('gender'),
        father_name_bn: str('father_name_bn'),
        father_name_en: str('father_name_en'),
        mother_name_bn: str('mother_name_bn'),
        mother_name_en: str('mother_name_en'),
        spouse_name_bn: str('spouse_name_bn'),
        spouse_name_en: str('spouse_name_en'),
        marital_status: str('marital_status') || 'বিবাহিত',
        religion: str('religion') || 'ইসলাম',
        mobile_number: str('mobile_number'),
        ocr_model_used: str('ocr_model_used')
      });
      if (loaded) cacheFamilyScan(loaded);
      return loaded;
    } catch (_) {
      return null;
    }
  }

  let socket = null;
  let serverUrl = 'http://localhost:3000';
  let roomCode = (localStorage.getItem('fc_room_code') || 'FC-101').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'FC-101';
  let myDeviceName = localStorage.getItem('fc_device_name') || 'পিসি-এক্সটেনশন';
  const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
  if (!localStorage.getItem('fc_model_default_v2')) {
    const prevGem = localStorage.getItem('fc_gemini_model');
    if (!prevGem || prevGem === 'gemini-3.1-flash-lite') {
      localStorage.setItem('fc_gemini_model', DEFAULT_GEMINI_MODEL);
    }
    localStorage.setItem('fc_model_default_v2', '1');
  }

  let geminiApiKey = '';
  let deepseekApiKey = '';
  let aiProvider = localStorage.getItem('fc_ai_provider') || 'economy';
  let defaultKeySlot = localStorage.getItem('fc_default_key_slot') || 'deepseek';
  let geminiModel = localStorage.getItem('fc_gemini_model') || DEFAULT_GEMINI_MODEL;
  let deepseekModel = localStorage.getItem('fc_deepseek_model') || 'deepseek-flash';
  let lastExtractedData = null;
  window.__fcLastScannedAny = null;
  let activeScanTarget = { type: 'applicant', card: null, index: 'self' };
  let activeMediaStream = null;
  let savedPostcode = localStorage.getItem('fc_default_postcode') || '7721';
  let savedVillageList = safeJsonParse(localStorage.getItem('fc_village_list'), ['বসাকুষ্টিয়া', 'চর কলিমহর']);
  if (!Array.isArray(savedVillageList) || savedVillageList.length === 0) {
    savedVillageList = ['বসাকুষ্টিয়া', 'চর কলিমহর'];
  }
  let savedDefaultVillage = localStorage.getItem('fc_default_village') || savedVillageList[0] || 'বসাকুষ্টিয়া';

  const BDT_PER_USD = 122;
  const MODAL_MODEL_PRICING = {
    'gemini-3.1-flash-lite': { label: 'Gemini 3.1 Flash-Lite', inM: 0.25, outM: 1.50, est1k: 0.78, rpm: '4K' },
    'gemini-3.5-flash-lite': { label: 'Gemini 3.5 Flash-Lite', inM: 0.30, outM: 2.50, est1k: 1.11, rpm: '4K' },
    'gemini-3-flash-preview': { label: 'Gemini 3 Flash (Free)', inM: 0.50, outM: 3.00, est1k: 1.50, rpm: '5 RPM' },
    'gemma-4-26b-a4b-it': { label: 'Gemma 4 26B (Free)', inM: 0, outM: 0, est1k: 0, rpm: '30 RPM' },
    'gemma-4-31b-it': { label: 'Gemma 4 31B (Free)', inM: 0, outM: 0, est1k: 0, rpm: '30 RPM' },
    'gemini-3.8-flash': { label: 'Gemini 3.8 Flash', inM: 0.75, outM: 3.75, est1k: 2.53, rpm: '1K' },
    'gemini-4-argon': { label: 'Gemini 4 Argon', inM: 2.00, outM: 10.00, est1k: 6.50, rpm: '500' },
    'deepseek-flash': { label: 'DeepSeek Flash', offInM: 0.15, offOutM: 0.60, peakInM: 0.30, peakOutM: 1.20 }
  };

  function isDeepSeekPeakUtc(nowMs = Date.now()) {
    const d = new Date(nowMs);
    const day = d.getUTCDay();
    if (day < 1 || day > 5) return false;
    const h = d.getUTCHours();
    return (h >= 1 && h < 4) || (h >= 6 && h < 10);
  }

  function getSavedCostStats() {
    const s = safeJsonParse(localStorage.getItem('fc_ocr_cost_stats'), {});
    return (s && typeof s === 'object') ? s : {};
  }

  function recordScanCostUsage(usage) {
    if (!usage || typeof usage.costUsd !== 'number') return null;
    const stats = getSavedCostStats();
    stats.totalScans = Number(stats.totalScans || 0) + 1;
    stats.totalUsd = Number((Number(stats.totalUsd || 0) + usage.costUsd).toFixed(7));
    stats.totalTokens = Number(stats.totalTokens || 0) + Number(usage.totalTokens || 0);
    stats.lastUsage = usage;
    stats.byModel = stats.byModel && typeof stats.byModel === 'object' ? stats.byModel : {};
    const m = stats.byModel[usage.model] || { scans: 0, usd: 0 };
    m.scans += 1;
    m.usd = Number((m.usd + usage.costUsd).toFixed(7));
    stats.byModel[usage.model] = m;
    localStorage.setItem('fc_ocr_cost_stats', JSON.stringify(stats));
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ fcOcrCostStats: stats });
    }
    return stats;
  }

  function getSafeFamilyDocId(data) {
    const rawId = scrapeFamilyId() || (data && data.family_id) || (lastExtractedData && lastExtractedData.family_id) || '';
    const cleanFamily = normalizeDigits(rawId).replace(/[^0-9A-Za-z_-]/g, '');
    if (cleanFamily) return cleanFamily;
    const fallbackDoc = data ? (data.nid_number || data.birth_reg_no || data.doc_number || '') : '';
    const cleanDoc = normalizeDigits(fallbackDoc).replace(/[^0-9A-Za-z_-]/g, '');
    return cleanDoc || null;
  }

  // Retrieve saved settings (secrets from chrome.storage.local, preferences from chrome.storage.sync)
  function applyLoadedExtensionSettings(res, localRes = {}) {
    if (res.serverUrl) serverUrl = res.serverUrl;
    if (res.roomCode) {
      const prevRoom = roomCode;
      roomCode = normalizeRoomCode(res.roomCode);
      localStorage.setItem('fc_room_code', roomCode);
      if (prevRoom && prevRoom !== roomCode) {
        roomMsgMap.clear();
        lastRoomMetaSig = '';
        lastRoomClearedMs = 0;
        roomBootstrapped = false;
        roomUnreadCount = 0;
        pendingReplyMsg = null;
      }
    }
    if (res.deviceName) myDeviceName = res.deviceName;
    if (localRes.geminiApiKey || res.geminiApiKey) geminiApiKey = localRes.geminiApiKey || res.geminiApiKey;
    if (localRes.deepseekApiKey || res.deepseekApiKey) deepseekApiKey = localRes.deepseekApiKey || res.deepseekApiKey;
    if (res.aiProvider) aiProvider = res.aiProvider;
    if (res.defaultKeySlot) defaultKeySlot = res.defaultKeySlot;
    let resolvedModel = res.geminiModel || geminiModel || DEFAULT_GEMINI_MODEL;
    if (!res.fc_model_default_v2) {
      if (!res.geminiModel || res.geminiModel === 'gemini-3.1-flash-lite') {
        resolvedModel = DEFAULT_GEMINI_MODEL;
      }
      try { chrome.storage.sync.set({ geminiModel: resolvedModel, fc_model_default_v2: '1' }); } catch (_) {}
    }
    geminiModel = MODAL_MODEL_PRICING[resolvedModel] ? resolvedModel : DEFAULT_GEMINI_MODEL;
    localStorage.setItem('fc_gemini_model', geminiModel);
    if (res.deepseekModel) deepseekModel = res.deepseekModel;
    if (res.s5MfsAccount && !localStorage.getItem('fc_s5_default_mfs')) localStorage.setItem('fc_s5_default_mfs', res.s5MfsAccount);
    if (res.s5Training && !localStorage.getItem('fc_s5_default_training')) localStorage.setItem('fc_s5_default_training', res.s5Training);
    if (res.s5TransCount && !localStorage.getItem('fc_s5_default_trans')) localStorage.setItem('fc_s5_default_trans', res.s5TransCount);
    if (res.s5AbroadDefault && !localStorage.getItem('fc_s5_default_abroad')) localStorage.setItem('fc_s5_default_abroad', res.s5AbroadDefault);
    if (res.s5AutoFill !== undefined && localStorage.getItem('fc_s5_auto_fill') === null) localStorage.setItem('fc_s5_auto_fill', res.s5AutoFill ? '1' : '0');
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
    chrome.storage.sync.get([
      'serverUrl', 'roomCode', 'deviceName', 'geminiApiKey', 'deepseekApiKey',
      'aiProvider', 'defaultKeySlot', 'geminiModel', 'deepseekModel', 'fc_model_default_v2',
      's5MfsAccount', 's5Training', 's5TransCount', 's5AbroadDefault', 's5AutoFill'
    ], (res) => {
      const finishInit = (localRes = {}) => {
        applyLoadedExtensionSettings(res || {}, localRes || {});
        initUI();
        connectSocket();
      };
      if (chrome.storage.local) {
        chrome.storage.local.get(['geminiApiKey', 'deepseekApiKey'], (localRes) => finishInit(localRes));
      } else {
        finishInit({});
      }
    });
    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local') {
          if (changes.geminiApiKey) geminiApiKey = changes.geminiApiKey.newValue || '';
          if (changes.deepseekApiKey) deepseekApiKey = changes.deepseekApiKey.newValue || '';
        } else if (area === 'sync') {
          if (changes.serverUrl && changes.serverUrl.newValue) serverUrl = changes.serverUrl.newValue;
          if (changes.roomCode && changes.roomCode.newValue) {
            const nextRoom = normalizeRoomCode(changes.roomCode.newValue);
            if (nextRoom !== roomCode) {
              if (typeof handleExtRoomCodeChanged === 'function') handleExtRoomCodeChanged(nextRoom);
            }
          }
          if (changes.deviceName && changes.deviceName.newValue) myDeviceName = changes.deviceName.newValue;
          if (changes.aiProvider && changes.aiProvider.newValue) aiProvider = changes.aiProvider.newValue;
          if (changes.defaultKeySlot && changes.defaultKeySlot.newValue) defaultKeySlot = changes.defaultKeySlot.newValue;
          if (changes.geminiModel && changes.geminiModel.newValue && MODAL_MODEL_PRICING[changes.geminiModel.newValue]) {
            geminiModel = changes.geminiModel.newValue;
            localStorage.setItem('fc_gemini_model', geminiModel);
          }
          if (changes.deepseekModel && changes.deepseekModel.newValue) deepseekModel = changes.deepseekModel.newValue;
        }
      });
    }
  } else {
    initUI();
    connectSocket();
  }

  // --- UI Injections ---
  function initUI() {
    if (document.getElementById('fc-assistant-widget')) return;

    const widget = document.createElement('div');
    widget.id = 'fc-assistant-widget';
    widget.innerHTML = `
      <!-- Single Device Instant Actions (Tablet-Friendly) -->
      <div class="fc-fab-row">
        <div id="fc-timer-btn" title="সার্ভে সময় গণনা ও ডাটাবেস ইতিহাস দেখুন">
          <span>⏱️ ০০:০০</span>
        </div>
        <div id="fc-summary-btn" title="পূর্ণাঙ্গ ফ্যামিলি কার্ড সারসংক্ষেপ দেখুন">
          <span>📊 সারসংক্ষেপ (0%)</span>
        </div>
        <div id="fc-house-note-btn" title="বাড়ির লোকেশন ও সমস্যা নোট" style="background:linear-gradient(135deg, #d97706, #b45309); cursor:pointer;">
          <span>📍 বাড়ি নোট</span>
        </div>
        <div id="fc-backup-btn" title="ধাপ ১-১১ এর সম্পূর্ণ তথ্য ক্লাউডে ব্যাকআপ রাখুন" style="background:linear-gradient(135deg, #2563eb, #1d4ed8); cursor:pointer;">
          <span>☁️ ব্যাকআপ</span>
        </div>
        <div id="fc-trace-btn" title="স্টেপ ১–১২ ফিল্ড ট্রেস ও ক্লাউড লগ">
          <span>🗺️ ট্রেস</span>
        </div>
        <div id="fc-chat-btn" title="একই রুমের অন্য ডিভাইসের সাথে মেসেজ ও NID শেয়ার করুন">
          <span>💬 মেসেজ</span><span id="fc-chat-peers-dot" style="display:none; background:#22c55e; color:#052e16; border-radius:9px; padding:1px 5px; font-size:9.5px; font-weight:800;"></span><span id="fc-chat-badge" style="display:none;">0</span>
        </div>
        <div id="fc-fab-scan-btn" title="ট্যাবলেটের ক্যামেরা দিয়ে সরাসরি স্ক্যান করুন">
          <span>📸 NID স্ক্যান</span>
        </div>
      </div>

      <div id="fc-assistant-card" class="hidden">
        <div class="fc-card-header">
          <h4>🪪 NID সহকারী (Auto-Fill)</h4>
          <span id="fc-close-card" style="cursor: pointer; font-size: 16px;">✖</span>
        </div>
        <div class="fc-card-body">
          <button id="fc-btn-direct-scan" class="fc-btn fc-btn-primary" style="background: #1976d2; color: #fff; margin-bottom: 4px;">
            📸 এই ট্যাব থেকেই স্ক্যান করুন
          </button>
          <div class="fc-pair-box">
            <span>অন্য ফোন পেয়ার রুম:</span>
            <span id="fc-ui-room" style="color: #1c3b68;">${escapeHtml(roomCode)}</span>
            <button id="fc-btn-ext-pair-room" type="button" style="margin-left:auto;background:#0f766e;color:#fff;border:none;border-radius:6px;padding:3px 8px;font-size:11px;font-weight:700;cursor:pointer;">🔑 পেয়ার</button>
          </div>
          <div class="fc-preview-box">
            <div class="fc-preview-row">
              <span class="lbl">বাংলা নাম:</span>
              <span id="fc-prev-name-bn" class="val">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">English Name:</span>
              <span id="fc-prev-name-en" class="val">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">NID নম্বর:</span>
              <span id="fc-prev-nid" class="val" style="color: #1976d2;">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">জন্ম তারিখ:</span>
              <span id="fc-prev-dob" class="val">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">লিঙ্গ:</span>
              <span id="fc-prev-gender" class="val">-</span>
            </div>
            <div class="fc-preview-row" style="border-top: 1px dashed #cbd5e1; margin-top: 4px; padding-top: 4px;">
              <span class="lbl">পিতা (বাং):</span>
              <span id="fc-prev-fat-bn" class="val">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">Father (EN):</span>
              <span id="fc-prev-fat-en" class="val" style="color: #0284c7;">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">মাতা (বাং):</span>
              <span id="fc-prev-mot-bn" class="val">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">Mother (EN):</span>
              <span id="fc-prev-mot-en" class="val" style="color: #0284c7;">-</span>
            </div>
            <div class="fc-preview-row">
              <span class="lbl">তথ্য মান:</span>
              <span id="fc-prev-completeness" class="val" style="color: #047857;">-</span>
            </div>
          </div>
          <div class="fc-btn-row">
            <button id="fc-btn-refill" class="fc-btn fc-btn-fill">পুনরায় পূরণ করুন</button>
            <button id="fc-btn-paste" class="fc-btn fc-btn-outline">ক্লিপবোর্ড থেকে</button>
          </div>
        </div>
      </div>

      <div id="fc-assistant-badge">
        <span class="dot"></span>
        <span class="txt">NID Assistant: প্রস্তুত</span>
      </div>
    `;

    document.body.appendChild(widget);

    // Create Modal for In-Page Camera Scanning
    createScannerModal();

    const badge = document.getElementById('fc-assistant-badge');
    const card = document.getElementById('fc-assistant-card');
    const closeBtn = document.getElementById('fc-close-card');
    const fabBtn = document.getElementById('fc-fab-scan-btn');
    const summaryBtn = document.getElementById('fc-summary-btn');
    const houseNoteBtn = document.getElementById('fc-house-note-btn');
    const chatBtn = document.getElementById('fc-chat-btn');
    const timerBtn = document.getElementById('fc-timer-btn');
    const directScanBtn = document.getElementById('fc-btn-direct-scan');

    if (timerBtn) timerBtn.addEventListener('click', openExtTimerModal);
    badge.addEventListener('click', () => card.classList.toggle('hidden'));
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      card.classList.add('hidden');
    });

    if (summaryBtn) summaryBtn.addEventListener('click', openSummaryModal);
    if (houseNoteBtn) houseNoteBtn.addEventListener('click', () => openExtHouseNoteModal());
    const backupBtn = document.getElementById('fc-backup-btn');
    if (backupBtn) {
      backupBtn.addEventListener('click', async () => {
        if (!isExtRoomFeatureAuthorized()) { showToast('🔒 অনুমোদিত রুম সেশন প্রয়োজন।'); return; }
        showToast('⏳ ধাপ ১-১১ ব্যাকআপ নেওয়া হচ্ছে...');
        const ok = await triggerSmartCloudBackup('extension_dock_btn', true);
        showToast(ok ? '☁️ ধাপ ১-১১ ক্লাউড ব্যাকআপ সম্পন্ন!' : '⚠️ ব্যাকআপ অফলাইন কিউতে রাখা হয়েছে বা ব্যর্থ হয়েছে।');
      });
    }
    const pairRoomBtn = document.getElementById('fc-btn-ext-pair-room');
    if (pairRoomBtn) {
      pairRoomBtn.addEventListener('click', () => {
        if (typeof promptAndRedeemExtPairingCode === 'function') promptAndRedeemExtPairingCode();
      });
    }
    if (chatBtn) chatBtn.addEventListener('click', openChatModal);

    fabBtn.addEventListener('click', () => {
      const tab6 = document.querySelector('[data-family-card-tab="6"]');
      const isTab6Active = Boolean(tab6 && isPanelActiveVisible(tab6));
      const mainStored = typeof isMainApplicantScannedAndStored === 'function' ? isMainApplicantScannedAndStored() : false;
      setScanTarget((isTab6Active || mainStored) ? 'member' : 'applicant', null, (isTab6Active || mainStored) ? 'auto' : 1);
      openScannerModal();
    });
    directScanBtn.addEventListener('click', () => {
      const mainStored = typeof isMainApplicantScannedAndStored === 'function' ? isMainApplicantScannedAndStored() : false;
      setScanTarget(mainStored ? 'member' : 'applicant', null, mainStored ? 'auto' : 1);
      openScannerModal();
    });

    document.getElementById('fc-btn-refill').addEventListener('click', async () => {
      const curFid = scrapeFamilyId() || '';
      const src = (lastExtractedData && (!curFid || !lastExtractedData.family_id || lastExtractedData.family_id === curFid))
        ? lastExtractedData
        : getCachedFamilyScan(curFid, true);
      if (src) {
        const norm = normalizeApplicantPayload(src);
        lastExtractedData = norm;
        await fillFormFields(norm, { overwriteExisting: true });
        showToast('এনআইডি ও স্টেপ ২ তথ্য পুনরায় পূরণ করা হয়েছে!');
      } else {
        alert('কোনো স্ক্যান করা তথ্য এখনো আসেনি। "📸 NID স্ক্যান" বাটনে চাপুন।');
      }
    });

    document.getElementById('fc-btn-paste').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        const raw = JSON.parse(text);
        const json = normalizeApplicantPayload({ ...raw, family_id: raw.family_id || scrapeFamilyId() || '' });
        lastExtractedData = json;
        cacheFamilyScan(json);
        window.__fcStep1FilledKey = '';
        updateWidgetPreview(json);
        await fillFormFields(json, { overwriteExisting: true });
        syncToFirestore(json);
        showToast('ক্লিপবোর্ড থেকে ফর্ম পূরণ সম্পন্ন!');
      } catch (e) {
        alert('ক্লিপবোর্ডে বৈধ NID JSON পাওয়া যায়নি: ' + e.message);
      }
    });
    if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
  }

  // --- In-Page Single Device Scanner Modal ---
  function createScannerModal() {
    if (document.getElementById('fc-scanner-modal')) return;

    const modal = document.createElement('div');
    modal.id = 'fc-scanner-modal';
    modal.className = 'fc-modal-overlay';
    modal.style.display = 'none';

    modal.innerHTML = `
      <div class="fc-modal-container">
        <div class="fc-modal-header">
          <h3>🪪 সরাসরি NID ও জন্ম নিবন্ধন স্ক্যান (v2.0.0)</h3>
          <button type="button" id="fc-modal-hdr-chat" style="background:rgba(255,255,255,0.22); border:1px solid rgba(255,255,255,0.45); color:#fff; border-radius:6px; padding:3px 8px; font-size:11px; font-weight:700; cursor:pointer; margin-left:auto; margin-right:8px;">💬 রুম মেসেজ</button>
          <span class="fc-modal-close" id="fc-modal-close-btn">&times;</span>
        </div>
        <div class="fc-modal-body">
          <!-- Target Selector: Applicant vs Family Member -->
          <div style="display: flex; gap: 6px; background: #f1f5f9; padding: 4px; border-radius: 8px;">
            <button type="button" id="fc-modal-target-self-btn" style="flex: 1; min-height: 36px; padding: 7px 10px; border: none; border-radius: 7px; font-weight: 800; font-size: 12px; cursor: pointer; background: #0284c7; color: #fff;">
              👤 প্রধান আবেদনকারী (সদস্য ১)
            </button>
            <button type="button" id="fc-modal-target-member-btn" style="flex: 1; min-height: 36px; padding: 7px 10px; border: none; border-radius: 7px; font-weight: 800; font-size: 12px; cursor: pointer; background: #e2e8f0; color: #334155;">
              👨‍👩‍👧‍👦 সদস্য ২+ (NID / জন্ম সনদ)
            </button>
          </div>
          <div id="fc-modal-main-stored-banner" style="display: none; background: #ecfdf5; border: 1.5px solid #6ee7b7; border-left: 4px solid #059669; color: #065f46; border-radius: 9px; padding: 8px 10px; font-size: 11.5px; font-weight: 700; line-height: 1.45;"></div>

          <!-- Document & Camera Frame Size Bar (Works for Applicant + Member) -->
          <div id="fc-modal-doc-frame-bar" class="fc-modal-doc-pills">
            <button type="button" class="fc-modal-frame-pill active" data-doc-choice="auto">🤖 অটো শনাক্ত</button>
            <button type="button" class="fc-modal-frame-pill" data-doc-choice="nid" data-frame-mode="id">🪪 NID (ID কার্ড)</button>
            <button type="button" class="fc-modal-frame-pill" data-doc-choice="birth_certificate" data-frame-mode="a4">📄 জন্ম নিবন্ধন (A4)</button>
          </div>

          <!-- Family Member Sub-panel (Shown when member target selected) -->
          <div id="fc-modal-member-settings" style="display: none; background: linear-gradient(180deg, #f0fdf4 0%, #ecfeff 100%); border: 1.5px solid #86efac; border-left: 4px solid #0d9488; border-radius: 11px; padding: 11px; flex-direction: column; gap: 9px;">
            <div style="font-weight: 800; color: #166534; font-size: 12.5px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
              <span>👨‍👩‍👧‍👦 সদস্য ২+ স্ক্যান কনফিগারেশন</span>
              <span id="fc-modal-member-badge" style="font-size: 10.5px; color: #0f766e; font-weight: 800; background: #ccfbf1; border: 1px solid #5eead4; padding: 2px 8px; border-radius: 999px;">সদস্য ২+ নির্বাচন</span>
            </div>
            <div class="fc-modal-fields-row">
              <div class="fc-modal-field">
                <label for="fc-modal-member-select">🎯 টার্গেট সদস্য কার্ড*</label>
                <select id="fc-modal-member-select" style="padding: 4px 6px; border-radius: 6px; border: 1px solid #86efac; font-weight: 600;">
                  <option value="auto">পরবর্তী খালি সদস্য কার্ড</option>
                </select>
              </div>
              <div class="fc-modal-field">
                <label for="fc-modal-doc-type">📄 সনদের ধরন*</label>
                <select id="fc-modal-doc-type" style="padding: 4px 6px; border-radius: 6px; border: 1px solid #86efac; font-weight: 600;">
                  <option value="auto" selected>অটো-ডিটেক্ট (NID বা জন্ম সনদ)</option>
                  <option value="nid">জাতীয় পরিচিতি নম্বর (NID)</option>
                  <option value="birth_certificate">জন্ম নিবন্ধন সনদ (BRC)</option>
                </select>
              </div>
            </div>
            <div class="fc-modal-field">
              <label for="fc-modal-relation-select">🤝 খানাপ্রধানের সাথে সম্পর্ক* (অটো-ডিটেক্ট হবে)</label>
              <select id="fc-modal-relation-select" style="padding: 4px 6px; border-radius: 6px; border: 1px solid #86efac; font-weight: 600;">
                <option value="auto">স্মার্ট অটো-সাজেশন</option>
                <option value="স্বামী">স্বামী</option>
                <option value="স্ত্রী">স্ত্রী</option>
                <option value="পুত্র">পুত্র</option>
                <option value="কন্যা">কন্যা</option>
                <option value="পিতা">পিতা</option>
                <option value="মাতা">মাতা</option>
                <option value="ভাই">ভাই</option>
                <option value="বোন">বোন</option>
                <option value="দাদা">দাদা</option>
                <option value="দাদী">দাদী</option>
                <option value="নানা">নানা</option>
                <option value="নানী">নানী</option>
                <option value="নাতি">নাতি</option>
                <option value="নাতনি">নাতনি</option>
                <option value="শ্বশুর">শ্বশুর</option>
                <option value="শাশুড়ি">শাশুড়ি</option>
                <option value="অন্যান্য">অন্যান্য</option>
              </select>
            </div>
            <div id="fc-modal-rescan-warn-box" style="display: none; background: #fffbeb; border: 1.5px solid #f59e0b; border-left: 4px solid #d97706; color: #92400e; border-radius: 8px; padding: 8px 10px; font-size: 11.5px; font-weight: 700; line-height: 1.45;"></div>
          </div>

          <input type="file" id="fc-modal-file-input" accept="image/*,application/pdf" style="display: none;">

          <div id="fc-modal-viewfinder" class="fc-modal-cam-box mode-id" style="display: none;">
            <video id="fc-modal-video" playsinline autoplay muted></video>
            <div id="fc-modal-crop-frame" class="fc-modal-crop-frame">
              <div class="fc-modal-cam-bracket tl"></div>
              <div class="fc-modal-cam-bracket tr"></div>
              <div class="fc-modal-cam-bracket bl"></div>
              <div class="fc-modal-cam-bracket br"></div>
              <div id="fc-modal-cam-hint" class="fc-modal-crop-hint">NID কার্ডটি নীল ফ্রেমের ভেতর রাখুন (বাইরের অংশ ক্রপ হবে)</div>
            </div>
          </div>

          <div id="fc-modal-preview-wrap" class="fc-preview-img-wrap" style="display: none;">
            <img id="fc-modal-img-preview" alt="Document Preview">
          </div>

          <div class="fc-modal-btn-row">
            <button id="fc-modal-btn-camera" class="fc-camera-trigger-btn">
              <span>📷 লাইভ ক্যামেরা</span>
            </button>
            <button id="fc-modal-btn-snap" class="fc-camera-trigger-btn" style="display: none; background: linear-gradient(135deg, #16a34a, #15803d);">
              <span>⚡ ছবি তুলুন</span>
            </button>
            <button id="fc-modal-btn-burst" class="fc-modal-sec-btn" type="button" title="একাধিক সদস্য কার্ড দ্রুত পরপর স্ক্যান">
              <span>🚀 ব্যাচ স্ক্যান</span>
            </button>
            <button id="fc-modal-btn-gallery" class="fc-modal-sec-btn" type="button">
              <span>📁 ফাইল / গ্যালারি</span>
            </button>
          </div>
          <div id="fc-modal-burst-status" style="display:none; background:#ecfeff; border:1px solid #67e8f9; color:#0e7490; border-radius:8px; padding:6px 9px; font-size:11px; font-weight:700; margin-bottom:6px;"></div>

          <!-- Applicant Specific Settings -->
          <div id="fc-modal-applicant-settings" style="display: flex; flex-direction: column; gap: 8px;">
            <div class="fc-modal-fields-row">
              <div class="fc-modal-field">
                <label for="fc-modal-marital">💍 বৈবাহিক অবস্থা*</label>
                <select id="fc-modal-marital">
                  <option value="বিবাহিত" selected>বিবাহিত (Default)</option>
                  <option value="অবিবাহিত">অবিবাহিত</option>
                  <option value="বিধবা">বিধবা</option>
                  <option value="বিপত্নীক">বিপত্নীক</option>
                  <option value="তালাকপ্রাপ্ত">তালাকপ্রাপ্ত</option>
                  <option value="পরিত্যক্ত">পরিত্যক্ত</option>
                </select>
              </div>
              <div class="fc-modal-field">
                <label for="fc-modal-religion">🕌 ধর্ম*</label>
                <select id="fc-modal-religion">
                  <option value="ইসলাম" selected>ইসলাম (Default)</option>
                  <option value="হিন্দু">হিন্দু</option>
                  <option value="বৌদ্ধ">বৌদ্ধ</option>
                  <option value="খ্রিস্টান">খ্রিস্টান</option>
                  <option value="অন্যান্য">অন্যান্য</option>
                </select>
              </div>
            </div>

            <div class="fc-modal-field">
              <label for="fc-modal-mobile">📱 মোবাইল নম্বর (ঐচ্ছিক - ট্যাবলেটে ম্যানুয়ালি লিখতে পারেন):</label>
              <input type="tel" id="fc-modal-mobile" placeholder="যেমন: 019XXXXXXXX" maxlength="11">
            </div>

            <!-- Section 4 Address Settings -->
            <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px;">
              <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
                <label style="font-size: 12px; font-weight: 700; color: #1c3b68;">📍 সেকশন ৪: তথ্য সংগ্রহের ঠিকানা ও ওয়ার্ড (১-৯)</label>
                <span id="fc-modal-addr-valid-pill" style="font-size: 10.5px; font-weight: 700; color: #15803d;">📮 ৭৭২১ ✅ • স্থায়ী ঠিকানা নিরাপদ</span>
              </div>
              <div class="fc-modal-fields-row">
                <div class="fc-modal-field">
                  <label for="fc-modal-ward">🧭 ওয়ার্ড নির্বাচন (১-৯)*</label>
                  <select id="fc-modal-ward">
                    ${['ওয়ার্ড নং ০১','ওয়ার্ড নং ০২','ওয়ার্ড নং ০৩','ওয়ার্ড নং ০৪','ওয়ার্ড নং ০৫','ওয়ার্ড নং ০৬','ওয়ার্ড নং ০৭','ওয়ার্ড নং ০৮','ওয়ার্ড নং ০৯'].map(w => `<option value="${escapeHtml(w)}" ${w === 'ওয়ার্ড নং ০৭' ? 'selected' : ''}>${escapeHtml(w)}</option>`).join('')}
                  </select>
                </div>
                <div class="fc-modal-field">
                  <label for="fc-modal-postcode">📮 পোস্ট কোড* (৪ সংখ্যা)</label>
                  <input type="text" id="fc-modal-postcode" value="${escapeHtml(savedPostcode)}" placeholder="7721" maxlength="6">
                </div>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button id="fc-modal-btn-lock-ward" type="button" style="padding:5px 10px; font-size:11px; font-weight:700; background:#fff; color:#0f172a; border:1px solid #cbd5e1; border-radius:8px; cursor:pointer;">🔒 ওয়ার্ড লক করুন</button>
                <button id="fc-modal-btn-lock-addr" type="button" style="padding:5px 10px; font-size:11px; font-weight:700; background:#fff; color:#0f172a; border:1px solid #cbd5e1; border-radius:8px; cursor:pointer;">🔒 ঠিকানা ও ওয়ার্ড লক করুন</button>
              </div>
              <div class="fc-modal-fields-row">
                <div class="fc-modal-field">
                  <label for="fc-modal-village">🏠 গ্রাম নির্বাচন*</label>
                  <select id="fc-modal-village">
                    ${savedVillageList.map(v => `<option value="${escapeHtml(v)}" ${v === savedDefaultVillage ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div id="fc-modal-village-chips" class="fc-s4-vchips"></div>
              <div style="display: flex; gap: 6px;">
                <input type="text" id="fc-modal-new-village" placeholder="নতুন গ্রামের নাম লিখুন (যেমন: চর ঝিকরী)..." style="flex: 1; padding: 6px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 12px;">
                <button id="fc-modal-btn-add-village" type="button" style="padding: 6px 12px; font-size: 12px; font-weight: 700; background: #0284c7; color: #fff; border: none; border-radius: 8px; cursor: pointer;">➕ যোগ</button>
              </div>
            </div>

            <!-- Section 5 Defaults Settings -->
            <div style="background: #f0fdfa; border: 1.5px solid #99f6e4; border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap;">
                <label style="font-size: 12px; font-weight: 800; color: #0f766e;">📊 সেকশন ৫: প্রোগ্রাম, সদস্য ও এমএফএস</label>
                <span id="fc-modal-s5-pill" style="font-size: 10.5px; font-weight: 700; color: #0f766e;">নগদ • প্রশিক্ষণ: না</span>
              </div>
              <div id="fc-modal-s5-live" style="font-size: 11px; font-weight: 700; color: #334155; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 7px; padding: 5px 8px;">ট্যাব ৫ লোড হলে সদস্য ও প্রোগ্রাম স্ট্যাটাস দেখা যাবে</div>
              <div class="fc-modal-fields-row">
                <div class="fc-modal-field">
                  <label for="fc-modal-s5-mfs">📱 ডিফল্ট মোবাইল ব্যাংকিং</label>
                  <select id="fc-modal-s5-mfs">
                    <option value="নগদ">নগদ</option>
                    <option value="বিকাশ">বিকাশ</option>
                    <option value="রকেট">রকেট</option>
                    <option value="উপায়">উপায়</option>
                    <option value="প্রযোজ্য নয়">প্রযোজ্য নয় / নেই</option>
                  </select>
                </div>
                <div class="fc-modal-field">
                  <label for="fc-modal-s5-training">🎓 প্রশিক্ষণ/সুবিধা</label>
                  <select id="fc-modal-s5-training">
                    <option value="না">না</option>
                    <option value="হ্যাঁ">হ্যাঁ</option>
                  </select>
                </div>
              </div>
              <div class="fc-modal-fields-row">
                <div class="fc-modal-field">
                  <label for="fc-modal-s5-trans">⚧️ ডিফল্ট হিজড়া সদস্য</label>
                  <select id="fc-modal-s5-trans">
                    <option value="০">০ (ডিফল্ট)</option>
                    <option value="১">১</option>
                    <option value="২">২</option>
                  </select>
                </div>
                <div class="fc-modal-field">
                  <label for="fc-modal-s5-abroad">✈️ ডিফল্ট প্রবাসী (সকল)</label>
                  <select id="fc-modal-s5-abroad">
                    <option value="০">০ (না — বিদেশী অর্থ: না)</option>
                    <option value="১">১</option>
                    <option value="২">২</option>
                  </select>
                </div>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                <label style="display:flex; align-items:center; gap:6px; font-size:11.5px; font-weight:600; color:#334155; margin:0; cursor:pointer;">
                  <input type="checkbox" id="fc-modal-s5-autofill" checked style="width:auto; margin:0;">
                  <span>খালি ডিফল্ট অটো-ফিল</span>
                </label>
                <div style="display:flex; gap:5px; align-items:center;">
                  <button id="fc-modal-btn-jump-s5" type="button" style="padding:5px 9px; font-size:11px; font-weight:700; background:#e2e8f0; color:#0f172a; border:none; border-radius:7px; cursor:pointer;">🔍 স্টেপ ৫-এ যান</button>
                  <button id="fc-modal-btn-apply-s5" type="button" style="padding:5px 10px; font-size:11px; font-weight:700; background:#0f766e; color:#fff; border:none; border-radius:7px; cursor:pointer;">⚡ স্টেপ ৫ বসান</button>
                </div>
              </div>
            </div>
          </div>

          <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 9px; margin-bottom: 8px; display: flex; flex-direction: column; gap: 6px;">
            <div class="fc-modal-fields-row">
              <div class="fc-modal-field">
                <label for="fc-modal-ai-provider">🧠 AI কৌশল:</label>
                <select id="fc-modal-ai-provider">
                  <option value="gemini_free" ${aiProvider === 'gemini_free' ? 'selected' : ''}>🆓 Gemini ফ্রি মোড (3.1 + 3.5 Lite + Gemma 4)</option>
                  <option value="economy" ${aiProvider === 'economy' ? 'selected' : ''}>💸 সাশ্রয়ী অটো (DeepSeek Flash মূল → Gemini 3.8)</option>
                  <option value="deepseek" ${aiProvider === 'deepseek' ? 'selected' : ''}>🐋 DeepSeek Flash (~$0.38/1K)</option>
                  <option value="gemini_lite" ${aiProvider === 'gemini_lite' ? 'selected' : ''}>⚡ Gemini Lite (~$0.78–$1.11/1K)</option>
                  <option value="auto" ${aiProvider === 'auto' ? 'selected' : ''}>⚖️ ডুয়াল-AI (ডিফল্ট কী → ব্যাকআপ)</option>
                  <option value="gemini" ${aiProvider === 'gemini' ? 'selected' : ''}>💎 Gemini শুধুমাত্র (নির্বাচিত মডেল)</option>
                </select>
              </div>
              <div class="fc-modal-field">
                <label for="fc-modal-default-key">🔑 ডিফল্ট প্রাথমিক কী:</label>
                <select id="fc-modal-default-key">
                  <option value="deepseek" ${defaultKeySlot === 'deepseek' ? 'selected' : ''}>🐋 DeepSeek Flash আগে (মূল)</option>
                  <option value="auto" ${defaultKeySlot === 'auto' ? 'selected' : ''}>🤖 স্বয়ংক্রিয়</option>
                  <option value="gemini" ${defaultKeySlot === 'gemini' ? 'selected' : ''}>✨ Gemini আগে</option>
                </select>
              </div>
            </div>
            <div class="fc-modal-fields-row">
              <div class="fc-modal-field">
                <label for="fc-modal-gemini-model">✨ Gemini মডেল:</label>
                <select id="fc-modal-gemini-model">
                  <option value="gemini-3.1-flash-lite" ${geminiModel === 'gemini-3.1-flash-lite' ? 'selected' : ''}>🆓 3.1 Lite ($0.25/$1.50)</option>
                  <option value="gemini-3.5-flash-lite" ${geminiModel === 'gemini-3.5-flash-lite' ? 'selected' : ''}>🆓 3.5 Lite ($0.30/$2.50)</option>
                  <option value="gemini-3-flash-preview" ${geminiModel === 'gemini-3-flash-preview' ? 'selected' : ''}>🆓 3 Flash Preview</option>
                  <option value="gemma-4-26b-a4b-it" ${geminiModel === 'gemma-4-26b-a4b-it' ? 'selected' : ''}>🆓 Gemma 4 26B</option>
                  <option value="gemma-4-31b-it" ${geminiModel === 'gemma-4-31b-it' ? 'selected' : ''}>🆓 Gemma 4 31B</option>
                  <option value="gemini-3.8-flash" ${geminiModel === 'gemini-3.8-flash' ? 'selected' : ''}>3.8 Flash ($0.75/$3.75)</option>
                  <option value="gemini-4-argon" ${geminiModel === 'gemini-4-argon' ? 'selected' : ''}>4 Argon ($2.00/$10.00)</option>
                </select>
              </div>
              <div class="fc-modal-field">
                <label for="fc-modal-deepseek-model">🐋 DeepSeek মডেল:</label>
                <select id="fc-modal-deepseek-model">
                  <option value="deepseek-flash" ${deepseekModel === 'deepseek-flash' ? 'selected' : ''}>deepseek-flash ($0.15/$0.60)</option>
                  <option value="deepseek-chat" ${deepseekModel === 'deepseek-chat' ? 'selected' : ''}>deepseek-chat (V3/EN Completion)</option>
                </select>
              </div>
            </div>
            <div id="fc-modal-cost-card" style="background: #f0fdf4; border: 1px solid #86efac; color: #166534; border-radius: 7px; padding: 6px 8px; font-size: 11px; line-height: 1.4;">হিসাব লোড হচ্ছে...</div>
            <button id="fc-modal-btn-save-ai" type="button" style="background: #0f766e; color: #fff; border: none; border-radius: 7px; padding: 6px 10px; font-size: 11.5px; font-weight: 700; cursor: pointer;">💾 ডিফল্ট কী ও মডেল সেভ করুন</button>
          </div>

          <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
            <button id="fc-modal-btn-batch-edit" type="button" style="flex:1; min-width:140px; background:#ccfbf1; color:#0f766e; border:1.5px solid #5eead4; border-radius:8px; padding:6px 10px; font-size:11.5px; font-weight:800; cursor:pointer;">📋 প্রিভিউ ও এডিট (<span id="fc-modal-batch-count">০</span>)</button>
            <button id="fc-modal-btn-flush-idb" type="button" style="background:#e0f2fe; color:#0369a1; border:1.5px solid #7dd3fc; border-radius:8px; padding:6px 10px; font-size:11px; font-weight:800; cursor:pointer;">📦 <span id="fc-modal-idb-count">০</span> ছবি • ☁️ সিঙ্ক</button>
          </div>
          <div id="fc-modal-analytics-card" style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:6px 8px; margin-bottom:8px; font-size:10.5px; color:#78350f; line-height:1.45;">📊 OCR অ্যানালিটিক্স: লোড হচ্ছে...</div>

          <div id="fc-modal-ocr-warn" style="display: none; background: #fffbeb; border: 1.5px solid #f59e0b; color: #92400e; padding: 8px 10px; border-radius: 8px; font-size: 11.5px; line-height: 1.45;"></div>

          <div id="fc-modal-loading" class="fc-loading-spinner-wrap" style="display: none; flex-direction: column; text-align: center; padding: 12px; background: linear-gradient(135deg, #f8fafc, #eff6ff); border: 1.5px solid #bfdbfe; border-radius: 10px;">
            <div class="fc-spinner"></div>
            <span id="fc-modal-loading-text" style="font-weight: 800; color: #1d4ed8; font-size: 13px; margin-top: 6px;">AI দ্বারা ডকুমেন্ট বিশ্লেষণ করা হচ্ছে... (০%)</span>
            <div class="fc-modal-progress-wrap">
              <div id="fc-modal-progress-fill" class="fc-modal-progress-fill"></div>
            </div>
            <div class="fc-modal-progress-meta">
              <span id="fc-modal-progress-stage">ধাপ: ছবি প্রস্তুত হচ্ছে</span>
              <span id="fc-modal-progress-pct">0% • 0s</span>
            </div>
          </div>

          <button id="fc-modal-btn-submit" class="fc-modal-submit-btn" style="display: none;">
            <span>⚡ যাচাই ও ফর্ম পূরণ করুন</span>
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    const closeBtn = document.getElementById('fc-modal-close-btn');
    const fileInput = document.getElementById('fc-modal-file-input');
    const btnCamera = document.getElementById('fc-modal-btn-camera');
    const btnSnap = document.getElementById('fc-modal-btn-snap');
    const btnGallery = document.getElementById('fc-modal-btn-gallery');
    const viewFinder = document.getElementById('fc-modal-viewfinder');
    const cropFrameElem = document.getElementById('fc-modal-crop-frame');
    const camHintElem = document.getElementById('fc-modal-cam-hint');
    const videoElem = document.getElementById('fc-modal-video');
    const selectMemberDocType = document.getElementById('fc-modal-doc-type');
    const docFramePills = Array.from(document.querySelectorAll('#fc-modal-doc-frame-bar .fc-modal-frame-pill'));
    window.__fcModalDocChoice = window.__fcModalDocChoice || 'auto';
    window.__fcModalFrameMode = window.__fcModalFrameMode || 'id';

    function applyModalDocumentFrameMode(docChoice, explicitFrameMode = null) {
      window.__fcModalDocChoice = docChoice || 'auto';
      if (selectMemberDocType && selectMemberDocType.value !== window.__fcModalDocChoice) {
        selectMemberDocType.value = window.__fcModalDocChoice;
      }
      if (explicitFrameMode) {
        window.__fcModalFrameMode = explicitFrameMode;
      } else if (window.__fcModalDocChoice === 'birth_certificate') {
        window.__fcModalFrameMode = 'a4';
      } else if (window.__fcModalDocChoice === 'nid') {
        window.__fcModalFrameMode = 'id';
      }
      if (viewFinder) {
        viewFinder.classList.toggle('mode-a4', window.__fcModalFrameMode === 'a4');
        viewFinder.classList.toggle('mode-id', window.__fcModalFrameMode !== 'a4');
      }
      if (camHintElem) {
        camHintElem.textContent = window.__fcModalFrameMode === 'a4'
          ? 'A4 জন্ম নিবন্ধন সনদ নীল ফ্রেমে রাখুন (বাইরের অংশ ক্রপ হবে)'
          : 'NID কার্ডটি নীল ফ্রেমের ভেতর রাখুন (বাইরের অংশ ক্রপ হবে)';
      }
      docFramePills.forEach((p) => {
        p.classList.toggle('active', p.dataset.docChoice === window.__fcModalDocChoice);
      });
    }

    docFramePills.forEach((pill) => {
      pill.addEventListener('click', () => {
        const choice = pill.dataset.docChoice || 'auto';
        const nextFrame = pill.dataset.frameMode || (choice === 'birth_certificate' ? 'a4' : (choice === 'nid' ? 'id' : window.__fcModalFrameMode));
        applyModalDocumentFrameMode(choice, nextFrame);
      });
    });
    if (selectMemberDocType) {
      selectMemberDocType.addEventListener('change', () => applyModalDocumentFrameMode(selectMemberDocType.value));
    }
    applyModalDocumentFrameMode('auto', 'id');
    const btnSubmit = document.getElementById('fc-modal-btn-submit');
    const btnTargetSelf = document.getElementById('fc-modal-target-self-btn');
    const btnTargetMember = document.getElementById('fc-modal-target-member-btn');
    const memberSelect = document.getElementById('fc-modal-member-select');
    const inputPostcode = document.getElementById('fc-modal-postcode');
    const selectVillage = document.getElementById('fc-modal-village');
    const inputNewVillage = document.getElementById('fc-modal-new-village');
    const btnAddVillage = document.getElementById('fc-modal-btn-add-village');

    btnTargetSelf.addEventListener('click', () => {
      const mainInfo = typeof getMainApplicantStoredInfo === 'function' ? getMainApplicantStoredInfo() : { stored: false };
      if (mainInfo.stored) {
        const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(`⚠️ মূল আবেদনকারী (${mainInfo.nameBn || mainInfo.nameEn || 'সদস্য ১'}${mainInfo.docNum ? ` • ID: ${mainInfo.docNum}` : ''})-এর ছবি ইতোমধ্যে স্ক্যান ও সংরক্ষিত আছে!\n\nপরবর্তী স্ক্যানগুলো স্বয়ংক্রিয়ভাবে "সদস্য ২+" ট্যাবে করা হয়।\nআপনি কি সত্যিই মূল আবেদনকারীর তথ্য পুনরায় স্ক্যান করতে চান?`)
          : true;
        if (!ok) {
          showToast('👨‍👩‍👧‍👦 সদস্য ২+ স্ক্যান মোড চালু রাখা হয়েছে!');
          return;
        }
      }
      setScanTarget('applicant', null, 1);
    });
    btnTargetMember.addEventListener('click', () => setScanTarget('member', null, 'auto'));

    const modalSelProv = document.getElementById('fc-modal-ai-provider');
    const modalSelKeySlot = document.getElementById('fc-modal-default-key');
    const modalSelGem = document.getElementById('fc-modal-gemini-model');
    const modalSelDs = document.getElementById('fc-modal-deepseek-model');
    const modalCostCard = document.getElementById('fc-modal-cost-card');
    const btnSaveModalAi = document.getElementById('fc-modal-btn-save-ai');

    window.__fcRenderModalCostCard = () => {
      if (!modalCostCard) return;
      const st = modalSelProv ? modalSelProv.value : aiProvider;
      const ks = modalSelKeySlot ? modalSelKeySlot.value : defaultKeySlot;
      const gm = modalSelGem ? modalSelGem.value : geminiModel;
      const gemSpec = MODAL_MODEL_PRICING[gm] || MODAL_MODEL_PRICING[DEFAULT_GEMINI_MODEL];
      const peak = isDeepSeekPeakUtc();
      const ds1k = peak ? 0.76 : 0.38;
      const dsIn = peak ? 0.30 : 0.15;
      const dsOut = peak ? 1.20 : 0.60;
      const stats = getSavedCostStats();
      const useDs = st === 'deepseek' || (ks === 'deepseek' && (st === 'economy' || st === 'auto'));
      const activeTxt = useDs
        ? `<b>সক্রিয়:</b> DeepSeek Flash (${peak ? '🟠 Peak' : '🟢 Off-Peak'}) • ~$${ds1k.toFixed(2)} (~৳${Math.round(ds1k * BDT_PER_USD)}) / ১,০০০ NID`
        : `<b>সক্রিয়:</b> ${gemSpec.label} • ~$${gemSpec.est1k.toFixed(2)} (~৳${Math.round(gemSpec.est1k * BDT_PER_USD)}) / ১,০০০ NID (${gemSpec.rpm} RPM)`;
      const rateTxt = `রেট/1M: ${gemSpec.label} <b>$${gemSpec.inM}/$${gemSpec.outM}</b> | DeepSeek <b>$${dsIn}/$${dsOut}</b>`;
      const lastTxt = stats.lastUsage
        ? `<br>🧾 শেষ স্ক্যান: <b>$${Number(stats.lastUsage.costUsd || 0).toFixed(5)}</b> (~৳${Number(stats.lastUsage.costBdt || 0).toFixed(3)}) • মোট: <b>$${Number(stats.totalUsd || 0).toFixed(5)}</b> (${stats.totalScans || 0} স্ক্যান)`
        : '';
      modalCostCard.innerHTML = `${activeTxt}<br>${rateTxt}${lastTxt}`;
    };

    function persistModalAiDefaults(showMsg = false) {
      if (modalSelProv) aiProvider = modalSelProv.value;
      if (modalSelKeySlot) defaultKeySlot = modalSelKeySlot.value;
      if (modalSelGem) geminiModel = modalSelGem.value;
      if (modalSelDs) deepseekModel = modalSelDs.value;
      localStorage.setItem('fc_ai_provider', aiProvider);
      localStorage.setItem('fc_default_key_slot', defaultKeySlot);
      localStorage.setItem('fc_gemini_model', geminiModel);
      localStorage.setItem('fc_deepseek_model', deepseekModel);
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
        chrome.storage.sync.set({ aiProvider, defaultKeySlot, geminiModel, deepseekModel });
      }
      window.__fcRenderModalCostCard();
      if (showMsg) showToast('✅ ডিফল্ট কী ও মডেল সেভ হয়েছে!');
    }

    [modalSelProv, modalSelKeySlot, modalSelGem, modalSelDs].forEach(el => {
      if (el) el.addEventListener('change', () => persistModalAiDefaults(false));
    });
    if (btnSaveModalAi) {
      btnSaveModalAi.addEventListener('click', () => persistModalAiDefaults(true));
    }
    const btnExtBatchEdit = document.getElementById('fc-modal-btn-batch-edit');
    if (btnExtBatchEdit) {
      btnExtBatchEdit.addEventListener('click', () => {
        const m = document.getElementById('fc-scanner-modal');
        if (m) m.style.display = 'none';
        if (typeof openPreloadedMembersModal === 'function') openPreloadedMembersModal();
      });
    }
    const btnExtFlushIdb = document.getElementById('fc-modal-btn-flush-idb');
    if (btnExtFlushIdb) {
      btnExtFlushIdb.addEventListener('click', async () => {
        btnExtFlushIdb.disabled = true;
        if (typeof flushOfflineBackupQueue === 'function') await flushOfflineBackupQueue(true);
        if (typeof refreshExtOfflineCacheUi === 'function') await refreshExtOfflineCacheUi();
        btnExtFlushIdb.disabled = false;
      });
    }
    window.__fcRenderModalCostCard();

    if (memberSelect) {
      memberSelect.addEventListener('change', (e) => {
        confirmedExtRescanSlotKey = '';
        const val = e.target.value;
        const badge = document.getElementById('fc-modal-member-badge');
        if (val === 'new') {
          activeScanTarget.card = null;
          activeScanTarget.index = 'new';
          if (badge) badge.textContent = 'টার্গেট: নতুন সদস্য';
        } else if (val === 'auto') {
          activeScanTarget.card = null;
          activeScanTarget.index = 'auto';
          if (badge) badge.textContent = 'পরবর্তী খালি সদস্য কার্ড';
        } else if (val.startsWith('pre_')) {
          const pIdx = parseInt(val.slice(4), 10);
          activeScanTarget.card = null;
          activeScanTarget.index = val;
          if (badge) badge.textContent = `সদস্য - ${toBnDigits(pIdx + 2)} নির্দিষ্ট`;
        } else {
          const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
          const idx = parseInt(val, 10);
          activeScanTarget.card = cards[idx - 1] || null;
          activeScanTarget.index = idx;
          if (badge) badge.textContent = `সদস্য - ${toBnDigits(idx)} নির্দিষ্ট`;
        }
        if (typeof updateExtMemberRescanWarningBanner === 'function') updateExtMemberRescanWarningBanner();
      });
    }

    const selectModalWard = document.getElementById('fc-modal-ward');
    if (selectModalWard) {
      selectModalWard.addEventListener('change', () => {
        const cfg = saveAddressConfig({ ward: selectModalWard.value });
        handleSection4Address({ force: true });
        updateSummaryBadge(true);
        showToast(`✅ ${cfg.ward} নির্বাচন ও ফর্মে বসানো হয়েছে!`);
      });
    }
    const btnModalLockWard = document.getElementById('fc-modal-btn-lock-ward');
    if (btnModalLockWard) {
      btnModalLockWard.addEventListener('click', () => {
        const cur = getSavedAddressConfig();
        const nextLock = !cur.wardLocked;
        const cfg = saveAddressConfig({
          ward: selectModalWard?.value || cur.ward,
          wardLocked: nextLock,
          ...(cur.addressLocked && !nextLock ? { addressLocked: false } : {})
        });
        handleSection4Address({ force: true });
        updateSummaryBadge(true);
        showToast(cfg.wardLocked ? `🔒 ${cfg.ward} লক করা হয়েছে!` : '🔓 ওয়ার্ড আনলক করা হয়েছে!');
      });
    }
    const btnModalLockAddr = document.getElementById('fc-modal-btn-lock-addr');
    if (btnModalLockAddr) {
      btnModalLockAddr.addEventListener('click', () => {
        const cur = getSavedAddressConfig();
        const nextLock = !cur.addressLocked;
        const cfg = saveAddressConfig({
          ward: selectModalWard?.value || cur.ward,
          postcode: inputPostcode?.value || cur.postcode,
          village: selectVillage?.value || cur.village,
          addressLocked: nextLock
        });
        handleSection4Address({ force: true });
        updateSummaryBadge(true);
        showToast(cfg.addressLocked ? `🔒 ঠিকানা ও ওয়ার্ড লক করা হয়েছে (${cfg.ward} · ${cfg.village})!` : '🔓 ঠিকানা ও ওয়ার্ড আনলক করা হয়েছে!');
      });
    }
    if (inputPostcode) {
      inputPostcode.addEventListener('change', () => {
        const cfg = saveAddressConfig({ postcode: inputPostcode.value });
        handleSection4Address({ force: true });
        updateSummaryBadge(true);
        showToast(`✅ পোস্ট কোড ${toBnDigits(cfg.postcode)} সেভ ও ফর্মে বসানো হয়েছে!`);
      });
    }
    if (selectVillage) {
      selectVillage.addEventListener('change', () => {
        const cfg = saveAddressConfig({ village: selectVillage.value });
        handleSection4Address({ force: true });
        updateSummaryBadge(true);
        showToast(`✅ গ্রাম "${cfg.village}" সেট ও ফর্মে বসানো হয়েছে!`);
      });
    }
    const modalVillageChips = document.getElementById('fc-modal-village-chips');
    if (modalVillageChips) {
      modalVillageChips.addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-modal-del-v]');
        if (delBtn) {
          e.stopPropagation();
          const targetV = delBtn.getAttribute('data-modal-del-v');
          saveAddressConfig({ removeVillage: targetV });
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`🗑️ গ্রাম "${targetV}" তালিকা থেকে সরানো হয়েছে।`);
          return;
        }
        const pick = e.target.closest('[data-modal-pick-v]');
        if (pick) {
          const cur = getSavedAddressConfig();
          if (cur.addressLocked) {
            showToast(`🔒 ঠিকানা লক করা আছে (${cur.ward} · ${cur.village}) — আগে আনলক করুন।`);
            return;
          }
          const chosen = pick.getAttribute('data-modal-pick-v');
          saveAddressConfig({ village: chosen });
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`✅ গ্রাম "${chosen}" সেট ও ফর্মে বসানো হয়েছে!`);
        }
      });
    }
    function addNewModalVillageExt() {
      const newName = inputNewVillage?.value.trim();
      if (!newName) return;
      const cfg = saveAddressConfig({ addVillage: newName });
      handleSection4Address({ force: true });
      updateSummaryBadge(true);
      if (inputNewVillage) inputNewVillage.value = '';
      showToast(`✅ গ্রাম "${cfg.village}" যোগ করা হয়েছে এবং ফর্মে বসানো হলো!`);
    }
    if (btnAddVillage) btnAddVillage.addEventListener('click', addNewModalVillageExt);
    if (inputNewVillage) {
      inputNewVillage.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addNewModalVillageExt(); }
      });
    }

    const modalS5MfsSel = document.getElementById('fc-modal-s5-mfs');
    const modalS5TrSel = document.getElementById('fc-modal-s5-training');
    const modalS5TransSel = document.getElementById('fc-modal-s5-trans');
    const modalS5AbroadSel = document.getElementById('fc-modal-s5-abroad');
    const modalS5AutoCb = document.getElementById('fc-modal-s5-autofill');
    const modalS5ApplyBtn = document.getElementById('fc-modal-btn-apply-s5');
    const modalS5JumpBtn = document.getElementById('fc-modal-btn-jump-s5');
    updateModalSection5Controls();
    if (modalS5MfsSel) {
      modalS5MfsSel.addEventListener('change', () => {
        const next = saveSection5Config({ mfsAccount: modalS5MfsSel.value });
        if (typeof autoFillSection5Defaults === 'function') autoFillSection5Defaults({ force: true, overrides: { mfs: next.mfsAccount } });
        showToast(`✅ স্টেপ ৫ ডিফল্ট এমএফএস "${next.mfsAccount}" সেভ হয়েছে!`);
      });
    }
    if (modalS5TrSel) {
      modalS5TrSel.addEventListener('change', () => {
        const next = saveSection5Config({ training: modalS5TrSel.value });
        if (typeof autoFillSection5Defaults === 'function') autoFillSection5Defaults({ force: true, overrides: { training: next.training } });
        showToast(`✅ স্টেপ ৫ প্রশিক্ষণ ডিফল্ট "${next.training}" সেভ হয়েছে!`);
      });
    }
    if (modalS5TransSel) {
      modalS5TransSel.addEventListener('change', () => {
        const next = saveSection5Config({ transCount: modalS5TransSel.value });
        if (typeof autoFillSection5Defaults === 'function') autoFillSection5Defaults({ force: true, overrides: { trans: next.transCount } });
        showToast(`✅ স্টেপ ৫ হিজড়া সংখ্যা ডিফল্ট "${next.transCount}" সেভ হয়েছে!`);
      });
    }
    if (modalS5AbroadSel) {
      modalS5AbroadSel.addEventListener('change', () => {
        const next = saveSection5Config({ abroadDefault: modalS5AbroadSel.value });
        if (typeof autoFillSection5Defaults === 'function') {
          autoFillSection5Defaults({ force: true, overrides: { abroadMale: next.abroadDefault, abroadFemale: next.abroadDefault, abroadTrans: next.abroadDefault } });
        }
        showToast(`✅ স্টেপ ৫ প্রবাসী ডিফল্ট "${next.abroadDefault}" সেভ হয়েছে!`);
      });
    }
    if (modalS5AutoCb) {
      modalS5AutoCb.addEventListener('change', () => {
        saveSection5Config({ autoFill: modalS5AutoCb.checked });
        if (modalS5AutoCb.checked && typeof autoFillSection5Defaults === 'function') autoFillSection5Defaults();
      });
    }
    if (modalS5JumpBtn) {
      modalS5JumpBtn.addEventListener('click', () => {
        closeScannerModal();
        if (typeof jumpToPortalSection === 'function') jumpToPortalSection('3');
      });
    }
    if (modalS5ApplyBtn) {
      modalS5ApplyBtn.addEventListener('click', async () => {
        const s5Panel = document.querySelector('[data-family-card-tab="3"]');
        if (s5Panel && !isPanelActiveVisible(s5Panel) && typeof jumpToPortalSection === 'function') {
          closeScannerModal();
          jumpToPortalSection('3');
          await new Promise(r => setTimeout(r, 150));
        }
        if (typeof autoFillSection5Defaults === 'function') {
          const res = await autoFillSection5Defaults({ force: true });
          updateModalSection5Controls();
          showToast(res && res.panel ? '✅ স্টেপ ৫-এ ডিফল্ট মান বসানো হয়েছে!' : 'ℹ️ স্টেপ ৫ প্যানেল খুললে অটো-ফিল হবে।');
        }
      });
    }

    closeBtn.addEventListener('click', closeScannerModal);
    const hdrChatBtn = document.getElementById('fc-modal-hdr-chat');
    if (hdrChatBtn) {
      hdrChatBtn.addEventListener('click', () => {
        closeScannerModal();
        openChatModal();
      });
    }
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeScannerModal();
    });

    btnCamera.addEventListener('click', async () => {
      if (activeScanTarget?.type === 'member' && typeof confirmMemberRescanIfNeeded === 'function' && !confirmMemberRescanIfNeeded()) return;
      try {
        if (activeMediaStream) stopLiveCamera();
        const candidates = [
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } }, audio: false },
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
          { video: { facingMode: 'environment' }, audio: false },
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
        activeMediaStream = stream;
        if (videoElem) videoElem.srcObject = activeMediaStream;
        applyModalDocumentFrameMode(window.__fcModalDocChoice, window.__fcModalFrameMode);
        if (viewFinder) viewFinder.style.display = 'flex';
        const previewWrap = document.getElementById('fc-modal-preview-wrap');
        if (previewWrap) previewWrap.style.display = 'none';
        btnCamera.style.display = 'none';
        if (btnSnap) btnSnap.style.display = 'flex';
      } catch (err) {
        console.warn('[FamilyCard Extension] WebRTC camera denied/unavailable, falling back to file input:', err);
        fileInput.click();
      }
    });

    function playExtFeedbackTone(kind = 'ok') {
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
        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.15);
        setTimeout(() => { try { ctx.close(); } catch (_) {} }, 220);
      } catch (_) {}
    }

    let extBurstModeActive = false;
    const extBurstQueue = [];
    let extBurstWorkersRunning = 0;
    let extBurstTotal = 0;
    let extBurstDone = 0;
    let extBurstOk = 0;
    const btnExtBurst = document.getElementById('fc-modal-btn-burst');
    const extBurstStatusEl = document.getElementById('fc-modal-burst-status');

    function updateExtBurstUi() {
      if (btnExtBurst) {
        btnExtBurst.style.background = extBurstModeActive ? '#0f766e' : '';
        btnExtBurst.style.color = extBurstModeActive ? '#fff' : '';
      }
      if (extBurstStatusEl) {
        if (extBurstModeActive || extBurstWorkersRunning > 0 || extBurstQueue.length > 0) {
          extBurstStatusEl.style.display = 'block';
          extBurstStatusEl.textContent = `🚀 ব্যাচ স্ক্যান ${extBurstModeActive ? 'চালু' : 'সম্পন্ন হচ্ছে'}: ${toBnDigits(extBurstDone)}/${toBnDigits(extBurstTotal)} (সফল: ${toBnDigits(extBurstOk)} • বাকি: ${toBnDigits(extBurstQueue.length)})`;
        } else if (extBurstTotal > 0) {
          extBurstStatusEl.style.display = 'block';
          extBurstStatusEl.textContent = `✅ ব্যাচ স্ক্যান সম্পন্ন: ${toBnDigits(extBurstOk)}/${toBnDigits(extBurstTotal)} জন সদস্য যুক্ত হয়েছে!`;
        } else {
          extBurstStatusEl.style.display = 'none';
        }
      }
    }

    function runExtBurstWorker() {
      if (extBurstWorkersRunning >= 2 || extBurstQueue.length === 0) return;
      extBurstWorkersRunning++;
      updateExtBurstUi();
      const stepNext = () => {
        const job = extBurstQueue.shift();
        if (!job) {
          extBurstWorkersRunning--;
          updateExtBurstUi();
          if (extBurstWorkersRunning === 0 && extBurstQueue.length === 0 && typeof handleSection8Members === 'function') {
            handleSection8Members({ force: true });
          }
          return;
        }
        chrome.runtime.sendMessage({
          action: 'ocr_nid_direct',
          imageBase64: job.dataUrl,
          mimeType: 'image/jpeg',
          docType: job.docChoice || 'auto',
          aiProvider,
          defaultKeySlot,
          geminiModel,
          deepseekModel,
          apiKey: geminiApiKey,
          deepseekApiKey
        }, (response) => {
          extBurstDone++;
          try {
            if (!chrome.runtime.lastError && response?.success && response?.data) {
              const d = normalizeApplicantPayload({ ...response.data, family_id: scrapeFamilyId() || '' });
              if (d && d.doc_type !== 'unknown' && (d.name_bn || d.name_en || d.doc_number)) {
                if (typeof applyLearnedOcrCorrections === 'function') applyLearnedOcrCorrections(d);
                const dup = typeof findDuplicateMemberMatch === 'function' ? findDuplicateMemberMatch(d, {}) : { matched: false };
                if (dup && dup.matched) {
                  playExtFeedbackTone('dup');
                  showToast(`🚫 ব্যাচ ডুপ্লিকেট এড়ানো হয়েছে: ${d.name_bn || d.doc_number}`);
                } else {
                  const appSigs = typeof getApplicantProfileSignals === 'function' ? getApplicantProfileSignals() : {};
                  const exPre = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
                  d.relationship = typeof inferSmartMemberRelation === 'function' ? inferSmartMemberRelation(d, appSigs, exPre) : (d.relation_suggestion || 'অন্যান্য');
                  if (typeof upsertPreloadedFamilyMember === 'function') {
                    upsertPreloadedFamilyMember({
                      relation: d.relationship || 'অন্যান্য',
                      nameBn: d.name_bn || '',
                      nameEn: d.name_en || '',
                      docType: d.doc_type || 'nid',
                      docNum: d.doc_number || d.nid_number || d.birth_reg_no || '',
                      dob: d.dob || '',
                      gender: d.gender || '',
                      fatherBn: d.father_name_bn || '',
                      motherBn: d.mother_name_bn || '',
                      maritalStatus: d.marital_status || d.marital_status_suggestion || '',
                      religion: d.religion || 'ইসলাম',
                      safetyNet: d.safety_net || 'না',
                      govCardType: d.gov_card_type || ''
                    }, { rejectDuplicate: true });
                  }
                  if (typeof saveOfflineScanImage === 'function') {
                    saveOfflineScanImage({ fid: scrapeFamilyId() || d.doc_number || 'burst', docNum: d.doc_number || '', targetType: 'member', memberName: d.name_bn || d.name_en || '', ocrProvider: d.ocr_model_used || '', dataUrl: job.dataUrl }).catch(() => {});
                  }
                  extBurstOk++;
                  playExtFeedbackTone('ok');
                  if (typeof updateMemberSelectDropdown === 'function') updateMemberSelectDropdown('auto');
                  showToast(`✅ ব্যাচ সদস্য যুক্ত: ${d.name_bn || d.doc_number} (${d.relationship || 'অন্যান্য'})`);
                }
              }
            } else {
              playExtFeedbackTone('warn');
            }
          } catch (_) {}
          updateExtBurstUi();
          stepNext();
        });
      };
      stepNext();
    }

    if (btnExtBurst) {
      btnExtBurst.addEventListener('click', () => {
        extBurstModeActive = !extBurstModeActive;
        if (extBurstModeActive) {
          if (typeof setScanTarget === 'function') setScanTarget('member', null, 'auto');
          const vf = document.getElementById('fc-modal-viewfinder');
          if (vf && vf.style.display === 'none' && btnCamera) btnCamera.click();
          showToast('🚀 ব্যাচ স্ক্যান চালু! পরপর সদস্যদের কার্ড তুলুন।');
        }
        updateExtBurstUi();
      });
    }

    function captureCroppedModalCameraFrame(videoEl, frameEl, frameMode = 'id', quality = 0.86) {
      const natW = videoEl.videoWidth;
      const natH = videoEl.videoHeight;
      if (!natW || !natH) return null;

      const vRect = videoEl.getBoundingClientRect();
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

      const maxDim = frameMode === 'a4' ? 1920 : 1440;
      const downScale = Math.min(1, maxDim / Math.max(sw, sh));
      const outW = Math.max(1, Math.round(sw * downScale));
      const outH = Math.max(1, Math.round(sh * downScale));

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if ('filter' in ctx) ctx.filter = 'contrast(1.10) brightness(1.03) saturate(1.04)';
      ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, outW, outH);
      if (typeof window !== 'undefined' && typeof assessCanvasImageQuality === 'function') {
        window.__fcLastCapturedImageMeta = assessCanvasImageQuality(ctx, outW, outH);
      }
      return canvas.toDataURL('image/jpeg', quality);
    }

    let currentCompressedBase64 = null;

    if (btnSnap) {
      btnSnap.addEventListener('click', () => {
        if (!videoElem || !videoElem.videoWidth) {
          alert('ক্যামেরা প্রস্তুত নয়, অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন।');
          return;
        }
        currentCompressedBase64 = captureCroppedModalCameraFrame(videoElem, cropFrameElem, window.__fcModalFrameMode, 0.86);
        if (!currentCompressedBase64) return;
        if (extBurstModeActive) {
          extBurstTotal++;
          extBurstQueue.push({
            dataUrl: currentCompressedBase64,
            docChoice: document.getElementById('fc-modal-doc-type')?.value || 'auto'
          });
          const previewWrapB = document.getElementById('fc-modal-preview-wrap');
          const imgPreviewB = document.getElementById('fc-modal-img-preview');
          if (imgPreviewB) imgPreviewB.src = currentCompressedBase64;
          if (previewWrapB) previewWrapB.style.display = 'flex';
          playExtFeedbackTone('ok');
          updateExtBurstUi();
          showToast(`📸 কার্ড #${toBnDigits(extBurstTotal)} কিউতে যুক্ত হয়েছে!`);
          runExtBurstWorker();
          runExtBurstWorker();
          return;
        }
        stopLiveCamera();

        const previewWrap = document.getElementById('fc-modal-preview-wrap');
        const imgPreview = document.getElementById('fc-modal-img-preview');
        if (imgPreview) imgPreview.src = currentCompressedBase64;
        if (previewWrap) previewWrap.style.display = 'flex';
        btnCamera.textContent = '🔄 পুনরায় ছবি তুলুন';
        triggerModalOCR(currentCompressedBase64);
      });
    }

    if (btnGallery) {
      btnGallery.addEventListener('click', () => {
        if (activeScanTarget?.type === 'member' && typeof confirmMemberRescanIfNeeded === 'function' && !confirmMemberRescanIfNeeded()) return;
        stopLiveCamera();
        fileInput.click();
      });
    }

    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (typeof window !== 'undefined') window.__fcLastCapturedImageMeta = null;

      const previewWrap = document.getElementById('fc-modal-preview-wrap');
      const imgPreview = document.getElementById('fc-modal-img-preview');

      try {
        const maxDim = window.__fcModalFrameMode === 'a4' ? 1920 : 1440;
        currentCompressedBase64 = await compressImageFile(file, maxDim, 0.86);
        if (String(currentCompressedBase64).startsWith('data:application/pdf')) {
          if (imgPreview) {
            imgPreview.removeAttribute('src');
            imgPreview.alt = `📄 PDF: ${file.name || 'document.pdf'}`;
          }
        } else if (imgPreview) {
          imgPreview.src = currentCompressedBase64;
        }
        previewWrap.style.display = 'flex';
        btnCamera.textContent = '🔄 পুনরায় ছবি তুলুন';
        triggerModalOCR(currentCompressedBase64);
      } catch (err) {
        alert('ছবি প্রসেস করতে ব্যর্থ: ' + err.message);
      } finally {
        fileInput.value = '';
      }
    });

    btnSubmit.addEventListener('click', () => {
      if (currentCompressedBase64) {
        triggerModalOCR(currentCompressedBase64);
      }
    });
  }

  function stopLiveCamera() {
    if (activeMediaStream) {
      activeMediaStream.getTracks().forEach(t => t.stop());
      activeMediaStream = null;
    }
    const vf = document.getElementById('fc-modal-viewfinder');
    const snap = document.getElementById('fc-modal-btn-snap');
    const cam = document.getElementById('fc-modal-btn-camera');
    if (vf) vf.style.display = 'none';
    if (snap) snap.style.display = 'none';
    if (cam) cam.style.display = 'flex';
  }

  function getSavedAddressConfig() {
    const normWard = (raw, fb = 'ওয়ার্ড নং ০৭') => {
      const s = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!s) return fb;
      const d = normalizeDigits(s).replace(/[^0-9]/g, '');
      const n = d ? Number(d) : NaN;
      if (Number.isFinite(n) && n >= 1 && n <= 9) {
        const bnTwo = String(n).padStart(2, '0').replace(/\d/g, (ch) => '০১২৩৪৫৬৭৮৯'[Number(ch)]);
        return `ওয়ার্ড নং ${bnTwo}`;
      }
      return s;
    };
    const rawList = safeJsonParse(localStorage.getItem('fc_village_list'), ['বসাকুষ্টিয়া', 'কলিমহর', 'চর কলিমহর']);
    const seen = new Set();
    const villages = [];
    (Array.isArray(rawList) && rawList.length ? rawList : ['বসাকুষ্টিয়া', 'কলিমহর', 'চর কলিমহর']).forEach((v) => {
      const clean = String(v || '').replace(/\s+/g, ' ').trim();
      if (clean && !seen.has(clean)) { seen.add(clean); villages.push(clean); }
    });
    if (villages.length === 0) villages.push('বসাকুষ্টিয়া');
    savedVillageList = villages;
    const rawDef = String(localStorage.getItem('fc_default_village') || '').trim();
    savedDefaultVillage = (rawDef && villages.includes(rawDef)) ? rawDef : villages[0];
    const rawPost = normalizeDigits(localStorage.getItem('fc_default_postcode') || '7721').replace(/[^0-9]/g, '');
    savedPostcode = rawPost || '7721';
    const rawPermSame = localStorage.getItem('fc_s4_perm_same_default');
    const permSameDefault = rawPermSame === null ? true : rawPermSame !== 'false';
    const baseAddr = { division: 'ঢাকা', district: 'রাজবাড়ী', areaType: 'উপজেলা', upazila: 'পাংশা', subLocation: 'ইউনিয়ন', union: 'কলিমহর', ward: 'ওয়ার্ড নং ০৭' };
    const savedArea = safeJsonParse(localStorage.getItem('fc_s4_address_defaults'), null);
    const mergedArea = {
      division: (savedArea && savedArea.division) || baseAddr.division,
      district: (savedArea && savedArea.district) || baseAddr.district,
      areaType: (savedArea && savedArea.areaType) || baseAddr.areaType,
      upazila: (savedArea && savedArea.upazila) || baseAddr.upazila,
      subLocation: (savedArea && savedArea.subLocation) || baseAddr.subLocation,
      union: (savedArea && savedArea.union) || baseAddr.union,
      ward: normWard((savedArea && savedArea.ward) || baseAddr.ward, baseAddr.ward)
    };
    const addressLockedRaw = localStorage.getItem('fc_s4_address_locked') === 'true';
    const savedLockedAddr = addressLockedRaw ? safeJsonParse(localStorage.getItem('fc_s4_locked_address'), null) : null;
    const addressLocked = Boolean(addressLockedRaw && savedLockedAddr && typeof savedLockedAddr === 'object');
    const wardLockedRaw = localStorage.getItem('fc_s4_ward_locked') === 'true';
    const savedLockedWard = wardLockedRaw ? normWard(localStorage.getItem('fc_s4_locked_ward') || '', mergedArea.ward) : '';
    const wardLocked = Boolean(addressLocked || (wardLockedRaw && savedLockedWard));
    const effective = addressLocked
      ? {
          division: String(savedLockedAddr.division || mergedArea.division).trim(),
          district: String(savedLockedAddr.district || mergedArea.district).trim(),
          areaType: String(savedLockedAddr.areaType || mergedArea.areaType).trim(),
          upazila: String(savedLockedAddr.upazila || mergedArea.upazila).trim(),
          subLocation: String(savedLockedAddr.subLocation || mergedArea.subLocation).trim(),
          union: String(savedLockedAddr.union || mergedArea.union).trim(),
          ward: normWard(savedLockedAddr.ward || mergedArea.ward, mergedArea.ward),
          postcode: normalizeDigits(savedLockedAddr.postcode || savedPostcode).replace(/[^0-9]/g, '') || savedPostcode,
          village: String(savedLockedAddr.village || savedDefaultVillage).replace(/\s+/g, ' ').trim() || savedDefaultVillage
        }
      : {
          ...mergedArea,
          ward: wardLocked ? savedLockedWard : mergedArea.ward,
          postcode: savedPostcode,
          village: savedDefaultVillage
        };
    if (effective.village && !villages.includes(effective.village)) villages.unshift(effective.village);
    return {
      ...effective,
      villages: savedVillageList,
      permSameDefault,
      wardLocked,
      lockedWard: wardLocked ? effective.ward : '',
      addressLocked,
      lockedAddress: addressLocked ? { ...effective } : null
    };
  }

  function saveAddressConfig({ postcode = null, village = null, addVillage = null, removeVillage = null, permSameDefault = null, division = null, district = null, areaType = null, upazila = null, subLocation = null, union = null, ward = null, wardLocked = null, addressLocked = null } = {}) {
    const normWard = (raw, fb = 'ওয়ার্ড নং ০৭') => {
      const s = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!s) return fb;
      const d = normalizeDigits(s).replace(/[^0-9]/g, '');
      const n = d ? Number(d) : NaN;
      if (Number.isFinite(n) && n >= 1 && n <= 9) {
        const bnTwo = String(n).padStart(2, '0').replace(/\d/g, (ch) => '০১২৩৪৫৬৭৮৯'[Number(ch)]);
        return `ওয়ার্ড নং ${bnTwo}`;
      }
      return s;
    };
    const cfg = getSavedAddressConfig();
    let list = [...cfg.villages];
    let defV = cfg.village;
    let defP = cfg.postcode;
    let permSame = cfg.permSameDefault;
    let nextAddrLocked = cfg.addressLocked;
    let nextWardLocked = cfg.wardLocked;

    if (typeof addressLocked === 'boolean') {
      nextAddrLocked = addressLocked;
      if (!addressLocked) {
        localStorage.setItem('fc_s4_address_locked', 'false');
        try { localStorage.removeItem('fc_s4_locked_address'); } catch (_) {}
        if (wardLocked === null) {
          nextWardLocked = false;
          localStorage.setItem('fc_s4_ward_locked', 'false');
          try { localStorage.removeItem('fc_s4_locked_ward'); } catch (_) {}
        }
      }
    }
    const allowAddrEdit = !nextAddrLocked || addressLocked === true;
    const allowWardEdit = allowAddrEdit && (!nextWardLocked || wardLocked === true || addressLocked === true);

    const areaFields = {
      division: allowAddrEdit && division !== null && division !== undefined ? (String(division).trim() || cfg.division) : cfg.division,
      district: allowAddrEdit && district !== null && district !== undefined ? (String(district).trim() || cfg.district) : cfg.district,
      areaType: allowAddrEdit && areaType !== null && areaType !== undefined ? (String(areaType).trim() || cfg.areaType) : cfg.areaType,
      upazila: allowAddrEdit && upazila !== null && upazila !== undefined ? (String(upazila).trim() || cfg.upazila) : cfg.upazila,
      subLocation: allowAddrEdit && subLocation !== null && subLocation !== undefined ? (String(subLocation).trim() || cfg.subLocation) : cfg.subLocation,
      union: allowAddrEdit && union !== null && union !== undefined ? (String(union).trim() || cfg.union) : cfg.union,
      ward: allowWardEdit && ward !== null && ward !== undefined ? normWard(ward, cfg.ward) : cfg.ward
    };
    if ([division, district, areaType, upazila, subLocation, union, ward].some(x => x !== null && x !== undefined)) {
      localStorage.setItem('fc_s4_address_defaults', JSON.stringify(areaFields));
    }

    if (allowAddrEdit && postcode !== null && postcode !== undefined) {
      const cleanP = normalizeDigits(String(postcode)).replace(/[^0-9]/g, '').slice(0, 6);
      if (cleanP) defP = cleanP;
      localStorage.setItem('fc_default_postcode', defP);
    }
    if (addVillage) {
      const cleanV = String(addVillage).replace(/\s+/g, ' ').trim();
      if (cleanV) {
        if (!list.includes(cleanV)) list.push(cleanV);
        localStorage.setItem('fc_village_list', JSON.stringify(list));
        if (allowAddrEdit) {
          defV = cleanV;
          localStorage.setItem('fc_default_village', defV);
        }
      }
    }
    if (removeVillage) {
      const cleanR = String(removeVillage).replace(/\s+/g, ' ').trim();
      if (list.length > 1 && !(nextAddrLocked && cleanR === defV)) {
        list = list.filter(v => v !== cleanR);
        localStorage.setItem('fc_village_list', JSON.stringify(list));
        if (defV === cleanR) {
          defV = list[0];
          localStorage.setItem('fc_default_village', defV);
        }
      }
    }
    if (allowAddrEdit && village !== null && village !== undefined) {
      const cleanSel = String(village).replace(/\s+/g, ' ').trim();
      if (cleanSel) {
        if (!list.includes(cleanSel)) {
          list.push(cleanSel);
          localStorage.setItem('fc_village_list', JSON.stringify(list));
        }
        defV = cleanSel;
        localStorage.setItem('fc_default_village', defV);
      }
    }
    if (typeof permSameDefault === 'boolean') {
      permSame = permSameDefault;
      localStorage.setItem('fc_s4_perm_same_default', permSame ? 'true' : 'false');
    }
    if (addressLocked === true) {
      const lockedSnap = { ...areaFields, postcode: defP, village: defV };
      localStorage.setItem('fc_s4_address_defaults', JSON.stringify(areaFields));
      localStorage.setItem('fc_s4_address_locked', 'true');
      localStorage.setItem('fc_s4_locked_address', JSON.stringify(lockedSnap));
      localStorage.setItem('fc_s4_ward_locked', 'true');
      localStorage.setItem('fc_s4_locked_ward', areaFields.ward);
      nextAddrLocked = true;
      nextWardLocked = true;
    } else if (typeof wardLocked === 'boolean') {
      nextWardLocked = wardLocked;
      if (wardLocked) {
        localStorage.setItem('fc_s4_ward_locked', 'true');
        localStorage.setItem('fc_s4_locked_ward', areaFields.ward);
      } else {
        localStorage.setItem('fc_s4_ward_locked', 'false');
        try { localStorage.removeItem('fc_s4_locked_ward'); } catch (_) {}
      }
    }
    savedVillageList = list;
    savedDefaultVillage = defV;
    savedPostcode = defP;
    updateModalVillageSelect();
    return {
      ...areaFields,
      postcode: defP,
      village: defV,
      villages: list,
      permSameDefault: permSame,
      wardLocked: nextWardLocked,
      lockedWard: nextWardLocked ? areaFields.ward : '',
      addressLocked: nextAddrLocked,
      lockedAddress: nextAddrLocked ? { ...areaFields, postcode: defP, village: defV } : null
    };
  }

  function updateModalVillageSelect() {
    const sel = document.getElementById('fc-modal-village');
    const inpPost = document.getElementById('fc-modal-postcode');
    const selWard = document.getElementById('fc-modal-ward');
    const btnLockWard = document.getElementById('fc-modal-btn-lock-ward');
    const btnLockAddr = document.getElementById('fc-modal-btn-lock-addr');
    const cfg = getSavedAddressConfig();
    const { postcode, village, villages, ward, wardLocked, addressLocked } = cfg;
    if (inpPost && inpPost.value !== postcode) inpPost.value = postcode;
    if (inpPost) inpPost.disabled = Boolean(addressLocked);
    if (sel) {
      sel.innerHTML = villages.map(v => `<option value="${escapeHtml(v)}" ${v === village ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('');
      sel.disabled = Boolean(addressLocked);
    }
    if (selWard) {
      const wardOpts = ['ওয়ার্ড নং ০১','ওয়ার্ড নং ০২','ওয়ার্ড নং ০৩','ওয়ার্ড নং ০৪','ওয়ার্ড নং ০৫','ওয়ার্ড নং ০৬','ওয়ার্ড নং ০৭','ওয়ার্ড নং ০৮','ওয়ার্ড নং ০৯'];
      if (ward && !wardOpts.includes(ward)) wardOpts.push(ward);
      selWard.innerHTML = wardOpts.map(w => `<option value="${escapeHtml(w)}" ${w === ward ? 'selected' : ''}>${escapeHtml(w)}</option>`).join('');
      selWard.value = ward || 'ওয়ার্ড নং ০৭';
      selWard.disabled = Boolean(wardLocked || addressLocked);
    }
    if (btnLockWard) {
      btnLockWard.textContent = wardLocked ? `🔓 ওয়ার্ড আনলক (${ward})` : '🔒 ওয়ার্ড লক করুন';
      btnLockWard.style.background = wardLocked ? '#dcfce7' : '#fff';
      btnLockWard.style.borderColor = wardLocked ? '#16a34a' : '#cbd5e1';
      btnLockWard.style.color = wardLocked ? '#166534' : '#0f172a';
    }
    if (btnLockAddr) {
      btnLockAddr.textContent = addressLocked ? `🔓 ঠিকানা আনলক (${ward} · ${village})` : '🔒 ঠিকানা ও ওয়ার্ড লক করুন';
      btnLockAddr.style.background = addressLocked ? '#dcfce7' : '#fff';
      btnLockAddr.style.borderColor = addressLocked ? '#16a34a' : '#cbd5e1';
      btnLockAddr.style.color = addressLocked ? '#166534' : '#0f172a';
    }
    const validPill = document.getElementById('fc-modal-addr-valid-pill');
    if (validPill) {
      const okPost = /^\d{4}$/.test(postcode);
      const lockBadge = addressLocked ? '🔒 ঠিকানা লক • ' : (wardLocked ? '🔒 ওয়ার্ড লক • ' : '');
      validPill.textContent = okPost
        ? `${lockBadge}📮 ${toBnDigits(postcode)} • ${ward || 'ওয়ার্ড নং ০৭'} • ${village}`
        : `⚠️ ৪ সংখ্যার পোস্ট কোড দিন`;
      validPill.style.color = okPost ? '#15803d' : '#b45309';
    }
    const chipsWrap = document.getElementById('fc-modal-village-chips');
    if (chipsWrap) {
      chipsWrap.innerHTML = villages.map((v) => {
        const isAct = v === village;
        const canDel = villages.length > 1 && !(addressLocked && v === village);
        const delBtn = canDel
          ? `<button type="button" class="fc-s4-vdel" data-modal-del-v="${escapeHtml(v)}" title="মুছুন">✕</button>`
          : '';
        return `<span class="fc-s4-vchip ${isAct ? 'active' : ''}" data-modal-pick-v="${escapeHtml(v)}">🏠 ${escapeHtml(v)}${delBtn}</span>`;
      }).join('');
    }
  }

  function getSavedSection5Config() {
    return {
      transCount: localStorage.getItem('fc_s5_default_trans') || '০',
      training: localStorage.getItem('fc_s5_default_training') || 'না',
      mfsAccount: localStorage.getItem('fc_s5_default_mfs') || 'নগদ',
      abroadDefault: localStorage.getItem('fc_s5_default_abroad') || '০',
      autoFill: localStorage.getItem('fc_s5_auto_fill') !== '0'
    };
  }

  function saveSection5Config(partial = {}) {
    if (partial.transCount !== undefined) localStorage.setItem('fc_s5_default_trans', String(partial.transCount).trim() || '০');
    if (partial.training !== undefined) localStorage.setItem('fc_s5_default_training', String(partial.training).trim() || 'না');
    if (partial.mfsAccount !== undefined) localStorage.setItem('fc_s5_default_mfs', String(partial.mfsAccount).trim() || 'নগদ');
    if (partial.abroadDefault !== undefined) localStorage.setItem('fc_s5_default_abroad', String(partial.abroadDefault).trim() || '০');
    if (partial.autoFill !== undefined) localStorage.setItem('fc_s5_auto_fill', partial.autoFill ? '1' : '0');
    const next = getSavedSection5Config();
    if (!partial._fromPopup && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
      chrome.storage.sync.set({
        s5MfsAccount: next.mfsAccount,
        s5Training: next.training,
        s5TransCount: next.transCount,
        s5AbroadDefault: next.abroadDefault,
        s5AutoFill: next.autoFill
      });
    }
    if (typeof updateModalSection5Controls === 'function') updateModalSection5Controls();
    return next;
  }

  var sec5EngineReady = false;

  function updateModalSection5Controls() {
    const cfg = getSavedSection5Config();
    const mfsSel = document.getElementById('fc-modal-s5-mfs');
    const trSel = document.getElementById('fc-modal-s5-training');
    const transSel = document.getElementById('fc-modal-s5-trans');
    const abroadSel = document.getElementById('fc-modal-s5-abroad');
    const autoCb = document.getElementById('fc-modal-s5-autofill');
    const pill = document.getElementById('fc-modal-s5-pill');
    const liveEl = document.getElementById('fc-modal-s5-live');
    if (mfsSel && mfsSel.value !== cfg.mfsAccount) mfsSel.value = cfg.mfsAccount;
    if (trSel && trSel.value !== cfg.training) trSel.value = cfg.training;
    if (transSel && transSel.value !== cfg.transCount) transSel.value = cfg.transCount;
    if (abroadSel && abroadSel.value !== cfg.abroadDefault) abroadSel.value = cfg.abroadDefault;
    if (autoCb) autoCb.checked = cfg.autoFill;
    if (pill) pill.textContent = `${cfg.mfsAccount} • প্রশিক্ষণ: ${cfg.training}`;
    if (liveEl && sec5EngineReady && typeof inspectSection5Details === 'function') {
      const s5 = inspectSection5Details();
      const d = s5.data;
      if (s5.hasDom || d) {
        const tot = d ? d.totalCount : 0;
        const abr = s5.abroadTotal || 0;
        liveEl.textContent = `লাইভ স্টেপ ৫ (${toBnDigits(s5.filledCount)}/${toBnDigits(s5.totalRequired)}): পু ${toBnDigits(d?.maleCount || 0)}, না ${toBnDigits(d?.femaleCount || 0)}, হি ${toBnDigits(d?.transCount || 0)} (মোট ${toBnDigits(tot)}) • ${d?.mfsAccount || cfg.mfsAccount} • প্রবাসী ${toBnDigits(abr)}`;
        liveEl.style.color = s5.allValid ? '#166534' : '#92400e';
      }
    }
  }

  let confirmedExtRescanSlotKey = '';

  function sanitizeOcrSecretText(msg) {
    return String(msg || '')
      .replace(/AIza[0-9A-Za-z_-]{12,}/g, 'AIza***REDACTED***')
      .replace(/sk-[0-9A-Za-z_-]{10,}/g, 'sk-***REDACTED***')
      .replace(/(Bearer\s+)[0-9A-Za-z._-]{10,}/gi, '$1***REDACTED***');
  }

  function validateOcrImageInput(base64Image) {
    const rawStr = String(base64Image || '').trim();
    if (!rawStr) {
      return { ok: false, mime: '', rawBase64: '', error: 'কোনো ছবি বা ডকুমেন্ট পাওয়া যায়নি।' };
    }
    let detectedMime = 'image/jpeg';
    let rawBase64 = rawStr;
    const uriMatch = rawStr.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/si);
    if (uriMatch) {
      detectedMime = String(uriMatch[1] || '').trim().toLowerCase();
      rawBase64 = uriMatch[2];
    } else if (/^data:/i.test(rawStr)) {
      return { ok: false, mime: '', rawBase64: '', error: 'নিরাপত্তা নিয়ম: অবৈধ ডাটা URI ফরম্যাট!' };
    }
    const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']);
    if (!allowedMimes.has(detectedMime)) {
      return { ok: false, mime: detectedMime, rawBase64: '', error: `অননুমোদিত ফাইল ধরন (${detectedMime}) — শুধু JPG/PNG/WEBP ছবি বা PDF গ্রহণযোগ্য।` };
    }
    if (detectedMime === 'image/jpg') detectedMime = 'image/jpeg';
    rawBase64 = rawBase64.replace(/\s+/g, '');
    if (!rawBase64 || rawBase64.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
      return { ok: false, mime: detectedMime, rawBase64: '', error: 'ছবি বা ডকুমেন্ট ডেটা সঠিক নয়। অনুগ্রহ করে আবার স্পষ্ট ছবি তুলুন।' };
    }
    if (rawBase64.length > 13500000) {
      return { ok: false, mime: detectedMime, rawBase64: '', error: 'ফাইলের আকার ১০ MB-এর বেশি — ছোট সাইজের স্পষ্ট ছবি দিন।' };
    }
    return { ok: true, mime: detectedMime, rawBase64, error: '' };
  }

  function assessCanvasImageQuality(ctxOrStats, wArg = 0, hArg = 0) {
    let width = Number(wArg || 0);
    let height = Number(hArg || 0);
    let meanLuma = null;
    let lumaStdDev = null;
    if (ctxOrStats && typeof ctxOrStats.getImageData === 'function' && width > 0 && height > 0) {
      try {
        const sw = Math.max(8, Math.min(32, width));
        const sh = Math.max(8, Math.min(32, height));
        const imgData = ctxOrStats.getImageData(0, 0, sw, sh)?.data;
        if (imgData && imgData.length >= 16) {
          let sum = 0, sumSq = 0;
          const n = Math.floor(imgData.length / 4);
          for (let i = 0; i < imgData.length; i += 4) {
            const luma = 0.299 * imgData[i] + 0.587 * imgData[i + 1] + 0.114 * imgData[i + 2];
            sum += luma;
            sumSq += luma * luma;
          }
          meanLuma = sum / n;
          lumaStdDev = Math.sqrt(Math.max(0, (sumSq / n) - (meanLuma * meanLuma)));
        }
      } catch (_) {}
    } else if (ctxOrStats && typeof ctxOrStats === 'object') {
      width = Number(ctxOrStats.width || width);
      height = Number(ctxOrStats.height || height);
      meanLuma = typeof ctxOrStats.meanLuma === 'number' ? ctxOrStats.meanLuma : null;
      lumaStdDev = typeof ctxOrStats.lumaStdDev === 'number' ? ctxOrStats.lumaStdDev : null;
    }
    let issue = '';
    if (width > 0 && height > 0 && (width < 200 || height < 120)) {
      issue = `ছবির রেজোলিউশন খুবই কম (${width}×${height}px) — ক্যামেরা কাছে ধরে স্পষ্ট ছবি তুলুন।`;
    } else if (meanLuma !== null && meanLuma < 22) {
      issue = 'ছবিটি অতিরিক্ত অন্ধকার — ভালো আলোতে NID/সনদ রাখুন।';
    } else if (meanLuma !== null && meanLuma > 246) {
      issue = 'ছবিতে অতিরিক্ত ফ্ল্যাশ/সাদা আলো — সরাসরি ঝলক এড়িয়ে ছবি তুলুন।';
    } else if (lumaStdDev !== null && lumaStdDev < 8) {
      issue = 'ছবিটি সম্পূর্ণ ফাঁকা বা অতিরিক্ত ঝাপসা — ফোকাস ঠিক করে পুনরায় ছবি তুলুন।';
    }
    return {
      width,
      height,
      meanLuma: meanLuma !== null ? Number(meanLuma.toFixed(1)) : null,
      lumaStdDev: lumaStdDev !== null ? Number(lumaStdDev.toFixed(1)) : null,
      qualityOk: !issue,
      issue
    };
  }

  function updateExtMainStoredBanner(infoOverride = null) {
    const banner = document.getElementById('fc-modal-main-stored-banner');
    if (!banner) return;
    const info = infoOverride || (typeof getMainApplicantStoredInfo === 'function' ? getMainApplicantStoredInfo() : { stored: false });
    if (info && info.stored) {
      banner.innerHTML = `✅ মূল আবেদনকারীর তথ্য সংরক্ষিত: <b>${escapeHtml(info.nameBn || info.nameEn || 'আবেদনকারী')}</b>${info.docNum ? ` (${escapeHtml(info.docNum)})` : ''} — পরবর্তী সব স্ক্যান <b>পরিবারের সদস্য (সদস্য ২+)</b> হিসেবে যুক্ত হবে।`;
      banner.style.display = 'block';
    } else {
      banner.style.display = 'none';
    }
  }

  function updateExtMemberRescanWarningBanner() {
    const box = document.getElementById('fc-modal-rescan-warn-box');
    if (!box) return;
    if (!activeScanTarget || activeScanTarget.type !== 'member') {
      box.style.display = 'none';
      return;
    }
    const idx = activeScanTarget.index;
    let info = null;
    if (typeof idx === 'string' && idx.startsWith('pre_')) {
      const pIdx = parseInt(idx.slice(4), 10);
      info = typeof getMemberSlotFilledInfo === 'function' ? getMemberSlotFilledInfo(null, pIdx + 2, pIdx) : null;
    } else if (typeof idx === 'number') {
      const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
      const card = activeScanTarget.card || cards[idx - 1] || null;
      info = typeof getMemberSlotFilledInfo === 'function' ? getMemberSlotFilledInfo(card, idx, idx - 2) : null;
    }
    if (info && info.isFilled) {
      box.innerHTML = `⚠️ <b>সতর্কতা (রিস্ক্যান):</b> <b>সদস্য - ${toBnDigits(info.memberNum)} (${escapeHtml(info.name || 'তথ্য পূরণকৃত')}${info.docNum ? ` • ${escapeHtml(info.docNum)}` : ''})</b>-এর তথ্য ইতোমধ্যে ফর্মে রয়েছে! পুনরায় স্ক্যান করলে পূর্বের তথ্য ওভাররাইট হবে। নতুন সদস্য যোগ করতে উপরে <b>"➕ নতুন সদস্য কার্ড"</b> নির্বাচন করুন।`;
      box.style.display = 'block';
    } else {
      box.style.display = 'none';
    }
  }

  function confirmMemberRescanIfNeeded(card = null, index = null, preIdx = null) {
    const resolvedIdx = index ?? activeScanTarget?.index;
    const resolvedCard = card || activeScanTarget?.card || null;
    if (resolvedIdx === 'new' || resolvedIdx === 'auto') return true;
    const key = `${resolvedIdx || 'card'}`;
    if (confirmedExtRescanSlotKey && confirmedExtRescanSlotKey === key) return true;
    const resolvedPreIdx = preIdx !== null
      ? preIdx
      : (typeof resolvedIdx === 'string' && resolvedIdx.startsWith('pre_')
          ? parseInt(resolvedIdx.slice(4), 10)
          : (typeof resolvedIdx === 'number' ? resolvedIdx - 2 : null));
    const info = typeof getMemberSlotFilledInfo === 'function'
      ? getMemberSlotFilledInfo(resolvedCard, typeof resolvedIdx === 'number' ? resolvedIdx : (resolvedPreIdx !== null ? resolvedPreIdx + 2 : 2), resolvedPreIdx)
      : null;
    if (!info || !info.isFilled) return true;
    const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm(`⚠️ সতর্কতা: সদস্য - ${toBnDigits(info.memberNum)} (${info.name || 'পূরণকৃত'}${info.docNum ? ` • ID: ${info.docNum}` : ''})-এর তথ্য ইতোমধ্যে ফর্মে পূরণ করা আছে!\n\nপুনরায় স্ক্যান করলে পূর্বের তথ্য পরিবর্তন/ওভাররাইট হবে।\nআপনি কি নিশ্চিতভাবে এই সদস্যকে পুনরায় স্ক্যান করতে চান?`)
      : true;
    if (ok) confirmedExtRescanSlotKey = key;
    return ok;
  }

  function updateMemberSelectDropdown(selectedIndex) {
    const sel = document.getElementById('fc-modal-member-select');
    if (!sel) return;

    const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    const preList = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
    let html = '<option value="auto">পরবর্তী খালি সদস্য কার্ড (নিরাপদ অটো)</option>';
    let depCardCount = 0;

    cards.forEach((card, idx) => {
      const isSelf = idx === 0 || card.classList.contains('fm-member-card--self') || (card.textContent.includes('সদস্য - ১') && card.textContent.includes('নিজ'));
      if (isSelf) return;
      depCardCount++;
      const info = typeof getMemberSlotFilledInfo === 'function' ? getMemberSlotFilledInfo(card, idx + 1) : { isFilled: false, name: '', docNum: '' };
      const label = `সদস্য - ${toBnDigits(idx + 1)}${info.isFilled ? ` — ${info.name || info.docNum || 'ডাটা আছে'} ✅ (রিস্ক্যান সতর্কতা)` : ' (খালি)'}`;
      html += `<option value="${idx + 1}">${escapeHtml(label)}</option>`;
    });

    preList.forEach((pm, pIdx) => {
      if (pIdx < depCardCount) return;
      const memNum = pIdx + 2;
      const isFilled = Boolean(pm.docNum || pm.dob || (pm.nameBn && !/^সদস্য\s*[০-৯0-9]+$/.test(pm.nameBn.trim())));
      const label = `প্রিলোড সদস্য - ${toBnDigits(memNum)}${isFilled ? ` — ${pm.nameBn || pm.docNum} ✅ (ডাটা আছে)` : ' (প্রিলোড খালি)'}`;
      html += `<option value="pre_${pIdx}">${escapeHtml(label)}</option>`;
    });

    html += '<option value="new">➕ নতুন সদস্য কার্ড যোগ করে ফিল করুন</option>';
    sel.innerHTML = html;
    if (selectedIndex === 'new' || (typeof selectedIndex === 'string' && selectedIndex.startsWith('pre_'))) {
      sel.value = selectedIndex;
    } else if (typeof selectedIndex === 'number') {
      sel.value = String(selectedIndex);
    } else {
      sel.value = 'auto';
    }
    updateExtMemberRescanWarningBanner();
  }

  function setScanTarget(target, memberCard = null, memberIdx = null) {
    const normTarget = target === 'self' ? 'applicant' : target;
    activeScanTarget.type = normTarget;
    activeScanTarget.card = memberCard;
    activeScanTarget.index = memberIdx || 'auto';
    confirmedExtRescanSlotKey = '';

    const btnSelf = document.getElementById('fc-modal-target-self-btn');
    const btnMember = document.getElementById('fc-modal-target-member-btn');
    const memberSettings = document.getElementById('fc-modal-member-settings');
    const applicantSettings = document.getElementById('fc-modal-applicant-settings');
    const memberBadge = document.getElementById('fc-modal-member-badge');

    if (btnSelf && btnMember) {
      if (target === 'member') {
        btnSelf.style.background = '#e2e8f0';
        btnSelf.style.color = '#334155';
        btnMember.style.background = '#0d9488';
        btnMember.style.color = '#fff';

        if (memberSettings) memberSettings.style.display = 'flex';
        if (applicantSettings) applicantSettings.style.display = 'none';

        updateMemberSelectDropdown(memberIdx);
        if (memberBadge) {
          if (typeof memberIdx === 'number') memberBadge.textContent = `টার্গেট: সদস্য - ${toBnDigits(memberIdx)}`;
          else if (typeof memberIdx === 'string' && memberIdx.startsWith('pre_')) memberBadge.textContent = `টার্গেট: সদস্য - ${toBnDigits(parseInt(memberIdx.slice(4), 10) + 2)}`;
          else if (memberIdx === 'new') memberBadge.textContent = 'টার্গেট: নতুন সদস্য';
          else memberBadge.textContent = 'পরবর্তী খালি সদস্য কার্ড';
        }
      } else {
        btnSelf.style.background = '#0284c7';
        btnSelf.style.color = '#fff';
        btnMember.style.background = '#e2e8f0';
        btnMember.style.color = '#334155';

        if (memberSettings) memberSettings.style.display = 'none';
        if (applicantSettings) applicantSettings.style.display = 'flex';
      }
    }
    updateExtMainStoredBanner();
    updateExtMemberRescanWarningBanner();
  }

  function openScannerModal(opts = {}) {
    const o = (opts && typeof opts === 'object' && !opts.nodeType && typeof opts.preventDefault !== 'function') ? opts : {};
    const modal = document.getElementById('fc-scanner-modal');
    if (modal) {
      try {
        updateModalVillageSelect();
        if (o.targetType === 'member') {
          setScanTarget('member', o.targetCard || null, o.targetIndex !== undefined ? o.targetIndex : 'auto');
          if (o.confirmedSlotKey) confirmedExtRescanSlotKey = String(o.confirmedSlotKey);
        } else {
          const tab6 = document.querySelector('[data-family-card-tab="6"]');
          const isTab6Active = Boolean(tab6 && isPanelActiveVisible(tab6));
          const mainStored = typeof isMainApplicantScannedAndStored === 'function' ? isMainApplicantScannedAndStored() : false;
          if (activeScanTarget.type === 'applicant' && (isTab6Active || mainStored)) {
            setScanTarget('member', null, 'auto');
          } else if (activeScanTarget.type === 'member') {
            updateMemberSelectDropdown(activeScanTarget.index);
          }
        }
        updateExtMainStoredBanner();
        updateExtMemberRescanWarningBanner();
        const batchCnt = document.getElementById('fc-modal-batch-count');
        if (batchCnt && typeof getPreloadedFamilyMembers === 'function') {
          batchCnt.textContent = toBnDigits(getPreloadedFamilyMembers().length);
        }
        if (typeof refreshExtOfflineCacheUi === 'function') refreshExtOfflineCacheUi();
        if (typeof renderExtAnalyticsCard === 'function') renderExtAnalyticsCard();
      } catch (err) {
        console.warn('[FC-EXT] openScannerModal fallback:', err);
      }
      modal.style.display = 'flex';
    }
  }

  function closeScannerModal() {
    stopLiveCamera();
    const modal = document.getElementById('fc-scanner-modal');
    if (modal) modal.style.display = 'none';
  }

  function getRadioOptionLabelText(radioWrap) {
    if (!radioWrap) return '';
    const lbl = radioWrap.querySelector('label');
    return normalizeBn((lbl ? lbl.textContent : radioWrap.textContent) || '');
  }

  function getSelectedRadioText(container) {
    if (!container) return '';
    const radios = Array.from(container.querySelectorAll('.v-radio'));
    const active = radios.find(isRadioSelected);
    return active ? getRadioOptionLabelText(active) : '';
  }

  function matchesBnCandidate(actualText, candidates) {
    const actual = normalizeBn(actualText);
    if (!actual || !Array.isArray(candidates)) return false;
    return candidates.some((cand) => {
      const c = normalizeBn(cand);
      if (!c) return false;
      if (actual === c) return true;
      if (c === 'হ্যা' || c === 'হ্যাঁ') return actual === 'হ্যা' || actual === 'হ্যাঁ' || /^হ্যাঁ?(?:\s|\(|,|$)/.test(actual);
      if (c === 'না') return actual === 'না' || /^না(?:\s|\(|,|$)/.test(actual);
      return actual.includes(c);
    });
  }

  async function selectVuetifyRadio(container, candidates, opts = {}) {
    if (!container || !Array.isArray(candidates) || candidates.length === 0) return false;
    const radios = Array.from(container.querySelectorAll('.v-radio'));
    if (radios.length === 0) return false;

    const curText = getSelectedRadioText(container);
    if (curText && matchesBnCandidate(curText, candidates)) {
      container.dataset.fcS8DefaultApplied = 'true';
      return false;
    }
    if (curText && !opts.force) {
      return false;
    }

    const target = radios.find(r => matchesBnCandidate(getRadioOptionLabelText(r), candidates));
    if (!target) return false;

    const inp = target.querySelector('input[type="radio"]');
    const lbl = target.querySelector('label');
    if (inp) inp.click();
    else if (lbl) lbl.click();
    else target.click();

    container.dataset.fcS8DefaultApplied = 'true';
    await new Promise(r => setTimeout(r, 35));
    return true;
  }

  function getFieldQuestionText(scopeEl) {
    if (!scopeEl) return '';
    const labels = Array.from(scopeEl.querySelectorAll('label')).filter(l => !l.closest('.v-radio, .v-checkbox'));
    const joined = labels.map(l => normalizeBn(l.textContent || '')).filter(Boolean).join(' ');
    if (joined) return joined;

    const rg = scopeEl.matches('[role="radiogroup"]') ? scopeEl : scopeEl.querySelector('[role="radiogroup"], .v-input--radio-group__input');
    if (rg) {
      let raw = '';
      for (const ch of Array.from(rg.children || [])) {
        if (!ch.classList?.contains('v-radio') && !ch.querySelector?.('.v-radio')) {
          raw += ' ' + (ch.textContent || '');
        }
      }
      const fallback = normalizeBn(raw || (rg.textContent || '').split(/\b(?:হ্যাঁ?|না)\b/)[0] || '');
      if (fallback) return fallback;
    }
    return '';
  }

  function findMemberFieldControl(card, matcher) {
    if (!card) return null;
    const cols = Array.from(card.querySelectorAll('.col, [class*="col-"], .v-input--radio-group'));
    const seenCols = new Set();
    for (const rawCol of cols) {
      const col = rawCol.classList?.contains('v-input--radio-group')
        ? (rawCol.closest('.col, [class*="col-"]') || rawCol)
        : rawCol;
      if (seenCols.has(col)) continue;
      seenCols.add(col);
      if (col.closest('.fc-pmt-multi-grid')) continue;
      const qText = getFieldQuestionText(col);
      if (!qText || !matcher(qText)) continue;
      const hasRadio = Boolean(col.querySelector('.v-radio') || col.querySelector('[role="radiogroup"]'));
      const hasSelect = Boolean(col.querySelector('.v-select'));
      const plainInp = Array.from(col.querySelectorAll('input, textarea')).find(isFillableTextInput) || null;
      return {
        kind: hasRadio ? 'radio' : (hasSelect ? 'select' : (plainInp ? 'input' : 'unknown')),
        col,
        questionText: qText,
        input: plainInp
      };
    }
    return null;
  }

  function readMemberControlValue(ctrl) {
    if (!ctrl || !ctrl.col) return '';
    if (ctrl.kind === 'radio') return getSelectedRadioText(ctrl.col);
    if (ctrl.kind === 'select') {
      return normalizeBn(ctrl.col.querySelector('.v-select__selection')?.textContent || ctrl.input?.value || '');
    }
    return normalizeBn(ctrl.input?.value || '');
  }

  function attachMemberFieldUserGuard(col) {
    if (!col || col.__fcS8GuardAttached) return;
    col.__fcS8GuardAttached = true;
    const mark = (e) => {
      if (e && e.isTrusted) col.dataset.fcS8UserEdited = 'true';
    };
    col.addEventListener('mousedown', mark, true);
    col.addEventListener('change', mark, true);
  }

  async function applyMemberControlDefault(ctrl, candidates, opts = {}) {
    if (!ctrl || !ctrl.col || !candidates || candidates.length === 0) return false;
    attachMemberFieldUserGuard(ctrl.col);
    if (!opts.ignoreUserGuard && ctrl.col.dataset.fcS8UserEdited === 'true') return false;

    const curVal = readMemberControlValue(ctrl);
    const alreadyOk = curVal && candidates.some(c => normalizeBn(curVal) === normalizeBn(c) || normOptionText(curVal) === normOptionText(c) || matchesBnCandidate(curVal, [c]));
    if (alreadyOk) {
      ctrl.col.dataset.fcS8DefaultApplied = 'true';
      return false;
    }
    if (curVal && !opts.force) {
      return false;
    }

    if (ctrl.kind === 'radio') {
      return selectVuetifyRadio(ctrl.col, candidates, opts);
    }
    if (ctrl.kind === 'select') {
      if (curVal && opts.force) {
        const clearBtn = ctrl.col.querySelector('.v-input__icon--clear button, .v-input__icon--clear .v-icon');
        if (clearBtn) clearBtn.click();
        else {
          const selEl = ctrl.col.querySelector('.v-select__selection');
          if (selEl) selEl.textContent = '';
        }
      }
      return selectSingleVuetifyOption(ctrl.col, candidates, { tagAttr: 'fcS8DefaultApplied' });
    }
    if (ctrl.kind === 'input' && ctrl.input) {
      const changed = setReactiveValue(ctrl.input, candidates[0], { ignoreUserGuard: opts.force });
      if (changed) ctrl.col.dataset.fcS8DefaultApplied = 'true';
      return changed;
    }
    return false;
  }

  function computeExactAgeFromDob(dobStr, fallbackAgeText = '') {
    const cleanDob = normalizeDigits(dobStr || '').trim();
    let day = null, month = null, year = null;
    let m = cleanDob.match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})/);
    if (m) {
      day = parseInt(m[1], 10);
      month = parseInt(m[2], 10);
      year = parseInt(m[3], 10);
    } else {
      m = cleanDob.match(/(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})/);
      if (m) {
        year = parseInt(m[1], 10);
        month = parseInt(m[2], 10);
        day = parseInt(m[3], 10);
      } else {
        m = cleanDob.match(/\b(19\d{2}|20\d{2})\b/);
        if (m) year = parseInt(m[1], 10);
      }
    }
    if (year && year >= 1900 && year <= new Date().getFullYear()) {
      const now = new Date();
      let age = now.getFullYear() - year;
      if (month && day) {
        const nowM = now.getMonth() + 1;
        const nowD = now.getDate();
        if (nowM < month || (nowM === month && nowD < day)) age--;
      }
      return Math.max(0, age);
    }
    const cleanAge = normalizeDigits(fallbackAgeText || '').replace(/[^0-9]/g, '');
    if (cleanAge) {
      const parsed = parseInt(cleanAge, 10);
      if (!isNaN(parsed) && parsed >= 0 && parsed <= 130) return parsed;
    }
    return null;
  }

  function getApplicantProfileSignals() {
    const tab0 = document.querySelector('[data-family-card-tab="0"]');
    const tab1 = document.querySelector('[data-family-card-tab="1"]');
    const s2Live = (tab1 && typeof readStep2FieldState === 'function') ? readStep2FieldState(tab1) : {};
    let gender = normalizeBn(lastExtractedData?.gender || '');
    if (!gender) {
      const gSel = [tab0, tab1].map(sc => findLabelVal(sc, ['লিঙ্গ'])).find(Boolean);
      if (gSel) gender = normalizeBn(gSel);
    }
    let dob = standardizeDate(lastExtractedData?.dob || '');
    if (!dob) {
      const dVal = [tab0, tab1].map(sc => findLabelVal(sc, ['জন্ম তারিখ'])).find(Boolean);
      if (dVal) dob = standardizeDate(dVal);
    }
    const ageText = [tab1, tab0].map(sc => findLabelVal(sc, ['বয়স', 'বয়স'])).find(Boolean) || '';
    const nameBn = String(findLabelVal(tab0 || tab1, (typeof FC_FIELD_SPECS !== 'undefined' && FC_FIELD_SPECS.nameBn) ? FC_FIELD_SPECS.nameBn : ['সম্পূর্ণ নাম (বাংলা)']) || (typeof lastExtractedData !== 'undefined' && lastExtractedData?.name_bn) || '').trim();
    const nameEn = String(findLabelVal(tab0 || tab1, (typeof FC_FIELD_SPECS !== 'undefined' && FC_FIELD_SPECS.nameEn) ? FC_FIELD_SPECS.nameEn : ['সম্পূর্ণ নাম (ইংরেজি)']) || (typeof lastExtractedData !== 'undefined' && lastExtractedData?.name_en) || '').trim().toUpperCase();
    const fatherBn = String(s2Live?.fatherBn || lastExtractedData?.father_name_bn || '').trim();
    const fatherEn = String(s2Live?.fatherEn || lastExtractedData?.father_name_en || '').trim().toUpperCase();
    const motherBn = String(s2Live?.motherBn || lastExtractedData?.mother_name_bn || '').trim();
    const motherEn = String(s2Live?.motherEn || lastExtractedData?.mother_name_en || '').trim().toUpperCase();
    const spouseBn = String(s2Live?.spouseBn || lastExtractedData?.spouse_name_bn || '').trim();
    const spouseEn = String(s2Live?.spouseEn || lastExtractedData?.spouse_name_en || '').trim().toUpperCase();
    const maritalStatus = String(s2Live?.marital || lastExtractedData?.marital_status || '').trim();
    const rawNid = (typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '') ||
      lastExtractedData?.nid_number || lastExtractedData?.doc_number || lastExtractedData?.birth_reg_no ||
      findLabelVal(tab0 || tab1, ['জাতীয় পরিচিতি নম্বর', 'জন্ম নিবন্ধন নম্বর', 'এনআইডি']) || '';
    const nid = typeof extractDigitCandidate === 'function'
      ? extractDigitCandidate(rawNid)
      : normalizeDigits(String(rawNid)).replace(/[^0-9]/g, '');
    return { nid, gender, dob, ageText, nameBn, nameEn, fatherBn, fatherEn, motherBn, motherEn, spouseBn, spouseEn, maritalStatus };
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

  function inferSmartMemberRelation(memberData = {}, applicantData = {}, existingMembers = []) {
    if (typeof window !== 'undefined' && window.FC_HOUSEHOLD_DAG && typeof window.FC_HOUSEHOLD_DAG.inferKinshipRelationGraph === 'function') {
      return window.FC_HOUSEHOLD_DAG.inferKinshipRelationGraph(memberData, applicantData, existingMembers);
    }
    const mGenderRaw = normalizeBn(String(memberData.gender || ''));
    const mNameBn = memberData.name_bn || memberData.nameBn || '';
    const mNameEn = memberData.name_en || memberData.nameEn || '';
    const isFemale = mGenderRaw.includes('নারী') || mGenderRaw.includes('মহিলা') || mGenderRaw === 'female' || mGenderRaw === 'f'
      || (!mGenderRaw && /^(?:মোছা|মোসা|mst\.?|mrs\.?|ms\.?)\b/i.test(`${mNameBn} ${mNameEn}`.trim()));
    const childRel = isFemale ? 'কন্যা' : 'পুত্র';

    const appNameBn = applicantData.nameBn || applicantData.name_bn || '';
    const appNameEn = applicantData.nameEn || applicantData.name_en || '';
    const appGender = normalizeBn(applicantData.gender || '');
    const mMotherBn = memberData.mother_name_bn || memberData.motherBn || '';
    const mMotherEn = memberData.mother_name_en || memberData.motherEn || '';
    const mFatherBn = memberData.father_name_bn || memberData.fatherBn || '';
    const mFatherEn = memberData.father_name_en || memberData.fatherEn || '';

    // Auto-detect Daughter / Son if member's Mother's Name matches Main Applicant's Name
    if ((mMotherBn || mMotherEn) && (appNameBn || appNameEn) && isSamePersonName(mMotherBn, appNameBn, mMotherEn, appNameEn)) {
      return childRel;
    }
    if (appGender.includes('পুরুষ') && (mFatherBn || mFatherEn) && (appNameBn || appNameEn) && isSamePersonName(mFatherBn, appNameBn, mFatherEn, appNameEn)) {
      return childRel;
    }

    const appSpouseBn = applicantData.spouseBn || applicantData.spouse_name_bn || '';
    const appSpouseEn = applicantData.spouseEn || applicantData.spouse_name_en || '';
    if ((appSpouseBn || appSpouseEn) && (mNameBn || mNameEn) && isSamePersonName(mNameBn, appSpouseBn, mNameEn, appSpouseEn)) {
      return isFemale ? 'স্ত্রী' : 'স্বামী';
    }

    const appFatherBn = applicantData.fatherBn || applicantData.father_name_bn || '';
    const appFatherEn = applicantData.fatherEn || applicantData.father_name_en || '';
    const appMotherBn = applicantData.motherBn || applicantData.mother_name_bn || '';
    const appMotherEn = applicantData.motherEn || applicantData.mother_name_en || '';
    if ((appFatherBn || appFatherEn) && (mNameBn || mNameEn) && isSamePersonName(mNameBn, appFatherBn, mNameEn, appFatherEn)) return 'পিতা';
    if ((appMotherBn || appMotherEn) && (mNameBn || mNameEn) && isSamePersonName(mNameBn, appMotherBn, mNameEn, appMotherEn)) return 'মাতা';

    const docSug = normalizeBn(memberData.relation_suggestion || '');
    if (docSug && docSug !== 'নিজে' && docSug !== 'নিজ') {
      return memberData.relation_suggestion;
    }

    const memAge = typeof computeExactAgeFromDob === 'function'
      ? computeExactAgeFromDob(memberData.dob || '', memberData.age || '')
      : (Number.isFinite(Number(memberData.age)) ? Number(memberData.age) : null);
    const appAge = typeof computeExactAgeFromDob === 'function'
      ? computeExactAgeFromDob(applicantData.dob || '', applicantData.age || applicantData.ageText || '')
      : (Number.isFinite(Number(applicantData.age)) ? Number(applicantData.age) : null);
    const appMarital = normalizeBn(applicantData.maritalStatus || applicantData.marital || '');
    const hasSpouseInList = Array.isArray(existingMembers) && existingMembers.some((m) => ['স্বামী', 'স্ত্রী'].includes(normalizeBn(m?.relation || m?.rel || '')));

    if (isFemale) {
      if (appMarital === 'বিবাহিত' && appGender === 'পুরুষ' && !hasSpouseInList && (memAge === null || memAge >= 18)) return 'স্ত্রী';
      if (appAge !== null && memAge !== null && memAge - appAge >= 18) return 'মাতা';
      return 'কন্যা';
    }
    if (appMarital === 'বিবাহিত' && appGender === 'নারী' && !hasSpouseInList && (memAge === null || memAge >= 18)) return 'স্বামী';
    if (appAge !== null && memAge !== null && memAge - appAge >= 18) return 'পিতা';
    return 'পুত্র';
  }

  function getMemberCardSignals(card, applicantSignals = null) {
    const isSelf = card.classList.contains('fm-member-card--self') || (card.textContent.includes('সদস্য - ১') && card.textContent.includes('নিজ'));
    const app = applicantSignals || getApplicantProfileSignals();

    const genderCtrl = findMemberFieldControl(card, lbl => lbl.includes('লিঙ্গ'));
    const relCtrl = findMemberFieldControl(card, lbl => lbl.includes('সম্পর্ক'));
    const dobCtrl = findMemberFieldControl(card, lbl => lbl.includes('জন্ম তারিখ'));
    const ageCtrl = findMemberFieldControl(card, lbl => lbl.includes('বয়স') || lbl.includes('বয়স'));
    const occCtrl = findMemberFieldControl(card, lbl => lbl.includes('জীবিকা') || lbl.includes('পেশা'));
    const curStuCtrl = findMemberFieldControl(card, lbl => lbl.includes('বর্তমানে শিক্ষার্থী'));
    const disCtrl = findMemberFieldControl(card, lbl => lbl.includes('প্রতিবন্ধী') || lbl.includes('প্রতিবন্ধিতা'));
    const govCardCtrl = findMemberFieldControl(card, lbl => lbl.includes('সরকারি কার্ডের ধরণ') || lbl.includes('সরকারি কার্ডের ধরন') || lbl.includes('কার্ডের ধরণ') || lbl.includes('কার্ডের ধরন'));
    const safetyCtrl = findMemberFieldControl(card, lbl => lbl.includes('সামাজিক নিরাপত্তা কর্মসূচি') || lbl.includes('নিরাপত্তা কর্মসূচির আওতাভুক্ত'));

    let gender = readMemberControlValue(genderCtrl);
    if (!gender && isSelf) gender = app.gender || '';
    const rel = isSelf ? 'নিজ' : readMemberControlValue(relCtrl);
    if (!gender && rel) {
      if (['স্ত্রী', 'কন্যা', 'মেয়ে', 'মেয়ে', 'মাতা', 'মা', 'বোন', 'দাদী', 'নানী', 'নাতিন', 'নাতনি', 'নাতনী', 'ননদ', 'ছেলের বউ', 'শাশুড়ি', 'শ্বাশুড়ি'].some(k => rel.includes(normalizeBn(k)))) {
        gender = 'নারী';
      }
    }
    const isFemale = Boolean(gender && (gender.includes('নারী') || gender.includes('মহিলা')));

    const dobRaw = readMemberControlValue(dobCtrl) || (isSelf ? app.dob : '');
    const ageRaw = readMemberControlValue(ageCtrl) || (isSelf ? app.ageText : '');
    const age = computeExactAgeFromDob(dobRaw, ageRaw);

    const occVal = readMemberControlValue(occCtrl);
    const curStuVal = readMemberControlValue(curStuCtrl);
    const disVal = readMemberControlValue(disCtrl);
    const govCardVal = readMemberControlValue(govCardCtrl);
    const safetyVal = readMemberControlValue(safetyCtrl);

    const isStudent = Boolean(
      (curStuVal && curStuVal.startsWith('হ্যা')) ||
      (occVal && (occVal.includes('ছাত্র') || occVal.includes('শিক্ষার্থী'))) ||
      (govCardVal && govCardVal.includes('উপবৃত্তি'))
    );
    const isDisabled = Boolean(disVal && disVal !== 'না' && !disVal.includes('প্রতিবন্ধী নন') && !disVal.includes('নাই'));
    const isElderly = age !== null && age >= 60;

    return {
      isSelf,
      gender,
      isFemale,
      rel,
      dob: dobRaw,
      age,
      occVal,
      curStuVal,
      disVal,
      govCardVal,
      safetyVal,
      isStudent,
      isDisabled,
      isElderly
    };
  }

  let lastSec8Serialized = '';
  let isFillingSection8 = false;
  let lastSec8FillTs = 0;
  let activeSec8Promise = null;

  function trackSection8Data() {
    const familyKey = scrapeFamilyId() || 'default';
    const rawCache = safeJsonParse(localStorage.getItem('fc_section8_data'), null);
    const cached = (rawCache && rawCache._familyKey === familyKey) ? rawCache : null;

    const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    if (cards.length === 0) return cached;

    const app = getApplicantProfileSignals();
    let studentCount = 0;
    let disabledCount = 0;
    let elderlyCount = 0;
    let childCount = 0;
    let womenOver18Count = 0;
    const memberSignals = cards.map((card, idx) => {
      const sig = getMemberCardSignals(card, app);
      if (sig.isStudent) studentCount++;
      if (sig.isDisabled) disabledCount++;
      if (sig.isElderly) elderlyCount++;
      if (sig.age !== null && sig.age < 18) childCount++;
      if (sig.isFemale && sig.age !== null && sig.age > 18) womenOver18Count++;
      return { index: idx + 1, isSelf: sig.isSelf, age: sig.age, gender: sig.gender, isStudent: sig.isStudent, isDisabled: sig.isDisabled, occVal: sig.occVal };
    });

    const data = {
      _familyKey: familyKey,
      hasSec8Data: true,
      memberCount: cards.length,
      studentCount,
      hasStudent: studentCount > 0,
      disabledCount,
      elderlyCount,
      childCount,
      womenOver18Count,
      members: memberSignals
    };

    const serialized = JSON.stringify(data);
    if (serialized !== lastSec8Serialized) {
      lastSec8Serialized = serialized;
      localStorage.setItem('fc_section8_data', serialized);
    }
    return data;
  }

  function getCanonicalDocVariants(rawDoc, dob = '') {
    const out = [];
    const digits = normalizeDigits(String(rawDoc || '')).replace(/[^0-9]/g, '');
    if (digits.length < 10) return out;
    out.push(digits);
    const dobYr = (String(dob || '').match(/\b(19\d{2}|20\d{2})\b/) || [])[1] || '';
    if (digits.length === 13 && dobYr) out.push(dobYr + digits);
    if (digits.length === 17) out.push(digits.slice(4));
    return Array.from(new Set(out));
  }

  function docVariantsOverlap(aDoc, aDob, bDoc, bDob) {
    const va = getCanonicalDocVariants(aDoc, aDob);
    if (!va.length) return false;
    const vb = new Set(getCanonicalDocVariants(bDoc, bDob));
    if (!vb.size) return false;
    return va.some((v) => vb.has(v));
  }

  function getMainApplicantStoredInfo() {
    const fid = typeof scrapeFamilyId === 'function' ? (scrapeFamilyId() || '') : '';
    const cached = (typeof lastExtractedData !== 'undefined' && lastExtractedData && (!fid || !lastExtractedData.family_id || lastExtractedData.family_id === fid))
      ? lastExtractedData
      : (typeof getCachedFamilyScan === 'function' ? getCachedFamilyScan(fid, false) : null);
    const cachedDoc = normalizeDigits(cached?.nid_number || cached?.birth_reg_no || cached?.doc_number || '').replace(/[^0-9]/g, '');
    const hasCachedCore = Boolean(
      cached &&
      (cached.name_bn || cached.name_en) &&
      (cachedDoc.length >= 10 || Boolean(cached.ocr_model_used || cached._scanned_from_image))
    );
    const storedFlag = typeof window !== 'undefined' ? String(window.__fcMainApplicantStoredFid || '') : '';
    const flagMatches = Boolean(storedFlag && (!fid || storedFlag === fid || storedFlag === '__active__'));
    const appSig = typeof getApplicantProfileSignals === 'function' ? getApplicantProfileSignals() : {};
    const hasDomAndFlag = Boolean(flagMatches && (appSig.nid || cachedDoc) && (appSig.nameBn || cached?.name_bn));
    return {
      stored: Boolean(hasCachedCore || hasDomAndFlag),
      familyId: fid,
      nameBn: cached?.name_bn || appSig.nameBn || '',
      nameEn: cached?.name_en || appSig.nameEn || '',
      docNum: cachedDoc || appSig.nid || '',
      dob: cached?.dob || appSig.dob || ''
    };
  }

  function isMainApplicantScannedAndStored() {
    return getMainApplicantStoredInfo().stored;
  }

  function getMemberSlotFilledInfo(card = null, index = 2, preIdx = null) {
    let nameBn = '';
    let docNum = '';
    let dob = '';
    let rel = '';
    let autoFlag = false;
    if (card) {
      const sum = typeof scrapeMemberCardSummary === 'function' ? scrapeMemberCardSummary(card, Math.max(0, (index || 2) - 1)) : {};
      const nameEn = typeof findLabelVal === 'function' ? (findLabelVal(card, FC_FIELD_SPECS.nameEn) || '') : '';
      const fBn = typeof findLabelVal === 'function' ? (findLabelVal(card, FC_FIELD_SPECS.fatherBn) || '') : '';
      const mBn = typeof findLabelVal === 'function' ? (findLabelVal(card, FC_FIELD_SPECS.motherBn) || '') : '';
      nameBn = sum.nameBn || nameEn || fBn || mBn || '';
      docNum = sum.docNum || '';
      dob = sum.dob || '';
      rel = sum.rel || '';
      autoFlag = card.dataset?.fcMemberAutoFilled === 'true';
    }
    const resolvedPreIdx = preIdx !== null ? preIdx : (typeof index === 'number' && index >= 2 ? index - 2 : -1);
    const preList = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
    const pm = (resolvedPreIdx >= 0 && preList[resolvedPreIdx]) ? preList[resolvedPreIdx] : null;
    if (pm) {
      const pmHasRealName = Boolean(pm.nameBn && !/^সদস্য\s*[০-৯0-9]+$/.test(pm.nameBn.trim()));
      if (!nameBn && pmHasRealName) nameBn = pm.nameBn;
      if (!docNum && pm.docNum) docNum = pm.docNum;
      if (!dob && pm.dob) dob = pm.dob;
      if (!rel && pm.relation) rel = pm.relation;
    }
    const isRealPlaceholderOnly = Boolean(nameBn && /^সদস্য\s*[০-৯0-9]+$/.test(nameBn.trim()) && !docNum && !dob);
    const isFilled = Boolean((!isRealPlaceholderOnly && nameBn) || docNum || dob || autoFlag);
    return {
      isFilled,
      memberNum: typeof index === 'number' ? index : (resolvedPreIdx >= 0 ? resolvedPreIdx + 2 : 2),
      name: isRealPlaceholderOnly ? '' : (nameBn || ''),
      docNum,
      dob,
      relation: rel
    };
  }

  function findDuplicateMemberMatch(candidate = {}, opts = {}) {
    const { excludeCardIndex = null, excludePreIndex = null } = opts || {};
    const candNameBn = String(candidate.name_bn || candidate.nameBn || '').trim();
    const candNameEn = String(candidate.name_en || candidate.nameEn || '').trim();
    const candDoc = candidate.doc_number || candidate.nid_number || candidate.birth_reg_no || candidate.docNum || '';
    const candDob = typeof standardizeDate === 'function' ? standardizeDate(candidate.dob || '') : String(candidate.dob || '').trim();

    const appSig = typeof getApplicantProfileSignals === 'function' ? getApplicantProfileSignals() : {};
    const mainInfo = getMainApplicantStoredInfo();
    const selfDoc = mainInfo.docNum || appSig.nid || '';
    const selfDob = mainInfo.dob || appSig.dob || '';
    const selfNameBn = mainInfo.nameBn || appSig.nameBn || '';
    const selfNameEn = mainInfo.nameEn || appSig.nameEn || '';
    if (docVariantsOverlap(candDoc, candDob, selfDoc, selfDob)) {
      return { matched: true, isSelf: true, source: 'self', reason: 'doc_number', memberNum: 1, name: selfNameBn || selfNameEn, docNum: selfDoc };
    }
    if ((candNameBn || candNameEn) && (selfNameBn || selfNameEn) && candDob && selfDob && candDob === selfDob &&
        typeof isSamePersonName === 'function' && isSamePersonName(candNameBn, selfNameBn, candNameEn, selfNameEn)) {
      return { matched: true, isSelf: true, source: 'self', reason: 'name_dob', memberNum: 1, name: selfNameBn || selfNameEn, docNum: selfDoc };
    }

    const preList = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
    for (let i = 0; i < preList.length; i++) {
      if (excludePreIndex !== null && excludePreIndex === i) continue;
      const m = preList[i];
      if (docVariantsOverlap(candDoc, candDob, m.docNum || '', m.dob || '')) {
        return { matched: true, isSelf: false, source: 'preloaded', preIndex: i, reason: 'doc_number', memberNum: i + 2, name: m.nameBn || m.nameEn, docNum: m.docNum };
      }
      if ((candNameBn || candNameEn) && (m.nameBn || m.nameEn) && candDob && m.dob && candDob === m.dob &&
          typeof isSamePersonName === 'function' && isSamePersonName(candNameBn, m.nameBn, candNameEn, m.nameEn)) {
        return { matched: true, isSelf: false, source: 'preloaded', preIndex: i, reason: 'name_dob', memberNum: i + 2, name: m.nameBn || m.nameEn, docNum: m.docNum };
      }
    }

    const cards = typeof document !== 'undefined'
      ? Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'))
      : [];
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const cardNum = i + 1;
      if (excludeCardIndex !== null && excludeCardIndex === cardNum) continue;
      const isSelf = i === 0 || card.classList?.contains('fm-member-card--self') || (card.textContent.includes('সদস্য - ১') && card.textContent.includes('নিজ'));
      const sum = typeof scrapeMemberCardSummary === 'function' ? scrapeMemberCardSummary(card, i) : {};
      const cNameEn = typeof findLabelVal === 'function' ? (findLabelVal(card, FC_FIELD_SPECS.nameEn) || '') : '';
      if (docVariantsOverlap(candDoc, candDob, sum.docNum || '', sum.dob || '')) {
        if (isSelf) return { matched: true, isSelf: true, source: 'dom_self', reason: 'doc_number', memberNum: 1, name: sum.nameBn || selfNameBn, docNum: sum.docNum };
        return { matched: true, isSelf: false, source: 'dom', cardIndex: cardNum, card, reason: 'doc_number', memberNum: cardNum, name: sum.nameBn || cNameEn, docNum: sum.docNum };
      }
      if ((candNameBn || candNameEn) && (sum.nameBn || cNameEn) && candDob && sum.dob && candDob === sum.dob &&
          typeof isSamePersonName === 'function' && isSamePersonName(candNameBn, sum.nameBn || '', candNameEn, cNameEn)) {
        if (isSelf) return { matched: true, isSelf: true, source: 'dom_self', reason: 'name_dob', memberNum: 1, name: sum.nameBn || selfNameBn, docNum: sum.docNum };
        return { matched: true, isSelf: false, source: 'dom', cardIndex: cardNum, card, reason: 'name_dob', memberNum: cardNum, name: sum.nameBn || cNameEn, docNum: sum.docNum };
      }
    }
    return { matched: false };
  }

  // --- SECTION 8: FAMILY MEMBER AUTOMATION HELPERS ---
  function openMemberScanner(card = null, index = 'auto') {
    if (typeof confirmMemberRescanIfNeeded === 'function' && !confirmMemberRescanIfNeeded(card, index)) {
      return false;
    }
    openScannerModal({
      targetType: 'member',
      targetCard: card,
      targetIndex: index,
      confirmedSlotKey: (card && typeof index === 'number') ? `${index}` : ''
    });
    return true;
  }

  function triggerPortalAddMember() {
    const tab6 = document.querySelector('[data-family-card-tab="6"]') || document.querySelector('.fm-members-stack')?.parentElement;
    if (!tab6) return false;
    const buttons = Array.from(tab6.querySelectorAll('button'));
    const addBtn = buttons.find(b => {
      const t = b.textContent || '';
      return t.includes('নতুন সদস্য') || t.includes('সদস্য যোগ') || t.includes('যোগ করুন') || b.querySelector('.mdi-plus');
    });
    if (addBtn) {
      addBtn.click();
      showToast('➕ নতুন সদস্য কার্ড যোগ করা হয়েছে!');
      setTimeout(() => {
        injectMemberCardButtons();
        updateMemberSelectDropdown();
      }, 350);
      return true;
    }
    showToast('⚠️ পোর্টালের "নতুন সদস্য" বাটন পাওয়া যায়নি, অনুগ্রহ করে ম্যানুয়ালি চাপুন।');
    return false;
  }

  async function fillMemberCard(card, data) {
    if (!card || !data) return;

    const { docType, docNumber } = resolveDocNumberAndType(data);
    const isBirthReg = docType === 'birth_certificate';

    // 1. Verification Type Radio (NID vs Birth Certificate) — scoped strictly to .v-radio
    await ensureVerificationRadio(card, isBirthReg);

    function findCardInput(specOrKeywords, extraOpts = {}) {
      return findInputByLabelText(specOrKeywords, card, extraOpts);
    }

    async function selectCardDropdown(keywords, candidates) {
      const normKeys = keywords.map(k => normalizeBn(k));
      const labels = Array.from(card.querySelectorAll('label'));
      let container = null;
      for (const label of labels) {
        if (label.closest('.v-radio, .v-checkbox, .v-input--selection-controls, [role="radiogroup"]')) continue;
        const text = normalizeBn(label.textContent || '');
        if (normKeys.some(k => text.includes(k))) {
          container = label.closest('.col, [class*="col-"]') || label.closest('.v-select') || label.closest('.v-input') || label.parentElement;
          break;
        }
      }
      if (!container) return;
      await selectSingleVuetifyOption(container, candidates);
    }

    // 2. Identification number (poll up to 800ms if Vuetify swaps field after radio switch)
    if (docNumber) {
      const numSpec = isBirthReg ? FC_FIELD_SPECS.docBrc : FC_FIELD_SPECS.docNid;
      let idInp = findCardInput(numSpec);
      for (let t = 0; !idInp && t < 8; t++) {
        await new Promise(r => setTimeout(r, 100));
        idInp = findCardInput(numSpec);
      }
      if (idInp) setReactiveValue(idInp, docNumber);
    }

    // 3. Date of birth
    if (data.dob) {
      const dobInp = findCardInput(FC_FIELD_SPECS.dob);
      if (dobInp) setReactiveValue(dobInp, data.dob);
    }

    // 4. Name Bangla
    if (data.name_bn) {
      const bnInp = findCardInput(FC_FIELD_SPECS.nameBn);
      if (bnInp) setReactiveValue(bnInp, data.name_bn);
    }

    // 5. Name English
    if (data.name_en) {
      const enInp = findCardInput(FC_FIELD_SPECS.nameEn);
      if (enInp) setReactiveValue(enInp, data.name_en.toUpperCase());
    }

    // 6. Relationship with Household Head
    let rel = data.relationship || data.relation_suggestion || '';
    if ((!rel || rel === 'অন্যান্য') && typeof inferSmartMemberRelation === 'function' && (data.mother_name_bn || data.mother_name_en || data.father_name_bn || data.father_name_en)) {
      const sigRel = inferSmartMemberRelation(data, getApplicantProfileSignals(), typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : []);
      if (sigRel) rel = sigRel;
    }
    if (rel) {
      await selectCardDropdown(['সম্পর্ক'], [rel]);
    }

    // 7. Father's Name Bangla & English
    if (data.father_name_bn) {
      const fbn = findCardInput(FC_FIELD_SPECS.fatherBn);
      if (fbn) setReactiveValue(fbn, data.father_name_bn);
    }
    if (data.father_name_en) {
      const fen = findCardInput(FC_FIELD_SPECS.fatherEn);
      if (fen) setReactiveValue(fen, data.father_name_en.toUpperCase());
    }

    // 8. Mother's Name Bangla & English
    if (data.mother_name_bn) {
      const mbn = findCardInput(FC_FIELD_SPECS.motherBn);
      if (mbn) setReactiveValue(mbn, data.mother_name_bn);
    }
    if (data.mother_name_en) {
      const men = findCardInput(FC_FIELD_SPECS.motherEn);
      if (men) setReactiveValue(men, data.mother_name_en.toUpperCase());
    }

    // 9. Gender
    const cardAge = computeExactAgeFromDob(data.dob || '');
    if (data.gender) {
      await selectCardDropdown(['লিঙ্গ'], [data.gender]);
    }

    // 10. Marital Status (unmarried if age <= 18 unless explicitly set)
    const defaultMarital = (cardAge !== null && cardAge <= 18) ? 'অবিবাহিত' : 'বিবাহিত';
    const marital = data.marital_status || data.marital_status_suggestion || defaultMarital;
    await selectCardDropdown(['বৈবাহিক অবস্থা'], [marital]);

    // 11. Religion (with হিন্দু <-> সনাতন alias)
    const religion = data.religion || 'ইসলাম';
    const relOpts = (normalizeBn(religion) === 'হিন্দু' || normalizeBn(religion) === 'সনাতন') ? ['হিন্দু', 'সনাতন'] : [religion];
    await selectCardDropdown(['ধর্ম'], relOpts);

    // 11.5 Optional Preloaded Step 8 fields (safetyNet / govCardType / socialTraining / literacy / education / isStudent / occupation / annualIncome / govtJob / disability)
    if (data.literacy) {
      const litCtrl = findMemberFieldControl(card, lbl => lbl.includes('পড়তে লিখতে পারেন') || lbl.includes('পড়তে লিখতে পারেন'));
      if (litCtrl) await applyMemberControlDefault(litCtrl, [data.literacy], { force: true });
    }
    if (data.education) {
      const eduCtrl = findMemberFieldControl(card, lbl => (lbl.includes('শিক্ষাগত') || lbl.includes('শিক্ষা')) && !lbl.includes('শিক্ষার্থী') && !lbl.includes('শিক্ষক'));
      if (eduCtrl) await applyMemberControlDefault(eduCtrl, [data.education], { force: true });
    }
    if (data.is_student) {
      const stuCtrl = findMemberFieldControl(card, lbl => lbl.includes('বর্তমানে শিক্ষার্থী'));
      if (stuCtrl) await applyMemberControlDefault(stuCtrl, [data.is_student], { force: true });
    }
    if (data.occupation) {
      const occCtrl = findMemberFieldControl(card, lbl => lbl.includes('জীবিকা') || lbl.includes('পেশা'));
      if (occCtrl) await applyMemberControlDefault(occCtrl, [data.occupation], { force: true });
    }
    if (data.annual_income !== undefined && data.annual_income !== '') {
      const incCtrl = findMemberFieldControl(card, lbl => lbl.includes('বাৎসরিক আয়') || lbl.includes('বাৎসরিক আয়'));
      if (incCtrl && incCtrl.input) setReactiveValue(incCtrl.input, String(data.annual_income), { ignoreUserGuard: true });
    }
    if (data.govt_job) {
      const geCtrl = findMemberFieldControl(card, lbl => lbl.includes('সরকারি চাকুরিজীবী') || lbl.includes('mpo') || lbl.includes('এমপিও'));
      if (geCtrl) await applyMemberControlDefault(geCtrl, [data.govt_job], { force: true });
    }
    if (data.disability) {
      const disCtrl = findMemberFieldControl(card, lbl => lbl.includes('সদস্য প্রতিবন্ধী') || lbl.includes('প্রতিবন্ধী'));
      if (disCtrl) await applyMemberControlDefault(disCtrl, [data.disability], { force: true });
    }
    if (data.safety_net) {
      const safetyCtrl = findMemberFieldControl(card, lbl => lbl.includes('সামাজিক নিরাপত্তা কর্মসূচি'));
      if (safetyCtrl) {
        await applyMemberControlDefault(safetyCtrl, [data.safety_net], { force: true });
        if (data.safety_net === 'হ্যা' || data.safety_net === 'হ্যাঁ') await new Promise((r) => setTimeout(r, 140));
      }
    }
    if (data.gov_card_type) {
      let govCtrl = findMemberFieldControl(card, lbl => lbl.includes('সরকারি কার্ডের ধরণ') || lbl.includes('সরকারি কার্ডের ধরন'));
      if (!govCtrl) {
        await new Promise((r) => setTimeout(r, 150));
        govCtrl = findMemberFieldControl(card, lbl => lbl.includes('সরকারি কার্ডের ধরণ') || lbl.includes('সরকারি কার্ডের ধরন'));
      }
      const govCands = String(data.gov_card_type || '').split(/[,;|]+/).map(s => s.trim()).filter(Boolean);
      if (govCtrl && govCands.length > 0) await applyMemberControlDefault(govCtrl, govCands, { force: true, selectAllMatches: true });
    }
    if (data.social_training) {
      const trCtrl = findMemberFieldControl(card, lbl => lbl.includes('সমাজসেবা অধিদপ্তর') || lbl.includes('প্রশিক্ষণ বা আর্থিক সুবিধা'));
      if (trCtrl) await applyMemberControlDefault(trCtrl, [data.social_training], { force: true });
    }

    // 12. Apply full Section 8 smart defaults & conditional rules
    await applyMemberSmartDefaults(card, { force: false, extraGender: data.gender || '', extraDob: data.dob || '' });

    card.dataset.fcMemberAutoFilled = 'true';
    trackSection8Data();
    return true;
  }

  function injectMemberCardButtons() {
    const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    cards.forEach((card, idx) => {
      const isSelf = idx === 0 || card.classList.contains('fm-member-card--self') || (card.textContent.includes('সদস্য - ১') && card.textContent.includes('নিজ'));
      if (isSelf) return;

      const header = card.querySelector('.fm-member-header') || card.firstElementChild;
      if (!header) return;
      const slotInfo = typeof getMemberSlotFilledInfo === 'function' ? getMemberSlotFilledInfo(card, idx + 1) : { isFilled: false };
      const isFilledState = slotInfo && slotInfo.isFilled ? '1' : '0';
      let btn = header.querySelector('.fc-card-scan-btn');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fc-card-scan-btn';
        btn.onclick = (e) => {
          e.stopPropagation();
          openMemberScanner(card, idx + 1);
        };
        header.appendChild(btn);
      }
      if (btn.dataset.fcFilledState !== isFilledState || btn.dataset.fcSlotIdx !== String(idx + 1)) {
        btn.dataset.fcFilledState = isFilledState;
        btn.dataset.fcSlotIdx = String(idx + 1);
        btn.onclick = (e) => {
          e.stopPropagation();
          openMemberScanner(card, idx + 1);
        };
        if (slotInfo && slotInfo.isFilled) {
          btn.style.cssText = 'margin-left: auto; padding: 4px 10px; background: linear-gradient(135deg, #d97706, #b45309); color: #fff; font-weight: 700; border: none; border-radius: 6px; font-size: 11px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.12);';
          btn.innerHTML = '<span>🔄 পুনরায় স্ক্যান (ডাটা আছে)</span>';
          btn.title = 'এই সদস্যের তথ্য ইতোমধ্যে পূরণ করা আছে — রিস্ক্যান করলে সতর্কতা দেখাবে';
        } else {
          btn.style.cssText = 'margin-left: auto; padding: 4px 10px; background: linear-gradient(135deg, #0d9488, #0f766e); color: #fff; font-weight: 700; border: none; border-radius: 6px; font-size: 11px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);';
          btn.innerHTML = '<span>📸 NID / জন্ম নিবন্ধন স্ক্যান</span>';
          btn.title = 'এই সদস্যের NID বা জন্ম নিবন্ধন স্ক্যান করুন';
        }
      }
    });
  }

  async function applyMemberSmartDefaults(card, opts = {}) {
    if (!card) return 0;
    const force = Boolean(opts && opts.force);
    let filled = 0;

    const app = getApplicantProfileSignals();
    if (opts.extraGender) app.gender = normalizeBn(opts.extraGender);
    if (opts.extraDob) app.dob = standardizeDate(opts.extraDob);
    const sig = getMemberCardSignals(card, app);
    const isUnderEq18 = sig.age !== null && sig.age <= 18;
    const isWomanOver18 = sig.isFemale && sig.age !== null && sig.age > 18;

    // 1. Religion (only non-self if empty; self inherits Step 2)
    if (!sig.isSelf) {
      const relCtrl = findMemberFieldControl(card, lbl => lbl.includes('ধর্ম'));
      if (relCtrl && !readMemberControlValue(relCtrl)) {
        if (await applyMemberControlDefault(relCtrl, ['ইসলাম'], { force })) filled++;
      }
    }

    // 2. "সদস্য প্রতিবন্ধী কিনা" -> Default "না"
    const disCtrl = findMemberFieldControl(card, lbl => lbl.includes('সদস্য প্রতিবন্ধী') || lbl.includes('প্রতিবন্ধী') || lbl.includes('প্রতিবন্ধিতা'));
    if (disCtrl) {
      const cur = readMemberControlValue(disCtrl);
      if (!cur || (force && disCtrl.col.dataset.fcS8UserEdited !== 'true')) {
        if (await applyMemberControlDefault(disCtrl, ['না', 'প্রতিবন্ধী নন'], { force: !cur || force })) filled++;
      }
    }

    // 3. "স্বাস্থ্য অবস্থা/কর্মক্ষমতা*" -> Default "কর্মক্ষম"
    const healthCtrl = findMemberFieldControl(card, lbl => lbl.includes('স্বাস্থ্য অবস্থা') || lbl.includes('কর্মক্ষমতা'));
    if (healthCtrl) {
      if (await applyMemberControlDefault(healthCtrl, ['কর্মক্ষম'], { force })) filled++;
    }

    // 4. "সরকারি চাকুরিজীবী/MPO ভুক্ত শিক্ষক কি-না*" -> Radio Default "না"
    const govEmpCtrl = findMemberFieldControl(card, lbl =>
      lbl.includes('সরকারি চাকুরিজীবী') || lbl.includes('mpo') || lbl.includes('এমপিও') || lbl.includes('শিক্ষক কি')
    );
    if (govEmpCtrl) {
      if (await applyMemberControlDefault(govEmpCtrl, ['না'], { force })) filled++;
    }

    // 5. "সামাজিক নিরাপত্তা কর্মসূচির আওতাভুক্ত?*" -> Radio Default "হ্যা"
    const safetyCtrl = findMemberFieldControl(card, lbl =>
      lbl.includes('সামাজিক নিরাপত্তা কর্মসূচি') || lbl.includes('নিরাপত্তা কর্মসূচির আওতাভুক্ত')
    );
    if (safetyCtrl) {
      if (await applyMemberControlDefault(safetyCtrl, ['হ্যা', 'হ্যাঁ'], { force })) filled++;
    }

    // 6. "সমাজসেবা অধিদপ্তর থেকে কোনো প্রশিক্ষণ বা আর্থিক সুবিধা গ্রহণ করেছেন কি?*" -> Radio Default "না"
    const dssTrainCtrl = findMemberFieldControl(card, lbl =>
      (lbl.includes('সমাজসেবা অধিদপ্তর') && (lbl.includes('প্রশিক্ষণ') || lbl.includes('আর্থিক সুবিধা'))) ||
      lbl.includes('প্রশিক্ষণ বা আর্থিক সুবিধা গ্রহণ')
    );
    if (dssTrainCtrl) {
      if (await applyMemberControlDefault(dssTrainCtrl, ['না'], { force })) filled++;
    }

    // 7. Age <= 18 -> "বৈবাহিক অবস্থা*" = "অবিবাহিত" & "জীবিকা/পেশা*" = "ছাত্র/ছাত্রী"
    const maritalCtrl = findMemberFieldControl(card, lbl => lbl.includes('বৈবাহিক অবস্থা'));
    const occCtrl = findMemberFieldControl(card, lbl => lbl.includes('জীবিকা') || lbl.includes('পেশা'));

    if (isUnderEq18) {
      if (maritalCtrl) {
        const curMar = readMemberControlValue(maritalCtrl);
        const allowAgeMaritalOverride = !curMar || (curMar === 'বিবাহিত' && maritalCtrl.col.dataset.fcS8UserEdited !== 'true' && maritalCtrl.col.dataset.fcS8Under18Applied !== 'true');
        if (allowAgeMaritalOverride || force) {
          if (await applyMemberControlDefault(maritalCtrl, ['অবিবাহিত'], { force: true })) {
            maritalCtrl.col.dataset.fcS8Under18Applied = 'true';
            filled++;
          }
        }
      }
      if (occCtrl) {
        const curOcc = readMemberControlValue(occCtrl);
        const allowUnder18Occ = !curOcc || (occCtrl.col.dataset.fcS8UserEdited !== 'true' && occCtrl.col.dataset.fcS8Under18Occ !== 'true');
        if ((allowUnder18Occ || force) && (!curOcc || !curOcc.includes('ছাত্র'))) {
          if (await applyMemberControlDefault(occCtrl, ['ছাত্র/ছাত্রী', 'শিক্ষার্থী', 'ছাত্র', 'ছাত্রী'], { force: true })) {
            occCtrl.col.dataset.fcS8Under18Occ = 'true';
            filled++;
          }
        }
      }
    } else if (isWomanOver18) {
      // Women > 18 -> "জীবিকা/পেশা*" = "গৃহিণী"
      if (occCtrl) {
        const curOcc = readMemberControlValue(occCtrl);
        if (!curOcc) {
          if (await applyMemberControlDefault(occCtrl, ['গৃহিণী', 'গৃহিনী', 'গৃহস্থালি'], { force })) filled++;
        }
      }
    }

    // 8. If "বর্তমানে শিক্ষার্থী? (৩–৩৪ বছর)*" is "হ্যা" -> "পড়তে লিখতে পারেন*" = "পড়তে ও লিখতে পারেন"
    const curStuCtrl = findMemberFieldControl(card, lbl => lbl.includes('বর্তমানে শিক্ষার্থী'));
    const curStuVal = readMemberControlValue(curStuCtrl);
    if (curStuCtrl) attachMemberFieldUserGuard(curStuCtrl.col);
    if (curStuVal && curStuVal.startsWith('হ্যা')) {
      const literacyCtrl = findMemberFieldControl(card, lbl =>
        lbl.includes(normalizeBn('পড়তে লিখতে পারেন')) || lbl.includes(normalizeBn('পড়তে ও লিখতে')) || lbl.includes('সাক্ষরতা')
      );
      if (literacyCtrl) {
        if (await applyMemberControlDefault(literacyCtrl, ['পড়তে ও লিখতে পারেন', 'পড়তে ও লিখতে পারেন'], { force })) filled++;
      }
    }

    // 9. If "জীবিকা/পেশা*" is "ছাত্র/ছাত্রী" -> "সরকারি কার্ডের ধরণ*" = "উপবৃত্তি কার্ড (শিক্ষা)"
    const latestOcc = occCtrl ? readMemberControlValue(occCtrl) : '';
    if (latestOcc && (latestOcc.includes('ছাত্র/ছাত্রী') || latestOcc === 'ছাত্র' || latestOcc === 'ছাত্রী' || latestOcc.includes('শিক্ষার্থী'))) {
      const govCardCtrl = findMemberFieldControl(card, lbl =>
        lbl.includes('সরকারি কার্ডের ধরণ') || lbl.includes('সরকারি কার্ডের ধরন') || lbl.includes('কার্ডের ধরণ') || lbl.includes('কার্ডের ধরন')
      );
      if (govCardCtrl) {
        if (await applyMemberControlDefault(govCardCtrl, ['উপবৃত্তি কার্ড (শিক্ষা)', 'উপবৃত্তি কার্ড'], { force })) filled++;
      }
    }

    return filled;
  }

  async function applySmartDefaultsToAllMembers(opts = {}) {
    const force = opts && opts.force !== undefined ? Boolean(opts.force) : false;
    const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    let count = 0;
    for (const card of cards) {
      count += await applyMemberSmartDefaults(card, { force });
    }
    const sec8 = trackSection8Data();
    if (typeof handleSection9MoneyUsage === 'function') handleSection9MoneyUsage(false);
    if (!opts || opts.silent !== true) {
      showToast(`⚡ ${toBnDigits(count)}টি সদস্য ফিল্ডে স্মার্ট ডিফল্ট প্রয়োগ করা হয়েছে!${sec8 ? ` (শিক্ষার্থী: ${toBnDigits(sec8.studentCount)} জন)` : ''}`);
    }
    return count;
  }

  async function handleSection8Members(opts = {}) {
    const force = Boolean(opts && opts.force);
    const tab6 = document.querySelector('[data-family-card-tab="6"]') ||
                 Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => normalizeBn(p.textContent).includes('পারিবারিক তথ্য'));
    const sec8Data = trackSection8Data();
    if (!tab6 || !isPanelActiveVisible(tab6)) return sec8Data;

    if (isFillingSection8) {
      if (force && activeSec8Promise) {
        try { await activeSec8Promise; } catch (_) {}
        return handleSection8Members(opts);
      }
      return sec8Data;
    }
    if (!force && (Date.now() - lastSec8FillTs < 180)) return sec8Data;

    const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    if (cards.length === 0) return sec8Data;

    isFillingSection8 = true;
    const runSec8 = (async () => {
      let filled = 0;
      try {
        const preList = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
        if (preList.length > 0) {
          const isSelfCardFn = (c, idx = -1) => Boolean(c && (idx === 0 || c.classList?.contains('fm-member-card--self') || (normalizeBn(c.textContent).includes('সদস্য - ১') && normalizeBn(c.textContent).includes('নিজ'))));
          const primaryNid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
          // Ignore Member 1 in preloaded data: Card 1 auto-loads directly from Main Applicant data
          const depPre = preList.filter((m) => !(m.relation === 'নিজে' || m.relation === 'নিজ' || (primaryNid && m.docNum && m.docNum === primaryNid)));
          let curCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
          const selfCard = curCards.find(isSelfCardFn) || null;
          const hasSelf = Boolean(selfCard);
          const toFillDeps = depPre;
          let depCards = hasSelf ? curCards.filter((c) => !isSelfCardFn(c)) : curCards;
          if (depCards.length < toFillDeps.length && typeof triggerPortalAddMember === 'function') {
            const deficit = toFillDeps.length - depCards.length;
            const targetTotal = curCards.length + deficit;
            for (let k = 0; k < deficit; k++) {
              triggerPortalAddMember();
              await new Promise((r) => setTimeout(r, 25));
            }
            const waitStart = Date.now();
            while (Date.now() - waitStart < 950) {
              curCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
              if (curCards.length >= targetTotal) break;
              await new Promise((r) => setTimeout(r, 45));
            }
            depCards = hasSelf ? curCards.filter((c) => !isSelfCardFn(c)) : curCards;
          }
          for (let i = 0; i < toFillDeps.length; i++) {
            const pm = toFillDeps[i];
            const matchedExisting = depCards.find((dc) => {
              const s = typeof scrapeMemberCardSummary === 'function' ? scrapeMemberCardSummary(dc, 1) : {};
              if (pm.docNum && s.docNum && docVariantsOverlap(pm.docNum, pm.dob, s.docNum, s.dob)) return true;
              if (pm.nameBn && s.nameBn && pm.dob && s.dob && pm.dob === s.dob && typeof isSamePersonName === 'function' && isSamePersonName(pm.nameBn, s.nameBn)) return true;
              return false;
            });
            let card = matchedExisting || depCards[i];
            if (!card && typeof triggerPortalAddMember === 'function') {
              triggerPortalAddMember();
              await new Promise((r) => setTimeout(r, 340));
              curCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
              depCards = hasSelf ? curCards.filter((c) => !isSelfCardFn(c)) : curCards;
              card = depCards[i] || depCards[depCards.length - 1];
            }
            const pmSig = JSON.stringify(pm);
            if (card && (force || card.dataset.fcPreloadSig !== pmSig)) {
              await fillMemberCard(card, {
                doc_type: pm.docType || 'nid',
                doc_number: pm.docNum || '',
                dob: pm.dob || '',
                name_bn: pm.nameBn || '',
                name_en: pm.nameEn || '',
                father_name_bn: pm.fatherBn || '',
                mother_name_bn: pm.motherBn || '',
                relationship: pm.relation || '',
                age: pm.age || '',
                gender: pm.gender || '',
                marital_status: pm.maritalStatus || '',
                religion: pm.religion || 'ইসলাম',
                literacy: pm.literacy || '',
                education: pm.education || '',
                is_student: pm.isStudent || '',
                occupation: pm.occupation || '',
                annual_income: pm.annualIncome ?? '0',
                govt_job: pm.govtJob || 'না',
                disability: pm.disability || 'না',
                safety_net: pm.safetyNet || 'না',
                gov_card_type: pm.govCardType || '',
                social_training: pm.socialTraining || 'না'
              });
              card.dataset.fcPreloadSig = pmSig;
              filled++;
            }
          }
        }
        const allNow = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
        for (const card of allNow) {
          filled += await applyMemberSmartDefaults(card, { force: card.dataset?.fcPreloadSig ? false : force });
        }
      } finally {
        lastSec8FillTs = Date.now();
        isFillingSection8 = false;
        if (activeSec8Promise === runSec8) activeSec8Promise = null;
      }
      const updated = trackSection8Data();
      if (filled > 0) {
        if (typeof handleSection5AndCrossMatch === 'function') handleSection5AndCrossMatch();
        if (typeof handleSection9MoneyUsage === 'function') handleSection9MoneyUsage(false);
        updateSummaryBadge(true);
      }
      return updated;
    })();
    activeSec8Promise = runSec8;
    return runSec8;
  }

  async function syncMemberToFirestore(memberData, memberIndex) {
    try {
      const cleanId = getSafeFamilyDocId(lastExtractedData || memberData);
      if (!cleanId) {
        console.warn('[FamilyCard Extension] Skipped Firestore member sync: no family_id available');
        return false;
      }
      const cleanMemDoc = normalizeDigits(String(memberData.doc_number || memberData.nid_number || '')).replace(/[^0-9A-Za-z_-]/g, '').slice(0, 32);
      const memberDocId = `member_${memberIndex}_${cleanMemDoc || Date.now()}`.slice(0, 64);

      const memberPayload = {
        member_index: memberIndex,
        doc_type: memberData.doc_type || 'nid',
        marital_status: memberData.marital_status || memberData.marital_status_suggestion || 'বিবাহিত',
        religion: memberData.religion || 'ইসলাম',
        synced_at: new Date().toISOString(),
        doc_number: memberData.doc_number || memberData.nid_number || '',
        name_bn: memberData.name_bn || '',
        name_en: memberData.name_en || '',
        dob: memberData.dob || '',
        gender: memberData.gender || '',
        relationship: memberData.relationship || memberData.relation_suggestion || '',
        father_name_bn: memberData.father_name_bn || '',
        father_name_en: memberData.father_name_en || '',
        mother_name_bn: memberData.mother_name_bn || '',
        mother_name_en: memberData.mother_name_en || '',
        spouse_name_bn: memberData.spouse_name_bn || '',
        spouse_name_en: memberData.spouse_name_en || '',
        ocr_model_used: memberData.ocr_model_used || ''
      };
      const res = await fetchExtApi(CARDS_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          familyId: cleanId,
          fields: {
            [`member_${memberIndex}`]: { stringValue: JSON.stringify(memberPayload) },
            [memberDocId]: { stringValue: JSON.stringify(memberPayload) }
          }
        })
      });
      if (!res.ok) {
        console.warn('[FamilyCard Extension] R2 member sync HTTP error:', res.status);
        return false;
      }
      console.log('[FamilyCard Extension] Member synced to R2:', memberDocId);
      return true;
    } catch (err) {
      console.warn('[FamilyCard Extension] R2 member sync notice:', err.message);
      return false;
    }
  }

  // Compress & enhance document image on an off-screen canvas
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
          const canvas = document.createElement('canvas');
          canvas.width = swap ? (img.height || 1) : (img.width || 1);
          canvas.height = swap ? (img.width || 1) : (img.height || 1);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.translate(canvas.width / 2, canvas.height / 2);
          ctx.rotate((deg * Math.PI) / 180);
          ctx.drawImage(img, -img.width / 2, -img.height / 2);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        } catch (_) { resolve(''); }
      };
      img.src = dataUrl;
    });
  }

  function compressImageFile(file, maxDimension = 1440, quality = 0.86) {
    return new Promise((resolve, reject) => {
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = async (evt) => {
        if (isPdf) {
          resolve(evt.target.result);
          return;
        }
        let orientation = 1;
        try {
          const browserAutoExif = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('image-orientation', 'from-image');
          if (!browserAutoExif && /jpe?g/i.test(file.type || file.name || '') && typeof file.arrayBuffer === 'function') {
            orientation = parseJpegExifOrientation(await file.arrayBuffer());
          }
        } catch (_) {}
        const swapDims = orientation >= 5 && orientation <= 8;
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          let width = swapDims ? (img.height || 1) : (img.width || 1);
          let height = swapDims ? (img.width || 1) : (img.height || 1);
          if (width > maxDimension || height > maxDimension) {
            if (width > height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }

          const drawW = swapDims ? height : width;
          const drawH = swapDims ? width : height;
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          if ('filter' in ctx) ctx.filter = 'contrast(1.10) brightness(1.03) saturate(1.04)';
          ctx.save();
          applyCanvasExifOrientation(ctx, drawW, drawH, orientation);
          ctx.drawImage(img, 0, 0, drawW, drawH);
          ctx.restore();
          if (typeof window !== 'undefined' && typeof assessCanvasImageQuality === 'function') {
            window.__fcLastCapturedImageMeta = assessCanvasImageQuality(ctx, width, height);
          }
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = evt.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  window.__fcScanHistory = window.__fcScanHistory || [];

  function showModalOcrWarnings(warnings) {
    const box = document.getElementById('fc-modal-ocr-warn');
    if (!box) return;
    if (Array.isArray(warnings) && warnings.length > 0) {
      box.innerHTML = warnings.map(w => `⚠️ ${escapeHtml(w)}`).join('<br>');
      box.style.display = 'block';
    } else {
      box.style.display = 'none';
    }
  }

  // Trigger Gemini OCR via Background Service Worker
  function triggerModalOCR(base64Data) {
    const loading = document.getElementById('fc-modal-loading');
    const btnCamera = document.getElementById('fc-modal-btn-camera');
    const btnSubmit = document.getElementById('fc-modal-btn-submit');
    const maritalStatus = document.getElementById('fc-modal-marital')?.value || 'বিবাহিত';
    const religion = document.getElementById('fc-modal-religion')?.value || 'ইসলাম';
    const mobileNumber = document.getElementById('fc-modal-mobile')?.value?.trim() || '';
    const docTypeChoice = window.__fcModalDocChoice || document.getElementById('fc-modal-doc-type')?.value || 'auto';

    const imgCheck = typeof validateOcrImageInput === 'function'
      ? validateOcrImageInput(base64Data)
      : { ok: true, mime: 'image/jpeg' };
    if (!imgCheck.ok) {
      showModalOcrWarnings([imgCheck.error || 'ছবি বা ডকুমেন্ট ডেটা সঠিক নয়।']);
      alert(imgCheck.error || 'ছবি বা ডকুমেন্ট ডেটা সঠিক নয়।');
      return;
    }
    const capMeta = typeof window !== 'undefined' ? window.__fcLastCapturedImageMeta : null;
    if (capMeta && capMeta.qualityOk === false && capMeta.issue && imgCheck.mime !== 'application/pdf') {
      const proceedBadImg = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(`⚠️ ছবি মান নিরাপত্তা সতর্কতা:\n${capMeta.issue}\n\nতবুও কি এই ছবি দিয়ে OCR চালাতে চান?`)
        : true;
      if (!proceedBadImg) return;
    }

    showModalOcrWarnings([]);
    loading.style.display = 'flex';
    btnCamera.style.display = 'none';
    btnSubmit.style.display = 'none';

    const detectedMime = imgCheck.mime || 'image/jpeg';

    const modalProvider = document.getElementById('fc-modal-ai-provider')?.value || aiProvider || 'economy';
    const modalKeySlot = document.getElementById('fc-modal-default-key')?.value || defaultKeySlot || 'deepseek';
    const modalGemModel = document.getElementById('fc-modal-gemini-model')?.value || geminiModel || DEFAULT_GEMINI_MODEL;
    const modalDsModel = document.getElementById('fc-modal-deepseek-model')?.value || deepseekModel || 'deepseek-flash';
    aiProvider = modalProvider;
    defaultKeySlot = modalKeySlot;
    geminiModel = modalGemModel;
    deepseekModel = modalDsModel;
    localStorage.setItem('fc_ai_provider', modalProvider);
    localStorage.setItem('fc_default_key_slot', modalKeySlot);
    localStorage.setItem('fc_gemini_model', modalGemModel);
    localStorage.setItem('fc_deepseek_model', modalDsModel);

    const useDsMsg = modalProvider === 'deepseek' || (modalKeySlot === 'deepseek' && Boolean(deepseekApiKey) && (modalProvider === 'economy' || modalProvider === 'auto'));
    const headline = useDsMsg
      ? `DeepSeek (${modalDsModel}) দিয়ে ডকুমেন্ট স্ক্যান হচ্ছে...`
      : `${modalGemModel} দিয়ে ডকুমেন্ট স্ক্যান হচ্ছে...`;
    startExtModalProgress(headline);

    const sendExtOcrOnce = (imgDataUrl, mime) => new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'ocr_nid_direct',
        imageBase64: imgDataUrl,
        mimeType: mime,
        maritalStatus,
        religion,
        mobileNumber,
        docType: docTypeChoice,
        aiProvider: modalProvider,
        defaultKeySlot: modalKeySlot,
        geminiModel: modalGemModel,
        deepseekModel: modalDsModel,
        apiKey: geminiApiKey,
        deepseekApiKey: deepseekApiKey
      }, (resp) => resolve({ resp, lastErr: chrome.runtime.lastError }));
    });

    (async () => {
      let { resp: response, lastErr } = await sendExtOcrOnce(base64Data, detectedMime);
      if (!lastErr && response?.success && response?.data && /^image\//i.test(detectedMime)) {
        const d0 = response.data;
        const needRot = d0.doc_type === 'unknown' || (d0.confidence === 'low' && !d0.name_bn && !d0.name_en && !d0.doc_number);
        if (needRot) {
          for (const rotDeg of [90, 270, 180]) {
            updateExtModalProgress(92, `রোটেশন যাচাই (${toBnDigits(rotDeg)}°)`, `${headline} (${toBnDigits(rotDeg)}°)`);
            const rotUrl = await rotateImageDataUrl(base64Data, rotDeg);
            if (!rotUrl) continue;
            const rotTry = await sendExtOcrOnce(rotUrl, 'image/jpeg');
            const rd = rotTry?.resp?.data;
            if (!rotTry.lastErr && rotTry?.resp?.success && rd && rd.doc_type !== 'unknown' && (rd.name_bn || rd.name_en || rd.doc_number)) {
              rd.ocr_rotated_deg = rotDeg;
              response = rotTry.resp;
              lastErr = rotTry.lastErr;
              break;
            }
          }
        }
      }
      stopExtModalProgress(response && response.success ? 100 : 0, response && response.success ? 'সম্পন্ন!' : 'ত্রুটি');
      loading.style.display = 'none';
      btnCamera.style.display = 'flex';

      if (lastErr) {
        if (btnSubmit) btnSubmit.style.display = 'flex';
        fcLogTelemetry('error', 'triggerModalOCR-runtime', lastErr.message, `provider=${modalProvider}`);
        alert('OCR রিকোয়েস্ট এরর: ' + lastErr.message);
        return;
      }

      if (response && response.success && response.data) {
        const curFid = scrapeFamilyId() || '';
        const data = normalizeApplicantPayload({
          ...response.data,
          family_id: response.data.family_id || curFid
        });
        if (!data || data.doc_type === 'unknown' || (!data.name_bn && !data.name_en && !data.doc_number)) {
          const rejMsg = (data?.ocr_warnings && data.ocr_warnings[0]) || 'ছবিটি বৈধ বাংলাদেশী NID বা জন্ম নিবন্ধন সনদ হিসেবে শনাক্ত হয়নি। অনুগ্রহ করে পরিষ্কার ছবি তুলুন।';
          showModalOcrWarnings([rejMsg]);
          showToast(`🚫 ${rejMsg}`);
          return;
        }
        if (activeScanTarget?.type === 'applicant') {
          const appAge = typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(data.dob || '', '') : null;
          if (!Array.isArray(data.ocr_warnings)) data.ocr_warnings = [];
          if (data.doc_type === 'birth_certificate') {
            data.ocr_warnings.push('মূল আবেদনকারীর ক্ষেত্রে জন্ম নিবন্ধন শনাক্ত হয়েছে — ১৮+ NID কার্ড ব্যবহার করা উত্তম।');
          } else if (typeof appAge === 'number' && appAge < 18) {
            data.ocr_warnings.push(`মূল আবেদনকারীর বয়স ${toBnDigits(appAge)} বছর (<১৮) — জন্মতারিখ ও NID যাচাই করুন।`);
          }
        }
        window.__fcLastScannedAny = data;
        const warnings = Array.isArray(data.ocr_warnings) ? [...data.ocr_warnings] : [];
        if (data.needs_review === true && !warnings.some(w => /যাচাই|Needs Review|পড়া যায়নি|ঝাপসা/i.test(w))) {
          warnings.unshift('যাচাই প্রয়োজন (Needs Review): ডকুমেন্টের কিছু অংশ অস্পষ্ট বা অসম্পূর্ণ — সাবমিটের আগে তথ্য মিলিয়ে নিন।');
        }
        if (data.ocr_usage) {
          recordScanCostUsage(data.ocr_usage);
          if (typeof window.__fcRenderModalCostCard === 'function') window.__fcRenderModalCostCard();
        }
        const costTag = data.ocr_usage
          ? `💰 $${Number(data.ocr_usage.costUsd || 0).toFixed(5)} (~৳${Number(data.ocr_usage.costBdt || 0).toFixed(3)})`
          : '';

        window.__fcScanHistory.unshift({
          target: activeScanTarget.type,
          doc_type: data.doc_type,
          doc_number: data.doc_number,
          name_bn: data.name_bn || '',
          dob: data.dob || '',
          data,
          model: data.ocr_model_used || '',
          usage: data.ocr_usage || null,
          warnings,
          at: new Date().toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' })
        });
        if (window.__fcScanHistory.length > 20) window.__fcScanHistory.length = 20;
        if (typeof rememberOcrSnapshot === 'function') rememberOcrSnapshot(data);
        if (typeof recordOcrAnalyticsEvent === 'function') {
          recordOcrAnalyticsEvent({
            collectorName: localStorage.getItem('fc_oa_collector_name') || localStorage.getItem('fc_device_name') || 'অপারেটর (এক্সটেনশন)',
            docNum: data.doc_number || data.nid_number || data.birth_reg_no || '',
            targetType: activeScanTarget?.type || 'applicant',
            ocrModel: data.ocr_model_used || '',
            correctedFields: [],
            totalFields: 7,
            hadWarnings: Boolean(data.needs_review || warnings.length > 0)
          });
        }
        if (typeof saveOfflineScanImage === 'function') {
          const curDocKey = data.doc_number || data.nid_number || data.birth_reg_no || '';
          saveOfflineScanImage({
            fid: data.family_id || curFid || curDocKey || 'default',
            docNum: curDocKey,
            targetType: activeScanTarget?.type || 'applicant',
            memberName: data.name_bn || data.name_en || '',
            ocrProvider: data.ocr_model_used || '',
            dataUrl: base64Data
          }).then(() => {
            if (typeof refreshExtOfflineCacheUi === 'function') refreshExtOfflineCacheUi();
          }).catch(() => {});
        }

        showModalOcrWarnings(warnings);

        const activeExtNlDlg = (typeof isExtRoomFeatureAuthorized !== 'function' || isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) && typeof getActiveExtNotListedDialog === 'function' ? getActiveExtNotListedDialog() : null;
        if (activeExtNlDlg) {
          data._scanned_from_image = true;
          lastExtractedData = data;
          closeScannerModal();
          updateWidgetPreview(data);
          const filledNl = fillExtNotListedEntryDialog(data, activeExtNlDlg, { overwriteExisting: true });
          if (typeof setScanTarget === 'function') setScanTarget('applicant');
          showToast(filledNl > 0
            ? `✅ বাদ পড়া তালিকার ফর্মে ${toBnDigits(filledNl)}টি তথ্য বসানো হয়েছে (${data.name_bn || data.doc_number || ''})!${costTag ? ` ${costTag}` : ''}`
            : `⚠️ স্ক্যান সম্পন্ন হয়েছে, কিন্তু ডায়ালগ ফিল্ড পূরণ করা যায়নি।`);
          return;
        }

        if (activeScanTarget.type === 'member') {
          const isExplicitPreTarget = typeof activeScanTarget.index === 'string' && activeScanTarget.index.startsWith('pre_');
          const explicitPreIdx = isExplicitPreTarget
            ? parseInt(activeScanTarget.index.slice(4), 10)
            : (typeof activeScanTarget.index === 'number' ? activeScanTarget.index - 2 : null);
          const explicitCardIdx = typeof activeScanTarget.index === 'number' ? activeScanTarget.index : null;
          const dup = typeof findDuplicateMemberMatch === 'function'
            ? findDuplicateMemberMatch(data, { excludeCardIndex: explicitCardIdx, excludePreIndex: explicitPreIdx })
            : { matched: false };
          if (dup && dup.matched) {
            const dupMsg = dup.isSelf
              ? `🚫 ডুপ্লিকেট প্রতিরোধ: "${data.name_bn || data.name_en || data.doc_number}" ইতোমধ্যেই মূল আবেদনকারী (সদস্য - ১) হিসেবে নিবন্ধিত! একই ব্যক্তিকে সদস্য ২+ হিসেবে যোগ করা যাবে না।`
              : `🚫 ডুপ্লিকেট সদস্য প্রতিরোধ: "${data.name_bn || data.name_en || data.doc_number}" (${data.doc_number || data.dob || ''}) ইতোমধ্যেই "সদস্য - ${toBnDigits(dup.memberNum)}" হিসেবে যুক্ত আছেন — একই সদস্য দুইবার যোগ করা যাবে না!`;
            showModalOcrWarnings([dupMsg, ...warnings]);
            showToast(dupMsg);
            if (typeof alert === 'function') alert(dupMsg);
            return;
          }

          closeScannerModal();
          confirmedExtRescanSlotKey = '';
          let targetCard = activeScanTarget.card;
          if (!targetCard) {
            const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
            if (activeScanTarget.index === 'new') {
              if (cards.length > 0 && typeof triggerPortalAddMember === 'function') {
                triggerPortalAddMember();
                await new Promise(r => setTimeout(r, 450));
                const updatedCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
                targetCard = updatedCards[updatedCards.length - 1];
              }
            } else if (typeof activeScanTarget.index === 'number' && cards[activeScanTarget.index - 1]) {
              targetCard = cards[activeScanTarget.index - 1];
            } else if (!isExplicitPreTarget) {
              targetCard = cards.find((c, i) => {
                const isSelf = i === 0 || c.classList.contains('fm-member-card--self') || (c.textContent.includes('সদস্য - ১') && c.textContent.includes('নিজ'));
                if (isSelf) return false;
                const info = typeof getMemberSlotFilledInfo === 'function' ? getMemberSlotFilledInfo(c, i + 1) : { isFilled: false };
                return !info.isFilled && c.dataset.fcMemberAutoFilled !== 'true';
              });

              if (!targetCard && cards.length > 0 && typeof triggerPortalAddMember === 'function') {
                triggerPortalAddMember();
                await new Promise(r => setTimeout(r, 450));
                const updatedCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
                targetCard = updatedCards[updatedCards.length - 1];
              }
            }
          }

          const relChoice = document.getElementById('fc-modal-relation-select')?.value;
          if (relChoice && relChoice !== 'auto') {
            data.relationship = relChoice;
          } else {
            const appSignals = typeof getApplicantProfileSignals === 'function' ? getApplicantProfileSignals() : {};
            const existingPre = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
            data.relationship = typeof inferSmartMemberRelation === 'function'
              ? inferSmartMemberRelation(data, appSignals, existingPre)
              : (data.relation_suggestion || '');
          }

          if (typeof upsertPreloadedFamilyMember === 'function') {
            upsertPreloadedFamilyMember({
              relation: data.relationship || 'অন্যান্য',
              nameBn: data.name_bn || '',
              nameEn: data.name_en || '',
              docType: data.doc_type || 'nid',
              docNum: data.doc_number || data.nid_number || '',
              dob: data.dob || '',
              gender: data.gender || '',
              fatherBn: data.father_name_bn || '',
              motherBn: data.mother_name_bn || '',
              maritalStatus: data.marital_status || data.marital_status_suggestion || '',
              religion: data.religion || 'ইসলাম',
              safetyNet: data.safety_net || 'না',
              govCardType: data.gov_card_type || ''
            }, {
              rejectDuplicate: activeScanTarget.index === 'new' || activeScanTarget.index === 'auto',
              allowPreIndex: explicitPreIdx
            });
          }

          if (targetCard) {
            await fillMemberCard(targetCard, data);
            handleSection5AndCrossMatch();
            if (typeof injectMemberCardButtons === 'function') injectMemberCardButtons();
            if (typeof updateMemberSelectDropdown === 'function') updateMemberSelectDropdown('auto');
            const allCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
            const realIdx = allCards.indexOf(targetCard);
            const cardIdx = realIdx >= 0 ? (realIdx + 1) : ((typeof activeScanTarget.index === 'number') ? activeScanTarget.index : allCards.length || 2);
            syncMemberToFirestore(data, cardIdx);
            if (warnings.length > 0) {
              showToast(`⚠️ সদস্য (${data.name_bn || data.doc_number}) পূরণ — সতর্কতা: ${warnings[0]}${costTag ? ` • ${costTag}` : ''}`);
            } else {
              showToast(`✅ সদস্য (${data.name_bn || data.doc_number}) প্রিলোড ও পূরণ হয়েছে!${costTag ? ` ${costTag}` : ''}`);
            }
          } else {
            if (typeof updateMemberSelectDropdown === 'function') updateMemberSelectDropdown('auto');
            showToast(`✅ সদস্য (${data.name_bn || data.doc_number}) ধাপ ২ প্রিলোড তালিকায় যুক্ত হয়েছে — ধাপ ৫, ৭ ও ৮-এ অটো বসবে!`);
          }
          if (typeof setScanTarget === 'function') setScanTarget('member', null, 'auto');
        } else {
          data._scanned_from_image = true;
          lastExtractedData = data;
          cacheFamilyScan(data);
          if (typeof window !== 'undefined') {
            window.__fcMainApplicantStoredFid = data.family_id || scrapeFamilyId() || '__active__';
          }
          closeScannerModal();
          adoptOrStartPortalTimerForScan(data, { startReason: 'ext_modal_ocr_scan' });
          window.__fcStep1FilledKey = '';
          updateWidgetPreview(data);
          await fillFormFields(data, { overwriteExisting: true });
          if (typeof injectSection2Toolbar === 'function') {
            const tab1Refresh = document.querySelector('[data-family-card-tab="1"]');
            if (tab1Refresh && typeof isPanelActiveVisible === 'function' && isPanelActiveVisible(tab1Refresh)) {
              injectSection2Toolbar(tab1Refresh);
            }
          }
          if (typeof setScanTarget === 'function') setScanTarget('member', null, 'auto');
          syncToFirestore(data);
          if (warnings.length > 0) {
            showToast(`⚠️ NID তথ্য পূরণ — সতর্কতা: ${warnings[0]}${costTag ? ` • ${costTag}` : ''} • পরবর্তী স্ক্যান: সদস্য ২+`);
          } else {
            showToast(`✅ মূল আবেদনকারীর NID সংরক্ষিত হয়েছে! পরবর্তী স্ক্যান পরিবারের সদস্য ট্যাবে যাবে।${costTag ? ` ${costTag}` : ''}`);
          }
        }
        updateSummaryBadge(true);
      } else {
        if (btnSubmit) btnSubmit.style.display = 'flex';
        const safeErr = typeof sanitizeOcrSecretText === 'function' ? sanitizeOcrSecretText(response?.error || 'OCR failed') : (response?.error || 'OCR failed');
        fcLogTelemetry('error', 'triggerModalOCR-failed', safeErr, `provider=${modalProvider}`);
        alert('ডকুমেন্ট বিশ্লেষণ ব্যর্থ: ' + (safeErr || 'সঠিক NID বা জন্ম নিবন্ধন ছবি পাওয়া যায়নি।'));
      }
    })();
  }

  // --- Cross-Device Room Messaging & Cloud/Socket Bridge ---
  const ROOM_EDGE_API = 'https://familycard-10n.pages.dev/api/v2/room-messages';
  const SILENT_ROOM_MSG_TYPES = new Set(['survey_house_saved', 'survey_timer_ended', 'application_queued', 'application_status']);
  function normalizeRoomCode(r) {
    const clean = String(r || 'FC-101').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    return clean.length >= 2 ? clean : 'FC-101';
  }
  const myClientId = (() => {
    const saved = String(localStorage.getItem('fc_client_id') || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24);
    if (saved && saved.startsWith('ext_')) {
      if (saved !== localStorage.getItem('fc_client_id')) localStorage.setItem('fc_client_id', saved);
      return saved;
    }
    const id = 'ext_' + Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(0, 8).padEnd(6, '0');
    localStorage.setItem('fc_client_id', id);
    return id;
  })();
  let roomAutoFillEnabled = localStorage.getItem('fc_room_autofill') === '1';
  const roomMsgMap = new Map();
  let lastRoomMetaSig = '';
  let lastRoomClearedMs = 0;
  let roomUnreadCount = 0;
  let pendingReplyMsg = null;
  let roomBootstrapped = false;
  let roomSwitchTimer = null;
  let roomFetchInFlight = false;
  let pendingRoomForceFull = false;

  function extractActivePeersFromFields(mf = {}, nowMs = Date.now()) {
    const peerFields = mf?.peers?.mapValue?.fields;
    if (!peerFields || typeof peerFields !== 'object') return [];
    const out = [];
    for (const [id, val] of Object.entries(peerFields)) {
      const pf = val?.mapValue?.fields;
      if (!pf) continue;
      const seenAt = Number(pf.seenAt?.integerValue || pf.seenAt?.doubleValue || 0);
      if (nowMs - seenAt <= 45000) {
        out.push({
          id,
          name: pf.name?.stringValue || 'ডিভাইস',
          client: pf.client?.stringValue || '',
          seenAt
        });
      }
    }
    return out.sort((a, b) => b.seenAt - a.seenAt);
  }

  function renderPeersStatus(peers = [], targetRoom = roomCode) {
    const list = Array.isArray(peers) ? peers : [];
    const hasSelf = list.some(p => p.id === myClientId);
    const totalCount = hasSelf ? list.length : (list.length + 1);
    const others = list.filter(p => p.id !== myClientId);
    const dotEl = document.getElementById('fc-chat-peers-dot');
    const stEl = document.getElementById('fc-chat-status');

    if (others.length > 0) {
      const summary = others.slice(0, 3).map((p) => {
        const tag = p.client === 'companion' ? 'মোবাইল' : (p.client === 'bookmarklet' ? 'বুকমার্কলেট' : (p.client || 'ওয়েব'));
        return `${p.name || 'ডিভাইস'} (${tag})`;
      }).join(', ');
      if (dotEl) {
        dotEl.textContent = `● ${toBnDigits(totalCount)}`;
        dotEl.style.display = 'inline-block';
      }
      if (stEl) {
        stEl.style.color = '#065f46';
        stEl.textContent = `${socket && socket.connected ? '🟢 সার্ভার + রুম' : '🟢 রুম'} "${targetRoom}": ${toBnDigits(totalCount)}টি ডিভাইস যুক্ত — ${summary}${others.length > 3 ? ` +${others.length - 3}` : ''}`;
      }
    } else {
      if (dotEl) dotEl.style.display = 'none';
      if (stEl) {
        stEl.style.color = '#92400e';
        stEl.textContent = `🟡 রুম "${targetRoom}": আপনি যুক্ত — অন্য ফোনে familycard-10n.pages.dev খুলুন`;
      }
    }
  }

  function updateChatBadge() {
    const badge = document.getElementById('fc-chat-badge');
    if (!badge) return;
    if (roomUnreadCount > 0) {
      badge.textContent = toBnDigits(roomUnreadCount);
      badge.style.display = 'inline-block';
    } else {
      badge.style.display = 'none';
    }
  }

  function ensureChatModal() {
    let cm = document.getElementById('fc-chat-modal');
    if (cm) return cm;
    cm = document.createElement('div');
    cm.id = 'fc-chat-modal';
    cm.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(15,23,42,0.68); backdrop-filter:blur(2px); z-index:2147483645; display:none; align-items:center; justify-content:center; padding:12px; box-sizing:border-box; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;';
    cm.innerHTML = `
      <div style="background:#fff; width:100%; max-width:500px; border-radius:16px; overflow:hidden; box-shadow:0 20px 40px rgba(0,0,0,0.35); display:flex; flex-direction:column; max-height:90vh;">
        <div style="background:linear-gradient(135deg, #4f46e5, #3730a3); color:#fff; padding:12px 16px; display:flex; justify-content:space-between; align-items:center;">
          <h3 style="margin:0; font-size:15px; font-weight:700;">💬 রুম মেসেঞ্জার ও ডাটা শেয়ার</h3>
          <span id="fc-chat-close-btn" style="cursor:pointer; font-size:20px; font-weight:bold;">&times;</span>
        </div>
        <div style="padding:12px; display:flex; flex-direction:column; gap:8px; overflow-y:auto;">
          <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:8px; display:flex; flex-direction:column; gap:6px;">
            <div style="display:flex; gap:8px;">
              <div style="flex:1; display:flex; flex-direction:column; gap:3px;">
                <label for="fc-chat-room-input" style="font-size:11px; font-weight:700; color:#334155;">🔗 রুম কোড:</label>
                <input type="text" id="fc-chat-room-input" value="${escapeHtml(roomCode)}" maxlength="20" style="padding:6px 8px; border:1px solid #cbd5e1; border-radius:6px; font-size:12px; font-weight:700; text-transform:uppercase;">
              </div>
              <div style="flex:1; display:flex; flex-direction:column; gap:3px;">
                <label for="fc-chat-device-name" style="font-size:11px; font-weight:700; color:#334155;">📱 আমার নাম:</label>
                <input type="text" id="fc-chat-device-name" value="${escapeHtml(myDeviceName)}" maxlength="32" style="padding:6px 8px; border:1px solid #cbd5e1; border-radius:6px; font-size:12px;">
              </div>
            </div>
            <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
              <button type="button" id="fc-chat-room-join" class="fc-chat-chip primary">✅ রুম সেভ/যোগ</button>
              <button type="button" id="fc-chat-room-link" class="fc-chat-chip accent">🔗 ফোনের লিংক কপি</button>
              <label style="font-size:11px; font-weight:700; color:#334155; display:inline-flex; align-items:center; gap:4px; margin:0; cursor:pointer;">
                <input type="checkbox" id="fc-chat-room-autofill" style="width:auto;" ${roomAutoFillEnabled ? 'checked' : ''}> ⚡ NID এলে অটো-ফিল
              </label>
              <button type="button" id="fc-chat-refresh" class="fc-chat-chip" title="রিফ্রেশ">🔄</button>
              <button type="button" id="fc-chat-clear" class="fc-chat-chip" title="মুছুন">🗑️</button>
            </div>
            <div id="fc-chat-status" style="font-size:10.5px; color:#0f766e; font-weight:700;">☁️ ক্লাউড রুম সক্রিয় (${escapeHtml(roomCode)})</div>
          </div>

          <div id="fc-chat-feed" class="fc-chat-feed">
            <div style="text-align:center; color:#64748b; padding:22px 8px;">লোড হচ্ছে...</div>
          </div>

          <div id="fc-chat-reply-bar" style="display:none; align-items:center; justify-content:space-between; background:#eef2ff; border-left:3px solid #4f46e5; padding:4px 8px; border-radius:6px; font-size:11px;">
            <span id="fc-chat-reply-txt"></span>
            <button type="button" id="fc-chat-reply-cancel" style="border:none; background:none; font-weight:bold; cursor:pointer;">✕</button>
          </div>

          <div style="display:flex; flex-wrap:wrap; gap:5px;">
            <button type="button" id="fc-chat-share-nid" class="fc-chat-chip primary">🪪 শেষ স্ক্যান পাঠান</button>
            <button type="button" id="fc-chat-share-sum" class="fc-chat-chip accent">📊 সারসংক্ষেপ</button>
            <button type="button" class="fc-chat-chip" data-ext-qmsg="✅ কাজ সম্পন্ন">✅ সম্পন্ন</button>
            <button type="button" class="fc-chat-chip" data-ext-qmsg="মোবাইল নম্বর পাঠান 📱">📱 নম্বর দিন</button>
          </div>

          <div style="display:flex; gap:6px;">
            <input type="text" id="fc-chat-input" placeholder="মেসেজ, মোবাইল নম্বর বা তথ্য লিখুন..." style="flex:1; padding:8px 10px; border:1.5px solid #cbd5e1; border-radius:8px; font-size:12.5px;">
            <button type="button" id="fc-chat-send" style="background:#4f46e5; color:#fff; border:none; border-radius:8px; padding:8px 14px; font-weight:700; font-size:12.5px; cursor:pointer;">📤</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(cm);

    cm.querySelector('#fc-chat-close-btn').onclick = () => { cm.style.display = 'none'; };
    cm.onclick = (e) => { if (e.target === cm) cm.style.display = 'none'; };

    const inpRoom = cm.querySelector('#fc-chat-room-input');
    const inpName = cm.querySelector('#fc-chat-device-name');
    const chkAuto = cm.querySelector('#fc-chat-room-autofill');

    const applyRoomJoin = (notify = false) => {
      const nextRoom = normalizeRoomCode(inpRoom.value);
      inpRoom.value = nextRoom;
      myDeviceName = inpName.value.trim() || 'পিসি-এক্সটেনশন';
      localStorage.setItem('fc_device_name', myDeviceName);
      if (nextRoom !== roomCode) {
        roomCode = nextRoom;
        localStorage.setItem('fc_room_code', roomCode);
        const roomEl = document.getElementById('fc-ui-room');
        if (roomEl) roomEl.textContent = roomCode;
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
          chrome.storage.sync.set({ roomCode, deviceName: myDeviceName });
        }
        roomMsgMap.clear();
        lastRoomMetaSig = '';
        lastRoomClearedMs = 0;
        roomBootstrapped = false;
        roomUnreadCount = 0;
        pendingReplyMsg = null;
        if (typeof updateChatBadge === 'function') updateChatBadge();
        renderChatFeed();
        if (socket && socket.connected) {
          socket.emit('join-room', { room: roomCode, clientName: myDeviceName, clientType: 'extension' });
        }
        if (typeof fetchExtTopQueueApplications === 'function') fetchExtTopQueueApplications(true);
      }
      const stEl = cm.querySelector('#fc-chat-status');
      if (stEl) {
        stEl.style.color = '#1e40af';
        stEl.textContent = `⏳ রুম "${roomCode}"-এ যুক্ত হচ্ছে...`;
      }
      fetchRoomMessages(true);
      if (notify) showToast(`🔗 রুম "${roomCode}"-এ যুক্ত হয়েছেন!`);
    };

    cm.querySelector('#fc-chat-room-join').onclick = () => {
      clearTimeout(roomSwitchTimer);
      applyRoomJoin(true);
    };
    inpRoom.addEventListener('input', () => {
      clearTimeout(roomSwitchTimer);
      roomSwitchTimer = setTimeout(() => {
        const nextRoom = normalizeRoomCode(inpRoom.value);
        if (nextRoom !== roomCode) applyRoomJoin(false);
      }, 550);
    });
    inpRoom.addEventListener('change', () => {
      clearTimeout(roomSwitchTimer);
      applyRoomJoin(true);
    });
    inpName.addEventListener('change', () => {
      myDeviceName = inpName.value.trim() || 'পিসি-এক্সটেনশন';
      localStorage.setItem('fc_device_name', myDeviceName);
      fetchRoomMessages(false);
    });

    cm.querySelector('#fc-chat-room-link').onclick = async () => {
      const r = normalizeRoomCode(inpRoom.value);
      const url = `https://familycard-10n.pages.dev/?room=${encodeURIComponent(r)}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast('🔗 ফোনের রুম লিংক কপি হয়েছে — অন্য ফোনে খুলুন!');
      } catch (_) {
        prompt('এই রুম লিংকটি অন্য ডিভাইসে খুলুন:', url);
      }
    };

    if (chkAuto) {
      chkAuto.onchange = () => {
        roomAutoFillEnabled = chkAuto.checked;
        localStorage.setItem('fc_room_autofill', roomAutoFillEnabled ? '1' : '0');
      };
    }

    cm.querySelector('#fc-chat-refresh').onclick = () => fetchRoomMessages(true);
    cm.querySelector('#fc-chat-clear').onclick = async () => {
      if (!confirm(`রুম "${roomCode}"-এর সব মেসেজ মুছবেন?`)) return;
      const clearedAt = Date.now();
      lastRoomClearedMs = clearedAt;
      roomMsgMap.clear();
      renderChatFeed();
      if (socket && socket.connected) socket.emit('clear-room-messages', { room: roomCode });
      const delHdrs = typeof getExtApiHeaders === 'function' ? getExtApiHeaders(roomCode) : {};
      if (delHdrs['x-device-session']) {
        await fetch(`${ROOM_EDGE_API}?room=${encodeURIComponent(roomCode)}`, { method: 'DELETE', headers: delHdrs, cache: 'no-store' }).catch(() => null);
      }
      lastRoomMetaSig = `${roomCode}||${clearedAt}`;
      showToast(`🗑️ রুম "${roomCode}" চ্যাট ক্লিয়ার হয়েছে`);
    };

    cm.querySelector('#fc-chat-reply-cancel').onclick = () => {
      pendingReplyMsg = null;
      cm.querySelector('#fc-chat-reply-bar').style.display = 'none';
    };

    cm.querySelector('#fc-chat-share-nid').onclick = () => {
      let d = window.__fcLastScannedAny || lastExtractedData;
      if (!d) {
        const s = collectFullFamilyCardSummary();
        if (s.applicant && (s.applicant.nameBn || s.applicant.nid)) {
          d = {
            doc_type: 'nid',
            doc_number: s.applicant.nid || '',
            nid_number: s.applicant.nid || '',
            name_bn: s.applicant.nameBn || '',
            mobile_number: s.applicant.mobile || '',
            family_id: s.familyId || ''
          };
        }
      }
      if (!d) {
        showToast('⚠️ শেয়ার করার মতো স্ক্যান করা NID পাওয়া যায়নি।');
        return;
      }
      sendRoomMessage({
        type: 'nid_data',
        text: `🪪 ${d.name_bn || d.name_en || ''} (${d.doc_number || d.nid_number || d.birth_reg_no || ''})`,
        payload: d
      });
    };

    cm.querySelector('#fc-chat-share-sum').onclick = () => {
      const s = collectFullFamilyCardSummary();
      const txt = buildBanglaSummaryReportText(s);
      sendRoomMessage({
        type: 'summary',
        text: txt,
        payload: { familyId: s.familyId, readinessPct: s.readinessPct, memberCount: s.members.length }
      });
    };

    cm.querySelectorAll('[data-ext-qmsg]').forEach((b) => {
      b.onclick = () => sendRoomMessage({ type: 'text', text: b.getAttribute('data-ext-qmsg') });
    });

    const msgInp = cm.querySelector('#fc-chat-input');
    const submitChat = () => {
      const txt = msgInp.value.trim();
      if (!txt) return;
      msgInp.value = '';
      sendRoomMessage({ type: 'text', text: txt });
    };
    cm.querySelector('#fc-chat-send').onclick = submitChat;
    msgInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitChat(); }
    });

    cm.querySelector('#fc-chat-feed').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-chat-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-chat-act');
      const mid = btn.getAttribute('data-mid');
      const msg = roomMsgMap.get(mid);
      if (!msg) return;

      if (act === 'fill-applicant' && msg.payload) {
        const curFid = scrapeFamilyId() || '';
        const norm = normalizeApplicantPayload({
          ...msg.payload,
          family_id: msg.payload.family_id || curFid
        });
        lastExtractedData = norm;
        cacheFamilyScan(norm);
        window.__fcStep1FilledKey = '';
        updateWidgetPreview(norm);
        cm.style.display = 'none';
        await fillFormFields(norm, { overwriteExisting: true });
        updateSummaryBadge(true);
        showToast(`⚡ রুম থেকে "${norm.name_bn || norm.doc_number}" আবেদনকারী ফর্মে পূরণ হয়েছে!`);
      } else if (act === 'fill-member' && msg.payload) {
        const normMember = normalizeApplicantPayload(msg.payload);
        const dup = typeof findDuplicateMemberMatch === 'function' ? findDuplicateMemberMatch(normMember) : { matched: false };
        if (dup && dup.matched) {
          const dupMsg = dup.isSelf
            ? `🚫 "${normMember.name_bn || normMember.doc_number}" মূল আবেদনকারী (সদস্য ১) — সদস্য কার্ডে দুইবার যোগ করা যাবে না!`
            : `🚫 "${normMember.name_bn || normMember.doc_number}" ইতোমধ্যেই "সদস্য - ${toBnDigits(dup.memberNum)}" হিসেবে যুক্ত আছেন — ডুপ্লিকেট যোগ বন্ধ করা হয়েছে!`;
          showToast(dupMsg);
          if (typeof alert === 'function') alert(dupMsg);
          return;
        }
        cm.style.display = 'none';
        if (typeof upsertPreloadedFamilyMember === 'function') {
          upsertPreloadedFamilyMember({
            relation: normMember.relationship || normMember.relation_suggestion || 'অন্যান্য',
            nameBn: normMember.name_bn || '',
            nameEn: normMember.name_en || '',
            docType: normMember.doc_type || 'nid',
            docNum: normMember.doc_number || normMember.nid_number || normMember.birth_reg_no || '',
            dob: normMember.dob || '',
            gender: normMember.gender || '',
            fatherBn: normMember.father_name_bn || '',
            motherBn: normMember.mother_name_bn || '',
            maritalStatus: normMember.marital_status || normMember.marital_status_suggestion || '',
            religion: normMember.religion || 'ইসলাম'
          }, { rejectDuplicate: true });
        }
        const cards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
        const isSelfCardNode = (c, i) => Boolean(!c || i === 0 || c.classList.contains('fm-member-card--self') || (normalizeBn(c.textContent).includes('সদস্য - ১') && normalizeBn(c.textContent).includes('নিজ')));
        let targetCard = cards.find((c, i) => {
          if (isSelfCardNode(c, i)) return false;
          const textInputs = Array.from(c.querySelectorAll('input[type="text"]:not([disabled]):not([readonly])'));
          const hasText = textInputs.some(inp => String(inp.value || '').trim().length > 0);
          return !hasText && c.dataset.fcMemberAutoFilled !== 'true';
        });
        if (!targetCard) {
          const prevCount = cards.length;
          triggerPortalAddMember();
          await new Promise(r => setTimeout(r, 450));
          const updated = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
          const candidate = updated.length > prevCount ? updated[updated.length - 1] : null;
          if (candidate && !isSelfCardNode(candidate, updated.length - 1)) {
            targetCard = candidate;
          }
        }
        if (targetCard) {
          await fillMemberCard(targetCard, normMember);
          handleSection5AndCrossMatch();
          updateSummaryBadge(true);
          showToast(`✅ সদস্য "${normMember.name_bn || normMember.doc_number}" কার্ডে পূরণ হয়েছে!`);
        } else {
          showToast('⚠️ সেকশন ৮ (সদস্য ট্যাব) খুলুন এবং আবার চেষ্টা করুন।');
        }
      } else if (act === 'fill-mobile') {
        const mob = btn.getAttribute('data-val') || '';
        const modalMob = document.getElementById('fc-modal-mobile');
        if (modalMob) modalMob.value = mob;
        const tab1 = document.querySelector('[data-family-card-tab="1"]');
        const mobScope = tab1 || (!document.querySelector('[data-family-card-tab]') ? document : null);
        const mobInp = mobScope ? findInputByLabelText(FC_FIELD_SPECS.mobile, mobScope) : null;
        if (mobInp) setReactiveValue(mobInp, mob);
        showToast(`📱 মোবাইল ${mob} ফর্মে বসানো হয়েছে!`);
      } else if (act === 'copy') {
        const copyVal = btn.getAttribute('data-val') || (msg.type === 'nid_data' && msg.payload
          ? `${msg.payload.name_bn || ''}\n${msg.payload.name_en || ''}\nNID/BRC: ${msg.payload.doc_number || msg.payload.nid_number || ''}\nDOB: ${msg.payload.dob || ''}`
          : (msg.text || ''));
        try {
          await navigator.clipboard.writeText(copyVal);
          showToast('📋 ক্লিপবোর্ডে কপি হয়েছে!');
        } catch (_) {}
      } else if (act === 'reply') {
        pendingReplyMsg = {
          id: msg.id,
          senderName: msg.senderName || 'ডিভাইস',
          preview: (msg.text || msg.payload?.name_bn || 'ডেটা').slice(0, 80)
        };
        const rBar = cm.querySelector('#fc-chat-reply-bar');
        const rTxt = cm.querySelector('#fc-chat-reply-txt');
        if (rTxt) rTxt.textContent = `↩️ ${pendingReplyMsg.senderName}: ${pendingReplyMsg.preview}`;
        if (rBar) rBar.style.display = 'flex';
        msgInp.focus();
      }
    });

    return cm;
  }

  function renderChatFeed() {
    const feed = document.getElementById('fc-chat-feed');
    if (!feed) return;
    const msgs = Array.from(roomMsgMap.values())
      .filter(m => m.ts > lastRoomClearedMs && !SILENT_ROOM_MSG_TYPES.has(m.type))
      .sort((a, b) => a.ts - b.ts);
    if (msgs.length === 0) {
      feed.innerHTML = `<div style="text-align:center; color:#64748b; padding:22px 8px;">রুম <b>${escapeHtml(roomCode)}</b>-এ এখনো কোনো মেসেজ নেই।</div>`;
      return;
    }
    feed.innerHTML = msgs.map((m) => {
      const isMine = m.senderId === myClientId;
      const cls = m.type === 'nid_data' ? 'nid' : (m.type === 'summary' ? 'summary' : (isMine ? 'mine' : ''));
      const timeStr = new Date(m.ts).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
      let inner = '';
      if (m.replyTo && m.replyTo.preview) {
        inner += `<div style="font-size:10.5px; color:#4338ca; background:#eef2ff; padding:3px 6px; border-left:2px solid #4f46e5; border-radius:4px; margin-bottom:4px;">↩️ <b>${escapeHtml(m.replyTo.senderName || '')}:</b> ${escapeHtml(m.replyTo.preview)}</div>`;
      }
      const acts = [];
      if (m.type === 'nid_data' && m.payload) {
        const p = m.payload;
        inner += `
          <div style="font-weight:800; color:#0f766e;">🪪 ${escapeHtml(p.name_bn || p.name_en || 'NID/BRC কার্ড')}</div>
          <div style="font-size:11px; color:#334155;">নম্বর: <b>${escapeHtml(p.doc_number || p.nid_number || p.birth_reg_no || '-')}</b> • জন্ম: ${escapeHtml(p.dob || '-')}${p.mobile_number ? ` • 📱 ${escapeHtml(p.mobile_number)}` : ''}</div>
          ${p.father_name_bn || p.spouse_name_bn ? `<div style="font-size:10.5px; color:#475569;">${p.spouse_name_bn ? `স্বামী/স্ত্রী: ${escapeHtml(p.spouse_name_bn)}` : `পিতা: ${escapeHtml(p.father_name_bn)}`} • মাতা: ${escapeHtml(p.mother_name_bn || '-')}</div>` : ''}
        `;
        acts.push(`<button type="button" class="fc-chat-chip primary" data-chat-act="fill-applicant" data-mid="${escapeHtml(m.id)}">⚡ আবেদনকারী</button>`);
        acts.push(`<button type="button" class="fc-chat-chip accent" data-chat-act="fill-member" data-mid="${escapeHtml(m.id)}">👨‍👩‍👧 সদস্য কার্ড</button>`);
      } else if (m.type === 'summary') {
        inner += `<div style="font-weight:800; color:#1e40af;">📊 ফ্যামিলি কার্ড সারসংক্ষেপ</div><div style="font-size:11px; white-space:pre-wrap; margin-top:2px;">${escapeHtml(m.text)}</div>`;
      } else {
        inner += `<div style="white-space:pre-wrap;">${escapeHtml(m.text)}</div>`;
        const mobMatch = normalizeDigits(m.text).match(/(?:\+?88)?(01[3-9]\d{8})/);
        if (mobMatch) {
          acts.push(`<button type="button" class="fc-chat-chip primary" data-chat-act="fill-mobile" data-val="${escapeHtml(mobMatch[1])}" data-mid="${escapeHtml(m.id)}">📱 মোবাইল বসাও (${escapeHtml(mobMatch[1])})</button>`);
        }
        const idMatch = normalizeDigits(m.text).match(/\b(\d{10}|\d{13}|\d{17})\b/);
        if (idMatch) {
          acts.push(`<button type="button" class="fc-chat-chip accent" data-chat-act="copy" data-val="${escapeHtml(idMatch[1])}" data-mid="${escapeHtml(m.id)}">📋 আইডি (${escapeHtml(idMatch[1])})</button>`);
        }
      }
      acts.push(`<button type="button" class="fc-chat-chip" data-chat-act="copy" data-mid="${escapeHtml(m.id)}">📋 কপি</button>`);
      acts.push(`<button type="button" class="fc-chat-chip" data-chat-act="reply" data-mid="${escapeHtml(m.id)}">↩️</button>`);
      return `
        <div class="fc-chat-bubble ${cls}">
          <div style="display:flex; justify-content:space-between; font-size:10px; color:#64748b; margin-bottom:3px; gap:8px;">
            <b>${isMine ? 'আমি' : escapeHtml(m.senderName || 'ডিভাইস')} (${escapeHtml(m.senderClient || '')})</b>
            <span>${escapeHtml(timeStr)}</span>
          </div>
          ${inner}
          <div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:5px;">${acts.join('')}</div>
        </div>
      `;
    }).join('');
    feed.scrollTop = feed.scrollHeight;
  }

  function processIncomingRoomMsg(msg, isBootstrap) {
    if (!msg || !msg.id) return false;
    const ts = Number(msg.ts || 0);
    if (ts <= lastRoomClearedMs) return false;
    const isNew = !roomMsgMap.has(msg.id);
    roomMsgMap.set(msg.id, msg);
    if (isNew && !isBootstrap && msg.senderId !== myClientId) {
      if (msg.type === 'application_queued' || msg.type === 'application_status' || msg.type === 'survey_house_saved') {
        if (typeof fetchExtTopQueueApplications === 'function') fetchExtTopQueueApplications(true);
        return isNew;
      }
      if (SILENT_ROOM_MSG_TYPES.has(msg.type)) {
        return isNew;
      }
      const chatModal = document.getElementById('fc-chat-modal');
      const isOpen = chatModal && chatModal.style.display === 'flex';
      if (!isOpen) {
        roomUnreadCount += 1;
        updateChatBadge();
        showToast(`💬 ${msg.senderName || 'ডিভাইস'}: ${(msg.text || msg.payload?.name_bn || 'নতুন বার্তা').slice(0, 60)}`);
      }
      if (roomAutoFillEnabled && msg.type === 'nid_data' && msg.payload) {
        if (typeof activeLockedApp !== 'undefined' && activeLockedApp && activeLockedApp.appId) {
          showToast(`🔒 রুম স্ক্যান এসেছে (${msg.payload?.name_bn || ''}) — বর্তমান লকড আবেদন সুরক্ষিত আছে`);
          return isNew;
        }
        const curFid = scrapeFamilyId() || '';
        const norm = normalizeApplicantPayload({
          ...msg.payload,
          family_id: msg.payload.family_id || curFid
        });
        lastExtractedData = norm;
        cacheFamilyScan(norm);
        adoptOrStartPortalTimerForScan(norm, {
          startReason: 'room_nid_data',
          remoteStartedAtMs: Number(msg.payload?.survey_started_at_ms || 0),
          remoteSessionId: String(msg.payload?.survey_session_id || '')
        });
        window.__fcStep1FilledKey = '';
        updateWidgetPreview(norm);
        fillFormFields(norm, { overwriteExisting: false });
      }
    }
    return isNew;
  }

  let extApiAuthBlockedRoom = '';
  let extApiQuotaBackoffUntilMs = 0;

  function resetExtApiCircuitBreaker() {
    extApiAuthBlockedRoom = '';
    extApiQuotaBackoffUntilMs = 0;
    if (typeof extPortalTableFailCount !== 'undefined') extPortalTableFailCount = 0;
    if (typeof extPortalTableLastAttemptMs !== 'undefined') extPortalTableLastAttemptMs = 0;
  }

  function isExtApiPausedForRoom(targetRoom, forceRefresh = false) {
    if (forceRefresh) return false;
    const norm = normalizeRoomCode(targetRoom || roomCode || 'FC-101');
    if (extApiAuthBlockedRoom && extApiAuthBlockedRoom === norm) return true;
    if (Date.now() < extApiQuotaBackoffUntilMs) return true;
    return false;
  }

  function isExtRoomFeatureAuthorized(targetRoom = '') {
    let fallbackRoom = 'FC-101';
    try { if (typeof roomCode !== 'undefined' && roomCode) fallbackRoom = roomCode; } catch (_) {}
    const rm = normalizeRoomCode(targetRoom || fallbackRoom);
    try {
      if (typeof extApiAuthBlockedRoom !== 'undefined' && extApiAuthBlockedRoom && extApiAuthBlockedRoom === rm) return false;
    } catch (_) {}
    if (typeof getExtApiHeaders !== 'function') return false;
    const hdrs = getExtApiHeaders(rm) || {};
    return Boolean(hdrs['x-device-session']);
  }

  function syncExtUnauthorizedUiVisibility() {
    if (typeof document === 'undefined') return;
    let rm = 'FC-101';
    try { if (typeof roomCode !== 'undefined' && roomCode) rm = roomCode; } catch (_) {}
    const roomAuth = isExtRoomFeatureAuthorized(rm);
    const killOn = typeof window !== 'undefined' && window.__fcAdminKillSwitch === true;

    const qBar = document.getElementById('fc-ext-top-queue-bar');
    if (qBar) qBar.style.display = (roomAuth && !killOn) ? '' : 'none';
    ['fc-chat-btn', 'fc-house-note-btn', 'fc-backup-btn'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = (roomAuth && !killOn) ? '' : 'none';
    });
    const pairBtn = document.getElementById('fc-btn-ext-pair-room');
    if (pairBtn) pairBtn.textContent = roomAuth ? '✅ পেয়ারড' : '🔑 পেয়ার';
    if (!roomAuth) {
      ['fc-chat-modal', 'fc-ext-house-modal', 'fc-house-note-modal', 'fc-ext-tbl-export-modal', 'fc-ext-not-submitted-modal', 'fc-ext-tbl-detail-modal', 'fc-ext-tbl-gps-modal'].forEach((id) => {
        const m = document.getElementById(id);
        if (m) m.style.display = 'none';
      });
    }
  }

  let _lastAppliedExtRemoteCfgVer = 0;

  function applyExtRemoteAdminConfig(cfg) {
    if (!cfg || typeof cfg !== 'object' || typeof document === 'undefined') return;
    const ver = Number(cfg.configVer || 0);
    if (ver > 0 && ver === _lastAppliedExtRemoteCfgVer) return;
    _lastAppliedExtRemoteCfgVer = ver;
    window.__fcRemoteConfig = cfg;

    const maintId = 'fc-ext-admin-maint-pill';
    let maintEl = document.getElementById(maintId);
    const badgeEl = document.getElementById('fc-assistant-badge');
    const cardEl = document.getElementById('fc-assistant-card');
    const qBarEl = document.getElementById('fc-ext-top-queue-bar');
    const widgetEl = document.getElementById('fc-assistant-widget');
    const s3HudEl = document.getElementById('fc-section3-hud');
    const cmHudEl = document.getElementById('fc-crossmatch-hud');
    if (cfg.surfaces && cfg.surfaces.extension === false) {
      window.__fcAdminKillSwitch = true;
      if (widgetEl) widgetEl.style.display = 'none';
      if (badgeEl) badgeEl.style.display = 'none';
      if (cardEl) cardEl.style.display = 'none';
      if (qBarEl) qBarEl.style.display = 'none';
      if (s3HudEl) s3HudEl.style.display = 'none';
      if (cmHudEl) cmHudEl.style.display = 'none';
      if (!maintEl) {
        maintEl = document.createElement('div');
        maintEl.id = maintId;
        maintEl.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:2147483000;background:#991b1b;color:#fff;padding:10px 15px;border-radius:12px;font-size:12.5px;font-weight:700;box-shadow:0 8px 24px rgba(0,0,0,0.35);max-width:340px;border:1.5px solid #fca5a5;';
        document.body.appendChild(maintEl);
      }
      maintEl.textContent = `🛠️ এক্সটেনশন স্থগিত: ${String(cfg.maintenanceMessage || 'রক্ষণাবেক্ষণ চলছে।')}`;
    } else {
      window.__fcAdminKillSwitch = false;
      if (maintEl) maintEl.remove();
      if (widgetEl && widgetEl.style.display === 'none') widgetEl.style.display = '';
      if (badgeEl && badgeEl.style.display === 'none') badgeEl.style.display = '';
      if (cardEl && cardEl.style.display === 'none') cardEl.style.display = '';
      if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
    }

    const banId = 'fc-ext-admin-banner';
    let banEl = document.getElementById(banId);
    const ann = cfg.announcement || {};
    const dismissedTs = Number(sessionStorage.getItem('fc_ext_ann_dismissed_ts') || 0);
    if (ann.enabled && (ann.title || ann.text) && Number(ann.updatedAtMs || 0) !== dismissedTs) {
      const colors = {
        info: { bg: '#eff6ff', bd: '#60a5fa', fg: '#1e3a8a' },
        warning: { bg: '#fffbeb', bd: '#f59e0b', fg: '#92400e' },
        urgent: { bg: '#fef2f2', bd: '#ef4444', fg: '#991b1b' },
        success: { bg: '#f0fdf4', bd: '#22c55e', fg: '#166534' }
      }[ann.level] || { bg: '#eff6ff', bd: '#60a5fa', fg: '#1e3a8a' };
      if (!banEl) {
        banEl = document.createElement('div');
        banEl.id = banId;
        document.body.appendChild(banEl);
      }
      banEl.style.cssText = `position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147482999;background:${colors.bg};color:${colors.fg};border:1.5px solid ${colors.bd};border-radius:10px;padding:8px 14px;display:flex;align-items:center;gap:10px;font-size:12.5px;font-weight:700;box-shadow:0 8px 24px rgba(0,0,0,0.22);max-width:92vw;`;
      banEl.innerHTML = `<span>📢 <b class="fc-ann-t"></b><span class="fc-ann-b" style="font-weight:500;"></span></span><button type="button" style="border:none;background:rgba(0,0,0,0.1);color:inherit;border-radius:6px;padding:2px 7px;cursor:pointer;font-weight:800;">✕</button>`;
      banEl.querySelector('.fc-ann-t').textContent = ann.title ? `${ann.title}: ` : '';
      banEl.querySelector('.fc-ann-b').textContent = ann.text || '';
      banEl.querySelector('button').onclick = () => {
        try { sessionStorage.setItem('fc_ext_ann_dismissed_ts', String(ann.updatedAtMs || Date.now())); } catch (_) {}
        banEl.remove();
      };
    } else if (banEl && !ann.enabled) {
      banEl.remove();
    }

    const feats = cfg.features || {};
    window.__fcDisableAutoPilot = feats.autoPilot === false;
    window.__fcDisableAiSupervisor = feats.aiSupervisor === false;
    const fabBtn = document.getElementById('fc-fab-scan-btn');
    if (fabBtn && !window.__fcAdminKillSwitch) fabBtn.style.display = feats.ocrEnabled === false ? 'none' : '';
    if (cfg.ai && cfg.ai.forceProvider && cfg.ai.defaultProvider) {
      aiProvider = cfg.ai.defaultProvider;
      try { localStorage.setItem('fc_ai_provider', aiProvider); } catch (_) {}
      const mp = document.getElementById('fc-modal-ai-provider');
      if (mp) mp.value = aiProvider;
    }
  }

  async function fetchRoomMessages(forceFull = false) {
    if (document.hidden && !forceFull) return;
    if (isExtApiPausedForRoom(roomCode, forceFull)) return;
    if (roomFetchInFlight) {
      if (forceFull) pendingRoomForceFull = true;
      return;
    }
    roomFetchInFlight = true;
    const targetRoom = roomCode;
    const useMetaOnly = roomBootstrapped && !forceFull;

    const fetchRoomTimeout = async (url, init = {}, ms = 8000) => {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tm = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
      try {
        return await fetch(url, { ...init, ...(ctrl ? { signal: ctrl.signal } : {}) });
      } finally {
        if (tm) clearTimeout(tm);
      }
    };

    try {

    // 1. Primary: Cloudflare Edge API with 8s timeout (requires authenticated room session)
    const roomAuthHdrs = typeof getExtApiHeaders === 'function' ? getExtApiHeaders(targetRoom) : {};
    if (!roomAuthHdrs['x-device-session']) {
      extApiAuthBlockedRoom = normalizeRoomCode(targetRoom);
      return;
    }
    for (const edgeBase of [ROOM_EDGE_API]) {
      try {
        const edgeUrl = `${edgeBase}?room=${encodeURIComponent(targetRoom)}&metaOnly=${useMetaOnly ? '1' : '0'}&peerId=${encodeURIComponent(myClientId)}&peerName=${encodeURIComponent(myDeviceName)}&peerClient=extension`;
        const er = await fetchRoomTimeout(edgeUrl, { cache: 'no-store', headers: roomAuthHdrs }, 8000);
        if (targetRoom !== roomCode) return;
        if (er.status === 401 || er.status === 403) {
          extApiAuthBlockedRoom = normalizeRoomCode(targetRoom);
          const stAuth = document.getElementById('fc-chat-status');
          if (stAuth) {
            stAuth.style.color = '#92400e';
            stAuth.textContent = `🔒 রুম ${targetRoom}: টোকেন দিয়ে এই ডিভাইস পেয়ার করুন।`;
          }
          return;
        }
        if (er.status === 405 || er.status === 429) {
          extApiQuotaBackoffUntilMs = Date.now() + 90000;
          return;
        }
        if (er.ok) {
          const ej = await er.json().catch(() => null);
          if (!ej) {
            extApiQuotaBackoffUntilMs = Date.now() + 90000;
            return;
          }
          if (ej && ej.success) {
            extApiAuthBlockedRoom = '';
            if (ej.meta?.remoteConfig && typeof applyExtRemoteAdminConfig === 'function') {
              applyExtRemoteAdminConfig(ej.meta.remoteConfig);
            }
            const clearedAt = Number(ej.meta?.cleared_at_ms || 0);
            const lastId = String(ej.meta?.last_msg_id || '');
            const sig = `${targetRoom}|${lastId}|${clearedAt}`;
            if (clearedAt > lastRoomClearedMs) {
              lastRoomClearedMs = clearedAt;
              for (const [k, v] of roomMsgMap.entries()) {
                if (v.ts <= lastRoomClearedMs) roomMsgMap.delete(k);
              }
              renderChatFeed();
            }
            renderPeersStatus(ej.peers || [], targetRoom);

            if (useMetaOnly && sig === lastRoomMetaSig) return;

            let listPayload = ej;
            if (useMetaOnly) {
              const fullRes = await fetchRoomTimeout(`${edgeBase}?room=${encodeURIComponent(targetRoom)}&metaOnly=0`, { cache: 'no-store', headers: roomAuthHdrs }, 8000);
              if (targetRoom !== roomCode) return;
              listPayload = fullRes.ok ? await fullRes.json().catch(() => ({})) : {};
              if (Array.isArray(listPayload.peers)) renderPeersStatus(listPayload.peers, targetRoom);
            }

            if (Array.isArray(listPayload.messages)) {
              const wasBootstrapped = roomBootstrapped;
              let anyNew = false;
              listPayload.messages.forEach(m => {
                if (processIncomingRoomMsg(m, !wasBootstrapped)) anyNew = true;
              });
              roomBootstrapped = true;
              lastRoomMetaSig = sig;
              if (anyNew || !wasBootstrapped) renderChatFeed();
              return;
            }
          }
        }
      } catch (_) {}
    }

    const stEl = document.getElementById('fc-chat-status');
    if (stEl) {
      stEl.style.color = '#991b1b';
      stEl.textContent = '⚠️ ক্লাউড রুমে সংযোগ করা যাচ্ছে না — ইন্টারনেট দেখুন।';
    }
    } finally {
      roomFetchInFlight = false;
      if (pendingRoomForceFull) {
        pendingRoomForceFull = false;
        setTimeout(() => fetchRoomMessages(true), 60);
      }
    }
  }

  async function sendRoomMessage({ type = 'text', text = '', payload = null } = {}) {
    const targetRoom = roomCode;
    const ts = Date.now();
    const id = `m_${String(ts).padStart(14, '0')}_${Math.random().toString(36).slice(2, 7)}`;
    const msg = {
      id,
      room: targetRoom,
      type,
      text: String(text || '').trim(),
      payload,
      senderName: myDeviceName,
      senderClient: 'extension',
      senderId: myClientId,
      peerId: myClientId,
      peerName: myDeviceName,
      peerClient: 'extension',
      replyTo: pendingReplyMsg,
      ts,
      createdAt: new Date(ts).toISOString()
    };
    pendingReplyMsg = null;
    const rBar = document.getElementById('fc-chat-reply-bar');
    if (rBar) rBar.style.display = 'none';
    roomMsgMap.set(msg.id, msg);
    renderChatFeed();

    let delivered = false;
    let socketAcked = false;
    if (socket && socket.connected) {
      socket.emit('room-message', msg, (ack) => {
        if (ack && ack.ok) socketAcked = true;
      });
    }

    for (const edgeBase of [ROOM_EDGE_API]) {
      if (delivered) break;
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tm = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
        const er = await fetch(edgeBase, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(typeof getExtApiHeaders === 'function' ? getExtApiHeaders(targetRoom) : {}) },
          body: JSON.stringify(msg),
          cache: 'no-store',
          ...(ctrl ? { signal: ctrl.signal } : {})
        });
        if (tm) clearTimeout(tm);
        if (er.status === 401 || er.status === 403) {
          extApiAuthBlockedRoom = normalizeRoomCode(targetRoom);
          const stAuth = document.getElementById('fc-chat-status');
          if (stAuth) {
            stAuth.style.color = '#92400e';
            stAuth.textContent = `🔒 রুম ${targetRoom}: টোকেন দিয়ে এই ডিভাইস পেয়ার করুন।`;
          }
          return false;
        }
        if (er.status === 405 || er.status === 429) {
          extApiQuotaBackoffUntilMs = Date.now() + 90000;
          if (er.status === 405) showToast('⚠️ সার্ভারের দৈনিক ফ্রি কোটা শেষ হয়েছে বা API সাময়িকভাবে বন্ধ আছে (HTTP 405)।');
          return false;
        }
        if (er.ok) {
          const ej = await er.json().catch(() => null);
          if (!ej) {
            extApiQuotaBackoffUntilMs = Date.now() + 90000;
            return false;
          }
          if (ej && ej.success) {
            extApiAuthBlockedRoom = '';
            delivered = true;
            if (Array.isArray(ej.peers)) renderPeersStatus(ej.peers, targetRoom);
          }
        }
      } catch (_) {}
    }

    if (!delivered && !socketAcked) {
      showToast('❌ মেসেজ পাঠানো যায়নি! ইন্টারনেট বা রুম কোড পরীক্ষা করুন।');
    }
    return delivered || socketAcked;
  }

  function openChatModal() {
    const cm = ensureChatModal();
    roomUnreadCount = 0;
    updateChatBadge();
    const inpRoom = cm.querySelector('#fc-chat-room-input');
    if (inpRoom && inpRoom.value !== roomCode) inpRoom.value = roomCode;
    cm.style.display = 'flex';
    fetchRoomMessages(true);
    renderChatFeed();
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !isExtApiPausedForRoom(roomCode, false)) fetchRoomMessages(false);
  });
  window.addEventListener('online', () => {
    resetExtApiCircuitBreaker();
    fetchRoomMessages(true);
  });

  window.__fcOpenChatModal = openChatModal;
  window.__fcSendRoomMessage = sendRoomMessage;
  setTimeout(() => fetchRoomMessages(true), 900);
  setInterval(() => {
    if (document.hidden || isExtApiPausedForRoom(roomCode, false)) return;
    const cm = document.getElementById('fc-chat-modal');
    if (cm && cm.style.display === 'flex') fetchRoomMessages(false);
  }, 12000);
  setInterval(() => {
    if (document.hidden || isExtApiPausedForRoom(roomCode, false)) return;
    const cm = document.getElementById('fc-chat-modal');
    if (!cm || cm.style.display !== 'flex') fetchRoomMessages(false);
  }, 45000);

  // --- WebSocket Connection for Cross-Device Mode ---
  function connectSocket() {
    if (typeof io === 'undefined') return;
    if (window.location.protocol === 'https:' && /^http:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(serverUrl)) {
      updateBadgeStatus(true, `ক্লাউড রুম (${roomCode})`);
      return;
    }

    try {
      socket = io(serverUrl, {
        reconnectionAttempts: 2,
        reconnectionDelay: 3000,
        timeout: 2500
      });

      socket.on('connect', () => {
        updateBadgeStatus(true, `সংযুক্ত (${roomCode})`);
        socket.emit('join-room', { room: roomCode, clientName: myDeviceName, clientType: 'extension' });
        const st = document.getElementById('fc-chat-status');
        if (st) st.textContent = `🟢 সার্ভার + ক্লাউড রুম সক্রিয় (${roomCode})`;
      });

      socket.on('disconnect', () => {
        updateBadgeStatus(false, `ক্লাউড রুম (${roomCode})`);
      });

      socket.on('connect_error', () => {
        updateBadgeStatus(false, `ক্লাউড রুম (${roomCode})`);
      });

      socket.on('room-joined', (data) => {
        if (data && data.room && normalizeRoomCode(data.room) !== roomCode) return;
        if (data && Array.isArray(data.history)) {
          let changed = false;
          data.history.forEach(m => { if (processIncomingRoomMsg(m, !roomBootstrapped)) changed = true; });
          roomBootstrapped = true;
          if (changed) renderChatFeed();
        }
      });

      socket.on('room-message', (msg) => {
        if (msg && msg.room && normalizeRoomCode(msg.room) !== roomCode) return;
        if (processIncomingRoomMsg(msg, false)) renderChatFeed();
      });

      socket.on('room-cleared', (info) => {
        if (info && info.room && normalizeRoomCode(info.room) !== roomCode) return;
        lastRoomClearedMs = Number(info?.ts || Date.now());
        roomMsgMap.clear();
        renderChatFeed();
      });

      socket.on('applications-updated', (info) => {
        if (info && info.room && normalizeRoomCode(info.room) !== roomCode) return;
        if (typeof fetchExtTopQueueApplications === 'function') fetchExtTopQueueApplications(true);
        if (typeof markExtPortalTableIndexDirty === 'function') markExtPortalTableIndexDirty();
        if (typeof fetchExtPortalTableServerData === 'function') fetchExtPortalTableServerData(true);
      });

      socket.on('houses-updated', (info) => {
        if (info && info.room_code && normalizeRoomCode(info.room_code) !== roomCode) return;
        if (typeof markExtPortalTableIndexDirty === 'function') markExtPortalTableIndexDirty();
        if (typeof fetchExtPortalTableServerData === 'function') fetchExtPortalTableServerData(true);
      });

      socket.on('nid-data-extracted', async (payload) => {
        if (payload && payload.success && payload.data) {
          const curFid = scrapeFamilyId() || '';
          const norm = normalizeApplicantPayload({
            ...payload.data,
            family_id: payload.data.family_id || curFid
          });
          lastExtractedData = norm;
          window.__fcLastScannedAny = norm;
          cacheFamilyScan(norm);
          adoptOrStartPortalTimerForScan(norm, {
            startReason: 'socket_nid_data',
            remoteStartedAtMs: Number(payload.data?.survey_started_at_ms || 0),
            remoteSessionId: String(payload.data?.survey_session_id || '')
          });
          window.__fcStep1FilledKey = '';
          updateWidgetPreview(norm);
          const filled = await fillFormFields(norm, { overwriteExisting: false });
          syncToFirestore(norm);
          updateSummaryBadge(true);
          if (filled) {
            showToast('✅ মোবাইল থেকে এনআইডি তথ্য পূরণ হয়েছে!');
          }
        }
      });
    } catch (err) {
      console.warn('[FamilyCard Assistant] Socket init error:', err);
    }
  }

  function updateBadgeStatus(connected, text) {
    const badge = document.getElementById('fc-assistant-badge');
    if (!badge) return;
    if (connected) {
      badge.classList.add('connected');
      badge.querySelector('.txt').textContent = `NID Auto-Fill: ${text}`;
    } else {
      badge.classList.remove('connected');
      badge.querySelector('.txt').textContent = `NID Auto-Fill: ${text}`;
    }
  }

  function updateWidgetPreview(data) {
    document.getElementById('fc-prev-name-bn').textContent = data.name_bn || '-';
    document.getElementById('fc-prev-name-en').textContent = data.name_en || '-';
    document.getElementById('fc-prev-nid').textContent = data.doc_number || data.nid_number || data.birth_reg_no || '-';
    document.getElementById('fc-prev-dob').textContent = data.dob || '-';
    document.getElementById('fc-prev-gender').textContent = data.gender || '-';
    const fatBn = document.getElementById('fc-prev-fat-bn');
    if (fatBn) fatBn.textContent = data.father_name_bn || '-';
    const fatEn = document.getElementById('fc-prev-fat-en');
    if (fatEn) fatEn.textContent = data.father_name_en || '-';
    const motBn = document.getElementById('fc-prev-mot-bn');
    if (motBn) motBn.textContent = data.mother_name_bn || '-';
    const motEn = document.getElementById('fc-prev-mot-en');
    if (motEn) motEn.textContent = data.mother_name_en || '-';
    const compEl = document.getElementById('fc-prev-completeness');
    if (compEl) {
      const comp = data.ocr_completeness && typeof data.ocr_completeness === 'object' ? data.ocr_completeness : null;
      const reviewTag = data.needs_review === true ? ' • ⚠️ যাচাই প্রয়োজন' : '';
      if (comp) {
        compEl.textContent = `${toBnDigits(comp.scorePct || 0)}% (${toBnDigits(comp.filledCore || 0)}/${toBnDigits(comp.totalCore || 7)})${data.deepseek_en_completed ? ' • DS AI' : ''}${reviewTag}`;
        compEl.style.color = (data.needs_review === true || comp.scorePct < 85) ? '#b45309' : '#047857';
      } else {
        compEl.textContent = (data.deepseek_en_completed ? 'DS AI সম্পন্ন' : '-') + reviewTag;
        if (data.needs_review === true) compEl.style.color = '#b45309';
      }
    }
  }

  function showToast(message) {
    const existing = document.querySelector('.fc-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'fc-toast';
    toast.textContent = String(message || '');
    document.body.appendChild(toast);

    setTimeout(() => {
      toast.style.transition = 'opacity 0.5s ease';
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 500);
    }, 4000);
  }

  // --- Vuetify Robust Form Filler ---

  function attachInputEditGuard(input) {
    if (!input || input.__fcEditGuardAttached) return;
    input.__fcEditGuardAttached = true;
    input.addEventListener('input', (e) => {
      if (e.isTrusted && input.dataset) input.dataset.fcUserEdited = 'true';
    });
  }

  let _fcBridgeSeq = 0;
  let _fcMenuQueue = Promise.resolve();

  function withVuetifyMenuLock(taskFn) {
    const run = _fcMenuQueue.then(() => taskFn(), () => taskFn());
    _fcMenuQueue = run.catch(() => {});
    return run;
  }

  function parseDatePartsForPortal(rawVal) {
    const std = typeof standardizeDate === 'function' ? standardizeDate(rawVal) : String(rawVal || '').trim();
    const m = String(std || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) return null;
    return {
      day: m[1],
      month: m[2],
      year: m[3],
      displayVal: `${m[1]}/${m[2]}/${m[3]}`,
      isoVal: `${m[3]}-${m[2]}-${m[1]}`
    };
  }

  function isVueDatepickerModelInSync(input, dateParts) {
    if (!input || !dateParts || typeof window === 'undefined') return true;
    const target = input.closest?.('.v-input') || input;
    const reqId = `fcdpc_${Date.now()}_${++_fcBridgeSeq}`;
    try {
      target.setAttribute('data-fc-vue-req', reqId);
      target.removeAttribute('data-fc-vue-res');
      window.dispatchEvent(new CustomEvent('fc-ext-vue-datepicker-check', {
        detail: JSON.stringify({ reqId, isoVal: dateParts.isoVal, displayVal: dateParts.displayVal })
      }));
      const rawRes = target.getAttribute('data-fc-vue-res');
      target.removeAttribute('data-fc-vue-req');
      target.removeAttribute('data-fc-vue-res');
      if (!rawRes) return true;
      const parsed = JSON.parse(rawRes);
      return parsed?.inSync !== false;
    } catch (_) {
      try { target.removeAttribute('data-fc-vue-req'); target.removeAttribute('data-fc-vue-res'); } catch (__) {}
      return true;
    }
  }

  function tryBridgeVueEmit(el, value, dateParts = null) {
    if (!el || typeof window === 'undefined') return false;
    const target = el.closest?.('.v-input') || el;
    const reqId = `fcve_${Date.now()}_${++_fcBridgeSeq}`;
    try {
      target.setAttribute('data-fc-vue-req', reqId);
      target.removeAttribute('data-fc-vue-res');
      window.dispatchEvent(new CustomEvent('fc-ext-vue-emit', {
        detail: JSON.stringify(dateParts ? {
          reqId,
          value,
          isDatepicker: true,
          displayVal: dateParts.displayVal,
          isoVal: dateParts.isoVal
        } : { reqId, value })
      }));
      const rawRes = target.getAttribute('data-fc-vue-res');
      target.removeAttribute('data-fc-vue-req');
      target.removeAttribute('data-fc-vue-res');
      if (!rawRes) return false;
      const parsed = JSON.parse(rawRes);
      return Boolean(parsed && parsed.ok);
    } catch (_) {
      try { target.removeAttribute('data-fc-vue-req'); target.removeAttribute('data-fc-vue-res'); } catch (__) {}
      return false;
    }
  }

  function tryBridgeVuetifySelect(container, candidates, opts = {}) {
    if (!container || !candidates || !candidates.length || typeof window === 'undefined') return false;
    const vSel = container.classList?.contains('v-select') ? container : (container.querySelector?.('.v-select') || container);
    if (!vSel) return false;
    if (vSel.classList?.contains('v-input--is-disabled') || vSel.classList?.contains('v-input--is-readonly')) return false;
    const curSel = vSel.querySelector?.('.v-select__selection');
    const curText = normalizeBn(curSel ? curSel.textContent : '');
    if (opts.respectNonEmpty && curText) return false;
    const reqId = `fcvs_${Date.now()}_${++_fcBridgeSeq}`;
    try {
      vSel.setAttribute('data-fc-vue-req', reqId);
      vSel.removeAttribute('data-fc-vue-res');
      window.dispatchEvent(new CustomEvent('fc-ext-vue-select', {
        detail: JSON.stringify({
          reqId,
          candidates,
          selectAllMatches: Boolean(opts.selectAllMatches),
          looseMatch: Boolean(opts.looseMatch)
        })
      }));
      const rawRes = vSel.getAttribute('data-fc-vue-res');
      vSel.removeAttribute('data-fc-vue-req');
      vSel.removeAttribute('data-fc-vue-res');
      if (!rawRes) return false;
      const parsed = JSON.parse(rawRes);
      if (parsed && parsed.ok) {
        if (opts.tagAttr && container.dataset) container.dataset[opts.tagAttr] = 'true';
        return true;
      }
      return false;
    } catch (_) {
      try { vSel.removeAttribute('data-fc-vue-req'); vSel.removeAttribute('data-fc-vue-res'); } catch (__) {}
      return false;
    }
  }

  function isExtAntonymConflict(itemNorm, candNorm) {
    if (!itemNorm || !candNorm) return false;
    if (!candNorm.startsWith('অ')) {
      let idx = itemNorm.indexOf(candNorm);
      while (idx !== -1) {
        if (idx > 0 && itemNorm.charAt(idx - 1) === 'অ') return true;
        idx = itemNorm.indexOf(candNorm, idx + 1);
      }
    }
    if (!/(?:নয়|নয়)(?:\s|$)/.test(candNorm) && /(?:নয়|নয়)(?:\s|$|\)|।)/.test(itemNorm)) return true;
    return false;
  }

  function closeVuetifyMenuSafely(slot = null) {
    try {
      if (slot && slot.getAttribute && slot.getAttribute('aria-expanded') === 'true') {
        slot.click();
        return;
      }
      const activeMenu = document.querySelector('.v-menu__content.menuable__content__active');
      if (activeMenu && document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    } catch (_) {}
  }

  function setReactiveValue(input, value, opts = {}) {
    if (!input || value === undefined || value === null || value === '') return false;
    if (input.disabled) return false;
    const isDateInput = Boolean(
      input.closest?.('.keyboard-datepicker') ||
      /DD\/MM/i.test(input.placeholder || '') ||
      input.getAttribute('aria-haspopup') === 'true'
    );
    if (input.readOnly && !isDateInput && input.closest('.v-input--is-readonly')) return false;

    const dateParts = isDateInput ? parseDatePartsForPortal(value) : null;
    const strVal = dateParts ? dateParts.displayVal : String(value).trim();
    if (!strVal) return false;

    const curVal = String(input.value || '').trim();
    const dateNeedsVueSync = Boolean(dateParts && !isVueDatepickerModelInSync(input, dateParts));
    if (!opts.ignoreUserGuard && input.dataset?.fcUserEdited === 'true' && curVal && !dateNeedsVueSync) return false;
    if (opts.respectNonEmpty && curVal && !dateNeedsVueSync) {
      return curVal === strVal;
    }

    if (curVal === strVal && !dateNeedsVueSync && !opts.allowSameValue) {
      const container = input.closest('.v-input') || input;
      if (!container.dataset.fcHighlighted) {
        container.dataset.fcHighlighted = '1';
        container.style.transition = 'background-color 0.4s ease';
        const oldBg = container.style.backgroundColor;
        container.style.backgroundColor = 'rgba(76, 175, 80, 0.14)';
        setTimeout(() => { container.style.backgroundColor = oldBg; delete container.dataset.fcHighlighted; }, 1600);
      }
      return true;
    }

    const shouldFocus = !opts.noFocus && !isDateInput && isElementVisible(input) && (!document.activeElement || document.activeElement === document.body || document.activeElement === input);
    if (shouldFocus) {
      try { input.focus({ preventScroll: true }); } catch (_) { try { input.focus(); } catch (__) {} }
    }

    const proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (nativeSetter) {
      nativeSetter.call(input, strVal);
    } else {
      input.value = strVal;
    }

    if (dateParts) {
      try {
        if (typeof InputEvent === 'function') {
          input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: strVal, inputType: 'insertText' }));
        } else {
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      } catch (_) {
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      input.dispatchEvent(new Event('change', { bubbles: true }));
      try {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      } catch (_) {}
      try {
        input.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      } catch (_) {
        input.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      tryBridgeVueEmit(input, strVal, dateParts);
      setTimeout(() => {
        try {
          if (input.isConnected && !input.disabled && String(input.value || '').trim() !== strVal) {
            if (nativeSetter) nativeSetter.call(input, strVal);
            else input.value = strVal;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            tryBridgeVueEmit(input, strVal, dateParts);
          }
          if (document.querySelector('.v-menu__content.menuable__content__active .v-picker--date')) {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
            closeVuetifyMenuSafely();
          }
        } catch (_) {}
      }, 45);
    } else {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (!opts.noFocus) input.dispatchEvent(new Event('blur', { bubbles: true }));
      tryBridgeVueEmit(input, strVal);
    }

    const container = input.closest('.v-input') || input;
    if (!container.dataset.fcHighlighted) {
      container.dataset.fcHighlighted = '1';
      container.style.transition = 'background-color 0.4s ease';
      const oldBg = container.style.backgroundColor;
      container.style.backgroundColor = 'rgba(76, 175, 80, 0.2)';
      setTimeout(() => {
        container.style.backgroundColor = oldBg;
        delete container.dataset.fcHighlighted;
      }, 2400);
    }

    return true;
  }

  function isElementVisible(el) {
    if (!el) return false;
    if (el.style && el.style.display === 'none') return false;
    try {
      const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    } catch (_) {}
    return true;
  }

  // Note: Live portal keeps v-expansion-panel--active on hidden panels (display: none).
  function isPanelActiveVisible(panel) {
    return Boolean(panel && isElementVisible(panel));
  }

  function resolveDocNumberAndType(data) {
    if (!data || typeof data !== 'object') return { docType: 'nid', docNumber: '' };
    const clean = (raw) => normalizeDigits(raw || '').replace(/[^0-9]/g, '');
    const birthYear = (String(standardizeDate(data.dob || '') || data.dob || '').match(/\b(19\d{2}|20\d{2})\b/) || [])[1] || '';
    const excludeSet = new Set([clean(data.father_nid), clean(data.mother_nid), clean(data.dob)].filter(Boolean));
    const pick = (cands, lens) => {
      const list = cands.map(clean).filter(Boolean).filter(x => !excludeSet.has(x));
      for (const l of lens) {
        const matches = list.filter(x => x.length === l);
        if (matches.length) {
          if (l === 17 && birthYear) {
            const yrHit = matches.find(x => x.startsWith(birthYear));
            if (yrHit) return yrHit;
          }
          return matches[0];
        }
      }
      return list[0] || '';
    };
    const rawBrc = clean(data.birth_reg_no || data.brc_number);
    const rawNidAll = clean(data.nid_number);
    const rawNid = rawNidAll && !excludeSet.has(rawNidAll) ? rawNidAll : '';
    const rawDoc = clean(data.doc_number);
    const isBrc = data.doc_type === 'birth_certificate' || (!rawNid && rawBrc.length === 17);
    const docType = isBrc ? 'birth_certificate' : 'nid';
    let docNumber = isBrc
      ? pick([rawBrc, rawDoc, rawNid], [17])
      : pick([rawNid, rawDoc, rawBrc], [10, 17, 13]);
    if (!isBrc && docNumber.length === 13 && birthYear) {
      docNumber = birthYear + docNumber;
    }
    return { docType, docNumber };
  }

  function isRadioSelected(radioWrap) {
    if (!radioWrap) return false;
    const inp = radioWrap.matches && radioWrap.matches('input[type="radio"]') ? radioWrap : radioWrap.querySelector('input[type="radio"]');
    return Boolean((inp && (inp.checked || inp.getAttribute('aria-checked') === 'true')) || (radioWrap.classList && radioWrap.classList.contains('v-item--active')));
  }

  async function ensureVerificationRadio(scope, isBirthReg) {
    if (!scope) return false;
    let candidates = Array.from(scope.querySelectorAll('.v-radio, .v-selection-control')).map((wrap) => ({
      wrap,
      inp: wrap.querySelector('input[type="radio"]'),
      label: wrap.querySelector('label'),
      text: normalizeBn(wrap.textContent || '').toLowerCase()
    }));
    if (!candidates.length) {
      candidates = Array.from(scope.querySelectorAll('input[type="radio"]')).map((inp) => {
        const label = (inp.labels && inp.labels[0]) || inp.closest('label') || (inp.id ? scope.querySelector(`label[for="${inp.id}"]`) : null);
        const wrap = inp.closest('.v-radio, .v-selection-control, label, div') || inp;
        return {
          wrap,
          inp,
          label,
          text: normalizeBn((label ? label.textContent : '') || (wrap ? wrap.textContent : '') || inp.value || '').toLowerCase()
        };
      });
    }
    if (!candidates.length) return false;
    const nidRadioKeys = ['জাতীয় পরিচিতি', 'জাতীয় পরিচয়', 'পরিচয়পত্র', 'পরিচিতি নম্বর', 'এনআইডি', 'nid'].map(k => normalizeBn(k));
    const brcRadioKeys = ['জন্ম নিবন্ধন', 'নিবন্ধন', 'birth'].map(k => normalizeBn(k));
    const target = candidates.find((rl) => {
      const txt = rl.text;
      return isBirthReg
        ? brcRadioKeys.some(k => txt.includes(k))
        : nidRadioKeys.some(k => txt.includes(k));
    });
    if (!target) return false;
    const already = isRadioSelected(target.wrap) || isRadioSelected(target.inp);
    if (!already) {
      if (target.label) target.label.click();
      if (!(isRadioSelected(target.wrap) || isRadioSelected(target.inp)) && target.inp) target.inp.click();
      if (!(isRadioSelected(target.wrap) || isRadioSelected(target.inp)) && target.wrap && target.wrap !== target.label && target.wrap !== target.inp) target.wrap.click();
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 40));
        if (isRadioSelected(target.wrap) || isRadioSelected(target.inp)) break;
      }
      return true;
    }
    return false;
  }

  function isFillableTextInput(inp) {
    if (!inp || inp.disabled) return false;
    const t = String(inp.type || 'text').toLowerCase();
    if (['hidden', 'radio', 'checkbox', 'file', 'button', 'submit', 'reset', 'image'].includes(t)) return false;
    if (inp.closest('.v-radio, .v-checkbox, .v-input--selection-controls, [role="radiogroup"]')) return false;
    if (inp.readOnly && !/DD\/MM/i.test(inp.placeholder || '') && (inp.closest('.v-input--is-readonly') || (inp.closest('.v-select') && !inp.closest('.v-autocomplete')))) return false;
    return true;
  }

  function normalizeLabelForMatch(str) {
    return normalizeBn(str || '')
      .toLowerCase()
      .replace(/[*ঃ:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function resolveFieldSpec(specOrKeywords, opts = {}) {
    if (specOrKeywords && !Array.isArray(specOrKeywords) && Array.isArray(specOrKeywords.keys)) {
      return {
        keys: specOrKeywords.keys,
        exclude: [...(specOrKeywords.exclude || []), ...(opts.exclude || [])]
      };
    }
    return {
      keys: Array.isArray(specOrKeywords) ? specOrKeywords : [specOrKeywords].filter(Boolean),
      exclude: opts.exclude || []
    };
  }

  function matchesLabelSpec(labelRaw, keywordNorm, excludeNorms) {
    const cleanLbl = normalizeLabelForMatch(labelRaw);
    if (!cleanLbl) return 0;
    if (excludeNorms.some(ex => ex && cleanLbl.includes(ex))) return 0;
    const compactLbl = cleanLbl.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    const compactKey = keywordNorm.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanLbl === keywordNorm || compactLbl === compactKey) return 3;
    if (cleanLbl.startsWith(keywordNorm) || compactLbl.startsWith(compactKey)) return 2;
    if (cleanLbl.includes(keywordNorm) || compactLbl.includes(compactKey)) return 1;
    return 0;
  }

  // Bind each Vuetify .v-input (1-to-1) first, then any un-paired leaf .col fields — prevents nested .col label/input cross-pairing
  function collectTabFieldEntries(scope) {
    if (!scope) return [];
    const entries = [];
    const seenInputs = new Set();

    const vInputs = Array.from(scope.querySelectorAll('.v-input')).filter(vi =>
      !vi.closest('.v-radio, .v-checkbox, .v-input--radio-group, .v-input--checkbox, [role="radiogroup"]') &&
      !vi.classList.contains('v-input--radio-group') &&
      !vi.classList.contains('v-input--checkbox')
    );

    for (const vi of vInputs) {
      const col = vi.closest('.col, [class*="col-"]');
      const label = Array.from(vi.querySelectorAll('label')).find(l => !l.closest('.v-radio, .v-checkbox, [role="radiogroup"]'))
        || (col && col.querySelectorAll('.v-input').length === 1
          ? Array.from(col.querySelectorAll('label')).find(l => !l.closest('.v-radio, .v-checkbox, [role="radiogroup"]'))
          : null);
      let rawInput = null;
      if (label?.htmlFor) {
        const byFor = document.getElementById(label.htmlFor);
        if (byFor && scope.contains(byFor) && !/^(hidden|radio|checkbox|button|submit|file)$/i.test(byFor.type || '')) rawInput = byFor;
      }
      if (!rawInput) {
        rawInput = Array.from(vi.querySelectorAll('input, textarea')).find(el => !/^(hidden|radio|checkbox|button|submit|file)$/i.test(el.type || '')) || null;
      }
      const input = (rawInput && isFillableTextInput(rawInput)) ? rawInput : (Array.from(vi.querySelectorAll('input, textarea')).find(isFillableTextInput) || null);
      const labelStr = label?.textContent || input?.getAttribute('aria-label') || input?.placeholder || '';
      const labelText = normalizeBn(labelStr);
      if (!labelText) continue;
      if (input) seenInputs.add(input);
      else if (rawInput) seenInputs.add(rawInput);

      const selEl = vi.classList.contains('v-select') ? vi : vi.querySelector('.v-select');
      const selValEl = selEl ? selEl.querySelector('.v-select__selection') : null;
      const selText = selValEl ? String(selValEl.textContent || '').trim() : '';
      const value = selText || (rawInput ? String(rawInput.value || '').trim() : '') || '';
      entries.push({ col: col || vi, vInput: vi, label, labelText, input, rawInput, vSelect: selEl, value });
    }

    const leafCols = Array.from(scope.querySelectorAll('.col, [class*="col-"]')).filter(col => !col.querySelector('.col, [class*="col-"]'));
    for (const col of leafCols) {
      const nonSelInputs = Array.from(col.querySelectorAll('input, textarea')).filter(el => !/^(hidden|radio|checkbox|button|submit|file)$/i.test(el.type || ''));
      if (nonSelInputs.length > 1) continue;
      const rawInput = nonSelInputs[0] || null;
      if (rawInput && seenInputs.has(rawInput)) continue;
      const label = Array.from(col.querySelectorAll('label')).find(l => !l.closest('.v-radio, .v-checkbox, .v-input--selection-controls, [role="radiogroup"]'));
      if (!label) continue;
      const labelText = normalizeBn(label.textContent || '');
      if (!labelText) continue;
      let boundInput = rawInput;
      if (label.htmlFor) {
        const byFor = document.getElementById(label.htmlFor);
        if (byFor && scope.contains(byFor) && !/^(hidden|radio|checkbox|button|submit|file)$/i.test(byFor.type || '')) boundInput = byFor;
      }
      if (boundInput && seenInputs.has(boundInput)) continue;
      const selEl = col.querySelector('.v-select');
      const selValEl = selEl ? selEl.querySelector('.v-select__selection') : null;
      const selText = selValEl ? String(selValEl.textContent || '').trim() : '';
      const input = (boundInput && isFillableTextInput(boundInput)) ? boundInput : (nonSelInputs.find(isFillableTextInput) || null);
      const value = selText || (boundInput ? String(boundInput.value || '').trim() : '') || '';
      entries.push({ col, vInput: boundInput?.closest?.('.v-input') || null, label, labelText, input, rawInput: boundInput, vSelect: selEl, value });
    }
    return entries;
  }

  function findEntryByKeywords(entries, specOrKeywords, opts = {}) {
    if (!entries || !entries.length) return null;
    const { keys, exclude } = resolveFieldSpec(specOrKeywords, opts);
    const normKeys = keys.map(normalizeLabelForMatch).filter(Boolean);
    const normExcludes = exclude.map(normalizeLabelForMatch).filter(Boolean);
    let bestEntry = null;
    let bestRank = 0;
    for (let kIdx = 0; kIdx < normKeys.length; kIdx++) {
      const k = normKeys[kIdx];
      for (const e of entries) {
        const score = matchesLabelSpec(e.labelText, k, normExcludes);
        if (score <= 0) continue;
        // Prefer exact match, then earlier specific keyword in priority list
        const rank = score * 1000 - kIdx;
        if (rank > bestRank) {
          bestRank = rank;
          bestEntry = e;
        }
      }
      if (bestRank >= 3000) break;
    }
    return bestEntry;
  }

  function findInputByLabelText(specOrKeywords, rootEl = null, opts = {}) {
    const scope = rootEl || document;
    const { keys, exclude } = resolveFieldSpec(specOrKeywords, opts);
    const entries = collectTabFieldEntries(scope);
    const hit = findEntryByKeywords(entries, { keys, exclude });
    if (hit && hit.input && isFillableTextInput(hit.input)) return hit.input;

    const normKeys = keys.map(normalizeLabelForMatch).filter(Boolean);
    const normExcludes = exclude.map(normalizeLabelForMatch).filter(Boolean);
    const labels = Array.from(scope.querySelectorAll('label'));
    for (const k of normKeys) {
      let bestMatch = null;
      let bestScore = 0;
      for (const label of labels) {
        if (label.closest('.v-radio, .v-checkbox, .v-input--selection-controls, [role="radiogroup"]')) continue;
        const score = matchesLabelSpec(label.textContent || '', k, normExcludes);
        if (score <= bestScore) continue;
        let inp = null;
        if (label.htmlFor) {
          const byFor = document.getElementById(label.htmlFor);
          if (isFillableTextInput(byFor) && (!rootEl || rootEl.contains(byFor))) inp = byFor;
        }
        if (!inp) {
          const vInput = label.closest('.v-input');
          if (vInput) inp = Array.from(vInput.querySelectorAll('input, textarea')).find(isFillableTextInput) || null;
        }
        if (inp) {
          bestScore = score;
          bestMatch = inp;
          if (score === 3) return inp;
        }
      }
      if (bestMatch) return bestMatch;
    }
    return null;
  }

  function findStep0DocNumberInput(tab0, isBirthReg) {
    const scope = tab0 || (!document.querySelector('[data-family-card-tab]') ? document : null);
    if (!scope) return null;
    const spec = isBirthReg ? FC_FIELD_SPECS.docBrc : FC_FIELD_SPECS.docNid;
    const excludeNorms = spec.exclude.map(normalizeLabelForMatch);

    const byLabel = findInputByLabelText(spec, scope);
    if (byLabel && !/DD\/MM|YYYY/i.test(byLabel.placeholder || '')) return byLabel;

    // Secondary check: input placeholder or aria-label inside leaf .v-input ONLY (never broad .row containers!)
    const candidates = Array.from(scope.querySelectorAll('input')).filter(isFillableTextInput)
      .filter(inp => !/DD\/MM|YYYY/i.test(inp.placeholder || ''));
    const nidAttrKeys = ['জাতীয় পরিচিতি', 'পরিচয়পত্র', 'এনআইডি'].map(normalizeLabelForMatch);
    const brcAttrKeys = ['জন্ম নিবন্ধন', 'নিবন্ধন নম্বর', 'birth reg'].map(normalizeLabelForMatch);
    const attrMatched = candidates.find((inp) => {
      const vi = inp.closest('.v-input');
      const viLabel = vi?.querySelector('label')?.textContent || '';
      const attrTxt = normalizeLabelForMatch(`${viLabel} ${inp.getAttribute('aria-label') || ''} ${inp.placeholder || ''}`);
      if (!attrTxt || excludeNorms.some(ex => attrTxt.includes(ex))) return false;
      return isBirthReg
        ? brcAttrKeys.some(k => attrTxt.includes(k))
        : (nidAttrKeys.some(k => attrTxt.includes(k)) || /\bnid\b/.test(attrTxt));
    });
    return attrMatched || null;
  }

  // Helper to normalize Bengali numerals (০-৯) to English (0-9)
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

  // Helper to standardize Date of Birth (supports English & Bengali months/digits/ordinals) to DD/MM/YYYY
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

    // English month names: 15 Aug 1985 / Aug 15, 1985
    const months = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
    };
    const monthMatch = str.match(/(?:^|\s)(\d{1,2})[\s\-,.]+([a-zA-Z]{3,})\.?[\s\-,.]+(\d{4})(?:\b|$)/i);
    if (monthMatch) {
      const d = parseInt(monthMatch[1], 10);
      const mStr = months[monthMatch[2].toLowerCase().substring(0, 3)] || '';
      const y = parseInt(monthMatch[3], 10);
      if (mStr && isValidCalendarDate(d, parseInt(mStr, 10), y)) {
        return `${String(d).padStart(2, '0')}/${mStr}/${y}`;
      }
      if (mStr) return '';
    }
    const monthFirstMatch = str.match(/(?:^|\s)([a-zA-Z]{3,})\.?[\s\-,.]+(\d{1,2})[\s\-,.]+(\d{4})(?:\b|$)/i);
    if (monthFirstMatch) {
      const mStr = months[monthFirstMatch[1].toLowerCase().substring(0, 3)] || '';
      const d = parseInt(monthFirstMatch[2], 10);
      const y = parseInt(monthFirstMatch[3], 10);
      if (mStr && isValidCalendarDate(d, parseInt(mStr, 10), y)) {
        return `${String(d).padStart(2, '0')}/${mStr}/${y}`;
      }
      if (mStr) return '';
    }

    // Bengali month names: ১৪ মে ১৯৮৫ / ১২ই জানুয়ারি, ২০১২
    const bnPrefixes = [
      ['জানু', '01'], ['ফেব', '02'], ['মার', '03'], ['এপ্রি', '04'],
      ['মে', '05'], ['জুন', '06'], ['জুল', '07'], ['আগ', '08'],
      ['সেপ', '09'], ['অক্ট', '10'], ['অক', '10'], ['নভ', '11'], ['ডিস', '12']
    ];
    const bnMatch = str.match(/(?:^|\s)(\d{1,2})[\s\-,/.]+([\u0980-\u09FF]+)[\s\-,/.]+(\d{4})(?:\b|$)/);
    if (bnMatch) {
      const d = parseInt(bnMatch[1], 10);
      const hit = bnPrefixes.find(([p]) => bnMatch[2].startsWith(p));
      const y = parseInt(bnMatch[3], 10);
      if (hit && isValidCalendarDate(d, parseInt(hit[1], 10), y)) {
        return `${String(d).padStart(2, '0')}/${hit[1]}/${y}`;
      }
      if (hit) return '';
    }

    // Standard DD/MM/YYYY with swapped MM/DD/YYYY fix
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

  // Fast, layout-thrashing-free family ID lookup with short-lived cache
  let cachedFamilyIdVal = null;
  let cachedFamilyIdAt = 0;
  let lastKnownPortalFamilyId = '';

  function scrapeFamilyId(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && now - cachedFamilyIdAt < 350 && cachedFamilyIdVal !== null) {
      return cachedFamilyIdVal;
    }
    let found = null;
    const badge = document.querySelector('.family-card-draft-application-id, [class*="draft-application-id"]');
    if (badge) {
      const m = (badge.textContent || '').match(/([০-৯0-9]{4,})/);
      if (m) found = normalizeDigits(m[1]);
    }
    if (!found) {
      const header = document.querySelector('.v-card__title, .family-card-header, header, h1, h2') || document.body;
      const m = (header.textContent || '').match(/পরিবার আইডি:\s*([০-৯0-9]+)/);
      if (m) found = normalizeDigits(m[1]);
    }
    if (found) lastKnownPortalFamilyId = found;
    cachedFamilyIdVal = found || '';
    cachedFamilyIdAt = now;
    return found || null;
  }

  // Authenticated Server Card Sync (Cloudflare R2 via /api/cards)
  async function syncToFirestore(data) {
    try {
      const docId = getSafeFamilyDocId(data);
      if (!docId) {
        console.warn('[FamilyCard Extension] Skipped card sync: no family_id or document number');
        return false;
      }
      const familyId = scrapeFamilyId() || data.family_id || '';
      const res = await fetchExtApi(CARDS_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          familyId: familyId || docId,
          nid: normalizeDigits(data.nid_number || data.birth_reg_no || data.doc_number || '').replace(/[^0-9]/g, ''),
          data: { ...data, family_id: familyId || data.family_id || docId }
        })
      });
      if (!res.ok) {
        console.warn('[FamilyCard Extension] Server card sync HTTP error:', res.status);
        return false;
      }
      console.log('[FamilyCard Extension] Server card synced:', docId);
      return true;
    } catch (e) {
      console.warn('[FamilyCard Extension] Server card sync notice:', e.message);
      return false;
    }
  }

  function selectDropdownByLabel(labelKeywords, targetValueText, rootEl = null, opts = {}) {
    if (!targetValueText) return Promise.resolve(false);
    const scope = rootEl || document;
    const normKeys = labelKeywords.map(k => normalizeBn(k));
    const normTarget = normalizeBn(targetValueText);
    const labels = Array.from(scope.querySelectorAll('label'));
    let container = null;
    for (const l of labels) {
      if (l.closest('.v-radio, .v-checkbox, .v-input--selection-controls, [role="radiogroup"]')) continue;
      if (normKeys.some(k => normalizeBn(l.textContent || '').includes(k))) {
        let cur = l.parentElement;
        for (let d = 0; cur && cur !== scope && d < 5; d++, cur = cur.parentElement) {
          if (cur.querySelector('.v-input__slot')) { container = cur; break; }
          if (cur.matches('.col, [class*="col-"]')) break;
        }
        if (!container) container = l.closest('.col, [class*="col-"], .v-input') || l.parentElement;
        if (container) break;
      }
    }
    if (!container) return Promise.resolve(false);

    if (!container.__fcDdGuardAttached) {
      container.__fcDdGuardAttached = true;
      container.addEventListener('mousedown', (e) => {
        if (e.isTrusted) container.dataset.fcUserEdited = 'true';
      }, true);
    }

    const currentSelection = container.querySelector('.v-select__selection');
    const curText = normalizeBn(currentSelection ? currentSelection.textContent : '');
    if (curText && (curText === normTarget || (curText.includes(normTarget) && !isExtAntonymConflict(curText, normTarget)))) {
      return Promise.resolve(true);
    }
    if (!opts.ignoreUserGuard && container.dataset.fcUserEdited === 'true' && curText) return Promise.resolve(false);
    if (opts.respectNonEmpty && curText) return Promise.resolve(false);

    // Instant MAIN-world Vuetify bridge (zero menu flicker!)
    if (tryBridgeVuetifySelect(container, [targetValueText], { respectNonEmpty: Boolean(opts.respectNonEmpty) })) {
      return Promise.resolve(true);
    }

    return withVuetifyMenuLock(() => new Promise((resolve) => {
      const clickTarget = container.querySelector('.v-input__slot') || container.querySelector('input');
      if (!clickTarget) return resolve(false);

      const listId = clickTarget.getAttribute('aria-owns') || container.querySelector('[aria-owns]')?.getAttribute('aria-owns');
      clickTarget.click();
      let attempts = 0;
      let nonEmptyMisses = 0;
      const interval = setInterval(() => {
        try {
          attempts++;
          let menuItems = [];
          if (listId) {
            const listEl = document.getElementById(listId);
            if (listEl) menuItems = Array.from(listEl.querySelectorAll('.v-list-item'));
          }
          if (menuItems.length === 0) {
            menuItems = Array.from(document.querySelectorAll('.v-menu__content.menuable__content__active .v-list-item, .v-menu__content.menuable__content__active .v-list-item__title'));
          }
          if (menuItems.length === 0 && attempts >= 3) {
            menuItems = Array.from(document.querySelectorAll('.v-menu__content .v-list-item, .v-menu__content .v-list-item__title')).filter(el => el.offsetParent !== null);
          }

          const exact = menuItems.find(item => normalizeBn(item.textContent) === normTarget);
          const match = exact || menuItems.find(item => {
            const t = normalizeBn(item.textContent);
            return t.includes(normTarget) && !isExtAntonymConflict(t, normTarget);
          });
          if (match) {
            const clickable = match.closest('.v-list-item') || match;
            clickable.click();
            clearInterval(interval);
            setTimeout(() => resolve(true), 12);
            return;
          }
          if (menuItems.length > 0 && !opts.waitForOptionsMs) nonEmptyMisses++;
          if (attempts >= 45 || nonEmptyMisses >= 2) {
            clearInterval(interval);
            closeVuetifyMenuSafely(clickTarget);
            resolve(false);
          }
        } catch (_) {
          clearInterval(interval);
          closeVuetifyMenuSafely(clickTarget);
          resolve(false);
        }
      }, 12);
    }));
  }

  let isFillingFormFields = false;
  // Main Autofill Routine
  async function fillFormFields(rawData, opts = {}) {
    if (!rawData || isFillingFormFields) return false;
    const data = normalizeApplicantPayload(rawData);
    if (!data) return false;
    const overwriteExisting = Boolean(opts.overwriteExisting);
    isFillingFormFields = true;
    let filledCount = 0;

    try {
      const activeExtNlDlg = (typeof isExtRoomFeatureAuthorized !== 'function' || isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) && typeof getActiveExtNotListedDialog === 'function' ? getActiveExtNotListedDialog() : null;
      if (activeExtNlDlg) {
        const nlCount = fillExtNotListedEntryDialog(data, activeExtNlDlg, { overwriteExisting });
        return nlCount > 0;
      }
      const tab0 = document.querySelector('[data-family-card-tab="0"]');
      const tab1 = document.querySelector('[data-family-card-tab="1"]');
      const hasPortalTabs = Boolean(document.querySelector('[data-family-card-tab], #tab0, #tab1, #tab6, #tab8'));
      const { docType, docNumber } = resolveDocNumberAndType(data);
      const isBirthReg = docType === 'birth_certificate';
      const valOpts = overwriteExisting
        ? { ignoreUserGuard: true }
        : { respectNonEmpty: true };

      // Step 0: Verification & Basic Identity (fill ONLY when tab0 is visible, or no portal tabs exist)
      if ((tab0 && isElementVisible(tab0)) || (!tab0 && !hasPortalTabs)) {
        const scope0 = tab0 || document;
        await ensureVerificationRadio(scope0, isBirthReg);

        const entries0 = collectTabFieldEntries(scope0);
        const pick0 = (spec) => {
          const inp = findEntryByKeywords(entries0, spec)?.input || findInputByLabelText(spec, scope0);
          if (inp) attachInputEditGuard(inp);
          return inp;
        };

        const nameBnInp = pick0(FC_FIELD_SPECS.nameBn);
        if (data.name_bn && setReactiveValue(nameBnInp, data.name_bn, valOpts)) filledCount++;

        const nameEnInp = pick0(FC_FIELD_SPECS.nameEn);
        if (data.name_en && setReactiveValue(nameEnInp, String(data.name_en).toUpperCase().trim(), valOpts)) filledCount++;

        if (docNumber) {
          let inp = findStep0DocNumberInput(scope0, isBirthReg);
          for (let t = 0; !inp && t < 10; t++) {
            await new Promise(r => setTimeout(r, 90));
            inp = findStep0DocNumberInput(scope0, isBirthReg);
          }
          if (inp) {
            attachInputEditGuard(inp);
            if (setReactiveValue(inp, docNumber, valOpts)) filledCount++;
          }
        }

        const dobInp = pick0(FC_FIELD_SPECS.dob) || scope0.querySelector('input[placeholder*="DD/MM"]');
        if (dobInp) attachInputEditGuard(dobInp);
        if (data.dob && setReactiveValue(dobInp, standardizeDate(data.dob), valOpts)) filledCount++;

        if (data.gender) {
          if (await selectDropdownByLabel(['লিঙ্গ'], normalizeGenderValue(data.gender), scope0, { respectNonEmpty: !overwriteExisting, ignoreUserGuard: overwriteExisting })) filledCount++;
        }
      }

      // Step 2 (tab1 - ব্যক্তিগত তথ্য): Select marital & religion first so conditional spouse inputs render before scanning
      if ((tab1 && isElementVisible(tab1)) || (!tab1 && !hasPortalTabs)) {
        const scope1 = tab1 || document;
        const targetMarital = data.marital_status || data.marital_status_suggestion || localStorage.getItem('fc_default_marital') || 'বিবাহিত';
        const targetReligion = data.religion || localStorage.getItem('fc_default_religion') || 'ইসলাম';

        let maritalSelected = false;
        if (targetMarital) {
          maritalSelected = await selectDropdownByLabel(['বৈবাহিক অবস্থা'], targetMarital, scope1, { respectNonEmpty: !overwriteExisting, ignoreUserGuard: overwriteExisting });
          if (maritalSelected) filledCount++;
        }
        if (targetReligion) {
          if (await selectDropdownByLabel(['ধর্ম'], targetReligion, scope1, { respectNonEmpty: !overwriteExisting, ignoreUserGuard: overwriteExisting })) filledCount++;
        }

        // Wait briefly only if marital changed and may render conditional spouse fields
        if (maritalSelected) {
          await new Promise(r => setTimeout(r, 45));
        }

        const entries1 = collectTabFieldEntries(scope1);
        const pick1 = (spec) => {
          const inp = findEntryByKeywords(entries1, spec)?.input || findInputByLabelText(spec, scope1);
          if (inp) attachInputEditGuard(inp);
          return inp;
        };

        const step2NameBn = pick1(FC_FIELD_SPECS.nameBn);
        if (step2NameBn && data.name_bn) {
          if (setReactiveValue(step2NameBn, data.name_bn, valOpts)) filledCount++;
        }
        const step2NameEn = pick1(FC_FIELD_SPECS.nameEn);
        if (step2NameEn && data.name_en) {
          if (setReactiveValue(step2NameEn, String(data.name_en).toUpperCase().trim(), valOpts)) filledCount++;
        }
        if (docNumber) {
          const step2DocInp = pick1(isBirthReg ? FC_FIELD_SPECS.docBrc : FC_FIELD_SPECS.docNid);
          if (step2DocInp && setReactiveValue(step2DocInp, docNumber, valOpts)) filledCount++;
        }

        const fBnInp = pick1(FC_FIELD_SPECS.fatherBn);
        if (data.father_name_bn && setReactiveValue(fBnInp, data.father_name_bn, valOpts)) filledCount++;

        const fEnInp = pick1(FC_FIELD_SPECS.fatherEn);
        if (data.father_name_en && setReactiveValue(fEnInp, String(data.father_name_en).toUpperCase().trim(), valOpts)) filledCount++;

        const mBnInp = pick1(FC_FIELD_SPECS.motherBn);
        if (data.mother_name_bn && setReactiveValue(mBnInp, data.mother_name_bn, valOpts)) filledCount++;

        const mEnInp = pick1(FC_FIELD_SPECS.motherEn);
        if (data.mother_name_en && setReactiveValue(mEnInp, String(data.mother_name_en).toUpperCase().trim(), valOpts)) filledCount++;

        const mobInp = pick1(FC_FIELD_SPECS.mobile);
        if (data.mobile_number && setReactiveValue(mobInp, normalizeMobileNumber(data.mobile_number), valOpts)) filledCount++;

        if (data.spouse_name_bn || data.spouse_name_en) {
          const spBnInp = pick1(FC_FIELD_SPECS.spouseBn);
          if (spBnInp && data.spouse_name_bn && setReactiveValue(spBnInp, data.spouse_name_bn, valOpts)) filledCount++;
          const spEnInp = pick1(FC_FIELD_SPECS.spouseEn);
          if (spEnInp && data.spouse_name_en && setReactiveValue(spEnInp, String(data.spouse_name_en).toUpperCase().trim(), valOpts)) filledCount++;
        }

        if (tab1) {
          window.__fcStep1FilledKey = `${scrapeFamilyId() || ''}_${docNumber || ''}`;
          injectSection2Toolbar(tab1);
        }
      }

      handleSection4Address();
      return filledCount > 0;
    } finally {
      isFillingFormFields = false;
    }
  }

  // --- STEP 2 PERSONAL INFO HELPER TOOLBAR & LIVE EDIT SYNC ---
  let step2SyncTimer = null;

  function readStep2FieldState(tab1) {
    const hasDocQs = typeof document !== 'undefined' && typeof document.querySelector === 'function';
    const scope = tab1 || (hasDocQs ? document.querySelector('[data-family-card-tab="1"]') : null);
    const entries = collectTabFieldEntries(scope);
    const val = (spec) => findEntryByKeywords(entries, spec)?.value || '';
    const tab0 = hasDocQs ? document.querySelector('[data-family-card-tab="0"]') : null;
    const tab0Entries = tab0 ? collectTabFieldEntries(tab0) : [];
    const val0 = (spec) => findEntryByKeywords(tab0Entries, spec)?.value || '';
    const nameBn = val(FC_FIELD_SPECS.nameBn) || val0(FC_FIELD_SPECS.nameBn);
    const nameEn = val(FC_FIELD_SPECS.nameEn) || val0(FC_FIELD_SPECS.nameEn);
    const gender = val(['লিঙ্গ']) || val0(['লিঙ্গ']);
    const fatherBn = val(FC_FIELD_SPECS.fatherBn);
    const fatherEn = val(FC_FIELD_SPECS.fatherEn);
    const motherBn = val(FC_FIELD_SPECS.motherBn);
    const motherEn = val(FC_FIELD_SPECS.motherEn);
    const spouseBn = val(FC_FIELD_SPECS.spouseBn);
    const spouseEn = val(FC_FIELD_SPECS.spouseEn);
    const mobile = normalizeMobileNumber(val(FC_FIELD_SPECS.mobile));
    const marital = val(['বৈবাহিক অবস্থা']);
    const religion = val(['ধর্ম']);
    const age = val(['বয়স', 'বয়স']);
    const doneCount = [fatherBn, fatherEn, motherBn, motherEn, mobile, marital, religion].filter(Boolean).length;
    return { nameBn, nameEn, gender, fatherBn, fatherEn, motherBn, motherEn, spouseBn, spouseEn, mobile, marital, religion, age, doneCount, entries };
  }

  // --- GPS GEOLOCATION & PRE-SURVEY HOUSE NOTE ENGINE ---
  let lastCapturedHouseGps = null;
  let hasGeoCapturedForFid = '';
  let geoCaptureInFlightFid = '';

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

  function isFreshPortalGps(loc, maxAgeMs = 180000) {
    return Boolean(
      loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng))
      && !(Number(loc.lat) === 0 && Number(loc.lng) === 0)
      && (Date.now() - Number(loc.timestamp || 0)) <= maxAgeMs
    );
  }

  function acquirePortalGpsLocation(timeoutMs = 10000, opts = {}) {
    const forceFresh = Boolean(opts.forceFresh);
    const maxAgeMs = Number(opts.maxAgeMs || 180000);
    return new Promise((resolve) => {
      const freshCached = !forceFresh && isFreshPortalGps(lastCapturedHouseGps, maxAgeMs) ? lastCapturedHouseGps : null;
      if (!navigator.geolocation) return resolve(freshCached);

      let bestSample = null;
      let samples = 0;
      let watchId = null;
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (watchId !== null) {
          try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
          watchId = null;
        }
        if (bestSample) {
          lastCapturedHouseGps = bestSample;
          return resolve(bestSample);
        }
        resolve(freshCached);
      };

      const timer = setTimeout(finish, timeoutMs);
      const onSuccess = (pos) => {
        clearTimeout(timer);
        bestSample = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.max(1, Math.round(pos.coords.accuracy || 10)),
          plusCode: encodePlusCode(pos.coords.latitude, pos.coords.longitude),
          timestamp: Date.now()
        };
        finish();
      };
      const onError = (err) => {
        console.warn('[Geolocation] notice:', err.message);
        clearTimeout(timer);
        finish();
      };

      // Single-shot getCurrentPosition (no continuous watchPosition drain)
      if (typeof navigator.geolocation.getCurrentPosition === 'function') {
        navigator.geolocation.getCurrentPosition(onSuccess, onError, {
          enableHighAccuracy: true,
          timeout: timeoutMs,
          maximumAge: forceFresh ? 0 : 15000
        });
      } else {
        clearTimeout(timer);
        finish();
      }
    });
  }

  const START_GPS_STORAGE_KEY = 'fc_portal_start_gps_v1';
  let startGpsCapturePromise = null;
  let lastSyncedMapSig = '';

  function restorePersistedStartGps() {
    if (isFreshPortalGps(lastCapturedHouseGps, 120000)) return lastCapturedHouseGps;
    try {
      const raw = localStorage.getItem(START_GPS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (isFreshPortalGps(parsed, 120000)) {
          lastCapturedHouseGps = parsed;
          return parsed;
        }
      }
    } catch (_) {}
    return null;
  }

  function persistStartGps(loc) {
    if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) return;
    lastCapturedHouseGps = loc;
    try { localStorage.setItem(START_GPS_STORAGE_KEY, JSON.stringify(loc)); } catch (_) {}
  }

  function captureApplicationStartLocation(forceFresh = false) {
    const existing = !forceFresh ? restorePersistedStartGps() : null;
    if (existing && isFreshPortalGps(existing, 180000)) return Promise.resolve(existing);
    if (startGpsCapturePromise) return startGpsCapturePromise;
    startGpsCapturePromise = acquirePortalGpsLocation(10000, { forceFresh })
      .then((loc) => { if (loc) persistStartGps(loc); return loc; })
      .catch(() => existing)
      .finally(() => { startGpsCapturePromise = null; });
    return startGpsCapturePromise;
  }

  async function syncApplicantMapLocation(opts = {}) {
    const cleanFid = normalizeDigits(String(opts.familyId || scrapeFamilyId() || '')).replace(/[^0-9A-Za-z_-]/g, '');
    const cleanNid = normalizeDigits(String(opts.nid || (typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '') || '')).replace(/[^0-9]/g, '');
    let domName = '';
    try {
      const t0 = document.querySelector('[data-family-card-tab="0"]');
      if (t0 && typeof collectTabFieldEntries === 'function' && typeof findEntryByKeywords === 'function') {
        const e0 = collectTabFieldEntries(t0);
        domName = String(findEntryByKeywords(e0, FC_FIELD_SPECS.nameBn)?.value || findEntryByKeywords(e0, FC_FIELD_SPECS.nameEn)?.value || '').trim();
      }
    } catch (_) {}
    const applicantName = String(opts.applicantName || lastExtractedData?.name_bn || lastExtractedData?.name_en || domName || '').trim();
    const mobile = String(opts.mobile || lastExtractedData?.mobile_number || '').trim();
    const village = String(opts.village || (typeof getSavedAddressConfig === 'function' ? getSavedAddressConfig().village : '') || '').trim();
    const portalProfileName = typeof document !== 'undefined'
      ? String(document.querySelector('.fc-bar__profile-name')?.textContent || '').trim()
      : '';
    const surveyorName = String(opts.surveyorName || portalProfileName || (typeof myDeviceName === 'string' ? myDeviceName : '') || '').trim();
    let loc = opts.gps && Number.isFinite(Number(opts.gps.lat)) && Number.isFinite(Number(opts.gps.lng))
      ? opts.gps
      : (restorePersistedStartGps() || await captureApplicationStartLocation(false));
    if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) return false;
    if (Number(loc.lat) === 0 && Number(loc.lng) === 0) return false;
    const docId = cleanFid || (cleanNid ? `nid_${cleanNid}` : '');
    if (!docId || !applicantName) return false;
    const plusCode = loc.plusCode || encodePlusCode(loc.lat, loc.lng);
    const sig = `${docId}|${cleanFid}|${cleanNid}|${applicantName}|${loc.lat}|${loc.lng}`;
    if (!opts.force && sig === lastSyncedMapSig) return true;
    const nowIso = new Date().toISOString();
    const geoIso = new Date(loc.timestamp || Date.now()).toISOString();
    const summarySnap = typeof collectFullFamilyCardSummary === 'function' ? collectFullFamilyCardSummary() : null;
    const surveyStatus = String(opts.surveyStatus || ((summarySnap?.readinessPct || 0) >= 85 && (summarySnap?.blockers?.length || 0) === 0 ? 'COMPLETED' : 'IN_PROGRESS'));
    const fields = {
      primary_lady_name_bn: { stringValue: applicantName },
      lady_name: { stringValue: applicantName },
      name_bn: { stringValue: applicantName },
      survey_status: { stringValue: surveyStatus },
      lat: { doubleValue: Number(loc.lat) },
      lng: { doubleValue: Number(loc.lng) },
      accuracy: { integerValue: String(Math.round(Number(loc.accuracy) || 10)) },
      plus_code: { stringValue: plusCode },
      geo_recorded_at: { timestampValue: geoIso },
      location_source: { stringValue: 'application_start' },
      updated_at: { timestampValue: nowIso }
    };
    if (cleanFid) fields.family_id = { stringValue: cleanFid };
    if (cleanNid) fields.nid_number = { stringValue: cleanNid };
    if (mobile) fields.mobile_number = { stringValue: mobile };
    if (village) fields.village = { stringValue: village };
    if (surveyorName) fields.surveyor_name = { stringValue: surveyorName };
    const mask = Object.keys(fields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    const bodyStr = JSON.stringify({ fields });
    const housePayload = {
      docId,
      family_id: cleanFid,
      nid_number: cleanNid,
      ladyName: applicantName,
      primary_lady_name_bn: applicantName,
      contactPhone: mobile,
      village,
      surveyor_name: surveyorName,
      survey_status: surveyStatus,
      lat: Number(loc.lat),
      lng: Number(loc.lng),
      accuracy: Math.max(1, Math.round(Number(loc.accuracy) || 10)),
      plusCode,
      room_code: typeof roomCode === 'string' ? roomCode : 'FC-101',
      source: 'application_start',
      geo_recorded_at: new Date(loc.timestamp || Date.now()).toISOString(),
      updated_at: nowIso
    };
    try {
      if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized()) return false;
      const hRes = await fetchExtApi(HOUSES_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docId, house: housePayload, emitRoom: false })
      }).catch(() => null);
      const ok = Boolean(hRes && hRes.ok);
      if (ok) {
        lastSyncedMapSig = sig;
      }
      return ok;
    } catch (_) {
      return false;
    }
  }

  async function autoCaptureHouseLocationOnStep2(fid, ladyName = '') {
    if (!fid || hasGeoCapturedForFid === fid || geoCaptureInFlightFid === fid) return;
    geoCaptureInFlightFid = fid;
    let loc = null;
    try {
      loc = (typeof captureApplicationStartLocation === 'function' ? await captureApplicationStartLocation(false) : null)
        || await acquirePortalGpsLocation(10000, { forceFresh: true });
    } finally {
      if (geoCaptureInFlightFid === fid) geoCaptureInFlightFid = '';
    }
    if (!loc) {
      const elGeoText = document.getElementById('fc-s2-geo-text');
      if (elGeoText) elGeoText.textContent = '⚠️ জিপিএস পাওয়া যায়নি (লোকেশন চালু করুন)';
      return;
    }

    if (typeof persistStartGps === 'function') persistStartGps(loc);
    const elGeoText = document.getElementById('fc-s2-geo-text');
    if (elGeoText) {
      elGeoText.textContent = `${loc.lat}, ${loc.lng} (±${loc.accuracy}m • ${loc.plusCode}) ✅`;
    }

    const synced = typeof syncApplicantMapLocation === 'function'
      ? await syncApplicantMapLocation({ familyId: fid, applicantName: ladyName, gps: loc, force: true })
      : false;
    if (synced) {
      hasGeoCapturedForFid = fid;
    } else {
      try {
        const cleanFid = normalizeDigits(fid).replace(/[^0-9A-Za-z_-]/g, '');
        const r1 = await fetchExtApi(HOUSES_API_BASE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            docId: cleanFid,
            emitRoom: false,
            house: {
              docId: cleanFid,
              family_id: cleanFid,
              lady_name: ladyName || cleanFid,
              lat: Number(loc.lat),
              lng: Number(loc.lng),
              accuracy: Math.max(1, Math.round(Number(loc.accuracy) || 10)),
              plusCode: loc.plusCode,
              survey_status: 'IN_PROGRESS',
              geo_recorded_at: new Date(loc.timestamp || Date.now()).toISOString()
            }
          })
        }).catch(() => null);
        if (r1 && r1.ok) hasGeoCapturedForFid = fid;
      } catch (_) {}
    }
  }

  function openExtHouseNoteModal(defaultFid = '', defaultName = '') {
    let modal = document.getElementById('fc-ext-house-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fc-ext-house-modal';
      modal.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(2,6,23,0.72); z-index:10000002; display:flex; align-items:center; justify-content:center; padding:12px; backdrop-filter:blur(4px); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
      document.body.appendChild(modal);
    }

    const curFid = defaultFid || scrapeFamilyId() || '';
    const curName = defaultName || lastExtractedData?.name_bn || '';

    modal.innerHTML = `
      <div style="background:#fff; width:100%; max-width:440px; border-radius:14px; overflow:hidden; box-shadow:0 20px 45px rgba(0,0,0,0.3); display:flex; flex-direction:column; border:1px solid #e2e8f0;">
        <div style="background:linear-gradient(135deg, #0f294d, #1c3b68); color:#fff; padding:12px 14px; display:flex; justify-content:space-between; align-items:center;">
          <b style="font-size:13px;">📍 বাড়ির লোকেশন ও সমস্যা নোট</b>
          <button type="button" id="fc-xhn-close" style="background:none; border:none; color:#fff; font-size:18px; cursor:pointer; font-weight:bold;">✕</button>
        </div>
        <div style="padding:14px; display:flex; flex-direction:column; gap:9px; max-height:80vh; overflow-y:auto; font-size:12px; color:#1e293b;">
          <div>
            <label style="font-weight:700; display:block; margin-bottom:3px;">👩 প্রধান নারী / পরিবারের নাম *</label>
            <input type="text" id="fc-xhn-name" value="${escapeHtml(curName)}" placeholder="যেমন: নুরজাহান নেছা" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1.5px solid #cbd5e1; border-radius:7px; font-size:12px;">
          </div>
          <div style="display:flex; gap:6px;">
            <div style="flex:1;">
              <label style="font-weight:700; display:block; margin-bottom:3px;">🆔 পরিবার / NID আইডি</label>
              <input type="text" id="fc-xhn-fid" value="${escapeHtml(curFid)}" placeholder="১০ বা ১৭ ডিজিট" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1.5px solid #cbd5e1; border-radius:7px; font-size:12px;">
            </div>
            <div style="flex:1;">
              <label style="font-weight:700; display:block; margin-bottom:3px;">📱 মোবাইল নম্বর</label>
              <input type="tel" id="fc-xhn-phone" value="${escapeHtml(lastExtractedData?.mobile_number || '')}" placeholder="01XXXXXXXXX" maxlength="11" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1.5px solid #cbd5e1; border-radius:7px; font-size:12px;">
            </div>
          </div>
          <div style="background:#f0fdf4; border:1px solid #86efac; border-radius:8px; padding:7px 10px; display:flex; justify-content:space-between; align-items:center;">
            <div>
              <b style="color:#166534; font-size:11.5px;">📍 জিপিএস অবস্থান:</b>
              <div id="fc-xhn-gps-coords" style="font-size:11px; color:#14532d; font-family:monospace;">লক হচ্ছে...</div>
            </div>
            <button type="button" id="fc-xhn-relock-gps" style="background:#fff; border:1px solid #86efac; color:#166534; border-radius:6px; padding:4px 8px; font-size:10.5px; font-weight:700; cursor:pointer;">🔄 রিলক</button>
          </div>
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:9px 10px; display:flex; flex-direction:column; gap:6px;">
            <b style="color:#0f172a; font-size:11.5px;">⚠️ মিসিং ডকুমেন্টস ও সমস্যার কারণ:</b>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" id="fc-xhn-chk-sim" checked> 📱 সিম কার্ড প্রধান নারীর নিজ NID-তে নেই</label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" id="fc-xhn-chk-brc"> 👶 শিশুদের ডিজিটাল জন্ম নিবন্ধন (BRC) নেই</label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" id="fc-xhn-chk-nid"> 🪪 প্রধান নারীর নিজস্ব NID কার্ড নেই</label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" id="fc-xhn-chk-age"> 🔞 প্রধান নারীর বয়স ১৮-এর কম</label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" id="fc-xhn-chk-mem"> 👥 সদস্যের ডকুমেন্টস অপূর্ণ</label>
          </div>
          <div>
            <label style="font-weight:700; display:block; margin-bottom:3px;">📝 সার্ভেয়ার নোট ও ফলো-আপ</label>
            <textarea id="fc-xhn-notes" rows="2" placeholder="যেমন: আগামী রবিবার সিম বায়োমেট্রিক করবে..." style="width:100%; box-sizing:border-box; padding:6px 8px; border:1.5px solid #cbd5e1; border-radius:7px; font-size:11.5px;"></textarea>
          </div>
        </div>
        <div style="padding:10px 14px; background:#f8fafc; border-top:1px solid #e2e8f0; display:flex; gap:6px;">
          <button type="button" id="fc-xhn-save-btn" style="flex:1; background:linear-gradient(135deg, #d97706, #b45309); color:#fff; border:none; border-radius:8px; padding:9px; font-weight:700; font-size:12px; cursor:pointer;">💾 সমস্যাযুক্ত বাড়ি সেভ করুন</button>
          <button type="button" id="fc-xhn-cancel-btn" style="background:#e2e8f0; color:#334155; border:none; border-radius:8px; padding:9px 14px; font-weight:700; font-size:12px; cursor:pointer;">বাতিল</button>
        </div>
      </div>
    `;

    modal.style.display = 'flex';

    const coordsEl = modal.querySelector('#fc-xhn-gps-coords');
    let modalGps = isFreshPortalGps(lastCapturedHouseGps, 180000) ? lastCapturedHouseGps : null;
    const updateCoordsText = (loc) => {
      modalGps = loc || null;
      if (!loc) coordsEl.textContent = '⚠️ লোকেশন পাওয়া যায়নি (🔄 রিলক চাপুন বা Allow দিন)';
      else coordsEl.textContent = `${loc.lat}, ${loc.lng} (±${loc.accuracy}m • ${loc.plusCode || ''})`;
    };

    if (modalGps) updateCoordsText(modalGps);
    else acquirePortalGpsLocation(9000, { forceFresh: true }).then(updateCoordsText);

    modal.querySelector('#fc-xhn-relock-gps').onclick = async () => {
      coordsEl.textContent = '🔄 পুনরায় লক হচ্ছে...';
      const loc = await acquirePortalGpsLocation(9000, { forceFresh: true });
      updateCoordsText(loc);
    };

    const closeModal = () => { modal.style.display = 'none'; };
    modal.querySelector('#fc-xhn-close').onclick = closeModal;
    modal.querySelector('#fc-xhn-cancel-btn').onclick = closeModal;

    modal.querySelector('#fc-xhn-save-btn').onclick = async () => {
      const lady = modal.querySelector('#fc-xhn-name').value.trim();
      if (!lady) {
        alert('দয়া করে প্রধান নারীর নাম লিখুন!');
        return;
      }
      const hasFreshGps = isFreshPortalGps(modalGps, 300000);
      if (!hasFreshGps) {
        const proceedNoGps = confirm('⚠️ লাইভ জিপিএস সিগন্যাল পাওয়া যায়নি!\n\nGPS পিন ছাড়াই কি বাড়ির নোট সেভ করবেন? (ভুল জায়গায় পিন না বসাতে চাইলে OK দিন, অথবা বাতিল করে 🔄 রিলক চেষ্টা করুন)');
        if (!proceedNoGps) return;
      }
      const rawId = normalizeDigits(modal.querySelector('#fc-xhn-fid').value.trim()).replace(/[^0-9A-Za-z_-]/g, '') || `house_${Date.now()}`;
      const nidOnly = /^\d{10,17}$/.test(rawId) ? rawId : '';
      const phone = normalizeDigits(modal.querySelector('#fc-xhn-phone').value.trim()).replace(/[^0-9]/g, '');
      const notes = modal.querySelector('#fc-xhn-notes').value.trim();

      const issues = [];
      if (modal.querySelector('#fc-xhn-chk-sim').checked) issues.push('sim_not_own_nid');
      if (modal.querySelector('#fc-xhn-chk-brc').checked) issues.push('child_brc_missing');
      if (modal.querySelector('#fc-xhn-chk-nid').checked) issues.push('no_female_nid');
      if (modal.querySelector('#fc-xhn-chk-age').checked) issues.push('female_under_18');
      if (modal.querySelector('#fc-xhn-chk-mem').checked) issues.push('member_doc_missing');

      const isBlocked = issues.includes('no_female_nid') || issues.includes('female_under_18');
      const surveyStatus = isBlocked ? 'INCOMPLETE_BLOCKED' : (issues.length === 0 ? 'COMPLETED' : 'INCOMPLETE_ACTIONABLE');
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const curTimer = getPortalSurveyTimerState() || startPortalSurveyTimer({ docId: rawId, applicantName: lady, startReason: 'house_note_save' });
      const timerStartMs = curTimer?.startedAtMs || nowMs;
      const timerDurationSec = Math.max(0, Math.round((nowMs - timerStartMs) / 1000));
      const timerDurationLabel = formatPortalTimerDurationLabel(timerDurationSec);

      const houseObj = {
        docId: rawId,
        ladyName: lady,
        primary_lady_name_bn: lady,
        nid_number: nidOnly,
        mobile_number: phone,
        contactPhone: phone,
        notes,
        issues,
        survey_status: surveyStatus,
        survey_session_id: curTimer?.sessionId || '',
        survey_started_at: new Date(timerStartMs).toISOString(),
        survey_ended_at: nowIso,
        survey_duration_sec: timerDurationSec,
        survey_duration_label: timerDurationLabel,
        survey_timer_status: 'ended',
        surveyor_id: 'extension_client',
        updated_at: nowIso
      };
      if (hasFreshGps) {
        houseObj.lat = modalGps.lat;
        houseObj.lng = modalGps.lng;
        houseObj.accuracy = modalGps.accuracy || 15;
        houseObj.plusCode = modalGps.plusCode || encodePlusCode(modalGps.lat, modalGps.lng);
      }

      let syncedCloud = false;
      try {
        const fields = {
          lady_name: { stringValue: lady },
          primary_lady_name_bn: { stringValue: lady },
          nid_number: { stringValue: nidOnly },
          mobile_number: { stringValue: phone },
          notes: { stringValue: notes },
          survey_status: { stringValue: surveyStatus },
          survey_session_id: { stringValue: curTimer?.sessionId || '' },
          survey_started_at: { timestampValue: new Date(timerStartMs).toISOString() },
          survey_ended_at: { timestampValue: nowIso },
          survey_duration_sec: { integerValue: String(timerDurationSec) },
          survey_duration_label: { stringValue: timerDurationLabel },
          survey_timer_status: { stringValue: 'ended' },
          updated_at: { timestampValue: nowIso },
          issues: { arrayValue: { values: issues.map(iss => ({ stringValue: iss })) } }
        };
        if (hasFreshGps) {
          fields.lat = { doubleValue: houseObj.lat };
          fields.lng = { doubleValue: houseObj.lng };
          fields.accuracy = { integerValue: String(houseObj.accuracy) };
          fields.plus_code = { stringValue: houseObj.plusCode };
          fields.geo_recorded_at = { timestampValue: new Date(modalGps.timestamp || nowMs).toISOString() };
        }
        const mask = Object.keys(fields).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
        const bodyStr = JSON.stringify({ fields });
        const hRes = await fetchExtApi(HOUSES_API_BASE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            docId: rawId,
            emitRoom: false,
            house: {
              ...houseObj,
              geo_recorded_at: hasFreshGps ? new Date(modalGps.timestamp || nowMs).toISOString() : undefined,
              room_code: roomCode
            }
          })
        }).catch(() => null);
        syncedCloud = Boolean(hRes && hRes.ok);

        sendRoomMessage({
          type: 'survey_house_saved',
          text: `📍 বাড়ি সেভ করা হয়েছে: ${lady} (${isBlocked ? '🔴 ব্লকড' : (issues.length === 0 ? '🟢 সম্পন্ন' : '🟠 সমস্যাযুক্ত')}) • ⏱️ ${timerDurationLabel}`,
          payload: houseObj
        });
        endPortalSurveyTimer('house_note_saved', {
          endedAtMs: nowMs,
          docId: rawId,
          applicantName: lady,
          surveyStatus,
          skipDocPatch: true
        });
      } catch (_) {}

      closeModal();
      showToast(syncedCloud
        ? `📍 ${lady}-এর বাড়ি ম্যাপে সংরক্ষিত হয়েছে! (⏱️ ${timerDurationLabel})`
        : `⚠️ ${lady}-এর বাড়ি ক্লাউডে সিঙ্ক হয়নি — ইন্টারনেট পরীক্ষা করুন`);
    };
  }

  // ==========================================================================
  // ☁️ SMART CLOUD BACKUP & RECOVERY ENGINE (Step 1 to Step 11 Auto-Trace)
  // ==========================================================================
  let lastSavedStepBackupHash = '';
  let smartBackupThrottleTimer = null;
  let isBackingUpSteps = false;

  function safeSetLocalStorage(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch (e) {
      try {
        const backupKeys = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('fc_step_backup_')) backupKeys.push(k);
        }
        if (backupKeys.length > 4) {
          backupKeys.slice(0, Math.ceil(backupKeys.length / 2)).forEach(k => localStorage.removeItem(k));
          localStorage.removeItem('fc_app_v18');
          localStorage.removeItem('fc_app_v15');
          localStorage.setItem(key, val);
        }
      } catch (_) {}
    }
  }

  function extractFullStepsBackupData() {
    const fid = scrapeFamilyId() || lastExtractedData?.family_id || lastExtractedData?.nid_number || '';
    const summary = typeof collectFullFamilyCardSummary === 'function' ? collectFullFamilyCardSummary() : null;
    const tab0 = document.querySelector('[data-family-card-tab="0"]');
    const tab1 = document.querySelector('[data-family-card-tab="1"]');
    const tab2 = document.querySelector('[data-family-card-tab="2"]');
    const tab3 = document.querySelector('[data-family-card-tab="3"]');
    const tab4 = document.querySelector('[data-family-card-tab="4"]');
    const tab5 = document.querySelector('[data-family-card-tab="5"]');
    const tab6 = document.querySelector('[data-family-card-tab="6"]');
    const tab7 = document.querySelector('[data-family-card-tab="7"]');
    const tab9 = document.querySelector('[data-family-card-tab="9"]');
    const tab10 = document.querySelector('[data-family-card-tab="10"]');
    const tab11 = document.querySelector('[data-family-card-tab="11"]');

    const s2State = tab1 ? readStep2FieldState(tab1) : {};
    const s3Media = tab9 ? inspectSection3Media(tab9) : (summary?.s3Media || {});
    const s4Addr = tab2 ? inspectSection4Address(tab2) : (summary?.s4Addr || {});
    const s5Data = inspectSection5Details()?.data || (typeof trackSection5Data === 'function' ? trackSection5Data() : null) || summary?.sec5 || {};
    const s6Bank = typeof inspectSection6Bank === 'function' ? inspectSection6Bank() : {};
    const s7Elig = typeof inspectSection7Eligibility === 'function' ? inspectSection7Eligibility() : {};
    const s8Scan = typeof scanFamilyMembers === 'function' ? scanFamilyMembers() : null;
    const s8Members = Array.isArray(summary?.members)
      ? summary.members
      : (Array.isArray(s8Scan) ? s8Scan : (Array.isArray(s8Scan?.membersDetail) ? s8Scan.membersDetail : []));
    const s9Elems = typeof getSection9MoneyElements === 'function' ? getSection9MoneyElements() : null;
    const s9Money = s9Elems && typeof readCurrentMoneyDistribution === 'function' ? readCurrentMoneyDistribution(s9Elems.fields) : (summary?.s9Dist || {});
    const s10User = typeof inspectSection10EntryUser === 'function' ? inspectSection10EntryUser() : {};
    const c11Consent = typeof inspectSection11Consent === 'function' ? inspectSection11Consent() : {};

    const applicant = summary?.applicant || {};
    const nid = applicant.nid || lastExtractedData?.nid_number || lastExtractedData?.doc_number || fid;

    return {
      familyId: fid || nid || `fc_${Date.now()}`,
      nid: nid || '',
      backupTimestamp: new Date().toISOString(),
      clientTimestampMs: Date.now(),
      backupSource: 'extension_smart_engine',
      gps: lastCapturedHouseGps || null,
      readinessPct: summary?.readinessPct || 0,
      blockers: (summary?.blockers || []).map(b => (typeof b === 'object' ? b.text : b)),

      // Step 1: Verification
      step1: {
        docType: lastExtractedData?.doc_type || 'nid',
        docNumber: nid,
        dob: applicant.dob || lastExtractedData?.dob || '',
        gender: lastExtractedData?.gender || ''
      },

      // Step 2: Personal information
      step2: {
        nameBn: lastExtractedData?.name_bn || applicant.nameBn || '',
        nameEn: lastExtractedData?.name_en || applicant.nameEn || '',
        fatherBn: s2State.fatherBn || applicant.fatherBn || lastExtractedData?.father_name_bn || '',
        fatherEn: s2State.fatherEn || lastExtractedData?.father_name_en || '',
        motherBn: s2State.motherBn || applicant.motherBn || lastExtractedData?.mother_name_bn || '',
        motherEn: s2State.motherEn || lastExtractedData?.mother_name_en || '',
        spouseBn: s2State.spouseBn || lastExtractedData?.spouse_name_bn || '',
        spouseEn: s2State.spouseEn || lastExtractedData?.spouse_name_en || '',
        mobile: s2State.mobile || applicant.mobile || lastExtractedData?.mobile_number || '',
        maritalStatus: s2State.marital || lastExtractedData?.marital_status || 'বিবাহিত',
        religion: s2State.religion || lastExtractedData?.religion || 'ইসলাম'
      },

      // Step 3: Media
      step3: {
        photoUrl: s3Media.photo?.url || s3Media.photoUrl || lastExtractedData?.applicant_photo_url || '',
        signatureUrl: s3Media.signature?.url || s3Media.signatureUrl || lastExtractedData?.signature_url || '',
        houseUrl: s3Media.house?.url || s3Media.houseUrl || lastExtractedData?.house_photo_url || ''
      },

      // Step 4: Address
      step4: {
        village: s4Addr.village || (typeof getSavedAddressConfig === 'function' ? getSavedAddressConfig().village : '') || '',
        postcode: s4Addr.postcode || (typeof getSavedAddressConfig === 'function' ? getSavedAddressConfig().postcode : '') || ''
      },

      // Step 5: Household & Economics
      step5: {
        totalMembers: s5Data.totalCount || 0,
        maleCount: s5Data.maleCount || 0,
        femaleCount: s5Data.femaleCount || 0,
        transCount: s5Data.transCount || 0,
        abroadMale: s5Data.abroadMale || 0,
        abroadFemale: s5Data.abroadFemale || 0,
        abroadTrans: s5Data.abroadTrans || 0,
        socialTraining: s5Data.training || 'না',
        mfsAccount: s5Data.mfsAccount || s5Data.mfs || 'নগদ'
      },

      // Step 6: Bank / MFS
      step6: {
        isBankAccount: Boolean(s6Bank.isBankAccount),
        branchText: s6Bank.branchText || '',
        ownership: s6Bank.ownership || '',
        accountTypeText: s6Bank.elems?.accountTypeText || '',
        bankName: s6Bank.bankName || '',
        accountNumber: s6Bank.accountNumber || ''
      },

      // Step 7: Eligibility Questions
      step7: {
        totalQuestions: s7Elig.totalQuestions || 24,
        filledCount: s7Elig.filledCount || 0,
        roomsVal: s7Elig.roomsVal || ''
      },

      // Step 8: Family Members
      step8_members: (Array.isArray(s8Members) ? s8Members : []).map((m, idx) => ({
        index: idx + 1,
        title: m.title || `সদস্য ${idx + 1}`,
        nameBn: m.nameBn || '',
        nameEn: m.nameEn || '',
        docType: m.docType || 'nid',
        docNum: m.docNum || '',
        dob: m.dob || '',
        relation: m.relation || m.rel || '',
        age: m.age ?? '',
        gender: m.gender || '',
        maritalStatus: m.maritalStatus || '',
        religion: m.religion || '',
        literacy: m.literacy || '',
        education: m.education || '',
        isStudent: m.isStudent || '',
        occupation: m.occupation || '',
        annualIncome: m.annualIncome ?? '',
        govtJob: m.govtJob || '',
        disability: m.disability || '',
        safetyNet: m.safetyNet || '',
        govCardType: m.govCardType || '',
        socialTraining: m.socialTraining || ''
      })),

      // Step 9: Money distribution (2500 BDT)
      step9_money: {
        total: s9Money.total ?? 0,
        food: s9Money.food || 0,
        health: s9Money.health || 0,
        education: s9Money.education || 0,
        income: s9Money.income || 0,
        housing: s9Money.housing || 0,
        clothing: s9Money.clothing || 0,
        debt: s9Money.debt || 0,
        savings: s9Money.savings || 0,
        other: s9Money.other || 0
      },

      // Step 10: Entry User info
      step10_user: {
        filledCount: s10User.filledCount || 0,
        totalFields: s10User.totalFields || 0,
        fields: (s10User.fields || []).map(f => ({ label: f.label, value: f.value }))
      },

      // Step 11: Final declaration
      step11_consent: {
        agreed: Boolean(c11Consent.agreed)
      }
    };
  }

  function updateBackupUIBadge(msg = '', isSuccess = true) {
    const badge1 = document.getElementById('fc-s2-backup-badge');
    const txt = msg || `☁️ ব্যাকআপ: ধাপ ১–১১ ক্লাউডে সংরক্ষিত (${new Date().toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' })})`;

    if (badge1) {
      badge1.textContent = txt;
      badge1.style.background = isSuccess ? '#dcfce7' : '#fffbeb';
      badge1.style.color = isSuccess ? '#15803d' : '#92400e';
    }
  }

  function getPrimaryApplicantNid(backupData = null) {
    let domNid = '';
    try {
      const tab0 = document.querySelector('[data-family-card-tab="0"]');
      if (tab0) {
        const entries = collectTabFieldEntries(tab0);
        domNid = findEntryByKeywords(entries, FC_FIELD_SPECS.docNid)?.value || findEntryByKeywords(entries, FC_FIELD_SPECS.docBrc)?.value || '';
      }
    } catch (_) {}
    const candidates = [
      domNid,
      backupData?.nid,
      backupData?.step1?.nid,
      backupData?.step1?.docNumber,
      lastExtractedData?.nid_number,
      lastExtractedData?.birth_reg_no,
      lastExtractedData?.doc_number
    ];
    for (const c of candidates) {
      const d = normalizeDigits(String(c || '')).replace(/[^0-9]/g, '');
      if (d.length === 10 || d.length === 13 || d.length === 17) return d;
    }
    return '';
  }

  async function restoreSurveyBackupByNid(rawNid, opts = {}) {
    const nid = normalizeDigits(String(rawNid || '')).replace(/[^0-9]/g, '');
    if (!/^(?:\d{10}|\d{13}|\d{17})$/.test(nid)) {
      return { ok: false, nid, error: 'সঠিক ১০, ১৩ বা ১৭ ডিজিটের NID / BRC নম্বর দিন।' };
    }
    const candidates = [];
    const parseTs = (b) => Date.parse(b?.backupTimestamp || '') || Number(b?.clientTimestampMs || 0) || 0;
    const localRaw = localStorage.getItem(`fc_nid_backup_${nid}`) || localStorage.getItem(`fc_step_backup_${nid}`);
    if (localRaw) {
      try {
        const b = JSON.parse(localRaw);
        if (b) candidates.push({ backup: b, source: 'LocalCache', ts: parseTs(b) });
      } catch (_) {}
    }
    try {
      const idbList = typeof listOfflineBackupsFromIdb === 'function' ? await listOfflineBackupsFromIdb() : [];
      for (const row of idbList) {
        const jsonStr = row?.fields?.latest_backup_json?.stringValue;
        const rowNid = normalizeDigits(row?.fields?.nid_number?.stringValue || '').replace(/[^0-9]/g, '');
        if (jsonStr && (row.fid === nid || row.fid === `nid_${nid}` || rowNid === nid)) {
          const b = JSON.parse(jsonStr);
          if (b) candidates.push({ backup: b, source: 'IndexedDB', ts: parseTs(b) || Number(row.queuedAt || 0) });
        }
      }
    } catch (_) {}
    if (navigator.onLine !== false && typeof callExtAppsApi === 'function') {
      try {
        const res = await callExtAppsApi(`?nid=${encodeURIComponent(nid)}`);
        const app = res?.json?.application || res?.json?.applications?.[0];
        if (app && app.payload) {
          const b = {
            nid,
            familyId: app.govFamilyId || app.appId || '',
            step1: app.payload.step1 || {},
            step2: app.payload.step2 || {},
            step4: app.payload.step4 || {},
            step5: app.payload.step5 || {},
            step6: app.payload.step6 || {},
            step8_members: app.payload.step9_members || [],
            step9_money: app.payload.step10_money || {},
            backupTimestamp: app.updatedAtMs ? new Date(Number(app.updatedAtMs)).toISOString() : new Date().toISOString(),
            clientTimestampMs: Number(app.updatedAtMs || 0)
          };
          candidates.push({ backup: b, source: 'QueueDB', ts: parseTs(b) });
        }
      } catch (_) {}
    }
    if (navigator.onLine !== false) {
      try {
        const ac = new AbortController();
        const tm = setTimeout(() => ac.abort(), 7000);
        const resp = await fetchExtApi(`${CARDS_API_BASE}?nid=${encodeURIComponent(nid)}`, { cache: 'no-store', signal: ac.signal });
        clearTimeout(tm);
        if (resp.ok) {
          const j = await resp.json().catch(() => null);
          if (j && j.latestBackup) {
            candidates.push({ backup: j.latestBackup, source: 'CloudCardAPI', ts: parseTs(j.latestBackup) });
          }
        }
      } catch (_) {}
    }
    candidates.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const best = candidates[0] || null;
    const backup = best ? best.backup : null;
    const source = best ? best.source : '';
    if (!backup) return { ok: false, nid, error: 'এই NID নম্বরের জন্য কোনো ব্যাকআপ পাওয়া যায়নি।' };
    safeSetLocalStorage(`fc_nid_backup_${nid}`, JSON.stringify(backup));
    if (backup.familyId) safeSetLocalStorage(`fc_step_backup_${backup.familyId}`, JSON.stringify(backup));
    const s1 = backup.step1 || {};
    const s2 = backup.step2 || {};
    const isBrc = (s1.docType || 'nid') === 'birth_certificate';
    lastExtractedData = {
      ...(lastExtractedData || {}),
      family_id: backup.familyId || scrapeFamilyId() || '',
      doc_type: isBrc ? 'birth_certificate' : 'nid',
      doc_number: nid,
      nid_number: isBrc ? '' : nid,
      birth_reg_no: isBrc ? nid : '',
      dob: s1.dob || lastExtractedData?.dob || '',
      gender: s1.gender || lastExtractedData?.gender || '',
      name_bn: s2.nameBn || lastExtractedData?.name_bn || '',
      name_en: s2.nameEn || lastExtractedData?.name_en || '',
      father_name_bn: s2.fatherBn || lastExtractedData?.father_name_bn || '',
      father_name_en: s2.fatherEn || lastExtractedData?.father_name_en || '',
      mother_name_bn: s2.motherBn || lastExtractedData?.mother_name_bn || '',
      mother_name_en: s2.motherEn || lastExtractedData?.mother_name_en || '',
      spouse_name_bn: s2.spouseBn || lastExtractedData?.spouse_name_bn || '',
      spouse_name_en: s2.spouseEn || lastExtractedData?.spouse_name_en || '',
      marital_status: s2.maritalStatus || lastExtractedData?.marital_status || '',
      religion: s2.religion || lastExtractedData?.religion || '',
      mobile_number: s2.mobile || lastExtractedData?.mobile_number || ''
    };
    if (Array.isArray(backup.step8_members) && backup.step8_members.length > 0 && typeof savePreloadedFamilyMembers === 'function') {
      const depOnly = backup.step8_members.filter((m) => m && m.relation !== 'নিজে' && m.relation !== 'নিজ' && normalizeDigits(m.docNum || '').replace(/[^0-9]/g, '') !== nid);
      if (depOnly.length > 0) savePreloadedFamilyMembers(depOnly);
    }
    if (opts.applyNow !== false && typeof fillFormFields === 'function') {
      try { await fillFormFields(lastExtractedData, { overwriteExisting: false }); } catch (_) {}
      showToast(`✅ NID (${nid}) থেকে ব্যাকআপ রিস্টোর সম্পন্ন (${source})!`);
    }
    return { ok: true, nid, source, backup };
  }

  async function triggerSmartCloudBackup(reason = 'auto', force = false) {
    if (isBackingUpSteps && !force) return;
    const backupData = extractFullStepsBackupData();
    const primaryNid = getPrimaryApplicantNid(backupData);
    const fid = backupData.familyId || primaryNid || backupData.nid;
    if (!fid || fid === 'fc_' || fid.length < 4) return;
    if (primaryNid && !backupData.nid) backupData.nid = primaryNid;

    const sigObj = {
      fid, primaryNid,
      s1: backupData.step1, s2: backupData.step2, s3: backupData.step3,
      s4: backupData.step4, s5: backupData.step5, s6: backupData.step6,
      s7: backupData.step7, s8: backupData.step8_members, s9: backupData.step9_money,
      s11: backupData.step11_consent, readiness: backupData.readinessPct
    };
    const sig = JSON.stringify(sigObj);
    if (!force && sig === lastSavedStepBackupHash) return;
    lastSavedStepBackupHash = sig;

    isBackingUpSteps = true;
    let pendingFields = null;
    try {
      // 1. Always save locally first under both familyId AND primary NID
      const serialized = JSON.stringify(backupData);
      const safeCloudJson = serialized.length > 260000
        ? JSON.stringify({ ...backupData, step10_user: undefined, _truncated: true }).slice(0, 260000)
        : serialized;
      safeSetLocalStorage(`fc_step_backup_${fid}`, serialized);
      if (primaryNid) safeSetLocalStorage(`fc_nid_backup_${primaryNid}`, serialized);
      safeSetLocalStorage('fc_last_backup_meta', JSON.stringify({
        fid,
        nid: primaryNid || '',
        ladyName: backupData.step2.nameBn || '',
        timestamp: backupData.backupTimestamp,
        readiness: backupData.readinessPct
      }));

      // 2. Prepare structured Firestore root fields (omit blank strings so partial syncs never erase verified fields)
      const cleanFid = normalizeDigits(fid).replace(/[^0-9A-Za-z_-]/g, '');
      if (!cleanFid) return false;
      const s2 = backupData.step2;
      const s5 = backupData.step5;
      const s9 = backupData.step9_money;

      const fields = {
        family_id: { stringValue: cleanFid },
        marital_status: { stringValue: s2.maritalStatus || 'বিবাহিত' },
        religion: { stringValue: s2.religion || 'ইসলাম' },
        section5_total_declared: { integerValue: String(s5.totalMembers || 0) },
        section5_male_declared: { integerValue: String(s5.maleCount || 0) },
        section5_female_declared: { integerValue: String(s5.femaleCount || 0) },
        section5_trans_declared: { integerValue: String(s5.transCount || 0) },
        section5_mfs_account: { stringValue: s5.mfsAccount || 'নগদ' },
        money_total: { integerValue: String(s9.total ?? 0) },
        money_food: { integerValue: String(s9.food || 0) },
        money_health: { integerValue: String(s9.health || 0) },
        money_education: { integerValue: String(s9.education || 0) },
        money_income: { integerValue: String(s9.income || 0) },
        money_housing: { integerValue: String(s9.housing || 0) },
        money_clothing: { integerValue: String(s9.clothing || 0) },
        money_debt: { integerValue: String(s9.debt || 0) },
        money_savings: { integerValue: String(s9.savings || 0) },
        summary_readiness_pct: { integerValue: String(backupData.readinessPct || 0) },
        summary_member_count: { integerValue: String(backupData.step8_members.length || 0) },
        backup_reason: { stringValue: String(reason || 'auto') },
        backup_timestamp: { timestampValue: backupData.backupTimestamp },
        latest_backup_json: { stringValue: safeCloudJson }
      };
      const optBackupStrs = {
        nid_number: primaryNid || '',
        name_bn: s2.nameBn || '',
        name_en: s2.nameEn || '',
        dob: backupData.step1.dob || '',
        gender: backupData.step1.gender || '',
        father_name_bn: s2.fatherBn || '',
        father_name_en: s2.fatherEn || '',
        mother_name_bn: s2.motherBn || '',
        mother_name_en: s2.motherEn || '',
        spouse_name_bn: s2.spouseBn || '',
        spouse_name_en: s2.spouseEn || '',
        mobile_number: s2.mobile || '',
        village: backupData.step4.village || '',
        postcode: backupData.step4.postcode || ''
      };
      for (const [k, v] of Object.entries(optBackupStrs)) {
        if (String(v || '').trim()) fields[k] = { stringValue: String(v).trim() };
      }

      if (backupData.gps && typeof backupData.gps.lat === 'number' && Number.isFinite(backupData.gps.lat)) {
        fields.lat = { doubleValue: backupData.gps.lat };
        fields.lng = { doubleValue: backupData.gps.lng };
        fields.accuracy = { integerValue: String(Math.round(Number(backupData.gps.accuracy) || 10)) };
        if (backupData.gps.plusCode) fields.plus_code = { stringValue: backupData.gps.plusCode };
        fields.geo_recorded_at = { timestampValue: new Date(backupData.gps.timestamp || Date.now()).toISOString() };
      }

      if (backupData.readinessPct >= 85 && backupData.blockers.length === 0) {
        fields.survey_status = { stringValue: 'COMPLETED' };
      }
      pendingFields = fields;

      // Quota-safe mode: keep instant local browser backup by default; only POST /api/v2/cards on explicit manual cloud backup
      if (reason !== 'manual_cloud_backup') {
        updateBackupUIBadge('💾 লোকাল ব্যাকআপ সংরক্ষিত ✅');
        return true;
      }

      const ac = new AbortController();
      const tm = setTimeout(() => ac.abort(), 8500);

      const resp = await fetchExtApi(CARDS_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fid: cleanFid,
          familyId: cleanFid,
          nid: primaryNid || '',
          backup: backupData,
          latestBackupJson: safeCloudJson,
          fields,
          snapshot: false
        }),
        signal: ac.signal
      });
      clearTimeout(tm);

      if (resp.ok) {
        updateBackupUIBadge();
        return true;
      } else {
        queueOfflineBackup(cleanFid, fields);
        updateBackupUIBadge('☁️ ব্যাকআপ: অফলাইনে সংরক্ষিত (সংযোগ পেলে ক্লাউডে যাবে)', false);
        return false;
      }
    } catch (err) {
      console.warn('[SmartCloudBackup] Network fallback notice:', err.message);
      const fallbackFid = normalizeDigits(fid).replace(/[^0-9A-Za-z_-]/g, '');
      if (fallbackFid) {
        queueOfflineBackup(fallbackFid, pendingFields || {
          family_id: { stringValue: fallbackFid },
          ...(primaryNid ? { nid_number: { stringValue: primaryNid } } : {}),
          backup_reason: { stringValue: String(reason || 'auto') },
          backup_timestamp: { timestampValue: backupData.backupTimestamp },
          latest_backup_json: { stringValue: JSON.stringify(backupData).slice(0, 260000) }
        });
      }
      updateBackupUIBadge('☁️ ব্যাকআপ: অফলাইনে সংরক্ষিত', false);
      return false;
    } finally {
      isBackingUpSteps = false;
    }
  }

  // --- HIGH-VOLUME OFFLINE IMAGE & BACKUP CACHE (IndexedDB) + OCR ANALYTICS + BATCH MEMBER MODAL ---
  const FC_OFFLINE_IDB_NAME = 'fc_offline_idb_v1';
  const FC_OFFLINE_IDB_VERSION = 1;
  const FC_MAX_OFFLINE_IMAGES = 60;
  const FC_OCR_ANALYTICS_KEY = 'fc_ocr_analytics_v1';
  const FC_OCR_COMPARE_FIELDS = ['name_bn', 'name_en', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn', 'doc_number', 'dob'];
  let fcOfflineDbPromise = null;

  function openFcOfflineDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (fcOfflineDbPromise) return fcOfflineDbPromise;
    fcOfflineDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(FC_OFFLINE_IDB_NAME, FC_OFFLINE_IDB_VERSION);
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
          db.onversionchange = () => {
            try { db.close(); } catch (_) {}
            fcOfflineDbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => { fcOfflineDbPromise = null; resolve(null); };
        req.onblocked = () => { fcOfflineDbPromise = null; resolve(null); };
      } catch (_) {
        fcOfflineDbPromise = null;
        resolve(null);
      }
    });
    return fcOfflineDbPromise;
  }

  function makeCompactOfflineThumb(dataUrl, maxWidth = 420) {
    const raw = String(dataUrl || '');
    if (!raw || raw.startsWith('data:application/pdf') || typeof document === 'undefined') {
      return Promise.resolve(raw.startsWith('data:image/') ? raw.slice(0, 120000) : '');
    }
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            let w = img.width || maxWidth;
            let h = img.height || Math.round(maxWidth * 0.65);
            if (w > maxWidth) {
              h = Math.max(1, Math.round((h * maxWidth) / w));
              w = maxWidth;
            }
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            resolve(canvas.toDataURL('image/jpeg', 0.78));
          } catch (_) {
            resolve(raw.slice(0, 120000));
          }
        };
        img.onerror = () => resolve('');
        img.src = raw;
      } catch (_) {
        resolve('');
      }
    });
  }

  function buildOfflineScanImageKey(fid, docNum, fallbackName = '') {
    const cleanFid = String(fid || 'default').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'default';
    const cleanDoc = normalizeDigits(String(docNum || '')).replace(/[^0-9]/g, '');
    const slug = String(fallbackName || '').trim().toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]+/g, '_').slice(0, 28);
    return `img_${cleanFid}_${cleanDoc || slug || 'scan'}`;
  }

  async function saveOfflineScanImage(entry = {}) {
    const db = await openFcOfflineDb();
    if (!db || !entry.dataUrl) return null;
    try {
      const thumbUrl = entry.thumbUrl || await makeCompactOfflineThumb(entry.dataUrl, 420);
      const docClean = normalizeDigits(String(entry.docNum || '')).replace(/[^0-9]/g, '');
      const key = entry.key || buildOfflineScanImageKey(entry.fid, docClean, entry.memberName);
      const record = {
        key,
        fid: String(entry.fid || 'default'),
        docNum: docClean,
        targetType: String(entry.targetType || 'applicant'),
        memberName: String(entry.memberName || ''),
        relation: String(entry.relation || ''),
        ocrProvider: String(entry.ocrProvider || ''),
        thumbUrl: thumbUrl || '',
        dataUrl: String(entry.dataUrl || '').slice(0, 420000),
        createdAtMs: Number(entry.ts || Date.now())
      };
      await new Promise((resolve) => {
        const tx = db.transaction('scan_images', 'readwrite');
        tx.objectStore('scan_images').put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
      await new Promise((resolve) => {
        const tx = db.transaction('scan_images', 'readwrite');
        const store = tx.objectStore('scan_images');
        const req = store.getAll();
        req.onsuccess = () => {
          const all = Array.isArray(req.result) ? req.result : [];
          if (all.length > FC_MAX_OFFLINE_IMAGES) {
            all.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
            for (const old of all.slice(0, all.length - FC_MAX_OFFLINE_IMAGES)) store.delete(old.key);
          }
          resolve(true);
        };
        req.onerror = () => resolve(false);
      });
      return record;
    } catch (_) {
      return null;
    }
  }

  async function listOfflineScanImages(fid = '') {
    const db = await openFcOfflineDb();
    if (!db) return [];
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction('scan_images', 'readonly');
        const req = tx.objectStore('scan_images').getAll();
        req.onsuccess = () => {
          const all = Array.isArray(req.result) ? req.result : [];
          const cleanFid = String(fid || '').trim();
          const filtered = cleanFid ? all.filter(x => x.fid === cleanFid || x.fid === 'default') : all;
          resolve(filtered.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)));
        };
        req.onerror = () => resolve([]);
      });
    } catch (_) {
      return [];
    }
  }

  async function findOfflineScanImageForMember(member, fid = '') {
    const all = await listOfflineScanImages('');
    if (!all.length || !member) return null;
    const mDoc = normalizeDigits(String(member.docNum || '')).replace(/[^0-9]/g, '');
    const mName = normalizeBn(String(member.nameBn || member.nameEn || '')).toLowerCase();
    if (mDoc) {
      const byDoc = all.find(x => x.docNum && x.docNum === mDoc);
      if (byDoc) return byDoc;
    }
    if (mName) {
      const byName = all.find(x => (!fid || x.fid === fid || x.fid === 'default') && normalizeBn(x.memberName || '').toLowerCase() === mName);
      if (byName) return byName;
    }
    return null;
  }

  async function saveOfflineBackupToIdb(fid, fields) {
    const db = await openFcOfflineDb();
    if (!db || !fid) return false;
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readwrite');
        tx.objectStore('offline_backups').put({ fid, fields, queuedAt: Date.now() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function listOfflineBackupsFromIdb() {
    const db = await openFcOfflineDb();
    if (!db) return [];
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readonly');
        const req = tx.objectStore('offline_backups').getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch (_) {
        resolve([]);
      }
    });
  }

  async function removeOfflineBackupFromIdb(fid) {
    const db = await openFcOfflineDb();
    if (!db || !fid) return false;
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction('offline_backups', 'readwrite');
        tx.objectStore('offline_backups').delete(fid);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function getOfflineCacheStats() {
    const imgs = await listOfflineScanImages('');
    const idbBackups = await listOfflineBackupsFromIdb();
    const lsBackups = safeJsonParse(localStorage.getItem('fc_offline_backup_queue'), []) || [];
    const ids = new Set([
      ...idbBackups.map(b => b.fid).filter(Boolean),
      ...(Array.isArray(lsBackups) ? lsBackups.map(b => b.fid).filter(Boolean) : [])
    ]);
    return { imageCount: imgs.length, backupCount: ids.size, maxImages: FC_MAX_OFFLINE_IMAGES };
  }

  async function refreshExtOfflineCacheUi() {
    const st = await getOfflineCacheStats();
    const el = document.getElementById('fc-modal-idb-count');
    if (el) el.textContent = toBnDigits(st.imageCount);
  }

  function getLocalDayKey(ts = Date.now()) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function rememberOcrSnapshot(ocrData, keyOverride = '') {
    if (!ocrData || typeof ocrData !== 'object' || typeof window === 'undefined') return null;
    if (!window.__fcOcrSnapshots) window.__fcOcrSnapshots = {};
    const docNum = normalizeDigits(String(keyOverride || ocrData.doc_number || ocrData.nid_number || ocrData.birth_reg_no || '')).replace(/[^0-9]/g, '');
    const snap = {
      name_bn: String(ocrData.name_bn || '').trim(),
      name_en: String(ocrData.name_en || '').trim().toUpperCase(),
      father_name_bn: String(ocrData.father_name_bn || '').trim(),
      mother_name_bn: String(ocrData.mother_name_bn || '').trim(),
      spouse_name_bn: String(ocrData.spouse_name_bn || '').trim(),
      doc_number: docNum,
      dob: standardizeDate(ocrData.dob || ''),
      ocr_model_used: String(ocrData.ocr_model_used || ''),
      had_warnings: Boolean(ocrData.needs_review || (Array.isArray(ocrData.ocr_warnings) && ocrData.ocr_warnings.length > 0)),
      capturedAtMs: Date.now()
    };
    if (docNum) window.__fcOcrSnapshots[docNum] = snap;
    window.__fcOcrSnapshots.__latest = snap;
    return snap;
  }

  function computeOcrCorrectionStats(snapshot, currentObj = {}) {
    if (!snapshot || typeof snapshot !== 'object') {
      return { ocrModel: '', totalFields: FC_OCR_COMPARE_FIELDS.length, correctedCount: 0, correctedFields: [], wasCleanOcr: true, hadWarnings: false };
    }
    const normVal = (field, val) => {
      const raw = String(val || '').trim();
      if (!raw) return '';
      if (field === 'doc_number') return normalizeDigits(raw).replace(/[^0-9]/g, '');
      if (field === 'dob') return standardizeDate(raw);
      if (field === 'name_en') return raw.toUpperCase().replace(/\s+/g, ' ');
      return normalizeBn(raw);
    };
    const correctedFields = [];
    for (const f of FC_OCR_COMPARE_FIELDS) {
      const a = normVal(f, snapshot[f]);
      const b = normVal(f, currentObj[f]);
      if (a && b && a !== b) correctedFields.push(f);
    }
    return {
      ocrModel: String(snapshot.ocr_model_used || ''),
      totalFields: FC_OCR_COMPARE_FIELDS.length,
      correctedCount: correctedFields.length,
      correctedFields,
      wasCleanOcr: correctedFields.length === 0 && !snapshot.had_warnings,
      hadWarnings: Boolean(snapshot.had_warnings)
    };
  }

  function recordOcrAnalyticsEvent(evt = {}) {
    try {
      const store = safeJsonParse(localStorage.getItem(FC_OCR_ANALYTICS_KEY), null) || { byDay: {}, events: [] };
      const ts = Number(evt.ts || Date.now());
      const dayKey = String(evt.dayKey || getLocalDayKey(ts));
      const cName = String(evt.collectorName || 'অপারেটর (এক্সটেনশন)').trim() || 'অপারেটর (এক্সটেনশন)';
      const corrFields = Array.isArray(evt.correctedFields) ? evt.correctedFields.filter(Boolean) : [];
      const isCorrectionUpdate = evt.mode === 'correction';
      if (!store.byDay[dayKey]) store.byDay[dayKey] = { totalScans: 0, cleanScans: 0, correctedScans: 0, byCollector: {}, fieldCorrections: {} };
      const dRec = store.byDay[dayKey];
      if (!dRec.byCollector[cName]) dRec.byCollector[cName] = { scans: 0, clean: 0, corrected: 0, totalCorrFields: 0, fields: {} };
      const cRec = dRec.byCollector[cName];
      if (!isCorrectionUpdate) {
        dRec.totalScans += 1;
        cRec.scans += 1;
        if (!evt.hadWarnings && corrFields.length === 0) { dRec.cleanScans += 1; cRec.clean += 1; }
      }
      if (corrFields.length > 0) {
        dRec.correctedScans += 1;
        cRec.corrected += 1;
        cRec.totalCorrFields += corrFields.length;
        for (const f of corrFields) {
          dRec.fieldCorrections[f] = (dRec.fieldCorrections[f] || 0) + 1;
          cRec.fields[f] = (cRec.fields[f] || 0) + 1;
        }
      }
      store.events.unshift({ dayKey, collectorName: cName, docNum: String(evt.docNum || ''), targetType: String(evt.targetType || 'applicant'), ocrModel: String(evt.ocrModel || ''), correctedFields: corrFields, hadWarnings: Boolean(evt.hadWarnings), ts });
      store.events = store.events.slice(0, 60);
      const dayKeys = Object.keys(store.byDay).sort().reverse();
      if (dayKeys.length > 14) { for (const k of dayKeys.slice(14)) delete store.byDay[k]; }
      localStorage.setItem(FC_OCR_ANALYTICS_KEY, JSON.stringify(store));
      return store;
    } catch (_) {
      return null;
    }
  }

  function getOcrAnalyticsReport(dayKeyOverride = '') {
    const store = safeJsonParse(localStorage.getItem(FC_OCR_ANALYTICS_KEY), null) || { byDay: {}, events: [] };
    const todayKey = dayKeyOverride || getLocalDayKey();
    const today = store.byDay[todayKey] || { totalScans: 0, cleanScans: 0, correctedScans: 0, byCollector: {}, fieldCorrections: {} };
    let totalScans = 0, cleanScans = 0, correctedScans = 0;
    const overallFields = {};
    for (const d of Object.values(store.byDay)) {
      totalScans += (d.totalScans || 0);
      cleanScans += (d.cleanScans || 0);
      correctedScans += (d.correctedScans || 0);
      for (const [f, n] of Object.entries(d.fieldCorrections || {})) overallFields[f] = (overallFields[f] || 0) + n;
    }
    return {
      todayKey,
      today,
      totalScans,
      cleanScans,
      correctedScans,
      accuracyPct: totalScans > 0 ? Math.round((cleanScans / totalScans) * 100) : 100,
      topFields: Object.entries(overallFields).sort((a, b) => b[1] - a[1]).slice(0, 5)
    };
  }

  const FC_LEARNED_CORR_KEY = 'fc_learned_corrections_v1';
  function loadLearnedCorrectionsMap() {
    try {
      const m = safeJsonParse(localStorage.getItem(FC_LEARNED_CORR_KEY), {});
      return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
    } catch (_) { return {}; }
  }
  function applyLearnedOcrCorrections(data) {
    if (!data || typeof data !== 'object') return data;
    const store = loadLearnedCorrectionsMap();
    const activeRules = Object.entries(store).filter(([, rec]) => rec && rec.right && Number(rec.count || 0) >= 2);
    if (!activeRules.length) return data;
    for (const k of ['name_bn', 'father_name_bn', 'mother_name_bn', 'spouse_name_bn', 'name_en']) {
      const before = String(data[k] || '').trim();
      if (!before) continue;
      let s = before;
      for (const [wrong, rec] of activeRules) {
        if (s === wrong) { s = rec.right; break; }
        if (s.includes(wrong)) {
          s = s.split(/\s+/).map(w => (w === wrong ? rec.right : w)).join(' ');
        }
      }
      if (s && s !== before) data[k] = s;
    }
    return data;
  }
  function validateFamilyConsistency(membersList = [], applicantSignals = {}) {
    const issues = [];
    if (!Array.isArray(membersList) || !membersList.length) return issues;
    const appAge = Number(applicantSignals.age || (applicantSignals.dob && typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(applicantSignals.dob, '') : NaN));
    membersList.forEach((m, idx) => {
      const num = toBnDigits(idx + 2);
      const mAge = Number(m.age || (m.dob && typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(m.dob, '') : NaN));
      const rel = normalizeBn(m.relation || '');
      if (Number.isFinite(appAge) && Number.isFinite(mAge)) {
        if ((rel === 'পুত্র' || rel === 'কন্যা') && (appAge - mAge < 12)) issues.push(`সদস্য ${num} (${m.nameBn || rel}): বয়সের পার্থক্য ১২ বছরের কম।`);
        if ((rel === 'পিতা' || rel === 'মাতা') && (mAge - appAge < 12)) issues.push(`সদস্য ${num} (${m.nameBn || rel}): পিতা/মাতার বয়স ১২+ বছর বেশি হওয়া উচিত।`);
      }
      if (Number.isFinite(mAge) && mAge < 14 && (m.maritalStatus === 'বিবাহিত' || Number(m.annualIncome || 0) > 10000)) {
        issues.push(`সদস্য ${num}: বয়স ${toBnDigits(mAge)} — বৈবাহিক অবস্থা/আয় যাচাই করুন।`);
      }
    });
    return issues;
  }

  function renderExtAnalyticsCard() {
    const el = document.getElementById('fc-modal-analytics-card');
    if (!el) return;
    const rep = getOcrAnalyticsReport();
    const learnedCnt = Object.values(loadLearnedCorrectionsMap()).filter(r => Number(r?.count || 0) >= 2).length;
    const topStr = rep.topFields.length
      ? rep.topFields.map(([f, n]) => `${f}(${toBnDigits(n)})`).join(', ')
      : 'সব সঠিক ✅';
    el.innerHTML = `📊 <b>দৈনিক OCR অ্যানালিটিক্স:</b> আজ <b>${toBnDigits(rep.today.totalScans || 0)}</b> স্ক্যান • মোট <b>${toBnDigits(rep.totalScans)}</b> • নির্ভুল: <b>${toBnDigits(rep.accuracyPct)}%</b> • 🧠 শেখা: <b>${toBnDigits(learnedCnt)}</b> • সংশোধিত: ${escapeHtml(topStr)}`;
  }

  async function openPreloadedMembersModal() {
    let mModal = document.getElementById('fc-ext-members-modal');
    if (mModal) mModal.remove();
    mModal = document.createElement('div');
    mModal.id = 'fc-ext-members-modal';
    mModal.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,0.72);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans Bengali",sans-serif;';
    document.body.appendChild(mModal);

    let draftList = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers().map(m => ({ ...m })) : [];
    const curFid = (typeof scrapeFamilyId === 'function' ? scrapeFamilyId() : '') || '';
    const mainInfo = typeof buildMainApplicantPreloadedMember === 'function' ? buildMainApplicantPreloadedMember({}) : {};
    const relOpts = ['পিতা', 'মাতা', 'স্বামী', 'পুত্র', 'কন্যা', 'দাদা', 'দাদী', 'ভাই', 'বোন', 'শ্বশুর', 'শ্বাশুড়ি', 'দেবর', 'ননদ', 'ছেলের বউ', 'নাতি', 'নাতিন', 'জামাতা', 'বেতনভুক্ত গৃহকর্মী', 'অন্যান্য আত্মীয়', 'অনাত্মীয়'];
    const eduOpts = ['নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি', 'প্রাথমিক', 'মাধ্যমিক', 'উচ্চ মাধ্যমিক', 'স্নাতক', 'ছাত্র/ছাত্রী'];
    const govCardOpts = ['সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)', 'টিসিবি কার্ড', 'উপবৃত্তি কার্ড (শিক্ষা)', 'বয়স্ক ভাতা', 'বিধবা ভাতা', 'প্রতিবন্ধী ভাতা', 'ভিজিএফ / খাদ্য সহায়তা'];
    const thumbMap = {};

    async function loadThumbs() {
      for (let i = 0; i < draftList.length; i++) {
        const imgRec = await findOfflineScanImageForMember(draftList[i], curFid);
        if (imgRec && (imgRec.thumbUrl || imgRec.dataUrl)) {
          thumbMap[i] = imgRec.thumbUrl || imgRec.dataUrl;
          const imgEl = mModal.querySelector(`[data-ext-thumb="${i}"]`);
          if (imgEl) { imgEl.src = thumbMap[i]; imgEl.style.display = 'block'; }
        }
      }
    }

    function renderModal() {
      const metrics = typeof deriveStepMetricsFromPreloadedMembers === 'function'
        ? deriveStepMetricsFromPreloadedMembers(draftList)
        : { totalMembers: draftList.length + 1, maleCount: 0, femaleCount: 0, transCount: 0, minorCount: 0, anySafetyNet: false };
      const dupIndices = new Set();
      for (let i = 0; i < draftList.length; i++) {
        for (let j = i + 1; j < draftList.length; j++) {
          const a = draftList[i], b = draftList[j];
          const sameDoc = a.docNum && b.docNum && (typeof docVariantsOverlap === 'function' ? docVariantsOverlap(a.docNum, a.dob, b.docNum, b.dob) : a.docNum === b.docNum);
          const sameId = (a.nameBn || a.nameEn) && (b.nameBn || b.nameEn) && a.dob && b.dob && a.dob === b.dob && typeof isSamePersonName === 'function' && isSamePersonName(a.nameBn, b.nameBn, a.nameEn, b.nameEn);
          if (sameDoc || sameId) { dupIndices.add(i); dupIndices.add(j); }
        }
      }
      const appSigs = typeof getApplicantProfileSignals === 'function' ? getApplicantProfileSignals() : {};
      const cIssues = validateFamilyConsistency(draftList, appSigs);
      const cWarnHtml = cIssues.length
        ? `<div style="padding:7px 10px;border-radius:8px;background:#fffbeb;border:1.5px solid #f59e0b;color:#92400e;font-size:11px;font-weight:700;">⚠️ পারিবারিক সতর্কতা: ${cIssues.map(w => escapeHtml(w)).join(' • ')}</div>`
        : '';
      const mkOpts = (opts, cur) => opts.concat(cur && !opts.includes(cur) ? [cur] : []).map(v => `<option value="${escapeHtml(v)}" ${v === cur ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('');
      const inpStyle = 'width:100%;padding:5px 7px;border-radius:7px;border:1.5px solid #cbd5e1;font-size:11.5px;font-weight:600;color:#0f172a;background:#fff;box-sizing:border-box;';
      const lblStyle = 'display:block;font-size:10px;font-weight:700;color:#475569;margin-bottom:2px;';
      const cardsHtml = draftList.length === 0
        ? '<div style="text-align:center;padding:18px;background:#fff;border:1.5px dashed #94a3b8;border-radius:10px;color:#475569;font-size:12px;">এখনো কোনো সদস্য ২+ যোগ করা হয়নি।</div>'
        : draftList.map((m, idx) => {
            const isSafety = m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা';
            const isDup = dupIndices.has(idx);
            return `<div style="background:${isDup ? '#fef2f2' : '#fff'};border:1.5px solid ${isDup ? '#ef4444' : '#cbd5e1'};border-left:4px solid ${isDup ? '#dc2626' : '#0d9488'};border-radius:11px;padding:10px 11px;display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                <div style="display:flex;gap:9px;align-items:center;">
                  <img data-ext-thumb="${idx}" src="${escapeHtml(thumbMap[idx] || '')}" style="display:${thumbMap[idx] ? 'block' : 'none'};width:68px;height:46px;border-radius:6px;object-fit:cover;border:1.5px solid #cbd5e1;cursor:pointer;" />
                  <div>
                    <div style="font-weight:800;color:#0f172a;font-size:12.5px;">সদস্য ${toBnDigits(idx + 2)}: ${escapeHtml(m.nameBn || m.nameEn || '(নতুন)')} ${isDup ? '<span style="color:#dc2626;">🚫 ডুপ্লিকেট</span>' : ''}</div>
                    <div style="font-size:10.5px;color:#475569;">${escapeHtml(m.relation || 'অন্যান্য')} • ${m.docNum ? `ID: ${escapeHtml(m.docNum)}` : 'নম্বর নেই'}</div>
                  </div>
                </div>
                <div style="display:flex;gap:5px;">
                  <button type="button" data-epm-rescan="${idx}" style="border:none;border-radius:6px;padding:4px 8px;font-size:10.5px;font-weight:700;background:#d97706;color:#fff;cursor:pointer;">🔄 রিস্ক্যান</button>
                  <button type="button" data-epm-del="${idx}" style="border:none;border-radius:6px;padding:4px 8px;font-size:10.5px;font-weight:700;background:#dc2626;color:#fff;cursor:pointer;">✕ মুছুন</button>
                </div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:7px;">
                <div><label style="${lblStyle}">সম্পর্ক*</label><select style="${inpStyle}" data-epm-idx="${idx}" data-epm-key="relation">${mkOpts(relOpts, m.relation || 'অন্যান্য')}</select></div>
                <div><label style="${lblStyle}">নাম (বাংলা)*</label><input style="${inpStyle}" type="text" data-epm-idx="${idx}" data-epm-key="nameBn" value="${escapeHtml(m.nameBn || '')}"></div>
                <div><label style="${lblStyle}">Name (EN)</label><input style="${inpStyle}" type="text" data-epm-idx="${idx}" data-epm-key="nameEn" value="${escapeHtml(m.nameEn || '')}"></div>
                <div><label style="${lblStyle}">NID / BRC নম্বর</label><input style="${inpStyle}" type="text" data-epm-idx="${idx}" data-epm-key="docNum" value="${escapeHtml(m.docNum || '')}"></div>
                <div><label style="${lblStyle}">জন্ম তারিখ</label><input style="${inpStyle}" type="text" data-epm-idx="${idx}" data-epm-key="dob" value="${escapeHtml(m.dob || '')}" placeholder="DD/MM/YYYY"></div>
                <div><label style="${lblStyle}">লিঙ্গ*</label><select style="${inpStyle}" data-epm-idx="${idx}" data-epm-key="gender">${mkOpts(['নারী', 'পুরুষ', 'হিজড়া'], m.gender || 'নারী')}</select></div>
                <div><label style="${lblStyle}">শিক্ষা</label><select style="${inpStyle}" data-epm-idx="${idx}" data-epm-key="education">${mkOpts(eduOpts, m.education || 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি')}</select></div>
                <div><label style="${lblStyle}">পেশা</label><input style="${inpStyle}" type="text" data-epm-idx="${idx}" data-epm-key="occupation" value="${escapeHtml(m.occupation || '')}"></div>
                <div><label style="${lblStyle}">সামাজিক নিরাপত্তা?*</label><select style="${inpStyle}" data-epm-idx="${idx}" data-epm-key="safetyNet"><option value="না" ${!isSafety ? 'selected' : ''}>না</option><option value="হ্যাঁ" ${isSafety ? 'selected' : ''}>হ্যাঁ ✅</option></select></div>
                ${isSafety ? `<div style="grid-column:1 / -1;"><label style="${lblStyle}color:#b45309;">সরকারি কার্ডের ধরণ*</label><select style="${inpStyle}" data-epm-idx="${idx}" data-epm-key="govCardType">${mkOpts(govCardOpts, m.govCardType || govCardOpts[0])}</select></div>` : ''}
              </div>
            </div>`;
          }).join('');

      mModal.innerHTML = `<div style="width:100%;max-width:720px;max-height:92vh;background:#fff;border-radius:16px;box-shadow:0 24px 60px rgba(15,23,42,0.35);display:flex;flex-direction:column;overflow:hidden;">
        <div style="background:linear-gradient(135deg,#0b1e3b,#1c3b68,#0f766e);color:#fff;padding:12px 15px;display:flex;justify-content:space-between;align-items:center;">
          <div><div style="font-size:14.5px;font-weight:800;">👨‍👩‍👧‍👦 ব্যাচ মেম্বার প্রিভিউ ও কুইক এডিট (ধাপ ২ -> ৫, ৭, ৮)</div><div style="font-size:11px;opacity:0.88;">সদস্য ১ অটো লোড • সদস্য ২+ এখানে যাচাই ও সংশোধন করুন</div></div>
          <button type="button" id="fc-epm-close" style="background:rgba(255,255,255,0.2);border:none;color:#fff;width:28px;height:28px;border-radius:50%;font-size:17px;cursor:pointer;">&times;</button>
        </div>
        <div style="background:#f0fdf4;border-bottom:1.5px solid #bbf7d0;padding:8px 14px;display:flex;flex-wrap:wrap;gap:8px;font-size:11.5px;color:#166534;font-weight:700;">
          <span>মোট সদস্য: <b>${toBnDigits(metrics.totalMembers)}</b></span> • <span>পুরুষ: <b>${toBnDigits(metrics.maleCount)}</b></span> • <span>নারী: <b>${toBnDigits(metrics.femaleCount)}</b></span> • <span>শিশু: <b>${toBnDigits(metrics.minorCount)}</b></span>
        </div>
        <div style="padding:12px 14px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:10px;background:#f8fafc;">
          <div style="padding:8px 10px;border-radius:9px;background:#eff6ff;border:1.5px solid #93c5fd;border-left:4px solid #1d4ed8;font-size:11.5px;"><b>👑 সদস্য ১: ${escapeHtml(mainInfo.nameBn || 'মূল আবেদনকারী')}</b> 🔒 (মূল ডাটা থেকে অটো লোড)</div>
          ${cWarnHtml}
          ${cardsHtml}
        </div>
        <div style="padding:10px 14px;background:#fff;border-top:1.5px solid #e2e8f0;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;gap:6px;"><button type="button" id="fc-epm-add" style="background:#334155;color:#fff;border:none;border-radius:8px;padding:7px 11px;font-size:11.5px;font-weight:700;cursor:pointer;">➕ নতুন সদস্য</button><button type="button" id="fc-epm-scan" style="background:#0d9488;color:#fff;border:none;border-radius:8px;padding:7px 11px;font-size:11.5px;font-weight:700;cursor:pointer;">📷 স্ক্যান</button></div>
          <button type="button" id="fc-epm-save" style="background:#16a34a;color:#fff;border:none;border-radius:8px;padding:7px 13px;font-size:12px;font-weight:800;cursor:pointer;">💾 সংরক্ষণ ও সিঙ্ক করুন</button>
        </div>
      </div>`;

      mModal.querySelector('#fc-epm-close').onclick = () => { mModal.style.display = 'none'; };
      mModal.onclick = (e) => { if (e.target === mModal) mModal.style.display = 'none'; };
      mModal.querySelector('#fc-epm-add').onclick = () => {
        draftList.push(normalizePreloadedMemberRecord({ relation: draftList.length === 0 ? 'স্বামী' : 'পুত্র', nameBn: `সদস্য ${toBnDigits(draftList.length + 2)}`, gender: 'পুরুষ' }));
        renderModal(); loadThumbs();
      };
      mModal.querySelector('#fc-epm-scan').onclick = () => {
        mModal.style.display = 'none';
        if (typeof openScannerModal === 'function') openScannerModal({ targetType: 'member', targetIndex: 'new' });
      };
      mModal.querySelectorAll('[data-epm-del]').forEach((b) => {
        b.onclick = () => { draftList.splice(Number(b.getAttribute('data-epm-del')), 1); renderModal(); loadThumbs(); };
      });
      mModal.querySelectorAll('[data-epm-rescan]').forEach((b) => {
        b.onclick = () => {
          const idx = Number(b.getAttribute('data-epm-rescan'));
          mModal.style.display = 'none';
          if (typeof openMemberScanner === 'function') openMemberScanner(null, `pre_${idx}`);
        };
      });
      mModal.querySelectorAll('[data-ext-thumb]').forEach((imgEl) => {
        imgEl.onclick = () => {
          if (!imgEl.src) return;
          const ov = document.createElement('div');
          ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.82);display:flex;align-items:center;justify-content:center;padding:16px;cursor:pointer;';
          ov.innerHTML = `<img src="${escapeHtml(imgEl.src)}" style="max-width:94vw;max-height:90vh;border-radius:10px;box-shadow:0 16px 40px rgba(0,0,0,0.5);">`;
          ov.onclick = () => ov.remove();
          document.body.appendChild(ov);
        };
      });
      mModal.querySelectorAll('[data-epm-idx]').forEach((inp) => {
        const handler = () => {
          const i = Number(inp.getAttribute('data-epm-idx'));
          const k = inp.getAttribute('data-epm-key');
          if (!draftList[i]) return;
          draftList[i][k] = inp.value;
          if (k === 'nameEn') draftList[i][k] = inp.value.toUpperCase();
          if (k === 'dob') draftList[i][k] = standardizeDate(inp.value) || inp.value;
          if (k === 'docNum') draftList[i][k] = normalizeDigits(inp.value).replace(/[^0-9]/g, '');
          if (k === 'safetyNet') {
            draftList[i].govCardType = inp.value === 'হ্যাঁ' ? (draftList[i].govCardType || govCardOpts[0]) : '';
            renderModal(); loadThumbs();
          }
        };
        inp.addEventListener(inp.tagName === 'SELECT' ? 'change' : 'input', handler);
      });
      mModal.querySelector('#fc-epm-save').onclick = () => {
        const saved = typeof savePreloadedFamilyMembers === 'function' ? savePreloadedFamilyMembers(draftList) : draftList;
        mModal.style.display = 'none';
        if (typeof handleSection5AndCrossMatch === 'function') handleSection5AndCrossMatch();
        if (typeof handleSection7Eligibility === 'function') handleSection7Eligibility(false);
        const tab1El = document.querySelector('[data-family-card-tab="1"]');
        if (tab1El && typeof injectSection2Toolbar === 'function') injectSection2Toolbar(tab1El);
        showToast(`✅ ${toBnDigits(saved.length)} জন সদস্য (২+) সংরক্ষিত ও সিঙ্ক হয়েছে!`);
      };
    }

    renderModal();
    loadThumbs();
  }

  function queueOfflineBackup(fid, fields) {
    saveOfflineBackupToIdb(fid, fields).catch(() => {});
    try {
      const q = JSON.parse(localStorage.getItem('fc_offline_backup_queue') || '[]');
      const filtered = q.filter(item => item.fid !== fid);
      filtered.push({ fid, fields, queuedAt: Date.now() });
      localStorage.setItem('fc_offline_backup_queue', JSON.stringify(filtered.slice(-15)));
    } catch (_) {}
    if (typeof refreshExtOfflineCacheUi === 'function') refreshExtOfflineCacheUi();
  }

  let isFlushingOfflineBackups = false;
  async function flushOfflineBackupQueue(manualTrigger = false) {
    if (isFlushingOfflineBackups) return;
    if (document.hidden && !manualTrigger) return;
    if (!navigator.onLine) {
      if (manualTrigger) showToast('📴 ইন্টারনেট সংযোগ নেই — IndexedDB-তে ব্যাকআপ নিরাপদ আছে।');
      return;
    }
    isFlushingOfflineBackups = true;
    try {
      const idbItems = await listOfflineBackupsFromIdb();
      const raw = localStorage.getItem('fc_offline_backup_queue');
      const lsItems = raw ? (safeJsonParse(raw, []) || []) : [];
      const mergedMap = new Map();
      for (const item of [...(Array.isArray(lsItems) ? lsItems : []), ...idbItems]) {
        if (item && item.fid && item.fields) {
          const prev = mergedMap.get(item.fid);
          if (!prev || Number(item.queuedAt || 0) >= Number(prev.queuedAt || 0)) {
            mergedMap.set(item.fid, item);
          }
        }
      }
      const queue = Array.from(mergedMap.values());
      if (!queue.length) {
        if (manualTrigger) showToast('✅ পেন্ডিং কোনো অফলাইন ব্যাকআপ নেই।');
        return;
      }

      const remaining = [];
      let syncedCount = 0;
      for (const item of queue) {
        const flushedQueuedAt = Number(item.queuedAt || 0);
        try {
          const nidVal = normalizeDigits(item.fields?.nid_number?.stringValue || '').replace(/[^0-9]/g, '');
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const tm = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
          const r = await fetchExtApi(CARDS_API_BASE, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fid: item.fid,
              nid: nidVal,
              fields: item.fields,
              snapshot: false
            }),
            ...(ctrl ? { signal: ctrl.signal } : {})
          });
          if (tm) clearTimeout(tm);
          if (r.ok) {
            syncedCount += 1;
            const latestIdb = await listOfflineBackupsFromIdb();
            const curRow = latestIdb.find((x) => x && x.fid === item.fid);
            if (!curRow || Number(curRow.queuedAt || 0) <= flushedQueuedAt) {
              await removeOfflineBackupFromIdb(item.fid);
            }
          } else if (r.status === 400 || r.status === 403 || r.status === 413) {
            const tries = Number(item.permErrorCount || 0) + 1;
            if (tries >= 3) {
              await removeOfflineBackupFromIdb(item.fid);
            } else {
              remaining.push({ ...item, permErrorCount: tries });
            }
          } else {
            remaining.push(item);
          }
        } catch (_) {
          remaining.push(item);
        }
      }
      localStorage.setItem('fc_offline_backup_queue', JSON.stringify(remaining));
      if (remaining.length === 0 && syncedCount > 0) {
        updateBackupUIBadge('☁️ অফলাইন ব্যাকআপ স্বয়ংক্রিয়ভাবে ক্লাউডে সিঙ্ক সম্পন্ন! ✅');
        if (manualTrigger) showToast(`☁️ ${toBnDigits(syncedCount)}টি অফলাইন ব্যাকআপ সিঙ্ক সম্পন্ন!`);
      }
      if (typeof refreshExtOfflineCacheUi === 'function') refreshExtOfflineCacheUi();
    } catch (_) {}
    finally {
      isFlushingOfflineBackups = false;
    }
  }

  // Manual offline-backup flush only (removed 15s background interval to stop /api/cards quota burn)

  // Restore All Steps from Smart Cloud Backup
  async function restorePortalFromSmartBackup(customFid = '') {
    const fid = customFid || scrapeFamilyId() || '';
    if (!fid) {
      showToast('⚠️ পরিবারের আইডি বা NID পাওয়া যায়নি!');
      return false;
    }

    showToast(`⏳ আইডি ${toBnDigits(fid)}-এর ক্লাউড ব্যাকআপ খোঁজা হচ্ছে...`);
    let backupObj = null;

    // 1. Try authenticated cloud backup API first (/api/cards)
    const cleanFid = normalizeDigits(fid).replace(/[^0-9A-Za-z_-]/g, '');
    try {
      const res = await fetchExtApi(`${CARDS_API_BASE}?fid=${encodeURIComponent(cleanFid)}`, { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.latestBackup) backupObj = json.latestBackup;
      }
    } catch (_) {}

    // 2. Try IndexedDB fallback (when offline or cloud unavailable)
    if (!backupObj && typeof listOfflineBackupsFromIdb === 'function') {
      try {
        const idbRows = await listOfflineBackupsFromIdb();
        const matchRow = idbRows.find((r) => r && (r.fid === cleanFid || r.fid === `nid_${cleanFid}` || normalizeDigits(r.fields?.nid_number?.stringValue || '').replace(/[^0-9]/g, '') === cleanFid));
        const jStr = matchRow?.fields?.latest_backup_json?.stringValue;
        if (jStr) backupObj = JSON.parse(jStr);
      } catch (_) {}
    }

    // 3. Try localStorage fallback
    if (!backupObj) {
      try {
        const local = localStorage.getItem(`fc_step_backup_${fid}`) || localStorage.getItem(`fc_nid_backup_${fid}`);
        if (local) backupObj = JSON.parse(local);
      } catch (_) {}
    }

    if (!backupObj) {
      showToast(`❌ আইডি ${toBnDigits(fid)}-এর কোনো সংরক্ষিত ব্যাকআপ পাওয়া যায়নি!`);
      return false;
    }

    // Hydrate lastExtractedData & preloaded family members so downstream steps stay aligned
    const s1r = backupObj.step1 || {};
    const s2r = backupObj.step2 || {};
    const isBrcRest = (s1r.docType || 'nid') === 'birth_certificate';
    const docNumRest = normalizeDigits(s1r.docNumber || backupObj.nid || '').replace(/[^0-9]/g, '');
    lastExtractedData = {
      ...(lastExtractedData || {}),
      family_id: backupObj.familyId || cleanFid,
      doc_type: isBrcRest ? 'birth_certificate' : 'nid',
      doc_number: docNumRest,
      nid_number: isBrcRest ? '' : docNumRest,
      birth_reg_no: isBrcRest ? docNumRest : '',
      dob: s1r.dob || '',
      gender: s1r.gender || '',
      name_bn: s2r.nameBn || '',
      name_en: s2r.nameEn || '',
      father_name_bn: s2r.fatherBn || '',
      father_name_en: s2r.fatherEn || '',
      mother_name_bn: s2r.motherBn || '',
      mother_name_en: s2r.motherEn || '',
      spouse_name_bn: s2r.spouseBn || '',
      spouse_name_en: s2r.spouseEn || '',
      marital_status: s2r.maritalStatus || 'বিবাহিত',
      religion: s2r.religion || 'ইসলাম',
      mobile_number: s2r.mobile || ''
    };
    if (Array.isArray(backupObj.step8_members) && backupObj.step8_members.length > 0 && typeof savePreloadedFamilyMembers === 'function') {
      const depOnly = backupObj.step8_members.filter((m) => m && m.relation !== 'নিজে' && m.relation !== 'নিজ' && normalizeDigits(m.docNum || '').replace(/[^0-9]/g, '') !== docNumRest);
      if (depOnly.length > 0) savePreloadedFamilyMembers(depOnly);
    }

    // 3. Begin restoring across all portal steps:
    let restoredSteps = 0;
    const fillFn = typeof fillFormFields === 'function' ? fillFormFields : null;

    // Step 1: Verification
    if (backupObj.step1 && backupObj.step1.docNumber && fillFn) {
      await fillFn({
        doc_type: backupObj.step1.docType || 'nid',
        doc_number: backupObj.step1.docNumber,
        dob: backupObj.step1.dob || '',
        gender: backupObj.step1.gender || '',
        name_bn: backupObj.step2?.nameBn || '',
        name_en: backupObj.step2?.nameEn || ''
      }, { overwriteExisting: true });
      restoredSteps++;
    }

    // Step 2: Personal details
    if (backupObj.step2 && fillFn) {
      const s2 = backupObj.step2;
      const tab1 = document.querySelector('[data-family-card-tab="1"]') || document;
      if (s2.maritalStatus) await selectDropdownByLabel(['বৈবাহিক অবস্থা'], s2.maritalStatus, tab1, { ignoreUserGuard: true });
      if (s2.religion) await selectDropdownByLabel(['ধর্ম'], s2.religion, tab1, { ignoreUserGuard: true });
      await fillFn({
        name_bn: s2.nameBn,
        name_en: s2.nameEn,
        father_name_bn: s2.fatherBn,
        father_name_en: s2.fatherEn,
        mother_name_bn: s2.motherBn,
        mother_name_en: s2.motherEn,
        spouse_name_bn: s2.spouseBn,
        spouse_name_en: s2.spouseEn,
        mobile_number: s2.mobile
      }, { overwriteExisting: true });
      restoredSteps++;
    }

    // Step 4: Address
    if (backupObj.step4?.village || backupObj.step4?.postcode) {
      if (typeof saveAddressConfig === 'function') {
        saveAddressConfig({ village: backupObj.step4.village, postcode: backupObj.step4.postcode });
      }
      if (typeof handleSection4Address === 'function') handleSection4Address();
      restoredSteps++;
    }

    // Step 5: Household
    if (backupObj.step5 && backupObj.step5.totalMembers > 0) {
      if (typeof saveSection5Config === 'function') {
        saveSection5Config({
          transCount: backupObj.step5.transCount,
          training: backupObj.step5.socialTraining,
          mfsAccount: backupObj.step5.mfsAccount
        });
      }
      if (typeof handleSection5AndCrossMatch === 'function') handleSection5AndCrossMatch();
      restoredSteps++;
    }

    // Step 6: Bank
    if (typeof handleSection6Bank === 'function') {
      handleSection6Bank();
      restoredSteps++;
    }

    // Step 8: Family Members (সদস্য ২+ পুনরুদ্ধার — সদস্য ১ মূল আবেদনকারী পোর্টাল থেকেই অটো লোড থাকবে)
    if (Array.isArray(backupObj.step8_members) && backupObj.step8_members.length > 0) {
      try {
        const primaryNid = normalizeDigits(backupObj.step1?.docNumber || getPrimaryApplicantNid?.() || '').replace(/[^0-9]/g, '');
        const isSelfPortalCard = (c, idx = -1) => Boolean(c && (idx === 0 || c.classList?.contains('fm-member-card--self') || (normalizeBn(c.textContent).includes('সদস্য - ১') && normalizeBn(c.textContent).includes('নিজ'))));
        const depBackupMembers = backupObj.step8_members.filter((m) => {
          if (!m) return false;
          const rel = String(m.relation || '').trim();
          const mDoc = normalizeDigits(m.docNum || '').replace(/[^0-9]/g, '');
          return !(rel === 'নিজে' || rel === 'নিজ' || (primaryNid && mDoc && mDoc === primaryNid));
        });
        let memberCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
        const selfCard = memberCards.find(isSelfPortalCard) || null;
        if (selfCard && typeof applyMemberSmartDefaults === 'function') {
          await applyMemberSmartDefaults(selfCard, { force: false });
        }
        let depCards = selfCard ? memberCards.filter((c) => !isSelfPortalCard(c)) : memberCards;
        let memRestored = 0;
        for (let i = 0; i < depBackupMembers.length; i++) {
          const m = depBackupMembers[i];
          let card = depCards[i];
          if (!card && typeof triggerPortalAddMember === 'function') {
            const beforeLen = depCards.length;
            triggerPortalAddMember();
            await new Promise(r => setTimeout(r, 380));
            memberCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
            depCards = selfCard ? memberCards.filter((c) => !isSelfPortalCard(c)) : memberCards;
            card = depCards.length > beforeLen ? (depCards[i] || depCards[depCards.length - 1]) : null;
          }
          if (card && typeof fillMemberCard === 'function') {
            await fillMemberCard(card, {
              doc_type: m.docType || 'nid',
              doc_number: m.docNum || '',
              name_bn: m.nameBn || '',
              relationship: m.relation || m.relationship || '',
              relation: m.relation || m.relationship || '',
              age: m.age || '',
              gender: m.gender || ''
            });
            memRestored++;
          }
        }
        if (memRestored > 0) restoredSteps++;
      } catch (_) {}
    }

    // Step 9: Money allocation
    if (backupObj.step9_money && typeof applyMoneyDistribution === 'function') {
      const s9Elems = typeof getSection9MoneyElements === 'function' ? getSection9MoneyElements() : null;
      if (s9Elems) {
        applyMoneyDistribution(s9Elems.fields, backupObj.step9_money, true);
        restoredSteps++;
      }
    }

    // Step 11: Final consent
    if (backupObj.step11_consent?.agreed && typeof handleSection11Consent === 'function') {
      const c11 = inspectSection11Consent();
      if (c11.checkbox && !c11.agreed) {
        c11.checkbox.click();
        restoredSteps++;
      }
    }

    updateSummaryBadge(true);
    showToast(`✅ ব্যাকআপ থেকে ${toBnDigits(restoredSteps)}টি স্টেপের তথ্য সফলভাবে ফিরিয়ে আনা হয়েছে!`);
    return true;
  }

  // --- STEP 2 PRELOADED FAMILY MEMBERS ENGINE (feeds Steps 5, 7 & 8) ---
  function getPreloadedMembersStorageKey() {
    const fid = typeof scrapeFamilyId === 'function' ? scrapeFamilyId() : '';
    const nid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : (lastExtractedData?.nid_number || '');
    return `fc_preloaded_members_${fid || nid || 'default'}`;
  }

  function normalizePreloadedMemberRecord(raw = {}) {
    const rel = String(raw.relation || raw.relationship || 'অন্যান্য').trim() || 'অন্যান্য';
    const dob = typeof standardizeDate === 'function' ? standardizeDate(raw.dob || '') : String(raw.dob || '').trim();
    const ageNum = typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(dob, raw.age || '') : null;
    const gender = String(raw.gender || '').trim() || (['স্বামী', 'পুত্র', 'পিতা', 'ভাই', 'শ্বশুর', 'নাতি'].includes(rel) ? 'পুরুষ' : 'নারী');
    const edu = String(raw.education || '').trim() || (ageNum !== null && ageNum >= 5 && ageNum <= 18 ? 'ছাত্র/ছাত্রী' : 'নিরক্ষর/কোনো শিক্ষা প্রতিষ্ঠানে যায়নি');
    const literacy = String(raw.literacy || '').trim() || (/নিরক্ষর|অক্ষরজ্ঞানহীন/.test(edu) ? 'কোনোটিই পারেন না' : 'পড়তে ও লিখতে পারেন');
    const isStudent = String(raw.isStudent || raw.is_student || '').trim() || (edu === 'ছাত্র/ছাত্রী' || (ageNum !== null && ageNum >= 5 && ageNum <= 18) ? 'হ্যাঁ' : 'না');
    const occupation = String(raw.occupation || '').trim() || (isStudent === 'হ্যাঁ' ? 'ছাত্র/ছাত্রী' : (gender === 'নারী' ? 'গৃহিণী' : 'কৃষি'));
    const safetyRaw = String(raw.safetyNet || raw.safety_net || '').trim();
    const safetyNet = (safetyRaw === 'হ্যা' || safetyRaw === 'হ্যাঁ') ? 'হ্যাঁ' : 'না';
    const govCardType = safetyNet === 'হ্যাঁ'
      ? (String(raw.govCardType || raw.gov_card_type || '').trim() || 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)')
      : '';
    const trainRaw = String(raw.socialTraining || raw.social_training || raw.dssTraining || '').trim();
    const socialTraining = (trainRaw === 'হ্যা' || trainRaw === 'হ্যাঁ') ? 'হ্যাঁ' : 'না';
    const abroadRaw = String(raw.livingAbroad || raw.living_abroad || '').trim();
    const livingAbroad = (abroadRaw === 'হ্যা' || abroadRaw === 'হ্যাঁ') ? 'হ্যাঁ' : 'না';
    return {
      relation: rel,
      nameBn: String(raw.nameBn || raw.name_bn || '').trim(),
      nameEn: String(raw.nameEn || raw.name_en || '').trim().toUpperCase(),
      docType: raw.docType || raw.doc_type || 'nid',
      docNum: normalizeDigits(String(raw.docNum || raw.doc_number || raw.nid_number || '')).replace(/[^0-9]/g, ''),
      dob,
      age: ageNum !== null ? ageNum : (raw.age || ''),
      gender,
      fatherBn: String(raw.fatherBn || raw.father_name_bn || '').trim(),
      motherBn: String(raw.motherBn || raw.mother_name_bn || '').trim(),
      maritalStatus: String(raw.maritalStatus || raw.marital_status || (ageNum !== null && ageNum < 18 ? 'অবিবাহিত' : 'বিবাহিত')).trim(),
      religion: String(raw.religion || 'ইসলাম').trim(),
      literacy,
      education: edu,
      isStudent,
      occupation,
      annualIncome: raw.annualIncome ?? raw.annual_income ?? '0',
      govtJob: (raw.govtJob === 'হ্যা' || raw.govtJob === 'হ্যাঁ' || raw.govt_job === 'হ্যাঁ') ? 'হ্যাঁ' : 'না',
      disability: (raw.disability === 'হ্যা' || raw.disability === 'হ্যাঁ') ? 'হ্যাঁ' : 'না',
      safetyNet,
      govCardType,
      socialTraining,
      livingAbroad
    };
  }

  function buildMainApplicantPreloadedMember(existing = {}) {
    const tab1El = typeof document !== 'undefined' ? document.querySelector('[data-family-card-tab="1"]') : null;
    const s2 = (tab1El && typeof readStep2FieldState === 'function') ? readStep2FieldState(tab1El) : {};
    const nid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
    const cached = (typeof lastExtractedData !== 'undefined' && lastExtractedData) ? lastExtractedData : null;
    const gender = String(s2.gender || cached?.gender || existing.gender || 'নারী').trim() || 'নারী';
    const nameBn = String(s2.nameBn || cached?.name_bn || existing.nameBn || '').trim();
    const nameEn = String(s2.nameEn || cached?.name_en || existing.nameEn || '').trim().toUpperCase();
    return normalizePreloadedMemberRecord({
      ...existing,
      relation: 'নিজে',
      nameBn,
      nameEn,
      docType: existing.docType || cached?.doc_type || 'nid',
      docNum: nid || cached?.nid_number || cached?.doc_number || cached?.nid || existing.docNum || '',
      dob: cached?.dob || existing.dob || '',
      gender,
      fatherBn: s2.fatherBn || cached?.father_name_bn || existing.fatherBn || '',
      motherBn: s2.motherBn || cached?.mother_name_bn || existing.motherBn || '',
      maritalStatus: s2.marital || cached?.marital_status || existing.maritalStatus || 'বিবাহিত',
      religion: s2.religion || cached?.religion || existing.religion || 'ইসলাম',
      occupation: existing.occupation || (gender === 'পুরুষ' ? 'কৃষি' : 'গৃহিণী')
    });
  }

  function isSelfPreloadedRecord(m, primaryNid = '') {
    if (!m) return false;
    const rel = String(m.relation || '').trim();
    if (rel === 'নিজে' || rel === 'নিজ') return true;
    const mDoc = normalizeDigits(String(m.docNum || m.doc_number || m.nid_number || '')).replace(/[^0-9]/g, '');
    return Boolean(primaryNid && mDoc && mDoc === primaryNid);
  }

  function ensureMainApplicantInPreloadedMembers(rawList = null) {
    // Member 1 (নিজে) is auto-loaded from Main Applicant data; storage tracks dependents (Member 2+) only
    const primaryNid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
    const list = Array.isArray(rawList) ? rawList.map(normalizePreloadedMemberRecord) : [];
    return list.filter((m) => !isSelfPreloadedRecord(m, primaryNid));
  }

  function getPreloadedFamilyMembers() {
    if (typeof localStorage === 'undefined') return [];
    const primaryKey = getPreloadedMembersStorageKey();
    let raw = safeJsonParse(localStorage.getItem(primaryKey), null);
    if (!Array.isArray(raw) && primaryKey !== 'fc_preloaded_members_default') {
      const nid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
      if (nid) raw = safeJsonParse(localStorage.getItem(`fc_preloaded_members_${nid}`), null);
      if (!Array.isArray(raw)) {
        const defRaw = safeJsonParse(localStorage.getItem('fc_preloaded_members_default'), null);
        if (Array.isArray(defRaw) && defRaw.length > 0) {
          raw = defRaw;
          try {
            localStorage.setItem(primaryKey, JSON.stringify(raw));
            localStorage.removeItem('fc_preloaded_members_default');
          } catch (_) {}
        }
      } else if (raw.length > 0) {
        try { localStorage.setItem(primaryKey, JSON.stringify(raw)); } catch (_) {}
      }
    }
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const primaryNid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
    return raw.map(normalizePreloadedMemberRecord).filter((m) => !isSelfPreloadedRecord(m, primaryNid));
  }

  function savePreloadedFamilyMembers(list) {
    const primaryNid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
    const mainInfo = typeof getMainApplicantStoredInfo === 'function' ? getMainApplicantStoredInfo() : { nameBn: '', nameEn: '', docNum: '', dob: '' };
    const normalized = (Array.isArray(list) ? list : [])
      .map(normalizePreloadedMemberRecord)
      .filter((m) => {
        if (isSelfPreloadedRecord(m, primaryNid)) return false;
        if (mainInfo.docNum && m.docNum && typeof docVariantsOverlap === 'function' && docVariantsOverlap(m.docNum, m.dob, mainInfo.docNum, mainInfo.dob)) return false;
        if ((m.nameBn || m.nameEn) && (mainInfo.nameBn || mainInfo.nameEn) && m.dob && mainInfo.dob && m.dob === mainInfo.dob &&
            typeof isSamePersonName === 'function' && isSamePersonName(m.nameBn, mainInfo.nameBn, m.nameEn, mainInfo.nameEn)) {
          return false;
        }
        return true;
      });
    const deduped = [];
    for (const m of normalized) {
      const dupIdx = deduped.findIndex((ex) => {
        if (m.docNum && ex.docNum && ((typeof docVariantsOverlap === 'function' && docVariantsOverlap(m.docNum, m.dob, ex.docNum, ex.dob)) || m.docNum === ex.docNum)) return true;
        if ((m.nameBn || m.nameEn) && (ex.nameBn || ex.nameEn) && m.dob && ex.dob && m.dob === ex.dob &&
            typeof isSamePersonName === 'function' && isSamePersonName(m.nameBn, ex.nameBn, m.nameEn, ex.nameEn)) {
          return true;
        }
        return false;
      });
      if (dupIdx !== -1) {
        deduped[dupIdx] = normalizePreloadedMemberRecord({ ...deduped[dupIdx], ...m });
      } else {
        deduped.push(m);
      }
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(getPreloadedMembersStorageKey(), JSON.stringify(deduped));
    }
    const tab1 = typeof document !== 'undefined' ? document.querySelector('[data-family-card-tab="1"]') : null;
    if (tab1 && typeof isPanelActiveVisible === 'function' && isPanelActiveVisible(tab1) && typeof injectSection2Toolbar === 'function') {
      injectSection2Toolbar(tab1);
    }
    return deduped;
  }

  function upsertPreloadedFamilyMember(rawMember = {}, opts = {}) {
    const rawRel = String(rawMember?.relation || '').trim();
    const entry = normalizePreloadedMemberRecord(rawMember);
    const knownPrimaryNid = typeof getPrimaryApplicantNid === 'function'
      ? getPrimaryApplicantNid()
      : (typeof lastExtractedData !== 'undefined' && lastExtractedData ? (lastExtractedData.nid_number || lastExtractedData.doc_number || lastExtractedData.nid || '') : '');
    const mainInfo = typeof getMainApplicantStoredInfo === 'function' ? getMainApplicantStoredInfo() : { nameBn: '', nameEn: '', docNum: knownPrimaryNid, dob: '' };
    const sameAsPrimaryDoc = Boolean(knownPrimaryNid && entry.docNum && ((typeof docVariantsOverlap === 'function' && docVariantsOverlap(entry.docNum, entry.dob, knownPrimaryNid, mainInfo.dob)) || entry.docNum === knownPrimaryNid));
    const sameAsPrimaryIdentity = Boolean(
      (entry.nameBn || entry.nameEn) && (mainInfo.nameBn || mainInfo.nameEn) && entry.dob && mainInfo.dob && entry.dob === mainInfo.dob &&
      typeof isSamePersonName === 'function' && isSamePersonName(entry.nameBn, mainInfo.nameBn, entry.nameEn, mainInfo.nameEn)
    );
    // Ignore Member 1 ('নিজে' / primary NID / primary identity): Main Applicant auto-loads from primary applicant data
    if (sameAsPrimaryDoc || sameAsPrimaryIdentity || ((rawRel === 'নিজে' || rawRel === 'নিজ') && (!entry.docNum || !knownPrimaryNid))) {
      return getPreloadedFamilyMembers();
    }
    if (entry.relation === 'নিজে' || entry.relation === 'নিজ') {
      entry.relation = 'অন্যান্য';
    }
    const list = getPreloadedFamilyMembers();
    let dupIdx = -1;
    if (entry.docNum) {
      dupIdx = list.findIndex((m) => m.docNum && ((typeof docVariantsOverlap === 'function' && docVariantsOverlap(entry.docNum, entry.dob, m.docNum, m.dob)) || m.docNum === entry.docNum));
    }
    if (dupIdx === -1 && (entry.nameBn || entry.nameEn) && entry.dob) {
      dupIdx = list.findIndex((m) => m.dob && m.dob === entry.dob && typeof isSamePersonName === 'function' && isSamePersonName(entry.nameBn, m.nameBn, entry.nameEn, m.nameEn));
    }
    const allowIdx = typeof opts?.allowPreIndex === 'number' && opts.allowPreIndex >= 0 ? opts.allowPreIndex : null;
    if (opts?.rejectDuplicate && dupIdx !== -1 && (allowIdx === null || dupIdx !== allowIdx)) {
      return list;
    }
    const targetIdx = dupIdx !== -1 ? dupIdx : (allowIdx !== null && allowIdx < list.length ? allowIdx : -1);
    if (targetIdx !== -1) {
      list[targetIdx] = normalizePreloadedMemberRecord({ ...list[targetIdx], ...entry });
    } else {
      list.push(entry);
    }
    if (typeof window !== 'undefined' && window.FC_HOUSEHOLD_DAG && typeof window.FC_HOUSEHOLD_DAG.reconcileHouseholdRelations === 'function' && typeof getApplicantProfileSignals === 'function') {
      window.FC_HOUSEHOLD_DAG.reconcileHouseholdRelations(list, getApplicantProfileSignals());
    }
    return savePreloadedFamilyMembers(list);
  }

  function removePreloadedFamilyMember(idx) {
    const list = getPreloadedFamilyMembers();
    if (idx >= 0 && idx < list.length) {
      list.splice(idx, 1);
      return savePreloadedFamilyMembers(list);
    }
    return list;
  }

  function deriveStepMetricsFromPreloadedMembers(list = null) {
    const primaryNid = typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '';
    const rawList = Array.isArray(list) ? list.map(normalizePreloadedMemberRecord) : getPreloadedFamilyMembers();
    const depMembers = rawList.filter((m) => !isSelfPreloadedRecord(m, primaryNid));
    const selfOverride = rawList.find((m) => isSelfPreloadedRecord(m, primaryNid)) || {};
    const selfMember = buildMainApplicantPreloadedMember(selfOverride);
    const members = [selfMember, ...depMembers];
    let maleCount = 0, femaleCount = 0, transCount = 0;
    let abroadMale = 0, abroadFemale = 0, abroadTrans = 0;
    let minorCount = 0;
    let anyTraining = false;
    let anySafetyNet = false;
    for (const m of members) {
      const g = normalizeBn(m.gender || '');
      const abroad = m.livingAbroad === 'হ্যাঁ' || m.livingAbroad === 'হ্যা';
      if (g.includes('পুরুষ')) { maleCount++; if (abroad) abroadMale++; }
      else if (g.includes('হিজ') || g.includes('তৃতীয়')) { transCount++; if (abroad) abroadTrans++; }
      else { femaleCount++; if (abroad) abroadFemale++; }
      const ageNum = typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(m.dob || '', m.age || '') : Number(m.age);
      if (typeof ageNum === 'number' && Number.isFinite(ageNum) && ageNum < 18) minorCount++;
      if (m.socialTraining === 'হ্যাঁ' || m.socialTraining === 'হ্যা') anyTraining = true;
      if (m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা') anySafetyNet = true;
    }
    const spouseMember = depMembers.find((m) => ['স্বামী', 'স্ত্রী'].includes(normalizeBn(m.relation || ''))) || null;
    return { totalMembers: members.length, maleCount, femaleCount, transCount, abroadMale, abroadFemale, abroadTrans, minorCount, socialTraining: anyTraining ? 'হ্যা' : 'না', anySafetyNet, headEducation: selfMember?.education || '', spouseEducation: spouseMember?.education || '' };
  }

  function injectSection2Toolbar(tab1) {
    if (!tab1 || !isPanelActiveVisible(tab1)) return;
    const wrap = tab1.querySelector('.v-expansion-panel-content__wrap') || tab1;
    if (!wrap) return;

    const state = readStep2FieldState(tab1);
    const fid = scrapeFamilyId() || '';
    const cached = (lastExtractedData && (!fid || !lastExtractedData.family_id || lastExtractedData.family_id === fid))
      ? lastExtractedData
      : getCachedFamilyScan(fid, false);

    // Auto-capture GPS location on Step 1 -> Step 2 transition
    // Background auto-GPS capture on Step 2 disabled to protect Worker quota & battery

    if (!tab1.__fcS2EditSyncAttached) {
      tab1.__fcS2EditSyncAttached = true;
      const runS2ExtSync = (e) => {
        if (!e.isTrusted) return;
        const inp = e.target;
        if (inp && inp.closest && inp.closest('#fc-section2-toolbar, [id^="fc-"]')) return;
        if (inp && inp.dataset) inp.dataset.fcUserEdited = 'true';
        clearTimeout(step2SyncTimer);
        step2SyncTimer = setTimeout(() => {
          const s2 = readStep2FieldState(tab1);
          const curFid = typeof scrapeFamilyId === 'function' ? scrapeFamilyId() : '';
          if (lastExtractedData && (!curFid || !lastExtractedData.family_id || lastExtractedData.family_id === curFid)) {
            if (s2.fatherBn) lastExtractedData.father_name_bn = s2.fatherBn;
            if (s2.fatherEn) lastExtractedData.father_name_en = s2.fatherEn.toUpperCase();
            if (s2.motherBn) lastExtractedData.mother_name_bn = s2.motherBn;
            if (s2.motherEn) lastExtractedData.mother_name_en = s2.motherEn.toUpperCase();
            if (s2.mobile) lastExtractedData.mobile_number = s2.mobile;
            if (s2.marital) lastExtractedData.marital_status = s2.marital;
            if (s2.religion) lastExtractedData.religion = s2.religion;
            cacheFamilyScan(lastExtractedData);
            updateWidgetPreview(lastExtractedData);
          }
          const appMob = normalizeMobileNumber(s2?.mobile || '');
          const s6Elems = typeof getSection6BankElements === 'function' ? getSection6BankElements() : null;
          if (s6Elems && /এমএফএস|mfs/i.test(s6Elems.accountTypeText || '') && appMob && s6Elems.accountNumberInput && !s6Elems.accountNumberInput.value.trim()) {
            setReactiveValue(s6Elems.accountNumberInput, appMob);
          }
          const tab5El = document.querySelector('[data-family-card-tab="5"]');
          if (tab5El && isPanelActiveVisible(tab5El) && typeof handleSection7Eligibility === 'function') {
            handleSection7Eligibility(false);
          }
          injectSection2Toolbar(tab1);
        }, 250);
      };
      tab1.addEventListener('input', runS2ExtSync);
      tab1.addEventListener('change', runS2ExtSync);
      tab1.addEventListener('click', (e) => {
        if (e.isTrusted && e.target?.closest?.('.v-select')) runS2ExtSync(e);
      });
    }

    const mobileOk = /^01[3-9]\d{8}$/.test(state.mobile);
    const cacheTag = cached
      ? `✅ স্ক্যান ডাটা প্রস্তুত (${escapeHtml(cached.name_bn || cached.doc_number || 'সংরক্ষিত')})`
      : (fid ? `⚠️ আইডি ${toBnDigits(fid)} এর স্ক্যান নেই` : '⚠️ এখনো NID স্ক্যান হয়নি');

    const preList = getPreloadedFamilyMembers();
    const preMetrics = deriveStepMetricsFromPreloadedMembers(preList);
    const depRelOpts = ['পিতা', 'মাতা', 'স্বামী', 'পুত্র', 'কন্যা', 'দাদা', 'দাদী', 'ভাই', 'বোন', 'শ্বশুর', 'শ্বাশুড়ি', 'দেবর', 'ননদ', 'ছেলের বউ', 'নাতি', 'নাতিন', 'জামাতা', 'বেতনভুক্ত গৃহকর্মী', 'অন্যান্য আত্মীয়', 'অনাত্মীয়'];
    const govCardOpts = [
      'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)',
      'টিসিবি কার্ড',
      'উপবৃত্তি কার্ড (শিক্ষা)',
      'বয়স্ক ভাতা',
      'বিধবা ভাতা',
      'প্রতিবন্ধী ভাতা',
      'ভিজিএফ / খাদ্য সহায়তা'
    ];
    const selfAuto = typeof buildMainApplicantPreloadedMember === 'function' ? buildMainApplicantPreloadedMember({}) : { nameBn: state.nameBn || cached?.name_bn || '', docNum: cached?.nid_number || cached?.doc_number || '', gender: state.gender || cached?.gender || 'নারী', dob: cached?.dob || '' };
    const selfAutoHtml = `
      <div class="fc-s2-self-auto">
        <div class="fc-s2-self-top">
          <span class="fc-s2-self-title">👑 সদস্য ১: ${escapeHtml(selfAuto.nameBn || state.nameBn || 'মূল আবেদনকারী')}</span>
          <span class="fc-s2-self-lock">🔒 অটো লোড (নিজ)</span>
        </div>
        <div class="fc-s2-self-meta">
          ${selfAuto.docNum ? `NID: <b>${escapeHtml(selfAuto.docNum)}</b> • ` : ''}লিঙ্গ: <b>${escapeHtml(selfAuto.gender || 'নারী')}</b>${selfAuto.dob ? ` • জন্ম: <b>${escapeHtml(selfAuto.dob)}</b>` : ''} — <i>ধাপ ১ ও ২ থেকে স্বয়ংক্রিয়ভাবে সদস্য ১ পূর্ণ হবে</i>
        </div>
      </div>
    `;
    const preRowsHtml = preList.map((m, idx) => {
      const memNum = idx + 2;
      const isSafety = m.safetyNet === 'হ্যাঁ' || m.safetyNet === 'হ্যা';
      const relSel = depRelOpts.concat(m.relation && m.relation !== 'নিজে' && m.relation !== 'নিজ' && !depRelOpts.includes(m.relation) ? [m.relation] : []).map(r => `<option value="${escapeHtml(r)}" ${m.relation === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('');
      const govSel = govCardOpts.concat(m.govCardType && !govCardOpts.includes(m.govCardType) ? [m.govCardType] : []).map(g => `<option value="${escapeHtml(g)}" ${m.govCardType === g ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('');
      return `
        <div class="fc-s2-pre-row" data-fc-pre-idx="${idx}">
          <div class="fc-s2-pre-head">
            <span class="fc-s2-pre-name"><span class="fc-s2-pre-num">সদস্য ${toBnDigits(memNum)}</span> ${escapeHtml(m.nameBn || m.nameEn || '(নাম)')}${m.docNum ? ` <small class="fc-s2-pre-doc">(${escapeHtml(m.docNum)})</small>` : ''}</span>
            <div class="fc-s2-pre-top-actions">
              <select class="fc-s2-pre-sel" data-pre-field="relation" data-pre-idx="${idx}" aria-label="সম্পর্ক">${relSel}</select>
              <button type="button" class="fc-s2-pre-rescan" data-pre-rescan="${idx}" title="এই সদস্যের কার্ড পুনরায় স্ক্যান করুন" style="border:1px solid #f59e0b; background:#fffbeb; color:#92400e; border-radius:6px; padding:2px 6px; font-size:10.5px; font-weight:700; cursor:pointer;">🔄 রিস্ক্যান</button>
              <button type="button" class="fc-s2-pre-del" data-pre-del="${idx}" title="সদস্য মুছুন">✕</button>
            </div>
          </div>
          <div class="fc-s2-pre-grid">
            <select class="fc-s2-pre-sel ${isSafety ? 'fc-s2-pre-sel--warn' : ''}" data-pre-field="safetyNet" data-pre-idx="${idx}" aria-label="সামাজিক নিরাপত্তা">
              <option value="না" ${!isSafety ? 'selected' : ''}>সামাজিক নিরাপত্তা: না</option>
              <option value="হ্যাঁ" ${isSafety ? 'selected' : ''}>সামাজিক নিরাপত্তা: হ্যাঁ ✅</option>
            </select>
            <select class="fc-s2-pre-sel" data-pre-field="socialTraining" data-pre-idx="${idx}" aria-label="সমাজসেবা সুবিধা">
              <option value="না" ${m.socialTraining !== 'হ্যাঁ' ? 'selected' : ''}>সমাজসেবা সুবিধা: না</option>
              <option value="হ্যাঁ" ${m.socialTraining === 'হ্যাঁ' ? 'selected' : ''}>সমাজসেবা সুবিধা: হ্যাঁ</option>
            </select>
          </div>
          ${isSafety ? `<div class="fc-s2-pre-gov"><label class="fc-s2-pre-gov-lbl">সরকারি কার্ডের ধরণ*</label><select class="fc-s2-pre-sel fc-s2-pre-sel--gov" data-pre-field="govCardType" data-pre-idx="${idx}">${govSel}</select></div>` : ''}
        </div>
      `;
    }).join('');

    const statusHtml = `
      <div class="fc-s2-head">
        <span>👤 <b>স্টেপ ২: ব্যক্তিগত তথ্য প্রসেসর</b> ${state.age ? `<small style="opacity:0.8;">(বয়স: ${escapeHtml(state.age)})</small>` : ''}</span>
        <span class="fc-s2-pill ${state.doneCount >= 6 ? 'ok' : ''}">${toBnDigits(state.doneCount)}/৭ ফিল্ড সম্পন্ন</span>
      </div>
      <div class="fc-s2-meta">
        <span>${cacheTag}</span>
        <span>${state.mobile ? (mobileOk ? `📱 ${escapeHtml(state.mobile)} ✅` : `📱 ${escapeHtml(state.mobile)} ⚠️ (১১ ডিজিট দিন)`) : '📱 মোবাইল ফাঁকা'}</span>
        <br><span style="color:#0369a1; font-weight:700;">📍 বাড়ির অবস্থান: <span id="fc-s2-geo-text">${lastCapturedHouseGps ? `${lastCapturedHouseGps.lat}, ${lastCapturedHouseGps.lng} (±${lastCapturedHouseGps.accuracy}m) ✅` : 'লক হচ্ছে...'}</span></span>
        <div id="fc-s2-backup-badge" style="font-size:11px; margin-top:3px; font-weight:700; color:#15803d;"></div>
      </div>
      <div class="fc-s2-actions">
        <button type="button" class="fc-s2-btn primary" data-s2-act="refill">⚡ স্ক্যান থেকে পূরণ</button>
        <button type="button" class="fc-s2-btn" data-s2-act="defaults">🕌 বিবাহিত + ইসলাম</button>
        <button type="button" class="fc-s2-btn" data-s2-act="house_note" style="background:#d97706; color:#fff; border-color:#d97706; font-weight:800;">📍 বাড়ি নোট</button>
        <button type="button" class="fc-s2-btn" data-s2-act="backup" style="background:#2563eb; color:#fff; font-weight:700;">☁️ ব্যাকআপ নিন</button>
        <button type="button" class="fc-s2-btn" data-s2-act="restore" style="background:#059669; color:#fff; font-weight:700;">♻️ রিস্টোর</button>
        ${fid ? '<button type="button" class="fc-s2-btn accent" data-s2-act="cloud">☁️ ক্লাউড লোড</button>' : ''}
      </div>
      <div class="fc-s2-preload-box">
        <div class="fc-s2-preload-head">
          <span class="fc-s2-preload-title">👨‍👩‍👧‍👦 পরিবারের সদস্য প্রিলোড (${toBnDigits(preMetrics.totalMembers)} জন • পু: ${toBnDigits(preMetrics.maleCount)} / না: ${toBnDigits(preMetrics.femaleCount)})</span>
          <div class="fc-s2-preload-btns">
            <button type="button" id="fc-s2-scan-member-btn" data-s2-act="scan_member" class="fc-s2-btn" style="background:#0d9488; color:#fff; border-color:#0f766e;">📷 সদস্য ২+ স্ক্যান</button>
            <button type="button" id="fc-s2-add-member-btn" data-s2-act="add_member" class="fc-s2-btn" style="background:#334155; color:#fff; border-color:#1e293b;">➕ নতুন সদস্য (২+)</button>
            <button type="button" id="fc-s2-batch-edit-btn" data-s2-act="batch_edit" class="fc-s2-btn" style="background:#4f46e5; color:#fff; border-color:#4338ca;">📋 প্রিভিউ ও এডিট</button>
          </div>
        </div>
        <div class="fc-s2-preload-note">মূল আবেদনকারী (সদস্য ১) স্বয়ংক্রিয়ভাবে লোড হবে; শুধু সদস্য ২+ যোগ করলেই ধাপ ৫, ৭ ও ৮ অটো-ফিল হবে।</div>
        ${selfAutoHtml}
        ${preRowsHtml}
      </div>
    `;

    let bar = wrap.querySelector('#fc-section2-toolbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section2-toolbar';
      wrap.insertBefore(bar, wrap.firstChild);
    }
    if (bar.dataset.lastHtml !== statusHtml) {
      bar.dataset.lastHtml = statusHtml;
      bar.innerHTML = statusHtml;
    }

    if (!bar.__fcBound) {
      bar.__fcBound = true;
      bar.addEventListener('change', (e) => {
        const selEl = e.target.closest('[data-pre-field]');
        if (!selEl) return;
        const idx = Number(selEl.getAttribute('data-pre-idx'));
        const field = selEl.getAttribute('data-pre-field');
        const list = getPreloadedFamilyMembers();
        if (!list[idx]) return;
        list[idx][field] = selEl.value;
        if (field === 'safetyNet') {
          list[idx].govCardType = selEl.value === 'হ্যাঁ'
            ? (list[idx].govCardType || 'সমাজসেবা ভাতা কার্ড (বয়স্ক, বিধবা, প্রতিবন্ধী, গর্ভবতী, ইত্যাদি যে কোন প্রকার)')
            : '';
        }
        savePreloadedFamilyMembers(list);
      });
      bar.addEventListener('click', async (e) => {
        const rescanBtn = e.target.closest('[data-pre-rescan]');
        if (rescanBtn) {
          const pIdx = Number(rescanBtn.getAttribute('data-pre-rescan'));
          if (typeof openMemberScanner === 'function') openMemberScanner(null, `pre_${pIdx}`);
          return;
        }
        const delBtn = e.target.closest('[data-pre-del]');
        if (delBtn) {
          removePreloadedFamilyMember(Number(delBtn.getAttribute('data-pre-del')));
          return;
        }
        const btn = e.target.closest('[data-s2-act]');
        if (!btn) return;
        const act = btn.getAttribute('data-s2-act');
        if (act === 'scan_member') {
          openScannerModal({ targetType: 'member', targetIndex: 'new' });
          return;
        } else if (act === 'add_member') {
          const list = getPreloadedFamilyMembers();
          const nextNum = list.length + 2;
          list.push(normalizePreloadedMemberRecord({ relation: list.length === 0 ? 'স্বামী' : 'পুত্র', nameBn: `সদস্য ${toBnDigits(nextNum)}`, gender: 'পুরুষ' }));
          savePreloadedFamilyMembers(list);
          showToast(`✅ নতুন সদস্য (সদস্য ${toBnDigits(nextNum)}) যুক্ত হয়েছে — সদস্য ১ মূল আবেদনকারী থেকে অটো লোড থাকবে!`);
          return;
        } else if (act === 'batch_edit') {
          if (typeof openPreloadedMembersModal === 'function') openPreloadedMembersModal();
          return;
        }
        if (act === 'refill') {
          const curFid = scrapeFamilyId() || '';
          const src = (lastExtractedData && (!curFid || !lastExtractedData.family_id || lastExtractedData.family_id === curFid))
            ? lastExtractedData
            : getCachedFamilyScan(curFid, true);
          if (!src) {
            showToast('⚠️ এই পরিবারের জন্য কোনো স্ক্যান ডাটা নেই! "📸 NID স্ক্যান" করুন।');
            openScannerModal();
            return;
          }
          lastExtractedData = src;
          await fillFormFields(src, { overwriteExisting: true });
          injectSection2Toolbar(tab1);
          updateSummaryBadge(true);
          showToast('✅ স্টেপ ২ তথ্য পুনরায় পূরণ করা হয়েছে!');
        } else if (act === 'defaults') {
          await selectDropdownByLabel(['বৈবাহিক অবস্থা'], 'বিবাহিত', tab1, { ignoreUserGuard: true });
          await selectDropdownByLabel(['ধর্ম'], 'ইসলাম', tab1, { ignoreUserGuard: true });
          const modalMob = normalizeMobileNumber(document.getElementById('fc-modal-mobile')?.value || localStorage.getItem('fc_default_mobile') || '');
          const cur = readStep2FieldState(tab1);
          if (modalMob && !cur.mobile) {
            const mobInp = findInputByLabelText(FC_FIELD_SPECS.mobile, tab1);
            if (mobInp) setReactiveValue(mobInp, modalMob, { ignoreUserGuard: true });
          }
          injectSection2Toolbar(tab1);
          showToast('✅ বৈবাহিক অবস্থা ও ধর্ম সেট করা হয়েছে!');
        } else if (act === 'house_note') {
          openExtHouseNoteModal(scrapeFamilyId() || '', lastExtractedData?.name_bn || '');
        } else if (act === 'backup') {
          btn.disabled = true;
          btn.textContent = '⏳ ব্যাকআপ হচ্ছে...';
          await triggerSmartCloudBackup('manual_button', true);
          btn.disabled = false;
          btn.textContent = '☁️ ব্যাকআপ নিন';
          showToast('✅ ধাপ ১-১১ এর সম্পূর্ণ তথ্য ফায়ারবেস ক্লাউডে ব্যাকআপ সম্পন্ন!');
        } else if (act === 'restore') {
          const curFid = scrapeFamilyId() || '';
          btn.disabled = true;
          btn.textContent = '⏳ রিস্টোর হচ্ছে...';
          await restorePortalFromSmartBackup(curFid);
          btn.disabled = false;
          btn.textContent = '♻️ রিস্টোর';
        } else if (act === 'cloud') {
          const curFid = scrapeFamilyId() || '';
          if (!curFid) return;
          btn.disabled = true;
          btn.textContent = '⏳ লোড হচ্ছে...';
          const loaded = await fetchFirestoreApplicant(curFid);
          btn.disabled = false;
          btn.textContent = '☁️ ক্লাউড লোড';
          if (loaded) {
            lastExtractedData = loaded;
            updateWidgetPreview(loaded);
            await fillFormFields(loaded, { overwriteExisting: true });
            injectSection2Toolbar(tab1);
            updateSummaryBadge(true);
            showToast(`☁️ ক্লাউড থেকে আইডি ${curFid}-এর ডাটা লোড সম্পন্ন!`);
          } else {
            showToast(`⚠️ ক্লাউডে আইডি ${curFid}-এর সংরক্ষিত ডাটা পাওয়া যায়নি।`);
          }
        }
      });
    }
  }

  // --- SECTION 3: IMAGE GUARDIAN & COMPLIANCE SYSTEM ---
  function compressAndFitImage(file, maxW, maxH, maxBytes = 190 * 1024, preserveIfCompliant = false) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          let width = img.naturalWidth || img.width;
          let height = img.naturalHeight || img.height;
          if (!width || !height) {
            reject(new Error('Invalid image dimensions'));
            return;
          }

          const isCleanType = /^image\/(jpeg|png)$/i.test(file.type || '') && /\.(jpe?g|png)$/i.test(file.name || '');
          if (preserveIfCompliant && isCleanType && file.size <= maxBytes && width <= maxW && height <= maxH) {
            resolve({
              file,
              width,
              height,
              sizeKb: Math.max(1, Math.round(file.size / 1024)),
              passthrough: true
            });
            return;
          }

          if (width > maxW || height > maxH) {
            const ratio = Math.min(maxW / width, maxH / height);
            width = Math.max(1, Math.round(width * ratio));
            height = Math.max(1, Math.round(height * ratio));
          }

          let quality = 0.88;
          const canvas = document.createElement('canvas');
          function drawScaled(w, h) {
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
          }
          drawScaled(width, height);

          function tryEncode() {
            canvas.toBlob((blob) => {
              if (!blob) {
                reject(new Error('Canvas blob generation failed'));
                return;
              }
              if (blob.size > maxBytes) {
                if (quality > 0.28) {
                  quality -= 0.12;
                  tryEncode();
                  return;
                }
                if (width > 140 && height > 100) {
                  width = Math.round(width * 0.78);
                  height = Math.round(height * 0.78);
                  quality = 0.72;
                  drawScaled(width, height);
                  tryEncode();
                  return;
                }
              }
              const baseName = (file.name || 'image.jpg').replace(/\.[^/.]+$/, "");
              const optimizedFile = new File([blob], `${baseName}_optimized.jpg`, {
                type: 'image/jpeg',
                lastModified: Date.now()
              });
              resolve({
                file: optimizedFile,
                width,
                height,
                sizeKb: Math.max(1, Math.round(blob.size / 1024)),
                passthrough: false
              });
            }, 'image/jpeg', quality);
          }
          tryEncode();
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function attachMediaGuardian(inputEl, slotType) {
    if (!inputEl || inputEl.__fcGuardianAttached) return;
    inputEl.__fcGuardianAttached = true;

    inputEl.addEventListener('change', async (e) => {
      if (inputEl.__isOptimizing) return;
      if (inputEl.__fcPreOptimized) {
        inputEl.__fcPreOptimized = false;
        setTimeout(traceSection3Media, 120);
        return;
      }
      const file = inputEl.files?.[0];
      if (!file) {
        traceSection3Media();
        return;
      }

      const isHouse = (slotType === 'house');
      const isSig = (slotType === 'signature');
      const maxW = isHouse ? 600 : 1000;
      const maxH = isHouse ? 400 : (isSig ? 400 : 1000);
      const maxBytes = 190 * 1024;
      const needsFormatConvert = !/^image\/(jpeg|png)$/i.test(file.type || '') || !/\.(jpe?g|png)$/i.test(file.name || '');

      if (isHouse || file.size > maxBytes || needsFormatConvert) {
        e.stopImmediatePropagation();
        try {
          inputEl.__isOptimizing = true;
          const label = isHouse ? 'বাড়ির ছবি' : (isSig ? 'স্বাক্ষর' : 'আবেদনকারীর ছবি');
          const result = await compressAndFitImage(file, maxW, maxH, maxBytes, !needsFormatConvert && file.size <= maxBytes);

          if (!result.passthrough) {
            const dt = new DataTransfer();
            dt.items.add(result.file);
            inputEl.files = dt.files;
            showToast(`✅ ${label} সরকারি মাপে ফিট (${result.sizeKb} KB, ${result.width}×${result.height}) হয়েছে!`);
          } else {
            showToast(`✅ ${label} যাচাইকৃত (${result.sizeKb} KB, ${result.width}×${result.height})`);
          }

          inputEl.dispatchEvent(new Event('input', { bubbles: true }));
          inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (err) {
          console.warn('[MediaGuardian] Failed to optimize image:', err);
          showToast('⚠️ ছবিটি JPG/PNG ফরম্যাটে ২০০ KB-এর নিচে দিয়ে আবার চেষ্টা করুন।');
          inputEl.dispatchEvent(new Event('input', { bubbles: true }));
          inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        } finally {
          inputEl.__isOptimizing = false;
        }
      }

      setTimeout(traceSection3Media, 350);
    }, true);
  }

  // --- SECTION 3: REAL-TIME HUD & SCRAPING TRACER ---
  function injectSection3HUD() {
    if (document.getElementById('fc-section3-hud')) return;

    const hud = document.createElement('div');
    hud.id = 'fc-section3-hud';
    hud.innerHTML = `
      <div class="fc-s3-header" id="fc-s3-toggle-btn">
        <h4>📋 সেকশন ৩: ছবি ও সনাক্তকরণ (<span id="fc-s3-ratio">০/৩</span>)</h4>
        <span class="fc-s3-toggle" id="fc-s3-min-icon">▾</span>
      </div>
      <div class="fc-s3-body">
        <div class="fc-s3-progress-wrap">
          <div id="fc-s3-progress" class="fc-s3-progress-bar"></div>
        </div>
        
        <div class="fc-s3-item">
          <span class="fc-s3-item-lbl">👤 আবেদনকারীর ছবি</span>
          <span id="fc-s3-status-photo" class="fc-s3-badge fc-s3-badge-pending">⏳ বাকি</span>
        </div>

        <div class="fc-s3-item">
          <span class="fc-s3-item-lbl">✍️ স্বাক্ষর</span>
          <span id="fc-s3-status-sig" class="fc-s3-badge fc-s3-badge-pending">⏳ বাকি</span>
        </div>

        <div class="fc-s3-item">
          <span class="fc-s3-item-lbl">🏠 বাড়ির ছবি (≤৬০০x৪০০)</span>
          <span id="fc-s3-status-house" class="fc-s3-badge fc-s3-badge-pending">⏳ বাকি</span>
        </div>

        <div class="fc-s3-note">
          🛡️ <b>ইমেজ গার্ডিয়ান সক্রিয়:</b> ম্যানুয়ালি ছবি তুললে স্বয়ংক্রিয়ভাবে ২০০ KB ও ৬০০x৪০০ সাইজে অপ্টিমাইজ হয়ে যাবে।<br>
          <span id="fc-s3-cloud-stat" style="color: #166534; font-weight: 600;">☁️ ক্লাউড অটো-সিঙ্ক প্রস্তুত</span>
        </div>
      </div>
    `;
    document.body.appendChild(hud);

    const toggleBtn = document.getElementById('fc-s3-toggle-btn');
    const minIcon = document.getElementById('fc-s3-min-icon');
    toggleBtn.addEventListener('click', () => {
      hud.classList.toggle('minimized');
      minIcon.textContent = hud.classList.contains('minimized') ? '▴' : '▾';
    });
  }

  let lastSyncedMediaHash = '';
  let lastHudMediaHash = '';

  function inspectMediaSlot(tab9Root, slotKey, inputId, previewSelector, labelBn) {
    const slotIdx = slotKey === 'signature' ? 1 : (slotKey === 'house' ? 2 : 0);
    const scopeFileInputs = (tab9Root && typeof tab9Root.querySelectorAll === 'function')
      ? Array.from(tab9Root.querySelectorAll('input[type="file"]'))
      : [];
    const inputEl = document.getElementById(inputId) || scopeFileInputs[slotIdx] || null;
    const isOuterFormEl = (el) => Boolean(
      !el || el === tab9Root || el.classList?.contains('family-card-form-card')
      || el.classList?.contains('halnagad-tab-pane') || el.classList?.contains('halnagad-step-panel')
    );
    let cardWrap = null;
    if (inputEl && inputEl.parentElement) {
      let cur = inputEl.parentElement;
      for (let depth = 0; depth < 8 && cur && !isOuterFormEl(cur); depth++, cur = cur.parentElement) {
        if (cur.querySelector?.('.v-image, img')) {
          cardWrap = cur;
          break;
        }
      }
    }
    if (!cardWrap) {
      const candCard = inputEl?.closest?.('.fc-media-col, .v-card') || null;
      cardWrap = (candCard && !isOuterFormEl(candCard))
        ? candCard
        : (inputEl?.closest?.('.col, [class*="col-"]') || null);
    }
    const previewEl = (tab9Root && tab9Root.querySelector(previewSelector))
      || document.querySelector(previewSelector)
      || cardWrap?.querySelector?.('.v-image')
      || cardWrap?.querySelector?.('img')
      || null;
    const rawPreviewCard = previewEl?.closest?.('.fc-media-col, .v-card') || null;
    const col = cardWrap || ((rawPreviewCard && !isOuterFormEl(rawPreviewCard)) ? rawPreviewCard : null) || previewEl?.closest?.('.col, [class*="col-"]') || null;
    const imgDiv = previewEl?.querySelector?.('.v-image__image') || col?.querySelector?.('.v-image__image') || previewEl;
    const imgTag = (previewEl?.tagName === 'IMG' ? previewEl : null) || previewEl?.querySelector?.('img') || col?.querySelector?.('img') || null;
    const styleAttrBg = (imgDiv?.getAttribute?.('style') || '').match(/background-image\s*:\s*url\(["']?([^"')]+)["']?\)/i)?.[1] || '';
    const bg = imgDiv?.style?.backgroundImage || '';
    const urlMatch = bg.match(/url\(["']?([^"')]+)["']?\)/);
    let url = ((urlMatch && urlMatch[1].includes('base64,') ? urlMatch[1] : '') || styleAttrBg || (urlMatch ? urlMatch[1] : '') || (imgTag?.getAttribute?.('src') || imgTag?.src || '')).replace(/&quot;/g, '').trim();
    const isPlaceholderClass = Boolean(
      previewEl?.classList?.contains('fc-signature-preview--placeholder') ||
      previewEl?.classList?.contains('fc-photo-preview--placeholder') ||
      previewEl?.classList?.contains('fc-house-preview--placeholder')
    );
    const isPlaceholderUrl = Boolean(
      url && /\/assets\/images\/(?:profile|sign|signature|placeholder|default|avatar|no-image)\.(?:png|jpe?g|webp|gif)(?:$|\?)/i.test(url)
    );
    if (!url || url === 'none' || isPlaceholderClass || isPlaceholderUrl || url.includes('data:image/svg') || /\.svg(?:$|\?)/i.test(url)) {
      url = '';
    }

    const progBar = col?.querySelector('[role="progressbar"][aria-valuenow], [role="progressbar"]');
    const statusBox = col?.querySelector('.fc-media-upload-status');
    const statusText = statusBox ? String(statusBox.textContent || '') : '';
    const detWidth = col?.querySelector('.v-progress-linear__determinate')?.style?.width || '';
    const hasCheckIcon = Boolean(statusBox?.querySelector('.mdi-check-circle, .success--text'));
    const attrVal = progBar?.getAttribute?.('aria-valuenow');
    const isRemoteUrl = Boolean(url && (url.includes('familycard-api.bhata.gov.bd') || /^https?:\/\//i.test(url)));
    let pctRaw = (attrVal !== null && attrVal !== undefined && attrVal !== '')
      ? parseInt(String(attrVal), 10)
      : (progBar ? (isRemoteUrl ? 100 : 0) : (url ? 100 : 0));
    if ((!Number.isFinite(pctRaw) || pctRaw === 0) && (statusText.includes('100%') || statusText.includes('১০০%') || detWidth === '100%' || hasCheckIcon)) {
      pctRaw = 100;
    }
    const progressPct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : 0;

    const errNode = col?.querySelector('.v-input.error--text .v-messages__message, .v-messages.error--text .v-messages__message, .v-messages__message.error--text, .fc-media-upload-status .error--text');
    const errText = errNode ? String(errNode.textContent || '').trim() : '';
    const hasError = Boolean(errText);

    const file = inputEl?.files?.[0] || null;
    const hasFile = Boolean(file);
    const fileSizeKb = file ? Math.round(file.size / 1024) : 0;
    const isPreviewReady = Boolean(url && (isRemoteUrl || url.startsWith('blob:') || url.startsWith('data:')));
    const isUpload100 = progressPct === 100 || statusText.includes('100%') || statusText.includes('১০০%') || (detWidth === '100%' && hasCheckIcon);

    let status = 'missing';
    if (hasError) status = 'error';
    else if (isUpload100 || (isPreviewReady && (isRemoteUrl || !progBar))) status = 'ok';
    else if (hasFile || (progressPct > 0 && progressPct < 100) || isPreviewReady) status = 'uploading';

    return {
      key: slotKey,
      label: labelBn,
      inputEl,
      col,
      url,
      hasFile,
      fileSizeKb,
      progressPct,
      hasError,
      errText,
      ok: status === 'ok',
      status
    };
  }

  function inspectSection3Media(tab9Root = null) {
    const scope = tab9Root || document.querySelector('[data-family-card-tab="9"]');
    const photo = inspectMediaSlot(scope, 'photo', 'image', '.fc-photo-preview', 'আবেদনকারীর ছবি');
    const signature = inspectMediaSlot(scope, 'signature', 'signature', '.fc-signature-preview', 'স্বাক্ষর');
    const house = inspectMediaSlot(scope, 'house', 'house_image', '.fc-house-preview', 'বাড়ির ছবি');
    const slots = [photo, signature, house];
    const completedCount = slots.filter(s => s.ok).length;
    const issues = slots.filter(s => !s.ok).map(s => {
      if (s.status === 'error') return `${s.label}: ${s.errText}`;
      if (s.status === 'uploading') return `${s.label} আপলোড হচ্ছে (${toBnDigits(s.progressPct)}%)`;
      return `${s.label} আপলোড বাকি`;
    });
    return {
      photo,
      signature,
      house,
      slots,
      completedCount,
      allValid: completedCount === 3 && slots.every(s => !s.hasError),
      issues
    };
  }

  function injectSection3ValidatorBar(tab9, mediaState) {
    if (!tab9 || !isPanelActiveVisible(tab9)) return;
    const wrap = tab9.querySelector('.v-expansion-panel-content__wrap') || tab9;
    if (!wrap) return;

    const pillCls = mediaState.allValid ? 'ok' : '';
    const chipHtml = mediaState.slots.map(s => {
      const icon = s.ok ? '✅' : (s.status === 'uploading' ? '⏳' : (s.status === 'error' ? '❌' : '⚠️'));
      const rightTxt = s.ok
        ? (s.progressPct ? `${toBnDigits(s.progressPct)}%` : 'সম্পন্ন')
        : (s.status === 'uploading' ? `${toBnDigits(s.progressPct)}%` : (s.status === 'error' ? 'ত্রুটি' : 'বাকি'));
      return `<div class="fc-s3v-chip ${s.status}" title="${escapeHtml(s.errText || s.url || s.label)}"><span>${icon} ${escapeHtml(s.label)}</span><span>${rightTxt}</span></div>`;
    }).join('');

    const html = `
      <div class="fc-s3v-head">
        <span>🛡️ <b>স্টেপ ৩ ভ্যালিডেশন: ছবি, স্বাক্ষর ও বাড়ির ছবি</b> <small style="opacity:0.8;">(JPG/PNG · ≤২০০ KB · বাড়ি ≤৬০০×৪০০)</small></span>
        <span class="fc-s2-pill ${pillCls}">${toBnDigits(mediaState.completedCount)}/৩ ভ্যালিডেটেড</span>
      </div>
      <div class="fc-s3v-grid">${chipHtml}</div>
      ${mediaState.issues.length ? `<div style="font-size:11px; color:#b45309; font-weight:700;">⏳ করণীয়: ${escapeHtml(mediaState.issues.join(' • '))}</div>` : '<div style="font-size:11px; color:#15803d; font-weight:700;">✅ ৩টি প্রয়োজনীয় ছবিই সরকারি শর্ত অনুযায়ী ১০০% আপলোড সম্পন্ন!</div>'}
      <div class="fc-s2-actions">
        <button type="button" class="fc-s2-btn" style="background:#0f766e;color:#fff;" data-s3-act="capture-photo">📷 আবেদনকারীর ছবি তুলুন</button>
        <button type="button" class="fc-s2-btn" style="background:#0284c7;color:#fff;" data-s3-act="pick-photo">🖼️ গ্যালারি থেকে ছবি</button>
        <button type="button" class="fc-s2-btn primary" data-s3-act="validate">🔍 স্টেপ ৩ যাচাই করুন</button>
      </div>
    `;

    let bar = wrap.querySelector('#fc-section3-validator');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section3-validator';
      if (typeof wrap.insertBefore === 'function') wrap.insertBefore(bar, wrap.firstChild || null);
      else wrap.appendChild(bar);
    }
    if (bar.dataset.lastHtml !== html) {
      bar.dataset.lastHtml = html;
      bar.innerHTML = html;
    }

    if (!bar.__fcS3Bound) {
      bar.__fcS3Bound = true;
      bar.addEventListener('click', (e) => {
        const actEl = e.target.closest('[data-s3-act]');
        if (!actEl) return;
        const act = actEl.getAttribute('data-s3-act');
        if (act === 'capture-photo') {
          if (typeof openExtStep3PhotoCapture === 'function') openExtStep3PhotoCapture(tab9);
          return;
        }
        if (act === 'pick-photo') {
          if (typeof pickExtStep3PhotoFile === 'function') pickExtStep3PhotoFile(tab9);
          return;
        }
        if (act !== 'validate') return;
        const latest = inspectSection3Media(tab9);
        injectSection3ValidatorBar(tab9, latest);
        updateSummaryBadge(true);
        if (latest.allValid) {
          showToast('✅ স্টেপ ৩ ভ্যালিডেশন সফল: ছবি, স্বাক্ষর ও বাড়ির ছবি ১০০% প্রস্তুত!');
        } else {
          showToast(`⚠️ স্টেপ ৩ অসম্পূর্ণ (${toBnDigits(latest.completedCount)}/৩): ${latest.issues[0] || 'মিডিয়া যাচাই করুন'}`);
        }
      });
    }
  }

  async function applyExtStep3PhotoDataUrlToPortal(tab9Root, dataUrl) {
    if (!dataUrl || typeof DataTransfer === 'undefined') return false;
    const scope = tab9Root || document.querySelector('[data-family-card-tab="9"]') || document;
    const target = scope.querySelector('#image') || document.getElementById('image') || scope.querySelector('input[type="file"]');
    const f = typeof dataUrlToExtFile === 'function' ? dataUrlToExtFile(dataUrl, `applicant_photo_${Date.now()}.jpg`) : null;
    if (!target || !f) {
      showToast('⚠️ স্টেপ ৩ ছবি ইনপুট (#image) খুঁজে পাওয়া যায়নি।');
      return false;
    }
    const dt = new DataTransfer();
    dt.items.add(f);
    target.files = dt.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.dispatchEvent(new Event('input', { bubbles: true }));
    if (lastExtractedData && typeof lastExtractedData === 'object') {
      lastExtractedData.applicant_photo_data = dataUrl;
    }
    if (activeLockedMedia && typeof activeLockedMedia === 'object') {
      activeLockedMedia.photoData = dataUrl;
    }
    setTimeout(() => {
      try { traceSection3Media(); } catch (_) {}
      try { updateSummaryBadge(true); } catch (_) {}
    }, 300);
    showToast('✅ আবেদনকারীর ছবি স্টেপ ৩-এ সংযুক্ত হয়েছে!');
    return true;
  }

  function pickExtStep3PhotoFile(tab9Root) {
    let hiddenInp = document.getElementById('fc-s3-photo-file-picker');
    if (!hiddenInp) {
      hiddenInp = document.createElement('input');
      hiddenInp.type = 'file';
      hiddenInp.id = 'fc-s3-photo-file-picker';
      hiddenInp.accept = 'image/jpeg,image/jpg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
      hiddenInp.style.display = 'none';
      document.body.appendChild(hiddenInp);
    }
    hiddenInp.onchange = async () => {
      const f = hiddenInp.files?.[0];
      hiddenInp.value = '';
      if (!f) return;
      try {
        const fitted = await compressAndFitImage(f, 1000, 1000, 190 * 1024, true);
        const reader = new FileReader();
        reader.onload = async () => {
          const rawUrl = String(reader.result || '');
          if (rawUrl) await applyExtStep3PhotoDataUrlToPortal(tab9Root, rawUrl);
        };
        reader.readAsDataURL(fitted.file);
      } catch (_) {
        showToast('⚠️ ছবি পড়া যায়নি।');
      }
    };
    hiddenInp.click();
  }

  async function openExtStep3PhotoCapture(tab9Root) {
    let camStream = null;
    let facing = 'environment';
    let camModal = document.getElementById('fc-s3-cam-modal');
    if (camModal) camModal.remove();

    camModal = document.createElement('div');
    camModal.id = 'fc-s3-cam-modal';
    camModal.style.cssText = 'position:fixed;inset:0;z-index:2147483645;background:rgba(15,23,42,0.88);display:flex;align-items:center;justify-content:center;padding:12px;';
    camModal.innerHTML = `
      <div style="width:100%;max-width:440px;background:#0f172a;color:#fff;border-radius:16px;padding:12px;border:1.5px solid #38bdf8;box-shadow:0 20px 48px rgba(0,0,0,0.45);display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:13.5px;">👤 আবেদনকারীর ছবি তুলুন (ধাপ ৩)</strong>
          <button type="button" id="fc-s3-cam-close" style="background:#1e293b;color:#fff;border:1px solid #475569;border-radius:8px;padding:4px 10px;cursor:pointer;font-weight:700;">✕ বন্ধ</button>
        </div>
        <div style="position:relative;width:100%;aspect-ratio:3/4;max-height:58vh;background:#020617;border-radius:12px;overflow:hidden;display:flex;align-items:center;justify-content:center;">
          <video id="fc-s3-cam-video" playsinline autoplay muted style="width:100%;height:100%;object-fit:cover;"></video>
          <div style="position:absolute;inset:12%;border:2px dashed rgba(56,189,248,0.85);border-radius:14px;pointer-events:none;"></div>
        </div>
        <div style="display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap;">
          <button type="button" id="fc-s3-cam-flip" style="background:#1e293b;color:#fff;border:1px solid #475569;border-radius:10px;padding:8px 11px;cursor:pointer;font-size:12px;font-weight:700;">🔄 ক্যামেরা</button>
          <button type="button" id="fc-s3-cam-snap" style="flex:1;background:#059669;color:#fff;border:none;border-radius:10px;padding:9px 14px;cursor:pointer;font-size:13px;font-weight:800;">📸 ছবি তুলুন</button>
          <button type="button" id="fc-s3-cam-gallery" style="background:#0284c7;color:#fff;border:none;border-radius:10px;padding:8px 11px;cursor:pointer;font-size:12px;font-weight:700;">🖼️ গ্যালারি</button>
        </div>
      </div>
    `;
    document.body.appendChild(camModal);

    const stopCam = () => {
      if (camStream) {
        try { camStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
        camStream = null;
      }
      if (camModal) camModal.style.display = 'none';
    };

    const startStream = async () => {
      if (camStream) {
        try { camStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
        camStream = null;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('No getUserMedia');
      }
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false
      });
      const vid = document.getElementById('fc-s3-cam-video');
      if (vid) {
        vid.srcObject = camStream;
        try { await vid.play(); } catch (_) {}
      }
    };

    document.getElementById('fc-s3-cam-close').onclick = () => { stopCam(); camModal.remove(); };
    document.getElementById('fc-s3-cam-gallery').onclick = () => { stopCam(); camModal.remove(); pickExtStep3PhotoFile(tab9Root); };
    document.getElementById('fc-s3-cam-flip').onclick = async () => {
      facing = facing === 'environment' ? 'user' : 'environment';
      try { await startStream(); } catch (_) { showToast('⚠️ অন্য ক্যামেরা পাওয়া যায়নি'); }
    };
    document.getElementById('fc-s3-cam-snap').onclick = async () => {
      const vid = document.getElementById('fc-s3-cam-video');
      if (!vid || !vid.videoWidth) return;
      const cv = document.createElement('canvas');
      const maxEdge = 900;
      const sc = Math.min(1, maxEdge / Math.max(vid.videoWidth, vid.videoHeight));
      cv.width = Math.max(1, Math.round(vid.videoWidth * sc));
      cv.height = Math.max(1, Math.round(vid.videoHeight * sc));
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(vid, 0, 0, cv.width, cv.height);
      const dataUrl = cv.toDataURL('image/jpeg', 0.88);
      stopCam();
      camModal.remove();
      await applyExtStep3PhotoDataUrlToPortal(tab9Root, dataUrl);
    };

    try {
      await startStream();
    } catch (_) {
      stopCam();
      camModal.remove();
      showToast('📷 লাইভ ক্যামেরা চালু হয়নি — গ্যালারি থেকে ছবি দিন');
      pickExtStep3PhotoFile(tab9Root);
    }
  }

  function traceSection3Media() {
    const imgInput = document.getElementById('image');
    const sigInput = document.getElementById('signature');
    const houseInput = document.getElementById('house_image');

    if (imgInput) attachMediaGuardian(imgInput, 'photo');
    if (sigInput) attachMediaGuardian(sigInput, 'signature');
    if (houseInput) attachMediaGuardian(houseInput, 'house');

    const tab9 = document.querySelector('[data-family-card-tab="9"]');
    const s3Panel = tab9 ||
                    document.querySelector('.fc-media-row') ||
                    document.querySelector('.fc-photo-preview') ||
                    imgInput;

    const hud = document.getElementById('fc-section3-hud');
    const isS3Visible = tab9 ? isPanelActiveVisible(tab9) : isPanelActiveVisible(s3Panel);
    if (!s3Panel || !isS3Visible) {
      if (hud && hud.style.display !== 'none') hud.style.display = 'none';
      return;
    }

    const mediaState = inspectSection3Media(tab9);
    if (tab9) injectSection3ValidatorBar(tab9, mediaState);

    injectSection3HUD();
    const hudEl = document.getElementById('fc-section3-hud');
    if (hudEl && hudEl.style.display !== 'block') hudEl.style.display = 'block';

    const { photo, signature, house, completedCount } = mediaState;
    const hudHash = `${photo.status}|${photo.progressPct}|${signature.status}|${signature.progressPct}|${house.status}|${house.progressPct}|${completedCount}`;
    if (hudHash !== lastHudMediaHash) {
      lastHudMediaHash = hudHash;
      function updateBadge(badgeId, slot, doneText) {
        const el = document.getElementById(badgeId);
        if (!el) return;
        if (slot.status === 'error') {
          el.className = 'fc-s3-badge fc-s3-badge-err';
          el.textContent = '❌ ত্রুটি';
        } else if (slot.ok) {
          el.className = 'fc-s3-badge fc-s3-badge-done';
          el.textContent = doneText || '✅ আপলোড সম্পন্ন';
        } else if (slot.status === 'uploading') {
          el.className = 'fc-s3-badge fc-s3-badge-ready';
          el.textContent = slot.progressPct > 0 ? `⏳ ${toBnDigits(slot.progressPct)}%` : '⏳ প্রস্তুত/আপলোড';
        } else {
          el.className = 'fc-s3-badge fc-s3-badge-pending';
          el.textContent = '⏳ বাকি';
        }
      }

      updateBadge('fc-s3-status-photo', photo, '✅ ছবি সম্পন্ন');
      updateBadge('fc-s3-status-sig', signature, '✅ স্বাক্ষর সম্পন্ন');
      updateBadge('fc-s3-status-house', house, '✅ বাড়ি সম্পন্ন');

      const ratioEl = document.getElementById('fc-s3-ratio');
      const progEl = document.getElementById('fc-s3-progress');
      const bnDigits = ['০', '১', '২', '৩'];

      if (ratioEl) ratioEl.textContent = `${bnDigits[completedCount]}/৩`;
      if (progEl) progEl.style.width = `${Math.round((completedCount / 3) * 100)}%`;
    }

    const currentHash = `${photo.url}|${signature.url}|${house.url}|${completedCount}`;
    if (completedCount > 0 && currentHash !== lastSyncedMediaHash) {
      lastSyncedMediaHash = currentHash;
      syncMediaToFirestore({
        applicant_photo_url: photo.url || '',
        signature_url: signature.url || '',
        house_photo_url: house.url || '',
        completed_count: completedCount
      });
    }
  }

  async function syncMediaToFirestore(mediaData) {
    try {
      const cleanId = getSafeFamilyDocId(lastExtractedData);
      if (!cleanId) return;

      const fields = {
        section3_verified: { booleanValue: mediaData.completed_count === 3 },
        section3_completed_count: { integerValue: String(mediaData.completed_count) },
        section3_updated_at: { timestampValue: new Date().toISOString() }
      };
      const updateMask = [
        'updateMask.fieldPaths=section3_verified',
        'updateMask.fieldPaths=section3_completed_count',
        'updateMask.fieldPaths=section3_updated_at'
      ];

      if (mediaData.applicant_photo_url) {
        fields.applicant_photo_url = { stringValue: mediaData.applicant_photo_url };
        updateMask.push('updateMask.fieldPaths=applicant_photo_url');
      }
      if (mediaData.signature_url) {
        fields.signature_url = { stringValue: mediaData.signature_url };
        updateMask.push('updateMask.fieldPaths=signature_url');
      }
      if (mediaData.house_photo_url) {
        fields.house_photo_url = { stringValue: mediaData.house_photo_url };
        updateMask.push('updateMask.fieldPaths=house_photo_url');
      }

      const res = await fetchExtApi(CARDS_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ familyId: cleanId, fields })
      });
      console.log('[FamilyCard Extension] Section 3 media synced to R2 for family ID:', cleanId, res.ok);

      const cloudStatEl = document.getElementById('fc-s3-cloud-stat');
      if (cloudStatEl && res.ok) {
        cloudStatEl.textContent = `☁️ ক্লাউডে সংরক্ষিত (আইডি: ${cleanId})`;
        cloudStatEl.style.color = '#166534';
      }
    } catch (e) {
      console.warn('[FamilyCard Extension] Firestore media sync notice:', e.message);
    }
  }

  // --- SECTION 4: ADDRESS (যোগাযোগের তথ্য - ফ্যামিলি কার্ড তথ্য সংগ্রহের ঠিকানা) ---
  function isNodeBetweenInOrder(node, startNode, endNode, rootScope) {
    if (typeof node.compareDocumentPosition === 'function' && typeof Node !== 'undefined') {
      const afterStart = (node.compareDocumentPosition(startNode) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
      const beforeEnd = !endNode || ((node.compareDocumentPosition(endNode) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
      return afterStart && beforeEnd;
    }
    const nodes = [];
    const walk = (cur) => {
      nodes.push(cur);
      if (cur.children) Array.from(cur.children).forEach(walk);
    };
    walk(rootScope || document.body);
    const iNode = nodes.indexOf(node);
    const iStart = nodes.indexOf(startNode);
    const iEnd = endNode ? nodes.indexOf(endNode) : -1;
    if (iNode === -1 || iStart === -1) return false;
    return iNode > iStart && (iEnd === -1 || iNode < iEnd);
  }

  function getSection4AddressElements(includeHidden = false) {
    const tab2 = document.querySelector('[data-family-card-tab="2"]');
    if (!includeHidden && tab2 && !isPanelActiveVisible(tab2)) {
      return { tab2, isVisible: false, postCodeInput: null, villageInput: null, permSameCheckbox: null, permPostInput: null, permVillageInput: null };
    }
    const scope = tab2 || Array.from(document.querySelectorAll('[data-family-card-tab], .v-expansion-panel')).find(isPanelActiveVisible) || null;
    if (!scope) {
      return { tab2: null, isVisible: false, postCodeInput: null, villageInput: null, permSameCheckbox: null, permPostInput: null, permVillageInput: null };
    }
    const rawHeaderNodes = Array.from(scope.querySelectorAll('.v-chip, .v-chip__content, h3, h4, h5, .text-subtitle-1, .text-subtitle-2, p, strong, span'));
    const findSectionHeader = (predFn) => {
      const chipMatch = rawHeaderNodes.find((el) => el.classList?.contains('v-chip') && predFn(normalizeBn(el.textContent)));
      if (chipMatch) return chipMatch;
      return rawHeaderNodes.find((el) => predFn(normalizeBn(el.textContent))) || null;
    };
    const collectionChip = findSectionHeader((t) => t === 'ফ্যামিলি কার্ড তথ্য সংগ্রহের ঠিকানা' || t.includes('তথ্য সংগ্রহের ঠিকানা'));
    const permanentChip = findSectionHeader((t) => (t === 'স্থায়ী ঠিকানা' || t === 'স্থায়ী ঠিকানা' || ((t.includes('স্থায়ী ঠিকানা') || t.includes('স্থায়ী ঠিকানা')) && t.length <= 42)) && !t.includes('একই') && !t.includes('ক্লিক'));

    if (!collectionChip) {
      return { tab2, isVisible: isPanelActiveVisible(scope), postCodeInput: null, villageInput: null, permSameCheckbox: null, permPostInput: null, permVillageInput: null };
    }

    const allInputs = Array.from(scope.querySelectorAll('input:not([type="hidden"])'));

    let postCodeInput = null;
    let villageInput = null;
    let permPostInput = null;
    let permVillageInput = null;
    const postInputCands = [];
    const vilInputCands = [];

    for (const inp of allInputs) {
      if (inp.type === 'checkbox' || inp.type === 'radio') continue;
      const parentCol = inp.closest('.col, [class*="col-"]') || inp.closest('.v-input')?.parentElement || inp.parentElement;
      const labelText = normalizeBn(parentCol?.querySelector('label')?.textContent || inp.closest('.v-input')?.querySelector('label')?.textContent || '');
      const isPost = labelText.includes('পোস্ট কোড');
      const isVil = !isPost && (labelText.includes('গ্রাম') || labelText.includes('বাড়ি নং') || labelText.includes('বাড়ি নং') || labelText.includes('সেকশন') || labelText.includes('মহল্লা') || labelText.includes('বাসা'));
      if (isPost) postInputCands.push(inp);
      if (isVil) vilInputCands.push(inp);

      const inCollection = isNodeBetweenInOrder(inp, collectionChip, permanentChip, scope);
      const inPermanent = Boolean(permanentChip) && isNodeBetweenInOrder(inp, permanentChip, null, scope);

      if (inCollection && !inp.disabled && !inp.readOnly) {
        if (isPost && !postCodeInput) postCodeInput = inp;
        else if (isVil && !villageInput) villageInput = inp;
      } else if (inPermanent) {
        if (isPost && !permPostInput) permPostInput = inp;
        else if (isVil && !permVillageInput) permVillageInput = inp;
      }
    }
    if (!permPostInput && postInputCands.length >= 2) {
      permPostInput = postInputCands.find((el) => el !== postCodeInput) || null;
    }
    if (!permVillageInput && vilInputCands.length >= 2) {
      permVillageInput = vilInputCands.find((el) => el !== villageInput) || null;
    }

    const readSec4SelectVal = (colNode) => normalizeBn(colNode?.querySelector('.v-select__selection')?.textContent || '');
    const allScopeCols = Array.from(scope.querySelectorAll('.col, [class*="col-"]'));
    const getSec4ColsBetween = (startEl, endEl) => allScopeCols.filter((c) => isNodeBetweenInOrder(c, startEl, endEl, scope));
    const pickSec4SelectCol = (colsList, kws) => colsList.find((c) => {
      const lbl = normalizeBn(c.querySelector('label')?.textContent || '');
      return c.querySelector('.v-select') && kws.some((k) => lbl.includes(normalizeBn(k)));
    }) || null;

    const sec4KeyDefs = {
      division: ['বিভাগ'],
      district: ['জেলা'],
      areaType: ['এলাকার ধরন', 'এলাকার ধরণ'],
      upazila: ['উপজেলা'],
      subLocation: ['সাব লোকেশন'],
      union: ['ইউনিয়ন', 'ইউনিয়ন'],
      ward: ['ওয়ার্ড', 'ওয়ার্ড']
    };
    const colSelectCols = getSec4ColsBetween(collectionChip, permanentChip);
    const permSelectCols = permanentChip ? getSec4ColsBetween(permanentChip, null) : [];
    const colColsByKey = {};
    const colSelects = {};
    const permColsByKey = {};
    const permSelects = {};

    for (const [k, kws] of Object.entries(sec4KeyDefs)) {
      const cCol = pickSec4SelectCol(colSelectCols, kws);
      colColsByKey[k] = cCol;
      colSelects[k] = readSec4SelectVal(cCol);
      let pCol = pickSec4SelectCol(permSelectCols, kws);
      if (!pCol) {
        const allMatching = allScopeCols.filter((c) => {
          const lbl = normalizeBn(c.querySelector('label')?.textContent || '');
          return c.querySelector('.v-select') && kws.some((kw) => lbl.includes(normalizeBn(kw)));
        });
        if (allMatching.length >= 2) {
          pCol = allMatching.find((c) => c !== cCol) || null;
        }
      }
      permColsByKey[k] = pCol;
      permSelects[k] = readSec4SelectVal(pCol);
    }

    const cbList = Array.from(scope.querySelectorAll('input[type="checkbox"], [role="checkbox"]'));
    const permSameCheckbox = cbList.find((cb) => {
      const lblTxt = normalizeBn(cb.closest?.('.v-input')?.textContent || cb.parentElement?.textContent || '');
      return lblTxt.includes('একই') || lblTxt.includes('সংগ্রহ');
    }) || cbList[0] || scope.querySelector('input[type="checkbox"]') || scope.querySelector('[role="checkbox"]') || null;

    return {
      tab2: scope,
      isVisible: isPanelActiveVisible(scope),
      postCodeInput,
      villageInput,
      permSameCheckbox,
      permPostInput,
      permVillageInput,
      colColsByKey,
      colSelects,
      permColsByKey,
      permSelects
    };
  }

  function isSection4PortalLoading(scope = null) {
    const root = scope || (typeof document !== 'undefined' ? document.querySelector('[data-family-card-tab="2"]') : null);
    if (!root || typeof root.querySelector !== 'function') return false;
    return Boolean(root.querySelector('.v-progress-linear--visible, .v-progress-linear__indeterminate--active'));
  }

  async function waitForSection4LoadingDone(scope = null, maxWaitMs = 2200) {
    if (!scope || !isSection4PortalLoading(scope)) return true;
    const started = Date.now();
    while (Date.now() - started < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 120));
      if (!isSection4PortalLoading(scope)) {
        await new Promise((r) => setTimeout(r, 90));
        return true;
      }
    }
    return false;
  }

  function buildAddressSelectCandidates(key, rawVal) {
    const val = String(rawVal || '').trim();
    if (!val) return [];
    const norm = normalizeBn(val);
    if (key === 'ward') {
      const digits = normalizeDigits(val).replace(/[^0-9]/g, '');
      const num = digits ? Number(digits) : NaN;
      if (Number.isFinite(num) && num > 0) {
        const twoEn = String(num).padStart(2, '0');
        const twoBn = toBnDigits(twoEn);
        const oneBn = toBnDigits(String(num));
        return Array.from(new Set([norm, val, `ওয়ার্ড নং ${twoBn}`, `ওয়ার্ড নং ${twoBn}`, `ওয়ার্ড নং ${oneBn}`, `ওয়ার্ড ${twoBn}`, twoBn, oneBn, `Ward ${twoEn}`]));
      }
    }
    if (key === 'subLocation' && /ইউনি/.test(norm)) return Array.from(new Set([norm, 'ইউনিয়ন', 'ইউনিয়ন', val]));
    if (key === 'areaType' && /উপজেলা/.test(norm)) return Array.from(new Set([norm, 'উপজেলা', val]));
    return Array.from(new Set([val, norm]));
  }

  function isS4CheckboxChecked(cb) {
    if (!cb) return false;
    const aria = typeof cb.getAttribute === 'function' ? cb.getAttribute('aria-checked') : null;
    if (aria === 'true') return true;
    if (aria === 'false') return false;
    return Boolean(cb.checked || cb.closest?.('.v-input--is-dirty'));
  }

  async function setS4CheckboxState(cb, wantChecked) {
    if (!cb) return false;
    const cur = typeof isS4CheckboxChecked === 'function' ? isS4CheckboxChecked(cb) : Boolean(cb.checked);
    if (cur === wantChecked) return false;
    const clickTarget = cb.closest?.('.v-input--selection-controls__input')?.querySelector('input[type="checkbox"]') || cb;
    if (typeof clickTarget.click === 'function') clickTarget.click();
    await new Promise((r) => setTimeout(r, 55));
    const afterClick = typeof isS4CheckboxChecked === 'function' ? isS4CheckboxChecked(cb) : Boolean(cb.checked);
    if (afterClick !== wantChecked) {
      if (typeof clickTarget.checked === 'boolean') clickTarget.checked = wantChecked;
      if (typeof clickTarget.dispatchEvent === 'function') {
        clickTarget.dispatchEvent(new Event('input', { bubbles: true }));
        clickTarget.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 45));
    }
    return true;
  }

  const FC_S4_ADDR_CACHE_KEY = 'fc_s4_addr_cache_v1';

  async function syncAddressDropdownMap(scope = null, sectionKind = 'col', addrData = {}, opts = {}) {
    const includeHidden = Boolean(opts.includeHidden);
    const waitMs = opts.waitForOptionsMs || 1800;
    const explicitUserAction = Boolean(opts.explicitUserAction);
    const mirrorCollection = Boolean(opts.mirrorCollection);
    const keysOrder = ['division', 'district', 'areaType', 'upazila', 'subLocation', 'union', 'ward'];
    let changed = false;
    let parentChanged = false;
    const resolvedCache = {};

    for (const k of keysOrder) {
      if (parentChanged && typeof waitForSection4LoadingDone === 'function') {
        await waitForSection4LoadingDone(scope, 1600);
      }
      let curEls = getSection4AddressElements(includeHidden);
      let dstCol = sectionKind === 'perm' ? curEls.permColsByKey?.[k] : curEls.colColsByKey?.[k];
      if (!dstCol) continue;

      if (parentChanged && (dstCol.classList?.contains('v-input--is-disabled') || dstCol.querySelector?.('input[disabled]'))) {
        const waitStart = Date.now();
        while (Date.now() - waitStart < 700) {
          await new Promise((r) => setTimeout(r, 50));
          curEls = getSection4AddressElements(includeHidden);
          dstCol = sectionKind === 'perm' ? curEls.permColsByKey?.[k] : curEls.colColsByKey?.[k];
          if (!dstCol || (!dstCol.classList?.contains('v-input--is-disabled') && !dstCol.querySelector?.('input[disabled]'))) break;
        }
      }
      if (!dstCol) continue;
      if (dstCol.classList?.contains('v-input--is-disabled') || dstCol.querySelector?.('input[disabled]')) continue;
      if (!explicitUserAction && dstCol.dataset?.fcS4UserEdited === 'true') continue;

      const preferAddrForK = Boolean(opts.preferAddrDataKeys?.[k]) && Boolean(addrData[k]);
      const rawVal = sectionKind === 'perm' && mirrorCollection && !preferAddrForK
        ? (curEls.colSelects?.[k] || addrData[k] || '')
        : (addrData[k] || curEls.colSelects?.[k] || '');
      if (!rawVal) continue;

      const cands = typeof buildAddressSelectCandidates === 'function' ? buildAddressSelectCandidates(k, rawVal) : [rawVal];
      const curText = normalizeBn(dstCol.querySelector?.('.v-select__selection')?.textContent || '');
      const alreadyOk = curText && cands.some((c) => normalizeBn(c) === curText || (typeof normOptionText === 'function' && normOptionText(c) === normOptionText(curText)));
      if (!alreadyOk) {
        const tagPrefix = sectionKind === 'perm' ? 'fcS4Perm' : 'fcS4Col';
        const picked = await selectSingleVuetifyOption(dstCol, cands, { tagAttr: `${tagPrefix}_${k}`, waitForOptionsMs: waitMs });
        if (picked) {
          changed = true;
          parentChanged = true;
          resolvedCache[k] = rawVal;
          await new Promise((r) => setTimeout(r, 55));
          if (typeof waitForSection4LoadingDone === 'function') await waitForSection4LoadingDone(scope || curEls.tab2, 1600);
        } else {
          parentChanged = false;
        }
      } else {
        resolvedCache[k] = curText;
      }
    }
    if (sectionKind === 'col' && Object.keys(resolvedCache).length >= 3) {
      try { localStorage.setItem(FC_S4_ADDR_CACHE_KEY, JSON.stringify({ ...resolvedCache, savedAt: Date.now() })); } catch (_) {}
    }
    return changed;
  }

  async function syncCollectionAddressDropdowns(scope = null, addrData = {}, waitMs = 1800, opts = {}) {
    const els = getSection4AddressElements(false);
    if (!els || !els.colColsByKey) return false;
    return syncAddressDropdownMap(scope || els.tab2, 'col', addrData, {
      waitForOptionsMs: waitMs,
      explicitUserAction: Boolean(opts.explicitUserAction)
    });
  }

  async function syncPermanentAddressFromCollection(scope = null, opts = {}) {
    if (typeof isSyncingSection4Dropdowns !== 'undefined' && isSyncingSection4Dropdowns && !opts.allowReentry) return false;
    const manageLock = typeof isSyncingSection4Dropdowns !== 'undefined' && !opts.allowReentry;
    if (manageLock) isSyncingSection4Dropdowns = true;
    try {
      const els = getSection4AddressElements(Boolean(opts.includeHidden));
      const tab2 = scope || els.tab2;
      if (!tab2) return false;

      const postDigits = normalizeDigits(String(opts.postcode || els.postCodeInput?.value || '')).replace(/[^0-9]/g, '');
      const villageVal = String(opts.village || els.villageInput?.value || '').trim();
      const force = Boolean(opts.force);
      const explicitUserAction = Boolean(opts.explicitUserAction);

      if (els.permSameCheckbox) {
        const isChecked = isS4CheckboxChecked(els.permSameCheckbox);
        if (!isChecked) {
          await setS4CheckboxState(els.permSameCheckbox, true);
          await new Promise((r) => setTimeout(r, 120));
          await waitForSection4LoadingDone(tab2, 2400);
        } else {
          if (isSection4PortalLoading(tab2)) await waitForSection4LoadingDone(tab2, 1800);
          const checkNowEls = getSection4AddressElements(Boolean(opts.includeHidden));
          const permDivCol = checkNowEls.permColsByKey?.division;
          const permDivDisabled = Boolean(permDivCol && (permDivCol.classList?.contains('v-input--is-disabled') || permDivCol.querySelector?.('input[disabled]')));
          const hasDisabledEmptyPerm = Boolean(
            (checkNowEls.permPostInput && (checkNowEls.permPostInput.disabled || checkNowEls.permPostInput.readOnly) && !String(checkNowEls.permPostInput.value || '').trim() && postDigits) ||
            (checkNowEls.permVillageInput && (checkNowEls.permVillageInput.disabled || checkNowEls.permVillageInput.readOnly) && !String(checkNowEls.permVillageInput.value || '').trim() && villageVal) ||
            (permDivDisabled && !checkNowEls.permSelects?.division && Boolean(checkNowEls.colSelects?.division))
          );
          if (hasDisabledEmptyPerm && (explicitUserAction || !tab2.dataset?.fcS4Retoggled)) {
            if (tab2.dataset) tab2.dataset.fcS4Retoggled = '1';
            await setS4CheckboxState(els.permSameCheckbox, false);
            await new Promise((r) => setTimeout(r, 90));
            await setS4CheckboxState(els.permSameCheckbox, true);
            await new Promise((r) => setTimeout(r, 140));
            await waitForSection4LoadingDone(tab2, 2400);
          }
        }
      }

      const latestEls = getSection4AddressElements(Boolean(opts.includeHidden));
      if (latestEls.permPostInput && postDigits && !latestEls.permPostInput.disabled && !latestEls.permPostInput.readOnly) {
        const permPostEdited = latestEls.permPostInput.dataset?.fcS4UserEdited === 'true';
        const isFocused = typeof document !== 'undefined' && document.activeElement === latestEls.permPostInput;
        if (!isFocused && (explicitUserAction || !permPostEdited)) {
          setReactiveValue(latestEls.permPostInput, postDigits, { ignoreUserGuard: force || explicitUserAction, respectNonEmpty: false });
        }
      }
      if (latestEls.permVillageInput && villageVal && !latestEls.permVillageInput.disabled && !latestEls.permVillageInput.readOnly) {
        const permVilEdited = latestEls.permVillageInput.dataset?.fcS4UserEdited === 'true';
        const isFocused = typeof document !== 'undefined' && document.activeElement === latestEls.permVillageInput;
        if (!isFocused && (explicitUserAction || !permVilEdited)) {
          setReactiveValue(latestEls.permVillageInput, villageVal, { ignoreUserGuard: force || explicitUserAction, respectNonEmpty: false });
        }
      }

      await syncAddressDropdownMap(tab2, 'perm', opts.step4 || {}, {
        includeHidden: opts.includeHidden,
        mirrorCollection: true,
        preferAddrDataKeys: opts.preferAddrDataKeys || null,
        explicitUserAction,
        waitForOptionsMs: 2200
      });
      return true;
    } finally {
      if (manageLock) isSyncingSection4Dropdowns = false;
    }
  }

  function getSection4CollectionInputs() {
    const { postCodeInput, villageInput } = getSection4AddressElements(false);
    return { postCodeInput, villageInput };
  }

  function inspectSection4Address(tab2Root = null) {
    const els = getSection4AddressElements(true);
    const hasDom = Boolean(els.postCodeInput || els.villageInput || els.permPostInput || els.permVillageInput);
    const isLoading = isSection4PortalLoading(els.tab2 || tab2Root);
    const postcodeRaw = els.postCodeInput ? String(els.postCodeInput.value || '') : '';
    const postcode = normalizeDigits(postcodeRaw).replace(/[^0-9]/g, '');
    const village = els.villageInput ? String(els.villageInput.value || '').trim() : '';

    const permCb = els.permSameCheckbox;
    const permSameChecked = Boolean(
      permCb && (permCb.checked || permCb.getAttribute('aria-checked') === 'true' || permCb.closest?.('.v-input--is-dirty'))
    );
    const permPost = els.permPostInput ? normalizeDigits(els.permPostInput.value || '').replace(/[^0-9]/g, '') : '';
    const permVillage = els.permVillageInput ? String(els.permVillageInput.value || '').trim() : '';

    const requiredDropKeys = ['division', 'district', 'upazila', 'union', 'ward'];
    const missingColKeys = requiredDropKeys.filter((k) => Boolean(els.colColsByKey?.[k]) && !els.colSelects?.[k]);
    const missingPermKeys = requiredDropKeys.filter((k) => {
      const col = els.permColsByKey?.[k];
      if (!col) return false;
      const val = els.permSelects?.[k] || normalizeBn(col.querySelector?.('.v-select__selection')?.textContent || '');
      return !val;
    });

    const postcodeOk = /^\d{4}$/.test(postcode);
    const villageOk = village.length >= 2;
    const colDropdownsOk = missingColKeys.length === 0;
    const collectionOk = postcodeOk && villageOk && colDropdownsOk;

    const permPostOk = !els.permPostInput || /^\d{4}$/.test(permPost);
    const permVillageOk = !els.permVillageInput || permVillage.length >= 2;
    const permDropdownsOk = missingPermKeys.length === 0;
    const hasPermDom = Boolean(els.permSameCheckbox || els.permPostInput || els.permVillageInput || missingPermKeys.length > 0);
    const permOk = !hasPermDom ? true : (permPostOk && permVillageOk && permDropdownsOk);
    const allValid = hasDom ? (collectionOk && permOk) : false;

    const issues = [];
    if (hasDom) {
      if (!postcodeOk) issues.push('৪ সংখ্যার পোস্ট কোড দিন (যেমন 7721)');
      if (!villageOk) issues.push('তথ্য সংগ্রহের গ্রাম/ঠিকানা দিন');
      if (!colDropdownsOk) issues.push('তথ্য সংগ্রহের ঠিকানার বিভাগ/জেলা/উপজেলা/ইউনিয়ন/ওয়ার্ড নির্বাচন করুন');
      if (!permDropdownsOk) issues.push('স্থায়ী ঠিকানার জেলা/উপজেলা/ইউনিয়ন/ওয়ার্ড ফাঁকা আছে — "সব ফিল্ড একই কপি" চাপুন');
      if (!permPostOk) issues.push('স্থায়ী ঠিকানার ৪ সংখ্যার পোস্ট কোড দিন');
      if (!permVillageOk) issues.push('স্থায়ী ঠিকানার গ্রাম/ঠিকানা দিন');
    }

    return {
      hasDom,
      isLoading,
      els,
      postcode,
      village,
      colSelects: els.colSelects || {},
      permSelects: els.permSelects || {},
      permSameChecked,
      permPost,
      permVillage,
      postcodeOk,
      villageOk,
      colDropdownsOk,
      collectionOk,
      permPostOk,
      permVillageOk,
      permDropdownsOk,
      missingColKeys,
      missingPermKeys,
      permOk,
      allValid,
      issues
    };
  }

  function attachSection4EditGuard(inp) {
    if (!inp || inp.__fcS4GuardAttached) return;
    inp.__fcS4GuardAttached = true;
    inp.addEventListener('input', (e) => {
      if (e.isTrusted) {
        inp.dataset.fcS4UserEdited = 'true';
        inp.dataset.fcS4AutoApplied = 'true';
        if (lastAddressToolbarTab) injectSection4AddressToolbar(lastAddressToolbarTab);
      }
    });
  }

  let lastAddressToolbarTab = null;
  let isSyncingSection4Dropdowns = false;
  let isHandlingSection4 = false;
  let pendingSection4Force = false;

  async function handleSection4Address(opts = {}) {
    const force = Boolean(opts && opts.force);
    if (isHandlingSection4) {
      if (force) pendingSection4Force = true;
      return;
    }
    const els = getSection4AddressElements(false);
    const { tab2, postCodeInput, villageInput } = els;
    if (!force && tab2 && !isPanelActiveVisible(tab2)) return;
    if (!postCodeInput && !villageInput && !els.colColsByKey?.union) return;
    isHandlingSection4 = true;
    try {

    const savedCfg = getSavedAddressConfig();
    const postcode = normalizeDigits(String(savedCfg.postcode || '7721')).replace(/[^0-9]/g, '') || '7721';
    const village = savedCfg.village;
    const permSameActive = savedCfg.permSameDefault;
    const addrDropdownData = {
      division: savedCfg.division || 'ঢাকা',
      district: savedCfg.district || 'রাজবাড়ী',
      areaType: savedCfg.areaType || 'উপজেলা',
      upazila: savedCfg.upazila || 'পাংশা',
      subLocation: savedCfg.subLocation || 'ইউনিয়ন',
      union: savedCfg.union || 'কলিমহর',
      ward: savedCfg.ward || 'ওয়ার্ড নং ০৭'
    };

    if (postCodeInput) {
      attachSection4EditGuard(postCodeInput);
      const curPost = normalizeDigits(postCodeInput.value || '').replace(/[^0-9]/g, '').trim();
      const shouldFillPost = force
        ? curPost !== postcode
        : ((Boolean(savedCfg.addressLocked) && curPost !== postcode && postCodeInput.dataset.fcS4UserEdited !== 'true')
          || (!curPost && postCodeInput.dataset.fcS4UserEdited !== 'true' && postCodeInput.dataset.fcS4AutoApplied !== 'true'));
      if (shouldFillPost) {
        delete postCodeInput.dataset.fcS4UserEdited;
        setReactiveValue(postCodeInput, postcode, { ignoreUserGuard: force || Boolean(savedCfg.addressLocked) });
        postCodeInput.dataset.fcS4AutoApplied = 'true';
      }
    }

    if (villageInput) {
      attachSection4EditGuard(villageInput);
      const curVil = String(villageInput.value || '').trim();
      const shouldFillVil = force
        ? curVil !== village
        : ((Boolean(savedCfg.addressLocked) && curVil !== village && villageInput.dataset.fcS4UserEdited !== 'true')
          || (!curVil && villageInput.dataset.fcS4UserEdited !== 'true' && villageInput.dataset.fcS4AutoApplied !== 'true'));
      if (shouldFillVil) {
        delete villageInput.dataset.fcS4UserEdited;
        setReactiveValue(villageInput, village, { ignoreUserGuard: force || Boolean(savedCfg.addressLocked) });
        villageInput.dataset.fcS4AutoApplied = 'true';
      }
    }

    const dropKeys = ['division', 'district', 'areaType', 'upazila', 'subLocation', 'union', 'ward'];
    dropKeys.forEach((k) => {
      [els.colColsByKey?.[k], els.permColsByKey?.[k]].forEach((col) => {
        if (!col || col.__fcS4DropGuardAttached) return;
        col.__fcS4DropGuardAttached = true;
        col.addEventListener('mousedown', (e) => {
          if (e.isTrusted) col.dataset.fcS4UserEdited = 'true';
        }, true);
      });
    });

    const hasExplicitWardTarget = Boolean(
      savedCfg.wardLocked ||
      savedCfg.addressLocked ||
      (addrDropdownData.ward && normalizeBn(addrDropdownData.ward) !== normalizeBn('ওয়ার্ড নং ০৭'))
    );
    const missingColKeys = dropKeys.filter((k) => {
      const col = els.colColsByKey?.[k];
      if (!col || col.classList?.contains('v-input--is-disabled') || col.querySelector?.('input[disabled]')) return false;
      if (!force && col.dataset.fcS4UserEdited === 'true') return false;
      const cur = els.colSelects?.[k] || '';
      if (!cur) return true;
      const checkMismatch = force || Boolean(savedCfg.addressLocked) || (k === 'ward' && hasExplicitWardTarget);
      if (checkMismatch && addrDropdownData[k]) {
        const cands = typeof buildAddressSelectCandidates === 'function' ? buildAddressSelectCandidates(k, addrDropdownData[k]) : [addrDropdownData[k]];
        return !cands.some((c) => normalizeBn(c) === cur);
      }
      return false;
    });
    const dropTryKey = dropKeys.map((k) => addrDropdownData[k]).join('|');
    if (tab2 && (force || tab2.dataset.fcS4DropTryKey !== dropTryKey)) {
      tab2.dataset.fcS4DropTryKey = dropTryKey;
      tab2.dataset.fcS4DropTries = '0';
    }
    const curDropTries = tab2 ? Number(tab2.dataset.fcS4DropTries || 0) : 0;
    if (!isSyncingSection4Dropdowns && (force || (missingColKeys.length > 0 && curDropTries < 3))) {
      if (tab2) tab2.dataset.fcS4DropTries = String(force ? 1 : curDropTries + 1);
      isSyncingSection4Dropdowns = true;
      try {
        await syncCollectionAddressDropdowns(tab2, addrDropdownData, 2000, { explicitUserAction: force });
      } finally {
        isSyncingSection4Dropdowns = false;
      }
    }

    if (tab2 && isSection4PortalLoading(tab2)) {
      await waitForSection4LoadingDone(tab2, 2400);
    }

    if (permSameActive) {
      const latestAfterCol = getSection4AddressElements(false);
      const postOut = normalizeDigits(latestAfterCol.postCodeInput?.value || postCodeInput?.value || postcode).replace(/[^0-9]/g, '') || postcode;
      const vilOut = String(latestAfterCol.villageInput?.value || villageInput?.value || village).trim() || village;
      const permCb = latestAfterCol.permSameCheckbox || els.permSameCheckbox;
      if (permCb && !isS4CheckboxChecked(permCb)) {
        await setS4CheckboxState(permCb, true);
        await new Promise((r) => setTimeout(r, 120));
        await waitForSection4LoadingDone(tab2, 2400);
      }

      const afterCheckEls = getSection4AddressElements(false);
      const preferPermAddrKeys = {};
      dropKeys.forEach((k) => {
        const colEl = afterCheckEls.colColsByKey?.[k] || els.colColsByKey?.[k];
        const colIsDisabled = Boolean(colEl && (colEl.classList?.contains('v-input--is-disabled') || colEl.querySelector?.('input[disabled]')));
        const hasExplicitForKey = Boolean(
          savedCfg.addressLocked ||
          Boolean(opts && opts.fullAddrSaved) ||
          (k === 'ward' && hasExplicitWardTarget)
        );
        if (colIsDisabled && hasExplicitForKey && addrDropdownData[k]) {
          preferPermAddrKeys[k] = true;
        }
      });
      const missingOrMismatchPermDrop = dropKeys.some((k) => {
        const col = afterCheckEls.permColsByKey?.[k];
        if (!col) return false;
        const wanted = preferPermAddrKeys[k]
          ? (addrDropdownData[k] || afterCheckEls.colSelects?.[k] || '')
          : (afterCheckEls.colSelects?.[k] || addrDropdownData[k] || '');
        const cur = afterCheckEls.permSelects?.[k] || '';
        if (!wanted) return false;
        const isDisabled = col.classList?.contains('v-input--is-disabled') || col.querySelector?.('input[disabled]');
        if (isDisabled) return !cur;
        if (!force && col.dataset?.fcS4UserEdited === 'true') return false;
        if (!cur) return true;
        const cands = typeof buildAddressSelectCandidates === 'function' ? buildAddressSelectCandidates(k, wanted) : [wanted];
        return !cands.some((c) => normalizeBn(c) === cur);
      });
      const curPermPost = normalizeDigits(afterCheckEls.permPostInput?.value || '').replace(/[^0-9]/g, '').trim();
      const curPermVil = String(afterCheckEls.permVillageInput?.value || '').trim();
      const needPermInputs = Boolean(
        (afterCheckEls.permPostInput && postOut && document.activeElement !== afterCheckEls.permPostInput && (force || (!curPermPost || (curPermPost !== postOut && afterCheckEls.permPostInput.dataset?.fcS4UserEdited !== 'true')))) ||
        (afterCheckEls.permVillageInput && vilOut && document.activeElement !== afterCheckEls.permVillageInput && (force || (!curPermVil || (curPermVil !== vilOut && afterCheckEls.permVillageInput.dataset?.fcS4UserEdited !== 'true'))))
      );

      const permTryKey = `${dropTryKey}|${postOut}|${vilOut}`;
      if (tab2 && (force || tab2.dataset.fcS4PermTryKey !== permTryKey)) {
        tab2.dataset.fcS4PermTryKey = permTryKey;
        tab2.dataset.fcS4PermTries = '0';
        if (tab2.dataset) delete tab2.dataset.fcS4Retoggled;
      }
      const curPermTries = tab2 ? Number(tab2.dataset.fcS4PermTries || 0) : 0;

      if ((force || missingOrMismatchPermDrop || needPermInputs) && !isSyncingSection4Dropdowns && (force || curPermTries < 3)) {
        if (tab2) tab2.dataset.fcS4PermTries = String(force ? 1 : curPermTries + 1);
        await syncPermanentAddressFromCollection(tab2, {
          force,
          explicitUserAction: force,
          step4: addrDropdownData,
          preferAddrDataKeys: preferPermAddrKeys,
          postcode: postOut,
          village: vilOut
        });
      }
    }

    if (postCodeInput && !postCodeInput.__fcS4MirrorBound) {
      postCodeInput.__fcS4MirrorBound = true;
      postCodeInput.addEventListener('input', () => {
        if (!getSavedAddressConfig().permSameDefault) return;
        const latest = getSection4AddressElements(false);
        const v = normalizeDigits(postCodeInput.value || '').replace(/[^0-9]/g, '');
        if (latest.permPostInput && v) setReactiveValue(latest.permPostInput, v, { ignoreUserGuard: true });
      });
    }
    if (villageInput && !villageInput.__fcS4MirrorBound) {
      villageInput.__fcS4MirrorBound = true;
      villageInput.addEventListener('input', () => {
        if (!getSavedAddressConfig().permSameDefault) return;
        const latest = getSection4AddressElements(false);
        const v = String(villageInput.value || '').trim();
        if (latest.permVillageInput && v) setReactiveValue(latest.permVillageInput, v, { ignoreUserGuard: true });
      });
    }

    if (els.permSameCheckbox && !els.permSameCheckbox.__fcS4PermBound) {
      els.permSameCheckbox.__fcS4PermBound = true;
      els.permSameCheckbox.addEventListener('change', (e) => {
        if (e.isTrusted) {
          setTimeout(() => {
            saveAddressConfig({ permSameDefault: isS4CheckboxChecked(els.permSameCheckbox) });
            injectSection4AddressToolbar(tab2);
            updateSummaryBadge(true);
          }, 40);
          return;
        }
        injectSection4AddressToolbar(tab2);
        updateSummaryBadge(true);
      });
    }
    [els.permPostInput, els.permVillageInput].forEach((pInp) => {
      if (!pInp || pInp.__fcS4PermBound) return;
      pInp.__fcS4PermBound = true;
      pInp.addEventListener('input', () => {
        injectSection4AddressToolbar(tab2);
        updateSummaryBadge(true);
      });
    });

    injectSection4AddressToolbar(tab2, getSection4AddressElements(false), savedCfg.villages, village, postcode);
    } finally {
      isHandlingSection4 = false;
      if (pendingSection4Force) {
        pendingSection4Force = false;
        setTimeout(() => handleSection4Address({ force: true }), 40);
      }
    }
  }

  function injectSection4AddressToolbar(tab2, elsOverride = null, listOverride = null, vilOverride = null, postOverride = null) {
    const scope = tab2 || document.querySelector('[data-family-card-tab="2"]');
    if (!scope || !isPanelActiveVisible(scope)) return;
    lastAddressToolbarTab = scope;

    const wrap = scope.querySelector('.v-expansion-panel-content__wrap, .halnagad-step-panel') || scope;
    const cfg = getSavedAddressConfig();
    const villages = listOverride || cfg.villages;
    const curVillage = vilOverride || cfg.village;
    const curPostcode = postOverride || cfg.postcode;
    const curWard = cfg.ward || 'ওয়ার্ড নং ০৭';
    const wardOpts = ['ওয়ার্ড নং ০১','ওয়ার্ড নং ০২','ওয়ার্ড নং ০৩','ওয়ার্ড নং ০৪','ওয়ার্ড নং ০৫','ওয়ার্ড নং ০৬','ওয়ার্ড নং ০৭','ওয়ার্ড নং ০৮','ওয়ার্ড নং ০৯'];
    if (curWard && !wardOpts.includes(curWard)) wardOpts.push(curWard);
    const wardOptionsHtml = wardOpts.map((w) => `<option value="${escapeHtml(w)}" ${w === curWard ? 'selected' : ''}>${escapeHtml(w)}</option>`).join('');
    const els = elsOverride || getSection4AddressElements(false);
    const s4 = inspectSection4Address(scope);
    const domVillage = String(els.villageInput?.value || '').trim();
    const activeVillageNorm = normalizeBn(curVillage || domVillage);
    const colWardCol = els.colColsByKey?.ward;
    const colWardDisabled = Boolean(colWardCol && (colWardCol.classList?.contains('v-input--is-disabled') || colWardCol.querySelector?.('input[disabled]')));
    const colWardVal = els.colSelects?.ward || '';
    const permWardVal = els.permSelects?.ward || '';
    const colWardLockedNoticeHtml = (colWardDisabled && colWardVal && curWard && normalizeBn(colWardVal) !== normalizeBn(curWard))
      ? `<div style="margin-top:4px; padding:5px 8px; border-radius:6px; background:#fef3c7; border:1px solid #f59e0b; color:#92400e; font-size:11px; font-weight:600;">ℹ️ পোর্টালের "তথ্য সংগ্রহের ওয়ার্ড" সার্ভার থেকে লক করা (${escapeHtml(colWardVal)}) — আপনার নির্বাচিত <b>${escapeHtml(curWard)}</b> ${normalizeBn(permWardVal) === normalizeBn(curWard) ? 'স্থায়ী ঠিকানায় বসানো হয়েছে ✅' : 'স্থায়ী ঠিকানায় বসানো হবে'}।</div>`
      : '';

    const statusBadge = s4.isLoading
      ? '<span class="fc-s2-pill">⏳ পোর্টাল ঠিকানা লোড হচ্ছে...</span>'
      : (s4.allValid
        ? '<span class="fc-s2-pill ok">✅ ঠিকানা ভ্যালিডেটেড</span>'
        : `<span class="fc-s2-pill">${s4.collectionOk ? `⚠️ স্থায়ী ঠিকানা অপূর্ণ (${s4.missingPermKeys?.length || 0})` : '⚠️ ঠিকানার ফিল্ড পূরণ করুন'}</span>`);
    const permPill = s4.permSameChecked
      ? '<span style="font-size:10.5px; color:#15803d; font-weight:700;">✓ স্থায়ী ঠিকানা = সংগ্রহের ঠিকানা (চালু)</span>'
      : '<span style="font-size:10.5px; color:#b45309; font-weight:700;">স্থায়ী ঠিকানা আলাদা (বন্ধ)</span>';
    const permToggleLabel = cfg.permSameDefault
      ? '🔗 স্থায়ী ঠিকানা একই: চালু (ON)'
      : '🔓 স্থায়ী ঠিকানা আলাদা: বন্ধ (OFF)';
    const permToggleStyle = cfg.permSameDefault
      ? 'background:#15803d; color:#fff;'
      : 'background:#b45309; color:#fff;';
    const wardLockLabel = cfg.wardLocked ? `🔓 ওয়ার্ড লক (${curWard})` : '🔒 ওয়ার্ড লক';
    const wardLockStyle = cfg.wardLocked ? 'background:#15803d; color:#fff;' : '';
    const addrLockLabel = cfg.addressLocked ? `🔓 ঠিকানা লক (${curWard} · ${curVillage})` : '🔒 ঠিকানা+ওয়ার্ড লক';
    const addrLockStyle = cfg.addressLocked ? 'background:#0f766e; color:#fff;' : '';

    const chipsHtml = villages.map((v) => {
      const isAct = normalizeBn(v) === activeVillageNorm;
      const canDel = villages.length > 1 && !(cfg.addressLocked && normalizeBn(v) === normalizeBn(cfg.village));
      const delBtn = canDel
        ? `<button type="button" class="fc-s4-vdel" data-s4-del-v="${escapeHtml(v)}" title="মুছুন">✕</button>`
        : '';
      return `<span class="fc-s4-vchip ${isAct ? 'active' : ''}" data-s4-pick-v="${escapeHtml(v)}">🏠 ${escapeHtml(v)}${delBtn}</span>`;
    }).join('');

    const html = `
      <div class="fc-s4-head">
        <span>📍 <b>স্টেপ ৪: ওয়ার্ড (১-৯), পোস্ট ও গ্রাম অটো-ম্যানেজার</b> ${permPill}</span>
        ${statusBadge}
      </div>
      <div class="fc-s4-grid">
        <div class="fc-s4-field">
          <label for="fc-s4-ward-sel">🧭 ওয়ার্ড (১-৯)</label>
          <div class="fc-s4-inline-row">
            <select id="fc-s4-ward-sel" class="fc-s4-inp" ${cfg.wardLocked || cfg.addressLocked ? 'disabled' : ''}>${wardOptionsHtml}</select>
            <button type="button" class="fc-s2-btn" data-s4-act="toggle-ward-lock" style="${wardLockStyle}">${wardLockLabel}</button>
          </div>
        </div>
        <div class="fc-s4-field">
          <label for="fc-s4-postcode-inp">📮 পোস্ট কোড (ডিফল্ট)</label>
          <div class="fc-s4-inline-row">
            <input type="text" id="fc-s4-postcode-inp" class="fc-s4-inp" value="${escapeHtml(curPostcode)}" maxlength="6" placeholder="7721" ${cfg.addressLocked ? 'disabled' : ''}>
            <button type="button" class="fc-s2-btn primary" data-s4-act="save-post" ${cfg.addressLocked ? 'disabled' : ''}>💾</button>
          </div>
        </div>
      </div>
      ${colWardLockedNoticeHtml}
      <div class="fc-s4-field" style="margin-top:4px;">
        <label>🏠 দ্রুত গ্রাম পরিবর্তন (ট্যাপ করে সিলেক্ট / ✕ মুছুন)</label>
        <div class="fc-s4-vchips">${chipsHtml}</div>
      </div>
      <div class="fc-s4-inline-row">
        <input type="text" id="fc-s4-new-village" class="fc-s4-inp" placeholder="নতুন গ্রামের নাম লিখুন (যেমন: চর ঝিকরী)...">
        <button type="button" class="fc-s2-btn accent" data-s4-act="add-village">➕ যোগ ও সেট</button>
      </div>
      <div class="fc-s2-actions">
        <button type="button" class="fc-s2-btn primary" data-s4-act="apply">⚡ ফর্মে বসান</button>
        <button type="button" class="fc-s2-btn" data-s4-act="toggle-addr-lock" style="${addrLockStyle}">${addrLockLabel}</button>
        <button type="button" class="fc-s2-btn" data-s4-act="toggle-perm-same" style="${permToggleStyle}">${permToggleLabel}</button>
        <button type="button" class="fc-s2-btn" data-s4-act="copy-perm">📋 সব ফিল্ড একই কপি</button>
        <button type="button" class="fc-s2-btn" data-s4-act="validate">🔍 স্টেপ ৪ যাচাই</button>
      </div>
    `;

    const oldBar = scope.querySelector('#fc-inline-village-bar');
    if (oldBar) oldBar.remove();

    let bar = wrap.querySelector('#fc-section4-toolbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section4-toolbar';
      if (typeof wrap.insertBefore === 'function') wrap.insertBefore(bar, wrap.firstChild || null);
      else wrap.appendChild(bar);
    }
    const activeEl = document.activeElement;
    const isTypingInBar = activeEl && bar.contains(activeEl) && /^(INPUT|SELECT|TEXTAREA)$/.test(activeEl.tagName);
    if (!isTypingInBar && bar.dataset.lastHtml !== html) {
      bar.dataset.lastHtml = html;
      bar.innerHTML = html;
    }

    if (!bar.__fcS4Bound) {
      bar.__fcS4Bound = true;
      bar.addEventListener('change', (e) => {
        if (e.target?.id === 'fc-s4-ward-sel') {
          const curCfg = getSavedAddressConfig();
          if (curCfg.wardLocked || curCfg.addressLocked) {
            e.target.value = curCfg.ward;
            showToast(`🔒 ${curCfg.ward} লক করা আছে — আগে আনলক করুন।`);
            return;
          }
          const updated = saveAddressConfig({ ward: e.target.value });
          if (scope) delete scope.dataset.fcS4DropTries;
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`✅ ${updated.ward} নির্বাচন ও ফর্মে বসানো হয়েছে!`);
        }
      });
      bar.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target?.id === 'fc-s4-new-village') {
          e.preventDefault();
          bar.querySelector('[data-s4-act="add-village"]')?.click();
        } else if (e.key === 'Enter' && e.target?.id === 'fc-s4-postcode-inp') {
          e.preventDefault();
          bar.querySelector('[data-s4-act="save-post"]')?.click();
        }
      });
      bar.addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-s4-del-v]');
        if (delBtn) {
          e.stopPropagation();
          const v = delBtn.getAttribute('data-s4-del-v');
          saveAddressConfig({ removeVillage: v });
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`🗑️ গ্রাম "${v}" তালিকা থেকে মুছে ফেলা হয়েছে।`);
          return;
        }
        const pickChip = e.target.closest('[data-s4-pick-v]');
        if (pickChip) {
          const curCfg = getSavedAddressConfig();
          if (curCfg.addressLocked) {
            showToast(`🔒 ঠিকানা লক করা আছে (${curCfg.ward} · ${curCfg.village}) — আগে আনলক করুন।`);
            return;
          }
          const chosen = pickChip.getAttribute('data-s4-pick-v');
          saveAddressConfig({ village: chosen });
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`✅ গ্রাম "${chosen}" সেট করা হয়েছে (তথ্য সংগ্রহের ঠিকানা)!`);
          return;
        }
        const actBtn = e.target.closest('[data-s4-act]');
        if (!actBtn) return;
        const act = actBtn.getAttribute('data-s4-act');
        if (act === 'toggle-ward-lock') {
          const curCfg = getSavedAddressConfig();
          const nextLock = !curCfg.wardLocked;
          const wardVal = bar.querySelector('#fc-s4-ward-sel')?.value || curCfg.ward;
          const updated = saveAddressConfig({
            ward: wardVal,
            wardLocked: nextLock,
            ...(curCfg.addressLocked && !nextLock ? { addressLocked: false } : {})
          });
          if (scope) delete scope.dataset.fcS4DropTries;
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(updated.wardLocked ? `🔒 ${updated.ward} লক করা হয়েছে!` : '🔓 ওয়ার্ড আনলক করা হয়েছে!');
        } else if (act === 'toggle-addr-lock') {
          const curCfg = getSavedAddressConfig();
          const nextLock = !curCfg.addressLocked;
          const updated = saveAddressConfig({
            ward: bar.querySelector('#fc-s4-ward-sel')?.value || curCfg.ward,
            postcode: bar.querySelector('#fc-s4-postcode-inp')?.value || curCfg.postcode,
            village: curCfg.village,
            addressLocked: nextLock
          });
          if (scope) delete scope.dataset.fcS4DropTries;
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(updated.addressLocked
            ? `🔒 ঠিকানা ও ওয়ার্ড লক করা হয়েছে (${updated.ward} · ${updated.village})!`
            : '🔓 ঠিকানা ও ওয়ার্ড আনলক করা হয়েছে!');
        } else if (act === 'save-post') {
          const val = bar.querySelector('#fc-s4-postcode-inp')?.value || '';
          const updated = saveAddressConfig({ postcode: val });
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`✅ পোস্ট কোড ${toBnDigits(updated.postcode)} সেভ ও ফর্মে বসানো হয়েছে!`);
        } else if (act === 'add-village') {
          const inp = bar.querySelector('#fc-s4-new-village');
          const name = inp ? inp.value.trim() : '';
          if (!name) { showToast('⚠️ নতুন গ্রামের নাম লিখুন!'); return; }
          const updated = saveAddressConfig({ addVillage: name });
          if (inp) inp.value = '';
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`✅ নতুন গ্রাম "${updated.village}" যোগ ও ফর্মে বসানো হলো!`);
        } else if (act === 'apply') {
          const pInpVal = bar.querySelector('#fc-s4-postcode-inp')?.value;
          const wSelVal = bar.querySelector('#fc-s4-ward-sel')?.value;
          const updated = saveAddressConfig({
            ...(pInpVal ? { postcode: pInpVal } : {}),
            ...(wSelVal ? { ward: wSelVal } : {})
          });
          if (scope) delete scope.dataset.fcS4DropTries;
          handleSection4Address({ force: true });
          updateSummaryBadge(true);
          showToast(`⚡ ${updated.ward}, পোস্ট কোড ${toBnDigits(updated.postcode)} ও গ্রাম "${updated.village}" ফর্মে বসানো হয়েছে!`);
        } else if (act === 'toggle-perm-same') {
          const curCfg = getSavedAddressConfig();
          const nextOn = !curCfg.permSameDefault;
          saveAddressConfig({ permSameDefault: nextOn });
          const curEls = getSection4AddressElements(false);
          if (nextOn) {
            syncPermanentAddressFromCollection(scope, { force: true }).then(() => {
              injectSection4AddressToolbar(scope);
              updateSummaryBadge(true);
            });
            showToast('✅ স্থায়ী ঠিকানা = সংগ্রহের ঠিকানা (চালু করা হয়েছে)');
          } else {
            if (curEls.permSameCheckbox && isS4CheckboxChecked(curEls.permSameCheckbox)) {
              setS4CheckboxState(curEls.permSameCheckbox, false).then(() => {
                injectSection4AddressToolbar(scope);
                updateSummaryBadge(true);
              });
            } else {
              setTimeout(() => { injectSection4AddressToolbar(scope); updateSummaryBadge(true); }, 100);
            }
            showToast('🔓 স্থায়ী ঠিকানা আলাদা মোড (বন্ধ করা হয়েছে) — এখন আলাদা ঠিকানা লিখতে পারবেন।');
          }
        } else if (act === 'copy-perm') {
          saveAddressConfig({ permSameDefault: true });
          syncPermanentAddressFromCollection(scope, { force: true, explicitUserAction: true }).then(() => {
            injectSection4AddressToolbar(scope);
            updateSummaryBadge(true);
          });
          showToast('✅ স্থায়ী ঠিকানার সব ফিল্ড সংগ্রহের ঠিকানার মতো করা হয়েছে!');
        } else if (act === 'validate') {
          const latest = inspectSection4Address(scope);
          injectSection4AddressToolbar(scope);
          updateSummaryBadge(true);
          if (latest.allValid) {
            showToast(`✅ স্টেপ ৪ যাচাই সফল: পোস্ট কোড ${toBnDigits(latest.postcode)}, গ্রাম "${latest.village}"!`);
          } else {
            showToast(`⚠️ স্টেপ ৪: ${latest.issues[0] || 'ঠিকানা যাচাই করুন'}`);
          }
        }
      });
    }
  }

  // --- SECTION 5 & TAB 6: DYNAMIC CROSS-MATCHING ENGINE ---
  // Tracks declared counts in Section 5 (পুরুষ, নারী, হিজড়া, এমএফএস, প্রশিক্ষণ, প্রবাসী)
  // Real-time cross-matches with family members entered in Tab 6 (সদস্য - ১ নিজ, সদস্য - ২, ইত্যাদি)
  // Displays live HUD and prevents mismatch rejections

  function toBnDigits(num) {
    if (num === null || num === undefined) return '০';
    const bn = ['০','১','২','৩','৪','৫','৬','৭','৮','৯'];
    return String(num).replace(/[0-9]/g, d => bn[parseInt(d, 10)]);
  }

  let lastCrossMatchHash = '';
  let lastSec5Serialized = '';
  let isFillingSection5 = false;
  let lastSec5FillTs = 0;
  let activeSec5Promise = null;

  const SECTION5_FIELD_SPECS = [
    { key: 'male', type: 'count', reqLabel: 'পুরুষ সদস্য সংখ্যা', match: (lbl) => /পরিবারে\s*পুরুষ\s*সদস্য\s*সংখ্যা/i.test(lbl) },
    { key: 'female', type: 'count', reqLabel: 'নারী সদস্য সংখ্যা', match: (lbl) => /পরিবারে\s*(?:নারী|মহিলা)\s*সদস্য\s*সংখ্যা/i.test(lbl) },
    { key: 'trans', type: 'count', reqLabel: 'হিজড়া সদস্য সংখ্যা', match: (lbl) => /পরিবারে\s*হিজ[ড়ড়]া\s*সদস্য\s*সংখ্যা/i.test(lbl) },
    { key: 'training', type: 'text', reqLabel: 'প্রশিক্ষণ বা আর্থিক সুবিধা', match: (lbl) => /প্রশিক্ষণ বা আর্থিক সুবিধা/i.test(lbl) },
    { key: 'mfs', type: 'text', reqLabel: 'মোবাইল ব্যাংকিং (MFS)', match: (lbl) => /মোবাইল ব্যাংকিং/i.test(lbl) },
    { key: 'abroadMale', type: 'count', reqLabel: 'প্রবাসী পুরুষ সংখ্যা', match: (lbl) => /বিদেশে\s*বসবাসরত.*পুরুষ/i.test(lbl) },
    { key: 'abroadFemale', type: 'count', reqLabel: 'প্রবাসী মহিলা সংখ্যা', match: (lbl) => /বিদেশে\s*বসবাসরত.*(?:মহিলা|নারী)/i.test(lbl) },
    { key: 'abroadTrans', type: 'count', reqLabel: 'প্রবাসী হিজড়া সংখ্যা', match: (lbl) => /বিদেশে\s*বসবাসরত.*হিজ[ড়ড়]া/i.test(lbl) }
  ];

  function getSection5Elements(includeHidden = false) {
    const panel = document.querySelector('[data-family-card-tab="3"]') ||
                  Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => normalizeBn(p.textContent).includes('ফ্যামিলি কার্ড অনুযায়ী বিস্তারিত')) ||
                  null;
    if (!panel) return { panel: null, isVisible: false, cols: {}, values: {} };
    const isVisible = isPanelActiveVisible(panel);
    if (!includeHidden && !isVisible) return { panel, isVisible: false, cols: {}, values: {} };

    const cols = {};
    const values = {};
    const allCols = Array.from(panel.querySelectorAll('.col, [class*="col-"]')).filter(c => !c.closest('.fc-pmt-multi-grid'));

    for (const col of allCols) {
      const labelEl = col.querySelector('label');
      if (!labelEl) continue;
      const label = normalizeBn(labelEl.textContent).replace(/[\*\s]+/g, ' ').trim();
      const spec = SECTION5_FIELD_SPECS.find(sp => !cols[sp.key] && sp.match(label));
      if (!spec) continue;
      cols[spec.key] = col;
      const selEl = col.querySelector('.v-select__selection');
      const inputEl = col.querySelector('input:not([type="hidden"])');
      const selTxt = normalizeBn(selEl ? selEl.textContent : '');
      const inpTxt = normalizeBn(inputEl ? inputEl.value : '');
      values[spec.key] = selTxt || inpTxt || '';
    }

    return { panel, isVisible, cols, values };
  }

  function trackSection5Data() {
    const { panel, cols, values } = getSection5Elements(true);
    const familyKey = scrapeFamilyId() || 'default';
    const rawCache = safeJsonParse(localStorage.getItem('fc_section5_data'), null);
    const cached = (rawCache && rawCache._familyKey === familyKey) ? rawCache : null;

    if (!panel) return cached;

    const seen = {};
    let filledCount = 0;
    SECTION5_FIELD_SPECS.forEach((sp) => {
      const hasVal = Boolean(values[sp.key]);
      seen[sp.key] = hasVal;
      if (hasVal) filledCount++;
    });

    const data = {
      _familyKey: familyKey,
      maleCount: seen.male ? (parseInt(normalizeDigits(values.male), 10) || 0) : 0,
      femaleCount: seen.female ? (parseInt(normalizeDigits(values.female), 10) || 0) : 0,
      transCount: seen.trans ? (parseInt(normalizeDigits(values.trans), 10) || 0) : 0,
      totalCount: 0,
      training: values.training || '',
      mfsAccount: values.mfs || '',
      abroadMale: seen.abroadMale ? (parseInt(normalizeDigits(values.abroadMale), 10) || 0) : 0,
      abroadFemale: seen.abroadFemale ? (parseInt(normalizeDigits(values.abroadFemale), 10) || 0) : 0,
      abroadTrans: seen.abroadTrans ? (parseInt(normalizeDigits(values.abroadTrans), 10) || 0) : 0,
      abroadTotal: 0,
      filledCount,
      seen
    };
    data.totalCount = data.maleCount + data.femaleCount + data.transCount;
    data.abroadTotal = data.abroadMale + data.abroadFemale + data.abroadTrans;

    const sawCountFieldsInDom = Boolean(cols.male || cols.female || cols.trans);
    if (filledCount > 0) {
      const serialized = JSON.stringify(data);
      if (serialized !== lastSec5Serialized) {
        lastSec5Serialized = serialized;
        localStorage.setItem('fc_section5_data', serialized);
      }
      return data;
    }

    if (sawCountFieldsInDom) return data;
    return cached;
  }

  function inspectSection5Details() {
    const { panel, isVisible, cols, values } = getSection5Elements(true);
    const hasDom = Boolean(panel && Object.keys(cols).length > 0);
    const data = trackSection5Data();
    if (!hasDom) {
      return {
        hasDom: false,
        isVisible,
        panel,
        cols,
        data,
        seen: data?.seen || {},
        filledCount: data?.filledCount || 0,
        totalRequired: SECTION5_FIELD_SPECS.length,
        missingFields: [],
        issues: [],
        countOk: Boolean(data && data.totalCount > 0),
        abroadConsistent: true,
        abroadTotal: data?.abroadTotal || 0,
        allFieldsFilled: false,
        allValid: false
      };
    }

    const seen = {};
    const missingFields = [];
    let filledCount = 0;
    for (const sp of SECTION5_FIELD_SPECS) {
      const ok = Boolean(values[sp.key]);
      seen[sp.key] = ok;
      if (ok) filledCount++;
      else missingFields.push(sp.reqLabel);
    }

    const countOk = Boolean(data && data.totalCount > 0);
    const issues = [];
    if (!countOk) issues.push('খানার মোট সদস্য সংখ্যা কমপক্ষে ১ জন হতে হবে');
    if (missingFields.length > 0) issues.push(`বাকি (${toBnDigits(missingFields.length)}টি): ${missingFields.slice(0, 4).join(', ')}${missingFields.length > 4 ? '…' : ''}`);

    let abroadConsistent = true;
    if (data && seen.male && data.abroadMale > data.maleCount) {
      abroadConsistent = false;
      issues.push(`প্রবাসী পুরুষ (${toBnDigits(data.abroadMale)}) > মোট পুরুষ (${toBnDigits(data.maleCount)})!`);
    }
    if (data && seen.female && data.abroadFemale > data.femaleCount) {
      abroadConsistent = false;
      issues.push(`প্রবাসী মহিলা (${toBnDigits(data.abroadFemale)}) > মোট নারী (${toBnDigits(data.femaleCount)})!`);
    }
    if (data && seen.trans && data.abroadTrans > data.transCount) {
      abroadConsistent = false;
      issues.push(`প্রবাসী হিজড়া (${toBnDigits(data.abroadTrans)}) > মোট হিজড়া (${toBnDigits(data.transCount)})!`);
    }

    const allFieldsFilled = missingFields.length === 0;
    const allValid = allFieldsFilled && countOk && abroadConsistent;

    return {
      hasDom: true,
      isVisible,
      panel,
      cols,
      values,
      data,
      seen,
      filledCount,
      totalRequired: SECTION5_FIELD_SPECS.length,
      missingFields,
      issues,
      countOk,
      abroadConsistent,
      abroadTotal: data ? data.abroadTotal : 0,
      allFieldsFilled,
      allValid
    };
  }

  const NEGATIVE_MFS_OPTIONS = ['প্রযোজ্য নয়', 'প্রযোজ্য নয়', 'নেই', 'নাই', 'কোনটিই নয়', 'কোনোটিই নয়', 'কোনটিই নয়', 'কোনোটিই নয়', 'হিসাব নেই'];
  sec5EngineReady = true;
  if (typeof updateModalSection5Controls === 'function') updateModalSection5Controls();

  function mfsOptionMatches(actual, target) {
    const na = normalizeBn(actual);
    const nt = normalizeBn(target);
    if (!na || !nt) return false;
    if (na === nt) return true;
    const normNeg = NEGATIVE_MFS_OPTIONS.map(x => normalizeBn(x));
    return normNeg.includes(nt) && normNeg.includes(na);
  }

  function resolveMfsCandidates(target) {
    const nt = normalizeBn(target);
    if (NEGATIVE_MFS_OPTIONS.some(x => normalizeBn(x) === nt)) return NEGATIVE_MFS_OPTIONS;
    if (nt === normalizeBn('উপায়')) return ['উপায়', 'উপায়'];
    return [target];
  }

  async function autoFillSection5Defaults(opts = {}) {
    const force = Boolean(opts && opts.force);
    const fillMissingOnly = Boolean(opts && opts.fillMissingOnly);
    const overrides = (opts && opts.overrides) || {};
    const { panel, isVisible, cols, values } = getSection5Elements(false);
    if (!panel || !isVisible) return { panel: null, filled: 0 };

    const cfg = getSavedSection5Config();
    const hasExplicitOverrides = Boolean(opts.syncFromMembers || Object.keys(overrides).length > 0);
    if (!force && !cfg.autoFill && !hasExplicitOverrides) {
      return { panel, filled: 0 };
    }
    if (isFillingSection5) {
      if ((force || hasExplicitOverrides) && activeSec5Promise) {
        try { await activeSec5Promise; } catch (_) {}
        return autoFillSection5Defaults(opts);
      }
      return { panel, filled: 0 };
    }
    if (!force && !hasExplicitOverrides && (Date.now() - lastSec5FillTs < 350)) {
      return { panel, filled: 0 };
    }

    const candidatesMap = {
      trans: overrides.trans !== undefined ? [toBnDigits(overrides.trans), String(overrides.trans)] : [cfg.transCount, '০', '0'],
      training: overrides.training !== undefined ? (overrides.training === 'হ্যাঁ' || overrides.training === 'হ্যা' ? ['হ্যা', 'হ্যাঁ'] : [overrides.training]) : (cfg.training === 'হ্যাঁ' ? ['হ্যা', 'হ্যাঁ'] : ['না']),
      mfs: resolveMfsCandidates(overrides.mfs !== undefined ? overrides.mfs : cfg.mfsAccount),
      abroadMale: overrides.abroadMale !== undefined ? [toBnDigits(overrides.abroadMale), String(overrides.abroadMale)] : [cfg.abroadDefault, '০', '0'],
      abroadFemale: overrides.abroadFemale !== undefined ? [toBnDigits(overrides.abroadFemale), String(overrides.abroadFemale)] : [cfg.abroadDefault, '০', '0'],
      abroadTrans: overrides.abroadTrans !== undefined ? [toBnDigits(overrides.abroadTrans), String(overrides.abroadTrans)] : [cfg.abroadDefault, '০', '0']
    };

    const clampedAbroadKeys = new Set();
    let hasPreloadedMembers = false;
    if (opts.syncFromMembers) {
      const mData = scanFamilyMembers();
      if (mData && mData.totalMembers > 0) {
        candidatesMap.male = [toBnDigits(mData.actualMale), String(mData.actualMale)];
        candidatesMap.female = [toBnDigits(mData.actualFemale), String(mData.actualFemale)];
        candidatesMap.trans = [toBnDigits(mData.actualTrans), String(mData.actualTrans)];
        const curAM = parseInt(normalizeDigits(values.abroadMale || '0'), 10) || 0;
        const curAF = parseInt(normalizeDigits(values.abroadFemale || '0'), 10) || 0;
        const curAT = parseInt(normalizeDigits(values.abroadTrans || '0'), 10) || 0;
        if (curAM > mData.actualMale) { candidatesMap.abroadMale = [toBnDigits(mData.actualMale), String(mData.actualMale)]; clampedAbroadKeys.add('abroadMale'); }
        if (curAF > mData.actualFemale) { candidatesMap.abroadFemale = [toBnDigits(mData.actualFemale), String(mData.actualFemale)]; clampedAbroadKeys.add('abroadFemale'); }
        if (curAT > mData.actualTrans) { candidatesMap.abroadTrans = [toBnDigits(mData.actualTrans), String(mData.actualTrans)]; clampedAbroadKeys.add('abroadTrans'); }
      }
    } else if (typeof getPreloadedFamilyMembers === 'function') {
      const preList = getPreloadedFamilyMembers();
      if (preList.length > 0 && typeof deriveStepMetricsFromPreloadedMembers === 'function') {
        hasPreloadedMembers = true;
        const pm = deriveStepMetricsFromPreloadedMembers(preList);
        if (overrides.male === undefined) candidatesMap.male = [toBnDigits(pm.maleCount), String(pm.maleCount)];
        if (overrides.female === undefined) candidatesMap.female = [toBnDigits(pm.femaleCount), String(pm.femaleCount)];
        if (overrides.trans === undefined) candidatesMap.trans = [toBnDigits(pm.transCount), String(pm.transCount)];
        if (overrides.abroadMale === undefined) candidatesMap.abroadMale = [toBnDigits(pm.abroadMale), String(pm.abroadMale)];
        if (overrides.abroadFemale === undefined) candidatesMap.abroadFemale = [toBnDigits(pm.abroadFemale), String(pm.abroadFemale)];
        if (overrides.abroadTrans === undefined) candidatesMap.abroadTrans = [toBnDigits(pm.abroadTrans), String(pm.abroadTrans)];
        if (overrides.training === undefined && pm.socialTraining === 'হ্যা') candidatesMap.training = ['হ্যা', 'হ্যাঁ'];
      }
    }
    if (overrides.male !== undefined) candidatesMap.male = [toBnDigits(overrides.male), String(overrides.male)];
    if (overrides.female !== undefined) candidatesMap.female = [toBnDigits(overrides.female), String(overrides.female)];

    const queue = [];
    for (const [key, cands] of Object.entries(candidatesMap)) {
      const col = cols[key];
      if (!col || !cands || cands.length === 0) continue;
      const curVal = values[key] || '';
      const hasPreloadKey = hasPreloadedMembers && ['male', 'female', 'trans', 'abroadMale', 'abroadFemale', 'abroadTrans', 'training'].includes(key) && col.dataset?.fcS5UserEdited !== 'true';
      const hasOverride = Object.prototype.hasOwnProperty.call(overrides, key) || hasPreloadKey || (opts.syncFromMembers && (['male', 'female', 'trans'].includes(key) || clampedAbroadKeys.has(key)));
      const alreadyMatches = curVal && cands.some(c => normalizeBn(curVal) === normalizeBn(c) || normOptionText(curVal) === normOptionText(c));
      if (hasOverride || (force && !fillMissingOnly)) {
        if (!alreadyMatches) queue.push({ key, col, candidates: cands });
      } else if (!curVal && (fillMissingOnly || (col.dataset.fcS5DefaultApplied !== 'true' && col.dataset.fcS5UserEdited !== 'true'))) {
        queue.push({ key, col, candidates: cands });
      }
    }

    if (queue.length === 0) return { panel, filled: 0 };

    isFillingSection5 = true;
    let filled = 0;
    const runPromise = (async () => {
      try {
        for (const item of queue) {
          const ok = await selectSingleVuetifyOption(item.col, item.candidates, { tagAttr: 'fcS5DefaultApplied' });
          if (ok) filled++;
        }
      } finally {
        lastSec5FillTs = Date.now();
        isFillingSection5 = false;
        if (activeSec5Promise === runPromise) activeSec5Promise = null;
      }
    })();
    activeSec5Promise = runPromise;
    await runPromise;

    const updatedInfo = inspectSection5Details();
    const membersData = scanFamilyMembers();
    injectSection5Toolbar(panel, updatedInfo, membersData);
    if (typeof updateModalSection5Controls === 'function') updateModalSection5Controls();
    updateSummaryBadge(true);
    return { panel, filled };
  }

  function injectSection5Toolbar(panel, s5InfoOverride = null, membersDataOverride = null) {
    if (!panel || !isPanelActiveVisible(panel)) return;
    const wrap = panel.querySelector('.v-expansion-panel-content__wrap') || panel;
    const s5 = s5InfoOverride || inspectSection5Details();
    const data = s5.data || { maleCount: 0, femaleCount: 0, transCount: 0, totalCount: 0, training: '', mfsAccount: '', abroadMale: 0, abroadFemale: 0, abroadTrans: 0, abroadTotal: 0 };
    const members = membersDataOverride || scanFamilyMembers();
    const match = computeCrossMatch(data, members);
    const cfg = getSavedSection5Config();

    Object.values(s5.cols || {}).forEach((col) => {
      if (col && !col.__fcS5Bound) {
        col.__fcS5Bound = true;
        col.addEventListener('mousedown', (e) => {
          if (e.isTrusted) {
            col.dataset.fcS5UserEdited = 'true';
            col.dataset.fcS5DefaultApplied = 'true';
          }
        }, true);
        col.addEventListener('click', () => {
          setTimeout(() => {
            injectSection5Toolbar(panel);
            if (typeof updateModalSection5Controls === 'function') updateModalSection5Controls();
            const tab5El = document.querySelector('[data-family-card-tab="5"]');
            if (tab5El && isPanelActiveVisible(tab5El) && typeof handleSection7Eligibility === 'function') handleSection7Eligibility(false);
            const tab10El = document.querySelector('[data-family-card-tab="10"]');
            if (tab10El && isPanelActiveVisible(tab10El) && typeof handleSection9MoneyUsage === 'function') handleSection9MoneyUsage(false);
            updateSummaryBadge(true);
          }, 120);
        });
      }
    });

    const pillCls = s5.allValid ? 'ok' : '';
    const pillTxt = s5.allValid
      ? `✅ ${toBnDigits(s5.filledCount)}/${toBnDigits(s5.totalRequired)} সম্পূর্ণ`
      : `⚠️ ${toBnDigits(s5.filledCount)}/${toBnDigits(s5.totalRequired)} পূরণ`;
    const mfsList = ['নগদ', 'বিকাশ', 'রকেট', 'উপায়', 'প্রযোজ্য নয়'];
    const curMfs = data.mfsAccount || cfg.mfsAccount;
    const mfsChips = mfsList.map(m => `<button type="button" class="fc-s5-chip ${mfsOptionMatches(curMfs, m) ? 'active' : ''}" data-s5-mfs="${escapeHtml(m)}">${escapeHtml(m)}</button>`).join('');
    const curTr = data.training || cfg.training;
    const trChips = ['না', 'হ্যাঁ'].map(t => `<button type="button" class="fc-s5-chip ${(normalizeBn(curTr) === 'হ্যা' ? 'হ্যাঁ' : normalizeBn(curTr)) === t ? 'active' : ''}" data-s5-tr="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('');
    const abroadRemitTxt = s5.abroadTotal > 0 ? 'হ্যাঁ (প্রবাসী > ০)' : 'না (প্রবাসী ০)';
    const mkStep = (lbl, key, val) => `
      <span class="fc-s5-stepper">
        <span>${lbl}</span>
        <button type="button" class="fc-s5-step-btn" data-s5-step="${key}:-1">−</button>
        <span>${toBnDigits(val)}</span>
        <button type="button" class="fc-s5-step-btn" data-s5-step="${key}:1">+</button>
      </span>
    `;
    const checklistHtml = SECTION5_FIELD_SPECS.map((sp) => {
      const ok = Boolean(s5.seen && s5.seen[sp.key]);
      return `<span class="fc-s5-chk ${ok ? 'ok' : 'miss'}" data-s5-chk="${sp.key}">${ok ? '✓' : '•'} ${escapeHtml(sp.reqLabel)}</span>`;
    }).join('');
    const crossMismatchBanner = (members.totalMembers > 0 && !match.isExactMatch)
      ? `<div class="fc-s5-issues">👥 ট্যাব ৬-এ ${toBnDigits(members.totalMembers)} জন (পু ${toBnDigits(members.actualMale)}, না ${toBnDigits(members.actualFemale)}, হি ${toBnDigits(members.actualTrans)}) আছে — সিঙ্ক করতে "ট্যাব ৬ থেকে সংখ্যা আনুন" চাপুন।</div>`
      : '';

    const html = `
      <div class="fc-s5-head">
        <span>📊 <b>স্টেপ ৫: ফ্যামিলি কার্ড প্রোগ্রাম ভ্যালিডেটর</b></span>
        <span class="fc-s2-pill ${pillCls}">${pillTxt}</span>
      </div>
      <div class="fc-s5-stats-grid">
        <div class="fc-s5-card">
          <div class="fc-s5-card-title">👨‍👩‍👧‍👦 খানার সদস্য (সেকশন ৭-এ যাবে)</div>
          <div class="fc-s5-card-val">পু: ${toBnDigits(data.maleCount)} | না: ${toBnDigits(data.femaleCount)} | হি: ${toBnDigits(data.transCount)} → মোট ${toBnDigits(data.totalCount)} জন</div>
          <div style="font-size:10.5px; color:${match.isExactMatch ? '#15803d' : '#b45309'}; font-weight:700;">ট্যাব ৬: ${toBnDigits(members.totalMembers)} জন • ${escapeHtml(match.statusText)}</div>
        </div>
        <div class="fc-s5-card">
          <div class="fc-s5-card-title">💼 এমএফএস, প্রশিক্ষণ ও প্রবাসী</div>
          <div class="fc-s5-card-val">📱 ${escapeHtml(data.mfsAccount || 'খালি')} • 🎓 ${escapeHtml(data.training || 'খালি')}</div>
          <div style="font-size:10.5px; color:#0369a1; font-weight:700;">✈️ প্রবাসী: ${toBnDigits(s5.abroadTotal)} জন • বিদেশী অর্থ: ${abroadRemitTxt}</div>
        </div>
      </div>
      <div class="fc-s5-checklist">${checklistHtml}</div>
      ${s5.issues.length ? `<div class="fc-s5-issues ${!s5.abroadConsistent ? 'err' : ''}">⚠️ ${escapeHtml(s5.issues.join(' • '))}</div>` : ''}
      ${crossMismatchBanner}
      <div class="fc-s5-steppers">
        <span class="fc-s5-presets-lbl">👥 সদস্য সংখ্যা:</span>
        ${mkStep('👨 পু', 'male', data.maleCount)}
        ${mkStep('👩 না', 'female', data.femaleCount)}
        ${mkStep('⚧️ হি', 'trans', data.transCount)}
      </div>
      <div class="fc-s5-steppers">
        <span class="fc-s5-presets-lbl">✈️ প্রবাসী:</span>
        ${mkStep('পু', 'abroadMale', data.abroadMale)}
        ${mkStep('ম', 'abroadFemale', data.abroadFemale)}
        ${mkStep('হি', 'abroadTrans', data.abroadTrans)}
        <button type="button" class="fc-s5-chip ${s5.abroadTotal === 0 ? 'active' : ''}" data-s5-abroad="zero">সব ০ (না)</button>
      </div>
      <div class="fc-s5-presets">
        <span class="fc-s5-presets-lbl">📱 মোবাইল ব্যাংকিং:</span>${mfsChips}
        <span class="fc-s5-presets-lbl" style="margin-left:6px;">🎓 প্রশিক্ষণ:</span>${trChips}
      </div>
      <div class="fc-s2-actions">
        <button type="button" class="fc-s2-btn primary" data-s5-act="fill-defaults">⚡ বাকি ডিফল্ট বসান</button>
        ${members.totalMembers > 0 ? '<button type="button" class="fc-s2-btn accent" data-s5-act="sync-tab6">👥 ট্যাব ৬ থেকে সংখ্যা আনুন</button>' : ''}
        <button type="button" class="fc-s2-btn" data-s5-act="validate">🔍 স্টেপ ৫ যাচাই</button>
        <button type="button" class="fc-s2-btn" data-s5-act="jump-tab6">ট্যাব ৬-এ যান →</button>
      </div>
    `;

    let bar = wrap.querySelector('#fc-section5-toolbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section5-toolbar';
      if (typeof wrap.insertBefore === 'function') wrap.insertBefore(bar, wrap.firstChild || null);
      else wrap.appendChild(bar);
    }
    if (bar.dataset.lastHtml !== html) {
      bar.dataset.lastHtml = html;
      bar.innerHTML = html;
    }

    if (!bar.__fcS5Bound) {
      bar.__fcS5Bound = true;
      bar.addEventListener('click', async (e) => {
        const stepBtn = e.target.closest('[data-s5-step]');
        if (stepBtn) {
          const [key, deltaStr] = stepBtn.getAttribute('data-s5-step').split(':');
          const delta = parseInt(deltaStr, 10) || 0;
          const stNow = inspectSection5Details();
          const dNow = stNow.data || {};
          const mapCur = {
            male: dNow.maleCount || 0,
            female: dNow.femaleCount || 0,
            trans: dNow.transCount || 0,
            abroadMale: dNow.abroadMale || 0,
            abroadFemale: dNow.abroadFemale || 0,
            abroadTrans: dNow.abroadTrans || 0
          };
          const nextVal = Math.max(0, Math.min(25, (mapCur[key] || 0) + delta));
          await autoFillSection5Defaults({ force: true, overrides: { [key]: nextVal } });
          return;
        }
        const abrZeroBtn = e.target.closest('[data-s5-abroad="zero"]');
        if (abrZeroBtn) {
          saveSection5Config({ abroadDefault: '০' });
          await autoFillSection5Defaults({ force: true, overrides: { abroadMale: '০', abroadFemale: '০', abroadTrans: '০' } });
          showToast('✅ সকল প্রবাসী সংখ্যা ০ (বিদেশী অর্থ: না) সেট হয়েছে!');
          return;
        }
        const mfsBtn = e.target.closest('[data-s5-mfs]');
        if (mfsBtn) {
          const m = mfsBtn.getAttribute('data-s5-mfs');
          saveSection5Config({ mfsAccount: m });
          await autoFillSection5Defaults({ force: true, overrides: { mfs: m } });
          showToast(`✅ মোবাইল ব্যাংকিং "${m}" নির্বাচন ও ডিফল্ট সেভ হয়েছে!`);
          return;
        }
        const trBtn = e.target.closest('[data-s5-tr]');
        if (trBtn) {
          const t = trBtn.getAttribute('data-s5-tr');
          saveSection5Config({ training: t });
          await autoFillSection5Defaults({ force: true, overrides: { training: t } });
          showToast(`✅ প্রশিক্ষণ তথ্য "${t}" নির্বাচন ও সেভ হয়েছে!`);
          return;
        }
        const actBtn = e.target.closest('[data-s5-act]');
        if (!actBtn) return;
        const act = actBtn.getAttribute('data-s5-act');
        if (act === 'fill-defaults') {
          const res = await autoFillSection5Defaults({ force: true, fillMissingOnly: true });
          showToast(`⚡ স্টেপ ৫-এর ${toBnDigits(res.filled)}টি খালি ডিফল্ট ফিল্ড পূরণ করা হয়েছে!`);
        } else if (act === 'sync-tab6') {
          const res = await autoFillSection5Defaults({ force: true, syncFromMembers: true });
          showToast(`👥 ট্যাব ৬ সদস্য অনুযায়ী সংখ্যা বসানো হয়েছে (${toBnDigits(res.filled)}টি আপডেট)!`);
        } else if (act === 'validate') {
          const st = inspectSection5Details();
          injectSection5Toolbar(panel, st);
          updateSummaryBadge(true);
          showToast(st.allValid ? `✅ স্টেপ ৫ যাচাই সফল (${toBnDigits(st.filledCount)}/${toBnDigits(st.totalRequired)})!` : `⚠️ ${st.issues[0] || 'স্টেপ ৫ অসম্পূর্ণ'}`);
        } else if (act === 'jump-tab6') {
          jumpToPortalSection('6');
        }
      });
    }
  }

  function scanFamilyMembers() {
    const tab6Panel = document.querySelector('[data-family-card-tab="6"]') ||
                      Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => p.textContent.includes('ফ্যামিলি সদস্য'));

    const memberCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    if (memberCards.length === 0) {
      const allCards = Array.from(document.querySelectorAll('.fm-member-card'));
      if (allCards.length > 0) memberCards.push(...allCards);
    }

    let actualMale = 0;
    let actualFemale = 0;
    let actualTrans = 0;
    const membersDetail = [];

    let applicantGender = normalizeBn((lastExtractedData && lastExtractedData.gender) || '');
    if (!applicantGender) {
      const gLabels = Array.from(document.querySelectorAll('label')).filter(l => normalizeBn(l.textContent).startsWith('লিঙ্গ'));
      for (const gl of gLabels) {
        if (gl.closest('.fm-member-card')) continue;
        const parent = gl.closest('.col, [class*="col-"]');
        const sel = parent?.querySelector('.v-select__selection');
        if (sel && sel.textContent.trim()) {
          applicantGender = normalizeBn(sel.textContent);
          break;
        }
      }
    }

    const maleExactTerms = ['পুরুষ', 'স্বামী', 'পুত্র', 'ছেলে', 'পিতা', 'বাবা', 'ভাই', 'দাদা', 'নানা', 'নাতি', 'শ্বশুর', 'চাচা', 'মামা', 'ফুফা', 'খালু', 'দেবর', 'ভাসুর'];
    const femaleExactTerms = ['নারী', 'মহিলা', 'স্ত্রী', 'কন্যা', 'মেয়ে', 'মেয়ে', 'মাতা', 'মা', 'বোন', 'দাদী', 'নানী', 'নাতনি', 'শাশুড়ি', 'শাশুড়ি', 'চাচী', 'মামী', 'ফুফু', 'খালা', 'ননদ', 'জা'];
    const transExactTerms = ['হিজড়া', 'তৃতীয় লিঙ্গ'];

    function matchGenderFromTerm(raw) {
      const norm = normalizeBn(raw);
      if (!norm) return '';
      if (transExactTerms.some(t => norm === t || norm.includes(t))) return 'হিজড়া';
      if (maleExactTerms.some(t => norm === t)) return 'পুরুষ';
      if (femaleExactTerms.some(t => norm === t)) return 'নারী';
      const tokens = norm.split(/[\s\/,\-\(\)]+/).filter(Boolean);
      if (tokens.some(tk => maleExactTerms.includes(tk))) return 'পুরুষ';
      if (tokens.some(tk => femaleExactTerms.includes(tk))) return 'নারী';
      return '';
    }

    memberCards.forEach((card, idx) => {
      const isSelf = card.classList.contains('fm-member-card--self') || (card.textContent.includes('সদস্য - ১') && card.textContent.includes('নিজ'));
      let detectedGender = '';
      let relationship = '';

      if (isSelf) {
        relationship = 'নিজ / আবেদনকারী';
        if (applicantGender.includes('নারী') || applicantGender.includes('মহিলা')) {
          detectedGender = 'নারী';
        } else if (applicantGender.includes('হিজড়া')) {
          detectedGender = 'হিজড়া';
        } else if (applicantGender.includes('পুরুষ')) {
          detectedGender = 'পুরুষ';
        }
      } else {
        const selects = Array.from(card.querySelectorAll('.v-select'));
        for (const sel of selects) {
          const parentCol = sel.closest('.col, [class*="col-"]') || sel.parentElement;
          const lbl = normalizeBn(parentCol?.querySelector('label')?.textContent || '');
          const selVal = normalizeBn(sel.querySelector('.v-select__selection')?.textContent || '');
          if (!selVal) continue;

          if (/লিঙ্গ/i.test(lbl)) {
            if (selVal.includes('পুরুষ')) detectedGender = 'পুরুষ';
            else if (selVal.includes('নারী') || selVal.includes('মহিলা')) detectedGender = 'নারী';
            else if (selVal.includes('হিজড়া')) detectedGender = 'হিজড়া';
          } else if (/সম্পর্ক/i.test(lbl)) {
            relationship = selVal;
          }
        }

        if (!detectedGender && relationship) {
          detectedGender = matchGenderFromTerm(relationship);
        }

        if (!detectedGender) {
          const titleText = card.querySelector('.fm-member-title')?.textContent || '';
          detectedGender = matchGenderFromTerm(titleText);
        }
      }

      if (detectedGender === 'পুরুষ') actualMale++;
      else if (detectedGender === 'নারী') actualFemale++;
      else if (detectedGender === 'হিজড়া') actualTrans++;

      membersDetail.push({
        index: idx + 1,
        isSelf,
        relationship: relationship || (isSelf ? 'নিজ' : 'অজ্ঞাত'),
        gender: detectedGender || 'অজ্ঞাত'
      });
    });

    return {
      tab6Panel,
      totalMembers: memberCards.length,
      actualMale,
      actualFemale,
      actualTrans,
      membersDetail
    };
  }

  function computeCrossMatch(declared, actual) {
    if (!declared || declared.totalCount === 0) {
      return {
        diffMale: 0,
        diffFemale: 0,
        diffTrans: 0,
        diffTotal: 0,
        isExactMatch: false,
        statusType: 'empty',
        statusText: '⏳ সেকশন ৫ এর সদস্য সংখ্যা আগে পূরণ করুন'
      };
    }

    const diffMale = declared.maleCount - actual.actualMale;
    const diffFemale = declared.femaleCount - actual.actualFemale;
    const diffTrans = declared.transCount - actual.actualTrans;
    const diffTotal = declared.totalCount - actual.totalMembers;

    const isExactMatch = (diffTotal === 0 && diffMale === 0 && diffFemale === 0 && diffTrans === 0);

    const pendingParts = [];
    const excessParts = [];
    if (diffMale > 0) pendingParts.push(`পুরুষ ${toBnDigits(diffMale)} জন`);
    if (diffFemale > 0) pendingParts.push(`নারী ${toBnDigits(diffFemale)} জন`);
    if (diffTrans > 0) pendingParts.push(`হিজড়া ${toBnDigits(diffTrans)} জন`);

    if (diffMale < 0) excessParts.push(`পুরুষ ${toBnDigits(Math.abs(diffMale))} জন`);
    if (diffFemale < 0) excessParts.push(`নারী ${toBnDigits(Math.abs(diffFemale))} জন`);
    if (diffTrans < 0) excessParts.push(`হিজড়া ${toBnDigits(Math.abs(diffTrans))} জন`);

    let statusText = '';
    let statusType = 'pending';

    if (isExactMatch) {
      statusType = 'matched';
      statusText = `✅ শতভাগ সঠিক: সকল সদস্য (${toBnDigits(declared.totalCount)} জন) মিলেছে!`;
    } else if (excessParts.length > 0 && pendingParts.length > 0) {
      statusType = 'mismatch';
      statusText = `⚠️ অমিল: ${excessParts.join(', ')} অতিরিক্ত ও ${pendingParts.join(', ')} বাকি!`;
    } else if (excessParts.length > 0) {
      statusType = 'excess';
      statusText = `❌ অতিরিক্ত: ${excessParts.join(', ')} অতিরিক্ত সদস্য দেওয়া হয়েছে!`;
    } else {
      statusType = 'pending';
      statusText = `⏳ বাকি: ${pendingParts.join(', ')} (মোট বাকি ${toBnDigits(diffTotal)} জন)`;
    }

    return {
      diffMale,
      diffFemale,
      diffTrans,
      diffTotal,
      isExactMatch,
      statusType,
      statusText
    };
  }

  function injectCrossMatchHUD() {
    if (document.getElementById('fc-crossmatch-hud')) return;

    const hud = document.createElement('div');
    hud.id = 'fc-crossmatch-hud';
    hud.innerHTML = `
      <div class="fc-cm-header" id="fc-cm-toggle-btn">
        <h4>👥 সদস্য ক্রস-ম্যাচ (<span id="fc-cm-ratio">০/০</span>)</h4>
        <span class="fc-cm-toggle" id="fc-cm-min-icon">▾</span>
      </div>
      <div class="fc-cm-body">
        <div id="fc-cm-verdict-box" class="fc-cm-verdict fc-cm-verdict-pending">
          ⏳ পর্যবেক্ষণ চলছে...
        </div>
        
        <div class="fc-cm-grid">
          <div class="fc-cm-stat-card">
            <div class="fc-cm-stat-title">📋 সেকশন ৫ ঘোষণা</div>
            <div class="fc-cm-stat-val" id="fc-cm-declared-counts">পু: ০ | না: ০ | হি: ০</div>
            <div style="font-size: 10px; color: #0d9488; font-weight: 600;">মোট: <span id="fc-cm-declared-total">০</span> জন</div>
          </div>
          <div class="fc-cm-stat-card">
            <div class="fc-cm-stat-title">📝 বর্তমান এন্ট্রি</div>
            <div class="fc-cm-stat-val" id="fc-cm-actual-counts">পু: ০ | না: ০ | হি: ০</div>
            <div style="font-size: 10px; color: #0d9488; font-weight: 600;">মোট: <span id="fc-cm-actual-total">০</span> জন</div>
          </div>
        </div>

        <div class="fc-cm-detail-list">
          <div class="fc-cm-row">
            <span>👨 পুরুষ সদস্য</span>
            <span id="fc-cm-male-status" class="fc-cm-badge fc-cm-badge-pending">০/০</span>
          </div>
          <div class="fc-cm-row">
            <span>👩 নারী সদস্য</span>
            <span id="fc-cm-female-status" class="fc-cm-badge fc-cm-badge-pending">০/০</span>
          </div>
          <div class="fc-cm-row">
            <span>⚧️ হিজড়া সদস্য</span>
            <span id="fc-cm-trans-status" class="fc-cm-badge fc-cm-badge-pending">০/০</span>
          </div>
        </div>

        <div id="fc-cm-extra-info" style="font-size: 10.5px; color: #475569; background: #f8fafc; padding: 6px 8px; border-radius: 6px; line-height: 1.35;">
          📱 এমএফএস: <b id="fc-cm-mfs">প্রযোজ্য নয়</b> | 🎓 প্রশিক্ষণ: <b id="fc-cm-training">-</b><br>
          ✈️ প্রবাসী সদস্য: <span id="fc-cm-abroad">০ জন</span> | <span id="fc-cm-cloud-stat" style="color: #0f766e; font-weight: 600;">☁️ ক্লাউড অটো-সিঙ্ক প্রস্তুত</span>
        </div>
        <div class="fc-cm-s5-row">
          <span id="fc-cm-s5-pill">স্টেপ ৫: ০/৮</span>
          <button type="button" id="fc-cm-jump-btn" class="fc-cm-jump-btn">ট্যাব ৬ →</button>
        </div>
      </div>
    `;
    document.body.appendChild(hud);

    const toggleBtn = document.getElementById('fc-cm-toggle-btn');
    const minIcon = document.getElementById('fc-cm-min-icon');
    toggleBtn.addEventListener('click', () => {
      hud.classList.toggle('minimized');
      minIcon.textContent = hud.classList.contains('minimized') ? '▴' : '▾';
    });
    const jumpBtn = document.getElementById('fc-cm-jump-btn');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', () => {
        const s6El = document.querySelector('[data-family-card-tab="6"]');
        const isS6Now = Boolean(s6El && isPanelActiveVisible(s6El));
        jumpToPortalSection(isS6Now ? '3' : '6');
      });
    }
  }

  function injectTab6Banner(container, declared, actual, match) {
    if (!container) return;
    let banner = document.getElementById('fc-tab6-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'fc-tab6-banner';
      container.insertBefore(banner, container.firstChild);
    }

    const sec8 = trackSection8Data();
    const stuCount = sec8 ? sec8.studentCount : 0;
    const women18Count = sec8 ? sec8.womenOver18Count : 0;

    const renderHash = [
      declared ? declared.maleCount : 0,
      declared ? declared.femaleCount : 0,
      declared ? declared.transCount : 0,
      declared ? declared.totalCount : 0,
      actual.actualMale,
      actual.actualFemale,
      actual.actualTrans,
      actual.totalMembers,
      match.statusType,
      match.statusText,
      stuCount,
      women18Count
    ].join('|');
    if (banner.dataset.renderHash === renderHash) return;
    banner.dataset.renderHash = renderHash;

    let bg = '#f0fdf4';
    let border = '#86efac';
    let textColor = '#166534';
    let badgeBg = '#dcfce7';

    if (match.statusType === 'pending') {
      bg = '#fffbeb';
      border = '#fde68a';
      textColor = '#92400e';
      badgeBg = '#fef3c7';
    } else if (match.statusType === 'mismatch' || match.statusType === 'excess') {
      bg = '#fef2f2';
      border = '#fecaca';
      textColor = '#991b1b';
      badgeBg = '#fee2e2';
    }

    banner.style.cssText = `margin-bottom: 14px; padding: 10px 14px; background: ${bg}; border: 1.5px solid ${border}; border-radius: 10px; font-family: -apple-system, sans-serif; box-shadow: 0 2px 6px rgba(0,0,0,0.04);`;

    banner.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
        <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; color: ${textColor}; font-size: 13px;">
          <span>👥 ফ্যামিলি সদস্য ক্রস-ম্যাচ ভ্যালিডেটর</span>
        </div>
        <span style="background: ${badgeBg}; color: ${textColor}; font-weight: 800; font-size: 11px; padding: 3px 8px; border-radius: 6px; border: 1px solid ${border};">
          ${match.statusText}
        </span>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 11.5px; background: rgba(255,255,255,0.7); padding: 6px 10px; border-radius: 6px;">
        <div>
          <b style="color: #1e3a8a;">📋 সেকশন ৫ ঘোষণা:</b> 
          পু: <b>${toBnDigits(declared ? declared.maleCount : 0)}</b> | না: <b>${toBnDigits(declared ? declared.femaleCount : 0)}</b> | হি: <b>${toBnDigits(declared ? declared.transCount : 0)}</b> | মোট: <b>${toBnDigits(declared ? declared.totalCount : 0)}</b>
        </div>
        <div>
          <b style="color: #047857;">📝 বর্তমান এন্ট্রি:</b> 
          পু: <b>${toBnDigits(actual.actualMale)}</b> | না: <b>${toBnDigits(actual.actualFemale)}</b> | হি: <b>${toBnDigits(actual.actualTrans)}</b> | মোট: <b>${toBnDigits(actual.totalMembers)}</b>
        </div>
      </div>
      <div style="margin-top: 6px; font-size: 11px; color: #334155; background: rgba(255,255,255,0.65); padding: 4px 8px; border-radius: 6px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center;">
        <span>🎓 শিক্ষার্থী: <b>${toBnDigits(stuCount)} জন</b> → সেকশন ৯ শিক্ষা ভাতা: <b style="color: ${stuCount > 0 ? '#15803d' : '#b45309'};">${stuCount > 0 ? '✅ বরাদ্দ হবে' : '০ টাকা (শিক্ষার্থী নেই)'}</b></span>
        <span>•</span>
        <span>👩 নারী (>১৮): <b>${toBnDigits(women18Count)} জন</b> (গৃহিণী ডিফল্ট)</span>
      </div>
      <div style="display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap;">
        <button id="fc-s8-scan-member-btn" type="button" style="background: #0284c7; color: #fff; border: none; padding: 6px 12px; border-radius: 6px; font-weight: 700; font-size: 11.5px; cursor: pointer; display: flex; align-items: center; gap: 5px; box-shadow: 0 1px 3px rgba(0,0,0,0.12);">
          📸 সদস্যের NID / জন্ম নিবন্ধন স্ক্যান
        </button>
        <button id="fc-s8-add-member-btn" type="button" style="background: #059669; color: #fff; border: none; padding: 6px 12px; border-radius: 6px; font-weight: 700; font-size: 11.5px; cursor: pointer; display: flex; align-items: center; gap: 5px; box-shadow: 0 1px 3px rgba(0,0,0,0.12);">
          ➕ নতুন সদস্য যোগ করুন
        </button>
        <button id="fc-s8-fill-defaults-btn" type="button" style="background: #7c3aed; color: #fff; border: none; padding: 6px 12px; border-radius: 6px; font-weight: 700; font-size: 11.5px; cursor: pointer; display: flex; align-items: center; gap: 5px; box-shadow: 0 1px 3px rgba(0,0,0,0.12);">
          ⚡ স্মার্ট ডিফল্ট দিন
        </button>
      </div>
    `;

    const scanBtn = banner.querySelector('#fc-s8-scan-member-btn');
    if (scanBtn) {
      scanBtn.onclick = () => {
        openMemberScanner(null, 'auto');
      };
    }
    const addBtn = banner.querySelector('#fc-s8-add-member-btn');
    if (addBtn) {
      addBtn.onclick = () => {
        triggerPortalAddMember();
      };
    }
    const defBtn = banner.querySelector('#fc-s8-fill-defaults-btn');
    if (defBtn) {
      defBtn.onclick = () => {
        applySmartDefaultsToAllMembers({ force: true });
      };
    }
  }

  async function syncCrossMatchToFirestore(sec5Data, membersData, matchResult) {
    try {
      const cleanId = getSafeFamilyDocId(lastExtractedData);
      if (!cleanId) return;

      const fields = {
        section5_male_declared: { integerValue: String(sec5Data ? sec5Data.maleCount : 0) },
        section5_female_declared: { integerValue: String(sec5Data ? sec5Data.femaleCount : 0) },
        section5_trans_declared: { integerValue: String(sec5Data ? sec5Data.transCount : 0) },
        section5_total_declared: { integerValue: String(sec5Data ? sec5Data.totalCount : 0) },
        section6_actual_male: { integerValue: String(membersData.actualMale || 0) },
        section6_actual_female: { integerValue: String(membersData.actualFemale || 0) },
        section6_actual_trans: { integerValue: String(membersData.actualTrans || 0) },
        section6_actual_total: { integerValue: String(membersData.totalMembers || 0) },
        family_members_cross_matched: { booleanValue: !!matchResult.isExactMatch },
        crossmatch_status_text: { stringValue: matchResult.statusText || '' },
        section5_crossmatch_updated_at: { timestampValue: new Date().toISOString() }
      };

      const updateMask = [
        'updateMask.fieldPaths=section5_male_declared',
        'updateMask.fieldPaths=section5_female_declared',
        'updateMask.fieldPaths=section5_trans_declared',
        'updateMask.fieldPaths=section5_total_declared',
        'updateMask.fieldPaths=section6_actual_male',
        'updateMask.fieldPaths=section6_actual_female',
        'updateMask.fieldPaths=section6_actual_trans',
        'updateMask.fieldPaths=section6_actual_total',
        'updateMask.fieldPaths=family_members_cross_matched',
        'updateMask.fieldPaths=crossmatch_status_text',
        'updateMask.fieldPaths=section5_crossmatch_updated_at'
      ];

      if (sec5Data && sec5Data.mfsAccount) {
        fields.section5_mfs_account = { stringValue: sec5Data.mfsAccount };
        updateMask.push('updateMask.fieldPaths=section5_mfs_account');
      }
      if (sec5Data && sec5Data.training) {
        fields.section5_social_training = { stringValue: sec5Data.training };
        updateMask.push('updateMask.fieldPaths=section5_social_training');
      }
      if (sec5Data && sec5Data.abroadMale !== undefined) {
        fields.section5_abroad_male = { integerValue: String(sec5Data.abroadMale) };
        updateMask.push('updateMask.fieldPaths=section5_abroad_male');
      }
      if (sec5Data && sec5Data.abroadFemale !== undefined) {
        fields.section5_abroad_female = { integerValue: String(sec5Data.abroadFemale) };
        updateMask.push('updateMask.fieldPaths=section5_abroad_female');
      }
      if (sec5Data && sec5Data.abroadTrans !== undefined) {
        fields.section5_abroad_trans = { integerValue: String(sec5Data.abroadTrans) };
        updateMask.push('updateMask.fieldPaths=section5_abroad_trans');
      }

      const res = await fetchExtApi(CARDS_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ familyId: cleanId, fields })
      });
      if (!res.ok) {
        console.warn('[FamilyCard Extension] R2 cross-match sync HTTP error:', res.status);
        return false;
      }
      console.log('[FamilyCard Extension] Section 5 & Cross-Match data synced to R2 for family ID:', cleanId);

      const cloudEl = document.getElementById('fc-cm-cloud-stat');
      if (cloudEl) {
        cloudEl.textContent = `☁️ ক্লাউডে সংরক্ষিত (আইডি: ${cleanId})`;
      }
      return true;
    } catch (e) {
      console.warn('[FamilyCard Extension] Firestore cross-match sync notice:', e.message);
      return false;
    }
  }

  let lastCmHudHash = '';

  function handleSection5AndCrossMatch() {
    const s5Panel = document.querySelector('[data-family-card-tab="3"]');
    const s6Panel = document.querySelector('[data-family-card-tab="6"]');
    const isS5Visible = Boolean(s5Panel && isPanelActiveVisible(s5Panel));
    const isS6Visible = Boolean(s6Panel && isPanelActiveVisible(s6Panel));

    if (!isS5Visible && !isS6Visible) {
      const hud = document.getElementById('fc-crossmatch-hud');
      if (hud && hud.style.display !== 'none') hud.style.display = 'none';
      const fid = scrapeFamilyId() || 'default';
      if (s5Panel && window.__fcSec5SeededFid !== fid) {
        window.__fcSec5SeededFid = fid;
        trackSection5Data();
      }
      return null;
    }

    const sec5Info = inspectSection5Details();
    const sec5Data = sec5Info.data || trackSection5Data();
    const membersData = scanFamilyMembers();

    if (isS5Visible && s5Panel) {
      injectSection5Toolbar(s5Panel, sec5Info, membersData);
      autoFillSection5Defaults();
    }

    injectCrossMatchHUD();
    const hudEl = document.getElementById('fc-crossmatch-hud');
    if (hudEl && hudEl.style.display !== 'block') hudEl.style.display = 'block';

    const match = computeCrossMatch(sec5Data, membersData);

    const stack = isS6Visible ? (document.querySelector('.fm-members-stack') || s6Panel?.querySelector('.v-expansion-panel-content__wrap')) : null;
    if (stack) {
      injectTab6Banner(stack, sec5Data, membersData, match);
      injectMemberCardButtons();
    }

    const cmHudHash = `${sec5Data ? JSON.stringify(sec5Data) : ''}|${sec5Info.allValid}|${membersData.actualMale}|${membersData.actualFemale}|${membersData.actualTrans}|${membersData.totalMembers}|${match.statusType}|${match.statusText}|${isS6Visible}`;
    if (cmHudHash !== lastCmHudHash) {
      lastCmHudHash = cmHudHash;
      const s5PillEl = document.getElementById('fc-cm-s5-pill');
      if (s5PillEl) {
        s5PillEl.textContent = `স্টেপ ৫: ${toBnDigits(sec5Info.filledCount)}/${toBnDigits(sec5Info.totalRequired)} ${sec5Info.allValid ? '✅' : '⚠️'}`;
        s5PillEl.style.color = sec5Info.allValid ? '#15803d' : '#b45309';
      }
      const cmJumpEl = document.getElementById('fc-cm-jump-btn');
      if (cmJumpEl) cmJumpEl.textContent = isS6Visible ? '← স্টেপ ৫' : 'ট্যাব ৬ →';

      const ratioEl = document.getElementById('fc-cm-ratio');
      if (ratioEl) {
        const decTotal = sec5Data ? sec5Data.totalCount : 0;
        ratioEl.textContent = `${toBnDigits(membersData.totalMembers)}/${toBnDigits(decTotal)} ${match.isExactMatch ? '✅' : ''}`;
      }

      const verdictBox = document.getElementById('fc-cm-verdict-box');
      if (verdictBox) {
        verdictBox.textContent = match.statusText;
        verdictBox.className = `fc-cm-verdict fc-cm-verdict-${match.statusType}`;
      }

      const decCountsEl = document.getElementById('fc-cm-declared-counts');
      const decTotEl = document.getElementById('fc-cm-declared-total');
      if (decCountsEl && sec5Data) {
        decCountsEl.textContent = `পু: ${toBnDigits(sec5Data.maleCount)} | না: ${toBnDigits(sec5Data.femaleCount)} | হি: ${toBnDigits(sec5Data.transCount)}`;
        if (decTotEl) decTotEl.textContent = toBnDigits(sec5Data.totalCount);
      }

      const actCountsEl = document.getElementById('fc-cm-actual-counts');
      const actTotEl = document.getElementById('fc-cm-actual-total');
      if (actCountsEl) {
        actCountsEl.textContent = `পু: ${toBnDigits(membersData.actualMale)} | না: ${toBnDigits(membersData.actualFemale)} | হি: ${toBnDigits(membersData.actualTrans)}`;
        if (actTotEl) actTotEl.textContent = toBnDigits(membersData.totalMembers);
      }

      function updateRowBadge(badgeId, actualCount, declaredCount) {
        const el = document.getElementById(badgeId);
        if (!el) return;
        el.textContent = `${toBnDigits(actualCount)} / ${toBnDigits(declaredCount)}`;
        if (actualCount === declaredCount && declaredCount > 0) {
          el.className = 'fc-cm-badge fc-cm-badge-matched';
        } else if (actualCount < declaredCount) {
          el.className = 'fc-cm-badge fc-cm-badge-pending';
        } else if (actualCount > declaredCount) {
          el.className = 'fc-cm-badge fc-cm-badge-excess';
        } else {
          el.className = 'fc-cm-badge fc-cm-badge-pending';
        }
      }

      updateRowBadge('fc-cm-male-status', membersData.actualMale, sec5Data ? sec5Data.maleCount : 0);
      updateRowBadge('fc-cm-female-status', membersData.actualFemale, sec5Data ? sec5Data.femaleCount : 0);
      updateRowBadge('fc-cm-trans-status', membersData.actualTrans, sec5Data ? sec5Data.transCount : 0);

      if (sec5Data) {
        const mfsEl = document.getElementById('fc-cm-mfs');
        if (mfsEl) mfsEl.textContent = sec5Data.mfsAccount || 'প্রযোজ্য নয়';
        const trainEl = document.getElementById('fc-cm-training');
        if (trainEl) trainEl.textContent = sec5Data.training || '-';
        const abroadEl = document.getElementById('fc-cm-abroad');
        if (abroadEl) {
          const abroadTot = (sec5Data.abroadMale || 0) + (sec5Data.abroadFemale || 0) + (sec5Data.abroadTrans || 0);
          abroadEl.textContent = `${toBnDigits(abroadTot)} জন`;
        }
      }
    }

    const currentHash = `${sec5Data ? JSON.stringify(sec5Data) : ''}|${membersData.actualMale}|${membersData.actualFemale}|${membersData.actualTrans}|${membersData.totalMembers}|${match.isExactMatch}`;
    if (currentHash !== lastCrossMatchHash && getSafeFamilyDocId(lastExtractedData)) {
      lastCrossMatchHash = currentHash;
      syncCrossMatchToFirestore(sec5Data, membersData, match).then((ok) => {
        if (!ok && lastCrossMatchHash === currentHash) lastCrossMatchHash = '';
      });
    }
    return { sec5Data, membersData, match };
  }

  // --- SECTION 6: BANK / MFS DETAILS (ব্যাংক/এমএফএস তথ্য - Tab 4) ---
  function getSection6BankElements() {
    const panel = document.querySelector('[data-family-card-tab="4"]') ||
                  Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => normalizeBn(p.textContent).includes('ব্যাংক/এমএফএস তথ্য'));
    if (!panel) return null;

    let ownershipSelect = null;
    let branchSelect = null;
    let bankNameSelect = null;
    let mfsProviderSelect = null;
    let accountNumberInput = null;
    let emailInput = null;

    const allCols = Array.from(panel.querySelectorAll('.col, [class*="col-"]'));
    for (const col of allCols) {
      const labelText = normalizeBn(col.querySelector('label')?.textContent || '');
      if (!labelText) continue;
      if (!ownershipSelect && labelText.includes('অ্যাকাউন্টের মালিকানা')) {
        ownershipSelect = col.querySelector('.v-select') || col;
      } else if (!branchSelect && labelText.includes('ব্যাংক শাখার নাম')) {
        branchSelect = col.querySelector('.v-select, .v-autocomplete') || col;
      } else if (!bankNameSelect && labelText.includes('ব্যাংকের নাম')) {
        bankNameSelect = col.querySelector('.v-select') || col;
      } else if (!mfsProviderSelect && (labelText.includes('এমএফএস') || labelText.includes('মোবাইল ব্যাংকিং'))) {
        mfsProviderSelect = col.querySelector('.v-select') || col;
      } else if (!accountNumberInput && (labelText.includes('হিসাব নম্বর') || labelText.includes('অ্যাকাউন্ট নম্বর') || labelText.includes('একাউন্ট নম্বর'))) {
        accountNumberInput = col.querySelector('input:not([type="hidden"])');
      } else if (!emailInput && labelText.includes('ইমেইল')) {
        emailInput = col.querySelector('input');
      }
    }

    const activeRadio = panel.querySelector('#account_type .v-radio.v-item--active label, .v-radio.v-item--active label');
    const accountTypeText = normalizeBn(activeRadio?.textContent || 'ব্যাংক অ্যাকাউন্ট');

    return { panel, ownershipSelect, branchSelect, bankNameSelect, mfsProviderSelect, accountNumberInput, emailInput, accountTypeText };
  }

  const DEFAULT_BANK_BRANCH = 'মাছপাড়া শাখা';
  let isSelectingBranch = false;
  let isSelectingOwnership = false;
  let isFillingSection6 = false;
  let lastSec6FillTs = 0;
  let activeSec6Promise = null;

  function getDefaultBankBranch() {
    const saved = normalizeBn(localStorage.getItem('fc_default_bank_branch') || '');
    if (!saved) return DEFAULT_BANK_BRANCH;
    return saved === normalizeBn(DEFAULT_BANK_BRANCH) ? DEFAULT_BANK_BRANCH : saved;
  }

  function looseBranchKey(s) {
    return normalizeBn(s).replace(/[\s\u200c\u200d.,:;'"\-–—\/()\[\]]+/g, '').replace(/শাখা$/, '');
  }

  function branchMatches(actual, target) {
    const a = looseBranchKey(actual);
    const t = looseBranchKey(target);
    if (!a || !t) return false;
    return a === t || a.includes(t);
  }

  function readSection6BranchState(col) {
    if (!col) {
      return { text: '', rawText: '', hidden: '', input: null, hiddenEl: null, isAutocomplete: false, hasSelectionEl: false, isDirty: false, searching: false };
    }
    const sel = col.querySelector('.v-select__selection');
    const inp = col.querySelector('input:not([type="hidden"])');
    const hid = col.querySelector('input[type="hidden"]');
    const selRaw = String(sel ? sel.textContent : '').trim();
    const inpRaw = String(inp ? inp.value : '').trim();
    const selText = normalizeBn(selRaw);
    const inpText = normalizeBn(inpRaw);
    return {
      text: selText || inpText,
      rawText: selRaw || inpRaw,
      hidden: hid ? String(hid.value || '') : '',
      input: inp,
      hiddenEl: hid,
      isAutocomplete: Boolean(col.classList && col.classList.contains('v-autocomplete')),
      hasSelectionEl: Boolean(sel),
      isDirty: Boolean(col.classList && col.classList.contains('v-input--is-dirty')),
      searching: col.dataset?.fcS6Searching === 'true'
    };
  }

  function isSelectedBranchMatch(st, target) {
    if (!st || st.searching || !branchMatches(st.text, target)) return false;
    // Reject unconfirmed raw search text in v-autocomplete when no item/hidden ID has been selected yet
    if (st.hiddenEl && !st.hidden && st.isAutocomplete && !st.hasSelectionEl) {
      const normTarget = normalizeBn(target);
      const normText = normalizeBn(st.text);
      if (normTarget.includes('শাখা') && !normText.includes('শাখা')) return false;
    }
    return true;
  }

  function inspectSection6Bank() {
    const elems = getSection6BankElements();
    const target = getDefaultBankBranch();
    if (!elems) {
      return { hasDom: false, elems: null, target, branchText: '', ownership: '', bankName: '', isBankAccount: true, branchOk: false, ownershipOk: false, allValid: false, issues: [] };
    }
    const explicitMfs = Boolean(elems.accountTypeText && /এমএফএস|মোবাইল ব্যাংকিং|mfs/i.test(elems.accountTypeText));
    const isBankAccount = !explicitMfs && (!elems.accountTypeText || elems.accountTypeText.includes('ব্যাংক') || Boolean(elems.branchSelect));
    const st = readSection6BranchState(elems.branchSelect);
    const ownership = normalizeBn(elems.ownershipSelect?.querySelector('.v-select__selection')?.textContent || '');
    const bankName = normalizeBn(elems.bankNameSelect?.querySelector('.v-select__selection')?.textContent || '');
    const isUserPickedValidBranch = Boolean(st.text && elems.branchSelect?.dataset?.fcS6UserEdited === 'true' && (!st.hiddenEl || st.hidden || st.hasSelectionEl));
    const branchOk = !isBankAccount ? true : (isSelectedBranchMatch(st, target) || isUserPickedValidBranch);
    const ownershipOk = !elems.ownershipSelect || Boolean(ownership);
    const issues = [];
    if (isBankAccount && elems.branchSelect) {
      if (!st.text) issues.push(`ব্যাংক শাখা খালি — ড্রপডাউন ০ থেকে "${target}" দিন`);
      else if (!branchOk) issues.push(`ব্যাংক শাখা "${st.text}" অসম্পূর্ণ — ড্রপডাউন ০ থেকে "${target}" সিলেক্ট করুন`);
    }
    if (!ownershipOk) issues.push('অ্যাকাউন্টের মালিকানা নির্বাচন করুন');
    return {
      hasDom: true,
      elems,
      target,
      branchText: st.text,
      branchHidden: st.hidden,
      ownership,
      bankName,
      isBankAccount,
      branchOk,
      ownershipOk,
      allValid: branchOk && ownershipOk,
      issues
    };
  }

  function isMenuHostClosed(el) {
    if (!el) return false;
    const host = (el.classList && el.classList.contains('v-menu__content'))
      ? el
      : (el.closest ? el.closest('.v-menu__content, .v-autocomplete__content') : null);
    if (!host) return false;
    return Boolean(host.style && host.style.display === 'none' && !(host.classList && host.classList.contains('menuable__content__active')));
  }

  function collectVuetifyMenuItems(listId, attempts) {
    let items = [];
    const boundListEl = listId ? document.getElementById(listId) : null;
    if (boundListEl) {
      if (!isMenuHostClosed(boundListEl)) {
        items = Array.from(boundListEl.querySelectorAll('.v-list-item'));
      }
    } else {
      items = Array.from(document.querySelectorAll('.v-menu__content.menuable__content__active .v-list-item, .v-autocomplete__content.menuable__content__active .v-list-item'));
      if (items.length === 0 && attempts >= 3) {
        items = Array.from(document.querySelectorAll('.v-menu__content .v-list-item, .v-autocomplete__content .v-list-item'))
          .filter(el => !isMenuHostClosed(el) && el.offsetParent !== null);
      }
    }
    return items.filter(it => {
      if (it.classList && it.classList.contains('v-list-item--disabled')) return false;
      const txt = normalizeBn(it.textContent);
      return txt && !/no data available|কোনো তথ্য নেই|পাওয়া যায়নি|তথ্য পাওয়া যায়নি/i.test(txt);
    });
  }

  // Update v-autocomplete search text without dispatching blur (Vuetify closes the menu on blur)
  function setAutocompleteSearchInput(inputEl, value) {
    if (!inputEl || inputEl.disabled) return false;
    const nextVal = String(value ?? '');
    if (typeof inputEl.focus === 'function') inputEl.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeSetter) nativeSetter.call(inputEl, nextVal);
    else inputEl.value = nextVal;
    try {
      inputEl.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: nextVal ? 'insertText' : 'deleteContentBackward',
        data: nextVal
      }));
    } catch (_) {
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  function buildBranchSearchQueries(targetText) {
    const rawFull = String(targetText || '').normalize('NFC').replace(/\s+/g, ' ').trim();
    const rawStem = rawFull.replace(/\s*শাখা\s*$/, '').trim() || rawFull;
    const normStem = normalizeBn(rawStem);
    const decomposedStem = normStem
      .replace(/\u09DC/g, '\u09A1\u09BC')
      .replace(/\u09DD/g, '\u09A2\u09BC')
      .replace(/\u09DF/g, '\u09AF\u09BC');
    // Pre-nukta slice (e.g. "মাছপা" for "মাছপাড়া") matches both nukta encodings in strict Vuetify filters
    const preNukta = rawStem.split(/[\u09DC\u09DD\u09DF\u09BC]/)[0].trim().replace(/[\u09A1\u09A2\u09AF]$/, '').trim();
    const shortStem = preNukta.length >= 3 ? preNukta : rawStem.slice(0, Math.min(5, rawStem.length));
    const tinyStem = rawStem.length > 3 ? rawStem.slice(0, 3) : '';
    const out = [];
    for (const q of [rawStem, decomposedStem, normStem, shortStem, tinyStem]) {
      if (q && !out.includes(q)) out.push(q);
    }
    return out;
  }

  async function selectVuetifyAutocomplete(container, targetText) {
    if (!container || !targetText) return false;
    const st0 = readSection6BranchState(container);
    if (isSelectedBranchMatch(st0, targetText)) return true;
    if (isSelectingBranch) return false;
    isSelectingBranch = true;
    container.dataset.fcS6Searching = 'true';
    const waitMs = (ms) => new Promise(r => setTimeout(r, ms));

    try {
      const inputEl = st0.input;
      const clickSlot = container.querySelector('.v-input__slot') || inputEl;
      const appendBtn = container.querySelector('.v-input__icon--append .v-icon, .v-input__icon--append');
      const listId = clickSlot?.getAttribute('aria-owns') || container.querySelector('[aria-owns]')?.getAttribute('aria-owns');

      const isMenuOpen = () => {
        const listEl = listId ? document.getElementById(listId) : null;
        const activeList = Boolean(listEl && ((listEl.classList && listEl.classList.contains('menuable__content__active')) || (listEl.style && listEl.style.display === 'block')));
        return clickSlot?.getAttribute('aria-expanded') === 'true' || activeList;
      };
      const openMenu = () => {
        if (isMenuOpen()) return;
        if (clickSlot) clickSlot.click();
        else if (appendBtn) appendBtn.click();
      };

      // Clear any stale/wrong selection first and wait one Vue tick so clearableCallback doesn't wipe the new search text
      if (st0.text || st0.hidden || st0.isDirty) {
        const clearBtn = container.querySelector('.v-input__icon--clear button, .v-input__icon--clear .v-icon');
        if (clearBtn) clearBtn.click();
        if (inputEl) setAutocompleteSearchInput(inputEl, '');
        await waitMs(35);
      }

      openMenu();
      if (inputEl && typeof inputEl.focus === 'function') inputEl.focus();
      await waitMs(20);

      const queries = buildBranchSearchQueries(targetText);
      let qIdx = 0;
      let activeQuery = queries[0] || normalizeBn(targetText);
      if (inputEl) setAutocompleteSearchInput(inputEl, activeQuery);

      const targetKey = looseBranchKey(targetText);
      let matchedItem = null;
      for (let attempts = 1; attempts <= 16; attempts++) {
        await waitMs(attempts === 1 ? 25 : 35);
        let items = collectVuetifyMenuItems(listId, attempts);
        if (items.length === 0 && !isMenuOpen()) {
          openMenu();
          if (inputEl) {
            inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            setAutocompleteSearchInput(inputEl, activeQuery);
          }
          await waitMs(25);
          items = collectVuetifyMenuItems(listId, attempts);
        }

        let match = items.find(it => looseBranchKey(it.textContent) === targetKey) ||
                    items.find(it => branchMatches(it.textContent, targetText));
        if (!match && items.length > 0 && activeQuery && branchMatches(items[0].textContent, activeQuery)) {
          match = items[0];
        }
        if (match) {
          matchedItem = match;
          break;
        }

        if (inputEl && (attempts === 2 || attempts === 4 || attempts === 6 || attempts === 9)) {
          if (qIdx + 1 < queries.length) {
            qIdx++;
            activeQuery = queries[qIdx];
            setAutocompleteSearchInput(inputEl, activeQuery);
          } else if (attempts === 9 && activeQuery !== '') {
            activeQuery = '';
            setAutocompleteSearchInput(inputEl, '');
          }
        }
      }

      if (matchedItem) {
        const clickable = (matchedItem.closest && matchedItem.closest('.v-list-item')) || matchedItem;
        const picked = normalizeBn(clickable.textContent);
        clickable.click();
        await waitMs(35);
        const stAfter = readSection6BranchState(container);
        if (!branchMatches(stAfter.text, picked || targetText)) {
          const inner = clickable.querySelector('.v-list-item__title, .v-list-item__content');
          if (inner) inner.click();
          await waitMs(30);
        }
        delete container.dataset.fcS6Searching;
        console.log('[FamilyCard Extension] Selected branch from dropdown 0:', picked);
        showToast(`✅ ব্যাংক শাখা "${picked}" ড্রপডাউন ০ থেকে নির্বাচিত হয়েছে!`);
        await waitMs(35);
        return true;
      }

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      console.warn('[FamilyCard Extension] Branch option not found in dropdown:', targetText);
      return false;
    } catch (e) {
      console.warn('[FamilyCard Extension] Error in selectVuetifyAutocomplete:', e);
      return false;
    } finally {
      delete container.dataset.fcS6Searching;
      isSelectingBranch = false;
    }
  }

  function selectVuetifyDropdown(container, targetText) {
    if (!container || !targetText) return Promise.resolve(false);

    const normTarget = normalizeBn(targetText);
    const currentSel = container.querySelector('.v-select__selection');
    const curSelNorm = normalizeBn(currentSel ? currentSel.textContent : '');
    if (curSelNorm && (curSelNorm === normTarget || (curSelNorm.includes(normTarget) && !isExtAntonymConflict(curSelNorm, normTarget)))) {
      return Promise.resolve(true);
    }

    if (tryBridgeVuetifySelect(container, [targetText])) {
      showToast(`✅ অ্যাকাউন্টের মালিকানা "${targetText}" নির্বাচিত হয়েছে!`);
      return Promise.resolve(true);
    }

    if (isSelectingOwnership) return Promise.resolve(false);

    return withVuetifyMenuLock(() => new Promise((resolve) => {
      isSelectingOwnership = true;
      try {
        const clickTarget = container.querySelector('.v-input__slot') || container.querySelector('input');
        if (!clickTarget) {
          isSelectingOwnership = false;
          return resolve(false);
        }

        const listId = clickTarget.getAttribute('aria-owns') || container.querySelector('[aria-owns]')?.getAttribute('aria-owns');
        clickTarget.click();
        let attempts = 0;
        const interval = setInterval(() => {
          try {
            attempts++;
            const items = collectVuetifyMenuItems(listId, attempts);
            const exact = items.find(it => normalizeBn(it.textContent) === normTarget);
            const match = exact || items.find(it => {
              const t = normalizeBn(it.textContent);
              return t.includes(normTarget) && !isExtAntonymConflict(t, normTarget);
            });
            if (match) {
              const clickable = (match.closest && match.closest('.v-list-item')) || match;
              clickable.click();
              clearInterval(interval);
              console.log('[FamilyCard Extension] Selected ownership:', targetText);
              showToast(`✅ অ্যাকাউন্টের মালিকানা "${targetText}" নির্বাচিত হয়েছে!`);
              setTimeout(() => { isSelectingOwnership = false; resolve(true); }, 16);
              return;
            }
            if (attempts >= 40) {
              clearInterval(interval);
              closeVuetifyMenuSafely(clickTarget);
              setTimeout(() => { isSelectingOwnership = false; resolve(false); }, 16);
            }
          } catch (innerErr) {
            clearInterval(interval);
            closeVuetifyMenuSafely(clickTarget);
            isSelectingOwnership = false;
            resolve(false);
          }
        }, 14);
      } catch (e) {
        console.warn('[FamilyCard Extension] Error in selectVuetifyDropdown:', e);
        isSelectingOwnership = false;
        resolve(false);
      }
    }));
  }

  function updateSection6Status() {
    const statusEl = document.getElementById('fc-s6-status');
    const pillEl = document.getElementById('fc-s6-valid-pill');
    const s6 = inspectSection6Bank();
    if (pillEl) {
      pillEl.textContent = s6.allValid ? '✅ শাখা ভ্যালিডেটেড' : '⚠️ শাখা যাচাই বাকি';
      pillEl.className = `fc-s2-pill ${s6.allValid ? 'ok' : ''}`;
    }
    if (!statusEl) return s6;
    const html = s6.allValid
      ? `✅ ব্যাংক শাখা যাচাই সফল: "${escapeHtml(s6.branchText)}" (মালিকানা: ${escapeHtml(s6.ownership || 'নিজ')})`
      : `⚠️ ${escapeHtml(s6.issues[0] || 'ব্যাংক তথ্য যাচাই করুন')}`;
    if (statusEl.dataset.lastHtml !== html) {
      statusEl.dataset.lastHtml = html;
      statusEl.innerHTML = html;
      statusEl.className = `fc-s6-status ${s6.allValid ? 'ok' : (s6.branchText ? 'err' : 'warn')}`;
    }
    return s6;
  }

  function injectSection6Toolbar(panel, currentOwnership, currentBranch) {
    if (!panel || !isPanelActiveVisible(panel)) return;
    const wrap = panel.querySelector('.v-expansion-panel-content__wrap') || panel;

    const ownershipOptions = ['নিজ', 'স্বামী', 'স্ত্রী', 'পিতা', 'মাতা', 'অভিভাবক'];
    const defaultList = [DEFAULT_BANK_BRANCH, 'পাংশা শাখা', 'রাজবাড়ী শাখা'];
    const rawBranchList = safeJsonParse(localStorage.getItem('fc_branch_list'), defaultList);
    const branchList = [];
    const seenBr = new Set();
    [...(Array.isArray(rawBranchList) && rawBranchList.length ? rawBranchList : defaultList), currentBranch].forEach((b) => {
      const nb = normalizeBn(b);
      if (nb && !seenBr.has(looseBranchKey(nb))) {
        seenBr.add(looseBranchKey(nb));
        branchList.push(nb);
      }
    });

    const s6 = inspectSection6Bank();
    const ownChips = ownershipOptions.map(o => `<button type="button" class="fc-s5-chip fc-s6-chip ${normalizeBn(o) === normalizeBn(currentOwnership) ? 'active' : ''}" data-s6-own="${escapeHtml(o)}">${escapeHtml(o)}</button>`).join('');
    const branchChips = branchList.map(b => `<button type="button" class="fc-s5-chip fc-s6-chip ${branchMatches(b, currentBranch) ? 'active' : ''}" data-s6-br="${escapeHtml(b)}">🏛️ ${escapeHtml(b)}</button>`).join('');

    const html = `
      <div class="fc-s6-head">
        <span>🏦 <b>স্টেপ ৬: ব্যাংক ও শাখা ভ্যালিডেটর</b></span>
        <span id="fc-s6-valid-pill" class="fc-s2-pill ${s6.allValid ? 'ok' : ''}">${s6.allValid ? '✅ শাখা ভ্যালিডেটেড' : '⚠️ শাখা যাচাই বাকি'}</span>
      </div>
      <div id="fc-s6-status" class="fc-s6-status ${s6.allValid ? 'ok' : (s6.branchText ? 'err' : 'warn')}">${s6.allValid ? `✅ ব্যাংক শাখা যাচাই সফল: "${escapeHtml(s6.branchText)}" (মালিকানা: ${escapeHtml(s6.ownership || 'নিজ')})` : `⚠️ ${escapeHtml(s6.issues[0] || 'ব্যাংক তথ্য যাচাই করুন')}`}</div>
      <div class="fc-s5-presets">
        <span class="fc-s5-presets-lbl">👤 মালিকানা:</span>${ownChips}
      </div>
      <div class="fc-s5-presets">
        <span class="fc-s5-presets-lbl">🏛️ শাখা (Dropdown ০):</span>${branchChips}
      </div>
      <div class="fc-s4-inline-row">
        <input type="text" id="fc-s6-new-branch" class="fc-s4-inp" placeholder="নতুন ব্যাংক শাখা যোগ করুন (যেমন: ${DEFAULT_BANK_BRANCH})...">
        <button type="button" class="fc-s2-btn accent" data-s6-act="add-branch">➕ যোগ ও সেট</button>
      </div>
      <div class="fc-s2-actions">
        <button id="fc-s6-fix-branch-btn" type="button" class="fc-s2-btn primary" data-s6-act="fix-branch">🔁 শাখা ঠিক করুন (Dropdown ০)</button>
        <button id="fc-s6-auto-fill-btn" type="button" class="fc-s2-btn" data-s6-act="auto-fill">⚡ অটো-সিলেক্ট প্রয়োগ</button>
        <button type="button" class="fc-s2-btn" data-s6-act="validate">🔍 স্টেপ ৬ যাচাই</button>
      </div>
    `;

    let bar = wrap.querySelector('#fc-section6-toolbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section6-toolbar';
      if (typeof wrap.insertBefore === 'function') wrap.insertBefore(bar, wrap.firstChild || null);
      else wrap.appendChild(bar);
    }
    const activeEl = document.activeElement;
    const isTypingInBar = activeEl && bar.contains(activeEl) && activeEl.id === 'fc-s6-new-branch';
    if (!isTypingInBar && bar.dataset.lastHtml !== html) {
      bar.dataset.lastHtml = html;
      bar.innerHTML = html;
    }

    if (!bar.__fcS6Bound) {
      bar.__fcS6Bound = true;
      bar.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target?.id === 'fc-s6-new-branch') {
          e.preventDefault();
          bar.querySelector('[data-s6-act="add-branch"]')?.click();
        }
      });
      bar.addEventListener('click', async (e) => {
        const ownBtn = e.target.closest('[data-s6-own]');
        if (ownBtn) {
          const val = ownBtn.getAttribute('data-s6-own');
          localStorage.setItem('fc_default_account_ownership', val);
          const elems = getSection6BankElements();
          if (elems?.ownershipSelect) {
            delete elems.ownershipSelect.dataset.fcS6UserEdited;
            await selectVuetifyDropdown(elems.ownershipSelect, val);
          }
          await handleSection6Bank({ force: true });
          return;
        }
        const brBtn = e.target.closest('[data-s6-br]');
        if (brBtn) {
          const val = brBtn.getAttribute('data-s6-br');
          localStorage.setItem('fc_default_bank_branch', val);
          const elems = getSection6BankElements();
          if (elems?.branchSelect) delete elems.branchSelect.dataset.fcS6UserEdited;
          await handleSection6Bank({ force: true });
          return;
        }
        const actBtn = e.target.closest('[data-s6-act]');
        if (!actBtn) return;
        const act = actBtn.getAttribute('data-s6-act');
        if (act === 'add-branch') {
          const inp = bar.querySelector('#fc-s6-new-branch');
          const val = inp ? normalizeBn(inp.value) : '';
          if (!val) { showToast('⚠️ নতুন ব্যাংক শাখার নাম লিখুন!'); return; }
          const curList = safeJsonParse(localStorage.getItem('fc_branch_list'), defaultList);
          const list = Array.isArray(curList) ? [...curList] : [...defaultList];
          if (!list.some(b => branchMatches(b, val))) list.push(val);
          localStorage.setItem('fc_branch_list', JSON.stringify(list));
          localStorage.setItem('fc_default_bank_branch', val);
          if (inp) inp.value = '';
          await handleSection6Bank({ force: true });
        } else if (act === 'fix-branch' || act === 'auto-fill') {
          const elems = getSection6BankElements();
          if (elems?.branchSelect) delete elems.branchSelect.dataset.fcS6UserEdited;
          if (elems?.ownershipSelect) delete elems.ownershipSelect.dataset.fcS6UserEdited;
          await handleSection6Bank({ force: true });
          const st = updateSection6Status();
          showToast(st && st.branchOk ? `✅ ব্যাংক শাখা "${st.branchText}" ড্রপডাউন ০ থেকে নির্বাচিত!` : `⚠️ ${st?.issues[0] || 'ব্যাংক শাখা ড্রপডাউনে পাওয়া যায়নি'}`);
        } else if (act === 'validate') {
          const st = updateSection6Status();
          updateSummaryBadge(true);
          showToast(st && st.allValid ? `✅ স্টেপ ৬ যাচাই সফল: ${st.branchText}` : `⚠️ ${st?.issues[0] || 'ব্যাংক তথ্য যাচাই করুন'}`);
        }
      });
    }
  }

  function resolveSmartStep6Ownership(rawOwnership = 'নিজ') {
    const appSig = typeof getApplicantProfileSignals === 'function' ? getApplicantProfileSignals() : {};
    const tab1 = document.querySelector('[data-family-card-tab="1"]');
    const domS2 = (tab1 && typeof readStep2FieldState === 'function') ? readStep2FieldState(tab1) : null;
    const marital = normalizeBn(domS2?.marital || appSig.marital || '');
    const gender = normalizeBn(domS2?.gender || appSig.gender || '');
    const own = normalizeBn(rawOwnership || 'নিজ');
    if (own === 'স্বামী' && (/বিধবা|অবিবাহিত|তালাক|পরিত্যক্ত/.test(marital) || gender === 'পুরুষ')) {
      return 'নিজ';
    }
    return rawOwnership || 'নিজ';
  }

  async function handleSection6Bank(opts = {}) {
    const force = Boolean(opts && opts.force);
    const tab4 = document.querySelector('[data-family-card-tab="4"]');
    if (tab4 && !isPanelActiveVisible(tab4)) return null;

    const elems = getSection6BankElements();
    if (!elems || !elems.panel || !isPanelActiveVisible(elems.panel)) return null;

    const currentOwnership = resolveSmartStep6Ownership(localStorage.getItem('fc_default_account_ownership') || 'নিজ');
    const currentBranch = getDefaultBankBranch();

    injectSection6Toolbar(elems.panel, currentOwnership, currentBranch);

    if (elems.ownershipSelect && !elems.ownershipSelect.__fcS6GuardAttached) {
      elems.ownershipSelect.__fcS6GuardAttached = true;
      elems.ownershipSelect.addEventListener('mousedown', (e) => {
        if (e.isTrusted) elems.ownershipSelect.dataset.fcS6UserEdited = 'true';
      }, true);
    }
    if (elems.branchSelect && !elems.branchSelect.__fcS6GuardAttached) {
      elems.branchSelect.__fcS6GuardAttached = true;
      elems.branchSelect.addEventListener('input', (e) => {
        if (e.isTrusted && elems.branchSelect.dataset.fcS6Searching !== 'true') {
          elems.branchSelect.dataset.fcS6UserEdited = 'true';
        }
      }, true);
    }

    if (isFillingSection6) {
      if (force && activeSec6Promise) {
        try { await activeSec6Promise; } catch (_) {}
        return handleSection6Bank(opts);
      }
      return updateSection6Status();
    }
    if (!force && Date.now() - lastSec6FillTs < 320) { return updateSection6Status(); }
    isFillingSection6 = true;
    const runSec6 = (async () => {
      try {
        if (elems.ownershipSelect && (force || elems.ownershipSelect.dataset.fcS6UserEdited !== 'true')) {
          if (force) delete elems.ownershipSelect.dataset.fcS6UserEdited;
          const curOwn = elems.ownershipSelect.querySelector('.v-select__selection')?.textContent.trim();
          if (!curOwn) await selectVuetifyDropdown(elems.ownershipSelect, currentOwnership);
        }

        const isMfsMode = /এমএফএস|mfs/i.test(elems.accountTypeText || '');
        if (isMfsMode) {
          const s5Live = trackSection5Data();
          const s5LinkedMfs = (s5Live?.mfsAccount && !/^(না|নেই|প্রযোজ্য নয়)$/i.test(normalizeBn(s5Live.mfsAccount)))
            ? s5Live.mfsAccount
            : (localStorage.getItem('fc_s5_default_mfs') || 'নগদ');
          if (elems.mfsProviderSelect && (force || elems.mfsProviderSelect.dataset.fcS6UserEdited !== 'true')) {
            const curMfs = elems.mfsProviderSelect.querySelector('.v-select__selection')?.textContent.trim();
            if (!curMfs && s5LinkedMfs) await selectVuetifyDropdown(elems.mfsProviderSelect, s5LinkedMfs);
          }
          if (elems.accountNumberInput && !String(elems.accountNumberInput.value || '').trim()) {
            const tab1El = document.querySelector('[data-family-card-tab="1"]');
            const s2Live = tab1El ? readStep2FieldState(tab1El) : null;
            const appMob = normalizeMobileNumber(s2Live?.mobile || lastExtractedData?.mobile_number || '');
            if (appMob) setReactiveValue(elems.accountNumberInput, appMob);
          }
        }

        const branchCol = elems.branchSelect;
        if (!isMfsMode && branchCol && (force || branchCol.dataset.fcS6UserEdited !== 'true')) {
          if (force) delete branchCol.dataset.fcS6UserEdited;
          const st = readSection6BranchState(branchCol);
          const activeEl = document.activeElement;
          const isTyping = Boolean(activeEl && st.input && activeEl === st.input);
          if (!isSelectedBranchMatch(st, currentBranch) && (force || !isTyping)) {
            const famKey = scrapeFamilyId() || 'default';
            if (branchCol.dataset.fcS6TryKey !== famKey) {
              branchCol.dataset.fcS6TryKey = famKey;
              branchCol.dataset.fcS6Tries = '0';
              delete branchCol.dataset.fcS6LastTryTs;
            }
            const tries = Number(branchCol.dataset.fcS6Tries || 0);
            const lastTryAt = Number(branchCol.dataset.fcS6LastTryTs || 0);
            if (force || tries < 3 || (Date.now() - lastTryAt > 12000 && tries < 6)) {
              branchCol.dataset.fcS6Tries = String(tries + 1);
              branchCol.dataset.fcS6LastTryTs = String(Date.now());
              const ok = await selectVuetifyAutocomplete(branchCol, currentBranch);
              if (ok) branchCol.dataset.fcS6Tries = '0';
            }
          }
        }
      } finally {
        lastSec6FillTs = Date.now();
        isFillingSection6 = false;
        if (activeSec6Promise === runSec6) activeSec6Promise = null;
      }
    })();
    activeSec6Promise = runSec6;
    await runSec6;
    const finalStatus = updateSection6Status();
    injectSection6Toolbar(elems.panel, currentOwnership, currentBranch);
    if (force) updateSummaryBadge(true);
    return finalStatus;
  }

  // --- SECTION 7: OTHER ELIGIBILITY INFO (যোগ্যতার অন্যান্য তথ্য - Tab 5) ---
  // Rules:
  // 1. "খানাটি ক্ষুদ্র নৃগোষ্ঠী কি না *" -> "না"
  // 2. "খানাটি বা বাসস্থানটি কোথায় অবস্থিত *" -> "ইউনিয়ন/পল্লী এলাকায়"
  // 3. "ভূমির বা বসতঘরের মালিকানা ধরণ *" -> "নিজস্ব"
  // 4. "খানার সদস্য সংখ্যা *" -> Dynamic total from Section 5 (male + female + trans, in Bengali digits)
  // 5. "খানায় কি পৃথক রান্নাঘর আছে? *" -> "হ্যা"
  // 6. "খানায় কি পৃথক খাবার ঘর/কক্ষ আছে? *" -> "না"
  // 7. "খানার প্রধান ঘরের ছাদ কি দিয়ে তৈরী *" -> "টিন/কাঠ"
  // 8. "খানার প্রধান ঘরের দেয়াল কি দিয়ে তৈরী? *" -> "টিন/কাঠের"
  // 9. "খানায় খাবার পানির উৎস কি? *" -> "টিউবওয়েল"
  // 10. "রান্নার জ্বালানির প্রধান উপকরণ কি *" -> "খড়/পাতা/তুষ/ভূষি"
  // 11. "খানায় বিদ্যুৎ লাইনের উৎস *" -> "জাতীয় গ্রিড"
  // 12. "গত ২ বছরে আপনার খানা বিদেশে অবস্থানরত কারো নিকট হতে কোন অর্থ গ্রহণ করেছে কি? *" -> "হ্যা" if Section 5 abroad total > 0, else "না"
  // 13. "খানার কোন সদস্য কি কৃষি অথবা অকৃষি শ্রমিক হিসেবে নিয়োজিত আছেন? *" -> "কৃষি খাতে শ্রম"
  // 14. "কৃষি কাজে ডিজেল ব্যবহার হলে তার মাসিক আনুমানিক পরিমাণ *" -> "০ কেজি"
  // 15. Other fields remain untouched for manual input; user can manually alter any default value without being overwritten.

  let isFillingSection7 = false;
  let lastSec7FillTs = 0;
  let activeSec7Promise = null;

  function normOptionText(s) {
    return normalizeBn(s).replace(/[\/\s\u0981]+/g, '').trim();
  }

  function selectSingleVuetifyOption(col, candidates, opts = {}) {
    if (!col || !candidates || candidates.length === 0) return Promise.resolve(false);
    const tagAttr = opts.tagAttr || 'fcS7DefaultApplied';

    const hasVSelect = Boolean(col.classList?.contains('v-select') || col.querySelector('.v-select'));
    const plainInput = !hasVSelect ? col.querySelector('input:not([type="hidden"]):not([disabled])') : null;
    if (plainInput) {
      if (plainInput.value && candidates.some(c => normOptionText(plainInput.value) === normOptionText(c))) {
        col.dataset[tagAttr] = 'true';
        return Promise.resolve(true);
      }
      setReactiveValue(plainInput, candidates[0], { noFocus: Boolean(opts.noFocus) });
      col.dataset[tagAttr] = 'true';
      return Promise.resolve(true);
    }

    const currentSel = col.querySelector('.v-select__selection');
    const curText = currentSel ? currentSel.textContent.trim() : '';

    if (curText && candidates.some(c => normalizeBn(curText) === normalizeBn(c) || normOptionText(curText) === normOptionText(c))) {
      col.dataset[tagAttr] = 'true';
      return Promise.resolve(true);
    }
    if (opts.respectNonEmpty && curText) return Promise.resolve(false);

    // Instant MAIN-world Vuetify bridge (avoids opening/closing portal menus)
    if (tryBridgeVuetifySelect(col, candidates, {
      tagAttr,
      respectNonEmpty: Boolean(opts.respectNonEmpty),
      selectAllMatches: Boolean(opts.selectAllMatches),
      looseMatch: Boolean(opts.looseMatch)
    })) {
      return Promise.resolve(true);
    }

    return withVuetifyMenuLock(() => new Promise((resolve) => {
      const slot = col.querySelector('.v-input__slot') || col.querySelector('[role="button"]') || col.querySelector('input');
      if (!slot) return resolve(false);

      const listId = slot.getAttribute('aria-owns') || col.querySelector('[aria-owns]')?.getAttribute('aria-owns');
      if (slot.getAttribute('aria-expanded') !== 'true') slot.click();

      const normCands = candidates.map(c => normalizeBn(c));
      const maxAttempts = opts.maxAttempts || (opts.waitForOptionsMs ? Math.max(24, Math.ceil(opts.waitForOptionsMs / 12)) : 38);
      const missCap = opts.waitForOptionsMs ? 0 : 2;
      let attempts = 0;
      let nonEmptyMisses = 0;
      const timer = setInterval(() => {
        try {
          attempts++;
          const items = collectVuetifyMenuItems(listId, attempts);

          if (items.length > 0) {
            let matchedItem = items.find(it => normCands.some(c => normalizeBn(it.textContent) === c));
            if (!matchedItem) {
              matchedItem = items.find(it => candidates.some(c => normOptionText(it.textContent) === normOptionText(c)));
            }
            if (!matchedItem) {
              matchedItem = items.find(it => {
                const tNorm = normalizeBn(it.textContent);
                return normCands.some(c => c.length > 2 && tNorm.includes(c) && !isExtAntonymConflict(tNorm, c));
              });
            }

            if (matchedItem) {
              const clickable = matchedItem.closest('.v-list-item') || matchedItem;
              clickable.click();
              col.dataset[tagAttr] = 'true';
              clearInterval(timer);
              setTimeout(() => resolve(true), 14);
              return;
            }
            if (missCap > 0) nonEmptyMisses++;
          }

          if (attempts >= maxAttempts || (missCap > 0 && nonEmptyMisses >= missCap)) {
            clearInterval(timer);
            closeVuetifyMenuSafely(slot);
            setTimeout(() => resolve(false), 12);
          }
        } catch (_) {
          clearInterval(timer);
          closeVuetifyMenuSafely(slot);
          resolve(false);
        }
      }, 12);
    }));
  }

  function getSection7Rules(sec5Data) {
    const customDefaults = safeJsonParse(localStorage.getItem('fc_section7_custom_defaults'), {});
    const preList = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
    const preMetrics = (preList.length > 0 && typeof deriveStepMetricsFromPreloadedMembers === 'function')
      ? deriveStepMetricsFromPreloadedMembers(preList)
      : null;
    const totalMembers = (sec5Data && sec5Data.totalCount > 0) ? sec5Data.totalCount : (preMetrics?.totalMembers || 0);
    const abroadTotal = sec5Data
      ? ((sec5Data.abroadMale || 0) + (sec5Data.abroadFemale || 0) + (sec5Data.abroadTrans || 0))
      : ((preMetrics?.abroadMale || 0) + (preMetrics?.abroadFemale || 0) + (preMetrics?.abroadTrans || 0));
    const remittanceAnswer = abroadTotal > 0 ? 'হ্যা' : 'না';

    return [
      {
        key: 'ethnic_minority',
        match: (lbl) => lbl.includes('ক্ষুদ্র নৃগোষ্ঠী'),
        candidates: customDefaults.ethnic_minority ? [customDefaults.ethnic_minority] : ['না'],
        isDynamic: false
      },
      {
        key: 'residence_location',
        match: (lbl) => lbl.includes('বাসস্থানটি কোথায় অবস্থিত') || lbl.includes('বাসস্থানটি কোথায় অবস্থিত'),
        candidates: customDefaults.residence_location ? [customDefaults.residence_location] : ['ইউনিয়ন/পল্লী এলাকায়', 'ইউনিয়ন/পল্লী এলাকায়'],
        isDynamic: false
      },
      {
        key: 'land_ownership',
        match: (lbl) => lbl.includes('ভূমির বা বসতঘরের মালিকানা'),
        candidates: customDefaults.land_ownership ? [customDefaults.land_ownership] : ['নিজস্ব'],
        isDynamic: false
      },
      {
        key: 'household_members',
        match: (lbl) => lbl.includes('খানার সদস্য সংখ্যা'),
        candidates: totalMembers >= 10
          ? [toBnDigits(totalMembers), String(totalMembers), '১০+', '10+']
          : (totalMembers > 0 ? [toBnDigits(totalMembers), String(totalMembers)] : []),
        isDynamic: true,
        dynamicVal: String(totalMembers)
      },
      {
        key: 'separate_kitchen',
        match: (lbl) => lbl.includes('পৃথক রান্নাঘর আছে'),
        candidates: customDefaults.separate_kitchen ? [customDefaults.separate_kitchen] : ['হ্যা', 'হ্যাঁ'],
        isDynamic: false
      },
      {
        key: 'separate_dining',
        match: (lbl) => lbl.includes('পৃথক খাবার ঘর'),
        candidates: customDefaults.separate_dining ? [customDefaults.separate_dining] : ['না'],
        isDynamic: false
      },
      {
        key: 'roof_material',
        match: (lbl) => lbl.includes('প্রধান ঘরের ছাদ কি দিয়ে তৈরী') || lbl.includes('প্রধান ঘরের ছাদ'),
        candidates: customDefaults.roof_material ? [customDefaults.roof_material] : ['টিন/কাঠ', 'টিন কাঠ'],
        isDynamic: false
      },
      {
        key: 'wall_material',
        match: (lbl) => lbl.includes(normalizeBn('প্রধান ঘরের দেয়াল')) || lbl.includes(normalizeBn('প্রধান ঘরের দেওয়াল')),
        candidates: customDefaults.wall_material ? [customDefaults.wall_material] : ['টিন/কাঠের', 'টিন/কাঠ', 'টিন কাঠ'],
        isDynamic: false
      },
      {
        key: 'water_source',
        match: (lbl) => lbl.includes('খাবার পানির উৎস কি'),
        candidates: customDefaults.water_source ? [customDefaults.water_source] : ['টিউবওয়েল', 'টিউবওয়েল'],
        isDynamic: false
      },
      {
        key: 'cooking_fuel',
        match: (lbl) => lbl.includes('রান্নার জ্বালানির প্রধান উপকরণ কি') && !lbl.includes('এলপিজি'),
        candidates: customDefaults.cooking_fuel ? [customDefaults.cooking_fuel] : ['খড়/পাতা/তুষ/ভূষি', 'খড়/পাতা/তুষ/ভূষি'],
        isDynamic: false
      },
      {
        key: 'lpg_usage',
        match: (lbl) => lbl.includes('এলপিজি গ্যাস ব্যবহারের পরিমান') || lbl.includes('এলপিজি গ্যাস ব্যবহারের পরিমাণ'),
        candidates: customDefaults.lpg_usage ? [customDefaults.lpg_usage] : ['০ কেজি', '0 কেজি'],
        isDynamic: false
      },
      {
        key: 'electricity_source',
        match: (lbl) => lbl.includes('বিদ্যুৎ লাইনের উৎস'),
        candidates: customDefaults.electricity_source ? [customDefaults.electricity_source] : ['জাতীয় গ্রিড', 'জাতীয় গ্রিড'],
        isDynamic: false
      },
      {
        key: 'foreign_remittance',
        match: (lbl) => lbl.includes('বিদেশে অবস্থানরত কারো নিকট হতে কোন অর্থ গ্রহণ করেছে কি'),
        candidates: remittanceAnswer === 'হ্যা' ? ['হ্যা', 'হ্যাঁ'] : ['না'],
        isDynamic: true,
        dynamicVal: remittanceAnswer
      },
      {
        key: 'labor_sector',
        match: (lbl) => lbl.includes('কৃষি অথবা অকৃষি শ্রমিক হিসেবে নিয়োজিত আছেন') || lbl.includes('কৃষি অথবা অকৃষি শ্রমিক'),
        candidates: customDefaults.labor_sector ? [customDefaults.labor_sector] : ['কৃষি খাতে শ্রম'],
        isDynamic: false
      },
      {
        key: 'children_count',
        match: (lbl) => lbl.includes('খানার শিশু সংখ্যা') || lbl.includes('শিশু সংখ্যা'),
        candidates: [toBnDigits(Math.min(5, preMetrics?.minorCount || 0)) + ((preMetrics?.minorCount || 0) >= 5 ? '+' : ''), String(preMetrics?.minorCount || 0)],
        isDynamic: true,
        dynamicVal: String(preMetrics?.minorCount || 0)
      },
      {
        key: 'head_age_band',
        match: (lbl) => lbl.includes('খানার প্রধানের বয়স') || lbl.includes('খানার প্রধানের বয়স') || lbl.includes('খানা প্রধানের বয়স'),
        candidates: (() => {
          const ageN = typeof computeExactAgeFromDob === 'function' ? computeExactAgeFromDob(lastExtractedData?.dob || '') : null;
          if (ageN === null) return [];
          if (ageN <= 30) return ['১৮-৩০', '১৮ - ৩০', '৩০ এর কম'];
          if (ageN <= 45) return ['৩১-৪৫', '৩১ - ৪৫'];
          if (ageN <= 60) return ['৪৬-৬০', '৪৬ - ৬০'];
          return ['৬০+', '৬০ এর উপরে', '৬১+'];
        })(),
        isDynamic: true,
        dynamicVal: String(lastExtractedData?.dob || '')
      },
      {
        key: 'head_education',
        match: (lbl) => lbl.includes('খানা প্রধানের শিক্ষা'),
        candidates: customDefaults.head_education ? [customDefaults.head_education] : ['নিরক্ষর', 'কোনো প্রাতিষ্ঠানিক শিক্ষা নেই'],
        isDynamic: false
      },
      {
        key: 'spouse_education',
        match: (lbl) => lbl.includes('স্বামীর শিক্ষা'),
        candidates: (() => {
          const s2 = typeof readStep2FieldState === 'function' ? readStep2FieldState(document.querySelector('[data-family-card-tab="1"]')) : {};
          const mar = normalizeBn(s2?.marital || lastExtractedData?.marital_status || '');
          const gen = normalizeBn(s2?.gender || lastExtractedData?.gender || '');
          if (/বিধবা|বিপত্নীক|অবিবাহিত|তালাক|পরিত্যক্ত/.test(mar) || gen === 'পুরুষ') {
            return ['স্বামী নেই/ প্রযোজ্য নয়', 'স্বামী নেই / প্রযোজ্য নয়', 'প্রযোজ্য নয়'];
          }
          return customDefaults.spouse_education ? [customDefaults.spouse_education] : ['নিরক্ষর', 'কোনো প্রাতিষ্ঠানিক শিক্ষা নেই'];
        })(),
        isDynamic: true
      },
      {
        key: 'toilet_type',
        match: (lbl) => lbl.includes('পায়খানা') || lbl.includes('পায়খানা') || lbl.includes('টয়লেট'),
        candidates: customDefaults.toilet_type ? [customDefaults.toilet_type] : ['পিট/গর্ত', 'স্যানিটারি ল্যাট্রিন (রিং স্ল্যাব)'],
        isDynamic: false
      },
      {
        key: 'total_land',
        match: (lbl) => lbl.includes('মোট জমির পরিমাণ'),
        candidates: customDefaults.total_land ? [customDefaults.total_land] : ['০.৫০ একর বা তার কম', 'ভূমিহীন (০.০০ একর)'],
        isDynamic: false
      },
      {
        key: 'safety_net',
        match: (lbl) => lbl.includes('অন্য কোনো ভাতা') || lbl.includes('অন্য ভাতা') || lbl.includes('সামাজিক নিরাপত্তা ভাতা'),
        candidates: preMetrics?.anySafetyNet ? ['হ্যা', 'হ্যাঁ'] : (customDefaults.safety_net ? [customDefaults.safety_net] : ['না']),
        isDynamic: true,
        dynamicVal: preMetrics?.anySafetyNet ? 'হ্যা' : 'না'
      },
      {
        key: 'rooms_val',
        match: (lbl) => lbl.includes('মোট রুম/কক্ষ সংখ্যা') || lbl.includes('রুম/কক্ষ সংখ্যা'),
        candidates: customDefaults.rooms_val ? [customDefaults.rooms_val, normalizeDigits(customDefaults.rooms_val)] : (totalMembers >= 5 ? ['৩', '3'] : ['২', '2']),
        isDynamic: true,
        dynamicVal: totalMembers >= 5 ? '3' : '2'
      },
      {
        key: 'diesel_usage',
        match: (lbl) => lbl.includes('কৃষি কাজে ডিজেল ব্যবহার হলে তার মাসিক আনুমানিক পরিমাণ'),
        candidates: customDefaults.diesel_usage ? [customDefaults.diesel_usage] : ['০ কেজি', '0 কেজি'],
        isDynamic: false
      }
    ];
  }

  function inspectSection7Eligibility(panelOverride = null) {
    const panel = panelOverride || document.querySelector('[data-family-card-tab="5"]') ||
                  Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => normalizeBn(p.textContent).includes('যোগ্যতার অন্যান্য তথ্য')) ||
                  null;
    const sec5 = trackSection5Data();
    if (!panel) {
      return {
        hasDom: false,
        panel: null,
        totalQuestions: 0,
        filledCount: 0,
        missingFields: [],
        issues: [],
        floorChecked: [],
        assetChecked: [],
        memberVal: null,
        childrenVal: null,
        roomsVal: '',
        remittanceVal: '',
        allValid: false
      };
    }

    const topCols = Array.from(panel.querySelectorAll('.col, [class*="col-"]')).filter(col => !col.closest('.fc-pmt-multi-grid'));
    let totalQuestions = 0;
    let filledCount = 0;
    const missingFields = [];
    const issues = [];
    let memberVal = null;
    let childrenVal = null;
    let roomsVal = '';
    let remittanceVal = '';
    let cookingFuelVal = '';
    let lpgVal = '';
    let floorChecked = [];
    let assetChecked = [];

    for (const col of topCols) {
      const labelEl = col.querySelector('label');
      if (!labelEl) continue;
      const lbl = normalizeBn(labelEl.textContent).replace(/[\*\s]+/g, ' ').trim();
      const shortLbl = lbl.split(/[(?]/)[0].trim().slice(0, 42);
      const multiGrid = col.querySelector('.fc-pmt-multi-grid');

      if (multiGrid) {
        totalQuestions++;
        const cbs = Array.from(multiGrid.querySelectorAll('input[type="checkbox"]'));
        const checkedLabels = cbs.filter(cb => {
          return Boolean(cb.checked || cb.getAttribute('aria-checked') === 'true' || cb.closest('.v-input--is-dirty'));
        }).map(cb => {
          const cid = cb.id;
          const cbLbl = (cid && multiGrid.querySelector(`label[for="${cid}"]`)) || cb.closest('.v-input')?.querySelector('label');
          return normalizeBn(cbLbl?.textContent || cb.value || '');
        }).filter(Boolean);

        if (checkedLabels.length > 0) filledCount++;
        else missingFields.push(shortLbl);

        if (lbl.includes('মেঝে') || lbl.includes('ফ্লোর')) floorChecked = checkedLabels;
        else if (lbl.includes('পরিসম্পদ')) assetChecked = checkedLabels;
        continue;
      }

      if (!col.querySelector('.v-select') && !col.querySelector('input:not([type="hidden"])')) continue;
      totalQuestions++;
      const curSelVal = normalizeBn(col.querySelector('.v-select__selection')?.textContent || '');
      const curPlainVal = !col.querySelector('.v-select') ? normalizeBn(col.querySelector('input:not([type="hidden"])')?.value || '') : '';
      const val = curSelVal || curPlainVal;
      if (val) filledCount++;
      else missingFields.push(shortLbl);

      if (lbl.includes('খানার সদস্য সংখ্যা')) {
        const n = parseInt(normalizeDigits(val).replace(/[^0-9]/g, ''), 10);
        if (!isNaN(n)) memberVal = n;
      } else if (lbl.includes('শিশু সংখ্যা')) {
        const n = parseInt(normalizeDigits(val).replace(/[^0-9]/g, ''), 10);
        if (!isNaN(n)) childrenVal = n;
      } else if (lbl.includes('রুম') || lbl.includes('কক্ষ সংখ্যা')) {
        roomsVal = val;
      } else if (lbl.includes('বিদেশে অবস্থানরত কারো নিকট হতে কোন অর্থ')) {
        remittanceVal = val;
      } else if (lbl.includes('রান্নার জ্বালানির প্রধান উপকরণ কি') && !lbl.includes('এলপিজি')) {
        cookingFuelVal = val;
      } else if (lbl.includes('এলপিজি গ্যাস ব্যবহারের পরিমান') || lbl.includes('এলপিজি গ্যাস ব্যবহারের পরিমাণ')) {
        lpgVal = val;
      }
    }

    if (sec5 && sec5.totalCount > 0 && memberVal !== null && memberVal !== sec5.totalCount) {
      issues.push(`সেকশন ৫ (${toBnDigits(sec5.totalCount)} জন) ও সেকশন ৭ সদস্য সংখ্যা (${toBnDigits(memberVal)} জন) মিলছে না`);
    }
    if (sec5 && remittanceVal) {
      const abroadTot = (sec5.abroadMale || 0) + (sec5.abroadFemale || 0) + (sec5.abroadTrans || 0);
      const isYes = remittanceVal.startsWith('হ্যা');
      if (abroadTot > 0 && !isYes) issues.push('সেকশন ৫-এ প্রবাসী আছে — বিদেশী অর্থ "হ্যা" হতে হবে');
      if (abroadTot === 0 && (sec5.totalCount > 0 || sec5.filledCount > 0) && isYes) issues.push('সেকশন ৫-এ প্রবাসী ০ — বিদেশী অর্থ "না" হতে হবে');
    }
    if (memberVal !== null && childrenVal !== null && childrenVal > memberVal) {
      issues.push(`শিশু সংখ্যা (${toBnDigits(childrenVal)}) মোট সদস্যের (${toBnDigits(memberVal)}) চেয়ে বেশি হতে পারবে না`);
    }
    if (cookingFuelVal && cookingFuelVal.includes('এলপিজি') && lpgVal && /^০\s*কেজি|^0\s*কেজি/i.test(lpgVal)) {
      issues.push('জ্বালানি এলপিজি হলে এলপিজির পরিমাণ ০ কেজি থেকে পরিবর্তন করুন');
    }

    const allValid = totalQuestions > 0 && missingFields.length === 0 && issues.length === 0;
    return {
      hasDom: totalQuestions > 0,
      panel,
      totalQuestions,
      filledCount,
      missingFields,
      issues,
      floorChecked,
      assetChecked,
      memberVal,
      childrenVal,
      roomsVal,
      remittanceVal,
      allValid
    };
  }

  function clickSection7CheckboxLabels(panel, targetLabels) {
    if (!panel || !Array.isArray(targetLabels) || !targetLabels.length) return 0;
    let toggled = 0;
    const normTargets = targetLabels.map(t => normalizeBn(t));
    const grids = Array.from(panel.querySelectorAll('.fc-pmt-multi-grid'));
    for (const g of grids) {
      const cbs = Array.from(g.querySelectorAll('input[type="checkbox"]'));
      for (const cb of cbs) {
        const cbLbl = normalizeBn(((cb.id && g.querySelector(`label[for="${cb.id}"]`)) || cb.closest('.v-input')?.querySelector('label'))?.textContent || '');
        if (!cbLbl || !normTargets.some(t => cbLbl.includes(t))) continue;
        const isChecked = Boolean(cb.checked || cb.getAttribute('aria-checked') === 'true' || cb.closest('.v-input--is-dirty'));
        if (!isChecked) {
          cb.click();
          toggled++;
        }
      }
    }
    return toggled;
  }

  function injectSection7Toolbar(panel, sec5Data) {
    if (!panel || !isPanelActiveVisible(panel)) return;
    const wrap = panel.querySelector('.v-expansion-panel-content__wrap') || panel;

    const totalMembers = (sec5Data && sec5Data.totalCount > 0) ? sec5Data.totalCount : 0;
    const abroadTotal = sec5Data
      ? ((sec5Data.abroadMale || 0) + (sec5Data.abroadFemale || 0) + (sec5Data.abroadTrans || 0))
      : 0;
    const remittanceText = abroadTotal > 0 ? 'হ্যা (প্রবাসী > ০)' : 'না (প্রবাসী ০)';
    const s7 = inspectSection7Eligibility(panel);

    let bar = wrap.querySelector('#fc-section7-toolbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section7-toolbar';
      wrap.insertBefore(bar, wrap.firstChild || null);
    }

    const renderHash = `${totalMembers}|${abroadTotal}|${s7.filledCount}/${s7.totalQuestions}|${s7.issues.join(',')}|${s7.floorChecked.join(',')}|${s7.assetChecked.length}|${s7.roomsVal}`;
    if (bar.dataset.renderHash === renderHash) return;
    bar.dataset.renderHash = renderHash;

    const statusPill = s7.allValid
      ? `<span class="fc-s2-pill ok">✅ ${toBnDigits(s7.filledCount)}/${toBnDigits(s7.totalQuestions)} সম্পূর্ণ</span>`
      : `<span class="fc-s2-pill">${s7.issues.length ? '❌ অমিল আছে' : `⏳ ${toBnDigits(s7.filledCount)}/${toBnDigits(s7.totalQuestions)} পূরণ`}</span>`;

    const issueBanner = (s7.issues.length || s7.missingFields.length)
      ? `<div class="fc-s5-issues ${s7.issues.length ? 'err' : ''}">${s7.issues.length ? `❌ ${escapeHtml(s7.issues.join(' • '))}` : ''}${s7.issues.length && s7.missingFields.length ? ' | ' : ''}${s7.missingFields.length ? `⚠️ বাকি (${toBnDigits(s7.missingFields.length)}টি): ${escapeHtml(s7.missingFields.slice(0, 4).join(', '))}${s7.missingFields.length > 4 ? '…' : ''}` : ''}</div>`
      : '';

    bar.innerHTML = `
      <div class="fc-s7-head">
        <span>🏡 <b>স্টেপ ৭: যোগ্যতার অন্যান্য তথ্য ভ্যালিডেটর</b></span>
        ${statusPill}
      </div>
      <div class="fc-s7-grid">
        <div class="fc-s5-card">
          <div class="fc-s5-card-title">👨‍👩‍👧‍👦 সদস্য সিঙ্ক (সেকশন ৫)</div>
          <div class="fc-s5-card-val">${s7.memberVal !== null ? `${toBnDigits(s7.memberVal)} জন` : 'ফাঁকা'} ${totalMembers > 0 ? `(সেকশন ৫: ${toBnDigits(totalMembers)})` : ''}</div>
        </div>
        <div class="fc-s5-card">
          <div class="fc-s5-card-title">👶 শিশু ও কক্ষ সংখ্যা</div>
          <div class="fc-s5-card-val">শিশু: ${s7.childrenVal !== null ? toBnDigits(s7.childrenVal) : '-'} • কক্ষ: ${escapeHtml(s7.roomsVal || '-')}</div>
        </div>
        <div class="fc-s5-card">
          <div class="fc-s5-card-title">🏠 মেঝে ও পরিসম্পদ</div>
          <div class="fc-s5-card-val">মেঝে: ${s7.floorChecked.length ? escapeHtml(s7.floorChecked[0]) : 'নেই'} • সম্পদ: ${toBnDigits(s7.assetChecked.length)}টি</div>
        </div>
      </div>
      ${issueBanner}
      <div style="font-size:11px; color:#15803d; font-weight:600;">
        ✈️ বিদেশ হতে অর্থ: <b>${remittanceText}</b> • 💡 বাকি ফিল্ডগুলো দ্রুত পূরণ বা মেঝে/পরিসম্পদ টিক দিন:
      </div>
      <div class="fc-s2-actions">
        <button id="fc-s7-apply-btn" type="button" class="fc-s2-btn primary">⚡ স্মার্ট ডিফল্ট বসান</button>
        <button type="button" class="fc-s2-btn" data-s7-preset="floor-mud">🪵 মেঝে: মাটি</button>
        <button type="button" class="fc-s2-btn" data-s7-preset="assets-basic">📱 সাধারণ পরিসম্পদ</button>
        <button id="fc-s7-save-custom-btn" type="button" class="fc-s2-btn accent">💾 কাস্টম সেভ</button>
        <button id="fc-s7-reset-custom-btn" type="button" class="fc-s2-btn">🔄 রিসেট</button>
        <button id="fc-s7-validate-btn" type="button" class="fc-s2-btn">🔍 যাচাই</button>
      </div>
    `;

    bar.querySelector('#fc-s7-apply-btn').onclick = () => {
      const cols = Array.from(panel.querySelectorAll('.col, [class*="col-"]'));
      cols.forEach(c => {
        delete c.dataset.fcS7DefaultApplied;
        delete c.dataset.fcS7UserEdited;
      });
      if (isFillingSection7) { showToast('⏳ সেকশন ৭ পূরণ চলছে, অনুগ্রহ করে অপেক্ষা করুন...'); return; }
      handleSection7Eligibility(true);
      showToast('⚡ সেকশন ৭-এর স্মার্ট ডিফল্ট মান পুনরায় প্রয়োগ করা হচ্ছে...');
    };

    bar.querySelector('[data-s7-preset="floor-mud"]')?.addEventListener('click', () => {
      const n = clickSection7CheckboxLabels(panel, ['মাটি']);
      bar.dataset.renderHash = '';
      injectSection7Toolbar(panel, sec5Data);
      updateSummaryBadge(true);
      showToast(n ? '✅ মেঝে হিসেবে "মাটি" টিক দেওয়া হয়েছে!' : 'ℹ️ মেঝে "মাটি" আগেই টিক দেওয়া আছে।');
    });

    bar.querySelector('[data-s7-preset="assets-basic"]')?.addEventListener('click', () => {
      const n = clickSection7CheckboxLabels(panel, ['মোবাইল ফোন', 'খাট', 'টিউবওয়েল', 'সোলার প্যানেল']);
      bar.dataset.renderHash = '';
      injectSection7Toolbar(panel, sec5Data);
      updateSummaryBadge(true);
      showToast(n ? `✅ ${toBnDigits(n)}টি সাধারণ পরিসম্পদ টিক দেওয়া হয়েছে!` : 'ℹ️ সাধারণ পরিসম্পদ আগেই টিক দেওয়া আছে।');
    });

    bar.querySelector('#fc-s7-save-custom-btn').onclick = () => {
      const rules = getSection7Rules(sec5Data);
      const cols = Array.from(panel.querySelectorAll('.col, [class*="col-"]')).filter(c => !c.closest('.fc-pmt-multi-grid'));
      const custom = safeJsonParse(localStorage.getItem('fc_section7_custom_defaults'), {});
      let savedCnt = 0;
      cols.forEach(col => {
        const lbl = normalizeBn(col.querySelector('label')?.textContent || '').replace(/[\*\s]+/g, ' ').trim();
        if (!lbl) return;
        const rule = rules.find(r => !r.isDynamic && r.match(lbl));
        if (rule) {
          const curVal = normalizeBn(col.querySelector('.v-select__selection')?.textContent || '');
          if (curVal) { custom[rule.key] = curVal; savedCnt++; }
        }
      });
      localStorage.setItem('fc_section7_custom_defaults', JSON.stringify(custom));
      showToast(`✅ ${toBnDigits(savedCnt)}টি কাস্টম ডিফল্ট মান সেভ হয়েছে!`);
    };

    bar.querySelector('#fc-s7-reset-custom-btn').onclick = () => {
      localStorage.removeItem('fc_section7_custom_defaults');
      const cols = Array.from(panel.querySelectorAll('.col, [class*="col-"]'));
      cols.forEach(c => {
        delete c.dataset.fcS7DefaultApplied;
        delete c.dataset.fcS7UserEdited;
      });
      if (isFillingSection7) { showToast('⏳ সেকশন ৭ পূরণ চলছে, অনুগ্রহ করে অপেক্ষা করুন...'); return; }
      handleSection7Eligibility(true);
      showToast('🔄 ফ্যাক্টরি ডিফল্ট রিসেট ও পুনরায় প্রয়োগ করা হচ্ছে...');
    };

    bar.querySelector('#fc-s7-validate-btn').onclick = () => {
      bar.dataset.renderHash = '';
      const latest = inspectSection7Eligibility(panel);
      injectSection7Toolbar(panel, sec5Data);
      updateSummaryBadge(true);
      showToast(latest.allValid ? `✅ স্টেপ ৭ যাচাই সফল (${toBnDigits(latest.filledCount)}/${toBnDigits(latest.totalQuestions)})!` : `⚠️ ${(latest.issues[0] || `বাকি: ${latest.missingFields[0] || 'ফিল্ড যাচাই করুন'}`)}`);
    };
  }

  async function handleSection7Eligibility(forceAll = false) {
    const panel = document.querySelector('[data-family-card-tab="5"]') ||
                  Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => normalizeBn(p.textContent).includes('যোগ্যতার অন্যান্য তথ্য'));
    if (!panel || !isPanelActiveVisible(panel)) return;

    const sec5Data = trackSection5Data();
    injectSection7Toolbar(panel, sec5Data);

    if (isFillingSection7) {
      if (forceAll && activeSec7Promise) {
        try { await activeSec7Promise; } catch (_) {}
        return handleSection7Eligibility(forceAll);
      }
      return;
    }
    if (!forceAll && Date.now() - lastSec7FillTs < 400) return;

    const rules = getSection7Rules(sec5Data);
    const cols = Array.from(panel.querySelectorAll('.col, [class*="col-"]')).filter(col => !col.closest('.fc-pmt-multi-grid'));
    const queue = [];

    let curCookingFuel = '';
    let curLaborSector = '';
    for (const c of cols) {
      const l = normalizeBn(c.querySelector('label')?.textContent || '').replace(/[\*\s]+/g, ' ').trim();
      if (l.includes('রান্নার জ্বালানির প্রধান উপকরণ কি') && !l.includes('এলপিজি')) {
        curCookingFuel = normalizeBn(c.querySelector('.v-select__selection')?.textContent || '');
      } else if (l.includes('কৃষি অথবা অকৃষি শ্রমিক')) {
        curLaborSector = normalizeBn(c.querySelector('.v-select__selection')?.textContent || '');
      }
    }

    for (const col of cols) {
      const labelEl = col.querySelector('label');
      if (!labelEl) continue;
      const lbl = normalizeBn(labelEl.textContent).replace(/[\*\s]+/g, ' ').trim();

      const rule = rules.find(r => r.match(lbl));
      if (!rule || !rule.candidates || rule.candidates.length === 0) continue;
      let effectiveCandidates = rule.candidates;
      if (rule.key === 'lpg_usage') {
        if (curCookingFuel && curCookingFuel.includes('এলপিজি')) {
          if (col.dataset.fcS7UserEdited === 'true') continue;
          const curLpg = normalizeBn(col.querySelector('.v-select__selection')?.textContent || '');
          if (curLpg && !/^[০0]\s*কেজি/i.test(curLpg)) continue;
          effectiveCandidates = ['১২ কেজি', '12 কেজি', ...rule.candidates];
        } else if (curCookingFuel) {
          effectiveCandidates = ['০ কেজি', '0 কেজি'];
        }
      } else if (rule.key === 'diesel_usage' && curLaborSector && (curLaborSector.includes('অকৃষি') || curLaborSector === 'না' || curLaborSector.includes('প্রযোজ্য নয়'))) {
        effectiveCandidates = ['০ কেজি', '0 কেজি', 'প্রযোজ্য নয়'];
      }

      if (!col.__fcS7ListenerAttached) {
        col.__fcS7ListenerAttached = true;
        col.addEventListener('mousedown', (e) => {
          if (e.isTrusted) {
            col.dataset.fcS7DefaultApplied = 'true';
            col.dataset.fcS7UserEdited = 'true';
          }
        }, true);
        col.addEventListener('click', () => {
          setTimeout(() => {
            const bar = panel.querySelector('#fc-section7-toolbar');
            if (bar) bar.dataset.renderHash = '';
            injectSection7Toolbar(panel, trackSection5Data());
            updateSummaryBadge(true);
          }, 120);
        });
      }

      const curSelVal = normalizeBn(col.querySelector('.v-select__selection')?.textContent || '');
      const curPlainVal = !col.querySelector('.v-select') ? normalizeBn(col.querySelector('input:not([type="hidden"])')?.value || '') : '';
      const curVal = curSelVal || curPlainVal;
      const alreadyMatches = curVal && effectiveCandidates.some(c => normalizeBn(curVal) === normalizeBn(c) || normOptionText(curVal) === normOptionText(c));

      if (forceAll) {
        if (!alreadyMatches) {
          queue.push({ col, candidates: effectiveCandidates, rule });
        } else {
          col.dataset.fcS7DefaultApplied = 'true';
          if (rule.isDynamic) col.dataset.fcS7LastDynamicVal = rule.dynamicVal;
        }
        continue;
      }

      if (col.dataset.fcS7UserEdited === 'true') continue;

      if (rule.isDynamic) {
        const dynamicChanged = col.dataset.fcS7LastDynamicVal !== rule.dynamicVal;
        if ((!curVal || dynamicChanged) && !alreadyMatches) {
          queue.push({ col, candidates: effectiveCandidates, rule });
        } else if (alreadyMatches) {
          col.dataset.fcS7DefaultApplied = 'true';
          col.dataset.fcS7LastDynamicVal = rule.dynamicVal;
        }
      } else {
        const dependentMismatch = (rule.key === 'lpg_usage' || rule.key === 'diesel_usage') && curVal && !alreadyMatches;
        if ((!curVal && col.dataset.fcS7DefaultApplied !== 'true') || dependentMismatch) {
          queue.push({ col, candidates: effectiveCandidates, rule });
        } else if (curVal) {
          col.dataset.fcS7DefaultApplied = 'true';
        }
      }
    }

    if (queue.length === 0) return;

    isFillingSection7 = true;
    const runSec7 = (async () => {
      try {
        for (const item of queue) {
          await selectSingleVuetifyOption(item.col, item.candidates);
          if (item.rule.isDynamic) {
            item.col.dataset.fcS7LastDynamicVal = item.rule.dynamicVal;
          }
        }
        injectSection7Toolbar(panel, sec5Data);
        if (typeof handleSection9MoneyUsage === 'function') handleSection9MoneyUsage(false);
        updateSummaryBadge(true);
        showToast(`✅ সেকশন ৭-এর ${toBnDigits(queue.length)}টি ফিল্ড ডিফল্ট অনুযায়ী অটো-সিলেক্ট সম্পন্ন!`);
      } catch (err) {
        console.warn('[FamilyCard] Section 7 auto-fill notice:', err);
      } finally {
        lastSec7FillTs = Date.now();
        isFillingSection7 = false;
        if (activeSec7Promise === runSec7) activeSec7Promise = null;
      }
    })();
    activeSec7Promise = runSec7;
    await runSec7;
  }

  // --- SECTION 9: MONEY USAGE & 2500 TK DEMAND DISTRIBUTION (অর্থ ব্যবহার - Tab 10) ---
  // Rules:
  // 1. Total allowance ceiling: 2500 Tk strictly.
  // 2. Default benchmark model (User-specified):
  //    - খাদ্য ও পরিবারের ভরণপোষণ: 500
  //    - চিকিৎসা (নিজের বা পরিবারের সদস্যদের): 500
  //    - সন্তানের শিক্ষা: 300
  //    - বাসস্থান নির্মান/মেরামত: 0
  //    - পোশাক/বস্ত্র/কাপড় ক্রয়: 200
  //    - আয়বর্ধক কর্মসূচি (ক্ষুদ্র ব্যবসা+ হাঁস-মুরগি/গবাদি পশু পালন + সবজি বাগান + কৃষি উপকরণ ক্রয় ইত্যাদি): 1000
  //    - সঞ্চয়: 0
  //    - ঋণ পরিশোধ: 0
  //    - অন্যান্য (উল্লেখ করুন): 0
  // 3. AI Dynamic Demand Analysis: Automatically reads previous family signals (members count, children count, agriculture labor, elderly/disabled) and adjusts distribution smartly while maintaining sum = 2500.
  // 4. Live interactive toolbar with presets, real-time balance counter, and localStorage custom memory.
  // 5. User manual entries protected; syncs to Firebase Firestore.

  let isFillingSection9 = false;
  let lastSec9FillTs = 0;
  let lastMoneySyncHash = '';

  const BENCHMARK_MONEY_DISTRIBUTION = {
    food: 500,
    health: 500,
    education: 300,
    housing: 0,
    clothing: 200,
    income: 1000,
    savings: 0,
    debt: 0,
    other: 0
  };

  function getSection9MoneyElements() {
    const panel = document.querySelector('[data-family-card-tab="10"]') ||
                  Array.from(document.querySelectorAll('.v-expansion-panel')).find(p => {
                    const h3 = p.querySelector('h3, .v-expansion-panel-header');
                    return h3 && (h3.textContent.includes('অর্থ ব্যবহার') || h3.textContent.includes('মোট পরিমাণ ২৫০০'));
                  }) ||
                  (document.querySelector('.family-card-form-step--active')?.textContent.includes('অর্থ ব্যবহার') ? document.querySelector('.v-expansion-panel--active, form') : null);
    if (!panel) return null;

    const fields = {
      food: null,
      health: null,
      education: null,
      housing: null,
      clothing: null,
      income: null,
      savings: null,
      debt: null,
      other: null
    };

    const labelNodes = Array.from(panel.querySelectorAll('.text-body-2.font-weight-medium, .font-weight-medium, label'));
    for (const textDiv of labelNodes) {
      const r = textDiv.closest('.row');
      if (!r) continue;
      const txt = normalizeBn(textDiv.textContent || '');
      const inp = r.querySelector('input[type="number"], input:not([type="hidden"])');
      if (!inp) continue;

      if (!fields.food && (txt.includes('খাদ্য') || txt.includes('ভরণপোষণ'))) fields.food = inp;
      else if (!fields.health && txt.includes('চিকিৎসা')) fields.health = inp;
      else if (!fields.education && txt.includes('শিক্ষা')) fields.education = inp;
      else if (!fields.housing && (txt.includes('বাসস্থান') || txt.includes('মেরামত'))) fields.housing = inp;
      else if (!fields.clothing && (txt.includes('পোশাক') || txt.includes('বস্ত্র') || txt.includes('কাপড়'))) fields.clothing = inp;
      else if (!fields.income && txt.includes('আয়বর্ধক')) fields.income = inp;
      else if (!fields.savings && txt.includes('সঞ্চয়')) fields.savings = inp;
      else if (!fields.debt && txt.includes('ঋণ')) fields.debt = inp;
      else if (!fields.other && txt.includes('অন্যান্য')) fields.other = inp;
    }

    const count = Object.values(fields).filter(Boolean).length;
    if (count < 5) return null;
    return { panel, fields };
  }

  function scrapeFamilyConditionsForAI() {
    let totalMembers = 7;
    let childrenCount = 0;
    let explicitChildrenCount = false;
    let hasDisabledOrElderly = false;
    let isAgriLabor = true;
    let hasRemittance = false;

    // Check Section 5 tracked data
    const sec5 = trackSection5Data();
    if (sec5 && sec5.totalCount > 0) {
      totalMembers = sec5.totalCount;
      if ((sec5.abroadMale || 0) + (sec5.abroadFemale || 0) + (sec5.abroadTrans || 0) > 0) {
        hasRemittance = true;
      }
    }

    // Check Section 7 fields
    const s7Panel = document.querySelector('[data-family-card-tab="5"]');
    if (s7Panel) {
      const s7Labels = Array.from(s7Panel.querySelectorAll('label'));
      const childLbl = s7Labels.find(l => l.textContent.includes('শিশু সংখ্যা'));
      if (childLbl) {
        const selVal = childLbl.closest('.col, [class*="col-"]')?.querySelector('.v-select__selection')?.textContent.trim();
        if (selVal) {
          const num = parseInt(normalizeDigits(selVal).replace(/[^0-9]/g, ''), 10);
          if (!isNaN(num)) {
            childrenCount = num;
            explicitChildrenCount = true;
          }
        }
      }

      const memLbl = s7Labels.find(l => l.textContent.includes('সদস্য সংখ্যা') && !l.textContent.includes('শিশু'));
      if (memLbl) {
        const col = memLbl.closest('.col, [class*="col-"]');
        const selVal = col?.querySelector('.v-select__selection')?.textContent.trim() || col?.querySelector('input:not([type="hidden"])')?.value.trim();
        if (selVal) {
          const num = parseInt(normalizeDigits(selVal).replace(/[^0-9]/g, ''), 10);
          if (!isNaN(num) && num > 0) totalMembers = num;
        }
      }

      const laborLbl = s7Labels.find(l => normalizeBn(l.textContent).includes('শ্রমিক হিসেবে নিয়োজিত'));
      if (laborLbl) {
        const selVal = normalizeBn(laborLbl.closest('.col, [class*="col-"]')?.querySelector('.v-select__selection')?.textContent || '');
        if (selVal && !selVal.includes('কৃষি')) isAgriLabor = false;
      }
    }

    // Track Section 8 (পারিবারিক তথ্য - live DOM or cached per family ID) for students, disability & elderly
    const sec8 = trackSection8Data();
    const hasSec8Data = Boolean(sec8 && (sec8.hasSec8Data || sec8.memberCount > 0));
    const studentCount = hasSec8Data ? (sec8.studentCount || 0) : 0;
    const hasStudents = hasSec8Data ? studentCount > 0 : false;
    if (hasSec8Data) {
      if ((sec8.disabledCount || 0) > 0 || (sec8.elderlyCount || 0) > 0) {
        hasDisabledOrElderly = true;
      }
      if (!explicitChildrenCount && sec8.childCount > 0) {
        childrenCount = sec8.childCount;
      }
      if ((!sec5 || !sec5.totalCount) && sec8.memberCount > 0) {
        totalMembers = sec8.memberCount;
      }
    }

    return {
      totalMembers,
      childrenCount,
      studentCount,
      hasStudents,
      hasSec8Data,
      hasDisabledOrElderly,
      isAgriLabor,
      hasRemittance
    };
  }

  function computeAIDemandDistribution(conditions = {}) {
    const totalMembers = conditions.totalMembers || 7;
    const hasStudents = conditions.hasStudents !== undefined
      ? Boolean(conditions.hasStudents)
      : ((conditions.studentCount || 0) > 0);
    const studentCount = conditions.studentCount !== undefined
      ? conditions.studentCount
      : (hasStudents ? 1 : 0);
    const hasDisabledOrElderly = !!conditions.hasDisabledOrElderly;

    // Baseline with students: খাদ্য 500, চিকিৎসা 500, শিক্ষা 300, বাসস্থান 0, পোশাক 200, আয়বর্ধক 1000 = 2500
    // Baseline without students: "সন্তানের শিক্ষা" = 0, redistributed -> খাদ্য 600 (+100), আয়বর্ধক 1200 (+200) = 2500
    let dist = {
      food: hasStudents ? 500 : 600,
      health: 500,
      education: hasStudents ? 300 : 0,
      housing: 0,
      clothing: 200,
      income: hasStudents ? 1000 : 1200,
      savings: 0,
      debt: 0,
      other: 0
    };

    if (hasStudents && studentCount >= 3) {
      dist.education = 400;
      dist.clothing = 250;
      dist.income = 850;
    }

    if (hasDisabledOrElderly) {
      dist.health += 200;
      dist.income = Math.max(400, dist.income - 200);
    }

    if (totalMembers >= 8 && dist.food < 700) {
      dist.food += 100;
      dist.income = Math.max(400, dist.income - 100);
    }

    if (conditions.isRentedHouse) {
      dist.housing = 400;
      dist.income = Math.max(400, dist.income - 400);
    }

    // Exact 2500 constraint guarantee
    const curSum = Object.values(dist).reduce((a, b) => a + b, 0);
    const diff = 2500 - curSum;
    if (diff !== 0) {
      dist.income = Math.max(0, dist.income + diff);
    }

    return dist;
  }

  function readCurrentMoneyDistribution(fields) {
    const values = {};
    for (const [key, inp] of Object.entries(fields)) {
      if (!inp) { values[key] = 0; continue; }
      const val = parseInt(normalizeDigits(inp.value || '').replace(/[^0-9]/g, ''), 10);
      values[key] = isNaN(val) ? 0 : val;
    }
    values.total = Object.values(values).reduce((a, b) => a + b, 0);
    return values;
  }

  function updateSection9HUD(fields) {
    const toolbar = document.getElementById('fc-s9-money-toolbar');
    if (!toolbar || !fields) return;

    const current = readCurrentMoneyDistribution(fields);
    const totalEl = toolbar.querySelector('#fc-money-total-val');
    const badgeEl = toolbar.querySelector('#fc-money-live-badge');
    const progressEl = toolbar.querySelector('#fc-money-progress-bar');

    if (totalEl) totalEl.textContent = toBnDigits(current.total);

    const pct = Math.min(100, Math.round((current.total / 2500) * 100));
    if (progressEl) {
      progressEl.style.width = `${pct}%`;
      progressEl.style.background = current.total === 2500 ? '#10b981' : (current.total > 2500 ? '#ef4444' : '#f59e0b');
    }

    const sec8InfoEl = toolbar.querySelector('#fc-s9-sec8-info');
    if (sec8InfoEl) {
      const cond = scrapeFamilyConditionsForAI();
      if (cond.hasStudents) {
        sec8InfoEl.textContent = `🎓 সেকশন ৮ ট্র্যাক: ${toBnDigits(cond.studentCount)} জন শিক্ষার্থী → "সন্তানের শিক্ষা": ${toBnDigits(current.education)} টাকা`;
        sec8InfoEl.style.color = '#15803d';
      } else {
        sec8InfoEl.textContent = cond.hasSec8Data
          ? `🎓 সেকশন ৮ ট্র্যাক: কোনো শিক্ষার্থী নেই → "সন্তানের শিক্ষা": ০ টাকা (খাদ্য ও আয়বর্ধকে পুনর্বণ্টিত)`
          : `🎓 সেকশন ৮ ট্র্যাক: শিক্ষার্থী শনাক্ত হয়নি → "সন্তানের শিক্ষা": ০ টাকা`;
        sec8InfoEl.style.color = '#b45309';
      }
    }

    if (badgeEl) {
      if (current.total === 2500) {
        badgeEl.textContent = '✅ ১০০% নির্ভুল বরাদ্দ (২৫০০ টাকা)';
        badgeEl.style.background = '#dcfce7';
        badgeEl.style.color = '#166534';
        badgeEl.style.border = '1px solid #86efac';
      } else if (current.total < 2500) {
        const rem = 2500 - current.total;
        badgeEl.textContent = `⏳ বাকি আছে: ${toBnDigits(rem)} টাকা`;
        badgeEl.style.background = '#fffbeb';
        badgeEl.style.color = '#92400e';
        badgeEl.style.border = '1px solid #fde68a';
      } else {
        const excess = current.total - 2500;
        badgeEl.textContent = `❌ অতিরিক্ত: ${toBnDigits(excess)} টাকা (সীমা অতিক্রম)`;
        badgeEl.style.background = '#fef2f2';
        badgeEl.style.color = '#991b1b';
        badgeEl.style.border = '1px solid #fecaca';
      }
    }
  }

  function applyMoneyDistribution(fields, dist, isUserAction = false) {
    if (!fields || !dist) return;
    for (const [key, val] of Object.entries(dist)) {
      if (key === 'total') continue;
      const inp = fields[key];
      if (inp) {
        if (!isUserAction && inp.dataset.fcMoneyUserEdited === 'true') continue;
        setReactiveValue(inp, String(val));
        inp.dataset.fcMoneyAutoFilled = 'true';
      }
    }
    updateSection9HUD(fields);
    const syncedDist = readCurrentMoneyDistribution(fields);
    syncMoneyDistributionToFirestore(syncedDist);
    if (isUserAction) {
      showToast('✅ অর্থ বরাদ্দ ২৫০০ টাকা সফলভাবে পূরণ করা হয়েছে!');
    }
  }

  async function syncMoneyDistributionToFirestore(dist) {
    try {
      const cleanId = getSafeFamilyDocId(lastExtractedData);
      if (!cleanId) return;

      const fields = {
        money_food: { integerValue: String(dist.food || 0) },
        money_health: { integerValue: String(dist.health || 0) },
        money_education: { integerValue: String(dist.education || 0) },
        money_housing: { integerValue: String(dist.housing || 0) },
        money_clothing: { integerValue: String(dist.clothing || 0) },
        money_income: { integerValue: String(dist.income || 0) },
        money_savings: { integerValue: String(dist.savings || 0) },
        money_debt: { integerValue: String(dist.debt || 0) },
        money_other: { integerValue: String(dist.other || 0) },
        money_total: { integerValue: String(dist.total ?? 0) },
        money_distribution_synced_at: { timestampValue: new Date().toISOString() }
      };

      const updateMask = [
        'updateMask.fieldPaths=money_food',
        'updateMask.fieldPaths=money_health',
        'updateMask.fieldPaths=money_education',
        'updateMask.fieldPaths=money_housing',
        'updateMask.fieldPaths=money_clothing',
        'updateMask.fieldPaths=money_income',
        'updateMask.fieldPaths=money_savings',
        'updateMask.fieldPaths=money_debt',
        'updateMask.fieldPaths=money_other',
        'updateMask.fieldPaths=money_total',
        'updateMask.fieldPaths=money_distribution_synced_at'
      ];

      const hash = JSON.stringify(dist);
      if (hash === lastMoneySyncHash) return true;
      lastMoneySyncHash = hash;

      const res = await fetchExtApi(CARDS_API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ familyId: cleanId, fields })
      });
      if (!res.ok) {
        if (lastMoneySyncHash === hash) lastMoneySyncHash = '';
        return false;
      }
      console.log('[FamilyCard] Money distribution synced to R2:', cleanId);
      return true;
    } catch (err) {
      lastMoneySyncHash = '';
      console.warn('[FamilyCard] Firestore money sync notice:', err.message);
      return false;
    }
  }

  function injectSection9Toolbar(panel, fields) {
    if (!panel || document.getElementById('fc-s9-money-toolbar')) return;

    const wrap = panel.querySelector('.v-expansion-panel-content__wrap') || panel;
    const toolbar = document.createElement('div');
    toolbar.id = 'fc-s9-money-toolbar';
    toolbar.style.cssText = `
      background: linear-gradient(135deg, #f0fdfa, #f8fafc);
      border: 1.5px solid #0d9488;
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 14px;
      font-family: -apple-system, sans-serif;
      box-shadow: 0 2px 8px rgba(13, 148, 136, 0.08);
    `;

    toolbar.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 8px;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span style="font-size: 16px;">💰</span>
          <span style="font-weight: 800; color: #0f766e; font-size: 13.5px;">অর্থ ব্যবহার ও ২৫০০ টাকা এআই চাহিদাভিত্তিক বণ্টন</span>
        </div>
        <div style="display: flex; align-items: center; gap: 8px;">
          <span id="fc-money-live-badge" style="font-size: 11.5px; font-weight: 800; padding: 3px 10px; border-radius: 6px; background: #dcfce7; color: #166534; border: 1px solid #86efac;">
            ✅ ১০০% নির্ভুল বরাদ্দ (২৫০০ টাকা)
          </span>
        </div>
      </div>

      <div style="background: rgba(255,255,255,0.7); border: 1px solid #ccfbf1; border-radius: 8px; padding: 6px 10px; margin-bottom: 10px; font-size: 11.5px; color: #334155;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
          <span>মোট বরাদ্দ: <b id="fc-money-total-val" style="color: #0f766e; font-size: 13px;">২৫০০</b> / ২৫০০ টাকা</span>
          <span style="color: #64748b; font-size: 10.5px;">(সর্বোচ্চ সীমা: ২৫০০ টাকা)</span>
        </div>
        <div id="fc-s9-sec8-info" style="font-size: 11px; font-weight: 700; color: #0f766e; margin-bottom: 4px;">🎓 সেকশন ৮ শিক্ষার্থী যাচাই হচ্ছে...</div>
        <div style="width: 100%; height: 6px; background: #e2e8f0; border-radius: 3px; overflow: hidden;">
          <div id="fc-money-progress-bar" style="width: 100%; height: 100%; background: #10b981; transition: width 0.3s ease, background 0.3s ease;"></div>
        </div>
      </div>

      <div style="display: flex; flex-wrap: wrap; gap: 6px;">
        <button type="button" id="fc-s9-btn-ai" style="background: linear-gradient(135deg, #0d9488, #0f766e); color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
          🤖 এআই চাহিদা বিশ্লেষণ (২৫০০ টাকা)
        </button>
        <button type="button" id="fc-s9-btn-benchmark" style="background: #0284c7; color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;">
          🌾 আদর্শ কৃষি মডেল (ডিফল্ট)
        </button>
        <button type="button" id="fc-s9-btn-edu" style="background: #4f46e5; color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;">
          🎓 শিক্ষা ও শিশু অগ্রাধিকার
        </button>
        <button type="button" id="fc-s9-btn-health" style="background: #e11d48; color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;">
          🏥 স্বাস্থ্য ও চিকিৎসা
        </button>
        <button type="button" id="fc-s9-btn-income" style="background: #ca8a04; color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;">
          💼 সর্বোচ্চ আয়বর্ধক (১৩০০ টাকা)
        </button>
        <button type="button" id="fc-s9-btn-balance" style="background: #475569; color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;">
          ⚖️ ২৫০০ টাকায় ব্যালেন্স করুন
        </button>
        <button type="button" id="fc-s9-btn-save-def" style="background: #166534; color: #fff; border: none; padding: 5px 10px; border-radius: 6px; font-weight: 700; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 4px;">
          💾 বর্তমান বণ্টন ডিফল্ট সেভ করুন
        </button>
      </div>
    `;

    wrap.insertBefore(toolbar, wrap.firstChild);

    // Event handlers
    toolbar.querySelector('#fc-s9-btn-ai')?.addEventListener('click', () => {
      const cond = scrapeFamilyConditionsForAI();
      const dist = computeAIDemandDistribution(cond);
      applyMoneyDistribution(fields, dist, true);
    });

    toolbar.querySelector('#fc-s9-btn-benchmark')?.addEventListener('click', () => {
      const cond = scrapeFamilyConditionsForAI();
      const base = cond.hasStudents
        ? { ...BENCHMARK_MONEY_DISTRIBUTION }
        : { ...BENCHMARK_MONEY_DISTRIBUTION, food: 600, education: 0, income: 1200 };
      applyMoneyDistribution(fields, base, true);
    });

    toolbar.querySelector('#fc-s9-btn-edu')?.addEventListener('click', () => {
      applyMoneyDistribution(fields, {
        food: 600, health: 400, education: 500, housing: 0, clothing: 300, income: 700, savings: 0, debt: 0, other: 0
      }, true);
    });

    toolbar.querySelector('#fc-s9-btn-health')?.addEventListener('click', () => {
      applyMoneyDistribution(fields, {
        food: 500, health: 800, education: 300, housing: 0, clothing: 200, income: 700, savings: 0, debt: 0, other: 0
      }, true);
    });

    toolbar.querySelector('#fc-s9-btn-income')?.addEventListener('click', () => {
      applyMoneyDistribution(fields, {
        food: 500, health: 300, education: 200, housing: 0, clothing: 200, income: 1300, savings: 0, debt: 0, other: 0
      }, true);
    });

    toolbar.querySelector('#fc-s9-btn-balance')?.addEventListener('click', () => {
      const current = readCurrentMoneyDistribution(fields);
      const diff = 2500 - current.total;
      if (diff === 0) {
        showToast('✅ মোট বরাদ্দ ইতোমধ্যেই সঠিক ২৫০০ টাকা রয়েছে!');
        return;
      }
      current.income = Math.max(0, current.income + diff);
      delete current.total;
      applyMoneyDistribution(fields, current, true);
      showToast(`⚖️ আয়বর্ধক কর্মসূচিতে সমন্বয় করে মোট ২৫০০ টাকা নিশ্চিত করা হয়েছে!`);
    });

    toolbar.querySelector('#fc-s9-btn-save-def')?.addEventListener('click', () => {
      const current = readCurrentMoneyDistribution(fields);
      if (current.total !== 2500) {
        alert(`মোট বরাদ্দ অবশ্যই ঠিক ২৫০০ টাকা হতে হবে (বর্তমান: ${current.total} টাকা)। "⚖️ ২৫০০ টাকায় ব্যালেন্স করুন" বাটনে চাপুন।`);
        return;
      }
      localStorage.setItem('fc_custom_money_dist', JSON.stringify(current));
      showToast('💾 এই ২৫০০ টাকা বণ্টনটি ভবিষ্যৎ সকল ফ্যামিলি কার্ডের জন্য ডিফল্ট সেভ করা হয়েছে!');
    });

    // Attach listeners to fields for live typing HUD update (debounced Firestore sync)
    let moneySyncTimer = null;
    for (const inp of Object.values(fields)) {
      if (!inp || inp.__fcMoneyListenerAttached) continue;
      inp.__fcMoneyListenerAttached = true;
      inp.addEventListener('input', (e) => {
        if (e.isTrusted) inp.dataset.fcMoneyUserEdited = 'true';
        updateSection9HUD(fields);
        clearTimeout(moneySyncTimer);
        moneySyncTimer = setTimeout(() => {
          const cur = readCurrentMoneyDistribution(fields);
          if (cur.total === 2500) {
            syncMoneyDistributionToFirestore(cur);
          }
        }, 700);
      });
      inp.addEventListener('change', () => {
        updateSection9HUD(fields);
      });
    }
  }

  function handleSection9MoneyUsage(forceAll = false) {
    const tab10 = document.querySelector('[data-family-card-tab="10"]');
    if (!forceAll && tab10 && !isPanelActiveVisible(tab10)) return;
    const elData = getSection9MoneyElements();
    if (!elData) return;

    const { panel, fields } = elData;
    if (!forceAll && !isPanelActiveVisible(panel)) return;
    injectSection9Toolbar(panel, fields);

    updateSection9HUD(fields);

    if (isFillingSection9) return;

    // Check if any field is empty or all zero
    const current = readCurrentMoneyDistribution(fields);
    const hasAnyInput = Object.entries(current).some(([k, v]) => k !== 'total' && v > 0);
    const isUserEdited = Object.values(fields).some(inp => inp && inp.dataset.fcMoneyUserEdited === 'true');
    const cond = scrapeFamilyConditionsForAI();
    const customDist = safeJsonParse(localStorage.getItem('fc_custom_money_dist'), null);
    const aiSig = `${cond.hasStudents}|${cond.studentCount}|${cond.hasDisabledOrElderly}|${cond.totalMembers}|${cond.hasSec8Data}`;
    const shouldRecomputeFromSec8 = Boolean(!customDist && !isUserEdited && panel.dataset.fcS9AutoSig !== aiSig);
    if (!forceAll && !shouldRecomputeFromSec8 && (Date.now() - lastSec9FillTs < 300)) return;

    if (forceAll || (!hasAnyInput && !isUserEdited) || shouldRecomputeFromSec8) {
      isFillingSection9 = true;
      try {
        const targetDist = (customDist && typeof customDist === 'object')
          ? customDist
          : computeAIDemandDistribution(cond);
        applyMoneyDistribution(fields, targetDist, forceAll);
        if (!customDist) panel.dataset.fcS9AutoSig = aiSig;
      } catch (err) {
        console.warn('[FamilyCard] Section 9 auto-fill notice:', err);
      } finally {
        lastSec9FillTs = Date.now();
        isFillingSection9 = false;
      }
    }
  }


  // --- FAMILY CARD FULL SUMMARY & PRE-SUBMIT VALIDATOR ---
  function readColVal(col) {
    if (!col) return '';
    const sel = col.querySelector('.v-select__selection');
    if (sel && sel.textContent.trim()) return sel.textContent.trim();
    const inp = Array.from(col.querySelectorAll('input, textarea')).find(isFillableTextInput);
    return inp ? String(inp.value || '').trim() : '';
  }

  function findLabelVal(scope, specOrKeys) {
    if (!scope || !specOrKeys) return '';
    const isSpec = !Array.isArray(specOrKeys) && typeof specOrKeys === 'object';
    const rawKeys = Array.isArray(specOrKeys)
      ? specOrKeys
      : (Array.isArray(specOrKeys.keys) ? specOrKeys.keys : (Array.isArray(specOrKeys.keywords) ? specOrKeys.keywords : []));
    if (!rawKeys.length) return '';
    const normKeys = rawKeys.map(k => normalizeBn(k));
    const normExcl = isSpec && Array.isArray(specOrKeys.exclude) ? specOrKeys.exclude.map(k => normalizeBn(k)) : [];
    const labels = Array.from(scope.querySelectorAll('label'));
    for (const l of labels) {
      if (l.closest('.v-radio, .v-checkbox, .v-input--selection-controls, [role="radiogroup"]')) continue;
      const t = normalizeBn(l.textContent || '');
      if (normExcl.some(ek => t.includes(ek))) continue;
      if (normKeys.some(k => t.includes(k))) {
        if (l.htmlFor) {
          const inp = document.getElementById(l.htmlFor);
          if (isFillableTextInput(inp) && String(inp.value || '').trim()) return String(inp.value || '').trim();
        }
        let cur = l.parentElement;
        for (let d = 0; cur && cur !== scope && d < 5; d++, cur = cur.parentElement) {
          const v = readColVal(cur);
          if (v) return v;
          if (cur.matches && cur.matches('.col, [class*="col-"]')) break;
        }
      }
    }
    return '';
  }

  const TAB_STEP_TITLE_MAP = {
    '0': ['যাচাইকরণ'],
    '1': ['ব্যক্তিগত তথ্য'],
    '9': ['ছবি ও সনাক্তকরণ', 'ছবি ও ডকুমেন্ট', 'ছবি'],
    '2': ['যোগাযোগের তথ্য', 'যোগাযোগ'],
    '3': ['প্রোগ্রাম অনুযায়ী তথ্য', 'ফ্যামিলি কার্ড অনুযায়ী', 'প্রোগ্রাম'],
    '4': ['ব্যাংক/এমএফএস', 'ব্যাংক'],
    '8': ['নমিনী তথ্য', 'নমিনী'],
    '5': ['যোগ্যতার অন্যান্য তথ্য', 'যোগ্যতা'],
    '6': ['পারিবারিক তথ্য', 'ফ্যামিলি সদস্য', 'পরিবার'],
    '10': ['অর্থ ব্যবহার', 'ভাতা'],
    '7': ['এন্ট্রি ব্যবহারকারীর তথ্য', 'ব্যবহারকারী'],
    '11': ['সম্মতি ও ঘোষণা', 'ঘোষণা', 'সম্মতি']
  };
  const TAB_STEP_FALLBACK_IDX = { '0': 0, '1': 1, '9': 2, '2': 3, '3': 4, '4': 5, '8': 6, '5': 7, '6': 8, '10': 9, '7': 10, '11': 11 };

  function jumpToPortalSection(tabAttr) {
    const sModal = document.getElementById('fc-summary-modal');
    if (sModal) sModal.style.display = 'none';
    const tabKey = String(tabAttr);
    const target = document.querySelector(`[data-family-card-tab="${tabKey}"]`);
    if (!target) {
      showToast(`⚠️ সেকশন (ট্যাব ${tabKey}) বর্তমান পেজে খুঁজে পাওয়া যায়নি।`);
      return;
    }
    if (target.classList.contains('v-expansion-panel') && !target.classList.contains('v-expansion-panel--active')) {
      target.querySelector('.v-expansion-panel-header, button')?.click();
    }
    if (target.style.display === 'none') {
      const steps = Array.from(document.querySelectorAll('.family-card-form-step, .v-tabs .v-tab'));
      const keywords = (TAB_STEP_TITLE_MAP[tabKey] || []).map(normalizeBn);
      const matched = steps.find(el => el.dataset?.familyCardTab === tabKey)
        || steps.find(el => {
          const txt = normalizeBn(el.textContent || '');
          return keywords.some(k => txt.includes(k));
        })
        || steps[TAB_STEP_FALLBACK_IDX[tabKey] ?? parseInt(tabKey, 10)];
      if (matched) matched.click();
    }
    setTimeout(() => {
      const updated = document.querySelector(`[data-family-card-tab="${tabKey}"]`) || target;
      updated.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 220);
  }

  function scrapeMemberCardSummary(card, idx) {
    const isSelf = card.classList.contains('fm-member-card--self') || (card.textContent.includes('সদস্য - ১') && card.textContent.includes('নিজ'));
    const title = card.querySelector('.fm-member-title')?.textContent.trim() || `সদস্য - ${toBnDigits(idx + 1)}`;
    const nameBn = findLabelVal(card, ['নাম (বাংলা)', 'নাম']) || (isSelf ? (lastExtractedData?.name_bn || '') : '');
    const nidRaw = findLabelVal(card, ['জাতীয় পরিচিতি', 'NID নম্বর', 'NID']);
    const brcRaw = findLabelVal(card, ['জন্ম নিবন্ধন']);
    const dob = standardizeDate(findLabelVal(card, ['জন্ম তারিখ']) || (isSelf ? (lastExtractedData?.dob || '') : ''));
    const rel = isSelf ? 'নিজ' : (findLabelVal(card, ['সম্পর্ক']) || '');
    const gender = findLabelVal(card, ['লিঙ্গ']) || (isSelf ? (lastExtractedData?.gender || '') : '');

    const cleanNid = normalizeDigits(nidRaw).replace(/[^0-9]/g, '');
    const cleanBrc = normalizeDigits(brcRaw).replace(/[^0-9]/g, '');
    const selfFallbackDoc = isSelf
      ? normalizeDigits(lastExtractedData?.nid_number || lastExtractedData?.birth_reg_no || lastExtractedData?.doc_number || '').replace(/[^0-9]/g, '')
      : '';
    const docNum = cleanNid || cleanBrc || selfFallbackDoc || '';
    const docType = cleanBrc && !cleanNid ? 'birth_certificate' : (cleanNid ? 'nid' : (docNum.length === 17 ? 'birth_certificate' : 'unknown'));

    let age = null;
    const ym = normalizeDigits(dob).match(/\b(19\d{2}|20\d{2})\b/);
    if (ym) age = new Date().getFullYear() - parseInt(ym[1], 10);

    const issues = [];
    if (!nameBn && !isSelf) issues.push('নাম ফাঁকা');
    if (docNum) {
      if (docType === 'birth_certificate' && docNum.length !== 17) {
        issues.push(`BRC ${toBnDigits(docNum.length)} সংখ্যা (১৭ প্রয়োজন)`);
      } else if (docType === 'nid' && docNum.length !== 10 && docNum.length !== 17) {
        issues.push(`NID ${toBnDigits(docNum.length)} সংখ্যা (১০/১৭ প্রয়োজন)`);
      }
    } else if (!isSelf) {
      issues.push('NID/BRC নম্বর নেই');
    }

    return { index: idx + 1, isSelf, title, nameBn, docNum, docType, dob, age, rel, gender, issues };
  }

  function collectFullFamilyCardSummary() {
    const familyId = scrapeFamilyId() || lastExtractedData?.family_id || '';
    const tab0 = document.querySelector('[data-family-card-tab="0"]');
    const tab1 = document.querySelector('[data-family-card-tab="1"]');
    const tab2 = document.querySelector('[data-family-card-tab="2"]');
    const tab9 = document.querySelector('[data-family-card-tab="9"]');

    const entries0 = tab0 ? collectTabFieldEntries(tab0) : [];
    const entries1 = tab1 ? collectTabFieldEntries(tab1) : [];
    const entries2 = tab2 ? collectTabFieldEntries(tab2) : [];
    const matchedLast = (lastExtractedData && (!familyId || !lastExtractedData.family_id || lastExtractedData.family_id === familyId))
      ? lastExtractedData
      : getCachedFamilyScan(familyId, false);

    const applicant = {
      nameBn: findEntryByKeywords(entries0, FC_FIELD_SPECS.nameBn)?.value || findEntryByKeywords(entries1, FC_FIELD_SPECS.nameBn)?.value || matchedLast?.name_bn || '',
      nameEn: findEntryByKeywords(entries0, FC_FIELD_SPECS.nameEn)?.value || findEntryByKeywords(entries1, FC_FIELD_SPECS.nameEn)?.value || matchedLast?.name_en || '',
      nid: normalizeDigits(
        findEntryByKeywords(entries0, FC_FIELD_SPECS.docBrc)?.value ||
        findEntryByKeywords(entries0, FC_FIELD_SPECS.docNid)?.value ||
        findEntryByKeywords(entries1, FC_FIELD_SPECS.docBrc)?.value ||
        findEntryByKeywords(entries1, FC_FIELD_SPECS.docNid)?.value ||
        matchedLast?.nid_number || matchedLast?.birth_reg_no || matchedLast?.brc_number || matchedLast?.doc_number || ''
      ).replace(/[^0-9]/g, ''),
      dob: standardizeDate(findEntryByKeywords(entries0, FC_FIELD_SPECS.dob)?.value || findEntryByKeywords(entries1, FC_FIELD_SPECS.dob)?.value || matchedLast?.dob || ''),
      fatherBn: findEntryByKeywords(entries1, FC_FIELD_SPECS.fatherBn)?.value || matchedLast?.father_name_bn || '',
      motherBn: findEntryByKeywords(entries1, FC_FIELD_SPECS.motherBn)?.value || matchedLast?.mother_name_bn || '',
      mobile: normalizeMobileNumber(findEntryByKeywords(entries1, FC_FIELD_SPECS.mobile)?.value || findEntryByKeywords(entries0, FC_FIELD_SPECS.mobile)?.value || matchedLast?.mobile_number || '')
    };

    const s3Media = inspectSection3Media(tab9);

    const s4Addr = inspectSection4Address(tab2);
    const addrCfg = getSavedAddressConfig();
    const villageVal = s4Addr.village || addrCfg.village;
    const postcodeVal = s4Addr.postcode || addrCfg.postcode;

    const s5Inspect = inspectSection5Details();
    const sec5 = s5Inspect.data || trackSection5Data();
    const sec6Members = scanFamilyMembers();
    const crossMatch = computeCrossMatch(sec5, sec6Members);

    const rawCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
    const members = rawCards.map((c, i) => scrapeMemberCardSummary(c, i));

    const seenIds = [];
    const duplicateIds = [];
    members.forEach(m => {
      const mNameBn = String(m.nameBn || '').trim();
      const dupHit = seenIds.find((s) => {
        if (m.docNum && s.docNum && typeof docVariantsOverlap === 'function' && docVariantsOverlap(m.docNum, m.dob, s.docNum, s.dob)) return true;
        if (m.docNum && s.docNum && m.docNum === s.docNum) return true;
        if (mNameBn && s.nameBn && m.dob && s.dob && m.dob === s.dob && typeof isSamePersonName === 'function' && isSamePersonName(mNameBn, s.nameBn)) return true;
        return false;
      });
      if (dupHit) {
        duplicateIds.push({ id: m.docNum || `${mNameBn} (${m.dob})`, first: dupHit.title, second: m.title });
        m.issues.push('ডুপ্লিকেট সদস্য!');
      } else if (m.docNum || (mNameBn && m.dob)) {
        seenIds.push({ docNum: m.docNum || '', dob: m.dob || '', nameBn: mNameBn, title: m.title });
      }
    });

    const s6Inspect = inspectSection6Bank();
    const bankBranch = s6Inspect.hasDom ? s6Inspect.branchText : getDefaultBankBranch();
    const bankOwner = s6Inspect.hasDom ? s6Inspect.ownership : (localStorage.getItem('fc_default_account_ownership') || '');

    const s7Inspect = inspectSection7Eligibility();
    const s7Panel = s7Inspect.panel;
    const s7Filled = s7Inspect.filledCount;

    const s9Elems = getSection9MoneyElements();
    const s9Dist = s9Elems ? readCurrentMoneyDistribution(s9Elems.fields) : null;
    const s9Total = s9Dist ? s9Dist.total : 0;

    const blockers = [];
    const sections = [];

    const appOk = Boolean(applicant.nameBn && (applicant.nid.length === 10 || applicant.nid.length === 17) && applicant.fatherBn && applicant.motherBn);
    if (!applicant.nid || (applicant.nid.length !== 10 && applicant.nid.length !== 17)) blockers.push({ tab: '0', text: 'আবেদনকারীর সঠিক ১০/১৭ সংখ্যার NID দিন' });
    if (!applicant.fatherBn || !applicant.motherBn) blockers.push({ tab: '1', text: 'সেকশন ১-২: পিতা ও মাতার বাংলা নাম পূরণ করুন' });
    sections.push({
      tab: '1',
      title: '১-২. আবেদনকারীর পরিচিতি',
      status: appOk ? 'ok' : 'warn',
      detail: applicant.nameBn ? `${applicant.nameBn} • NID: ${applicant.nid || 'নেই'}` : 'এখনো NID স্ক্যান করা হয়নি'
    });

    sections.push({
      tab: '9',
      title: '৩. ছবি, স্বাক্ষর ও বাড়ির ছবি',
      status: s3Media.allValid ? 'ok' : (s3Media.completedCount > 0 ? 'warn' : 'missing'),
      detail: `ছবি: ${s3Media.photo.ok ? '✅' : '⚠️'} | স্বাক্ষর: ${s3Media.signature.ok ? '✅' : '⚠️'} | বাড়ি: ${s3Media.house.ok ? '✅' : '⚠️'}`
    });
    if (!s3Media.allValid) {
      blockers.push({ tab: '9', text: `সেকশন ৩: ${s3Media.issues.join(', ')}` });
    }

    const s4Ok = s4Addr.hasDom ? s4Addr.allValid : Boolean(villageVal && /^\d{4}$/.test(postcodeVal));
    sections.push({
      tab: '2',
      title: '৪. তথ্য সংগ্রহের ঠিকানা',
      status: s4Ok ? 'ok' : (s4Addr.collectionOk ? 'warn' : 'missing'),
      detail: `গ্রাম: ${villageVal || '-'} • পোস্টকোড: ${toBnDigits(postcodeVal)}${s4Addr.hasDom && !s4Addr.permOk ? ' • স্থায়ী বাকি' : ''}`
    });
    if (s4Addr.hasDom && !s4Addr.allValid) {
      blockers.push({ tab: '2', text: `সেকশন ৪: ${s4Addr.issues.join(', ')}` });
    }

    const sec5CountOk = Boolean(sec5 && sec5.totalCount > 0);
    const sec5Ok = s5Inspect.hasDom
      ? s5Inspect.allValid
      : Boolean(sec5CountOk && (sec5.abroadMale || 0) <= (sec5.maleCount || 0) && (sec5.abroadFemale || 0) <= (sec5.femaleCount || 0) && (sec5.abroadTrans || 0) <= (sec5.transCount || 0));
    sections.push({
      tab: '3',
      title: '৫. খানার সদস্য ও অর্থনৈতিক তথ্য',
      status: sec5Ok ? 'ok' : (sec5CountOk || s5Inspect.filledCount > 0 ? 'warn' : 'missing'),
      detail: sec5CountOk
        ? `পুরুষ ${toBnDigits(sec5.maleCount)}, নারী ${toBnDigits(sec5.femaleCount)} (মোট ${toBnDigits(sec5.totalCount)} জন)${s5Inspect.hasDom ? ` • ${toBnDigits(s5Inspect.filledCount)}/${toBnDigits(s5Inspect.totalRequired)} ফিল্ড` : ''}${sec5.mfs ? ` • ${sec5.mfs}` : ''}`
        : (s5Inspect.hasDom ? `${toBnDigits(s5Inspect.filledCount)}/${toBnDigits(s5Inspect.totalRequired)} ফিল্ড পূরণকৃত` : 'সেকশন ৫ পূরণ করা হয়নি')
    });
    if (s5Inspect.hasDom && !s5Inspect.allValid) {
      blockers.push({ tab: '3', text: `সেকশন ৫: ${s5Inspect.issues.join(' • ') || 'সবগুলো তথ্য সঠিকভাবে পূরণ করুন'}` });
    } else if (!sec5CountOk) {
      blockers.push({ tab: '3', text: 'সেকশন ৫: খানার মোট সদস্য সংখ্যা পূরণ করুন' });
    }

    const sec6Ok = s6Inspect.hasDom ? s6Inspect.allValid : Boolean(bankBranch);
    sections.push({
      tab: '4',
      title: '৬. ব্যাংক / মোবাইল ব্যাংকিং',
      status: sec6Ok ? 'ok' : (s6Inspect.hasDom && !s6Inspect.branchText ? 'missing' : 'warn'),
      detail: s6Inspect.hasDom
        ? (s6Inspect.isBankAccount
            ? `মালিকানা: ${bankOwner || '-'} • শাখা: ${bankBranch || 'নির্বাচিত নয়'}${!s6Inspect.branchOk ? ` (লক্ষ্য: ${s6Inspect.target})` : ''}`
            : `${s6Inspect.elems?.accountTypeText || 'এমএফএস'} • মালিকানা: ${bankOwner || '-'}`)
        : (bankBranch ? `মালিকানা: ${bankOwner || '-'} • ডিফল্ট শাখা: ${bankBranch}` : 'ব্যাংক শাখা ও মালিকানা যাচাই করুন')
    });
    if (s6Inspect.hasDom && !s6Inspect.allValid) {
      blockers.push({ tab: '4', text: `সেকশন ৬: ${s6Inspect.issues.join(' • ')}` });
    } else if (!s6Inspect.hasDom && !bankBranch) {
      blockers.push({ tab: '4', text: 'সেকশন ৬: ব্যাংক শাখা ও মালিকানা যাচাই করুন' });
    }

    sections.push({
      tab: '5',
      title: '৭. খানার যোগ্যতা ও সুযোগ-সুবিধা',
      status: s7Inspect.hasDom ? (s7Inspect.allValid ? 'ok' : (s7Filled > 0 ? 'warn' : 'missing')) : 'warn',
      detail: s7Inspect.hasDom
        ? `${toBnDigits(s7Filled)}/${toBnDigits(s7Inspect.totalQuestions)}টি প্রশ্ন পূরণ${s7Inspect.roomsVal ? ` • রুম ${s7Inspect.roomsVal}` : ''}${s7Inspect.issues.length ? ` • ${s7Inspect.issues[0]}` : (s7Inspect.missingFields.length ? ` • বাকি ${toBnDigits(s7Inspect.missingFields.length)}টি` : ' ✅')}`
        : 'সেকশন ৭ খুললে ২৪টি প্রশ্ন অটো-ফিল হবে'
    });
    if (s7Inspect.hasDom && !s7Inspect.allValid) {
      const s7Msgs = [...s7Inspect.issues];
      if (s7Inspect.missingFields.length > 0) {
        s7Msgs.push(`বাকি (${toBnDigits(s7Inspect.missingFields.length)}টি): ${s7Inspect.missingFields.slice(0, 3).join(', ')}${s7Inspect.missingFields.length > 3 ? '…' : ''}`);
      }
      blockers.push({ tab: '5', text: `সেকশন ৭: ${s7Msgs.join(' • ')}` });
    }

    const sec8Tracked = trackSection8Data();
    const memberIssues = members.filter(m => m.issues.length > 0);
    const sec8Ok = crossMatch.isExactMatch && memberIssues.length === 0 && duplicateIds.length === 0;
    sections.push({
      tab: '6',
      title: '৮. পরিবারের সদস্য ও ডকুমেন্ট স্ক্যান',
      status: sec8Ok ? 'ok' : (members.length ? 'warn' : 'missing'),
      detail: `${toBnDigits(members.length)} জন সদস্য${sec8Tracked ? ` • শিক্ষার্থী ${toBnDigits(sec8Tracked.studentCount)} জন` : ''} • ${crossMatch.statusText}${duplicateIds.length ? ` • ডুপ্লিকেট আইডি (${toBnDigits(duplicateIds.length)})!` : ''}`
    });
    if (!crossMatch.isExactMatch && sec5CountOk) blockers.push({ tab: '6', text: `সেকশন ৮ ক্রস-ম্যাচ: ${crossMatch.statusText}` });
    if (duplicateIds.length) blockers.push({ tab: '6', text: `সদস্যদের মধ্যে একই NID/BRC (${duplicateIds[0].id}) একাধিকবার রয়েছে!` });
    memberIssues.forEach(m => blockers.push({ tab: '6', text: `${m.title} (${m.nameBn || 'নামহীন'}): ${m.issues.join(', ')}` }));

    const eduMismatchNoStudent = Boolean(s9Dist && sec8Tracked && sec8Tracked.hasSec8Data && !sec8Tracked.hasStudent && s9Dist.education > 0);
    const sec9Ok = s9Total === 2500 && !eduMismatchNoStudent;
    sections.push({
      tab: '10',
      title: '৯. ভাতা ব্যবহার (২৫০০ টাকা)',
      status: sec9Ok ? 'ok' : 'warn',
      detail: s9Elems
        ? `মোট বরাদ্দ: ${toBnDigits(s9Total)} / ২৫০০ টাকা • শিক্ষা: ${toBnDigits(s9Dist?.education || 0)} টাকা${eduMismatchNoStudent ? ' (শিক্ষার্থী নেই!)' : ''}`
        : 'সেকশন ৯ খুললে এআই বণ্টন হবে'
    });
    if (s9Elems && s9Total !== 2500) blockers.push({ tab: '10', text: `সেকশন ৯: মোট বরাদ্দ ${toBnDigits(s9Total)} টাকা (ঠিক ২৫০০ টাকা হতে হবে)` });
    if (s9Elems && eduMismatchNoStudent) blockers.push({ tab: '10', text: `সেকশন ৯: সেকশন ৮-এ কোনো শিক্ষার্থী নেই — "সন্তানের শিক্ষা" ০ টাকা হতে হবে` });

    const s10User = inspectSection10EntryUser();
    sections.push({
      tab: '7',
      title: '১০. এন্ট্রি ব্যবহারকারীর তথ্য',
      status: s10User.hasDom ? (s10User.allValid ? 'ok' : 'warn') : 'warn',
      detail: s10User.hasDom
        ? `${toBnDigits(s10User.filledCount)}/${toBnDigits(s10User.totalFields)}টি ফিল্ড পূরণকৃত`
        : 'ধাপ ১১ (এন্ট্রি ব্যবহারকারী) খুললে যাচাই হবে'
    });
    if (s10User.hasDom && !s10User.allValid) {
      blockers.push({ tab: '7', text: 'এন্ট্রি ব্যবহারকারীর আবশ্যিক তথ্য পূরণ করুন' });
    }

    const c11 = inspectSection11Consent();
    sections.push({
      tab: '11',
      title: '১১. সম্মতি ও চূড়ান্ত ঘোষণা',
      status: c11.agreed && !c11.submitDisabled ? 'ok' : (c11.agreed ? 'warn' : 'missing'),
      detail: c11.agreed ? (c11.submitDisabled ? '☑️ সম্মতি টিক দেওয়া আছে (অন্যান্য ধাপ যাচাই করুন)' : '✅ সম্মতি সম্পূর্ণ — সাবমিটের জন্য প্রস্তুত') : '⚠️ সম্মতি চেকবক্সে টিক দেওয়া বাকি'
    });
    if (!c11.agreed) {
      blockers.push({ tab: '11', text: 'চূড়ান্ত ধাপে সম্মতি ও ঘোষণায় (☑️) টিক দিন' });
    }

    const okCount = sections.filter(s => s.status === 'ok').length;
    const readinessPct = Math.round((okCount / sections.length) * 100);

    return {
      familyId,
      applicant,
      villageVal,
      postcodeVal,
      sec5,
      s5Inspect,
      crossMatch,
      members,
      duplicateIds,
      s6Inspect,
      bankBranch,
      bankOwner,
      s7Inspect,
      s10User,
      c11,
      s9Total,
      s9Dist,
      sections,
      blockers,
      readinessPct,
      scanHistory: window.__fcScanHistory || []
    };
  }

  const EXT_STEP_META = [
    { tabAttr: '0', shortNum: '১', shortTitle: 'যাচাইকরণ', title: '১. যাচাইকরণ (NID / BRC ও জন্ম তারিখ)' },
    { tabAttr: '1', shortNum: '২', shortTitle: 'ব্যক্তিগত', title: '২. আবেদনকারীর ব্যক্তিগত তথ্য' },
    { tabAttr: '9', shortNum: '৩', shortTitle: 'ছবি/ডকুমেন্ট', title: '৩. ছবি, স্বাক্ষর ও বাড়ির ছবি' },
    { tabAttr: '2', shortNum: '৪', shortTitle: 'যোগাযোগ', title: '৪. যোগাযোগ ও স্থায়ী ঠিকানা' },
    { tabAttr: '3', shortNum: '৫', shortTitle: 'বিস্তারিত', title: '৫. ফ্যামিলি কার্ড বিস্তারিত ও MFS' },
    { tabAttr: '4', shortNum: '৬', shortTitle: 'ব্যাংক/MFS', title: '৬. ব্যাংক ও শাখা তথ্য' },
    { tabAttr: '8', shortNum: '৭', shortTitle: 'নমিনী', title: '৭. নমিনী তথ্য' },
    { tabAttr: '5', shortNum: '৮', shortTitle: 'যোগ্যতা', title: '৮. যোগ্যতার অন্যান্য তথ্য' },
    { tabAttr: '6', shortNum: '৯', shortTitle: 'সদস্য', title: '৯. পরিবারের সদস্য তালিকা' },
    { tabAttr: '10', shortNum: '১০', shortTitle: 'অর্থ ব্যবহার', title: '১০. অর্থ ব্যবহার (২,৫০০ টাকা)' },
    { tabAttr: '7', shortNum: '১১', shortTitle: 'এন্ট্রি ইউজার', title: '১১. এন্ট্রি ব্যবহারকারীর তথ্য' },
    { tabAttr: '11', shortNum: '১২', shortTitle: 'সম্মতি', title: '১২. সম্মতি ও চূড়ান্ত ঘোষণা' }
  ];

  async function focusPortalField(tabAttr, labelHints = []) {
    if (typeof jumpToPortalSection === 'function') jumpToPortalSection(tabAttr);
    await new Promise(r => setTimeout(r, 320));
    const panel = document.querySelector(`[data-family-card-tab="${String(tabAttr)}"]`);
    if (!panel) return false;
    const hints = (Array.isArray(labelHints) ? labelHints : [labelHints])
      .map(h => normalizeBn(String(h || '').replace(/\*/g, '').trim()))
      .filter(Boolean);
    if (!hints.length) return true;
    let targetEl = null;
    const labels = Array.from(panel.querySelectorAll('label, .v-label, legend, th, .fm-field-label'));
    for (const lbl of labels) {
      const txt = normalizeBn((lbl.textContent || '').replace(/\*/g, '').trim());
      if (hints.some(h => txt === h || txt.includes(h) || h.includes(txt))) {
        targetEl = lbl.closest('.v-input, .col, [class*="col-"], .v-input--selection-controls, tr') || lbl.parentElement;
        if (targetEl) break;
      }
    }
    if (targetEl) {
      if (typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      targetEl.classList.add('fc-field-trace-pulse');
      const inp = Array.from(targetEl.querySelectorAll('input, textarea, select')).find(el => !el.disabled);
      if (inp && typeof inp.focus === 'function') {
        try { inp.focus({ preventScroll: true }); } catch (_) {}
      }
      setTimeout(() => targetEl.classList.remove('fc-field-trace-pulse'), 2800);
      return true;
    }
    return false;
  }

  function inspectSection10EntryUser() {
    const panel = document.querySelector('[data-family-card-tab="7"]');
    if (!panel) return { hasDom: false, fields: [], filledCount: 0, totalFields: 0, allValid: false };
    const fields = [];
    const seen = new Set();
    const entryBoxes = [
      ...Array.from(panel.querySelectorAll('.v-input')),
      ...Array.from(panel.querySelectorAll('.col, [class*="col-"]'))
    ];
    entryBoxes.forEach((box) => {
      const lblEl = box.querySelector('label, .v-label');
      const inp = box.querySelector('input:not([type="hidden"]), textarea, select');
      if (!lblEl || !inp) return;
      const label = normalizeBn((lblEl.textContent || '').replace(/\*/g, '').trim());
      if (!label || seen.has(label)) return;
      seen.add(label);
      const sel = box.querySelector('.v-select__selection');
      const isVSelect = Boolean(box.classList?.contains('v-select') || box.querySelector?.('.v-select'));
      const val = (sel && sel.textContent.trim()) || String(inp.value || '').trim();
      const req = Boolean(lblEl.textContent.includes('*') || inp.required || inp.getAttribute('aria-required') === 'true');
      const readonly = Boolean(inp.readOnly && !isVSelect);
      const fType = inp.type === 'checkbox' ? 'checkbox' : (isVSelect ? 'select' : (inp.tagName === 'TEXTAREA' ? 'textarea' : 'text'));
      fields.push({ label, value: val, required: req, ok: Boolean(val), readonly, type: fType });
    });
    const filledCount = fields.filter(f => f.ok).length;
    const reqMissing = fields.filter(f => f.required && !f.ok).length;
    return {
      hasDom: true,
      panel,
      fields,
      filledCount,
      totalFields: fields.length,
      allValid: fields.length > 0 ? reqMissing === 0 && filledCount > 0 : true
    };
  }

  function inspectSection11Consent() {
    const panel = document.querySelector('[data-family-card-tab="11"]');
    const submitBtn = document.querySelector('.family-card-form-footer__btn--submit');
    const submitDisabled = submitBtn ? Boolean(submitBtn.disabled || submitBtn.classList.contains('v-btn--disabled')) : true;
    if (!panel) return { hasDom: false, agreed: false, submitDisabled, hasSubmitBtn: Boolean(submitBtn) };
    const s11Toolbar = typeof panel.querySelector === 'function' ? panel.querySelector('#fc-section11-toolbar') : null;
    const cb = Array.from(panel.querySelectorAll('input[type="checkbox"]'))
      .find((el) => {
        if (el.id && /^fc-/.test(el.id)) return false;
        if (s11Toolbar && typeof s11Toolbar.contains === 'function' && s11Toolbar.contains(el)) return false;
        return true;
      }) || null;
    const agreed = cb ? Boolean(cb.checked || cb.getAttribute('aria-checked') === 'true') : false;
    return { hasDom: true, panel, checkbox: cb, agreed, submitDisabled, hasSubmitBtn: Boolean(submitBtn) };
  }

  function findExtCrossStepLinkHint(tabAttr, labelNorm) {
    if (tabAttr === '0' && (labelNorm.includes('পরিচিতি') || labelNorm.includes('নিবন্ধন') || labelNorm.includes('জন্ম তারিখ'))) return 'স্টেপ ২ ও স্টেপ ৯ (সদস্য-১ নিজ)-এর সাথে যুক্ত';
    if (tabAttr === '1' && (labelNorm.includes('নাম') || labelNorm.includes('পিতা') || labelNorm.includes('মাতা') || labelNorm.includes('স্বামী'))) return 'স্টেপ ১ OCR থেকে অটো-ফিল • স্টেপ ৭ ও ৯ নিয়ন্ত্রণ করে';
    if (tabAttr === '2' && (labelNorm.includes('গ্রাম') || labelNorm.includes('পোস্ট') || labelNorm.includes('ঠিকানা'))) return 'তথ্য সংগ্রহের ঠিকানা ➔ স্থায়ী ঠিকানায় কপি হয়';
    if (tabAttr === '3' && (labelNorm.includes('পুরুষ') || labelNorm.includes('নারী') || labelNorm.includes('মোবাইল ব্যাংকিং'))) return 'স্টেপ ৯ সদস্য ও স্টেপ ৬ MFS ক্রস-ম্যাচড';
    if (tabAttr === '4') return 'ডিফল্ট শাখা: মাছপাড়া শাখা';
    if (tabAttr === '8') return 'স্টেপ ২ ও ৯-এ থাকা পরিবারের সদস্যের সাথে সম্পর্কিত';
    if (tabAttr === '6') return 'শিক্ষার্থী/প্রতিবন্ধী স্ট্যাটাস ➔ স্টেপ ১০ (২,৫০০৳) নির্ধারণ করে';
    if (tabAttr === '10') return 'স্টেপ ৯-এ শিক্ষার্থী থাকলে "সন্তানের শিক্ষা" বরাদ্দ হয়';
    if (tabAttr === '7' || tabAttr === '11') return 'সব ধাপ সম্পন্ন হলে সাবমিট বাটন সক্রিয় হয়';
    return '';
  }

  function collectFullFieldTrace() {
    const steps = [];
    let totalFields = 0;
    let filledFields = 0;
    let missingRequired = 0;

    for (const meta of EXT_STEP_META) {
      const panel = document.querySelector(`[data-family-card-tab="${meta.tabAttr}"]`);
      const fields = [];
      const seenLabels = new Set();

      if (panel) {
        if (meta.tabAttr === '9') {
          const s3 = inspectSection3Media(panel);
          [
            { label: 'আবেদনকারীর ছবি', ok: s3.photo.ok, val: s3.photo.ok ? 'আপলোড সম্পন্ন' : 'বাকি', req: true },
            { label: 'আবেদনকারীর স্বাক্ষর', ok: s3.signature.ok, val: s3.signature.ok ? 'আপলোড সম্পন্ন' : 'বাকি', req: true },
            { label: 'বাড়ির ছবি', ok: s3.house.ok, val: s3.house.ok ? 'আপলোড সম্পন্ন' : 'ঐচ্ছিক/বাকি', req: false }
          ].forEach(item => {
            fields.push({ label: item.label, value: item.val, required: item.req, status: item.ok ? 'filled' : (item.req ? 'missing' : 'optional'), linkHint: 'ধাপ ৩ মিডিয়া ট্রেসার' });
          });
        } else {
          panel.querySelectorAll('[role="radiogroup"]').forEach((rg) => {
            const container = rg.closest('.v-input--radio-group, .col, [class*="col-"], div') || rg.parentElement;
            const lblNode = Array.from(container ? container.querySelectorAll('legend, .v-label--active, label') : []).find(n => !n.closest('.v-radio')) || container?.previousElementSibling;
            const label = normalizeBn(String((lblNode && !lblNode.closest('.v-radio') ? lblNode.textContent : '') || rg.getAttribute('aria-label') || '').replace(/\*/g, '').trim());
            if (!label || seenLabels.has(label)) return;
            seenLabels.add(label);
            const checkedRadio = Array.from(rg.querySelectorAll('input[type="radio"]')).find(r => r.checked || r.getAttribute('aria-checked') === 'true');
            const checkedLbl = checkedRadio ? (checkedRadio.closest('.v-radio')?.querySelector('label')?.textContent?.trim() || checkedRadio.value || 'নির্বাচিত') : '';
            const req = Boolean((lblNode?.textContent || '').includes('*') || rg.getAttribute('aria-required') === 'true');
            fields.push({ label, value: checkedLbl, required: req, status: checkedLbl ? 'filled' : (req ? 'missing' : 'optional'), linkHint: findExtCrossStepLinkHint(meta.tabAttr, label) });
          });

          panel.querySelectorAll('.v-input--checkbox, input[type="checkbox"]').forEach((node) => {
            if (node.id && /^fc-/.test(node.id)) return;
            if (node.closest && node.closest('[id^="fc-section"], #fc-assistant-widget')) return;
            const box = node.matches('input') ? (node.closest('.v-input--checkbox, label') || node.parentElement) : node;
            const cb = node.matches('input') ? node : box?.querySelector('input[type="checkbox"]');
            if (!cb || (cb.id && /^fc-/.test(cb.id)) || (cb.closest && cb.closest('[id^="fc-section"], #fc-assistant-widget'))) return;
            const lbl = box?.querySelector('label')?.textContent?.replace(/\*/g, '').trim() || 'সম্মতি চেকবক্স';
            const cleanLbl = normalizeBn(lbl);
            if (!cleanLbl || seenLabels.has(cleanLbl)) return;
            seenLabels.add(cleanLbl);
            const isChecked = Boolean(cb.checked || cb.getAttribute('aria-checked') === 'true');
            const req = meta.tabAttr === '11' || Boolean(lbl.includes('*'));
            fields.push({ label: cleanLbl, value: isChecked ? '☑️ টিক দেওয়া হয়েছে' : '', required: req, status: isChecked ? 'filled' : (req ? 'missing' : 'optional'), linkHint: findExtCrossStepLinkHint(meta.tabAttr, cleanLbl) });
          });

          Array.from(panel.querySelectorAll('.v-input, .fm-q-card'))
            .filter(wrap => !(wrap.closest && wrap.closest('[id^="fc-section"], #fc-assistant-widget')) && !wrap.classList?.contains('v-input--radio-group') && !wrap.classList?.contains('v-input--checkbox'))
            .forEach((wrap) => {
              const lblEl = wrap.querySelector('label, .fm-q-title');
              const inp = Array.from(wrap.querySelectorAll('input, textarea')).find(el => el.type !== 'radio' && el.type !== 'checkbox');
              if (!lblEl || !inp) return;
              const rawLbl = String(lblEl.textContent || '');
              const label = normalizeBn(rawLbl.replace(/\*/g, '').trim());
              if (!label || seenLabels.has(label)) return;
              seenLabels.add(label);
              const selText = wrap.querySelector('.v-select__selection')?.textContent?.trim() || '';
              const val = selText || String(inp.value || '').trim();
              const req = Boolean(rawLbl.includes('*') || inp.required || inp.getAttribute('aria-required') === 'true');
              fields.push({ label, value: val, required: req, status: val ? 'filled' : (req ? 'missing' : 'optional'), linkHint: findExtCrossStepLinkHint(meta.tabAttr, label) });
            });
        }
      }

      const stepFilled = fields.filter(f => f.status === 'filled').length;
      const stepMissingReq = fields.filter(f => f.status === 'missing').length;
      totalFields += fields.length;
      filledFields += stepFilled;
      missingRequired += stepMissingReq;
      steps.push({ ...meta, inDom: Boolean(panel), fields, filled: stepFilled, missingRequired: stepMissingReq });
    }

    const s5 = trackSection5Data();
    const s6 = inspectSection6Bank();
    const sec8Tracked = typeof trackSection8Data === 'function' ? trackSection8Data() : null;
    const s9Elems = getSection9MoneyElements();
    const s9Dist = s9Elems ? readCurrentMoneyDistribution(s9Elems.fields) : {};
    const c11 = inspectSection11Consent();
    const s4Addr = inspectSection4Address(document.querySelector('[data-family-card-tab="2"]'));
    const addrCfg = getSavedAddressConfig();
    const crossLinks = [
      { fromLabel: 'স্টেপ ১ (OCR NID / BRC)', toLabel: 'স্টেপ ২ (ব্যক্তিগত)', toTab: '1', jumpKey: 'নাম (বাংলা)', ok: Boolean(lastExtractedData?.name_bn), detail: lastExtractedData?.name_bn || 'ফর্ম দেখে যাচাই করুন' },
      { fromLabel: 'স্টেপ ৪ (ঠিকানা)', toLabel: 'স্থায়ী ঠিকানা', toTab: '2', jumpKey: 'পোস্ট কোড', ok: s4Addr.hasDom ? s4Addr.allValid : Boolean(addrCfg.village), detail: `গ্রাম: ${s4Addr.village || addrCfg.village} • ${toBnDigits(s4Addr.postcode || addrCfg.postcode)}` },
      { fromLabel: 'স্টেপ ৫ (সদস্য)', toLabel: 'স্টেপ ৯ (কার্ড)', toTab: '6', jumpKey: '', ok: Boolean(s5 && s5.totalCount > 0), detail: `মোট ${toBnDigits(s5?.totalCount || 0)} জন` },
      { fromLabel: 'স্টেপ ৫ (MFS)', toLabel: 'স্টেপ ৬ (ব্যাংক)', toTab: '4', jumpKey: 'ব্যাংক শাখার নাম', ok: Boolean(s6.hasDom ? s6.allValid : getDefaultBankBranch()), detail: `শাখা: ${s6.branchText || getDefaultBankBranch()}` },
      { fromLabel: `স্টেপ ৯ (শিক্ষার্থী: ${toBnDigits(sec8Tracked?.studentCount || 0)})`, toLabel: 'স্টেপ ১০ (২৫০০৳)', toTab: '10', jumpKey: 'সন্তানের শিক্ষা', ok: Number(s9Dist.total || 0) === 2500, detail: `মোট ${toBnDigits(s9Dist.total || 0)}/২৫০০৳ (শিক্ষা ${toBnDigits(s9Dist.education || 0)}৳)` },
      { fromLabel: 'স্টেপ ১১–১২ (সম্মতি)', toLabel: 'সাবমিট', toTab: '11', jumpKey: 'সম্মতি', ok: Boolean(c11.agreed && !c11.submitDisabled), detail: c11.agreed ? 'সম্মতি নির্বাচিত' : 'সম্মতি বাকি' }
    ];
    const pct = totalFields > 0 ? Math.round((filledFields / totalFields) * 100) : 0;
    return { steps, totalFields, filledFields, missingRequired, pct, crossLinks };
  }

  // --- STEP 7 NOMINEE (tab="8"), STEP 11 ENTRY USER (tab="7"), LIVE OPTION CATALOG & CROSS-STEP SYNC (Bookmarklet Parity) ---
  let isFillingExtNominee = false;
  async function handleSectionNominee(opts = {}) {
    const force = Boolean(opts && opts.force);
    const tab8 = document.querySelector('[data-family-card-tab="8"]');
    if (!tab8 || (!force && !isPanelActiveVisible(tab8))) return null;
    if (isFillingExtNominee || (!force && tab8.dataset.fcNomAutoApplied === 'true')) return null;
    isFillingExtNominee = true;
    try {
      const preMembers = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
      const cardNodes = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
      const domMembers = cardNodes.map((card) => {
        const isSelf = card.classList.contains('fm-member-card--self') || (normalizeBn(card.textContent).includes('সদস্য - ১') && normalizeBn(card.textContent).includes('নিজ'));
        const ents = collectTabFieldEntries(card);
        return {
          nameBn: findEntryByKeywords(ents, FC_FIELD_SPECS.nameBn)?.value || '',
          nameEn: findEntryByKeywords(ents, FC_FIELD_SPECS.nameEn)?.value || '',
          relation: isSelf ? 'নিজে' : (findEntryByKeywords(ents, ['সম্পর্ক'])?.value || ''),
          docType: findEntryByKeywords(ents, FC_FIELD_SPECS.docBrc)?.value ? 'birth_certificate' : 'nid',
          docNum: normalizeDigits(findEntryByKeywords(ents, FC_FIELD_SPECS.docBrc)?.value || findEntryByKeywords(ents, FC_FIELD_SPECS.docNid)?.value || '').replace(/[^0-9]/g, ''),
          dob: findEntryByKeywords(ents, FC_FIELD_SPECS.dob)?.value || ''
        };
      });
      const merged = [...domMembers, ...preMembers];
      const tab1 = document.querySelector('[data-family-card-tab="1"]');
      const s2 = tab1 && typeof readStep2FieldState === 'function' ? readStep2FieldState(tab1) : {};
      const dag = typeof window !== 'undefined' ? window.FC_HOUSEHOLD_DAG : null;
      const nom = dag && typeof dag.selectBestNominee === 'function'
        ? dag.selectBestNominee({
            step1: { docNumber: getPrimaryApplicantNid(), gender: s2?.gender || lastExtractedData?.gender || 'নারী' },
            step2: { nameBn: s2?.nameBn || '', spouseBn: s2?.spouseBn || '', spouseEn: s2?.spouseEn || '', maritalStatus: s2?.marital || '', mobile: s2?.mobile || '' },
            members: merged
          })
        : null;
      if (!nom || (!nom.nameBn && !nom.docNumber && !nom.mobile)) return null;
      const entries = collectTabFieldEntries(tab8);
      const valOpts = force ? { ignoreUserGuard: true, respectNonEmpty: false, noFocus: true } : { respectNonEmpty: true, noFocus: true };
      let filled = 0;
      const setField = (kws, val) => {
        if (!val) return;
        const inp = findEntryByKeywords(entries, kws)?.input;
        if (inp && setReactiveValue(inp, val, valOpts)) filled++;
      };
      setField(FC_FIELD_SPECS.nameBn, nom.nameBn);
      setField(FC_FIELD_SPECS.nameEn, nom.nameEn);
      setField(['মোবাইল', 'mobile'], nom.mobile);
      if (nom.docNumber) {
        const idInp = entries.find((e) => e.input && !/মোবাইল|ফোন|mobile|অ্যাকাউন্ট/.test(e.labelText) && /এনআইডি|পরিচিতি|নিবন্ধন|নম্বর|nid|brc/i.test(e.labelText))?.input;
        if (idInp && setReactiveValue(idInp, nom.docNumber, valOpts)) filled++;
      }
      if (nom.dob) setField(FC_FIELD_SPECS.dob, standardizeDate(nom.dob));
      if (nom.relation && await selectDropdownByLabel(['সম্পর্ক'], nom.relation, tab8, { respectNonEmpty: !force })) filled++;
      if (filled > 0) tab8.dataset.fcNomAutoApplied = 'true';
      return nom;
    } finally {
      isFillingExtNominee = false;
    }
  }

  let isFillingExtEntryUser = false;
  async function handleSection10EntryUser(forceAll = false) {
    const tab7 = document.querySelector('[data-family-card-tab="7"]');
    if (!tab7 || (!forceAll && !isPanelActiveVisible(tab7))) return null;
    if (isFillingExtEntryUser) return null;
    isFillingExtEntryUser = true;
    try {
      const entries = collectTabFieldEntries(tab7);
      const savedName = localStorage.getItem('fc_enumerator_name') || myDeviceName || '';
      const savedDesig = localStorage.getItem('fc_enumerator_desig') || 'ইনুমারেটর';
      const savedMobile = localStorage.getItem('fc_enumerator_mobile') || '';
      const valOpts = { ignoreUserGuard: forceAll, respectNonEmpty: !forceAll, noFocus: true };
      for (const e of entries) {
        const l = e.labelText || '';
        if (e.vSelect && /পদবি|পদবী|designation/i.test(l) && savedDesig) {
          await selectSingleVuetifyOption(e.col || e.vSelect, [savedDesig], { respectNonEmpty: !forceAll });
        } else if (e.input && !e.input.disabled && !e.input.readOnly) {
          if (/নাম|name/i.test(l) && savedName) setReactiveValue(e.input, savedName, valOpts);
          else if (/মোবাইল|ফোন|mobile/i.test(l) && savedMobile) setReactiveValue(e.input, savedMobile, valOpts);
          else if (/পদবি|পদবী|designation/i.test(l) && savedDesig) setReactiveValue(e.input, savedDesig, valOpts);
        }
      }
      return entries.length;
    } finally {
      isFillingExtEntryUser = false;
    }
  }

  function captureExtPortalOptionCatalog(scopeEl, tabTag) {
    if (!scopeEl || typeof window === 'undefined') return;
    const reqId = `fccat_${Date.now()}_${++_fcBridgeSeq}`;
    try {
      scopeEl.setAttribute('data-fc-vue-req', reqId);
      scopeEl.removeAttribute('data-fc-vue-res');
      window.dispatchEvent(new CustomEvent('fc-ext-vue-catalog', { detail: JSON.stringify({ reqId }) }));
      const raw = scopeEl.getAttribute('data-fc-vue-res');
      scopeEl.removeAttribute('data-fc-vue-req');
      scopeEl.removeAttribute('data-fc-vue-res');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed?.ok && Array.isArray(parsed.entries) && parsed.entries.length) {
        const catalog = safeJsonParse(localStorage.getItem('fc_portal_option_catalog_v1'), {});
        let changed = false;
        for (const ent of parsed.entries) {
          const key = `${tabTag}:${ent.label.slice(0, 64)}`;
          const sig = ent.options.join('|');
          if (!catalog[key] || catalog[key].sig !== sig) {
            catalog[key] = { tab: tabTag, label: ent.label, options: ent.options, sig, updatedAt: Date.now() };
            changed = true;
          }
        }
        if (changed) safeSetLocalStorage('fc_portal_option_catalog_v1', JSON.stringify(catalog));
      }
    } catch (_) {}
  }

  function syncCrossStepDependencies(sourceStep = 'all') {
    try {
      const tab1 = document.querySelector('[data-family-card-tab="1"]');
      const s2 = tab1 && typeof readStep2FieldState === 'function' ? readStep2FieldState(tab1) : null;
      if ((sourceStep === 'all' || sourceStep === 'step2') && s2?.mobile) {
        const s6Elems = typeof getSection6BankElements === 'function' ? getSection6BankElements() : null;
        if (s6Elems && /এমএফএস|mfs/i.test(s6Elems.accountTypeText || '') && s6Elems.accountNumberInput && !s6Elems.accountNumberInput.value.trim()) {
          setReactiveValue(s6Elems.accountNumberInput, s2.mobile, { noFocus: true });
        }
      }
      const tab5 = document.querySelector('[data-family-card-tab="5"]');
      if (tab5 && isPanelActiveVisible(tab5) && typeof handleSection7Eligibility === 'function') handleSection7Eligibility(false);
      const tab10 = document.querySelector('[data-family-card-tab="10"]');
      if (tab10 && isPanelActiveVisible(tab10) && typeof handleSection9MoneyUsage === 'function') handleSection9MoneyUsage(false);
    } catch (_) {}
  }

  function handleSection11Consent() {
    const tab11 = document.querySelector('[data-family-card-tab="11"]');
    if (!tab11 || !isPanelActiveVisible(tab11)) return;
    const c11 = inspectSection11Consent();
    const s10 = inspectSection10EntryUser();
    let bar = document.getElementById('fc-section11-toolbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-section11-toolbar';
      tab11.insertBefore(bar, tab11.firstChild);
    }
    const trace = collectFullFieldTrace();
    let pmtGateHtml = '';
    let pmtGateSig = 'ok';
    try {
      const dag = typeof window !== 'undefined' ? window.FC_HOUSEHOLD_DAG : null;
      if (dag && typeof dag.validateHouseholdGate === 'function') {
        const s5Live = typeof trackSection5Data === 'function' ? trackSection5Data() : {};
        const preLive = typeof getPreloadedFamilyMembers === 'function' ? getPreloadedFamilyMembers() : [];
        const s2Live = typeof readStep2FieldState === 'function' ? readStep2FieldState(document.querySelector('[data-family-card-tab="1"]')) : {};
        const gateRes = dag.validateHouseholdGate({
          step1: { docNumber: getPrimaryApplicantNid(), gender: s2Live?.gender || lastExtractedData?.gender || '' },
          step2: { nameBn: s2Live?.nameBn || '', maritalStatus: s2Live?.marital || '', religion: s2Live?.religion || '', mobile: s2Live?.mobile || '' },
          step5: s5Live || {},
          members: preLive
        });
        pmtGateSig = `${gateRes.disqualifiers.length}|${gateRes.blockers.length}|${gateRes.pmtWarnings.length}`;
        if (gateRes.disqualifiers.length || gateRes.pmtWarnings.length) {
          const dqHtml = gateRes.disqualifiers.map((d) => `<div style="color:#991b1b; font-weight:700;">🚨 ${escapeHtml(d.text)}</div>`).join('');
          const wHtml = gateRes.pmtWarnings.slice(0, 3).map((w) => `<div style="color:#854d0e;">⚠️ ${escapeHtml(w.text)}</div>`).join('');
          pmtGateHtml = `<div style="background:#fffbeb; border:1px solid #f59e0b; border-radius:7px; padding:6px 8px; margin-bottom:7px; font-size:10.5px;">${dqHtml}${wHtml}</div>`;
        }
      }
    } catch (_) {}
    const sig = `${c11.agreed}|${c11.submitDisabled}|${s10.filledCount}|${trace.missingRequired}|${pmtGateSig}`;
    if (bar.dataset.lastSig === sig) return;
    bar.dataset.lastSig = sig;
    bar.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
        <b style="color:#4c1d95;">✅ ধাপ ১১–১২: এন্ট্রি ও চূড়ান্ত সম্মতি যাচাই</b>
        <span class="fc-s2-pill ${c11.agreed && trace.missingRequired === 0 ? 'ok' : ''}">
          ${c11.agreed ? '☑️ সম্মতি নির্বাচিত' : '⚠️ সম্মতি বাকি'} • ${toBnDigits(trace.pct)}% প্রস্তুত
        </span>
      </div>
      ${pmtGateHtml}
      <div style="font-size:11px; color:#334155; margin-bottom:7px;">
        এন্ট্রি ব্যবহারকারী: <b>${s10.hasDom ? `${toBnDigits(s10.filledCount)}/${toBnDigits(s10.totalFields)} ফিল্ড` : 'দেখুন'}</b> •
        সাবমিট বাটন: <b>${c11.submitDisabled ? '🔒 নিষ্ক্রিয়' : '🟢 সক্রিয়'}</b>
        ${trace.missingRequired > 0 ? ` • <span style="color:#b91c1c;">বাকি জরুরি ফিল্ড: ${toBnDigits(trace.missingRequired)}টি</span>` : ''}
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" id="fc-s11-open-trace" class="fc-s2-btn primary">🗺️ পূর্ণাঙ্গ ট্রেস</button>
        <button type="button" id="fc-s11-open-sum" class="fc-s2-btn accent">📊 সারসংক্ষেপ</button>
        ${!c11.agreed && c11.checkbox ? `<button type="button" id="fc-s11-agree-btn" class="fc-s2-btn" style="background:#7c3aed; color:#fff; border-color:#7c3aed;">☑️ সম্মতি টিক দিন</button>` : ''}
      </div>
    `;
    const btnTrace = bar.querySelector('#fc-s11-open-trace');
    if (btnTrace) btnTrace.onclick = () => openTraceExplorerModal();
    const btnSum = bar.querySelector('#fc-s11-open-sum');
    if (btnSum) btnSum.onclick = () => openSummaryModal();
    const btnAgree = bar.querySelector('#fc-s11-agree-btn');
    if (btnAgree && c11.checkbox) {
      btnAgree.onclick = () => {
        c11.checkbox.click();
        c11.checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        handleSection11Consent();
        updateSummaryBadge(true);
      };
    }
  }

  function renderExtLogList() {
    const elLogList = document.getElementById('fc-ext-log-list');
    if (!elLogList) return;
    const logs = getLocalErrorLogs();
    if (!logs.length) {
      elLogList.innerHTML = `<div style="font-size:11px; color:#64748b; text-align:center; padding:8px; background:#f8fafc; border-radius:7px; border:1px dashed #cbd5e1;">✅ কোনো এরর বা ওয়ার্নিং লগ নেই</div>`;
      return;
    }
    elLogList.innerHTML = logs.slice(0, 15).map((l) => {
      const cls = l.level === 'warn' ? 'warn' : (l.level === 'info' ? 'info' : '');
      const tStr = l.createdAt ? new Date(l.createdAt).toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
      const syncTag = l.synced ? '☁️ R2' : '💾 Local';
      return `
        <div class="fc-log-row ${cls}">
          <div style="display:flex; justify-content:space-between; gap:6px; font-weight:800; margin-bottom:2px;">
            <span>[${escapeHtml(l.stage || 'log')}] ${escapeHtml(l.model || '')}</span>
            <span style="font-weight:600; opacity:0.85;">${escapeHtml(syncTag)} • ${escapeHtml(tStr)}</span>
          </div>
          <div>${escapeHtml(l.message || '')}</div>
        </div>
      `;
    }).join('');
  }

  let _extTraceTabFilter = 'all';
  let _extTraceModeFilter = 'all';

  function renderExtTraceExplorerBody() {
    const body = document.getElementById('fc-trace-body');
    if (!body) return;
    const trace = collectFullFieldTrace();
    const targetSteps = _extTraceTabFilter === 'all' ? trace.steps : trace.steps.filter(st => st.tabAttr === _extTraceTabFilter);

    let html = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
        <span style="font-size:11.5px; color:#0f172a;">মোট <b>${toBnDigits(trace.totalFields)}</b> ফিল্ড • পূরণকৃত <b>${toBnDigits(trace.filledFields)}</b> ✅ • বাকি <b>${toBnDigits(trace.missingRequired)}</b> ⚠️ (${toBnDigits(trace.pct)}%)</span>
        <button type="button" id="fc-ext-trace-refresh" class="fc-trace-jump-btn">🔄 রিট্রেস</button>
      </div>
      <div class="fc-trace-steps-bar">
        <button type="button" class="fc-trace-step-pill ${_extTraceTabFilter === 'all' ? 'active' : ''}" data-ext-step="all">সব (${toBnDigits(trace.steps.length)})</button>
        ${trace.steps.map(st => {
          const cls = st.missingRequired === 0 && st.filled > 0 ? 'ok' : (st.missingRequired > 0 ? 'warn' : '');
          const act = _extTraceTabFilter === st.tabAttr ? 'active' : '';
          return `<button type="button" class="fc-trace-step-pill ${cls} ${act}" data-ext-step="${escapeHtml(st.tabAttr)}">${escapeHtml(st.shortNum)}. ${escapeHtml(st.shortTitle)} (${toBnDigits(st.filled)}/${toBnDigits(st.fields.length)})</button>`;
        }).join('')}
      </div>
      <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:6px;">
        <button type="button" class="fc-trace-filter-btn ${_extTraceModeFilter === 'all' ? 'active' : ''}" data-ext-mode="all">সব ফিল্ড</button>
        <button type="button" class="fc-trace-filter-btn ${_extTraceModeFilter === 'missing' ? 'active' : ''}" data-ext-mode="missing">⚠️ বাকি/জরুরি</button>
        <button type="button" class="fc-trace-filter-btn ${_extTraceModeFilter === 'links' ? 'active' : ''}" data-ext-mode="links">🔗 ক্রস-স্টেপ লিঙ্ক</button>
        <button type="button" class="fc-trace-filter-btn ${_extTraceModeFilter === 'logs' ? 'active' : ''}" data-ext-mode="logs">🐞 ক্লাউড লগ</button>
      </div>
    `;

    if (_extTraceModeFilter === 'logs') {
      html += `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <b style="font-size:11.5px;">🐞 সিস্টেম ও AI এরর লগ (Cloudflare R2 সিঙ্কড)</b>
          <div style="display:flex; gap:4px;">
            <button type="button" id="fc-ext-log-test" class="fc-trace-jump-btn">🧪 টেস্ট</button>
            <button type="button" id="fc-ext-log-clear" class="fc-trace-jump-btn" style="color:#991b1b; border-color:#fecaca; background:#fef2f2;">🗑️ মুছুন</button>
          </div>
        </div>
        <div id="fc-ext-log-list" style="display:flex; flex-direction:column; gap:5px; max-height:310px; overflow-y:auto;"></div>
      `;
    } else if (_extTraceModeFilter === 'links') {
      html += `<div style="max-height:330px; overflow-y:auto;">` + trace.crossLinks.map(lk => `
        <div class="fc-link-chip">
          <div>
            <b>${escapeHtml(lk.fromLabel)} ➜ ${escapeHtml(lk.toLabel)}</b>
            <div style="font-size:10px; color:#334155;">${escapeHtml(lk.detail)}</div>
          </div>
          <button type="button" class="fc-trace-jump-btn" data-ext-focus-tab="${escapeHtml(lk.toTab)}" data-ext-focus-key="${escapeHtml(lk.jumpKey || '')}">${lk.ok ? '✅' : '⚠️'} যান</button>
        </div>
      `).join('') + `</div>`;
    } else {
      html += `<div style="max-height:330px; overflow-y:auto;">`;
      for (const st of targetSteps) {
        const rows = st.fields.filter(f => _extTraceModeFilter === 'all' || f.status === 'missing');
        if (!rows.length && _extTraceModeFilter === 'missing') continue;
        html += `<div style="font-size:11px; font-weight:800; color:#1e3a8a; margin:6px 0 4px; display:flex; justify-content:space-between; align-items:center;">
          <span>${escapeHtml(st.title)} ${st.inDom ? '' : '<small style="color:#64748b;">(DOM লোড হয়নি)</small>'}</span>
          <button type="button" class="fc-trace-jump-btn" data-ext-focus-tab="${escapeHtml(st.tabAttr)}">🔍 খুলুন</button>
        </div>`;
        html += rows.map(f => `
          <div class="fc-trace-row ${f.status === 'missing' ? 'missing' : ''}">
            <div style="min-width:0;">
              <div style="font-weight:700; color:#0f172a;">${f.status === 'filled' ? '✅' : (f.status === 'missing' ? '⚠️' : '➖')} ${escapeHtml(f.label)}${f.required ? '<span style="color:#dc2626;">*</span>' : ''}</div>
              <div style="font-size:10.5px; color:${f.value ? '#065f46' : '#92400e'}; word-break:break-word;">${escapeHtml(f.value || (f.required ? 'ফাঁকা — পূরণ করুন' : 'ঐচ্ছিক/ফাঁকা'))}</div>
              ${f.linkHint ? `<div style="font-size:9.5px; color:#0369a1;">🔗 ${escapeHtml(f.linkHint)}</div>` : ''}
            </div>
            <button type="button" class="fc-trace-jump-btn" data-ext-focus-tab="${escapeHtml(st.tabAttr)}" data-ext-focus-key="${escapeHtml(f.label)}">🎯 যান</button>
          </div>
        `).join('');
      }
      html += `</div>`;
    }

    body.innerHTML = html;
    if (_extTraceModeFilter === 'logs') {
      renderExtLogList();
      const lt = body.querySelector('#fc-ext-log-test');
      const lc = body.querySelector('#fc-ext-log-clear');
      if (lt) lt.onclick = async () => { await fcLogTelemetry('info', 'manual-test', 'Extension Cloudflare telemetry verified ✅'); renderExtLogList(); };
      if (lc) lc.onclick = () => { clearLocalErrorLogs(); showToast('🗑️ লগ পরিষ্কার হয়েছে'); };
    }
    const rf = body.querySelector('#fc-ext-trace-refresh');
    if (rf) rf.onclick = renderExtTraceExplorerBody;
    body.querySelectorAll('[data-ext-step]').forEach(b => {
      b.onclick = () => { _extTraceTabFilter = b.getAttribute('data-ext-step') || 'all'; renderExtTraceExplorerBody(); };
    });
    body.querySelectorAll('[data-ext-mode]').forEach(b => {
      b.onclick = () => { _extTraceModeFilter = b.getAttribute('data-ext-mode') || 'all'; renderExtTraceExplorerBody(); };
    });
    body.querySelectorAll('[data-ext-focus-tab]').forEach(b => {
      b.onclick = async () => {
        const tm = document.getElementById('fc-trace-modal');
        if (tm) tm.style.display = 'none';
        const t = b.getAttribute('data-ext-focus-tab');
        const k = b.getAttribute('data-ext-focus-key') || '';
        if (k) await focusPortalField(t, [k]);
        else if (typeof jumpToPortalSection === 'function') jumpToPortalSection(t);
      };
    });
  }

  function openTraceExplorerModal(defaultMode = 'all') {
    _extTraceModeFilter = defaultMode || 'all';
    let tm = document.getElementById('fc-trace-modal');
    if (!tm) {
      tm = document.createElement('div');
      tm.id = 'fc-trace-modal';
      tm.className = 'fc-modal-overlay';
      tm.style.display = 'none';
      tm.innerHTML = `
        <div class="fc-modal-container" style="max-width: 560px;">
          <div class="fc-modal-header" style="background: linear-gradient(135deg, #1e3a8a, #0f766e);">
            <h3>🗺️ স্টেপ ১–১২ ফিল্ড ট্রেস ও ক্লাউড লগ</h3>
            <span class="fc-modal-close" id="fc-trace-close">&times;</span>
          </div>
          <div class="fc-modal-body" id="fc-trace-body" style="max-height:82vh; overflow-y:auto;"></div>
        </div>
      `;
      document.body.appendChild(tm);
      tm.querySelector('#fc-trace-close').onclick = () => { tm.style.display = 'none'; };
      tm.onclick = (e) => { if (e.target === tm) tm.style.display = 'none'; };
    }
    renderExtTraceExplorerBody();
    tm.style.display = 'flex';
  }

  function buildBanglaSummaryReportText(s) {
    const lines = [
      `=== ফ্যামিলি কার্ড সারসংক্ষেপ ===`,
      `পরিবার আইডি: ${s.familyId || 'পাওয়া যায়নি'}`,
      `আবেদনকারী: ${s.applicant.nameBn || '-'} (${s.applicant.nid || '-'})`,
      `ঠিকানা: গ্রাম ${s.villageVal}, পোস্টকোড ${s.postcodeVal}`,
      `সদস্য (সেকশন ৫ বনাম ৮): মোট ${s.sec5?.totalCount || 0} vs কার্ড ${s.members.length} টি (${s.crossMatch.statusText})`,
      `ব্যাংক/শাখা: ${s.bankOwner || '-'} • ${s.bankBranch || 'নির্বাচিত নয়'}${s.s6Inspect?.hasDom && !s.s6Inspect.allValid ? ` [⚠️ ${s.s6Inspect.issues.join(', ')}]` : ''}`,
      `যোগ্যতা (সেকশন ৭): ${s.s7Inspect?.hasDom ? `${s.s7Inspect.filledCount}/${s.s7Inspect.totalQuestions}টি (${s.s7Inspect.allValid ? 'সম্পূর্ণ' : 'অসম্পূর্ণ'})` : 'সেকশন ৭ খোলা হয়নি'}`,
      `ভাতা বণ্টন (সেকশন ৯): ${s.s9Total}/2500 টাকা`,
      `প্রস্তুতি স্কোর: ${s.readinessPct}%`,
      ``,
      `সদস্য তালিকা:`
    ];
    s.members.forEach(m => {
      lines.push(`- ${m.title}: ${m.nameBn || '-'} | ${m.rel || '-'} | ${m.age !== null ? `${m.age} বছর` : '-'} | ${m.docNum || 'নম্বর নেই'}${m.issues.length ? ` [⚠️ ${m.issues.join(', ')}]` : ''}`);
    });
    if (s.blockers.length) {
      lines.push('', 'সাবমিটের আগে করণীয়:');
      s.blockers.forEach((b, i) => lines.push(`${i + 1}. ${b.text}`));
    }
    return lines.join('\n');
  }

  function ensureSummaryModal() {
    let sm = document.getElementById('fc-summary-modal');
    if (sm) return sm;
    sm = document.createElement('div');
    sm.id = 'fc-summary-modal';
    sm.className = 'fc-modal-overlay';
    sm.style.display = 'none';
    sm.innerHTML = `
      <div class="fc-modal-container" style="max-width: 520px;">
        <div class="fc-modal-header" style="background: linear-gradient(135deg, #0f766e, #115e59);">
          <h3>📊 ফ্যামিলি কার্ড সারসংক্ষেপ ও যাচাই</h3>
          <span class="fc-modal-close" id="fc-sum-close">&times;</span>
        </div>
        <div class="fc-modal-body" id="fc-sum-body" style="display:flex; flex-direction:column; gap:8px; max-height:80vh; overflow-y:auto;"></div>
      </div>
    `;
    document.body.appendChild(sm);
    sm.querySelector('#fc-sum-close').onclick = () => { sm.style.display = 'none'; };
    sm.onclick = (e) => { if (e.target === sm) sm.style.display = 'none'; };
    return sm;
  }

  function openSummaryModal() {
    const sm = ensureSummaryModal();
    const body = sm.querySelector('#fc-sum-body');
    const s = collectFullFamilyCardSummary();

    const headerColor = s.readinessPct >= 85 && s.blockers.length === 0 ? '#15803d' : (s.readinessPct >= 50 ? '#b45309' : '#b91c1c');
    const curTimerSnap = getPortalSurveyTimerState();
    const curTimerSec = getPortalTimerElapsedSec(curTimerSnap);
    const curTimerLabel = curTimerSnap ? `${curTimerSnap.status === 'ended' ? '✅ শেষ সময়' : '⏱️ চলমান সময়'}: ${formatPortalTimerDurationLabel(curTimerSec)}` : '⏱️ সময়: ০০:০০';
    let html = `
      <div class="fc-sum-card" style="border-color: ${headerColor}; background: #f8fafc;">
        <div class="fc-sum-row">
          <div>
            <div style="font-weight: 800; font-size: 13.5px; color: #0f172a;">🆔 পরিবার আইডি: ${escapeHtml(s.familyId || 'নেই')}</div>
            <div style="font-size: 11.5px; color: #475569; margin-top: 2px;">👤 ${escapeHtml(s.applicant.nameBn || 'আবেদনকারী অজানা')} • 📱 ${escapeHtml(s.applicant.mobile || 'নেই')} • <b>${escapeHtml(curTimerLabel)}</b></div>
          </div>
          <div style="text-align: right;">
            <span style="background: ${headerColor}; color: #fff; padding: 4px 10px; border-radius: 20px; font-weight: 800; font-size: 12px;">প্রস্তুতি ${toBnDigits(s.readinessPct)}%</span>
          </div>
        </div>
      </div>
    `;

    if (s.blockers.length > 0) {
      html += `
        <div class="fc-sum-card missing">
          <div style="font-weight: 800; color: #991b1b; font-size: 12px;">⚠️ সাবমিটের আগে যা ঠিক করুন (${toBnDigits(s.blockers.length)}টি)</div>
          ${s.blockers.map(b => `
            <div class="fc-sum-row">
              <span style="color: #7f1d1d;">• ${escapeHtml(b.text)}</span>
              <button type="button" class="fc-sum-jump" data-jump-tab="${escapeHtml(b.tab)}">ঠিক করুন →</button>
            </div>
          `).join('')}
        </div>
      `;
    } else {
      html += `<div class="fc-sum-card ok"><div style="font-weight: 700; color: #166534; font-size: 12.5px;">✅ সকল প্রধান তথ্য যাচাই সম্পন্ন — ফর্ম সাবমিটের জন্য প্রস্তুত!</div></div>`;
    }

    html += `<div style="font-weight: 800; color: #1e293b; font-size: 12px; margin-top: 2px;">📋 সেকশন ভিত্তিক অবস্থা:</div>`;
    html += s.sections.map(sec => `
      <div class="fc-sum-card ${sec.status}">
        <div class="fc-sum-row">
          <div>
            <div style="font-weight: 700; color: #0f172a;">${escapeHtml(sec.title)}</div>
            <div style="font-size: 11px; color: #475569; margin-top: 2px;">${escapeHtml(sec.detail)}</div>
          </div>
          <button type="button" class="fc-sum-jump" data-jump-tab="${escapeHtml(sec.tab)}">দেখুন</button>
        </div>
      </div>
    `).join('');

    if (s.members.length > 0) {
      html += `<div style="font-weight: 800; color: #1e293b; font-size: 12px; margin-top: 2px;">👨‍👩‍👧‍👦 স্ক্যানকৃত/যুক্ত সদস্য (${toBnDigits(s.members.length)} জন):</div>`;
      html += s.members.map(m => `
        <div class="fc-sum-card ${m.issues.length ? 'warn' : 'ok'}" style="padding: 7px 10px;">
          <div class="fc-sum-row">
            <span><b>${escapeHtml(m.title)}</b>: ${escapeHtml(m.nameBn || 'নাম ফাঁকা')} (${escapeHtml(m.rel || '-')}, ${m.age !== null ? `${toBnDigits(m.age)}ব` : '-'})</span>
            <span style="font-family: monospace; font-size: 11px;">${escapeHtml(m.docNum || 'নম্বর নেই')}</span>
          </div>
          ${m.issues.length ? `<div style="font-size: 11px; color: #b45309; font-weight: 700;">⚠️ ${escapeHtml(m.issues.join(' • '))}</div>` : ''}
        </div>
      `).join('');
    }

    if (s.scanHistory.length > 0) {
      const flagged = s.scanHistory.filter(h => h.warnings && h.warnings.length > 0);
      if (flagged.length > 0) {
        html += `<div class="fc-sum-card warn"><div style="font-weight: 700; color: #92400e; font-size: 11.5px;">🪪 সাম্প্রতিক OCR সতর্কতা (${toBnDigits(flagged.length)}টি ডকুমেন্ট)</div>`;
        flagged.slice(0, 5).forEach(h => {
          html += `<div style="font-size: 11px; color: #78350f;">• <b>${escapeHtml(h.name_bn || h.doc_number || 'অজানা')}</b> (${escapeHtml(h.at)}): ${escapeHtml(h.warnings.join('; '))}</div>`;
        });
        html += `</div>`;
      }
    }

    const costStats = getSavedCostStats();
    const sumGem = MODAL_MODEL_PRICING[geminiModel] || MODAL_MODEL_PRICING['gemini-3.1-flash-lite'];
    const sumPeak = isDeepSeekPeakUtc();
    html += `
      <div class="fc-sum-card" style="background: #f0f9ff; border-color: #7dd3fc;">
        <div class="fc-sum-row">
          <div>
            <div style="font-weight: 800; color: #0369a1; font-size: 12px;">💰 AI স্ক্যান খরচ ও ডিফল্ট মডেল</div>
            <div style="font-size: 11px; color: #0c4a6e; margin-top: 2px;">
              ডিফল্ট কী: <b>${escapeHtml(defaultKeySlot)}</b> • Gemini: <b>${escapeHtml(sumGem.label)}</b> • DeepSeek: <b>${sumPeak ? 'Peak $0.30/$1.20' : 'Off-Peak $0.15/$0.60'}</b>
            </div>
          </div>
          <div style="text-align: right; font-size: 11px; font-weight: 700; color: #0f766e;">
            মোট: $${Number(costStats.totalUsd || 0).toFixed(5)}<br>
            (~৳${(Number(costStats.totalUsd || 0) * BDT_PER_USD).toFixed(2)} • ${toBnDigits(costStats.totalScans || 0)} স্ক্যান)
          </div>
        </div>
      </div>
    `;

    html += `
      <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px;">
        <button type="button" id="fc-sum-copy-btn" style="flex: 1; background: #1976d2; color: #fff; border: none; border-radius: 8px; padding: 9px; font-weight: 700; font-size: 12px; cursor: pointer;">📋 কপি</button>
        <button type="button" id="fc-sum-cloud-btn" style="flex: 1; background: #0f766e; color: #fff; border: none; border-radius: 8px; padding: 9px; font-weight: 700; font-size: 12px; cursor: pointer;">☁️ ক্লাউড</button>
        <button type="button" id="fc-sum-share-btn" style="flex: 1; background: #4f46e5; color: #fff; border: none; border-radius: 8px; padding: 9px; font-weight: 700; font-size: 12px; cursor: pointer;">💬 রুমে শেয়ার</button>
        <button type="button" id="fc-sum-scan-btn" style="flex: 1; background: #7c3aed; color: #fff; border: none; border-radius: 8px; padding: 9px; font-weight: 700; font-size: 12px; cursor: pointer;">📸 স্ক্যান</button>
      </div>
    `;

    body.innerHTML = html;
    body.querySelectorAll('[data-jump-tab]').forEach(btn => {
      btn.onclick = () => jumpToPortalSection(btn.getAttribute('data-jump-tab'));
    });

    body.querySelector('#fc-sum-copy-btn').onclick = async () => {
      const txt = buildBanglaSummaryReportText(s);
      try {
        await navigator.clipboard.writeText(txt);
        showToast('📋 পূর্ণাঙ্গ বাংলা সারসংক্ষেপ ক্লিপবোর্ডে কপি হয়েছে!');
      } catch (_) {
        prompt('রিপোর্ট কপি করুন:', txt);
      }
    };

    body.querySelector('#fc-sum-cloud-btn').onclick = async () => {
      const docId = normalizeDigits(String(s.familyId || s.applicant.nid || '')).replace(/[^0-9A-Za-z_-]/g, '');
      if (!docId) {
        alert('পরিবার আইডি বা NID পাওয়া যায়নি!');
        return;
      }
      const reportText = buildBanglaSummaryReportText(s);
      const fields = {
        summary_readiness_pct: { integerValue: String(s.readinessPct) },
        summary_member_count: { integerValue: String(s.members.length) },
        summary_money_total: { integerValue: String(s.s9Total) },
        summary_report_text: { stringValue: reportText },
        survey_status: { stringValue: (s.readinessPct >= 85 && s.blockers.length === 0) ? 'COMPLETED' : 'INCOMPLETE_ACTIONABLE' },
        summary_synced_at: { timestampValue: new Date().toISOString() }
      };
      if (lastCapturedHouseGps && typeof lastCapturedHouseGps.lat === 'number') {
        fields.lat = { doubleValue: lastCapturedHouseGps.lat };
        fields.lng = { doubleValue: lastCapturedHouseGps.lng };
        fields.accuracy = { integerValue: String(lastCapturedHouseGps.accuracy || 10) };
        fields.plus_code = { stringValue: lastCapturedHouseGps.plusCode || '' };
      }
      try {
        const resp = await fetchExtApi(CARDS_API_BASE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fid: docId, fields, snapshot: false })
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        showToast(`☁️ সারসংক্ষেপ ক্লাউডে সংরক্ষিত (আইডি: ${docId})`);
      } catch (err) {
        alert('ক্লাউড সিঙ্ক ব্যর্থ: ' + err.message);
      }
    };

    body.querySelector('#fc-sum-share-btn').onclick = async () => {
      const reportText = buildBanglaSummaryReportText(s);
      await sendRoomMessage({
        type: 'summary',
        text: reportText,
        payload: { familyId: s.familyId, readinessPct: s.readinessPct, memberCount: s.members.length, blockersCount: s.blockers.length }
      });
      sm.style.display = 'none';
      openChatModal();
      showToast(`💬 রুম ${roomCode}-এ সারসংক্ষেপ পাঠানো হয়েছে!`);
    };

    const fieldTrace = collectFullFieldTrace();
    const traceCard = document.createElement('div');
    traceCard.className = 'fc-sum-card';
    traceCard.style.cssText = 'background:#f0f9ff; border-color:#7dd3fc;';
    traceCard.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:5px;">
        <b style="font-size:11.5px; color:#0c4a6e;">🔗 ক্রস-স্টেপ ফিল্ড ট্রেস (${toBnDigits(fieldTrace.filledFields)}/${toBnDigits(fieldTrace.totalFields)} ফিল্ড • বাকি ${toBnDigits(fieldTrace.missingRequired)}টি)</b>
        <div style="display:flex; gap:4px;">
          <button type="button" id="fc-sum-ext-trace-btn" class="fc-trace-jump-btn" style="background:#0284c7; color:#fff; border-color:#0284c7;">🗺️ পূর্ণাঙ্গ ট্রেস</button>
          <button type="button" id="fc-sum-ext-logs-btn" class="fc-trace-jump-btn" style="background:#7c3aed; color:#fff; border-color:#7c3aed;">🐞 লগ</button>
        </div>
      </div>
      ${fieldTrace.crossLinks.map(lk => `
        <div class="fc-link-chip" style="margin-bottom:3px;">
          <span>${lk.ok ? '✅' : '⚠️'} <b>${escapeHtml(lk.fromLabel)} ➜ ${escapeHtml(lk.toLabel)}</b>: ${escapeHtml(lk.detail)}</span>
          <button type="button" class="fc-trace-jump-btn" data-sum-focus-tab="${escapeHtml(lk.toTab)}" data-sum-focus-key="${escapeHtml(lk.jumpKey || '')}">যান</button>
        </div>
      `).join('')}
    `;
    const btnScanSum = body.querySelector('#fc-sum-scan-btn');
    if (btnScanSum && btnScanSum.parentElement) {
      btnScanSum.parentElement.parentElement.insertBefore(traceCard, btnScanSum.parentElement);
    } else {
      body.appendChild(traceCard);
    }
    const openTraceBtn = traceCard.querySelector('#fc-sum-ext-trace-btn');
    if (openTraceBtn) openTraceBtn.onclick = () => { sm.style.display = 'none'; openTraceExplorerModal('all'); };
    const openLogsBtn = traceCard.querySelector('#fc-sum-ext-logs-btn');
    if (openLogsBtn) openLogsBtn.onclick = () => { sm.style.display = 'none'; openTraceExplorerModal('logs'); };
    traceCard.querySelectorAll('[data-sum-focus-tab]').forEach(btn => {
      btn.addEventListener('click', async () => {
        sm.style.display = 'none';
        const t = btn.getAttribute('data-sum-focus-tab');
        const k = btn.getAttribute('data-sum-focus-key') || '';
        if (k) await focusPortalField(t, [k]);
        else if (typeof jumpToPortalSection === 'function') jumpToPortalSection(t);
      });
    });

    body.querySelector('#fc-sum-scan-btn').onclick = () => {
      sm.style.display = 'none';
      openMemberScanner(null, 'auto');
    };

    sm.style.display = 'flex';
  }

  let lastSummaryUpdateAt = 0;

  function updateSummaryBadge(force = false, precomputed = null) {
    const summaryBtn = document.getElementById('fc-summary-btn');
    if (!summaryBtn) return;
    const now = Date.now();
    if (!force && !precomputed && now - lastSummaryUpdateAt < 1800) return;
    lastSummaryUpdateAt = now;
    const s = precomputed || collectFullFamilyCardSummary();
    const label = `📊 সারসংক্ষেপ (${toBnDigits(s.readinessPct)}%)`;
    const cls = (s.readinessPct >= 85 && s.blockers.length === 0) ? 'ready' : (s.blockers.length > 0 ? 'warn' : '');
    if (summaryBtn.dataset.lastLabel !== label) {
      summaryBtn.dataset.lastLabel = label;
      summaryBtn.innerHTML = `<span>${label}</span>`;
    }
    if (summaryBtn.className !== cls) summaryBtn.className = cls;
  }

  // ==========================================================================
  // ⏱️ SINGLE-SURVEY AUTOMATIC TIMER & FIRESTORE DB PERSISTENCE ENGINE
  // ==========================================================================
  const PORTAL_TIMER_STORAGE_KEY = 'fc_portal_active_survey_timer_v1';
  const PORTAL_TIMER_PENDING_KEY = 'fc_portal_pending_survey_timers_v1';
  const PORTAL_TIMER_HISTORY_KEY = 'fc_portal_survey_timer_history_v1';
  const EDGE_SURVEY_TIMER_API = 'https://familycard-10n.pages.dev/api/v2/survey-timer';
  let isFlushingPortalTimers = false;

  let activePortalTimer = null;
  let portalTimerTickInterval = null;
  let portalTimerHooksAttached = false;
  let pendingPortalSubmitAt = 0;

  function formatPortalTimerClock(totalSec = 0) {
    const sec = Math.max(0, Math.round(Number(totalSec) || 0));
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    const pad = (n) => toBnDigits(String(n).padStart(2, '0'));
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
  }

  function formatPortalTimerDurationLabel(totalSec = 0) {
    const sec = Math.max(0, Math.round(Number(totalSec) || 0));
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    if (hrs > 0) return `${toBnDigits(hrs)} ঘঃ ${toBnDigits(mins)} মিঃ ${toBnDigits(rem)} সেঃ`;
    if (mins > 0) return `${toBnDigits(mins)} মিঃ ${toBnDigits(rem)} সেঃ`;
    return `${toBnDigits(sec)} সেঃ`;
  }

  function getPortalTimerElapsedSec(state = activePortalTimer, nowMs = Date.now()) {
    if (!state || !state.startedAtMs) return 0;
    if (state.status === 'ended') {
      if (typeof state.durationSec === 'number') return Math.max(0, state.durationSec);
      if (state.endedAtMs) return Math.max(0, Math.round((state.endedAtMs - state.startedAtMs) / 1000));
    }
    return Math.max(0, Math.round((nowMs - state.startedAtMs) / 1000));
  }

  function getPortalSurveyTimerState() {
    if (activePortalTimer) return activePortalTimer;
    try {
      const raw = localStorage.getItem(PORTAL_TIMER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.sessionId) activePortalTimer = parsed;
    } catch (_) {}
    return activePortalTimer;
  }

  function savePortalSurveyTimerState(state) {
    activePortalTimer = state;
    try {
      if (state) localStorage.setItem(PORTAL_TIMER_STORAGE_KEY, JSON.stringify(state));
      else localStorage.removeItem(PORTAL_TIMER_STORAGE_KEY);
    } catch (_) {}
  }

  function pushPortalTimerLocalHistory(entry) {
    if (!entry || !entry.sessionId) return;
    try {
      const arr = JSON.parse(localStorage.getItem(PORTAL_TIMER_HISTORY_KEY) || '[]');
      const next = Array.isArray(arr) ? arr.filter((x) => x && x.sessionId !== entry.sessionId) : [];
      next.unshift(entry);
      localStorage.setItem(PORTAL_TIMER_HISTORY_KEY, JSON.stringify(next.slice(0, 60)));
    } catch (_) {}
  }

  function updateExtTimerBadgeUI() {
    const btn = document.getElementById('fc-timer-btn');
    const st = getPortalSurveyTimerState();
    const sec = getPortalTimerElapsedSec(st);
    const clock = formatPortalTimerClock(sec);
    if (btn) {
      btn.classList.remove('running', 'ended');
      let label = `⏱️ ${clock}`;
      if (st && st.status === 'running') {
        btn.classList.add('running');
        label = `⏱️ ${clock}`;
      } else if (st && st.status === 'ended') {
        btn.classList.add('ended');
        label = `✅ ${clock}`;
      }
      if (btn.dataset.lastLabel !== label) {
        btn.dataset.lastLabel = label;
        btn.innerHTML = `<span>${label}</span>`;
      }
    }
    const mClock = document.getElementById('fc-ext-tm-clock');
    const mStatus = document.getElementById('fc-ext-tm-status');
    if (mClock) mClock.textContent = clock;
    if (mStatus) {
      mStatus.textContent = st && st.status === 'running'
        ? `চলমান (${formatPortalTimerDurationLabel(sec)})`
        : (st && st.status === 'ended' ? `সম্পন্ন: ${formatPortalTimerDurationLabel(sec)}` : 'প্রস্তুত');
    }
  }

  function startPortalTimerTicker() {
    if (portalTimerTickInterval) clearInterval(portalTimerTickInterval);
    portalTimerTickInterval = setInterval(() => {
      const st = getPortalSurveyTimerState();
      if (st && st.status === 'running') updateExtTimerBadgeUI();
    }, 1000);
  }

  function startPortalSurveyTimer(meta = {}) {
    const prev = getPortalSurveyTimerState();
    if (meta.archivePreviousIfMeaningful && prev && prev.status === 'running') {
      const prevSec = getPortalTimerElapsedSec(prev);
      if (prevSec >= 3 && (prev.familyId || prev.docId || prev.docNumber || prev.applicantName)) {
        endPortalSurveyTimer('new_survey_rollover', { skipBroadcast: true });
      }
    }
    const now = Date.now();
    const curUrlKey = (window.location?.pathname || '') + (window.location?.search || '');
    const state = {
      sessionId: meta.sessionId || `srv_${now}_${Math.random().toString(36).slice(2, 7)}`,
      status: 'running',
      startedAtMs: Number(meta.startedAtMs) > 0 ? Number(meta.startedAtMs) : now,
      endedAtMs: null,
      durationSec: 0,
      durationMs: 0,
      durationLabel: '০ সেঃ',
      familyId: String(meta.familyId || '').trim(),
      docId: String(meta.docId || meta.familyId || '').trim(),
      docNumber: String(meta.docNumber || '').trim(),
      applicantName: String(meta.applicantName || '').trim(),
      docType: String(meta.docType || '').trim(),
      portalUrlKey: String(meta.portalUrlKey || curUrlKey),
      startReason: String(meta.startReason || 'portal_new_survey'),
      endReason: '',
      readinessPct: 0,
      pendingSubmitAt: 0,
      syncedToDb: false
    };
    pendingPortalSubmitAt = 0;
    savePortalSurveyTimerState(state);
    startPortalTimerTicker();
    updateExtTimerBadgeUI();
    return state;
  }

  function adoptOrStartPortalTimerForScan(data, meta = {}) {
    if (!data) return getPortalSurveyTimerState();
    const curFid = scrapeFamilyId() || data.family_id || '';
    const docNumber = String(data.doc_number || data.nid_number || data.birth_reg_no || '').trim();
    const applicantName = String(data.name_bn || data.name_en || '').trim();
    const docType = String(data.doc_type || 'nid').trim();
    const st = getPortalSurveyTimerState();
    const now = Date.now();
    const validRemoteStart = Number(meta.remoteStartedAtMs) > 0 && (now - Number(meta.remoteStartedAtMs)) < 6 * 3600 * 1000
      ? Number(meta.remoteStartedAtMs)
      : 0;

    if (!st || st.status === 'ended') {
      return startPortalSurveyTimer({
        sessionId: validRemoteStart && meta.remoteSessionId ? meta.remoteSessionId : undefined,
        startedAtMs: validRemoteStart || now,
        familyId: curFid,
        docId: curFid || docNumber,
        docNumber,
        applicantName,
        docType,
        startReason: meta.startReason || 'ocr_scan'
      });
    }

    if (curFid && st.familyId && curFid !== st.familyId) {
      return startPortalSurveyTimer({
        archivePreviousIfMeaningful: true,
        sessionId: validRemoteStart && meta.remoteSessionId ? meta.remoteSessionId : undefined,
        startedAtMs: validRemoteStart || now,
        familyId: curFid,
        docId: curFid || docNumber,
        docNumber,
        applicantName,
        docType,
        startReason: meta.startReason || 'new_family_scan'
      });
    }

    if (validRemoteStart && validRemoteStart < st.startedAtMs && (st.startedAtMs - validRemoteStart) < 3600000) {
      st.startedAtMs = validRemoteStart;
      if (meta.remoteSessionId) st.sessionId = meta.remoteSessionId;
    }
    if (curFid && !st.familyId) st.familyId = curFid;
    if (docNumber) st.docNumber = docNumber;
    if (!st.docId && (curFid || docNumber)) st.docId = curFid || docNumber;
    if (applicantName) st.applicantName = applicantName;
    if (docType) st.docType = docType;
    savePortalSurveyTimerState(st);
    updateExtTimerBadgeUI();
    return st;
  }

  async function persistPortalSurveyTimerToDb(entry, opts = {}) {
    if (!entry || !entry.sessionId) return false;
    const safeDurationSec = Math.min(86400, Math.max(0, Math.round(Number(entry.durationSec || 0))));
    const safeDurationMs = Math.min(86400000, Math.max(0, Math.round(Number(entry.durationMs || safeDurationSec * 1000))));
    const safeStartedAtMs = Number(entry.startedAtMs || Date.now());
    const safeEndedAtMs = Math.max(safeStartedAtMs, Number(entry.endedAtMs || (safeStartedAtMs + safeDurationMs)));
    const payload = {
      sessionId: entry.sessionId,
      familyId: entry.familyId || '',
      docId: entry.docId || entry.familyId || entry.docNumber || '',
      applicantName: entry.applicantName || '',
      docType: entry.docType || '',
      source: 'extension',
      roomCode: typeof roomCode === 'string' ? roomCode : '',
      deviceName: typeof myDeviceName === 'string' ? myDeviceName : '',
      surveyStatus: entry.surveyStatus || 'COMPLETED',
      status: 'ended',
      readinessPct: Number(entry.readinessPct || 0),
      startReason: entry.startReason || 'portal_survey',
      endReason: entry.endReason || 'portal_submit',
      startedAtMs: safeStartedAtMs,
      endedAtMs: safeEndedAtMs,
      durationMs: safeDurationMs,
      durationSec: safeDurationSec,
      durationLabel: entry.durationLabel || formatPortalTimerDurationLabel(safeDurationSec),
      skipDocPatch: Boolean(opts.skipDocPatch)
    };

    try {
      const q = JSON.parse(localStorage.getItem(PORTAL_TIMER_PENDING_KEY) || '[]');
      const next = q.filter((x) => x && x.sessionId !== payload.sessionId);
      next.push(payload);
      localStorage.setItem(PORTAL_TIMER_PENDING_KEY, JSON.stringify(next.slice(-30)));
    } catch (_) {}

    if (!opts.forceCloud) {
      return false;
    }
    let synced = false;
    // 1. Primary: Edge API (authenticated room session only in live runtime)
    const hasExtAuthHelper = typeof getExtApiHeaders === 'function';
    const timerAuthHdrs = hasExtAuthHelper ? getExtApiHeaders(roomCode) : {};
    if (!hasExtAuthHelper || timerAuthHdrs['x-device-session']) {
      for (const apiUrl of [EDGE_SURVEY_TIMER_API]) {
        try {
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const tm = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
          const edgeRes = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...timerAuthHdrs },
            body: JSON.stringify(payload),
            keepalive: true,
            ...(ctrl ? { signal: ctrl.signal } : {})
          }).catch(() => null);
          if (tm) clearTimeout(tm);
          if (edgeRes && edgeRes.ok) {
            synced = true;
            break;
          }
        } catch (_) {}
      }
    }

    if (synced) {
      try {
        const q = JSON.parse(localStorage.getItem(PORTAL_TIMER_PENDING_KEY) || '[]');
        localStorage.setItem(PORTAL_TIMER_PENDING_KEY, JSON.stringify(q.filter((x) => x && x.sessionId !== payload.sessionId)));
      } catch (_) {}
    }
    return synced;
  }

  function beaconPendingPortalTimers() {
    // Local-only timer mode: no background cloud POSTs
  }

  async function flushPendingPortalTimers() {
    // Local-only timer mode: no background cloud POSTs
  }

  async function endPortalSurveyTimer(endReason = 'portal_submit', opts = {}) {
    const st = getPortalSurveyTimerState();
    if (!st) return null;
    if (st.status === 'ended' && !opts.forceUpdate) return st;

    const now = Number(opts.endedAtMs) > 0 ? Number(opts.endedAtMs) : Date.now();
    const endedAtMs = Math.max(st.startedAtMs, now);
    const durationMs = Math.max(0, endedAtMs - st.startedAtMs);
    const durationSec = Math.round(durationMs / 1000);
    const durationLabel = formatPortalTimerDurationLabel(durationSec);
    const summarySnap = typeof collectFullFamilyCardSummary === 'function' ? collectFullFamilyCardSummary() : null;

    const finalState = {
      ...st,
      status: 'ended',
      endedAtMs,
      durationMs,
      durationSec,
      durationLabel,
      familyId: String(opts.familyId || st.familyId || summarySnap?.familyId || '').trim(),
      docId: String(opts.docId || st.docId || opts.familyId || st.familyId || summarySnap?.familyId || summarySnap?.applicant?.nid || st.docNumber || '').trim(),
      applicantName: String(opts.applicantName || st.applicantName || summarySnap?.applicant?.nameBn || '').trim(),
      readinessPct: Number(opts.readinessPct ?? summarySnap?.readinessPct ?? st.readinessPct ?? 0),
      surveyStatus: String(opts.surveyStatus || ((summarySnap?.readinessPct || 0) >= 85 && (summarySnap?.blockers?.length || 0) === 0 ? 'COMPLETED' : 'ENDED')),
      endReason: String(endReason || 'portal_submit'),
      syncedToDb: false
    };
    savePortalSurveyTimerState(finalState);
    pushPortalTimerLocalHistory(finalState);
    updateExtTimerBadgeUI();

    // Local-only timer completion (skip survey_timer_ended room broadcast)

    const synced = await persistPortalSurveyTimerToDb(finalState, { skipDocPatch: Boolean(opts.skipDocPatch) });
    if (activePortalTimer && activePortalTimer.sessionId === finalState.sessionId) {
      activePortalTimer.syncedToDb = synced;
      savePortalSurveyTimerState(activePortalTimer);
      updateExtTimerBadgeUI();
    }
    return finalState;
  }

  function isPortalSurveyFormVisible() {
    return Boolean(document.querySelector('[data-family-card-tab], .family-card-form-step, .family-card-form-footer__btn--submit, #tab0, #tab1'));
  }

  function isStep0BlankForNewSurvey() {
    const tab0 = document.querySelector('[data-family-card-tab="0"]');
    if (!tab0 || !isPanelActiveVisible(tab0)) return false;
    const inputs = Array.from(tab0.querySelectorAll('input')).filter(i => !/hidden|checkbox|radio|button|submit|file/i.test(i.type || ''));
    if (inputs.length === 0) return false;
    return inputs.every(i => !String(i.value || '').trim());
  }

  function resetActiveSurveyState(reason = 'reset') {
    lastExtractedData = null;
    lastKnownPortalFamilyId = '';
    if (typeof window !== 'undefined') {
      window.__fcStep0FilledKey = '';
      window.__fcStep1FilledKey = '';
      window.__fcMainApplicantStoredFid = '';
    }
    hasGeoCapturedForFid = '';
    geoCaptureInFlightFid = '';
    lastSavedStepBackupHash = '';
    lastCrossMatchHash = '';
    lastMoneySyncHash = '';
    lastSyncedMapSig = '';
    lastCapturedHouseGps = null;
    try { localStorage.removeItem(START_GPS_STORAGE_KEY); } catch (_) {}
    try {
      localStorage.removeItem('fc_preloaded_members_default');
      localStorage.removeItem('fc_section5_data');
      localStorage.removeItem('fc_section8_data');
    } catch (_) {}
    try {
      document.querySelectorAll('[data-fc-user-edited], [data-fc-s4-user-edited], [data-fc-s4-auto-applied], [data-fc-s7-default-applied], [data-fc-s7-user-edited], [data-fc-member-auto-filled], [data-fc-s4-drop-tries], [data-fc-s4-perm-tries], [data-fc-s4-retoggled]').forEach((el) => {
        delete el.dataset.fcUserEdited;
        delete el.dataset.fcS4UserEdited;
        delete el.dataset.fcS4AutoApplied;
        delete el.dataset.fcS7DefaultApplied;
        delete el.dataset.fcS7UserEdited;
        delete el.dataset.fcMemberAutoFilled;
        delete el.dataset.fcS4DropTries;
        delete el.dataset.fcS4PermTries;
        delete el.dataset.fcS4Retoggled;
      });
    } catch (_) {}
    if (typeof updateWidgetPreview === 'function') {
      try { updateWidgetPreview(null); } catch (_) {}
    }
    if (typeof setScanTarget === 'function') {
      try { setScanTarget('applicant', null, 1); } catch (_) {}
    }
  }

  function syncPortalSurveyLifecycle() {
    const formOpen = isPortalSurveyFormVisible();
    const curFid = scrapeFamilyId() || '';
    const curUrlKey = (window.location?.pathname || '') + (window.location?.search || '');
    const st = getPortalSurveyTimerState();
    const now = Date.now();

    if (formOpen) {
      if (!st) {
        startPortalSurveyTimer({ familyId: curFid, portalUrlKey: curUrlKey, startReason: 'portal_form_open' });
        return;
      }
      if (st.status === 'running') {
        if (st.familyId && curFid && curFid !== st.familyId) {
          startPortalSurveyTimer({
            archivePreviousIfMeaningful: true,
            familyId: curFid,
            portalUrlKey: curUrlKey,
            startReason: 'new_family_id'
          });
          if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('new_family_id');
          return;
        }
        let updated = false;
        if (!st.familyId && curFid) {
          st.familyId = curFid;
          if (!st.docId) st.docId = curFid;
          updated = true;
        }
        if (lastExtractedData?.name_bn && !st.applicantName) {
          st.applicantName = lastExtractedData.name_bn;
          updated = true;
        }
        if (updated) savePortalSurveyTimerState(st);

        const activeDialogEl = document.querySelector('.v-snack--active, .swal2-popup');
        const activeDialogText = activeDialogEl?.textContent || '';
        const isErrDlg = Boolean(activeDialogEl && activeDialogEl.querySelector('.swal2-error, .mdi-alert-circle, .error--text'));
        if (!isErrDlg && /সফলভাবে\s*(?:জমা|দাখিল|সংরক্ষণ)|আবেদন\s*সফল|submitted\s*successfully/i.test(activeDialogText)) {
          pendingPortalSubmitAt = 0;
          endPortalSurveyTimer('portal_success_toast');
          if (typeof activeLockedApp !== 'undefined' && activeLockedApp && typeof completeExtActiveLockedApp === 'function') {
            completeExtActiveLockedApp('portal_success_toast');
          } else {
            if (typeof syncExtDirectPortalSubmissionToQueue === 'function') syncExtDirectPortalSubmissionToQueue('portal_success_toast');
            if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('portal_success_toast');
          }
        }
        return;
      }
      // Ended state: only start fresh when a genuinely NEW survey starts
      const msSinceEnd = now - Number(st.endedAtMs || 0);
      if (msSinceEnd > 2200) {
        if (curFid && curFid !== st.familyId) {
          if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('new_family_id_after_end');
          startPortalSurveyTimer({ familyId: curFid, portalUrlKey: curUrlKey, startReason: 'new_family_id_after_end' });
          return;
        }
        if (curUrlKey !== st.portalUrlKey) {
          if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('new_route_after_end');
          startPortalSurveyTimer({ familyId: curFid, portalUrlKey: curUrlKey, startReason: 'new_route_after_end' });
          return;
        }
        if (!curFid && (st.familyId || st.docNumber) && msSinceEnd > 3200 && isStep0BlankForNewSurvey()) {
          if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('step0_reset_after_end');
          startPortalSurveyTimer({ familyId: '', portalUrlKey: curUrlKey, startReason: 'step0_reset_after_end' });
        }
      }
    } else if (pendingPortalSubmitAt > 0 && now - pendingPortalSubmitAt < 120000) {
      pendingPortalSubmitAt = 0;
      if (st && st.status === 'running') endPortalSurveyTimer('portal_submit_navigated');
      if (typeof activeLockedApp !== 'undefined' && activeLockedApp && typeof completeExtActiveLockedApp === 'function') {
        completeExtActiveLockedApp('portal_submit_navigated');
      } else {
        if (typeof syncExtDirectPortalSubmissionToQueue === 'function') syncExtDirectPortalSubmissionToQueue('portal_submit_navigated');
        if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('portal_submit_navigated');
      }
    }
  }

  function attachPortalSubmitTimerHooks() {
    if (portalTimerHooksAttached) return;
    portalTimerHooksAttached = true;

    document.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('button, [role="button"], .v-btn');
      if (!btn) return;
      if (btn.closest('[id^="fc-"], .fc-fab-row')) return;

      const isDisabled = Boolean(btn.disabled || btn.classList.contains('v-btn--disabled'));
      const txt = normalizeBn(btn.textContent || '');
      const isSubmitBtn = btn.matches('.family-card-form-footer__btn--submit')
        || (btn.closest('.family-card-form-footer') && /দাখিল|সাবমিট|জমা|Submit/i.test(txt));

      if (isSubmitBtn && !isDisabled) {
        pendingPortalSubmitAt = Date.now();
        const st = getPortalSurveyTimerState();
        if (st && st.status === 'running') {
          st.pendingSubmitAt = pendingPortalSubmitAt;
          savePortalSurveyTimerState(st);
          endPortalSurveyTimer('portal_submit', { endedAtMs: pendingPortalSubmitAt }).then((done) => {
            if (done) showToast(`⏱️ জরিপ সম্পন্ন: ${done.durationLabel} (ডাটাবেসে সংরক্ষিত)`);
          });
        }
        return;
      }

      const inDialog = btn.closest('.v-dialog--active, .swal2-popup');
      if (inDialog && pendingPortalSubmitAt > 0 && Date.now() - pendingPortalSubmitAt < 60000) {
        const dialogTxt = normalizeBn(inDialog.textContent || '');
        const isErrorDialog = Boolean(typeof inDialog.querySelector === 'function' && inDialog.querySelector('.swal2-error, .swal2-warning'))
          || /ত্রুটি|ব্যর্থ|ভুল|আবশ্যক|required|failed|error/i.test(dialogTxt);
        if (isErrorDialog) {
          pendingPortalSubmitAt = 0;
          return;
        }
        if (/না|বাতিল|বন্ধ|cancel|close/i.test(txt)) {
          pendingPortalSubmitAt = 0;
          const st = getPortalSurveyTimerState();
          if (st && st.status === 'ended' && st.endReason === 'portal_submit') {
            st.status = 'running';
            st.endedAtMs = null;
            st.endReason = '';
            savePortalSurveyTimerState(st);
            startPortalTimerTicker();
            updateExtTimerBadgeUI();
          }
        } else if (/হ্যাঁ|নিশ্চিত|দাখিল|জমা|সাবমিট|ok|confirm|yes/i.test(txt)) {
          pendingPortalSubmitAt = 0;
          endPortalSurveyTimer('portal_submit_confirmed', { forceUpdate: true }).then((done) => {
            if (done) showToast(`⏱️ জরিপ সম্পন্ন: ${done.durationLabel} (ডাটাবেসে সংরক্ষিত)`);
          });
          if (typeof activeLockedApp !== 'undefined' && activeLockedApp && typeof completeExtActiveLockedApp === 'function') {
            completeExtActiveLockedApp('portal_submit_confirmed');
          } else {
            if (typeof syncExtDirectPortalSubmissionToQueue === 'function') syncExtDirectPortalSubmissionToQueue('portal_submit_confirmed');
            if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('portal_submit_confirmed');
          }
        }
      }
    }, true);

    const wrapHistory = (fnName) => {
      const orig = history[fnName];
      if (typeof orig === 'function' && !orig.__fcTimerWrapped) {
        history[fnName] = function (...args) {
          const ret = orig.apply(this, args);
          setTimeout(syncPortalSurveyLifecycle, 120);
          return ret;
        };
        history[fnName].__fcTimerWrapped = true;
      }
    };
    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', () => setTimeout(syncPortalSurveyLifecycle, 120));
    window.addEventListener('hashchange', () => setTimeout(syncPortalSurveyLifecycle, 120));
    window.addEventListener('pagehide', () => {
      try {
        if (activeMediaStream) {
          activeMediaStream.getTracks().forEach(t => t.stop());
          activeMediaStream = null;
        }
      } catch (_) {}
    });
  }

  async function openExtTimerModal() {
    let tm = document.getElementById('fc-timer-modal');
    if (!tm) {
      tm = document.createElement('div');
      tm.id = 'fc-timer-modal';
      tm.className = 'fc-modal-overlay';
      tm.style.display = 'none';
      tm.innerHTML = `
        <div class="fc-modal-container" style="max-width:460px;">
          <div class="fc-modal-header" style="background:linear-gradient(135deg,#0f172a,#1e3a8a);">
            <h3>⏱️ সার্ভে সময় ও ডাটাবেস হিসাব</h3>
            <span class="fc-modal-close" id="fc-ext-tm-close">&times;</span>
          </div>
          <div class="fc-modal-body" style="display:flex; flex-direction:column; gap:10px; max-height:78vh; overflow-y:auto;">
            <div style="background:#f8fafc; border:1.5px solid #cbd5e1; border-radius:10px; padding:10px 12px; display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <div>
                <div style="font-size:11.5px; color:#475569; font-weight:700;">বর্তমান সার্ভে অবস্থা</div>
                <div id="fc-ext-tm-status" style="font-size:13px; font-weight:800; color:#0f172a;">প্রস্তুত</div>
              </div>
              <div id="fc-ext-tm-clock" style="font-family:monospace; font-size:20px; font-weight:800; color:#0f766e; background:#f0fdf4; border:1px solid #86efac; padding:4px 10px; border-radius:8px;">০০:০০</div>
            </div>
            <div style="display:flex; gap:6px;">
              <button type="button" id="fc-ext-tm-start" style="flex:1; background:#16a34a; color:#fff; border:none; border-radius:8px; padding:9px; font-weight:700; font-size:12px; cursor:pointer;">▶️ নতুন সার্ভে শুরু</button>
              <button type="button" id="fc-ext-tm-end" style="flex:1; background:#dc2626; color:#fff; border:none; border-radius:8px; padding:9px; font-weight:700; font-size:12px; cursor:pointer;">⏹️ শেষ ও সেভ</button>
            </div>
            <div id="fc-ext-tm-stats" style="font-size:11.5px; font-weight:700; color:#1e3a8a;">⏳ ডাটাবেস হিসাব লোড হচ্ছে...</div>
            <div id="fc-ext-tm-list" style="display:flex; flex-direction:column; gap:5px;"></div>
          </div>
        </div>
      `;
      document.body.appendChild(tm);
      tm.querySelector('#fc-ext-tm-close').onclick = () => { tm.style.display = 'none'; };
      tm.onclick = (e) => { if (e.target === tm) tm.style.display = 'none'; };
      tm.querySelector('#fc-ext-tm-start').onclick = () => {
        startPortalSurveyTimer({ familyId: scrapeFamilyId() || '', startReason: 'manual_start' });
        showToast('⏱️ নতুন সার্ভে টাইমার শুরু হয়েছে!');
        updateExtTimerBadgeUI();
      };
      tm.querySelector('#fc-ext-tm-end').onclick = async () => {
        const done = await endPortalSurveyTimer('manual_end');
        if (done) {
          showToast(`✅ জরিপ শেষ: ${done.durationLabel} (ডাটাবেসে সেভ)`);
          loadExtTimerModalList();
        }
      };
    }
    tm.style.display = 'flex';
    updateExtTimerBadgeUI();
    loadExtTimerModalList();
  }

  async function loadExtTimerModalList() {
    const statsEl = document.getElementById('fc-ext-tm-stats');
    const listEl = document.getElementById('fc-ext-tm-list');
    if (!statsEl || !listEl) return;
    let localArr = [];
    try {
      const r = JSON.parse(localStorage.getItem(PORTAL_TIMER_HISTORY_KEY) || '[]');
      if (Array.isArray(r)) localArr = r;
    } catch (_) {}
    let remoteArr = [];
    // 1. Primary: Edge API /api/survey-timer (authenticated room session only)
    const timerHistHdrs = typeof getExtApiHeaders === 'function' ? getExtApiHeaders(roomCode) : {};
    if (timerHistHdrs['x-device-session']) {
      for (const apiUrl of [EDGE_SURVEY_TIMER_API]) {
        try {
          const r = await fetch(`${apiUrl}?limit=100`, { cache: 'no-store', headers: timerHistHdrs }).catch(() => null);
          if (r && r.ok) {
            const j = await r.json().catch(() => ({}));
            if (Array.isArray(j.timers) && j.timers.length > 0) {
              remoteArr = j.timers;
              break;
            }
          }
        } catch (_) {}
      }
    }
    const merged = new Map();
    for (const x of [...localArr, ...remoteArr]) {
      if (x && x.sessionId) merged.set(x.sessionId, x);
    }
    const items = Array.from(merged.values()).sort((a, b) => (b.endedAtMs || 0) - (a.endedAtMs || 0));
    if (items.length === 0) {
      statsEl.textContent = '📊 এখনো কোনো সার্ভের সময় ডাটাবেসে নেই';
      listEl.innerHTML = '';
      return;
    }
    const avg = Math.round(items.reduce((a, b) => a + (Number(b.durationSec) || 0), 0) / items.length);
    statsEl.textContent = `📊 মোট ${toBnDigits(items.length)}টি সার্ভে • গড় সময়: ${formatPortalTimerDurationLabel(avg)}`;
    listEl.innerHTML = items.slice(0, 15).map((t) => {
      const who = t.applicantName || t.familyId || t.docId || 'সার্ভে';
      const dur = t.durationLabel || formatPortalTimerDurationLabel(t.durationSec || 0);
      return `<div style="display:flex; justify-content:space-between; align-items:center; padding:6px 8px; border-radius:7px; background:#f8fafc; border:1px solid #e2e8f0; font-size:11.5px;"><span>👤 <b>${escapeHtml(who)}</b> <small style="color:#64748b;">(${escapeHtml(t.source || '')})</small></span><b style="color:#0369a1;">⏱️ ${escapeHtml(dur)}</b></div>`;
    }).join('');
  }

  attachPortalSubmitTimerHooks();
  flushPendingPortalTimers();
  startPortalTimerTicker();
  updateExtTimerBadgeUI();

  // ==========================================================================
  // 📥 APPLICATIONS QUEUE TOP BAR & ZERO-MISMATCH LOCK ENGINE (Extension Parity)
  // ==========================================================================
  const EXT_APPS_API_BASES = [
    'https://familycard-10n.pages.dev/api/v2/applications'
  ];
  const EXT_COLLECTORS_API_BASES = [
    'https://familycard-10n.pages.dev/api/v2/collectors'
  ];
  const EXT_ACTIVE_APP_SESSION_KEY = 'fc_bm_active_locked_app_v1';
  const EXT_PENDING_SUBMITTED_KEY = 'fc_bm_pending_submitted_apps_v1';

  let extTopQueueApps = [];
  let extTopQueueSummary = null;
  let extTopQueueFilter = 'queued';
  let extTopQueueSearch = '';
  let extTopQueueCollapsed = localStorage.getItem('fc_top_queue_collapsed') === '1';
  let activeLockedApp = safeJsonParse(sessionStorage.getItem(EXT_ACTIVE_APP_SESSION_KEY), null);
  let activeLockedMedia = null;
  let activeMediaFetchAttempted = {};
  let activeAppMismatchMsg = '';
  let isApplyingActiveStep = false;
  let activeStepDoneFlags = {};
  let extQueueFetchSeq = 0;
  let isSelectingExtApp = false;
  let isCompletingExtApp = false;
  let isFlushingExtSubmitted = false;

  function saveExtActiveLockedApp(appObj) {
    activeLockedApp = appObj || null;
    try {
      if (appObj) sessionStorage.setItem(EXT_ACTIVE_APP_SESSION_KEY, JSON.stringify(appObj));
      else sessionStorage.removeItem(EXT_ACTIVE_APP_SESSION_KEY);
    } catch (_) {}
  }

  function getExtApiHeaders(targetRoomRaw = roomCode) {
    const targetRoom = normalizeRoomCode(targetRoomRaw || localStorage.getItem('fc_room_code') || 'FC-101');
    const headers = { 'x-fc-room': targetRoom, 'x-fc-client': 'extension' };
    try {
      // Purge any legacy raw room access token; only valid 8-hour revocable device sessions are allowed
      if (localStorage.getItem(`fc_bm_room_token_v1:${targetRoom}`)) {
        localStorage.removeItem(`fc_bm_room_token_v1:${targetRoom}`);
      }
      const saved = JSON.parse(localStorage.getItem(`fc_device_session_v1:${targetRoom}`) || 'null');
      if (saved && saved.token && Number(saved.expiresAtMs || 0) > Date.now() && normalizeRoomCode(saved.room) === targetRoom) {
        headers['x-device-session'] = saved.token;
        return headers;
      }
      if (saved) localStorage.removeItem(`fc_device_session_v1:${targetRoom}`);
    } catch (_) {}
    return headers;
  }

  function saveExtDeviceSession(targetRoomRaw, session) {
    const targetRoom = normalizeRoomCode(targetRoomRaw || roomCode || 'FC-101');
    if (!session || !session.token) return;
    try {
      localStorage.setItem(`fc_device_session_v1:${targetRoom}`, JSON.stringify({
        token: session.token,
        room: targetRoom,
        expiresAtMs: Number(session.expiresAtMs || (Date.now() + 8 * 3600 * 1000))
      }));
    } catch (_) {}
  }

  async function fetchExtApi(url, options = {}, targetRoomRaw = roomCode) {
    const hdrs = getExtApiHeaders(targetRoomRaw);
    if (!hdrs['x-device-session']) {
      return { ok: false, status: 401, json: async () => ({ success: false, error: 'Unauthorized' }) };
    }
    const mergedHeaders = { ...hdrs, ...(options.headers || {}) };
    const res = await fetch(url, { ...options, headers: mergedHeaders });
    if (res.status === 401 || res.status === 403) {
      extApiAuthBlockedRoom = normalizeRoomCode(targetRoomRaw || roomCode || 'FC-101');
      if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
    }
    return res;
  }

  function handleExtRoomCodeChanged(nextRoomRaw) {
    const nextRoom = normalizeRoomCode(nextRoomRaw || 'FC-101');
    roomCode = nextRoom;
    try { localStorage.setItem('fc_room_code', roomCode); } catch (_) {}
    const roomEl = document.getElementById('fc-ui-room');
    if (roomEl) roomEl.textContent = roomCode;
    const chatRoomInp = document.getElementById('fc-chat-room-input');
    if (chatRoomInp) chatRoomInp.value = roomCode;
    roomMsgMap.clear();
    lastRoomMetaSig = '';
    lastRoomClearedMs = 0;
    roomBootstrapped = false;
    roomUnreadCount = 0;
    pendingReplyMsg = null;
    extTopQueueApps = [];
    extPortalAllAppsCache = { apps: [], room: '', fetchedAtMs: 0 };
    extPortalHousesCache = { houses: [], cards: [], room: '', fetchedAtMs: 0 };
    if (typeof resetExtApiCircuitBreaker === 'function') resetExtApiCircuitBreaker();
    if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
    if (typeof updateChatBadge === 'function') updateChatBadge();
    if (typeof renderChatFeed === 'function') renderChatFeed();
    if (typeof renderExtTopQueueBar === 'function') renderExtTopQueueBar();
    if (socket && socket.connected) {
      socket.emit('join-room', { room: roomCode, clientName: myDeviceName, clientType: 'extension' });
    }
    if (isExtRoomFeatureAuthorized(roomCode)) {
      if (typeof fetchRoomMessages === 'function') fetchRoomMessages(true);
      if (typeof fetchExtTopQueueApplications === 'function') fetchExtTopQueueApplications(true);
      if (typeof enhanceExtPortalApplicationsTable === 'function') enhanceExtPortalApplicationsTable(true);
      if (typeof enhanceExtNotListedDialog === 'function') enhanceExtNotListedDialog();
    }
  }

  async function promptAndRedeemExtPairingCode() {
    const curRoom = normalizeRoomCode(roomCode || 'FC-101');
    const rawInput = window.prompt(
      `🔑 রুম ${curRoom}-এর ১২-অক্ষরের পেয়ারিং কোড অথবা কোঅর্ডিনেটর অ্যাক্সেস টোকেন দিন:`,
      ''
    );
    const val = String(rawInput || '').trim();
    if (!val) return false;
    const pairingBase = 'https://familycard-10n.pages.dev/api/pairing-code';
    try {
      let res;
      if (/^[A-Za-z0-9]{6,16}$/.test(val) && !val.includes('-') && !val.includes('_')) {
        res = await fetch(`${pairingBase}?code=${encodeURIComponent(val.toUpperCase())}`, { cache: 'no-store' });
        if (!res.ok) {
          const mintRes = await fetch(pairingBase, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-fc-room': curRoom, 'x-collector-token': val },
            body: JSON.stringify({ room: curRoom, collectorName: myDeviceName })
          });
          const mj = await mintRes.json().catch(() => null);
          if (mintRes.ok && mj?.code) {
            res = await fetch(`${pairingBase}?code=${encodeURIComponent(mj.code)}`, { cache: 'no-store' });
          }
        }
      } else {
        const mintRes = await fetch(pairingBase, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-fc-room': curRoom, 'x-collector-token': val },
          body: JSON.stringify({ room: curRoom, collectorName: myDeviceName })
        });
        const mj = await mintRes.json().catch(() => null);
        if (!mintRes.ok || !mj?.code) {
          showToast(`❌ পেয়ারিং ব্যর্থ: ${mj?.error || 'টোকেন সঠিক নয়'}`);
          return false;
        }
        res = await fetch(`${pairingBase}?code=${encodeURIComponent(mj.code)}`, { cache: 'no-store' });
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.sessionToken) {
        showToast(`❌ পেয়ারিং ব্যর্থ: ${data?.error || 'কোড/টোকেন সঠিক নয় বা মেয়াদ শেষ'}`);
        return false;
      }
      const pairedRoom = normalizeRoomCode(data.room || curRoom);
      saveExtDeviceSession(pairedRoom, { token: data.sessionToken, expiresAtMs: data.expiresAtMs });
      if (typeof resetExtApiCircuitBreaker === 'function') resetExtApiCircuitBreaker();
      if (pairedRoom !== roomCode) {
        handleExtRoomCodeChanged(pairedRoom);
      } else {
        syncExtUnauthorizedUiVisibility();
        fetchRoomMessages(true);
        fetchExtTopQueueApplications(true);
        enhanceExtPortalApplicationsTable(true);
        enhanceExtNotListedDialog();
      }
      showToast(`✅ রুম ${pairedRoom} নিরাপদে পেয়ার হয়েছে (৮ ঘণ্টা)!`);
      return true;
    } catch (err) {
      showToast(`❌ নেটওয়ার্ক ত্রুটি: ${err?.message || 'সংযোগ ব্যর্থ'}`);
      return false;
    }
  }

  const extEtagCache = new Map();
  const extOriginCooldowns = new Map();
  const extSyncMuxChan = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('fc_ext_sync_mux_v1') : null;
  if (extSyncMuxChan) {
    extSyncMuxChan.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || msg.sender === myClientId) return;
      if (msg.type === 'room_meta' && msg.room === roomCode && msg.meta) {
        if (msg.meta.remoteConfig && typeof applyExtRemoteAdminConfig === 'function') {
          applyExtRemoteAdminConfig(msg.meta.remoteConfig);
        }
      }
    };
  }

  function getExtApiBases(apiPath = '/api/v2/applications') {
    const list = [];
    const srv = String(serverUrl || '').trim().replace(/\/+$/, '');
    const isHttpsPage = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    const isSafeUrl = srv && (/^https:\/\//i.test(srv) || (!isHttpsPage && /^http:\/\//i.test(srv)) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(srv));
    if (isSafeUrl) list.push(`${srv}${apiPath}`);
    const edge = `https://familycard-10n.pages.dev${apiPath}`;
    if (!list.includes(edge)) list.push(edge);
    try {
      const mirrors = localStorage.getItem('fc_edge_mirrors') || '';
      mirrors.split(/[\s,;]+/).forEach((u) => {
        const clean = u.trim().replace(/\/+$/, '');
        if (/^https:\/\/[a-z0-9.-]+/i.test(clean)) {
          const ep = `${clean}${apiPath}`;
          if (!list.includes(ep)) list.push(ep);
        }
      });
    } catch (_) {}
    const now = Date.now();
    const healthy = list.filter((ep) => (extOriginCooldowns.get(ep) || 0) <= now);
    return healthy.length ? healthy : list;
  }

  async function callExtAppsApi(pathSuffix = '', fetchOpts = {}) {
    const authHeaders = getExtApiHeaders(roomCode);
    if (!authHeaders['x-device-session']) {
      return { ok: false, status: 401, json: { success: false, error: 'Unauthorized' } };
    }
    const method = String(fetchOpts.method || 'GET').toUpperCase();
    const etagKey = `apps|${roomCode}|${pathSuffix}`;
    const cachedEtag = method === 'GET' ? extEtagCache.get(etagKey) : null;
    let lastResp = null;
    const bases = getExtApiBases('/api/v2/applications');
    for (const base of bases) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tm = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
      try {
        const headers = { ...(fetchOpts.headers || {}), ...authHeaders };
        if (cachedEtag && cachedEtag.etag && !headers['If-None-Match']) {
          headers['If-None-Match'] = cachedEtag.etag;
        }
        const res = await fetch(`${base}${pathSuffix}`, { cache: 'no-store', ...fetchOpts, headers, ...(ctrl ? { signal: ctrl.signal } : {}) });
        if (tm) clearTimeout(tm);
        if (res.status === 304 && cachedEtag) {
          return { ok: true, status: 200, notModified: true, json: cachedEtag.json };
        }
        if (res.status === 405 || res.status === 429 || res.status === 404 || res.status >= 500) {
          if (res.status === 405 || res.status === 429 || res.status >= 502) {
            extOriginCooldowns.set(base, Date.now() + 300000);
          }
          const j5 = await res.json().catch(() => null);
          lastResp = { ok: false, status: res.status, json: j5 };
          continue;
        }
        const json = await res.json().catch(() => null);
        const respEtag = res.headers?.get?.('ETag') || '';
        if (method === 'GET' && res.ok && respEtag && json) {
          if (extEtagCache.size > 80) {
            const oldest = extEtagCache.keys().next().value;
            if (oldest) extEtagCache.delete(oldest);
          }
          extEtagCache.set(etagKey, { etag: respEtag, json, atMs: Date.now() });
        }
        if (json) return { ok: res.ok, status: res.status, json };
      } catch (_) {
        if (tm) clearTimeout(tm);
      }
    }
    return lastResp;
  }

  async function callExtHousesApi(pathSuffix = '', fetchOpts = {}) {
    const authHeaders = getExtApiHeaders(roomCode);
    if (!authHeaders['x-device-session']) {
      return { ok: false, status: 401, json: { success: false, error: 'Unauthorized' } };
    }
    const method = String(fetchOpts.method || 'GET').toUpperCase();
    const etagKey = `houses|${roomCode}|${pathSuffix}`;
    const cachedEtag = method === 'GET' ? extEtagCache.get(etagKey) : null;
    let lastResp = null;
    const bases = getExtApiBases('/api/v2/houses');
    for (const base of bases) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tm = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
      try {
        const headers = { ...(fetchOpts.headers || {}), ...authHeaders };
        if (cachedEtag && cachedEtag.etag && !headers['If-None-Match']) {
          headers['If-None-Match'] = cachedEtag.etag;
        }
        const res = await fetch(`${base}${pathSuffix}`, { cache: 'no-store', ...fetchOpts, headers, ...(ctrl ? { signal: ctrl.signal } : {}) });
        if (tm) clearTimeout(tm);
        if (res.status === 304 && cachedEtag) {
          return { ok: true, status: 200, notModified: true, json: cachedEtag.json };
        }
        if (res.status === 405 || res.status === 429 || res.status === 404 || res.status >= 500) {
          if (res.status === 405 || res.status === 429 || res.status >= 502) {
            extOriginCooldowns.set(base, Date.now() + 300000);
          }
          const j5 = await res.json().catch(() => null);
          lastResp = { ok: false, status: res.status, json: j5 };
          continue;
        }
        const json = await res.json().catch(() => null);
        const respEtag = res.headers?.get?.('ETag') || '';
        if (method === 'GET' && res.ok && respEtag && json) {
          extEtagCache.set(etagKey, { etag: respEtag, json, atMs: Date.now() });
        }
        if (json) return { ok: res.ok, status: res.status, json };
      } catch (_) {
        if (tm) clearTimeout(tm);
      }
    }
    return lastResp;
  }

  function queueExtPendingSubmittedApp(item) {
    if (!item || !item.appId) return;
    try {
      const arr = safeJsonParse(localStorage.getItem(EXT_PENDING_SUBMITTED_KEY), []);
      const next = (Array.isArray(arr) ? arr : []).filter((x) => x && x.appId !== item.appId);
      next.push({ ...item, ts: item.ts || Date.now() });
      localStorage.setItem(EXT_PENDING_SUBMITTED_KEY, JSON.stringify(next.slice(-30)));
    } catch (_) {}
  }

  async function flushExtPendingSubmittedApps() {
    if (isFlushingExtSubmitted || navigator.onLine === false) return;
    isFlushingExtSubmitted = true;
    try {
      const arr = safeJsonParse(localStorage.getItem(EXT_PENDING_SUBMITTED_KEY), []);
      if (!Array.isArray(arr) || arr.length === 0) return;
      const remaining = [];
      for (const item of arr) {
        if (!item || !item.appId) continue;
        const r = await callExtAppsApi('', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'submitted', appId: item.appId, govFamilyId: item.govFamilyId || '', reason: item.reason || 'retry_submitted' })
        }).catch(() => null);
        if (!r || (!r.ok && r.status !== 404 && r.status !== 400)) remaining.push(item);
      }
      localStorage.setItem(EXT_PENDING_SUBMITTED_KEY, JSON.stringify(remaining));
    } catch (_) {}
    finally {
      isFlushingExtSubmitted = false;
    }
  }

  function buildNormalizedStepDataFromExtApp(app) {
    if (!app) return null;
    const p = app.payload || {};
    const s1 = p.step1 || {};
    const s2 = p.step2 || {};
    return normalizeApplicantPayload({
      family_id: app.govFamilyId || '',
      doc_type: s1.docType || app.docType || 'nid',
      doc_number: s1.docNumber || app.canonicalDocNumber || '',
      nid_number: (s1.docType || app.docType) !== 'birth_certificate' ? (s1.docNumber || app.canonicalDocNumber || '') : '',
      birth_reg_no: (s1.docType || app.docType) === 'birth_certificate' ? (s1.docNumber || app.canonicalDocNumber || '') : '',
      dob: s1.dob || app.dob || '',
      gender: s1.gender || 'নারী',
      name_bn: s2.nameBn || app.applicantNameBn || '',
      name_en: s2.nameEn || app.applicantNameEn || '',
      father_name_bn: s2.fatherBn || '',
      father_name_en: s2.fatherEn || '',
      mother_name_bn: s2.motherBn || '',
      mother_name_en: s2.motherEn || '',
      spouse_name_bn: s2.spouseBn || '',
      spouse_name_en: s2.spouseEn || '',
      marital_status: s2.maritalStatus || 'বিবাহিত',
      religion: s2.religion || 'ইসলাম',
      mobile_number: s2.mobile || app.mobileNumber || ''
    });
  }

  function injectExtTopQueueBar() {
    if (document.getElementById('fc-ext-top-queue-bar') || document.querySelector('.fc-tq-head')) return;
    const style = document.createElement('style');
    style.textContent = `
      #fc-ext-top-queue-bar {
        position: fixed; top: 64px; right: 12px; z-index: 9999996;
        width: 296px; max-width: calc(100vw - 24px); max-height: calc(100vh - 160px);
        overflow-y: auto; border-radius: 14px;
        background: linear-gradient(135deg, #0b1e3b 0%, #1c3b68 62%, #0f4c5c 100%);
        color: #fff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Bengali", sans-serif;
        box-shadow: 0 10px 28px rgba(11, 30, 59, 0.38);
        border: 1.5px solid #2dd4bf; padding: 8px 10px; font-size: 11.5px;
      }
      #fc-ext-top-queue-bar.collapsed { width: auto; padding: 6px 10px; }
      #fc-ext-top-queue-bar.collapsed .fc-etq-body { display: none; }
      .fc-etq-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
      .fc-etq-body { margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
      .fc-etq-chips { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; max-height: 210px; overflow-y: auto; }
      .fc-etq-chip {
        display: inline-flex; align-items: center; gap: 5px;
        background: rgba(255,255,255,0.12); border: 1.5px solid rgba(94,234,212,0.52);
        color: #fff; border-radius: 999px; padding: 4px 9px; font-size: 11px; font-weight: 700; cursor: pointer;
      }
      .fc-etq-chip.active { background: #10b981; border-color: #a7f3d0; color: #052e16; }
      .fc-etq-chip.inprog { border-color: #fcd34d; background: rgba(245,158,11,0.28); }
      .fc-etq-btn {
        border: 1px solid rgba(255,255,255,0.28); background: rgba(255,255,255,0.14);
        color: #fff; border-radius: 6px; padding: 3px 7px; font-size: 10.5px; font-weight: 700; cursor: pointer;
      }
      .fc-etq-btn.primary { background: #0d9488; border-color: #2dd4bf; }
      .fc-etq-btn.warn { background: #d97706; border-color: #fcd34d; }
      .fc-etq-btn.danger { background: #dc2626; border-color: #fca5a5; }
      .fc-etq-active-strip {
        background: rgba(22, 163, 74, 0.24); border: 1px solid #86efac;
        border-radius: 8px; padding: 6px 8px; display: flex; flex-direction: column; gap: 6px;
      }
      .fc-etq-mismatch {
        background: #991b1b; border: 1.5px solid #fca5a5; color: #fff;
        border-radius: 8px; padding: 6px 9px; font-weight: 800; font-size: 11.5px;
      }
    `;
    (document.head || document.documentElement).appendChild(style);

    const bar = document.createElement('div');
    bar.id = 'fc-ext-top-queue-bar';
    if (extTopQueueCollapsed) bar.classList.add('collapsed');
    bar.innerHTML = `
      <div class="fc-etq-head">
        <div style="display:flex; align-items:center; gap:5px; font-weight:800; font-size:12px;">
          <span>📥 নতুন আবেদন কিউ</span>
          <span id="fc-etq-count-pill" style="background:#38bdf8; color:#0f172a; padding:1px 7px; border-radius:999px; font-size:10.5px; font-weight:800;">০</span>
          <span id="fc-etq-mini" style="font-size:10.5px; color:#bbf7d0;"></span>
        </div>
        <div style="display:flex; align-items:center; gap:4px; flex-wrap:wrap;">
          <button type="button" class="fc-etq-btn" data-etq-filter="not_submitted_18" title="সার্ভারে আছে কিন্তু এখনো জমা হয়নি (বৈধ NID ও ১৮+ বয়স + লোকেশন)">⏳ জমা বাকি (১৮+)</button>
          <button type="button" class="fc-etq-btn" data-etq-filter="queued">⏳ নতুন</button>
          <button type="button" class="fc-etq-btn" data-etq-filter="in_progress">✍️ চলমান</button>
          <button type="button" class="fc-etq-btn" data-etq-filter="all">সব</button>
          <input type="text" id="fc-etq-search" placeholder="নাম/NID" style="width:76px; padding:2px 5px; border-radius:6px; border:1px solid rgba(255,255,255,0.3); background:rgba(15,23,42,0.55); color:#fff; font-size:10.5px;">
          <button type="button" id="fc-etq-refresh" class="fc-etq-btn">🔄</button>
          <button type="button" id="fc-etq-toggle" class="fc-etq-btn">${extTopQueueCollapsed ? '◀ খুলুন' : '▶ ছোট'}</button>
        </div>
      </div>
      <div class="fc-etq-body">
        <div id="fc-etq-active-banner" style="display:none;"></div>
        <div id="fc-etq-mismatch-banner" class="fc-etq-mismatch" style="display:none;"></div>
        <div id="fc-etq-chips" class="fc-etq-chips">⏳ আবেদন তালিকা লোড হচ্ছে...</div>
      </div>
    `;
    document.body.appendChild(bar);
    if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();

    bar.querySelector('#fc-etq-toggle').addEventListener('click', () => {
      extTopQueueCollapsed = !extTopQueueCollapsed;
      bar.classList.toggle('collapsed', extTopQueueCollapsed);
      localStorage.setItem('fc_top_queue_collapsed', extTopQueueCollapsed ? '1' : '0');
      bar.querySelector('#fc-etq-toggle').textContent = extTopQueueCollapsed ? '◀ খুলুন' : '▶ ছোট';
      if (!extTopQueueCollapsed && (!extQueueFullFetchedAtMs || (Date.now() - extQueueFullFetchedAtMs) > 120000)) {
        fetchExtTopQueueApplications(false, { wantList: true });
      }
    });
    bar.querySelector('#fc-etq-refresh').addEventListener('click', () => fetchExtTopQueueApplications(true));
    bar.querySelector('#fc-etq-search').addEventListener('input', (e) => {
      extTopQueueSearch = String(e.target.value || '').trim().toLowerCase();
      renderExtTopQueueBar();
    });
    bar.querySelectorAll('[data-etq-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextF = btn.getAttribute('data-etq-filter') || 'queued';
        if (nextF === 'not_submitted_18' && typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(roomCode)) return;
        extTopQueueFilter = nextF;
        if (extTopQueueFilter === 'not_submitted_18' && typeof fetchExtPortalTableServerData === 'function') {
          fetchExtPortalTableServerData(false).then(() => renderExtTopQueueBar()).catch(() => {});
        }
        renderExtTopQueueBar();
      });
    });
    bar.querySelector('#fc-etq-chips').addEventListener('click', (e) => {
      const openNsBtn = e.target.closest('[data-etq-open-ns18]');
      if (openNsBtn) { e.preventDefault(); e.stopPropagation(); if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(roomCode)) return; if (typeof openExtNotSubmitted18PlusModal === 'function') openExtNotSubmitted18PlusModal(); return; }
      if (e.target.closest('a[data-etq-map]')) { e.stopPropagation(); return; }
      const chip = e.target.closest('[data-etq-appid]');
      if (!chip) return;
      selectAndClaimExtApplication(chip.getAttribute('data-etq-appid'));
    });
  }

  function clearExtActiveLockedApp() {
    saveExtActiveLockedApp(null);
    activeLockedMedia = null;
    activeMediaFetchAttempted = {};
    activeAppMismatchMsg = '';
    activeStepDoneFlags = {};
    if (typeof resetActiveSurveyState === 'function') resetActiveSurveyState('queue_clear');
    renderExtTopQueueBar();
  }

  function renderExtTopQueueBar() {
    if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
    const bar = document.getElementById('fc-ext-top-queue-bar');
    if (!bar) return;
    const countPill = bar.querySelector('#fc-etq-count-pill');
    const miniEl = bar.querySelector('#fc-etq-mini');
    const activeBanner = bar.querySelector('#fc-etq-active-banner');
    const mismatchBanner = bar.querySelector('#fc-etq-mismatch-banner');
    const chipsWrap = bar.querySelector('#fc-etq-chips');

    const extFeatAuth = typeof isExtRoomFeatureAuthorized !== 'function' || isExtRoomFeatureAuthorized(roomCode);
    if (!extFeatAuth && extTopQueueFilter === 'not_submitted_18') extTopQueueFilter = 'queued';
    const queuedCount = extTopQueueApps.filter((a) => a.queueStatus === 'queued').length;
    if (countPill) countPill.textContent = toBnDigits(queuedCount);
    bar.querySelectorAll('[data-etq-filter]').forEach((b) => {
      const fk = b.getAttribute('data-etq-filter');
      if (fk === 'not_submitted_18') b.style.display = extFeatAuth ? '' : 'none';
      b.classList.toggle('primary', fk === extTopQueueFilter);
    });

    if (activeLockedApp) {
      const colLabel = escapeHtml(activeLockedApp.collectorName || 'সহকারী');
      if (miniEl) miniEl.textContent = `🔒 ${activeLockedApp.applicantNameBn || activeLockedApp.canonicalDocNumber}`;
      if (activeBanner) {
        activeBanner.style.display = 'flex';
        activeBanner.className = 'fc-etq-active-strip';
        const sig = `${activeLockedApp.appId}|${activeLockedApp.govFamilyId || ''}|${activeLockedApp.collectorName || ''}`;
        if (activeBanner.dataset.lastSig !== sig) {
          activeBanner.dataset.lastSig = sig;
          activeBanner.innerHTML = `
            <div>🔒 <b>${escapeHtml(activeLockedApp.applicantNameBn || 'নাম নেই')}</b> • ${escapeHtml(activeLockedApp.canonicalDocNumber)} • ${colLabel}${activeLockedApp.govFamilyId ? ` • Gov ID: <b>${escapeHtml(activeLockedApp.govFamilyId)}</b>` : ''}</div>
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
              <button type="button" id="fc-etq-btn-refill" class="fc-etq-btn primary">⚡ বর্তমান ধাপ ফিল</button>
              <button type="button" id="fc-etq-btn-done" class="fc-etq-btn primary">✅ সাবমিট সম্পন্ন</button>
              <button type="button" id="fc-etq-btn-fix" class="fc-etq-btn warn">⚠️ ফেরত</button>
              <button type="button" id="fc-etq-btn-unlock" class="fc-etq-btn danger">✕ আনলক</button>
            </div>
          `;
          activeBanner.querySelector('#fc-etq-btn-refill').onclick = () => {
            activeStepDoneFlags = {};
            window.__fcStep1FilledKey = '';
            applyExtActiveAppForVisibleTabs(true);
          };
          activeBanner.querySelector('#fc-etq-btn-done').onclick = () => completeExtActiveLockedApp('manual_ext_bar');
          activeBanner.querySelector('#fc-etq-btn-fix').onclick = async () => {
            const rawCol = activeLockedApp.collectorName || 'সহকারী';
            const note = prompt(`সংশোধনের কারণ লিখুন (${rawCol}-এর ফোনে দেখাবে):`, 'তথ্য/NID যাচাই করুন');
            if (note === null) return;
            const fixRes = await callExtAppsApi('', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'needs_fix', appId: activeLockedApp.appId, fixNote: note })
            });
            if (!fixRes || !fixRes.ok) {
              showToast(`❌ ফেরত পাঠানো ব্যর্থ (${fixRes?.json?.error || fixRes?.status || 'নেটওয়ার্ক ত্রুটি'})`);
              return;
            }
            const nm = activeLockedApp.applicantNameBn || activeLockedApp.canonicalDocNumber;
            clearExtActiveLockedApp();
            fetchExtTopQueueApplications(true);
            showToast(`⚠️ "${nm}" সংশোধনের জন্য ${rawCol}-এর কাছে ফেরত পাঠানো হয়েছে!`);
          };
          activeBanner.querySelector('#fc-etq-btn-unlock').onclick = async () => {
            const relRes = await callExtAppsApi('', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'release', appId: activeLockedApp.appId })
            });
            if (!relRes || !relRes.ok) {
              showToast(`❌ আনলক সার্ভার সিঙ্ক ব্যর্থ (${relRes?.json?.error || relRes?.status || 'নেটওয়ার্ক ত্রুটি'})`);
              return;
            }
            clearExtActiveLockedApp();
            fetchExtTopQueueApplications(true);
            showToast('🔓 আবেদন আনলক করা হয়েছে');
          };
        }
      }
    } else {
      if (miniEl) miniEl.textContent = '';
      if (activeBanner) {
        activeBanner.style.display = 'none';
        delete activeBanner.dataset.lastSig;
      }
    }

    if (mismatchBanner) {
      mismatchBanner.style.display = activeAppMismatchMsg ? 'block' : 'none';
      if (activeAppMismatchMsg) mismatchBanner.textContent = activeAppMismatchMsg;
    }

    const qNorm = normalizeDigits(extTopQueueSearch);
    if (extTopQueueFilter === 'not_submitted_18' && chipsWrap && typeof collectExtNotSubmitted18PlusApps === 'function') {
      const nsItems = collectExtNotSubmitted18PlusApps().filter((it) => {
        if (!qNorm) return true;
        return normalizeDigits(`${it.nameBn} ${it.nameEn} ${it.nid} ${it.addressLine} ${it.mobile} ${it.collectorName}`).toLowerCase().includes(qNorm);
      });
      const nsHtml = `<button type="button" class="fc-etq-btn primary" data-etq-open-ns18="1">📋 পূর্ণ তালিকা ও লোকেশন (${toBnDigits(nsItems.length)})</button>` +
        (nsItems.length === 0
          ? `<span style="opacity:0.8;">🎉 জমা বাকি কোনো ১৮+ বৈধ NID নেই।</span>`
          : nsItems.slice(0, 30).map((it) => {
            const loc = it.addressLine || (it.hasLocation ? `${it.lat.toFixed(4)},${it.lng.toFixed(4)}` : 'লোকেশন নেই');
            return `<button type="button" class="fc-etq-chip" data-etq-appid="${escapeHtml(it.appId)}" title="NID: ${escapeHtml(it.nid)} • ${escapeHtml(loc)}"><span>⏳</span><span><b>${escapeHtml(it.nameBn || it.nameEn)}</b> (${it.age !== null ? toBnDigits(it.age) : '১৮+'})</span><span style="font-family:monospace;">${escapeHtml(it.nid)}</span><span style="color:#fde68a;">📍 ${escapeHtml(loc)}</span>${it.hasLocation ? `<a href="${escapeHtml(it.mapsUrl)}" target="_blank" rel="noopener noreferrer" data-etq-map="1" style="color:#7dd3fc;">🗺️</a>` : ''}</button>`;
          }).join(''));
      if (chipsWrap.dataset.lastHtml !== nsHtml) {
        chipsWrap.dataset.lastHtml = nsHtml;
        chipsWrap.innerHTML = nsHtml;
      }
      return;
    }
    const list = extTopQueueApps.filter((a) => {
      if (extTopQueueFilter !== 'all' && a.queueStatus !== extTopQueueFilter) return false;
      if (!qNorm) return true;
      return normalizeDigits(`${a.applicantNameBn} ${a.canonicalDocNumber} ${a.collectorName} ${a.mobileNumber}`).toLowerCase().includes(qNorm);
    });
    if (!chipsWrap) return;
    const html = list.length === 0
      ? `<span style="opacity:0.8;">এই তালিকায় কোনো আবেদন নেই (${escapeHtml(extTopQueueFilter)})।</span>`
      : list.slice(0, 30).map((a) => {
        const isCur = activeLockedApp && activeLockedApp.appId === a.appId;
        const cls = isCur ? 'active' : (a.queueStatus === 'in_progress' ? 'inprog' : '');
        const icon = isCur ? '🔒' : (a.queueStatus === 'submitted' ? '✅' : (a.queueStatus === 'in_progress' ? '✍️' : '🪪'));
        return `<button type="button" class="fc-etq-chip ${cls}" data-etq-appid="${escapeHtml(a.appId)}"><span>${icon}</span><span>${escapeHtml(a.applicantNameBn || 'নাম নেই')}</span><span style="opacity:0.9; font-family:monospace;">(${escapeHtml(a.canonicalDocNumber || '-')})</span></button>`;
      }).join('');
    if (chipsWrap.dataset.lastHtml !== html) {
      chipsWrap.dataset.lastHtml = html;
      chipsWrap.innerHTML = html;
    }
  }

  let extQueueLastFetchedAtMs = 0;
  let extQueueFullFetchedAtMs = 0;
  async function fetchExtTopQueueApplications(forceRefresh = false, opts = {}) {
    if (document.hidden && !forceRefresh) return;
    if (isExtApiPausedForRoom(roomCode, forceRefresh)) return;
    const nowMs = Date.now();
    const wantList = Boolean(opts?.wantList || forceRefresh || !extTopQueueCollapsed);
    if (!forceRefresh && !wantList && extQueueLastFetchedAtMs > 0 && (nowMs - extQueueLastFetchedAtMs) < 120000) return;
    if (!forceRefresh && wantList && extQueueFullFetchedAtMs > 0 && (nowMs - extQueueFullFetchedAtMs) < 60000) return;
    flushExtPendingSubmittedApps().catch(() => {});
    const mySeq = ++extQueueFetchSeq;
    const targetRoom = roomCode;
    // Smart on-demand fetch: collapsed tray fetches tiny summaryOnly=1 badge counts; expanded tray fetches lite list
    const qs = wantList
      ? `?room=${encodeURIComponent(targetRoom)}&limit=150&lite=1`
      : `?room=${encodeURIComponent(targetRoom)}&summaryOnly=1`;
    const res = await callExtAppsApi(qs);
    if (mySeq !== extQueueFetchSeq || targetRoom !== roomCode) return;
    if (res && (res.status === 401 || res.status === 403)) {
      extApiAuthBlockedRoom = normalizeRoomCode(targetRoom);
      if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
      renderExtTopQueueBar();
      if (typeof enhanceExtPortalApplicationsTable === 'function') enhanceExtPortalApplicationsTable(true, { skipFetch: true });
      if (typeof enhanceExtNotListedDialog === 'function') enhanceExtNotListedDialog();
      return;
    }
    if (!res || res.status === 405 || res.status === 429 || (res.ok && !res.json)) {
      extApiQuotaBackoffUntilMs = Date.now() + 90000;
      return;
    }

    const reconcile = (appsList) => {
      if (!activeLockedApp || !activeLockedApp.appId || !Array.isArray(appsList)) return;
      const srv = appsList.find((x) => x && x.appId === activeLockedApp.appId);
      if (!srv) return;
      if (srv.queueStatus === 'submitted' || srv.queueStatus === 'needs_fix') {
        const nm = activeLockedApp.applicantNameBn || activeLockedApp.canonicalDocNumber;
        clearExtActiveLockedApp();
        showToast(srv.queueStatus === 'submitted'
          ? `✅ "${nm}" অন্য ডিভাইস থেকে সাবমিট সম্পন্ন হয়েছে`
          : `⚠️ "${nm}" সংশোধনের জন্য ফেরত পাঠানো হয়েছে`);
      } else if (srv.queueStatus === 'in_progress' && srv.claimedBy && srv.claimedBy !== myClientId) {
        const nm = activeLockedApp.applicantNameBn || activeLockedApp.canonicalDocNumber;
        clearExtActiveLockedApp();
        showToast(`🔒 "${nm}" অন্য অপারেটর (${srv.claimedBy}) লক করেছেন`);
      }
    };

    if (res && res.ok && res.json && Array.isArray(res.json.applications)) {
      extApiAuthBlockedRoom = '';
      extQueueLastFetchedAtMs = Date.now();
      if (!res.json.summaryOnly) {
        extQueueFullFetchedAtMs = extQueueLastFetchedAtMs;
        extTopQueueApps = res.json.applications;
      }
      if (res.json.summary) extTopQueueSummary = res.json.summary;
      reconcile(extTopQueueApps);
      renderExtTopQueueBar();
      if (typeof markExtPortalTableIndexDirty === 'function') markExtPortalTableIndexDirty();
      if (typeof enhanceExtPortalApplicationsTable === 'function') enhanceExtPortalApplicationsTable(false, { skipFetch: true });
      if (typeof enhanceExtNotListedDialog === 'function') enhanceExtNotListedDialog();
      return;
    }
  }

  function verifyExtPortalMatchesActiveApp() {
    if (!activeLockedApp) return true;
    const expectedDoc = normalizeDigits(activeLockedApp.canonicalDocNumber || '').replace(/[^0-9]/g, '');
    const curFid = scrapeFamilyId() || '';
    if (activeLockedApp.govFamilyId && curFid && curFid !== activeLockedApp.govFamilyId) {
      activeAppMismatchMsg = `🚫 মিসম্যাচ! পোর্টালের পরিবার আইডি (${curFid}) এবং লকড আবেদনের আইডি (${activeLockedApp.govFamilyId}) মিলছে না!`;
      renderExtTopQueueBar();
      return false;
    }
    let verifiedDocMatched = false;
    for (const t of ['0', '1']) {
      const p = document.querySelector(`[data-family-card-tab="${t}"]`);
      if (!p) continue;
      const entries = collectTabFieldEntries(p);
      const idEntry = findEntryByKeywords(entries, FC_FIELD_SPECS.docNid) || findEntryByKeywords(entries, FC_FIELD_SPECS.docBrc);
      const visDigits = normalizeDigits(idEntry?.value || '').replace(/[^0-9]/g, '');
      if (visDigits.length >= 10 && expectedDoc) {
        if (!docVariantsOverlap(visDigits, '', expectedDoc, activeLockedApp.dob || '')) {
          activeAppMismatchMsg = `🚫 মিসম্যাচ সতর্কতা! পোর্টালে থাকা NID (${visDigits}) এবং "${activeLockedApp.applicantNameBn}" (${expectedDoc}) এক নয়!`;
          renderExtTopQueueBar();
          return false;
        }
        verifiedDocMatched = true;
      }
    }
    if (curFid && !activeLockedApp.govFamilyId && (verifiedDocMatched || activeLockedApp._claimedOnEmptyFid === true)) {
      activeLockedApp.govFamilyId = curFid;
      saveExtActiveLockedApp(activeLockedApp);
      if (lastExtractedData) lastExtractedData.family_id = curFid;
      callExtAppsApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'link_family_id', appId: activeLockedApp.appId, govFamilyId: curFid })
      }).catch(() => {});
      renderExtTopQueueBar();
    }
    if (activeAppMismatchMsg) {
      activeAppMismatchMsg = '';
      renderExtTopQueueBar();
    }
    return true;
  }

  async function selectAndClaimExtApplication(appId) {
    if (!appId || isSelectingExtApp) return;
    isSelectingExtApp = true;
    showToast('⏳ আবেদন লোড ও লক করা হচ্ছে...');
    try {
      const previewApp = extTopQueueApps.find((x) => x.appId === appId) || null;
      const preClaimFid = scrapeFamilyId() || '';
      const fullRes = await callExtAppsApi(`?id=${encodeURIComponent(appId)}&includeMedia=1`);
      const appObj = fullRes?.json?.application || previewApp;
      if (!appObj) {
        showToast('❌ আবেদন ডাটা পাওয়া যায়নি!');
        return;
      }
      const claimRes = await callExtAppsApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'claim', appId, claimedBy: myClientId })
      });
      if (!claimRes) {
        showToast('❌ সার্ভার সংযোগ ব্যর্থ — আবেদন লক করা যায়নি!');
        return;
      }
      if (claimRes.status === 409 && claimRes.json?.locked) {
        if (!confirm(`${claimRes.json.error}\nতবুও কি আপনার ডিভাইসে লোড করবেন?`)) return;
        const forceRes = await callExtAppsApi('', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'claim', appId, claimedBy: myClientId, force: true })
        });
        if (!forceRes || !forceRes.ok) {
          showToast(`❌ জোরপূর্বক লক ব্যর্থ: ${forceRes?.json?.error || forceRes?.status || 'সার্ভার ত্রুটি'}`);
          return;
        }
      } else if (!claimRes.ok) {
        showToast(`❌ আবেদন লক ব্যর্থ: ${claimRes.json?.error || claimRes.status}`);
        return;
      }

      activeAppMismatchMsg = '';
      activeStepDoneFlags = {};
      window.__fcStep0FilledKey = '';
      window.__fcStep1FilledKey = '';
      activeLockedMedia = fullRes?.json?.media || null;
      appObj._claimedOnEmptyFid = !preClaimFid;
      saveExtActiveLockedApp(appObj);

      const norm = buildNormalizedStepDataFromExtApp(appObj);
      lastExtractedData = norm;
      adoptOrStartPortalTimerForScan(norm, { startReason: 'queue_app_claim' });
      if (typeof updateWidgetPreview === 'function') updateWidgetPreview(norm);
      if (Array.isArray(appObj.payload?.step9_members) && typeof savePreloadedFamilyMembers === 'function') {
        const deps = appObj.payload.step9_members.filter((m) => m && m.relation !== 'নিজে' && m.relation !== 'নিজ' && normalizeDigits(m.docNum || '').replace(/[^0-9]/g, '') !== appObj.canonicalDocNumber);
        if (deps.length > 0) savePreloadedFamilyMembers(deps);
      }
      renderExtTopQueueBar();
      await applyExtActiveAppForVisibleTabs(true);
      fetchExtTopQueueApplications(true);
      showToast(`🔒 "${appObj.applicantNameBn || appObj.canonicalDocNumber}" লোড ও লক সম্পন্ন!`);
    } catch (err) {
      showToast('❌ লোড ব্যর্থ: ' + err.message);
    } finally {
      isSelectingExtApp = false;
    }
  }

  function dataUrlToExtFile(dataUrl, filename = 'upload.jpg') {
    try {
      const m = String(dataUrl || '').match(/^data:([^;]+);base64,([\s\S]+)$/);
      if (!m) return null;
      const bin = atob(m[2].replace(/\s+/g, ''));
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new File([arr], filename, { type: m[1] || 'image/jpeg' });
    } catch (_) {
      return null;
    }
  }

  async function applyExtActiveAppForVisibleTabs(forceRefill = false) {
    if (!activeLockedApp || isApplyingActiveStep) return;
    if (!verifyExtPortalMatchesActiveApp()) return;
    isApplyingActiveStep = true;
    try {
      const p = activeLockedApp.payload || {};
      const appId = activeLockedApp.appId;

      const tab0 = document.querySelector('[data-family-card-tab="0"]');
      if (tab0 && isPanelActiveVisible(tab0) && (forceRefill || !activeStepDoneFlags[`${appId}_tab0`])) {
        const norm0 = buildNormalizedStepDataFromExtApp(activeLockedApp);
        lastExtractedData = norm0;
        await fillFormFields(norm0, { overwriteExisting: forceRefill });
        activeStepDoneFlags[`${appId}_tab0`] = true;
      }

      const tab1 = document.querySelector('[data-family-card-tab="1"]');
      if (tab1 && isPanelActiveVisible(tab1) && (forceRefill || !activeStepDoneFlags[`${appId}_tab1`])) {
        const norm1 = buildNormalizedStepDataFromExtApp(activeLockedApp);
        lastExtractedData = norm1;
        await fillFormFields(norm1, { overwriteExisting: forceRefill });
        activeStepDoneFlags[`${appId}_tab1`] = true;
      }

      const tab9 = document.querySelector('[data-family-card-tab="9"]');
      if (tab9 && isPanelActiveVisible(tab9)) {
        if (!activeLockedMedia && !activeMediaFetchAttempted[appId]) {
          const mRes = await callExtAppsApi(`?id=${encodeURIComponent(appId)}&includeMedia=1`).catch(() => null);
          if (mRes && mRes.ok) {
            activeMediaFetchAttempted[appId] = true;
            if (mRes?.json?.media) activeLockedMedia = mRes.json.media;
          }
        }
        if (activeLockedMedia && (forceRefill || !activeStepDoneFlags[`${appId}_tab9`])) {
          const curS3 = typeof inspectSection3Media === 'function' ? inspectSection3Media(tab9) : null;
          const fileInputs = Array.from(tab9.querySelectorAll('input[type="file"]'));
          const slots = [
            { slotState: curS3?.photo, sel: '#image', idx: 0, re: /ছবি|photo/i, dUrl: activeLockedMedia.photoData, fname: 'applicant_photo.jpg', maxW: 1000, maxH: 1000 },
            { slotState: curS3?.signature, sel: '#signature', idx: 1, re: /স্বাক্ষর|signature/i, dUrl: activeLockedMedia.signatureData, fname: 'applicant_signature.jpg', maxW: 1000, maxH: 400 },
            { slotState: curS3?.house, sel: '#house_image', idx: 2, re: /বাড়ির|বাড়ি|বাড়ির|house/i, dUrl: activeLockedMedia.houseData, fname: 'house_photo.jpg', maxW: 600, maxH: 400 }
          ];
          let attached = 0;
          for (const sp of slots) {
            if (!sp.dUrl) continue;
            if (!forceRefill && sp.slotState && (sp.slotState.status === 'ok' || sp.slotState.status === 'uploading')) continue;
            const inp = tab9.querySelector(sp.sel)
              || fileInputs.find((el) => sp.re.test(el.closest('.fc-media-col, .col, .v-input, div')?.textContent || ''))
              || fileInputs[sp.idx];
            if (!inp) continue;
            let f = dataUrlToExtFile(sp.dUrl, sp.fname);
            if (f && typeof compressAndFitImage === 'function') {
              try {
                const fitted = await compressAndFitImage(f, sp.maxW, sp.maxH, 190 * 1024, true);
                if (fitted?.file) f = fitted.file;
              } catch (_) {}
            }
            if (f && typeof DataTransfer !== 'undefined') {
              const dt = new DataTransfer();
              dt.items.add(f);
              inp.files = dt.files;
              inp.__fcPreOptimized = true;
              inp.dispatchEvent(new Event('change', { bubbles: true }));
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              attached++;
            }
          }
          if (attached > 0 || curS3?.allValid) {
            activeStepDoneFlags[`${appId}_tab9`] = true;
          }
        }
      }

      const tab2 = document.querySelector('[data-family-card-tab="2"]');
      if (tab2 && isPanelActiveVisible(tab2) && p.step4 && (forceRefill || !activeStepDoneFlags[`${appId}_tab2`])) {
        if (typeof syncCollectionAddressDropdowns === 'function') {
          await syncCollectionAddressDropdowns(tab2, p.step4, 1500);
        }
        const els = getSection4AddressElements(false);
        const colPost = normalizeDigits(String(p.step4.postcode || '')).replace(/[^0-9]/g, '');
        if (els.postCodeInput && colPost) setReactiveValue(els.postCodeInput, colPost, { ignoreUserGuard: forceRefill });
        if (els.villageInput && p.step4.village) setReactiveValue(els.villageInput, p.step4.village, { ignoreUserGuard: forceRefill });
        if (p.step4.permSame !== false && typeof syncPermanentAddressFromCollection === 'function') {
          await syncPermanentAddressFromCollection(tab2, { postcode: colPost, village: p.step4.village, step4: p.step4, force: true });
        }
        activeStepDoneFlags[`${appId}_tab2`] = true;
      }

      const tab3 = document.querySelector('[data-family-card-tab="3"]');
      if (tab3 && isPanelActiveVisible(tab3) && p.step5 && (forceRefill || !activeStepDoneFlags[`${appId}_tab3`])) {
        await autoFillSection5Defaults({
          force: true,
          overrides: {
            male: p.step5.maleCount,
            female: p.step5.femaleCount,
            trans: p.step5.transCount,
            abroadMale: p.step5.abroadMale,
            abroadFemale: p.step5.abroadFemale,
            abroadTrans: p.step5.abroadTrans ?? 0,
            mfs: p.step5.mfsAccount,
            training: p.step5.socialTraining
          }
        });
        activeStepDoneFlags[`${appId}_tab3`] = true;
      }

      const tab4 = document.querySelector('[data-family-card-tab="4"]');
      if (tab4 && isPanelActiveVisible(tab4) && p.step6 && (forceRefill || !activeStepDoneFlags[`${appId}_tab4`])) {
        const elems = getSection6BankElements();
        const accRadioGroup = tab4.querySelector('#account_type');
        if (accRadioGroup) {
          await selectVuetifyRadio(accRadioGroup, p.step6.isBankAccount ? ['ব্যাংক একাউন্ট', 'ব্যাংক অ্যাকাউন্ট', 'ব্যাংক'] : ['এমএফএস', 'মোবাইল ব্যাংকিং', 'MFS'], { force: true });
        }
        if (elems?.ownershipSelect && p.step6.ownership) await selectVuetifyDropdown(elems.ownershipSelect, p.step6.ownership);
        if (p.step6.isBankAccount) {
          if (elems?.bankNameSelect && p.step6.bankName) await selectVuetifyDropdown(elems.bankNameSelect, p.step6.bankName);
          if (elems?.branchSelect && (p.step6.branchText || getDefaultBankBranch())) await selectVuetifyAutocomplete(elems.branchSelect, p.step6.branchText || getDefaultBankBranch());
        } else if (p.step6.mfsProvider || p.step5?.mfsAccount) {
          await selectDropdownByLabel(['এমএফএস', 'মোবাইল ব্যাংকিং', 'প্রোভাইডার'], p.step6.mfsProvider || p.step5?.mfsAccount, tab4);
        }
        if (elems?.accountNumberInput && (p.step6.accountNumber || (!p.step6.isBankAccount && p.step2?.mobile))) {
          setReactiveValue(elems.accountNumberInput, p.step6.accountNumber || p.step2?.mobile, { ignoreUserGuard: forceRefill });
        }
        activeStepDoneFlags[`${appId}_tab4`] = true;
      }

      const tab6 = document.querySelector('[data-family-card-tab="6"]');
      if (tab6 && isPanelActiveVisible(tab6) && Array.isArray(p.step9_members) && p.step9_members.length > 0 && (forceRefill || !activeStepDoneFlags[`${appId}_tab6`])) {
        const targetMembers = p.step9_members.filter((m) => m && m.relation !== 'নিজে' && m.relation !== 'নিজ' && normalizeDigits(m.docNum || '').replace(/[^0-9]/g, '') !== activeLockedApp.canonicalDocNumber);
        let allCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
        const isSelfCard = (c, idx) => Boolean(c && (idx === 0 || c.classList?.contains('fm-member-card--self') || (normalizeBn(c.textContent).includes('সদস্য - ১') && normalizeBn(c.textContent).includes('নিজ'))));
        let depCards = allCards.filter((c, i) => !isSelfCard(c, i));
        while (depCards.length < targetMembers.length && typeof triggerPortalAddMember === 'function') {
          const prev = allCards.length;
          triggerPortalAddMember();
          await new Promise((r) => setTimeout(r, 320));
          allCards = Array.from(document.querySelectorAll('.fm-members-stack .fm-member-card, [data-family-card-tab="6"] .fm-member-card'));
          depCards = allCards.filter((c, i) => !isSelfCard(c, i));
          if (allCards.length <= prev) break;
        }
        for (let i = 0; i < targetMembers.length && i < depCards.length; i++) {
          const m = targetMembers[i];
          await fillMemberCard(depCards[i], {
            doc_type: m.docType || 'nid',
            doc_number: m.docNum || '',
            dob: m.dob || '',
            name_bn: m.nameBn || '',
            name_en: m.nameEn || '',
            father_name_bn: m.fatherBn || '',
            mother_name_bn: m.motherBn || '',
            relationship: m.relation || '',
            age: m.age || '',
            gender: m.gender || '',
            marital_status: m.maritalStatus || '',
            religion: m.religion || p.step2?.religion || 'ইসলাম',
            literacy: m.literacy || '',
            education: m.education || '',
            is_student: m.isStudent || '',
            occupation: m.occupation || '',
            annual_income: m.annualIncome ?? '',
            govt_job: m.govtJob || '',
            disability: m.disability || '',
            safety_net: m.safetyNet || '',
            gov_card_type: m.govCardType || '',
            social_training: m.socialTraining || ''
          });
        }
        activeStepDoneFlags[`${appId}_tab6`] = true;
      }

      const tab10 = document.querySelector('[data-family-card-tab="10"]');
      if (tab10 && isPanelActiveVisible(tab10) && p.step10_money && (forceRefill || !activeStepDoneFlags[`${appId}_tab10`])) {
        const s9Elems = getSection9MoneyElements();
        if (s9Elems) applyMoneyDistribution(s9Elems.fields, p.step10_money, false);
        activeStepDoneFlags[`${appId}_tab10`] = true;
      }

      const tab11 = document.querySelector('[data-family-card-tab="11"]');
      if (tab11 && isPanelActiveVisible(tab11) && p.step12_consent?.agreed && (forceRefill || !activeStepDoneFlags[`${appId}_tab11`])) {
        const c11 = inspectSection11Consent();
        if (c11 && c11.checkbox && !c11.agreed) c11.checkbox.click();
        activeStepDoneFlags[`${appId}_tab11`] = true;
      }
    } finally {
      isApplyingActiveStep = false;
    }
  }

  async function syncExtDirectPortalSubmissionToQueue(reason = 'portal_submit_direct') {
    try {
      const govFamilyId = scrapeFamilyId() || lastKnownPortalFamilyId || (lastExtractedData && lastExtractedData.family_id) || '';
      const s1Doc = normalizeDigits(lastExtractedData?.nid_number || lastExtractedData?.birth_reg_no || lastExtractedData?.doc_number || '').replace(/[^0-9]/g, '');
      const s1Dob = lastExtractedData?.dob || '';
      if (!s1Doc || s1Doc.length < 10) return false;
      const matched = (extTopQueueApps || []).find((a) => a && a.canonicalDocNumber && docVariantsOverlap(a.canonicalDocNumber, a.dob || '', s1Doc, s1Dob));
      if (matched && matched.appId) {
        const res = await callExtAppsApi('', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'submitted',
            appId: matched.appId,
            govFamilyId: govFamilyId || matched.govFamilyId || '',
            reason
          })
        }).catch(() => null);
        if (res && res.ok) {
          fetchExtTopQueueApplications(true);
          return true;
        }
      }
      const upsertRes = await callExtAppsApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert',
          source: 'extension',
          queueStatus: 'submitted',
          govFamilyId,
          roomCode: roomCode || 'FC-101',
          collectorName: (typeof myDeviceName === 'string' && myDeviceName) || 'এক্সটেনশন অপারেটর',
          claimedBy: myClientId || 'extension',
          payload: {
            step1: { docType: lastExtractedData?.doc_type || 'nid', docNumber: s1Doc, dob: s1Dob, gender: lastExtractedData?.gender || 'নারী' },
            step2: { nameBn: lastExtractedData?.name_bn || '', nameEn: lastExtractedData?.name_en || '', mobile: lastExtractedData?.mobile_number || '' }
          }
        })
      }).catch(() => null);
      if (upsertRes && upsertRes.ok) {
        fetchExtTopQueueApplications(true);
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  async function completeExtActiveLockedApp(reason = 'portal_submit') {
    if (!activeLockedApp || isCompletingExtApp) return;
    isCompletingExtApp = true;
    try {
      const appId = activeLockedApp.appId;
      const govFamilyId = scrapeFamilyId() || activeLockedApp.govFamilyId || lastKnownPortalFamilyId || (lastExtractedData && lastExtractedData.family_id) || '';
      const applicantName = activeLockedApp.applicantNameBn || activeLockedApp.canonicalDocNumber;
      endPortalSurveyTimer(reason || 'portal_submit_complete', {
        familyId: govFamilyId,
        docId: govFamilyId || activeLockedApp.canonicalDocNumber || '',
        applicantName
      });
      const subRes = await callExtAppsApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'submitted', appId, govFamilyId, reason })
      }).catch(() => null);
      const subOk = Boolean(subRes && subRes.ok);
      if (!subOk) queueExtPendingSubmittedApp({ appId, govFamilyId, reason, ts: Date.now() });
      clearExtActiveLockedApp();
      fetchExtTopQueueApplications(true);
      showToast(subOk
        ? `✅ "${applicantName}" সাবমিট সম্পন্ন ও কিউ থেকে ক্লিয়ার করা হয়েছে!`
        : `⚠️ "${applicantName}" পোর্টালে সাবমিট হয়েছে — সার্ভার স্ট্যাটাস পরে অটো-সিঙ্ক হবে`);
    } finally {
      isCompletingExtApp = false;
    }
  }

  // ==========================================================================
  // 📋 PORTAL LIST TABLES — SERVER INFO & LOCATIONS INSPECTOR (Extension Parity)
  // ==========================================================================
  const EXT_PORTAL_BN_MONTHS = {
    'জানু': 1, 'জানুয়ারি': 1, 'জানুয়ারি': 1, 'jan': 1, 'january': 1,
    'ফেব্রু': 2, 'ফেব্রুয়ারি': 2, 'ফেব্রুয়ারি': 2, 'feb': 2, 'february': 2,
    'মার্চ': 3, 'মার': 3, 'mar': 3, 'march': 3,
    'এপ্রিল': 4, 'এপ্রি': 4, 'apr': 4, 'april': 4,
    'মে': 5, 'may': 5,
    'জুন': 6, 'jun': 6, 'june': 6,
    'জুলাই': 7, 'জুল': 7, 'jul': 7, 'july': 7,
    'আগস্ট': 8, 'আগ': 8, 'aug': 8, 'august': 8,
    'সেপ্টে': 9, 'সেপ্টেম্বর': 9, 'সেপ্ট': 9, 'sep': 9, 'sept': 9, 'september': 9,
    'অক্টো': 10, 'অক্টোবর': 10, 'অক্ট': 10, 'oct': 10, 'october': 10,
    'নভে': 11, 'নভেম্বর': 11, 'nov': 11, 'november': 11,
    'ডিসে': 12, 'ডিসেম্বর': 12, 'dec': 12, 'december': 12
  };

  function parseExtBnPortalDate(rawStr = '') {
    const clean = normalizeDigits(normalizeBn(String(rawStr || ''))).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const isoM = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (isoM) return `${isoM[1]}-${String(isoM[2]).padStart(2, '0')}-${String(isoM[3]).padStart(2, '0')}`;
    const dmyM = clean.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmyM) return `${dmyM[3]}-${String(dmyM[2]).padStart(2, '0')}-${String(dmyM[1]).padStart(2, '0')}`;
    const txtM = clean.match(/^(\d{1,2})\s+([^\s\d]+)\s+(\d{4})$/);
    if (txtM) {
      const day = Number(txtM[1]);
      const monTok = txtM[2].toLowerCase().replace(/\.$/, '');
      const year = Number(txtM[3]);
      let month = EXT_PORTAL_BN_MONTHS[monTok] || 0;
      if (!month) {
        for (const [k, v] of Object.entries(EXT_PORTAL_BN_MONTHS)) {
          if (monTok.startsWith(k) || k.startsWith(monTok)) { month = v; break; }
        }
      }
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1900 && year <= 2100) {
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
    return '';
  }

  function detectExtPortalListContext(doc = document) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    const roots = [
      { sel: '#family-card-draft-list', listType: 'drafts', title: 'খসড়া নতুন এন্ট্রি তালিকা', isSubmittedList: false, isMigratedList: false },
      { sel: '#family-card-halnagad-draft-list', listType: 'migration_drafts', title: 'খসড়া স্থানান্তরিত তালিকা', isSubmittedList: false, isMigratedList: true },
      { sel: '#family-card-applied-list', listType: 'applied', title: 'জমাকৃত নতুন এন্ট্রি তালিকা', isSubmittedList: true, isMigratedList: false },
      { sel: '#family-card-migrated-list', listType: 'migrated', title: 'জমাকৃত স্থানান্তরিত তালিকা', isSubmittedList: true, isMigratedList: true },
      { sel: '#family-card-not-listed-list, #family-card-not-listed', listType: 'not_listed', title: 'তালিকাভুক্ত নয় তালিকা', isSubmittedList: false, isMigratedList: false }
    ];
    for (const r of roots) {
      const rootEl = doc.querySelector(r.sel);
      if (rootEl) {
        const wrapEl = rootEl.querySelector('.family-card-table-wrap') || rootEl;
        const tableEl = wrapEl.querySelector('.v-data-table table, table');
        if (tableEl) return { ...r, rootEl, wrapEl, tableEl };
      }
    }
    const wrapEl = doc.querySelector('.family-card-table-wrap');
    const tableEl = wrapEl ? wrapEl.querySelector('.v-data-table table, table') : null;
    if (!tableEl) return null;
    const pathStr = String((typeof location !== 'undefined' && location.pathname) || '').toLowerCase();
    if (pathStr.includes('/migration-drafts')) return { listType: 'migration_drafts', title: 'খসড়া স্থানান্তরিত তালিকা', isSubmittedList: false, isMigratedList: true, rootEl: wrapEl.closest('.family-card-page-root') || wrapEl, wrapEl, tableEl };
    if (pathStr.includes('/drafts')) return { listType: 'drafts', title: 'খসড়া নতুন এন্ট্রি তালিকা', isSubmittedList: false, isMigratedList: false, rootEl: wrapEl.closest('.family-card-page-root') || wrapEl, wrapEl, tableEl };
    if (pathStr.includes('/applied')) return { listType: 'applied', title: 'জমাকৃত নতুন এন্ট্রি তালিকা', isSubmittedList: true, isMigratedList: false, rootEl: wrapEl.closest('.family-card-page-root') || wrapEl, wrapEl, tableEl };
    if (pathStr.includes('/migrated')) return { listType: 'migrated', title: 'জমাকৃত স্থানান্তরিত তালিকা', isSubmittedList: true, isMigratedList: true, rootEl: wrapEl.closest('.family-card-page-root') || wrapEl, wrapEl, tableEl };
    return { listType: 'generic', title: 'আবেদন তালিকা', isSubmittedList: false, isMigratedList: false, rootEl: wrapEl.closest('.family-card-page-root') || wrapEl, wrapEl, tableEl };
  }

  function isValidExtTableCoord(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    return lat !== null && lat !== undefined && lat !== ''
      && lng !== null && lng !== undefined && lng !== ''
      && Number.isFinite(la) && Number.isFinite(ln)
      && !(la === 0 && ln === 0)
      && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
  }

  let extPortalHousesCache = { houses: [], cards: [], room: '', fetchedAtMs: 0 };
  let extPortalAllAppsCache = { apps: [], room: '', fetchedAtMs: 0 };
  let extPortalTablePromise = null;
  let extPortalLookupIndex = null;
  let extPortalIndexVer = 0;
  let extPortalTableFilter = 'all';
  let extPortalLastRows = [];
  let extPortalLastCtx = null;

  function markExtPortalTableIndexDirty() {
    extPortalLookupIndex = null;
    extPortalIndexVer += 1;
  }

  function ensureExtPortalTableStyles() {
    if (document.getElementById('fc-ext-tbl-style')) return;
    const st = document.createElement('style');
    st.id = 'fc-ext-tbl-style';
    st.textContent = `
      .fc-ext-tbl-summary-bar {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
        background: linear-gradient(135deg, #f0f9ff 0%, #ecfeff 100%);
        border: 1.5px solid #38bdf8; border-radius: 10px; padding: 10px 12px; margin-bottom: 10px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Bengali", sans-serif;
        color: #0f172a; font-size: 12px;
      }
      .fc-ext-tbl-stats { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .fc-ext-tbl-chip { display: inline-flex; align-items: center; gap: 4px; background: #fff; border: 1px solid #cbd5e1; border-radius: 999px; padding: 2px 9px; font-weight: 700; font-size: 11.5px; color: #1e293b; }
      .fc-ext-tbl-chip.ok { background: #dcfce7; border-color: #86efac; color: #166534; }
      .fc-ext-tbl-chip.loc { background: #dbeafe; border-color: #93c5fd; color: #1d4ed8; }
      .fc-ext-tbl-chip.warn { background: #fef3c7; border-color: #fcd34d; color: #92400e; }
      .fc-ext-tbl-fbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
      .fc-ext-tbl-fbtn { border: 1px solid #94a3b8; background: #fff; color: #334155; border-radius: 999px; padding: 3px 9px; font-size: 11px; font-weight: 700; cursor: pointer; }
      .fc-ext-tbl-fbtn.active { background: #0f766e; border-color: #0f766e; color: #fff; }
      .fc-ext-tbl-fbtn.action { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
      .fc-ext-tbl-fbtn.sync-all { background: #d97706; border-color: #d97706; color: #fff; }
      .fc-ext-tbl-th { background: #f0f9ff !important; color: #0c4a6e !important; font-weight: 800 !important; white-space: nowrap; }
      .fc-ext-tbl-td { vertical-align: top !important; padding: 6px 8px !important; min-width: 255px; max-width: 340px; background: rgba(240, 249, 255, 0.35); }
      .fc-ext-tbl-card { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; line-height: 1.38; color: #0f172a; }
      .fc-ext-tbl-badges { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
      .fc-ext-tbl-pill { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 800; white-space: nowrap; }
      .fc-ext-tbl-pill.st-sub { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
      .fc-ext-tbl-pill.st-que { background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; }
      .fc-ext-tbl-pill.st-prog { background: #fef3c7; color: #92400e; border: 1px solid #fcd34d; }
      .fc-ext-tbl-pill.st-fix { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
      .fc-ext-tbl-pill.st-drf { background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; }
      .fc-ext-tbl-pill.st-map { background: #ccfbf1; color: #115e59; border: 1px solid #5eead4; }
      .fc-ext-tbl-pill.st-sync { background: #ffedd5; color: #9a3412; border: 1px solid #fdba74; }
      .fc-ext-tbl-pill.st-none { background: #f8fafc; color: #64748b; border: 1px dashed #cbd5e1; }
      .fc-ext-tbl-loc { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 11px; }
      .fc-ext-tbl-maplink { color: #0369a1 !important; font-weight: 700; text-decoration: underline !important; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 10.5px; }
      .fc-ext-tbl-copy { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 5px; padding: 1px 5px; font-size: 10px; font-weight: 700; cursor: pointer; }
      .fc-ext-tbl-meta { color: #475569; font-size: 10.5px; word-break: break-word; }
      .fc-ext-tbl-note { font-size: 10.5px; padding: 2px 6px; border-radius: 5px; background: #f8fafc; color: #334155; border-left: 3px solid #94a3b8; }
      .fc-ext-tbl-note.warn { background: #fef2f2; color: #991b1b; border-left-color: #ef4444; font-weight: 700; }
      .fc-ext-tbl-note.info { background: #eff6ff; color: #1e40af; border-left-color: #3b82f6; font-weight: 700; }
      .fc-ext-tbl-actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
      .fc-ext-tbl-btn { display: inline-flex; align-items: center; gap: 3px; border: 1px solid #cbd5e1; background: #fff; color: #1e293b !important; border-radius: 6px; padding: 2px 7px; font-size: 10.5px; font-weight: 700; cursor: pointer; text-decoration: none !important; }
      .fc-ext-tbl-btn.primary { background: #0f766e; border-color: #0f766e; color: #fff !important; }
      .fc-ext-tbl-btn.map { background: #eff6ff; border-color: #60a5fa; color: #1d4ed8 !important; }
      .fc-ext-tbl-btn.gps { background: #f0fdf4; border-color: #4ade80; color: #166534 !important; }
      .fc-ext-tbl-btn.sync { background: #fffbeb; border-color: #f59e0b; color: #92400e !important; }
      .fc-ext-tbl-btn.lock { background: #eef2ff; border-color: #818cf8; color: #3730a3 !important; }
      tr.fc-ext-tbl-row-hidden { display: none !important; }
      .fc-ext-tbl-modal { position: fixed; inset: 0; z-index: 2147483644; background: rgba(15,23,42,0.72); display: none; align-items: center; justify-content: center; padding: 12px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Bengali", sans-serif; }
      .fc-ext-tbl-modal > .fc-ext-tbl-card { background: #fff; width: 100%; max-width: 920px; max-height: 90dvh; display: flex; flex-direction: column; border-radius: 14px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.42); border: 2px solid #0f766e; color: #0f172a; }
      .fc-ext-tbl-hdr { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 11px 15px; background: #0f766e; color: #fff; font-weight: 800; font-size: 13.5px; }
      .fc-ext-tbl-body { padding: 12px 14px; overflow-y: auto; font-size: 12.5px; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  let extPortalTableLastAttemptMs = 0;
  let extPortalTableFailCount = 0;
  let extPortalQueriedDocs = new Map();
  let extPortalPageDocsPromise = null;
  let extPortalRoomTotalHint = 0;
  let extPortalLastVisibleDocs = [];
  let extPortalAutoPageLoad = (() => { try { return localStorage.getItem('fc_portal_tbl_auto_page') === '1'; } catch (_) { return false; } })();
  const EXT_PORTAL_PAGE_CACHE_TTL_MS = 5 * 60 * 1000;

  function getExtUncachedPageDocs(visibleDocs = [], targetRoom = normalizeRoomCode(roomCode || 'FC-101')) {
    const now = Date.now();
    const fullFresh = extPortalAllAppsCache.room === targetRoom && extPortalAllAppsCache.fullRoom && (now - extPortalAllAppsCache.fetchedAtMs) < EXT_PORTAL_PAGE_CACHE_TTL_MS;
    if (fullFresh) return [];
    const seen = new Set();
    const out = [];
    for (const raw of (visibleDocs || [])) {
      const d = normalizeDigits(String(raw || '')).replace(/[^0-9]/g, '');
      if (d.length < 6 || seen.has(d)) continue;
      seen.add(d);
      const ts = extPortalQueriedDocs.get(`${targetRoom}|${d}`) || 0;
      if (!ts || (now - ts) > EXT_PORTAL_PAGE_CACHE_TTL_MS) out.push(d);
    }
    return out;
  }

  async function fetchExtPortalTablePageDocs(visibleDocs = [], opts = {}) {
    const targetRoom = normalizeRoomCode(roomCode || 'FC-101');
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(targetRoom)) return false;
    if (document.hidden && !opts.force) return false;
    if (isExtApiPausedForRoom(targetRoom, Boolean(opts.force))) return false;
    const docsToQuery = opts.force
      ? Array.from(new Set((visibleDocs || []).map((x) => normalizeDigits(String(x || '')).replace(/[^0-9]/g, '')).filter((x) => x.length >= 6))).slice(0, 60)
      : getExtUncachedPageDocs(visibleDocs, targetRoom).slice(0, 60);
    if (!docsToQuery.length) return false;
    if (extPortalPageDocsPromise) return extPortalPageDocsPromise;

    extPortalPageDocsPromise = (async () => {
      try {
        const r = await callExtAppsApi(`?room=${encodeURIComponent(targetRoom)}&docs=${encodeURIComponent(docsToQuery.join(','))}&lite=1&skipSummary=1`);
        if (!r) { extApiQuotaBackoffUntilMs = Date.now() + 60000; return false; }
        if (r.status === 401 || r.status === 403) {
          extApiAuthBlockedRoom = targetRoom;
          if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
          enhanceExtPortalApplicationsTable(true, { skipFetch: true });
          return false;
        }
        if (r.status === 405 || r.status === 429) { extApiQuotaBackoffUntilMs = Date.now() + 60000; return false; }
        if (r.ok && r.json && Array.isArray(r.json.applications)) {
          const nowTs = Date.now();
          if (extPortalAllAppsCache.room !== targetRoom) {
            extPortalAllAppsCache = { apps: [], room: targetRoom, fetchedAtMs: 0, fullRoom: false };
          }
          const byId = new Map((extPortalAllAppsCache.apps || []).map((a) => [a.appId, a]));
          for (const app of r.json.applications) {
            if (app && app.appId) byId.set(app.appId, app);
          }
          extPortalAllAppsCache.apps = Array.from(byId.values());
          extPortalAllAppsCache.room = targetRoom;
          if (Number(r.json.roomTotal) > 0) extPortalRoomTotalHint = Number(r.json.roomTotal);
          for (const d of docsToQuery) extPortalQueriedDocs.set(`${targetRoom}|${d}`, nowTs);
          extApiAuthBlockedRoom = '';
          extPortalTableFailCount = 0;
          markExtPortalTableIndexDirty();
          enhanceExtPortalApplicationsTable(true, { skipFetch: true });
          return true;
        }
        return false;
      } catch (_) {
        return false;
      } finally {
        extPortalPageDocsPromise = null;
      }
    })();
    return extPortalPageDocsPromise;
  }

  async function fetchExtPortalTableServerData(forceRefresh = false) {
    const targetRoom = normalizeRoomCode(roomCode || 'FC-101');
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(targetRoom)) return;
    if (document.hidden && !forceRefresh) return;
    if (isExtApiPausedForRoom(targetRoom, forceRefresh)) return;
    const now = Date.now();
    // Full-room fetch (only used for CSV Export / 18+ Not-Submitted / explicit Full Refresh) — 5-minute smart cache
    const appsFresh = !forceRefresh && extPortalAllAppsCache.room === targetRoom && extPortalAllAppsCache.fullRoom && (now - extPortalAllAppsCache.fetchedAtMs) < EXT_PORTAL_PAGE_CACHE_TTL_MS;
    if (appsFresh) return;
    if (!forceRefresh && extPortalTableLastAttemptMs > 0) {
      const cooldownMs = extPortalTableFailCount > 0
        ? Math.min(180000, 30000 * Math.pow(2, Math.min(3, extPortalTableFailCount - 1)))
        : 45000;
      if ((now - extPortalTableLastAttemptMs) < cooldownMs) return;
    }
    if (extPortalTablePromise) return extPortalTablePromise;
    extPortalTableLastAttemptMs = now;

    extPortalTablePromise = (async () => {
      let updatedAny = false;
      let sawAuthError = false;
      let sawQuotaOrHardFail = false;
      try {
        const jobs = [];
        if (!appsFresh) {
          jobs.push(
            callExtAppsApi(`?room=${encodeURIComponent(targetRoom)}&limit=2000&lite=1&skipSummary=1`).then((r) => {
              if (!r) { sawQuotaOrHardFail = true; return; }
              if (r.status === 401 || r.status === 403) { sawAuthError = true; return; }
              if (r.status === 405 || r.status === 429) { sawQuotaOrHardFail = true; return; }
              if (r.ok && r.json && Array.isArray(r.json.applications)) {
                extPortalAllAppsCache = {
                  apps: r.json.applications,
                  room: targetRoom,
                  fetchedAtMs: Date.now(),
                  fullRoom: true
                };
                extPortalRoomTotalHint = r.json.applications.length;
                markExtPortalTableIndexDirty();
                updatedAny = true;
              } else {
                sawQuotaOrHardFail = true;
              }
            }).catch(() => { sawQuotaOrHardFail = true; })
          );
        }
        await Promise.all(jobs);
        if (sawAuthError) {
          extApiAuthBlockedRoom = targetRoom;
          extPortalTableFailCount = Math.min(4, extPortalTableFailCount + 1);
          if (typeof syncExtUnauthorizedUiVisibility === 'function') syncExtUnauthorizedUiVisibility();
          enhanceExtPortalApplicationsTable(true, { skipFetch: true });
          enhanceExtNotListedDialog();
        } else if (sawQuotaOrHardFail) {
          extPortalTableFailCount = Math.min(4, extPortalTableFailCount + 1);
          extApiQuotaBackoffUntilMs = Date.now() + 60000;
        } else if (updatedAny) {
          extPortalTableFailCount = 0;
          extApiAuthBlockedRoom = '';
        }
      } finally {
        extPortalTablePromise = null;
      }
      if (updatedAny) {
        enhanceExtPortalApplicationsTable(true, { skipFetch: true });
      }
    })();
    return extPortalTablePromise;
  }

  function buildExtServerLookupIndex() {
    if (extPortalLookupIndex) return extPortalLookupIndex;
    const appsList = (extPortalAllAppsCache.room === normalizeRoomCode(roomCode || 'FC-101') && extPortalAllAppsCache.apps.length >= (extTopQueueApps || []).length)
      ? extPortalAllAppsCache.apps
      : (extTopQueueApps || []);
    const byDoc = new Map();
    const byGovId = new Map();
    const byMemberDoc = new Map();
    const byNameDob = new Map();

    const addB = (map, key, field, item) => {
      if (!key) return;
      let b = map.get(key);
      if (!b) { b = { app: null, house: null, card: null }; map.set(key, b); }
      const prev = b[field];
      if (!prev) b[field] = item;
      else {
        const pt = Number(prev.updatedAtMs || prev.submittedAtMs || Date.parse(prev.updated_at || prev.backup_timestamp || '') || 0);
        const ct = Number(item.updatedAtMs || item.submittedAtMs || Date.parse(item.updated_at || item.backup_timestamp || '') || 0);
        if (ct >= pt) b[field] = item;
      }
    };
    const docKeys = (raw, dobStr = '') => {
      const d = normalizeDigits(raw || '').replace(/[^0-9]/g, '');
      if (d.length < 10) return [];
      const k = [d];
      if (d.length === 17) k.push(d.slice(4));
      if (d.length === 13 && dobStr) {
        const iso = parseExtBnPortalDate(dobStr);
        if (iso && iso.length >= 4) k.push(`${iso.slice(0, 4)}${d}`);
      }
      return Array.from(new Set(k));
    };
    const nameKeys = (nb, ne, dobStr) => {
      const iso = parseExtBnPortalDate(dobStr);
      if (!iso) return [];
      const out = [];
      const a = normalizeBn(nb || '').replace(/[.:ঃ,'"()\-_/]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      const b = normalizeBn(ne || '').replace(/[.:,'"\-_/]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      if (a.length >= 3) out.push(`bn:${a}|${iso}`);
      if (b.length >= 3) out.push(`en:${b}|${iso}`);
      return out;
    };

    for (const a of appsList) {
      if (!a || typeof a !== 'object') continue;
      for (const dk of docKeys(a.canonicalDocNumber || a.payload?.step1?.docNumber, a.dob || a.payload?.step1?.dob)) addB(byDoc, dk, 'app', a);
      const gf = normalizeDigits(a.govFamilyId || a.gov_family_id || '').replace(/[^0-9]/g, '');
      if (gf.length >= 6) addB(byGovId, gf, 'app', a);
      for (const nk of nameKeys(a.applicantNameBn || a.name_bn, a.applicantNameEn || a.name_en, a.dob || a.payload?.step1?.dob)) addB(byNameDob, nk, 'app', a);
      const mDocs = Array.isArray(a.memberDocs) ? a.memberDocs : [];
      for (const md of mDocs) {
        for (const mdk of docKeys(md)) {
          if (!byMemberDoc.has(mdk)) byMemberDoc.set(mdk, { app: a, relation: 'সদস্য' });
        }
      }
    }
    for (const h of (extPortalHousesCache.houses || [])) {
      if (!h || typeof h !== 'object') continue;
      for (const dk of docKeys(h.nid_number || h.nid || (String(h.docId || '').startsWith('nid_') ? String(h.docId).slice(4) : ''), h.dob)) addB(byDoc, dk, 'house', h);
      const fid = normalizeDigits(h.family_id || (!String(h.docId || '').startsWith('nid_') ? h.docId : '')).replace(/[^0-9]/g, '');
      if (fid.length >= 6) addB(byGovId, fid, 'house', h);
    }
    for (const c of (extPortalHousesCache.cards || [])) {
      if (!c || typeof c !== 'object') continue;
      for (const dk of docKeys(c.nid_number || c.birth_reg_no || (String(c.docId || '').startsWith('nid_') ? String(c.docId).slice(4) : ''), c.dob)) addB(byDoc, dk, 'card', c);
      const fid = normalizeDigits(c.family_id || (!String(c.docId || '').startsWith('nid_') ? c.docId : '')).replace(/[^0-9]/g, '');
      if (fid.length >= 6) addB(byGovId, fid, 'card', c);
    }
    extPortalLookupIndex = { byDoc, byGovId, byMemberDoc, byNameDob, totalApps: appsList.length, totalHouses: (extPortalHousesCache.houses || []).length };
    return extPortalLookupIndex;
  }

  async function openExtPortalDetailModal(appId) {
    if (!appId) return;
    let modal = document.getElementById('fc-ext-tbl-detail-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fc-ext-tbl-detail-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:2147483644;background:rgba(15,23,42,0.72);display:none;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans Bengali",sans-serif;';
      modal.innerHTML = `
        <div style="background:#fff;width:100%;max-width:660px;max-height:88vh;overflow-y:auto;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,0.4);border:2px solid #0f766e;color:#0f172a;">
          <div style="position:sticky;top:0;display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:linear-gradient(135deg,#0b1e3b,#0f766e);color:#fff;">
            <strong id="fc-ext-tbl-detail-title">📋 সার্ভার আবেদন ও লোকেশন</strong>
            <button type="button" id="fc-ext-tbl-detail-close" style="border:none;background:rgba(255,255,255,0.2);color:#fff;border-radius:8px;padding:5px 11px;font-weight:800;cursor:pointer;">✕ বন্ধ</button>
          </div>
          <div id="fc-ext-tbl-detail-body" style="padding:14px 16px;font-size:13px;line-height:1.55;"></div>
        </div>
      `;
      document.body.appendChild(modal);
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });
      modal.querySelector('#fc-ext-tbl-detail-close').onclick = () => { modal.style.display = 'none'; };
    }
    const bodyEl = modal.querySelector('#fc-ext-tbl-detail-body');
    bodyEl.innerHTML = '<div style="padding:20px;text-align:center;">⏳ সার্ভার থেকে বিস্তারিত লোড হচ্ছে...</div>';
    modal.style.display = 'flex';
    const res = await callExtAppsApi(`?id=${encodeURIComponent(appId)}&includeMedia=1`).catch(() => null);
    const app = res?.json?.application || (extTopQueueApps || []).find((a) => a.appId === appId);
    const media = res?.json?.media || null;
    if (!app) { bodyEl.innerHTML = '<div style="color:#b91c1c;">❌ বিস্তারিত পাওয়া যায়নি।</div>'; return; }
    modal.querySelector('#fc-ext-tbl-detail-title').textContent = `📋 ${app.applicantNameBn || app.canonicalDocNumber || app.appId}`;
    const p = app.payload || {};
    const s2 = p.step2 || {};
    const s4 = p.step4 || {};
    const mems = Array.isArray(p.step9_members) ? p.step9_members : [];
    const lat = app.lat ?? p.step11_notes?.gps?.lat ?? null;
    const lng = app.lng ?? p.step11_notes?.gps?.lng ?? null;
    const hasGps = isValidExtTableCoord(lat, lng);
    const mapsUrl = hasGps ? `https://www.google.com/maps?q=${Number(lat).toFixed(6)},${Number(lng).toFixed(6)}` : '';
    const safeImg = (s) => /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(String(s || '').trim()) || /^https:\/\/[^\s"'<>]+$/i.test(String(s || '').trim());
    const photos = media ? [['ছবি', media.photoData], ['স্বাক্ষর', media.signatureData], ['বাড়ি', media.houseData], ['NID সামনে', media.nidFrontData]].filter(([, u]) => safeImg(u)) : [];
    bodyEl.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:10px;">
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px;">
          <div style="font-weight:800;color:#0f766e;">👤 ব্যক্তিগত তথ্য</div>
          <div><b>নাম:</b> ${escapeHtml(app.applicantNameBn || '-')} ${app.applicantNameEn ? `(${escapeHtml(app.applicantNameEn)})` : ''}</div>
          <div><b>NID/BRC:</b> <code>${escapeHtml(app.canonicalDocNumber || '-')}</code></div>
          <div><b>পিতা:</b> ${escapeHtml(s2.fatherBn || '-')} • <b>মাতা:</b> ${escapeHtml(s2.motherBn || '-')}</div>
          <div><b>মোবাইল:</b> ${escapeHtml(app.mobileNumber || s2.mobile || '-')}</div>
          <div><b>স্ট্যাটাস:</b> <b>${escapeHtml(app.queueStatus || '-')}</b> • <b>Gov ID:</b> ${escapeHtml(app.govFamilyId || 'লিংক নেই')}</div>
          <div><b>সংগ্রহকারী:</b> ${escapeHtml(app.collectorName || '-')}</div>
        </div>
        <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:10px;">
          <div style="font-weight:800;color:#0369a1;">📍 ঠিকানা ও GPS</div>
          <div><b>ঠিকানা:</b> ${escapeHtml([app.village || s4.village, app.ward || s4.ward, app.union || s4.union].filter(Boolean).join(', ') || '-')}</div>
          ${hasGps ? `<div style="margin-top:6px;"><b>GPS:</b> <code>${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}</code></div><a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:6px;background:#0284c7;color:#fff;padding:5px 10px;border-radius:7px;font-weight:700;text-decoration:none;font-size:12px;">🗺️ Google Maps-এ দেখুন</a>` : '<div style="color:#b45309;margin-top:6px;">⚠️ GPS সংরক্ষিত নেই</div>'}
        </div>
      </div>
      ${photos.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;">${photos.map(([l, u]) => `<div style="border:1px solid #cbd5e1;border-radius:8px;padding:4px;text-align:center;"><img src="${escapeHtml(u)}" alt="${escapeHtml(l)}" style="width:105px;height:74px;object-fit:cover;border-radius:5px;"><div style="font-size:10.5px;font-weight:700;">${escapeHtml(l)}</div></div>`).join('')}</div>` : ''}
      ${mems.length ? `<div style="margin-bottom:10px;"><b>👨‍👩‍👧 সদস্য (${toBnDigits(mems.length)}জন):</b> ${mems.map((m) => `${escapeHtml(m.nameBn || m.nameEn || '-')} (${escapeHtml(m.relation || '-')})`).join(', ')}</div>` : ''}
      <div style="text-align:right;"><a href="https://familycard-10n.pages.dev/online-application-family-card/?edit=${encodeURIComponent(app.appId)}" target="_blank" rel="noopener noreferrer" style="background:#0f766e;color:#fff;padding:7px 12px;border-radius:8px;font-weight:700;text-decoration:none;font-size:12px;">✏️ Clone App-এ খুলুন</a></div>
    `;
  }

  function openExtPortalGpsModal(rowPayload) {
    if (!rowPayload) return;
    let modal = document.getElementById('fc-ext-tbl-gps-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fc-ext-tbl-gps-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:2147483644;background:rgba(15,23,42,0.72);display:none;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans Bengali",sans-serif;';
      modal.innerHTML = `
        <div style="background:#fff;width:100%;max-width:430px;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,0.4);border:2px solid #0284c7;color:#0f172a;overflow:hidden;">
          <div style="display:flex;justify-content:space-between;align-items:center;padding:11px 14px;background:linear-gradient(135deg,#0c4a6e,#0284c7);color:#fff;">
            <strong>📌 বাড়ির GPS লোকেশন সার্ভারে সেভ</strong>
            <button type="button" id="fc-ext-tbl-gps-close" style="border:none;background:rgba(255,255,255,0.2);color:#fff;border-radius:7px;padding:4px 10px;font-weight:800;cursor:pointer;">✕</button>
          </div>
          <div style="padding:14px;display:flex;flex-direction:column;gap:9px;font-size:12.5px;">
            <div id="fc-ext-tbl-gps-sub" style="color:#475569;font-size:12px;"></div>
            <button type="button" id="fc-ext-tbl-gps-detect" style="padding:8px 10px;border:none;border-radius:8px;background:#0284c7;color:#fff;font-weight:800;cursor:pointer;">📡 বর্তমান GPS লোকেশন নিন</button>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <label style="display:flex;flex-direction:column;gap:3px;font-weight:700;">Latitude<input type="text" id="fc-ext-tbl-gps-lat" style="padding:7px;border:1px solid #cbd5e1;border-radius:7px;"></label>
              <label style="display:flex;flex-direction:column;gap:3px;font-weight:700;">Longitude<input type="text" id="fc-ext-tbl-gps-lng" style="padding:7px;border:1px solid #cbd5e1;border-radius:7px;"></label>
            </div>
            <label style="display:flex;flex-direction:column;gap:3px;font-weight:700;">গ্রাম / মহল্লা<input type="text" id="fc-ext-tbl-gps-village" style="padding:7px;border:1px solid #cbd5e1;border-radius:7px;"></label>
            <label style="display:flex;flex-direction:column;gap:3px;font-weight:700;">নোট<input type="text" id="fc-ext-tbl-gps-note" style="padding:7px;border:1px solid #cbd5e1;border-radius:7px;"></label>
            <div id="fc-ext-tbl-gps-status" style="font-size:11.5px;color:#0f766e;font-weight:700;"></div>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button type="button" id="fc-ext-tbl-gps-cancel" style="padding:7px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;cursor:pointer;">বাতিল</button>
              <button type="button" id="fc-ext-tbl-gps-save" style="padding:7px 14px;border:none;border-radius:8px;background:#0f766e;color:#fff;font-weight:800;cursor:pointer;">💾 সেভ করুন</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      const cl = () => { modal.style.display = 'none'; };
      modal.addEventListener('click', (e) => { if (e.target === modal) cl(); });
      modal.querySelector('#fc-ext-tbl-gps-close').onclick = cl;
      modal.querySelector('#fc-ext-tbl-gps-cancel').onclick = cl;
    }
    const latInp = modal.querySelector('#fc-ext-tbl-gps-lat');
    const lngInp = modal.querySelector('#fc-ext-tbl-gps-lng');
    const vilInp = modal.querySelector('#fc-ext-tbl-gps-village');
    const noteInp = modal.querySelector('#fc-ext-tbl-gps-note');
    const stEl = modal.querySelector('#fc-ext-tbl-gps-status');
    modal.querySelector('#fc-ext-tbl-gps-sub').textContent = `👤 ${rowPayload.nameBn || rowPayload.docNumber} • ID: ${rowPayload.portalId || '-'} • NID: ${rowPayload.docNumber || '-'}`;
    latInp.value = isValidExtTableCoord(rowPayload.lat, rowPayload.lng) ? Number(rowPayload.lat).toFixed(6) : '';
    lngInp.value = isValidExtTableCoord(rowPayload.lat, rowPayload.lng) ? Number(rowPayload.lng).toFixed(6) : '';
    vilInp.value = rowPayload.village || savedDefaultVillage || '';
    noteInp.value = rowPayload.notes || '';
    stEl.textContent = '';

    modal.querySelector('#fc-ext-tbl-gps-detect').onclick = () => {
      if (!navigator.geolocation) { stEl.textContent = '❌ GPS সাপোর্ট নেই।'; return; }
      stEl.textContent = '📡 GPS খোঁজা হচ্ছে...';
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          latInp.value = pos.coords.latitude.toFixed(6);
          lngInp.value = pos.coords.longitude.toFixed(6);
          stEl.textContent = `✅ পাওয়া গেছে (±${toBnDigits(Math.round(pos.coords.accuracy || 15))}m)`;
        },
        (err) => { stEl.textContent = `❌ GPS ত্রুটি: ${err?.message || 'অনুমতি দিন'}`; },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 }
      );
    };
    modal.querySelector('#fc-ext-tbl-gps-save').onclick = async () => {
      const la = Number(normalizeDigits(latInp.value).trim());
      const ln = Number(normalizeDigits(lngInp.value).trim());
      if (!isValidExtTableCoord(la, ln)) { stEl.textContent = '⚠️ সঠিক Latitude ও Longitude দিন।'; return; }
      stEl.textContent = '⏳ সেভ হচ্ছে...';
      const docId = rowPayload.portalId || (rowPayload.docNumber ? `nid_${rowPayload.docNumber}` : '');
      const plusCode = typeof encodePlusCode === 'function' ? encodePlusCode(la, ln) : '';
      const isSubmitted = rowPayload.listType === 'applied' || rowPayload.listType === 'migrated';
      const resp = await callExtHousesApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room: roomCode,
          house: {
            docId,
            family_id: rowPayload.portalId || '',
            nid_number: rowPayload.docNumber || '',
            ladyName: rowPayload.nameBn || rowPayload.nameEn || docId,
            contactPhone: rowPayload.mobileNumber || '',
            village: vilInp.value.trim(),
            notes: noteInp.value.trim(),
            lat: la,
            lng: ln,
            accuracy: 12,
            plusCode,
            survey_status: isSubmitted ? 'COMPLETED' : 'IN_PROGRESS',
            source: 'portal_table',
            room_code: roomCode
          }
        })
      });
      if (!resp || !resp.ok) { stEl.textContent = `❌ সেভ ব্যর্থ: ${resp?.json?.error || resp?.status || 'সার্ভার ত্রুটি'}`; return; }
      extPortalHousesCache.fetchedAtMs = 0;
      await fetchExtPortalTableServerData(true);
      modal.style.display = 'none';
      showToast(`📍 "${rowPayload.nameBn || rowPayload.docNumber}"-এর লোকেশন সার্ভারে সেভ হয়েছে!`);
    };
    modal.style.display = 'flex';
  }

  async function syncExtPortalRowToServer(rp, silent = false) {
    if (!rp || !rp.appId) return false;
    const isSub = rp.listType === 'applied' || rp.listType === 'migrated';
    const res = await callExtAppsApi('', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: isSub ? 'submitted' : 'link_family_id',
        source: 'extension',
        appId: rp.appId,
        govFamilyId: rp.portalId || '',
        reason: isSub ? 'portal_list_table_sync' : 'portal_draft_link_gid'
      })
    }).catch(() => null);
    if (res && res.ok) {
      if (!silent) {
        extPortalAllAppsCache.fetchedAtMs = 0;
        await fetchExtPortalTableServerData(true);
        fetchExtTopQueueApplications(true);
        showToast(`✅ "${rp.nameBn || rp.docNumber}" সার্ভারে সিঙ্ক হয়েছে!`);
      }
      return true;
    }
    if (!silent) showToast(`❌ সিঙ্ক ব্যর্থ: ${res?.json?.error || res?.status || 'সার্ভার ত্রুটি'}`);
    return false;
  }

  function enhanceExtPortalApplicationsTable(forceRedraw = false, opts = {}) {
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) {
      document.querySelectorAll('#fc-ext-tbl-summary-bar, [data-fc-tbl-col="1"]').forEach((el) => el.remove());
      document.querySelectorAll('tr.fc-ext-tbl-row-hidden').forEach((tr) => tr.classList.remove('fc-ext-tbl-row-hidden'));
      document.querySelectorAll('tr[data-fc-ext-tbl-sig]').forEach((tr) => delete tr.dataset.fcExtTblSig);
      ['fc-ext-tbl-export-modal', 'fc-ext-not-submitted-modal', 'fc-ext-tbl-detail-modal', 'fc-ext-tbl-gps-modal'].forEach((id) => {
        const m = document.getElementById(id);
        if (m) m.style.display = 'none';
      });
      return false;
    }
    // If the Bookmarklet already enhanced this table, avoid duplicate injection
    if (document.querySelector('.fc-bm-tbl-summary-bar')) return false;
    const ctx = detectExtPortalListContext(document);
    if (!ctx || !ctx.tableEl) return false;
    ensureExtPortalTableStyles();
    extPortalLastCtx = ctx;
    // Page-observed & on-demand: NEVER auto-fetch full 2000-app DB on page open.

    const { tableEl, wrapEl, listType } = ctx;
    const ths = Array.from(tableEl.querySelectorAll('thead tr th')).filter((th) => !th.hasAttribute('data-fc-tbl-col'));
    const colMap = { serial: -1, portalId: -1, source: -1, name: -1, doc: -1, dob: -1, progress: -1, date: -1, verify: -1 };
    ths.forEach((th, i) => {
      const raw = normalizeBn(th.getAttribute('aria-label') || th.textContent || '').toLowerCase();
      if (raw === '#') colMap.serial = i;
      else if (raw.includes('আবেদন আইডি') || raw.includes('ফ্যামিলি কার্ড আইডি')) colMap.portalId = i;
      else if (raw === 'উৎস') colMap.source = i;
      else if (raw.includes('আবেদনকারীর নাম') || raw.includes('নাম')) colMap.name = i;
      else if (raw.includes('পরিচয়পত্র') || raw.includes('পরিচয়পত্র') || raw.includes('জন্ম নম্বর')) colMap.doc = i;
      else if (raw.includes('জন্ম তারিখ')) colMap.dob = i;
      else if (raw.includes('অগ্রগতি')) colMap.progress = i;
      else if (raw.includes('তারিখ') || raw.includes('আপডেট')) colMap.date = i;
      else if (raw.includes('যাচাই')) colMap.verify = i;
    });
    if (colMap.doc < 0 && colMap.portalId < 0 && colMap.name < 0) return false;

    const cg = tableEl.querySelector('colgroup');
    if (cg && !cg.querySelector('col[data-fc-tbl-col="1"]')) {
      const c = document.createElement('col');
      c.setAttribute('data-fc-tbl-col', '1');
      cg.appendChild(c);
    }
    const hRow = tableEl.querySelector('thead tr');
    if (hRow && !hRow.querySelector('th[data-fc-tbl-col="1"]')) {
      const th = document.createElement('th');
      th.setAttribute('role', 'columnheader');
      th.setAttribute('scope', 'col');
      th.setAttribute('data-fc-tbl-col', '1');
      th.className = 'text-start fc-ext-tbl-th';
      th.innerHTML = '<span>📍 সার্ভার তথ্য ও লোকেশন</span>';
      hRow.appendChild(th);
    }

    const index = buildExtServerLookupIndex();
    const tbody = tableEl.querySelector('tbody');
    const trs = tbody ? Array.from(tbody.children).filter((el) => el.tagName === 'TR') : [];
    const stMeta = {
      submitted: { label: '✅ সার্ভারে সাবমিট', cls: 'st-sub' },
      queued: { label: '⏳ কিউতে অপেক্ষমাণ', cls: 'st-que' },
      in_progress: { label: '✍️ চলমান', cls: 'st-prog' },
      needs_fix: { label: '⚠️ সংশোধন বাকি', cls: 'st-fix' },
      draft: { label: '📝 ড্রাফট', cls: 'st-drf' }
    };
    const isSubList = listType === 'applied' || listType === 'migrated';
    const isDraftList = listType === 'drafts' || listType === 'migration_drafts';

    let totalRows = 0, matchedRows = 0, locRows = 0, unsyncedRows = 0;
    const rowsSnap = [];

    for (const tr of trs) {
      const tds = Array.from(tr.children).filter((el) => el.tagName === 'TD' && !el.hasAttribute('data-fc-tbl-col'));
      let td = tr.querySelector('td[data-fc-tbl-col="1"]');
      if (tds.length < 3) {
        if (td) td.remove();
        tr.classList.remove('fc-ext-tbl-row-hidden');
        continue;
      }
      const cAt = (idx) => (idx >= 0 && idx < tds.length ? tds[idx] : null);
      const portalId = normalizeDigits(normalizeBn(cAt(colMap.portalId)?.textContent || '')).replace(/[^0-9]/g, '');
      const nameCell = cAt(colMap.name);
      const nameBn = normalizeBn(nameCell?.querySelector('.font-weight-bold')?.textContent || nameCell?.textContent || '');
      const nameEn = normalizeBn(nameCell?.querySelector('.caption')?.textContent || '');
      const docCell = cAt(colMap.doc);
      const docNumber = normalizeDigits(docCell?.querySelector('.font-weight-medium')?.textContent || docCell?.textContent || '').replace(/[^0-9]/g, '');
      const dobIso = parseExtBnPortalDate(cAt(colMap.dob)?.textContent || '');
      const canonDoc = (docNumber.length === 13 && dobIso.length >= 4 && !docNumber.startsWith(dobIso.slice(0, 4))) ? `${dobIso.slice(0, 4)}${docNumber}` : docNumber;
      if (!portalId && !docNumber && !nameBn) continue;

      totalRows++;
      const cands = Array.from(new Set([canonDoc, docNumber, docNumber.length === 17 ? docNumber.slice(4) : ''].filter((x) => x.length >= 10)));
      let app = null, house = null, card = null;
      for (const dk of cands) {
        const b = index.byDoc.get(dk);
        if (b) { if (!app && b.app) app = b.app; if (!house && b.house) house = b.house; if (!card && b.card) card = b.card; }
      }
      if (portalId.length >= 6) {
        const gb = index.byGovId.get(portalId);
        if (gb) { if (!app && gb.app) app = gb.app; if (!house && gb.house) house = gb.house; if (!card && gb.card) card = gb.card; }
      }
      const matched = Boolean(app || house || card);
      const s4 = app?.payload?.step4 || {};
      const s11 = app?.payload?.step11_notes?.gps || null;
      let lat = null, lng = null, plusCode = '', accuracy = null;
      for (const src of [house, app, s11, card]) {
        if (src && isValidExtTableCoord(src.lat, src.lng)) {
          lat = Number(src.lat); lng = Number(src.lng);
          accuracy = Number.isFinite(Number(src.accuracy)) && Number(src.accuracy) > 0 ? Math.round(Number(src.accuracy)) : null;
          plusCode = String(src.plusCode || src.plus_code || '').trim() || (typeof encodePlusCode === 'function' ? encodePlusCode(lat, lng) : '');
          break;
        }
      }
      const hasLoc = isValidExtTableCoord(lat, lng);
      const mapsUrl = hasLoc ? `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}` : '';
      const village = String(app?.village || s4.village || house?.village || card?.village || '').trim();
      const ward = String(app?.ward || s4.ward || house?.ward || card?.ward || '').trim();
      const union = String(app?.union || s4.union || house?.union || card?.union || '').trim();
      const addrLine = [village, ward, union].filter(Boolean).join(', ');
      const isExtRowNid = (cand) => {
        const c = normalizeDigits(cand || '').replace(/[^0-9]/g, '');
        if (!c) return true;
        return [canonDoc, docNumber, docNumber.length === 17 ? docNumber.slice(4) : ''].filter(Boolean).some((dk) => dk === c || (c.length === 17 && c.slice(4) === dk));
      };
      const pickExtGovId = (...cands) => {
        for (const raw of cands) {
          const c = normalizeDigits(raw || '').replace(/[^0-9]/g, '');
          if (c.length >= 6 && !isExtRowNid(c)) return c;
        }
        return '';
      };
      const appOwnGovId = pickExtGovId(app?.govFamilyId, app?.gov_family_id);
      const govId = pickExtGovId(app?.govFamilyId, app?.gov_family_id, house?.family_id, card?.family_id);
      const needsSubSync = Boolean(app && isSubList && app.queueStatus !== 'submitted');
      const needsGidLink = Boolean(app && portalId && (!appOwnGovId || (isSubList && appOwnGovId !== portalId)));
      const mobile = String(app?.mobileNumber || house?.contact_phone || card?.mobile_number || '').trim();
      const collector = String(app?.collectorName || house?.collector_name || '').trim();

      if (matched) matchedRows++;
      if (hasLoc) locRows++;
      if (needsSubSync || needsGidLink) unsyncedRows++;
      rowsSnap.push({ portalId, docNumber: canonDoc || docNumber, nameBn, nameEn, dobIso, app, hasLoc, lat, lng, plusCode, mapsUrl, village, ward, union, collector, mobile, needsSubSync, needsGidLink, listType });

      const sig = `${listType}|${portalId}|${docNumber}|${nameBn}|${extPortalIndexVer}|${index.totalApps}|${index.totalHouses}`;
      if (!td) {
        td = document.createElement('td');
        td.setAttribute('data-fc-tbl-col', '1');
        td.className = 'text-start fc-ext-tbl-td';
        tr.appendChild(td);
      }
      if (forceRedraw || tr.dataset.fcExtTblSig !== sig) {
        tr.dataset.fcExtTblSig = sig;
        const rpAttr = escapeHtml(JSON.stringify({ portalId, docNumber: canonDoc || docNumber, nameBn, nameEn, appId: app?.appId || '', village, lat: hasLoc ? lat : null, lng: hasLoc ? lng : null, notes: house?.notes || app?.fixNote || '', mobileNumber: mobile, listType }));
        const qInfo = app ? (stMeta[app.queueStatus] || stMeta.queued) : null;
        const badges = [
          qInfo ? `<span class="fc-ext-tbl-pill ${qInfo.cls}">${qInfo.label}</span>` : (matched ? `<span class="fc-ext-tbl-pill st-map">🏠 সার্ভার ম্যাপ রেকর্ড</span>` : `<span class="fc-ext-tbl-pill st-none">⚪ সার্ভারে নেই</span>`),
          needsSubSync ? `<span class="fc-ext-tbl-pill st-sync">🔄 সিঙ্ক বাকি</span>` : (needsGidLink ? `<span class="fc-ext-tbl-pill st-sync">🆔 ID লিংক বাকি</span>` : '')
        ].filter(Boolean);
        const locHtml = [
          addrLine ? `<strong>📍 ${escapeHtml(addrLine)}</strong>` : '',
          hasLoc ? `<a class="fc-ext-tbl-maplink" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">🗺️ ${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy ? ` (±${toBnDigits(accuracy)}m)` : ''}</a>` : `<span style="color:#94a3b8;font-style:italic;">📍 GPS নেই</span>`,
          plusCode ? `<button type="button" class="fc-ext-tbl-copy" data-fc-ext-copy="${escapeHtml(`${lat.toFixed(5)}, ${lng.toFixed(5)} (${plusCode})`)}">📋 ${escapeHtml(plusCode)}</button>` : ''
        ].filter(Boolean).join(' ');
        const meta = [
          collector ? `👤 ${escapeHtml(collector)}` : '',
          mobile ? `📱 ${escapeHtml(mobile)}` : '',
          app?.memberCount ? `👨‍👩‍👧 ${toBnDigits(app.memberCount)}জন` : '',
          app?.readinessPct ? `📊 ${toBnDigits(app.readinessPct)}%` : ''
        ].filter(Boolean).join(' • ');
        const acts = [
          app ? `<button type="button" class="fc-ext-tbl-btn primary" data-fc-ext-act="detail" data-fc-ext-appid="${escapeHtml(app.appId)}">👁️ তথ্য</button>` : '',
          hasLoc ? `<a class="fc-ext-tbl-btn map" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">🗺️ ম্যাপ</a>` : '',
          `<button type="button" class="fc-ext-tbl-btn gps" data-fc-ext-act="gps" data-fc-ext-row="${rpAttr}">${hasLoc ? '📌 GPS আপডেট' : '📌 GPS সেভ'}</button>`,
          app && (needsSubSync || needsGidLink) ? `<button type="button" class="fc-ext-tbl-btn sync" data-fc-ext-act="sync" data-fc-ext-row="${rpAttr}">${isSubList ? '🔄 সাবমিট সিঙ্ক' : '🆔 ID লিংক'}</button>` : '',
          app && isDraftList ? `<button type="button" class="fc-ext-tbl-btn lock" data-fc-ext-act="claim" data-fc-ext-appid="${escapeHtml(app.appId)}">🔒 লোড</button>` : ''
        ].filter(Boolean).join('');
        td.innerHTML = `<div class="fc-ext-tbl-card"><div class="fc-ext-tbl-badges">${badges.join('')}</div><div class="fc-ext-tbl-loc">${locHtml}</div>${meta ? `<div class="fc-ext-tbl-meta">${meta}</div>` : ''}${app?.fixNote ? `<div class="fc-ext-tbl-note warn">⚠️ ${escapeHtml(app.fixNote)}</div>` : ''}<div class="fc-ext-tbl-actions">${acts}</div></div>`;
      }
      const show = extPortalTableFilter === 'all'
        || (extPortalTableFilter === 'matched' && matched)
        || (extPortalTableFilter === 'has_loc' && hasLoc)
        || (extPortalTableFilter === 'no_loc' && !hasLoc)
        || (extPortalTableFilter === 'unsynced' && (needsSubSync || needsGidLink))
        || (extPortalTableFilter === 'unmatched' && !matched);
      tr.classList.toggle('fc-ext-tbl-row-hidden', !show);
    }

    extPortalLastRows = rowsSnap;
    const extVisibleDocs = [];
    for (const rItem of rowsSnap) {
      if (rItem?.docNumber) extVisibleDocs.push(rItem.docNumber);
      if (rItem?.portalId) extVisibleDocs.push(rItem.portalId);
    }
    extPortalLastVisibleDocs = extVisibleDocs;
    const extUncachedDocs = getExtUncachedPageDocs(extVisibleDocs, normalizeRoomCode(roomCode || 'FC-101'));
    if ((!opts || !opts.skipFetch) && extPortalAutoPageLoad && extUncachedDocs.length > 0) {
      fetchExtPortalTablePageDocs(extUncachedDocs, { force: false }).catch(() => {});
    }

    if (!tableEl.dataset.fcExtTblDelegated) {
      tableEl.dataset.fcExtTblDelegated = '1';
      tableEl.addEventListener('click', (e) => {
        const cp = e.target.closest('[data-fc-ext-copy]');
        if (cp) {
          e.preventDefault(); e.stopPropagation();
          const v = cp.getAttribute('data-fc-ext-copy') || '';
          if (navigator.clipboard && v) navigator.clipboard.writeText(v).catch(() => {});
          showToast(`📋 কপি হয়েছে: ${v}`);
          return;
        }
        const ab = e.target.closest('[data-fc-ext-act]');
        if (!ab) return;
        e.preventDefault(); e.stopPropagation();
        const a = ab.getAttribute('data-fc-ext-act');
        if (a === 'detail') openExtPortalDetailModal(ab.getAttribute('data-fc-ext-appid') || '');
        else if (a === 'claim') selectAndClaimExtApplication(ab.getAttribute('data-fc-ext-appid') || '');
        else if (a === 'gps') openExtPortalGpsModal(safeJsonParse(ab.getAttribute('data-fc-ext-row'), null));
        else if (a === 'sync') syncExtPortalRowToServer(safeJsonParse(ab.getAttribute('data-fc-ext-row'), null), false);
      });
    }

    let bar = wrapEl.querySelector('#fc-ext-tbl-summary-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'fc-ext-tbl-summary-bar';
      bar.className = 'fc-ext-tbl-summary-bar';
      wrapEl.insertBefore(bar, wrapEl.firstChild);
      bar.addEventListener('click', async (e) => {
        const fb = e.target.closest('[data-fc-ext-filter]');
        if (fb) { extPortalTableFilter = fb.getAttribute('data-fc-ext-filter') || 'all'; enhanceExtPortalApplicationsTable(true); return; }
        const ba = e.target.closest('[data-fc-ext-bar]');
        if (!ba) return;
        const act = ba.getAttribute('data-fc-ext-bar');
        if (act === 'load_page') {
          resetExtApiCircuitBreaker();
          const docs = extPortalLastVisibleDocs || [];
          if (!docs.length) { showToast('⚠️ এই পেজে কোনো NID/আইডি পাওয়া যায়নি।'); return; }
          showToast(`📡 এই পেজের ${toBnDigits(docs.length)}টি আইডি লোড হচ্ছে...`);
          fetchExtPortalTablePageDocs(docs, { force: false }).then((didFetch) => {
            if (!didFetch) showToast('✅ এই পেজের সব তথ্য স্মার্ট ক্যাশে আছে!');
          });
        } else if (act === 'toggle_auto_page') {
          extPortalAutoPageLoad = !extPortalAutoPageLoad;
          try { localStorage.setItem('fc_portal_tbl_auto_page', extPortalAutoPageLoad ? '1' : '0'); } catch (_) {}
          showToast(extPortalAutoPageLoad
            ? '⚡ অটো-পেজ চালু — পেজ পাল্টালে শুধু ঐ পেজের সারি লোড হবে!'
            : '🛑 অটো-পেজ বন্ধ — শুধু "📡 পেজ লোড" চাপলেই Worker কল হবে!');
          enhanceExtPortalApplicationsTable(true, { skipFetch: !extPortalAutoPageLoad });
        } else if (act === 'refresh') {
          resetExtApiCircuitBreaker();
          const docs = extPortalLastVisibleDocs || [];
          if (docs.length) {
            showToast(`🔄 এই পেজের ${toBnDigits(docs.length)}টি সারি রিফ্রেশ হচ্ছে...`);
            fetchExtPortalTablePageDocs(docs, { force: true });
          } else {
            showToast('🔄 সার্ভার রিফ্রেশ হচ্ছে...');
            fetchExtPortalTableServerData(true);
          }
        }
        else if (act === 'sync_all') {
          const targets = extPortalLastRows.filter((x) => x.app && (x.needsSubSync || x.needsGidLink));
          let ok = 0;
          for (const t of targets) { if (await syncExtPortalRowToServer({ appId: t.app.appId, portalId: t.portalId, docNumber: t.docNumber, nameBn: t.nameBn, listType: t.listType }, true)) ok++; }
          extPortalAllAppsCache.fetchedAtMs = 0;
          await fetchExtPortalTableServerData(true);
          fetchExtTopQueueApplications(true);
          showToast(`✅ ${toBnDigits(ok)}/${toBnDigits(targets.length)}টি আবেদন সার্ভারে সিঙ্ক হয়েছে!`);
        } else if (act === 'csv') {
          openExtPortalCsvExportModal();
        } else if (act === 'not_submitted_18') {
          openExtNotSubmitted18PlusModal();
        }
      });
    }
    const extTotalSrv = Math.max(index.totalApps, extPortalRoomTotalHint || 0);
    const barSig = `${listType}|${totalRows}|${matchedRows}|${locRows}|${unsyncedRows}|${extTotalSrv}|${index.totalHouses}|${extPortalTableFilter}|${roomCode}|${extUncachedDocs.length}|${extPortalAutoPageLoad ? 1 : 0}`;
    if (bar.dataset.fcBarSig !== barSig) {
      bar.dataset.fcBarSig = barSig;
      const fs = [
        ['all', `সব (${toBnDigits(totalRows)})`],
        ['matched', `✅ সার্ভারে (${toBnDigits(matchedRows)})`],
        ['has_loc', `📍 GPS আছে (${toBnDigits(locRows)})`],
        ['no_loc', `⚠️ GPS নেই (${toBnDigits(Math.max(0, totalRows - locRows))})`],
        ['unsynced', `🔄 সিঙ্ক বাকি (${toBnDigits(unsyncedRows)})`],
        ['unmatched', `⚪ নেই (${toBnDigits(Math.max(0, totalRows - matchedRows))})`]
      ];
      bar.innerHTML = `
        <div class="fc-ext-tbl-stats">
          <strong style="color:#0c4a6e;">📡 আমার সার্ভার (${escapeHtml(roomCode)})</strong>
          <span class="fc-ext-tbl-chip ok">📋 সার্ভার: ${toBnDigits(extTotalSrv)}</span>
          <span class="fc-ext-tbl-chip loc">📍 ম্যাপ: ${toBnDigits(index.totalHouses)}</span>
          <span class="fc-ext-tbl-chip">ম্যাচ: ${toBnDigits(matchedRows)}/${toBnDigits(totalRows)}</span>
          ${extUncachedDocs.length > 0 ? `<span class="fc-ext-tbl-chip warn">⏳ পেজ বাকি: ${toBnDigits(extUncachedDocs.length)}</span>` : '<span class="fc-ext-tbl-chip ok">⚡ পেজ ক্যাশড</span>'}
        </div>
        <div class="fc-ext-tbl-fbar">
          ${fs.map(([k, l]) => `<button type="button" class="fc-ext-tbl-fbtn ${extPortalTableFilter === k ? 'active' : ''}" data-fc-ext-filter="${k}">${l}</button>`).join('')}
          <button type="button" class="fc-ext-tbl-fbtn action" data-fc-ext-bar="load_page">${extUncachedDocs.length > 0 ? `📡 পেজ লোড (${toBnDigits(extUncachedDocs.length)})` : '✅ পেজ লোডকৃত'}</button>
          <button type="button" class="fc-ext-tbl-fbtn ${extPortalAutoPageLoad ? 'active' : ''}" data-fc-ext-bar="toggle_auto_page">⚡ অটো-পেজ: ${extPortalAutoPageLoad ? 'চালু' : 'বন্ধ'}</button>
          ${unsyncedRows > 0 ? `<button type="button" class="fc-ext-tbl-fbtn sync-all" data-fc-ext-bar="sync_all">⚡ সব সিঙ্ক (${toBnDigits(unsyncedRows)})</button>` : ''}
          <button type="button" class="fc-ext-tbl-fbtn action" data-fc-ext-bar="refresh">🔄 পেজ রিফ্রেশ</button>
          <button type="button" class="fc-ext-tbl-fbtn sync-all" data-fc-ext-bar="not_submitted_18">⏳ জমা বাকি (১৮+)</button>
          <button type="button" class="fc-ext-tbl-fbtn" data-fc-ext-bar="csv">📥 CSV এক্সপোর্ট</button>
        </div>
      `;
    }
    return true;
  }

  const EXT_PORTAL_LIST_SPECS = [
    { key: 'drafts', href: '/online-application-family-card/drafts', rootSel: '#family-card-draft-list', title: 'খসড়া নতুন এন্ট্রি তালিকা', slug: 'portal_drafts' },
    { key: 'migration_drafts', href: '/online-application-family-card/migration-drafts', rootSel: '#family-card-halnagad-draft-list', title: 'খসড়া স্থানান্তরিত তালিকা', slug: 'portal_migration_drafts' },
    { key: 'applied', href: '/online-application-family-card/applied', rootSel: '#family-card-applied-list', title: 'জমাকৃত নতুন এন্ট্রি তালিকা', slug: 'portal_applied' },
    { key: 'migrated', href: '/online-application-family-card/migrated', rootSel: '#family-card-migrated-list', title: 'জমাকৃত স্থানান্তরিত তালিকা', slug: 'portal_migrated' },
    { key: 'not_listed', href: '/online-application-family-card/not-listed', rootSel: '#family-card-not-listed-list, #family-card-not-listed', title: 'তালিকাভুক্ত নয় তালিকা', slug: 'portal_not_listed' }
  ];
  const EXT_SERVER_STATUS_SPECS = [
    { key: 'submitted', label: '✅ সাবমিট সম্পন্ন', slug: 'server_submitted' },
    { key: 'submitted_no_gid', label: '🆔 সাবমিট (Gov ID নেই)', slug: 'server_submitted_no_gid' },
    { key: 'queued', label: '⏳ কিউতে অপেক্ষমাণ', slug: 'server_queued' },
    { key: 'in_progress', label: '✍️ এন্ট্রি চলছে', slug: 'server_in_progress' },
    { key: 'needs_fix', label: '⚠️ সংশোধন বাকি', slug: 'server_needs_fix' },
    { key: 'draft', label: '📝 ড্রাফট', slug: 'server_draft' }
  ];

  let extScrapedListsCache = {};
  let extExportAbort = null;

  function extCsvSafeCell(val) {
    let s = String(val ?? '').replace(/\r?\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function extDownloadCsvFile(csvText, filename) {
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 1500);
  }

  async function extDownloadStaggeredCsvs(files = []) {
    let n = 0;
    for (const f of files) {
      if (!f || !f.csv || !f.filename) continue;
      extDownloadCsvFile(f.csv, f.filename);
      n += 1;
      if (files.length > 1) await new Promise((r) => setTimeout(r, 380));
    }
    return n;
  }

  function buildExtPortalRowsCsv(rows = [], fallbackTitle = '') {
    const titleByKey = Object.fromEntries(EXT_PORTAL_LIST_SPECS.map((s) => [s.key, s.title]));
    const hdr = [
      'তালিকা / স্ট্যাটাস', 'ক্রমিক', 'পোর্টাল আইডি', 'উৎস', 'আবেদনকারীর নাম (বাংলা)', 'নাম (ইংরেজি)',
      'এনআইডি/জন্ম নম্বর', 'জন্ম তারিখ', 'অগ্রগতি', 'পোর্টাল তারিখ', 'যাচাই অবস্থা',
      'সার্ভার অবস্থা', 'সার্ভার Gov ID', 'সংগ্রহকারী', 'মোবাইল', 'সদস্য সংখ্যা', 'প্রস্তুতি %',
      'গ্রাম', 'ওয়ার্ড', 'ইউনিয়ন', 'Latitude', 'Longitude', 'Plus Code', 'Google Maps লিংক', 'নোট'
    ];
    const lines = [hdr.map(extCsvSafeCell).join(',')];
    rows.forEach((r, idx) => {
      lines.push([
        r.listTitle || titleByKey[r.listType] || fallbackTitle || r.listType || '',
        r.serial || String(idx + 1),
        r.portalId || '',
        r.portalSource || '',
        r.nameBn || '',
        r.nameEn || '',
        r.docNumber || '',
        r.dobIso || r.dobText || '',
        r.progressText || '',
        r.dateText || '',
        r.verifyStatus || '',
        r.app?.queueStatus || (r.matched ? 'map_record' : 'not_on_server'),
        r.app?.govFamilyId || '',
        r.collector || '',
        r.mobile || '',
        r.app?.memberCount || '',
        r.app?.readinessPct || '',
        r.village || '',
        r.ward || '',
        r.union || '',
        r.hasLoc ? Number(r.lat).toFixed(6) : '',
        r.hasLoc ? Number(r.lng).toFixed(6) : '',
        r.plusCode || '',
        r.mapsUrl || '',
        r.note || r.app?.fixNote || ''
      ].map(extCsvSafeCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  function buildExtServerAppsByStatusCsv(statusKey = 'all') {
    const appsList = (extPortalAllAppsCache.room === normalizeRoomCode(roomCode || 'FC-101') && extPortalAllAppsCache.apps.length >= (extTopQueueApps || []).length)
      ? extPortalAllAppsCache.apps
      : (extTopQueueApps || []);
    const index = buildExtServerLookupIndex();
    const filtered = appsList.filter((a) => {
      if (!a || typeof a !== 'object') return false;
      if (statusKey === 'all') return true;
      if (statusKey === 'submitted_no_gid') return a.queueStatus === 'submitted' && !String(a.govFamilyId || '').trim();
      return String(a.queueStatus || 'queued') === statusKey;
    });
    const hdr = [
      '#', 'App ID', 'সার্ভার স্ট্যাটাস', 'Gov Family ID', 'আবেদনকারীর নাম (বাংলা)', 'নাম (ইংরেজি)',
      'এনআইডি/জন্ম নম্বর', 'জন্ম তারিখ', 'মোবাইল', 'সংগ্রহকারী', 'সদস্য সংখ্যা', 'প্রস্তুতি %',
      'গ্রাম', 'ওয়ার্ড', 'ইউনিয়ন', 'Latitude', 'Longitude', 'Plus Code', 'Google Maps লিংক', 'নোট'
    ];
    const lines = [hdr.map(extCsvSafeCell).join(',')];
    filtered.forEach((a, i) => {
      const s4 = a.payload?.step4 || {};
      const doc = normalizeDigits(a.canonicalDocNumber || '').replace(/[^0-9]/g, '');
      const h = (doc && index.byDoc.get(doc)?.house) || (a.govFamilyId && index.byGovId.get(normalizeDigits(a.govFamilyId).replace(/[^0-9]/g, ''))?.house) || null;
      let lat = null, lng = null, plusCode = '';
      for (const src of [a, h, a.payload?.step11_notes?.gps]) {
        if (src && isValidExtTableCoord(src.lat, src.lng)) {
          lat = Number(src.lat); lng = Number(src.lng);
          plusCode = String(src.plusCode || src.plus_code || '').trim() || (typeof encodePlusCode === 'function' ? encodePlusCode(lat, lng) : '');
          break;
        }
      }
      const hasLoc = isValidExtTableCoord(lat, lng);
      lines.push([
        String(i + 1), a.appId || '', a.queueStatus || '', a.govFamilyId || '',
        a.applicantNameBn || '', a.applicantNameEn || '', a.canonicalDocNumber || '', a.dob || '',
        a.mobileNumber || h?.contact_phone || '', a.collectorName || '', a.memberCount || '', a.readinessPct || '',
        a.village || s4.village || h?.village || '', a.ward || s4.ward || h?.ward || '', a.union || s4.union || h?.union || '',
        hasLoc ? lat.toFixed(6) : '', hasLoc ? lng.toFixed(6) : '', plusCode,
        hasLoc ? `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}` : '',
        a.fixNote || h?.notes || ''
      ].map(extCsvSafeCell).join(','));
    });
    return { csv: '\uFEFF' + lines.join('\r\n'), count: filtered.length };
  }

  async function scrapeExtAllPagesOfCurrentTable(onProgress = () => {}, abortSignal = null) {
    await fetchExtPortalTableServerData(false).catch(() => {});
    const ctx = detectExtPortalListContext(document);
    if (!ctx || !ctx.tableEl) return { rows: [], ctx: null, aborted: false };
    const { tableEl, listType, title } = ctx;
    const dataTable = tableEl.closest('.v-data-table') || ctx.wrapEl;
    const index = buildExtServerLookupIndex();

    const readSnap = () => {
      const ths = Array.from(tableEl.querySelectorAll('thead tr th')).filter((th) => !th.hasAttribute('data-fc-tbl-col'));
      const cm = { serial: -1, portalId: -1, source: -1, name: -1, doc: -1, dob: -1, progress: -1, date: -1, verify: -1 };
      ths.forEach((th, i) => {
        const raw = normalizeBn(th.getAttribute('aria-label') || th.textContent || '').toLowerCase();
        if (raw === '#') cm.serial = i;
        else if (raw.includes('আবেদন আইডি') || raw.includes('ফ্যামিলি কার্ড আইডি')) cm.portalId = i;
        else if (raw === 'উৎস') cm.source = i;
        else if (raw.includes('আবেদনকারীর নাম') || raw.includes('নাম')) cm.name = i;
        else if (raw.includes('পরিচয়পত্র') || raw.includes('পরিচয়পত্র') || raw.includes('জন্ম নম্বর')) cm.doc = i;
        else if (raw.includes('জন্ম তারিখ')) cm.dob = i;
        else if (raw.includes('অগ্রগতি')) cm.progress = i;
        else if (raw.includes('তারিখ') || raw.includes('আপডেট')) cm.date = i;
        else if (raw.includes('যাচাই')) cm.verify = i;
      });
      const tbody = tableEl.querySelector('tbody');
      const trs = tbody ? Array.from(tbody.children).filter((el) => el.tagName === 'TR') : [];
      const rows = [];
      for (const tr of trs) {
        const tds = Array.from(tr.children).filter((el) => el.tagName === 'TD' && !el.hasAttribute('data-fc-tbl-col'));
        if (tds.length < 3) continue;
        const cAt = (i) => (i >= 0 && i < tds.length ? tds[i] : null);
        const portalId = normalizeDigits(normalizeBn(cAt(cm.portalId)?.textContent || '')).replace(/[^0-9]/g, '');
        const nameCell = cAt(cm.name);
        const nameBn = normalizeBn(nameCell?.querySelector('.font-weight-bold')?.textContent || nameCell?.textContent || '');
        const nameEn = normalizeBn(nameCell?.querySelector('.caption')?.textContent || '');
        const docCell = cAt(cm.doc);
        const docNum = normalizeDigits(docCell?.querySelector('.font-weight-medium')?.textContent || docCell?.textContent || '').replace(/[^0-9]/g, '');
        const dobText = normalizeBn(cAt(cm.dob)?.textContent || '');
        const dobIso = parseExtBnPortalDate(dobText);
        const canonDoc = (docNum.length === 13 && dobIso.length >= 4 && !docNum.startsWith(dobIso.slice(0, 4))) ? `${dobIso.slice(0, 4)}${docNum}` : docNum;
        if (!portalId && !docNum && !nameBn) continue;
        const cands = Array.from(new Set([canonDoc, docNum, docNum.length === 17 ? docNum.slice(4) : ''].filter((x) => x.length >= 10)));
        let app = null, house = null, card = null;
        for (const dk of cands) { const b = index.byDoc.get(dk); if (b) { if (!app && b.app) app = b.app; if (!house && b.house) house = b.house; if (!card && b.card) card = b.card; } }
        if (portalId.length >= 6) { const gb = index.byGovId.get(portalId); if (gb) { if (!app && gb.app) app = gb.app; if (!house && gb.house) house = gb.house; if (!card && gb.card) card = gb.card; } }
        let lat = null, lng = null, plusCode = '';
        for (const src of [house, app, app?.payload?.step11_notes?.gps, card]) {
          if (src && isValidExtTableCoord(src.lat, src.lng)) {
            lat = Number(src.lat); lng = Number(src.lng);
            plusCode = String(src.plusCode || src.plus_code || '').trim() || (typeof encodePlusCode === 'function' ? encodePlusCode(lat, lng) : '');
            break;
          }
        }
        const hasLoc = isValidExtTableCoord(lat, lng);
        const s4 = app?.payload?.step4 || {};
        rows.push({
          listType, listTitle: title,
          serial: normalizeDigits(normalizeBn(cAt(cm.serial)?.textContent || '')).replace(/[^0-9]/g, ''),
          portalId, portalSource: normalizeBn(cAt(cm.source)?.textContent || ''),
          nameBn, nameEn, docNumber: canonDoc || docNum, dobText, dobIso,
          progressText: normalizeBn(cAt(cm.progress)?.textContent || ''),
          dateText: normalizeBn(cAt(cm.date)?.textContent || ''),
          verifyStatus: normalizeBn(cAt(cm.verify)?.textContent || ''),
          app, matched: Boolean(app || house || card),
          collector: String(app?.collectorName || house?.collector_name || '').trim(),
          mobile: String(app?.mobileNumber || house?.contact_phone || card?.mobile_number || '').trim(),
          village: String(app?.village || s4.village || house?.village || card?.village || '').trim(),
          ward: String(app?.ward || s4.ward || house?.ward || card?.ward || '').trim(),
          union: String(app?.union || s4.union || house?.union || card?.union || '').trim(),
          hasLoc, lat, lng, plusCode,
          mapsUrl: hasLoc ? `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}` : '',
          note: String(app?.fixNote || house?.notes || '').trim()
        });
      }
      const pagText = normalizeDigits(normalizeBn(dataTable?.querySelector?.('.v-data-footer__pagination')?.textContent || ''));
      const pm = pagText.match(/(\d+)\s*[-–]\s*(\d+)\s*(?:of|\/|এর)\s*(\d+)/i);
      const pag = pm ? { start: Number(pm[1]), end: Number(pm[2]), total: Number(pm[3]) } : { start: 0, end: 0, total: rows.length };
      return { rows, pag, sig: `${pagText}|${rows.map((r) => `${r.portalId}_${r.docNumber}`).join(',')}` };
    };

    const waitIdle = async (prevSig = '', ms = 8000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (abortSignal?.aborted) return readSnap();
        const loading = Boolean(dataTable?.querySelector?.('.v-data-table__progress .v-progress-linear'));
        const s = readSnap();
        if (!loading && s.rows.length > 0 && (!prevSig || s.sig !== prevSig)) {
          await new Promise((r) => setTimeout(r, 140));
          return readSnap();
        }
        await new Promise((r) => setTimeout(r, 180));
      }
      return readSnap();
    };

    let snap = await waitIdle('', 4000);
    const firstBtn = dataTable?.querySelector?.('button[aria-label="First page"]');
    if (snap.pag.start > 1 && firstBtn && !firstBtn.disabled && !firstBtn.classList.contains('v-btn--disabled')) {
      const old = snap.sig; firstBtn.click(); snap = await waitIdle(old, 7000);
    }

    const dedup = new Map();
    let pageNum = 0, unchanged = 0;
    while (pageNum < 150) {
      if (abortSignal?.aborted) break;
      pageNum += 1;
      for (const r of snap.rows) {
        const k = `${listType}|${r.portalId}|${r.docNumber}|${r.nameBn}`;
        if (!dedup.has(k)) dedup.set(k, r);
      }
      onProgress({ listType, title, page: pageNum, collected: dedup.size, total: snap.pag.total || dedup.size });
      const nextBtn = dataTable?.querySelector?.('button[aria-label="Next page"]');
      if (!nextBtn || nextBtn.disabled || nextBtn.classList.contains('v-btn--disabled')) break;
      if (snap.pag.total > 0 && snap.pag.end >= snap.pag.total) break;
      const old = snap.sig;
      nextBtn.click();
      const ns = await waitIdle(old, 8000);
      if (ns.sig === old) { unchanged += 1; if (unchanged >= 2) break; } else unchanged = 0;
      snap = ns;
    }
    const rows = Array.from(dedup.values());
    extScrapedListsCache[listType] = { listType, title, rows, scrapedAtMs: Date.now() };
    return { rows, ctx, aborted: Boolean(abortSignal?.aborted) };
  }

  async function scrapeExtAllPortalLists(onProgress = () => {}, abortSignal = null) {
    await fetchExtPortalTableServerData(false).catch(() => {});
    const origPath = typeof location !== 'undefined' ? location.pathname : '';
    const links = Array.from(document.querySelectorAll('.family-card-sidebar a.family-card-nav-item[href]'));
    const targets = [];
    for (const sp of EXT_PORTAL_LIST_SPECS) {
      const a = links.find((el) => String(el.getAttribute('href') || '').endsWith(sp.href));
      if (!a) continue;
      const cnt = parseInt(normalizeDigits(a.querySelector('.v-chip__content')?.textContent || ''), 10);
      if (Number.isFinite(cnt) && cnt === 0) { extScrapedListsCache[sp.key] = { listType: sp.key, title: sp.title, rows: [], scrapedAtMs: Date.now() }; continue; }
      targets.push({ sp, a, cnt: Number.isFinite(cnt) ? cnt : 0 });
    }
    for (let i = 0; i < targets.length; i++) {
      if (abortSignal?.aborted) break;
      const { sp, a, cnt } = targets[i];
      onProgress({ stage: 'switch', listIndex: i + 1, listTotal: targets.length, title: sp.title, collected: 0, total: cnt });
      if (!document.querySelector(sp.rootSel)) {
        a.click();
        const t0 = Date.now();
        while (Date.now() - t0 < 8000) {
          if (abortSignal?.aborted) break;
          if (document.querySelector(`${sp.rootSel} .v-data-table table tbody tr`)) break;
          await new Promise((r) => setTimeout(r, 200));
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      if (abortSignal?.aborted) break;
      await scrapeExtAllPagesOfCurrentTable((p) => onProgress({ stage: 'scrape', listIndex: i + 1, listTotal: targets.length, ...p }), abortSignal);
    }
    if (origPath) { const back = links.find((el) => String(el.getAttribute('href') || '') === origPath); if (back) back.click(); }
  }

  function openExtPortalCsvExportModal() {
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) {
      const m = document.getElementById('fc-ext-tbl-export-modal');
      if (m) m.style.display = 'none';
      return;
    }
    let modal = document.getElementById('fc-ext-tbl-export-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fc-ext-tbl-export-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:2147483645;background:rgba(15,23,42,0.74);display:none;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans Bengali",sans-serif;';
      modal.innerHTML = `
        <div style="background:#fff;width:100%;max-width:660px;max-height:90vh;overflow-y:auto;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,0.45);border:2px solid #0284c7;color:#0f172a;">
          <div style="position:sticky;top:0;display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:linear-gradient(135deg,#0b1e3b,#0369a1);color:#fff;">
            <strong>📥 CSV এক্সপোর্ট সেন্টার (সব আবেদন ও প্রতিটি স্ট্যাটাস)</strong>
            <button type="button" id="fc-ext-exp-close" style="border:none;background:rgba(255,255,255,0.2);color:#fff;border-radius:8px;padding:5px 11px;font-weight:800;cursor:pointer;">✕ বন্ধ</button>
          </div>
          <div id="fc-ext-exp-body" style="padding:14px 16px;display:flex;flex-direction:column;gap:12px;font-size:12.5px;"></div>
        </div>
      `;
      document.body.appendChild(modal);
      const cl = () => { if (extExportAbort) { try { extExportAbort.abort(); } catch (_) {} extExportAbort = null; } modal.style.display = 'none'; };
      modal.addEventListener('click', (e) => { if (e.target === modal) cl(); });
      modal.querySelector('#fc-ext-exp-close').onclick = cl;
    }

    const render = () => {
      const bodyEl = modal.querySelector('#fc-ext-exp-body');
      const ctx = detectExtPortalListContext(document) || extPortalLastCtx || { listType: 'list', title: 'বর্তমান তালিকা' };
      const dateTag = new Date().toISOString().slice(0, 10);
      const allSrv = (extPortalAllAppsCache.room === normalizeRoomCode(roomCode || 'FC-101') && extPortalAllAppsCache.apps.length >= (extTopQueueApps || []).length)
        ? extPortalAllAppsCache.apps : (extTopQueueApps || []);
      const srvCnt = { all: allSrv.length, submitted: 0, submitted_no_gid: 0, queued: 0, in_progress: 0, needs_fix: 0, draft: 0 };
      for (const a of allSrv) {
        const st = String(a?.queueStatus || 'queued');
        if (srvCnt[st] !== undefined) srvCnt[st] += 1;
        if (st === 'submitted' && !String(a?.govFamilyId || '').trim()) srvCnt.submitted_no_gid += 1;
      }
      const cached = Object.values(extScrapedListsCache).filter((x) => x && x.rows && x.rows.length > 0);
      const totalCached = cached.reduce((s, x) => s + x.rows.length, 0);

      bodyEl.innerHTML = `
        <div id="fc-ext-exp-prog" style="display:none;background:#eff6ff;border:1.5px solid #3b82f6;border-radius:10px;padding:10px 12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong id="fc-ext-exp-prog-txt" style="color:#1e40af;">⏳ সংগ্রহ চলছে...</strong>
            <button type="button" id="fc-ext-exp-cancel" style="border:none;background:#dc2626;color:#fff;border-radius:6px;padding:4px 10px;font-weight:800;cursor:pointer;">⏹️ থামান</button>
          </div>
        </div>
        <div style="background:#f0f9ff;border:1.5px solid #7dd3fc;border-radius:10px;padding:11px 12px;">
          <div style="font-weight:800;color:#0c4a6e;margin-bottom:6px;">📋 ১. পোর্টাল তালিকা এক্সপোর্ট (${escapeHtml(ctx.title)})</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button type="button" class="fc-ext-tbl-btn" data-eexp="cur_page">📄 এই পেজ (${toBnDigits(extPortalLastRows.length)})</button>
            <button type="button" class="fc-ext-tbl-btn primary" data-eexp="cur_all">📚 এই তালিকার সব পেজ CSV</button>
            <button type="button" class="fc-ext-tbl-btn sync" data-eexp="all_lists">🚀 পোর্টালের সব স্ট্যাটাস তালিকা সংগ্রহ</button>
          </div>
          ${cached.length ? `
            <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #7dd3fc;display:flex;flex-wrap:wrap;gap:5px;">
              <button type="button" class="fc-ext-tbl-btn primary" data-eexp="dl_combined">📦 সব তালিকা মাস্টার CSV (${toBnDigits(totalCached)})</button>
              <button type="button" class="fc-ext-tbl-btn sync" data-eexp="dl_each">⚡ প্রতিটি স্ট্যাটাস আলাদা CSV (${toBnDigits(cached.length)} ফাইল)</button>
              ${cached.map((c) => `<button type="button" class="fc-ext-tbl-btn map" data-eexp="dl_one" data-ekey="${escapeHtml(c.listType)}">📄 ${escapeHtml(c.title.replace(' তালিকা', ''))} (${toBnDigits(c.rows.length)})</button>`).join('')}
            </div>
          ` : ''}
        </div>
        <div style="background:#f0fdf4;border:1.5px solid #86efac;border-radius:10px;padding:11px 12px;">
          <div style="font-weight:800;color:#166534;margin-bottom:6px;">🗄️ ২. আমার সার্ভারের সব আবেদন — প্রতিটি স্ট্যাটাস CSV (মোট ${toBnDigits(srvCnt.all)}টি)</div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px;">
            <button type="button" class="fc-ext-tbl-btn primary" data-eexp="srv_one" data-ekey="all">📦 সব স্ট্যাটাস মাস্টার CSV (${toBnDigits(srvCnt.all)})</button>
            <button type="button" class="fc-ext-tbl-btn sync" data-eexp="srv_sep">⚡ প্রতিটি স্ট্যাটাস আলাদা CSV</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;">
            ${EXT_SERVER_STATUS_SPECS.map((s) => `<button type="button" class="fc-ext-tbl-btn ${srvCnt[s.key] > 0 ? 'gps' : ''}" data-eexp="srv_one" data-ekey="${escapeHtml(s.key)}" ${srvCnt[s.key] === 0 ? 'disabled style="opacity:0.45;"' : ''}>${s.label} (${toBnDigits(srvCnt[s.key] || 0)})</button>`).join('')}
          </div>
        </div>
      `;

      const pBox = bodyEl.querySelector('#fc-ext-exp-prog');
      const pTxt = bodyEl.querySelector('#fc-ext-exp-prog-txt');
      const cBtn = bodyEl.querySelector('#fc-ext-exp-cancel');
      if (cBtn) cBtn.onclick = () => { if (extExportAbort) extExportAbort.abort(); };

      bodyEl.onclick = async (ev) => {
        const btn = ev.target.closest('[data-eexp]');
        if (!btn || btn.disabled) return;
        const a = btn.getAttribute('data-eexp');
        const k = btn.getAttribute('data-ekey') || '';
        if (a === 'cur_page') {
          extDownloadCsvFile(buildExtPortalRowsCsv(extPortalLastRows, ctx.title), `familycard_${ctx.listType || 'page'}_page_${dateTag}.csv`);
        } else if (a === 'cur_all') {
          extExportAbort = new AbortController(); pBox.style.display = 'block';
          const res = await scrapeExtAllPagesOfCurrentTable((p) => { pTxt.textContent = `⏳ ${p.title}: পেজ ${toBnDigits(p.page)} • ${toBnDigits(p.collected)}/${toBnDigits(p.total)}`; }, extExportAbort.signal);
          extExportAbort = null; pBox.style.display = 'none';
          if (res.rows.length) extDownloadCsvFile(buildExtPortalRowsCsv(res.rows, ctx.title), `familycard_${ctx.listType}_all_${res.rows.length}_${dateTag}.csv`);
          render();
        } else if (a === 'all_lists') {
          extExportAbort = new AbortController(); pBox.style.display = 'block';
          await scrapeExtAllPortalLists((p) => { pTxt.textContent = `⏳ [${toBnDigits(p.listIndex)}/${toBnDigits(p.listTotal)}] ${p.title}: ${toBnDigits(p.collected)}/${toBnDigits(p.total)}`; }, extExportAbort.signal);
          extExportAbort = null; pBox.style.display = 'none';
          render();
        } else if (a === 'dl_combined') {
          const allR = Object.values(extScrapedListsCache).flatMap((x) => x?.rows || []);
          if (allR.length) extDownloadCsvFile(buildExtPortalRowsCsv(allR, 'সব তালিকা'), `familycard_portal_all_${allR.length}_${dateTag}.csv`);
        } else if (a === 'dl_each') {
          const files = EXT_PORTAL_LIST_SPECS.map((sp) => ({ sp, c: extScrapedListsCache[sp.key] })).filter(({ c }) => c?.rows?.length)
            .map(({ sp, c }) => ({ csv: buildExtPortalRowsCsv(c.rows, sp.title), filename: `familycard_${sp.slug}_${c.rows.length}_${dateTag}.csv` }));
          await extDownloadStaggeredCsvs(files);
        } else if (a === 'dl_one') {
          const c = extScrapedListsCache[k]; if (c?.rows?.length) extDownloadCsvFile(buildExtPortalRowsCsv(c.rows, c.title), `familycard_${k}_${c.rows.length}_${dateTag}.csv`);
        } else if (a === 'srv_one') {
          const { csv, count } = buildExtServerAppsByStatusCsv(k || 'all');
          if (count) extDownloadCsvFile(csv, `familycard_server_${k || 'all'}_${count}_${dateTag}.csv`);
        } else if (a === 'srv_sep') {
          const files = EXT_SERVER_STATUS_SPECS.map((sp) => ({ sp, out: buildExtServerAppsByStatusCsv(sp.key) })).filter(({ out }) => out.count > 0)
            .map(({ sp, out }) => ({ csv: out.csv, filename: `familycard_${sp.slug}_${out.count}_${dateTag}.csv` }));
          await extDownloadStaggeredCsvs(files);
        }
      };
    };
    render();
    modal.style.display = 'flex';
    fetchExtPortalTableServerData(false).then(() => { if (modal.style.display === 'flex') render(); }).catch(() => {});
  }

  const EXT_NOT_LISTED_REASONS = [
    'সিম নিজের এনআইডিতে নয়',
    'এনআইডি নেই / বয়স ১৮-এর কম',
    'অন্যত্র বসবাস / স্থানান্তরিত',
    'তালিকাভুক্তিতে অনিচ্ছুক',
    'ডুপ্লিকেট / অন্য পরিবারে যুক্ত',
    'তথ্য অসম্পূর্ণ'
  ];

  function getActiveExtNotListedDialog(doc = document) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const pathStr = String((typeof location !== 'undefined' && location.pathname) || '').toLowerCase();
    const isNlPage = Boolean(doc.querySelector('#family-card-not-listed-list, #family-card-not-listed')) || pathStr.includes('/not-listed');
    const dialogs = Array.from(doc.querySelectorAll('.v-dialog__content--active .v-dialog--active, .v-dialog.v-dialog--active'));
    for (const dlg of dialogs) {
      const form = dlg?.querySelector?.('form.v-form, form');
      if (!form) continue;
      const labels = Array.from(form.querySelectorAll('label.v-label, label')).map((l) => normalizeBn(l.textContent || ''));
      const hasNameBn = labels.some((t) => t.includes('নাম') && t.includes('বাংলা'));
      const hasNid = labels.some((t) => t.includes('এনআইডি') || t.includes('nid'));
      const hasReason = labels.some((t) => t.includes('মন্তব্য') || t.includes('কারণ'));
      if (hasNameBn && (hasReason || (isNlPage && hasNid))) return dlg;
    }
    return null;
  }

  function collectExtNotListedDialogInputs(dlg) {
    const out = {};
    const form = dlg?.querySelector?.('form.v-form, form') || dlg;
    if (!form) return out;
    for (const wrap of Array.from(form.querySelectorAll('.v-input'))) {
      const lblEl = wrap.querySelector('label.v-label, label');
      const ctrl = wrap.querySelector('textarea, input:not([type="hidden"])');
      if (!lblEl || !ctrl || ctrl.disabled || ctrl.readOnly) continue;
      const lbl = normalizeBn(lblEl.textContent || '');
      if (!out.fatherBn && lbl.includes('পিতার নাম')) out.fatherBn = ctrl;
      else if (!out.motherBn && lbl.includes('মাতার নাম')) out.motherBn = ctrl;
      else if (!out.spouseBn && (lbl.includes('স্বামীর নাম') || lbl.includes('স্বামী'))) out.spouseBn = ctrl;
      else if (!out.nameBn && lbl.includes('নাম') && lbl.includes('বাংলা')) out.nameBn = ctrl;
      else if (!out.nid && (lbl.includes('এনআইডি') || lbl.includes('nid'))) out.nid = ctrl;
      else if (!out.dob && (lbl.includes('জন্ম তারিখ') || lbl.includes('dob'))) out.dob = ctrl;
      else if (!out.mobile && (lbl.includes('মোবাইল') || lbl.includes('mobile'))) out.mobile = ctrl;
      else if (!out.members && lbl.includes('পরিবারের সদস্য সংখ্যা')) out.members = ctrl;
      else if (!out.detailAddress && lbl.includes('বিস্তারিত ঠিকানা')) out.detailAddress = ctrl;
      else if (!out.reason && (lbl.includes('মন্তব্য') || lbl.includes('কারণ'))) out.reason = ctrl;
    }
    return out;
  }

  function fillExtNotListedEntryDialog(rawData, dialogEl = null, opts = {}) {
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) return 0;
    const dlg = dialogEl || getActiveExtNotListedDialog();
    if (!dlg || !rawData) return 0;
    const data = typeof normalizeApplicantPayload === 'function' ? normalizeApplicantPayload(rawData) : rawData;
    const fields = collectExtNotListedDialogInputs(dlg);
    const valOpts = opts.overwriteExisting !== false ? { ignoreUserGuard: true } : { respectNonEmpty: true };
    let count = 0;
    const setF = (inp, val, o = valOpts) => {
      const s = String(val ?? '').trim();
      if (!inp || !s) return false;
      if (setReactiveValue(inp, s, o)) { count++; return true; }
      return false;
    };
    const nameBn = String(data.name_bn || rawData.applicantNameBn || rawData.ladyName || '').trim()
      || (data.name_en && typeof transliterateEnToBn === 'function' ? transliterateEnToBn(data.name_en) : '');
    setF(fields.nameBn, nameBn);
    let fatherBn = String(data.father_name_bn || rawData.fatherNameBn || '').trim();
    let spouseBn = String(data.spouse_name_bn || rawData.spouseNameBn || '').trim();
    if (!spouseBn && fatherBn && /^(?:স্বামী|husband)\s*[:：\-]/i.test(fatherBn)) {
      spouseBn = fatherBn.replace(/^(?:স্বামী|husband)\s*[:：\-]\s*/i, '').trim();
      fatherBn = '';
    }
    setF(fields.fatherBn, fatherBn);
    setF(fields.motherBn, String(data.mother_name_bn || rawData.motherNameBn || '').trim());
    setF(fields.spouseBn, spouseBn);
    const resolvedDoc = typeof resolveDocNumberAndType === 'function' ? resolveDocNumberAndType(data) : { docNumber: '' };
    const nidDigits = normalizeDigits(String(resolvedDoc.docNumber || data.nid_number || data.doc_number || rawData.canonicalDocNumber || '')).replace(/[^0-9]/g, '');
    setF(fields.nid, nidDigits);
    const rawDob = String(data.dob || rawData.dob || '').trim();
    setF(fields.dob, parseExtBnPortalDate(rawDob) || rawDob);
    const mob = normalizeDigits(String(data.mobile_number || rawData.mobileNumber || rawData.mobile_number || '')).replace(/[^0-9]/g, '');
    setF(fields.mobile, mob);
    const memNum = Number(rawData.memberCount ?? rawData.member_count ?? 0);
    if (Number.isFinite(memNum) && memNum > 0) setF(fields.members, String(Math.round(memNum)));
    const addr = String(rawData.detailAddress || rawData.address || data.address_bn || rawData.village || '').trim();
    setF(fields.detailAddress, addr, { respectNonEmpty: true });
    const reason = String(rawData.reason || rawData.fixNote || rawData.notes || '').trim();
    if (reason) setF(fields.reason, reason, { respectNonEmpty: true });
    return count;
  }

  function enhanceExtNotListedDialog() {
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) {
      document.querySelectorAll('#fc-ext-not-listed-toolbar').forEach((el) => el.remove());
      return false;
    }
    const dlg = getActiveExtNotListedDialog();
    if (!dlg) return false;
    const form = dlg.querySelector('form.v-form, form');
    if (!form || form.querySelector('#fc-ext-not-listed-toolbar')) return Boolean(form);
    const bar = document.createElement('div');
    bar.id = 'fc-ext-not-listed-toolbar';
    bar.style.cssText = 'margin-bottom:14px;padding:10px 12px;border-radius:10px;background:linear-gradient(135deg,#ecfeff 0%,#eff6ff 100%);border:1.5px solid #38bdf8;display:flex;flex-direction:column;gap:7px;font-size:12px;color:#0f172a;';
    bar.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
        <strong style="color:#0c4a6e;">📸 বাদ পড়া তালিকা — NID স্ক্যান ও অটো-ফিল</strong>
        <div style="display:flex;gap:5px;flex-wrap:wrap;">
          <button type="button" data-ext-nl="scan" style="background:linear-gradient(135deg,#0f766e,#0284c7);color:#fff;border:none;border-radius:7px;padding:5px 10px;font-size:11.5px;font-weight:800;cursor:pointer;">📷 ক্যামেরা / AI স্ক্যান</button>
          <button type="button" data-ext-nl="last" style="background:#fff;color:#0f766e;border:1.5px solid #0f766e;border-radius:7px;padding:5px 9px;font-size:11px;font-weight:800;cursor:pointer;">⚡ শেষ স্ক্যান বসান</button>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
        <span style="font-size:10.5px;font-weight:800;color:#475569;">দ্রুত কারণ:</span>
        ${EXT_NOT_LISTED_REASONS.map((r) => `<button type="button" data-ext-nl-reason="${escapeHtml(r)}" style="background:#fff;color:#334155;border:1px solid #cbd5e1;border-radius:999px;padding:2px 8px;font-size:10.5px;font-weight:700;cursor:pointer;">+ ${escapeHtml(r)}</button>`).join('')}
      </div>
    `;
    form.insertBefore(bar, form.firstChild);
    bar.addEventListener('click', (e) => {
      const rb = e.target.closest('[data-ext-nl-reason]');
      if (rb) {
        const reason = rb.getAttribute('data-ext-nl-reason') || '';
        const f = collectExtNotListedDialogInputs(dlg);
        if (f.reason && reason) {
          const cur = String(f.reason.value || '').trim();
          setReactiveValue(f.reason, cur && !cur.includes(reason) ? `${cur}; ${reason}` : reason, { ignoreUserGuard: true });
        }
        return;
      }
      const ab = e.target.closest('[data-ext-nl]');
      if (!ab) return;
      const act = ab.getAttribute('data-ext-nl');
      if (act === 'scan') {
        if (typeof setScanTarget === 'function') setScanTarget('applicant');
        if (typeof openScannerModal === 'function') openScannerModal({ targetType: 'applicant' });
      } else if (act === 'last') {
        if (!lastExtractedData) { showToast('⚠️ কোনো স্ক্যানকৃত ডাটা নেই — আগে স্ক্যান করুন।'); return; }
        const n = fillExtNotListedEntryDialog(lastExtractedData, dlg, { overwriteExisting: true });
        showToast(`✅ শেষ স্ক্যান থেকে ${toBnDigits(n)}টি তথ্য বসানো হয়েছে!`);
      }
    });
    return true;
  }

  function validateExtAdultNid18Plus(rawDoc = '', rawDob = '', asOfDate = new Date()) {
    const nid = normalizeDigits(String(rawDoc || '')).replace(/[^0-9]/g, '');
    if (!nid || /^179\d{10,}$/.test(nid)) return { valid: false, nid, nidKind: '', age: null, dobIso: '' };
    const refDate = asOfDate instanceof Date && !Number.isNaN(asOfDate.getTime()) ? asOfDate : new Date();
    const refYear = refDate.getUTCFullYear();
    let nidKind = '';
    let prefixYear = null;
    if (nid.length === 10) nidKind = 'smart_10';
    else if (nid.length === 13) nidKind = 'old_13';
    else if (nid.length === 17) {
      prefixYear = Number(nid.slice(0, 4));
      if (!Number.isFinite(prefixYear) || prefixYear < 1900 || prefixYear > refYear - 18) return { valid: false, nid, nidKind: 'brc_17', age: null, dobIso: '' };
      nidKind = 'old_17';
    } else return { valid: false, nid, nidKind: '', age: null, dobIso: '' };

    const iso = parseExtBnPortalDate(rawDob);
    let dobDate = null;
    let dobIso = '';
    if (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const [y, m, d] = iso.split('-').map(Number);
      dobDate = new Date(Date.UTC(y, m - 1, d));
      dobIso = iso;
    } else {
      const c = normalizeDigits(String(rawDob || '')).trim();
      const m1 = c.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
      const m2 = c.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
      if (m1) { dobDate = new Date(Date.UTC(+m1[1], +m1[2] - 1, +m1[3])); dobIso = `${m1[1]}-${String(m1[2]).padStart(2, '0')}-${String(m1[3]).padStart(2, '0')}`; }
      else if (m2) { dobDate = new Date(Date.UTC(+m2[3], +m2[2] - 1, +m2[1])); dobIso = `${m2[3]}-${String(m2[2]).padStart(2, '0')}-${String(m2[1]).padStart(2, '0')}`; }
    }
    let age = null;
    if (dobDate && !Number.isNaN(dobDate.getTime())) {
      age = refYear - dobDate.getUTCFullYear();
      const md = refDate.getUTCMonth() - dobDate.getUTCMonth();
      if (md < 0 || (md === 0 && refDate.getUTCDate() < dobDate.getUTCDate())) age -= 1;
      if (age < 18) return { valid: false, nid, nidKind, age, dobIso };
    } else if (prefixYear !== null) {
      age = refYear - prefixYear;
      if (age < 18) return { valid: false, nid, nidKind, age, dobIso: '' };
    }
    return { valid: true, nid, nidKind, age, dobIso };
  }

  function collectExtNotSubmitted18PlusApps(asOfDate = new Date()) {
    const apps = (extPortalAllAppsCache.apps && extPortalAllAppsCache.apps.length >= extTopQueueApps.length) ? extPortalAllAppsCache.apps : extTopQueueApps;
    const houses = extPortalHousesCache.houses || [];
    const houseByNid = new Map();
    for (const h of houses) {
      const d = normalizeDigits(h?.nid_number || h?.nid || String(h?.docId || '').replace(/^nid_/, '')).replace(/[^0-9]/g, '');
      if (d) { houseByNid.set(d, h); if (d.length === 17) houseByNid.set(d.slice(-13), h); }
    }
    const subNids = new Set();
    const draftByNid = new Map();
    const addKey = (col, d, v) => {
      const c = normalizeDigits(d || '').replace(/[^0-9]/g, '');
      if (!c) return;
      if (col instanceof Set) { col.add(c); if (c.length === 17) col.add(c.slice(-13)); }
      else { if (!col.has(c)) col.set(c, v); if (c.length === 17 && !col.has(c.slice(-13))) col.set(c.slice(-13), v); }
    };
    const hasKey = (col, c) => (col instanceof Set ? (col.has(c) || (c.length === 17 && col.has(c.slice(-13)))) : (col.get(c) || (c.length === 17 ? col.get(c.slice(-13)) : null)));

    for (const a of apps) {
      const gid = normalizeDigits(a?.govFamilyId || '').replace(/[^0-9]/g, '');
      if (a?.queueStatus === 'submitted' && gid.length >= 4) addKey(subNids, a.canonicalDocNumber || a.payload?.step1?.docNumber);
    }
    for (const lk of ['applied', 'migrated']) {
      for (const r of (extScrapedListsCache[lk]?.rows || [])) addKey(subNids, r.docNumber);
    }
    for (const lk of ['drafts', 'migration_drafts']) {
      for (const r of (extScrapedListsCache[lk]?.rows || [])) addKey(draftByNid, r.docNumber, lk === 'migration_drafts' ? 'স্থানান্তরিত ড্রাফট' : 'নতুন ড্রাফট');
    }

    const out = [];
    const seen = new Set();
    for (const a of apps) {
      if (!a || typeof a !== 'object') continue;
      const rawDoc = a.canonicalDocNumber || a.payload?.step1?.docNumber || String(a.appId || '').replace(/^APP_/, '');
      const chk = validateExtAdultNid18Plus(rawDoc, a.dob || a.payload?.step1?.dob || '', asOfDate);
      if (!chk.valid) continue;
      const nameBn = String(a.applicantNameBn || a.payload?.step2?.nameBn || '').trim();
      const nameEn = String(a.applicantNameEn || a.payload?.step2?.nameEn || '').trim();
      if (!nameBn && !nameEn) continue;
      if (hasKey(subNids, chk.nid) || hasKey(seen, chk.nid)) continue;
      addKey(seen, chk.nid);
      const h = hasKey(houseByNid, chk.nid);
      const s4 = a.payload?.step4 || {};
      const lat = isValidExtTableCoord(a.lat, a.lng) ? Number(a.lat) : (isValidExtTableCoord(h?.lat, h?.lng) ? Number(h.lat) : null);
      const lng = isValidExtTableCoord(a.lat, a.lng) ? Number(a.lng) : (isValidExtTableCoord(h?.lat, h?.lng) ? Number(h.lng) : null);
      const hasLocation = lat !== null && lng !== null;
      const village = String(a.village || s4.village || h?.village || '').trim();
      const ward = String(a.ward || s4.ward || h?.ward || '').trim();
      const union = String(a.union || s4.union || h?.union || '').trim();
      out.push({
        appId: a.appId || '', nid: chk.nid, nidKind: chk.nidKind, age: chk.age, dobIso: chk.dobIso,
        nameBn, nameEn, mobile: String(a.mobileNumber || a.payload?.step2?.mobile || '').trim(),
        queueStatus: String(a.queueStatus || 'queued'), collectorName: String(a.collectorName || '').trim(),
        village, ward, union, addressLine: [village, ward, union].filter(Boolean).join(', '),
        hasLocation, lat, lng, plusCode: String(a.plusCode || h?.plusCode || '').trim(),
        mapsUrl: hasLocation ? `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}` : '',
        portalDraftLabel: hasKey(draftByNid, chk.nid) || ''
      });
    }
    return out;
  }

  function buildExtNotSubmitted18PlusCsv(entries = []) {
    const hdr = ['#', 'নাম (বাংলা)', 'নাম (ইংরেজি)', 'বৈধ NID', 'বয়স', 'জন্ম তারিখ', 'মোবাইল', 'সার্ভার অবস্থা', 'পোর্টাল ড্রাফট', 'সংগ্রহকারী', 'ঠিকানা', 'Latitude', 'Longitude', 'Plus Code', 'Google Maps'];
    const lines = [hdr.map(extCsvSafeCell).join(',')];
    entries.forEach((it, i) => {
      lines.push([i + 1, it.nameBn, it.nameEn, it.nid, it.age ?? '18+', it.dobIso, it.mobile, it.queueStatus, it.portalDraftLabel, it.collectorName, it.addressLine, it.hasLocation ? it.lat.toFixed(6) : '', it.hasLocation ? it.lng.toFixed(6) : '', it.plusCode, it.mapsUrl].map(extCsvSafeCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  function openExtNotSubmitted18PlusModal() {
    if (typeof isExtRoomFeatureAuthorized === 'function' && !isExtRoomFeatureAuthorized(typeof roomCode !== 'undefined' ? roomCode : '')) {
      const m = document.getElementById('fc-ext-not-submitted-modal');
      if (m) m.style.display = 'none';
      return;
    }
    ensureExtPortalTableStyles();
    let modal = document.getElementById('fc-ext-not-submitted-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fc-ext-not-submitted-modal';
      modal.className = 'fc-ext-tbl-modal';
      modal.innerHTML = `<div class="fc-ext-tbl-card" style="max-width:920px;"><div class="fc-ext-tbl-hdr" style="background:linear-gradient(135deg,#b45309,#0f766e);"><span>⏳ জমা বাকি তালিকা (বৈধ NID ও ১৮+ বয়স • নাম, আইডি ও লোকেশনসহ)</span><button type="button" id="fc-ext-ns18-close" style="background:rgba(255,255,255,.2);color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-weight:800;">✕</button></div><div class="fc-ext-tbl-body" id="fc-ext-ns18-body"></div></div>`;
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });
      modal.querySelector('#fc-ext-ns18-close').onclick = () => { modal.style.display = 'none'; };
      document.body.appendChild(modal);
    }
    let searchTerm = '';
    let crawling = false;
    const render = () => {
      const body = modal.querySelector('#fc-ext-ns18-body');
      if (!body) return;
      const all = collectExtNotSubmitted18PlusApps();
      const q = normalizeDigits(searchTerm).toLowerCase();
      const items = all.filter((it) => !q || normalizeDigits(`${it.nameBn} ${it.nameEn} ${it.nid} ${it.addressLine} ${it.mobile} ${it.collectorName}`).toLowerCase().includes(q));
      body.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-weight:800;color:#92400e;">⏳ মোট জমা বাকি (১৮+ বৈধ NID): ${toBnDigits(items.length)}টি • 📍 GPS: ${toBnDigits(items.filter((x) => x.hasLocation).length)}</span>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <button type="button" class="fc-ext-tbl-fbtn action" data-ext-ns="verify" ${crawling ? 'disabled' : ''}>${crawling ? '⏳ স্ক্যান চলছে...' : '🔄 পোর্টাল মিলিয়ে দেখুন'}</button>
            <button type="button" class="fc-ext-tbl-fbtn sync-all" data-ext-ns="csv" ${items.length === 0 ? 'disabled' : ''}>📥 CSV (${toBnDigits(items.length)})</button>
          </div>
        </div>
        <input type="text" id="fc-ext-ns18-q" value="${escapeHtml(searchTerm)}" placeholder="🔍 নাম, NID বা গ্রাম খুঁজুন..." style="width:100%;padding:6px 9px;border:1px solid #cbd5e1;border-radius:7px;margin-bottom:8px;">
        <div style="max-height:54vh;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;">
          <table style="width:100%;border-collapse:collapse;font-size:11.5px;">
            <thead style="background:#f1f5f9;"><tr><th style="padding:5px 7px;text-align:left;">#</th><th style="padding:5px 7px;text-align:left;">নাম ও বয়স</th><th style="padding:5px 7px;text-align:left;">বৈধ NID</th><th style="padding:5px 7px;text-align:left;">📍 লোকেশন ও GPS</th><th style="padding:5px 7px;text-align:left;">অ্যাকশন</th></tr></thead>
            <tbody>
              ${items.map((it, i) => `<tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:5px 7px;">${toBnDigits(i + 1)}</td>
                <td style="padding:5px 7px;"><b>${escapeHtml(it.nameBn || it.nameEn)}</b><div style="font-size:10px;color:#0f766e;">🎂 ${it.age !== null ? `${toBnDigits(it.age)} বছর` : '১৮+'}${it.dobIso ? ` (${escapeHtml(it.dobIso)})` : ''}</div></td>
                <td style="padding:5px 7px;font-family:monospace;font-weight:800;">${escapeHtml(it.nid)}</td>
                <td style="padding:5px 7px;"><div>📍 ${escapeHtml(it.addressLine || 'ঠিকানা নেই')}</div>${it.hasLocation ? `<a href="${escapeHtml(it.mapsUrl)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;font-weight:700;">🗺️ ${it.lat.toFixed(5)}, ${it.lng.toFixed(5)}</a>` : '<span style="color:#d97706;">GPS নেই</span>'}</td>
                <td style="padding:5px 7px;"><button type="button" class="fc-ext-tbl-btn primary" data-ext-ns-load="${escapeHtml(it.appId)}">⚡ লোড</button></td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
      const qi = body.querySelector('#fc-ext-ns18-q');
      if (qi) {
        qi.oninput = (ev) => {
          searchTerm = ev.target.value || '';
          const pos = ev.target.selectionStart || searchTerm.length;
          render();
          const fresh = modal.querySelector('#fc-ext-ns18-q');
          if (fresh) { fresh.focus(); try { fresh.setSelectionRange(pos, pos); } catch (_) {} }
        };
      }
      body.onclick = async (ev) => {
        const ld = ev.target.closest('[data-ext-ns-load]');
        if (ld) { modal.style.display = 'none'; selectAndClaimExtApplication(ld.getAttribute('data-ext-ns-load')); return; }
        const ab = ev.target.closest('[data-ext-ns]');
        if (!ab) return;
        const a = ab.getAttribute('data-ext-ns');
        if (a === 'csv') {
          extDownloadCsvFile(buildExtNotSubmitted18PlusCsv(items), `familycard_not_submitted_18plus_${items.length}_${new Date().toISOString().slice(0, 10)}.csv`);
        } else if (a === 'verify' && !crawling) {
          crawling = true; render();
          try { await fetchExtPortalTableServerData(true); await scrapeExtAllPortalLists(() => {}); } finally { crawling = false; render(); }
        }
      };
    };
    render();
    modal.style.display = 'flex';
    fetchExtPortalTableServerData(false).then(() => { if (modal.style.display === 'flex') render(); }).catch(() => {});
  }

  // Boot Extension Top Queue Tray AFTER all Portal Table / Export / 18+ / Not-Listed declarations (zero TDZ)
  injectExtTopQueueBar();
  renderExtTopQueueBar();
  fetchExtTopQueueApplications(false);
  setInterval(() => {
    if (!extTopQueueCollapsed) fetchExtTopQueueApplications(false);
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !extTopQueueCollapsed && !isExtApiPausedForRoom(roomCode, false)) fetchExtTopQueueApplications(false);
  });
  window.addEventListener('online', () => {
    flushExtPendingSubmittedApps().then(() => { if (!extTopQueueCollapsed) fetchExtTopQueueApplications(false); });
  });

  // Auto-fill Step 1/2 and Sections 3-11 safely with debounced MutationObserver
  function setupStepObserver() {
    let isRunningExtAutomations = false;
    const FC_EXT_MODAL_IDS = ['fc-s3-cam-modal', 'fc-scanner-modal', 'fc-summary-modal', 'fc-chat-modal', 'fc-timer-modal', 'fc-ext-members-modal', 'fc-ext-house-modal', 'fc-house-note-modal', 'fc-trace-modal', 'fc-ext-tbl-detail-modal', 'fc-ext-tbl-gps-modal', 'fc-ext-tbl-export-modal', 'fc-ext-not-submitted-modal'];
    function isExtModalVisible() {
      return FC_EXT_MODAL_IDS.some((id) => {
        const el = document.getElementById(id);
        return Boolean(el && el.style && el.style.display && el.style.display !== 'none');
      });
    }
    function syncExtModalBodyLock() {
      try {
        if (document.body) {
          document.body.classList.remove('fc-ext-modal-open');
        }
        if (document.documentElement?.classList?.contains('overflow-y-hidden')) {
          const hasActivePortalOverlay = Boolean(
            document.querySelector('.v-dialog--active, .v-overlay--active, .v-navigation-drawer--open, .swal2-container.swal2-backdrop-show')
          );
          if (!hasActivePortalOverlay) {
            document.documentElement.classList.remove('overflow-y-hidden');
          }
        }
      } catch (_) {}
    }

    let lastUserScrollTs = 0;
    let lastUserTypeTs = 0;
    let lastUserDropdownClickTs = 0;
    let deferredExtTimer = null;

    function isUserActivelyInteracting() {
      const now = Date.now();
      if (now - lastUserScrollTs < 450) return true;
      if (now - lastUserTypeTs < 900) return true;
      if (now - lastUserDropdownClickTs < 600) return true;
      if (document.querySelector('.v-menu__content.menuable__content__active, .v-autocomplete__content.menuable__content__active')) return true;
      return false;
    }

    function scheduleDeferredExtAutomation(delayMs = 550) {
      if (deferredExtTimer) return;
      deferredExtTimer = setTimeout(() => {
        deferredExtTimer = null;
        if (!document.hidden && !isRunningExtAutomations && !isExtModalVisible()) {
          if (isUserActivelyInteracting()) {
            scheduleDeferredExtAutomation(550);
          } else {
            runExtensionAutomations();
          }
        }
      }, delayMs);
    }

    if (!window.__fcExtPerfGuardsAttached) {
      window.__fcExtPerfGuardsAttached = true;
      const onPassiveScroll = () => { lastUserScrollTs = Date.now(); };
      window.addEventListener('scroll', onPassiveScroll, { passive: true, capture: true });
      window.addEventListener('wheel', onPassiveScroll, { passive: true });
      window.addEventListener('touchmove', onPassiveScroll, { passive: true });
      const onPassiveType = (e) => {
        if (!e || !e.isTrusted) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) && !t.closest?.('[id^="fc-"]')) {
          lastUserTypeTs = Date.now();
        }
      };
      document.addEventListener('keydown', onPassiveType, { passive: true, capture: true });
      document.addEventListener('input', onPassiveType, { passive: true, capture: true });
      document.addEventListener('pointerdown', (e) => {
        if (!e || !e.isTrusted) return;
        if (e.target?.closest?.('.v-select, .v-autocomplete, .keyboard-datepicker, .v-radio, .v-checkbox, .v-menu__content, .v-autocomplete__content')) {
          lastUserDropdownClickTs = Date.now();
        }
      }, { passive: true, capture: true });
    }
    syncExtModalBodyLock();

    async function runExtensionAutomations() {
      if (document.hidden || activeMediaStream || isRunningExtAutomations || isExtModalVisible()) return;
      if (isUserActivelyInteracting()) {
        scheduleDeferredExtAutomation(550);
        return;
      }
      syncExtModalBodyLock();
      syncPortalSurveyLifecycle();
      isRunningExtAutomations = true;
      try {

      if (typeof enhanceExtPortalApplicationsTable === 'function') enhanceExtPortalApplicationsTable(false);
      if (typeof enhanceExtNotListedDialog === 'function') enhanceExtNotListedDialog();

      if (activeLockedApp) {
        if (!verifyExtPortalMatchesActiveApp()) {
          updateSummaryBadge(false);
          return;
        }
        traceSection3Media();
        await applyExtActiveAppForVisibleTabs(false);
      }

      const curFid = scrapeFamilyId() || '';
      if (curFid) {
        if (!lastExtractedData || (lastExtractedData.family_id && lastExtractedData.family_id !== curFid)) {
          const cachedForFamily = getCachedFamilyScan(curFid, false);
          if (cachedForFamily) {
            lastExtractedData = cachedForFamily;
            updateWidgetPreview(cachedForFamily);
          } else if (typeof window !== 'undefined' && window.__fcMainApplicantStoredFid && window.__fcMainApplicantStoredFid !== curFid) {
            window.__fcMainApplicantStoredFid = '';
          }
        }
      }

      const tab0 = document.querySelector('[data-family-card-tab="0"]');
      const isTab0Visible = Boolean(tab0 && isPanelActiveVisible(tab0));
      if (isTab0Visible && lastExtractedData && !isFillingFormFields && (!lastExtractedData.family_id || !curFid || lastExtractedData.family_id === curFid)) {
        const { docNumber } = resolveDocNumberAndType(lastExtractedData);
        const step0Sig = `${curFid}_${docNumber || ''}`;
        if (docNumber && window.__fcStep0FilledKey !== step0Sig && isStep0BlankForNewSurvey()) {
          window.__fcStep0FilledKey = step0Sig;
          await fillFormFields(lastExtractedData, { overwriteExisting: false });
        }
      }

      const tab1 = document.querySelector('[data-family-card-tab="1"]');
      const isTab1Visible = Boolean(tab1 && isPanelActiveVisible(tab1));
      if (isTab1Visible) {
        injectSection2Toolbar(tab1);
        if (lastExtractedData && !isFillingFormFields && (!lastExtractedData.family_id || !curFid || lastExtractedData.family_id === curFid)) {
          const { docNumber } = resolveDocNumberAndType(lastExtractedData);
          const stepSig = `${curFid}_${docNumber || ''}`;
          if (window.__fcStep1FilledKey !== stepSig) {
            const ok = await fillFormFields(lastExtractedData, { overwriteExisting: false });
            if (ok && window.__fcStep1FilledKey === stepSig) {
              injectSection2Toolbar(tab1);
              showToast('✅ স্টেপ ২: পিতা-মাতা, বৈবাহিক অবস্থা ও ধর্ম অটো-ফিল করা হয়েছে!');
            }
          }
        }
      }
      const isPanelVis = (tabAttr) => {
        const p = document.querySelector(`[data-family-card-tab="${tabAttr}"]`);
        return Boolean(p && isPanelActiveVisible(p));
      };
      traceSection3Media();
      if (isPanelVis('2')) await handleSection4Address();
      if (isPanelVis('3') || isPanelVis('6')) handleSection5AndCrossMatch();
      if (isPanelVis('4')) await handleSection6Bank();
      if (isPanelVis('8')) await handleSectionNominee();
      if (isPanelVis('5')) {
        captureExtPortalOptionCatalog(document.querySelector('[data-family-card-tab="5"]'), 'tab5');
        await handleSection7Eligibility();
      }
      if (isPanelVis('6')) {
        captureExtPortalOptionCatalog(document.querySelector('[data-family-card-tab="6"]'), 'tab6');
        await handleSection8Members();
      }
      if (isPanelVis('10')) handleSection9MoneyUsage();
      if (isPanelVis('7')) await handleSection10EntryUser();
      handleSection11Consent();
      updateSummaryBadge(false);

      // Local Smart Backup only (zero cloud /api/cards or /api/houses traffic)
      const extBackupId = scrapeFamilyId() || (typeof getPrimaryApplicantNid === 'function' ? getPrimaryApplicantNid() : '');
      if (extBackupId && !smartBackupThrottleTimer) {
        smartBackupThrottleTimer = setTimeout(() => {
          smartBackupThrottleTimer = null;
          triggerSmartCloudBackup('extension_step_change', false);
        }, 6000);
      }
      } finally {
        isRunningExtAutomations = false;
      }
    }

    let observerTimer = null;
    const observer = new MutationObserver((mutations) => {
      if (isRunningExtAutomations || isExtModalVisible() || document.hidden || isUserActivelyInteracting()) return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.closest?.('.v-select, .v-autocomplete, .keyboard-datepicker')) && !ae.closest('[id^="fc-"]')) return;
      const hasPortalMutation = mutations.some(m => {
        const t = m.target;
        if (!t || t.nodeType !== 1) return false;
        if (t.closest('[id^="fc-"], [data-fc-tbl-col], [class*="fc-"], .fc-card-scan-btn, .v-ripple__container, .v-ripple__animation, .v-menu__content, .v-overlay, .v-tooltip__content, .v-snack')) return false;
        return true;
      });
      if (!hasPortalMutation) return;
      clearTimeout(observerTimer);
      observerTimer = setTimeout(runExtensionAutomations, 250);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class']
    });

    setTimeout(runExtensionAutomations, 30);
    setInterval(() => {
      if (!document.hidden && !isExtModalVisible()) runExtensionAutomations();
    }, 4000);

    document.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('#fc-trace-btn')) {
        openTraceExplorerModal('all');
        return;
      }
      if (!e.isTrusted) return;
      if (e.target?.closest?.('.v-menu__content .v-list-item, .v-autocomplete__content .v-list-item')) {
        setTimeout(() => {
          const isVis = (t) => {
            const p = document.querySelector(`[data-family-card-tab="${t}"]`);
            return p && isPanelActiveVisible(p) ? p : null;
          };
          if (isVis('1')) {
            const t1 = isVis('1');
            const s2 = readStep2FieldState(t1);
            if (lastExtractedData) {
              if (s2.marital) lastExtractedData.marital_status = s2.marital;
              if (s2.religion) lastExtractedData.religion = s2.religion;
            }
            if (isVis('5')) handleSection7Eligibility(false);
            injectSection2Toolbar(t1);
          }
          if (isVis('3')) {
            injectSection5Toolbar(isVis('3'));
            if (isVis('5')) handleSection7Eligibility(false);
            if (isVis('10')) handleSection9MoneyUsage(false);
          }
          if (isVis('5')) {
            handleSection7Eligibility(false);
            if (isVis('10')) handleSection9MoneyUsage(false);
          }
        }, 75);
      }
      const stepItem = e.target.closest('.family-card-form-step, .v-expansion-panel-header, .v-list-item');
      if (stepItem && lastExtractedData) {
        setTimeout(() => {
          runExtensionAutomations();
        }, 300);
      }
    });
  }

  setupStepObserver();

  let _fcExtProgTimer = null;
  let _fcExtProgStart = 0;

  function updateExtModalProgress(pct, stageText = '', headlineText = '') {
    const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    const loadBox = document.getElementById('fc-modal-loading');
    const txtEl = document.getElementById('fc-modal-loading-text') || (loadBox && loadBox.querySelector('p'));
    const fillEl = document.getElementById('fc-modal-progress-fill');
    const stageEl = document.getElementById('fc-modal-progress-stage');
    const pctEl = document.getElementById('fc-modal-progress-pct');
    const sec = _fcExtProgStart ? Math.max(0, Math.round((Date.now() - _fcExtProgStart) / 1000)) : 0;
    if (txtEl) txtEl.textContent = headlineText || `AI দিয়ে ডকুমেন্ট বিশ্লেষণ চলছে... (${toBnDigits(p)}%)`;
    if (fillEl) fillEl.style.width = `${p}%`;
    if (stageEl && stageText) stageEl.textContent = `ধাপ: ${stageText}`;
    if (pctEl) pctEl.textContent = `${p}% • ${sec}s`;
  }

  function startExtModalProgress(headline = 'AI দিয়ে ডকুমেন্ট বিশ্লেষণ চলছে...') {
    if (_fcExtProgTimer) { clearInterval(_fcExtProgTimer); _fcExtProgTimer = null; }
    _fcExtProgStart = Date.now();
    let pct = 10;
    updateExtModalProgress(pct, 'ছবি প্রস্তুত হচ্ছে', `${headline} (১০%)`);
    _fcExtProgTimer = setInterval(() => {
      if (pct < 86) {
        pct = Math.min(86, pct + (pct < 40 ? 8 : pct < 70 ? 5 : 2));
        const st = pct < 35 ? 'ব্যাকগ্রাউন্ড OCR-এ ছবি পাঠানো হচ্ছে'
          : pct < 65 ? 'AI বাংলা ও ইংরেজি তথ্য পড়ছে'
            : 'জন্ম সনদ ইংরেজি সমন্বয় ও যাচাই';
        updateExtModalProgress(pct, st, `${headline} (${toBnDigits(pct)}%)`);
      } else {
        updateExtModalProgress(pct);
      }
    }, 600);
  }

  function stopExtModalProgress(finalPct = 100, stage = 'সম্পন্ন!') {
    if (_fcExtProgTimer) { clearInterval(_fcExtProgTimer); _fcExtProgTimer = null; }
    updateExtModalProgress(finalPct, stage);
  }

  // Listen for messages from extension popup & background progress events
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
      if (req.action === 'ocr_progress') {
        updateExtModalProgress(req.pct, req.stage || '');
        return false;
      }
      if (req.action === 'config_updated') {
        serverUrl = req.serverUrl || serverUrl;
        const prevRoom = roomCode;
        roomCode = normalizeRoomCode(req.roomCode || roomCode);
        if (req.deviceName) myDeviceName = req.deviceName;
        localStorage.setItem('fc_room_code', roomCode);
        localStorage.setItem('fc_device_name', myDeviceName);
        geminiApiKey = req.geminiApiKey !== undefined ? req.geminiApiKey : geminiApiKey;
        deepseekApiKey = req.deepseekApiKey !== undefined ? req.deepseekApiKey : deepseekApiKey;
        aiProvider = req.aiProvider || aiProvider;
        defaultKeySlot = req.defaultKeySlot || defaultKeySlot;
        geminiModel = req.geminiModel || geminiModel;
        deepseekModel = req.deepseekModel || deepseekModel;
        const modalProv = document.getElementById('fc-modal-ai-provider');
        if (modalProv) modalProv.value = aiProvider;
        const modalKey = document.getElementById('fc-modal-default-key');
        if (modalKey) modalKey.value = defaultKeySlot;
        const modalGem = document.getElementById('fc-modal-gemini-model');
        if (modalGem) modalGem.value = geminiModel;
        const modalDs = document.getElementById('fc-modal-deepseek-model');
        if (modalDs) modalDs.value = deepseekModel;
        if (req.s5MfsAccount !== undefined || req.s5Training !== undefined || req.s5TransCount !== undefined || req.s5AbroadDefault !== undefined || req.s5AutoFill !== undefined) {
          saveSection5Config({
            _fromPopup: true,
            ...(req.s5MfsAccount !== undefined ? { mfsAccount: req.s5MfsAccount } : {}),
            ...(req.s5Training !== undefined ? { training: req.s5Training } : {}),
            ...(req.s5TransCount !== undefined ? { transCount: req.s5TransCount } : {}),
            ...(req.s5AbroadDefault !== undefined ? { abroadDefault: req.s5AbroadDefault } : {}),
            ...(req.s5AutoFill !== undefined ? { autoFill: req.s5AutoFill } : {})
          });
          if (typeof autoFillSection5Defaults === 'function') autoFillSection5Defaults({ force: true });
        }
        if (typeof window.__fcRenderModalCostCard === 'function') window.__fcRenderModalCostCard();
        const roomEl = document.getElementById('fc-ui-room');
        if (roomEl) roomEl.textContent = roomCode;
        const chatRoomInp = document.getElementById('fc-chat-room-input');
        if (chatRoomInp) chatRoomInp.value = roomCode;
        const chatNameInp = document.getElementById('fc-chat-device-name');
        if (chatNameInp) chatNameInp.value = myDeviceName;
        if (prevRoom !== roomCode) {
          handleExtRoomCodeChanged(roomCode);
        }
        if (socket) {
          socket.disconnect();
        }
        connectSocket();
        sendResponse({ success: true });
      }
    });
  }
})();
