/**
 * W7-M2 / ADR-027 Verification Suite — Realistic Offline World & Vietnam Sovereignty Atlas
 *
 * Covers:
 * 1. Zero-dependency browser-safe TopoJSON v1 decoder (`isTopoJson`, `decodeTopoJson`).
 * 2. Offline Natural Earth world (`110m`, `50m`), Vietnam Sovereignty HD, and upgraded legacy maps (< 1.0 MB, LF, SHA-256).
 * 3. All 6 `.topojson` engine touchpoints (`manifest-verifier`, `studio/server`, `headless-renderer`, `visual-auditor`, `asset-auditor`, `geo-map-2d`).
 * 4. Automated Vietnam Sovereignty QA Rule in `AssetAuditor`.
 * 5. Upgraded flagship scenes (`wave5-living-explainer`, `wave3-multidomain`) and AI Director presets.
 * 6. Real Headless Chrome CDP render + `VisualAuditor` check of `vietnam-sovereignty-hd.topojson` and `world-countries-50m.topojson`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  isTopoJson,
  decodeTopoJson,
  GeoMap2D,
  TextNode,
  Stage,
  Timeline,
  RenderGate,
  PALETTE,
  DOMAIN_PRESETS,
  auditAssets,
  auditSceneGeometry,
  repairSceneBlueprint,
  runVisualAudit,
} from '../src/index.js';
import {
  generateAssetManifest,
  verifyAssetManifestDisk,
} from '../src/assets/manifest-verifier.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const MAPS_DIR = path.join(REPO_ROOT, 'assets', 'maps');

function createRecordingCtx() {
  const ops = [];
  const stateStack = [];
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
    save() {
      stateStack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        font: this.font,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
      });
      ops.push(['save']);
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(this, prev);
      ops.push(['restore']);
    },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e, this.fillStyle, this.strokeStyle]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    fill(rule) { ops.push(['fill', this.fillStyle, this.globalAlpha, rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha, this.textBaseline]); },
    measureText(text) { return { width: String(text).length * 7 }; },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

test('W7-M2: geo-topo.js & build-map-atlas.mjs obey browser-safety, determinism, zero-Georgia, and privacy invariants', async () => {
  const topoSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'primitives', 'geo-topo.js'), 'utf8');
  assert.equal(/\bMath\.random\s*\(/.test(topoSrc), false, 'geo-topo.js must not use Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(topoSrc), false, 'geo-topo.js must not use Date.now()');
  assert.equal(/georgia/i.test(topoSrc), false, 'geo-topo.js must not reference banned serif');
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(topoSrc), false, 'geo-topo.js must have zero static node:* imports');

  const builderSrc = await fs.readFile(path.join(REPO_ROOT, 'scripts', 'build-map-atlas.mjs'), 'utf8');
  assert.equal(/\bMath\.random\s*\(/.test(builderSrc), false, 'build-map-atlas.mjs must not use Math.random()');
  assert.equal(/georgia/i.test(builderSrc), false, 'build-map-atlas.mjs must not trigger CI banned serif scan');
  assert.equal(/[A-Z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[A-Za-z0-9._-]+/i.test(builderSrc), false, 'No Windows personal path leaks');
});

test('W7-M2: isTopoJson & decodeTopoJson decode quantized/unquantized arcs, ~idx reversal, all geometry types, and reject invalid/polluted inputs loudly', () => {
  assert.equal(isTopoJson(null), false);
  assert.equal(isTopoJson({ type: 'FeatureCollection', features: [] }), false);
  assert.equal(isTopoJson({ type: 'Topology', objects: {}, arcs: [] }), true);

  // 1. Quantized delta-encoded Topology with shared reversed arc (~0), Point, MultiPoint, LineString, MultiLineString, Polygon, MultiPolygon, GeometryCollection
  const quantizedTopo = {
    type: 'Topology',
    name: 'Test Atlas',
    license: 'CC0-1.0',
    source: 'Synthetic Unit Fixture',
    transform: {
      scale: [0.5, 0.5],
      translate: [100, 10],
    },
    arcs: [
      // arc 0: (100, 10) -> (105, 10) -> (105, 15)
      [[0, 0], [10, 0], [0, 10]],
      // arc 1: (105, 15) -> (100, 15) -> (100, 10)
      [[10, 10], [-10, 0], [0, -10]],
      // arc 2: (105, 10) -> (110, 10) -> (110, 15) -> (105, 15)
      [[10, 0], [10, 0], [0, 10], [-10, 0]],
    ],
    objects: {
      shapes: {
        type: 'GeometryCollection',
        geometries: [
          {
            type: 'Polygon',
            id: 'left_box',
            properties: { name: 'Left Box', layer: 'region' },
            arcs: [[0, 1]],
          },
          {
            type: 'Polygon',
            id: 'right_box',
            properties: { name: 'Right Box', layer: 'region' },
            // Reversed arc 0 (~0 === -1) stitches cleanly onto arc 2 without duplicating shared endpoint (105, 15)!
            arcs: [[2, ~0]],
          },
          {
            type: 'MultiPolygon',
            id: 'multi_box',
            properties: { name: 'Multi Box' },
            arcs: [[[0, 1]]],
          },
          {
            type: 'LineString',
            id: 'edge_line',
            properties: { name: 'River', layer: 'river' },
            arcs: [0],
          },
          {
            type: 'MultiLineString',
            id: 'multi_line',
            properties: { name: 'Delta' },
            arcs: [[0], [~1]],
          },
          {
            type: 'Point',
            id: 'city_pt',
            properties: { name: 'Hà Nội', layer: 'city' },
            // Quantized absolute coords: [12, 22] -> [106, 21]
            coordinates: [12, 22],
          },
          {
            type: 'MultiPoint',
            id: 'arch_pts',
            properties: { name: 'Islands', layer: 'archipelago' },
            coordinates: [[22, 12], [24, 14]],
          },
          {
            type: 'GeometryCollection',
            id: 'nested_gc',
            properties: { name: 'Nested' },
            geometries: [
              { type: 'Point', coordinates: [0, 0] },
              { type: 'LineString', arcs: [0] },
            ],
          },
        ],
      },
      extraLayer: {
        type: 'Point',
        id: 'standalone_pt',
        properties: { name: 'Solo' },
        coordinates: [2, 4],
      },
    },
  };

  // Decode specific objectName
  const shapesFc = decodeTopoJson(quantizedTopo, 'shapes');
  assert.equal(shapesFc.type, 'FeatureCollection');
  assert.equal(shapesFc.license, 'CC0-1.0');
  assert.equal(shapesFc.source, 'Synthetic Unit Fixture');
  assert.equal(shapesFc.name, 'Test Atlas');
  assert.equal(shapesFc.features.length, 8);

  const leftRing = shapesFc.features[0].geometry.coordinates[0];
  assert.deepEqual(leftRing, [
    [100, 10], [105, 10], [105, 15], [100, 15], [100, 10],
  ], 'Stitched arcs must deduplicate shared endpoint [105, 15]');

  const rightRing = shapesFc.features[1].geometry.coordinates[0];
  assert.deepEqual(rightRing, [
    [105, 10], [110, 10], [110, 15], [105, 15], [105, 10], [100, 10],
  ], 'Reversed arc ~0 must reverse coordinates and deduplicate stitched endpoint [105, 15]');

  assert.equal(shapesFc.features[2].geometry.type, 'MultiPolygon');
  assert.deepEqual(shapesFc.features[3].geometry.coordinates, [[100, 10], [105, 10], [105, 15]]);
  assert.equal(shapesFc.features[4].geometry.type, 'MultiLineString');
  assert.deepEqual(shapesFc.features[5].geometry.coordinates, [106, 21]);
  assert.deepEqual(shapesFc.features[6].geometry.coordinates, [[111, 16], [112, 17]]);
  assert.equal(shapesFc.features[7].geometry.type, 'GeometryCollection');
  assert.equal(shapesFc.features[7].geometry.geometries.length, 2);

  // Decode all objects (objectName = null)
  const allFc = decodeTopoJson(quantizedTopo);
  assert.equal(allFc.features.length, 9);
  assert.equal(allFc.features[8].id, 'standalone_pt');
  assert.deepEqual(allFc.features[8].geometry.coordinates, [101, 12]);

  // 2. Unquantized Topology (no transform)
  const unquantizedTopo = {
    type: 'Topology',
    arcs: [
      [[105.0, 21.0], [106.0, 21.0], [106.0, 20.0], [105.0, 21.0]],
    ],
    objects: {
      tri: {
        type: 'Polygon',
        id: 'tri_1',
        properties: { name: 'Triangle' },
        arcs: [[0]],
      },
    },
  };
  const unqFc = decodeTopoJson(unquantizedTopo);
  assert.equal(unqFc.features.length, 1);
  assert.deepEqual(unqFc.features[0].geometry.coordinates[0][0], [105.0, 21.0]);

  // 3. Loud rejection of out-of-range / NaN / float arc indices, invalid objectName, and prototype pollution
  assert.throws(() => decodeTopoJson(null), TypeError);
  assert.throws(() => decodeTopoJson({ type: 'FeatureCollection', objects: {}, arcs: [] }), RangeError);
  assert.throws(() => decodeTopoJson(quantizedTopo, 'missing_obj'), RangeError);
  assert.throws(() => decodeTopoJson(quantizedTopo, '__proto__'), TypeError);
  assert.throws(() => decodeTopoJson(quantizedTopo, 'constructor'), TypeError);

  const badOutOfRange = {
    type: 'Topology',
    arcs: [[[0, 0], [1, 1]]],
    objects: { a: { type: 'LineString', arcs: [5] } },
  };
  assert.throws(() => decodeTopoJson(badOutOfRange), RangeError);

  const badNegOutOfRange = {
    type: 'Topology',
    arcs: [[[0, 0], [1, 1]]],
    objects: { a: { type: 'LineString', arcs: [-2] } },
  };
  assert.throws(() => decodeTopoJson(badNegOutOfRange), RangeError);

  const badNaNIndex = {
    type: 'Topology',
    arcs: [[[0, 0], [1, 1]]],
    objects: { a: { type: 'LineString', arcs: [NaN] } },
  };
  assert.throws(() => decodeTopoJson(badNaNIndex), RangeError);

  const badFloatIndex = {
    type: 'Topology',
    arcs: [[[0, 0], [1, 1]]],
    objects: { a: { type: 'LineString', arcs: [0.5] } },
  };
  assert.throws(() => decodeTopoJson(badFloatIndex), RangeError);

  const pollutedRoot = JSON.parse('{"type":"Topology","arcs":[],"objects":{},"__proto__":{"polluted":true}}');
  assert.throws(() => decodeTopoJson(pollutedRoot), TypeError);

  const pollutedProps = JSON.parse(
    '{"type":"Topology","arcs":[],"objects":{"p":{"type":"Point","coordinates":[0,0],"properties":{"__proto__":{"x":1}}}}}',
  );
  assert.throws(() => decodeTopoJson(pollutedProps), TypeError);
});

test('W7-M2: Offline Natural Earth Atlas & Legacy GeoJSON upgrades satisfy size (< 1 MB), LF, SHA-256, coastline, and Vietnam sovereignty invariants', async () => {
  const entries = (await fs.readdir(MAPS_DIR)).sort();
  let totalBytes = 0;
  for (const name of entries) {
    const full = path.join(MAPS_DIR, name);
    const buf = await fs.readFile(full);
    totalBytes += buf.byteLength;
    assert.equal(buf.includes('\r\n'), false, `Map asset ${name} must use LF line endings`);
  }
  assert.ok(totalBytes < 1_000_000, `Total assets/maps/ size ${totalBytes} B must be < 1,000,000 B (1.0 MB)`);

  // Manifest deepEqual & disk SHA-256 verification
  const regen = await generateAssetManifest(REPO_ROOT);
  const diskManifest = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'assets', 'manifest.json'), 'utf8'));
  assert.deepEqual(regen, diskManifest);
  const diskVerify = await verifyAssetManifestDisk(REPO_ROOT);
  assert.equal(diskVerify.valid, true, `Manifest verification failed: ${JSON.stringify(diskVerify)}`);

  for (const mapId of ['map/world-countries-110m', 'map/world-countries-50m', 'map/vietnam-sovereignty-hd']) {
    const entry = diskManifest.assets.find((a) => a.id === mapId);
    assert.ok(entry, `Missing manifest entry for ${mapId}`);
    assert.equal(entry.mimeType, 'application/topo+json');
    assert.equal(entry.license, 'CC0-1.0');
    assert.ok(entry.featureCount > 100, `Expected featureCount > 100 for ${mapId}, got ${entry.featureCount}`);
  }

  // Helper: check zero |dlon| > 180 ring jumps
  const assertNoAntimeridianJumps = (fc, label) => {
    for (const f of fc.features) {
      const g = f.geometry;
      if (!g) continue;
      const rings = g.type === 'Polygon'
        ? g.coordinates
        : g.type === 'MultiPolygon'
          ? g.coordinates.flat()
          : [];
      for (const ring of rings) {
        for (let i = 1; i < ring.length; i++) {
          const jump = Math.abs(ring[i][0] - ring[i - 1][0]);
          assert.ok(jump <= 180.001, `${label} feature ${f.id} has antimeridian jump dlon=${jump}`);
        }
      }
    }
  };

  // 1. world-countries-110m.topojson
  const w110Topo = JSON.parse(await fs.readFile(path.join(MAPS_DIR, 'world-countries-110m.topojson'), 'utf8'));
  assert.equal(isTopoJson(w110Topo), true);
  assert.equal(w110Topo.license, 'CC0-1.0');
  const w110 = decodeTopoJson(w110Topo);
  const w110Countries = w110.features.filter((f) => f.properties?.layer === 'country');
  assert.ok(w110Countries.length >= 175, `Expected >= 175 countries in 110m, got ${w110Countries.length}`);
  assert.ok(w110Countries.some((f) => f.properties?.code === 'VNM' && f.properties?.nameVi === 'Việt Nam'));
  assert.ok(w110.features.some((f) => f.properties?.layer === 'archipelago' && f.properties?.archipelago === 'hoang_sa' && f.properties?.parentCode === 'VNM'));
  assert.ok(w110.features.some((f) => f.properties?.layer === 'archipelago' && f.properties?.archipelago === 'truong_sa' && f.properties?.parentCode === 'VNM'));
  assertNoAntimeridianJumps(w110, 'world-countries-110m');

  // 2. world-countries-50m.topojson
  const w50Topo = JSON.parse(await fs.readFile(path.join(MAPS_DIR, 'world-countries-50m.topojson'), 'utf8'));
  assert.equal(isTopoJson(w50Topo), true);
  assert.equal(w50Topo.license, 'CC0-1.0');
  const w50 = decodeTopoJson(w50Topo);
  const w50Countries = w50.features.filter((f) => f.properties?.layer === 'country');
  assert.ok(w50Countries.length >= 235, `Expected >= 235 countries in 50m, got ${w50Countries.length}`);
  assert.ok(w50Countries.some((f) => f.properties?.code === 'VNM' && f.properties?.nameVi === 'Việt Nam'));
  assert.ok(w50.features.some((f) => f.properties?.layer === 'archipelago' && f.properties?.archipelago === 'hoang_sa' && f.properties?.parentCode === 'VNM'));
  assert.ok(w50.features.some((f) => f.properties?.layer === 'archipelago' && f.properties?.archipelago === 'truong_sa' && f.properties?.parentCode === 'VNM'));
  assertNoAntimeridianJumps(w50, 'world-countries-50m');

  // 3. vietnam-sovereignty-hd.topojson
  const vnHdTopo = JSON.parse(await fs.readFile(path.join(MAPS_DIR, 'vietnam-sovereignty-hd.topojson'), 'utf8'));
  assert.equal(isTopoJson(vnHdTopo), true);
  assert.equal(vnHdTopo.license, 'CC0-1.0');
  const vnHd = decodeTopoJson(vnHdTopo);

  const mainland = vnHd.features.find((f) => f.id === 'VNM' && f.properties?.layer === 'mainland');
  assert.ok(mainland, 'Missing VNM mainland feature in vietnam-sovereignty-hd.topojson');
  assert.ok(
    mainland.geometry.coordinates[0].length >= 300,
    `Expected >= 300 mainland coastline vertices, got ${mainland.geometry.coordinates[0].length}`,
  );

  // All 8 economic/geographic regions
  const regionIds = new Set(vnHd.features.filter((f) => f.properties?.layer === 'region').map((f) => f.id));
  for (const reqReg of [
    'vn_dbsh', 'vn_dong_bac', 'vn_tay_bac', 'vn_bac_trung_bo',
    'vn_nam_trung_bo', 'vn_tay_nguyen', 'vn_dong_nam_bo', 'vn_dbscl',
  ]) {
    assert.ok(regionIds.has(reqReg), `Missing Vietnam region ${reqReg}`);
  }

  // 63 Vietnam provinces with NFC names
  const provs = vnHd.features.filter((f) => f.properties?.layer === 'province');
  assert.equal(provs.length, 63, `Expected 63 Vietnam admin-1 provinces, got ${provs.length}`);
  const provNames = new Set(provs.map((p) => p.properties?.name));
  for (const expectedProv of ['Hà Nội', 'TP. Hồ Chí Minh', 'Đà Nẵng', 'Đồng Nai', 'Bắc Kạn', 'Hưng Yên', 'Quảng Nam']) {
    assert.ok(provNames.has(expectedProv.normalize('NFC')), `Missing corrected NFC province "${expectedProv}"`);
  }

  // 12 named coastal islands
  const islands = vnHd.features.filter((f) => f.properties?.layer === 'island' && f.properties?.parentCode === 'VNM');
  assert.ok(islands.length >= 12, `Expected >= 12 named coastal islands, got ${islands.length}`);
  const islandNames = islands.map((i) => i.properties?.name).join(' | ');
  for (const reqIsl of ['Phú Quốc', 'Côn Đảo', 'Cát Bà', 'Bạch Long Vĩ', 'Cồn Cỏ', 'Cù Lao Chàm', 'Lý Sơn', 'Phú Quý', 'Thổ Chu', 'Hòn Khoai', 'Cô Tô', 'Vân Đồn']) {
    assert.ok(islandNames.includes(reqIsl.normalize('NFC')), `Missing coastal island "${reqIsl}"`);
  }

  // >= 14 Hoàng Sa + >= 20 Trường Sa named features (NEVER solid land rectangles!)
  const hsFeats = vnHd.features.filter((f) => f.properties?.layer === 'archipelago' && f.properties?.archipelago === 'hoang_sa');
  const tsFeats = vnHd.features.filter((f) => f.properties?.layer === 'archipelago' && f.properties?.archipelago === 'truong_sa');
  assert.ok(hsFeats.length >= 14, `Expected >= 14 named Hoàng Sa features, got ${hsFeats.length}`);
  assert.ok(tsFeats.length >= 20, `Expected >= 20 named Trường Sa features, got ${tsFeats.length}`);
  for (const f of [...hsFeats, ...tsFeats]) {
    assert.equal(f.properties?.parentCode, 'VNM');
    assert.ok(f.properties?.sovereigntyBounds, `${f.id} missing sovereigntyBounds`);
    assert.equal(f.geometry.type, 'Point', `Archipelago feature ${f.id} must be Point, never a solid land rectangle`);
    const [lon, lat] = f.geometry.coordinates;
    if (f.properties.archipelago === 'hoang_sa') {
      assert.ok(lon >= 111.0 && lon <= 113.0 && lat >= 15.75 && lat <= 17.25, `Hoàng Sa coords out of range: ${f.id}`);
    } else {
      assert.ok(lon >= 111.0 && lon <= 117.5 && lat >= 6.5 && lat <= 12.0, `Trường Sa coords out of range: ${f.id}`);
    }
  }

  // Rivers & cities
  const cityIds = new Set(vnHd.features.filter((f) => f.properties?.layer === 'city').map((f) => f.id));
  for (const cid of ['vn_city_hanoi', 'vn_city_hcmc', 'vn_city_danang', 'vn_city_haiphong', 'vn_city_cantho', 'vn_city_hue', 'vn_city_nhatrang', 'vn_city_camau']) {
    assert.ok(cityIds.has(cid), `Missing city ${cid} in vietnam-sovereignty-hd.topojson`);
  }

  // 4. Legacy vietnam-regions-provinces.geojson must NOT have giant solid land rectangles for Hoàng Sa or Trường Sa
  const legacyVn = JSON.parse(await fs.readFile(path.join(MAPS_DIR, 'vietnam-regions-provinces.geojson'), 'utf8'));
  const legHs = legacyVn.features.find((f) => f.id === 'vn_hoang_sa');
  const legTs = legacyVn.features.find((f) => f.id === 'vn_truong_sa');
  assert.ok(legHs && legTs);
  assert.equal(legHs.properties.layer, 'archipelago');
  assert.equal(legTs.properties.layer, 'archipelago');
  assert.equal(legHs.geometry.type, 'MultiPoint', 'Legacy vn_hoang_sa must be MultiPoint island cluster, NOT solid Polygon rectangle');
  assert.equal(legTs.geometry.type, 'MultiPoint', 'Legacy vn_truong_sa must be MultiPoint island cluster, NOT solid Polygon rectangle');
  assert.ok(legHs.geometry.coordinates.length >= 14);
  assert.ok(legTs.geometry.coordinates.length >= 20);
});

test('W7-M2: All 6 .topojson engine touchpoints, parentCode linked highlighting, and archipelago rendering work seamlessly', async () => {
  // Touchpoints 1-5 static/config wiring checks
  const [manifestVerifierSrc, studioServerSrc, rendererSrc, visualAuditorSrc, assetAuditorSrc] = await Promise.all([
    fs.readFile(path.join(REPO_ROOT, 'src', 'assets', 'manifest-verifier.js'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'server.js'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'src', 'render', 'headless-renderer.js'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'asset-auditor.js'), 'utf8'),
  ]);

  assert.match(manifestVerifierSrc, /'\.topojson':\s*'application\/topo\+json'/);
  assert.match(studioServerSrc, /DATA_EXTS\s*=\s*new\s+Set\([^)]*'\.topojson'/);
  assert.match(studioServerSrc, /'\.topojson':\s*'application\/topo\+json/);
  assert.match(rendererSrc, /DATA_EXTS\s*=\s*new\s+Set\([^)]*'\.topojson'/);
  assert.match(rendererSrc, /'\.topojson':\s*'application\/topo\+json/);
  assert.match(rendererSrc, /CACHE_ASSET_EXTS\s*=\s*new\s+Set\(\[[\s\S]*'\.topojson'/);
  assert.match(visualAuditorSrc, /AUDIT_REWRITE_DATA_EXTS\s*=\s*new\s+Set\([^)]*'\.topojson'/);
  assert.match(visualAuditorSrc, /'\.topojson':\s*'application\/topo\+json/);
  const assetAuditorTopoMatches = assetAuditorSrc.match(/topojson/g) ?? [];
  assert.ok(assetAuditorTopoMatches.length >= 3, 'asset-auditor.js must wire topojson in both asset regexes and Vietnam src regex');

  // Touchpoint 6: GeoMap2D loads .topojson seamlessly, supports parentCode linked highlighting, and draws dashed sovereignty frames (zero solid fill)
  const gate = new RenderGate();
  const vnMap = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    width: 960,
    height: 760,
    projection: 'mercator',
    autoFitBounds: true,
    highlightRegions: ['VNM'],
    highlightStroke: PALETTE.accentAmber,
    showArchipelagoLabels: true,
    renderGate: gate,
  });
  await gate.waitForReady({ checkFonts: false, checkMedia: false });

  // parentCode linked highlighting: highlighting 'VNM' highlights mainland, coastal islands, Hoàng Sa & Trường Sa
  const phuQuoc = vnMap._features.find((f) => f.id === 'vn_isl_phu_quoc');
  const phuLam = vnMap._features.find((f) => f.id === 'vn_hs_phu_lam');
  const truongSaLon = vnMap._features.find((f) => f.id === 'vn_ts_truong_sa_lon');
  assert.ok(phuQuoc && phuLam && truongSaLon);
  assert.equal(vnMap._isHighlightedFeature(phuQuoc), true, 'Highlighting VNM must highlight Phú Quốc via parentCode');
  assert.equal(vnMap._isHighlightedFeature(phuLam), true, 'Highlighting VNM must highlight Hoàng Sa via parentCode');
  assert.equal(vnMap._isHighlightedFeature(truongSaLon), true, 'Highlighting VNM must highlight Trường Sa via parentCode');

  const { ctx, ops } = createRecordingCtx();
  vnMap.draw(ctx, 0);
  // Dashed sovereignty frames drawn via setLineDash([4, 4]) + strokeRect (NEVER solid fillRect for archipelagos!)
  const dashedFrames = ops.filter((op) => op[0] === 'setLineDash' && op[1].length === 2 && op[1][0] === 4);
  assert.equal(dashedFrames.length, 2, `Expected exactly 2 dashed sovereignty frames (Hoàng Sa + Trường Sa), got ${dashedFrames.length}`);
  const fillRects = ops.filter((op) => op[0] === 'fillRect');
  assert.equal(fillRects.length, 1, 'Only map backdrop fillRect allowed; archipelagos must NEVER emit solid fillRect');
  assert.ok(ops.some((op) => op[0] === 'fillText' && op[1] === 'Quần đảo Hoàng Sa'.normalize('NFC')));
  assert.ok(ops.some((op) => op[0] === 'fillText' && op[1] === 'Quần đảo Trường Sa'.normalize('NFC')));

  // Raw Topology object passed directly via `data` option works
  const rawTopo = JSON.parse(await fs.readFile(path.join(MAPS_DIR, 'world-countries-110m.topojson'), 'utf8'));
  const worldMap = new GeoMap2D({ data: rawTopo, highlightRegions: ['VNM'] });
  assert.ok(worldMap._features.length >= 177);
  const wHs = worldMap._features.find((f) => f.id === 'vn_hoang_sa');
  const wTs = worldMap._features.find((f) => f.id === 'vn_truong_sa');
  assert.equal(worldMap._isHighlightedFeature(wHs), true);
  assert.equal(worldMap._isHighlightedFeature(wTs), true);

  // Seek invariance (0 -> 500 -> 120 -> 500) on TopoJSON GeoMap2D
  const stage = new Stage({ grainOpacity: 0 });
  const animTopo = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    layers: ['mainland', 'island', 'archipelago', 'river', 'city'],
    autoFitBounds: true,
    projection: 'mercator',
    drawProgress: 0,
  });
  stage.add(animTopo);
  const tl = new Timeline({ fps: 60, duration: 9 });
  tl.registerRoot(stage.root);
  tl.to(animTopo, { drawProgress: 1 }, { at: 0, duration: 8.5, ease: 'linear' });
  tl.bake();

  const evalFrame = (f) => {
    tl.evaluateFrame(f);
    const { ctx: c, ops: o } = createRecordingCtx();
    stage.renderFrame(c, f / 60, { frame: f });
    return { p: animTopo.drawProgress, count: o.length };
  };
  evalFrame(0);
  const a500 = evalFrame(500);
  const a120 = evalFrame(120);
  const b500 = evalFrame(500);
  assert.deepEqual(a500, b500);
  assert.ok(a500.count > a120.count);
});

test('W7-M2: AssetAuditor enforces Vietnam Sovereignty QA rule (passes valid maps, fails loudly when Hoàng Sa/Trường Sa missing or filtered out)', async () => {
  // 1. Valid bundled maps pass
  for (const mapRel of [
    'assets/maps/vietnam-sovereignty-hd.topojson',
    'assets/maps/vietnam-regions-provinces.geojson',
    'assets/maps/world-countries-50m.topojson',
    'assets/maps/world-countries-110m.topojson',
    'assets/maps/eurasia-silk-road.geojson',
  ]) {
    const st = new Stage();
    st.add(new GeoMap2D({ id: 'ok_map', src: mapRel }));
    const res = await auditAssets({ stage: st, rootDir: REPO_ROOT, checkDisk: false, checkFonts: false });
    assert.equal(
      res.errors.some((e) => e.rule === 'asset-vietnam-sovereignty-incomplete'),
      false,
      `Expected ${mapRel} to pass Vietnam sovereignty check, got ${JSON.stringify(res.errors)}`,
    );
    assert.equal(res.metrics.vietnamMapsAudited, 1);
  }

  // 2. Fails loudly when node.layers excludes 'archipelago'
  {
    const st = new Stage();
    st.add(new GeoMap2D({
      id: 'hidden_arch_map',
      src: 'assets/maps/vietnam-sovereignty-hd.topojson',
      layers: ['region', 'river', 'city'],
    }));
    const res = await auditAssets({ stage: st, rootDir: REPO_ROOT, checkDisk: false, checkFonts: false });
    assert.equal(res.passed, false);
    const err = res.errors.find((e) => e.rule === 'asset-vietnam-sovereignty-incomplete');
    assert.ok(err, 'Expected asset-vietnam-sovereignty-incomplete error when layers omits archipelago');
    assert.match(err.message, /excludes "archipelago"/);
  }

  // 3. Fails loudly when Quần đảo Hoàng Sa is missing from a VNM dataset
  {
    const st = new Stage();
    st.add(new GeoMap2D({
      id: 'missing_hs_map',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'VNM',
            properties: { name: 'Việt Nam', code: 'VNM', layer: 'country' },
            geometry: { type: 'Polygon', coordinates: [[[104, 10], [109, 10], [107, 22], [104, 10]]] },
          },
          {
            type: 'Feature',
            id: 'vn_truong_sa',
            properties: { name: 'Quần đảo Trường Sa', parentCode: 'VNM', layer: 'archipelago', archipelago: 'truong_sa' },
            geometry: { type: 'MultiPoint', coordinates: [[111.92, 8.64], [114.33, 11.43]] },
          },
        ],
      },
    }));
    const res = await auditAssets({ stage: st, checkDisk: false, checkFonts: false });
    assert.equal(res.passed, false);
    const err = res.errors.find((e) => e.rule === 'asset-vietnam-sovereignty-incomplete');
    assert.ok(err);
    assert.match(err.message, /Quần đảo Hoàng Sa/);
  }

  // 4. Fails loudly when Quần đảo Trường Sa is missing from a VNM dataset
  {
    const st = new Stage();
    st.add(new GeoMap2D({
      id: 'missing_ts_map',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'VNM',
            properties: { name: 'Việt Nam', code: 'VNM', layer: 'country' },
            geometry: { type: 'Polygon', coordinates: [[[104, 10], [109, 10], [107, 22], [104, 10]]] },
          },
          {
            type: 'Feature',
            id: 'vn_hoang_sa',
            properties: { name: 'Quần đảo Hoàng Sa', parentCode: 'VNM', layer: 'archipelago', archipelago: 'hoang_sa' },
            geometry: { type: 'MultiPoint', coordinates: [[112.34, 16.83], [111.61, 16.53]] },
          },
        ],
      },
    }));
    const res = await auditAssets({ stage: st, checkDisk: false, checkFonts: false });
    assert.equal(res.passed, false);
    const err = res.errors.find((e) => e.rule === 'asset-vietnam-sovereignty-incomplete');
    assert.ok(err);
    assert.match(err.message, /Quần đảo Trường Sa/);
  }

  // 5. Non-Vietnam map is NOT falsely flagged
  {
    const st = new Stage();
    st.add(new GeoMap2D({
      id: 'france_only',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'FRA',
            properties: { name: 'France', code: 'FRA', layer: 'country' },
            geometry: { type: 'Polygon', coordinates: [[[-4, 43], [8, 43], [2, 51], [-4, 43]]] },
          },
        ],
      },
    }));
    const res = await auditAssets({ stage: st, checkDisk: false, checkFonts: false });
    assert.equal(res.passed, true);
    assert.equal(res.metrics.vietnamMapsAudited, 0);
  }

  // 6. Scene & AI Director preset checks
  assert.equal(DOMAIN_PRESETS.history.defaultGeoMapDataset, 'assets/maps/vietnam-sovereignty-hd.topojson');
  assert.equal(DOMAIN_PRESETS.history.fallbackGeoMapDataset, 'assets/maps/world-countries-50m.topojson');
  const w5Scene = await fs.readFile(path.join(REPO_ROOT, 'scenes', 'wave5-living-explainer', 'scene.js'), 'utf8');
  assert.match(w5Scene, /layers:\s*\['region',\s*'island',\s*'archipelago',\s*'river',\s*'city'\]/);
  const w3Scene = await fs.readFile(path.join(REPO_ROOT, 'scenes', 'wave3-multidomain', 'scene.js'), 'utf8');
  assert.match(w3Scene, /world-countries-50m\.topojson/);
});

test('W7-M2: Headless Chrome CDP + VisualAuditor renders vietnam-sovereignty-hd.topojson and world-countries-50m.topojson cleanly', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w7m2-cdp-'));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const indexUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
  const scenePath = path.join(tmpDir, 'w7m2_atlas_audit_scene.mjs');
  const sceneCode = `
import {
  PALETTE,
  LAYOUT,
  GeoMap2D,
  TextNode,
} from ${JSON.stringify(indexUrl)};

export const id = 'w7m2_atlas_audit';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 60;

export function setup({ stage, timeline, renderGate }) {
  const title = new TextNode({
    id: 'atlas_title',
    text: 'Bản đồ Việt Nam & Thế giới (Natural Earth TopoJSON)'.normalize('NFC'),
    x: 0,
    y: -400,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  const vnMap = new GeoMap2D({
    id: 'vn_hd_map',
    src: '/assets/maps/vietnam-sovereignty-hd.topojson',
    layers: ['region', 'island', 'archipelago', 'river', 'city'],
    x: -440,
    y: 40,
    width: 660,
    height: 680,
    projection: 'mercator',
    autoFitBounds: true,
    highlightRegions: ['VNM', 'vn_dbsh'],
    highlightStroke: PALETTE.accentAmber,
    landStroke: PALETTE.inkMuted,
    riverStroke: PALETTE.accentSlate,
    showArchipelagoLabels: true,
    renderGate,
  });

  const worldMap = new GeoMap2D({
    id: 'world_50m_map',
    src: '/assets/maps/world-countries-50m.topojson',
    x: 340,
    y: 40,
    width: 780,
    height: 460,
    projection: 'equirectangular',
    bounds: { minLon: -180, maxLon: 180, minLat: -60, maxLat: 80 },
    highlightRegions: ['VNM'],
    highlightStroke: PALETTE.accentAmber,
    landStroke: PALETTE.inkMuted,
    renderGate,
  });

  stage.add(title, vnMap, worldMap);
  timeline.to(title, { opacity: 1 }, { at: 0, duration: 0.5, from: { opacity: 0.9 } });
}
`;
  await fs.writeFile(scenePath, sceneCode, 'utf8');

  const report = await runVisualAudit(scenePath, {
    frames: [0, 30],
    checkStaticHolds: false,
    checkNegativeSpace: false,
  });

  assert.equal(report.passed, true, `VisualAuditor failed on TopoJSON atlas scene: ${JSON.stringify(report.violations)}`);
  assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
});

test('W7-M2 Hostile QA HIGH-1: parentCode linked highlighting restricts strictly to island/archipelago and never cascades onto regions, provinces, rivers, or cities', async () => {
  const vnMap = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    width: 720,
    height: 760,
    projection: 'mercator',
    autoFitBounds: true,
    highlightRegions: ['VNM', 'vn_dbsh'],
    highlightStroke: PALETTE.accentAmber,
    riverStroke: PALETTE.accentSlate,
    cityColor: PALETTE.inkPure,
  });
  await vnMap.whenReady();

  const mainland = vnMap._features.find((f) => f.id === 'VNM' && f.layer === 'mainland');
  const dbsh = vnMap._features.find((f) => f.id === 'vn_dbsh');
  const otherRegions = vnMap._features.filter((f) => f.layer === 'region' && f.id !== 'vn_dbsh');
  const provinces = vnMap._features.filter((f) => f.layer === 'province');
  const islands = vnMap._features.filter((f) => f.layer === 'island');
  const archipelagos = vnMap._features.filter((f) => f.layer === 'archipelago');
  const rivers = vnMap._features.filter((f) => f.layer === 'river');
  const cities = vnMap._features.filter((f) => f.layer === 'city');

  assert.equal(vnMap._isHighlightedFeature(mainland), true, 'Mainland VNM must highlight');
  assert.equal(vnMap._isHighlightedFeature(dbsh), true, 'Explicitly targeted vn_dbsh region must highlight');
  assert.equal(otherRegions.length, 7);
  for (const reg of otherRegions) {
    assert.equal(vnMap._isHighlightedFeature(reg), false, `Region ${reg.id} must NOT inherit parentCode VNM highlight`);
  }
  assert.equal(provinces.length, 63);
  for (const prov of provinces) {
    assert.equal(vnMap._isHighlightedFeature(prov), false, `Province ${prov.id} must NOT inherit parentCode VNM highlight`);
  }
  for (const r of rivers) {
    assert.equal(vnMap._isHighlightedFeature(r), false, `River ${r.id} must NOT inherit parentCode VNM highlight`);
  }
  for (const c of cities) {
    assert.equal(vnMap._isHighlightedFeature(c), false, `City ${c.id} must NOT inherit parentCode VNM highlight`);
  }
  assert.ok(islands.length >= 12 && islands.every((i) => vnMap._isHighlightedFeature(i)), 'All coastal islands must highlight via parentCode VNM');
  assert.ok(archipelagos.length >= 34 && archipelagos.every((a) => vnMap._isHighlightedFeature(a)), 'All Hoàng Sa & Trường Sa features must highlight via parentCode VNM');

  // Verify draw() uses riverStroke for rivers and cityColor for cities (not highlightStroke)
  vnMap.layers = ['region', 'island', 'archipelago', 'river', 'city'];
  const { ctx, ops } = createRecordingCtx();
  vnMap.draw(ctx, 0);
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate), 'Rivers must render in riverStroke');
  assert.ok(ops.some((op) => op[0] === 'arc' && op[3] === vnMap.cityRadius && op[6] === PALETTE.inkPure), 'Cities must render in cityColor');
});

test('W7-M2 Hostile QA HIGH-2: VisualAuditor chromatic accounting & director-pipeline archipelagoStroke repair', async () => {
  const makeTl = (stage) => {
    const tl = new Timeline({ fps: 60, duration: 1 });
    tl.registerRoot(stage.root);
    tl.bake();
    return tl;
  };

  // 1. world-countries-50m.topojson with chromatic cityColor must NOT false-positive (no city points; only archipelago MultiPoints)
  {
    const st = new Stage();
    const world = new GeoMap2D({
      id: 'world_no_cities',
      src: 'assets/maps/world-countries-50m.topojson',
      x: 0,
      y: 0,
      width: 900,
      height: 500,
      highlightRegions: ['VNM'],
      highlightStroke: PALETTE.accentAmber,
      cityColor: PALETTE.accentCoral, // unused because world-countries-50m has no city layer
      landStroke: PALETTE.inkMuted,
    });
    await world.whenReady();
    const note = new TextNode({ id: 't1', text: 'World', x: -300, y: -320, fontSize: 28, color: PALETTE.accentSlate });
    st.add(world, note);
    const geom = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      geom.violations.some((v) => v.rule === 'accent-budget'),
      false,
      `Unused chromatic cityColor on world-countries-50m must not trigger accent-budget: ${JSON.stringify(geom.violations)}`,
    );
  }

  // 2. Chromatic archipelagoStroke on unhighlighted archipelago MUST be counted toward accent-budget
  {
    const st = new Stage();
    const world = new GeoMap2D({
      id: 'world_chromatic_arch',
      src: 'assets/maps/world-countries-50m.topojson',
      x: 0,
      y: 0,
      width: 900,
      height: 500,
      highlightRegions: ['FRA'],
      highlightStroke: PALETTE.accentAmber,
      archipelagoStroke: PALETTE.accentTeal, // 2nd hue (unhighlighted VNM archipelagos!)
      landStroke: PALETTE.inkMuted,
    });
    await world.whenReady();
    const note = new TextNode({ id: 't2', text: '3rd Hue', x: -300, y: -320, fontSize: 28, color: PALETTE.accentCoral });
    st.add(world, note);
    const geom = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      geom.violations.some((v) => v.rule === 'accent-budget'),
      true,
      'Chromatic archipelagoStroke + highlightStroke + crimson text (3 hues) must trigger accent-budget',
    );
  }

  // 3. Embedded feat.archipelagos (eurasia-silk-road.geojson) accounts for archipelagoStroke when unhighlighted and highlightStroke via archipelago tag
  {
    const st = new Stage();
    const eurasia = new GeoMap2D({
      id: 'eurasia_arch_hue',
      src: 'assets/maps/eurasia-silk-road.geojson',
      x: 0,
      y: 0,
      width: 900,
      height: 500,
      highlightRegions: ['hoang_sa'], // highlights Hoàng Sa; Trường Sa stays unhighlighted -> uses archipelagoStroke
      highlightStroke: PALETTE.accentAmber,
      archipelagoStroke: PALETTE.accentTeal,
      landStroke: PALETTE.inkMuted,
    });
    await eurasia.whenReady();
    const note = new TextNode({ id: 't3', text: '3rd Hue', x: -300, y: -320, fontSize: 28, color: PALETTE.accentCoral });
    st.add(eurasia, note);
    const geom = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      geom.violations.some((v) => v.rule === 'accent-budget'),
      true,
      'Embedded feat.archipelagos must account for both highlightStroke (via archipelago tag) and archipelagoStroke',
    );
  }

  // 4. Highlighting via nameVi ('Việt Nam') + unhighlighted rivers (riverStroke) + 3rd hue triggers accent-budget
  {
    const st = new Stage();
    const vn = new GeoMap2D({
      id: 'vn_namevi_hue',
      src: 'assets/maps/vietnam-sovereignty-hd.topojson',
      layers: ['mainland', 'island', 'archipelago', 'river'],
      x: 0,
      y: 0,
      width: 660,
      height: 680,
      highlightRegions: ['Việt Nam'], // matches via nameVi -> highlightStroke (hue 1)
      highlightStroke: PALETTE.accentAmber,
      riverStroke: PALETTE.accentSlate, // rivers do NOT inherit VNM highlight -> riverStroke (hue 2)
      landStroke: PALETTE.inkMuted,
    });
    await vn.whenReady();
    const note = new TextNode({ id: 't4', text: '3rd Hue', x: -300, y: -320, fontSize: 28, color: PALETTE.accentCoral });
    st.add(vn, note);
    const geom = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      geom.violations.some((v) => v.rule === 'accent-budget'),
      true,
      'nameVi highlightStroke + unhighlighted riverStroke + crimson text (3 hues) must trigger accent-budget',
    );
  }

  // 5. director-pipeline repairSceneBlueprint strips chromatic archipelagoStroke on accent-budget violations
  {
    const blueprint = {
      brief: { accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate] },
      nodes: [
        {
          id: 'map_1',
          nodeType: 'GeoMap2D',
          x: 0,
          y: 0,
          props: {
            width: 600,
            height: 400,
            highlightStroke: PALETTE.accentAmber,
            riverStroke: PALETTE.accentSlate,
            archipelagoStroke: PALETTE.accentCoral,
          },
        },
      ],
    };
    const fakeAudit = {
      violations: [
        { rule: 'accent-budget', severity: 'error', frame: 0, nodeIds: ['map_1'], message: '3 hues' },
      ],
      geometry: [],
    };
    const repaired = repairSceneBlueprint(blueprint, fakeAudit);
    assert.equal(
      repaired.nodes[0].props.archipelagoStroke,
      PALETTE.inkDim,
      'director-pipeline must strip excess chromatic archipelagoStroke to PALETTE.inkDim',
    );

    // Fallback branch (when primary pass strips 0 because archipelagoStroke is in allowedSet) must also demote chromatic archipelagoStroke
    const fallbackBlueprint = {
      brief: { accentBudget: [PALETTE.accentAmber, PALETTE.accentTeal] },
      nodes: [
        {
          id: 'map_fallback',
          nodeType: 'GeoMap2D',
          x: 0,
          y: 0,
          props: {
            width: 600,
            height: 400,
            highlightStroke: PALETTE.accentAmber,
            riverStroke: PALETTE.inkMuted,
            archipelagoStroke: PALETTE.accentTeal,
          },
        },
      ],
    };
    const fallbackAudit = {
      violations: [
        { rule: 'accent-budget', severity: 'error', frame: 0, nodeIds: ['map_fallback'], message: '3 hues' },
      ],
      geometry: [],
    };
    const repairedFallback = repairSceneBlueprint(fallbackBlueprint, fallbackAudit);
    assert.equal(
      repairedFallback.nodes[0].props.archipelagoStroke,
      PALETTE.inkDim,
      'director-pipeline fallback branch must demote chromatic archipelagoStroke to PALETTE.inkDim',
    );
  }
});

test('W7-M2 Hostile QA HIGH-3 & HIGH-4: archipelago label vertical clearance, TRUONG_SA_BOUNDS fitBounds enclosure, nameVi/parentCode fitBounds matching, and globalAlpha preservation', async () => {
  // 1. autoFitBounds encloses TRUONG_SA_BOUNDS & HOANG_SA_BOUNDS cleanly without clipping
  const vnMap = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    layers: ['region', 'island', 'archipelago', 'river', 'city'],
    width: 660,
    height: 680,
    projection: 'mercator',
    autoFitBounds: true,
    highlightRegions: ['VNM'],
    showArchipelagoLabels: true,
    opacity: 0.1,
  });
  await vnMap.whenReady();

  assert.ok(vnMap.bounds.minLon <= 111.0, `minLon ${vnMap.bounds.minLon} must enclose TRUONG_SA_BOUNDS.minLon (111.0)`);
  assert.ok(vnMap.bounds.maxLon >= 117.5, `maxLon ${vnMap.bounds.maxLon} must enclose TRUONG_SA_BOUNDS.maxLon (117.5)`);
  assert.ok(vnMap.bounds.minLat <= 6.5, `minLat ${vnMap.bounds.minLat} must enclose TRUONG_SA_BOUNDS.minLat (6.5)`);
  assert.ok(vnMap.bounds.maxLat >= 17.25, `maxLat ${vnMap.bounds.maxLat} must enclose HOANG_SA_BOUNDS.maxLat (17.25)`);

  // 2. Render through Stage with opacity: 0.1 -> HIGH-4 globalAlpha preservation + HIGH-3 vertical label clearance
  const st = new Stage({ grainOpacity: 0 });
  st.add(vnMap);
  const { ctx, ops } = createRecordingCtx();
  st.renderFrame(ctx, 0, { frame: 0 });

  const frameRects = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i][0] === 'setLineDash' && ops[i][1].length === 2 && ops[i][1][0] === 4) {
      const nextRect = ops.slice(i + 1, i + 4).find((o) => o[0] === 'strokeRect');
      assert.ok(nextRect, 'Expected strokeRect immediately after dashed setLineDash');
      frameRects.push(nextRect);
    }
  }
  assert.equal(frameRects.length, 2, 'Expected 2 sovereignty frames (Hoàng Sa & Trường Sa)');
  for (const r of frameRects) {
    const alpha = r[7];
    assert.ok(alpha <= 0.1 * 0.72 + 1e-6 && alpha >= 0.1 * 0.45 - 1e-6, `Dashed frame alpha ${alpha} must scale with baseAlpha=0.1`);
  }

  const archLabels = ops.filter(
    (op) => op[0] === 'fillText' && (op[1] === 'Quần đảo Hoàng Sa'.normalize('NFC') || op[1] === 'Quần đảo Trường Sa'.normalize('NFC')),
  );
  assert.equal(archLabels.length, 2, 'Expected both Hoàng Sa and Trường Sa labels');
  const expectedMinGap = Math.max(8, Math.round(Math.max(11, Math.round(vnMap.fontSize * 0.8)) * 0.7));
  for (let idx = 0; idx < archLabels.length; idx++) {
    const lbl = archLabels[idx];
    const rect = frameRects[idx];
    const lblY = lbl[3];
    const lblAlpha = lbl[6];
    const baseline = lbl[7];
    const rectTop = rect[2];
    const rectBottom = rect[2] + rect[4];
    assert.ok(lblAlpha <= 0.1 * 0.95 + 1e-6 && lblAlpha >= 0.1 * 0.78 - 1e-6, `Archipelago label alpha ${lblAlpha} must scale with baseAlpha=0.1`);
    if (baseline === 'top') {
      assert.ok(lblY - rectBottom >= expectedMinGap - 1e-6, `Label "${lbl[1]}" below frame needs >= ${expectedMinGap}px gap, got ${lblY - rectBottom}`);
    } else {
      assert.equal(baseline, 'bottom');
      assert.ok(rectTop - lblY >= expectedMinGap - 1e-6, `Label "${lbl[1]}" above frame needs >= ${expectedMinGap}px gap, got ${rectTop - lblY}`);
    }
  }

  // 3. fitBounds('VNM') and fitBounds('Việt Nam') on world-countries-50m.topojson frame mainland + Hoàng Sa + Trường Sa
  const worldMap = new GeoMap2D({
    src: 'assets/maps/world-countries-50m.topojson',
    width: 720,
    height: 760,
    projection: 'mercator',
  });
  await worldMap.whenReady();
  worldMap.fitBounds('VNM');
  assert.ok(worldMap.bounds.minLon <= 102.2 && worldMap.bounds.maxLon >= 117.5, `fitBounds('VNM') lon bounds must cover mainland + Trường Sa: ${JSON.stringify(worldMap.bounds)}`);
  assert.ok(worldMap.bounds.minLat <= 6.5 && worldMap.bounds.maxLat >= 23.3, `fitBounds('VNM') lat bounds must cover mainland + Trường Sa: ${JSON.stringify(worldMap.bounds)}`);

  const worldByVi = new GeoMap2D({
    src: 'assets/maps/world-countries-50m.topojson',
    width: 720,
    height: 760,
    projection: 'mercator',
  });
  await worldByVi.whenReady();
  worldByVi.fitBounds('Việt Nam');
  assert.ok(worldByVi.bounds.minLon <= 103 && worldByVi.bounds.maxLon >= 109, 'fitBounds("Việt Nam") must match via nameVi');

  const worldByArch = new GeoMap2D({
    src: 'assets/maps/world-countries-50m.topojson',
    width: 720,
    height: 760,
    projection: 'mercator',
  });
  await worldByArch.whenReady();
  worldByArch.fitBounds('hoang_sa');
  assert.ok(worldByArch.bounds.minLon <= 111.0 && worldByArch.bounds.maxLon >= 113.0, 'fitBounds("hoang_sa") must match via archipelago tag');
});

test('W7-M2 Hostile QA MEDIUM-1: geo-topo.js rejects 32-bit bitwise wraparound indices, transform/delta Infinity overflow, non-plain properties, and invalid IDs', () => {
  const baseArcs = [[[0, 0], [1, 1]]];

  // 32-bit wraparound: ~(-4294967297) === 0, must throw RangeError!
  assert.throws(() => decodeTopoJson({
    type: 'Topology',
    arcs: baseArcs,
    objects: { a: { type: 'LineString', arcs: [-4294967297] } },
  }), RangeError);

  // Beyond safe integer
  assert.throws(() => decodeTopoJson({
    type: 'Topology',
    arcs: baseArcs,
    objects: { a: { type: 'LineString', arcs: [Number.MAX_SAFE_INTEGER + 1] } },
  }), RangeError);

  // Delta accumulation overflow to Infinity
  assert.throws(() => decodeTopoJson({
    type: 'Topology',
    transform: { scale: [1, 1], translate: [0, 0] },
    arcs: [[[1e308, 0], [1e308, 0]]],
    objects: { a: { type: 'LineString', arcs: [0] } },
  }), RangeError);

  // Transform point overflow to Infinity
  assert.throws(() => decodeTopoJson({
    type: 'Topology',
    transform: { scale: [1e308, 1], translate: [0, 0] },
    arcs: [],
    objects: { p: { type: 'Point', coordinates: [10, 0] } },
  }), RangeError);

  // Non-plain properties (array, string, number)
  for (const badProps of [[], 'str', 123, true]) {
    assert.throws(() => decodeTopoJson({
      type: 'Topology',
      arcs: [],
      objects: { p: { type: 'Point', coordinates: [0, 0], properties: badProps } },
    }), TypeError);
  }

  // Invalid feature IDs (NaN, Infinity, object, boolean, null)
  for (const badId of [NaN, Infinity, -Infinity, {}, [], true, null]) {
    assert.throws(() => decodeTopoJson({
      type: 'Topology',
      arcs: [],
      objects: { p: { type: 'Point', id: badId, coordinates: [0, 0] } },
    }), TypeError);
  }

  // Valid string and finite numeric IDs succeed
  const okFc = decodeTopoJson({
    type: 'Topology',
    arcs: [],
    objects: {
      col: {
        type: 'GeometryCollection',
        geometries: [
          { type: 'Point', id: 'str_id', coordinates: [1, 2], properties: null },
          { type: 'Point', id: 704, coordinates: [3, 4], properties: { name: 'VNM' } },
        ],
      },
    },
  });
  assert.equal(okFc.features[0].id, 'str_id');
  assert.equal(okFc.features[1].id, 704);
});

test('W7-M2 Hostile QA MEDIUM-2: AssetAuditor Vietnam regex/VN code, loadError layer enforcement, Europe crop non-false-positive, and deep relative ../assets/ resolution', async () => {
  // 1. "Viet Nam" with space and code "VN" detected
  for (const feat of [
    { type: 'Feature', id: 'f1', properties: { name: 'Viet Nam', layer: 'country' }, geometry: { type: 'Polygon', coordinates: [[[104, 10], [109, 10], [107, 22], [104, 10]]] } },
    { type: 'Feature', id: 'VN', properties: { code: 'VN', name: 'Other', layer: 'country' }, geometry: { type: 'Polygon', coordinates: [[[104, 10], [109, 10], [107, 22], [104, 10]]] } },
  ]) {
    const st = new Stage();
    st.add(new GeoMap2D({ id: 'vn_variant', data: { type: 'FeatureCollection', features: [feat] } }));
    const res = await auditAssets({ stage: st, checkDisk: false, checkFonts: false });
    assert.equal(res.errors.some((e) => e.rule === 'asset-vietnam-sovereignty-incomplete'), true, `Must catch Vietnam variant ${feat.id}`);
  }

  // 2. When node._loadError is set on a vietnam-* src, layers omitting 'archipelago' MUST still fail sovereignty audit
  {
    const st = new Stage();
    const brokenVn = new GeoMap2D({
      id: 'broken_vn_map',
      src: 'assets/maps/vietnam-does-not-exist.topojson',
      layers: ['region', 'river'],
    });
    await brokenVn.whenReady().catch(() => {});
    assert.ok(brokenVn._loadError, 'Expected load error on missing file');
    st.add(brokenVn);
    const res = await auditAssets({ stage: st, checkDisk: false, checkFonts: false });
    assert.equal(
      res.errors.some((e) => e.rule === 'asset-vietnam-sovereignty-incomplete' && /excludes "archipelago"/.test(e.message)),
      true,
      'Missing archipelago layer on vietnam-* src must still be caught even when _loadError is set',
    );
  }

  // 3. World map cropped to Europe (-12..40, 35..65) with layers:['country'] does NOT false-positive
  {
    const st = new Stage();
    st.add(new GeoMap2D({
      id: 'europe_crop',
      src: 'assets/maps/world-countries-50m.topojson',
      layers: ['country'],
      bounds: { minLon: -12, maxLon: 40, minLat: 35, maxLat: 65 },
    }));
    const res = await auditAssets({ stage: st, rootDir: REPO_ROOT, checkDisk: false, checkFonts: false });
    assert.equal(
      res.errors.some((e) => e.rule === 'asset-vietnam-sovereignty-incomplete'),
      false,
      `Europe-only crop on world map must not false-positive: ${JSON.stringify(res.errors)}`,
    );
    assert.equal(res.metrics.vietnamMapsAudited, 0);
  }

  // 4. World map cropped to Southeast Asia (overlapping Vietnam) with layers:['country'] MUST fail
  {
    const st = new Stage();
    st.add(new GeoMap2D({
      id: 'sea_crop',
      src: 'assets/maps/world-countries-50m.topojson',
      layers: ['country'],
      bounds: { minLon: 95, maxLon: 125, minLat: 0, maxLat: 26 },
    }));
    const res = await auditAssets({ stage: st, rootDir: REPO_ROOT, checkDisk: false, checkFonts: false });
    assert.equal(
      res.errors.some((e) => e.rule === 'asset-vietnam-sovereignty-incomplete'),
      true,
      'Southeast Asia crop overlapping Vietnam must enforce archipelago layer',
    );
    assert.equal(res.metrics.vietnamMapsAudited, 1);
  }

  // 5. Deep relative ../../../../assets/maps/... loads reliably in Node without baseUrl
  const deepMap = new GeoMap2D({
    src: '../../../../assets/maps/vietnam-sovereignty-hd.topojson',
  });
  await deepMap.whenReady();
  assert.ok(deepMap._features.length > 100, 'Deep relative ../../../../assets/ path must resolve from repo root');
});

test('W7-M2 Hostile QA MEDIUM-3: Mixed GeometryCollection renders polygons, lines, and points and supports direct data + fitBounds', () => {
  const mixedGc = {
    type: 'GeometryCollection',
    geometries: [
      {
        type: 'Polygon',
        coordinates: [[[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]]],
      },
      {
        type: 'LineString',
        coordinates: [[12, 12], [25, 22]],
      },
      {
        type: 'Point',
        coordinates: [30, 28],
      },
    ],
  };

  // Top-level GeometryCollection accepted directly via data
  const gcMap = new GeoMap2D({
    data: mixedGc,
    width: 800,
    height: 600,
    projection: 'equirectangular',
    autoFitBounds: true,
    landFill: '#18181B',
    landStroke: '#A1A1AA',
    riverStroke: PALETTE.accentSlate,
    cityColor: PALETTE.inkPure,
  });
  assert.equal(gcMap._features.length, 1);
  assert.ok(gcMap._features[0].polygons && gcMap._features[0].lines && gcMap._features[0].points);
  assert.ok(gcMap.bounds.minLon <= 10 && gcMap.bounds.maxLon >= 30);
  assert.ok(gcMap.bounds.minLat <= 10 && gcMap.bounds.maxLat >= 28);

  const { ctx, ops } = createRecordingCtx();
  gcMap.draw(ctx, 0);
  assert.ok(ops.some((op) => op[0] === 'fill' && op[1] === '#18181B'), 'Mixed GeometryCollection must draw Polygon fill');
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === '#A1A1AA'), 'Mixed GeometryCollection must draw Polygon stroke');
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate), 'Mixed GeometryCollection must draw LineString stroke');
  assert.ok(ops.some((op) => op[0] === 'arc' && op[3] === gcMap.cityRadius), 'Mixed GeometryCollection must draw Point dot');

  // Direct fitBounds(rawGeometryCollection)
  const targetMap = new GeoMap2D({ width: 800, height: 600, projection: 'equirectangular' });
  targetMap.fitBounds(mixedGc);
  assert.ok(targetMap.bounds.minLon <= 10 && targetMap.bounds.maxLon >= 30);
  assert.ok(targetMap.bounds.minLat <= 10 && targetMap.bounds.maxLat >= 28);

  // Mixed GeometryCollection on layer: 'archipelago' must draw BOTH Point and Polygon centroid dots
  const archGcMap = new GeoMap2D({
    width: 600,
    height: 400,
    projection: 'equirectangular',
    bounds: { minLon: 110, maxLon: 115, minLat: 15, maxLat: 18 },
    data: {
      type: 'Feature',
      id: 'arch_gc',
      properties: { layer: 'archipelago', archipelago: 'hoang_sa', parentCode: 'VNM', name: 'Mixed Arch' },
      geometry: {
        type: 'GeometryCollection',
        geometries: [
          { type: 'Point', coordinates: [112.0, 16.5] },
          { type: 'Polygon', coordinates: [[[111.5, 16.2], [111.7, 16.2], [111.7, 16.4], [111.5, 16.2]]] },
        ],
      },
    },
  });
  const { ctx: archCtx, ops: archOps } = createRecordingCtx();
  archGcMap.draw(archCtx, 0);
  const archDots = archOps.filter((op) => op[0] === 'arc');
  assert.equal(archDots.length, 2, 'Archipelago GeometryCollection must draw dots for both Point and Polygon sub-geometries');
});

test('W7-M2 Hostile QA LOW-1, LOW-2, LOW-3, LOW-5: decoupled archipelago labels + narrow clamp, VisualAuditor TopoJSON wrapper, RFC 7946 null geometry filtering, spatial-world & E2E MIME', async () => {
  // LOW-1a: showArchipelagoBounds: false + showArchipelagoLabels: true draws labels WITHOUT dashed boxes
  const labelsOnlyMap = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    width: 660,
    height: 680,
    projection: 'mercator',
    autoFitBounds: true,
    showArchipelagoBounds: false,
    showArchipelagoLabels: true,
  });
  await labelsOnlyMap.whenReady();
  const { ctx: c1, ops: o1 } = createRecordingCtx();
  labelsOnlyMap.draw(c1, 0);
  const dashedCount = o1.filter((op) => op[0] === 'setLineDash' && op[1].length === 2 && op[1][0] === 4).length;
  assert.equal(dashedCount, 0, 'showArchipelagoBounds:false must emit zero dashed sovereignty boxes');
  assert.ok(o1.some((op) => op[0] === 'fillText' && op[1] === 'Quần đảo Hoàng Sa'.normalize('NFC')), 'Hoàng Sa label must still render when showArchipelagoBounds:false');
  assert.ok(o1.some((op) => op[0] === 'fillText' && op[1] === 'Quần đảo Trường Sa'.normalize('NFC')), 'Trường Sa label must still render when showArchipelagoBounds:false');

  // LOW-1b: narrow viewport (width: 120 < 168) must not invert label X clamp
  const narrowMap = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    width: 120,
    height: 240,
    projection: 'mercator',
    autoFitBounds: true,
    showArchipelagoBounds: true,
    showArchipelagoLabels: true,
  });
  await narrowMap.whenReady();
  const { ctx: c2, ops: o2 } = createRecordingCtx();
  narrowMap.draw(c2, 0);
  const narrowLabels = o2.filter((op) => op[0] === 'fillText');
  for (const lbl of narrowLabels) {
    assert.ok(Number.isFinite(lbl[2]) && lbl[2] >= -60 && lbl[2] <= 60, `Narrow viewport labelX ${lbl[2]} must stay within [-60, 60]`);
  }

  // LOW-1c: off-screen archipelago above viewport (drawRh < 2) must NOT emit a ghost label inside the viewport
  const offscreenArchMap = new GeoMap2D({
    src: 'assets/maps/world-countries-50m.topojson',
    width: 800,
    height: 600,
    projection: 'equirectangular',
    bounds: { minLon: 100, maxLon: 130, minLat: -10, maxLat: 15.65 },
    showArchipelagoBounds: true,
    showArchipelagoLabels: true,
  });
  await offscreenArchMap.whenReady();
  const { ctx: c3, ops: o3 } = createRecordingCtx();
  offscreenArchMap.draw(c3, 0);
  assert.equal(
    o3.some((op) => op[0] === 'fillText' && op[1] === 'Quần đảo Hoàng Sa'.normalize('NFC')),
    false,
    'Off-screen Hoàng Sa above viewport (maxLat=15.65 < 15.75) must not draw a ghost label inside viewport',
  );
  assert.equal(
    o3.some((op) => op[0] === 'fillText' && op[1] === 'Quần đảo Trường Sa'.normalize('NFC')),
    true,
    'In-viewport Trường Sa must still draw its label',
  );

  // LOW-2: VisualAuditor inline scene wrapper imports & binds isTopoJson and decodeTopoJson (static + real Chrome CDP execution)
  const vaSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js'), 'utf8');
  assert.match(vaSrc, /import \* as GeoTopoMod from '\/src\/primitives\/geo-topo\.js'/);
  assert.match(vaSrc, /const \{ isTopoJson, decodeTopoJson \} = GeoTopoMod/);
  const tc = await resolveToolchain();
  if (tc.browser.ok) {
    const inlineTopoScene = {
      id: 'w7m2_inline_topo_wrapper_check',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 30,
      setup({ stage, timeline }) {
        const topo = {
          type: 'Topology',
          arcs: [[[104, 10], [109, 10], [107, 22], [104, 10]]],
          objects: {
            vn: {
              type: 'Polygon',
              id: 'VNM',
              properties: { name: 'Việt Nam', code: 'VNM', layer: 'country' },
              arcs: [[0]],
            },
          },
        };
        if (!isTopoJson(topo)) throw new Error('Inline wrapper missing isTopoJson');
        const fc = decodeTopoJson(topo);
        const map = new GeoMap2D({
          id: 'inline_topo_map',
          data: fc,
          x: 0,
          y: 0,
          width: 600,
          height: 500,
          autoFitBounds: true,
          highlightRegions: ['VNM'],
          highlightStroke: PALETTE.accentAmber,
        });
        stage.add(map);
        timeline.to(map, { opacity: 1 }, { at: 0, duration: 0.3, from: { opacity: 0.9 } });
      },
    };
    const inlineRep = await runVisualAudit(inlineTopoScene, {
      frames: [0],
      checkStaticHolds: false,
      checkNegativeSpace: false,
    });
    assert.equal(inlineRep.passed, true, `Inline VisualAuditor scene using isTopoJson/decodeTopoJson failed: ${JSON.stringify(inlineRep.violations)}`);
  }

  // LOW-3: RFC 7946 { geometry: null } features filtered cleanly without crashing
  const nullGeomMap = new GeoMap2D({
    data: {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', id: 'unlocated', properties: { name: 'Null Geom' }, geometry: null },
        {
          type: 'Feature',
          id: 'valid_pt',
          properties: { name: 'Valid' },
          geometry: { type: 'Point', coordinates: [105.85, 21.03] },
        },
      ],
    },
  });
  assert.equal(nullGeomMap._features.length, 1);
  assert.equal(nullGeomMap._features[0].id, 'valid_pt');

  const singleNull = new GeoMap2D({
    data: { type: 'Feature', id: 'solo_null', properties: {}, geometry: null },
  });
  assert.equal(singleNull._features.length, 0);

  // LOW-5: spatial-world.js isVietnamMap matches map/vietnam-* and query strings, and E2E STATIC_MIME includes .topojson
  const swSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'director', 'spatial-world.js'), 'utf8');
  const isVnMatch = swSrc.match(/const isVietnamMap = (\/[^;]+\/i)\.test/);
  assert.ok(isVnMatch, 'Expected isVietnamMap regex in spatial-world.js');
  const isVnRe = new RegExp(isVnMatch[1].slice(1, -2), 'i');
  assert.equal(isVnRe.test('map/vietnam-sovereignty-hd'), true);
  assert.equal(isVnRe.test('assets/maps/vietnam-sovereignty-hd.topojson?v=2'), true);
  assert.equal(isVnRe.test('assets/maps/world-countries-50m.topojson'), false);

  for (const e2eRel of [
    'test/e2e/tier1/w3-r4-r5-contracts.e2e.mjs',
    'test/e2e/tier1/w3-domain-primitives.e2e.mjs',
    'test/e2e/tier2/w3-r4-r5-bounds.e2e.mjs',
  ]) {
    const e2eSrc = await fs.readFile(path.join(REPO_ROOT, e2eRel), 'utf8');
    assert.match(e2eSrc, /'\.topojson':\s*'application\/topo\+json;\s*charset=utf-8'/, `Missing .topojson MIME in ${e2eRel}`);
  }
});
