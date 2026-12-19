'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');
const readline = require('node:readline');
const test = require('node:test');

const { createMcpServer, SERVER_INFO } = require('../desktop/mcp-server');

function sendAndCollect(input, output, messages) {
  const responses = [];
  const rl = readline.createInterface({ input: output });
  rl.on('line', line => {
    if (line.trim()) responses.push(JSON.parse(line));
  });
  for (const msg of messages) {
    input.write((typeof msg === 'string' ? msg : JSON.stringify(msg)) + '\n');
  }
  return new Promise(resolve => {
    setTimeout(() => {
      rl.close();
      resolve(responses);
    }, 40);
  });
}

test('MCP server handles JSON-RPC 2.0 handshake, notifications, tools/list, tools/call, and errors', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const receivedTitles = [];
  let autostartCalled = 0;

  const server = createMcpServer({
    input,
    output,
    autoStart: true,
    spawnStrip: () => { autostartCalled++; },
    store: {
      read(windowTitle) {
        receivedTitles.push(windowTitle);
        if (windowTitle === 'Idle — Claude') return null;
        return {
          id: 'sess-42',
          title: 'MCP Integration',
          kind: 'code',
          projectName: 'codex-usage-monitor',
          stats: {
            model: 'claude-sonnet-4-6',
            measuredCalls: 6,
            promptTokens: 42000,
            cachedTokens: 35000,
            outputTokens: 3100,
            hitRate: 0.833,
            costUsd: 0.19,
          },
        };
      },
      getHealth() {
        return { roots: [{ path: 'C:\\mock', exists: true }], sessionCount: 1, lastActivityAt: '2026-12-19T08:00:00.000Z' };
      },
      close() {},
    },
    readQuota: () => ({ fiveHour: 4, sevenDay: 22, updatedAt: '2026-12-19T08:00:00.000Z' }),
  });

  assert.equal(autostartCalled, 1);
  assert.equal(server.startedStrip, true);

  const responses = await sendAndCollect(input, output, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_claude_usage', arguments: { windowTitle: 'MCP Integration — Claude' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_claude_usage', arguments: { windowTitle: 'Idle — Claude' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_plan_quota', arguments: {} } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nonexistent_tool', arguments: {} } },
    { jsonrpc: '2.0', id: 8, method: 'unknown/method' },
    '{broken-json',
  ]);
  server.close();

  // Notification must NOT emit a response => 9 responses for 10 lines
  assert.equal(responses.length, 9);

  const byId = id => responses.find(r => r.id === id);

  assert.deepEqual(byId(1).result.serverInfo, SERVER_INFO);
  assert.equal(byId(1).result.protocolVersion, '2024-11-05');
  assert.deepEqual(byId(1).result.capabilities, { tools: {} });

  assert.deepEqual(byId(2).result, {});

  const tools = byId(3).result.tools;
  assert.deepEqual(tools.map(t => t.name), ['get_claude_usage', 'get_plan_quota']);
  assert.ok(tools.every(t => t.annotations.readOnlyHint === true));

  // Active session usage call
  const usage1 = JSON.parse(byId(4).result.content[0].text);
  assert.equal(usage1.mode, 'session');
  assert.equal(usage1.activeSession.id, 'sess-42');
  assert.equal(usage1.quota.sevenDay, 22);
  assert.equal(receivedTitles[0], 'MCP Integration — Claude');

  // Quota-only fallback when no local session matches
  const usage2 = JSON.parse(byId(5).result.content[0].text);
  assert.equal(usage2.mode, 'quota-only');
  assert.equal(usage2.activeSession, null);
  assert.equal(usage2.quota.fiveHour, 4);

  // Plan quota tool
  const quotaRes = JSON.parse(byId(6).result.content[0].text);
  assert.equal(quotaRes.available, true);
  assert.equal(quotaRes.quota.sevenDay, 22);

  // Error handling
  assert.equal(byId(7).error.code, -32602);
  assert.equal(byId(8).error.code, -32601);
  assert.equal(responses.at(-1).error.code, -32700);
});

test('MCP server respects CLAUDE_MONITOR_NO_AUTOSTART=1 over real stdio child process', async () => {
  const script = path.resolve(__dirname, '..', 'desktop', 'mcp-server.js');
  const child = spawn(process.execPath, [script], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, CLAUDE_MONITOR_NO_AUTOSTART: '1' },
  });

  const responses = [];
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', line => {
    if (line.trim()) responses.push(JSON.parse(line));
  });

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_plan_quota', arguments: {} } }) + '\n');
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.once('close', resolve);
  });
  rl.close();

  assert.equal(exitCode, 0);
  assert.equal(responses.length, 3);
  assert.equal(responses[0].result.serverInfo.name, 'claude-usage-monitor');
  assert.deepEqual(responses[1].result.tools.map(t => t.name), ['get_claude_usage', 'get_plan_quota']);
  const quotaPayload = JSON.parse(responses[2].result.content[0].text);
  assert.equal(typeof quotaPayload.available, 'boolean');
});
