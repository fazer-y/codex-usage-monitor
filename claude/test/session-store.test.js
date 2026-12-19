'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { parsePlanUsageHistory, readPlanQuota, defaultQuotaPath } = require('../lib/quota');
const { parseWindowTitle, matchSessionByCaption, selectActiveSession } = require('../lib/window-selection');
const { SessionStore } = require('../lib/session-store');

function makeTempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-store-test-'));
  const claudeConfigDir = path.join(root, '.claude');
  const claudeAppDataDir = path.join(root, 'AppDataClaude');
  fs.mkdirSync(path.join(claudeConfigDir, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(claudeConfigDir, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(claudeAppDataDir, 'claude-code-sessions'), { recursive: true });
  fs.mkdirSync(path.join(claudeAppDataDir, 'local-agent-mode-sessions'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, claudeConfigDir, claudeAppDataDir };
}

test('quota.js parses v2 (all 9 keys) and legacy v1, omits raw org UUID, and handles missing/corrupt files', t => {
  const { claudeAppDataDir } = makeTempEnv(t);
  const quotaFile = path.join(claudeAppDataDir, 'plan-usage-history.json');

  // Missing file -> null
  assert.equal(readPlanQuota({ quotaFile }), null);

  // Corrupt JSON -> null
  fs.writeFileSync(quotaFile, '{{{');
  assert.equal(readPlanQuota({ quotaFile }), null);

  // Version 2 with all 9 verified keys & out-of-order samples + raw org UUID
  fs.writeFileSync(quotaFile, JSON.stringify({
    version: 2,
    samples: [
      { t: 1797661000000, org: 'secret-org-uuid-1', u: { fh: 5, sd: 10 } },
      {
        t: 1797662000000,
        org: 'secret-org-uuid-2',
        u: { fh: 12, sd: 34, so: 40, sn: 20, cw: 15, oa: 3, om: 8, op: 50, xu: 75.5 },
      },
      { t: 1797661500000, org: 'secret-org-uuid-1', u: { fh: 8, sd: 18 } },
    ],
  }));

  const v2 = readPlanQuota({ quotaFile });
  assert.ok(v2);
  assert.equal(v2.version, 2);
  assert.equal(v2.sampleCount, 3);
  assert.equal(v2.timestampMs, 1797662000000);
  assert.equal(v2.fiveHour, 12);
  assert.equal(v2.sevenDay, 34);
  assert.equal(v2.sevenDayOpus, 40);
  assert.equal(v2.sevenDaySonnet, 20);
  assert.equal(v2.sevenDayCowork, 15);
  assert.equal(v2.sevenDayOauthApps, 3);
  assert.equal(v2.sevenDayOmelette, 8);
  assert.equal(v2.omelettePromotional, 50);
  assert.equal(v2.extraUsage, 75.5);
  assert.equal(v2.utilization.fh, 12);
  assert.equal(v2.utilization.xu, 75.5);
  // Raw org UUID must never be serialized in returned quota object
  assert.doesNotMatch(JSON.stringify(v2), /secret-org-uuid/);

  // Legacy version 1
  const v1 = parsePlanUsageHistory({
    version: 1,
    samples: [
      { t: 1797600000000, fh: 4, sd: 19 },
      { t: 1797605000000, fh: 9, sd: null },
    ],
  });
  assert.ok(v1);
  assert.equal(v1.version, 1);
  assert.equal(v1.fiveHour, 9);
  assert.equal(v1.sevenDay, null);
  assert.equal(v1.utilization.fh, 9);
  assert.equal('sd' in v1.utilization, false);

  // Unsupported version -> null
  assert.equal(parsePlanUsageHistory({ version: 99, samples: [{ t: 1797600000000, u: { fh: 1 } }] }), null);
});

test('read-only smoke test against real local plan-usage-history.json when present (no PII logged)', () => {
  const realPath = defaultQuotaPath();
  if (!fs.existsSync(realPath)) return;
  const quota = readPlanQuota({ quotaFile: realPath });
  assert.ok(quota, 'existing plan-usage-history.json should parse cleanly');
  assert.ok(quota.version === 1 || quota.version === 2);
  assert.ok(Number.isFinite(quota.timestampMs) && quota.timestampMs > 0);
  assert.ok(typeof quota.updatedAt === 'string' && !Number.isNaN(Date.parse(quota.updatedAt)));
  assert.ok(quota.sampleCount >= 1);
  assert.equal('org' in quota, false);
});

test('window-selection strips Claude suffix, resolves unique caption, handles duplicates, running PIDs, and latest fallback', () => {
  assert.equal(parseWindowTitle('Claude'), null);
  assert.equal(parseWindowTitle(''), null);
  assert.equal(parseWindowTitle('Refactor auth — Claude'), 'Refactor auth');
  assert.equal(parseWindowTitle('Refactor auth - Claude'), 'Refactor auth');

  const s1 = { id: 's1', title: 'Refactor auth', kind: 'code', file: 'a.jsonl', modified: 1000, isRunning: false };
  const s2 = { id: 's2', title: 'Build dashboard', kind: 'cowork', file: 'b.jsonl', modified: 2000, isRunning: false };
  const s3 = { id: 's3', title: 'Refactor auth', kind: 'code', file: 'c.jsonl', modified: 3000, isRunning: false };

  // Unique caption match (em-dash)
  assert.equal(matchSessionByCaption('Build dashboard \u2014 Claude', [s1, s2]).id, 's2');
  // Ambiguous duplicate titles -> null
  assert.equal(matchSessionByCaption('Refactor auth \u2014 Claude', [s1, s3]), null);

  // Running metadata beats more recently modified idle session when caption is bare 'Claude'
  const runningS1 = { ...s1, isRunning: true };
  assert.equal(selectActiveSession('Claude', [runningS1, s2]).session.id, 's1');
  assert.equal(selectActiveSession('Claude', [runningS1, s2]).matchReason, 'running');

  // Live CLI PID session marker beats latest mtime
  const livePick = selectActiveSession('Claude', [s1, s2], { liveSessionIds: new Set(['s1']) });
  assert.equal(livePick.session.id, 's1');
  assert.equal(livePick.matchReason, 'running');

  // Otherwise most recently modified transcript wins
  const latestPick = selectActiveSession('Claude', [s1, s2]);
  assert.equal(latestPick.session.id, 's2');
  assert.equal(latestPick.matchReason, 'latest');

  // Empty candidate list -> null (triggers quota-only strip mode)
  assert.equal(selectActiveSession('Claude', []), null);

  // 80-char / ellipsis-truncated caption matches uniquely and duplicate titles disambiguate via isRunning
  const longTitle = 'Investigate production latency spike across multi-region edge caching workers in Q4 release';
  const longCandidate = { id: 'long1', title: longTitle, kind: 'code', file: 'l.jsonl', modified: 500 };
  assert.equal(matchSessionByCaption(longTitle.slice(0, 77) + '... \u2014 Claude', [longCandidate, s2]).id, 'long1');
  assert.equal(matchSessionByCaption(longTitle.slice(0, 80) + ' \u2014 Claude', [longCandidate, s2]).id, 'long1');
  const dupRunning = selectActiveSession('Refactor auth \u2014 Claude', [s1, { ...s3, isRunning: true }]);
  assert.equal(dupRunning.session.id, 's3');
  assert.equal(dupRunning.matchReason, 'caption-running');
});

test('SessionStore handles file truncation and replacement cleanly and supports safe default smoke check', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempEnv(t);
  const projDir = path.join(claudeConfigDir, 'projects', 'p');
  fs.mkdirSync(projDir, { recursive: true });
  const file = path.join(projDir, 'sess-reset.jsonl');

  fs.writeFileSync(file, JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-19T12:00:00.000Z',
    message: { id: 'm1', model: 'claude-sonnet-4-6', usage: { input_tokens: 500, output_tokens: 100 } },
  }) + '\n' + JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-19T12:00:05.000Z',
    message: { id: 'm2', model: 'claude-sonnet-4-6', usage: { input_tokens: 600, output_tokens: 200 } },
  }) + '\n');

  const store = new SessionStore({ claudeConfigDir, claudeAppDataDir, claudeJsonFile: null });
  t.after(() => store.close());

  const first = store.read('Claude');
  assert.equal(first.stats.outputTokens, 300);
  // Unchanged file hits cache
  const cached = store.read('Claude');
  assert.equal(cached.stats.outputTokens, 300);

  // Truncate file to a single smaller line -> cache resets and reflects new content
  fs.writeFileSync(file, JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-19T12:05:00.000Z',
    message: { id: 'm3', model: 'claude-opus-4-6', usage: { input_tokens: 100, output_tokens: 40 } },
  }) + '\n');

  const reset = store.read('Claude');
  assert.equal(reset.stats.model, 'claude-opus-4-6');
  assert.equal(reset.stats.outputTokens, 40);
  assert.equal(reset.stats.steps, 1);

  // Read-only smoke test against real default environment (graceful regardless of 0 or N transcripts)
  const realStore = new SessionStore({ claudeJsonFile: null });
  t.after(() => realStore.close());
  const health = realStore.getHealth();
  assert.ok(Array.isArray(health.roots) && health.roots.length === 4);
  assert.ok(Number.isInteger(health.sessionCount) && health.sessionCount >= 0);
  const realSnap = realStore.read('Claude');
  if (fs.existsSync(defaultQuotaPath())) {
    assert.ok(realSnap && realSnap.stats.quota);
    assert.equal('org' in realSnap.stats.quota, false);
  }
});

test('SessionStore returns graceful quota-bearing snapshot when 0 local transcripts exist, and null when quota also absent', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempEnv(t);
  const store = new SessionStore({ claudeConfigDir, claudeAppDataDir, claudeJsonFile: null });
  t.after(() => store.close());

  // Neither transcripts nor quota -> null
  assert.equal(store.read('Claude'), null);
  const emptyHealth = store.getHealth();
  assert.equal(emptyHealth.sessionCount, 0);
  assert.equal(emptyHealth.lastActivityAt, null);
  assert.equal(emptyHealth.hasQuota, false);

  // Add plan-usage-history.json only (0 local transcripts, matching fresh Claude Desktop install)
  fs.writeFileSync(path.join(claudeAppDataDir, 'plan-usage-history.json'), JSON.stringify({
    version: 2,
    samples: [{ t: 1797661615020, org: '00000000-0000-0000-0000-000000000000', u: { fh: 0, sd: 22 } }],
  }));

  const snap = store.read('Claude');
  assert.ok(snap);
  assert.equal(snap.quotaOnly, true);
  assert.equal(snap.id, null);
  assert.equal(snap.stats.quota.fiveHour, 0);
  assert.equal(snap.stats.quota.sevenDay, 22);
  assert.equal(snap.stats.promptTokens, 0);

  const health = store.getHealth();
  assert.equal(health.sessionCount, 0);
  assert.equal(health.hasQuota, true);
  assert.ok(health.lastActivityAt);
});

test('SessionStore caches by inode/mtime, reads incremental appends + split lines, and resolves Desktop metadata & live PIDs', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempEnv(t);
  const projDir = path.join(claudeConfigDir, 'projects', 'E--Work-alpha');
  fs.mkdirSync(projDir, { recursive: true });
  const file1 = path.join(projDir, '11111111-1111-4111-8111-111111111111.jsonl');
  const file2 = path.join(projDir, '22222222-2222-4222-8222-222222222222.jsonl');

  const metaDir = path.join(claudeAppDataDir, 'claude-code-sessions', 'acct1', 'org1');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'local_desktop_1.json'), JSON.stringify({
    sessionId: 'local_desktop_1',
    cliSessionId: '11111111-1111-4111-8111-111111111111',
    title: 'Fix payment flow',
    cwd: 'E:\\Work\\alpha',
    isRunning: false,
    effortLevel: 'high',
    lastActivityAt: 1797662000000,
  }));

  fs.writeFileSync(path.join(claudeAppDataDir, 'plan-usage-history.json'), JSON.stringify({
    version: 2,
    samples: [{ t: 1797662100000, org: null, u: { fh: 15, sd: 41 } }],
  }));

  fs.writeFileSync(file1, [
    JSON.stringify({
      type: 'user',
      sessionId: '11111111-1111-4111-8111-111111111111',
      cwd: 'E:\\Work\\alpha',
      timestamp: '2026-12-19T10:00:00.000Z',
      message: { role: 'user', content: 'Fix payment flow' },
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-19T10:00:02.000Z',
      message: {
        id: 'msg_1',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Checking...' }],
        usage: { input_tokens: 1000, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, output_tokens: 200 },
      },
    }),
  ].join('\n') + '\n');

  fs.writeFileSync(file2, JSON.stringify({
    type: 'assistant',
    sessionId: '22222222-2222-4222-8222-222222222222',
    cwd: 'E:\\Work\\beta',
    timestamp: '2026-12-19T10:05:00.000Z',
    message: {
      id: 'msg_2',
      model: 'claude-opus-4-6',
      content: [{ type: 'text', text: 'Live CLI work' }],
      usage: { input_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 100 },
    },
  }) + '\n');

  // Live CLI PID marker for file2 (pid 4242 alive, pid 9999 dead)
  fs.writeFileSync(path.join(claudeConfigDir, 'sessions', '4242.json'), JSON.stringify({
    pid: 4242,
    sessionId: '22222222-2222-4222-8222-222222222222',
  }));
  fs.writeFileSync(path.join(claudeConfigDir, 'sessions', '9999.json'), JSON.stringify({
    pid: 9999,
    sessionId: 'dead-session',
  }));

  const store = new SessionStore({
    claudeConfigDir,
    claudeAppDataDir,
    claudeJsonFile: null,
    isPidAlive: pid => pid === 4242,
  });
  t.after(() => store.close());

  // Caption match picks file1 despite file2 being live CLI
  const byCaption = store.read('Fix payment flow \u2014 Claude');
  assert.equal(byCaption.id, '11111111-1111-4111-8111-111111111111');
  assert.equal(byCaption.title, 'Fix payment flow');
  assert.equal(byCaption.projectName, 'alpha');
  assert.equal(byCaption.stats.effort, 'high');
  assert.equal(byCaption.stats.promptTokens, 5000);
  assert.equal(byCaption.stats.hitRate, 0.8);
  assert.equal(byCaption.stats.outputTokens, 200);
  assert.equal(byCaption.stats.tokensPerSecond, 100);
  assert.equal(byCaption.stats.quota.fiveHour, 15);
  assert.equal(byCaption.stats.quota.sevenDay, 41);
  assert.ok(byCaption.stats.costUsd > 0);

  // Bare 'Claude' caption resolves live PID 4242 (file2)
  const byLive = store.read('Claude');
  assert.equal(byLive.id, '22222222-2222-4222-8222-222222222222');
  assert.equal(byLive.stats.model, 'claude-opus-4-6');

  // Incremental append with a split/incomplete line followed by its completion
  const nextLine = JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-19T10:00:05.000Z',
    message: {
      id: 'msg_1b',
      model: 'claude-sonnet-4-6',
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'Edit' }],
      usage: { input_tokens: 200, cache_read_input_tokens: 5800, cache_creation_input_tokens: 0, output_tokens: 300 },
    },
  });
  const half = Math.floor(nextLine.length / 2);
  fs.appendFileSync(file1, nextLine.slice(0, half));
  const midRead = store.readId('11111111-1111-4111-8111-111111111111');
  // Partial tail should NOT corrupt stats or double-count
  assert.equal(midRead.stats.outputTokens, 200);
  assert.equal(midRead.stats.steps, 1);

  // Now complete the line
  fs.appendFileSync(file1, nextLine.slice(half) + '\n');
  const fullRead = store.readId('11111111-1111-4111-8111-111111111111');
  assert.equal(fullRead.stats.steps, 2);
  assert.equal(fullRead.stats.tools, 1);
  assert.equal(fullRead.stats.outputTokens, 500);
  assert.equal(fullRead.stats.lastPromptTokens, 6000);

  // release() clears current session pointer
  store.release();
  assert.equal(store.current, null);

  const health = store.getHealth();
  assert.equal(health.sessionCount, 2);
  assert.equal(health.roots.length, 4);
  assert.ok(health.roots.every(r => r.exists && r.readable));
});
