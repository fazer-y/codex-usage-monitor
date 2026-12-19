# Architecture

`desktop/native` contains the WPF titlebar strip and a Win32 window observer. The observer tracks Claude Desktop (`claude.exe` verified by sibling `resources\app.asar` to distinguish it from the bundled Claude Code CLI binary), reads DWM extended frame bounds, visibility, focus, and window captions, and streams updates to the Node.js controller over stdio.

## Core data engine (`lib/`)

`lib/transcript.js` scans and parses local Claude JSONL transcripts from three surfaces:

- Claude Code CLI and Claude Desktop Code tab transcripts under `%USERPROFILE%\.claude\projects\<encoded-cwd>\<sessionId>.jsonl` (overrideable via `CLAUDE_CONFIG_DIR`), including subagents under `<sessionId>\subagents\agent-*.jsonl` and `subagents\workflows\*\agent-*.jsonl`.
- Cowork sandboxes under `%APPDATA%\Claude\local-agent-mode-sessions\<account>\<org>\local_<uuid>\.claude\projects\*\*.jsonl`.
- Cowork fallback `%APPDATA%\Claude\local-agent-mode-sessions\...\local_<uuid>\audit.jsonl`, read **only** when `.claude\projects` is absent or empty so tokens are never double-counted.

Transient files (`*.superseded-*`, `*.filling.jsonl`) and synthetic/non-user records (`version === "claude-export-import"`, `userType === "ant"`, `model === "<synthetic>"`, and non-subagent `isSidechain === true`) are skipped. Streaming assistant snapshots sharing `message.id || uuid` are deduplicated using per-bucket high-water marks, `tool_use` blocks are deduplicated per message, and all token counts normalize to inclusive input (`input = uncached + cache_read + cache_creation`) matching the Codex and Antigravity monitors. Estimated generation speed prefers `system/turn_duration` (`durationMs`) and falls back to `user`/`tool_result` → `assistant` timestamp deltas.

`lib/quota.js` reads `%APPDATA%\Claude\plan-usage-history.json`, supporting both `version: 2` (`samples[].u`) and legacy `version: 1` schemas across all verified plan utilization keys (`fh`, `sd`, `so`, `sn`, `cw`, `oa`, `om`, `op`, `xu`) while omitting raw organization UUIDs and returning `null` if missing or corrupt.

`lib/pricing.js` and `lib/prices.json` calculate API-equivalent USD cost and cache savings across the 2026 Claude model lineup (Haiku 4.5/5.5, Sonnet 4.6/5/5.5, Opus 4.5–5.5, Fable 5/5.1/5.2) plus legacy Claude 3.5/3.7/4/4.1 aliases, handling 5-minute vs 1-hour cache writes, `longPrompt` (>100k) tiers, and `fast` 2× tiers. Optional runtime updates can be merged safely from `%USERPROFILE%\.claude.json` (`additionalModelCostsCache`).

`lib/window-selection.js` resolves the active session from the Claude Desktop window caption (`<title> — Claude`) using a four-stage cascade:

1. Unique title match against Desktop metadata (`claude-code-sessions\**\local_*.json`, `local-agent-mode-sessions\**\local_*.json`) and transcript titles.
2. Active session marked `isRunning: true` in metadata or backed by a live PID marker in `%USERPROFILE%\.claude\sessions\<pid>.json`.
3. Most recently modified local `.jsonl` transcript.
4. `null` fallback so the strip switches cleanly to quota-only mode (`plan-usage-history.json`) when no local transcripts exist (for example, during cloud-only Claude Chat or on a fresh install).

`lib/session-store.js` (`SessionStore`) maintains a bounded in-memory LRU cache keyed by file path and `(ino, birthtimeNs, mtimeNs, size)` for incremental byte-offset JSONL parsing across live polls, exposes `read(windowTitle?)`, `readId(id)`, `readQuota()`, `getHealth()`, `release()`, and `close()`, and always surfaces `quota` even when zero local transcripts exist.

`lib/history.js` (`HistoryStore`, `MAX_BATCH = 6`) lists catalog metadata with revision hashes (without leaking raw filesystem paths), links subagents via `parentThreadId`, groups deduplicated requests by local request `day` (`YYYY-MM-DD`) and `model`, and provides batched `read(ids)` plus unlimited `readAll()` for the Unified Statistics Terminal.

## Desktop integration and build

`desktop/install-plugin.js` atomically registers `mcpServers["claude-usage-monitor"]` in `%APPDATA%\Claude\claude_desktop_config.json` without disturbing unrelated settings or MCP servers. `desktop/mcp-server.js` provides read-only usage and quota tools over stdio JSON-RPC and launches the single-instance WPF strip when Claude Desktop starts.

Run these commands from the `claude` folder using Windows x64 and Node.js 24.5 or later:

| Command | Result |
| --- | --- |
| `npm.cmd test` | Run core data, pricing, history, controller, and native layout tests. |
| `npm.cmd run build` | Compile `window-observer.exe` and `Claude Usage Monitor.exe`. |
| `npm.cmd run install:plugin` | Register the Claude Desktop MCP integration. |
| `npm.cmd start` | Launch the titlebar strip manually while Claude Desktop is open. |
