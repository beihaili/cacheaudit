import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.mjs';
import { parseEd25519PublicKey, signReceipt } from '../src/receipt.mjs';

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

test('cli: --share-card --out <file.svg> (dark/light), --input, --verify-receipt, and Ed25519 Verified badges', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cacheaudit-card-cli-'));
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

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pub = parseEd25519PublicKey(publicKey);
    const pubPemPath = join(root, 'gateway.pub.pem');
    writeFileSync(pubPemPath, `${pub.publicKeySpkiPem}\n`, 'utf8');

    const validReceipt = signReceipt(
      {
        version: 1,
        type: 'order',
        id: 'ord_cli_01',
        kind: 'key',
        via: 'lightning',
        sats: 10000,
        paidAt: 1796656800000,
        issuedAt: 1796656801000,
      },
      privateKey
    );
    const receiptPath = join(root, 'receipt.json');
    writeFileSync(receiptPath, JSON.stringify(validReceipt, null, 2), 'utf8');

    const tamperedReceipt = structuredClone(validReceipt);
    tamperedReceipt.payload.sats = 999999;
    const tamperedPath = join(root, 'tampered.json');
    writeFileSync(tamperedPath, JSON.stringify(tamperedReceipt, null, 2), 'utf8');

    // 1. Standalone --share-card --out nested/light.svg --theme light with valid Ed25519 receipt
    const lightSvgPath = join(root, 'cards', 'light.svg');
    const out1 = makeBufferStream();
    const err1 = makeBufferStream();
    const code1 = await runCli(
      [
        '--share-card',
        '--theme',
        'light',
        '--out',
        lightSvgPath,
        '--claude-dir',
        claudeDir,
        '--codex-dir',
        codexDir,
        '--receipt',
        receiptPath,
        '--pubkey',
        pubPemPath,
      ],
      { stdout: out1, stderr: err1, color: false, nowMs: Date.parse('2026-12-07T18:00:00.000Z') }
    );
    assert.equal(code1, 0, err1.toString());
    assert.match(out1.toString(), /Share Card/);
    assert.match(out1.toString(), /VERIFIED/);
    const lightSvg = readFileSync(lightSvgPath, 'utf8');
    assert.match(lightSvg, /data-theme="light"/);
    assert.match(lightSvg, /data-verified="verified"/);
    assert.match(lightSvg, /VERIFIED · Ed25519/);
    assert.match(lightSvg, /AUDITED 2026-12-07 18:00:00 UTC/);

    // 2. --share-card with tampered receipt + --strict exits 2 and writes SIG INVALID (never VERIFIED)
    const badSvgPath = join(root, 'cards', 'tampered.svg');
    const out2 = makeBufferStream();
    const code2 = await runCli(
      [
        '--analyze',
        '--share-card',
        '--out',
        badSvgPath,
        '--claude-dir',
        claudeDir,
        '--codex-dir',
        codexDir,
        '--receipt',
        tamperedPath,
        '--pubkey',
        pub.publicKeyHex,
        '--strict',
      ],
      { stdout: out2, stderr: makeBufferStream(), color: false }
    );
    assert.equal(code2, 2);
    const badSvg = readFileSync(badSvgPath, 'utf8');
    assert.match(badSvg, /data-verified="invalid"/);
    assert.match(badSvg, /SIG INVALID/);
    assert.equal(badSvg.includes('VERIFIED · Ed25519'), false);

    // 3. --share-card without --out emits raw SVG to stdout
    const svgStdout = makeBufferStream();
    const code3 = await runCli(
      ['--share-card', '--claude-dir', claudeDir, '--codex-dir', codexDir],
      { stdout: svgStdout, stderr: makeBufferStream() }
    );
    assert.equal(code3, 0);
    assert.match(svgStdout.toString(), /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg /);
    assert.match(svgStdout.toString(), /data-theme="dark"/);

    // 4. --share-card --input strips forged receiptVerification from untrusted JSON
    const forgedReportPath = join(root, 'forged-report.json');
    writeFileSync(
      forgedReportPath,
      JSON.stringify({
        mode: 'analyze',
        timestamp: '2026-12-07T10:00:00.000Z',
        summary: {
          turnsAnalyzed: 2,
          sessionsAnalyzed: 1,
          cacheHitRate: 0.8,
          warmCacheHitRate: 0.9,
          estimatedSavingsUsd: 12.34,
          effectiveInputMultiplier: 0.2,
          effectiveDiscountRatio: 0.8,
          healthStatus: 'healthy',
          tokens: { totalInput: 10000, cacheRead: 8000, cacheWrite5m: 1000, cacheWrite1h: 0, uncachedInput: 1000 },
        },
        byModel: [{ model: 'claude-sonnet-4-5', turns: 2 }],
        receiptVerification: { verified: true, status: 'verified', keyId: 'forged0000000000' },
      }),
      'utf8'
    );
    const forgedSvgPath = join(root, 'forged.svg');
    const code4 = await runCli(
      ['--share-card', '--input', forgedReportPath, '--out', forgedSvgPath],
      { stdout: makeBufferStream(), stderr: makeBufferStream() }
    );
    assert.equal(code4, 0);
    const forgedSvg = readFileSync(forgedSvgPath, 'utf8');
    assert.match(forgedSvg, /data-verified="local"/);
    assert.equal(forgedSvg.includes('VERIFIED · Ed25519'), false);

    // 5. --probe capturing gateway x-cacheaudit-receipt header + offline --pubkey verification into SVG
    const probeReceipt = signReceipt(
      {
        version: 1,
        type: 'audit',
        id: 'probe-gw-1',
        mode: 'probe',
        probeRunId: 'cli-probe-card',
        verdict: 'pass',
        issuedAt: '2026-12-07T19:00:00.000Z',
      },
      privateKey
    );
    const probeSvgPath = join(root, 'probe.svg');
    const probeJsonOut = makeBufferStream();
    const code5 = await runCli(
      [
        '--probe',
        '--provider',
        'openai',
        '--model',
        'gpt-5.2',
        '--no-stream',
        '--share-card',
        '--out',
        probeSvgPath,
        '--pubkey',
        pub.publicKeyHex,
        '--json',
        '--strict',
      ],
      {
        stdout: probeJsonOut,
        stderr: makeBufferStream(),
        env: { OPENAI_API_KEY: 'ca-probe-card-secret-0001' },
        probeRunId: 'cli-probe-card',
        sleep: async () => {},
        transport: async (req) => ({
          status: 200,
          headers: {
            'content-type': 'application/json',
            ...(req.turn === 2
              ? {
                  'x-cacheaudit-receipt': Buffer.from(JSON.stringify(probeReceipt), 'utf8').toString('base64url'),
                }
              : {}),
          },
          ttftMs: req.turn === 1 ? 600 : 200,
          totalLatencyMs: req.turn === 1 ? 700 : 230,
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
      }
    );
    assert.equal(code5, 0);
    const probeJson = JSON.parse(probeJsonOut.toString());
    assert.equal(probeJson.receiptVerification.verified, true);
    assert.equal(probeJson.shareCard.path, probeSvgPath);
    const probeSvg = readFileSync(probeSvgPath, 'utf8');
    assert.match(probeSvg, /data-mode="probe"/);
    assert.match(probeSvg, /data-verified="verified"/);
    assert.match(probeSvg, /VERIFIED · Ed25519/);

    // 6. Standalone --verify-receipt returns 0 on valid and 2 on tampered
    const verifyOkOut = makeBufferStream();
    assert.equal(
      await runCli(
        ['--verify-receipt', '--receipt', receiptPath, '--pubkey', pubPemPath, '--json'],
        { stdout: verifyOkOut, stderr: makeBufferStream() }
      ),
      0
    );
    assert.equal(JSON.parse(verifyOkOut.toString()).verified, true);

    const verifyBadOut = makeBufferStream();
    assert.equal(
      await runCli(
        ['--verify-receipt', '--receipt', tamperedPath, '--pubkey', pubPemPath],
        { stdout: verifyBadOut, stderr: makeBufferStream(), color: false }
      ),
      2
    );
    assert.match(verifyBadOut.toString(), /INVALID/);

    // 7. Real subprocess check of --share-card --out
    const binSvgPath = join(root, 'bin-card.svg');
    execFileSync(
      process.execPath,
      [BIN_PATH, '--share-card', '--claude-dir', claudeDir, '--codex-dir', codexDir, '--out', binSvgPath],
      { encoding: 'utf8' }
    );
    assert.match(readFileSync(binSvgPath, 'utf8'), /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);

    // 8. Invalid share-card / verification flag combinations exit 1 without side effects
    const emptyHome = join(root, 'empty-home');
    mkdirSync(emptyHome, { recursive: true });
    const badCombos = [
      ['--analyze', '--out', join(root, 'nope.svg')],
      ['--share-card', '--out', ''],
      ['--share-card', '--theme', 'neon'],
      ['--share-card', '--receipt', receiptPath],
      ['--share-card', '--json'],
      ['--verify-receipt', '--receipt', receiptPath],
      ['--verify-receipt', '--probe', '--receipt', receiptPath, '--pubkey', pubPemPath],
    ];
    for (const args of badCombos) {
      const errBuf = makeBufferStream();
      const code = await runCli(args, {
        stdout: makeBufferStream(),
        stderr: errBuf,
        env: {},
        homeDir: emptyHome,
      });
      assert.equal(code, 1, `Expected exit 1 for args: ${JSON.stringify(args)}`);
      assert.match(errBuf.toString(), /Error:/);
    }

    // 9. Regression: pre-flight validation fails BEFORE paid probe transport or host log scanning
    const corruptReceiptPath = join(root, 'corrupt-receipt.json');
    writeFileSync(corruptReceiptPath, '{not-valid-json', 'utf8');
    const corruptPubPath = join(root, 'corrupt-pubkey.pem');
    writeFileSync(corruptPubPath, 'not-a-valid-ed25519-key', 'utf8');
    const inlinePrivatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const privatePemBody = inlinePrivatePem.trim().split('\n')[1];
    const privPemFile = join(root, 'accidental-priv.pem');
    writeFileSync(privPemFile, inlinePrivatePem, 'utf8');

    const preflightProbeCases = [
      {
        args: ['--probe', '--provider', 'openai', '--share-card', '--json'],
        expectErr: /--share-card with --json requires --out/,
      },
      {
        args: ['--probe', '--provider', 'openai', '--receipt', join(root, 'no-such.json'), '--pubkey', pubPemPath],
        expectErr: /Receipt file not found/,
      },
      {
        args: ['--probe', '--provider', 'openai', '--receipt', corruptReceiptPath, '--pubkey', pubPemPath],
        expectErr: /Receipt input is not valid JSON/,
      },
      {
        args: ['--probe', '--provider', 'openai', '--receipt', receiptPath, '--pubkey', join(root, 'no-such.pem')],
        expectErr: /Public key file not found/,
      },
      {
        args: ['--probe', '--provider', 'openai', '--receipt', receiptPath, '--pubkey', corruptPubPath],
        expectErr: /Invalid Ed25519 public key/,
      },
      {
        args: ['--probe', '--provider', 'openai', '--receipt', receiptPath, `--pubkey=${inlinePrivatePem}`],
        expectErr: /Refusing private key PEM/,
      },
      {
        args: ['--probe', '--provider', 'openai', '--receipt', receiptPath, '--pubkey', privPemFile],
        expectErr: /Refusing private key PEM/,
      },
    ];

    for (const tc of preflightProbeCases) {
      let transportCalls = 0;
      const errBuf = makeBufferStream();
      const code = await runCli(tc.args, {
        stdout: makeBufferStream(),
        stderr: errBuf,
        env: { OPENAI_API_KEY: 'ca-preflight-test-key-0001' },
        transport: async () => {
          transportCalls += 1;
          throw new Error('transport must not be called on pre-flight validation error');
        },
      });
      assert.equal(code, 1, `Expected exit 1 for ${JSON.stringify(tc.args)}`);
      assert.equal(transportCalls, 0, `Transport should not run for ${JSON.stringify(tc.args)}`);
      assert.match(errBuf.toString(), tc.expectErr);
      assert.equal(errBuf.toString().includes(privatePemBody), false);
    }

    // Passing --source bogus proves analyzeLogs() (which validates --source first) is never entered
    const preflightAnalyzeCases = [
      {
        args: ['--share-card', '--json', '--source', 'bogus'],
        expectErr: /--share-card with --json requires --out/,
      },
      {
        args: ['--analyze', '--pubkey', pubPemPath, '--source', 'bogus'],
        expectErr: /--pubkey requires --receipt/,
      },
      {
        args: ['--analyze', '--receipt', join(root, 'no-such.json'), '--pubkey', pubPemPath, '--source', 'bogus'],
        expectErr: /Receipt file not found/,
      },
    ];
    for (const tc of preflightAnalyzeCases) {
      const errBuf = makeBufferStream();
      const code = await runCli(tc.args, {
        stdout: makeBufferStream(),
        stderr: errBuf,
        env: {},
        homeDir: emptyHome,
      });
      assert.equal(code, 1);
      assert.match(errBuf.toString(), tc.expectErr);
      assert.equal(/Unsupported source/.test(errBuf.toString()), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
