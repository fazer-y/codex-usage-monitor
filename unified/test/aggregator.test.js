'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  filterRecords,
  aggregateAnalytics,
  exportCsv,
  escapeCsvCell,
} = require('../lib/aggregator');

const SAMPLE_RECORDS = [
  {
    harness: 'codex',
    platform: 'gpt',
    sessionId: 's1',
    sessionTitle: 'Main Codex Task',
    kind: 'chat',
    parentSessionId: null,
    archived: false,
    projectKey: 'projA',
    projectName: 'alpha',
    day: '2026-12-16',
    model: 'gpt-5',
    modelLabel: 'GPT-5',
    requests: 4,
    turns: 2,
    tools: 3,
    inputTokens: 10000,
    cachedInputTokens: 8000,
    cacheWriteInputTokens: 0,
    outputTokens: 2000,
    reasoningTokens: 400,
    totalTokens: 12000,
    generatedTokens: 2000,
    generationMs: 20000,
    timedRequests: 4,
    firstTokenMs: 1200,
    firstTokenCount: 4,
    toolMs: 500,
    usd: 0.12,
    cacheSavingsUsd: 0.05,
    costComplete: true,
    partial: false,
    lastActivityAt: '2026-12-16T10:00:00.000Z',
  },
  {
    harness: 'codex',
    platform: 'gpt',
    sessionId: 's1-agent',
    sessionTitle: 'Subagent Search',
    kind: 'agent',
    parentSessionId: 's1',
    archived: false,
    projectKey: 'projA',
    projectName: 'alpha',
    day: '2026-12-16',
    model: 'gpt-5-mini',
    modelLabel: 'GPT-5 mini',
    requests: 2,
    turns: 1,
    tools: 2,
    inputTokens: 4000,
    cachedInputTokens: 2000,
    cacheWriteInputTokens: 0,
    outputTokens: 1000,
    reasoningTokens: 0,
    totalTokens: 5000,
    generatedTokens: 1000,
    generationMs: 5000,
    timedRequests: 2,
    firstTokenMs: 400,
    firstTokenCount: 2,
    toolMs: 100,
    usd: 0.03,
    cacheSavingsUsd: 0.01,
    costComplete: true,
    partial: false,
    lastActivityAt: '2026-12-16T10:05:00.000Z',
  },
  {
    harness: 'claude',
    platform: 'claude',
    sessionId: 'c1',
    sessionTitle: 'Claude Review',
    kind: 'code',
    parentSessionId: null,
    archived: false,
    projectKey: 'projB',
    projectName: 'beta',
    day: '2026-12-17',
    model: 'claude-sonnet-4-6',
    modelLabel: 'Claude Sonnet 4.6',
    requests: 3,
    turns: 3,
    tools: 4,
    inputTokens: 20000,
    cachedInputTokens: 15000,
    cacheWriteInputTokens: 2000,
    outputTokens: 3000,
    reasoningTokens: 0,
    totalTokens: 23000,
    generatedTokens: 3000,
    generationMs: 30000,
    timedRequests: 3,
    firstTokenMs: 0,
    firstTokenCount: 0,
    toolMs: 0,
    usd: 0.25,
    cacheSavingsUsd: 0.09,
    costComplete: true,
    partial: false,
    lastActivityAt: '2026-12-17T14:00:00.000Z',
  },
  {
    harness: 'antigravity',
    platform: 'gemini',
    sessionId: 'g1',
    sessionTitle: 'Gemini Synth',
    kind: 'chat',
    parentSessionId: null,
    archived: false,
    projectKey: 'projA',
    projectName: 'alpha',
    day: '2026-12-18',
    model: 'Gemini 2.5 Pro',
    modelLabel: 'Gemini 2.5 Pro',
    requests: 5,
    turns: 2,
    tools: 6,
    inputTokens: 30000,
    cachedInputTokens: 24000,
    cacheWriteInputTokens: 0,
    outputTokens: 5000,
    reasoningTokens: 1000,
    totalTokens: 35000,
    generatedTokens: 5000,
    generationMs: 25000,
    timedRequests: 5,
    firstTokenMs: 1500,
    firstTokenCount: 5,
    toolMs: 0,
    usd: 0.08,
    cacheSavingsUsd: 0.02,
    costComplete: true,
    partial: false,
    lastActivityAt: '2026-12-18T16:00:00.000Z',
  },
];

test('filterRecords applies date, harness, model, project, and search facets', () => {
  assert.equal(filterRecords(SAMPLE_RECORDS, { from: '2026-12-17', to: '2026-12-18' }).length, 2);
  assert.equal(filterRecords(SAMPLE_RECORDS, { harnesses: ['codex'] }).length, 2);
  assert.equal(filterRecords(SAMPLE_RECORDS, { models: ['claude-sonnet-4-6'] }).length, 1);
  assert.equal(filterRecords(SAMPLE_RECORDS, { projects: ['projA'] }).length, 3);
  assert.equal(filterRecords(SAMPLE_RECORDS, { search: 'gemini' }).length, 1);
  assert.equal(filterRecords(SAMPLE_RECORDS, { search: 'review' }).length, 1);
});

test('aggregateAnalytics computes accurate rollups, pagination, sorting, calendar, and subagent merging', () => {
  const unmerged = aggregateAnalytics(SAMPLE_RECORDS, { page: 1, pageSize: 2, sort: 'tokens', dir: 'desc' });
  assert.equal(unmerged.totals.tokens, 75000);
  assert.equal(unmerged.totals.sessions, 4);
  assert.ok(Math.abs(unmerged.totals.usd - 0.48) < 1e-9);
  assert.ok(Math.abs(unmerged.totals.cacheHit - (49000 / 64000)) < 1e-9);
  assert.ok(Math.abs(unmerged.totals.genSpeed - (11000 / 80)) < 1e-9);

  assert.equal(unmerged.byHarness.length, 3);
  assert.equal(unmerged.byModel.length, 4);
  assert.equal(unmerged.byProject.length, 2);
  assert.equal(unmerged.byDate.length, 3);
  assert.equal(unmerged.calendar.length, 3);
  assert.ok(unmerged.calendar.every(c => c.level >= 1 && c.level <= 4));

  // Pagination & sort desc
  assert.equal(unmerged.sessions.total, 4);
  assert.equal(unmerged.sessions.totalPages, 2);
  assert.equal(unmerged.sessions.items.length, 2);
  assert.equal(unmerged.sessions.items[0].sessionId, 'g1');
  assert.equal(unmerged.sessions.items[1].sessionId, 'c1');

  const page2 = aggregateAnalytics(SAMPLE_RECORDS, { page: 2, pageSize: 2, sort: 'tokens', dir: 'desc' });
  assert.equal(page2.sessions.items[0].sessionId, 's1');
  assert.equal(page2.sessions.items[1].sessionId, 's1-agent');

  // Merge subagents: s1-agent folds into s1 while keeping total tokens exact!
  const merged = aggregateAnalytics(SAMPLE_RECORDS, { mergeSubagents: true });
  assert.equal(merged.totals.tokens, 75000);
  assert.equal(merged.totals.sessions, 3);
  const s1 = merged.sessions.items.find(s => s.sessionId === 's1');
  assert.equal(s1.tokens, 17000);
  assert.equal(s1.subagentCount, 1);
  assert.equal(merged.sessions.items.find(s => s.sessionId === 's1-agent'), undefined);
});

test('mergeSubagents safely handles cyclic parentSessionId references', () => {
  const cyclic = [
    { ...SAMPLE_RECORDS[0], sessionId: 'a', parentSessionId: 'b', totalTokens: 100 },
    { ...SAMPLE_RECORDS[0], sessionId: 'b', parentSessionId: 'a', totalTokens: 200 },
  ];
  const res = aggregateAnalytics(cyclic, { mergeSubagents: true });
  assert.equal(res.totals.tokens, 300);
  assert.equal(res.sessions.total, 2);
});

test('exportCsv outputs UTF-8 BOM, RFC-4180 CRLF, and neutralizes CSV formula injection', () => {
  assert.equal(escapeCsvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
  assert.equal(escapeCsvCell('+1+1'), `"'${'+1+1'}"`);
  assert.equal(escapeCsvCell('-cmd|a'), `"'-cmd|a"`);
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), `"'@SUM(A1:A2)"`);
  assert.equal(escapeCsvCell('  =1+1'), `"'  =1+1"`);
  assert.equal(escapeCsvCell('normal "quoted", text'), '"normal ""quoted"", text"');

  const malicious = [
    {
      ...SAMPLE_RECORDS[0],
      sessionTitle: '=CMD("calc")',
      projectName: '+malicious',
      modelLabel: '@EVIL',
      sessionId: '-bad-id',
    },
  ];
  const csv = exportCsv(malicious);
  assert.ok(csv.startsWith('\uFEFFharness,platform,'), 'CSV must start with UTF-8 BOM');
  assert.ok(csv.includes('\r\n'), 'CSV must use RFC-4180 CRLF line endings');
  assert.ok(csv.includes(`"'=CMD(""calc"")"`));
  assert.ok(csv.includes(`"'+malicious"`));
  assert.ok(csv.includes(`"'@EVIL"`));
  assert.ok(csv.includes(`"'-bad-id"`));
});
