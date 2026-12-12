'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const resource = {
  uri: 'ui://codex-usage-monitor/dashboard-v2.html',
  name: 'Usage Monitor',
  mimeType: 'text/html;profile=mcp-app',
  _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } },
};
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const dashboardTools = [{
  name: 'open_usage_dashboard', title: 'Usage Monitor', description: 'Explore local Codex usage by project, conversation, date and model.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations,
  _meta: { ui: { resourceUri: resource.uri, visibility: ['app'] }, 'openai/ui': { entrypoints: [{ type: 'global' }] } },
}, {
  name: 'usage_history', title: 'Conversation usage', description: 'List local conversation labels or load their aggregated counters.',
  inputSchema: { type: 'object', properties: { ids: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string' } } },
    additionalProperties: false }, annotations,
  _meta: { ui: { visibility: ['app'] } },
}];

function renderDashboard() {
  const read = name => fs.readFileSync(path.join(__dirname, 'dashboard', name), 'utf8');
  return read('index.html').replace('/* CSS */', () => ['style.css', 'calendar.css'].map(read).join('\n'))
    .replace('/* APP */', () => ['stats.js', 'calendar.js', 'messages.js', 'app.js'].map(read).join('\n'))
    .replace('__APP_VERSION__', () => require('../package.json').version);
}

function createReport({ codexHome = require('../lib/session').defaultCodexHome(),
  userData = process.env.CODEX_USAGE_MONITOR_USER_DATA || path.join(process.env.APPDATA || os.homedir(), 'Codex Usage Monitor') } = {}) {
  const { SessionCatalog } = require('./session-catalog');
  const { SessionReader } = require('./session-reader');
  const { sessionCost, modelDisplayName, pricingMetadata, pricingRevision } = require('../lib/pricing');
  const { createStartupPricing } = require('./pricing-updater');
  const { CodexTheme } = require('./theme');
  const catalog = new SessionCatalog(codexHome);
  const reader = new SessionReader({ maxEntries: 8, cacheDirectory: path.join(userData, 'session-cache') });
  const prices = createStartupPricing({ file: path.join(userData, 'pricing.json') });
  const theme = new CodexTheme(codexHome);
  let pending = Promise.resolve();

  async function list() {
    await prices.load();
    catalog.scan();
    const sessions = [];
    for (const [id, entry] of catalog.files) {
      try {
        const stat = await fs.promises.stat(entry.file);
        const indexed = catalog.lookupDatabase(id);
        const title = (indexed?.title || '').split(/\r?\n/)[0].trim().slice(0, 100);
        const archived = path.relative(codexHome, entry.file).split(path.sep)[0] === 'archived_sessions';
        sessions.push({ id, title, archived, modified: Math.floor(stat.mtimeMs), size: stat.size,
          revision: [stat.size, stat.mtimeMs, stat.ino, pricingRevision()].join('-') });
      } catch { /* The next refresh resolves files moved during archiving. */ }
    }
    sessions.sort((a, b) => b.modified - a.modified);
    const prefs = theme.forView(null, false, '');
    return { sessions, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: theme.config?.desktop?.localeOverride ? prefs.locale : null, prices: pricingMetadata().verifiedAt };
  }

  async function read(id) {
    // Resolve only identifiers enumerated by the local catalog. The UI never supplies a path.
    const entry = catalog.files.get(id);
    if (!entry) return { id, unavailable: true };
    try {
      const summary = await reader.read(entry.file);
      if (!summary || summary.sessionId !== id) return { id, unavailable: true };
      const rows = [];
      for (const [day, models] of Object.entries(summary.daily)) {
        for (const [key, usage] of Object.entries(models)) {
          const price = sessionCost({ [key]: usage });
          rows.push({ day, model: key, label: modelDisplayName(key), requests: usage.requests,
            input: usage.inputTokens, cached: usage.cachedInputTokens, writes: usage.cacheWriteInputTokens,
            output: usage.outputTokens, reasoning: usage.reasoningOutputTokens, tokens: usage.totalTokens,
            generated: usage.generation.outputTokens, generationMs: usage.generation.durationMs,
            timedRequests: usage.generation.requestCount, firstTokenMs: usage.firstToken.durationMs,
            firstTokenCount: usage.firstToken.count, toolMs: usage.toolDurationMs,
            usd: price?.knownUsd || 0, savings: price?.breakdown.cacheSavings || 0,
            partial: (usage.requests > 0 && !price?.complete) || summary.accountingIncomplete || summary.parseFailures > 0 });
        }
      }
      return { id, rows, kind: summary.kind || 'chat', turns: summary.turnCount, tools: summary.toolCallCount,
        projectKey: summary.projectKey || 'unknown', projectName: summary.projectName || '',
        parentThreadId: summary.parentThreadId,
        incomplete: Boolean(summary.parseFailures || summary.accountingIncomplete) };
    } catch { return { id, unavailable: true }; }
  }

  return {
    async query(ids) {
      const run = pending.then(async () => {
        if (!ids) return list();
        const results = [];
        for (const id of new Set(ids)) results.push(await read(id));
        return { results };
      });
      pending = run.catch(() => {});
      return run;
    },
    async close() { await pending; prices.close(); catalog.close(); await reader.flush(); },
  };
}

module.exports = { dashboardTools, resource, renderDashboard, createReport };
