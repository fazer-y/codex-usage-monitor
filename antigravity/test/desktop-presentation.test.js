'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { presentation } = require('../desktop/presentation');
const { parseStripMetrics, stripPreferences, stripSnapshot } = require('../desktop/strip-preferences');

test('the bar supplies the full model, effort, and metrics in display priority order', () => {
  const view = presentation('zh-CN', false);
  const stats = {
    model: 'Gemini 4 Neon', effort: 'High', measuredCalls: 22, tokensPerSecond: 139.2, hitRate: 0.924,
    lastPromptTokens: 351740, promptTokens: 8224603, outputTokens: 80025, steps: 46, turns: 8,
    tools: 130, firstTokenSeconds: 8.1, turnOutputTokens: 7286,
  };
  const bar = stripSnapshot(view.snapshot({ title: 'Example', stats }).bar, parseStripMetrics('default'));
  assert.equal(bar.title, 'Gemini 4 Neon');
  assert.equal(bar.effort, 'High');
  assert.deepEqual(bar.metrics.map(metric => metric.kind),
    ['rate', 'cache', 'context', 'tokens', 'steps', 'turns', 'tools', 'ttft', 'output']);
  assert.deepEqual(bar.metrics.slice(0, 6).map(metric => metric.value),
    ['139 token/s', '92.4%', '351.7K', '8.3M', '第46步', '第8轮']);

  const pending = view.snapshot({ title: 'Example', stats: { ...stats, tokensPerSecond: null } }).bar;
  assert.equal(pending.metrics[0].kind, 'cache');
});

test('conversation and round rates, counts and timing use their own data in the full snapshot', () => {
  const stats = {
    model: 'Example', measuredCalls: 22, tokensPerSecond: 139.2, hitRate: 0.924, turnHitRate: 0.25,
    lastPromptTokens: 1700, promptTokens: 50000, cachedTokens: 46200, writtenTokens: 100, outputTokens: 4000,
    steps: 46, turns: 8, tools: 130, firstTokenSeconds: 8.1, turnOutputTokens: 137,
    turnPromptTokens: 4000, turnCachedTokens: 1000, turnSteps: 3, reasoningTokens: 1700, streamingSeconds: 4.27,
  };
  const { bar, details } = presentation('zh-CN', true).snapshot({ title: 'Example', stats });
  const preferences = parseStripMetrics('default');
  const strip = stripSnapshot(bar, preferences);
  assert.deepEqual(details.metrics, bar.metrics);
  assert.deepEqual(bar.metrics.map(metric => metric.kind), preferences.map(item => item.kind));
  assert.equal(strip.metrics.length, 10);
  assert.deepEqual(strip.metrics.slice(1, 3).map(item => [item.label, item.value]),
    [['会话缓存', '92.4%'], ['本轮缓存', '25%']]);
  assert.deepEqual(strip.metricSamples, {
    rate: '139 token/s', cache: '92.4%', turnCache: '25%', context: '1.7K', tokens: '54K', steps: '第46步',
    turns: '第8轮', tools: '130', ttft: '8.1 s', output: '137', turnSteps: '3', turnPrompt: '4K',
    turnCached: '1K', sessionOutput: '4K', reasoning: '1.7K', streaming: '4.3 s',
  });
  assert.deepEqual(details.groups[0].rows.slice(-2), [['会话缓存命中率', '92.4%'], ['本轮缓存命中率', '25%']]);
  assert.deepEqual(details.groups.at(-1).rows,
    [['本轮步数', '3'], ['本轮输入', '4,000'], ['本轮缓存读取', '1,000'], ['本轮输出', '137']]);
});

test('missing usage stays unavailable while measured zero rates and counts remain visible', () => {
  const view = presentation('en', false);
  const usage = { measuredCalls: 0, hitRate: null, turnHitRate: null, turnSteps: 0, outputTokens: 0, reasoningTokens: 0 };
  const { bar, details } = view.snapshot({ stats: usage });
  assert.deepEqual(bar.metrics.map(metric => [metric.kind, metric.value]), [['turnSteps', '0']]);
  assert.deepEqual(details.groups[0].rows.slice(-2).map(row => row[1]), ['—', '—']);
  const zero = view.snapshot({ stats: { ...usage, hitRate: 0, turnHitRate: 0, turnCachedTokens: 0 } });
  assert.deepEqual(zero.bar.metrics.map(metric => metric.value), ['0%', '0%', '0', '0']);
  assert.deepEqual(view.snapshot(null).details.metrics, []);
  assert.deepEqual(view.snapshot(null, true).details.groups, []);
});

test('localized editor labels and metric descriptions follow the selected language and app palette', () => {
  const defaults = parseStripMetrics('default');
  for (const [locale, lang, menu, cache] of [
    ['zh-Hans-CN', 'zh-CN', '自定义统计条', '会话缓存命中率'],
    ['zh_Hant_HK', 'zh-TW', '自訂統計列', '對話快取命中率'],
    ['zh-TW', 'zh-TW', '自訂統計列', '對話快取命中率'],
    ['fr-FR', 'en', 'Customize usage bar', 'Session cache hit rate'],
  ]) {
    const view = presentation(locale, false, '#1d2025');
    const { details } = view.snapshot({ stats: { hitRate: 0.5, turnHitRate: 1 } });
    assert.equal(details.lang, lang);
    assert.equal(details.dark, true);
    assert.equal(view.theme.colors.surface, '#1d2025');
    assert.equal(view.theme.colors.line, '#414550');
    assert.equal(view.theme.colors.stripLine, '#f0f1f614');
    assert.equal(view.theme.colors.stripLineHover, '#f0f1f62b');
    assert.equal(view.theme.labels.customizeStrip, menu);
    assert.ok(Object.values(view.theme.labels).every(Boolean));
    assert.match(view.theme.labels.enabledCount, /\{count\}/);
    const { items, defaultOrder } = stripPreferences(defaults, locale);
    assert.equal(items.find(item => item.kind === 'cache').label, cache);
    assert.equal(new Set(items.map(item => item.label)).size, defaults.length);
    assert.ok(items.every(item => item.label && item.enabled === item.defaultEnabled));
    assert.deepEqual(defaultOrder, defaults.map(item => item.kind));
    assert.notEqual(details.metrics[0].description, details.metrics[1].description);
  }
  const lightView = presentation('en', true, '#fafafa');
  assert.equal(lightView.snapshot(null).details.dark, false);
  assert.equal(lightView.theme.colors.line, '#dce1ea');
  assert.equal(lightView.theme.colors.stripLine, '#21242b11');
  assert.equal(lightView.theme.colors.stripLineHover, '#21242b26');
  assert.equal(presentation('en', true, 'invalid').snapshot(null).details.dark, true);
  assert.equal(presentation('en', false, ['#000000']).snapshot(null).details.dark, false);
});

test('strip settings reject incomplete, duplicate, unknown, empty and malformed selections', () => {
  const defaults = parseStripMetrics('default');
  const changed = item => [item, ...defaults.slice(1)];
  for (const invalid of [
    null, {}, [], defaults.slice(1), [...defaults, defaults[0]], changed(null), changed(defaults[1]),
    changed({ kind: 'unknown', enabled: true }), changed({ kind: defaults[0].kind, enabled: 'yes' }),
    defaults.map(({ kind }) => ({ kind, enabled: false })),
  ]) assert.equal(parseStripMetrics(invalid), null);
  const payload = defaults.toReversed().map(item => ({ ...item, label: 'Ignored' }));
  const result = parseStripMetrics(payload);
  assert.deepEqual(result, defaults.toReversed());
  result[0].enabled = !result[0].enabled;
  assert.deepEqual(parseStripMetrics('default'), defaults);
});
