'use strict';

const fs = require('node:fs');
const path = require('node:path');

class SessionCatalog {
  constructor(codexHome) {
    this.codexHome = codexHome;
    this.files = new Map();
    this.database = null;
    this.nextScan = 0;
  }

  find(id) {
    const indexed = this.lookupDatabase(id);
    if (indexed && fs.existsSync(indexed.file)) return indexed;
    const title = indexed?.title || '';
    const cached = this.files.get(id);
    if (cached && fs.existsSync(cached.file)) return title && !cached.title ? { ...cached, title } : cached;
    if (Date.now() >= this.nextScan || cached) this.scan();
    const found = this.files.get(id) || null;
    return found && title && !found.title ? { ...found, title } : found;
  }

  lookupDatabase(id) {
    try {
      if (!this.database) {
        const name = fs.readdirSync(this.codexHome).filter(n => /^state_\d+\.sqlite$/.test(n))
          .sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
        if (!name) return null;
        const { DatabaseSync } = require('node:sqlite');
        this.database = new DatabaseSync(path.join(this.codexHome, name), { readOnly: true });
        const fields = new Set(this.database.prepare('PRAGMA table_info(threads)').all().map(column => column.name));
        const columns = ['id', 'rollout_path', 'name', 'title'].filter(key => fields.has(key));
        this.thread = this.database.prepare('SELECT ' + columns.join(', ') + ' FROM threads WHERE id = ?');
      }
      const row = this.thread.get(id);
      let file = row?.rollout_path?.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
      if (!row || !this.isSessionPath(file)) return null;
      if (!fs.existsSync(file) && /\.jsonl$/i.test(file)) {
        const compressed = file + '.zst';
        if (fs.existsSync(compressed)) file = compressed;
      }
      return { id: row.id, file, title: row.name || row.title?.split(/\r?\n/)[0] || '' };
    } catch { this.close(); return null; }
  }

  isSessionPath(file) {
    if (typeof file !== 'string' || !/\.jsonl(?:\.zst)?$/i.test(file)) return false;
    return ['sessions', 'archived_sessions'].some(root => {
      const relative = path.relative(path.join(this.codexHome, root), file);
      return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
  }

  scan() {
    this.files.clear();
    const seen = new Map();
    for (const name of ['sessions', 'archived_sessions']) {
      const stack = [path.join(this.codexHome, name)];
      while (stack.length) {
        let entries;
        const directory = stack.pop();
        try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          const file = path.join(directory, entry.name);
          if (entry.isDirectory()) stack.push(file);
          else if (entry.isFile()) {
            const match = entry.name.match(/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl(?:\.zst)?$/i);
            if (match) {
              const id = match[1];
              const prev = seen.get(id);
              const compressed = /\.zst$/i.test(entry.name);
              if (!prev || (prev.root === name && prev.compressed && !compressed)) {
                seen.set(id, { root: name, compressed });
                this.files.set(id, { id, file, title: '' });
              }
            }
          }
        }
      }
    }
    this.nextScan = Date.now() + 1500;
  }

  close() { this.database?.close(); this.database = null; }
}

module.exports = { SessionCatalog };
