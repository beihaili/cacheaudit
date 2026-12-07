import { verifyReceipt } from './receipt.mjs';
import { sanitizeText } from './redact.mjs';

const FONT_SANS =
  "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_MONO =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";

const CARD_WIDTH = 840;
const CARD_HEIGHT = 440;

const THEMES = {
  dark: {
    name: 'dark',
    bgStart: '#070B14',
    bgEnd: '#0D1526',
    gridStroke: '#1B2A44',
    gridOpacity: '0.42',
    border: '#1E3050',
    divider: '#1B2B46',
    panelBg: '#0E1729',
    panelBorder: '#1E3050',
    trackBg: '#16233A',
    reticle: '#22D3EE',
    accentStart: '#22D3EE',
    accentEnd: '#34D399',
    emblemBg: '#0B2233',
    emblemBorder: '#1D4E68',
    emblemStroke: '#22D3EE',
    textPrimary: '#F1F5F9',
    textSecondary: '#94A3B8',
    textMuted: '#64748B',
    savingsInk: '#34D399',
    savingsNegInk: '#FB7185',
    segRead: '#22D3EE',
    segWrite: '#A78BFA',
    segUncached: '#475569',
    tones: {
      good: { bg: '#063A2E', border: '#10B981', text: '#34D399', dot: '#34D399' },
      warn: { bg: '#3B2809', border: '#F59E0B', text: '#FBBF24', dot: '#FBBF24' },
      bad: { bg: '#450A1F', border: '#F43F5E', text: '#FB7185', dot: '#FB7185' },
      neutral: { bg: '#152033', border: '#334155', text: '#94A3B8', dot: '#64748B' },
    },
  },
  light: {
    name: 'light',
    bgStart: '#F8FAFC',
    bgEnd: '#EDF2F9',
    gridStroke: '#CBD5E1',
    gridOpacity: '0.55',
    border: '#CBD5E1',
    divider: '#D8E1EE',
    panelBg: '#FFFFFF',
    panelBorder: '#D5DFEC',
    trackBg: '#E2E8F0',
    reticle: '#0284C7',
    accentStart: '#0284C7',
    accentEnd: '#059669',
    emblemBg: '#E0F2FE',
    emblemBorder: '#7DD3FC',
    emblemStroke: '#0284C7',
    textPrimary: '#0F172A',
    textSecondary: '#475569',
    textMuted: '#64748B',
    savingsInk: '#047857',
    savingsNegInk: '#BE123C',
    segRead: '#0284C7',
    segWrite: '#7C3AED',
    segUncached: '#94A3B8',
    tones: {
      good: { bg: '#ECFDF5', border: '#6EE7B7', text: '#047857', dot: '#10B981' },
      warn: { bg: '#FFFBEB', border: '#FCD34D', text: '#B45309', dot: '#F59E0B' },
      bad: { bg: '#FFF1F2', border: '#FDA4AF', text: '#BE123C', dot: '#F43F5E' },
      neutral: { bg: '#F1F5F9', border: '#CBD5E1', text: '#475569', dot: '#64748B' },
    },
  },
};

/**
 * Strip illegal XML 1.0 control characters and escape &, <, >, ", '.
 */
export function escapeXml(value) {
  const str = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanSingleLine(value, maxChars, secrets = []) {
  const sanitized = sanitizeText(String(value ?? ''), secrets)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!maxChars || sanitized.length <= maxChars) {
    return sanitized;
  }
  return `${sanitized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function normalizeCardTheme(theme) {
  if (theme === undefined || theme === null) return 'dark';
  const normalized = String(theme).trim().toLowerCase();
  if (normalized === 'dark' || normalized === 'light') {
    return normalized;
  }
  throw new Error(`Invalid theme "${theme}"; expected "dark" or "light"`);
}

function finiteOr(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(value) {
  const n = finiteOr(value, 0);
  return Math.max(0, Math.min(1, n));
}

function fmtPct(ratio) {
  return `${(clamp01(ratio) * 100).toFixed(1)}%`;
}

function fmtSignedPct(ratio) {
  const n = finiteOr(ratio, 0);
  return `${(Math.abs(n) * 100).toFixed(1)}%`;
}

function fmtMultiplier(mult) {
  const n = Math.max(0, finiteOr(mult, 1));
  return `${n.toFixed(2)}x`;
}

function fmtUsdCard(amount) {
  const n = finiteOr(amount, 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs === 0) return '$0.00';
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 1000) return `${sign}$${abs.toFixed(2)}`;
  if (abs < 100_000) {
    return `${sign}$${abs.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (abs < 1_000_000) {
    return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  }
  return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
}

function fmtCompactInt(n) {
  const val = Math.max(0, Math.round(finiteOr(n, 0)));
  if (val < 1_000) return String(val);
  if (val < 1_000_000) return `${(val / 1_000).toFixed(1)}K`;
  if (val < 1_000_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  return `${(val / 1_000_000_000).toFixed(2)}B`;
}

function fmtAuditTimestamp(rawTs) {
  let date = null;
  if (rawTs instanceof Date && !Number.isNaN(rawTs.getTime())) {
    date = rawTs;
  } else if (typeof rawTs === 'string' && rawTs.trim()) {
    const ms = Date.parse(rawTs);
    if (!Number.isNaN(ms)) date = new Date(ms);
  } else if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    const d = new Date(rawTs);
    if (!Number.isNaN(d.getTime())) date = d;
  }
  const resolved = date || new Date();
  const iso = resolved.toISOString();
  const display = `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
  return { iso, display };
}

function extractHostOnly(rawEndpoint, secrets = []) {
  if (typeof rawEndpoint !== 'string' || !rawEndpoint.trim()) return 'custom endpoint';
  try {
    const parsed = new URL(rawEndpoint);
    return cleanSingleLine(parsed.host || 'custom endpoint', 32, secrets);
  } catch {
    return cleanSingleLine(rawEndpoint.replace(/^https?:\/\//i, '').split('/')[0], 32, secrets);
  }
}

function resolveVerificationModel(report, options, secrets) {
  // Never trust an unverified report.receiptVerification field from raw JSON input;
  // callers must explicitly pass a verified result or (receipt + trusted publicKey).
  let result = options.receiptVerification ?? null;

  if (!result && options.receipt !== undefined && options.receipt !== null) {
    result = verifyReceipt(options.receipt, options.publicKey, {
      report,
      secrets,
    });
  }

  if (!result) {
    return {
      state: 'local',
      tone: 'neutral',
      badgeText: 'LOCAL AUDIT',
      footerText: 'npx cacheaudit · offline local audit · zero keys exposed',
      keyId: null,
      receiptId: null,
    };
  }

  if (result.verified === true) {
    const keyId = cleanSingleLine(result.keyId || 'unknown', 16, secrets);
    const receiptId = result.receiptId ? cleanSingleLine(result.receiptId, 20, secrets) : null;
    const footerParts = [`Ed25519 VERIFIED`, `kid:${keyId}`];
    if (receiptId) footerParts.push(`id:${receiptId}`);
    return {
      state: 'verified',
      tone: 'good',
      badgeText: 'VERIFIED · Ed25519',
      footerText: cleanSingleLine(footerParts.join(' · '), 62, secrets),
      keyId,
      receiptId,
    };
  }

  const reason = cleanSingleLine(result.reason || 'signature_invalid', 32, secrets);
  return {
    state: 'invalid',
    tone: 'bad',
    badgeText: 'SIG INVALID',
    footerText: cleanSingleLine(`Ed25519 SIGNATURE INVALID · ${reason}`, 62, secrets),
    keyId: result.keyId ? cleanSingleLine(result.keyId, 16, secrets) : null,
    receiptId: result.receiptId ? cleanSingleLine(result.receiptId, 20, secrets) : null,
  };
}

/**
 * Normalize an analyze or probe report into a safe, finite, XML-ready card view model.
 */
export function extractShareCardModel(report, options = {}) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Share card renderer requires a valid cacheaudit report object');
  }

  const secrets = Array.isArray(options.secrets) ? options.secrets : [];
  const mode = report.mode;
  if (mode !== 'analyze' && mode !== 'probe') {
    throw new Error(`Unsupported report mode "${String(mode ?? '')}"; expected "analyze" or "probe"`);
  }

  const ts = fmtAuditTimestamp(report.timestamp);
  const verification = resolveVerificationModel(report, options, secrets);

  if (mode === 'analyze') {
    const s = report.summary || {};
    const tokens = s.tokens || {};
    const totalInput = Math.max(0, finiteOr(tokens.totalInput, 0));
    const cacheRead = Math.max(0, finiteOr(tokens.cacheRead, 0));
    const cacheWrite = Math.max(
      0,
      finiteOr(tokens.cacheWrite5m, 0) + finiteOr(tokens.cacheWrite1h, 0)
    );
    const uncached = Math.max(0, finiteOr(tokens.uncachedInput, 0));

    const cacheHitRate = clamp01(s.cacheHitRate);
    const warmHitRate = clamp01(s.warmCacheHitRate ?? cacheHitRate);
    const estimatedSavingsUsd = finiteOr(s.estimatedSavingsUsd, 0);
    const effectiveInputMultiplier = Math.max(0, finiteOr(s.effectiveInputMultiplier, 1));
    const effectiveDiscountRatio = finiteOr(s.effectiveDiscountRatio, 1 - effectiveInputMultiplier);
    const noCacheInputCostUsd = Math.max(0, finiteOr(s.noCacheInputCostUsd, 0));
    const actualInputCostUsd = Math.max(0, finiteOr(s.actualInputCostUsd, 0));
    const bleedUsd = Math.max(0, finiteOr(s.cacheMissBleedUsd, 0));
    const bleedEvents = Math.max(0, Math.round(finiteOr(s.bleedEvents, 0)));
    const sessions = Math.max(0, Math.round(finiteOr(s.sessionsAnalyzed, 0)));
    const turns = Math.max(0, Math.round(finiteOr(s.turnsAnalyzed, 0)));

    const healthStatus = String(s.healthStatus || (turns === 0 ? 'no_data' : 'healthy')).toLowerCase();
    const statusMap = {
      healthy: { label: 'HEALTHY', tone: 'good' },
      degraded: { label: 'DEGRADED', tone: 'warn' },
      bleeding: { label: 'BLEEDING', tone: 'bad' },
      no_data: { label: 'NO DATA', tone: 'neutral' },
    };
    const statusInfo = statusMap[healthStatus] || { label: healthStatus.toUpperCase().slice(0, 10), tone: 'neutral' };

    const activeSources = [];
    if (report.bySource?.claude?.turns > 0) activeSources.push('Claude Code');
    if (report.bySource?.codex?.turns > 0) activeSources.push('Codex');
    const sourceText =
      activeSources.length > 0
        ? activeSources.join(' + ')
        : report.filters?.source && report.filters.source !== 'all'
          ? report.filters.source
          : 'Claude Code + Codex';

    const windowPart =
      report.filters?.days && Number.isFinite(report.filters.days)
        ? `${report.filters.days}d window`
        : report.filters?.since || report.filters?.until
          ? 'filtered window'
          : 'all local logs';

    const defaultSubtitle = `${sourceText} · ${windowPart} · ${fmtCompactInt(sessions)} sessions`;
    const topModelRaw = report.byModel?.[0]?.model || 'n/a';
    const topModelTurns = report.byModel?.[0]?.turns || 0;

    const multiplierSubtext =
      effectiveDiscountRatio >= 0
        ? `${fmtSignedPct(effectiveDiscountRatio)} input cost cut`
        : `${fmtSignedPct(effectiveDiscountRatio)} write overhead`;

    return {
      mode: 'analyze',
      title: cleanSingleLine(options.title || 'CACHEAUDIT · SAVINGS AUDIT', 32, secrets),
      subtitle: cleanSingleLine(options.label || defaultSubtitle, 50, secrets),
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      cacheHitMetricLabel: 'CACHE HIT RATE',
      cacheHitRate,
      cacheHitDisplay: fmtPct(cacheHitRate),
      cacheHitSubtext: cleanSingleLine(`Warm-turn hit: ${fmtPct(warmHitRate)}`, 28, secrets),
      estimatedSavingsUsd,
      savingsDisplay: fmtUsdCard(estimatedSavingsUsd),
      savingsPositive: estimatedSavingsUsd >= 0,
      savingsDiscountRatio: clamp01(effectiveDiscountRatio),
      savingsSubtext: cleanSingleLine(
        `${fmtUsdCard(noCacheInputCostUsd)} -> ${fmtUsdCard(actualInputCostUsd)} input`,
        28,
        secrets
      ),
      effectiveInputMultiplier,
      multiplierDisplay: fmtMultiplier(effectiveInputMultiplier),
      multiplierSubtext: cleanSingleLine(multiplierSubtext, 28, secrets),
      telemetryTitle: 'INPUT TOKEN COMPOSITION',
      telemetryRight: cleanSingleLine(
        `${fmtCompactInt(totalInput)} input · ${fmtCompactInt(sessions)} sessions · ${fmtCompactInt(turns)} turns`,
        50,
        secrets
      ),
      tokens: {
        totalInput,
        cacheRead,
        cacheWrite,
        uncached,
      },
      telemetryCols: [
        {
          label: 'CACHE READ',
          value: fmtCompactInt(cacheRead),
          note: `${fmtPct(totalInput > 0 ? cacheRead / totalInput : 0)} of input`,
          tone: 'accent',
        },
        {
          label: 'CACHE WRITE',
          value: fmtCompactInt(cacheWrite),
          note: `${fmtCompactInt(uncached)} uncached`,
          tone: 'write',
        },
        {
          label: 'CACHE-MISS BLEED',
          value: fmtUsdCard(bleedUsd),
          note: bleedEvents > 0 ? `${bleedEvents} bleed events` : '0 bleed events',
          tone: bleedUsd > 0 ? 'warn' : 'good',
        },
        {
          label: 'TOP MODEL',
          value: cleanSingleLine(topModelRaw, 20, secrets),
          note: topModelTurns > 0 ? `${fmtCompactInt(topModelTurns)} turns` : 'no turns',
          tone: 'default',
        },
      ],
      auditTimestampIso: ts.iso,
      auditTimestampDisplay: ts.display,
      verification,
    };
  }

  // Probe mode
  const m = report.metrics || {};
  const turn1Usage = report.turns?.turn1?.usage || {};
  const turn2Usage = report.turns?.turn2?.usage || {};
  const totalInput = Math.max(0, finiteOr(turn2Usage.totalInputTokens, 0));
  const cacheRead = Math.max(0, finiteOr(turn2Usage.cacheReadTokens, 0));
  const cacheWrite = Math.max(
    0,
    finiteOr(turn2Usage.cacheWrite5mTokens, 0) + finiteOr(turn2Usage.cacheWrite1hTokens, 0)
  );
  const uncached = Math.max(0, finiteOr(turn2Usage.uncachedInputTokens, 0));

  const cachePassThrough = clamp01(m.cachePassThroughRatio);
  const prefixCoverage = clamp01(m.prefixCoverageRatio ?? cachePassThrough);
  const effectiveDiscountRatio = finiteOr(m.effectiveDiscountRatio, 0);
  const effectiveInputMultiplier = Math.max(
    0,
    finiteOr(m.effectiveInputMultiplier, 1 - effectiveDiscountRatio)
  );

  // Estimate Turn 2 USD input savings from pricing & effective discount ratio
  let estimatedSavingsUsd = finiteOr(m.estimatedSavingsUsd, NaN);
  if (!Number.isFinite(estimatedSavingsUsd)) {
    const inputPerMTok = Math.max(0, finiteOr(report.pricing?.inputPerMTok, 0));
    const turn2NoCacheInputUsd = (totalInput / 1_000_000) * inputPerMTok;
    estimatedSavingsUsd = turn2NoCacheInputUsd * effectiveDiscountRatio;
  }
  const probeCostUsd = Math.max(0, finiteOr(m.estimatedProbeCostUsd, 0));

  const verdict = String(report.verdict || 'warn').toLowerCase();
  const verdictMap = {
    pass: { label: 'PASS', tone: 'good' },
    warn: { label: 'WARN', tone: 'warn' },
    skimming: { label: 'SKIMMING', tone: 'bad' },
  };
  const statusInfo = verdictMap[verdict] || { label: verdict.toUpperCase().slice(0, 10), tone: 'neutral' };

  const provider = cleanSingleLine(report.provider || 'api', 16, secrets);
  const model = cleanSingleLine(report.resolvedModel || report.requestedModel || 'unknown', 26, secrets);
  const host = extractHostOnly(report.endpoint, secrets);
  const defaultSubtitle = `${provider} / ${model} · ${host}`;

  const ttft1 = finiteOr(m.ttftTurn1Ms, NaN);
  const ttft2 = finiteOr(m.ttftTurn2Ms, NaN);
  const speedup = finiteOr(m.ttftSpeedupRatio, NaN);
  const ttftRight =
    Number.isFinite(ttft1) && Number.isFinite(ttft2)
      ? `TTFT ${Math.round(ttft1)}ms -> ${Math.round(ttft2)}ms${Number.isFinite(speedup) ? ` (${speedup.toFixed(2)}x)` : ''}`
      : `2-turn fixed-prefix probe · ${fmtCompactInt(totalInput)} T2 tokens`;

  const multiplierSubtext =
    effectiveDiscountRatio >= 0
      ? `${fmtSignedPct(effectiveDiscountRatio)} effective discount`
      : `${fmtSignedPct(effectiveDiscountRatio)} surcharge`;

  const turn1Write =
    finiteOr(turn1Usage.cacheWrite5mTokens, 0) + finiteOr(turn1Usage.cacheWrite1hTokens, 0);

  return {
    mode: 'probe',
    title: cleanSingleLine(options.title || 'CACHEAUDIT · PASS-THROUGH PROBE', 32, secrets),
    subtitle: cleanSingleLine(options.label || defaultSubtitle, 50, secrets),
    statusLabel: statusInfo.label,
    statusTone: statusInfo.tone,
    cacheHitMetricLabel: 'CACHE PASS-THROUGH',
    cacheHitRate: cachePassThrough,
    cacheHitDisplay: fmtPct(cachePassThrough),
    cacheHitSubtext: cleanSingleLine(`Prefix coverage: ${fmtPct(prefixCoverage)}`, 28, secrets),
    estimatedSavingsUsd,
    savingsDisplay: fmtUsdCard(estimatedSavingsUsd),
    savingsPositive: estimatedSavingsUsd >= 0,
    savingsDiscountRatio: clamp01(effectiveDiscountRatio),
    savingsSubtext: cleanSingleLine(
      `Turn 2 saved · probe ${fmtUsdCard(probeCostUsd)}`,
      28,
      secrets
    ),
    effectiveInputMultiplier,
    multiplierDisplay: fmtMultiplier(effectiveInputMultiplier),
    multiplierSubtext: cleanSingleLine(multiplierSubtext, 28, secrets),
    telemetryTitle: 'TURN 2 INPUT TELEMETRY',
    telemetryRight: cleanSingleLine(ttftRight, 50, secrets),
    tokens: {
      totalInput,
      cacheRead,
      cacheWrite,
      uncached,
    },
    telemetryCols: [
      {
        label: 'TURN 2 CACHED',
        value: fmtCompactInt(cacheRead),
        note: `of ${fmtCompactInt(totalInput)} input`,
        tone: 'accent',
      },
      {
        label: 'TURN 1 WRITE',
        value: fmtCompactInt(turn1Write),
        note: `${fmtCompactInt(uncached)} T2 uncached`,
        tone: 'write',
      },
      {
        label: 'TTFT SPEEDUP',
        value: Number.isFinite(speedup) ? `${speedup.toFixed(2)}x` : 'n/a',
        note:
          Number.isFinite(ttft1) && Number.isFinite(ttft2)
            ? `${Math.round(ttft1)}ms -> ${Math.round(ttft2)}ms`
            : 'latency measured',
        tone: Number.isFinite(speedup) && speedup >= 1.2 ? 'good' : 'default',
      },
      {
        label: 'MODEL',
        value: cleanSingleLine(model, 20, secrets),
        note: cleanSingleLine(host, 22, secrets),
        tone: 'default',
      },
    ],
    auditTimestampIso: ts.iso,
    auditTimestampDisplay: ts.display,
    verification,
  };
}

function metricFontSize(text) {
  return text.length >= 10 ? 27 : text.length >= 8 ? 31 : 34;
}

function renderVerificationIcon(state, x, y, color) {
  if (state === 'verified') {
    // Pure vector cryptographic shield + checkmark
    return [
      `<path d="M ${x + 6} ${y} L ${x + 12} ${y + 2.4} L ${x + 12} ${y + 7.2} C ${x + 12} ${y + 10.6} ${x + 9.4} ${y + 13} ${x + 6} ${y + 14.2} C ${x + 2.6} ${y + 13} ${x} ${y + 10.6} ${x} ${y + 7.2} L ${x} ${y + 2.4} Z" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
      `<path d="M ${x + 3.4} ${y + 7.1} L ${x + 5.3} ${y + 9.1} L ${x + 8.9} ${y + 5.1}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    ].join('');
  }
  if (state === 'invalid') {
    // Pure vector alert triangle + exclamation
    return [
      `<path d="M ${x + 6} ${y + 0.8} L ${x + 12} ${y + 12.2} L ${x} ${y + 12.2} Z" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
      `<line x1="${x + 6}" y1="${y + 4.8}" x2="${x + 6}" y2="${y + 8.2}" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`,
      `<circle cx="${x + 6}" cy="${y + 10.2}" r="0.85" fill="${color}"/>`,
    ].join('');
  }
  // Neutral audit dot-ring
  return [
    `<circle cx="${x + 6}" cy="${y + 7}" r="4.5" fill="none" stroke="${color}" stroke-width="1.4"/>`,
    `<circle cx="${x + 6}" cy="${y + 7}" r="1.7" fill="${color}"/>`,
  ].join('');
}

/**
 * Render a standalone, XML-escaped, zero-external-resource cyber-audit SVG savings card.
 * Supports light and dark themes, analyze and probe reports, and optional Ed25519 Verified badges.
 */
export function renderShareCard(report, options = {}) {
  const themeName = normalizeCardTheme(options.theme);
  const palette = THEMES[themeName];
  const model = extractShareCardModel(report, options);

  const idPrefix = `ca-${themeName}`;
  const statusPalette = palette.tones[model.statusTone] || palette.tones.neutral;
  const verifyPalette = palette.tones[model.verification.tone] || palette.tones.neutral;

  // Compute progress bar widths cleanly with finite guards
  const barWidth = 208;
  const hitFillW = Number((clamp01(model.cacheHitRate) * barWidth).toFixed(2));
  const discountFillW = Number((clamp01(model.savingsDiscountRatio) * barWidth).toFixed(2));

  // Multiplier marker: map 0.0x..1.2x onto [0..barWidth], where lower multiplier (left) is cheaper/better
  const multPosRatio = Math.max(0, Math.min(1, model.effectiveInputMultiplier / 1.2));
  const multMarkerX = Number((580 + multPosRatio * barWidth).toFixed(2));
  const multBarW = Number(Math.max(4, multPosRatio * barWidth).toFixed(2));

  // Stacked token bar widths across 736px
  const stackX = 52;
  const stackY = 280;
  const stackW = 736;
  const stackH = 10;
  const totalTok = model.tokens.totalInput;
  let readW = 0;
  let writeW = 0;
  let uncachedW = 0;
  if (totalTok > 0) {
    const sumParts = Math.max(
      totalTok,
      model.tokens.cacheRead + model.tokens.cacheWrite + model.tokens.uncached
    );
    readW = Number(((model.tokens.cacheRead / sumParts) * stackW).toFixed(2));
    writeW = Number(((model.tokens.cacheWrite / sumParts) * stackW).toFixed(2));
    uncachedW = Number(Math.max(0, stackW - readW - writeW).toFixed(2));
  }

  const ariaLabel = cleanSingleLine(
    `${model.title}: ${model.cacheHitMetricLabel} ${model.cacheHitDisplay}, Estimated Savings ${model.savingsDisplay}, Effective Multiplier ${model.multiplierDisplay}, Status ${model.statusLabel}, ${model.verification.badgeText}, Audited ${model.auditTimestampDisplay}`,
    240,
    options.secrets
  );

  const descText = cleanSingleLine(
    `Generated by cacheaudit (${model.mode} mode) at ${model.auditTimestampIso}. Verification: ${model.verification.badgeText}.`,
    240,
    options.secrets
  );

  const colPositions = [52, 236, 420, 604];
  const colColorForTone = (tone) => {
    if (tone === 'accent') return palette.segRead;
    if (tone === 'write') return palette.segWrite;
    if (tone === 'good') return palette.tones.good.text;
    if (tone === 'warn') return palette.tones.warn.text;
    return palette.textPrimary;
  };

  const telemetryColsSvg = model.telemetryCols
    .map((col, idx) => {
      const cx = colPositions[idx];
      const dotColor = colColorForTone(col.tone);
      const showDot = idx === 0 || idx === 1;
      const labelX = showDot ? cx + 11 : cx;
      return [
        showDot
          ? `    <circle cx="${cx + 3.5}" cy="312.5" r="3" fill="${dotColor}"/>`
          : '',
        `    <text x="${labelX}" y="316" fill="${palette.textMuted}" font-family="${FONT_MONO}" font-size="10" font-weight="600" letter-spacing="0.08em">${escapeXml(col.label)}</text>`,
        `    <text x="${cx}" y="337" fill="${col.tone === 'warn' ? palette.tones.warn.text : palette.textPrimary}" font-family="${FONT_MONO}" font-size="13.5" font-weight="700">${escapeXml(col.value)}</text>`,
        `    <text x="${cx}" y="352" fill="${palette.textSecondary}" font-family="${FONT_MONO}" font-size="10.5">${escapeXml(col.note)}</text>`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

  const stackSegments = [
    readW > 0
      ? `      <rect x="${stackX}" y="${stackY}" width="${readW}" height="${stackH}" fill="${palette.segRead}"/>`
      : '',
    writeW > 0
      ? `      <rect x="${Number((stackX + readW).toFixed(2))}" y="${stackY}" width="${writeW}" height="${stackH}" fill="${palette.segWrite}"/>`
      : '',
    uncachedW > 0
      ? `      <rect x="${Number((stackX + readW + writeW).toFixed(2))}" y="${stackY}" width="${uncachedW}" height="${stackH}" fill="${palette.segUncached}"/>`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const savingsColor = model.savingsPositive ? palette.savingsInk : palette.savingsNegInk;
  const hitFontSize = metricFontSize(model.cacheHitDisplay);
  const savingsFontSize = metricFontSize(model.savingsDisplay);
  const multFontSize = metricFontSize(model.multiplierDisplay);

  // Right-aligned snug badge geometry so pills look balanced for short & long labels alike
  const statusPillW = Math.max(88, Math.min(124, Math.round(36 + model.statusLabel.length * 7.6)));
  const statusPillX = 808 - statusPillW;
  const verifyPillW =
    model.verification.state === 'verified'
      ? 176
      : Math.max(122, Math.round(42 + model.verification.badgeText.length * 7.4));
  const verifyPillX = statusPillX - 10 - verifyPillW;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${escapeXml(ariaLabel)}" data-theme="${themeName}" data-mode="${model.mode}" data-verified="${model.verification.state}">
  <title>${escapeXml(model.title)}</title>
  <desc>${escapeXml(descText)}</desc>
  <defs>
    <linearGradient id="${idPrefix}-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.bgStart}"/>
      <stop offset="100%" stop-color="${palette.bgEnd}"/>
    </linearGradient>
    <linearGradient id="${idPrefix}-accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${palette.accentStart}"/>
      <stop offset="100%" stop-color="${palette.accentEnd}"/>
    </linearGradient>
    <pattern id="${idPrefix}-grid" width="28" height="28" patternUnits="userSpaceOnUse">
      <path d="M 28 0 L 0 0 0 28" fill="none" stroke="${palette.gridStroke}" stroke-opacity="${palette.gridOpacity}" stroke-width="0.75"/>
    </pattern>
    <clipPath id="${idPrefix}-card-clip">
      <rect x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" rx="18"/>
    </clipPath>
    <clipPath id="${idPrefix}-stack-clip">
      <rect x="${stackX}" y="${stackY}" width="${stackW}" height="${stackH}" rx="5"/>
    </clipPath>
  </defs>

  <!-- Card Background & Cyber Grid -->
  <g clip-path="url(#${idPrefix}-card-clip)">
    <rect x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#${idPrefix}-bg)"/>
    <rect x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#${idPrefix}-grid)"/>
    <rect x="0" y="0" width="${CARD_WIDTH}" height="3.5" fill="url(#${idPrefix}-accent)"/>
  </g>
  <rect x="0.75" y="0.75" width="${CARD_WIDTH - 1.5}" height="${CARD_HEIGHT - 1.5}" rx="17.25" fill="none" stroke="${palette.border}" stroke-width="1.5"/>

  <!-- Corner Cyber-Audit Reticles -->
  <g stroke="${palette.reticle}" stroke-opacity="0.45" stroke-width="1.25" fill="none">
    <path d="M 14 26 L 14 14 L 26 14"/>
    <path d="M ${CARD_WIDTH - 26} 14 L ${CARD_WIDTH - 14} 14 L ${CARD_WIDTH - 14} 26"/>
    <path d="M 14 ${CARD_HEIGHT - 26} L 14 ${CARD_HEIGHT - 14} L 26 ${CARD_HEIGHT - 14}"/>
    <path d="M ${CARD_WIDTH - 26} ${CARD_HEIGHT - 14} L ${CARD_WIDTH - 14} ${CARD_HEIGHT - 14} L ${CARD_WIDTH - 14} ${CARD_HEIGHT - 26}"/>
  </g>

  <!-- Header -->
  <g>
    <rect x="32" y="34" width="32" height="32" rx="8" fill="${palette.emblemBg}" stroke="${palette.emblemBorder}" stroke-width="1.2"/>
    <path d="M 48 41.5 L 55.5 44.5 L 55.5 50.5 C 55.5 54.8 52.3 57.9 48 59.5 C 43.7 57.9 40.5 54.8 40.5 50.5 L 40.5 44.5 Z" fill="none" stroke="${palette.emblemStroke}" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M 44.7 50.3 L 47.1 52.7 L 51.6 47.8" fill="none" stroke="${palette.accentEnd}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>

    <text x="76" y="49" fill="${palette.textPrimary}" font-family="${FONT_SANS}" font-size="16" font-weight="700" letter-spacing="0.03em">${escapeXml(model.title)}</text>
    <text x="76" y="67" fill="${palette.textSecondary}" font-family="${FONT_MONO}" font-size="11.5">${escapeXml(model.subtitle)}</text>

    <!-- Cryptographic Verification Badge -->
    <g>
      <rect x="${verifyPillX}" y="36" width="${verifyPillW}" height="28" rx="14" fill="${verifyPalette.bg}" stroke="${verifyPalette.border}" stroke-width="1.2"/>
      ${renderVerificationIcon(model.verification.state, verifyPillX + 12, 43, verifyPalette.text)}
      <text x="${verifyPillX + 31}" y="54" fill="${verifyPalette.text}" font-family="${FONT_MONO}" font-size="10.8" font-weight="700" letter-spacing="0.04em">${escapeXml(model.verification.badgeText)}</text>
    </g>

    <!-- Verdict / Health Status Badge -->
    <g>
      <rect x="${statusPillX}" y="36" width="${statusPillW}" height="28" rx="14" fill="${statusPalette.bg}" stroke="${statusPalette.border}" stroke-width="1.2"/>
      <circle cx="${statusPillX + 15}" cy="50" r="3.5" fill="${statusPalette.dot}"/>
      <text x="${statusPillX + 25}" y="54" fill="${statusPalette.text}" font-family="${FONT_MONO}" font-size="11" font-weight="700" letter-spacing="0.06em">${escapeXml(model.statusLabel)}</text>
    </g>
  </g>

  <line x1="32" y1="86" x2="808" y2="86" stroke="${palette.divider}" stroke-width="1"/>

  <!-- Hero KPI Bento Grid -->
  <g>
    <!-- KPI 1: Cache Hit Rate -->
    <rect x="32" y="102" width="248" height="126" rx="12" fill="${palette.panelBg}" stroke="${palette.panelBorder}" stroke-width="1.2"/>
    <text x="52" y="126" fill="${palette.textMuted}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.09em">${escapeXml(model.cacheHitMetricLabel)}</text>
    <text x="52" y="168" fill="${palette.textPrimary}" font-family="${FONT_MONO}" font-size="${hitFontSize}" font-weight="700">${escapeXml(model.cacheHitDisplay)}</text>
    <rect x="52" y="184" width="${barWidth}" height="6" rx="3" fill="${palette.trackBg}"/>
    <rect x="52" y="184" width="${hitFillW}" height="6" rx="3" fill="url(#${idPrefix}-accent)"/>
    <text x="52" y="211" fill="${palette.textSecondary}" font-family="${FONT_MONO}" font-size="11">${escapeXml(model.cacheHitSubtext)}</text>

    <!-- KPI 2: Estimated USD Savings -->
    <rect x="296" y="102" width="248" height="126" rx="12" fill="${palette.panelBg}" stroke="${palette.panelBorder}" stroke-width="1.2"/>
    <text x="316" y="126" fill="${palette.textMuted}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.09em">ESTIMATED SAVINGS</text>
    <text x="316" y="168" fill="${savingsColor}" font-family="${FONT_MONO}" font-size="${savingsFontSize}" font-weight="700">${escapeXml(model.savingsDisplay)}</text>
    <rect x="316" y="184" width="${barWidth}" height="6" rx="3" fill="${palette.trackBg}"/>
    <rect x="316" y="184" width="${discountFillW}" height="6" rx="3" fill="${savingsColor}"/>
    <text x="316" y="211" fill="${palette.textSecondary}" font-family="${FONT_MONO}" font-size="11">${escapeXml(model.savingsSubtext)}</text>

    <!-- KPI 3: Effective Multiplier -->
    <rect x="560" y="102" width="248" height="126" rx="12" fill="${palette.panelBg}" stroke="${palette.panelBorder}" stroke-width="1.2"/>
    <text x="580" y="126" fill="${palette.textMuted}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.09em">EFFECTIVE MULTIPLIER</text>
    <text x="580" y="168" fill="${palette.textPrimary}" font-family="${FONT_MONO}" font-size="${multFontSize}" font-weight="700">${escapeXml(model.multiplierDisplay)}</text>
    <rect x="580" y="184" width="${barWidth}" height="6" rx="3" fill="${palette.trackBg}"/>
    <rect x="580" y="184" width="${multBarW}" height="6" rx="3" fill="${palette.accentStart}" fill-opacity="0.55"/>
    <circle cx="${multMarkerX}" cy="187" r="4.5" fill="${palette.panelBg}" stroke="${palette.accentStart}" stroke-width="2"/>
    <text x="580" y="211" fill="${palette.textSecondary}" font-family="${FONT_MONO}" font-size="11">${escapeXml(model.multiplierSubtext)}</text>
  </g>

  <!-- Telemetry & Composition Panel -->
  <g>
    <rect x="32" y="244" width="776" height="122" rx="12" fill="${palette.panelBg}" stroke="${palette.panelBorder}" stroke-width="1.2"/>
    <text x="52" y="267" fill="${palette.textMuted}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.09em">${escapeXml(model.telemetryTitle)}</text>
    <text x="788" y="267" fill="${palette.textSecondary}" font-family="${FONT_MONO}" font-size="11" text-anchor="end">${escapeXml(model.telemetryRight)}</text>

    <rect x="${stackX}" y="${stackY}" width="${stackW}" height="${stackH}" rx="5" fill="${palette.trackBg}"/>
    <g clip-path="url(#${idPrefix}-stack-clip)">
${stackSegments}
    </g>

${telemetryColsSvg}
  </g>

  <!-- Footer Audit Telemetry -->
  <line x1="32" y1="384" x2="808" y2="384" stroke="${palette.divider}" stroke-width="1"/>
  <text x="32" y="409" fill="${model.verification.state === 'verified' ? palette.tones.good.text : model.verification.state === 'invalid' ? palette.tones.bad.text : palette.textMuted}" font-family="${FONT_MONO}" font-size="11" font-weight="${model.verification.state === 'local' ? '400' : '600'}">${escapeXml(model.verification.footerText)}</text>
  <text x="808" y="409" fill="${palette.textMuted}" font-family="${FONT_MONO}" font-size="11" text-anchor="end">AUDITED ${escapeXml(model.auditTimestampDisplay)}</text>
</svg>
`;
}
