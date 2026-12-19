'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { modelDisplayName, sessionCost, LONG_CONTEXT_THRESHOLD } = require('./pricing');
const { GenerationTiming } = require('./generation-timing');
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const CHECKPOINT_VERSION = 5;

function createSessionAccumulator(transcriptPath, checkpoint = null) {
  const summary = emptySummary(transcriptPath);
  const models = Object.create(null);
  const state = {
    currentModel: null,
    currentEffort: null,
    currentTurnId: null,
    forkStart: null,
    contextSampled: false,
    compaction: null,
    firstRequest: null,
    accounting: { high: zeroUsage(), detailedHigh: zeroUsage(), turns: new Set(), detailedTurn: undefined, lastMirror: null },
    toolIds: new Set(),
    tools: new Map(),
    generation: new GenerationTiming(),
  };
  if (checkpoint) {
    const first = checkpoint.state?.firstRequest;
    const validUsage = value => Boolean(value) && !Object.keys(zeroUsage()).some(key => !Number.isFinite(value[key]) || value[key] < 0);
    if (checkpoint.version !== CHECKPOINT_VERSION || checkpoint.timeZone !== TIME_ZONE || !checkpoint.summary?.daily || !checkpoint.models || !checkpoint.state
        || typeof checkpoint.state.contextSampled !== 'boolean' || !Number.isSafeInteger(checkpoint.summary.compactionCount)
        || (first !== null && (!stringValue(first?.date) || !stringValue(first?.model)
          || !(checkpoint.summary.daily[first.date]?.[first.model]?.requests > 0) || !(checkpoint.models[first.model]?.requests > 0)))
        || !Array.isArray(checkpoint.state.turns) || !Array.isArray(checkpoint.state.toolIds)
        || !Array.isArray(checkpoint.state.tools) || !validUsage(checkpoint.state.high)
        || !validUsage(checkpoint.state.detailedHigh)) {
      throw new Error('Invalid session checkpoint.');
    }
    Object.assign(summary, checkpoint.summary, { transcriptPath });
    Object.assign(models, checkpoint.models);
    Object.assign(state, { currentModel: checkpoint.state.currentModel, currentEffort: checkpoint.state.currentEffort,
      currentTurnId: checkpoint.state.currentTurnId, forkStart: checkpoint.state.forkStart,
      contextSampled: checkpoint.state.contextSampled, compaction: checkpoint.state.compaction, firstRequest: checkpoint.state.firstRequest,
      accounting: { high: checkpoint.state.high, detailedHigh: checkpoint.state.detailedHigh, turns: new Set(checkpoint.state.turns),
        detailedTurn: checkpoint.state.detailedTurn, lastMirror: checkpoint.state.lastMirror },
      toolIds: new Set(checkpoint.state.toolIds), tools: new Map(checkpoint.state.tools) });
    if (checkpoint.state.generationBound && summary.currentTurn) {
      state.generation.turn = summary.currentTurn;
      state.generation.phaseStartedAt = checkpoint.state.phaseStartedAt;
    }
  }
  return {
    checkpoint() {
      return structuredClone({ version: CHECKPOINT_VERSION, timeZone: TIME_ZONE, summary, models, state: { currentModel: state.currentModel,
        forkStart: state.forkStart, contextSampled: state.contextSampled, compaction: state.compaction, firstRequest: state.firstRequest,
        currentEffort: state.currentEffort, currentTurnId: state.currentTurnId, high: state.accounting.high,
        detailedHigh: state.accounting.detailedHigh, detailedTurn: state.accounting.detailedTurn, lastMirror: state.accounting.lastMirror,
        turns: [...state.accounting.turns], toolIds: [...state.toolIds], tools: [...state.tools],
        generationBound: state.generation.turn === summary.currentTurn, phaseStartedAt: state.generation.phaseStartedAt } });
    },
    consumeLine(line) {
      if (!line) return;
      let record;
      try { record = JSON.parse(line); } catch { summary.parseFailures++; return; }
      if (!record || typeof record !== 'object') { summary.parseFailures++; return; }
      consumeRecord(record, summary, models, state);
    },
    snapshot() {
      if (!summary.sessionId && summary.turnCount === 0) return null;
      const cost = sessionCost(models);
      if (summary.accountingIncomplete && cost) {
        cost.complete = false;
        cost.usd = null;
      }
      const hasContext = state.contextSampled && summary.contextWindow > 0;
      return {
        ...summary,
        totalUsage: { ...summary.totalUsage, cacheHitPercent: cacheHitPercent(summary.totalUsage) },
        latestUsage: { ...summary.latestUsage, cacheHitPercent: cacheHitPercent(summary.latestUsage) },
        contextUsedPercent: hasContext ? roundPercent(summary.latestUsage.inputTokens * 100 / summary.contextWindow) : null,
        contextRemainingTokens: hasContext ? Math.max(0, summary.contextWindow - summary.latestUsage.inputTokens) : null,
        modelName: modelDisplayName(summary.model) || summary.model || 'unknown',
        models: structuredClone(models),
        daily: structuredClone(summary.daily),
        currentTurn: summary.currentTurn ? structuredClone(summary.currentTurn) : null,
        cost,
      };
    },
  };
}

function consumeRecord(record, summary, models, state) {
  const timestamp = parseTimestamp(record.timestamp);
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : {};

  if (state.forkStart) {
    // Some rollouts replay parent history. Prefer the explicit ordinal boundary
    // over timestamps, which can match on either side of a fork.
    const { ordinal, startedAt } = state.forkStart;
    if (Number.isSafeInteger(ordinal) && Number.isSafeInteger(record.ordinal)
        ? record.ordinal < ordinal : timestamp && startedAt != null && timestamp.getTime() < startedAt) return;
  }
  if (record.type === 'session_meta') {
    // Subagent logs share the parent session_id and have their own thread id.
    summary.sessionId = stringValue(payload.id) || stringValue(payload.session_id) || summary.sessionId;
    summary.parentThreadId = stringValue(payload.parent_thread_id) || stringValue(payload.source?.subagent?.thread_spawn?.parent_thread_id);
    summary.kind = summary.parentThreadId || payload.source?.subagent ? 'agent' : payload.forked_from_id ? 'fork' : 'chat';
    summary.forked = Boolean(payload.forked_from_id);
    if (summary.forked) state.forkStart = {
      ordinal: payload.forked_from_ordinal_exclusive ?? payload.history_base?.end_ordinal_exclusive,
      startedAt: (parseTimestamp(payload.timestamp) || timestamp)?.getTime(),
    };
    recordProject(summary, payload.cwd);
    return;
  }

  if (record.type === 'compacted' || (record.type === 'event_msg' && (payload.type === 'context_compacted'
      || (payload.type === 'item_completed' && ['ContextCompaction', 'context_compaction'].includes(payload.item?.type))))) {
    recordCompaction(summary, state, record, payload, timestamp);
    return;
  }

  if (record.type === 'token_usage_record') {
    if (!payload.thread_token_usage || !payload.usage) return;
    if (summary.sessionId && payload.thread_id && payload.thread_id !== summary.sessionId) return;
    const turnId = stringValue(payload.turn_id) || state.currentTurnId;
    if (recordUsage(summary, models, state, timestamp, turnId, stringValue(payload.model),
      payload.thread_token_usage, payload.usage, 'detailedHigh')) {
      state.accounting.detailedTurn = turnId;
    }
    return;
  }

  if (record.type === 'response_item' && /^(function|custom_tool)_call$/.test(payload.type || '')) {
    const id = stringValue(payload.call_id);
    if (id && !state.toolIds.has(id)) {
      state.toolIds.add(id);
      summary.toolCallCount++;
      const turn = ensureTurn(summary, state.currentTurnId, timestamp);
      turn.toolCalls++;
      state.tools.set(id, { startedAt: timestamp?.getTime(), turnId: turn.id, model: state.currentModel });
    }
    return;
  }
  if (record.type === 'response_item' && /^(function|custom_tool)_call_output$/.test(payload.type || '')) {
    const tool = state.tools.get(payload.call_id);
    if (tool) {
      if (Number.isFinite(tool.startedAt) && timestamp) {
        const elapsed = Math.max(0, timestamp.getTime() - tool.startedAt);
        summary.toolDurationMs += elapsed;
        if (tool.model && elapsed > 0) {
          for (const bucket of usageBuckets(summary, models, localDay(new Date(tool.startedAt)), tool.model)) {
            bucket.toolDurationMs += elapsed;
          }
        }
        if (summary.currentTurn?.id === tool.turnId) {
          summary.currentTurn.toolDurationMs += elapsed;
          state.generation.toolCompleted(summary.currentTurn, timestamp);
        }
      }
      state.tools.delete(payload.call_id);
    }
    return;
  }

  if (record.type === 'turn_context' || (record.type === 'event_msg' && payload.type === 'thread_settings_applied')) {
    const settings = record.type === 'turn_context' ? payload : payload.thread_settings;
    if (!settings || typeof settings !== 'object') return;
    if (record.type === 'turn_context' && !summary.projectKey) recordProject(summary, settings.cwd);
    state.currentTurnId = stringValue(settings.turn_id) || state.currentTurnId;
    state.currentModel = stringValue(settings.model)
      || stringValue(settings.collaboration_mode?.settings?.model)
      || state.currentModel;
    state.currentEffort = stringValue(settings.effort) || stringValue(settings.reasoning_effort)
      || stringValue(settings.collaboration_mode?.settings?.reasoning_effort)
      || (Object.hasOwn(settings, 'reasoning_effort') ? null : state.currentEffort);
    summary.model = state.currentModel || summary.model;
    summary.reasoningEffort = state.currentEffort;
    if (Object.hasOwn(settings, 'service_tier') || Object.hasOwn(settings, 'serviceTier')) {
      const tier = settings.service_tier ?? settings.serviceTier;
      summary.serviceTier = typeof tier === 'string' ? tier.toLowerCase() : 'default';
      summary.serviceTierUpdatedAt = timestamp?.toISOString() || null;
    }
    updateContextWindow(summary, settings.model_context_window);
    return;
  }

  if (record.type !== 'event_msg') return;

  if (payload.type === 'task_started') {
    state.currentTurnId = stringValue(payload.turn_id) || state.currentTurnId;
    updateContextWindow(summary, payload.model_context_window);
    const startedAt = Math.floor(timestamp?.getTime() / 1000) === payload.started_at
      ? timestamp : epochSecondsToDate(payload.started_at);
    const turn = ensureTurn(summary, state.currentTurnId, startedAt || timestamp);
    state.generation.start(turn, startedAt || timestamp);
    if (turn.startedAt == null && startedAt) turn.startedAt = startedAt.toISOString();
    state.accounting.turns.add(state.currentTurnId || `started:${record.timestamp}`);
    summary.turnCount = state.accounting.turns.size;
    return;
  }
  if (payload.type === 'task_complete' || payload.type === 'turn_aborted') {
    if (summary.currentTurn && (!payload.turn_id || payload.turn_id === summary.currentTurn.id)) {
      const turn = summary.currentTurn;
      turn.status = payload.type === 'turn_aborted' ? 'interrupted' : 'completed';
      turn.completedAt = (epochSecondsToDate(payload.completed_at) || timestamp)?.toISOString() || null;
      turn.durationMs = Number.isFinite(payload.duration_ms) ? Math.max(0, payload.duration_ms) : null;
      const first = payload.time_to_first_token_ms;
      turn.timeToFirstTokenMs = Number.isFinite(first) && first >= 0 && (turn.durationMs == null || first <= turn.durationMs) ? first : null;
      const request = state.firstRequest;
      if (turn.timeToFirstTokenMs != null && request && request.turnId === turn.id) {
        for (const bucket of usageBuckets(summary, models, request.date, request.model)) {
          bucket.firstToken.durationMs += first;
          bucket.firstToken.count++;
        }
        state.firstRequest = null;
      }
    }
    return;
  }

  if (payload.type !== 'token_count') return;

  const info = payload.info && typeof payload.info === 'object' ? payload.info : {};
  recordRateLimits(summary, payload.rate_limits, timestamp);
  updateContextWindow(summary, info.model_context_window);
  // Newer clients emit a second, sometimes lagging, cumulative counter after
  // tool completion. Only the detailed log counts requests in those turns.
  const mirroredTotal = info.total_token_usage?.total_tokens;
  if (state.accounting.detailedTurn === state.currentTurnId) {
    if (Number.isFinite(mirroredTotal)) state.accounting.lastMirror = mirroredTotal;
    if (info.total_token_usage) {
      const mirrored = normalizeUsage(info.total_token_usage);
      for (const key of Object.keys(state.accounting.high)) {
        if (mirrored[key] > state.accounting.high[key]) state.accounting.high[key] = mirrored[key];
      }
    }
    return;
  }
  // Quota refreshes can replay the previous turn's final mirror.
  if (Number.isFinite(mirroredTotal) && mirroredTotal === state.accounting.lastMirror) return;
  if (!info.total_token_usage) {
    if (info.last_token_usage) summary.accountingIncomplete = true;
    return; // Quota-only events must never reset usage or charge again.
  }
  recordUsage(summary, models, state, timestamp, state.currentTurnId, null,
    info.total_token_usage, info.last_token_usage);
}

function recordProject(summary, cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return;
  const directory = cwd.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
  const windows = /^[a-z]:[\\/]|^\/\/|\\/i.test(directory);
  const paths = windows ? path.win32 : path.posix;
  const normalized = paths.normalize(directory);
  const name = paths.basename(normalized);
  if (!name || name === '.' || name === '..') return;
  const key = normalized.replace(/[\\/]+$/, '');
  summary.projectName = name;
  summary.projectKey = createHash('sha256').update(windows ? key.toLowerCase() : key).digest('hex').slice(0, 16);
}

function recordCompaction(summary, state, record, payload, timestamp) {
  const thread = payload.thread_id || payload.latest_token_usage_record?.thread_id;
  if (summary.sessionId && thread && thread !== summary.sessionId) return;
  const marker = record.type === 'compacted' ? 'compacted' : payload.type;
  const id = stringValue(payload.item?.id) || stringValue(payload.window_id) || stringValue(payload.compaction_response_id);
  const turn = payload.turn_id || payload.latest_token_usage_record?.turn_id || state.currentTurnId;
  const time = timestamp?.getTime() ?? payload.completed_at_ms;
  const at = Number.isFinite(time) && Number.isFinite(new Date(time).getTime()) ? new Date(time).toISOString() : null;
  const previous = state.compaction;
  // A single operation can emit a rollout marker, a legacy notification and
  // an item completion, with a quota refresh in between. Each source can
  // contribute once until a new request, turn or distinct operation.
  if (previous && (!turn || !previous.turn || previous.turn === turn)) {
    const seen = previous.markers[marker];
    if (seen && (id ? id === seen.id : at && at === seen.at)) return;
    if (!seen && (!at || !previous.at || Math.abs(time - Date.parse(previous.at)) <= 5000)) {
      previous.markers[marker] = { id, at };
      previous.turn ||= turn;
      previous.at ||= at;
      summary.lastCompactedAt = previous.at;
      return;
    }
  }
  state.compaction = { turn, at, markers: { [marker]: { id, at } } };
  state.contextSampled = false;
  summary.compactionCount++;
  summary.lastCompactedAt = at;
}

function updateContextWindow(summary, raw) {
  if (raw == null) return;
  const window = numericValue(raw);
  summary.contextWindow = Number.isSafeInteger(window) && window > 0 ? window : null;
}

function recordUsage(summary, models, state, timestamp, turnId, model, rawTotal, rawLatest, watermarkKey = 'high') {
  const totalUsage = normalizeUsage(rawTotal);
  const latestUsage = normalizeUsage(rawLatest);
  const high = state.accounting[watermarkKey];
  const keys = Object.keys(zeroUsage());
  // A fork starts with the parent's accumulated counter. Only new requests
  // belong to this file and to its contribution to cross-session reports.
  if (summary.forked && !summary.requestCount && rawLatest) {
    for (const key of keys) high[key] = Math.max(0, totalUsage[key] - latestUsage[key]);
  }
  // Cumulative high-water marks reject duplicated and stale snapshots, even
  // across model switches. A rollback cannot be safely priced as a new request.
  if (keys.some(key => totalUsage[key] < high[key])) {
    summary.accountingIncomplete = true;
    return false;
  }
  const delta = Object.fromEntries(keys.map(key => [key, totalUsage[key] - high[key]]));
  if (!keys.some(key => delta[key] > 0)) return false;
  state.currentTurnId = turnId;
  state.currentModel = model || state.currentModel;
  state.accounting[watermarkKey] = totalUsage;
  const input = numericValue(rawLatest?.input_tokens);
  state.contextSampled = Number.isSafeInteger(input) && input >= 0;
  state.compaction = null;
  addUsage(summary.totalUsage, delta);
  summary.latestUsage = latestUsage;
  summary.model = state.currentModel || summary.model || 'unknown';
  summary.reasoningEffort = state.currentEffort || summary.reasoningEffort;
  state.accounting.turns.add(state.currentTurnId || String(summary.requestCount));
  summary.turnCount = state.accounting.turns.size;
  summary.requestCount++;
  const turn = ensureTurn(summary, state.currentTurnId, timestamp);
  turn.steps++;
  addUsage(turn.usage, delta);

  // Missing snapshots can span requests/models and pricing tiers. Keep token
  // totals but do not invent an API price for such gaps.
  const exactRequest = rawLatest && keys.every(key => delta[key] === latestUsage[key]);
  const before = { ...turn.generation };
  state.generation.recordUsage(turn, timestamp, exactRequest ? delta.outputTokens : 0);
  const date = localDay(timestamp);
  const attribution = exactRequest ? summary.model : 'unattributed';
  // Turn-level latency arrives at completion. Keep the first request's
  // attribution even if later steps switch models or cross midnight.
  if (turn.steps === 1) state.firstRequest = { turnId: turn.id, date, model: attribution };
  for (const bucket of usageBuckets(summary, models, date, attribution)) {
    addRequest(bucket, delta, exactRequest);
    if (turn.generation.requestCount > (before.requestCount || 0)) {
      bucket.generation.outputTokens += turn.generation.outputTokens - (before.outputTokens || 0);
      bucket.generation.durationMs += turn.generation.durationMs - (before.durationMs || 0);
      bucket.generation.requestCount++;
    }
  }
  return true;
}

function localDay(timestamp) {
  return timestamp ? [timestamp.getFullYear(), String(timestamp.getMonth() + 1).padStart(2, '0'),
    String(timestamp.getDate()).padStart(2, '0')].join('-') : 'unknown';
}

function usageBuckets(summary, models, date, model) {
  const daily = summary.daily[date] ||= Object.create(null);
  return [models, daily].map(group => {
    if (!Object.hasOwn(group, model)) {
      const bucket = { ...zeroUsage(), requests: 0, generation: { outputTokens: 0, durationMs: 0, requestCount: 0 },
        firstToken: { durationMs: 0, count: 0 }, toolDurationMs: 0 };
      Object.defineProperty(group, model, { value: bucket, enumerable: true });
    }
    return group[model];
  });
}

function addRequest(bucket, delta, exactRequest) {
  addUsage(bucket, delta);
  bucket.requests++;
  bucket.pricingUsage ||= { short: zeroUsage(), long: zeroUsage() };
  if (exactRequest) {
    const tier = delta.inputTokens > LONG_CONTEXT_THRESHOLD ? 'long' : 'short';
    addUsage(bucket.pricingUsage[tier], delta);
  } else {
    bucket.unpriced = true;
  }
}

function ensureTurn(summary, id, timestamp) {
  if (!summary.currentTurn || (id && summary.currentTurn.id !== id)) {
    summary.currentTurn = { id, status: 'active', startedAt: timestamp?.toISOString() || null,
      completedAt: null, durationMs: null, timeToFirstTokenMs: null, steps: 0,
      toolCalls: 0, toolDurationMs: 0, usage: zeroUsage() };
  }
  return summary.currentTurn;
}

function emptySummary(transcriptPath) {
  return {
    sessionId: null,
    parentThreadId: null,
    projectKey: null,
    projectName: null,
    transcriptPath,
    model: null,
    modelName: null,
    reasoningEffort: null,
    serviceTier: null,
    serviceTierUpdatedAt: null,
    planType: null,
    turnCount: 0,
    requestCount: 0,
    toolCallCount: 0,
    toolDurationMs: 0,
    currentTurn: null,
    accountingIncomplete: false,
    parseFailures: 0,
    compactionCount: 0,
    lastCompactedAt: null,
    contextWindow: null,
    latestUsage: zeroUsage(),
    totalUsage: zeroUsage(),
    rateLimits: { primary: null, secondary: null },
    rateLimitsRecordedAt: null,
    cost: null,
    models: Object.create(null),
    daily: Object.create(null),
  };
}

function normalizeUsage(raw) {
  const usage = raw && typeof raw === 'object' ? raw : {};
  return {
    inputTokens: toNum(usage.input_tokens),
    cachedInputTokens: toNum(usage.cached_input_tokens),
    cacheWriteInputTokens: toNum(usage.cache_write_input_tokens),
    outputTokens: toNum(usage.output_tokens),
    reasoningOutputTokens: toNum(usage.reasoning_output_tokens),
    totalTokens: toNum(usage.total_tokens),
  };
}

function recordRateLimits(summary, raw, timestamp) {
  if (!raw || typeof raw !== 'object' || (raw.limit_id != null && raw.limit_id !== 'codex')) return;
  if (timestamp && summary.rateLimitsRecordedAt && timestamp.getTime() < Date.parse(summary.rateLimitsRecordedAt)) return;
  const primary = normalizeLimit(raw.primary);
  const secondary = normalizeLimit(raw.secondary);
  if (!primary && !secondary) return;
  // A weekly-only plan can report its week in the primary slot. Keep the
  // reported windows together, without carrying over stale or feature limits.
  summary.rateLimits = { primary, secondary: secondary?.windowMinutes === primary?.windowMinutes ? null : secondary };
  summary.rateLimitsRecordedAt = timestamp?.toISOString() || null;
  summary.planType = stringValue(raw.plan_type) || summary.planType;
}

function normalizeLimit(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const minutes = numericValue(raw.window_minutes);
  const used = numericValue(raw.used_percent);
  if (![300, 10080].includes(minutes) || used == null || used < 0 || used > 100) return null;
  const reset = numericValue(raw.resets_at);
  const seconds = reset >= 1e12 ? Math.floor(reset / 1000) : reset;
  return {
    label: minutes === 300 ? '5h' : '7d',
    usedPercent: roundPercent(used),
    windowMinutes: minutes,
    resetsAt: Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8640000000000 ? seconds : null,
  };
}

function numericValue(value) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) ? value : null;
}

function addUsage(target, usage) {
  target.inputTokens += usage.inputTokens;
  target.cachedInputTokens += usage.cachedInputTokens;
  target.cacheWriteInputTokens += usage.cacheWriteInputTokens;
  target.outputTokens += usage.outputTokens;
  target.reasoningOutputTokens += usage.reasoningOutputTokens;
  target.totalTokens += usage.totalTokens;
}

function zeroUsage() {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
  };
}

function cacheHitPercent(usage) {
  if (!usage || usage.inputTokens <= 0) return null;
  return roundPercent((usage.cachedInputTokens / usage.inputTokens) * 100);
}

function findLatestSessionFile(codexHome = defaultCodexHome()) {
  const sessionsRoot = path.join(codexHome, 'sessions');
  const archivedRoot = path.join(codexHome, 'archived_sessions');
  const roots = [sessionsRoot, archivedRoot].filter((root) => {
    try { return fs.statSync(root).isDirectory(); } catch { return false; }
  });

  let latest = null;
  for (const root of roots) {
    for (const file of walkJsonl(root)) {
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (!stat.isFile()) continue;
      if (!latest || stat.mtimeMs > latest.mtimeMs) latest = { file, mtimeMs: stat.mtimeMs };
    }
  }
  return latest ? latest.file : null;
}

function walkJsonl(root) {
  const result = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(fullPath);
      else if (entry.isFile() && /\.jsonl(?:\.zst)?$/i.test(entry.name)) result.push(fullPath);
    }
  }
  return result;
}

function defaultCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function parseTimestamp(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function epochSecondsToDate(value) {
  const seconds = toNum(value);
  return seconds ? new Date(seconds * 1000) : null;
}

function stringValue(value) {
  return typeof value === 'string' && value ? value : null;
}

function toNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function roundPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

module.exports = {
  createSessionAccumulator,
  defaultCodexHome,
  findLatestSessionFile,
};
