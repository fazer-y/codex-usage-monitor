'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeDailySeries,
  computeYAxis,
  enumerateDays,
  observedSecondsForDay,
  SECONDS_PER_DAY,
  MIN_TODAY_SECONDS,
} = require('../lib/token-rate');

function makeRecord(overrides = {}) {
  const harness = overrides.harness || 'codex';
  const platform = overrides.platform || (harness === 'codex' ? 'gpt' : harness === 'claude' ? 'claude' : 'gemini');
  const totalTokens = overrides.totalTokens ?? 0;
  const inputTokens = overrides.inputTokens ?? Math.floor(totalTokens * 0.8);
  const outputTokens = overrides.outputTokens ?? (totalTokens - inputTokens);
  return {
    harness,
    platform,
    sessionId: overrides.sessionId || `${harness}-${overrides.day || '2026-12-10'}`,
    sessionTitle: overrides.sessionTitle || 'Test session',
    kind: 'chat',
    parentSessionId: null,
    archived: false,
    projectKey: 'proj1',
    projectName: 'demo',
    day: overrides.day || '2026-12-10',
    model: overrides.model || 'gpt-5',
    modelLabel: overrides.modelLabel || 'GPT-5',
    requests: overrides.requests ?? 1,
    turns: overrides.turns ?? 1,
    tools: overrides.tools ?? 0,
    inputTokens,
    cachedInputTokens: overrides.cachedInputTokens ?? 0,
    cacheWriteInputTokens: overrides.cacheWriteInputTokens ?? 0,
    outputTokens,
    reasoningTokens: 0,
    totalTokens,
    generatedTokens: overrides.generatedTokens ?? outputTokens,
    generationMs: overrides.generationMs ?? 0,
    timedRequests: overrides.timedRequests ?? 0,
    firstTokenMs: 0,
    firstTokenCount: 0,
    toolMs: 0,
    usd: overrides.usd ?? 0,
    cacheSavingsUsd: 0,
    costComplete: true,
    partial: Boolean(overrides.partial),
    lastActivityAt: null,
  };
}

test('computeYAxis matches 61,745 reference benchmark exact tick ladder', () => {
  const axis = computeYAxis(61745, { scale: 'sqrt', plotHeight: 280 });
  assert.equal(axis.max, 70000);
  assert.deepEqual(axis.ticks, [0, 1000, 3000, 6000, 10000, 20000, 30000, 40000, 50000, 60000, 70000]);
});

test('computeYAxis handles linear scale, small USD values, and zero peak', () => {
  const linear = computeYAxis(61745, { scale: 'linear', plotHeight: 280 });
  assert.equal(linear.max, 70000);
  assert.deepEqual(linear.ticks, [0, 10000, 20000, 30000, 40000, 50000, 60000, 70000]);

  const usd = computeYAxis(2.45, { scale: 'sqrt', plotHeight: 280, metric: 'dailyUsd' });
  assert.equal(usd.max, 3);
  assert.equal(usd.ticks[0], 0);
  assert.equal(usd.ticks[usd.ticks.length - 1], 3);

  const empty = computeYAxis(0, { scale: 'sqrt', metric: 'dailyRate' });
  assert.deepEqual(empty, { max: 1000, ticks: [0, 1000] });
});

test('weighted3d on 3 full days matches 0.25*r(d-1) + 0.50*r(d) + 0.25*r(d+1) and guarantees exact additivity', () => {
  const records = [
    makeRecord({ harness: 'codex', day: '2026-12-10', totalTokens: 86400 * 1000 }),
    makeRecord({ harness: 'claude', day: '2026-12-10', totalTokens: 86400 * 2000 }),
    makeRecord({ harness: 'antigravity', day: '2026-12-10', totalTokens: 86400 * 500 }),

    makeRecord({ harness: 'codex', day: '2026-12-11', totalTokens: 86400 * 4000 }),
    makeRecord({ harness: 'claude', day: '2026-12-11', totalTokens: 86400 * 1000 }),
    makeRecord({ harness: 'antigravity', day: '2026-12-11', totalTokens: 86400 * 1500 }),

    makeRecord({ harness: 'codex', day: '2026-12-12', totalTokens: 86400 * 2000 }),
    makeRecord({ harness: 'claude', day: '2026-12-12', totalTokens: 86400 * 3000 }),
    makeRecord({ harness: 'antigravity', day: '2026-12-12', totalTokens: 86400 * 1000 }),
  ];

  const series = computeDailySeries(records, {
    from: '2026-12-10',
    to: '2026-12-12',
    metric: 'dailyRate',
    smoothing: 'weighted3d',
    now: new Date(2026, 11, 15, 12, 0, 0),
  });

  const mid = series.points[1];
  assert.equal(mid.day, '2026-12-11');
  // Expected: 0.25*1000 + 0.50*4000 + 0.25*2000 = 2750
  assert.ok(Math.abs(mid.smoothed.gpt - 2750) < 1e-9);
  // Expected: 0.25*2000 + 0.50*1000 + 0.25*3000 = 1750
  assert.ok(Math.abs(mid.smoothed.claude - 1750) < 1e-9);
  // Expected: 0.25*500 + 0.50*1500 + 0.25*1000 = 1125
  assert.ok(Math.abs(mid.smoothed.gemini - 1125) < 1e-9);
  assert.ok(Math.abs(mid.smoothed.total - (2750 + 1750 + 1125)) < 1e-9);

  // Check exact additivity across every non-missing day.
  for (const pt of series.points) {
    assert.equal(pt.missing, false);
    const sum = (pt.smoothed.gpt ?? 0) + (pt.smoothed.claude ?? 0) + (pt.smoothed.gemini ?? 0);
    assert.ok(Math.abs(sum - pt.smoothed.total) < 1e-9, `Additivity failed on ${pt.day}: ${sum} vs ${pt.smoothed.total}`);
  }
});

test('midnight protection clamps observedSeconds >= 60 and down-weights today in weighted3d', () => {
  // 00:00:10 local -> clamped to 60s
  const earlyNow = new Date(2026, 11, 19, 0, 0, 10);
  assert.equal(observedSecondsForDay('2026-12-19', '2026-12-19', earlyNow), MIN_TODAY_SECONDS);
  assert.equal(observedSecondsForDay('2026-12-18', '2026-12-19', earlyNow), SECONDS_PER_DAY);

  // 00:05:00 local -> 300s observed today; yesterday had 1000 tok/s (86.4M tokens),
  // today has a single 3M token burst (= 10,000 raw tok/s over 300s).
  // Duration-weighted 3-day mean on today: (1*86.4M + 2*3M) / (1*86400 + 2*300) = 92.4M / 87000 ≈ 1062 tok/s
  // instead of blowing up to 0.33*1000 + 0.67*10000 ≈ 7000 tok/s!
  const now5m = new Date(2026, 11, 19, 0, 5, 0);
  const records = [
    makeRecord({ harness: 'codex', day: '2026-12-18', totalTokens: 86400 * 1000 }),
    makeRecord({ harness: 'codex', day: '2026-12-19', totalTokens: 3_000_000 }),
  ];
  const series = computeDailySeries(records, {
    from: '2026-12-18',
    to: '2026-12-19',
    metric: 'dailyRate',
    smoothing: 'weighted3d',
    now: now5m,
  });
  const todayPt = series.points[1];
  assert.equal(todayPt.observedSeconds, 300);
  assert.equal(todayPt.partial, true);
  assert.ok(todayPt.partialReasons.includes('today'));
  assert.ok(Math.abs(todayPt.raw.total - 10000) < 1e-6);
  const expected = (1 * 86_400_000 + 2 * 3_000_000) / (1 * 86400 + 2 * 300);
  assert.ok(Math.abs(todayPt.smoothed.total - expected) < 1e-6);
  assert.ok(todayPt.smoothed.total < 1200, 'Duration weighting should prevent midnight blow-up');
});

test('missing days stay counted while smoothing bridges rest days continuously and partial days capture all 3 reasons', () => {
  const records = [
    makeRecord({ harness: 'codex', day: '2026-12-10', totalTokens: 86400 * 100 }),
    // 2026-12-11 is missing (0 tokens)
    makeRecord({ harness: 'claude', day: '2026-12-12', totalTokens: 86400 * 200, partial: true }),
    makeRecord({ harness: 'codex', day: '2026-12-13', totalTokens: 86400 * 150 }),
    makeRecord({ harness: 'codex', day: '2026-12-14', totalTokens: 86400 * 50 }),
  ];
  const series = computeDailySeries(records, {
    from: '2026-12-10',
    to: '2026-12-14',
    now: new Date(2026, 11, 14, 12, 0, 0),
    sourceErrors: new Set(['codex']),
  });

  assert.equal(series.range.days, 5);
  assert.equal(series.range.missingDays, 1);
  assert.equal(series.range.activeDays, 4);
  assert.equal(series.range.partialDays, 3); // Dec 12 (incomplete+source-error), Dec 13 (source-error), Dec 14 (today)

  // Missing rest day stays flagged missing:true for metadata/footer, while continuous
  // [1, 2, 1] smoothing bridges smoothly across it with exact additivity.
  const missingPt = series.points[1];
  assert.equal(missingPt.day, '2026-12-11');
  assert.equal(missingPt.missing, true);
  assert.equal(missingPt.partial, false);
  assert.ok(Math.abs(missingPt.smoothed.gpt - 25) < 1e-9);
  assert.ok(Math.abs(missingPt.smoothed.claude - 50) < 1e-9);
  assert.equal(missingPt.smoothed.gemini, null);
  assert.ok(Math.abs(missingPt.smoothed.total - 75) < 1e-9);

  const dec12 = series.points[2];
  assert.equal(dec12.partial, true);
  assert.ok(dec12.partialReasons.includes('incomplete-record'));
  assert.ok(dec12.partialReasons.includes('source-error:codex'));

  const dec14 = series.points[4];
  assert.equal(dec14.partial, true);
  assert.ok(dec14.partialReasons.includes('today'));
});

test('inactive platform masking emits null for unused platforms and long flat-zero stretches while keeping 1 zero-anchor day', () => {
  const records = [
    makeRecord({ harness: 'codex', day: '2026-11-01', totalTokens: 86400 * 500 }),
    makeRecord({ harness: 'codex', day: '2026-11-02', totalTokens: 86400 * 500 }),
    makeRecord({ harness: 'codex', day: '2026-11-03', totalTokens: 86400 * 500 }),
    makeRecord({ harness: 'codex', day: '2026-11-04', totalTokens: 86400 * 500 }),
    makeRecord({ harness: 'codex', day: '2026-11-05', totalTokens: 86400 * 500 }),
    makeRecord({ harness: 'antigravity', day: '2026-11-05', totalTokens: 86400 * 300 }),
    makeRecord({ harness: 'codex', day: '2026-11-06', totalTokens: 86400 * 500 }),
  ];
  const series = computeDailySeries(records, {
    from: '2026-11-01',
    to: '2026-11-06',
    smoothing: 'weighted3d',
    now: new Date(2026, 11, 10, 12, 0, 0),
  });

  // Gemini active only on Nov 5 -> weighted3d shoulder on Nov 4 & Nov 6, 1 zero-anchor on Nov 3,
  // and masked to null across earlier flat-zero days (Nov 1, Nov 2).
  assert.equal(series.points[0].smoothed.gemini, null); // Nov 1
  assert.equal(series.points[1].smoothed.gemini, null); // Nov 2
  assert.equal(series.points[2].smoothed.gemini, 0);    // Nov 3 (zero-anchor)
  assert.ok(Math.abs(series.points[3].smoothed.gemini - 75) < 1e-9);  // Nov 4 ramp
  assert.ok(Math.abs(series.points[4].smoothed.gemini - 150) < 1e-9); // Nov 5 peak
  assert.ok(series.points[5].smoothed.gemini > 0);                    // Nov 6 trailing ramp

  // Claude never active -> null on every day; exact additivity holds on every day.
  for (const pt of series.points) {
    assert.equal(pt.smoothed.claude, null);
    const sum = (pt.smoothed.gpt ?? 0) + (pt.smoothed.claude ?? 0) + (pt.smoothed.gemini ?? 0);
    assert.ok(Math.abs(sum - pt.smoothed.total) < 1e-9, `Additivity failed on ${pt.day}`);
  }
});

test('sparse data with long empty gap and isolated Dec 19 peak stays zero-anchored with zero detached peak', () => {
  // Mirrors real sparse personal timeline: Spring GPT burst -> multi-month empty gap -> isolated Dec 19 Gemini peak
  const records = [
    makeRecord({ harness: 'codex', day: '2026-03-10', totalTokens: 86400 * 1200 }),
    makeRecord({ harness: 'codex', day: '2026-03-12', totalTokens: 86400 * 1800 }),
    // Long empty wasteland: Mar 13 .. Dec 18
    makeRecord({ harness: 'antigravity', day: '2026-12-19', totalTokens: 86400 * 9000 }),
  ];
  const now = new Date(2026, 11, 19, 18, 0, 0);

  for (const smoothing of ['weighted3d', 'raw', 'weighted7d']) {
    const series = computeDailySeries(records, {
      from: '2026-03-08',
      to: '2026-12-19',
      metric: 'dailyRate',
      smoothing,
      now,
    });

    assert.equal(series.range.activeDays, 3);
    assert.equal(series.range.missingDays, series.range.days - 3);
    assert.equal(series.kpis.peak.day, '2026-12-19');
    assert.equal(series.kpis.peak.dominantPlatform, 'gemini');

    // Exact additivity on every single day (null or numeric)
    for (const pt of series.points) {
      assert.equal(pt.smoothed.claude, null);
      const sum = (pt.smoothed.gpt ?? 0) + (pt.smoothed.claude ?? 0) + (pt.smoothed.gemini ?? 0);
      assert.ok(Math.abs(sum - (pt.smoothed.total ?? 0)) < 1e-9, `Additivity failed on ${pt.day} (${smoothing})`);
    }

    // Dec 19 peak MUST have at least 1 connected preceding non-null point (zero detached UFO peak!)
    const lastIdx = series.points.length - 1;
    const dec19 = series.points[lastIdx];
    const dec18 = series.points[lastIdx - 1];
    assert.ok(dec19.smoothed.total > 0 && dec19.smoothed.gemini > 0);
    assert.ok(dec18.smoothed.total !== null && dec18.smoothed.gemini !== null,
      `Dec 18 must anchor Dec 19 peak in ${smoothing} mode`);

    if (smoothing === 'weighted3d') {
      const dec17 = series.points[lastIdx - 2];
      assert.equal(dec17.smoothed.total, 0, 'Dec 17 should be 0-anchor before Dec 18 ramp');
      assert.ok(dec18.smoothed.total > 0 && dec18.smoothed.total < dec19.smoothed.total,
        'Dec 18 should ramp smoothly toward Dec 19 peak');
    } else if (smoothing === 'raw') {
      assert.equal(dec18.smoothed.total, 0, 'Dec 18 should be 0-anchor directly before Dec 19 in raw mode');
    }

    // Deep inside the multi-month empty gap (e.g. August 15) must stay null
    const midGap = series.points.find((p) => p.day === '2026-08-15');
    assert.ok(midGap && midGap.missing);
    assert.deepEqual(midGap.smoothed, { gpt: null, claude: null, gemini: null, total: null });
  }
});

test('genSpeed, dailyTokens, dailyUsd, raw, and weighted7d modes compute accurately', () => {
  const records = [
    makeRecord({ harness: 'codex', day: '2026-12-10', totalTokens: 1000, generatedTokens: 400, generationMs: 4000, usd: 1.5 }),
    makeRecord({ harness: 'claude', day: '2026-12-10', totalTokens: 500, generatedTokens: 200, generationMs: 1000, usd: 2.5 }),
    makeRecord({ harness: 'codex', day: '2026-12-11', totalTokens: 2000, generatedTokens: 600, generationMs: 3000, usd: 3.0 }),
  ];
  const now = new Date(2026, 11, 15, 10, 0, 0);

  // genSpeed raw: day 10 codex = 100 tok/s, claude = 200 tok/s, total = 600/5s = 120 tok/s
  const gsRaw = computeDailySeries(records, { from: '2026-12-10', to: '2026-12-11', metric: 'genSpeed', smoothing: 'raw', now });
  assert.ok(Math.abs(gsRaw.points[0].smoothed.gpt - 100) < 1e-9);
  assert.ok(Math.abs(gsRaw.points[0].smoothed.claude - 200) < 1e-9);
  assert.ok(Math.abs(gsRaw.points[0].smoothed.total - 120) < 1e-9);

  // genSpeed weighted3d on day 10: codex = (2*400 + 1*600) / ((2*4000 + 1*3000)/1000) = 1400 / 11
  const gs3d = computeDailySeries(records, { from: '2026-12-10', to: '2026-12-11', metric: 'genSpeed', smoothing: 'weighted3d', now });
  assert.ok(Math.abs(gs3d.points[0].smoothed.gpt - (1400 / 11)) < 1e-9);

  // dailyTokens weighted7d
  const dt = computeDailySeries(records, { from: '2026-12-10', to: '2026-12-11', metric: 'dailyTokens', smoothing: 'weighted7d', now });
  // day 10: (4*1500 + 3*2000) / (4 + 3) = 12000 / 7
  assert.ok(Math.abs(dt.points[0].smoothed.total - (12000 / 7)) < 1e-9);

  // dailyUsd raw
  const usd = computeDailySeries(records, { from: '2026-12-10', to: '2026-12-11', metric: 'dailyUsd', smoothing: 'raw', now });
  assert.ok(Math.abs(usd.points[0].smoothed.total - 4.0) < 1e-9);
  assert.ok(Math.abs(usd.kpis.totalUsd - 7.0) < 1e-9);
});

test('reference benchmark 124-day wrapped series verifies peak 61,745, throughLabel, wrappedYear, and yAxis', () => {
  const days = enumerateDays('2026-08-18', '2026-12-19');
  assert.equal(days.length, 124);

  const records = [];
  for (const day of days) {
    if (day === '2026-09-01') continue; // 1 missing day
    if (day === '2026-12-12') {
      // Peak day: drive 3-day weighted mean to ~61,745 tok/s with GPT dominant
      records.push(makeRecord({ harness: 'codex', day, totalTokens: Math.round(86400 * 80000) }));
      records.push(makeRecord({ harness: 'claude', day, totalTokens: Math.round(86400 * 15000) }));
      records.push(makeRecord({ harness: 'antigravity', day, totalTokens: Math.round(86400 * 8490) }));
    } else if (day === '2026-12-11' || day === '2026-12-13') {
      records.push(makeRecord({ harness: 'codex', day, totalTokens: Math.round(86400 * 15000) }));
      records.push(makeRecord({ harness: 'claude', day, totalTokens: Math.round(86400 * 5000) }));
    } else {
      records.push(makeRecord({ harness: 'codex', day, totalTokens: Math.round(86400 * 5000) }));
      records.push(makeRecord({ harness: 'claude', day, totalTokens: Math.round(86400 * 3000) }));
    }
  }

  const now = new Date(2026, 11, 19, 0, 41, 0);
  const series = computeDailySeries(records, {
    from: '2026-08-18',
    to: '2026-12-19',
    metric: 'dailyRate',
    smoothing: 'weighted3d',
    scale: 'sqrt',
    now,
  });

  // On Dec 12: 0.25*20000 + 0.50*103490 + 0.25*20000 = 5000 + 51745 + 5000 = 61745 exactly!
  assert.equal(series.throughLabel, 'Dec 19 00:41');
  assert.equal(series.wrappedYear, 2026);
  assert.equal(series.range.days, 124);
  assert.equal(series.range.missingDays, 1);
  assert.equal(series.kpis.peak.day, '2026-12-12');
  assert.equal(Math.round(series.kpis.peak.value), 61745);
  assert.equal(series.kpis.peak.dominantPlatform, 'gpt');
  assert.equal(series.kpis.peak.label, 'Dec 12, 3-day avg');
  assert.equal(series.yAxis.max, 70000);
  assert.deepEqual(series.yAxis.ticks, [0, 1000, 3000, 6000, 10000, 20000, 30000, 40000, 50000, 60000, 70000]);
});

test('peak.dominantPlatform compares same-unit metric values on dailyUsd and genSpeed', () => {
  const records = [
    // Gemini has 100M tokens with $0 cost (unpriced), GPT has 1M tokens with $8.14 cost.
    makeRecord({ harness: 'antigravity', day: '2026-12-12', totalTokens: 100_000_000, usd: 0, generatedTokens: 500, generationMs: 10_000 }),
    makeRecord({ harness: 'codex', day: '2026-12-12', totalTokens: 1_000_000, usd: 8.14, generatedTokens: 1000, generationMs: 5_000 }),
  ];
  const now = new Date(2026, 11, 15, 12, 0, 0);

  const usdSeries = computeDailySeries(records, {
    from: '2026-12-12',
    to: '2026-12-12',
    metric: 'dailyUsd',
    smoothing: 'weighted3d',
    now,
  });
  assert.equal(usdSeries.kpis.peak.dominantPlatform, 'gpt');
  assert.ok(Math.abs(usdSeries.kpis.peak.value - 8.14) < 1e-9);

  // genSpeed: GPT = 200 tok/s, Gemini = 50 tok/s -> GPT must win despite lower totalTokens.
  const speedSeries = computeDailySeries(records, {
    from: '2026-12-12',
    to: '2026-12-12',
    metric: 'genSpeed',
    smoothing: 'raw',
    now,
  });
  assert.equal(speedSeries.kpis.peak.dominantPlatform, 'gpt');
});

