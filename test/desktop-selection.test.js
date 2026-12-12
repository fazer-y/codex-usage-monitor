'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CodexSelection, selectionFromLine, defaultLogsRoots } = require('../desktop/codex-selection');
const { createUsageService } = require('../desktop/usage-service');
const { DatabaseSync } = require('node:sqlite');

const idA = '01234567-0123-4567-89ab-0123456789ab';
const idB = '01234567-0123-4567-89ab-0123456789ac';
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-test-'));
  t.after(() => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.match(path.basename(root), /^cum-test-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}
function viewLine(id, time = '2026-10-21T12:00:00.000Z') {
  return time + ' info [AppServerConnection] response_routed conversationId=' + id
    + ' errorCode=null hadInternalHandler=false hadPending=true method=thread/attachment/list originWebcontentsId=1 targetDestroyed=false\n';
}

function activityLine(id, active, time) {
  return time + ' info [host-app-server-manager] thread_stream_view_activity_changed active=' + active
    + ' conversationId=' + id + ' resumeState=resumed streamRole=owner\n';
}

test('a live desktop route wins over streams, tracks navigation and clears on the home page', async t => {
  const root = temp(t);
  const db = new DatabaseSync(path.join(root, '.codex-global-state.sqlite'));
  const selection = new CodexSelection({ codexHome: root, logsRoot: root });
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE settings(scope TEXT PRIMARY KEY, key TEXT, value TEXT)');
    const write = db.prepare("INSERT OR REPLACE INTO settings VALUES(?, 'desktop-last-route-v1', ?)");
    const route = (value, scope = 'electron-owner-atoms:a') => write.run(scope, JSON.stringify({ route: value }));
    fs.writeFileSync(path.join(root, 'codex-desktop-test-123-t0-i1-120000-0.log'), viewLine(idB));
    route('/local/' + idA + '?selected=1');
    selection.setHostPid(123);
    assert.equal((await selection.poll()).id, idA);
    assert.equal(selection.routeChanged(), false);
    route('/local/' + idB);
    assert.equal(selection.routeChanged(), true);
    assert.equal((await selection.poll()).id, idB);
    route('/');
    assert.equal((await selection.poll()).id, null);
    assert.equal(selection.routeChanged(), false);
    // The desktop client also persists a bare route string, including Dot pages.
    write.run('electron-owner-atoms:a', JSON.stringify('/local/' + idA + '#last'));
    assert.equal(selection.routeChanged(), true);
    assert.equal((await selection.poll()).id, idA);
    write.run('electron-owner-atoms:a', JSON.stringify('/dots/' + idB));
    assert.equal((await selection.poll()).id, null);
    assert.equal(selection.routeChanged(), false);
    route('/local/' + idA, 'electron-owner-atoms:b');
    assert.equal((await selection.poll()).id, idB);
  } finally { selection.close(); db.close(); }
});

test('utility-process activity belongs only to the current launch', async t => {
  const logsRoot = temp(t);
  const file = (launch, pid) => path.join(logsRoot, 'codex-desktop-' + launch + '-' + pid + '-t0-i1-120000-0.log');
  fs.writeFileSync(file(idA, 123), '');
  fs.writeFileSync(file(idA, 456), activityLine(idA, true, '2026-12-11T12:00:01.000Z'));
  fs.writeFileSync(file(idB, 789), activityLine(idB, true, '2026-12-11T12:00:05.000Z'));
  const selection = new CodexSelection({ logsRoot });
  selection.setHostPid(123);
  assert.equal((await selection.poll()).id, idA);
  assert.equal(selection.logChanged(file(idA, 456), false), true);
  fs.appendFileSync(file(idA, 456), activityLine(idB, true, '2026-12-11T12:00:06.000Z'));
  assert.equal((await selection.poll()).id, idB);
});

test('managed startup never parses the last background conversation before selection', async t => {
  const codexHome = temp(t);
  fs.mkdirSync(path.join(codexHome, 'sessions'));
  fs.copyFileSync(path.join(__dirname, 'fixtures/session-basic.jsonl'), path.join(codexHome, 'sessions', 'rollout-' + idA + '.jsonl'));
  const service = createUsageService({ codexHome, desktopOnly: true, selection: new CodexSelection({ logsRoot: codexHome }) });
  try {
    assert.equal((await service.getSnapshot()).status, 'waiting');
    service.setHostPid(123);
    assert.equal((await service.getSnapshot()).transcriptPath, null);
    assert.equal(service.reader.bytesRead, 0);
  } finally { await service.close(); }
});

test('selection accepts successful desktop view requests and rejects background events', () => {
  const line = viewLine(idA);
  assert.equal(selectionFromLine(line).id, idA);
  assert.equal(selectionFromLine(line.replace('hadInternalHandler=false', 'hadInternalHandler=true')), null);
  assert.equal(selectionFromLine(line.replace('thread/attachment/list', 'thread/tokenUsage/updated')), null);
  assert.equal(selectionFromLine(line.replace('targetDestroyed=false', 'targetDestroyed=true')), null);
  assert.equal(selectionFromLine(line.replace('errorCode=null', 'errorCode=500')), null);
});

test('desktop selection tails completed log lines and resets when the host changes', async t => {
  const logsRoot = temp(t);
  const day = path.join(logsRoot, '2026', '10', '21');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, 'codex-desktop-test-123-t0-i1-120000-0.log');
  fs.writeFileSync(file, viewLine(idA));
  const selection = new CodexSelection({ logsRoot });
  selection.setHostPid(123);
  assert.equal((await selection.poll()).id, idA);
  const next = viewLine(idB, '2026-10-21T12:00:05.000Z');
  fs.appendFileSync(file, next.slice(0, -1));
  assert.equal((await selection.poll()).id, idA);
  fs.appendFileSync(file, '\n');
  assert.equal((await selection.poll()).id, idB);
  selection.setHostPid(456);
  assert.equal(await selection.poll(), null);
});

test('desktop view activity follows opened conversations and ignores background attachment requests', async t => {
  const logsRoot = temp(t);
  const file = path.join(logsRoot, 'codex-desktop-test-123-t0-i1-120000-0.log');
  const time = seconds => '2026-11-18T12:00:' + String(seconds).padStart(2, '0') + '.000Z';
  fs.writeFileSync(file, activityLine(idA, true, time(0)));
  const selection = new CodexSelection({ logsRoot });
  selection.setHostPid(123);
  assert.equal((await selection.poll()).id, idA);
  fs.appendFileSync(file, viewLine(idB, time(1))
    .replace('originWebcontentsId=1', 'originWebcontentsId=null').replace('targetDestroyed=false', 'targetDestroyed=null'));
  assert.equal((await selection.poll()).id, idA);
  fs.appendFileSync(file, activityLine(idB, true, time(2)) + activityLine(idA, false, time(3)) + viewLine(idA, time(4)));
  assert.equal((await selection.poll()).id, idB);
  fs.appendFileSync(file, activityLine(idB, false, time(5)));
  assert.equal((await selection.poll()).id, null);
});

test('log discovery includes Windows Store cache folders without fixed user paths', t => {
  const local = temp(t);
  fs.mkdirSync(path.join(local, 'Packages', 'OpenAI.Codex_example'), { recursive: true });
  fs.mkdirSync(path.join(local, 'Packages', 'Other.App_example'), { recursive: true });
  assert.deepEqual(defaultLogsRoots(local), [path.join(local, 'Codex', 'Logs'),
    path.join(local, 'Packages', 'OpenAI.Codex_example', 'LocalCache', 'Local', 'Codex', 'Logs')]);
});

test('desktop selection uses the active Store log when an ordinary log is stale', async t => {
  const root = temp(t);
  const ordinary = path.join(root, 'ordinary');
  const packaged = path.join(root, 'packaged');
  for (const folder of [ordinary, packaged]) fs.mkdirSync(folder);
  const name = 'codex-desktop-test-123-t0-i1-120000-0.log';
  const oldFile = path.join(ordinary, name);
  const activeFile = path.join(packaged, name);
  fs.writeFileSync(oldFile, viewLine(idA));
  fs.writeFileSync(activeFile, viewLine(idB, '2026-10-21T12:00:05.000Z'));
  fs.utimesSync(oldFile, new Date('2026-10-21T11:00:00Z'), new Date('2026-10-21T11:00:00Z'));
  const selection = new CodexSelection({ logsRoots: [ordinary, packaged] });
  selection.setHostPid(123);
  assert.equal((await selection.poll()).id, idB);
  assert.equal(selection.file, activeFile);
  fs.appendFileSync(activeFile, viewLine(idA, '2026-10-21T12:00:10.000Z'));
  assert.equal((await selection.poll()).id, idA);
});

test('selected desktop conversations stay selected while other logs are written', async t => {
  const codexHome = temp(t);
  fs.mkdirSync(path.join(codexHome, 'sessions'));
  fs.mkdirSync(path.join(codexHome, 'archived_sessions'));
  const original = fs.readFileSync(path.join(__dirname, 'fixtures', 'session-basic.jsonl'), 'utf8');
  const fileA = path.join(codexHome, 'archived_sessions', 'rollout-' + idA + '.jsonl');
  const fileB = path.join(codexHome, 'sessions', 'rollout-' + idB + '.jsonl');
  fs.writeFileSync(fileA, original.replaceAll('sess_basic', idA));
  fs.writeFileSync(fileB, original.replaceAll('sess_basic', idB));
  const db = new DatabaseSync(path.join(codexHome, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, name TEXT, title TEXT)');
  const add = db.prepare('INSERT INTO threads VALUES(?,?,?,?)');
  add.run(idA, path.toNamespacedPath(fileA), 'Conversation A', '');
  add.run(idB, path.toNamespacedPath(fileB), 'Conversation B', '');
  db.close();
  let selected = { id: idA };
  const service = createUsageService({ codexHome, selection: { poll: async () => selected } });
  try {
    assert.equal((await service.getSnapshot()).conversationTitle, 'Conversation A');
    fs.appendFileSync(fileB, '\n');
    assert.equal((await service.getSnapshot()).summary.sessionId, idA);
    selected = { id: idB };
    assert.equal((await service.getSnapshot()).summary.sessionId, idB);
    selected = { id: '01234567-0123-4567-89ab-0123456789ad' };
    const missing = await service.getSnapshot();
    assert.equal(missing.status, 'waiting');
    assert.equal(missing.summary, null);
    selected = { id: null };
    const noConversation = await service.getSnapshot();
    assert.equal(noConversation.status, 'waiting');
    assert.equal(noConversation.transcriptPath, null);
  } finally { service.close(); }
});
