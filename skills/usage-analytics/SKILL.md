---
name: usage-analytics
description: >-
  View and analyze local Antigravity token usage, prompt cache hit rates, cache
  cost savings, 7-day daily drilldown, subscription quota cycle tracking (with
  manual/scheduled/429 log-detected resets and per-model consumption shares),
  and estimated API-equivalent spend. Use whenever the user asks about token
  consumption, cache hit rate, daily usage, subscription quota tracking/reset,
  cost/spend, or wants to open the Token Usage dashboard.
---

# Antigravity Token Usage Analytics

Use the `usage-analytics` MCP server tools to inspect local Antigravity token
usage, cache hit rates, daily drilldown, estimated spend, and subscription quota
cycle tracking.

## Choosing the right tool

- **Visual dashboard / interactive exploration** (e.g., "打开 token 用量面板",
  "打开订阅额度统计", "看看近 7 天每天的 token 消耗", "show my usage dashboard"):
  Call `open_usage_dashboard` with optional `range` (`today`, `7d`, `30d`, `90d`,
  `all`, `custom`), `date` (`YYYY-MM-DD` single-day shorthand), `startDate`,
  `endDate`, `tab` (`overview`, `quota`, `models`, `conversations`, `pricing`),
  `model`, or `workspace`.
- **Subscription quota queries** (e.g., "这一轮订阅额度用了多少？各个模型占多少？"):
  Call `get_quota_status` (or `open_usage_dashboard` with `tab: "quota"`).
- **Resetting subscription quota** (e.g., "帮我重置一下订阅额度"):
  Call `reset_quota_cycle` (archives the finished cycle to history by default
  and resets accumulation to zero from now or a specified `newStartAt`).
- **Quick text usage summary**:
  Call `get_usage_summary` (also supports `date: "YYYY-MM-DD"` and `range: "7d"`
  with daily breakdown).

## Metric & quota notes

- **Cache Hit Rate**: `cache_read_tokens / (input_tokens + cache_read_tokens)`.
- **Output (`output_tokens`)**: Includes reasoning/thinking tokens.
- **Subscription Quota Auto-Detection**: Antigravity does not persist live
  server-side remaining quota percentages to local disk. However, when a model
  hits an HTTP 429 (`RESOURCE_EXHAUSTED`) quota cap, `transcript.jsonl` records
  the reset countdown (e.g. `Your quota will reset after 4h57m10s` / `Resets in
  4h44m44s`). The plugin parses those log events automatically and also supports
  manual one-click resets, custom start-time calibration, and scheduled cycle
  rollovers (`5h`, `24h`, `7d`, `30d`).
