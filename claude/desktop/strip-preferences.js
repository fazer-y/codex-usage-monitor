'use strict';

const { metricLabels } = require('./presentation');

const DEFAULT_ENABLED = [
  'quota5h',
  'quota7d',
  'speed',
  'cache',
  'context',
  'tokens',
  'cost',
  'turns',
  'tools',
  'output',
];

const DEFAULT_ORDER = [
  ...DEFAULT_ENABLED,
  'turnCache',
  'steps',
  'turnPrompt',
  'turnCached',
  'sessionOutput',
  'cacheWrite',
  'streaming',
];

function parseStripMetrics(value) {
  if (value === 'default') {
    return DEFAULT_ORDER.map(kind => ({ kind, enabled: DEFAULT_ENABLED.includes(kind) }));
  }
  if (!Array.isArray(value) || value.length !== DEFAULT_ORDER.length) return null;
  const missing = new Set(DEFAULT_ORDER);
  for (const item of value) {
    if (!missing.delete(item?.kind) || typeof item.enabled !== 'boolean') return null;
  }
  if (!value.some(item => item.enabled)) return null;
  return value.map(({ kind, enabled }) => ({ kind, enabled }));
}

function stripPreferences(metrics, locale) {
  const labels = metricLabels(locale);
  return {
    items: metrics.map(({ kind, enabled }) => ({
      kind,
      label: labels[kind],
      enabled,
      defaultEnabled: DEFAULT_ENABLED.includes(kind),
    })),
    defaultOrder: [...DEFAULT_ORDER],
  };
}

function stripSnapshot(bar, preferences) {
  const rawMetrics = Array.isArray(bar?.metrics) ? bar.metrics : [];
  const byKind = new Map(rawMetrics.map(item => [item.kind, item]));
  const metrics = preferences
    .filter(item => item.enabled)
    .map(item => byKind.get(item.kind))
    .filter(Boolean);
  const metricSamples = Object.fromEntries(
    rawMetrics.filter(item => typeof item.value === 'string').map(item => [item.kind, item.value])
  );
  return { ...bar, metrics, metricSamples };
}

module.exports = {
  DEFAULT_ENABLED,
  DEFAULT_ORDER,
  parseStripMetrics,
  stripPreferences,
  stripSnapshot,
};
