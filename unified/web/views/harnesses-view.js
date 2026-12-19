// Harnesses View — Unified Plugin, MCP/Sidecar & Titlebar Strip Control Center

import {
  escapeHtml,
  formatCompactTokens,
  formatInteger,
  formatPercent,
  formatQuotaPercent,
  formatRate,
  formatTimestamp,
} from '../format.js';

const PRESETS = ['compact', 'balanced', 'full', 'default'];

const STANDARD_BACKEND_NOTE_PATTERNS = [
  /^Registered in Codex config\.toml\./i,
  /^Install registers the MCP plugin in ~\/\.codex\/config\.toml/i,
  /^Restart Claude Desktop after /i,
  /^Sidecar \(.+\) enabled in ~\/\.gemini\/config\/config\.json\.?$/i,
  /^Sidecar \(.+\) installed but currently disabled\.?$/i,
  /^Install copies the sidecar bundle \(.+\) and enables /i,
];

/**
 * Localizes standard English backend plugin notes via i18n while preserving
 * any custom diagnostic note or config error verbatim.
 */
export function resolvePluginHelperNote(harness, t) {
  const plugin = harness?.plugin || {};
  const rawNote = typeof plugin.notes === 'string' ? plugin.notes.trim() : '';
  const hasError = Boolean(plugin.error);

  if (hasError) {
    return { text: rawNote || String(plugin.error), isError: true };
  }

  if (rawNote && !STANDARD_BACKEND_NOTE_PATTERNS.some((re) => re.test(rawNote))) {
    return { text: rawNote, isError: false };
  }

  const id = harness?.id || '';
  const mech = plugin.mechanism || '';

  if (id === 'codex' || mech === 'codex-plugin-mcp') {
    return {
      text: t(plugin.installed ? 'harnesses.note.codexInstalled' : 'harnesses.note.codexInstall'),
      isError: false,
    };
  }
  if (id === 'claude' || mech === 'claude-desktop-mcp') {
    return {
      text: t('harnesses.note.claudeRestart'),
      isError: false,
    };
  }
  if (id === 'antigravity' || mech === 'antigravity-sidecar') {
    const key = plugin.installed
      ? (plugin.enabled ? 'harnesses.note.antigravityEnabled' : 'harnesses.note.antigravityDisabled')
      : 'harnesses.note.antigravityInstall';
    return { text: t(key), isError: false };
  }

  return { text: rawNote, isError: false };
}

function extractQuotaWindows(quota, t) {
  if (!quota || typeof quota !== 'object') return [];
  const u = quota.u && typeof quota.u === 'object' ? quota.u : quota;
  const rows = [];
  const pushIfNum = (labelKey, val) => {
    if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
      rows.push({ label: t(labelKey), pct: Math.max(0, Math.min(100, Number(val))) });
    }
  };
  pushIfNum('harnesses.quota.fiveHour', quota.fiveHour ?? quota.fiveHourPct ?? u.fh);
  pushIfNum('harnesses.quota.sevenDay', quota.sevenDay ?? quota.sevenDayPct ?? u.sd);
  pushIfNum('harnesses.quota.opus', quota.sevenDayOpus ?? u.so);
  pushIfNum('harnesses.quota.sonnet', quota.sevenDaySonnet ?? u.sn);
  pushIfNum('harnesses.quota.cowork', quota.sevenDayCowork ?? u.cw);
  return rows;
}

function healthStatusBadge(status, t) {
  if (status === 'ok') return `<span class="status-badge is-ok">${escapeHtml(t('harnesses.status.ok'))}</span>`;
  if (status === 'empty') return `<span class="status-badge is-muted">${escapeHtml(t('harnesses.status.empty'))}</span>`;
  if (status === 'missing') return `<span class="status-badge is-warn">${escapeHtml(t('harnesses.status.missing'))}</span>`;
  if (status === 'error') return `<span class="status-badge is-err">${escapeHtml(t('harnesses.status.error'))}</span>`;
  return `<span class="status-badge is-muted">${escapeHtml(status || '—')}</span>`;
}

function normalizeStripPreferenceItems(payload) {
  const rawList = Array.isArray(payload)
    ? payload
    : (payload?.items || payload?.metrics || payload?.preferences?.items || payload?.preferences || []);
  return rawList.map((item) => ({
    kind: item.kind,
    label: item.label || item.kind,
    enabled: Boolean(item.enabled),
    defaultEnabled: item.defaultEnabled !== undefined ? Boolean(item.defaultEnabled) : true,
  }));
}

export function renderHarnessesView(container, ctx) {
  const {
    state,
    t,
    locale,
    onBatchAction,
    onApplyPreset,
    onHarnessAction,
    onPluginOp,
    onOpenStripEditor,
    onForceRescan,
    onRetry,
  } = ctx;

  const { harnesses, harnessesLoading, harnessesError, busyKey, selectedPreset } = state;

  if (harnessesError && (!harnesses || !harnesses.length)) {
    container.innerHTML = `
      <section class="harnesses-page">
        <div class="card empty-state">
          <div class="empty-state-title">${escapeHtml(t('errors.loadFailed'))}</div>
          <div class="empty-state-desc">${escapeHtml(harnessesError)}</div>
          <button type="button" class="btn btn-primary" id="hr-retry">${escapeHtml(t('actions.retry'))}</button>
        </div>
      </section>
    `;
    container.querySelector('#hr-retry')?.addEventListener('click', onRetry);
    return;
  }

  const list = Array.isArray(harnesses) ? harnesses : [];
  const isBusy = (key) => busyKey === key || busyKey === 'all';

  const cardsHtml = list.map((h) => {
    const accent = h.id === 'codex'
      ? 'var(--color-gpt)'
      : (h.id === 'claude'
        ? 'var(--color-claude)'
        : (h.id === 'antigravity' ? 'var(--color-gemini)' : (h.accentColor || '#10a37f')));
    const host = h.hostApp || {};
    const strip = h.stripMonitor || {};
    const plugin = h.plugin || {};
    const health = h.dataHealth || {};
    const live = h.liveSnapshot || {};
    const quotaWindows = extractQuotaWindows(live.quota, t);

    const hostBadge = host.running
      ? `<span class="status-badge is-ok">${escapeHtml(t('harnesses.status.running'))}</span>`
      : (host.detected
        ? `<span class="status-badge is-muted">${escapeHtml(t('harnesses.status.installed'))}</span>`
        : `<span class="status-badge is-warn">${escapeHtml(t('harnesses.status.notInstalled'))}</span>`);

    const stripBadge = strip.running
      ? `<span class="status-badge is-ok">${escapeHtml(t('harnesses.status.running'))}</span>`
      : (strip.built
        ? `<span class="status-badge is-muted">${escapeHtml(t('harnesses.status.stopped'))}</span>`
        : `<span class="status-badge is-warn">${escapeHtml(t('harnesses.status.notBuilt'))}</span>`);

    const pluginBadge = plugin.installed
      ? (plugin.enabled
        ? `<span class="status-badge is-ok">${escapeHtml(t('harnesses.status.enabled'))}</span>`
        : `<span class="status-badge is-warn">${escapeHtml(t('harnesses.status.disabled'))}</span>`)
      : `<span class="status-badge is-muted">${escapeHtml(t('harnesses.status.notInstalled'))}</span>`;

    const mechLabel = plugin.mechanism
      ? t(`harnesses.mech.${plugin.mechanism}`)
      : '—';

    const pluginNoteInfo = resolvePluginHelperNote(h, t);
    const pluginNotes = pluginNoteInfo.text;
    const pluginNoteIsError = pluginNoteInfo.isError;

    const pidsText = Array.isArray(host.pids) && host.pids.length ? host.pids.join(', ') : '—';
    const rootsHtml = Array.isArray(health.roots) && health.roots.length
      ? `<div class="roots-list">${health.roots.map((r) => `
          <div class="root-item" title="${escapeHtml(r.path || '')}">
            <span style="color:${r.exists && r.readable !== false ? 'var(--status-ok)' : 'var(--status-warn)'}">${r.exists ? '●' : '○'}</span>
            <span class="root-path">${escapeHtml(r.path || '')}</span>
          </div>
        `).join('')}</div>`
      : '';

    const warningsHtml = Array.isArray(health.warnings) && health.warnings.length
      ? `<ul class="warning-list">${health.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
      : '';

    const liveHtml = live.available
      ? `
        <div class="kv-list">
          <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.activeChat'))}</span><span class="kv-val" title="${escapeHtml(live.conversationTitle || '')}">${escapeHtml(live.conversationTitle || '—')}</span></div>
          <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.model'))}</span><span class="kv-val mono">${escapeHtml(live.model || '—')}</span></div>
          <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.tokens'))}</span><span class="kv-val mono">${escapeHtml(formatCompactTokens(live.tokens))}</span></div>
          <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.cacheHit'))}</span><span class="kv-val mono">${escapeHtml(formatPercent(live.cacheHit))}</span></div>
          <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.speed'))}</span><span class="kv-val mono">${live.genSpeed ? `${escapeHtml(formatRate(live.genSpeed))} tok/s` : '—'}</span></div>
        </div>
      `
      : `<div style="font-size:12px;color:var(--text-muted)">${escapeHtml(t('harnesses.live.idle'))}</div>`;

    const quotaHtml = quotaWindows.length
      ? `
        <div class="quota-bars" style="margin-top:4px">
          ${quotaWindows.map((q) => `
            <div class="quota-item">
              <div class="quota-head">
                <span>${escapeHtml(q.label)}</span>
                <span>${escapeHtml(formatQuotaPercent(q.pct))}</span>
              </div>
              <div class="quota-track">
                <div class="quota-fill" style="width:${q.pct.toFixed(1)}%;background:${accent}"></div>
              </div>
            </div>
          `).join('')}
        </div>
      `
      : '';

    const platformLabel = h.platform === 'gpt'
      ? 'GPT'
      : (h.platform === 'claude' ? 'Claude' : (h.platform === 'gemini' ? 'Gemini' : String(h.platform || '').toUpperCase()));
    const subtitleText = platformLabel.toLowerCase() === String(h.id || '').toLowerCase()
      ? platformLabel
      : `${platformLabel} · ${h.id}`;

    return `
      <article class="card harness-card" data-harness-id="${escapeHtml(h.id)}">
        <div class="harness-card-accent" style="background:${accent}"></div>

        <header class="harness-header">
          <div>
            <h2 class="harness-title">${escapeHtml(h.displayName || h.id)}</h2>
            <div class="harness-subtitle">${escapeHtml(subtitleText)}</div>
          </div>
          ${hostBadge}
        </header>

        <!-- Host App -->
        <section class="harness-section">
          <div class="harness-section-head">
            <span class="harness-section-title">${escapeHtml(t('harnesses.section.hostApp'))}</span>
            <span class="harness-pids-meta" title="${escapeHtml(t('harnesses.field.pids'))}: ${escapeHtml(pidsText)}">${escapeHtml(t('harnesses.field.pids'))}: <span class="mono">${escapeHtml(pidsText)}</span></span>
          </div>
          ${host.executablePath ? `<div class="root-item" title="${escapeHtml(host.executablePath)}"><span class="root-path">${escapeHtml(host.executablePath)}</span></div>` : ''}
        </section>

        <!-- Titlebar Strip Monitor -->
        <section class="harness-section">
          <div class="harness-section-head">
            <span class="harness-section-title">${escapeHtml(t('harnesses.section.strip'))}</span>
            ${stripBadge}
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">${escapeHtml(t('harnesses.field.pid'))}</span>
              <span class="kv-val mono">${strip.pid ? escapeHtml(strip.pid) : '—'}</span>
            </div>
          </div>
          <div class="harness-actions-row">
            <button type="button" class="btn btn-sm btn-success" data-act="start" data-id="${escapeHtml(h.id)}"${isBusy(`${h.id}:start`) || strip.running ? ' disabled' : ''}>${escapeHtml(t('harnesses.action.start'))}</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="stop" data-id="${escapeHtml(h.id)}"${isBusy(`${h.id}:stop`) || !strip.running ? ' disabled' : ''}>${escapeHtml(t('harnesses.action.stop'))}</button>
            <button type="button" class="btn btn-sm" data-act="restart" data-id="${escapeHtml(h.id)}"${isBusy(`${h.id}:restart`) ? ' disabled' : ''}>${escapeHtml(t('harnesses.action.restart'))}</button>
            <button type="button" class="btn btn-sm" data-open-strip-editor="${escapeHtml(h.id)}" data-name="${escapeHtml(h.displayName || h.id)}">${escapeHtml(t('harnesses.action.configureStrip'))}</button>
          </div>
        </section>

        <!-- Plugin / MCP / Sidecar -->
        <section class="harness-section">
          <div class="harness-section-head">
            <span class="harness-section-title">${escapeHtml(t('harnesses.section.plugin'))}</span>
            ${pluginBadge}
          </div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">${escapeHtml(t('harnesses.field.mechanism'))}</span>
              <span class="kv-val">${escapeHtml(mechLabel)}</span>
            </div>
          </div>
          <div class="harness-actions-row">
            ${!plugin.installed
              ? `<button type="button" class="btn btn-sm btn-primary" data-plugin-op="install" data-id="${escapeHtml(h.id)}"${plugin.canInstall === false || isBusy(`${h.id}:install`) ? ' disabled' : ''}>${escapeHtml(t('harnesses.action.install'))}</button>`
              : `
                <button type="button" class="btn btn-sm" data-plugin-op="toggle" data-enabled="${plugin.enabled ? 'true' : 'false'}" data-id="${escapeHtml(h.id)}"${plugin.canToggle === false || isBusy(`${h.id}:toggle`) ? ' disabled' : ''}>${escapeHtml(plugin.enabled ? t('harnesses.action.disable') : t('harnesses.action.enable'))}</button>
                <button type="button" class="btn btn-sm btn-danger" data-plugin-op="uninstall" data-id="${escapeHtml(h.id)}"${plugin.canUninstall === false || isBusy(`${h.id}:uninstall`) ? ' disabled' : ''}>${escapeHtml(t('harnesses.action.uninstall'))}</button>
              `
            }
          </div>
          ${pluginNotes ? `<div class="helper-note${pluginNoteIsError ? ' is-error' : ''}">${escapeHtml(pluginNotes)}</div>` : ''}
        </section>

        <!-- Data Health -->
        <section class="harness-section">
          <div class="harness-section-head">
            <span class="harness-section-title">${escapeHtml(t('harnesses.section.dataHealth'))}</span>
            ${healthStatusBadge(health.status, t)}
          </div>
          <div class="kv-list">
            <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.sessions'))}</span><span class="kv-val mono">${escapeHtml(formatInteger(health.sessionCount ?? 0))}</span></div>
            <div class="kv-row"><span class="kv-key">${escapeHtml(t('harnesses.field.lastActivity'))}</span><span class="kv-val">${escapeHtml(formatTimestamp(health.lastActivityAt, locale))}</span></div>
          </div>
          ${rootsHtml}
          ${warningsHtml}
          <div class="harness-actions-row">
            <button type="button" class="btn btn-sm" data-act="open-dir" data-id="${escapeHtml(h.id)}"${isBusy(`${h.id}:open-dir`) ? ' disabled' : ''}>${escapeHtml(t('harnesses.action.openDir'))}</button>
          </div>
        </section>

        <!-- Live Activity & Plan Quota -->
        <section class="harness-section">
          <div class="harness-section-head">
            <span class="harness-section-title">${escapeHtml(t('harnesses.section.live'))}</span>
          </div>
          ${liveHtml}
          ${quotaHtml}
        </section>
      </article>
    `;
  }).join('');

  container.innerHTML = `
    <section class="harnesses-page" aria-busy="${harnessesLoading ? 'true' : 'false'}">
      <div class="card batch-bar">
        <div class="batch-group">
          <button type="button" class="btn btn-success" id="hr-start-all"${isBusy('all') ? ' disabled' : ''}>${escapeHtml(t('harnesses.batch.startAll'))}</button>
          <button type="button" class="btn btn-danger" id="hr-stop-all"${isBusy('all') ? ' disabled' : ''}>${escapeHtml(t('harnesses.batch.stopAll'))}</button>
          <button type="button" class="btn" id="hr-restart-all"${isBusy('all') ? ' disabled' : ''}>${escapeHtml(t('harnesses.batch.restartAll'))}</button>
        </div>
        <div class="batch-group">
          <select class="select" id="hr-preset-select" aria-label="${escapeHtml(t('harnesses.batch.presetLabel'))}">
            ${PRESETS.map((p) => `<option value="${p}"${(selectedPreset || 'balanced') === p ? ' selected' : ''}>${escapeHtml(t(`harnesses.preset.${p}`))}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-primary" id="hr-apply-preset"${isBusy('preset') ? ' disabled' : ''}>${escapeHtml(t('harnesses.batch.applyPreset'))}</button>
          <button type="button" class="btn" id="hr-force-rescan"${isBusy('rescan') ? ' disabled' : ''}>${escapeHtml(t('harnesses.batch.forceRescan'))}</button>
        </div>
      </div>

      <div class="harness-grid">
        ${cardsHtml || `<div class="card empty-state" style="grid-column:1/-1"><div class="empty-state-title">${escapeHtml(t('errors.loadFailed'))}</div></div>`}
      </div>
    </section>
  `;

  container.querySelector('#hr-start-all')?.addEventListener('click', () => onBatchAction('start'));
  container.querySelector('#hr-stop-all')?.addEventListener('click', () => onBatchAction('stop'));
  container.querySelector('#hr-restart-all')?.addEventListener('click', () => onBatchAction('restart'));
  container.querySelector('#hr-force-rescan')?.addEventListener('click', onForceRescan);
  container.querySelector('#hr-apply-preset')?.addEventListener('click', () => {
    const preset = container.querySelector('#hr-preset-select')?.value || 'balanced';
    onApplyPreset(preset);
  });

  container.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => onHarnessAction(btn.dataset.id, btn.dataset.act));
  });

  container.querySelectorAll('[data-plugin-op]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const op = btn.dataset.pluginOp;
      const payload = op === 'toggle' ? { enabled: btn.dataset.enabled !== 'true' } : {};
      onPluginOp(id, op, payload);
    });
  });

  container.querySelectorAll('[data-open-strip-editor]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onOpenStripEditor(btn.dataset.openStripEditor, btn.dataset.name || btn.dataset.openStripEditor);
    });
  });
}

/**
 * Opens the Strip Metrics Configurator modal for a single harness.
 */
export function openStripPreferencesModal(modalRoot, options) {
  const { harnessId, displayName, payload, t, onSave, onToast } = options;
  let items = normalizeStripPreferenceItems(payload);
  const initialDefaultOrder = Array.isArray(payload?.defaultOrder)
    ? payload.defaultOrder
    : items.map((i) => i.kind);
  let saving = false;

  function close() {
    modalRoot.classList.remove('is-open');
    modalRoot.setAttribute('aria-hidden', 'true');
    modalRoot.innerHTML = '';
    document.removeEventListener('keydown', onKeyDown);
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape') close();
  }

  function render() {
    const enabledCount = items.filter((i) => i.enabled).length;
    modalRoot.innerHTML = `
      <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="strip-modal-title">
        <div class="modal-header">
          <h3 class="modal-title" id="strip-modal-title">${escapeHtml(t('harnesses.modal.title', { name: displayName }))}</h3>
          <button type="button" class="btn btn-sm" id="strip-modal-close">${escapeHtml(t('actions.close'))}</button>
        </div>
        <div class="modal-body">
          ${items.map((item, idx) => `
            <div class="pref-item">
              <label class="pref-item-left" style="cursor:pointer">
                <input type="checkbox" data-pref-toggle="${idx}"${item.enabled ? ' checked' : ''}>
                <div>
                  <div style="font-weight:600;font-size:13px">${escapeHtml(item.label)}</div>
                  <div class="pref-kind">${escapeHtml(item.kind)}</div>
                </div>
              </label>
              <div class="pref-controls">
                <button type="button" class="btn btn-sm" data-pref-up="${idx}" title="${escapeHtml(t('harnesses.modal.moveUp'))}"${idx === 0 ? ' disabled' : ''}>↑</button>
                <button type="button" class="btn btn-sm" data-pref-down="${idx}" title="${escapeHtml(t('harnesses.modal.moveDown'))}"${idx === items.length - 1 ? ' disabled' : ''}>↓</button>
              </div>
            </div>
          `).join('')}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-sm" id="strip-modal-reset">${escapeHtml(t('harnesses.modal.resetDefault'))}</button>
          <div class="controls-cluster">
            <button type="button" class="btn btn-sm" id="strip-modal-cancel">${escapeHtml(t('actions.cancel'))}</button>
            <button type="button" class="btn btn-sm btn-primary" id="strip-modal-save"${saving || enabledCount === 0 ? ' disabled' : ''}>${escapeHtml(t('actions.save'))}</button>
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#strip-modal-close')?.addEventListener('click', close);
    modalRoot.querySelector('#strip-modal-cancel')?.addEventListener('click', close);

    modalRoot.querySelectorAll('[data-pref-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.prefToggle);
        const currentlyEnabled = items.filter((i) => i.enabled).length;
        if (!cb.checked && currentlyEnabled <= 1) {
          cb.checked = true;
          onToast(t('harnesses.modal.atLeastOne'), 'err');
          return;
        }
        items[idx].enabled = cb.checked;
        render();
      });
    });

    modalRoot.querySelectorAll('[data-pref-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.prefUp);
        if (idx <= 0) return;
        [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
        render();
      });
    });

    modalRoot.querySelectorAll('[data-pref-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.prefDown);
        if (idx >= items.length - 1) return;
        [items[idx], items[idx + 1]] = [items[idx + 1], items[idx]];
        render();
      });
    });

    modalRoot.querySelector('#strip-modal-reset')?.addEventListener('click', () => {
      const byKind = new Map(items.map((i) => [i.kind, i]));
      items = initialDefaultOrder
        .filter((k) => byKind.has(k))
        .map((k) => {
          const orig = byKind.get(k);
          return { ...orig, enabled: orig.defaultEnabled };
        });
      render();
    });

    modalRoot.querySelector('#strip-modal-save')?.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      render();
      try {
        const metrics = items.map(({ kind, enabled }) => ({ kind, enabled }));
        await onSave(harnessId, metrics);
        onToast(t('harnesses.modal.saved', { name: displayName }), 'ok');
        close();
      } catch (err) {
        saving = false;
        onToast(t('harnesses.toast.actionErr', { error: err?.message || t('harnesses.status.error') }), 'err');
        render();
      }
    });
  }

  modalRoot.onclick = (ev) => {
    if (ev.target === modalRoot) close();
  };
  document.addEventListener('keydown', onKeyDown);
  modalRoot.classList.add('is-open');
  modalRoot.setAttribute('aria-hidden', 'false');
  render();
}
