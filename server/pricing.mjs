import fs from 'node:fs';
import path from 'node:path';

/**
 * Default API-equivalent / PAYG reference rates (USD per 1M tokens, Global endpoints).
 * Users can override any model family or exact model ID via pricing.json in PLUGIN_DATA.
 */
export const DEFAULT_MODEL_RATES = {
  'gemini-4-neon': {
    displayName: 'Gemini 4 Neon',
    provider: 'Google',
    input: 3.0,
    cacheRead: 0.15,
    output: 15.0,
  },
  'gemini-4-carbon': {
    displayName: 'Gemini 4 Carbon',
    provider: 'Google',
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  'gemini-4-argon': {
    displayName: 'Gemini 4 Argon',
    provider: 'Google',
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  'gemini-4-hydrogen': {
    displayName: 'Gemini 4 Hydrogen',
    provider: 'Google',
    input: 1.5,
    cacheRead: 0.075,
    output: 7.5,
  },
  'gemini-helium': {
    displayName: 'Gemini Helium',
    provider: 'Google',
    input: 1.5,
    cacheRead: 0.075,
    output: 7.5,
  },
  'claude-opus-5-5': {
    displayName: 'Claude Opus 5.5',
    provider: 'Anthropic',
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  'claude-sonnet-5-5': {
    displayName: 'Claude Sonnet 5.5',
    provider: 'Anthropic',
    input: 2.0,
    cacheRead: 0.1,
    output: 10.0,
  },
  'claude-opus-4': {
    displayName: 'Claude Opus 4',
    provider: 'Anthropic',
    input: 15.0,
    cacheRead: 1.5,
    output: 75.0,
  },
  'claude-sonnet-4': {
    displayName: 'Claude Sonnet 4',
    provider: 'Anthropic',
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
  },
  'claude-haiku': {
    displayName: 'Claude Haiku',
    provider: 'Anthropic',
    input: 0.8,
    cacheRead: 0.08,
    output: 4.0,
  },
  'gemini-2.5-pro': {
    displayName: 'Gemini 2.5 Pro',
    provider: 'Google',
    input: 1.25,
    cacheRead: 0.125,
    output: 10.0,
  },
  'gemini-2.5-flash': {
    displayName: 'Gemini 2.5 Flash',
    provider: 'Google',
    input: 0.3,
    cacheRead: 0.03,
    output: 2.5,
  },
  'gemini-3-pro': {
    displayName: 'Gemini 3 Pro',
    provider: 'Google',
    input: 2.0,
    cacheRead: 0.2,
    output: 12.0,
  },
  'gemini-3-flash': {
    displayName: 'Gemini 3 Flash',
    provider: 'Google',
    input: 0.5,
    cacheRead: 0.05,
    output: 3.0,
  },
};

export const FALLBACK_RATE = {
  displayName: 'Other / Custom Model',
  provider: 'Unknown',
  input: 2.0,
  cacheRead: 0.1,
  output: 10.0,
  isFallback: true,
};

export const DEFAULT_PRICING_CONFIG = {
  currency: 'USD', // 'USD' | 'CNY'
  exchangeRate: 7.25, // USD -> CNY
  regionMultiplier: 1.0, // 1.0 (Global) | 1.1 (Regional +10%)
  overrides: {},
};

/**
 * Maps a raw model string (e.g. "gemini-4-neon-high", "gemini-4-hydrogen-tiered-high")
 * to its normalized model family key (e.g. "gemini-4-neon", "gemini-4-hydrogen").
 */
export function normalizeModelFamily(rawModel) {
  if (!rawModel || typeof rawModel !== 'string') return 'unknown';
  const m = rawModel.trim().toLowerCase();
  if (!m) return 'unknown';

  if (m.startsWith('gemini-4-neon') || m.startsWith('gemini-neon')) return 'gemini-4-neon';
  if (m.startsWith('gemini-4-carbon') || m.startsWith('gemini-carbon')) return 'gemini-4-carbon';
  if (m.startsWith('gemini-4-argon') || m.startsWith('gemini-argon')) return 'gemini-4-argon';
  if (m.startsWith('gemini-4-hydrogen') || m.startsWith('gemini-hydrogen')) return 'gemini-4-hydrogen';
  if (m.startsWith('gemini-helium') || m.startsWith('gemini-4-helium')) return 'gemini-helium';
  if (m.startsWith('gemini-3-pro') || m.startsWith('gemini-3.0-pro')) return 'gemini-3-pro';
  if (m.startsWith('gemini-3-flash') || m.startsWith('gemini-3.0-flash')) return 'gemini-3-flash';
  if (m.startsWith('gemini-2.5-pro')) return 'gemini-2.5-pro';
  if (m.startsWith('gemini-2.5-flash')) return 'gemini-2.5-flash';
  if (m.startsWith('claude-opus-5-5') || m.startsWith('claude-opus-5.5')) return 'claude-opus-5-5';
  if (m.startsWith('claude-sonnet-5-5') || m.startsWith('claude-sonnet-5.5')) return 'claude-sonnet-5-5';
  if (m.startsWith('claude-opus-4')) return 'claude-opus-4';
  if (m.startsWith('claude-sonnet-4')) return 'claude-sonnet-4';
  if (m.startsWith('claude-haiku')) return 'claude-haiku';

  // Strip common effort/tier suffixes as a clean fallback family key
  return m.replace(/-(tiered-)?(xhigh|high|medium|low|minimal|fast)$/, '');
}

export function formatModelDisplayName(rawModel) {
  const family = normalizeModelFamily(rawModel);
  const base = DEFAULT_MODEL_RATES[family]?.displayName;
  if (!base) return rawModel || 'Unknown';
  const lower = (rawModel || '').toLowerCase();
  const effortMatch = lower.match(/(?:^|-)(xhigh|high|medium|low)$/);
  if (effortMatch) {
    const labelMap = { xhigh: 'XHigh', high: 'High', medium: 'Medium', low: 'Low' };
    return `${base} (${labelMap[effortMatch[1]]})`;
  }
  return base;
}

export function loadPricingConfig(dataDir) {
  const filePath = path.join(dataDir, 'pricing.json');
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        currency: parsed.currency === 'CNY' ? 'CNY' : 'USD',
        exchangeRate: Number.isFinite(Number(parsed.exchangeRate)) && Number(parsed.exchangeRate) > 0
          ? Number(parsed.exchangeRate)
          : DEFAULT_PRICING_CONFIG.exchangeRate,
        regionMultiplier: Number.isFinite(Number(parsed.regionMultiplier)) && Number(parsed.regionMultiplier) > 0
          ? Number(parsed.regionMultiplier)
          : DEFAULT_PRICING_CONFIG.regionMultiplier,
        overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
      };
    }
  } catch {
    // Fall back to defaults on corrupted file
  }
  return { ...DEFAULT_PRICING_CONFIG, overrides: {} };
}

export function savePricingConfig(dataDir, nextConfig) {
  fs.mkdirSync(dataDir, { recursive: true });
  const sanitized = {
    currency: nextConfig.currency === 'CNY' ? 'CNY' : 'USD',
    exchangeRate: Number.isFinite(Number(nextConfig.exchangeRate)) && Number(nextConfig.exchangeRate) > 0
      ? Number(nextConfig.exchangeRate)
      : DEFAULT_PRICING_CONFIG.exchangeRate,
    regionMultiplier: Number.isFinite(Number(nextConfig.regionMultiplier)) && Number(nextConfig.regionMultiplier) > 0
      ? Number(nextConfig.regionMultiplier)
      : DEFAULT_PRICING_CONFIG.regionMultiplier,
    overrides: {},
  };

  if (nextConfig.overrides && typeof nextConfig.overrides === 'object') {
    for (const [key, val] of Object.entries(nextConfig.overrides)) {
      if (!val || typeof val !== 'object') continue;
      const input = Number(val.input);
      const cacheRead = Number(val.cacheRead);
      const output = Number(val.output);
      if (Number.isFinite(input) && input >= 0 && Number.isFinite(cacheRead) && cacheRead >= 0 && Number.isFinite(output) && output >= 0) {
        sanitized.overrides[key] = {
          input,
          cacheRead,
          output,
          displayName: typeof val.displayName === 'string' && val.displayName.trim()
            ? val.displayName.trim()
            : (DEFAULT_MODEL_RATES[key]?.displayName || key),
        };
      }
    }
  }

  const filePath = path.join(dataDir, 'pricing.json');
  fs.writeFileSync(filePath, JSON.stringify(sanitized, null, 2), 'utf8');
  return sanitized;
}

export function resetPricingConfig(dataDir) {
  const filePath = path.join(dataDir, 'pricing.json');
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
  return { ...DEFAULT_PRICING_CONFIG, overrides: {} };
}

export function resolveRate(rawModel, pricingConfig) {
  const family = normalizeModelFamily(rawModel);
  const overrides = pricingConfig?.overrides || {};
  const override = overrides[rawModel] || overrides[family];
  const base = DEFAULT_MODEL_RATES[family];

  if (override) {
    return {
      family,
      displayName: override.displayName || base?.displayName || family,
      input: Number(override.input),
      cacheRead: Number(override.cacheRead),
      output: Number(override.output),
      isCustom: true,
      isFallback: false,
    };
  }
  if (base) {
    return {
      family,
      displayName: base.displayName,
      input: base.input,
      cacheRead: base.cacheRead,
      output: base.output,
      isCustom: false,
      isFallback: false,
    };
  }
  return {
    family,
    displayName: rawModel || 'Unknown',
    input: FALLBACK_RATE.input,
    cacheRead: FALLBACK_RATE.cacheRead,
    output: FALLBACK_RATE.output,
    isCustom: false,
    isFallback: true,
  };
}

export function computeStepCost(inputTokens, cacheReadTokens, outputTokens, rawModel, pricingConfig) {
  const rate = resolveRate(rawModel, pricingConfig);
  const mult = pricingConfig?.regionMultiplier ?? 1.0;

  const uncachedInputCostUsd = (inputTokens / 1_000_000) * rate.input * mult;
  const cacheReadCostUsd = (cacheReadTokens / 1_000_000) * rate.cacheRead * mult;
  const outputCostUsd = (outputTokens / 1_000_000) * rate.output * mult;
  const totalCostUsd = uncachedInputCostUsd + cacheReadCostUsd + outputCostUsd;

  const noCacheInputCostUsd = ((inputTokens + cacheReadTokens) / 1_000_000) * rate.input * mult;
  const cacheSavingsUsd = Math.max(0, noCacheInputCostUsd - (uncachedInputCostUsd + cacheReadCostUsd));

  return {
    rate,
    uncachedInputCostUsd,
    cacheReadCostUsd,
    outputCostUsd,
    totalCostUsd,
    cacheSavingsUsd,
  };
}

export function getEffectiveRateTable(pricingConfig, observedFamilies = []) {
  const keys = new Set([...Object.keys(DEFAULT_MODEL_RATES), ...Object.keys(pricingConfig?.overrides || {}), ...observedFamilies]);
  keys.delete('unknown');
  const rows = [];
  for (const key of keys) {
    const resolved = resolveRate(key, pricingConfig);
    rows.push({
      family: key,
      displayName: resolved.displayName,
      input: resolved.input,
      cacheRead: resolved.cacheRead,
      output: resolved.output,
      isCustom: resolved.isCustom,
      isFallback: resolved.isFallback,
      observed: observedFamilies.includes(key),
    });
  }
  rows.sort((a, b) => Number(b.observed) - Number(a.observed) || a.displayName.localeCompare(b.displayName));
  return rows;
}
