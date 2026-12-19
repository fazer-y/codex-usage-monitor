# Claude Usage Monitor

[简体中文](README.zh-CN.md) · [Architecture](docs/ARCHITECTURE.md) · [Token Rate Hub](../unified/README.md) · [Codex edition](../README.md)

Track local Claude Code and Cowork session tokens, cache hit rates, estimated generation speed, and rolling plan quotas in the Claude Desktop title bar on Windows.

## Highlights

- **Titlebar strip.** Follows the active Claude Desktop window with native Windows 11 typography, dark/light theme matching, and zero-DIP vertical titlebar alignment.
- **Quota-only fallback.** Reads rolling 5-hour and 7-day plan utilization (plus Opus, Sonnet, Cowork, OAuth, and extra buckets) from `%APPDATA%\Claude\plan-usage-history.json`, so the strip stays useful even during cloud-only Claude Chat sessions or on a fresh install.
- **Local session tracking.** Parses Claude Code and Cowork JSONL transcripts incrementally (with `audit.jsonl` fallback only when `.claude\projects` is absent) and resolves the active chat from the window title, running metadata, or latest transcript.
- **Customizable counters.** Right-click the strip and select **Customize strip** to pick and reorder 17 metrics; higher items remain visible as the window narrows. Supports English, Simplified Chinese, and Traditional Chinese.
- **Atomic MCP integration.** Registers read-only `get_claude_usage` and `get_plan_quota` tools in `%APPDATA%\Claude\claude_desktop_config.json` without touching unrelated settings or servers, and launches the single-instance strip automatically when Claude Desktop starts.

## Quick start

Requires Windows x64 and Node.js 24.5 or later (zero external npm dependencies). Run from the `claude/` folder:

```powershell
npm run build
npm run install:plugin
```

1. Quit and reopen Claude Desktop so it loads the registered `claude-usage-monitor` MCP server.
2. Open a Code or Cowork session to see live token, cache, context, speed, and cost metrics—or stay in Claude Chat to monitor 5-hour and 7-day plan quotas.
3. To launch the strip manually without waiting for MCP startup, run `npm start`.

## Controls

| Action | Control |
| --- | --- |
| Choose and order counters | Right-click → **Customize strip**, toggle or reorder metrics, and click **Apply**. |
| Inspect quota and session breakdown | Click the strip to expand **Overview** with plan quotas, session totals, and latest turn stats. |
| Move or detach the strip | Drag the left handle, or toggle the pin icon. |
| Free titlebar space | Click the right arrow to fold into a compact tab; click again to restore. |
| Open cross-harness console | Right-click → **Open Unified Terminal** (opens [Token Rate Hub](../unified/README.md)). |

## Commands

| Command | Description |
| --- | --- |
| `npm run build` | Compile `Claude Usage Monitor.exe` and `window-observer.exe` into `desktop/native/bin/`. |
| `npm run install:plugin` | Atomically register `claude-usage-monitor` in `claude_desktop_config.json`. Supports `--status`, `--enable`, `--disable`, and `--uninstall` via `node desktop/install-plugin.js`. |
| `npm start` | Launch the native titlebar strip while Claude Desktop is open. |
| `npm test` | Run the full Node.js and native layout test suite. |

[Architecture & data sources](docs/ARCHITECTURE.md) · [MIT license](../LICENSE)
