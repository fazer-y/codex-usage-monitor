# Claude Usage Monitor

[English](README.md) · [架构说明](docs/ARCHITECTURE.md) · [Token Rate 统一终端](../unified/README.zh-CN.md) · [Codex 版](../README.zh-CN.md)

在 Windows 版 Claude Desktop 标题栏实时查看本地 Claude Code / Cowork 会话的 Token 用量、缓存命中率、估算生成速度和账号滚动额度。

## 核心特性

- **原生标题栏统计条**　随 Claude Desktop 窗口移动和缩放，采用 Windows 11 原生排版、深浅色自适应和 0-DIP 标题栏垂直居中对齐。
- **纯额度回退模式**　读取 `%APPDATA%\Claude\plan-usage-history.json` 中的 5 小时与 7 天滚动额度（以及 Opus、Sonnet、Cowork、OAuth 和额外额度），即使在纯云端 Claude Chat 或新装环境下也能正常显示额度。
- **本地会话解析**　增量读取 Claude Code 与 Cowork 的本地 JSONL 日志（仅在缺少 `.claude\projects` 时回退 `audit.jsonl`，避免重复统计），按窗口标题、运行状态或最新日志自动匹配当前会话。
- **17 项指标自定义**　右键统计条选择**自定义统计条**即可勾选并排序；窗口变窄时排在前面的指标优先保留。界面支持简体中文、繁体中文和英文。
- **原子化 MCP 注册**　安全写入 `%APPDATA%\Claude\claude_desktop_config.json`，提供只读工具 `get_claude_usage` 与 `get_plan_quota`，不干扰其他 MCP 服务，并随 Claude Desktop 启动自动拉起单实例统计条。

## 快速开始

需要 Windows x64 与 Node.js 24.5 及以上版本（零外部 npm 依赖）。在 `claude/` 目录运行：

```powershell
npm run build
npm run install:plugin
```

1. 完全退出并重新打开 Claude Desktop，以加载已注册的 `claude-usage-monitor` MCP 服务。
2. 进入本地 Code 或 Cowork 会话即可查看实时 Token、缓存命中率、上下文、估算速度和 API 等价费用；在云端对话中自动切换为 5 小时 / 7 天额度模式。
3. 如需手动启动统计条，直接运行 `npm start`。

## 常用操作

| 操作 | 方法 |
| --- | --- |
| 选择常用指标 | 右键点击统计条 → **自定义统计条**，勾选并调整顺序后点击**应用**。 |
| 查看额度与会话明细 | 点击统计条展开详情，查看各维度额度、会话汇总与最新一轮统计。 |
| 移动或脱离标题栏 | 拖动左侧手柄，或点击图钉切换吸附状态。 |
| 腾出标题栏空间 | 点击向右箭头折叠为小标签，再次点击恢复。 |
| 打开跨平台终端 | 右键统计条 → **打开统一统计终端**（启动 [Token Rate 统一终端](../unified/README.zh-CN.md)）。 |

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 编译 `Claude Usage Monitor.exe` 和 `window-observer.exe` 到 `desktop/native/bin/`。 |
| `npm run install:plugin` | 原子化注册 `claude-usage-monitor` MCP 配置；运行 `node desktop/install-plugin.js` 还支持 `--status`、`--enable`、`--disable`、`--uninstall`。 |
| `npm start` | 手动启动标题栏统计条。 |
| `npm test` | 运行全部核心解析、MCP 与原生布局测试。 |

[架构与数据源说明](docs/ARCHITECTURE.md) · [MIT 许可证](../LICENSE)
