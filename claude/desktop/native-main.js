'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { observeClaudeWindow } = require('./window-observer');
const { presentation } = require('./presentation');
const { parseStripMetrics, stripPreferences, stripSnapshot } = require('./strip-preferences');
const {
  dockBounds,
  snapPlacement,
  foldedBounds,
  titlebarSpace,
  toDip,
  toPixels,
  DEFAULT_PLACEMENT,
  STRIP_WIDTH,
  STRIP_MAX_WIDTH,
  STRIP_HEIGHT,
} = require('./docking');

const DEFAULT_APP_DATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const DEFAULT_LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const DEFAULT_USER_DATA = path.join(DEFAULT_LOCAL_APP_DATA, 'Claude Usage Monitor');
const DEFAULT_CLAUDE_CONFIG = path.join(DEFAULT_APP_DATA, 'Claude', 'config.json');
const DEFAULT_PLAN_USAGE_FILE = path.join(DEFAULT_APP_DATA, 'Claude', 'plan-usage-history.json');
const DEFAULT_TERMINAL_SCRIPT = path.resolve(__dirname, '..', '..', 'unified', 'server', 'launch.js');
const READ_INTERVAL = 1000;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function loadDefaultStore() {
  try {
    const { SessionStore } = require('../lib/session-store');
    return new SessionStore();
  } catch {
    return {
      read() { return null; },
      getHealth() { return { roots: [], sessionCount: 0, lastActivityAt: null }; },
      release() {},
      close() {},
    };
  }
}

function readPlanQuotaFallback(file = DEFAULT_PLAN_USAGE_FILE) {
  const data = readJson(file);
  if (!data || !Array.isArray(data.samples) || data.samples.length === 0) return null;
  const latest = data.samples[data.samples.length - 1];
  if (!latest || typeof latest !== 'object') return null;
  if (latest.u && typeof latest.u === 'object') {
    return {
      fiveHour: typeof latest.u.fh === 'number' ? latest.u.fh : null,
      sevenDay: typeof latest.u.sd === 'number' ? latest.u.sd : null,
      sevenDayOpus: typeof latest.u.so === 'number' ? latest.u.so : null,
      sevenDaySonnet: typeof latest.u.sn === 'number' ? latest.u.sn : null,
      sevenDayCowork: typeof latest.u.cw === 'number' ? latest.u.cw : null,
      sevenDayOauth: typeof latest.u.oa === 'number' ? latest.u.oa : null,
      extraUsage: typeof latest.u.xu === 'number' ? latest.u.xu : null,
      updatedAt: Number.isFinite(latest.t) ? new Date(latest.t).toISOString() : null,
    };
  }
  return {
    fiveHour: typeof latest.fh === 'number' ? latest.fh : null,
    sevenDay: typeof latest.sd === 'number' ? latest.sd : null,
    updatedAt: Number.isFinite(latest.t) ? new Date(latest.t).toISOString() : null,
  };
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

function launchUnifiedTerminal(scriptPath = DEFAULT_TERMINAL_SCRIPT) {
  if (!fs.existsSync(scriptPath)) {
    throw new Error('Unified Terminal launcher not found: ' + scriptPath);
  }
  const child = spawn(process.execPath, [scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child;
}

function createController({
  store,
  readQuota,
  userData = DEFAULT_USER_DATA,
  send,
  exit,
  observe = observeClaudeWindow,
  appSettings = DEFAULT_CLAUDE_CONFIG,
  openTerminal = () => launchUnifiedTerminal(),
  readIntervalMs = READ_INTERVAL,
  startupTimeoutMs = 30_000,
  closeDelayMs = 2200,
} = {}) {
  const sessionStore = store || loadDefaultStore();
  const quotaReader = readQuota || loadDefaultQuotaReader();
  const file = path.join(userData, 'window-state.json');
  const saved = readJson(file) || {};

  let docked = saved.docked !== false;
  let folded = saved.folded === true;
  let stripMetrics = parseStripMetrics(saved.stripMetrics) || parseStripMetrics('default');
  let placement = ['top', 'bottom', 'left', 'right'].includes(saved.placement?.edge)
    && Number.isFinite(saved.placement.offset)
    ? saved.placement
    : { ...DEFAULT_PLACEMENT };
  let anchor = ['x', 'y'].every(key => Number.isFinite(saved.anchor?.[key]))
    ? { x: saved.anchor.x, y: saved.anchor.y, width: STRIP_WIDTH, height: STRIP_HEIGHT }
    : null;

  let displayed = false;
  let native = null;
  let host = null;
  let observer = null;
  let poll = null;
  let closeTimer = null;
  let closed = false;
  let view = null;
  let latestSnapshot = null;
  let lastCaption = '';
  let loggedError = null;
  let savedMtimeMs = 0;
  try { savedMtimeMs = fs.statSync(file).mtimeMs; } catch {}
  const previous = new Map();

  function publish(event, data) {
    const signature = JSON.stringify(data);
    if (previous.get(event) === signature) return;
    previous.set(event, signature);
    send({ event, data });
  }

  function resolveDarkMode() {
    const cfg = readJson(appSettings);
    const theme = cfg?.theme || cfg?.preferences?.theme;
    if (theme === 'dark') return true;
    if (theme === 'light') return false;
    return Boolean(native?.systemDark);
  }

  function updateTheme() {
    if (!native) return;
    const cfg = readJson(appSettings);
    const surface = typeof cfg?.titlebarBackgroundColor === 'string' ? cfg.titlebarBackgroundColor : undefined;
    view = presentation(native.locale, resolveDarkMode(), surface);
    publish('theme', view.theme);
  }

  function publishSnapshot(session, error, fallbackQuota) {
    if (!view) return;
    latestSnapshot = view.snapshot(session, error, fallbackQuota);
    const filtered = stripSnapshot(latestSnapshot.bar, stripMetrics);
    publish('snapshot', { ...filtered, details: latestSnapshot.details });
  }

  function syncExternalPreferences() {
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch { return; }
    if (mtimeMs <= savedMtimeMs) return;
    savedMtimeMs = mtimeMs;
    const disk = readJson(file);
    const parsed = parseStripMetrics(disk?.stripMetrics);
    if (!parsed || JSON.stringify(parsed) === JSON.stringify(stripMetrics)) return;
    stripMetrics = parsed;
    if (native) {
      publish('preferences', stripPreferences(stripMetrics, native.locale));
      if (latestSnapshot) {
        const filtered = stripSnapshot(latestSnapshot.bar, stripMetrics);
        publish('snapshot', { ...filtered, details: latestSnapshot.details });
      }
    }
  }

  function layout() {
    if (!native || closed) return;
    const scale = host?.found ? host.scale || 1 : native.scale || 1;
    const work = toDip(host?.workArea || native.workArea, scale);
    let rightEdge;
    if (docked && host?.found) {
      const bounds = toDip(host, scale);
      const titlebar = placement.edge === 'top' && placement.side === 'inside';
      const size = { width: STRIP_WIDTH, maxWidth: STRIP_MAX_WIDTH, height: STRIP_HEIGHT };
      anchor = dockBounds(bounds, size, work, placement);
      if (titlebar) rightEdge = titlebarSpace(bounds).right;
    }
    if (!anchor) {
      const width = Math.min(work.width, STRIP_WIDTH);
      anchor = { x: work.x + (work.width - width) / 2, y: work.y + 5, width, height: STRIP_HEIGHT };
    }
    const bounds = folded ? foldedBounds(anchor, work, rightEdge) : anchor;
    const visible = Boolean(
      host?.found && !host.minimized && (!docked || host.active || host.foregroundPid === native.pid)
    );
    publish('window', {
      bounds: toPixels(bounds, scale),
      docked,
      folded,
      visible,
      topmost: docked,
    });
    const wasDisplayed = displayed;
    displayed = visible && !folded;
    if (!displayed) stopPoll();
    if (displayed && !wasDisplayed) refresh();
  }

  function save() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const temp = file + '.tmp';
      fs.writeFileSync(temp, JSON.stringify({ docked, folded, placement, anchor, stripMetrics }, null, 2) + '\n');
      fs.renameSync(temp, file);
      try { savedMtimeMs = fs.statSync(file).mtimeMs; } catch {}
    } catch (error) {
      console.error('Window preferences: ' + (error.code || error.message));
    }
  }

  function stopPoll() {
    clearTimeout(poll);
    poll = null;
  }

  function safeQuota() {
    try {
      return quotaReader ? quotaReader() : null;
    } catch {
      return null;
    }
  }

  function refresh() {
    stopPoll();
    if (!displayed || closed) return;
    syncExternalPreferences();
    try {
      const session = sessionStore.read(host?.title);
      if (session && host?.title) lastCaption = host.title;
      const fallbackQuota = session?.quota || session?.stats?.quota ? null : safeQuota();
      publishSnapshot(session, false, fallbackQuota);
      loggedError = null;
    } catch (error) {
      const code = error.code || error.name || 'ERROR';
      if (code !== loggedError) console.error('Usage refresh: ' + code);
      loggedError = code;
      publishSnapshot(null, true, safeQuota());
    }
    poll = setTimeout(refresh, readIntervalMs);
  }

  function updateHost(value) {
    if (closed) return;
    const switched = value.title !== host?.title || value.handle !== host?.handle;
    const first = host === null;
    if (switched && host?.found && host.active && !displayed) {
      try { if (sessionStore.read(host.title)) lastCaption = host.title; } catch {}
    }
    host = value;
    if (value.found) {
      clearTimeout(closeTimer);
      closeTimer = null;
    } else if (first || switched) {
      clearTimeout(closeTimer);
      const delay = first ? startupTimeoutMs : closeDelayMs;
      if (Number.isFinite(delay) && delay >= 0) {
        closeTimer = setTimeout(close, delay);
      }
    }
    if (switched) {
      if (!value.found) sessionStore.release?.();
      updateTheme();
    }
    const wasDisplayed = displayed;
    layout();
    if (switched && wasDisplayed && displayed) refresh();
  }

  function receive({ method, value, data } = {}) {
    if (closed) return;
    if (method === 'ready' && !native) {
      native = data;
      if (native.reveal) folded = false;
      updateTheme();
      publish('preferences', stripPreferences(stripMetrics, native.locale));
      layout();
      observer = observe(updateHost, error => {
        console.error('Window observer: ' + (error?.message || error));
      });
      return;
    }
    if (!native) return;
    if (method === 'quit') {
      close();
      return;
    }
    if (method === 'openTerminal') {
      try {
        openTerminal();
      } catch (error) {
        console.error('Open Unified Terminal: ' + (error?.message || error));
      }
      return;
    }
    if (method === 'preferences') {
      const next = parseStripMetrics(value);
      if (!next || JSON.stringify(next) === JSON.stringify(stripMetrics)) return;
      stripMetrics = next;
      save();
      publish('preferences', stripPreferences(stripMetrics, native.locale));
      if (latestSnapshot) {
        const filtered = stripSnapshot(latestSnapshot.bar, stripMetrics);
        publish('snapshot', { ...filtered, details: latestSnapshot.details });
      }
      return;
    }
    if (method === 'show') folded = false;
    if (method === 'refresh') {
      updateTheme();
      refresh();
    }
    if (method === 'folded') folded = value === true;
    if (method === 'docked') {
      docked = value === true;
      if (docked) placement = { ...DEFAULT_PLACEMENT };
      else if (anchor) anchor = { ...anchor, width: STRIP_WIDTH };
    }
    if (method === 'dragged' && data?.bounds) {
      const bounds = toDip(data.bounds, data.scale || native.scale || 1);
      anchor = { ...bounds, width: STRIP_WIDTH, height: STRIP_HEIGHT };
      const match = host?.found && !host.minimized
        ? snapPlacement(bounds, toDip(host, host.scale || 1))
        : null;
      docked = Boolean(match);
      if (match) placement = match;
    }
    layout();
    if (['docked', 'folded', 'dragged', 'show'].includes(method)) save();
  }

  function close() {
    if (closed) return;
    closed = true;
    stopPoll();
    clearTimeout(closeTimer);
    closeTimer = null;
    observer?.close?.();
    sessionStore.close?.();
    send({ event: 'quit' }, exit);
  }

  function details() {
    const ui = view || presentation('en', false);
    try {
      const byCaption = host?.found ? sessionStore.read(host.title) : null;
      if (byCaption && host?.title) lastCaption = host.title;
      const session = byCaption || (lastCaption ? sessionStore.read(lastCaption) : null);
      const fallbackQuota = session?.quota || session?.stats?.quota ? null : safeQuota();
      return ui.snapshot(session, false, fallbackQuota).details;
    } catch {
      return ui.snapshot(null, true, safeQuota()).details;
    }
  }

  return { receive, close, details };
}

module.exports = {
  createController,
  readPlanQuotaFallback,
  launchUnifiedTerminal,
  DEFAULT_USER_DATA,
  DEFAULT_CLAUDE_CONFIG,
  DEFAULT_PLAN_USAGE_FILE,
  DEFAULT_TERMINAL_SCRIPT,
};
