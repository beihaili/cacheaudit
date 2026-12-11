import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateTurnEconomics,
  inferProviderFromModel,
  lookupModelPricing,
} from '../src/pricing.mjs';
import {
  fingerprintSecret,
  redactSecret,
  sanitizeText,
  sanitizeUrl,
  validateEndpointUrl,
} from '../src/redact.mjs';

test('pricing: matches Anthropic Claude 5.x (Fable/Opus/Sonnet/Haiku) across hyphenated, dotted, dated, and prefixed IDs', () => {
  // Claude Fable 5.2 vs 5.1 vs 5
  for (const id of ['claude-fable-5-2', 'claude-fable-5.2', 'anthropic/claude-fable-5-2-20261115']) {
    const p = lookupModelPricing(id);
    assert.equal(p.provider, 'anthropic', id);
    assert.equal(p.family, 'claude-fable-5.2', id);
    assert.equal(p.inputPerMTok, 8.0, id);
    assert.equal(p.outputPerMTok, 40.0, id);
    assert.equal(p.cacheReadMultiplier, 0.025, id);
    assert.equal(p.cacheWrite5mMultiplier, 1.25, id);
    assert.equal(p.cacheWrite1hMultiplier, 2.0, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of ['claude-fable-5-1', 'claude-fable-5.1']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-fable-5.1', id);
    assert.equal(p.inputPerMTok, 10.0, id);
    assert.equal(p.outputPerMTok, 50.0, id);
    assert.equal(p.cacheReadMultiplier, 0.025, id);
    assert.equal(p.estimated, false, id);
  }

  // Date suffix -20260601 after claude-fable-5 must NOT falsely match claude-fable-5-2
  for (const id of ['claude-fable-5', 'claude-fable-5.0', 'claude-fable-5-20260601']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-fable-5', id);
    assert.equal(p.inputPerMTok, 10.0, id);
    assert.equal(p.outputPerMTok, 50.0, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.estimated, false, id);
  }

  // Claude Opus 5.5 vs Opus 5
  for (const id of ['claude-opus-5-5', 'claude-opus-5.5', 'anthropic/claude-opus-5-5-20261015']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-opus-5.5', id);
    assert.equal(p.inputPerMTok, 4.0, id);
    assert.equal(p.outputPerMTok, 20.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.cacheWrite5mMultiplier, 1.25, id);
    assert.equal(p.cacheWrite1hMultiplier, 2.0, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of ['claude-opus-5', 'claude-opus-5.0', 'claude-opus-5-max-all', 'claude-opus-5-20260501']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-opus-5', id);
    assert.equal(p.inputPerMTok, 5.0, id);
    assert.equal(p.outputPerMTok, 25.0, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.estimated, false, id);
  }

  // Claude Sonnet 5.5 vs Sonnet 5
  for (const id of ['claude-sonnet-5-5', 'claude-sonnet-5.5', 'anthropic/claude-sonnet-5-5']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-sonnet-5.5', id);
    assert.equal(p.inputPerMTok, 2.0, id);
    assert.equal(p.outputPerMTok, 10.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.cacheWrite5mMultiplier, 1.25, id);
    assert.equal(p.cacheWrite1hMultiplier, 2.0, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of ['claude-sonnet-5', 'claude-sonnet-5.0']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-sonnet-5', id);
    assert.equal(p.inputPerMTok, 2.0, id);
    assert.equal(p.outputPerMTok, 10.0, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.estimated, false, id);
  }

  // Claude Haiku 5.5
  for (const id of ['claude-haiku-5-5', 'claude-haiku-5.5', 'anthropic/claude-haiku-5-5']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'claude-haiku-5.5', id);
    assert.equal(p.inputPerMTok, 0.1, id);
    assert.equal(p.outputPerMTok, 0.5, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.cacheWrite5mMultiplier, 1.25, id);
    assert.equal(p.cacheWrite1hMultiplier, 2.0, id);
    assert.equal(p.estimated, false, id);
  }

  // Vertex AI (@YYYYMMDD), OpenRouter (:variant), and AWS Bedrock (us/eu/apac/global.anthropic.claude-*) IDs
  for (const id of [
    'claude-fable-5-2@20261115',
    'anthropic/claude-fable-5.2:thinking',
    'global.anthropic.claude-fable-5-2-20261115-v1:0',
  ]) {
    const p = lookupModelPricing(id);
    assert.equal(p.provider, 'anthropic', id);
    assert.equal(p.family, 'claude-fable-5.2', id);
    assert.equal(p.inputPerMTok, 8.0, id);
    assert.equal(p.cacheReadMultiplier, 0.025, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of [
    'claude-opus-5-5@20261015',
    'anthropic/claude-opus-5.5:thinking',
    'us.anthropic.claude-opus-5-5-20261015-v1:0',
    'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-5-20261015-v1:0',
  ]) {
    const p = lookupModelPricing(id);
    assert.equal(p.provider, 'anthropic', id);
    assert.equal(p.family, 'claude-opus-5.5', id);
    assert.equal(p.inputPerMTok, 4.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of [
    'claude-sonnet-5-5@20261015',
    'anthropic/claude-sonnet-5.5:beta',
    'eu.anthropic.claude-sonnet-5-5-20261022-v1:0',
    'anthropic.claude-sonnet-5-5-v1:0',
  ]) {
    const p = lookupModelPricing(id);
    assert.equal(p.provider, 'anthropic', id);
    assert.equal(p.family, 'claude-sonnet-5.5', id);
    assert.equal(p.inputPerMTok, 2.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.estimated, false, id);
  }
});

test('pricing: matches Anthropic Claude 4.x and 3.x tiers accurately including Opus 4 vs 4.5+', () => {
  const opus45 = lookupModelPricing('claude-opus-4-5-20251101');
  assert.equal(opus45.provider, 'anthropic');
  assert.equal(opus45.inputPerMTok, 5.0);
  assert.equal(opus45.cacheReadMultiplier, 0.1);
  assert.equal(opus45.estimated, false);

  for (const id of [
    'anthropic/claude-opus-4-6',
    'claude-opus-4-5@20251101',
    'us.anthropic.claude-opus-4-6-v1:0',
    'claude-opus-4-7',
    'claude-opus-4-8',
    'claude-opus-4.8',
  ]) {
    const p = lookupModelPricing(id);
    assert.equal(p.inputPerMTok, 5.0, id);
    assert.equal(p.outputPerMTok, 25.0, id);
    assert.equal(p.estimated, false, id);
  }

  const opus41 = lookupModelPricing('claude-opus-4-1-20250805');
  assert.equal(opus41.inputPerMTok, 15.0);

  for (const id of ['claude-sonnet-4-5', 'claude-sonnet-4-6', 'claude-sonnet-4.6']) {
    const sonnet = lookupModelPricing(id);
    assert.equal(sonnet.inputPerMTok, 3.0, id);
    assert.equal(sonnet.outputPerMTok, 15.0, id);
    assert.equal(sonnet.estimated, false, id);
  }

  const haiku45 = lookupModelPricing('claude-haiku-4-5');
  assert.equal(haiku45.inputPerMTok, 1.0);

  const haiku35 = lookupModelPricing('claude-3-5-haiku-20241022');
  assert.equal(haiku35.inputPerMTok, 0.8);
});

test('pricing: matches OpenAI GPT-6.x, GPT-5.x, GPT-4.1, GPT-4o, o3 and falls back safely', () => {
  // GPT-6.2 Astra ($8/$40, 0.05x) vs GPT-6 Astra ($10/$50, 0.10x)
  for (const id of ['gpt-6.2-astra', 'gpt-6-2-astra', 'openai/gpt-6.2-astra', 'openai/gpt-6.2-astra:extended']) {
    const p = lookupModelPricing(id);
    assert.equal(p.provider, 'openai', id);
    assert.equal(p.family, 'gpt-6.2-astra', id);
    assert.equal(p.inputPerMTok, 8.0, id);
    assert.equal(p.outputPerMTok, 40.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of ['gpt-6-astra', 'gpt-6.0-astra']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'gpt-6-astra', id);
    assert.equal(p.inputPerMTok, 10.0, id);
    assert.equal(p.outputPerMTok, 50.0, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.estimated, false, id);
  }

  // GPT-6.1 / 6.2 Sol ($2/$10, 0.05x) vs GPT-6 Sol ($2/$10, 0.10x)
  for (const id of [
    'gpt-6.1-sol',
    'gpt-6-1-sol',
    'openai/gpt-6.1-sol',
    'gpt-6.1-sol-openai-compact',
    'gpt-6.2-sol',
    'gpt-6-2-sol',
    'gpt-6.1',
    'openai/gpt-6.1:online',
    'gpt-6.2',
  ]) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'gpt-6.1-sol', id);
    assert.equal(p.inputPerMTok, 2.0, id);
    assert.equal(p.outputPerMTok, 10.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of ['gpt-6-sol', 'gpt-6-sol-openai-compact', 'gpt-6', 'gpt-6.0', 'gpt-6-20261001']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'gpt-6-sol', id);
    assert.equal(p.inputPerMTok, 2.0, id);
    assert.equal(p.outputPerMTok, 10.0, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.estimated, false, id);
  }

  // GPT-6.1 Terra ($1/$5, 0.05x) and GPT-6 Luna ($0.10/$0.50, 0.10x) must not be shadowed by gpt-6.1 / gpt-6
  for (const id of ['gpt-6.1-terra', 'gpt-6-1-terra']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'gpt-6.1-terra', id);
    assert.equal(p.inputPerMTok, 1.0, id);
    assert.equal(p.outputPerMTok, 5.0, id);
    assert.equal(p.cacheReadMultiplier, 0.05, id);
    assert.equal(p.estimated, false, id);
  }

  for (const id of ['gpt-6-luna', 'gpt-6.1-luna']) {
    const p = lookupModelPricing(id);
    assert.equal(p.family, 'gpt-6-luna', id);
    assert.equal(p.inputPerMTok, 0.1, id);
    assert.equal(p.outputPerMTok, 0.5, id);
    assert.equal(p.cacheReadMultiplier, 0.1, id);
    assert.equal(p.estimated, false, id);
  }

  // GPT-5.6 Sol/Terra/Luna, GPT-5.5, GPT-5.4/mini/nano, and GPT-5.2/5.3 Codex
  const gpt56Sol = lookupModelPricing('gpt-5.6-sol');
  assert.equal(gpt56Sol.inputPerMTok, 5.0);
  assert.equal(gpt56Sol.outputPerMTok, 30.0);
  assert.equal(gpt56Sol.cacheReadMultiplier, 0.1);

  const gpt56Terra = lookupModelPricing('gpt-5.6-terra');
  assert.equal(gpt56Terra.inputPerMTok, 2.0);
  assert.equal(gpt56Terra.outputPerMTok, 12.0);

  const gpt56Luna = lookupModelPricing('gpt-5.6-luna');
  assert.equal(gpt56Luna.inputPerMTok, 0.2);
  assert.equal(gpt56Luna.outputPerMTok, 1.2);

  const gpt55 = lookupModelPricing('gpt-5.5');
  assert.equal(gpt55.inputPerMTok, 5.0);
  assert.equal(gpt55.outputPerMTok, 30.0);

  const gpt54 = lookupModelPricing('gpt-5.4');
  assert.equal(gpt54.inputPerMTok, 2.5);
  assert.equal(gpt54.outputPerMTok, 15.0);

  const gpt54Mini = lookupModelPricing('gpt-5.4-mini');
  assert.equal(gpt54Mini.inputPerMTok, 0.75);
  assert.equal(gpt54Mini.outputPerMTok, 4.5);

  const gpt54Nano = lookupModelPricing('gpt-5.4-nano');
  assert.equal(gpt54Nano.inputPerMTok, 0.2);
  assert.equal(gpt54Nano.outputPerMTok, 1.25);

  for (const id of ['gpt-5.2-codex', 'gpt-5.3-codex', 'gpt-5-2']) {
    const gpt52 = lookupModelPricing(id);
    assert.equal(gpt52.provider, 'openai', id);
    assert.equal(gpt52.inputPerMTok, 1.75, id);
    assert.equal(gpt52.outputPerMTok, 14.0, id);
    assert.equal(gpt52.cacheReadMultiplier, 0.1, id);
    assert.equal(gpt52.estimated, false, id);
  }

  const gpt41 = lookupModelPricing('gpt-4.1');
  assert.equal(gpt41.inputPerMTok, 2.0);
  assert.equal(gpt41.cacheReadMultiplier, 0.25);

  const gpt4o = lookupModelPricing('gpt-4o');
  assert.equal(gpt4o.inputPerMTok, 2.5);
  assert.equal(gpt4o.cacheReadMultiplier, 0.5);

  const unknown = lookupModelPricing('custom-local-model-v9', { provider: 'openai' });
  assert.equal(unknown.estimated, true);
  assert.equal(unknown.provider, 'openai');

  const unknownPrefixed = lookupModelPricing('anthropic/future-experimental-v1');
  assert.equal(unknownPrefixed.estimated, true);
  assert.equal(unknownPrefixed.provider, 'anthropic');

  const unknownBedrock = lookupModelPricing('us.anthropic.future-experimental-v1:0');
  assert.equal(unknownBedrock.estimated, true);
  assert.equal(unknownBedrock.provider, 'anthropic');

  assert.equal(inferProviderFromModel('us.anthropic.claude-opus-5-5-20261015-v1:0'), 'anthropic');
  assert.equal(inferProviderFromModel('global.anthropic.claude-fable-5-2-v1:0'), 'anthropic');
  assert.equal(inferProviderFromModel('claude-sonnet-5-5'), 'anthropic');
  assert.equal(inferProviderFromModel('claude-sonnet-4-5'), 'anthropic');
  assert.equal(inferProviderFromModel('gpt-6.1-sol'), 'openai');
  assert.equal(inferProviderFromModel('gpt-5.2'), 'openai');
  assert.equal(inferProviderFromModel('codex-mini'), 'openai');
});

test('pricing: supports custom model pricing overrides and accurate turn economics', () => {
  const customPricing = {
    'my-custom-model': {
      provider: 'openai',
      inputPerMTok: 10.0,
      outputPerMTok: 20.0,
      cacheReadMultiplier: 0.2,
    },
  };
  const econ = calculateTurnEconomics({
    model: 'my-custom-model',
    provider: 'openai',
    uncachedInputTokens: 100_000,
    cacheReadTokens: 900_000,
    outputTokens: 50_000,
    customPricing,
  });

  // Uncached: 0.1M * $10 = $1.00; Cache read: 0.9M * $2 = $1.80 -> actual input = $2.80
  // No-cache input: 1.0M * $10 = $10.00 -> net savings = $7.20 (72% discount)
  assert.equal(econ.pricing.estimated, false);
  assert.ok(Math.abs(econ.actualInputCostUsd - 2.8) < 1e-9);
  assert.ok(Math.abs(econ.noCacheInputCostUsd - 10.0) < 1e-9);
  assert.ok(Math.abs(econ.netSavingsUsd - 7.2) < 1e-9);
  assert.ok(Math.abs(econ.tokenImpliedDiscountRatio - 0.72) < 1e-9);
  assert.ok(Math.abs(econ.outputCostUsd - 1.0) < 1e-9);
});

test('pricing: Anthropic cache write surcharge reduces net savings accurately', () => {
  const econ = calculateTurnEconomics({
    model: 'claude-sonnet-4-5', // $3/M input, 0.1x read, 1.25x 5m write, 2.0x 1h write
    provider: 'anthropic',
    uncachedInputTokens: 0,
    cacheReadTokens: 500_000,
    cacheWrite5mTokens: 400_000,
    cacheWrite1hTokens: 100_000,
    outputTokens: 0,
  });

  // No-cache: 1.0M * $3 = $3.00
  // Actual: 0.5M * $0.30 ($0.15) + 0.4M * $3.75 ($1.50) + 0.1M * $6.00 ($0.60) = $2.25
  // Gross read savings: 0.5M * $2.70 = $1.35
  // Write surcharge: 0.4M * $0.75 ($0.30) + 0.1M * $3.00 ($0.30) = $0.60
  // Net savings: $1.35 - $0.60 = $0.75
  assert.ok(Math.abs(econ.actualInputCostUsd - 2.25) < 1e-9);
  assert.ok(Math.abs(econ.grossCacheReadSavingsUsd - 1.35) < 1e-9);
  assert.ok(Math.abs(econ.cacheWriteSurchargeUsd - 0.6) < 1e-9);
  assert.ok(Math.abs(econ.netSavingsUsd - 0.75) < 1e-9);

  // Dec 2026 Claude Fable 5.2 ($8/$40, 0.025x cache read = $0.20/M, 97.5% max discount)
  const fableEcon = calculateTurnEconomics({
    model: 'claude-fable-5-2',
    uncachedInputTokens: 0,
    cacheReadTokens: 1_000_000,
    outputTokens: 100_000,
  });
  assert.ok(Math.abs(fableEcon.actualInputCostUsd - 0.2) < 1e-9);
  assert.ok(Math.abs(fableEcon.noCacheInputCostUsd - 8.0) < 1e-9);
  assert.ok(Math.abs(fableEcon.netSavingsUsd - 7.8) < 1e-9);
  assert.ok(Math.abs(fableEcon.outputCostUsd - 4.0) < 1e-9);
  assert.ok(Math.abs(fableEcon.maxTheoreticalCacheDiscount - 0.975) < 1e-9);

  // Dec 2026 GPT-6.1 Sol ($2/$10, 0.05x cache read = $0.10/M, 95% max discount)
  const solEcon = calculateTurnEconomics({
    model: 'gpt-6.1-sol',
    uncachedInputTokens: 0,
    cacheReadTokens: 1_000_000,
    outputTokens: 100_000,
  });
  assert.ok(Math.abs(solEcon.actualInputCostUsd - 0.1) < 1e-9);
  assert.ok(Math.abs(solEcon.noCacheInputCostUsd - 2.0) < 1e-9);
  assert.ok(Math.abs(solEcon.netSavingsUsd - 1.9) < 1e-9);
  assert.ok(Math.abs(solEcon.outputCostUsd - 1.0) < 1e-9);
  assert.ok(Math.abs(solEcon.maxTheoreticalCacheDiscount - 0.95) < 1e-9);
});

test('redact: masks secrets without leaking raw substrings and validates URLs', () => {
  const secret = 'ca-demo-secret-key-998877665544';
  const fp = fingerprintSecret(secret);
  assert.match(fp, /^sha256:[0-9a-f]{12}$/);
  assert.equal(fp.includes('9988'), false);

  const masked = redactSecret(secret);
  assert.equal(masked.includes(secret), false);
  assert.equal(masked.includes('998877'), false);
  assert.match(masked, /REDACTED/);

  const mockSk = ['sk', 'mock1234567890abcd'].join('-');
  const dirty = `Failed auth with x-api-key: ${secret} and Authorization: Bearer tok-abcdef1234567890 and key ${mockSk}`;
  const clean = sanitizeText(dirty, [secret]);
  assert.equal(clean.includes(secret), false);
  assert.equal(clean.includes('tok-abcdef1234567890'), false);
  assert.equal(clean.includes(mockSk), false);
  assert.match(clean, /\[REDACTED\]/);

  const sanitizedUrl = sanitizeUrl('https://user:pass@api.example.com/v1/messages?api_key=mysecret&foo=bar', ['mysecret']);
  assert.equal(sanitizedUrl.includes('pass'), false);
  assert.equal(sanitizedUrl.includes('mysecret'), false);
  assert.match(sanitizedUrl, /foo=bar/);

  assert.throws(() => validateEndpointUrl('ftp://api.example.com/v1'), /Unsupported endpoint protocol/);
  assert.throws(() => validateEndpointUrl('https://user:pass@api.example.com/v1'), /must not embed credentials/);
  assert.throws(() => validateEndpointUrl('not-a-url'), /Invalid endpoint URL/);
});
