'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { UsageCache } = require('../lib/cache');
const { HarnessManager } = require('../lib/harness-manager');
const { createHubServer } = require('../server/http-server');
const { launch } = require('../server/launch');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rawRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body != null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

function buildTestFixtures(tmp) {
  const webDir = path.join(tmp, 'web');
  fs.mkdirSync(webDir, { recursive: true });
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><body>Token Rate Hub</body></html>');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'TOP_SECRET_OUTSIDE_WEB');

  const sampleRecords = {
    codex: [
      {
        harness: 'codex', platform: 'gpt', sessionId: 'c-1', sessionTitle: '=EVIL_FORMULA()',
        kind: 'chat', parentSessionId: null, archived: false, projectKey: 'p1', projectName: 'hub',
        day: '2026-12-18', model: 'gpt-5', modelLabel: 'GPT-5',
        requests: 2, turns: 1, tools: 1, inputTokens: 10000, cachedInputTokens: 8000, cacheWriteInputTokens: 0,
        outputTokens: 2000, reasoningTokens: 0, totalTokens: 12000, generatedTokens: 2000, generationMs: 20000,
        timedRequests: 2, firstTokenMs: 600, firstTokenCount: 2, toolMs: 0, usd: 0.1, cacheSavingsUsd: 0.04,
        costComplete: true, partial: false, lastActivityAt: '2026-12-18T12:00:00.000Z',
      },
    ],
    claude: [],
    antigravity: [
      {
        harness: 'antigravity', platform: 'gemini', sessionId: 'a-1', sessionTitle: 'Gemini Session',
        kind: 'chat', parentSessionId: null, archived: false, projectKey: 'p1', projectName: 'hub',
        day: '2026-12-18', model: 'Gemini 2.5 Pro', modelLabel: 'Gemini 2.5 Pro',
        requests: 1, turns: 1, tools: 0, inputTokens: 5000, cachedInputTokens: 2500, cacheWriteInputTokens: 0,
        outputTokens: 1000, reasoningTokens: 0, totalTokens: 6000, generatedTokens: 1000, generationMs: 5000,
        timedRequests: 1, firstTokenMs: 300, firstTokenCount: 1, toolMs: 0, usd: 0.02, cacheSavingsUsd: 0.01,
        costComplete: true, partial: false, lastActivityAt: '2026-12-18T13:00:00.000Z',
      },
    ],
  };

  let scanTick = 0;
  const adapters = {
    codex: {
      async scan() {
        scanTick++;
        return {
          records: sampleRecords.codex,
          revision: `codex-${scanTick}`,
          health: { status: 'ok', roots: [], sessionCount: 1, unreadableCount: 0, lastActivityAt: '2026-12-18T12:00:00.000Z', lastSyncAt: new Date().toISOString(), warnings: [] },
          liveSnapshot: { available: true, conversationTitle: '=EVIL_FORMULA()', model: 'GPT-5', tokens: 12000, cacheHit: 0.8, genSpeed: 100, quota: null },
        };
      },
    },
    claude: {
      async scan() {
        return {
          records: sampleRecords.claude,
          revision: 'claude-1',
          health: { status: 'ok', roots: [], sessionCount: 0, unreadableCount: 0, lastActivityAt: null, lastSyncAt: new Date().toISOString(), warnings: [] },
          liveSnapshot: { available: true, conversationTitle: '', model: '', tokens: 0, cacheHit: null, genSpeed: null, quota: { fiveHour: 0, sevenDay: 22 } },
        };
      },
    },
    antigravity: {
      async scan() {
        return {
          records: sampleRecords.antigravity,
          revision: 'ag-1',
          health: { status: 'ok', roots: [], sessionCount: 1, unreadableCount: 0, lastActivityAt: '2026-12-18T13:00:00.000Z', lastSyncAt: new Date().toISOString(), warnings: [] },
          liveSnapshot: { available: true, conversationTitle: 'Gemini Session', model: 'Gemini 2.5 Pro', tokens: 6000, cacheHit: 0.5, genSpeed: 200, quota: null },
        };
      },
    },
  };

  const cache = new UsageCache({ adapters, ttlMs: 60_000 });
  const fakeBin = path.join(tmp, 'bins');
  fs.mkdirSync(fakeBin, { recursive: true });
  const codexExe = path.join(fakeBin, 'Codex Usage Monitor.exe');
  const claudeExe = path.join(fakeBin, 'Claude Usage Monitor.exe');
  const agExe = path.join(fakeBin, 'Antigravity Usage Monitor.exe');
  fs.writeFileSync(codexExe, 'exe');
  fs.writeFileSync(claudeExe, 'exe');
  fs.writeFileSync(agExe, 'exe');

  const manager = new HarnessManager({
    cache,
    restartDelayMs: 0,
    processInspector: async () => [],
    processSpawner: () => ({ pid: 9999 }),
    processKiller: async () => true,
    dirOpener: async () => true,
    paths: {
      codex: {
        dataDir: tmp,
        stripExe: codexExe,
        userDataDir: path.join(tmp, 'codex-ud'),
        windowStateFile: path.join(tmp, 'codex-ud', 'window-state.json'),
        pluginConfigPath: path.join(tmp, 'codex-config.toml'),
        hostHints: [],
      },
      claude: {
        dataDir: tmp,
        claudeHome: tmp,
        stripExe: claudeExe,
        launchScript: path.join(tmp, 'claude-run.js'),
        mcpServerScript: path.join(tmp, 'claude-mcp.js'),
        userDataDir: path.join(tmp, 'claude-ud'),
        windowStateFile: path.join(tmp, 'claude-ud', 'window-state.json'),
        runtimeFile: path.join(tmp, 'claude-ud', 'runtime.json'),
        pluginConfigPath: path.join(tmp, 'claude_desktop_config.json'),
        pluginStatePath: path.join(tmp, 'claude-ud', 'plugin-state.json'),
        localAppData: tmp,
      },
      antigravity: {
        dataDir: tmp,
        stripExe: agExe,
        launchScript: path.join(tmp, 'ag-run.js'),
        userDataDir: path.join(tmp, 'ag-ud'),
        windowStateFile: path.join(tmp, 'ag-ud', 'window-state.json'),
        geminiConfigDir: path.join(tmp, 'gemini-cfg'),
        pluginConfigPath: path.join(tmp, 'gemini-cfg', 'config.json'),
        hostHints: [],
      },
    },
  });

  return { webDir, cache, manager };
}

test('HTTP server serves all REST endpoints, SSE events, CSV neutralization, and static assets', async () => {
  const tmp = makeTempDir('unified-srv-');
  const { webDir, cache, manager } = buildTestFixtures(tmp);
  const hub = createHubServer({
    cache,
    manager,
    webDir,
    version: '0.1.0',
    heartbeatMs: 0,
    now: () => new Date(2026, 11, 19, 0, 41, 0),
  });

  try {
    const { port } = await hub.listen(0);
    const sameOrigin = `http://127.0.0.1:${port}`;

    // 1. Static index
    const idx = await rawRequest({ port, path: '/' });
    assert.equal(idx.status, 200);
    assert.ok(idx.text.includes('Token Rate Hub'));

    // 2. GET /api/health
    const health = await rawRequest({ port, path: '/api/health' });
    assert.equal(health.status, 200);
    assert.equal(health.headers['cache-control'], 'no-store');
    assert.equal(health.json.ok, true);
    assert.equal(health.json.port, port);

    // 3. GET /api/overview
    const overview = await rawRequest({ port, path: '/api/overview?metric=dailyRate&smoothing=weighted3d&scale=sqrt' });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.throughLabel, 'Dec 19 00:41');
    assert.equal(overview.json.kpis.totalTokens, 18000);
    assert.equal(overview.json.platforms.claude.quota.sevenDay, 22);

    // Invalid metric -> 400
    const badMetric = await rawRequest({ port, path: '/api/overview?metric=bogus' });
    assert.equal(badMetric.status, 400);

    // 4. GET /api/analytics
    const analytics = await rawRequest({ port, path: '/api/analytics?sort=tokens&dir=desc&page=1&pageSize=10' });
    assert.equal(analytics.status, 200);
    assert.equal(analytics.json.totals.tokens, 18000);
    assert.equal(analytics.json.sessions.total, 2);

    // 5. GET /api/export.csv (UTF-8 BOM + formula neutralized)
    const csvRes = await rawRequest({ port, path: '/api/export.csv' });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/i);
    assert.ok(csvRes.text.startsWith('\uFEFF'));
    assert.ok(csvRes.text.includes(`"'=EVIL_FORMULA()"`));

    // 6. GET /api/harnesses
    const harnesses = await rawRequest({ port, path: '/api/harnesses' });
    assert.equal(harnesses.status, 200);
    assert.equal(harnesses.json.harnesses.length, 3);
    assert.ok(harnesses.json.harnesses.every(h => h.plugin && h.hostApp && h.stripMonitor && h.dataHealth));

    // 7. POST /api/harnesses/:id/:action & /api/harnesses/all/:action
    const startOne = await rawRequest({ port, method: 'POST', path: '/api/harnesses/codex/start', headers: { Origin: sameOrigin }, body: {} });
    assert.equal(startOne.status, 200);
    assert.equal(startOne.json.ok, true);

    const badAction = await rawRequest({ port, method: 'POST', path: '/api/harnesses/codex/nuke', headers: { Origin: sameOrigin }, body: {} });
    assert.equal(badAction.status, 400);

    const startAll = await rawRequest({ port, method: 'POST', path: '/api/harnesses/all/start', headers: { Origin: sameOrigin }, body: {} });
    assert.equal(startAll.status, 200);
    assert.equal(startAll.json.action, 'start');

    // 8. POST /api/harnesses/:id/plugin/:op
    const installClaude = await rawRequest({ port, method: 'POST', path: '/api/harnesses/claude/plugin/install', headers: { Origin: sameOrigin }, body: {} });
    assert.equal(installClaude.status, 200);
    assert.equal(installClaude.json.plugin.installed, true);
    assert.equal(installClaude.json.plugin.enabled, true);

    const toggleClaude = await rawRequest({ port, method: 'POST', path: '/api/harnesses/claude/plugin/toggle', headers: { Origin: sameOrigin }, body: { enabled: false } });
    assert.equal(toggleClaude.status, 200);
    assert.equal(toggleClaude.json.plugin.enabled, false);

    // 9. GET|PUT /api/harnesses/:id/strip-preferences & apply-preset
    const prefsGet = await rawRequest({ port, path: '/api/harnesses/codex/strip-preferences?locale=en' });
    assert.equal(prefsGet.status, 200);
    const toggledMetrics = prefsGet.json.metrics.map((m, i) => ({ kind: m.kind, enabled: i < 3 }));
    const prefsPut = await rawRequest({
      port, method: 'PUT', path: '/api/harnesses/codex/strip-preferences',
      headers: { Origin: sameOrigin, 'Content-Type': 'application/json' },
      body: { metrics: toggledMetrics },
    });
    assert.equal(prefsPut.status, 200);
    assert.equal(prefsPut.json.items.filter(i => i.enabled).length, 3);

    const presetRes = await rawRequest({
      port, method: 'POST', path: '/api/harnesses/strip-preferences/apply-preset',
      headers: { Origin: sameOrigin, 'Content-Type': 'application/json' },
      body: { preset: 'compact' },
    });
    assert.equal(presetRes.status, 200);
    assert.equal(presetRes.json.preset, 'compact');

    // 10. SSE /api/events + POST /api/refresh broadcast
    const sseChunks = [];
    const sseConnected = new Promise((resolve, reject) => {
      const req = http.get({
        host: '127.0.0.1',
        port,
        path: '/api/events',
        headers: { Host: `127.0.0.1:${port}` },
      }, res => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'], /text\/event-stream/);
        res.on('data', chunk => {
          sseChunks.push(chunk.toString('utf8'));
          const joined = sseChunks.join('');
          if (joined.includes('event: usage-updated') && joined.includes('event: harnesses-updated')) {
            req.destroy();
            resolve(joined);
          }
        });
        // Trigger refresh once initial heartbeat arrives.
        setTimeout(() => {
          rawRequest({ port, method: 'POST', path: '/api/refresh', headers: { Origin: sameOrigin }, body: {} }).catch(reject);
        }, 30);
      });
      req.on('error', err => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
    });

    const ssePayload = await sseConnected;
    assert.ok(ssePayload.includes('event: heartbeat'));
    assert.ok(ssePayload.includes('event: usage-updated'));
    assert.ok(ssePayload.includes('event: harnesses-updated'));
  } finally {
    await hub.close();
    await cache.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP server enforces strict Host loopback, same-origin Origin/Sec-Fetch-Site, and static path traversal protection', async () => {
  const tmp = makeTempDir('unified-sec-');
  const { webDir, cache, manager } = buildTestFixtures(tmp);
  const hub = createHubServer({ cache, manager, webDir, heartbeatMs: 0 });

  try {
    const { port } = await hub.listen(0);

    // Non-loopback Host header (DNS rebinding) -> 403
    const evilHost = await rawRequest({ port, path: '/api/health', headers: { Host: 'evil.example.com:17930' } });
    assert.equal(evilHost.status, 403);

    // Cross-origin POST -> 403
    const evilOrigin = await rawRequest({ port, method: 'POST', path: '/api/refresh', headers: { Origin: 'http://evil.example.com' }, body: {} });
    assert.equal(evilOrigin.status, 403);

    // Wrong loopback port Origin -> 403
    const wrongPort = await rawRequest({ port, method: 'POST', path: '/api/refresh', headers: { Origin: `http://127.0.0.1:${port + 1}` }, body: {} });
    assert.equal(wrongPort.status, 403);

    // Cross-site Sec-Fetch-Site -> 403
    const crossSite = await rawRequest({ port, method: 'POST', path: '/api/refresh', headers: { 'Sec-Fetch-Site': 'cross-site' }, body: {} });
    assert.equal(crossSite.status, 403);

    // Path traversal attempts -> 403
    const trav1 = await rawRequest({ port, path: '/../secret.txt' });
    assert.equal(trav1.status, 403);
    const trav2 = await rawRequest({ port, path: '/%2e%2e/secret.txt' });
    assert.equal(trav2.status, 403);
    assert.ok(!trav1.text.includes('TOP_SECRET'));
    assert.ok(!trav2.text.includes('TOP_SECRET'));
  } finally {
    await hub.close();
    await cache.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('launch() writes server.json, supports --no-open, reuses live single-instance, and cleans up on shutdown', async () => {
  const tmp = makeTempDir('unified-launch-');
  const { webDir, cache, manager } = buildTestFixtures(tmp);
  const userDataDir = path.join(tmp, 'hub-userdata');
  const openedUrls = [];

  const first = await launch({
    port: 0,
    explicitPort: false,
    openBrowser: false,
    userDataDir,
    webDir,
    cache,
    manager,
    heartbeatMs: 0,
    pollIntervalMs: 0,
    registerSignals: false,
    browserOpener: url => openedUrls.push(url),
  });

  try {
    assert.equal(first.reused, false);
    assert.equal(openedUrls.length, 0);
    assert.ok(fs.existsSync(first.serverJsonPath));
    const saved = JSON.parse(fs.readFileSync(first.serverJsonPath, 'utf8'));
    assert.equal(saved.port, first.port);
    assert.equal(saved.pid, process.pid);

    // Second launch detects healthy running instance and reuses it without binding a second server!
    const second = await launch({
      port: 0,
      openBrowser: true,
      userDataDir,
      registerSignals: false,
      browserOpener: url => openedUrls.push(url),
    });
    assert.equal(second.reused, true);
    assert.equal(second.port, first.port);
    assert.deepEqual(openedUrls, [first.url]);
  } finally {
    await first.shutdown();
    assert.equal(fs.existsSync(first.serverJsonPath), false, 'shutdown should remove server.json');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
