# Codex Usage Monitor

[简体中文](README.zh-CN.md)

Live titlebar statistics and a usage dashboard for the Codex desktop app on Windows.

For Google Antigravity Desktop, see [Antigravity Usage Monitor](antigravity/README.md).

## Usage dashboard

Open **Usage Monitor** in the sidebar’s **…** menu. Select one or more conversations, models and a date range. Click a bar to inspect that period or a model to filter the charts and table.

Switch between conversations, dates and models to compare tokens, requests, cache hits and estimated API costs. Hover over rounded counts for exact values. **Export CSV** saves the filtered data by conversation, date and model.

The dashboard reads local session logs when opened. It counts new requests in forks, includes subagents as separate conversations and uses the local time zone. Choose **Main chats** to view primary conversations only.

## Live strip

- Follows the current conversation, including existing chats.
- Docks inside the titlebar and follows window movement, resizing, and minimization.
- Shows the full model name, reasoning effort, throughput, cache hits, context, tokens, steps, and turns.
- Shows a lightning icon after the reasoning effort when Fast Mode is active.
- Adds tool counts, timing, and API-equivalent cost as the window grows.
- Reads appended log data for live updates and saves parsed chat caches across restarts. Caches expire after one week without access.
- Uses a native Windows window and an existing Node.js runtime for a compact installation.
- Uses Codex's local appearance settings, checked at startup and when entering a chat.
- Uses translucent backgrounds with crisp text and icons.
- Follows Codex's UI language: English, Simplified Chinese, and Traditional Chinese.
- Expand the strip and select **Models** or **Dates** to review the current conversation. Select a day to see usage by model. Dates use your local time.
- Details collapse three seconds after focus leaves.
- Folds into a small right-side tab to free the titlebar; one click restores the strip.
- Starts through a local Codex plugin and exits when Codex closes.
- Checks official API prices once at startup and caches input, cache-read, cache-write, and output rates.

## Quick start

Paste this prompt into Codex or another coding agent:

```text
Download and run the latest Windows installer from https://github.com/fazer-y/codex-usage-monitor. Check for Codex and Node.js 24.5 or later first. It installs the app, shortcuts, and Codex plugin together. Preserve existing settings.
```

Or download and run the [Windows installer](https://github.com/fazer-y/codex-usage-monitor/releases/latest/download/codex-usage-monitor-setup-windows-x64.exe). It installs the app, creates desktop and Start menu shortcuts, connects the Codex plugin, and opens the strip.

Install Codex and [Node.js 24.5 or later](https://nodejs.org/) before running setup. An existing compatible Codex Node.js runtime is also detected automatically. Restart Codex once and open a conversation. The strip then starts with conversations and exits when Codex closes.

The plugin reuses the installed application through its bundled local MCP server. Uninstall through Windows Settings to remove the app and plugin connection. Existing appearance and window settings are preserved during upgrades.

## Controls

- **Pin:** attach to the titlebar or detach.
- **Down/up chevron:** expand or collapse details. Returning focus to the strip keeps details open.
- **Right/left chevron:** fold the strip to the right or restore it. The desktop shortcut also restores the strip.
- **Right-click:** refresh, attach to the titlebar, or quit. The strip stays out of the taskbar and system tray.
- **Drag:** move the strip. Window edges provide magnetic docking.

Throughput has the highest display priority. Narrow windows show fewer metrics; API cost appears last. Steps count model requests in the current turn. Throughput uses output tokens over estimated model-request time, including reasoning tokens and request overhead, with tool waits removed. API-equivalent cost uses Standard prices with separate cache-read pricing.

Session data is read locally from `%USERPROFILE%\.codex`. Set `CODEX_HOME` to use another data folder.

[Build from source](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Pricing](docs/PRICING.md)

Based on [harveyxiacn/codex-usage-monitor](https://github.com/harveyxiacn/codex-usage-monitor). Licensed under [MIT](LICENSE).
