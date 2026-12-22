import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Antigravity Usage Analytics', version: '1.1.0' }, {});

const state = {
  data: null,
  loading: true,
  error: null,
  tab: 'overview', // overview | quota | models | conversations | pricing
  chartMode: 'tokens', // tokens | cost | hitRate
  modelView: 'family', // family | variant
  modelSort: { key: 'costUsd', dir: 'desc' },
  quotaShareMetric: 'costShare', // costShare | tokenShare | billedTokenShare | callShare
  quotaModelView: 'family', // family | variant
  quotaConfirmReset: false,
  quotaResetNote: '',
  quotaShowSettings: false,
  quotaShowEvents: false,
  quotaDraft: null,
  quotaBusy: false,
  filters: {
    range: '30d',
    startDate: null,
    endDate: null,
    model: 'all',
    workspace: 'all',
    includeSubagents: true,
  },
  lastMultiRange: '7d',
  convSearch: '',
  convSort: 'recent', // recent | cost | tokens | hitAsc | hitDesc
  drawer: {
    open: false,
    loading: false,
    detail: null,
    error: null,
  },
  pricingDraft: null,
  pricingDirty: false,
  savingPricing: false,
  toast: null,
  chartWidth: 740,
  drawerChartWidth: 740,
};

let toastTimer = null;
let chartRO = null;
let drawerRO = null;

function showToast(msg) {
  state.toast = msg;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 2400);
}

// Formatting utilities
function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtExact(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

function fmtPct(ratio, digits = 1) {
  return `${((Number(ratio) || 0) * 100).toFixed(digits)}%`;
}

function fmtMoney(usd, pricing = state.data?.pricing) {
  const v = Number(usd) || 0;
  if (pricing?.currency === 'CNY') {
    const cny = v * (pricing.exchangeRate || 7.25);
    if (cny > 0 && cny < 0.01) return `¥${cny.toFixed(4)}`;
    return cny >= 1000 ? `¥${cny.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}` : `¥${cny.toFixed(2)}`;
  }
  if (v > 0 && v < 0.01) return `$${v.toFixed(4)}`;
  return v >= 1000 ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `$${v.toFixed(2)}`;
}

function fmtTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function toLocalDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getTodayKeyFromData(data) {
  const todayItem = data?.recentDays?.find((d) => d.isToday);
  return todayItem?.date || toLocalDateKey(new Date());
}

function shiftDateKey(dateKey, deltaDays) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return dateKey;
  return toLocalDateKey(new Date(y, m - 1, d + deltaDays));
}

function getSelectedSingleDate(filters, data) {
  if (!filters) return null;
  if (filters.range === 'today') return getTodayKeyFromData(data);
  if (filters.range === 'custom' && filters.startDate && filters.startDate === filters.endDate) {
    return filters.startDate;
  }
  return null;
}

function formatDayTag(day, yesterdayKey) {
  if (day.isToday) return '今天';
  if (day.date === yesterdayKey) return '昨天';
  return WEEKDAY_ZH[day.weekday] || '';
}

function formatFullDateLabel(dateKey) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return dateKey;
  const dt = new Date(y, m - 1, d);
  return `${dateKey} (${WEEKDAY_ZH[dt.getDay()] || ''})`;
}

function buildFilterArgs(filters) {
  const args = {
    range: filters.range,
    model: filters.model,
    workspace: filters.workspace,
    includeSubagents: filters.includeSubagents,
  };
  if (filters.range === 'custom') {
    if (filters.startDate) args.startDate = filters.startDate;
    if (filters.endDate) args.endDate = filters.endDate;
  }
  return args;
}

function fmtRelativeTime(iso) {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return fmtTimeShort(iso);
}

function hitColor(ratio) {
  if (ratio >= 0.8) return 'var(--jade)';
  if (ratio >= 0.5) return 'var(--cobalt)';
  if (ratio >= 0.25) return 'var(--amber)';
  return 'var(--rose)';
}

function hitPillClass(ratio) {
  if (ratio >= 0.8) return 'pill-jade';
  if (ratio >= 0.5) return 'pill-cobalt';
  if (ratio >= 0.25) return 'pill-amber';
  return 'pill-rose';
}

function hitGradeLabel(ratio) {
  if (ratio >= 0.85) return '极高效率';
  if (ratio >= 0.7) return '高效命中';
  if (ratio >= 0.45) return '中等命中';
  return '缓存偏低';
}

function providerDotColor(name) {
  const s = String(name || '').toLowerCase();
  if (s.includes('claude')) return 'var(--amber)';
  if (s.includes('neon')) return 'var(--cobalt)';
  if (s.includes('hydrogen') || s.includes('helium')) return 'var(--jade)';
  if (s.includes('carbon') || s.includes('argon')) return 'var(--iris)';
  return 'var(--ink-muted)';
}

function fmtDuration(ms) {
  const sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  return `${m} 分钟`;
}

function toDatetimeLocalValue(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const QUOTA_PALETTE = [
  'var(--cobalt)',
  'var(--jade)',
  'var(--iris)',
  'var(--amber)',
  'var(--rose)',
  '#06b6d4',
  '#8b5cf6',
  '#64748b',
];

function quotaModelColor(idx, name) {
  if (idx < QUOTA_PALETTE.length) return QUOTA_PALETTE[idx];
  return providerDotColor(name);
}

function resetModeLabel(mode) {
  switch (mode) {
    case '5h': return '每 5 小时自动重置';
    case '24h': return '每 24 小时自动重置';
    case '7d': return '每周自动重置';
    case '30d': return '每 30 天自动重置';
    default: return '手动重置模式';
  }
}

function triggerLabel(trigger) {
  if (trigger === 'schedule') return { text: '定时自动重置', cls: 'pill-cobalt' };
  if (trigger === 'auto_429') return { text: '429 日志检测重置', cls: 'pill-amber' };
  return { text: '手动重置', cls: 'pill-neutral' };
}

function syncQuotaDraftFromData(data) {
  const cfg = data?.quota?.config;
  if (!cfg) return;
  state.quotaDraft = {
    label: cfg.label || '当前订阅周期',
    resetMode: cfg.resetMode || 'manual',
    autoDetectQuotaReset: cfg.autoDetectQuotaReset !== false,
    includeSubagents: cfg.includeSubagents !== false,
    budgetType: cfg.budgetType || 'none',
    budgetValue: cfg.budgetType === 'tokens'
      ? Number((cfg.budgetValue / 1e6).toFixed(2))
      : Number(cfg.budgetValue || 0),
    cycleStartLocal: toDatetimeLocalValue(cfg.cycleStartAt),
  };
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function syncPricingDraftFromData(data) {
  if (!data?.pricing) return;
  const rates = {};
  for (const r of data.pricing.rates || []) {
    rates[r.family] = {
      displayName: r.displayName,
      input: r.input,
      cacheRead: r.cacheRead,
      output: r.output,
      isCustom: r.isCustom,
      observed: r.observed,
    };
  }
  state.pricingDraft = {
    currency: data.pricing.currency,
    exchangeRate: data.pricing.exchangeRate,
    regionMultiplier: data.pricing.regionMultiplier,
    rates,
  };
  state.pricingDirty = false;
}

function applyIncomingData(payload) {
  if (!payload || !payload.summary) return;
  state.data = payload;
  state.loading = false;
  state.error = null;
  if (payload.initialTab && !state._initializedTab) {
    state.tab = payload.initialTab;
    state._initializedTab = true;
  }
  if (payload.filters) {
    state.filters.range = payload.filters.range || state.filters.range;
    state.filters.startDate = payload.filters.startDate || null;
    state.filters.endDate = payload.filters.endDate || null;
    state.filters.model = payload.filters.model || 'all';
    state.filters.workspace = payload.filters.workspace || 'all';
    state.filters.includeSubagents = payload.filters.includeSubagents ?? true;
    if (['7d', '30d', '90d', 'all'].includes(state.filters.range)) {
      state.lastMultiRange = state.filters.range;
    }
  }
  syncPricingDraftFromData(payload);
  syncQuotaDraftFromData(payload);
  render();
}

async function performQuotaReset({ archivePrevious = true, newStartAt = undefined, note = undefined } = {}) {
  if (state.quotaBusy) return;
  state.quotaBusy = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_reset_quota',
      arguments: {
        archivePrevious,
        ...(newStartAt ? { newStartAt } : {}),
        ...(note ? { note } : {}),
      },
    });
    state.quotaBusy = false;
    if (res?.isError) throw new Error(res.content?.[0]?.text || 'Reset failed');
    if (state.data && res.structuredContent?.quota) {
      state.data.quota = res.structuredContent.quota;
      syncQuotaDraftFromData(state.data);
    }
    state.quotaConfirmReset = false;
    state.quotaResetNote = '';
    showToast(archivePrevious ? '额度统计已清零，上轮周期已归档' : '额度统计已清零');
  } catch (err) {
    state.quotaBusy = false;
    showToast(`重置失败：${err?.message || err}`);
    render();
  }
}

async function saveQuotaConfigDraft() {
  if (!state.quotaDraft || state.quotaBusy) return;
  state.quotaBusy = true;
  render();

  const d = state.quotaDraft;
  const parsedStart = d.cycleStartLocal ? new Date(d.cycleStartLocal) : null;
  const cycleStartAt = parsedStart && !Number.isNaN(parsedStart.getTime())
    ? parsedStart.toISOString()
    : undefined;
  const rawBudget = Number(d.budgetValue) || 0;
  const budgetValue = d.budgetType === 'tokens' ? Math.round(rawBudget * 1e6) : rawBudget;

  try {
    const res = await app.callServerTool({
      name: 'app_update_quota_config',
      arguments: {
        label: d.label,
        resetMode: d.resetMode,
        autoDetectQuotaReset: d.autoDetectQuotaReset,
        includeSubagents: d.includeSubagents,
        budgetType: d.budgetType,
        budgetValue,
        ...(cycleStartAt ? { cycleStartAt } : {}),
      },
    });
    state.quotaBusy = false;
    if (res?.isError) throw new Error(res.content?.[0]?.text || 'Update failed');
    if (state.data && res.structuredContent?.quota) {
      state.data.quota = res.structuredContent.quota;
      syncQuotaDraftFromData(state.data);
    }
    state.quotaShowSettings = false;
    showToast('订阅额度周期设置已更新');
  } catch (err) {
    state.quotaBusy = false;
    showToast(`保存失败：${err?.message || err}`);
    render();
  }
}

async function deleteQuotaHistory(id) {
  if (state.quotaBusy) return;
  state.quotaBusy = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_delete_quota_history',
      arguments: { id },
    });
    state.quotaBusy = false;
    if (res?.isError) throw new Error(res.content?.[0]?.text || 'Delete failed');
    if (state.data && res.structuredContent?.quota) {
      state.data.quota = res.structuredContent.quota;
    }
    showToast(id === '__ALL__' ? '已清空历史周期记录' : '已删除该历史周期');
  } catch (err) {
    state.quotaBusy = false;
    showToast(`删除失败：${err?.message || err}`);
    render();
  }
}

async function fetchAnalytics(overrideFilters = {}) {
  state.filters = { ...state.filters, ...overrideFilters };
  state.loading = true;
  state.error = null;
  render();

  try {
    const res = await app.callServerTool({
      name: 'app_get_analytics',
      arguments: buildFilterArgs(state.filters),
    });
    if (res?.isError) {
      throw new Error(res.content?.[0]?.text || 'Failed to load analytics');
    }
    applyIncomingData(res.structuredContent);
  } catch (err) {
    state.loading = false;
    state.error = String(err?.message || err);
    render();
  }
}

function selectPresetRange(rangeKey) {
  if (['7d', '30d', '90d', 'all'].includes(rangeKey)) {
    state.lastMultiRange = rangeKey;
  }
  fetchAnalytics({ range: rangeKey, startDate: null, endDate: null });
}

function selectSingleDay(dateKey) {
  if (!dateKey) return;
  if (['7d', '30d', '90d', 'all'].includes(state.filters.range)) {
    state.lastMultiRange = state.filters.range;
  }
  const todayKey = getTodayKeyFromData(state.data);
  if (dateKey === todayKey) {
    fetchAnalytics({ range: 'today', startDate: null, endDate: null });
  } else {
    fetchAnalytics({ range: 'custom', startDate: dateKey, endDate: dateKey });
  }
}

async function openConversationDrawer(conversationId) {
  state.drawer = { open: true, loading: true, detail: null, error: null };
  render();

  try {
    const res = await app.callServerTool({
      name: 'app_get_conversation_detail',
      arguments: { conversationId },
    });
    if (res?.isError) {
      throw new Error(res.content?.[0]?.text || 'Failed to load conversation');
    }
    state.drawer = {
      open: true,
      loading: false,
      detail: res.structuredContent?.detail || null,
      error: null,
    };
    render();
  } catch (err) {
    state.drawer = {
      open: true,
      loading: false,
      detail: null,
      error: String(err?.message || err),
    };
    render();
  }
}

async function toggleCurrencyQuick() {
  if (!state.pricingDraft) return;
  state.pricingDraft.currency = state.pricingDraft.currency === 'USD' ? 'CNY' : 'USD';
  await savePricingDraft(true);
}

async function savePricingDraft(silent = false) {
  if (!state.pricingDraft || state.savingPricing) return;
  state.savingPricing = true;
  render();

  const overrides = {};
  for (const [family, row] of Object.entries(state.pricingDraft.rates || {})) {
    overrides[family] = {
      displayName: row.displayName,
      input: Number(row.input) || 0,
      cacheRead: Number(row.cacheRead) || 0,
      output: Number(row.output) || 0,
    };
  }

  try {
    const res = await app.callServerTool({
      name: 'app_save_pricing',
      arguments: {
        currency: state.pricingDraft.currency,
        exchangeRate: Number(state.pricingDraft.exchangeRate) || 7.25,
        regionMultiplier: Number(state.pricingDraft.regionMultiplier) || 1.0,
        overrides,
        refreshFilters: buildFilterArgs(state.filters),
      },
    });
    state.savingPricing = false;
    if (res?.isError) throw new Error(res.content?.[0]?.text || 'Save failed');
    applyIncomingData(res.structuredContent);
    if (!silent) showToast('已保存计费配置并重新计算');
  } catch (err) {
    state.savingPricing = false;
    showToast(`保存失败：${err?.message || err}`);
    render();
  }
}

async function resetPricingToDefaults() {
  state.savingPricing = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_reset_pricing',
      arguments: { refreshFilters: buildFilterArgs(state.filters) },
    });
    state.savingPricing = false;
    if (res?.isError) throw new Error(res.content?.[0]?.text || 'Reset failed');
    applyIncomingData(res.structuredContent);
    showToast('已恢复默认参考费率');
  } catch (err) {
    state.savingPricing = false;
    showToast(`重置失败：${err?.message || err}`);
    render();
  }
}

// Smooth monotone path helper for SVG area/line splines
function buildSmoothPath(pts) {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const mx = (p0.x + p1.x) / 2;
    d += ` C ${mx.toFixed(1)} ${p0.y.toFixed(1)}, ${mx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

// Precision Circular Gauge SVG for Cache Hit Rate
function buildCacheGaugeSvg(ratio) {
  const size = 118;
  const stroke = 9;
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const dashOffset = circ * (1 - clamped);
  const color = hitColor(clamped);

  return `
    <div class="gauge-box">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="transform:rotate(-90deg)">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-well)" stroke-width="${stroke}" />
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
          stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(2)}"
          stroke-dashoffset="${dashOffset.toFixed(2)}"
          style="transition: stroke-dashoffset 0.55s cubic-bezier(0.22, 1, 0.36, 1);" />
      </svg>
      <div class="gauge-center">
        <div class="gauge-pct num-tabular" style="color:${color}">${fmtPct(clamped)}</div>
        <div class="gauge-sub">${hitGradeLabel(clamped)}</div>
      </div>
    </div>
  `;
}

// True 1:1 Pixel-Scaled Main Trend Chart SVG (never stretches text or circles)
function buildTrendChartSvg(timeline, mode, pricing, containerWidth, clickable = false) {
  if (!timeline || timeline.length === 0) {
    return `<div class="empty-state">当前筛选条件下暂无时间序列数据</div>`;
  }

  const width = Math.max(320, Math.round(containerWidth || 740));
  const height = 236;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const plotW = Math.max(100, width - padL - padR);
  const plotH = height - padT - padB;

  const n = timeline.length;
  const slotW = plotW / Math.max(n, 1);
  const barW = Math.max(4, Math.min(24, slotW * 0.62));

  let maxY = 1;
  if (mode === 'tokens') {
    maxY = Math.max(...timeline.map((d) => d.totalTokens), 1) * 1.08;
  } else if (mode === 'cost') {
    maxY = Math.max(...timeline.map((d) => d.costUsd), 0.0001) * 1.12;
  } else {
    maxY = 1;
  }

  const defs = `
    <defs>
      <linearGradient id="costAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--cobalt)" stop-opacity="0.28" />
        <stop offset="100%" stop-color="var(--cobalt)" stop-opacity="0.01" />
      </linearGradient>
      <linearGradient id="hitAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--jade)" stop-opacity="0.26" />
        <stop offset="100%" stop-color="var(--jade)" stop-opacity="0.01" />
      </linearGradient>
    </defs>
  `;

  // Horizontal grid + Y labels
  let gridHtml = '';
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const y = padT + plotH * (1 - frac);
    const val = maxY * frac;
    let label = '';
    if (mode === 'tokens') label = fmtTokens(val);
    else if (mode === 'cost') label = fmtMoney(val, pricing);
    else label = `${Math.round(frac * 100)}%`;

    gridHtml += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="var(--hairline-subtle)" ${i === 0 ? '' : 'stroke-dasharray="3,4"'}/>`;
    gridHtml += `<text x="${padL - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="var(--ink-muted)" class="num-tabular">${esc(label)}</text>`;
  }

  // Reference lines for Cost (avg) and HitRate (80% benchmark)
  let refLineHtml = '';
  if (mode === 'cost') {
    const activeBuckets = timeline.filter((d) => d.calls > 0);
    if (activeBuckets.length > 1) {
      const avgCost = activeBuckets.reduce((s, d) => s + d.costUsd, 0) / activeBuckets.length;
      const avgY = padT + plotH * (1 - avgCost / maxY);
      refLineHtml = `
        <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${width - padR}" y2="${avgY.toFixed(1)}" stroke="var(--amber)" stroke-width="1" stroke-dasharray="4,4" opacity="0.75"/>
        <text x="${width - padR - 2}" y="${(avgY - 5).toFixed(1)}" text-anchor="end" font-size="10" font-weight="600" fill="var(--amber)">均值 ${esc(fmtMoney(avgCost, pricing))}</text>
      `;
    }
  } else if (mode === 'hitRate') {
    const benchY = padT + plotH * (1 - 0.8);
    refLineHtml = `
      <line x1="${padL}" y1="${benchY.toFixed(1)}" x2="${width - padR}" y2="${benchY.toFixed(1)}" stroke="var(--jade)" stroke-width="1" stroke-dasharray="4,4" opacity="0.65"/>
      <text x="${width - padR - 2}" y="${(benchY - 5).toFixed(1)}" text-anchor="end" font-size="10" font-weight="600" fill="var(--jade)">80% 高效基线</text>
    `;
  }

  const maxLabels = Math.max(4, Math.floor(plotW / 68));
  const labelStep = Math.max(1, Math.ceil(n / maxLabels));

  let dataHtml = '';
  let xLabelsHtml = '';
  let targetsHtml = '';
  const splinePts = [];

  timeline.forEach((d, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const x = cx - barW / 2;

    if (mode === 'tokens') {
      const hCache = (d.cacheReadTokens / maxY) * plotH;
      const hIn = (d.inputTokens / maxY) * plotH;
      const hOut = (d.outputTokens / maxY) * plotH;
      const yCache = padT + plotH - hCache;
      const yIn = yCache - hIn;
      const yOut = yIn - hOut;

      if (hCache > 0.5) {
        dataHtml += `<rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${hCache.toFixed(1)}" rx="2.5" fill="var(--jade)" opacity="0.82"/>`;
      }
      if (hIn > 0.5) {
        dataHtml += `<rect x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hIn.toFixed(1)}" rx="2" fill="var(--cobalt)" opacity="0.9"/>`;
      }
      if (hOut > 0.5) {
        dataHtml += `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOut.toFixed(1)}" rx="2" fill="var(--iris)" opacity="0.92"/>`;
      }
    } else if (mode === 'cost') {
      const y = padT + plotH - (d.costUsd / maxY) * plotH;
      splinePts.push({ x: cx, y, active: d.calls > 0 });
    } else {
      if (d.calls > 0) {
        const y = padT + plotH - d.cacheHitRate * plotH;
        splinePts.push({ x: cx, y, ratio: d.cacheHitRate });
      }
    }

    if (idx % labelStep === 0 || idx === n - 1) {
      xLabelsHtml += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)" class="num-tabular">${esc(d.label)}</text>`;
    }

    targetsHtml += `
      <rect class="chart-hit-target" data-idx="${idx}"
        x="${(padL + idx * slotW).toFixed(1)}" y="${padT}"
        width="${slotW.toFixed(1)}" height="${plotH}"
        fill="transparent" style="cursor:${clickable ? 'pointer' : 'crosshair'}"/>
    `;
  });

  if (mode === 'cost' && splinePts.length > 0) {
    const lineD = buildSmoothPath(splinePts);
    const first = splinePts[0];
    const last = splinePts[splinePts.length - 1];
    const baselineY = padT + plotH;
    const areaD = `${lineD} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
    dataHtml += `<path d="${areaD}" fill="url(#costAreaGrad)"/>`;
    dataHtml += `<path d="${lineD}" fill="none" stroke="var(--cobalt)" stroke-width="2.2" stroke-linecap="round"/>`;
    for (const pt of splinePts) {
      if (pt.active) {
        dataHtml += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.2" fill="var(--surface-card)" stroke="var(--cobalt)" stroke-width="2"/>`;
      }
    }
  } else if (mode === 'hitRate' && splinePts.length > 0) {
    const lineD = buildSmoothPath(splinePts);
    const first = splinePts[0];
    const last = splinePts[splinePts.length - 1];
    const baselineY = padT + plotH;
    if (splinePts.length > 1) {
      const areaD = `${lineD} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
      dataHtml += `<path d="${areaD}" fill="url(#hitAreaGrad)"/>`;
      dataHtml += `<path d="${lineD}" fill="none" stroke="var(--jade)" stroke-width="2.2" stroke-linecap="round"/>`;
    }
    for (const pt of splinePts) {
      dataHtml += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.5" fill="var(--surface-card)" stroke="${hitColor(pt.ratio)}" stroke-width="2.2"/>`;
    }
  }

  return `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      ${defs}
      ${gridHtml}
      ${refLineHtml}
      <rect id="chart-hover-band" x="0" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" rx="4" fill="var(--surface-hover)" opacity="0" pointer-events="none"/>
      ${dataHtml}
      ${xLabelsHtml}
      ${targetsHtml}
    </svg>
  `;
}

// True 1:1 Step Progression Chart inside Conversation Drawer (Context bars + Cache Hit line overlay)
function buildConversationStepChart(steps, containerWidth) {
  if (!steps || steps.length === 0) return '';
  const width = Math.max(320, Math.round(containerWidth || 720));
  const height = 186;
  const padL = 50;
  const padR = 40;
  const padT = 16;
  const padB = 26;
  const plotW = Math.max(100, width - padL - padR);
  const plotH = height - padT - padB;

  const maxCtx = Math.max(...steps.map((s) => s.contextTokens + s.outputTokens), 1) * 1.08;
  const slotW = plotW / Math.max(steps.length, 1);
  const barW = Math.max(3, Math.min(20, slotW * 0.64));

  let html = '';
  for (let i = 0; i <= 3; i++) {
    const frac = i / 3;
    const y = padT + plotH * (1 - frac);
    html += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="var(--hairline-subtle)" ${i === 0 ? '' : 'stroke-dasharray="3,4"'}/>`;
    html += `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--ink-muted)" class="num-tabular">${fmtTokens(maxCtx * frac)}</text>`;
    html += `<text x="${width - padR + 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" font-size="10" fill="var(--jade)" opacity="0.85" class="num-tabular">${Math.round(frac * 100)}%</text>`;
  }

  const maxLabels = Math.max(5, Math.floor(plotW / 54));
  const labelStep = Math.max(1, Math.ceil(steps.length / maxLabels));
  const hitPts = [];

  steps.forEach((s, i) => {
    const cx = padL + i * slotW + slotW / 2;
    const x = cx - barW / 2;
    const hCache = (s.cacheReadTokens / maxCtx) * plotH;
    const hIn = (s.inputTokens / maxCtx) * plotH;
    const hOut = (s.outputTokens / maxCtx) * plotH;
    const yCache = padT + plotH - hCache;
    const yIn = yCache - hIn;
    const yOut = yIn - hOut;

    if (s.stepType === 'CHECKPOINT') {
      html += `<rect x="${(padL + i * slotW).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" fill="var(--amber-soft)" opacity="0.6"/>`;
    }
    if (hCache > 0.5) html += `<rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${hCache.toFixed(1)}" rx="2" fill="var(--jade)" opacity="0.72"/>`;
    if (hIn > 0.5) html += `<rect x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hIn.toFixed(1)}" rx="1.5" fill="var(--cobalt)" opacity="0.88"/>`;
    if (hOut > 0.5) html += `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOut.toFixed(1)}" rx="1.5" fill="var(--iris)" opacity="0.9"/>`;

    const hitY = padT + plotH * (1 - s.cacheHitRate);
    hitPts.push({ x: cx, y: hitY });

    if (i % labelStep === 0 || i === steps.length - 1) {
      html += `<text x="${cx.toFixed(1)}" y="${height - 7}" text-anchor="middle" font-size="10" fill="var(--ink-muted)" class="num-tabular">#${s.stepIndex}</text>`;
    }
  });

  if (hitPts.length > 1) {
    html += `<path d="${buildSmoothPath(hitPts)}" fill="none" stroke="var(--amber)" stroke-width="1.8" stroke-dasharray="3,2.5" opacity="0.9"/>`;
  }

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${html}</svg>`;
}

// 7-Day Quick Day Switcher Strip (shown on overview, models, conversations)
function renderRecentDaysStrip(data) {
  const days = data?.recentDays;
  if (!Array.isArray(days) || days.length === 0) return '';

  const p = data.pricing;
  const todayKey = getTodayKeyFromData(data);
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const selectedDay = getSelectedSingleDate(state.filters, data);
  const inRecent7 = selectedDay ? days.some((d) => d.date === selectedDay) : false;

  const total7Cost = days.reduce((s, d) => s + (d.costUsd || 0), 0);
  const total7Calls = days.reduce((s, d) => s + (d.calls || 0), 0);
  const maxDayCost = Math.max(...days.map((d) => d.costUsd || 0), 0.0001);

  const prevDate = selectedDay ? shiftDateKey(selectedDay, -1) : null;
  const nextDate = selectedDay ? shiftDateKey(selectedDay, 1) : null;
  const nextDisabled = !selectedDay || selectedDay >= todayKey;

  const multiLabelMap = { '7d': '7天', '30d': '30天', '90d': '90天', all: '全部' };
  const backLabel = multiLabelMap[state.lastMultiRange] || '7天';

  return `
    <div class="day-strip">
      <div class="day-strip-head">
        <div class="day-strip-title-group">
          <span class="day-strip-title">近 7 天按日查看</span>
          ${
            selectedDay
              ? `<span class="pill pill-cobalt num-tabular">${esc(formatFullDateLabel(selectedDay))}${selectedDay === todayKey ? ' · 今天' : selectedDay === yesterdayKey ? ' · 昨天' : ''}</span>`
              : `<span class="day-strip-sub">点击任意日期，切换总览 / 模型 / 会话至该日 24 小时明细</span>`
          }
        </div>
        <div class="day-strip-actions">
          ${
            selectedDay
              ? `
                <button class="btn btn-sm" data-step-day="${esc(prevDate)}" title="查看前一天 (${esc(prevDate)})">‹ 前一天</button>
                <button class="btn btn-sm" data-step-day="${esc(nextDate)}" ${nextDisabled ? 'disabled' : ''} title="${nextDisabled ? '已是今天' : `查看后一天 (${esc(nextDate)})`}">后一天 ›</button>
                ${
                  !inRecent7 || state.lastMultiRange !== '7d'
                    ? `<button class="btn btn-ghost btn-sm" data-back-range="${esc(state.lastMultiRange)}">返回${backLabel}汇总</button>`
                    : `<button class="btn btn-ghost btn-sm" data-select-7d="1">返回7天汇总</button>`
                }
              `
              : ''
          }
        </div>
      </div>

      <div class="day-strip-grid num-tabular">
        <button class="day-pill day-pill-summary ${state.filters.range === '7d' ? 'active' : ''}" data-select-7d="1" title="查看近 7 天汇总与每日明细">
          <div class="day-pill-top">
            <span class="day-pill-date">7天汇总</span>
            <span class="day-pill-tag">近7日</span>
          </div>
          <div class="day-pill-cost">${fmtMoney(total7Cost, p)}</div>
          <div class="day-pill-meta">${fmtExact(total7Calls)} 次调用</div>
          <div class="day-pill-bar"><span style="width:100%;background:var(--iris)"></span></div>
        </button>

        ${days
          .map((d) => {
            const isActive = selectedDay === d.date;
            const isEmpty = d.calls === 0;
            const barPct = d.costUsd > 0 ? Math.max(4, (d.costUsd / maxDayCost) * 100) : 0;
            const tag = formatDayTag(d, yesterdayKey);
            return `
              <button class="day-pill ${isActive ? 'active' : ''} ${isEmpty ? 'empty' : ''}" data-select-day="${esc(d.date)}" title="点击查看 ${esc(formatFullDateLabel(d.date))} 详情">
                <div class="day-pill-top">
                  <span class="day-pill-date">${esc(d.label)}</span>
                  <span class="day-pill-tag ${d.isToday ? 'is-today' : ''}">${esc(tag)}</span>
                </div>
                <div class="day-pill-cost">${isEmpty ? '无活动' : fmtMoney(d.costUsd, p)}</div>
                <div class="day-pill-meta">${isEmpty ? '0 次调用' : `${fmtTokens(d.totalTokens)} · ${fmtPct(d.cacheHitRate, 0)}`}</div>
                <div class="day-pill-bar"><span style="width:${barPct.toFixed(1)}%;background:${isEmpty ? 'transparent' : hitColor(d.cacheHitRate)}"></span></div>
              </button>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

// 7-Day Daily Breakdown Table (shown on Overview when range === '7d')
function renderDailyBreakdownTable(data) {
  const days = data?.recentDays;
  if (!Array.isArray(days) || days.length === 0) return '';

  const p = data.pricing;
  const todayKey = getTodayKeyFromData(data);
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const ordered = [...days].reverse();

  const totalInput = days.reduce((s, d) => s + (d.inputTokens || 0), 0);
  const totalCache = days.reduce((s, d) => s + (d.cacheReadTokens || 0), 0);
  const totalOutput = days.reduce((s, d) => s + (d.outputTokens || 0), 0);
  const totalPrompt = totalInput + totalCache;
  const totalHitRate = totalPrompt > 0 ? totalCache / totalPrompt : 0;
  const totalCalls = days.reduce((s, d) => s + (d.calls || 0), 0);
  const totalCost = days.reduce((s, d) => s + (d.costUsd || 0), 0);
  const totalSavings = days.reduce((s, d) => s + (d.cacheSavingsUsd || 0), 0);

  return `
    <div class="card daily-table-card">
      <div class="section-head">
        <div>
          <div class="section-title">近 7 天每日明细</div>
          <div class="section-hint">按日期倒序展示每天的 Token 分布、缓存命中率与消费 · 点击任意行下钻至当日 24 小时详情</div>
        </div>
      </div>

      <div class="table-wrap">
        <table class="num-tabular">
          <thead>
            <tr>
              <th>日期</th>
              <th class="num">会话</th>
              <th class="num">调用</th>
              <th class="num">未命中输入</th>
              <th class="num">缓存读取</th>
              <th class="num">输出</th>
              <th class="num">缓存命中率</th>
              <th class="num">预估消费</th>
              <th class="num">缓存节省</th>
            </tr>
          </thead>
          <tbody>
            ${ordered
              .map((d) => {
                const tag = formatDayTag(d, yesterdayKey);
                const isEmpty = d.calls === 0;
                return `
                  <tr class="clickable ${isEmpty ? 'row-muted' : ''}" data-select-day="${esc(d.date)}">
                    <td>
                      <div style="display:flex;align-items:center;gap:8px">
                        <span class="mono" style="font-weight:600">${esc(d.date)}</span>
                        <span class="pill ${d.isToday ? 'pill-cobalt' : 'pill-neutral'}" style="padding:1px 7px;font-size:10.5px">${esc(tag)}</span>
                      </div>
                    </td>
                    <td class="num">${isEmpty ? '—' : fmtExact(d.conversations)}</td>
                    <td class="num">${isEmpty ? '—' : fmtExact(d.calls)}</td>
                    <td class="num">${isEmpty ? '—' : fmtTokens(d.inputTokens)}</td>
                    <td class="num" style="color:${isEmpty ? 'var(--ink-muted)' : 'var(--jade)'}">${isEmpty ? '—' : fmtTokens(d.cacheReadTokens)}</td>
                    <td class="num" style="color:${isEmpty ? 'var(--ink-muted)' : 'var(--iris)'}">${isEmpty ? '—' : fmtTokens(d.outputTokens)}</td>
                    <td class="num">
                      ${
                        isEmpty
                          ? '<span class="muted">—</span>'
                          : `<span class="hit-inline">
                              <span class="hit-bar"><span style="width:${(d.cacheHitRate * 100).toFixed(1)}%;background:${hitColor(d.cacheHitRate)}"></span></span>
                              <span style="color:${hitColor(d.cacheHitRate)};font-weight:650">${fmtPct(d.cacheHitRate)}</span>
                            </span>`
                      }
                    </td>
                    <td class="num" style="font-weight:650">${isEmpty ? '—' : fmtMoney(d.costUsd, p)}</td>
                    <td class="num" style="color:${isEmpty ? 'var(--ink-muted)' : 'var(--jade)'}">${isEmpty ? '—' : fmtMoney(d.cacheSavingsUsd, p)}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
          <tfoot>
            <tr class="daily-summary-row">
              <td>7天合计</td>
              <td class="num">${fmtExact(data.summary.conversations)}</td>
              <td class="num">${fmtExact(totalCalls)}</td>
              <td class="num">${fmtTokens(totalInput)}</td>
              <td class="num" style="color:var(--jade)">${fmtTokens(totalCache)}</td>
              <td class="num" style="color:var(--iris)">${fmtTokens(totalOutput)}</td>
              <td class="num" style="color:${hitColor(totalHitRate)};font-weight:650">${fmtPct(totalHitRate)}</td>
              <td class="num" style="font-weight:700">${fmtMoney(totalCost, p)}</td>
              <td class="num" style="color:var(--jade);font-weight:650">${fmtMoney(totalSavings, p)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  `;
}

// Overview View
function renderOverview(data) {
  const s = data.summary;
  const p = data.pricing;
  const todayKey = getTodayKeyFromData(data);
  const selectedDay = getSelectedSingleDate(state.filters, data);
  const isDailyChart = data.filters.granularity === 'day';
  const chartTitle = selectedDay
    ? `${selectedDay === todayKey ? '今日' : formatFullDateLabel(selectedDay)} 每小时用量趋势`
    : '每日用量与效率趋势';
  const chartHint = isDailyChart
    ? '悬停查看精确指标 · 点击任意日期下钻查看该日 24 小时详情'
    : '悬停任意小时查看精确 Token 分布、缓存命中率与预估消费';

  const totalCost = Math.max(s.totalCostUsd, 1e-9);
  const pctInCost = (s.uncachedInputCostUsd / totalCost) * 100;
  const pctCacheCost = (s.cacheReadCostUsd / totalCost) * 100;
  const pctOutCost = (s.outputCostUsd / totalCost) * 100;
  const savingsPct = s.noCacheCostUsd > 0 ? (s.cacheSavingsUsd / s.noCacheCostUsd) * 100 : 0;

  const avgCostPerCall = s.calls > 0 ? s.totalCostUsd / s.calls : 0;
  const avgPromptPerCall = s.calls > 0 ? s.totalPromptTokens / s.calls : 0;

  const topModelsHtml = data.byModel.length
    ? data.byModel
        .slice(0, 7)
        .map((m) => {
          const share = m.costShare * 100;
          return `
            <div class="rank-row" data-quick-model="${esc(m.family)}" title="点击按 ${esc(m.displayName)} 筛选">
              <div class="rank-top">
                <div class="rank-name-wrap">
                  <span class="provider-dot" style="background:${providerDotColor(m.family)}"></span>
                  <span class="rank-name">${esc(m.displayName)}</span>
                </div>
                <div class="rank-right num-tabular">
                  <span class="pill ${hitPillClass(m.cacheHitRate)}">${fmtPct(m.cacheHitRate)}</span>
                  <span class="rank-cost">${fmtMoney(m.costUsd, p)}</span>
                </div>
              </div>
              <div class="rank-track">
                <div class="rank-fill" style="width:${Math.max(2, share).toFixed(1)}%;background:${providerDotColor(m.family)}"></div>
              </div>
              <div class="rank-meta num-tabular">
                <span>${fmtTokens(m.totalTokens)} tokens · ${fmtExact(m.calls)} 次调用 · 占比 ${share.toFixed(1)}%</span>
                <span style="color:var(--jade)">省 ${fmtMoney(m.cacheSavingsUsd, p)}</span>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="empty-state">暂无模型调用记录</div>';

  const maxWsCost = Math.max(...data.byWorkspace.map((w) => w.costUsd), 0.0001);
  const topWsHtml = data.byWorkspace.length
    ? data.byWorkspace
        .slice(0, 7)
        .map((w) => {
          const barPct = (w.costUsd / maxWsCost) * 100;
          return `
            <div class="rank-row" data-quick-workspace="${esc(w.workspace)}" title="点击按工作区 ${esc(w.workspace)} 筛选">
              <div class="rank-top">
                <div class="rank-name-wrap">
                  <span class="provider-dot" style="background:var(--iris)"></span>
                  <span class="rank-name">${esc(w.workspace)}</span>
                </div>
                <div class="rank-right num-tabular">
                  <span class="pill ${hitPillClass(w.cacheHitRate)}">${fmtPct(w.cacheHitRate)}</span>
                  <span class="rank-cost">${fmtMoney(w.costUsd, p)}</span>
                </div>
              </div>
              <div class="rank-track">
                <div class="rank-fill" style="width:${Math.max(2, barPct).toFixed(1)}%;background:var(--iris)"></div>
              </div>
              <div class="rank-meta num-tabular">
                <span>${w.conversations} 个会话 · ${fmtExact(w.calls)} 次调用 · ${fmtTokens(w.totalTokens)} tokens</span>
                <span style="color:var(--jade)">省 ${fmtMoney(w.cacheSavingsUsd, p)}</span>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="empty-state">暂无工作区数据</div>';

  return `
    <!-- Signature Telemetry Hero -->
    <div class="card hero-card">
      <div class="hero-main">
        <div class="hero-left">
          <div>
            <div class="eyebrow">
              <span>预估 API 等效消费</span>
              <span class="pill pill-neutral">${p.currency}${p.regionMultiplier > 1 ? ' · 区域 1.1x' : ' · Global'}</span>
            </div>
            <div class="hero-spend-row">
              <div class="hero-figure num-tabular">${fmtMoney(s.totalCostUsd, p)}</div>
              <span class="savings-callout num-tabular">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 18 13.5 8.5 8.5 13.5 1 6"/><polyline points="17 18 23 18 23 12"/></svg>
                缓存已省 ${fmtMoney(s.cacheSavingsUsd, p)} (-${savingsPct.toFixed(1)}%)
              </span>
            </div>
          </div>

          <div class="cost-ribbon-wrap">
            <div class="cost-ribbon" title="消费构成：未命中输入 / 缓存读取 / 输出">
              <span style="width:${Math.max(pctInCost, s.uncachedInputCostUsd > 0 ? 1.5 : 0).toFixed(1)}%;background:var(--cobalt)"></span>
              <span style="width:${Math.max(pctCacheCost, s.cacheReadCostUsd > 0 ? 1.5 : 0).toFixed(1)}%;background:var(--jade)"></span>
              <span style="width:${Math.max(pctOutCost, s.outputCostUsd > 0 ? 1.5 : 0).toFixed(1)}%;background:var(--iris)"></span>
            </div>
            <div class="cost-breakdown-row num-tabular">
              <span class="dot-metric"><i style="background:var(--cobalt)"></i>新输入 <strong>${fmtMoney(s.uncachedInputCostUsd, p)}</strong> <span class="muted">(${pctInCost.toFixed(0)}%)</span></span>
              <span class="dot-metric"><i style="background:var(--jade)"></i>缓存读取 <strong>${fmtMoney(s.cacheReadCostUsd, p)}</strong> <span class="muted">(${pctCacheCost.toFixed(0)}%)</span></span>
              <span class="dot-metric"><i style="background:var(--iris)"></i>输出含思考 <strong>${fmtMoney(s.outputCostUsd, p)}</strong> <span class="muted">(${pctOutCost.toFixed(0)}%)</span></span>
            </div>
          </div>
        </div>

        <div class="hero-right">
          ${buildCacheGaugeSvg(s.cacheHitRate)}
          <div class="gauge-stats num-tabular">
            <div class="eyebrow" style="margin-bottom:2px">Prompt 缓存效率</div>
            <div class="gauge-stat-row">
              <span class="gauge-stat-label">缓存命中读取</span>
              <span class="gauge-stat-val" style="color:var(--jade)">${fmtTokens(s.cacheReadTokens)}</span>
            </div>
            <div class="gauge-stat-row">
              <span class="gauge-stat-label">未命中新输入</span>
              <span class="gauge-stat-val" style="color:var(--cobalt)">${fmtTokens(s.inputTokens)}</span>
            </div>
            <div class="gauge-stat-row">
              <span class="gauge-stat-label">无缓存原价</span>
              <span class="gauge-stat-val muted" style="text-decoration:line-through">${fmtMoney(s.noCacheCostUsd, p)}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="hero-strip num-tabular">
        <div class="strip-cell">
          <span class="strip-label">总 Token 吞吐</span>
          <span class="strip-value">${fmtTokens(s.totalTokens)}</span>
          <span class="strip-note">输出 ${fmtTokens(s.outputTokens)}</span>
        </div>
        <div class="strip-cell">
          <span class="strip-label">模型调用次数</span>
          <span class="strip-value">${fmtExact(s.calls)}</span>
          <span class="strip-note">${s.checkpointCalls > 0 ? `含 ${s.checkpointCalls} 次上下文压缩` : '全部为常规推理'}</span>
        </div>
        <div class="strip-cell">
          <span class="strip-label">活跃会话数</span>
          <span class="strip-value">${fmtExact(s.conversations)}</span>
          <span class="strip-note">${s.subagentConversations > 0 ? `含 ${s.subagentConversations} 个子代理` : '均为主会话'}</span>
        </div>
        <div class="strip-cell">
          <span class="strip-label">单次调用均值</span>
          <span class="strip-value">${fmtMoney(avgCostPerCall, p)}</span>
          <span class="strip-note">平均上下文 ${fmtTokens(avgPromptPerCall)}</span>
        </div>
      </div>
    </div>

    <!-- True-scale Trend Chart -->
    <div class="card chart-card">
      <div class="section-head">
        <div>
          <div class="section-title">${esc(chartTitle)}</div>
          <div class="section-hint">${esc(chartHint)}</div>
        </div>
        <div class="segmented">
          <button class="seg-btn ${state.chartMode === 'tokens' ? 'active' : ''}" data-chart-mode="tokens">Token 构成</button>
          <button class="seg-btn ${state.chartMode === 'cost' ? 'active' : ''}" data-chart-mode="cost">消费曲线</button>
          <button class="seg-btn ${state.chartMode === 'hitRate' ? 'active' : ''}" data-chart-mode="hitRate">命中率曲线</button>
        </div>
      </div>
      <div class="chart-stage" id="main-chart-stage">
        ${buildTrendChartSvg(data.timeline, state.chartMode, p, state.chartWidth, isDailyChart)}
      </div>
      <div class="chart-legend">
        <div class="legend-group">
          ${
            state.chartMode === 'tokens'
              ? `
                <span class="legend-item"><i class="legend-swatch" style="background:var(--jade)"></i>缓存读取 (Cache Read)</span>
                <span class="legend-item"><i class="legend-swatch" style="background:var(--cobalt)"></i>未命中输入 (Uncached Input)</span>
                <span class="legend-item"><i class="legend-swatch" style="background:var(--iris)"></i>输出含思考 (Output)</span>
              `
              : state.chartMode === 'cost'
                ? `
                  <span class="legend-item"><i class="legend-swatch" style="background:var(--cobalt)"></i>时段预估消费 (${p.currency})</span>
                  <span class="legend-item"><i class="legend-swatch" style="background:var(--amber)"></i>活跃时段日均参考线</span>
                `
                : `
                  <span class="legend-item"><i class="legend-swatch" style="background:var(--jade)"></i>缓存命中率 = Cache Read ÷ (Input + Cache Read)</span>
                `
          }
        </div>
        <span class="muted">${data.timeline.filter((d) => d.calls > 0).length} 个活跃时段</span>
      </div>
    </div>

    ${state.filters.range === '7d' ? renderDailyBreakdownTable(data) : ''}

    <!-- Lower Two-Column Breakdown -->
    <div class="two-col">
      <div class="card">
        <div class="section-head">
          <div>
            <div class="section-title">模型分布</div>
            <div class="section-hint">点击任意模型快速筛选</div>
          </div>
          <button class="btn btn-ghost" data-nav-tab="models">全部模型 →</button>
        </div>
        <div class="rank-list">${topModelsHtml}</div>
      </div>

      <div class="card">
        <div class="section-head">
          <div>
            <div class="section-title">工作区消费</div>
            <div class="section-hint">点击任意工作区快速筛选</div>
          </div>
          <button class="btn btn-ghost" data-nav-tab="conversations">查看会话 →</button>
        </div>
        <div class="rank-list">${topWsHtml}</div>
      </div>
    </div>
  `;
}

// Subscription Quota View
function renderQuota(data) {
  const q = data.quota;
  const p = data.pricing;
  if (!q) {
    return `<div class="card empty-state">未获取到订阅额度数据，请点击右上角刷新重试</div>`;
  }

  const s = q.summary;
  const cfg = q.config;
  const cyc = q.cycle;
  const draft = state.quotaDraft || {
    label: cfg.label,
    resetMode: cfg.resetMode,
    autoDetectQuotaReset: cfg.autoDetectQuotaReset,
    includeSubagents: cfg.includeSubagents,
    budgetType: cfg.budgetType,
    budgetValue: 0,
    cycleStartLocal: toDatetimeLocalValue(cfg.cycleStartAt),
  };

  const totalTok = Math.max(s.totalTokens, 1);
  const wCache = (s.cacheReadTokens / totalTok) * 100;
  const wIn = (s.inputTokens / totalTok) * 100;
  const wOut = (s.outputTokens / totalTok) * 100;

  const isFamily = state.quotaModelView === 'family';
  const metricKey = state.quotaShareMetric;
  const modelList = [...(isFamily ? q.byModel : q.byModelVariant)].sort(
    (a, b) => (Number(b[metricKey]) || 0) - (Number(a[metricKey]) || 0)
  );

  const metricMeta = {
    costShare: { label: '按等效消费占比', sub: '反映重模型（Neon / Opus 等）对额度的实际权重' },
    tokenShare: { label: '按总 Token 占比', sub: '含缓存读取在内的总吞吐占比' },
    billedTokenShare: { label: '按新输入+输出占比', sub: '排除低成本缓存读取，聚焦新增计算量' },
    callShare: { label: '按调用次数占比', sub: '按模型请求步数统计占比' },
  }[metricKey];

  let budgetHtml = '';
  if (cfg.budgetType !== 'none' && cfg.budgetValue > 0 && cyc.budgetUsageRatio !== null) {
    const pct = Math.min(100, cyc.budgetUsageRatio * 100);
    const over = cyc.budgetUsageRatio >= 1;
    const warn = cyc.budgetUsageRatio >= 0.8;
    const barColor = over ? 'var(--rose)' : warn ? 'var(--amber)' : 'var(--cobalt)';
    const usedLabel = cfg.budgetType === 'tokens' ? fmtTokens(s.totalTokens) : fmtMoney(s.totalCostUsd, p);
    const maxLabel = cfg.budgetType === 'tokens' ? fmtTokens(cfg.budgetValue) : fmtMoney(cfg.budgetValue, p);
    budgetHtml = `
      <div class="quota-budget-row num-tabular">
        <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px">
          <span style="font-weight:600;color:var(--ink-primary)">参考额度进度</span>
          <span>
            <strong style="color:${barColor}">${(cyc.budgetUsageRatio * 100).toFixed(1)}%</strong>
            <span class="muted">（${usedLabel} / ${maxLabel}）</span>
          </span>
        </div>
        <div class="rank-track" style="height:7px">
          <div class="rank-fill" style="width:${pct.toFixed(1)}%;background:${barColor}"></div>
        </div>
      </div>
    `;
  }

  const activeEv = q.activeCountdownEvent;
  const recentModelEvents = (q.detectedEvents || []).filter((e) => e.scope === 'model');
  const recentAllEvents = q.detectedEvents || [];
  const detectHtml = activeEv
    ? `
      <div class="quota-detect-strip alert">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="pill pill-amber">检测到 429 模型限额</span>
          <span>日志记录于 ${fmtTimeShort(activeEv.eventAt)} 触发额度上限，预计 <strong>${fmtTimeShort(activeEv.resetAt)}</strong> 自动重置（${esc(activeEv.durationText)}）</span>
        </div>
        <button class="btn" data-align-reset="${esc(activeEv.resetAt)}" ${state.quotaBusy ? 'disabled' : ''}>按该时间对齐</button>
      </div>
    `
    : `
      <div class="quota-detect-strip">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="pill ${cfg.autoDetectQuotaReset ? 'pill-jade' : 'pill-neutral'}">${cfg.autoDetectQuotaReset ? '429 日志监测已开启' : '429 日志监测已关闭'}</span>
          <span>Antigravity 不在本地保存官方剩余百分比，但触发 429 限额时可自动解析重置时间点；平时可随时手动重置或使用定时周期。</span>
        </div>
        ${
          recentAllEvents.length > 0
            ? `<button class="btn btn-ghost" id="btn-toggle-quota-events">${state.quotaShowEvents ? '收起日志记录' : `查看 ${recentAllEvents.length} 条历史 429 记录`}</button>`
            : ''
        }
      </div>
    `;

  const eventsListHtml = state.quotaShowEvents && recentAllEvents.length > 0
    ? `
      <div style="padding:12px 22px;border-top:1px solid var(--hairline-subtle);background:var(--surface-card)">
        <div style="font-size:11.5px;font-weight:600;color:var(--ink-secondary);margin-bottom:8px">本地日志中扫描到的最近限额重置记录（${recentModelEvents.length} 条模型限额 / ${recentAllEvents.length - recentModelEvents.length} 条生图限额）</div>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${recentAllEvents
            .map(
              (ev) => `
              <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;padding:7px 10px;border-radius:8px;background:var(--surface-well)">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span class="pill ${ev.scope === 'model' ? 'pill-cobalt' : 'pill-neutral'}">${ev.scope === 'model' ? '模型额度' : '生图额度'}</span>
                  <span class="mono muted">${fmtTimeShort(ev.eventAt)}</span>
                  <span>${ev.resetAt ? `预计重置于 <strong>${fmtTimeShort(ev.resetAt)}</strong> (${esc(ev.durationText)})` : esc(ev.message.slice(0, 72))}</span>
                </div>
                ${
                  ev.resetAt
                    ? `<button class="quick-time-btn" data-align-reset="${esc(ev.resetAt)}">设为统计起点</button>`
                    : ''
                }
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `
    : '';

  const settingsPanelHtml = state.quotaShowSettings
    ? `
      <div class="card quota-settings-panel">
        <div class="section-head">
          <div>
            <div class="section-title">订阅周期设置与起点校准</div>
            <div class="section-hint">调整后即时生效；修改起点不会产生额外归档，想保留本轮请直接点「重置额度」</div>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-ghost" id="btn-cancel-quota-cfg">取消</button>
            <button class="btn btn-primary" id="btn-save-quota-cfg" ${state.quotaBusy ? 'disabled' : ''}>${state.quotaBusy ? '保存中…' : '应用设置'}</button>
          </div>
        </div>

        <div class="quota-form-grid">
          <div class="field">
            <label>周期名称</label>
            <input type="text" id="q-label" value="${esc(draft.label)}" placeholder="例如：AI Pro 5小时周期"/>
          </div>

          <div class="field">
            <label>重置方式 / 定时周期</label>
            <select id="q-reset-mode">
              <option value="manual" ${draft.resetMode === 'manual' ? 'selected' : ''}>手动重置（仅点击时清零）</option>
              <option value="5h" ${draft.resetMode === '5h' ? 'selected' : ''}>每 5 小时自动重置（AI Pro/Ultra 窗口）</option>
              <option value="24h" ${draft.resetMode === '24h' ? 'selected' : ''}>每 24 小时自动重置</option>
              <option value="7d" ${draft.resetMode === '7d' ? 'selected' : ''}>每周（7 天）自动重置</option>
              <option value="30d" ${draft.resetMode === '30d' ? 'selected' : ''}>每月（30 天）自动重置</option>
            </select>
          </div>

          <div class="field">
            <label>校准当前周期起点</label>
            <input type="datetime-local" id="q-start-local" value="${esc(draft.cycleStartLocal)}"/>
            <div class="quick-time-row">
              <button class="quick-time-btn" data-quick-start="now">此刻</button>
              <button class="quick-time-btn" data-quick-start="5h">5小时前</button>
              <button class="quick-time-btn" data-quick-start="today">今天 00:00</button>
              <button class="quick-time-btn" data-quick-start="week">本周一</button>
            </div>
          </div>

          <div class="field">
            <label>参考额度上限（可选）</label>
            <div style="display:flex;gap:6px">
              <select id="q-budget-type" style="flex:1">
                <option value="none" ${draft.budgetType === 'none' ? 'selected' : ''}>不设上限</option>
                <option value="tokens" ${draft.budgetType === 'tokens' ? 'selected' : ''}>按总 Token (M)</option>
                <option value="costUsd" ${draft.budgetType === 'costUsd' ? 'selected' : ''}>按等效消费 (USD)</option>
              </select>
              ${
                draft.budgetType !== 'none'
                  ? `<input type="number" step="1" min="0" id="q-budget-val" value="${draft.budgetValue}" style="width:92px" placeholder="${draft.budgetType === 'tokens' ? '如 100' : '如 20'}"/>`
                  : ''
              }
            </div>
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:14px">
          <label class="toggle-chip">
            <input type="checkbox" id="q-auto-429" ${draft.autoDetectQuotaReset ? 'checked' : ''}/>
            <span>自动跟随 429 模型额度重置时间</span>
          </label>
          <label class="toggle-chip">
            <input type="checkbox" id="q-include-subagents" ${draft.includeSubagents ? 'checked' : ''}/>
            <span>统计计入子代理 (Subagent) 消耗</span>
          </label>
        </div>
      </div>
    `
    : '';

  return `
    <!-- Quota Cycle Hero -->
    <div class="card quota-hero">
      <div class="quota-hero-head">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-size:15.5px;font-weight:650;letter-spacing:-0.015em">${esc(cfg.label)}</span>
            <span class="pill ${cfg.resetMode === 'manual' ? 'pill-neutral' : 'pill-cobalt'}">${resetModeLabel(cfg.resetMode)}</span>
            ${!cfg.includeSubagents ? '<span class="tag">不含子代理</span>' : ''}
          </div>
          <div class="quota-cycle-meta num-tabular">
            <span>起点：<strong>${fmtTimeShort(cyc.startAt)}</strong></span>
            <span>·</span>
            <span>已累计运行 <strong>${fmtDuration(cyc.elapsedMs)}</strong></span>
            ${
              cyc.nextAutoResetAt
                ? `<span>·</span><span style="color:var(--cobalt)">距下次自动重置 <strong>${fmtDuration(cyc.remainingMs)}</strong>（${fmtTimeShort(cyc.nextAutoResetAt)}）</span>`
                : ''
            }
          </div>
        </div>

        <div class="quota-actions">
          <button class="btn" id="btn-toggle-quota-settings">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            ${state.quotaShowSettings ? '收起设置' : '周期设置'}
          </button>
          <button class="btn btn-reset-quota" id="btn-open-quota-reset" ${state.quotaBusy ? 'disabled' : ''}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
            重置额度
          </button>
        </div>
      </div>

      ${
        state.quotaConfirmReset
          ? `
            <div class="reset-confirm-bar">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:1">
                <strong style="color:var(--rose)">确认立即重置额度统计？</strong>
                <input type="text" id="q-reset-note" value="${esc(state.quotaResetNote)}" placeholder="可选备注（如：Pro 5h 触顶归档）" style="width:220px;background:var(--surface-card)"/>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <button class="btn btn-primary" id="btn-confirm-reset-archive" ${state.quotaBusy ? 'disabled' : ''}>归档并清零</button>
                <button class="btn" id="btn-confirm-reset-plain" ${state.quotaBusy ? 'disabled' : ''}>仅清零</button>
                <button class="btn btn-ghost" id="btn-cancel-reset">取消</button>
              </div>
            </div>
          `
          : ''
      }

      ${budgetHtml}

      <div class="quota-kpi-band num-tabular">
        <div class="quota-kpi-cell">
          <div class="eyebrow">本周期累计 Token</div>
          <div class="quota-big-num">${fmtTokens(s.totalTokens)}</div>
          <div class="cost-ribbon" title="绿=缓存读取 · 蓝=未命中新输入 · 紫=输出含思考">
            <span style="width:${wCache.toFixed(1)}%;background:var(--jade)"></span>
            <span style="width:${wIn.toFixed(1)}%;background:var(--cobalt)"></span>
            <span style="width:${wOut.toFixed(1)}%;background:var(--iris)"></span>
          </div>
          <div class="cost-breakdown-row" style="gap:10px;font-size:11.5px">
            <span class="dot-metric"><i style="background:var(--cobalt)"></i>新输入 <strong>${fmtTokens(s.inputTokens)}</strong></span>
            <span class="dot-metric"><i style="background:var(--jade)"></i>缓存 <strong>${fmtTokens(s.cacheReadTokens)}</strong></span>
            <span class="dot-metric"><i style="background:var(--iris)"></i>输出 <strong>${fmtTokens(s.outputTokens)}</strong></span>
          </div>
        </div>

        <div class="quota-kpi-cell">
          <div class="eyebrow">周期等效消耗 (${p.currency})</div>
          <div class="quota-big-num">${fmtMoney(s.totalCostUsd, p)}</div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px">
            <span class="pill pill-jade">缓存省 ${fmtMoney(s.cacheSavingsUsd, p)}</span>
            <span class="muted">无缓存原价 ${fmtMoney(s.noCacheCostUsd, p)}</span>
          </div>
          <div class="muted" style="font-size:11.5px">
            非缓存计算量（新输入+输出）：<strong style="color:var(--ink-primary)">${fmtTokens(s.billedTokens)}</strong>
          </div>
        </div>

        <div class="quota-kpi-cell">
          <div class="eyebrow">周期活跃与命中效率</div>
          <div class="quota-big-num" style="color:${s.calls > 0 ? hitColor(s.cacheHitRate) : 'var(--ink-muted)'}">
            ${s.calls > 0 ? fmtPct(s.cacheHitRate) : '0.0%'}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px">
            <span class="pill ${s.calls > 0 ? hitPillClass(s.cacheHitRate) : 'pill-neutral'}">${s.calls > 0 ? hitGradeLabel(s.cacheHitRate) : '等待新调用'}</span>
          </div>
          <div class="muted" style="font-size:11.5px">
            已累计 <strong style="color:var(--ink-primary)">${fmtExact(s.calls)}</strong> 次模型调用 · <strong style="color:var(--ink-primary)">${fmtExact(s.conversations)}</strong> 个会话
          </div>
        </div>
      </div>

      ${detectHtml}
      ${eventsListHtml}
    </div>

    ${settingsPanelHtml}

    <!-- Per-Model Share & Consumption Card -->
    <div class="card share-ribbon-card">
      <div class="section-head">
        <div>
          <div class="section-title">本周期各模型占比与消耗详情</div>
          <div class="section-hint">${esc(metricMeta.sub)}</div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <select id="q-share-metric" aria-label="占比维度">
            <option value="costShare" ${metricKey === 'costShare' ? 'selected' : ''}>按等效消费占比</option>
            <option value="tokenShare" ${metricKey === 'tokenShare' ? 'selected' : ''}>按总 Token 占比</option>
            <option value="billedTokenShare" ${metricKey === 'billedTokenShare' ? 'selected' : ''}>按新输入+输出占比</option>
            <option value="callShare" ${metricKey === 'callShare' ? 'selected' : ''}>按调用次数占比</option>
          </select>
          <div class="segmented">
            <button class="seg-btn ${isFamily ? 'active' : ''}" data-quota-model-view="family">模型系列</button>
            <button class="seg-btn ${!isFamily ? 'active' : ''}" data-quota-model-view="variant">具体档位</button>
          </div>
        </div>
      </div>

      ${
        modelList.length > 0
          ? `
            <div class="share-ribbon" title="${esc(metricMeta.label)}">
              ${modelList
                .map((m, idx) => {
                  const pct = (Number(m[metricKey]) || 0) * 100;
                  if (pct <= 0) return '';
                  return `<span style="width:${pct.toFixed(2)}%;background:${quotaModelColor(idx, m.family)}" title="${esc(m.displayName)}: ${pct.toFixed(1)}%"></span>`;
                })
                .join('')}
            </div>

            <div class="share-legend num-tabular">
              ${modelList
                .map((m, idx) => {
                  const pct = (Number(m[metricKey]) || 0) * 100;
                  return `
                    <span class="share-legend-item">
                      <i class="legend-swatch" style="background:${quotaModelColor(idx, m.family)}"></i>
                      <span>${esc(m.displayName)}</span>
                      <strong>${pct.toFixed(1)}%</strong>
                    </span>
                  `;
                })
                .join('')}
            </div>

            <div class="table-wrap">
              <table class="num-tabular">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th class="num">${esc(metricMeta.label.replace('按', ''))}</th>
                    <th class="num">调用次数</th>
                    <th class="num">总 Token</th>
                    <th class="num">新输入 / 缓存 / 输出</th>
                    <th class="num">缓存命中率</th>
                    <th class="num">等效消耗</th>
                  </tr>
                </thead>
                <tbody>
                  ${modelList
                    .map((m, idx) => {
                      const share = Number(m[metricKey]) || 0;
                      const color = quotaModelColor(idx, m.family);
                      return `
                        <tr>
                          <td>
                            <div style="display:flex;align-items:center;gap:8px">
                              <span class="provider-dot" style="background:${color}"></span>
                              <div>
                                <div style="font-weight:600">${esc(m.displayName)}</div>
                                <div class="muted mono" style="font-size:10.5px">${esc(isFamily ? m.family : m.model)}</div>
                              </div>
                            </div>
                          </td>
                          <td class="num">
                            <span class="hit-inline">
                              <span class="hit-bar" style="width:56px"><span style="width:${(share * 100).toFixed(1)}%;background:${color}"></span></span>
                              <strong style="min-width:44px;text-align:right">${fmtPct(share)}</strong>
                            </span>
                          </td>
                          <td class="num">${fmtExact(m.calls)} <span class="muted" style="font-size:11px">(${fmtPct(m.callShare, 0)})</span></td>
                          <td class="num" style="font-weight:600">${fmtTokens(m.totalTokens)}</td>
                          <td class="num" style="font-size:11.5px">
                            <span style="color:var(--cobalt)">${fmtTokens(m.inputTokens)}</span>
                            <span class="muted"> / </span>
                            <span style="color:var(--jade)">${fmtTokens(m.cacheReadTokens)}</span>
                            <span class="muted"> / </span>
                            <span style="color:var(--iris)">${fmtTokens(m.outputTokens)}</span>
                          </td>
                          <td class="num" style="color:${hitColor(m.cacheHitRate)};font-weight:650">${fmtPct(m.cacheHitRate)}</td>
                          <td class="num" style="font-weight:650">${fmtMoney(m.costUsd, p)}</td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `
          : `
            <div class="empty-state">
              本周期起点（${fmtTimeShort(cyc.startAt)}）以来暂无模型消耗，开始新对话后会自动累计显示各模型占比。
            </div>
          `
      }
    </div>

    <!-- Archived Cycle History -->
    <div class="card">
      <div class="section-head">
        <div>
          <div class="section-title">历史重置周期归档 (${(q.history || []).length})</div>
          <div class="section-hint">每次点击「重置额度」或自动重置后，上轮消耗与模型占比会自动保存在这里方便对比</div>
        </div>
        ${
          (q.history || []).length > 0
            ? `<button class="btn btn-ghost" id="btn-clear-quota-history" ${state.quotaBusy ? 'disabled' : ''}>清空归档</button>`
            : ''
        }
      </div>

      ${
        (q.history || []).length > 0
          ? `
            <div class="history-list">
              ${q.history
                .map((h) => {
                  const trig = triggerLabel(h.trigger);
                  return `
                    <div class="history-item">
                      <div class="history-top">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                          <span class="mono" style="font-weight:600;font-size:12px">${fmtTimeShort(h.startAt)} → ${fmtTimeShort(h.endAt)}</span>
                          <span class="tag">${fmtDuration(h.durationMs)}</span>
                          <span class="pill ${trig.cls}">${trig.text}</span>
                          ${h.note ? `<span class="muted" style="font-size:11.5px">· ${esc(h.note)}</span>` : ''}
                        </div>
                        <button class="btn btn-ghost" data-delete-history="${esc(h.id)}" title="删除此归档" style="padding:2px 6px;font-size:11px">✕</button>
                      </div>

                      <div class="history-metrics num-tabular">
                        <span>总 Token <strong>${fmtTokens(h.summary.totalTokens)}</strong></span>
                        <span>等效消耗 <strong>${fmtMoney(h.summary.costUsd, p)}</strong></span>
                        <span>命中率 <strong style="color:${hitColor(h.summary.cacheHitRate)}">${fmtPct(h.summary.cacheHitRate)}</strong></span>
                        <span>调用 <strong>${fmtExact(h.summary.calls)}</strong> 次</span>
                        <span>会话 <strong>${fmtExact(h.summary.conversations)}</strong> 个</span>
                      </div>

                      ${
                        h.topModels?.length
                          ? `
                            <div class="history-models num-tabular">
                              ${h.topModels
                                .map(
                                  (m, idx) => `
                                  <span class="tag" style="gap:5px">
                                    <i class="provider-dot" style="width:6px;height:6px;background:${quotaModelColor(idx, m.family)}"></i>
                                    ${esc(m.displayName)} · ${fmtPct(m.costShare)} 消费 / ${fmtTokens(m.totalTokens)}
                                  </span>
                                `
                                )
                                .join('')}
                            </div>
                          `
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
          : `<div class="empty-state" style="padding:26px 16px">暂无历史周期归档，点击上方「重置额度」后将自动记录每轮订阅周期的消耗快照。</div>`
      }
    </div>
  `;
}

// Models View
function renderModels(data) {
  const p = data.pricing;
  const isFamily = state.modelView === 'family';
  const rawRows = isFamily ? [...data.byModel] : [...data.byModelVariant];

  const { key, dir } = state.modelSort;
  rawRows.sort((a, b) => {
    const av = Number(a[key]) || 0;
    const bv = Number(b[key]) || 0;
    return dir === 'asc' ? av - bv : bv - av;
  });

  const sortArrow = (k) => (state.modelSort.key === k ? (state.modelSort.dir === 'asc' ? ' ↑' : ' ↓') : '');

  return `
    <div class="card">
      <div class="section-head">
        <div>
          <div class="section-title">模型用量、命中率与成本明细</div>
          <div class="section-hint">点击列标题排序 · output_tokens 已包含推理/思考 tokens</div>
        </div>
        <div class="segmented">
          <button class="seg-btn ${isFamily ? 'active' : ''}" data-model-view="family">按模型系列</button>
          <button class="seg-btn ${!isFamily ? 'active' : ''}" data-model-view="variant">按具体档位</button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="num-tabular">
          <thead>
            <tr>
              <th>模型</th>
              <th class="num sortable" data-model-sort="calls">调用${sortArrow('calls')}</th>
              <th class="num sortable" data-model-sort="inputTokens">未命中输入${sortArrow('inputTokens')}</th>
              <th class="num sortable" data-model-sort="cacheReadTokens">缓存读取${sortArrow('cacheReadTokens')}</th>
              <th class="num sortable" data-model-sort="outputTokens">输出${sortArrow('outputTokens')}</th>
              <th class="num sortable" data-model-sort="cacheHitRate">缓存命中率${sortArrow('cacheHitRate')}</th>
              <th class="num sortable" data-model-sort="costUsd">预估消费${sortArrow('costUsd')}</th>
              <th class="num sortable" data-model-sort="cacheSavingsUsd">缓存节省${sortArrow('cacheSavingsUsd')}</th>
              ${isFamily ? '<th class="num">单价 ($/1M)</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${
              rawRows.length
                ? rawRows
                    .map((m) => {
                      const tot = Math.max(m.totalTokens, 1);
                      const wCache = (m.cacheReadTokens / tot) * 100;
                      const wIn = (m.inputTokens / tot) * 100;
                      const wOut = (m.outputTokens / tot) * 100;
                      return `
                        <tr>
                          <td>
                            <div style="display:flex;align-items:center;gap:8px">
                              <span class="provider-dot" style="background:${providerDotColor(m.family)}"></span>
                              <div>
                                <div style="font-weight:600">${esc(m.displayName)}</div>
                                <div class="muted mono" style="font-size:10.5px">${esc(isFamily ? m.family : m.model)}</div>
                                <div class="split-spark" title="绿=缓存 · 蓝=新输入 · 紫=输出">
                                  <span style="width:${wCache.toFixed(1)}%;background:var(--jade)"></span>
                                  <span style="width:${wIn.toFixed(1)}%;background:var(--cobalt)"></span>
                                  <span style="width:${wOut.toFixed(1)}%;background:var(--iris)"></span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td class="num">${fmtExact(m.calls)}</td>
                          <td class="num">${fmtTokens(m.inputTokens)}</td>
                          <td class="num" style="color:var(--jade)">${fmtTokens(m.cacheReadTokens)}</td>
                          <td class="num" style="color:var(--iris)">${fmtTokens(m.outputTokens)}</td>
                          <td class="num">
                            <span class="hit-inline">
                              <span class="hit-bar"><span style="width:${(m.cacheHitRate * 100).toFixed(1)}%;background:${hitColor(m.cacheHitRate)}"></span></span>
                              <span style="color:${hitColor(m.cacheHitRate)};font-weight:650">${fmtPct(m.cacheHitRate)}</span>
                            </span>
                          </td>
                          <td class="num" style="font-weight:650">${fmtMoney(m.costUsd, p)}</td>
                          <td class="num" style="color:var(--jade)">${fmtMoney(m.cacheSavingsUsd, p)}</td>
                          ${
                            isFamily
                              ? `<td class="num mono muted" style="font-size:11px">${m.rate.input} / ${m.rate.cacheRead} / ${m.rate.output}${m.rate.isCustom ? ' <span class="pill pill-amber" style="padding:0 4px;font-size:9.5px">自定义</span>' : ''}</td>`
                              : ''
                          }
                        </tr>
                      `;
                    })
                    .join('')
                : `<tr><td colspan="9" class="empty-state">暂无模型调用记录</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// Conversations View
function renderConversations(data) {
  const p = data.pricing;
  const q = state.convSearch.trim().toLowerCase();
  let list = data.conversations.filter((c) => {
    if (!q) return true;
    return (
      c.title.toLowerCase().includes(q)
      || c.workspace.toLowerCase().includes(q)
      || c.conversationId.toLowerCase().includes(q)
      || c.models.some((m) => m.toLowerCase().includes(q))
    );
  });

  if (state.convSort === 'cost') list.sort((a, b) => b.costUsd - a.costUsd);
  else if (state.convSort === 'tokens') list.sort((a, b) => b.totalTokens - a.totalTokens);
  else if (state.convSort === 'hitAsc') list.sort((a, b) => a.cacheHitRate - b.cacheHitRate);
  else if (state.convSort === 'hitDesc') list.sort((a, b) => b.cacheHitRate - a.cacheHitRate);
  else list.sort((a, b) => b.lastTs - a.lastTs);

  return `
    <div class="card">
      <div class="section-head">
        <div>
          <div class="section-title">会话级消耗与缓存追踪</div>
          <div class="section-hint">点击任意会话展开侧边抽屉，查看逐步上下文增长、压缩节点与缓存命中变化</div>
        </div>
        <div class="filters">
          <input type="text" id="conv-search" placeholder="搜索会话标题 / 工作区 / 模型…" value="${esc(state.convSearch)}" style="width:210px"/>
          <select id="conv-sort">
            <option value="recent" ${state.convSort === 'recent' ? 'selected' : ''}>按最近活跃</option>
            <option value="cost" ${state.convSort === 'cost' ? 'selected' : ''}>按消费最高</option>
            <option value="tokens" ${state.convSort === 'tokens' ? 'selected' : ''}>按 Token 最多</option>
            <option value="hitAsc" ${state.convSort === 'hitAsc' ? 'selected' : ''}>按命中率最低</option>
            <option value="hitDesc" ${state.convSort === 'hitDesc' ? 'selected' : ''}>按命中率最高</option>
          </select>
        </div>
      </div>

      <div class="table-wrap">
        <table class="num-tabular">
          <thead>
            <tr>
              <th>会话</th>
              <th class="num">调用</th>
              <th class="num">新输入</th>
              <th class="num">缓存读取</th>
              <th class="num">输出</th>
              <th class="num">命中率</th>
              <th class="num">预估消费</th>
              <th class="num">活跃时间</th>
            </tr>
          </thead>
          <tbody>
            ${
              list.length
                ? list
                    .map(
                      (c) => `
                  <tr class="clickable" data-conv-id="${esc(c.conversationId)}">
                    <td>
                      <div class="conv-title" title="${esc(c.title)}">${esc(c.title)}</div>
                      <div class="conv-sub">
                        <span class="tag">${esc(c.workspace)}</span>
                        ${c.isSubagent ? '<span class="pill pill-iris">Subagent</span>' : ''}
                        <span>${esc(c.models.slice(0, 2).join(' · '))}</span>
                      </div>
                    </td>
                    <td class="num">${c.calls}</td>
                    <td class="num">${fmtTokens(c.inputTokens)}</td>
                    <td class="num" style="color:var(--jade)">${fmtTokens(c.cacheReadTokens)}</td>
                    <td class="num" style="color:var(--iris)">${fmtTokens(c.outputTokens)}</td>
                    <td class="num">
                      <span class="hit-inline">
                        <span class="hit-bar"><span style="width:${(c.cacheHitRate * 100).toFixed(1)}%;background:${hitColor(c.cacheHitRate)}"></span></span>
                        <span style="color:${hitColor(c.cacheHitRate)};font-weight:650">${fmtPct(c.cacheHitRate)}</span>
                      </span>
                    </td>
                    <td class="num" style="font-weight:650">${fmtMoney(c.costUsd, p)}</td>
                    <td class="num muted" title="${esc(fmtTimeShort(c.lastAt))}">${fmtRelativeTime(c.lastAt)}</td>
                  </tr>
                `
                    )
                    .join('')
                : `<tr><td colspan="8" class="empty-state">没有匹配的会话记录</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// Pricing View
function renderPricing() {
  const draft = state.pricingDraft;
  if (!draft) return '';

  const rows = Object.entries(draft.rates || {}).sort(
    (a, b) => Number(b[1].observed) - Number(a[1].observed) || a[1].displayName.localeCompare(b[1].displayName)
  );

  return `
    <div class="callout-note">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--cobalt)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:2px"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
      <div>
        <strong>口径说明：</strong>本面板直接读取本地会话日志中的精确 <code>input_tokens</code>（未命中新输入）、<code>cache_read_tokens</code>（缓存命中）与 <code>output_tokens</code>（含思考 tokens）。消费金额按下方可自定义的 <strong>API / Pay-As-You-Go 参考单价</strong> 计算；若使用 AI Pro / Ultra 或 Workspace Team 订阅额度，此处金额代表对应的 API 等效价值。
      </div>
    </div>

    <div class="card">
      <div class="section-head">
        <div>
          <div class="section-title">费率与货币配置 ${state.pricingDirty ? '<span class="pill pill-amber" style="margin-left:6px">未保存修改</span>' : ''}</div>
          <div class="section-hint">配置自动持久化至插件数据目录，保存后所有图表即时重算</div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn" id="btn-reset-pricing" ${state.savingPricing ? 'disabled' : ''}>恢复默认</button>
          <button class="btn btn-primary" id="btn-save-pricing" ${state.savingPricing ? 'disabled' : ''}>
            ${state.savingPricing ? '保存中…' : '保存更改'}
          </button>
        </div>
      </div>

      <div class="pricing-grid">
        <div class="field">
          <label>显示货币</label>
          <select id="pricing-currency">
            <option value="USD" ${draft.currency === 'USD' ? 'selected' : ''}>USD ($ 美元)</option>
            <option value="CNY" ${draft.currency === 'CNY' ? 'selected' : ''}>CNY (¥ 人民币)</option>
          </select>
        </div>
        <div class="field">
          <label>USD → CNY 汇率</label>
          <input type="number" step="0.01" min="0.01" id="pricing-fx" value="${draft.exchangeRate}"/>
        </div>
        <div class="field">
          <label>端点计费倍率</label>
          <select id="pricing-region">
            <option value="1" ${Number(draft.regionMultiplier) === 1 ? 'selected' : ''}>Global 标准端点 (1.0x)</option>
            <option value="1.1" ${Number(draft.regionMultiplier) === 1.1 ? 'selected' : ''}>Regional Vertex AI (+10%, 1.1x)</option>
          </select>
        </div>
      </div>

      <div class="table-wrap">
        <table class="num-tabular">
          <thead>
            <tr>
              <th>模型系列</th>
              <th class="num">未命中输入 ($/1M)</th>
              <th class="num">缓存读取 ($/1M)</th>
              <th class="num">输出含思考 ($/1M)</th>
              <th class="num">状态</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                ([family, r]) => `
                <tr>
                  <td>
                    <div style="display:flex;align-items:center;gap:8px">
                      <span class="provider-dot" style="background:${providerDotColor(family)}"></span>
                      <div>
                        <div style="font-weight:600">${esc(r.displayName)}</div>
                        <div class="muted mono" style="font-size:10.5px">${esc(family)}</div>
                      </div>
                    </div>
                  </td>
                  <td class="num">
                    <input class="rate-input" type="number" step="0.01" min="0" data-rate-family="${esc(family)}" data-rate-field="input" value="${r.input}"/>
                  </td>
                  <td class="num">
                    <input class="rate-input" type="number" step="0.005" min="0" data-rate-family="${esc(family)}" data-rate-field="cacheRead" value="${r.cacheRead}"/>
                  </td>
                  <td class="num">
                    <input class="rate-input" type="number" step="0.05" min="0" data-rate-family="${esc(family)}" data-rate-field="output" value="${r.output}"/>
                  </td>
                  <td class="num">
                    ${r.observed ? '<span class="pill pill-cobalt">已使用</span>' : '<span class="tag">预设</span>'}
                    ${r.isCustom ? '<span class="pill pill-amber">已自定义</span>' : ''}
                  </td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// Slide-over Conversation Drawer
function renderDrawer() {
  if (!state.drawer.open) return '';
  const d = state.drawer.detail;
  const p = state.data?.pricing;

  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer-panel">
        <div class="drawer-head">
          <div style="min-width:0">
            <div style="font-size:15.5px;font-weight:650;letter-spacing:-0.015em">${esc(d?.title || '会话详情')}</div>
            <div class="conv-sub" style="margin-top:5px">
              ${d ? `<span class="tag">${esc(d.workspace)}</span>` : ''}
              ${d?.isSubagent ? '<span class="pill pill-iris">Subagent</span>' : ''}
              ${d ? `<span class="mono muted">${esc(d.conversationId)}</span>` : ''}
            </div>
          </div>
          <button class="btn" id="drawer-close">关闭 ✕</button>
        </div>

        ${
          state.drawer.loading
            ? `<div class="loading-state"><div class="spinner"></div><span>正在解析会话单步日志…</span></div>`
            : state.drawer.error
              ? `<div class="empty-state">${esc(state.drawer.error)}</div>`
              : d
                ? `
                  <div class="drawer-kpi-row num-tabular">
                    <div class="mini-kpi">
                      <div class="mini-kpi-label">预估消费</div>
                      <div class="mini-kpi-val">${fmtMoney(d.summary.costUsd, p)}</div>
                      <div class="mini-kpi-sub" style="color:var(--jade)">省 ${fmtMoney(d.summary.cacheSavingsUsd, p)}</div>
                    </div>
                    <div class="mini-kpi">
                      <div class="mini-kpi-label">缓存命中率</div>
                      <div class="mini-kpi-val" style="color:${hitColor(d.summary.cacheHitRate)}">${fmtPct(d.summary.cacheHitRate)}</div>
                      <div class="mini-kpi-sub">${d.summary.calls} 次模型调用</div>
                    </div>
                    <div class="mini-kpi">
                      <div class="mini-kpi-label">缓存读取</div>
                      <div class="mini-kpi-val" style="color:var(--jade)">${fmtTokens(d.summary.cacheReadTokens)}</div>
                      <div class="mini-kpi-sub">新输入 ${fmtTokens(d.summary.inputTokens)}</div>
                    </div>
                    <div class="mini-kpi">
                      <div class="mini-kpi-label">输出含思考</div>
                      <div class="mini-kpi-val" style="color:var(--iris)">${fmtTokens(d.summary.outputTokens)}</div>
                      <div class="mini-kpi-sub">总计 ${fmtTokens(d.summary.totalTokens)}</div>
                    </div>
                  </div>

                  <div class="card">
                    <div class="section-head">
                      <div>
                        <div class="section-title">上下文增长与命中率演变</div>
                        <div class="section-hint">左轴为单步 Token 规模，右轴虚线为缓存命中率（琥珀色底纹为 Checkpoint 上下文压缩）</div>
                      </div>
                    </div>
                    <div id="drawer-chart-stage" style="width:100%;height:186px">
                      ${buildConversationStepChart(d.steps, state.drawerChartWidth)}
                    </div>
                    <div class="chart-legend">
                      <div class="legend-group">
                        <span class="legend-item"><i class="legend-swatch" style="background:var(--jade)"></i>缓存命中</span>
                        <span class="legend-item"><i class="legend-swatch" style="background:var(--cobalt)"></i>未命中输入</span>
                        <span class="legend-item"><i class="legend-swatch" style="background:var(--iris)"></i>输出</span>
                        <span class="legend-item"><i class="legend-swatch" style="background:var(--amber)"></i>命中率趋势</span>
                      </div>
                    </div>
                  </div>

                  <div class="card">
                    <div class="section-head">
                      <div class="section-title">逐步调用明细 (${d.steps.length})</div>
                    </div>
                    <div class="table-wrap">
                      <table class="num-tabular">
                        <thead>
                          <tr>
                            <th>Step</th>
                            <th>时间</th>
                            <th>模型</th>
                            <th class="num">新输入</th>
                            <th class="num">缓存读取</th>
                            <th class="num">输出</th>
                            <th class="num">命中率</th>
                            <th class="num">成本</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${d.steps
                            .map(
                              (s) => `
                            <tr>
                              <td class="mono">#${s.stepIndex}${s.stepType === 'CHECKPOINT' ? ' <span class="pill pill-amber" style="padding:0 5px;font-size:10px">压缩</span>' : ''}</td>
                              <td class="muted">${fmtTimeShort(s.createdAt)}</td>
                              <td>${esc(s.modelDisplay)}</td>
                              <td class="num">${fmtTokens(s.inputTokens)}</td>
                              <td class="num" style="color:var(--jade)">${fmtTokens(s.cacheReadTokens)}</td>
                              <td class="num" style="color:var(--iris)">${fmtTokens(s.outputTokens)}</td>
                              <td class="num" style="color:${hitColor(s.cacheHitRate)};font-weight:650">${fmtPct(s.cacheHitRate)}</td>
                              <td class="num" style="font-weight:600">${fmtMoney(s.costUsd, p)}</td>
                            </tr>
                          `
                            )
                            .join('')}
                        </tbody>
                      </table>
                    </div>
                  </div>
                `
                : ''
        }
      </div>
    </div>
  `;
}

function attachChartObservers() {
  if (chartRO) chartRO.disconnect();
  if (drawerRO) drawerRO.disconnect();

  const mainStage = document.getElementById('main-chart-stage');
  if (mainStage && typeof ResizeObserver !== 'undefined') {
    chartRO = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w >= 280 && Math.abs(w - state.chartWidth) > 8) {
        state.chartWidth = w;
        if (state.data && state.tab === 'overview') {
          mainStage.innerHTML = buildTrendChartSvg(
            state.data.timeline,
            state.chartMode,
            state.data.pricing,
            w,
            state.data.filters?.granularity === 'day'
          );
          bindChartTooltips(state.data);
        }
      }
    });
    chartRO.observe(mainStage);
  }

  const drawerStage = document.getElementById('drawer-chart-stage');
  if (drawerStage && typeof ResizeObserver !== 'undefined') {
    drawerRO = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w >= 280 && Math.abs(w - state.drawerChartWidth) > 8) {
        state.drawerChartWidth = w;
        if (state.drawer.detail) {
          drawerStage.innerHTML = buildConversationStepChart(state.drawer.detail.steps, w);
        }
      }
    });
    drawerRO.observe(drawerStage);
  }
}

function bindChartTooltips(data) {
  const tooltip = document.getElementById('chart-tooltip');
  const hoverBand = document.getElementById('chart-hover-band');
  if (!tooltip || !data?.timeline?.length) return;
  const isDaily = data.filters?.granularity === 'day';

  document.querySelectorAll('.chart-hit-target').forEach((rect) => {
    rect.addEventListener('mousemove', (e) => {
      const idx = Number(rect.dataset.idx);
      const item = data.timeline[idx];
      if (!item) return;

      if (hoverBand) {
        hoverBand.setAttribute('x', rect.getAttribute('x'));
        hoverBand.setAttribute('opacity', '1');
      }

      tooltip.innerHTML = `
        <div class="tooltip-title">
          <span>${esc(item.key)}</span>
          <span class="muted" style="font-weight:500">${item.calls} 次调用</span>
        </div>
        <div class="tooltip-row num-tabular"><span>缓存读取</span><strong style="color:var(--jade)">${fmtTokens(item.cacheReadTokens)}</strong></div>
        <div class="tooltip-row num-tabular"><span>未命中输入</span><strong style="color:var(--cobalt)">${fmtTokens(item.inputTokens)}</strong></div>
        <div class="tooltip-row num-tabular"><span>输出含思考</span><strong style="color:var(--iris)">${fmtTokens(item.outputTokens)}</strong></div>
        <div class="tooltip-row num-tabular"><span>缓存命中率</span><strong style="color:${hitColor(item.cacheHitRate)}">${fmtPct(item.cacheHitRate)}</strong></div>
        <div class="tooltip-row num-tabular" style="margin-top:6px;padding-top:5px;border-top:1px solid var(--hairline-subtle)"><span>预估消费</span><strong>${fmtMoney(item.costUsd, data.pricing)}</strong></div>
        <div class="tooltip-row num-tabular"><span>缓存节省</span><strong style="color:var(--jade)">${fmtMoney(item.cacheSavingsUsd, data.pricing)}</strong></div>
        ${isDaily ? `<div class="tooltip-hint">点击查看当日 24 小时详情</div>` : ''}
      `;

      const x = Math.min(window.innerWidth - 220, e.clientX + 14);
      const y = Math.max(10, Math.min(window.innerHeight - 230, e.clientY - 24));
      tooltip.style.left = `${x}px`;
      tooltip.style.top = `${y}px`;
      tooltip.classList.add('visible');
    });

    rect.addEventListener('mouseleave', () => {
      tooltip.classList.remove('visible');
      if (hoverBand) hoverBand.setAttribute('opacity', '0');
    });

    if (isDaily) {
      rect.addEventListener('click', () => {
        const idx = Number(rect.dataset.idx);
        const item = data.timeline[idx];
        if (item?.key && /^\d{4}-\d{2}-\d{2}$/.test(item.key)) {
          tooltip.classList.remove('visible');
          selectSingleDay(item.key);
        }
      });
    }
  });
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  if (state.loading && !state.data) {
    root.innerHTML = `
      <div class="app-shell">
        <div class="loading-state">
          <div class="spinner"></div>
          <div>正在扫描本地 Antigravity 会话日志…</div>
        </div>
      </div>
    `;
    return;
  }

  if (state.error && !state.data) {
    root.innerHTML = `
      <div class="app-shell">
        <div class="card empty-state">
          <div style="margin-bottom:12px">无法加载用量数据：${esc(state.error)}</div>
          <button class="btn btn-primary" id="btn-retry">重新扫描</button>
        </div>
      </div>
    `;
    document.getElementById('btn-retry')?.addEventListener('click', () => fetchAnalytics());
    return;
  }

  const data = state.data;
  const currencyLabel = data.pricing.currency === 'CNY' ? '¥ CNY' : '$ USD';
  const hasActiveFilter = state.filters.model !== 'all' || state.filters.workspace !== 'all';
  const selectedDay = getSelectedSingleDate(state.filters, data);
  const inRecent7 = selectedDay && Array.isArray(data.recentDays)
    ? data.recentDays.some((d) => d.date === selectedDay)
    : false;
  const activeTopRange = state.filters.range === 'custom'
    ? (inRecent7 ? '7d' : null)
    : state.filters.range;

  const bodyHtml =
    state.tab === 'overview'
      ? renderOverview(data)
      : state.tab === 'quota'
        ? renderQuota(data)
        : state.tab === 'models'
          ? renderModels(data)
          : state.tab === 'conversations'
            ? renderConversations(data)
            : renderPricing();

  const showGlobalRange = state.tab !== 'quota' && state.tab !== 'pricing';
  const showFilterRail = state.tab === 'overview' || state.tab === 'models' || state.tab === 'conversations';

  root.innerHTML = `
    <div class="app-shell">
      <div class="topbar">
        <div class="brand">
          <div class="brand-mark">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 3v18h18"/>
              <path d="M7 15l4-4.5 3.5 2.5L20 7"/>
            </svg>
          </div>
          <div>
            <div class="brand-title">Token 用量与缓存洞察</div>
            <div class="brand-meta">
              <span class="live-dot"></span>
              <span>本地实时解析 · 更新于 ${fmtTimeShort(data.scannedAt)}</span>
            </div>
          </div>
        </div>

        <div class="topbar-actions">
          ${
            showGlobalRange
              ? `
                <div class="segmented" role="group" aria-label="时间范围">
                  ${[
                    ['today', '今天'],
                    ['7d', '7天'],
                    ['30d', '30天'],
                    ['90d', '90天'],
                    ['all', '全部'],
                  ]
                    .map(
                      ([k, label]) =>
                        `<button class="seg-btn ${activeTopRange === k ? 'active' : ''}" data-range="${k}">${label}</button>`
                    )
                    .join('')}
                </div>
              `
              : ''
          }
          <button class="btn" id="btn-currency" title="一键切换显示货币">${currencyLabel}</button>
          <button class="btn" id="btn-refresh" ${state.loading ? 'disabled' : ''}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
            ${state.loading ? '扫描中…' : '刷新'}
          </button>
        </div>
      </div>

      <div class="nav-rail">
        <div class="tabs" role="tablist">
          ${[
            ['overview', '总览', null],
            ['quota', '订阅额度', data.quota?.summary?.calls ?? null],
            ['models', '模型明细', data.byModel.length],
            ['conversations', '会话追踪', data.conversations.length],
            ['pricing', '计费配置', null],
          ]
            .map(
              ([k, label, count]) =>
                `<button class="tab-btn ${state.tab === k ? 'active' : ''}" role="tab" data-tab="${k}">
                  <span>${label}</span>
                  ${count !== null ? `<span class="tab-count num-tabular">${count}</span>` : ''}
                </button>`
            )
            .join('')}
        </div>

        ${
          showFilterRail
            ? `
              <div class="filters">
                <select id="filter-model" aria-label="筛选模型">
                  <option value="all" ${state.filters.model === 'all' ? 'selected' : ''}>全部模型</option>
                  ${(data.availableFilters?.models || [])
                    .map((m) => `<option value="${esc(m)}" ${state.filters.model === m ? 'selected' : ''}>${esc(m)}</option>`)
                    .join('')}
                </select>
                <select id="filter-workspace" aria-label="筛选工作区">
                  <option value="all" ${state.filters.workspace === 'all' ? 'selected' : ''}>全部工作区</option>
                  ${(data.availableFilters?.workspaces || [])
                    .map((w) => `<option value="${esc(w)}" ${state.filters.workspace === w ? 'selected' : ''}>${esc(w)}</option>`)
                    .join('')}
                </select>
                <label class="toggle-chip">
                  <input type="checkbox" id="filter-subagents" ${state.filters.includeSubagents ? 'checked' : ''}/>
                  <span>含子代理</span>
                </label>
                ${hasActiveFilter ? `<button class="btn btn-ghost" id="btn-clear-filters">清除筛选</button>` : ''}
              </div>
            `
            : ''
        }
      </div>

      ${showFilterRail ? renderRecentDaysStrip(data) : ''}

      ${bodyHtml}
    </div>
    ${renderDrawer()}
    <div class="tooltip" id="chart-tooltip"></div>
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
  `;

  bindEvents(data);
  attachChartObservers();
}

function bindEvents(data) {
  document.querySelectorAll('[data-range]').forEach((el) => {
    el.addEventListener('click', () => selectPresetRange(el.dataset.range));
  });

  document.querySelectorAll('[data-select-7d]').forEach((el) => {
    el.addEventListener('click', () => selectPresetRange('7d'));
  });

  document.querySelectorAll('[data-select-day]').forEach((el) => {
    el.addEventListener('click', () => selectSingleDay(el.dataset.selectDay));
  });

  document.querySelectorAll('[data-step-day]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.disabled) return;
      selectSingleDay(el.dataset.stepDay);
    });
  });

  document.querySelectorAll('[data-back-range]').forEach((el) => {
    el.addEventListener('click', () => selectPresetRange(el.dataset.backRange || '7d'));
  });

  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tab = el.dataset.tab;
      render();
    });
  });

  document.querySelectorAll('[data-nav-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tab = el.dataset.navTab;
      render();
    });
  });

  document.querySelectorAll('[data-chart-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      state.chartMode = el.dataset.chartMode;
      render();
    });
  });

  document.querySelectorAll('[data-model-view]').forEach((el) => {
    el.addEventListener('click', () => {
      state.modelView = el.dataset.modelView;
      render();
    });
  });

  document.querySelectorAll('[data-model-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.modelSort;
      if (state.modelSort.key === k) {
        state.modelSort.dir = state.modelSort.dir === 'desc' ? 'asc' : 'desc';
      } else {
        state.modelSort = { key: k, dir: 'desc' };
      }
      render();
    });
  });

  document.querySelectorAll('[data-quick-model]').forEach((el) => {
    el.addEventListener('click', () => {
      const fam = el.dataset.quickModel;
      fetchAnalytics({ model: state.filters.model === fam ? 'all' : fam });
    });
  });

  document.querySelectorAll('[data-quick-workspace]').forEach((el) => {
    el.addEventListener('click', () => {
      const ws = el.dataset.quickWorkspace;
      fetchAnalytics({ workspace: state.filters.workspace === ws ? 'all' : ws });
    });
  });

  document.getElementById('btn-clear-filters')?.addEventListener('click', () => {
    fetchAnalytics({ model: 'all', workspace: 'all' });
  });

  document.getElementById('btn-refresh')?.addEventListener('click', () => fetchAnalytics());
  document.getElementById('btn-currency')?.addEventListener('click', () => toggleCurrencyQuick());

  document.getElementById('filter-model')?.addEventListener('change', (e) => {
    fetchAnalytics({ model: e.target.value });
  });
  document.getElementById('filter-workspace')?.addEventListener('change', (e) => {
    fetchAnalytics({ workspace: e.target.value });
  });
  document.getElementById('filter-subagents')?.addEventListener('change', (e) => {
    fetchAnalytics({ includeSubagents: e.target.checked });
  });

  // Conversations
  const searchInput = document.getElementById('conv-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      state.convSearch = e.target.value;
      render();
      const again = document.getElementById('conv-search');
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    });
  }
  document.getElementById('conv-sort')?.addEventListener('change', (e) => {
    state.convSort = e.target.value;
    render();
  });

  document.querySelectorAll('[data-conv-id]').forEach((row) => {
    row.addEventListener('click', () => openConversationDrawer(row.dataset.convId));
  });

  // Drawer close
  document.getElementById('drawer-close')?.addEventListener('click', () => {
    state.drawer.open = false;
    render();
  });
  document.getElementById('drawer-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'drawer-backdrop') {
      state.drawer.open = false;
      render();
    }
  });

  // Pricing form
  document.getElementById('pricing-currency')?.addEventListener('change', (e) => {
    if (state.pricingDraft) {
      state.pricingDraft.currency = e.target.value;
      state.pricingDirty = true;
    }
  });
  document.getElementById('pricing-fx')?.addEventListener('input', (e) => {
    if (state.pricingDraft) {
      state.pricingDraft.exchangeRate = Number(e.target.value) || 7.25;
      state.pricingDirty = true;
    }
  });
  document.getElementById('pricing-region')?.addEventListener('change', (e) => {
    if (state.pricingDraft) {
      state.pricingDraft.regionMultiplier = Number(e.target.value) || 1.0;
      state.pricingDirty = true;
    }
  });
  document.querySelectorAll('[data-rate-family]').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      const fam = inp.dataset.rateFamily;
      const field = inp.dataset.rateField;
      if (state.pricingDraft?.rates?.[fam]) {
        state.pricingDraft.rates[fam][field] = Number(e.target.value) || 0;
        state.pricingDraft.rates[fam].isCustom = true;
        state.pricingDirty = true;
      }
    });
  });
  document.getElementById('btn-save-pricing')?.addEventListener('click', () => savePricingDraft(false));
  document.getElementById('btn-reset-pricing')?.addEventListener('click', () => resetPricingToDefaults());

  // Quota tab bindings
  document.getElementById('btn-open-quota-reset')?.addEventListener('click', () => {
    state.quotaConfirmReset = !state.quotaConfirmReset;
    render();
  });
  document.getElementById('btn-cancel-reset')?.addEventListener('click', () => {
    state.quotaConfirmReset = false;
    state.quotaResetNote = '';
    render();
  });
  document.getElementById('q-reset-note')?.addEventListener('input', (e) => {
    state.quotaResetNote = e.target.value;
  });
  document.getElementById('btn-confirm-reset-archive')?.addEventListener('click', () => {
    performQuotaReset({ archivePrevious: true, note: state.quotaResetNote });
  });
  document.getElementById('btn-confirm-reset-plain')?.addEventListener('click', () => {
    performQuotaReset({ archivePrevious: false });
  });

  document.getElementById('btn-toggle-quota-settings')?.addEventListener('click', () => {
    state.quotaShowSettings = !state.quotaShowSettings;
    if (state.quotaShowSettings) syncQuotaDraftFromData(data);
    render();
  });
  document.getElementById('btn-cancel-quota-cfg')?.addEventListener('click', () => {
    state.quotaShowSettings = false;
    syncQuotaDraftFromData(data);
    render();
  });
  document.getElementById('btn-save-quota-cfg')?.addEventListener('click', () => saveQuotaConfigDraft());
  document.getElementById('btn-toggle-quota-events')?.addEventListener('click', () => {
    state.quotaShowEvents = !state.quotaShowEvents;
    render();
  });

  document.getElementById('q-share-metric')?.addEventListener('change', (e) => {
    state.quotaShareMetric = e.target.value;
    render();
  });
  document.querySelectorAll('[data-quota-model-view]').forEach((el) => {
    el.addEventListener('click', () => {
      state.quotaModelView = el.dataset.quotaModelView;
      render();
    });
  });

  document.getElementById('q-label')?.addEventListener('input', (e) => {
    if (state.quotaDraft) state.quotaDraft.label = e.target.value;
  });
  document.getElementById('q-reset-mode')?.addEventListener('change', (e) => {
    if (state.quotaDraft) state.quotaDraft.resetMode = e.target.value;
  });
  document.getElementById('q-start-local')?.addEventListener('change', (e) => {
    if (state.quotaDraft) state.quotaDraft.cycleStartLocal = e.target.value;
  });
  document.getElementById('q-budget-type')?.addEventListener('change', (e) => {
    if (state.quotaDraft) {
      state.quotaDraft.budgetType = e.target.value;
      if (state.quotaDraft.budgetType === 'tokens' && !state.quotaDraft.budgetValue) state.quotaDraft.budgetValue = 100;
      if (state.quotaDraft.budgetType === 'costUsd' && !state.quotaDraft.budgetValue) state.quotaDraft.budgetValue = 20;
      render();
    }
  });
  document.getElementById('q-budget-val')?.addEventListener('input', (e) => {
    if (state.quotaDraft) state.quotaDraft.budgetValue = Number(e.target.value) || 0;
  });
  document.getElementById('q-auto-429')?.addEventListener('change', (e) => {
    if (state.quotaDraft) state.quotaDraft.autoDetectQuotaReset = e.target.checked;
  });
  document.getElementById('q-include-subagents')?.addEventListener('change', (e) => {
    if (state.quotaDraft) state.quotaDraft.includeSubagents = e.target.checked;
  });

  document.querySelectorAll('[data-quick-start]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.quotaDraft) return;
      const now = new Date();
      let target = now;
      const kind = btn.dataset.quickStart;
      if (kind === '5h') target = new Date(now.getTime() - 5 * 3600_000);
      else if (kind === 'today') target = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      else if (kind === 'week') {
        const day = now.getDay() || 7;
        target = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (day - 1));
      }
      state.quotaDraft.cycleStartLocal = toDatetimeLocalValue(target.toISOString());
      render();
    });
  });

  document.querySelectorAll('[data-align-reset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const iso = btn.dataset.alignReset;
      performQuotaReset({ archivePrevious: true, newStartAt: iso, note: '对齐日志 429 重置点' });
    });
  });

  document.querySelectorAll('[data-delete-history]').forEach((btn) => {
    btn.addEventListener('click', () => deleteQuotaHistory(btn.dataset.deleteHistory));
  });
  document.getElementById('btn-clear-quota-history')?.addEventListener('click', () => {
    deleteQuotaHistory('__ALL__');
  });

  bindChartTooltips(data);
}

// Keyboard Esc closes slide-over drawer
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.drawer.open) {
    state.drawer.open = false;
    render();
  }
});

// Register MCP App handlers BEFORE connect()
app.ontoolinput = ({ arguments: args }) => {
  if (args?.date) {
    state.filters.range = 'custom';
    state.filters.startDate = args.date;
    state.filters.endDate = args.date;
  } else if (args?.range) {
    state.filters.range = args.range;
    state.filters.startDate = args.startDate || null;
    state.filters.endDate = args.endDate || null;
  }
  if (args?.model) state.filters.model = args.model;
  if (args?.workspace) state.filters.workspace = args.workspace;
  if (args?.tab) state.tab = args.tab;
  if (!state.data) {
    state.loading = true;
    render();
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent?.summary) {
    applyIncomingData(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

async function init() {
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }

  setTimeout(() => {
    if (!state.data && state.loading) {
      fetchAnalytics();
    }
  }, 450);
}

init().catch((err) => {
  state.loading = false;
  state.error = String(err?.message || err);
  render();
});
