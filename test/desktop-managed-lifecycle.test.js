'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createManagedLifecycle } = require('../desktop/managed-lifecycle');
const { observeCodexWindow } = require('../desktop/window-observer');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');

test('cold starts allow time for the desktop to appear, later exits keep the short grace period', () => {
  const timers = new Set();
  const lifecycle = createManagedLifecycle(() => assert.fail('Unexpected exit'), {
    managed: true, schedule: (_, ms) => { timers.add(ms); return ms; }, cancel: ms => timers.delete(ms),
  });
  lifecycle.setHostPresent(false);
  lifecycle.setConnections(1);
  assert.deepEqual([...timers], [30000]);
  lifecycle.setHostPresent(true);
  assert.equal(timers.size, 0);
  lifecycle.setHostPresent(false);
  assert.deepEqual([...timers], [2000]);
  lifecycle.close();
  assert.equal(timers.size, 0);
});

test('a crashed window observer is replaced and shutdown cancels further launches', async t => {
  const events = new EventEmitter();
  const hosts = [];
  let child;
  let starts = 0;
  const observer = observeCodexWindow(host => hosts.push(host), () => {}, { retryMs: 5, start() {
    starts++;
    child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
      stderr: new PassThrough(), kill() { this.emit('close', 0); } });
    events.emit('started');
    return child;
  } });
  t.after(() => observer.close());
  const replacement = once(events, 'started', { signal: AbortSignal.timeout(1000) });
  child.emit('close', 1);
  await replacement;
  child.stdout.write('{"found":true,"pid":12}\n');
  assert.deepEqual(hosts, [{ found: false, unavailable: true }, { found: true, pid: 12 }]);
  observer.close();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(starts, 2);
});

function harness(managed) {
  const timers = new Map();
  let next = 0;
  let exits = 0;
  const lifecycle = createManagedLifecycle(() => exits++, { managed,
    schedule: (callback, delay) => { assert.equal(delay, 2000); timers.set(++next, callback); return next; },
    cancel: id => timers.delete(id),
  });
  return { lifecycle, timers, exits: () => exits, fire() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()); } };
}

test('managed strips exit after Codex disappears and cancel exit when the host returns', () => {
  const h = harness(true);
  h.lifecycle.setHostPresent(true);
  assert.equal(h.timers.size, 0);
  h.lifecycle.setHostPresent(false);
  h.lifecycle.setHostPresent(false);
  assert.equal(h.timers.size, 1);
  h.lifecycle.setHostPresent(true);
  assert.equal(h.timers.size, 0);
  h.lifecycle.setHostPresent(false);
  h.fire();
  assert.equal(h.exits(), 1);
  h.lifecycle.close();
});

test('temporary MCP discovery connections retain the strip while Codex is open', () => {
  const h = harness(false);
  h.lifecycle.setHostPresent(true);
  h.lifecycle.setConnections(2);
  h.lifecycle.setConnections(1);
  assert.equal(h.timers.size, 0);
  h.lifecycle.setConnections(0);
  assert.equal(h.timers.size, 0);
  h.lifecycle.setConnections(1);
  assert.equal(h.timers.size, 0);
  h.lifecycle.setConnections(0);
  h.lifecycle.setHostPresent(false);
  h.fire();
  assert.equal(h.exits(), 1);
  h.lifecycle.close();
});

test('disconnected MCP startup exits when host detection has not completed', () => {
  const h = harness(false);
  h.lifecycle.setConnections(1);
  h.lifecycle.setConnections(0);
  assert.equal(h.timers.size, 1);
  h.lifecycle.setHostPresent(true);
  assert.equal(h.timers.size, 0);
  h.lifecycle.close();
});

test('standalone use retains its window and shutdown cancels pending lifecycle timers', () => {
  const h = harness(false);
  h.lifecycle.setHostPresent(false);
  h.lifecycle.setConnections(0);
  assert.equal(h.timers.size, 0);
  h.lifecycle.setManaged();
  assert.equal(h.timers.size, 1);
  h.lifecycle.close();
  assert.equal(h.timers.size, 0);
  h.fire();
  assert.equal(h.exits(), 0);
});
