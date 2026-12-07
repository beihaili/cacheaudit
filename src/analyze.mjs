import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { calculateTurnEconomics } from './pricing.mjs';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'worktrees',
  'shell_snapshots',
  'skills',
  'vendor_imports',
  'backups',
  'cache',
  'attachments',
  'generated_images',
  'plugins',
  'pets',
  'visualizations',
  'tmp',
  '.tmp',
  'sqlite',
  'state',
  'browser',
]);

const CODEX_SKIP_FILES = new Set([
  'history.jsonl',
  'session_index.jsonl',
  'transcription-history.jsonl',
]);

function toNonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function parseTimestampMs(raw) {
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function walkJsonlFiles(rootDir, { skipFiles = new Set() } = {}) {
  const results = [];
  if (!rootDir || !existsSync(rootDir)) {
    return { exists: false, files: results, unreadableDirs: 0 };
  }
  let unreadableDirs = 0;

  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadableDirs += 1;
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (skipFiles.has(entry.name)) continue;
        results.push(join(dir, entry.name));
      }
    }
  };

  walk(rootDir);
  return { exists: true, files: results, unreadableDirs };
}

function normalizeClaudeUsage(rawUsage) {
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

function normalizeOpenAIUsageFields(rawUsage) {
  const rawInput = toNonNegInt(rawUsage.input_tokens ?? rawUsage.prompt_tokens);
  const rawCached = toNonNegInt(
    rawUsage.cached_input_tokens ??
      rawUsage.input_tokens_details?.cached_tokens ??
      rawUsage.input_token_details?.cached_tokens ??
      rawUsage.prompt_tokens_details?.cached_tokens ??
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

async function parseClaudeJsonlFile(filePath, globalDedupMap) {
  const records = [];
  let malformedLines = 0;
  let lineIndex = 0;
  const fallbackSessionId = filePath;

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const rawLine of rl) {
    lineIndex += 1;
    const line = rawLine.trim();
    if (!line) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      malformedLines += 1;
      continue;
    }

    if (!entry || typeof entry !== 'object') continue;

    let rawUsage = null;
    let model = null;
    let dedupKey = null;

    if (entry.message && typeof entry.message === 'object' && entry.message.usage && typeof entry.message.usage === 'object') {
      rawUsage = entry.message.usage;
      model = entry.message.model || entry.model || 'claude-unknown';
      dedupKey = entry.message.id || entry.requestId || null;
    } else if (
      entry.usage &&
      typeof entry.usage === 'object' &&
      ('cache_read_input_tokens' in entry.usage ||
        'cache_creation_input_tokens' in entry.usage ||
        String(entry.model || '').toLowerCase().startsWith('claude'))
    ) {
      rawUsage = entry.usage;
      model = entry.model || 'claude-unknown';
      dedupKey = entry.id || entry.requestId || null;
    }

    if (!rawUsage) continue;

    const usage = normalizeClaudeUsage(rawUsage);
    if (usage.totalInputTokens + usage.outputTokens === 0) continue;

    const timestampMs = parseTimestampMs(entry.timestamp ?? entry.created_at ?? entry.createdAt);
    const sessionId = String(entry.sessionId || entry.session_id || fallbackSessionId);
    const agentId = entry.agentId || entry.agent_id || null;
    const isSidechain = Boolean(entry.isSidechain || entry.is_sidechain);
    const isSubagentPath = /(?:^|[\\/])subagents[\\/]/.test(filePath);
    const timelineId = agentId
      ? `${sessionId}:agent:${agentId}`
      : isSidechain || isSubagentPath
        ? `${sessionId}:sidechain:${filePath}`
        : sessionId;

    if (dedupKey) {
      const existing = globalDedupMap.get(dedupKey);
      if (existing) {
        existing.uncachedInputTokens = Math.max(
          existing.uncachedInputTokens,
          usage.uncachedInputTokens
        );
        existing.cacheReadTokens = Math.max(existing.cacheReadTokens, usage.cacheReadTokens);
        existing.cacheWrite5mTokens = Math.max(
          existing.cacheWrite5mTokens,
          usage.cacheWrite5mTokens
        );
        existing.cacheWrite1hTokens = Math.max(
          existing.cacheWrite1hTokens,
          usage.cacheWrite1hTokens
        );
        existing.outputTokens = Math.max(existing.outputTokens, usage.outputTokens);
        existing.totalInputTokens =
          existing.uncachedInputTokens +
          existing.cacheReadTokens +
          existing.cacheWrite5mTokens +
          existing.cacheWrite1hTokens;
        if (!existing.timestampMs && timestampMs) existing.timestampMs = timestampMs;
        if (existing.model === 'claude-unknown' && model && model !== 'claude-unknown') {
          existing.model = model;
        }
        continue;
      }

      const rec = {
        source: 'claude',
        provider: 'anthropic',
        model: String(model || 'claude-unknown'),
        sessionId,
        timelineId,
        timestampMs,
        orderKey: lineIndex,
        ...usage,
      };
      globalDedupMap.set(dedupKey, rec);
      records.push(rec);
    } else {
      records.push({
        source: 'claude',
        provider: 'anthropic',
        model: String(model || 'claude-unknown'),
        sessionId,
        timelineId,
        timestampMs,
        orderKey: lineIndex,
        ...usage,
      });
    }
  }

  return { records, malformedLines };
}

async function parseCodexJsonlFile(filePath) {
  const tokenCountRecords = [];
  const fallbackRecords = [];
  const seenResponseIds = new Set();
  let malformedLines = 0;
  let lineIndex = 0;
  let sessionId = filePath;
  let currentModel = 'gpt-5-codex';
  let prevTotal = null;

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const rawLine of rl) {
    lineIndex += 1;
    const line = rawLine.trim();
    if (!line) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      malformedLines += 1;
      continue;
    }

    if (!entry || typeof entry !== 'object') continue;

    if (entry.type === 'session_meta' && entry.payload && typeof entry.payload === 'object') {
      if (entry.payload.id) sessionId = String(entry.payload.id);
      if (entry.payload.model) currentModel = String(entry.payload.model);
      continue;
    }

    if (entry.type === 'turn_context' && entry.payload && typeof entry.payload === 'object') {
      const detectedModel =
        entry.payload.model || entry.payload.collaboration_mode?.settings?.model;
      if (detectedModel) currentModel = String(detectedModel);
      continue;
    }

    if (entry.type === 'event_msg' && entry.payload?.type === 'token_count') {
      const info = entry.payload.info;
      if (!info || typeof info !== 'object') continue;

      const total = info.total_token_usage;
      const last = info.last_token_usage;
      let rawTurn = null;

      if (total && typeof total === 'object') {
        const snap = {
          input: toNonNegInt(total.input_tokens),
          cached: toNonNegInt(total.cached_input_tokens),
          output: toNonNegInt(total.output_tokens),
          totalTokens: toNonNegInt(total.total_tokens),
        };

        if (
          prevTotal &&
          snap.input === prevTotal.input &&
          snap.cached === prevTotal.cached &&
          snap.output === prevTotal.output &&
          snap.totalTokens === prevTotal.totalTokens
        ) {
          // Codex emits duplicate token_count snapshots on status refreshes; skip.
          continue;
        }

        if (!prevTotal) {
          if (last && typeof last === 'object' && toNonNegInt(last.input_tokens) + toNonNegInt(last.output_tokens) > 0) {
            rawTurn = {
              input_tokens: toNonNegInt(last.input_tokens),
              cached_input_tokens: toNonNegInt(last.cached_input_tokens),
              output_tokens: toNonNegInt(last.output_tokens),
            };
          } else {
            rawTurn = {
              input_tokens: snap.input,
              cached_input_tokens: snap.cached,
              output_tokens: snap.output,
            };
          }
        } else if (snap.input >= prevTotal.input && snap.output >= prevTotal.output) {
          const deltaInput = snap.input - prevTotal.input;
          const deltaCached = Math.max(0, snap.cached - prevTotal.cached);
          const deltaOutput = snap.output - prevTotal.output;
          if (deltaInput === 0 && deltaOutput === 0) {
            prevTotal = snap;
            continue;
          }
          rawTurn = {
            input_tokens: deltaInput,
            cached_input_tokens: Math.min(deltaInput, deltaCached),
            output_tokens: deltaOutput,
          };
        } else if (last && typeof last === 'object') {
          rawTurn = {
            input_tokens: toNonNegInt(last.input_tokens),
            cached_input_tokens: toNonNegInt(last.cached_input_tokens),
            output_tokens: toNonNegInt(last.output_tokens),
          };
        }

        prevTotal = snap;
      } else if (last && typeof last === 'object') {
        rawTurn = {
          input_tokens: toNonNegInt(last.input_tokens),
          cached_input_tokens: toNonNegInt(last.cached_input_tokens),
          output_tokens: toNonNegInt(last.output_tokens),
        };
      }

      if (!rawTurn) continue;
      const usage = normalizeOpenAIUsageFields(rawTurn);
      if (usage.totalInputTokens + usage.outputTokens === 0) continue;

      tokenCountRecords.push({
        source: 'codex',
        provider: 'openai',
        model: currentModel,
        sessionId,
        timestampMs: parseTimestampMs(entry.timestamp),
        orderKey: lineIndex,
        ...usage,
      });
      continue;
    }

    // Fallback: OpenAI Responses API style JSONL records (response.completed / response.done / direct usage)
    const respObj =
      entry.response && typeof entry.response === 'object' && entry.response.usage
        ? entry.response
        : entry.usage && typeof entry.usage === 'object'
          ? entry
          : null;

    if (respObj && respObj.usage && typeof respObj.usage === 'object') {
      const hasOpenAIFields =
        'input_tokens' in respObj.usage ||
        'prompt_tokens' in respObj.usage ||
        'cached_input_tokens' in respObj.usage;
      if (!hasOpenAIFields) continue;

      const respId = respObj.id || entry.id || null;
      if (respId) {
        if (seenResponseIds.has(respId)) continue;
        seenResponseIds.add(respId);
      }

      const usage = normalizeOpenAIUsageFields(respObj.usage);
      if (usage.totalInputTokens + usage.outputTokens === 0) continue;

      const model = respObj.model || entry.model || currentModel;
      fallbackRecords.push({
        source: 'codex',
        provider: 'openai',
        model: String(model),
        sessionId: String(entry.sessionId || entry.session_id || sessionId),
        timestampMs: parseTimestampMs(entry.timestamp ?? respObj.created_at ?? entry.created_at),
        orderKey: lineIndex,
        ...usage,
      });
    }
  }

  return {
    records: tokenCountRecords.length > 0 ? tokenCountRecords : fallbackRecords,
    malformedLines,
  };
}

function createEmptyAccumulator() {
  return {
    sessions: new Set(),
    turns: 0,
    warmTurns: 0,
    tokens: {
      totalInput: 0,
      uncachedInput: 0,
      cacheRead: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      output: 0,
    },
    warmTokens: {
      totalInput: 0,
      cacheRead: 0,
    },
    actualInputCostUsd: 0,
    noCacheInputCostUsd: 0,
    totalActualCostUsd: 0,
    totalNoCacheCostUsd: 0,
    grossCacheReadSavingsUsd: 0,
    cacheWriteSurchargeUsd: 0,
    estimatedSavingsUsd: 0,
    cacheMissBleedUsd: 0,
    cacheMissBleedTokens: 0,
    bleedEvents: 0,
  };
}

function addTurnToAccumulator(acc, turn, econ, bleed, isWarm) {
  acc.sessions.add(`${turn.source}:${turn.sessionId}`);
  acc.turns += 1;
  if (isWarm) {
    acc.warmTurns += 1;
    acc.warmTokens.totalInput += turn.totalInputTokens;
    acc.warmTokens.cacheRead += turn.cacheReadTokens;
  }

  acc.tokens.totalInput += turn.totalInputTokens;
  acc.tokens.uncachedInput += turn.uncachedInputTokens;
  acc.tokens.cacheRead += turn.cacheReadTokens;
  acc.tokens.cacheWrite5m += turn.cacheWrite5mTokens;
  acc.tokens.cacheWrite1h += turn.cacheWrite1hTokens;
  acc.tokens.output += turn.outputTokens;

  acc.actualInputCostUsd += econ.actualInputCostUsd;
  acc.noCacheInputCostUsd += econ.noCacheInputCostUsd;
  acc.totalActualCostUsd += econ.totalActualCostUsd;
  acc.totalNoCacheCostUsd += econ.totalNoCacheCostUsd;
  acc.grossCacheReadSavingsUsd += econ.grossCacheReadSavingsUsd;
  acc.cacheWriteSurchargeUsd += econ.cacheWriteSurchargeUsd;
  acc.estimatedSavingsUsd += econ.netSavingsUsd;

  acc.cacheMissBleedUsd += bleed.bleedUsd;
  acc.cacheMissBleedTokens += bleed.bleedTokens;
  if (bleed.isBleedEvent) acc.bleedEvents += 1;
}

function finalizeAccumulator(acc, extra = {}) {
  const cacheHitRate =
    acc.tokens.totalInput > 0 ? acc.tokens.cacheRead / acc.tokens.totalInput : 0;
  const warmCacheHitRate =
    acc.warmTokens.totalInput > 0
      ? acc.warmTokens.cacheRead / acc.warmTokens.totalInput
      : cacheHitRate;
  const effectiveInputMultiplier =
    acc.noCacheInputCostUsd > 0 ? acc.actualInputCostUsd / acc.noCacheInputCostUsd : 1;
  const effectiveDiscountRatio =
    acc.noCacheInputCostUsd > 0 ? acc.estimatedSavingsUsd / acc.noCacheInputCostUsd : 0;

  return {
    ...extra,
    sessions: acc.sessions.size,
    turns: acc.turns,
    warmTurns: acc.warmTurns,
    tokens: { ...acc.tokens },
    cacheHitRate: round4(cacheHitRate),
    warmCacheHitRate: round4(warmCacheHitRate),
    actualInputCostUsd: round4(acc.actualInputCostUsd),
    noCacheInputCostUsd: round4(acc.noCacheInputCostUsd),
    totalActualCostUsd: round4(acc.totalActualCostUsd),
    totalNoCacheCostUsd: round4(acc.totalNoCacheCostUsd),
    grossCacheReadSavingsUsd: round4(acc.grossCacheReadSavingsUsd),
    cacheWriteSurchargeUsd: round4(acc.cacheWriteSurchargeUsd),
    estimatedSavingsUsd: round4(acc.estimatedSavingsUsd),
    effectiveInputMultiplier: round4(effectiveInputMultiplier),
    effectiveDiscountRatio: round4(effectiveDiscountRatio),
    cacheMissBleedUsd: round4(acc.cacheMissBleedUsd),
    cacheMissBleedTokens: acc.cacheMissBleedTokens,
    bleedEvents: acc.bleedEvents,
  };
}

function computeWarmTurnBleed(turn, econ, prevTurnTotalInput, minCacheableTokens) {
  if (turn.totalInputTokens < minCacheableTokens || prevTurnTotalInput < minCacheableTokens) {
    return { bleedTokens: 0, bleedUsd: 0, isBleedEvent: false };
  }

  const expectedCacheable = Math.min(turn.totalInputTokens, prevTurnTotalInput);
  const missedCacheTokens = Math.max(0, expectedCacheable - turn.cacheReadTokens);
  if (missedCacheTokens === 0) {
    return { bleedTokens: 0, bleedUsd: 0, isBleedEvent: false };
  }

  const inputRate = econ.pricing.inputPerMTok / 1_000_000;
  const cacheReadRate = inputRate * econ.pricing.cacheReadMultiplier;
  const write5mRate = inputRate * econ.pricing.cacheWrite5mMultiplier;
  const write1hRate = inputRate * econ.pricing.cacheWrite1hMultiplier;

  const write1hApplied = Math.min(missedCacheTokens, turn.cacheWrite1hTokens);
  const write5mApplied = Math.min(missedCacheTokens - write1hApplied, turn.cacheWrite5mTokens);
  const uncachedApplied = Math.max(0, missedCacheTokens - write1hApplied - write5mApplied);

  const bleedUsd =
    write1hApplied * Math.max(0, write1hRate - cacheReadRate) +
    write5mApplied * Math.max(0, write5mRate - cacheReadRate) +
    uncachedApplied * Math.max(0, inputRate - cacheReadRate);

  const isBleedEvent =
    missedCacheTokens >= minCacheableTokens && turn.cacheReadTokens < expectedCacheable * 0.5;

  return {
    bleedTokens: missedCacheTokens,
    bleedUsd,
    isBleedEvent,
  };
}

function classifyHealthStatus(summary) {
  if (summary.turns === 0 || summary.tokens.totalInput === 0) {
    return 'no_data';
  }
  const referenceRate = summary.warmTurns > 0 ? summary.warmCacheHitRate : summary.cacheHitRate;
  const bleedShare =
    summary.noCacheInputCostUsd > 0
      ? summary.cacheMissBleedUsd / summary.noCacheInputCostUsd
      : 0;

  if (referenceRate < 0.25 || bleedShare >= 0.35) {
    return 'bleeding';
  }
  if (referenceRate < 0.65 || bleedShare >= 0.15) {
    return 'degraded';
  }
  return 'healthy';
}

/**
 * Analyze local ~/.claude/projects/**\/*.jsonl and ~/.codex/ usage logs
 * to compute real cache hit rate, estimated USD savings, and cache-miss bleed.
 */
export async function analyzeLogs(options = {}) {
  const source = String(options.source || 'all').toLowerCase();
  if (!['all', 'claude', 'codex'].includes(source)) {
    throw new Error(`Unsupported source "${source}"; expected "all", "claude", or "codex"`);
  }

  const home = options.homeDir || homedir();
  const claudeDir =
    options.claudeDir === null
      ? null
      : options.claudeDir || join(home, '.claude', 'projects');
  const codexDir =
    options.codexDir === null
      ? null
      : options.codexDir || join(home, '.codex');

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  let sinceMs = null;
  if (options.since !== undefined && options.since !== null) {
    sinceMs = parseTimestampMs(options.since);
    if (sinceMs === null) {
      throw new Error(`Invalid "since" timestamp: ${String(options.since)}`);
    }
  }

  let untilMs = null;
  if (options.until !== undefined && options.until !== null) {
    untilMs = parseTimestampMs(options.until);
    if (untilMs === null) {
      throw new Error(`Invalid "until" timestamp: ${String(options.until)}`);
    }
  }

  let days = null;
  if (options.days !== undefined && options.days !== null) {
    if (typeof options.days === 'string' && options.days.trim() === '') {
      throw new Error('Invalid "days" value: expected a positive finite number');
    }
    days = Number(options.days);
    if (!Number.isFinite(days) || days <= 0) {
      throw new Error(
        `Invalid "days" value "${options.days}": expected a positive finite number`
      );
    }
    const daysSinceMs = nowMs - days * 86_400_000;
    sinceMs = sinceMs !== null ? Math.max(sinceMs, daysSinceMs) : daysSinceMs;
  }

  if (sinceMs !== null && untilMs !== null && sinceMs > untilMs) {
    throw new Error(
      `Invalid date range: "since" (${new Date(sinceMs).toISOString()}) is after "until" (${new Date(untilMs).toISOString()})`
    );
  }
  const hasDateFilter = sinceMs !== null || untilMs !== null;
  const minCacheableTokens = options.minCacheableTokens ?? 1024;

  const allRecords = [];
  let totalMalformedLines = 0;
  let totalUnreadableFiles = 0;

  const sourceMeta = {
    claude: {
      enabled: source === 'all' || source === 'claude',
      directory: claudeDir,
      directoryExists: false,
      filesScanned: 0,
    },
    codex: {
      enabled: source === 'all' || source === 'codex',
      directory: codexDir,
      directoryExists: false,
      filesScanned: 0,
    },
  };

  if (sourceMeta.claude.enabled && claudeDir) {
    const discovered = walkJsonlFiles(claudeDir);
    sourceMeta.claude.directoryExists = discovered.exists;
    sourceMeta.claude.filesScanned = discovered.files.length;
    const globalClaudeDedup = new Map();
    for (const filePath of discovered.files) {
      try {
        const parsed = await parseClaudeJsonlFile(filePath, globalClaudeDedup);
        totalMalformedLines += parsed.malformedLines;
        allRecords.push(...parsed.records);
      } catch {
        totalUnreadableFiles += 1;
      }
    }
  }

  if (sourceMeta.codex.enabled && codexDir) {
    const discovered = walkJsonlFiles(codexDir, { skipFiles: CODEX_SKIP_FILES });
    sourceMeta.codex.directoryExists = discovered.exists;
    sourceMeta.codex.filesScanned = discovered.files.length;
    for (const filePath of discovered.files) {
      try {
        const parsed = await parseCodexJsonlFile(filePath);
        totalMalformedLines += parsed.malformedLines;
        allRecords.push(...parsed.records);
      } catch {
        totalUnreadableFiles += 1;
      }
    }
  }

  const filteredRecords = hasDateFilter
    ? allRecords.filter((rec) => {
        if (rec.timestampMs === null) return false;
        if (sinceMs !== null && rec.timestampMs < sinceMs) return false;
        if (untilMs !== null && rec.timestampMs > untilMs) return false;
        return true;
      })
    : allRecords;

  // Group records by isolated conversation timeline (separating Claude Code
  // subagents/sidechains from their parent session) to evaluate warm-turn
  // cache-miss bleed accurately while preserving parent sessionId for counting.
  const byTimeline = new Map();
  for (const rec of filteredRecords) {
    const key = `${rec.source}:${rec.timelineId || rec.sessionId}`;
    let list = byTimeline.get(key);
    if (!list) {
      list = [];
      byTimeline.set(key, list);
    }
    list.push(rec);
  }

  const overallAcc = createEmptyAccumulator();
  const sourceAccs = {
    claude: createEmptyAccumulator(),
    codex: createEmptyAccumulator(),
  };
  const modelAccs = new Map();

  for (const turns of byTimeline.values()) {
    turns.sort((a, b) => {
      if (a.timestampMs !== null && b.timestampMs !== null && a.timestampMs !== b.timestampMs) {
        return a.timestampMs - b.timestampMs;
      }
      return a.orderKey - b.orderKey;
    });

    let prevTurnTotalInput = 0;

    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      const isWarm = i > 0;
      const econ = calculateTurnEconomics({
        model: turn.model,
        provider: turn.provider,
        uncachedInputTokens: turn.uncachedInputTokens,
        cacheReadTokens: turn.cacheReadTokens,
        cacheWrite5mTokens: turn.cacheWrite5mTokens,
        cacheWrite1hTokens: turn.cacheWrite1hTokens,
        outputTokens: turn.outputTokens,
        customPricing: options.customPricing,
      });

      const bleed = isWarm
        ? computeWarmTurnBleed(turn, econ, prevTurnTotalInput, minCacheableTokens)
        : { bleedTokens: 0, bleedUsd: 0, isBleedEvent: false };

      addTurnToAccumulator(overallAcc, turn, econ, bleed, isWarm);
      addTurnToAccumulator(sourceAccs[turn.source], turn, econ, bleed, isWarm);

      const modelKey = `${turn.provider}:${turn.model}`;
      let modelEntry = modelAccs.get(modelKey);
      if (!modelEntry) {
        modelEntry = {
          model: turn.model,
          provider: turn.provider,
          pricingFamily: econ.pricing.family,
          pricingEstimated: Boolean(econ.pricing.estimated),
          acc: createEmptyAccumulator(),
        };
        modelAccs.set(modelKey, modelEntry);
      }
      addTurnToAccumulator(modelEntry.acc, turn, econ, bleed, isWarm);

      prevTurnTotalInput = turn.totalInputTokens;
    }
  }

  const baseSummary = finalizeAccumulator(overallAcc);
  const filesScanned =
    sourceMeta.claude.filesScanned + sourceMeta.codex.filesScanned;
  const summary = {
    filesScanned,
    sessionsAnalyzed: baseSummary.sessions,
    turnsAnalyzed: baseSummary.turns,
    warmTurnsAnalyzed: baseSummary.warmTurns,
    malformedLines: totalMalformedLines,
    unreadableFiles: totalUnreadableFiles,
    tokens: baseSummary.tokens,
    cacheHitRate: baseSummary.cacheHitRate,
    warmCacheHitRate: baseSummary.warmCacheHitRate,
    actualInputCostUsd: baseSummary.actualInputCostUsd,
    noCacheInputCostUsd: baseSummary.noCacheInputCostUsd,
    totalActualCostUsd: baseSummary.totalActualCostUsd,
    totalNoCacheCostUsd: baseSummary.totalNoCacheCostUsd,
    grossCacheReadSavingsUsd: baseSummary.grossCacheReadSavingsUsd,
    cacheWriteSurchargeUsd: baseSummary.cacheWriteSurchargeUsd,
    estimatedSavingsUsd: baseSummary.estimatedSavingsUsd,
    effectiveInputMultiplier: baseSummary.effectiveInputMultiplier,
    effectiveDiscountRatio: baseSummary.effectiveDiscountRatio,
    cacheMissBleedUsd: baseSummary.cacheMissBleedUsd,
    cacheMissBleedTokens: baseSummary.cacheMissBleedTokens,
    bleedEvents: baseSummary.bleedEvents,
    healthStatus: classifyHealthStatus(baseSummary),
  };

  const byModel = [...modelAccs.values()]
    .map((m) =>
      finalizeAccumulator(m.acc, {
        model: m.model,
        provider: m.provider,
        pricingFamily: m.pricingFamily,
        pricingEstimated: m.pricingEstimated,
      })
    )
    .sort((a, b) => b.tokens.totalInput - a.tokens.totalInput);

  return {
    mode: 'analyze',
    schemaVersion: '1.0',
    timestamp: new Date(nowMs).toISOString(),
    filters: {
      source,
      days: days && Number.isFinite(days) ? round2(days) : null,
      since: sinceMs !== null ? new Date(sinceMs).toISOString() : null,
      until: untilMs !== null ? new Date(untilMs).toISOString() : null,
    },
    summary,
    bySource: {
      claude: finalizeAccumulator(sourceAccs.claude, {
        enabled: sourceMeta.claude.enabled,
        directoryExists: sourceMeta.claude.directoryExists,
        filesScanned: sourceMeta.claude.filesScanned,
      }),
      codex: finalizeAccumulator(sourceAccs.codex, {
        enabled: sourceMeta.codex.enabled,
        directoryExists: sourceMeta.codex.directoryExists,
        filesScanned: sourceMeta.codex.filesScanned,
      }),
    },
    byModel,
  };
}
