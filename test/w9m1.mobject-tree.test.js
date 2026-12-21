import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PALETTE,
  LAYOUT,
  Node,
  Group,
  reflectPoint2D,
  Stage,
  Timeline,
  ValueTracker,
  Signal,
  AlwaysRedraw,
  alwaysRedraw,
  nextTo,
  alignTo,
  arrange,
  arrangeInGrid,
  toEdge,
  toCorner,
  moveTo,
  shift,
  scaleAboutPoint,
  rotateAboutPoint,
  reflectNode,
  Stack,
  FlexRow,
  FlexCol,
  VectorPath,
  alignPaths,
  morph,
  alignContours,
  morphPaths,
  MorphShape,
  linearGradient,
  radialGradient,
  isGradientDescriptor,
  resolveCanvasPaint,
  TextNode,
  MathExpr,
  DecimalNumber,
  Variable,
  Odometer,
  Camera3D,
  Viewport3D,
  ThreeDAxes,
  Arrow3D,
  ParametricSurface3D,
  TangentPlane3D,
  ShutterMotionBlur,
  ZoomedLens,
  Axes,
  ComplexPlane,
  NumberLine,
  GridWarp,
  Particles,
  ShowPassingFlash,
  MathGraph,
  DiGraph,
  MatrixNode,
  VectorField2D,
  TracedPath,
  FourierEpicycles,
  SecantSlopeGroup,
  TaylorApproximation,
  AlgoTrace,
  TransformMatchingMath,
  MathDerivation,
  HighlightBox,
  PhysicsWorld2D,
  indicate,
  replacementTransform,
  transformFromCopy,
  transformMatchingShapes,
  auditSceneGeometry,
} from '../src/index.js';
import * as AllExports from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

class BoxNode extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'box', ...opts });
    this.width = opts.width ?? 100;
    this.height = opts.height ?? 60;
    this.tag = opts.tag ?? '';
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  draw(ctx) {
    if (ctx && typeof ctx.fillRect === 'function') {
      ctx.fillRect(-this.width * 0.5, -this.height * 0.5, this.width, this.height);
    }
  }
}

function createGradientMockCtx(log = []) {
  const stack = [];
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    font: '36px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
        shadowColor: this.shadowColor,
        shadowBlur: this.shadowBlur,
      });
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(this, prev);
    },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    closePath() {},
    rect() {},
    clip() {},
    arc() {},
    setLineDash() {},
    fillRect() {},
    strokeRect() {},
    fill(rule) {
      log.push({ op: 'fill', fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, rule });
    },
    stroke() {
      log.push({ op: 'stroke', strokeStyle: this.strokeStyle, globalAlpha: this.globalAlpha, lineWidth: this.lineWidth });
    },
    fillText(str, x, y) {
      log.push({ op: 'fillText', str, x, y, fillStyle: this.fillStyle, globalAlpha: this.globalAlpha });
    },
    strokeText(str, x, y) {
      log.push({ op: 'strokeText', str, x, y, strokeStyle: this.strokeStyle, globalAlpha: this.globalAlpha });
    },
    createLinearGradient(x0, y0, x1, y1) {
      const stops = [];
      return {
        kind: 'linear',
        x0,
        y0,
        x1,
        y1,
        stops,
        addColorStop(offset, color) {
          stops.push({ offset, color });
        },
      };
    },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      return {
        kind: 'radial',
        x0,
        y0,
        r0,
        x1,
        y1,
        r1,
        stops,
        addColorStop(offset, color) {
          stops.push({ offset, color });
        },
      };
    },
  };
}

test('W9-M1: General Mobject tree ops (submobjects, getFamily, addToBack, variadic remove with recursive _stage detach, clear)', () => {
  const stage = new Stage();
  const root = new Group({ id: 'root_g' });
  const a = new BoxNode({ id: 'a' });
  const b = new BoxNode({ id: 'b' });
  const sub = new Group({ id: 'sub_g' });
  const leafPath = VectorPath.rect(-20, -20, 40, 40, { id: 'leaf_path' });
  const emptyPath = new VectorPath({ id: 'empty_path', segments: [] });
  const customPointNode = new Node({ id: 'custom_pt' });
  customPointNode.getPointAt = () => ({ x: 0, y: 0 });
  const textLeaf = new TextNode({ id: 'txt_leaf', text: 'Xin chào' });

  sub.add(leafPath, emptyPath, customPointNode, textLeaf);
  root.add(a, sub);
  stage.add(root);

  // submobjects & getSubmobjects return non-aliasing shallow arrays
  const subs = root.submobjects;
  assert.deepEqual(subs.map((n) => n.id), ['a', 'sub_g']);
  subs.push(b);
  assert.equal(root.children.length, 2);
  assert.deepEqual(root.getSubmobjects().map((n) => n.id), ['a', 'sub_g']);

  // getFamily pre-order deduplication & options
  const fullFamily = root.getFamily();
  assert.deepEqual(
    fullFamily.map((n) => n.id),
    ['root_g', 'a', 'sub_g', 'leaf_path', 'empty_path', 'custom_pt', 'txt_leaf'],
  );
  const noSelf = root.getFamily({ includeSelf: false });
  assert.deepEqual(
    noSelf.map((n) => n.id),
    ['a', 'sub_g', 'leaf_path', 'empty_path', 'custom_pt', 'txt_leaf'],
  );
  const pointsOnly = root.getFamily({ withPointsOnly: true });
  assert.deepEqual(pointsOnly.map((n) => n.id), ['leaf_path', 'custom_pt']);

  // addToBack prepends in order & detaches from previous parent
  const other = new Group({ id: 'other' });
  other.add(b);
  assert.equal(b.parent, other);
  const c = new BoxNode({ id: 'c' });
  root.addToBack(b, c);
  assert.deepEqual(root.children.map((n) => n.id), ['b', 'c', 'a', 'sub_g']);
  assert.equal(other.children.length, 0);
  assert.equal(b.parent, root);
  assert.equal(b._stage, stage);
  assert.equal(c._stage, stage);

  // Cycle & type guards on addToBack
  assert.throws(() => root.addToBack(root), RangeError);
  assert.throws(() => sub.addToBack(root), RangeError);
  assert.throws(() => root.addToBack({ notANode: true }), TypeError);

  // Variadic remove detaches parent AND recursively clears _stage across removed subtrees
  assert.equal(sub._stage, stage);
  assert.equal(leafPath._stage, stage);
  assert.equal(textLeaf._stage, stage);

  root.remove(a, sub);
  assert.deepEqual(root.children.map((n) => n.id), ['b', 'c']);
  assert.equal(a.parent, null);
  assert.equal(a._stage, null);
  assert.equal(sub.parent, null);
  assert.equal(sub._stage, null);
  assert.equal(leafPath._stage, null);
  assert.equal(emptyPath._stage, null);
  assert.equal(textLeaf._stage, null);

  // clear() detaches all remaining children cleanly and returns this
  assert.strictEqual(root.clear(), root);
  assert.equal(root.children.length, 0);
  assert.equal(b.parent, null);
  assert.equal(b._stage, null);
  assert.equal(c.parent, null);
  assert.equal(c._stage, null);
});

test('W9-M1: Deep copy & subclass isolation across Node, Group, VectorPath, MathExpr, TextNode, AlwaysRedraw, Viewport3D, updaters & signals', () => {
  const stage = new Stage();

  // 1. Node/Group deep vs shallow copy + updaters + signal sharing/cloning
  const tracker = new ValueTracker(42, { name: 'v', min: 0, max: 100, step: 1 });
  const readout = new DecimalNumber({ id: 'ro_orig', value: tracker, decimals: 1, x: 50, y: 20 });
  const rawSigNode = new BoxNode({ id: 'sig_node', x: 10, y: 10 });
  rawSigNode._valueSignal = new Signal({ count: 3 }, { name: 's' });

  const parent = new Group({ id: 'grp_orig', x: 100, y: -40 });
  parent.addUpdater((n, t) => { n.x = t * 10; }, { priority: 5, id: 'move_u' });
  parent.add(readout, rawSigNode);
  stage.add(parent);

  // Shallow copy (deep: false, copyUpdaters: false)
  const shallow = parent.copy({ deep: false });
  assert.ok(shallow instanceof Group);
  assert.equal(shallow.parent, null);
  assert.equal(shallow._stage, null);
  assert.notEqual(shallow.id, parent.id);
  assert.equal(shallow._explicitId, false);
  assert.equal(shallow.children.length, 0);
  assert.equal(shallow._updaters.length, 0);

  // Deep copy with shared signals (default cloneSignals: false) & copied updaters
  const deepShared = parent.deepCopy({ copyUpdaters: true, id: 'grp_clone' });
  assert.equal(deepShared.id, 'grp_clone');
  assert.equal(deepShared._explicitId, true);
  assert.equal(deepShared.children.length, 2);
  assert.equal(deepShared._updaters.length, 1);
  assert.equal(deepShared._updaters[0].regOrder, null);
  assert.strictEqual(deepShared.children[0]._valueSignal, tracker);
  tracker.setValue(77);
  assert.equal(deepShared.children[0].value, 77);

  // Deep copy with independent cloned signals (cloneSignals: true)
  const deepClonedSig = parent.copy({ deep: true, cloneSignals: true });
  const clonedReadout = deepClonedSig.children[0];
  assert.notStrictEqual(clonedReadout._valueSignal, tracker);
  assert.ok(clonedReadout._valueSignal instanceof ValueTracker);
  assert.equal(clonedReadout.value, 77);
  tracker.setValue(99);
  assert.equal(readout.value, 99);
  assert.equal(clonedReadout.value, 77); // completely isolated!

  // 2. VectorPath copy/clone isolates segments, gradients, AND children
  const gradFill = linearGradient({
    x0: 0,
    y0: 0,
    x1: 1,
    y1: 0,
    stops: [
      { offset: 0, color: PALETTE.accentAmber },
      { offset: 1, color: PALETTE.accentSlate },
    ],
  });
  const vp = VectorPath.rect(-50, -30, 100, 60, {
    id: 'vp_orig',
    fill: gradFill,
    stroke: PALETTE.inkPure,
    strokeWidth: 3,
  });
  vp.add(new BoxNode({ id: 'vp_child', x: 5, y: 5 }));
  const vpCopy = vp.copy();
  assert.ok(vpCopy instanceof VectorPath);
  assert.notEqual(vpCopy.id, vp.id);
  assert.equal(vpCopy.children.length, 1);
  assert.notStrictEqual(vpCopy.children[0], vp.children[0]);
  vpCopy.segments[0][0].x = 9999;
  vpCopy.fill.stops[0].color = '#FFFFFF';
  assert.equal(vp.segments[0][0].x, -50);
  assert.equal(vp.fill.stops[0].color, PALETTE.accentAmber);

  // 3. MathExpr copy guarantees ZERO DOM/cache aliasing
  const eq = new MathExpr({
    id: 'eq_orig',
    latex: 'e^{i\\pi} + 1 = 0',
    fontSize: 48,
    color: PALETTE.inkPure,
    substringsToIsolate: ['\\pi'],
    partColors: { '\\pi': PALETTE.accentAmber },
    partStyles: { '\\pi': { scale: 1.2 } },
    macros: { '\\R': '\\mathbb{R}' },
  });
  // Simulate attached browser DOM refs on original
  eq._domElement = { nodeType: 1, nodeName: 'DIV', style: {} };
  eq._contentElement = { nodeType: 1, nodeName: 'DIV', style: {} };
  eq._partElements.set('p0', { nodeType: 1, nodeName: 'SPAN', style: {} });
  eq._styledPartEls.add(eq._partElements.get('p0'));
  eq._writeLeafEls.push({ nodeType: 1, nodeName: 'SPAN', style: {} });
  eq._fmClipWrappers = [{ nodeType: 1, nodeName: 'DIV' }];

  const eqCopy = eq.copy({ id: 'eq_clone' });
  assert.ok(eqCopy instanceof MathExpr);
  assert.equal(eqCopy.id, 'eq_clone');
  assert.equal(eqCopy.latex, eq.latex);
  assert.equal(eqCopy._domElement, null);
  assert.equal(eqCopy._contentElement, null);
  assert.equal(eqCopy._partElements.size, 0);
  assert.equal(eqCopy._styledPartEls.size, 0);
  assert.equal(eqCopy._writeLeafEls.length, 0);
  assert.equal(eqCopy._fmClipWrappers, null);
  eqCopy.partColors['\\pi'] = PALETTE.accentSlate;
  eqCopy.partStyles['\\pi'].scale = 2.0;
  eqCopy.macros['\\R'] = '\\mathbf{R}';
  assert.equal(eq.partColors['\\pi'], PALETTE.accentAmber);
  assert.equal(eq.partStyles['\\pi'].scale, 1.2);
  assert.equal(eq.macros['\\R'], '\\mathbb{R}');

  // 4. TextNode copy isolates spans & gradient fill
  const txt = new TextNode({
    id: 'txt_orig',
    text: 'Đạo hàm tức thời',
    spans: [{ text: 'Đạo hàm', color: PALETTE.accentAmber }, { text: ' tức thời' }],
    fill: linearGradient({ stops: [[0, '#FFFFFF'], [1, PALETTE.accentSlate]] }),
    fontSize: 40,
  });
  const txtCopy = txt.copy();
  assert.ok(txtCopy instanceof TextNode);
  assert.equal(txtCopy.text, txt.text);
  txtCopy.spans[0].color = '#000000';
  txtCopy.fill.stops[1].color = '#FFFFFF';
  assert.equal(txt.spans[0].color, PALETTE.accentAmber);
  assert.equal(txt.fill.stops[1].color, PALETTE.accentSlate);

  // 5. AlwaysRedraw copy resets build state & rebuilds independently
  let buildCounter = 0;
  const ar = alwaysRedraw(
    (t) => new BoxNode({ x: t * 100, width: 20 + (++buildCounter) }),
    { id: 'ar_orig', keyFn: (t) => Math.round(t * 10) },
  );
  assert.equal(ar._hasBuiltOnce, true);
  assert.equal(ar.children.length, 1);
  const arCopy = ar.copy();
  assert.ok(arCopy instanceof AlwaysRedraw);
  assert.equal(arCopy._hasBuiltOnce, false);
  assert.equal(arCopy._lastKey, undefined);
  assert.equal(arCopy._protectedChildren, null);
  assert.equal(arCopy.children.length, 0);
  arCopy.rebuild(2.5, 150);
  assert.equal(arCopy._hasBuiltOnce, true);
  assert.equal(arCopy.children.length, 1);
  assert.notStrictEqual(arCopy.children[0], ar.children[0]);
  assert.equal(arCopy.children[0].x, 250);
  assert.equal(ar.children[0].x, 0);

  // 6. Viewport3D copy deep-clones camera3d and objects3d independently
  const axes3d = new ThreeDAxes({ xRange: [-2, 2, 1], yRange: [-2, 2, 1], zRange: [-2, 2, 1] });
  const surface = new ParametricSurface3D({ preset: 'saddle', uSteps: 6, vSteps: 6 });
  const tangent = new TangentPlane3D({ zFn: (x, y) => 0.35 * (x * x - y * y), u0: 0.5, v0: -0.5 });
  const vp3 = new Viewport3D({
    id: 'vp3_orig',
    width: 600,
    height: 400,
    phi: 1.1,
    theta: -0.7,
    target: [1, 2, 3],
    objects3d: [axes3d, surface, tangent],
  });
  const vp3Copy = vp3.copy();
  assert.ok(vp3Copy instanceof Viewport3D);
  assert.ok(vp3Copy.camera3d instanceof Camera3D);
  assert.notStrictEqual(vp3Copy.camera3d, vp3.camera3d);
  assert.equal(vp3Copy.objects3d.length, 3);
  assert.notStrictEqual(vp3Copy.objects3d[0], vp3.objects3d[0]);
  assert.notStrictEqual(vp3Copy.objects3d[1], vp3.objects3d[1]);
  assert.notStrictEqual(vp3Copy.objects3d[2], vp3.objects3d[2]);

  vp3Copy.camera3d.phi = 0.2;
  vp3Copy.camera3d.target[0] = 99;
  vp3Copy.objects3d[2].u0 = 1.5;
  assert.equal(vp3.camera3d.phi, 1.1);
  assert.equal(vp3.camera3d.target[0], 1);
  assert.equal(vp3.objects3d[2].u0, 0.5);
});

test('W9-M1: Geometric anchor queries (getCenter, getEdgeCenter, getCorner, getCriticalPoint) in world and local space', () => {
  const g = new Group({ x: 100, y: 50, scaleX: 2, scaleY: 2 });
  const box = new BoxNode({ x: 25, y: -10, width: 40, height: 20 });
  g.add(box);

  // Local bounds of box: [-20..20] x [-10..10]
  assert.deepEqual(box.getCenter({ world: false }), { x: 0, y: 0 });
  assert.deepEqual(box.getEdgeCenter('top', { world: false }), { x: 0, y: -10 });
  assert.deepEqual(box.getEdgeCenter([0, -1], { world: false }), { x: 0, y: -10 });
  assert.deepEqual(box.getEdgeCenter('right', { world: false }), { x: 20, y: 0 });
  assert.deepEqual(box.getEdgeCenter({ x: -1, y: 0 }, { world: false }), { x: -20, y: 0 });
  assert.deepEqual(box.getCorner('tl', { world: false }), { x: -20, y: -10 });
  assert.deepEqual(box.getCorner('ur', { world: false }), { x: 20, y: -10 });
  assert.deepEqual(box.getCorner([-1, 1], { world: false }), { x: -20, y: 10 });
  assert.deepEqual(box.getCorner('bottom-right', { world: false }), { x: 20, y: 10 });
  assert.deepEqual(box.getCriticalPoint([0, 0], { world: false }), { x: 0, y: 0 });
  assert.deepEqual(box.getCriticalPoint('center', { world: false }), { x: 0, y: 0 });

  // World bounds: center = (100 + 50, 50 - 20) = (150, 30), half = (40, 20) -> [110..190] x [10..50]
  assert.deepEqual(box.getCenter(), { x: 150, y: 30 });
  assert.deepEqual(box.getEdgeCenter('up'), { x: 150, y: 10 });
  assert.deepEqual(box.getEdgeCenter('down'), { x: 150, y: 50 });
  assert.deepEqual(box.getEdgeCenter([1, 0]), { x: 190, y: 30 });
  assert.deepEqual(box.getCorner('UL'), { x: 110, y: 10 });
  assert.deepEqual(box.getCorner([1, 1]), { x: 190, y: 50 });
  assert.deepEqual(box.getCriticalPoint([-3, 0]), { x: 110, y: 30 });

  // Loud error checks
  assert.throws(() => box.getEdgeCenter([0, 0]), RangeError);
  assert.throws(() => box.getEdgeCenter('diagonal'), RangeError);
  assert.throws(() => box.getCorner('left'), RangeError);
  assert.throws(() => box.getCorner([1, 0]), RangeError);
  assert.throws(() => box.getCriticalPoint([NaN, 0]), RangeError);
});

test('W9-M1: setStyle inheritance, gradient cloning per sibling, convenience setters, and loud validation', () => {
  const g = new Group();
  const p1 = VectorPath.circle(40, { stroke: PALETTE.inkPure, fill: null });
  const p2 = VectorPath.rect(-20, -20, 40, 40, { stroke: PALETTE.inkPure, fill: PALETTE.inkSubtle });
  const txt = new TextNode({ text: 'Tiêu đề' });
  g.add(p1, p2, txt);

  const grad = linearGradient({
    stops: [
      { offset: 0, color: PALETTE.accentAmber },
      { offset: 1, color: PALETTE.inkPure },
    ],
  });

  // Family style inheritance clones gradients & lineDash independently per node
  assert.strictEqual(g.setStyle({
    fill: grad,
    stroke: PALETTE.accentSlate,
    strokeWidth: 4,
    fillOpacity: 0.8,
    strokeOpacity: 0.9,
    lineDash: [6, 4],
    lineCap: 'square',
    lineJoin: 'bevel',
    glowBlur: 12,
    glowColor: PALETTE.accentAmber,
  }), g);

  assert.notStrictEqual(p1.fill, p2.fill);
  assert.notStrictEqual(p1.lineDash, p2.lineDash);
  p1.fill.stops[0].color = '#000000';
  p1.lineDash.push(99);
  assert.equal(p2.fill.stops[0].color, PALETTE.accentAmber);
  assert.deepEqual(p2.lineDash, [6, 4]);
  assert.equal(p2.strokeWidth, 4);
  assert.equal(p2.fillOpacity, 0.8);
  assert.equal(p2.strokeOpacity, 0.9);
  assert.equal(p2.lineCap, 'square');
  assert.equal(p2.lineJoin, 'bevel');
  assert.equal(p2.glowBlur, 12);

  // family: false updates only receiver
  g.setOpacity(0.5, { family: false });
  assert.equal(g.opacity, 0.5);
  assert.equal(p1.opacity, 1);

  // Convenience setters
  p1.setFill(null, { opacity: 0.25, family: false });
  assert.equal(p1.fill, null);
  assert.equal(p1.fillOpacity, 0.25);

  p1.setColor(PALETTE.accentAmber);
  assert.equal(p1.stroke, PALETTE.accentAmber);
  assert.equal(p1.fill, null); // stroke-only path stays unfilled

  p2.setColor(PALETTE.accentSlate);
  assert.equal(p2.stroke, PALETTE.accentSlate);
  assert.equal(p2.fill, PALETTE.accentSlate); // filled path updates fill too

  p1.setStroke('#FFFFFF', { width: 2.5, opacity: 0.6 });
  assert.equal(p1.stroke, '#FFFFFF');
  assert.equal(p1.strokeWidth, 2.5);
  assert.equal(p1.strokeOpacity, 0.6);

  // Loud validation
  assert.throws(() => g.setStyle(null), TypeError);
  assert.throws(() => g.setStyle([]), TypeError);
  assert.throws(() => g.setStyle({ opacity: 1.5 }), RangeError);
  assert.throws(() => g.setStyle({ strokeWidth: -1 }), RangeError);
  assert.throws(() => g.setStyle({ lineCap: 'sharp' }), RangeError);
  assert.throws(() => g.setStyle({ lineJoin: 'flat' }), RangeError);
  assert.throws(() => g.setStyle({ lineDash: '4,4' }), TypeError);
  assert.throws(() => g.setStyle({ lineDash: [-2] }), RangeError);
});

test('W9-M1: setZIndex, NaN-safe zIndex sorting, and Stage zIndexMode local vs global (Canvas2D + #fm-math-layer + stacking contexts)', () => {
  assert.throws(() => new Stage({ zIndexMode: 'invalid' }), RangeError);

  const buildScene = (zIndexMode) => {
    const drawOrder = [];
    const appended = [];
    const fakeLayer = {
      style: {},
      children: [],
      appendChild(el) {
        if (!this.children.includes(el)) this.children.push(el);
        el.parentNode = fakeLayer;
        appended.push(el);
      },
    };
    const stage = new Stage({ zIndexMode, mathLayer: fakeLayer, grainOpacity: 0, vignette: 0, radialGlow: 0 });

    class Probe extends Node {
      constructor(opts = {}) {
        super(opts);
        if (opts.withMathDom) {
          this._domElement = {
            id: `dom_${this.id}`,
            parentNode: null,
            offsetWidth: 100,
            offsetHeight: 40,
            style: {},
          };
        }
      }
      getLocalBounds() {
        return { x: -50, y: -20, width: 100, height: 40 };
      }
      getDomElement() {
        return this._domElement ?? null;
      }
      draw() {
        if (!inLens) {
          drawOrder.push(this.id);
        }
      }
    }

    let inLens = false;

    // Transparent Group A containing low-z (1) and high-z (20) + AlwaysRedraw pass-through (z=15)
    const gA = new Group({ id: 'gA', zIndex: 0 });
    const aLow = new Probe({ id: 'a_low', zIndex: 1, withMathDom: true });
    const aHigh = new Probe({ id: 'a_high', zIndex: 20, withMathDom: true });
    const ar = alwaysRedraw(() => new Probe({ id: 'ar_z15', zIndex: 15, withMathDom: true }), { id: 'ar_wrap' });
    gA.add(aLow, aHigh, ar);

    // Transparent Group B containing mid-z (10)
    const gB = new Group({ id: 'gB', zIndex: 0 });
    const bMid = new Probe({ id: 'b_mid', zIndex: 10, withMathDom: true });
    const bNan = new Probe({ id: 'b_nan', zIndex: NaN }); // NaN-safe -> treated as 0
    gB.add(bMid, bNan);

    // Stacking context Group C (opacity < 1 at zIndex 5) traps its zIndex=999 child!
    const gOpacity = new Group({ id: 'g_opacity', zIndex: 5, opacity: 0.75 });
    const cTrapped = new Probe({ id: 'c_trapped_op', zIndex: 999, withMathDom: true });
    gOpacity.add(cTrapped);

    // Stacking context Group D (clipRect at zIndex 6) traps its zIndex=888 child!
    const gClip = new Group({ id: 'g_clip', zIndex: 6, clipRect: { x: -80, y: -80, width: 160, height: 160 } });
    const dTrapped = new Probe({ id: 'd_trapped_clip', zIndex: 888 });
    gClip.add(dTrapped);

    // Stacking context ShutterMotionBlur at zIndex 7 traps zIndex=777 child
    const gShutter = new ShutterMotionBlur({ id: 'g_shutter', zIndex: 7, samples: 1 });
    const sTrapped = new Probe({ id: 's_trapped', zIndex: 777 });
    gShutter.add(sTrapped);

    // Stacking context ZoomedLens at zIndex 8 traps zIndex=666 child
    const gLens = new ZoomedLens({ id: 'g_lens', zIndex: 8, parallax: 1, target: aLow });
    const origLensDraw = gLens.draw.bind(gLens);
    gLens.draw = (ctxArg, tArg, stArg) => {
      inLens = true;
      try {
        return origLensDraw(ctxArg, tArg, stArg);
      } finally {
        inLens = false;
      }
    };
    const lTrapped = new Probe({ id: 'l_trapped', zIndex: 666 });
    gLens.add(lTrapped);

    // Stacking contexts: clipShape, blendMode !== 'source-over', and glowBlur > 0 at zIndex 9
    const gClipShape = new Group({ id: 'g_clipshape', zIndex: 9, clipShape: { type: 'circle', cx: 0, cy: 0, r: 60 } });
    const csTrapped = new Probe({ id: 'cs_trapped', zIndex: 555 });
    gClipShape.add(csTrapped);

    const gBlend = new Group({ id: 'g_blend', zIndex: 9, blendMode: 'screen' });
    const blTrapped = new Probe({ id: 'bl_trapped', zIndex: 554 });
    gBlend.add(blTrapped);

    const gGlow = new Group({ id: 'g_glow', zIndex: 9, glowColor: PALETTE.accentAmber, glowBlur: 12 });
    const glTrapped = new Probe({ id: 'gl_trapped', zIndex: 553 });
    gGlow.add(glTrapped);

    // Hidden math node must stay visibility: hidden
    const hiddenMath = new Probe({ id: 'hidden_m', zIndex: 30, visible: false, withMathDom: true });

    stage.add(gA, gB, gOpacity, gClip, gShutter, gLens, gClipShape, gBlend, gGlow, hiddenMath);

    const ctx = createGradientMockCtx();
    stage.renderFrame(ctx, 0);

    return {
      stage,
      drawOrder,
      nodes: { aLow, aHigh, bMid, cTrapped, hiddenMath, ar },
    };
  };

  // Local mode preserves Wave 1-8 group-local order
  const localRes = buildScene('local');
  assert.deepEqual(
    localRes.drawOrder,
    ['ar_z15', 'a_low', 'a_high', 'b_nan', 'b_mid', 'c_trapped_op', 'd_trapped_clip', 's_trapped', 'l_trapped', 'cs_trapped', 'bl_trapped', 'gl_trapped'],
  );

  // Global mode flattens transparent Groups & AlwaysRedraw while respecting stacking contexts!
  // Expected global z order:
  // b_nan (0) -> a_low (1) -> g_opacity (5) -> g_clip (6) -> g_shutter (7) -> g_lens (8) -> g_clipshape/g_blend/g_glow (9, treeOrder) -> b_mid (10) -> ar_z15 (15) -> a_high (20)
  const globalRes = buildScene('global');
  assert.deepEqual(
    globalRes.drawOrder,
    ['b_nan', 'a_low', 'c_trapped_op', 'd_trapped_clip', 's_trapped', 'l_trapped', 'cs_trapped', 'bl_trapped', 'gl_trapped', 'b_mid', 'ar_z15', 'a_high'],
  );

  // DOM #fm-math-layer zIndex order matches Canvas2D global order!
  const zLow = Number(globalRes.nodes.aLow._domElement.style.zIndex);
  const zTrapped = Number(globalRes.nodes.cTrapped._domElement.style.zIndex);
  const zMid = Number(globalRes.nodes.bMid._domElement.style.zIndex);
  const zAr = Number(globalRes.nodes.ar.children[0]._domElement.style.zIndex);
  const zHigh = Number(globalRes.nodes.aHigh._domElement.style.zIndex);
  assert.ok(zLow < zTrapped && zTrapped < zMid && zMid < zAr && zAr < zHigh,
    `Expected strictly ascending DOM zIndex: ${[zLow, zTrapped, zMid, zAr, zHigh].join(' < ')}`);
  assert.equal(globalRes.nodes.hiddenMath._domElement.style.visibility, 'hidden');

  // setZIndex family propagation & validation
  const g = new Group();
  const c1 = new BoxNode();
  const c2 = new BoxNode();
  g.add(c1, c2);
  g.setZIndex(12);
  assert.equal(g.zIndex, 12);
  assert.equal(c1.zIndex, 12);
  assert.equal(c2.zIndex, 12);
  g.setZIndex(3, { family: false });
  assert.equal(g.zIndex, 3);
  assert.equal(c1.zIndex, 12);
  assert.throws(() => g.setZIndex(NaN), RangeError);
  assert.throws(() => g.setZIndex(Infinity), RangeError);
});

test('W9-M1: Serializable Canvas2D gradients, rendering, Timeline & indicate interpolation (chaos-seek), and VisualAuditor accent-budget', () => {
  // Validation checks
  assert.throws(() => linearGradient({ stops: [{ offset: 0, color: '#FFFFFF' }] }), RangeError);
  assert.throws(() => linearGradient({ stops: [{ offset: -0.1, color: '#FFFFFF' }, { offset: 1, color: '#000000' }] }), RangeError);
  assert.throws(() => linearGradient({ stops: [{ offset: 0, color: 'not-a-color' }, { offset: 1, color: '#000000' }] }), TypeError);
  assert.throws(() => linearGradient({ units: 'screen', stops: [[0, '#FFF'], [1, '#000']] }), RangeError);
  assert.throws(() => radialGradient({ r0: -1, r1: 0.5, stops: [[0, '#FFF'], [1, '#000']] }), RangeError);
  assert.throws(() => radialGradient({ r0: 0, r1: 0, stops: [[0, '#FFF'], [1, '#000']] }), RangeError);

  const linAngle = linearGradient({
    angle: Math.PI / 2,
    stops: [
      [1, PALETTE.accentSlate],
      [0, PALETTE.accentAmber],
    ],
  });
  assert.equal(isGradientDescriptor(linAngle), true);
  assert.equal(isGradientDescriptor('#FFFFFF'), false);
  assert.equal(linAngle.__fmGradient, 'linear');
  // Stops sorted ascending by offset
  assert.equal(linAngle.stops[0].offset, 0);
  assert.equal(linAngle.stops[0].color, PALETTE.accentAmber);
  assert.ok(Math.abs(linAngle.x0 - 0.5) < 1e-9);
  assert.ok(Math.abs(linAngle.y0 - 0) < 1e-9);
  assert.ok(Math.abs(linAngle.x1 - 0.5) < 1e-9);
  assert.ok(Math.abs(linAngle.y1 - 1) < 1e-9);

  const rad = radialGradient({
    x0: 0.5,
    y0: 0.5,
    r0: 0.05,
    r1: 0.5,
    stops: [
      { offset: 0, color: '#FFFFFF' },
      { offset: 1, color: PALETTE.accentSlate },
    ],
  });
  assert.equal(isGradientDescriptor(rad), true);

  // Canvas2D rendering on VectorPath & TextNode
  const log = [];
  const ctx = createGradientMockCtx(log);
  const rect = VectorPath.rect(-100, -50, 200, 100, {
    fill: linAngle,
    stroke: rad,
    strokeWidth: 4,
    strokeOpacity: 0.5,
  });
  rect.draw(ctx);
  const fillCall = log.find((e) => e.op === 'fill');
  const strokeCall = log.find((e) => e.op === 'stroke');
  assert.equal(fillCall.fillStyle.kind, 'linear');
  assert.equal(fillCall.fillStyle.x0, 0);
  assert.equal(fillCall.fillStyle.y0, -50);
  assert.equal(fillCall.fillStyle.x1, 0);
  assert.equal(fillCall.fillStyle.y1, 50);
  assert.equal(strokeCall.strokeStyle.kind, 'radial');
  assert.equal(strokeCall.globalAlpha, 0.5);

  // Fallback on minimal mock ctx lacking createLinearGradient
  assert.equal(resolveCanvasPaint({}, linAngle, { x: 0, y: 0, width: 100, height: 100 }), PALETTE.accentAmber);

  // TextNode with gradient fill
  const textLog = [];
  const textCtx = createGradientMockCtx(textLog);
  const gradText = new TextNode({ text: 'Tích phân', fill: linAngle, fontSize: 48 });
  gradText.draw(textCtx);
  const fillTextCall = textLog.find((e) => e.op === 'fillText');
  assert.equal(fillTextCall.fillStyle.kind, 'linear');

  // Timeline gradient interpolation (solid -> linear -> 3-stop linear) + chaos-seek invariance
  const targetPath = VectorPath.rect(-60, -40, 120, 80, { fill: '#000000', stroke: '#FFFFFF' });
  const gradMid = linearGradient({
    x0: 0,
    y0: 0,
    x1: 1,
    y1: 0,
    stops: [
      { offset: 0, color: '#FFFFFF' },
      { offset: 1, color: '#0000FF' },
    ],
  });
  const gradEnd = linearGradient({
    x0: 0,
    y0: 0,
    x1: 0,
    y1: 1,
    stops: [
      { offset: 0, color: '#FF0000' },
      { offset: 0.5, color: '#00FF00' },
      { offset: 1, color: '#0000FF' },
    ],
  });

  const tl = new Timeline({ fps: 60, duration: 2 });
  tl.registerTarget(targetPath);
  tl.to(targetPath, { fill: gradMid }, { at: 0, duration: 1, ease: 'linear' });
  tl.to(targetPath, { fill: gradEnd }, { at: 1, duration: 1, ease: 'linear' });
  tl.bake();

  // Midpoint of solid '#000000' -> gradMid (stops '#FFFFFF' & '#0000FF')
  tl.evaluateFrame(30);
  const snap30A = JSON.stringify(targetPath.fill);
  assert.equal(isGradientDescriptor(targetPath.fill), true);
  assert.equal(targetPath.fill.stops[0].color, '#808080');
  assert.equal(targetPath.fill.stops[1].color, '#000080');

  // Midpoint of 2-stop gradMid -> 3-stop gradEnd
  tl.evaluateFrame(90);
  const snap90A = JSON.stringify(targetPath.fill);
  assert.equal(targetPath.fill.stops.length, 3);
  assert.ok(Math.abs(targetPath.fill.x1 - 0.5) < 1e-6);
  assert.ok(Math.abs(targetPath.fill.y1 - 0.5) < 1e-6);

  // Chaos seek invariance
  tl.evaluateFrame(0);
  assert.equal(targetPath.fill, '#000000');
  tl.evaluateFrame(120);
  assert.equal(targetPath.fill.stops[0].color, '#ff0000'.toUpperCase());
  tl.evaluateFrame(30);
  assert.equal(JSON.stringify(targetPath.fill), snap30A);
  tl.evaluateFrame(90);
  assert.equal(JSON.stringify(targetPath.fill), snap90A);

  // indicate() smoothly blends gradient stroke (quarter-way = gradient, peak = accentAmber, end = original gradient)
  const indPath = VectorPath.circle(40, { stroke: gradMid, fill: null });
  const tlInd = new Timeline({ fps: 60, duration: 1 });
  indicate(tlInd, indPath, { at: 0, duration: 0.8, color: PALETTE.accentAmber, sfx: false });
  tlInd.bake();
  tlInd.evaluateFrame(12); // p = 0.25 -> env = 0.5 -> blended gradient
  assert.equal(isGradientDescriptor(indPath.stroke), true);
  tlInd.evaluateFrame(24); // p = 0.5 -> env = 1.0 -> peak solid accent
  assert.equal(indPath.stroke, PALETTE.accentAmber);
  tlInd.evaluateFrame(48); // p = 1.0 -> env = 0.0 -> restored gradient
  assert.equal(isGradientDescriptor(indPath.stroke), true);

  // Radial gradient interpolation on Timeline
  const radStart = radialGradient({ r0: 0, r1: 0.4, stops: [[0, '#000000'], [1, '#FFFFFF']] });
  const radEnd = radialGradient({ r0: 0.1, r1: 0.8, stops: [[0, '#FFFFFF'], [1, '#000000']] });
  const radTarget = VectorPath.circle(50, { fill: radStart });
  const tlRad = new Timeline({ fps: 60, duration: 1 });
  tlRad.to(radTarget, { fill: radEnd }, { at: 0, duration: 1, ease: 'linear' });
  tlRad.bake();
  tlRad.evaluateFrame(30);
  assert.equal(radTarget.fill.__fmGradient, 'radial');
  assert.ok(Math.abs(radTarget.fill.r0 - 0.05) < 1e-6);
  assert.ok(Math.abs(radTarget.fill.r1 - 0.6) < 1e-6);
  assert.equal(radTarget.fill.stops[0].color, '#808080');

  // VisualAuditor counts ALL chromatic gradient stop colors on stroke AND fill (catches > 2 accents!)
  const strokeBadStage = new Stage();
  const strokeBadTl = new Timeline({ fps: 60, duration: 1 });
  strokeBadTl.registerRoot(strokeBadStage.root);
  strokeBadStage.add(VectorPath.rect(-100, -50, 200, 100, {
    fill: null,
    stroke: linearGradient({
      stops: [
        { offset: 0, color: PALETTE.accentAmber },
        { offset: 0.5, color: PALETTE.accentSlate },
        { offset: 1, color: '#14B8A6' },
      ],
    }),
    strokeWidth: 4,
  }));
  strokeBadTl.bake();
  const strokeBadReport = auditSceneGeometry(strokeBadStage, strokeBadTl, [0]);
  assert.ok(
    strokeBadReport.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'),
    'Expected VisualAuditor to flag >2 chromatic gradient stops on VectorPath.stroke',
  );

  // VisualAuditor counts ALL chromatic gradient stop colors (catches > 2 accents!)
  const badStage = new Stage();
  const badTl = new Timeline({ fps: 60, duration: 1 });
  badTl.registerRoot(badStage.root);
  const badGrad = linearGradient({
    stops: [
      { offset: 0, color: PALETTE.accentAmber },
      { offset: 0.5, color: PALETTE.accentSlate },
      { offset: 1, color: '#F87171' },
    ],
  });
  const badRect = VectorPath.rect(-100, -50, 200, 100, { fill: badGrad, stroke: PALETTE.inkPure });
  badStage.add(badRect);
  badTl.bake();
  const badReport = auditSceneGeometry(badStage, badTl, [0]);
  assert.ok(
    badReport.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'),
    `Expected VisualAuditor to flag >2 chromatic gradient stop colors, got: ${JSON.stringify(badReport.violations)}`,
  );

  // 2 chromatic gradient stops + monochrome stays compliant (0 accent-budget violations)
  const goodStage = new Stage();
  const goodTl = new Timeline({ fps: 60, duration: 1 });
  goodTl.registerRoot(goodStage.root);
  const goodGrad = linearGradient({
    stops: [
      { offset: 0, color: PALETTE.accentAmber },
      { offset: 0.5, color: PALETTE.inkPure },
      { offset: 1, color: PALETTE.accentSlate },
    ],
  });
  goodStage.add(VectorPath.rect(-100, -50, 200, 100, { fill: goodGrad, stroke: PALETTE.inkPure }));
  goodTl.bake();
  const goodReport = auditSceneGeometry(goodStage, goodTl, [0]);
  assert.equal(
    goodReport.violations.some((v) => v.rule === 'accent-budget'),
    false,
    '2 chromatic gradient stops + monochrome must pass Obsidian accent-budget',
  );
});

test('W9-M1: 2D Reflection (reflectPoint2D, reflectNode, Node.reflect, VectorPath.reflect) exact involution (< 1e-6 px)', () => {
  // Pure point reflections
  assert.deepEqual(reflectPoint2D([3, 4], 'x'), { x: 3, y: -4 });
  assert.deepEqual(reflectPoint2D([3, 4], 'y'), { x: -3, y: 4 });
  assert.deepEqual(reflectPoint2D([3, 4], [1, 1]), { x: -1, y: -2 });
  const diagRef = reflectPoint2D([10, 0], [0, 0], [1, 1]);
  assert.ok(Math.abs(diagRef.x) < 1e-9 && Math.abs(diagRef.y - 10) < 1e-9);

  // Loud errors
  assert.throws(() => reflectPoint2D([0, 0], 'z'), RangeError);
  assert.throws(() => reflectPoint2D([0, 0], [5, 5], [5, 5]), RangeError);

  // Node exact affine reflection + double reflection involution across all mirrors
  const mirrors = [
    ['x'],
    ['y'],
    [[25, -15]],
    [[10, 20], [70, 50]],
  ];

  for (const args of mirrors) {
    const n = new BoxNode({ x: 80, y: -35, width: 60, height: 30, rotation: 0.42, scaleX: 1.5, scaleY: 0.8 });
    const origMat = n.getLocalMatrix();
    const origBounds = n.getWorldBounds();

    reflectNode(n, ...args);
    n.reflect(...args);

    const finalMat = n.getLocalMatrix();
    const finalBounds = n.getWorldBounds();
    for (let i = 0; i < 6; i++) {
      assert.ok(Math.abs(finalMat[i] - origMat[i]) < 1e-6, `Node matrix[${i}] involution drift for ${JSON.stringify(args)}`);
    }
    assert.ok(Math.abs(finalBounds.x - origBounds.x) < 1e-6);
    assert.ok(Math.abs(finalBounds.y - origBounds.y) < 1e-6);
    assert.ok(Math.abs(finalBounds.width - origBounds.width) < 1e-6);
    assert.ok(Math.abs(finalBounds.height - origBounds.height) < 1e-6);
  }

  // VectorPath reflection preserves positive scale and reflects geometry accurately + exact involution
  for (const args of mirrors) {
    const tri = VectorPath.fromPoints(
      [[0, 0], [60, 10], [20, 45]],
      { closed: true, x: 40, y: -20, rotation: 0.3, scaleX: 1.2, scaleY: 0.9 },
    );
    const origWorldPts = [0, 0.25, 0.5, 0.75, 1].map((u) => tri.getPointAt(u, { world: true }));

    tri.reflect(...args);
    assert.ok(tri.scaleX > 0 && tri.scaleY > 0, 'VectorPath.reflect must preserve positive scale');

    const refWorldPts = [0, 0.25, 0.5, 0.75, 1].map((u) => tri.getPointAt(u, { world: true }));
    for (let i = 0; i < origWorldPts.length; i++) {
      const expected = reflectPoint2D(origWorldPts[i], ...args);
      assert.ok(
        Math.hypot(refWorldPts[i].x - expected.x, refWorldPts[i].y - expected.y) < 1e-6,
        `VectorPath reflected point mismatch for ${JSON.stringify(args)}`,
      );
    }

    // Second reflection returns to exact original points!
    tri.reflect(...args);
    assert.ok(tri.scaleX > 0 && tri.scaleY > 0);
    const backWorldPts = [0, 0.25, 0.5, 0.75, 1].map((u) => tri.getPointAt(u, { world: true }));
    for (let i = 0; i < origWorldPts.length; i++) {
      assert.ok(
        Math.hypot(backWorldPts[i].x - origWorldPts[i].x, backWorldPts[i].y - origWorldPts[i].y) < 1e-6,
        `VectorPath double-reflection involution drift for ${JSON.stringify(args)}`,
      );
    }
  }
});

test('W9-M1: Fluent Node/Group layout methods, 2D vector directions, arrangeInGrid enhancements, and zero circular core ESM imports', async () => {
  // Fluent Node chaining with vector directions
  const anchor = new BoxNode({ x: 0, y: 0, width: 100, height: 60 });
  const mover = new BoxNode({ width: 40, height: 20 });

  assert.strictEqual(mover.nextTo(anchor, [1, 0], { buff: 10 }), mover);
  // anchor right = 50, +10 = 60, mover halfW = 20 -> x = 80, y = 0
  assert.equal(mover.x, 80);
  assert.equal(mover.y, 0);

  // Diagonal vector direction [-1, -1] (top-left)
  nextTo(mover, anchor, [-1, -1], { buff: 0 });
  // anchor top-left = (-50, -30); mover bottom-right touches (-50, -30) -> center = (-70, -40)
  assert.ok(Math.abs(mover.x - (-70)) < 1e-9);
  assert.ok(Math.abs(mover.y - (-40)) < 1e-9);

  // alignTo with vector direction [1, -1] (align right AND top)
  mover.alignTo(anchor, [1, -1]);
  assert.ok(Math.abs((mover.x + 20) - 50) < 1e-9);
  assert.ok(Math.abs((mover.y - 10) - (-30)) < 1e-9);

  // Fluent moveTo, shift, scaleAboutPoint, rotateAboutPoint, toEdge, toCorner
  mover.moveTo([0, 0]).shift([15, -5]).scaleAboutPoint(2, [15, -5]).rotateAboutPoint(Math.PI / 2, [15, -5]);
  assert.equal(mover.x, 15);
  assert.equal(mover.y, -5);
  assert.equal(mover.scaleX, 2);
  assert.ok(Math.abs(mover.rotation - Math.PI / 2) < 1e-9);

  // toEdge & toCorner with vector directions
  const hudBox = new BoxNode({ width: 80, height: 40 });
  hudBox.toEdge([0, -1], { buff: 10 });
  const sbTop = hudBox.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
  assert.ok(Math.abs(sbTop.y - (LAYOUT.safeY + 10)) < 1e-6);

  toCorner(hudBox, [-1, -1], { buff: 0 });
  const sbCorner = hudBox.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
  assert.ok(Math.abs(sbCorner.x - LAYOUT.safeX) < 1e-6);
  assert.ok(Math.abs(sbCorner.y - LAYOUT.safeY) < 1e-6);

  // Group.arrange with 2D vector [0, 1] (down)
  const gArr = new Group();
  const i0 = new BoxNode({ width: 60, height: 20 });
  const i1 = new BoxNode({ width: 40, height: 20 });
  const i2 = new BoxNode({ width: 80, height: 20 });
  gArr.add(i0, i1, i2);
  assert.strictEqual(gArr.arrange([0, 1], { buff: 10 }), gArr);
  assert.ok(i0.y < i1.y && i1.y < i2.y);
  assert.ok(Math.abs(i1.y) < 1e-9); // centered vertically

  // Group.arrangeInGrid & arrangeInGrid with colAlignments, rowAlignments, flowOrder: 'col'
  const gGrid = new Group();
  const c0 = new BoxNode({ width: 40, height: 20 });
  const c1 = new BoxNode({ width: 80, height: 60 });
  const c2 = new BoxNode({ width: 100, height: 40 });
  const c3 = new BoxNode({ width: 60, height: 20 });
  gGrid.add(c0, c1, c2, c3);

  // flowOrder: 'col', rows: 2 -> col 0 has [c0 (r0), c1 (r1)], col 1 has [c2 (r0), c3 (r1)]
  // colWidths: [80, 100], rowHeights: [40, 60]
  // colAlignments: ['left', 'right'], rowAlignments: ['top', 'bottom']
  assert.strictEqual(
    gGrid.arrangeInGrid({
      cols: 2,
      rows: 2,
      buffX: 20,
      buffY: 10,
      flowOrder: 'col',
      colAlignments: ['left', 'right'],
      rowAlignments: ['top', 'bottom'],
      center: false,
    }),
    gGrid,
  );
  // c0 at (r=0, c=0): left-aligned in [0..80] -> left=0 -> x=20; top-aligned in [0..40] -> top=0 -> y=10
  assert.equal(c0.x, 20);
  assert.equal(c0.y, 10);
  // c1 at (r=1, c=0): left-aligned -> left=0 -> x=40; bottom-aligned in [50..110] -> bottom=110 -> y=80
  assert.equal(c1.x, 40);
  assert.equal(c1.y, 80);
  // c2 at (r=0, c=1): right-aligned in [100..200] -> right=200 -> x=150; top-aligned -> top=0 -> y=20
  assert.equal(c2.x, 150);
  assert.equal(c2.y, 20);
  // c3 at (r=1, c=1): right-aligned in [100..200] -> right=200 -> x=170; bottom-aligned in [50..110] -> bottom=110 -> y=100
  assert.equal(c3.x, 170);
  assert.equal(c3.y, 100);

  // Loud validation on new arrangeInGrid options
  assert.throws(() => arrangeInGrid([c0], { flowOrder: 'diagonal' }), RangeError);
  assert.throws(() => arrangeInGrid([c0], { colAlignments: 'left' }), TypeError);
  assert.throws(() => arrangeInGrid([c0], { colAlignments: ['top'] }), RangeError);
  assert.throws(() => arrangeInGrid([c0], { rowAlignments: ['left'] }), RangeError);

  // Zero circular ESM imports in src/core/node.js (must NOT import layout.js!)
  const nodeSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'core', 'node.js'), 'utf8');
  assert.equal(/from\s+['"]\.\/layout\.js['"]/.test(nodeSrc), false, 'src/core/node.js must NEVER import layout.js');
  assert.equal(/Math\.random\s*\(/.test(nodeSrc), false);
  assert.equal(/Date\.now\s*\(/.test(nodeSrc), false);
});

test('W9-M1: Adversarial edge cases (TextNode richText gradient+stroke+underline, VisualAuditor custom gradients, Stack addToBack/clear, getEdgeCenter cardinal guard, setStyle paint validation, VectorPath child reflect, overshoot radial gradients, Stage zIndexMode setter)', () => {
  // 1. TextNode richText/spans inherit gradient fill, honor setStroke, and resolve underline gradient paint
  const tRich = new TextNode({
    text: 'Đạo hàm **liên tục**',
    richText: true,
    fontSize: 36,
  });
  const grad = linearGradient({
    stops: [
      { offset: 0, color: PALETTE.accentAmber },
      { offset: 1, color: PALETTE.accentSlate },
    ],
  });
  tRich.setFill(grad, { opacity: 0.9 }).setStroke('#FFFFFF', { width: 2, opacity: 0.8 });
  const richLog = [];
  tRich.draw(createGradientMockCtx(richLog));
  const fillCalls = richLog.filter((e) => e.op === 'fillText');
  const strokeCalls = richLog.filter((e) => e.op === 'strokeText');
  assert.ok(fillCalls.length >= 2 && fillCalls.every((e) => e.fillStyle?.kind === 'linear'), 'richText spans must inherit gradient fill');
  assert.ok(strokeCalls.length >= 2 && strokeCalls.every((e) => e.strokeStyle === '#FFFFFF'), 'TextNode must honor setStroke()');

  const tUnd = new TextNode({
    spans: [{ text: 'Underlined', underline: true }],
    color: grad,
  });
  const undLog = [];
  tUnd.draw(createGradientMockCtx(undLog));
  const undStroke = undLog.find((e) => e.op === 'stroke');
  assert.equal(undStroke?.strokeStyle?.kind, 'linear', 'richText underline must resolve gradient via resolveCanvasPaint');

  // 2. VisualAuditor does not double-count hidden TextNode.color when fill overrides it, AND catches gradients on custom Node subclasses
  const stTxt = new Stage();
  const tlTxt = new Timeline({ fps: 60, duration: 1 });
  tlTxt.registerRoot(stTxt.root);
  stTxt.add(new TextNode({
    text: 'Kiểm tra',
    color: PALETTE.accentAmber,
    fill: linearGradient({ stops: [[0, PALETTE.accentSlate], [1, '#14B8A6']] }),
  }));
  tlTxt.bake();
  const repTxt = auditSceneGeometry(stTxt, tlTxt, [0]);
  assert.equal(
    repTxt.violations.filter((v) => v.rule === 'accent-budget').length,
    0,
    'Overridden TextNode.color must not trigger false-positive 3-accent violation when 2-accent fill is active',
  );

  class CustomPaintedNode extends Node {
    constructor(opts = {}) {
      super(opts);
      this.fill = opts.fill ?? null;
    }
    getLocalBounds() {
      return { x: -40, y: -40, width: 80, height: 80 };
    }
  }
  const stCustom = new Stage();
  const tlCustom = new Timeline({ fps: 60, duration: 1 });
  tlCustom.registerRoot(stCustom.root);
  stCustom.add(new CustomPaintedNode({
    fill: linearGradient({
      stops: [
        { offset: 0, color: PALETTE.accentAmber },
        { offset: 0.5, color: PALETTE.accentSlate },
        { offset: 1, color: '#F87171' },
      ],
    }),
  }));
  tlCustom.bake();
  const repCustom = auditSceneGeometry(stCustom, tlCustom, [0]);
  assert.ok(
    repCustom.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'),
    'VisualAuditor fallback branch must inspect gradient stop colors on custom Node subclasses',
  );

  // 3. Stack/FlexRow addToBack() relayouts and clear() restores stretch baselines + resets bounds
  const row = new FlexRow({ gap: 20, align: 'stretch' });
  const r1 = VectorPath.rect(-20, -10, 40, 20);
  const r2 = VectorPath.rect(-20, -30, 40, 60);
  const r3 = VectorPath.rect(-20, -10, 40, 20);
  row.add(r1, r2);
  row.addToBack(r3);
  assert.ok(r3.x < r1.x && r1.x < r2.x, 'FlexRow.addToBack must trigger relayout');
  assert.equal(row.getLocalBounds().width, 160);
  row.clear();
  assert.equal(r1.scaleY, 1, 'FlexRow.clear must restore stretched child scaleY');
  assert.equal(r3.scaleY, 1, 'FlexRow.clear must restore stretched child scaleY');
  assert.equal(row.getLocalBounds().width, 0);

  // 4. getEdgeCenter rejects diagonal 2D vectors consistently with corner string rejection
  const box = new BoxNode({ width: 40, height: 20 });
  assert.throws(() => box.getEdgeCenter([-1, -1]), RangeError);
  assert.throws(() => box.getEdgeCenter({ x: 1, y: 2 }), RangeError);

  // 5. setStyle & setColor validate paint/color types loudly
  const n = new Node();
  assert.throws(() => n.setStyle({ fill: 123 }), TypeError);
  assert.throws(() => n.setStyle({ stroke: {} }), TypeError);
  assert.throws(() => n.setStyle({ color: 42 }), TypeError);
  assert.throws(() => n.setStyle({ glowColor: grad }), TypeError);
  assert.throws(() => n.setColor(123), TypeError);
  assert.throws(() => n.setColor(undefined), TypeError);
  assert.throws(() => n.setColor(null), TypeError);

  // 6. VectorPath.reflect transforms children accurately under non-uniform & negative parent scales (exact involution)
  const vpNonUni = VectorPath.rect(-10, -10, 20, 20, { x: 10, y: 20, scaleX: 2, scaleY: 1 });
  const chNonUni = new BoxNode({ x: 10, y: 0, width: 10, height: 10 });
  vpNonUni.add(chNonUni);
  const origNonUni = chNonUni.getWorldPosition();
  const expNonUni = reflectPoint2D(origNonUni, [0, 0], [1, 1]);
  vpNonUni.reflect([0, 0], [1, 1]);
  const actNonUni = chNonUni.getWorldPosition();
  assert.ok(Math.hypot(actNonUni.x - expNonUni.x, actNonUni.y - expNonUni.y) < 1e-6);
  vpNonUni.reflect([0, 0], [1, 1]);
  const backNonUni = chNonUni.getWorldPosition();
  assert.ok(Math.hypot(backNonUni.x - origNonUni.x, backNonUni.y - origNonUni.y) < 1e-6);

  const vpNeg = VectorPath.rect(-10, -10, 20, 20, { x: 20, y: 10, scaleX: -1, scaleY: 1 });
  const chNeg = new BoxNode({ x: 15, y: 5, width: 10, height: 10 });
  vpNeg.add(chNeg);
  const expNeg = reflectPoint2D(chNeg.getWorldPosition(), 'y');
  vpNeg.reflect('y');
  const actNeg = chNeg.getWorldPosition();
  assert.ok(Math.hypot(actNeg.x - expNeg.x, actNeg.y - expNeg.y) < 1e-6);

  // 7. Timeline radialGradient interpolation under overshoot easing ('elastic.out') never produces negative r0 or non-positive r1 or out-of-range offsets
  const vpOver = VectorPath.circle(50, {
    fill: radialGradient({ r0: 0, r1: 0.2, stops: [[0, '#000000'], [1, '#FFFFFF']] }),
  });
  const tlOver = new Timeline({ fps: 60, duration: 1 });
  tlOver.to(vpOver, {
    fill: radialGradient({ r0: 0.3, r1: 0.9, stops: [[0.1, PALETTE.accentAmber], [0.9, PALETTE.accentSlate]] }),
  }, { at: 0, duration: 1, ease: 'elastic.out' });
  tlOver.bake();
  for (let f = 0; f <= 60; f++) {
    tlOver.evaluateFrame(f);
    assert.ok(Number.isFinite(vpOver.fill.r0) && vpOver.fill.r0 >= 0);
    assert.ok(Number.isFinite(vpOver.fill.r1) && vpOver.fill.r1 > 0);
    for (const s of vpOver.fill.stops) {
      assert.ok(Number.isFinite(s.offset) && s.offset >= 0 && s.offset <= 1);
    }
  }

  // 8. Stage.zIndexMode post-construction setter validates loudly & Viewport3D.copy clears cloned 3D _initialState
  const stMode = new Stage();
  stMode.zIndexMode = 'global';
  assert.equal(stMode.zIndexMode, 'global');
  assert.throws(() => { stMode.zIndexMode = 'bogus'; }, RangeError);

  const arrow = new Arrow3D({ start: [0, 0, 0], end: [1, 2, 3] });
  const vp3 = new Viewport3D({ objects3d: [arrow] });
  vp3.captureInitialState();
  arrow._initialState = { end: [0, 0, 0] };
  const vp3Clone = vp3.copy();
  assert.equal(vp3Clone.objects3d[0]._initialState, null);
});

test('W9-M1 Hostile QA [H1-H4]: reflect zero-shear, MathExpr copy htmlId scoping, same-stage reorder/reparent, and zero hollow copy shells', () => {
  // [H1] VectorPath.reflect() on non-uniformly-scaled rotated root + nested rotated VectorPath + non-VectorPath child
  const rootVp = VectorPath.fromPoints(
    [{ x: -30, y: -10 }, { x: 40, y: -15 }, { x: 25, y: 35 }],
    { closed: true, x: 45, y: -30, scaleX: 2.5, scaleY: 0.7, rotation: 0.45 },
  );
  const childVp = VectorPath.fromPoints(
    [{ x: -12, y: -6 }, { x: 18, y: -4 }, { x: 8, y: 20 }],
    { closed: true, x: 20, y: -12, scaleX: 1.8, scaleY: 0.6, rotation: -0.35 },
  );
  const childBox = new BoxNode({ x: -15, y: 18, width: 24, height: 14, rotation: 0.25, scaleX: 1.3, scaleY: 0.8 });
  rootVp.add(childVp, childBox);

  const collectWorldVerts = (vp) => {
    const m = vp.getWorldMatrix();
    const pts = [];
    for (const seg of vp.segments) {
      for (const p of seg) {
        pts.push({
          x: m[0] * p.x + m[2] * p.y + m[4],
          y: m[1] * p.x + m[3] * p.y + m[5],
        });
      }
    }
    return pts;
  };
  const collectBoxCorners = (b) => {
    const m = b.getWorldMatrix();
    const lb = b.getLocalBounds();
    return [
      [lb.x, lb.y],
      [lb.x + lb.width, lb.y],
      [lb.x + lb.width, lb.y + lb.height],
      [lb.x, lb.y + lb.height],
    ].map(([lx, ly]) => ({
      x: m[0] * lx + m[2] * ly + m[4],
      y: m[1] * lx + m[3] * ly + m[5],
    }));
  };

  const lineA = [10, -20];
  const lineB = [50, 70];
  const origRootVerts = collectWorldVerts(rootVp);
  const origChildVerts = collectWorldVerts(childVp);
  const origBoxCorners = collectBoxCorners(childBox);

  rootVp.reflect(lineA, lineB);
  assert.ok(rootVp.scaleX > 0 && rootVp.scaleY > 0);
  assert.ok(childVp.scaleX > 0 && childVp.scaleY > 0);

  const refRootVerts = collectWorldVerts(rootVp);
  const refChildVerts = collectWorldVerts(childVp);
  const refBoxCorners = collectBoxCorners(childBox);

  for (let i = 0; i < origRootVerts.length; i++) {
    const exp = reflectPoint2D(origRootVerts[i], lineA, lineB);
    assert.ok(Math.hypot(refRootVerts[i].x - exp.x, refRootVerts[i].y - exp.y) < 1e-6, `root vertex ${i} mismatch`);
  }
  for (let i = 0; i < origChildVerts.length; i++) {
    const exp = reflectPoint2D(origChildVerts[i], lineA, lineB);
    assert.ok(Math.hypot(refChildVerts[i].x - exp.x, refChildVerts[i].y - exp.y) < 1e-6, `child VectorPath vertex ${i} mismatch`);
  }
  for (let i = 0; i < origBoxCorners.length; i++) {
    const exp = reflectPoint2D(origBoxCorners[i], lineA, lineB);
    assert.ok(Math.hypot(refBoxCorners[i].x - exp.x, refBoxCorners[i].y - exp.y) < 1e-6, `child BoxNode corner ${i} mismatch`);
  }

  // Exact involution on second reflection
  rootVp.reflect(lineA, lineB);
  const backChildVerts = collectWorldVerts(childVp);
  const backBoxCorners = collectBoxCorners(childBox);
  for (let i = 0; i < origChildVerts.length; i++) {
    assert.ok(Math.hypot(backChildVerts[i].x - origChildVerts[i].x, backChildVerts[i].y - origChildVerts[i].y) < 1e-6);
  }
  for (let i = 0; i < origBoxCorners.length; i++) {
    assert.ok(Math.hypot(backBoxCorners[i].x - origBoxCorners[i].x, backBoxCorners[i].y - origBoxCorners[i].y) < 1e-6);
  }

  // [H2] MathExpr.copy() scopes \htmlId{<origId>} -> \htmlId{fm_tok_${cloned.id}_${origId}} with zero duplicate DOM IDs
  const stMath = new Stage();
  const mOrig = new MathExpr({
    latex: '\\htmlId{term_a}{x^2} + \\htmlId{term_b}{y^2} % \\htmlId{cmt}{z}\n',
    partColors: { term_a: PALETTE.accentAmber },
  });
  stMath.add(mOrig);
  const mCopy1 = mOrig.copy();
  const mCopy2 = mOrig.copy();
  const mCopyExplicit = mCopy1.copy({ id: 'custom_eq' });
  assert.ok(mCopyExplicit.latex.includes('\\htmlId{fm_tok_custom_eq_term_a}'));
  assert.ok(mCopyExplicit.latex.includes('% \\htmlId{cmt}{z}'), 'commented \\htmlId must stay untouched');
  stMath.add(mCopy1, mCopy2, mCopyExplicit);

  const allPreparedIds = [mOrig, mCopy1, mCopy2, mCopyExplicit].flatMap((m) => m.getPartIds());
  assert.equal(new Set(allPreparedIds).size, allPreparedIds.length, 'Zero duplicate DOM htmlIds across original and clones');
  for (const m of [mOrig, mCopy1, mCopy2, mCopyExplicit]) {
    assert.ok(m.getPart('term_a'), `${m.id} must resolve logical part term_a`);
    assert.ok(m.getPart('term_b'), `${m.id} must resolve logical part term_b`);
    assert.equal(m.getParts('term_a').length, 1);
  }
  assert.equal(mOrig.getPart('term_a').canonicalId, 'term_a');
  assert.equal(mCopy1.getPart('term_a').canonicalId, `fm_tok_${mCopy1.id}_term_a`);
  assert.equal(mCopy2.getPart('term_a').canonicalId, `fm_tok_${mCopy2.id}_term_a`);
  assert.equal(mCopyExplicit.getPart('term_a').canonicalId, 'fm_tok_custom_eq_term_a');

  // [H3] Re-adding existing child or reparenting within same _stage preserves _stage & id without re-allocation
  const stTree = new Stage();
  const gA = new Group();
  const gB = new Group();
  const ch1 = new BoxNode({ tag: 'first' });
  const ch2 = new BoxNode({ tag: 'second' });
  const grand = new BoxNode({ tag: 'grand' });
  ch1.add(grand);
  gA.add(ch1, ch2);
  stTree.add(gA, gB);

  const ch1Id = ch1.id;
  const ch2Id = ch2.id;
  const grandId = grand.id;

  // Reorder via add() (moves ch1 to end) without mutating id or detaching _stage
  gA.add(ch1);
  assert.deepEqual(gA.children, [ch2, ch1]);
  assert.equal(ch1.id, ch1Id);
  assert.equal(grand.id, grandId);
  assert.equal(ch1._stage, stTree);
  assert.equal(grand._stage, stTree);

  // Reorder via addToBack() (moves ch1 back to front)
  gA.addToBack(ch1);
  assert.deepEqual(gA.children, [ch1, ch2]);
  assert.equal(ch1.id, ch1Id);
  assert.equal(ch2.id, ch2Id);
  assert.equal(ch1._stage, stTree);

  // Reparent within same stage preserves _stage and ids
  gB.add(ch1);
  assert.equal(ch1.parent, gB);
  assert.equal(ch1._stage, stTree);
  assert.equal(ch1.id, ch1Id);
  assert.equal(grand._stage, stTree);
  assert.equal(grand.id, grandId);

  gA.addToBack(ch1);
  assert.equal(ch1.parent, gA);
  assert.equal(ch1._stage, stTree);
  assert.equal(ch1.id, ch1Id);

  // Reparenting to an unattached group detaches _stage cleanly
  const unattached = new Group();
  unattached.add(ch1);
  assert.equal(ch1._stage, null);
  assert.equal(grand._stage, null);

  // [H4] Node.copy() throws loudly instead of Object.create() hollow shell on unknown required-arg subclass
  class RequiredArgCustomNode extends Node {
    constructor(requiredToken) {
      if (!requiredToken) throw new TypeError('requiredToken is required');
      super();
      this.token = requiredToken;
    }
  }
  const customReq = new RequiredArgCustomNode('abc');
  assert.throws(() => customReq.copy(), /cannot default-construct subclass "RequiredArgCustomNode"/);

  // [H4] Genuine isolated copy() on ALL 11 required-arg subclasses
  const axes = new Axes({ xRange: [-3, 3, 1], yRange: [-2, 2, 1], width: 400, height: 300 });
  const mockCtx = createGradientMockCtx();

  const mg = new MathGraph({ vertices: ['A', 'B', 'C'], edges: [['A', 'B', 2], ['B', 'C', 3]], layout: 'circular' });
  const mgCopy = mg.copy();
  assert.ok(mgCopy instanceof MathGraph && !(mgCopy instanceof DiGraph));
  assert.notEqual(mgCopy.positions, mg.positions);
  mgCopy.positions.A.x += 99;
  assert.notEqual(mg.positions.A.x, mgCopy.positions.A.x);
  mgCopy.draw(mockCtx);

  const dg = new DiGraph({ vertices: ['u', 'v'], edges: [['u', 'v', 1], ['v', 'u', 2]] });
  const dgCopy = dg.copy();
  assert.ok(dgCopy instanceof DiGraph && dgCopy.directed === true);
  assert.notEqual(dgCopy.vertexStates, dg.vertexStates);
  dgCopy.draw(mockCtx);

  const mat = new MatrixNode({ rows: [[1, 2], [3, 4]], augmentedCol: 1, rowLabels: ['r1', 'r2'], formatter: (v) => `[${v}]` });
  const matCopy = mat.copy();
  assert.ok(matCopy instanceof MatrixNode);
  assert.equal(matCopy.formatter, mat.formatter);
  matCopy.rows[0][0] = 999;
  assert.equal(mat.rows[0][0], 1);
  matCopy.draw(mockCtx);

  const vf = new VectorField2D({ fn: (x, y) => [-y, x], cols: 5, rows: 5, streamGridCols: 3, streamGridRows: 3 });
  const vfCopy = vf.copy();
  assert.ok(vfCopy instanceof VectorField2D);
  assert.equal(vfCopy.fn, vf.fn);
  vfCopy.xRange[0] = -10;
  assert.equal(vf.xRange[0], -4);
  vfCopy.draw(mockCtx);

  const tp = new TracedPath({ samplePointFn: (t) => ({ x: t * 10, y: t * 5 }), stroke: PALETTE.accentAmber });
  const tpCopy = tp.copy();
  assert.ok(tpCopy instanceof TracedPath);
  assert.equal(tpCopy.samplePointFn, tp.samplePointFn);
  tpCopy.stroke = PALETTE.accentSlate;
  assert.equal(tp.stroke, PALETTE.accentAmber);
  tpCopy.draw(mockCtx);

  const fe = new FourierEpicycles({ points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }], maxHarmonics: 4 });
  const feCopy = fe.copy();
  assert.ok(feCopy instanceof FourierEpicycles);
  assert.deepEqual(feCopy.getHarmonics(), fe.getHarmonics());
  assert.notEqual(feCopy._harmonics, fe._harmonics);
  feCopy.draw(mockCtx);

  const ssg = new SecantSlopeGroup({ axes, fn: (x) => x * x, x0: 1, dx: 0.5 });
  const ssgCopy = ssg.copy();
  assert.ok(ssgCopy instanceof SecantSlopeGroup);
  assert.equal(ssgCopy.getSlope(), ssg.getSlope());
  ssgCopy.dx = 1.5;
  assert.equal(ssg.dx, 0.5);
  ssgCopy.draw(mockCtx);

  const ta = new TaylorApproximation({ axes, fn: Math.sin, center: 0, maxOrder: 5, order: 3 });
  const taCopy = ta.copy();
  assert.ok(taCopy instanceof TaylorApproximation);
  assert.deepEqual(taCopy.getCoefficients(), ta.getCoefficients());
  assert.notEqual(taCopy._coeffs, ta._coeffs);
  taCopy.draw(mockCtx);

  const at = new AlgoTrace({ algorithm: 'quicksort', array: [5, 2, 8, 1, 4], seed: 7 });
  const atCopy = at.copy();
  assert.ok(atCopy instanceof AlgoTrace);
  assert.notEqual(atCopy.trace, at.trace);
  assert.equal(atCopy.durationInFrames, at.durationInFrames);
  atCopy.draw({ ...mockCtx, roundRect() {} }, 0);

  const tmm = new TransformMatchingMath({ source: 'x^2 + 1', target: 'x^2 + 2', progress: 0.4 });
  const tmmCopy = tmm.copy({ id: 'tmm_clone' });
  assert.ok(tmmCopy instanceof TransformMatchingMath);
  assert.notEqual(tmmCopy._sourceExpr, tmm._sourceExpr);
  assert.notEqual(tmmCopy._targetExpr, tmm._targetExpr);
  assert.equal(tmmCopy.progress, 0.4);
  assert.ok(tmmCopy.getLocalBounds().width > 0);

  const md = new MathDerivation({ steps: ['a + b', 'b + a', '2a'], progress: 0.5 });
  const mdCopy = md.copy({ id: 'md_clone' });
  assert.ok(mdCopy instanceof MathDerivation);
  assert.notEqual(mdCopy._transitions, md._transitions);
  assert.notEqual(mdCopy._transitions[0], md._transitions[0]);
  assert.equal(mdCopy.progress, 0.5);
  assert.ok(mdCopy.getLocalBounds().width > 0);

  const svgMob = new AllExports.SvgMobject('<svg viewBox="0 0 40 40"><rect id="r" x="5" y="5" width="30" height="30" fill="#EAB308"/></svg>');
  const svgCopy = svgMob.copy({ id: 'svg_clone' });
  assert.ok(svgCopy instanceof AllExports.SvgMobject);
  assert.notEqual(svgCopy, svgMob);
  assert.notEqual(svgCopy.getPath('r'), svgMob.getPath('r'));
  assert.ok(svgCopy.getLocalBounds().width > 0);

  // W9-M5 required-arg Node subclasses: verify genuine deep copy() (zero hollow shells)
  const dp = new AllExports.DistributionPlot({ distribution: 'normal' });
  const dpCopy = dp.copy({ id: 'dp_clone' });
  assert.ok(dpCopy instanceof AllExports.DistributionPlot && dpCopy !== dp && dpCopy.children.length > 0);
  const bp = new AllExports.BoxPlot({ values: [1, 2, 3, 4, 5] });
  const bpCopy = bp.copy({ id: 'bp_clone' });
  assert.ok(bpCopy instanceof AllExports.BoxPlot && bpCopy !== bp && bpCopy.children.length > 0);
  const vp = new AllExports.ViolinPlot({ values: [1, 2, 3, 4, 5] });
  const vpCopy = vp.copy({ id: 'vp_clone' });
  assert.ok(vpCopy instanceof AllExports.ViolinPlot && vpCopy !== vp && vpCopy.children.length > 0);
  const poly = new AllExports.Polygon([[0, 0], [40, 0], [20, 30]]);
  const polyCopy = poly.copy({ id: 'poly_clone' });
  assert.ok(polyCopy instanceof AllExports.Polygon && polyCopy !== poly);
  const hull = new AllExports.ConvexHull([[0, 0], [40, 0], [20, 30]]);
  const hullCopy = hull.copy({ id: 'hull_clone' });
  assert.ok(hullCopy instanceof AllExports.ConvexHull && hullCopy !== hull);
  const cc = new AllExports.Circumcircle([0, 0], [60, 0], [0, 80]);
  const ccCopy = cc.copy({ id: 'cc_clone' });
  assert.ok(ccCopy instanceof AllExports.Circumcircle && ccCopy !== cc);
  const ic = new AllExports.Incircle([0, 0], [60, 0], [0, 80]);
  const icCopy = ic.copy({ id: 'ic_clone' });
  assert.ok(icCopy instanceof AllExports.Incircle && icCopy !== ic);

  // Audit ALL exported Node subclasses: every default-constructible subclass produces a genuine Node copy (zero hollow shells)
  const requiredArgNames = new Set([
    'AlgoTrace', 'AlwaysRedraw', 'BoxPlot', 'Circumcircle', 'ConvexHull', 'DiGraph',
    'DistributionPlot', 'FourierEpicycles', 'Incircle', 'MathDerivation', 'MathGraph',
    'MatrixNode', 'Polygon', 'SecantSlopeGroup', 'SvgMobject', 'TaylorApproximation',
    'TracedPath', 'TransformMatchingMath', 'VectorField2D', 'ViolinPlot',
  ]);
  for (const [name, Ctor] of Object.entries(AllExports)) {
    if (typeof Ctor !== 'function' || !(Ctor === Node || Ctor.prototype instanceof Node)) continue;
    if (requiredArgNames.has(name)) continue;
    const inst = new Ctor();
    const c = inst.copy();
    assert.ok(c instanceof Node, `${name}.copy() must return a Node instance`);
    assert.notEqual(c, inst, `${name}.copy() must return a new instance`);
  }
});

test('W9-M1 Hostile QA [M1-M9]: overshoot stop sort, tween deep-clone, 3D Map/Set/RegExp clone, numeric readouts, MathExpr gradients, Stack copy, indicate/setStyle/setColor, global zIndex root transform', () => {
  // [M1] Equal-count gradient stop interpolation sorts clamped finite offsets under overshoot easing
  const gStart = linearGradient({
    stops: [
      { offset: 0.0, color: '#111111' },
      { offset: 0.2, color: PALETTE.accentAmber },
      { offset: 0.8, color: '#FFFFFF' },
    ],
  });
  const gEnd = linearGradient({
    stops: [
      { offset: 0.0, color: '#222222' },
      { offset: 0.75, color: PALETTE.accentSlate },
      { offset: 0.8, color: '#EEEEEE' },
    ],
  });
  const rectM1 = VectorPath.rect(-40, -20, 80, 40, { fill: gStart });
  const tlM1 = new Timeline({ fps: 60, duration: 1 });
  tlM1.to(rectM1, { fill: gEnd }, { at: 0, duration: 1, ease: 'back.out' });
  tlM1.bake();
  for (let f = 0; f <= 60; f++) {
    tlM1.evaluateFrame(f);
    const stops = rectM1.fill.stops;
    for (let i = 0; i < stops.length; i++) {
      assert.ok(Number.isFinite(stops[i].offset) && stops[i].offset >= 0 && stops[i].offset <= 1);
      if (i > 0) {
        assert.ok(stops[i - 1].offset <= stops[i].offset + 1e-12, `frame ${f} unsorted stops: ${JSON.stringify(stops)}`);
      }
    }
  }
  // Also verify vector-path morph() with overshoot alpha > 1 keeps stops sorted
  const morphedOver = morph(
    VectorPath.rect(-10, -10, 20, 20, { fill: gStart }),
    VectorPath.rect(-10, -10, 20, 20, { fill: gEnd }),
    1.3,
  );
  assert.ok(morphedOver.fill.stops[0].offset <= morphedOver.fill.stops[1].offset);
  assert.ok(morphedOver.fill.stops[1].offset <= morphedOver.fill.stops[2].offset);

  // [M2] Timeline.to() & set() deep-clone gradient / plain-object values in normalizeTweenProps()
  const mutableGrad = linearGradient({ stops: [[0, '#FF0000'], [1, '#0000FF']] });
  const mutableFrom = linearGradient({ stops: [[0, '#111111'], [1, '#222222']] });
  const mutableSet = linearGradient({ stops: [[0, '#00FF00'], [1, '#FFFFFF']] });
  const rectM2 = VectorPath.rect(-20, -20, 40, 40, { fill: '#000000' });
  const tlM2 = new Timeline({ fps: 60, duration: 2 });
  tlM2.to(rectM2, { fill: mutableGrad }, { at: 0, duration: 1, ease: 'linear', from: { fill: mutableFrom } });
  tlM2.set(rectM2, { fill: mutableSet }, { at: 1.5 });
  // Mutate caller objects AFTER scheduling!
  mutableGrad.stops[0].color = '#000000';
  mutableFrom.stops[0].color = '#FFFFFF';
  mutableSet.stops[0].color = '#999999';
  tlM2.bake();
  tlM2.evaluateFrame(0);
  assert.equal(rectM2.fill.stops[0].color, '#111111');
  tlM2.evaluateFrame(60);
  assert.equal(rectM2.fill.stops[0].color, '#FF0000');
  tlM2.evaluateFrame(90);
  assert.equal(rectM2.fill.stops[0].color, '#00FF00');

  // [M3] clone3DValue() clones Map, Set, and RegExp inside Viewport3D objects without exotic-object crash
  const obj3d = {
    metaMap: new Map([['k', { nested: 1 }]]),
    tagSet: new Set(['a', 'b']),
    pattern: /abc\d+/gi,
    collectDrawItems() {},
  };
  obj3d.pattern.lastIndex = 3;
  const vp3d = new Viewport3D({ objects3d: [obj3d] });
  const vp3dCopy = vp3d.copy();
  const cObj = vp3dCopy.objects3d[0];
  assert.ok(cObj.metaMap instanceof Map && cObj.metaMap !== obj3d.metaMap);
  assert.equal(cObj.metaMap.get('k').nested, 1);
  cObj.metaMap.get('k').nested = 99;
  assert.equal(obj3d.metaMap.get('k').nested, 1);
  assert.ok(cObj.tagSet instanceof Set && cObj.tagSet !== obj3d.tagSet && cObj.tagSet.has('a'));
  cObj.tagSet.add('c');
  assert.equal(obj3d.tagSet.has('c'), false);
  assert.ok(cObj.pattern instanceof RegExp && cObj.pattern !== obj3d.pattern);
  assert.equal(cObj.pattern.source, 'abc\\d+');
  assert.equal(cObj.pattern.flags, 'gi');
  assert.equal(cObj.pattern.lastIndex, 3);

  // [M4] DecimalNumber, Variable, Odometer copy() preserve formatFn, _initialNumericValue, _digitAdvance, and value
  const fmt = (n) => `~${n.toFixed(1)}~`;
  const dn = new DecimalNumber({ value: 1.5, formatFn: fmt, fontSize: 40 });
  dn.captureInitialState();
  dn.value = 9.2;
  const dnCopy = dn.copy();
  assert.ok(dnCopy instanceof DecimalNumber);
  assert.equal(dnCopy.formatFn, fmt);
  assert.equal(dnCopy.value, 9.2);
  assert.equal(dnCopy._initialNumericValue, 1.5);
  assert.equal(dnCopy._digitAdvance, dn._digitAdvance);
  assert.equal(dnCopy.formatValue(), '~9.2~');

  const vNode = new Variable({ name: 'α', value: 2.0, formatFn: fmt });
  vNode.captureInitialState();
  vNode.value = 7.4;
  const vCopy = vNode.copy();
  assert.ok(vCopy instanceof Variable);
  assert.equal(vCopy.formatFn, fmt);
  assert.equal(vCopy.value, 7.4);
  assert.equal(vCopy._initialNumericValue, 2.0);
  assert.equal(vCopy._digitAdvance, vNode._digitAdvance);
  assert.equal(vCopy.formatText(), 'α = ~7.4~');

  const vtOdo = new ValueTracker(12);
  const odo = new Odometer({ value: vtOdo, integerDigits: 3 });
  const odoCopy = odo.copy({ cloneSignals: true });
  assert.ok(odoCopy instanceof Odometer);
  assert.equal(odoCopy.value, 12);
  vtOdo.setValue(55);
  assert.equal(odo.value, 55);
  assert.equal(odoCopy.value, 12);

  // [M5] MathExpr._syncDynamicDomStyles() applies CSS gradient text clipping and resets cleanly to solid color
  const mGrad = new MathExpr({ latex: 'x^2', color: gStart });
  mGrad._domElement = { style: {}, dataset: {} };
  mGrad._contentElement = { style: {} };
  mGrad._syncDynamicDomStyles();
  assert.ok(mGrad._contentElement.style.backgroundImage.startsWith('linear-gradient('));
  assert.equal(mGrad._contentElement.style.backgroundClip, 'text');
  assert.equal(mGrad._contentElement.style.webkitBackgroundClip, 'text');
  assert.equal(mGrad._contentElement.style.webkitTextFillColor, 'transparent');
  assert.equal(mGrad._contentElement.style.color, 'transparent');
  assert.equal(mGrad._domElement.style.color, 'transparent');

  mGrad.setColor(radialGradient({ stops: [[0, PALETTE.accentAmber], [1, PALETTE.accentSlate]] }));
  assert.ok(mGrad._contentElement.style.backgroundImage.startsWith('radial-gradient('));

  mGrad.setColor('#FFFFFF');
  assert.equal(mGrad._contentElement.style.backgroundImage, '');
  assert.equal(mGrad._contentElement.style.backgroundClip, '');
  assert.equal(mGrad._contentElement.style.webkitBackgroundClip, '');
  assert.equal(mGrad._contentElement.style.webkitTextFillColor, '');
  assert.equal(mGrad._contentElement.style.color, '');
  assert.equal(mGrad._domElement.style.color, '#FFFFFF');

  // [M6] Empty Stack / FlexRow / FlexCol with padding > 0 keeps accurate _layoutBounds after copy()
  for (const Ctor of [Stack, FlexRow, FlexCol]) {
    const empty = new Ctor({ padding: { top: 10, right: 20, bottom: 14, left: 16 } });
    const emptyCopy = empty.copy();
    assert.ok(emptyCopy instanceof Ctor);
    assert.deepEqual(emptyCopy.getLocalBounds(), { x: -18, y: -12, width: 36, height: 24 });
  }

  // [M7] indicate() on TextNode with fill != null blends fill and restores cleanly
  const filledText = new TextNode({ text: 'Đạo hàm', color: PALETTE.inkPure, fill: '#224488' });
  const tlIndText = new Timeline({ fps: 60, duration: 1 });
  indicate(tlIndText, filledText, { at: 0, duration: 0.8, color: PALETTE.accentAmber, sfx: false });
  tlIndText.bake();
  tlIndText.evaluateFrame(0);
  assert.equal(filledText.fill, '#224488');
  tlIndText.evaluateFrame(24); // peak (env = 1)
  assert.equal(filledText.fill, PALETTE.accentAmber);
  tlIndText.evaluateFrame(48); // end (env = 0)
  assert.equal(filledText.fill, '#224488');

  // [M8] Node.setColor() mirrors strokeColor when present & setStyle({ color }) clears TextNode.fill when omitted
  const outlinedText = new TextNode({ text: 'Viền', color: PALETTE.inkPure, strokeColor: '#27272A', strokeWidth: 2, fill: '#60A5FA' });
  outlinedText.setColor(PALETTE.accentAmber);
  assert.equal(outlinedText.color, PALETTE.accentAmber);
  assert.equal(outlinedText.strokeColor, PALETTE.accentAmber);
  assert.equal(outlinedText.fill, PALETTE.accentAmber);

  const plainText = new TextNode({ text: 'Trơn', color: PALETTE.inkPure, fill: '#60A5FA' });
  assert.equal(plainText.strokeColor, null);
  plainText.setColor(PALETTE.accentSlate);
  assert.equal(plainText.strokeColor, null, 'setColor must not activate strokeColor when it was null');
  plainText.setStyle({ color: PALETTE.accentAmber });
  assert.equal(plainText.color, PALETTE.accentAmber);
  assert.equal(plainText.fill, null, 'setStyle({ color }) omitting fill on TextNode must clear fill to null');

  const phys = new PhysicsWorld2D();
  phys.setColor(PALETTE.accentAmber);
  assert.equal(phys.strokeColor, PALETTE.accentAmber);
  const hl = new HighlightBox();
  hl.setColor(PALETTE.accentSlate);
  assert.equal(hl.strokeColor, PALETTE.accentSlate);

  // [M9] Stage.zIndexMode = 'global' computes ancestor transforms relative to stopParent (non-identity stage.root)
  const stGlobal = new Stage({ zIndexMode: 'global', grainOpacity: 0, vignette: 0, radialGlow: 0 });
  stGlobal.root.x = 250;
  stGlobal.root.y = -120;
  const directChild = new BoxNode({ x: 30, y: 10, zIndex: 1 });
  const parentGrp = new Group({ x: 30, y: 10 });
  const grandChild = new BoxNode({ x: 0, y: 0, zIndex: 2 });
  parentGrp.add(grandChild);
  stGlobal.add(directChild, parentGrp);

  const captureDrawMatrices = (mode) => {
    stGlobal.zIndexMode = mode;
    const seen = {};
    let curMat = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const mul = (a, b) => [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5],
    ];
    const ctx = {
      fillStyle: '#000',
      strokeStyle: '#000',
      globalAlpha: 1,
      save() { stack.push([...curMat]); },
      restore() { curMat = stack.pop() || [1, 0, 0, 1, 0, 0]; },
      translate(dx, dy) { curMat = mul(curMat, [1, 0, 0, 1, dx, dy]); },
      rotate(r) { const c = Math.cos(r), s = Math.sin(r); curMat = mul(curMat, [c, s, -s, c, 0, 0]); },
      scale(sx, sy) { curMat = mul(curMat, [sx, 0, 0, sy, 0, 0]); },
      transform(a, b, c, d, e, f) { curMat = mul(curMat, [a, b, c, d, e, f]); },
      fillRect() {},
      beginPath() {},
      rect() {},
      clip() {},
    };
    const origDraw = BoxNode.prototype.draw;
    BoxNode.prototype.draw = function () { seen[this.id] = [...curMat]; };
    try {
      stGlobal.renderFrame(ctx, 0);
    } finally {
      BoxNode.prototype.draw = origDraw;
    }
    return seen;
  };
  const localMats = captureDrawMatrices('local');
  const globalMats = captureDrawMatrices('global');
  assert.deepEqual(globalMats[directChild.id], localMats[directChild.id]);
  assert.deepEqual(globalMats[grandChild.id], localMats[grandChild.id]);
  assert.deepEqual(globalMats[directChild.id], globalMats[grandChild.id], 'Direct child and grandchild at identical offset must share identical transform');
});

test('W9-M1 Hostile QA [L1-L4]: AlwaysRedraw copy reset, strict isGradientPaint validation, strokeOpacity propagation, transformFromCopy .copy() fallback & VectorPath.become()', () => {
  // [L1] AlwaysRedraw.copy() resets _lastTime = 0 and _lastFrame = 0
  const ar = alwaysRedraw((t) => VectorPath.circle(20 + t * 5));
  ar.rebuild(4.5, 270, { force: true });
  assert.equal(ar._lastTime, 4.5);
  assert.equal(ar._lastFrame, 270);
  const arCopy = ar.copy();
  assert.equal(arCopy._lastTime, 0);
  assert.equal(arCopy._lastFrame, 0);

  // [L2] isGradientPaint() rejects malformed coordinates, radii, units, and stops
  const target = new Node();
  const badGrads = [
    { __fmGradient: 'linear', x0: NaN, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] },
    { __fmGradient: 'linear', units: 'bogus', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] },
    { __fmGradient: 'radial', x0: 0.5, y0: 0.5, r0: -0.1, x1: 0.5, y1: 0.5, r1: 0.5, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] },
    { __fmGradient: 'radial', x0: 0.5, y0: 0.5, r0: 0, x1: 0.5, y1: 0.5, r1: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] },
    { __fmGradient: 'linear', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: -0.5, color: '#fff' }, { offset: 1, color: '#000' }] },
    { __fmGradient: 'linear', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: '' }, { offset: 1, color: '#000' }] },
    { __fmGradient: 'linear', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: '#fff' }] },
  ];
  for (const bg of badGrads) {
    assert.throws(() => target.setStyle({ fill: bg }), TypeError);
    assert.throws(() => target.setColor(bg), TypeError);
  }

  // [L3] strokeOpacity propagates & interpolates across alignPaths, morph, alignContours, morphPaths, MorphShape, replacementTransform, transformFromCopy, transformMatchingShapes
  const vpA = VectorPath.rect(-40, -40, 80, 80, { stroke: PALETTE.inkPure, strokeOpacity: 0.2, fill: null });
  const vpB = VectorPath.circle(40, { stroke: PALETTE.accentAmber, strokeOpacity: 0.8, fill: null });

  const [alA, alB] = alignPaths(vpA, vpB);
  assert.equal(alA.strokeOpacity, 0.2);
  assert.equal(alB.strokeOpacity, 0.8);

  const mMid = morph(vpA, vpB, 0.5);
  assert.ok(Math.abs(mMid.strokeOpacity - 0.5) < 1e-6);

  const [cA, cB] = alignContours(vpA, vpB, { samples: 24 });
  assert.equal(cA.strokeOpacity, 0.2);
  assert.equal(cB.strokeOpacity, 0.8);

  const mpMid = morphPaths(vpA, vpB, 0.5, { samples: 24 });
  assert.ok(Math.abs(mpMid.strokeOpacity - 0.5) < 1e-6);

  const ms = new MorphShape({ from: vpA, to: vpB, samples: 24 });
  assert.equal(ms.strokeOpacity, 0.2);
  assert.equal(ms.toVectorPath(0).strokeOpacity, 0.2);

  const rtA = vpA.copy();
  const rtB = vpB.copy();
  const tlRt = new Timeline({ fps: 60, duration: 1 });
  replacementTransform(tlRt, rtA, rtB, { at: 0, duration: 1, ease: 'linear', sfx: false });
  tlRt.bake();
  tlRt.evaluateFrame(30);
  assert.ok(Math.abs(rtA.strokeOpacity - 0.5) < 1e-6);

  const tfcA = vpA.copy();
  const tfcB = vpB.copy();
  const tlTfc = new Timeline({ fps: 60, duration: 1 });
  const { copy: tfcCopy } = transformFromCopy(tlTfc, tfcA, tfcB, { at: 0, duration: 1, ease: 'linear', sfx: false });
  tlTfc.bake();
  tlTfc.evaluateFrame(30);
  assert.ok(Math.abs(tfcCopy.strokeOpacity - 0.5) < 1e-6);

  const tmsA = vpA.copy();
  const tmsB = vpB.copy();
  const tlTms = new Timeline({ fps: 60, duration: 1 });
  transformMatchingShapes(tlTms, tmsA, tmsB, { at: 0, duration: 1, ease: 'linear', sfx: false });
  tlTms.bake();
  tlTms.evaluateFrame(30);
  assert.ok(Math.abs(tmsA.strokeOpacity - 0.5) < 1e-6);

  // [L4] transformFromCopy() .copy() fallback on TextNode & MathExpr + VectorPath.become() deep-clones stroke even if this.stroke === undefined
  const stL4 = new Stage();
  const txtSrc = new TextNode({ text: 'A', x: -100, y: 0 });
  const txtDst = new TextNode({ text: 'B', x: 100, y: 0 });
  stL4.add(txtSrc, txtDst);
  const tlL4 = new Timeline({ fps: 60, duration: 1 });
  const { copy: txtCopy } = transformFromCopy(tlL4, txtSrc, txtDst, { at: 0, duration: 1, ease: 'linear', sfx: false });
  assert.ok(txtCopy instanceof TextNode && txtCopy !== txtSrc);
  tlL4.bake();
  tlL4.evaluateFrame(30);
  assert.ok(Math.abs(txtCopy.x - 0) < 1e-6);
  assert.equal(txtCopy.visible, true);

  const vpUndef = VectorPath.rect(-10, -10, 20, 20);
  vpUndef.stroke = undefined;
  const gradStroke = linearGradient({ stops: [[0, PALETTE.accentAmber], [1, PALETTE.accentSlate]] });
  const vpSrcGrad = VectorPath.circle(20, { stroke: gradStroke });
  vpUndef.become(vpSrcGrad);
  assert.notEqual(vpUndef.stroke, vpSrcGrad.stroke);
  vpUndef.stroke.stops[0].color = '#000000';
  assert.equal(vpSrcGrad.stroke.stops[0].color, PALETTE.accentAmber);
});

test('W9-M1 Adversarial Round 2: 3-level nested reflect, Group/TMM/Derivation htmlId scoping, stretched Stack copy, function/private copy isolation, gradient structural rules & strict isGradientDescriptor', () => {
  // 1. [H1] 3-level nested reflection (VP -> Group -> VP and VP -> VP -> VP) across oblique mirror & negative scales
  const worldVerts = (vp) => {
    const m = vp.getWorldMatrix();
    const out = [];
    for (const seg of vp.segments) {
      for (const p of seg) out.push({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
    }
    return out;
  };
  const root3 = VectorPath.fromPoints([[-20, -10], [30, -5], [10, 25]], {
    closed: true, x: 40, y: -25, scaleX: -2.3, scaleY: 0.7, rotation: 0.52,
  });
  const midGrp = new Group({ x: 15, y: -8, scaleX: 1.7, scaleY: 0.5, rotation: -0.4 });
  const leafVp1 = VectorPath.fromPoints([[-8, -4], [12, 0], [4, 14]], {
    closed: true, x: -6, y: 9, scaleX: 1.4, scaleY: 0.8, rotation: 0.65,
  });
  midGrp.add(leafVp1);
  const midVp = VectorPath.fromPoints([[0, 0], [20, 5], [5, 18]], {
    closed: true, x: -12, y: 14, scaleX: 1.9, scaleY: -0.6, rotation: 0.33,
  });
  const leafVp2 = VectorPath.fromPoints([[-5, -5], [10, -2], [3, 12]], {
    closed: true, x: 8, y: -7, scaleX: -1.5, scaleY: 0.75, rotation: -0.8,
  });
  midVp.add(leafVp2);
  root3.add(midGrp, midVp);
  const lA = [-15, 22];
  const lB = [63, -41];
  const origL1 = worldVerts(leafVp1);
  const origL2 = worldVerts(leafVp2);
  root3.reflect(lA, lB);
  const refL1 = worldVerts(leafVp1);
  const refL2 = worldVerts(leafVp2);
  for (let i = 0; i < origL1.length; i++) {
    const exp = reflectPoint2D(origL1[i], lA, lB);
    assert.ok(Math.hypot(refL1[i].x - exp.x, refL1[i].y - exp.y) < 1e-6);
  }
  for (let i = 0; i < origL2.length; i++) {
    const exp = reflectPoint2D(origL2[i], lA, lB);
    assert.ok(Math.hypot(refL2[i].x - exp.x, refL2[i].y - exp.y) < 1e-6);
  }

  // 2. [H2] Unattached Group.add(mOrig.copy()) keeps underscore-id logical lookup + TransformMatchingMath & MathDerivation copy zero ID collisions
  const mBase = new MathExpr({ latex: '\\htmlId{term_a}{x^2} + \\htmlId{term_b}{y^2}' });
  const mGrpChild = mBase.copy();
  const unattachedGrp = new Group();
  unattachedGrp.add(mGrpChild);
  assert.equal(mGrpChild.id, 'group_c1');
  assert.ok(mGrpChild.getPart('term_a'), 'MathExpr copy added to unattached Group must keep logical lookup');
  assert.equal(mGrpChild.getPart('term_a').canonicalId, 'fm_tok_group_c1_term_a');

  const tmmSrc = new TransformMatchingMath({
    id: 't1',
    source: '\\htmlId{lhs}{x} + 1',
    target: '\\htmlId{lhs}{x} + 2',
  });
  const tmmC1 = tmmSrc.copy({ id: 't2' });
  const tmmC2 = tmmSrc.copy();
  const stTmm = new Stage();
  stTmm.add(tmmC1, tmmC2);
  const allTmmIds = [
    ...tmmC1._sourceExpr.getPartIds(),
    ...tmmC1._targetExpr.getPartIds(),
    ...tmmC2._sourceExpr.getPartIds(),
    ...tmmC2._targetExpr.getPartIds(),
  ];
  assert.equal(new Set(allTmmIds).size, allTmmIds.length, 'TransformMatchingMath copies must have zero duplicate htmlIds across src/dst and sibling copies');
  assert.ok(tmmC1._sourceExpr.getPart('lhs') && tmmC1._targetExpr.getPart('lhs'));

  const mdSrc = new MathDerivation({
    id: 'd1',
    steps: [
      new MathExpr({ latex: '\\htmlId{tok}{a} + b' }),
      new MathExpr({ latex: '\\htmlId{tok}{a} + c' }),
    ],
  });
  const mdC1 = mdSrc.copy();
  const mdC2 = mdSrc.copy();
  stTmm.add(mdC1, mdC2);
  const allMdIds = [
    ...mdC1._transitions.flatMap((tr) => [...tr._sourceExpr.getPartIds(), ...tr._targetExpr.getPartIds()]),
    ...mdC2._transitions.flatMap((tr) => [...tr._sourceExpr.getPartIds(), ...tr._targetExpr.getPartIds()]),
  ];
  assert.equal(new Set(allMdIds).size, allMdIds.length, 'MathDerivation copies must have zero duplicate htmlIds');

  // 3. [H4] Function properties preserved on Node.prototype.copy() + genuine copy() on MorphShape, Particles, ShowPassingFlash
  const warpFn = (x, y) => [x * 1.5, y * 0.5];
  const gw = new GridWarp({ warpFn });
  assert.equal(gw.copy().warpFn, warpFn);

  const fmtTick = (v) => `${v}u`;
  assert.equal(new Axes({ tickFormatter: fmtTick }).copy().tickFormatter, fmtTick);
  assert.equal(new ComplexPlane({ tickFormatter: fmtTick }).copy().tickFormatter, fmtTick);
  assert.equal(new NumberLine({ tickFormatter: fmtTick }).copy().tickFormatter, fmtTick);

  const msOrig = new MorphShape({ from: VectorPath.rect(-20, -20, 40, 40), to: VectorPath.circle(30), samples: 24 });
  const msCopy = msOrig.copy();
  assert.deepEqual(msCopy.getLocalBounds(), msOrig.getLocalBounds());
  assert.notEqual(msCopy._stages, msOrig._stages);

  const ptOrig = new Particles({ count: 85, seed: 42, width: 320, height: 180 });
  const ptCopy = ptOrig.copy();
  assert.equal(ptCopy.count, 85);
  assert.equal(ptCopy._x0.length, 85);
  assert.deepEqual(ptCopy.evaluateParticle(84, 0.5), ptOrig.evaluateParticle(84, 0.5));

  const spfOrig = new ShowPassingFlash({ path: VectorPath.rect(-50, -50, 100, 100), progress: 0.5 });
  const spfCopy = spfOrig.copy();
  assert.ok(spfCopy.getLocalBounds().width > 0);
  assert.notEqual(spfCopy._targetPath, spfOrig._targetPath);

  // 4. [M5] Gradient structural border-image applied & cleanly cleared when switching back to solid
  const mockRuleEl = { style: {} };
  const mStruct = new MathExpr({
    latex: '\\frac{a}{b}',
    color: linearGradient({ stops: [[0, '#FF0000'], [1, '#0000FF']] }),
  });
  mStruct._domElement = { style: {}, dataset: {} };
  mStruct._contentElement = {
    style: {},
    querySelectorAll: (sel) => (sel.includes('.frac-line') ? [mockRuleEl] : []),
  };
  mStruct._syncDynamicDomStyles();
  assert.ok(mockRuleEl.style.borderImage.includes('linear-gradient('));
  mStruct.setColor('#FFFFFF');
  assert.equal(mockRuleEl.style.borderImage, '');

  // 5. [M6] Stretched FlexRow.copy() preserves original stretch baselines
  const stRow = new FlexRow({ gap: 10, align: 'stretch' });
  const shortR = VectorPath.rect(-20, -10, 40, 20);
  const tallR = VectorPath.rect(-20, -30, 40, 60);
  stRow.add(shortR, tallR);
  assert.equal(shortR.scaleY, 3);
  const stRowCopy = stRow.copy();
  assert.equal(stRowCopy.children[0].scaleY, 3);
  stRowCopy.remove(stRowCopy.children[1]);
  assert.equal(stRowCopy.children[0].scaleY, 1, 'Removing tall sibling from copied FlexRow must restore original unstretched scaleY=1');

  // 6. [L2] isGradientDescriptor rejects malformed coordinates, radii, units, and stops consistently
  assert.equal(isGradientDescriptor({ __fmGradient: 'linear', x0: NaN, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] }), false);
  assert.equal(isGradientDescriptor({ __fmGradient: 'radial', x0: 0.5, y0: 0.5, r0: -1, x1: 0.5, y1: 0.5, r1: 0.5, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] }), false);
  assert.equal(isGradientDescriptor({ __fmGradient: 'radial', x0: 0.5, y0: 0.5, r0: 0, x1: 0.5, y1: 0.5, r1: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] }), false);
  assert.equal(isGradientDescriptor({ __fmGradient: 'linear', units: 'screen', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: '#fff' }, { offset: 1, color: '#000' }] }), false);
  assert.equal(isGradientDescriptor({ __fmGradient: 'linear', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: 2, color: '#fff' }, { offset: 1, color: '#000' }] }), false);
  assert.equal(isGradientDescriptor({ __fmGradient: 'linear', x0: 0, y0: 0, x1: 1, y1: 0, stops: [{ offset: 0, color: ' ' }, { offset: 1, color: '#000' }] }), false);
});
