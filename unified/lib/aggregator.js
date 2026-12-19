'use strict';

const {
  HARNESSES,
  HARNESS_META,
  HARNESS_TO_PLATFORM,
  COLORS,
  isIsoDay,
} = require('./schema');

const NUMERIC_FIELDS = Object.freeze([
  'tokens', 'inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens',
  'outputTokens', 'reasoningTokens', 'requests', 'turns', 'tools',
  'generatedTokens', 'generationMs', 'timedRequests',
  'firstTokenMs', 'firstTokenCount', 'toolMs',
  'usd', 'cacheSavingsUsd',
]);

const CSV_COLUMNS = Object.freeze([
  'harness', 'platform', 'sessionId', 'sessionTitle', 'kind', 'parentSessionId',
  'archived', 'projectKey', 'projectName', 'day', 'model', 'modelLabel',
  'requests', 'turns', 'tools',
  'inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens',
  'outputTokens', 'reasoningTokens', 'totalTokens',
  'generatedTokens', 'generationMs', 'timedRequests',
  'firstTokenMs', 'firstTokenCount', 'toolMs',
  'usd', 'cacheSavingsUsd', 'costComplete', 'partial', 'lastActivityAt',
]);

const SORTABLE_SESSION_FIELDS = new Set([
  'tokens', 'inputTokens', 'outputTokens', 'cachedInputTokens',
  'requests', 'turns', 'tools', 'usd', 'cacheHit', 'genSpeed',
  'lastActivityAt', 'lastDay', 'sessionTitle', 'harness',
]);

function createAccumulator() {
  return {
    tokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    requests: 0,
    turns: 0,
    tools: 0,
    generatedTokens: 0,
    generationMs: 0,
    timedRequests: 0,
    firstTokenMs: 0,
    firstTokenCount: 0,
    toolMs: 0,
    usd: 0,
    cacheSavingsUsd: 0,
    costComplete: true,
    partial: false,
    cacheHit: null,
    genSpeed: null,
    avgTtftMs: null,
  };
}

function addRecordToAcc(acc, rec) {
  acc.tokens += rec.totalTokens || 0;
  acc.inputTokens += rec.inputTokens || 0;
  acc.cachedInputTokens += rec.cachedInputTokens || 0;
  acc.cacheWriteInputTokens += rec.cacheWriteInputTokens || 0;
  acc.outputTokens += rec.outputTokens || 0;
  acc.reasoningTokens += rec.reasoningTokens || 0;
  acc.requests += rec.requests || 0;
  acc.turns += rec.turns || 0;
  acc.tools += rec.tools || 0;
  acc.generatedTokens += rec.generatedTokens || 0;
  acc.generationMs += rec.generationMs || 0;
  acc.timedRequests += rec.timedRequests || 0;
  acc.firstTokenMs += rec.firstTokenMs || 0;
  acc.firstTokenCount += rec.firstTokenCount || 0;
  acc.toolMs += rec.toolMs || 0;
  acc.usd += rec.usd || 0;
  acc.cacheSavingsUsd += rec.cacheSavingsUsd || 0;
  if (rec.costComplete === false) acc.costComplete = false;
  if (rec.partial) acc.partial = true;
}

function finalizeAcc(acc) {
  acc.cacheHit = acc.inputTokens > 0 ? acc.cachedInputTokens / acc.inputTokens : null;
  acc.genSpeed = acc.generationMs > 0 ? (acc.generatedTokens * 1000) / acc.generationMs : null;
  acc.avgTtftMs = acc.firstTokenCount > 0 ? acc.firstTokenMs / acc.firstTokenCount : null;
  return acc;
}

function toSet(value) {
  if (!value) return null;
  if (value instanceof Set) return value.size ? value : null;
  if (Array.isArray(value)) {
    const s = new Set(value.filter(Boolean));
    return s.size ? s : null;
  }
  return null;
}

function filterRecords(records = [], filters = {}) {
  const from = isIsoDay(filters.from) ? filters.from : null;
  const to = isIsoDay(filters.to) ? filters.to : null;
  const harnesses = toSet(filters.harnesses);
  const platforms = toSet(filters.platforms);
  const models = toSet(filters.models);
  const projects = toSet(filters.projects);
  const kind = typeof filters.kind === 'string' && filters.kind ? filters.kind : null;
  const search = typeof filters.search === 'string' && filters.search.trim()
    ? filters.search.trim().toLowerCase()
    : null;

  return records.filter(rec => {
    if (!rec || typeof rec !== 'object') return false;
    const platform = rec.platform || HARNESS_TO_PLATFORM[rec.harness];
    if (harnesses && !harnesses.has(rec.harness)) return false;
    if (platforms && !platforms.has(platform)) return false;
    if (kind && rec.kind !== kind) return false;
    if (models && !models.has(rec.model) && !models.has(rec.modelLabel)) return false;
    if (projects && !projects.has(rec.projectKey) && !projects.has(rec.projectName)) return false;
    if ((from || to)) {
      if (!isIsoDay(rec.day)) return false;
      if (from && rec.day < from) return false;
      if (to && rec.day > to) return false;
    }
    if (search) {
      const hay = [
        rec.sessionTitle,
        rec.sessionId,
        rec.projectName,
        rec.model,
        rec.modelLabel,
        rec.harness,
        platform,
      ].join('\n').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

function buildRootSessionMap(records) {
  // Key sessions by `${harness}:${sessionId}` to guarantee cross-harness isolation.
  const metaByKey = new Map();
  for (const rec of records) {
    const key = `${rec.harness}:${rec.sessionId}`;
    if (!metaByKey.has(key)) {
      metaByKey.set(key, {
        key,
        harness: rec.harness,
        platform: rec.platform || HARNESS_TO_PLATFORM[rec.harness],
        sessionId: rec.sessionId,
        sessionTitle: rec.sessionTitle || '',
        kind: rec.kind || 'chat',
        parentSessionId: rec.parentSessionId || null,
        archived: Boolean(rec.archived),
        projectKey: rec.projectKey || 'unknown',
        projectName: rec.projectName || '',
      });
    } else {
      const existing = metaByKey.get(key);
      if (!existing.sessionTitle && rec.sessionTitle) existing.sessionTitle = rec.sessionTitle;
      if (existing.projectKey === 'unknown' && rec.projectKey && rec.projectKey !== 'unknown') {
        existing.projectKey = rec.projectKey;
        existing.projectName = rec.projectName || '';
      }
    }
  }

  const rootMap = new Map();
  for (const entry of metaByKey.values()) {
    if (rootMap.has(entry.key)) continue;
    const chain = [];
    const seen = new Set();
    let current = entry;
    while (current.parentSessionId && !rootMap.has(current.key) && !seen.has(current.key)) {
      const parentKey = `${current.harness}:${current.parentSessionId}`;
      const parent = metaByKey.get(parentKey);
      if (!parent) break;
      seen.add(current.key);
      chain.push(current);
      current = parent;
    }
    const resolvedRoot = rootMap.get(current.key) || current;
    let inCycle = false;
    for (const node of chain) {
      if (node === resolvedRoot) inCycle = true;
      rootMap.set(node.key, inCycle ? node : resolvedRoot);
    }
    rootMap.set(resolvedRoot.key, resolvedRoot);
  }

  return rootMap;
}

function computeCalendarLevels(byDateRows) {
  const activeTokens = byDateRows
    .filter(r => r.day !== 'unknown' && r.tokens > 0)
    .map(r => r.tokens)
    .sort((a, b) => a - b);

  const q = frac => {
    if (!activeTokens.length) return 0;
    const idx = Math.min(activeTokens.length - 1, Math.floor(frac * (activeTokens.length - 1)));
    return activeTokens[idx];
  };
  const q1 = q(0.25);
  const q2 = q(0.50);
  const q3 = q(0.75);

  return byDateRows
    .filter(r => r.day !== 'unknown')
    .map(r => {
      let level = 0;
      if (r.tokens > 0) {
        if (r.tokens <= q1) level = 1;
        else if (r.tokens <= q2) level = 2;
        else if (r.tokens <= q3) level = 3;
        else level = 4;
      }
      return {
        day: r.day,
        tokens: r.tokens,
        requests: r.requests,
        usd: r.usd,
        level,
        byPlatform: {
          gpt: r.byHarness.codex || 0,
          claude: r.byHarness.claude || 0,
          gemini: r.byHarness.antigravity || 0,
        },
      };
    });
}

function aggregateAnalytics(allRecords = [], options = {}) {
  const mergeSubagents = options.mergeSubagents === true || options.groupAgents === true;
  const filtered = filterRecords(allRecords, options);

  // Compute available facet values from allRecords (or filtered) so UI filter menus stay populated.
  const facetModels = new Map();
  const facetProjects = new Map();
  for (const rec of allRecords) {
    if (!rec) continue;
    if (rec.model && !facetModels.has(rec.model)) {
      facetModels.set(rec.model, { model: rec.model, modelLabel: rec.modelLabel || rec.model, harness: rec.harness });
    }
    const pk = rec.projectKey || 'unknown';
    if (!facetProjects.has(pk)) {
      facetProjects.set(pk, { projectKey: pk, projectName: rec.projectName || (pk === 'unknown' ? 'Unknown' : pk) });
    }
  }

  const rootMap = mergeSubagents ? buildRootSessionMap(filtered) : null;
  const totals = createAccumulator();
  const totalSessionKeys = new Set();

  const harnessMap = new Map();
  for (const id of HARNESSES) {
    const meta = HARNESS_META[id];
    harnessMap.set(id, {
      harness: id,
      platform: meta.platform,
      label: meta.displayName,
      platformLabel: meta.platformLabel,
      color: COLORS[meta.platform],
      ...createAccumulator(),
      _sessions: new Set(),
    });
  }

  const modelMap = new Map();
  const projectMap = new Map();
  const dateMap = new Map();
  const sessionMap = new Map();

  for (const rec of filtered) {
    const platform = rec.platform || HARNESS_TO_PLATFORM[rec.harness];
    const rawSessionKey = `${rec.harness}:${rec.sessionId}`;
    const rootInfo = mergeSubagents ? rootMap.get(rawSessionKey) : null;
    const effectiveSessionKey = rootInfo ? rootInfo.key : rawSessionKey;
    const effectiveProjectKey = rootInfo ? rootInfo.projectKey : (rec.projectKey || 'unknown');
    const effectiveProjectName = rootInfo ? rootInfo.projectName : (rec.projectName || '');

    addRecordToAcc(totals, rec);
    totalSessionKeys.add(effectiveSessionKey);

    // By harness
    const hBucket = harnessMap.get(rec.harness);
    if (hBucket) {
      addRecordToAcc(hBucket, rec);
      hBucket._sessions.add(effectiveSessionKey);
    }

    // By model (scoped by harness + model so cross-harness attribution is preserved)
    const modelKey = `${rec.harness}:${rec.model}`;
    let mBucket = modelMap.get(modelKey);
    if (!mBucket) {
      mBucket = {
        model: rec.model,
        modelLabel: rec.modelLabel || rec.model,
        harness: rec.harness,
        platform,
        color: COLORS[platform],
        ...createAccumulator(),
        _sessions: new Set(),
      };
      modelMap.set(modelKey, mBucket);
    }
    addRecordToAcc(mBucket, rec);
    mBucket._sessions.add(effectiveSessionKey);

    // By project
    let pBucket = projectMap.get(effectiveProjectKey);
    if (!pBucket) {
      pBucket = {
        projectKey: effectiveProjectKey,
        projectName: effectiveProjectName || (effectiveProjectKey === 'unknown' ? 'Unknown' : effectiveProjectKey),
        ...createAccumulator(),
        _harnesses: new Set(),
        _sessions: new Set(),
      };
      projectMap.set(effectiveProjectKey, pBucket);
    } else if (!pBucket.projectName && effectiveProjectName) {
      pBucket.projectName = effectiveProjectName;
    }
    addRecordToAcc(pBucket, rec);
    pBucket._harnesses.add(rec.harness);
    pBucket._sessions.add(effectiveSessionKey);

    // By date
    const dayKey = rec.day || 'unknown';
    let dBucket = dateMap.get(dayKey);
    if (!dBucket) {
      dBucket = {
        day: dayKey,
        ...createAccumulator(),
        byHarness: { codex: 0, claude: 0, antigravity: 0 },
        _sessions: new Set(),
      };
      dateMap.set(dayKey, dBucket);
    }
    addRecordToAcc(dBucket, rec);
    dBucket.byHarness[rec.harness] = (dBucket.byHarness[rec.harness] || 0) + (rec.totalTokens || 0);
    dBucket._sessions.add(effectiveSessionKey);

    // By session
    let sBucket = sessionMap.get(effectiveSessionKey);
    if (!sBucket) {
      sBucket = {
        id: rootInfo ? rootInfo.sessionId : rec.sessionId,
        sessionId: rootInfo ? rootInfo.sessionId : rec.sessionId,
        sessionTitle: (rootInfo ? rootInfo.sessionTitle : rec.sessionTitle) || '',
        harness: rec.harness,
        platform,
        color: COLORS[platform],
        kind: (rootInfo ? rootInfo.kind : rec.kind) || 'chat',
        parentSessionId: rootInfo ? rootInfo.parentSessionId : rec.parentSessionId,
        archived: Boolean(rootInfo ? rootInfo.archived : rec.archived),
        projectKey: effectiveProjectKey,
        projectName: effectiveProjectName,
        ...createAccumulator(),
        lastDay: isIsoDay(rec.day) ? rec.day : null,
        lastActivityAt: rec.lastActivityAt || null,
        _models: new Set(),
        _subagents: new Set(),
      };
      sessionMap.set(effectiveSessionKey, sBucket);
    }
    addRecordToAcc(sBucket, rec);
    if (rec.modelLabel || rec.model) sBucket._models.add(rec.modelLabel || rec.model);
    if (rootInfo && rawSessionKey !== effectiveSessionKey) sBucket._subagents.add(rec.sessionId);
    if (isIsoDay(rec.day) && (!sBucket.lastDay || rec.day > sBucket.lastDay)) sBucket.lastDay = rec.day;
    if (rec.lastActivityAt && (!sBucket.lastActivityAt || rec.lastActivityAt > sBucket.lastActivityAt)) {
      sBucket.lastActivityAt = rec.lastActivityAt;
    }
  }

  finalizeAcc(totals);
  totals.sessions = totalSessionKeys.size;
  const totalTokensDenom = totals.tokens > 0 ? totals.tokens : 0;

  const byHarness = [...harnessMap.values()].map(item => {
    finalizeAcc(item);
    const sessions = item._sessions.size;
    delete item._sessions;
    return {
      ...item,
      sessions,
      share: totalTokensDenom > 0 ? item.tokens / totalTokensDenom : 0,
    };
  });

  const byModel = [...modelMap.values()]
    .map(item => {
      finalizeAcc(item);
      const sessions = item._sessions.size;
      delete item._sessions;
      return {
        ...item,
        sessions,
        share: totalTokensDenom > 0 ? item.tokens / totalTokensDenom : 0,
      };
    })
    .sort((a, b) => b.tokens - a.tokens);

  const byProject = [...projectMap.values()]
    .map(item => {
      finalizeAcc(item);
      const harnesses = [...item._harnesses];
      const sessions = item._sessions.size;
      delete item._harnesses;
      delete item._sessions;
      return {
        ...item,
        harnesses,
        sessions,
        share: totalTokensDenom > 0 ? item.tokens / totalTokensDenom : 0,
      };
    })
    .sort((a, b) => b.tokens - a.tokens);

  const byDate = [...dateMap.values()]
    .map(item => {
      finalizeAcc(item);
      const sessions = item._sessions.size;
      delete item._sessions;
      return { ...item, sessions };
    })
    .sort((a, b) => a.day.localeCompare(b.day));

  const calendar = computeCalendarLevels(byDate);

  // Finalize, sort, and paginate sessions.
  const allSessions = [...sessionMap.values()].map(item => {
    finalizeAcc(item);
    const models = [...item._models];
    const subagentCount = item._subagents.size;
    delete item._models;
    delete item._subagents;
    return { ...item, models, subagentCount };
  });

  const sortField = SORTABLE_SESSION_FIELDS.has(options.sort) ? options.sort : 'tokens';
  const dir = options.dir === 'asc' ? 'asc' : 'desc';
  const sign = dir === 'asc' ? 1 : -1;

  allSessions.sort((a, b) => {
    const va = a[sortField];
    const vb = b[sortField];
    if (va === vb) return (b.tokens - a.tokens) || a.sessionId.localeCompare(b.sessionId);
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string' && typeof vb === 'string') return va.localeCompare(vb) * sign;
    return ((va < vb ? -1 : 1) * sign);
  });

  const rawPageSize = Number.parseInt(options.pageSize, 10);
  const pageSize = Number.isFinite(rawPageSize) ? Math.min(500, Math.max(1, rawPageSize)) : 50;
  const totalSessions = allSessions.length;
  const totalPages = Math.max(1, Math.ceil(totalSessions / pageSize));
  const rawPage = Number.parseInt(options.page, 10);
  const page = Number.isFinite(rawPage) ? Math.min(totalPages, Math.max(1, rawPage)) : 1;
  const start = (page - 1) * pageSize;
  const items = allSessions.slice(start, start + pageSize);

  return {
    totals,
    byHarness,
    byModel,
    byProject,
    byDate,
    calendar,
    facets: {
      harnesses: [...HARNESSES],
      models: [...facetModels.values()].sort((a, b) => a.modelLabel.localeCompare(b.modelLabel)),
      projects: [...facetProjects.values()].sort((a, b) => a.projectName.localeCompare(b.projectName)),
    },
    sessions: {
      items,
      total: totalSessions,
      page,
      pageSize,
      totalPages,
      sort: sortField,
      dir,
    },
  };
}

function escapeCsvCell(value) {
  const raw = value == null ? '' : String(value);
  // Neutralize spreadsheet formula injection for leading = + - @ or control chars.
  const safe = /^\s*[=+\-@\t\r\n]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function exportCsv(records = []) {
  const header = CSV_COLUMNS.join(',');
  const lines = [header];
  for (const rec of records) {
    lines.push(CSV_COLUMNS.map(col => escapeCsvCell(rec?.[col])).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

module.exports = {
  NUMERIC_FIELDS,
  CSV_COLUMNS,
  filterRecords,
  aggregateAnalytics,
  escapeCsvCell,
  exportCsv,
};
