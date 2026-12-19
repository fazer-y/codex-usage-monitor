'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { CodexAdapter } = require('../lib/adapters/codex-adapter');
const { ClaudeAdapter, parsePlanUsageHistoryFile } = require('../lib/adapters/claude-adapter');
const { AntigravityAdapter, estimateAntigravityCost } = require('../lib/adapters/antigravity-adapter');
const { UsageCache } = require('../lib/cache');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('CodexAdapter wraps Codex catalog/reader/pricing read-only and normalizes UsageRecords', async () => {
  const tmp = makeTempDir('unified-codex-');
  try {
    const sessionId = '11111111-2222-3333-4444-555555555555';
    const sessDir = path.join(tmp, 'sessions', '2026', '12', '18');
    fs.mkdirSync(sessDir, { recursive: true });
    const rollout = path.join(sessDir, `rollout-2026-12-18-${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({
        timestamp: '2026-12-18T10:00:00.000Z',
        type: 'session_meta',
        payload: { id: sessionId, cwd: 'E:\\Work\\demo-repo' },
      }),
      JSON.stringify({
        timestamp: '2026-12-18T10:00:01.000Z',
        type: 'turn_context',
        payload: { turn_id: 'turn-1', model: 'gpt-5', model_context_window: 272000 },
      }),
      JSON.stringify({
        timestamp: '2026-12-18T10:00:01.100Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'turn-1', started_at: Math.floor(Date.parse('2026-12-18T10:00:01.100Z') / 1000) },
      }),
      JSON.stringify({
        timestamp: '2026-12-18T10:00:05.100Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 10000, cached_input_tokens: 6000, output_tokens: 1200, reasoning_output_tokens: 200, total_tokens: 11200 },
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 6000, output_tokens: 1200, reasoning_output_tokens: 200, total_tokens: 11200 },
          },
          rate_limits: {
            limit_id: 'codex',
            plan_type: 'pro',
            primary: { window_minutes: 300, used_percent: 12.5 },
            secondary: { window_minutes: 10080, used_percent: 44.0 },
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-18T10:00:05.200Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 'turn-1', duration_ms: 4100, time_to_first_token_ms: 350 },
      }),
    ];
    fs.writeFileSync(rollout, lines.join('\n') + '\n', 'utf8');

    const adapter = new CodexAdapter({ codexHome: tmp });
    const first = await adapter.scan();
    assert.equal(first.health.status, 'ok');
    assert.equal(first.health.sessionCount, 1);
    assert.equal(first.records.length, 1);

    const rec = first.records[0];
    assert.equal(rec.harness, 'codex');
    assert.equal(rec.platform, 'gpt');
    assert.equal(rec.sessionId, sessionId);
    assert.equal(rec.projectName, 'demo-repo');
    assert.equal(rec.inputTokens, 10000);
    assert.equal(rec.cachedInputTokens, 6000);
    assert.equal(rec.outputTokens, 1200);
    assert.equal(rec.totalTokens, 11200);
    assert.equal(rec.turns, 1);
    assert.ok(rec.usd > 0);
    assert.ok(rec.cacheSavingsUsd > 0);

    assert.equal(first.liveSnapshot.available, true);
    assert.equal(first.liveSnapshot.tokens, 11200);
    assert.equal(first.liveSnapshot.quota.fiveHour, 12.5);
    assert.equal(first.liveSnapshot.quota.sevenDay, 44.0);

    // Rescan with unchanged file reuses cached revision.
    const second = await adapter.scan();
    assert.equal(second.revision, first.revision);
    assert.equal(second.records.length, 1);

    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CodexAdapter scans .jsonl.zst archives with archived:true, preserves stale DB titles, isolates corrupt .zst, and defaults maxEntries=64', async () => {
  const tmp = makeTempDir('unified-codex-zst-');
  try {
    const activeId = '11111111-2222-3333-4444-555555555555';
    const archivedId = '22222222-3333-4444-5555-666666666666';
    const corruptId = '33333333-4444-5555-6666-777777777777';

    const sessDir = path.join(tmp, 'sessions', '2026', '12', '14');
    const archDir = path.join(tmp, 'archived_sessions');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.mkdirSync(archDir, { recursive: true });

    // Active resumed legacy thread (event_msg/token_count -> token_usage_record starting at 0)
    const activeFile = path.join(sessDir, `rollout-2026-12-14-${activeId}.jsonl`);
    fs.writeFileSync(activeFile, [
      JSON.stringify({ timestamp: '2026-03-07T10:00:00.000Z', type: 'session_meta', payload: { id: activeId, cwd: 'E:\\Work\\alpha' } }),
      JSON.stringify({ timestamp: '2026-03-07T10:00:01.000Z', type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-5.4' } }),
      JSON.stringify({
        timestamp: '2026-03-07T10:00:02.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 5000, cached_input_tokens: 2000, output_tokens: 500, total_tokens: 5500 },
            last_token_usage: { input_tokens: 5000, cached_input_tokens: 2000, output_tokens: 500, total_tokens: 5500 },
          },
        },
      }),
      JSON.stringify({ timestamp: '2026-12-14T10:00:00.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } }),
      JSON.stringify({
        timestamp: '2026-12-14T10:00:02.000Z',
        type: 'token_usage_record',
        payload: {
          turn_id: 't2',
          model: 'gpt-6.3-astra',
          usage: { input_tokens: 3000, cached_input_tokens: 1500, output_tokens: 400, total_tokens: 3400 },
          thread_token_usage: { input_tokens: 3000, cached_input_tokens: 1500, output_tokens: 400, total_tokens: 3400 },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-14T10:00:02.100Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 8000, cached_input_tokens: 3500, output_tokens: 900, total_tokens: 8900 },
            last_token_usage: { input_tokens: 3000, cached_input_tokens: 1500, output_tokens: 400, total_tokens: 3400 },
          },
        },
      }),
    ].join('\n') + '\n', 'utf8');

    // Archived .jsonl.zst session with a stale .jsonl rollout_path in state_5.sqlite
    const archivedStalePath = path.join(archDir, `rollout-2026-04-10-${archivedId}.jsonl`);
    const archivedZstPath = archivedStalePath + '.zst';
    const archivedPayload = [
      JSON.stringify({ timestamp: '2026-04-10T08:00:00.000Z', type: 'session_meta', payload: { id: archivedId, cwd: 'E:\\Work\\beta' } }),
      JSON.stringify({ timestamp: '2026-04-10T08:00:01.000Z', type: 'turn_context', payload: { turn_id: 'a1', model: 'gpt-5.5' } }),
      JSON.stringify({
        timestamp: '2026-04-10T08:00:02.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 20000, cached_input_tokens: 15000, output_tokens: 1000, total_tokens: 21000 },
            last_token_usage: { input_tokens: 20000, cached_input_tokens: 15000, output_tokens: 1000, total_tokens: 21000 },
          },
        },
      }),
    ].join('\n') + '\n';
    fs.writeFileSync(archivedZstPath, zlib.zstdCompressSync(Buffer.from(archivedPayload, 'utf8')));

    // Corrupt .jsonl.zst file alongside valid sessions
    fs.writeFileSync(path.join(archDir, `rollout-2026-04-11-${corruptId}.jsonl.zst`), Buffer.from('corrupt-zstd-bytes'));

    // state_5.sqlite with stale .jsonl rollout_path for the archived .zst session
    const db = new DatabaseSync(path.join(tmp, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, name TEXT, title TEXT)');
    const insert = db.prepare('INSERT INTO threads VALUES(?,?,?,?)');
    insert.run(activeId, activeFile, 'Active Resumed Thread', '');
    insert.run(archivedId, archivedStalePath, 'Archived Zstd Thread', '');
    db.close();

    const adapter = new CodexAdapter({ codexHome: tmp });
    assert.equal(adapter.reader.maxEntries, 64);

    const first = await adapter.scan();
    assert.equal(first.health.status, 'ok');
    assert.equal(first.health.sessionCount, 3);
    assert.equal(first.health.unreadableCount, 1);
    assert.equal(first.health.warnings.length, 1);

    const activeRecs = first.records.filter(r => r.sessionId === activeId);
    assert.equal(activeRecs.length, 2);
    assert.equal(activeRecs.reduce((sum, r) => sum + r.totalTokens, 0), 8900);
    assert.ok(activeRecs.every(r => r.archived === false && r.partial === false && r.costComplete === true));

    const archivedRecs = first.records.filter(r => r.sessionId === archivedId);
    assert.equal(archivedRecs.length, 1);
    assert.equal(archivedRecs[0].archived, true);
    assert.equal(archivedRecs[0].sessionTitle, 'Archived Zstd Thread');
    assert.equal(archivedRecs[0].totalTokens, 21000);
    assert.ok(archivedRecs[0].usd > 0);

    // Repeat scan reuses cached revision and performs zero additional bytesRead.
    const bytesAfterFirst = adapter.reader.bytesRead;
    const second = await adapter.scan();
    assert.equal(second.revision, first.revision);
    assert.equal(adapter.reader.bytesRead, bytesAfterFirst);

    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unpriced models in CodexAdapter and ClaudeAdapter set costComplete:false without marking full days partial:true', async () => {
  const tmp = makeTempDir('unified-unpriced-');
  try {
    // 1. Codex unpriced model (unknown model not in lib/prices.json)
    const sessionId = '99999999-2222-3333-4444-555555555555';
    const sessDir = path.join(tmp, 'codex', 'sessions', '2026', '12', '15');
    fs.mkdirSync(sessDir, { recursive: true });
    const rollout = path.join(sessDir, `rollout-2026-12-15-${sessionId}.jsonl`);
    fs.writeFileSync(rollout, [
      JSON.stringify({ timestamp: '2026-12-15T10:00:00.000Z', type: 'session_meta', payload: { id: sessionId, cwd: 'E:\\Work\\demo' } }),
      JSON.stringify({ timestamp: '2026-12-15T10:00:01.000Z', type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-99-unpriced' } }),
      JSON.stringify({
        timestamp: '2026-12-15T10:00:02.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 400, reasoning_output_tokens: 0, total_tokens: 5400 },
            last_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 400, reasoning_output_tokens: 0, total_tokens: 5400 },
          },
        },
      }),
    ].join('\n') + '\n', 'utf8');

    const codexAdapter = new CodexAdapter({ codexHome: path.join(tmp, 'codex') });
    const codexRes = await codexAdapter.scan();
    assert.equal(codexRes.records.length, 1);
    assert.equal(codexRes.records[0].costComplete, false);
    assert.equal(codexRes.records[0].partial, false);
    await codexAdapter.close();

    // 2. Claude unpriced model (row.costComplete: false, row.partial: true from unpriced, item.incomplete: false)
    const claudeAdapter = new ClaudeAdapter({
      claudeHome: tmp,
      appDataClaude: tmp,
      historyStore: {
        list() {
          return {
            timeZone: 'UTC',
            sessions: [{ id: 'unpriced-c', title: 'Test', kind: 'code', parentThreadId: null, projectKey: 'p1', projectName: 'p', modified: 1000, size: 100, revision: 'r1' }],
          };
        },
        read() {
          return {
            results: [{
              id: 'unpriced-c', title: 'Test', kind: 'code', parentThreadId: null, projectKey: 'p1', projectName: 'p',
              turns: 1, tools: 0, incomplete: false,
              rows: [{
                day: '2026-12-15', model: 'claude-future-9', label: 'Claude Future 9',
                requests: 1, input: 1000, cached: 0, writes: 0, output: 200, reasoning: 0, tokens: 1200,
                generated: 200, generationMs: 1000, timedRequests: 1, firstTokenMs: 0, firstTokenCount: 0, toolMs: 0,
                usd: 0, savings: 0, costComplete: false, partial: true,
              }],
            }],
          };
        },
        close() {},
      },
      sessionStore: { read() { return null; }, release() {}, close() {} },
    });
    const claudeRes = await claudeAdapter.scan();
    assert.equal(claudeRes.records.length, 1);
    assert.equal(claudeRes.records[0].costComplete, false);
    assert.equal(claudeRes.records[0].partial, false);
    await claudeAdapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ClaudeAdapter surfaces plan-usage-history.json quota gracefully with 0 local transcripts (v2 & v1)', async () => {
  const tmp = makeTempDir('unified-claude-empty-');
  try {
    const appDataClaude = path.join(tmp, 'AppDataClaude');
    const claudeHome = path.join(tmp, '.claude');
    fs.mkdirSync(appDataClaude, { recursive: true });
    fs.mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });

    const quotaFile = path.join(appDataClaude, 'plan-usage-history.json');
    fs.writeFileSync(quotaFile, JSON.stringify({
      version: 2,
      samples: [
        { t: Date.parse('2026-12-19T06:00:00.000Z'), org: 'secret-org-uuid-never-log', u: { fh: 0, sd: 22, so: 5, sn: 18 } },
      ],
    }));

    const adapter = new ClaudeAdapter({
      claudeHome,
      appDataClaude,
      planUsageFile: quotaFile,
      claudeJsonFile: null,
    });

    const result = await adapter.scan();
    assert.equal(result.records.length, 0);
    assert.ok(['ok', 'empty'].includes(result.health.status));
    assert.equal(result.health.sessionCount, 0);
    assert.equal(result.liveSnapshot.available, true);
    assert.equal(result.liveSnapshot.quota.fiveHour, 0);
    assert.equal(result.liveSnapshot.quota.sevenDay, 22);
    assert.equal(result.liveSnapshot.quota.sevenDayOpus, 5);
    assert.equal(result.liveSnapshot.quota.sevenDaySonnet, 18);
    // Ensure org UUID never leaks into serialized output.
    assert.ok(!JSON.stringify(result).includes('secret-org-uuid'));

    // Also verify legacy v1 parser.
    const v1File = path.join(appDataClaude, 'plan-v1.json');
    fs.writeFileSync(v1File, JSON.stringify({
      version: 1,
      samples: [{ t: Date.parse('2026-12-18T12:00:00.000Z'), fh: 15, sd: 40 }],
    }));
    const v1Quota = parsePlanUsageHistoryFile(v1File);
    assert.equal(v1Quota.fiveHour, 15);
    assert.equal(v1Quota.sevenDay, 40);

    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ClaudeAdapter works with DI mock HistoryStore & SessionStore and enforces inclusive inputTokens', async () => {
  const tmp = makeTempDir('unified-claude-di-');
  try {
    let readCalls = 0;
    const mockHistory = {
      list() {
        return {
          timeZone: 'UTC',
          sessions: [
            { id: 'sess-a', title: 'Refactor API', kind: 'code', parentThreadId: null, projectKey: 'p1', projectName: 'proj', modified: Date.parse('2026-12-18T12:00:00Z'), size: 1024, revision: 'rev-1' },
            { id: 'sess-sub', title: 'Subagent', kind: 'agent', parentThreadId: 'sess-a', projectKey: 'p1', projectName: 'proj', modified: Date.parse('2026-12-18T12:05:00Z'), size: 512, revision: 'rev-2' },
          ],
        };
      },
      read(ids) {
        readCalls++;
        return {
          results: ids.map(id => ({
            id,
            title: id === 'sess-a' ? 'Refactor API' : 'Subagent',
            kind: id === 'sess-a' ? 'code' : 'agent',
            parentThreadId: id === 'sess-sub' ? 'sess-a' : null,
            projectKey: 'p1',
            projectName: 'proj',
            turns: 3,
            tools: 5,
            incomplete: false,
            rows: [
              {
                day: '2026-12-18',
                model: 'claude-sonnet-4-6',
                label: 'Claude Sonnet 4.6',
                requests: 2,
                input: 22200,
                cached: 18000,
                writes: 3000,
                output: 900,
                reasoning: 0,
                tokens: 23100,
                generated: 900,
                generationMs: 9000,
                timedRequests: 2,
                firstTokenMs: 0,
                firstTokenCount: 0,
                toolMs: 0,
                usd: 0.03375,
                savings: 0.0486,
                partial: false,
              },
            ],
          })),
        };
      },
      close() {},
    };

    const mockSessionStore = {
      read() {
        return {
          id: 'sess-a',
          title: 'Refactor API',
          kind: 'code',
          projectName: 'proj',
          stats: {
            model: 'claude-sonnet-4-6',
            promptTokens: 22200,
            outputTokens: 900,
            hitRate: 18000 / 22200,
            tokensPerSecond: 100,
            quota: { fiveHour: 10, sevenDay: 30 },
          },
        };
      },
      release() {},
      close() {},
    };

    const adapter = new ClaudeAdapter({
      claudeHome: tmp,
      appDataClaude: tmp,
      historyStore: mockHistory,
      sessionStore: mockSessionStore,
    });

    const first = await adapter.scan();
    assert.equal(readCalls, 1);
    assert.equal(first.health.status, 'ok');
    assert.equal(first.records.length, 2);
    assert.equal(first.records[0].harness, 'claude');
    assert.equal(first.records[0].platform, 'claude');
    assert.equal(first.records[0].inputTokens, 22200);
    assert.equal(first.records[0].cachedInputTokens, 18000);
    assert.equal(first.records[0].cacheWriteInputTokens, 3000);
    assert.equal(first.records[1].parentSessionId, 'sess-a');
    assert.equal(first.liveSnapshot.quota.fiveHour, 10);

    // Second scan with identical revisions should not invoke history.read() again.
    await adapter.scan();
    assert.equal(readCalls, 1);

    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AntigravityAdapter normalizes records, estimates Gemini API-equivalent pricing, and releases reader', async () => {
  const tmp = makeTempDir('unified-ag-');
  try {
    let released = 0;
    const mockHistory = {
      list() {
        return {
          timeZone: 'UTC',
          sessions: [
            {
              id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
              title: 'Build feature',
              kind: 'chat',
              parentThreadId: null,
              modified: Date.parse('2026-12-18T14:00:00Z'),
              projectKey: 'agproj',
              projectName: 'work',
              revision: 'ag-rev-1',
            },
          ],
        };
      },
      read(ids) {
        return {
          results: ids.map(id => ({
            id,
            title: 'Build feature',
            kind: 'chat',
            parentThreadId: null,
            projectKey: 'agproj',
            projectName: 'work',
            turns: 4,
            tools: 8,
            incomplete: false,
            rows: [
              {
                day: '2026-12-18',
                model: 'Gemini 2.5 Pro',
                label: 'Gemini 2.5 Pro',
                requests: 5,
                input: 1_000_000,
                cached: 500_000,
                writes: 0,
                output: 100_000,
                reasoning: 20_000,
                tokens: 1_100_000,
                generated: 100_000,
                generationMs: 500_000,
                timedRequests: 5,
                firstTokenMs: 2500,
                firstTokenCount: 5,
                partial: false,
              },
            ],
          })),
        };
      },
      close() {},
    };
    const mockSessionStore = {
      readId() {
        return {
          title: 'Build feature',
          stats: {
            model: 'Gemini 2.5 Pro',
            promptTokens: 1_000_000,
            outputTokens: 100_000,
            hitRate: 0.5,
            tokensPerSecond: 200,
          },
        };
      },
      release() { released++; },
      close() {},
    };

    const adapter = new AntigravityAdapter({
      dataRoot: tmp,
      historyStore: mockHistory,
      sessionStore: mockSessionStore,
    });
    const res = await adapter.scan();
    assert.equal(released, 1);
    assert.equal(res.records.length, 1);
    const rec = res.records[0];
    assert.equal(rec.harness, 'antigravity');
    assert.equal(rec.platform, 'gemini');
    assert.equal(rec.totalTokens, 1_100_000);
    // 500k uncached * 1.25/M + 500k cached * 0.3125/M + 100k output * 10/M = 0.625 + 0.15625 + 1.0 = 1.78125
    assert.ok(Math.abs(rec.usd - 1.78125) < 1e-9);
    assert.equal(rec.costComplete, true);
    assert.equal(res.liveSnapshot.available, true);
    assert.equal(res.liveSnapshot.genSpeed, 200);

    const unknownPrice = estimateAntigravityCost('custom-private-model', { input: 1000, cached: 0, output: 100 });
    assert.equal(unknownPrice.complete, false);
    assert.equal(unknownPrice.usd, 0);

    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ClaudeAdapter integrates end-to-end with real claude/lib HistoryStore & SessionStore on temp JSONL transcript', async () => {
  const tmp = makeTempDir('unified-claude-real-');
  try {
    const claudeHome = path.join(tmp, '.claude');
    const appDataClaude = path.join(tmp, 'AppDataClaude');
    const projDir = path.join(claudeHome, 'projects', 'e--Work-demo');
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(appDataClaude, { recursive: true });

    const sessionId = '22222222-3333-4444-5555-666666666666';
    const transcriptFile = path.join(projDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({
        type: 'user',
        uuid: 'u-1',
        sessionId,
        timestamp: '2026-12-18T10:00:00.000Z',
        cwd: 'E:\\Work\\demo',
        entrypoint: 'claude-desktop',
        message: { role: 'user', content: 'Explain token rate math' },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'a-1',
        parentUuid: 'u-1',
        sessionId,
        timestamp: '2026-12-18T10:00:04.000Z',
        cwd: 'E:\\Work\\demo',
        entrypoint: 'claude-desktop',
        message: {
          id: 'msg_01',
          model: 'claude-sonnet-4-6',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Here is the explanation.' }, { type: 'tool_use', id: 'tu_1', name: 'Read' }],
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 8000,
            cache_creation_input_tokens: 1000,
            output_tokens: 500,
          },
        },
      }),
      JSON.stringify({
        type: 'system',
        subtype: 'turn_duration',
        sessionId,
        durationMs: 4000,
        timestamp: '2026-12-18T10:00:04.100Z',
      }),
    ];
    fs.writeFileSync(transcriptFile, lines.join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(appDataClaude, 'plan-usage-history.json'), JSON.stringify({
      version: 2,
      samples: [{ t: Date.parse('2026-12-18T10:05:00.000Z'), u: { fh: 3, sd: 19 } }],
    }));

    const adapter = new ClaudeAdapter({
      claudeHome,
      appDataClaude,
      planUsageFile: path.join(appDataClaude, 'plan-usage-history.json'),
      claudeJsonFile: null,
    });
    const res = await adapter.scan();
    assert.equal(res.health.status, 'ok');
    assert.equal(res.health.sessionCount, 1);
    assert.equal(res.records.length, 1);
    const rec = res.records[0];
    assert.equal(rec.harness, 'claude');
    assert.equal(rec.platform, 'claude');
    // Inclusive inputTokens invariant: 1000 uncached + 8000 cache_read + 1000 cache_creation = 10000
    assert.equal(rec.inputTokens, 10000);
    assert.equal(rec.cachedInputTokens, 8000);
    assert.equal(rec.cacheWriteInputTokens, 1000);
    assert.equal(rec.outputTokens, 500);
    assert.equal(rec.totalTokens, 10500);
    assert.ok(rec.usd > 0);
    assert.equal(res.liveSnapshot.available, true);
    assert.equal(res.liveSnapshot.quota.fiveHour, 3);
    assert.equal(res.liveSnapshot.quota.sevenDay, 19);

    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AntigravityAdapter handles real empty/missing dataRoot cleanly without leaking handles', async () => {
  const tmp = makeTempDir('unified-ag-empty-');
  try {
    const missingAdapter = new AntigravityAdapter({ dataRoot: path.join(tmp, 'does-not-exist') });
    const missingRes = await missingAdapter.scan();
    assert.equal(missingRes.health.status, 'missing');
    assert.equal(missingRes.records.length, 0);
    await missingAdapter.close();

    const emptyRoot = path.join(tmp, 'ag-empty');
    fs.mkdirSync(path.join(emptyRoot, 'conversations'), { recursive: true });
    const emptyAdapter = new AntigravityAdapter({ dataRoot: emptyRoot });
    const emptyRes = await emptyAdapter.scan();
    assert.equal(emptyRes.health.status, 'empty');
    assert.equal(emptyRes.records.length, 0);
    await emptyAdapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UsageCache coalesces scans, caches within TTL, and isolates single-adapter failures', async () => {
  let nowMs = 1_000_000;
  let codexCalls = 0;
  let claudeFail = false;

  const cache = new UsageCache({
    ttlMs: 10_000,
    now: () => nowMs,
    adapters: {
      codex: {
        async scan() {
          codexCalls++;
          return {
            records: [{ harness: 'codex', platform: 'gpt', day: '2026-12-18', totalTokens: 1000 * codexCalls }],
            revision: `c-${codexCalls}`,
            health: { status: 'ok', roots: [], sessionCount: 1, unreadableCount: 0, lastActivityAt: null, lastSyncAt: '', warnings: [] },
            liveSnapshot: { available: true, conversationTitle: 'A', model: 'gpt-5', tokens: 1000, cacheHit: 0.5, genSpeed: 80, quota: null },
          };
        },
      },
      claude: {
        async scan() {
          if (claudeFail) throw new Error('Simulated Claude read error');
          return {
            records: [{ harness: 'claude', platform: 'claude', day: '2026-12-18', totalTokens: 500 }],
            revision: 'cl-1',
            health: { status: 'ok', roots: [], sessionCount: 1, unreadableCount: 0, lastActivityAt: null, lastSyncAt: '', warnings: [] },
            liveSnapshot: { available: false, conversationTitle: '', model: '', tokens: 0, cacheHit: null, genSpeed: null, quota: null },
          };
        },
      },
    },
  });

  // Concurrent calls coalesce into a single scan.
  const [a, b] = await Promise.all([cache.getData(), cache.getData()]);
  assert.equal(codexCalls, 1);
  assert.equal(a.records.length, 2);
  assert.equal(b.records.length, 2);

  // Within TTL returns cached data without re-scanning.
  nowMs += 5000;
  const cached = await cache.getData();
  assert.equal(cached.fromCache, true);
  assert.equal(codexCalls, 1);

  // Force refresh with failing claude adapter isolates error and keeps codex healthy.
  claudeFail = true;
  const forced = await cache.getData({ force: true });
  assert.equal(codexCalls, 2);
  assert.equal(forced.changed, true);
  assert.ok(forced.sourceErrors.has('claude'));
  assert.equal(forced.healthByHarness.claude.status, 'error');
  assert.equal(forced.healthByHarness.codex.status, 'ok');

  await cache.close();
});
