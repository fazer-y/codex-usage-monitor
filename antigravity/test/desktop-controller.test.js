'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createController } = require('../desktop/native-main');
const { FOLDED_WIDTH, STRIP_WIDTH } = require('../desktop/docking');
const { parseStripMetrics } = require('../desktop/strip-preferences');

test('the overlay follows focus and chats, folds to a handle, and closes its resources', t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-bar-controller-'));
  const events = [];
  const selections = [];
  let onWindow;
  let closedStore = false;
  let closedObserver = false;
  let exited = false;
  const store = {
    read: title => {
      selections.push(title);
      return title === 'Unknown' ? null : { title, stats: { model: title, tokensPerSecond: null } };
    },
    readId: id => id === 'exact-id' ? { title: 'Side conversation' } : null,
    release() {},
    close: () => { closedStore = true; },
  };
  const controller = createController({ store, userData, appSettings: path.join(userData, 'theme.json'),
    send: (event, done) => { events.push(event); done?.(); }, exit: () => { exited = true; },
    observe: onChange => { onWindow = onChange; return { close: () => { closedObserver = true; } }; } });
  t.after(() => { controller.close(); fs.rmSync(userData, { recursive: true, force: true }); });

  const workArea = { x: 0, y: 0, width: 1600, height: 900 };
  const host = { ...workArea, found: true, active: true, scale: 1, handle: '100', foregroundPid: 2, title: 'First' };
  const last = event => events.findLast(value => value.event === event).data;
  controller.receive({ method: 'ready', data: { pid: 1, scale: 1, locale: 'en-US', workArea } });
  onWindow(host);
  assert.equal(last('window').visible, true);
  assert.equal(last('snapshot').title, 'First');
  const wide = last('window').bounds.width;
  onWindow({ ...host, width: 1000 });
  assert.equal(last('window').bounds.width, STRIP_WIDTH);
  onWindow(host);
  assert.equal(last('window').bounds.width, wide);
  assert.ok(wide > STRIP_WIDTH);
  onWindow({ ...host, title: 'Second' });
  assert.equal(last('snapshot').title, 'Second');
  onWindow({ ...host, title: 'Unknown' });
  assert.equal(last('snapshot').title, 'Open a conversation');
  assert.equal(controller.details().conversationTitle, 'Second');
  assert.equal(controller.details('exact-id').conversationTitle, 'Side conversation');
  controller.receive({ method: 'folded', value: true });
  assert.equal(last('window').bounds.width, FOLDED_WIDTH);
  const beforeSwitch = selections.length;
  onWindow({ ...host, title: 'Third' });
  assert.equal(selections.slice(beforeSwitch).includes('Third'), false);
  controller.receive({ method: 'folded', value: false });
  assert.equal(last('snapshot').title, 'Third');
  onWindow({ ...host, title: 'Usage Monitor - Antigravi...' });
  assert.equal(last('window').visible, false);
  assert.equal(controller.details().conversationTitle, 'Third');
  onWindow({ ...host, title: 'Third', active: false });
  assert.equal(last('window').visible, false);
  controller.close();
  assert.equal(closedStore && closedObserver && exited, true);
});

test('the editor persists only valid choices, reorders live data and leaves sidebar metrics unfiltered', t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-strip-settings-'));
  const stateFile = path.join(userData, 'window-state.json');
  const appSettings = path.join(userData, 'theme.json');
  const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const defaults = parseStripMetrics('default');
  const custom = defaults.toReversed().map(({ kind }) => ({ kind, enabled: ['turnSteps', 'rate'].includes(kind) }));
  const workArea = { x: 0, y: 0, width: 1600, height: 900 };
  const host = { ...workArea, found: true, active: true, scale: 1, handle: '100', title: 'Active conversation' };
  let reads = 0;
  const store = {
    read(title) {
      reads++;
      if (title !== host.title) return null;
      this.current = 'active-id';
      return { title, stats: { model: 'Active model', tokensPerSecond: 81.2, turnSteps: 4, hitRate: 0.75 } };
    },
    readId(id) {
      if (id !== 'sidebar-id') return null;
      this.current = id;
      return { title: 'Sidebar conversation', stats: { model: 'Sidebar model', turnSteps: 7 } };
    },
    close() {}, release() {},
  };
  let controller;
  let onHost;
  let events;
  const last = name => events.findLast(item => item.event === name)?.data;
  function start(locale) {
    events = [];
    controller = createController({ store, userData, appSettings, send: event => events.push(event),
      observe: onChange => { onHost = onChange; return { close() {} }; } });
    controller.receive({ method: 'ready', data: { pid: 1, scale: 1, locale, workArea } });
    onHost(host);
  }
  t.after(() => { controller?.close(); fs.rmSync(userData, { recursive: true, force: true }); });
  fs.writeFileSync(stateFile, JSON.stringify({ stripMetrics: [{ kind: 'invalid', enabled: true }] }));
  start('zh-CN');
  assert.deepEqual(last('preferences').items.map(({ kind, enabled }) => ({ kind, enabled })), defaults);
  assert.deepEqual(last('snapshot').metrics.map(item => item.kind), ['rate', 'cache']);
  assert.equal(last('snapshot').metricSamples.turnSteps, '4');
  const original = controller.details();
  assert.equal(original.conversationId, 'active-id');
  assert.deepEqual(original.metrics.map(item => item.kind), ['rate', 'cache', 'turnSteps']);
  assert.equal(controller.details('sidebar-id').conversationId, 'sidebar-id');
  const before = reads;
  for (const id of ['missing-id', null, '', 1]) {
    const missing = controller.details(id);
    assert.equal(missing.conversationId, null);
    assert.deepEqual(missing.groups, []);
    assert.deepEqual(missing.metrics, []);
  }
  assert.equal(reads, before);
  const count = events.length;
  controller.receive({ method: 'preferences', value: custom.slice(1) });
  assert.equal(events.length, count);
  assert.equal(readState().stripMetrics[0].kind, 'invalid');
  controller.receive({ method: 'preferences', value: custom });
  assert.equal(reads, before);
  assert.equal(last('snapshot').title, 'Active model');
  assert.deepEqual(last('snapshot').metrics.map(item => item.value), ['4', '81 token/s']);
  assert.deepEqual(controller.details(), original);
  assert.deepEqual(readState().stripMetrics, custom);
  assert.ok(!fs.readFileSync(stateFile, 'utf8').includes('Active'));
  controller.receive({ method: 'docked', value: false });
  controller.receive({ method: 'folded', value: true });
  controller.close();

  start('zh-TW');
  assert.equal(last('window').docked, false);
  assert.equal(last('window').folded, true);
  assert.equal(last('preferences').items.find(item => item.kind === 'turnSteps').label, '本輪步數');
  assert.deepEqual(last('preferences').items.map(({ kind, enabled }) => ({ kind, enabled })), custom);
  controller.receive({ method: 'folded', value: false });
  assert.deepEqual(last('snapshot').metrics.map(item => item.kind), ['turnSteps', 'rate']);
  fs.writeFileSync(appSettings, JSON.stringify({ hubSurfaceBackgroundColor: '#101012' }));
  controller.receive({ method: 'refresh' });
  assert.equal(controller.details().dark, true);
  assert.equal(last('theme').colors.surface, '#101012');
  controller.receive({ method: 'preferences', value: 'default' });
  assert.deepEqual(readState().stripMetrics, defaults);
  assert.deepEqual(last('snapshot').metrics.map(item => item.kind), ['rate', 'cache']);
  assert.equal(readState().docked, false);
});
