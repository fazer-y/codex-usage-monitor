'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { SessionReader } = require('../desktop/session-reader');
const { createSessionAccumulator } = require('../lib/session');
const { summarizeSessionFile } = require('./helpers/session-summary');
const { costBreakdownForUsage } = require('../lib/pricing');
const { historyForSummary } = require('../desktop/view-model');

function directory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-test-'));
  t.after(() => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.match(path.basename(root), /^cum-test-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}
function fixture(t) {
  const file = path.join(directory(t), 'session.jsonl');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'session-basic.jsonl'), file);
  return file;
}
function line(value) { return JSON.stringify(value) + '\n'; }

test('detailed usage and its lagging legacy mirror count once across turn changes and restarts', () => {
  let acc = createSessionAccumulator('mixed.jsonl');
  const add = (type, payload, timestamp = '2026-12-10T10:10:10Z') => acc.consumeLine(line({ type, payload, timestamp }));
  const usage = n => ({ input_tokens: 100 * n, cached_input_tokens: 60 * n, output_tokens: 20 * n, total_tokens: 120 * n });
  const mirror = { type: 'token_count', info: { total_token_usage: usage(1), last_token_usage: usage(1), model_context_window: 500 } };
  add('session_meta', { id: 'child', session_id: 'parent' });
  add('event_msg', { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6.2-sol', service_tier: 'priority', reasoning_effort: 'max' } });
  add('event_msg', { type: 'task_started', turn_id: 'first' });
  for (const n of [1, 2, 2]) {
    add('token_usage_record', { turn_id: 'first', usage: usage(1), thread_token_usage: usage(n) });
    add('event_msg', mirror);
  }
  assert.equal(acc.snapshot().serviceTier, 'priority');
  assert.equal(acc.snapshot().reasoningEffort, 'max');
  acc = createSessionAccumulator('mixed.jsonl', JSON.parse(JSON.stringify(acc.checkpoint())));
  add('event_msg', { type: 'task_started', turn_id: 'second' });
  add('event_msg', mirror);
  add('event_msg', { type: 'thread_settings_applied', thread_settings: { reasoning_effort: 'medium', service_tier: null } });
  add('token_usage_record', { model: 'gpt-6.3-astra', turn_id: 'second', usage: usage(1), thread_token_usage: usage(3) });
  const s = acc.snapshot();
  assert.equal(s.sessionId, 'child');
  assert.equal(s.modelName, 'GPT-6.3 Astra');
  assert.equal(s.serviceTier, 'default');
  assert.equal(s.reasoningEffort, 'medium');
  assert.equal(s.contextUsedPercent, 20);
  assert.equal(s.cost.complete, true);
  assert.equal(s.requestCount, 3);
  assert.equal(s.currentTurn.steps, 1);
  assert.equal(s.models['gpt-6.2-sol'].requests, 2);
  assert.equal(s.totalUsage.totalTokens, 360);
});

test('history groups local days and models, weights cache reads and preserves unknown prices', () => {
  const acc = createSessionAccumulator('dates.jsonl');
  const total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  acc.consumeLine(line({ type: 'session_meta', payload: { id: 'example' } }));
  function add(timestamp, model, input, cached) {
    const usage = { input_tokens: input, cached_input_tokens: cached, output_tokens: 10, total_tokens: input + 10 };
    for (const key of Object.keys(total)) total[key] += usage[key];
    acc.consumeLine(line({ type: 'token_usage_record', timestamp: new Date(timestamp).toISOString(),
      payload: { turn_id: 'x', model, usage, thread_token_usage: total } }));
  }
  add('2026-12-10T23:59:59', 'gpt-6.2-sol', 100, 90);
  const before = acc.snapshot();
  add('2026-12-11T00:00:00', 'gpt-6.2-sol', 100, 50);
  add('2026-12-11T00:01:00', 'gpt-6.3-astra', 900, 90);
  add('2026-12-12T00:01:00', 'future-model', 200, 0);
  const s = acc.snapshot();
  const history = historyForSummary(s, 'en');
  assert.equal(Object.keys(before.daily).length, 1);
  assert.deepEqual(history.dates.map(row => row.label), ['2026-12-12', '2026-12-11', '2026-12-10']);
  assert.deepEqual(history.dates[1].children.map(row => row.label), ['GPT-6.3 Astra', 'GPT-6.2 Sol']);
  assert.match(history.dates[1].detail, /140 cached \(14%\)/);
  assert.equal(history.dates[0].price, '—');
  assert.equal(history.models.find(row => row.label === 'GPT-6.2 Sol').tokens, 220);
  assert.match(historyForSummary(s, 'zh-CN').models[0].detail, /次请求/);
  const sum = rows => rows.reduce((count, item) => count + item.tokens, 0);
  assert.equal(sum(history.models), s.totalUsage.totalTokens);
  assert.equal(sum(history.dates), s.totalUsage.totalTokens);
  for (const day of history.dates) assert.equal(sum(day.children), day.tokens);
  const checkpoint = acc.checkpoint();
  assert.deepEqual(historyForSummary(createSessionAccumulator('dates.jsonl', checkpoint).snapshot(), 'en'), history);
  assert.throws(() => createSessionAccumulator('dates.jsonl', { ...checkpoint, timeZone: 'Other' }), /checkpoint/);
});

test('large unrelated records do not hide accounting or tool calls across read boundaries', async t => {
  const file = fixture(t);
  const body = 'x'.repeat(620000);
  fs.appendFileSync(file, line({ type: 'response_item', payload: { type: 'message', content: body } }) +
    line({ type: 'response_item', payload: { type: 'function_call', arguments: body, call_id: 'large' } }));
  const result = await new SessionReader().read(file);
  assert.equal(result.toolCallCount, 1);
  assert.deepEqual(result, await summarizeSessionFile(file));
});

test('incremental reads match the full parser and reuse unchanged snapshots', async t => {
  const file = fixture(t);
  const reader = new SessionReader();
  const first = await reader.read(file);
  assert.deepEqual(first, await summarizeSessionFile(file));
  const bytes = reader.bytesRead;
  assert.strictEqual(await reader.read(file), first);
  assert.equal(reader.bytesRead, bytes);
});

test('fork counters exclude the inherited parent balance and unrelated thread records', () => {
  let acc = createSessionAccumulator('fork.jsonl');
  acc.consumeLine(line({ type: 'session_meta', payload: { id: 'fork', forked_from_id: 'base' } }));
  const use = (thread, total) => acc.consumeLine(line({ type: 'token_usage_record', payload: {
    model: 'gpt-6.3-astra', turn_id: 't', thread_id: thread, usage: { input_tokens: 1000, total_tokens: 1000 },
    thread_token_usage: { input_tokens: total, total_tokens: total } } }));
  use('base', 100000);
  use('fork', 101000);
  acc = createSessionAccumulator('fork.jsonl', JSON.parse(JSON.stringify(acc.checkpoint())));
  use('fork', 102000);
  assert.equal(acc.snapshot().totalUsage.totalTokens, 2000);
  assert.equal(acc.snapshot().kind, 'fork');
  assert.equal(acc.snapshot().cost.usd, 0.016);
});

test('partial UTF-8 records are retained until complete and only new bytes are read', async t => {
  const file = fixture(t);
  const reader = new SessionReader();
  await reader.read(file);
  const before = reader.bytesRead;
  const record = Buffer.from(line({ type: 'response_item', timestamp: '2026-06-30T03:05:09Z',
    payload: { type: 'function_call', call_id: 'call_unicode', name: 'test', arguments: '中文' } }));
  const split = record.indexOf(Buffer.from('中')) + 1;
  fs.appendFileSync(file, record.subarray(0, split));
  assert.equal((await reader.read(file)).toolCallCount, 0);
  fs.appendFileSync(file, record.subarray(split));
  const result = await reader.read(file);
  assert.equal(result.toolCallCount, 1);
  assert.equal(result.parseFailures, 0);
  assert.equal(reader.bytesRead - before, record.length);
});

test('complete final records without a newline are counted once', async t => {
  const file = fixture(t);
  const text = fs.readFileSync(file, 'utf8').trimEnd();
  fs.writeFileSync(file, text);
  const reader = new SessionReader();
  assert.deepEqual(await reader.read(file), await summarizeSessionFile(file));
  fs.appendFileSync(file, '\n');
  assert.equal((await reader.read(file)).requestCount, 2);
});

test('truncation and file replacement reset previous accounting', async t => {
  const file = fixture(t);
  const reader = new SessionReader();
  await reader.read(file);
  fs.writeFileSync(file, line({ type: 'session_meta', payload: { id: 'replacement' } }));
  assert.equal((await reader.read(file)).sessionId, 'replacement');
  assert.equal((await reader.read(file)).requestCount, 0);
  fs.renameSync(file, file + '.old');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'session-basic.jsonl'), file);
  assert.equal((await reader.read(file)).sessionId, 'sess_basic');
});

test('desktop reads historical logs larger than 50 MiB', async t => {
  const file = fixture(t);
  const padding = line({ type: 'response_item', payload: { type: 'message', text: 'x'.repeat(1024 * 1024) } });
  const fd = fs.openSync(file, 'a');
  try { for (let i = 0; i < 51; i++) fs.writeSync(fd, padding); } finally { fs.closeSync(fd); }
  const reader = new SessionReader();
  const result = await reader.read(file);
  assert.equal(result.requestCount, 2);
  assert.equal(result.parseFailures, 0);
  assert.ok(reader.bytesRead > 50 * 1024 * 1024);
});

test('modern and legacy usage records share accounting without counting twice', () => {
  const accumulator = createSessionAccumulator('session');
  for (const value of [
    { type: 'session_meta', payload: { id: 's' } },
    { type: 'turn_context', payload: { model: 'gpt-6.1-sol', turn_id: 'turn' } },
    { type: 'event_msg', timestamp: '2026-10-21T00:00:00Z', payload: { type: 'task_started', turn_id: 'turn' } },
  ]) accumulator.consumeLine(JSON.stringify(value));
  const usage = { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100, total_tokens: 1100 };
  accumulator.consumeLine(JSON.stringify({ type: 'token_usage_record', payload: { turn_id: 'turn', usage, thread_token_usage: usage } }));
  accumulator.consumeLine(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } } }));
  accumulator.consumeLine(JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn', duration_ms: 2000, time_to_first_token_ms: 300 } }));
  const result = accumulator.snapshot();
  assert.equal(result.requestCount, 1);
  assert.equal(result.currentTurn.steps, 1);
  assert.equal(result.currentTurn.durationMs, 2000);
  assert.equal(result.currentTurn.timeToFirstTokenMs, 300);
  assert.equal(result.currentTurn.status, 'completed');
});

test('pricing separates cache reads and charges long context per request', () => {
  const usage = { inputTokens: 100000, cachedInputTokens: 80000, cacheWriteInputTokens: 0, outputTokens: 1000 };
  const short = costBreakdownForUsage('gpt-6.1-sol', usage);
  assert.equal(short.input, 0.04);
  assert.equal(short.cachedInput, 0.008);
  assert.equal(short.output, 0.01);
  assert.ok(Math.abs(short.cacheSavings - 0.152) < 1e-12);
  const long = costBreakdownForUsage('gpt-6.1-sol', { ...usage, inputTokens: 300000 });
  assert.equal(long.cachedInput, 0.016);
  assert.equal(long.output, 0.015);
  assert.equal(costBreakdownForUsage('unknown', usage), null);
});

test('multiple short requests retain short-context rates above 272k cumulative input', () => {
  const accumulator = createSessionAccumulator('session');
  accumulator.consumeLine(line({ type: 'session_meta', payload: { id: 's' } }));
  accumulator.consumeLine(line({ type: 'turn_context', payload: { model: 'gpt-6.1-sol', turn_id: 't' } }));
  const usage = { input_tokens: 150000, cached_input_tokens: 100000, output_tokens: 1000, total_tokens: 151000 };
  accumulator.consumeLine(line({ type: 'token_usage_record', payload: { turn_id: 't', usage, thread_token_usage: usage } }));
  accumulator.consumeLine(line({ type: 'token_usage_record', payload: { turn_id: 't', usage,
    thread_token_usage: { input_tokens: 300000, cached_input_tokens: 200000, output_tokens: 2000, total_tokens: 302000 } } }));
  const cost = accumulator.snapshot().cost;
  assert.ok(Math.abs(cost.usd - 0.24) < 1e-12);
  assert.ok(Math.abs(cost.breakdown.cachedInput - 0.02) < 1e-12);
});

test('tool calls are deduplicated and parallel durations are cumulative', () => {
  const accumulator = createSessionAccumulator('session');
  accumulator.consumeLine(line({ type: 'session_meta', payload: { id: 's' } }));
  accumulator.consumeLine(line({ type: 'event_msg', timestamp: '2026-10-21T00:00:00Z', payload: { type: 'task_started', turn_id: 't' } }));
  for (const id of ['a', 'b', 'a']) accumulator.consumeLine(line({ type: 'response_item', timestamp: '2026-10-21T00:00:00Z', payload: { type: 'function_call', call_id: id } }));
  accumulator.consumeLine(line({ type: 'response_item', timestamp: '2026-10-21T00:00:02Z', payload: { type: 'function_call_output', call_id: 'a' } }));
  accumulator.consumeLine(line({ type: 'response_item', timestamp: '2026-10-21T00:00:03Z', payload: { type: 'function_call_output', call_id: 'b' } }));
  accumulator.consumeLine(line({ type: 'response_item', timestamp: '2026-10-21T00:00:03Z', payload: { type: 'function_call_output', call_id: 'b' } }));
  const summary = accumulator.snapshot();
  assert.equal(summary.currentTurn.toolCalls, 2);
  assert.equal(summary.toolCallCount, 2);
  assert.equal(summary.currentTurn.toolDurationMs, 5000);
});

test('request throughput excludes tool waits, duplicate usage and cumulative gaps', () => {
  const accumulator = createSessionAccumulator('timing');
  const record = (seconds, type, payload) => accumulator.consumeLine(line({
    timestamp: new Date(Date.UTC(2026, 9, 21, 0, 0, seconds)).toISOString(), type, payload,
  }));
  record(0, 'session_meta', { id: 'timing' });
  record(0, 'turn_context', { model: 'gpt-6.1-sol', turn_id: 't' });
  record(0, 'event_msg', { type: 'task_started', turn_id: 't' });
  const first = { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 };
  record(1, 'token_usage_record', { turn_id: 't', usage: first, thread_token_usage: first });
  record(1, 'event_msg', { type: 'token_count', info: { total_token_usage: first, last_token_usage: first } });
  for (const id of ['a', 'b']) record(1, 'response_item', { type: 'function_call', call_id: id });
  record(5, 'response_item', { type: 'function_call_output', call_id: 'a' });
  record(9, 'response_item', { type: 'function_call_output', call_id: 'b' });
  const second = { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 };
  record(11, 'token_usage_record', { turn_id: 't', usage: second,
    thread_token_usage: { input_tokens: 2000, output_tokens: 300, total_tokens: 2300 } });
  assert.deepEqual(accumulator.snapshot().currentTurn.generation,
    { outputTokens: 300, durationMs: 3000, requestCount: 2, estimated: true });
  record(12, 'token_usage_record', { turn_id: 't', usage: second,
    thread_token_usage: { input_tokens: 4000, output_tokens: 700, total_tokens: 4700 } });
  assert.equal(accumulator.snapshot().currentTurn.generation.outputTokens, 300);
  assert.equal(accumulator.snapshot().currentTurn.generation.requestCount, 2);
});
