'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const UNIFIED_DIR = path.resolve(__dirname, '..');
const WEB_DIR = path.join(UNIFIED_DIR, 'web');

const REQUIRED_WEB_FILES = [
  'index.html',
  'style.css',
  'messages.js',
  'format.js',
  'api.js',
  'app.js',
  'charts/token-rate-chart.js',
  'charts/breakdown-charts.js',
  'views/overview-view.js',
  'views/analytics-view.js',
  'views/harnesses-view.js',
];

function webUrl(relPath) {
  return pathToFileURL(path.join(WEB_DIR, relPath)).href;
}

function buildReferenceSeries() {
  // 124-day synthetic series modeled after the Token Rate Wrapped 2026 benchmark
  const points = [];
  const start = Date.UTC(2026, 7, 18); // 2026-08-18
  for (let i = 0; i < 124; i += 1) {
    const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
    const missing = i === 32; // 1 missing day (Sep 19)
    const partial = !missing && (i >= 18 && i < 30); // 12 partial days
    if (missing) {
      points.push({
        day,
        missing: true,
        partial: false,
        partialReasons: [],
        observedSeconds: 86400,
        raw: { gpt: 0, claude: 0, gemini: 0, total: 0 },
        smoothed: { gpt: null, claude: null, gemini: null, total: null },
        tokens: { gpt: 0, claude: 0, gemini: 0, total: 0 },
        genSpeed: { gpt: null, claude: null, gemini: null, total: null },
        usd: { gpt: 0, claude: 0, gemini: 0, total: 0 },
      });
      continue;
    }
    const isPeak = day === '2026-12-12';
    const gptRate = isPeak ? 58000 : 1200 + (i % 17) * 450;
    const claudeRate = isPeak ? 1745 : 1800 + ((i * 7) % 15) * 600;
    const geminiRate = i >= 95 ? (isPeak ? 2000 : 900 + (i % 9) * 520) : null;
    const totalRate = gptRate + claudeRate + (geminiRate || 0);
    points.push({
      day,
      missing: false,
      partial,
      partialReasons: partial ? ['incomplete-log'] : [],
      observedSeconds: i === 123 ? 2460 : 86400,
      raw: { gpt: gptRate, claude: claudeRate, gemini: geminiRate || 0, total: totalRate },
      smoothed: { gpt: gptRate, claude: claudeRate, gemini: geminiRate, total: totalRate },
      tokens: {
        gpt: Math.round(gptRate * 86400),
        claude: Math.round(claudeRate * 86400),
        gemini: Math.round((geminiRate || 0) * 86400),
        total: Math.round(totalRate * 86400),
      },
      genSpeed: { gpt: 118.4, claude: 86.2, gemini: geminiRate ? 142.0 : null, total: 112.4 },
      usd: { gpt: 12.4, claude: 18.1, gemini: geminiRate ? 2.5 : 0, total: 33.0 },
    });
  }

  return {
    timeZone: 'Asia/Shanghai',
    generatedAt: '2026-12-19T00:41:00.000Z',
    throughLabel: 'Dec 19 00:41',
    wrappedYear: 2026,
    metric: 'dailyRate',
    smoothing: 'weighted3d',
    scale: 'sqrt',
    range: { from: '2026-08-18', to: '2026-12-19', days: 124, activeDays: 123, partialDays: 12, missingDays: 1 },
    kpis: {
      peak: { day: '2026-12-12', value: 61745, dominantPlatform: 'gpt', label: 'Dec 12, 3-day avg' },
      totalTokens: 111600000000,
      totalUsd: 1842.5,
      avgDailyRate: 10499,
      avgGenSpeed: 112.4,
      overallCacheHit: 0.842,
    },
    platforms: {
      gpt: { label: 'GPT', harness: 'codex', color: '#10a37f', tokens: 52900000000, usd: 710, requests: 12000, sessions: 420, cacheHit: 0.86, genSpeed: 118 },
      claude: { label: 'Claude', harness: 'claude', color: '#d97757', tokens: 47400000000, usd: 980, requests: 9400, sessions: 310, cacheHit: 0.82, genSpeed: 88 },
      gemini: { label: 'Gemini', harness: 'antigravity', color: '#4e7cf6', tokens: 11300000000, usd: 152.5, requests: 3100, sessions: 140, cacheHit: 0.79, genSpeed: 145 },
    },
    yAxis: { max: 70000, ticks: [0, 1000, 3000, 6000, 10000, 20000, 30000, 40000, 50000, 60000, 70000] },
    points,
  };
}

describe('unified/web static asset & module integrity', () => {
  it('contains every required frontend asset and stays 100% offline', () => {
    for (const rel of REQUIRED_WEB_FILES) {
      const fullPath = path.join(WEB_DIR, rel);
      assert.ok(fs.existsSync(fullPath), `Missing web asset: ${rel}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(content.trim().length > 0, `Empty web asset: ${rel}`);
    }

    const html = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(WEB_DIR, 'style.css'), 'utf8');
    const htmlWithoutXmlns = html.replace(/https?:\/\/www\.w3\.org\/2000\/svg/gi, '');
    assert.ok(html.includes('<title>Token Rate</title>'), 'index.html must use clean English <title>Token Rate</title>');
    assert.ok(html.includes('type="module" src="./app.js"'), 'index.html must load ./app.js as ES module');
    assert.ok(html.includes('href="./style.css"'), 'index.html must link ./style.css');
    assert.ok(!/https?:\/\//i.test(htmlWithoutXmlns), 'index.html must not reference external CDN URLs');
    assert.ok(!/https?:\/\//i.test(css), 'style.css must not reference external CDN URLs');
    assert.ok(css.includes('#080d1a') && css.includes('#14264a') && css.includes('#0d2d34'),
      'style.css must preserve Token Rate dark palette & ambient orb tokens');
    assert.ok(css.includes('[data-theme="light"]'), 'style.css must define light theme override');
    assert.ok(css.includes('--font-sans:') && css.includes('--font-display:') && css.includes('--font-mono:'),
      'style.css must define --font-sans, --font-display, and --font-mono typography tokens');
    const monoDecl = css.match(/--font-mono:\s*([^;]+);/);
    assert.ok(monoDecl && monoDecl[1].includes('Microsoft YaHei UI'),
      '--font-mono must include Microsoft YaHei UI before monospace so CJK never falls back to SimSun');
    assert.ok(css.includes('#10a37f') && css.includes('#d97757') && css.includes('#5b8def'),
      'style.css must use official OpenAI, Anthropic, and Gemini dark signature brand colors');
    assert.ok(css.includes('#0e9472') && css.includes('#c6613f') && css.includes('#4272e8'),
      'style.css must use refined OpenAI, Anthropic, and Gemini light signature brand colors');
  });

  it('has valid ES module import graph with zero missing files', () => {
    const jsFiles = REQUIRED_WEB_FILES.filter((f) => f.endsWith('.js'));
    const importRe = /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    for (const rel of jsFiles) {
      const abs = path.join(WEB_DIR, rel);
      const src = fs.readFileSync(abs, 'utf8');
      let match;
      while ((match = importRe.exec(src)) !== null) {
        const spec = match[1];
        assert.ok(spec.startsWith('./') || spec.startsWith('../'),
          `Browser ESM import in ${rel} must be relative, got: ${spec}`);
        assert.ok(spec.endsWith('.js'),
          `Browser ESM import in ${rel} must include .js extension, got: ${spec}`);
        const target = path.resolve(path.dirname(abs), spec);
        assert.ok(fs.existsSync(target), `Broken import "${spec}" in ${rel} -> ${target}`);
      }
    }
  });

  it('dynamically imports every web ES module cleanly in Node without browser globals', async () => {
    const jsFiles = REQUIRED_WEB_FILES.filter((f) => f.endsWith('.js'));
    for (const rel of jsFiles) {
      const mod = await import(webUrl(rel));
      assert.ok(mod && typeof mod === 'object', `Failed to import ${rel}`);
    }
  });
});

describe('messages.js i18n parity & locale detection', () => {
  it('maintains 100% key parity across zh-CN, zh-TW, and en with non-empty strings', async () => {
    const { MESSAGES, SUPPORTED_LOCALES, normalizeLocale, createTranslator } = await import(webUrl('messages.js'));
    assert.deepEqual(SUPPORTED_LOCALES, ['zh-CN', 'zh-TW', 'en']);

    const enKeys = Object.keys(MESSAGES.en).sort();
    assert.ok(enKeys.length >= 100, `Expected rich i18n dictionary, got ${enKeys.length} keys`);

    for (const loc of SUPPORTED_LOCALES) {
      const keys = Object.keys(MESSAGES[loc]).sort();
      assert.deepEqual(keys, enKeys, `Locale ${loc} key mismatch vs en`);
      assert.equal(MESSAGES[loc]['app.title'], 'Token Rate', `${loc} app.title must be clean English "Token Rate"`);
      for (const k of keys) {
        assert.equal(typeof MESSAGES[loc][k], 'string', `${loc}.${k} must be string`);
        assert.ok(MESSAGES[loc][k].trim().length > 0, `${loc}.${k} must not be empty`);
      }
    }

    assert.equal(normalizeLocale('zh-Hans-CN'), 'zh-CN');
    assert.equal(normalizeLocale('zh-HK'), 'zh-TW');
    assert.equal(normalizeLocale('zh-TW'), 'zh-TW');
    assert.equal(normalizeLocale('en-US'), 'en');
    assert.equal(normalizeLocale(''), 'zh-CN');

    const tEn = createTranslator('en');
    assert.equal(tEn('overview.kpi.daysCount', { n: 124 }), '124 Days');
    const tZh = createTranslator('zh-CN');
    assert.equal(tZh('overview.kpi.daysCount', { n: 124 }), '124 天');
  });
});

describe('format.js pure helpers', () => {
  it('formats compact tokens, integers, USD, percentages, durations, dates, and escapes XSS', async () => {
    const fmt = await import(webUrl('format.js'));
    assert.equal(fmt.formatCompactTokens(111600000000), '111.6B');
    assert.equal(fmt.formatCompactTokens(52900000000), '52.9B');
    assert.equal(fmt.formatCompactTokens(11300000000), '11.3B');
    assert.equal(fmt.formatCompactTokens(1500000), '1.5M');
    assert.equal(fmt.formatCompactTokens(0), '0');
    assert.equal(fmt.formatCompactTokens(null), '—');

    assert.equal(fmt.formatInteger(61745), '61,745');
    assert.equal(fmt.formatUsd(12.345), '$12.35');
    assert.equal(fmt.formatUsd(12.345, { partial: true }), '≥$12.35');
    assert.equal(fmt.formatPercent(0.842), '84.2%');
    assert.equal(fmt.formatDurationMs(420), '420ms');
    assert.equal(fmt.formatDurationMs(1850), '1.85s');
    assert.equal(fmt.formatDateRangeLabel('2026-08-18', '2026-12-19', 'en'), 'Aug 18 - Dec 19');

    const escaped = fmt.escapeHtml('<script>alert("x&\'y")</script>');
    assert.ok(!escaped.includes('<script>'));
    assert.equal(escaped, '&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;');
  });
});

describe('charts/token-rate-chart.js SVG generation & export', () => {
  it('renders realistic 124-day benchmark chart with sqrt ticks, missing-day gap, partial & peak markers', async () => {
    const chart = await import(webUrl('charts/token-rate-chart.js'));
    const series = buildReferenceSeries();

    const svg = chart.buildTokenRateSvg(series, {
      metric: 'dailyRate',
      smoothing: 'weighted3d',
      scale: 'sqrt',
      locale: 'en',
      theme: 'dark',
    });

    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
    assert.ok(!svg.includes('NaN') && !svg.includes('Infinity'), 'SVG must not contain NaN/Infinity');
    assert.ok(svg.includes('70,000') && svg.includes('10,000') && svg.includes('1,000'), 'Must render sqrt tick labels');
    assert.ok(svg.includes('series-gpt') && svg.includes('series-claude') && svg.includes('series-gemini') && svg.includes('series-total'));
    assert.ok(svg.includes('data-day="2026-12-12"'), 'Must render peak marker on Dec 12');

    // Verify 12 partial markers rendered
    const partialCount = (svg.match(/class="partial-marker"/g) || []).length;
    assert.equal(partialCount, 12, 'Must render 12 hollow partial-day markers');

    // Missing day splits total polyline into 2 distinct <path> segments
    const totalGroup = svg.match(/<g class="series-group series-total">([\s\S]*?)<\/g>/);
    assert.ok(totalGroup, 'Missing total series group');
    const totalPathCount = (totalGroup[1].match(/<path /g) || []).length;
    assert.equal(totalPathCount, 2, 'Missing day must split Total line into 2 segments');

    // Hidden series omits its paths
    const hiddenSvg = chart.buildTokenRateSvg(series, {
      hiddenSeries: new Set(['gemini']),
    });
    const geminiGroup = hiddenSvg.match(/<g class="series-group series-gemini">([\s\S]*?)<\/g>/);
    assert.ok(geminiGroup && geminiGroup[1] === '', 'Hidden series must emit no paths');
  });

  it('builds self-contained Wrapped export SVG with zero CSS variables', async () => {
    const chart = await import(webUrl('charts/token-rate-chart.js'));
    const { createTranslator } = await import(webUrl('messages.js'));
    const series = buildReferenceSeries();

    const exportSvg = chart.buildOverviewCardExportSvg(series, {
      theme: 'dark',
      locale: 'en',
      t: createTranslator('en'),
    });

    assert.ok(exportSvg.startsWith('<svg ') && exportSvg.endsWith('</svg>'));
    assert.ok(!exportSvg.includes('var(--'), 'Standalone export SVG must use explicit hex colors, not CSS vars');
    assert.ok(!exportSvg.includes('NaN') && !exportSvg.includes('Infinity'));
    assert.ok(exportSvg.includes('Token Rate'));
    assert.ok(exportSvg.includes('2026'));
    assert.ok(exportSvg.includes('61,745'));
    assert.ok(exportSvg.includes('111.6B'));
    assert.ok(exportSvg.includes('52.9B') && exportSvg.includes('47.4B') && exportSvg.includes('11.3B'));
    assert.ok(exportSvg.includes('#14264a') && exportSvg.includes('#0d2d34'), 'Must include ambient orbs');
    assert.ok(exportSvg.includes('Microsoft YaHei UI'), 'Export SVG fonts must include Microsoft YaHei UI CJK fallback');
    assert.ok(!exportSvg.includes("Consolas, monospace"), 'Export SVG must never use bare Consolas, monospace without CJK fallback');

    const exportSvgZh = chart.buildOverviewCardExportSvg(series, {
      theme: 'dark',
      locale: 'zh-CN',
      t: createTranslator('zh-CN'),
    });
    assert.ok(exportSvgZh.includes('Token Rate'), 'zh-CN export must keep English Token Rate brand');
    assert.ok(exportSvgZh.includes('统计区间') && exportSvgZh.includes('8月18日 – 12月19日'));
    assert.ok(exportSvgZh.includes('峰值速率') && exportSvgZh.includes('12月12日 · 3日加权'));
    assert.ok(exportSvgZh.includes('总 Token 用量') && exportSvgZh.includes('GPT 用量'));
    assert.ok(exportSvgZh.includes('日均速率 (tokens/s)') && exportSvgZh.includes('截至 12月19日 00:41'));
  });

  it('handles empty and single-day datasets safely without NaN', async () => {
    const chart = await import(webUrl('charts/token-rate-chart.js'));

    const emptySvg = chart.buildTokenRateSvg({ points: [], yAxis: { max: 0, ticks: [] } });
    assert.ok(emptySvg.startsWith('<svg ') && !emptySvg.includes('NaN') && !emptySvg.includes('Infinity'));

    const oneDaySvg = chart.buildTokenRateSvg({
      points: [{
        day: '2026-12-19',
        missing: false,
        partial: true,
        observedSeconds: 3600,
        raw: { gpt: 500, claude: 0, gemini: 0, total: 500 },
        smoothed: { gpt: 500, claude: null, gemini: null, total: 500 },
        tokens: { gpt: 1800000, claude: 0, gemini: 0, total: 1800000 },
        genSpeed: { gpt: 95, claude: null, gemini: null, total: 95 },
        usd: { gpt: 0.42, claude: 0, gemini: 0, total: 0.42 },
      }],
      kpis: { peak: { day: '2026-12-19', value: 500, dominantPlatform: 'gpt' } },
    });
    assert.ok(oneDaySvg.includes('<circle ') && !oneDaySvg.includes('NaN') && !oneDaySvg.includes('Infinity'));
  });

  it('preserves inactive-platform null masking when smoothing="raw" and uses compact chart height', async () => {
    const chart = await import(webUrl('charts/token-rate-chart.js'));
    const rawSeries = {
      metric: 'dailyRate',
      smoothing: 'raw',
      scale: 'sqrt',
      yAxis: { max: 2000, ticks: [0, 500, 1000, 2000] },
      points: [
        {
          day: '2026-12-17',
          missing: false,
          partial: false,
          observedSeconds: 86400,
          raw: { gpt: 800, claude: 0, gemini: 400, total: 1200 },
          smoothed: { gpt: 800, claude: null, gemini: 400, total: 1200 },
          tokens: { gpt: 69120000, claude: 0, gemini: 34560000, total: 103680000 },
          genSpeed: { gpt: 110, claude: null, gemini: 130, total: 120 },
          usd: { gpt: 1.2, claude: 0, gemini: 0.4, total: 1.6 },
        },
        {
          day: '2026-12-18',
          missing: false,
          partial: false,
          observedSeconds: 86400,
          raw: { gpt: 1100, claude: 0, gemini: 600, total: 1700 },
          smoothed: { gpt: 1100, claude: null, gemini: 600, total: 1700 },
          tokens: { gpt: 95040000, claude: 0, gemini: 51840000, total: 146880000 },
          genSpeed: { gpt: 115, claude: null, gemini: 135, total: 125 },
          usd: { gpt: 1.5, claude: 0, gemini: 0.6, total: 2.1 },
        },
      ],
    };

    const svg = chart.buildTokenRateSvg(rawSeries, {
      metric: 'dailyRate',
      smoothing: 'raw',
      scale: 'sqrt',
    });
    const claudeGroup = svg.match(/<g class="series-group series-claude">([\s\S]*?)<\/g>/);
    assert.ok(claudeGroup, 'Missing series-claude group');
    assert.equal(claudeGroup[1], '', 'Inactive platform (smoothed=null, raw=0) must draw nothing in raw mode');

    const gptGroup = svg.match(/<g class="series-group series-gpt">([\s\S]*?)<\/g>/);
    assert.ok(gptGroup && gptGroup[1].includes('<path '), 'Active platform must still render path in raw mode');

    const geom = chart.computeChartGeometry(rawSeries);
    assert.ok(geom.height <= 280, `Expected compact default chart height <= 280 for 1280x860 fit, got ${geom.height}`);
  });

  it('uses monotone cubic Bezier splines, gradient area fills, suppresses single-platform Total overlap, and compacts sparse gaps in active mode', async () => {
    const chart = await import(webUrl('charts/token-rate-chart.js'));
    const { computeDailySeries } = require('../lib/token-rate');

    // Sparse real-world pattern: Spring GPT-only burst + 5-month empty gap + isolated Dec 19 Gemini peak
    const makeRec = (harness, day, totalTokens) => ({
      harness,
      platform: harness === 'codex' ? 'gpt' : harness === 'claude' ? 'claude' : 'gemini',
      sessionId: `${harness}-${day}`,
      day,
      model: harness === 'codex' ? 'gpt-5.4' : 'gemini-2.5-pro',
      requests: 2,
      inputTokens: Math.floor(totalTokens * 0.8),
      cachedInputTokens: 0,
      outputTokens: Math.floor(totalTokens * 0.2),
      totalTokens,
      generatedTokens: Math.floor(totalTokens * 0.2),
      generationMs: 0,
      usd: 1,
      partial: false,
    });

    const records = [
      makeRec('codex', '2026-03-05', 86400 * 1400),
      makeRec('codex', '2026-03-06', 86400 * 2600),
      makeRec('codex', '2026-03-08', 86400 * 1900),
      makeRec('codex', '2026-03-11', 86400 * 3200),
      // 9-month empty wasteland
      makeRec('antigravity', '2026-12-19', 86400 * 12000),
    ];

    const series = computeDailySeries(records, {
      from: '2026-03-01',
      to: '2026-12-19',
      metric: 'dailyRate',
      smoothing: 'weighted3d',
      scale: 'sqrt',
      now: new Date(2026, 11, 19, 18, 0, 0),
    });

    // Sparse range (> 45% missing & >= 3 active days) auto-resolves to 'active' mode
    assert.equal(chart.resolveEffectiveAxisMode(series, 'auto'), 'active');
    assert.equal(chart.resolveEffectiveAxisMode(series, 'calendar'), 'calendar');

    const activeGeom = chart.computeChartGeometry(series, { axisMode: 'auto' });
    assert.equal(activeGeom.axisMode, 'active');
    assert.ok(activeGeom.points.length < series.points.length / 4, 'Active mode must collapse multi-month empty gap');
    assert.ok(activeGeom.gaps.length >= 1, 'Active mode must emit at least 1 gap divider');
    assert.ok(activeGeom.gaps[0].hiddenDays > 200, `Expected collapsed gap > 200 days, got ${activeGeom.gaps[0].hiddenDays}`);

    // Zero isolated single dots (peak on Dec 19 is smoothly anchored!)
    for (const key of ['gpt', 'claude', 'gemini', 'total']) {
      assert.equal(activeGeom.paths[key].singles.length, 0, `Expected zero isolated dots for ${key}`);
    }
    assert.ok(activeGeom.paths.gemini.segments.length >= 1, 'Dec 19 Gemini peak must connect via a curve segment');

    // Single-platform Total overlap must be suppressed (no muddy black-green caterpillar!)
    assert.equal(activeGeom.paths.total.segments.length, 0, 'Total should not overlap when only 1 platform is active at a time');

    const activeSvg = chart.buildTokenRateSvg(series, { axisMode: 'auto', theme: 'light', locale: 'zh-CN' });
    assert.ok(activeSvg.includes('<linearGradient id="tr-live-area-gpt"'), 'Must define GPT gradient area fill');
    assert.ok(activeSvg.includes('class="series-area series-area-gpt"'), 'Must render GPT area fill');
    assert.ok(activeSvg.includes('class="series-area series-area-gemini"'), 'Must render Gemini area fill');
    assert.ok(activeSvg.includes('class="gap-divider"'), 'Active mode must render gap divider');
    assert.ok(/ d="M[\d.,]+ C[\d.,\sC]+"/.test(activeSvg), 'Must render smooth cubic Bezier (C) spline paths');
    assert.ok(!activeSvg.includes('NaN') && !activeSvg.includes('Infinity'));

    // Verify monotone cubic spline never overshoots below plotBottom
    const pathMatches = activeSvg.match(/ d="M[^"]+C[^"]+"/g) || [];
    assert.ok(pathMatches.length >= 2, 'Expected smooth spline paths');
    for (const attr of pathMatches) {
      const coords = attr.match(/[\d.]+,[\d.]+/g) || [];
      for (const pair of coords) {
        const y = Number(pair.split(',')[1]);
        assert.ok(y <= activeGeom.plotBottom + 0.01 && y >= activeGeom.margin.top - 0.01,
          `Spline control/anchor Y=${y} must stay strictly within [${activeGeom.margin.top}, ${activeGeom.plotBottom}]`);
      }
    }

    // Calendar mode preserves full calendar timeline with zero gap dividers
    const calGeom = chart.computeChartGeometry(series, { axisMode: 'calendar' });
    assert.equal(calGeom.axisMode, 'calendar');
    assert.equal(calGeom.points.length, series.points.length);
    assert.equal(calGeom.gaps.length, 0);
  });
});

describe('charts/breakdown-charts.js & helpers', () => {
  it('renders harness donut, model bars, and calendar heatmap cleanly for populated and empty inputs', async () => {
    const bd = await import(webUrl('charts/breakdown-charts.js'));

    const share = bd.buildHarnessShareSvg([
      { harness: 'codex', tokens: 52900000000 },
      { harness: 'claude', tokens: 47400000000 },
      { harness: 'antigravity', tokens: 11300000000 },
    ]);
    assert.ok(share.svg.includes('<svg ') && share.svg.includes('111.6B') && !share.svg.includes('NaN'));
    assert.ok(share.svg.includes('<linearGradient') && share.svg.includes('#0e9472') && share.svg.includes('#c6613f') && share.svg.includes('#4285f4'),
      'Harness share donut must use signature lab gradients');
    assert.equal(share.rows.length, 3);

    // Single-harness 100% donut renders cleanly without degenerate wedge arc
    const singleShare = bd.buildHarnessShareSvg([{ harness: 'antigravity', tokens: 9000000 }]);
    assert.ok(singleShare.svg.includes('<circle ') && !singleShare.svg.includes('NaN'));

    const bars = bd.buildModelBarsSvg([
      { harness: 'codex', modelLabel: 'gpt-5.4', tokens: 40000000000 },
      { harness: 'claude', modelLabel: 'claude-opus-4-6', tokens: 30000000000 },
      { harness: 'antigravity', modelLabel: 'Gemini 4 Neon', tokens: 20000000000 },
      { harness: 'antigravity', modelLabel: 'Gemini Neon', tokens: 10000000000 },
    ]);
    assert.ok(bars.svg.includes('gpt-5.4') && bars.svg.includes('claude-opus-4-6') && bars.svg.includes('Gemini 4 Neon') && !bars.svg.includes('NaN'));
    assert.ok(bars.svg.includes('var(--bar-track)') && bars.svg.includes('mb-grad-0') && bars.svg.includes('mb-grad-3'),
      'Top models bars must render neutral tracks and per-model gradient fills');

    const cal = bd.buildCalendarHeatmapSvg([
      { day: '2026-12-17', tokens: 1000000 },
      { day: '2026-12-18', tokens: 5000000 },
      { day: '2026-12-19', tokens: 9000000 },
    ], { selectedDay: '2026-12-18' });
    assert.ok(cal.svg.includes('data-day="2026-12-18"') && cal.svg.includes('is-selected') && !cal.svg.includes('NaN'));

    // Empty datasets
    assert.equal(bd.buildHarnessShareSvg([]).total, 0);
    assert.equal(bd.buildModelBarsSvg([]).svg, '');
    assert.equal(bd.buildCalendarHeatmapSvg([]).svg, '');

    // Verify all breakdown SVGs carry CJK sans fallback instead of bare monospace
    for (const markup of [share.svg, bars.svg, cal.svg]) {
      assert.ok(markup.includes('Microsoft YaHei UI'), 'Breakdown SVG must include Microsoft YaHei UI fallback');
      assert.ok(!markup.includes('Consolas, monospace'), 'Breakdown SVG must not use bare Consolas, monospace');
    }
  });

  it('builds API query strings and timeframe presets accurately', async () => {
    const { buildQueryString } = await import(webUrl('api.js'));
    const { resolveTimeframeDates } = await import(webUrl('views/overview-view.js'));

    assert.equal(buildQueryString({ from: '2026-12-01', to: '', harnesses: ['codex', 'claude'], mergeSubagents: true }),
      '?from=2026-12-01&harnesses=codex%2Cclaude&mergeSubagents=true');
    assert.equal(buildQueryString({ a: null, b: [], c: '' }), '');

    const fixedNow = new Date(2026, 11, 19, 12, 0, 0);
    assert.deepEqual(resolveTimeframeDates('7d', '', '', fixedNow), { from: '2026-12-13', to: '2026-12-19' });
    assert.deepEqual(resolveTimeframeDates('wrapped', '', '', fixedNow), { from: '2026-01-01', to: '2026-12-19' });
    assert.deepEqual(resolveTimeframeDates('all', '', '', fixedNow), { from: '', to: '' });
  });
});

describe('UX helpers: localized plugin notes, analytics date presets, and URL-hash history', () => {
  it('localizes standard backend plugin helper notes while preserving custom diagnostics/errors', async () => {
    const { resolvePluginHelperNote } = await import(webUrl('views/harnesses-view.js'));
    const { createTranslator } = await import(webUrl('messages.js'));
    const tZh = createTranslator('zh-CN');
    const tTw = createTranslator('zh-TW');
    const tEn = createTranslator('en');

    const codexInstall = resolvePluginHelperNote({
      id: 'codex',
      plugin: {
        mechanism: 'codex-plugin-mcp',
        installed: false,
        enabled: false,
        notes: 'Install registers the MCP plugin in ~/.codex/config.toml via Codex CLI.',
      },
    }, tZh);
    assert.equal(codexInstall.isError, false);
    assert.match(codexInstall.text, /安装/);
    assert.match(codexInstall.text, /config\.toml/);

    const claudeNote = resolvePluginHelperNote({
      id: 'claude',
      plugin: {
        mechanism: 'claude-desktop-mcp',
        installed: true,
        enabled: true,
        notes: 'Restart Claude Desktop after installing, toggling, or removing the MCP server so Claude reloads claude_desktop_config.json.',
      },
    }, tTw);
    assert.equal(claudeNote.isError, false);
    assert.match(claudeNote.text, /重新啟動 Claude Desktop/);

    const agDisabled = resolvePluginHelperNote({
      id: 'antigravity',
      plugin: {
        mechanism: 'antigravity-sidecar',
        installed: true,
        enabled: false,
        notes: 'Sidecar (antigravity-usage-monitor) installed but currently disabled.',
      },
    }, tZh);
    assert.equal(agDisabled.isError, false);
    assert.match(agDisabled.text, /停用/);

    const customError = resolvePluginHelperNote({
      id: 'claude',
      plugin: {
        mechanism: 'claude-desktop-mcp',
        installed: false,
        enabled: false,
        error: 'Invalid JSON in claude_desktop_config.json',
        notes: 'Invalid JSON in claude_desktop_config.json',
      },
    }, tZh);
    assert.equal(customError.isError, true);
    assert.equal(customError.text, 'Invalid JSON in claude_desktop_config.json');

    const customNote = resolvePluginHelperNote({
      id: 'codex',
      plugin: {
        mechanism: 'codex-plugin-mcp',
        installed: true,
        enabled: true,
        notes: 'Custom diagnostic banner from wrapper.',
      },
    }, tEn);
    assert.equal(customNote.isError, false);
    assert.equal(customNote.text, 'Custom diagnostic banner from wrapper.');
  });

  it('formats active analytics date filters and detects quick date presets', async () => {
    const {
      formatActiveDateFilter,
      resolveAnalyticsDatePresetRange,
      detectActiveAnalyticsDatePreset,
    } = await import(webUrl('views/analytics-view.js'));

    const fixedNow = new Date(2026, 11, 19, 12, 0, 0);
    assert.equal(formatActiveDateFilter('', ''), '');
    assert.equal(formatActiveDateFilter('2026-03-26', '2026-03-26'), '2026-03-26');
    assert.equal(formatActiveDateFilter('2026-03-01', '2026-03-26'), '2026-03-01 – 2026-03-26');
    assert.equal(formatActiveDateFilter('2026-03-01', ''), '≥ 2026-03-01');
    assert.equal(formatActiveDateFilter('', '2026-03-26'), '≤ 2026-03-26');

    assert.deepEqual(resolveAnalyticsDatePresetRange('all', fixedNow), { from: '', to: '' });
    assert.deepEqual(resolveAnalyticsDatePresetRange('7d', fixedNow), { from: '2026-12-13', to: '2026-12-19' });
    assert.deepEqual(resolveAnalyticsDatePresetRange('30d', fixedNow), { from: '2026-11-20', to: '2026-12-19' });
    assert.deepEqual(resolveAnalyticsDatePresetRange('90d', fixedNow), { from: '2026-09-21', to: '2026-12-19' });

    assert.equal(detectActiveAnalyticsDatePreset('', '', fixedNow), 'all');
    assert.equal(detectActiveAnalyticsDatePreset('2026-12-13', '2026-12-19', fixedNow), '7d');
    assert.equal(detectActiveAnalyticsDatePreset('2026-11-20', '2026-12-19', fixedNow), '30d');
    assert.equal(detectActiveAnalyticsDatePreset('2026-09-21', '2026-12-19', fixedNow), '90d');
    assert.equal(detectActiveAnalyticsDatePreset('2026-03-26', '2026-03-26', fixedNow), null);
  });

  it('round-trips Overview and Analytics states cleanly via URL-hash serialization', async () => {
    const { serializeRouteHash, parseRouteHash } = await import(webUrl('app.js'));

    // Overview non-default state round-trip
    const ovState = {
      view: 'overview',
      overviewQuery: {
        timeframe: '30d',
        customFrom: '',
        customTo: '',
        metric: 'genSpeed',
        smoothing: 'raw',
        scale: 'linear',
        axisMode: 'calendar',
      },
    };
    const ovHash = serializeRouteHash(ovState);
    assert.equal(ovHash, '#overview?timeframe=30d&metric=genSpeed&smoothing=raw&scale=linear&axis=calendar');
    const ovParsed = parseRouteHash(ovHash);
    assert.equal(ovParsed.view, 'overview');
    assert.deepEqual(ovParsed.overviewQuery, ovState.overviewQuery);
    assert.equal(serializeRouteHash(ovParsed), ovHash);

    const ovActiveHash = serializeRouteHash({ view: 'overview', overviewQuery: { axisMode: 'active' } });
    assert.equal(ovActiveHash, '#overview?axis=active');
    assert.equal(parseRouteHash(ovActiveHash).overviewQuery.axisMode, 'active');

    // Overview custom date range round-trip
    const ovCustomHash = serializeRouteHash({
      view: 'overview',
      overviewQuery: { timeframe: 'custom', customFrom: '2026-03-01', customTo: '2026-03-26' },
    });
    assert.equal(ovCustomHash, '#overview?timeframe=custom&from=2026-03-01&to=2026-03-26');
    const ovCustomParsed = parseRouteHash(ovCustomHash);
    assert.equal(ovCustomParsed.overviewQuery.customFrom, '2026-03-01');
    assert.equal(ovCustomParsed.overviewQuery.customTo, '2026-03-26');

    // Analytics full filter state round-trip
    const anState = {
      view: 'analytics',
      analyticsQuery: {
        from: '2026-03-26',
        to: '2026-03-26',
        harnesses: ['antigravity', 'codex'],
        model: 'gpt-5.4',
        project: 'codex-usage-monitor',
        search: 'font fix',
        mergeSubagents: false,
        tab: 'models',
        sort: 'usd',
        dir: 'asc',
        page: 2,
        pageSize: 25,
      },
    };
    const anHash = serializeRouteHash(anState);
    assert.ok(anHash.startsWith('#analytics?'));
    assert.ok(anHash.includes('harnesses=antigravity%2Ccodex'));
    assert.ok(anHash.includes('from=2026-03-26') && anHash.includes('to=2026-03-26'));
    assert.ok(anHash.includes('mergeSubagents=0') && anHash.includes('tab=models') && anHash.includes('page=2'));
    const anParsed = parseRouteHash(anHash);
    assert.equal(anParsed.view, 'analytics');
    assert.deepEqual(anParsed.analyticsQuery, anState.analyticsQuery);
    assert.equal(serializeRouteHash(anParsed), anHash);

    // Dates tab defaults sort to "day" and omits redundant params
    const datesHash = serializeRouteHash({ view: 'analytics', analyticsQuery: { tab: 'dates', sort: 'day' } });
    assert.equal(datesHash, '#analytics?tab=dates');
    const datesParsed = parseRouteHash(datesHash);
    assert.equal(datesParsed.analyticsQuery.tab, 'dates');
    assert.equal(datesParsed.analyticsQuery.sort, 'day');

    // Default clean views and invalid values sanitize safely
    assert.equal(serializeRouteHash({ view: 'overview' }), '#overview');
    assert.equal(serializeRouteHash({ view: 'analytics' }), '#analytics');
    assert.equal(serializeRouteHash({ view: 'harnesses' }), '#harnesses');
    const sanitized = parseRouteHash('#unknown?harnesses=invalid,claude&tab=bogus&page=-5');
    assert.equal(sanitized.view, 'overview');
    const sanitizedAn = parseRouteHash('#analytics?harnesses=invalid,claude&tab=bogus&page=-5');
    assert.deepEqual(sanitizedAn.analyticsQuery.harnesses, ['claude']);
    assert.equal(sanitizedAn.analyticsQuery.tab, 'sessions');
    assert.equal(sanitizedAn.analyticsQuery.page, 1);
  });

  it('formats localized Overview dates, peak subtitles, timestamps, quotas, and Analytics breakdown labels cleanly', async () => {
    const chart = await import(webUrl('charts/token-rate-chart.js'));
    const overview = await import(webUrl('views/overview-view.js'));
    const bd = await import(webUrl('charts/breakdown-charts.js'));
    const { createTranslator } = await import(webUrl('messages.js'));

    const tZh = createTranslator('zh-CN');
    const tTw = createTranslator('zh-TW');
    const tEn = createTranslator('en');

    assert.equal(chart.formatLocalizedDateRange('2026-02-28', '2026-12-19', 'zh-CN'), '2月28日 – 12月19日');
    assert.equal(chart.formatLocalizedDateRange('2026-02-28', '2026-12-19', 'en'), 'Feb 28 – Dec 19');
    assert.equal(chart.formatLocalizedPeakSubtitle({ day: '2026-05-07', label: 'May 7, 3-day avg' }, 'weighted3d', 'zh-CN', tZh), '5月7日 · 3日加权');
    assert.equal(chart.formatLocalizedPeakSubtitle({ day: '2026-05-07', label: 'May 7, 3-day avg' }, 'weighted3d', 'en', tEn), 'May 7 · 3-day avg');
    assert.equal(chart.formatLocalizedPeakSubtitle({ day: '2026-05-07' }, 'raw', 'zh-TW', tTw), '5月7日 · 原始值');
    assert.equal(chart.formatLocalizedThroughLabel('Dec 19 17:53', null, 'zh-CN'), '12月19日 17:53');
    assert.equal(chart.formatLocalizedThroughLabel('Dec 19 17:53', null, 'en'), 'Dec 19 17:53');
    assert.equal(chart.formatPartialReason('today', tZh), '今日数据统计中');
    assert.equal(chart.formatPartialReason('source-error:codex', tZh), '读取异常（codex）');

    assert.equal(overview.formatPlatformQuotaMeta({ fiveHour: null, sevenDay: 83 }, tZh), '7日额度 83%');
    assert.equal(overview.formatPlatformQuotaMeta({ fiveHour: 0, sevenDay: 22 }, tZh), '5小时 0% · 7日 22%');
    assert.equal(overview.formatPlatformQuotaMeta({ fiveHour: 15, sevenDay: null }, tEn), '5h quota 15%');
    assert.equal(overview.formatPlatformQuotaMeta({ fiveHour: null, sevenDay: null }, tZh), '');

    const shareZh = bd.buildHarnessShareSvg([{ harness: 'codex', tokens: 1000 }], { t: tZh, locale: 'zh-CN' });
    assert.ok(shareZh.svg.includes('>总计<'), 'zh-CN donut center label must be localized');
    const shareTw = bd.buildHarnessShareSvg([{ harness: 'codex', tokens: 1000 }], { t: tTw, locale: 'zh-TW' });
    assert.ok(shareTw.svg.includes('>總計<'), 'zh-TW donut center label must be localized');
    const shareEn = bd.buildHarnessShareSvg([{ harness: 'codex', tokens: 1000 }], { t: tEn, locale: 'en' });
    assert.ok(shareEn.svg.includes('>Tokens<'), 'en donut center label must be "Tokens"');

    const calRows = [
      { day: '2026-11-30', tokens: 1000000 },
      { day: '2026-12-07', tokens: 2000000 },
      { day: '2026-12-19', tokens: 9000000 },
    ];
    const calZh = bd.buildCalendarHeatmapSvg(calRows, { locale: 'zh-CN' });
    assert.ok(calZh.svg.includes('>周一<') && calZh.svg.includes('>周三<') && calZh.svg.includes('>周五<'));
    assert.ok(calZh.svg.includes('12月') || calZh.svg.includes('11月'));
    const calTw = bd.buildCalendarHeatmapSvg(calRows, { locale: 'zh-TW' });
    assert.ok(calTw.svg.includes('>週一<') && calTw.svg.includes('>週三<') && calTw.svg.includes('>週五<'));
    const calEn = bd.buildCalendarHeatmapSvg(calRows, { locale: 'en' });
    assert.ok(calEn.svg.includes('>Mon<') && calEn.svg.includes('>Wed<') && calEn.svg.includes('>Fri<'));

    // Ensure Analytics view has zero hardcoded English KPI sub-labels left
    const analyticsSrc = fs.readFileSync(path.join(WEB_DIR, 'views/analytics-view.js'), 'utf8');
    assert.ok(!analyticsSrc.includes("'API equiv'"), 'analytics-view.js must localize API equiv');
    assert.ok(!analyticsSrc.includes('>output / gen<'), 'analytics-view.js must localize output / gen');
    assert.ok(!analyticsSrc.includes('>first token<'), 'analytics-view.js must localize first token');
    assert.ok(!analyticsSrc.includes(' reqs<'), 'analytics-view.js must localize reqs');
    assert.ok(!analyticsSrc.includes(' cached<'), 'analytics-view.js must localize cached');
  });
});
