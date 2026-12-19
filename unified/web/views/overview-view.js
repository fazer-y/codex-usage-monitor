// Overview View — "Token Rate / wrapped YYYY" matching the reference image aesthetic

import {
  escapeHtml,
  formatCompactTokens,
  formatInteger,
  formatMetricValue,
  formatPercent,
  formatQuotaPercent,
  formatUsd,
  localIsoDate,
  shiftLocalIsoDate,
} from '../format.js';
import {
  exportOverviewPng,
  exportOverviewSvg,
  formatLocalizedDateRange,
  formatLocalizedPeakSubtitle,
  formatLocalizedThroughLabel,
  peakKickerKey,
  renderTokenRateChart,
  resolveEffectiveAxisMode,
} from '../charts/token-rate-chart.js';

const TIMEFRAMES = ['7d', '30d', '90d', 'wrapped', 'all', 'custom'];
const METRICS = ['dailyRate', 'genSpeed', 'dailyTokens', 'dailyUsd'];
const SMOOTHINGS = ['weighted3d', 'raw', 'weighted7d'];
const SCALES = ['sqrt', 'linear'];
const AXIS_MODES = ['active', 'calendar'];

export function resolveTimeframeDates(timeframe, customFrom, customTo, now = new Date()) {
  const today = localIsoDate(now);
  if (timeframe === '7d') return { from: shiftLocalIsoDate(today, -6), to: today };
  if (timeframe === '30d') return { from: shiftLocalIsoDate(today, -29), to: today };
  if (timeframe === '90d') return { from: shiftLocalIsoDate(today, -89), to: today };
  if (timeframe === 'wrapped') {
    const year = now.getFullYear();
    return { from: `${year}-01-01`, to: today };
  }
  if (timeframe === 'custom') {
    return { from: customFrom || '', to: customTo || '' };
  }
  return { from: '', to: '' }; // 'all' -> server spans entire recorded range
}

function extractQuotaPair(q) {
  if (!q || typeof q !== 'object') return null;
  const u = q.u && typeof q.u === 'object' ? q.u : q;
  const fh = q.fiveHour ?? q.fiveHourPct ?? u.fh ?? null;
  const sd = q.sevenDay ?? q.sevenDayPct ?? u.sd ?? null;
  if (fh === null && sd === null) return null;
  return { fh, sd };
}

function extractClaudeQuotaSummary(harnesses) {
  if (!Array.isArray(harnesses)) return null;
  const claude = harnesses.find((h) => h.id === 'claude');
  return extractQuotaPair(claude?.liveSnapshot?.quota);
}

export function formatPlatformQuotaMeta(quota, t) {
  const pair = extractQuotaPair(quota);
  if (!pair) return '';
  const hasFh = pair.fh !== null && pair.fh !== undefined && Number.isFinite(Number(pair.fh));
  const hasSd = pair.sd !== null && pair.sd !== undefined && Number.isFinite(Number(pair.sd));
  if (hasFh && hasSd) {
    return t('overview.platform.quota', {
      fh: formatQuotaPercent(pair.fh),
      sd: formatQuotaPercent(pair.sd),
    });
  }
  if (hasFh) {
    return t('overview.platform.quota5h', { pct: formatQuotaPercent(pair.fh) });
  }
  if (hasSd) {
    return t('overview.platform.quota7d', { pct: formatQuotaPercent(pair.sd) });
  }
  return '';
}

export function renderOverviewView(container, ctx) {
  const {
    state,
    t,
    locale,
    theme,
    onUpdateQuery,
    onToggleSeries,
    onDrillHarness,
    onExportCsv,
    onRetry,
    onToast,
  } = ctx;

  const { overview, overviewLoading, overviewError, overviewQuery, hiddenSeries, harnesses } = state;

  if (overviewError && !overview) {
    container.innerHTML = `
      <section class="overview-page">
        <div class="card empty-state">
          <div class="empty-state-title">${escapeHtml(t('errors.loadFailed'))}</div>
          <div class="empty-state-desc">${escapeHtml(overviewError)}</div>
          <button type="button" class="btn btn-primary" id="overview-retry">${escapeHtml(t('actions.retry'))}</button>
        </div>
      </section>
    `;
    container.querySelector('#overview-retry')?.addEventListener('click', onRetry);
    return;
  }

  const series = overview || {
    wrappedYear: new Date().getFullYear(),
    throughLabel: '—',
    metric: overviewQuery.metric,
    smoothing: overviewQuery.smoothing,
    scale: overviewQuery.scale,
    range: { from: '', to: '', days: 0, activeDays: 0, partialDays: 0, missingDays: 0 },
    kpis: { peak: null, totalTokens: 0, totalUsd: 0 },
    platforms: {
      gpt: { label: 'GPT', harness: 'codex', color: '#10a37f', tokens: 0, usd: 0, sessions: 0, cacheHit: null },
      claude: { label: 'Claude', harness: 'claude', color: '#d97757', tokens: 0, usd: 0, sessions: 0, cacheHit: null },
      gemini: { label: 'Gemini', harness: 'antigravity', color: '#4e7cf6', tokens: 0, usd: 0, sessions: 0, cacheHit: null },
    },
    yAxis: { max: 1000, ticks: [0, 500, 1000] },
    points: [],
  };

  const metric = overviewQuery.metric || series.metric || 'dailyRate';
  const smoothing = overviewQuery.smoothing || series.smoothing || 'weighted3d';
  const scale = overviewQuery.scale || series.scale || 'sqrt';
  const axisMode = overviewQuery.axisMode || 'auto';
  const effectiveAxisMode = resolveEffectiveAxisMode(series, axisMode);
  const wrappedYear = series.wrappedYear || new Date().getFullYear();

  const rangeText = formatLocalizedDateRange(series.range?.from, series.range?.to, locale);
  const daysText = t('overview.kpi.daysCount', { n: formatInteger(series.range?.days ?? 0) });
  const peak = series.kpis?.peak;
  const peakSubText = formatLocalizedPeakSubtitle(peak, smoothing, locale, t);
  const peakValueText = peak && Number.isFinite(Number(peak.value))
    ? formatMetricValue(peak.value, metric)
    : '—';
  const totalTokensText = formatCompactTokens(series.kpis?.totalTokens ?? 0);
  const throughText = formatLocalizedThroughLabel(series.throughLabel, series.generatedAt, locale);

  const claudeQuota = extractClaudeQuotaSummary(harnesses);

  const platformDefs = [
    {
      key: 'gpt',
      harness: 'codex',
      kicker: t('overview.platform.gpt'),
      color: 'var(--color-gpt)',
      data: series.platforms?.gpt || {},
    },
    {
      key: 'claude',
      harness: 'claude',
      kicker: t('overview.platform.claude'),
      color: 'var(--color-claude)',
      data: series.platforms?.claude || {},
      quota: claudeQuota,
    },
    {
      key: 'gemini',
      harness: 'antigravity',
      kicker: t('overview.platform.gemini'),
      color: 'var(--color-gemini)',
      data: series.platforms?.gemini || {},
    },
  ];

  const platformCardsHtml = platformDefs.map((p) => {
    const tokens = Number(p.data.tokens ?? 0);
    const metaParts = [];
    if (p.data.sessions > 0) {
      metaParts.push(t('overview.platform.sessions', { n: formatInteger(p.data.sessions) }));
    }
    if (p.data.cacheHit !== null && p.data.cacheHit !== undefined) {
      metaParts.push(t('overview.platform.cacheHit', { pct: formatPercent(p.data.cacheHit) }));
    }
    if (p.data.usd > 0) {
      metaParts.push(formatUsd(p.data.usd));
    }
    const quotaText = formatPlatformQuotaMeta(p.data.quota || p.quota, t);
    if (quotaText) {
      metaParts.push(quotaText);
    }
    if (metaParts.length === 0) {
      metaParts.push(t('overview.platform.drillHint'));
    }

    return `
      <button type="button"
        class="platform-card${tokens <= 0 ? ' is-inactive' : ''}"
        data-drill-harness="${p.harness}"
        title="${escapeHtml(t('overview.platform.drillHint'))}">
        <span class="platform-accent-bar" style="background:${p.color}" aria-hidden="true"></span>
        <span class="platform-card-kicker" style="text-transform:none">${escapeHtml(p.kicker)}</span>
        <span class="platform-card-value">${escapeHtml(formatCompactTokens(tokens))}</span>
        <span class="platform-card-meta">
          ${metaParts.map((m, i) => `${i > 0 ? '<span style="opacity:0.45;margin:0 -4px" aria-hidden="true">·</span>' : ''}<span>${escapeHtml(m)}</span>`).join('')}
        </span>
      </button>
    `;
  }).join('');

  const customDateHtml = overviewQuery.timeframe === 'custom'
    ? `
      <div class="custom-date-inputs">
        <input type="date" class="input" id="ov-custom-from" value="${escapeHtml(overviewQuery.customFrom || '')}" aria-label="${escapeHtml(t('range.from'))}">
        <span style="color:var(--text-muted)">–</span>
        <input type="date" class="input" id="ov-custom-to" value="${escapeHtml(overviewQuery.customTo || '')}" aria-label="${escapeHtml(t('range.to'))}">
        <button type="button" class="btn btn-sm btn-primary" id="ov-custom-apply">${escapeHtml(t('actions.apply'))}</button>
      </div>
    `
    : '';

  container.innerHTML = `
    <section class="overview-page" aria-busy="${overviewLoading ? 'true' : 'false'}">
      <div class="overview-hero-header">
        <div class="overview-title-group">
          <svg class="overview-logo-bars" viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
            <rect x="2" y="15" width="8.5" height="19" rx="2.5" fill="var(--color-gpt)"/>
            <rect x="13.75" y="2" width="8.5" height="32" rx="2.5" fill="var(--color-claude)"/>
            <rect x="25.5" y="9" width="8.5" height="25" rx="2.5" fill="var(--color-gemini)"/>
          </svg>
          <h1 class="overview-title">Token Rate</h1>
        </div>
        <div class="wrapped-badge">
          <span>${escapeHtml(t('overview.wrappedPrefix'))}</span>
          <span class="wrapped-year">${escapeHtml(wrappedYear)}</span>
        </div>
      </div>

      <div class="overview-controls">
        <div class="controls-cluster">
          <div class="pill-group" role="group" aria-label="Timeframe">
            ${TIMEFRAMES.map((tf) => `
              <button type="button" class="pill-btn${overviewQuery.timeframe === tf ? ' is-active' : ''}" data-timeframe="${tf}">
                ${escapeHtml(t(`range.${tf}`))}
              </button>
            `).join('')}
          </div>
          ${customDateHtml}
        </div>

        <div class="controls-cluster">
          <select class="select input-mono" id="ov-metric" aria-label="Metric">
            ${METRICS.map((m) => `
              <option value="${m}"${metric === m ? ' selected' : ''}>${escapeHtml(t(`metric.${m}`))}</option>
            `).join('')}
          </select>

          <div class="pill-group" role="group" aria-label="Smoothing">
            ${SMOOTHINGS.map((s) => `
              <button type="button" class="pill-btn${smoothing === s ? ' is-active' : ''}" data-smoothing="${s}">
                ${escapeHtml(t(`smoothing.${s}`))}
              </button>
            `).join('')}
          </div>

          <div class="pill-group" role="group" aria-label="Y-axis scale">
            ${SCALES.map((sc) => `
              <button type="button" class="pill-btn${scale === sc ? ' is-active' : ''}" data-scale="${sc}">
                ${escapeHtml(t(`scale.${sc}`))}
              </button>
            `).join('')}
          </div>

          <div class="pill-group" role="group" aria-label="X-axis mode">
            ${AXIS_MODES.map((am) => `
              <button type="button" class="pill-btn${effectiveAxisMode === am ? ' is-active' : ''}" data-axis-mode="${am}">
                ${escapeHtml(t(`axis.${am}`))}
              </button>
            `).join('')}
          </div>

          <div class="pill-group" role="group" aria-label="Export">
            <button type="button" class="pill-btn" id="ov-export-png">${escapeHtml(t('actions.exportPng'))}</button>
            <button type="button" class="pill-btn" id="ov-export-svg">${escapeHtml(t('actions.exportSvg'))}</button>
            <button type="button" class="pill-btn" id="ov-export-csv">${escapeHtml(t('actions.exportCsv'))}</button>
          </div>
        </div>
      </div>

      <div class="kpi-hero-grid">
        <article class="kpi-hero-card">
          <div class="kpi-hero-kicker" style="text-transform:none">${escapeHtml(t('overview.kpi.dateRange'))}</div>
          <div class="kpi-hero-sub">${escapeHtml(rangeText)}</div>
          <div class="kpi-hero-value">${escapeHtml(daysText)}</div>
        </article>
        <article class="kpi-hero-card">
          <div class="kpi-hero-kicker" style="text-transform:none">${escapeHtml(t(peakKickerKey(metric)))}${metric === 'dailyRate' ? '<span style="font-weight:500;opacity:0.72;margin-left:5px">tokens/s</span>' : ''}</div>
          <div class="kpi-hero-sub">${escapeHtml(peakSubText)}</div>
          <div class="kpi-hero-value">${escapeHtml(peakValueText)}</div>
        </article>
        <article class="kpi-hero-card">
          <div class="kpi-hero-kicker" style="text-transform:none">${escapeHtml(t('overview.kpi.totalTokens'))}</div>
          <div class="kpi-hero-sub">${escapeHtml(t('overview.kpi.recordedUsage'))}</div>
          <div class="kpi-hero-value">${escapeHtml(totalTokensText)}</div>
        </article>
      </div>

      <div id="overview-chart-mount"></div>

      <div class="platform-cards-grid">
        ${platformCardsHtml}
      </div>

      <footer class="overview-through-footer">
        ${escapeHtml(t('overview.footer.localTime'))} &nbsp;·&nbsp; ${escapeHtml(t('overview.footer.through', { label: throughText }))}
      </footer>
    </section>
  `;

  const chartMount = container.querySelector('#overview-chart-mount');
  if (chartMount) {
    renderTokenRateChart(chartMount, series, {
      t,
      locale,
      theme,
      metric,
      smoothing,
      scale,
      axisMode,
      hiddenSeries,
      onToggleSeries,
    });
  }

  // Bind control events
  container.querySelectorAll('[data-timeframe]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tf = btn.dataset.timeframe;
      if (tf === 'custom') {
        onUpdateQuery({
          timeframe: 'custom',
          customFrom: overviewQuery.customFrom || series.range?.from || shiftLocalIsoDate(localIsoDate(), -29),
          customTo: overviewQuery.customTo || series.range?.to || localIsoDate(),
        }, false);
      } else {
        onUpdateQuery({ timeframe: tf }, true);
      }
    });
  });

  container.querySelector('#ov-custom-apply')?.addEventListener('click', () => {
    const fromVal = container.querySelector('#ov-custom-from')?.value || '';
    const toVal = container.querySelector('#ov-custom-to')?.value || '';
    if (fromVal && toVal && toVal < fromVal) {
      onToast(t('errors.invalidDateRange'), 'err');
      return;
    }
    onUpdateQuery({ timeframe: 'custom', customFrom: fromVal, customTo: toVal }, true);
  });

  container.querySelector('#ov-metric')?.addEventListener('change', (ev) => {
    onUpdateQuery({ metric: ev.target.value }, true);
  });

  container.querySelectorAll('[data-smoothing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onUpdateQuery({ smoothing: btn.dataset.smoothing }, true);
    });
  });

  container.querySelectorAll('[data-scale]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onUpdateQuery({ scale: btn.dataset.scale }, true);
    });
  });

  container.querySelectorAll('[data-axis-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onUpdateQuery({ axisMode: btn.dataset.axisMode }, false, { pushHistory: true });
    });
  });

  container.querySelectorAll('[data-drill-harness]').forEach((card) => {
    card.addEventListener('click', () => {
      onDrillHarness(card.dataset.drillHarness);
    });
  });

  const exportOpts = { theme, hiddenSeries, t, locale, metric, smoothing, scale, axisMode };
  const fileStamp = series.range?.to || localIsoDate();

  container.querySelector('#ov-export-png')?.addEventListener('click', async () => {
    try {
      await exportOverviewPng(series, exportOpts, `token-rate-${fileStamp}.png`);
      onToast(t('overview.exportSuccess', { format: 'PNG' }), 'ok');
    } catch {
      onToast(t('overview.exportFailed', { format: 'PNG' }), 'err');
    }
  });

  container.querySelector('#ov-export-svg')?.addEventListener('click', () => {
    try {
      exportOverviewSvg(series, exportOpts, `token-rate-${fileStamp}.svg`);
      onToast(t('overview.exportSuccess', { format: 'SVG' }), 'ok');
    } catch {
      onToast(t('overview.exportFailed', { format: 'SVG' }), 'err');
    }
  });

  container.querySelector('#ov-export-csv')?.addEventListener('click', () => {
    onExportCsv();
  });
}
