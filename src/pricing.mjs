/**
 * Reference public list pricing (USD per 1,000,000 tokens).
 * Used for offline estimation of prompt-cache savings, effective discount ratio,
 * and warm-turn cache-miss bleed. Users may pass custom overrides at runtime.
 */

const MODEL_PRICING_RULES = [
  // Anthropic Claude 5.x families (5m write = 1.25x, 1h write = 2.00x; read varies 0.025x–0.10x by tier)
  {
    // Claude Fable 5.2 ($8/$40, cache read $0.20 = 0.025x)
    match: /^claude-fable-5[-._][23456789](?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-fable-5.2',
    inputPerMTok: 8.0,
    outputPerMTok: 40.0,
    cacheReadMultiplier: 0.025,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    // Claude Fable 5.1 ($10/$50, cache read $0.25 = 0.025x)
    match: /^claude-fable-5[-._]1(?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-fable-5.1',
    inputPerMTok: 10.0,
    outputPerMTok: 50.0,
    cacheReadMultiplier: 0.025,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    // Claude Fable 5 ($10/$50, cache read $1.00 = 0.10x)
    match: /^claude-fable(?:-5)?(?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-fable-5',
    inputPerMTok: 10.0,
    outputPerMTok: 50.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    // Claude Opus 5.5 ($4/$20, cache read $0.20 = 0.05x)
    match: /^claude-opus-5[-._][56789](?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-opus-5.5',
    inputPerMTok: 4.0,
    outputPerMTok: 20.0,
    cacheReadMultiplier: 0.05,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    // Claude Opus 5 ($5/$25, cache read $0.50 = 0.10x)
    match: /^claude-opus-5(?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-opus-5',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },

  // Anthropic Claude 4.x & 3.x families (cache read = 0.10x, 5m write = 1.25x, 1h write = 2.00x)
  {
    match: /^claude-opus-4[-._][56789](?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-opus-4.5+',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-opus-4(?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-opus-4',
    inputPerMTok: 15.0,
    outputPerMTok: 75.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    match: /^claude-(?:3[-._])?opus/i,
    provider: 'anthropic',
    family: 'claude-3-opus',
    inputPerMTok: 15.0,
    outputPerMTok: 75.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    // Claude Sonnet 5.5 ($2/$10, cache read $0.10 = 0.05x)
    match: /^claude-sonnet-5[-._][56789](?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-sonnet-5.5',
    inputPerMTok: 2.0,
    outputPerMTok: 10.0,
    cacheReadMultiplier: 0.05,
    cacheWrite5mMultiplier: 1.25,
    cacheWrite1hMultiplier: 2.0,
  },
  {
    // Claude Sonnet 5 ($2/$10, cache read $0.20 = 0.10x)
    match: /^claude-sonnet-5(?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-sonnet-5',
    inputPerMTok: 2.0,
    outputPerMTok: 10.0,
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
    // Claude Haiku 5.5 base tier <=100K ($0.10/$0.50, cache read $0.01 = 0.10x)
    match: /^claude-haiku-5(?=$|[-._@:])/i,
    provider: 'anthropic',
    family: 'claude-haiku-5.5',
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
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

  // OpenAI GPT-6.x families (base <272K tier; sub-tiers ordered before generic version matches)
  {
    // GPT-6.2 Astra ($8/$40, cached input $0.40 = 0.05x)
    match: /^gpt-6[-._][23456789][-._]astra(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-6.2-astra',
    inputPerMTok: 8.0,
    outputPerMTok: 40.0,
    cacheReadMultiplier: 0.05,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-6 Astra ($10/$50, cached input $1.00 = 0.10x)
    match: /^gpt-6(?:[-._][01])?[-._]astra(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-6-astra',
    inputPerMTok: 10.0,
    outputPerMTok: 50.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-6 Luna ($0.10/$0.50, cached input $0.01 = 0.10x)
    match: /^gpt-6(?:[-._]\d+)?[-._]luna(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-6-luna',
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-6.1 Terra ($1/$5, cached input $0.05 = 0.05x)
    match: /^gpt-6(?:[-._]\d+)?[-._]terra(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-6.1-terra',
    inputPerMTok: 1.0,
    outputPerMTok: 5.0,
    cacheReadMultiplier: 0.05,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-6.1 / GPT-6.2 Sol ($2/$10, cached input $0.10 = 0.05x)
    match: /^gpt-6[-._][123456789](?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-6.1-sol',
    inputPerMTok: 2.0,
    outputPerMTok: 10.0,
    cacheReadMultiplier: 0.05,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-6 Sol ($2/$10, cached input $0.20 = 0.10x)
    match: /^gpt-6(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-6-sol',
    inputPerMTok: 2.0,
    outputPerMTok: 10.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },

  // OpenAI GPT-5.x / Codex families (cache read = 0.10x)
  {
    // GPT-5.6 Terra ($2/$12, cached input $0.20 = 0.10x)
    match: /^gpt-5[-._]6[-._]terra(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.6-terra',
    inputPerMTok: 2.0,
    outputPerMTok: 12.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-5.6 Luna ($0.20/$1.20, cached input $0.02 = 0.10x)
    match: /^gpt-5[-._]6[-._]luna(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.6-luna',
    inputPerMTok: 0.2,
    outputPerMTok: 1.2,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-5.6 Sol & GPT-5.5 ($5/$30, cached input $0.50 = 0.10x)
    match: /^gpt-5[-._][56](?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.6-sol',
    inputPerMTok: 5.0,
    outputPerMTok: 30.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-5.4 Nano ($0.20/$1.25, cached input $0.02 = 0.10x)
    match: /^gpt-5[-._]4[-._]nano(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.4-nano',
    inputPerMTok: 0.2,
    outputPerMTok: 1.25,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-5.4 Mini ($0.75/$4.50, cached input $0.075 = 0.10x)
    match: /^gpt-5[-._]4[-._]mini(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.4-mini',
    inputPerMTok: 0.75,
    outputPerMTok: 4.5,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-5.4 ($2.50/$15.00, cached input $0.25 = 0.10x)
    match: /^gpt-5[-._]4(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.4',
    inputPerMTok: 2.5,
    outputPerMTok: 15.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    // GPT-5.2 & GPT-5.3 / GPT-5.3 Codex ($1.75/$14.00, cached input $0.175 = 0.10x)
    match: /^gpt-5[-._][23](?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5.2+',
    inputPerMTok: 1.75,
    outputPerMTok: 14.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-5(?:[-._][01])?[-._]nano(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5-nano',
    inputPerMTok: 0.05,
    outputPerMTok: 0.4,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-5(?:[-._][01])?[-._](?:codex[-._])?mini(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-5-mini',
    inputPerMTok: 0.25,
    outputPerMTok: 2.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-5(?=$|[-._@:])|^codex/i,
    provider: 'openai',
    family: 'gpt-5',
    inputPerMTok: 1.25,
    outputPerMTok: 10.0,
    cacheReadMultiplier: 0.1,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },

  // OpenAI GPT-4.x & o-series families
  {
    match: /^gpt-4[-._]1[-._]nano(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-4.1-nano',
    inputPerMTok: 0.1,
    outputPerMTok: 0.4,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4[-._]1[-._]mini(?=$|[-._@:])/i,
    provider: 'openai',
    family: 'gpt-4.1-mini',
    inputPerMTok: 0.4,
    outputPerMTok: 1.6,
    cacheReadMultiplier: 0.25,
    cacheWrite5mMultiplier: 1.0,
    cacheWrite1hMultiplier: 1.0,
  },
  {
    match: /^gpt-4[-._]1(?=$|[-._@:])/i,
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
    match: /^o3(?=$|[-._@:])/i,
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
  const afterSlash = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return afterSlash.replace(/^(?:[a-z0-9-]+\.)*(?:anthropic|openai)\./i, '');
}

export function inferProviderFromModel(model, fallback = 'openai') {
  const raw = typeof model === 'string' ? model.trim().toLowerCase() : '';
  const clean = stripProviderPrefix(raw);
  if (clean.startsWith('claude') || /(?:^|[/.])anthropic[/.]/.test(raw)) return 'anthropic';
  if (
    /^(gpt-|chatgpt-|o[1345](?=$|[-._@:])|codex)/.test(clean) ||
    /(?:^|[/.])openai[/.]/.test(raw)
  ) {
    return 'openai';
  }
  return fallback;
}

/**
 * Look up pricing parameters for a model, supporting optional user overrides.
 */
export function lookupModelPricing(model, { provider, customPricing } = {}) {
  const rawName = typeof model === 'string' ? model.trim() : '';
  const slashIdx = rawName.lastIndexOf('/');
  const afterSlash = slashIdx >= 0 ? rawName.slice(slashIdx + 1) : rawName;
  const clean = stripProviderPrefix(rawName);
  const resolvedProvider = provider || inferProviderFromModel(rawName, 'openai');

  if (customPricing && typeof customPricing === 'object') {
    const override = customPricing[rawName] || customPricing[afterSlash] || customPricing[clean];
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
