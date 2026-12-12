'use strict';

const { formatTokens, formatUsd } = require('../lib/format');
const { ratesForModel, pricingMetadata, sessionCost, modelDisplayName } = require('../lib/pricing');
const { translator, resolveLocale } = require('./i18n');

const localFormats = new Map();

function timeFormats(locale) {
  if (!localFormats.has(locale)) {
    const date = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const duration = new Intl.DurationFormat(locale, { style: 'narrow' });
    localFormats.set(locale, {
      time(ms) { return Number.isFinite(new Date(ms).getTime()) ? date.format(ms) : ''; },
      countdown(ms) {
        const minutes = Math.ceil(ms / 60000);
        return duration.format({ days: Math.floor(minutes / 1440), hours: Math.floor(minutes / 60) % 24, minutes: minutes % 60 });
      },
    });
  }
  return localFormats.get(locale);
}

function quotaViews(summary, now, t, formats) {
  // A weekly-only plan can put the weekly limit in the primary slot.
  const windows = new Map([['5h', null], ['7d', null]]);
  for (const limit of [summary.rateLimits?.primary, summary.rateLimits?.secondary]) {
    if (!limit) continue;
    const key = limit.windowMinutes === 300 ? '5h' : limit.windowMinutes === 10080 ? '7d' : limit.label;
    if (key) windows.set(key, limit);
  }
  const recorded = formats.time(Date.parse(summary.rateLimitsRecordedAt));
  const metrics = [], current = [], inactive = [];
  for (const [window, limit] of windows) {
    const label = t('quotaWindow', { window });
    const reset = limit?.resetsAt > 0 ? limit.resetsAt * 1000 : NaN;
    const time = formats.time(reset);
    const expired = Boolean(time) && reset <= now;
    const used = limit?.usedPercent;
    const known = Number.isFinite(used) && used >= 0 && used <= 100;
    const left = time && !expired && known ? Math.round((100 - used) * 10) / 10 : null;
    const value = expired ? t('quotaExpired') : percent(left);
    const details = [left == null ? value : t('quotaSummary', { left: value, used: percent(used) })];
    if (expired) details.push(t('quotaPast', { time }));
    else if (time) details.push(t('quotaReset', { time, duration: formats.countdown(reset - now) }));
    else if (limit) details.push(t('resetUnknown'));
    const tooltip = [label, ...details];
    if (!known) tooltip.push(t('quotaMissing'));
    if (limit && recorded) tooltip.push(t('quotaRecorded', { time: recorded }));
    const description = tooltip.join('\n');
    const rows = left == null ? inactive : current;
    rows.push({ label, value: details.join('\n'), tooltip: description });
    if (window === '5h' || window === '7d') metrics.push(metric('quota' + window, t('quotaLeft', { window }), value, left, description));
  }
  return { metrics, current, inactive };
}

function turnCacheMetric(turn, latest, t, locale) {
  const input = turn?.usage?.inputTokens;
  const cached = turn?.usage?.cachedInputTokens;
  const hit = input > 0 && Number.isFinite(cached) ? Math.round(cached * 1000 / input) / 10 : null;
  const description = [t('turnCacheDescription')];
  if (hit != null) description.push(cached.toLocaleString(locale) + ' / ' + input.toLocaleString(locale) + ' · ' + percent(hit));
  if (turn?.steps > 0 && Number.isFinite(latest.cacheHitPercent)) {
    description.push(t('latestHit', { percent: percent(latest.cacheHitPercent) }));
  }
  return metric('turnCache', t('turnCache'), percent(hit), hit, description.join('\n'));
}

function snapshotToViewModel(snapshot, now = Date.now(), locale = 'en') {
  locale = resolveLocale(locale);
  const t = translator(locale);
  const trackingLabel = t(snapshot?.selection?.mode === 'desktop' ? 'followCurrent' : 'recentActivity');
  if (!snapshot || snapshot.status !== 'ready' || !snapshot.summary) {
    return {
      locale, status: snapshot?.status || 'waiting', title: t(snapshot?.reason === 'noUsage' ? 'waitingUsage' : 'waiting'),
      subtitle: '', conversationTitle: snapshot?.conversationTitle || '',
      metrics: [], rows: snapshot?.message ? [{ label: t('status'), value: snapshot.reason ? t(snapshot.reason) : snapshot.message }] : [], cost: '',
      footer: t('readLocal'), trackingLabel, generatedAt: snapshot?.generatedAt,
    };
  }

  const summary = snapshot.summary;
  const modelName = summary.model && summary.model !== 'unknown'
    ? summary.modelName || summary.model : t('modelPending');
  const turn = summary.currentTurn;
  const elapsed = turnDuration(turn, now);
  const total = summary.totalUsage;
  const cost = summary.cost;
  const price = priceLabel(cost);
  const rates = ratesForModel(summary.model, summary.latestUsage.inputTokens);
  const outputSpeed = turn?.generation?.outputTokens > 0 && turn.generation.durationMs > 0
    ? turn.generation.outputTokens / (turn.generation.durationMs / 1000) : null;
  const speed = outputSpeed == null ? '—' : outputSpeed.toFixed(1) + ' token/s';
  const speedDescription = t('speedDescription');
  const formats = timeFormats(locale);
  const quotas = quotaViews(summary, now, t, formats);
  const turnCache = turnCacheMetric(turn, summary.latestUsage, t, locale);
  const count = summary.compactionCount ?? 0;
  const last = formats.time(Date.parse(summary.lastCompactedAt));
  const compacted = last ? t('lastCompaction', { time: last }) : '';
  const compactions = metric('compactions', t('compactions'), count.toLocaleString(locale), null,
    [t('compactionsDescription'), compacted].filter(Boolean).join('\n'));
  const waiting = count > 0 && summary.contextUsedPercent == null;
  const headroom = waiting ? null : summary.contextRemainingTokens;
  let contextDescription = waiting ? t('afterCompaction') : t('contextDescription');
  if (Number.isFinite(headroom) && summary.contextWindow > 0) {
    contextDescription += '\n' + t('remainingDescription', { input: summary.latestUsage.inputTokens.toLocaleString(locale),
      window: summary.contextWindow.toLocaleString(locale), remaining: headroom.toLocaleString(locale) });
  }
  const remaining = metric('remaining', t('remaining'), Number.isFinite(headroom) ? formatTokens(headroom) : '—', null, contextDescription);
  const rows = [
    { label: t('model'), value: [modelName, summary.reasoningEffort, summary.planType].filter(Boolean).join(' · ') },
    ...quotas.current,
    { label: t('currentTurn'), value: t('turnSummary', { steps: turn?.steps ?? 0, tools: turn?.toolCalls ?? 0, elapsed: formatDuration(elapsed) }) },
    { label: t('turnTokens'), value: t('tokenPair', { input: formatTokens(turn?.usage?.inputTokens || 0), output: formatTokens(turn?.usage?.outputTokens || 0) }) },
    { label: turnCache.label, value: turnCache.percent == null ? '—' : t('cacheSummary', {
      tokens: formatTokens(turn.usage.cachedInputTokens), percent: turnCache.value }), tooltip: turnCache.description },
    { label: t('sessionTokens'), value: t('sessionTokenPair', { input: formatTokens(total.inputTokens), output: formatTokens(total.outputTokens), turns: summary.turnCount }) },
    { label: t('cache'), value: t('cacheSummary', { tokens: formatTokens(total.cachedInputTokens), percent: percent(total.cacheHitPercent) }), tooltip: t('cacheDescription') },
    { label: t('context'), value: waiting ? contextDescription : t('contextSummary', {
      percent: percent(summary.contextUsedPercent), tokens: remaining.value }), tooltip: remaining.description },
    { label: compactions.label, value: [compactions.value, compacted].filter(Boolean).join(' · '), tooltip: compactions.description },
    { label: t('requestsTools'), value: t('requestSummary', { requests: summary.requestCount, tools: summary.toolCallCount || 0 }) },
  ];
  if (turn?.timeToFirstTokenMs != null) rows.push({ label: t('firstResponse'), value: formatDuration(turn.timeToFirstTokenMs) });
  if (outputSpeed != null) {
    rows.push({ label: t('speed'), value: t('speedRequests', { speed, requests: turn.generation.requestCount }) });
    rows.push({ label: t('timingBasis'), value: speedDescription });
  }
  if (turn?.toolCalls) rows.push({ label: t('toolDuration'), value: formatDuration(turn.toolDurationMs) });
  if (rates) rows.push({ label: t('requestRates'), value: t('rateSummary', {
    input: rates.input, cached: rates.cachedInput == null ? '—' : '$' + rates.cachedInput, output: rates.output }) });
  if (cost?.breakdown && price !== '—') {
    const parts = cost.breakdown;
    rows.push({ label: t('costBreakdown'), value: t('costSummary', { input: formatUsd(parts.input), cached: formatUsd(parts.cachedInput),
      writes: formatUsd(parts.cacheWrite), output: formatUsd(parts.output) }) });
    rows.push({ label: t('cacheSavings'), value: formatUsd(parts.cacheSavings) });
  }
  rows.push(...quotas.inactive);

  return {
    locale, status: 'ready', title: modelName, subtitle: summary.reasoningEffort || '',
    fastMode: ['fast', 'priority', 'ultrafast'].includes(summary.serviceTier),
    conversationTitle: snapshot.conversationTitle || t('currentConversation'), trackingLabel,
    metrics: [
      metric('speed', t('speed'), speed, null, speedDescription),
      metric('cache', t('cache'), percent(total.cacheHitPercent), total.cacheHitPercent, t('cacheDescription')),
      turnCache,
      metric('context', t('context'), percent(summary.contextUsedPercent), summary.contextUsedPercent, contextDescription),
      metric('tokens', 'Token', formatTokens(total.totalTokens), null, t('tokensDescription')),
      metric('steps', '', t('stepNumber', { value: turn?.steps ?? 0 }), null, t('stepsDescription')),
      metric('turns', '', t('turnNumber', { value: summary.turnCount }), null, t('turnsDescription')),
      metric('tools', t('tools'), t('toolCount', { value: turn?.toolCalls ?? 0 }), null, t('toolsDescription')),
      metric('elapsed', t('elapsed'), formatDuration(elapsed), null, t('elapsedDescription')),
      metric('ttft', t('firstResponse'), formatDuration(turn?.timeToFirstTokenMs), null, t('firstResponseDescription')),
      metric('output', t('turnOutput'), formatTokens(turn?.usage?.outputTokens || 0), null, t('outputDescription')),
      metric('cost', 'API', price, null, t('costDescription')),
      remaining, compactions, ...quotas.metrics,
    ],
    rows, cost: t('costEstimate', { price }),
    footer: trackingLabel + ' · API Standard · ' + t('priceTable') + ' ' + (cost?.verifiedAt || pricingMetadata().verifiedAt),
    generatedAt: snapshot.generatedAt,
  };
}

function priceLabel(cost) {
  if (cost?.usd != null) return formatUsd(cost.usd);
  return cost?.knownUsd > 0 ? '≥' + formatUsd(cost.knownUsd) : '—';
}

function historyForSummary(summary, locale) {
  if (!summary) return null;
  const t = translator(locale);
  const totals = summary.totalUsage.totalTokens;
  function row(label, models) {
    const usage = Object.values(models);
    const sum = key => usage.reduce((value, part) => value + (part[key] || 0), 0);
    const input = sum('inputTokens'), cached = sum('cachedInputTokens'), output = sum('outputTokens');
    const count = sum('requests'), tokens = sum('totalTokens');
    const hit = percent(input ? cached * 100 / input : null);
    function describe(format) {
      return [t('tokenPair', { input: format(input), output: format(output) }),
        t('historyCache', { tokens: format(cached), percent: hit }), t('historyCount', { count })].join(' · ');
    }
    return { label, tokens, share: totals ? tokens / totals : 0, value: formatTokens(tokens) + ' Token',
      price: priceLabel(sessionCost(models)), detail: describe(formatTokens),
      tooltip: tokens.toLocaleString(locale) + ' Token\n' + describe(n => n.toLocaleString(locale)) };
  }
  function groupModels(models) {
    return Object.entries(models).map(([id, usage]) => {
      const name = id === 'unattributed' || id === 'unknown' ? t('unassigned')
        : id === summary.model && summary.modelName ? summary.modelName : modelDisplayName(id);
      return row(name, { [id]: usage });
    }).sort((a, b) => b.tokens - a.tokens);
  }
  const dates = Object.entries(summary.daily || {}).sort(([a], [b]) =>
    a === 'unknown' ? 1 : b === 'unknown' ? -1 : b.localeCompare(a)).map(([day, models]) => ({
      ...row(day === 'unknown' ? t('unknownDate') : day, models), children: groupModels(models),
    }));
  return { models: groupModels(summary.models || {}), dates,
    total: t('historyTotal') + ' · ' + formatTokens(totals) + ' Token · API ' + priceLabel(summary.cost) };
}

function metric(kind, label, value, percent, description) { return { kind, label, value, percent, description }; }
function percent(value) { return Number.isFinite(value) ? value.toFixed(1).replace(/\.0$/, '') + '%' : '—'; }

function turnDuration(turn, now) {
  if (!turn) return null;
  if (Number.isFinite(turn.durationMs)) return turn.durationMs;
  if (!turn.startedAt) return null;
  const end = turn.completedAt ? Date.parse(turn.completedAt) : now;
  const elapsed = end - Date.parse(turn.startedAt);
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : null;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return Math.round(ms) + 'ms';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return (ms / 1000).toFixed(1).replace(/\.0$/, '') + 's';
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? minutes + 'm' + String(seconds % 60).padStart(2, '0') + 's'
    : Math.floor(minutes / 60) + 'h' + String(minutes % 60).padStart(2, '0') + 'm';
}

module.exports = { snapshotToViewModel, historyForSummary, formatDuration, turnDuration };
