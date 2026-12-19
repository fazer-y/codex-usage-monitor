'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { SessionCatalog } = require('../../../desktop/session-catalog');
const { SessionReader } = require('../../../desktop/session-reader');
const { sessionCost, modelDisplayName, pricingRevision } = require('../../../lib/pricing');
const { defaultCodexHome } = require('../../../lib/session');
const { normalizeUsageRecord } = require('../schema');

function checkRoot(dirPath) {
  let exists = false;
  let readable = false;
  try {
    const stat = fs.statSync(dirPath);
    exists = stat.isDirectory() || stat.isFile();
    if (exists) {
      fs.accessSync(dirPath, fs.constants.R_OK);
      readable = true;
    }
  } catch { /* Missing or unreadable root. */ }
  return { path: dirPath, exists, readable };
}

function extractCodexQuota(summary) {
  const limits = summary?.rateLimits;
  if (!limits || (!limits.primary && !limits.secondary)) return null;
  let fiveHour = null;
  let sevenDay = null;
  let fiveHourResetsAt = null;
  let sevenDayResetsAt = null;
  for (const slot of [limits.primary, limits.secondary]) {
    if (!slot) continue;
    if (slot.windowMinutes === 300) {
      fiveHour = slot.usedPercent;
      fiveHourResetsAt = slot.resetsAt || null;
    } else if (slot.windowMinutes === 10080) {
      sevenDay = slot.usedPercent;
      sevenDayResetsAt = slot.resetsAt || null;
    }
  }
  if (fiveHour == null && sevenDay == null) return null;
  return {
    fiveHour,
    sevenDay,
    fiveHourResetsAt,
    sevenDayResetsAt,
    planType: summary.planType || null,
    recordedAt: summary.rateLimitsRecordedAt || null,
  };
}

function computeSummaryGenSpeed(summary) {
  if (!summary?.models) return null;
  let generated = 0;
  let durationMs = 0;
  for (const usage of Object.values(summary.models)) {
    generated += usage?.generation?.outputTokens || 0;
    durationMs += usage?.generation?.durationMs || 0;
  }
  return durationMs > 0 ? (generated * 1000) / durationMs : null;
}

class CodexAdapter {
  constructor(options = {}) {
    this.id = 'codex';
    this.platform = 'gpt';
    this.codexHome = options.codexHome || defaultCodexHome();
    this.now = options.now || Date.now;
    this.catalog = options.catalog || new SessionCatalog(this.codexHome);
    this.reader = options.reader || new SessionReader({
      maxEntries: options.maxEntries ?? 64,
      cacheDirectory: options.cacheDirectory ?? null, // Strictly read-only by default.
      now: this.now,
    });
    this.sessionCache = new Map();
    this.lastHealth = null;
    this.lastLiveSnapshot = null;
  }

  async scan() {
    const syncIso = new Date(this.now()).toISOString();
    const roots = [
      checkRoot(path.join(this.codexHome, 'sessions')),
      checkRoot(path.join(this.codexHome, 'archived_sessions')),
    ];
    const homeInfo = checkRoot(this.codexHome);
    const warnings = [];

    if (!homeInfo.exists) {
      const health = {
        status: 'missing',
        roots: [homeInfo, ...roots],
        sessionCount: 0,
        unreadableCount: 0,
        lastActivityAt: null,
        lastSyncAt: syncIso,
        warnings: ['Codex data directory not found.'],
      };
      const liveSnapshot = {
        available: false,
        conversationTitle: '',
        model: '',
        tokens: 0,
        cacheHit: null,
        genSpeed: null,
        quota: null,
      };
      this.lastHealth = health;
      this.lastLiveSnapshot = liveSnapshot;
      return { records: [], revision: 'missing', health, liveSnapshot };
    }

    const records = [];
    const seenIds = new Set();
    const revisionParts = [];
    let sessionCount = 0;
    let unreadableCount = 0;
    let latestMtime = 0;
    let latestLive = null;

    try {
      this.catalog.scan();
      const priceRev = pricingRevision();

      for (const [id, entry] of this.catalog.files) {
        let stat;
        try {
          stat = await fs.promises.stat(entry.file);
        } catch {
          unreadableCount++;
          continue;
        }
        seenIds.add(id);
        sessionCount++;
        const mtimeMs = Math.floor(stat.mtimeMs);
        if (mtimeMs > latestMtime) latestMtime = mtimeMs;

        const indexed = this.catalog.lookupDatabase(id);
        const title = (indexed?.title || entry.title || '').split(/\r?\n/)[0].trim().slice(0, 100);
        const archived = path.relative(this.codexHome, entry.file).split(path.sep)[0] === 'archived_sessions';
        const compressed = /\.zst$/i.test(entry.file) ? 1 : 0;
        const sessionRev = [stat.size, stat.mtimeMs, stat.ino, priceRev, title, archived ? 1 : 0, compressed].join(':');
        revisionParts.push(`${id}=${sessionRev}`);

        let cached = this.sessionCache.get(id);
        if (!cached || cached.revision !== sessionRev) {
          try {
            const summary = await this.reader.read(entry.file);
            if (!summary) {
              cached = { revision: sessionRev, records: [], live: null, mtimeMs };
            } else {
              const sessionRecords = [];
              const lastActivityAt = new Date(mtimeMs).toISOString();
              let assignedSessionCounts = false;

              for (const [day, models] of Object.entries(summary.daily || {})) {
                for (const [modelKey, usage] of Object.entries(models || {})) {
                  const price = sessionCost({ [modelKey]: usage });
                  const partial = Boolean(summary.accountingIncomplete) || (summary.parseFailures || 0) > 0;
                  sessionRecords.push(normalizeUsageRecord({
                    harness: 'codex',
                    platform: 'gpt',
                    sessionId: summary.sessionId || id,
                    sessionTitle: title,
                    kind: summary.kind || 'chat',
                    parentSessionId: summary.parentThreadId || null,
                    archived,
                    projectKey: summary.projectKey || 'unknown',
                    projectName: summary.projectName || '',
                    day,
                    model: modelKey,
                    modelLabel: modelDisplayName(modelKey) || modelKey,
                    requests: usage.requests || 0,
                    turns: assignedSessionCounts ? 0 : (summary.turnCount || 0),
                    tools: assignedSessionCounts ? 0 : (summary.toolCallCount || 0),
                    inputTokens: usage.inputTokens || 0,
                    cachedInputTokens: usage.cachedInputTokens || 0,
                    cacheWriteInputTokens: usage.cacheWriteInputTokens || 0,
                    outputTokens: usage.outputTokens || 0,
                    reasoningTokens: usage.reasoningOutputTokens || 0,
                    totalTokens: usage.totalTokens || ((usage.inputTokens || 0) + (usage.outputTokens || 0)),
                    generatedTokens: usage.generation?.outputTokens || 0,
                    generationMs: usage.generation?.durationMs || 0,
                    timedRequests: usage.generation?.requestCount || 0,
                    firstTokenMs: usage.firstToken?.durationMs || 0,
                    firstTokenCount: usage.firstToken?.count || 0,
                    toolMs: usage.toolDurationMs || 0,
                    usd: price?.knownUsd || 0,
                    cacheSavingsUsd: price?.breakdown?.cacheSavings || 0,
                    costComplete: Boolean(price?.complete) && !summary.accountingIncomplete && !(summary.parseFailures > 0),
                    partial,
                    lastActivityAt,
                  }));
                  assignedSessionCounts = true;
                }
              }

              const live = {
                available: true,
                conversationTitle: title || summary.projectName || '',
                model: summary.modelName || summary.model || '',
                tokens: summary.totalUsage?.totalTokens || 0,
                cacheHit: summary.totalUsage?.inputTokens > 0
                  ? summary.totalUsage.cachedInputTokens / summary.totalUsage.inputTokens
                  : null,
                genSpeed: computeSummaryGenSpeed(summary),
                quota: extractCodexQuota(summary),
              };
              cached = { revision: sessionRev, records: sessionRecords, live, mtimeMs };
            }
            this.sessionCache.set(id, cached);
          } catch {
            unreadableCount++;
            continue;
          }
        }

        for (const rec of cached.records) records.push(rec);
        if (cached.live && (!latestLive || cached.mtimeMs >= latestLive.mtimeMs)) {
          latestLive = { mtimeMs: cached.mtimeMs, live: cached.live };
        }
      }

      // Evict removed sessions from cache.
      for (const id of this.sessionCache.keys()) {
        if (!seenIds.has(id)) this.sessionCache.delete(id);
      }
    } finally {
      // Never hold SQLite read handles open between scans.
      this.catalog.close?.();
    }

    if (unreadableCount > 0) {
      warnings.push(`${unreadableCount} Codex session file(s) could not be read.`);
    }

    revisionParts.sort();
    const revision = createHash('sha256').update(revisionParts.join('\n')).digest('hex').slice(0, 16);
    const status = sessionCount > 0 ? 'ok' : (roots.some(r => r.exists) ? 'empty' : 'missing');

    const health = {
      status,
      roots,
      sessionCount,
      unreadableCount,
      lastActivityAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : null,
      lastSyncAt: syncIso,
      warnings,
    };

    const liveSnapshot = latestLive?.live || {
      available: false,
      conversationTitle: '',
      model: '',
      tokens: 0,
      cacheHit: null,
      genSpeed: null,
      quota: null,
    };

    this.lastHealth = health;
    this.lastLiveSnapshot = liveSnapshot;
    return { records, revision, health, liveSnapshot };
  }

  async getLiveSnapshot() {
    if (!this.lastLiveSnapshot) await this.scan();
    return this.lastLiveSnapshot;
  }

  async getHealth() {
    if (!this.lastHealth) await this.scan();
    return this.lastHealth;
  }

  async close() {
    this.catalog.close?.();
    await this.reader.flush?.();
    this.sessionCache.clear();
  }
}

module.exports = { CodexAdapter };
