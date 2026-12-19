'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { costBreakdownForUsage, modelDisplayName } = require('./pricing');
const { readDesktopMetadata } = require('./window-selection');
const { defaultClaudeAppDataDir, defaultQuotaPath } = require('./quota');

const MIN_TIMED_MS = 50;
const MAX_FALLBACK_GEN_MS = 10 * 60 * 1000;
const MAX_TOOL_SPAN_MS = 30 * 60 * 1000;
const HEADER_PEEK_BYTES = 32 * 1024;
const TITLE_MAX_LEN = 100;

const hash16 = value => createHash('sha256').update(value).digest('hex').slice(0, 16);

function isIgnoredTranscriptFile(fileName) {
  if (typeof fileName !== 'string' || !fileName) return true;
  const lower = fileName.toLowerCase();
  if (!lower.endsWith('.jsonl')) return true;
  if (lower.endsWith('.filling.jsonl')) return true;
  if (/(?:^|\.)superseded-/i.test(lower)) return true;
  return false;
}

function localDayFromMs(tsMs) {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return 'unknown';
  const date = new Date(tsMs);
  if (!Number.isFinite(date.getTime())) return 'unknown';
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Handle epoch seconds vs epoch milliseconds
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function projectFromPath(folderPath) {
  if (typeof folderPath !== 'string') return { projectKey: 'unknown', projectName: '' };
  const cleaned = folderPath.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return { projectKey: 'unknown', projectName: '' };
  const normalized = cleaned.replace(/\//g, '\\').toLowerCase();
  const base = path.win32.basename(cleaned);
  return {
    projectKey: hash16(normalized),
    projectName: base || cleaned,
  };
}

function sanitizeTitle(text) {
  if (typeof text !== 'string') return '';
  const cleaned = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/gi, ' ')
    .replace(/<command-name>([^<]*)<\/command-name>/gi, '$1 ')
    .replace(/<[^>]+>/g, ' ')
    .split(/[\r\n]/, 1)[0]
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, TITLE_MAX_LEN);
}

function extractUserText(content) {
  if (typeof content === 'string') return sanitizeTitle(content);
  if (!Array.isArray(content)) return '';
  for (const block of content) {
    if (typeof block === 'string') {
      const text = sanitizeTitle(block);
      if (text) return text;
    } else if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      const text = sanitizeTitle(block.text);
      if (text) return text;
    }
  }
  return '';
}

function isToolResultUserMessage(raw) {
  if (raw.toolUseResult != null) return true;
  const content = raw.message?.content ?? raw.content;
  if (Array.isArray(content) && content.length > 0) {
    return content.every(block => block && typeof block === 'object' && block.type === 'tool_result');
  }
  return false;
}

function nonNegInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function unwrapRecord(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (typeof entry.type === 'string') return { raw: entry, outer: entry };
  if (entry.event && typeof entry.event === 'object' && typeof entry.event.type === 'string') {
    return { raw: entry.event, outer: entry };
  }
  if (entry.payload && typeof entry.payload === 'object' && typeof entry.payload.type === 'string') {
    return { raw: entry.payload, outer: entry };
  }
  return { raw: entry, outer: entry };
}

function createTranscriptAccumulator(options = {}) {
  const isSubagent = Boolean(options.isSubagent);
  const isAudit = Boolean(options.isAudit);

  const meta = {
    sessionId: null,
    cwd: null,
    gitBranch: null,
    entrypoint: null,
    version: null,
    effort: '',
    title: '',
    explicitTitle: '',
    firstTimestampMs: null,
    lastTimestampMs: null,
    firstTimestamp: null,
    lastTimestamp: null,
    isAudit,
    isSubagent,
  };

  let lineCount = 0;
  let invalidLines = 0;
  let turns = 0;
  let anonSeq = 0;
  let latestMeasuredKey = null;

  // Map<dedupKey, RequestRecord> preserving insertion order
  const requests = new Map();
  // Map<turnIndex, TurnRecord>
  const turnMap = new Map();

  function getTurn(turnIndex) {
    let t = turnMap.get(turnIndex);
    if (!t) {
      t = {
        index: turnIndex,
        startedAtMs: null,
        phaseStartedAtMs: null,
        turnDurationMs: null,
        lastToolUseTimestampMs: null,
        lastToolRequestKey: null,
        requestKeys: [],
      };
      turnMap.set(turnIndex, t);
    }
    return t;
  }

  function recordTimestamp(tsMs, rawTs) {
    if (tsMs === null) return;
    if (meta.firstTimestampMs === null || tsMs < meta.firstTimestampMs) {
      meta.firstTimestampMs = tsMs;
      meta.firstTimestamp = typeof rawTs === 'string' ? rawTs : new Date(tsMs).toISOString();
    }
    if (meta.lastTimestampMs === null || tsMs >= meta.lastTimestampMs) {
      meta.lastTimestampMs = tsMs;
      meta.lastTimestamp = typeof rawTs === 'string' ? rawTs : new Date(tsMs).toISOString();
    }
  }

  function consumeObject(entry) {
    const unwrapped = unwrapRecord(entry);
    if (!unwrapped) {
      invalidLines++;
      return;
    }
    const { raw, outer } = unwrapped;

    // Critical skip rules from #9 §1D
    if (raw.version === 'claude-export-import' || outer.version === 'claude-export-import') return;
    if (raw.userType === 'ant' || outer.userType === 'ant') return;
    const rawModel = raw.message?.model ?? raw.model;
    if (rawModel === '<synthetic>') return;
    if (!isSubagent && (raw.isSidechain === true || outer.isSidechain === true)) return;

    // Preserve session metadata
    const sid = raw.sessionId || raw.session_id || outer.sessionId || outer.session_id;
    if (!meta.sessionId && typeof sid === 'string' && sid.trim()) meta.sessionId = sid.trim();
    const cwd = raw.cwd || outer.cwd;
    if (typeof cwd === 'string' && cwd.trim()) meta.cwd = cwd.trim();
    const gitBranch = raw.gitBranch || outer.gitBranch;
    if (typeof gitBranch === 'string' && gitBranch.trim()) meta.gitBranch = gitBranch.trim();
    const entrypoint = raw.entrypoint || outer.entrypoint;
    if (typeof entrypoint === 'string' && entrypoint.trim()) meta.entrypoint = entrypoint.trim();
    const version = raw.version || outer.version;
    if (typeof version === 'string' && version.trim()) meta.version = version.trim();
    const effort = raw.effortLevel || raw.thinkingLevel || raw.message?.effort;
    if (typeof effort === 'string' && effort.trim()) meta.effort = effort.trim();

    const rawTs = raw.timestamp ?? outer.timestamp ?? outer._audit_timestamp;
    const tsMs = parseTimestampMs(rawTs);
    recordTimestamp(tsMs, rawTs);

    if (raw.type === 'summary' && typeof raw.summary === 'string') {
      const t = sanitizeTitle(raw.summary);
      if (t) meta.explicitTitle = t;
      return;
    }
    if (typeof raw.customTitle === 'string' && raw.customTitle.trim()) {
      meta.explicitTitle = sanitizeTitle(raw.customTitle);
    }

    if (raw.type === 'system') {
      if (raw.subtype === 'turn_duration') {
        const dur = Number(raw.durationMs ?? raw.duration_ms);
        if (Number.isFinite(dur) && dur > 0) {
          const turn = getTurn(turns);
          turn.turnDurationMs = (turn.turnDurationMs || 0) + dur;
        }
      }
      return;
    }

    if (raw.type === 'result') {
      // Cowork audit.jsonl SDK result: capture turn duration fallback only if no turn_duration was seen;
      // never double-count tokens already emitted by assistant lines.
      const dur = Number(raw.duration_ms ?? raw.durationMs);
      if (Number.isFinite(dur) && dur > 0) {
        const turn = getTurn(turns);
        if (turn.turnDurationMs === null) turn.turnDurationMs = dur;
      }
      return;
    }

    if (raw.type === 'user') {
      if (raw.isMeta === true) return;
      if (isToolResultUserMessage(raw)) {
        const turn = getTurn(turns);
        if (tsMs !== null && turn.lastToolUseTimestampMs !== null && tsMs > turn.lastToolUseTimestampMs) {
          const span = tsMs - turn.lastToolUseTimestampMs;
          if (span > 0 && span <= MAX_TOOL_SPAN_MS) {
            const prevReq = turn.lastToolRequestKey ? requests.get(turn.lastToolRequestKey) : null;
            if (prevReq) prevReq.toolMs += span;
          }
        }
        turn.lastToolUseTimestampMs = null;
        turn.lastToolRequestKey = null;
        if (tsMs !== null) {
          turn.phaseStartedAtMs = Math.max(turn.phaseStartedAtMs ?? tsMs, tsMs);
        }
        return;
      }
      // Human prompt starts a new turn
      turns++;
      const turn = getTurn(turns);
      turn.startedAtMs = tsMs;
      turn.phaseStartedAtMs = tsMs;
      if (!meta.title) {
        const extracted = extractUserText(raw.message?.content ?? raw.content);
        if (extracted) meta.title = extracted;
      }
      return;
    }

    if (raw.type === 'assistant') {
      const msg = raw.message && typeof raw.message === 'object' ? raw.message : null;
      if (!msg) return;
      const model = typeof msg.model === 'string' && msg.model.trim() ? msg.model.trim() : '';
      if (model === '<synthetic>') return;

      const dedupKey = (typeof msg.id === 'string' && msg.id.trim())
        || (typeof raw.uuid === 'string' && raw.uuid.trim())
        || `anon:${++anonSeq}`;

      const turn = getTurn(turns);
      let req = requests.get(dedupKey);
      if (!req) {
        req = {
          key: dedupKey,
          model: model || 'unknown',
          turnIndex: turns,
          firstTimestampMs: tsMs,
          lastTimestampMs: tsMs,
          day: localDayFromMs(tsMs),
          phaseStartMs: turn.phaseStartedAtMs,
          fallbackDurationMs: null,
          toolMs: 0,
          speed: 'standard',
          hasUsage: false,
          uncached: 0,
          cached: 0,
          writesRaw: 0,
          writes5m: 0,
          writes1h: 0,
          output: 0,
          toolUseKeys: new Set(),
          hasThinking: false,
        };
        requests.set(dedupKey, req);
        turn.requestKeys.push(dedupKey);
      } else {
        if (model && req.model === 'unknown') req.model = model;
        if (tsMs !== null) {
          if (req.firstTimestampMs === null || tsMs < req.firstTimestampMs) {
            req.firstTimestampMs = tsMs;
            req.day = localDayFromMs(tsMs);
          }
          if (req.lastTimestampMs === null || tsMs > req.lastTimestampMs) {
            req.lastTimestampMs = tsMs;
          }
        }
      }

      // Count tool_use blocks (deduped by tool_use.id or deterministic signature per message)
      let sawToolUse = false;
      if (Array.isArray(msg.content)) {
        for (let i = 0; i < msg.content.length; i++) {
          const block = msg.content[i];
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'thinking') req.hasThinking = true;
          if (block.type === 'tool_use') {
            sawToolUse = true;
            const tKey = typeof block.id === 'string' && block.id.trim()
              ? `id:${block.id.trim()}`
              : `anon:${i}:${block.name || ''}:${safeStableString(block.input)}`;
            req.toolUseKeys.add(tKey);
          }
        }
      }

      // High-water-mark streaming dedup for usage buckets
      const usage = msg.usage && typeof msg.usage === 'object' ? msg.usage : null;
      if (usage) {
        const hasAnyNumeric = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
          .some(k => typeof usage[k] === 'number' && Number.isFinite(usage[k]));
        if (hasAnyNumeric) {
          req.hasUsage = true;
          req.uncached = Math.max(req.uncached, nonNegInt(usage.input_tokens));
          req.output = Math.max(req.output, nonNegInt(usage.output_tokens));
          req.cached = Math.max(req.cached, nonNegInt(usage.cache_read_input_tokens));
          req.writesRaw = Math.max(req.writesRaw, nonNegInt(usage.cache_creation_input_tokens));
          if (usage.cache_creation && typeof usage.cache_creation === 'object') {
            req.writes5m = Math.max(req.writes5m, nonNegInt(usage.cache_creation.ephemeral_5m_input_tokens));
            req.writes1h = Math.max(req.writes1h, nonNegInt(usage.cache_creation.ephemeral_1h_input_tokens));
          }
          if (usage.speed === 'fast' || raw.speed === 'fast') req.speed = 'fast';
          latestMeasuredKey = dedupKey;
        }
      }

      // Update fallback timestamp delta (user/tool_result -> latest streaming timestamp of this assistant msg)
      if (req.phaseStartMs !== null && req.lastTimestampMs !== null && req.lastTimestampMs > req.phaseStartMs) {
        const span = req.lastTimestampMs - req.phaseStartMs;
        if (span >= MIN_TIMED_MS && span <= MAX_FALLBACK_GEN_MS) {
          req.fallbackDurationMs = span;
        }
      }
      if (tsMs !== null) {
        turn.phaseStartedAtMs = Math.max(turn.phaseStartedAtMs ?? tsMs, tsMs);
        if (sawToolUse) {
          turn.lastToolUseTimestampMs = tsMs;
          turn.lastToolRequestKey = dedupKey;
        }
      }
    }
  }

  function consumeLine(line) {
    if (typeof line !== 'string') return;
    const trimmed = line.trim();
    if (!trimmed) return;
    lineCount++;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      invalidLines++;
      return;
    }
    consumeObject(parsed);
  }

  function finalizeRequest(req) {
    const writes = Math.max(req.writesRaw, req.writes5m + req.writes1h);
    const writes1h = Math.min(writes, req.writes1h);
    const writes5m = Math.max(0, writes - writes1h);
    const input = req.uncached + req.cached + writes;
    const output = req.output;
    const cost = req.hasUsage
      ? costBreakdownForUsage(req.model, {
        inputTokens: input,
        cachedInputTokens: req.cached,
        cacheWriteInputTokens: writes,
        cacheWrite5mTokens: writes5m,
        cacheWrite1hTokens: writes1h,
        outputTokens: output,
        speed: req.speed,
      })
      : null;

    return {
      key: req.key,
      model: req.model,
      day: req.day,
      turnIndex: req.turnIndex,
      hasUsage: req.hasUsage,
      uncached: req.uncached,
      cached: req.cached,
      writes,
      writes5m,
      writes1h,
      input,
      output,
      tokens: input + output,
      tools: req.toolUseKeys.size,
      toolMs: req.toolMs,
      speed: req.speed,
      fallbackDurationMs: req.fallbackDurationMs,
      cost,
    };
  }

  function summarize() {
    let steps = 0;
    let measuredCalls = 0;
    let promptTokens = 0;
    let cachedTokens = 0;
    let writtenTokens = 0;
    let outputTokens = 0;
    let tools = 0;
    let model = '';
    let lastPromptTokens = null;

    let costKnownUsd = 0;
    let cacheSavingsUsd = 0;
    let anyMeasuredWithCost = false;
    let allPriced = true;

    const finalized = [];
    const finalizedByKey = new Map();
    for (const req of requests.values()) {
      const f = finalizeRequest(req);
      finalized.push(f);
      finalizedByKey.set(f.key, f);
      steps++;
      tools += f.tools;
      if (f.model && f.model !== 'unknown') model = f.model;
      if (!f.hasUsage) continue;
      measuredCalls++;
      promptTokens += f.input;
      cachedTokens += f.cached;
      writtenTokens += f.writes;
      outputTokens += f.output;
      lastPromptTokens = f.input;
      if (f.cost) {
        costKnownUsd += f.cost.total;
        cacheSavingsUsd += f.cost.cacheSavings;
        anyMeasuredWithCost = true;
      } else {
        allPriced = false;
      }
    }

    // Current turn stats
    let turnSteps = turns > 0 ? 0 : null;
    let turnPromptTokens = null;
    let turnCachedTokens = null;
    let turnOutputTokens = null;
    if (turns > 0) {
      const currentTurnRecord = turnMap.get(turns);
      if (currentTurnRecord) {
        for (const key of currentTurnRecord.requestKeys) {
          const f = finalizedByKey.get(key);
          if (!f) continue;
          turnSteps++;
          if (!f.hasUsage) continue;
          turnPromptTokens = (turnPromptTokens ?? 0) + f.input;
          turnCachedTokens = (turnCachedTokens ?? 0) + f.cached;
          turnOutputTokens = (turnOutputTokens ?? 0) + f.output;
        }
      }
    }

    // Group rows by local day + model, and compute generation speed (prefer turn_duration, fallback to timestamp delta)
    const groups = new Map();
    function getGroup(day, modelId) {
      const m = modelId || 'unknown';
      const key = `${day}/${m}`;
      let row = groups.get(key);
      if (!row) {
        row = {
          day,
          model: m,
          label: m === 'unknown' ? 'unknown' : (modelDisplayName(m) || m),
          requests: 0,
          input: 0,
          cached: 0,
          writes: 0,
          output: 0,
          reasoning: 0,
          tokens: 0,
          generated: 0,
          generationMs: 0,
          timedRequests: 0,
          firstTokenMs: 0,
          firstTokenCount: 0,
          toolMs: 0,
          usd: 0,
          savings: 0,
          costComplete: true,
          partial: false,
        };
        groups.set(key, row);
      }
      return row;
    }

    for (const f of finalized) {
      if (!f.hasUsage) continue;
      const row = getGroup(f.day, f.model);
      row.requests++;
      row.input += f.input;
      row.cached += f.cached;
      row.writes += f.writes;
      row.output += f.output;
      row.tokens += f.tokens;
      row.toolMs += f.toolMs;
      if (f.cost) {
        row.usd += f.cost.total;
        row.savings += f.cost.cacheSavings;
      } else {
        row.costComplete = false;
      }
    }

    let latestStreamingSeconds = null;
    let latestTokensPerSecond = null;

    const orderedTurnIndices = [...turnMap.keys()].sort((a, b) => a - b);
    for (const turnIdx of orderedTurnIndices) {
      const turnRecord = turnMap.get(turnIdx);
      const turnMeasured = turnRecord.requestKeys
        .map(k => finalizedByKey.get(k))
        .filter(f => f && f.hasUsage);
      if (turnMeasured.length === 0) continue;

      if (turnRecord.turnDurationMs !== null && turnRecord.turnDurationMs >= MIN_TIMED_MS) {
        const turnOut = turnMeasured.reduce((sum, f) => sum + f.output, 0);
        if (turnOut > 0) {
          const buckets = new Map();
          for (const f of turnMeasured) {
            if (f.output <= 0) continue;
            const bk = `${f.day}/${f.model}`;
            const cur = buckets.get(bk) || { day: f.day, model: f.model, output: 0 };
            cur.output += f.output;
            buckets.set(bk, cur);
          }
          for (const b of buckets.values()) {
            const share = b.output / turnOut;
            const row = getGroup(b.day, b.model);
            row.generated += b.output;
            row.generationMs += turnRecord.turnDurationMs * share;
            row.timedRequests++;
          }
          latestStreamingSeconds = turnRecord.turnDurationMs / 1000;
          latestTokensPerSecond = turnOut / latestStreamingSeconds;
        }
      } else {
        for (const f of turnMeasured) {
          if (f.output > 0 && f.fallbackDurationMs !== null && f.fallbackDurationMs >= MIN_TIMED_MS) {
            const row = getGroup(f.day, f.model);
            row.generated += f.output;
            row.generationMs += f.fallbackDurationMs;
            row.timedRequests++;
            latestStreamingSeconds = f.fallbackDurationMs / 1000;
            latestTokensPerSecond = f.output / latestStreamingSeconds;
          }
        }
      }
    }

    const incomplete = invalidLines > 0 || (steps > measuredCalls);
    const rows = [...groups.values()]
      .sort((a, b) => {
        if (a.day === b.day) return a.model.localeCompare(b.model);
        if (a.day === 'unknown') return 1;
        if (b.day === 'unknown') return -1;
        return a.day.localeCompare(b.day);
      })
      .map(row => ({
        ...row,
        partial: incomplete || !row.costComplete,
      }));

    const project = projectFromPath(meta.cwd);
    const hitRate = promptTokens > 0 ? cachedTokens / promptTokens : null;
    const turnHitRate = turnPromptTokens > 0 ? turnCachedTokens / turnPromptTokens : null;
    const costUsd = measuredCalls > 0 && anyMeasuredWithCost && allPriced ? costKnownUsd : null;

    return {
      sessionId: meta.sessionId,
      title: meta.explicitTitle || meta.title || '',
      cwd: meta.cwd,
      gitBranch: meta.gitBranch,
      entrypoint: meta.entrypoint,
      version: meta.version,
      firstTimestamp: meta.firstTimestamp,
      lastTimestamp: meta.lastTimestamp,
      firstTimestampMs: meta.firstTimestampMs,
      lastTimestampMs: meta.lastTimestampMs,
      projectKey: project.projectKey,
      projectName: project.projectName,
      model,
      modelLabel: model ? (modelDisplayName(model) || model) : '',
      effort: meta.effort,
      steps,
      measuredCalls,
      promptTokens,
      cachedTokens,
      writtenTokens,
      outputTokens,
      reasoningTokens: 0,
      lastPromptTokens,
      turnOutputTokens,
      turnSteps,
      turnPromptTokens,
      turnCachedTokens,
      turnHitRate,
      hitRate,
      tokensPerSecond: latestTokensPerSecond,
      firstTokenSeconds: null,
      streamingSeconds: latestStreamingSeconds,
      turns,
      tools,
      costUsd,
      knownCostUsd: anyMeasuredWithCost ? costKnownUsd : 0,
      cacheSavingsUsd: anyMeasuredWithCost ? cacheSavingsUsd : null,
      incomplete,
      invalidLines,
      lineCount,
      latestMeasuredKey,
      rows,
    };
  }

  return { consumeLine, consumeObject, summarize };
}

function safeStableString(value) {
  if (value === undefined) return '';
  try { return JSON.stringify(value).slice(0, 128); } catch { return ''; }
}

function parseTranscriptText(text, options = {}) {
  const acc = createTranscriptAccumulator(options);
  if (typeof text === 'string' && text.length > 0) {
    const lines = text.split(/\r?\n/);
    for (const line of lines) acc.consumeLine(line);
  }
  return acc.summarize();
}

function parseTranscriptFile(filePath, options = {}) {
  const text = fs.readFileSync(filePath, 'utf8');
  return parseTranscriptText(text, options);
}

function peekTranscriptHeader(filePath) {
  const header = {
    sessionId: null,
    cwd: null,
    gitBranch: null,
    entrypoint: null,
    title: '',
    explicitTitle: '',
    firstTimestampMs: null,
  };
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(HEADER_PEEK_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, HEADER_PEEK_BYTES, 0);
    if (bytesRead <= 0) return header;
    const text = buf.toString('utf8', 0, bytesRead);
    const lines = text.split(/\r?\n/);
    // Drop the last fragment if we hit the read limit and it didn't end with newline
    if (bytesRead === HEADER_PEEK_BYTES && !text.endsWith('\n')) lines.pop();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed;
      try { parsed = JSON.parse(trimmed); } catch { continue; }
      const unwrapped = unwrapRecord(parsed);
      if (!unwrapped) continue;
      const { raw, outer } = unwrapped;
      if (raw.version === 'claude-export-import' || raw.userType === 'ant') continue;
      if (!header.sessionId) {
        const sid = raw.sessionId || raw.session_id || outer.sessionId || outer.session_id;
        if (typeof sid === 'string' && sid.trim()) header.sessionId = sid.trim();
      }
      if (!header.cwd && typeof (raw.cwd || outer.cwd) === 'string' && (raw.cwd || outer.cwd).trim()) {
        header.cwd = (raw.cwd || outer.cwd).trim();
      }
      if (!header.gitBranch && typeof (raw.gitBranch || outer.gitBranch) === 'string') {
        header.gitBranch = (raw.gitBranch || outer.gitBranch).trim();
      }
      if (!header.entrypoint && typeof (raw.entrypoint || outer.entrypoint) === 'string') {
        header.entrypoint = (raw.entrypoint || outer.entrypoint).trim();
      }
      if (header.firstTimestampMs === null) {
        header.firstTimestampMs = parseTimestampMs(raw.timestamp ?? outer.timestamp ?? outer._audit_timestamp);
      }
      if (raw.type === 'summary' && typeof raw.summary === 'string') {
        const t = sanitizeTitle(raw.summary);
        if (t) header.explicitTitle = t;
      } else if (typeof raw.customTitle === 'string' && raw.customTitle.trim()) {
        header.explicitTitle = sanitizeTitle(raw.customTitle);
      } else if (!header.title && raw.type === 'user' && raw.isMeta !== true && !isToolResultUserMessage(raw)) {
        const t = extractUserText(raw.message?.content ?? raw.content);
        if (t) header.title = t;
      }
      if (header.sessionId && header.cwd && (header.explicitTitle || header.title)) break;
    }
  } catch {
    return header;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  header.title = header.explicitTitle || header.title || '';
  return header;
}

function fileStatBigInt(filePath) {
  try {
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false, bigint: true });
    if (!stat || !stat.isFile()) return null;
    return {
      ino: stat.ino,
      birthtimeNs: stat.birthtimeNs,
      mtimeNs: stat.mtimeNs,
      size: Number(stat.size),
      modified: Number(stat.mtimeMs),
      fileRevision: `${stat.ino}-${stat.birthtimeNs}-${stat.mtimeNs}-${stat.size}`,
    };
  } catch {
    return null;
  }
}

function resolveClaudePaths(options = {}) {
  const opts = typeof options === 'string' ? { claudeConfigDir: options } : (options || {});
  const claudeConfigDir = opts.claudeConfigDir
    || process.env.CLAUDE_CONFIG_DIR
    || path.join(os.homedir(), '.claude');
  const claudeAppDataDir = opts.claudeAppDataDir || defaultClaudeAppDataDir();
  return {
    claudeConfigDir,
    claudeAppDataDir,
    projectsDir: opts.projectsDir || path.join(claudeConfigDir, 'projects'),
    sessionsDir: opts.sessionsDir || path.join(claudeConfigDir, 'sessions'),
    codeSessionsDir: opts.codeSessionsDir || path.join(claudeAppDataDir, 'claude-code-sessions'),
    coworkSessionsDir: opts.coworkSessionsDir || path.join(claudeAppDataDir, 'local-agent-mode-sessions'),
    quotaFile: opts.quotaFile || defaultQuotaPath(claudeAppDataDir),
    claudeJsonFile: opts.claudeJsonFile === undefined
      ? path.join(os.homedir(), '.claude.json')
      : opts.claudeJsonFile,
  };
}

function scanSubagentsUnder(sessionDir, parentId, baseProps, out) {
  const subagentsDir = path.join(sessionDir, 'subagents');
  let entries;
  try {
    entries = fs.readdirSync(subagentsDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(subagentsDir, entry.name);
    if (entry.isFile() && /^agent-.+\.jsonl$/i.test(entry.name) && !isIgnoredTranscriptFile(entry.name)) {
      const stat = fileStatBigInt(fullPath);
      if (!stat) continue;
      const stem = entry.name.slice(0, -6);
      out.push({
        ...baseProps,
        id: `${parentId}/${stem}`,
        parentThreadId: parentId,
        kind: 'agent',
        isSubagent: true,
        isAudit: false,
        file: fullPath,
        hasTranscript: true,
        ...stat,
      });
    } else if (entry.isDirectory() && entry.name.toLowerCase() === 'workflows') {
      let workflows;
      try {
        workflows = fs.readdirSync(fullPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const wf of workflows) {
        if (!wf.isDirectory()) continue;
        const wfDir = path.join(fullPath, wf.name);
        let wfFiles;
        try {
          wfFiles = fs.readdirSync(wfDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const wfFile of wfFiles) {
          if (!wfFile.isFile() || !/^agent-.+\.jsonl$/i.test(wfFile.name) || isIgnoredTranscriptFile(wfFile.name)) {
            continue;
          }
          const agentPath = path.join(wfDir, wfFile.name);
          const stat = fileStatBigInt(agentPath);
          if (!stat) continue;
          const stem = wfFile.name.slice(0, -6);
          out.push({
            ...baseProps,
            id: `${parentId}/workflows/${wf.name}/${stem}`,
            parentThreadId: parentId,
            kind: 'agent',
            isSubagent: true,
            isAudit: false,
            file: agentPath,
            hasTranscript: true,
            ...stat,
          });
        }
      }
    }
  }
}

function scanProjectsDir(projectsDir) {
  const found = [];
  if (!projectsDir) return found;
  let projectFolders;
  try {
    projectFolders = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const folder of projectFolders) {
    if (!folder.isDirectory()) continue;
    const folderPath = path.join(projectsDir, folder.name);
    let entries;
    try {
      entries = fs.readdirSync(folderPath, { withFileTypes: true });
    } catch {
      continue;
    }

    const sessionDirsSeen = new Set();
    for (const entry of entries) {
      const fullPath = path.join(folderPath, entry.name);
      if (entry.isFile() && !isIgnoredTranscriptFile(entry.name)) {
        const stat = fileStatBigInt(fullPath);
        if (!stat) continue;
        const sessionId = entry.name.slice(0, -6);
        found.push({
          id: sessionId,
          cliSessionId: sessionId,
          desktopSessionId: null,
          parentThreadId: null,
          kind: 'code',
          isSubagent: false,
          isAudit: false,
          encodedCwd: folder.name,
          file: fullPath,
          hasTranscript: true,
          ...stat,
        });
        const subDir = path.join(folderPath, sessionId);
        sessionDirsSeen.add(sessionId);
        scanSubagentsUnder(subDir, sessionId, {
          cliSessionId: null,
          desktopSessionId: null,
          encodedCwd: folder.name,
        }, found);
      }
    }

    // Also pick up subagents whose parent folder exists even if parent JSONL was pruned
    for (const entry of entries) {
      if (!entry.isDirectory() || sessionDirsSeen.has(entry.name)) continue;
      scanSubagentsUnder(path.join(folderPath, entry.name), entry.name, {
        cliSessionId: null,
        desktopSessionId: null,
        encodedCwd: folder.name,
      }, found);
    }
  }
  return found;
}

function scanCoworkSandboxes(coworkSessionsDir, coworkMetaList) {
  const found = [];
  const metaBySandboxDir = new Map();
  for (const meta of coworkMetaList) {
    const sandboxDir = path.join(meta.dirPath, meta.stem);
    metaBySandboxDir.set(sandboxDir.toLowerCase(), meta);
  }

  const sandboxDirs = new Map();
  // Collect sandboxes referenced by metadata
  for (const meta of coworkMetaList) {
    const sandboxDir = path.join(meta.dirPath, meta.stem);
    sandboxDirs.set(sandboxDir.toLowerCase(), { dir: sandboxDir, stem: meta.stem, meta });
  }
  // Also discover any local_* sandbox directories without a sibling .json metadata file
  if (coworkSessionsDir) {
    const stack = [{ dir: coworkSessionsDir, depth: 0 }];
    while (stack.length) {
      const { dir, depth } = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const fullPath = path.join(dir, entry.name);
        if (/^local_/i.test(entry.name)) {
          const key = fullPath.toLowerCase();
          if (!sandboxDirs.has(key)) {
            sandboxDirs.set(key, { dir: fullPath, stem: entry.name, meta: metaBySandboxDir.get(key) || null });
          }
        } else if (depth < 3 && entry.name !== '.claude') {
          stack.push({ dir: fullPath, depth: depth + 1 });
        }
      }
    }
  }

  for (const { dir: sandboxDir, stem, meta } of sandboxDirs.values()) {
    const coworkId = meta?.sessionId || stem;
    const baseCwd = meta?.userSelectedFolders?.[0] || meta?.cwd || meta?.originCwd || '';
    const coworkMetaProps = {
      desktopSessionId: coworkId,
      title: meta?.title || '',
      cwd: baseCwd,
      isRunning: Boolean(meta?.isRunning),
      model: meta?.model || '',
      effortLevel: meta?.effortLevel || '',
      lastActivityAt: meta?.lastActivityAt ?? null,
    };

    const innerProjectsDir = path.join(sandboxDir, '.claude', 'projects');
    const primaryTranscripts = scanProjectsDir(innerProjectsDir);

    if (primaryTranscripts.length > 0) {
      // Primary .claude/projects transcripts exist -> NEVER also read audit.jsonl!
      const topLevel = primaryTranscripts.filter(item => !item.isSubagent);
      const subagents = primaryTranscripts.filter(item => item.isSubagent);

      // Determine which top-level transcript maps directly to coworkId
      let primaryItem = null;
      if (meta?.cliSessionId) {
        primaryItem = topLevel.find(item => item.cliSessionId === meta.cliSessionId) || null;
      }
      if (!primaryItem && topLevel.length > 0) {
        primaryItem = topLevel.slice().sort((a, b) => b.modified - a.modified)[0];
      }

      const idMap = new Map();
      for (const item of topLevel) {
        const assignedId = item === primaryItem ? coworkId : `${coworkId}/${item.id}`;
        idMap.set(item.id, assignedId);
        found.push({
          ...item,
          ...coworkMetaProps,
          id: assignedId,
          cliSessionId: item.cliSessionId,
          parentThreadId: item === primaryItem ? (meta?.parentSessionId || null) : coworkId,
          kind: 'cowork',
          isSubagent: false,
          isAudit: false,
        });
      }
      for (const sub of subagents) {
        const mappedParent = idMap.get(sub.parentThreadId) || coworkId;
        const suffix = sub.id.startsWith(`${sub.parentThreadId}/`)
          ? sub.id.slice(sub.parentThreadId.length + 1)
          : sub.id;
        found.push({
          ...sub,
          cwd: baseCwd,
          id: `${mappedParent}/${suffix}`,
          parentThreadId: mappedParent,
          kind: 'agent',
          isSubagent: true,
          isAudit: false,
        });
      }
      continue;
    }

    // Fallback: ONLY read audit.jsonl when .claude/projects has 0 transcripts
    const auditFile = path.join(sandboxDir, 'audit.jsonl');
    const auditStat = fileStatBigInt(auditFile);
    if (auditStat) {
      found.push({
        ...coworkMetaProps,
        id: coworkId,
        cliSessionId: meta?.cliSessionId || null,
        parentThreadId: meta?.parentSessionId || null,
        kind: 'cowork',
        isSubagent: false,
        isAudit: true,
        file: auditFile,
        hasTranscript: true,
        ...auditStat,
      });
    } else if (meta) {
      // Metadata-only Cowork session (e.g. brand new running session before first write)
      found.push({
        ...coworkMetaProps,
        id: coworkId,
        cliSessionId: meta.cliSessionId || null,
        parentThreadId: meta.parentSessionId || null,
        kind: 'cowork',
        isSubagent: false,
        isAudit: false,
        file: null,
        hasTranscript: false,
        modified: meta.lastActivityAt || meta.createdAt || 0,
        size: 0,
        fileRevision: `meta-${coworkId}-${meta.lastActivityAt || 0}`,
      });
    }
  }

  return found;
}

function discoverSessions(options = {}, headerCache = new Map()) {
  const paths = resolveClaudePaths(options);
  const { codeSessions, coworkSessions } = readDesktopMetadata(paths.codeSessionsDir, paths.coworkSessionsDir);

  const codeMetaByCli = new Map();
  const codeMetaById = new Map();
  for (const meta of codeSessions) {
    if (meta.cliSessionId) codeMetaByCli.set(meta.cliSessionId, meta);
    if (meta.sessionId) codeMetaById.set(meta.sessionId, meta);
  }

  const rawItems = [
    ...scanProjectsDir(paths.projectsDir),
    ...scanCoworkSandboxes(paths.coworkSessionsDir, coworkSessions),
  ];

  // Track which Desktop Code metadata records matched a transcript
  const matchedCodeMeta = new Set();
  const enrichedById = new Map();

  for (const item of rawItems) {
    if (item.kind === 'code' && !item.isSubagent) {
      const meta = codeMetaByCli.get(item.cliSessionId) || codeMetaById.get(item.id) || null;
      if (meta) {
        matchedCodeMeta.add(meta);
        item.desktopSessionId = meta.sessionId;
        item.title = meta.title || item.title || '';
        item.cwd = meta.cwd || meta.originCwd || item.cwd || '';
        item.isRunning = Boolean(meta.isRunning);
        item.model = meta.model || item.model || '';
        item.effortLevel = meta.effortLevel || item.effortLevel || '';
        item.lastActivityAt = meta.lastActivityAt ?? item.lastActivityAt ?? null;
      }
    }

    // Peek JSONL header (cached by fileRevision) when cwd or title is missing
    if (item.file && (!item.cwd || !item.title)) {
      let header = headerCache.get(item.file);
      if (!header || header.fileRevision !== item.fileRevision) {
        const peeked = peekTranscriptHeader(item.file);
        header = { ...peeked, fileRevision: item.fileRevision };
        headerCache.set(item.file, header);
      }
      if (!item.cwd && header.cwd) item.cwd = header.cwd;
      if (!item.title && header.title) item.title = header.title;
      if (!item.cliSessionId && header.sessionId) item.cliSessionId = header.sessionId;
    }

    enrichedById.set(item.id, item);
  }

  // Inherit parent cwd for subagents that didn't emit a cwd in their header
  for (const item of rawItems) {
    if (item.isSubagent && !item.cwd && item.parentThreadId) {
      const parent = enrichedById.get(item.parentThreadId);
      if (parent?.cwd) item.cwd = parent.cwd;
    }
  }

  // Include unmatched Desktop Code metadata entries (e.g. newly opened tab without transcript yet)
  for (const meta of codeSessions) {
    if (matchedCodeMeta.has(meta)) continue;
    const id = meta.cliSessionId || meta.sessionId;
    if (enrichedById.has(id)) continue;
    rawItems.push({
      id,
      cliSessionId: meta.cliSessionId || null,
      desktopSessionId: meta.sessionId,
      parentThreadId: null,
      kind: 'code',
      isSubagent: false,
      isAudit: false,
      title: meta.title || '',
      cwd: meta.cwd || meta.originCwd || '',
      isRunning: Boolean(meta.isRunning),
      model: meta.model || '',
      effortLevel: meta.effortLevel || '',
      lastActivityAt: meta.lastActivityAt ?? null,
      modified: meta.lastActivityAt || meta.createdAt || 0,
      size: 0,
      file: null,
      hasTranscript: false,
      fileRevision: `meta-${id}-${meta.lastActivityAt || 0}`,
    });
  }

  // Compute projectKey & projectName cleanly for all items
  const sessions = rawItems.map(item => {
    const project = projectFromPath(item.cwd);
    const title = sanitizeTitle(item.title || '');
    return {
      ...item,
      title,
      projectKey: project.projectKey,
      projectName: project.projectName,
    };
  });

  // Prune stale header cache entries
  if (headerCache.size > 512) {
    const activeFiles = new Set(sessions.map(s => s.file).filter(Boolean));
    for (const key of headerCache.keys()) {
      if (!activeFiles.has(key)) headerCache.delete(key);
    }
  }

  sessions.sort((a, b) => (b.modified || 0) - (a.modified || 0));
  return sessions;
}

module.exports = {
  MIN_TIMED_MS,
  MAX_FALLBACK_GEN_MS,
  MAX_TOOL_SPAN_MS,
  isIgnoredTranscriptFile,
  localDayFromMs,
  parseTimestampMs,
  projectFromPath,
  sanitizeTitle,
  createTranscriptAccumulator,
  parseTranscriptText,
  parseTranscriptFile,
  peekTranscriptHeader,
  fileStatBigInt,
  resolveClaudePaths,
  discoverSessions,
};
