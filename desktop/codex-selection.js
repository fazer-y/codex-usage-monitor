'use strict';

const fs = require('node:fs/promises');
const { readdirSync, statSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Several open chats can have an active stream. The desktop route identifies
// the one being viewed, including switches that produce no stream event.
class DesktopRoute {
  constructor(codexHome) {
    this.file = path.join(codexHome, '.codex-global-state.sqlite');
    this.nextCheck = 0;
  }

  read() {
    if (Date.now() < this.nextCheck) return undefined;
    try {
      const stat = statSync(this.file);
      const identity = [stat.dev, stat.ino, stat.birthtimeMs].join(':');
      if (this.identity !== identity) {
        this.close();
        const { DatabaseSync } = require('node:sqlite');
        this.db = new DatabaseSync(this.file, { readOnly: true });
        this.version = this.db.prepare('PRAGMA data_version');
        this.routes = this.db.prepare("SELECT value FROM settings WHERE key = 'desktop-last-route-v1' AND scope LIKE 'electron-owner-atoms:%' LIMIT 2");
        this.identity = identity;
      }
      const version = this.version.get().data_version;
      if (version !== this.lastVersion) {
        const rows = this.routes.all();
        // A previous account's route must not win a multi-account lookup.
        const saved = rows.length === 1 ? JSON.parse(rows[0].value) : undefined;
        const route = typeof saved === 'string' ? saved : saved?.route;
        this.id = typeof route === 'string'
          ? /^\/local\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:[/?#]|$)/i.exec(route)?.[1] ?? null
          : undefined;
        this.lastVersion = version;
      }
      return this.id;
    } catch (error) {
      if (error.errcode === 5 || error.errcode === 6) return this.id;
      this.close();
      this.nextCheck = Date.now() + 1000;
      return undefined;
    }
  }

  close() {
    this.db?.close();
    this.db = this.identity = this.lastVersion = this.id = undefined;
  }
}

function selectionFromLine(line) {
  const viewActivity = line.includes('[host-app-server-manager] thread_stream_view_activity_changed ');
  if (!viewActivity && !line.includes('[AppServerConnection] response_routed ')) return null;
  const id = line.match(/\bconversationId=([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\b/i)?.[1];
  const time = Date.parse(line.slice(0, 24));
  if (!id || !Number.isFinite(time)) return null;

  if (viewActivity) {
    const active = line.match(/\bactive=(true|false)\b/)?.[1];
    return active ? { id, windowId: null, time, active: active === 'true' } : null;
  }

  if (!/\bmethod=thread\/attachment\/list\b/.test(line)
      || !/\berrorCode=null\b/.test(line)
      || !/\bhadInternalHandler=false\b/.test(line)
      || !/\bhadPending=true\b/.test(line)
      || !/\btargetDestroyed=false\b/.test(line)) return null;
  const windowId = line.match(/\boriginWebcontentsId=(\d+)\b/)?.[1];
  return windowId ? { id, windowId: Number(windowId), time } : null;
}

class CodexSelection {
  constructor({ codexHome, logsRoot, logsRoots = logsRoot ? [logsRoot] : defaultLogsRoots() } = {}) {
    this.logsRoots = logsRoots;
    this.logsRoot = logsRoots[0];
    this.route = codexHome ? new DesktopRoute(codexHome) : null;
    this.pid = null;
    this.selected = null;
    this.hasViewActivity = false;
    this.files = new Map();
    this.nextDiscovery = 0;
  }

  setHostPid(pid) {
    if (pid === this.pid) return;
    this.pid = pid;
    this.files.clear();
    this.file = null;
    this.routeSelection = null;
    this.selected = null;
    this.hasViewActivity = false;
    this.nextDiscovery = 0;
  }

  routeChanged() {
    if (!this.pid || !this.route) return false;
    const id = this.route.read();
    return id !== this.routeSelection?.id;
  }

  logChanged(file, created) {
    if (!this.pid || this.routeSelection || !file.includes('-t0-') || !file.endsWith('.log')) return false;
    if (created) this.nextDiscovery = 0;
    return created || this.files.has(file) || file.includes('-' + this.pid + '-t0-');
  }

  async discover() {
    if (!this.pid) return;
    const matches = [];
    const walk = async (directory, depth) => {
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory() && depth < 3 && /^\d+$/.test(entry.name)) await walk(full, depth + 1);
        else if (entry.isFile() && entry.name.includes('-t0-') && entry.name.endsWith('.log')) matches.push(full);
      }
    };
    await Promise.all(this.logsRoots.map(root => walk(root, 0)));
    const hostFiles = matches.filter(file => path.basename(file).includes('-' + this.pid + '-t0-'));
    const dated = [];
    for (const file of hostFiles) {
      try { dated.push({ file, modified: (await fs.stat(file)).mtimeMs }); } catch {}
    }
    dated.sort((a, b) => b.modified - a.modified || b.file.localeCompare(a.file, undefined, { numeric: true }));
    this.file = dated[0]?.file;
    if (this.file) {
      // The main process and its utility process share a launch UUID.
      const prefix = path.basename(this.file).match(/^codex-desktop-[\da-f-]{36}-/i)?.[0];
      const files = prefix ? matches.filter(file => path.basename(file).startsWith(prefix)) : [this.file];
      const logs = new Map();
      for (const file of files.sort()) logs.set(file, this.files.get(file) || { offset: 0, pending: '' });
      this.files = logs;
    }
    this.nextDiscovery = Date.now() + (this.file ? 10000 : 1000);
  }

  async poll() {
    if (!this.pid) return this.selected;
    const id = this.route?.read();
    if (id !== undefined) {
      if (this.routeSelection?.id !== id) this.routeSelection = { id, time: Date.now() };
      return this.routeSelection;
    }
    this.routeSelection = null;
    if (Date.now() >= this.nextDiscovery) await this.discover();
    for (const [file, cursor] of this.files) await this.readLog(file, cursor);
    return this.selected;
  }

  close() { this.route?.close(); }

  async readLog(file, cursor) {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const { size } = await handle.stat();
      if (size < cursor.offset) { cursor.offset = 0; cursor.pending = ''; }
      if (!cursor.offset && size > 2 * 1024 * 1024) {
        cursor.offset = size - 2 * 1024 * 1024;
        cursor.pending = '';
      }
      while (cursor.offset < size) {
        const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, size - cursor.offset));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, cursor.offset);
        if (!bytesRead) break;
        cursor.offset += bytesRead;
        const lines = (cursor.pending + buffer.toString('utf8', 0, bytesRead)).split('\n');
        cursor.pending = lines.pop();
        for (const line of lines) {
          const candidate = selectionFromLine(line);
          if (!candidate || (this.selected && candidate.time < this.selected.time)) continue;
          if (candidate.active === undefined) {
            if (!this.hasViewActivity) this.selected = candidate;
            continue;
          }
          this.hasViewActivity = true;
          if (candidate.active) this.selected = candidate;
          else if (!this.selected || this.selected.id === candidate.id) this.selected = { ...candidate, id: null };
        }
      }
    } catch {
      this.files.delete(file);
      this.nextDiscovery = 0;
    } finally { await handle?.close(); }
  }
}

function defaultLogsRoots(local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')) {
  const roots = [path.join(local, 'Codex', 'Logs')];
  const packages = path.join(local, 'Packages');
  try {
    for (const name of readdirSync(packages)) {
      if (/^OpenAI\.Codex_/i.test(name)) roots.push(path.join(packages, name, 'LocalCache', 'Local', 'Codex', 'Logs'));
    }
  } catch { /* Unpackaged installations use the ordinary local data folder. */ }
  return roots;
}

module.exports = { CodexSelection, selectionFromLine, defaultLogsRoots };
