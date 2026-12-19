# Antigravity Usage Monitor

[English](README.md) · [下载 Windows x64 安装包](https://github.com/fazer-y/codex-usage-monitor/releases/download/antigravity-v0.2.2/antigravity-usage-monitor-setup-windows-x64.exe) · [更新说明](https://github.com/fazer-y/codex-usage-monitor/releases/tag/antigravity-v0.2.2)

在 Antigravity 桌面端的标题栏实时查看 Token 用量、缓存命中率和生成速度。在侧栏比较不同模型，回看历史会话。插件随 Antigravity 启动，统计数据来自本机用量记录。

![标题栏显示模型、思考强度、生成速度、缓存、上下文和步数](docs/assets/strip-zh.png)

## 快速开始

1. 打开一次 Antigravity 桌面端，运行 [Windows 安装包](https://github.com/fazer-y/codex-usage-monitor/releases/download/antigravity-v0.2.2/antigravity-usage-monitor-setup-windows-x64.exe)。安装程序会使用 Antigravity 自带的 Node.js。
2. 打开一个会话。如果统计条还没出现，重新打开 Antigravity。
3. 右键点击统计条，选择**自定义统计条**。可从 16 项指标中勾选并排序。窗口变窄时，排在前面的指标优先显示。

拖动左侧手柄可以更换吸附位置，点击右箭头可以收起。更新时直接运行新版安装包。

**让智能体安装**

> 请从 GitHub 的 fazer-y/codex-usage-monitor 仓库安装 Windows x64 版 Antigravity Usage Monitor。选择标签以 antigravity-v 开头的最新版本，按 SHA256SUMS.txt 校验安装包，使用 /quiet 参数安装，再确认插件已启用。

## 查看用量

打开 **Plugins → Usage Monitor**，或在侧面板的 **+** 菜单中选择 **Usage Monitor**。

- **当前会话**展示本轮和整个会话的用量。点击**查看本会话的日期与模型明细**，可以比较同一会话中用过的各个模型。
- **历史统计**支持按会话、项目、模型和日期范围筛选。在筛选框内搜索后，点击**全选匹配项**可批量勾选搜索结果。点击**清空**可重置这项筛选。
- **合并子代理**把子代理的用量计入主会话。点击**导出 CSV**，可按会话、日期和模型保存筛选后的用量明细。

![历史统计展示用量趋势、模型占比和可排序的会话列表](docs/assets/history-zh.png)

## 指标说明

| 指标 | 计算方式 |
| --- | --- |
| 缓存命中率 | 本轮、整个会话或所选范围内，缓存读取量占全部输入的比例。 |
| 上下文 | 最近一次模型请求的输入 Token 数，包含缓存读取。 |
| 生成速度 | 输出 Token 数除以流式生成秒数。统计条显示最近一次调用，历史统计使用有计时记录的总输出量和总生成时间计算。 |
| 首字耗时 | 从发出请求到收到首个 Token 的时间。历史统计展示均值和样本数。 |

历史统计按本地日期汇总，打开时按需加载。界面支持简体中文、繁体中文和英文。

[从源码构建](docs/ARCHITECTURE.md) · [MIT 许可证](LICENSE)
