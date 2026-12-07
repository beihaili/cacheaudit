/**
 * Reference public list pricing (USD per 1,000,000 tokens).
 * Used for offline estimation of prompt-cache savings, effective discount ratio,
 * and warm-turn cache-miss bleed. Users may pass custom overrides at runtime.
 */

const MODEL_PRICING_RULES = [
  // Anthropic Claude family (cache read = 0.10x, 5m write = 1.25x, 1h write = 2.00x)
  {
    match: /^claude-opus-4[-._][56789]/i,
    provider: 'anthropic',
    family: 'claude-opus-4.5+',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-opus-4/i,
    provider: 'anthropic',
    family: 'claude-opus-4',
    inputPerMTok: 15.0,
    outputPerMTok: 75.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-(?:3-)?opus/i,
    provider: 'anthropic',
    family: 'claude-3-opus',
    inputPerMTok: 15.0,
    outputPerMTok: 75.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-sonnet-4(?:[-._]\d+)?|^claude-3[-._][57]-sonnet/i,
    provider: 'anthropic',
    family: 'claude-sonnet',
    inputPerMTok: 3.0,
    outputPerMTok: 15.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-haiku-4(?:[-._]\d+)?/i,
    provider: 'anthropic',
    family: 'claude-haiku-4.5',
    inputPerMTok: 1.0,
    outputPerMTok: 5.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-3[-._]5-haiku/i,
    provider: 'anthropic',
    family: 'claude-3.5-haiku',
    inputPerMTok: 0.8,
    outputPerMTok: 4.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-3-haiku/i,
    provider: 'anthropic',
    family: 'claude-3-haiku',
    inputPerMTok: 0.25,
    outputPerMTok: 1.25,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },

  // OpenAI GPT-5 / Codex / next-gen families (cache read = 0.10x, no write surcharge)
  {
    match: /^gpt-5[-._]4|^gpt-5[-._]3|^gpt-5[-._]2/i,
    provider: 'openai',
    family: 'gpt-5.2+',
    inputPerMTok: 1.75,
    outputPerMTok: 14.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-5-nano/i,
    provider: 'openai',
    family: 'gpt-5-nano',
    inputPerMTok: 0.05,
    outputPerMTok: 0.4,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-5-mini/i,
    provider: 'openai',
    family: 'gpt-5-mini',
    inputPerMTok: 0.25,
    outputPerMTok: 2.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-5(?:\b|[-._])|^codex/i,
    provider: 'openai',
    family: 'gpt-5',
    inputPerMTok: 1.25,
    outputPerMTok: 10.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4\.1-nano/i,
    provider: 'openai',
    family: 'gpt-4.1-nano',
    inputPerMTok: 0.1,
    outputPerMTok: 0.4,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4\.1-mini/i,
    provider: 'openai',
    family: 'gpt-4.1-mini',
    inputPerMTok: 0.4,
    outputPerMTok: 1.6,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4\.1/i,
    provider: 'openai',
    family: 'gpt-4.1',
    inputPerMTok: 2.0,
    outputPerMTok: 8.0,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4o-mini/i,
    provider: 'openai',
    family: 'gpt-4o-mini',
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    cacheReadMultiplier: 0.5,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4o/i,
    provider: 'openai',
    family: 'gpt-4o',
    inputPerMTok: 2.5,
    outputPerMTok: 10.0,
    cacheReadMultiplier: 0.5,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^o4-mini|^o3-mini/i,
    provider: 'openai',
    family: 'o-mini',
    inputPerMTok: 1.1,
    outputPerMTok: 4.4,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^o3(?:\b|-)/i,
    provider: 'openai',
    family: 'o3',
    inputPerMTok: 2.0,
    outputPerMTok: 8.0,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
];

const PROVIDER_FALLBACKS = {
  anthropic: {
    provider: 'anthropic',
    family: 'anthropic-default',
    inputPerMTok: 3.0,
    outputPerMTok: 15.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
    estimated: true,
  },
  openai: {
    provider: 'openai',
    family: 'openai-default',
    inputPerMTok: 1.75,
    outputPerMTok: 14.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
    estimated: true,
  },
};

function stripProviderPrefix(model) {
  if (typeof model !== 'string') return '';
  const trimmed = model.trim();
  const slashIdx = trimmed.lastIndexOf('/');
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

export function inferProviderFromModel(model, fallback = 'openai') {
  const clean = stripProviderPrefix(model).toLowerCase();
  if (clean.startsWith('claude')) return 'anthropic';
  if (/^(gpt-|o[134](?:\b|-)|codex)/.test(clean)) return 'openai';
  return fallback;
}

/**
 * Look up pricing parameters for a model, supporting optional user overrides.
 */
export function lookupModelPricing(model, { provider, customPricing } = {}) {
  const rawName = typeof model === 'string' ? model.trim() : '';
  const clean = stripProviderPrefix(rawName);
  const resolvedProvider = provider || inferProviderFromModel(clean, 'openai');

  if (customPricing && typeof customPricing === 'object') {
    const override = customPricing[rawName] || customPricing[clean];
    if (override && typeof override.inputPerMTok === 'number') {
      const defaults = PROVIDER_FALLBACKS[resolvedProvider] || PROVIDER_FALLBACKS.openai;
      return {
        provider: override.provider || resolvedProvider,
        family: override.family || clean || 'custom',
        inputPerMTok: override.inputPerMTok,
        outputPerMTok: override.outputPerMTok ?? defaults.outputPerMTok,
        cacheReadMultiplier: override.cacheReadMultiplier ?? defaults.cacheReadMultiplier,
        cacheWrite5mMultiplier: override.cacheWrite5mMultiplier ?? defaults.cacheWrite5mMultiplier,
        cacheWrite1hMultiplier: override.cacheWrite1hMultiplier ?? defaults.cacheWrite1hMultiplier,
        estimated: false,
      };
    }
  }

  for (const rule of MODEL_PRICING_RULES) {
    if (rule.match.test(clean)) {
      return {
        provider: rule.provider,
        family: rule.family,
        inputPerMTok: rule.inputPerMTok,
        outputPerMTok: rule.outputPerMTok,
        cacheReadMultiplier: rule.cacheReadMultiplier,
        cacheWrite5mMultiplier: rule.cacheWrite5mMultiplier,
        cacheWrite1hMultiplier: rule.cacheWrite1hMultiplier,
        estimated: false,
      };
    }
  }

  return { ...(PROVIDER_FALLBACKS[resolvedProvider] || PROVIDER_FALLBACKS.openai) };
}

/**
 * Calculate token costs and cache savings for a single turn.
 */
export function calculateTurnEconomics({
  model,
  provider,
  uncachedInputTokens = 0,
  cacheReadTokens = 0,
  cacheWrite5mTokens = 0,
  cacheWrite1hTokens = 0,
  outputTokens = 0,
  customPricing,
}) {
  const pricing = lookupModelPricing(model, { provider, customPricing });
  const inputRate = pricing.inputPerMTok / 1_000_000;
  const outputRate = pricing.outputPerMTok / 1_000_000;
  const cacheReadRate = inputRate * pricing.cacheReadMultiplier;
  const cacheWrite5mRate = inputRate * pricing.cacheWrite5mMultiplier;
  const cacheWrite1hRate = inputRate * pricing.cacheWrite1hMultiplier;

  const totalInputTokens =
    uncachedInputTokens + cacheReadTokens + cacheWrite5mTokens + cacheWrite1hTokens;

  const actualInputCostUsd =
    uncachedInputTokens * inputRate +
    cacheReadTokens * cacheReadRate +
    cacheWrite5mTokens * cacheWrite5mRate +
    cacheWrite1hTokens * cacheWrite1hRate;

  const noCacheInputCostUsd = totalInputTokens * inputRate;
  const outputCostUsd = outputTokens * outputRate;

  const grossCacheReadSavingsUsd = cacheReadTokens * (inputRate - cacheReadRate);
  const cacheWriteSurchargeUsd =
    cacheWrite5mTokens * (cacheWrite5mRate - inputRate) +
    cacheWrite1hTokens * (cacheWrite1hRate - inputRate);

  const netSavingsUsd = noCacheInputCostUsd - actualInputCostUsd;
  const effectiveInputMultiplier =
    noCacheInputCostUsd > 0 ? actualInputCostUsd / noCacheInputCostUsd : 1;
  const tokenImpliedDiscountRatio =
    noCacheInputCostUsd > 0 ? netSavingsUsd / noCacheInputCostUsd : 0;

  return {
    pricing,
    totalInputTokens,
    actualInputCostUsd,
    noCacheInputCostUsd,
    outputCostUsd,
    totalActualCostUsd: actualInputCostUsd + outputCostUsd,
    totalNoCacheCostUsd: noCacheInputCostUsd + outputCostUsd,
    grossCacheReadSavingsUsd,
    cacheWriteSurchargeUsd,
    netSavingsUsd,
    effectiveInputMultiplier,
    tokenImpliedDiscountRatio,
    maxTheoreticalCacheDiscount: 1 - pricing.cacheReadMultiplier,
  };
}
