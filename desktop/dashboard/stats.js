'use strict';

const UsageStats = (() => {
  const numbers = ['tokens', 'requests', 'input', 'cached', 'writes', 'output', 'reasoning', 'usd', 'savings',
    'generated', 'generationMs', 'timedRequests', 'firstTokenMs', 'firstTokenCount', 'toolMs'];
  const formatDay = d => d.toISOString().slice(0, 10);
  const DAY = 86400000;

  function total() {
    return { ...Object.fromEntries(numbers.map(key => [key, 0])), hit: null, speed: null, ttft: null, partial: false };
  }
  function add(group, row) {
    for (const k of numbers) group[k] += row[k] || 0;
    group.partial ||= Boolean(row.partial);
    group.hit = group.input ? group.cached / group.input : null;
    group.speed = group.generationMs ? group.generated * 1000 / group.generationMs : null;
    group.ttft = group.firstTokenCount ? group.firstTokenMs / group.firstTokenCount : null;
  }
  function bucket(map, key, label) {
    if (!map.has(key)) map.set(key, { key, label, ...total() });
    return map.get(key);
  }
  function sessionsById(sessions) {
    if (sessions instanceof Map) return sessions;
    const byId = new Map();
    for (const chat of sessions) byId.set(chat.id, chat);
    return byId;
  }

  function groupSessions(sessions, filters = {}) {
    const byId = sessionsById(sessions);
    if (!filters.groupAgents || filters.kind) return byId;
    const roots = new Map();
    for (const chat of byId.values()) {
      if (roots.has(chat.id)) continue;
      const chain = new Set();
      let root = chat;
      while (root.kind === 'agent' && !roots.has(root.id) && !chain.has(root)) {
        const parent = byId.get(root.parentThreadId);
        if (!parent || parent.unavailable) break;
        chain.add(root);
        root = parent;
      }
      root = roots.get(root.id) || root;
      // A cycle has no reliable owner. Keep each member as a separate conversation.
      let cycle = false;
      for (const child of chain) {
        cycle ||= child === root;
        roots.set(child.id, cycle ? child : root);
      }
      roots.set(root.id, root);
    }
    return roots;
  }

  // Map selected subagents and their projects to the visible parents when grouping.
  function groupSelection(sessions, filters) {
    const byId = sessionsById(sessions), roots = groupSessions(byId, filters);
    const ids = new Set([...filters.ids].map(id => roots.get(id)?.id || id));
    const projects = new Set();
    if (filters.projects.size) {
      for (const [id, chat] of byId) {
        if (!filters.projects.has(chat.projectKey || 'unknown')) continue;
        if (filters.ids.size && !filters.ids.has(id)) continue;
        projects.add(roots.get(id).projectKey || 'unknown');
      }
    }
    return { ...filters, ids, projects: projects.size ? projects : filters.projects };
  }

  function aggregate(sessions, filters = {}) {
    const all = total(), chats = new Map(), dates = new Map(), models = new Map(), projects = new Map();
    const byId = sessionsById(sessions);
    const roots = groupSessions(byId, filters);
    const detail = [];
    for (const chat of byId.values()) {
      const root = roots.get(chat.id);
      const projectKey = root.projectKey || 'unknown', projectName = root.projectName || '';
      if (filters.ids?.size && !filters.ids.has(chat.id) && !filters.ids.has(root.id)) continue;
      if (filters.kind && filters.kind !== chat.kind) continue;
      if (filters.projects?.size && !filters.projects.has(projectKey)) continue;
      let byChat;
      for (const row of chat.rows || []) {
        if (filters.models?.size && !filters.models.has(row.model)) continue;
        if ((filters.from || filters.to) && (row.day === 'unknown' ||
            (filters.from && row.day < filters.from) || (filters.to && row.day > filters.to))) continue;
        if (!byChat) {
          byChat = bucket(chats, root.id, root.title);
          byChat.kind = root.kind;
          byChat.archived = root.archived;
          byChat.projectKey = projectKey;
          byChat.projectName = projectName;
          byChat.agents = (byChat.agents || 0) + Number(chat !== root);
          if (!filters.models?.size && !filters.from && !filters.to) {
            byChat.turns = (byChat.turns || 0) + (chat.turns || 0);
            byChat.tools = (byChat.tools || 0) + (chat.tools || 0);
          }
        }
        byChat.last = row.day > (byChat.last || '') && row.day !== 'unknown' ? row.day : byChat.last;
        const byProject = bucket(projects, projectKey, projectName);
        const byModel = bucket(models, row.model, row.label);
        const byDay = bucket(dates, row.day, row.day);
        byDay.parts ||= new Map();
        const part = bucket(byDay.parts, row.model, row.label);
        for (const group of [all, byChat, byProject, byDay, byModel, part]) add(group, row);
        detail.push({ id: chat.id, title: chat.title, kind: chat.kind, groupTitle: root.title,
          projectName: chat.projectName || projectName, ...row });
      }
    }
    const descending = (a, b) => b.tokens - a.tokens;
    return { all, detail, chats: [...chats.values()].sort(descending), models: [...models.values()].sort(descending),
      projects: [...projects.values()].sort(descending), dates: [...dates.values()].sort((a, b) => a.key.localeCompare(b.key)) };
  }

  // Calendar arithmetic uses UTC midnight on already-local date keys to avoid DST gaps.
  function timeline(report, filters, today) {
    const days = report.dates.filter(day => day.key !== 'unknown');
    if (!days.length) return [];
    const from = Date.parse(filters.from || days[0].key);
    const to = Date.parse(filters.to || (filters.from ? today : days.at(-1).key));
    if (!Number.isFinite(from + to) || from > to) return [];
    const stride = Math.max(1, Math.ceil(((to - from) / DAY + 1) / 84));
    const series = [];
    for (let time = from; time <= to; time += DAY * stride) {
      series.push({ ...total(), parts: new Map(), key: formatDay(new Date(time)),
        end: formatDay(new Date(Math.min(to, time + (stride - 1) * DAY))) });
    }
    for (const day of days) {
      const point = series[Math.floor((Date.parse(day.key) - from) / (DAY * stride))];
      if (!point) continue;
      add(point, day);
      for (const part of day.parts.values()) add(bucket(point.parts, part.key, part.label), part);
    }
    return series;
  }

  function csv(rows) {
    const keys = ['title', 'kind', 'projectName', 'groupTitle', 'day', 'model', ...numbers, 'partial'];
    const cell = value => {
      const text = String(value ?? '');
      return '"' + (/^\s*[=+\-@\t\r\n]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
    };
    return '\uFEFF' + [keys.join(','), ...rows.map(row => keys.map(k => cell(row[k])).join(','))].join('\r\n');
  }

  return { aggregate, groupSessions, groupSelection, timeline, csv };
})();
if (typeof module === 'object' && module.exports) module.exports = UsageStats;
