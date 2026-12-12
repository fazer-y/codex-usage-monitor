'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createReport } = require('../desktop/dashboard-service');
const { aggregate, groupSessions, groupSelection, timeline, csv } = require('../desktop/dashboard/stats');

test('grouping a selected subagent follows the parent project in the conversation and project pickers', () => {
  const chats = [
    { id: 'root', kind: 'chat', projectKey: 'app', rows: [{ tokens: 48 }] },
    { id: 'agent', kind: 'agent', parentThreadId: 'root', rows: [{ tokens: 24 }] },
    { id: 'another', kind: 'chat', rows: [{ tokens: 5 }] },
  ];
  const selected = { ids: new Set(['agent']), projects: new Set(['unknown']), groupAgents: true };
  const filters = groupSelection(chats, selected);
  assert.deepEqual([...filters.ids], ['root']);
  assert.deepEqual([...filters.projects], ['app']);
  assert.equal(aggregate(chats, filters).all.tokens, 72);
  assert.deepEqual([...selected.ids], ['agent']);
  const all = groupSelection(chats, { ...selected, ids: new Set() });
  assert.deepEqual([...all.projects], ['app', 'unknown']);
  assert.equal(aggregate(chats, all).all.tokens, 77);
});

const a = '11111111-2222-3333-4444-555555555555';
const b = '11111111-2222-3333-4444-666666666666';
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/session-basic.jsonl'), 'utf8');
function dashboardFixture(id) {
  const records = fixture.replaceAll('sess_basic', id).trim().split('\n').map(line => JSON.parse(line));
  if (id === a) records[0].payload.cwd = 'C:\\PRIVATE_FOLDER\\Project';
  else records[0].payload.source = { subagent: { thread_spawn: { parent_thread_id: a } } };
  for (const { timestamp, payload } of records) {
    if (payload.type === 'task_started') payload.started_at = Date.parse(timestamp) / 1000;
  }
  records.push(
    { timestamp: '2026-06-30T03:05:09Z', type: 'response_item', payload: { type: 'function_call', call_id: 'tool' } },
    { timestamp: '2026-06-30T03:05:11Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'tool' } },
    { timestamp: '2026-06-30T03:05:12Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn_two',
      duration_ms: 12000, time_to_first_token_ms: 650 } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'SENSITIVE_CONTENT' } });
  return records.map(record => JSON.stringify(record)).join('\n') + '\n';
}

test('the dashboard reads local and archived sessions on demand and exposes only aggregate rows', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-history-'));
  const data = path.join(home, 'data');
  const index = createReport({ codexHome: home, userData: data });
  t.after(async () => {
    await index.close();
    assert.equal(path.dirname(home), os.tmpdir());
    assert.match(path.basename(home), /^cum-history-/);
    fs.rmSync(home, { recursive: true, force: true });
  });
  for (const [folder, id] of [['sessions', a], ['archived_sessions', b]]) {
    fs.mkdirSync(path.join(home, folder));
    fs.writeFileSync(path.join(home, folder, 'rollout-' + id + '.jsonl'), dashboardFixture(id));
  }
  const first = await index.query();
  assert.equal(first.sessions.length, 2);
  assert.equal(first.sessions.find(r => r.id === b).archived, true);
  assert.equal(fs.existsSync(data), false);
  const result = await index.query([a, b, b, '../outside']);
  assert.equal(result.results.length, 3);
  assert.equal(result.results[2].unavailable, true);
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE_CONTENT|PRIVATE_FOLDER|\.jsonl|rollout_path/);
  const [parent, agent] = result.results;
  assert.match(parent.projectKey, /^[a-f0-9]{16}$/);
  assert.equal(parent.projectName, 'Project');
  assert.equal(agent.projectKey, 'unknown');
  assert.equal(agent.kind, 'agent');
  assert.equal(agent.parentThreadId, a);
  const last = agent.rows.find(row => row.model === 'gpt-5.4-mini');
  assert.equal(last.generated, 200);
  assert.equal(last.generationMs, 8000);
  assert.equal(last.timedRequests, 1);
  assert.equal(last.firstTokenMs, 650);
  assert.equal(last.firstTokenCount, 1);
  assert.equal(last.toolMs, 2000);
  const stats = aggregate(result.results, {});
  assert.equal(stats.all.input, 4400);
  assert.equal(stats.all.requests, 4);
  assert.equal(stats.all.usd, 0.01609);
  assert.equal(stats.models.length, 2);
  const grouped = aggregate(result.results, { groupAgents: true, projects: new Set([parent.projectKey]) });
  assert.deepEqual(grouped.all, stats.all);
  assert.equal(grouped.chats.length, 1);
  assert.equal(grouped.chats[0].agents, 1);
  assert.equal(grouped.all.toolMs, 4000);
  assert.equal(grouped.all.ttft, 650);
  assert.equal(grouped.all.speed, 600000 / 22000);
  assert.doesNotMatch(csv(grouped.detail), /PRIVATE_FOLDER|SENSITIVE_CONTENT/);
  // A tool can finish on a day that has no billable model request.
  const tool = [
    { timestamp: '2026-07-02T03:05:10Z', type: 'response_item', payload: { type: 'function_call', call_id: 'later' } },
    { timestamp: '2026-07-02T03:05:13Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'later' } },
  ];
  fs.appendFileSync(path.join(home, 'sessions', 'rollout-' + a + '.jsonl'), tool.map(row => JSON.stringify(row)).join('\n') + '\n');
  assert.notEqual((await index.query()).sessions.find(s => s.id === a).revision,
    first.sessions.find(s => s.id === a).revision);
  const updated = aggregate((await index.query([a, b])).results, {});
  const timingOnly = updated.detail.find(row => !row.requests);
  assert.equal(timingOnly.toolMs, 3000);
  assert.equal(timingOnly.usd, 0);
  assert.equal(updated.all.partial, false);
  assert.equal(updated.all.usd, stats.all.usd);
});

const sessions = [
  { id: a, title: 'A', kind: 'chat', rows: [
    { day: '2026-01-01', model: 'x', input: 10, cached: 10, tokens: 20, output: 10, usd: 1 },
    { day: '2026-01-03', model: 'y', input: 100, cached: 60, tokens: 140, output: 40, usd: 3 },
  ] },
  { id: b, title: 'B', kind: 'agent', rows: [
    { day: '2026-01-03', model: 'x', input: 90, cached: 0, tokens: 100, output: 10, partial: true },
  ] },
];
test('multi-select intersects models, sessions, kinds and inclusive dates using weighted cache hits', () => {
  const report = aggregate(sessions, {});
  assert.equal(report.all.hit, 0.35);
  assert.equal(report.all.tokens, 260);
  assert.equal(report.all.usd, 4);
  assert.equal(report.all.partial, true);
  assert.equal(aggregate(sessions, { kind: 'chat' }).all.partial, false);
  assert.equal(aggregate(sessions, { from: '2026-01-04' }).all.hit, null);
  const picked = aggregate(sessions, { from: '2026-01-03', to: '2026-01-03', models: new Set(['x']), ids: new Set([a, b]) });
  assert.equal(picked.chats[0].key, b);
  assert.equal(picked.all.tokens, 100);
  assert.equal(picked.all.hit, 0);
  assert.equal(aggregate(sessions, { ids: new Set([a]), kind: 'agent' }).chats.length, 0);
});

test('grouping follows nested agents once and honors project, ID, model and type filters', () => {
  const root = { ...sessions[0], projectKey: 'one', projectName: 'Work', turns: 2, tools: 1 };
  const agent = { ...sessions[1], parentThreadId: a, projectKey: 'two', projectName: 'Work', turns: 1, tools: 2 };
  const child = { id: 'child', title: 'C', kind: 'agent', parentThreadId: b, turns: 2, tools: 5,
    rows: [{ day: '2026-01-04', model: 'z', tokens: 30 }, { day: '2026-01-05', model: 'z', tokens: 40 }] };
  const fork = { ...root, id: 'fork', kind: 'fork', parentThreadId: a, projectKey: 'two' };
  const data = [child, agent, root, fork];
  const options = { groupAgents: true };
  const roots = groupSessions(data.values(), options);
  assert.equal(roots.get(child.id), root);
  assert.equal(roots.get(fork.id), fork);
  const report = aggregate([...data, child], options);
  assert.deepEqual(report.all, aggregate(data, {}).all);
  assert.deepEqual(report.projects.map(p => [p.key, p.label, p.tokens]), [['one', 'Work', 330], ['two', 'Work', 160]]);
  assert.equal(report.chats[0].agents, 2);
  assert.equal(report.chats[0].last, '2026-01-05');
  assert.equal(report.chats[0].turns, 5);
  assert.equal(report.chats[0].tools, 8);
  assert.equal(report.detail[0].title, 'C');
  assert.equal(report.detail[0].groupTitle, 'A');
  assert.equal(report.detail[0].projectName, 'Work');
  assert.equal(aggregate(data, { ...options, ids: new Set([a, b]) }).all.tokens, 330);
  assert.equal(aggregate(data, { ...options, ids: new Set([b]) }).all.tokens, 100);
  assert.equal(aggregate(data, { ...options, projects: new Set(['two']) }).all.tokens, 160);
  assert.equal(aggregate(data, { projects: new Set(['two']) }).all.tokens, 260);
  assert.equal(aggregate(data, { projects: new Set(['unknown']) }).all.tokens, 70);
  const picked = aggregate(data, { ...options, ids: new Set([a]), projects: new Set(['one']),
    models: new Set(['z']), from: '2026-01-05' });
  assert.equal(picked.chats[0].key, a);
  assert.equal(picked.chats[0].tokens, 40);
  assert.equal(picked.chats[0].agents, 1);
  assert.equal(picked.chats[0].turns, undefined);
  assert.deepEqual(aggregate(data, { ...options, kind: 'agent' }).chats.map(chat => chat.key), [b, 'child']);
  assert.equal(aggregate(data, { ...options, kind: 'chat' }).all.tokens, 160);
});

test('orphaned agents and cyclic links keep their usage regardless of catalog order', () => {
  const links = [['x', 'y'], ['y', 'x'], ['nested', 'x'], ['self', 'self'], ['orphan', 'missing'],
    ['grandchild', 'orphan'], ['lonely', 'unavailable']];
  const agents = links.map(([id, parentThreadId]) => ({ id, kind: 'agent', parentThreadId,
    rows: [{ day: '2026-01-03', model: 'x', tokens: 1 }] }));
  agents.push({ id: 'unavailable', unavailable: true });
  for (const order of [agents, agents.toReversed()]) {
    const report = aggregate(order, { groupAgents: true });
    assert.equal(report.all.tokens, links.length);
    assert.deepEqual(Object.fromEntries(report.chats.map(chat => [chat.key, chat.tokens])),
      { x: 2, y: 1, self: 1, orphan: 2, lonely: 1 });
  }
});

test('daily, project, model and trend timing use covered tokens, duration and first-token sample counts', () => {
  const rows = [
    { day: '2026-01-01', model: 'x', generated: 50, generationMs: 1000, timedRequests: 1,
      firstTokenMs: 2000, firstTokenCount: 1, toolMs: 500 },
    { day: '2026-01-02', model: 'x', generated: 90, generationMs: 3000, timedRequests: 3,
      firstTokenMs: 1000, firstTokenCount: 3, toolMs: 100 },
    { day: '2026-01-02', model: 'y', output: 1000, requests: 1 },
  ];
  const report = aggregate([{ ...sessions[0], rows }], {});
  const [bucket] = timeline(report, { from: '2026-01-01', to: '2026-12-31' });
  for (const group of [report.all, report.chats[0], report.projects[0], report.models[0], bucket, bucket.parts.get('x')]) {
    assert.equal(group.speed, 35);
    assert.equal(group.ttft, 750);
    assert.equal(group.timedRequests, 4);
    assert.equal(group.toolMs, 600);
  }
  assert.equal(report.dates[1].speed, 30);
  assert.equal(report.dates[1].ttft, 1000 / 3);
  assert.equal(report.models[1].speed, null);
  assert.equal(report.models[1].ttft, null);
});

test('trend preserves totals across gaps and groups long ranges into bounded intervals', () => {
  const report = aggregate(sessions, {});
  assert.deepEqual(timeline(report, {}, '2026-02-01').map(p => p.tokens), [20, 0, 240]);
  const points = timeline(report, { from: '2025-01-01', to: '2026-01-04' });
  assert.ok(points.length <= 84);
  assert.equal(points.reduce((sum, p) => sum + p.tokens, 0), 260);
  assert.equal(points.at(-1).end, '2026-01-04');
});
test('CSV exports exact filtered counts and escapes spreadsheet formulas and quoted titles', () => {
  const report = aggregate(sessions, { models: new Set(['y']) });
  report.detail[0].title = '=SUM("A",1)';
  report.detail[0].projectName = '@project';
  report.detail[0].groupTitle = '+group';
  const data = csv(report.detail);
  assert.equal(data.split('\r\n').length, 2);
  assert.match(data, /"'=SUM\(""A"",1\)"/);
  assert.match(data, /projectName,groupTitle/);
  assert.match(data, /generated,generationMs,timedRequests,firstTokenMs,firstTokenCount,toolMs/);
  assert.match(data, /"'@project","'\+group"/);
  assert.match(data, /"140"/);
  assert.doesNotMatch(data, /"2026-01-01"/);
});
