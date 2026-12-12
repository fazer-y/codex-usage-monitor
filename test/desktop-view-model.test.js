'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { snapshotToViewModel: createViewModel } = require('../desktop/view-model');
const snapshotToViewModel = snapshot => createViewModel(snapshot, Date.now(), 'zh-CN');
const { summarizeSessionFile } = require('./helpers/session-summary');

test('snapshotToViewModel renders waiting state', () => {
  const vm = snapshotToViewModel({
    status: 'waiting',
    codexHome: '/tmp/codex',
    transcriptPath: null,
    summary: null,
    message: 'No Codex session JSONL files found under /tmp/codex.',
    generatedAt: '2026-06-30T00:00:00.000Z',
  });

  assert.equal(vm.status, 'waiting');
  assert.equal(vm.title, '等待会话');
  assert.equal(vm.metrics.length, 0);
  assert.match(vm.footer, /本地/);
});

test('snapshotToViewModel renders usage rows from a summary', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  const vm = snapshotToViewModel({
    status: 'ready',
    codexHome: '/tmp/codex',
    transcriptPath: '/tmp/codex/sessions/session-basic.jsonl',
    summary,
    message: 'Usage loaded from local Codex session files.',
    generatedAt: '2026-06-30T00:00:00.000Z',
  });

  assert.equal(vm.status, 'ready');
  assert.equal(vm.title, 'GPT-5.4 mini');
  assert.equal(vm.subtitle, 'medium');
  assert.equal(vm.metrics.find(metric => metric.kind === 'context').value, '12%');
  assert.equal(vm.metrics.find(metric => metric.kind === 'steps').value, '第1步');
  assert.equal(vm.metrics.find(metric => metric.kind === 'tools').value, '0次');
  assert.equal(vm.rows.some((row) => row.label === '本轮'), true);
  assert.equal(vm.rows.some((row) => row.label === 'Source'), false);
  assert.equal(JSON.stringify(vm).includes('session-basic.jsonl'), false);
  assert.match(vm.cost, /API/);
});

test('wide-strip metrics use current-turn output, tool count and recorded latency', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  summary.currentTurn = { steps: 8, toolCalls: 5, durationMs: 10000, timeToFirstTokenMs: 420,
    usage: { inputTokens: 2000, outputTokens: 500 }, generation: { outputTokens: 500, durationMs: 4000, requestCount: 8 } };
  const vm = snapshotToViewModel({ status: 'ready', summary });
  assert.equal(vm.metrics.find(metric => metric.kind === 'speed').label, '吞吐');
  assert.equal(vm.metrics.find(metric => metric.kind === 'speed').value, '125.0 token/s');
  assert.equal(vm.metrics.find(metric => metric.kind === 'tools').value, '5次');
  assert.equal(vm.metrics.find(metric => metric.kind === 'output').value, '500');
  assert.equal(vm.metrics.find(metric => metric.kind === 'ttft').value, '420ms');
  assert.deepEqual(vm.metrics.map(item => item.kind), ['speed', 'cache', 'turnCache', 'context', 'tokens', 'steps',
    'turns', 'tools', 'elapsed', 'ttft', 'output', 'cost', 'remaining', 'compactions', 'quota5h', 'quota7d']);
});

test('turn cache uses all inputs this turn and keeps the session and last request distinct', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  const view = () => createViewModel({ status: 'ready', summary });
  summary.currentTurn.usage = { inputTokens: 3000, cachedInputTokens: 1000 };
  const vm = view();
  const turn = vm.metrics.find(item => item.kind === 'turnCache');
  assert.equal(turn.value, '33.3%');
  assert.equal(turn.percent, 33.3);
  assert.equal(vm.metrics.find(item => item.kind === 'cache').value, '40.9%');
  assert.match(turn.description, /1,000 \/ 3,000/);
  assert.match(turn.description, /Latest request hit rate 50%/);
  assert.equal(vm.rows.find(row => row.label === turn.label).tooltip, turn.description);
  summary.currentTurn.usage.cachedInputTokens = 0;
  assert.equal(view().metrics.find(item => item.kind === 'turnCache').value, '0%');
  summary.currentTurn = { steps: 0, usage: { inputTokens: 0, cachedInputTokens: 0 } };
  const pending = view().metrics.find(item => item.kind === 'turnCache');
  assert.equal(pending.value, '—');
  assert.equal(pending.percent, null);
  assert.doesNotMatch(pending.description, /50%/);
  assert.equal(view().metrics.find(item => item.kind === 'ttft').value, '—');
});

test('headroom and local compaction time remain visible in details while stale context waits for usage', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  const last = new Date(2026, 5, 30, 12, 34, 56);
  Object.assign(summary, { compactionCount: 2, lastCompactedAt: last.toISOString(), contextRemainingTokens: 8800 });
  const vm = snapshotToViewModel({ status: 'ready', summary });
  const remaining = vm.metrics.find(item => item.kind === 'remaining');
  assert.equal(remaining.value, '8.8k');
  assert.match(remaining.description, /1,200 \/ 10,000/);
  assert.equal(vm.metrics.find(item => item.kind === 'compactions').value, '2');
  assert.match(vm.rows.find(row => row.label === '压缩').value, /12:34/);
  assert.match(vm.rows.find(row => row.label === '上下文').value, /12%.*8\.8k/);
  const stale = snapshotToViewModel({ status: 'ready', summary: { ...summary, contextRemainingTokens: null, contextUsedPercent: null } });
  for (const kind of ['context', 'remaining']) {
    const item = stale.metrics.find(item => item.kind === kind);
    assert.equal(item.value, '—');
    assert.match(item.description, /等待压缩/);
  }
  assert.doesNotMatch(stale.rows.find(row => row.label === '上下文').value, /12%|8\.8k/);
});

test('quota windows show remaining capacity and local reset time, tick by minute, and expire independently', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  const reset = new Date(2026, 5, 30, 16, 45, 20).getTime();
  summary.rateLimits = {
    primary: { usedPercent: 17.3, windowMinutes: 10080, resetsAt: reset / 1000 + 86400 },
    secondary: { usedPercent: 42, windowMinutes: 300, resetsAt: reset / 1000 },
  };
  summary.rateLimitsRecordedAt = new Date(reset - 7200000).toISOString();
  const view = (ms, locale) => createViewModel({ status: 'ready', summary }, ms, locale);
  const vm = view(reset - 3_601_000);
  const [short, week] = vm.metrics.slice(-2);
  assert.equal(short.percent, 58);
  assert.equal(week.percent, 82.7);
  assert.match(vm.rows[1].value, /58% left.*42% used/);
  assert.equal(vm.rows[1].tooltip, short.description);
  assert.match(short.description, /1h 1m.*06\/30\/2026.*16:45/);
  assert.match(short.description, /Recorded.*14:45/);
  assert.match(week.description, /1d 1h 1m/);
  assert.match(view(reset - 1).metrics.at(-2).description, /in 1m/);
  const expired = view(reset);
  assert.equal(expired.metrics.at(-2).value, 'Expired');
  assert.equal(expired.metrics.at(-2).percent, null);
  assert.doesNotMatch(expired.rows.find(row => row.label === '5h quota').tooltip, /58%|42%/);
  assert.equal(expired.metrics.at(-1).value, '82.7%');
  assert.match(view(reset - 60000, 'zh-TW').metrics.at(-2).description, /1\s*分鐘後重設/);
  assert.equal(view(reset, 'zh-CN').metrics.at(-2).value, '已过期');
});

test('weekly-only, missing and nonstandard quota windows never substitute for a valid five-hour reading', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  const now = Date.parse('2026-06-30T00:00:00Z');
  const view = (primary, secondary) => createViewModel({ status: 'ready', summary: {
    ...summary, rateLimits: { primary, secondary },
  } }, now);
  const weekly = { windowMinutes: 10080, usedPercent: 100, resetsAt: now / 1000 + 60 };
  const other = { windowMinutes: 60, label: '1h', usedPercent: 15, resetsAt: now / 1000 + 120 };
  const vm = view(weekly, other);
  assert.equal(vm.metrics.at(-2).value, '—');
  assert.equal(vm.metrics.at(-1).value, '0%');
  assert.match(vm.rows.find(row => row.label === '1h quota').value, /85%/);
  const missing = view({ windowMinutes: 300, usedPercent: 0, resetsAt: null }, { ...weekly, usedPercent: null });
  for (const item of missing.metrics.slice(-2)) {
    assert.equal(item.value, '—');
    assert.equal(item.percent, null);
  }
  assert.match(missing.metrics.at(-2).description, /Reset time unavailable/);
  assert.match(missing.metrics.at(-1).description, /No usage/);
});

test('unknown prices keep token metrics and display an unavailable cost', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  summary.model = 'unknown';
  summary.modelName = 'unknown';
  summary.cost = { usd: null, knownUsd: 0, complete: false, breakdown: {} };
  const vm = snapshotToViewModel({ status: 'ready', summary });
  assert.equal(vm.title, '等待模型信息');
  assert.equal(vm.metrics.find(metric => metric.kind === 'cost').value, '—');
  assert.equal(vm.metrics.find(metric => metric.kind === 'tokens').value, '2.5k');
  assert.equal(vm.rows.some(row => row.label === '费用明细'), false);
});

test('Fast mode follows the recorded service tier without leaking between conversations', async () => {
  const summary = await summarizeSessionFile(path.join(__dirname, 'fixtures', 'session-basic.jsonl'));
  for (const serviceTier of ['priority', 'fast', 'ultrafast']) {
    assert.equal(snapshotToViewModel({ status: 'ready', summary: { ...summary, serviceTier } }).fastMode, true);
  }
  for (const serviceTier of [null, 'default', 'auto', 'flex', 'unknown']) {
    assert.equal(snapshotToViewModel({ status: 'ready', summary: { ...summary, serviceTier } }).fastMode, false);
  }
});
