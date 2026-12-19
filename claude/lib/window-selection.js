'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TITLE_SUFFIX_RE = /\s+[\u2014-]\s+Claude$/;
const MAX_WINDOW_TITLE_LEN = 80;

function parseWindowTitle(windowTitle) {
  if (typeof windowTitle !== 'string') return null;
  const trimmed = windowTitle.trim();
  if (!trimmed || trimmed === 'Claude') return null;
  const stripped = trimmed.replace(TITLE_SUFFIX_RE, '').trim();
  if (!stripped || stripped === 'Claude') return null;
  return stripped;
}

function normalizeTitle(value) {
  if (typeof value !== 'string') return '';
  return value.split(/[\r\n]/, 1)[0].trim();
}

function matchSessionByCaption(windowTitle, candidates) {
  const caption = parseWindowTitle(windowTitle);
  if (!caption || !Array.isArray(candidates) || candidates.length === 0) return null;

  const captionLower = caption.toLowerCase();
  const ellipsisTruncated = caption.endsWith('...') || caption.endsWith('\u2026');
  const truncatedPrefix = ellipsisTruncated
    ? caption.replace(/(?:\.{3}|\u2026)$/, '').trim().toLowerCase()
    : (caption.length >= MAX_WINDOW_TITLE_LEN ? captionLower : null);

  let best = null;
  let bestScore = 0;
  let tied = [];

  for (const candidate of candidates) {
    const title = normalizeTitle(candidate?.title);
    if (!title) continue;
    const titleLower = title.toLowerCase();
    let score = 0;

    if (title === caption) {
      score = 1000 + title.length;
    } else if (titleLower === captionLower) {
      score = 900 + title.length;
    } else if (truncatedPrefix && truncatedPrefix.length >= 4 && titleLower.startsWith(truncatedPrefix)) {
      score = 500 + truncatedPrefix.length;
    } else if (titleLower.length > MAX_WINDOW_TITLE_LEN && titleLower.slice(0, MAX_WINDOW_TITLE_LEN).trim() === captionLower) {
      score = 600 + captionLower.length;
    }

    if (score > bestScore) {
      best = candidate;
      bestScore = score;
      tied = [candidate];
    } else if (score > 0 && score === bestScore && candidate.id !== best?.id) {
      tied.push(candidate);
    }
  }

  if (!best || tied.length > 1) return null;
  return best;
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLiveCliSessionIds(sessionsDir, isPidAlive = defaultIsPidAlive) {
  const liveIds = new Set();
  if (!sessionsDir) return liveIds;
  let entries;
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return liveIds;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const match = entry.name.match(/^(\d+)\.json$/);
    if (!match) continue;
    const filePid = Number(match[1]);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(sessionsDir, entry.name), 'utf8'));
    } catch {
      continue;
    }
    const pid = Number.isInteger(data?.pid) && data.pid > 0 ? data.pid : filePid;
    if (!isPidAlive(pid)) continue;
    const sid = typeof data?.sessionId === 'string' ? data.sessionId.trim() : '';
    if (sid) liveIds.add(sid);
  }
  return liveIds;
}

function readJsonSafe(filePath) {
  try {
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size === 0 || stat.size > 4 * 1024 * 1024) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function scanLocalMetadataFiles(rootDir, maxDepth = 4) {
  const results = [];
  if (!rootDir) return results;
  const stack = [{ dir: rootDir, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Never recurse into sandbox .claude directories when searching for local_*.json metadata
        if (depth < maxDepth && entry.name !== '.claude' && !entry.name.startsWith('local_')) {
          stack.push({ dir: fullPath, depth: depth + 1 });
        }
      } else if (entry.isFile() && /^local_.+\.json$/i.test(entry.name)) {
        const data = readJsonSafe(fullPath);
        if (!data) continue;
        const stem = entry.name.slice(0, -5);
        results.push({
          filePath: fullPath,
          dirPath: dir,
          stem,
          sessionId: typeof data.sessionId === 'string' && data.sessionId.trim() ? data.sessionId.trim() : stem,
          cliSessionId: typeof data.cliSessionId === 'string' && data.cliSessionId.trim() ? data.cliSessionId.trim() : null,
          title: normalizeTitle(data.title || ''),
          cwd: typeof data.cwd === 'string' ? data.cwd : '',
          originCwd: typeof data.originCwd === 'string' ? data.originCwd : '',
          userSelectedFolders: Array.isArray(data.userSelectedFolders)
            ? data.userSelectedFolders.filter(f => typeof f === 'string' && f.trim())
            : [],
          isRunning: data.isRunning === true || data.turnRunning === true,
          model: typeof data.model === 'string' ? data.model : '',
          effortLevel: typeof data.effortLevel === 'string' ? data.effortLevel : '',
          createdAt: Number.isFinite(data.createdAt) ? data.createdAt : null,
          lastActivityAt: Number.isFinite(data.lastActivityAt) ? data.lastActivityAt : null,
          isArchived: data.isArchived === true,
          parentSessionId: typeof data.parentSessionId === 'string' ? data.parentSessionId : null,
        });
      }
    }
  }
  return results;
}

function readDesktopMetadata(codeSessionsDir, coworkSessionsDir) {
  return {
    codeSessions: scanLocalMetadataFiles(codeSessionsDir, 3),
    coworkSessions: scanLocalMetadataFiles(coworkSessionsDir, 3),
  };
}

function candidateActivity(candidate) {
  return Math.max(
    Number.isFinite(candidate?.modified) ? candidate.modified : 0,
    Number.isFinite(candidate?.lastActivityAt) ? candidate.lastActivityAt : 0,
  );
}

function isCandidateRunning(candidate, liveSessionIds) {
  if (candidate?.isRunning) return true;
  if (!liveSessionIds || liveSessionIds.size === 0) return false;
  if (candidate?.id && liveSessionIds.has(candidate.id)) return true;
  if (candidate?.cliSessionId && liveSessionIds.has(candidate.cliSessionId)) return true;
  if (candidate?.desktopSessionId && liveSessionIds.has(candidate.desktopSessionId)) return true;
  return false;
}

function selectActiveSession(windowTitle, candidates, options = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const liveSessionIds = options.liveSessionIds instanceof Set ? options.liveSessionIds : new Set();
  const fallbackToLatest = options.fallbackToLatest !== false;

  // Prefer primary sessions (code/cowork/chat) over subagent files unless only subagents exist
  const primary = candidates.filter(c => c && !c.isSubagent && c.kind !== 'agent');
  const pool = primary.length > 0 ? primary : candidates.filter(Boolean);
  if (pool.length === 0) return null;

  // 1. Unique caption match against Desktop metadata + transcript titles
  const caption = parseWindowTitle(windowTitle);
  if (caption) {
    const matched = matchSessionByCaption(windowTitle, pool);
    if (matched) return { session: matched, matchReason: 'caption' };
    // If multiple sessions share the caption, disambiguate if uniquely one of them is running
    const captionLower = caption.toLowerCase();
    const runningMatches = pool.filter(c =>
      normalizeTitle(c.title).toLowerCase() === captionLower && isCandidateRunning(c, liveSessionIds));
    if (runningMatches.length === 1) {
      return { session: runningMatches[0], matchReason: 'caption-running' };
    }
  }

  // 2. Active session with isRunning: true or live ~/.claude/sessions/<pid>.json marker
  const running = pool
    .filter(c => isCandidateRunning(c, liveSessionIds))
    .sort((a, b) => candidateActivity(b) - candidateActivity(a));
  if (running.length > 0) {
    return { session: running[0], matchReason: 'running' };
  }

  // 3. Most recently modified .jsonl transcript
  if (fallbackToLatest) {
    const withTranscript = pool
      .filter(c => c.file && c.hasTranscript !== false)
      .sort((a, b) => candidateActivity(b) - candidateActivity(a));
    if (withTranscript.length > 0) {
      return { session: withTranscript[0], matchReason: 'latest' };
    }
  }

  // 4. Clean null fallback -> strip enters quota-only mode
  return null;
}

function selectSession(windowTitle, candidates, options = {}) {
  return selectActiveSession(windowTitle, candidates, options)?.session ?? null;
}

module.exports = {
  TITLE_SUFFIX_RE,
  MAX_WINDOW_TITLE_LEN,
  parseWindowTitle,
  matchSessionByCaption,
  defaultIsPidAlive,
  readLiveCliSessionIds,
  readDesktopMetadata,
  selectActiveSession,
  selectSession,
};
