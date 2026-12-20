/**
 * W9-M3 / ADR-039 Pure-Node Unit Verification Suite
 *
 * Covers:
 * 1. MovingCamera (frameWidth/frameHeight, saveState/restore, updaters, trackNode, computeFit, fitNodes, autoZoom, chaos-seek).
 * 2. StaticCamera (locked framing, shake/drift immunity, focusOn lock enforcement).
 * 3. CameraViewport & MultiCamera (pixel/normalized rects, zIndex ordering, presets, proxy parity, validation).
 * 4. Stage + Timeline + Scene + VisualAuditor multi-viewport rendering, mock DOM #fm-math-layer ID re-scoping,
 *    camera-updater ordering after node updaters & AlwaysRedraw, and multi-viewport momentum tracking.
 * 5. Camera3D parity (setCameraOrientation, lookAt including poles, moveCamera shortestArc,
 *    beginAmbientCameraRotation, begin3DillusionCameraRotation, snapshot/copy, chaos-seek).
 * 6. Zero circular ESM imports in src/core/*.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  LAYOUT,
  PALETTE,
  Camera,
  MovingCamera,
  StaticCamera,
  CameraViewport,
  MultiCamera,
  isMultiCamera,
  Node,
  Group,
  Stage,
  Timeline,
  Composition,
  Scene,
  AlwaysRedraw,
  ValueTracker,
  VectorPath,
  TextNode,
  MathExpr,
  TransformMatchingMath,
  DataSeries,
  ShutterMotionBlur,
  SystemArchitecture,
  Camera3D,
  Viewport3D,
  moveCamera,
  vec3Length,
  vec3Sub,
  vec3Dot,
  vec3Normalize,
  auditSceneGeometry,
  auditVisualMomentum,
} from '../src/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function createMockCanvasCtx() {
  const ops = [];
  return {
    ops,
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#fff',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    roundRect(x, y, w, h, r) { ops.push(['roundRect', x, y, w, h, r]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(a) { ops.push(['rotate', a]); },
    scale(sx, sy) { ops.push(['scale', sx, sy]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo() {},
    quadraticCurveTo() {},
    arc() {},
    arcTo() {},
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font]); },
    measureText(text) { return { width: String(text).length * 8 }; },
    setLineDash() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };
}

function createMockDomEnv() {
  class MockEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.offsetWidth = 120;
      this.offsetHeight = 40;
      this.ownerDocument = doc;
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === rootDocEl) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get id() {
      return this.attrs.get('id') ?? '';
    }

    set id(val) {
      if (val) this.attrs.set('id', String(val));
      else this.attrs.delete('id');
    }

    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }

    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    }

    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    cloneNode(deep = false) {
      const c = new MockEl(this.tagName.toLowerCase());
      c.className = this.className;
      c.dataset = { ...this.dataset };
      c.style = { ...this.style };
      c.offsetWidth = this.offsetWidth;
      c.offsetHeight = this.offsetHeight;
      for (const [k, v] of this.attrs.entries()) c.attrs.set(k, v);
      if (deep) {
        for (const ch of this.children) {
          c.appendChild(ch.cloneNode(true));
        }
      }
      return c;
    }

    querySelectorAll(sel) {
      const out = [];
      const walk = (el) => {
        for (const ch of el.children) {
          if (sel === '[id]' && ch.getAttribute('id')) out.push(ch);
          else if (sel === '.fm-vp-math-layer' && ch.className.includes('fm-vp-math-layer')) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  }

  const doc = {
    createElement(tag) {
      return new MockEl(tag);
    },
  };
  const rootDocEl = new MockEl('div');
  const mathLayer = new MockEl('div');
  mathLayer.id = 'fm-math-layer';
  rootDocEl.appendChild(mathLayer);
  return { doc, mathLayer, MockEl };
}

// ============================================================================
// 1. MovingCamera & StaticCamera
// ============================================================================

describe('W9-M3.1: MovingCamera & StaticCamera', () => {
  it('supports frameWidth/frameHeight, saveState/restore, copy isolation & loud validation', () => {
    const cam = new MovingCamera({ x: 50, y: -30, zoom: 2, rotation: 0.25 });
    assert.equal(cam.frameWidth, LAYOUT.width / 2);
    assert.equal(cam.frameHeight, LAYOUT.height / 2);

    cam.frameWidth = 960;
    assert.equal(cam.zoom, 2);
    cam.frameHeight = 540;
    assert.equal(cam.zoom, 2);
    cam.frameWidth = 3840;
    assert.equal(cam.zoom, 0.5);

    // saveState / restore
    assert.throws(() => cam.restore(), /saveState/);
    cam.saveState();
    cam.x = 999;
    cam.y = -888;
    cam.zoom = 4;
    cam.rotation = 1.5;
    cam.restore();
    assert.equal(cam.x, 50);
    assert.equal(cam.y, -30);
    assert.equal(cam.zoom, 0.5);
    assert.equal(cam.rotation, 0.25);

    // copy isolation
    const cloned = cam.copy();
    cloned.x = -200;
    cloned.zoom = 3;
    assert.equal(cam.x, 50);
    assert.equal(cam.zoom, 0.5);
    assert.throws(() => cloned.restore(), /saveState/);

    // Invalid inputs throw loudly
    assert.throws(() => new MovingCamera({ width: 0 }), RangeError);
    assert.throws(() => new MovingCamera({ height: -10 }), RangeError);
    assert.throws(() => new MovingCamera({ zoom: NaN }), RangeError);
    assert.throws(() => new MovingCamera({ zoom: 0 }), RangeError);
    assert.throws(() => new MovingCamera({ x: Infinity }), RangeError);
    assert.throws(() => { cam.frameWidth = 0; }, RangeError);
    assert.throws(() => { cam.frameHeight = -5; }, RangeError);
    assert.throws(() => { cam.frameWidth = NaN; }, RangeError);
    assert.throws(() => cam.addUpdater('not_a_fn'), TypeError);
    assert.throws(() => cam.addUpdater(() => {}, { priority: NaN }), RangeError);
  });

  it('runs reactive updaters in priority order and respects suspend/resume/remove/clear', () => {
    const cam = new MovingCamera();
    const order = [];
    const fnB = () => order.push('B');
    const fnA = () => order.push('A');
    const fnC = () => order.push('C');

    cam.addUpdater(fnB, { priority: 200, name: 'second' });
    cam.addUpdater(fnA, { priority: 50, name: 'first' });
    cam.addUpdater(fnC, { priority: 100, name: 'middle' });
    assert.equal(cam.hasUpdaters(), true);

    cam.evaluateUpdaters(0.5, 1 / 60);
    assert.deepEqual(order, ['A', 'C', 'B']);

    order.length = 0;
    cam.suspendUpdaters();
    assert.equal(cam.hasUpdaters(), true);
    assert.equal(cam.hasUpdaters({ activeOnly: true }), false);
    cam.evaluateUpdaters(0.5);
    assert.deepEqual(order, []);

    cam.resumeUpdaters();
    cam.removeUpdater('middle');
    cam.evaluateUpdaters(0.5);
    assert.deepEqual(order, ['A', 'B']);

    cam.clearUpdaters();
    assert.equal(cam.hasUpdaters(), false);
  });

  it('trackNode, computeFit, fitNodes & autoZoom are 100% seek-invariant (0 -> 90 -> 15 -> 120 -> 0)', () => {
    const stage = new Stage({ grainOpacity: 0 });
    const cam = new MovingCamera();
    stage.setCamera(cam);

    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(stage.root);
    tl.registerCamera(cam);

    const box = VectorPath.rect(-60, -40, 120, 80, { id: 'tracked_box', x: -300, y: -100, rotation: 0 });
    stage.add(box);

    tl.to(box, { x: 400, y: 200, rotation: Math.PI * 0.5 }, { at: 0, duration: 2, ease: 'linear' });

    const handle = cam.trackNode(box, {
      offset: [20, -10],
      bounds: { minX: -250, maxX: 350, minY: -200, maxY: 150 },
      followRotation: true,
    });
    tl.bake();

    const sampleAt = (frame) => {
      tl.evaluateFrame(frame);
      return { x: cam.x, y: cam.y, zoom: cam.zoom, rotation: cam.rotation };
    };

    const s0A = sampleAt(0);
    const s90A = sampleAt(90);
    const s15A = sampleAt(15);
    const s120A = sampleAt(120);
    const s0B = sampleAt(0);
    const s90B = sampleAt(90);
    const s15B = sampleAt(15);
    const s120B = sampleAt(120);

    assert.deepEqual(s0A, s0B);
    assert.deepEqual(s90A, s90B);
    assert.deepEqual(s15A, s15B);
    assert.deepEqual(s120A, s120B);

    // Clamping verified at endpoints: at f=0 box.x=-300, +20=-280 -> clamped to -250
    assert.equal(s0A.x, -250);
    assert.equal(s0A.y, -110);
    assert.equal(s0A.rotation, 0);

    // At f=120 box.x=400, +20=420 -> clamped to 350; box.y=200, -10=190 -> clamped to 150
    assert.equal(s120A.x, 350);
    assert.equal(s120A.y, 150);
    assert.ok(Math.abs(s120A.rotation - (-Math.PI * 0.5)) < 1e-9);

    // stop() removes updater cleanly
    handle.stop();
    assert.equal(cam.hasUpdaters(), false);

    // computeFit / fitNodes / autoZoom on two diverging nodes
    const nA = VectorPath.circle(40, { id: 'fit_a', x: -100, y: 0 });
    const nB = VectorPath.circle(40, { id: 'fit_b', x: 100, y: 0 });
    stage.add(nA, nB);
    const fit0 = cam.computeFit([nA, nB], { padding: 120, minZoom: 0.2, maxZoom: 2.5 });
    assert.equal(fit0.x, 0);
    assert.equal(fit0.y, 0);
    assert.ok(fit0.zoom > 0.2 && fit0.zoom <= 2.5);
    assert.equal(fit0.bounds.width, 280);

    // fitNodes({ apply: false }) does not mutate camera
    cam.x = 12;
    cam.y = 34;
    cam.fitNodes([nA, nB], { apply: false });
    assert.equal(cam.x, 12);
    assert.equal(cam.y, 34);

    // autoZoom tracks expanding pair with chaos-seek invariance
    const tl2 = new Timeline({ fps: 60, duration: 2 });
    const cam2 = new MovingCamera();
    const st2 = new Stage({ camera: cam2, grainOpacity: 0 });
    const d1 = VectorPath.circle(50, { id: 'd1', x: -100, y: 0 });
    const d2 = VectorPath.circle(50, { id: 'd2', x: 100, y: 0 });
    st2.add(d1, d2);
    tl2.registerRoot(st2.root);
    tl2.registerCamera(cam2);
    tl2.to(d1, { x: -600 }, { at: 0, duration: 2, ease: 'linear' });
    tl2.to(d2, { x: 600 }, { at: 0, duration: 2, ease: 'linear' });
    cam2.autoZoom([d1, d2], { padding: 100, minZoom: 0.2, maxZoom: 2.5 });
    tl2.bake();

    const zAt = (f) => { tl2.evaluateFrame(f); return { x: cam2.x, y: cam2.y, zoom: cam2.zoom }; };
    const z0A = zAt(0);
    const z90A = zAt(90);
    const z15A = zAt(15);
    const z120A = zAt(120);
    assert.deepEqual(z0A, zAt(0));
    assert.deepEqual(z90A, zAt(90));
    assert.deepEqual(z15A, zAt(15));
    assert.deepEqual(z120A, zAt(120));
    assert.ok(z120A.zoom < z0A.zoom, 'autoZoom must zoom out as nodes spread apart');

    // Validation errors
    assert.throws(() => cam.trackNode(null), TypeError);
    assert.throws(() => cam.computeFit([]), RangeError);
    assert.throws(() => cam.computeFit([nA], { minZoom: 2, maxZoom: 1 }), RangeError);
    assert.throws(() => cam.trackNode(nA, { bounds: { minX: 100, maxX: -100 } }), RangeError);
  });

  it('StaticCamera enforces locked framing and ignores shake/drift', () => {
    const scam = new StaticCamera({ x: 120, y: -40, zoom: 1.5, rotation: 0.1 });
    assert.equal(scam.locked, true);
    assert.equal(scam.shakeTrauma, 0);
    assert.equal(scam.driftAmp, 0);

    const mBase = scam.getTransformMatrix(1920, 1080, 0);
    assert.throws(() => scam.focusOn({ x: 0, y: 0, width: 100, height: 100 }), /locked/);

    // External mutation while locked cannot change transform matrix
    scam.x = 9999;
    scam.shakeTrauma = 1;
    scam.driftAmp = 50;
    assert.deepEqual(scam.getTransformMatrix(1920, 1080, 2.5), mBase);

    // Unlock allows focusOn
    scam.setLocked(false);
    scam.focusOn({ x: 200, y: 100, width: 400, height: 200 });
    assert.equal(scam.x, 400);
    assert.equal(scam.y, 200);
    scam.setLocked(true);
    assert.throws(() => scam.focusOn({ x: 0, y: 0, width: 10, height: 10 }), /locked/);

    const copy = scam.copy();
    assert.equal(copy.locked, true);
    assert.equal(copy.x, 400);
    assert.throws(() => scam.setLocked('yes'), TypeError);
  });
});

// ============================================================================
// 2. CameraViewport & MultiCamera
// ============================================================================

describe('W9-M3.2: CameraViewport & MultiCamera Presets + Proxy Parity', () => {
  it('validates CameraViewport pixel and normalized units and rejects invalid options', () => {
    const vpPx = new CameraViewport({ id: 'left', x: 10, y: 20, width: 800, height: 600 });
    assert.deepEqual(vpPx.resolveRect(1920, 1080), { x: 10, y: 20, width: 800, height: 600 });

    const vpNorm = new CameraViewport({ id: 'norm', unit: 'normalized', x: 0.5, y: 0.25, width: 0.5, height: 0.5 });
    assert.deepEqual(vpNorm.resolveRect(1920, 1080), { x: 960, y: 270, width: 960, height: 540 });

    assert.throws(() => new CameraViewport({ id: '' }), TypeError);
    assert.throws(() => new CameraViewport({ unit: 'percent' }), RangeError);
    assert.throws(() => new CameraViewport({ width: 0 }), RangeError);
    assert.throws(() => new CameraViewport({ height: -10 }), RangeError);
    assert.throws(() => new CameraViewport({ unit: 'normalized', width: 1.5 }), RangeError);
    assert.throws(() => new CameraViewport({ unit: 'normalized', height: 1.2 }), RangeError);
    assert.throws(() => new CameraViewport({ camera: new MultiCamera([]) }), TypeError);
    assert.throws(() => new CameraViewport({ nodeFilter: 'invalid' }), TypeError);
    assert.throws(() => new CameraViewport({ borderWidth: -1 }), RangeError);
    assert.throws(() => new CameraViewport({ borderRadius: -4 }), RangeError);
  });

  it('builds splitHorizontal, splitVertical, pictureInPicture, quadGrid & validates errors', () => {
    const c1 = new MovingCamera({ x: -200 });
    const c2 = new MovingCamera({ x: 200 });
    const sh = MultiCamera.splitHorizontal(c1, c2, { splitRatio: 0.4, gap: 20, labels: ['Trái', 'Phải'] });
    assert.equal(isMultiCamera(sh), true);
    assert.equal(isMultiCamera(c1), false);
    assert.equal(sh.getViewport('left').resolveRect(1920, 1080).width, 760);
    assert.equal(sh.getViewport('right').resolveRect(1920, 1080).x, 780);
    assert.equal(sh.getViewport('right').resolveRect(1920, 1080).width, 1140);
    assert.equal(sh.getViewport('left').label, 'Trái'.normalize('NFC'));

    const sv = MultiCamera.splitVertical(c1, c2, { splitRatio: 0.5, gap: 10 });
    assert.equal(sv.getViewport('top').resolveRect(1920, 1080).height, 535);
    assert.equal(sv.getViewport('bottom').resolveRect(1920, 1080).y, 545);

    for (const [corner, expectedX, expectedY] of [
      ['top-left', 36, 36],
      ['top-right', 1920 - 480 - 36, 36],
      ['bottom-left', 36, 1080 - 270 - 36],
      ['bottom-right', 1920 - 480 - 36, 1080 - 270 - 36],
    ]) {
      const pip = MultiCamera.pictureInPicture(c1, c2, { corner, pipWidth: 480, pipHeight: 270, margin: 36 });
      const rect = pip.getViewport('pip').resolveRect(1920, 1080);
      assert.equal(rect.x, expectedX);
      assert.equal(rect.y, expectedY);
      assert.equal(pip.getOrderedViewports()[0].id, 'main');
      assert.equal(pip.getOrderedViewports()[1].id, 'pip');
    }

    const qg = MultiCamera.quadGrid([c1, c2], { gap: 20, labels: ['Q1', 'Q2', 'Q3', 'Q4'] });
    assert.equal(qg.getViewports().length, 4);
    assert.equal(qg.getViewport('bottom-right').resolveRect(1920, 1080).x, 970);
    assert.equal(qg.getViewport('bottom-right').resolveRect(1920, 1080).y, 550);

    // Single-camera proxy parity & capture/reset across ALL viewport cameras
    sh.captureInitialState();
    assert.equal(sh.x, -200);
    sh.setActiveViewport('right');
    assert.equal(sh.x, 200);
    c1.x = 777;
    c2.x = -888;
    sh.resetToInitialState();
    assert.equal(sh.getActiveViewport().id, 'left');
    assert.equal(c1.x, -200);
    assert.equal(c2.x, 200);

    // Rejections
    assert.throws(() => MultiCamera.splitHorizontal(c1, c2, { splitRatio: 0 }), RangeError);
    assert.throws(() => MultiCamera.splitHorizontal(c1, c2, { splitRatio: 1 }), RangeError);
    assert.throws(() => MultiCamera.splitVertical(c1, c2, { splitRatio: -0.2 }), RangeError);
    assert.throws(() => MultiCamera.pictureInPicture(c1, c2, { corner: 'center' }), RangeError);
    assert.throws(() => MultiCamera.quadGrid([c1, c2, c1, c2, c1]), RangeError);
    assert.throws(() => new MultiCamera([{ id: 'dup' }, { id: 'dup' }]), RangeError);
    assert.throws(() => sh.setActiveViewport('nonexistent'), RangeError);
  });
});

// ============================================================================
// 3. Stage, Timeline, Scene & VisualAuditor Multi-Viewport Integration
// ============================================================================

describe('W9-M3.3: Stage, Timeline, Scene & VisualAuditor Multi-Camera Integration', () => {
  it('renders clipped viewports with nodeFilter, borders, NFC labels & zero duplicate DOM ids in #fm-math-layer', () => {
    const { mathLayer, MockEl } = createMockDomEnv();
    const cLeft = new MovingCamera({ x: -100, zoom: 1 });
    const cRight = new MovingCamera({ x: 100, zoom: 1.5 });
    const mc = MultiCamera.splitHorizontal(cLeft, cRight, {
      labels: ['Toàn cảnh', 'Phóng đại'],
      dividerColor: '#52525B',
      dividerWidth: 2,
    });
    mc.getViewport('right').nodeFilter = (n) => n.meta?.onlyLeft !== true;

    const stage = new Stage({ mathLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });
    stage.setCamera(mc);

    const leftOnly = VectorPath.circle(30, { id: 'left_only', x: -100, y: 0, meta: { onlyLeft: true } });
    const sharedMathEl = new MockEl('div');
    sharedMathEl.id = 'math_root_eq';
    const innerToken = new MockEl('span');
    innerToken.id = 'term_alpha';
    sharedMathEl.appendChild(innerToken);

    const mockMathNode = new Node({ id: 'eq_shared', x: 0, y: 0 });
    mockMathNode.getDomElement = () => sharedMathEl;
    mockMathNode.getLocalBounds = () => ({ x: -60, y: -20, width: 120, height: 40 });

    stage.add(leftOnly, mockMathNode);

    const mockCtx = createMockCanvasCtx();
    stage.renderFrame(mockCtx, 0, { frame: 0 });

    // Canvas2D clipped both viewports and drew both NFC labels (zero Georgia)
    const clipCount = mockCtx.ops.filter((op) => op[0] === 'clip').length;
    assert.ok(clipCount >= 2, `Expected >= 2 viewport clip calls, got ${clipCount}`);
    const labelOps = mockCtx.ops.filter((op) => op[0] === 'fillText');
    assert.ok(labelOps.some((op) => op[1] === 'Toàn cảnh'.normalize('NFC')));
    assert.ok(labelOps.some((op) => op[1] === 'Phóng đại'.normalize('NFC')));
    for (const op of labelOps) {
      assert.equal(/georgia/i.test(op[4]), false, 'Viewport label font must never include Georgia');
    }

    // #fm-math-layer has 2 clipped .fm-vp-math-layer containers and ZERO duplicate DOM ids
    const vpDivs = mathLayer.querySelectorAll('.fm-vp-math-layer');
    assert.equal(vpDivs.length, 2);
    assert.equal(vpDivs[0].style.overflow, 'hidden');
    assert.equal(vpDivs[1].style.overflow, 'hidden');
    assert.equal(vpDivs[0].style.maskImage, '');
    assert.equal(vpDivs[1].style.maskImage, '');

    // Overlapping opaque PiP viewport applies an SVG occlusion mask to the underlying main viewport math layer
    const pipMc = MultiCamera.pictureInPicture(cLeft, cRight, { corner: 'top-right', bg: '#060608', borderRadius: 12 });
    stage.setCamera(pipMc);
    stage.renderFrame(mockCtx, 0, { frame: 0 });
    const pipVpDivs = mathLayer.querySelectorAll('.fm-vp-math-layer');
    assert.equal(pipVpDivs.length, 2);
    assert.ok(
      pipVpDivs[0].style.maskImage.startsWith('url("data:image/svg+xml,'),
      `Expected SVG occlusion mask on underlying main viewport, got "${pipVpDivs[0].style.maskImage}"`,
    );
    assert.equal(pipVpDivs[1].style.maskImage, '');

    // Restore split-screen camera before checking duplicate ids
    stage.setCamera(mc);
    stage.renderFrame(mockCtx, 0, { frame: 0 });

    const allIdEls = mathLayer.querySelectorAll('[id]');
    const ids = allIdEls.map((el) => el.getAttribute('id'));
    assert.ok(ids.includes('math_root_eq'));
    assert.ok(ids.includes('term_alpha'));
    assert.ok(ids.some((id) => id.endsWith('_math_root_eq') && id !== 'math_root_eq'));
    assert.ok(ids.some((id) => id.endsWith('_term_alpha') && id !== 'term_alpha'));
    assert.equal(new Set(ids).size, ids.length, `Duplicate DOM ids found: ${JSON.stringify(ids)}`);

    // Switching back to single camera cleans up .fm-vp-math-layer containers and preserves canonical element
    stage.setCamera(new Camera());
    assert.equal(mathLayer.querySelectorAll('.fm-vp-math-layer').length, 0);
    stage.renderFrame(mockCtx, 0, { frame: 0 });
    assert.equal(sharedMathEl.parentNode, mathLayer);
  });

  it('executes camera updaters AFTER node updaters & AlwaysRedraw with Scene.setCamera() and tracks PiP momentum', () => {
    const tracker = new ValueTracker(0);
    const scene = new Scene({ fps: 60 });
    const mainCam = new MovingCamera({ x: 0, y: 0 });
    const pipCam = new MovingCamera({ x: 0, y: 0, zoom: 1.5 });
    const mc = MultiCamera.pictureInPicture(mainCam, pipCam, { corner: 'top-right' });
    scene.setCamera(mc);

    const execOrder = [];
    const ar = new AlwaysRedraw(() => {
      const v = tracker.getValue();
      return VectorPath.rect(-40, -40, 80, 80, { x: v * 200, y: v * 50 });
    });
    ar.addUpdater(() => execOrder.push('node_updater'), { priority: 50 });
    pipCam.addUpdater(() => execOrder.push('cam_updater'), { priority: 100 });
    pipCam.trackNode(ar, { priority: 110 });

    scene.add(ar);
    scene.timeline.to(tracker, { value: 1 }, { at: 0, duration: 2, ease: 'linear' });
    scene.timeline.bake();

    execOrder.length = 0;
    scene.timeline.evaluateFrame(60); // t = 1.0 -> tracker = 0.5 -> ar box center = (100, 25)
    assert.deepEqual(execOrder, ['node_updater', 'cam_updater']);
    assert.ok(Math.abs(pipCam.x - 100) < 1e-6, `Expected pipCam.x === 100, got ${pipCam.x}`);
    assert.ok(Math.abs(pipCam.y - 25) < 1e-6, `Expected pipCam.y === 25, got ${pipCam.y}`);

    // Secondary/PiP camera movement alone counts as active momentum in VisualAuditor
    const momStage = new Stage({ grainOpacity: 0 });
    const staticMain = new StaticCamera({ x: 0, y: 0 });
    const movingPip = new MovingCamera({ x: 0, y: 0 });
    momStage.setCamera(MultiCamera.pictureInPicture(staticMain, movingPip));
    const staticDot = VectorPath.circle(40, { id: 'static_dot', x: 0, y: 0, fill: PALETTE.inkPure });
    momStage.add(staticDot);
    const momTl = new Timeline({ fps: 60, duration: 10 });
    momTl.registerRoot(momStage.root);
    momTl.registerCamera(momStage.camera);
    momTl.to(movingPip, { x: 400 }, { at: 0, duration: 10, ease: 'linear' });
    momTl.bake();

    const momReport = auditVisualMomentum(momStage, momTl, { maxHoldSec: 4.0 });
    assert.equal(momReport.passed, true, `Expected PiP camera motion to satisfy visual momentum: ${JSON.stringify(momReport.violations)}`);
  });
});

// ============================================================================
// 4. Camera3D Parity
// ============================================================================

describe('W9-M3.4: Camera3D Parity (setCameraOrientation, lookAt, shortestArc, ambient, 3D illusion)', () => {
  it('setCameraOrientation validates atomically and supports focalDistance & frameCenter aliases', () => {
    const cam = new Camera3D({ phi: 1.0, theta: -0.5, distance: 8, focalLength: 12 });
    cam.setCameraOrientation({
      phi: 1.2,
      theta: 0.8,
      gamma: 0.15,
      zoom: 1.4,
      distance: 10,
      focalDistance: 15,
      frameCenter: [1, 2, -1],
    });
    assert.equal(cam.phi, 1.2);
    assert.equal(cam.theta, 0.8);
    assert.equal(cam.gamma, 0.15);
    assert.equal(cam.zoom, 1.4);
    assert.equal(cam.distance, 10);
    assert.equal(cam.focalLength, 15);
    assert.equal(cam.focalDistance, 15);
    assert.deepEqual(cam.target, [1, 2, -1]);

    // Atomic rollback on invalid input: phi must remain 1.2 if zoom is invalid
    assert.throws(() => cam.setCameraOrientation({ phi: 0.3, zoom: -2 }), RangeError);
    assert.equal(cam.phi, 1.2);
    assert.throws(() => cam.setCameraOrientation({ distance: 0.1 }), RangeError);
    assert.throws(() => cam.setCameraOrientation({ focalDistance: 0 }), RangeError);
    assert.throws(() => cam.setCameraOrientation({ phi: NaN }), RangeError);
  });

  it('lookAt computes exact eye/target basis (including poles) and rejects eye === target', () => {
    const cam = new Camera3D();
    const target = [1.5, -2.0, 0.5];
    const eye = [6.5, 4.0, 3.5];

    cam.lookAt(target, { eye });
    const basis = cam.getBasis(0);
    assert.ok(vec3Length(vec3Sub(basis.camPos, eye)) < 1e-6, `camPos mismatch: ${JSON.stringify(basis.camPos)}`);
    const expectedDir = vec3Normalize(vec3Sub(eye, target));
    assert.ok(vec3Length(vec3Sub(basis.camDir, expectedDir)) < 1e-6);

    const projTarget = cam.project(target, 0);
    assert.ok(Math.abs(projTarget.x) < 1e-6 && Math.abs(projTarget.y) < 1e-6);

    // Pole case: eye directly above target (+z) with custom up=[0, 1, 0]
    cam.lookAt([0, 0, 0], { eye: [0, 0, 10], up: [0, 1, 0] });
    const poleBasis = cam.getBasis(0);
    assert.ok(vec3Length(vec3Sub(poleBasis.camPos, [0, 0, 10])) < 1e-6);
    assert.ok(vec3Dot(poleBasis.up, [0, 1, 0]) > 0.999999);
    assert.ok(Math.abs(cam.project([0, 0, 0]).x) < 1e-6);

    // South pole case
    cam.lookAt([1, 1, 1], { eye: [1, 1, -7] });
    const southBasis = cam.getBasis(0);
    assert.ok(vec3Length(vec3Sub(southBasis.camPos, [1, 1, -7])) < 1e-6);

    // Without eye: updates target only while preserving spherical angles & distance
    const prevPhi = cam.phi;
    const prevTheta = cam.theta;
    const prevDist = cam.distance;
    cam.lookAt([2, -3, 4]);
    assert.deepEqual(cam.target, [2, -3, 4]);
    assert.equal(cam.phi, prevPhi);
    assert.equal(cam.theta, prevTheta);
    assert.equal(cam.distance, prevDist);
    const p2 = cam.project([2, -3, 4]);
    assert.ok(Math.abs(p2.x) < 1e-6 && Math.abs(p2.y) < 1e-6);

    // Invalid eye === target or <= nearClip
    assert.throws(() => cam.lookAt([1, 2, 3], { eye: [1, 2, 3] }), RangeError);
    assert.throws(() => cam.lookAt([0, 0, 0], { eye: [0, 0, 0.1] }), RangeError);
  });

  it('moveCamera supports shortestArc: true while keeping default false backward-compatible', () => {
    const startTheta = (350 * Math.PI) / 180;
    const endTheta = (10 * Math.PI) / 180;

    // shortestArc: true crosses 0° cleanly (midpoint = 360° === 0° mod 2*PI)
    const camShort = new Camera3D({ theta: startTheta });
    const tlShort = new Timeline({ fps: 60, duration: 2 });
    tlShort.registerCamera(camShort);
    moveCamera(tlShort, camShort, { theta: endTheta, frameCenter: [1, 0, 0] }, {
      at: 0,
      duration: 2,
      ease: 'linear',
      shortestArc: true,
    });
    tlShort.bake();

    tlShort.evaluateFrame(60); // midpoint (eased = 0.5)
    assert.ok(
      Math.abs(Math.sin(camShort.theta)) < 1e-6 && Math.cos(camShort.theta) > 0.999999,
      `Expected shortestArc midpoint at 0 deg, got ${(camShort.theta * 180) / Math.PI} deg`,
    );
    tlShort.evaluateFrame(119);
    const theta119 = camShort.theta;
    tlShort.evaluateFrame(120);
    const expectedSettledTheta = startTheta + (20 * Math.PI) / 180;
    assert.ok(
      Math.abs(camShort.theta - expectedSettledTheta) < 1e-9,
      `Expected shortestArc final frame to settle continuously at ${expectedSettledTheta}, got ${camShort.theta}`,
    );
    assert.ok(
      Math.abs(camShort.theta - theta119) < 0.01,
      `Expected zero -2*PI discontinuous jump between f=119 (${theta119}) and f=120 (${camShort.theta})`,
    );
    assert.ok(Math.cos(camShort.theta - endTheta) > 0.999999999);
    assert.deepEqual(camShort.target, [1, 0, 0]);

    // Default (shortestArc: false) preserves multi-revolution spin 0 -> 2*PI
    const camSpin = new Camera3D({ theta: 0 });
    const tlSpin = new Timeline({ fps: 60, duration: 2 });
    tlSpin.registerCamera(camSpin);
    moveCamera(tlSpin, camSpin, { theta: Math.PI * 2 }, { at: 0, duration: 2, ease: 'linear' });
    tlSpin.bake();
    tlSpin.evaluateFrame(60);
    assert.ok(Math.abs(camSpin.theta - Math.PI) < 1e-6, 'Default shortestArc=false must preserve 2*PI spin');

    assert.throws(
      () => moveCamera(tlSpin, camSpin, { theta: 1 }, { shortestArc: 'yes' }),
      TypeError,
    );
  });

  it('beginAmbientCameraRotation & begin3DillusionCameraRotation are zero-discontinuity & chaos-seek invariant', () => {
    const cam = new Camera3D({ phi: 1.1, theta: -0.6, gamma: 0.1 });
    cam.beginAmbientCameraRotation({ rate: 0.3, about: 'gamma', at: 0.5 });
    assert.equal(cam.getEffectiveAngles(0.5).gamma, 0.1);
    assert.ok(Math.abs(cam.getEffectiveAngles(1.5).gamma - 0.4) < 1e-12);
    cam.stopAmbientCameraRotation(1.5);
    assert.ok(Math.abs(cam.getEffectiveAngles(5.0).gamma - 0.4) < 1e-12);

    const vp3d = new Viewport3D({ phi: 1.0, theta: -0.5 });
    vp3d.begin3DillusionCameraRotation({ rate: 2, amplitudePhi: 0.25, amplitudeTheta: 0.3, at: 0.5 });

    // Zero discontinuity at t = at
    const atStart = vp3d.camera3d.getEffectiveAngles(0.5);
    assert.equal(atStart.phi, 1.0);
    assert.equal(atStart.theta, -0.5);

    // Smooth non-zero elliptical oscillation for t > at
    const mid = vp3d.camera3d.getEffectiveAngles(0.5 + Math.PI / 4); // phase = PI/2
    assert.ok(Math.abs(mid.theta - (-0.5 + 0.3)) < 1e-12);
    assert.ok(Math.abs(mid.phi - (1.0 - 0.25)) < 1e-12);

    // Chaos-seek invariance: 0 -> 90 -> 15 -> 120 -> 0
    const sample = (f) => vp3d.camera3d.getEffectiveAngles(f / 60);
    const a0 = sample(0);
    const a90 = sample(90);
    const a15 = sample(15);
    const a120 = sample(120);
    assert.deepEqual(a0, sample(0));
    assert.deepEqual(a90, sample(90));
    assert.deepEqual(a15, sample(15));
    assert.deepEqual(a120, sample(120));

    // Freeze cleanly via stop3DillusionCameraRotation(at) & preserve across copy/snapshot
    vp3d.stop3DillusionCameraRotation(1.5);
    assert.deepEqual(vp3d.camera3d.getEffectiveAngles(1.5), vp3d.camera3d.getEffectiveAngles(4.0));
    const copied = vp3d.camera3d.copy();
    assert.deepEqual(copied.getEffectiveAngles(1.0), vp3d.camera3d.getEffectiveAngles(1.0));
    assert.deepEqual(copied.getEffectiveAngles(4.0), vp3d.camera3d.getEffectiveAngles(4.0));

    // Validation
    assert.throws(() => cam.beginAmbientCameraRotation({ about: 'yaw' }), RangeError);
    assert.throws(() => cam.beginAmbientCameraRotation({ at: -1 }), RangeError);
    assert.throws(() => cam.begin3DillusionCameraRotation({ at: -0.5 }), RangeError);
    assert.throws(() => cam.begin3DillusionCameraRotation({ rate: NaN }), RangeError);
  });
});

// ============================================================================
// 5. Static Zero-Circular-Import Guard in src/core/*
// ============================================================================

describe('W9-M3.5: Zero Circular ESM Imports in src/core/*', () => {
  it('verifies src/core/*.js forms a strict DAG with zero cycles', async () => {
    const coreDir = path.join(REPO_ROOT, 'src', 'core');
    const files = (await fs.readdir(coreDir)).filter((f) => f.endsWith('.js')).sort();
    const graph = new Map();

    for (const f of files) {
      const src = await fs.readFile(path.join(coreDir, f), 'utf8');
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const deps = [];
      const re = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.\/[^'"]+\.js)['"]/gm;
      let m;
      while ((m = re.exec(stripped)) !== null) {
        deps.push(m[1].slice(2));
      }
      graph.set(f, deps);
    }

    const visiting = new Set();
    const visited = new Set();
    const dfs = (node, trail) => {
      if (visiting.has(node)) {
        assert.fail(`Circular import detected in src/core/: ${[...trail, node].join(' -> ')}`);
      }
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        if (graph.has(dep)) dfs(dep, [...trail, node]);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const f of files) dfs(f, []);
  });
});

// ============================================================================
// 6. Adversarial Review Regression Suite
// ============================================================================

describe('W9-M3.6: Adversarial Review Regressions', () => {
  it('Viewport3D forwards focalDistance, frameCenter & illusion* options and exposes focalDistance/illusionRotationRate proxies', () => {
    const vp3d = new Viewport3D({
      focalDistance: 18,
      frameCenter: [1, 2, -3],
      illusionRotationRate: 2.5,
      illusionAmplitudePhi: 0.15,
      illusionAmplitudeTheta: 0.35,
      illusionStartTime: 0.25,
    });
    assert.equal(vp3d.focalLength, 18);
    assert.equal(vp3d.focalDistance, 18);
    assert.deepEqual(vp3d.camera3d.target, [1, 2, -3]);
    assert.equal(vp3d.illusionRotationRate, 2.5);
    assert.equal(vp3d.camera3d.illusionAmplitudePhi, 0.15);
    assert.equal(vp3d.camera3d.illusionAmplitudeTheta, 0.35);
    assert.equal(vp3d.camera3d.illusionStartTime, 0.25);

    vp3d.focalDistance = 22;
    assert.equal(vp3d.camera3d.focalLength, 22);
    assert.equal(vp3d.focalDistance, 22);
    assert.throws(() => { vp3d.focalDistance = 0; }, RangeError);

    vp3d.illusionRotationRate = 1.25;
    assert.equal(vp3d.camera3d.illusionRotationRate, 1.25);
    assert.throws(() => { vp3d.illusionRotationRate = NaN; }, RangeError);
  });

  it('MultiCamera auto-IDs never collide after removeViewport and chaos-seek restores dynamically removed/added viewports', () => {
    const mc = new MultiCamera([
      { x: 0, y: 0, width: 960, height: 1080 },
      { x: 960, y: 0, width: 960, height: 1080 },
    ]);
    assert.deepEqual(mc.getViewports().map((v) => v.id), ['vp_0', 'vp_1']);
    mc.removeViewport('vp_0');
    mc.addViewport({ x: 0, y: 0, width: 960, height: 1080 });
    assert.deepEqual(mc.getViewports().map((v) => v.id), ['vp_1', 'vp_2']);

    // Mid-timeline removeViewport + addViewport must be 100% chaos-seek invariant
    const dynMc = MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera());
    const extraVp = new CameraViewport({ id: 'extra', x: 36, y: 36, width: 320, height: 180, zIndex: 20 });
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerCamera(dynMc);
    tl.action(0.5, 1.5, (p) => {
      if (p >= 0.5) {
        dynMc.removeViewport('pip');
        if (!dynMc.getViewport('extra')) dynMc.addViewport(extraVp);
      }
    });
    tl.bake();

    tl.evaluateFrame(0);
    assert.deepEqual(dynMc.getViewports().map((v) => v.id), ['main', 'pip']);
    tl.evaluateFrame(90);
    assert.deepEqual(dynMc.getViewports().map((v) => v.id), ['main', 'extra']);
    tl.evaluateFrame(0);
    assert.deepEqual(dynMc.getViewports().map((v) => v.id), ['main', 'pip']);
    assert.equal(dynMc.getActiveViewport().id, 'main');
  });

  it('handles transparent/semi-transparent PiP bg masks, HUD ancestor clips, global-mode nested clipShape zIndex swap, and locked StaticCamera momentum', () => {
    const { mathLayer, MockEl } = createMockDomEnv();
    const mockCtx = createMockCanvasCtx();
    const st = new Stage({ mathLayer, zIndexMode: 'global', grainOpacity: 0, vignette: 0, radialGlow: 0 });

    // Transparent PiP bg must produce NO occlusion mask
    for (const transparentBg of ['transparent', 'rgba(0, 0, 0, 0)', '#06060800', '#0000']) {
      st.setCamera(MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), { bg: transparentBg }));
      st.renderFrame(mockCtx, 0, { frame: 0 });
      const vpDivs = mathLayer.querySelectorAll('.fm-vp-math-layer');
      assert.equal(vpDivs[0].style.maskImage, '', `Expected empty mask for bg="${transparentBg}"`);
    }

    // Semi-transparent PiP bg produces fill-opacity="0.5" SVG mask (exact alpha attenuation)
    st.setCamera(MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), { bg: 'rgba(6, 6, 8, 0.5)', borderWidth: 4, borderColor: '#EAB308' }));
    st.renderFrame(mockCtx, 0, { frame: 0 });
    const decodedSemi = decodeURIComponent(mathLayer.querySelectorAll('.fm-vp-math-layer')[0].style.maskImage);
    assert.ok(decodedSemi.includes('fill-opacity="0.5"'), `Expected fill-opacity="0.5" in semi-transparent mask, got ${decodedSemi}`);

    // Stage-level HUD Group clipRect propagates onto HUD MathExpr in MultiCamera mode
    const hudGrp = new Group({ id: 'hud_clip_grp', clipRect: { x: -50, y: -20, width: 100, height: 40 } });
    const hudEl = new MockEl('div');
    hudEl.id = 'hud_clipped_eq';
    const hudMath = new Node({ id: 'hud_math_node' });
    hudMath.getDomElement = () => hudEl;
    hudMath.getLocalBounds = () => ({ x: -60, y: -20, width: 120, height: 40 });
    hudGrp.add(hudMath);
    st.hud.add(hudGrp);

    // Double-concave nested clipShape + dynamic zIndex swap in zIndexMode='global'
    const concave1 = { type: 'polygon', points: [[-50, -20], [50, -20], [50, 0], [0, 0], [0, 20], [-50, 20]] };
    const concave2 = { type: 'polygon', points: [[-45, -18], [45, -18], [45, 18], [-45, 18], [-45, 5], [10, 5], [10, -5], [-45, -5]] };
    const worldGrp = new Group({ id: 'world_concave_grp', clipShape: concave1 });
    const worldEl = new MockEl('div');
    worldEl.id = 'world_concave_eq';
    const worldMath = new Node({ id: 'world_concave_node', clipShape: concave2 });
    worldMath.getDomElement = () => worldEl;
    worldMath.getLocalBounds = () => ({ x: -60, y: -20, width: 120, height: 40 });
    worldGrp.add(worldMath);
    st.add(worldGrp);

    const swapMc = MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera({ zoom: 1.5 }), { bg: '#060608' });
    st.setCamera(swapMc);
    st.renderFrame(mockCtx, 0, { frame: 0 });
    assert.ok(hudEl.style.clipPath.length > 0, 'HUD MathExpr must inherit parent Group clipRect in MultiCamera mode');
    assert.equal(worldEl.isConnected, true);

    swapMc.getViewport('main').zIndex = 20;
    swapMc.getViewport('pip').zIndex = 0;
    st.renderFrame(mockCtx, 0, { frame: 1 });
    const allIds = mathLayer.querySelectorAll('[id]').map((e) => e.getAttribute('id'));
    assert.equal(new Set(allIds).size, allIds.length, `Duplicate DOM ids after zIndex swap: ${JSON.stringify(allIds)}`);
    assert.equal(worldEl.isConnected, true);

    // Locked StaticCamera animated by Timeline still renders static and must fail auditVisualMomentum
    const lockStage = new Stage({ grainOpacity: 0 });
    const lockedCam = new StaticCamera({ x: 0, y: 0 });
    lockStage.setCamera(lockedCam);
    lockStage.add(VectorPath.circle(40, { id: 'lock_dot', x: 0, y: 0 }));
    const lockTl = new Timeline({ fps: 60, duration: 10 });
    lockTl.registerRoot(lockStage.root);
    lockTl.registerCamera(lockedCam);
    lockTl.to(lockedCam, { x: 500 }, { at: 0, duration: 10 });
    lockTl.bake();
    const lockRep = auditVisualMomentum(lockStage, lockTl, { maxHoldSec: 4.0 });
    assert.equal(lockRep.passed, false, 'Locked StaticCamera must not fake visual momentum when x is mutated');

    // MovingCamera.evaluateUpdaters passes (cam, t, frame, timeline) consistent with Timeline
    const sigCam = new MovingCamera();
    let seenArgs = null;
    sigCam.addUpdater((c, tVal, frameVal, tlVal) => {
      seenArgs = { isCam: c === sigCam, tVal, frameVal, tlVal };
    });
    sigCam.evaluateUpdaters(0.5);
    assert.deepEqual(seenArgs, { isCam: true, tVal: 0.5, frameVal: 30, tlVal: null });
  });
});

// ============================================================================
// 7. Hostile QA Audit Regression Suite (All 27 Findings: H1-H8, M1-M10, L1-L9)
// ============================================================================

describe('W9-M3.7: Hostile QA Regressions (H1-H8, M1-M10, L1-L9)', () => {
  it('[H1][H2][M3][L3][L4][L5] Stage Multi-Viewport math cleanup, SVG url(#id) rescoping, HUD ordering, NaN guard, CSS4 alpha & clipped labels', () => {
    const { mathLayer, MockEl } = createMockDomEnv();
    const mockCtx = createMockCanvasCtx();
    const st = new Stage({ mathLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });

    // [H1] Mixed HUD embedding (left embeds HUD, right does not) -> Stage HUD clone added to layer -> switch to single Camera leaks ZERO clones
    const mcMixed = MultiCamera.splitHorizontal(new MovingCamera(), new MovingCamera(), {
      labels: ['Nhãn Bo Tròn', 'Phải'],
    });
    mcMixed.getViewport('left').includeHud = true;
    mcMixed.getViewport('left').borderRadius = 24;
    mcMixed.getViewport('right').includeHud = false;

    const hudEl = new MockEl('div');
    hudEl.id = 'hud_eq_h1';
    const hudNode = new Node({ id: 'hud_h1', x: 0, y: 0 });
    hudNode.getDomElement = () => hudEl;
    hudNode.getLocalBounds = () => ({ x: -40, y: -20, width: 80, height: 40 });
    st.addHud(hudNode);

    // [H2] SVG gradient & url(#id) + href/xlink:href rescoping across viewports
    const svgRoot = new MockEl('div');
    svgRoot.id = 'grad_math_root';
    const svgEl = new MockEl('svg');
    svgEl.setAttribute('style', 'fill: url(#fm_grad_1); stroke: url("#fm_grad_1");');
    svgEl.setAttribute('fill', 'url(#fm_grad_1)');
    svgEl.setAttribute('clip-path', 'url(#fm_clip_1)');
    svgEl.setAttribute('mask', 'url(#fm_mask_1)');
    svgEl.setAttribute('filter', 'url(#fm_filt_1)');
    svgEl.setAttribute('marker-start', 'url(#fm_mk_1)');
    svgEl.style.fill = 'url(#fm_grad_1)';
    const defsEl = new MockEl('defs');
    const gradEl = new MockEl('linearGradient');
    gradEl.id = 'fm_grad_1';
    const clipEl = new MockEl('clipPath');
    clipEl.id = 'fm_clip_1';
    const maskEl = new MockEl('mask');
    maskEl.id = 'fm_mask_1';
    const filtEl = new MockEl('filter');
    filtEl.id = 'fm_filt_1';
    const mkEl = new MockEl('marker');
    mkEl.id = 'fm_mk_1';
    const useEl = new MockEl('use');
    useEl.setAttribute('href', '#fm_grad_1');
    useEl.setAttribute('xlink:href', '#fm_grad_1');
    defsEl.appendChild(gradEl);
    defsEl.appendChild(clipEl);
    defsEl.appendChild(maskEl);
    defsEl.appendChild(filtEl);
    defsEl.appendChild(mkEl);
    svgEl.appendChild(defsEl);
    svgEl.appendChild(useEl);
    svgRoot.appendChild(svgEl);

    const gradMathNode = new Node({ id: 'grad_math_node', x: 0, y: 0 });
    gradMathNode.getDomElement = () => svgRoot;
    gradMathNode.getLocalBounds = () => ({ x: -50, y: -20, width: 100, height: 40 });
    st.add(gradMathNode);

    st.setCamera(mcMixed);
    st.renderFrame(mockCtx, 0, { frame: 0 });

    // Verify [H2] cloned SVG in Viewport 1 points to Viewport 1's own re-scoped IDs
    const vpDivs = mathLayer.querySelectorAll('.fm-vp-math-layer');
    assert.equal(vpDivs.length, 2);
    const vp1Clone = vpDivs[1].children.find((c) => c._fmVpClone === true);
    assert.ok(vp1Clone, 'Expected cloned gradient math element in Viewport 1');
    const clonedSvg = vp1Clone.children[0];
    const clonedGradId = clonedSvg.children[0].children[0].getAttribute('id');
    assert.ok(clonedGradId.startsWith('fm_vp_1_right_') && clonedGradId.endsWith('_fm_grad_1'));
    assert.equal(clonedSvg.getAttribute('fill'), `url(#${clonedGradId})`);
    assert.ok(clonedSvg.getAttribute('style').includes(`url(#${clonedGradId})`));
    assert.ok(clonedSvg.getAttribute('style').includes(`url("#${clonedGradId}")`));
    assert.equal(clonedSvg.style.fill, `url(#${clonedGradId})`);
    assert.ok(clonedSvg.getAttribute('clip-path').includes('fm_vp_1_right_fm_clip_1'));
    assert.ok(clonedSvg.getAttribute('mask').includes('fm_vp_1_right_fm_mask_1'));
    assert.ok(clonedSvg.getAttribute('filter').includes('fm_vp_1_right_fm_filt_1'));
    assert.ok(clonedSvg.getAttribute('marker-start').includes('fm_vp_1_right_fm_mk_1'));
    const clonedUse = clonedSvg.children[1];
    assert.equal(clonedUse.getAttribute('href'), `#${clonedGradId}`);
    assert.equal(clonedUse.getAttribute('xlink:href'), `#${clonedGradId}`);

    // Verify [L5] viewport label is drawn INSIDE the viewport's rounded clip save/restore block
    let clipDepth = 0;
    let labelDrawnInsideClip = false;
    const clipDepthStack = [];
    for (const op of mockCtx.ops) {
      if (op[0] === 'save') {
        clipDepthStack.push(clipDepth);
      } else if (op[0] === 'clip') {
        clipDepth += 1;
      } else if (op[0] === 'fillText' && op[1] === 'Nhãn Bo Tròn'.normalize('NFC')) {
        labelDrawnInsideClip = clipDepth > 0;
      } else if (op[0] === 'restore') {
        clipDepth = clipDepthStack.pop() ?? 0;
      }
    }
    assert.equal(labelDrawnInsideClip, true, '[L5] Viewport label must be drawn inside viewport clip region');

    // Verify Stage-level HUD clone exists directly on mathLayer before transition
    assert.ok(mathLayer.children.some((c) => c._fmVpClone === true), 'Expected Stage HUD clone in mixed HUD mode');

    // [H1] Switch MultiCamera -> single Camera: zero _fmVpClone elements may remain on #fm-math-layer
    st.setCamera(new Camera());
    assert.equal(mathLayer.children.filter((c) => c._fmVpClone === true).length, 0, '[H1] _cleanupMultiViewportMathLayers leaked HUD clone');
    // Also inject a stray _fmVpClone and verify single-camera pruning removes it
    const strayClone = new MockEl('div');
    strayClone._fmVpClone = true;
    mathLayer.appendChild(strayClone);
    st.renderFrame(mockCtx, 0, { frame: 1 });
    assert.equal(mathLayer.children.filter((c) => c._fmVpClone === true).length, 0, '[H1] Single-camera pruning leaked _fmVpClone');
    assert.equal(hudEl.parentNode, mathLayer);

    // [M3] Stage-level HUD pass ordering in _syncMultiViewportMathLayer (local overlay separation + global zIndexMode)
    const hudSt = new Stage({ mathLayer: createMockDomEnv().mathLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });
    const hudLayer = hudSt.mathLayer;
    const { MockEl: HudMockEl } = createMockDomEnv();
    const hudNonOverlay = new Node({ id: 'hud_non_ov', zIndex: 100, overlay: false });
    const hudNonOverlayEl = new HudMockEl('div');
    hudNonOverlay.getDomElement = () => hudNonOverlayEl;
    hudNonOverlay.getLocalBounds = () => ({ x: -20, y: -10, width: 40, height: 20 });

    const hudOverlay = new Node({ id: 'hud_ov', zIndex: 1, overlay: true });
    const hudOverlayEl = new HudMockEl('div');
    hudOverlay.getDomElement = () => hudOverlayEl;
    hudOverlay.getLocalBounds = () => ({ x: -20, y: -10, width: 40, height: 20 });

    hudSt.addHud(hudNonOverlay, hudOverlay);
    hudSt.setCamera(MultiCamera.splitHorizontal(new MovingCamera(), new MovingCamera()));
    hudSt.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.ok(
      Number(hudOverlayEl.style.zIndex) > Number(hudNonOverlayEl.style.zIndex),
      `[M3] Local HUD overlay (z=${hudOverlayEl.style.zIndex}) must render above non-overlay (z=${hudNonOverlayEl.style.zIndex})`,
    );

    // Global mode HUD ordering: high-zIndex child inside low-zIndex Group sorts after mid-zIndex sibling
    const gHudSt = new Stage({ mathLayer: createMockDomEnv().mathLayer, zIndexMode: 'global', grainOpacity: 0, vignette: 0, radialGlow: 0 });
    const lowGrp = new Group({ id: 'hud_low_grp', zIndex: 1 });
    const highChild = new Node({ id: 'hud_high_child', zIndex: 50 });
    const highChildEl = new HudMockEl('div');
    highChild.getDomElement = () => highChildEl;
    highChild.getLocalBounds = () => ({ x: -20, y: -10, width: 40, height: 20 });
    lowGrp.add(highChild);
    const midSib = new Node({ id: 'hud_mid_sib', zIndex: 10 });
    const midSibEl = new HudMockEl('div');
    midSib.getDomElement = () => midSibEl;
    midSib.getLocalBounds = () => ({ x: -20, y: -10, width: 40, height: 20 });
    gHudSt.addHud(lowGrp, midSib);
    gHudSt.setCamera(MultiCamera.splitHorizontal(new MovingCamera(), new MovingCamera()));
    gHudSt.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.ok(
      Number(highChildEl.style.zIndex) > Number(midSibEl.style.zIndex),
      `[M3] Global HUD child z=50 (${highChildEl.style.zIndex}) must sort above sibling z=10 (${midSibEl.style.zIndex})`,
    );

    // [L3] NaN viewport rect safely skipped
    const nanStage = new Stage({ mathLayer: createMockDomEnv().mathLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });
    const nanVp = new CameraViewport({ id: 'nan_vp', x: 0, y: 0, width: 400, height: 300 });
    nanVp.width = NaN;
    nanStage.setCamera(new MultiCamera([nanVp]));
    assert.doesNotThrow(() => nanStage.renderFrame(createMockCanvasCtx(), 0, { frame: 0 }));
    assert.equal(nanStage.mathLayer.querySelectorAll('.fm-vp-math-layer').length, 0);

    // [L4] CSS Color 4 4-argument rgb(r, g, b, a) / hsl(h, s, l, a) in parseCssColorAlpha
    const css4Stage = new Stage({ mathLayer: createMockDomEnv().mathLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });
    css4Stage.setCamera(MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), { bg: 'rgb(6, 6, 8, 0)' }));
    css4Stage.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.equal(css4Stage.mathLayer.querySelectorAll('.fm-vp-math-layer')[0].style.maskImage, '');

    css4Stage.setCamera(MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), { bg: 'rgb(6, 6, 8, 0.5)' }));
    css4Stage.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.ok(decodeURIComponent(css4Stage.mathLayer.querySelectorAll('.fm-vp-math-layer')[0].style.maskImage).includes('fill-opacity="0.5"'));

    css4Stage.setCamera(MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), { bg: 'hsl(240, 14%, 3%, 0.5)' }));
    css4Stage.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.ok(decodeURIComponent(css4Stage.mathLayer.querySelectorAll('.fm-vp-math-layer')[0].style.maskImage).includes('fill-opacity="0.5"'));
  });

  it('[H3][H7][M2] VisualAuditor: Viewport3D 3D-illusion momentum, viewport-rect animation momentum & MultiCamera Pass 1 geometry', () => {
    // [H3] Viewport3D using begin3DillusionCameraRotation() passes auditVisualMomentum
    const stIll = new Stage({ grainOpacity: 0 });
    const vp3d = new Viewport3D({ id: 'vp_ill', x: 0, y: 0, width: 640, height: 480 });
    vp3d.begin3DillusionCameraRotation({ rate: 2.0, amplitudePhi: 0.2, amplitudeTheta: 0.25, at: 0 });
    stIll.add(vp3d);
    const tlIll = new Timeline({ fps: 60, duration: 10 });
    tlIll.registerRoot(stIll.root);
    tlIll.bake();
    const repIll = auditVisualMomentum(stIll, tlIll, { maxHoldSec: 4.0 });
    assert.equal(repIll.passed, true, `[H3] Expected 3D illusion rotation to satisfy visual momentum: ${JSON.stringify(repIll.violations)}`);

    // Zero amplitude must fail visual momentum
    const stZeroAmp = new Stage({ grainOpacity: 0 });
    const vpZero = new Viewport3D({ id: 'vp_ill_zero', x: 0, y: 0, width: 640, height: 480 });
    vpZero.begin3DillusionCameraRotation({ rate: 2.0, amplitudePhi: 0, amplitudeTheta: 0, at: 0 });
    stZeroAmp.add(vpZero);
    const tlZeroAmp = new Timeline({ fps: 60, duration: 10 });
    tlZeroAmp.registerRoot(stZeroAmp.root);
    tlZeroAmp.bake();
    const repZeroAmp = auditVisualMomentum(stZeroAmp, tlZeroAmp, { maxHoldSec: 4.0 });
    assert.equal(repZeroAmp.passed, false, '[H3] Zero-amplitude 3D illusion must not pass visual momentum');

    // [M2] Animating CameraViewport rect (x/width) alone satisfies auditVisualMomentum
    const stRect = new Stage({ grainOpacity: 0 });
    const mcRect = MultiCamera.pictureInPicture(new StaticCamera({ x: 0, y: 0 }), new StaticCamera({ x: 0, y: 0 }));
    stRect.setCamera(mcRect);
    stRect.add(VectorPath.circle(40, { id: 'rect_dot', x: 0, y: 0 }));
    const tlRect = new Timeline({ fps: 60, duration: 10 });
    tlRect.registerRoot(stRect.root);
    tlRect.registerCamera(mcRect);
    tlRect.to(mcRect.getViewport('pip'), { x: 100, width: 700 }, { at: 0, duration: 10, ease: 'linear' });
    tlRect.bake();
    const repRect = auditVisualMomentum(stRect, tlRect, { maxHoldSec: 4.0 });
    assert.equal(repRect.passed, true, `[M2] Animating viewport rect must count as visual momentum: ${JSON.stringify(repRect.violations)}`);

    // [H7] auditSceneGeometry passes with 0 errors on Split-Screen & PiP scenes and catches real per-viewport clipping
    const stSplit = new Stage({ grainOpacity: 0 });
    const mcSplit = MultiCamera.splitHorizontal(
      new MovingCamera({ x: -450, y: 0, zoom: 1 }),
      new MovingCamera({ x: 450, y: 0, zoom: 1 }),
    );
    stSplit.setCamera(mcSplit);
    const leftShape = VectorPath.circle(100, { id: 'split_left', x: -450, y: 0, fill: PALETTE.accentAmber });
    const rightShape = VectorPath.rect(-100, -100, 200, 200, { id: 'split_right', x: 450, y: 0, fill: PALETTE.accentSlate });
    stSplit.add(leftShape, rightShape);
    const tlSplit = new Timeline({ fps: 60, duration: 2 });
    tlSplit.registerRoot(stSplit.root);
    tlSplit.registerCamera(mcSplit);
    tlSplit.bake();

    const splitAudit = auditSceneGeometry(stSplit, tlSplit, [0], { checkMomentum: false });
    const splitErrors = splitAudit.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(splitErrors, [], `[H7] Split-screen scene must have 0 Pass 1 errors, got ${JSON.stringify(splitErrors)}`);

    // Move rightShape to clip outside right viewport's right edge -> must report clipping in viewport 'right'
    rightShape.x = 900;
    rightShape.captureInitialState();
    tlSplit.bake();
    const splitClipAudit = auditSceneGeometry(stSplit, tlSplit, [0], { checkMomentum: false });
    assert.ok(
      splitClipAudit.violations.some((v) => v.rule === 'clipping' && v.nodeIds.includes('split_right') && v.details.viewportId === 'right'),
      `[H7] Expected real clipping error in right viewport, got ${JSON.stringify(splitClipAudit.violations)}`,
    );

    // nodeFilter excludes rightShape from all viewports -> zero clipping violations for filtered-out node
    mcSplit.getViewport('left').nodeFilter = (n) => n.id !== 'split_right';
    mcSplit.getViewport('right').nodeFilter = (n) => n.id !== 'split_right';
    mcSplit.captureInitialState();
    const filteredAudit = auditSceneGeometry(stSplit, tlSplit, [0], { checkMomentum: false });
    assert.equal(
      filteredAudit.violations.some((v) => v.nodeIds.includes('split_right')),
      false,
      '[H7] Excluded nodeFilter node must not trigger clipping',
    );

    // PiP scene with clean framing passes with 0 errors
    const stPip = new Stage({ grainOpacity: 0 });
    const mcPip = MultiCamera.pictureInPicture(
      new StaticCamera({ x: 0, y: 0, zoom: 1 }),
      new MovingCamera({ x: 300, y: 0, zoom: 1.4 }),
    );
    stPip.setCamera(mcPip);
    stPip.add(
      VectorPath.rect(-120, -100, 240, 200, { id: 'pip_main_box', x: -200, y: 0, fill: PALETTE.accentSlate }),
      VectorPath.circle(70, { id: 'pip_target_disc', x: 300, y: 0, fill: PALETTE.accentAmber }),
    );
    const tlPip = new Timeline({ fps: 60, duration: 2 });
    tlPip.registerRoot(stPip.root);
    tlPip.registerCamera(mcPip);
    tlPip.bake();
    const pipAudit = auditSceneGeometry(stPip, tlPip, [0], { checkMomentum: false });
    const pipErrors = pipAudit.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(pipErrors, [], `[H7] PiP scene must have 0 Pass 1 errors, got ${JSON.stringify(pipErrors)}`);
  });

  it('[H4] Composition.ctx.camera stays live after stage.setCamera() inside setup()', async () => {
    const customCam = new MovingCamera({ x: -300, y: 0, zoom: 1 });
    const comp = new Composition({
      id: 'h4_live_camera',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 30,
      setup(ctx) {
        ctx.stage.setCamera(customCam);
        assert.equal(ctx.camera, customCam);
        assert.equal(ctx.camera, ctx.stage.camera);
        ctx.stage.add(VectorPath.circle(50, { id: 'h4_dot', x: -300, y: 0 }));
      },
    });
    const ctx = await comp.setup();
    assert.equal(ctx.camera, customCam);
    assert.equal(ctx.camera, ctx.stage.camera);

    // Assigning ctx.camera updates stage.camera as well
    const secondCam = new MovingCamera({ x: 120, y: 40, zoom: 1.5 });
    ctx.camera = secondCam;
    assert.equal(ctx.stage.camera, secondCam);
    assert.equal(ctx.camera, secondCam);
  });

  it('[H5][M5][M9][M10][L7] Camera3D & Viewport3D illusion+ambient continuity, proxies, lookAt(up) without eye & alias validation', () => {
    // [H5] originPhi/originTheta never snaps at t===at and never wipes out ambientDelta
    const cam = new Camera3D({ phi: 1.3, theta: -0.2 });
    cam.beginAmbientCameraRotation({ rate: 0.5, about: 'theta', at: 0 });
    cam.begin3DillusionCameraRotation({
      rate: 2.0,
      originPhi: 1.0,
      originTheta: 0.4,
      amplitudePhi: 0.15,
      amplitudeTheta: 0.25,
      at: 2.0,
    });
    const beforeAt = cam.getEffectiveAngles(1.9999);
    const atStart = cam.getEffectiveAngles(2.0);
    assert.ok(Math.abs(atStart.phi - beforeAt.phi) < 1e-3, `[H5] Discontinuous phi snap at t===at: ${beforeAt.phi} -> ${atStart.phi}`);
    assert.ok(Math.abs(atStart.theta - beforeAt.theta) < 1e-3, `[H5] Discontinuous theta snap at t===at: ${beforeAt.theta} -> ${atStart.theta}`);
    // Ambient delta at t=2.0 is 0.5 * 2.0 = 1.0, so theta = 0.4 + 1.0 = 1.4
    assert.ok(Math.abs(atStart.theta - 1.4) < 1e-12, `[H5] Ambient delta wiped out at t===at: got ${atStart.theta}`);
    const tMid = 2.0 + Math.PI / 4; // phase = PI/2 -> sin=1, cos-1=-1
    const midAngles = cam.getEffectiveAngles(tMid);
    assert.ok(Math.abs(midAngles.theta - (0.4 + 0.5 * tMid + 0.25)) < 1e-12, `[H5] Ambient+illusion theta mismatch: ${midAngles.theta}`);
    assert.ok(Math.abs(midAngles.phi - (1.0 - 0.15)) < 1e-12, `[H5] Illusion phi mismatch: ${midAngles.phi}`);

    // [M5] frameCenter on Camera3D & Viewport3D + all 6 illusion* proxies on Viewport3D
    cam.frameCenter = [3, -4, 5];
    assert.deepEqual(cam.frameCenter, [3, -4, 5]);
    assert.deepEqual(cam.target, [3, -4, 5]);

    const vp3d = new Viewport3D();
    vp3d.frameCenter = [1, 2, 3];
    assert.deepEqual(vp3d.frameCenter, [1, 2, 3]);
    vp3d.illusionAmplitudePhi = 0.12;
    vp3d.illusionAmplitudeTheta = 0.34;
    vp3d.illusionOriginPhi = 0.9;
    vp3d.illusionOriginTheta = -0.3;
    vp3d.illusionStartTime = 1.0;
    vp3d.illusionEndTime = 5.0;
    assert.equal(vp3d.illusionAmplitudePhi, 0.12);
    assert.equal(vp3d.illusionAmplitudeTheta, 0.34);
    assert.equal(vp3d.illusionOriginPhi, 0.9);
    assert.equal(vp3d.illusionOriginTheta, -0.3);
    assert.equal(vp3d.illusionStartTime, 1.0);
    assert.equal(vp3d.illusionEndTime, 5.0);
    vp3d.illusionOriginPhi = null;
    vp3d.illusionOriginTheta = null;
    vp3d.illusionEndTime = null;
    assert.equal(vp3d.illusionOriginPhi, null);
    assert.equal(vp3d.illusionOriginTheta, null);
    assert.equal(vp3d.illusionEndTime, null);
    assert.throws(() => { vp3d.illusionEndTime = 0.5; }, RangeError);
    assert.throws(() => { vp3d.illusionAmplitudePhi = NaN; }, RangeError);

    // [M9] lookAt(target, { up }) WITHOUT eye honors up vector
    const camUp = new Camera3D({ phi: Math.PI * 0.5, theta: 0, gamma: 0 });
    camUp.lookAt([2, 3, 4], { up: [0, 1, 0] });
    const upBasis = camUp.getBasis(0);
    assert.deepEqual(camUp.target, [2, 3, 4]);
    assert.ok(
      vec3Dot(upBasis.up, [0, 1, 0]) > 0.999999,
      `[M9] lookAt(target, { up }) without eye must align basis.up with up, got ${JSON.stringify(upBasis.up)}`,
    );

    // [L7] Always validate focalLength & frameCenter even when aliases focalDistance/target are provided
    assert.throws(() => new Camera3D({ focalDistance: 12, focalLength: -1 }), RangeError);
    assert.throws(() => new Camera3D({ target: [0, 0, 0], frameCenter: [NaN, 0, 0] }), RangeError);
    assert.throws(() => camUp.setCameraOrientation({ focalDistance: 12, focalLength: 0 }), RangeError);
    assert.throws(() => camUp.setCameraOrientation({ target: [0, 0, 0], frameCenter: 'bad' }), TypeError);
  });

  it('[H6][M6] Spatial pan uses replaced Scene.setCamera() & post-bake Stage.setCamera() lazily captures initial state', () => {
    // [H6] Scene.setCamera removes old default camera & _resolveSpatialPanEvents uses active camera
    const scene = new Scene({ fps: 60 });
    const oldDefaultCam = scene.camera;
    const newCam = new MovingCamera({ x: -500, y: 0, zoom: 1 });
    scene.setCamera(newCam);
    assert.equal(scene.timeline._cameras.has(oldDefaultCam), false, '[H6] Old replaced camera must be unregistered');
    assert.equal(scene.timeline._cameras.has(newCam), true);

    const node = VectorPath.circle(40, { id: 'pan_target', x: 0, y: 0 });
    scene.add(node);
    scene.timeline.to(node, { opacity: 1 }, { at: 0, duration: 0.5, sfx: 'pop' });
    scene.timeline.bake();

    const sfxEv = scene.timeline.sfxEvents[0];
    assert.ok(
      sfxEv._resolvedPan > 0.3,
      `[H6] Node at x=0 with camera at x=-500 is on screen-right (pan > 0.3), got ${sfxEv._resolvedPan}`,
    );

    // [M6] Post-bake Stage.setCamera() lazily captures initial state so seeking back to frame 0 restores cleanly
    const st = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 2 });
    tl.registerRoot(st.root);
    tl.registerCamera(st.camera);
    tl.bake();

    const lateCam = new MovingCamera({ x: 75, y: -25 });
    lateCam.addUpdater((c, t) => { c.x = 75 + t * 200; });
    st.setCamera(lateCam);
    tl.evaluateFrame(60); // t = 1s -> x = 275
    assert.ok(Math.abs(lateCam.x - 275) < 1e-6);
    tl.evaluateFrame(0); // must reset to initial x = 75
    assert.equal(lateCam.x, 75);

    const lateMc = MultiCamera.splitHorizontal(new MovingCamera({ x: -120 }), new MovingCamera({ x: 120 }));
    lateMc.getViewport('left').camera.addUpdater((c, t) => { c.x = -120 + t * 300; });
    st.setCamera(lateMc);
    tl.evaluateFrame(60);
    assert.ok(Math.abs(lateMc.getViewport('left').camera.x - 180) < 1e-6);
    tl.evaluateFrame(0);
    assert.equal(lateMc.getViewport('left').camera.x, -120);
  });

  it('[M1][M4][M7][M8][L1][L2][L6][L8][L9] Multi-camera edge cases, copy stopTracking, viewport reset, custom-render filter & validation', () => {
    // [M1] StaticCamera only re-snapshots on unlocked->locked, validates finite pose, and MultiCamera reads effective pose
    const sc = new StaticCamera({ x: 100, y: -50, zoom: 1.5, rotation: 0.2 });
    sc.x = 9999;
    sc.shakeTrauma = 0.8;
    sc.driftAmp = 25;
    sc.setLocked(true); // already locked -> must NOT re-snapshot x=9999
    assert.equal(sc.getEffectivePose().x, 100);

    const mcStatic = new MultiCamera([new CameraViewport({ id: 's', camera: sc })]);
    assert.equal(mcStatic.x, 100);
    assert.equal(mcStatic.shakeTrauma, 0);
    assert.equal(mcStatic.driftAmp, 0);

    sc.setLocked(false);
    sc.zoom = 0;
    assert.throws(() => sc.setLocked(true), RangeError);
    assert.equal(sc.locked, false, '[M1] Failed validation in setLocked(true) must leave camera unlocked');
    sc.zoom = 2;
    sc.x = NaN;
    assert.throws(() => sc.setLocked(true), RangeError);
    sc.x = 250;
    sc.setLocked(true);
    assert.equal(sc.getEffectivePose().x, 250);
    assert.equal(sc.getEffectivePose().zoom, 2);

    // [M4] MovingCamera.copy({ copyUpdaters: true }).stopTracking() removes copied tracking updaters & keeps _savedState = null
    const targetDot = VectorPath.circle(30, { id: 'm4_dot', x: 100, y: 50 });
    const camTrack = new MovingCamera({ x: 0, y: 0 });
    camTrack.saveState();
    camTrack.trackNode(targetDot, { id: 'tr_main' });
    camTrack.autoZoom([targetDot], { id: 'az_main' });
    const camClone = camTrack.copy({ copyUpdaters: true });
    assert.equal(camClone.hasUpdaters(), true);
    assert.throws(() => camClone.restore(), /saveState/);
    camClone.stopTracking();
    assert.equal(camClone.hasUpdaters(), false, '[M4] cloned.stopTracking() must remove copied tracking updaters');
    assert.equal(camTrack.hasUpdaters(), true, '[M4] Original camera updaters must stay intact');

    // [M7] CameraViewport captureInitialState/resetToInitialState snapshots camera and nodeFilter
    const origCam = new MovingCamera({ x: 10 });
    const altCam = new MovingCamera({ x: 99 });
    const origFilter = (n) => n.id !== 'skip';
    const vpReset = new CameraViewport({ id: 'm7_vp', camera: origCam, nodeFilter: origFilter });
    vpReset.captureInitialState();
    vpReset.camera = altCam;
    vpReset.nodeFilter = null;
    vpReset.resetToInitialState();
    assert.equal(vpReset.camera, origCam, '[M7] resetToInitialState must restore original camera');
    assert.equal(vpReset.nodeFilter, origFilter, '[M7] resetToInitialState must restore original nodeFilter');

    // [M8] vp.nodeFilter honored inside custom-render() containers
    class CustomContainer extends Node {
      render(ctx, t, stage) {
        for (const ch of this.children) {
          ch.render(ctx, t, stage);
        }
      }
    }
    const drawnIds = [];
    class SpyNode extends Node {
      draw() {
        drawnIds.push(this.id);
      }
    }
    const stFilter = new Stage({ grainOpacity: 0, vignette: 0, radialGlow: 0 });
    const container = new CustomContainer({ id: 'custom_box' });
    container.add(new SpyNode({ id: 'allowed_child' }), new SpyNode({ id: 'blocked_child' }));
    stFilter.add(container);
    const vpFiltered = new CameraViewport({
      id: 'filtered_vp',
      nodeFilter: (n) => n.id !== 'blocked_child',
    });
    stFilter.setCamera(new MultiCamera([vpFiltered]));
    stFilter.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.deepEqual(drawnIds, ['allowed_child'], `[M8] Custom render() container must honor vp.nodeFilter, got ${JSON.stringify(drawnIds)}`);

    // [L1] addViewport({ id: null }) uses _vpAutoSeq instead of colliding 'vp_0'
    const mcAuto = new MultiCamera([{ id: null, width: 400, height: 300 }, { id: null, width: 400, height: 300 }]);
    assert.deepEqual(mcAuto.getViewports().map((v) => v.id), ['vp_0', 'vp_1']);

    // [L2] MovingCamera constructor validates frameHeight even when frameWidth is supplied
    assert.throws(() => new MovingCamera({ frameWidth: 960, frameHeight: -10 }), RangeError);
    assert.throws(() => new MovingCamera({ frameWidth: 960, frameHeight: NaN }), RangeError);

    // [L6] trackNode({ followRotation: true }) handles reflected & non-uniformly scaled parents
    const reflParent = new Group({ id: 'refl_p', scaleX: -1, scaleY: 1, rotation: 0 });
    const reflChild = VectorPath.rect(-20, -20, 40, 40, { id: 'refl_c', rotation: 0 });
    reflParent.add(reflChild);
    const camRefl = new MovingCamera();
    camRefl.trackNode(reflChild, { followRotation: true, immediate: true });
    assert.equal(camRefl.rotation, 0, `[L6] Reflected unrotated parent must not flip camera to -PI, got ${camRefl.rotation}`);

    const nonUnifParent = new Group({ id: 'nu_p', scaleX: 2, scaleY: 1, rotation: 0 });
    const nonUnifChild = VectorPath.rect(-20, -20, 40, 40, { id: 'nu_c', rotation: Math.PI / 4 });
    nonUnifParent.add(nonUnifChild);
    const camNu = new MovingCamera();
    camNu.trackNode(nonUnifChild, { followRotation: true, immediate: true });
    assert.ok(
      Math.abs(camNu.rotation - (-Math.PI / 4)) < 1e-12,
      `[L6] Non-uniform parent scale must not distort child rotation, got ${camNu.rotation}`,
    );

    // [L8] Replacing trackNode with same id cleans old _trackingHandles entry & frameWidth/frameHeight validate zoom
    const camL8 = new MovingCamera();
    camL8.trackNode(targetDot, { id: 'same_id' });
    camL8.trackNode(targetDot, { id: 'same_id' });
    assert.equal(camL8._trackingHandles.size, 1, '[L8] Stale tracking handle must be removed on id replacement');
    camL8.zoom = 0;
    assert.throws(() => camL8.frameWidth, RangeError);
    assert.throws(() => camL8.frameHeight, RangeError);
    camL8.zoom = NaN;
    assert.throws(() => camL8.frameWidth, RangeError);

    // [L9] pictureInPicture validates margin against width - pipWidth and height - pipHeight
    assert.throws(
      () => MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), {
        width: 1920,
        height: 1080,
        pipWidth: 480,
        pipHeight: 270,
        margin: 900,
      }),
      RangeError,
    );
    assert.throws(
      () => MultiCamera.pictureInPicture(new MovingCamera(), new MovingCamera(), {
        width: 1920,
        height: 1080,
        pipWidth: 480,
        pipHeight: 270,
        margin: 1500,
      }),
      RangeError,
    );
  });

  it('[H8] MathExpr._getPartLocalBounds temporarily clears rotated ancestor transforms during measurement', () => {
    const prevDoc = globalThis.document;
    const ancestor = {
      nodeType: 1,
      id: 'tmath_ancestor',
      isConnected: true,
      style: { transform: 'matrix(0.8, 0.6, -0.6, 0.8, 200, 100)' },
      parentNode: null,
    };
    const rootEl = {
      nodeType: 1,
      id: 'expr_el',
      isConnected: true,
      offsetWidth: 200,
      offsetHeight: 60,
      style: { transform: 'translate(10px, 0px)' },
      parentNode: ancestor,
      getBoundingClientRect() {
        // Simulate rotated AABB distortion if ancestor transform was NOT cleared
        if (ancestor.style.transform !== 'none') {
          return { left: 50, top: 10, width: 280, height: 180 };
        }
        return { left: 100, top: 200, width: 200, height: 60 };
      },
    };
    const partEl = {
      nodeType: 1,
      getBoundingClientRect() {
        if (ancestor.style.transform !== 'none') {
          return { left: 190, top: 95, width: 60, height: 55 };
        }
        return { left: 140, top: 210, width: 40, height: 30 };
      },
    };

    try {
      globalThis.document = { body: {}, documentElement: {} };
      const expr = new MathExpr({ latex: '\\htmlId{tok_a}{x} + 1' });
      expr._ensurePrepared();
      expr._domElement = rootEl;
      expr._ensureDomRendered = () => rootEl;
      expr._partElements.set('tok_a', partEl);

      const bounds = expr._getPartLocalBounds('tok_a');
      assert.deepEqual(bounds, { x: -60, y: -20, width: 40, height: 30 });
      assert.equal(ancestor.style.transform, 'matrix(0.8, 0.6, -0.6, 0.8, 200, 100)', 'Ancestor transform must be restored in finally');
      assert.equal(rootEl.style.transform, 'translate(10px, 0px)', 'Element transform must be restored in finally');
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('[Review] Deep regressions: MultiCamera auditSubBounds clipping/safe-margin, mixed-HUD zero self-overlap, collapsed viewport cleanup, primitive render() nodeFilter, Composition camera sync & CSS url( #id ) rescoping', async () => {
    // 1. [H7] Compound auditSubBounds clipping & safe-margin must NOT be silenced in MultiCamera
    const stSub = new Stage({ grainOpacity: 0 });
    const mcSub = MultiCamera.splitHorizontal(
      new MovingCamera({ x: 0, y: 0, zoom: 1 }),
      new MovingCamera({ x: 2000, y: 0, zoom: 1 }),
    );
    stSub.setCamera(mcSub);
    const compNode = new VectorPath({ id: 'mc_sub_clip_node', x: 0, y: 0 });
    compNode.getLocalBounds = () => ({ x: -100, y: -100, width: 200, height: 200 });
    compNode.getAuditSubBounds = () => [{ id: 'protruding_tick', x: 470, y: -20, width: 60, height: 40 }];
    stSub.add(compNode);
    const tlSub = new Timeline({ fps: 60, duration: 1 });
    tlSub.registerRoot(stSub.root);
    tlSub.registerCamera(mcSub);
    tlSub.bake();
    const subRep = auditSceneGeometry(stSub, tlSub, [0], { checkMomentum: false });
    assert.ok(
      subRep.violations.some((v) => v.rule === 'clipping' && v.nodeIds.includes('mc_sub_clip_node') && v.details.subBoundId === 'protruding_tick'),
      `Expected MultiCamera auditSubBounds clipping violation, got ${JSON.stringify(subRep.violations)}`,
    );

    // 2. [H7] Mixed-HUD MultiCamera must never report self-overlap for a HUD node appearing in both viewport and Stage HUD
    const stHudOv = new Stage({ grainOpacity: 0 });
    const mcHudOv = MultiCamera.splitHorizontal(new MovingCamera({ x: 0, y: 0 }), new MovingCamera({ x: 0, y: 0 }));
    mcHudOv.getViewport('left').includeHud = true;
    mcHudOv.getViewport('right').includeHud = false;
    stHudOv.setCamera(mcHudOv);
    stHudOv.addHud(VectorPath.rect(-300, -50, 600, 100, { id: 'mixed_hud_box', x: -240, y: 0 }));
    const tlHudOv = new Timeline({ fps: 60, duration: 1 });
    tlHudOv.registerRoot(stHudOv.root);
    tlHudOv.registerRoot(stHudOv.hud);
    tlHudOv.registerCamera(mcHudOv);
    tlHudOv.bake();
    const hudOvRep = auditSceneGeometry(stHudOv, tlHudOv, [0], { checkMomentum: false });
    const selfOverlaps = hudOvRep.violations.filter((v) => v.rule === 'overlap' && v.nodeIds[0] === v.nodeIds[1]);
    assert.deepEqual(selfOverlaps, [], `Mixed-HUD node must never self-overlap: ${JSON.stringify(selfOverlaps)}`);

    // 3. [H1][L3] Collapsing a viewport width to 0 removes its stale .fm-vp-math-layer container & clones
    const { mathLayer: collapseLayer, MockEl: CollapseEl } = createMockDomEnv();
    const stCollapse = new Stage({ mathLayer: collapseLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });
    const mcCollapse = MultiCamera.splitHorizontal(new MovingCamera(), new MovingCamera());
    stCollapse.setCamera(mcCollapse);
    const collapseNode = new Node({ id: 'collapse_eq' });
    const collapseEl = new CollapseEl('div');
    collapseNode.getDomElement = () => collapseEl;
    collapseNode.getLocalBounds = () => ({ x: -20, y: -10, width: 40, height: 20 });
    stCollapse.add(collapseNode);
    stCollapse.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    assert.equal(collapseLayer.querySelectorAll('.fm-vp-math-layer').length, 2);
    mcCollapse.getViewport('right').width = 0;
    stCollapse.renderFrame(createMockCanvasCtx(), 1 / 60, { frame: 1 });
    assert.equal(collapseLayer.querySelectorAll('.fm-vp-math-layer').length, 1);
    assert.equal(
      collapseLayer.children.some((c) => c.dataset?.viewportId === 'right'),
      false,
      'Collapsed 0-width viewport container must be removed cleanly',
    );

    // 4. [M8] Custom-render() primitives (ShutterMotionBlur, DataSeries, SystemArchitecture big-o) honor stage._activeNodeFilter
    const stPrim = new Stage({ grainOpacity: 0, vignette: 0, radialGlow: 0 });
    const ds = new DataSeries({ id: 'blocked_ds', candles: [{ open: 10, high: 15, low: 8, close: 12 }] });
    let dsDrawn = false;
    const origDsDraw = ds.draw.bind(ds);
    ds.draw = (...args) => { dsDrawn = true; return origDsDraw(...args); };
    const sys = new SystemArchitecture({
      id: 'blocked_sys',
      mode: 'big-o',
      curves: [{ label: 'O(n)', fn: (x) => x, color: PALETTE.accentAmber }],
    });
    let sysDrawn = false;
    const origSysDraw = sys.draw.bind(sys);
    sys.draw = (...args) => { sysDrawn = true; return origSysDraw(...args); };
    const blurWrap = new ShutterMotionBlur({ id: 'blur_parent', samples: 1 });
    blurWrap.add(ds, sys);
    stPrim.add(blurWrap);
    stPrim.setCamera(new MultiCamera([new CameraViewport({
      id: 'vp_filter_prim',
      nodeFilter: (n) => n.id !== 'blocked_ds' && n.id !== 'blocked_sys',
    })]));
    const noopCtx = new Proxy({}, {
      get: (_, prop) => (
        prop === 'measureText' ? () => ({ width: 10 })
          : prop === 'createRadialGradient' ? () => ({ addColorStop() {} })
            : () => {}
      ),
    });
    stPrim.renderFrame(noopCtx, 0, { frame: 0 });
    assert.equal(dsDrawn, false, 'DataSeries inside ShutterMotionBlur must honor vp.nodeFilter');
    assert.equal(sysDrawn, false, 'SystemArchitecture (big-o) inside ShutterMotionBlur must honor vp.nodeFilter');

    // 5. [H4][H6] Composition.setup() stage.setCamera() syncs timeline._cameras for spatial pan even on detached targets
    const compCam = new MovingCamera({ x: -500, y: 0, zoom: 1 });
    const compSync = new Composition({
      id: 'review_comp_cam_sync',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 30,
      setup(ctx) {
        ctx.stage.setCamera(compCam);
        const detached = { x: 0, y: 0 };
        ctx.timeline.to(detached, { x: 0 }, { at: 0, duration: 0.5, sfx: 'pop' });
      },
    });
    const compCtx = await compSync.setup();
    assert.equal(compCtx.timeline._cameras.has(compCam), true);
    assert.equal(compCtx.timeline._cameras.size, 1);
    assert.ok(compCtx.timeline.sfxEvents[0]._resolvedPan > 0.3);

    // 6. [H2] rescopeClonedDomIds handles whitespace inside url( #id ) and uppercase URL(#id)
    const { mathLayer: urlLayer, MockEl: UrlEl } = createMockDomEnv();
    const stUrl = new Stage({ mathLayer: urlLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });
    stUrl.setCamera(MultiCamera.splitHorizontal(new MovingCamera(), new MovingCamera()));
    const urlRoot = new UrlEl('div');
    const urlSvg = new UrlEl('svg');
    const urlGrad = new UrlEl('linearGradient');
    urlGrad.setAttribute('id', 'g_ws');
    urlSvg.appendChild(urlGrad);
    urlSvg.setAttribute('fill', 'url( #g_ws )');
    urlSvg.setAttribute('stroke', 'URL(#g_ws)');
    urlRoot.appendChild(urlSvg);
    const urlNode = new Node({ id: 'url_ws_node' });
    urlNode.getDomElement = () => urlRoot;
    urlNode.getLocalBounds = () => ({ x: -20, y: -10, width: 40, height: 20 });
    stUrl.add(urlNode);
    stUrl.renderFrame(createMockCanvasCtx(), 0, { frame: 0 });
    const rightVpLayer = urlLayer.querySelectorAll('.fm-vp-math-layer')[1];
    const clonedUrlSvg = rightVpLayer.children[0].children[0];
    assert.equal(clonedUrlSvg.getAttribute('fill'), 'url(#fm_vp_1_right_g_ws)');
    assert.equal(clonedUrlSvg.getAttribute('stroke'), 'url(#fm_vp_1_right_g_ws)');

    // 7. [M5] Viewport3D._capturePropSnapshot includes illusionAmplitudePhi/Theta for timeline tweening
    const vpSnap = new Viewport3D({ id: 'vp3d_amp_snap', illusionAmplitudePhi: 0.15, illusionAmplitudeTheta: 0.35 });
    const snap = vpSnap._capturePropSnapshot();
    assert.equal(snap.illusionAmplitudePhi, 0.15);
    assert.equal(snap.illusionAmplitudeTheta, 0.35);
  });
});
