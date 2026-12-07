import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.mjs';

const BIN_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cacheaudit.mjs');

function makeBufferStream() {
  let buf = '';
  return {
    write(chunk) {
      buf += String(chunk);
    },
    toString() {
      return buf;
    },
  };
}

test('cli: --help, --version, and argument conflict handling', async () => {
  const out1 = makeBufferStream();
  const err1 = makeBufferStream();
  assert.equal(await runCli(['--help'], { stdout: out1, stderr: err1 }), 0);
  assert.match(out1.toString(), /cacheaudit --probe/);
  assert.match(out1.toString(), /cacheaudit --analyze/);

  const out2 = makeBufferStream();
  assert.equal(await runCli(['--version'], { stdout: out2, stderr: makeBufferStream() }), 0);
  assert.match(out2.toString(), /^cacheaudit \d+\.\d+\.\d+/);

  const err3 = makeBufferStream();
  assert.equal(await runCli(['--probe', '--analyze'], { stdout: makeBufferStream(), stderr: err3 }), 1);
  assert.match(err3.toString(), /Cannot combine/);

  const err4 = makeBufferStream();
  assert.equal(await runCli(['--bogus-flag'], { stdout: makeBufferStream(), stderr: err4 }), 1);
  assert.match(err4.toString(), /Error:/);

  // Strict validation of invalid date and numeric CLI flags (must exit non-zero)
  const invalidInvocations = [
    ['--analyze', '--since', 'not-a-date'],
    ['--analyze', '--until', '2026-99-99'],
    ['--analyze', '--days', '0'],
    ['--analyze', '--days', ''],
    ['--analyze', '--since', '2026-12-08T00:00:00Z', '--until', '2026-12-01T00:00:00Z'],
    ['--probe', '--api-key', 'ca-test-key', '--timeout', ''],
    ['--probe', '--api-key', 'ca-test-key', '--timeout', '0'],
    ['--probe', '--api-key', 'ca-test-key', '--prefix-tokens', ''],
  ];
  for (const args of invalidInvocations) {
    const errBuf = makeBufferStream();
    const code = await runCli(args, { stdout: makeBufferStream(), stderr: errBuf, env: {} });
    assert.equal(code, 1, `Expected exit 1 for args: ${JSON.stringify(args)}`);
    assert.match(errBuf.toString(), /Error:/);
  }
});

test('cli: --probe --json and --strict exit codes with offline transport & zero key leakage', async () => {
  const secret = 'ca-cli-secret-token-never-expose-777';

  // PASS case
  const passOut = makeBufferStream();
  const passErr = makeBufferStream();
  const passCode = await runCli(
    ['--probe', '--provider', 'openai', '--model', 'gpt-5.2', '--no-stream', '--strict', '--json'],
    {
      stdout: passOut,
      stderr: passErr,
      env: { OPENAI_API_KEY: secret },
      probeRunId: 'cli-pass-1',
      transport: async (req) => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        ttftMs: req.turn === 1 ? 500 : 180,
        totalLatencyMs: req.turn === 1 ? 600 : 210,
        body: {
          id: `resp_${req.turn}`,
          model: 'gpt-5.2',
          usage: {
            input_tokens: 2300,
            output_tokens: 6,
            input_tokens_details: { cached_tokens: req.turn === 1 ? 0 : 2176 },
          },
        },
      }),
      sleep: async () => {},
    }
  );
  assert.equal(passCode, 0);
  assert.equal(passOut.toString().includes(secret), false);
  assert.equal(passErr.toString().includes(secret), false);
  const parsedPass = JSON.parse(passOut.toString());
  assert.equal(parsedPass.verdict, 'pass');

  // SKIMMING case with --strict -> exit 2
  const skimOut = makeBufferStream();
  const skimCode = await runCli(
    ['--probe', '--provider', 'anthropic', '--api-key', secret, '--no-stream', '--strict'],
    {
      stdout: skimOut,
      stderr: makeBufferStream(),
      color: false,
      env: {},
      transport: async (req) => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        ttftMs: req.turn === 1 ? 700 : 200,
        totalLatencyMs: 750,
        body: {
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 2200,
            cache_creation_input_tokens: req.turn === 1 ? 2200 : 0,
            cache_read_input_tokens: 0,
            output_tokens: 5,
          },
        },
      }),
      sleep: async () => {},
    }
  );
  assert.equal(skimCode, 2);
  assert.match(skimOut.toString(), /SKIMMING/);
  assert.equal(skimOut.toString().includes(secret), false);

  // Error path redacts --api-key from stderr
  const failErr = makeBufferStream();
  const failCode = await runCli(
    ['--probe', '--provider', 'anthropic', '--api-key', secret, '--no-stream'],
    {
      stdout: makeBufferStream(),
      stderr: failErr,
      env: {},
      transport: async () => ({
        status: 403,
        headers: { 'content-type': 'text/plain' },
        body: `Forbidden for key ${secret}`,
      }),
    }
  );
  assert.equal(failCode, 1);
  assert.equal(failErr.toString().includes(secret), false);
  assert.match(failErr.toString(), /\[REDACTED\]/);
});

test('cli: --analyze text & json output plus real bin/cacheaudit.mjs execution', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cacheaudit-cli-'));
  try {
    const claudeDir = join(root, 'claude');
    const codexDir = join(root, 'codex', 'sessions');
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(codexDir, { recursive: true });

    writeFileSync(
      join(claudeDir, 'session.jsonl'),
      [
        JSON.stringify({
          type: 'assistant',
          sessionId: 's1',
          timestamp: '2026-12-07T01:00:00.000Z',
          message: {
            id: 'c1',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 1000, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 0, output_tokens: 100 },
          },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 's1',
          timestamp: '2026-12-07T01:01:00.000Z',
          message: {
            id: 'c2',
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 21_000, output_tokens: 100 },
          },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const pricingFile = join(root, 'pricing.json');
    writeFileSync(
      pricingFile,
      JSON.stringify({
        'claude-sonnet-4-5': {
          provider: 'anthropic',
          inputPerMTok: 3.0,
          outputPerMTok: 15.0,
          cacheReadMultiplier: 0.1,
        },
      }),
      'utf8'
    );

    // Human-readable output
    const textOut = makeBufferStream();
    const code = await runCli(
      ['--analyze', '--claude-dir', claudeDir, '--codex-dir', codexDir, '--pricing', pricingFile],
      { stdout: textOut, stderr: makeBufferStream(), color: false }
    );
    assert.equal(code, 0);
    assert.match(textOut.toString(), /Real Cache Hit Rate/);
    assert.match(textOut.toString(), /Estimated Savings/);
    assert.match(textOut.toString(), /Cache-Miss Bleed/);

    // Real binary subprocess check
    const rawJson = execFileSync(
      process.execPath,
      [BIN_PATH, '--analyze', '--claude-dir', claudeDir, '--codex-dir', codexDir, '--json'],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(rawJson);
    assert.equal(parsed.mode, 'analyze');
    assert.equal(parsed.summary.turnsAnalyzed, 2);
    assert.equal(parsed.summary.tokens.cacheRead, 21_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
