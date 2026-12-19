// Pure SVG Breakdown Charts: Harness Share Donut, Model Horizontal Bars, and Activity Calendar Heatmap
// Pure SVG builders work in both browser and Node.js unit tests.

import { escapeHtml, formatCompactTokens, formatPercent, formatUsd, parseIsoDay } from '../format.js';

const HARNESS_META = {
  codex: {
    lab: 'gpt',
    label: 'Codex (GPT)',
    color: 'var(--color-gpt)',
    gradId: 'hs-grad-gpt',
    grad: ['#0e9472', '#19b88f'],
  },
  gpt: {
    lab: 'gpt',
    label: 'Codex (GPT)',
    color: 'var(--color-gpt)',
    gradId: 'hs-grad-gpt',
    grad: ['#0e9472', '#19b88f'],
  },
  claude: {
    lab: 'claude',
    label: 'Claude Desktop',
    color: 'var(--color-claude)',
    gradId: 'hs-grad-claude',
    grad: ['#c6613f', '#e2896b'],
  },
  antigravity: {
    lab: 'gemini',
    label: 'Antigravity (Gemini)',
    color: 'var(--color-gemini)',
    gradId: 'hs-grad-gemini',
    grad: ['#4285f4', '#6e6ff2'],
  },
  gemini: {
    lab: 'gemini',
    label: 'Antigravity (Gemini)',
    color: 'var(--color-gemini)',
    gradId: 'hs-grad-gemini',
    grad: ['#4285f4', '#6e6ff2'],
  },
};

// Per-lab tonal stops for Top Models bars (keeps models within each AI lab cohesive yet visually distinct)
const LAB_MODEL_STOPS = {
  gpt: [
    ['#0e9472', '#19b88f'],
    ['#0c8768', '#15a682'],
    ['#1fa584', '#38c09e'],
    ['#36b394', '#56cbb0'],
  ],
  claude: [
    ['#c6613f', '#e2896b'],
    ['#b55434', '#d97757'],
    ['#d97757', '#ea9d82'],
    ['#9e482c', '#c6613f'],
  ],
  gemini: [
    ['#4285f4', '#6e6ff2'],
    ['#5b6ef0', '#817bf6'],
    ['#3b68d8', '#5c8bf2'],
    ['#716bec', '#9489f6'],
  ],
  other: [
    ['#64748b', '#8695ab'],
    ['#475569', '#64748b'],
  ],
};

// Offline crisp font stacks matching style.css (always include CJK sans before monospace to avoid Windows SimSun fallback)
const SVG_FONT_SANS = "'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif";
const SVG_FONT_MONO = "'Cascadia Mono', 'Cascadia Code', 'JetBrainsMono NF', Consolas, 'Noto Sans SC', 'Microsoft YaHei UI', ui-monospace, monospace";

function rowTokens(row) {
  return Number(row?.totalTokens ?? row?.tokens ?? 0) || 0;
}

function buildAnnularWedgePath(cx, cy, ro, ri, startRad, endRad) {
  const span = Math.max(0.001, Math.min(Math.PI * 2 - 0.002, endRad - startRad));
  const a0 = startRad;
  const a1 = startRad + span;
  const largeArc = span > Math.PI ? 1 : 0;
  const ox0 = cx + ro * Math.cos(a0);
  const oy0 = cy + ro * Math.sin(a0);
  const ox1 = cx + ro * Math.cos(a1);
  const oy1 = cy + ro * Math.sin(a1);
  const ix1 = cx + ri * Math.cos(a1);
  const iy1 = cy + ri * Math.sin(a1);
  const ix0 = cx + ri * Math.cos(a0);
  const iy0 = cy + ri * Math.sin(a0);
  return [
    `M${ox0.toFixed(2)},${oy0.toFixed(2)}`,
    `A${ro.toFixed(2)},${ro.toFixed(2)} 0 ${largeArc} 1 ${ox1.toFixed(2)},${oy1.toFixed(2)}`,
    `L${ix1.toFixed(2)},${iy1.toFixed(2)}`,
    `A${ri.toFixed(2)},${ri.toFixed(2)} 0 ${largeArc} 0 ${ix0.toFixed(2)},${iy0.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * Builds an SVG Donut chart + aligned legend for harness token distribution.
 */
export function buildHarnessShareSvg(byHarness = [], options = {}) {
  const rows = Array.isArray(byHarness)
    ? byHarness.map((r, idx) => {
      const id = r.harness || r.id || r.platform || 'unknown';
      const meta = HARNESS_META[id] || {
        lab: 'other',
        label: r.label || r.displayName || id,
        color: r.color || r.accentColor || '#64748b',
        gradId: `hs-grad-other-${idx}`,
        grad: ['#64748b', '#8695ab'],
      };
      return {
        id,
        lab: meta.lab,
        label: r.displayName || r.label || meta.label,
        color: meta.color,
        gradId: meta.gradId,
        grad: meta.grad,
        tokens: rowTokens(r),
        usd: Number(r.usd ?? r.costUsd ?? 0) || 0,
      };
    }).filter((r) => r.tokens > 0)
    : [];

  const total = rows.reduce((sum, r) => sum + r.tokens, 0);
  const size = options.size || 176;
  const cx = size / 2;
  const cy = size / 2;
  const r = 62;
  const strokeW = 15;
  const ro = r + strokeW / 2;
  const ri = r - strokeW / 2;

  const seenGrads = new Set();
  const gradDefs = [];
  for (const row of rows) {
    if (seenGrads.has(row.gradId)) continue;
    seenGrads.add(row.gradId);
    gradDefs.push(
      `<linearGradient id="${row.gradId}" x1="0%" y1="0%" x2="100%" y2="100%">` +
      `<stop offset="0%" stop-color="${row.grad[0]}"/>` +
      `<stop offset="100%" stop-color="${row.grad[1]}"/>` +
      `</linearGradient>`
    );
  }

  let slicesMarkup = '';
  if (rows.length === 1 && total > 0) {
    slicesMarkup = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#${rows[0].gradId})" stroke-width="${strokeW}"/>`;
  } else if (rows.length > 1 && total > 0) {
    let angle = -Math.PI / 2;
    slicesMarkup = rows.map((row) => {
      const share = row.tokens / total;
      const sweep = share * Math.PI * 2;
      const d = buildAnnularWedgePath(cx, cy, ro, ri, angle, angle + sweep);
      angle += sweep;
      return `<path class="donut-slice" d="${d}" fill="url(#${row.gradId})" stroke="var(--bg-card-solid)" stroke-width="2.5" stroke-linejoin="round"/>`;
    }).join('');
  }

  const track = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bar-track)" stroke-width="${strokeW}"/>`;
  const locale = options.locale || 'en';
  const centerLabel = typeof options.t === 'function'
    ? options.t('analytics.charts.donutLabel')
    : (locale === 'zh-CN' ? '总计' : (locale === 'zh-TW' ? '總計' : 'Tokens'));
  const centerTracking = (locale === 'zh-CN' || locale === 'zh-TW') ? '0.06em' : '0.04em';

  const svg = [
    `<svg class="donut-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Harness share">`,
    gradDefs.length ? `<defs>${gradDefs.join('')}</defs>` : '',
    track,
    slicesMarkup,
    `<text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="var(--text-primary)" font-family="${SVG_FONT_MONO}" font-size="18.5" font-weight="700">${escapeHtml(formatCompactTokens(total))}</text>`,
    `<text x="${cx}" y="${cy + 15}" text-anchor="middle" fill="var(--text-muted)" font-family="${SVG_FONT_SANS}" font-size="11" font-weight="600" letter-spacing="${centerTracking}">${escapeHtml(centerLabel)}</text>`,
    `</svg>`,
  ].join('');

  return { svg, rows, total };
}

function renderEmptyPanelState(container, t, options = {}) {
  const { activeDateFilter = '', onClearDateFilter = null, padding = '24px 12px' } = options;
  if (activeDateFilter) {
    container.innerHTML = `
      <div class="empty-state" style="padding:${padding}">
        <div class="empty-state-desc">${escapeHtml(t('analytics.table.emptyDateFilter', { range: activeDateFilter }))}</div>
        <button type="button" class="btn btn-sm" data-clear-date-filter>${escapeHtml(t('analytics.filter.clearDate'))}</button>
      </div>
    `;
    if (typeof onClearDateFilter === 'function') {
      container.querySelector('[data-clear-date-filter]')?.addEventListener('click', onClearDateFilter);
    }
    return;
  }
  container.innerHTML = `<div class="empty-state" style="padding:${padding}"><div class="empty-state-desc">${escapeHtml(t('analytics.table.empty'))}</div></div>`;
}

export function renderHarnessShare(container, byHarness, options = {}) {
  const { t = (k) => k } = options;
  const { svg, rows, total } = buildHarnessShareSvg(byHarness, options);

  if (total <= 0) {
    renderEmptyPanelState(container, t, { ...options, padding: '24px 12px' });
    return;
  }

  const legendHtml = rows.map((row) => {
    const pct = total > 0 ? formatPercent(row.tokens / total) : '0%';
    return `
      <div class="kv-row" style="align-items:center">
        <span class="tooltip-series-label" style="font-size:12.5px">
          <span class="tooltip-dot" style="background:${row.color}"></span>
          <span>${escapeHtml(row.label)}</span>
        </span>
        <span class="mono" style="font-size:12px;color:var(--text-primary)">
          ${escapeHtml(formatCompactTokens(row.tokens))}
          <span style="color:var(--text-muted)">(${escapeHtml(pct)})</span>
        </span>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;align-items:center;gap:14px">
      ${svg}
      <div class="kv-list" style="width:100%">${legendHtml}</div>
    </div>
  `;
}

/**
 * Pure SVG horizontal bar chart for top models.
 */
export function buildModelBarsSvg(byModel = [], options = {}) {
  const maxItems = options.maxItems || 8;
  const rows = Array.isArray(byModel)
    ? [...byModel]
      .map((r) => ({
        model: r.modelLabel || r.label || r.model || 'unknown',
        harness: r.harness || r.platform || '',
        tokens: rowTokens(r),
        usd: Number(r.usd ?? r.costUsd ?? 0) || 0,
      }))
      .filter((r) => r.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, maxItems)
    : [];

  if (rows.length === 0) {
    return { svg: '', rows: [] };
  }

  const total = rows.reduce((s, r) => s + r.tokens, 0);
  const peak = rows[0].tokens || 1;
  const width = options.width || 660;
  const rowH = 32;
  const barH = 11;
  const height = rows.length * rowH + 8;
  const labelW = 192;
  const valueW = 128;
  const barAreaW = Math.max(120, width - labelW - valueW - 18);
  const font = SVG_FONT_MONO;

  const labCounts = { gpt: 0, claude: 0, gemini: 0, other: 0 };
  const barDefs = [];
  const barsMarkup = rows.map((row, idx) => {
    const y = idx * rowH + 4;
    const barY = y + Math.round((rowH - barH) / 2) - 2;
    const textY = barY + barH - 1.5;
    const barW = Math.max(6, (row.tokens / peak) * barAreaW);
    const lab = HARNESS_META[row.harness]?.lab || 'other';
    const stopsList = LAB_MODEL_STOPS[lab] || LAB_MODEL_STOPS.other;
    const stopIdx = labCounts[lab] % stopsList.length;
    labCounts[lab] += 1;
    const [cStart, cEnd] = stopsList[stopIdx];
    const gradId = `mb-grad-${idx}`;
    barDefs.push(
      `<linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">` +
      `<stop offset="0%" stop-color="${cStart}"/>` +
      `<stop offset="100%" stop-color="${cEnd}"/>` +
      `</linearGradient>`
    );
    const displayLabel = row.model.length > 26 ? `${row.model.slice(0, 24)}…` : row.model;
    const share = total > 0 ? formatPercent(row.tokens / total) : '';
    const valueText = `${formatCompactTokens(row.tokens)} (${share})`;
    return [
      `<g class="model-bar-row">`,
      `<text x="${labelW - 12}" y="${textY}" text-anchor="end" fill="var(--text-primary)" font-family="${font}" font-size="11.5">${escapeHtml(displayLabel)}</text>`,
      `<rect x="${labelW}" y="${barY}" width="${barAreaW}" height="${barH}" rx="5.5" fill="var(--bar-track)"/>`,
      `<rect x="${labelW}" y="${barY}" width="${barW.toFixed(1)}" height="${barH}" rx="5.5" fill="url(#${gradId})"/>`,
      `<text x="${width - 2}" y="${textY}" text-anchor="end" fill="var(--text-secondary)" font-family="${font}" font-size="11.5">${escapeHtml(valueText)}</text>`,
      `</g>`,
    ].join('');
  }).join('');

  const svg = [
    `<svg class="model-bars-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" style="width:100%;height:auto;display:block" role="img" aria-label="Top models">`,
    `<defs>${barDefs.join('')}</defs>`,
    barsMarkup,
    `</svg>`,
  ].join('');

  return { svg, rows };
}

export function renderModelBars(container, byModel, options = {}) {
  const { t = (k) => k } = options;
  const { svg, rows } = buildModelBarsSvg(byModel, options);
  if (!rows.length) {
    renderEmptyPanelState(container, t, { ...options, padding: '24px 12px' });
    return;
  }
  container.innerHTML = svg;
}

/**
 * Pure SVG GitHub/Codex-style daily activity calendar heatmap (click cell to filter date).
 */
export function buildCalendarHeatmapSvg(calendarRows = [], options = {}) {
  const rowsMap = new Map();
  let peak = 0;
  let minDayMs = Infinity;
  let maxDayMs = -Infinity;
  const DAY_MS = 86400000;

  for (const item of Array.isArray(calendarRows) ? calendarRows : []) {
    const dayKey = item.day || item.date || item.key;
    const parts = parseIsoDay(dayKey);
    if (!parts) continue;
    const ms = Date.UTC(parts.year, parts.month - 1, parts.day);
    const val = rowTokens(item);
    const prev = rowsMap.get(dayKey);
    const mergedVal = (prev?.tokens || 0) + val;
    rowsMap.set(dayKey, {
      day: dayKey,
      ms,
      tokens: mergedVal,
      requests: (prev?.requests || 0) + (Number(item.requests) || 0),
      usd: (prev?.usd || 0) + (Number(item.usd) || 0),
    });
    if (mergedVal > peak) peak = mergedVal;
    if (ms < minDayMs) minDayMs = ms;
    if (ms > maxDayMs) maxDayMs = ms;
  }

  if (!rowsMap.size || !Number.isFinite(minDayMs) || !Number.isFinite(maxDayMs)) {
    return { svg: '', cells: [] };
  }

  // Cap display to latest 366 days if range is multi-year so cells remain crisp
  const maxSpanStart = maxDayMs - 364 * DAY_MS;
  const startMs = Math.max(minDayMs, maxSpanStart);
  const startDate = new Date(startMs);
  const startDow = (startDate.getUTCDay() + 6) % 7; // Monday = 0
  const gridStartMs = startMs - startDow * DAY_MS;
  const totalDays = Math.floor((maxDayMs - gridStartMs) / DAY_MS) + 1;
  const weeks = Math.max(1, Math.ceil(totalDays / 7));

  const cell = 13;
  const gap = 3;
  const step = cell + gap;
  const leftPad = 32;
  const topPad = 20;
  const width = leftPad + weeks * step + 8;
  const height = topPad + 7 * step + 6;
  const font = SVG_FONT_SANS;
  const selectedDay = options.selectedDay || null;
  const locale = options.locale || 'en';
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';

  const months = isZh
    ? ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']
    : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthLabels = [];
  let lastMonth = -1;
  let lastMonthX = -Infinity;
  const cells = [];

  for (let i = 0; i < totalDays; i += 1) {
    const ms = gridStartMs + i * DAY_MS;
    if (ms < startMs || ms > maxDayMs) continue;
    const d = new Date(ms);
    const dayKey = d.toISOString().slice(0, 10);
    const week = Math.floor(i / 7);
    const dow = i % 7;
    const x = leftPad + week * step;
    const y = topPad + dow * step;

    if (dow === 0 && d.getUTCMonth() !== lastMonth) {
      lastMonth = d.getUTCMonth();
      if (x - lastMonthX >= 26) {
        monthLabels.push(`<text x="${x}" y="12" fill="var(--text-muted)" font-family="${font}" font-size="10">${months[lastMonth]}</text>`);
        lastMonthX = x;
      }
    }

    const rec = rowsMap.get(dayKey);
    const val = rec?.tokens || 0;
    const level = val > 0 && peak > 0 ? Math.min(4, Math.max(1, Math.ceil(4 * Math.sqrt(val / peak)))) : 0;
    const fill = `var(--heat-${level})`;
    const isSel = selectedDay === dayKey;
    const title = `${dayKey} · ${formatCompactTokens(val)} tokens${rec?.usd ? ` · ${formatUsd(rec.usd)}` : ''}`;

    cells.push({ day: dayKey, tokens: val, level, x, y });
    monthLabels.push(
      `<rect class="calendar-cell${isSel ? ' is-selected' : ''}" data-day="${dayKey}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.5" fill="${fill}"><title>${escapeHtml(title)}</title></rect>`
    );
  }

  const dowTexts = locale === 'zh-TW'
    ? ['週一', '週三', '週五']
    : (locale === 'zh-CN' ? ['周一', '周三', '周五'] : ['Mon', 'Wed', 'Fri']);

  const dowLabels = [
    { row: 0, text: dowTexts[0] },
    { row: 2, text: dowTexts[1] },
    { row: 4, text: dowTexts[2] },
  ].map((d) =>
    `<text x="${leftPad - 6}" y="${topPad + d.row * step + 10}" text-anchor="end" fill="var(--text-muted)" font-family="${font}" font-size="9.5">${d.text}</text>`
  ).join('');

  const svg = [
    `<svg class="calendar-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Activity Calendar">`,
    dowLabels,
    monthLabels.join(''),
    `</svg>`,
  ].join('');

  return { svg, cells };
}

export function renderCalendarHeatmap(container, calendarRows, options = {}) {
  const { t = (k) => k, onSelectDay = () => {} } = options;
  const { svg, cells } = buildCalendarHeatmapSvg(calendarRows, options);
  if (!cells.length) {
    renderEmptyPanelState(container, t, { ...options, padding: '18px 12px' });
    return;
  }

  container.innerHTML = `<div class="calendar-svg-wrap">${svg}</div>`;
  container.querySelectorAll('.calendar-cell').forEach((cell) => {
    cell.addEventListener('click', () => {
      onSelectDay(cell.dataset.day);
    });
  });
}
