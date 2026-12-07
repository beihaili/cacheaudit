import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFixedPrefix,
  resolveEndpointUrl,
  resolveProvider,
  runProbe,
} from '../src/probe.mjs';

function makeChunkedStream(chunks, onChunk) {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < chunks.length; i++) {
        if (onChunk) onChunk(i);
        yield Buffer.from(chunks[i], 'utf8');
      }
    },
  };
}

test('probe helpers: deterministic prefix and URL/provider resolution', () => {
  const p1 = buildFixedPrefix({ probeRunId: 'fixed-run-1', targetTokens: 2000 });
  const p2 = buildFixedPrefix({ probeRunId: 'fixed-run-1', targetTokens: 2000 });
  const p3 = buildFixedPrefix({ probeRunId: 'fixed-run-2', targetTokens: 2000 });
  assert.equal(p1, p2);
  assert.notEqual(p1, p3);
  assert.ok(p1.length > 4000);

  assert.equal(resolveProvider({ model: 'claude-sonnet-4-5' }), 'anthropic');
  assert.equal(resolveProvider({ model: 'gpt-5.2' }), 'openai');
  assert.equal(resolveProvider({ baseUrl: 'https://relay.example.com/v1/responses' }), 'openai');

  assert.equal(
    resolveEndpointUrl('anthropic', 'https://relay.example.com'),
    'https://relay.example.com/v1/messages'
  );
  assert.equal(
    resolveEndpointUrl('anthropic', 'https://relay.example.com/proxy/v1/'),
    'https://relay.example.com/proxy/v1/messages'
  );
  assert.equal(
    resolveEndpointUrl('openai', 'https://relay.example.com/gateway'),
    'https://relay.example.com/gateway/v1/responses'
  );
  assert.equal(
    resolveEndpointUrl('openai', 'https://relay.example.com/v1/responses'),
    'https://relay.example.com/v1/responses'
  );
});

test('probe: Anthropic /v1/messages SSE streaming passes with verified pass-through & TTFT', async () => {
  const secretKey = 'ca-test-anthropic-secret-8877665544';
  const captured = [];
  let clock = 1000;
  const now = () => clock;

  const transport = async (req) => {
    captured.push(req);
    if (req.turn === 1) {
      clock += 320; // headers arrive
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: makeChunkedStream(
          [
            `event: message_start\ndata: ${JSON.stringify({
              type: 'message_start',
              message: {
                id: 'msg_probe_1',
                model: 'claude-sonnet-4-5-20250929',
                usage: {
                  input_tokens: 20,
                  cache_creation_input_tokens: 2200,
                  cache_read_input_tokens: 0,
                  output_tokens: 1,
                },
              },
            })}\n\n`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'OK-1' },
            })}\n\n`,
            `event: message_delta\ndata: ${JSON.stringify({
              type: 'message_delta',
              usage: { output_tokens: 4 },
            })}\n\n`,
          ],
          (idx) => {
            if (idx === 1) clock += 480; // TTFT = 800ms
            if (idx === 2) clock += 100; // total = 900ms
          }
        ),
      };
    }

    clock += 120;
    return {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: makeChunkedStream(
        [
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: {
              id: 'msg_probe_2',
              model: 'claude-sonnet-4-5-20250929',
              usage: {
                input_tokens: 22,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 2200,
                output_tokens: 1,
              },
            },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'OK-2' },
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            type: 'message_delta',
            usage: { output_tokens: 4 },
          })}\n\n`,
        ],
        (idx) => {
          if (idx === 1) clock += 180; // TTFT = 300ms
          if (idx === 2) clock += 50; // total = 350ms
        }
      ),
    };
  };

  const report = await runProbe({
    provider: 'anthropic',
    baseUrl: 'https://gateway.example.test',
    apiKey: secretKey,
    model: 'claude-sonnet-4-5',
    settleDelayMs: 0,
    probeRunId: 'test-run-anth-pass',
    transport,
    now,
  });

  assert.equal(captured.length, 2);
  assert.equal(captured[0].url, 'https://gateway.example.test/v1/messages');
  assert.equal(captured[0].headers['x-api-key'], secretKey);
  assert.equal(captured[0].headers['anthropic-version'], '2023-06-01');
  // Exact same fixed prefix across Turn 1 and Turn 2
  assert.equal(captured[0].body.system[0].text, captured[1].body.system[0].text);
  assert.deepEqual(captured[0].body.system[0].cache_control, { type: 'ephemeral' });
  // API key must never appear in request body or final report
  assert.equal(JSON.stringify(captured[0].body).includes(secretKey), false);
  assert.equal(JSON.stringify(report).includes(secretKey), false);

  assert.equal(report.verdict, 'pass');
  assert.equal(report.resolvedModel, 'claude-sonnet-4-5-20250929');
  assert.equal(report.turns.turn1.usage.cacheWrite5mTokens, 2200);
  assert.equal(report.turns.turn2.usage.cacheReadTokens, 2200);
  assert.equal(report.turns.turn2.usage.outputTokens, 4);
  assert.ok(report.metrics.cachePassThroughRatio > 0.98);
  assert.ok(report.metrics.effectiveDiscountRatio > 0.85);
  assert.equal(report.metrics.ttftTurn1Ms, 800);
  assert.equal(report.metrics.ttftTurn2Ms, 300);
  assert.ok(report.metrics.ttftSpeedupRatio > 2.5);
});

test('probe: OpenAI /v1/responses SSE streaming passes and extracts cached_tokens', async () => {
  const secretKey = 'ca-test-openai-secret-1122334455';
  const captured = [];
  let clock = 5000;

  const transport = async (req) => {
    captured.push(req);
    const isTurn1 = req.turn === 1;
    const cached = isTurn1 ? 0 : 2176;
    const chunks = [
      `event: response.created\ndata: ${JSON.stringify({
        type: 'response.created',
        response: { id: `resp_${req.turn}`, model: 'gpt-5.2' },
      })}\n\n`,
      `event: response.output_text.delta\ndata: ${JSON.stringify({
        type: 'response.output_text.delta',
        delta: isTurn1 ? 'OK-1' : 'OK-2',
      })}\n\n`,
      `event: response.completed\ndata: ${JSON.stringify({
        type: 'response.completed',
        response: {
          id: `resp_${req.turn}`,
          model: 'gpt-5.2',
          usage: {
            input_tokens: 2304,
            output_tokens: 6,
            total_tokens: 2310,
            input_tokens_details: { cached_tokens: cached },
          },
        },
      })}\n\n`,
    ];

    return {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: makeChunkedStream(chunks, (idx) => {
        if (idx === 1) clock += isTurn1 ? 600 : 220;
        if (idx === 2) clock += 60;
      }),
    };
  };

  const report = await runProbe({
    provider: 'openai',
    baseUrl: 'https://openai-relay.example.test/v1',
    apiKey: secretKey,
    model: 'gpt-5.2',
    settleDelayMs: 0,
    probeRunId: 'test-run-oai-pass',
    transport,
    now: () => clock,
  });

  assert.equal(captured[0].url, 'https://openai-relay.example.test/v1/responses');
  assert.equal(captured[0].headers.authorization, `Bearer ${secretKey}`);
  assert.equal(captured[0].body.instructions, captured[1].body.instructions);
  assert.equal(captured[0].body.store, false);
  assert.equal(captured[0].body.temperature, undefined);
  assert.equal(JSON.stringify(report).includes(secretKey), false);

  assert.equal(report.verdict, 'pass');
  assert.equal(report.turns.turn2.usage.cacheReadTokens, 2176);
  assert.equal(report.turns.turn2.usage.uncachedInputTokens, 128);
  assert.ok(report.metrics.cachePassThroughRatio > 0.94);
  assert.ok(report.metrics.effectiveDiscountRatio > 0.84);
  assert.equal(report.metrics.ttftTurn1Ms, 600);
  assert.equal(report.metrics.ttftTurn2Ms, 220);
});

test('probe: detects zero cache pass-through skimming with latency divergence signal', async () => {
  const transport = async (req) => {
    if (req.turn === 1) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        ttftMs: 1200,
        totalLatencyMs: 1400,
        body: {
          id: 'msg_skim_1',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 25,
            cache_creation_input_tokens: 2200,
            cache_read_input_tokens: 0,
            output_tokens: 5,
          },
        },
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      ttftMs: 300, // Fast TTFT suggests upstream cached, yet 0 cached tokens returned!
      totalLatencyMs: 380,
      body: {
        id: 'msg_skim_2',
        model: 'claude-sonnet-4-5',
        usage: {
          input_tokens: 2225,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    };
  };

  const report = await runProbe({
    provider: 'anthropic',
    apiKey: 'ca-test-skim-key-0001',
    stream: false,
    settleDelayMs: 0,
    transport,
  });

  assert.equal(report.verdict, 'skimming');
  assert.equal(report.metrics.cachePassThroughRatio, 0);
  assert.equal(report.metrics.effectiveDiscountRatio, 0);
  assert.ok(report.reasons.includes('zero_cache_read_on_identical_prefix'));
  assert.ok(report.reasons.includes('turn1_wrote_cache_but_turn2_read_zero'));
  assert.ok(report.reasons.includes('ttft_speedup_without_reported_cache_read'));
});

test('probe: detects billing-vs-token skimming when billed cost ignores reported cache discount', async () => {
  const transport = async (req) => ({
    status: 200,
    headers: {
      'content-type': 'application/json',
      'x-billed-cost-usd': req.turn === 1 ? '0.0100' : '0.0095', // Only 5% cheaper!
    },
    ttftMs: req.turn === 1 ? 500 : 200,
    totalLatencyMs: req.turn === 1 ? 600 : 250,
    body: {
      id: `resp_bill_${req.turn}`,
      model: 'gpt-5.2',
      usage: {
        input_tokens: 2200,
        output_tokens: 8,
        input_tokens_details: { cached_tokens: req.turn === 1 ? 0 : 2100 },
      },
    },
  });

  const report = await runProbe({
    provider: 'openai',
    apiKey: 'ca-test-billing-skim-0002',
    stream: false,
    settleDelayMs: 0,
    transport,
  });

  assert.equal(report.verdict, 'skimming');
  assert.ok(report.reasons.includes('billed_cost_discount_mismatch'));
  assert.ok(report.metrics.tokenImpliedDiscountRatio > 0.8);
  assert.ok(report.metrics.billedDiscountRatio < 0.1);
  assert.ok(report.metrics.effectiveDiscountRatio < 0.1);
});

test('probe: emits warn verdict for partial pass-through, sub-threshold input, and Turn 2 rewrite', async () => {
  // 1. Partial pass-through (45%)
  const partialReport = await runProbe({
    provider: 'openai',
    apiKey: 'ca-test-warn-0001',
    stream: false,
    settleDelayMs: 0,
    transport: async (req) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      ttftMs: 250,
      totalLatencyMs: 300,
      body: {
        model: 'gpt-5.2',
        usage: {
          input_tokens: 2200,
          output_tokens: 5,
          input_tokens_details: { cached_tokens: req.turn === 1 ? 0 : 1000 },
        },
      },
    }),
  });
  assert.equal(partialReport.verdict, 'warn');
  assert.ok(partialReport.reasons.includes('partial_cache_pass_through'));

  // 2. Below 1024-token threshold
  const smallReport = await runProbe({
    provider: 'openai',
    apiKey: 'ca-test-warn-0002',
    stream: false,
    settleDelayMs: 0,
    transport: async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      ttftMs: 100,
      totalLatencyMs: 120,
      body: {
        model: 'gpt-5.2',
        usage: { input_tokens: 500, output_tokens: 5, input_tokens_details: { cached_tokens: 0 } },
      },
    }),
  });
  assert.equal(smallReport.verdict, 'warn');
  assert.ok(smallReport.reasons.includes('below_min_cacheable_threshold'));

  // 3. Anthropic unexpected Turn 2 cache rewrite
  const rewriteReport = await runProbe({
    provider: 'anthropic',
    apiKey: 'ca-test-warn-0003',
    stream: false,
    settleDelayMs: 0,
    transport: async (req) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      ttftMs: 300,
      totalLatencyMs: 350,
      body: {
        model: 'claude-sonnet-4-5',
        usage:
          req.turn === 1
            ? { input_tokens: 20, cache_creation_input_tokens: 2200, cache_read_input_tokens: 0, output_tokens: 4 }
            : { input_tokens: 20, cache_creation_input_tokens: 800, cache_read_input_tokens: 2200, output_tokens: 4 },
      },
    }),
  });
  assert.equal(rewriteReport.verdict, 'warn');
  assert.ok(rewriteReport.reasons.includes('unexpected_turn2_cache_rewrite'));
});

test('probe: redacts API key from HTTP error bodies and stream errors', async () => {
  const secret = 'ca-ultra-secret-token-never-print-9999';
  await assert.rejects(
    () =>
      runProbe({
        provider: 'anthropic',
        apiKey: secret,
        settleDelayMs: 0,
        transport: async () => ({
          status: 401,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ error: { message: `Invalid x-api-key: ${secret}` } }),
        }),
      }),
    (err) => {
      assert.match(err.message, /HTTP 401/);
      assert.equal(err.message.includes(secret), false);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );

  await assert.rejects(
    () =>
      runProbe({
        provider: 'openai',
        apiKey: secret,
        settleDelayMs: 0,
        transport: async () => ({
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: `event: error\ndata: ${JSON.stringify({
            type: 'error',
            error: { message: `Rejected Authorization: Bearer ${secret}` },
          })}\n\n`,
        }),
      }),
    (err) => {
      assert.match(err.message, /Upstream stream error/);
      assert.equal(err.message.includes(secret), false);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );
});

test('probe: handles Web Response ReadableStream with split CRLF frames and respects timeoutMs', async () => {
  const encoder = new TextEncoder();
  const transport = async (req) => {
    const cached = req.turn === 1 ? 0 : 2100;
    const payload = JSON.stringify({
      type: 'response.completed',
      response: {
        id: `web_${req.turn}`,
        model: 'gpt-5.2',
        usage: {
          input_tokens: 2200,
          output_tokens: 5,
          input_tokens_details: { cached_tokens: cached },
        },
      },
    });
    // Split right between \r and \n and right through JSON payload
    const part1 = `event: response.output_text.delta\r`;
    const part2 = `\ndata: {"type":"response.output_text.delta","delta":"OK"}\r\n\r\n`;
    const part3 = `event: response.completed\r\ndata: ${payload.slice(0, 40)}`;
    const part4 = `${payload.slice(40)}\r\n\r\n`;

    const readable = new ReadableStream({
      start(controller) {
        for (const p of [part1, part2, part3, part4]) {
          controller.enqueue(encoder.encode(p));
        }
        controller.close();
      },
    });

    return new Response(readable, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    });
  };

  const report = await runProbe({
    provider: 'openai',
    apiKey: 'ca-web-response-test-key',
    settleDelayMs: 0,
    transport,
  });

  assert.equal(report.verdict, 'pass');
  assert.equal(report.turns.turn2.streamed, true);
  assert.equal(report.turns.turn2.usage.cacheReadTokens, 2100);

  // Timeout check using AbortSignal
  await assert.rejects(
    () =>
      runProbe({
        provider: 'anthropic',
        apiKey: 'ca-timeout-test-key',
        timeoutMs: 25,
        settleDelayMs: 0,
        transport: (req) =>
          new Promise((_, reject) => {
            req.signal.addEventListener('abort', () => reject(req.signal.reason));
          }),
      }),
    /timed out after 25ms/
  );
});

test('probe: Anthropic SSE message_delta zero-valued fields do not erase message_start cache counts', async () => {
  const transport = async (req) => {
    const isTurn1 = req.turn === 1;
    const startUsage = isTurn1
      ? {
          input_tokens: 20,
          cache_creation_input_tokens: 2200,
          cache_read_input_tokens: 0,
          output_tokens: 1,
          cache_creation: { ephemeral_5m_input_tokens: 2200, ephemeral_1h_input_tokens: 0 },
        }
      : {
          input_tokens: 22,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 2200,
          output_tokens: 1,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
        };

    // Common Go / gateway serialization: message_delta emits 0 for input/cache fields & empty/zero cache_creation
    const deltaUsage = isTurn1
      ? {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 6,
          cache_creation: { ephemeral_5m_input_tokens: 0 },
        }
      : {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 7,
          cache_creation: {},
        };

    return {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: makeChunkedStream([
        `event: message_start\ndata: ${JSON.stringify({
          type: 'message_start',
          message: { id: `msg_z_${req.turn}`, model: 'claude-sonnet-4-5', usage: startUsage },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'OK' },
        })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({
          type: 'message_delta',
          usage: deltaUsage,
        })}\n\n`,
      ]),
    };
  };

  const report = await runProbe({
    provider: 'anthropic',
    apiKey: 'ca-zero-delta-test-key',
    settleDelayMs: 0,
    transport,
  });

  assert.equal(report.verdict, 'pass');
  assert.equal(report.turns.turn1.usage.cacheWrite5mTokens, 2200);
  assert.equal(report.turns.turn1.usage.outputTokens, 6);
  assert.equal(report.turns.turn2.usage.cacheReadTokens, 2200);
  assert.equal(report.turns.turn2.usage.uncachedInputTokens, 22);
  assert.equal(report.turns.turn2.usage.outputTokens, 7);
});

test('probe: redacts API keys straddling truncation boundaries across HTTP errors and non-JSON bodies', async () => {
  const secret = 'ca-boundary-secret-0123456789abcdef';
  const secretPrefix = secret.slice(0, 10);

  // 1. HTTP 500 body with secret starting at offset 388 (straddles 400-char snippet limit)
  const errBody400 = `${'x'.repeat(388)}${secret}${'y'.repeat(60)}`;
  await assert.rejects(
    () =>
      runProbe({
        provider: 'anthropic',
        apiKey: secret,
        settleDelayMs: 0,
        transport: async () => ({
          status: 500,
          headers: { 'content-type': 'text/plain' },
          body: errBody400,
        }),
      }),
    (err) => {
      assert.match(err.message, /HTTP 500/);
      assert.equal(err.message.includes(secret), false);
      assert.equal(err.message.includes(secretPrefix), false);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );

  // 2. Non-JSON plain-string rawResponse.body with secret straddling 200-char limit
  const badBody200 = `${'z'.repeat(190)}${secret}<html>bad gateway</html>`;
  await assert.rejects(
    () =>
      runProbe({
        provider: 'openai',
        apiKey: secret,
        stream: false,
        settleDelayMs: 0,
        transport: async () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: badBody200,
        }),
      }),
    (err) => {
      assert.match(err.message, /returned non-JSON response/);
      assert.equal(err.message.includes(secret), false);
      assert.equal(err.message.includes(secretPrefix), false);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );

  // 3. Web Response non-JSON body with secret straddling 200-char limit
  await assert.rejects(
    () =>
      runProbe({
        provider: 'openai',
        apiKey: secret,
        stream: false,
        settleDelayMs: 0,
        transport: async () =>
          new Response(badBody200, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }),
    (err) => {
      assert.match(err.message, /returned non-JSON response/);
      assert.equal(err.message.includes(secret), false);
      assert.equal(err.message.includes(secretPrefix), false);
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    }
  );
});
