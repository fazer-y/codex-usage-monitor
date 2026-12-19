'use strict';

const en = {
  claudeTitle: 'Claude',
  showStrip: 'Show usage bar',
  showDetails: 'Show details',
  hideDetails: 'Hide details',
  dockTitlebar: 'Center in Claude titlebar',
  detach: 'Unpin (detach)',
  foldStrip: 'Fold bar',
  expandStrip: 'Restore bar',
  customizeStrip: 'Customize strip',
  openTerminal: 'Open Unified Terminal',
  restoreDefaults: 'Restore defaults',
  apply: 'Apply',
  cancel: 'Cancel',
  moveUp: 'Move up',
  moveDown: 'Move down',
  customHint: 'Higher items appear first when space is limited.',
  enabledCount: '{count} selected',
  refresh: 'Refresh',
  quit: 'Quit',
  waiting: 'Open a Claude session',
  pending: 'Waiting for usage',
  unavailable: 'Usage unavailable',
  planQuotaTitle: 'Claude Plan Quota',
  idleLocalSession: 'No active local Code/Cowork session — showing account plan quota',
  noLocalOrQuota: 'Start a Claude Code/Cowork session or wait for plan quota sync.',
  planQuota: 'Plan quota',
  quota5h: '5h',
  quota7d: '7d',
  quota5hLabel: '5-hour plan quota',
  quota7dLabel: '7-day plan quota',
  quotaOpus: '7-day Opus quota',
  quotaSonnet: '7-day Sonnet quota',
  quotaCowork: '7-day Cowork quota',
  quotaOauth: '7-day OAuth apps quota',
  quotaExtra: 'Extra usage quota',
  quotaUpdated: 'Quota updated',
  quota5hHint: 'Rolling 5-hour Claude plan utilization from plan-usage-history.json.',
  quota7dHint: 'Rolling 7-day Claude plan utilization from plan-usage-history.json.',
  speed: 'Est. speed',
  speedLabel: 'Est. generation speed',
  speedHint: 'Estimated output tokens per second from turn duration or message timestamps.',
  cache: 'Cache',
  turnCache: 'Turn cache',
  hit: 'Session cache hit rate',
  turnHit: 'Turn cache hit rate',
  cacheHint: 'Cache read tokens divided by inclusive input tokens for this session.',
  turnCacheHint: 'Cache read tokens divided by inclusive input tokens for the latest turn.',
  context: 'Context',
  latestPrompt: 'Latest context input',
  tokens: 'Tokens',
  total: 'Session tokens',
  cost: 'Cost',
  costLabel: 'Est. API cost',
  costHint: 'Estimated API-equivalent cost (subscription users do not pay per token).',
  cacheSavings: 'Est. cache savings',
  turns: 'Turns',
  steps: 'Steps',
  calls: 'Assistant steps',
  tools: 'Tools',
  toolCalls: 'Tool calls',
  output: 'Turn out',
  turnOutput: 'Latest turn output',
  turnPrompt: 'Turn input',
  turnCached: 'Turn cached',
  sessionOutput: 'Session output',
  cacheWrite: 'Cache write',
  written: 'Cache write tokens',
  streaming: 'Turn time',
  streamingLabel: 'Generation time',
  performance: 'Performance',
  tokenUsage: 'Token usage',
  session: 'Session',
  latestTurn: 'Latest turn',
  prompt: 'Input tokens',
  cached: 'Cache read tokens',
  outputTokens: 'Output tokens',
  project: 'Project',
  surface: 'Surface',
  step: count => 'Step ' + count,
  turn: count => 'Turn ' + count,
};

const zh = {
  claudeTitle: 'Claude',
  showStrip: '显示统计条',
  showDetails: '查看详情',
  hideDetails: '收起详情',
  dockTitlebar: '居中吸附到 Claude 标题栏',
  detach: '取消固定（脱离）',
  foldStrip: '向右收起',
  expandStrip: '恢复统计条',
  customizeStrip: '自定义统计条',
  openTerminal: '打开统一统计终端',
  restoreDefaults: '恢复默认',
  apply: '应用',
  cancel: '取消',
  moveUp: '上移',
  moveDown: '下移',
  customHint: '空间有限时，优先显示排在上方的项目。',
  enabledCount: '已选 {count} 项',
  refresh: '刷新',
  quit: '退出',
  waiting: '打开 Claude 会话',
  pending: '等待用量数据',
  unavailable: '用量暂不可读',
  planQuotaTitle: 'Claude 套餐额度',
  idleLocalSession: '当前无活跃本地 Code/Cowork 会话，正在显示账户套餐额度',
  noLocalOrQuota: '打开 Claude Code/Cowork 会话或等待套餐额度同步。',
  planQuota: '套餐额度',
  quota5h: '5h',
  quota7d: '7d',
  quota5hLabel: '5 小时套餐额度',
  quota7dLabel: '7 天套餐额度',
  quotaOpus: '7 天 Opus 额度',
  quotaSonnet: '7 天 Sonnet 额度',
  quotaCowork: '7 天 Cowork 额度',
  quotaOauth: '7 天 OAuth 应用额度',
  quotaExtra: '额外用量额度',
  quotaUpdated: '额度更新时间',
  quota5hHint: '来自 plan-usage-history.json 的 5 小时滚动套餐用量百分比。',
  quota7dHint: '来自 plan-usage-history.json 的 7 天滚动套餐用量百分比。',
  speed: '速度',
  speedLabel: '估算生成速度',
  speedHint: '基于回合耗时或消息时间戳估算的输出速度（含思考与工具开销下界）。',
  cache: '缓存',
  turnCache: '本轮缓存',
  hit: '会话缓存命中率',
  turnHit: '本轮缓存命中率',
  cacheHint: '整个会话的缓存读取 Token 占总输入 Token 的比例。',
  turnCacheHint: '本轮的缓存读取 Token 占本轮总输入 Token 的比例。',
  context: '上下文',
  latestPrompt: '最近请求上下文',
  tokens: 'Token',
  total: '会话总 Token',
  cost: '估算费用',
  costLabel: '估算 API 等效费用',
  costHint: '按 Anthropic API 标价估算（订阅用户不按 Token 计费）。',
  cacheSavings: '缓存节省估算',
  turns: '轮数',
  steps: '步数',
  calls: '助手步数',
  tools: '工具',
  toolCalls: '工具调用',
  output: '本轮输出',
  turnOutput: '本轮输出 Token',
  turnPrompt: '本轮输入',
  turnCached: '本轮缓存读取',
  sessionOutput: '累计输出',
  cacheWrite: '缓存写入',
  written: '缓存写入 Token',
  streaming: '耗时',
  streamingLabel: '生成耗时',
  performance: '性能指标',
  tokenUsage: 'Token 用量',
  session: '会话信息',
  latestTurn: '最近一轮',
  prompt: '总输入 Token',
  cached: '缓存读取 Token',
  outputTokens: '总输出 Token',
  project: '项目',
  surface: '模式',
  step: count => '第' + count + '步',
  turn: count => '第' + count + '轮',
};

const traditional = {
  claudeTitle: 'Claude',
  showStrip: '顯示統計列',
  showDetails: '檢視詳情',
  hideDetails: '收合詳情',
  dockTitlebar: '置中吸附至 Claude 標題列',
  detach: '解除固定（脫離）',
  foldStrip: '向右收合',
  expandStrip: '展開統計列',
  customizeStrip: '自訂統計列',
  openTerminal: '開啟統一統計終端',
  restoreDefaults: '還原預設值',
  apply: '套用',
  cancel: '取消',
  moveUp: '上移',
  moveDown: '下移',
  customHint: '空間有限時，優先顯示排在上方的項目。',
  enabledCount: '已選 {count} 項',
  refresh: '重新整理',
  quit: '結束',
  waiting: '開啟 Claude 工作階段',
  pending: '等待用量資料',
  unavailable: '暫時無法讀取用量',
  planQuotaTitle: 'Claude 方案額度',
  idleLocalSession: '目前無作用中的本機 Code/Cowork 工作階段，顯示帳號方案額度',
  noLocalOrQuota: '開啟 Claude Code/Cowork 工作階段或等待方案額度同步。',
  planQuota: '方案額度',
  quota5h: '5h',
  quota7d: '7d',
  quota5hLabel: '5 小時方案額度',
  quota7dLabel: '7 天方案額度',
  quotaOpus: '7 天 Opus 額度',
  quotaSonnet: '7 天 Sonnet 額度',
  quotaCowork: '7 天 Cowork 額度',
  quotaOauth: '7 天 OAuth 應用額度',
  quotaExtra: '額外用量額度',
  quotaUpdated: '額度更新時間',
  quota5hHint: '來自 plan-usage-history.json 的 5 小時滾動方案用量百分比。',
  quota7dHint: '來自 plan-usage-history.json 的 7 天滾動方案用量百分比。',
  speed: '速度',
  speedLabel: '估算生成速度',
  speedHint: '依據回合耗時或訊息時間戳估算的輸出速度。',
  cache: '快取',
  turnCache: '本輪快取',
  hit: '工作階段快取命中率',
  turnHit: '本輪快取命中率',
  cacheHint: '整個工作階段的快取讀取 Token 占總輸入 Token 的比例。',
  turnCacheHint: '本輪的快取讀取 Token 占本輪總輸入 Token 的比例。',
  context: '上下文',
  latestPrompt: '最近請求上下文',
  tokens: 'Token',
  total: '工作階段總 Token',
  cost: '估算費用',
  costLabel: '估算 API 等效費用',
  costHint: '依 Anthropic API 標價估算（訂閱用戶不依 Token 計費）。',
  cacheSavings: '快取節省估算',
  turns: '輪數',
  steps: '步數',
  calls: '助手步數',
  tools: '工具',
  toolCalls: '工具呼叫',
  output: '本輪輸出',
  turnOutput: '本輪輸出 Token',
  turnPrompt: '本輪輸入',
  turnCached: '本輪快取讀取',
  sessionOutput: '累計輸出',
  cacheWrite: '快取寫入',
  written: '快取寫入 Token',
  streaming: '耗時',
  streamingLabel: '生成耗時',
  performance: '效能指標',
  tokenUsage: 'Token 用量',
  session: '工作階段資訊',
  latestTurn: '最近一輪',
  prompt: '總輸入 Token',
  cached: '快取讀取 Token',
  outputTokens: '總輸出 Token',
  project: '專案',
  surface: '模式',
  step: count => '第' + count + '步',
  turn: count => '第' + count + '輪',
};

const dictionaries = { en, 'zh-CN': zh, 'zh-TW': traditional };
const THEME_LABELS = [
  'showStrip', 'showDetails', 'hideDetails', 'dockTitlebar', 'detach',
  'foldStrip', 'expandStrip', 'refresh', 'quit', 'customizeStrip', 'openTerminal',
  'restoreDefaults', 'apply', 'cancel', 'moveUp', 'moveDown', 'customHint', 'enabledCount',
  'planQuotaTitle', 'noLocalOrQuota',
];

function resolveLocale(locale) {
  const code = String(locale || '').replaceAll('_', '-').toLowerCase();
  if (!/^zh(?:-|$)/.test(code)) return 'en';
  return /-(?:hant|tw|hk|mo)(?:-|$)/.test(code) ? 'zh-TW' : 'zh-CN';
}

function metricLabels(locale) {
  const d = dictionaries[resolveLocale(locale)];
  return {
    quota5h: d.quota5hLabel,
    quota7d: d.quota7dLabel,
    speed: d.speedLabel,
    cache: d.hit,
    context: d.latestPrompt,
    tokens: d.total,
    cost: d.costLabel,
    turns: d.turns,
    tools: d.toolCalls,
    output: d.turnOutput,
    turnCache: d.turnHit,
    steps: d.calls,
    turnPrompt: d.turnPrompt,
    turnCached: d.turnCached,
    sessionOutput: d.sessionOutput,
    cacheWrite: d.written,
    streaming: d.streamingLabel,
  };
}

function formatModelName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?(?:@.*)?$/i.exec(trimmed);
  if (!match) return trimmed;
  const family = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
  const version = match[3] ? `${match[2]}.${match[3]}` : match[2];
  return `${family} ${version}`;
}

function formatEffort(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === 'xhigh') return 'XHigh';
  return trimmed[0].toUpperCase() + trimmed.slice(1);
}

function pickFiniteNumber(...values) {
  for (const candidate of values) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    if (candidate && typeof candidate === 'object' && typeof candidate.utilization === 'number' && Number.isFinite(candidate.utilization)) {
      return candidate.utilization;
    }
  }
  return null;
}

function normalizeQuota(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw.u && typeof raw.u === 'object' ? { ...raw, ...raw.u } : raw;
  const fiveHour = pickFiniteNumber(source.fiveHour, source.fiveHourPct, source.five_hour, source.fh);
  const sevenDay = pickFiniteNumber(source.sevenDay, source.sevenDayPct, source.seven_day, source.sd);
  const sevenDayOpus = pickFiniteNumber(source.sevenDayOpus, source.seven_day_opus, source.so);
  const sevenDaySonnet = pickFiniteNumber(source.sevenDaySonnet, source.seven_day_sonnet, source.sn);
  const sevenDayCowork = pickFiniteNumber(source.sevenDayCowork, source.seven_day_cowork, source.cw);
  const sevenDayOauth = pickFiniteNumber(source.sevenDayOauth, source.sevenDayOauthApps, source.seven_day_oauth_apps, source.oa);
  const extraUsage = pickFiniteNumber(source.extraUsage, source.extra_usage, source.xu);
  const updatedAt = source.updatedAt || source.timestamp || (Number.isFinite(source.t) ? new Date(source.t).toISOString() : null);

  if ([fiveHour, sevenDay, sevenDayOpus, sevenDaySonnet, sevenDayCowork, sevenDayOauth, extraUsage].every(v => v === null)) {
    return null;
  }
  return {
    fiveHour,
    sevenDay,
    sevenDayOpus,
    sevenDaySonnet,
    sevenDayCowork,
    sevenDayOauth,
    extraUsage,
    updatedAt,
  };
}

function formatQuotaPct(value) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + '%';
}

function formatUsd(value) {
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value === 0) return '$0.00';
  if (value < 0.01) return '$' + value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  if (value < 100) return '$' + (Math.round(value * 100) / 100).toFixed(2);
  return '$' + (Math.round(value * 10) / 10).toFixed(1);
}

function presentation(locale, systemDark, surface) {
  const intl = resolveLocale(locale);
  const dictionary = dictionaries[intl];
  const numbers = new Intl.NumberFormat(intl);
  const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(intl, { style: 'percent', maximumFractionDigits: 1 });

  const fromApp = typeof surface === 'string' && /^#[0-9a-f]{6}$/i.test(surface);
  let dark = Boolean(systemDark);
  if (fromApp) {
    const channels = surface.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    dark = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722 < 120;
  }

  const colors = dark
    ? {
      surface: fromApp ? surface : '#2f2e2b',
      text: '#f5f4ef',
      muted: '#b5b0a6',
      accentText: '#e58459',
      line: '#474641',
      stripLine: '#f5f4ef12',
      stripLineHover: '#f5f4ef29',
      accentSoft: '#443229',
    }
    : {
      surface: fromApp ? surface : '#ffffff',
      text: '#1f1e1b',
      muted: '#6b675f',
      accentText: '#c25731',
      line: '#e6e4de',
      stripLine: '#1f1e1b11',
      stripLineHover: '#1f1e1b26',
      accentSoft: '#faf0eb',
    };

  function count(value, format = numbers) {
    return Number.isFinite(value) ? format.format(value) : '—';
  }

  function seconds(value) {
    return Number.isFinite(value) ? value.toFixed(1) + ' s' : '—';
  }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return date.toLocaleTimeString(intl, { hour: '2-digit', minute: '2-digit' });
  }

  function snapshot(session, error, fallbackQuota) {
    const stats = session?.stats || null;
    const quota = normalizeQuota(fallbackQuota ?? session?.quota ?? stats?.quota);
    const hasLocalActivity = Boolean(
      !session?.quotaOnly &&
      stats && (
        (Number.isFinite(stats.measuredCalls) && stats.measuredCalls > 0) ||
        Boolean(stats.model) ||
        Number.isFinite(stats.tokensPerSecond) ||
        Number.isFinite(stats.hitRate) ||
        Number.isFinite(stats.turnSteps)
      )
    );

    const metrics = [];
    const groups = [];
    function addMetric(kind, label, value, description) {
      if (value !== '—') metrics.push({ kind, label, value, description });
    }

    if (quota) {
      addMetric('quota5h', dictionary.quota5h, formatQuotaPct(quota.fiveHour), dictionary.quota5hHint);
      addMetric('quota7d', dictionary.quota7d, formatQuotaPct(quota.sevenDay), dictionary.quota7dHint);
      const quotaRows = [];
      if (quota.fiveHour !== null) quotaRows.push([dictionary.quota5hLabel, formatQuotaPct(quota.fiveHour)]);
      if (quota.sevenDay !== null) quotaRows.push([dictionary.quota7dLabel, formatQuotaPct(quota.sevenDay)]);
      if (quota.sevenDaySonnet !== null) quotaRows.push([dictionary.quotaSonnet, formatQuotaPct(quota.sevenDaySonnet)]);
      if (quota.sevenDayOpus !== null) quotaRows.push([dictionary.quotaOpus, formatQuotaPct(quota.sevenDayOpus)]);
      if (quota.sevenDayCowork !== null) quotaRows.push([dictionary.quotaCowork, formatQuotaPct(quota.sevenDayCowork)]);
      if (quota.sevenDayOauth !== null) quotaRows.push([dictionary.quotaOauth, formatQuotaPct(quota.sevenDayOauth)]);
      if (quota.extraUsage !== null) quotaRows.push([dictionary.quotaExtra, formatQuotaPct(quota.extraUsage)]);
      if (quota.updatedAt) quotaRows.push([dictionary.quotaUpdated, formatTimestamp(quota.updatedAt)]);
      if (quotaRows.length > 0) groups.push({ title: dictionary.planQuota, rows: quotaRows });
    }

    const rawModel = stats?.model || '';
    const displayModel = formatModelName(rawModel);
    const effort = formatEffort(stats?.effort);

    if (hasLocalActivity && stats) {
      const measured = (stats.measuredCalls || 0) > 0;
      const total = measured && Number.isFinite(stats.promptTokens) && Number.isFinite(stats.outputTokens)
        ? stats.promptTokens + stats.outputTokens
        : null;
      const hitRate = count(stats.hitRate, percent);
      const turnHitRate = count(stats.turnHitRate, percent);
      const rate = Number.isFinite(stats.tokensPerSecond) ? Math.round(stats.tokensPerSecond) + ' tok/s' : '—';
      const costText = formatUsd(stats.costUsd);

      addMetric('speed', '', rate, dictionary.speedHint);
      addMetric('cache', dictionary.cache, hitRate, dictionary.cacheHint);
      addMetric('context', dictionary.context, count(stats.lastPromptTokens, compact), dictionary.latestPrompt);
      addMetric('tokens', dictionary.tokens, count(total, compact), dictionary.total);
      addMetric('cost', '', costText, dictionary.costHint);
      if (Number.isFinite(stats.turns)) addMetric('turns', '', dictionary.turn(count(stats.turns)), dictionary.turns);
      addMetric('tools', dictionary.tools, count(stats.tools), dictionary.toolCalls);
      addMetric('output', dictionary.output, count(stats.turnOutputTokens, compact), dictionary.turnOutput);
      addMetric('turnCache', dictionary.turnCache, turnHitRate, dictionary.turnCacheHint);
      if (Number.isFinite(stats.steps)) addMetric('steps', '', dictionary.step(count(stats.steps)), dictionary.calls);
      addMetric('turnPrompt', dictionary.turnPrompt, count(stats.turnPromptTokens, compact), dictionary.turnPrompt);
      addMetric('turnCached', dictionary.turnCached, count(stats.turnCachedTokens, compact), dictionary.turnCached);
      addMetric('sessionOutput', dictionary.sessionOutput, count(measured ? stats.outputTokens : null, compact), dictionary.outputTokens);
      addMetric('cacheWrite', dictionary.cacheWrite, count(measured ? stats.writtenTokens : null, compact), dictionary.written);
      addMetric('streaming', dictionary.streaming, seconds(stats.streamingSeconds), dictionary.streamingLabel);

      groups.push({
        title: dictionary.performance,
        rows: [
          [dictionary.speedLabel, rate],
          [dictionary.hit, hitRate],
          [dictionary.turnHit, turnHitRate],
          [dictionary.streamingLabel, seconds(stats.streamingSeconds)],
        ],
      });

      const tokenRows = [
        [dictionary.latestPrompt, count(stats.lastPromptTokens)],
        [dictionary.total, count(total)],
        [dictionary.prompt, count(measured ? stats.promptTokens : null)],
        [dictionary.cached, count(measured ? stats.cachedTokens : null)],
        [dictionary.written, count(measured ? stats.writtenTokens : null)],
        [dictionary.outputTokens, count(measured ? stats.outputTokens : null)],
        [dictionary.costLabel, costText],
      ];
      if (Number.isFinite(stats.cacheSavingsUsd) && stats.cacheSavingsUsd > 0) {
        tokenRows.push([dictionary.cacheSavings, formatUsd(stats.cacheSavingsUsd)]);
      }
      groups.push({ title: dictionary.tokenUsage, rows: tokenRows });

      const sessionRows = [
        [dictionary.turns, count(stats.turns)],
        [dictionary.calls, count(stats.steps)],
        [dictionary.toolCalls, count(stats.tools)],
      ];
      if (session?.projectName) sessionRows.unshift([dictionary.project, session.projectName]);
      if (session?.kind) sessionRows.unshift([dictionary.surface, session.kind]);
      groups.push({ title: dictionary.session, rows: sessionRows });

      groups.push({
        title: dictionary.latestTurn,
        rows: [
          [dictionary.turnPrompt, count(stats.turnPromptTokens)],
          [dictionary.turnCached, count(stats.turnCachedTokens)],
          [dictionary.turnOutput, count(stats.turnOutputTokens)],
        ],
      });
    }

    let status;
    let title;
    let conversationTitle;
    let subtitle = '';

    if (error && !quota) {
      status = 'error';
      title = dictionary.unavailable;
      conversationTitle = dictionary.unavailable;
    } else if (hasLocalActivity) {
      status = 'ready';
      title = displayModel || dictionary.pending;
      conversationTitle = session?.title || displayModel || dictionary.claudeTitle;
      subtitle = session?.projectName || '';
    } else if (quota) {
      status = 'quota';
      title = dictionary.claudeTitle;
      conversationTitle = dictionary.planQuotaTitle;
      subtitle = dictionary.idleLocalSession;
    } else {
      status = 'idle';
      title = dictionary.waiting;
      conversationTitle = dictionary.waiting;
      subtitle = dictionary.noLocalOrQuota;
    }

    return {
      bar: {
        status,
        title,
        rawModel,
        effort,
        metrics,
      },
      details: {
        lang: intl,
        dark,
        status,
        conversationTitle,
        subtitle,
        model: displayModel || rawModel,
        rawModel,
        effort,
        quota,
        groups,
        metrics,
      },
    };
  }

  return {
    theme: {
      colors,
      labels: Object.fromEntries(THEME_LABELS.map(key => [key, dictionary[key]])),
    },
    snapshot,
  };
}

module.exports = {
  presentation,
  metricLabels,
  resolveLocale,
  formatModelName,
  formatEffort,
  normalizeQuota,
  formatQuotaPct,
  formatUsd,
};
