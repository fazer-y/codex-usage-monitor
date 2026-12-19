'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { HistoryStore, MAX_BATCH } = require('../../../antigravity/lib/history');
const { SessionStore } = require('../../../antigravity/lib/session-store');
const { normalizeUsageRecord } = require('../schema');

// Optional Gemini API-equivalent pricing estimates (USD per 1M tokens).
// Subscription/IDE usage is estimated against public API list rates.
const GEMINI_PRICING_RULES = Object.freeze([
  { match: /gemini[-_\s.]*3(?:\.\d+)?[-_\s.]*pro/i, input: 1.25, cached: 0.3125, output: 10.0 },
  { match: /gemini[-_\s.]*3(?:\.\d+)?[-_\s.]*flash[-_\s.]*lite/i, input: 0.10, cached: 0.025, output: 0.40 },
  { match: /gemini[-_\s.]*3(?:\.\d+)?[-_\s.]*flash/i, input: 0.30, cached: 0.075, output: 2.50 },
  { match: /gemini[-_\s.]*2\.5[-_\s.]*pro/i, input: 1.25, cached: 0.3125, output: 10.0 },
  { match: /gemini[-_\s.]*2\.5[-_\s.]*flash[-_\s.]*lite/i, input: 0.10, cached: 0.025, output: 0.40 },
  { match: /gemini[-_\s.]*2\.5[-_\s.]*flash/i, input: 0.30, cached: 0.075, output: 2.50 },
  { match: /gemini[-_\s.]*2\.0[-_\s.]*flash[-_\s.]*lite/i, input: 0.075, cached: 0.01875, output: 0.30 },
  { match: /gemini[-_\s.]*2\.0[-_\s.]*flash/i, input: 0.10, cached: 0.025, output: 0.40 },
  { match: /gemini[-_\s.]*1\.5[-_\s.]*pro/i, input: 1.25, cached: 0.3125, output: 5.0 },
  { match: /gemini[-_\s.]*1\.5[-_\s.]*flash/i, input: 0.075, cached: 0.01875, output: 0.30 },
]);

function estimateAntigravityCost(model, usage) {
  if (typeof model !== 'string' || !model.trim() || !usage) {
    return { usd: 0, cacheSavingsUsd: 0, complete: false };
  }
  const rule = GEMINI_PRICING_RULES.find(item => item.match.test(model));
  if (!rule) return { usd: 0, cacheSavingsUsd: 0, complete: false };

  const input = Math.max(0, Number(usage.input) || 0);
  const cached = Math.min(input, Math.max(0, Number(usage.cached) || 0));
  const writes = Math.min(input - cached, Math.max(0, Number(usage.writes) || 0));
  const uncached = Math.max(0, input - cached - writes);
  const output = Math.max(0, Number(usage.output) || 0);

  const usd = ((uncached + writes) * rule.input + cached * rule.cached + output * rule.output) / 1_000_000;
  const cacheSavingsUsd = (cached * (rule.input - rule.cached)) / 1_000_000;
  return {
    usd: Number.isFinite(usd) ? usd : 0,
    cacheSavingsUsd: Number.isFinite(cacheSavingsUsd) ? cacheSavingsUsd : 0,
    complete: true,
  };
}

function checkRoot(filePath) {
  let exists = false;
  let readable = false;
  try {
    const stat = fs.statSync(filePath);
    exists = stat.isDirectory() || stat.isFile();
    if (exists) {
      fs.accessSync(filePath, fs.constants.R_OK);
      readable = true;
    }
  } catch { /* Missing or unreadable path. */ }
  return { path: filePath, exists, readable };
}

class AntigravityAdapter {
  constructor(options = {}) {
    this.id = 'antigravity';
    this.platform = 'gemini';
    const env = options.env || process.env;
    const homeDir = options.homeDir || os.homedir();
    this.dataRoot = options.dataRoot
      || env.ANTIGRAVITY_USAGE_MONITOR_HOME
      || path.join(homeDir, '.gemini', 'antigravity');
    this.now = options.now || Date.now;
    this.estimateCost = options.estimateCost !== false;
    this.historyStore = options.historyStore || new HistoryStore(this.dataRoot);
    this.sessionStore = options.sessionStore || new SessionStore(this.dataRoot, { now: this.now });
    this.sessionCache = new Map();
    this.lastHealth = null;
    this.lastLiveSnapshot = null;
  }

  async scan() {
    const syncIso = new Date(this.now()).toISOString();
    const summaryFile = path.join(this.dataRoot, 'conversation_summaries.db');
    const conversationsDir = path.join(this.dataRoot, 'conversations');
    const roots = [
      checkRoot(summaryFile),
      checkRoot(conversationsDir),
    ];
    const rootInfo = checkRoot(this.dataRoot);
    const warnings = [];

    if (!rootInfo.exists && !roots.some(r => r.exists)) {
      const health = {
        status: 'missing',
        roots: [rootInfo, ...roots],
        sessionCount: 0,
        unreadableCount: 0,
        lastActivityAt: null,
        lastSyncAt: syncIso,
        warnings: ['Antigravity data directory not found.'],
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

    const listed = this.historyStore.list();
    const sessions = Array.isArray(listed?.sessions) ? listed.sessions : [];
    const byId = new Map();
    const toRead = [];
    const revisionParts = [];
    let latestMtime = 0;

    for (const session of sessions) {
      if (!session?.id) continue;
      byId.set(session.id, session);
      const rev = String(session.revision ?? session.modified ?? '');
      revisionParts.push(`${session.id}=${rev}`);
      if (Number.isFinite(session.modified) && session.modified > latestMtime) {
        latestMtime = session.modified;
      }
      const cached = this.sessionCache.get(session.id);
      if (!cached || cached.revision !== rev) {
        toRead.push(session.id);
      }
    }

    let unreadableCount = 0;
    for (let i = 0; i < toRead.length; i += MAX_BATCH) {
      const batch = toRead.slice(i, i + MAX_BATCH);
      const { results } = this.historyStore.read(batch);
      for (const item of results || []) {
        if (!item?.id) continue;
        const meta = byId.get(item.id);
        const rev = String(meta?.revision ?? meta?.modified ?? '');
        if (item.unavailable) {
          unreadableCount++;
          continue;
        }
        const sessionRecords = [];
        const lastActivityAt = Number.isFinite(meta?.modified) && meta.modified > 0
          ? new Date(meta.modified).toISOString()
          : null;
        let assignedSessionCounts = false;

        for (const row of item.rows || []) {
          const price = this.estimateCost
            ? estimateAntigravityCost(row.model || row.label, row)
            : { usd: 0, cacheSavingsUsd: 0, complete: false };
          const inputTokens = Math.max(
            Number(row.input) || 0,
            (Number(row.cached) || 0) + (Number(row.writes) || 0),
          );
          const outputTokens = Number(row.output) || 0;
          const totalTokens = Number(row.tokens) || (inputTokens + outputTokens);

          sessionRecords.push(normalizeUsageRecord({
            harness: 'antigravity',
            platform: 'gemini',
            sessionId: item.id,
            sessionTitle: item.title || meta?.title || '',
            kind: item.kind || meta?.kind || 'chat',
            parentSessionId: item.parentThreadId || meta?.parentThreadId || null,
            archived: false,
            projectKey: item.projectKey || meta?.projectKey || 'unknown',
            projectName: item.projectName || meta?.projectName || '',
            day: row.day || 'unknown',
            model: row.model || 'unknown',
            modelLabel: row.label || row.model || 'unknown',
            requests: row.requests || 0,
            turns: assignedSessionCounts ? 0 : (item.turns || 0),
            tools: assignedSessionCounts ? 0 : (item.tools || 0),
            inputTokens,
            cachedInputTokens: row.cached || 0,
            cacheWriteInputTokens: row.writes || 0,
            outputTokens,
            reasoningTokens: row.reasoning || 0,
            totalTokens,
            generatedTokens: row.generated || 0,
            generationMs: row.generationMs || 0,
            timedRequests: row.timedRequests || 0,
            firstTokenMs: row.firstTokenMs || 0,
            firstTokenCount: row.firstTokenCount || 0,
            toolMs: 0,
            usd: price.usd,
            cacheSavingsUsd: price.cacheSavingsUsd,
            costComplete: price.complete,
            partial: Boolean(row.partial || item.incomplete),
            lastActivityAt,
          }));
          assignedSessionCounts = true;
        }

        this.sessionCache.set(item.id, { revision: rev, records: sessionRecords });
      }
    }

    for (const id of this.sessionCache.keys()) {
      if (!byId.has(id)) this.sessionCache.delete(id);
    }

    const records = [];
    for (const session of sessions) {
      const cached = this.sessionCache.get(session.id);
      if (cached) {
        for (const rec of cached.records) records.push(rec);
      }
    }

    // Build live snapshot from most recently modified conversation and immediately release SQLite reader.
    let liveSnapshot = {
      available: false,
      conversationTitle: '',
      model: '',
      tokens: 0,
      cacheHit: null,
      genSpeed: null,
      quota: null,
    };
    const latestSession = sessions[0];
    if (latestSession?.id && typeof this.sessionStore.readId === 'function') {
      try {
        const live = this.sessionStore.readId(latestSession.id);
        const stats = live?.stats;
        if (stats) {
          liveSnapshot = {
            available: true,
            conversationTitle: live.title || latestSession.title || '',
            model: stats.model || '',
            tokens: (stats.promptTokens || 0) + (stats.outputTokens || 0),
            cacheHit: typeof stats.hitRate === 'number' && Number.isFinite(stats.hitRate) ? stats.hitRate : null,
            genSpeed: typeof stats.tokensPerSecond === 'number' && Number.isFinite(stats.tokensPerSecond)
              ? stats.tokensPerSecond : null,
            quota: null,
          };
        }
      } catch { /* Keep live snapshot gracefully unavailable on transient DB lock. */ } finally {
        try { this.sessionStore.release?.(); } catch {}
      }
    }

    if (unreadableCount > 0) {
      warnings.push(`${unreadableCount} Antigravity conversation database(s) could not be read.`);
    }

    revisionParts.sort();
    const revision = createHash('sha256').update(revisionParts.join('\n')).digest('hex').slice(0, 16);
    const status = sessions.length > 0 ? 'ok' : (roots.some(r => r.exists) ? 'empty' : 'missing');

    const health = {
      status,
      roots,
      sessionCount: sessions.length,
      unreadableCount,
      lastActivityAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : null,
      lastSyncAt: syncIso,
      warnings,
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
    try { this.historyStore?.close?.(); } catch {}
    try { this.sessionStore?.close?.(); } catch {}
    this.sessionCache.clear();
  }
}

module.exports = { AntigravityAdapter, estimateAntigravityCost, GEMINI_PRICING_RULES };
