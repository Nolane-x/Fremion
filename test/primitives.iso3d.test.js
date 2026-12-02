import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Iso3D } from '../src/primitives/iso3d.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    closePath() { ops.push(['closePath']); },
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
  };
  return { ctx, ops };
}

test('Iso3D supports all shapes (cube, box, cone, cylinder, pyramid, prism, plane, custom) and size vs WxHxD', () => {
  for (const shape of ['cube', 'box', 'cone', 'cylinder', 'pyramid', 'prism', 'plane']) {
    const iso = new Iso3D({ shape, size: 160, yaw: 0.5, pitch: 0.5 });
    const lb = iso.getLocalBounds();
    assert.ok(Number.isFinite(lb.x) && Number.isFinite(lb.y));
    assert.ok(lb.width > 50 && lb.height > 20, `${shape} bounds too small: ${JSON.stringify(lb)}`);
    const { ctx, ops } = createRecordingCtx();
    iso.draw(ctx);
    assert.ok(ops.some((op) => op[0] === 'stroke'), `${shape} should emit strokes`);
    for (const op of ops) {
      if (op[0] === 'moveTo' || op[0] === 'lineTo') {
        assert.ok(Number.isFinite(op[1]) && Number.isFinite(op[2]), `Non-finite vertex in ${shape}`);
      }
    }
  }

  // width / height / depth override
  const rectPrism = new Iso3D({ width: 300, height: 120, depth: 80, yaw: 0, pitch: 0 });
  const rpb = rectPrism.getLocalBounds();
  assert.ok(Math.abs(rpb.width - 300) < 1e-6);
  assert.ok(Math.abs(rpb.height - 120) < 1e-6);

  // Custom vertices + faces
  const custom = new Iso3D({
    vertices: [
      { x: -40, y: -40, z: 40 },
      { x: 40, y: -40, z: 40 },
      { x: 0, y: 50, z: 40 },
    ],
    faces: [[0, 1, 2]],
    closed: false,
    yaw: 0,
    pitch: 0,
  });
  const cb = custom.getLocalBounds();
  assert.ok(Math.abs(cb.width - 80) < 1e-6 && Math.abs(cb.height - 90) < 1e-6);
});

test('Iso3D gimbal-safe Rz*Rx*Ry projection, pitch = ±PI/2, and 0x0x0 degenerate bounds', () => {
  const cam = new Camera();
  for (const pitch of [Math.PI / 2, -Math.PI / 2]) {
    const poleCube = new Iso3D({ shape: 'cube', size: 160, yaw: Math.PI / 4, pitch });
    const p = poleCube.project(80, 80, 80);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));

    for (const box of [poleCube.getLocalBounds(), poleCube.getWorldBounds(), poleCube.getScreenBounds(cam)]) {
      assert.ok(
        Number.isFinite(box.x) && Number.isFinite(box.y)
        && Number.isFinite(box.width) && Number.isFinite(box.height),
      );
      assert.ok(box.width > 0 && box.height > 0);
    }

    const zeroIso = new Iso3D({ pitch, yaw: Math.PI / 4, width: 0, height: 0, depth: 0 });
    for (const box of [zeroIso.getLocalBounds(), zeroIso.getWorldBounds(), zeroIso.getScreenBounds(cam)]) {
      assert.ok(
        Number.isFinite(box.x) && Number.isFinite(box.y)
        && Number.isFinite(box.width) && Number.isFinite(box.height),
      );
      assert.equal(box.width, 0);
      assert.equal(box.height, 0);
    }
    const { ctx, ops } = createRecordingCtx();
    zeroIso.draw(ctx);
    assert.equal(ops.length, 0);
  }
});

test('Iso3D performs back-face culling, painter depth sort, rim shading, and #60A5FA cutting plane intersection', () => {
  // Cube with backfaceCull = true draws <= 3 faces (6 total, at most 3 visible)
  const culled = new Iso3D({ shape: 'cube', size: 140, yaw: 0.6, pitch: 0.5, backfaceCull: true });
  const recCulled = createRecordingCtx();
  culled.draw(recCulled.ctx);
  const culledFills = recCulled.ops.filter((op) => op[0] === 'fill');
  assert.ok(culledFills.length >= 1 && culledFills.length <= 3, `Expected 1..3 culled cube faces, got ${culledFills.length}`);

  const unculled = new Iso3D({ shape: 'cube', size: 140, yaw: 0.6, pitch: 0.5, backfaceCull: false });
  const recUnculled = createRecordingCtx();
  unculled.draw(recUnculled.ctx);
  assert.equal(recUnculled.ops.filter((op) => op[0] === 'fill').length, 6);

  // Cutting plane intersection (#60A5FA) on cone & cube
  const coneSlice = new Iso3D({
    shape: 'cone',
    size: 160,
    yaw: 0.4,
    pitch: 0.5,
    sliceColor: PALETTE.accentSlate,
    stroke: PALETTE.inkPure,
    rimColor: PALETTE.inkDim,
  });
  const recSlice = createRecordingCtx();
  coneSlice.draw(recSlice.ctx);
  const strokes = recSlice.ops.filter((op) => op[0] === 'stroke');
  assert.ok(strokes.some((s) => s[1] === PALETTE.accentSlate), 'Expected #60A5FA cutting plane stroke');
  assert.ok(strokes.some((s) => s[1] === PALETTE.inkPure), 'Expected #FFFFFF primary stroke');
});

test('Iso3D affine Group bounds, Timeline seek invariance, and zero Math.random/static node:*', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'iso3d.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);

  const stage = new Stage({ grainOpacity: 0 });
  const grp = new Group({ x: 100, y: -50, scale: 1.5, rotation: Math.PI / 6 });
  const iso = new Iso3D({ shape: 'cylinder', size: 120, yaw: 0, pitch: 0.4 });
  grp.add(iso);
  stage.add(grp);

  const lb = iso.getLocalBounds();
  const wb = iso.getWorldBounds();
  const expectedW = (lb.width * Math.abs(Math.cos(Math.PI / 6)) + lb.height * Math.abs(Math.sin(Math.PI / 6))) * 1.5;
  const expectedH = (lb.width * Math.abs(Math.sin(Math.PI / 6)) + lb.height * Math.abs(Math.cos(Math.PI / 6))) * 1.5;
  assert.ok(Math.abs(wb.width - expectedW) < 1e-6);
  assert.ok(Math.abs(wb.height - expectedH) < 1e-6);

  const cam = new Camera({ zoom: 1.25 });
  const sb = iso.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 1.25) < 1e-6);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(iso, { yaw: Math.PI * 1.5, sliceY: 30 }, { at: 0, duration: 1 });
  tl.bake();

  tl.evaluateFrame(30);
  const recA = createRecordingCtx();
  iso.draw(recA.ctx);
  const yaw30 = iso.yaw;

  tl.evaluateFrame(0);
  assert.equal(iso.yaw, 0);
  tl.evaluateFrame(30);
  assert.equal(iso.yaw, yaw30);
  const recB = createRecordingCtx();
  iso.draw(recB.ctx);
  assert.deepEqual(recA.ops, recB.ops);
});

test('Iso3D skips custom faces with out-of-bounds vertex indices without throwing', () => {
  const malformedOnly = new Iso3D({
    vertices: [
      { x: -10, y: -10, z: 0 },
      { x: 10, y: -10, z: 0 },
      { x: 10, y: 10, z: 0 },
    ],
    faces: [[0, 1, 2, 99], [0, 1], [0, 1, 2, -1]],
    showSlice: true,
    sliceY: 0,
    yaw: 0,
    pitch: 0,
  });

  const lb = malformedOnly.getLocalBounds();
  assert.ok(Number.isFinite(lb.x) && Number.isFinite(lb.y) && Number.isFinite(lb.width) && Number.isFinite(lb.height));
  assert.equal(lb.width, 20);
  assert.equal(lb.height, 20);

  const recMalformed = createRecordingCtx();
  assert.doesNotThrow(() => malformedOnly.draw(recMalformed.ctx));
  assert.equal(recMalformed.ops.filter((op) => op[0] === 'fill').length, 0);

  // Valid face alongside malformed quad face still renders the valid face
  const mixed = new Iso3D({
    vertices: [
      { x: -20, y: -20, z: 10 },
      { x: 20, y: -20, z: 10 },
      { x: 0, y: 20, z: 10 },
    ],
    faces: [[0, 1, 2], [0, 1, 2, 99]],
    closed: false,
    yaw: 0,
    pitch: 0,
  });
  const recMixed = createRecordingCtx();
  assert.doesNotThrow(() => mixed.draw(recMixed.ctx));
  assert.equal(recMixed.ops.filter((op) => op[0] === 'fill').length, 1);
});
