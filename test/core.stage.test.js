import test from 'node:test';
import assert from 'node:assert/strict';
import { Stage } from '../src/core/stage.js';
import { Node, Group } from '../src/core/node.js';
import { LAYOUT } from '../src/core/palette.js';
import { ImpactFrameFX } from '../src/primitives/cinema-optics.js';
import { TimelineRuler } from '../src/primitives/timeline-ruler.js';

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    setLineDash(d) { ops.push(['setLineDash', d]); },
    beginPath() { ops.push(['beginPath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    stroke() { ops.push(['stroke']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createPattern() {
      return { isPattern: true };
    },
    drawImage() {
      ops.push(['drawImage']);
    },
  };
  return { ctx, ops };
}

test('Stage sorts world nodes by (parallax, zIndex), renders HUD via parallax=0, and draws rulerHeight grid line', () => {
  const stage = new Stage({ seed: 99, grainOpacity: 0.03 });
  const drawOrder = [];

  class TagNode extends Node {
    draw() {
      drawOrder.push(this.id);
    }
  }

  const fgLowZ = new TagNode({ id: 'fg_low', parallax: 1.0, zIndex: 1 });
  const bgHighZ = new TagNode({ id: 'bg_high', parallax: 0.25, zIndex: 100 });
  const fgHighZ = new TagNode({ id: 'fg_high', parallax: 1.0, zIndex: 5 });
  const hudNode = new TagNode({ id: 'hud_ruler', zIndex: 0 });

  stage.add(fgHighZ, bgHighZ, fgLowZ);
  stage.addHud(hudNode);

  const { ctx, ops } = createRecordingCtx();
  stage.renderFrame(ctx, 0, { showGrid: true });

  assert.deepEqual(drawOrder, ['bg_high', 'fg_low', 'fg_high', 'hud_ruler']);

  // Verify rulerHeight line y = 1080 - 132 = 948 was drawn in showGrid
  const rulerMove = ops.find((op) => op[0] === 'moveTo' && op[1] === 0 && op[2] === LAYOUT.height - LAYOUT.rulerHeight);
  assert.ok(rulerMove, 'Expected composition grid to draw TimelineRuler reserve line at H - rulerHeight');
});

test('Stage film grain generates deterministic Mulberry32 pixel tiles and composites when canvas exists', () => {
  const s1 = new Stage({ seed: 1234, grainOpacity: 0.025, grainSize: 32 });
  const s2 = new Stage({ seed: 1234, grainOpacity: 0.025, grainSize: 32 });
  const s3 = new Stage({ seed: 5678, grainOpacity: 0.025, grainSize: 32 });

  // Mock OffscreenCanvas to verify actual compositing pass in Node
  const prevOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
    }
    getContext() {
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (img) => {
          this.data.set(img.data);
        },
      };
    }
  };

  try {
    const { ctx, ops } = createRecordingCtx();
    s1.renderFrame(ctx, 0);
    s2._ensureGrainTile();
    s3._ensureGrainTile();

    assert.deepEqual(s1._grainPixels, s2._grainPixels);
    assert.notDeepEqual(s1._grainPixels, s3._grainPixels);
    // Pattern fillRect with globalAlpha = 0.025 must have executed
    const grainFill = ops.find((op) => op[0] === 'fillRect' && op[5]?.isPattern === true && op[6] === 0.025);
    assert.ok(grainFill, 'Expected film grain pattern composited at grainOpacity');
  } finally {
    if (prevOffscreen === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = prevOffscreen;
  }
});

test('Stage syncs #fm-math-layer DOM transforms, opacity, visibility, zIndex, and clipPath safely', () => {
  const appended = [];
  const fakeLayer = {
    appendChild(el) {
      el.parentNode = fakeLayer;
      appended.push(el);
    },
  };

  const fakeEl = {
    parentNode: null,
    offsetWidth: 200,
    offsetHeight: 100,
    style: {},
  };

  class MockMathNode extends Node {
    getLocalBounds() {
      return { x: -100, y: -50, width: 200, height: 100 };
    }
    getDomElement() {
      return fakeEl;
    }
  }

  const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0 });
  stage.camera.x = 100;
  stage.camera.zoom = 2;

  const mathNode = new MockMathNode({
    id: 'eq1',
    x: 100,
    y: 0,
    opacity: 0.75,
    clipRect: { x: -100, y: -50, width: 100, height: 100 },
  });
  stage.add(mathNode);

  const { ctx } = createRecordingCtx();
  stage.renderFrame(ctx, 0);

  assert.equal(appended.length, 1);
  assert.equal(fakeEl.style.position, 'absolute');
  assert.equal(fakeEl.style.transformOrigin, '0 0');
  // Camera centered at (100, 0) with zoom=2 puts node (100, 0) at screen center (960, 540) with scale 2
  assert.equal(fakeEl.style.transform, 'matrix(2, 0, 0, 2, 960, 540) translate(-50%, -50%)');
  assert.equal(fakeEl.style.opacity, '0.75');
  assert.equal(fakeEl.style.visibility, 'visible');
  assert.equal(fakeEl.style.clipPath, 'inset(0px 100px 0px 0px)');

  // Hidden node hides DOM element
  mathNode.visible = false;
  stage.renderFrame(ctx, 0);
  assert.equal(fakeEl.style.visibility, 'hidden');
  assert.equal(fakeEl.style.opacity, '0');
});

test('Stage._syncMathLayer propagates ancestor Group.clipRect (axis-aligned, disjoint, rotated) and inheritedParallax', () => {
  const fakeLayer = {
    appendChild(el) {
      el.parentNode = fakeLayer;
    },
  };

  class MockMathNode extends Node {
    constructor(opts = {}) {
      super(opts);
      this._domElement = {
        parentNode: null,
        offsetWidth: opts.width ?? 200,
        offsetHeight: opts.height ?? 100,
        style: {},
      };
    }
    getLocalBounds() {
      return {
        x: -(this._domElement.offsetWidth * 0.5),
        y: -(this._domElement.offsetHeight * 0.5),
        width: this._domElement.offsetWidth,
        height: this._domElement.offsetHeight,
      };
    }
    getDomElement() {
      return this._domElement;
    }
  }

  // 1. Axis-aligned ancestor clip intersection
  const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0 });
  stage.camera.x = 300;
  stage.camera.zoom = 2;

  const group = new Group({
    x: 0,
    y: 0,
    parallax: 0.5,
    clipRect: { x: -50, y: -50, width: 100, height: 100 },
  });
  const child = new MockMathNode({
    id: 'clipped_math',
    x: 20,
    y: 0,
    parallax: 0, // nested under stage.root -> must use inheritedParallax = 0.5
    clipRect: { x: -100, y: -25, width: 150, height: 50 },
  });
  group.add(child);
  stage.add(group);

  // Also test stage.hud.add(hudMath) with default parallax=1 -> must render at parallax=0
  const hudMath = new MockMathNode({ id: 'hud_math', x: 0, y: 0 });
  stage.hud.add(hudMath);

  const { ctx } = createRecordingCtx();
  stage.renderFrame(ctx, 0);

  // Ancestor clip in child local coords: [-70, 30] x [-50, 50]
  // Own clip in child local coords: [-100, 50] x [-25, 25]
  // Intersection: [-70, 30] x [-25, 25] -> top=25, right=70, bottom=25, left=30
  assert.equal(child._domElement.style.clipPath, 'inset(25px 70px 25px 30px)');

  // Check inheritedParallax=0.5 (camera x=300, zoom=2 -> z=sqrt(2), tx=960 + sqrt(2)*(20 - 300*0.5))
  const z = Math.sqrt(2);
  const expectedTx = 960 + z * (20 - 300 * 0.5);
  assert.ok(child._domElement.style.transform.includes(`matrix(${z}, 0, 0, ${z}, ${expectedTx}, 540)`));
  assert.equal(hudMath._domElement.style.transform, 'matrix(1, 0, 0, 1, 960, 540) translate(-50%, -50%)');

  // 2. Disjoint ancestor clip -> inset(50%)
  const disjointGroup = new Group({ x: 500, clipRect: { x: -10, y: -10, width: 20, height: 20 } });
  const disjointChild = new MockMathNode({ id: 'disjoint', x: 100, clipRect: { x: -10, y: -10, width: 20, height: 20 } });
  disjointGroup.add(disjointChild);
  stage.add(disjointGroup);
  stage.renderFrame(ctx, 0);
  assert.equal(disjointChild._domElement.style.clipPath, 'inset(50%)');

  // 3. Rotated/negatively-scaled ancestor clip -> polygon(...)
  const rotStage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0 });
  const rotGroup = new Group({
    rotation: Math.PI / 4,
    scaleX: -1,
    clipRect: { x: -40, y: -40, width: 80, height: 80 },
  });
  const rotChild = new MockMathNode({ id: 'rot_math', rotation: 0.2 });
  rotGroup.add(rotChild);
  rotStage.add(rotGroup);
  rotStage.renderFrame(ctx, 0);
  assert.ok(rotChild._domElement.style.clipPath.startsWith('polygon('), `Expected polygon clipPath, got ${rotChild._domElement.style.clipPath}`);
});

test('Stage renders root overlay ImpactFrameFX after parallax=1 world nodes and before HUD TimelineRuler while inverting #fm-math-layer', () => {
  const fakeLayer = {
    style: {},
    appendChild(el) { el.parentNode = fakeLayer; },
  };
  const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0, vignette: 0 });
  const drawOrder = [];

  class WorldProbe extends Node {
    draw() {
      drawOrder.push(this.id);
    }
  }

  const worldNode = new WorldProbe({ id: 'world_p1', parallax: 1.0, zIndex: 10 });
  const impact = new ImpactFrameFX({
    id: 'z1_impact',
    startFrame: 5,
    durationFrames: 2,
    overlay: true,
    rayCount: 2,
  });
  const origImpactDraw = impact.draw.bind(impact);
  impact.draw = (ctx, t, st) => {
    drawOrder.push('z1_impact');
    return origImpactDraw(ctx, t, st);
  };

  const ruler = new TimelineRuler({ id: 'hud_timeline_ruler', durationSec: 2 });
  const origRulerDraw = ruler.draw.bind(ruler);
  ruler.draw = (ctx, t, st) => {
    drawOrder.push('hud_timeline_ruler');
    return origRulerDraw(ctx, t, st);
  };

  const hudOverlay = new WorldProbe({ id: 'hud_overlay', overlay: true, zIndex: 1 });

  stage.add(worldNode, impact);
  stage.addHud(ruler, hudOverlay);

  const { ctx } = createRecordingCtx();
  ctx.closePath = () => {};
  ctx.fill = () => {};
  ctx.arc = () => {};
  ctx.fillText = () => {};
  ctx.measureText = () => ({ width: 20 });
  stage.renderFrame(ctx, 5 / 60, { frame: 5 });

  assert.deepEqual(drawOrder, ['world_p1', 'z1_impact', 'hud_timeline_ruler', 'hud_overlay']);
  assert.equal(fakeLayer.style.filter, 'invert(1)');

  drawOrder.length = 0;
  stage.renderFrame(ctx, 6 / 60, { frame: 6 });
  assert.deepEqual(drawOrder, ['world_p1', 'z1_impact', 'hud_timeline_ruler', 'hud_overlay']);
  assert.equal(fakeLayer.style.filter, '');
});
