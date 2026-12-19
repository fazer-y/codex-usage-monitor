// Interactive Token Rate SVG Chart + 2x HiDPI PNG / SVG Wrapped Card Exporter
// Pure SVG builders are DOM-free so they can be verified directly in Node.js tests.

import {
  escapeHtml,
  formatAxisTick,
  formatCompactTokens,
  formatEnShortDay,
  formatInteger,
  formatMetricValue,
  formatRate,
  formatShortDay,
  formatUsd,
  parseIsoDay,
} from '../format.js';

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_INDEX_EN = Object.freeze(
  Object.fromEntries(MONTHS_EN.map((m, idx) => [m.toLowerCase(), idx + 1]))
);

export function peakKickerKey(metric) {
  if (metric === 'genSpeed') return 'overview.kpi.peakGenSpeed';
  if (metric === 'dailyTokens') return 'overview.kpi.peakDailyTokens';
  if (metric === 'dailyUsd') return 'overview.kpi.peakDailyUsd';
  return 'overview.kpi.peakRate';
}

export function formatLocalizedMonthDay(dayStr, locale = 'en') {
  const parts = parseIsoDay(dayStr);
  if (!parts) return dayStr || '—';
  if (locale === 'zh-CN' || locale === 'zh-TW') {
    return `${parts.month}月${parts.day}日`;
  }
  return `${MONTHS_EN[parts.month - 1]} ${parts.day}`;
}

export function formatLocalizedDateRange(from, to, locale = 'en') {
  if (!from && !to) return '—';
  if (from && !to) return formatLocalizedMonthDay(from, locale);
  if (!from && to) return formatLocalizedMonthDay(to, locale);
  if (from === to) return formatLocalizedMonthDay(from, locale);
  const f = parseIsoDay(from);
  const u = parseIsoDay(to);
  if (f && u && f.year !== u.year) {
    if (locale === 'zh-CN' || locale === 'zh-TW') {
      return `${f.year}年${f.month}月${f.day}日 – ${u.year}年${u.month}月${u.day}日`;
    }
    return `${MONTHS_EN[f.month - 1]} ${f.day}, ${f.year} – ${MONTHS_EN[u.month - 1]} ${u.day}, ${u.year}`;
  }
  return `${formatLocalizedMonthDay(from, locale)} – ${formatLocalizedMonthDay(to, locale)}`;
}

export function formatLocalizedPeakSubtitle(peak, smoothing, locale = 'en', t = (k) => k) {
  if (!peak) return t('overview.kpi.noPeak');
  if (peak.day && parseIsoDay(peak.day)) {
    const smoothKey = smoothing === 'raw'
      ? 'smoothing.raw'
      : (smoothing === 'weighted7d' ? 'smoothing.weighted7d' : 'smoothing.weighted3d');
    return t('overview.kpi.peakSubtitle', {
      day: formatLocalizedMonthDay(peak.day, locale),
      smoothing: t(smoothKey),
    });
  }
  return peak.label || t('overview.kpi.noPeak');
}

export function formatLocalizedThroughLabel(throughLabel, generatedAt, locale = 'en') {
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';
  if (typeof throughLabel === 'string' && throughLabel.trim()) {
    const trimmed = throughLabel.trim();
    const m = /^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}:\d{2})$/.exec(trimmed);
    if (m) {
      const monthNum = MONTH_INDEX_EN[m[1].toLowerCase()];
      if (monthNum) {
        const dayNum = Number(m[2]);
        return isZh
          ? `${monthNum}月${dayNum}日 ${m[3]}`
          : `${MONTHS_EN[monthNum - 1]} ${dayNum} ${m[3]}`;
      }
    }
    return trimmed;
  }
  if (generatedAt) {
    const d = new Date(generatedAt);
    if (!Number.isNaN(d.getTime())) {
      const monthNum = d.getMonth() + 1;
      const dayNum = d.getDate();
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      return isZh
        ? `${monthNum}月${dayNum}日 ${hh}:${mm}`
        : `${MONTHS_EN[monthNum - 1]} ${dayNum} ${hh}:${mm}`;
    }
  }
  return '—';
}

export function formatPartialReason(reason, t = (k) => k) {
  if (reason === 'today') return t('overview.chart.reasonToday');
  if (reason === 'incomplete-record' || reason === 'incomplete-log') {
    return t('overview.chart.reasonIncomplete');
  }
  if (typeof reason === 'string' && reason.startsWith('source-error:')) {
    const source = reason.slice('source-error:'.length).trim();
    return t('overview.chart.reasonSourceError', { source: source || 'unknown' });
  }
  return String(reason || '');
}

export const PLATFORM_COLORS = {
  gpt: '#10a37f',
  claude: '#d97757',
  gemini: '#5b8def',
  total: '#f1f5f9',
};

const PLATFORM_KEYS = ['gpt', 'claude', 'gemini'];
const SERIES_ORDER = ['gpt', 'claude', 'gemini', 'total'];
const GAP_WEIGHT = 2.4;

// Offline crisp font stacks matching style.css (always include CJK sans before monospace to avoid Windows SimSun fallback)
const SVG_FONT_SANS = "'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif";
const SVG_FONT_DISPLAY = "'Segoe UI Variable Display', 'Segoe UI', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif";
const SVG_FONT_MONO = "'Cascadia Mono', 'Cascadia Code', 'JetBrainsMono NF', Consolas, 'Noto Sans SC', 'Microsoft YaHei UI', ui-monospace, monospace";

export function computeAdaptiveAxis(peakValue) {
  const peak = Number.isFinite(Number(peakValue)) && Number(peakValue) > 0 ? Number(peakValue) : 0;
  if (peak <= 0) {
    return { max: 1000, ticks: [0, 200, 500, 1000] };
  }
  const exp = Math.max(0, Math.floor(Math.log10(peak)) - 1);
  const stepUnit = Math.pow(10, exp + 1);
  const candidates = [0, 0.1, 0.3, 0.6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20];
  let yMax = candidates[candidates.length - 1] * stepUnit;
  const ticks = [];
  for (const mult of candidates) {
    const val = Number((mult * stepUnit).toPrecision(6));
    ticks.push(val);
    if (val >= peak) {
      yMax = val;
      break;
    }
  }
  return { max: yMax, ticks };
}

export function scaleY(value, yMax, scale, plotTop, plotHeight) {
  const clamped = Math.max(0, Number(value) || 0);
  const denom = Math.max(1e-9, Number(yMax) || 1);
  const ratio = scale === 'linear'
    ? Math.min(1, clamped / denom)
    : Math.min(1, Math.sqrt(clamped) / Math.sqrt(denom));
  return plotTop + plotHeight - ratio * plotHeight;
}

export function getPointSeriesValue(point, seriesKey, metric, smoothing) {
  if (!point) return null;
  // Always honor point.smoothed when present (including continuous zero-anchored values on
  // rest/shoulder days and backend null-masking of inactive platforms across all modes).
  if (point.smoothed && Object.prototype.hasOwnProperty.call(point.smoothed, seriesKey)) {
    const v = point.smoothed[seriesKey];
    return Number.isFinite(v) ? v : null;
  }
  if (point.missing) return null;
  if (metric === 'dailyTokens') return point.tokens?.[seriesKey] ?? null;
  if (metric === 'dailyUsd') return point.usd?.[seriesKey] ?? null;
  if (metric === 'genSpeed') return point.genSpeed?.[seriesKey] ?? null;
  return point.raw?.[seriesKey] ?? null;
}

/**
 * Resolves 'auto' axisMode to 'active' on sparse ranges (>= 45% empty days and >= 3 active days)
 * and 'calendar' on dense ranges; explicit 'active' or 'calendar' is honored directly.
 */
export function resolveEffectiveAxisMode(series, axisMode = 'auto') {
  if (axisMode === 'active' || axisMode === 'calendar') return axisMode;
  const points = Array.isArray(series?.points) ? series.points : [];
  const totalDays = Number.isFinite(series?.range?.days) ? series.range.days : points.length;
  const missingDays = Number.isFinite(series?.range?.missingDays)
    ? series.range.missingDays
    : points.filter((p) => p?.missing).length;
  const activeDays = Number.isFinite(series?.range?.activeDays)
    ? series.range.activeDays
    : Math.max(0, totalDays - missingDays);
  if (totalDays > 0 && activeDays >= 3 && (missingDays / totalDays) >= 0.45) {
    return 'active';
  }
  return 'calendar';
}

function pointHasSignal(point, metric, smoothing) {
  if (!point) return false;
  if (!point.missing) return true;
  for (const key of SERIES_ORDER) {
    const v = getPointSeriesValue(point, key, metric, smoothing);
    if (v !== null && Number.isFinite(v) && v > 0) return true;
  }
  return false;
}

/**
 * Compacts multi-day empty runs (> 3 consecutive zero-signal days) while preserving every
 * active/shoulder day plus 1 zero-anchor day on each side of every collapsed gap.
 */
export function compactActivePoints(points, metric = 'dailyRate', smoothing = 'weighted3d') {
  if (!Array.isArray(points) || points.length <= 4) {
    return { points: Array.isArray(points) ? points : [], gaps: [], gapAfterSet: new Set() };
  }

  const signals = points.map((pt) => pointHasSignal(pt, metric, smoothing));
  const firstSignal = signals.indexOf(true);
  if (firstSignal < 0) {
    return { points, gaps: [], gapAfterSet: new Set() };
  }
  const lastSignal = signals.lastIndexOf(true);

  const keepIndices = [];
  const gaps = [];

  // Leading empty run before the first active/shoulder day
  if (firstSignal > 0) {
    if (firstSignal <= 3) {
      for (let i = 0; i < firstSignal; i += 1) keepIndices.push(i);
    } else {
      keepIndices.push(firstSignal - 1);
    }
  }

  // Interior span between firstSignal and lastSignal
  let i = firstSignal;
  while (i <= lastSignal) {
    if (signals[i]) {
      keepIndices.push(i);
      i += 1;
      continue;
    }
    let runEnd = i;
    while (runEnd + 1 <= lastSignal && !signals[runEnd + 1]) {
      runEnd += 1;
    }
    const runLen = runEnd - i + 1;
    if (runLen <= 3) {
      for (let k = i; k <= runEnd; k += 1) keepIndices.push(k);
    } else {
      keepIndices.push(i);
      const afterIndex = keepIndices.length - 1;
      keepIndices.push(runEnd);
      const hiddenDays = Math.max(1, runEnd - i - 1);
      gaps.push({
        afterIndex,
        hiddenDays,
        leftDay: points[i].day,
        rightDay: points[runEnd].day,
      });
    }
    i = runEnd + 1;
  }

  // Trailing empty run after the last active/shoulder day
  const trailLen = points.length - 1 - lastSignal;
  if (trailLen > 0) {
    if (trailLen <= 3) {
      for (let k = lastSignal + 1; k < points.length; k += 1) keepIndices.push(k);
    } else {
      keepIndices.push(lastSignal + 1);
    }
  }

  const compacted = keepIndices.map((idx) => points[idx]);
  const gapAfterSet = new Set(gaps.map((g) => g.afterIndex));
  return { points: compacted, gaps, gapAfterSet };
}

function isTotalDistinctAt(point, metric, smoothing, hidden) {
  const totalVal = getPointSeriesValue(point, 'total', metric, smoothing);
  if (totalVal === null || !Number.isFinite(totalVal) || totalVal <= 0) return false;
  let maxVisiblePlat = 0;
  for (const p of PLATFORM_KEYS) {
    if (hidden.has(p)) continue;
    const pv = getPointSeriesValue(point, p, metric, smoothing);
    if (pv !== null && Number.isFinite(pv) && pv > maxVisiblePlat) {
      maxVisiblePlat = pv;
    }
  }
  return totalVal > maxVisiblePlat * 1.01;
}

export function computeChartGeometry(series, options = {}) {
  const width = options.width || 1020;
  const height = options.height || 272;
  const margin = {
    left: options.marginLeft ?? 72,
    right: options.marginRight ?? 18,
    top: options.marginTop ?? 14,
    bottom: options.marginBottom ?? 30,
  };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const plotBottom = margin.top + plotHeight;

  const rawPoints = Array.isArray(series?.points) ? series.points : [];
  const metric = options.metric || series?.metric || 'dailyRate';
  const smoothing = options.smoothing || series?.smoothing || 'weighted3d';
  const scale = options.scale || series?.scale || 'sqrt';
  const hidden = options.hiddenSeries instanceof Set ? options.hiddenSeries : new Set();
  const effectiveAxisMode = resolveEffectiveAxisMode(series, options.axisMode ?? 'auto');

  const compacted = effectiveAxisMode === 'active'
    ? compactActivePoints(rawPoints, metric, smoothing)
    : { points: rawPoints, gaps: [], gapAfterSet: new Set() };
  const points = compacted.points;
  const gapAfterSet = compacted.gapAfterSet;

  let observedPeak = 0;
  for (const pt of points) {
    for (const key of SERIES_ORDER) {
      if (hidden.has(key)) continue;
      const v = getPointSeriesValue(pt, key, metric, smoothing);
      if (v !== null && Number.isFinite(v) && v > observedPeak) {
        observedPeak = v;
      }
    }
  }

  let yMax = series?.yAxis?.max;
  let rawTicks = Array.isArray(series?.yAxis?.ticks) && series.yAxis.ticks.length
    ? series.yAxis.ticks
    : null;

  if (!rawTicks || !Number.isFinite(yMax) || yMax <= 0 || observedPeak > yMax) {
    const computed = computeAdaptiveAxis(Math.max(observedPeak, series?.kpis?.peak?.value || 0));
    yMax = computed.max;
    rawTicks = computed.ticks;
  }

  // Filter ticks so adjacent labels always stay >= 15px apart vertically
  const sortedTicks = [...new Set(rawTicks.map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  const yTicks = [];
  let lastY = Infinity;
  for (let i = 0; i < sortedTicks.length; i += 1) {
    const val = sortedTicks[i];
    const y = scaleY(val, yMax, scale, margin.top, plotHeight);
    const isEdge = i === 0 || i === sortedTicks.length - 1;
    if (isEdge || Math.abs(lastY - y) >= 15) {
      yTicks.push({ value: val, y, label: formatAxisTick(val, metric) });
      lastY = y;
    }
  }

  // Cumulative X positions (adds breathing room across collapsed gaps in active mode)
  const uCoords = new Array(points.length).fill(0);
  for (let i = 1; i < points.length; i += 1) {
    uCoords[i] = uCoords[i - 1] + (gapAfterSet.has(i - 1) ? GAP_WEIGHT : 1);
  }
  const totalU = points.length > 1 ? uCoords[points.length - 1] : 1;

  const xOfIndex = (idx) => {
    if (points.length <= 1) return margin.left + plotWidth / 2;
    const clampedIdx = Math.max(0, Math.min(points.length - 1, idx));
    return margin.left + (uCoords[clampedIdx] / totalU) * plotWidth;
  };

  const gaps = compacted.gaps.map((g) => ({
    ...g,
    x: Number(((xOfIndex(g.afterIndex) + xOfIndex(g.afterIndex + 1)) / 2).toFixed(2)),
  }));

  // Pick up to 9 cleanly spaced X-axis ticks (always includes start and end, never crowds labels)
  const xTicks = [];
  if (points.length === 1) {
    xTicks.push({ index: 0, x: xOfIndex(0), day: points[0].day });
  } else if (points.length > 1) {
    const targetCount = Math.min(points.length, 9);
    const minTickGapPx = 74;
    const firstX = xOfIndex(0);
    const lastX = xOfIndex(points.length - 1);
    xTicks.push({ index: 0, x: firstX, day: points[0].day });
    let prevX = firstX;
    for (let slot = 1; slot < targetCount - 1; slot += 1) {
      const targetX = margin.left + (slot / (targetCount - 1)) * plotWidth;
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let idx = 1; idx < points.length - 1; idx += 1) {
        const px = xOfIndex(idx);
        const dist = Math.abs(px - targetX);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      }
      if (bestIdx > 0) {
        const px = xOfIndex(bestIdx);
        if (px - prevX >= minTickGapPx && lastX - px >= minTickGapPx) {
          xTicks.push({ index: bestIdx, x: px, day: points[bestIdx].day });
          prevX = px;
        }
      }
    }
    xTicks.push({ index: points.length - 1, x: lastX, day: points[points.length - 1].day });
  }

  // Only draw Total stroke where Total meaningfully exceeds the highest visible single platform
  // (plus 1 flanking merge anchor on each side) so single-platform ranges never overlap muddily.
  const includeTotal = new Array(points.length).fill(false);
  if (!hidden.has('total')) {
    const distinct = points.map((pt) => isTotalDistinctAt(pt, metric, smoothing, hidden));
    for (let i = 0; i < points.length; i += 1) {
      if (!distinct[i]) continue;
      includeTotal[i] = true;
      if (i > 0 && !gapAfterSet.has(i - 1)) {
        const prevVal = getPointSeriesValue(points[i - 1], 'total', metric, smoothing);
        if (prevVal !== null && Number.isFinite(prevVal)) includeTotal[i - 1] = true;
      }
      if (i + 1 < points.length && !gapAfterSet.has(i)) {
        const nextVal = getPointSeriesValue(points[i + 1], 'total', metric, smoothing);
        if (nextVal !== null && Number.isFinite(nextVal)) includeTotal[i + 1] = true;
      }
    }
  }

  // Build path segments for each series (split cleanly across null values and collapsed gaps)
  const paths = {};
  for (const key of SERIES_ORDER) {
    if (hidden.has(key)) {
      paths[key] = { segments: [], singles: [] };
      continue;
    }
    const isTotal = key === 'total';
    const segments = [];
    const singles = [];
    let current = [];
    const flush = () => {
      if (current.length === 1) singles.push(current[0]);
      else if (current.length >= 2) segments.push(current);
      current = [];
    };

    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i];
      const val = getPointSeriesValue(pt, key, metric, smoothing);
      const allowed = !isTotal || includeTotal[i];
      if (!allowed || val === null || !Number.isFinite(val)) {
        flush();
      } else {
        current.push({
          index: i,
          x: Number(xOfIndex(i).toFixed(2)),
          y: Number(scaleY(val, yMax, scale, margin.top, plotHeight).toFixed(2)),
          value: val,
        });
        if (gapAfterSet.has(i)) {
          flush();
        }
      }
    }
    flush();
    paths[key] = { segments, singles };
  }

  // Partial day hollow circles anchored on the visible Total or highest visible platform
  const partialMarkers = [];
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (!pt.partial || pt.missing) continue;
    let val = !hidden.has('total') ? getPointSeriesValue(pt, 'total', metric, smoothing) : null;
    if (val === null) {
      for (const p of PLATFORM_KEYS) {
        if (hidden.has(p)) continue;
        const pv = getPointSeriesValue(pt, p, metric, smoothing);
        if (pv !== null && (val === null || pv > val)) val = pv;
      }
    }
    if (val !== null && Number.isFinite(val)) {
      partialMarkers.push({
        index: i,
        day: pt.day,
        x: Number(xOfIndex(i).toFixed(2)),
        y: Number(scaleY(val, yMax, scale, margin.top, plotHeight).toFixed(2)),
      });
    }
  }

  // Peak highlight circle (always anchored cleanly on the curve)
  let peakMarker = null;
  if (points.length > 0 && !hidden.has('total')) {
    const declaredPeakDay = series?.kpis?.peak?.day;
    let peakIdx = declaredPeakDay ? points.findIndex((p) => p.day === declaredPeakDay) : -1;
    let peakVal = peakIdx >= 0 ? getPointSeriesValue(points[peakIdx], 'total', metric, smoothing) : null;
    if (peakIdx < 0 || peakVal === null) {
      let best = -1;
      for (let i = 0; i < points.length; i += 1) {
        const v = getPointSeriesValue(points[i], 'total', metric, smoothing);
        if (v !== null && v > best) {
          best = v;
          peakIdx = i;
          peakVal = v;
        }
      }
    }
    if (peakIdx >= 0 && peakVal !== null && peakVal > 0) {
      let dom = series?.kpis?.peak?.dominantPlatform;
      if (!dom || !PLATFORM_COLORS[dom]) {
        let bestPlat = 'gpt';
        let bestPlatVal = -1;
        for (const p of PLATFORM_KEYS) {
          const pv = getPointSeriesValue(points[peakIdx], p, metric, smoothing) ?? 0;
          if (pv > bestPlatVal) {
            bestPlatVal = pv;
            bestPlat = p;
          }
        }
        dom = bestPlat;
      }
      peakMarker = {
        index: peakIdx,
        day: points[peakIdx].day,
        value: peakVal,
        dominantPlatform: dom,
        color: PLATFORM_COLORS[dom] || PLATFORM_COLORS.gpt,
        x: Number(xOfIndex(peakIdx).toFixed(2)),
        y: Number(scaleY(peakVal, yMax, scale, margin.top, plotHeight).toFixed(2)),
      };
    }
  }

  return {
    width,
    height,
    margin,
    plotWidth,
    plotHeight,
    plotBottom,
    metric,
    smoothing,
    scale,
    axisMode: effectiveAxisMode,
    yMax,
    yTicks,
    xTicks,
    gaps,
    paths,
    partialMarkers,
    peakMarker,
    points,
    xOfIndex,
  };
}

function clampNum(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Fritsch-Carlson / Fritsch-Butland monotone cubic Hermite spline -> SVG cubic Bezier path.
 * Passes through every point, glides tangentially off/onto y = 0 anchors, and strictly
 * prevents overshoot below the X-axis or above local peaks.
 */
export function segmentToSmoothPathD(segment, marginTop = 0, plotBottom = Infinity) {
  const k = segment.length;
  if (k === 0) return '';
  if (k === 1) return `M${segment[0].x},${segment[0].y}`;

  const dx = new Array(k - 1);
  const delta = new Array(k - 1);
  for (let i = 0; i < k - 1; i += 1) {
    dx[i] = segment[i + 1].x - segment[i].x;
    delta[i] = dx[i] > 1e-6 ? (segment[i + 1].y - segment[i].y) / dx[i] : 0;
  }

  const m = new Array(k).fill(0);
  m[0] = segment[0].value <= 0 ? 0 : delta[0];
  m[k - 1] = segment[k - 1].value <= 0 ? 0 : delta[k - 2];

  for (let i = 1; i < k - 1; i += 1) {
    if (segment[i].value <= 0 || delta[i - 1] * delta[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }

  // Fritsch-Carlson monotonicity limiter
  for (let i = 0; i < k - 1; i += 1) {
    if (Math.abs(delta[i]) < 1e-9) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = Math.max(0, m[i] / delta[i]);
      const beta = Math.max(0, m[i + 1] / delta[i]);
      if (m[i] / delta[i] < 0) m[i] = 0;
      if (m[i + 1] / delta[i] < 0) m[i + 1] = 0;
      const h = Math.hypot(alpha, beta);
      if (h > 3) {
        const tau = 3 / h;
        m[i] = tau * alpha * delta[i];
        m[i + 1] = tau * beta * delta[i];
      }
    }
  }

  const cmds = [`M${segment[0].x},${segment[0].y}`];
  for (let i = 0; i < k - 1; i += 1) {
    const p0 = segment[i];
    const p1 = segment[i + 1];
    const step = dx[i] / 3;
    const loY = Math.max(marginTop, Math.min(p0.y, p1.y));
    const hiY = Math.min(plotBottom, Math.max(p0.y, p1.y));
    const cp1x = Number((p0.x + step).toFixed(2));
    const cp1y = Number(clampNum(p0.y + m[i] * step, loY, hiY).toFixed(2));
    const cp2x = Number((p1.x - step).toFixed(2));
    const cp2y = Number(clampNum(p1.y - m[i + 1] * step, loY, hiY).toFixed(2));
    cmds.push(`C${cp1x},${cp1y} ${cp2x},${cp2y} ${p1.x},${p1.y}`);
  }
  return cmds.join(' ');
}

function segmentToAreaPathD(strokeD, segment, plotBottom) {
  if (!strokeD || segment.length < 2) return '';
  const first = segment[0];
  const last = segment[segment.length - 1];
  const base = Number(plotBottom.toFixed(2));
  return `${strokeD} L${last.x},${base} L${first.x},${base} Z`;
}

function resolvePalette(theme, inlineColors) {
  const dark = theme !== 'light';
  const brandHex = {
    gpt: dark ? '#10a37f' : '#0e9472',
    claude: dark ? '#d97757' : '#c6613f',
    gemini: dark ? '#5b8def' : '#4272e8',
  };

  if (!inlineColors) {
    return {
      dark,
      brandHex,
      grid: 'var(--chart-grid)',
      axisLine: 'var(--chart-axis-line)',
      axisText: 'var(--text-chart-axis)',
      total: 'var(--chart-total-stroke)',
      totalDot: 'var(--color-total)',
      gpt: 'var(--color-gpt)',
      claude: 'var(--color-claude)',
      gemini: 'var(--color-gemini)',
      partialFill: 'var(--chart-partial-fill)',
      partialStroke: 'var(--chart-partial-stroke)',
      peakStroke: 'var(--chart-peak-stroke)',
      crosshair: 'var(--chart-crosshair)',
      gapLine: 'var(--chart-gap-line)',
      gapPillBg: 'var(--chart-gap-pill-bg)',
      gapPillBorder: 'var(--chart-gap-pill-border)',
    };
  }
  return {
    dark,
    brandHex,
    grid: dark ? 'rgba(148,163,184,0.11)' : 'rgba(15,23,42,0.085)',
    axisLine: dark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.16)',
    axisText: dark ? '#8899b2' : '#475569',
    total: dark ? 'rgba(241,245,249,0.68)' : 'rgba(30,41,59,0.36)',
    totalDot: dark ? '#f1f5f9' : '#0f172a',
    gpt: brandHex.gpt,
    claude: brandHex.claude,
    gemini: brandHex.gemini,
    partialFill: dark ? '#0d1526' : '#ffffff',
    partialStroke: dark ? 'rgba(226,232,240,0.62)' : 'rgba(71,85,105,0.54)',
    peakStroke: dark ? '#0d1526' : '#ffffff',
    crosshair: dark ? 'rgba(241,245,249,0.26)' : 'rgba(15,23,42,0.22)',
    gapLine: dark ? 'rgba(148,163,184,0.28)' : 'rgba(100,116,139,0.34)',
    gapPillBg: dark ? '#111c33' : '#f1f5f9',
    gapPillBorder: dark ? 'rgba(148,163,184,0.24)' : 'rgba(100,116,139,0.28)',
  };
}

function formatGapPillLabel(hiddenDays, locale) {
  const n = Math.max(1, Math.round(hiddenDays));
  if (locale === 'zh-CN' || locale === 'zh-TW') return `${n}天`;
  return `${n}d`;
}

/**
 * Pure SVG builder for the interactive chart (also used by Node.js unit tests).
 */
export function buildTokenRateSvg(series, options = {}) {
  const geom = computeChartGeometry(series, options);
  const {
    width, height, margin, plotWidth, plotHeight, plotBottom,
    yTicks, xTicks, gaps, paths, partialMarkers, peakMarker,
  } = geom;
  const locale = options.locale || 'en';
  const theme = options.theme || 'dark';
  const inlineColors = Boolean(options.inlineColors);
  const idPrefix = options.idPrefix || (inlineColors ? 'tr-exp' : 'tr-live');
  const hidden = options.hiddenSeries instanceof Set ? options.hiddenSeries : new Set();
  const pal = resolvePalette(theme, inlineColors);
  const fontFamily = SVG_FONT_MONO;

  const areaTopOpacity = pal.dark ? '0.18' : '0.14';
  const areaMidOpacity = pal.dark ? '0.06' : '0.045';
  const defsMarkup = [
    `<defs>`,
    ...PLATFORM_KEYS.map((key) => [
      `<linearGradient id="${idPrefix}-area-${key}" x1="0" y1="0" x2="0" y2="1">`,
      `<stop offset="0%" stop-color="${pal.brandHex[key]}" stop-opacity="${areaTopOpacity}"/>`,
      `<stop offset="62%" stop-color="${pal.brandHex[key]}" stop-opacity="${areaMidOpacity}"/>`,
      `<stop offset="100%" stop-color="${pal.brandHex[key]}" stop-opacity="0"/>`,
      `</linearGradient>`,
    ].join('')),
    `</defs>`,
  ].join('');

  const gridLines = yTicks.map((tick) => {
    const isZero = tick.value === 0;
    const dashAttr = isZero ? '' : ' stroke-dasharray="3 4"';
    return [
      `<line x1="${margin.left}" y1="${tick.y.toFixed(2)}" x2="${width - margin.right}" y2="${tick.y.toFixed(2)}" stroke="${isZero ? pal.axisLine : pal.grid}" stroke-width="${isZero ? 1.05 : 1}"${dashAttr}/>`,
      `<text x="${margin.left - 12}" y="${(tick.y + 4).toFixed(2)}" text-anchor="end" fill="${pal.axisText}" font-family="${fontFamily}" font-size="11.5">${escapeHtml(tick.label)}</text>`,
    ].join('');
  }).join('');

  const xAxisTicks = xTicks.map((tick, idx) => {
    const anchor = idx === 0 && xTicks.length > 1
      ? 'start'
      : (idx === xTicks.length - 1 && xTicks.length > 1 ? 'end' : 'middle');
    const label = options.useEnglishDates ? formatEnShortDay(tick.day) : formatShortDay(tick.day, locale);
    return [
      `<line x1="${tick.x.toFixed(2)}" y1="${plotBottom}" x2="${tick.x.toFixed(2)}" y2="${plotBottom + 5}" stroke="${pal.axisLine}" stroke-width="1"/>`,
      `<text x="${tick.x.toFixed(2)}" y="${plotBottom + 22}" text-anchor="${anchor}" fill="${pal.axisText}" font-family="${fontFamily}" font-size="11.5">${escapeHtml(label)}</text>`,
    ].join('');
  }).join('');

  // Collapsed gap dividers (Active-days axis mode): subtle dashed vertical line, // axis break, and top pill badge
  let gapDividersMarkup = '';
  if (gaps.length > 0) {
    // Prioritize labeling larger gaps when two gaps sit close horizontally
    const prioritized = [...gaps].sort((a, b) => b.hiddenDays - a.hiddenDays);
    const labeledXs = [];
    const labeledSet = new Set();
    for (const g of prioritized) {
      if (labeledXs.every((lx) => Math.abs(lx - g.x) >= 38)) {
        labeledXs.push(g.x);
        labeledSet.add(g);
      }
    }
    const items = gaps.map((g) => {
      const showPill = labeledSet.has(g);
      const label = formatGapPillLabel(g.hiddenDays, locale);
      const pillW = Math.max(30, label.length * 6.8 + 12);
      const lineTop = showPill ? margin.top + 18 : margin.top + 2;
      return [
        `<g class="gap-divider" data-left="${escapeHtml(g.leftDay)}" data-right="${escapeHtml(g.rightDay)}" data-hidden-days="${g.hiddenDays}">`,
        `<line x1="${g.x}" y1="${lineTop.toFixed(2)}" x2="${g.x}" y2="${plotBottom.toFixed(2)}" stroke="${pal.gapLine}" stroke-width="1" stroke-dasharray="3 4"/>`,
        `<rect x="${(g.x - 4.5).toFixed(2)}" y="${(plotBottom - 3).toFixed(2)}" width="9" height="6" fill="${pal.partialFill}"/>`,
        `<line x1="${(g.x - 3.4).toFixed(2)}" y1="${(plotBottom + 4).toFixed(2)}" x2="${(g.x - 0.6).toFixed(2)}" y2="${(plotBottom - 4).toFixed(2)}" stroke="${pal.axisLine}" stroke-width="1.2" stroke-linecap="round"/>`,
        `<line x1="${(g.x + 0.6).toFixed(2)}" y1="${(plotBottom + 4).toFixed(2)}" x2="${(g.x + 3.4).toFixed(2)}" y2="${(plotBottom - 4).toFixed(2)}" stroke="${pal.axisLine}" stroke-width="1.2" stroke-linecap="round"/>`,
        showPill ? [
          `<rect x="${(g.x - pillW / 2).toFixed(2)}" y="${(margin.top + 1).toFixed(2)}" width="${pillW.toFixed(1)}" height="16" rx="8" fill="${pal.gapPillBg}" stroke="${pal.gapPillBorder}" stroke-width="0.9"/>`,
          `<text x="${g.x}" y="${(margin.top + 12.2).toFixed(2)}" text-anchor="middle" fill="${pal.axisText}" font-family="${fontFamily}" font-size="9.5">${escapeHtml(label)}</text>`,
        ].join('') : '',
        `</g>`,
      ].join('');
    }).join('');
    gapDividersMarkup = `<g class="chart-gap-dividers">${items}</g>`;
  }

  // Precompute smooth stroke paths so area fills share the exact Bezier geometry
  const computedStrokeD = {};
  for (const key of SERIES_ORDER) {
    computedStrokeD[key] = paths[key].segments.map((seg) => segmentToSmoothPathD(seg, margin.top, plotBottom));
  }

  // Soft vertical gradient area fills beneath active platform curves
  const areaMarkup = PLATFORM_KEYS.map((key) => {
    const fills = paths[key].segments.map((seg, idx) => {
      const areaD = segmentToAreaPathD(computedStrokeD[key][idx], seg, plotBottom);
      return areaD ? `<path d="${areaD}" fill="url(#${idPrefix}-area-${key})" stroke="none"/>` : '';
    }).join('');
    return fills ? `<g class="series-area series-area-${key}">${fills}</g>` : '';
  }).join('');

  const allPlatformsHidden = PLATFORM_KEYS.every((p) => hidden.has(p));

  const seriesMarkup = SERIES_ORDER.map((key) => {
    const isTotal = key === 'total';
    const color = pal[key];
    const strokeWidth = isTotal ? 1.5 : 2.2;
    const dashAttr = isTotal ? ' stroke-dasharray="4 4"' : '';
    const segs = computedStrokeD[key].map((d) =>
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashAttr}/>`
    ).join('');
    // Never emit harsh solid black isolated dots; only render clean ringed markers for true
    // single-point ranges (or isolated genSpeed points) on platforms (or Total if all platforms hidden).
    const dots = (!isTotal || allPlatformsHidden)
      ? paths[key].singles.map((pt) =>
        `<circle cx="${pt.x}" cy="${pt.y}" r="3.2" fill="${color}" stroke="${pal.peakStroke}" stroke-width="1.5"/>`
      ).join('')
      : '';
    return `<g class="series-group series-${key}">${segs}${dots}</g>`;
  }).join('');

  const partialMarkup = partialMarkers.map((m) =>
    `<circle cx="${m.x}" cy="${m.y}" r="2.4" fill="${pal.partialFill}" stroke="${pal.partialStroke}" stroke-width="1.2" class="partial-marker" data-day="${escapeHtml(m.day)}"/>`
  ).join('');

  let peakMarkup = '';
  if (peakMarker) {
    const peakFill = pal[peakMarker.dominantPlatform] || pal.gpt;
    peakMarkup = [
      `<g class="peak-marker" data-day="${escapeHtml(peakMarker.day)}">`,
      `<circle cx="${peakMarker.x}" cy="${peakMarker.y}" r="10.5" fill="${peakFill}" opacity="${pal.dark ? '0.24' : '0.18'}"/>`,
      `<circle cx="${peakMarker.x}" cy="${peakMarker.y}" r="4.6" fill="${peakFill}" stroke="${pal.peakStroke}" stroke-width="2"/>`,
      `</g>`,
    ].join('');
  }

  const hoverLayer = options.interactive === false
    ? ''
    : [
      `<g class="chart-hover-layer" style="display:none">`,
      `<line class="hover-crosshair" x1="0" y1="${margin.top}" x2="0" y2="${plotBottom}" stroke="${pal.crosshair}" stroke-width="1" stroke-dasharray="3 3"/>`,
      `<circle class="hover-dot hover-dot-gpt" r="3.8" fill="${pal.gpt}" stroke="${pal.peakStroke}" stroke-width="1.6" style="display:none"/>`,
      `<circle class="hover-dot hover-dot-claude" r="3.8" fill="${pal.claude}" stroke="${pal.peakStroke}" stroke-width="1.6" style="display:none"/>`,
      `<circle class="hover-dot hover-dot-gemini" r="3.8" fill="${pal.gemini}" stroke="${pal.peakStroke}" stroke-width="1.6" style="display:none"/>`,
      `<circle class="hover-dot hover-dot-total" r="3.6" fill="${pal.totalDot}" stroke="${pal.partialFill}" stroke-width="1.5" style="display:none"/>`,
      `</g>`,
      `<rect class="chart-hit-area" x="${margin.left}" y="${margin.top}" width="${plotWidth}" height="${plotHeight}" fill="transparent"/>`,
    ].join('');

  return [
    `<svg class="token-rate-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Token Rate Chart">`,
    defsMarkup,
    `<g class="chart-grid">${gridLines}</g>`,
    `<g class="chart-x-axis">${xAxisTicks}</g>`,
    gapDividersMarkup,
    `<g class="chart-areas">${areaMarkup}</g>`,
    seriesMarkup,
    `<g class="chart-partial-markers">${partialMarkup}</g>`,
    peakMarkup,
    hoverLayer,
    `</svg>`,
  ].join('');
}

/**
 * Interactive DOM renderer attaching hover crosshair, tooltip, and click-to-toggle legend.
 */
export function renderTokenRateChart(container, series, options = {}) {
  const {
    t = (k) => k,
    locale = 'en',
    theme = 'dark',
    axisMode = 'auto',
    hiddenSeries = new Set(),
    onToggleSeries = () => {},
  } = options;

  const metric = options.metric || series?.metric || 'dailyRate';
  const smoothing = options.smoothing || series?.smoothing || 'weighted3d';
  const scale = options.scale || series?.scale || 'sqrt';
  const rawPoints = Array.isArray(series?.points) ? series.points : [];

  const headerTitle = t(`metricHeader.${metric}`);
  const smoothingText = t(`smoothingDesc.${smoothing}`);
  const scaleText = t(`scaleDesc.${scale}`);
  const partialDays = series?.range?.partialDays ?? 0;
  const missingDays = series?.range?.missingDays ?? 0;

  const legendItems = [
    { key: 'gpt', label: 'GPT', color: 'var(--color-gpt)', dashed: false },
    { key: 'claude', label: 'Claude', color: 'var(--color-claude)', dashed: false },
    { key: 'gemini', label: 'Gemini', color: 'var(--color-gemini)', dashed: false },
    { key: 'total', label: t('overview.chart.totalSeries'), color: 'var(--chart-total-stroke)', dashed: true },
  ];

  const hasPoints = rawPoints.length > 0 && rawPoints.some((p) => !p.missing);

  if (!hasPoints) {
    container.innerHTML = `
      <div class="card empty-state">
        <div class="empty-state-title">${escapeHtml(t('overview.chart.noData'))}</div>
        <div class="empty-state-desc">${escapeHtml(t('overview.chart.noDataDesc'))}</div>
      </div>
    `;
    return;
  }

  const geom = computeChartGeometry(series, { metric, smoothing, scale, axisMode, hiddenSeries });
  const points = geom.points;
  const svgMarkup = buildTokenRateSvg(series, {
    metric,
    smoothing,
    scale,
    axisMode,
    hiddenSeries,
    locale,
    theme,
    interactive: true,
  });

  const axisFooterNote = geom.axisMode === 'active' && geom.gaps.length > 0
    ? ` &nbsp;·&nbsp; ${escapeHtml(t('axisDesc.active'))}`
    : '';

  container.innerHTML = `
    <div class="chart-stage">
      <div class="chart-header-row">
        <div class="chart-metric-title" style="text-transform:none">${escapeHtml(headerTitle)}</div>
        <div class="chart-legend" role="group" aria-label="Series visibility">
          ${legendItems.map((item) => `
            <button type="button"
              class="legend-item${hiddenSeries.has(item.key) ? ' is-hidden' : ''}"
              data-series="${item.key}"
              aria-pressed="${hiddenSeries.has(item.key) ? 'false' : 'true'}">
              <span class="legend-swatch${item.dashed ? ' is-dashed' : ''}" style="color:${item.color}"></span>
              <span>${escapeHtml(item.label)}</span>
            </button>
          `).join('')}
        </div>
      </div>
      <div class="token-rate-svg-wrap">
        ${svgMarkup}
        <div class="chart-tooltip" role="tooltip" aria-hidden="true"></div>
      </div>
      <div class="chart-footer-row">
        <div>${escapeHtml(smoothingText)} &nbsp;·&nbsp; ${escapeHtml(scaleText)}${axisFooterNote}</div>
        <div class="chart-footer-meta">
          <span><span class="partial-legend-dot"></span>${escapeHtml(t('overview.chart.partialDays', { n: partialDays }))}</span>
          <span>${escapeHtml(t('overview.chart.missingDays', { n: missingDays }))}</span>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('.legend-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      onToggleSeries(btn.dataset.series);
    });
  });

  const wrap = container.querySelector('.token-rate-svg-wrap');
  const svg = container.querySelector('.token-rate-svg');
  const tooltip = container.querySelector('.chart-tooltip');
  const hoverLayer = container.querySelector('.chart-hover-layer');
  const crosshair = container.querySelector('.hover-crosshair');
  const hitArea = container.querySelector('.chart-hit-area');

  if (!svg || !hitArea || !tooltip || !hoverLayer) return;

  function hideHover() {
    hoverLayer.style.display = 'none';
    tooltip.classList.remove('is-visible');
    tooltip.setAttribute('aria-hidden', 'true');
  }

  function findNearestIndex(targetX) {
    if (points.length <= 1) return 0;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const dist = Math.abs(geom.xOfIndex(i) - targetX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function showHoverAtClient(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * geom.width;
    const clampedX = Math.max(geom.margin.left, Math.min(geom.width - geom.margin.right, svgX));
    const idx = findNearestIndex(clampedX);
    const pt = points[idx];
    if (!pt) return;

    const px = geom.xOfIndex(idx);
    hoverLayer.style.display = '';
    crosshair.setAttribute('x1', px.toFixed(2));
    crosshair.setAttribute('x2', px.toFixed(2));

    for (const key of SERIES_ORDER) {
      const dot = hoverLayer.querySelector(`.hover-dot-${key}`);
      if (!dot) continue;
      const val = hiddenSeries.has(key) ? null : getPointSeriesValue(pt, key, metric, smoothing);
      if (val === null || !Number.isFinite(val)) {
        dot.style.display = 'none';
      } else {
        dot.style.display = '';
        dot.setAttribute('cx', px.toFixed(2));
        dot.setAttribute('cy', scaleY(val, geom.yMax, scale, geom.margin.top, geom.plotHeight).toFixed(2));
      }
    }

    const badge = pt.missing
      ? `<span class="tooltip-tag is-missing">${escapeHtml(t('overview.chart.missingTag'))}</span>`
      : (pt.partial ? `<span class="tooltip-tag">${escapeHtml(t('overview.chart.partialTag'))}</span>` : '');

    const rowsHtml = [
      { key: 'total', label: t('overview.chart.totalSeries'), color: 'var(--color-total)' },
      { key: 'gpt', label: 'GPT', color: 'var(--color-gpt)' },
      { key: 'claude', label: 'Claude', color: 'var(--color-claude)' },
      { key: 'gemini', label: 'Gemini', color: 'var(--color-gemini)' },
    ].filter((r) => !hiddenSeries.has(r.key)).map((row) => {
      const val = getPointSeriesValue(pt, row.key, metric, smoothing);
      const rawVal = metric === 'dailyRate' ? pt.raw?.[row.key] : null;
      const showRaw = smoothing !== 'raw' && metric === 'dailyRate' && rawVal !== null && rawVal !== undefined && val !== null;
      const formatted = val === null ? '—' : formatMetricValue(val, metric);
      const rawHint = showRaw ? ` <span style="color:var(--text-muted);font-weight:400">(${escapeHtml(formatRate(rawVal))})</span>` : '';
      return `
        <div class="tooltip-row">
          <span class="tooltip-series-label">
            <span class="tooltip-dot" style="background:${row.color}"></span>
            <span>${escapeHtml(row.label)}</span>
          </span>
          <span class="tooltip-val">${escapeHtml(formatted)}${rawHint}</span>
        </div>
      `;
    }).join('');

    const totalTok = pt.tokens?.total ?? 0;
    const totalUsd = pt.usd?.total ?? 0;
    const totalGen = pt.genSpeed?.total;
    const reasons = Array.isArray(pt.partialReasons) && pt.partialReasons.length
      ? `<div class="tooltip-sub"><span>${escapeHtml(pt.partialReasons.map((r) => formatPartialReason(r, t)).join(' · '))}</span></div>`
      : '';

    tooltip.innerHTML = `
      <div class="tooltip-date">
        <span>${escapeHtml(pt.day)}</span>
        ${badge}
      </div>
      <div class="tooltip-rows">${rowsHtml}</div>
      <div class="tooltip-divider"></div>
      <div class="tooltip-sub">
        <span>${escapeHtml(t('overview.chart.dailyTokens'))}</span>
        <span>${escapeHtml(formatCompactTokens(totalTok))}</span>
      </div>
      ${totalGen ? `
        <div class="tooltip-sub">
          <span>${escapeHtml(t('overview.chart.genSpeed'))}</span>
          <span>${escapeHtml(formatRate(totalGen))} tok/s</span>
        </div>
      ` : ''}
      ${totalUsd > 0 ? `
        <div class="tooltip-sub">
          <span>${escapeHtml(t('overview.chart.estCost'))}</span>
          <span>${escapeHtml(formatUsd(totalUsd))}</span>
        </div>
      ` : ''}
      ${reasons}
    `;

    tooltip.classList.add('is-visible');
    tooltip.setAttribute('aria-hidden', 'false');

    const wrapRect = wrap.getBoundingClientRect();
    const relX = clientX - wrapRect.left;
    const relY = clientY - wrapRect.top;
    const tipW = tooltip.offsetWidth || 240;
    const tipH = tooltip.offsetHeight || 150;
    const left = relX + 18 + tipW > wrapRect.width ? Math.max(6, relX - tipW - 18) : relX + 18;
    const top = Math.max(6, Math.min(wrapRect.height - tipH - 6, relY - tipH * 0.35));
    tooltip.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  hitArea.addEventListener('pointermove', (ev) => showHoverAtClient(ev.clientX, ev.clientY));
  hitArea.addEventListener('pointerenter', (ev) => showHoverAtClient(ev.clientX, ev.clientY));
  hitArea.addEventListener('pointerleave', hideHover);
}

/**
 * Generates a standalone publication-grade Wrapped Card SVG matching the reference image
 * (with ambient navy/teal orbs, 3-bar icon, KPI cards, chart, platform cards, and footer).
 * Used for both Export SVG and 2x HiDPI Export PNG!
 */
export function buildOverviewCardExportSvg(series, options = {}) {
  const {
    theme = 'dark',
    axisMode = 'auto',
    hiddenSeries = new Set(),
    t = (k) => k,
    locale = 'en',
  } = options;
  const dark = theme !== 'light';
  const W = 1120;
  const H = 1040;
  const fontDisplay = SVG_FONT_DISPLAY;
  const fontSans = SVG_FONT_SANS;
  const fontMono = SVG_FONT_MONO;

  const bg = dark ? '#080d1a' : '#f3f6fb';
  const orbNavy = dark ? '#14264a' : '#dbeafe';
  const orbTeal = dark ? '#0d2d34' : '#ccfbf1';
  const cardBg = dark ? 'rgba(13,21,38,0.88)' : 'rgba(255,255,255,0.94)';
  const cardBorder = dark ? '#1c2942' : '#d7e0ee';
  const textPrimary = dark ? '#f1f5f9' : '#0f172a';
  const textSecondary = dark ? '#94a3b8' : '#475569';
  const textLabel = dark ? '#7c8da6' : '#64748b';
  const gptColor = dark ? '#10a37f' : '#0e9472';
  const claudeColor = dark ? '#d97757' : '#c6613f';
  const geminiColor = dark ? '#5b8def' : '#4272e8';
  const totalStroke = dark ? 'rgba(241,245,249,0.68)' : 'rgba(30,41,59,0.42)';
  const partialStroke = dark ? 'rgba(226,232,240,0.62)' : 'rgba(71,85,105,0.54)';
  const yearAccent = dark ? '#5b8def' : '#3b68d8';

  const metric = options.metric || series?.metric || 'dailyRate';
  const smoothing = options.smoothing || series?.smoothing || 'weighted3d';
  const scale = options.scale || series?.scale || 'sqrt';

  const wrappedYear = series?.wrappedYear || new Date().getFullYear();
  const rangeLabel = formatLocalizedDateRange(series?.range?.from, series?.range?.to, locale);
  const daysVal = t('overview.kpi.daysCount', { n: formatInteger(series?.range?.days ?? 0) });
  const peak = series?.kpis?.peak;
  const peakSub = formatLocalizedPeakSubtitle(peak, smoothing, locale, t);
  const peakVal = peak ? formatMetricValue(peak.value, metric) : '—';
  const peakKicker = metric === 'dailyRate'
    ? `${t('overview.kpi.peakRate')} (tokens/s)`
    : t(peakKickerKey(metric));
  const totalTokVal = formatCompactTokens(series?.kpis?.totalTokens ?? 0);

  const gptTok = formatCompactTokens(series?.platforms?.gpt?.tokens ?? 0);
  const claudeTok = formatCompactTokens(series?.platforms?.claude?.tokens ?? 0);
  const geminiTok = formatCompactTokens(series?.platforms?.gemini?.tokens ?? 0);

  const innerChartSvg = buildTokenRateSvg(series, {
    width: 1024,
    height: 370,
    metric,
    smoothing,
    scale,
    axisMode,
    hiddenSeries,
    theme,
    locale,
    idPrefix: 'tr-exp',
    inlineColors: true,
    interactive: false,
    useEnglishDates: locale === 'en',
  });

  const partialDays = series?.range?.partialDays ?? 0;
  const missingDays = series?.range?.missingDays ?? 0;
  const throughText = formatLocalizedThroughLabel(series?.throughLabel, series?.generatedAt, locale);
  const metricHeader = t(`metricHeader.${metric}`);
  const footerLeft = `${t(`smoothingDesc.${smoothing}`)}  ·  ${t(`scaleDesc.${scale}`)}`;
  const footerBottom = `${t('overview.footer.localTime')}  ·  ${t('overview.footer.through', { label: throughText })}`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<defs>`,
    `<clipPath id="cardClip"><rect x="0" y="0" width="${W}" height="${H}" rx="0"/></clipPath>`,
    `</defs>`,
    `<g clip-path="url(#cardClip)">`,
    `<rect width="${W}" height="${H}" fill="${bg}"/>`,
    `<circle cx="${W - 70}" cy="35" r="245" fill="${orbNavy}" opacity="0.88"/>`,
    `<circle cx="65" cy="${H - 55}" r="275" fill="${orbTeal}" opacity="0.85"/>`,

    // Header: 3-bar icon + Token Rate + wrapped YYYY
    `<g transform="translate(48, 44)">`,
    `<rect x="0" y="22" width="12" height="28" rx="3" fill="${gptColor}"/>`,
    `<rect x="18" y="4" width="12" height="46" rx="3" fill="${claudeColor}"/>`,
    `<rect x="36" y="14" width="12" height="36" rx="3" fill="${geminiColor}"/>`,
    `<text x="64" y="42" fill="${textPrimary}" font-family="${fontDisplay}" font-size="42" font-weight="700" letter-spacing="-0.8">Token Rate</text>`,
    `<text x="${W - 96}" y="38" text-anchor="end" font-family="${fontDisplay}" font-size="30" font-weight="600">`,
    `<tspan fill="${textSecondary}">${escapeHtml(t('overview.wrappedPrefix'))} </tspan>`,
    `<tspan fill="${yearAccent}" font-weight="700">${escapeHtml(wrappedYear)}</tspan>`,
    `</text>`,
    `</g>`,

    // 3 Hero KPI cards
    ...[
      { x: 48, kicker: t('overview.kpi.dateRange'), sub: rangeLabel, val: daysVal },
      { x: 396, kicker: peakKicker, sub: peakSub, val: peakVal },
      { x: 744, kicker: t('overview.kpi.totalTokens'), sub: t('overview.kpi.recordedUsage'), val: totalTokVal },
    ].map((c) => `
      <g transform="translate(${c.x}, 126)">
        <rect width="328" height="156" rx="12" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1.2"/>
        <text x="26" y="38" fill="${textLabel}" font-family="${fontSans}" font-size="14" font-weight="600" letter-spacing="0.4">${escapeHtml(c.kicker)}</text>
        <text x="26" y="76" fill="${textSecondary}" font-family="${fontSans}" font-size="19">${escapeHtml(c.sub)}</text>
        <text x="26" y="128" fill="${textPrimary}" font-family="${fontMono}" font-size="38" font-weight="700">${escapeHtml(c.val)}</text>
      </g>
    `),

    // Chart Header & Legend
    `<g transform="translate(48, 326)">`,
    `<text x="0" y="0" fill="${textSecondary}" font-family="${fontSans}" font-size="16" font-weight="600" letter-spacing="0.4">${escapeHtml(metricHeader)}</text>`,
    `<g transform="translate(385, -5)" font-family="${fontSans}" font-size="18" font-weight="500" fill="${textPrimary}">`,
    `<line x1="0" y1="0" x2="36" y2="0" stroke="${gptColor}" stroke-width="3.2" stroke-linecap="round"/><text x="48" y="6">GPT</text>`,
    `<line x1="138" y1="0" x2="174" y2="0" stroke="${claudeColor}" stroke-width="3.2" stroke-linecap="round"/><text x="186" y="6">Claude</text>`,
    `<line x1="308" y1="0" x2="344" y2="0" stroke="${geminiColor}" stroke-width="3.2" stroke-linecap="round"/><text x="356" y="6">Gemini</text>`,
    `<line x1="478" y1="0" x2="514" y2="0" stroke="${totalStroke}" stroke-width="2.1" stroke-dasharray="5 4"/><text x="526" y="6">${escapeHtml(t('overview.chart.totalSeries'))}</text>`,
    `</g>`,
    `</g>`,

    // Embedded inner chart SVG
    `<g transform="translate(48, 356)">${innerChartSvg}</g>`,

    // Chart Footer Row
    `<g transform="translate(48, 768)" font-family="${fontSans}" font-size="15.5" fill="${textSecondary}">`,
    `<text x="0" y="0">${escapeHtml(footerLeft)}</text>`,
    `<circle cx="696" cy="-5" r="3.4" fill="${bg}" stroke="${partialStroke}" stroke-width="1.4"/>`,
    `<text x="708" y="0">${escapeHtml(t('overview.chart.partialDays', { n: partialDays }))}</text>`,
    `<text x="1024" y="0" text-anchor="end">${escapeHtml(t('overview.chart.missingDays', { n: missingDays }))}</text>`,
    `</g>`,

    // 3 Bottom Platform Cards with Centered Top Accent Bar
    ...[
      { x: 48, kicker: t('overview.platform.gpt'), val: gptTok, color: gptColor },
      { x: 396, kicker: t('overview.platform.claude'), val: claudeTok, color: claudeColor },
      { x: 744, kicker: t('overview.platform.gemini'), val: geminiTok, color: geminiColor },
    ].map((p) => `
      <g transform="translate(${p.x}, 810)">
        <rect width="328" height="142" rx="12" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1.2"/>
        <rect x="136" y="0" width="56" height="4" rx="2" fill="${p.color}"/>
        <text x="164" y="54" text-anchor="middle" fill="${textSecondary}" font-family="${fontSans}" font-size="15.5" font-weight="600" letter-spacing="0.4">${escapeHtml(p.kicker)}</text>
        <text x="164" y="106" text-anchor="middle" fill="${textPrimary}" font-family="${fontMono}" font-size="38" font-weight="700">${escapeHtml(p.val)}</text>
      </g>
    `),

    // Bottom Local Time / Through Footer
    `<text x="${W / 2}" y="998" text-anchor="middle" fill="${textLabel}" font-family="${fontSans}" font-size="15.5">${escapeHtml(footerBottom)}</text>`,
    `</g>`,
    `</svg>`,
  ].join('');
}

export function downloadTextBlob(content, mimeType, filename) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}

export function exportOverviewSvg(series, options = {}, filename = 'token-rate-wrapped.svg') {
  const svgMarkup = buildOverviewCardExportSvg(series, options);
  downloadTextBlob(svgMarkup, 'image/svg+xml;charset=utf-8', filename);
  return svgMarkup;
}

export function exportOverviewPng(series, options = {}, filename = 'token-rate-wrapped.png') {
  return new Promise((resolve, reject) => {
    const svgMarkup = buildOverviewCardExportSvg(series, options);
    const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = 2; // 2x HiDPI crisp PNG export
        const canvas = document.createElement('canvas');
        canvas.width = (img.naturalWidth || 1120) * scale;
        canvas.height = (img.naturalHeight || 1040) * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((pngBlob) => {
          URL.revokeObjectURL(url);
          if (!pngBlob) {
            reject(new Error('Canvas PNG export returned empty blob'));
            return;
          }
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement('a');
          a.href = pngUrl;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(pngUrl), 1500);
          resolve();
        }, 'image/png');
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err instanceof Error ? err : new Error('Failed to render SVG to PNG'));
    };
    img.src = url;
  });
}
