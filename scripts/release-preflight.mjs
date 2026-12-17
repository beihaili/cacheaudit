#!/usr/bin/env node
/**
 * Zero-dependency release preflight gate for cacheaudit.
 * Verifies:
 *   1. package.json release metadata & zero runtime dependencies
 *   2. Publishable files brand-firewall & secret isolation scan
 *   3. Full unit test suite (unless --skip-tests is passed)
 *   4. Real npm tarball build, file whitelist, size budget & isolated CLI smoke test
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_TARBALL_BYTES = 100 * 1024;
const MAX_UNPACKED_BYTES = 300 * 1024;
const ALLOWED_TARBALL_EXACT = new Set(['package.json', 'README.md', 'LICENSE']);
const ALLOWED_TARBALL_PREFIXES = ['bin/', 'src/'];

const FORBIDDEN_PATTERNS = [
  { name: 'openai_sk_key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'anthropic_sk_key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: 'github_pat', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private_key_block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'jwt_token', re: /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/ },
  { name: 'rfc1918_10_ip', re: /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/ },
  { name: 'rfc1918_192_ip', re: /\b192\.168\.\d{1,3}\.\d{1,3}\b/ },
];

function fail(message) {
  console.error(`[preflight] FAIL: ${message}`);
  process.exit(1);
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function checkPackageMetadata() {
  const pkgPath = join(REPO_ROOT, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

  if (pkg.name !== 'cacheaudit') fail(`Unexpected package name: ${pkg.name}`);
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(pkg.version || ''))) {
    fail(`Invalid semver version: ${pkg.version}`);
  }
  if (pkg.license !== 'MIT') fail(`Expected MIT license, got: ${pkg.license}`);
  if (Object.keys(pkg.dependencies || {}).length !== 0) {
    fail(`Expected zero runtime dependencies, got: ${Object.keys(pkg.dependencies).join(', ')}`);
  }
  if (!pkg.bin?.cacheaudit) fail('Missing bin.cacheaudit entry');
  if (pkg.repository?.type !== 'git' || !/^git\+https:\/\/github\.com\/[^/]+\/cacheaudit\.git$/.test(String(pkg.repository?.url || ''))) {
    fail(`Invalid or missing repository metadata: ${JSON.stringify(pkg.repository)}`);
  }
  if (!/^https:\/\/github\.com\/[^/]+\/cacheaudit#readme$/.test(String(pkg.homepage || ''))) {
    fail(`Invalid or missing homepage: ${pkg.homepage}`);
  }
  if (!/^https:\/\/github\.com\/[^/]+\/cacheaudit\/issues$/.test(String(pkg.bugs?.url || ''))) {
    fail(`Invalid or missing bugs.url: ${JSON.stringify(pkg.bugs)}`);
  }
  return pkg;
}

function checkBrandFirewallAndSecrets() {
  const targets = [
    join(REPO_ROOT, 'package.json'),
    join(REPO_ROOT, 'README.md'),
    join(REPO_ROOT, 'LICENSE'),
    ...walkFiles(join(REPO_ROOT, 'bin')),
    ...walkFiles(join(REPO_ROOT, 'src')),
    ...walkFiles(join(REPO_ROOT, 'examples')),
  ];

  const extraRaw = (process.env.CACHEAUDIT_EXTRA_FORBIDDEN || '').trim();
  const patterns = [...FORBIDDEN_PATTERNS];
  if (extraRaw) {
    for (const token of extraRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      patterns.push({ name: 'extra_env_pattern', re: new RegExp(escaped, 'i') });
    }
  }

  const hits = [];
  for (const file of targets) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const rel = relative(REPO_ROOT, file);
    for (const { name, re } of patterns) {
      if (re.test(text)) {
        hits.push(`${rel} matched ${name}`);
      }
    }
  }
  if (hits.length > 0) {
    fail(`Brand-firewall / secret isolation failed:\n  - ${hits.join('\n  - ')}`);
  }
  return targets.length;
}

function runUnitTests() {
  execFileSync('npm', ['test'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
}

function checkTarballAndIsolatedCli(pkg) {
  const workDir = mkdtempSync(join(tmpdir(), 'cacheaudit-preflight-'));
  try {
    const packStdout = execFileSync(
      'npm',
      ['pack', '--json', '--pack-destination', workDir],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    const packList = JSON.parse(packStdout);
    if (!Array.isArray(packList) || packList.length !== 1) {
      fail('npm pack --json did not return exactly 1 tarball record');
    }
    const info = packList[0];
    const tgzPath = join(workDir, info.filename);
    if (!existsSync(tgzPath)) fail(`Expected tarball missing at ${tgzPath}`);

    const tarballBytes = statSync(tgzPath).size;
    if (tarballBytes > MAX_TARBALL_BYTES) {
      fail(`Tarball size ${tarballBytes}B exceeds budget ${MAX_TARBALL_BYTES}B`);
    }
    if (info.unpackedSize > MAX_UNPACKED_BYTES) {
      fail(`Unpacked size ${info.unpackedSize}B exceeds budget ${MAX_UNPACKED_BYTES}B`);
    }

    const packedFiles = (info.files || []).map((f) => f.path);
    const disallowed = packedFiles.filter(
      (p) =>
        !ALLOWED_TARBALL_EXACT.has(p) &&
        !ALLOWED_TARBALL_PREFIXES.some((prefix) => p.startsWith(prefix))
    );
    if (disallowed.length > 0) {
      fail(`Disallowed files in npm tarball: ${disallowed.join(', ')}`);
    }

    const extractDir = join(workDir, 'extracted');
    const emptyClaudeDir = join(workDir, 'empty-claude');
    const emptyCodexDir = join(workDir, 'empty-codex');
    mkdirSync(extractDir, { recursive: true });
    mkdirSync(emptyClaudeDir, { recursive: true });
    mkdirSync(emptyCodexDir, { recursive: true });

    execFileSync('tar', ['-xzf', tgzPath, '-C', extractDir]);
    const unpackedPkgDir = join(extractDir, 'package');
    const unpackedBin = join(unpackedPkgDir, 'bin', 'cacheaudit.mjs');
    if (!existsSync(unpackedBin)) fail('Unpacked tarball missing bin/cacheaudit.mjs');

    const versionOut = execFileSync(process.execPath, [unpackedBin, '--version'], {
      cwd: workDir,
      encoding: 'utf8',
    }).trim();
    if (versionOut !== `cacheaudit ${pkg.version}`) {
      fail(`Unexpected --version output: "${versionOut}" (expected "cacheaudit ${pkg.version}")`);
    }

    const helpOut = execFileSync(process.execPath, [unpackedBin, '--help'], {
      cwd: workDir,
      encoding: 'utf8',
    });
    for (const flag of ['--probe', '--analyze', '--share-card', '--verify-receipt']) {
      if (!helpOut.includes(flag)) fail(`--help output missing ${flag}`);
    }

    const analyzeOut = execFileSync(
      process.execPath,
      [
        unpackedBin,
        '--analyze',
        '--claude-dir',
        emptyClaudeDir,
        '--codex-dir',
        emptyCodexDir,
        '--json',
      ],
      { cwd: workDir, encoding: 'utf8' }
    );
    const analyzeReport = JSON.parse(analyzeOut);
    if (analyzeReport.mode !== 'analyze') {
      fail(`Unexpected --analyze --json mode: ${analyzeReport.mode}`);
    }

    return {
      filename: info.filename,
      fileCount: packedFiles.length,
      tarballBytes,
      unpackedBytes: info.unpackedSize,
      versionOut,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const skipTests = process.argv.includes('--skip-tests');
const pkg = checkPackageMetadata();
const scannedCount = checkBrandFirewallAndSecrets();
if (!skipTests) {
  runUnitTests();
}
const tarballSummary = checkTarballAndIsolatedCli(pkg);

console.log(
  JSON.stringify(
    {
      status: 'PREFLIGHT_PASS',
      package: `${pkg.name}@${pkg.version}`,
      zeroDependencies: true,
      scannedFiles: scannedCount,
      testsExecuted: !skipTests,
      tarball: tarballSummary,
    },
    null,
    2
  )
);
