#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  loadPricingConfig,
  resetPricingConfig,
  savePricingConfig,
} from './pricing.mjs';
import { buildAnalytics, getConversationDetail } from './scanner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArg(prefix, fallback) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  return fallback;
}

const DATA_DIR = parseArg(
  '--data-dir=',
  process.env.USAGE_ANALYTICS_DATA_DIR
    || path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'usage-analytics')
);

const APP_HTML_PATH = process.env.USAGE_ANALYTICS_APP_HTML
  || path.join(PLUGIN_ROOT, 'ui', 'dist', 'dashboard.html');

const APP_URI = 'ui://usage-analytics/dashboard.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

function formatTokensShort(n) {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatMoney(usd, pricing) {
  if (pricing.currency === 'CNY') {
    return `¥${(usd * pricing.exchangeRate).toFixed(2)}`;
  }
  return `$${usd.toFixed(2)}`;
}

function resolveRangeOptions(args = {}) {
  const dateStr = typeof args.date === 'string' ? args.date.trim() : '';
  if (dateStr) {
    return {
      range: 'custom',
      startDate: dateStr,
      endDate: dateStr,
    };
  }
  return {
    range: args.range || '30d',
    startDate: args.startDate || undefined,
    endDate: args.endDate || undefined,
  };
}

function formatRangeLabel(filters = {}) {
  if (filters.range === 'custom') {
    if (filters.startDate && filters.startDate === filters.endDate) {
      return filters.startDate;
    }
    return `${filters.startDate || '...'} ~ ${filters.endDate || '...'}`;
  }
  return filters.range || '30d';
}

function formatSummaryText(data) {
  const s = data.summary;
  const p = data.pricing;
  const hitPct = (s.cacheHitRate * 100).toFixed(1);
  const topModels = data.byModel
    .slice(0, 5)
    .map(
      (m) =>
        `- ${m.displayName}: ${formatTokensShort(m.totalTokens)} tokens | Cache ${(m.cacheHitRate * 100).toFixed(1)}% | Est. ${formatMoney(m.costUsd, p)} (saved ${formatMoney(m.cacheSavingsUsd, p)})`
    )
    .join('\n');

  const dailySection =
    data.filters.range === '7d' && Array.isArray(data.recentDays) && data.recentDays.length > 0
      ? `\nDaily Breakdown (Last 7 Days):\n${data.recentDays
          .map(
            (d) =>
              `- ${d.date}${d.isToday ? ' (Today)' : ''}: ${d.calls} calls | ${formatTokensShort(d.totalTokens)} tokens | Cache ${(d.cacheHitRate * 100).toFixed(1)}% | Est. ${formatMoney(d.costUsd, p)}`
          )
          .join('\n')}`
      : '';

  return [
    `Antigravity Usage Summary (${formatRangeLabel(data.filters)}):`,
    `- Conversations: ${s.conversations} (${s.calls} model calls)`,
    `- Total Tokens: ${formatTokensShort(s.totalTokens)} (Uncached Input: ${formatTokensShort(s.inputTokens)}, Cache Read: ${formatTokensShort(s.cacheReadTokens)}, Output: ${formatTokensShort(s.outputTokens)})`,
    `- Cache Hit Rate: ${hitPct}%`,
    `- Estimated API-Equivalent Cost: ${formatMoney(s.totalCostUsd, p)} (Uncached In: ${formatMoney(s.uncachedInputCostUsd, p)}, Cache Read: ${formatMoney(s.cacheReadCostUsd, p)}, Output: ${formatMoney(s.outputCostUsd, p)})`,
    `- Estimated Cache Savings: ${formatMoney(s.cacheSavingsUsd, p)}`,
    dailySection,
    topModels ? `\nTop Models:\n${topModels}` : '',
    `\nNote: Costs are estimated using configurable API-equivalent / PAYG token rates (${p.currency}, ${p.regionMultiplier === 1 ? 'Global' : `${p.regionMultiplier}x`}). Subscription plans (AI Pro/Ultra/Team) draw from plan quotas rather than direct per-token billing.`,
  ]
    .filter(Boolean)
    .join('\n');
}

function readDashboardHtml() {
  if (!fs.existsSync(APP_HTML_PATH)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:24px;"><h2>Usage Analytics UI not built</h2><p>Missing ${APP_HTML_PATH}. Run <code>npm run build:ui</code> inside the plugin directory.</p></body></html>`;
  }
  return fs.readFileSync(APP_HTML_PATH, 'utf8');
}

const server = new McpServer({
  name: 'usage-analytics',
  version: '1.0.0',
});

// 1. Register MCP App UI Resource
server.registerResource(
  'usage-analytics-dashboard',
  APP_URI,
  {
    title: 'Antigravity Usage Analytics Dashboard',
    description: 'Interactive dashboard for Antigravity token usage, cache hit rates, and estimated API cost.',
    mimeType: APP_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME_TYPE,
        text: readDashboardHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  })
);

// 2. Primary Dashboard Tool (Side Pane + Sidebar Global Entrypoints + Chat)
server.registerTool(
  'open_usage_dashboard',
  {
    title: 'Token Usage Dashboard',
    description:
      'Open the interactive Antigravity Token Usage, Cache Hit Rate, and Cost Analytics dashboard. Supports filtering by time range, model family, and workspace.',
    inputSchema: {
      range: z
        .enum(['today', '7d', '30d', '90d', 'all', 'custom'])
        .optional()
        .describe('Time range filter (default: 30d)'),
      date: z
        .string()
        .optional()
        .describe('Single day YYYY-MM-DD shorthand (sets range=custom for that day)'),
      startDate: z.string().optional().describe('YYYY-MM-DD start date when range=custom'),
      endDate: z.string().optional().describe('YYYY-MM-DD end date when range=custom'),
      tab: z
        .enum(['overview', 'models', 'conversations', 'pricing'])
        .optional()
        .describe('Initial dashboard tab (default: overview)'),
      model: z.string().optional().describe('Optional model family filter (e.g. gemini-4-neon)'),
      workspace: z.string().optional().describe('Optional workspace name filter'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Token Usage' },
          { type: 'global', title: 'Token Usage' },
        ],
      },
    },
  },
  async (args = {}) => {
    const pricing = loadPricingConfig(DATA_DIR);
    const rangeOpts = resolveRangeOptions(args);
    const data = buildAnalytics(pricing, {
      ...rangeOpts,
      model: args.model || 'all',
      workspace: args.workspace || 'all',
      includeSubagents: true,
    });

    const structured = {
      initialTab: args.tab || 'overview',
      ...data,
    };

    return {
      content: [{ type: 'text', text: formatSummaryText(data) }],
      structuredContent: structured,
    };
  }
);

// 3. Text/Structured Summary Tool for quick model queries without opening UI
server.registerTool(
  'get_usage_summary',
  {
    title: 'Get Token Usage Summary',
    description:
      'Query Antigravity local token usage, cache hit rate, cache savings, and estimated API cost as structured data and text summary.',
    inputSchema: {
      range: z
        .enum(['today', '7d', '30d', '90d', 'all', 'custom'])
        .optional()
        .describe('Time range (default: 30d)'),
      date: z
        .string()
        .optional()
        .describe('Single day YYYY-MM-DD shorthand (sets range=custom for that day)'),
      startDate: z.string().optional().describe('YYYY-MM-DD start date when range=custom'),
      endDate: z.string().optional().describe('YYYY-MM-DD end date when range=custom'),
      model: z.string().optional().describe('Optional model family filter'),
      workspace: z.string().optional().describe('Optional workspace name filter'),
      includeSubagents: z.boolean().optional().describe('Include subagent conversations (default: true)'),
      topConversations: z.number().int().min(1).max(50).optional().describe('Number of top conversations to include'),
    },
  },
  async (args = {}) => {
    const pricing = loadPricingConfig(DATA_DIR);
    const rangeOpts = resolveRangeOptions(args);
    const data = buildAnalytics(pricing, {
      ...rangeOpts,
      model: args.model || 'all',
      workspace: args.workspace || 'all',
      includeSubagents: args.includeSubagents ?? true,
    });

    const limit = args.topConversations ?? 10;
    const topByCost = [...data.conversations]
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, limit);

    return {
      content: [{ type: 'text', text: formatSummaryText(data) }],
      structuredContent: {
        scannedAt: data.scannedAt,
        filters: data.filters,
        pricing: data.pricing,
        summary: data.summary,
        recentDays: data.recentDays,
        byModel: data.byModel,
        byWorkspace: data.byWorkspace,
        topConversationsByCost: topByCost,
      },
    };
  }
);

// 4. App-only: Fetch / Refresh Analytics with live filters
server.registerTool(
  'app_get_analytics',
  {
    title: 'Fetch Dashboard Analytics',
    description: 'App-only tool to fetch live Antigravity token analytics with filters.',
    inputSchema: {
      range: z.enum(['today', '7d', '30d', '90d', 'all', 'custom']).optional(),
      startDate: z.string().nullable().optional(),
      endDate: z.string().nullable().optional(),
      model: z.string().optional(),
      workspace: z.string().optional(),
      includeSubagents: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const pricing = loadPricingConfig(DATA_DIR);
    const data = buildAnalytics(pricing, {
      range: args.range || '30d',
      startDate: args.startDate || undefined,
      endDate: args.endDate || undefined,
      model: args.model || 'all',
      workspace: args.workspace || 'all',
      includeSubagents: args.includeSubagents ?? true,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: data,
    };
  }
);

// 5. App-only: Conversation step-by-step drill-down
server.registerTool(
  'app_get_conversation_detail',
  {
    title: 'Get Conversation Step Breakdown',
    description: 'App-only tool to inspect step-by-step token usage and cache hit rate for a conversation.',
    inputSchema: {
      conversationId: z.string(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ conversationId }) => {
    const pricing = loadPricingConfig(DATA_DIR);
    const detail = getConversationDetail(conversationId, pricing);
    if (!detail) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Conversation ${conversationId} not found.` }],
      };
    }
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        pricing: {
          currency: pricing.currency,
          exchangeRate: pricing.exchangeRate,
          regionMultiplier: pricing.regionMultiplier,
        },
        detail,
      },
    };
  }
);

// 6. App-only: Save custom pricing / currency config
server.registerTool(
  'app_save_pricing',
  {
    title: 'Save Pricing Settings',
    description: 'App-only tool to persist custom per-model token rates and display currency.',
    inputSchema: {
      currency: z.enum(['USD', 'CNY']),
      exchangeRate: z.number().positive(),
      regionMultiplier: z.number().positive(),
      overrides: z
        .record(
          z.object({
            input: z.number().min(0),
            cacheRead: z.number().min(0),
            output: z.number().min(0),
            displayName: z.string().optional(),
          })
        )
        .optional(),
      refreshFilters: z
        .object({
          range: z.enum(['today', '7d', '30d', '90d', 'all', 'custom']).optional(),
          startDate: z.string().nullable().optional(),
          endDate: z.string().nullable().optional(),
          model: z.string().optional(),
          workspace: z.string().optional(),
          includeSubagents: z.boolean().optional(),
        })
        .optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args) => {
    const saved = savePricingConfig(DATA_DIR, args);
    const rf = args.refreshFilters || {};
    const data = buildAnalytics(saved, {
      range: rf.range || '30d',
      startDate: rf.startDate || undefined,
      endDate: rf.endDate || undefined,
      model: rf.model || 'all',
      workspace: rf.workspace || 'all',
      includeSubagents: rf.includeSubagents ?? true,
    });
    return {
      content: [{ type: 'text', text: 'saved' }],
      structuredContent: data,
    };
  }
);

// 7. App-only: Reset pricing to defaults
server.registerTool(
  'app_reset_pricing',
  {
    title: 'Reset Pricing Settings',
    description: 'App-only tool to restore default token pricing rates.',
    inputSchema: {
      refreshFilters: z
        .object({
          range: z.enum(['today', '7d', '30d', '90d', 'all', 'custom']).optional(),
          startDate: z.string().nullable().optional(),
          endDate: z.string().nullable().optional(),
          model: z.string().optional(),
          workspace: z.string().optional(),
          includeSubagents: z.boolean().optional(),
        })
        .optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const reset = resetPricingConfig(DATA_DIR);
    const rf = args.refreshFilters || {};
    const data = buildAnalytics(reset, {
      range: rf.range || '30d',
      startDate: rf.startDate || undefined,
      endDate: rf.endDate || undefined,
      model: rf.model || 'all',
      workspace: rf.workspace || 'all',
      includeSubagents: rf.includeSubagents ?? true,
    });
    return {
      content: [{ type: 'text', text: 'reset' }],
      structuredContent: data,
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('usage-analytics MCP server error:', err);
  process.exit(1);
});
