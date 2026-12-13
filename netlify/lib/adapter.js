'use strict';
/*
  Netlify Functions adapter for GoponAdda.

  Netlify's classic (Lambda-style) functions receive an `event` object and
  return { statusCode, headers, body }. The app itself is a plain Node
  http handler (server.js handleRequest) shared with local, Docker,
  Render and Vercel modes. This adapter converts between the two shapes
  so no route logic is duplicated.

  Production data lives in Turso over HTTP (db.js refuses to fall back to
  local SQLite when NODE_ENV=production), so the read-only function
  filesystem and node:sqlite are never touched here.
*/
const { Readable } = require('stream');

// Mark serverless mode before server.js reads its config: interval
// automation cannot run in a function, so automation switches to
// opportunistic + cron-endpoint mode. Default NODE_ENV to production so
// a missing Turso config fails loudly instead of trying local SQLite on
// a read-only disk. Tests set NODE_ENV=test explicitly and keep local DB.
process.env.SERVERLESS = process.env.SERVERLESS || '1';
process.env.NODE_ENV = process.env.NODE_ENV || 'production';

const app = require('../../server');

const FUNCTION_PREFIX = '/.netlify/functions/api';

function normalizePath(eventPath) {
  let p = eventPath || '/';
  // Requests arrive via the /* -> /.netlify/functions/api/:splat rewrite,
  // so event.path carries the function prefix. Strip exactly one prefix
  // so /api/... routes keep their own /api segment:
  //   /.netlify/functions/api/api/cron/hourly -> /api/cron/hourly
  //   /.netlify/functions/api/health          -> /health
  if (p === FUNCTION_PREFIX) p = '/';
  else if (p.startsWith(FUNCTION_PREFIX + '/')) p = p.slice(FUNCTION_PREFIX.length);
  return p || '/';
}

function buildUrl(event) {
  const pathPart = normalizePath(event.path);
  const params = new URLSearchParams();
  const multi = event.multiValueQueryStringParameters || {};
  for (const [key, values] of Object.entries(multi)) {
    for (const value of values || []) params.append(key, value);
  }
  if (!Object.keys(multi).length) {
    for (const [key, value] of Object.entries(event.queryStringParameters || {})) {
      if (value != null) params.append(key, value);
    }
  }
  const qs = params.toString();
  return qs ? `${pathPart}?${qs}` : pathPart;
}

function buildHeaders(event) {
  const headers = {};
  for (const [key, value] of Object.entries(event.headers || {})) {
    if (value != null) headers[key.toLowerCase()] = value;
  }
  for (const [key, values] of Object.entries(event.multiValueHeaders || {})) {
    if (values && values.length) headers[key.toLowerCase()] = values.join(', ');
  }
  return headers;
}

class NetlifyRequest extends Readable {
  constructor(event) {
    super();
    this.method = (event.httpMethod || 'GET').toUpperCase();
    this.url = buildUrl(event);
    this.headers = buildHeaders(event);
    this._body = event.body
      ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8')
      : Buffer.alloc(0);
    this._sent = false;
  }

  _read() {
    if (this._sent) return;
    this._sent = true;
    if (this._body.length) this.push(this._body);
    this.push(null);
  }
}

class NetlifyResponse {
  constructor() {
    this.statusCode = 200;
    this.headers = {};
    this._chunks = [];
    this._resolve = null;
    this.finished = new Promise((resolve) => { this._resolve = resolve; });
  }

  writeHead(status, headers = {}) {
    this.statusCode = status;
    for (const [key, value] of Object.entries(headers)) this.headers[key] = value;
    return this;
  }

  setHeader(key, value) { this.headers[key] = value; }

  write(chunk) {
    if (chunk) this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  }

  end(chunk) {
    if (chunk) this.write(chunk);
    this._resolve(this.toNetlify());
  }

  toNetlify() {
    const body = Buffer.concat(this._chunks);
    const type = String(this.headers['Content-Type'] || this.headers['content-type'] || '');
    const isText = /^(text\/|application\/json)/.test(type) || type === '';
    return isText
      ? { statusCode: this.statusCode, headers: this.headers, body: body.toString('utf8'), isBase64Encoded: false }
      : { statusCode: this.statusCode, headers: this.headers, body: body.toString('base64'), isBase64Encoded: true };
  }
}

async function handleEvent(event) {
  const req = new NetlifyRequest(event || {});
  const res = new NetlifyResponse();
  try {
    await app.handleRequest(req, res);
  } catch (err) {
    console.error('netlify adapter error:', err);
    if (!res._chunks.length) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Server error' }));
    }
  }
  return res.finished;
}

module.exports = { handleEvent, normalizePath, buildUrl, app };
