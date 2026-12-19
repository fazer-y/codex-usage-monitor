'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { normalizeUsageRecord } = require('../schema');

const DEFAULT_BATCH = 6;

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

function tryRequire(modulePath) {
  try {
    return require(modulePath);
  } catch {
    return null;
  }
}

function parsePlanUsageHistoryFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    if (!raw || !Array.isArray(raw.samples) || !raw.samples.length) return null;
    const latest = raw.samples[raw.samples.length - 1];
    if (!latest || typeof latest !== 'object') return null;

    const u = raw.version === 2 && latest.u && typeof latest.u === 'object' ? latest.u : latest;
    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const recordedAt = typeof latest.t === 'number' && Number.isFinite(latest.t)
      ? new Date(latest.t).toISOString()
      : null;

    const quota = {
      fiveHour: num(u.fh),
      sevenDay: num(u.sd),
      sevenDayOpus: num(u.so),
      sevenDaySonnet: num(u.sn),
      sevenDayCowork: num(u.cw),
      sevenDayOauthApps: num(u.oa),
      sevenDayOmelette: num(u.om),
      omelettePromotional: num(u.op),
      extraUsage: num(u.xu),
      recordedAt,
      sampleCount: raw.samples.length,
    };
    const hasAny = [quota.fiveHour, quota.sevenDay, quota.sevenDayOpus, quota.sevenDaySonnet,
      quota.sevenDayCowork, quota.extraUsage].some(v => v != null);
    return hasAny ? quota : null;
  } catch {
    return null;
  }
}

function normalizeQuotaObject(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const fiveHour = num(raw.fiveHour ?? raw.five_hour ?? raw.fh);
  const sevenDay = num(raw.sevenDay ?? raw.seven_day ?? raw.sd);
  const sevenDayOpus = num(raw.sevenDayOpus ?? raw.seven_day_opus ?? raw.so);
  const sevenDaySonnet = num(raw.sevenDaySonnet ?? raw.seven_day_sonnet ?? raw.sn);
  const sevenDayCowork = num(raw.sevenDayCowork ?? raw.seven_day_cowork ?? raw.cw);
  const extraUsage = num(raw.extraUsage ?? raw.extra_usage ?? raw.xu);
  const recordedAt = typeof raw.recordedAt === 'string'
    ? raw.recordedAt
    : (typeof raw.updatedAt === 'string'
      ? raw.updatedAt
      : (typeof raw.timestampMs === 'number' && Number.isFinite(raw.timestampMs)
        ? new Date(raw.timestampMs).toISOString()
        : (typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp)
          ? new Date(raw.timestamp).toISOString()
          : (typeof raw.t === 'number' && Number.isFinite(raw.t) ? new Date(raw.t).toISOString() : null))));
  if ([fiveHour, sevenDay, sevenDayOpus, sevenDaySonnet, sevenDayCowork, extraUsage].every(v => v == null)) {
    return null;
  }
  return {
    fiveHour,
    sevenDay,
    sevenDayOpus,
    sevenDaySonnet,
    sevenDayCowork,
    extraUsage,
    recordedAt,
    sampleCount: typeof raw.sampleCount === 'number' ? raw.sampleCount : null,
  };
}

class ClaudeAdapter {
  constructor(options = {}) {
    this.id = 'claude';
    this.platform = 'claude';
    const env = options.env || process.env;
    const homeDir = options.homeDir || os.homedir();
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');

    this.claudeHome = options.claudeHome || env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude');
    this.appDataClaude = options.appDataClaude || path.join(appData, 'Claude');
    this.planUsageFile = options.planUsageFile || path.join(this.appDataClaude, 'plan-usage-history.json');
    this.now = options.now || Date.now;

    // DI hooks for unit tests & lazy loading of claude/lib modules.
    this._injectedHistoryStore = options.historyStore || null;
    this._injectedSessionStore = options.sessionStore || null;
    this._injectedHistoryClass = options.HistoryStore || null;
    this._injectedSessionClass = options.SessionStore || null;
    this._injectedReadQuota = options.readQuota || null;
    this._historyOptions = options.historyOptions || {
      claudeConfigDir: this.claudeHome,
      claudeAppDataDir: this.appDataClaude,
      quotaFile: this.planUsageFile,
      ...(options.claudeJsonFile !== undefined ? { claudeJsonFile: options.claudeJsonFile } : {}),
    };

    this.historyStore = null;
    this.sessionStore = null;
    this.maxBatch = DEFAULT_BATCH;
    this.sessionCache = new Map();
    this.lastHealth = null;
    this.lastLiveSnapshot = null;
  }

  _ensureHistoryStore() {
    if (this.historyStore) return this.historyStore;
    if (this._injectedHistoryStore) {
      this.historyStore = this._injectedHistoryStore;
      return this.historyStore;
    }
    const mod = this._injectedHistoryClass
      ? { HistoryStore: this._injectedHistoryClass, MAX_BATCH: DEFAULT_BATCH }
      : tryRequire('../../../claude/lib/history');
    if (mod?.HistoryStore) {
      this.maxBatch = Number.isInteger(mod.MAX_BATCH) && mod.MAX_BATCH > 0 ? mod.MAX_BATCH : DEFAULT_BATCH;
      this.historyStore = new mod.HistoryStore(this._historyOptions);
    }
    return this.historyStore;
  }

  _ensureSessionStore() {
    if (this.sessionStore) return this.sessionStore;
    if (this._injectedSessionStore) {
      this.sessionStore = this._injectedSessionStore;
      return this.sessionStore;
    }
    const mod = this._injectedSessionClass
      ? { SessionStore: this._injectedSessionClass }
      : tryRequire('../../../claude/lib/session-store');
    if (mod?.SessionStore) {
      this.sessionStore = new mod.SessionStore(this._historyOptions);
    }
    return this.sessionStore;
  }

  _readQuota() {
    if (typeof this._injectedReadQuota === 'function') {
      try {
        const res = this._injectedReadQuota(this.planUsageFile);
        const norm = normalizeQuotaObject(res);
        if (norm) return norm;
      } catch { /* Fall through to file reader. */ }
    }
    const quotaMod = tryRequire('../../../claude/lib/quota');
    if (quotaMod) {
      const fn = quotaMod.readPlanQuota || quotaMod.readQuota || quotaMod.readPlanUsage || quotaMod.loadQuota;
      if (typeof fn === 'function') {
        try {
          const res = fn(this.planUsageFile);
          const norm = normalizeQuotaObject(res);
          if (norm) return norm;
        } catch { /* Fall through to safe built-in parser. */ }
      }
    }
    return parsePlanUsageHistoryFile(this.planUsageFile);
  }

  async scan() {
    const syncIso = new Date(this.now()).toISOString();
    const roots = [
      checkRoot(path.join(this.claudeHome, 'projects')),
      checkRoot(path.join(this.appDataClaude, 'claude-code-sessions')),
      checkRoot(path.join(this.appDataClaude, 'local-agent-mode-sessions')),
      checkRoot(this.planUsageFile),
    ];
    const anyRootExists = roots.some(r => r.exists) || checkRoot(this.appDataClaude).exists || checkRoot(this.claudeHome).exists;
    const warnings = [];
    const records = [];
    const revisionParts = [];
    let sessionCount = 0;
    let unreadableCount = 0;
    let latestMtime = 0;

    const history = this._ensureHistoryStore();
    if (history) {
      const listed = await history.list();
      const sessions = Array.isArray(listed?.sessions) ? listed.sessions : [];
      sessionCount = sessions.length;

      const byId = new Map();
      const toRead = [];
      for (const session of sessions) {
        if (!session?.id) continue;
        byId.set(session.id, session);
        const rev = String(session.revision ?? `${session.modified || 0}:${session.size || 0}`);
        revisionParts.push(`${session.id}=${rev}`);
        if (Number.isFinite(session.modified) && session.modified > latestMtime) {
          latestMtime = session.modified;
        }
        const cached = this.sessionCache.get(session.id);
        if (!cached || cached.revision !== rev) {
          toRead.push(session.id);
        }
      }

      // Read changed sessions in batches of maxBatch (or readAll if read() is absent).
      const fetchedResults = [];
      if (toRead.length) {
        if (typeof history.read === 'function') {
          for (let i = 0; i < toRead.length; i += this.maxBatch) {
            const batch = toRead.slice(i, i + this.maxBatch);
            const resp = await history.read(batch);
            for (const item of resp?.results || []) fetchedResults.push(item);
          }
        } else if (typeof history.readAll === 'function') {
          const resp = await history.readAll();
          for (const item of resp?.results || []) {
            if (toRead.includes(item?.id)) fetchedResults.push(item);
          }
        }
      }

      for (const item of fetchedResults) {
        if (!item?.id) continue;
        const meta = byId.get(item.id);
        const rev = String(meta?.revision ?? `${meta?.modified || 0}:${meta?.size || 0}`);
        if (item.unavailable) {
          unreadableCount++;
          continue;
        }
        const sessionRecords = [];
        const modifiedMs = Number.isFinite(meta?.modified) ? meta.modified : null;
        const lastActivityAt = modifiedMs ? new Date(modifiedMs).toISOString() : null;
        let assignedSessionCounts = false;

        for (const row of item.rows || []) {
          const inputTokens = Math.max(
            Number(row.input) || 0,
            (Number(row.cached) || 0) + (Number(row.writes) || 0),
          );
          const outputTokens = Number(row.output) || 0;
          const totalTokens = Number(row.tokens) || (inputTokens + outputTokens);

          sessionRecords.push(normalizeUsageRecord({
            harness: 'claude',
            platform: 'claude',
            sessionId: item.id,
            sessionTitle: item.title || meta?.title || '',
            kind: item.kind || meta?.kind || 'code',
            parentSessionId: item.parentThreadId || meta?.parentThreadId || null,
            archived: Boolean(item.archived || meta?.archived),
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
            toolMs: row.toolMs || 0,
            usd: row.usd || 0,
            cacheSavingsUsd: row.savings || 0,
            costComplete: row.costComplete !== undefined
              ? Boolean(row.costComplete) && !item.incomplete
              : !row.partial && !item.incomplete,
            partial: Boolean(item.incomplete),
            lastActivityAt,
          }));
          assignedSessionCounts = true;
        }

        this.sessionCache.set(item.id, { revision: rev, records: sessionRecords });
      }

      for (const id of this.sessionCache.keys()) {
        if (!byId.has(id)) this.sessionCache.delete(id);
      }

      for (const session of sessions) {
        const cached = this.sessionCache.get(session.id);
        if (cached) {
          for (const rec of cached.records) records.push(rec);
        }
      }
    } else {
      warnings.push('Claude core history module not loaded yet.');
    }

    // Gather live snapshot + plan quota (gracefully surfaces quota even with 0 local transcripts).
    const quotaFromFile = this._readQuota();
    let liveSession = null;
    const store = this._ensureSessionStore();
    if (store && typeof store.read === 'function') {
      try {
        liveSession = await store.read();
      } catch { /* Keep quota fallback intact. */ }
      try { store.release?.(); } catch {}
    }

    const stats = liveSession?.stats || null;
    const quota = normalizeQuotaObject(stats?.quota) || quotaFromFile;
    if (quota?.recordedAt) {
      const qMs = Date.parse(quota.recordedAt);
      if (Number.isFinite(qMs) && qMs > latestMtime) latestMtime = qMs;
      revisionParts.push(`quota=${quota.recordedAt}:${quota.fiveHour}:${quota.sevenDay}`);
    }

    const totalLiveTokens = stats
      ? ((stats.promptTokens || 0) + (stats.outputTokens || 0))
      : 0;

    const liveSnapshot = {
      available: Boolean(stats || quota),
      conversationTitle: liveSession?.title || '',
      model: stats?.model || '',
      tokens: totalLiveTokens,
      cacheHit: typeof stats?.hitRate === 'number' && Number.isFinite(stats.hitRate) ? stats.hitRate : null,
      genSpeed: typeof stats?.tokensPerSecond === 'number' && Number.isFinite(stats.tokensPerSecond)
        ? stats.tokensPerSecond : null,
      quota,
    };

    if (unreadableCount > 0) {
      warnings.push(`${unreadableCount} Claude transcript(s) could not be read.`);
    }
    if (sessionCount === 0 && anyRootExists) {
      warnings.push(
        quota
          ? 'No local Claude Code/Cowork transcripts yet; displaying plan quota from plan-usage-history.json.'
          : 'No local Claude Code/Cowork transcripts found yet.',
      );
    }

    const status = sessionCount > 0
      ? 'ok'
      : (quota ? 'ok' : (anyRootExists ? 'empty' : 'missing'));

    revisionParts.sort();
    const revision = createHash('sha256').update(revisionParts.join('\n')).digest('hex').slice(0, 16);

    const health = {
      status,
      roots,
      sessionCount,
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

module.exports = { ClaudeAdapter, parsePlanUsageHistoryFile, normalizeQuotaObject };
