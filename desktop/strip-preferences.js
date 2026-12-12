'use strict';

const { metricLabels } = require('./i18n');

const DEFAULT_ENABLED = ['speed', 'cache', 'turnCache', 'context', 'tokens', 'steps', 'turns',
  'tools', 'elapsed', 'ttft', 'output', 'cost'];
const DEFAULT_ORDER = [...DEFAULT_ENABLED, 'remaining', 'compactions', 'quota5h', 'quota7d'];

function parseStripMetrics(value) {
  if (value === 'default') return DEFAULT_ORDER.map(kind => ({ kind, enabled: DEFAULT_ENABLED.includes(kind) }));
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
    items: metrics.map(({ kind, enabled }) => ({ kind, label: labels[kind], enabled,
      defaultEnabled: DEFAULT_ENABLED.includes(kind) })),
    defaultOrder: [...DEFAULT_ORDER],
  };
}

function stripSnapshot(view, preferences) {
  if (view.status !== 'ready') return view;
  const byKind = new Map(view.metrics.map(item => [item.kind, item]));
  const metrics = preferences.filter(item => item.enabled).map(item => byKind.get(item.kind)).filter(Boolean);
  const metricSamples = Object.fromEntries(view.metrics.filter(item => typeof item.value === 'string')
    .map(item => [item.kind, item.value]));
  return { ...view, metrics, metricSamples };
}

module.exports = { parseStripMetrics, stripPreferences, stripSnapshot };
