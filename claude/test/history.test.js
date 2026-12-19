'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { HistoryStore, MAX_BATCH } = require('../lib/history');
const { localDayFromMs } = require('../lib/transcript');

function makeTempRoots(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-history-test-'));
  const claudeConfigDir = path.join(root, '.claude');
  const claudeAppDataDir = path.join(root, 'AppDataClaude');
  fs.mkdirSync(path.join(claudeConfigDir, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(claudeAppDataDir, 'claude-code-sessions'), { recursive: true });
  fs.mkdirSync(path.join(claudeAppDataDir, 'local-agent-mode-sessions'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, claudeConfigDir, claudeAppDataDir };
}

function writeJsonl(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}

test('HistoryStore lists sessions, links subagents via parentThreadId, groups by local day & model, and skips transient files', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempRoots(t);
  const projDir = path.join(claudeConfigDir, 'projects', 'E--SecretPath-my-project');

  const day1Ts = new Date(2026, 11, 18, 14, 0, 0).toISOString();
  const day1EndTs = new Date(2026, 11, 18, 14, 0, 2).toISOString();
  const day2Ts = new Date(2026, 11, 19, 9, 0, 0).toISOString();
  const day2EndTs = new Date(2026, 11, 19, 9, 0, 4).toISOString();
  const expectedDay1 = localDayFromMs(Date.parse(day1Ts));
  const expectedDay2 = localDayFromMs(Date.parse(day2Ts));

  const mainId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const mainFile = path.join(projDir, `${mainId}.jsonl`);
  writeJsonl(mainFile, [
    {
      type: 'user',
      sessionId: mainId,
      cwd: 'E:\\SecretPath\\my-project',
      timestamp: day1Ts,
      message: { role: 'user', content: 'Implement feature\nsecond line secret' },
    },
    {
      type: 'assistant',
      timestamp: day1EndTs,
      message: {
        id: 'm_d1',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'tool_use', id: 't1', name: 'Read' }],
        usage: { input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 500, output_tokens: 200 },
      },
    },
    {
      type: 'user',
      timestamp: day2Ts,
      message: { role: 'user', content: 'Review with Opus' },
    },
    {
      type: 'assistant',
      timestamp: day2EndTs,
      message: {
        id: 'm_d2',
        model: 'claude-opus-4-6',
        content: [{ type: 'text', text: 'Looks good.' }],
        usage: { input_tokens: 500, cache_read_input_tokens: 3500, cache_creation_input_tokens: 0, output_tokens: 400 },
      },
    },
    { type: 'system', subtype: 'turn_duration', durationMs: 4000, timestamp: day2EndTs },
  ]);

  // Subagent file (with isSidechain: true!)
  const subFile = path.join(projDir, mainId, 'subagents', 'agent-explore-1.jsonl');
  writeJsonl(subFile, [
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: day2Ts,
      message: {
        id: 'm_sub1',
        model: 'claude-haiku-4-5-20251001',
        content: [{ type: 'text', text: 'Found files' }],
        usage: { input_tokens: 300, cache_read_input_tokens: 700, cache_creation_input_tokens: 0, output_tokens: 100 },
      },
    },
  ]);

  // Workflow subagent file
  const wfSubFile = path.join(projDir, mainId, 'subagents', 'workflows', 'review', 'agent-wf-1.jsonl');
  writeJsonl(wfSubFile, [
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: day2Ts,
      message: {
        id: 'm_wf1',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: 'Checked lint' }],
        usage: { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 50 },
      },
    },
  ]);

  // Transient files that MUST be ignored
  writeJsonl(path.join(projDir, 'ignored.filling.jsonl'), [{ type: 'assistant', message: { id: 'x', model: 'claude-sonnet-4-6', usage: { input_tokens: 1, output_tokens: 1 } } }]);
  writeJsonl(path.join(projDir, 'ignored.superseded-123.jsonl'), [{ type: 'assistant', message: { id: 'y', model: 'claude-sonnet-4-6', usage: { input_tokens: 1, output_tokens: 1 } } }]);

  const store = new HistoryStore({ claudeConfigDir, claudeAppDataDir, claudeJsonFile: null });
  t.after(() => store.close());

  const { sessions, timeZone } = store.list();
  assert.equal(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(sessions.length, 3);

  // Never leak raw secret path or multi-line preview in catalog list()
  assert.doesNotMatch(JSON.stringify(sessions), /SecretPath|second line secret/);

  const mainMeta = sessions.find(s => s.id === mainId);
  const subMeta = sessions.find(s => s.id === `${mainId}/agent-explore-1`);
  const wfMeta = sessions.find(s => s.id === `${mainId}/workflows/review/agent-wf-1`);
  assert.ok(mainMeta && subMeta && wfMeta);
  assert.equal(mainMeta.kind, 'code');
  assert.equal(mainMeta.title, 'Implement feature');
  assert.equal(mainMeta.projectName, 'my-project');
  assert.match(mainMeta.projectKey, /^[0-9a-f]{16}$/);
  assert.equal(subMeta.kind, 'agent');
  assert.equal(subMeta.parentThreadId, mainId);
  assert.equal(subMeta.projectKey, mainMeta.projectKey); // inherited from parent!
  assert.equal(wfMeta.kind, 'agent');
  assert.equal(wfMeta.parentThreadId, mainId);

  const { results } = store.read([mainId, subMeta.id, mainId]);
  assert.equal(results.length, 2); // deduplicated input IDs
  const mainRes = results[0];
  assert.equal(mainRes.turns, 2);
  assert.equal(mainRes.tools, 1);
  assert.equal(mainRes.incomplete, false);
  assert.equal(mainRes.rows.length, 2);
  assert.equal(mainRes.rows[0].day, expectedDay1);
  assert.equal(mainRes.rows[0].model, 'claude-sonnet-4-6');
  assert.equal(mainRes.rows[0].label, 'Claude Sonnet 4.6');
  assert.equal(mainRes.rows[0].input, 3500);
  assert.equal(mainRes.rows[0].cached, 2000);
  assert.equal(mainRes.rows[0].writes, 500);
  assert.equal(mainRes.rows[0].output, 200);
  assert.equal(mainRes.rows[0].tokens, 3700);
  assert.equal(mainRes.rows[0].generationMs, 2000);
  assert.ok(mainRes.rows[0].usd > 0);
  assert.ok(mainRes.rows[0].savings > 0);

  assert.equal(mainRes.rows[1].day, expectedDay2);
  assert.equal(mainRes.rows[1].model, 'claude-opus-4-6');
  assert.equal(mainRes.rows[1].generationMs, 4000);

  // Subagent isSidechain: true tokens were counted!
  assert.equal(results[1].rows[0].input, 1000);
  assert.equal(results[1].rows[0].output, 100);

  // Revision updates when file changes
  const revBefore = mainMeta.revision;
  fs.appendFileSync(mainFile, JSON.stringify({
    type: 'assistant',
    timestamp: day2EndTs,
    message: { id: 'm_d2_extra', model: 'claude-opus-4-6', usage: { input_tokens: 100, output_tokens: 50 } },
  }) + '\n');
  const revAfter = store.list().sessions.find(s => s.id === mainId).revision;
  assert.notEqual(revAfter, revBefore);
});

test('HistoryStore deduplicates Cowork .claude/projects vs audit.jsonl and falls back to audit.jsonl only when primary is absent', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempRoots(t);
  const coworkRoot = path.join(claudeAppDataDir, 'local-agent-mode-sessions', 'acct', 'org');
  fs.mkdirSync(coworkRoot, { recursive: true });

  // Cowork Session A: HAS BOTH .claude/projects AND audit.jsonl -> MUST ONLY read .claude/projects!
  fs.writeFileSync(path.join(coworkRoot, 'local_cw_primary.json'), JSON.stringify({
    sessionId: 'local_cw_primary',
    cliSessionId: 'cli-primary-1',
    title: 'Primary Cowork',
    userSelectedFolders: ['E:\\Work\\cowork-docs'],
  }));
  writeJsonl(
    path.join(coworkRoot, 'local_cw_primary', '.claude', 'projects', 'workspace', 'cli-primary-1.jsonl'),
    [{
      type: 'assistant',
      timestamp: '2026-12-19T07:00:00.000Z',
      message: {
        id: 'msg_cw_primary',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'From projects' }],
        usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 200 },
      },
    }],
  );
  // Duplicate audit.jsonl with HUGE tokens that MUST NOT be summed!
  writeJsonl(
    path.join(coworkRoot, 'local_cw_primary', 'audit.jsonl'),
    [{
      _audit_timestamp: '2026-12-19T07:00:00.000Z',
      type: 'assistant',
      message: {
        id: 'msg_cw_primary',
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 999999, output_tokens: 999999 },
      },
    }],
  );

  // Cowork Session B: NO .claude/projects, ONLY audit.jsonl -> MUST fall back to audit.jsonl!
  fs.writeFileSync(path.join(coworkRoot, 'local_cw_audit_only.json'), JSON.stringify({
    sessionId: 'local_cw_audit_only',
    title: 'Audit Only Cowork',
    cwd: 'E:\\Work\\audit-folder',
  }));
  writeJsonl(
    path.join(coworkRoot, 'local_cw_audit_only', 'audit.jsonl'),
    [{
      _audit_timestamp: '2026-12-19T07:30:00.000Z',
      _audit_hmac: 'hmac123',
      type: 'assistant',
      message: {
        id: 'msg_cw_audit',
        model: 'claude-opus-4-6',
        content: [{ type: 'text', text: 'From audit fallback' }],
        usage: { input_tokens: 400, cache_read_input_tokens: 600, cache_creation_input_tokens: 0, output_tokens: 150 },
      },
    }],
  );

  const store = new HistoryStore({ claudeConfigDir, claudeAppDataDir, claudeJsonFile: null });
  t.after(() => store.close());

  const { sessions, results } = store.readAll();
  assert.equal(sessions.length, 2);
  assert.equal(results.length, 2);

  const primary = results.find(r => r.id === 'local_cw_primary');
  const fallback = results.find(r => r.id === 'local_cw_audit_only');
  assert.ok(primary && fallback);
  assert.equal(primary.kind, 'cowork');
  assert.equal(primary.projectName, 'cowork-docs');
  assert.equal(primary.rows[0].input, 1000);
  assert.equal(primary.rows[0].output, 200);

  assert.equal(fallback.kind, 'cowork');
  assert.equal(fallback.projectName, 'audit-folder');
  assert.equal(fallback.rows[0].input, 1000);
  assert.equal(fallback.rows[0].cached, 600);
  assert.equal(fallback.rows[0].output, 150);
});

test('HistoryStore links Cowork subagents, falls back when .claude/projects has only ignored files, and flags unpriced models', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempRoots(t);
  const coworkRoot = path.join(claudeAppDataDir, 'local-agent-mode-sessions', 'acct', 'org');
  fs.mkdirSync(coworkRoot, { recursive: true });

  // Cowork with primary + subagent + duplicate audit.jsonl
  writeJsonl(
    path.join(coworkRoot, 'local_cw_sub', '.claude', 'projects', 'ws', 'cli-main.jsonl'),
    [{
      type: 'assistant',
      timestamp: '2026-12-19T08:00:00.000Z',
      message: { id: 'm_main', model: 'claude-sonnet-4-6', usage: { input_tokens: 500, output_tokens: 100 } },
    }],
  );
  writeJsonl(
    path.join(coworkRoot, 'local_cw_sub', '.claude', 'projects', 'ws', 'cli-main', 'subagents', 'agent-cw-1.jsonl'),
    [{
      type: 'assistant',
      isSidechain: true,
      timestamp: '2026-12-19T08:01:00.000Z',
      message: { id: 'm_sub', model: 'claude-unknown-future-model', usage: { input_tokens: 200, output_tokens: 50 } },
    }],
  );
  writeJsonl(
    path.join(coworkRoot, 'local_cw_sub', 'audit.jsonl'),
    [{ _audit_timestamp: '2026-12-19T08:00:00.000Z', type: 'assistant', message: { id: 'm_dup', model: 'claude-sonnet-4-6', usage: { input_tokens: 88888, output_tokens: 88888 } } }],
  );

  // Cowork where .claude/projects contains ONLY a .filling.jsonl file -> falls back to audit.jsonl
  writeJsonl(
    path.join(coworkRoot, 'local_cw_filling', '.claude', 'projects', 'ws', 'tmp.filling.jsonl'),
    [{ type: 'assistant', message: { id: 'm_ign', model: 'claude-sonnet-4-6', usage: { input_tokens: 1, output_tokens: 1 } } }],
  );
  writeJsonl(
    path.join(coworkRoot, 'local_cw_filling', 'audit.jsonl'),
    [{
      _audit_timestamp: '2026-12-19T08:05:00.000Z',
      type: 'assistant',
      message: { id: 'm_fb', model: 'claude-haiku-5-5', usage: { input_tokens: 300, output_tokens: 75 } },
    }],
  );

  const store = new HistoryStore({ claudeConfigDir, claudeAppDataDir, claudeJsonFile: null });
  t.after(() => store.close());

  const { results } = store.readAll();
  assert.equal(results.length, 3);
  const main = results.find(r => r.id === 'local_cw_sub');
  const sub = results.find(r => r.id === 'local_cw_sub/agent-cw-1');
  const fb = results.find(r => r.id === 'local_cw_filling');
  assert.ok(main && sub && fb);
  assert.equal(main.rows[0].input, 500);
  assert.equal(sub.parentThreadId, 'local_cw_sub');
  assert.equal(sub.kind, 'agent');
  assert.equal(sub.rows[0].costComplete, false);
  assert.equal(sub.rows[0].partial, true);
  assert.equal(sub.rows[0].usd, 0);
  assert.equal(fb.rows[0].input, 300);
  assert.equal(fb.rows[0].output, 75);
});

test('HistoryStore enforces MAX_BATCH and ID validation, supports readAll() > MAX_BATCH, and isolates missing files', t => {
  const { claudeConfigDir, claudeAppDataDir } = makeTempRoots(t);
  const projDir = path.join(claudeConfigDir, 'projects', 'p');
  for (let i = 1; i <= 8; i++) {
    writeJsonl(path.join(projDir, `session-${i}.jsonl`), [{
      type: 'assistant',
      timestamp: `2026-12-19T0${i}:00:00.000Z`,
      message: { id: `m_${i}`, model: 'claude-sonnet-4-6', usage: { input_tokens: 100 * i, output_tokens: 10 * i } },
    }]);
  }

  const store = new HistoryStore({ claudeConfigDir, claudeAppDataDir, claudeJsonFile: null });
  t.after(() => store.close());

  assert.equal(MAX_BATCH, 6);
  assert.throws(() => store.read([]), RangeError);
  assert.throws(() => store.read(['../escape']), RangeError);
  assert.throws(() => store.read(['a\\b']), RangeError);
  assert.throws(() => store.read(Array.from({ length: 7 }, (_, i) => `session-${i + 1}`)), RangeError);

  // readAll handles > MAX_BATCH sessions seamlessly
  const all = store.readAll();
  assert.equal(all.sessions.length, 8);
  assert.equal(all.results.length, 8);

  // Delete session-2 between list() and read() -> isolated as unavailable
  fs.unlinkSync(path.join(projDir, 'session-2.jsonl'));
  const { results } = store.read(['session-2', 'nonexistent-id', 'session-1']);
  assert.deepEqual(results[0], { id: 'session-2', unavailable: true });
  assert.deepEqual(results[1], { id: 'nonexistent-id', unavailable: true });
  assert.equal(results[2].id, 'session-1');
  assert.equal(results[2].rows[0].input, 100);
});
