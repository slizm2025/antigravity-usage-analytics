import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { computeStepCost, formatModelDisplayName } from './pricing.mjs';
import { scanAllTranscripts } from './scanner.mjs';

export const RESET_MODE_INTERVALS_MS = {
  manual: 0,
  '5h': 5 * 3600_000,
  '24h': 24 * 3600_000,
  '7d': 7 * 86400_000,
  '30d': 30 * 86400_000,
};

const VALID_RESET_MODES = new Set(Object.keys(RESET_MODE_INTERVALS_MS));
const VALID_BUDGET_TYPES = new Set(['none', 'tokens', 'costUsd']);
const MAX_HISTORY = 50;

function quotaFilePath(dataDir) {
  return path.join(dataDir, 'quota.json');
}

function defaultQuotaState() {
  const now = new Date();
  // Default initial cycle start: start of current day so the user immediately sees today's accumulation
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return {
    label: '当前订阅周期',
    cycleStartAt: startOfToday.toISOString(),
    resetMode: 'manual', // 'manual' | '5h' | '24h' | '7d' | '30d'
    autoDetectQuotaReset: true,
    includeSubagents: true,
    budgetType: 'none', // 'none' | 'tokens' | 'costUsd'
    budgetValue: 0,
    lastAutoHandledResetAt: null,
    history: [],
  };
}

export function loadQuotaState(dataDir) {
  const filePath = quotaFilePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const def = defaultQuotaState();
      const startMs = parsed.cycleStartAt ? Date.parse(parsed.cycleStartAt) : NaN;
      return {
        label: typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : def.label,
        cycleStartAt: Number.isFinite(startMs) ? new Date(startMs).toISOString() : def.cycleStartAt,
        resetMode: VALID_RESET_MODES.has(parsed.resetMode) ? parsed.resetMode : 'manual',
        autoDetectQuotaReset: parsed.autoDetectQuotaReset !== false,
        includeSubagents: parsed.includeSubagents !== false,
        budgetType: VALID_BUDGET_TYPES.has(parsed.budgetType) ? parsed.budgetType : 'none',
        budgetValue: Number.isFinite(Number(parsed.budgetValue)) && Number(parsed.budgetValue) >= 0
          ? Number(parsed.budgetValue)
          : 0,
        lastAutoHandledResetAt: typeof parsed.lastAutoHandledResetAt === 'string' ? parsed.lastAutoHandledResetAt : null,
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY) : [],
      };
    }
  } catch {
    // Fall back to default state
  }
  return defaultQuotaState();
}

export function saveQuotaState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  const toSave = {
    ...state,
    history: Array.isArray(state.history) ? state.history.slice(0, MAX_HISTORY) : [],
  };
  fs.writeFileSync(quotaFilePath(dataDir), JSON.stringify(toSave, null, 2), 'utf8');
  return toSave;
}

function aggregateWindow(conversations, startMs, endMs, pricingConfig, includeSubagents) {
  const summary = {
    calls: 0,
    conversations: 0,
    subagentConversations: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    totalPromptTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    billedTokens: 0, // uncached input + output (proxy for non-cached compute weight)
    cacheHitRate: 0,
    uncachedInputCostUsd: 0,
    cacheReadCostUsd: 0,
    outputCostUsd: 0,
    totalCostUsd: 0,
    cacheSavingsUsd: 0,
    noCacheCostUsd: 0,
  };

  const familyMap = new Map();
  const variantMap = new Map();
  const timelineMap = new Map();
  const elapsedMs = Math.max(0, endMs - startMs);
  const useHourly = elapsedMs <= 48 * 3600_000;

  for (const conv of conversations) {
    if (!includeSubagents && conv.isSubagent) continue;

    let convCalls = 0;
    for (const step of conv.steps) {
      if (step.ts < startMs || step.ts > endMs) continue;

      const cost = computeStepCost(
        step.inputTokens,
        step.cacheReadTokens,
        step.outputTokens,
        step.model,
        pricingConfig
      );
      const billed = step.inputTokens + step.outputTokens;
      const total = step.inputTokens + step.cacheReadTokens + step.outputTokens;

      convCalls += 1;
      summary.calls += 1;
      summary.inputTokens += step.inputTokens;
      summary.cacheReadTokens += step.cacheReadTokens;
      summary.outputTokens += step.outputTokens;
      summary.billedTokens += billed;
      summary.uncachedInputCostUsd += cost.uncachedInputCostUsd;
      summary.cacheReadCostUsd += cost.cacheReadCostUsd;
      summary.outputCostUsd += cost.outputCostUsd;
      summary.totalCostUsd += cost.totalCostUsd;
      summary.cacheSavingsUsd += cost.cacheSavingsUsd;

      // Model Family
      const famKey = step.modelFamily;
      let fam = familyMap.get(famKey);
      if (!fam) {
        fam = {
          family: famKey,
          displayName: cost.rate.displayName,
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          billedTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
        };
        familyMap.set(famKey, fam);
      }
      fam.calls += 1;
      fam.inputTokens += step.inputTokens;
      fam.cacheReadTokens += step.cacheReadTokens;
      fam.outputTokens += step.outputTokens;
      fam.billedTokens += billed;
      fam.costUsd += cost.totalCostUsd;
      fam.cacheSavingsUsd += cost.cacheSavingsUsd;

      // Exact Model Variant
      let variant = variantMap.get(step.model);
      if (!variant) {
        variant = {
          model: step.model,
          family: famKey,
          displayName: formatModelDisplayName(step.model),
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          billedTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
        };
        variantMap.set(step.model, variant);
      }
      variant.calls += 1;
      variant.inputTokens += step.inputTokens;
      variant.cacheReadTokens += step.cacheReadTokens;
      variant.outputTokens += step.outputTokens;
      variant.billedTokens += billed;
      variant.costUsd += cost.totalCostUsd;
      variant.cacheSavingsUsd += cost.cacheSavingsUsd;

      // Timeline bucket
      const bKey = useHourly ? step.hourKey : step.dateKey;
      let bucket = timelineMap.get(bKey);
      if (!bucket) {
        bucket = {
          key: bKey,
          label: useHourly ? bKey.slice(11) : bKey.slice(5),
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: 0,
        };
        timelineMap.set(bKey, bucket);
      }
      bucket.calls += 1;
      bucket.inputTokens += step.inputTokens;
      bucket.cacheReadTokens += step.cacheReadTokens;
      bucket.outputTokens += step.outputTokens;
      bucket.totalTokens += total;
      bucket.costUsd += cost.totalCostUsd;
    }

    if (convCalls > 0) {
      summary.conversations += 1;
      if (conv.isSubagent) summary.subagentConversations += 1;
    }
  }

  summary.totalPromptTokens = summary.inputTokens + summary.cacheReadTokens;
  summary.totalTokens = summary.totalPromptTokens + summary.outputTokens;
  summary.cacheHitRate = summary.totalPromptTokens > 0
    ? summary.cacheReadTokens / summary.totalPromptTokens
    : 0;
  summary.noCacheCostUsd = summary.totalCostUsd + summary.cacheSavingsUsd;

  const enrichShares = (m) => {
    const prompt = m.inputTokens + m.cacheReadTokens;
    const totalTokens = prompt + m.outputTokens;
    return {
      ...m,
      totalPromptTokens: prompt,
      totalTokens,
      cacheHitRate: prompt > 0 ? m.cacheReadTokens / prompt : 0,
      tokenShare: summary.totalTokens > 0 ? totalTokens / summary.totalTokens : 0,
      costShare: summary.totalCostUsd > 0 ? m.costUsd / summary.totalCostUsd : 0,
      billedTokenShare: summary.billedTokens > 0 ? m.billedTokens / summary.billedTokens : 0,
      callShare: summary.calls > 0 ? m.calls / summary.calls : 0,
    };
  };

  const byModel = [...familyMap.values()].map(enrichShares).sort((a, b) => b.costUsd - a.costUsd);
  const byModelVariant = [...variantMap.values()].map(enrichShares).sort((a, b) => b.costUsd - a.costUsd);
  const timeline = [...timelineMap.values()].sort((a, b) => a.key.localeCompare(b.key));

  return { summary, byModel, byModelVariant, timeline, granularity: useHourly ? 'hour' : 'day' };
}

function makeHistorySnapshot(agg, startMs, endMs, { label, trigger, note = '' }) {
  return {
    id: crypto.randomUUID(),
    label: label || '订阅周期',
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    durationMs: Math.max(0, endMs - startMs),
    trigger, // 'manual' | 'schedule' | 'auto_429'
    note,
    summary: {
      calls: agg.summary.calls,
      conversations: agg.summary.conversations,
      inputTokens: agg.summary.inputTokens,
      cacheReadTokens: agg.summary.cacheReadTokens,
      outputTokens: agg.summary.outputTokens,
      totalTokens: agg.summary.totalTokens,
      billedTokens: agg.summary.billedTokens,
      cacheHitRate: agg.summary.cacheHitRate,
      costUsd: agg.summary.totalCostUsd,
      cacheSavingsUsd: agg.summary.cacheSavingsUsd,
    },
    topModels: agg.byModel.slice(0, 6).map((m) => ({
      family: m.family,
      displayName: m.displayName,
      calls: m.calls,
      totalTokens: m.totalTokens,
      costUsd: m.costUsd,
      tokenShare: m.tokenShare,
      costShare: m.costShare,
      cacheHitRate: m.cacheHitRate,
    })),
  };
}

function applyAutoRollovers(dataDir, state, conversations, quotaEvents, pricingConfig, nowMs) {
  let dirty = false;
  let cycleStartMs = Date.parse(state.cycleStartAt);
  if (!Number.isFinite(cycleStartMs)) {
    cycleStartMs = nowMs;
    state.cycleStartAt = new Date(nowMs).toISOString();
    dirty = true;
  }

  // 1. Scheduled interval rollover (5h / 24h / 7d / 30d)
  const intervalMs = RESET_MODE_INTERVALS_MS[state.resetMode] || 0;
  if (intervalMs > 0 && nowMs >= cycleStartMs + intervalMs) {
    const stepsElapsed = Math.floor((nowMs - cycleStartMs) / intervalMs);
    // Archive at most the last 12 non-empty windows so long idle periods don't flood history
    const firstWindowIdx = Math.max(0, stepsElapsed - 12);
    for (let i = firstWindowIdx; i < stepsElapsed; i++) {
      const wStart = cycleStartMs + i * intervalMs;
      const wEnd = wStart + intervalMs;
      const agg = aggregateWindow(conversations, wStart, wEnd, pricingConfig, state.includeSubagents);
      if (agg.summary.calls > 0) {
        state.history.unshift(
          makeHistorySnapshot(agg, wStart, wEnd, {
            label: state.label,
            trigger: 'schedule',
            note: `定时周期 (${state.resetMode})`,
          })
        );
      }
    }
    cycleStartMs = cycleStartMs + stepsElapsed * intervalMs;
    state.cycleStartAt = new Date(cycleStartMs).toISOString();
    state.history = state.history.slice(0, MAX_HISTORY);
    dirty = true;
  }

  // 2. Log-detected 429 model quota reset rollover
  if (state.autoDetectQuotaReset && Array.isArray(quotaEvents) && quotaEvents.length > 0) {
    const lastHandledMs = state.lastAutoHandledResetAt ? Date.parse(state.lastAutoHandledResetAt) : 0;
    const eligible = quotaEvents
      .filter(
        (e) =>
          e.scope === 'model'
          && Number.isFinite(e.resetAtTs)
          && e.resetAtTs > cycleStartMs
          && e.resetAtTs <= nowMs
          && e.resetAtTs > (Number.isFinite(lastHandledMs) ? lastHandledMs : 0)
      )
      .sort((a, b) => b.resetAtTs - a.resetAtTs);

    if (eligible.length > 0) {
      const latest = eligible[0];
      const agg = aggregateWindow(conversations, cycleStartMs, latest.resetAtTs, pricingConfig, state.includeSubagents);
      if (agg.summary.calls > 0) {
        state.history.unshift(
          makeHistorySnapshot(agg, cycleStartMs, latest.resetAtTs, {
            label: state.label,
            trigger: 'auto_429',
            note: '日志检测到 429 模型额度重置',
          })
        );
      }
      cycleStartMs = latest.resetAtTs;
      state.cycleStartAt = new Date(cycleStartMs).toISOString();
      state.lastAutoHandledResetAt = state.cycleStartAt;
      state.history = state.history.slice(0, MAX_HISTORY);
      dirty = true;
    }
  }

  if (dirty) {
    saveQuotaState(dataDir, state);
  }
  return state;
}

function dedupeQuotaEvents(events) {
  const out = [];
  for (const ev of events) {
    // Collapse burst retries within 90s for same scope
    const dup = out.find(
      (o) => o.scope === ev.scope && Math.abs(o.eventTs - ev.eventTs) < 90_000
    );
    if (!dup) out.push(ev);
    if (out.length >= 6) break;
  }
  return out;
}

export function buildQuotaReport(dataDir, pricingConfig, antigravityDir) {
  const nowMs = Date.now();
  const { conversations, quotaEvents, scannedAt } = scanAllTranscripts(antigravityDir);
  let state = loadQuotaState(dataDir);
  state = applyAutoRollovers(dataDir, state, conversations, quotaEvents, pricingConfig, nowMs);

  const cycleStartMs = Date.parse(state.cycleStartAt);
  const agg = aggregateWindow(conversations, cycleStartMs, nowMs, pricingConfig, state.includeSubagents);

  const intervalMs = RESET_MODE_INTERVALS_MS[state.resetMode] || 0;
  const nextAutoResetAt = intervalMs > 0 ? new Date(cycleStartMs + intervalMs).toISOString() : null;
  const remainingMs = intervalMs > 0 ? Math.max(0, cycleStartMs + intervalMs - nowMs) : null;

  let budgetUsageRatio = null;
  if (state.budgetType === 'tokens' && state.budgetValue > 0) {
    budgetUsageRatio = agg.summary.totalTokens / state.budgetValue;
  } else if (state.budgetType === 'costUsd' && state.budgetValue > 0) {
    budgetUsageRatio = agg.summary.totalCostUsd / state.budgetValue;
  }

  const dedupedEvents = dedupeQuotaEvents(quotaEvents || []).map((e) => ({
    ...e,
    isFutureReset: Boolean(e.resetAtTs && e.resetAtTs > nowMs),
    isSinceCycleStart: e.eventTs >= cycleStartMs,
  }));

  const activeCountdownEvent = dedupedEvents.find((e) => e.scope === 'model' && e.isFutureReset) || null;

  return {
    scannedAt,
    config: {
      label: state.label,
      cycleStartAt: state.cycleStartAt,
      resetMode: state.resetMode,
      autoDetectQuotaReset: state.autoDetectQuotaReset,
      includeSubagents: state.includeSubagents,
      budgetType: state.budgetType,
      budgetValue: state.budgetValue,
      lastAutoHandledResetAt: state.lastAutoHandledResetAt,
    },
    cycle: {
      startAt: state.cycleStartAt,
      nowAt: new Date(nowMs).toISOString(),
      elapsedMs: Math.max(0, nowMs - cycleStartMs),
      nextAutoResetAt,
      remainingMs,
      budgetUsageRatio,
      granularity: agg.granularity,
    },
    summary: agg.summary,
    byModel: agg.byModel,
    byModelVariant: agg.byModelVariant,
    timeline: agg.timeline,
    detectedEvents: dedupedEvents,
    activeCountdownEvent,
    history: state.history,
  };
}

export function resetQuotaCycle(dataDir, pricingConfig, options = {}, antigravityDir) {
  const nowMs = Date.now();
  const { conversations } = scanAllTranscripts(antigravityDir);
  const state = loadQuotaState(dataDir);

  const prevStartMs = Date.parse(state.cycleStartAt);
  const nextStartMs = options.newStartAt && Number.isFinite(Date.parse(options.newStartAt))
    ? Date.parse(options.newStartAt)
    : nowMs;

  const shouldArchive = options.archivePrevious !== false;
  let archivedSnapshot = null;

  if (shouldArchive && Number.isFinite(prevStartMs) && prevStartMs < nextStartMs) {
    const agg = aggregateWindow(conversations, prevStartMs, nextStartMs, pricingConfig, state.includeSubagents);
    if (agg.summary.calls > 0 || options.archiveEvenIfEmpty) {
      archivedSnapshot = makeHistorySnapshot(agg, prevStartMs, nextStartMs, {
        label: state.label,
        trigger: 'manual',
        note: typeof options.note === 'string' ? options.note.trim().slice(0, 120) : '',
      });
      state.history.unshift(archivedSnapshot);
      state.history = state.history.slice(0, MAX_HISTORY);
    }
  }

  state.cycleStartAt = new Date(nextStartMs).toISOString();
  saveQuotaState(dataDir, state);

  return {
    archivedSnapshot,
    report: buildQuotaReport(dataDir, pricingConfig, antigravityDir),
  };
}

export function updateQuotaConfig(dataDir, pricingConfig, updates = {}, antigravityDir) {
  const state = loadQuotaState(dataDir);

  if (typeof updates.label === 'string' && updates.label.trim()) {
    state.label = updates.label.trim().slice(0, 60);
  }
  if (VALID_RESET_MODES.has(updates.resetMode)) {
    state.resetMode = updates.resetMode;
  }
  if (typeof updates.autoDetectQuotaReset === 'boolean') {
    state.autoDetectQuotaReset = updates.autoDetectQuotaReset;
  }
  if (typeof updates.includeSubagents === 'boolean') {
    state.includeSubagents = updates.includeSubagents;
  }
  if (VALID_BUDGET_TYPES.has(updates.budgetType)) {
    state.budgetType = updates.budgetType;
  }
  if (updates.budgetValue !== undefined) {
    const bv = Number(updates.budgetValue);
    if (Number.isFinite(bv) && bv >= 0) state.budgetValue = bv;
  }
  if (typeof updates.cycleStartAt === 'string' && Number.isFinite(Date.parse(updates.cycleStartAt))) {
    state.cycleStartAt = new Date(Date.parse(updates.cycleStartAt)).toISOString();
  }

  saveQuotaState(dataDir, state);
  return buildQuotaReport(dataDir, pricingConfig, antigravityDir);
}

export function deleteQuotaHistoryItem(dataDir, pricingConfig, id, antigravityDir) {
  const state = loadQuotaState(dataDir);
  if (id === '__ALL__') {
    state.history = [];
  } else if (id) {
    state.history = state.history.filter((h) => h.id !== id);
  }
  saveQuotaState(dataDir, state);
  return buildQuotaReport(dataDir, pricingConfig, antigravityDir);
}
