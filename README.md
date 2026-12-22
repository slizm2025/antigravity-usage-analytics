# Antigravity Token Usage Analytics Plugin

本地统计并可视化查看你的 Antigravity Token 使用情况、Prompt 缓存命中率、缓存节省金额、**订阅额度周期累计与模型占比**，以及按日/模型/工作区/会话维度的预估消费。

## 功能特性

- **实时本地解析**：直接读取 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 并关联 `conversation_summaries.db` 获取会话标题、工作区与子代理关系，带 `mtime+size` 增量缓存，毫秒级刷新。
- **核心指标**：
  - 未命中输入 (`input_tokens`)、缓存读取 (`cache_read_tokens`)、输出含思考 (`output_tokens`)
  - Prompt 缓存命中率 = `cache_read_tokens / (input_tokens + cache_read_tokens)`
  - 预估 API / PAYG 等效消费与 **Prompt 缓存节省金额**
- **交互式 MCP App 面板**（支持左侧边栏全屏入口、右侧辅助面板 `+` 菜单入口、对话内直接调起）：
  - **总览**：一体化 Telemetry Hero 顶栏（消费构成条 + 环形缓存命中率仪表盘）、1:1 真实比例趋势图（Token 构成 / 消费曲线 / 命中率曲线）、模型与工作区快捷筛选排行
  - **近 7 天按日查看与单日 24 小时下钻**：顶部提供近 7 天快捷日卡切换条（含无活动日补零、前一天/后一天翻页与返回汇总）；`7天` 模式下在总览展示「近 7 天每日明细」汇总表；点击日卡、明细行或趋势图任意日期柱即可下钻到当日 24 小时分布，MCP 工具（`open_usage_dashboard` / `get_usage_summary`）也支持 `date`（`YYYY-MM-DD`）单日查询
  - **订阅额度周期统计与重置（v1.1.0 新增）**：
    - 支持**手动一键重置额度**（归档并清零 / 仅清零，可选备注）与**起点时间校准**
    - 支持**定时周期自动重置**（`手动` / `每 5 小时` / `每 24 小时` / `每周 7 天` / `每月 30 天`）与可选参考额度进度条
    - 支持 **429 日志自动监测**：当模型触发 `HTTP 429 (RESOURCE_EXHAUSTED)` 限额时自动解析本地日志中的重置倒计时，并在重置时刻自动归档滚期或一键对齐
    - 展示本周期累计 Token 与**多维模型占比**（按等效消费 / 总 Token / 新输入+输出 / 调用次数，支持模型系列与具体档位切换），并保留**历史重置周期归档**
    - 新增对话工具 `get_quota_status` 与 `reset_quota_cycle`
  - **模型明细**：支持按模型系列与具体档位切换、点击表头排序与 Token 构成微条
  - **会话追踪与单步下钻**：支持搜索与排序，点击任意会话展开侧边抽屉查看每一步上下文增长、Checkpoint 压缩节点与缓存命中率演变
  - **计费配置**：支持切换 USD / CNY 货币、汇率、Global / Regional (+10%) 倍率，并可自定义任意模型的 Input / Cache Read / Output 单价（持久化保存在 `${PLUGIN_DATA}/pricing.json`）

## 安装

需要 Node.js >= 22.5（支持内置 `node:sqlite`）。

```bash
# macOS / Linux
mkdir -p ~/.gemini/config/plugins
git clone https://github.com/slizm2025/antigravity-usage-analytics.git ~/.gemini/config/plugins/usage-analytics

# 安装运行依赖（前端 dashboard.html 已预编译，无需重新打包）
cd ~/.gemini/config/plugins/usage-analytics
npm install --omit=dev
```

```powershell
# Windows (PowerShell)
mkdir -Force "$env:USERPROFILE\.gemini\config\plugins"
git clone https://github.com/slizm2025/antigravity-usage-analytics.git "$env:USERPROFILE\.gemini\config\plugins\usage-analytics"
cd "$env:USERPROFILE\.gemini\config\plugins\usage-analytics"
npm install --omit=dev
```

> 默认 `mcp_config.json` 使用 `"command": "node"`。若桌面端未能从 `PATH` 中找到 `node`，将 `mcp_config.json` 中的 `command` 改为你的 `node` 绝对路径即可（例如 `/opt/homebrew/bin/node`、`/usr/local/bin/node` 或 `C:\Program Files\nodejs\node.exe`）。

## 打开方式

1. 点击左侧边栏中的 **Token Usage**（全局全屏视图）
2. 点击右侧辅助面板的 **+** 菜单选择 **Token Usage**
3. 在对话中直接说：「打开订阅额度面板」、「重置当前订阅额度」或「查看最近 7 天的缓存命中率和消耗」

## 重新构建前端（修改 UI 后）

```bash
cd ~/.gemini/config/plugins/usage-analytics
npm install
npm run build:ui
```
