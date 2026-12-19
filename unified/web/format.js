// Pure formatting & escaping utilities (browser + Node test safe)

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

export function formatCompactTokens(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs === 0) return '0';
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(abs >= 1e13 ? 0 : 1)}T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(abs >= 1e11 ? 1 : 1)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(abs >= 1e8 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}K`;
  return `${sign}${Math.round(abs)}`;
}

export function formatInteger(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Math.round(Number(value)).toLocaleString('en-US');
}

export function formatRate(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (Math.abs(n) >= 100) return Math.round(n).toLocaleString('en-US');
  if (Math.abs(n) >= 10) return n.toFixed(1);
  if (Math.abs(n) >= 1) return n.toFixed(1);
  if (n === 0) return '0';
  return n.toFixed(2);
}

export function formatMetricValue(value, metric) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  if (metric === 'dailyTokens') return formatCompactTokens(value);
  if (metric === 'dailyUsd') return formatUsd(value);
  if (metric === 'genSpeed') return `${formatRate(value)} tok/s`;
  return formatRate(value);
}

export function formatAxisTick(value, metric) {
  if (!Number.isFinite(Number(value))) return '';
  const n = Number(value);
  if (metric === 'dailyTokens') return formatCompactTokens(n);
  if (metric === 'dailyUsd') {
    if (n === 0) return '$0';
    if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`;
    return `$${n.toFixed(n < 10 ? 2 : 0)}`;
  }
  return Math.round(n).toLocaleString('en-US');
}

export function formatUsd(value, options = {}) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const prefix = options.partial ? '≥$' : '$';
  if (n === 0) return `${prefix}0.00`;
  if (Math.abs(n) >= 1000) return `${prefix}${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  if (Math.abs(n) >= 10) return `${prefix}${n.toFixed(2)}`;
  if (Math.abs(n) >= 0.01) return `${prefix}${n.toFixed(2)}`;
  return `${prefix}${n.toFixed(4)}`;
}

export function formatPercent(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(Number(ratio))) return '—';
  const n = Number(ratio);
  const pct = n <= 1 && n >= 0 ? n * 100 : n;
  return `${pct >= 99.95 ? '100' : pct.toFixed(pct >= 10 ? 1 : 1)}%`;
}

export function formatQuotaPercent(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return '—';
  return `${Math.round(Number(pct))}%`;
}

export function formatDurationMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms)) || Number(ms) <= 0) return '—';
  const n = Number(ms);
  if (n < 1000) return `${Math.round(n)}ms`;
  const sec = n / 1000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 2 : 1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (mins < 60) return `${mins}m ${rem}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

export function parseIsoDay(dayStr) {
  if (typeof dayStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayStr.trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function formatShortDay(dayStr, locale = 'en') {
  const parts = parseIsoDay(dayStr);
  if (!parts) return dayStr || '—';
  if (locale === 'zh-CN' || locale === 'zh-TW') {
    return `${parts.month}/${parts.day}`;
  }
  return `${MONTHS_EN[parts.month - 1]} ${parts.day}`;
}

export function formatEnShortDay(dayStr) {
  const parts = parseIsoDay(dayStr);
  if (!parts) return dayStr || '—';
  return `${MONTHS_EN[parts.month - 1]} ${parts.day}`;
}

export function formatDateRangeLabel(from, to, locale = 'en') {
  if (!from && !to) return '—';
  if (from && !to) return formatEnShortDay(from);
  if (!from && to) return formatEnShortDay(to);
  if (from === to) return formatEnShortDay(from);
  const f = parseIsoDay(from);
  const t = parseIsoDay(to);
  if (f && t && f.year !== t.year) {
    if (locale === 'zh-CN' || locale === 'zh-TW') {
      return `${from} – ${to}`;
    }
    return `${MONTHS_EN[f.month - 1]} ${f.day}, ${f.year} - ${MONTHS_EN[t.month - 1]} ${t.day}, ${t.year}`;
  }
  return `${formatEnShortDay(from)} - ${formatEnShortDay(to)}`;
}

export function formatTimestamp(isoString, locale = 'en') {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  try {
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function localIsoDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftLocalIsoDate(baseIso, deltaDays) {
  const parts = parseIsoDay(baseIso);
  if (!parts) return baseIso;
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
