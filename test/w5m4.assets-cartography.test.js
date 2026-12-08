import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  ASSET_CATEGORIES,
  AssetRegistry,
  validateAssetManifest,
  loadAssetManifest,
  createDefaultAssetRegistry,
} from '../src/core/asset-registry.js';
import {
  generateAssetManifest,
  verifyAssetManifestDisk,
  verifyFontVietnameseNfcCoverage,
  parseWoff2CmapCodepoints,
  VIETNAMESE_NFC_CHARS,
} from '../src/assets/manifest-verifier.js';
import { Composition, RenderGate } from '../src/core/composition.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { TextNode, resolveFontFamily } from '../src/primitives/text-node.js';
import { Axes } from '../src/primitives/axes.js';
import { DecimalNumber, Variable, Odometer } from '../src/primitives/numeric-readout.js';
import { ArchivalMedia } from '../src/primitives/archival-media.js';
import { GeoMap2D, DEFAULT_GEO_BOUNDS } from '../src/primitives/geo-map-2d.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { withPage } from './e2e/lib/cdp-browser.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    globalAlpha: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    fill(rule) { ops.push(['fill', this.fillStyle, this.globalAlpha, rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

test('Track 4A browser-safe modules pass R5 static purity, zero-Georgia, and unified resolveFontFamily checks', async () => {
  const browserSafeFiles = [
    'src/core/asset-registry.js',
    'src/core/composition.js',
    'src/core/palette.js',
    'src/primitives/text-node.js',
    'src/primitives/axes.js',
    'src/primitives/numeric-readout.js',
    'src/primitives/geo-map-2d.js',
  ];

  for (const rel of browserSafeFiles) {
    const code = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${rel} must not use Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(code), false, `${rel} must not use Date.now()`);
    assert.equal(/\b_nextId\b/.test(code), false, `${rel} must not use module-global _nextId`);
    assert.equal(/\bGeorgia\b/i.test(code), false, `${rel} must never reference Georgia`);
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(code), false, `${rel} must have zero static node:* imports`);
    assert.equal(/src\/(?:render|studio)\//.test(code), false, `${rel} must not import node-only render/studio`);
  }

  // axes.js and numeric-readout.js must import unified resolveFontFamily from ./text-node.js
  const axesCode = await fs.readFile(path.join(REPO_ROOT, 'src/primitives/axes.js'), 'utf8');
  const numCode = await fs.readFile(path.join(REPO_ROOT, 'src/primitives/numeric-readout.js'), 'utf8');
  assert.match(axesCode, /import\s*\{[^}]*\bresolveFontFamily\b[^}]*\}\s*from\s*'\.\/text-node\.js'/);
  assert.match(numCode, /import\s*\{[^}]*\bresolveFontFamily\b[^}]*\}\s*from\s*'\.\/text-node\.js'/);
  assert.equal(/function\s+resolveFontFamily\s*\(/.test(axesCode), false, 'axes.js must not duplicate resolveFontFamily');
  assert.equal(/function\s+resolveFontFamily\s*\(/.test(numCode), false, 'numeric-readout.js must not duplicate resolveFontFamily');
});

test('assets/manifest.json passes 100% SHA-256 disk verification and Vietnamese NFC font coverage check', async () => {
  const diskRes = await verifyAssetManifestDisk(REPO_ROOT);
  assert.equal(diskRes.valid, true, `Manifest disk mismatch: ${JSON.stringify(diskRes)}`);
  assert.ok(diskRes.checked >= 190, `Expected >= 190 tracked assets, got ${diskRes.checked}`);
  assert.deepEqual(diskRes.missing, []);
  assert.deepEqual(diskRes.mismatched, []);
  assert.deepEqual(diskRes.extra, []);

  // Deterministic regeneration matches on-disk assets/manifest.json
  const regen = await generateAssetManifest(REPO_ROOT);
  const diskManifest = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'assets', 'manifest.json'), 'utf8'));
  assert.deepEqual(regen, diskManifest);

  // Vietnamese NFC coverage across all 5 bundled editorial families (134 NFC chars + ASCII vowels + ₫)
  assert.ok(VIETNAMESE_NFC_CHARS.length >= 147);
  const fontCov = await verifyFontVietnameseNfcCoverage();
  assert.equal(fontCov.valid, true, `Font coverage errors: ${fontCov.errors.join('; ')}`);
  assert.equal(fontCov.hasGeorgia, false);
  assert.equal(fontCov.hasRemoteUrl, false);
  assert.deepEqual(fontCov.invalidFiles, []);
  assert.deepEqual(fontCov.missingByFamily, {});
  assert.deepEqual(fontCov.missingCmapByFamily, {});
  assert.ok(fontCov.woff2Count >= 87, `Expected >= 87 valid WOFF2 files, got ${fontCov.woff2Count}`);

  // Verify real WOFF2 cmap rejects subset missing Vietnamese glyphs even when CSS unicode-range lies
  const spoofDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-font-cmap-'));
  try {
    const latinOnlySrc = path.join(REPO_ROOT, 'assets', 'fonts', 'files', 'newsreader-latin-400-normal.woff2');
    const latinBuf = await fs.readFile(latinOnlySrc);
    assert.ok(parseWoff2CmapCodepoints(latinBuf).size > 50);
    await fs.copyFile(latinOnlySrc, path.join(spoofDir, 'latin-only.woff2'));
    await fs.writeFile(
      path.join(spoofDir, 'spoof.css'),
      `@font-face { font-family: 'SpoofFont'; src: url(./latin-only.woff2) format('woff2'); unicode-range: U+0000-20AB; }\n`,
      'utf8',
    );
    const spoofCov = await verifyFontVietnameseNfcCoverage(path.join(spoofDir, 'spoof.css'), spoofDir, {
      families: ['SpoofFont'],
    });
    assert.equal(spoofCov.valid, false);
    assert.ok(Array.isArray(spoofCov.missingCmapByFamily.SpoofFont) && spoofCov.missingCmapByFamily.SpoofFont.length > 0);
  } finally {
    await fs.rm(spoofDir, { recursive: true, force: true });
  }

  // Verify >= 72 clean MIT 1.5px stroke SVG icons
  const iconsDir = path.join(REPO_ROOT, 'assets', 'icons');
  const iconFiles = (await fs.readdir(iconsDir)).filter((f) => f.endsWith('.svg'));
  assert.ok(iconFiles.length >= 72, `Expected >= 72 SVG icons, got ${iconFiles.length}`);
  for (const file of iconFiles) {
    const svg = await fs.readFile(path.join(iconsDir, file), 'utf8');
    assert.match(svg, /viewBox="0 0 24 24"/, `${file} missing 24x24 viewBox`);
    assert.match(svg, /stroke="currentColor"/, `${file} missing stroke="currentColor"`);
    assert.match(svg, /stroke-width="1\.5"/, `${file} missing stroke-width="1.5"`);
    assert.equal(/<(?:script|foreignObject|image)\b/i.test(svg), false, `${file} contains forbidden SVG element`);
    const svgWithoutXmlns = svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/gi, '');
    assert.equal(/(?:https?|wss?|ftp):\/\//i.test(svgWithoutXmlns), false, `${file} must not reference remote URLs`);
  }

  // Verify 3 upgraded hi-res deterministic archival PNG plates (>= 1280x960)
  for (const [rel, minW, minH] of [
    ['assets/archival/engraved-parchment-obsidian-hd.png', 1600, 1200],
    ['assets/archival/scholar-silhouette-plate-hd.png', 1280, 1600],
    ['assets/archival/manuscript-diagram-plate-hd.png', 1600, 1000],
  ]) {
    const gate = new RenderGate();
    const media = new ArchivalMedia({
      src: rel,
      strictOffline: true,
      strictAsset: true,
      renderGate: gate,
    });
    await gate.waitForReady({ checkFonts: false, checkMedia: false });
    assert.equal(media.naturalWidth, minW);
    assert.equal(media.naturalHeight, minH);
  }
});

test('AssetRegistry validates manifests, resolves IDs/paths, rejects network/traversal, and cancels RenderGate on corruption', async () => {
  assert.deepEqual(ASSET_CATEGORIES, ['font', 'icon', 'archival', 'map', 'sfx', 'katex', 'pose', 'action']);

  const registry = await loadAssetManifest({ verifySha256: true });
  assert.equal(registry.has('icon/compass'), true);
  assert.equal(registry.has('map/vietnam-regions-provinces'), true);
  assert.equal(registry.has('archival/engraved-parchment-obsidian-hd'), true);
  assert.equal(registry.resolve('icon/compass'), 'assets/icons/compass.svg');
  assert.equal(registry.resolve('/assets/icons/atom.svg'), 'assets/icons/atom.svg');
  assert.ok(registry.list({ category: 'icon' }).length >= 72);
  assert.ok(registry.list({ category: 'icon', tag: 'cartography' }).some((a) => a.id === 'icon/compass'));
  assert.equal(registry.findByPath('/assets/maps/world-countries-tier1.geojson')?.id, 'map/world-countries-tier1');

  // Verify real SHA-256 on disk via RenderGate
  const okGate = new RenderGate();
  registry.registerWithRenderGate(okGate, ['icon/compass', 'map/vietnam-regions-provinces', 'archival/engraved-parchment-obsidian-hd']);
  await okGate.waitForReady({ checkFonts: false, checkMedia: false });

  // Verify Composition.setup() hooks services.assets.registerWithRenderGate automatically
  const compOk = new Composition({
    id: 'assets-comp-ok',
    durationInFrames: 60,
    setup(ctx) {
      assert.ok(ctx.assets instanceof AssetRegistry);
      assert.equal(ctx.assets.resolve('icon/sigma'), 'assets/icons/sigma.svg');
    },
  });
  const compCtx = await compOk.setup({}, {
    assets: createDefaultAssetRegistry({ verifySha256: false }),
    readyOptions: { checkFonts: false, checkMedia: false },
  });
  assert.equal(compCtx.assets.has('icon/sigma'), true);

  // Backwards-compatible null assets when omitted
  const compDefault = new Composition({ id: 'assets-default-null', durationInFrames: 60 });
  const defaultCtx = await compDefault.setup({}, { readyOptions: { checkFonts: false, checkMedia: false } });
  assert.equal(defaultCtx.assets, null);

  // Loud failure validation checks
  assert.throws(() => validateAssetManifest(null), TypeError);
  assert.throws(() => validateAssetManifest({ version: 2, assets: [] }), RangeError);
  assert.throws(() => validateAssetManifest({ version: 1, assets: 'bad' }), TypeError);
  assert.throws(() => validateAssetManifest({
    version: 1,
    assets: [{ id: 'a', category: 'icon', path: 'assets/icons/a.svg', sha256: '0'.repeat(64), bytes: 1 },
             { id: 'a', category: 'icon', path: 'assets/icons/b.svg', sha256: '0'.repeat(64), bytes: 1 }],
  }), RangeError);
  assert.throws(() => validateAssetManifest({
    version: 1,
    assets: [{ id: 'a', category: 'bogus', path: 'assets/icons/a.svg', sha256: '0'.repeat(64), bytes: 1 }],
  }), RangeError);
  assert.throws(() => validateAssetManifest({
    version: 1,
    assets: [{ id: 'a', category: 'icon', path: 'assets/../secret.svg', sha256: '0'.repeat(64), bytes: 1 }],
  }), Error);
  assert.throws(() => validateAssetManifest({
    version: 1,
    assets: [{ id: 'a', category: 'icon', path: 'assets/icons/a.svg', sha256: 'xyz', bytes: 1 }],
  }), RangeError);

  for (const badLoc of [
    'https://example.com/a.json',
    'http://localhost/a.json',
    '//cdn.test/a.json',
    '../outside.json',
    'file:///etc/passwd',
    '\\\\server\\share\\manifest.json',
    'assets/%2e%2e/secret.json',
    'assets/%2fmanifest.json',
    'assets/%5cmanifest.json',
  ]) {
    assert.throws(() => new AssetRegistry({ manifestPath: badLoc }), Error);
    assert.throws(() => new AssetRegistry({ baseUrl: badLoc }), Error);
  }
  assert.throws(() => registry.resolve('icon/does-not-exist'), RangeError);
  assert.throws(() => registry.resolve('https://evil.test/icon.svg'), Error);
  assert.throws(() => registry.resolve('assets/icons/../../etc/passwd'), Error);
  assert.throws(() => registry.resolve('file:///etc/passwd'), Error);
  assert.throws(() => registry.resolve('\\\\server\\share\\assets\\icons\\atom.svg'), Error);
  assert.throws(() => registry.resolve('assets/%2e%2e/secret.svg'), Error);
  assert.throws(() => registry.resolve('assets/icons/%5catom.svg'), Error);

  // Prototype pollution rejection in validateAssetManifest & normalizeMetadataValue
  assert.throws(() => validateAssetManifest(JSON.parse('{"version":1,"assets":[],"__proto__":{"polluted":true}}')), TypeError);
  assert.throws(() => validateAssetManifest({ version: 1, assets: [], constructor: 'evil' }), TypeError);
  assert.throws(() => validateAssetManifest({
    version: 1,
    assets: [JSON.parse('{"id":"a","category":"icon","path":"assets/icons/a.svg","sha256":"' + '0'.repeat(64) + '","bytes":1,"__proto__":{"p":1}}')],
  }), TypeError);
  assert.throws(() => validateAssetManifest({
    version: 1,
    assets: [{
      id: 'a',
      category: 'icon',
      path: 'assets/icons/a.svg',
      sha256: '0'.repeat(64),
      bytes: 1,
      meta: JSON.parse('{"__proto__":{"polluted":true}}'),
    }],
  }), TypeError);

  // Tampered SHA-256 & missing file cancel RenderGate loudly (both standalone & inside Composition.setup)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-asset-tamper-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'assets', 'icons'), { recursive: true });
    const sampleSvg = '<svg viewBox="0 0 24 24"></svg>';
    await fs.writeFile(path.join(tmpDir, 'assets', 'icons', 'sample.svg'), sampleSvg, 'utf8');
    const tamperedManifest = {
      version: 1,
      generatedBy: 'test',
      assets: [
        {
          id: 'icon/sample',
          path: 'assets/icons/sample.svg',
          category: 'icon',
          sha256: 'f'.repeat(64),
          bytes: Buffer.byteLength(sampleSvg),
        },
        {
          id: 'icon/badbytes',
          path: 'assets/icons/sample.svg'.replace('sample.svg', 'badbytes.svg'),
          category: 'icon',
          sha256: 'f'.repeat(64),
          bytes: 999,
        },
        {
          id: 'icon/missing',
          path: 'assets/icons/missing.svg',
          category: 'icon',
          sha256: '0'.repeat(64),
          bytes: 10,
        },
      ],
    };
    await fs.writeFile(path.join(tmpDir, 'assets', 'icons', 'badbytes.svg'), sampleSvg, 'utf8');
    const manifestPath = path.join(tmpDir, 'assets', 'manifest.json');
    await fs.writeFile(manifestPath, JSON.stringify(tamperedManifest), 'utf8');

    const regBad = await loadAssetManifest({ manifestPath, baseUrl: tmpDir, verifySha256: true });
    await assert.rejects(() => regBad.verifyAsset('icon/sample'), /SHA-256 mismatch/);
    await assert.rejects(() => regBad.verifyAsset('icon/badbytes'), /byte count mismatch/);
    await assert.rejects(() => regBad.verifyAsset('icon/missing'), /missing offline file/);
    const allRes = await regBad.verifyAll();
    assert.equal(allRes.valid, false);
    assert.equal(allRes.errors.length, 3);

    const badGate = new RenderGate();
    regBad.registerWithRenderGate(badGate, ['icon/sample']);
    await assert.rejects(
      () => badGate.waitForReady({ checkFonts: false, checkMedia: false }),
      /SHA-256 mismatch/,
    );

    const badComp = new Composition({ id: 'tampered-comp', durationInFrames: 30 });
    await assert.rejects(
      () => badComp.setup({}, {
        assets: new AssetRegistry({ manifestPath, baseUrl: tmpDir, verifySha256: true }),
        readyOptions: { checkFonts: false, checkMedia: false },
      }),
      /AssetRegistry verification failed/,
    );

    // Explicit baseUrl must NOT silently fall back to repo assets/manifest.json
    const emptyBaseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-empty-base-'));
    try {
      const isolatedReg = new AssetRegistry({ manifestPath: 'assets/manifest.json', baseUrl: emptyBaseDir });
      await assert.rejects(() => isolatedReg.load(), /missing offline file/);

      // Composition.setup must skip setupFn and reject with the manifest load error via RenderGate
      let setupCalled = false;
      const missingComp = new Composition({
        id: 'missing-manifest-comp',
        durationInFrames: 30,
        setup(ctx) {
          setupCalled = true;
          ctx.assets.resolve('icon/compass');
        },
      });
      await assert.rejects(
        () => missingComp.setup({}, {
          assets: new AssetRegistry({ manifestPath: 'assets/manifest.json', baseUrl: emptyBaseDir }),
          readyOptions: { checkFonts: false, checkMedia: false },
        }),
        /missing offline file/,
      );
      assert.equal(setupCalled, false);
    } finally {
      await fs.rm(emptyBaseDir, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('TYPOGRAPHY & unified resolveFontFamily support editorialSerif/sketch aliases and strip Georgia', () => {
  assert.ok(TYPOGRAPHY.editorialSerif.startsWith('"Newsreader"'));
  assert.ok(TYPOGRAPHY.sketch.startsWith('"Playpen Sans"'));
  for (const stack of Object.values(TYPOGRAPHY)) {
    assert.equal(/georgia/i.test(stack), false);
  }

  assert.equal(resolveFontFamily('editorialSerif'), TYPOGRAPHY.editorialSerif);
  assert.equal(resolveFontFamily('editorial'), TYPOGRAPHY.editorialSerif);
  assert.equal(resolveFontFamily('serif'), TYPOGRAPHY.editorialSerif);
  assert.equal(resolveFontFamily('sketch'), TYPOGRAPHY.sketch);
  assert.equal(resolveFontFamily('hand'), TYPOGRAPHY.sketch);
  assert.equal(resolveFontFamily('Georgia, "Newsreader"'), '"Newsreader"');
  assert.equal(resolveFontFamily('Georgia'), TYPOGRAPHY.sans);

  const tnSerif = new TextNode({ text: 'Tiê\u0301ng Viê\u0323t', fontFamily: 'editorialSerif' });
  const tnSketch = new TextNode({ text: 'Ghi chu\u0301', fontFamily: 'sketch' });
  assert.equal(tnSerif.fontFamily, TYPOGRAPHY.editorialSerif);
  assert.equal(tnSketch.fontFamily, TYPOGRAPHY.sketch);
  assert.equal(tnSerif.text, 'Tiếng Việt'.normalize('NFC'));

  const ax = new Axes({ fontFamily: 'sketch', labelFontFamily: 'editorialSerif' });
  assert.equal(ax.fontFamily, TYPOGRAPHY.sketch);
  assert.equal(ax.labelFontFamily, TYPOGRAPHY.editorialSerif);

  const dn = new DecimalNumber({ value: 42.5, fontFamily: 'editorial' });
  const v = new Variable({ name: 'α', value: 3.14, fontFamily: 'sketch', labelFontFamily: 'editorialSerif' });
  const odo = new Odometer({ value: 120, fontFamily: 'Georgia, "JetBrains Mono"' });
  assert.equal(dn.fontFamily, TYPOGRAPHY.editorialSerif);
  assert.equal(v.fontFamily, TYPOGRAPHY.sketch);
  assert.equal(v.labelFontFamily, TYPOGRAPHY.editorialSerif);
  assert.equal(odo.fontFamily, '"JetBrains Mono"');
});

test('GeoMap2D supports LineString/MultiLineString/Point/MultiPoint, layers, fitBounds(), and autoFitBounds with zero NaNs', async () => {
  // 1. Load multi-tier GeoJSON datasets
  const gateVn = new RenderGate();
  const vnMap = new GeoMap2D({
    src: 'assets/maps/vietnam-regions-provinces.geojson',
    width: 960,
    height: 720,
    projection: 'mercator',
    autoFitBounds: true,
    showFeatureLabels: true,
    highlightRegions: ['vn_dbsh', 'vn_city_hanoi'],
    renderGate: gateVn,
  });
  await gateVn.waitForReady({ checkFonts: false, checkMedia: false });

  assert.ok(vnMap._features.length >= 25);
  assert.ok(vnMap._features.some((f) => f.geometryType === 'LineString' && f.layer === 'river'));
  assert.ok(vnMap._features.some((f) => f.geometryType === 'MultiLineString' && f.layer === 'river'));
  assert.ok(vnMap._features.some((f) => f.geometryType === 'Point' && f.layer === 'city' && f.name === 'Hà Nội'));
  assert.ok(vnMap._features.some((f) => f.layer === 'region' && f.name === 'Đồng bằng sông Hồng'));

  // autoFitBounds should tightly frame Vietnam instead of global [-180, 180]
  assert.ok(vnMap.bounds.minLon >= 95 && vnMap.bounds.maxLon <= 122);
  assert.ok(vnMap.bounds.minLat >= 4 && vnMap.bounds.maxLat <= 28);
  assert.ok(vnMap.bounds.maxLon > vnMap.bounds.minLon);
  assert.ok(vnMap.bounds.maxLat > vnMap.bounds.minLat);

  // Draw full multi-tier map: rivers must be open unclosed strokes (no fill), cities as arc dots + NFC labels
  const { ctx: vnCtx, ops: vnOps } = createRecordingCtx();
  vnMap.draw(vnCtx, 0);
  assert.ok(vnOps.some((op) => op[0] === 'stroke' && op[1] === vnMap.riverStroke));
  assert.ok(vnOps.some((op) => op[0] === 'arc' && op[3] === vnMap.cityRadius));
  assert.ok(vnOps.some((op) => op[0] === 'fillText' && op[1] === 'Hà Nội'.normalize('NFC')));
  assert.ok(vnOps.some((op) => op[0] === 'fillText' && op[1] === 'TP. Hồ Chí Minh'.normalize('NFC')));

  // Layer filtering: river-only layer must not emit polygon fills
  vnMap.layers = ['river'];
  const { ctx: riverCtx, ops: riverOps } = createRecordingCtx();
  vnMap.draw(riverCtx, 0);
  assert.ok(riverOps.some((op) => op[0] === 'stroke' && op[1] === vnMap.riverStroke));
  assert.equal(riverOps.some((op) => op[0] === 'fill' && op[1] === vnMap.landFill), false);
  vnMap.layers = null;

  // Load world-countries-tier1 & world-rivers-cities
  const worldCountries = new GeoMap2D({ src: 'assets/maps/world-countries-tier1.geojson' });
  await worldCountries.whenReady();
  assert.ok(worldCountries._features.length >= 30);

  const riversCities = new GeoMap2D({
    src: 'assets/maps/world-rivers-cities.geojson',
    autoFitBounds: true,
    projection: 'equirectangular',
  });
  await riversCities.whenReady();
  assert.ok(riversCities._features.some((f) => f.geometryType === 'MultiLineString'));
  assert.ok(riversCities._features.some((f) => f.geometryType === 'Point'));

  // 2. Async autoFitBounds (syncLoad: false)
  const asyncGate = new RenderGate();
  const asyncVn = new GeoMap2D({
    src: 'assets/maps/vietnam-regions-provinces.geojson',
    syncLoad: false,
    autoFitBounds: true,
    fitTarget: ['vn_dbsh', 'vn_city_hanoi'],
    projection: 'mercator',
    renderGate: asyncGate,
  });
  await asyncGate.waitForReady({ checkFonts: false, checkMedia: false });
  assert.ok(asyncVn.bounds.minLon > 103 && asyncVn.bounds.maxLon < 109);
  assert.ok(asyncVn.bounds.minLat > 18 && asyncVn.bounds.maxLat < 24);

  // 3. fitBounds edge cases: single point, dateline/pole clamping, MultiPoint, bounds object, errors
  const testMap = new GeoMap2D({
    width: 800,
    height: 400,
    projection: 'mercator',
    data: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'mp',
          properties: { name: 'MultiPoint Test' },
          geometry: { type: 'MultiPoint', coordinates: [[105.85, 21.03], [106.63, 10.82]] },
        },
      ],
    },
  });

  // Single point degenerate bound -> zero NaNs, finite span >= minSpanDeg
  testMap.fitBounds([[105.85, 21.03]], { minSpanDeg: 0.2, padding: 0.1 });
  assert.ok(Number.isFinite(testMap.bounds.minLon) && Number.isFinite(testMap.bounds.maxLon));
  assert.ok(Number.isFinite(testMap.bounds.minLat) && Number.isFinite(testMap.bounds.maxLat));
  assert.ok(testMap.bounds.maxLon - testMap.bounds.minLon >= 0.2);
  assert.ok(testMap.bounds.maxLat - testMap.bounds.minLat >= 0.2);
  const projSingle = testMap.project(105.85, 21.03);
  assert.ok(Number.isFinite(projSingle.x) && Number.isFinite(projSingle.y));

  // Single point near +/-180 and +/-85 or extreme pole shifts inward without collapsing minSpanDeg
  testMap.fitBounds([[179.99, 85.0]], { minSpanDeg: 2.0 });
  assert.ok(testMap.bounds.maxLon <= 180 && testMap.bounds.minLon < testMap.bounds.maxLon);
  assert.ok(testMap.bounds.maxLat <= 85.05112878 && testMap.bounds.minLat < testMap.bounds.maxLat);

  testMap.fitBounds([[0, 88]], { minSpanDeg: 1.0 });
  assert.ok(testMap.bounds.maxLat <= 85.05112878);
  assert.ok(testMap.bounds.maxLat - testMap.bounds.minLat >= 1.0 - 1e-9);

  testMap.fitBounds([[0, -89]], { minSpanDeg: 1.0 });
  assert.ok(testMap.bounds.minLat >= -85.05112878);
  assert.ok(testMap.bounds.maxLat - testMap.bounds.minLat >= 1.0 - 1e-9);

  // Degenerate bounds object { minLon === maxLon, minLat === maxLat }
  testMap.fitBounds({ minLon: 10, maxLon: 10, minLat: 20, maxLat: 20 }, { minSpanDeg: 0.5 });
  assert.ok(testMap.bounds.maxLon > testMap.bounds.minLon);
  assert.ok(testMap.bounds.maxLat > testMap.bounds.minLat);

  // Empty fallback vs loud RangeError
  assert.throws(() => testMap.fitBounds([]), RangeError);
  assert.throws(() => testMap.fitBounds(null, { minSpanDeg: 0 }), RangeError);
  assert.throws(() => testMap.fitBounds({ minLon: 20, maxLon: 10, minLat: 0, maxLat: 10 }), RangeError);
  testMap.fitBounds([], { fallbackToDefault: true });
  assert.deepEqual(testMap.bounds, DEFAULT_GEO_BOUNDS);

  // 4. Seek invariance (0 -> 500 -> 120 -> 500)
  const stage = new Stage({ grainOpacity: 0 });
  const animMap = new GeoMap2D({
    src: 'assets/maps/vietnam-regions-provinces.geojson',
    autoFitBounds: true,
    projection: 'mercator',
    drawProgress: 0,
    routes: [{ id: 'hn_hcm', points: [[105.8542, 21.0285], [106.6297, 10.8231]] }],
    routeProgress: 0,
  });
  stage.add(animMap);
  const tl = new Timeline({ fps: 60, duration: 9 });
  tl.registerRoot(stage.root);
  tl.to(animMap, { drawProgress: 1, routeProgress: 1 }, { at: 0, duration: 8.5, ease: 'linear' });
  tl.bake();

  const evalAt = (f) => {
    tl.evaluateFrame(f);
    const { ctx, ops } = createRecordingCtx();
    stage.renderFrame(ctx, f / 60, { frame: f });
    return { drawProgress: animMap.drawProgress, routeProgress: animMap.routeProgress, opCount: ops.length };
  };
  evalAt(0);
  const s500A = evalAt(500);
  const s120A = evalAt(120);
  const s500B = evalAt(500);
  const s120B = evalAt(120);
  assert.deepEqual(s500A, s500B);
  assert.deepEqual(s120A, s120B);
  assert.ok(s500A.opCount > s120A.opCount);
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
};

async function startTestServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/__test_w5m4_4a.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <style>body { margin: 0; background: #060608; overflow: hidden; }</style>
</head>
<body>
  <canvas id="fm-stage" width="1920" height="1080"></canvas>
</body>
</html>`);
        return;
      }
      const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('Newsreader, Playpen Sans, AssetRegistry (WebCrypto SHA-256), and GeoMap2D.fitBounds render in real Headless Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startTestServer(REPO_ROOT);
  try {
    await withPage(`${srv.baseUrl}/__test_w5m4_4a.html`, async (page) => {
      const res = await page.evaluate(async () => {
        const serifSample = 'Định lý bất toàn & Sông Hồng';
        const sketchSample = 'Chú thích Tiếng Việt 100₫';
        await document.fonts.load('48px "Newsreader"', serifSample);
        await document.fonts.load('36px "Playpen Sans"', sketchSample);
        await document.fonts.ready;

        const { Stage } = await import('/src/core/stage.js');
        const { Composition } = await import('/src/core/composition.js');
        const { createDefaultAssetRegistry } = await import('/src/core/asset-registry.js');
        const { TextNode } = await import('/src/primitives/text-node.js');
        const { GeoMap2D } = await import('/src/primitives/geo-map-2d.js');
        const { PALETTE } = await import('/src/core/palette.js');

        const registry = createDefaultAssetRegistry({ verifySha256: false });
        const comp = new Composition({
          id: 'chrome-4a-test',
          durationInFrames: 60,
          setup(ctx) {
            const vnMap = new GeoMap2D({
              src: ctx.assets.resolve('map/vietnam-regions-provinces'),
              x: -360,
              y: 20,
              width: 720,
              height: 760,
              projection: 'mercator',
              autoFitBounds: true,
              showFeatureLabels: true,
              highlightRegions: ['vn_dbsh'],
              renderGate: ctx.renderGate,
            });
            const heading = new TextNode({
              text: serifSample,
              x: 420,
              y: -120,
              fontFamily: 'editorialSerif',
              fontSize: 44,
              color: PALETTE.inkPure,
            });
            const note = new TextNode({
              text: sketchSample,
              x: 420,
              y: 40,
              fontFamily: 'sketch',
              fontSize: 34,
              color: PALETTE.accentAmber,
            });
            ctx.stage.add(vnMap, heading, note);
          },
        });

        const ctxComp = await comp.setup({}, { assets: registry });
        const verifiedIcon = await ctxComp.assets.verifyAsset('icon/compass');

        const canvas = document.getElementById('fm-stage');
        const ctx = canvas.getContext('2d');
        ctxComp.stage.renderFrame(ctx, 0);

        const countNonBg = (rx, ry, rw, rh) => {
          const d = ctx.getImageData(rx, ry, rw, rh).data;
          let count = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 18 || d[i + 1] > 18 || d[i + 2] > 24) count++;
          }
          return count;
        };

        return {
          newsreaderLoaded: document.fonts.check('48px "Newsreader"', serifSample),
          playpenLoaded: document.fonts.check('36px "Playpen Sans"', sketchSample),
          verifiedIconOk: verifiedIcon.ok,
          mapPixels: countNonBg(200, 140, 760, 780),
          serifPixels: countNonBg(960 + 420 - 300, 540 - 120 - 50, 600, 100),
          sketchPixels: countNonBg(960 + 420 - 300, 540 + 40 - 50, 600, 100),
        };
      });

      page.assertClean();
      assert.equal(res.newsreaderLoaded, true);
      assert.equal(res.playpenLoaded, true);
      assert.equal(res.verifiedIconOk, true);
      assert.ok(res.mapPixels > 5000, `Expected rendered Vietnam map pixels, got ${res.mapPixels}`);
      assert.ok(res.serifPixels > 200, `Expected rendered Newsreader pixels, got ${res.serifPixels}`);
      assert.ok(res.sketchPixels > 200, `Expected rendered Playpen Sans pixels, got ${res.sketchPixels}`);
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});
