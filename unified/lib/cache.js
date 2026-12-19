'use strict';

const { createHash } = require('node:crypto');
const { HARNESSES } = require('./schema');

class UsageCache {
  constructor({ adapters = {}, ttlMs = 15_000, now = Date.now } = {}) {
    this.adapters = adapters;
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = new Map();
    this.snapshot = null;
    this.lastSyncMs = 0;
    this.inFlight = null;
  }

  async getData({ force = false } = {}) {
    const nowMs = this.now();
    if (!force && this.snapshot && (nowMs - this.lastSyncMs) < this.ttlMs) {
      return { ...this.snapshot, fromCache: true, changed: false };
    }
    return this.refresh();
  }

  async refresh() {
    if (this.inFlight) return this.inFlight;
    const task = this._runScan().finally(() => {
      if (this.inFlight === task) this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  async _runScan() {
    const syncMs = this.now();
    const syncIso = new Date(syncMs).toISOString();
    const previousRevision = this.snapshot?.revision || null;

    const harnessIds = HARNESSES.filter(id => this.adapters[id]);
    const settled = await Promise.allSettled(
      harnessIds.map(async id => ({ id, result: await this.adapters[id].scan() })),
    );

    const byHarness = {};
    const healthByHarness = {};
    const liveByHarness = {};
    const sourceErrors = new Set();
    const revTokens = [];

    for (let i = 0; i < harnessIds.length; i++) {
      const id = harnessIds[i];
      const outcome = settled[i];
      if (outcome.status === 'fulfilled') {
        const { records = [], revision = '', health = null, liveSnapshot = null } = outcome.value.result || {};
        this.entries.set(id, { records, revision, health, liveSnapshot, syncedAt: syncIso });
        byHarness[id] = records;
        healthByHarness[id] = health;
        liveByHarness[id] = liveSnapshot;
        if (health?.status === 'error') sourceErrors.add(id);
        revTokens.push(`${id}:${revision}`);
      } else {
        sourceErrors.add(id);
        const prev = this.entries.get(id);
        byHarness[id] = prev?.records || [];
        liveByHarness[id] = prev?.liveSnapshot || {
          available: false,
          conversationTitle: '',
          model: '',
          tokens: 0,
          cacheHit: null,
          genSpeed: null,
          quota: null,
        };
        healthByHarness[id] = {
          status: 'error',
          roots: prev?.health?.roots || [],
          sessionCount: prev?.health?.sessionCount || 0,
          unreadableCount: prev?.health?.unreadableCount || 0,
          lastActivityAt: prev?.health?.lastActivityAt || null,
          lastSyncAt: syncIso,
          warnings: [outcome.reason?.message || `Failed to scan ${id} usage data.`],
        };
        revTokens.push(`${id}:error:${prev?.revision || ''}`);
      }
    }

    const records = [];
    for (const id of harnessIds) {
      for (const rec of byHarness[id]) records.push(rec);
    }

    const revision = createHash('sha256').update(revTokens.join('|')).digest('hex').slice(0, 16);
    const changed = previousRevision !== null && previousRevision !== revision;

    this.snapshot = {
      records,
      byHarness,
      healthByHarness,
      liveByHarness,
      sourceErrors,
      revision,
      syncedAt: syncIso,
    };
    this.lastSyncMs = syncMs;

    return { ...this.snapshot, fromCache: false, changed };
  }

  getCachedSnapshot() {
    return this.snapshot;
  }

  invalidate() {
    this.lastSyncMs = 0;
  }

  async close() {
    const closers = Object.values(this.adapters).map(a => Promise.resolve().then(() => a?.close?.()));
    await Promise.allSettled(closers);
    this.entries.clear();
    this.snapshot = null;
  }
}

module.exports = { UsageCache };
