'use strict';

const { createHash } = require('node:crypto');
const { loadRuntimePricing, pricingRevision } = require('./pricing');
const {
  discoverSessions,
  fileStatBigInt,
  parseTranscriptFile,
  resolveClaudePaths,
} = require('./transcript');

const MAX_BATCH = 6;
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/;

const hash16 = value => createHash('sha256').update(value).digest('hex').slice(0, 16);

function isValidSessionId(id) {
  return typeof id === 'string'
    && SAFE_SESSION_ID.test(id)
    && !id.includes('..')
    && !id.includes('\\');
}

function buildDescriptor(item, timeZone, priceRev) {
  const descriptor = {
    id: item.id,
    title: item.title || '',
    kind: item.kind || 'code',
    parentThreadId: item.parentThreadId || null,
    projectKey: item.projectKey || 'unknown',
    projectName: item.projectName || '',
    modified: Number.isFinite(item.modified) ? item.modified : 0,
    size: Number.isFinite(item.size) ? item.size : 0,
  };
  descriptor.revision = hash16(JSON.stringify([
    descriptor.id,
    descriptor.title,
    descriptor.kind,
    descriptor.parentThreadId,
    descriptor.projectKey,
    descriptor.projectName,
    timeZone,
    item.fileRevision,
    priceRev,
  ]));
  return descriptor;
}

function readEntry(entry) {
  if (!entry?.file || !fileStatBigInt(entry.file)) {
    return { id: entry?.descriptor?.id || 'unknown', unavailable: true };
  }
  const parsed = parseTranscriptFile(entry.file, {
    isSubagent: entry.isSubagent,
    isAudit: entry.isAudit,
  });
  const base = entry.descriptor;
  const title = base.title || parsed.title || '';
  const projectKey = base.projectKey !== 'unknown' ? base.projectKey : parsed.projectKey;
  const projectName = base.projectName || parsed.projectName || '';
  const rows = parsed.rows.map(row => ({
    day: row.day,
    model: row.model,
    label: row.label,
    requests: row.requests,
    input: row.input,
    cached: row.cached,
    writes: row.writes,
    output: row.output,
    reasoning: row.reasoning,
    tokens: row.tokens,
    generated: row.generated,
    generationMs: row.generationMs,
    timedRequests: row.timedRequests,
    firstTokenMs: row.firstTokenMs,
    firstTokenCount: row.firstTokenCount,
    toolMs: row.toolMs,
    usd: row.usd,
    savings: row.savings,
    costComplete: row.costComplete,
    partial: row.partial,
  }));

  return {
    ...base,
    title,
    projectKey,
    projectName,
    turns: parsed.turns,
    tools: parsed.tools,
    incomplete: parsed.incomplete,
    rows,
  };
}

class HistoryStore {
  constructor(options = {}) {
    const opts = typeof options === 'string' ? { claudeConfigDir: options } : (options || {});
    this.paths = resolveClaudePaths(opts);
    this.sessions = null;
    this.headerCache = new Map();
    if (this.paths.claudeJsonFile) {
      loadRuntimePricing(this.paths.claudeJsonFile);
    }
  }

  list() {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const priceRev = pricingRevision();
    const discovered = discoverSessions(this.paths, this.headerCache);
    const catalog = new Map();

    for (const item of discovered) {
      if (!item.file || item.hasTranscript === false) continue;
      if (!isValidSessionId(item.id)) continue;
      if (catalog.has(item.id)) continue;
      const descriptor = buildDescriptor(item, timeZone, priceRev);
      catalog.set(item.id, {
        descriptor,
        file: item.file,
        isSubagent: Boolean(item.isSubagent),
        isAudit: Boolean(item.isAudit),
      });
    }

    this.sessions = catalog;
    const sessions = [...catalog.values()]
      .map(entry => entry.descriptor)
      .sort((a, b) => b.modified - a.modified);
    return { sessions, timeZone };
  }

  read(ids) {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BATCH
        || !ids.every(isValidSessionId)) {
      throw new RangeError('Expected one to six session IDs');
    }
    if (!this.sessions) this.list();

    const results = [];
    for (const id of new Set(ids)) {
      const entry = this.sessions.get(id);
      if (entry) {
        try {
          results.push(readEntry(entry));
          continue;
        } catch {
          // Isolate unreadable or concurrently deleted transcripts so the batch completes.
        }
      }
      results.push({ id, unavailable: true });
    }
    return { results };
  }

  readAll() {
    const { sessions, timeZone } = this.list();
    const results = [];
    for (const session of sessions) {
      const entry = this.sessions.get(session.id);
      if (!entry) continue;
      try {
        results.push(readEntry(entry));
      } catch {
        results.push({ id: session.id, unavailable: true });
      }
    }
    return { sessions, results, timeZone };
  }

  close() {
    this.sessions = null;
    this.headerCache.clear();
  }
}

module.exports = {
  HistoryStore,
  MAX_BATCH,
  isValidSessionId,
};
