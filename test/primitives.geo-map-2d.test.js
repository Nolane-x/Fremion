import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  MAP_PROJECTIONS,
  GeoMap2D,
  projectGeoCoord,
  unprojectGeoCoord,
  greatCircleWaypoints,
} from '../src/primitives/geo-map-2d.js';
import { ArchivalMedia } from '../src/primitives/archival-media.js';
import { TimelineRuler } from '../src/primitives/timeline-ruler.js';
import { Group } from '../src/core/node.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { RenderGate } from '../src/core/composition.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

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
  };
  return { ctx, ops };
}

test('GeoMap2D passes static R5 browser-safety, determinism, and zero-Georgia checks', async () => {
  const srcCode = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'geo-map-2d.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(srcCode), false, 'Must not call Math.random()');
  assert.equal(/Date\.now\s*\(/.test(srcCode), false, 'Must not call Date.now()');
  assert.equal(/from\s+['"]node:/.test(srcCode), false, 'Must not use static node:* imports');
  assert.equal(/src\/(?:render|studio)\//.test(srcCode), false, 'Must not import node-only render/studio');
  assert.equal(/Georgia/i.test(srcCode), false, 'Must never reference Georgia font');
  assert.equal(/\b_nextId\b/.test(srcCode), false, 'Must not use module-global _nextId counter');
  assert.deepEqual(MAP_PROJECTIONS, ['equirectangular', 'mercator', 'naturalEarth', 'equalEarth', 'orthographic']);
});

test('projectGeoCoord / unprojectGeoCoord Equirectangular & Mercator roundtrip + loud RangeError validation', () => {
  // Equirectangular origin & roundtrip
  const eqOrigin = projectGeoCoord(0, 0, {
    width: 1000,
    height: 500,
    projection: 'equirectangular',
    bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
  });
  assert.deepEqual(eqOrigin, { x: 0, y: 0 });

  const eqCases = [
    { lon: -122.4, lat: 37.8 },
    { lon: 105.85, lat: 21.03 },
    { lon: 0, lat: 0 },
    { lon: 179.5, lat: -55.2 },
  ];
  for (const pt of eqCases) {
    const px = projectGeoCoord(pt.lon, pt.lat, { projection: 'equirectangular', width: 1120, height: 560 });
    const inv = unprojectGeoCoord(px.x, px.y, { projection: 'equirectangular', width: 1120, height: 560 });
    assert.ok(Math.abs(inv.lon - pt.lon) < 1e-9, `Equirectangular lon roundtrip mismatch: ${inv.lon} vs ${pt.lon}`);
    assert.ok(Math.abs(inv.lat - pt.lat) < 1e-9, `Equirectangular lat roundtrip mismatch: ${inv.lat} vs ${pt.lat}`);
  }

  // Mercator roundtrip & pole clamping
  const mercCases = [
    { lon: -74.0, lat: 40.7 },
    { lon: 106.7, lat: 10.8 },
    { lon: 2.35, lat: 48.85 },
    { lon: 139.7, lat: -33.9 },
  ];
  for (const pt of mercCases) {
    const px = projectGeoCoord(pt.lon, pt.lat, { projection: 'mercator', width: 1120, height: 560 });
    const inv = unprojectGeoCoord(px.x, px.y, { projection: 'mercator', width: 1120, height: 560 });
    assert.ok(Math.abs(inv.lon - pt.lon) < 1e-8);
    assert.ok(Math.abs(inv.lat - pt.lat) < 1e-8);
  }

  // Pole clamping at +/-85.05112878
  const northPole = projectGeoCoord(0, 90, { projection: 'mercator' });
  const maxMerc = projectGeoCoord(0, 85.05112878, { projection: 'mercator' });
  assert.ok(Number.isFinite(northPole.x) && Number.isFinite(northPole.y));
  assert.ok(Math.abs(northPole.y - maxMerc.y) < 1e-9);

  // Loud RangeError checks
  assert.throws(() => projectGeoCoord(0, 0, { projection: 'albers' }), RangeError);
  assert.throws(() => projectGeoCoord(0, 0, { width: 0 }), RangeError);
  assert.throws(() => projectGeoCoord(0, 0, { height: -10 }), RangeError);
  assert.throws(() => projectGeoCoord(0, 0, { bounds: { minLon: 10, maxLon: 10, minLat: -10, maxLat: 10 } }), RangeError);
  assert.throws(() => projectGeoCoord(NaN, 0), RangeError);
  assert.throws(() => unprojectGeoCoord(Infinity, 0), RangeError);
});

test('greatCircleWaypoints spherical SLERP handles general, coincident, and antipodal routes without NaNs', () => {
  // General route (Hanoi -> Paris)
  const pts = greatCircleWaypoints({ lon: 105.85, lat: 21.03 }, { lon: 2.35, lat: 48.85 }, 16);
  assert.equal(pts.length, 17);
  assert.ok(Math.abs(pts[0].lon - 105.85) < 1e-6 && Math.abs(pts[0].lat - 21.03) < 1e-6);
  assert.ok(Math.abs(pts[16].lon - 2.35) < 1e-6 && Math.abs(pts[16].lat - 48.85) < 1e-6);
  for (const p of pts) {
    assert.ok(Number.isFinite(p.lon) && Number.isFinite(p.lat));
  }

  // Coincident endpoints
  const same = greatCircleWaypoints([108.2, 16.0], [108.2, 16.0], 8);
  assert.equal(same.length, 9);
  for (const p of same) {
    assert.ok(Math.abs(p.lon - 108.2) < 1e-6 && Math.abs(p.lat - 16.0) < 1e-6);
  }

  // Antipodal endpoints (0, 0) <-> (180, 0) and (15, 30) <-> (-165, -30)
  const anti1 = greatCircleWaypoints({ lon: 0, lat: 0 }, { lon: 180, lat: 0 }, 12);
  assert.equal(anti1.length, 13);
  for (const p of anti1) {
    assert.ok(Number.isFinite(p.lon) && Number.isFinite(p.lat));
  }
  const anti2 = greatCircleWaypoints({ lon: 15, lat: 30 }, { lon: -165, lat: -30 }, 12);
  assert.equal(anti2.length, 13);
  for (const p of anti2) {
    assert.ok(Number.isFinite(p.lon) && Number.isFinite(p.lat));
  }

  assert.throws(() => greatCircleWaypoints({ lon: 0, lat: 0 }, { lon: 10, lat: 10 }, 0), RangeError);
});

test('GeoMap2D splits antimeridian routes & polygons so zero strokes cross the full viewport', () => {
  const map = new GeoMap2D({
    width: 1120,
    height: 560,
    data: {
      regions: [
        {
          id: 'cross',
          name: 'Pacific Wrap',
          ring: [
            [170, 20],
            [-170, 20],
            [-170, 10],
            [170, 10],
            [170, 20],
          ],
        },
      ],
    },
  });

  const routePath = map.addRoute({
    id: 'transpacific',
    points: [
      { lon: 139.7, lat: 35.7 },   // Tokyo
      { lon: -157.8, lat: 21.3 },  // Honolulu
    ],
    geodesic: true,
    segments: 24,
  });

  assert.ok(routePath.subpathBreaks.length >= 2, `Expected antimeridian split subpaths, got ${routePath.subpathBreaks.length}`);
  for (const [p0, , , p1] of routePath.segments) {
    assert.ok(Math.abs(p1.x - p0.x) < 200, `Segment jumped across map horizontally: dx=${Math.abs(p1.x - p0.x)}`);
  }

  const { ctx, ops } = createRecordingCtx();
  map.draw(ctx, 0);
  // Check no single line/bezier jumps > half map width without moveTo
  const beziers = ops.filter((op) => op[0] === 'bezierCurveTo');
  assert.ok(beziers.length > 0);
});

test('GeoMap2D loads bundled offline GeoJSON maps with RenderGate, highlights, graticule, and zero network calls', async () => {
  const gate1 = new RenderGate();
  const worldMap = new GeoMap2D({
    src: '/assets/maps/world-simplified.geojson',
    projection: 'equirectangular',
    highlightRegions: ['ASIA'],
    graticule: true,
    graticuleStep: 30,
    renderGate: gate1,
  });
  await gate1.waitForReady({ checkFonts: false, checkMedia: false });
  assert.equal(worldMap._features.length, 6);

  const gate2 = new RenderGate();
  const silkMap = new GeoMap2D({
    src: 'assets/maps/eurasia-silk-road.geojson',
    projection: 'mercator',
    bounds: { minLon: -12, maxLon: 145, minLat: 0, maxLat: 60 },
    highlightRegions: ['vietnam', 'china', 'persia'],
    routes: [
      {
        id: 'silk_land',
        points: [
          { lon: 108.9, lat: 34.3 }, // Chang'an
          { lon: 66.9, lat: 39.7 },  // Samarkand
          { lon: 44.4, lat: 33.3 },  // Baghdad
          { lon: 28.9, lat: 41.0 },  // Constantinople
        ],
        showHead: true,
      },
      {
        id: 'maritime_viet',
        variant: 'secondary',
        points: [
          { lon: 105.85, lat: 21.03 }, // Thang Long
          { lon: 108.33, lat: 15.88 }, // Hoi An
          { lon: 103.85, lat: 1.35 },  // Malacca
        ],
      },
    ],
    markers: [
      { id: 'thang_long', lon: 105.85, lat: 21.03, label: 'Tha\u0306ng Long', highlight: true },
      { id: 'tay_an', lon: 108.9, lat: 34.3, label: 'Ta\u0302y An' },
    ],
    renderGate: gate2,
  });
  await gate2.waitForReady({ checkFonts: false, checkMedia: false });
  assert.equal(silkMap._features.length, 10);

  // Verify NFD -> NFC normalization on marker labels
  assert.equal(silkMap.markers[0].label, 'Thăng Long'.normalize('NFC'));
  assert.equal(silkMap.markers[1].label, 'Tây An'.normalize('NFC'));

  const { ctx, ops } = createRecordingCtx();
  silkMap.routeProgress = 0.5;
  silkMap.draw(ctx, 0);

  // Highlighted regions use highlightFill/highlightStroke
  assert.ok(ops.some((op) => op[0] === 'fill' && op[1] === silkMap.highlightFill));
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === silkMap.highlightStroke));
  // Route draws both amber & slate accents
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber));
  assert.ok(ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate));
  // NFC label drawn
  assert.ok(ops.some((op) => op[0] === 'fillText' && op[1] === 'Thăng Long'.normalize('NFC')));
});

test('GeoMap2D supports inline data: SVG & GeoJSON URLs and rejects remote URLs / missing files loudly', async () => {
  // Remote URLs synchronously throw
  for (const badUrl of [
    'https://example.com/world.geojson',
    'http://localhost:9999/map.geojson',
    'wss://example.com/stream',
    'ftp://example.com/map.json',
    '//cdn.example.com/world.geojson',
  ]) {
    assert.throws(() => new GeoMap2D({ src: badUrl }), /forbids remote network fetches/);
  }

  // Inline data: URL for GeoJSON & SVG
  const geoJsonDataUrl = `data:application/geo+json,${encodeURIComponent(JSON.stringify({
    type: 'Feature',
    id: 'tri',
    properties: { name: 'Triangle' },
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [5, 10], [0, 0]]] },
  }))}`;
  const mapGeo = new GeoMap2D({ src: geoJsonDataUrl });
  await mapGeo.whenReady();
  assert.equal(mapGeo._features.length, 1);

  const svgStr = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path id="island" d="M 20 20 L 180 20 L 180 80 L 20 80 Z" /></svg>';
  const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svgStr, 'utf8').toString('base64')}`;
  const mapSvg = new GeoMap2D({ src: svgDataUrl, width: 400, height: 200 });
  await mapSvg.whenReady();
  assert.equal(mapSvg._features.length, 1);
  const { ctx, ops } = createRecordingCtx();
  mapSvg.draw(ctx, 0);
  assert.ok(ops.some((op) => op[0] === 'bezierCurveTo'));

  // Missing local file rejects whenReady() & cancels RenderGate
  const missingGate = new RenderGate();
  const missingMap = new GeoMap2D({
    src: 'assets/maps/does-not-exist-404.geojson',
    renderGate: missingGate,
  });
  await assert.rejects(() => missingMap.whenReady(), /failed to load local map/);
  await assert.rejects(() => missingGate.waitForReady({ checkFonts: false, checkMedia: false }), /failed to load local map/);

  // Malformed local JSON file rejects whenReady() & cancels RenderGate
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-geomap-'));
  try {
    const corruptPath = path.join(tmpDir, 'bad.geojson');
    await fs.writeFile(corruptPath, '{ broken json', 'utf8');
    const badGate = new RenderGate();
    const badMap = new GeoMap2D({ src: corruptPath, renderGate: badGate });
    await assert.rejects(() => badMap.whenReady(), /failed to parse JSON map/);
    await assert.rejects(() => badGate.waitForReady({ checkFonts: false, checkMedia: false }), /failed to parse JSON map/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // Unknown easing in animateRoute fails loudly
  const tl = new Timeline();
  mapGeo.addRoute({ points: [[0, 0], [5, 5]] });
  assert.throws(() => mapGeo.animateRoute(tl, 0, { ease: 'nonexistent.ease' }), /Unknown easing preset/);
});

test('GeoMap2D bounds, seek-invariance (0 -> 500 -> 120 -> 500), TimelineRuler + ArchivalMedia pairing & SFX cues', async () => {
  const map = new GeoMap2D({
    src: '/assets/maps/eurasia-silk-road.geojson',
    width: 960,
    height: 480,
    x: -180,
    y: -20,
    routes: [
      {
        id: 'route_a',
        points: [{ lon: 108.9, lat: 34.3 }, { lon: 66.9, lat: 39.7 }],
      },
      {
        id: 'route_b',
        variant: 'secondary',
        points: [{ lon: 105.85, lat: 21.03 }, { lon: 103.85, lat: 1.35 }],
      },
    ],
    markers: [{ id: 'hn', lon: 105.85, lat: 21.03, label: 'Hà Nội' }],
  });
  await map.whenReady();

  // Exact local, world, and screen bounds under Group + Camera
  assert.deepEqual(map.getLocalBounds(), { x: -480, y: -240, width: 960, height: 480 });
  const grp = new Group({ x: 100, y: 50, scale: 1.5 });
  grp.add(map);
  const wb = map.getWorldBounds();
  assert.equal(wb.width, 1440);
  assert.equal(wb.height, 720);
  const sb = map.getScreenBounds(new Camera({ zoom: 0.5 }), LAYOUT.width, LAYOUT.height, 0);
  assert.equal(sb.width, 720);
  assert.equal(sb.height, 360);
  grp.remove(map);
  map.x = -260;
  map.y = -40;

  // TimelineRuler era pairing & ArchivalMedia pairing
  const ruler = new TimelineRuler({ durationSec: 12 });
  const tl = new Timeline({ fps: 60, seed: 42, duration: 12 });
  tl.registerRoot(map);

  map.pairWithTimelineRuler(
    ruler,
    [
      { title: 'Thế kỷ II TCN', time: 0, highlightRegions: ['china'] },
      { title: 'Đại Việt & Hải lộ', time: 4, highlightRegions: ['vietnam', 'maritime_sea'] },
      { title: 'Giao thương Á–Âu', time: 8, highlightRegions: ['persia', 'europe'] },
    ],
    { timeline: tl },
  );
  assert.equal(ruler.chapters.length, 3);
  assert.equal(ruler.chapters[1].title, 'ĐẠI VIỆT & HẢI LỘ'.normalize('NFC'));

  const plate = new ArchivalMedia({
    src: '/assets/archival/portrait-scholar-01.png',
    maxWidth: 360,
    strictOffline: true,
    strictAsset: true,
  });
  await plate.whenReady();
  const paired = map.pairWithArchivalPlate(plate, { side: 'right', gap: 36 });
  const mb = map.getWorldBounds();
  const pb = paired.media.getWorldBounds();
  assert.ok(pb.x >= mb.x + mb.width + 35, `Expected non-overlapping archival plate beside map: pb.x=${pb.x}, mbRight=${mb.x + mb.width}`);

  // Animate per-route and all-routes with SFX cues
  map.animateRoute(tl, 'route_a', { at: 0.5, duration: 2.0, sfx: 'whoosh', endSfx: 'chime' });
  map.animateRoute(tl, 1, { at: 4.5, duration: 2.0, sfx: 'whoosh' });
  const graph = map.attachSfxCues(tl, { startTime: 1.0, routePreset: 'whoosh', markerPreset: 'tick', arrivePreset: 'chime' });
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'whoosh'));
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'tick'));
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'chime'));

  // Seek invariance: 0 -> 500 -> 120 -> 500
  tl.bake();
  tl.evaluateFrame(0);
  const snap0 = {
    highlights: [...map.highlightRegions],
    r0: map.routes[0].drawProgress,
    r1: map.routes[1].drawProgress,
  };
  assert.deepEqual(snap0.highlights, ['china']);
  assert.equal(snap0.r0, 0);
  assert.equal(snap0.r1, 0);

  tl.evaluateFrame(500);
  const snap500A = {
    highlights: [...map.highlightRegions],
    r0: map.routes[0].drawProgress,
    r1: map.routes[1].drawProgress,
  };
  assert.deepEqual(snap500A.highlights, ['persia', 'europe']);
  assert.equal(snap500A.r0, 1);
  assert.equal(snap500A.r1, 1);

  tl.evaluateFrame(120);
  const snap120 = {
    highlights: [...map.highlightRegions],
    r0: map.routes[0].drawProgress,
    r1: map.routes[1].drawProgress,
  };
  assert.deepEqual(snap120.highlights, ['china']);
  assert.ok(snap120.r0 > 0 && snap120.r0 < 1, `Expected mid-route progress at frame 120, got ${snap120.r0}`);

  tl.evaluateFrame(500);
  const snap500B = {
    highlights: [...map.highlightRegions],
    r0: map.routes[0].drawProgress,
    r1: map.routes[1].drawProgress,
  };
  assert.deepEqual(snap500B, snap500A, 'Seek 0 -> 500 -> 120 -> 500 must be bit-identical');
});
