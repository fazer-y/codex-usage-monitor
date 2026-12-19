'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createHash, randomUUID } = require('node:crypto');
const { createSessionAccumulator } = require('../lib/session');
const { pricingRevision } = require('../lib/pricing');

// Skip large message bodies, screenshots and command transcripts. Only skip
// known non-accounting records with the canonical top-level rollout prefix.
const UNRELATED = /^\{(?:"timestamp":"[^"]+",)?(?:"ordinal":\d+,)?"type":"(?:world_state"|response_item","payload":\{"type":"(?:message|reasoning|agent_message)"|event_msg","payload":\{"type":"(?:agent_message|user_message)")/;

function consumeCompleteLine(entry, fragment) {
  if (entry.pendingApplied) return;
  const first = entry.pending[0] || fragment;
  if (first.length > 512 && UNRELATED.test(first.toString('utf8', 0, 200))) return;
  const line = entry.pending.length ? Buffer.concat([...entry.pending, fragment]) : fragment;
  entry.accumulator.consumeLine(line.toString('utf8'));
}

function consumeChunk(entry, buffer, length) {
  let start = 0;
  let newline;
  while ((newline = buffer.indexOf(10, start)) >= 0 && newline < length) {
    consumeCompleteLine(entry, buffer.subarray(start, newline));
    entry.pending = [];
    entry.pendingApplied = false;
    start = newline + 1;
  }
  if (start < length) entry.pending.push(buffer.subarray(start, length));
}

class SessionReader {
  constructor({ maxEntries = 64, idleTtlMs = 7 * 24 * 60 * 60 * 1000, now = Date.now, cacheDirectory = null, saveDelayMs = 2500 } = {}) {
    this.maxEntries = maxEntries;
    this.idleTtlMs = idleTtlMs;
    this.now = now;
    this.cacheDirectory = cacheDirectory;
    this.saveDelayMs = saveDelayMs;
    this.writes = new Map();
    this.saveTimer = null;
    this.nextCleanupAt = 0;
    this.entries = new Map();
    this.bytesRead = 0;
  }

  async read(file) {
    const now = this.now();
    for (const [name, entry] of this.entries) {
      if (now - entry.accessedAt >= this.idleTtlMs) this.entries.delete(name);
    }
    const handle = await fs.open(file, 'r');
    try {
      const stat = await handle.stat();
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      const compressed = /\.zst$/i.test(file);
      let entry = this.entries.get(file);
      if (!entry && this.cacheDirectory) entry = await this.restore(file, stat, identity, now, compressed);
      if (!entry || entry.identity !== identity || stat.size < entry.offset
          || (compressed && stat.size !== entry.offset)
          || (stat.size === entry.offset && stat.mtimeMs !== entry.mtimeMs)) {
        entry = { identity, offset: 0, mtimeMs: stat.mtimeMs, pending: [], pendingApplied: false,
          accumulator: createSessionAccumulator(file), snapshot: null };
      }
      this.entries.delete(file);
      entry.accessedAt = now;
      this.entries.set(file, entry);
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        this.persist(oldest, this.entries.get(oldest));
        this.entries.delete(oldest);
      }
      if (this.cacheDirectory && (!entry.persistedAccessAt || now - entry.persistedAccessAt >= 60 * 60 * 1000)) entry.dirty = true;
      if (stat.size === entry.offset) {
        if (entry.pricingRevision !== pricingRevision()) {
          entry.snapshot = entry.accumulator.snapshot();
          entry.pricingRevision = pricingRevision();
        }
        this.scheduleSave(entry);
        return entry.snapshot;
      }

      if (compressed) {
        if (typeof zlib.createZstdDecompress !== 'function') {
          this.entries.delete(file);
          throw new Error('Zstd decompression is not supported by this Node.js runtime.');
        }
        try {
          let compressedBytes = 0;
          const source = handle.createReadStream({ start: 0, end: stat.size - 1, autoClose: false, highWaterMark: 256 * 1024 });
          source.on('data', chunk => { compressedBytes += chunk.length; });
          const decompress = zlib.createZstdDecompress({ chunkSize: 256 * 1024 });
          const sink = new Writable({
            write(chunk, _encoding, callback) {
              try {
                consumeChunk(entry, chunk, chunk.length);
                callback();
              } catch (error) {
                callback(error);
              }
            },
          });
          await pipeline(source, decompress, sink);
          entry.offset = stat.size;
          this.bytesRead += compressedBytes;
        } catch (error) {
          this.entries.delete(file);
          throw error;
        }
      } else {
        const end = stat.size;
        while (entry.offset < end) {
          const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, end - entry.offset));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, entry.offset);
          if (!bytesRead) break;
          entry.offset += bytesRead;
          this.bytesRead += bytesRead;
          consumeChunk(entry, buffer, bytesRead);
        }
      }
      if (entry.pending.length && !entry.pendingApplied) {
        const tail = Buffer.concat(entry.pending).toString('utf8');
        try {
          JSON.parse(tail);
          entry.accumulator.consumeLine(tail);
          entry.pending = [];
          entry.pendingApplied = true;
        } catch {
          if (compressed) {
            if (tail.trim()) entry.accumulator.consumeLine(tail);
            entry.pending = [];
          }
          /* For uncompressed logs, a writer may still be appending the final JSON record. */
        }
      }
      entry.mtimeMs = stat.mtimeMs;
      entry.dirty = true;
      entry.snapshot = entry.accumulator.snapshot();
      entry.pricingRevision = pricingRevision();
      this.scheduleSave(entry);
      return entry.snapshot;
    } finally {
      await handle.close();
    }
  }

  cacheFile(file) {
    const resolved = path.resolve(file);
    return path.join(this.cacheDirectory, createHash('sha256').update(process.platform === 'win32' ? resolved.toLowerCase() : resolved).digest('hex') + '.json');
  }

  async restore(file, stat, identity, now, compressed = false) {
    try {
      const cache = this.cacheFile(file);
      if ((await fs.stat(cache)).size > 16 * 1024 * 1024) return null;
      const value = JSON.parse(await fs.readFile(cache, 'utf8'));
      if (value.version !== 1 || !value.accumulator || value.identity !== identity || !Number.isSafeInteger(value.offset) || value.offset < 0
          || value.offset > stat.size || !Number.isFinite(value.accessedAt) || value.accessedAt > now
          || now - value.accessedAt >= this.idleTtlMs
          || (compressed && value.offset !== stat.size)
          || (value.offset === stat.size && value.mtimeMs !== stat.mtimeMs)) return null;
      const accumulator = createSessionAccumulator(file, value.accumulator);
      return { identity, offset: value.offset, mtimeMs: value.mtimeMs, pending: value.pending ? [Buffer.from(value.pending, 'base64')] : [],
        pendingApplied: value.pendingApplied === true, accumulator, snapshot: accumulator.snapshot(), pricingRevision: pricingRevision(),
        accessedAt: value.accessedAt, persistedAccessAt: value.accessedAt };
    } catch { return null; }
  }

  scheduleSave(entry) {
    if (!this.cacheDirectory || this.saveTimer || !entry.dirty) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush().catch(() => {}); }, this.saveDelayMs);
    this.saveTimer.unref?.();
  }

  persist(file, entry) {
    if (!this.cacheDirectory || !entry?.dirty) return;
    const destination = this.cacheFile(file);
    const text = JSON.stringify({ version: 1, identity: entry.identity, offset: entry.offset, mtimeMs: entry.mtimeMs,
      pending: entry.pending.length ? Buffer.concat(entry.pending).toString('base64') : '', pendingApplied: entry.pendingApplied,
      accessedAt: entry.accessedAt, accumulator: entry.accumulator.checkpoint() });
    if (Buffer.byteLength(text) > 16 * 1024 * 1024) return;
    entry.dirty = false;
    entry.persistedAccessAt = entry.accessedAt;
    const previous = this.writes.get(destination) || Promise.resolve();
    const task = previous.then(async () => {
      await fs.mkdir(this.cacheDirectory, { recursive: true });
      // Independent readers in a single process can checkpoint the same file.
      const temp = destination + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(temp, text);
        await fs.rename(temp, destination);
      } catch (error) {
        await fs.unlink(temp).catch(() => {});
        throw error;
      }
    }).catch(() => { entry.dirty = true; });
    this.writes.set(destination, task);
    task.finally(() => { if (this.writes.get(destination) === task) this.writes.delete(destination); });
  }

  async flush() {
    clearTimeout(this.saveTimer); this.saveTimer = null;
    for (const [file, entry] of this.entries) this.persist(file, entry);
    await Promise.all(this.writes.values());
    if (this.cacheDirectory && this.now() >= this.nextCleanupAt) {
      this.nextCleanupAt = this.now() + 24 * 60 * 60 * 1000;
      try {
        for (const name of await fs.readdir(this.cacheDirectory)) {
          if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
          const file = path.join(this.cacheDirectory, name);
          if (this.now() - (await fs.stat(file)).mtimeMs >= this.idleTtlMs) await fs.unlink(file);
        }
      } catch { /* Cache cleanup does not affect the original conversation files. */ }
    }
  }
}

module.exports = { SessionReader };
