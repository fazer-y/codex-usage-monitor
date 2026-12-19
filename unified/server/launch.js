'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const pkg = require('../package.json');
const { CodexAdapter } = require('../lib/adapters/codex-adapter');
const { ClaudeAdapter } = require('../lib/adapters/claude-adapter');
const { AntigravityAdapter } = require('../lib/adapters/antigravity-adapter');
const { UsageCache } = require('../lib/cache');
const { HarnessManager, writeJsonAtomic } = require('../lib/harness-manager');
const { createHubServer, LOOPBACK_HOST } = require('./http-server');

const DEFAULT_PORT = 17930;

function defaultUserDataDir(env = process.env, homeDir = os.homedir()) {
  if (env.USAGE_MONITOR_HUB_USER_DATA) return env.USAGE_MONITOR_HUB_USER_DATA;
  const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
  return path.join(localAppData, 'Usage Monitor Hub');
}

function parseArgs(argv = process.argv.slice(2), env = process.env) {
  let port = DEFAULT_PORT;
  let explicitPort = false;
  let openBrowser = true;

  const envPort = Number.parseInt(env.USAGE_MONITOR_HUB_PORT || env.PORT || '', 10);
  if (Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535) {
    port = envPort;
    explicitPort = true;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-open') {
      openBrowser = false;
    } else if (arg === '--port' && i + 1 < argv.length) {
      const next = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(next) && next >= 0 && next <= 65535) {
        port = next;
        explicitPort = true;
      }
    } else if (arg.startsWith('--port=')) {
      const next = Number.parseInt(arg.slice('--port='.length), 10);
      if (Number.isInteger(next) && next >= 0 && next <= 65535) {
        port = next;
        explicitPort = true;
      }
    }
  }

  return { port, explicitPort, openBrowser };
}

function probeExistingServer(port, timeoutMs = 1500) {
  return new Promise(resolve => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      resolve(null);
      return;
    }
    const req = http.get({
      host: LOOPBACK_HOST,
      port,
      path: '/api/health',
      headers: { Host: `${LOOPBACK_HOST}:${port}` },
      timeout: timeoutMs,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed?.ok === true ? parsed : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function openUrlInBrowser(url) {
  if (process.platform === 'win32') {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
  }
}

function readServerInfo(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function removeServerInfoIfOwner(filePath, ownerPid) {
  try {
    const info = readServerInfo(filePath);
    if (info && info.pid === ownerPid) {
      fs.rmSync(filePath, { force: true });
    }
  } catch { /* Best-effort cleanup. */ }
}

async function launch(options = {}) {
  const env = options.env || process.env;
  const parsed = parseArgs(options.argv ?? process.argv.slice(2), env);
  const port = options.port ?? parsed.port;
  const explicitPort = options.explicitPort ?? parsed.explicitPort;
  const openBrowser = options.openBrowser ?? parsed.openBrowser;
  const browserOpener = options.browserOpener || openUrlInBrowser;
  const userDataDir = options.userDataDir || defaultUserDataDir(env);
  const serverJsonPath = path.join(userDataDir, 'server.json');

  // Single-instance check: reuse running hub if alive and healthy.
  if (options.singleInstance !== false) {
    const existing = readServerInfo(serverJsonPath);
    if (existing?.port) {
      const alive = await probeExistingServer(existing.port);
      if (alive) {
        const url = `http://${LOOPBACK_HOST}:${existing.port}`;
        if (openBrowser) browserOpener(url);
        return { reused: true, url, port: existing.port, pid: alive.pid, hub: null };
      }
    }
  }

  const adapters = options.adapters || {
    codex: new CodexAdapter(),
    claude: new ClaudeAdapter(),
    antigravity: new AntigravityAdapter(),
  };
  const cache = options.cache || new UsageCache({ adapters, ttlMs: options.cacheTtlMs ?? 15_000 });
  const manager = options.manager || new HarnessManager({ cache });
  const hub = createHubServer({
    cache,
    manager,
    webDir: options.webDir,
    version: pkg.version,
    heartbeatMs: options.heartbeatMs ?? 25_000,
    pollIntervalMs: options.pollIntervalMs ?? 15_000,
  });

  let bound;
  try {
    bound = await hub.listen(port);
  } catch (error) {
    if (error.code === 'EADDRINUSE' && !explicitPort) {
      bound = await hub.listen(0);
    } else {
      await cache.close();
      throw error;
    }
  }

  const info = {
    pid: process.pid,
    port: bound.port,
    url: bound.url,
    version: pkg.version,
    startedAt: new Date().toISOString(),
  };
  writeJsonAtomic(serverJsonPath, info);

  const shutdown = async () => {
    removeServerInfoIfOwner(serverJsonPath, process.pid);
    await hub.close();
    await cache.close();
  };

  if (options.registerSignals !== false) {
    const handleSignal = () => {
      shutdown().finally(() => process.exit(0));
    };
    process.once('SIGINT', handleSignal);
    process.once('SIGTERM', handleSignal);
    process.once('exit', () => removeServerInfoIfOwner(serverJsonPath, process.pid));
  }

  if (openBrowser) {
    browserOpener(bound.url);
  }

  return {
    reused: false,
    url: bound.url,
    port: bound.port,
    pid: process.pid,
    serverJsonPath,
    hub,
    cache,
    manager,
    shutdown,
  };
}

if (require.main === module) {
  launch().then(result => {
    if (result.reused) {
      console.log(`Usage Monitor Hub already running at ${result.url} (pid ${result.pid}).`);
    } else {
      console.log(`Usage Monitor Hub listening at ${result.url}`);
    }
  }).catch(error => {
    console.error('Usage Monitor Hub failed to start:', error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_PORT,
  defaultUserDataDir,
  parseArgs,
  probeExistingServer,
  launch,
};
