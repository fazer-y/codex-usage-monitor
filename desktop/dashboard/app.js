'use strict';

(() => {
  const $ = selector => document.querySelector(selector);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const svg = (tag, attrs, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text != null) node.textContent = text;
    return node;
  };
  const icons = {
    projects: 'M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
    refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6', export: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
    chats: 'M4 4h16v12H9l-5 4zM8 8h8M8 12h5', models: 'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
    search: 'M17 17l4 4M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
    down: 'm6 9 6 6 6-6', next: 'm9 6 6 6-6 6', previous: 'm15 6-6 6 6 6',
    total: 'M4 20V9h4v11zM10 20V4h4v16zM16 20v-7h4v7z',
    hit: 'M19 10a7 7 0 1 1-5-5M12 12l7-7M18 3v3h3',
    output: 'M6 18 18 6M8 6h10v10', usd: 'M12 2v20M18 7C18 2 6 2 6 8c0 5 12 3 12 8 0 6-12 6-12 1',
  };
  function icon(name, size = 16) {
    const node = svg('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none',
      stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': 1.75 });
    node.append(svg('path', { d: icons[name] }));
    return node;
  }

  // Only the containing MCP host can complete a request or change the view context.
  const requests = new Map();
  let sequence = 0, legacy = false, download = false, connected = false;
  function post(body) { window.parent.postMessage({ jsonrpc: '2.0', ...body }, '*'); }
  function rpc(method, params, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { requests.delete(id); reject(new Error('Host timeout')); }, timeout);
      requests.set(id, value => {
        clearTimeout(timer);
        requests.delete(id);
        if (value.error) reject(new Error('Host request failed'));
        else resolve(value.result);
      });
      post({ id, method, params });
    });
  }
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== window.parent || message?.jsonrpc !== '2.0') return;
    if (message.method === 'ui/notifications/host-context-changed') context(message.params);
    else if (message.method === 'ui/resource-teardown') {
      clearTimeout(poll); post({ id: message.id, result: {} }); stopped = true;
    } else if (!message.method && requests.has(message.id)) requests.get(message.id)(message);
  });
  async function init() {
    try {
      const result = await rpc('ui/initialize', { protocolVersion: '2026-01-26',
        appInfo: { name: 'usage-monitor', version: '__APP_VERSION__' }, appCapabilities: { availableDisplayModes: ['fullscreen', 'inline'] } }, 5000);
      context(result.hostContext);
      download = Boolean(result.hostCapabilities?.downloadFile);
      post({ method: 'ui/notifications/initialized', params: {} });
    } catch (error) {
      if (!window.openai?.callTool) throw error;
      legacy = true;
      context(window.openai);
    }
    connected = true;
  }
  async function query(args) {
    const result = legacy ? await window.openai.callTool('usage_history', args)
      : await rpc('tools/call', { name: 'usage_history', arguments: args });
    if (!result || result.isError) throw new Error('Usage unavailable');
    return result.structuredContent || result;
  }

  let locale = '', language = 0, hostLocale = navigator.language, preference, timeZone, checked = '';
  const t = key => labels[key]?.[language] || key;
  const num = x => (x || 0).toLocaleString(locale, { maximumFractionDigits: 0 });
  const fmt = x => {
    if (!x) return '0';
    const i = Math.min(4, Math.floor(Math.log10(Math.max(1, Math.abs(x))) / 3));
    return Number((x / (1000 ** i)).toFixed(i ? 2 : 0)) + ['', 'K', 'M', 'B', 'T'][i];
  };
  const pct = x => x == null ? '—' : Number((x * 100).toFixed(1)) + '%';
  const usd = (x, partial) => partial && !x ? '—' : (partial ? '≥' : '') + '$' +
    x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: x < 0.01 ? 4 : 2 });
  function duration(ms) {
    if (ms < 1000) return num(ms) + ' ms';
    if (ms < 60000) return Number((ms / 1000).toFixed(2)) + ' s';
    if (ms < 3600000) return Number((ms / 60000).toFixed(1)) + ' min';
    return Number((ms / 3600000).toFixed(2)) + ' h';
  }
  function metric(row, key, compact = true) {
    const value = row[key];
    if (value == null) return '—';
    if (key === 'hit') return pct(value);
    if (key === 'speed') return Number(value.toFixed(compact ? 1 : 2)) + ' token/s';
    if (['ttft', 'generationMs', 'toolMs'].includes(key)) return compact ? duration(value) : num(value) + ' ms';
    if (['usd', 'savings'].includes(key)) return usd(value, row.partial);
    return compact ? fmt(value) : num(value);
  }
  const dayKey = date => new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const sessions = new Map(), colors = new Map();
  const blank = () => ({ ids: new Set(), projects: new Set(), models: new Set(), kind: '', groupAgents: false, from: '', to: '' });
  const facets = { ids: ['allChats', 'conversation', 'chats'], projects: ['allProjects', 'project', 'projects'], models: ['allModels', 'model', 'models'] };
  const timingHints = { speed: 'speedHint', ttft: 'ttftHint', toolMs: 'toolHint' };
  let view = 'trend', columns = 'usage', timing = 'speed', projects, roots;
  let filters = blank(), period = 'all', measure = 'tokens', tab = 'chats', search = '', page = 0;
  let order = 'tokens', direction = -1, report, series, activeChoice, draft;
  let poll, stopped = false, busy = false, failure = false, loaded = 0, stamp = '', frame;
  function color(model) {
    if (!colors.has(model)) colors.set(model, 'var(--palette' + (colors.size % 8 + 1) + ')');
    return colors.get(model);
  }
  function dot(model) {
    const node = el('span', 'dot'); node.style.background = color(model); return node;
  }

  function context(ctx) {
    if (ctx?.locale) hostLocale = ctx.locale;
    document.documentElement.dataset.theme = ctx?.theme || document.documentElement.dataset.theme ||
      (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light');
    const lang = preference || hostLocale;
    const next = /^zh/i.test(lang) ? /tw|hant|hk/i.test(lang) ? 'zh-TW' : 'zh-CN' : 'en';
    if (locale === next) return;
    locale = next; language = locale === 'zh-CN' ? 0 : locale === 'en' ? 1 : 2;
    document.documentElement.lang = locale;
    document.title = t('heading');
    document.querySelectorAll('[data-text]').forEach(node => { node.textContent = t(node.dataset.text); });
    for (const [id, name] of [['#refresh', 'refresh'], ['#prev', 'previous'], ['#next', 'next']]) {
      const node = $(id); node.title = t(name); node.setAttribute('aria-label', t(name)); node.replaceChildren(icon(name));
    }
    $('#export').replaceChildren(icon('export'), t('export'));
    $('#reset').textContent = t('reset');
    for (const id of ['find', 'search', 'from', 'to', 'kind']) {
      const input = $('#' + id), name = t(['find', 'search'].includes(id) ? 'search' : id === 'kind' ? 'types' : id);
      input.setAttribute('aria-label', name);
      if (input.type === 'search') input.placeholder = name;
    }
    $('#kind').replaceChildren(...['types', 'chat', 'agent', 'fork'].map(v => new Option(t(v), v === 'types' ? '' : v)));
    render();
  }
  function group(selector, values, current, handler) {
    const node = $(selector);
    node.replaceChildren(...values.map(value => {
      const button = el('button', value === current ? 'active' : '', t(value));
      button.setAttribute('aria-pressed', String(value === current));
      button.onclick = () => handler(value);
      return button;
    }));
  }
  function change() {
    page = 0; search = ''; $('#search').value = ''; closeChoice(); render();
  }
  function choosePeriod(next) {
    period = next;
    const end = dayKey(new Date());
    filters.to = next === 'all' ? '' : end;
    const days = next === 'week' ? 7 : 30;
    filters.from = next === 'all' ? '' : new Date(Date.parse(end) - (days - 1) * 86400000).toISOString().slice(0, 10);
    change();
  }
  function title(chat) { return chat?.title || t('anonymous') + ' ' + (chat?.id || '').slice(-6); }
  function modelName(key, name) { return ['unattributed', 'unknown'].includes(key) ? t('other') : name || key; }
  function modelList() {
    const models = new Map();
    for (const s of sessions.values()) for (const row of s.rows || []) models.set(row.model, modelName(row.model, row.label));
    return models;
  }
  function projectList() {
    const names = new Map(), counts = new Map();
    for (const chat of roots.values()) {
      const key = chat.projectKey || 'unknown', name = chat.projectName || t('noProject');
      if (names.has(key) || (!chat.rows?.length && !chat.projectKey)) continue;
      names.set(key, name);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    for (const [key, name] of names) {
      if (counts.get(name) > 1) names.set(key, name + ' · ' + key.slice(-6));
    }
    return names;
  }
  function choices() {
    const needle = $('#find').value.trim().toLowerCase();
    const options = activeChoice === 'ids' ? [...new Set(roots.values())].map(s => [s.id, title(s), s.kind])
      : activeChoice === 'projects' ? [...projects] : [...modelList()];
    const list = $('#choices');
    list.replaceChildren();
    for (const [key, label, kind] of options) {
      if (!label.toLowerCase().includes(needle)) continue;
      const line = el('label', 'row'), checkbox = el('input');
      checkbox.type = 'checkbox'; checkbox.checked = draft.has(key);
      checkbox.onchange = () => { if (checkbox.checked) draft.add(key); else draft.delete(key); choiceCount(); };
      line.append(checkbox, el('span', 'cell-name', label));
      if (kind && kind !== 'chat') line.append(el('small', 'muted', t(kind)));
      line.title = label;
      list.append(line);
    }
    if (!list.childElementCount) list.append(el('span', 'empty', t('empty')));
    choiceCount();
  }
  function choiceCount() { $('#apply').textContent = t('apply') + (draft.size ? ' (' + draft.size + ')' : ''); }
  function closeChoice() {
    if (activeChoice) $('#' + activeChoice).setAttribute('aria-expanded', 'false');
    activeChoice = null; $('#chooser').hidden = true;
  }
  function openChoice(key) {
    if (key === activeChoice) return closeChoice();
    closeChoice();
    activeChoice = key; draft = new Set(filters[key]);
    $('#find').value = ''; choices();
    const button = $('#' + key), box = $('#chooser'), rect = button.getBoundingClientRect();
    button.setAttribute('aria-expanded', 'true'); box.hidden = false;
    box.style.left = Math.max(10, Math.min(innerWidth - box.offsetWidth - 12, rect.left)) + 'px';
    box.style.top = Math.max(8, Math.min(rect.bottom + 7, innerHeight - box.offsetHeight - 10)) + 'px';
    $('#find').focus();
  }
  function resetOrder() {
    order = tab === 'dates' ? 'label' : columns === 'usage' ? 'tokens' : timing;
    direction = -1; page = 0;
  }
  function setTab(value) {
    tab = value; resetOrder(); change();
  }
  function selectModel(key) {
    filters.models = filters.models.size === 1 && filters.models.has(key) ? new Set() : new Set([key]);
    change();
  }
  function selectDay(start, end) {
    if (start === 'unknown') return;
    filters.from = start; filters.to = end; period = 'custom'; change();
  }
  function controls() {
    const models = modelList();
    for (const [key, [all, singular, symbol]] of Object.entries(facets)) {
      const node = $('#' + key), set = filters[key], first = [...set][0];
      const name = !set.size ? t(all) : set.size > 1 ? t('selected') + ' ' + set.size + ' · ' + t(singular)
        : key === 'ids' ? title(sessions.get(first)) : key === 'projects' ? projects.get(first) || t('noProject') : models.get(first) || first;
      node.replaceChildren(icon(symbol), el('span', '', name), icon('down', 13));
      node.title = name; node.classList.toggle('active', set.size > 0);
    }
    $('#kind').value = filters.kind;
    $('#group-agents').disabled = Boolean(filters.kind);
    $('#group-agents').checked = filters.groupAgents && !filters.kind;
    $('.merge').title = t(filters.kind ? 'groupNeedsAll' : 'groupHint');
    $('#reset').hidden = !(filters.ids.size || filters.models.size || filters.projects.size || filters.kind || filters.groupAgents || period !== 'all' || search);
    $('#custom').hidden = period !== 'custom';
    $('#from').value = filters.from; $('#to').value = filters.to;
    group('#period', ['all', 'week', 'month', 'custom'], period, choosePeriod);
    // An already-running older MCP worker can serve the new markup before it loads the calendar bundle.
    const views = typeof UsageCalendar === 'undefined' ? ['trend', 'performance'] : ['trend', 'performance', 'calendar'];
    group('#view', views, view, key => {
      view = key; columns = key === 'performance' ? key : 'usage'; resetOrder(); render();
    });
    if (view === 'performance') {
      group('#measure', Object.keys(timingHints), timing, key => {
        timing = key;
        if (columns === 'performance') resetOrder();
        render();
      });
      for (const [i, button] of [...$('#measure').children].entries()) button.title = t(Object.values(timingHints)[i]);
    } else group('#measure', ['tokens', 'requests', 'usd'], measure, key => { measure = key; render(); });
    $('#legend').hidden = view === 'calendar';
    group('#columns', ['usage', 'performance'], columns, key => { columns = key; resetOrder(); controls(); table(); });
    group('#tab', ['chats', 'dates', 'models', 'projects'], tab, setTab);
  }

  function cards() {
    const a = report.all;
    const items = [['total', 'tokens', t('requests') + '  ' + num(a.requests)],
      ['hit', 'hit', t('cached') + '  ' + fmt(a.cached) + ' / ' + fmt(a.input)],
      ['output', 'output', t('reasoning') + '  ' + fmt(a.reasoning)],
      ['usd', 'usd', t('savings') + '  ' + metric(a, 'savings')]];
    $('#cards').replaceChildren(...items.map(([label, field, note], i) => {
      const card = el('section'), name = el('div', 'row metric-name');
      const shade = 'var(--palette' + [1, 2, 4, 3][i] + ')';
      const symbol = icon(label, 15); symbol.style.color = shade;
      name.append(symbol, t(label));
      const number = el('div', 'number', metric(a, field));
      number.title = metric(a, field, false);
      card.append(name, number, el('div', 'muted', note));
      const line = series.slice(-30).map(day => day[field] || 0), max = Math.max(...line, 0.0001);
      if (line.length > 1) {
        const spark = svg('svg', { viewBox: '0 0 67 21', width: 67, height: 21, class: 'spark', 'aria-hidden': true });
        spark.append(svg('polyline', { fill: 'none', stroke: shade, 'stroke-width': 1.8, 'stroke-linejoin': 'round',
          points: line.map((value, i) => (1 + i * 65 / (line.length - 1)) + ',' + (20 - value / max * 18)).join(' ') }));
        card.append(spark);
      }
      return card;
    }));
  }
  const range = point => point.key === point.end ? point.key : point.key + ' – ' + point.end;
  function tip(event, point) {
    const box = $('#tooltip'), key = view === 'performance' ? timing : measure;
    box.replaceChildren(el('b', '', range(point) + '  ·  ' + metric(point, key, false)));
    for (const row of [...point.parts.values()].filter(row => row[key] != null).sort((a, b) => b[key] - a[key]).slice(0, 10)) {
      const line = el('div', 'row');
      line.append(dot(row.key), el('span', '', modelName(row.key, row.label)), el('strong', '', metric(row, key, false)));
      box.append(line);
    }
    box.hidden = false;
    const x = event.clientX || event.currentTarget.getBoundingClientRect().left;
    const y = event.clientY || event.currentTarget.getBoundingClientRect().top;
    box.style.left = Math.max(8, Math.min(x + 14, innerWidth - box.offsetWidth - 10)) + 'px';
    box.style.top = Math.max(8, Math.min(y + 10, innerHeight - box.offsetHeight - 10)) + 'px';
  }
  function hideTip() { $('#tooltip').hidden = true; }
  function graph() {
    const node = $('#graph'), width = node.clientWidth, height = node.clientHeight;
    if (view === 'calendar' && width) {
      UsageCalendar.render(node, { dates: report.dates, filters, today: dayKey(new Date()), measure, locale,
        format: measure === 'usd' ? value => usd(value) : num, onPick: day => selectDay(day, day), emptyText: t(busy ? 'loading' : 'empty') });
      return;
    }
    if (!series?.length || !width) { node.replaceChildren(el('div', 'empty', t(busy ? 'loading' : 'empty'))); return; }
    const lines = view === 'performance', key = lines ? timing : measure;
    const left = lines || key === 'usd' ? 69 : 49, top = 12, bottom = height - 24, dy = bottom - top;
    const dx = (width - left - 14) / series.length;
    const samples = lines ? series.flatMap(p => [...p.parts.values()].map(row => row[key]).filter(Number.isFinite)) : series.map(p => p[key]);
    if (!samples.length) { node.replaceChildren(el('div', 'empty', t('noTiming'))); return; }
    const peak = samples.reduce((max, value) => Math.max(max, value), 0) || 1;
    const step = 10 ** (Math.floor(Math.log10(peak)) - 1);
    const ceiling = Math.ceil(peak / step) * step;
    const chart = svg('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'group', 'aria-label': t(view) + ' · ' + t(key) });
    const tick = Math.max(1, Math.ceil(54 / dx));
    for (let i = 0; i <= 4; i++) {
      const y = bottom - dy * i / 4, value = ceiling * i / 4;
      const label = value > 1000 ? fmt(value) : String(Number(value.toPrecision(3)));
      chart.append(svg('line', { x1: left, x2: width - 5, y1: y, y2: y, stroke: 'var(--line)', 'stroke-dasharray': i ? '3 4' : '0' }),
        svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, lines ? key === 'speed' ? label + ' t/s' : duration(value)
          : (key === 'usd' ? '$' : '') + label));
    }
    if (lines) {
      // Keep gaps where a model has no timing samples on a given day.
      for (const model of report.models) {
        let previous;
        series.forEach((point, i) => {
          const value = point.parts.get(model.key)?.[key];
          if (value == null) { previous = null; return; }
          const x = left + (i + .5) * dx, y = bottom - value / ceiling * dy, stroke = color(model.key);
          if (previous) chart.append(svg('line', { x1: previous.x, y1: previous.y, x2: x, y2: y, stroke, 'stroke-width': 2 }));
          chart.append(svg('circle', { cx: x, cy: y, r: dx < 10 ? 1.8 : 3, fill: stroke, stroke: 'var(--paper)', 'stroke-width': 1 }));
          previous = { x, y };
        });
      }
    }
    const groupWidth = Math.max(1, Math.min(42, dx * .69));
    series.forEach((point, i) => {
      const x = left + (i + .5) * dx;
      const g = svg('g', { tabindex: 0, role: 'button', 'aria-label': range(point) + ' ' + metric(point, key, false) });
      g.append(svg('rect', { x: x - dx / 2, y: top - 4, width: dx, height: dy + 4, fill: 'var(--soft)', opacity: 0, class: 'hover' }));
      let y = bottom;
      for (const row of lines ? [] : report.models) {
        const value = point.parts.get(row.key)?.[key];
        if (!value) continue;
        const h = value / ceiling * dy;
        y -= h;
        g.append(svg('rect', { x: x - groupWidth / 2, y, width: groupWidth, height: h, fill: color(row.key),
          rx: Math.min(3, h / 4, groupWidth / 5), 'pointer-events': 'none' }));
      }
      if (i % tick === 0 && (i === 0 || x < width - 17))
        chart.append(svg('text', { x, y: height - 4, 'text-anchor': 'middle' }, point.key.slice(5).replace('-', '/')));
      g.onpointerenter = g.onfocus = event => tip(event, point);
      g.onpointerleave = g.onblur = hideTip;
      g.onclick = () => { hideTip(); selectDay(point.key, point.end); };
      g.onkeydown = e => { if (e.key === 'Enter') g.onclick(); };
      chart.append(g);
    });
    node.replaceChildren(chart);
  }
  function distribution() {
    const total = report.all[measure];
    const ring = svg('svg', { width: 138, height: 138, viewBox: '0 0 138 138' });
    const circle = (stroke, more) => svg('circle', { cx: 69, cy: 69, r: 57, fill: 'none', stroke,
      'stroke-width': 15, pathLength: 100, transform: 'rotate(-90 69 69)', ...more });
    ring.append(circle('var(--soft)'));
    let offset = 0;
    $('#shares').replaceChildren(); $('#legend').replaceChildren();
    for (const row of [...report.models].sort((a, b) => b[measure] - a[measure])) {
      const share = total ? row[measure] / total : 0, name = modelName(row.key, row.label);
      const fill = color(row.key);
      if (share) {
        const arc = circle(fill, { 'stroke-dasharray': Math.max(.01, share * 100 - (share === 1 ? 0 : .46)) + ' 100',
          'stroke-dashoffset': -offset, 'data-model': row.key });
        arc.append(svg('title', {}, name + ' · ' + pct(share)));
        arc.onclick = () => selectModel(row.key);
        ring.append(arc); offset += share * 100;
      }
      const button = el('button'), legend = el('button');
      button.title = name + ' · ' + metric(row, measure, false);
      button.append(dot(row.key), el('b', '', name), el('span', '', metric(row, measure)), el('strong', '', pct(share)));
      legend.append(dot(row.key), name);
      button.onclick = legend.onclick = () => selectModel(row.key);
      $('#shares').append(button);
      if (view !== 'performance' || row[timing] != null) $('#legend').append(legend);
    }
    const center = el('div', 'center');
    center.append(el('b', '', report.models.length), el('span', 'muted', t('modelCount')));
    $('#mix-unit').textContent = t(measure === 'usd' ? 'price' : measure);
    $('#ring').replaceChildren(ring, center);
  }
  const pageSize = 10;
  function table() {
    const nameKey = { chats: 'conversation', dates: 'date', models: 'model', projects: 'project' }[tab];
    const cols = columns === 'performance'
      ? ['label', 'speed', 'ttft', 'toolMs', 'generated', 'generationMs', 'timedRequests', 'firstTokenCount']
      : ['label', 'tokens', 'requests', 'input', 'cached', 'hit', 'output', 'reasoning', 'usd', 'savings'];
    if (columns === 'usage' && report.all.writes) cols.splice(5, 0, 'writes');
    const row = el('tr');
    for (const key of cols) {
      const th = el('th'), b = el('button', key === order ? 'active' : '', t(key === 'label' ? nameKey : key));
      if (timingHints[key]) b.title = t(timingHints[key]);
      if (key === order) {
        const arrow = icon('down', 12);
        if (direction > 0) arrow.style.transform = 'rotate(180deg)';
        b.append(arrow); th.setAttribute('aria-sort', direction > 0 ? 'ascending' : 'descending');
      }
      b.onclick = () => { direction = key === order ? -direction : -1; order = key; page = 0; table(); };
      th.append(b); row.append(th);
    }
    $('thead').replaceChildren(row);
    const name = r => tab === 'dates' ? r.key === 'unknown' ? t('unknown') : r.label
      : tab === 'projects' ? projects.get(r.key) || t('noProject')
      : tab === 'chats' ? title(sessions.get(r.key)) : modelName(r.key, r.label);
    const rows = report[tab].filter(r => name(r).toLowerCase().includes(search));
    rows.sort((a, b) => {
      if (order === 'label') return direction * name(a).localeCompare(name(b), locale);
      if (a[order] == null || b[order] == null) return Number(a[order] == null) - Number(b[order] == null);
      return direction * (a[order] - b[order]);
    });
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    page = Math.min(page, pages - 1);
    const body = $('tbody');
    body.replaceChildren();
    for (const group of rows.slice(page * pageSize, (page + 1) * pageSize)) {
      const tr = el('tr'), lead = el('td'), button = el('button');
      if (tab === 'models') button.append(dot(group.key));
      button.append(el('span', 'cell-name', name(group)));
      if (tab === 'chats' && group.kind && group.kind !== 'chat') button.append(el('span', 'tag', t(group.kind)));
      if (group.agents) button.append(el('span', 'tag', '+' + group.agents + ' ' + t('agent')));
      if (group.archived) button.append(el('span', 'tag', t('archived')));
      button.title = t('pick') + ' · ' + name(group) + (group.last ? ' · ' + group.last : '');
      button.onclick = () => {
        if (tab === 'chats') { filters.ids = new Set([group.key]); setTab('models'); }
        else if (tab === 'projects') { filters.projects = new Set([group.key]); setTab('chats'); }
        else if (tab === 'models') { filters.models = new Set([group.key]); setTab('dates'); }
        else if (group.key !== 'unknown') { filters.from = filters.to = group.key; period = 'custom'; setTab('chats'); }
      };
      lead.append(button);
      if (tab === 'chats' && !filters.models.size && !filters.from && !filters.to) {
        if (group.turns != null) lead.append(el('div', 'muted',
          [group.last, num(group.turns) + ' ' + t('turns'), num(group.tools) + ' ' + t('tools')].filter(Boolean).join(' · ')));
      }
      tr.append(lead);
      for (const key of cols.slice(1)) {
        const cell = el('td');
        cell.append(el('span', key === 'hit' ? 'rate' : key === 'tokens' ? 'strong' : '', metric(group, key)));
        cell.title = metric(group, key, false);
        tr.append(cell);
      }
      body.append(tr);
    }
    if (!rows.length) {
      const tr = el('tr'), td = el('td');
      td.colSpan = cols.length; td.append(el('div', 'empty', t(busy ? 'loading' : 'empty'))); tr.append(td); body.append(tr);
    }
    $('#prev').disabled = page === 0; $('#next').disabled = page + 1 >= pages;
    $('#page').textContent = (page + 1) + ' / ' + pages;
    $('#rows-info').textContent = rows.length + ' ' + t('rows');
  }

  function status() {
    const pending = busy && (!stamp || loaded < sessions.size);
    $('#live').textContent = failure ? t('pending') : pending ? t('loading') + ' ' + loaded + '/' + sessions.size : t('live') + ' ' + stamp;
    $('#progress').hidden = !pending;
    $('#progress i').style.width = (sessions.size ? 100 * loaded / sessions.size : 0) + '%';
    $('#refresh').disabled = busy;
    $('#refresh').classList.toggle('busy', pending);
    $('#export').disabled = pending || !report?.detail.length;
    const unread = [...sessions.values()].filter(chat => chat.unavailable).length;
    const messages = [];
    if (failure) messages.push(t('retry'));
    if (filters.from && filters.to && filters.from > filters.to) messages.push(t('invalid'));
    if (unread) messages.push(unread + ' ' + t('unread'));
    if (report?.all.partial) messages.push(t('partial'));
    $('#warn').textContent = messages.join('  ·  '); $('#warn').hidden = !messages.length;
  }
  function render() {
    cancelAnimationFrame(frame); hideTip();
    roots = UsageStats.groupSessions(sessions, filters);
    projects = projectList();
    report = UsageStats.aggregate(sessions, filters);
    series = UsageStats.timeline(report, filters, dayKey(new Date()));
    controls(); cards(); graph(); distribution(); table(); status();
    $('#scope').textContent = 'Codex  /  ' + t('subtotal') + '  ' + report.chats.length + ' / ' + new Set(roots.values()).size;
    $('#source').textContent = [timeZone, t('basis')].filter(Boolean).join('  ·  ');
    $('#basis').textContent = ['API Standard', checked].filter(Boolean).join('  ·  ');
  }
  function scheduleRender() { cancelAnimationFrame(frame); frame = requestAnimationFrame(render); }

  async function load(force = false) {
    if (busy || stopped) return;
    clearTimeout(poll);
    let changed = force || !stamp || failure;
    busy = true; failure = false; status();
    try {
      if (!connected) await init();
      const data = await query({});
      changed ||= timeZone !== data.timeZone || checked !== data.prices || preference !== data.locale;
      timeZone = data.timeZone; checked = data.prices; preference = data.locale; context();
      const old = new Map(sessions);
      const queue = [];
      sessions.clear();
      for (const item of data.sessions) {
        const prev = old.get(item.id);
        const same = prev && prev.revision === item.revision && !prev.unavailable;
        changed ||= !same || item.title !== prev.title || item.archived !== prev.archived;
        if (!same || force) queue.push(item);
        sessions.set(item.id, { ...(prev || {}), ...item });
      }
      loaded = sessions.size - queue.length;
      changed ||= old.size !== sessions.size;
      if (force || !stamp || old.size !== sessions.size) render();
      let lastPaint = performance.now();
      while (queue.length && !stopped) {
        const batch = [queue.shift()];
        let bytes = batch[0].size;
        while (batch.length < 6 && queue.length && bytes + queue[0].size < 48 * 1024 * 1024) {
          bytes += queue[0].size; batch.push(queue.shift());
        }
        const result = await query({ ids: batch.map(item => item.id) });
        for (const item of result.results) {
          const chat = sessions.get(item.id);
          if (chat) Object.assign(chat, { rows: [], unavailable: false }, item);
        }
        loaded += batch.length;
        status();
        if (performance.now() - lastPaint > 200) { scheduleRender(); lastPaint = performance.now(); }
      }
      stamp = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch {
      failure = true;
      // Only a successful batch may suppress a retry on the next refresh.
      for (const chat of sessions.values()) chat.revision = null;
    } finally {
      busy = false;
      if (!stopped) {
        if (changed) render();
        else status();
        if (!document.hidden) poll = setTimeout(load, 15000);
      }
    }
  }

  async function save() {
    const text = UsageStats.csv(report.detail);
    const filename = 'codex-usage-' + dayKey(new Date()) + '.csv';
    try {
      if (download) {
        const result = await rpc('ui/download-file', { contents: [{ type: 'resource',
          resource: { uri: 'ui://codex-usage-monitor/' + filename, mimeType: 'text/csv', text } }] });
        if (result?.isError) throw new Error('Download failed');
      } else {
        const link = el('a');
        link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
        link.download = filename; document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      }
    } catch { $('#warn').hidden = false; $('#warn').textContent = t('exportError'); }
  }
  document.querySelectorAll('.search').forEach(node => node.prepend(icon('search', 15)));
  $('.select').append(icon('down', 13));
  $('#find').oninput = choices;
  for (const id of Object.keys(facets)) $('#' + id).onclick = () => openChoice(id);
  $('#group-agents').onchange = e => {
    filters.groupAgents = e.target.checked;
    if (filters.groupAgents) filters = UsageStats.groupSelection(sessions, filters);
    change();
  };
  $('#kind').onchange = e => {
    filters.kind = e.target.value;
    if (filters.kind) filters.groupAgents = false;
    change();
  };
  $('#all').onclick = () => { draft.clear(); choices(); };
  $('#apply').onclick = () => { if (activeChoice) filters[activeChoice] = new Set(draft); change(); };
  $('#refresh').onclick = () => load(true);
  $('#reset').onclick = () => { filters = blank(); period = 'all'; change(); };
  $('#prev').onclick = () => { page--; table(); };
  $('#next').onclick = () => { page++; table(); };
  $('#search').oninput = e => { search = e.target.value.trim().toLowerCase(); page = 0; table(); controls(); };
  for (const id of ['from', 'to']) $('#' + id).onchange = e => { filters[id] = e.target.value; change(); };
  $('#export').onclick = save;
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#chooser,#ids,#projects,#models')) closeChoice(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeChoice(); hideTip(); } });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(poll);
    else load();
  });
  window.addEventListener('scroll', () => { closeChoice(); hideTip(); }, { passive: true });
  new ResizeObserver(() => { hideTip(); if (report) graph(); }).observe($('#graph'));
  context();
  load();
})();
