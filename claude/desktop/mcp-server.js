'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { readPlanQuotaFallback } = require('./native-main');
const pkg = require('../package.json');

const SERVER_INFO = Object.freeze({
  name: 'claude-usage-monitor',
  version: pkg.version || '0.1.0',
});

const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

const TOOLS = Object.freeze([
  {
    name: 'get_claude_usage',
    description: 'Read current local Claude Code/Cowork session token usage, cache hit rate, estimated cost, data health, and account plan quota (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        windowTitle: {
          type: 'string',
          description: 'Optional Claude Desktop window title used to match a specific active local session.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_plan_quota',
    description: 'Read latest Claude account plan quota utilization (5-hour, 7-day, and model buckets) from local plan-usage-history.json (read-only).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
]);

function loadDefaultStore() {
  try {
    const { SessionStore } = require('../lib/session-store');
    return new SessionStore();
  } catch {
    return {
      read() { return null; },
      getHealth() { return { roots: [], sessionCount: 0, lastActivityAt: null }; },
      close() {},
    };
  }
}

function loadDefaultQuotaReader() {
  try {
    const quotaModule = require('../lib/quota');
    const reader = quotaModule.readPlanQuota || quotaModule.readLatestQuota || quotaModule.readQuota || quotaModule.loadQuota;
    if (typeof reader === 'function') {
      return () => {
        try { return reader(); } catch { return null; }
      };
    }
  } catch {}
  return () => readPlanQuotaFallback();
}

function defaultSpawnStrip() {
  const runScript = path.join(__dirname, 'run.js');
  if (!fs.existsSync(runScript)) return null;
  const child = spawn(process.execPath, [runScript, '--background'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child;
}

function createMcpServer({
  input = process.stdin,
  output = process.stdout,
  store,
  readQuota,
  autoStart = process.env.CLAUDE_MONITOR_NO_AUTOSTART !== '1',
  spawnStrip = defaultSpawnStrip,
} = {}) {
  const sessionStore = store || loadDefaultStore();
  const quotaReader = readQuota || loadDefaultQuotaReader();
  let closed = false;
  let startedStrip = false;

  if (autoStart) {
    try {
      spawnStrip();
      startedStrip = true;
    } catch (error) {
      process.stderr.write('claude-usage-monitor mcp autostart warning: ' + (error?.message || error) + '\n');
    }
  }

  function send(message) {
    if (closed || !output.writable) return;
    output.write(JSON.stringify(message) + '\n');
  }

  function sendResult(id, result) {
    send({ jsonrpc: '2.0', id, result });
  }

  function sendError(id, code, message, data) {
    const error = data === undefined ? { code, message } : { code, message, data };
    send({ jsonrpc: '2.0', id, error });
  }

  function safeQuota() {
    try {
      return quotaReader ? quotaReader() : null;
    } catch {
      return null;
    }
  }

  function handleToolCall(params) {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

    if (name === 'get_claude_usage') {
      const windowTitle = typeof args.windowTitle === 'string' ? args.windowTitle : undefined;
      let session = null;
      let health = null;
      let warning = null;
      try {
        session = sessionStore.read(windowTitle);
      } catch (error) {
        warning = error?.message || String(error);
      }
      try {
        health = typeof sessionStore.getHealth === 'function' ? sessionStore.getHealth() : null;
      } catch {}
      const quota = session?.quota || session?.stats?.quota || safeQuota();
      const activeSession = session && !session.quotaOnly ? session : null;
      const payload = {
        activeSession,
        quota: quota || null,
        health,
        mode: activeSession ? 'session' : quota ? 'quota-only' : 'idle',
        ...(warning ? { warning } : {}),
        generatedAt: new Date().toISOString(),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError: false,
      };
    }

    if (name === 'get_plan_quota') {
      const quota = safeQuota();
      const payload = {
        available: Boolean(quota),
        quota: quota || null,
        generatedAt: new Date().toISOString(),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError: false,
      };
    }

    return null;
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      sendError(null, -32600, 'Invalid Request');
      return;
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    const id = hasId ? message.id : null;
    const method = message.method;

    if (typeof method !== 'string') {
      if (hasId) sendError(id, -32600, 'Invalid Request');
      return;
    }

    // Notifications carry no id and must not receive a JSON-RPC response.
    if (!hasId) {
      if (method === 'notifications/initialized' || method.startsWith('notifications/')) return;
      return;
    }

    if (method === 'initialize') {
      const requested = typeof message.params?.protocolVersion === 'string'
        ? message.params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      sendResult(id, {
        protocolVersion: requested,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = message.params?.name;
      if (typeof toolName !== 'string' || !toolName) {
        sendError(id, -32602, 'Invalid params: tool name is required.');
        return;
      }
      const result = handleToolCall(message.params);
      if (!result) {
        sendError(id, -32602, 'Unknown tool: ' + toolName);
        return;
      }
      sendResult(id, result);
      return;
    }

    sendError(id, -32601, 'Method not found: ' + method);
  }

  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  lines.on('line', line => {
    if (closed || !line.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      sendError(null, -32700, 'Parse error');
      return;
    }
    handleMessage(parsed);
  });

  function close() {
    if (closed) return;
    closed = true;
    lines.close();
    try { sessionStore.close?.(); } catch {}
  }

  input.once('end', close);
  input.once('close', close);

  return {
    close,
    handleMessage,
    startedStrip,
    tools: TOOLS,
  };
}

if (require.main === module) {
  const server = createMcpServer();
  process.once('SIGINT', () => server.close());
  process.once('SIGTERM', () => server.close());
}

module.exports = { createMcpServer, SERVER_INFO, TOOLS };
