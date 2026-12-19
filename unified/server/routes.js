'use strict';

const {
  HARNESSES,
  isHarnessId,
  isMetric,
  isSmoothing,
  isScale,
  isIsoDay,
  isHarnessAction,
  isBatchAction,
  isPluginOp,
  isStripPreset,
  parseCsvList,
  toLocalDay,
} = require('../lib/schema');
const { computeDailySeries, shiftIsoDay } = require('../lib/token-rate');
const { filterRecords, aggregateAnalytics, exportCsv } = require('../lib/aggregator');

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { ok: false, error: message });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request payload too large.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON request body.');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function resolveDatePreset(preset, now) {
  const today = toLocalDay(now);
  if (!preset || preset === 'all') return { from: null, to: null };
  if (preset === '7d') return { from: shiftIsoDay(today, -6), to: today };
  if (preset === '30d') return { from: shiftIsoDay(today, -29), to: today };
  if (preset === '90d') return { from: shiftIsoDay(today, -89), to: today };
  if (preset === 'wrapped') {
    const year = now.getFullYear();
    return { from: `${year}-01-01`, to: today };
  }
  return { from: null, to: null };
}

function parseDateParam(params, key) {
  const value = params.get(key);
  if (!value) return null;
  if (!isIsoDay(value)) {
    const err = new RangeError(`Invalid "${key}" date "${value}". Expected YYYY-MM-DD.`);
    err.statusCode = 400;
    throw err;
  }
  return value;
}

function parseHarnessesParam(params) {
  const raw = params.get('harnesses');
  if (!raw) return null;
  try {
    return parseCsvList(raw, HARNESSES);
  } catch (error) {
    error.statusCode = 400;
    throw error;
  }
}

function createApiRouter({ cache, manager, sse, version = '0.1.0', getPort = () => null, startedAt = Date.now(), now = () => new Date() }) {
  return async function handleApiRequest(req, res, urlObj) {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = urlObj.pathname;
    const params = urlObj.searchParams;

    try {
      // GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        const currentMs = now().getTime();
        sendJson(res, 200, {
          ok: true,
          version,
          pid: process.pid,
          port: getPort(),
          uptimeMs: Math.max(0, currentMs - startedAt),
          startedAt: new Date(startedAt).toISOString(),
        });
        return true;
      }

      // GET /api/events (SSE)
      if (method === 'GET' && pathname === '/api/events') {
        sse.addClient(req, res);
        return true;
      }

      // GET /api/overview
      if (method === 'GET' && pathname === '/api/overview') {
        const currentNow = now();
        let from = parseDateParam(params, 'from');
        let to = parseDateParam(params, 'to');
        const rangePreset = params.get('range') || params.get('preset');
        if (!from && !to && rangePreset) {
          const resolved = resolveDatePreset(rangePreset.toLowerCase(), currentNow);
          from = resolved.from;
          to = resolved.to;
        }
        const metric = params.get('metric') || 'dailyRate';
        const smoothing = params.get('smoothing') || 'weighted3d';
        const scale = params.get('scale') || 'sqrt';
        if (!isMetric(metric)) { sendError(res, 400, `Invalid metric: ${metric}`); return true; }
        if (!isSmoothing(smoothing)) { sendError(res, 400, `Invalid smoothing: ${smoothing}`); return true; }
        if (!isScale(scale)) { sendError(res, 400, `Invalid scale: ${scale}`); return true; }
        const harnesses = parseHarnessesParam(params);

        const data = await cache.getData();
        const series = computeDailySeries(data.records, {
          from,
          to,
          metric,
          smoothing,
          scale,
          harnesses,
          now: currentNow,
          sourceErrors: data.sourceErrors,
        });

        // Attach latest live quota metadata on platform summaries when present (helpful for Claude/Codex overview cards).
        if (data.liveByHarness?.claude?.quota) {
          series.platforms.claude.quota = data.liveByHarness.claude.quota;
        }
        if (data.liveByHarness?.codex?.quota) {
          series.platforms.gpt.quota = data.liveByHarness.codex.quota;
        }

        sendJson(res, 200, series);
        return true;
      }

      // GET /api/analytics
      if (method === 'GET' && pathname === '/api/analytics') {
        const from = parseDateParam(params, 'from');
        const to = parseDateParam(params, 'to');
        const harnesses = parseHarnessesParam(params);
        const models = parseCsvList(params.get('models'));
        const projects = parseCsvList(params.get('projects'));
        const search = params.get('search') || '';
        const kind = params.get('kind') || '';
        const mergeRaw = (params.get('mergeSubagents') || '').toLowerCase();
        const mergeSubagents = mergeRaw === 'true' || mergeRaw === '1';
        const sort = params.get('sort') || 'tokens';
        const dir = params.get('dir') || 'desc';
        const page = params.get('page') || '1';
        const pageSize = params.get('pageSize') || '50';

        const data = await cache.getData();
        const result = aggregateAnalytics(data.records, {
          from,
          to,
          harnesses,
          models,
          projects,
          search,
          kind,
          mergeSubagents,
          sort,
          dir,
          page,
          pageSize,
        });
        sendJson(res, 200, result);
        return true;
      }

      // GET /api/export.csv
      if (method === 'GET' && pathname === '/api/export.csv') {
        const from = parseDateParam(params, 'from');
        const to = parseDateParam(params, 'to');
        const harnesses = parseHarnessesParam(params);
        const models = parseCsvList(params.get('models'));
        const projects = parseCsvList(params.get('projects'));
        const search = params.get('search') || '';
        const kind = params.get('kind') || '';

        const data = await cache.getData();
        const filtered = filterRecords(data.records, {
          from,
          to,
          harnesses,
          models,
          projects,
          search,
          kind,
        });
        const csvText = exportCsv(filtered);
        const body = Buffer.from(csvText, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="usage-export.csv"',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Length': body.length,
        });
        res.end(body);
        return true;
      }

      // POST /api/refresh
      if (method === 'POST' && pathname === '/api/refresh') {
        const data = await cache.getData({ force: true });
        const harnesses = await manager.getHarnessesStatus({ dataSnapshot: data });
        sse.broadcast('usage-updated', { revision: data.revision, syncedAt: data.syncedAt });
        sse.broadcast('harnesses-updated', { generatedAt: now().toISOString() });
        sendJson(res, 200, {
          ok: true,
          revision: data.revision,
          syncedAt: data.syncedAt,
          recordCount: data.records.length,
          harnesses,
        });
        return true;
      }

      // GET /api/harnesses
      if (method === 'GET' && pathname === '/api/harnesses') {
        const harnesses = await manager.getHarnessesStatus();
        sendJson(res, 200, {
          harnesses,
          generatedAt: now().toISOString(),
        });
        return true;
      }

      // POST /api/harnesses/all/:action
      const batchMatch = /^\/api\/harnesses\/all\/([^/]+)$/.exec(pathname);
      if (method === 'POST' && batchMatch) {
        const action = decodeURIComponent(batchMatch[1]);
        if (!isBatchAction(action)) {
          sendError(res, 400, `Invalid batch action: ${action}`);
          return true;
        }
        const outcome = await manager.runAll(action);
        if (action === 'refresh') {
          const snap = cache.getCachedSnapshot();
          sse.broadcast('usage-updated', { revision: snap?.revision || '', syncedAt: now().toISOString() });
        }
        sse.broadcast('harnesses-updated', { action, generatedAt: now().toISOString() });
        sendJson(res, 200, { ok: true, ...outcome });
        return true;
      }

      // POST /api/harnesses/strip-preferences/apply-preset
      if (method === 'POST' && pathname === '/api/harnesses/strip-preferences/apply-preset') {
        const body = await readJsonBody(req);
        const preset = body?.preset || params.get('preset');
        const locale = body?.locale || params.get('locale') || 'en';
        if (!isStripPreset(preset)) {
          sendError(res, 400, `Invalid strip preset: ${preset}`);
          return true;
        }
        const outcome = manager.applyPresetAll(preset, locale);
        sse.broadcast('harnesses-updated', { preset, generatedAt: now().toISOString() });
        sendJson(res, 200, { ok: true, ...outcome });
        return true;
      }

      // GET|PUT /api/harnesses/:id/strip-preferences
      const prefsMatch = /^\/api\/harnesses\/([^/]+)\/strip-preferences$/.exec(pathname);
      if (prefsMatch && (method === 'GET' || method === 'PUT')) {
        const id = decodeURIComponent(prefsMatch[1]);
        if (!isHarnessId(id)) {
          sendError(res, 400, `Unknown harness: ${id}`);
          return true;
        }
        const locale = params.get('locale') || 'en';
        if (method === 'GET') {
          sendJson(res, 200, manager.getStripPreferences(id, locale));
          return true;
        }
        const body = await readJsonBody(req);
        const metricsInput = Array.isArray(body) || body === 'default'
          ? body
          : (body?.metrics ?? body?.items ?? body?.stripMetrics);
        const updated = manager.updateStripPreferences(id, metricsInput, body?.locale || locale);
        sse.broadcast('harnesses-updated', { id, generatedAt: now().toISOString() });
        sendJson(res, 200, updated);
        return true;
      }

      // POST /api/harnesses/:id/plugin/:op
      const pluginMatch = /^\/api\/harnesses\/([^/]+)\/plugin\/([^/]+)$/.exec(pathname);
      if (method === 'POST' && pluginMatch) {
        const id = decodeURIComponent(pluginMatch[1]);
        const op = decodeURIComponent(pluginMatch[2]);
        if (!isHarnessId(id)) {
          sendError(res, 400, `Unknown harness: ${id}`);
          return true;
        }
        if (!isPluginOp(op)) {
          sendError(res, 400, `Invalid plugin operation: ${op}`);
          return true;
        }
        const body = await readJsonBody(req);
        const pluginOpts = typeof body?.enabled === 'boolean' ? { enabled: body.enabled } : {};
        const plugin = await manager.pluginAction(id, op, pluginOpts);
        const harnesses = await manager.getHarnessesStatus();
        const harness = harnesses.find(h => h.id === id) || null;
        sse.broadcast('harnesses-updated', { id, op, generatedAt: now().toISOString() });
        sendJson(res, 200, { ok: true, id, op, plugin, harness });
        return true;
      }

      // POST /api/harnesses/:id/:action
      const actionMatch = /^\/api\/harnesses\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (method === 'POST' && actionMatch) {
        const id = decodeURIComponent(actionMatch[1]);
        const action = decodeURIComponent(actionMatch[2]);
        if (!isHarnessId(id)) {
          sendError(res, 400, `Unknown harness: ${id}`);
          return true;
        }
        if (!isHarnessAction(action)) {
          sendError(res, 400, `Invalid harness action: ${action}`);
          return true;
        }
        const result = await manager.runAction(id, action);
        const harnesses = await manager.getHarnessesStatus();
        const harness = harnesses.find(h => h.id === id) || null;
        sse.broadcast('harnesses-updated', { id, action, generatedAt: now().toISOString() });
        sendJson(res, 200, { ok: true, id, action, result, harness });
        return true;
      }

      sendError(res, 404, `Not found: ${method} ${pathname}`);
      return true;
    } catch (error) {
      const code = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
      sendError(res, code, error?.message || 'Internal server error.');
      return true;
    }
  };
}

module.exports = { createApiRouter, sendJson, sendError };
