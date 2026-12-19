// Typed REST & SSE client for the Unified 3-Harness Local Console
// Zero external dependencies; connects strictly to same-origin /api/* endpoints.

export function buildQueryString(params = {}) {
  const sp = new URLSearchParams();
  for (const [key, raw] of Object.entries(params)) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (Array.isArray(raw)) {
      if (raw.length === 0) continue;
      sp.set(key, raw.join(','));
    } else if (typeof raw === 'boolean') {
      sp.set(key, raw ? 'true' : 'false');
    } else {
      sp.set(key, String(raw));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

async function requestJson(url, options = {}) {
  const { method = 'GET', body, signal } = options;
  const headers = { Accept: 'application/json' };
  const init = { method, headers, credentials: 'same-origin', signal };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => null)
    : await res.text().catch(() => '');

  if (!res.ok) {
    const message = (data && typeof data === 'object' && (data.error || data.message))
      || (typeof data === 'string' && data.trim())
      || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export const api = {
  getHealth(signal) {
    return requestJson('/api/health', { signal });
  },

  getOverview(params = {}, signal) {
    const qs = buildQueryString({
      from: params.from,
      to: params.to,
      metric: params.metric,
      smoothing: params.smoothing,
      scale: params.scale,
      harnesses: params.harnesses,
    });
    return requestJson(`/api/overview${qs}`, { signal });
  },

  getAnalytics(params = {}, signal) {
    const qs = buildQueryString({
      from: params.from,
      to: params.to,
      harnesses: params.harnesses,
      models: params.models,
      projects: params.projects,
      search: params.search,
      mergeSubagents: params.mergeSubagents,
      sort: params.sort,
      dir: params.dir,
      page: params.page,
      pageSize: params.pageSize,
    });
    return requestJson(`/api/analytics${qs}`, { signal });
  },

  getExportCsvUrl(params = {}) {
    const qs = buildQueryString({
      from: params.from,
      to: params.to,
      harnesses: params.harnesses,
      models: params.models,
      projects: params.projects,
      search: params.search,
      mergeSubagents: params.mergeSubagents,
    });
    return `/api/export.csv${qs}`;
  },

  async downloadCsv(params = {}, filename = 'token-rate-usage.csv') {
    const url = this.getExportCsvUrl(params);
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    }
  },

  getHarnesses(signal) {
    return requestJson('/api/harnesses', { signal });
  },

  runHarnessAction(id, action) {
    return requestJson(`/api/harnesses/${encodeURIComponent(id)}/${encodeURIComponent(action)}`, {
      method: 'POST',
      body: {},
    });
  },

  runAllHarnessesAction(action) {
    return requestJson(`/api/harnesses/all/${encodeURIComponent(action)}`, {
      method: 'POST',
      body: {},
    });
  },

  runPluginOp(id, op, payload = {}) {
    return requestJson(`/api/harnesses/${encodeURIComponent(id)}/plugin/${encodeURIComponent(op)}`, {
      method: 'POST',
      body: payload,
    });
  },

  getStripPreferences(id, locale = 'en', signal) {
    const qs = buildQueryString({ locale });
    return requestJson(`/api/harnesses/${encodeURIComponent(id)}/strip-preferences${qs}`, { signal });
  },

  updateStripPreferences(id, metrics, locale = 'en') {
    return requestJson(`/api/harnesses/${encodeURIComponent(id)}/strip-preferences`, {
      method: 'PUT',
      body: { metrics, locale },
    });
  },

  applyStripPresetAll(preset, locale = 'en') {
    return requestJson('/api/harnesses/strip-preferences/apply-preset', {
      method: 'POST',
      body: { preset, locale },
    });
  },

  refreshAll() {
    return requestJson('/api/refresh', {
      method: 'POST',
      body: {},
    });
  },
};

/**
 * Resilient SSE subscriber with exponential backoff & clean teardown.
 */
export function createEventStream(handlers = {}) {
  const {
    url = '/api/events',
    onStatus = () => {},
    onUsageUpdated = () => {},
    onHarnessesUpdated = () => {},
    onHeartbeat = () => {},
  } = handlers;

  let es = null;
  let closed = false;
  let reconnectTimer = null;
  let attempt = 0;

  function clearTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function safeParse(raw) {
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return { raw };
    }
  }

  function scheduleReconnect() {
    if (closed) return;
    clearTimer();
    attempt += 1;
    const delayMs = Math.min(20000, 1000 * Math.pow(1.6, Math.min(attempt, 6)));
    onStatus(attempt > 3 ? 'offline' : 'reconnecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
  }

  function connect() {
    if (closed) return;
    if (typeof EventSource === 'undefined') {
      onStatus('offline');
      return;
    }
    try {
      if (es) {
        es.close();
        es = null;
      }
      onStatus(attempt === 0 ? 'connecting' : 'reconnecting');
      es = new EventSource(url);

      es.addEventListener('open', () => {
        attempt = 0;
        onStatus('live');
      });

      es.addEventListener('usage-updated', (ev) => {
        attempt = 0;
        onStatus('live');
        onUsageUpdated(safeParse(ev.data));
      });

      es.addEventListener('harnesses-updated', (ev) => {
        attempt = 0;
        onStatus('live');
        onHarnessesUpdated(safeParse(ev.data));
      });

      es.addEventListener('heartbeat', (ev) => {
        attempt = 0;
        onStatus('live');
        onHeartbeat(safeParse(ev.data));
      });

      es.addEventListener('error', () => {
        if (es) {
          es.close();
          es = null;
        }
        scheduleReconnect();
      });
    } catch {
      scheduleReconnect();
    }
  }

  connect();

  return {
    reconnect() {
      attempt = 0;
      clearTimer();
      connect();
    },
    close() {
      closed = true;
      clearTimer();
      if (es) {
        es.close();
        es = null;
      }
    },
  };
}
