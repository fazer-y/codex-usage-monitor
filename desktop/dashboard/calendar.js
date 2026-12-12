'use strict';

const UsageCalendar = (() => {
  const DAY = 86400000;
  const views = new WeakMap();
  const copy = {
    en: { earlier: 'Earlier weeks', later: 'Later weeks', less: 'Less', more: 'More', active: 'Active days',
      tokens: 'Tokens', requests: 'Requests', usd: 'API equivalent' },
    'zh-CN': { earlier: '较早的日期', later: '较晚的日期', less: '少', more: '多', active: '活跃天数',
      tokens: 'Token', requests: '请求数', usd: 'API 等价费用' },
    'zh-TW': { earlier: '較早的日期', later: '較晚的日期', less: '少', more: '多', active: '活躍天數',
      tokens: 'Token', requests: '請求數', usd: 'API 等值費用' },
  };

  // Date keys already express local days. UTC arithmetic keeps every day one cell wide across DST changes.
  function dayNumber(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return NaN;
    const ms = Date.parse(key);
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(key) ? ms / DAY : NaN;
  }
  const monday = day => day - ((day + 3) % 7 + 7) % 7;

  function calendarPage({ dates, filters = {}, today, measure }, width, page = 0) {
    const rows = new Map();
    let first = Infinity, last = -Infinity, peak = 0;
    for (const row of dates) {
      const day = dayNumber(row.key);
      if (!Number.isFinite(day) || filters.from && row.key < filters.from || filters.to && row.key > filters.to) continue;
      first = Math.min(first, day);
      last = Math.max(last, day);
      peak = Math.max(peak, row[measure] || 0);
      rows.set(day, row);
    }
    if (!rows.size) return null;
    const from = filters.from ? dayNumber(filters.from) : first;
    const to = filters.to ? dayNumber(filters.to) : filters.from ? dayNumber(today) : last;
    if (!Number.isFinite(from + to) || from > to) return null;

    const capacity = Math.max(7, Math.min(53, Math.floor((width - 36) / 14)));
    const weeks = (monday(to) - monday(from)) / 7 + 1;
    const pages = Math.ceil(weeks / capacity);
    page = Math.max(0, Math.min(pages - 1, page));
    const count = Math.min(capacity, weeks - page * capacity);
    const start = monday(to) - (page * capacity + count - 1) * 7;
    const days = [];
    for (let day = Math.max(from, start); day <= Math.min(to, start + count * 7 - 1); day++) {
      const row = rows.get(day);
      const value = row?.[measure] || 0;
      const partial = measure === 'usd' && Boolean(row?.partial);
      const key = new Date(day * DAY).toISOString().slice(0, 10);
      // Use one scale across pages. A square root keeps quieter days visible beside large requests.
      const level = value > 0 ? Math.ceil(4 * Math.sqrt(value / peak)) : 0;
      days.push({ key, ms: day * DAY, week: Math.floor((day - start) / 7), weekday: (day - start) % 7,
        active: Boolean(row), value, level, partial });
    }
    return { days, weeks: count, page, pages };
  }

  function render(container, options) {
    const { locale, measure, filters, today, onPick, format, emptyText } = options;
    const text = copy[locale] || copy.en;
    const doc = container.ownerDocument;
    function el(tag, className, content) {
      const node = doc.createElement(tag);
      node.className = className;
      if (content != null) node.textContent = content;
      return node;
    }
    const width = container.clientWidth;
    const period = [filters?.from, filters?.to].join('/');
    const previous = views.get(container);
    const data = calendarPage(options, width, previous?.period === period ? previous.page : 0);
    if (!data) {
      views.delete(container);
      container.replaceChildren(el('div', 'empty', emptyText));
      return;
    }
    const { days, weeks, page, pages } = data;
    const state = { period, page };
    views.set(container, state);
    const selected = container.contains(doc.activeElement) ? doc.activeElement.dataset.day : null;
    const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric',
      month: width < 365 ? 'numeric' : 'short', day: 'numeric' });
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short' });
    const month = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short' });
    const chart = el('div', 'usage-calendar');
    const header = el('div', 'uc-header');
    const range = date.formatRange(days[0].ms, days.at(-1).ms);
    header.append(el('span', 'uc-range', range));
    if (pages > 1) {
      for (const offset of [1, -1]) {
        const button = el('button', 'uc-nav', offset === 1 ? '‹' : '›');
        button.type = 'button';
        button.title = offset === 1 ? text.earlier : text.later;
        button.setAttribute('aria-label', button.title);
        button.disabled = page + offset < 0 || page + offset >= pages;
        button.onclick = () => {
          state.page += offset;
          render(container, options);
          const nav = container.querySelectorAll('.uc-nav');
          const next = nav[offset === 1 ? 0 : 1];
          (next.disabled ? nav[offset === 1 ? 1 : 0] : next).focus({ preventScroll: true });
        };
        if (offset === -1) header.append(el('span', 'uc-page', (pages - page) + ' / ' + pages));
        header.append(button);
      }
    }

    // Short ranges use a month layout so a seven-day filter still fills the chart.
    const short = weeks <= 6;
    const grid = el('div', 'uc-grid' + (short ? ' uc-month' : ''));
    grid.style.setProperty('--uc-weeks', weeks);
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', text[measure] + ' · ' + range);
    function place(node, column, row) {
      node.style.gridColumn = column;
      node.style.gridRow = row;
      grid.append(node);
    }
    const start = days[0].ms - days[0].weekday * DAY;
    for (let i = 0; i < 7; i += short ? 1 : 2) {
      place(el('span', 'uc-axis', weekday.format(start + i * DAY)), short ? i + 1 : 1, short ? 1 : i + 2);
    }
    const spacing = Math.min(weeks, Math.ceil(37 * weeks / Math.max(1, width - 36)));
    if (short) {
      for (let i = 0; i < weeks * 7; i++) {
        const ms = start + i * DAY;
        if (ms >= days[0].ms && ms <= days.at(-1).ms) continue;
        const outside = el('span', 'uc-outside', new Date(ms).getUTCDate());
        outside.setAttribute('aria-hidden', 'true');
        place(outside, i % 7 + 1, Math.floor(i / 7) + 2);
      }
    }
    const buttons = [];
    let lastMonth = -spacing;
    for (const day of days) {
      const { key, ms, week, weekday: index, partial, value } = day;
      const firstLabel = day === days[0] && month.format(ms) === month.format(start + (spacing * 7 - 1) * DAY);
      const labelWeek = Math.min(week, weeks - spacing);
      if (!short && (firstLabel || key.endsWith('-01')) && labelWeek - lastMonth >= spacing) {
        const label = el('span', 'uc-axis uc-label', month.format(ms));
        if (labelWeek < week) label.style.justifySelf = 'end';
        place(label, (labelWeek + 2) + ' / span ' + spacing, 1);
        lastMonth = labelWeek;
      }
      const button = el('button', 'uc-day', short ? Number(key.slice(-2)) : '');
      button.type = 'button';
      button.dataset.day = key;
      button.dataset.level = day.level;
      if (key === today) button.setAttribute('aria-current', 'date');
      if (partial && !value) button.classList.add('uc-unknown');
      const amount = partial && !value ? '—' : (partial ? '≥' : '') + format(value);
      button.title = date.format(ms) + ' · ' + text[measure] + ' ' + amount;
      button.setAttribute('aria-label', button.title);
      button.tabIndex = -1;
      buttons.push(button);
      place(button, short ? index + 1 : week + 2, short ? week + 2 : index + 2);
    }

    const footer = el('div', 'uc-footer');
    const summary = text.active + ' ' + days.filter(day => day.active).length;
    const detail = el('span', 'uc-value', summary);
    const legend = el('span', 'uc-legend', text.less);
    for (let level = 0; level <= 4; level++) {
      const swatch = el('i', 'uc-swatch');
      swatch.dataset.level = level;
      legend.append(swatch);
    }
    legend.append(text.more);
    footer.append(detail, legend);
    function describe(button) {
      detail.textContent = button?.title || summary;
      legend.hidden = Boolean(button) && width < 430;
    }
    let active = buttons.find(node => node.dataset.day === selected) || buttons.at(-1);
    active.tabIndex = 0;
    grid.onpointerover = e => describe(e.target.dataset.day ? e.target : null);
    grid.onpointerleave = () => describe(grid.contains(doc.activeElement) ? active : null);
    grid.addEventListener('focusin', e => {
      active.tabIndex = -1;
      active = e.target;
      active.tabIndex = 0;
      describe(active);
    });
    grid.addEventListener('focusout', () => describe(null));
    grid.onclick = e => { if (e.target.dataset.day) onPick(e.target.dataset.day); };
    grid.onkeydown = e => {
      const i = buttons.indexOf(e.target);
      const target = { ArrowLeft: i - (short ? 1 : 7), ArrowRight: i + (short ? 1 : 7),
        ArrowUp: i - (short ? 7 : 1), ArrowDown: i + (short ? 7 : 1), Home: 0, End: buttons.length - 1 }[e.key];
      if (!Number.isInteger(target)) return;
      e.preventDefault();
      buttons[target]?.focus({ preventScroll: true });
    };
    chart.append(header, grid, footer);
    container.replaceChildren(chart);
    if (selected) active.focus({ preventScroll: true });
  }

  return { render, calendarPage };
})();
if (typeof module === 'object' && module.exports) module.exports = UsageCalendar;
