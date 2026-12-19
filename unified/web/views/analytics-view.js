// Analytics View — Deep Multi-Harness Drill-Down, Charts, Calendar Heatmap & Sortable Tables

import {
  escapeHtml,
  formatCompactTokens,
  formatDurationMs,
  formatInteger,
  formatPercent,
  formatRate,
  formatTimestamp,
  formatUsd,
  localIsoDate,
  shiftLocalIsoDate,
} from '../format.js';
import {
  renderCalendarHeatmap,
  renderHarnessShare,
  renderModelBars,
} from '../charts/breakdown-charts.js';

const HARNESS_CHIPS = [
  { id: 'codex', label: 'Codex (GPT)', color: 'var(--color-gpt)', soft: 'var(--color-gpt-soft)' },
  { id: 'claude', label: 'Claude Desktop', color: 'var(--color-claude)', soft: 'var(--color-claude-soft)' },
  { id: 'antigravity', label: 'Antigravity (Gemini)', color: 'var(--color-gemini)', soft: 'var(--color-gemini-soft)' },
];

const TABLE_TABS = ['sessions', 'models', 'projects', 'dates'];
const ANALYTICS_DATE_PRESETS = ['all', '7d', '30d', '90d'];

export function formatActiveDateFilter(from, to) {
  const f = typeof from === 'string' ? from.trim() : '';
  const u = typeof to === 'string' ? to.trim() : '';
  if (f && u) return f === u ? f : `${f} – ${u}`;
  if (f) return `≥ ${f}`;
  if (u) return `≤ ${u}`;
  return '';
}

export function resolveAnalyticsDatePresetRange(preset, now = new Date()) {
  const today = localIsoDate(now);
  if (preset === '7d') return { from: shiftLocalIsoDate(today, -6), to: today };
  if (preset === '30d') return { from: shiftLocalIsoDate(today, -29), to: today };
  if (preset === '90d') return { from: shiftLocalIsoDate(today, -89), to: today };
  return { from: '', to: '' };
}

export function detectActiveAnalyticsDatePreset(from, to, now = new Date()) {
  const f = typeof from === 'string' ? from.trim() : '';
  const u = typeof to === 'string' ? to.trim() : '';
  if (!f && !u) return 'all';
  for (const preset of ['7d', '30d', '90d']) {
    const target = resolveAnalyticsDatePresetRange(preset, now);
    if (f === target.from && u === target.to) return preset;
  }
  return null;
}

function harnessBadgeHtml(harnessId) {
  const map = {
    codex: { text: 'Codex', color: 'var(--color-gpt)', bg: 'var(--color-gpt-soft)' },
    gpt: { text: 'Codex', color: 'var(--color-gpt)', bg: 'var(--color-gpt-soft)' },
    claude: { text: 'Claude', color: 'var(--color-claude)', bg: 'var(--color-claude-soft)' },
    antigravity: { text: 'Antigravity', color: 'var(--color-gemini)', bg: 'var(--color-gemini-soft)' },
    gemini: { text: 'Antigravity', color: 'var(--color-gemini)', bg: 'var(--color-gemini-soft)' },
  };
  const m = map[harnessId] || { text: harnessId || '—', color: 'var(--text-secondary)', bg: 'var(--border-subtle)' };
  return `<span class="harness-pill" style="color:${m.color};background:${m.bg};border-color:color-mix(in srgb, ${m.color} 28%, transparent)"><span class="chip-dot" style="background:${m.color}"></span>${escapeHtml(m.text)}</span>`;
}

function resolveRowField(row, keys, fallback = null) {
  for (const k of keys) {
    if (row && row[k] !== undefined && row[k] !== null) return row[k];
  }
  return fallback;
}

function getMetricValue(row, col) {
  switch (col) {
    case 'tokens': return Number(resolveRowField(row, ['totalTokens', 'tokens'], 0)) || 0;
    case 'input': return Number(resolveRowField(row, ['inputTokens', 'input'], 0)) || 0;
    case 'output': return Number(resolveRowField(row, ['outputTokens', 'output'], 0)) || 0;
    case 'requests': return Number(resolveRowField(row, ['requests', 'turns'], 0)) || 0;
    case 'sessions': return Number(resolveRowField(row, ['sessions', 'sessionCount'], 0)) || 0;
    case 'cacheHit': {
      const direct = resolveRowField(row, ['cacheHit', 'hitRate']);
      if (direct !== null) return Number(direct);
      const inp = Number(resolveRowField(row, ['inputTokens', 'input'], 0));
      const cached = Number(resolveRowField(row, ['cachedInputTokens', 'cached'], 0));
      return inp > 0 ? cached / inp : null;
    }
    case 'genSpeed': {
      const direct = resolveRowField(row, ['genSpeed', 'tokensPerSecond']);
      if (direct !== null) return Number(direct);
      const ms = Number(row?.generationMs || 0);
      const gen = Number(row?.generatedTokens || 0);
      return ms > 0 ? (gen * 1000) / ms : null;
    }
    case 'ttft': {
      const direct = resolveRowField(row, ['avgTtftMs', 'avgFirstTokenMs', 'ttftMs']);
      if (direct !== null) return Number(direct);
      const cnt = Number(row?.firstTokenCount || 0);
      return cnt > 0 ? Number(row.firstTokenMs || 0) / cnt : null;
    }
    case 'usd': return Number(resolveRowField(row, ['usd', 'costUsd'], 0)) || 0;
    case 'lastActivityAt': return resolveRowField(row, ['lastActivityAt', 'day', 'date'], '');
    default: return resolveRowField(row, [col], '');
  }
}

function sortRows(rows, sortKey, dir) {
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = getMetricValue(a, sortKey);
    const vb = getMetricValue(b, sortKey);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * factor;
    return String(va).localeCompare(String(vb)) * factor;
  });
}

let searchDebounceTimer = null;

export function renderAnalyticsView(container, ctx) {
  const {
    state,
    t,
    locale,
    onUpdateFilters,
    onResetFilters,
    onChangeTab,
    onChangeSort,
    onChangePage,
    onStepBack,
    onExportCsv,
    onRetry,
  } = ctx;

  const { analytics, analyticsLoading, analyticsError, analyticsQuery, canStepBack } = state;

  if (analyticsError && !analytics) {
    container.innerHTML = `
      <section class="analytics-page">
        <div class="card empty-state">
          <div class="empty-state-title">${escapeHtml(t('errors.loadFailed'))}</div>
          <div class="empty-state-desc">${escapeHtml(analyticsError)}</div>
          <button type="button" class="btn btn-primary" id="an-retry">${escapeHtml(t('actions.retry'))}</button>
        </div>
      </section>
    `;
    container.querySelector('#an-retry')?.addEventListener('click', onRetry);
    return;
  }

  const data = analytics || {
    totals: {},
    byHarness: [],
    byModel: [],
    byProject: [],
    byDate: [],
    calendar: [],
    sessions: { items: [], total: 0, page: 1, pageSize: 25 },
  };

  const totals = data.totals || {};
  const totalTokens = getMetricValue(totals, 'tokens');
  const totalUsd = getMetricValue(totals, 'usd');
  const cacheHit = getMetricValue(totals, 'cacheHit');
  const avgGenSpeed = getMetricValue(totals, 'genSpeed');
  const avgTtft = getMetricValue(totals, 'ttft');
  const totalSessions = Number(totals.sessions ?? totals.sessionCount ?? data.sessions?.total ?? 0);
  const totalReqs = Number(totals.requests ?? 0);
  const costPartial = totals.costComplete === false;

  const activeHarnesses = new Set(analyticsQuery.harnesses || []);
  const rawFacetModels = Array.isArray(data.facets?.models) && data.facets.models.length
    ? data.facets.models
    : (Array.isArray(data.byModel) ? data.byModel : []);
  const modelOptions = [...new Set(rawFacetModels.map((m) => m.model || m.modelLabel).filter(Boolean))];
  const rawFacetProjects = Array.isArray(data.facets?.projects) && data.facets.projects.length
    ? data.facets.projects
    : (Array.isArray(data.byProject) ? data.byProject : []);
  const projectOptions = rawFacetProjects.map((p) => ({
    key: p.projectKey || p.key || p.projectName,
    label: p.projectName || p.name || t('analytics.table.noProject'),
  })).filter((p) => p.key);

  // Ensure currently selected filter values stay present in select options
  if (analyticsQuery.model && !modelOptions.includes(analyticsQuery.model)) {
    modelOptions.unshift(analyticsQuery.model);
  }
  if (analyticsQuery.project && !projectOptions.some((p) => p.key === analyticsQuery.project)) {
    projectOptions.unshift({ key: analyticsQuery.project, label: analyticsQuery.project });
  }

  const selectedDay = analyticsQuery.from && analyticsQuery.from === analyticsQuery.to
    ? analyticsQuery.from
    : null;
  const activeDateFilterLabel = formatActiveDateFilter(analyticsQuery.from, analyticsQuery.to);
  const hasDateFilter = Boolean(activeDateFilterLabel);
  const activeDatePreset = detectActiveAnalyticsDatePreset(analyticsQuery.from, analyticsQuery.to);

  const activeTab = analyticsQuery.tab || 'sessions';
  const sortKey = analyticsQuery.sort || 'tokens';
  const sortDir = analyticsQuery.dir || 'desc';
  const pageSize = analyticsQuery.pageSize || 25;

  // Build table columns & rows according to active tab
  let columns = [];
  let rows = [];
  let totalRowCount = 0;
  let currentPage = analyticsQuery.page || 1;
  let serverPaginated = false;

  if (activeTab === 'sessions') {
    serverPaginated = true;
    const sess = data.sessions || { items: [], total: 0, page: 1, pageSize };
    rows = Array.isArray(sess.items) ? sess.items : [];
    totalRowCount = Number(sess.total ?? rows.length);
    currentPage = Number(sess.page ?? currentPage);
    columns = [
      { key: 'harness', label: t('analytics.col.harness'), sortable: false },
      { key: 'sessionTitle', label: t('analytics.col.session'), sortable: false },
      { key: 'model', label: t('analytics.col.model'), sortable: false },
      { key: 'projectName', label: t('analytics.col.project'), sortable: false },
      { key: 'requests', label: t('analytics.col.requests'), num: true, sortable: true },
      { key: 'tokens', label: t('analytics.col.tokens'), num: true, sortable: true },
      { key: 'cacheHit', label: t('analytics.col.cacheHit'), num: true, sortable: true },
      { key: 'genSpeed', label: t('analytics.col.genSpeed'), num: true, sortable: true },
      { key: 'ttft', label: t('analytics.col.ttft'), num: true, sortable: false },
      { key: 'usd', label: t('analytics.col.cost'), num: true, sortable: true },
      { key: 'lastActivityAt', label: t('analytics.col.lastActive'), num: true, sortable: true },
    ];
  } else if (activeTab === 'models') {
    const sorted = sortRows(Array.isArray(data.byModel) ? data.byModel : [], sortKey, sortDir);
    totalRowCount = sorted.length;
    const start = (currentPage - 1) * pageSize;
    rows = sorted.slice(start, start + pageSize);
    columns = [
      { key: 'harness', label: t('analytics.col.harness'), sortable: false },
      { key: 'model', label: t('analytics.col.model'), sortable: false },
      { key: 'requests', label: t('analytics.col.requests'), num: true, sortable: true },
      { key: 'input', label: t('analytics.col.input'), num: true, sortable: true },
      { key: 'output', label: t('analytics.col.output'), num: true, sortable: true },
      { key: 'tokens', label: t('analytics.col.tokens'), num: true, sortable: true },
      { key: 'cacheHit', label: t('analytics.col.cacheHit'), num: true, sortable: true },
      { key: 'genSpeed', label: t('analytics.col.genSpeed'), num: true, sortable: true },
      { key: 'usd', label: t('analytics.col.cost'), num: true, sortable: true },
    ];
  } else if (activeTab === 'projects') {
    const sorted = sortRows(Array.isArray(data.byProject) ? data.byProject : [], sortKey, sortDir);
    totalRowCount = sorted.length;
    const start = (currentPage - 1) * pageSize;
    rows = sorted.slice(start, start + pageSize);
    columns = [
      { key: 'projectName', label: t('analytics.col.project'), sortable: false },
      { key: 'sessions', label: t('analytics.col.sessions'), num: true, sortable: true },
      { key: 'requests', label: t('analytics.col.requests'), num: true, sortable: true },
      { key: 'tokens', label: t('analytics.col.tokens'), num: true, sortable: true },
      { key: 'cacheHit', label: t('analytics.col.cacheHit'), num: true, sortable: true },
      { key: 'genSpeed', label: t('analytics.col.genSpeed'), num: true, sortable: true },
      { key: 'usd', label: t('analytics.col.cost'), num: true, sortable: true },
    ];
  } else {
    const sorted = sortRows(Array.isArray(data.byDate) ? data.byDate : [], sortKey, sortDir);
    totalRowCount = sorted.length;
    const start = (currentPage - 1) * pageSize;
    rows = sorted.slice(start, start + pageSize);
    columns = [
      { key: 'day', label: t('analytics.col.date'), sortable: true },
      { key: 'requests', label: t('analytics.col.requests'), num: true, sortable: true },
      { key: 'input', label: t('analytics.col.input'), num: true, sortable: true },
      { key: 'output', label: t('analytics.col.output'), num: true, sortable: true },
      { key: 'tokens', label: t('analytics.col.tokens'), num: true, sortable: true },
      { key: 'cacheHit', label: t('analytics.col.cacheHit'), num: true, sortable: true },
      { key: 'genSpeed', label: t('analytics.col.genSpeed'), num: true, sortable: true },
      { key: 'usd', label: t('analytics.col.cost'), num: true, sortable: true },
    ];
  }

  const totalPages = Math.max(1, Math.ceil(totalRowCount / pageSize));
  if (!serverPaginated && currentPage > totalPages) currentPage = totalPages;

  function renderCell(row, col) {
    switch (col.key) {
      case 'harness':
        return harnessBadgeHtml(row.harness || row.platform);
      case 'sessionTitle': {
        const title = row.sessionTitle || row.title || row.sessionId || t('analytics.table.untitled');
        return `<span class="cell-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>`;
      }
      case 'model': {
        const model = Array.isArray(row.models) && row.models.length
          ? row.models.join(', ')
          : (row.modelLabel || row.label || row.model || '—');
        return `<span class="cell-title mono" style="max-width:200px;font-size:12px" title="${escapeHtml(model)}">${escapeHtml(model)}</span>`;
      }
      case 'projectName': {
        const name = row.projectName || row.name || t('analytics.table.noProject');
        return `<span class="cell-title" style="max-width:190px" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`;
      }
      case 'day':
        return `<span class="mono">${escapeHtml(row.day || row.date || '—')}</span>`;
      case 'requests':
      case 'sessions':
        return formatInteger(getMetricValue(row, col.key));
      case 'tokens':
      case 'input':
      case 'output':
        return formatCompactTokens(getMetricValue(row, col.key));
      case 'cacheHit':
        return formatPercent(getMetricValue(row, 'cacheHit'));
      case 'genSpeed': {
        const spd = getMetricValue(row, 'genSpeed');
        return spd !== null ? `${formatRate(spd)} tok/s` : '—';
      }
      case 'ttft':
        return formatDurationMs(getMetricValue(row, 'ttft'));
      case 'usd':
        return formatUsd(getMetricValue(row, 'usd'), { partial: row.costComplete === false });
      case 'lastActivityAt':
        return formatTimestamp(row.lastActivityAt || row.day, locale);
      default:
        return escapeHtml(row[col.key] ?? '—');
    }
  }

  const tableHeadHtml = columns.map((col) => {
    const isSorted = sortKey === col.key;
    const arrow = isSorted ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="${col.num ? 'is-num' : ''}${col.sortable ? ' is-sortable' : ''}" ${col.sortable ? `data-sort="${col.key}"` : ''}>${escapeHtml(col.label)}${arrow}</th>`;
  }).join('');

  const emptyTableContent = hasDateFilter
    ? `
      <div class="empty-inline-notice">
        <span>${escapeHtml(t('analytics.table.emptyDateFilter', { range: activeDateFilterLabel }))}</span>
        <button type="button" class="btn btn-sm" data-clear-date-filter>${escapeHtml(t('analytics.filter.clearDate'))}</button>
      </div>
    `
    : escapeHtml(t('analytics.table.empty'));

  const tableBodyHtml = rows.length
    ? rows.map((row) => `
        <tr>
          ${columns.map((col) => `<td class="${col.num ? 'is-num' : ''}">${renderCell(row, col)}</td>`).join('')}
        </tr>
      `).join('')
    : `<tr><td colspan="${columns.length}" style="text-align:center;padding:28px;color:var(--text-muted)">${emptyTableContent}</td></tr>`;

  const showDateEmptyBanner = hasDateFilter && !analyticsLoading && totalTokens <= 0 && rows.length === 0;

  const hasActiveFilters = activeHarnesses.size > 0
    || Boolean(analyticsQuery.model)
    || Boolean(analyticsQuery.project)
    || Boolean(analyticsQuery.from)
    || Boolean(analyticsQuery.to)
    || Boolean(analyticsQuery.search);

  container.innerHTML = `
    <section class="analytics-page" aria-busy="${analyticsLoading ? 'true' : 'false'}">
      <div class="card filter-bar">
        ${canStepBack ? `
          <button type="button" class="btn btn-sm" id="an-step-back" title="${escapeHtml(t('actions.backHint'))}">
            ← ${escapeHtml(t('actions.back'))}
          </button>
        ` : ''}
        <div class="filter-group" role="group" aria-label="${escapeHtml(t('analytics.filter.harnesses'))}">
          ${HARNESS_CHIPS.map((chip) => {
            const active = activeHarnesses.has(chip.id);
            return `
              <button type="button"
                class="filter-chip${active ? ' is-active' : ''}"
                data-harness-chip="${chip.id}"
                style="--chip-color:${chip.color};--chip-bg:${chip.soft}">
                <span class="chip-dot" style="background:${chip.color}"></span>
                <span>${escapeHtml(chip.label)}</span>
              </button>
            `;
          }).join('')}
        </div>

        <select class="select" id="an-model" aria-label="${escapeHtml(t('analytics.col.model'))}">
          <option value="">${escapeHtml(t('analytics.filter.allModels'))}</option>
          ${modelOptions.map((m) => `<option value="${escapeHtml(m)}"${analyticsQuery.model === m ? ' selected' : ''}>${escapeHtml(m)}</option>`).join('')}
        </select>

        <select class="select" id="an-project" aria-label="${escapeHtml(t('analytics.col.project'))}">
          <option value="">${escapeHtml(t('analytics.filter.allProjects'))}</option>
          ${projectOptions.map((p) => `<option value="${escapeHtml(p.key)}"${analyticsQuery.project === p.key ? ' selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}
        </select>

        <div class="pill-group" role="group" aria-label="Date range presets">
          ${ANALYTICS_DATE_PRESETS.map((preset) => `
            <button type="button"
              class="pill-btn${activeDatePreset === preset ? ' is-active' : ''}"
              data-an-date-preset="${preset}">
              ${escapeHtml(t(`range.${preset}`))}
            </button>
          `).join('')}
        </div>

        <div class="custom-date-inputs">
          <input type="date" class="input" id="an-from" value="${escapeHtml(analyticsQuery.from || '')}" aria-label="${escapeHtml(t('range.from'))}">
          <span style="color:var(--text-muted)">–</span>
          <input type="date" class="input" id="an-to" value="${escapeHtml(analyticsQuery.to || '')}" aria-label="${escapeHtml(t('range.to'))}">
        </div>

        <input type="search" class="input" id="an-search" style="min-width:190px;flex:1"
          placeholder="${escapeHtml(t('analytics.filter.searchPlaceholder'))}"
          value="${escapeHtml(analyticsQuery.search || '')}">

        <label class="toggle-label">
          <input type="checkbox" id="an-merge-subagents"${analyticsQuery.mergeSubagents ? ' checked' : ''}>
          <span>${escapeHtml(t('analytics.filter.mergeSubagents'))}</span>
        </label>

        ${selectedDay ? `
          <button type="button" class="status-badge is-warn is-interactive" id="an-clear-day"
            title="${escapeHtml(t('analytics.filter.clearDateHint'))}"
            aria-label="${escapeHtml(t('analytics.filter.selectedDay', { day: selectedDay }))} — ${escapeHtml(t('analytics.filter.clearDate'))}">
            <span>${escapeHtml(t('analytics.filter.selectedDay', { day: selectedDay }))}</span>
            <span class="badge-dismiss" aria-hidden="true">×</span>
          </button>
        ` : ''}
        ${hasActiveFilters ? `<button type="button" class="btn btn-sm" id="an-clear">${escapeHtml(t('actions.clearFilters'))}</button>` : ''}
        <button type="button" class="btn btn-sm btn-primary" id="an-export-csv">${escapeHtml(t('analytics.action.exportCsv'))}</button>
      </div>

      ${showDateEmptyBanner ? `
        <div class="card date-filter-empty-banner" role="status">
          <span>${escapeHtml(t('analytics.table.emptyDateFilter', { range: activeDateFilterLabel }))}</span>
          <button type="button" class="btn btn-sm btn-primary" data-clear-date-filter>${escapeHtml(t('analytics.filter.clearDate'))}</button>
        </div>
      ` : ''}

      <div class="analytics-kpi-grid">
        <article class="card mini-kpi">
          <span class="mini-kpi-label">${escapeHtml(t('analytics.kpi.totalTokens'))}</span>
          <span class="mini-kpi-value">${escapeHtml(formatCompactTokens(totalTokens))}</span>
          <span class="mini-kpi-sub">${escapeHtml(formatInteger(totalTokens))}</span>
        </article>
        <article class="card mini-kpi">
          <span class="mini-kpi-label">${escapeHtml(t('analytics.kpi.estUsd'))}</span>
          <span class="mini-kpi-value">${escapeHtml(formatUsd(totalUsd, { partial: costPartial }))}</span>
          <span class="mini-kpi-sub">${escapeHtml(totals.cacheSavingsUsd > 0 ? t('analytics.kpi.subCacheSaved', { amount: formatUsd(totals.cacheSavingsUsd) }) : t('analytics.kpi.subApiEquiv'))}</span>
        </article>
        <article class="card mini-kpi">
          <span class="mini-kpi-label">${escapeHtml(t('analytics.kpi.cacheHit'))}</span>
          <span class="mini-kpi-value">${escapeHtml(formatPercent(cacheHit))}</span>
          <span class="mini-kpi-sub">${escapeHtml(t('analytics.kpi.subCached', { n: formatCompactTokens(totals.cachedInputTokens ?? 0) }))}</span>
        </article>
        <article class="card mini-kpi">
          <span class="mini-kpi-label">${escapeHtml(t('analytics.kpi.avgGenSpeed'))}</span>
          <span class="mini-kpi-value">${avgGenSpeed !== null ? `${escapeHtml(formatRate(avgGenSpeed))} tok/s` : '—'}</span>
          <span class="mini-kpi-sub">${escapeHtml(t('analytics.kpi.subGenSpeed'))}</span>
        </article>
        <article class="card mini-kpi">
          <span class="mini-kpi-label">${escapeHtml(t('analytics.kpi.avgTtft'))}</span>
          <span class="mini-kpi-value">${escapeHtml(formatDurationMs(avgTtft))}</span>
          <span class="mini-kpi-sub">${escapeHtml(t('analytics.kpi.subFirstToken'))}</span>
        </article>
        <article class="card mini-kpi">
          <span class="mini-kpi-label">${escapeHtml(t('analytics.kpi.sessions'))}</span>
          <span class="mini-kpi-value">${escapeHtml(formatInteger(totalSessions))}</span>
          <span class="mini-kpi-sub">${escapeHtml(t('analytics.kpi.subReqs', { n: formatInteger(totalReqs) }))}</span>
        </article>
      </div>

      <div class="analytics-charts-grid">
        <section class="card panel-card">
          <div class="panel-header">
            <h2 class="panel-title">${escapeHtml(t('analytics.charts.harnessShare'))}</h2>
          </div>
          <div id="an-harness-share"></div>
        </section>

        <section class="card panel-card">
          <div class="panel-header">
            <h2 class="panel-title">${escapeHtml(t('analytics.charts.topModels'))}</h2>
          </div>
          <div id="an-model-bars"></div>
        </section>
      </div>

      <section class="card calendar-panel">
        <div class="panel-header">
          <h2 class="panel-title">${escapeHtml(t('analytics.charts.calendar'))}</h2>
          <div class="calendar-legend">
            <span>${escapeHtml(t('analytics.charts.calendarHint'))}</span>
            <span>·</span>
            <span>${escapeHtml(t('analytics.charts.less'))}</span>
            <span class="heat-swatch" style="background:var(--heat-0)"></span>
            <span class="heat-swatch" style="background:var(--heat-1)"></span>
            <span class="heat-swatch" style="background:var(--heat-2)"></span>
            <span class="heat-swatch" style="background:var(--heat-3)"></span>
            <span class="heat-swatch" style="background:var(--heat-4)"></span>
            <span>${escapeHtml(t('analytics.charts.more'))}</span>
          </div>
        </div>
        <div id="an-calendar-mount"></div>
      </section>

      <section class="card table-card">
        <div class="table-toolbar">
          <div class="pill-group" role="tablist">
            ${TABLE_TABS.map((tab) => `
              <button type="button" role="tab" aria-selected="${activeTab === tab ? 'true' : 'false'}"
                class="pill-btn${activeTab === tab ? ' is-active' : ''}" data-table-tab="${tab}">
                ${escapeHtml(t(`analytics.tabs.${tab}`))}
              </button>
            `).join('')}
          </div>
          <div class="table-page-summary">
            ${escapeHtml(t('analytics.table.pageInfo', { page: currentPage, pages: totalPages, total: formatInteger(totalRowCount) }))}
          </div>
        </div>

        <div class="table-scroll">
          <table class="data-table">
            <thead><tr>${tableHeadHtml}</tr></thead>
            <tbody>${tableBodyHtml}</tbody>
          </table>
        </div>

        <div class="table-pagination">
          <span>${escapeHtml(t('analytics.table.pageInfo', { page: currentPage, pages: totalPages, total: formatInteger(totalRowCount) }))}</span>
          <div class="controls-cluster">
            <button type="button" class="btn btn-sm" id="an-page-prev"${currentPage <= 1 ? ' disabled' : ''}>${escapeHtml(t('analytics.table.prev'))}</button>
            <button type="button" class="btn btn-sm" id="an-page-next"${currentPage >= totalPages ? ' disabled' : ''}>${escapeHtml(t('analytics.table.next'))}</button>
          </div>
        </div>
      </section>
    </section>
  `;

  const clearDateFilter = () => onUpdateFilters({ from: '', to: '', page: 1 });

  // Render SVG breakdown charts
  const shareMount = container.querySelector('#an-harness-share');
  if (shareMount) {
    renderHarnessShare(shareMount, data.byHarness, {
      t,
      locale,
      activeDateFilter: activeDateFilterLabel,
      onClearDateFilter: clearDateFilter,
    });
  }

  const barsMount = container.querySelector('#an-model-bars');
  if (barsMount) {
    renderModelBars(barsMount, data.byModel, {
      t,
      locale,
      activeDateFilter: activeDateFilterLabel,
      onClearDateFilter: clearDateFilter,
    });
  }

  const calMount = container.querySelector('#an-calendar-mount');
  if (calMount) {
    renderCalendarHeatmap(calMount, data.calendar?.length ? data.calendar : data.byDate, {
      t,
      locale,
      selectedDay,
      activeDateFilter: activeDateFilterLabel,
      onClearDateFilter: clearDateFilter,
      onSelectDay(day) {
        if (selectedDay === day) {
          clearDateFilter();
        } else {
          onUpdateFilters({ from: day, to: day, page: 1 });
        }
      },
    });
  }

  // Bind filter interactions
  container.querySelectorAll('[data-harness-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.harnessChip;
      const next = new Set(activeHarnesses);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      onUpdateFilters({ harnesses: [...next], page: 1 });
    });
  });

  container.querySelector('#an-model')?.addEventListener('change', (ev) => {
    onUpdateFilters({ model: ev.target.value, page: 1 });
  });

  container.querySelector('#an-project')?.addEventListener('change', (ev) => {
    onUpdateFilters({ project: ev.target.value, page: 1 });
  });

  container.querySelector('#an-from')?.addEventListener('change', (ev) => {
    onUpdateFilters({ from: ev.target.value, page: 1 });
  });

  container.querySelector('#an-to')?.addEventListener('change', (ev) => {
    onUpdateFilters({ to: ev.target.value, page: 1 });
  });

  container.querySelector('#an-search')?.addEventListener('input', (ev) => {
    const val = ev.target.value;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      onUpdateFilters({ search: val, page: 1 }, { replace: true });
    }, 260);
  });

  container.querySelector('#an-merge-subagents')?.addEventListener('change', (ev) => {
    onUpdateFilters({ mergeSubagents: Boolean(ev.target.checked), page: 1 });
  });

  container.querySelectorAll('[data-an-date-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const range = resolveAnalyticsDatePresetRange(btn.dataset.anDatePreset);
      onUpdateFilters({ from: range.from, to: range.to, page: 1 });
    });
  });

  container.querySelector('#an-step-back')?.addEventListener('click', () => {
    if (typeof onStepBack === 'function') onStepBack();
  });

  container.querySelector('#an-clear-day')?.addEventListener('click', clearDateFilter);
  container.querySelectorAll('[data-clear-date-filter]').forEach((btn) => {
    btn.addEventListener('click', clearDateFilter);
  });
  container.querySelector('#an-clear')?.addEventListener('click', onResetFilters);
  container.querySelector('#an-export-csv')?.addEventListener('click', onExportCsv);

  container.querySelectorAll('[data-table-tab]').forEach((btn) => {
    btn.addEventListener('click', () => onChangeTab(btn.dataset.tableTab));
  });

  container.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => onChangeSort(th.dataset.sort));
  });

  container.querySelector('#an-page-prev')?.addEventListener('click', () => {
    if (currentPage > 1) onChangePage(currentPage - 1);
  });
  container.querySelector('#an-page-next')?.addEventListener('click', () => {
    if (currentPage < totalPages) onChangePage(currentPage + 1);
  });
}
