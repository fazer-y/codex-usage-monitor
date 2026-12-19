'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const QUOTA_KEY_MAP = Object.freeze({
  fh: 'fiveHour',
  sd: 'sevenDay',
  so: 'sevenDayOpus',
  sn: 'sevenDaySonnet',
  cw: 'sevenDayCowork',
  oa: 'sevenDayOauthApps',
  om: 'sevenDayOmelette',
  op: 'omelettePromotional',
  xu: 'extraUsage',
});

const QUOTA_KEYS = Object.keys(QUOTA_KEY_MAP);

function defaultClaudeAppDataDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Claude');
}

function defaultQuotaPath(claudeAppDataDir = defaultClaudeAppDataDir()) {
  return path.join(claudeAppDataDir, 'plan-usage-history.json');
}

function validPct(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseSampleV2(sample) {
  if (!sample || typeof sample !== 'object') return null;
  const t = sample.t;
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return null;
  const raw = sample.u;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const utilization = {};
  const named = {};
  let hasAny = false;
  for (const shortKey of QUOTA_KEYS) {
    const val = validPct(raw[shortKey]);
    named[QUOTA_KEY_MAP[shortKey]] = val;
    if (val !== null) {
      utilization[shortKey] = val;
      hasAny = true;
    }
  }
  if (!hasAny) return null;
  return { t, utilization, named };
}

function parseSampleV1(sample) {
  if (!sample || typeof sample !== 'object') return null;
  const t = sample.t;
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return null;
  const utilization = {};
  const named = {};
  let hasAny = false;
  for (const shortKey of QUOTA_KEYS) {
    const val = validPct(sample[shortKey]);
    named[QUOTA_KEY_MAP[shortKey]] = val;
    if (val !== null) {
      utilization[shortKey] = val;
      hasAny = true;
    }
  }
  if (!hasAny) return null;
  return { t, utilization, named };
}

function parsePlanUsageHistory(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const version = data.version;
  if (version !== 1 && version !== 2) return null;
  if (!Array.isArray(data.samples) || data.samples.length === 0) return null;

  const parseSample = version === 2 ? parseSampleV2 : parseSampleV1;
  let latest = null;
  let validCount = 0;

  for (const sample of data.samples) {
    const parsed = parseSample(sample);
    if (!parsed) continue;
    validCount++;
    if (!latest || parsed.t >= latest.t) latest = parsed;
  }

  if (!latest) return null;
  const updatedAt = new Date(latest.t).toISOString();
  // Intentionally omit raw org UUID so downstream logging/serialization never leaks PII.
  return {
    version,
    updatedAt,
    timestampMs: latest.t,
    sampleCount: validCount,
    ...latest.named,
    utilization: latest.utilization,
  };
}

function readPlanQuota(options = {}) {
  const filePath = typeof options === 'string'
    ? options
    : (options.quotaFile || defaultQuotaPath(options.claudeAppDataDir));
  try {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return null;
    // Guard against unexpectedly huge/corrupt files
    if (stat.size === 0 || stat.size > 16 * 1024 * 1024) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsePlanUsageHistory(parsed);
  } catch {
    return null;
  }
}

module.exports = {
  QUOTA_KEY_MAP,
  QUOTA_KEYS,
  defaultClaudeAppDataDir,
  defaultQuotaPath,
  parsePlanUsageHistory,
  readPlanQuota,
};
