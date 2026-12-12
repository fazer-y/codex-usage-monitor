'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const test = require('node:test');
const { createMonitorBridge, monitorAddress } = require('../desktop/monitor-bridge');
const executable = path.join(__dirname, '../desktop/native/bin/Codex Usage Monitor.exe');

test('concurrent Codex clients share one monitor attachment and survive the first client leaving', {
  skip: process.platform !== 'win32' || !fs.existsSync(executable), timeout: 20000,
}, async t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-stdio-'));
  const counts = [];
  let notify;
  const detached = new Promise(resolve => { notify = resolve; });
  const bridge = createMonitorBridge({ address: monitorAddress(userData), getSnapshot: async () => ({ status: 'ready' }),
    onConnectionsChanged: count => { counts.push(count); if (!count) notify(); } });
  await bridge.listen();
  const clients = [];
  t.after(() => {
    for (const child of clients) child.kill();
    bridge.close();
    assert.match(path.basename(userData), /^cum-stdio-/);
    fs.rmSync(userData, { recursive: true, force: true });
  });
  async function start() {
    const child = spawn(executable, ['--mcp'], { windowsHide: true, env: { ...process.env,
      CODEX_USAGE_MONITOR_USER_DATA: userData, CODEX_USAGE_MONITOR_NODE: process.execPath } });
    clients.push(child);
    const input = readline.createInterface({ input: child.stdout });
    const send = data => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
    async function call(id, method, params) {
      const line = once(input, 'line');
      send({ id, method, params });
      const message = JSON.parse((await line)[0]);
      assert.equal(message.id, id);
      assert.equal(message.error, undefined);
      return message.result;
    }
    await call(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
    send({ method: 'notifications/initialized' });
    assert.equal((await call(2, 'tools/call', { name: 'get_usage', arguments: {} })).structuredContent.status, 'ready');
    return { call, async close() {
      const done = once(child, 'exit');
      child.stdin.end();
      assert.equal((await done)[0], 0);
    } };
  }
  const first = await start();
  const rest = await Promise.all([start(), start(), start()]);
  assert.deepEqual(counts, [1]);
  await first.close();
  await Promise.all(rest.map(async client => {
    const resource = (await client.call(3, 'resources/list', {})).resources[0];
    const page = (await client.call(4, 'resources/read', { uri: resource.uri })).contents[0].text;
    assert.match(page, /<!doctype html>/i);
    assert.equal((await client.call(5, 'tools/call', { name: 'get_usage' })).structuredContent.status, 'ready');
    await client.close();
  }));
  await detached;
  assert.deepEqual(counts, [1, 0]);
});

test('native launcher forwards small MCP frames immediately and exits on stdin EOF', {
  skip: process.platform !== 'win32' || !fs.existsSync(executable), timeout: 15000,
}, async t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-stdio-'));
  const bridge = createMonitorBridge({ address: monitorAddress(userData), getSnapshot: async () => ({ status: 'ready', title: 'Fixture conversation' }) });
  await bridge.listen();
  const child = spawn(executable, ['--mcp'], { windowsHide: true, env: { ...process.env,
    CODEX_USAGE_MONITOR_USER_DATA: userData, CODEX_USAGE_MONITOR_NODE: process.execPath } });
  t.after(() => { child.kill(); bridge.close(); assert.match(path.basename(userData), /^cum-stdio-/); fs.rmSync(userData, { recursive: true, force: true }); });
  let error = '';
  child.stderr.on('data', data => { error += data; });
  const lines = readline.createInterface({ input: child.stdout });
  const send = value => child.stdin.write(JSON.stringify(value) + '\n');
  let response = once(lines, 'line');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } } });
  assert.equal(JSON.parse((await response)[0]).id, 1, error);
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  response = once(lines, 'line');
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_usage', arguments: {} } });
  assert.equal(JSON.parse((await response)[0]).result.structuredContent.title, 'Fixture conversation', error);
  const exited = once(child, 'exit');
  child.stdin.end();
  assert.equal((await exited)[0], 0, error);
});
