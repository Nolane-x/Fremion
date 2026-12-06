import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { MultiPlaneMedia } from '../src/primitives/multi-plane-media.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { TextNode } from '../src/primitives/text-node.js';
import { RenderGate } from '../src/core/composition.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { PALETTE } from '../src/core/palette.js';
import { makePngBuffer, writeTempPng } from './e2e/lib/fixtures.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const stack = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    filter: 'none',
    save() {
      stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        filter: this.filter,
      });
      ops.push(['save']);
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(this, prev);
      ops.push(['restore']);
    },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    ellipse(cx, cy, rx, ry, rot, s, e) { ops.push(['ellipse', cx, cy, rx, ry, rot, s, e]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha, this.filter]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth]); },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      ops.push(['createRadialGradient', x0, y0, r0, x1, y1, r1, stops]);
      return { addColorStop(off, col) { stops.push([off, col]); } };
    },
  };
  return { ctx, ops };
}

test('MultiPlaneMedia obeys browser-safety invariants (zero static node:*, Math.random, Date.now, Georgia)', async () => {
  const code = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'multi-plane-media.js'), 'utf8');
  assert.equal(/from\s+['"]node:/.test(code), false);
  assert.equal(/\bMath\.random\s*\(/.test(code), false);
  assert.equal(/\bDate\.now\s*\(/.test(code), false);
  assert.equal(/\bGeorgia\b/i.test(code), false);
});

test('MultiPlaneMedia throws loud TypeError / RangeError / Error on invalid options and planes', () => {
  assert.throws(() => new MultiPlaneMedia(null), TypeError);
  assert.throws(() => new MultiPlaneMedia('bad'), TypeError);
  assert.throws(() => new MultiPlaneMedia({ width: 0 }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ height: -10 }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ parallaxStrength: NaN }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: {} }), TypeError);
  assert.throws(() => new MultiPlaneMedia({ planes: null }), TypeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [null] }), TypeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{}] }), TypeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, depth: NaN }] }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, parallaxFactor: Infinity }] }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, opacity: 1.5 }] }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, opacity: -0.1 }] }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, blurPx: -1 }] }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, mask: { type: 'star' } }] }), RangeError);
  assert.throws(() => new MultiPlaneMedia({ planes: [{ width: 100, height: 100, mask: 'rect' }] }), TypeError);
  assert.throws(
    () => new MultiPlaneMedia({
      planes: [
        { id: 'dup', width: 100, height: 100 },
        { id: 'dup', width: 100, height: 100 },
      ],
    }),
    Error,
  );
  assert.throws(
    () => new MultiPlaneMedia({
      strictOffline: true,
      planes: [{ src: 'https://example.com/remote.png' }],
    }),
    Error,
  );
});

test('MultiPlaneMedia camera-linked depth parallax, sorting, masks, blur, and safe-area clamping', () => {
  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const mpm = new MultiPlaneMedia({
    id: 'mpm_cam',
    width: 600,
    height: 400,
    parallaxStrength: 1.0,
    clipToBounds: false,
    planes: [
      { id: 'near', width: 120, height: 80, depth: -2, x: 0, y: 0, blurPx: 4, opacity: 0.85, mask: { type: 'circle', radius: 36 } },
      { id: 'far', width: 240, height: 160, depth: 2, x: 0, y: 0, mask: { type: 'ellipse', rx: 100, ry: 70 } },
      { id: 'mid', width: 160, height: 120, depth: 0, x: 0, y: 0, mask: { type: 'rect', width: 140, height: 100 } },
    ],
  });
  stage.add(mpm);

  assert.equal(mpm.isTimeDependent, false);

  stage.camera.x = 100;
  stage.camera.y = -40;
  stage.camera.zoom = 1;

  const farOffset = mpm._computePlaneParallaxOffset(mpm.getPlane('far'), stage, 0);
  const midOffset = mpm._computePlaneParallaxOffset(mpm.getPlane('mid'), stage, 0);
  const nearOffset = mpm._computePlaneParallaxOffset(mpm.getPlane('near'), stage, 0);

  // depth=2 -> parallaxFactor=0.5 -> (1 - 0.5) * 100 = +50
  assert.ok(Math.abs(farOffset.dx - 50) < 1e-9);
  assert.ok(Math.abs(farOffset.dy - (-20)) < 1e-9);
  // depth=0 -> parallaxFactor=1.0 -> 0
  assert.equal(midOffset.dx, 0);
  assert.equal(midOffset.dy, 0);
  // depth=-2 -> parallaxFactor=1.5 -> (1 - 1.5) * 100 = -50
  assert.ok(Math.abs(nearOffset.dx - (-50)) < 1e-9);
  assert.ok(Math.abs(nearOffset.dy - 20) < 1e-9);

  // Zoom inversely scales displacement
  stage.camera.zoom = 2;
  const farZoomed = mpm._computePlaneParallaxOffset(mpm.getPlane('far'), stage, 0);
  assert.ok(Math.abs(farZoomed.dx - 25) < 1e-9);

  // Back-to-front draw order (far first, mid second, near last) + masks + blur
  const { ctx, ops } = createRecordingCtx();
  mpm.draw(ctx, 0, stage);
  const translateOps = ops.filter((op) => op[0] === 'translate');
  assert.equal(translateOps.length, 3);
  assert.ok(Math.abs(translateOps[0][1] - 25) < 1e-9); // far
  assert.equal(translateOps[1][1], 0); // mid
  assert.ok(Math.abs(translateOps[2][1] - (-25)) < 1e-9); // near
  assert.ok(ops.some((op) => op[0] === 'ellipse'));
  assert.ok(ops.some((op) => op[0] === 'arc'));
  assert.ok(ops.some((op) => op[0] === 'fillRect' && op[7] === 'blur(4px)'));

  // alignPlanesToSafeArea clamps out-of-safe planes back into safe bounds
  const wide = new MultiPlaneMedia({
    id: 'mpm_safe',
    width: 1920,
    height: 1080,
    clipToBounds: false,
    planes: [
      { id: 'edge_plane', width: 200, height: 120, x: -920, y: 490, depth: 0 },
    ],
  });
  wide.alignPlanesToSafeArea({ hasTimelineRuler: true });
  const p = wide.getPlane('edge_plane');
  assert.ok(p.x - p.width * 0.5 >= -960 + 120 - 1e-6);
  assert.ok(p.y + p.height * 0.5 <= 540 - 132 + 1e-6);
});

test('MultiPlaneMedia isolates _planeNodes across captureInitialState/resetToInitialState & tracks isTimeDependent', () => {
  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const timeline = new Timeline({ fps: 60, duration: 2 });
  timeline.registerRoot(stage.root);

  const vectorCutout = new VectorPath({
    id: 'cutout_vec',
    points: [{ x: -40, y: -30 }, { x: 40, y: -30 }, { x: 40, y: 30 }, { x: -40, y: 30 }],
    closed: true,
    stroke: PALETTE.inkPure,
    strokeWidth: 2,
  });

  const mpm = new MultiPlaneMedia({
    id: 'mpm_nodes',
    width: 480,
    height: 320,
    planes: [
      { id: 'bg', width: 420, height: 280, depth: 1.5, kenBurns: true },
      { id: 'fg_cutout', node: vectorCutout, depth: -0.5, x: 10, y: -15 },
    ],
  });

  assert.equal(mpm.isTimeDependent, true);
  assert.strictEqual(mpm.getPlaneNode('fg_cutout'), vectorCutout);
  assert.strictEqual(mpm.getPlaneNode(1), vectorCutout);
  assert.strictEqual(mpm._planeNodes.get('fg_cutout'), vectorCutout);

  stage.add(mpm);
  timeline.to(vectorCutout, { x: 80, drawProgress: 0.4 }, { at: 0, duration: 1 });
  timeline.bake();

  timeline.evaluateFrame(60);
  assert.ok(Math.abs(vectorCutout.x - 80) < 1e-6);
  assert.strictEqual(mpm.getPlaneNode('fg_cutout'), vectorCutout);

  // Seek back to frame 0: _planeNodes must not be clobbered, and detached node resets cleanly
  timeline.evaluateFrame(0);
  assert.strictEqual(mpm.getPlaneNode('fg_cutout'), vectorCutout);
  assert.ok(Math.abs(vectorCutout.x) < 1e-6);
  assert.ok(Math.abs(vectorCutout.drawProgress - 1) < 1e-6);

  // auditSubBounds returns world-space bounds for every visible plane
  const subBounds = mpm.getAuditSubBounds(0);
  assert.equal(subBounds.length, 2);
  assert.equal(subBounds[0].kind, 'media-plane');
  assert.equal(subBounds[1].id, 'mpm_nodes_fg_cutout');

  // Regression: stage-constructed detached _planeNodes ({ stage }) must still snapshot & reset cleanly
  const stage2 = new Stage({ width: 1920, height: 1080, fps: 60 });
  const tl2 = new Timeline({ fps: 60, duration: 1 });
  tl2.registerRoot(stage2.root);
  const stageCutout = new VectorPath({
    stage: stage2,
    points: [{ x: -20, y: -20 }, { x: 20, y: -20 }, { x: 20, y: 20 }, { x: -20, y: 20 }],
    closed: true,
    stroke: PALETTE.inkPure,
  });
  const mpm2 = new MultiPlaneMedia({
    id: 'mpm_stage_scoped_node',
    width: 300,
    height: 200,
    planes: [{ id: 'sc_plane', node: stageCutout, depth: 0 }],
  });
  stage2.add(mpm2);
  tl2.action((p) => { stageCutout.x = 60 * p; }, { target: mpm2, at: 0, duration: 1 });
  tl2.bake();
  tl2.evaluateFrame(60);
  assert.ok(Math.abs(stageCutout.x - 60) < 1e-6);
  tl2.evaluateFrame(0);
  assert.ok(Math.abs(stageCutout.x) < 1e-6);
});

test('MultiPlaneMedia integrates with RenderGate on bundled assets and fails loudly on missing strictAsset', async () => {
  const gateOk = new RenderGate();
  const okMedia = new MultiPlaneMedia({
    id: 'mpm_ok',
    width: 640,
    height: 420,
    strictAsset: true,
    renderGate: gateOk,
    planes: [
      { id: 'scholar', src: 'assets/archival/portrait-scholar-01.png', depth: 1, width: 320, height: 240 },
      { id: 'svg_plate', src: 'assets/archival/archival-plate.svg', depth: -0.5, width: 220, height: 140 },
    ],
  });
  await gateOk.waitForReady({ checkFonts: false, checkMedia: true });
  await okMedia.whenReady();
  assert.ok(okMedia.getPlaneMedia('scholar'));
  assert.ok(okMedia.getPlaneMedia(1));

  // Missing local asset with strictAsset=true must cancel RenderGate & reject whenReady() loudly
  const gateBad = new RenderGate();
  const badMedia = new MultiPlaneMedia({
    id: 'mpm_missing',
    width: 400,
    height: 300,
    strictAsset: true,
    renderGate: gateBad,
    planes: [
      { id: 'missing', src: 'assets/archival/definitely-does-not-exist-404.png', width: 200, height: 150 },
    ],
  });
  await assert.rejects(() => gateBad.waitForReady({ checkFonts: false, checkMedia: true }), /missing local asset/i);
  await assert.rejects(() => badMedia.whenReady(), /missing local asset/i);

  // Also test temp PNG dimension probing
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-mpm-'));
  try {
    const pngPath = await writeTempPng(tmpDir, {
      fileName: 'probe.png',
      width: 256,
      height: 128,
      bgRgba: [220, 220, 220, 255],
    });
    const probedMpm = new MultiPlaneMedia({
      width: 512,
      height: 256,
      strictAsset: true,
      planes: [{ id: 'probed', src: pngPath, depth: 0.5 }],
    });
    await probedMpm.whenReady();
    assert.equal(probedMpm.getPlane('probed').width, 256);
    assert.equal(probedMpm.getPlane('probed').height, 128);

    const pngBuf = makePngBuffer({ width: 64, height: 64, bgRgba: [200, 200, 200, 255] });
    const dataMpm = new MultiPlaneMedia({
      width: 200,
      height: 200,
      planes: [{ id: 'data', src: `data:image/png;base64,${pngBuf.toString('base64')}`, depth: 0 }],
    });
    await dataMpm.whenReady();
    assert.equal(dataMpm.getPlane('data').width, 64);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MultiPlaneMedia.getAuditSubBounds and getLocalBounds skip hidden or zero-opacity internal plane Nodes (L6)', () => {
  const hiddenNode = new TextNode({ id: 'pnode_hidden', text: 'Hidden', x: 500, y: 0, fontSize: 32 });
  const visibleNode = new TextNode({ id: 'pnode_visible', text: 'Shown', x: 0, y: 0, fontSize: 32 });
  const mpm = new MultiPlaneMedia({
    id: 'mpm_pnode_vis',
    width: 600,
    height: 400,
    planes: [
      { id: 'vis_plane', node: visibleNode, depth: 0, width: 120, height: 60 },
      { id: 'hid_plane', node: hiddenNode, depth: 0, width: 120, height: 60 },
    ],
  });

  const pHid = mpm._planeNodes.get('hid_plane');
  pHid.visible = false;

  const subs = mpm.getAuditSubBounds();
  assert.equal(subs.some((s) => s.id === 'mpm_pnode_vis_vis_plane'), true);
  assert.equal(subs.some((s) => s.id === 'mpm_pnode_vis_hid_plane'), false);

  const pHid2 = mpm._planeNodes.get('hid_plane');
  pHid2.visible = true;
  pHid2.opacity = 0;
  const subsOpacityZero = mpm.getAuditSubBounds();
  assert.equal(subsOpacityZero.some((s) => s.id === 'mpm_pnode_vis_hid_plane'), false);

  const localBounds = mpm.getLocalBounds();
  assert.ok(localBounds.width <= 600, `Hidden/0-opacity plane at x=500 must not inflate local bounds beyond container width 600: width=${localBounds.width}`);
});
