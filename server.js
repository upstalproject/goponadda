'use strict';
/*
  GoponAdda (গোপন আড্ডা) - Telegram Mini App anonymous text chat.
  Zero external dependencies: Node built-ins only. Turso in production,
  local SQLite in dev (see db.js). Text-only chat, no media upload,
  no real names or photos: safety by design. Node >= 22.5.
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createDb } = require('./db');
const safety = require('./safety');
let createGroupModule = null;
try { ({ createGroupModule } = require('./group')); } catch (e) { console.error('group module unavailable:', e.message); }

const PORT = Number(process.env.PORT || 7860);
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID || '';
const STARS_ENABLED = process.env.STARS_ENABLED === '1';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';
const CRON_SECRET = process.env.CRON_SECRET || WEBHOOK_SECRET;
const BOT_USERNAME = (process.env.BOT_USERNAME || 'GoponAddaBot').replace(/^@/, '');
const GROUP_INVITE_URL = process.env.GROUP_INVITE_URL || '';
const GROUP_CHAT_ID = process.env.GROUP_CHAT_ID || '';
const TELEGRAM_API_BASE = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, '');
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_SERVERLESS = !!(process.env.VERCEL || process.env.NETLIFY
  || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.SERVERLESS === '1');
const ALLOW_DEV_AUTH = process.env.ALLOW_DEV_AUTH === '1' || NODE_ENV !== 'production';

const PLANS = {
  weekly: { id: 'weekly', stars: Number(process.env.PREMIUM_WEEKLY_PRICE_STARS || 75), days: 7, kind: 'premium',
    title: 'GoponAdda Premium সাপ্তাহিক', description: '৭ দিন gender ও interest filter, priority match, লম্বা chat।', label: 'Premium ৭ দিন' },
  monthly: { id: 'monthly', stars: Number(process.env.PREMIUM_PRICE_STARS || 250), days: 30, kind: 'premium',
    title: 'GoponAdda Premium মাসিক', description: '৩০ দিন gender ও interest filter, priority match, লম্বা chat।', label: 'Premium ৩০ দিন' },
  boost: { id: 'boost', stars: Number(process.env.BOOST_PRICE_STARS || 50), days: 7, kind: 'boost',
    title: 'GoponAdda Priority Boost', description: '৭ দিন match queue তে সবার আগে।', label: 'Boost ৭ দিন' },
};
const INTERESTS = ['গান', 'সিনেমা', 'ক্রিকেট', 'ফুটবল', 'বই', 'ভ্রমণ', 'রান্না', 'গেম', 'প্রযুক্তি', 'কবিতা', 'প্রবাস জীবন', 'চাকরি', 'পড়াশোনা', 'আড্ডা', 'music', 'movies', 'sports', 'travel', 'books', 'gaming', 'tech', 'food'];
const FREE_CHAT_MINUTES = Number(process.env.FREE_CHAT_MINUTES || 30);
const PREMIUM_CHAT_MINUTES = Number(process.env.PREMIUM_CHAT_MINUTES || 24 * 60);

if (NODE_ENV === 'production' && !ADMIN_PASSWORD) {
  console.error('ADMIN_PASSWORD set করা নেই। Production এ admin password বাধ্যতামূলক।');
  if (require.main === module) process.exit(1);
}

const db = createDb();
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT UNIQUE,
  dev_id TEXT UNIQUE,
  nickname TEXT DEFAULT '',
  gender TEXT DEFAULT '',
  looking_for TEXT DEFAULT 'any',
  language TEXT DEFAULT 'bn',
  interests TEXT DEFAULT '[]',
  age_confirmed INTEGER NOT NULL DEFAULT 0,
  onboarded INTEGER NOT NULL DEFAULT 0,
  premium_until TEXT,
  boost_until TEXT,
  banned INTEGER NOT NULL DEFAULT 0,
  ban_reason TEXT DEFAULT '',
  report_count INTEGER NOT NULL DEFAULT 0,
  referral_code TEXT UNIQUE,
  referred_by INTEGER,
  referral_rewarded INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS queue (
  user_id INTEGER PRIMARY KEY,
  gender_filter TEXT DEFAULT '',
  interest_filter TEXT DEFAULT '[]',
  priority INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_a INTEGER NOT NULL,
  user_b INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TEXT,
  ended_by INTEGER,
  a_typing_at TEXT,
  b_typing_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  sender_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  flagged INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id INTEGER NOT NULL,
  blocked_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL,
  reported_id INTEGER NOT NULL,
  chat_id INTEGER,
  reason TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  plan TEXT NOT NULL,
  stars INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  payload TEXT UNIQUE,
  telegram_payment_charge_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS automation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS idx_chats_users ON chats(user_a, user_b, status);
`;

let dbReady = null;
let group = null;
async function initDb() {
  if (!dbReady) {
    dbReady = (async () => {
      await db.exec(SCHEMA);
      if (createGroupModule) {
        group = createGroupModule({
          db, telegramApi,
          config: { groupInviteUrl: GROUP_INVITE_URL, botUsername: BOT_USERNAME, appUrl: APP_URL, groupChatId: GROUP_CHAT_ID },
        });
        if (group && group.init) await group.init();
      }
    })();
  }
  return dbReady;
}

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
const sqlNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
function addDaysIso(days, from) {
  const base = from && new Date(from) > new Date() ? new Date(from) : new Date();
  return new Date(base.getTime() + days * 86400000).toISOString();
}
const isPremium = (u) => !!(u && u.premium_until && new Date(u.premium_until) > new Date());
const isBoosted = (u) => isPremium(u) || !!(u && u.boost_until && new Date(u.boost_until) > new Date());
function parseJson(s, fallback) { try { const v = JSON.parse(s || ''); return v == null ? fallback : v; } catch { return fallback; } }
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, nickname: u.nickname, gender: u.gender, looking_for: u.looking_for,
    language: u.language, interests: parseJson(u.interests, []),
    onboarded: !!u.onboarded, age_confirmed: !!u.age_confirmed,
    is_premium: isPremium(u), premium_until: u.premium_until || null,
    boost_until: u.boost_until || null, referral_code: u.referral_code,
  };
}
function partnerView(u) {
  return { nickname: u.nickname || 'অজানা বন্ধু', gender: u.gender, language: u.language, interests: parseJson(u.interests, []) };
}
async function logEvent(userId, name) {
  try { await db.run('INSERT INTO events (user_id, name) VALUES (?, ?)', [userId || null, name]); } catch {}
}
async function autoLog(job, action, detail) {
  try { await db.run('INSERT INTO automation_log (job, action, detail) VALUES (?, ?, ?)', [job, action, String(detail || '').slice(0, 500)]); } catch {}
}
async function getSetting(key, fallback) {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}
async function setSetting(key, value) {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
}
async function extraBannedWords() {
  return parseJson(await getSetting('banned_words', '[]'), []);
}

async function telegramApi(method, payload) {
  if (!BOT_TOKEN) return { ok: false, description: 'BOT_TOKEN set করা নেই' };
  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    return await resp.json();
  } catch (e) { return { ok: false, description: e.message }; }
}

// Validate Telegram Mini App initData (HMAC) when BOT_TOKEN is set.
function validateInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dataCheck = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  if (calc !== hash) return null;
  try { return JSON.parse(params.get('user') || 'null'); } catch { return null; }
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size < 1024 * 1024) chunks.push(c); });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}
const PUBLIC_DIR = [path.join(__dirname, 'public'), path.join(process.cwd(), 'public')]
  .find((p) => fs.existsSync(p)) || path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(res, file) {
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'Cache-Control': file.startsWith('assets/') ? 'public, max-age=604800' : 'no-cache' });
  res.end(fs.readFileSync(full));
  return true;
}

// rate limit: simple in-memory per user+bucket (best effort on serverless)
const rateBuckets = new Map();
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const arr = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now); rateBuckets.set(key, arr);
  return arr.length > limit;
}

// ---------- auth ----------
async function findOrCreateUser({ telegramId, devId, referral }) {
  let user = null;
  if (telegramId) user = await db.get('SELECT * FROM users WHERE telegram_id = ?', [String(telegramId)]);
  if (!user && devId) user = await db.get('SELECT * FROM users WHERE dev_id = ?', [String(devId)]);
  let isNew = false;
  if (!user) {
    isNew = true;
    const code = crypto.randomBytes(5).toString('hex');
    const r = await db.run(
      'INSERT INTO users (telegram_id, dev_id, referral_code, last_seen_at) VALUES (?, ?, ?, ?)',
      [telegramId ? String(telegramId) : null, devId ? String(devId) : null, code, sqlNow()]);
    user = await db.get('SELECT * FROM users WHERE id = ?', [r.lastInsertRowid]);
    await logEvent(user.id, 'signup');
  } else {
    await db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', [sqlNow(), user.id]);
  }
  // Referral: both sides get 3 days premium, once per invited user.
  if (isNew && referral && referral !== user.referral_code) {
    const inviter = await db.get('SELECT * FROM users WHERE referral_code = ?', [String(referral)]);
    if (inviter && inviter.id !== user.id && !user.referral_rewarded) {
      await db.run('UPDATE users SET referred_by = ?, referral_rewarded = 1, premium_until = ? WHERE id = ?',
        [inviter.id, addDaysIso(3, user.premium_until), user.id]);
      await db.run('UPDATE users SET premium_until = ? WHERE id = ?',
        [addDaysIso(3, inviter.premium_until), inviter.id]);
      await logEvent(user.id, 'referral_reward');
      if (inviter.telegram_id) {
        telegramApi('sendMessage', { chat_id: inviter.telegram_id,
          text: '🎉 আপনার invite এ একজন বন্ধু গোপন আড্ডায় যোগ দিয়েছেন। দুজনেই ৩ দিন Premium পেয়েছেন।' }).catch(() => {});
      }
      user = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
    }
  }
  return user;
}
async function authUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const row = await db.get('SELECT user_id FROM sessions WHERE token = ?', [token]);
  if (!row) return null;
  return db.get('SELECT * FROM users WHERE id = ?', [row.user_id]);
}

// ---------- matching ----------
async function activeChatFor(userId) {
  return db.get(
    `SELECT * FROM chats WHERE status = 'active' AND (user_a = ? OR user_b = ?) ORDER BY id DESC LIMIT 1`,
    [userId, userId]);
}
async function isBlockedEither(a, b) {
  const row = await db.get(
    'SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)',
    [a, b, b, a]);
  return !!row;
}
function compatible(me, other, myFilters, otherFilters) {
  if (other.id === me.id || other.banned || !other.onboarded) return false;
  // Language: same language preferred, bn/en cross allowed only if queue old (handled by caller flag)
  if (myFilters.gender_filter && other.gender !== myFilters.gender_filter) return false;
  if (otherFilters.gender_filter && me.gender !== otherFilters.gender_filter) return false;
  const myInterests = myFilters.interest_filter || [];
  if (myInterests.length) {
    const theirs = parseJson(other.interests, []);
    if (!myInterests.some((i) => theirs.includes(i))) return false;
  }
  const theirInterests = otherFilters.interest_filter || [];
  if (theirInterests.length) {
    const mine = parseJson(me.interests, []);
    if (!theirInterests.some((i) => mine.includes(i))) return false;
  }
  return true;
}
async function tryMatch(me, filters) {
  const waiting = await db.all(
    `SELECT q.*, u.nickname, u.gender, u.language, u.interests, u.banned, u.onboarded,
            u.premium_until, u.boost_until, u.looking_for
     FROM queue q JOIN users u ON u.id = q.user_id
     WHERE q.user_id != ? ORDER BY q.priority DESC, q.created_at ASC LIMIT 50`, [me.id]);
  let best = null; let bestScore = -1;
  for (const w of waiting) {
    const otherFilters = { gender_filter: w.gender_filter || '', interest_filter: parseJson(w.interest_filter, []) };
    if (!compatible(me, w, filters, otherFilters)) continue;
    if (await isBlockedEither(me.id, w.user_id)) continue;
    // Score: same language and shared interests first, priority queue first.
    let score = (w.priority || 0) * 10;
    if (w.language === me.language) score += 5;
    const mine = parseJson(me.interests, []); const theirs = parseJson(w.interests, []);
    score += mine.filter((i) => theirs.includes(i)).length * 2;
    if (score > bestScore) { bestScore = score; best = w; }
  }
  if (!best) return null;
  // Claim: remove both from queue, create chat.
  await db.run('DELETE FROM queue WHERE user_id IN (?, ?)', [me.id, best.user_id]);
  const other = await db.get('SELECT * FROM users WHERE id = ?', [best.user_id]);
  const minutes = (isPremium(me) || isPremium(other)) ? PREMIUM_CHAT_MINUTES : FREE_CHAT_MINUTES;
  const expires = new Date(Date.now() + minutes * 60000).toISOString();
  const r = await db.run('INSERT INTO chats (user_a, user_b, expires_at) VALUES (?, ?, ?)',
    [best.user_id, me.id, expires]);
  await logEvent(me.id, 'match'); await logEvent(other.id, 'match');
  return { chat_id: r.lastInsertRowid, partner: partnerView(other) };
}
async function matchResponse(me) {
  const chat = await activeChatFor(me.id);
  if (chat) {
    const partnerId = chat.user_a === me.id ? chat.user_b : chat.user_a;
    const partner = await db.get('SELECT * FROM users WHERE id = ?', [partnerId]);
    return { status: 'matched', chat_id: chat.id, partner: partnerView(partner), expires_at: chat.expires_at };
  }
  const inQueue = await db.get('SELECT user_id FROM queue WHERE user_id = ?', [me.id]);
  return { status: inQueue ? 'waiting' : 'idle' };
}
async function endChat(chat, byUserId) {
  await db.run("UPDATE chats SET status = 'ended', ended_by = ?, ended_at = ? WHERE id = ? AND status = 'active'",
    [byUserId, sqlNow(), chat.id]);
}

// ---------- Stars payments ----------
async function grantPlan(user, plan) {
  if (plan.kind === 'boost') {
    await db.run('UPDATE users SET boost_until = ? WHERE id = ?', [addDaysIso(plan.days, user.boost_until), user.id]);
  } else {
    await db.run('UPDATE users SET premium_until = ? WHERE id = ?', [addDaysIso(plan.days, user.premium_until), user.id]);
  }
}
async function createInvoice(user, planId) {
  const plan = PLANS[planId];
  if (!plan) return { error: 'Plan পাওয়া যায়নি।', status: 400 };
  if (!STARS_ENABLED) return { error: 'Stars payment এখনো চালু হয়নি। শীঘ্রই আসছে।', status: 503 };
  if (!BOT_TOKEN) return { error: 'Bot token set করা নেই।', status: 503 };
  const payload = `goponadda:${plan.id}:${user.id}:${crypto.randomBytes(8).toString('hex')}`;
  const r = await db.run('INSERT INTO payments (user_id, plan, stars, payload) VALUES (?, ?, ?, ?)',
    [user.id, plan.id, plan.stars, payload]);
  const data = await telegramApi('createInvoiceLink', {
    title: plan.title, description: plan.description, payload,
    currency: 'XTR', prices: [{ label: plan.label, amount: plan.stars }],
  });
  if (!data.ok) {
    await db.run("UPDATE payments SET status = 'failed' WHERE id = ?", [r.lastInsertRowid]);
    return { error: 'Invoice তৈরি হয়নি: ' + (data.description || 'unknown'), status: 502 };
  }
  return { invoice_link: data.result, plan: plan.id, stars: plan.stars };
}
async function handlePreCheckout(query) {
  const payment = await db.get('SELECT * FROM payments WHERE payload = ?', [query.invoice_payload || '']);
  const ok = !!(payment && payment.status === 'pending'
    && query.currency === 'XTR' && query.total_amount === payment.stars);
  await telegramApi('answerPreCheckoutQuery', {
    pre_checkout_query_id: query.id, ok,
    ...(ok ? {} : { error_message: 'Payment যাচাই হয়নি। আবার চেষ্টা করুন।' }),
  });
  return ok;
}
async function handleSuccessfulPayment(msg) {
  const sp = msg.successful_payment;
  const payment = await db.get('SELECT * FROM payments WHERE payload = ?', [sp.invoice_payload || '']);
  if (!payment) { console.error('successful_payment unknown payload'); return false; }
  if (payment.status === 'paid') return true; // idempotent
  if (sp.currency !== 'XTR' || sp.total_amount !== payment.stars) {
    await db.run("UPDATE payments SET status = 'failed' WHERE id = ?", [payment.id]);
    console.error('successful_payment amount mismatch', payment.id);
    return false;
  }
  // Claim exactly once via charge id uniqueness + status transition.
  const claim = await db.run(
    "UPDATE payments SET status = 'paid', telegram_payment_charge_id = ?, paid_at = ? WHERE id = ? AND status = 'pending'",
    [sp.telegram_payment_charge_id, sqlNow(), payment.id]);
  if (!claim.changes) return true;
  const user = await db.get('SELECT * FROM users WHERE id = ?', [payment.user_id]);
  const plan = PLANS[payment.plan];
  if (user && plan) {
    await grantPlan(user, plan);
    await logEvent(user.id, 'purchase_' + plan.id);
    if (msg.chat && msg.chat.id) {
      telegramApi('sendMessage', { chat_id: msg.chat.id,
        text: `✅ ধন্যবাদ! ${plan.title} চালু হয়েছে। গোপন আড্ডায় ফিরে যান।` }).catch(() => {});
    }
  }
  return true;
}
async function refundPayment(payment) {
  const user = await db.get('SELECT * FROM users WHERE id = ?', [payment.user_id]);
  if (!user || !user.telegram_id || !payment.telegram_payment_charge_id) {
    return { ok: false, error: 'Refund এর তথ্য নেই (telegram id বা charge id)।' };
  }
  const data = await telegramApi('refundStarPayment', {
    user_id: Number(user.telegram_id), telegram_payment_charge_id: payment.telegram_payment_charge_id,
  });
  if (!data.ok) return { ok: false, error: data.description || 'refund failed' };
  await db.run("UPDATE payments SET status = 'refunded' WHERE id = ?", [payment.id]);
  const plan = PLANS[payment.plan];
  if (plan) { // revoke benefit immediately
    if (plan.kind === 'boost') await db.run('UPDATE users SET boost_until = NULL WHERE id = ?', [user.id]);
    else await db.run('UPDATE users SET premium_until = NULL WHERE id = ?', [user.id]);
  }
  return { ok: true };
}

// ---------- automation ----------
const AUTOMATION_JOBS = {
  hourly_scan: { label: 'প্রতি ঘণ্টা scam ও report scan', cadence: 'hourly' },
  cleanup: { label: 'পুরনো queue ও chat পরিষ্কার', cadence: 'hourly' },
  daily_report: { label: 'প্রতিদিনের admin report', cadence: 'daily' },
  group_marketing: { label: 'Group এ দৈনিক post', cadence: 'daily' },
};
async function jobEnabled(job) {
  return (await getSetting('automation_' + job, '1')) !== '0';
}
async function runHourlyScan() {
  let banned = 0; let flagged = 0;
  // Auto-ban users with 3+ open reports from different reporters.
  const rows = await db.all(
    `SELECT reported_id, COUNT(DISTINCT reporter_id) AS c FROM reports
     WHERE status = 'open' GROUP BY reported_id HAVING c >= 3`);
  for (const row of rows) {
    const u = await db.get('SELECT * FROM users WHERE id = ?', [row.reported_id]);
    if (u && !u.banned) {
      await db.run("UPDATE users SET banned = 1, ban_reason = 'auto: 3+ reports' WHERE id = ?", [u.id]);
      await db.run('DELETE FROM queue WHERE user_id = ?', [u.id]);
      await db.run("UPDATE chats SET status = 'ended', ended_at = ? WHERE status = 'active' AND (user_a = ? OR user_b = ?)",
        [sqlNow(), u.id, u.id]);
      await autoLog('hourly_scan', 'auto_ban', `user ${u.id} reports ${row.c}`);
      banned++;
    }
  }
  // Flag recent messages with high scam score (filter should have blocked most).
  const recent = await db.all(
    "SELECT id, text FROM messages WHERE flagged = 0 AND created_at >= datetime('now', '-2 hours') LIMIT 500");
  for (const m of recent) {
    if (safety.scamScore && safety.scamScore(m.text) >= 3) {
      await db.run('UPDATE messages SET flagged = 1 WHERE id = ?', [m.id]);
      flagged++;
    }
  }
  return { banned, flagged };
}
async function runCleanup() {
  const q = await db.run("DELETE FROM queue WHERE created_at < datetime('now', '-30 minutes')");
  const c = await db.run(
    "UPDATE chats SET status = 'ended', ended_at = ? WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at < ?",
    [sqlNow(), nowIso()]);
  const s = await db.run("DELETE FROM sessions WHERE created_at < datetime('now', '-90 days')");
  return { queue_removed: q.changes, chats_ended: c.changes, sessions_removed: s.changes };
}
async function statsData() {
  const count = async (sql, p = []) => (await db.get(sql, p)).c;
  const stars = await db.get("SELECT COALESCE(SUM(stars),0) AS s FROM payments WHERE status = 'paid'");
  const starsToday = await db.get(
    "SELECT COALESCE(SUM(stars),0) AS s FROM payments WHERE status = 'paid' AND date(paid_at) = date('now')");
  return {
    users: await count('SELECT COUNT(*) AS c FROM users'),
    onboarded: await count('SELECT COUNT(*) AS c FROM users WHERE onboarded = 1'),
    premium_users: await count("SELECT COUNT(*) AS c FROM users WHERE premium_until > ?", [nowIso()]),
    banned_users: await count('SELECT COUNT(*) AS c FROM users WHERE banned = 1'),
    queue_now: await count('SELECT COUNT(*) AS c FROM queue'),
    active_chats: await count("SELECT COUNT(*) AS c FROM chats WHERE status = 'active'"),
    chats_total: await count('SELECT COUNT(*) AS c FROM chats'),
    messages_total: await count('SELECT COUNT(*) AS c FROM messages'),
    reports_open: await count("SELECT COUNT(*) AS c FROM reports WHERE status = 'open'"),
    new_users_today: await count("SELECT COUNT(*) AS c FROM users WHERE date(created_at) = date('now')"),
    stars_total: stars.s, stars_today: starsToday.s,
    group: group && group.stats ? await group.stats().catch(() => null) : null,
  };
}
async function runDailyReport() {
  const s = await statsData();
  const text = `🌸 গোপন আড্ডা দৈনিক report\nUser: ${s.users} (আজ নতুন ${s.new_users_today})\nPremium: ${s.premium_users}\nChat মোট: ${s.chats_total}, চলমান: ${s.active_chats}\nReport খোলা: ${s.reports_open}, Ban: ${s.banned_users}\nStars আজ: ${s.stars_today}, মোট: ${s.stars_total}`;
  await autoLog('daily_report', 'report', text.replace(/\n/g, ' | '));
  if (ADMIN_TELEGRAM_ID && BOT_TOKEN) {
    await telegramApi('sendMessage', { chat_id: ADMIN_TELEGRAM_ID, text }).catch(() => {});
  }
  return { sent: !!ADMIN_TELEGRAM_ID, stats: s };
}
async function runCronJobs(mode) {
  await initDb();
  const results = [];
  const jobs = mode === 'daily'
    ? ['hourly_scan', 'cleanup', 'daily_report', 'group_marketing']
    : ['hourly_scan', 'cleanup', 'group_marketing'];
  for (const job of jobs) {
    if (!(await jobEnabled(job))) { results.push({ job, ok: true, skipped: 'disabled' }); continue; }
    try {
      let detail;
      if (job === 'hourly_scan') detail = await runHourlyScan();
      else if (job === 'cleanup') detail = await runCleanup();
      else if (job === 'daily_report') detail = await runDailyReport();
      else if (job === 'group_marketing') {
        detail = group && group.runDailyMarketing ? await group.runDailyMarketing(new Date()) : { skipped: 'no_group_module' };
      }
      await autoLog(job, 'run', JSON.stringify(detail).slice(0, 400));
      results.push({ job, ok: true, detail });
    } catch (e) {
      await autoLog(job, 'error', e.message);
      results.push({ job, ok: false, error: e.message });
    }
  }
  await setSetting('automation_last_run', nowIso());
  return results;
}
let lastOpportunistic = 0; let opportunisticRunning = false;
function maybeTriggerAutomation() {
  if (!IS_SERVERLESS && process.env.AUTOMATION_OPPORTUNISTIC !== '1') return null;
  const now = Date.now();
  if (opportunisticRunning || now - lastOpportunistic < 30 * 60 * 1000) return null;
  lastOpportunistic = now; opportunisticRunning = true;
  return runCronJobs('hourly').catch(() => null).finally(() => { opportunisticRunning = false; });
}

// ---------- webhook ----------
async function handleWebhook(req, res) {
  if (WEBHOOK_SECRET && req.headers['x-telegram-bot-api-secret-token'] !== WEBHOOK_SECRET) {
    return send(res, 401, { error: 'bad secret' });
  }
  const update = await readBody(req);
  try {
    await initDb();
    if (update.pre_checkout_query) await handlePreCheckout(update.pre_checkout_query);
    const msg = update.message;
    if (msg && msg.successful_payment) await handleSuccessfulPayment(msg);
    else if (msg && msg.chat && (msg.chat.type === 'group' || msg.chat.type === 'supergroup')) {
      if (group && group.handleUpdate) await group.handleUpdate(update);
    } else if (msg && msg.chat && msg.chat.type === 'private' && typeof msg.text === 'string') {
      const text = msg.text.trim();
      if (text.startsWith('/start')) {
        const ref = text.split(/\s+/)[1] || '';
        const url = APP_URL ? APP_URL + (ref ? `?ref=${encodeURIComponent(ref)}` : '') : '';
        await telegramApi('sendMessage', {
          chat_id: msg.chat.id,
          text: '🌸 গোপন আড্ডায় স্বাগতম। নাম পরিচয় ছাড়া, শুধু লেখায় আড্ডা। ১৮+ দের জন্য।\nনিচের button চেপে শুরু করুন।',
          ...(url ? { reply_markup: { inline_keyboard: [[{ text: '💬 আড্ডা শুরু করুন', web_app: { url } }]] } } : {}),
        });
      } else if (text.startsWith('/premium')) {
        await telegramApi('sendMessage', { chat_id: msg.chat.id,
          text: '⭐ Premium: সাপ্তাহিক ৭৫ Stars, মাসিক ২৫০ Stars। Gender ও interest filter, priority match, লম্বা chat। App খুলে Premium অংশে যান।' });
      } else if (text.startsWith('/rules')) {
        await telegramApi('sendMessage', { chat_id: msg.chat.id,
          text: 'নিয়ম: ১৮+ হতে হবে। Phone, bKash, link বা বাইরের যোগাযোগ দেওয়া যাবে না। ছবি/video পাঠানো যায় না, শুধু লেখা। খারাপ আচরণে report ও ban হবে।' });
      }
    }
    if (update.chat_member || update.my_chat_member) {
      if (group && group.handleUpdate) await group.handleUpdate(update).catch(() => {});
    }
  } catch (e) { console.error('webhook error:', e.message); }
  return send(res, 200, { ok: true });
}

// ---------- admin ----------
async function handleAdmin(req, res, route, method, body, url) {
  if (!ADMIN_PASSWORD) return send(res, 501, { error: 'ADMIN_PASSWORD set করা নেই।' });
  if (req.headers['x-admin-password'] !== ADMIN_PASSWORD) return send(res, 401, { error: 'Admin password ভুল।' });

  if (route === '/api/admin/setup-bot' && method === 'POST') {
    if (!BOT_TOKEN) return send(res, 400, { error: 'BOT_TOKEN env এ যোগ করে আবার deploy করুন।' });
    if (!APP_URL) return send(res, 400, { error: 'APP_URL env এ যোগ করে আবার deploy করুন।' });
    const wh = await telegramApi('setWebhook', {
      url: APP_URL + '/webhook',
      ...(WEBHOOK_SECRET ? { secret_token: WEBHOOK_SECRET } : {}),
      allowed_updates: ['message', 'pre_checkout_query', 'chat_member', 'my_chat_member'],
    });
    const menu = await telegramApi('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'গোপন আড্ডা খুলুন', web_app: { url: APP_URL } },
    });
    const me = await telegramApi('getMe', {});
    const info = await telegramApi('getWebhookInfo', {});
    const ok = !!(wh.ok && menu.ok);
    return send(res, ok ? 200 : 502, {
      ok, bot_username: me.result && me.result.username,
      webhook_url: info.result && info.result.url,
      pending_update_count: info.result && info.result.pending_update_count,
      set_webhook: !!wh.ok, menu_button: !!menu.ok,
      error: ok ? null : (wh.description || menu.description || 'setup failed'),
    });
  }
  if (route === '/api/admin/setup-bot-photo' && method === 'POST') {
    if (!BOT_TOKEN || !APP_URL) return send(res, 400, { error: 'BOT_TOKEN ও APP_URL env এ লাগবে।' });
    const logoUrl = APP_URL + '/assets/logo.jpg';
    let buf;
    try {
      const r = await fetch(logoUrl, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return send(res, 502, { ok: false, logo_url: logoUrl, error: 'Logo পাওয়া যায়নি, HTTP ' + r.status });
      buf = Buffer.from(await r.arrayBuffer());
    } catch (e) { return send(res, 502, { ok: false, logo_url: logoUrl, error: e.message }); }
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) {
      return send(res, 502, { ok: false, logo_url: logoUrl, error: 'Logo file ঠিক JPEG নয়।' });
    }
    const form = new FormData();
    form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://logo' }));
    form.append('logo', new Blob([buf], { type: 'image/jpeg' }), 'logo.jpg');
    try {
      const resp = await fetch(`${TELEGRAM_API_BASE}/bot${BOT_TOKEN}/setMyProfilePhoto`, { method: 'POST', body: form });
      const data = await resp.json();
      return send(res, data.ok ? 200 : 502, { ok: !!data.ok, description: data.description || null, logo_url: logoUrl, logo_bytes: buf.length });
    } catch (e) { return send(res, 502, { ok: false, logo_url: logoUrl, error: e.message }); }
  }
  if (route === '/api/admin/stats' && method === 'GET') return send(res, 200, await statsData());
  if (route === '/api/admin/users' && method === 'GET') {
    const users = await db.all('SELECT * FROM users ORDER BY id DESC LIMIT 200');
    return send(res, 200, { users: users.map((u) => ({ ...publicUser(u), telegram_id: u.telegram_id, banned: !!u.banned, ban_reason: u.ban_reason, report_count: u.report_count, created_at: u.created_at })) });
  }
  if (route === '/api/admin/reports' && method === 'GET') {
    return send(res, 200, { reports: await db.all('SELECT * FROM reports ORDER BY id DESC LIMIT 200') });
  }
  if (route === '/api/admin/ban' && method === 'POST') {
    const target = Number(body.user_id); const banned = body.banned === false ? 0 : 1;
    await db.run('UPDATE users SET banned = ?, ban_reason = ? WHERE id = ?', [banned, banned ? String(body.reason || 'admin') : '', target]);
    if (banned) {
      await db.run('DELETE FROM queue WHERE user_id = ?', [target]);
      await db.run("UPDATE chats SET status = 'ended', ended_at = ? WHERE status = 'active' AND (user_a = ? OR user_b = ?)", [sqlNow(), target, target]);
      await db.run("UPDATE reports SET status = 'actioned' WHERE reported_id = ? AND status = 'open'", [target]);
    }
    return send(res, 200, { ok: true, user_id: target, banned: !!banned });
  }
  if (route === '/api/admin/payments' && method === 'GET') {
    const payments = await db.all('SELECT * FROM payments ORDER BY id DESC LIMIT 200');
    const total = await db.get("SELECT COALESCE(SUM(stars),0) AS s FROM payments WHERE status = 'paid'");
    return send(res, 200, { payments, stars_total: total.s, stars_enabled: STARS_ENABLED });
  }
  if (route === '/api/admin/payments/refund' && method === 'POST') {
    const payment = await db.get('SELECT * FROM payments WHERE id = ?', [Number(body.payment_id)]);
    if (!payment || payment.status !== 'paid') return send(res, 400, { error: 'Paid payment পাওয়া যায়নি।' });
    const r = await refundPayment(payment);
    return send(res, r.ok ? 200 : 502, r);
  }
  if (route === '/api/admin/automation' && method === 'GET') {
    const jobs = [];
    for (const [id, meta] of Object.entries(AUTOMATION_JOBS)) {
      jobs.push({ id, label: meta.label, cadence: meta.cadence, enabled: await jobEnabled(id) });
    }
    return send(res, 200, {
      jobs, last_run: await getSetting('automation_last_run', null),
      banned_words: await extraBannedWords(),
      log: await db.all('SELECT * FROM automation_log ORDER BY id DESC LIMIT 100'),
    });
  }
  if (route === '/api/admin/automation/run' && method === 'POST') {
    const job = String(body.job || '');
    if (job === 'all_hourly') return send(res, 200, { ok: true, results: await runCronJobs('hourly') });
    if (job === 'all_daily') return send(res, 200, { ok: true, results: await runCronJobs('daily') });
    if (!AUTOMATION_JOBS[job]) return send(res, 400, { error: 'unknown job' });
    const results = await runCronJobs(AUTOMATION_JOBS[job].cadence === 'daily' ? 'daily' : 'hourly');
    return send(res, 200, { ok: true, results: results.filter((r) => r.job === job) });
  }
  if (route === '/api/admin/automation/toggle' && method === 'POST') {
    const job = String(body.job || '');
    if (!AUTOMATION_JOBS[job]) return send(res, 400, { error: 'unknown job' });
    await setSetting('automation_' + job, body.enabled ? '1' : '0');
    return send(res, 200, { ok: true, job, enabled: !!body.enabled });
  }
  if (route === '/api/admin/automation/banned-words' && method === 'POST') {
    const words = Array.isArray(body.words) ? body.words.map(String).slice(0, 200) : [];
    await setSetting('banned_words', JSON.stringify(words));
    return send(res, 200, { ok: true, banned_words: words });
  }
  return send(res, 404, { error: 'not found' });
}

// ---------- main handler ----------
async function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const route = url.pathname;
  const method = (req.method || 'GET').toUpperCase();
  try {
    if (route === '/health') {
      await initDb();
      return send(res, 200, { ok: true, app: 'goponadda', database: db.kind, serverless: IS_SERVERLESS });
    }
    if (route === '/webhook' && method === 'POST') return handleWebhook(req, res);
    if (route === '/api/cron/hourly' || route === '/api/cron/daily') {
      const presented = (req.headers.authorization || '').replace(/^Bearer /, '') || req.headers['x-cron-secret'] || '';
      if (!CRON_SECRET || presented !== CRON_SECRET) return send(res, 401, { error: 'unauthorized' });
      const results = await runCronJobs(route.endsWith('daily') ? 'daily' : 'hourly');
      return send(res, 200, { ok: true, results: results.map((r) => ({ job: r.job, ok: r.ok, skipped: r.skipped || null })) });
    }
    if (method === 'GET' && !route.startsWith('/api/')) {
      const file = route === '/' ? 'index.html' : route.replace(/^\//, '');
      if (serveStatic(res, file)) return;
      if (serveStatic(res, 'index.html')) return;
      return send(res, 404, { error: 'not found' });
    }

    await initDb();
    maybeTriggerAutomation();
    const body = method === 'POST' ? await readBody(req) : {};

    if (route.startsWith('/api/admin/')) return handleAdmin(req, res, route, method, body, url);

    if (route === '/api/config' && method === 'GET') {
      return send(res, 200, {
        group_invite_url: GROUP_INVITE_URL, bot_username: BOT_USERNAME,
        stars_enabled: STARS_ENABLED, interests: INTERESTS,
        plans: Object.values(PLANS).map((p) => ({ id: p.id, stars: p.stars, days: p.days, kind: p.kind })),
        free_chat_minutes: FREE_CHAT_MINUTES,
      });
    }
    if (route === '/api/auth' && method === 'POST') {
      const tgUser = validateInitData(String(body.initData || ''));
      let telegramId = tgUser && tgUser.id;
      let devId = null;
      if (!telegramId) {
        if (!ALLOW_DEV_AUTH || !body.dev_id) return send(res, 401, { error: 'Telegram থেকে app টা খুলুন।' });
        devId = String(body.dev_id).slice(0, 80);
      }
      const user = await findOrCreateUser({ telegramId, devId, referral: body.referral || body.ref || '' });
      if (user.banned) return send(res, 403, { error: 'আপনার account বন্ধ করা হয়েছে। নিয়ম ভাঙার কারণে।' });
      const token = crypto.randomBytes(32).toString('hex');
      await db.run('INSERT INTO sessions (token, user_id) VALUES (?, ?)', [token, user.id]);
      return send(res, 200, { token, user: publicUser(user) });
    }

    const me = await authUser(req);
    if (!me) return send(res, 401, { error: 'আবার login করুন।' });
    if (me.banned) return send(res, 403, { error: 'আপনার account বন্ধ করা হয়েছে।' });

    if (route === '/api/me' && method === 'GET') return send(res, 200, { user: publicUser(me) });

    if (route === '/api/onboard' && method === 'POST') {
      if (!body.age_confirmed) return send(res, 400, { error: '১৮ বছর বা তার বেশি হতে হবে।' });
      const gender = ['male', 'female', 'other'].includes(body.gender) ? body.gender : '';
      const looking = ['male', 'female', 'any'].includes(body.looking_for) ? body.looking_for : 'any';
      const language = body.language === 'en' ? 'en' : 'bn';
      let nickname = String(body.nickname || '').trim().slice(0, 30);
      if (!nickname && safety.randomNickname) nickname = safety.randomNickname(language);
      const nickCheck = safety.checkMessage(nickname);
      if (!nickCheck.ok) return send(res, 400, { error: 'এই nickname চলবে না। অন্য নাম দিন।' });
      const interests = (Array.isArray(body.interests) ? body.interests : [])
        .map(String).filter((i) => INTERESTS.includes(i)).slice(0, 8);
      await db.run(
        'UPDATE users SET nickname = ?, gender = ?, looking_for = ?, language = ?, interests = ?, age_confirmed = 1, onboarded = 1 WHERE id = ?',
        [nickname, gender, looking, language, JSON.stringify(interests), me.id]);
      await logEvent(me.id, 'onboarded');
      const updated = await db.get('SELECT * FROM users WHERE id = ?', [me.id]);
      return send(res, 200, { user: publicUser(updated) });
    }

    if (!me.onboarded) return send(res, 400, { error: 'আগে profile শেষ করুন।', need_onboard: true });

    if (route === '/api/match/find' && method === 'POST') {
      if (rateLimited('match:' + me.id, 30, 60000)) return send(res, 429, { error: 'একটু ধীরে চেষ্টা করুন।' });
      const existing = await matchResponse(me);
      if (existing.status === 'matched') return send(res, 200, existing);
      const premium = isPremium(me);
      const filters = {
        gender_filter: premium && ['male', 'female'].includes(body.gender_filter) ? body.gender_filter : '',
        interest_filter: premium && Array.isArray(body.interest_filter)
          ? body.interest_filter.map(String).filter((i) => INTERESTS.includes(i)).slice(0, 5) : [],
      };
      const matched = await tryMatch(me, filters);
      if (matched) return send(res, 200, { status: 'matched', ...matched });
      await db.run(
        `INSERT INTO queue (user_id, gender_filter, interest_filter, priority) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET gender_filter = excluded.gender_filter,
           interest_filter = excluded.interest_filter, priority = excluded.priority, created_at = datetime('now')`,
        [me.id, filters.gender_filter, JSON.stringify(filters.interest_filter), isBoosted(me) ? 1 : 0]);
      return send(res, 200, { status: 'waiting', premium_filters_active: premium });
    }
    if (route === '/api/match/status' && method === 'GET') {
      // Someone in queue may have matched us; also retry match for waiters
      // whose partner arrived after they queued.
      let status = await matchResponse(me);
      if (status.status === 'waiting') {
        const q = await db.get('SELECT * FROM queue WHERE user_id = ?', [me.id]);
        if (q) {
          const matched = await tryMatch(me, {
            gender_filter: q.gender_filter || '',
            interest_filter: parseJson(q.interest_filter, []),
          });
          if (matched) status = { status: 'matched', ...matched };
        }
      }
      return send(res, 200, status);
    }
    if (route === '/api/match/cancel' && method === 'POST') {
      await db.run('DELETE FROM queue WHERE user_id = ?', [me.id]);
      return send(res, 200, { ok: true });
    }

    const chatMatch = route.match(/^\/api\/chat\/(\d+)\/(messages|typing|end|next)$/);
    if (chatMatch) {
      const chatId = Number(chatMatch[1]); const action = chatMatch[2];
      const chat = await db.get('SELECT * FROM chats WHERE id = ?', [chatId]);
      if (!chat || (chat.user_a !== me.id && chat.user_b !== me.id)) return send(res, 404, { error: 'Chat পাওয়া যায়নি।' });
      const partnerId = chat.user_a === me.id ? chat.user_b : chat.user_a;
      const partner = await db.get('SELECT * FROM users WHERE id = ?', [partnerId]);
      const expired = chat.expires_at && new Date(chat.expires_at) < new Date();
      if (expired && chat.status === 'active') await endChat(chat, null);
      const ended = chat.status !== 'active' || expired;

      if (action === 'messages' && method === 'GET') {
        const after = Number(url.searchParams.get('after') || 0);
        const rows = await db.all(
          'SELECT * FROM messages WHERE chat_id = ? AND id > ? ORDER BY id ASC LIMIT 100', [chatId, after]);
        const typingAt = chat.user_a === me.id ? chat.b_typing_at : chat.a_typing_at;
        return send(res, 200, {
          messages: rows.map((m) => ({ id: m.id, mine: m.sender_id === me.id, text: m.text, created_at: m.created_at })),
          partner_typing: !!(typingAt && Date.now() - new Date(typingAt.replace(' ', 'T') + 'Z').getTime() < 6000),
          ended, partner: partnerView(partner), expires_at: chat.expires_at,
        });
      }
      if (action === 'messages' && method === 'POST') {
        if (ended) return send(res, 400, { error: 'এই chat শেষ হয়ে গেছে। নতুন সঙ্গী খুঁজুন।' });
        if (rateLimited('msg:' + me.id, 60, 60000)) return send(res, 429, { error: 'খুব দ্রুত message পাঠাচ্ছেন। একটু থামুন।' });
        const text = String(body.text || '').trim();
        const check = safety.checkMessage(text, await extraBannedWords());
        if (!check.ok) {
          await logEvent(me.id, 'message_blocked_' + check.reason);
          return send(res, 400, { error: check.message, reason: check.reason });
        }
        const r = await db.run('INSERT INTO messages (chat_id, sender_id, text) VALUES (?, ?, ?)', [chatId, me.id, text]);
        return send(res, 200, { message: { id: r.lastInsertRowid, mine: true, text, created_at: sqlNow() } });
      }
      if (action === 'typing' && method === 'POST') {
        const col = chat.user_a === me.id ? 'a_typing_at' : 'b_typing_at';
        await db.run(`UPDATE chats SET ${col} = ? WHERE id = ?`, [sqlNow(), chatId]);
        return send(res, 200, { ok: true });
      }
      if (action === 'end' && method === 'POST') {
        await endChat(chat, me.id);
        return send(res, 200, { ok: true, ended: true });
      }
      if (action === 'next' && method === 'POST') {
        await endChat(chat, me.id);
        const premium = isPremium(me);
        const filters = {
          gender_filter: premium && ['male', 'female'].includes(body.gender_filter) ? body.gender_filter : '',
          interest_filter: premium && Array.isArray(body.interest_filter)
            ? body.interest_filter.map(String).filter((i) => INTERESTS.includes(i)).slice(0, 5) : [],
        };
        const matched = await tryMatch(me, filters);
        if (matched) return send(res, 200, { status: 'matched', ...matched });
        await db.run(
          `INSERT INTO queue (user_id, gender_filter, interest_filter, priority) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET gender_filter = excluded.gender_filter,
             interest_filter = excluded.interest_filter, priority = excluded.priority, created_at = datetime('now')`,
          [me.id, filters.gender_filter, JSON.stringify(filters.interest_filter), isBoosted(me) ? 1 : 0]);
        return send(res, 200, { status: 'waiting' });
      }
    }

    if (route === '/api/report' && method === 'POST') {
      const chat = await db.get('SELECT * FROM chats WHERE id = ?', [Number(body.chat_id)]);
      if (!chat || (chat.user_a !== me.id && chat.user_b !== me.id)) return send(res, 404, { error: 'Chat পাওয়া যায়নি।' });
      const partnerId = chat.user_a === me.id ? chat.user_b : chat.user_a;
      const dup = await db.get(
        "SELECT id FROM reports WHERE reporter_id = ? AND reported_id = ? AND chat_id = ? AND status = 'open'",
        [me.id, partnerId, chat.id]);
      if (!dup) {
        await db.run('INSERT INTO reports (reporter_id, reported_id, chat_id, reason) VALUES (?, ?, ?, ?)',
          [me.id, partnerId, chat.id, String(body.reason || '').slice(0, 300)]);
        await db.run('UPDATE users SET report_count = report_count + 1 WHERE id = ?', [partnerId]);
      }
      await endChat(chat, me.id);
      // Immediate check: 3 distinct reporters means auto-ban now, not hourly.
      runHourlyScan().catch(() => {});
      return send(res, 200, { ok: true, message: 'Report পেয়েছি। ধন্যবাদ, আমরা যাচাই করব।' });
    }
    if (route === '/api/block' && method === 'POST') {
      const chat = await db.get('SELECT * FROM chats WHERE id = ?', [Number(body.chat_id)]);
      if (!chat || (chat.user_a !== me.id && chat.user_b !== me.id)) return send(res, 404, { error: 'Chat পাওয়া যায়নি।' });
      const partnerId = chat.user_a === me.id ? chat.user_b : chat.user_a;
      await db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)', [me.id, partnerId]);
      await endChat(chat, me.id);
      return send(res, 200, { ok: true });
    }
    if (route === '/api/premium/invoice' && method === 'POST') {
      const r = await createInvoice(me, String(body.plan || ''));
      return send(res, r.status || 200, r);
    }
    if (route === '/api/referral' && method === 'GET') {
      const invited = await db.get('SELECT COUNT(*) AS c FROM users WHERE referred_by = ?', [me.id]);
      const link = BOT_USERNAME
        ? `https://t.me/${BOT_USERNAME}?start=${me.referral_code}`
        : `${APP_URL}?ref=${me.referral_code}`;
      return send(res, 200, { link, code: me.referral_code, invited_count: invited.c, reward_days: 3 });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('request error:', e);
    return send(res, 500, { error: 'Server সমস্যা হয়েছে। আবার চেষ্টা করুন।' });
  }
}

const server = http.createServer((req, res) => { handleRequest(req, res); });
if (require.main === module) {
  initDb().then(() => {
    server.listen(PORT, () => console.log(`GoponAdda listening on ${PORT} db=${db.kind}`));
    if (!IS_SERVERLESS) {
      setInterval(() => runCronJobs('hourly').catch(() => {}), 60 * 60 * 1000);
    }
  }).catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { server, db, initDb, handleRequest, handler: handleRequest, runCronJobs, maybeTriggerAutomation, PLANS };
