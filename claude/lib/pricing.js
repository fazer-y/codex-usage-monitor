'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BUILTIN_BOOK = require('./prices.json');
const SOURCE = 'https://docs.anthropic.com/en/docs/about-claude/pricing';
const DEFAULT_LONG_PROMPT_THRESHOLD = 100000;
const RATE_KEYS = ['input', 'cachedInput', 'cacheWrite', 'cacheWrite1h', 'output'];
const PART_KEYS = ['input', 'cachedInput', 'cacheWrite', 'cacheWrite5m', 'cacheWrite1h', 'output', 'cacheSavings'];

let book = BUILTIN_BOOK;
let models = new Map(book.models.map(model => [model.key, cloneModel(model)]));
let revision = 0;

function cloneRates(rates) {
  return rates ? { ...rates } : null;
}

function cloneModel(model) {
  if (!model) return null;
  return {
    ...model,
    ...(model.longRates ? { longRates: cloneRates(model.longRates) } : {}),
    ...(model.fastRates ? { fastRates: cloneRates(model.fastRates) } : {}),
  };
}

function validateRates(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid model rates.');
  const result = {};
  for (const key of RATE_KEYS) {
    const rate = raw[key];
    if (rate == null && ['cachedInput', 'cacheWrite', 'cacheWrite1h'].includes(key)) {
      result[key] = null;
    } else if (typeof rate === 'number' && Number.isFinite(rate) && rate >= 0) {
      result[key] = rate;
    } else {
      throw new Error(`Invalid model rate: ${key}`);
    }
  }
  return result;
}

function validatePriceBook(value) {
  if (value?.version !== 1 || value.source !== SOURCE || value.currency !== 'USD'
      || value.unit !== 1000000 || !Number.isFinite(Date.parse(value.checkedAt))
      || !Array.isArray(value.models) || !value.models.length) {
    throw new Error('Invalid price book.');
  }
  const ids = new Set();
  const entries = value.models.map(model => {
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(model?.key || '') || ids.has(model.key)
        || typeof model.name !== 'string' || !model.name.trim()) {
      throw new Error('Invalid priced model.');
    }
    ids.add(model.key);
    const entry = { key: model.key, name: model.name.trim(), ...validateRates(model) };
    if (model.tiered) entry.tiered = true;
    if (model.longPromptThreshold != null) {
      if (!Number.isFinite(model.longPromptThreshold) || model.longPromptThreshold <= 0) {
        throw new Error('Invalid longPromptThreshold.');
      }
      entry.longPromptThreshold = model.longPromptThreshold;
    }
    if (model.longRates) entry.longRates = validateRates(model.longRates);
    if (model.fastRates) entry.fastRates = validateRates(model.fastRates);
    return entry;
  });
  return {
    version: 1,
    source: SOURCE,
    currency: 'USD',
    unit: 1000000,
    checkedAt: new Date(value.checkedAt).toISOString(),
    models: entries,
  };
}

function applyPriceBook(value) {
  const next = validatePriceBook(value);
  if (JSON.stringify(next) === JSON.stringify(book)) return false;
  book = next;
  models = new Map([...BUILTIN_BOOK.models, ...book.models].map(model => [model.key, cloneModel(model)]));
  revision++;
  return true;
}

function resetPriceBook() {
  book = BUILTIN_BOOK;
  models = new Map(BUILTIN_BOOK.models.map(model => [model.key, cloneModel(model)]));
  revision++;
}

function formatModelName(modelId) {
  const clean = normalizeModelId(modelId);
  if (!clean) return null;
  const legacy = clean.match(/^claude-(\d+)-(\d+)-(haiku|sonnet|opus)(?:-\d{8})?$/);
  if (legacy) {
    const family = legacy[3][0].toUpperCase() + legacy[3].slice(1);
    return `Claude ${legacy[1]}.${legacy[2]} ${family}`;
  }
  const modern = clean.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/);
  if (modern) {
    const family = modern[1][0].toUpperCase() + modern[1].slice(1);
    const version = modern[3] && modern[3] !== '0' ? `${modern[2]}.${modern[3]}` : modern[2];
    return `Claude ${family} ${version}`;
  }
  return clean;
}

function normalizeModelId(modelId) {
  if (typeof modelId !== 'string') return '';
  let id = modelId.trim().toLowerCase();
  if (!id) return '';
  // Strip optional context-window suffix like [1m]
  id = id.replace(/\[[^\]]+\]$/, '');
  // Strip Bedrock / cross-region inference profile prefixes and version suffixes
  const bedrock = id.match(/^(?:(?:us|eu|apac|global)\.)?anthropic\.(claude-[a-z0-9._-]+?)(?:-v\d+:\d+)?$/);
  if (bedrock) id = bedrock[1];
  // Normalize Vertex AI '@' date separator
  id = id.replace(/@(\d{8})$/, '-$1');
  // Strip -latest alias
  id = id.replace(/-latest$/, '');
  return id;
}

function parseAdditionalCostRate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const input = nonNeg(raw.inputTokens);
  const output = nonNeg(raw.outputTokens);
  if (input === null || output === null) return null;
  const cachedInput = nonNeg(raw.promptCacheReadTokens);
  const cacheWrite = nonNeg(raw.promptCacheWriteTokens);
  const cacheWrite1h = nonNeg(raw.promptCacheWrite1hTokens);
  return { input, cachedInput, cacheWrite, cacheWrite1h, output };
}

function mergeAdditionalModelCosts(rawCache) {
  if (!rawCache || typeof rawCache !== 'object' || Array.isArray(rawCache)) {
    return { loaded: 0, changed: false };
  }
  let loaded = 0;
  let changed = false;
  for (const [rawKey, rawValue] of Object.entries(rawCache)) {
    const key = normalizeModelId(rawKey);
    if (!key || !/^[a-z0-9][a-z0-9._-]*$/.test(key)) continue;
    const base = parseAdditionalCostRate(rawValue);
    if (!base) continue;
    const existing = models.get(key);
    const entry = {
      key,
      name: existing?.name || formatModelName(key) || key,
      ...base,
    };
    if (rawValue.longPrompt && typeof rawValue.longPrompt === 'object') {
      const longRates = parseAdditionalCostRate(rawValue.longPrompt);
      const threshold = Number(rawValue.longPrompt.abovePromptTokens);
      if (longRates) {
        entry.tiered = true;
        entry.longPromptThreshold = Number.isFinite(threshold) && threshold > 0
          ? threshold : DEFAULT_LONG_PROMPT_THRESHOLD;
        entry.longRates = longRates;
      }
    }
    if (rawValue.fast && typeof rawValue.fast === 'object') {
      const fastRates = parseAdditionalCostRate(rawValue.fast);
      if (fastRates) entry.fastRates = fastRates;
    }
    loaded++;
    if (!existing || JSON.stringify(existing) !== JSON.stringify(entry)) {
      models.set(key, entry);
      changed = true;
    }
  }
  if (changed) revision++;
  return { loaded, changed };
}

function defaultClaudeJsonPath() {
  return path.join(os.homedir(), '.claude.json');
}

function loadRuntimePricing(filePath = defaultClaudeJsonPath()) {
  if (!filePath || typeof filePath !== 'string') return { loaded: 0, changed: false, ok: false };
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    const cache = parsed?.additionalModelCostsCache;
    if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
      return { loaded: 0, changed: false, ok: false };
    }
    const result = mergeAdditionalModelCosts(cache);
    return { ...result, ok: true };
  } catch {
    return { loaded: 0, changed: false, ok: false };
  }
}

function pricingMetadata() {
  return { source: SOURCE, verifiedAt: book.checkedAt.slice(0, 10) };
}

function pricingRevision() {
  return revision;
}

function modelInfo(modelId) {
  const key = normalizeModelId(modelId);
  if (!key) return null;
  let model = models.get(key);
  if (!model) {
    // Fallback: strip trailing 8-digit snapshot date (e.g. claude-sonnet-4-6-20260301 -> claude-sonnet-4-6)
    const undated = key.replace(/-\d{8}$/, '');
    if (undated !== key) model = models.get(undated);
  }
  return cloneModel(model);
}

function modelDisplayName(modelId) {
  const info = modelInfo(modelId);
  if (info) return info.name;
  return typeof modelId === 'string' ? modelId.trim() || null : null;
}

function ratesForModel(modelId, inputTokens = 0, options = {}) {
  const info = modelInfo(modelId);
  if (!info) return null;
  const opts = typeof options === 'boolean' ? { longContext: options } : (options || {});
  const fast = Boolean(opts.fast);
  const threshold = info.longPromptThreshold || DEFAULT_LONG_PROMPT_THRESHOLD;
  const longContext = typeof opts.longContext === 'boolean'
    ? opts.longContext
    : (Boolean(info.tiered) && toNum(inputTokens) > threshold);

  if (fast && info.fastRates) {
    if (longContext && info.tiered && info.longRates) {
      // Scale long rates by fast/base ratio if both apply
      const scale = info.input > 0 ? info.fastRates.input / info.input : 2;
      return {
        input: info.longRates.input * scale,
        cachedInput: info.longRates.cachedInput != null ? info.longRates.cachedInput * scale : null,
        cacheWrite: info.longRates.cacheWrite != null ? info.longRates.cacheWrite * scale : null,
        cacheWrite1h: info.longRates.cacheWrite1h != null ? info.longRates.cacheWrite1h * scale : null,
        output: info.longRates.output * scale,
      };
    }
    return cloneRates(info.fastRates);
  }
  if (longContext && info.tiered) {
    return cloneRates(info.longRates) || null;
  }
  return info;
}

function costBreakdownForUsage(modelId, usage, options = {}) {
  if (!usage || typeof usage !== 'object') return null;
  const opts = typeof options === 'boolean' ? { longContext: options } : (options || {});
  const fast = opts.fast ?? (usage.speed === 'fast');
  const input = toNum(usage.inputTokens);
  const rates = ratesForModel(modelId, input, { longContext: opts.longContext, fast });
  if (!rates) return null;

  const cached = Math.min(input, toNum(usage.cachedInputTokens));
  const maxWrites = Math.max(0, input - cached);
  const hasSplit = usage.cacheWrite5mTokens != null || usage.cacheWrite1hTokens != null;
  let writes1h = 0;
  let writes5m = 0;
  if (hasSplit) {
    writes1h = Math.min(maxWrites, toNum(usage.cacheWrite1hTokens));
    const explicit5m = toNum(usage.cacheWrite5mTokens);
    const totalDeclared = Math.min(maxWrites, Math.max(toNum(usage.cacheWriteInputTokens), writes1h + explicit5m));
    writes5m = Math.min(maxWrites - writes1h, Math.max(explicit5m, totalDeclared - writes1h));
  } else {
    writes5m = Math.min(maxWrites, toNum(usage.cacheWriteInputTokens));
  }
  const totalWrites = writes5m + writes1h;
  const uncached = Math.max(0, input - cached - totalWrites);
  const writeRate5m = rates.cacheWrite;
  const writeRate1h = rates.cacheWrite1h ?? rates.cacheWrite;
  if ((cached && rates.cachedInput == null) || (writes5m && writeRate5m == null) || (writes1h && writeRate1h == null)) {
    return null;
  }

  const inputUsd = uncached * rates.input / 1000000;
  const cachedInputUsd = cached * (rates.cachedInput || 0) / 1000000;
  const cacheWrite5mUsd = writes5m * (writeRate5m || 0) / 1000000;
  const cacheWrite1hUsd = writes1h * (writeRate1h || 0) / 1000000;
  const cacheWriteUsd = cacheWrite5mUsd + cacheWrite1hUsd;
  const outputUsd = toNum(usage.outputTokens) * rates.output / 1000000;
  const cacheSavingsUsd = cached * (rates.input - (rates.cachedInput ?? rates.input)) / 1000000;
  const total = inputUsd + cachedInputUsd + cacheWriteUsd + outputUsd;

  if (!Number.isFinite(total)) return null;
  return {
    input: inputUsd,
    cachedInput: cachedInputUsd,
    cacheWrite: cacheWriteUsd,
    cacheWrite5m: cacheWrite5mUsd,
    cacheWrite1h: cacheWrite1hUsd,
    output: outputUsd,
    cacheSavings: cacheSavingsUsd,
    total,
  };
}

function costForUsage(modelId, usage, options) {
  return costBreakdownForUsage(modelId, usage, options)?.total ?? null;
}

function sessionCost(modelUsage) {
  if (!modelUsage || typeof modelUsage !== 'object') return null;
  let usd = 0;
  let complete = true;
  let any = false;
  const perModel = [];
  const unknownModels = [];
  const breakdown = Object.fromEntries(PART_KEYS.map(key => [key, 0]));

  for (const [modelId, usage] of Object.entries(modelUsage)) {
    if (!hasUsage(usage)) continue;
    any = true;
    const buckets = Array.isArray(usage.requests)
      ? usage.requests.filter(hasUsage)
      : usage.pricingUsage
        ? Object.entries(usage.pricingUsage)
          .filter(([, tokens]) => hasUsage(tokens))
          .map(([tier, tokens]) => ({
            ...tokens,
            _longContext: tier === 'long' || tier === 'long_fast',
            _fast: tier === 'fast' || tier === 'long_fast',
          }))
        : [usage];

    let knownUsd = 0;
    let priced = !usage.unpriced;
    for (const bucket of buckets) {
      const opts = {};
      if (typeof bucket._longContext === 'boolean') opts.longContext = bucket._longContext;
      else if (typeof bucket.longContext === 'boolean') opts.longContext = bucket.longContext;
      if (typeof bucket._fast === 'boolean') opts.fast = bucket._fast;
      else if (bucket.speed === 'fast') opts.fast = true;
      const parts = costBreakdownForUsage(modelId, bucket, opts);
      if (!parts) { priced = false; continue; }
      knownUsd += parts.total;
      for (const key of PART_KEYS) breakdown[key] += parts[key];
    }
    if (!priced) {
      complete = false;
      unknownModels.push(modelId);
    }
    usd += knownUsd;
    if (priced || knownUsd > 0) {
      perModel.push({
        modelId,
        name: modelDisplayName(modelId),
        usd: priced ? knownUsd : null,
        knownUsd,
      });
    }
  }
  if (!any) return null;
  perModel.sort((a, b) => b.knownUsd - a.knownUsd);
  return {
    usd: complete ? usd : null,
    knownUsd: usd,
    complete,
    perModel,
    unknownModels,
    breakdown,
    basis: 'Estimated Anthropic API token equivalent (includes 5m/1h cache writes, long-prompt and fast tiers where reported)',
    ...pricingMetadata(),
  };
}

function hasUsage(usage) {
  return ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'cacheWrite5mTokens',
    'cacheWrite1hTokens', 'outputTokens', 'totalTokens'].some(key => toNum(usage?.[key]) > 0);
}

function nonNeg(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function toNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

module.exports = {
  BUILTIN_BOOK,
  SOURCE,
  DEFAULT_LONG_PROMPT_THRESHOLD,
  validatePriceBook,
  applyPriceBook,
  resetPriceBook,
  normalizeModelId,
  formatModelName,
  mergeAdditionalModelCosts,
  loadRuntimePricing,
  defaultClaudeJsonPath,
  pricingMetadata,
  pricingRevision,
  modelInfo,
  modelDisplayName,
  ratesForModel,
  costBreakdownForUsage,
  costForUsage,
  sessionCost,
};
