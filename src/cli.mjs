import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { analyzeLogs } from './analyze.mjs';
import { formatAnalyzeReport, formatHelpText, formatProbeReport } from './format.mjs';
import { resolveProvider, runProbe } from './probe.mjs';
import { sanitizeText } from './redact.mjs';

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
  const wantProbe = values.probe || subcommand === 'probe';
  const wantAnalyze = values.analyze || subcommand === 'analyze';

  if (values.help || (!wantProbe && !wantAnalyze && positionals.length === 0)) {
    stdout.write(formatHelpText(PKG_VERSION));
    return 0;
  }

  if (positionals.length > 0 && subcommand !== 'probe' && subcommand !== 'analyze') {
    stderr.write(`Error: Unknown command "${sanitizeText(positionals[0], secrets)}". Use --probe or --analyze.\n`);
    return 1;
  }

  if (wantProbe && wantAnalyze) {
    stderr.write('Error: Cannot combine --probe and --analyze in the same invocation.\n');
    return 1;
  }

  try {
    const customPricing = loadCustomPricing(values.pricing);

    if (wantProbe) {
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

      const report = await runProbe({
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

      if (values.json) {
        stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        stdout.write(formatProbeReport(report, { color: deps.color }));
      }

      if (values.strict) {
        if (report.verdict === 'skimming') return 2;
        if (report.verdict === 'warn') return 1;
      }
      return 0;
    }

    const report = await analyzeLogs({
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

    if (values.json) {
      stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      stdout.write(formatAnalyzeReport(report, { color: deps.color }));
    }
    return 0;
  } catch (err) {
    stderr.write(`Error: ${sanitizeText(err?.message || String(err), secrets)}\n`);
    return 1;
  }
}
