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

test('pricing: matches Anthropic Claude tiers accurately including Opus 4 vs 4.5+', () => {
  const opus45 = lookupModelPricing('claude-opus-4-5-20251101');
  assert.equal(opus45.provider, 'anthropic');
  assert.equal(opus45.inputPerMTok, 5.0);
  assert.equal(opus45.cacheReadMultiplier, 0.1);
  assert.equal(opus45.estimated, false);

  const opus46 = lookupModelPricing('anthropic/claude-opus-4-6');
  assert.equal(opus46.inputPerMTok, 5.0);

  const opus41 = lookupModelPricing('claude-opus-4-1-20250805');
  assert.equal(opus41.inputPerMTok, 15.0);

  const sonnet = lookupModelPricing('claude-sonnet-4-5');
  assert.equal(sonnet.inputPerMTok, 3.0);
  assert.equal(sonnet.outputPerMTok, 15.0);

  const haiku45 = lookupModelPricing('claude-haiku-4-5');
  assert.equal(haiku45.inputPerMTok, 1.0);

  const haiku35 = lookupModelPricing('claude-3-5-haiku-20241022');
  assert.equal(haiku35.inputPerMTok, 0.8);
});

test('pricing: matches OpenAI GPT-5, GPT-4.1, GPT-4o, o3 and falls back safely', () => {
  const gpt52 = lookupModelPricing('gpt-5.2-codex');
  assert.equal(gpt52.provider, 'openai');
  assert.equal(gpt52.inputPerMTok, 1.75);
  assert.equal(gpt52.cacheReadMultiplier, 0.1);
  assert.equal(gpt52.estimated, false);

  const gpt41 = lookupModelPricing('gpt-4.1');
  assert.equal(gpt41.inputPerMTok, 2.0);
  assert.equal(gpt41.cacheReadMultiplier, 0.25);

  const gpt4o = lookupModelPricing('gpt-4o');
  assert.equal(gpt4o.inputPerMTok, 2.5);
  assert.equal(gpt4o.cacheReadMultiplier, 0.5);

  const unknown = lookupModelPricing('custom-local-model-v9', { provider: 'openai' });
  assert.equal(unknown.estimated, true);
  assert.equal(unknown.provider, 'openai');

  assert.equal(inferProviderFromModel('claude-sonnet-4-5'), 'anthropic');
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
