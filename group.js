'use strict';
/*
  Telegram group module for GoponAdda. Zero dependencies.

  Responsibilities:
  - Welcome new group members with a button into the anonymous chat app.
  - Answer /start, /app, /premium and /rules in the group (rate limited).
  - Anti-spam: delete external links, phone numbers, bKash/Nagad numbers
    and money requests (via safety.js), warn once, mute 1 hour on the
    second offence. Admins are never deleted. Links to our own app and
    group invite are allowed.
  - Daily marketing: a Bangla discussion question after 09:00 Dhaka and
    an invite post after 20:00 Dhaka, at most one of each per day.

  The server injects { db, telegramApi, config }:
    db:          async get/all/run/exec (SQLite or Turso, see db.js)
    telegramApi: async (method, params) => ({ ok, result })
    config:      { groupInviteUrl, botUsername, appUrl, groupChatId? }

  Every Telegram and database error is caught here. Nothing throws to
  the caller.
*/

const safety = require('./safety');

const COMMAND_RATE_LIMIT_MS = 20 * 1000;
const MUTE_SECONDS = 60 * 60;
const ADMIN_CACHE_MS = 5 * 60 * 1000;
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000; // Asia/Dhaka is UTC+6, no DST.

const DISCUSSION_QUESTIONS = [
  'আজকের দিনটা আপনার কেমন গেল? এক লাইনে বলুন তো।',
  'ছোটবেলার কোন স্মৃতিটা এখনো মনে পড়লে হাসি পায়?',
  'বৃষ্টির দিনে আপনার সবচেয়ে প্রিয় কাজ কোনটি?',
  'এক কাপ চা হাতে পেলে কার সাথে আড্ডা দিতে ইচ্ছা করে?',
  'আপনার এলাকার সবচেয়ে সুন্দর জায়গা কোনটি?',
  'জীবনে পাওয়া সবচেয়ে ভালো উপদেশ কোনটি?',
  'কোন গানটা শুনলে মন ভালো হয়ে যায়?',
  'সুযোগ পেলে কোন শহরে এক সপ্তাহ কাটাতে চাইবেন?',
  'রান্নায় আপনার সবচেয়ে পছন্দের পদ কোনটি?',
  'বন্ধুত্বে আপনার কাছে সবচেয়ে গুরুত্বপূর্ণ বিষয় কোনটি?',
  'আজকাল কোন বই বা সিনেমা আপনার ভালো লেগেছে?',
  'সকালে ঘুম থেকে উঠে প্রথমে কী করতে ভালো লাগে?',
  'আপনার জীবনের ছোট্ট একটা স্বপ্নের কথা বলুন।',
  'কোন ঋতু আপনার সবচেয়ে প্রিয়, কেন?',
  'অচেনা কারো সাথে আড্ডায় কোন বিষয়ে কথা বলতে স্বস্তি লাগে?',
  'স্কুল জীবনের কোন বন্ধুকে এখনো মিস করেন?',
  'টাকা ছাড়া সুখের একটা মুহূর্তের কথা বলুন।',
  'আপনার প্রিয় বাংলা প্রবাদ কোনটি?',
  'একদিনের জন্য অন্য কারো জীবন পেলে কার জীবন বেছে নেবেন?',
  'রাত জেগে আড্ডা, নাকি ভোরে হাঁটা? কোনটা বেশি পছন্দ?',
  'আপনার এলাকার বিখ্যাত খাবার কোনটি?',
  'মোবাইল ছাড়া একদিন কাটাতে পারবেন? কী করবেন সেদিন?',
  'কারো কাছ থেকে পাওয়া ছোট্ট একটা সাহায্য যা ভুলতে পারেননি?',
  'আগামী এক বছরে নিজের কোন অভ্যাসটা বদলাতে চান?',
];

const INVITE_POSTS = [
  'মন খুলে আড্ডা দিতে চান, অথচ নাম পরিচয় গোপন রাখতে চান? গোপনআড্ডায় অচেনা বন্ধুর সাথে নিরাপদে গল্প করুন। নিচের বাটনে চাপ দিয়ে শুরু করুন।',
  'একা লাগছে? গোপনআড্ডায় এখনই অজ্ঞাত বন্ধুর সাথে আড্ডা শুরু করুন। নাম প্রকাশের ঝামেলা নেই, শুধু মনের কথা বলুন।',
  'নতুন মানুষের সাথে পরিচিত হতে চান পরিচয় গোপন রেখে? গোপনআড্ডা অ্যাপে ঢুকে আজই আড্ডা শুরু করুন।',
  'বন্ধুদেরও ডাকুন এই আড্ডায়। গ্রুপের লিংক শেয়ার করুন, আর অ্যাপে গোপনে গল্প করুন অচেনা বন্ধুর সাথে।',
];

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createGroupModule(deps) {
  const opts = deps || {};
  const db = opts.db;
  const telegramApi = opts.telegramApi;
  const config = opts.config || {};
  const appUrl = config.appUrl || config.app_url || '';
  const groupInviteUrl = config.groupInviteUrl || config.inviteUrl || '';
  const botUsername = String(config.botUsername || '').replace(/^@/, '');
  const configuredChatId = config.groupChatId != null ? String(config.groupChatId) : null;

  let initPromise = null;
  const commandLastRun = new Map(); // "chatId:command" -> timestamp ms
  const adminCache = new Map(); // "chatId:userId" -> { admin, expires }

  // ---- Safe wrappers -----------------------------------------------------

  async function tg(method, params) {
    try {
      const resp = await telegramApi(method, params);
      if (!resp || typeof resp !== 'object') return { ok: false };
      return resp;
    } catch (err) {
      return { ok: false, error: err };
    }
  }

  async function dbRun(sql, params) {
    try {
      return await db.run(sql, params || []);
    } catch (err) {
      return null;
    }
  }

  async function dbGet(sql, params) {
    try {
      return await db.get(sql, params || []);
    } catch (err) {
      return undefined;
    }
  }

  async function dbAll(sql, params) {
    try {
      return (await db.all(sql, params || [])) || [];
    } catch (err) {
      return [];
    }
  }

  // ---- Schema --------------------------------------------------------------

  async function init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        await db.exec([
          'CREATE TABLE IF NOT EXISTS group_joins (' +
            'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
            'chat_id TEXT NOT NULL, user_id TEXT NOT NULL, ' +
            'username TEXT, first_name TEXT, ' +
            'joined_at INTEGER, left_at INTEGER, ' +
            "status TEXT NOT NULL DEFAULT 'joined');",
          'CREATE TABLE IF NOT EXISTS group_posts (' +
            'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
            'chat_id TEXT NOT NULL, slot TEXT NOT NULL, ' +
            'post_date TEXT NOT NULL, message_id TEXT, ' +
            'posted_at INTEGER, ' +
            'UNIQUE(chat_id, slot, post_date));',
          'CREATE TABLE IF NOT EXISTS group_spam (' +
            'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
            'chat_id TEXT NOT NULL, user_id TEXT NOT NULL, ' +
            'username TEXT, message_id TEXT, reason TEXT, ' +
            'action TEXT, deleted INTEGER NOT NULL DEFAULT 0, ' +
            'created_at INTEGER);',
          'CREATE TABLE IF NOT EXISTS group_settings (' +
            'key TEXT PRIMARY KEY, value TEXT);',
          'CREATE INDEX IF NOT EXISTS idx_group_joins_user ON group_joins(chat_id, user_id);',
          'CREATE INDEX IF NOT EXISTS idx_group_spam_user ON group_spam(chat_id, user_id);',
        ].join('\n'));
        return true;
      } catch (err) {
        initPromise = null; // allow a retry on the next call
        return false;
      }
    })();
    return initPromise;
  }

  // ---- Settings / group chat id ---------------------------------------------

  async function getSetting(key) {
    const row = await dbGet('SELECT value FROM group_settings WHERE key = ?', [key]);
    return row && row.value != null ? String(row.value) : null;
  }

  async function setSetting(key, value) {
    await dbRun(
      'INSERT INTO group_settings (key, value) VALUES (?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, String(value)]
    );
  }

  // Marketing targets one group: the configured chat id wins, otherwise
  // the first group the bot sees is remembered. Later groups still get
  // welcome, commands and anti-spam, but they do not steal the daily
  // marketing posts.
  async function rememberGroupChat(chatId) {
    if (configuredChatId) return;
    const existing = await getSetting('group_chat_id');
    if (!existing) await setSetting('group_chat_id', chatId);
  }

  async function resolveGroupChatId() {
    const id = configuredChatId || (await getSetting('group_chat_id'));
    if (!id) return null;
    // Telegram wants a numeric chat id as a number, not a string.
    return /^-?\d+$/.test(id) ? Number(id) : id;
  }

  // ---- Buttons and sending ----------------------------------------------------

  function appButtonUrl(src) {
    if (!appUrl) return '';
    const sep = appUrl.includes('?') ? '&' : '?';
    return appUrl + sep + 'src=' + src;
  }

  function buildKeyboard(src, includeInvite) {
    const rows = [];
    const url = appButtonUrl(src);
    if (url) {
      rows.push([{ text: 'অ্যাপ খুলুন', web_app: { url } }]);
    }
    if (includeInvite && groupInviteUrl) {
      rows.push([{ text: 'বন্ধুদের গ্রুপে আমন্ত্রণ জানান', url: groupInviteUrl }]);
    }
    return rows.length ? { inline_keyboard: rows } : undefined;
  }

  // web_app buttons are only accepted in some chats. If Telegram rejects
  // the message, retry once with a plain URL button pointing at the app.
  async function sendWithAppButton(chatId, text, src, includeInvite, replyTo) {
    const params = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (replyTo) params.reply_to_message_id = replyTo;
    const keyboard = buildKeyboard(src, includeInvite);
    if (keyboard) params.reply_markup = keyboard;

    let resp = await tg('sendMessage', params);
    if (!resp.ok && keyboard) {
      const fallbackRows = [];
      const url = appButtonUrl(src);
      if (url) fallbackRows.push([{ text: 'অ্যাপ খুলুন', url }]);
      if (includeInvite && groupInviteUrl) {
        fallbackRows.push([{ text: 'বন্ধুদের গ্রুপে আমন্ত্রণ জানান', url: groupInviteUrl }]);
      }
      const retry = Object.assign({}, params, {
        reply_markup: fallbackRows.length ? { inline_keyboard: fallbackRows } : undefined,
      });
      resp = await tg('sendMessage', retry);
    }
    return resp;
  }

  async function sendPlain(chatId, text, replyTo) {
    const params = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (replyTo) params.reply_to_message_id = replyTo;
    return tg('sendMessage', params);
  }

  // ---- Own-link allowance -------------------------------------------------------

  function stripOwnLinks(text) {
    let out = String(text || '');
    const ownUrls = [appUrl, groupInviteUrl].filter(Boolean);
    for (const url of ownUrls) {
      out = out.split(url).join(' ');
      // Also the bare host/path form without scheme, e.g. t.me/xxxx or
      // example.netlify.app as typed by a member.
      const bare = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
      if (bare && bare !== url) out = out.split(bare).join(' ');
    }
    if (botUsername) {
      out = out.split('t.me/' + botUsername).join(' ');
      out = out.split('@' + botUsername).join(' ');
    }
    return out;
  }

  function isOwnUrl(url) {
    if (!url) return false;
    const u = String(url).toLowerCase();
    const own = [appUrl, groupInviteUrl].filter(Boolean)
      .map((x) => x.toLowerCase().replace(/\/$/, ''));
    if (botUsername) own.push('https://t.me/' + botUsername.toLowerCase());
    return own.some((o) => u === o || u.startsWith(o + '?') || u.startsWith(o + '/'));
  }

  function hasExternalEntity(message) {
    const entities = (message.entities || []).concat(message.caption_entities || []);
    for (const ent of entities) {
      if (!ent) continue;
      if (ent.type === 'text_link' && ent.url && !isOwnUrl(ent.url)) return true;
      if (ent.type === 'url') {
        const source = message.text || message.caption || '';
        const shown = source.substr(ent.offset || 0, ent.length || 0);
        // A url entity whose visible text is not one of our own links.
        if (shown && !isOwnUrl(shown) && stripOwnLinks(shown).trim()) return true;
      }
    }
    return false;
  }

  // ---- Admin check ------------------------------------------------------------

  async function isAdmin(chatId, userId, message) {
    // Anonymous admins post as the chat itself; channel senders are admins.
    if (message && message.sender_chat) return true;
    const key = chatId + ':' + userId;
    const cached = adminCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.admin;
    const resp = await tg('getChatMember', { chat_id: chatId, user_id: userId });
    let admin = false;
    if (resp.ok && resp.result) {
      admin = resp.result.status === 'creator' || resp.result.status === 'administrator';
      adminCache.set(key, { admin, expires: Date.now() + ADMIN_CACHE_MS });
    }
    // If the check itself fails we do not cache, and moderation proceeds.
    return admin;
  }

  // ---- Welcome / leave -----------------------------------------------------------

  function mention(user) {
    const name = escapeHtml(user.first_name || user.username || 'বন্ধু');
    if (user.id != null) {
      return '<a href="tg://user?id=' + user.id + '">' + name + '</a>';
    }
    return name;
  }

  async function handleNewMembers(chatId, members) {
    const humans = members.filter((m) => m && !m.is_bot);
    const nowSec = Math.floor(Date.now() / 1000);
    for (const member of humans) {
      await dbRun(
        'INSERT INTO group_joins (chat_id, user_id, username, first_name, joined_at, status) ' +
          'VALUES (?, ?, ?, ?, ?, ?)',
        [String(chatId), String(member.id), member.username || null,
          member.first_name || null, nowSec, 'joined']
      );
    }
    if (!humans.length) return true;
    const names = humans.map(mention).join(', ');
    const text =
      'স্বাগতম ' + names + '! গোপনআড্ডা গ্রুপে আপনাকে স্বাগত জানাই।\n\n' +
      'এখানে সবাই মিলে আড্ডা দিন, আর নাম পরিচয় গোপন রেখে অচেনা বন্ধুর ' +
      'সাথে একান্তে গল্প করতে নিচের বাটনে চাপ দিয়ে অ্যাপ খুলুন।\n\n' +
      'গ্রুপের নিয়ম: লিংক, ফোন নম্বর আর টাকার অনুরোধ শেয়ার করা যাবে না। ' +
      'সবার সাথে ভদ্রভাবে কথা বলুন।';
    await sendWithAppButton(chatId, text, 'group_onboard', true);
    return true;
  }

  async function handleLeftMember(chatId, member) {
    if (!member || member.is_bot) return true;
    const nowSec = Math.floor(Date.now() / 1000);
    const latest = await dbGet(
      'SELECT id FROM group_joins WHERE chat_id = ? AND user_id = ? ' +
        "AND status = 'joined' ORDER BY id DESC LIMIT 1",
      [String(chatId), String(member.id)]
    );
    if (latest && latest.id != null) {
      await dbRun(
        "UPDATE group_joins SET status = 'left', left_at = ? WHERE id = ?",
        [nowSec, latest.id]
      );
    } else {
      // Joined before the bot arrived: still record the leave, without
      // counting it as a join (joined_at stays NULL).
      await dbRun(
        'INSERT INTO group_joins (chat_id, user_id, username, first_name, joined_at, left_at, status) ' +
          'VALUES (?, ?, ?, ?, NULL, ?, ?)',
        [String(chatId), String(member.id), member.username || null,
          member.first_name || null, nowSec, 'left']
      );
    }
    return true;
  }

  // ---- Commands -------------------------------------------------------------------

  const COMMAND_TEXTS = {
    start: {
      src: 'group_onboard',
      invite: true,
      text: 'গোপনআড্ডায় স্বাগতম! এখানে নাম পরিচয় গোপন রেখে অচেনা বন্ধুর ' +
        'সাথে আড্ডা দিতে পারবেন। শুরু করতে নিচের বাটনে চাপ দিন।',
    },
    app: {
      src: 'group_app',
      invite: false,
      text: 'অ্যাপ খুলতে নিচের বাটনে চাপ দিন। অজ্ঞাত বন্ধুর সাথে আড্ডা শুরু করুন এখনই।',
    },
    premium: {
      src: 'group_premium',
      invite: false,
      text: 'প্রিমিয়াম সদস্য হলে গোপনআড্ডায় বাড়তি সুবিধা পাবেন। ' +
        'বিস্তারিত আর কেনার নিয়ম অ্যাপের ভেতরে দেখুন।',
    },
    rules: {
      src: null,
      invite: false,
      text: 'গ্রুপের নিয়ম:\n' +
        '১. লিংক শেয়ার করা যাবে না।\n' +
        '২. ফোন নম্বর, বিকাশ বা নগদ নম্বর দেওয়া যাবে না।\n' +
        '৩. টাকা পাঠানো বা পেমেন্টের অনুরোধ করা যাবে না।\n' +
        '৪. কাউকে হয়রানি বা গালাগালি করা যাবে না।\n' +
        '৫. সবার সাথে ভদ্রভাবে কথা বলুন।\n\n' +
        'নিয়ম ভাঙলে বার্তা মুছে দেওয়া হবে, আবার হলে ১ ঘণ্টা মিউট করা হবে।',
    },
  };

  async function handleCommand(chatId, message, command) {
    const key = chatId + ':' + command;
    const now = Date.now();
    const last = commandLastRun.get(key) || 0;
    if (now - last < COMMAND_RATE_LIMIT_MS) return true; // handled, ignored
    commandLastRun.set(key, now);
    const spec = COMMAND_TEXTS[command];
    if (spec.src) {
      await sendWithAppButton(chatId, spec.text, spec.src, spec.invite, message.message_id);
    } else {
      await sendPlain(chatId, spec.text, message.message_id);
    }
    return true;
  }

  function parseCommand(text) {
    if (!text || text[0] !== '/') return null;
    const token = text.trim().split(/\s+/)[0];
    const match = token.match(/^\/([a-zA-Z_]+)(?:@([a-zA-Z0-9_]+))?$/);
    if (!match) return null;
    const name = match[1].toLowerCase();
    const addressedTo = match[2];
    if (addressedTo && botUsername &&
        addressedTo.toLowerCase() !== botUsername.toLowerCase()) {
      return null; // command for another bot
    }
    return COMMAND_TEXTS[name] ? name : null;
  }

  // ---- Anti-spam --------------------------------------------------------------------

  async function handleSpam(chatId, message, reason) {
    const user = message.from || {};
    const userId = user.id;
    const nowSec = Math.floor(Date.now() / 1000);

    const prior = await dbGet(
      'SELECT COUNT(*) AS c FROM group_spam WHERE chat_id = ? AND user_id = ?',
      [String(chatId), String(userId)]
    );
    const priorCount = prior && prior.c != null ? Number(prior.c) : 0;
    const offence = priorCount + 1;

    const del = await tg('deleteMessage', {
      chat_id: chatId,
      message_id: message.message_id,
    });
    const deleted = del.ok ? 1 : 0;

    let action = offence >= 2 ? 'mute' : 'warn';
    let muted = false;
    if (offence >= 2 && userId != null) {
      const resp = await tg('restrictChatMember', {
        chat_id: chatId,
        user_id: userId,
        permissions: {
          can_send_messages: false,
          can_send_audios: false,
          can_send_documents: false,
          can_send_photos: false,
          can_send_videos: false,
          can_send_video_notes: false,
          can_send_voice_notes: false,
          can_send_polls: false,
          can_send_other_messages: false,
          can_add_web_page_previews: false,
          can_change_info: false,
          can_invite_users: false,
          can_pin_messages: false,
        },
        until_date: nowSec + MUTE_SECONDS,
      });
      muted = !!resp.ok;
      if (!muted) action = 'mute_failed';
    }

    await dbRun(
      'INSERT INTO group_spam (chat_id, user_id, username, message_id, reason, action, deleted, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [String(chatId), String(userId), user.username || null,
        message.message_id != null ? String(message.message_id) : null,
        reason, action, deleted, nowSec]
    );

    const name = mention(user);
    if (offence >= 2) {
      await sendPlain(
        chatId,
        name + ', নিয়ম ভাঙায় আপনাকে ১ ঘণ্টার জন্য মিউট করা হয়েছে। ' +
          'গ্রুপে লিংক, নম্বর বা টাকার অনুরোধ শেয়ার করা যাবে না।'
      );
    } else {
      await sendPlain(
        chatId,
        name + ', গ্রুপে লিংক, ফোন নম্বর বা টাকার অনুরোধ শেয়ার করা যাবে না। ' +
          'আবার হলে ১ ঘণ্টা মিউট করা হবে।'
      );
    }
    return true;
  }

  async function checkSpam(chatId, message) {
    const text = message.text || message.caption || '';
    let reason = null;
    if (hasExternalEntity(message)) {
      reason = 'link';
    } else if (text) {
      const stripped = stripOwnLinks(text);
      if (stripped.trim()) {
        const verdict = safety.checkMessage(stripped);
        if (!verdict.ok &&
            (verdict.reason === 'link' || verdict.reason === 'contact' ||
             verdict.reason === 'money')) {
          reason = verdict.reason;
        }
      }
    }
    if (!reason) return false;

    const user = message.from || {};
    if (user.is_bot) return false;
    if (user.id != null && (await isAdmin(chatId, user.id, message))) return false;
    if (message.sender_chat) return false;
    return handleSpam(chatId, message, reason);
  }

  // ---- Update handling ----------------------------------------------------------------

  function isGroupChat(chat) {
    if (!chat) return false;
    if (chat.type === 'group' || chat.type === 'supergroup') return true;
    if (!chat.type) return true; // tolerate minimal chat objects
    return false;
  }

  async function handleUpdate(update) {
    try {
      if (!update || typeof update !== 'object') return false;
      await init();

      // Bot added to / removed from a group: remember the group.
      if (update.my_chat_member && isGroupChat(update.my_chat_member.chat)) {
        const chatId = update.my_chat_member.chat.id;
        const status = update.my_chat_member.new_chat_member &&
          update.my_chat_member.new_chat_member.status;
        if (status === 'member' || status === 'administrator') {
          await rememberGroupChat(chatId);
        }
        return true;
      }
      if (update.chat_member && isGroupChat(update.chat_member.chat)) {
        await rememberGroupChat(update.chat_member.chat.id);
        return false;
      }

      const message = update.message || update.edited_message;
      if (!message || !isGroupChat(message.chat)) return false;
      const chatId = message.chat.id;
      await rememberGroupChat(chatId);

      // Group migrated to a supergroup: follow the new chat id.
      if (message.migrate_to_chat_id != null) {
        if (!configuredChatId) {
          await setSetting('group_chat_id', message.migrate_to_chat_id);
        }
        return true;
      }
      if (message.migrate_from_chat_id != null) return true;

      const newMembers = message.new_chat_members ||
        (message.new_chat_member ? [message.new_chat_member] : null);
      if (newMembers && newMembers.length) {
        return handleNewMembers(chatId, newMembers);
      }
      if (message.left_chat_member) {
        return handleLeftMember(chatId, message.left_chat_member);
      }

      const isEdit = !!update.edited_message && !update.message;
      if (!isEdit && message.text) {
        const command = parseCommand(message.text);
        if (command) return handleCommand(chatId, message, command);
      }

      // Our own messages and other bots are never moderated here.
      const from = message.from || {};
      if (from.is_bot) return false;
      if (botUsername && from.username &&
          from.username.toLowerCase() === botUsername.toLowerCase()) {
        return false;
      }

      return checkSpam(chatId, message);
    } catch (err) {
      return false;
    }
  }

  // ---- Daily marketing ------------------------------------------------------------------

  function dhakaParts(now) {
    let ms;
    if (now === undefined || now === null) ms = Date.now();
    else if (now instanceof Date) ms = now.getTime();
    else if (typeof now === 'number') ms = now;
    else ms = new Date(now).getTime();
    if (!Number.isFinite(ms)) ms = Date.now();
    const dhaka = new Date(ms + DHAKA_OFFSET_MS);
    const date = dhaka.getUTCFullYear() + '-' +
      String(dhaka.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(dhaka.getUTCDate()).padStart(2, '0');
    return {
      date,
      hour: dhaka.getUTCHours(),
      dayIndex: Math.floor((ms + DHAKA_OFFSET_MS) / 86400000),
    };
  }

  async function postSlot(chatId, slot, date, dayIndex) {
    // Reserve the slot first so concurrent runs cannot double post.
    const reserve = await dbRun(
      'INSERT OR IGNORE INTO group_posts (chat_id, slot, post_date, posted_at) VALUES (?, ?, ?, ?)',
      [String(chatId), slot, date, Math.floor(Date.now() / 1000)]
    );
    if (reserve && typeof reserve.changes === 'number' && reserve.changes === 0) {
      return false; // already posted today
    }

    let resp;
    if (slot === 'discussion') {
      const question = DISCUSSION_QUESTIONS[
        ((dayIndex % DISCUSSION_QUESTIONS.length) + DISCUSSION_QUESTIONS.length) %
          DISCUSSION_QUESTIONS.length
      ];
      const text = 'আজকের আড্ডার প্রশ্ন:\n\n' + question +
        '\n\nআপনার উত্তর কমেন্টে লিখুন। অচেনা বন্ধুর সাথে গোপনে গল্প করতে অ্যাপ খুলুন।';
      resp = await sendWithAppButton(chatId, text, 'group_discussion', false);
    } else {
      const invite = INVITE_POSTS[
        ((dayIndex % INVITE_POSTS.length) + INVITE_POSTS.length) % INVITE_POSTS.length
      ];
      resp = await sendWithAppButton(chatId, invite, 'group_invite', true);
    }

    if (!resp.ok) {
      // Release the reservation so a later run today can retry.
      await dbRun(
        'DELETE FROM group_posts WHERE chat_id = ? AND slot = ? AND post_date = ?',
        [String(chatId), slot, date]
      );
      return false;
    }
    const messageId = resp.result && resp.result.message_id;
    if (messageId != null) {
      await dbRun(
        'UPDATE group_posts SET message_id = ? WHERE chat_id = ? AND slot = ? AND post_date = ?',
        [String(messageId), String(chatId), slot, date]
      );
    }
    return true;
  }

  async function runDailyMarketing(now) {
    try {
      await init();
      const chatId = await resolveGroupChatId();
      if (!chatId) return { skipped: 'no_group' };

      const parts = dhakaParts(now);
      const posted = [];
      if (parts.hour >= 9) {
        if (await postSlot(chatId, 'discussion', parts.date, parts.dayIndex)) {
          posted.push('discussion');
        }
      }
      if (parts.hour >= 20) {
        if (await postSlot(chatId, 'invite', parts.date, parts.dayIndex)) {
          posted.push('invite');
        }
      }
      if (!posted.length) {
        return { posted, skipped: parts.hour < 9 ? 'too_early' : 'already_posted' };
      }
      return { posted };
    } catch (err) {
      return { posted: [], skipped: 'error' };
    }
  }

  // ---- Stats -----------------------------------------------------------------------------

  async function stats() {
    try {
      await init();
      const joins = await dbGet(
        'SELECT COUNT(*) AS c FROM group_joins WHERE joined_at IS NOT NULL'
      );
      const spam = await dbGet(
        'SELECT COALESCE(SUM(deleted), 0) AS c FROM group_spam'
      );
      const mutes = await dbGet(
        "SELECT COUNT(*) AS c FROM group_spam WHERE action = 'mute'"
      );
      const posts = await dbGet('SELECT COUNT(*) AS c FROM group_posts');
      const num = (row) => (row && row.c != null ? Number(row.c) : 0);
      return {
        joins: num(joins),
        spam_deleted: num(spam),
        mutes: num(mutes),
        posts: num(posts),
      };
    } catch (err) {
      return { joins: 0, spam_deleted: 0, mutes: 0, posts: 0 };
    }
  }

  return { init, handleUpdate, runDailyMarketing, stats };
}

module.exports = { createGroupModule, DISCUSSION_QUESTIONS };
