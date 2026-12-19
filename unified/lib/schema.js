'use strict';

const HARNESSES = Object.freeze(['codex', 'claude', 'antigravity']);
const PLATFORMS = Object.freeze(['gpt', 'claude', 'gemini']);

const HARNESS_TO_PLATFORM = Object.freeze({
  codex: 'gpt',
  claude: 'claude',
  antigravity: 'gemini',
});

const PLATFORM_TO_HARNESS = Object.freeze({
  gpt: 'codex',
  claude: 'claude',
  gemini: 'antigravity',
});

const COLORS = Object.freeze({
  gpt: '#10a37f',
  claude: '#d97757',
  gemini: '#4e7cf6',
  total: '#f1f5f9',
});

const HARNESS_META = Object.freeze({
  codex: Object.freeze({
    id: 'codex',
    platform: 'gpt',
    platformLabel: 'GPT',
    displayName: 'Codex (GPT)',
    accentColor: COLORS.gpt,
  }),
  claude: Object.freeze({
    id: 'claude',
    platform: 'claude',
    platformLabel: 'Claude',
    displayName: 'Claude Desktop',
    accentColor: COLORS.claude,
  }),
  antigravity: Object.freeze({
    id: 'antigravity',
    platform: 'gemini',
    platformLabel: 'Gemini',
    displayName: 'Antigravity (Gemini)',
    accentColor: COLORS.gemini,
  }),
});

const METRICS = Object.freeze(['dailyRate', 'genSpeed', 'dailyTokens', 'dailyUsd']);
const SMOOTHINGS = Object.freeze(['weighted3d', 'raw', 'weighted7d']);
const SCALES = Object.freeze(['sqrt', 'linear']);
const HARNESS_ACTIONS = Object.freeze(['start', 'stop', 'restart', 'open-dir']);
const BATCH_ACTIONS = Object.freeze(['start', 'stop', 'restart', 'refresh']);
const PLUGIN_OPS = Object.freeze(['install', 'uninstall', 'toggle']);
const STRIP_PRESETS = Object.freeze(['compact', 'balanced', 'full', 'default']);

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isHarnessId(value) {
  return typeof value === 'string' && HARNESSES.includes(value);
}

function isPlatformId(value) {
  return typeof value === 'string' && PLATFORMS.includes(value);
}

function isMetric(value) {
  return typeof value === 'string' && METRICS.includes(value);
}

function isSmoothing(value) {
  return typeof value === 'string' && SMOOTHINGS.includes(value);
}

function isScale(value) {
  return typeof value === 'string' && SCALES.includes(value);
}

function isHarnessAction(value) {
  return typeof value === 'string' && HARNESS_ACTIONS.includes(value);
}

function isBatchAction(value) {
  return typeof value === 'string' && BATCH_ACTIONS.includes(value);
}

function isPluginOp(value) {
  return typeof value === 'string' && PLUGIN_OPS.includes(value);
}

function isStripPreset(value) {
  return typeof value === 'string' && STRIP_PRESETS.includes(value);
}

function isIsoDay(value) {
  if (typeof value !== 'string') return false;
  const match = ISO_DAY_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year
    && probe.getUTCMonth() === month - 1
    && probe.getUTCDate() === day;
}

function toLocalDay(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return 'unknown';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function nonNegativeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseCsvList(value, allowlist = null) {
  if (value == null || value === '') return [];
  const raw = Array.isArray(value) ? value.flatMap(item => String(item).split(',')) : String(value).split(',');
  const result = [];
  const seen = new Set();
  for (const part of raw) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (allowlist && !allowlist.includes(trimmed)) {
      throw new RangeError(`Invalid value "${trimmed}". Expected one of: ${allowlist.join(', ')}`);
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeUsageRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError('UsageRecord must be an object.');
  }
  const harness = isHarnessId(raw.harness)
    ? raw.harness
    : (isPlatformId(raw.platform) ? PLATFORM_TO_HARNESS[raw.platform] : null);
  if (!harness) {
    throw new RangeError(`Invalid harness/platform on UsageRecord: ${raw.harness ?? raw.platform}`);
  }
  const platform = HARNESS_TO_PLATFORM[harness];
  const cachedInputTokens = nonNegativeNumber(raw.cachedInputTokens);
  const cacheWriteInputTokens = nonNegativeNumber(raw.cacheWriteInputTokens);
  const rawInput = nonNegativeNumber(raw.inputTokens);
  // Enforce cross-provider inclusive inputTokens invariant.
  const inputTokens = Math.max(rawInput, cachedInputTokens + cacheWriteInputTokens);
  const outputTokens = nonNegativeNumber(raw.outputTokens);
  const reasoningTokens = nonNegativeNumber(raw.reasoningTokens);
  const rawTotal = nonNegativeNumber(raw.totalTokens);
  const totalTokens = rawTotal > 0 ? Math.max(rawTotal, inputTokens + outputTokens) : (inputTokens + outputTokens);
  const day = isIsoDay(raw.day) ? raw.day : 'unknown';
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : 'unknown';
  const modelLabel = typeof raw.modelLabel === 'string' && raw.modelLabel.trim() ? raw.modelLabel.trim() : model;
  const lastActivityAt = typeof raw.lastActivityAt === 'string' && Number.isFinite(Date.parse(raw.lastActivityAt))
    ? new Date(raw.lastActivityAt).toISOString()
    : null;

  return {
    harness,
    platform,
    sessionId: typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : 'unknown',
    sessionTitle: typeof raw.sessionTitle === 'string' ? raw.sessionTitle : '',
    kind: typeof raw.kind === 'string' && raw.kind ? raw.kind : 'chat',
    parentSessionId: typeof raw.parentSessionId === 'string' && raw.parentSessionId ? raw.parentSessionId : null,
    archived: Boolean(raw.archived),
    projectKey: typeof raw.projectKey === 'string' && raw.projectKey ? raw.projectKey : 'unknown',
    projectName: typeof raw.projectName === 'string' ? raw.projectName : '',
    day,
    model,
    modelLabel,
    requests: nonNegativeNumber(raw.requests),
    turns: nonNegativeNumber(raw.turns),
    tools: nonNegativeNumber(raw.tools),
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    generatedTokens: nonNegativeNumber(raw.generatedTokens),
    generationMs: nonNegativeNumber(raw.generationMs),
    timedRequests: nonNegativeNumber(raw.timedRequests),
    firstTokenMs: nonNegativeNumber(raw.firstTokenMs),
    firstTokenCount: nonNegativeNumber(raw.firstTokenCount),
    toolMs: nonNegativeNumber(raw.toolMs),
    usd: nonNegativeNumber(raw.usd),
    cacheSavingsUsd: nonNegativeNumber(raw.cacheSavingsUsd),
    costComplete: raw.costComplete !== false,
    partial: Boolean(raw.partial),
    lastActivityAt,
  };
}

function buildPresetMetrics(preset, defaultOrder, defaultEnabled) {
  if (!isStripPreset(preset)) {
    throw new RangeError(`Invalid strip preset "${preset}".`);
  }
  const order = Array.isArray(defaultOrder) ? [...defaultOrder] : [];
  const enabledSet = new Set(Array.isArray(defaultEnabled) ? defaultEnabled : order);
  if (!order.length) return [];

  if (preset === 'default') {
    return order.map(kind => ({ kind, enabled: enabledSet.has(kind) }));
  }
  if (preset === 'full') {
    return order.map(kind => ({ kind, enabled: true }));
  }

  const compactPriority = new Set([
    'speed', 'rate', 'cache', 'cacheHit', 'context', 'tokens', 'sessionTokens', 'cost', 'quota5h', 'quota7d',
  ]);
  const balancedPriority = new Set([
    'speed', 'rate', 'cache', 'cacheHit', 'turnCache', 'context', 'tokens', 'sessionTokens',
    'steps', 'turns', 'tools', 'ttft', 'output', 'turnTokens', 'cost', 'quota5h', 'quota7d',
  ]);
  const target = preset === 'compact' ? compactPriority : balancedPriority;
  const maxItems = preset === 'compact' ? 5 : 10;

  const picked = new Set();
  for (const kind of order) {
    if (picked.size >= maxItems) break;
    if (target.has(kind)) picked.add(kind);
  }
  if (!picked.size) {
    for (const kind of order.slice(0, Math.min(maxItems, order.length))) picked.add(kind);
  }
  return order.map(kind => ({ kind, enabled: picked.has(kind) }));
}

module.exports = {
  HARNESSES,
  PLATFORMS,
  HARNESS_TO_PLATFORM,
  PLATFORM_TO_HARNESS,
  COLORS,
  HARNESS_META,
  METRICS,
  SMOOTHINGS,
  SCALES,
  HARNESS_ACTIONS,
  BATCH_ACTIONS,
  PLUGIN_OPS,
  STRIP_PRESETS,
  isHarnessId,
  isPlatformId,
  isMetric,
  isSmoothing,
  isScale,
  isHarnessAction,
  isBatchAction,
  isPluginOp,
  isStripPreset,
  isIsoDay,
  toLocalDay,
  parseCsvList,
  normalizeUsageRecord,
  buildPresetMetrics,
};
