import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { analyzeLogs } from './analyze.mjs';
import {
  formatAnalyzeReport,
  formatHelpText,
  formatProbeReport,
  formatReceiptVerificationReport,
} from './format.mjs';
import { resolveProvider, runProbe } from './probe.mjs';
import {
  loadPublicKeyFromFileOrString,
  loadReceiptFromFileOrJson,
  parseEd25519PublicKey,
  verifyReceipt,
} from './receipt.mjs';
import { sanitizeText } from './redact.mjs';
import { normalizeCardTheme, renderShareCard } from './share-card.mjs';

const PKG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const PKG_VERSION = JSON.parse(readFileSync(PKG_PATH, 'utf8')).version;

function loadCustomPricing(filePath) {
  if (!filePath) return undefined;
  const raw = readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Custom pricing file must contain a JSON object keyed by model name');
  }
  return parsed;
}

function loadSavedReport(filePath) {
  const trimmed = String(filePath ?? '').trim();
  if (!trimmed) {
    throw new Error('Invalid value for --input: expected a JSON report file path');
  }
  const raw = readFileSync(trimmed, 'utf8');
  const parsed = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    (parsed.mode !== 'analyze' && parsed.mode !== 'probe')
  ) {
    throw new Error(
      'Input report file must contain a valid cacheaudit --json report (mode "analyze" or "probe")'
    );
  }
  // Strip any self-asserted verification status from untrusted JSON report files.
  const { receiptVerification: _ignored, ...sanitized } = parsed;
  return sanitized;
}

function parseOptionalNumber(raw, flagName, { positive = false } = {}) {
  if (raw === undefined) return undefined;
  if (typeof raw === 'string' && raw.trim() === '') {
    throw new Error(
      `Invalid value for --${flagName}: expected a ${positive ? 'positive' : 'non-negative'} number`
    );
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || (positive ? num <= 0 : num < 0)) {
    throw new Error(
      `Invalid value for --${flagName}: expected a ${positive ? 'positive' : 'non-negative'} number`
    );
  }
  return num;
}

function formatReceiptInlineNote(verification) {
  if (!verification) return '';
  if (verification.verified) {
    return `Receipt Verify   : VERIFIED (Ed25519, kid=${verification.keyId})\n`;
  }
  return `Receipt Verify   : INVALID (${verification.reason || 'signature_mismatch'})\n`;
}

/**
 * Execute the cacheaudit CLI.
 * Supports dependency injection (stdout, stderr, env, transport, now, sleep)
 * for 100% deterministic offline testing.
 */
export async function runCli(argv = [], deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const secrets = [];
  if (env.ANTHROPIC_API_KEY) secrets.push(env.ANTHROPIC_API_KEY);
  if (env.OPENAI_API_KEY) secrets.push(env.OPENAI_API_KEY);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--api-key' && argv[i + 1]) {
      secrets.push(argv[i + 1]);
    } else if (argv[i].startsWith('--api-key=')) {
      secrets.push(argv[i].slice('--api-key='.length));
    }
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        probe: { type: 'boolean', default: false },
        analyze: { type: 'boolean', default: false },
        provider: { type: 'string' },
        'base-url': { type: 'string' },
        'api-key': { type: 'string' },
        model: { type: 'string' },
        'prefix-tokens': { type: 'string' },
        timeout: { type: 'string' },
        'settle-ms': { type: 'string' },
        'no-stream': { type: 'boolean', default: false },
        stream: { type: 'boolean', default: false },
        strict: { type: 'boolean', default: false },
        source: { type: 'string' },
        'claude-dir': { type: 'string' },
        'codex-dir': { type: 'string' },
        days: { type: 'string' },
        since: { type: 'string' },
        until: { type: 'string' },
        pricing: { type: 'string' },
        'share-card': { type: 'boolean', default: false },
        out: { type: 'string', short: 'o' },
        theme: { type: 'string' },
        title: { type: 'string' },
        label: { type: 'string' },
        input: { type: 'string' },
        receipt: { type: 'string' },
        pubkey: { type: 'string' },
        'public-key': { type: 'string' },
        'verify-receipt': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    stderr.write(`Error: ${sanitizeText(err.message, secrets)}\nRun "cacheaudit --help" for usage.\n`);
    return 1;
  }

  const { values, positionals } = parsed;
  if (values['api-key']) secrets.push(values['api-key']);
  if (env.ANTHROPIC_API_KEY) secrets.push(env.ANTHROPIC_API_KEY);
  if (env.OPENAI_API_KEY) secrets.push(env.OPENAI_API_KEY);

  if (values.version) {
    stdout.write(`cacheaudit ${PKG_VERSION}\n`);
    return 0;
  }

  const subcommand = positionals[0]?.toLowerCase();
  const knownSubcommands = new Set(['probe', 'analyze', 'share-card', 'verify-receipt']);
  const wantProbe = values.probe || subcommand === 'probe';
  const wantAnalyze = values.analyze || subcommand === 'analyze';
  const wantShareCard = values['share-card'] || subcommand === 'share-card';
  const wantVerifyReceipt = values['verify-receipt'] || subcommand === 'verify-receipt';

  if (
    values.help ||
    (!wantProbe && !wantAnalyze && !wantShareCard && !wantVerifyReceipt && positionals.length === 0)
  ) {
    stdout.write(formatHelpText(PKG_VERSION));
    return 0;
  }

  if (positionals.length > 0 && !knownSubcommands.has(subcommand)) {
    stderr.write(
      `Error: Unknown command "${sanitizeText(positionals[0], secrets)}". Use --probe, --analyze, --share-card, or --verify-receipt.\n`
    );
    return 1;
  }

  if (wantProbe && wantAnalyze) {
    stderr.write('Error: Cannot combine --probe and --analyze in the same invocation.\n');
    return 1;
  }

  if (wantVerifyReceipt && (wantProbe || wantAnalyze || wantShareCard)) {
    stderr.write(
      'Error: Cannot combine --verify-receipt with --probe, --analyze, or --share-card.\n'
    );
    return 1;
  }

  if (values.pubkey !== undefined && values['public-key'] !== undefined) {
    stderr.write('Error: Use either --pubkey or --public-key, not both.\n');
    return 1;
  }

  const rawPubkey = values.pubkey ?? values['public-key'];

  if (values.out !== undefined && !wantShareCard) {
    stderr.write('Error: --out requires --share-card.\n');
    return 1;
  }

  if (values.input !== undefined && !wantShareCard) {
    stderr.write('Error: --input requires --share-card.\n');
    return 1;
  }

  if (values.input !== undefined && (wantProbe || wantAnalyze)) {
    stderr.write('Error: Cannot combine --input with --probe or --analyze.\n');
    return 1;
  }

  try {
    const theme = values.theme !== undefined ? normalizeCardTheme(values.theme) : 'dark';
    const outPath =
      values.out !== undefined
        ? (() => {
            const trimmed = values.out.trim();
            if (!trimmed) {
              throw new Error('Invalid value for --out: expected a non-empty SVG file path');
            }
            return trimmed;
          })()
        : null;

    if (values.receipt !== undefined && values.receipt.trim() === '') {
      throw new Error('Invalid value for --receipt: expected a non-empty receipt JSON file path');
    }
    if (rawPubkey !== undefined && rawPubkey.trim() === '') {
      throw new Error('Invalid value for --pubkey: expected an Ed25519 public key or file path');
    }

    if (wantVerifyReceipt) {
      if (!values.receipt || !rawPubkey) {
        throw new Error('--verify-receipt requires both --receipt <file.json> and --pubkey <hex|pem|file>');
      }
      const receiptObj = loadReceiptFromFileOrJson(values.receipt);
      const pubKey = loadPublicKeyFromFileOrString(rawPubkey);
      const result = verifyReceipt(receiptObj, pubKey, { secrets });

      if (values.json) {
        stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        stdout.write(formatReceiptVerificationReport(result, { color: deps.color }));
      }
      return result.verified ? 0 : 2;
    }

    if (wantShareCard && values.json && !outPath) {
      throw new Error('--share-card with --json requires --out <file.svg>');
    }

    if (values.receipt && !rawPubkey) {
      throw new Error('--receipt requires --pubkey <hex|pem|file> for offline Ed25519 verification');
    }

    if (!wantProbe && values.input === undefined && rawPubkey && !values.receipt) {
      throw new Error('--pubkey requires --receipt <file.json>');
    }

    // Pre-load & validate receipt and public key BEFORE any network probe or local log scan.
    const preloadedReceipt = values.receipt ? loadReceiptFromFileOrJson(values.receipt) : null;
    const preloadedPubKey = rawPubkey ? loadPublicKeyFromFileOrString(rawPubkey) : null;
    if (preloadedPubKey !== null) {
      try {
        parseEd25519PublicKey(preloadedPubKey);
      } catch (err) {
        if (!String(err?.message || '').includes('Multiple Ed25519 public keys in key set')) {
          throw err;
        }
      }
    }

    const customPricing = loadCustomPricing(values.pricing);
    let report;

    if (values.input !== undefined) {
      report = loadSavedReport(values.input);
    } else if (wantProbe) {
      let inferredProvider = values.provider;
      if (!inferredProvider && !values.model && !values['base-url']) {
        if (!env.ANTHROPIC_API_KEY && env.OPENAI_API_KEY) {
          inferredProvider = 'openai';
        }
      }
      const provider = resolveProvider({
        provider: inferredProvider,
        model: values.model,
        baseUrl: values['base-url'],
      });
      const baseUrl =
        values['base-url'] ||
        (provider === 'anthropic' ? env.ANTHROPIC_BASE_URL : env.OPENAI_BASE_URL);
      const apiKey =
        values['api-key'] ||
        (provider === 'anthropic' ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY) ||
        '';
      if (apiKey) secrets.push(apiKey);

      report = await runProbe({
        provider,
        baseUrl,
        apiKey,
        model: values.model,
        prefixTokens: parseOptionalNumber(values['prefix-tokens'], 'prefix-tokens', {
          positive: true,
        }),
        timeoutMs: parseOptionalNumber(values.timeout, 'timeout', { positive: true }),
        settleDelayMs: parseOptionalNumber(values['settle-ms'], 'settle-ms'),
        stream: values['no-stream'] ? false : true,
        customPricing,
        transport: deps.transport,
        now: deps.now,
        sleep: deps.sleep,
        probeRunId: deps.probeRunId,
      });
    } else {
      report = await analyzeLogs({
        source: values.source || 'all',
        claudeDir: values['claude-dir'],
        codexDir: values['codex-dir'],
        days: parseOptionalNumber(values.days, 'days', { positive: true }),
        since: values.since,
        until: values.until,
        customPricing,
        homeDir: deps.homeDir,
        nowMs: deps.nowMs,
      });
    }

    let receiptVerification = null;
    if (preloadedReceipt) {
      receiptVerification = verifyReceipt(preloadedReceipt, preloadedPubKey, { report, secrets });
    } else if (preloadedPubKey !== null) {
      if (report.receipt) {
        receiptVerification = verifyReceipt(report.receipt, preloadedPubKey, { report, secrets });
      } else if (wantProbe) {
        receiptVerification = {
          verified: false,
          status: 'invalid',
          alg: 'Ed25519',
          keyId: null,
          publicKeyFingerprint: null,
          receiptId: null,
          receiptType: null,
          issuedAt: null,
          issuer: null,
          reason: 'no_receipt_in_response',
          summary: 'Endpoint response did not include a signed receipt for offline verification.',
        };
      } else {
        throw new Error('--pubkey requires --receipt <file.json>');
      }
    }

    const enrichedReport = receiptVerification ? { ...report, receiptVerification } : report;

    if (wantShareCard) {
      const svg = renderShareCard(enrichedReport, {
        theme,
        title: values.title,
        label: values.label,
        receiptVerification,
        secrets,
      });

      if (outPath) {
        const parentDir = dirname(outPath);
        if (parentDir && parentDir !== '.') {
          mkdirSync(parentDir, { recursive: true });
        }
        writeFileSync(outPath, svg, 'utf8');

        if (values.json) {
          stdout.write(
            `${JSON.stringify({ ...enrichedReport, shareCard: { path: outPath, theme } }, null, 2)}\n`
          );
        } else if (values.input !== undefined) {
          stdout.write(`Share Card       : ${outPath} (${theme} theme)\n`);
          if (receiptVerification) {
            stdout.write(formatReceiptInlineNote(receiptVerification));
          }
        } else if (wantProbe) {
          stdout.write(formatProbeReport(enrichedReport, { color: deps.color }));
          stdout.write(`Share Card       : ${outPath} (${theme} theme)\n`);
          if (receiptVerification) {
            stdout.write(formatReceiptInlineNote(receiptVerification));
          }
        } else {
          stdout.write(formatAnalyzeReport(enrichedReport, { color: deps.color }));
          stdout.write(`Share Card       : ${outPath} (${theme} theme)\n`);
          if (receiptVerification) {
            stdout.write(formatReceiptInlineNote(receiptVerification));
          }
        }
      } else {
        if (values.json) {
          throw new Error('--share-card with --json requires --out <file.svg>');
        }
        stdout.write(svg);
      }
    } else if (values.json) {
      stdout.write(`${JSON.stringify(enrichedReport, null, 2)}\n`);
    } else if (wantProbe) {
      stdout.write(formatProbeReport(enrichedReport, { color: deps.color }));
      if (receiptVerification) {
        stdout.write(formatReceiptInlineNote(receiptVerification));
      }
    } else {
      stdout.write(formatAnalyzeReport(enrichedReport, { color: deps.color }));
      if (receiptVerification) {
        stdout.write(formatReceiptInlineNote(receiptVerification));
      }
    }

    if (values.strict) {
      if (receiptVerification && !receiptVerification.verified) return 2;
      if (wantProbe && report.verdict === 'skimming') return 2;
      if (wantProbe && report.verdict === 'warn') return 1;
    }
    return 0;
  } catch (err) {
    stderr.write(`Error: ${sanitizeText(err?.message || String(err), secrets)}\n`);
    return 1;
  }
}
