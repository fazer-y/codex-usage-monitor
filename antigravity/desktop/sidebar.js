'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SESSION_ID } = require('../lib/window-selection');

function registerSidebar(app, Response, { controller, history }) {
  const web = path.join(__dirname, '..', 'web');
  // The installer embeds the same calendar and aggregation modules as the Codex dashboard.
  const dashboard = fs.existsSync(path.join(__dirname, 'dashboard'))
    ? path.join(__dirname, 'dashboard') : path.join(__dirname, '..', '..', 'desktop', 'dashboard');
  const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
  const asset = (url, type, body) => app.page(url, () => new Response(body, {
    contentType: type + '; charset=utf-8', headers: { 'Cache-Control': 'no-store' },
  }));
  asset('/', 'text/html', read(web, 'index.html'));
  asset('/style.css', 'text/css', [read(web, 'style.css'), read(dashboard, 'calendar.css')].join('\n'));
  asset('/details.js', 'application/javascript', [read(dashboard, 'stats.js'), read(dashboard, 'calendar.js'),
    read(web, 'messages.js'), read(web, 'details.js')].join('\n'));

  // Sidecar SDK applies the host's UI authorization to POST endpoints.
  function data(url, handler) {
    app.api(url, async payload => {
      try {
        const result = await handler(payload || {});
        return new Response(JSON.stringify(result || {}), { contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' }, status: result ? 200 : 400 });
      } catch {
        return new Response('{"error":"Usage unavailable"}', { status: 503, contentType: 'application/json' });
      }
    }, 'POST');
  }
  data('/api/snapshot', ({ conversationId }) => {
    if (conversationId != null && (typeof conversationId !== 'string' || !SESSION_ID.test(conversationId))) return null;
    return controller.details(conversationId);
  });
  data('/api/history', ({ ids }) => {
    if (ids === undefined) return history.list();
    if (!Array.isArray(ids) || !ids.length || ids.length > 6
        || !ids.every(id => typeof id === 'string' && SESSION_ID.test(id))) return null;
    return history.read([...new Set(ids)]);
  });
}

module.exports = { registerSidebar };
