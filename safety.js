'use strict';
/*
  Safety checks for GoponAdda anonymous chat. Zero dependencies.

  checkMessage(text, extraBannedWords) decides whether a chat message may be
  delivered. The goal is to keep conversations inside the app and stop the
  common Bangladesh scam patterns: phone / bKash / Nagad numbers, links,
  moving to WhatsApp or Telegram, and money requests. Normal Bangla and
  English chat passes, including plain numbers such as age or year.
*/

const MAX_LENGTH = 1000;

// Modest list: common sexual harassment phrases and slurs, Bangla + English.
// Single words are matched per token (never as a raw substring), so innocent
// words that merely contain a banned string are not blocked.
const DEFAULT_BANNED_WORDS = [
  // English slurs and abuse
  'fuck', 'motherfucker', 'bitch', 'slut', 'whore', 'bastard', 'asshole',
  'cunt', 'dickhead', 'pussy', 'cock', 'nigger', 'nigga', 'faggot',
  'retard', 'tranny',
  // English sexual harassment / solicitation phrases
  'send nudes', 'send nude', 'nude pic', 'nude pics', 'sex chat',
  'video sex', 'phone sex', 'show your body', 'send your photo naked',
  // Bangla slurs and abuse (script)
  'খানকি', 'মাগি', 'বেশ্যা', 'চুদি', 'চুদা', 'হারামি', 'হারামজাদা',
  'শুয়োরের বাচ্চা', 'কুত্তার বাচ্চা', 'বালের', 'বালটা', 'মাদারচোদ',
  'বানচোদ', 'খানকির পোলা', 'মাগির পোলা',
  // Bangla sexual harassment / solicitation phrases (script)
  'সেক্স করবা', 'সেক্স করবে', 'সেক্স করো', 'নগ্ন ছবি', 'উলঙ্গ ছবি',
  'নগ্ন ভিডিও', 'শরীর দেখাও', 'ধর্ষণ করবো', 'ধর্ষণ করব',
  // Transliterated Bangla abuse
  'khanki', 'beshya', 'chudi', 'madarchod', 'banchod', 'haramjada',
  'sex korba', 'sex korbe', 'sex koro', 'nude pathao', 'nude dao',
];

const MESSAGES = {
  empty: 'বার্তা খালি রাখা যাবে না। কিছু লিখে পাঠান।',
  too_long: 'বার্তাটি অনেক বড়। ১০০০ অক্ষরের মধ্যে লিখুন।',
  contact: 'নিরাপত্তার জন্য ফোন নম্বর বা যোগাযোগের তথ্য শেয়ার করা যাবে না।',
  link: 'নিরাপত্তার জন্য লিংক শেয়ার করা যাবে না।',
  money: 'টাকা পাঠানো বা পেমেন্টের অনুরোধ করা যাবে না।',
  banned_word: 'এই ধরনের ভাষা এখানে ব্যবহার করা যাবে না। ভদ্রভাবে কথা বলুন।',
};

function fail(reason) {
  return { ok: false, reason, message: MESSAGES[reason] };
}

// Bangla and fullwidth digits become ASCII so patterns see one alphabet.
function normalizeDigits(text) {
  return text.replace(/[০-৯０-９]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x09e6 && code <= 0x09ef) return String(code - 0x09e6);
    return String(code - 0xff10);
  });
}

const NUMBER_WORDS = {
  zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  'শূন্য': '0', 'এক': '1', 'দুই': '2', 'তিন': '3', 'চার': '4',
  'পাঁচ': '5', 'ছয়': '6', 'সাত': '7', 'আট': '8', 'নয়': '9',
};

// "zero one seven one ..." style spelled-out numbers: only collapse long
// runs (7+ words) so ordinary counting in chat is untouched.
function collapseNumberWords(text) {
  const parts = text.split(/(\s+)/);
  let run = [];
  let out = '';
  const flush = () => {
    if (run.length >= 7) {
      out += run.map((w) => NUMBER_WORDS[w.toLowerCase()]).join('');
    } else {
      out += run.join(' ');
    }
    run = [];
  };
  for (const part of parts) {
    if (/^\s+$/.test(part)) continue;
    const bare = part.replace(/[^\p{L}\p{M}]/gu, '');
    if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, bare.toLowerCase()) && bare === part) {
      run.push(part);
    } else {
      flush();
      out += (out && !out.endsWith(' ') ? ' ' : '') + part + ' ';
    }
  }
  flush();
  return out;
}

function prepare(text) {
  let t = normalizeDigits(String(text));
  t = collapseNumberWords(t);
  // Common link obfuscations: example[.]com, example(.)com
  t = t.replace(/\[\s*\.\s*\]|\(\s*\.\s*\)|\{\s*\.\s*\}/g, '.');
  return t;
}

// ---- Phone numbers -------------------------------------------------------

function hasPhoneNumber(text) {
  // Candidate digit runs allowing spaces, dashes, dots and parentheses
  // between digits, e.g. 01711-123456, 01711 123 456, +880 1711 123456.
  const candidates = text.match(/\+?\d[\d\s\-().]{5,}\d/g) || [];
  for (const cand of candidates) {
    const digits = cand.replace(/\D/g, '');
    if (/^01[3-9]\d{8}$/.test(digits)) return true; // local BD mobile
    if (/^8801[3-9]\d{8}$/.test(digits)) return true; // +880 form
    if (/^008801[3-9]\d{8}$/.test(digits)) return true; // 00880 form
    // Any other explicit international number: + then 10 to 15 digits.
    if (cand.trim().startsWith('+') && digits.length >= 10 && digits.length <= 15) return true;
  }
  return false;
}

// ---- Links ---------------------------------------------------------------

const TLD = '(?:com|net|org|io|me|bd|xyz|online|site|info|co|app|dev|link|' +
  'click|top|shop|store|live|tv|gg|ly|gl|be|to|cc|pro|club|vip|fun|' +
  'world|today|agency|chat|social|dating|love|bet|casino|win|icu|buzz|' +
  'host|press|website|space|tech|digital|global|network|group|zone|' +
  'life|works|company|business|mobi|asia|in|pk|np|lk|uk|us|ca|au|de|' +
  'fr|es|it|nl|ru|cn|jp|kr|sg|my|id|th|vn|ph)';

const LINK_PATTERNS = [
  /\bhttps?:\/\//i,
  /\bhxxps?:\/\//i,
  /\bftp:\/\//i,
  /\bwww\s*\.\s*[a-z0-9-]/i,
  /\bwww\s+dot\s+[a-z0-9-]/i,
  new RegExp('\\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.' + TLD + '\\b', 'i'),
  // Spaced-dot obfuscation: example . com / example .com
  /\b[a-z0-9-]+\s+\.\s*(?:com|net|org|io|xyz|online|site|info|link|click|me)\b/i,
  // example dot com
  /\b[a-z0-9-]+\s+dot\s+(?:com|net|org|io|xyz|online|site|info|link|click|me)\b/i,
  // Bare IP address
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
];

function hasLink(text) {
  return LINK_PATTERNS.some((re) => re.test(text));
}

function hasEmail(text) {
  return /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(text);
}

// ---- Contact / moving off platform ---------------------------------------

const PLATFORM = '(?:whatsapp|telegram|instagram|facebook|messenger|' +
  'imo|signal|discord|snapchat|হোয়াটসঅ্যাপ|হোয়াটস অ্যাপ|টেলিগ্রাম|' +
  'ইনস্টাগ্রাম|ফেসবুক|মেসেঞ্জার|ইমো|সিগন্যাল|ডিসকর্ড)';
const MOVE = '(?:আসো|আসুন|আসেন|যোগাযোগ|মেসেজ\\s*(?:দাও|দিন|করো|করুন)|' +
  'নক\\s*(?:দাও|দিন|করো)|ইনবক্স|ওখানে\\s*কথা|বাইরে\\s*কথা|' +
  'message\\s*me|msg\\s*me|dm\\s*(?:me|koro|dao|koren)|inbox|' +
  'contact\\s*me|add\\s*me|follow\\s*me|chat\\s*there|talk\\s*there|' +
  'aso|asun|jogajog|message\\s*(?:dao|koro|den))';

const CONTACT_PATTERNS = [
  // Platform plus a move-off-platform invitation.
  new RegExp(PLATFORM + '[^\\n]{0,40}' + MOVE, 'i'),
  new RegExp(MOVE + '[^\\n]{0,40}' + PLATFORM, 'i'),
  // Platform id / username sharing: "telegram id rahim123", "ফেসবুক আইডি: rahim"
  new RegExp(PLATFORM + '\\s*(?:id|username|user\\s*name|আইডি|নাম)\\s*(?:is|:|=|\\-)?\\s*[a-z0-9_.]{3,}', 'i'),
  new RegExp('(?:fb|insta|tg|ig)\\s*(?:id|username)\\s*(?:is|:|=|\\-)?\\s*[a-z0-9_.]{3,}', 'i'),
  // Platform plus number talk: "whatsapp number dao"
  new RegExp(PLATFORM + '\\s*(?:number|নম্বর|নাম্বার|no\\b)', 'i'),
  // Asking for a phone number.
  /(?:নম্বর|নাম্বার|number|phone|মোবাইল)\s*(?:টা\s*)?(?:দাও|দিন|দেন|dao|den|din|give|send|share|pathao|পাঠাও)/i,
  /(?:দাও|দিন|dao|den|give|send|share)\s*(?:তোমার\s*|আপনার\s*|your\s*)?(?:নম্বর|নাম্বার|number|phone)/i,
  /(?:তোমার|আপনার|your)\s*(?:ফোন\s*)?(?:নম্বর|নাম্বার|number)\s*(?:কী|কি|কত|\?)/i,
];

const WALLET = /(?:bkash|bikash|বিকাশ|nagad|নগদ|rocket|রকেট|upay|উপায়)/i;

function hasWalletWithNumber(text) {
  if (!WALLET.test(text)) return false;
  // A 5+ digit run next to a wallet mention is an account / agent number.
  // Short amounts such as "বিকাশে ৫০০ টাকা আছে" stay allowed here.
  return /\d{5,}/.test(text.replace(/[\s\-().]/g, ''));
}

function hasContact(text) {
  if (hasPhoneNumber(text)) return true;
  if (hasEmail(text)) return true;
  if (hasWalletWithNumber(text)) return true;
  if (CONTACT_PATTERNS.some((re) => re.test(text))) return true;
  // A bare @handle, or a handle together with a platform / move invitation.
  const handle = text.match(/@[a-z0-9_.]{3,}/i);
  if (handle) {
    if (/^@[a-z0-9_.]{3,}$/i.test(text.trim())) return true;
    if (new RegExp(PLATFORM, 'i').test(text)) return true;
    if (new RegExp(MOVE, 'i').test(text)) return true;
    if (/\b(?:id|username|আইডি|add|follow)\b/i.test(text)) return true;
  }
  return false;
}

// ---- Money requests --------------------------------------------------------

const MONEY_PATTERNS = [
  // Bangla: টাকা পাঠান / পাঠাও / দাও / লাগবে / চাই, and reverse order.
  /টাকা\s*(?:পাঠান|পাঠাও|পাঠা|দাও|দিন|দেন|লাগবে|চাই|দরকার)/,
  /(?:পাঠান|পাঠাও|দাও|দিন)\s*(?:কিছু\s*)?টাকা/,
  /\d+\s*(?:টাকা|taka|tk)\s*(?:পাঠান|পাঠাও|দাও|দিন|লাগবে|চাই|pathao|dao|den)/i,
  /(?:বিকাশে|নগদে|রকেটে|bkash|nagad|rocket)\s*(?:টাকা\s*)?(?:পাঠান|পাঠাও|দাও|দিন|pathao|dao)/i,
  /(?:অগ্রিম|advance)\s*(?:টাকা|payment|পেমেন্ট|fee|ফি)/i,
  /(?:ফি|fee)\s*(?:পাঠান|পাঠাও|দাও|দিন|pathao|dao|send|pay)/i,
  /ধার\s*(?:দাও|দিন|চাই)/,
  // English / transliterated requests.
  /\b(?:send|transfer|give|pay|deposit)\b[^.\n]{0,25}\b(?:money|taka|tk|bdt|dollars?|payment|fee)\b/i,
  /\b(?:money|taka)\b[^.\n]{0,15}\b(?:send|pathao|dao|transfer)\b/i,
  /\bpay\s*me\b/i,
  /\bsend\s*\$\s*\d/i,
  /\btaka\s*(?:pathao|dao|den|lagbe|chai)\b/i,
  /\b(?:pathao|dao)\s*(?:taka|tk)\b/i,
  // Recharge / gift card requests (with a request verb or an amount).
  /(?:রিচার্জ|recharge)\s*(?:করে\s*)?(?:দাও|দিন|দেন|করো|করুন|dao|den|koro|koren|send|give|lagbe|লাগবে|চাই)/i,
  /(?:দাও|দিন|dao|den|send|give|need|লাগবে|চাই)\s*[^.\n]{0,15}(?:রিচার্জ|recharge|gift\s*card|গিফট\s*কার্ড)/i,
  /(?:gift\s*card|গিফট\s*কার্ড)\s*(?:দাও|দিন|dao|den|send|give|লাগবে|চাই|কিনে\s*দাও)/i,
  /\d+\s*(?:টাকার|takar?)\s*(?:রিচার্জ|recharge)/i,
  // Payment demands.
  /(?:পেমেন্ট|payment)\s*(?:করো|করুন|করেন|দাও|দিন|koro|koren|dao|send|pay)/i,
];

function hasMoneyRequest(text) {
  return MONEY_PATTERNS.some((re) => re.test(text));
}

// ---- Banned words ----------------------------------------------------------

function squash(word) {
  // Collapse repeated letters and undo light leetspeak for matching only.
  return word
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
    .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
    .replace(/@/g, 'a').replace(/\$/g, 's')
    .replace(/(.)\1+/g, '$1');
}

const EN_SUFFIXES = ['', 's', 'es', 'ing', 'ed', 'er', 'ers', 'y', 'ies', 'in'];

function tokenMatchesBanned(token, banned) {
  if (token === banned) return true;
  const sqToken = squash(token);
  const sqBanned = squash(banned);
  if (sqToken === sqBanned) return true;
  if (/^[a-z0-9]+$/.test(banned)) {
    // English: allow common suffixes, so "bitches" hits but "dickens" does not.
    return EN_SUFFIXES.some((suf) => suf && sqToken === sqBanned + suf);
  }
  // Bangla: allow short grammatical endings, e.g. খানকির, মাগিরে, চুদবো.
  const tLen = [...token].length;
  const bLen = [...banned].length;
  return token.startsWith(banned) && tLen <= bLen + 4;
}

function hasBannedWord(text, extraBannedWords) {
  const lower = text.toLowerCase();
  // \p{M} keeps Bangla vowel signs attached to their letters.
  const tokens = lower.split(/[^\p{L}\p{M}\p{N}@$]+/u).filter(Boolean);
  const words = DEFAULT_BANNED_WORDS.concat(
    Array.isArray(extraBannedWords) ? extraBannedWords : []
  );
  for (const raw of words) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const banned = raw.trim().toLowerCase();
    if (banned.includes(' ')) {
      const phrase = banned.replace(/\s+/g, ' ');
      if (lower.replace(/\s+/g, ' ').includes(phrase)) return true;
    } else if (tokens.some((tok) => tokenMatchesBanned(tok, banned))) {
      return true;
    }
  }
  return false;
}

// ---- Public API --------------------------------------------------------------

function checkMessage(text, extraBannedWords = []) {
  if (text === null || text === undefined) return fail('empty');
  const raw = String(text);
  if (!raw.trim()) return fail('empty');
  if ([...raw].length > MAX_LENGTH) return fail('too_long');

  const prepared = prepare(raw);

  // Email is contact info even though it also contains a domain.
  if (hasEmail(prepared)) return fail('contact');
  if (hasLink(prepared)) return fail('link');
  if (hasContact(prepared)) return fail('contact');
  if (hasMoneyRequest(prepared)) return fail('money');
  if (hasBannedWord(prepared, extraBannedWords)) return fail('banned_word');
  return { ok: true };
}

const SCAM_SIGNALS = [
  { score: 3, test: (t) => hasPhoneNumber(t) },
  { score: 3, test: (t) => hasLink(t) },
  { score: 2, test: (t) => hasEmail(t) },
  { score: 3, test: (t) => hasWalletWithNumber(t) },
  { score: 3, test: (t) => hasMoneyRequest(t) },
  { score: 2, test: (t) => new RegExp(PLATFORM + '[^\\n]{0,40}' + MOVE, 'i').test(t) },
  // Crypto
  { score: 2, test: (t) => /\b(?:bitcoin|btc|ethereum|usdt|crypto|binance)\b|ক্রিপ্টো|বিটকয়েন/i.test(t) },
  // Investment / guaranteed profit
  { score: 2, test: (t) => /\b(?:invest|investment|trading\s*profit)\b|বিনিয়োগ|লাভের\s*গ্যারান্টি|guaranteed\s*profit|double\s*(?:your\s*)?money|টাকা\s*ডাবল|ডাবল\s*টাকা/i.test(t) },
  // Job offer asking for a fee or advance
  { score: 3, test: (t) => /(?:job|চাকরি|chakri)[^.\n]{0,40}(?:fee|ফি|advance|অগ্রিম|টাকা|taka|payment|পেমেন্ট)|(?:fee|ফি|অগ্রিম)[^.\n]{0,25}(?:job|চাকরি|chakri)/i.test(t) },
  // Recharge / gift card bait
  { score: 2, test: (t) => /(?:recharge|রিচার্জ|gift\s*card|গিফট\s*কার্ড)/i.test(t) },
  // Lottery / prize / free money bait
  { score: 2, test: (t) => /\b(?:lottery|prize|winner|free\s*money)\b|লটারি|পুরস্কার\s*জিতেছেন|ফ্রি\s*টাকা/i.test(t) },
  // Urgency pressure
  { score: 1, test: (t) => /\b(?:urgent|limited\s*time|act\s*now)\b|এখনই|আজকেই|শেষ\s*সুযোগ|তাড়াতাড়ি\s*করুন/i.test(t) },
];

function scamScore(text) {
  if (text === null || text === undefined) return 0;
  const prepared = prepare(String(text));
  if (!prepared.trim()) return 0;
  let score = 0;
  for (const signal of SCAM_SIGNALS) {
    try {
      if (signal.test(prepared)) score += signal.score;
    } catch (err) {
      // A broken signal must never break scoring.
    }
  }
  return score;
}

// ---- Nicknames ---------------------------------------------------------------

const BN_ADJECTIVES = [
  'নীরব', 'হাসিখুশি', 'অচেনা', 'রঙিন', 'মেঘলা', 'শান্ত', 'দুষ্টু',
  'স্বপ্নিল', 'উদাস', 'চঞ্চল', 'গোপন', 'রহস্যময়', 'কৌতূহলী',
  'নির্ভীক', 'স্নিগ্ধ', 'ঝলমলে',
];
const BN_NOUNS = [
  'পথিক', 'পাখি', 'মেঘ', 'নদী', 'তারা', 'বাতাস', 'প্রজাপতি',
  'জোনাকি', 'নাবিক', 'কবি', 'যাত্রী', 'ছায়া', 'ঢেউ', 'চাঁদ',
  'ফড়িং', 'কুয়াশা',
];
const EN_ADJECTIVES = [
  'Silent', 'Happy', 'Curious', 'Gentle', 'Brave', 'Sleepy', 'Sunny',
  'Misty', 'Velvet', 'Cosmic', 'Quiet', 'Playful', 'Golden', 'Midnight',
  'Wandering', 'Cheerful',
];
const EN_NOUNS = [
  'Fox', 'Owl', 'River', 'Star', 'Cloud', 'Wanderer', 'Firefly',
  'Sailor', 'Poet', 'Butterfly', 'Moon', 'Wave', 'Sparrow', 'Comet',
  'Breeze', 'Shadow',
];
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randomNickname(lang) {
  const number = 10 + Math.floor(Math.random() * 90); // 10..99
  const normalized = String(lang || 'bn').toLowerCase();
  if (normalized === 'en' || normalized === 'english' || normalized.startsWith('en-')) {
    return pick(EN_ADJECTIVES) + ' ' + pick(EN_NOUNS) + ' ' + number;
  }
  const bnNumber = String(number).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
  return pick(BN_ADJECTIVES) + ' ' + pick(BN_NOUNS) + ' ' + bnNumber;
}

module.exports = {
  checkMessage,
  scamScore,
  DEFAULT_BANNED_WORDS,
  randomNickname,
};
