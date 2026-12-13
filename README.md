# গোপন আড্ডা (GoponAdda)

Telegram Mini App anonymous text chat for Bangladeshi and probashi users.
No real names, no photos, no media upload. Text only, 18+, safety first.
Zero spend: Netlify free plan + Turso free database, no card, no phone
verification, no paid APIs.

## Features

- 18+ gate, random nickname, gender, looking-for, Bangla/English, interests
- Anonymous matching queue by language and shared interests
- Free: random match, 30 minute chats
- Premium (Stars): gender filter, interest filter, priority match, 24h chats
  - Weekly 75 Stars, Monthly 250 Stars, Boost 50 Stars (7 days priority)
- Safety automation: phone/bKash/link filter in every message, banned words,
  report/block, auto-ban at 3 distinct reporters, hourly scam scan,
  daily admin report
- Referral: invite gives both sides 3 days Premium
- Telegram group module: welcome with onboarding button, anti-spam delete
  and mute, daily discussion and invite posts
- Admin panel at `/admin.html` (Bangla): stats, users, reports, bans,
  payments and refunds, automation log and toggles, bot setup buttons

## Deploy (Netlify + Turso, free)

1. Create a free Turso database (turso.tech, sign in with GitHub/Google).
   Copy the database URL (`libsql://...`) and create an auth token.
2. Push this folder to a GitHub repo.
3. Netlify: Add new site, Import from GitHub, pick the repo. Build
   settings come from `netlify.toml` (publish `public`, functions
   `netlify/functions`). Choose the free plan, skip upsells.
4. Netlify environment variables (Functions scope), see `.env.example`:
   `NODE_ENV=production`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`,
   `ADMIN_PASSWORD` (invent a strong one), `WEBHOOK_SECRET`,
   `CRON_SECRET`, `STARS_ENABLED=0`, `BOT_USERNAME`, `GROUP_INVITE_URL`.
   If the secrets scan complains about non-secret values that appear in
   the repo, add `SECRETS_SCAN_OMIT_KEYS=NODE_ENV,BOT_USERNAME,GROUP_INVITE_URL`.
5. Deploy, open `https://your-site.netlify.app/health`. It must return
   `{"ok":true,"app":"goponadda","database":"turso","serverless":true}`.
6. Set `APP_URL=https://your-site.netlify.app` in env, redeploy.
7. Create the bot in BotFather, turn Group Privacy OFF, then paste the
   bot token into Netlify env as `BOT_TOKEN` yourself (never in chat,
   never screenshot it). Redeploy.
8. Call setup once (sets webhook and menu button), and set the bot photo:
   `POST /api/admin/setup-bot` and `POST /api/admin/setup-bot-photo`
   with header `x-admin-password: <ADMIN_PASSWORD>`.
9. Hourly automation: free cron-job.org job hitting
   `GET /api/cron/hourly` with header `Authorization: Bearer <CRON_SECRET>`.
   Daily automation runs via the Netlify scheduled function (20:00 Dhaka).
10. Stars: do one real small test purchase end to end first, then set
    `STARS_ENABLED=1` and redeploy. Payout is via Fragment/TON,
    about $0.013 per Star, up to 21 day hold.

## Local development

```sh
node server.js        # http://localhost:7860, local SQLite in data/
npm test              # full test suite with mock Telegram API
```

Dev auth: outside production, the app sends a `dev_id` so the UI works in
a normal browser. In production only Telegram initData is accepted
(set `ALLOW_DEV_AUTH=1` only if you really mean it).

## Safety notes

- Text only chat. There is no media upload path in the code at all.
- Contact details, links and money requests are blocked before sending.
- Reports from 3 different people auto-ban the account.
- Admin can ban/unban, refund Stars, edit banned words, toggle automation.
