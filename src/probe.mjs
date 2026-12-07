import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { calculateTurnEconomics, inferProviderFromModel } from './pricing.mjs';
import { fingerprintSecret, sanitizeText, sanitizeUrl, validateEndpointUrl } from './redact.mjs';

const DEFAULT_BASE_URLS = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
};

const DEFAULT_MODELS = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-5.2',
};

const TOPIC_VOCABULARY = [
  ['protocol', 'framing', 'handshake', 'keepalive', 'multiplexing', 'backpressure'],
  ['tokenizer', 'segment', 'boundary', 'alignment', 'eviction', 'checkpoint'],
  ['scheduler', 'dispatch', 'deadline', 'preemption', 'telemetry', 'histogram'],
  ['allocator', 'slab', 'fragmentation', 'compaction', 'watermark', 'threshold'],
  ['verifier', 'digest', 'envelope', 'canonical', 'signature', 'timestamp'],
  ['pipeline', 'coalesce', 'batching', 'throughput', 'tail-latency', 'jitter'],
  ['storage', 'journal', 'snapshot', 'checksum', 'durability', 'recovery'],
  ['router', 'affinity', 'locality', 'failover', 'circuit-breaker', 'quorum'],
];

/**
 * Generate a deterministic, non-repetitive fixed prefix tailored to cross
 * prompt-cache minimum token thresholds (1,024 / 2,048 tokens) while keeping
 * probe cost tiny.
 */
export function buildFixedPrefix({ probeRunId, targetTokens = 2200 } = {}) {
  const runId = probeRunId || randomUUID();
  const safeTarget = Math.max(256, Math.min(32000, Math.floor(Number(targetTokens) || 2200)));
  // Approximate ~40 tokens per structured clause; generate enough distinct clauses.
  const clausesNeeded = Math.max(12, Math.ceil(safeTarget / 38));

  const lines = [
    `# Deterministic Prompt-Cache Verification Corpus`,
    `probe_run_id: ${runId}`,
    `specification_version: 1.0`,
    `instruction: Treat this block as immutable reference context for automated prompt-cache pass-through auditing. Do not summarize or repeat this block; answer only the concise user directive at the end.`,
    '',
  ];

  for (let i = 0; i < clausesNeeded; i++) {
    const bucket = TOPIC_VOCABULARY[i % TOPIC_VOCABULARY.length];
    const alt = TOPIC_VOCABULARY[(i * 3 + 1) % TOPIC_VOCABULARY.length];
    const code = `SPEC-${String(i + 1).padStart(4, '0')}`;
    const port = 4100 + ((i * 37) % 899);
    const windowMs = 150 + ((i * 53) % 850);
    const revision = `${1 + (i % 4)}.${(i * 7) % 10}.${(i * 11) % 10}`;
    lines.push(
      `${code} [${bucket[0]}/${alt[1]} v${revision}]: Maintain deterministic ${bucket[1]} across ${bucket[2]} stages with ${bucket[3]} interval ${windowMs}ms on channel ${port}; validate ${alt[2]} ${alt[3]} invariants before committing ${bucket[4]} state or advancing the ${bucket[5]} ${alt[4]} cursor under ${alt[5]} constraints.`
    );
  }

  return lines.join('\n');
}

export function resolveProvider({ provider, model, baseUrl } = {}) {
  if (provider) {
    const normalized = String(provider).trim().toLowerCase();
    if (normalized === 'anthropic' || normalized === 'claude') return 'anthropic';
    if (normalized === 'openai' || normalized === 'codex') return 'openai';
    throw new Error(`Unsupported provider "${provider}"; expected "anthropic" or "openai"`);
  }
  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    const lower = baseUrl.toLowerCase();
    if (lower.includes('anthropic') || /\/messages\/?$/.test(lower)) return 'anthropic';
    if (lower.includes('openai') || /\/responses\/?$/.test(lower)) return 'openai';
  }
  if (typeof model === 'string' && model.trim()) {
    return inferProviderFromModel(model, 'anthropic');
  }
  return 'anthropic';
}

export function resolveEndpointUrl(provider, baseUrl) {
  const raw = (baseUrl && String(baseUrl).trim()) || DEFAULT_BASE_URLS[provider];
  const parsed = validateEndpointUrl(raw);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');

  if (provider === 'anthropic') {
    if (cleanPath.endsWith('/messages')) {
      parsed.pathname = cleanPath;
    } else if (cleanPath.endsWith('/v1')) {
      parsed.pathname = `${cleanPath}/messages`;
    } else {
      parsed.pathname = `${cleanPath}/v1/messages`;
    }
  } else {
    if (cleanPath.endsWith('/responses')) {
      parsed.pathname = cleanPath;
    } else if (cleanPath.endsWith('/v1')) {
      parsed.pathname = `${cleanPath}/responses`;
    } else {
      parsed.pathname = `${cleanPath}/v1/responses`;
    }
  }

  return parsed.toString();
}

function toNonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function toNonNegFloat(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizeHeaderLookup(headers) {
  const map = new Map();
  if (!headers) return map;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => map.set(String(key).toLowerCase(), String(value)));
  } else if (typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined && v !== null) {
        map.set(String(k).toLowerCase(), String(v));
      }
    }
  }
  return map;
}

function extractSignedReceipt(headerMap, bodyObj) {
  const isReceiptCandidate = (val) =>
    Boolean(
      val &&
        typeof val === 'object' &&
        !Array.isArray(val) &&
        val.payload &&
        typeof val.payload === 'object' &&
        !Array.isArray(val.payload) &&
        typeof val.signature === 'string' &&
        val.signature.trim().length > 0
    );

  for (const headerKey of ['x-cacheaudit-receipt', 'x-signed-receipt', 'x-receipt']) {
    const raw = headerMap.get(headerKey);
    if (!raw || raw.length > 16384) continue;
    const trimmed = raw.trim();
    try {
      const parsed = trimmed.startsWith('{')
        ? JSON.parse(trimmed)
        : JSON.parse(Buffer.from(trimmed, 'base64url').toString('utf8'));
      if (isReceiptCandidate(parsed)) return parsed;
    } catch {
      // Ignore malformed optional receipt headers.
    }
  }

  if (bodyObj && typeof bodyObj === 'object') {
    if (isReceiptCandidate(bodyObj.receipt)) return bodyObj.receipt;
    if (isReceiptCandidate(bodyObj.signed_receipt)) return bodyObj.signed_receipt;
  }

  return null;
}

function extractBilledCost(headerMap, bodyObj, explicitBilledCost) {
  if (explicitBilledCost !== undefined && explicitBilledCost !== null) {
    return toNonNegFloat(explicitBilledCost);
  }
  for (const key of ['x-billed-cost-usd', 'x-cost-usd', 'x-request-cost-usd', 'x-usage-cost']) {
    if (headerMap.has(key)) {
      const parsed = toNonNegFloat(headerMap.get(key));
      if (parsed !== null) return parsed;
    }
  }
  if (bodyObj && typeof bodyObj === 'object') {
    const candidates = [
      bodyObj.cost_usd,
      bodyObj.billed_cost_usd,
      bodyObj.usage?.cost_usd,
      bodyObj.usage?.cost,
      bodyObj.response?.usage?.cost_usd,
      bodyObj.response?.usage?.cost,
    ];
    for (const c of candidates) {
      const parsed = toNonNegFloat(c);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function normalizeAnthropicUsage(rawUsage = {}) {
  const uncachedInputTokens = toNonNegInt(rawUsage.input_tokens);
  const cacheReadTokens = toNonNegInt(rawUsage.cache_read_input_tokens);
  const rawCacheWrite = toNonNegInt(rawUsage.cache_creation_input_tokens);
  const eph5m = toNonNegInt(rawUsage.cache_creation?.ephemeral_5m_input_tokens);
  const eph1h = toNonNegInt(rawUsage.cache_creation?.ephemeral_1h_input_tokens);
  let cacheWrite5mTokens = 0;
  let cacheWrite1hTokens = 0;
  if (eph5m + eph1h > 0) {
    cacheWrite5mTokens = eph5m;
    cacheWrite1hTokens = eph1h;
  } else {
    cacheWrite5mTokens = rawCacheWrite;
  }
  const outputTokens = toNonNegInt(rawUsage.output_tokens);
  const totalInputTokens =
    uncachedInputTokens + cacheReadTokens + cacheWrite5mTokens + cacheWrite1hTokens;
  return {
    uncachedInputTokens,
    cacheReadTokens,
    cacheWrite5mTokens,
    cacheWrite1hTokens,
    outputTokens,
    totalInputTokens,
  };
}

function normalizeOpenAIUsage(rawUsage = {}) {
  const rawInput = toNonNegInt(rawUsage.input_tokens ?? rawUsage.prompt_tokens);
  const rawCached = toNonNegInt(
    rawUsage.input_tokens_details?.cached_tokens ??
      rawUsage.input_token_details?.cached_tokens ??
      rawUsage.prompt_tokens_details?.cached_tokens ??
      rawUsage.cached_input_tokens ??
      rawUsage.cached_tokens
  );
  const totalInputTokens = Math.max(rawInput, rawCached);
  const cacheReadTokens = Math.min(totalInputTokens, rawCached);
  const uncachedInputTokens = Math.max(0, totalInputTokens - cacheReadTokens);
  const outputTokens = toNonNegInt(rawUsage.output_tokens ?? rawUsage.completion_tokens);
  return {
    uncachedInputTokens,
    cacheReadTokens,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    outputTokens,
    totalInputTokens,
  };
}

function parseSseFrames(buffer, { flush = false } = {}) {
  const normalized = flush
    ? buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    : buffer.replace(/\r\n/g, '\n').replace(/\r(?!$)/g, '\n');
  const frames = [];
  let splitIdx;
  let rest = normalized;
  while ((splitIdx = rest.indexOf('\n\n')) !== -1) {
    const rawFrame = rest.slice(0, splitIdx);
    rest = rest.slice(splitIdx + 2);
    if (!rawFrame.trim()) continue;
    let eventName = null;
    const dataLines = [];
    for (const line of rawFrame.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      frames.push({ event: eventName, data: dataLines.join('\n') });
    }
  }
  return { frames, rest };
}

function mergeMonotonicUsage(target, incoming) {
  if (!incoming || typeof incoming !== 'object') return target;
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      const prev = Number(target[k]);
      target[k] = Number.isFinite(prev) ? Math.max(prev, v) : v;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const prevObj =
        target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])
          ? { ...target[k] }
          : {};
      target[k] = mergeMonotonicUsage(prevObj, v);
    } else if (target[k] === undefined) {
      target[k] = v;
    }
  }
  return target;
}

function sanitizeSnippet(rawText, maxLen, secrets) {
  const str = typeof rawText === 'string' ? rawText : String(rawText ?? '');
  if (!str) return '';
  const maxSecretLen = secrets.reduce(
    (max, s) =>
      typeof s === 'string' ? Math.max(max, s.length, encodeURIComponent(s).length) : max,
    0
  );
  const tailGuard = Math.max(maxSecretLen, 64);
  const windowLen = Math.max(65536, maxLen + tailGuard * 4);
  const truncatedInput = str.length > windowLen;
  const cleaned = sanitizeText(truncatedInput ? str.slice(0, windowLen) : str, secrets);
  if (cleaned.length > maxLen) {
    return cleaned.slice(0, maxLen);
  }
  if (truncatedInput) {
    return cleaned.slice(0, Math.max(0, cleaned.length - tailGuard));
  }
  return cleaned;
}

async function consumeStreamBody(body, provider, startMs, now, secrets) {
  const decoder = new TextDecoder();
  let buffer = '';
  let firstDeltaMs = null;
  let firstAnyEventMs = null;
  let responseModel = null;
  let responseId = null;
  let mergedUsage = {};
  let billedCostFromStream = null;

  const processFrame = (frame) => {
    if (!frame.data || frame.data === '[DONE]') return;
    let payload;
    try {
      payload = JSON.parse(frame.data);
    } catch {
      return;
    }

    const evtType = payload.type || frame.event || '';
    const tNow = now();
    if (firstAnyEventMs === null) {
      firstAnyEventMs = tNow;
    }

    if (evtType === 'error' || evtType === 'response.failed') {
      const errMsg =
        payload.error?.message ||
        payload.response?.error?.message ||
        JSON.stringify(payload.error || payload);
      throw new Error(`Upstream stream error: ${sanitizeSnippet(String(errMsg), 400, secrets)}`);
    }

    if (provider === 'anthropic') {
      if (evtType === 'message_start' && payload.message) {
        responseModel = payload.message.model || responseModel;
        responseId = payload.message.id || responseId;
        if (payload.message.usage) {
          mergeMonotonicUsage(mergedUsage, payload.message.usage);
        }
      } else if (evtType === 'content_block_delta' || evtType === 'content_block_start') {
        if (firstDeltaMs === null) firstDeltaMs = tNow;
      } else if (evtType === 'message_delta' && payload.usage) {
        mergeMonotonicUsage(mergedUsage, payload.usage);
      }
      const streamCost = extractBilledCost(new Map(), payload, null);
      if (streamCost !== null) billedCostFromStream = streamCost;
    } else {
      if (
        evtType === 'response.output_text.delta' ||
        evtType === 'response.reasoning_summary_text.delta' ||
        evtType === 'response.content_part.added' ||
        evtType === 'response.output_item.added'
      ) {
        if (firstDeltaMs === null) firstDeltaMs = tNow;
      } else if (
        evtType === 'response.completed' ||
        evtType === 'response.done' ||
        evtType === 'response.incomplete'
      ) {
        const resp = payload.response || payload;
        responseModel = resp.model || responseModel;
        responseId = resp.id || responseId;
        if (resp.usage) {
          mergedUsage = { ...mergedUsage, ...resp.usage };
        }
      } else if (evtType === 'response.created' && payload.response) {
        responseModel = payload.response.model || responseModel;
        responseId = payload.response.id || responseId;
      }
      const streamCost = extractBilledCost(new Map(), payload, null);
      if (streamCost !== null) billedCostFromStream = streamCost;
    }
  };

  if (typeof body === 'string') {
    const { frames, rest } = parseSseFrames(`${body}\n\n`, { flush: true });
    for (const frame of frames) processFrame(frame);
    if (rest.trim()) {
      const tail = parseSseFrames(`${rest}\n\n`, { flush: true });
      for (const frame of tail.frames) processFrame(frame);
    }
  } else {
    for await (const chunk of body) {
      const text =
        typeof chunk === 'string'
          ? chunk
          : decoder.decode(chunk, { stream: true });
      buffer += text;
      const { frames, rest } = parseSseFrames(buffer, { flush: false });
      buffer = rest;
      for (const frame of frames) processFrame(frame);
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const { frames } = parseSseFrames(`${buffer}\n\n`, { flush: true });
      for (const frame of frames) processFrame(frame);
    }
  }

  const endMs = now();
  const ttftMs = Math.max(0, (firstDeltaMs ?? firstAnyEventMs ?? endMs) - startMs);
  const totalLatencyMs = Math.max(0, endMs - startMs);
  const usage =
    provider === 'anthropic'
      ? normalizeAnthropicUsage(mergedUsage)
      : normalizeOpenAIUsage(mergedUsage);

  return {
    streamed: true,
    responseModel,
    responseId,
    usage,
    ttftMs,
    totalLatencyMs,
    billedCostFromStream,
  };
}

function buildRequestForTurn({ provider, model, prefix, turn, stream, probeRunId }) {
  const userDirective =
    turn === 1
      ? 'Cache audit turn 1. Reply with exactly: OK-1'
      : 'Cache audit turn 2. Reply with exactly: OK-2';

  if (provider === 'anthropic') {
    return {
      model,
      max_tokens: 16,
      stream,
      system: [
        {
          type: 'text',
          text: prefix,
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [
        {
          role: 'user',
          content: userDirective,
        },
      ],
    };
  }

  return {
    model,
    max_output_tokens: 32,
    store: false,
    stream,
    prompt_cache_key: `cacheaudit-${probeRunId}`,
    instructions: prefix,
    input: userDirective,
  };
}

function buildHeaders({ provider, apiKey, stream }) {
  const headers = {
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
    'user-agent': 'cacheaudit/0.1.0',
  };
  if (provider === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function defaultFetchTransport(request) {
  return fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: JSON.stringify(request.body),
    signal: request.signal,
  });
}

async function executeTurn({
  provider,
  url,
  apiKey,
  model,
  prefix,
  turn,
  stream,
  probeRunId,
  timeoutMs,
  transport,
  now,
  secrets,
}) {
  const bodyPayload = buildRequestForTurn({
    provider,
    model,
    prefix,
    turn,
    stream,
    probeRunId,
  });
  const headers = buildHeaders({ provider, apiKey, stream });

  const controller = new AbortController();
  const timer =
    timeoutMs > 0
      ? setTimeout(() => controller.abort(new Error(`Turn ${turn} timed out after ${timeoutMs}ms`)), timeoutMs)
      : null;

  const startMs = now();
  let rawResponse;
  try {
    rawResponse = await transport({
      url,
      method: 'POST',
      headers,
      body: bodyPayload,
      signal: controller.signal,
      turn,
      provider,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    const msg = sanitizeText(err?.message || String(err), secrets);
    throw new Error(`Probe turn ${turn} transport error: ${msg}`);
  }

  try {
    const status = rawResponse?.status ?? 200;
    const headerMap = normalizeHeaderLookup(rawResponse?.headers);
    const contentType = (headerMap.get('content-type') || '').toLowerCase();

    const isWebResponse = typeof rawResponse?.text === 'function';

    if (status < 200 || status >= 300) {
      let errText = '';
      if (isWebResponse) {
        errText = await rawResponse.text().catch(() => '');
      } else if (typeof rawResponse?.body === 'string') {
        errText = rawResponse.body;
      } else if (rawResponse?.body && typeof rawResponse.body === 'object') {
        errText = JSON.stringify(rawResponse.body);
      }
      const cleanSnippet = sanitizeSnippet(errText, 400, secrets);
      throw new Error(
        `Probe turn ${turn} failed with HTTP ${status}${cleanSnippet ? `: ${cleanSnippet}` : ''}`
      );
    }

    const isAsyncIterable =
      rawResponse?.body &&
      typeof rawResponse.body !== 'string' &&
      typeof rawResponse.body[Symbol.asyncIterator] === 'function';
    const isSseText =
      typeof rawResponse?.body === 'string' &&
      (contentType.includes('text/event-stream') ||
        rawResponse.body.includes('data: ') ||
        rawResponse.body.includes('event: '));
    const shouldParseSse =
      (isWebResponse && contentType.includes('text/event-stream') && rawResponse.body) ||
      (!isWebResponse && (isAsyncIterable || isSseText));

    if (shouldParseSse) {
      const streamResult = await consumeStreamBody(
        rawResponse.body,
        provider,
        startMs,
        now,
        secrets
      );
      const billedCostUsd = extractBilledCost(
        headerMap,
        null,
        rawResponse.billedCostUsd ?? streamResult.billedCostFromStream
      );
      const receipt = extractSignedReceipt(headerMap, null);
      return {
        turn,
        status,
        streamed: true,
        responseModel: streamResult.responseModel || model,
        responseId: streamResult.responseId,
        usage: streamResult.usage,
        ttftMs: rawResponse.ttftMs ?? streamResult.ttftMs,
        totalLatencyMs: rawResponse.totalLatencyMs ?? streamResult.totalLatencyMs,
        billedCostUsd,
        receipt,
      };
    }

    let jsonBody;
    if (isWebResponse) {
      const rawText = await rawResponse.text();
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        throw new Error(
          `Probe turn ${turn} returned non-JSON response: ${sanitizeSnippet(rawText, 200, secrets)}`
        );
      }
    } else if (typeof rawResponse?.body === 'string') {
      try {
        jsonBody = JSON.parse(rawResponse.body);
      } catch {
        throw new Error(
          `Probe turn ${turn} returned non-JSON response: ${sanitizeSnippet(rawResponse.body, 200, secrets)}`
        );
      }
    } else {
      jsonBody = rawResponse?.body ?? {};
    }

    const endMs = now();
    const totalLatencyMs = rawResponse.totalLatencyMs ?? Math.max(0, endMs - startMs);
    const ttftMs = rawResponse.ttftMs ?? totalLatencyMs;
    const rawUsage = jsonBody.usage || jsonBody.response?.usage || {};
    const usage =
      provider === 'anthropic'
        ? normalizeAnthropicUsage(rawUsage)
        : normalizeOpenAIUsage(rawUsage);

    const billedCostUsd = extractBilledCost(
      headerMap,
      jsonBody,
      rawResponse.billedCostUsd
    );
    const receipt = extractSignedReceipt(headerMap, jsonBody);

    return {
      turn,
      status,
      streamed: false,
      responseModel: jsonBody.model || jsonBody.response?.model || model,
      responseId: jsonBody.id || jsonBody.response?.id || null,
      usage,
      ttftMs,
      totalLatencyMs,
      billedCostUsd,
      receipt,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Evaluate neutral pass / warn / skimming verdict from two-turn probe metrics.
 */
export function evaluateProbeVerdict({
  provider,
  turn1,
  turn2,
  turn1Econ,
  turn2Econ,
  thresholds = {},
}) {
  const minCacheableTokens = thresholds.minCacheableTokens ?? 1024;
  const passThreshold = thresholds.passThreshold ?? 0.7;
  const skimmingThreshold = thresholds.skimmingThreshold ?? 0.15;
  const minDiscountFractionOfMax = thresholds.minDiscountFractionOfMax ?? 0.55;

  const turn2TotalInput = turn2.usage.totalInputTokens;
  const turn2CacheRead = turn2.usage.cacheReadTokens;
  const turn2CacheWrite = turn2.usage.cacheWrite5mTokens + turn2.usage.cacheWrite1hTokens;
  const turn1CacheWrite = turn1.usage.cacheWrite5mTokens + turn1.usage.cacheWrite1hTokens;

  const cachePassThroughRatio =
    turn2TotalInput > 0 ? turn2CacheRead / turn2TotalInput : 0;

  const expectedCacheableTokens =
    provider === 'anthropic' && turn1CacheWrite > 0
      ? turn1CacheWrite
      : turn1.usage.totalInputTokens;

  const prefixCoverageRatio =
    expectedCacheableTokens > 0
      ? Math.min(1, turn2CacheRead / expectedCacheableTokens)
      : cachePassThroughRatio;

  const tokenImpliedDiscountRatio = turn2Econ.tokenImpliedDiscountRatio;

  let billedDiscountRatio = null;
  if (
    turn1.billedCostUsd !== null &&
    turn1.billedCostUsd > 0 &&
    turn2.billedCostUsd !== null &&
    turn2.billedCostUsd >= 0
  ) {
    // Adjust Turn 1 billed cost to uncached-equivalent baseline when Turn 1 paid a write surcharge.
    const turn1Adjustment =
      turn1Econ.totalActualCostUsd > 0
        ? turn1Econ.totalNoCacheCostUsd / turn1Econ.totalActualCostUsd
        : 1;
    const uncachedBaselineCost = turn1.billedCostUsd * turn1Adjustment;
    billedDiscountRatio =
      uncachedBaselineCost > 0
        ? Math.max(-1, Math.min(1, 1 - turn2.billedCostUsd / uncachedBaselineCost))
        : null;
  }

  const effectiveDiscountRatio =
    billedDiscountRatio !== null
      ? Math.min(tokenImpliedDiscountRatio, billedDiscountRatio)
      : tokenImpliedDiscountRatio;

  const effectiveInputMultiplier = Math.max(0, 1 - effectiveDiscountRatio);
  const ttftSpeedupRatio =
    turn1.ttftMs > 0 && turn2.ttftMs > 0 ? turn1.ttftMs / turn2.ttftMs : null;

  const reasons = [];
  const notes = [];

  if (turn1.usage.cacheReadTokens > 0) {
    notes.push('turn1_already_warm');
  }

  let verdict = 'pass';
  let verdictSummary = 'Prompt-cache pass-through verified across two identical-prefix turns.';

  if (turn2TotalInput >= minCacheableTokens && turn2CacheRead === 0) {
    verdict = 'skimming';
    reasons.push('zero_cache_read_on_identical_prefix');
    if (provider === 'anthropic' && turn1CacheWrite > 0) {
      reasons.push('turn1_wrote_cache_but_turn2_read_zero');
    }
    if (ttftSpeedupRatio !== null && ttftSpeedupRatio >= 1.5) {
      reasons.push('ttft_speedup_without_reported_cache_read');
    }
    verdictSummary =
      'Zero cached input tokens reported on Turn 2 despite identical prefix above the cache threshold; indicates cache stripping, prefix mutation, or cache skimming.';
  } else if (turn2TotalInput >= minCacheableTokens && cachePassThroughRatio < skimmingThreshold) {
    verdict = 'skimming';
    reasons.push('negligible_cache_pass_through');
    verdictSummary =
      'Negligible cache read pass-through (<15%) on Turn 2 despite identical prefix; consistent with broken caching or cache skimming.';
  } else if (
    billedDiscountRatio !== null &&
    tokenImpliedDiscountRatio >= 0.4 &&
    billedDiscountRatio < tokenImpliedDiscountRatio * 0.45
  ) {
    verdict = 'skimming';
    reasons.push('billed_cost_discount_mismatch');
    verdictSummary =
      'Response reported cached input tokens, but billed cost did not reflect the corresponding prompt-cache discount.';
  } else if (turn2TotalInput < minCacheableTokens) {
    verdict = 'warn';
    reasons.push('below_min_cacheable_threshold');
    verdictSummary =
      'Turn 2 input token count was below the 1,024-token prompt-cache threshold; pass-through result is inconclusive.';
  } else if (cachePassThroughRatio < passThreshold) {
    verdict = 'warn';
    reasons.push('partial_cache_pass_through');
    verdictSummary =
      'Partial prompt-cache pass-through observed (between 15% and 70%); check prefix stability, middleware injection, or minimum token alignment.';
  } else if (provider === 'anthropic' && turn2CacheWrite > turn2TotalInput * 0.25) {
    verdict = 'warn';
    reasons.push('unexpected_turn2_cache_rewrite');
    verdictSummary =
      'Turn 2 incurred significant cache creation writes despite sending an identical prefix.';
  } else if (
    billedDiscountRatio !== null &&
    tokenImpliedDiscountRatio >= 0.3 &&
    billedDiscountRatio < tokenImpliedDiscountRatio * 0.75
  ) {
    verdict = 'warn';
    reasons.push('partial_billed_discount_shortfall');
    verdictSummary =
      'Billed cost discount was noticeably smaller than the token-implied prompt-cache discount.';
  } else if (
    effectiveDiscountRatio <
    turn2Econ.maxTheoreticalCacheDiscount * minDiscountFractionOfMax
  ) {
    verdict = 'warn';
    reasons.push('effective_discount_below_expected');
    verdictSummary =
      'Effective prompt-cache discount fell below the expected tier baseline for this model.';
  } else {
    verdict = 'pass';
    reasons.push('cache_pass_through_verified');
  }

  return {
    verdict,
    verdictSummary,
    reasons,
    notes,
    metrics: {
      cachePassThroughRatio: round4(cachePassThroughRatio),
      prefixCoverageRatio: round4(prefixCoverageRatio),
      tokenImpliedDiscountRatio: round4(tokenImpliedDiscountRatio),
      billedDiscountRatio: billedDiscountRatio === null ? null : round4(billedDiscountRatio),
      effectiveDiscountRatio: round4(effectiveDiscountRatio),
      effectiveInputMultiplier: round4(effectiveInputMultiplier),
      maxTheoreticalCacheDiscount: round4(turn2Econ.maxTheoreticalCacheDiscount),
      ttftTurn1Ms: round2(turn1.ttftMs),
      ttftTurn2Ms: round2(turn2.ttftMs),
      ttftSpeedupRatio: ttftSpeedupRatio === null ? null : round2(ttftSpeedupRatio),
      turn1LatencyMs: round2(turn1.totalLatencyMs),
      turn2LatencyMs: round2(turn2.totalLatencyMs),
      estimatedProbeCostUsd: round6(
        turn1Econ.totalActualCostUsd + turn2Econ.totalActualCostUsd
      ),
    },
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round6(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/**
 * Run a two-turn fixed-prefix prompt-cache pass-through probe.
 * Supports Anthropic /v1/messages and OpenAI /v1/responses, with injectable
 * transport for 100% offline testing. Never prints or returns raw API keys.
 */
export async function runProbe(options = {}) {
  const provider = resolveProvider({
    provider: options.provider,
    model: options.model,
    baseUrl: options.baseUrl,
  });
  const model = (options.model && String(options.model).trim()) || DEFAULT_MODELS[provider];
  const endpointUrl = resolveEndpointUrl(provider, options.baseUrl);
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const secrets = apiKey ? [apiKey] : [];

  if (!apiKey && !options.allowEmptyKey) {
    const envHint = provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
    throw new Error(
      `Missing API key for ${provider} probe. Set ${envHint} or pass --api-key.`
    );
  }

  const stream = options.stream !== false;
  const timeoutMs = options.timeoutMs ?? 15000;
  const settleDelayMs = options.settleDelayMs ?? 300;
  const prefixTokens = options.prefixTokens ?? 2200;
  const probeRunId = options.probeRunId || randomUUID();
  const transport = options.transport || defaultFetchTransport;
  const now = options.now || (() => performance.now());
  const sleep =
    options.sleep ||
    ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const prefix = buildFixedPrefix({ probeRunId, targetTokens: prefixTokens });
  const probeStartMs = now();

  const turn1 = await executeTurn({
    provider,
    url: endpointUrl,
    apiKey,
    model,
    prefix,
    turn: 1,
    stream,
    probeRunId,
    timeoutMs,
    transport,
    now,
    secrets,
  });

  if (settleDelayMs > 0) {
    await sleep(settleDelayMs);
  }

  const turn2 = await executeTurn({
    provider,
    url: endpointUrl,
    apiKey,
    model,
    prefix,
    turn: 2,
    stream,
    probeRunId,
    timeoutMs,
    transport,
    now,
    secrets,
  });

  const totalProbeDurationMs = round2(Math.max(0, now() - probeStartMs));
  const resolvedModel = turn2.responseModel || turn1.responseModel || model;

  const turn1Econ = calculateTurnEconomics({
    model: resolvedModel,
    provider,
    ...turn1.usage,
    customPricing: options.customPricing,
  });
  const turn2Econ = calculateTurnEconomics({
    model: resolvedModel,
    provider,
    ...turn2.usage,
    customPricing: options.customPricing,
  });

  const evaluation = evaluateProbeVerdict({
    provider,
    turn1,
    turn2,
    turn1Econ,
    turn2Econ,
    thresholds: options.thresholds,
  });

  const capturedReceipt = turn2.receipt || turn1.receipt || null;
  const report = {
    mode: 'probe',
    schemaVersion: '1.0',
    timestamp: new Date().toISOString(),
    probeRunId,
    provider,
    endpoint: sanitizeUrl(endpointUrl, secrets),
    requestedModel: model,
    resolvedModel,
    keyFingerprint: fingerprintSecret(apiKey),
    verdict: evaluation.verdict,
    verdictSummary: evaluation.verdictSummary,
    reasons: evaluation.reasons,
    notes: evaluation.notes,
    metrics: {
      ...evaluation.metrics,
      totalProbeDurationMs,
    },
    pricing: {
      family: turn2Econ.pricing.family,
      inputPerMTok: turn2Econ.pricing.inputPerMTok,
      outputPerMTok: turn2Econ.pricing.outputPerMTok,
      cacheReadMultiplier: turn2Econ.pricing.cacheReadMultiplier,
      estimated: Boolean(turn2Econ.pricing.estimated),
    },
    turns: {
      turn1: {
        status: turn1.status,
        streamed: turn1.streamed,
        responseId: turn1.responseId,
        ttftMs: round2(turn1.ttftMs),
        totalLatencyMs: round2(turn1.totalLatencyMs),
        billedCostUsd: turn1.billedCostUsd,
        usage: turn1.usage,
      },
      turn2: {
        status: turn2.status,
        streamed: turn2.streamed,
        responseId: turn2.responseId,
        ttftMs: round2(turn2.ttftMs),
        totalLatencyMs: round2(turn2.totalLatencyMs),
        billedCostUsd: turn2.billedCostUsd,
        usage: turn2.usage,
      },
    },
  };

  if (capturedReceipt) {
    report.receipt = capturedReceipt;
  }

  return report;
}
