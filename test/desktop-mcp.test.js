'use strict';

const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer, createMonitorConnection } = require('../desktop/mcp-server');
const { monitorAddress, createMonitorBridge, connectMonitor } = require('../desktop/monitor-bridge');

test('startup retries and unexpected disconnects recover once, explicit quit stays closed', async t => {
  const address = monitorAddress(path.join(os.tmpdir(), 'cum-recovery-' + process.pid));
  let starts = 0;
  const events = new EventEmitter();
  let bridge;
  const manager = createMonitorConnection({ address, delays: [5, 10, 20], startupMs: 1000, launch() {
    if (++starts === 1) throw new Error('Initial launch failed');
    bridge = createMonitorBridge({ address, getSnapshot: async () => ({ status: 'ready' }),
      onConnectionsChanged: count => { if (count) events.emit('ready'); } });
    bridge.listen().catch(error => events.emit('error', error));
  } });
  t.after(() => { manager.closeConnection(); bridge?.close(); });
  const next = () => once(events, 'ready', { signal: AbortSignal.timeout(3000) });
  const hold = setTimeout(() => {}, 5000);
  t.after(() => clearTimeout(hold));
  const ready = next();
  await assert.rejects(manager.getConnection(), /Initial launch failed/);
  await ready;
  const a = await manager.getConnection();
  assert.equal(starts, 2);
  const recovered = next();
  bridge.close();
  assert.equal(await a.disconnected, false);
  await recovered;
  const [b, c] = await Promise.all([manager.getConnection(), manager.getConnection()]);
  assert.strictEqual(b, c);
  assert.equal((await b.request('snapshot')).status, 'ready');
  bridge.close(true);
  bridge = null;
  assert.equal(await b.disconnected, true);
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(starts, 3);
});

test('MCP initializes, lists its read-only tool, and returns live usage through the SDK', async t => {
  let snapshot = { status: 'ready', title: 'GPT-6.1 Sol', metrics: [{ kind: 'speed', value: '35.0 token/s' }] };
  let starts = 0;
  let closed = 0;
  const server = createMcpServer({ getConnection: async () => { starts++; return { request: async () => snapshot }; }, onClose: () => closed++ });
  const client = new Client({ name: 'usage-monitor-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(() => { client.close(); server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  assert.equal(starts, 1);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 3);
  assert.equal(tools[0].name, 'get_usage');
  assert.equal(tools[0].annotations.readOnlyHint, true);
  const [resource] = (await client.listResources()).resources;
  const open = tools.find(t => t.name === 'open_usage_dashboard');
  assert.deepEqual(open._meta['openai/ui'].entrypoints, [{ type: 'global' }]);
  assert.equal(open._meta.ui.resourceUri, resource.uri);
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
  assert.ok(tools.slice(1).every(t => t._meta.ui.visibility.join() === 'app'));
  const response = await client.readResource({ uri: resource.uri });
  const html = response.contents[0].text;
  assert.ok(html.includes("version: '" + require('../package.json').version + "'"));
  assert.doesNotMatch(html, /__APP_VERSION__/);
  assert.match(html, /ui\/initialize/);
  assert.match(html, /usage_history/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new (require('node:vm').Script)(script));
  assert.match(script, /const UsageCalendar =/);
  assert.match(html, /\.usage-calendar\s*\{/);
  assert.match(html, /id="group-agents"/);
  assert.doesNotMatch(html, /<(script|link)[^>]+(?:src|href)=/i);
  assert.deepEqual((await client.callTool({ name: open.name, arguments: {} })).structuredContent, { view: 'usage' });
  await assert.rejects(client.readResource({ uri: 'ui://other/page' }), /Unknown UI resource/);
  assert.deepEqual((await client.listResourceTemplates()).resourceTemplates, []);
  assert.deepEqual((await client.callTool({ name: 'get_usage', arguments: {} })).structuredContent, snapshot);
  snapshot = { ...snapshot, title: 'GPT-6 Luna', metrics: [] };
  assert.deepEqual((await client.callTool({ name: 'get_usage', arguments: {} })).structuredContent, snapshot);
  await assert.rejects(client.callTool({ name: 'unknown', arguments: {} }), /Unknown usage tool/);
  await client.close();
  assert.equal(closed, 1);
});

test('local bridge shares fresh snapshots and tracks independent MCP connections', async t => {
  const address = monitorAddress(path.join(os.tmpdir(), 'usage-monitor-test-' + process.pid + '-' + Date.now()));
  const events = new EventEmitter();
  const counts = [];
  let snapshot = { status: 'ready', title: 'First conversation' };
  const bridge = createMonitorBridge({ address, getSnapshot: async () => snapshot,
    onConnectionsChanged: count => { counts.push(count); events.emit('count', count); } });
  await bridge.listen();
  t.after(() => bridge.close());
  const first = await connectMonitor(address);
  const second = await connectMonitor(address);
  t.after(() => { first.close(); second.close(); });
  assert.deepEqual(await first.request('attach'), snapshot);
  await first.request('attach');
  await second.request('attach');
  assert.deepEqual(counts, [1, 2]);
  snapshot = { status: 'ready', title: 'Second conversation' };
  assert.deepEqual(await first.request('snapshot'), snapshot);
  await assert.rejects(first.request('unknown'), /Unknown bridge request/);
  const firstClosed = once(events, 'count');
  first.close();
  assert.deepEqual(await firstClosed, [1]);
  assert.deepEqual(await second.request('snapshot'), snapshot);
  const secondClosed = once(events, 'count');
  second.close();
  assert.deepEqual(await secondClosed, [0]);
  assert.deepEqual(counts, [1, 2, 1, 0]);
});

test('Windows bridge addresses share the user profile without exposing its path', () => {
  const first = monitorAddress('./Example/Profile/Codex Usage Monitor', 'win32');
  const second = monitorAddress('./example/profile/codex usage monitor', 'win32');
  assert.equal(first, second);
  assert.ok(first.startsWith('\\\\.\\pipe\\codex-usage-monitor-'));
  assert.doesNotMatch(first, /Example|AppData/);
});

test('a missing monitor rejects connection without an unhandled stream error', async () => {
  const address = monitorAddress(path.join(os.tmpdir(), 'missing-monitor-' + process.pid + '-' + Date.now()));
  await assert.rejects(connectMonitor(address), /ENOENT|ECONNREFUSED/);
  await new Promise(resolve => setImmediate(resolve));
});
