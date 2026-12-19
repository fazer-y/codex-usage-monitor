# Changelog

## 0.6.0 - 2026-12-19

- **Claude Desktop Usage Monitor (`claude/` v0.1.0):** Add a native WPF titlebar strip for Claude Desktop on Windows with incremental local Code/Cowork JSONL parsing, rolling 5-hour/7-day plan quota fallback from `plan-usage-history.json`, 17 customizable counters, and atomic `claude_desktop_config.json` MCP registration.
- **Token Rate Unified Terminal (`unified/` v0.1.0):** Add a local Web Console (`127.0.0.1:17930`) aggregating GPT (Codex), Claude, and Gemini (Antigravity) with a smooth spline Token Rate chart, cross-harness Analytics, a unified 3-harness plugin and strip control center, and a zero-console Windows tray launcher with Desktop and Start Menu shortcuts (`npm run install:shortcut`).
- **Codex (`0.6.0`):** Recover `.jsonl.zst` archived sessions from `archived_sessions/`, fix token accounting when resuming legacy threads alongside detailed request records, and refine the strip with Windows 11 native typography, soft borders, and 0-DIP vertical titlebar alignment.
- **Antigravity (`0.2.2`):** Refine the titlebar strip with Windows 11 native typography, soft borders, right-edge icon clearance (`TITLEBAR_RIGHT=224`), and 0-DIP vertical titlebar alignment.

## 0.5.1 - 2026-12-12

- Wait for temporary Windows file locks to clear before replacing the installed launcher and window observer.

## 0.5.0 - 2026-12-12

- Customize the order and visibility of 16 title-bar counters. The strip saves preferences across launches.
- Compare turn and session cache hit rates. Inspect context headroom, compactions and recorded quota resets.
- Filter by project, roll nested subagents into their parent conversation and export the filtered details.
- Compare model speed, first-token latency and tool time. Pick a day from the interactive usage calendar.
- Deduplicate compaction events and isolate concurrent cache writes from the strip and dashboard.
- Preserve the folded strip during upgrades and wait for the installed window observer to exit before replacing it.
- Follow both desktop route formats and hide the strip on Dot pages without local session logs.

## 0.4.2 - 2026-12-12

- Center the model name, reasoning effort and Fast Mode icon on the same line at different Windows display scales.
- Remeasure the strip when it moves between monitors with different scale settings.

## 0.4.1 - 2026-12-12

- Share one local Node.js worker across concurrent Codex plugin clients. Each client keeps its own dashboard and request channel.
- Prefer the Codex desktop CLI during setup and detect compatible Node.js runtimes in Windows app packages and standard install folders.
- Recognize unpackaged Codex desktop windows and keep the uninstaller available if plugin registration fails.
- Add English and Chinese screenshots, installation instructions and usage examples.

## 0.4.0 - 2026-12-12

- Open the Usage Monitor dashboard from the Codex sidebar. Filter by conversation, model, chat type and date, inspect charts and export CSV.
- Review per-model and daily usage in the expanded strip. Select a date for its model breakdown.
- Track the active desktop route and recognize conversation switches in utility-process logs.
- Handle delayed desktop startup and recover from unexpected monitor or observer exits.
- Count detailed request records once alongside legacy counters and exclude inherited usage in forks.
- Fit whole counters across titlebar widths and restore them as space becomes available.
- Include Standard rates through GPT-6.3 Astra and keep historical model rates available offline.

- Follow the conversation view events emitted by newer Codex desktop versions.
- Show a waiting state for empty conversations and resolve new model names from the local Codex catalog.

## 0.3.0 - 2026-10-22

- Replace Electron with a native WPF window and vector controls.
- Reuse an installed Node.js 24.5+ runtime and remove bundled Chromium and Node.js.
- Preserve titlebar docking, responsive metrics, folding, themes, languages, and Codex lifecycle.
- Move commands into a right-click menu and remove taskbar and system-tray icons.
- Center vector icons on fixed canvases and keep chevrons stationary while rotating.
- Replace the system scrollbar with a slim rounded details scrollbar.
- Use translucent backgrounds while keeping text and icons opaque.
- Display Fast Mode with a lightning icon after reasoning effort.
- Persist parsed sessions across restarts and expire caches after one week without access.
- Retain incremental parsing state, usage deduplication, and in-flight tool timing in each cache.
- Keep up to 64 parsed conversations in memory and debounce cache writes.
- Refresh on log changes with a 15-second metadata fallback.

## 0.2.1 - 2026-10-21

- Replace hiding with a small right-side tab that restores the strip in one click.
- Free the titlebar by shrinking the native window to the tab's bounds.
- Keep folded tabs attached during window movement, resizing, and minimization.
- Restore the latest conversation statistics and preserve the full strip position.
- Skip hidden metric rendering while folded.
- Add a copyable installation prompt for coding agents to both READMEs.
- Bundle a local MCP server and a Codex plugin installer that reuses the installed application.
- Manage strip lifetime through Codex host detection and MCP connections.
- Install the app, shortcuts, and Codex connection in one operation.
- Check official Standard API prices once at startup and retain cached rates offline.
- Reprice existing conversations from request-tier subtotals without rereading logs.
- Remove manual setup wrappers and the unused full-file CLI parser.
- Follow Codex's language setting for the strip, details, controls, and tray menu.
- Adapt metric visibility to available space across supported UI languages.
- Find conversation-selection logs in both ordinary and Windows Store data folders.

## 0.2.0 - 2026-10-21

- Add a frameless desktop strip with Windows docking and conversation following.
- Read session updates incrementally and support historical logs above 50 MiB.
- Show full model names, reasoning effort, current-turn steps, tool calls, duration, first-token latency, and throughput.
- Adapt strip width and metric priority to the Codex titlebar.
- Exclude tool waits from request-based throughput estimates.
- Read local Codex appearance settings when entering a conversation.
- Collapse details three seconds after focus leaves.
- Ship a Windows ZIP and installer with desktop and Start menu shortcuts.
- Remove terminal, tmux, and hook entrypoints from the desktop distribution.
- Refresh API prices on 2026-10-21 and separate input, cache reads, cache writes, and output costs.
- Add a Chinese README and desktop regression coverage.

## 0.1.0 - 2026-06-30

- Initial public release.
- Add Codex JSONL session parser.
- Add model, reasoning effort, token, context, cache, rate-limit, and cost
  summaries.
- Add `summary`, `statusline`, `json`, `watch`, and `doctor` CLI commands.
- Add Codex Stop hook entrypoint.
- Add zero-dependency Node test suite.
