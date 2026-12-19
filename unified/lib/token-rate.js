'use strict';

const {
  PLATFORMS,
  HARNESS_TO_PLATFORM,
  HARNESS_META,
  COLORS,
  isIsoDay,
  isMetric,
  isSmoothing,
  isScale,
  toLocalDay,
} = require('./schema');

const SECONDS_PER_DAY = 86400;
const MIN_TODAY_SECONDS = 60;
const DAY_MS = 86400000;
const SHORT_MONTHS = Object.freeze([
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]);

const KERNELS = Object.freeze({
  raw: Object.freeze([{ offset: 0, weight: 1 }]),
  weighted3d: Object.freeze([
    { offset: -1, weight: 1 },
    { offset: 0, weight: 2 },
    { offset: 1, weight: 1 },
  ]),
  weighted7d: Object.freeze([
    { offset: -3, weight: 1 },
    { offset: -2, weight: 2 },
    { offset: -1, weight: 3 },
    { offset: 0, weight: 4 },
    { offset: 1, weight: 3 },
    { offset: 2, weight: 2 },
    { offset: 3, weight: 1 },
  ]),
});

const SQRT_MULTIPLIERS = Object.freeze([0, 0.1, 0.3, 0.6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20]);
const LINEAR_MULTIPLIERS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20]);

function dayToUtcMs(day) {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcMsToDay(ms) {
  const date = new Date(ms);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function enumerateDays(from, to) {
  if (!isIsoDay(from) || !isIsoDay(to)) return [];
  const start = dayToUtcMs(from);
  const end = dayToUtcMs(to);
  if (start > end) return [];
  const days = [];
  for (let ms = start; ms <= end; ms += DAY_MS) {
    days.push(utcMsToDay(ms));
  }
  return days;
}

function shiftIsoDay(day, deltaDays) {
  return utcMsToDay(dayToUtcMs(day) + deltaDays * DAY_MS);
}

function elapsedSecondsSinceLocalMidnight(now) {
  const date = now instanceof Date ? now : new Date(now);
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  return (date.getTime() - midnight.getTime()) / 1000;
}

function observedSecondsForDay(day, today, now) {
  if (day !== today) return SECONDS_PER_DAY;
  const elapsed = elapsedSecondsSinceLocalMidnight(now);
  return Math.min(SECONDS_PER_DAY, Math.max(MIN_TODAY_SECONDS, elapsed));
}

function formatShortDay(day) {
  if (!isIsoDay(day)) return '';
  const [, m, d] = day.split('-').map(Number);
  return `${SHORT_MONTHS[m - 1]} ${d}`;
}

function formatThroughLabel(now) {
  const date = now instanceof Date ? now : new Date(now);
  const mon = SHORT_MONTHS[date.getMonth()];
  const day = date.getDate();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${mon} ${day} ${hh}:${mm}`;
}

function formatPeakLabel(day, smoothing) {
  const shortDay = formatShortDay(day);
  if (!shortDay) return '';
  if (smoothing === 'raw') return `${shortDay}, daily`;
  if (smoothing === 'weighted7d') return `${shortDay}, 7-day avg`;
  return `${shortDay}, 3-day avg`;
}

function scalePosition(value, yMax, scale, plotHeight) {
  if (!(yMax > 0)) return 0;
  const clamped = Math.max(0, value);
  if (scale === 'linear') return (clamped / yMax) * plotHeight;
  return (Math.sqrt(clamped) / Math.sqrt(yMax)) * plotHeight;
}

function cleanFloat(value) {
  return Number(value.toPrecision(10));
}

function computeYAxis(peak, { scale = 'sqrt', plotHeight = 280, minGapPx = 16, metric = 'dailyRate' } = {}) {
  const resolvedScale = isScale(scale) ? scale : 'sqrt';
  if (!(peak > 0) || !Number.isFinite(peak)) {
    const fallbackMax = metric === 'dailyUsd' ? 1 : 1000;
    return { max: fallbackMax, ticks: [0, fallbackMax] };
  }

  const exponent = Math.floor(Math.log10(peak));
  const unit = peak >= 10
    ? 10 * (10 ** Math.max(0, exponent - 1))
    : 10 ** exponent;
  const multipliers = resolvedScale === 'linear' ? LINEAR_MULTIPLIERS : SQRT_MULTIPLIERS;

  const rawTicks = [];
  let yMax = null;
  for (const mult of multipliers) {
    const candidate = cleanFloat(mult * unit);
    rawTicks.push(candidate);
    if (candidate >= peak) {
      yMax = candidate;
      break;
    }
  }
  if (yMax == null) {
    yMax = cleanFloat(multipliers[multipliers.length - 1] * unit);
  }

  // Prune any intermediate tick closer than minGapPx vertically to its kept neighbor,
  // while always preserving 0 and yMax.
  const height = Number.isFinite(plotHeight) && plotHeight > 0 ? plotHeight : 280;
  const minGap = Number.isFinite(minGapPx) && minGapPx > 0 ? minGapPx : 16;
  const ticks = [rawTicks[0]];
  let lastY = scalePosition(rawTicks[0], yMax, resolvedScale, height);
  const topY = scalePosition(yMax, yMax, resolvedScale, height);

  for (let i = 1; i < rawTicks.length - 1; i++) {
    const value = rawTicks[i];
    const y = scalePosition(value, yMax, resolvedScale, height);
    if (y - lastY >= minGap && topY - y >= minGap) {
      ticks.push(value);
      lastY = y;
    }
  }
  if (rawTicks.length > 1) {
    const lastValue = rawTicks[rawTicks.length - 1];
    if (ticks[ticks.length - 1] !== lastValue) ticks.push(lastValue);
  }

  return { max: yMax, ticks };
}

function emptyDayBucket() {
  return {
    tokens: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    usd: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    generated: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    generationMs: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    input: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    cached: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    requests: { gpt: 0, claude: 0, gemini: 0, total: 0 },
    hasPartialRecord: false,
  };
}

function computeDailySeries(records = [], options = {}) {
  const metric = options.metric == null ? 'dailyRate' : options.metric;
  const smoothing = options.smoothing == null ? 'weighted3d' : options.smoothing;
  const scale = options.scale == null ? 'sqrt' : options.scale;
  if (!isMetric(metric)) throw new RangeError(`Invalid metric: ${metric}`);
  if (!isSmoothing(smoothing)) throw new RangeError(`Invalid smoothing: ${smoothing}`);
  if (!isScale(scale)) throw new RangeError(`Invalid scale: ${scale}`);

  const now = options.now != null ? (options.now instanceof Date ? options.now : new Date(options.now)) : new Date();
  const today = toLocalDay(now);
  const timeZone = options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const harnessFilter = options.harnesses && options.harnesses.length
    ? new Set(options.harnesses)
    : null;

  const sourceErrorHarnesses = new Set();
  if (options.sourceErrors instanceof Set || Array.isArray(options.sourceErrors)) {
    for (const item of options.sourceErrors) {
      if (typeof item === 'string' && item) sourceErrorHarnesses.add(item);
    }
  } else if (options.sourceErrors && typeof options.sourceErrors === 'object') {
    for (const [k, v] of Object.entries(options.sourceErrors)) {
      if (v) sourceErrorHarnesses.add(k);
    }
  }

  // First pass: filter by harness and collect per-day aggregates across all valid days
  // (needed both to infer default range and to determine each platform's [firstActiveDay, lastActiveDay]).
  const allDayBuckets = new Map();
  const platformBounds = {
    gpt: { first: null, last: null },
    claude: { first: null, last: null },
    gemini: { first: null, last: null },
  };
  let earliestDay = null;
  let latestDay = null;

  const filteredRecords = [];
  for (const rec of records || []) {
    if (!rec || typeof rec !== 'object') continue;
    const harness = rec.harness;
    const platform = rec.platform || HARNESS_TO_PLATFORM[harness];
    if (!platform || !PLATFORMS.includes(platform)) continue;
    if (harnessFilter && !harnessFilter.has(harness)) continue;
    filteredRecords.push(rec);

    if (!isIsoDay(rec.day)) continue;
    const day = rec.day;
    if (!earliestDay || day < earliestDay) earliestDay = day;
    if (!latestDay || day > latestDay) latestDay = day;

    let bucket = allDayBuckets.get(day);
    if (!bucket) {
      bucket = emptyDayBucket();
      allDayBuckets.set(day, bucket);
    }
    const tokens = Number.isFinite(rec.totalTokens) && rec.totalTokens > 0 ? rec.totalTokens : 0;
    const usd = Number.isFinite(rec.usd) && rec.usd > 0 ? rec.usd : 0;
    const generated = Number.isFinite(rec.generatedTokens) && rec.generatedTokens > 0 ? rec.generatedTokens : 0;
    const genMs = Number.isFinite(rec.generationMs) && rec.generationMs > 0 ? rec.generationMs : 0;
    const input = Number.isFinite(rec.inputTokens) && rec.inputTokens > 0 ? rec.inputTokens : 0;
    const cached = Number.isFinite(rec.cachedInputTokens) && rec.cachedInputTokens > 0 ? rec.cachedInputTokens : 0;
    const requests = Number.isFinite(rec.requests) && rec.requests > 0 ? rec.requests : 0;

    bucket.tokens[platform] += tokens;
    bucket.tokens.total += tokens;
    bucket.usd[platform] += usd;
    bucket.usd.total += usd;
    bucket.generated[platform] += generated;
    bucket.generated.total += generated;
    bucket.generationMs[platform] += genMs;
    bucket.generationMs.total += genMs;
    bucket.input[platform] += input;
    bucket.input.total += input;
    bucket.cached[platform] += cached;
    bucket.cached.total += cached;
    bucket.requests[platform] += requests;
    bucket.requests.total += requests;
    if (rec.partial) bucket.hasPartialRecord = true;

    if (tokens > 0) {
      const b = platformBounds[platform];
      if (!b.first || day < b.first) b.first = day;
      if (!b.last || day > b.last) b.last = day;
    }
  }

  let from = options.from && isIsoDay(options.from) ? options.from : null;
  let to = options.to && isIsoDay(options.to) ? options.to : null;
  if (!from && !to) {
    from = earliestDay;
    to = latestDay;
  } else if (from && !to) {
    to = latestDay && latestDay >= from ? latestDay : (today >= from ? today : from);
  } else if (!from && to) {
    from = earliestDay && earliestDay <= to ? earliestDay : to;
  }

  const daysList = from && to ? enumerateDays(from, to) : [];

  // Platform active spans within [from, to] for masking, and full-dataset spans for source-error partial checks.
  const rangePlatformBounds = {
    gpt: { first: null, last: null },
    claude: { first: null, last: null },
    gemini: { first: null, last: null },
  };
  const platformSessions = {
    gpt: new Set(),
    claude: new Set(),
    gemini: new Set(),
  };
  const platformStats = {};
  for (const p of PLATFORMS) {
    const harness = p === 'gpt' ? 'codex' : p === 'claude' ? 'claude' : 'antigravity';
    const meta = HARNESS_META[harness];
    platformStats[p] = {
      label: meta.platformLabel,
      harness,
      color: COLORS[p],
      tokens: 0,
      usd: 0,
      requests: 0,
      sessions: 0,
      cacheHit: null,
      genSpeed: null,
      _input: 0,
      _cached: 0,
      _generated: 0,
      _generationMs: 0,
    };
  }

  if (from && to) {
    for (const rec of filteredRecords) {
      if (!isIsoDay(rec.day) || rec.day < from || rec.day > to) continue;
      const p = rec.platform || HARNESS_TO_PLATFORM[rec.harness];
      if (!p) continue;
      const st = platformStats[p];
      const tokens = Number.isFinite(rec.totalTokens) && rec.totalTokens > 0 ? rec.totalTokens : 0;
      const usd = Number.isFinite(rec.usd) && rec.usd > 0 ? rec.usd : 0;
      const reqs = Number.isFinite(rec.requests) && rec.requests > 0 ? rec.requests : 0;
      st.tokens += tokens;
      st.usd += usd;
      st.requests += reqs;
      st._input += Number.isFinite(rec.inputTokens) && rec.inputTokens > 0 ? rec.inputTokens : 0;
      st._cached += Number.isFinite(rec.cachedInputTokens) && rec.cachedInputTokens > 0 ? rec.cachedInputTokens : 0;
      st._generated += Number.isFinite(rec.generatedTokens) && rec.generatedTokens > 0 ? rec.generatedTokens : 0;
      st._generationMs += Number.isFinite(rec.generationMs) && rec.generationMs > 0 ? rec.generationMs : 0;
      if (rec.sessionId) platformSessions[p].add(rec.sessionId);
    }
  }

  // Build base daily points before smoothing.
  const rawPoints = daysList.map(day => {
    const bucket = allDayBuckets.get(day) || emptyDayBucket();
    const observedSeconds = observedSecondsForDay(day, today, now);
    const missing = bucket.tokens.total === 0;
    const partialReasons = [];

    if (!missing) {
      if (day === today && observedSeconds < SECONDS_PER_DAY) {
        partialReasons.push('today');
      }
      if (bucket.hasPartialRecord) {
        partialReasons.push('incomplete-record');
      }
      for (const errHarness of sourceErrorHarnesses) {
        if (harnessFilter && !harnessFilter.has(errHarness)) continue;
        const p = HARNESS_TO_PLATFORM[errHarness];
        const b = p ? platformBounds[p] : null;
        if (b?.first && b?.last && b.first < day && day < b.last) {
          partialReasons.push(`source-error:${errHarness}`);
        }
      }
      for (const p of PLATFORMS) {
        if (bucket.tokens[p] > 0) {
          const rb = rangePlatformBounds[p];
          if (!rb.first || day < rb.first) rb.first = day;
          if (!rb.last || day > rb.last) rb.last = day;
        }
      }
    }

    const genSpeed = {
      gpt: bucket.generationMs.gpt > 0 ? (bucket.generated.gpt * 1000) / bucket.generationMs.gpt : null,
      claude: bucket.generationMs.claude > 0 ? (bucket.generated.claude * 1000) / bucket.generationMs.claude : null,
      gemini: bucket.generationMs.gemini > 0 ? (bucket.generated.gemini * 1000) / bucket.generationMs.gemini : null,
      total: bucket.generationMs.total > 0 ? (bucket.generated.total * 1000) / bucket.generationMs.total : null,
    };

    const raw = metric === 'dailyRate'
      ? {
          gpt: bucket.tokens.gpt / observedSeconds,
          claude: bucket.tokens.claude / observedSeconds,
          gemini: bucket.tokens.gemini / observedSeconds,
          total: bucket.tokens.total / observedSeconds,
        }
      : metric === 'genSpeed'
        ? { ...genSpeed }
        : metric === 'dailyTokens'
          ? { ...bucket.tokens }
          : { ...bucket.usd };

    return {
      day,
      missing,
      partial: !missing && partialReasons.length > 0,
      partialReasons,
      observedSeconds,
      raw,
      smoothed: { gpt: null, claude: null, gemini: null, total: null },
      tokens: { ...bucket.tokens },
      genSpeed,
      usd: { ...bucket.usd },
      _generated: bucket.generated,
      _generationMs: bucket.generationMs,
    };
  });

  // Apply smoothing kernel.
  const kernel = KERNELS[smoothing];
  const n = rawPoints.length;
  const hasAnyActive = rawPoints.some(pt => !pt.missing);

  if (metric === 'genSpeed') {
    for (let i = 0; i < n; i++) {
      const pt = rawPoints[i];
      if (pt.missing) continue;
      const seriesKeys = [...PLATFORMS, 'total'];
      for (const s of seriesKeys) {
        if (s !== 'total') {
          const rb = rangePlatformBounds[s];
          if (!rb.first || !rb.last || pt.day < rb.first || pt.day > rb.last) {
            pt.smoothed[s] = null;
            continue;
          }
        }
        let genTokens = 0;
        let genMs = 0;
        for (const { offset, weight } of kernel) {
          const j = i + offset;
          if (j < 0 || j >= n) continue;
          const neighbor = rawPoints[j];
          if (neighbor.missing) continue;
          genTokens += weight * neighbor._generated[s];
          genMs += weight * neighbor._generationMs[s];
        }
        pt.smoothed[s] = genMs > 0 ? (genTokens * 1000) / genMs : null;
      }
    }
  } else if (hasAnyActive) {
    // Continuous zero-anchored smoothing across every calendar day in [from, to] (V = true).
    // Preserves exact additivity (gpt + claude + gemini === total) on every day and anchors
    // every active burst smoothly to 0 so isolated peaks never detach from the curve.
    const continuous = new Array(n);

    for (let i = 0; i < n; i++) {
      if (metric === 'dailyRate') {
        let denom = 0;
        const num = { gpt: 0, claude: 0, gemini: 0, total: 0 };
        for (const { offset, weight } of kernel) {
          const j = i + offset;
          if (j < 0 || j >= n) continue;
          const neighbor = rawPoints[j];
          denom += weight * neighbor.observedSeconds;
          num.gpt += weight * neighbor.tokens.gpt;
          num.claude += weight * neighbor.tokens.claude;
          num.gemini += weight * neighbor.tokens.gemini;
          num.total += weight * neighbor.tokens.total;
        }
        continuous[i] = denom > 0
          ? {
              gpt: num.gpt / denom,
              claude: num.claude / denom,
              gemini: num.gemini / denom,
              total: num.total / denom,
            }
          : { gpt: 0, claude: 0, gemini: 0, total: 0 };
      } else {
        // dailyTokens or dailyUsd
        const field = metric === 'dailyTokens' ? 'tokens' : 'usd';
        let weightSum = 0;
        const num = { gpt: 0, claude: 0, gemini: 0, total: 0 };
        for (const { offset, weight } of kernel) {
          const j = i + offset;
          if (j < 0 || j >= n) continue;
          const neighbor = rawPoints[j];
          weightSum += weight;
          num.gpt += weight * neighbor[field].gpt;
          num.claude += weight * neighbor[field].claude;
          num.gemini += weight * neighbor[field].gemini;
          num.total += weight * neighbor[field].total;
        }
        continuous[i] = weightSum > 0
          ? {
              gpt: num.gpt / weightSum,
              claude: num.claude / weightSum,
              gemini: num.gemini / weightSum,
              total: num.total / weightSum,
            }
          : { gpt: 0, claude: 0, gemini: 0, total: 0 };
      }
    }

    const activeSeries = new Set(['total']);
    for (const p of PLATFORMS) {
      if (rangePlatformBounds[p].first) activeSeries.add(p);
    }

    // Keep all positive smoothed days plus 1 zero-anchor day immediately adjacent to any
    // non-zero burst; mask long flat-zero stretches and completely inactive platforms to null.
    const seriesKeys = [...PLATFORMS, 'total'];
    for (const s of seriesKeys) {
      if (!activeSeries.has(s)) {
        for (let i = 0; i < n; i++) rawPoints[i].smoothed[s] = null;
        continue;
      }
      for (let i = 0; i < n; i++) {
        const v = continuous[i][s];
        if (v > 0) {
          rawPoints[i].smoothed[s] = v;
        } else {
          const leftPos = i > 0 && continuous[i - 1][s] > 0;
          const rightPos = i + 1 < n && continuous[i + 1][s] > 0;
          rawPoints[i].smoothed[s] = (leftPos || rightPos) ? 0 : null;
        }
      }
    }
  }

  // Strip private fields & compute KPIs + chart peak.
  let activeDays = 0;
  let partialDays = 0;
  let missingDays = 0;
  let totalTokens = 0;
  let totalUsd = 0;
  let totalActiveObservedSeconds = 0;
  let peakPoint = null;
  let chartPeak = 0;

  const points = rawPoints.map(pt => {
    if (pt.missing) {
      missingDays++;
    } else {
      activeDays++;
      totalActiveObservedSeconds += pt.observedSeconds;
      if (pt.partial) partialDays++;
    }
    totalTokens += pt.tokens.total;
    totalUsd += pt.usd.total;

    for (const s of [...PLATFORMS, 'total']) {
      const val = pt.smoothed[s];
      if (Number.isFinite(val) && val > chartPeak) chartPeak = val;
    }
    if (!pt.missing && Number.isFinite(pt.smoothed.total)
        && (!peakPoint || pt.smoothed.total > peakPoint.smoothed.total)) {
      peakPoint = pt;
    }

    return {
      day: pt.day,
      missing: pt.missing,
      partial: pt.partial,
      partialReasons: pt.partialReasons,
      observedSeconds: pt.observedSeconds,
      raw: pt.raw,
      smoothed: pt.smoothed,
      tokens: pt.tokens,
      genSpeed: pt.genSpeed,
      usd: pt.usd,
    };
  });

  // Finalize platform KPIs & overall cache hit / gen speed.
  let sumInput = 0;
  let sumCached = 0;
  let sumGenerated = 0;
  let sumGenMs = 0;
  const platforms = {};
  for (const p of PLATFORMS) {
    const st = platformStats[p];
    sumInput += st._input;
    sumCached += st._cached;
    sumGenerated += st._generated;
    sumGenMs += st._generationMs;
    platforms[p] = {
      label: st.label,
      harness: st.harness,
      color: st.color,
      tokens: st.tokens,
      usd: st.usd,
      requests: st.requests,
      sessions: platformSessions[p].size,
      cacheHit: st._input > 0 ? st._cached / st._input : null,
      genSpeed: st._generationMs > 0 ? (st._generated * 1000) / st._generationMs : null,
    };
  }

  let peak = null;
  if (peakPoint && Number.isFinite(peakPoint.smoothed.total)) {
    let dominantPlatform = 'gpt';
    const hasAnySmoothed = PLATFORMS.some(p => Number.isFinite(peakPoint.smoothed[p]));
    let bestVal = -Infinity;
    for (const p of PLATFORMS) {
      const candidate = hasAnySmoothed
        ? (Number.isFinite(peakPoint.smoothed[p]) ? peakPoint.smoothed[p] : -Infinity)
        : (Number.isFinite(peakPoint.raw[p]) ? peakPoint.raw[p] : -Infinity);
      if (candidate > bestVal) {
        bestVal = candidate;
        dominantPlatform = p;
      }
    }
    peak = {
      day: peakPoint.day,
      value: peakPoint.smoothed.total,
      dominantPlatform,
      label: formatPeakLabel(peakPoint.day, smoothing),
    };
  }

  const yAxis = computeYAxis(chartPeak, {
    scale,
    plotHeight: options.plotHeight ?? 280,
    minGapPx: options.minGapPx ?? 16,
    metric,
  });

  const wrappedYear = to ? Number(to.slice(0, 4)) : now.getFullYear();

  return {
    timeZone,
    generatedAt: now.toISOString(),
    throughLabel: formatThroughLabel(now),
    wrappedYear,
    metric,
    smoothing,
    scale,
    range: {
      from: from || null,
      to: to || null,
      days: points.length,
      activeDays,
      partialDays,
      missingDays,
    },
    kpis: {
      peak,
      totalTokens,
      totalUsd,
      avgDailyRate: totalActiveObservedSeconds > 0 ? totalTokens / totalActiveObservedSeconds : 0,
      avgGenSpeed: sumGenMs > 0 ? (sumGenerated * 1000) / sumGenMs : null,
      overallCacheHit: sumInput > 0 ? sumCached / sumInput : null,
    },
    platforms,
    yAxis,
    points,
  };
}

module.exports = {
  SECONDS_PER_DAY,
  MIN_TODAY_SECONDS,
  KERNELS,
  enumerateDays,
  shiftIsoDay,
  elapsedSecondsSinceLocalMidnight,
  observedSecondsForDay,
  formatShortDay,
  formatThroughLabel,
  formatPeakLabel,
  computeYAxis,
  computeDailySeries,
};
