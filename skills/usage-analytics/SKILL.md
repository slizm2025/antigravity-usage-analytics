---
name: usage-analytics
description: >-
  View and analyze local Antigravity token usage, prompt cache hit rates, cache
  cost savings, and estimated API-equivalent spend across models, workspaces,
  and conversations. Use whenever the user asks about their token consumption,
  cache hit rate, cost/spend, or wants to open the Token Usage dashboard.
---

# Antigravity Token Usage Analytics

Use the `usage-analytics` MCP server tools to answer questions about the user's
local Antigravity token usage, prompt cache hit rate, and estimated spend.

## Choosing the right tool

- **Visual dashboard / interactive exploration** (e.g., "打开 token 用量面板",
  "看看我最近的 token 消耗和缓存命中率", "show my usage dashboard"):
  Call `open_usage_dashboard` with optional `range` (`today`, `7d`, `30d`, `90d`,
  `all`, `custom`), `date` (`YYYY-MM-DD` single-day shorthand), `tab` (`overview`,
  `models`, `conversations`, `pricing`), `model`, or `workspace`. Inside the
  dashboard, the **近 7 天按日查看** strip and daily trend chart also let users
  drill into any single day's 24-hour breakdown. The user can open **Token Usage**
  directly from the left sidebar or the side pane **+** menu at any time.
- **Quick text answer / analysis in chat** (e.g., "我这个月花了多少等效 token 费用？",
  "哪个模型缓存命中率最高？", "昨天/最近 7 天每天各用了多少？"):
  Call `get_usage_summary` (pass `range: "7d"` to receive per-day stats in
  `recentDays` and the text breakdown, or `date: "YYYY-MM-DD"` to inspect a
  single day) and summarize the numbers clearly.

## Metric definitions (important for accurate reporting)

- **Uncached Input (`input_tokens`)**: Prompt tokens not served from prompt cache.
- **Cache Read (`cache_read_tokens`)**: Prompt tokens served from prompt cache.
- **Cache Hit Rate**: `cache_read_tokens / (input_tokens + cache_read_tokens)`.
- **Output (`output_tokens`)**: Total generated output tokens (includes reasoning/thinking tokens).
- **Estimated Spend**: Calculated from configurable per-model API / Pay-As-You-Go
  reference rates (editable in the **计费配置 / Pricing** tab and persisted to
  plugin data). Always clarify when relevant that subscription plans (Google AI
  Pro / Ultra, Workspace Team) consume plan quota rather than per-token billing,
  so dollar/CNY figures represent API-equivalent value or PAYG reference cost.
