'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { summarizeGenerations, decodeGeneration } = require('../lib/generation');
const { selectConversation } = require('../lib/window-selection');
const { SessionStore } = require('../lib/session-store');
const { HistoryStore } = require('../lib/history');

const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';

function integer(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  return Buffer.from([...bytes, value]);
}

function number(tag, value) {
  return Buffer.concat([integer(tag * 8), integer(value)]);
}

function bytes(tag, value) {
  const data = Buffer.from(value);
  return Buffer.concat([integer(tag * 8 + 2), integer(data.length), data]);
}

function message(...parts) {
  return Buffer.concat(parts);
}

function fixture({ idx = 2, id = 'response-one', output = 100, label = 'Test Agent (High)', streaming = 2,
  uncached = 30, written = 10, cached = 60 } = {}) {
  return message(bytes(1, message(
    bytes(4, message(number(2, uncached), number(3, output), number(4, written), number(5, cached), number(9, 11), bytes(11, id))),
    bytes(11, message(number(1, 1), number(2, 250_000_000))),
    bytes(12, number(1, streaming)), bytes(19, 'test-agent'), bytes(21, label))),
  bytes(2, integer(idx)));
}

test('generation metrics count cache writes once and use streaming time alone', () => {
  const data = decodeGeneration(fixture());
  const sample = summarizeGenerations([data, data], 2);
  assert.equal(sample.model, 'Test Agent');
  assert.equal(sample.effort, 'High');
  assert.equal(sample.promptTokens, 100);
  assert.equal(sample.hitRate, 0.6);
  assert.equal(sample.outputTokens, 100);
  assert.equal(sample.reasoningTokens, 11);
  assert.equal(sample.tokensPerSecond, 50);
  assert.equal(sample.firstTokenSeconds, 1.25);
  assert.equal(sample.turnOutputTokens, 100);
  assert.equal(sample.steps, 1);
});

test('older generations keep the model configuration name and omit missing rates', () => {
  const data = decodeGeneration(fixture({ label: '', streaming: 0, idx: 0 }));
  const sample = summarizeGenerations([data], 1);
  assert.equal(sample.model, 'test-agent');
  assert.equal(sample.tokensPerSecond, null);
  assert.equal(sample.turnOutputTokens, null);
  assert.equal(sample.turnSteps, 0);
  assert.equal(sample.turnHitRate, null);
  assert.equal(sample.turnPromptTokens, null);
  assert.equal(sample.turnCachedTokens, null);
  assert.equal(sample.lastPromptTokens, 100);
});

test('a round starts at the model step, counts pending calls and weights cache hits by input', () => {
  const prior = decodeGeneration(message(fixture(), number(2, 6)));
  const firstCall = decodeGeneration(fixture({ idx: 4, id: 'round-two' }));
  const secondCall = decodeGeneration(fixture({ idx: 5, id: 'more', cached: 0, written: 0, uncached: 300 }));
  const pending = decodeGeneration(message(bytes(1, bytes(21, 'Pending')), number(2, 7)));
  const sample = summarizeGenerations([prior, firstCall, firstCall, secondCall, pending], 3);
  assert.equal(sample.steps, 4);
  assert.equal(sample.measuredCalls, 3);
  assert.equal(sample.hitRate, 120 / 500);
  assert.equal(sample.turnSteps, 3);
  assert.equal(sample.turnHitRate, 60 / 400);
  assert.equal(sample.turnPromptTokens, 400);
  assert.equal(sample.turnCachedTokens, 60);
  assert.equal(sample.turnOutputTokens, 200);
  assert.equal(sample.lastPromptTokens, 300);
});

test('zero input and missing turn boundaries never produce a fabricated hit rate', () => {
  const call = decodeGeneration(fixture({ idx: 0, cached: 0, written: 0, uncached: 0 }));
  const sample = summarizeGenerations([call], 0);
  assert.equal(sample.turnSteps, 1);
  assert.equal(sample.turnHitRate, null);
  assert.equal(sample.turnPromptTokens, 0);
  assert.equal(sample.turnCachedTokens, 0);
  const agent = summarizeGenerations([call], null);
  assert.equal(agent.turnSteps, null);
  assert.equal(agent.turnPromptTokens, null);
  assert.equal(agent.turnHitRate, null);
});

test('window selection resolves full and truncated captions and leaves duplicate matches unresolved', () => {
  const title = 'Conversation about a very long plan';
  const rows = [{ id: first, title }, { id: second, title: 'A second chat' }];
  assert.equal(selectConversation(title.slice(0, 25) + '...', rows).id, first);
  assert.equal(selectConversation('A second chat - Workspace', rows).id, second);
  assert.equal(selectConversation('Antigravity', rows), null);
  assert.equal(selectConversation(title, [...rows, { id: second, title }]), null);
  assert.equal(selectConversation('Conversation about a very...', [...rows, { id: second, title: title + ' revised' }]), null);
  const edge = '123456789012345678901234';
  assert.equal(selectConversation((edge + ' - Workspace').slice(0, 25) + '...', [{ id: first, title: edge }]).id, first);
});

test('a WAL update changes only the selected conversation and a switch restores its cached statistics', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-bar-test-'));
  const folder = path.join(root, 'conversations');
  fs.mkdirSync(folder);
  const summary = new DatabaseSync(path.join(root, 'conversation_summaries.db'));
  const writer = new DatabaseSync(path.join(folder, first + '.db'));
  const other = new DatabaseSync(path.join(folder, second + '.db'));
  const store = new SessionStore(root);
  t.after(() => {
    store.close();
    summary.close();
    writer.close();
    other.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  summary.exec("CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, not_fully_idle INTEGER, last_user_input_time TEXT)");
  const put = summary.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)');
  put.run(first, 'Main chat', 0, null);
  put.run(second, 'Other chat', 0, null);
  for (const db of [writer, other]) {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER);'
      + ' CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); INSERT INTO steps VALUES (1,14),(2,132);');
  }
  writer.prepare('INSERT INTO gen_metadata VALUES (0,?)').run(fixture());
  assert.equal(store.read('Main chat').stats.outputTokens, 100);
  const previous = store.read('Main chat').stats;
  assert.equal(store.read('Main chat').stats, previous);
  assert.equal(store.read('Other chat').stats.steps, 0);
  assert.equal(store.read('Main chat').stats.outputTokens, 100);
  const restored = store.read('Main chat').stats;
  other.prepare('INSERT INTO gen_metadata VALUES (1,?)').run(fixture({ label: 'Other Model', output: 400 }));
  assert.equal(store.read('Main chat').stats, restored);
  assert.equal(store.read('Other chat').stats.model, 'Other Model');
  assert.equal(store.readId(second).stats.outputTokens, 400);

  writer.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(fixture({ output: 120 }));
  assert.equal(store.read('Main chat').stats.outputTokens, 120);
  writer.exec('INSERT INTO steps VALUES (3,14),(4,132)');
  const pending = store.read('Main chat').stats;
  assert.equal(pending.turnSteps, 0);
  assert.equal(pending.turnHitRate, null);
  assert.equal(pending.turnPromptTokens, null);
  assert.equal(pending.lastPromptTokens, 100);
  writer.prepare('INSERT INTO gen_metadata VALUES (1,?)').run(fixture({ id: 'response-two', idx: 4 }));
  const updated = store.read('Main chat').stats;
  assert.equal(updated.outputTokens, 220);
  assert.equal(updated.turnOutputTokens, 100);
  assert.equal(updated.turnSteps, 1);
  assert.equal(updated.turnHitRate, 0.6);
  assert.equal(updated.turnPromptTokens, 100);
  assert.equal(updated.turnCachedTokens, 60);
  assert.equal(updated.turns, 2);
  assert.equal(updated.tools, 2);
  assert.equal(store.read('Antigravity'), null);
  assert.equal(store.read('Other chat').stats.outputTokens, 400);
});

function historyFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-history-test-'));
  const folder = path.join(root, 'conversations');
  fs.mkdirSync(folder);
  const databases = [];
  const history = new HistoryStore(root);
  const live = new SessionStore(root);
  t.after(() => {
    history.close();
    live.close();
    for (const db of databases) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function open(id) {
    const db = new DatabaseSync(id ? path.join(folder, id + '.db') : path.join(root, 'conversation_summaries.db'));
    databases.push(db);
    if (id) db.exec('PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);'
      + ' CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)');
    return db;
  }
  return { history, live, open };
}

test('history lists only catalog metadata and groups distinct responses by model and local request day', t => {
  const { history, live, open } = historyFixture(t);
  const summary = open();
  summary.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, last_modified_time TEXT,'
    + ' workspace_uris TEXT, project_id TEXT, parent_conversation_id TEXT, agent_name TEXT, preview TEXT)');
  const put = summary.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const folders = JSON.stringify(['file:///C:/private-path/First%20project', 'file:///D:/other-folder']);
  put.run(first, 'Main chat\nextra-title', '2026-02-02T10:00:00Z', folders, 'project-secret', null, '', 'secret-preview');
  put.run(second, '', '2026-02-03T10:00:00Z', folders, 'project-secret', first, 'Worker', 'secret-preview');
  put.run('../../bad', '', null, '', null, null, null, null);
  const writer = open(first);
  const step = writer.prepare('INSERT INTO steps VALUES (?, ?, ?)');
  const date = (day, hour) => bytes(1, number(1, new Date(2026, 1, day, hour, 59, 59).getTime() / 1000));
  step.run(0, 14, null);
  step.run(1, 15, date(1, 22));
  step.run(2, 15, date(1, 23));
  step.run(3, 132, date(2, 0));
  step.run(4, 14, null);
  step.run(5, 15, date(2, 1));
  step.run(6, 15, date(2, 2));
  const insert = writer.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
  insert.run(0, fixture({ idx: 1, id: 'a' }));
  insert.run(1, message(fixture({ idx: 2, id: 'b', streaming: 0 }), bytes(2, integer(3))));
  insert.run(2, fixture({ idx: 2, id: 'b', output: 8000 }));
  insert.run(3, fixture({ idx: 5, id: 'c' }));
  insert.run(4, fixture({ idx: 6, id: 'd', label: 'Second model' }));
  const previous = live.readId(first).stats;
  const { sessions, timeZone } = history.list();
  assert.equal(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.deepEqual(sessions.map(s => s.id), [second, first]);
  assert.equal(sessions[0].kind, 'agent');
  assert.equal(sessions[0].title, 'Worker');
  assert.equal(sessions[0].parentThreadId, first);
  assert.equal(sessions[1].kind, 'chat');
  assert.equal(sessions[1].title, 'Main chat');
  assert.equal(sessions[1].projectName, 'First project');
  assert.match(sessions[0].projectKey, /^[0-9a-f]{16}$/);
  assert.equal(sessions[0].projectKey, sessions[1].projectKey);
  assert.doesNotMatch(JSON.stringify(sessions), /private-path|project-secret|other-folder|secret-preview|extra-title|rows/);

  const child = open(second);
  child.exec('INSERT INTO steps VALUES (0,15,NULL)');
  child.prepare('INSERT INTO gen_metadata VALUES (0,?)').run(fixture({ idx: 0 }));
  const { results } = history.read([first, second, first]);
  assert.equal(results.length, 2);
  assert.equal(results[1].rows[0].day, 'unknown');
  assert.equal(results[1].rows[0].requests, 1);
  assert.equal(results[0].turns, 2);
  assert.equal(results[0].tools, 1);
  assert.equal(results[0].rows.length, 3);
  assert.deepEqual(results[0].rows[0], {
    day: '2026-02-01', model: 'Test Agent', label: 'Test Agent', requests: 2, input: 200, cached: 120, writes: 20,
    output: 200, reasoning: 22, tokens: 400, generated: 100, generationMs: 2000, timedRequests: 1,
    firstTokenMs: 2500, firstTokenCount: 2, partial: false,
  });
  assert.deepEqual(results[0].rows.slice(1).map(r => [r.day, r.model]),
    [['2026-02-02', 'Test Agent'], ['2026-02-02', 'Second model']]);
  assert.equal(results[0].rows.reduce((sum, row) => sum + row.input, 0), previous.promptTokens);
  assert.equal(live.current, first);
  assert.equal(live.readId(first).stats, previous);
  assert.equal(live.readId(second).stats.steps, 1);

  const revision = history.list().sessions.find(s => s.id === first).revision;
  insert.run(5, fixture({ idx: 6, id: 'extra', label: 'Second model' }));
  assert.notEqual(history.list().sessions.find(s => s.id === first).revision, revision);
  assert.equal(history.read([first]).results[0].rows.at(-1).requests, 2);
});

test('history limits batches to known IDs and isolates missing files, invalid records and legacy schemas', t => {
  const { history, open } = historyFixture(t);
  assert.deepEqual(history.list().sessions, []);
  const summary = open();
  summary.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT)');
  const put = summary.prepare('INSERT INTO conversation_summaries VALUES (?, ?)');
  put.run(first, 'First');
  put.run(second, 'Second');
  const unknown = '00000000-0000-4000-8000-000000000003';
  open(unknown);
  const writer = open(first);
  writer.exec('ALTER TABLE steps DROP COLUMN metadata; INSERT INTO steps VALUES (1,14),(2,15)');
  writer.prepare('INSERT INTO gen_metadata VALUES (0,?)').run(fixture());
  writer.prepare('INSERT INTO gen_metadata VALUES (1,?)').run(Buffer.of(0x80));
  history.close();
  assert.throws(() => history.read(['../other']), RangeError);
  assert.throws(() => history.read(Array(7).fill(first)), RangeError);
  const { results } = history.read([second, unknown, first]);
  assert.deepEqual(results[0], { id: second, unavailable: true });
  assert.deepEqual(results[1], { id: unknown, unavailable: true });
  assert.equal(results[2].kind, 'chat');
  assert.equal(results[2].projectKey, 'unknown');
  assert.equal(results[2].rows[0].day, 'unknown');
  assert.equal(results[2].rows[0].tokens, 200);
  assert.equal(results[2].rows[0].partial, true);
  assert.equal(results[2].incomplete, true);
});
