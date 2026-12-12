'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { SESSION_ID } = require('./window-selection');
const { openDatabase, prepareSession } = require('./session-store');
const { uniqueGenerations, hasStreamingSample } = require('./generation');
const { fields, span } = require('./protobuf');

const MAX_BATCH = 6;
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 16);

function project(row) {
  const folders = [];
  let uris;
  try { uris = JSON.parse(row.workspace_uris); } catch { /* Older summaries may omit workspaces. */ }
  if (Array.isArray(uris)) {
    for (const uri of uris) {
      try {
        const folder = fileURLToPath(uri, { windows: true });
        if (path.win32.basename(folder)) folders.push(folder);
      } catch { /* Only local file URIs provide a usable folder name. */ }
    }
  }
  const key = row.project_id || folders.map(folder => folder.toLowerCase().replace(/\\+$/, '')).sort().join('\n');
  return { projectKey: key ? hash(key) : 'unknown', projectName: path.win32.basename(folders[0] || '') };
}

function catalogRows(db) {
  const available = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map(c => c.name));
  const columns = ['conversation_id', 'title', 'last_modified_time', 'step_count', 'parent_conversation_id',
    'nesting_depth', 'agent_name', 'project_id', 'workspace_uris'].filter(key => available.has(key));
  return db.prepare('SELECT ' + columns.join(', ') + ' FROM conversation_summaries').iterate();
}

function fileState(file) {
  let stat;
  try { stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true }); } catch { return null; }
  if (!stat?.isFile()) return null;
  return { revision: [stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size].join('-'), modified: Number(stat.mtimeMs) };
}

function describe(row, file, timeZone) {
  const id = row.conversation_id;
  const parent = row.parent_conversation_id;
  const parentThreadId = typeof parent === 'string' && SESSION_ID.test(parent) && parent !== id ? parent : null;
  const kind = parentThreadId || row.nesting_depth > 0 ? 'agent' : 'chat';
  const title = (row.title || row.agent_name || '').split(/[\r\n]/, 1)[0].trim().slice(0, 100);
  // SQLite commits can change only the WAL while the conversation is open.
  const main = fileState(file);
  const wal = fileState(file + '-wal');
  const modified = Date.parse(row.last_modified_time) || Math.max(main?.modified || 0, wal?.modified || 0);
  const session = { id, title, kind, parentThreadId, modified, ...project(row) };
  session.revision = hash(JSON.stringify([session, timeZone, row.last_modified_time, row.step_count,
    main?.revision, wal?.revision]));
  return session;
}

function localDay(metadata) {
  for (const { number, wire, value } of fields(metadata)) {
    if (number !== 1 || wire !== 2) continue;
    const seconds = span(value);
    if (!(seconds > 0 && seconds < 253402300800)) break;
    const date = new Date(seconds * 1000);
    const pad = n => String(n).padStart(2, '0');
    return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  }
  return 'unknown';
}

function generationDays(db, onInvalidRow) {
  const days = new Map();
  if (!db.prepare('PRAGMA table_info(steps)').all().some(c => c.name === 'metadata')) return days;
  // Type 15 records the start of a model request, before any subsequent tool steps.
  for (const { idx, metadata } of db.prepare('SELECT idx, metadata FROM steps WHERE step_type = 15').iterate()) {
    if (!metadata) continue;
    try { days.set(idx, localDay(metadata)); } catch { onInvalidRow(); }
  }
  return days;
}

function addGeneration(groups, day, call) {
  const model = call.name || 'unknown';
  const key = day + '/' + model;
  if (!groups.has(key)) {
    groups.set(key, { day, model, label: model, requests: 0, input: 0, cached: 0, writes: 0,
      output: 0, reasoning: 0, tokens: 0, generated: 0, generationMs: 0, timedRequests: 0,
      firstTokenMs: 0, firstTokenCount: 0 });
  }
  const row = groups.get(key);
  const { usage } = call;
  row.requests++;
  row.input += usage.prompt;
  row.cached += usage.cached;
  row.writes += usage.written;
  row.output += usage.output;
  row.reasoning += usage.reasoning;
  row.tokens += usage.prompt + usage.output;
  if (hasStreamingSample(call)) {
    row.generated += usage.output;
    row.generationMs += call.streamingSeconds * 1000;
    row.timedRequests++;
  }
  if (call.firstTokenSeconds > 0) {
    row.firstTokenMs += call.firstTokenSeconds * 1000;
    row.firstTokenCount++;
  }
}

function readSession(file, session) {
  if (!fileState(file)) return { id: session.id, unavailable: true };
  const db = openDatabase(file);
  try {
    db.exec('BEGIN');
    let incomplete = false;
    const invalid = () => { incomplete = true; };
    const queries = prepareSession(db, invalid);
    const { turns, tools } = queries.steps.get();
    const days = generationDays(db, invalid);
    const groups = new Map();
    for (const call of uniqueGenerations(queries.generations())) {
      if (!call.usage) {
        incomplete = true;
        continue;
      }
      addGeneration(groups, days.get(call.firstStepIndex) || 'unknown', call);
    }
    const rows = [...groups.values()];
    for (const row of rows) row.partial = incomplete;
    return { ...session, rows, turns, tools, incomplete };
  } finally {
    // Closing the dedicated reader also releases its read transaction.
    db.close();
  }
}

class HistoryStore {
  constructor(root) {
    this.summary = path.join(root, 'conversation_summaries.db');
    this.folder = path.join(root, 'conversations');
    this.sessions = null;
  }

  list() {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const catalog = new Map();
    if (fs.existsSync(this.summary)) {
      const db = openDatabase(this.summary);
      try {
        for (const row of catalogRows(db)) {
          const id = row.conversation_id;
          if (typeof id !== 'string' || !SESSION_ID.test(id)) continue;
          catalog.set(id, describe(row, path.join(this.folder, id + '.db'), timeZone));
        }
      } finally {
        db.close();
      }
    }
    this.sessions = catalog;
    return { sessions: [...catalog.values()].sort((a, b) => b.modified - a.modified), timeZone };
  }

  read(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BATCH
        || !ids.every(id => typeof id === 'string' && SESSION_ID.test(id))) {
      throw new RangeError('Expected one to six conversation IDs');
    }
    if (!this.sessions) this.list();
    const results = [];
    for (const id of new Set(ids)) {
      const session = this.sessions.get(id);
      if (session) {
        try {
          results.push(readSession(path.join(this.folder, id + '.db'), session));
          continue;
        } catch { /* Keep the rest of the batch available on a missing or busy database. */ }
      }
      results.push({ id, unavailable: true });
    }
    return { results };
  }

  close() {
    this.sessions = null;
  }
}

module.exports = { HistoryStore, MAX_BATCH };
