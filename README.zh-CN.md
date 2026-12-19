# Codex Usage Monitor

[下载 Windows x64 安装包](https://github.com/fazer-y/codex-usage-monitor/releases/latest/download/codex-usage-monitor-setup-windows-x64.exe) · [更新说明](https://github.com/fazer-y/codex-usage-monitor/releases/latest) · [English](README.md)

在 Codex 标题栏实时查看生成速度、缓存命中率和上下文占用。打开侧栏的用量统计页，按项目、会话、日期和模型对比用量与性能。

![标题栏统计条显示模型、思考强度、生成速度、缓存命中率和上下文占用](docs/assets/strip-zh.png)

## 快速开始

1. 在 Windows x64 上安装 Codex 桌面版，打开一次。
2. 运行[安装包](https://github.com/fazer-y/codex-usage-monitor/releases/latest/download/codex-usage-monitor-setup-windows-x64.exe)。安装程序会装好统计条并自动注册本地插件。
3. 完全退出并重新打开 Codex。进入已有会话即可看到统计条，点击侧栏的 **… → Usage Monitor** 可打开用量统计页。

安装程序会自动查找 Node.js 24.5 及以上版本，包括 Codex 自带的运行环境。如果提示缺少运行环境，请安装 [Node.js LTS](https://nodejs.org/zh-cn/download) 后重新运行安装包。

<details>
<summary>交给编程助手安装</summary>

```text
请从 https://github.com/fazer-y/codex-usage-monitor/releases/latest 下载 Windows 版 Codex Usage Monitor，对照 SHA256SUMS.txt 校验安装包，运行安装程序并检查插件是否注册成功。保持当前 Codex 会话打开。
```

</details>

## 查看历史用量

![用量统计页用示例数据展示 Token 趋势、各模型占比和会话明细](docs/assets/dashboard-zh.png)

- **对比项目**　可以同时筛选项目、会话和模型。点击表格中的项目查看其下的会话。勾选「合并子代理」，将子代理用量计入主会话和所属项目。
- **定位用量高峰**　点击趋势图中的柱子或[日历](docs/assets/calendar-zh.png)中的日期，缩小统计范围。鼠标悬停在缩写的数字上可查看精确值。
- **对比模型**　打开[性能](docs/assets/performance-zh.png)，对比各模型的生成速度、首字耗时和工具耗时。明细表会列出各项统计的样本数。
- **导出报表**　点击「导出 CSV」，按会话、日期和模型保存筛选后的用量与计时明细，包含每个子代理的用量。

## 使用统计条

统计条随 Codex 启动，切换会话时同步更新。窗口越宽，显示的指标越多。思考强度旁的闪电图标表示已启用快速模式。配色和语言跟随 Codex，支持简体中文、繁体中文和英文。

| 操作 | 方法 |
| --- | --- |
| 选择常用指标 | 右键点击统计条，选择[自定义统计条](docs/assets/editor-zh.png)。从 16 项指标中勾选需要的项目，将常用项移到上方，点击「应用」。 |
| 查看额度与上下文 | 展开统计条，在「概览」中查看剩余额度、本地重置时间、上下文余量和上次压缩时间。 |
| 查看当前会话的历史用量 | 展开统计条，选择「按模型」或「按日期」。点击日期可查看当天各模型的用量。 |
| 移动统计条 | 拖动左侧手柄。点击图钉可以吸附到标题栏或解除吸附。 |
| 腾出标题栏空间 | 点击向右箭头收起。点击向左箭头或使用开始菜单快捷方式恢复。 |
| 刷新或退出 | 右键点击统计条。 |

## 统计口径

统计数据来自本机 Codex 日志，安装前的会话也能查看。日期按本机时区划分，项目按会话的工作目录区分。子代理默认单独计为会话，分支只统计分叉后新增的请求。

- **步数** 表示当前这轮对话中的模型请求次数。
- **生成速度** 按每秒输出的 Token 数估算，包含推理 Token，扣除等待工具执行的时间。
- **缓存命中率** 是从缓存读取的 Token 占全部输入 Token 的比例，分别统计本轮和整个会话。
- **额度** 取自当前会话最近记录的 5 小时和每周限额。悬停可查看记录时间。缺少数值或重置时间时显示「—」。
- **上下文** 随请求更新。压缩后，统计条会在收到下一条用量记录时显示剩余 Token。
- **API 等价费用** 按 [API 标准价格](docs/PRICING.md)估算同等用量的费用，缓存读取单独计价。**≥** 表示只计入已知部分。

## 多端监控套件

本仓库包含覆盖三大桌面编程客户端与统一本地控制台的完整 Windows 监控套件：

| 模块 | 适配客户端 | 核心能力 |
| --- | --- | --- |
| **Codex Usage Monitor**（根目录） | Codex Desktop（GPT） | 原生 WPF 标题栏统计条、侧栏统计页、归档 `.jsonl.zst` 会话恢复与 Windows x64 安装包。 |
| **[Antigravity Usage Monitor](antigravity/README.zh-CN.md)**（`antigravity/`） | Antigravity Desktop（Gemini） | 原生标题栏统计条、侧栏历史与模型对比以及 Windows x64 安装包。 |
| **[Claude Usage Monitor](claude/README.zh-CN.md)**（`claude/`） | Claude Desktop（Code / Cowork / Chat） | 原生标题栏统计条、本地 JSONL + `plan-usage-history.json` 纯额度回退模式与原子化 MCP 注册。 |
| **[Token Rate 统一终端](unified/README.zh-CN.md)**（`unified/`） | GPT + Claude + Gemini | 本地 Web 控制台（`127.0.0.1:17930`），提供平滑 Token Rate 曲线、跨平台分析、三端插件/统计条控制中心与无黑框托盘启动器。 |

## 常见问题

**侧栏找不到入口？** 在 Codex 插件列表里确认已启用 **Codex Usage Monitor**，然后完全退出并重新打开 Codex。重新运行安装包可以修复插件连接。

**找不到某个会话？** 统计页读取本机 Codex 数据目录。如果自定义了 `CODEX_HOME`，请在设置了同一变量的环境里运行安装包。打开有用量记录的会话，再点击「刷新」。

升级时直接运行最新版安装包。卸载时，在 **Windows 设置 → 应用 → 已安装的应用** 中选择 **Codex Usage Monitor**。

[Antigravity 版](antigravity/README.zh-CN.md) · [Claude 版](claude/README.zh-CN.md) · [Token Rate 统一终端](unified/README.zh-CN.md) · [从源码构建](CONTRIBUTING.md) · [MIT 许可证](LICENSE)

基于 [harveyxiacn/codex-usage-monitor](https://github.com/harveyxiacn/codex-usage-monitor) 开发。
