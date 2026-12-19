'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  BUILTIN_BOOK,
  SOURCE,
  applyPriceBook,
  costBreakdownForUsage,
  costForUsage,
  loadRuntimePricing,
  mergeAdditionalModelCosts,
  modelDisplayName,
  modelInfo,
  normalizeModelId,
  pricingMetadata,
  pricingRevision,
  ratesForModel,
  resetPriceBook,
  sessionCost,
  validatePriceBook,
} = require('../lib/pricing');

const LIVE_2026_MODELS = [
  'claude-haiku-4-5-20251001',
  'claude-haiku-5-5',
  'claude-sonnet-4-6',
  'claude-sonnet-5',
  'claude-sonnet-5-5',
  'claude-opus-4-5-20251101',
  'claude-opus-4-6',
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-opus-5-5',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
];

const LEGACY_ALIASES = [
  'claude-3-5-haiku',
  'claude-3-5-haiku-20241022',
  'claude-3-5-sonnet',
  'claude-3-5-sonnet-20241022',
  'claude-3-7-sonnet',
  'claude-3-7-sonnet-20250219',
  'claude-sonnet-4',
  'claude-sonnet-4-20250514',
  'claude-sonnet-4-5',
  'claude-sonnet-4-5-20250929',
  'claude-haiku-4-5',
  'claude-opus-4',
  'claude-opus-4-1',
  'claude-opus-4-5',
];

test('seeds all 14 verified 2026 models and legacy Claude 3.5/3.7/4/4.1/4.5 aliases', () => {
  for (const id of [...LIVE_2026_MODELS, ...LEGACY_ALIASES]) {
    const info = modelInfo(id);
    assert.ok(info, `expected built-in pricing for ${id}`);
    assert.equal(typeof info.input, 'number');
    assert.equal(typeof info.output, 'number');
    assert.equal(typeof info.cacheWrite, 'number');
    assert.equal(typeof info.cacheWrite1h, 'number');
    assert.equal(typeof info.cachedInput, 'number');
  }
  assert.equal(modelDisplayName('claude-sonnet-4-6'), 'Claude Sonnet 4.6');
  assert.equal(modelDisplayName('claude-fable-5-2'), 'Claude Fable 5.2');
  assert.equal(modelInfo('unknown-model-xyz'), null);
  assert.equal(pricingMetadata().source, SOURCE);
});

test('normalizes Bedrock, Vertex, context-suffix, latest, and snapshot-dated model IDs', () => {
  assert.equal(normalizeModelId('claude-sonnet-4-6[1m]'), 'claude-sonnet-4-6');
  assert.equal(normalizeModelId('us.anthropic.claude-sonnet-4-6-v1:0'), 'claude-sonnet-4-6');
  assert.equal(normalizeModelId('anthropic.claude-opus-4-6-v2:0'), 'claude-opus-4-6');
  assert.equal(normalizeModelId('claude-sonnet-4-5@20250929'), 'claude-sonnet-4-5-20250929');
  assert.equal(normalizeModelId('claude-3-5-sonnet-latest'), 'claude-3-5-sonnet');
  assert.equal(modelInfo('claude-sonnet-4-6-20260401')?.key, 'claude-sonnet-4-6');
  assert.equal(modelInfo('us.anthropic.claude-opus-5-5-v1:0')?.key, 'claude-opus-5-5');
});

test('calculates 5m vs 1h cache write rates, inclusive input, and cache savings', () => {
  // claude-sonnet-4-6: input=3, cachedInput=0.3, cacheWrite=3.75, cacheWrite1h=6, output=15
  const breakdown = costBreakdownForUsage('claude-sonnet-4-6', {
    inputTokens: 100_000,
    cachedInputTokens: 50_000,
    cacheWriteInputTokens: 30_000,
    cacheWrite5mTokens: 20_000,
    cacheWrite1hTokens: 10_000,
    outputTokens: 10_000,
  });
  assert.ok(breakdown);
  assert.ok(Math.abs(breakdown.input - 0.06) < 1e-12);
  assert.ok(Math.abs(breakdown.cachedInput - 0.015) < 1e-12);
  assert.ok(Math.abs(breakdown.cacheWrite5m - 0.075) < 1e-12);
  assert.ok(Math.abs(breakdown.cacheWrite1h - 0.06) < 1e-12);
  assert.ok(Math.abs(breakdown.cacheWrite - 0.135) < 1e-12);
  assert.ok(Math.abs(breakdown.output - 0.15) < 1e-12);
  assert.ok(Math.abs(breakdown.total - 0.36) < 1e-12);
  assert.ok(Math.abs(breakdown.cacheSavings - 0.135) < 1e-12);

  // Without explicit 5m/1h split, all cache writes default to 5m rate
  const default5m = costForUsage('claude-sonnet-4-6', {
    inputTokens: 100_000,
    cachedInputTokens: 50_000,
    cacheWriteInputTokens: 30_000,
    outputTokens: 10_000,
  });
  // uncached 20k * 3 + cached 50k * 0.3 + write5m 30k * 3.75 + output 10k * 15 = 0.06 + 0.015 + 0.1125 + 0.15 = 0.3375
  assert.ok(Math.abs(default5m - 0.3375) < 1e-12);
});

test('applies longPrompt >100k tier for claude-haiku-5-5 and fast 2x multiplier for opus-5-5 & fable-5-2', () => {
  // claude-haiku-5-5 at 100,000 tokens -> standard tier
  const stdRates = ratesForModel('claude-haiku-5-5', 100_000);
  assert.equal(stdRates.input, 0.1);
  assert.equal(stdRates.output, 0.5);

  // claude-haiku-5-5 at 100,001 tokens -> longPrompt tier
  const longRates = ratesForModel('claude-haiku-5-5', 100_001);
  assert.equal(longRates.input, 0.5);
  assert.equal(longRates.output, 2.5);
  assert.equal(longRates.cacheWrite, 0.625);
  assert.equal(longRates.cacheWrite1h, 1);
  assert.equal(longRates.cachedInput, 0.05);

  const longCost = costForUsage('claude-haiku-5-5', {
    inputTokens: 200_000,
    cachedInputTokens: 100_000,
    cacheWriteInputTokens: 0,
    outputTokens: 10_000,
  });
  // uncached 100k * 0.5 + cached 100k * 0.05 + output 10k * 2.5 = 0.05 + 0.005 + 0.025 = 0.08
  assert.ok(Math.abs(longCost - 0.08) < 1e-12);

  // claude-opus-5-5 fast 2x multiplier
  const opusStd = costForUsage('claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000 });
  const opusFast = costForUsage('claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000, speed: 'fast' });
  assert.equal(opusStd, 24);
  assert.equal(opusFast, 48);

  // claude-fable-5-2 fast 2x multiplier
  const fableStd = costForUsage('claude-fable-5-2', { inputTokens: 1_000_000, outputTokens: 1_000_000 });
  const fableFast = costForUsage('claude-fable-5-2', { inputTokens: 1_000_000, outputTokens: 1_000_000 }, { fast: true });
  assert.equal(fableStd, 48);
  assert.equal(fableFast, 96);
});

test('sessionCost aggregates known models and marks unknown models incomplete', () => {
  const result = sessionCost({
    'claude-sonnet-5-5': { inputTokens: 500_000, cachedInputTokens: 250_000, outputTokens: 50_000 },
    'claude-future-9': { inputTokens: 10_000, outputTokens: 1_000 },
  });
  assert.equal(result.complete, false);
  assert.equal(result.usd, null);
  assert.deepEqual(result.unknownModels, ['claude-future-9']);
  assert.equal(result.perModel.length, 1);
  assert.equal(result.perModel[0].name, 'Claude Sonnet 5.5');
  // uncached 250k * 2 + cached 250k * 0.1 + output 50k * 10 = 0.5 + 0.025 + 0.5 = 1.025
  assert.ok(Math.abs(result.knownUsd - 1.025) < 1e-12);
  // cacheSavings: 250k * (2 - 0.1) / 1e6 = 0.475
  assert.ok(Math.abs(result.breakdown.cacheSavings - 0.475) < 1e-12);
});

test('runtime merge from .claude.json additionalModelCostsCache works and never fails on missing/corrupt files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-pricing-test-'));
  t.after(() => {
    resetPriceBook();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Missing file -> safe no-op
  const missing = loadRuntimePricing(path.join(dir, 'nope.json'));
  assert.equal(missing.ok, false);
  assert.equal(missing.loaded, 0);

  // Malformed JSON -> safe no-op
  const corruptPath = path.join(dir, 'corrupt.json');
  fs.writeFileSync(corruptPath, '{not valid json');
  const corrupt = loadRuntimePricing(corruptPath);
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.loaded, 0);

  // Valid .claude.json with a brand-new model + fast & longPrompt tiers
  const revBefore = pricingRevision();
  const validPath = path.join(dir, '.claude.json');
  fs.writeFileSync(validPath, JSON.stringify({
    additionalModelCostsCache: {
      'claude-nova-6': {
        inputTokens: 1.5,
        outputTokens: 7.5,
        promptCacheWriteTokens: 1.875,
        promptCacheWrite1hTokens: 3,
        promptCacheReadTokens: 0.15,
        fast: {
          inputTokens: 3,
          outputTokens: 15,
          promptCacheWriteTokens: 3.75,
          promptCacheWrite1hTokens: 6,
          promptCacheReadTokens: 0.3,
        },
        longPrompt: {
          abovePromptTokens: 150000,
          inputTokens: 3,
          outputTokens: 15,
          promptCacheWriteTokens: 3.75,
          promptCacheWrite1hTokens: 6,
          promptCacheReadTokens: 0.3,
        },
      },
      'bad-entry': { inputTokens: -5, outputTokens: 'nope' },
    },
  }));

  const merged = loadRuntimePricing(validPath);
  assert.equal(merged.ok, true);
  assert.equal(merged.loaded, 1);
  assert.equal(merged.changed, true);
  assert.ok(pricingRevision() > revBefore);

  const info = modelInfo('claude-nova-6');
  assert.ok(info);
  assert.equal(info.name, 'Claude Nova 6');
  assert.equal(info.input, 1.5);
  assert.equal(info.longPromptThreshold, 150000);
  assert.equal(ratesForModel('claude-nova-6', 1000, { fast: true }).output, 15);
  assert.equal(ratesForModel('claude-nova-6', 200000).input, 3);

  // Direct merge helper handles invalid shapes safely
  assert.deepEqual(mergeAdditionalModelCosts(null), { loaded: 0, changed: false });
});

test('validatePriceBook and applyPriceBook enforce schema integrity', t => {
  t.after(() => resetPriceBook());
  assert.throws(() => validatePriceBook({ version: 2 }), /Invalid price book/);
  const validated = validatePriceBook(BUILTIN_BOOK);
  assert.equal(validated.models.length, BUILTIN_BOOK.models.length);
  assert.equal(applyPriceBook(BUILTIN_BOOK), false);
});

test('read-only smoke check against local .claude.json additionalModelCostsCache when present', t => {
  t.after(() => resetPriceBook());
  const localClaudeJson = path.join(os.homedir(), '.claude.json');
  if (!fs.existsSync(localClaudeJson)) return;
  const result = loadRuntimePricing(localClaudeJson);
  assert.equal(typeof result.ok, 'boolean');
  assert.equal(typeof result.loaded, 'number');
  assert.ok(result.loaded >= 0);
});
