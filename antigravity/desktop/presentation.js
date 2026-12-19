'use strict';

const en = {
  showStrip: 'Show usage bar', dockTitlebar: 'Center in the Antigravity title bar', detach: 'Detach',
  foldStrip: 'Collapse bar', customizeStrip: 'Customize usage bar', restoreDefaults: 'Restore defaults',
  apply: 'Apply', cancel: 'Cancel', moveUp: 'Move up', moveDown: 'Move down',
  customHint: 'Higher items appear first when space is limited.', enabledCount: '{count} selected',
  expandStrip: 'Restore bar', refresh: 'Refresh', quit: 'Quit', waiting: 'Open a conversation',
  pending: 'Waiting for usage', unavailable: 'Usage unavailable', cache: 'Chat cache', turnCache: 'Round cache',
  ttft: 'First token', output: 'Round output', session: 'Conversation', performance: 'Performance',
  tokenUsage: 'Token usage', total: 'Total tokens',
  prompt: 'Input tokens', hit: 'Session cache hit rate', cached: 'Cached input tokens', written: 'Cache write tokens',
  outputTokens: 'Output tokens', reasoning: 'Reasoning tokens', rate: 'Generation speed',
  streaming: 'Streaming time', latestPrompt: 'Latest request input', calls: 'Model steps', turns: 'Rounds',
  toolCalls: 'Tool calls', rateHint: 'Output tokens divided by streaming time for the latest model call.',
  latestTurn: 'Latest round', turnHit: 'Round cache hit rate', turnSteps: 'Steps this round',
  turnPrompt: 'Round input', turnCached: 'Round cached input', sessionOutput: 'Session output', reasoningShort: 'Reasoning',
  context: 'Context', tokens: 'Tokens', tools: 'Tools',
  step: count => 'Step ' + count, turn: count => 'Round ' + count,
  cacheHint: 'Cached input divided by total input for this conversation.',
  turnCacheHint: 'Cached input divided by total input for the latest round.',
};

const zh = {
  showStrip: '显示统计条', dockTitlebar: '居中吸附到标题栏', detach: '取消吸附',
  foldStrip: '向右收起', customizeStrip: '自定义统计条', restoreDefaults: '恢复默认',
  apply: '应用', cancel: '取消', moveUp: '上移', moveDown: '下移',
  customHint: '空间有限时，优先显示排在上方的项目。', enabledCount: '已选 {count} 项',
  expandStrip: '恢复统计条', refresh: '刷新', quit: '退出', waiting: '打开一个会话',
  pending: '等待用量数据', unavailable: '用量暂不可读', cache: '会话缓存', turnCache: '本轮缓存',
  ttft: '首字等待', output: '本轮输出', session: '会话', performance: '性能',
  tokenUsage: 'Token 用量', total: '累计 Token',
  prompt: '输入 Token', hit: '会话缓存命中率', cached: '缓存读取 Token', written: '缓存写入 Token',
  outputTokens: '输出 Token', reasoning: '推理 Token', rate: '生成速度',
  streaming: '生成耗时', latestPrompt: '最近请求输入', calls: '模型步数', turns: '对话轮数',
  toolCalls: '工具调用', rateHint: '最近一次模型调用的输出 Token 除以流式生成耗时。',
  latestTurn: '本轮', turnHit: '本轮缓存命中率', turnSteps: '本轮步数', turnPrompt: '本轮输入',
  turnCached: '本轮缓存读取', sessionOutput: '累计输出', reasoningShort: '推理',
  context: '上下文', tokens: 'Token', tools: '工具',
  step: count => '第' + count + '步', turn: count => '第' + count + '轮',
  cacheHint: '整个会话的缓存读取 Token 占输入 Token 的比例。',
  turnCacheHint: '本轮的缓存读取 Token 占本轮输入 Token 的比例。',
};

const traditional = {
  showStrip: '顯示統計列', dockTitlebar: '置中吸附至標題列', detach: '解除吸附',
  foldStrip: '向右收合', customizeStrip: '自訂統計列', restoreDefaults: '還原預設值',
  apply: '套用', cancel: '取消', moveUp: '上移', moveDown: '下移',
  customHint: '空間有限時，優先顯示排在上方的項目。', enabledCount: '已選 {count} 項',
  expandStrip: '展開統計列', refresh: '重新整理', quit: '結束', waiting: '開啟對話',
  pending: '等待用量資料', unavailable: '暫時無法讀取用量', cache: '對話快取', turnCache: '本輪快取',
  ttft: '首字等待', output: '本輪輸出', session: '對話', performance: '效能',
  tokenUsage: 'Token 用量', total: '累計 Token',
  prompt: '輸入 Token', hit: '對話快取命中率', cached: '快取讀取 Token', written: '快取寫入 Token',
  outputTokens: '輸出 Token', reasoning: '推理 Token', rate: '生成速度',
  streaming: '生成時間', latestPrompt: '最近請求輸入', calls: '模型步數', turns: '對話輪數',
  toolCalls: '工具呼叫', rateHint: '最近一次模型呼叫的輸出 Token 除以串流生成時間。',
  latestTurn: '本輪', turnHit: '本輪快取命中率', turnSteps: '本輪步數', turnPrompt: '本輪輸入',
  turnCached: '本輪快取讀取', sessionOutput: '累計輸出', reasoningShort: '推理',
  context: '上下文', tokens: 'Token', tools: '工具',
  step: count => '第' + count + '步', turn: count => '第' + count + '輪',
  cacheHint: '整個對話的快取讀取 Token 占輸入 Token 的比例。',
  turnCacheHint: '本輪的快取讀取 Token 占本輪輸入 Token 的比例。',
};

const dictionaries = { en, 'zh-CN': zh, 'zh-TW': traditional };
const labels = ['showStrip', 'dockTitlebar', 'detach', 'foldStrip', 'expandStrip', 'refresh', 'quit',
  'customizeStrip', 'restoreDefaults', 'apply', 'cancel', 'moveUp', 'moveDown', 'customHint', 'enabledCount'];

function resolveLocale(locale) {
  const code = String(locale || '').replaceAll('_', '-').toLowerCase();
  if (!/^zh(?:-|$)/.test(code)) return 'en';
  return /-(?:hant|tw|hk|mo)(?:-|$)/.test(code) ? 'zh-TW' : 'zh-CN';
}

function metricLabels(locale) {
  const d = dictionaries[resolveLocale(locale)];
  return {
    rate: d.rate, cache: d.hit, turnCache: d.turnHit, context: d.latestPrompt, tokens: d.total,
    steps: d.calls, turns: d.turns, tools: d.toolCalls, ttft: d.ttft, output: d.output,
    turnSteps: d.turnSteps, turnPrompt: d.turnPrompt, turnCached: d.turnCached,
    sessionOutput: d.sessionOutput, reasoning: d.reasoning, streaming: d.streaming,
  };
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
    ? { surface: fromApp ? surface : '#202228', text: '#f0f1f6', muted: '#b0b4c1', accentText: '#a8bfff',
      line: '#414550', stripLine: '#f0f1f614', stripLineHover: '#f0f1f62b', accentSoft: '#2e3854' }
    : { surface: fromApp ? surface : '#f8f9fc', text: '#21242b', muted: '#525b6b', accentText: '#3459ac',
      line: '#dce1ea', stripLine: '#21242b11', stripLineHover: '#21242b26', accentSoft: '#edf2ff' };

  function count(value, format = numbers) {
    return Number.isFinite(value) ? format.format(value) : '—';
  }

  function seconds(value) {
    return Number.isFinite(value) ? value.toFixed(1) + ' s' : '—';
  }

  function snapshot(session, error) {
    const stats = session?.stats;
    const metrics = [];
    const groups = [];
    const heading = error ? dictionary.unavailable : session ? dictionary.pending : dictionary.waiting;
    const model = stats?.model || '';
    const effort = stats?.effort || '';
    if (stats) {
      const measured = stats.measuredCalls > 0;
      const total = measured ? stats.promptTokens + stats.outputTokens : null;
      const hitRate = count(stats.hitRate, percent);
      const turnHitRate = count(stats.turnHitRate, percent);
      const rate = Number.isFinite(stats.tokensPerSecond) ? Math.round(stats.tokensPerSecond) + ' token/s' : '—';
      function addMetric(kind, label, value, description) {
        if (value !== '—') metrics.push({ kind, label, value, description });
      }
      addMetric('rate', '', rate, dictionary.rateHint);
      addMetric('cache', dictionary.cache, hitRate, dictionary.cacheHint);
      addMetric('turnCache', dictionary.turnCache, turnHitRate, dictionary.turnCacheHint);
      addMetric('context', dictionary.context, count(stats.lastPromptTokens, compact), dictionary.latestPrompt);
      addMetric('tokens', dictionary.tokens, count(total, compact), dictionary.total);
      if (Number.isFinite(stats.steps)) addMetric('steps', '', dictionary.step(count(stats.steps)), dictionary.calls);
      if (Number.isFinite(stats.turns)) addMetric('turns', '', dictionary.turn(count(stats.turns)), dictionary.turns);
      addMetric('tools', dictionary.tools, count(stats.tools), dictionary.toolCalls);
      addMetric('ttft', dictionary.ttft, seconds(stats.firstTokenSeconds), dictionary.ttft);
      addMetric('output', dictionary.output, count(stats.turnOutputTokens, compact), dictionary.output);
      addMetric('turnSteps', dictionary.turnSteps, count(stats.turnSteps), dictionary.turnSteps);
      addMetric('turnPrompt', dictionary.turnPrompt, count(stats.turnPromptTokens, compact), dictionary.turnPrompt);
      addMetric('turnCached', dictionary.turnCached, count(stats.turnCachedTokens, compact), dictionary.turnCached);
      addMetric('sessionOutput', dictionary.sessionOutput, count(measured ? stats.outputTokens : null, compact), dictionary.outputTokens);
      addMetric('reasoning', dictionary.reasoningShort, count(measured ? stats.reasoningTokens : null, compact), dictionary.reasoning);
      addMetric('streaming', dictionary.streaming, seconds(stats.streamingSeconds), dictionary.streaming);
      groups.push({ title: dictionary.performance, rows: [
        [dictionary.rate, rate], [dictionary.ttft, seconds(stats.firstTokenSeconds)],
        [dictionary.streaming, seconds(stats.streamingSeconds)], [dictionary.hit, hitRate],
        [dictionary.turnHit, turnHitRate],
      ] });
      groups.push({ title: dictionary.tokenUsage, rows: [
        [dictionary.latestPrompt, count(stats.lastPromptTokens)],
        [dictionary.total, count(total)],
        [dictionary.prompt, count(measured ? stats.promptTokens : null)],
        [dictionary.cached, count(measured ? stats.cachedTokens : null)],
        [dictionary.written, count(measured ? stats.writtenTokens : null)],
        [dictionary.outputTokens, count(measured ? stats.outputTokens : null)],
        [dictionary.reasoning, count(measured ? stats.reasoningTokens : null)],
      ] });
      groups.push({ title: dictionary.session, rows: [
        [dictionary.turns, count(stats.turns)], [dictionary.calls, count(stats.steps)],
        [dictionary.toolCalls, count(stats.tools)],
      ] });
      groups.push({ title: dictionary.latestTurn, rows: [
        [dictionary.turnSteps, count(stats.turnSteps)], [dictionary.turnPrompt, count(stats.turnPromptTokens)],
        [dictionary.turnCached, count(stats.turnCachedTokens)], [dictionary.output, count(stats.turnOutputTokens)],
      ] });
    }
    return {
      bar: { title: model || heading, effort, metrics },
      details: { lang: intl, dark, conversationTitle: session?.title || heading,
        model, effort, groups, metrics },
    };
  }

  return { theme: { colors, labels: Object.fromEntries(labels.map(key => [key, dictionary[key]])) }, snapshot };
}

module.exports = { presentation, metricLabels };
