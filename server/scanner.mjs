import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  computeStepCost,
  formatModelDisplayName,
  getEffectiveRateTable,
  normalizeModelFamily,
} from './pricing.mjs';

const DEFAULT_ANTIGRAVITY_DIR = process.env.ANTIGRAVITY_DATA_DIR
  || path.join(os.homedir(), '.gemini', 'antigravity');

// In-memory mtime+size cache for parsed transcript.jsonl files
const transcriptCache = new Map();

function toLocalDateKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toLocalHourKey(ms) {
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, '0');
  return `${toLocalDateKey(ms)} ${h}:00`;
}

function parseWorkspaceLabel(workspaceUrisRaw) {
  if (!workspaceUrisRaw) return 'No Workspace';
  try {
    const parsed = JSON.parse(workspaceUrisRaw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = String(parsed[0]).replace(/^file:\/\//, '');
      const decoded = decodeURIComponent(first).replace(/\/+$/, '');
      const base = path.basename(decoded);
      return base || decoded || 'No Workspace';
    }
  } catch {
    const trimmed = String(workspaceUrisRaw).trim();
    if (trimmed) return path.basename(trimmed.replace(/^file:\/\//, '')) || trimmed;
  }
  return 'No Workspace';
}

function readConversationSummaries(antigravityDir) {
  const dbPath = path.join(antigravityDir, 'conversation_summaries.db');
  const map = new Map();
  if (!fs.existsSync(dbPath)) return map;

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT conversation_id, title, workspace_uris, last_modified_time, parent_conversation_id, step_count
         FROM conversation_summaries`
      )
      .all();
    for (const row of rows) {
      map.set(row.conversation_id, {
        title: row.title || '',
        workspace: parseWorkspaceLabel(row.workspace_uris),
        workspaceRaw: row.workspace_uris || '',
        lastModifiedTime: row.last_modified_time || '',
        parentId: row.parent_conversation_id || '',
        stepCount: Number(row.step_count) || 0,
      });
    }
  } catch {
    // Gracefully degrade if sqlite DB is temporarily locked or unavailable
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return map;
}

function extractFallbackTitle(content) {
  if (!content || typeof content !== 'string') return '';
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const raw = (match ? match[1] : content).replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  return raw.length > 72 ? `${raw.slice(0, 72)}…` : raw;
}

function parseDurationToMs(str) {
  if (!str) return 0;
  let totalMs = 0;
  const regex = /(\d+)\s*(d|h|m|s)/gi;
  let m;
  while ((m = regex.exec(str)) !== null) {
    const val = Number(m[1]) || 0;
    const unit = m[2].toLowerCase();
    if (unit === 'd') totalMs += val * 86400_000;
    else if (unit === 'h') totalMs += val * 3600_000;
    else if (unit === 'm') totalMs += val * 60_000;
    else if (unit === 's') totalMs += val * 1000;
  }
  return totalMs;
}

function parseQuotaEvent(obj, conversationId, fallbackTs) {
  const errStr = typeof obj.error === 'string' ? obj.error : '';
  if (!errStr) return null;
  const low = errStr.toLowerCase();
  const isQuotaError =
    low.includes('quota')
    || low.includes('resource_exhausted')
    || low.includes('resourceexhausted')
    || low.includes('exhausted your capacity');
  if (!isQuotaError) return null;

  const createdMs = obj.created_at ? Date.parse(obj.created_at) : fallbackTs;
  const eventTs = Number.isFinite(createdMs) ? createdMs : fallbackTs;

  const durMatch = errStr.match(/(?:reset after|resets in)\s+((?:\d+\s*d)?(?:\d+\s*h)?(?:\d+\s*m)?(?:\d+\s*s)?)/i);
  const durationMs = durMatch ? parseDurationToMs(durMatch[1]) : 0;
  const resetAtTs = durationMs > 0 ? eventTs + durationMs : null;
  const scope = low.includes('image generation') ? 'image' : 'model';

  return {
    conversationId,
    eventTs,
    eventAt: new Date(eventTs).toISOString(),
    durationMs,
    durationText: durMatch ? durMatch[1].trim() : '',
    resetAtTs,
    resetAt: resetAtTs ? new Date(resetAtTs).toISOString() : null,
    scope,
    type: obj.type || 'ERROR',
    message: errStr.length > 180 ? `${errStr.slice(0, 180)}…` : errStr,
  };
}

function parseTranscriptFile(conversationId, filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }

  const cached = transcriptCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.data;
  }

  const steps = [];
  const quotaEvents = [];
  let fallbackTitle = '';
  let lastSeenModel = '';

  let rawText = '';
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = rawText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (!fallbackTitle && obj.type === 'USER_INPUT' && obj.content) {
      fallbackTitle = extractFallbackTitle(obj.content);
    }

    if (obj.error) {
      const qEvent = parseQuotaEvent(obj, conversationId, stat.mtimeMs);
      if (qEvent) quotaEvents.push(qEvent);
    }

    const hasTokens =
      obj.input_tokens !== undefined
      || obj.cache_read_tokens !== undefined
      || obj.output_tokens !== undefined;

    if (!hasTokens) continue;

    const inputTokens = Math.max(0, Number(obj.input_tokens) || 0);
    const cacheReadTokens = Math.max(0, Number(obj.cache_read_tokens) || 0);
    const outputTokens = Math.max(0, Number(obj.output_tokens) || 0);

    if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) continue;

    let rawModel = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : '';
    if (rawModel) {
      lastSeenModel = rawModel;
    } else if (lastSeenModel) {
      rawModel = lastSeenModel;
    } else {
      rawModel = 'unknown';
    }

    const createdMs = obj.created_at ? Date.parse(obj.created_at) : stat.mtimeMs;
    const ts = Number.isFinite(createdMs) ? createdMs : stat.mtimeMs;

    steps.push({
      stepIndex: Number(obj.step_index) || 0,
      createdAt: new Date(ts).toISOString(),
      ts,
      dateKey: toLocalDateKey(ts),
      hourKey: toLocalHourKey(ts),
      model: rawModel,
      modelFamily: normalizeModelFamily(rawModel),
      stepType: obj.type || 'PLANNER_RESPONSE',
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
  }

  const data = {
    conversationId,
    fallbackTitle,
    mtimeMs: stat.mtimeMs,
    steps,
    quotaEvents,
  };

  transcriptCache.set(filePath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    data,
  });

  return data;
}

export function scanAllTranscripts(antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const brainDir = path.join(antigravityDir, 'brain');
  const summaries = readConversationSummaries(antigravityDir);
  const conversations = [];
  const quotaEvents = [];

  if (!fs.existsSync(brainDir)) {
    return { conversations, quotaEvents, scannedAt: new Date().toISOString(), antigravityDir };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return { conversations, quotaEvents, scannedAt: new Date().toISOString(), antigravityDir };
  }

  const livePaths = new Set();

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const conversationId = entry.name;
    const transcriptPath = path.join(
      brainDir,
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    if (!fs.existsSync(transcriptPath)) continue;
    livePaths.add(transcriptPath);

    const parsed = parseTranscriptFile(conversationId, transcriptPath);
    if (!parsed) continue;
    if (parsed.quotaEvents?.length) {
      quotaEvents.push(...parsed.quotaEvents);
    }
    if (parsed.steps.length === 0) continue;

    const meta = summaries.get(conversationId);
    const title = meta?.title || parsed.fallbackTitle || `Conversation ${conversationId.slice(0, 8)}`;
    const workspace = meta?.workspace || 'No Workspace';
    const parentId = meta?.parentId || '';

    conversations.push({
      conversationId,
      title,
      workspace,
      parentId,
      isSubagent: Boolean(parentId),
      steps: parsed.steps,
    });
  }

  // Prune deleted transcripts from cache
  for (const key of transcriptCache.keys()) {
    if (!livePaths.has(key)) transcriptCache.delete(key);
  }

  quotaEvents.sort((a, b) => b.eventTs - a.eventTs);

  return { conversations, quotaEvents, scannedAt: new Date().toISOString(), antigravityDir };
}

function getRangeBounds(range, startDate, endDate) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();

  if (range === 'custom' && (startDate || endDate)) {
    const isSingleDay = Boolean(startDate && endDate && startDate === endDate);
    const startMs = startDate ? new Date(`${startDate}T00:00:00`).getTime() : 0;
    const endMs = endDate ? new Date(`${endDate}T23:59:59.999`).getTime() : Infinity;
    return {
      startMs: Number.isFinite(startMs) ? startMs : 0,
      endMs: Number.isFinite(endMs) ? endMs : Infinity,
      granularity: isSingleDay ? 'hour' : 'day',
    };
  }

  switch (range) {
    case 'today':
      return { startMs: startOfToday, endMs: endOfToday, granularity: 'hour' };
    case '7d':
      return {
        startMs: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime(),
        endMs: endOfToday,
        granularity: 'day',
      };
    case '30d':
      return {
        startMs: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime(),
        endMs: endOfToday,
        granularity: 'day',
      };
    case '90d':
      return {
        startMs: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89).getTime(),
        endMs: endOfToday,
        granularity: 'day',
      };
    case 'all':
    default:
      return { startMs: 0, endMs: Infinity, granularity: 'day' };
  }
}

export function buildAnalytics(pricingConfig, options = {}, antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const {
    range = '30d',
    startDate,
    endDate,
    model = 'all',
    workspace = 'all',
    includeSubagents = true,
  } = options;

  const { conversations, scannedAt } = scanAllTranscripts(antigravityDir);
  const { startMs, endMs, granularity } = getRangeBounds(range, startDate, endDate);

  // Build rolling last 7 local calendar days summary (respects model/workspace/subagent filters)
  const now = new Date();
  const todayKey = toLocalDateKey(now.getTime());
  const recent7dStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const recent7dEndMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  const recentDayKeys = [];
  const recentDaysMap = new Map();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = toLocalDateKey(d.getTime());
    recentDayKeys.push(key);
    recentDaysMap.set(key, {
      date: key,
      label: key.slice(5),
      weekday: d.getDay(),
      isToday: key === todayKey,
      calls: 0,
      conversationIds: new Set(),
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      cacheSavingsUsd: 0,
    });
  }

  // Collect all observed filter options across full dataset
  const allModelFamilies = new Set();
  const allWorkspaces = new Set();
  for (const conv of conversations) {
    allWorkspaces.add(conv.workspace);
    for (const s of conv.steps) {
      if (s.modelFamily && s.modelFamily !== 'unknown') {
        allModelFamilies.add(s.modelFamily);
      }
    }
  }

  const summary = {
    calls: 0,
    conversations: 0,
    subagentConversations: 0,
    checkpointCalls: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    totalPromptTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheHitRate: 0,
    uncachedInputCostUsd: 0,
    cacheReadCostUsd: 0,
    outputCostUsd: 0,
    totalCostUsd: 0,
    cacheSavingsUsd: 0,
    noCacheCostUsd: 0,
  };

  const timelineMap = new Map();
  const modelFamilyMap = new Map();
  const modelVariantMap = new Map();
  const workspaceMap = new Map();
  const convRows = [];

  for (const conv of conversations) {
    if (!includeSubagents && conv.isSubagent) continue;
    if (workspace !== 'all' && conv.workspace !== workspace) continue;

    let convCalls = 0;
    let convIn = 0;
    let convCache = 0;
    let convOut = 0;
    let convCostUsd = 0;
    let convSavingsUsd = 0;
    let convFirstTs = Infinity;
    let convLastTs = 0;
    const convModels = new Set();

    for (const step of conv.steps) {
      const inRange = step.ts >= startMs && step.ts <= endMs;
      const inRecent7d = step.ts >= recent7dStartMs && step.ts <= recent7dEndMs;
      if (!inRange && !inRecent7d) continue;
      if (model !== 'all' && step.modelFamily !== model && step.model !== model) continue;

      const cost = computeStepCost(
        step.inputTokens,
        step.cacheReadTokens,
        step.outputTokens,
        step.model,
        pricingConfig
      );

      if (inRecent7d) {
        const rd = recentDaysMap.get(step.dateKey);
        if (rd) {
          rd.calls += 1;
          rd.conversationIds.add(conv.conversationId);
          rd.inputTokens += step.inputTokens;
          rd.cacheReadTokens += step.cacheReadTokens;
          rd.outputTokens += step.outputTokens;
          rd.costUsd += cost.totalCostUsd;
          rd.cacheSavingsUsd += cost.cacheSavingsUsd;
        }
      }

      if (!inRange) continue;

      convCalls += 1;
      convIn += step.inputTokens;
      convCache += step.cacheReadTokens;
      convOut += step.outputTokens;
      convCostUsd += cost.totalCostUsd;
      convSavingsUsd += cost.cacheSavingsUsd;
      if (step.ts < convFirstTs) convFirstTs = step.ts;
      if (step.ts > convLastTs) convLastTs = step.ts;
      convModels.add(step.modelFamily);

      summary.calls += 1;
      if (step.stepType === 'CHECKPOINT') summary.checkpointCalls += 1;
      summary.inputTokens += step.inputTokens;
      summary.cacheReadTokens += step.cacheReadTokens;
      summary.outputTokens += step.outputTokens;
      summary.uncachedInputCostUsd += cost.uncachedInputCostUsd;
      summary.cacheReadCostUsd += cost.cacheReadCostUsd;
      summary.outputCostUsd += cost.outputCostUsd;
      summary.totalCostUsd += cost.totalCostUsd;
      summary.cacheSavingsUsd += cost.cacheSavingsUsd;

      // Timeline bucket
      const bucketKey = granularity === 'hour' ? step.hourKey : step.dateKey;
      let bucket = timelineMap.get(bucketKey);
      if (!bucket) {
        bucket = {
          key: bucketKey,
          label: granularity === 'hour' ? bucketKey.slice(11) : bucketKey,
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
        };
        timelineMap.set(bucketKey, bucket);
      }
      bucket.calls += 1;
      bucket.inputTokens += step.inputTokens;
      bucket.cacheReadTokens += step.cacheReadTokens;
      bucket.outputTokens += step.outputTokens;
      bucket.costUsd += cost.totalCostUsd;
      bucket.cacheSavingsUsd += cost.cacheSavingsUsd;

      // Model family bucket
      const famKey = step.modelFamily;
      let fam = modelFamilyMap.get(famKey);
      if (!fam) {
        fam = {
          family: famKey,
          displayName: cost.rate.displayName,
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          uncachedInputCostUsd: 0,
          cacheReadCostUsd: 0,
          outputCostUsd: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
          rate: {
            input: cost.rate.input,
            cacheRead: cost.rate.cacheRead,
            output: cost.rate.output,
            isCustom: cost.rate.isCustom,
            isFallback: cost.rate.isFallback,
          },
        };
        modelFamilyMap.set(famKey, fam);
      }
      fam.calls += 1;
      fam.inputTokens += step.inputTokens;
      fam.cacheReadTokens += step.cacheReadTokens;
      fam.outputTokens += step.outputTokens;
      fam.uncachedInputCostUsd += cost.uncachedInputCostUsd;
      fam.cacheReadCostUsd += cost.cacheReadCostUsd;
      fam.outputCostUsd += cost.outputCostUsd;
      fam.costUsd += cost.totalCostUsd;
      fam.cacheSavingsUsd += cost.cacheSavingsUsd;

      // Exact model variant bucket
      let variant = modelVariantMap.get(step.model);
      if (!variant) {
        variant = {
          model: step.model,
          family: famKey,
          displayName: formatModelDisplayName(step.model),
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
        };
        modelVariantMap.set(step.model, variant);
      }
      variant.calls += 1;
      variant.inputTokens += step.inputTokens;
      variant.cacheReadTokens += step.cacheReadTokens;
      variant.outputTokens += step.outputTokens;
      variant.costUsd += cost.totalCostUsd;
      variant.cacheSavingsUsd += cost.cacheSavingsUsd;
    }

    if (convCalls === 0) continue;

    summary.conversations += 1;
    if (conv.isSubagent) summary.subagentConversations += 1;

    const convPrompt = convIn + convCache;
    convRows.push({
      conversationId: conv.conversationId,
      title: conv.title,
      workspace: conv.workspace,
      isSubagent: conv.isSubagent,
      parentId: conv.parentId,
      models: [...convModels],
      calls: convCalls,
      inputTokens: convIn,
      cacheReadTokens: convCache,
      totalPromptTokens: convPrompt,
      outputTokens: convOut,
      totalTokens: convPrompt + convOut,
      cacheHitRate: convPrompt > 0 ? convCache / convPrompt : 0,
      costUsd: convCostUsd,
      cacheSavingsUsd: convSavingsUsd,
      firstAt: new Date(convFirstTs).toISOString(),
      lastAt: new Date(convLastTs).toISOString(),
      lastTs: convLastTs,
    });

    // Workspace aggregation
    let ws = workspaceMap.get(conv.workspace);
    if (!ws) {
      ws = {
        workspace: conv.workspace,
        conversations: 0,
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        cacheSavingsUsd: 0,
      };
      workspaceMap.set(conv.workspace, ws);
    }
    ws.conversations += 1;
    ws.calls += convCalls;
    ws.inputTokens += convIn;
    ws.cacheReadTokens += convCache;
    ws.outputTokens += convOut;
    ws.costUsd += convCostUsd;
    ws.cacheSavingsUsd += convSavingsUsd;
  }

  summary.totalPromptTokens = summary.inputTokens + summary.cacheReadTokens;
  summary.totalTokens = summary.totalPromptTokens + summary.outputTokens;
  summary.cacheHitRate = summary.totalPromptTokens > 0
    ? summary.cacheReadTokens / summary.totalPromptTokens
    : 0;
  summary.noCacheCostUsd = summary.totalCostUsd + summary.cacheSavingsUsd;

  // Fill gaps in timeline for clean charts when granularity is hour or range is 7d/30d
  const timeline = [];
  if (granularity === 'hour') {
    const targetDateKey = range === 'today' ? todayKey : (startDate || todayKey);
    const maxHour = targetDateKey === todayKey ? now.getHours() : 23;
    for (let h = 0; h <= maxHour; h++) {
      const hh = String(h).padStart(2, '0');
      const key = `${targetDateKey} ${hh}:00`;
      const b = timelineMap.get(key) || {
        key,
        label: `${hh}:00`,
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        cacheSavingsUsd: 0,
      };
      const prompt = b.inputTokens + b.cacheReadTokens;
      timeline.push({
        ...b,
        totalTokens: prompt + b.outputTokens,
        cacheHitRate: prompt > 0 ? b.cacheReadTokens / prompt : 0,
      });
    }
  } else if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = toLocalDateKey(d.getTime());
      const b = timelineMap.get(key) || {
        key,
        label: key.slice(5),
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        cacheSavingsUsd: 0,
      };
      const prompt = b.inputTokens + b.cacheReadTokens;
      timeline.push({
        ...b,
        label: key.slice(5),
        totalTokens: prompt + b.outputTokens,
        cacheHitRate: prompt > 0 ? b.cacheReadTokens / prompt : 0,
      });
    }
  } else {
    const sortedKeys = [...timelineMap.keys()].sort();
    for (const key of sortedKeys) {
      const b = timelineMap.get(key);
      const prompt = b.inputTokens + b.cacheReadTokens;
      timeline.push({
        ...b,
        label: key.length === 10 ? key.slice(5) : b.label,
        totalTokens: prompt + b.outputTokens,
        cacheHitRate: prompt > 0 ? b.cacheReadTokens / prompt : 0,
      });
    }
  }

  const byModel = [...modelFamilyMap.values()]
    .map((m) => {
      const prompt = m.inputTokens + m.cacheReadTokens;
      return {
        ...m,
        totalPromptTokens: prompt,
        totalTokens: prompt + m.outputTokens,
        cacheHitRate: prompt > 0 ? m.cacheReadTokens / prompt : 0,
        costShare: summary.totalCostUsd > 0 ? m.costUsd / summary.totalCostUsd : 0,
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd);

  const byModelVariant = [...modelVariantMap.values()]
    .map((m) => {
      const prompt = m.inputTokens + m.cacheReadTokens;
      return {
        ...m,
        totalPromptTokens: prompt,
        totalTokens: prompt + m.outputTokens,
        cacheHitRate: prompt > 0 ? m.cacheReadTokens / prompt : 0,
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd);

  const byWorkspace = [...workspaceMap.values()]
    .map((w) => {
      const prompt = w.inputTokens + w.cacheReadTokens;
      return {
        ...w,
        totalTokens: prompt + w.outputTokens,
        cacheHitRate: prompt > 0 ? w.cacheReadTokens / prompt : 0,
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd);

  convRows.sort((a, b) => b.lastTs - a.lastTs);

  const recentDays = recentDayKeys.map((key) => {
    const d = recentDaysMap.get(key);
    const prompt = d.inputTokens + d.cacheReadTokens;
    return {
      date: d.date,
      label: d.label,
      weekday: d.weekday,
      isToday: d.isToday,
      calls: d.calls,
      conversations: d.conversationIds.size,
      inputTokens: d.inputTokens,
      cacheReadTokens: d.cacheReadTokens,
      totalPromptTokens: prompt,
      outputTokens: d.outputTokens,
      totalTokens: prompt + d.outputTokens,
      cacheHitRate: prompt > 0 ? d.cacheReadTokens / prompt : 0,
      costUsd: d.costUsd,
      cacheSavingsUsd: d.cacheSavingsUsd,
    };
  });

  return {
    scannedAt,
    filters: {
      range,
      startDate: startDate || null,
      endDate: endDate || null,
      model,
      workspace,
      includeSubagents,
      granularity,
    },
    availableFilters: {
      models: [...allModelFamilies].sort(),
      workspaces: [...allWorkspaces].sort(),
    },
    pricing: {
      currency: pricingConfig.currency,
      exchangeRate: pricingConfig.exchangeRate,
      regionMultiplier: pricingConfig.regionMultiplier,
      rates: getEffectiveRateTable(pricingConfig, [...allModelFamilies]),
    },
    summary,
    recentDays,
    timeline,
    byModel,
    byModelVariant,
    byWorkspace,
    conversations: convRows,
  };
}

export function getConversationDetail(conversationId, pricingConfig, antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const { conversations } = scanAllTranscripts(antigravityDir);
  const conv = conversations.find((c) => c.conversationId === conversationId);
  if (!conv) return null;

  let totalIn = 0;
  let totalCache = 0;
  let totalOut = 0;
  let totalCostUsd = 0;
  let totalSavingsUsd = 0;

  const steps = conv.steps.map((s) => {
    const cost = computeStepCost(s.inputTokens, s.cacheReadTokens, s.outputTokens, s.model, pricingConfig);
    const prompt = s.inputTokens + s.cacheReadTokens;
    totalIn += s.inputTokens;
    totalCache += s.cacheReadTokens;
    totalOut += s.outputTokens;
    totalCostUsd += cost.totalCostUsd;
    totalSavingsUsd += cost.cacheSavingsUsd;

    return {
      stepIndex: s.stepIndex,
      createdAt: s.createdAt,
      model: s.model,
      modelDisplay: formatModelDisplayName(s.model),
      modelFamily: s.modelFamily,
      stepType: s.stepType,
      inputTokens: s.inputTokens,
      cacheReadTokens: s.cacheReadTokens,
      contextTokens: prompt,
      outputTokens: s.outputTokens,
      totalTokens: prompt + s.outputTokens,
      cacheHitRate: prompt > 0 ? s.cacheReadTokens / prompt : 0,
      costUsd: cost.totalCostUsd,
      cacheSavingsUsd: cost.cacheSavingsUsd,
    };
  });

  const totalPrompt = totalIn + totalCache;

  return {
    conversationId: conv.conversationId,
    title: conv.title,
    workspace: conv.workspace,
    isSubagent: conv.isSubagent,
    parentId: conv.parentId,
    summary: {
      calls: steps.length,
      inputTokens: totalIn,
      cacheReadTokens: totalCache,
      totalPromptTokens: totalPrompt,
      outputTokens: totalOut,
      totalTokens: totalPrompt + totalOut,
      cacheHitRate: totalPrompt > 0 ? totalCache / totalPrompt : 0,
      costUsd: totalCostUsd,
      cacheSavingsUsd: totalSavingsUsd,
    },
    steps,
  };
}
