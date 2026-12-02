import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('PALETTE, TYPOGRAPHY, and LAYOUT are frozen and match canonical tokens', () => {
  assert.ok(Object.isFrozen(PALETTE));
  assert.ok(Object.isFrozen(TYPOGRAPHY));
  assert.ok(Object.isFrozen(LAYOUT));

  assert.equal(PALETTE.bg, '#060608');
  assert.equal(PALETTE.accentAmber, '#EAB308');
  assert.equal(PALETTE.accentSlate, '#60A5FA');
  assert.equal(PALETTE.accentCoral, '#F87171');
  assert.equal(PALETTE.accentTeal, '#14B8A6');

  assert.equal(LAYOUT.width, 1920);
  assert.equal(LAYOUT.height, 1080);
  assert.equal(LAYOUT.fps, 60);
  assert.equal(LAYOUT.safeX, 120);
  assert.equal(LAYOUT.safeY, 80);
  assert.equal(LAYOUT.rulerHeight, 132);
});

test('TYPOGRAPHY excludes Georgia and prioritizes bundled Vietnamese/KaTeX fonts', () => {
  for (const stack of Object.values(TYPOGRAPHY)) {
    assert.ok(!/georgia/i.test(stack), `Georgia must not appear in font stack: ${stack}`);
  }
  assert.ok(TYPOGRAPHY.sans.startsWith('"Be Vietnam Pro", "Inter"'));
  assert.ok(TYPOGRAPHY.math.startsWith('"KaTeX_Main"'));
  assert.ok(TYPOGRAPHY.mono.startsWith('"JetBrains Mono"'));
});

test('Offline bundled fonts.css & WOFF2 files exist with valid magic bytes and zero CDN URLs', () => {
  const fontsDir = path.join(ROOT, 'assets', 'fonts');
  const cssPath = path.join(fontsDir, 'fonts.css');
  assert.ok(fs.existsSync(cssPath), 'assets/fonts/fonts.css must exist');

  const css = fs.readFileSync(cssPath, 'utf8');
  assert.ok(!/https?:\/\//i.test(css), 'fonts.css must not reference remote HTTP/HTTPS URLs');
  assert.ok(!/georgia/i.test(css), 'fonts.css must not reference Georgia');
  assert.ok(css.includes('font-display: block;'), 'fonts.css must use font-display: block');

  const urlMatches = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/['"]/g, '').trim());
  assert.ok(urlMatches.length >= 54, `Expected >= 54 font URLs (3 families x 6 styles x 3 subsets), got ${urlMatches.length}`);

  for (const relUrl of urlMatches) {
    assert.ok(relUrl.startsWith('./files/') && relUrl.endsWith('.woff2'), `Unexpected font URL: ${relUrl}`);
    const fullPath = path.join(fontsDir, relUrl);
    assert.ok(fs.existsSync(fullPath), `Missing WOFF2 asset: ${fullPath}`);
    const hdr = fs.readFileSync(fullPath).subarray(0, 4).toString('ascii');
    assert.equal(hdr, 'wOF2', `Invalid WOFF2 magic header in ${relUrl}`);
  }
});

test('Offline bundled KaTeX assets exist with valid WOFF2 fonts and zero CDN URLs', () => {
  const katexDir = path.join(ROOT, 'assets', 'katex');
  const minCssPath = path.join(katexDir, 'katex.min.css');
  const minJsPath = path.join(katexDir, 'katex.min.js');
  const mjsPath = path.join(katexDir, 'katex.mjs');

  assert.ok(fs.existsSync(minCssPath), 'katex.min.css missing');
  assert.ok(fs.existsSync(minJsPath), 'katex.min.js missing');
  assert.ok(fs.existsSync(mjsPath), 'katex.mjs missing');

  const css = fs.readFileSync(minCssPath, 'utf8');
  assert.ok(!/https?:\/\//i.test(css), 'katex.min.css must not reference remote URLs');

  const woff2Urls = [...css.matchAll(/url\((fonts\/[^)]+\.woff2)\)/g)].map((m) => m[1]);
  assert.equal(woff2Urls.length, 20, 'Expected 20 KaTeX WOFF2 fonts referenced in katex.min.css');

  for (const rel of woff2Urls) {
    const full = path.join(katexDir, rel);
    assert.ok(fs.existsSync(full), `Missing KaTeX font: ${full}`);
    const hdr = fs.readFileSync(full).subarray(0, 4).toString('ascii');
    assert.equal(hdr, 'wOF2', `Invalid WOFF2 header in ${rel}`);
  }
});
