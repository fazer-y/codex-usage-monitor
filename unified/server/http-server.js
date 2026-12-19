'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createApiRouter, sendError } = require('./routes');

const LOOPBACK_HOST = '127.0.0.1';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

function isAllowedLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(normalized);
}

function isAllowedSameOrigin(originHeader, serverPort) {
  if (originHeader == null || originHeader === '') return true;
  if (typeof originHeader !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]' && hostname !== '::1') {
    return false;
  }
  const port = parsed.port ? Number(parsed.port) : 80;
  return port === serverPort;
}

function createSseHub({ heartbeatMs = 25_000 } = {}) {
  const clients = new Set();
  let timer = null;

  function formatEvent(event, data) {
    return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  function broadcast(event, data) {
    if (!clients.size) return;
    const payload = formatEvent(event, data);
    for (const res of clients) {
      if (res.writableEnded || res.destroyed) {
        clients.delete(res);
        continue;
      }
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  function startHeartbeat() {
    if (timer || !(heartbeatMs > 0)) return;
    timer = setInterval(() => {
      broadcast('heartbeat', { ts: new Date().toISOString() });
    }, heartbeatMs);
    timer.unref?.();
  }

  function addClient(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    res.flushHeaders?.();
    res.write(': connected\n\n');
    res.write(formatEvent('heartbeat', { ts: new Date().toISOString() }));
    clients.add(res);
    startHeartbeat();

    const cleanup = () => {
      clients.delete(res);
    };
    req.once('close', cleanup);
    res.once('close', cleanup);
    res.once('error', cleanup);
  }

  function closeAll() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    for (const res of clients) {
      try { res.end(); } catch {}
    }
    clients.clear();
  }

  return { addClient, broadcast, closeAll, get clientCount() { return clients.size; } };
}

function resolveStaticPath(webDir, rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return { status: 400, filePath: null };
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { status: 403, filePath: null };
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const root = path.resolve(webDir);
  const resolved = path.resolve(root, relative);
  const cmpRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const cmpResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved;

  if (cmpResolved !== cmpRoot && !cmpResolved.startsWith(cmpRoot + path.sep)) {
    return { status: 403, filePath: null };
  }
  return { status: 200, filePath: resolved };
}

function serveStaticFile(req, res, webDir, pathname) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Allow': 'GET, HEAD', 'X-Content-Type-Options': 'nosniff' });
    res.end();
    return;
  }

  const check = resolveStaticPath(webDir, pathname);
  if (check.status !== 200) {
    res.writeHead(check.status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(check.status === 403 ? 'Forbidden' : 'Bad Request');
    return;
  }

  let filePath = check.filePath;
  let stat = null;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = fs.statSync(filePath);
    }
  } catch {
    // SPA fallback for extensionless routes when index.html exists.
    const ext = path.extname(pathname);
    if (!ext) {
      const indexFile = path.join(webDir, 'index.html');
      try {
        stat = fs.statSync(indexFile);
        filePath = indexFile;
      } catch {
        stat = null;
      }
    }
  }

  if (!stat || !stat.isFile()) {
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end('Not Found');
    return;
  }

  // Verify realpath does not escape webDir via symlink.
  try {
    const realRoot = fs.realpathSync(webDir);
    const realFile = fs.realpathSync(filePath);
    const cmpRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
    const cmpFile = process.platform === 'win32' ? realFile.toLowerCase() : realFile;
    if (cmpFile !== cmpRoot && !cmpFile.startsWith(cmpRoot + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      res.end('Forbidden');
      return;
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  if (method === 'HEAD') res.end();
  else res.end(data);
}

function createHubServer({
  cache,
  manager,
  webDir = path.resolve(__dirname, '..', 'web'),
  version = '0.1.0',
  heartbeatMs = 25_000,
  pollIntervalMs = 0,
  now = () => new Date(),
} = {}) {
  const startedAt = now().getTime();
  const sse = createSseHub({ heartbeatMs });
  let boundPort = null;
  let pollTimer = null;

  const handleApi = createApiRouter({
    cache,
    manager,
    sse,
    version,
    getPort: () => boundPort,
    startedAt,
    now,
  });

  const server = http.createServer(async (req, res) => {
    // 1. Strict Host loopback check (mitigates DNS rebinding).
    if (!isAllowedLoopbackHost(req.headers.host)) {
      sendError(res, 403, 'Forbidden Host header.');
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    // 2. Strict same-origin check on mutating requests.
    if (MUTATING_METHODS.has(method)) {
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        sendError(res, 403, 'Cross-site request rejected.');
        return;
      }
      if (!isAllowedSameOrigin(req.headers.origin, boundPort)) {
        sendError(res, 403, 'Cross-origin request rejected.');
        return;
      }
    }

    const rawPath = String(req.url || '/').split('?')[0];
    if (/(?:^|\/)\.\.(?:\/|$)|%2e%2e|%5c|\\/i.test(rawPath)) {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('Forbidden');
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url || '/', `http://${LOOPBACK_HOST}:${boundPort || 80}`);
    } catch {
      sendError(res, 400, 'Malformed request URL.');
      return;
    }

    if (urlObj.pathname === '/api' || urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }

    serveStaticFile(req, res, webDir, urlObj.pathname);
  });

  function startBackgroundPoll() {
    if (!(pollIntervalMs > 0) || pollTimer) return;
    pollTimer = setInterval(async () => {
      try {
        const result = await cache.getData({ force: true });
        if (result.changed) {
          sse.broadcast('usage-updated', { revision: result.revision, syncedAt: result.syncedAt });
        }
      } catch { /* Background poll failures are isolated and retried next tick. */ }
    }, pollIntervalMs);
    pollTimer.unref?.();
  }

  function listen(port = 17930) {
    return new Promise((resolve, reject) => {
      const onError = err => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : port;
        startBackgroundPoll();
        resolve({
          host: LOOPBACK_HOST,
          port: boundPort,
          url: `http://${LOOPBACK_HOST}:${boundPort}`,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, LOOPBACK_HOST);
    });
  }

  function close() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    sse.closeAll();
    return new Promise(resolve => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return {
    server,
    sse,
    listen,
    close,
    get port() { return boundPort; },
    get url() { return boundPort ? `http://${LOOPBACK_HOST}:${boundPort}` : null; },
  };
}

module.exports = {
  LOOPBACK_HOST,
  isAllowedLoopbackHost,
  isAllowedSameOrigin,
  resolveStaticPath,
  createSseHub,
  createHubServer,
};
