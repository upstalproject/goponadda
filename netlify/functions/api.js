'use strict';
/*
  Netlify Function: the whole GoponAdda app.
  netlify.toml rewrites /* to /.netlify/functions/api/:splat (status 200,
  static files in public/ still win), so /api/*, /webhook, /health and
  the cron endpoints all land here. See ../lib/adapter.js.
*/
const { handleEvent } = require('../lib/adapter');

exports.handler = async (event) => handleEvent(event);
