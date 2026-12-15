'use strict';

(() => {
  const $ = selector => document.querySelector(selector);
  const element = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const svg = (tag, attrs, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val);
    if (text != null) node.textContent = text;
    return node;
  };
  const dot = color => { const node = element('i', 'dot'); node.style.background = color; return node; };
  const palette = i => 'var(--palette' + (i % 8 + 1) + ')';
  const colors = new Map();
  const color = key => {
    if (!colors.has(key)) colors.set(key, palette(colors.size));
    return colors.get(key);
  };
  const blank = () => ({ ids: new Set(), models: new Set(), projects: new Set(), from: '', to: '',
    groupAgents: false, checkedAll: new Set() });
  const sessions = new Map();
  let filters = blank(), period = 'all', view = 'trend', tab = 'chats', measure = 'tokens', timing = 'speed';
  let mode = 'live', columns = 'usage', order = 'tokens', direction = -1, page = 0;
  let locale, language, numeric, totals, series, lastLive, liveId, roots, projects, models, picker, draft;
  let loading = false, timer, again = false, revision = '', epoch = 0, zone, initial = true;
  const t = key => labels[key]?.[language] || key;
  const num = n => numeric.format(n);
  const pct = n => n == null ? '—' : Number((100 * n).toFixed(1)) + '%';
  const fmt = value => {
    if (value == null) return '—';
    const exp = Math.max(0, Math.min(4, Math.floor(Math.log10(Math.max(1, value)) / 3)));
    return Number((value / (1000 ** exp)).toFixed(exp ? 2 : 0)) + ['', 'K', 'M', 'B', 'T'][exp];
  };
  const duration = ms => ms < 1000 ? num(Math.round(ms)) + ' ms' : ms < 60000
    ? Number((ms / 1000).toFixed(2)) + ' s' : Number((ms / 60000).toFixed(1)) + ' min';
  function display(group, key, exact = false) {
    const n = group[key];
    if (!Number.isFinite(n)) return '—';
    if (key === 'hit') return pct(n);
    if (key === 'speed') return Number(n.toFixed(exact ? 2 : 1)) + ' token/s';
    if (key === 'ttft' || key === 'generationMs') return exact ? num(Math.round(n)) + ' ms' : duration(n);
    return exact ? num(n) : fmt(n);
  }
  const today = () => new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone }).format(new Date());
  function localize(lang) {
    const next = /^zh/i.test(lang) ? /Hant|TW|HK/i.test(lang) ? 'zh-TW' : 'zh-CN' : 'en';
    if (next === locale) return;
    locale = next;
    language = next === 'en' ? 0 : next === 'zh-CN' ? 1 : 2;
    numeric = new Intl.NumberFormat(locale);
    document.documentElement.lang = locale;
    document.querySelectorAll('[data-text]').forEach(node => { node.textContent = t(node.dataset.text); });
    document.querySelectorAll('[data-hint]').forEach(node => {
      node.title = t(node.dataset.hint);
      node.setAttribute('aria-label', node.title);
      if (node.type === 'search') node.placeholder = node.title;
    });
    navigation();
  }
  function group(selector, keys, selected, onChange) {
    $(selector).replaceChildren(...keys.map(key => {
      const button = element('button', key === selected ? 'active' : '', t(key));
      button.setAttribute('aria-pressed', String(key === selected));
      button.onclick = () => { if (key !== selected) onChange(key); };
      return button;
    }));
  }
  function navigation() {
    group('#mode', ['live', 'history'], mode, changeMode);
    $('#live').hidden = mode !== 'live';
    $('#history').hidden = $('#export').hidden = mode !== 'history';
    $('#export').disabled = !totals?.detail.length || loading;
  }
  function changeMode(next) {
    mode = next;
    epoch++;
    $('#status').textContent = '';
    $('progress').hidden = true;
    navigation();
    if (mode === 'history') render();
    update();
  }
  function card(label, value, note, index) {
    const box = element('div', 'card');
    const caption = element('div', 'row sub');
    caption.append(dot(palette(index)), label);
    const parts = value.split(' ');
    const amount = element('div', 'value', parts.shift());
    if (parts.length) amount.append(element('span', 'unit', ' ' + parts.join(' ')));
    box.append(caption, amount);
    if (note) box.append(element('div', 'sub', note));
    return box;
  }
  function live(data) {
    const signature = JSON.stringify(data);
    if (lastLive === signature) return;
    lastLive = signature;
    liveId = data.conversationId;
    $('#conversation').textContent = data.conversationTitle;
    $('#model').replaceChildren();
    $('#model').hidden = !data.model;
    if (data.model) $('#model').append(dot(palette(0)), data.model);
    if (data.effort) $('#model').append(element('span', 'tag', data.effort));
    const metrics = new Map((data.metrics || []).map(item => [item.kind, item.value]));
    $('#quick').replaceChildren(...[['rate', 'speed'], ['turnCache', 'turnCache'], ['cache', 'hit'], ['context', 'context']]
      .map(([kind, label], i) => card(t(label), metrics.get(kind) || '—', '', i)));
    $('#quick').hidden = !metrics.size;
    $('#inspect').hidden = !liveId;
    $('#groups').replaceChildren(...data.groups.map(group => {
      const section = element('section'), rows = element('dl');
      for (const [label, value] of group.rows) {
        const line = element('div');
        line.append(element('dt', '', label), element('dd', '', value));
        rows.append(line);
      }
      section.append(element('h2', '', group.title), rows);
      return section;
    }));
  }

  // Include only the host-provided conversation ID and catalog IDs in requests.
  async function request(route, body = {}) {
    const response = await window.sidecar.fetch('/api/' + route, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('Usage request failed');
    return response.json();
  }
  async function history(force, run) {
    const index = await request('history');
    if (epoch !== run) return;
    const signature = JSON.stringify(index);
    if (!force && signature === revision && ![...sessions.values()].some(s => s.unavailable)) return;
    const next = new Map(), queue = [];
    for (const entry of index.sessions) {
      const old = sessions.get(entry.id);
      const reusable = !force && old && !old.unavailable && old.revision === entry.revision;
      if (!reusable) queue.push(entry.id);
      next.set(entry.id, reusable ? { ...old, ...entry } : entry);
    }
    const progress = $('progress');
    progress.max = queue.length || 1;
    progress.value = 0;
    progress.hidden = queue.length < 7;
    for (let i = 0; i < queue.length; i += 6) {
      const ids = queue.slice(i, i + 6);
      const batch = await request('history', { ids });
      if (epoch !== run) return;
      const results = new Map(batch.results.map(item => [item.id, item]));
      for (const id of ids) Object.assign(next.get(id), results.get(id) || { unavailable: true });
      progress.value += ids.length;
    }
    // Keep the previous report visible until the replacement is complete.
    sessions.clear();
    for (const [id, item] of next) sessions.set(id, item);
    zone = index.timeZone;
    revision = signature;
    render();
  }
  async function update(force = false) {
    clearTimeout(timer);
    if (document.hidden) return;
    if (loading) { again = true; return; }
    const run = epoch;
    loading = true;
    $('#refresh').disabled = true;
    try {
      if (mode === 'live') {
        const conversationId = window.sidecar?.conversationId || new URLSearchParams(location.search).get('conversationId');
        const data = await request('snapshot', { conversationId: conversationId || undefined });
        if (epoch !== run) return;
        localize(data.lang || navigator.language);
        document.documentElement.dataset.theme = data.dark ? 'dark' : 'light';
        live(data);
        if (initial && !conversationId && !liveId) changeMode('history');
        initial = false;
      } else await history(force, run);
      if (epoch === run) {
        status();
        $('#stamp').textContent = t('local') + ' · ' + new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
      }
    } catch {
      if (epoch === run) $('#status').textContent = t('error');
    } finally {
      loading = false;
      $('progress').hidden = true;
      $('#refresh').disabled = false;
      $('#export').disabled = !totals?.detail.length;
      if (!document.hidden) timer = setTimeout(update, again ? 0 : mode === 'live' ? 1500 : 15000);
      again = false;
    }
  }
  function status() {
    const notes = [];
    if (mode === 'history') {
      if (filters.from && filters.to && filters.from > filters.to) notes.push(t('invalid'));
      const all = [...sessions.values()];
      const unread = all.filter(s => s.unavailable).length;
      const partial = all.filter(s => !s.unavailable && s.incomplete).length;
      if (unread) notes.push(t('unread') + ' · ' + unread);
      if (partial) notes.push(t('partial') + ' · ' + partial);
    }
    $('#status').textContent = notes.join('  /  ');
  }

  const facetNames = { ids: ['chats', 'allChats'], projects: ['projects', 'allProjects'], models: ['models', 'allModels'] };
  const name = chat => chat?.title || (chat?.kind === 'agent' ? t('agent') : t('untitled')) + ' ' + (chat?.id || '').slice(-6);
  const fieldName = (type, key) => type === 'ids' ? name(sessions.get(key)) : type === 'projects'
    ? projects.get(key) || t('noProject') : models.get(key) || t('unknown');

  function lookup() {
    roots = UsageStats.groupSessions(sessions, filters);
    const names = new Map();
    projects = new Map();
    models = new Map();
    for (const chat of sessions.values()) {
      const root = roots.get(chat.id), key = root.projectKey || 'unknown', title = root.projectName || t('noProject');
      if (!projects.has(key)) {
        names.set(title, (names.get(title) || 0) + 1);
        projects.set(key, title);
      }
      for (const row of chat.rows || []) models.set(row.model, row.label || row.model || t('unknown'));
    }
    for (const [key, title] of projects) {
      if (names.get(title) > 1) projects.set(key, title + ' · ' + key.slice(-5));
    }
  }
  function pickerKeys() {
    return picker === 'ids' ? [...new Set(roots.values())].map(chat => chat.id)
      : [...(picker === 'projects' ? projects : models).keys()];
  }
  function choose() {
    const options = $('#options'), needle = $('#find').value.trim().toLowerCase();
    const keys = pickerKeys(), visible = new Map(), master = $('#select-all');
    $('#scope').textContent = t(needle ? 'matches' : 'selectAll');
    let checked = 0;
    function sync() {
      master.disabled = !visible.size;
      master.checked = visible.size > 0 && checked === visible.size;
      master.indeterminate = checked > 0 && checked < visible.size;
      $('#clear').disabled = !draft.size;
      $('#selection').textContent = draft.size
        ? t('selected') + ' ' + num(draft.size) + ' / ' + num(keys.length)
        : t('unrestricted') + ' · ' + num(keys.length);
    }
    // A search narrows the bulk toggle. Keep hidden selections intact.
    master.onchange = () => {
      for (const [key, input] of visible) {
        input.checked = master.checked;
        if (input.checked) draft.add(key); else draft.delete(key);
      }
      checked = master.checked ? visible.size : 0;
      sync();
    };
    options.replaceChildren();
    for (const key of keys) {
      const label = fieldName(picker, key);
      if (!label.toLowerCase().includes(needle)) continue;
      const line = element('label', 'row'), input = element('input');
      input.type = 'checkbox';
      input.checked = draft.has(key);
      visible.set(key, input);
      if (input.checked) checked++;
      input.onchange = () => {
        if (input.checked) draft.add(key); else draft.delete(key);
        checked += input.checked ? 1 : -1;
        sync();
      };
      line.append(input, element('span', 'cut', label));
      if (picker === 'ids' && sessions.get(key)?.kind === 'agent') line.append(element('span', 'tag', t('agent')));
      line.title = label;
      options.append(line);
    }
    if (!visible.size) options.append(element('div', 'empty', t('noMatches')));
    options.scrollTop = 0;
    sync();
  }
  function openPicker(type) {
    picker = type;
    const keys = pickerKeys();
    draft = new Set(filters.checkedAll.has(type) && !filters[type].size
      ? keys : keys.filter(key => filters[type].has(key)));
    $('#find').value = '';
    $('#picker-title').textContent = t(facetNames[type][0]);
    choose();
    $('dialog').showModal();
  }
  function selectPeriod(next) {
    period = next;
    if (next !== 'custom') {
      filters.to = next === 'all' ? '' : today();
      filters.from = !filters.to ? '' : new Date(Date.parse(filters.to) - (next === 'week' ? 6 : 29) * 86400000).toISOString().slice(0, 10);
    }
    change();
  }
  function selectDate(start, end = start) {
    if (start === 'unknown') return;
    filters.from = start;
    filters.to = end;
    selectPeriod('custom');
  }
  function focusModel(key) {
    filters.checkedAll.delete('models');
    filters.models = filters.models.size === 1 && filters.models.has(key) ? new Set() : new Set([key]);
    change();
  }
  function change() {
    page = 0;
    $('#search').value = '';
    render();
  }
  function sortDefault() {
    order = tab === 'dates' ? 'label' : columns === 'performance' ? timing : 'tokens';
    direction = -1;
    page = 0;
  }
  function controls() {
    for (const [key, [id, all]] of Object.entries(facetNames)) {
      const button = $('#' + id), selected = filters[key];
      const label = selected.size > 1 ? t(id) + ' · ' + selected.size
        : selected.size ? fieldName(key, selected.values().next().value) : t(all);
      const chevron = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': true });
      chevron.append(svg('path', { d: 'm6 9 6 6 6-6' }));
      button.title = label;
      button.replaceChildren(element('span', 'cut', label), chevron);
      button.classList.toggle('active', selected.size > 0);
      button.onclick = () => openPicker(key);
    }
    $('#merge').checked = filters.groupAgents;
    $('#group-label').hidden = ![...sessions.values()].some(chat => chat.kind === 'agent');
    $('#reset').hidden = !(period !== 'all' || filters.groupAgents || filters.ids.size || filters.projects.size || filters.models.size);
    $('#range').hidden = period !== 'custom';
    $('#from').value = filters.from;
    $('#to').value = filters.to;
    group('#period', ['all', 'week', 'month', 'custom'], period, selectPeriod);
    group('#view', ['trend', 'performance', 'calendar'], view, next => {
      view = next;
      columns = view === 'performance' ? 'performance' : 'usage';
      sortDefault();
      render();
    });
    const performance = view === 'performance';
    const options = performance ? ['speed', 'ttft'] : ['tokens', 'requests', 'input', 'cached', 'output'];
    $('#measure').replaceChildren(...options.map(key => new Option(t(key), key)));
    $('#measure').value = performance ? timing : measure;
    $('#measure').onchange = event => {
      if (performance) { timing = event.target.value; sortDefault(); }
      else measure = event.target.value;
      render();
    };
    $('#legend').hidden = view === 'calendar';
    group('#tab', ['chats', 'models', 'dates', 'projects'], tab, next => { tab = next; sortDefault(); change(); });
    group('#columns', ['usage', 'performance'], columns, next => { columns = next; sortDefault(); controls(); table(); });
  }

  function cards() {
    const all = totals.all;
    const stats = [['tokens', 'requests'], ['hit', 'cached'], ['speed', 'timedRequests'], ['ttft', 'firstTokenCount']];
    $('#cards').replaceChildren(...stats.map(([key, extra], i) => {
      const node = card(t(key), display(all, key), t(extra) + '  ' + display(all, extra), i);
      node.title = [display(all, key, true), t(extra) + ' ' + display(all, extra, true),
        ['speed', 'ttft'].includes(key) ? t(key + 'Hint') : ''].filter(Boolean).join('\n');
      return node;
    }));
  }
  function modelMix() {
    $('#shares').replaceChildren();
    $('#legend').replaceChildren();
    for (const row of totals.models) {
      const fill = color(row.key), label = fieldName('models', row.key);
      const share = totals.all.tokens > 0 ? row.tokens / totals.all.tokens : 0;
      const button = element('button'), legend = element('button'), line = element('div', 'row');
      const meter = element('div', 'meter'), bar = element('i');
      bar.style.width = (share * 100) + '%';
      bar.style.background = fill;
      meter.append(bar);
      button.title = label + ' · ' + num(row.tokens);
      line.append(dot(fill), element('span', 'cut', label), fmt(row.tokens), element('strong', '', pct(share)));
      button.append(line, meter);
      legend.append(dot(fill), element('span', 'cut', label));
      button.onclick = legend.onclick = () => focusModel(row.key);
      $('#shares').append(button);
      if (view !== 'performance' || row[timing] != null) $('#legend').append(legend);
    }
    if (!totals.models.length) $('#shares').append(element('div', 'empty', t('empty')));
  }
  const range = point => point.key === point.end ? point.key : point.key + ' – ' + point.end;
  function tip(event, point, key) {
    const popup = $('#tip');
    popup.replaceChildren(element('b', '', range(point) + ' · ' + display(point, key, true)));
    const rows = [...point.parts.values()].filter(row => row[key] != null).sort((a, b) => b[key] - a[key]);
    for (const entry of rows.slice(0, 10)) {
      const row = element('div', 'row');
      row.append(dot(color(entry.key)), element('span', 'cut', entry.label), element('strong', '', display(entry, key, true)));
      popup.append(row);
    }
    popup.hidden = false;
    const rect = event.currentTarget.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min((event.clientX || rect.x) + 12, innerWidth - popup.offsetWidth - 8)) + 'px';
    popup.style.top = Math.max(8, Math.min((event.clientY || rect.y) + 10, innerHeight - popup.offsetHeight - 8)) + 'px';
  }
  function hideTip() { $('#tip').hidden = true; }

  function graph() {
    hideTip();
    const node = $('#graph'), width = node.clientWidth, height = node.clientHeight;
    if (mode !== 'history' || !width || !totals) return;
    if (view === 'calendar') {
      UsageCalendar.render(node, { dates: totals.dates, filters, today: today(), measure, locale,
        format: num, onPick: day => selectDate(day), emptyText: t('empty') });
      return;
    }
    const lines = view === 'performance', field = lines ? timing : measure;
    const values = lines ? series.flatMap(p => [...p.parts.values()].map(part => part[field]).filter(Number.isFinite))
      : series.map(p => p[field]);
    if (!values.length) {
      node.replaceChildren(element('div', 'empty', t(lines && series.length ? 'noTime' : 'empty')));
      return;
    }
    const peak = values.reduce((max, n) => Math.max(max, n), 1);
    const unit = 10 ** (Math.floor(Math.log10(peak)) - 1);
    const ceiling = peak < 40 ? 4 * Math.ceil(peak / 4) : Math.ceil(peak / unit) * unit;
    const left = lines ? 64 : 51, bottom = height - 23, dy = bottom - 13;
    const dx = (width - left - 15) / series.length, bar = Math.min(40, dx * .72);
    const xAt = i => left + dx * (i + .5);
    const chart = svg('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'group', 'aria-label': t(view) + ' · ' + t(field) });
    for (let i = 0; i <= 4; i++) {
      const y = bottom - dy * i / 4, v = ceiling * i / 4;
      const tick = field === 'ttft' ? duration(v) : field === 'speed' ? fmt(v) + ' t/s'
        : field === 'requests' && !Number.isInteger(v) ? '' : fmt(v);
      chart.append(svg('line', { x1: left, x2: width - 4, y1: y, y2: y, stroke: 'var(--line)', 'stroke-dasharray': i ? '3 4' : '0' }),
        svg('text', { x: left - 7, y: y + 4, 'text-anchor': 'end' }, tick));
    }
    const offsets = series.map(() => bottom);
    for (const model of totals.models) {
      const fill = color(model.key);
      let previous;
      series.forEach((point, i) => {
        const value = point.parts.get(model.key)?.[field];
        if (value == null) { previous = null; return; }
        const x = xAt(i), h = value / ceiling * dy;
        if (lines) {
          const y = bottom - h;
          if (previous) chart.append(svg('line', { x1: previous.x, x2: x, y1: previous.y, y2: y, stroke: fill, 'stroke-width': 2 }));
          chart.append(svg('circle', { cx: x, cy: y, r: dx < 8 ? 1.8 : 3.2, fill, stroke: 'var(--paper)', 'stroke-width': 1 }));
          previous = { x, y };
        } else if (h > 0) {
          offsets[i] -= h;
          chart.append(svg('rect', { x: x - bar / 2, y: offsets[i], width: bar, height: h,
            rx: Math.min(3, bar / 5, h / 4), fill }));
        }
      });
    }
    series.forEach((point, i) => {
      const x = xAt(i), area = svg('g', { tabindex: 0, role: 'button', 'aria-label': range(point) + ' · ' + display(point, field) });
      area.append(svg('rect', { x: x - dx / 2, y: 7, width: dx, height: dy + 6, fill: 'var(--soft)', opacity: 0, class: 'focus' }));
      area.onpointerenter = area.onfocus = event => tip(event, point, field);
      area.onpointerleave = area.onblur = hideTip;
      area.onclick = () => selectDate(point.key, point.end);
      area.onkeydown = e => { if (['Enter', ' '].includes(e.key)) { e.preventDefault(); area.onclick(); } };
      chart.append(area);
      if (i % Math.max(1, Math.ceil(54 / dx)) === 0 && x < width - 14) {
        chart.append(svg('text', { x, y: height - 4, 'text-anchor': 'middle' }, point.key.slice(5).replace('-', '/')));
      }
    });
    node.replaceChildren(chart);
  }

  function drill(row) {
    if (tab === 'chats') { filters.ids = new Set([row.key]); tab = 'models'; }
    else if (tab === 'projects') { filters.projects = new Set([row.key]); tab = 'chats'; }
    else if (tab === 'models') { filters.models = new Set([row.key]); tab = 'dates'; }
    else if (row.key !== 'unknown') { filters.from = filters.to = row.key; period = 'custom'; tab = 'chats'; }
    else return;
    sortDefault();
    change();
  }
  function table() {
    const fields = columns === 'usage'
      ? ['label', 'tokens', 'requests', 'input', 'cached', 'hit', 'output', 'reasoning']
      : ['label', 'speed', 'ttft', 'generated', 'generationMs', 'timedRequests', 'firstTokenCount'];
    if (columns === 'usage' && totals.all.writes) fields.splice(5, 0, 'writes');
    const header = element('tr');
    for (const key of fields) {
      const th = element('th'), button = element('button', order === key ? 'active' : '', t(key === 'label' ? tab : key));
      if (key === order) {
        const arrow = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': true });
        arrow.append(svg('path', { d: direction < 0 ? 'm6 9 6 6 6-6' : 'm6 15 6-6 6 6' }));
        button.append(arrow);
        th.setAttribute('aria-sort', direction < 0 ? 'descending' : 'ascending');
      }
      if (key === 'speed' || key === 'ttft') button.title = t(key + 'Hint');
      button.onclick = () => { direction = order === key ? -direction : -1; order = key; page = 0; table(); };
      th.append(button); header.append(th);
    }
    $('thead').replaceChildren(header);
    const needle = $('#search').value.trim().toLowerCase();
    const title = r => tab === 'dates' ? r.key === 'unknown' ? t('unknown') : r.key
      : fieldName(tab === 'chats' ? 'ids' : tab, r.key);
    const rows = totals[tab].filter(r => title(r).toLowerCase().includes(needle));
    rows.sort((a, b) => {
      if (order === 'label') return direction * title(a).localeCompare(title(b), locale);
      if (a[order] == null || b[order] == null) return Number(a[order] == null) - Number(b[order] == null);
      return direction * (a[order] - b[order]);
    });
    const size = 10, pages = Math.max(1, Math.ceil(rows.length / size));
    page = Math.min(page, pages - 1);
    const body = $('tbody');
    body.replaceChildren();
    for (const row of rows.slice(page * size, (page + 1) * size)) {
      const tr = element('tr'), lead = element('td'), button = element('button');
      if (tab === 'models') button.append(dot(color(row.key)));
      button.append(element('span', 'cut', title(row)));
      if (row.kind === 'agent' || row.agents) button.append(element('span', 'tag', (row.agents ? '+' + row.agents + ' ' : '') + t('agent')));
      button.title = title(row);
      button.onclick = () => drill(row);
      lead.append(button);
      if (row.turns != null) lead.append(element('div', 'sub', t('turns') + ' ' + num(row.turns) + ' · ' + t('tools') + ' ' + num(row.tools)));
      tr.append(lead);
      for (const key of fields.slice(1)) {
        const cell = element('td', ['speed', 'hit'].includes(key) ? 'em' : '', display(row, key));
        cell.title = display(row, key, true);
        tr.append(cell);
      }
      body.append(tr);
    }
    if (!rows.length) {
      const tr = element('tr'), td = element('td');
      td.colSpan = fields.length;
      td.append(element('div', 'empty', t(!revision && loading ? 'loading' : 'empty')));
      tr.append(td); body.append(tr);
    }
    $('#prev').disabled = page <= 0;
    $('#next').disabled = page + 1 >= pages;
    $('#pages').textContent = page + 1 + ' / ' + pages;
    $('#rows').textContent = rows.length + ' ' + t('rows');
  }
  function render() {
    if (mode !== 'history') return;
    lookup();
    totals = UsageStats.aggregate(sessions, filters);
    series = UsageStats.timeline(totals, filters, today());
    controls();
    cards();
    graph();
    modelMix();
    table();
    status();
    $('#export').disabled = !totals.detail.length || loading;
  }
  function save() {
    const keys = ['title', 'projectName', 'kind', 'groupTitle', 'day', 'model', 'tokens', 'requests', 'input', 'cached', 'writes',
      'output', 'reasoning', 'generated', 'generationMs', 'timedRequests', 'firstTokenMs', 'firstTokenCount'];
    const cell = value => {
      const s = String(value ?? '');
      return '"' + (/^\s*[=+\-@\t\r\n]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
    };
    const lines = totals.detail.map(row => keys.map(key => cell(row[key])).join(','));
    const text = '\uFEFF' + [keys.join(','), ...lines].join('\r\n');
    const link = element('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    link.download = 'antigravity-usage-' + today() + '.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
  $('#export').onclick = save;
  $('#refresh').onclick = () => update(true);
  $('#inspect').onclick = () => {
    filters = blank(); filters.ids.add(liveId);
    period = 'all'; tab = 'models'; view = 'trend'; columns = 'usage';
    $('#search').value = '';
    sortDefault(); changeMode('history');
  };
  $('#reset').onclick = () => { filters = blank(); selectPeriod('all'); };
  $('#merge').onchange = event => {
    filters.groupAgents = event.target.checked;
    if (filters.groupAgents) filters = UsageStats.groupSelection(sessions, filters);
    change();
  };
  $('#search').oninput = () => { page = 0; table(); };
  $('#prev').onclick = () => { page--; table(); };
  $('#next').onclick = () => { page++; table(); };
  $('#find').oninput = choose;
  $('#clear').onclick = () => { draft.clear(); choose(); };
  $('#cancel').onclick = () => $('dialog').close();
  $('#apply').onclick = () => {
    const keys = pickerKeys();
    const selected = keys.filter(key => draft.has(key));
    // Remember the checkmarks without restricting the report to today's catalog.
    const all = selected.length > 0 && selected.length === keys.length;
    if (all) filters.checkedAll.add(picker); else filters.checkedAll.delete(picker);
    filters[picker] = new Set(all ? [] : selected);
    $('dialog').close();
    change();
  };
  $('dialog').onclick = event => {
    const box = event.target.getBoundingClientRect();
    if (event.target === $('dialog') && (event.clientX < box.left || event.clientX > box.right
        || event.clientY < box.top || event.clientY > box.bottom)) $('dialog').close();
  };
  for (const key of ['from', 'to']) $('#' + key).onchange = event => { filters[key] = event.target.value; change(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else update(); });
  window.addEventListener('scroll', hideTip, { passive: true });
  new ResizeObserver(() => graph()).observe($('#graph'));
  localize(navigator.language);
  $('#status').textContent = t('loading');
  update();
})();
