// Unified 3-Harness Local Web Console — SPA Router, State Store, SSE & Shell Controller

import { api, createEventStream } from './api.js';
import { createTranslator, detectLocale, SUPPORTED_LOCALES } from './messages.js';
import { renderOverviewView, resolveTimeframeDates } from './views/overview-view.js';
import { renderAnalyticsView } from './views/analytics-view.js';
import { openStripPreferencesModal, renderHarnessesView } from './views/harnesses-view.js';

const STORAGE_LOCALE = 'tokenRate.locale';
const STORAGE_THEME = 'tokenRate.theme';
const VALID_VIEWS = ['overview', 'analytics', 'harnesses'];
const VALID_TIMEFRAMES = ['7d', '30d', '90d', 'wrapped', 'all', 'custom'];
const VALID_METRICS = ['dailyRate', 'genSpeed', 'dailyTokens', 'dailyUsd'];
const VALID_SMOOTHINGS = ['weighted3d', 'raw', 'weighted7d'];
const VALID_SCALES = ['sqrt', 'linear'];
const VALID_AXIS_MODES = ['active', 'calendar'];
const VALID_ANALYTICS_TABS = ['sessions', 'models', 'projects', 'dates'];
const VALID_HARNESS_IDS = ['codex', 'claude', 'antigravity'];
const VALID_SORT_DIRS = ['asc', 'desc'];

export const DEFAULT_OVERVIEW_QUERY = Object.freeze({
  timeframe: 'all',
  customFrom: '',
  customTo: '',
  metric: 'dailyRate',
  smoothing: 'weighted3d',
  scale: 'sqrt',
  axisMode: 'auto',
});

export const DEFAULT_ANALYTICS_QUERY = Object.freeze({
  from: '',
  to: '',
  harnesses: [],
  model: '',
  project: '',
  search: '',
  mergeSubagents: true,
  tab: 'sessions',
  sort: 'tokens',
  dir: 'desc',
  page: 1,
  pageSize: 25,
});

function createDefaultOverviewQuery() {
  return { ...DEFAULT_OVERVIEW_QUERY };
}

function createDefaultAnalyticsQuery() {
  return { ...DEFAULT_ANALYTICS_QUERY, harnesses: [] };
}

function safeStorageGet(key) {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key, val) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {
    // Ignore restricted storage environments
  }
}

/**
 * Parses URL hash (e.g. "#analytics?harnesses=antigravity&from=2026-03-26&to=2026-03-26")
 * into canonical { view, overviewQuery, analyticsQuery }.
 */
export function parseRouteHash(hashStr = '') {
  const cleaned = typeof hashStr === 'string' ? hashStr.replace(/^#\/?/, '') : '';
  const qIdx = cleaned.indexOf('?');
  const rawView = (qIdx >= 0 ? cleaned.slice(0, qIdx) : cleaned).trim().toLowerCase();
  const rawQuery = qIdx >= 0 ? cleaned.slice(qIdx + 1) : '';
  const view = VALID_VIEWS.includes(rawView) ? rawView : 'overview';

  const overviewQuery = createDefaultOverviewQuery();
  const analyticsQuery = createDefaultAnalyticsQuery();

  if (rawQuery) {
    const params = new URLSearchParams(rawQuery);
    if (view === 'overview') {
      const tf = params.get('timeframe');
      if (tf && VALID_TIMEFRAMES.includes(tf)) overviewQuery.timeframe = tf;
      if (overviewQuery.timeframe === 'custom') {
        overviewQuery.customFrom = (params.get('from') || '').trim();
        overviewQuery.customTo = (params.get('to') || '').trim();
      }
      const metric = params.get('metric');
      if (metric && VALID_METRICS.includes(metric)) overviewQuery.metric = metric;
      const smoothing = params.get('smoothing');
      if (smoothing && VALID_SMOOTHINGS.includes(smoothing)) overviewQuery.smoothing = smoothing;
      const scale = params.get('scale');
      if (scale && VALID_SCALES.includes(scale)) overviewQuery.scale = scale;
      const axis = params.get('axis');
      if (axis && VALID_AXIS_MODES.includes(axis)) overviewQuery.axisMode = axis;
    } else if (view === 'analytics') {
      const rawHarnesses = params.get('harnesses') || '';
      if (rawHarnesses) {
        const seen = new Set();
        const parsed = [];
        for (const item of rawHarnesses.split(',')) {
          const id = item.trim().toLowerCase();
          if (VALID_HARNESS_IDS.includes(id) && !seen.has(id)) {
            seen.add(id);
            parsed.push(id);
          }
        }
        analyticsQuery.harnesses = parsed;
      }
      analyticsQuery.from = (params.get('from') || '').trim();
      analyticsQuery.to = (params.get('to') || '').trim();
      analyticsQuery.model = (params.get('model') || '').trim();
      analyticsQuery.project = (params.get('project') || '').trim();
      analyticsQuery.search = params.get('search') || '';
      if (params.has('mergeSubagents')) {
        const flag = (params.get('mergeSubagents') || '').trim().toLowerCase();
        analyticsQuery.mergeSubagents = !['0', 'false', 'no'].includes(flag);
      }
      const tab = (params.get('tab') || '').trim().toLowerCase();
      if (tab && VALID_ANALYTICS_TABS.includes(tab)) {
        analyticsQuery.tab = tab;
      }
      const defaultSort = analyticsQuery.tab === 'dates' ? 'day' : 'tokens';
      const sort = (params.get('sort') || '').trim();
      analyticsQuery.sort = sort || defaultSort;
      const dir = (params.get('dir') || '').trim().toLowerCase();
      if (dir && VALID_SORT_DIRS.includes(dir)) {
        analyticsQuery.dir = dir;
      }
      const pageNum = Number.parseInt(params.get('page') || '', 10);
      if (Number.isFinite(pageNum) && pageNum >= 1) {
        analyticsQuery.page = pageNum;
      }
    }
  }

  return { view, overviewQuery, analyticsQuery };
}

/**
 * Serializes active view + non-default query parameters into a canonical URL hash.
 */
export function serializeRouteHash(routeState = {}) {
  const view = VALID_VIEWS.includes(routeState.view) ? routeState.view : 'overview';
  const params = new URLSearchParams();

  if (view === 'overview') {
    const q = { ...DEFAULT_OVERVIEW_QUERY, ...(routeState.overviewQuery || {}) };
    if (q.timeframe && q.timeframe !== DEFAULT_OVERVIEW_QUERY.timeframe && VALID_TIMEFRAMES.includes(q.timeframe)) {
      params.set('timeframe', q.timeframe);
    }
    if (q.timeframe === 'custom') {
      if (q.customFrom) params.set('from', q.customFrom);
      if (q.customTo) params.set('to', q.customTo);
    }
    if (q.metric && q.metric !== DEFAULT_OVERVIEW_QUERY.metric && VALID_METRICS.includes(q.metric)) {
      params.set('metric', q.metric);
    }
    if (q.smoothing && q.smoothing !== DEFAULT_OVERVIEW_QUERY.smoothing && VALID_SMOOTHINGS.includes(q.smoothing)) {
      params.set('smoothing', q.smoothing);
    }
    if (q.scale && q.scale !== DEFAULT_OVERVIEW_QUERY.scale && VALID_SCALES.includes(q.scale)) {
      params.set('scale', q.scale);
    }
    if (q.axisMode && q.axisMode !== DEFAULT_OVERVIEW_QUERY.axisMode && VALID_AXIS_MODES.includes(q.axisMode)) {
      params.set('axis', q.axisMode);
    }
  } else if (view === 'analytics') {
    const q = { ...DEFAULT_ANALYTICS_QUERY, ...(routeState.analyticsQuery || {}) };
    const harnesses = Array.isArray(q.harnesses)
      ? [...new Set(q.harnesses.map((h) => String(h || '').trim().toLowerCase()).filter((h) => VALID_HARNESS_IDS.includes(h)))]
      : [];
    if (harnesses.length) params.set('harnesses', harnesses.join(','));
    if (q.from) params.set('from', String(q.from).trim());
    if (q.to) params.set('to', String(q.to).trim());
    if (q.model) params.set('model', String(q.model).trim());
    if (q.project) params.set('project', String(q.project).trim());
    if (q.search) params.set('search', String(q.search));
    if (q.mergeSubagents === false) params.set('mergeSubagents', '0');
    const tab = VALID_ANALYTICS_TABS.includes(q.tab) ? q.tab : DEFAULT_ANALYTICS_QUERY.tab;
    if (tab !== DEFAULT_ANALYTICS_QUERY.tab) params.set('tab', tab);
    const defaultSort = tab === 'dates' ? 'day' : DEFAULT_ANALYTICS_QUERY.sort;
    if (q.sort && q.sort !== defaultSort) params.set('sort', String(q.sort));
    if (q.dir && q.dir !== DEFAULT_ANALYTICS_QUERY.dir && VALID_SORT_DIRS.includes(q.dir)) {
      params.set('dir', q.dir);
    }
    const pageNum = Number.parseInt(q.page, 10);
    if (Number.isFinite(pageNum) && pageNum > 1) params.set('page', String(pageNum));
  }

  const qs = params.toString();
  return qs ? `#${view}?${qs}` : `#${view}`;
}

export function createApp() {
  const initialLocale = detectLocale(safeStorageGet(STORAGE_LOCALE));
  const initialTheme = safeStorageGet(STORAGE_THEME) === 'light' ? 'light' : 'dark';
  const initialRoute = parseRouteHash(typeof location !== 'undefined' ? location.hash : '');

  const state = {
    view: initialRoute.view,
    locale: initialLocale,
    theme: initialTheme,
    sseStatus: 'connecting',
    canStepBack: false,

    overview: null,
    overviewLoading: false,
    overviewError: null,
    overviewQuery: initialRoute.overviewQuery,
    hiddenSeries: new Set(),

    analytics: null,
    analyticsLoading: false,
    analyticsError: null,
    analyticsQuery: initialRoute.analyticsQuery,

    harnesses: [],
    harnessesLoading: false,
    harnessesError: null,
    busyKey: null,
    selectedPreset: 'balanced',
  };

  let navIndex = 0;
  let lastSyncedHash = serializeRouteHash(state);

  function snapshotRouteState() {
    return {
      view: state.view,
      overviewQuery: { ...state.overviewQuery },
      analyticsQuery: {
        ...state.analyticsQuery,
        harnesses: [...(state.analyticsQuery.harnesses || [])],
      },
    };
  }

  function syncHistory(mode = 'push') {
    const nextHash = serializeRouteHash(state);
    if (mode === 'push' && nextHash === lastSyncedHash) {
      return;
    }
    if (mode === 'push') {
      navIndex += 1;
    }
    state.canStepBack = navIndex > 0;
    lastSyncedHash = nextHash;

    if (typeof history !== 'undefined') {
      const entry = { route: snapshotRouteState(), navIndex };
      if (mode === 'push') {
        history.pushState(entry, '', nextHash);
      } else {
        history.replaceState(entry, '', nextHash);
      }
    }
  }

  function applyRestoredRoute(restored, restoredNavIndex = null) {
    const prevView = state.view;
    const prevOverviewHash = serializeRouteHash({ view: 'overview', overviewQuery: state.overviewQuery });
    const prevAnalyticsHash = serializeRouteHash({ view: 'analytics', analyticsQuery: state.analyticsQuery });

    state.view = VALID_VIEWS.includes(restored.view) ? restored.view : 'overview';
    state.overviewQuery = { ...createDefaultOverviewQuery(), ...(restored.overviewQuery || {}) };
    state.analyticsQuery = {
      ...createDefaultAnalyticsQuery(),
      ...(restored.analyticsQuery || {}),
      harnesses: Array.isArray(restored.analyticsQuery?.harnesses) ? [...restored.analyticsQuery.harnesses] : [],
    };

    if (typeof restoredNavIndex === 'number' && Number.isFinite(restoredNavIndex) && restoredNavIndex >= 0) {
      navIndex = restoredNavIndex;
    }
    state.canStepBack = navIndex > 0;
    lastSyncedHash = serializeRouteHash(state);

    applyChrome();
    renderCurrentView();

    const nextOverviewHash = serializeRouteHash({ view: 'overview', overviewQuery: state.overviewQuery });
    const nextAnalyticsHash = serializeRouteHash({ view: 'analytics', analyticsQuery: state.analyticsQuery });

    if (state.view === 'overview') {
      if (prevView !== 'overview' || nextOverviewHash !== prevOverviewHash || !state.overview) {
        loadOverview();
      }
    } else if (state.view === 'analytics') {
      if (prevView !== 'analytics' || nextAnalyticsHash !== prevAnalyticsHash || !state.analytics) {
        loadAnalytics();
      }
    } else if (state.view === 'harnesses') {
      loadHarnesses();
    }
  }

  function stepBack() {
    if (!state.canStepBack) return;
    if (typeof history !== 'undefined') {
      history.back();
    }
  }

  let t = createTranslator(state.locale);
  let sseClient = null;
  let sseDebounce = null;
  let overviewAbort = null;
  let analyticsAbort = null;

  const mainEl = document.getElementById('app-main');
  const modalRoot = document.getElementById('modal-root');
  const toastStack = document.getElementById('toast-stack');
  const sseBadge = document.getElementById('sse-badge');
  const sseLabel = document.getElementById('sse-label');
  const refreshBtn = document.getElementById('btn-refresh');
  const themeBtn = document.getElementById('btn-theme');

  function showToast(message, kind = 'info') {
    if (!toastStack) return;
    const node = document.createElement('div');
    node.className = `toast is-${kind}`;
    node.textContent = message;
    toastStack.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transition = 'opacity 180ms ease';
      setTimeout(() => node.remove(), 200);
    }, 3400);
  }

  function applyChrome() {
    document.documentElement.lang = state.locale;
    document.documentElement.dataset.theme = state.theme;
    document.title = t('app.title');

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });

    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    document.querySelectorAll('.locale-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.locale === state.locale);
    });

    if (sseBadge && sseLabel) {
      sseBadge.dataset.status = state.sseStatus;
      sseLabel.textContent = t(`sse.${state.sseStatus}`);
    }

    if (refreshBtn) {
      refreshBtn.title = t('actions.refresh');
      refreshBtn.setAttribute('aria-label', t('actions.refresh'));
    }

    if (themeBtn) {
      const label = state.theme === 'dark' ? t('actions.themeDark') : t('actions.themeLight');
      themeBtn.title = label;
      themeBtn.setAttribute('aria-label', label);
    }
  }

  function renderCurrentView() {
    if (!mainEl) return;
    if (state.view === 'overview') {
      renderOverviewView(mainEl, {
        state,
        t,
        locale: state.locale,
        theme: state.theme,
        onUpdateQuery(patch, shouldFetch = true, opts = {}) {
          state.overviewQuery = { ...state.overviewQuery, ...patch };
          if (shouldFetch) {
            syncHistory('push');
            loadOverview();
          } else {
            if (opts.pushHistory) syncHistory('push');
            renderCurrentView();
          }
        },
        onToggleSeries(seriesKey) {
          if (state.hiddenSeries.has(seriesKey)) state.hiddenSeries.delete(seriesKey);
          else state.hiddenSeries.add(seriesKey);
          renderCurrentView();
        },
        onDrillHarness(harnessId) {
          const dates = resolveTimeframeDates(
            state.overviewQuery.timeframe,
            state.overviewQuery.customFrom,
            state.overviewQuery.customTo
          );
          state.analyticsQuery = {
            ...state.analyticsQuery,
            harnesses: [harnessId],
            from: dates.from || '',
            to: dates.to || '',
            page: 1,
          };
          navigate('analytics');
        },
        async onExportCsv() {
          const dates = resolveTimeframeDates(
            state.overviewQuery.timeframe,
            state.overviewQuery.customFrom,
            state.overviewQuery.customTo
          );
          try {
            await api.downloadCsv({ from: dates.from, to: dates.to });
            showToast(t('overview.exportSuccess', { format: 'CSV' }), 'ok');
          } catch {
            showToast(t('overview.exportFailed', { format: 'CSV' }), 'err');
          }
        },
        onRetry: () => loadOverview(),
        onToast: showToast,
      });
      return;
    }

    if (state.view === 'analytics') {
      renderAnalyticsView(mainEl, {
        state,
        t,
        locale: state.locale,
        onUpdateFilters(patch, opts = {}) {
          state.analyticsQuery = { ...state.analyticsQuery, ...patch };
          syncHistory(opts.replace ? 'replace' : 'push');
          loadAnalytics();
        },
        onResetFilters() {
          state.analyticsQuery = {
            ...state.analyticsQuery,
            from: '',
            to: '',
            harnesses: [],
            model: '',
            project: '',
            search: '',
            page: 1,
          };
          syncHistory('push');
          loadAnalytics();
        },
        onChangeTab(tab) {
          state.analyticsQuery = {
            ...state.analyticsQuery,
            tab,
            sort: tab === 'dates' ? 'day' : 'tokens',
            dir: 'desc',
            page: 1,
          };
          syncHistory('push');
          renderCurrentView();
        },
        onChangeSort(col) {
          const same = state.analyticsQuery.sort === col;
          const nextDir = same && state.analyticsQuery.dir === 'desc' ? 'asc' : 'desc';
          state.analyticsQuery = { ...state.analyticsQuery, sort: col, dir: nextDir, page: 1 };
          syncHistory('push');
          if (state.analyticsQuery.tab === 'sessions') loadAnalytics();
          else renderCurrentView();
        },
        onChangePage(page) {
          state.analyticsQuery = { ...state.analyticsQuery, page };
          syncHistory('push');
          if (state.analyticsQuery.tab === 'sessions') loadAnalytics();
          else renderCurrentView();
        },
        onStepBack: () => stepBack(),
        async onExportCsv() {
          try {
            await api.downloadCsv({
              from: state.analyticsQuery.from,
              to: state.analyticsQuery.to,
              harnesses: state.analyticsQuery.harnesses,
              models: state.analyticsQuery.model ? [state.analyticsQuery.model] : undefined,
              projects: state.analyticsQuery.project ? [state.analyticsQuery.project] : undefined,
              search: state.analyticsQuery.search,
              mergeSubagents: state.analyticsQuery.mergeSubagents,
            });
            showToast(t('overview.exportSuccess', { format: 'CSV' }), 'ok');
          } catch {
            showToast(t('overview.exportFailed', { format: 'CSV' }), 'err');
          }
        },
        onRetry: () => loadAnalytics(),
      });
      return;
    }

    renderHarnessesView(mainEl, {
      state,
      t,
      locale: state.locale,
      async onBatchAction(action) {
        state.busyKey = 'all';
        renderCurrentView();
        try {
          await api.runAllHarnessesAction(action);
          showToast(t('harnesses.toast.actionOk', { action }), 'ok');
          await loadHarnesses();
        } catch (err) {
          showToast(t('harnesses.toast.actionErr', { error: err?.message || action }), 'err');
        } finally {
          state.busyKey = null;
          renderCurrentView();
        }
      },
      async onApplyPreset(preset) {
        state.selectedPreset = preset;
        state.busyKey = 'preset';
        renderCurrentView();
        try {
          await api.applyStripPresetAll(preset, state.locale);
          showToast(t('harnesses.toast.presetApplied', { preset: t(`harnesses.preset.${preset}`) }), 'ok');
          await loadHarnesses();
        } catch (err) {
          showToast(t('harnesses.toast.actionErr', { error: err?.message || preset }), 'err');
        } finally {
          state.busyKey = null;
          renderCurrentView();
        }
      },
      async onHarnessAction(id, action) {
        state.busyKey = `${id}:${action}`;
        renderCurrentView();
        try {
          await api.runHarnessAction(id, action);
          showToast(t('harnesses.toast.actionOk', { action: `${id} ${action}` }), 'ok');
          await loadHarnesses();
        } catch (err) {
          showToast(t('harnesses.toast.actionErr', { error: err?.message || action }), 'err');
        } finally {
          state.busyKey = null;
          renderCurrentView();
        }
      },
      async onPluginOp(id, op, payload) {
        state.busyKey = `${id}:${op}`;
        renderCurrentView();
        try {
          await api.runPluginOp(id, op, payload);
          showToast(t('harnesses.toast.actionOk', { action: `${id} ${op}` }), 'ok');
          await loadHarnesses();
        } catch (err) {
          showToast(t('harnesses.toast.actionErr', { error: err?.message || op }), 'err');
        } finally {
          state.busyKey = null;
          renderCurrentView();
        }
      },
      async onOpenStripEditor(id, displayName) {
        try {
          const payload = await api.getStripPreferences(id, state.locale);
          openStripPreferencesModal(modalRoot, {
            harnessId: id,
            displayName,
            payload,
            t,
            onSave: (targetId, metrics) => api.updateStripPreferences(targetId, metrics, state.locale),
            onToast: showToast,
          });
        } catch (err) {
          showToast(t('harnesses.toast.actionErr', { error: err?.message || 'strip-preferences' }), 'err');
        }
      },
      onForceRescan: () => triggerFullRefresh(),
      onRetry: () => loadHarnesses(),
    });
  }

  async function loadOverview() {
    if (overviewAbort) overviewAbort.abort();
    overviewAbort = new AbortController();
    state.overviewLoading = true;
    state.overviewError = null;
    const dates = resolveTimeframeDates(
      state.overviewQuery.timeframe,
      state.overviewQuery.customFrom,
      state.overviewQuery.customTo
    );
    try {
      const data = await api.getOverview({
        from: dates.from,
        to: dates.to,
        metric: state.overviewQuery.metric,
        smoothing: state.overviewQuery.smoothing,
        scale: state.overviewQuery.scale,
      }, overviewAbort.signal);
      state.overview = data;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      state.overviewError = err?.message || 'Request failed';
    } finally {
      state.overviewLoading = false;
      if (state.view === 'overview') renderCurrentView();
    }
  }

  async function loadAnalytics() {
    if (analyticsAbort) analyticsAbort.abort();
    analyticsAbort = new AbortController();
    state.analyticsLoading = true;
    state.analyticsError = null;
    try {
      const q = state.analyticsQuery;
      const data = await api.getAnalytics({
        from: q.from,
        to: q.to,
        harnesses: q.harnesses,
        models: q.model ? [q.model] : undefined,
        projects: q.project ? [q.project] : undefined,
        search: q.search,
        mergeSubagents: q.mergeSubagents,
        sort: q.sort,
        dir: q.dir,
        page: q.page,
        pageSize: q.pageSize,
      }, analyticsAbort.signal);
      state.analytics = data;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      state.analyticsError = err?.message || 'Request failed';
    } finally {
      state.analyticsLoading = false;
      if (state.view === 'analytics') renderCurrentView();
    }
  }

  async function loadHarnesses() {
    state.harnessesLoading = true;
    state.harnessesError = null;
    try {
      const res = await api.getHarnesses();
      state.harnesses = Array.isArray(res?.harnesses) ? res.harnesses : (Array.isArray(res) ? res : []);
    } catch (err) {
      state.harnessesError = err?.message || 'Request failed';
    } finally {
      state.harnessesLoading = false;
      if (state.view === 'harnesses' || state.view === 'overview') renderCurrentView();
    }
  }

  async function triggerFullRefresh() {
    refreshBtn?.classList.add('is-spinning');
    state.busyKey = 'rescan';
    try {
      await api.refreshAll();
      await Promise.all([
        loadHarnesses(),
        state.view === 'analytics' ? loadAnalytics() : loadOverview(),
      ]);
      showToast(t('harnesses.toast.refreshed'), 'ok');
    } catch (err) {
      showToast(t('harnesses.toast.actionErr', { error: err?.message || 'refresh' }), 'err');
    } finally {
      state.busyKey = null;
      refreshBtn?.classList.remove('is-spinning');
      renderCurrentView();
    }
  }

  function navigate(viewName, options = {}) {
    const next = VALID_VIEWS.includes(viewName) ? viewName : 'overview';
    state.view = next;
    syncHistory(options.replace ? 'replace' : 'push');
    applyChrome();
    renderCurrentView();
    if (next === 'overview') loadOverview();
    else if (next === 'analytics') loadAnalytics();
    else if (next === 'harnesses') loadHarnesses();
  }

  function setLocale(nextLocale) {
    if (!SUPPORTED_LOCALES.includes(nextLocale)) return;
    state.locale = nextLocale;
    t = createTranslator(nextLocale);
    safeStorageSet(STORAGE_LOCALE, nextLocale);
    applyChrome();
    renderCurrentView();
  }

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    safeStorageSet(STORAGE_THEME, state.theme);
    applyChrome();
    renderCurrentView();
  }

  function scheduleSseReload(kind) {
    clearTimeout(sseDebounce);
    sseDebounce = setTimeout(() => {
      if (kind === 'harnesses') {
        loadHarnesses();
      } else {
        if (state.view === 'overview') loadOverview();
        else if (state.view === 'analytics') loadAnalytics();
        loadHarnesses();
      }
    }, 350);
  }

  function bindShellEvents() {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => navigate(btn.dataset.view));
    });

    document.getElementById('brand-link')?.addEventListener('click', (ev) => {
      ev.preventDefault();
      navigate('overview');
    });

    document.querySelectorAll('.locale-btn').forEach((btn) => {
      btn.addEventListener('click', () => setLocale(btn.dataset.locale));
    });

    themeBtn?.addEventListener('click', toggleTheme);
    refreshBtn?.addEventListener('click', triggerFullRefresh);

    window.addEventListener('popstate', (ev) => {
      if (ev.state && ev.state.route) {
        applyRestoredRoute(ev.state.route, ev.state.navIndex);
      } else {
        const parsed = parseRouteHash(typeof location !== 'undefined' ? location.hash : '');
        applyRestoredRoute(parsed, Math.max(0, navIndex - 1));
      }
    });

    window.addEventListener('hashchange', () => {
      const currentHash = typeof location !== 'undefined' ? location.hash : '';
      if (currentHash === lastSyncedHash) return;
      const parsed = parseRouteHash(currentHash);
      applyRestoredRoute(parsed);
    });
  }

  function start() {
    syncHistory('replace');
    applyChrome();
    bindShellEvents();
    renderCurrentView();

    // Load initial data in parallel (harnesses also supplies Claude quota badge on Overview!)
    loadHarnesses();
    if (state.view === 'overview') loadOverview();
    else if (state.view === 'analytics') loadAnalytics();

    sseClient = createEventStream({
      onStatus(status) {
        state.sseStatus = status;
        applyChrome();
      },
      onUsageUpdated() {
        scheduleSseReload('usage');
      },
      onHarnessesUpdated() {
        scheduleSseReload('harnesses');
      },
    });
  }

  return { start, navigate, state, destroy: () => sseClient?.close() };
}

if (typeof document !== 'undefined') {
  const boot = () => {
    const app = createApp();
    app.start();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
