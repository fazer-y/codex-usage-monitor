'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createReport } = require('../desktop/dashboard-service');
const { aggregate, timeline, csv } = require('../desktop/dashboard/stats');

const a = '11111111-2222-3333-4444-555555555555';
const b = '11111111-2222-3333-4444-666666666666';
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/session-basic.jsonl'), 'utf8');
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
    fs.writeFileSync(path.join(home, folder, 'rollout-' + id + '.jsonl'), fixture.replaceAll('sess_basic', id) +
      JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'SENSITIVE_CONTENT' } }) + '\n');
  }
  const first = await index.query();
  assert.equal(first.sessions.length, 2);
  assert.equal(first.sessions.find(r => r.id === b).archived, true);
  assert.equal(fs.existsSync(data), false);
  const result = await index.query([a, b, b, '../outside']);
  assert.equal(result.results.length, 3);
  assert.equal(result.results[2].unavailable, true);
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE_CONTENT|\.jsonl|rollout_path/);
  const stats = aggregate(result.results, {});
  assert.equal(stats.all.input, 4400);
  assert.equal(stats.all.requests, 4);
  assert.equal(stats.all.usd, 0.01609);
  assert.equal(stats.models.length, 2);
  fs.appendFileSync(path.join(home, 'sessions', 'rollout-' + a + '.jsonl'), '\n');
  assert.notEqual((await index.query()).sessions.find(s => s.id === a).revision,
    first.sessions.find(s => s.id === a).revision);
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
  const data = csv(report.detail);
  assert.equal(data.split('\r\n').length, 2);
  assert.match(data, /"'=SUM\(""A"",1\)"/);
  assert.match(data, /"140"/);
  assert.doesNotMatch(data, /"2026-01-01"/);
});
