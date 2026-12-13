'use strict';
/*
  Netlify Scheduled Function: daily automation.
  Schedule is declared in netlify.toml ([functions."daily"] schedule =
  "0 14 * * *" UTC = 20:00 Asia/Dhaka, the evening group post slot).

  Scheduled functions cannot be invoked through a public URL on Netlify;
  the platform (or the owner's "Run now" click in the Netlify UI) calls
  them with a JSON body containing `next_run`. That invocation context is
  the only case where the cron secret check is bypassed. Any other call
  shape must present the cron secret header, exactly like
  /api/cron/daily. Hourly jobs stay on the external free cron
  (cron-job.org -> /api/cron/hourly with the secret header).
*/
const crypto = require('crypto');
const { app } = require('../lib/adapter');

function isScheduledInvocation(event) {
  if (!event || !event.body) return false;
  try {
    const body = JSON.parse(event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body);
    return typeof body.next_run === 'string' && !isNaN(Date.parse(body.next_run));
  } catch {
    return false;
  }
}

function hasCronSecret(event) {
  const secret = process.env.CRON_SECRET || process.env.WEBHOOK_SECRET || '';
  if (!secret) return false;
  const headers = {};
  for (const [key, value] of Object.entries((event && event.headers) || {})) {
    headers[key.toLowerCase()] = value;
  }
  const presented = headers.authorization === 'Bearer ' + secret
    ? secret
    : (headers['x-cron-secret'] || '');
  if (!presented || presented.length !== secret.length) return false;
  return crypto.timingSafeEqual(Buffer.from(presented), Buffer.from(secret));
}

exports.handler = async (event) => {
  if (!isScheduledInvocation(event) && !hasCronSecret(event)) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: 'unauthorized' }),
    };
  }
  await app.initDb();
  const results = await app.runCronJobs('daily');
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      ok: true,
      mode: 'daily',
      ran: results.map((r) => ({ job: r.job, ok: !!r.ok, skipped: r.skipped || null })),
    }),
  };
};

// Exported for tests.
exports.isScheduledInvocation = isScheduledInvocation;
exports.hasCronSecret = hasCronSecret;
