# Codex Usage Monitor

[Download for Windows x64](https://github.com/fazer-y/codex-usage-monitor/releases/latest/download/codex-usage-monitor-setup-windows-x64.exe) · [Release notes](https://github.com/fazer-y/codex-usage-monitor/releases/latest) · [简体中文](README.zh-CN.md)

See token speed, cache hits and context usage in the Codex title bar. Open the sidebar dashboard to compare conversations, dates and models.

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

- **Compare conversations.** Choose one or more chats and a date range. Switch between **Conversations**, **Dates** and **Models** to regroup the same selection.
- **Find a spike.** Click a bar to narrow the date range, then select a model to see which conversations used it. Hover over a rounded count for the exact value.
- **Export a report.** **Export CSV** saves the filtered rows by conversation, date and model.

## Use the live strip

The strip starts with Codex and follows the active conversation. Wider windows show more counters. A lightning bolt next to the reasoning effort indicates Fast Mode. The strip follows the Codex theme and supports English, Simplified Chinese and Traditional Chinese.

| Action | Control |
| --- | --- |
| Review the current chat across models and days | Expand the strip and choose **Models** or **Dates**. Select a day for its model breakdown. |
| Move the strip | Drag the grip. Use the pin to attach or detach it. |
| Make room in the title bar | Click the right arrow to fold the strip. Click the left arrow or use the Start menu shortcut to restore it. |
| Refresh or quit | Right-click the strip. |

## How usage is counted

The monitor reads local Codex logs, including chats from before installation. Dates use your local time zone. Subagents appear as separate conversations. Forks count new requests from the point where they branch.

- **Steps** count model requests in the current turn.
- **Speed** estimates output tokens per second, including reasoning tokens and excluding tool waits.
- **Cache hit rate** is the share of input tokens read from cache.
- **API equivalent** estimates what the same requests would cost at [Standard API rates](docs/PRICING.md). Cached input is priced separately. A **≥** marks a partial estimate.

## Troubleshooting

**Missing sidebar entry?** Check that **Codex Usage Monitor** is enabled in Codex plugins, then fully quit and reopen Codex. Run the installer again to repair the connection.

**Missing conversations?** The dashboard uses the local Codex data folder. If you use `CODEX_HOME`, run setup with the same variable set. Open a conversation with recorded usage and click **Refresh**.

To update, run the latest installer. To uninstall, open **Windows Settings → Apps → Installed apps** and select **Codex Usage Monitor**.

[Antigravity edition](antigravity/README.md) · [Build from source](CONTRIBUTING.md) · [MIT license](LICENSE)

Based on [harveyxiacn/codex-usage-monitor](https://github.com/harveyxiacn/codex-usage-monitor).
