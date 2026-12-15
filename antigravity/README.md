# Antigravity Usage Monitor

[简体中文](README.zh-CN.md) · [Download for Windows x64](https://github.com/fazer-y/codex-usage-monitor/releases/download/antigravity-v0.2.1/antigravity-usage-monitor-setup-windows-x64.exe) · [Release notes](https://github.com/fazer-y/codex-usage-monitor/releases/tag/antigravity-v0.2.1)

Track token usage, cache hits, and generation speed in the Antigravity Desktop title bar. Open the sidebar to compare models and explore past conversations. The plugin reads local usage records and starts with Antigravity.

![Title bar with model, reasoning effort, speed, cache, context, and step counts](docs/assets/strip-en.png)

## Quick start

1. Open Antigravity Desktop once, then run the [Windows installer](https://github.com/fazer-y/codex-usage-monitor/releases/download/antigravity-v0.2.1/antigravity-usage-monitor-setup-windows-x64.exe). Setup uses Antigravity’s bundled Node.js runtime.
2. Open a conversation. If the bar hasn't appeared, reopen Antigravity.
3. Right-click the bar and select **Customize usage bar** to choose and reorder 16 metrics. The first items stay visible as the window narrows.

Drag the handle to dock the bar to another edge. Use the right arrow to collapse it. Run the latest installer to update.

**Install with an agent**

> Install the latest Antigravity Usage Monitor for Windows x64 from fazer-y/codex-usage-monitor on GitHub. Use the latest antigravity-v release, verify the installer against SHA256SUMS.txt, run it with /quiet, and check that the plugin is enabled.

## Explore usage

Open **Plugins → Usage Monitor** or choose **Usage Monitor** from the side panel’s **+** menu.

- **Current chat** shows the current round and conversation totals. Select **See this chat by date and model** to compare all the models used in the conversation.
- **History** lets you filter by conversation, project, model, and date range. Search in a filter and choose **Select matches** to add every match to your selection. **Clear all** resets that filter.
- **Group subagents** rolls their usage into the parent conversation. **Export CSV** saves the filtered usage by conversation, day, and model.

![History with usage trends, model shares, and a sortable conversation table](docs/assets/history-en.png)

## Reading the numbers

| Metric | Calculation |
| --- | --- |
| Cache hit rate | Cached input divided by all input in the round, chat, or selected range. |
| Context | Input tokens in the latest model request, including cached input. |
| Generation speed | Output tokens divided by streaming seconds. The bar shows the latest call. History uses the combined output and duration of timed calls. |
| First token | Time from the request to its first token. History shows the mean and sample count. |

History uses local dates and loads on demand. The interface supports English, Simplified Chinese, and Traditional Chinese.

[Build from source](docs/ARCHITECTURE.md) · [MIT license](LICENSE)
