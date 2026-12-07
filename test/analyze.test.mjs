import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { analyzeLogs } from '../src/analyze.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'cacheaudit-test-'));
}

test('analyze: parses Claude ~/.claude/projects/**/*.jsonl with message.id deduplication and TTL writes', async () => {
  const root = makeTempDir();
  try {
    const projectDir = join(root, 'projects', 'demo-app');
    mkdirSync(projectDir, { recursive: true });

    const lines = [
      // Turn 0 (cold start) emitted across 2 streaming JSONL lines with identical message.id
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-claude-1',
        timestamp: '2026-12-06T10:00:00.000Z',
        message: {
          id: 'msg_01',
          model: 'claude-sonnet-4-5',
          role: 'assistant',
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 20_000,
            cache_read_input_tokens: 0,
            output_tokens: 25,
          },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-claude-1',
        timestamp: '2026-12-06T10:00:01.000Z',
        message: {
          id: 'msg_01',
          model: 'claude-sonnet-4-5',
          role: 'assistant',
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 20_000,
            cache_read_input_tokens: 0,
            output_tokens: 300,
          },
        },
      }),
      // Turn 1 (warm hit: 21,000 cached, 2,000 new write)
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-claude-1',
        timestamp: '2026-12-06T10:01:00.000Z',
        message: {
          id: 'msg_02',
          model: 'claude-sonnet-4-5',
          role: 'assistant',
          usage: {
            input_tokens: 500,
            cache_creation_input_tokens: 2000,
            cache_read_input_tokens: 21_000,
            output_tokens: 200,
          },
        },
      }),
      // Malformed JSON line should be safely counted and skipped
      '{bad json line',
    ];

    writeFileSync(join(projectDir, 'transcript.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const report = await analyzeLogs({
      source: 'claude',
      claudeDir: join(root, 'projects'),
      codexDir: null,
    });

    assert.equal(report.summary.filesScanned, 1);
    assert.equal(report.summary.sessionsAnalyzed, 1);
    assert.equal(report.summary.turnsAnalyzed, 2); // Deduplicated from 3 lines -> 2 turns
    assert.equal(report.summary.warmTurnsAnalyzed, 1);
    assert.equal(report.summary.malformedLines, 1);

    // Tokens: Turn 0 = 21,000 in (1k uncached + 20k write5m), 300 out
    //         Turn 1 = 23,500 in (500 uncached + 2k write5m + 21k cache_read), 200 out
    assert.equal(report.summary.tokens.totalInput, 44_500);
    assert.equal(report.summary.tokens.cacheRead, 21_000);
    assert.equal(report.summary.tokens.cacheWrite5m, 22_000);
    assert.equal(report.summary.tokens.output, 500);

    // Warm turn cached all 21,000 tokens from Turn 0 -> zero cache-miss bleed!
    assert.equal(report.summary.cacheMissBleedTokens, 0);
    assert.equal(report.summary.cacheMissBleedUsd, 0);
    assert.equal(report.summary.bleedEvents, 0);
    assert.equal(report.summary.healthStatus, 'healthy');
    assert.ok(report.summary.estimatedSavingsUsd > 0);
    assert.ok(report.summary.warmCacheHitRate > 0.89);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('analyze: parses Codex rollout token_count deltas, skips duplicates, and reads response.done fallback', async () => {
  const root = makeTempDir();
  try {
    const sessDir = join(root, 'sessions', '2026', '12', '07');
    mkdirSync(sessDir, { recursive: true });
    // Ignored files/dirs
    mkdirSync(join(root, 'worktrees', 'ignored'), { recursive: true });
    writeFileSync(
      join(root, 'history.jsonl'),
      `${JSON.stringify({ usage: { input_tokens: 999999, output_tokens: 100 } })}\n`,
      'utf8'
    );
    writeFileSync(
      join(root, 'worktrees', 'ignored', 'junk.jsonl'),
      `${JSON.stringify({ usage: { input_tokens: 999999, output_tokens: 100 } })}\n`,
      'utf8'
    );

    const rolloutLines = [
      JSON.stringify({
        timestamp: '2026-12-07T08:00:00.000Z',
        type: 'session_meta',
        payload: { id: 'codex-sess-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T08:00:01.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-5.2-codex' },
      }),
      // Null info snapshot before first turn
      JSON.stringify({
        timestamp: '2026-12-07T08:00:02.000Z',
        type: 'event_msg',
        payload: { type: 'token_count', info: null },
      }),
      // Turn 0: 20,000 input, 0 cached, 100 output
      JSON.stringify({
        timestamp: '2026-12-07T08:00:10.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 20_000,
              cached_input_tokens: 0,
              output_tokens: 100,
              total_tokens: 20_100,
            },
            last_token_usage: {
              input_tokens: 20_000,
              cached_input_tokens: 0,
              output_tokens: 100,
              total_tokens: 20_100,
            },
          },
        },
      }),
      // Duplicate identical token_count snapshot (must be skipped!)
      JSON.stringify({
        timestamp: '2026-12-07T08:00:11.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 20_000,
              cached_input_tokens: 0,
              output_tokens: 100,
              total_tokens: 20_100,
            },
            last_token_usage: {
              input_tokens: 20_000,
              cached_input_tokens: 0,
              output_tokens: 100,
              total_tokens: 20_100,
            },
          },
        },
      }),
      // Turn 1: delta 24,000 input, 20,000 cached, 150 output
      JSON.stringify({
        timestamp: '2026-12-07T08:01:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 44_000,
              cached_input_tokens: 20_000,
              output_tokens: 250,
              total_tokens: 44_250,
            },
            last_token_usage: {
              input_tokens: 24_000,
              cached_input_tokens: 20_000,
              output_tokens: 150,
              total_tokens: 24_150,
            },
          },
        },
      }),
    ];
    writeFileSync(join(sessDir, 'rollout-1.jsonl'), `${rolloutLines.join('\n')}\n`, 'utf8');

    // Fallback Responses API log file
    const fallbackLines = [
      JSON.stringify({
        type: 'response.done',
        timestamp: '2026-12-07T09:00:00.000Z',
        response: {
          id: 'resp_fallback_1',
          model: 'gpt-5.2',
          usage: {
            input_tokens: 10_000,
            output_tokens: 50,
            input_token_details: { cached_tokens: 8_000 },
          },
        },
      }),
      // Duplicate response id skipped
      JSON.stringify({
        type: 'response.done',
        timestamp: '2026-12-07T09:00:00.000Z',
        response: {
          id: 'resp_fallback_1',
          model: 'gpt-5.2',
          usage: {
            input_tokens: 10_000,
            output_tokens: 50,
            input_token_details: { cached_tokens: 8_000 },
          },
        },
      }),
    ];
    writeFileSync(join(root, 'responses-usage.jsonl'), `${fallbackLines.join('\n')}\n`, 'utf8');

    const report = await analyzeLogs({
      source: 'codex',
      claudeDir: null,
      codexDir: root,
    });

    assert.equal(report.summary.filesScanned, 2); // history.jsonl and worktrees skipped
    assert.equal(report.summary.sessionsAnalyzed, 2);
    assert.equal(report.summary.turnsAnalyzed, 3);
    assert.equal(report.summary.tokens.totalInput, 54_000); // 20k + 24k + 10k
    assert.equal(report.summary.tokens.cacheRead, 28_000); // 0 + 20k + 8k
    assert.equal(report.summary.tokens.uncachedInput, 26_000);
    assert.equal(report.summary.tokens.output, 300);
    assert.equal(report.summary.cacheMissBleedUsd, 0);
    assert.equal(report.byModel.length, 2);
    assert.equal(report.byModel[0].model, 'gpt-5.2-codex');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('analyze: accurately quantifies cache-miss bleed on broken/skimming multi-turn sessions', async () => {
  const root = makeTempDir();
  try {
    const projectDir = join(root, 'projects', 'bleed-test');
    mkdirSync(projectDir, { recursive: true });

    // 3-turn Claude Sonnet session ($3/M input, 0.1x cache read = $0.30/M, 1.25x write = $3.75/M)
    // Turn 0: 100k uncached (cold start -> $0 bleed)
    // Turn 1: 100k uncached, 0 cache read -> 100k missed * ($3.00 - $0.30)/M = $0.2700 bleed
    // Turn 2: 100k cache_write_5m, 0 cache read -> 100k missed * ($3.75 - $0.30)/M = $0.3450 bleed
    const lines = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'bleed-sess',
        timestamp: '2026-12-07T10:00:00.000Z',
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'bleed-sess',
        timestamp: '2026-12-07T10:01:00.000Z',
        message: {
          id: 'm2',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'bleed-sess',
        timestamp: '2026-12-07T10:02:00.000Z',
        message: {
          id: 'm3',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 0, cache_creation_input_tokens: 100_000, cache_read_input_tokens: 0, output_tokens: 100 },
        },
      }),
    ];
    writeFileSync(join(projectDir, 'bleed.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const report = await analyzeLogs({
      source: 'claude',
      claudeDir: join(root, 'projects'),
      codexDir: null,
    });

    assert.equal(report.summary.cacheHitRate, 0);
    assert.equal(report.summary.warmCacheHitRate, 0);
    assert.equal(report.summary.bleedEvents, 2);
    assert.equal(report.summary.cacheMissBleedTokens, 200_000);
    assert.ok(Math.abs(report.summary.cacheMissBleedUsd - 0.615) < 1e-4);
    assert.equal(report.summary.healthStatus, 'bleeding');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('analyze: respects date filters (--days / --since / --until) and handles missing dirs gracefully', async () => {
  const root = makeTempDir();
  try {
    const projectDir = join(root, 'projects', 'date-test');
    mkdirSync(projectDir, { recursive: true });
    const lines = [
      JSON.stringify({
        type: 'assistant',
        sessionId: 'old-sess',
        timestamp: '2026-11-01T10:00:00.000Z',
        message: {
          id: 'old_1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 10_000, cache_read_input_tokens: 0, output_tokens: 50 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'recent-sess',
        timestamp: '2026-12-06T10:00:00.000Z',
        message: {
          id: 'new_1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 1_000, cache_read_input_tokens: 19_000, output_tokens: 50 },
        },
      }),
    ];
    writeFileSync(join(projectDir, 'dates.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const recent = await analyzeLogs({
      source: 'all',
      claudeDir: join(root, 'projects'),
      codexDir: join(root, 'does-not-exist'),
      days: 7,
      nowMs: Date.parse('2026-12-07T12:00:00.000Z'),
    });

    assert.equal(recent.summary.turnsAnalyzed, 1);
    assert.equal(recent.summary.tokens.cacheRead, 19_000);
    assert.equal(recent.bySource.codex.directoryExists, false);

    const empty = await analyzeLogs({
      source: 'all',
      claudeDir: join(root, 'missing-claude'),
      codexDir: join(root, 'missing-codex'),
    });
    assert.equal(empty.summary.turnsAnalyzed, 0);
    assert.equal(empty.summary.healthStatus, 'no_data');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('analyze: handles Claude 1h ephemeral cache creation TTL and avoids cross-folder filename collisions', async () => {
  const root = makeTempDir();
  try {
    const dirA = join(root, 'proj-a');
    const dirB = join(root, 'proj-b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });

    // Both files are named "session.jsonl" without explicit sessionId -> must stay 2 separate sessions!
    writeFileSync(
      join(dirA, 'session.jsonl'),
      `${JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-07T08:00:00.000Z',
        message: {
          id: 'msg_a1',
          model: 'claude-opus-4-6',
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 50_000,
            cache_creation: { ephemeral_5m_input_tokens: 10_000, ephemeral_1h_input_tokens: 40_000 },
            cache_read_input_tokens: 0,
            output_tokens: 100,
          },
        },
      })}\n`,
      'utf8'
    );
    writeFileSync(
      join(dirB, 'session.jsonl'),
      `${JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-07T08:05:00.000Z',
        message: {
          id: 'msg_b1',
          model: 'claude-opus-4-6',
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 50_000,
            output_tokens: 100,
          },
        },
      })}\n`,
      'utf8'
    );

    const report = await analyzeLogs({
      source: 'claude',
      claudeDir: root,
      codexDir: null,
    });

    assert.equal(report.summary.sessionsAnalyzed, 2);
    assert.equal(report.summary.turnsAnalyzed, 2);
    assert.equal(report.summary.warmTurnsAnalyzed, 0);
    assert.equal(report.summary.tokens.cacheWrite5m, 10_000);
    assert.equal(report.summary.tokens.cacheWrite1h, 40_000);
    assert.equal(report.summary.tokens.cacheRead, 50_000);
    // 1h write surcharge (40k * 1.0x * $5/M = $0.20) + 5m write surcharge (10k * 0.25x * $5/M = $0.0125) = $0.2125
    assert.ok(Math.abs(report.summary.cacheWriteSurchargeUsd - 0.2125) < 1e-4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('analyze: isolates Claude subagent/sidechain timelines from parent session without inflating session count', async () => {
  const root = makeTempDir();
  try {
    const projDir = join(root, 'projects', 'demo');
    const subagentsDir = join(projDir, 'parent-sess', 'subagents');
    mkdirSync(subagentsDir, { recursive: true });

    // Parent session: Turn 0 (50k cold) at 10:00, Turn 1 (55k, 0 cache read -> REAL 50k bleed) at 10:03
    writeFileSync(
      join(projDir, 'parent-sess.jsonl'),
      [
        JSON.stringify({
          type: 'assistant',
          sessionId: 'parent-sess',
          timestamp: '2026-12-07T10:00:00.000Z',
          message: {
            id: 'p_turn_0',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 50_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100 },
          },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'parent-sess',
          timestamp: '2026-12-07T10:03:00.000Z',
          message: {
            id: 'p_turn_1',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 55_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100 },
          },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    // Interleaved subagent sharing parent sessionId: Turn 0 (8k cold at 10:01 -> must NOT bleed), Turn 1 (9k with 8k cached at 10:02 -> 0 bleed)
    writeFileSync(
      join(subagentsDir, 'agent-sub1.jsonl'),
      [
        JSON.stringify({
          type: 'assistant',
          sessionId: 'parent-sess',
          agentId: 'sub1',
          isSidechain: true,
          timestamp: '2026-12-07T10:01:00.000Z',
          message: {
            id: 's_turn_0',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 8_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 },
          },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'parent-sess',
          agentId: 'sub1',
          isSidechain: true,
          timestamp: '2026-12-07T10:02:00.000Z',
          message: {
            id: 's_turn_1',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 1_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 8_000, output_tokens: 50 },
          },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const report = await analyzeLogs({
      source: 'claude',
      claudeDir: join(root, 'projects'),
      codexDir: null,
    });

    // Parent + subagent share parent-sess -> 1 session, 4 total turns, 2 warm turns (parent Turn 1 + subagent Turn 1)
    assert.equal(report.summary.sessionsAnalyzed, 1);
    assert.equal(report.summary.turnsAnalyzed, 4);
    assert.equal(report.summary.warmTurnsAnalyzed, 2);
    // Only parent Turn 1 bled (full 50,000 prior parent tokens, NOT masked to 9,000 by subagent, and subagent cold start did NOT bleed!)
    assert.equal(report.summary.bleedEvents, 1);
    assert.equal(report.summary.cacheMissBleedTokens, 50_000);
    // 50k * ($3.00 - $0.30)/M = $0.135
    assert.ok(Math.abs(report.summary.cacheMissBleedUsd - 0.135) < 1e-4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('analyze: rejects invalid since/until/days options instead of silently ignoring filters', async () => {
  await assert.rejects(() => analyzeLogs({ since: 'not-a-date', claudeDir: null, codexDir: null }), /Invalid "since"/);
  await assert.rejects(() => analyzeLogs({ until: '2026-99-99', claudeDir: null, codexDir: null }), /Invalid "until"/);
  await assert.rejects(() => analyzeLogs({ since: '', claudeDir: null, codexDir: null }), /Invalid "since"/);
  await assert.rejects(() => analyzeLogs({ days: 0, claudeDir: null, codexDir: null }), /Invalid "days"/);
  await assert.rejects(() => analyzeLogs({ days: -5, claudeDir: null, codexDir: null }), /Invalid "days"/);
  await assert.rejects(() => analyzeLogs({ days: '', claudeDir: null, codexDir: null }), /Invalid "days"/);
  await assert.rejects(() => analyzeLogs({ days: Number.NaN, claudeDir: null, codexDir: null }), /Invalid "days"/);
  await assert.rejects(
    () =>
      analyzeLogs({
        since: '2026-12-08T00:00:00.000Z',
        until: '2026-12-01T00:00:00.000Z',
        claudeDir: null,
        codexDir: null,
      }),
    /Invalid date range/
  );
});
