'use strict';

const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, ListResourceTemplatesRequestSchema,
  McpError, ErrorCode } = require('@modelcontextprotocol/sdk/types.js');
const { monitorAddress, connectMonitor } = require('./monitor-bridge');
const { version } = require('../package.json');
const { dashboardTools, resource, renderDashboard, createReport } = require('./dashboard-service');

function createMcpServer({ getConnection, onClose = () => {}, reportFactory = createReport }) {
  const server = new Server({ name: 'codex-usage-monitor', version }, { capabilities: { tools: {}, resources: {} } });
  let report;
  server.oninitialized = () => { getConnection().catch(error => console.error('Monitor startup: ' + error.message)); };
  server.onclose = () => { report?.close(); onClose(); };
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [resource] }));
  server.setRequestHandler(ReadResourceRequestSchema, async request => {
    if (request.params.uri !== resource.uri) throw new McpError(ErrorCode.InvalidParams, 'Unknown UI resource.');
    return { contents: [{ ...resource, text: renderDashboard() }] };
  });
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: [] }));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
    name: 'get_usage', description: 'Read live statistics for the current Codex desktop conversation.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ...dashboardTools] }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    if (request.params.name === 'open_usage_dashboard') {
      return { content: [], structuredContent: { view: 'usage' } };
    }
    if (request.params.name === 'usage_history') {
      report ||= reportFactory();
      const args = request.params.arguments || {};
      if (Object.keys(args).some(key => key !== 'ids') || (args.ids !== undefined &&
        (!Array.isArray(args.ids) || args.ids.length < 1 || args.ids.length > 6 || args.ids.some(id => typeof id !== 'string')))) {
        throw new McpError(ErrorCode.InvalidParams, 'Expected up to six local conversation identifiers.');
      }
      return { content: [], structuredContent: await report.query(args.ids) };
    }
    if (request.params.name !== 'get_usage') throw new McpError(ErrorCode.InvalidParams, 'Unknown usage tool.');
    const connection = await getConnection();
    const snapshot = await connection.request('snapshot');
    return { content: [{ type: 'text', text: JSON.stringify(snapshot) }], structuredContent: snapshot || {} };
  });
  return server;
}

function createMonitorConnection({ address, launch, delays = [500, 2000, 5000], startupMs = 10000 }) {
  let connection = null;
  let connecting = null;
  let stopped = false;
  let timer = null;
  let retries = 0;
  let attachedAt = 0;

  function recover() {
    if (stopped || timer || retries >= delays.length) return;
    timer = setTimeout(() => {
      timer = null;
      getConnection().catch(error => console.error('Monitor recovery: ' + error.message));
    }, delays[retries++]);
    timer.unref?.();
  }

  async function open() {
    let client;
    try { client = await connectMonitor(address); }
    catch {
      if (stopped) throw new Error('MCP connection closed.');
      launch();
      const deadline = Date.now() + startupMs;
      while (!stopped && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
        try { client = await connectMonitor(address); break; } catch {}
      }
    }
    if (!client) throw new Error('Monitor did not become ready.');
    connection = client;
    try {
      if (stopped) throw new Error('MCP connection closed.');
      await client.request('attach');
    } catch (error) {
      client.close();
      connection = null;
      throw error;
    }
    attachedAt = Date.now();
    client.disconnected.then(intentional => {
      if (connection !== client) return;
      connection = null;
      if (Date.now() - attachedAt >= 30000) retries = 0;
      if (!intentional) recover();
    });
    return client;
  }

  async function getConnection() {
    if (stopped) throw new Error('MCP connection closed.');
    if (connecting) return connecting;
    if (connection && !connection.closed) return connection;
    clearTimeout(timer);
    timer = null;
    connecting = open().catch(error => {
      recover();
      throw error;
    }).finally(() => { connecting = null; });
    return connecting;
  }

  function closeConnection() { stopped = true; clearTimeout(timer); connection?.close(); }
  return { getConnection, closeConnection };
}

function serveLocalClients(name, getConnection, closeConnection) {
  if (process.platform !== 'win32' || !/^codex-usage-mcp-[0-9A-F]{64}$/.test(name)) {
    throw new Error('Invalid local MCP pipe.');
  }
  const clients = new Set();
  const listener = net.createServer(socket => {
    clearTimeout(idle);
    clients.add(socket);
    // Protocol and dashboard state belong to one client, even when request IDs coincide.
    const server = createMcpServer({ getConnection });
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clients.delete(socket);
      server.close().catch(() => {});
      if (!clients.size) idle = setTimeout(stop, 200);
    });
    server.connect(new StdioServerTransport(socket, socket)).catch(() => socket.destroy());
  });
  function stop() {
    clearTimeout(idle);
    listener.close();
    closeConnection();
    for (const socket of clients) socket.destroy();
  }
  // Release an unclaimed worker if the launching client disappears during startup.
  let idle = setTimeout(stop, 10000);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  listener.once('error', error => {
    clearTimeout(idle);
    closeConnection();
    console.error('Local MCP pipe: ' + error.message);
    process.exitCode = 1;
  });
  listener.listen({ path: '\\\\.\\pipe\\' + name, readableAll: false, writableAll: false });
}

async function main() {
  const userData = process.env.CODEX_USAGE_MONITOR_USER_DATA
    || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Codex Usage Monitor');
  const { getConnection, closeConnection } = createMonitorConnection({
    address: monitorAddress(userData),
    launch() {
      const executable = process.env.CODEX_USAGE_MONITOR_EXECUTABLE;
      if (!executable) throw new Error('Start the MCP server through Codex Usage Monitor.exe --mcp.');
      const child = spawn(executable, ['--managed'], { env: process.env, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', error => console.error('Monitor process: ' + error.message));
      child.unref();
    },
  });
  if (process.argv[2] === '--shared') return serveLocalClients(process.argv[3], getConnection, closeConnection);
  const server = createMcpServer({ getConnection, onClose: closeConnection });
  process.stdin.once('end', closeConnection);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { closeConnection(); server.close(); });
  await server.connect(new StdioServerTransport());
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { createMcpServer, createMonitorConnection };
