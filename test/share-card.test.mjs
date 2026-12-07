import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { parseEd25519PublicKey, signReceipt, verifyReceipt } from '../src/receipt.mjs';
import {
  escapeXml,
  extractShareCardModel,
  normalizeCardTheme,
  renderShareCard,
} from '../src/share-card.mjs';

function assertCleanStandaloneSvg(svg) {
  assert.match(svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg.trimEnd(), /<\/svg>$/);

  // Zero external fonts, images, scripts, foreignObjects, or event handlers
  assert.equal(/<script\b/i.test(svg), false, 'SVG must never contain <script>');
  assert.equal(/<image\b/i.test(svg), false, 'SVG must never contain <image>');
  assert.equal(/<foreignObject\b/i.test(svg), false, 'SVG must never contain <foreignObject>');
  assert.equal(/@import\b/i.test(svg), false, 'SVG must never contain CSS @import');
  assert.equal(
    /<[A-Za-z][^>]*\son[a-z]+\s*=/i.test(svg),
    false,
    'SVG elements must never contain inline event handler attributes'
  );
  assert.equal(/url\(\s*['"]?https?:/i.test(svg), false, 'SVG must never reference remote url()');
  assert.equal(/(?:xlink:)?href\s*=\s*['"]https?:/i.test(svg), false, 'SVG must never reference external href');

  // Only http(s) URL allowed in the entire document is the standard SVG XML namespace
  const withoutXmlns = svg.replace('xmlns="http://www.w3.org/2000/svg"', '');
  assert.equal(/https?:\/\//i.test(withoutXmlns), false, 'SVG must contain zero external HTTP(S) URLs');

  // Zero broken numbers or undefined interpolations
  assert.equal(/\bNaN\b/.test(svg), false, 'SVG must not contain NaN');
  assert.equal(/\bInfinity\b/.test(svg), false, 'SVG must not contain Infinity');
  assert.equal(/\bundefined\b/.test(svg), false, 'SVG must not contain undefined');

  // Verify XML tag balance with a lightweight structural check
  const stripped = svg
    .replace(/<\?xml[^?]*\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const tagRegex = /<\/?([A-Za-z_][A-Za-z0-9:_-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let match;
  while ((match = tagRegex.exec(stripped)) !== null) {
    const full = match[0];
    const tagName = match[1];
    const selfClosing = match[2] === '/';
    if (full.startsWith('</')) {
      const open = stack.pop();
      assert.equal(open, tagName, `Mismatched XML closing tag </${tagName}> for <${open}>`);
    } else if (!selfClosing) {
      stack.push(tagName);
    }
  }
  assert.deepEqual(stack, [], `Unclosed XML tags remaining: ${stack.join(', ')}`);
}

function makeSampleAnalyzeReport(overrides = {}) {
  return {
    mode: 'analyze',
    schemaVersion: '1.0',
    timestamp: '2026-12-07T15:30:00.000Z',
    filters: { source: 'all', days: 30, since: null, until: null },
    summary: {
      filesScanned: 18,
      sessionsAnalyzed: 42,
      turnsAnalyzed: 412,
      warmTurnsAnalyzed: 370,
      malformedLines: 0,
      unreadableFiles: 0,
      tokens: {
        totalInput: 2_450_000,
        cacheRead: 2_116_800,
        cacheWrite5m: 196_000,
        cacheWrite1h: 14_000,
        uncachedInput: 123_200,
        output: 85_000,
      },
      cacheHitRate: 0.864,
      warmCacheHitRate: 0.912,
      actualInputCostUsd: 25.55,
      noCacheInputCostUsd: 168.4,
      totalActualCostUsd: 38.3,
      totalNoCacheCostUsd: 181.15,
      grossCacheReadSavingsUsd: 146.1,
      cacheWriteSurchargeUsd: 3.25,
      estimatedSavingsUsd: 142.85,
      effectiveInputMultiplier: 0.1517,
      effectiveDiscountRatio: 0.8483,
      cacheMissBleedUsd: 1.24,
      cacheMissBleedTokens: 45_000,
      bleedEvents: 2,
      healthStatus: 'healthy',
    },
    bySource: {
      claude: { enabled: true, turns: 310 },
      codex: { enabled: true, turns: 102 },
    },
    byModel: [
      { model: 'claude-sonnet-4-5', provider: 'anthropic', turns: 310 },
      { model: 'gpt-5.2-codex', provider: 'openai', turns: 102 },
    ],
    ...overrides,
  };
}

function makeSampleProbeReport(overrides = {}) {
  return {
    mode: 'probe',
    schemaVersion: '1.0',
    timestamp: '2026-12-07T16:45:12.000Z',
    probeRunId: 'probe-card-01',
    provider: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    requestedModel: 'claude-sonnet-4-5',
    resolvedModel: 'claude-sonnet-4-5-20250929',
    keyFingerprint: 'sha256:abcdef123456',
    verdict: 'pass',
    verdictSummary: 'Prompt-cache pass-through verified across two identical-prefix turns.',
    reasons: ['cache_pass_through_verified'],
    notes: [],
    metrics: {
      cachePassThroughRatio: 0.9901,
      prefixCoverageRatio: 1.0,
      tokenImpliedDiscountRatio: 0.8911,
      billedDiscountRatio: null,
      effectiveDiscountRatio: 0.8911,
      effectiveInputMultiplier: 0.1089,
      maxTheoreticalCacheDiscount: 0.9,
      ttftTurn1Ms: 800,
      ttftTurn2Ms: 240,
      ttftSpeedupRatio: 3.33,
      turn1LatencyMs: 900,
      turn2LatencyMs: 290,
      estimatedProbeCostUsd: 0.00912,
      totalProbeDurationMs: 1490,
    },
    pricing: {
      family: 'claude-sonnet-4.5',
      inputPerMTok: 3.0,
      outputPerMTok: 15.0,
      cacheReadMultiplier: 0.1,
      estimated: false,
    },
    turns: {
      turn1: {
        status: 200,
        streamed: true,
        usage: {
          uncachedInputTokens: 20,
          cacheReadTokens: 0,
          cacheWrite5mTokens: 2200,
          cacheWrite1hTokens: 0,
          outputTokens: 5,
          totalInputTokens: 2220,
        },
      },
      turn2: {
        status: 200,
        streamed: true,
        usage: {
          uncachedInputTokens: 22,
          cacheReadTokens: 2200,
          cacheWrite5mTokens: 0,
          cacheWrite1hTokens: 0,
          outputTokens: 5,
          totalInputTokens: 2222,
        },
      },
    },
    ...overrides,
  };
}

test('share-card: escapeXml escapes all XML entities and strips illegal control characters', () => {
  const raw = `A & B <script attr="1"> 'single' \u0000\u0007\u001F ok`;
  const escaped = escapeXml(raw);
  assert.equal(
    escaped,
    'A &amp; B &lt;script attr=&quot;1&quot;&gt; &apos;single&apos;  ok'
  );
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(escaped.includes('\u0000'), false);
});

test('share-card: renders sleek dark and light themes with distinct palettes, required metrics, and zero external assets', () => {
  const report = makeSampleAnalyzeReport();

  const darkSvg = renderShareCard(report, { theme: 'dark' });
  const lightSvg = renderShareCard(report, { theme: 'light' });

  assertCleanStandaloneSvg(darkSvg);
  assertCleanStandaloneSvg(lightSvg);

  // Distinct theme attributes, palettes, and collision-free <defs> IDs
  assert.match(darkSvg, /data-theme="dark"/);
  assert.match(lightSvg, /data-theme="light"/);
  assert.match(darkSvg, /id="ca-dark-bg"/);
  assert.match(lightSvg, /id="ca-light-bg"/);
  assert.match(darkSvg, /#070B14/);
  assert.match(lightSvg, /#F8FAFC/);
  assert.notEqual(darkSvg, lightSvg);

  // Required metrics: cache hit rate, estimated USD savings, effective multiplier, audit timestamp
  for (const svg of [darkSvg, lightSvg]) {
    assert.match(svg, /86\.4%/);
    assert.match(svg, /\$142\.85/);
    assert.match(svg, /0\.15x/);
    assert.match(svg, /AUDITED 2026-12-07 15:30:00 UTC/);
    assert.match(svg, /HEALTHY/);
    assert.match(svg, /LOCAL AUDIT/);
    assert.equal(svg.includes('VERIFIED · Ed25519'), false);
  }

  assert.equal(normalizeCardTheme(undefined), 'dark');
  assert.equal(normalizeCardTheme('LIGHT'), 'light');
  assert.throws(() => normalizeCardTheme('neon'), /Invalid theme/);
});

test('share-card: XML-escapes adversarial inputs and redacts leaked secrets before rendering', () => {
  const secretSk = ['sk', 'svgtestsecret99887766'].join('-');
  const maliciousReport = makeSampleAnalyzeReport({
    byModel: [
      {
        model: `<script>alert("xss")</script>&'model'`,
        provider: 'anthropic',
        turns: 10,
      },
    ],
  });

  const svg = renderShareCard(maliciousReport, {
    theme: 'dark',
    title: `Team <A&B> "Prod" '1'`,
    label: `Auth ${secretSk} & <img src=x onerror=alert(1)>`,
    secrets: [secretSk],
  });

  assertCleanStandaloneSvg(svg);
  assert.equal(svg.includes('<script>'), false);
  assert.equal(svg.includes('<img'), false);
  assert.equal(svg.includes(secretSk), false);
  assert.match(svg, /&lt;A&amp;B&gt;/);
  assert.match(svg, /&quot;Prod&quot;/);
  assert.match(svg, /&apos;1&apos;/);
  assert.match(svg, /\[REDACTED\]/);
});

test('share-card: renders Verified Ed25519 badge for valid receipts and rejects tampered or spoofed receipts', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = parseEd25519PublicKey(publicKey);
  const report = makeSampleProbeReport();

  const validReceipt = signReceipt(
    {
      version: 1,
      type: 'audit',
      id: 'gw-rcpt-42',
      mode: 'probe',
      probeRunId: 'probe-card-01',
      verdict: 'pass',
      issuedAt: '2026-12-07T16:45:12.000Z',
    },
    privateKey
  );

  // Valid Ed25519 receipt via inline { receipt, publicKey }
  const verifiedSvg = renderShareCard(report, {
    theme: 'dark',
    receipt: validReceipt,
    publicKey: pub.publicKeySpkiPem,
  });
  assertCleanStandaloneSvg(verifiedSvg);
  assert.match(verifiedSvg, /data-verified="verified"/);
  assert.match(verifiedSvg, /VERIFIED · Ed25519/);
  assert.match(verifiedSvg, new RegExp(`kid:${pub.keyId}`));
  assert.match(verifiedSvg, /99\.0%/);
  assert.match(verifiedSvg, /0\.11x/);
  assert.match(verifiedSvg, /\$0\.0059/);
  assert.match(verifiedSvg, /AUDITED 2026-12-07 16:45:12 UTC/);

  // Tampered receipt must NEVER display Verified badge
  const tamperedReceipt = structuredClone(validReceipt);
  tamperedReceipt.payload.verdict = 'skimming';
  const tamperedVerification = verifyReceipt(tamperedReceipt, pub.publicKeyHex, { report });
  assert.equal(tamperedVerification.verified, false);

  const tamperedSvg = renderShareCard(report, {
    theme: 'light',
    receiptVerification: tamperedVerification,
  });
  assertCleanStandaloneSvg(tamperedSvg);
  assert.match(tamperedSvg, /data-verified="invalid"/);
  assert.match(tamperedSvg, /SIG INVALID/);
  assert.equal(tamperedSvg.includes('VERIFIED · Ed25519'), false);

  // Spoofed report.receiptVerification field in raw report JSON must be ignored!
  const spoofedReport = makeSampleAnalyzeReport({
    receiptVerification: {
      verified: true,
      status: 'verified',
      keyId: 'deadbeef12345678',
    },
  });
  const spoofedSvg = renderShareCard(spoofedReport, { theme: 'dark' });
  assertCleanStandaloneSvg(spoofedSvg);
  assert.match(spoofedSvg, /data-verified="local"/);
  assert.match(spoofedSvg, /LOCAL AUDIT/);
  assert.equal(spoofedSvg.includes('VERIFIED · Ed25519'), false);
  assert.equal(spoofedSvg.includes('deadbeef12345678'), false);
});

test('share-card: gracefully handles zero-data analyze reports and negative write-overhead savings', () => {
  const emptyReport = makeSampleAnalyzeReport({
    summary: {
      filesScanned: 0,
      sessionsAnalyzed: 0,
      turnsAnalyzed: 0,
      warmTurnsAnalyzed: 0,
      tokens: {
        totalInput: 0,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        uncachedInput: 0,
        output: 0,
      },
      cacheHitRate: 0,
      warmCacheHitRate: 0,
      actualInputCostUsd: 0,
      noCacheInputCostUsd: 0,
      estimatedSavingsUsd: 0,
      effectiveInputMultiplier: 1,
      effectiveDiscountRatio: 0,
      cacheMissBleedUsd: 0,
      bleedEvents: 0,
      healthStatus: 'no_data',
    },
    byModel: [],
  });
  const emptySvg = renderShareCard(emptyReport, { theme: 'light' });
  assertCleanStandaloneSvg(emptySvg);
  assert.match(emptySvg, /NO DATA/);
  assert.match(emptySvg, /\$0\.00/);
  assert.match(emptySvg, /1\.00x/);

  const overheadReport = makeSampleAnalyzeReport({
    summary: {
      ...makeSampleAnalyzeReport().summary,
      estimatedSavingsUsd: -0.6,
      effectiveInputMultiplier: 1.25,
      effectiveDiscountRatio: -0.25,
      healthStatus: 'bleeding',
    },
  });
  const model = extractShareCardModel(overheadReport);
  assert.equal(model.savingsDisplay, '-$0.60');
  assert.equal(model.multiplierDisplay, '1.25x');
  assert.match(model.multiplierSubtext, /write overhead/);
  const overheadSvg = renderShareCard(overheadReport, { theme: 'dark' });
  assertCleanStandaloneSvg(overheadSvg);
  assert.match(overheadSvg, /-\$0\.60/);
  assert.match(overheadSvg, /BLEEDING/);
});
