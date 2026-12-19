'use strict';

const fs = require('node:fs');
const { modelDisplayName, loadRuntimePricing, pricingRevision } = require('./pricing');
const { readPlanQuota } = require('./quota');
const { readLiveCliSessionIds, selectActiveSession } = require('./window-selection');
const {
  createTranscriptAccumulator,
  discoverSessions,
  fileStatBigInt,
  resolveClaudePaths,
} = require('./transcript');

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHED_SESSIONS = 64;
const READ_CHUNK_BYTES = 256 * 1024;

function consumeCompleteLine(entry, fragment) {
  if (entry.pendingApplied) return;
  const line = entry.pending.length ? Buffer.concat([...entry.pending, fragment]) : fragment;
  entry.accumulator.consumeLine(line.toString('utf8'));
}

function emptyStats(quota = null, overrides = {}) {
  const model = overrides.model || '';
  return {
    model,
    modelLabel: model ? (modelDisplayName(model) || model) : '',
    effort: overrides.effort || '',
    steps: 0,
    measuredCalls: 0,
    promptTokens: 0,
    cachedTokens: 0,
    writtenTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    lastPromptTokens: null,
    turnOutputTokens: null,
    turnSteps: null,
    turnPromptTokens: null,
    turnCachedTokens: null,
    turnHitRate: null,
    hitRate: null,
    tokensPerSecond: null,
    firstTokenSeconds: null,
    streamingSeconds: null,
    turns: 0,
    tools: 0,
    costUsd: null,
    cacheSavingsUsd: null,
    quota,
  };
}

function checkRootAccess(targetPath) {
  let exists = false;
  let readable = false;
  try {
    fs.statSync(targetPath);
    exists = true;
    fs.accessSync(targetPath, fs.constants.R_OK);
    readable = true;
  } catch {
    // Missing or unreadable path is reported cleanly in health checks.
  }
  return { path: targetPath, exists, readable };
}

class SessionStore {
  constructor(options = {}) {
    const opts = typeof options === 'string' ? { claudeConfigDir: options } : (options || {});
    this.paths = resolveClaudePaths(opts);
    this.now = typeof opts.now === 'function' ? opts.now : Date.now;
    this.isPidAlive = opts.isPidAlive;
    this.fileCache = new Map();
    this.headerCache = new Map();
    this.quotaCache = null;
    this.current = null;
    this._runtimePricingLoaded = false;

    if (this.paths.claudeJsonFile) {
      loadRuntimePricing(this.paths.claudeJsonFile);
      this._runtimePricingLoaded = true;
    }
  }

  readQuota() {
    const stat = fileStatBigInt(this.paths.quotaFile);
    if (!stat) {
      this.quotaCache = null;
      return null;
    }
    if (this.quotaCache && this.quotaCache.fileRevision === stat.fileRevision) {
      return this.quotaCache.quota;
    }
    const quota = readPlanQuota({ quotaFile: this.paths.quotaFile });
    this.quotaCache = { fileRevision: stat.fileRevision, quota };
    return quota;
  }

  _readFileIncremental(session) {
    const now = this.now();
    for (const [key, value] of this.fileCache) {
      if (now - value.accessedAt >= CACHE_TTL_MS) this.fileCache.delete(key);
    }

    let fd;
    try {
      fd = fs.openSync(session.file, 'r');
      const stat = fs.fstatSync(fd, { bigint: true });
      if (!stat.isFile()) return null;
      const statSize = Number(stat.size);
      const currentPricingRev = pricingRevision();

      let entry = this.fileCache.get(session.file);
      const sameIdentity = Boolean(entry && entry.ino === stat.ino && entry.birthtimeNs === stat.birthtimeNs);

      // Unchanged file: return cached summary without re-reading
      if (sameIdentity && statSize === entry.size && stat.mtimeNs === entry.mtimeNs) {
        if (entry.pricingRevision !== currentPricingRev) {
          entry.summary = entry.accumulator.summarize();
          entry.pricingRevision = currentPricingRev;
        }
        entry.accessedAt = now;
        this.fileCache.delete(session.file);
        this.fileCache.set(session.file, entry);
        return entry.summary;
      }

      // Reset accumulator if replaced, truncated, or rewritten in place
      if (!sameIdentity || statSize < entry.offset
          || (statSize === entry.offset && stat.mtimeNs !== entry.mtimeNs)) {
        entry = {
          ino: stat.ino,
          birthtimeNs: stat.birthtimeNs,
          mtimeNs: stat.mtimeNs,
          size: 0,
          offset: 0,
          pending: [],
          pendingApplied: false,
          accumulator: createTranscriptAccumulator({
            isSubagent: session.isSubagent,
            isAudit: session.isAudit,
          }),
          summary: null,
          pricingRevision: -1,
          accessedAt: now,
        };
      }

      // Read newly appended bytes incrementally
      while (entry.offset < statSize) {
        const toRead = Math.min(READ_CHUNK_BYTES, statSize - entry.offset);
        const buf = Buffer.allocUnsafe(toRead);
        const bytesRead = fs.readSync(fd, buf, 0, toRead, entry.offset);
        if (bytesRead <= 0) break;
        entry.offset += bytesRead;

        let start = 0;
        let newline;
        while ((newline = buf.indexOf(10, start)) >= 0 && newline < bytesRead) {
          consumeCompleteLine(entry, buf.subarray(start, newline));
          entry.pending = [];
          entry.pendingApplied = false;
          start = newline + 1;
        }
        if (start < bytesRead) {
          entry.pending.push(Buffer.from(buf.subarray(start, bytesRead)));
        }
      }

      // Safely handle a complete final JSON line that does not yet have a trailing newline
      if (entry.pending.length && !entry.pendingApplied) {
        const tail = Buffer.concat(entry.pending).toString('utf8');
        if (tail.trim()) {
          try {
            JSON.parse(tail);
            entry.accumulator.consumeLine(tail);
            entry.pending = [];
            entry.pendingApplied = true;
          } catch {
            // Writer may still be appending the final JSONL line; wait for next read.
          }
        }
      }

      entry.mtimeNs = stat.mtimeNs;
      entry.size = statSize;
      entry.summary = entry.accumulator.summarize();
      entry.pricingRevision = currentPricingRev;
      entry.accessedAt = now;

      this.fileCache.delete(session.file);
      this.fileCache.set(session.file, entry);
      while (this.fileCache.size > MAX_CACHED_SESSIONS) {
        const oldest = this.fileCache.keys().next().value;
        this.fileCache.delete(oldest);
      }

      return entry.summary;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }

  _buildSnapshot(session, quota) {
    if (!session) {
      this.current = null;
      if (quota) {
        return {
          id: null,
          title: '',
          kind: 'quota',
          projectName: '',
          quotaOnly: true,
          stats: emptyStats(quota),
        };
      }
      return null;
    }

    this.current = session.id;
    if (!session.file || session.hasTranscript === false) {
      return {
        id: session.id,
        title: session.title || '',
        kind: session.kind || 'code',
        projectName: session.projectName || '',
        stats: emptyStats(quota, { model: session.model, effort: session.effortLevel }),
      };
    }

    const parsed = this._readFileIncremental(session);
    if (!parsed) {
      return {
        id: session.id,
        title: session.title || '',
        kind: session.kind || 'code',
        projectName: session.projectName || '',
        stats: emptyStats(quota, { model: session.model, effort: session.effortLevel }),
      };
    }

    const model = parsed.model || session.model || '';
    return {
      id: session.id,
      title: session.title || parsed.title || '',
      kind: session.kind || 'code',
      projectName: session.projectName || parsed.projectName || '',
      stats: {
        model,
        modelLabel: model ? (modelDisplayName(model) || model) : '',
        effort: session.effortLevel || parsed.effort || '',
        steps: parsed.steps,
        measuredCalls: parsed.measuredCalls,
        promptTokens: parsed.promptTokens,
        cachedTokens: parsed.cachedTokens,
        writtenTokens: parsed.writtenTokens,
        outputTokens: parsed.outputTokens,
        reasoningTokens: 0,
        lastPromptTokens: parsed.lastPromptTokens,
        turnOutputTokens: parsed.turnOutputTokens,
        turnSteps: parsed.turnSteps,
        turnPromptTokens: parsed.turnPromptTokens,
        turnCachedTokens: parsed.turnCachedTokens,
        turnHitRate: parsed.turnHitRate,
        hitRate: parsed.hitRate,
        tokensPerSecond: parsed.tokensPerSecond,
        firstTokenSeconds: null,
        streamingSeconds: parsed.streamingSeconds,
        turns: parsed.turns,
        tools: parsed.tools,
        costUsd: parsed.costUsd,
        cacheSavingsUsd: parsed.cacheSavingsUsd,
        quota,
      },
    };
  }

  read(windowTitle) {
    const quota = this.readQuota();
    const sessions = discoverSessions(this.paths, this.headerCache);
    const liveSessionIds = readLiveCliSessionIds(this.paths.sessionsDir, this.isPidAlive);
    const selected = selectActiveSession(windowTitle, sessions, { liveSessionIds });
    return this._buildSnapshot(selected?.session || null, quota);
  }

  readId(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const target = id.trim();
    const quota = this.readQuota();
    const sessions = discoverSessions(this.paths, this.headerCache);
    const found = sessions.find(s =>
      s.id === target || s.cliSessionId === target || s.desktopSessionId === target);
    return found ? this._buildSnapshot(found, quota) : null;
  }

  getHealth() {
    const roots = [
      checkRootAccess(this.paths.projectsDir),
      checkRootAccess(this.paths.coworkSessionsDir),
      checkRootAccess(this.paths.codeSessionsDir),
      checkRootAccess(this.paths.quotaFile),
    ];
    const sessions = discoverSessions(this.paths, this.headerCache);
    const transcripts = sessions.filter(s => s.hasTranscript !== false && s.file);
    const quota = this.readQuota();

    let latestMs = 0;
    for (const s of transcripts) {
      if (Number.isFinite(s.modified) && s.modified > latestMs) latestMs = s.modified;
    }
    if (quota && Number.isFinite(quota.timestampMs) && quota.timestampMs > latestMs) {
      latestMs = quota.timestampMs;
    }

    return {
      roots,
      sessionCount: transcripts.length,
      lastActivityAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
      hasQuota: quota !== null,
    };
  }

  release() {
    this.current = null;
  }

  close() {
    this.release();
    this.fileCache.clear();
    this.headerCache.clear();
    this.quotaCache = null;
  }
}

module.exports = {
  SessionStore,
  CACHE_TTL_MS,
  MAX_CACHED_SESSIONS,
};
