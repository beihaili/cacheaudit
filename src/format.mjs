function useAnsi(color) {
  if (typeof color === 'boolean') return color;
  if (process.env.NO_COLOR !== undefined) return false;
  return Boolean(process.stdout.isTTY);
}

function paint(text, code, enabled) {
  return enabled ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function fmtPct(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return 'n/a';
  return `${(ratio * 100).toFixed(1)}%`;
}

function fmtUsd(amount) {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'n/a';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  if (abs > 0 && abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  return `${sign}$${abs.toFixed(2)}`;
}

function fmtInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

function fmtMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'n/a';
  return `${ms.toFixed(0)} ms`;
}

function fmtMultiplier(mult) {
  if (mult === null || mult === undefined || !Number.isFinite(mult)) return 'n/a';
  return `${mult.toFixed(2)}x`;
}

function renderBar(ratio, width = 20) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const filled = Math.round(clamped * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
}

export function formatProbeReport(report, { color } = {}) {
  const ansi = useAnsi(color);
  const verdictUpper = report.verdict.toUpperCase();
  const verdictCode =
    report.verdict === 'pass' ? '32;1' : report.verdict === 'warn' ? '33;1' : '31;1';

  const lines = [];
  lines.push(paint('cacheaudit --probe', '1', ansi));
  lines.push(`Verdict          : ${paint(verdictUpper, verdictCode, ansi)}`);
  lines.push(`Summary          : ${report.verdictSummary}`);
  lines.push(`Provider / Model : ${report.provider} / ${report.resolvedModel}`);
  lines.push(`Endpoint         : ${report.endpoint}`);
  if (report.keyFingerprint) {
    lines.push(`Key Fingerprint  : ${report.keyFingerprint}`);
  }
  lines.push('');
  lines.push(paint('Metrics', '1', ansi));
  lines.push(
    `  Cache Pass-Through : ${fmtPct(report.metrics.cachePassThroughRatio)} ${renderBar(report.metrics.cachePassThroughRatio)}`
  );
  lines.push(`  Prefix Coverage    : ${fmtPct(report.metrics.prefixCoverageRatio)}`);
  lines.push(
    `  Effective Discount : ${fmtPct(report.metrics.effectiveDiscountRatio)} (effective input ${fmtMultiplier(report.metrics.effectiveInputMultiplier)})`
  );
  if (report.metrics.billedDiscountRatio !== null) {
    lines.push(
      `  Billed Discount    : ${fmtPct(report.metrics.billedDiscountRatio)} (token-implied ${fmtPct(report.metrics.tokenImpliedDiscountRatio)})`
    );
  }
  const speedupStr =
    report.metrics.ttftSpeedupRatio !== null
      ? ` (${report.metrics.ttftSpeedupRatio.toFixed(2)}x)`
      : '';
  lines.push(
    `  TTFT (T1 -> T2)    : ${fmtMs(report.metrics.ttftTurn1Ms)} -> ${fmtMs(report.metrics.ttftTurn2Ms)}${speedupStr}`
  );
  lines.push(`  Probe Duration     : ${fmtMs(report.metrics.totalProbeDurationMs)}`);
  lines.push(
    `  Est. Probe Cost    : ${fmtUsd(report.metrics.estimatedProbeCostUsd)}${report.pricing.estimated ? ' (estimated tier pricing)' : ''}`
  );

  lines.push('');
  lines.push(paint('Turn Breakdown', '1', ansi));
  for (const label of ['turn1', 'turn2']) {
    const t = report.turns[label];
    const u = t.usage;
    const writeTotal = u.cacheWrite5mTokens + u.cacheWrite1hTokens;
    lines.push(
      `  ${label.toUpperCase()} : total_in=${fmtInt(u.totalInputTokens)} | cache_read=${fmtInt(u.cacheReadTokens)} | cache_write=${fmtInt(writeTotal)} | uncached=${fmtInt(u.uncachedInputTokens)} | out=${fmtInt(u.outputTokens)} | ttft=${fmtMs(t.ttftMs)}`
    );
  }

  if (report.reasons?.length) {
    lines.push('');
    lines.push(`Signals          : ${report.reasons.join(', ')}`);
  }

  return `${lines.join('\n')}\n`;
}

export function formatAnalyzeReport(report, { color } = {}) {
  const ansi = useAnsi(color);
  const s = report.summary;
  const statusCode =
    s.healthStatus === 'healthy'
      ? '32;1'
      : s.healthStatus === 'degraded'
        ? '33;1'
        : s.healthStatus === 'bleeding'
          ? '31;1'
          : '36;1';

  const lines = [];
  lines.push(paint('cacheaudit --analyze', '1', ansi));
  lines.push(`Status           : ${paint(s.healthStatus.toUpperCase(), statusCode, ansi)}`);
  lines.push(
    `Scope            : source=${report.filters.source} | files=${fmtInt(s.filesScanned)} | sessions=${fmtInt(s.sessionsAnalyzed)} | turns=${fmtInt(s.turnsAnalyzed)} (warm=${fmtInt(s.warmTurnsAnalyzed)})`
  );
  if (report.filters.since || report.filters.until) {
    lines.push(
      `Window           : ${report.filters.since || 'start'} .. ${report.filters.until || 'now'}`
    );
  }

  if (s.turnsAnalyzed === 0) {
    lines.push('');
    lines.push('No usage records found in scanned Claude Code / Codex log directories.');
    return `${lines.join('\n')}\n`;
  }

  lines.push('');
  lines.push(paint('Cache Performance', '1', ansi));
  lines.push(
    `  Real Cache Hit Rate : ${fmtPct(s.cacheHitRate)} ${renderBar(s.cacheHitRate)}`
  );
  lines.push(
    `  Warm-Turn Hit Rate  : ${fmtPct(s.warmCacheHitRate)} ${renderBar(s.warmCacheHitRate)}`
  );
  lines.push(
    `  Input Tokens        : total=${fmtInt(s.tokens.totalInput)} | cache_read=${fmtInt(s.tokens.cacheRead)} | cache_write=${fmtInt(s.tokens.cacheWrite5m + s.tokens.cacheWrite1h)} | uncached=${fmtInt(s.tokens.uncachedInput)}`
  );

  lines.push('');
  lines.push(paint('Cost & Savings Estimate (Reference List Pricing)', '1', ansi));
  lines.push(`  No-Cache Input Cost : ${fmtUsd(s.noCacheInputCostUsd)}`);
  lines.push(`  Actual Input Cost   : ${fmtUsd(s.actualInputCostUsd)} (${fmtMultiplier(s.effectiveInputMultiplier)} effective input)`);
  lines.push(
    `  Estimated Savings   : ${paint(fmtUsd(s.estimatedSavingsUsd), '32;1', ansi)} (gross read ${fmtUsd(s.grossCacheReadSavingsUsd)} - write overhead ${fmtUsd(s.cacheWriteSurchargeUsd)})`
  );
  lines.push(
    `  Cache-Miss Bleed    : ${paint(fmtUsd(s.cacheMissBleedUsd), s.cacheMissBleedUsd > 0 ? '33;1' : '32;1', ansi)} (${fmtInt(s.cacheMissBleedTokens)} missed warm tokens across ${fmtInt(s.bleedEvents)} bleed events)`
  );

  lines.push('');
  lines.push(paint('By Source', '1', ansi));
  for (const key of ['claude', 'codex']) {
    const src = report.bySource[key];
    if (!src.enabled) continue;
    const status = src.directoryExists ? `${fmtInt(src.filesScanned)} files` : 'not found';
    lines.push(
      `  ${key.padEnd(7)} : ${status} | turns=${fmtInt(src.turns)} | hit=${fmtPct(src.cacheHitRate)} | savings=${fmtUsd(src.estimatedSavingsUsd)} | bleed=${fmtUsd(src.cacheMissBleedUsd)}`
    );
  }

  if (report.byModel.length > 0) {
    lines.push('');
    lines.push(paint('Top Models', '1', ansi));
    for (const m of report.byModel.slice(0, 8)) {
      const estTag = m.pricingEstimated ? '*' : '';
      lines.push(
        `  ${(m.model + estTag).padEnd(28)} turns=${String(m.turns).padStart(5)} | hit=${fmtPct(m.cacheHitRate).padStart(6)} | save=${fmtUsd(m.estimatedSavingsUsd).padStart(8)} | bleed=${fmtUsd(m.cacheMissBleedUsd).padStart(8)}`
      );
    }
    if (report.byModel.some((m) => m.pricingEstimated)) {
      lines.push('  * fallback tier pricing used for unrecognized model identifier');
    }
  }

  if (s.malformedLines > 0 || s.unreadableFiles > 0) {
    lines.push('');
    lines.push(
      `Notes            : skipped ${fmtInt(s.malformedLines)} malformed JSONL lines, ${fmtInt(s.unreadableFiles)} unreadable files`
    );
  }

  return `${lines.join('\n')}\n`;
}

export function formatReceiptVerificationReport(result, { color } = {}) {
  const ansi = useAnsi(color);
  const statusLabel = result.verified ? 'VERIFIED' : 'INVALID';
  const statusCode = result.verified ? '32;1' : '31;1';

  const lines = [];
  lines.push(paint('cacheaudit --verify-receipt', '1', ansi));
  lines.push(`Status           : ${paint(statusLabel, statusCode, ansi)} (${result.alg || 'Ed25519'})`);
  lines.push(`Summary          : ${result.summary}`);
  if (result.keyId) {
    lines.push(`Key ID           : ${result.keyId} (${result.publicKeyFingerprint})`);
  }
  if (result.receiptId) {
    lines.push(`Receipt ID       : ${result.receiptId}`);
  }
  if (result.receiptType) {
    lines.push(`Receipt Type     : ${result.receiptType}`);
  }
  if (result.issuedAt) {
    lines.push(`Issued At        : ${result.issuedAt}`);
  }
  if (result.issuer) {
    lines.push(`Issuer           : ${result.issuer}`);
  }
  if (result.reason) {
    lines.push(`Failure Reason   : ${result.reason}`);
  }

  return `${lines.join('\n')}\n`;
}

export function formatHelpText(version) {
  return `cacheaudit v${version} — Local prompt-cache pass-through probe & usage log analyzer

Usage:
  cacheaudit --probe [options]         Run a 2-turn fixed-prefix prompt-cache probe (<30s)
  cacheaudit --analyze [options]       Analyze ~/.claude/projects/**/*.jsonl & ~/.codex/ logs
  cacheaudit --share-card --out <svg>  Render a cyber-audit SVG savings card (dark/light)
  cacheaudit --verify-receipt [opts]   Verify a gateway Ed25519 signed receipt offline

Probe Options:
  --provider <anthropic|openai>        Target API protocol (auto-inferred from model/base-url)
  --base-url <url>                     Endpoint base URL (default: env or official API URL)
  --api-key <key>                      API key (prefer ANTHROPIC_API_KEY / OPENAI_API_KEY env)
  --model <name>                       Model name (default: claude-sonnet-4-5 / gpt-5.2)
  --prefix-tokens <n>                  Fixed prefix size in approximate tokens (default: 2200)
  --timeout <ms>                       Per-turn timeout in ms (default: 15000)
  --settle-ms <ms>                     Delay between Turn 1 and Turn 2 in ms (default: 300)
  --no-stream                          Disable SSE streaming (measure non-streaming JSON)
  --strict                             Exit 2 on skimming or invalid receipt, exit 1 on warn

Analyze Options:
  --source <all|claude|codex>          Log sources to scan (default: all)
  --claude-dir <path>                  Override ~/.claude/projects directory
  --codex-dir <path>                   Override ~/.codex directory
  --days <n>                           Only include records from the last N days
  --since <ISO-date>                   Only include records on/after timestamp
  --until <ISO-date>                   Only include records on/before timestamp

Share Card & Offline Receipt Options:
  --share-card                         Render an XML-escaped, zero-external-asset SVG card
  -o, --out <file.svg>                 Write rendered SVG card to file (stdout if omitted)
  --theme <dark|light>                 Card color theme (default: dark)
  --title <text>                       Optional custom card title
  --label <text>                       Optional custom subtitle/environment label
  --input <report.json>                Render SVG card from a saved cacheaudit --json report
  --receipt <file.json>                Gateway Ed25519 signed receipt JSON for Verified badge
  --pubkey <hex|pem|file>              Trusted Ed25519 public key (hex, SPKI PEM, JWK, or file)
  --verify-receipt                     Verify --receipt against --pubkey offline (exit 0/2)

Common Options:
  --pricing <file.json>                Optional custom model pricing JSON overrides
  --json                               Emit machine-readable JSON output
  -h, --help                           Show this help message
  -v, --version                        Show version
`;
}
