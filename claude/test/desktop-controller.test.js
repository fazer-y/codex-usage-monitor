'use strict';

const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');

const { createController } = require('../desktop/native-main');
const { observeClaudeWindow } = require('../desktop/window-observer');
const { writeRuntimeMetadata, cleanRuntimeMetadata } = require('../desktop/run');
const { FOLDED_WIDTH, STRIP_WIDTH, TITLEBAR_RIGHT } = require('../desktop/docking');
const { parseStripMetrics } = require('../desktop/strip-preferences');

test('controller follows focus, shows quota-only mode when idle, handles openTerminal and persistence', t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-monitor-ctrl-'));
  const stateFile = path.join(userData, 'window-state.json');
  const appSettings = path.join(userData, 'claude-config.json');
  const events = [];
  let onWindow;
  let closedStore = false;
  let closedObserver = false;
  let exited = false;
  let terminalOpened = 0;

  const store = {
    read(title) {
      if (title === 'Claude') return null;
      return {
        id: 'sess-' + title,
        title,
        kind: 'code',
        projectName: 'demo-repo',
        stats: {
          model: 'claude-sonnet-4-6',
          effort: 'high',
          measuredCalls: 3,
          tokensPerSecond: 58.2,
          hitRate: 0.85,
          lastPromptTokens: 12000,
          promptTokens: 30000,
          outputTokens: 2400,
          costUsd: 0.14,
          turns: 2,
          tools: 4,
        },
      };
    },
    release() {},
    close() { closedStore = true; },
  };

  const controller = createController({
    store,
    readQuota: () => ({ fiveHour: 0, sevenDay: 22, updatedAt: '2026-12-19T08:00:00.000Z' }),
    userData,
    appSettings,
    openTerminal: () => { terminalOpened++; },
    send: (event, done) => { events.push(event); done?.(); },
    exit: () => { exited = true; },
    observe: onChange => { onWindow = onChange; return { close: () => { closedObserver = true; } }; },
    readIntervalMs: 60_000,
  });
  t.after(() => { controller.close(); fs.rmSync(userData, { recursive: true, force: true }); });

  const workArea = { x: 0, y: 0, width: 1600, height: 900 };
  const host = { ...workArea, found: true, active: true, scale: 1, handle: '854872', foregroundPid: 2, title: 'Claude' };
  const last = name => events.findLast(item => item.event === name)?.data;

  controller.receive({ method: 'ready', data: { pid: 1, scale: 1, locale: 'en-US', systemDark: true, workArea } });
  onWindow(host);

  // Regular Claude Chat / fresh install => graceful quota-only mode
  assert.equal(last('window').visible, true);
  assert.equal(last('snapshot').status, 'quota');
  assert.equal(last('snapshot').title, 'Claude');
  assert.deepEqual(last('snapshot').metrics.map(m => [m.kind, m.value]), [['quota5h', '0%'], ['quota7d', '22%']]);
  assert.equal(last('snapshot').details.conversationTitle, 'Claude Plan Quota');
  assert.match(last('snapshot').details.subtitle, /No active local Code\/Cowork session/);

  // Switching to an active Code session caption
  onWindow({ ...host, title: 'Fix tests — Claude' });
  assert.equal(last('snapshot').status, 'ready');
  assert.equal(last('snapshot').title, 'Sonnet 4.6');
  assert.equal(last('snapshot').effort, 'High');
  assert.equal(last('snapshot').details.conversationTitle, 'Fix tests — Claude');

  // Open Unified Terminal command
  controller.receive({ method: 'openTerminal' });
  assert.equal(terminalOpened, 1);

  // Narrow resize clamps to STRIP_WIDTH
  const wideWidth = last('window').bounds.width;
  onWindow({ ...host, width: 1050, title: 'Fix tests — Claude' });
  assert.equal(last('window').bounds.width, STRIP_WIDTH);
  assert.ok(wideWidth > STRIP_WIDTH);

  // Fold / unfold
  controller.receive({ method: 'folded', value: true });
  assert.equal(last('window').bounds.width, FOLDED_WIDTH);
  assert.equal(last('window').bounds.x + last('window').bounds.width, host.x + 1050 - TITLEBAR_RIGHT);
  controller.receive({ method: 'folded', value: false });
  assert.equal(last('window').folded, false);

  // Unpin (detach) and persist state
  controller.receive({ method: 'docked', value: false });
  assert.equal(last('window').docked, false);
  const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(persisted.docked, false);

  // External preference update (e.g. from Unified Terminal PUT /api/harnesses/claude/strip-preferences)
  const custom = parseStripMetrics('default').map(item => ({
    ...item,
    enabled: item.kind === 'cost' || item.kind === 'quota7d',
  }));
  const futureTime = new Date(Date.now() + 5000);
  fs.writeFileSync(stateFile, JSON.stringify({ ...persisted, stripMetrics: custom }));
  fs.utimesSync(stateFile, futureTime, futureTime);
  controller.receive({ method: 'refresh' });
  assert.deepEqual(last('snapshot').metrics.map(m => m.kind), ['quota7d', 'cost']);

  // Theme override from Claude config
  fs.writeFileSync(appSettings, JSON.stringify({ theme: 'light' }));
  controller.receive({ method: 'refresh' });
  assert.equal(last('theme').colors.surface, '#ffffff');

  controller.close();
  assert.equal(closedStore && closedObserver && exited, true);
});

test('window observer parses JSON lines, handles bad JSON, and retries with backoff', async t => {
  const spawns = [];
  const states = [];
  const errors = [];

  function makeFakeChild() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    spawns.push(child);
    return child;
  }

  const observer = observeClaudeWindow(
    state => states.push(state),
    err => errors.push(err.message),
    { start: () => makeFakeChild(), retryMs: 25, maxRetryMs: 100 }
  );
  t.after(() => observer.close());

  assert.equal(spawns.length, 1);
  spawns[0].stdout.write('{"found":true,"title":"Claude","x":10,"y":20,"width":1405,"height":931}\n');
  spawns[0].stdout.write('not-valid-json\n');
  spawns[0].stderr.write('transient warning\n');
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(states.length, 1);
  assert.equal(states[0].found, true);
  assert.equal(states[0].width, 1405);
  assert.ok(errors.some(m => m.includes('transient warning')));

  // Simulate unexpected exit -> emits unavailable and restarts via backoff
  spawns[0].emit('close', 1);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(spawns.length, 2);
  assert.equal(states.at(-1).found, false);
  assert.equal(states.at(-1).unavailable, true);

  spawns[1].stdout.write('{"found":true,"title":"Recovered — Claude"}\n');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(states.at(-1).title, 'Recovered — Claude');

  observer.close();
  assert.equal(spawns[1].killed, true);
});

test('runtime metadata writes atomically and only cleans matching PID ownership', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-runtime-meta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtimeFile = path.join(dir, 'runtime.json');

  assert.equal(writeRuntimeMetadata(runtimeFile, {
    pid: 4242,
    controllerPid: process.pid,
    startedAt: '2026-12-19T08:00:00.000Z',
    exePath: 'C:\\mock\\Claude Usage Monitor.exe',
  }), true);
  const parsed = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  assert.equal(parsed.pid, 4242);

  // Mismatched PID must NOT delete another instance's runtime.json
  cleanRuntimeMetadata(runtimeFile, 9999);
  assert.equal(fs.existsSync(runtimeFile), true);

  // Matching PID cleanly removes runtime.json
  cleanRuntimeMetadata(runtimeFile, 4242);
  assert.equal(fs.existsSync(runtimeFile), false);
});
