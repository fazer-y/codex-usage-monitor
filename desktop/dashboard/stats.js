'use strict';

const UsageStats = (() => {
  const numbers = ['tokens', 'requests', 'input', 'cached', 'writes', 'output', 'reasoning', 'usd', 'savings'];
  const formatDay = d => d.toISOString().slice(0, 10);
  const DAY = 86400000;

  function total() {
    return { ...Object.fromEntries(numbers.map(key => [key, 0])), hit: null, partial: false };
  }
  function add(group, row) {
    for (const k of numbers) group[k] += row[k] || 0;
    group.partial ||= Boolean(row.partial);
    group.hit = group.input ? group.cached / group.input : null;
  }
  function bucket(map, key, label) {
    if (!map.has(key)) map.set(key, { key, label, ...total() });
    return map.get(key);
  }
  function aggregate(sessions, filters) {
    const all = total(), chats = new Map(), dates = new Map(), models = new Map();
    const detail = [];
    for (const chat of sessions) {
      if (filters.ids?.size && !filters.ids.has(chat.id)) continue;
      if (filters.kind && filters.kind !== chat.kind) continue;
      for (const row of chat.rows || []) {
        if (filters.models?.size && !filters.models.has(row.model)) continue;
        if ((filters.from || filters.to) && (row.day === 'unknown' ||
            (filters.from && row.day < filters.from) || (filters.to && row.day > filters.to))) continue;
        const byChat = bucket(chats, chat.id, chat.title);
        byChat.kind = chat.kind;
        byChat.archived = chat.archived;
        byChat.last = row.day > (byChat.last || '') && row.day !== 'unknown' ? row.day : byChat.last;
        const byModel = bucket(models, row.model, row.label);
        const byDay = bucket(dates, row.day, row.day);
        byDay.parts ||= new Map();
        const part = bucket(byDay.parts, row.model, row.label);
        for (const group of [all, byChat, byDay, byModel, part]) add(group, row);
        detail.push({ id: chat.id, title: chat.title, kind: chat.kind, ...row });
      }
    }
    const descending = (a, b) => b.tokens - a.tokens;
    return { all, detail, chats: [...chats.values()].sort(descending), models: [...models.values()].sort(descending),
      dates: [...dates.values()].sort((a, b) => a.key.localeCompare(b.key)) };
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
    const keys = ['title', 'kind', 'day', 'model', ...numbers, 'partial'];
    const cell = value => {
      const text = String(value ?? '');
      return '"' + (/^\s*[=+\-@\t\r]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
    };
    return '\uFEFF' + [keys.join(','), ...rows.map(row => keys.map(k => cell(row[k])).join(','))].join('\r\n');
  }

  return { aggregate, timeline, csv };
})();
if (typeof module === 'object' && module.exports) module.exports = UsageStats;
