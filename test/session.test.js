'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const test = require('node:test');

const { summarizeSessionFile } = require('./helpers/session-summary');
const { createSessionAccumulator, findLatestSessionFile } = require('../lib/session');

const fixture = path.join(__dirname, 'fixtures', 'session-basic.jsonl');

test('summarizeSessionFile extracts Codex usage, model, effort, context, limits, and cost', async () => {
  const summary = await summarizeSessionFile(fixture);

  assert.equal(summary.sessionId, 'sess_basic');
  assert.equal(summary.model, 'gpt-5.4-mini');
  assert.equal(summary.modelName, 'GPT-5.4 mini');
  assert.equal(summary.reasoningEffort, 'medium');
  assert.equal(summary.turnCount, 2);
  assert.equal(summary.contextWindow, 10000);
  assert.equal(summary.contextUsedPercent, 12);
  assert.equal(summary.contextRemainingTokens, 8800);
  assert.equal(summary.compactionCount, 0);
  assert.equal(summary.lastCompactedAt, null);
  assert.equal(summary.latestUsage.inputTokens, 1200);
  assert.equal(summary.latestUsage.cachedInputTokens, 600);
  assert.equal(summary.latestUsage.cacheHitPercent, 50);
  assert.equal(summary.totalUsage.inputTokens, 2200);
  assert.equal(summary.totalUsage.cachedInputTokens, 900);
  assert.equal(summary.totalUsage.cacheHitPercent, 40.9);
  assert.equal(summary.rateLimits.primary.usedPercent, 42);
  assert.equal(summary.rateLimits.primary.label, '5h');
  assert.equal(summary.rateLimits.secondary.label, '7d');
  assert.equal(summary.rateLimitsRecordedAt, '2026-06-30T03:05:08.000Z');
  assert.equal(summary.planType, 'prolite');
  assert.equal(summary.cost.complete, true);
  assert.equal(summary.cost.perModel.length, 2);
  assert.ok(summary.cost.usd > 0);
});

test('summarizeSessionFile returns null for missing files', async () => {
  assert.equal(await summarizeSessionFile(path.join(__dirname, 'fixtures', 'missing.jsonl')), null);
});

function session(meta = {}) {
  let acc = createSessionAccumulator('example.jsonl');
  const add = (type, payload, timestamp, ordinal) => {
    acc.consumeLine(JSON.stringify({ timestamp, ordinal, type, payload }));
  };
  add('session_meta', { id: 'example', ...meta });
  return {
    add, read: () => acc.snapshot(),
    restart() { acc = createSessionAccumulator('example.jsonl', JSON.parse(JSON.stringify(acc.checkpoint()))); },
  };
}

test('context waits for observed input and invalidates stale usage until a new request after compaction', () => {
  const { add, read, restart } = session();
  add('event_msg', { type: 'task_started', turn_id: 'turn', model_context_window: 1000 });
  assert.equal(read().contextUsedPercent, null);
  assert.equal(read().contextRemainingTokens, null);
  const usage = { input_tokens: 950, output_tokens: 100, total_tokens: 1050 };
  const first = { turn_id: 'turn', usage, thread_token_usage: usage };
  add('token_usage_record', first);
  assert.equal(read().contextRemainingTokens, 50);
  const at = '2026-12-01T10:00:00.000Z';
  add('event_msg', { type: 'item_started', item: { type: 'ContextCompaction' } }, at);
  add('event_msg', { type: 'item_completed', item: { type: 'CommandExecution' } }, at);
  assert.equal(read().compactionCount, 0);
  add('compacted', { window_id: 'second', latest_token_usage_record: first }, at);
  restart();
  add('turn_context', { turn_id: 'turn', model_context_window: 1200 });
  add('event_msg', { type: 'token_count', info: { last_token_usage: usage, total_token_usage: usage } });
  add('event_msg', { type: 'context_compacted' }, at);
  const completed = { type: 'item_completed', turn_id: 'turn', item: { type: 'ContextCompaction', id: 'one' } };
  add('event_msg', completed, '2026-12-01T10:00:00.100Z');
  add('event_msg', completed, '2026-12-01T10:00:00.101Z');
  add('token_usage_record', first);
  const stale = read();
  assert.equal(stale.compactionCount, 1);
  assert.equal(stale.lastCompactedAt, at);
  assert.equal(stale.contextRemainingTokens, null);
  assert.equal(stale.contextUsedPercent, null);
  assert.equal(stale.latestUsage.inputTokens, 950);
  assert.equal(stale.totalUsage.totalTokens, 1050);
  add('token_usage_record', { turn_id: 'turn', usage: { input_tokens: 120, total_tokens: 120 },
    thread_token_usage: { input_tokens: 1070, output_tokens: 100, total_tokens: 1170 } });
  assert.equal(read().contextRemainingTokens, 1080);
  assert.equal(read().contextUsedPercent, 10);
  add('event_msg', { type: 'item_completed', item: { type: 'context_compaction', id: 'two' } },
    '2026-12-01T18:00:01+08:00');
  assert.equal(read().compactionCount, 2);
  assert.equal(read().lastCompactedAt, '2026-12-01T10:00:01.000Z');
  assert.equal(read().contextRemainingTokens, null);
});

test('missing context values remain unknown, and inputs over the window leave no headroom', () => {
  const { add, read } = session();
  add('turn_context', { model_context_window: 100 });
  add('event_msg', { type: 'token_count', info: { total_token_usage: { total_tokens: 150 } } });
  assert.equal(read().contextUsedPercent, null);
  assert.equal(read().contextRemainingTokens, null);
  add('event_msg', { type: 'token_count', info: {
    total_token_usage: { input_tokens: 120, total_tokens: 270 }, last_token_usage: { input_tokens: 120, total_tokens: 120 },
  } });
  assert.equal(read().contextRemainingTokens, 0);
  add('turn_context', { model_context_window: -1 });
  assert.equal(read().contextUsedPercent, null);
  assert.equal(read().contextRemainingTokens, null);
  add('event_msg', { type: 'context_compacted' }, 'bad-timestamp');
  assert.equal(read().compactionCount, 1);
  assert.equal(read().lastCompactedAt, null);
});

test('fork history and parent completion events do not count as local compactions', () => {
  const { add, read, restart } = session({ forked_from_id: 'base', forked_from_ordinal_exclusive: 42,
    timestamp: '2026-12-01T00:00:00Z' });
  add('compacted', { window_id: 'base-window' }, '2026-12-01T00:00:00Z', 41);
  add('event_msg', { type: 'context_compacted' }, '2026-11-30T23:59:59Z');
  restart();
  add('compacted', { latest_token_usage_record: { thread_id: 'base' } }, null, 43);
  add('event_msg', { type: 'item_completed', thread_id: 'base', item: { type: 'ContextCompaction' } }, null, 44);
  assert.equal(read().compactionCount, 0);
  add('compacted', { window_id: 'own', window_number: 57 }, '2026-12-01T00:00:01Z', 45);
  add('compacted', { window_id: 'own', window_number: 57 }, '2026-12-01T00:00:01Z', 45);
  add('compacted', { window_id: 'next' }, '2026-12-01T00:00:02Z', 46);
  assert.equal(read().compactionCount, 2);
  assert.equal(read().lastCompactedAt, '2026-12-01T00:00:02.000Z');
});

test('quota snapshots keep reported windows and distinguish unknown limits from explicit zero', () => {
  const { add, read, restart } = session();
  const quota = (limits, at) => add('event_msg', { type: 'token_count', info: null, rate_limits: limits }, at);
  for (const used_percent of [null, undefined, false, '', 'bad', -1, 120]) {
    quota({ primary: { window_minutes: 300, used_percent } }, '2026-12-01T00:00:00Z');
  }
  assert.deepEqual(read().rateLimits, { primary: null, secondary: null });
  assert.equal(read().rateLimitsRecordedAt, null);
  const primary = { window_minutes: 10080, used_percent: 35.67, resets_at: 1796688000000 };
  const secondary = { window_minutes: 300, used_percent: 0, resets_at: 1796120400 };
  quota({ limit_id: 'codex', primary, secondary, plan_type: 'pro' }, '2026-12-01T08:00:01+08:00');
  restart();
  quota({ limit_id: 'another_feature', primary: secondary, plan_type: 'other' }, '2026-12-01T00:00:02Z');
  quota({ primary: null, secondary: { window_minutes: 60, used_percent: 12 } }, '2026-12-01T00:00:03Z');
  quota({ primary: secondary }, '2026-12-01T00:00:00Z');
  assert.deepEqual(read().rateLimits, {
    primary: { label: '7d', windowMinutes: 10080, usedPercent: 35.7, resetsAt: 1796688000 },
    secondary: { label: '5h', windowMinutes: 300, usedPercent: 0, resetsAt: 1796120400 },
  });
  assert.equal(read().rateLimitsRecordedAt, '2026-12-01T00:00:01.000Z');
  assert.equal(read().planType, 'pro');
  quota({ primary: { ...primary, resets_at: null } }, '2026-12-01T00:00:04Z');
  assert.equal(read().rateLimits.secondary, null);
  assert.equal(read().rateLimits.primary.resetsAt, null);
  assert.equal(read().rateLimits.primary.windowMinutes, 10080);
  assert.equal(read().rateLimitsRecordedAt, '2026-12-01T00:00:04.000Z');
  assert.equal(read().requestCount, 0);
});

test('project grouping normalizes Windows paths, preserves only basenames and recognizes nested parent metadata', () => {
  const { add, read, restart } = session({ cwd: '\\\\?\\D:\\Private\\Team\\App\\', parent_thread_id: 'parent' });
  add('turn_context', { cwd: 'D:/different/folder' });
  restart();
  const first = read();
  assert.equal(first.projectName, 'App');
  assert.match(first.projectKey, /^[0-9a-f]{16}$/);
  assert.doesNotMatch(JSON.stringify(first), /Private|Team|different/);
  assert.equal(first.parentThreadId, 'parent');
  assert.equal(first.kind, 'agent');
  const child = session({ source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } } });
  child.add('turn_context', { cwd: 'd:/private/team/other/../app' });
  assert.equal(child.read().parentThreadId, 'parent');
  assert.equal(child.read().projectKey, first.projectKey);
  assert.notEqual(session({ cwd: 'D:/Other/App' }).read().projectKey, first.projectKey);
  assert.equal(session().read().projectKey, null);
  assert.equal(session().read().projectName, null);
});

test('a turn crossing midnight keeps first-token timing with its first request when models change across restarts', () => {
  const { add, read, restart } = session();
  const stamp = second => new Date(2026, 10, 30, 23, 59, 50 + second).toISOString();
  add('event_msg', { type: 'task_started', turn_id: 'turn' }, stamp(0));
  const first = { input_tokens: 40, output_tokens: 10, total_tokens: 50 };
  add('token_usage_record', { turn_id: 'turn', model: 'one', usage: first, thread_token_usage: first }, stamp(2));
  add('response_item', { type: 'function_call', call_id: 'a' }, stamp(4));
  add('response_item', { type: 'function_call', call_id: 'b' }, stamp(5));
  restart();
  add('turn_context', { turn_id: 'turn', model: 'two' }, stamp(6));
  add('response_item', { type: 'function_call_output', call_id: 'a' }, stamp(10));
  add('response_item', { type: 'function_call_output', call_id: 'b' }, stamp(11));
  const second = { turn_id: 'turn', model: 'two', usage: { input_tokens: 50, output_tokens: 30, total_tokens: 80 },
    thread_token_usage: { input_tokens: 90, output_tokens: 40, total_tokens: 130 } };
  add('token_usage_record', second, stamp(14));
  add('token_usage_record', second, stamp(15));
  add('turn_context', { turn_id: 'turn', model: 'three' }, stamp(16));
  restart();
  const complete = { type: 'task_complete', turn_id: 'turn', duration_ms: 17000, time_to_first_token_ms: 400 };
  add('event_msg', complete, stamp(17));
  add('event_msg', complete, stamp(18));
  const s = read();
  assert.equal(s.toolDurationMs, 12000);
  assert.equal(s.requestCount, 2);
  assert.equal(s.models.three, undefined);
  assert.deepEqual(s.models.one.generation, { outputTokens: 10, durationMs: 2000, requestCount: 1 });
  assert.deepEqual(s.models.two.generation, { outputTokens: 30, durationMs: 3000, requestCount: 1 });
  assert.deepEqual(s.models.one.firstToken, { durationMs: 400, count: 1 });
  assert.deepEqual(s.models.two.firstToken, { durationMs: 0, count: 0 });
  assert.equal(s.models.one.toolDurationMs, 12000);
  assert.equal(s.models.two.toolDurationMs, 0);
  assert.deepEqual(s.daily['2026-11-30'].one, s.models.one);
  assert.deepEqual(s.daily['2026-12-01'].two, s.models.two);
});

test('interrupted turns count only explicit first-token samples once, including after checkpoint restore', () => {
  const { add, read, restart } = session();
  const stamp = seconds => new Date(2026, 11, 1, 12, 0, seconds).toISOString();
  const request = (turn_id, model, n) => add('token_usage_record', {
    turn_id, model, usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
    thread_token_usage: { input_tokens: 20 * n, output_tokens: 10 * n, total_tokens: 30 * n },
  }, stamp(n * 2));
  add('event_msg', { type: 'task_started', turn_id: 'a' }, stamp(0));
  request('a', 'one', 1);
  add('event_msg', { type: 'turn_aborted', turn_id: 'a' }, stamp(3));
  assert.equal(read().models.one.firstToken.count, 0);
  add('event_msg', { type: 'task_started', turn_id: 'b' }, stamp(3));
  request('b', 'two', 2);
  restart();
  request('b', 'three', 3);
  const abort = { type: 'turn_aborted', turn_id: 'b', duration_ms: 4000, time_to_first_token_ms: 250 };
  add('event_msg', abort, stamp(7));
  restart();
  add('event_msg', abort, stamp(7));
  const s = read();
  assert.equal(s.currentTurn.status, 'interrupted');
  assert.equal(s.models.one.firstToken.count, 0);
  assert.deepEqual(s.models.two.firstToken, { durationMs: 250, count: 1 });
  assert.equal(s.models.three.firstToken.count, 0);
  assert.deepEqual(s.daily['2026-12-01'].two.firstToken, s.models.two.firstToken);
});

test('checkpoints with missing or inconsistent first-token attribution must be rebuilt', () => {
  const acc = createSessionAccumulator('example.jsonl');
  acc.consumeLine(JSON.stringify({ type: 'session_meta', payload: { id: 'example' } }));
  const checkpoint = acc.checkpoint();
  delete checkpoint.state.firstRequest;
  assert.throws(() => createSessionAccumulator('example.jsonl', checkpoint), /checkpoint/);
  checkpoint.state.firstRequest = { turnId: 'turn', date: '2026-12-01', model: 'missing' };
  assert.throws(() => createSessionAccumulator('example.jsonl', checkpoint), /checkpoint/);
});

test('missing generation phases, accounting gaps and invalid first-token times do not create timing samples', () => {
  const { add, read } = session();
  const request = { input_tokens: 10, output_tokens: 30, total_tokens: 40 };
  add('token_usage_record', { turn_id: 'turn', model: 'test', usage: request, thread_token_usage: request },
    '2026-12-01T01:00:00Z');
  add('token_usage_record', { turn_id: 'turn', model: 'test', usage: request,
    thread_token_usage: { input_tokens: 30, output_tokens: 90, total_tokens: 120 } }, '2026-12-01T01:00:01Z');
  for (const value of [undefined, -1, 2000]) {
    add('event_msg', { type: 'task_complete', turn_id: 'turn', duration_ms: 1000, time_to_first_token_ms: value });
  }
  add('event_msg', { type: 'task_started', turn_id: 'other' }, '2026-12-01T01:00:02Z');
  add('event_msg', { type: 'task_complete', turn_id: 'other', time_to_first_token_ms: 100 });
  const s = read();
  assert.equal(s.requestCount, 2);
  for (const bucket of [s.models.test, s.models.unattributed]) {
    assert.deepEqual(bucket.generation, { outputTokens: 0, durationMs: 0, requestCount: 0 });
    assert.deepEqual(bucket.firstToken, { durationMs: 0, count: 0 });
  }
});

test('resumed legacy thread counts fresh token_usage_record counters without dropping or double-counting across restarts', () => {
  const { add, read, restart } = session();
  const u = (inp, cached, out) => ({
    input_tokens: inp, cached_input_tokens: cached, output_tokens: out, total_tokens: inp + out,
  });

  // Legacy turn using only event_msg/token_count -> 10,000 input + 1,000 output = 11,000 total
  add('turn_context', { turn_id: 'legacy-1', model: 'gpt-5.4' }, '2026-03-07T10:00:00.000Z');
  add('event_msg', { type: 'task_started', turn_id: 'legacy-1' }, '2026-03-07T10:00:00.100Z');
  add('event_msg', {
    type: 'token_count',
    info: { total_token_usage: u(10000, 6000, 1000), last_token_usage: u(10000, 6000, 1000) },
  }, '2026-03-07T10:00:05.000Z');
  add('event_msg', { type: 'task_complete', turn_id: 'legacy-1' }, '2026-03-07T10:00:06.000Z');

  restart();

  // Resumed turn on newer Codex: token_usage_record starts at 0 while mirrored token_count continues from 11,000
  add('event_msg', { type: 'task_started', turn_id: 'resumed-1' }, '2026-12-14T10:00:00.000Z');
  add('turn_context', { turn_id: 'resumed-1', model: 'gpt-6.3-astra' }, '2026-12-14T10:00:00.100Z');
  const step1 = u(2000, 1000, 300); // 2300
  add('token_usage_record', { turn_id: 'resumed-1', model: 'gpt-6.3-astra', usage: step1, thread_token_usage: step1 }, '2026-12-14T10:00:02.000Z');
  add('event_msg', {
    type: 'token_count',
    info: { total_token_usage: u(12000, 7000, 1300), last_token_usage: step1 },
  }, '2026-12-14T10:00:02.100Z');

  restart();

  const step2 = u(3000, 2000, 400); // 3400
  add('token_usage_record', {
    turn_id: 'resumed-1', model: 'gpt-6.3-astra', usage: step2, thread_token_usage: u(5000, 3000, 700),
  }, '2026-12-14T10:00:04.000Z');
  add('event_msg', {
    type: 'token_count',
    info: { total_token_usage: u(15000, 9000, 1700), last_token_usage: step2 },
  }, '2026-12-14T10:00:04.100Z');

  // A subsequent non-detailed turn emitting only token_count must compute delta against mirror-advanced high (15000/1700), not double-count!
  add('event_msg', { type: 'task_started', turn_id: 'legacy-again' }, '2026-12-14T10:01:00.000Z');
  add('turn_context', { turn_id: 'legacy-again', model: 'gpt-5.4' }, '2026-12-14T10:01:00.100Z');
  const step3 = u(1000, 500, 200); // 1200
  add('event_msg', {
    type: 'token_count',
    info: { total_token_usage: u(16000, 9500, 1900), last_token_usage: step3 },
  }, '2026-12-14T10:01:02.000Z');

  const s = read();
  assert.equal(s.accountingIncomplete, false);
  assert.equal(s.requestCount, 4);
  assert.equal(s.totalUsage.inputTokens, 16000);
  assert.equal(s.totalUsage.cachedInputTokens, 9500);
  assert.equal(s.totalUsage.outputTokens, 1900);
  assert.equal(s.totalUsage.totalTokens, 17900);
  assert.equal(s.models['gpt-5.4'].totalTokens, 12200);
  assert.equal(s.models['gpt-6.3-astra'].totalTokens, 5700);
  assert.equal(s.cost.complete, true);
  assert.ok(s.cost.usd > 0);
});

test('rejected token_usage_record rollback does not claim detailedTurn for the turn', () => {
  const { add, read } = session();
  const u = (inp, out) => ({ input_tokens: inp, cached_input_tokens: 0, output_tokens: out, total_tokens: inp + out });

  add('event_msg', { type: 'task_started', turn_id: 't1' }, '2026-12-14T10:00:00.000Z');
  add('token_usage_record', { turn_id: 't1', model: 'gpt-5.4', usage: u(500, 100), thread_token_usage: u(500, 100) }, '2026-12-14T10:00:01.000Z');
  add('event_msg', { type: 'token_count', info: { total_token_usage: u(500, 100), last_token_usage: u(500, 100) } }, '2026-12-14T10:00:01.100Z');

  // Next turn gets a rolled-back token_usage_record (< detailedHigh 500/100), followed by a valid token_count advance.
  add('event_msg', { type: 'task_started', turn_id: 't2' }, '2026-12-14T10:01:00.000Z');
  add('token_usage_record', { turn_id: 't2', model: 'gpt-5.4', usage: u(100, 20), thread_token_usage: u(100, 20) }, '2026-12-14T10:01:01.000Z');
  add('event_msg', { type: 'token_count', info: { total_token_usage: u(700, 150), last_token_usage: u(200, 50) } }, '2026-12-14T10:01:01.200Z');

  const s = read();
  assert.equal(s.accountingIncomplete, true);
  assert.equal(s.requestCount, 2);
  assert.equal(s.totalUsage.totalTokens, 850);
});

test('checkpoints require version 5 and valid detailedHigh watermark', () => {
  const acc = createSessionAccumulator('example.jsonl');
  acc.consumeLine(JSON.stringify({ type: 'session_meta', payload: { id: 'example' } }));
  const cp = acc.checkpoint();
  assert.equal(cp.version, 5);
  assert.ok(cp.state.detailedHigh);
  assert.throws(() => createSessionAccumulator('example.jsonl', { ...cp, version: 4 }), /checkpoint/);
  const missingDetailed = structuredClone(cp);
  delete missingDetailed.state.detailedHigh;
  assert.throws(() => createSessionAccumulator('example.jsonl', missingDetailed), /checkpoint/);
});

test('findLatestSessionFile discovers compressed .jsonl.zst archived sessions', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-zst-latest-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const archived = path.join(home, 'archived_sessions');
  fs.mkdirSync(archived, { recursive: true });
  const zstFile = path.join(archived, 'rollout-2026-06-01-11111111-2222-3333-4444-555555555555.jsonl.zst');
  fs.writeFileSync(zstFile, zlib.zstdCompressSync(Buffer.from('{"type":"session_meta","payload":{"id":"a"}}\n')));
  assert.equal(findLatestSessionFile(home), zstFile);
});
