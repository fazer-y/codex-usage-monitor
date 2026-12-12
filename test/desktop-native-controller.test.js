'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createNativeController } = require('../desktop/native-main');
const { themeFromConfig } = require('../desktop/theme');
const { FOLDED_WIDTH, STRIP_HEIGHT, STRIP_MAX_WIDTH } = require('../desktop/docking');
const { summarizeSessionFile } = require('./helpers/session-summary');

async function harness(t, saved = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-native-'));
  fs.writeFileSync(path.join(root, 'window-state.json'), JSON.stringify(saved));
  let observe, changed, bridgeOptions, reads = 0, flushed = 0, clock = 100000;
  let locale = 'en';
  let snapshot = { status: 'waiting', reason: 'noSessions', summary: null, selection: { mode: 'activity' } };
  const events = [];
  const hostPids = [];
  const controller = createNativeController({ userData: root, send: value => events.push(value), now: () => clock,
    service: { codexHome: root, getSnapshot: async () => { reads++; return snapshot; },
      start: fn => { changed = fn; }, setHostPid: pid => hostPids.push(pid), close: async () => { flushed++; } },
    theme: { forView: () => themeFromConfig({}, false, locale) },
    pricingFactory: () => ({ load: async () => {}, refresh: async () => ({ updated: false }), close() {} }),
    observerFactory: callback => { observe = callback; return { close() {} }; },
    bridgeFactory: options => { bridgeOptions = options; return { listen: async () => {}, close() {} }; },
  });
  t.after(async () => { await controller.close(); assert.match(path.basename(root), /^cum-native-/); fs.rmSync(root, { recursive: true, force: true }); });
  await controller.receive({ method: 'ready', data: { pid: 999, scale: 1, workArea: { x: 0, y: 0, width: 3000, height: 1600 }, locale: 'en' } });
  return { controller, events, hostPids, host: value => observe(value), command: (method, value) => controller.receive({ method, value }),
    state: () => events.findLast(value => value.event === 'window').data,
    last: name => events.findLast(value => value.event === name).data,
    changeLocale: value => { locale = value; return controller.refresh(); },
    preferences: () => JSON.parse(fs.readFileSync(path.join(root, 'window-state.json'), 'utf8')),
    counters: () => ({ reads, flushed }), advance: value => { clock += value; },
    update: async value => { snapshot = value; await changed(); }, bridge: () => bridgeOptions };
}

const host = { found: true, pid: 123, x: 100, y: 100, width: 2400, height: 900, active: true,
  minimized: false, foregroundPid: 123, scale: 1, workArea: { x: 0, y: 0, width: 3000, height: 1600 } };

test('native controller folds, follows host movement, restores adaptive titlebar width', async t => {
  const app = await harness(t);
  app.host(host);
  await app.command('expanded', true);
  assert.equal(app.state().bounds.height, 284);
  await app.command('folded', true);
  assert.deepEqual(app.state().bounds, { x: 2360 - FOLDED_WIDTH, y: 104, width: FOLDED_WIDTH, height: STRIP_HEIGHT });
  assert.equal(app.state().expanded, false);
  app.host({ ...host, x: 200, y: 180, width: 940 });
  await app.command('folded', false);
  assert.deepEqual(app.state().bounds, { x: 540, y: 184, width: 460, height: STRIP_HEIGHT });
  assert.equal(app.preferences().folded, false);
});

test('native controller hides for minimized or inactive hosts and reveals without changing host', async t => {
  const app = await harness(t);
  app.host({ ...host, minimized: true }); assert.equal(app.state().visible, false);
  app.host({ ...host, active: false, foregroundPid: 456 }); assert.equal(app.state().visible, false);
  await app.command('show'); assert.equal(app.state().visible, true);
  app.advance(10001);
  app.host({ ...host, active: false, foregroundPid: 456 }); assert.equal(app.state().visible, false);
  app.host({ ...host, active: false, foregroundPid: 999 }); assert.equal(app.state().visible, true);
  assert.deepEqual(app.hostPids, [123]);
});

test('native controller converts physical monitor bounds with per-monitor scale', async t => {
  const app = await harness(t);
  app.host({ ...host, x: 200, y: 200, width: 2800, height: 1800, scale: 2,
    workArea: { x: 0, y: 0, width: 6000, height: 3200 } });
  assert.deepEqual(app.state().bounds, { x: 1060, y: 208, width: STRIP_MAX_WIDTH * 2, height: STRIP_HEIGHT * 2 });
  await app.command('folded', true); assert.equal(app.state().bounds.width, FOLDED_WIDTH * 2);
});

test('native controller retains floating position and caps the width of older saved layouts', async t => {
  const bounds = { x: 170, y: 220, width: 1024, height: 40 };
  const resized = { ...bounds, width: STRIP_MAX_WIDTH, height: STRIP_HEIGHT };
  const app = await harness(t, { version: 2, docked: false, folded: true, bounds });
  assert.deepEqual(app.state().bounds, { x: 170 + STRIP_MAX_WIDTH - FOLDED_WIDTH, y: 220, width: FOLDED_WIDTH, height: STRIP_HEIGHT });
  await app.command('show'); assert.deepEqual(app.state().bounds, resized);
  await app.command('folded', true); assert.deepEqual(app.preferences().bounds, resized);
});

test('native updates coalesce stable snapshots and expose the same view through MCP', async t => {
  const app = await harness(t);
  const before = app.events.filter(value => value.event === 'snapshot').length;
  await app.controller.refresh();
  assert.equal(app.events.filter(value => value.event === 'snapshot').length, before);
  const view = await app.bridge().getSnapshot();
  assert.equal(view.title, app.events.findLast(value => value.event === 'snapshot').data.title);
  await app.controller.close();
  assert.equal(app.counters().flushed, 1);
  assert.equal(app.events.at(-1).event, 'quit');
});

const kinds = ['speed', 'cache', 'turnCache', 'context', 'tokens', 'steps', 'turns', 'tools',
  'elapsed', 'ttft', 'output', 'cost', 'remaining', 'compactions', 'quota5h', 'quota7d'];
const defaults = kinds.map((kind, index) => ({ kind, enabled: index < 12 }));

test('strip choices apply from memory, persist across restarts and leave MCP and details intact', async t => {
  const bounds = { x: 170, y: 220, width: 600, height: STRIP_HEIGHT };
  const app = await harness(t, { version: 2, docked: false, bounds });
  const initial = app.last('preferences');
  assert.deepEqual(initial.defaultOrder, kinds);
  assert.deepEqual(initial.items.map(({ kind, enabled }) => ({ kind, enabled })), defaults);
  assert.ok(initial.items.every(item => item.enabled === item.defaultEnabled && item.label));
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures/session-basic.jsonl'));
  await app.update({ status: 'ready', summary });
  const original = app.last('snapshot');
  assert.deepEqual(original.metrics.map(item => item.kind), kinds.slice(0, 12));
  const custom = kinds.toReversed().map(kind => ({ kind, enabled: ['quota7d', 'turnCache', 'speed'].includes(kind) }));
  const before = app.counters();
  await app.command('preferences', custom);
  assert.deepEqual(app.counters(), before);
  const strip = app.last('snapshot');
  assert.deepEqual(strip.metrics.map(item => item.kind), ['quota7d', 'turnCache', 'speed']);
  assert.deepEqual(strip.rows, original.rows);
  assert.deepEqual(app.last('preferences').defaultOrder, kinds);
  const full = await app.bridge().getSnapshot();
  assert.deepEqual(full.metrics.map(item => item.kind).sort(), [...kinds].sort());
  assert.equal(full.metricSamples, undefined);
  assert.deepEqual(strip.metricSamples, Object.fromEntries(full.metrics.map(item => [item.kind, item.value])));
  const saved = app.preferences();
  assert.equal(saved.version, 2);
  assert.equal(saved.docked, false);
  assert.deepEqual(saved.bounds, bounds);
  assert.deepEqual(saved.stripMetrics, custom);
  await app.command('folded', true);
  const restarted = await harness(t, app.preferences());
  assert.equal(restarted.state().folded, true);
  await restarted.update({ status: 'ready', summary });
  assert.deepEqual(restarted.last('snapshot').metrics, strip.metrics);
  await restarted.command('preferences', 'default');
  assert.deepEqual(restarted.last('snapshot').metrics, original.metrics);
  assert.deepEqual(restarted.preferences().stripMetrics, defaults);
  assert.equal(restarted.state().folded, true);
});

test('invalid strip settings fall back at startup and malformed updates never overwrite valid choices', async t => {
  const app = await harness(t, { version: 2, docked: false, stripMetrics: [null] });
  assert.equal(app.state().docked, false);
  assert.deepEqual(app.last('preferences').items.map(item => item.kind), kinds);
  const onlyOne = kinds.map(kind => ({ kind, enabled: kind === 'output' }));
  await app.command('preferences', onlyOne);
  assert.deepEqual(app.preferences().stripMetrics, onlyOne);
  const count = app.events.length;
  for (const invalid of [null, {}, 'reset', [], defaults.slice(1), [...defaults, defaults[0]],
    defaults.with(0, null), defaults.with(1, defaults[0]), defaults.with(0, { kind: 'other', enabled: true }),
    defaults.with(0, { kind: 'speed', enabled: 'false' }), kinds.map(kind => ({ kind, enabled: false }))]) {
    await app.command('preferences', invalid);
  }
  assert.equal(app.events.length, count);
  assert.deepEqual(app.preferences().stripMetrics, onlyOne);
  assert.deepEqual(app.last('snapshot').metrics, []);
});

test('the customizer updates translated labels on locale changes and keeps the current order', async t => {
  const app = await harness(t);
  await app.command('preferences', defaults.toReversed());
  const english = app.last('preferences');
  const count = () => app.events.filter(value => value.event === 'preferences').length;
  assert.equal(count(), 2);
  await app.controller.refresh();
  assert.equal(count(), 2);
  await app.changeLocale('zh-TW');
  assert.equal(count(), 3);
  assert.deepEqual(app.last('preferences').items.map(item => item.kind), kinds.toReversed());
  assert.notEqual(app.last('preferences').items[0].label, english.items[0].label);
  const { labels } = app.last('theme');
  for (const key of ['customizeStrip', 'restoreDefaults', 'apply', 'cancel', 'moveUp', 'moveDown', 'customHint']) {
    assert.ok(labels[key] && labels[key] !== key);
  }
  assert.match(labels.enabledCount, /\{count\}/);
});

test('service heartbeats refresh quota countdowns only as the displayed minute changes', async t => {
  const app = await harness(t);
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures/session-basic.jsonl'));
  summary.currentTurn = null;
  summary.rateLimits = { primary: { windowMinutes: 300, resetsAt: 220, usedPercent: 10 } };
  await app.update({ status: 'ready', summary });
  const first = app.last('snapshot');
  app.advance(15000);
  await app.controller.refresh();
  assert.equal(app.last('snapshot'), first);
  app.advance(45000);
  await app.controller.refresh();
  assert.notDeepEqual(app.last('snapshot').rows, first.rows);
  assert.equal(app.last('snapshot').metricSamples.quota5h, '90%');
  app.advance(60000);
  await app.controller.refresh();
  assert.equal(app.last('snapshot').metricSamples.quota5h, 'Expired');
});

test('native history renders lazily, resets across conversations and clears away from chats', async t => {
  const app = await harness(t);
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures/session-basic.jsonl'));
  const selected = { status: 'ready', summary, selection: { mode: 'desktop', id: summary.sessionId } };
  app.host(host);
  await app.update(selected);
  const history = () => app.events.filter(value => value.event === 'history');
  assert.equal(history().length, 0);
  await app.command('expanded', true);
  assert.equal(history()[0].data.models.length, 2);
  assert.equal(history()[0].reset, true);
  await app.controller.refresh();
  assert.equal(history().length, 1);
  await app.update({ ...selected, selection: { mode: 'desktop', id: 'second' }, summary: { ...structuredClone(summary), sessionId: 'second' } });
  assert.equal(history().at(-1).reset, true);
  await app.update({ status: 'waiting', summary: null, selection: { mode: 'desktop', id: null } });
  assert.equal(app.state().visible, false);
  assert.equal(history().at(-1).data, null);
  await app.update(selected);
  assert.equal(app.state().visible, true);
});
