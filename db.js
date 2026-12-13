'use strict';
/*
  Database adapter for GoponAdda. Zero external dependencies.

  Two backends behind one small async API (get / all / run / exec):
  1. Turso (libSQL, SQLite-compatible) over its HTTP API, used in production
     when TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are set. This is what makes
     free hosting work: Render's free disk is ephemeral, Turso's free
     database is not, so user data survives restarts and redeploys.
  2. Local SQLite file via node:sqlite, used in development and tests when
     the Turso variables are absent.

  Turso HTTP protocol (Hrana over HTTP, pipeline endpoint):
  POST {base}/v2/pipeline
  { "requests": [
      { "type": "execute", "stmt": { "sql": "...", "args": [ {type, value} ] } },
      { "type": "close" } ] }
  Response: { "results": [ { "type": "ok", "response": { "type": "execute",
    "result": { "cols": [{"name": ...}], "rows": [[{type, value}]],
                "affected_row_count": n, "last_insert_rowid": "123" } } } ] }
*/
const fs = require('fs');
const path = require('path');

// ---- Value encoding for the Turso HTTP API ----
function encodeArg(v) {
  if (v === null || v === undefined) return { type: 'null' };
  if (typeof v === 'boolean') return { type: 'integer', value: v ? '1' : '0' };
  if (typeof v === 'number') {
    return Number.isInteger(v)
      ? { type: 'integer', value: String(v) }
      : { type: 'float', value: v };
  }
  return { type: 'text', value: String(v) };
}
function decodeValue(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer') return Number(cell.value);
  if (cell.type === 'float') return Number(cell.value);
  if (cell.type === 'blob') return cell.base64 || '';
  return cell.value;
}
function rowsToObjects(result) {
  const cols = (result.cols || []).map((c) => c.name);
  return (result.rows || []).map((row) => {
    const obj = {};
    cols.forEach((name, i) => { obj[name] = decodeValue(row[i]); });
    return obj;
  });
}

function createTursoDb(url, authToken, fetchImpl) {
  const base = url.replace(/^libsql:\/\//, 'https://').replace(/\/$/, '');
  const doFetch = fetchImpl || fetch;
  async function pipeline(statements) {
    const requests = statements.map((s) => ({
      type: 'execute',
      stmt: { sql: s.sql, args: (s.params || []).map(encodeArg) },
    }));
    requests.push({ type: 'close' });
    const resp = await doFetch(base + '/v2/pipeline', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken,
      },
      body: JSON.stringify({ requests }),
    });
    if (!resp.ok) throw new Error('Turso HTTP ' + resp.status);
    const data = await resp.json();
    const results = [];
    for (const r of data.results || []) {
      if (r.type === 'error') throw new Error('Turso error: ' + (r.error && r.error.message || 'unknown'));
      if (r.response && r.response.type === 'execute') results.push(r.response.result);
    }
    return results;
  }
  return {
    kind: 'turso',
    async get(sql, params = []) {
      const [result] = await pipeline([{ sql, params }]);
      return rowsToObjects(result)[0];
    },
    async all(sql, params = []) {
      const [result] = await pipeline([{ sql, params }]);
      return rowsToObjects(result);
    },
    async run(sql, params = []) {
      const [result] = await pipeline([{ sql, params }]);
      return {
        lastInsertRowid: result.last_insert_rowid != null ? Number(result.last_insert_rowid) : 0,
        changes: result.affected_row_count || 0,
      };
    },
    async exec(sql) {
      // Split a multi-statement schema script into single statements.
      const statements = sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)
        .map((s) => ({ sql: s.endsWith(';') ? s : s + ';' }));
      if (statements.length) await pipeline(statements);
    },
  };
}

function createLocalDb(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new DatabaseSync(dbPath);
  return {
    kind: 'sqlite',
    async get(sql, params = []) { return sqlite.prepare(sql).get(...params); },
    async all(sql, params = []) { return sqlite.prepare(sql).all(...params); },
    async run(sql, params = []) {
      const info = sqlite.prepare(sql).run(...params);
      return { lastInsertRowid: Number(info.lastInsertRowid), changes: Number(info.changes) };
    },
    async exec(sql) { sqlite.exec(sql); },
  };
}

function createDb(env = process.env) {
  const tursoConfigured = !!(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN);
  if (!tursoConfigured && (env.VERCEL || env.NETLIFY || env.NODE_ENV === 'production')) {
    // Production must use Turso: serverless filesystems (Vercel, Netlify
    // Functions) are read-only/ephemeral and free long-running hosts
    // (Render) wipe local disk on restart, so local SQLite would lose
    // user data. node:sqlite is never required on this path.
    throw new Error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set in production (no persistent local disk; data would be lost).');
  }
  if (env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) {
    return createTursoDb(env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN);
  }
  const dbPath = env.DB_PATH || path.join(__dirname, 'data', 'goponadda.db');
  return createLocalDb(dbPath);
}

module.exports = { createDb, createTursoDb, createLocalDb, encodeArg, decodeValue, rowsToObjects };
