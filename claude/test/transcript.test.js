'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  createTranscriptAccumulator,
  isIgnoredTranscriptFile,
  parseTranscriptText,
} = require('../lib/transcript');

function jsonl(records) {
  return records.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
}

test('isIgnoredTranscriptFile skips superseded, filling, and non-jsonl files', () => {
  assert.equal(isIgnoredTranscriptFile('abc-123.jsonl'), false);
  assert.equal(isIgnoredTranscriptFile('agent-a1b2.jsonl'), false);
  assert.equal(isIgnoredTranscriptFile('abc.jsonl.superseded-1797660000'), true);
  assert.equal(isIgnoredTranscriptFile('abc.superseded-123.jsonl'), true);
  assert.equal(isIgnoredTranscriptFile('abc.filling.jsonl'), true);
  assert.equal(isIgnoredTranscriptFile('local_123.json'), true);
  assert.equal(isIgnoredTranscriptFile(''), true);
});

test('skips export-import, ant userType, synthetic models, and non-subagent sidechains', () => {
  const text = jsonl([
    {
      type: 'user',
      sessionId: 'sess-skip',
      cwd: 'E:\\Work\\demo-app',
      gitBranch: 'main',
      entrypoint: 'claude-desktop',
      timestamp: '2026-12-19T06:00:00.000Z',
      message: { role: 'user', content: 'Explain caching' },
    },
    // Skipped: claude-export-import
    {
      type: 'assistant',
      version: 'claude-export-import',
      uuid: 'u-export',
      timestamp: '2026-12-19T06:00:01.000Z',
      message: { id: 'msg_export', model: 'claude-sonnet-4-6', usage: { input_tokens: 9999, output_tokens: 999 } },
    },
    // Skipped: userType === 'ant'
    {
      type: 'assistant',
      userType: 'ant',
      uuid: 'u-ant',
      timestamp: '2026-12-19T06:00:02.000Z',
      message: { id: 'msg_ant', model: 'claude-sonnet-4-6', usage: { input_tokens: 8888, output_tokens: 888 } },
    },
    // Skipped: synthetic model
    {
      type: 'assistant',
      uuid: 'u-syn',
      timestamp: '2026-12-19T06:00:03.000Z',
      message: { id: 'msg_syn', model: '<synthetic>', usage: { input_tokens: 7777, output_tokens: 777 } },
    },
    // Skipped on main transcript: isSidechain === true
    {
      type: 'assistant',
      isSidechain: true,
      uuid: 'u-side',
      timestamp: '2026-12-19T06:00:04.000Z',
      message: { id: 'msg_side', model: 'claude-sonnet-4-6', usage: { input_tokens: 6666, output_tokens: 666 } },
    },
    // Included: real non-synthetic assistant line
    {
      type: 'assistant',
      isSidechain: false,
      uuid: 'u-real',
      timestamp: '2026-12-19T06:00:05.000Z',
      message: {
        id: 'msg_real',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Here is how prompt caching works.' }],
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 400,
          cache_creation_input_tokens: 500,
          output_tokens: 200,
        },
      },
    },
  ]);

  const main = parseTranscriptText(text, { isSubagent: false });
  assert.equal(main.steps, 1);
  assert.equal(main.measuredCalls, 1);
  assert.equal(main.promptTokens, 1000); // inclusive: 100 + 400 + 500
  assert.equal(main.cachedTokens, 400);
  assert.equal(main.writtenTokens, 500);
  assert.equal(main.outputTokens, 200);
  assert.equal(main.lastPromptTokens, 1000);
  assert.equal(main.cwd, 'E:\\Work\\demo-app');
  assert.equal(main.sessionId, 'sess-skip');
  assert.equal(main.gitBranch, 'main');
  assert.equal(main.entrypoint, 'claude-desktop');
  assert.equal(main.title, 'Explain caching');

  // When parsed as a subagent file, isSidechain: true IS included!
  const sub = parseTranscriptText(text, { isSubagent: true });
  assert.equal(sub.steps, 2);
  assert.equal(sub.promptTokens, 1000 + 6666);
  assert.equal(sub.outputTokens, 200 + 666);
});

test('high-water-mark streaming dedup prevents double counting tokens and tool_use blocks', () => {
  const text = jsonl([
    {
      type: 'user',
      sessionId: 'sess-dedup',
      cwd: 'E:\\Work\\repo',
      timestamp: '2026-12-19T06:30:00.000Z',
      message: { role: 'user', content: 'Inspect files' },
    },
    // Streaming chunk 1 of msg_01
    {
      type: 'assistant',
      uuid: 'u1',
      timestamp: '2026-12-19T06:30:01.000Z',
      message: {
        id: 'msg_01',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'thinking', thinking: '...' }],
        usage: {
          input_tokens: 1200,
          output_tokens: 20,
          cache_creation_input_tokens: 3000,
          cache_read_input_tokens: 18000,
          cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 1000 },
        },
      },
    },
    // Streaming chunk 2 of msg_01 (higher output + tool_use #1)
    {
      type: 'assistant',
      uuid: 'u2',
      timestamp: '2026-12-19T06:30:02.000Z',
      message: {
        id: 'msg_01',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'tool_use', id: 'toolu_01', name: 'Read', input: { file: 'a.js' } }],
        usage: {
          input_tokens: 1200,
          output_tokens: 150,
          cache_creation_input_tokens: 3000,
          cache_read_input_tokens: 18000,
          cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 1000 },
        },
      },
    },
    // Streaming chunk 3 of msg_01 (duplicate toolu_01 + new toolu_02 + final output)
    {
      type: 'assistant',
      uuid: 'u3',
      timestamp: '2026-12-19T06:30:04.000Z',
      message: {
        id: 'msg_01',
        model: 'claude-sonnet-4-6',
        content: [
          { type: 'tool_use', id: 'toolu_01', name: 'Read', input: { file: 'a.js' } },
          { type: 'tool_use', id: 'toolu_02', name: 'Grep', input: { pattern: 'foo' } },
        ],
        usage: {
          input_tokens: 1200,
          output_tokens: 450,
          cache_creation_input_tokens: 3000,
          cache_read_input_tokens: 18000,
          cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 1000 },
        },
      },
    },
    // Fallback dedup by entry.uuid when message.id is absent
    {
      type: 'assistant',
      uuid: 'uuid-only-1',
      timestamp: '2026-12-19T06:30:05.000Z',
      message: {
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'part' }],
        usage: { input_tokens: 500, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
    {
      type: 'assistant',
      uuid: 'uuid-only-1',
      timestamp: '2026-12-19T06:30:06.000Z',
      message: {
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'full' }],
        usage: { input_tokens: 500, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
  ]);

  const summary = parseTranscriptText(text);
  assert.equal(summary.steps, 2);
  assert.equal(summary.measuredCalls, 2);
  assert.equal(summary.tools, 2); // toolu_01 deduped, toolu_02 counted
  assert.equal(summary.promptTokens, (1200 + 18000 + 3000) + 500);
  assert.equal(summary.cachedTokens, 18000);
  assert.equal(summary.writtenTokens, 3000);
  assert.equal(summary.outputTokens, 500); // 450 + 50
  assert.equal(summary.lastPromptTokens, 500); // latest non-synthetic assistant turn
  assert.equal(summary.turns, 1);

  // Verify 5m (2000 * 3.75) + 1h (1000 * 6) pricing accuracy on msg_01 + msg_02
  const expectedMsg1 = (1200 * 3 + 18000 * 0.3 + 2000 * 3.75 + 1000 * 6 + 450 * 15) / 1e6;
  const expectedMsg2 = (500 * 3 + 50 * 15) / 1e6;
  assert.ok(Math.abs(summary.costUsd - (expectedMsg1 + expectedMsg2)) < 1e-12);
});

test('prefers system/turn_duration for speed and falls back to user/tool_result -> assistant delta', () => {
  const text = jsonl([
    // Turn 1: has explicit system/turn_duration (4000ms) and a tool call round-trip
    {
      type: 'user',
      timestamp: '2026-12-19T08:00:00.000Z',
      message: { role: 'user', content: 'Run check' },
    },
    {
      type: 'assistant',
      timestamp: '2026-12-19T08:00:02.000Z',
      message: {
        id: 'msg_t1_a',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'tool_use', id: 'toolu_a', name: 'Bash' }],
        usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
    // tool_result should NOT increment human turns, and measures 1500ms toolMs
    {
      type: 'user',
      timestamp: '2026-12-19T08:00:03.500Z',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'ok' }] },
    },
    {
      type: 'assistant',
      timestamp: '2026-12-19T08:00:04.500Z',
      message: {
        id: 'msg_t1_b',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Done!' }],
        usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
    {
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 4000,
      timestamp: '2026-12-19T08:00:04.500Z',
    },
    // Turn 2: NO turn_duration -> uses user->assistant delta (2500ms) for 250 output tokens => 100 tok/s
    {
      type: 'user',
      timestamp: '2026-12-19T08:01:00.000Z',
      message: { role: 'user', content: 'Summarize' },
    },
    {
      type: 'assistant',
      timestamp: '2026-12-19T08:01:02.500Z',
      message: {
        id: 'msg_t2',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Summary.' }],
        usage: { input_tokens: 1500, output_tokens: 250, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 },
      },
    },
  ]);

  const summary = parseTranscriptText(text);
  assert.equal(summary.turns, 2);
  assert.equal(summary.steps, 3);
  assert.equal(summary.tools, 1);
  // Latest turn (Turn 2) stats:
  assert.equal(summary.turnSteps, 1);
  assert.equal(summary.turnPromptTokens, 2500);
  assert.equal(summary.turnCachedTokens, 1000);
  assert.equal(summary.turnHitRate, 0.4);
  assert.equal(summary.turnOutputTokens, 250);
  assert.equal(summary.streamingSeconds, 2.5);
  assert.equal(summary.tokensPerSecond, 100);
  // Row aggregates both turns: Turn 1 (4000ms, 400 out) + Turn 2 (2500ms, 250 out)
  assert.equal(summary.rows.length, 1);
  const row = summary.rows[0];
  assert.equal(row.generated, 650);
  assert.equal(row.generationMs, 6500);
  assert.equal(row.timedRequests, 2);
  assert.equal(row.toolMs, 1500);
  assert.equal(row.partial, false);
});

test('parses Cowork audit.jsonl fallback without double counting SDK result line and tolerates malformed lines', () => {
  const acc = createTranscriptAccumulator({ isAudit: true });
  acc.consumeLine('{"_audit_timestamp":"2026-12-19T09:00:00.000Z","_audit_hmac":"abc","type":"user","session_id":"cli-cowork-1","cwd":"E:\\\\Work\\\\docs","message":{"role":"user","content":"Draft memo"}}');
  acc.consumeLine('{broken-json-line');
  acc.consumeLine('{"_audit_timestamp":"2026-12-19T09:00:03.000Z","_audit_hmac":"def","type":"assistant","session_id":"cli-cowork-1","message":{"id":"msg_cw_1","model":"claude-opus-4-6","content":[{"type":"text","text":"Memo draft"}],"usage":{"input_tokens":500,"cache_read_input_tokens":1500,"cache_creation_input_tokens":0,"output_tokens":300}}}');
  acc.consumeLine('{"_audit_timestamp":"2026-12-19T09:00:03.100Z","_audit_hmac":"ghi","type":"result","duration_ms":3000,"usage":{"input_tokens":500,"output_tokens":300}}');

  const summary = acc.summarize();
  assert.equal(summary.sessionId, 'cli-cowork-1');
  assert.equal(summary.steps, 1); // result line did NOT double-count tokens!
  assert.equal(summary.promptTokens, 2000);
  assert.equal(summary.outputTokens, 300);
  assert.equal(summary.streamingSeconds, 3);
  assert.equal(summary.tokensPerSecond, 100);
  assert.equal(summary.incomplete, true);
  assert.equal(summary.invalidLines, 1);
  assert.equal(summary.rows[0].partial, true);
});

test('prices fast 2x tier and longPrompt >100k tier per request, handles pending turns and summary titles', () => {
  const text = jsonl([
    {
      type: 'user',
      timestamp: '2026-12-19T11:00:00.000Z',
      message: { role: 'user', content: '<system-reminder>ignore</system-reminder>Initial prompt text' },
    },
    // claude-opus-5-5 in fast mode (2x: input=8, output=40)
    {
      type: 'assistant',
      timestamp: '2026-12-19T11:00:02.000Z',
      message: {
        id: 'msg_fast',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: 'Fast reply' }],
        usage: { input_tokens: 100_000, output_tokens: 10_000, speed: 'fast' },
      },
    },
    // claude-haiku-5-5 above 100k longPrompt threshold (input=0.5, output=2.5)
    {
      type: 'assistant',
      timestamp: '2026-12-19T11:00:04.000Z',
      message: {
        id: 'msg_long',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: 'Long context reply' }],
        usage: { input_tokens: 120_000, output_tokens: 20_000 },
      },
    },
    // Explicit summary overrides initial user prompt title
    { type: 'summary', summary: 'Refined Session Summary' },
    // Pending user turn with no assistant reply yet
    {
      type: 'user',
      timestamp: '2026-12-19T11:01:00.000Z',
      message: { role: 'user', content: 'Next question' },
    },
  ]);

  const summary = parseTranscriptText(text);
  assert.equal(summary.title, 'Refined Session Summary');
  assert.equal(summary.turns, 2);
  assert.equal(summary.turnSteps, 0);
  assert.equal(summary.turnPromptTokens, null);
  assert.equal(summary.turnCachedTokens, null);
  assert.equal(summary.turnOutputTokens, null);
  assert.equal(summary.turnHitRate, null);
  assert.equal(summary.lastPromptTokens, 120_000);

  // Fast opus-5-5: 100k * 8 / 1e6 + 10k * 40 / 1e6 = 0.8 + 0.4 = 1.2
  // Long haiku-5-5: 120k * 0.5 / 1e6 + 20k * 2.5 / 1e6 = 0.06 + 0.05 = 0.11
  assert.ok(Math.abs(summary.costUsd - 1.31) < 1e-12);
});

test('missing timestamps group under unknown day without fabricating generation speed', () => {
  const text = jsonl([
    {
      type: 'assistant',
      message: {
        id: 'msg_notime',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Hi' }],
        usage: { input_tokens: 200, output_tokens: 50 },
      },
    },
  ]);
  const summary = parseTranscriptText(text);
  assert.equal(summary.turns, 0);
  assert.equal(summary.turnSteps, null);
  assert.equal(summary.tokensPerSecond, null);
  assert.equal(summary.streamingSeconds, null);
  assert.equal(summary.rows.length, 1);
  assert.equal(summary.rows[0].day, 'unknown');
  assert.equal(summary.rows[0].timedRequests, 0);
});
