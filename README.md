# Codex Usage Monitor

[Download for Windows x64](https://github.com/fazer-y/codex-usage-monitor/releases/latest/download/codex-usage-monitor-setup-windows-x64.exe) · [Release notes](https://github.com/fazer-y/codex-usage-monitor/releases/latest) · [简体中文](README.zh-CN.md)

Track generation speed, cache hits and context usage in the Codex title bar. Compare usage and performance across projects, conversations, dates and models in the sidebar.

![Live strip showing the model, reasoning effort, speed, cache hits and context usage](docs/assets/strip-en.png)

## Quick start

1. Install the Codex desktop app on Windows x64 and open it once.
2. Run the [installer](https://github.com/fazer-y/codex-usage-monitor/releases/latest/download/codex-usage-monitor-setup-windows-x64.exe). It installs the strip and connects the local Codex plugin.
3. Quit and reopen Codex. Open an existing conversation to see the strip, or select **… → Usage Monitor** in the sidebar.

Setup looks for Node.js 24.5 or later, including the runtime bundled with Codex. If prompted, install [Node.js LTS](https://nodejs.org/en/download) and run setup again.

<details>
<summary>Install with a coding agent</summary>

```text
Install Codex Usage Monitor on Windows from https://github.com/fazer-y/codex-usage-monitor/releases/latest. Verify the installer against SHA256SUMS.txt, run it and check the plugin registration. Leave my current Codex session open.
```

</details>

## Explore your usage

![Usage dashboard with token trends, model shares and a conversation breakdown using sample data](docs/assets/dashboard-en.png)

- **Compare projects.** Select projects, conversations and models together. Click a project in the table to see its conversations. **Group subagents** includes their usage in the parent chat and project.
- **Find a spike.** Click a bar in **Trends** or a day in the [calendar](docs/assets/calendar-en.png) to narrow the report. Hover over any rounded count for the exact value.
- **Compare models.** Open [Performance](docs/assets/performance-en.png) to compare generation speed, time to first token and time spent running tools. The table shows how many samples contributed.
- **Export a report.** **Export CSV** saves filtered usage and timing data by conversation, date and model, including each subagent’s contribution.

## Use the live strip

The strip starts with Codex and follows the active conversation. Wider windows show more counters. A lightning bolt next to the reasoning effort indicates Fast Mode. The strip follows the Codex theme and supports English, Simplified Chinese and Traditional Chinese.

| Action | Control |
| --- | --- |
| Choose which counters appear | Right-click → [Customize strip](docs/assets/editor-en.png). Select from 16 counters, move your priorities to the top and click **Apply**. |
| Check quota and context | Expand the strip. **Overview** shows remaining quota, local reset times, available context and the last compaction. |
| Review the current chat across models and days | Expand the strip and choose **Models** or **Dates**. Select a day for its model breakdown. |
| Move the strip | Drag the grip. Use the pin to attach or detach it. |
| Make room in the title bar | Click the right arrow to fold the strip. Click the left arrow or use the Start menu shortcut to restore it. |
| Refresh or quit | Right-click the strip. |

## How usage is counted

The monitor reads local Codex logs, including chats from before installation. Dates use your local time zone. Projects follow the conversation’s working directory. Subagents appear separately by default. Forks count new requests from the point where they branch.

- **Steps** count model requests in the current turn.
- **Speed** estimates output tokens per second, including reasoning tokens and excluding tool waits.
- **Cache hit rate** is the share of input tokens read from cache, calculated separately for the current turn and the whole conversation.
- **Quota** uses the latest five-hour and weekly limits recorded in the selected chat. Hover for the observation time. A dash means the log lacks a value or reset time.
- **Context** updates after a request. After compaction, the strip waits for the next usage record to show the remaining tokens.
- **API equivalent** estimates what the same requests would cost at [Standard API rates](docs/PRICING.md). Cached input is priced separately. A **≥** marks a partial estimate.

## Multi-harness suite

This repository ships a complete Windows monitoring suite across three desktop coding harnesses plus a unified local console:

| Package | Target | Highlights |
| --- | --- | --- |
| **Codex Usage Monitor** (root) | Codex Desktop (GPT) | Native WPF titlebar strip, sidebar dashboard, archived `.jsonl.zst` session recovery, and Windows x64 installer. |
| **[Antigravity Usage Monitor](antigravity/README.md)** (`antigravity/`) | Antigravity Desktop (Gemini) | Native titlebar strip, sidebar history & model comparison, and Windows x64 installer. |
| **[Claude Usage Monitor](claude/README.md)** (`claude/`) | Claude Desktop (Code / Cowork / Chat) | Native titlebar strip, local JSONL + `plan-usage-history.json` quota-only fallback, and atomic MCP registration. |
| **[Token Rate Unified Hub](unified/README.md)** (`unified/`) | GPT + Claude + Gemini | Local web console (`127.0.0.1:17930`) with smooth spline Token Rate charts, cross-harness analytics, plugin/strip control center, and zero-console tray launcher. |

## Troubleshooting

**Missing sidebar entry?** Check that **Codex Usage Monitor** is enabled in Codex plugins, then fully quit and reopen Codex. Run the installer again to repair the connection.

**Missing conversations?** The dashboard uses the local Codex data folder. If you use `CODEX_HOME`, run setup with the same variable set. Open a conversation with recorded usage and click **Refresh**.

To update, run the latest installer. To uninstall, open **Windows Settings → Apps → Installed apps** and select **Codex Usage Monitor**.

[Antigravity edition](antigravity/README.md) · [Claude edition](claude/README.md) · [Token Rate Hub](unified/README.md) · [Build from source](CONTRIBUTING.md) · [MIT license](LICENSE)

Based on [harveyxiacn/codex-usage-monitor](https://github.com/harveyxiacn/codex-usage-monitor).
