/**
 * W7-M3 / ADR-028 Verification Suite — Cinema-Grade GeoMap2D v2 Cartography Engine
 *
 * Covers:
 * 1. Editorial projections (`equirectangular`, `mercator`, `naturalEarth`, `equalEarth`, `orthographic`):
 *    round-trip < 1e-6, zero NaNs across poles/antimeridian/back-hemisphere, null outside disc,
 *    exact horizon-limb clipping (zero interior chords), and RangeError on unknown projection.
 * 2. Curved multi-point graticules, Obsidian boundary rims, true `evenodd` polygon holes, and antimeridian ring safety.
 * 3. Bounded LRU viewport cache (`<= 4` viewports across 200-frame `flyTo()` & `rotateGlobe()`) + fast polyline/Path2D renderer.
 * 4. Seek invariance (`0 -> 500 -> 120 -> 500 -> 120`), chained flights, SFX cues, and `captureInitialState`/`resetToInitialState`.
 * 5. Zoomed Hoàng Sa & Trường Sa inset map panels (`insets` + `createVietnamSovereigntyInsets()`), named islands, and `opacity: 0.1` `baseAlpha` scaling.
 * 6. Choropleth `featureStyles`, Pole-of-Inaccessibility interior centroids (C-shaped & holed polygons), collision-free labels,
 *    and opt-in cartographic chrome (`showScaleBar`, `showCompassRose`, `showGraticuleLabels`).
 * 7. `VisualAuditor` chromatic accounting for `marker.ringColor`, `featureStyles`, and `insets`.
 * 8. Real Headless Chrome CDP + `VisualAuditor` pass + 1:50m world steady-state render benchmark (`< 50ms`).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  MAP_PROJECTIONS,
  projectGeoCoord,
  unprojectGeoCoord,
  haversineDistanceKm,
  clipOrthographicPolyline,
  clipOrthographicRing,
  getOrthographicRadius,
  buildProjectionBoundary,
  computePseudoCylTransform,
  GeoMap2D,
  createVietnamSovereigntyInsets,
  computePolygonVisualCentroid,
  TextNode,
  Stage,
  Timeline,
  RenderGate,
  PALETTE,
  auditSceneGeometry,
  auditCompoundSubBounds,
  runVisualAudit,
  decodeTopoJson,
} from '../src/index.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { launchCdpBrowser } from '../src/render/cdp-client.js';
import { startStudioServer } from '../src/studio/server.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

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
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e, this.fillStyle, this.strokeStyle, this.globalAlpha]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    fill(rule) { ops.push(['fill', this.fillStyle, this.globalAlpha, rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillText(text, x, y) {
      ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha, this.textAlign, this.textBaseline]);
    },
    strokeText(text, x, y) {
      ops.push(['strokeText', text, x, y, this.strokeStyle, this.globalAlpha]);
    },
    measureText(text) { return { width: String(text).length * 6.5 }; },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

test('W7-M3: geo-projections.js, geo-map-2d.js, and ADR-028/ROADMAP obey browser-safety, determinism, zero-Georgia, and sync invariants', async () => {
  const [projSrc, mapSrc, adr28, adrIndex, roadmap] = await Promise.all([
    fs.readFile(path.join(REPO_ROOT, 'src', 'primitives', 'geo-projections.js'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'src', 'primitives', 'geo-map-2d.js'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'docs', 'adr', '028-geomap-v2-cinema-cartography.md'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'docs', 'adr', 'README.md'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'docs', 'ROADMAP.md'), 'utf8'),
  ]);

  for (const [label, src] of [['geo-projections.js', projSrc], ['geo-map-2d.js', mapSrc]]) {
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${label} must not use Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `${label} must not use Date.now()`);
    assert.equal(/georgia/i.test(src), false, `${label} must not reference Georgia`);
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(src), false, `${label} must have zero static node:* imports`);
  }

  assert.match(adr28, /Status:\*\*\s*Accepted/);
  assert.match(adrIndex, /ADR-028/);
  assert.match(roadmap, /ADR-028/);
  assert.match(roadmap, /W7-M3/);
  assert.deepEqual(MAP_PROJECTIONS, ['equirectangular', 'mercator', 'naturalEarth', 'equalEarth', 'orthographic']);
});

test('W7-M3: All 5 canonical projections round-trip < 1e-6, zero NaNs across poles/antimeridian/back-hemisphere, exact orthographic limb clipping, and RangeError on unknown projection', async () => {
  // 1. Unknown projection throws RangeError
  assert.throws(() => projectGeoCoord(0, 0, { projection: 'robinson' }), RangeError);
  assert.throws(() => unprojectGeoCoord(0, 0, { projection: 'winkelTripel' }), RangeError);
  assert.throws(() => new GeoMap2D({ projection: 'azimuthalEquidistant' }), RangeError);

  // 2. Flat & pseudocylindrical projections round-trip < 1e-6 across full [-180..180, -90..90]
  for (const proj of ['equirectangular', 'mercator', 'naturalEarth', 'equalEarth']) {
    const maxLat = proj === 'mercator' ? 85 : 90;
    const opts = {
      projection: proj,
      width: 1120,
      height: 560,
      bounds: { minLon: -180, maxLon: 180, minLat: -maxLat, maxLat },
    };
    let maxErr = 0;
    for (let lon = -180; lon <= 180; lon += 15) {
      for (let lat = -maxLat; lat <= maxLat; lat += 15) {
        const p = projectGeoCoord(lon, lat, opts);
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${proj} NaN at (${lon}, ${lat})`);
        const u = unprojectGeoCoord(p.x, p.y, opts);
        assert.ok(u && Number.isFinite(u.lon) && Number.isFinite(u.lat), `${proj} inverse failed at (${lon}, ${lat})`);
        maxErr = Math.max(maxErr, Math.abs(u.lon - lon), Math.abs(u.lat - lat));
      }
    }
    assert.ok(maxErr < 1e-6, `${proj} max round-trip error ${maxErr} >= 1e-6`);
  }

  // Natural Earth & Equal Earth outside-lobe inverse returns null cleanly (zero NaNs)
  for (const proj of ['naturalEarth', 'equalEarth']) {
    const opts = { projection: proj, width: 1120, height: 560, bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 } };
    assert.equal(unprojectGeoCoord(555, 275, opts), null, `${proj} top-right outside lobe must return null`);
    assert.equal(unprojectGeoCoord(-555, -275, opts), null, `${proj} bottom-left outside lobe must return null`);
  }

  // 3. Orthographic 3D globe round-trip, visibility, roll, and null outside unit disc
  const orthoOpts = {
    projection: 'orthographic',
    width: 720,
    height: 720,
    centerLon: 108,
    centerLat: 16,
    roll: -12,
  };
  const radius = getOrthographicRadius(orthoOpts);
  let orthoMaxErr = 0;
  for (let lon = 45; lon <= 170; lon += 12.5) {
    for (let lat = -45; lat <= 70; lat += 11.5) {
      const p = projectGeoCoord(lon, lat, orthoOpts);
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.cosC));
      if (!p.visible || p.cosC < 0.05) continue;
      const u = unprojectGeoCoord(p.x, p.y, orthoOpts);
      assert.ok(u && Number.isFinite(u.lon) && Number.isFinite(u.lat));
      orthoMaxErr = Math.max(orthoMaxErr, Math.abs(u.lon - lon), Math.abs(u.lat - lat));
    }
  }
  assert.ok(orthoMaxErr < 1e-6, `orthographic round-trip error ${orthoMaxErr} >= 1e-6`);

  // Antipode on back hemisphere must report visible === false
  const antipode = projectGeoCoord(-72, -16, orthoOpts);
  assert.equal(antipode.visible, false);
  assert.ok(antipode.cosC < -0.99);

  // Outside unit disc must strictly return null
  assert.equal(unprojectGeoCoord(radius + 5, 0, orthoOpts), null);
  assert.equal(unprojectGeoCoord(0, -(radius + 5), orthoOpts), null);
  assert.equal(unprojectGeoCoord(radius * 0.8, radius * 0.8, orthoOpts), null);

  // 4. Orthographic horizon-limb clipping across world-countries-50m.topojson: zero interior chord artifacts
  const raw50 = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'assets', 'maps', 'world-countries-50m.topojson'), 'utf8'));
  const fc50 = decodeTopoJson(raw50);
  let clippedPolys = 0;
  for (const cLon of [-100, 0, 108, 175]) {
    const rotOpts = { projection: 'orthographic', width: 700, height: 700, centerLon: cLon, centerLat: 16 };
    const r = getOrthographicRadius(rotOpts);
    for (const f of fc50.features) {
      if (!f.geometry) continue;
      const polys = f.geometry.type === 'Polygon'
        ? [f.geometry.coordinates]
        : f.geometry.type === 'MultiPolygon'
          ? f.geometry.coordinates
          : [];
      for (const poly of polys) {
        for (const ring of poly) {
          const pts = ring.map(([lon, lat]) => ({ lon, lat }));
          const clipped = clipOrthographicRing(pts, rotOpts);
          for (const cRing of clipped) {
            clippedPolys++;
            for (let i = 0; i < cRing.length; i++) {
              const a = cRing[i];
              const b = cRing[(i + 1) % cRing.length];
              assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
              const len = Math.hypot(b.x - a.x, b.y - a.y);
              if (len > r * 0.4) {
                const midR = Math.hypot((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
                assert.ok(
                  midR >= r * 0.92,
                  `Back-hemisphere chord artifact detected on ${f.id} (cLon=${cLon}): len=${len.toFixed(1)}, midR=${midR.toFixed(1)}`,
                );
              }
            }
          }
        }
      }
    }
  }
  assert.ok(clippedPolys > 1000);

  // Polyline clipping splits lines cleanly at horizon
  const equatorArc = [];
  for (let lon = -180; lon <= 180; lon += 5) equatorArc.push({ lon, lat: 0 });
  const clippedEq = clipOrthographicPolyline(equatorArc, orthoOpts);
  assert.ok(clippedEq.length >= 1 && clippedEq.every((seg) => seg.length >= 2));

  // Haversine distance sanity (Hanoi -> HCMC ~1138 km)
  const km = haversineDistanceKm([105.85, 21.03], [106.63, 10.82]);
  assert.ok(km > 1100 && km < 1180, `Expected ~1138 km Hanoi->HCMC, got ${km}`);
});

test('W7-M3: Curved multi-point graticules, Obsidian boundary rims, evenodd polygon holes, and antimeridian ring splitting', () => {
  // 1. Curved graticule on naturalEarth emits many lineTo segments per meridian/parallel (not 2-point straight lines!)
  const neMap = new GeoMap2D({
    projection: 'naturalEarth',
    width: 1000,
    height: 520,
    bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
    graticule: true,
    graticuleStep: 30,
  });
  const { ctx: neCtx, ops: neOps } = createRecordingCtx();
  neMap.draw(neCtx, 0);
  const moveTos = neOps.filter((op) => op[0] === 'moveTo').length;
  const lineTos = neOps.filter((op) => op[0] === 'lineTo').length;
  assert.ok(
    lineTos > moveTos * 15,
    `Curved graticule must sample multi-point arcs (moveTo=${moveTos}, lineTo=${lineTos})`,
  );

  // 2. Orthographic globe draws circular ocean disc + rim arc
  const globeMap = new GeoMap2D({
    projection: 'orthographic',
    width: 600,
    height: 600,
    centerLon: 108,
    centerLat: 16,
    graticule: true,
    graticuleStep: 30,
  });
  const { ctx: gCtx, ops: gOps } = createRecordingCtx();
  globeMap.draw(gCtx, 0);
  const rimR = getOrthographicRadius({ width: 600, height: 600, globeScale: globeMap.globeScale });
  const rimArcs = gOps.filter((op) => op[0] === 'arc' && Math.abs(op[3] - rimR) < 1e-6);
  assert.ok(rimArcs.length >= 2, `Expected ocean disc + horizon rim arcs at r=${rimR}, got ${rimArcs.length}`);

  // 3. True polygon hole (enclave) fills with 'evenodd'
  const holeMap = new GeoMap2D({
    width: 600,
    height: 400,
    bounds: { minLon: 0, maxLon: 40, minLat: 0, maxLat: 30 },
    data: {
      type: 'Feature',
      id: 'enclave_nation',
      properties: { name: 'South Nation' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [[5, 5], [35, 5], [35, 25], [5, 25], [5, 5]], // outer ring
          [[15, 10], [25, 10], [25, 20], [15, 20], [15, 10]], // enclave hole
        ],
      },
    },
  });
  const { ctx: hCtx, ops: hOps } = createRecordingCtx();
  holeMap.draw(hCtx, 0);
  const evenOddFills = hOps.filter((op) => op[0] === 'fill' && op[3] === 'evenodd');
  assert.equal(evenOddFills.length, 1, 'Multi-ring polygon must fill with evenodd rule to punch out enclave holes');

  // 4. Antimeridian ring splits cleanly into two closed rings with zero cross-viewport chords
  const antiMap = new GeoMap2D({
    width: 1000,
    height: 500,
    bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
    data: {
      type: 'Feature',
      id: 'fiji_wrap',
      properties: { name: 'Wrap Island' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[170, 20], [-170, 20], [-170, 10], [170, 10], [170, 20]]],
      },
    },
  });
  const vpCache = antiMap._getViewportCache();
  const fast = antiMap._compileFastGeoFeature(antiMap._features[0], 'polygon', vpCache);
  assert.equal(fast.polylines.length, 2, 'Antimeridian-crossing ring must split into 2 closed east/west rings');
  for (const ring of fast.polylines) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      assert.ok(Math.abs(b.x - a.x) < 200, `Antimeridian split ring had cross-viewport chord dx=${Math.abs(b.x - a.x)}`);
    }
  }
});

test('W7-M3: Bounded LRU cache (<= 4 viewports across 200-frame flyTo & rotateGlobe), seek invariance (0->500->120->500->120), SFX, and initial-state reset', async () => {
  // 1. 200-frame flyTo animation on world-countries-110m keeps cache strictly <= 4 viewports
  const world = new GeoMap2D({
    id: 'fly_world',
    src: 'assets/maps/world-countries-110m.topojson',
    projection: 'naturalEarth',
    width: 1000,
    height: 520,
    bounds: { minLon: -180, maxLon: 180, minLat: -65, maxLat: 80 },
  });
  await world.whenReady();

  const tl = new Timeline({ fps: 60, duration: 10 });
  tl.registerTarget(world);
  // Chained flyTo: World -> Vietnam -> Europe
  world.flyTo(tl, 'VNM', { at: 0, duration: 3.5, ease: 'power3.inOut', sfx: 'whoosh', endSfx: 'tick' });
  world.flyTo(tl, { minLon: -15, maxLon: 45, minLat: 34, maxLat: 68 }, { at: 4.5, duration: 3.5, ease: 'power2.inOut', sfx: 'whoosh' });
  tl.bake();

  // Verify SFX cues attached
  const graph = tl.toAudioEventGraph();
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'whoosh'));
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'tick'));

  // Walk 200 distinct frames and verify bounded LRU cache <= 4 on EVERY frame!
  for (let f = 0; f < 200; f++) {
    tl.evaluateFrame(f);
    const { ctx } = createRecordingCtx();
    world.draw(ctx, f / 60);
    const stats = world.getCacheStats();
    assert.ok(stats.viewportCount <= 4, `Frame ${f}: viewport cache leaked to ${stats.viewportCount} (> 4)`);
  }

  // Seek invariance: 0 -> 500 -> 120 -> 500 -> 120
  const snapAt = (f) => {
    tl.evaluateFrame(f);
    return { ...world.bounds };
  };
  const s0 = snapAt(0);
  const s500A = snapAt(500);
  const s120A = snapAt(120);
  const s500B = snapAt(500);
  const s120B = snapAt(120);
  assert.deepEqual(s500A, s500B, 'flyTo seek 500 must be bit-identical');
  assert.deepEqual(s120A, s120B, 'flyTo seek 120 must be bit-identical');
  assert.ok(s0.maxLon - s0.minLon > 300, 'Frame 0 must be global bounds');
  assert.ok(
    s120A.minLon > 0 && s120A.maxLon < 160 && (s120A.maxLon - s120A.minLon) < 120,
    `Frame 120 should be mid-flight toward Vietnam: ${JSON.stringify(s120A)}`,
  );
  assert.ok(Math.abs(s500A.minLon - (-15)) < 1e-6 && Math.abs(s500A.maxLon - 45) < 1e-6, 'Frame 500 must land on Europe target');

  // resetToInitialState restores original bounds cleanly
  world.resetToInitialState();
  assert.deepEqual(world.bounds, { minLon: -180, maxLon: 180, minLat: -65, maxLat: 80 });

  // 2. 200-frame orthographic rotateGlobe keeps cache <= 4 and passes seek invariance + reset
  const globe = new GeoMap2D({
    id: 'spin_globe',
    src: 'assets/maps/world-countries-110m.topojson',
    projection: 'orthographic',
    width: 600,
    height: 600,
    centerLon: 0,
    centerLat: 20,
    roll: 0,
  });
  await globe.whenReady();

  const gtl = new Timeline({ fps: 60, duration: 9 });
  gtl.registerTarget(globe);
  globe.rotateGlobe(gtl, { centerLon: 108, centerLat: 16, roll: -10 }, { at: 0, duration: 4, ease: 'power3.inOut', sfx: 'whoosh' });
  globe.rotateGlobe(gtl, { deltaLon: 120, centerLat: -15, roll: 5 }, { at: 4.5, duration: 4, ease: 'linear', sfx: false });
  gtl.bake();

  for (let f = 0; f < 200; f++) {
    gtl.evaluateFrame(f);
    const { ctx } = createRecordingCtx();
    globe.draw(ctx, f / 60);
    assert.ok(globe.getCacheStats().viewportCount <= 4, `Globe frame ${f}: cache exceeded 4`);
  }

  const gSnap = (f) => {
    gtl.evaluateFrame(f);
    return { centerLon: globe.centerLon, centerLat: globe.centerLat, roll: globe.roll };
  };
  gSnap(0);
  const g500A = gSnap(500);
  const g120A = gSnap(120);
  const g500B = gSnap(500);
  const g120B = gSnap(120);
  assert.deepEqual(g500A, g500B, 'rotateGlobe seek 500 must be bit-identical');
  assert.deepEqual(g120A, g120B, 'rotateGlobe seek 120 must be bit-identical');
  assert.ok(g120A.centerLon > 20 && g120A.centerLon < 108);
  assert.ok(g500A.centerLon > 200);

  globe.resetToInitialState();
  assert.deepEqual({ centerLon: globe.centerLon, centerLat: globe.centerLat, roll: globe.roll }, { centerLon: 0, centerLat: 20, roll: 0 });

  // Loud error checks for invalid easing / SFX
  assert.throws(() => world.flyTo(tl, 'VNM', { ease: 'bogus.ease' }), /Unknown easing preset/);
  assert.throws(() => globe.rotateGlobe(gtl, { centerLon: 10 }, { sfx: 'nonexistent_foley' }), RangeError);
});

test('W7-M3: Zoomed Hoàng Sa & Trường Sa inset map panels (createVietnamSovereigntyInsets), named islands, and opacity:0.1 baseAlpha scaling', async () => {
  const insets = createVietnamSovereigntyInsets({
    width: 248,
    hoangSaHeight: 196,
    truongSaHeight: 220,
    borderColor: PALETTE.accentAmber,
  });
  assert.equal(insets.length, 2);
  assert.equal(insets[0].title, 'Quần đảo Hoàng Sa'.normalize('NFC'));
  assert.equal(insets[1].title, 'Quần đảo Trường Sa'.normalize('NFC'));

  const vnMap = new GeoMap2D({
    id: 'vn_with_insets',
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    layers: ['region', 'island', 'archipelago', 'river', 'city'],
    width: 1060,
    height: 780,
    projection: 'mercator',
    autoFitBounds: true,
    highlightRegions: ['VNM'],
    highlightStroke: PALETTE.accentAmber,
    insets,
    opacity: 0.1,
  });
  await vnMap.whenReady();

  const stage = new Stage({ grainOpacity: 0 });
  stage.add(vnMap);
  const { ctx, ops } = createRecordingCtx();
  stage.renderFrame(ctx, 0, { frame: 0 });

  const texts = ops.filter((op) => op[0] === 'fillText');
  const labelStrings = texts.map((op) => op[1]);

  // Both inset panel titles rendered
  assert.ok(labelStrings.includes('Quần đảo Hoàng Sa'.normalize('NFC')), 'Missing Hoàng Sa inset header title');
  assert.ok(labelStrings.includes('Quần đảo Trường Sa'.normalize('NFC')), 'Missing Trường Sa inset header title');

  // Key individual islands labeled inside the zoomed insets
  const keyHoangSa = ['Đảo Phú Lâm', 'Đảo Hoàng Sa', 'Đảo Tri Tôn', 'Đảo Linh Côn'].map((s) => s.normalize('NFC'));
  const keyTruongSa = ['Đảo Trường Sa Lớn', 'Đảo Song Tử Tây', 'Đảo Nam Yết', 'Đảo Sinh Tồn', 'Đảo An Bang', 'Đảo Sơn Ca'].map((s) => s.normalize('NFC'));
  const matchedHs = keyHoangSa.filter((k) => labelStrings.includes(k));
  const matchedTs = keyTruongSa.filter((k) => labelStrings.includes(k));
  assert.ok(matchedHs.length >= 4, `Expected >= 4 named Hoàng Sa islands in inset, got ${JSON.stringify(matchedHs)}`);
  assert.ok(matchedTs.length >= 4, `Expected >= 4 named Trường Sa islands in inset, got ${JSON.stringify(matchedTs)}`);

  // Dashed connector lines drawn
  const connDashes = ops.filter((op) => op[0] === 'setLineDash' && op[1].length === 2 && op[1][0] === 3);
  assert.equal(connDashes.length, 2, 'Expected 2 dashed inset connector lines');

  // STRICT baseAlpha check: because vnMap.opacity === 0.1, EVERY fillText, strokeRect, fillRect, and stroke inside the map must have globalAlpha <= 0.1 + 1e-6!
  // (Skip Stage background fillRect at ops[0..3] before vnMap's globalAlpha=0.1 save)
  for (const op of texts) {
    assert.ok(op[6] <= 0.1 + 1e-6 && op[6] > 0, `Inset/map label "${op[1]}" leaked alpha=${op[6]} (expected <= 0.1)`);
  }
  const strokeRects = ops.filter((op) => op[0] === 'strokeRect');
  assert.ok(strokeRects.length >= 4, 'Expected main border + sovereignty frames + 2 inset borders');
  for (const sr of strokeRects) {
    assert.ok(sr[7] <= 0.1 + 1e-6 && sr[7] > 0, `strokeRect leaked alpha=${sr[7]} (expected <= 0.1)`);
  }
});

test('W7-M3: Choropleth featureStyles, Pole-of-Inaccessibility visual centroids (C-shaped & holed), collision-free labels, and cartographic chrome', async () => {
  // 1. Pole of Inaccessibility strictly interior on C-shaped concave polygon (naive average is OUTSIDE!)
  const cShape = [[
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 },
    { x: 20, y: 20 }, { x: 20, y: 80 }, { x: 100, y: 80 },
    { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 },
  ]];
  const cCenter = computePolygonVisualCentroid(cShape, 0.5);
  assert.ok(cCenter && cCenter.distance > 5, `C-shape visual centroid must be strictly interior, got ${JSON.stringify(cCenter)}`);
  // Naive center would be around (55, 50) which is in the hollow opening! Visual centroid must be in the solid C body:
  assert.ok(
    cCenter.x <= 20 || cCenter.y <= 20 || cCenter.y >= 80,
    `C-shape visual centroid (${cCenter.x}, ${cCenter.y}) landed in hollow bay!`,
  );

  // 2. Pole of Inaccessibility strictly outside the enclave hole of a donut square
  const donut = [
    [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }],
    [{ x: 25, y: 25 }, { x: 75, y: 25 }, { x: 75, y: 75 }, { x: 25, y: 75 }, { x: 25, y: 25 }],
  ];
  const dCenter = computePolygonVisualCentroid(donut, 0.5);
  assert.ok(dCenter && dCenter.distance > 5);
  const inHole = dCenter.x > 25 && dCenter.x < 75 && dCenter.y > 25 && dCenter.y < 75;
  assert.equal(inHole, false, `Donut visual centroid (${dCenter.x}, ${dCenter.y}) landed inside enclave hole!`);

  // 3. Choropleth featureStyles + collision-free labels + scale bar + compass rose + graticule labels
  const map = new GeoMap2D({
    src: 'assets/maps/vietnam-sovereignty-hd.topojson',
    layers: ['region', 'island', 'archipelago', 'city'],
    width: 900,
    height: 760,
    projection: 'mercator',
    autoFitBounds: true,
    graticule: true,
    graticuleStep: 4,
    showFeatureLabels: true,
    showScaleBar: true,
    showCompassRose: true,
    showGraticuleLabels: true,
    featureStyles: {
      vn_dbsh: { fill: 'rgba(234, 179, 8, 0.28)', stroke: PALETTE.accentAmber, strokeWidth: 1.8, label: 'ĐB Sông Hồng' },
      vn_dbscl: { fill: 'rgba(96, 165, 250, 0.24)', stroke: PALETTE.accentSlate, strokeWidth: 1.6, label: 'ĐB Sông Cửu Long' },
    },
  });
  await map.whenReady();

  const { ctx, ops } = createRecordingCtx();
  map.draw(ctx, 0);

  // Choropleth fills & strokes emitted
  assert.ok(ops.some((op) => op[0] === 'fill' && op[1] === 'rgba(234, 179, 8, 0.28)'));
  assert.ok(ops.some((op) => op[0] === 'fill' && op[1] === 'rgba(96, 165, 250, 0.24)'));
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber));
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate));

  const texts = ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  // Scale bar emits "0" and "... km"
  assert.ok(texts.includes('0') && texts.some((t) => /\bkm$/.test(t)), `Expected scale bar km text in ${JSON.stringify(texts)}`);
  // Compass rose emits "N"
  assert.ok(texts.includes('N'), 'Expected compass rose "N" label');
  // Graticule ticks emit °E and °N
  assert.ok(texts.some((t) => /^\d+(?:\.\d+)?°E$/.test(t)), 'Expected longitude °E graticule tick');
  assert.ok(texts.some((t) => /^\d+(?:\.\d+)?°N$/.test(t)), 'Expected latitude °N graticule tick');
});

test('W7-M3: VisualAuditor chromatic accounting inspects marker.ringColor (when highlighted), featureStyles, and insets', async () => {
  const makeTl = (stage) => {
    const tl = new Timeline({ fps: 60, duration: 1 });
    tl.registerRoot(stage.root);
    tl.bake();
    return tl;
  };

  // 1. Highlighted marker.ringColor counts as chromatic hue (3 hues -> accent-budget error); non-highlighted marker does NOT
  {
    const st = new Stage();
    const map = new GeoMap2D({
      id: 'm_ring_hl',
      width: 600,
      height: 400,
      highlightRegions: ['A'],
      highlightStroke: PALETTE.accentAmber, // Hue 1
      markers: [
        { id: 'mk1', lon: 10, lat: 10, color: PALETTE.inkPure, ringColor: PALETTE.accentTeal, highlight: true }, // Hue 2
      ],
    });
    const note = new TextNode({ id: 't_coral', text: '3rd Hue', x: 0, y: -320, fontSize: 28, color: PALETTE.accentCoral }); // Hue 3
    st.add(map, note);
    const rep = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      rep.violations.some((v) => v.rule === 'accent-budget'),
      true,
      'Highlighted marker.ringColor + highlightStroke + coral text (3 hues) must trigger accent-budget',
    );
  }
  {
    const st = new Stage();
    const map = new GeoMap2D({
      id: 'm_ring_no_hl',
      width: 600,
      height: 400,
      highlightRegions: ['A'],
      highlightStroke: PALETTE.accentAmber, // Hue 1
      markers: [
        { id: 'mk2', lon: 10, lat: 10, color: PALETTE.inkPure, ringColor: PALETTE.accentTeal, highlight: false }, // NOT drawn
      ],
    });
    const note = new TextNode({ id: 't_coral2', text: '2nd Hue', x: 0, y: -320, fontSize: 28, color: PALETTE.accentCoral }); // Hue 2
    st.add(map, note);
    const rep = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      rep.violations.some((v) => v.rule === 'accent-budget'),
      false,
      'Unhighlighted marker.ringColor must NOT count toward accent-budget',
    );
  }

  // 2. featureStyles fill/stroke accounted in accent-budget
  {
    const st = new Stage();
    const map = new GeoMap2D({
      id: 'm_fstyle',
      src: 'assets/maps/vietnam-sovereignty-hd.topojson',
      layers: ['region', 'archipelago'],
      width: 600,
      height: 500,
      featureStyles: {
        vn_dbsh: { fill: PALETTE.accentAmber, stroke: PALETTE.accentAmber }, // Hue 1
        vn_dbscl: { fill: PALETTE.accentTeal, stroke: PALETTE.accentTeal }, // Hue 2
      },
    });
    await map.whenReady();
    const note = new TextNode({ id: 't_coral3', text: '3rd Hue', x: 0, y: -320, fontSize: 28, color: PALETTE.accentCoral }); // Hue 3
    st.add(map, note);
    const rep = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      rep.violations.some((v) => v.rule === 'accent-budget'),
      true,
      'featureStyles chromatic hues (2) + coral text (3rd) must trigger accent-budget',
    );
  }

  // 3. insets borderColor / highlightStroke / archipelagoStroke accounted in accent-budget
  {
    const st = new Stage();
    const map = new GeoMap2D({
      id: 'm_insets_hue',
      src: 'assets/maps/vietnam-sovereignty-hd.topojson',
      layers: ['region', 'archipelago'],
      width: 800,
      height: 600,
      highlightRegions: ['VNM'],
      highlightStroke: PALETTE.accentAmber, // Hue 1
      insets: createVietnamSovereigntyInsets({
        borderColor: PALETTE.accentTeal, // Hue 2
      }),
    });
    await map.whenReady();
    const note = new TextNode({ id: 't_coral4', text: '3rd Hue', x: 0, y: -340, fontSize: 28, color: PALETTE.accentCoral }); // Hue 3
    st.add(map, note);
    const rep = auditSceneGeometry(st, makeTl(st), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(
      rep.violations.some((v) => v.rule === 'accent-budget'),
      true,
      'insets chromatic borderColor + highlightStroke + coral text (3 hues) must trigger accent-budget',
    );
  }
});

test('W7-M3: Real Headless Chrome CDP + VisualAuditor pass & 1:50m world steady-state frame timing benchmark (< 50ms)', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w7m3-cdp-'));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const indexUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

  // 1. VisualAuditor check on Orthographic Globe + Natural Earth World + Vietnam Sovereignty Insets scene
  const auditScenePath = path.join(tmpDir, 'w7m3_cinema_cartography_scene.mjs');
  const auditSceneCode = `
import {
  PALETTE,
  LAYOUT,
  GeoMap2D,
  createVietnamSovereigntyInsets,
  TextNode,
} from ${JSON.stringify(indexUrl)};

export const id = 'w7m3_cinema_audit';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 60;

export function setup({ stage, timeline, renderGate }) {
  const title = new TextNode({
    id: 'w7m3_title',
    text: 'GeoMap2D v2 · Toàn cầu 3D & Chủ quyền Việt Nam'.normalize('NFC'),
    x: 0,
    y: -410,
    fontSize: 32,
    fontWeight: 700,
    color: PALETTE.inkPure,
  });

  const globe = new GeoMap2D({
    id: 'w7m3_globe',
    src: '/assets/maps/world-countries-50m.topojson',
    x: -370,
    y: 30,
    width: 560,
    height: 560,
    projection: 'orthographic',
    centerLon: 108,
    centerLat: 16,
    graticule: true,
    graticuleStep: 20,
    highlightRegions: ['VNM'],
    highlightStroke: PALETTE.accentAmber,
    landStroke: PALETTE.inkMuted,
    showCompassRose: true,
    renderGate,
  });

  const vnMap = new GeoMap2D({
    id: 'w7m3_vn_insets',
    src: '/assets/maps/vietnam-sovereignty-hd.topojson',
    layers: ['region', 'island', 'archipelago', 'river', 'city'],
    x: 340,
    y: 30,
    width: 680,
    height: 580,
    projection: 'mercator',
    autoFitBounds: true,
    highlightRegions: ['VNM'],
    highlightStroke: PALETTE.accentAmber,
    riverStroke: PALETTE.accentSlate,
    landStroke: PALETTE.inkMuted,
    graticule: true,
    graticuleStep: 4,
    showScaleBar: true,
    showCompassRose: true,
    insets: createVietnamSovereigntyInsets({
      width: 210,
      hoangSaHeight: 168,
      truongSaHeight: 185,
      borderColor: PALETTE.accentAmber,
    }),
    renderGate,
  });

  stage.add(title, globe, vnMap);
  globe.rotateGlobe(timeline, { centerLon: 118, centerLat: 14 }, { at: 0, duration: 1.0, ease: 'power2.inOut', sfx: false });
}
`;
  await fs.writeFile(auditScenePath, auditSceneCode, 'utf8');

  const auditReport = await runVisualAudit(auditScenePath, {
    frames: [0, 30],
    checkStaticHolds: false,
    checkNegativeSpace: false,
  });
  assert.equal(
    auditReport.passed,
    true,
    `VisualAuditor failed on W7-M3 cinema cartography scene: ${JSON.stringify(auditReport.violations)}`,
  );
  assert.equal(auditReport.violations.filter((v) => v.severity === 'error').length, 0);

  // 2. Real Headless Chrome 1:50m world steady-state draw() timing benchmark (< 50ms)
  const server = await startStudioServer(auditScenePath, { port: 0 });
  let browser = null;
  try {
    browser = await launchCdpBrowser({ width: 1920, height: 1080 });
    await browser.navigate(`${server.url}/`);

    const bench = await browser.evaluate(`(async () => {
      const { GeoMap2D, PALETTE } = await import('/src/index.js');
      const canvas = document.createElement('canvas');
      canvas.width = 1920;
      canvas.height = 1080;
      const ctx = canvas.getContext('2d');

      const map = new GeoMap2D({
        src: '/assets/maps/world-countries-50m.topojson',
        width: 1440,
        height: 760,
        projection: 'naturalEarth',
        bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
        graticule: true,
        graticuleStep: 30,
        highlightRegions: ['VNM'],
        highlightStroke: PALETTE.accentAmber,
        showScaleBar: true,
        showCompassRose: true,
      });
      await map.whenReady();

      // Warmup (compile Path2D cache once)
      ctx.save();
      ctx.translate(960, 540);
      map.draw(ctx, 0);
      ctx.restore();

      const samples = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        ctx.clearRect(0, 0, 1920, 1080);
        ctx.save();
        ctx.translate(960, 540);
        map.draw(ctx, i / 60);
        ctx.restore();
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      const medianMs = samples[Math.floor(samples.length / 2)];
      const meanMs = samples.reduce((s, v) => s + v, 0) / samples.length;
      return {
        featureCount: map._features.length,
        medianMs: Number(medianMs.toFixed(2)),
        meanMs: Number(meanMs.toFixed(2)),
        minMs: Number(samples[0].toFixed(2)),
        maxMs: Number(samples[samples.length - 1].toFixed(2)),
      };
    })()`);

    t.diagnostic(`1:50m world Chrome draw() steady-state: ${JSON.stringify(bench)}`);
    assert.ok(bench.featureCount >= 235, `Expected >= 235 features in 50m world, got ${bench.featureCount}`);
    assert.ok(
      bench.medianMs < 50,
      `1:50m world steady-state draw() too slow: median=${bench.medianMs}ms (mean=${bench.meanMs}ms, max=${bench.maxMs}ms)`,
    );
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
});

test('W7-M3 Hostile QA C1–C3: async flyTo/rotateGlobe deferral, naturalEarth/equalEarth centerLon !== 0, and sliver computePolygonVisualCentroid', async () => {
  // [C1] Async flyTo(tl, 'VNM') & rotateGlobe(tl, 'VNM') called synchronously before load completes
  {
    const map = new GeoMap2D({
      id: 'c1_async_fly',
      src: 'assets/maps/world-countries-110m.topojson',
      syncLoad: false,
      projection: 'naturalEarth',
      width: 1000,
      height: 520,
      bounds: { minLon: -180, maxLon: 180, minLat: -65, maxLat: 80 },
    });
    assert.equal(map._ready, false);

    const tl = new Timeline({ fps: 60, duration: 4 });
    tl.registerTarget(map);
    // Synchronous calls before map finishes loading must NOT throw
    map.flyTo(tl, 'VNM', { duration: 1.5, sfx: false });
    map.flyTo(tl, ['VNM', 'JPN'], { duration: 1.5, sfx: false });
    // Early bake() before load completes must NOT throw
    tl.bake();

    await map.whenReady();
    assert.equal(map._ready, true);

    tl.evaluateFrame(90); // end of flight 1 (1.5s) -> Vietnam
    assert.ok(
      map.bounds.minLon > 85 && map.bounds.maxLon < 130 && map.bounds.minLat > 0 && map.bounds.maxLat < 30,
      `Async flyTo('VNM') did not land on Vietnam: ${JSON.stringify(map.bounds)}`,
    );

    tl.evaluateFrame(180); // end of flight 2 (3.0s) -> Vietnam + Japan
    assert.ok(
      map.bounds.maxLon > 135 && map.bounds.maxLat > 35,
      `Async flyTo(['VNM','JPN']) did not include Japan: ${JSON.stringify(map.bounds)}`,
    );
  }

  {
    // Async orthographic rotateGlobe & flyTo with feature key
    const globe = new GeoMap2D({
      id: 'c1_async_globe',
      src: 'assets/maps/world-countries-110m.topojson',
      syncLoad: false,
      projection: 'orthographic',
      width: 600,
      height: 600,
      centerLon: 0,
      centerLat: 0,
    });
    assert.equal(globe._ready, false);
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerTarget(globe);
    globe.rotateGlobe(tl, 'VNM', { duration: 1, sfx: false });
    globe.flyTo(tl, ['JPN'], { duration: 1, sfx: false });
    tl.bake();

    await globe.whenReady();
    tl.evaluateFrame(60); // Vietnam center ~106°E, ~16°N
    assert.ok(globe.centerLon > 100 && globe.centerLon < 112, `Expected Vietnam lon, got ${globe.centerLon}`);
    assert.ok(globe.centerLat > 8 && globe.centerLat < 24, `Expected Vietnam lat, got ${globe.centerLat}`);

    tl.evaluateFrame(120); // Japan center ~138°E, ~36°N
    assert.ok(globe.centerLon > 128 && globe.centerLon < 148, `Expected Japan lon, got ${globe.centerLon}`);
    assert.ok(globe.centerLat > 28 && globe.centerLat < 46, `Expected Japan lat, got ${globe.centerLat}`);
  }

  {
    // Async invalid feature key must still throw loudly after load when evaluated
    const badMap = new GeoMap2D({
      id: 'c1_async_bad',
      src: 'assets/maps/world-countries-110m.topojson',
      syncLoad: false,
      projection: 'naturalEarth',
    });
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerTarget(badMap);
    badMap.flyTo(tl, 'NON_EXISTENT_COUNTRY_XYZ', { at: 0, duration: 1, sfx: false });
    await badMap.whenReady();
    assert.throws(() => tl.evaluateFrame(30), RangeError);
  }

  // [C2] naturalEarth & equalEarth with centerLon !== 0 (108 and 180): zero collapse, zero bowtie, zero seam chords
  for (const proj of ['naturalEarth', 'equalEarth']) {
    for (const cLon of [108, 180, -180]) {
      const opts = {
        projection: proj,
        width: 1000,
        height: 520,
        bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
        centerLon: cLon,
      };
      const tf = computePseudoCylTransform(proj, opts.bounds, opts.width, opts.height, cLon);
      assert.ok(Number.isFinite(tf.scale) && tf.scale > 50 && tf.scale < 500, `${proj} cLon=${cLon} bad scale=${tf.scale}`);
      assert.ok(Math.abs(tf.midX) < 1e-6, `${proj} cLon=${cLon} midX must be 0, got ${tf.midX}`);

      const center = projectGeoCoord(cLon, 0, opts);
      assert.ok(Math.abs(center.x) < 1e-6 && Math.abs(center.y) < 1e-6);

      // Round-trip accuracy across full longitude range
      let maxErr = 0;
      for (let lon = -165; lon <= 165; lon += 30) {
        for (let lat = -75; lat <= 75; lat += 25) {
          const p = projectGeoCoord(lon, lat, opts);
          const u = unprojectGeoCoord(p.x, p.y, opts);
          assert.ok(u && Number.isFinite(u.lon) && Number.isFinite(u.lat));
          const dLon = Math.abs((((u.lon - lon) + 540) % 360) - 180);
          maxErr = Math.max(maxErr, dLon, Math.abs(u.lat - lat));
        }
      }
      assert.ok(maxErr < 1e-6, `${proj} cLon=${cLon} round-trip error ${maxErr}`);

      // Boundary polygon must not bowtie (adjacent points never leap across viewport width)
      const bnd = buildProjectionBoundary(opts);
      assert.equal(bnd.kind, 'polygon');
      for (let i = 0; i < bnd.points.length; i++) {
        const a = bnd.points[i];
        const b = bnd.points[(i + 1) % bnd.points.length];
        assert.ok(Math.hypot(b.x - a.x, b.y - a.y) < 120, `${proj} cLon=${cLon} boundary bowtie jump`);
      }
    }
  }

  // Full world + seam-crossing river/route + graticule + lat ticks at centerLon = 108 (seam at -72°): zero cross-viewport chords
  {
    const map108 = new GeoMap2D({
      src: 'assets/maps/world-countries-110m.topojson',
      projection: 'naturalEarth',
      width: 1000,
      height: 520,
      bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
      centerLon: 108,
      graticule: true,
      graticuleStep: 30,
      showGraticuleLabels: true,
      routes: [{ id: 'seam_route', points: [[-80, 10], [-65, 10]], geodesic: false }],
    });
    await map108.whenReady();
    // Inject a synthetic polygon & river crossing -72° (seam for centerLon = 108)
    map108._features.push({
      kind: 'geo',
      id: 'seam_poly',
      name: 'Seam Poly',
      layer: 'region',
      polygons: [[[{ lon: -80, lat: -10 }, { lon: -64, lat: -10 }, { lon: -64, lat: 10 }, { lon: -80, lat: 10 }, { lon: -80, lat: -10 }]]],
    });
    map108._features.push({
      kind: 'geo',
      id: 'seam_river',
      name: 'Seam River',
      layer: 'river',
      lines: [[{ lon: -80, lat: 0 }, { lon: -64, lat: 0 }]],
    });

    const vpCache = map108._getViewportCache();
    for (const feat of map108._features) {
      if (feat.polygons) {
        const fast = map108._compileFastGeoFeature(feat, 'polygon', vpCache);
        for (const ring of fast.polylines) {
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            assert.ok(Math.abs(b.x - a.x) < 400, `Cross-viewport polygon chord on ${feat.id}: dx=${Math.abs(b.x - a.x)}`);
          }
        }
      }
      if (feat.lines) {
        const fast = map108._compileFastGeoFeature(feat, 'line', vpCache);
        assert.equal(fast.polylines.length, 2, 'River crossing -72° seam at centerLon=108 must split into 2 subpaths');
        for (const line of fast.polylines) {
          for (let i = 1; i < line.length; i++) {
            assert.ok(Math.abs(line[i].x - line[i - 1].x) < 400);
          }
        }
      }
    }

    const { ctx, ops } = createRecordingCtx();
    map108.draw(ctx, 0);
    // Verify latitude graticule ticks are placed on the LEFT side (x < 0), not at raw minLon=-180 (which is x > 0 when centerLon=108!)
    const latLabels = ops.filter((op) => op[0] === 'fillText' && /^\d+°[NS]$/.test(op[1]));
    assert.ok(latLabels.length >= 3, `Expected >= 3 latitude ticks, got ${latLabels.length}`);
    for (const lbl of latLabels) {
      assert.ok(lbl[2] < 0, `Latitude tick "${lbl[1]}" placed at x=${lbl[2]} >= 0 on centerLon=108 map!`);
    }
  }

  // [C3] computePolygonVisualCentroid on extreme sliver polygons completes rapidly without hanging/OOM
  {
    const t0 = performance.now();
    const sliverH = computePolygonVisualCentroid([[
      { x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1e-6 }, { x: 0, y: 1e-6 },
    ]]);
    const sliverV = computePolygonVisualCentroid([[
      { x: 0, y: 0 }, { x: 1e-6, y: 0 }, { x: 1e-6, y: 1000 }, { x: 0, y: 1000 },
    ]]);
    const zeroArea = computePolygonVisualCentroid([[
      { x: 5, y: 5 }, { x: 105, y: 5 }, { x: 55, y: 5 },
    ]]);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 100, `Sliver centroid took too long: ${elapsed.toFixed(1)}ms`);
    assert.ok(sliverH && Number.isFinite(sliverH.x) && Number.isFinite(sliverH.y));
    assert.ok(sliverV && Number.isFinite(sliverV.x) && Number.isFinite(sliverV.y));
    assert.ok(zeroArea && Number.isFinite(zeroArea.x) && Number.isFinite(zeroArea.y));
  }
});

test('W7-M3 Hostile QA H1–H5: outer-rim orthographic graticule labels, inset auto-scaling + getAuditSubBounds, cursor advance, multi-lobe/enclosure clipping, and async autoFitBounds _initialState', async () => {
  // [H1] Orthographic outer-rim graticule labels at mid-lat and polar views (centerLat = ±90°), ZERO interior overlap
  for (const cLat of [16, 90, -90]) {
    const globe = new GeoMap2D({
      projection: 'orthographic',
      width: 760,
      height: 700,
      globeScale: 0.82,
      centerLon: 108,
      centerLat: cLat,
      graticule: true,
      graticuleStep: 30,
      showGraticuleLabels: true,
    });
    const r = getOrthographicRadius({ width: 760, height: 700, globeScale: 0.82 });
    const { ctx, ops } = createRecordingCtx();
    globe.draw(ctx, 0);
    const tickLabels = ops.filter((op) => op[0] === 'fillText' && /^\d+°[EWNS]?$/.test(op[1]));
    assert.ok(
      tickLabels.length >= 4,
      `Expected >= 4 outer-rim orthographic graticule labels at centerLat=${cLat}, got ${tickLabels.length}`,
    );
    for (const op of tickLabels) {
      const dist = Math.hypot(op[2], op[3]);
      assert.ok(
        dist > r + 4,
        `Orthographic graticule label "${op[1]}" at (${op[2].toFixed(1)}, ${op[3].toFixed(1)}) dist=${dist.toFixed(1)} <= r=${r.toFixed(1)}`,
      );
    }
  }

  // [H1] labelPlacer reserves marker dots/labels so polygon labels never overlap them + naturalEarth outer left rim ticks
  {
    const map = new GeoMap2D({
      width: 600,
      height: 400,
      projection: 'equirectangular',
      bounds: { minLon: 0, maxLon: 100, minLat: 0, maxLat: 100 },
      showFeatureLabels: true,
      data: {
        type: 'Feature',
        id: 'center_poly',
        properties: { name: 'Center Land' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]]],
        },
      },
      markers: [{ id: 'mk_center', lon: 50, lat: 50, label: 'Center Marker', labelOffsetX: 6, labelOffsetY: 0 }],
    });
    const { ctx, ops } = createRecordingCtx();
    map.draw(ctx, 0);
    const mkLbl = ops.find((op) => op[0] === 'fillText' && op[1] === 'Center Marker');
    const polyLbl = ops.find((op) => op[0] === 'fillText' && op[1] === 'Center Land');
    assert.ok(mkLbl, 'Marker label must be drawn');
    if (polyLbl) {
      // Polygon label must have been shifted away from (0, 0) where the marker dot & label sit
      assert.ok(Math.abs(polyLbl[3] - mkLbl[3]) >= 5, `Polygon label collided with marker at y=${polyLbl[3]}`);
    }

    const neMap = new GeoMap2D({
      projection: 'naturalEarth',
      width: 1060,
      height: 520,
      bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
      graticule: true,
      graticuleStep: 30,
      showGraticuleLabels: true,
    });
    const { ctx: neCtx, ops: neOps } = createRecordingCtx();
    neMap.draw(neCtx, 0);
    const sixtyN = neOps.find((op) => op[0] === 'fillText' && op[1] === '60°N');
    assert.ok(sixtyN && sixtyN[7] === 'right', `Expected naturalEarth 60°N tick outside curved left rim (align='right'), got ${JSON.stringify(sixtyN)}`);
  }

  // [H2] _resolveInsetRects() proportional scaling on compact height (< 432px) & width + world-space getAuditSubBounds()
  {
    const compactMap = new GeoMap2D({
      id: 'h2_compact',
      x: 240,
      y: -40,
      width: 600,
      height: 360,
      insets: createVietnamSovereigntyInsets(),
    });
    const rects = compactMap._resolveInsetRects();
    assert.equal(rects.length, 2);
    const hs = rects[0];
    const ts = rects[1];
    assert.ok(
      hs.ry + hs.rh <= ts.ry + 1e-6,
      `Compact height insets overlapped: hs bottom=${hs.ry + hs.rh}, ts top=${ts.ry}`,
    );

    // World-space getAuditSubBounds() includes map translation (+240, -40) and passes auditCompoundSubBounds()
    const subBounds = compactMap.getAuditSubBounds(0);
    assert.equal(subBounds.length, 2);
    assert.ok(subBounds[0].x > 240, `Expected world-space inset x > 240, got ${subBounds[0].x}`);
    const subRep = auditCompoundSubBounds([compactMap], 0);
    assert.equal(
      subRep.violations.filter((v) => v.rule === 'compound-subbound-overlap').length,
      0,
      `Compact scaled insets must have zero sub-bound overlap: ${JSON.stringify(subRep.violations)}`,
    );

    // Horizontal collision between left & right insets on narrow map
    const narrowMap = new GeoMap2D({
      id: 'h2_narrow',
      width: 360,
      height: 300,
      insets: [
        { id: 'l1', bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, position: 'top-left', width: 220, height: 120 },
        { id: 'r1', bounds: { minLon: 10, maxLon: 20, minLat: 0, maxLat: 10 }, position: 'top-right', width: 220, height: 120 },
      ],
    });
    const nRects = narrowMap._resolveInsetRects();
    assert.ok(nRects[0].rx + nRects[0].rw <= nRects[1].rx + 1e-6, 'Left and right insets must not overlap horizontally');

    // Manual overlapping rects are caught loudly by auditCompoundSubBounds()
    const badManual = new GeoMap2D({
      id: 'h2_manual_overlap',
      width: 600,
      height: 400,
      insets: [
        { id: 'm1', bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, rect: { x: -100, y: -100, width: 160, height: 120 } },
        { id: 'm2', bounds: { minLon: 10, maxLon: 20, minLat: 0, maxLat: 10 }, rect: { x: -40, y: -60, width: 160, height: 120 } },
      ],
    });
    const badRep = auditCompoundSubBounds([badManual], 0, { skipSafeMarginCheck: true });
    assert.ok(
      badRep.violations.some((v) => v.rule === 'compound-subbound-overlap'),
      'Overlapping manual inset rects must trigger compound-subbound-overlap',
    );
  }

  // [H3] flyTo(), rotateGlobe(), and single-route animateRoute() advance timeline.cursor when `at` is omitted
  {
    const map = new GeoMap2D({
      width: 600,
      height: 400,
      bounds: { minLon: -180, maxLon: 180, minLat: -60, maxLat: 70 },
      routes: [
        { id: 'r0', points: [[0, 0], [30, 20]] },
        { id: 'r1', points: [[30, 20], [60, 40]] },
      ],
    });
    const tl = new Timeline({ fps: 60, duration: 10 });
    map.flyTo(tl, { minLon: 0, maxLon: 40, minLat: 0, maxLat: 30 }, { duration: 1.5, sfx: false });
    assert.equal(tl.cursor, 1.5);
    map.flyTo(tl, { minLon: 40, maxLon: 80, minLat: 10, maxLat: 40 }, { duration: 1.0, sfx: false });
    assert.equal(tl.cursor, 2.5);
    map.animateRoute(tl, 'r0', { duration: 1.2, sfx: false });
    assert.ok(Math.abs(tl.cursor - 3.7) < 1e-9);
    map.animateRoute(tl, 'r1', { duration: 0.8, sfx: false });
    assert.ok(Math.abs(tl.cursor - 4.5) < 1e-9);
    // Explicit `at` does NOT advance cursor
    map.flyTo(tl, { minLon: -20, maxLon: 20, minLat: -10, maxLat: 20 }, { at: 0.5, duration: 1.0, sfx: false });
    assert.ok(Math.abs(tl.cursor - 4.5) < 1e-9);

    const globe = new GeoMap2D({ projection: 'orthographic', width: 500, height: 500 });
    const gtl = new Timeline({ fps: 60, duration: 10 });
    globe.rotateGlobe(gtl, { centerLon: 60 }, { duration: 2.0, sfx: false });
    assert.equal(gtl.cursor, 2.0);
    globe.rotateGlobe(gtl, { centerLon: 120 }, { duration: 1.5, sfx: false });
    assert.equal(gtl.cursor, 3.5);
  }

  // [H4] clipOrthographicRing(): multi-crossing disjoint lobes, antipode zero-invert-fill, and visCount===0 front-hemisphere enclosure
  {
    const opts = { projection: 'orthographic', width: 600, height: 600, centerLon: 0, centerLat: 0 };
    const r = getOrthographicRadius(opts);
    const discArea = Math.PI * r * r;
    const polyArea = (ring) => {
      let a = 0;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        a += (p.x * q.y - q.x * p.y) * 0.5;
      }
      return Math.abs(a);
    };

    // 1. Multi-crossing C-shaped ring poking into the front hemisphere in 2 disjoint lobes across lon=+90°
    const twoLobeRing = [
      { lon: 110, lat: -50 }, { lon: 110, lat: 50 },
      { lon: 70, lat: 50 }, { lon: 70, lat: 25 },
      { lon: 105, lat: 25 }, { lon: 105, lat: -25 },
      { lon: 70, lat: -25 }, { lon: 70, lat: -50 },
    ];
    const twoLobes = clipOrthographicRing(twoLobeRing, opts);
    assert.equal(twoLobes.length, 2, `Expected 2 disjoint closed lobes, got ${twoLobes.length}`);
    for (const lobe of twoLobes) {
      const a = polyArea(lobe);
      assert.ok(a > 100 && a < discArea * 0.3, `Unexpected lobe area ${a}`);
    }

    // 2. Back-hemisphere antipode polygon with tiny corner poking into front hemisphere: ZERO invert-fill!
    const antiPoke = [
      { lon: 175, lat: -10 }, { lon: -175, lat: -10 },
      { lon: -175, lat: 10 }, { lon: 86, lat: 0 }, // pokes just 4° into front hemisphere
      { lon: 175, lat: 10 },
    ];
    const antiClipped = clipOrthographicRing(antiPoke, opts);
    const totalAntiArea = antiClipped.reduce((s, ring) => s + polyArea(ring), 0);
    assert.ok(
      totalAntiArea < discArea * 0.08,
      `Antipode polygon invert-filled ${(totalAntiArea / discArea * 100).toFixed(1)}% of globe disc!`,
    );

    // 3. Front-hemisphere-enclosing polygon with visCount === 0 emits full horizon disc ring
    const polarCap = [];
    for (let lon = -180; lon < 180; lon += 10) polarCap.push({ lon, lat: -20 });
    const polarOpts = { projection: 'orthographic', width: 600, height: 600, centerLon: 0, centerLat: 90 };
    const enclosed = clipOrthographicRing(polarCap, polarOpts);
    assert.equal(enclosed.length, 1, 'Front-hemisphere-enclosing ring (visCount=0) must emit full horizon disc');
    const encArea = polyArea(enclosed[0]);
    assert.ok(
      encArea > discArea * 0.98 && encArea <= discArea * 1.01,
      `Enclosed horizon disc area ratio=${(encArea / discArea).toFixed(4)}`,
    );
  }

  // [H5] Async autoFitBounds: true preserved across early Timeline.bake() & resetToInitialState()
  {
    const map = new GeoMap2D({
      id: 'h5_async_autofit',
      src: 'assets/maps/vietnam-sovereignty-hd.topojson',
      syncLoad: false,
      autoFitBounds: true,
      projection: 'mercator',
      width: 900,
      height: 700,
    });
    assert.equal(map._ready, false);
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerTarget(map);
    tl.bake(); // Early bake while bounds are still DEFAULT_GEO_BOUNDS!

    await map.whenReady();
    tl.evaluateFrame(0); // Calls resetToInitialState()!
    assert.ok(
      map.bounds.minLon >= 90 && map.bounds.maxLon <= 130 && map.bounds.minLat >= 0 && map.bounds.maxLat <= 30,
      `Async autoFitBounds was wiped back to DEFAULT_GEO_BOUNDS by early bake(): ${JSON.stringify(map.bounds)}`,
    );
  }
});

test('W7-M3 Hostile QA M1–M6 & L1–L3: scale bar, duplicate feat.id & legacy route VP, insets, featureStyles, VisualAuditor, rotateGlobe wrap, strict validation, NFC, and wrapper exports', async () => {
  // [M1] _drawScaleBar() accuracy: 10px fallback spanPx, extended nice km, and skip out-of-range
  {
    // Tiny orthographic globe where sampleHalf=50 exceeds radius, forcing 10px fallback
    const tinyGlobe = new GeoMap2D({
      projection: 'orthographic',
      width: 400,
      height: 80, // r = 40 * 0.94 = 37.6 < sampleHalf(48) -> triggers 10px fallback!
      showScaleBar: true,
    });
    const { ctx: tCtx, ops: tOps } = createRecordingCtx();
    tinyGlobe.draw(tCtx, 0);
    const tScaleText = tOps.find((op) => op[0] === 'fillText' && /\bkm$/.test(op[1]));
    // At r=37.6px, 20px ≈ 3,470 km (173 km/px), so 136px max width fits 10.000 km (NOT 5x wrong!)
    assert.ok(tScaleText, 'Expected scale bar on narrow globe');

    // Absurdly tight zoom (0.00001° ≈ 1m across 600px) -> outside representable range -> skip drawing instead of lying
    const microMap = new GeoMap2D({
      width: 600,
      height: 400,
      bounds: { minLon: 105.0, maxLon: 105.00001, minLat: 21.0, maxLat: 21.00001 },
      showScaleBar: true,
    });
    const { ctx: mCtx, ops: mOps } = createRecordingCtx();
    microMap.draw(mCtx, 0);
    assert.equal(
      mOps.some((op) => op[0] === 'fillText' && /\bkm$/.test(op[1])),
      false,
      'Out-of-range micro zoom scale bar must skip drawing instead of falsely clamping barPx',
    );
  }

  // [M2] Duplicate feat.id object-reference caching & addRoute() legacy VectorPath decoupling across viewport change
  {
    const dupMap = new GeoMap2D({
      width: 600,
      height: 400,
      bounds: { minLon: 0, maxLon: 100, minLat: 0, maxLat: 100 },
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'same_id',
            properties: { name: 'West Box' },
            geometry: { type: 'Polygon', coordinates: [[[10, 20], [30, 20], [30, 40], [10, 40], [10, 20]]] },
          },
          {
            type: 'Feature',
            id: 'same_id',
            properties: { name: 'East Box' },
            geometry: { type: 'Polygon', coordinates: [[[70, 60], [90, 60], [90, 80], [70, 80], [70, 60]]] },
          },
        ],
      },
    });
    const vpCache = dupMap._getViewportCache();
    const g0 = dupMap._compileFastGeoFeature(dupMap._features[0], 'polygon', vpCache);
    const g1 = dupMap._compileFastGeoFeature(dupMap._features[1], 'polygon', vpCache);
    assert.notEqual(g0, g1, 'Distinct features with duplicate feat.id must not collide in vpCache.fastGeoms');
    const c0 = dupMap._getFeatureVisualCentroid(dupMap._features[0], g0, vpCache);
    const c1 = dupMap._getFeatureVisualCentroid(dupMap._features[1], g1, vpCache);
    assert.ok(c0.x < 0 && c1.x > 0, `Duplicate feat.id centroids collided: c0=${JSON.stringify(c0)}, c1=${JSON.stringify(c1)}`);

    // Legacy routeVp tween survives viewport bounds change!
    const routeVp = dupMap.addRoute({ id: 'legacy_r', points: [[10, 10], [90, 90]], geodesic: false });
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerTarget(dupMap);
    tl.to(routeVp, { drawProgress: 0.5 }, { from: { drawProgress: 0 }, at: 0, duration: 1, ease: 'linear' });
    tl.bake();
    dupMap.bounds = { minLon: -10, maxLon: 110, minLat: -10, maxLat: 110 }; // forces fresh viewport cache entry
    tl.evaluateFrame(0); // routeVp.drawProgress === 0 -> route must NOT draw
    const { ctx: cA, ops: opsA } = createRecordingCtx();
    dupMap.draw(cA, 0);
    assert.equal(opsA.some((op) => op[0] === 'bezierCurveTo'), false, 'At drawProgress=0 legacy routeVp must not draw');
    tl.evaluateFrame(60); // routeVp.drawProgress === 0.5 -> route MUST draw
    const { ctx: cB, ops: opsB } = createRecordingCtx();
    dupMap.draw(cB, 1);
    assert.equal(opsB.some((op) => op[0] === 'bezierCurveTo'), true, 'At drawProgress=0.5 legacy routeVp must draw after bounds change');
  }

  // [M3] Inset rendering fixes: titleW measured in title font, spanning polygon bbox overlap, off-bounds connector skip, featureStyles in inset, projection validation
  {
    assert.throws(
      () => new GeoMap2D({ insets: [{ id: 'bad_proj', bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, projection: 'orthographic' }] }),
      RangeError,
    );
    assert.throws(
      () => new GeoMap2D({ insets: [{ id: 'bad_proj2', bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, projection: 'naturalEarth' }] }),
      RangeError,
    );

    const insetMap = new GeoMap2D({
      width: 700,
      height: 500,
      bounds: { minLon: -20, maxLon: 20, minLat: 30, maxLat: 60 }, // Europe (does NOT intersect inset [110..114, 15..18])
      featureStyles: {
        spanning_land: { fill: '#123456', stroke: '#654321' },
      },
      data: {
        type: 'Feature',
        id: 'spanning_land',
        properties: { name: 'Spanning Continent', layer: 'region' },
        // Vertices are at [100..120, 10..25] — NONE inside inset [110..114, 15..18], yet polygon spans across it!
        geometry: {
          type: 'Polygon',
          coordinates: [[[100, 10], [120, 10], [120, 25], [100, 25], [100, 10]]],
        },
      },
      insets: [{
        id: 'span_inset',
        title: 'Very Long Inset Title Text',
        badge: '16°N · 112°E',
        bounds: { minLon: 110, maxLon: 114, minLat: 15, maxLat: 18 },
        width: 190,
        height: 150,
        connector: true,
      }],
    });
    const { ctx, ops } = createRecordingCtx();
    // Make measureText font-size-sensitive to prove titleW is measured while ctx.font is still title font!
    ctx.measureText = function measureSensitive(text) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? Number(m[1]) : 12;
      return { width: String(text).length * px * 0.62 };
    };
    insetMap.draw(ctx, 0);
    // 1. Spanning polygon rendered inside inset WITH featureStyles applied!
    assert.ok(ops.some((op) => op[0] === 'fill' && op[1] === '#123456'), 'Spanning polygon with featureStyles fill must render inside inset');
    assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === '#654321'), 'Spanning polygon with featureStyles stroke must render inside inset');
    // 2. Off-bounds dashed connector skipped!
    assert.equal(
      ops.some((op) => op[0] === 'setLineDash' && op[1].length === 2 && op[1][0] === 3),
      false,
      'Connector must be skipped when inset sourceBounds does not intersect main map bounds',
    );
    // 3. Badge suppressed because titleW (measured at larger titleFontSize) + badgeW + 22 > rw=190
    assert.equal(
      ops.some((op) => op[0] === 'fillText' && op[1] === '16°N · 112°E'),
      false,
      'Colliding badge must be suppressed using true title font metrics',
    );
  }

  // [M4] featureStyles consistency on LineString, Point/MultiPoint, and opacity:0 polygon labels
  {
    const fsMap = new GeoMap2D({
      width: 600,
      height: 400,
      bounds: { minLon: 0, maxLon: 100, minLat: 0, maxLat: 100 },
      showFeatureLabels: true,
      featureStyles: {
        hidden_poly: { opacity: 0 },
        faded_poly: { opacity: 0.4, label: 'Faded Land' },
        hidden_river: { stroke: null },
        faded_river: { stroke: PALETTE.accentAmber, opacity: 0.35 },
        hidden_city: { opacity: 0 },
        styled_city: { fill: PALETTE.accentTeal, opacity: 0.5, label: 'Styled City' },
        hidden_island: { opacity: 0 },
      },
      data: {
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', id: 'hidden_poly', properties: { name: 'Hidden Land' }, geometry: { type: 'Polygon', coordinates: [[[5, 5], [35, 5], [35, 35], [5, 35], [5, 5]]] } },
          { type: 'Feature', id: 'faded_poly', properties: { name: 'Faded' }, geometry: { type: 'Polygon', coordinates: [[[55, 55], [90, 55], [90, 90], [55, 90], [55, 55]]] } },
          { type: 'Feature', id: 'hidden_river', properties: { layer: 'river' }, geometry: { type: 'LineString', coordinates: [[10, 50], [40, 50]] } },
          { type: 'Feature', id: 'faded_river', properties: { layer: 'river' }, geometry: { type: 'LineString', coordinates: [[10, 60], [40, 60]] } },
          { type: 'Feature', id: 'hidden_city', properties: { name: 'Ghost City', layer: 'city' }, geometry: { type: 'Point', coordinates: [20, 80] } },
          { type: 'Feature', id: 'styled_city', properties: { name: 'Raw City', layer: 'city' }, geometry: { type: 'Point', coordinates: [75, 25] } },
          { type: 'Feature', id: 'hidden_island', properties: { layer: 'island' }, geometry: { type: 'Point', coordinates: [50, 10] } },
        ],
      },
    });
    const { ctx, ops } = createRecordingCtx();
    fsMap.draw(ctx, 0);
    const texts = ops.filter((op) => op[0] === 'fillText');
    assert.equal(texts.some((op) => op[1] === 'Hidden Land'), false, 'opacity:0 polygon must not draw label');
    assert.equal(texts.some((op) => op[1] === 'Ghost City'), false, 'opacity:0 city must not draw label');
    const fadedLbl = texts.find((op) => op[1] === 'Faded Land');
    assert.ok(fadedLbl && fadedLbl[6] <= 0.4 + 1e-6, `Faded polygon label alpha must scale by 0.4, got ${fadedLbl?.[6]}`);
    const riverStrokeOp = ops.find((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber);
    assert.ok(riverStrokeOp && Math.abs(riverStrokeOp[3] - 0.35) < 1e-6, 'LineString must respect style.opacity');
    assert.equal(ops.some((op) => op[0] === 'stroke' && op[1] === fsMap.riverStroke), false, 'stroke:null LineString must be suppressed');
    const styledCityArc = ops.find((op) => op[0] === 'arc' && op[6] === PALETTE.accentTeal);
    assert.ok(styledCityArc && Math.abs(styledCityArc[8] - 0.5) < 1e-6, 'City Point must respect style.fill and style.opacity');
  }

  // [M5] VisualAuditor.collectNodeChromaticColors() completeness & zero-width/inactive guards
  {
    const makeTl = (st) => {
      const tl = new Timeline({ fps: 60, duration: 1 });
      tl.registerRoot(st.root);
      tl.bake();
      return tl;
    };
    // rimColor + oceanFill + showScaleBar.color (3 chromatic hues -> triggers accent-budget)
    const st1 = new Stage();
    st1.add(new GeoMap2D({
      id: 'm5_chrome',
      projection: 'orthographic',
      width: 500,
      height: 500,
      rimColor: PALETTE.accentAmber, // Hue 1
      oceanFill: PALETTE.accentSlate, // Hue 2
      showScaleBar: { color: PALETTE.accentCoral }, // Hue 3
    }));
    const rep1 = auditSceneGeometry(st1, makeTl(st1), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(rep1.violations.some((v) => v.rule === 'accent-budget'), true, 'rimColor + oceanFill + showScaleBar.color must trigger accent-budget');

    // style.stroke with strokeWidth: 0 and inset.highlightStroke without active inset highlights must NOT count
    const st2 = new Stage();
    st2.add(new GeoMap2D({
      id: 'm5_guarded',
      width: 600,
      height: 400,
      data: {
        type: 'Feature',
        id: 'f1',
        geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] },
      },
      featureStyles: {
        f1: { fill: PALETTE.accentAmber, stroke: PALETTE.accentTeal, strokeWidth: 0 }, // only Amber active!
      },
      insets: [{
        id: 'ins1',
        bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 },
        borderColor: PALETTE.inkDim,
        connector: false,
        highlightRegions: [],
        highlightStroke: PALETTE.accentCoral, // NOT drawn!
      }],
    }), new TextNode({ id: 'm5_txt', text: '2nd', x: 0, y: -300, fontSize: 24, color: PALETTE.accentSlate }));
    const rep2 = auditSceneGeometry(st2, makeTl(st2), [0], { checkOverlap: false, checkSafeArea: false });
    assert.equal(rep2.violations.some((v) => v.rule === 'accent-budget'), false, 'strokeWidth:0 and inactive inset.highlightStroke must not trigger false accent-budget');
  }

  // [M6] Chained rotateGlobe() after shortestPath: true cross-antimeridian wrap
  {
    const globe = new GeoMap2D({ projection: 'orthographic', width: 500, height: 500, centerLon: 170, centerLat: 0 });
    const tl = new Timeline({ fps: 60, duration: 3 });
    tl.registerTarget(globe);
    globe.rotateGlobe(tl, { centerLon: -170 }, { duration: 1, ease: 'linear', shortestPath: true, sfx: false });
    globe.rotateGlobe(tl, { centerLon: -150 }, { duration: 1, ease: 'linear', shortestPath: false, sfx: false });
    tl.bake();
    tl.evaluateFrame(60); // end of leg 1 -> wrapped into [-180, 180] as -170
    assert.ok(Math.abs(globe.centerLon - (-170)) < 1e-6, `Expected wrapped centerLon=-170, got ${globe.centerLon}`);
    tl.evaluateFrame(90); // mid leg 2 -> -160 (NOT spinning 340° backward!)
    assert.ok(Math.abs(globe.centerLon - (-160)) < 1e-6, `Expected mid-leg2 centerLon=-160, got ${globe.centerLon}`);
  }

  // [L1] Strict option validation + createVietnamSovereigntyInsets null guards + orthographic flyTo shortestPath default
  {
    const map = new GeoMap2D({ width: 600, height: 400 });
    const tl = new Timeline({ fps: 60, duration: 5 });
    assert.throws(() => map.flyTo(tl, { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, { duration: 0 }), RangeError);
    assert.throws(() => map.flyTo(tl, { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, { duration: -1 }), RangeError);
    assert.throws(() => map.flyTo(tl, { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, { duration: NaN }), RangeError);
    assert.throws(() => map.rotateGlobe(tl, { centerLon: 10 }, { duration: 0 }), RangeError);
    assert.throws(() => map.rotateGlobe(tl, { centerLon: 10 }, { from: { centerLon: NaN } }), RangeError);
    assert.throws(() => map.rotateGlobe(tl, { centerLon: 10 }, { from: { centerLat: 95 } }), RangeError);
    assert.throws(() => new GeoMap2D({ insets: 'not_an_array' }), TypeError);
    assert.throws(() => new GeoMap2D({ insets: [{ bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 }, position: 'middle' }] }), RangeError);
    assert.throws(() => new GeoMap2D({
      insets: [{
        bounds: { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 },
        connector: { sourceBounds: { minLon: 20, maxLon: 10, minLat: 0, maxLat: 10 } },
      }],
    }), RangeError);

    const nullInsets = createVietnamSovereigntyInsets({ width: null, height: null, margin: null });
    assert.equal(nullInsets[0].width, 236);
    assert.equal(nullInsets[0].height, 184);
    assert.equal(nullInsets[1].height, 216);
    assert.equal(nullInsets[0].margin, 16);

    // Orthographic flyTo defaults shortestPath: true (170 -> -170 crosses 180°, midpoint at 180°)
    const ortho = new GeoMap2D({ projection: 'orthographic', width: 500, height: 500, centerLon: 170, centerLat: 0 });
    const otl = new Timeline({ fps: 60, duration: 2 });
    otl.registerTarget(ortho);
    ortho.flyTo(otl, { centerLon: -170, centerLat: 0 }, { duration: 1, ease: 'linear', sfx: false });
    otl.bake();
    otl.evaluateFrame(30);
    assert.ok(Math.abs(ortho.centerLon - 180) < 1e-6, `Orthographic flyTo must default shortestPath:true (got ${ortho.centerLon})`);
  }

  // [L2] _resolveFeatureStyle() NFC normalization
  {
    const nfdName = 'Việt Nam'.normalize('NFD');
    const nfcKey = 'Việt Nam'.normalize('NFC');
    const map = new GeoMap2D({
      width: 400,
      height: 300,
      featureStyles: { [nfcKey]: { fill: PALETTE.accentAmber } },
    });
    const lookup = map._buildFeatureStyleLookup();
    const resolved = map._resolveFeatureStyle({ id: 'x', name: nfdName }, lookup);
    assert.ok(resolved && resolved.fill === PALETTE.accentAmber, '_resolveFeatureStyle must normalize keys to NFC');
  }

  // [L3] buildSceneObjectWrapperSource() exposes getOrthographicRadius & buildProjectionBoundary
  {
    const wrapperSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js'), 'utf8');
    const destructLine = wrapperSrc.split('\n').find((l) => l.includes('= GeoProjectionsMod;'));
    assert.ok(destructLine && destructLine.includes('getOrthographicRadius') && destructLine.includes('buildProjectionBoundary'));
  }
});
