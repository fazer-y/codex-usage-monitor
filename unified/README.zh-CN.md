# Token Rate — 跨平台统一统计终端

[English](README.md) · [Codex 版](../README.zh-CN.md) · [Antigravity 版](../antigravity/README.zh-CN.md) · [Claude 版](../claude/README.zh-CN.md)

本地 Web 控制台（`http://127.0.0.1:17930`）与无黑框 Windows 托盘启动器，将 **Codex（GPT）**、**Claude Desktop（Claude）** 与 **Antigravity（Gemini）** 的实时状态、历史用量与插件管理汇总到同一终端。

## 核心特性

- **概览与 Token Rate 平滑曲线**　同屏对比 GPT、Claude、Gemini 的**日均速率（tok/s）**、**有效生成速率**、**每日 Token** 与**估算费用（USD）**；支持 `3日加权` / `7日加权` / `原始值`、`平方根` / `线性` 坐标、`7天` / `30天` / `90天` / `年度` / `全部` / `自定义` 区间、活跃日/完整日历切换、实时额度卡片以及 **PNG / SVG** 导出。
- **跨平台深度分析**　按平台、模型、项目、日期或关键词组合筛选，支持**合并子代理**、交互式活跃日历、平台占比与 Top 模型图表、可排序的**会话 / 模型 / 项目 / 日期**明细表，以及 **CSV** 导出。
- **三端监控与插件控制中心**　集中查看 Codex、Claude Desktop、Antigravity 的宿主进程、数据目录与实时会话状态；支持单个或一键批量启动/停止/重启标题栏统计条、插件安装/启用/禁用/卸载，以及一键套用统计条预设（`精简`、`均衡`、`完整`、`默认`）或逐端自定义指标。
- **无控制台 Windows 托盘启动器**　`Token Rate.exe` 以单实例常驻系统托盘（内嵌多分辨率 `assets/icon.ico`），双击桌面或开始菜单快捷方式直接打开浏览器控制台，托盘菜单支持**打开 Token Rate**、**启动全部悬浮条**、**停止全部悬浮条**与**退出**。
- **纯本地与多语言**　仅监听 `127.0.0.1` 并严格校验 `Host` 与同源请求，通过 SSE 实时同步，支持深浅色主题以及简体中文、繁体中文和英文。

## 快速开始

需要 Windows x64 与 Node.js 24.5 及以上版本（零外部 npm 依赖）。在 `unified/` 目录运行：

```powershell
# 编译原生启动器并创建桌面与开始菜单快捷方式
npm run install:shortcut
```

完成后，双击桌面或开始菜单中的 **Token Rate** 图标即可无黑框启动并自动打开 `http://127.0.0.1:17930`。

如需从命令行直接启动本地 Web 服务：

```powershell
npm start
# 可选参数：
node server/launch.js --no-open --port 17930
```

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 检查/生成 `assets/icon.ico` 并编译 `desktop/native/bin/Token Rate.exe`。 |
| `npm run install:shortcut` | 编译启动器并安装桌面与开始菜单快捷方式。 |
| `npm run uninstall:shortcut` | 移除桌面与开始菜单快捷方式。 |
| `npm start` | 在 `127.0.0.1:17930` 启动本地服务（若已运行则直接复用，端口占用时自动切换可用端口）并打开浏览器。 |
| `npm test` | 运行三端适配器、聚合器、速率引擎、插件管理、HTTP/SSE、启动器与前端冒烟测试。 |

[MIT 许可证](../LICENSE)
