'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  presentation,
  formatModelName,
  formatEffort,
  normalizeQuota,
  formatUsd,
} = require('../desktop/presentation');
const {
  DEFAULT_ENABLED,
  DEFAULT_ORDER,
  parseStripMetrics,
  stripPreferences,
  stripSnapshot,
} = require('../desktop/strip-preferences');

test('active local Claude Code/Cowork session formats model, quota, cost, and all strip metrics', () => {
  const view = presentation('zh-CN', true);
  const stats = {
    model: 'claude-sonnet-4-6',
    effort: 'high',
    measuredCalls: 14,
    tokensPerSecond: 64.4,
    hitRate: 0.885,
    turnHitRate: 0.912,
    lastPromptTokens: 24500,
    promptTokens: 320000,
    cachedTokens: 283200,
    writtenTokens: 12000,
    outputTokens: 18400,
    turnOutputTokens: 1420,
    turnPromptTokens: 24500,
    turnCachedTokens: 22344,
    steps: 14,
    turns: 5,
    tools: 23,
    streamingSeconds: 6.42,
    costUsd: 0.482,
    cacheSavingsUsd: 0.74,
    quota: { fh: 12, sd: 28, sn: 15, so: 4, t: 1797661615020 },
  };
  const { bar, details } = view.snapshot({
    id: 'sess-1',
    title: 'Refactor docking',
    kind: 'code',
    projectName: 'codex-usage-monitor',
    stats,
  });
  const defaults = parseStripMetrics('default');
  const strip = stripSnapshot(bar, defaults);

  assert.equal(bar.status, 'ready');
  assert.equal(bar.title, 'Sonnet 4.6');
  assert.equal(bar.rawModel, 'claude-sonnet-4-6');
  assert.equal(bar.effort, 'High');
  assert.deepEqual(strip.metrics.map(m => m.kind), DEFAULT_ENABLED);
  assert.deepEqual(strip.metrics.slice(0, 7).map(m => m.value), [
    '12%', '28%', '64 tok/s', '88.5%', '24.5K', '338.4K', '$0.48',
  ]);
  assert.equal(strip.metricSamples.turnCache, '91.2%');
  assert.equal(strip.metricSamples.steps, '第14步');
  assert.equal(strip.metricSamples.streaming, '6.4 s');

  assert.equal(details.conversationTitle, 'Refactor docking');
  assert.equal(details.subtitle, 'codex-usage-monitor');
  assert.equal(details.model, 'Sonnet 4.6');
  assert.equal(details.groups.length, 5);
  assert.equal(details.groups[0].title, '套餐额度');
  assert.deepEqual(details.groups[0].rows.slice(0, 4), [
    ['5 小时套餐额度', '12%'],
    ['7 天套餐额度', '28%'],
    ['7 天 Sonnet 额度', '15%'],
    ['7 天 Opus 额度', '4%'],
  ]);
});

test('quota-only mode gracefully shows 5h and 7d plan quota when no local transcript exists', () => {
  for (const [locale, expectedTitle, expectedSubtitlePart] of [
    ['en-US', 'Claude Plan Quota', 'No active local Code/Cowork session'],
    ['zh-CN', 'Claude 套餐额度', '无活跃本地'],
    ['zh-TW', 'Claude 方案額度', '無作用中的本機'],
  ]) {
    const view = presentation(locale, true);
    const { bar, details } = view.snapshot(null, false, {
      version: 2,
      t: 1797661615020,
      u: { fh: 0, sd: 22 },
    });
    const strip = stripSnapshot(bar, parseStripMetrics('default'));
    assert.equal(bar.status, 'quota');
    assert.equal(bar.title, 'Claude');
    assert.equal(bar.effort, '');
    assert.deepEqual(strip.metrics.map(m => [m.kind, m.label, m.value]), [
      ['quota5h', '5h', '0%'],
      ['quota7d', '7d', '22%'],
    ]);
    assert.equal(details.conversationTitle, expectedTitle);
    assert.ok(details.subtitle.includes(expectedSubtitlePart));
    assert.equal(details.groups.length, 1);
    assert.deepEqual(details.groups[0].rows.slice(0, 2).map(r => r[1]), ['0%', '22%']);
  }

  // Also verify SessionStore's quotaOnly:true wrapper shape directly
  const fromStore = presentation('en', true).snapshot({
    id: null,
    title: '',
    kind: 'quota',
    projectName: '',
    quotaOnly: true,
    stats: {
      model: '',
      measuredCalls: 0,
      quota: { fiveHour: 0, sevenDay: 22, updatedAt: '2026-12-19T08:00:00.000Z' },
    },
  });
  assert.equal(fromStore.bar.status, 'quota');
  assert.equal(fromStore.bar.title, 'Claude');
  assert.deepEqual(fromStore.bar.metrics.map(m => m.value), ['0%', '22%']);
});

test('idle and error modes behave cleanly without crashing', () => {
  const view = presentation('en', false);
  const idle = view.snapshot(null);
  assert.equal(idle.bar.status, 'idle');
  assert.equal(idle.bar.title, 'Open a Claude session');
  assert.deepEqual(idle.bar.metrics, []);
  assert.deepEqual(idle.details.groups, []);

  const err = view.snapshot(null, true);
  assert.equal(err.bar.status, 'error');
  assert.equal(err.bar.title, 'Usage unavailable');

  // If read failed but plan quota is available, gracefully display quota instead of error.
  const errWithQuota = view.snapshot(null, true, { fiveHour: 5, sevenDay: 30 });
  assert.equal(errWithQuota.bar.status, 'quota');
  assert.deepEqual(errWithQuota.bar.metrics.map(m => m.value), ['5%', '30%']);
});

test('formatters handle Anthropic model IDs, effort levels, quota shapes, and USD amounts', () => {
  assert.equal(formatModelName('claude-opus-4-5-20251101'), 'Opus 4.5');
  assert.equal(formatModelName('claude-haiku-5-5'), 'Haiku 5.5');
  assert.equal(formatModelName('claude-sonnet-5'), 'Sonnet 5');
  assert.equal(formatModelName('claude-fable-5-2'), 'Fable 5.2');
  assert.equal(formatModelName('Claude Sonnet 4.6'), 'Claude Sonnet 4.6');
  assert.equal(formatEffort('xhigh'), 'XHigh');
  assert.equal(formatEffort('medium'), 'Medium');
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.0025), '$0.0025');
  assert.equal(formatUsd(1.234), '$1.23');
  assert.equal(formatUsd(128.45), '$128.5');
  assert.equal(formatUsd(null), '—');

  const camel = normalizeQuota({ fiveHour: 10, sevenDay: 45, sevenDayCowork: 3 });
  assert.equal(camel.fiveHour, 10);
  assert.equal(camel.sevenDay, 45);
  assert.equal(camel.sevenDayCowork, 3);

  const snake = normalizeQuota({ five_hour: { utilization: 7.5 }, seven_day: { utilization: 19 } });
  assert.equal(snake.fiveHour, 7.5);
  assert.equal(snake.sevenDay, 19);
});

test('localized labels, Claude dark/light theme palettes, and strip-preferences validation', () => {
  const defaults = parseStripMetrics('default');
  assert.equal(defaults.length, DEFAULT_ORDER.length);
  for (const [locale, lang, openTerm, q5h] of [
    ['zh-Hans-CN', 'zh-CN', '打开统一统计终端', '5 小时套餐额度'],
    ['zh_Hant_HK', 'zh-TW', '開啟統一統計終端', '5 小時方案額度'],
    ['zh-TW', 'zh-TW', '開啟統一統計終端', '5 小時方案額度'],
    ['en-GB', 'en', 'Open Unified Terminal', '5-hour plan quota'],
  ]) {
    const darkView = presentation(locale, true);
    assert.equal(darkView.theme.colors.surface, '#2f2e2b');
    assert.equal(darkView.theme.colors.line, '#474641');
    assert.equal(darkView.theme.colors.stripLine, '#f5f4ef12');
    assert.equal(darkView.theme.colors.stripLineHover, '#f5f4ef29');
    assert.equal(darkView.theme.colors.muted, '#b5b0a6');
    assert.equal(darkView.theme.colors.accentText, '#e58459');
    assert.equal(darkView.theme.colors.accentSoft, '#443229');
    assert.equal(darkView.theme.labels.openTerminal, openTerm);
    assert.ok(Object.values(darkView.theme.labels).every(Boolean));
    assert.match(darkView.theme.labels.enabledCount, /\{count\}/);

    const lightView = presentation(locale, false);
    assert.equal(lightView.theme.colors.surface, '#ffffff');
    assert.equal(lightView.theme.colors.line, '#e6e4de');
    assert.equal(lightView.theme.colors.stripLine, '#1f1e1b11');
    assert.equal(lightView.theme.colors.stripLineHover, '#1f1e1b26');
    assert.equal(lightView.theme.colors.muted, '#6b675f');
    assert.equal(lightView.theme.colors.accentText, '#c25731');
    assert.equal(lightView.theme.colors.accentSoft, '#faf0eb');
    assert.equal(lightView.snapshot(null).details.lang, lang);
    assert.equal(lightView.snapshot(null).details.dark, false);

    const customSurface = presentation(locale, false, '#1b1a18');
    assert.equal(customSurface.snapshot(null).details.dark, true);
    assert.equal(customSurface.theme.colors.surface, '#1b1a18');

    const { items, defaultOrder } = stripPreferences(defaults, locale);
    assert.equal(items.find(i => i.kind === 'quota5h').label, q5h);
    assert.equal(new Set(items.map(i => i.label)).size, defaults.length);
    assert.deepEqual(defaultOrder, DEFAULT_ORDER);
  }

  const changed = item => [item, ...defaults.slice(1)];
  for (const invalid of [
    null, {}, [], defaults.slice(1), [...defaults, defaults[0]],
    changed(null), changed(defaults[1]),
    changed({ kind: 'unknown', enabled: true }),
    changed({ kind: defaults[0].kind, enabled: 'yes' }),
    defaults.map(({ kind }) => ({ kind, enabled: false })),
  ]) {
    assert.equal(parseStripMetrics(invalid), null);
  }
  const reversed = defaults.toReversed();
  const parsed = parseStripMetrics(reversed.map(i => ({ ...i, extra: 123 })));
  assert.deepEqual(parsed, reversed);
});
