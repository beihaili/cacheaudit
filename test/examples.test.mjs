import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function assertStandaloneSampleSvg(svg, expectedTheme) {
  assert.match(
    svg,
    /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/
  );
  assert.match(svg.trimEnd(), /<\/svg>$/);
  assert.match(svg, new RegExp(`data-theme="${expectedTheme}"`));
  assert.equal(/<script\b/i.test(svg), false);
  assert.equal(/<image\b/i.test(svg), false);
  assert.equal(/<foreignObject\b/i.test(svg), false);
  assert.equal(/@import\b/i.test(svg), false);
  assert.equal(/<[A-Za-z][^>]*\son[a-z]+\s*=/i.test(svg), false);
  assert.equal(/url\(\s*['"]?https?:/i.test(svg), false);
  assert.equal(/(?:xlink:)?href\s*=\s*['"]https?:/i.test(svg), false);
  const withoutXmlns = svg.replace('xmlns="http://www.w3.org/2000/svg"', '');
  assert.equal(/https?:\/\//i.test(withoutXmlns), false);
  assert.equal(/\b(?:NaN|Infinity|undefined)\b/.test(svg), false);

  const stripped = svg.replace(/<\?xml[^?]*\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const tagRegex = /<\/?([A-Za-z_][A-Za-z0-9:_-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let match;
  while ((match = tagRegex.exec(stripped)) !== null) {
    const [full, tagName, selfClosing] = match;
    if (full.startsWith('</')) {
      assert.equal(stack.pop(), tagName);
    } else if (selfClosing !== '/') {
      stack.push(tagName);
    }
  }
  assert.deepEqual(stack, []);
}

test('packaging: MIT LICENSE, README, sample dark/light SVG cards, and CI workflow exist and are valid', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(Object.keys(pkg.dependencies || {}), []);

  const licensePath = join(REPO_ROOT, 'LICENSE');
  assert.equal(existsSync(licensePath), true);
  const license = readFileSync(licensePath, 'utf8');
  assert.match(license, /^MIT License\b/);
  assert.match(license, /Permission is hereby granted, free of charge/);

  const darkSvgPath = join(REPO_ROOT, 'examples', 'sample-card-dark.svg');
  const lightSvgPath = join(REPO_ROOT, 'examples', 'sample-card-light.svg');
  assert.equal(existsSync(darkSvgPath), true);
  assert.equal(existsSync(lightSvgPath), true);
  assertStandaloneSampleSvg(readFileSync(darkSvgPath, 'utf8'), 'dark');
  assertStandaloneSampleSvg(readFileSync(lightSvgPath, 'utf8'), 'light');

  const readmePath = join(REPO_ROOT, 'README.md');
  assert.equal(existsSync(readmePath), true);
  const readme = readFileSync(readmePath, 'utf8');
  assert.match(readme, /examples\/sample-card-dark\.svg/);
  assert.match(readme, /examples\/sample-card-light\.svg/);
  assert.match(readme, /--probe/);
  assert.match(readme, /--analyze/);
  assert.match(readme, /--share-card/);
  assert.match(readme, /--verify-receipt/);

  const ciPath = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
  assert.equal(existsSync(ciPath), true);
  const ci = readFileSync(ciPath, 'utf8');
  assert.match(ci, /npm test/);
  assert.match(ci, /actions\/checkout@v4/);
  assert.match(ci, /actions\/setup-node@v4/);

  assert.equal(pkg.repository?.type, 'git');
  assert.match(String(pkg.repository?.url || ''), /^git\+https:\/\/github\.com\/[^/]+\/cacheaudit\.git$/);
  assert.match(String(pkg.homepage || ''), /^https:\/\/github\.com\/[^/]+\/cacheaudit#readme$/);
  assert.match(String(pkg.bugs?.url || ''), /^https:\/\/github\.com\/[^/]+\/cacheaudit\/issues$/);
  assert.equal(pkg.scripts?.preflight, 'node scripts/release-preflight.mjs');

  const preflightPath = join(REPO_ROOT, 'scripts', 'release-preflight.mjs');
  assert.equal(existsSync(preflightPath), true);
  execFileSync(process.execPath, ['--check', preflightPath]);
});
