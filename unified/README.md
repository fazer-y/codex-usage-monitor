# Token Rate — Unified Usage Hub

[简体中文](README.zh-CN.md) · [Codex edition](../README.md) · [Antigravity edition](../antigravity/README.md) · [Claude edition](../claude/README.md)

Local Web Console (`http://127.0.0.1:17930`) and zero-console Windows tray launcher aggregating **Codex (GPT)**, **Claude Desktop (Claude)**, and **Antigravity (Gemini)** usage into one offline terminal.

## Features

- **Overview & Token Rate spline chart.** Compare GPT, Claude, and Gemini side by side across **Daily Avg (tok/s)**, **Active Gen Speed**, **Daily Tokens**, and **Est. Cost (USD)** with `3-day avg` / `7-day avg` / `Raw` smoothing, `Sqrt` / `Linear` scale, `7D` / `30D` / `90D` / `Wrapped` / `All` / `Custom` ranges, active vs. calendar axis, live quota badges, and **PNG / SVG** export.
- **Cross-harness Analytics.** Filter all three harnesses by platform, model, project, date, or keyword, toggle **Merge subagents**, explore the interactive daily activity calendar, compare harness shares and top models, browse sortable **Sessions / Models / Projects / Dates** tables, and export **CSV**.
- **3-Harness Control Center.** Inspect host app status, data directories, and live session snapshots for Codex, Claude Desktop, and Antigravity; start, stop, or restart titlebar strips individually or in batch; install, enable, disable, or uninstall plugins; and apply strip metric presets (`Compact`, `Balanced`, `Full`, `Default`) or customize counters per harness.
- **Zero-console Windows launcher.** `Token Rate.exe` runs quietly in the system tray (single-instance, custom multi-size `assets/icon.ico`), opens the console in your default browser on click, and offers tray actions (**Open Token Rate**, **Start All Strips**, **Stop All Strips**, **Quit**).
- **Local-only & multilingual.** Binds exclusively to `127.0.0.1` with strict `Host` and same-origin checks, streams updates over Server-Sent Events (SSE), and supports dark/light themes plus English, Simplified Chinese, and Traditional Chinese.

## Quick start

Requires Windows x64 and Node.js 24.5 or later (zero external npm dependencies). Run from the `unified/` folder:

```powershell
# Build the native Windows launcher and install Desktop + Start Menu shortcuts
npm run install:shortcut
```

Double-click **Token Rate** on your Desktop or Start Menu to start the tray launcher and open `http://127.0.0.1:17930` without a terminal window.

To run the local web server directly from a terminal:

```powershell
npm start
# Optional flags:
node server/launch.js --no-open --port 17930
```

## Commands

| Command | Description |
| --- | --- |
| `npm run build` | Generate `assets/icon.ico` if missing and compile `desktop/native/bin/Token Rate.exe`. |
| `npm run install:shortcut` | Build `Token Rate.exe` and create Desktop and Start Menu shortcuts. |
| `npm run uninstall:shortcut` | Remove the Desktop and Start Menu shortcuts. |
| `npm start` | Start the local server on `127.0.0.1:17930` (auto-reuses an existing instance or falls back to an available port) and open the browser. |
| `npm test` | Run adapter, aggregator, token-rate, harness-manager, HTTP/SSE, launcher, and UI smoke tests. |

[MIT license](../LICENSE)
