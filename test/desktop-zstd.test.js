'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const { SessionCatalog } = require('../desktop/session-catalog');
const { SessionReader } = require('../desktop/session-reader');
const { summarizeSessionFile } = require('./helpers/session-summary');

const idA = '11111111-2222-3333-4444-555555555555';
const idB = '11111111-2222-3333-4444-666666666666';
const idC = '11111111-2222-3333-4444-777777777777';
const fixtureText = fs.readFileSync(path.join(__dirname, 'fixtures', 'session-basic.jsonl'), 'utf8');

function tempDir(t, prefix = 'cum-zstd-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('SessionCatalog accepts .jsonl.zst paths, scans archives, and prefers active/uncompressed duplicates', t => {
  const home = tempDir(t);
  const sessionsDir = path.join(home, 'sessions', '2026', '06', '01');
  const archivedDir = path.join(home, 'archived_sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(archivedDir, { recursive: true });

  const activeA = path.join(sessionsDir, `rollout-2026-06-01-${idA}.jsonl`);
  const archivedADup = path.join(archivedDir, `rollout-2026-06-01-${idA}.jsonl.zst`);
  const archivedB = path.join(archivedDir, `rollout-2026-05-01-${idB}.jsonl.zst`);
  const archivedC = path.join(archivedDir, `rollout-2026-05-02-${idC}.JSONL.ZST`);

  fs.writeFileSync(activeA, fixtureText.replaceAll('sess_basic', idA));
  fs.writeFileSync(archivedADup, zlib.zstdCompressSync(Buffer.from(fixtureText.replaceAll('sess_basic', idA))));
  fs.writeFileSync(archivedB, zlib.zstdCompressSync(Buffer.from(fixtureText.replaceAll('sess_basic', idB))));
  fs.writeFileSync(archivedC, zlib.zstdCompressSync(Buffer.from(fixtureText.replaceAll('sess_basic', idC))));

  const catalog = new SessionCatalog(home);
  try {
    assert.equal(catalog.isSessionPath(activeA), true);
    assert.equal(catalog.isSessionPath(archivedB), true);
    assert.equal(catalog.isSessionPath(archivedC), true);
    assert.equal(catalog.isSessionPath(path.join(archivedDir, 'other.zst')), false);
    assert.equal(catalog.isSessionPath(path.join(home, 'outside.jsonl.zst')), false);

    catalog.scan();
    assert.equal(catalog.files.size, 3);
    assert.equal(catalog.files.get(idA).file, activeA);
    assert.equal(catalog.files.get(idB).file, archivedB);
    assert.equal(catalog.files.get(idC).file, archivedC);
  } finally {
    catalog.close();
  }
});

test('SessionCatalog resolves stale state_5.sqlite .jsonl rows to .jsonl.zst and preserves titles', t => {
  const home = tempDir(t);
  const sessionsDir = path.join(home, 'sessions', '2026', '03', '01');
  const archivedDir = path.join(home, 'archived_sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(archivedDir, { recursive: true });

  // Case 1: DB rollout_path points to archived_sessions/*.jsonl, disk has *.jsonl.zst
  const stalePathA = path.join(archivedDir, `rollout-2026-03-01-${idA}.jsonl`);
  const realPathA = stalePathA + '.zst';
  fs.writeFileSync(realPathA, zlib.zstdCompressSync(Buffer.from(fixtureText.replaceAll('sess_basic', idA))));

  // Case 2: DB rollout_path points to sessions/.../*.jsonl, file moved+compressed to archived_sessions/*.jsonl.zst
  const stalePathB = path.join(sessionsDir, `rollout-2026-03-02-${idB}.jsonl`);
  const realPathB = path.join(archivedDir, `rollout-2026-03-02-${idB}.jsonl.zst`);
  fs.writeFileSync(realPathB, zlib.zstdCompressSync(Buffer.from(fixtureText.replaceAll('sess_basic', idB))));

  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, name TEXT, title TEXT)');
  const insert = db.prepare('INSERT INTO threads VALUES(?,?,?,?)');
  insert.run(idA, path.toNamespacedPath(stalePathA), '', 'Archived Title A\nsecond line');
  insert.run(idB, path.toNamespacedPath(stalePathB), 'Moved Title B', '');
  db.close();

  const catalog = new SessionCatalog(home);
  try {
    const foundA = catalog.find(idA);
    assert.equal(foundA.file, realPathA);
    assert.equal(foundA.title, 'Archived Title A');

    const foundB = catalog.find(idB);
    assert.equal(foundB.file, realPathB);
    assert.equal(foundB.title, 'Moved Title B');
  } finally {
    catalog.close();
  }
});

test('SessionReader decompresses .jsonl.zst identically to .jsonl, fast-hits cache, and persists checkpoints', async t => {
  const dir = tempDir(t);
  const plainFile = path.join(dir, 'plain.jsonl');
  const zstFile = path.join(dir, 'archive.jsonl.zst');
  const cacheDirectory = path.join(dir, 'cache');

  // Include a >512B unrelated message and omit trailing newline on final record to exercise both paths.
  const largeUnrelated = JSON.stringify({ type: 'response_item', payload: { type: 'message', content: 'x'.repeat(20000) } }) + '\n';
  const combined = fixtureText + largeUnrelated + JSON.stringify({
    timestamp: '2026-06-30T03:06:00Z',
    type: 'response_item',
    payload: { type: 'function_call', call_id: 'call_tail', name: 'read_file' },
  });
  fs.writeFileSync(plainFile, combined, 'utf8');
  const compressedBuf = zlib.zstdCompressSync(Buffer.from(combined, 'utf8'));
  fs.writeFileSync(zstFile, compressedBuf);

  const expected = await summarizeSessionFile(plainFile);
  const reader = new SessionReader({ cacheDirectory });
  const warm = new SessionReader({ cacheDirectory });
  try {
    const first = await reader.read(zstFile);
    assert.deepEqual({ ...first, transcriptPath: plainFile }, expected);
    assert.equal(first.toolCallCount, 1);
    assert.equal(first.parseFailures, 0);
    assert.equal(reader.bytesRead, compressedBuf.length);

    // Repeat read with unchanged file hits fast path with zero decompression.
    const second = await reader.read(zstFile);
    assert.strictEqual(second, first);
    assert.equal(reader.bytesRead, compressedBuf.length);

    // Persisted checkpoint restores across restart with zero bytes read.
    await reader.flush();
    const restored = await warm.read(zstFile);
    assert.deepEqual(restored, first);
    assert.equal(warm.bytesRead, 0);

    // Replacing/changing the .zst file invalidates the cache and re-decompresses cleanly.
    const updated = combined + '\n' + JSON.stringify({
      timestamp: '2026-06-30T03:07:00Z',
      type: 'response_item',
      payload: { type: 'function_call', call_id: 'call_extra', name: 'edit_file' },
    }) + '\n';
    const updatedBuf = zlib.zstdCompressSync(Buffer.from(updated, 'utf8'));
    await fsp.writeFile(zstFile, updatedBuf);
    const future = new Date(Date.now() + 5000);
    await fsp.utimes(zstFile, future, future);

    const reread = await warm.read(zstFile);
    assert.equal(reread.toolCallCount, 2);
    assert.equal(warm.bytesRead, updatedBuf.length);
  } finally {
    await reader.flush();
    await warm.flush();
  }
});

test('SessionReader handles multi-frame zstd, empty zstd, and rejects corrupt/truncated zstd cleanly', async t => {
  const dir = tempDir(t);
  const reader = new SessionReader();

  // Multi-frame concatenated zstd
  const lines = fixtureText.trim().split('\n');
  const mid = Math.floor(lines.length / 2);
  const frame1 = zlib.zstdCompressSync(Buffer.from(lines.slice(0, mid).join('\n') + '\n'));
  const frame2 = zlib.zstdCompressSync(Buffer.from(lines.slice(mid).join('\n') + '\n'));
  const multiFile = path.join(dir, 'multi.jsonl.zst');
  fs.writeFileSync(multiFile, Buffer.concat([frame1, frame2]));
  const multiSummary = await reader.read(multiFile);
  assert.equal(multiSummary.sessionId, 'sess_basic');
  assert.equal(multiSummary.requestCount, 2);

  // Valid empty zstd frame returns null without crashing
  const emptyFile = path.join(dir, 'empty.jsonl.zst');
  fs.writeFileSync(emptyFile, zlib.zstdCompressSync(Buffer.alloc(0)));
  assert.equal(await reader.read(emptyFile), null);

  // Corrupt garbage bytes reject cleanly without unhandled error or poisoning entries
  const corruptFile = path.join(dir, 'corrupt.jsonl.zst');
  fs.writeFileSync(corruptFile, Buffer.from('not-a-valid-zstd-stream'));
  await assert.rejects(() => reader.read(corruptFile));
  assert.equal(reader.entries.has(corruptFile), false);

  // Truncated zstd frame rejects cleanly
  const truncFile = path.join(dir, 'truncated.jsonl.zst');
  const full = zlib.zstdCompressSync(Buffer.from(fixtureText.repeat(20)));
  fs.writeFileSync(truncFile, full.subarray(0, Math.floor(full.length / 2)));
  await assert.rejects(() => reader.read(truncFile));
  assert.equal(reader.entries.has(truncFile), false);

  // Subsequent reads of valid files continue working normally
  assert.equal((await reader.read(multiFile)).sessionId, 'sess_basic');
});
