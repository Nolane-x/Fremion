import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { LAYOUT } from '../src/core/palette.js';
import { TextNode } from '../src/primitives/text-node.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import {
  getNodeLayoutBounds,
  nextTo,
  alignTo,
  arrange,
  arrangeInGrid,
  fitIntoSafeArea,
  fitText,
  Stack,
  FlexRow,
  FlexCol,
} from '../src/core/layout.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

class RectBox extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'rect', ...opts });
    this.width = opts.width ?? 100;
    this.height = opts.height ?? 60;
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }
}

class TopLeftBox extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'tlbox', ...opts });
    this.width = opts.width ?? 80;
    this.height = opts.height ?? 40;
  }

  getLocalBounds() {
    return { x: 0, y: 0, width: this.width, height: this.height };
  }
}

test('nextTo positions nodes across all 4 directions, alignments, rotations, cross-parent spaces, and throws loudly', () => {
  const anchor = new RectBox({ x: 100, y: 50, width: 200, height: 100 }); // [0, 0]..[200, 100]
  const mover = new RectBox({ width: 80, height: 40 });

  nextTo(mover, anchor, 'right', { buff: 24, align: 'center' });
  // anchor right = 200, +24 = 224, mover halfW = 40 -> x = 264, y = 50
  assert.equal(mover.x, 264);
  assert.equal(mover.y, 50);

  nextTo(mover, anchor, 'left', { buff: 10, align: 'top' });
  // anchor left = 0, -10 = -10, mover right edge = -10 -> x = -50; top edge = 0 -> y = 20
  assert.equal(mover.x, -50);
  assert.equal(mover.y, 20);

  nextTo(mover, anchor, 'down', { buff: 20, align: 'right' });
  // anchor bottom = 100, +20 = 120 -> y = 140; anchor right = 200 -> x = 160
  assert.equal(mover.x, 160);
  assert.equal(mover.y, 140);

  nextTo(mover, anchor, 'up', { buff: 15, align: 'left' });
  // anchor top = 0, -15 = -15 -> y = -35; anchor left = 0 -> x = 40
  assert.equal(mover.x, 40);
  assert.equal(mover.y, -35);

  // Cross-parent world-space alignment (different rotated/translated parents)
  const gA = new Group({ x: 300, y: 100 });
  const tA = new RectBox({ x: 20, y: 0, width: 100, height: 40 }); // world [270, 80]..[370, 120]
  gA.add(tA);

  const gB = new Group({ x: -100, y: 50 });
  const tB = new RectBox({ width: 60, height: 20 });
  gB.add(tB);

  nextTo(tB, tA, 'right', { buff: 30 });
  const wbB = tB.getWorldBounds();
  const wbA = tA.getWorldBounds();
  assert.ok(Math.abs(wbB.x - (wbA.x + wbA.width + 30)) < 1e-9);
  assert.ok(Math.abs((wbB.y + wbB.height * 0.5) - (wbA.y + wbA.height * 0.5)) < 1e-9);

  // Loud error checks
  assert.throws(() => nextTo(null, anchor), TypeError);
  assert.throws(() => nextTo(mover, {}), TypeError);
  assert.throws(() => nextTo(mover, anchor, 'diagonal'), RangeError);
  assert.throws(() => nextTo(mover, anchor, 'right', { align: 'left' }), RangeError);
  assert.throws(() => nextTo(mover, anchor, 'up', { align: 'top' }), RangeError);
  assert.throws(() => nextTo(mover, anchor, 'right', { buff: NaN }), RangeError);
});

test('alignTo aligns all 6 edges cleanly and validates inputs', () => {
  const target = new RectBox({ x: 200, y: 100, width: 120, height: 80 }); // [140, 60]..[260, 140]
  const node = new RectBox({ x: 0, y: 0, width: 40, height: 20 });

  alignTo(node, target, 'left');
  assert.equal(node.x, 160);
  alignTo(node, target, 'right');
  assert.equal(node.x, 240);
  alignTo(node, target, 'top');
  assert.equal(node.y, 70);
  alignTo(node, target, 'bottom');
  assert.equal(node.y, 130);
  alignTo(node, target, 'centerX');
  assert.equal(node.x, 200);
  alignTo(node, target, 'centerY');
  assert.equal(node.y, 100);

  assert.throws(() => alignTo(null, target, 'left'), TypeError);
  assert.throws(() => alignTo(node, target, 'middle'), RangeError);
});

test('arrange and arrangeInGrid lay out heterogeneous nodes deterministically', () => {
  const a = new RectBox({ width: 100, height: 40 });
  const b = new RectBox({ width: 60, height: 80 });
  const c = new RectBox({ width: 40, height: 20 });

  // Horizontal arrange centered at origin: totalW = 100 + 20 + 60 + 20 + 40 = 240 -> [-120..+120]
  arrange([a, b, c], { direction: 'right', buff: 20, align: 'center', center: true });
  assert.ok(Math.abs(a.x - (-70)) < 1e-9);
  assert.ok(Math.abs(b.x - 30) < 1e-9);
  assert.ok(Math.abs(c.x - 100) < 1e-9);
  assert.ok(Math.abs(a.y) < 1e-9 && Math.abs(b.y) < 1e-9 && Math.abs(c.y) < 1e-9);

  // Vertical arrange without centering
  a.x = 50; a.y = -100;
  arrange([a, b], { direction: 'down', buff: 10, align: 'left', center: false });
  assert.equal(a.x, 50);
  assert.equal(a.y, -100);
  assert.equal(b.x, 30); // left edge of a is 0, b width is 60 -> center at 30
  assert.equal(b.y, -30); // bottom of a is -80, +10 = -70, +40 = -30

  assert.deepEqual(arrange([]), []);
  assert.throws(() => arrange('nope'), TypeError);
  assert.throws(() => arrange([a, null]), TypeError);
  assert.throws(() => arrange([a], { direction: 'out' }), RangeError);

  // Grid arrangement (2 cols, varying sizes)
  const gNodes = [
    new TopLeftBox({ width: 100, height: 40 }),
    new TopLeftBox({ width: 60, height: 80 }),
    new TopLeftBox({ width: 40, height: 30 }),
    new TopLeftBox({ width: 80, height: 50 }),
  ];
  // Col widths: [100, 80], Row heights: [80, 50], buffX=20, buffY=10 -> totalW=200, totalH=140
  arrangeInGrid(gNodes, { cols: 2, buffX: 20, buffY: 10, alignX: 'left', alignY: 'top', center: true });
  assert.equal(gNodes[0].x, -100);
  assert.equal(gNodes[0].y, -70);
  assert.equal(gNodes[1].x, 20);  // -100 + 100 + 20
  assert.equal(gNodes[1].y, -70);
  assert.equal(gNodes[2].x, -100);
  assert.equal(gNodes[2].y, 20);  // -70 + 80 + 10
  assert.equal(gNodes[3].x, 20);
  assert.equal(gNodes[3].y, 20);

  // Derive cols from rows
  const rowDerived = [new RectBox(), new RectBox(), new RectBox(), new RectBox(), new RectBox()];
  arrangeInGrid(rowDerived, { cols: null, rows: 2, center: true });
  assert.ok(rowDerived[2].y === rowDerived[0].y); // 3 columns -> item 2 is in row 0
  assert.ok(rowDerived[3].y > rowDerived[0].y);   // item 3 is in row 1

  assert.throws(() => arrangeInGrid(gNodes, { cols: 0 }), RangeError);
  assert.throws(() => arrangeInGrid(gNodes, { rows: 1.5 }), RangeError);
  assert.throws(() => arrangeInGrid(gNodes, { alignX: 'top' }), RangeError);
  assert.throws(() => arrangeInGrid(gNodes, { alignY: 'left' }), RangeError);
});

test('fitIntoSafeArea scales down oversized nodes uniformly and clamps within safe margins / rulerHeight', () => {
  const big = new RectBox({ x: 400, y: 300, width: 3360, height: 1736 });
  fitIntoSafeArea(big);
  const sb = big.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
  assert.ok(sb.x >= LAYOUT.safeX - 1e-6);
  assert.ok(sb.x + sb.width <= LAYOUT.width - LAYOUT.safeX + 1e-6);
  assert.ok(sb.y >= LAYOUT.safeY - 1e-6);
  assert.ok(sb.y + sb.height <= LAYOUT.height - LAYOUT.rulerHeight + 1e-6);
  assert.ok(Math.abs(big.scaleX - big.scaleY) < 1e-9);
  assert.ok(big.scaleX <= 0.5 + 1e-9);

  // Small off-screen node clamps without shrinking
  const small = new RectBox({ x: -1000, y: 600, width: 120, height: 80 });
  fitIntoSafeArea(small);
  const smallSb = small.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
  assert.equal(small.scaleX, 1);
  assert.equal(small.scaleY, 1);
  assert.ok(Math.abs(smallSb.x - LAYOUT.safeX) < 1e-6);
  assert.ok(Math.abs((smallSb.y + smallSb.height) - (LAYOUT.height - LAYOUT.rulerHeight)) < 1e-6);

  // hasTimelineRuler: false allows down to H - safeY (1000)
  const noRuler = new RectBox({ x: 0, y: 600, width: 120, height: 80 });
  fitIntoSafeArea(noRuler, { hasTimelineRuler: false });
  const nrSb = noRuler.getScreenBounds(null, LAYOUT.width, LAYOUT.height, 0);
  assert.ok(Math.abs((nrSb.y + nrSb.height) - (LAYOUT.height - LAYOUT.safeY)) < 1e-6);

  assert.throws(() => fitIntoSafeArea(null), TypeError);
  assert.throws(() => fitIntoSafeArea(small, { width: 0 }), RangeError);
  assert.throws(() => fitIntoSafeArea(small, { safeX: 1000 }), RangeError);

  // Non-identity camera (zoom + rotation) with rotated parent Group
  const cam = new Camera({ x: 80, y: -40, zoom: 2, rotation: Math.PI / 6 });
  const parentGroup = new Group({ x: 120, y: 60, rotation: -Math.PI / 4, scaleX: 1.5, scaleY: 1 });
  const nestedBox = new RectBox({ x: 300, y: -200, width: 1200, height: 900 });
  parentGroup.add(nestedBox);
  fitIntoSafeArea(nestedBox, { camera: cam, padding: 12 });
  const nestedSb = nestedBox.getScreenBounds(cam, LAYOUT.width, LAYOUT.height, 0);
  assert.ok(nestedSb.x >= LAYOUT.safeX + 12 - 1e-6);
  assert.ok(nestedSb.x + nestedSb.width <= LAYOUT.width - LAYOUT.safeX - 12 + 1e-6);
  assert.ok(nestedSb.y >= LAYOUT.safeY + 12 - 1e-6);
  assert.ok(nestedSb.y + nestedSb.height <= LAYOUT.height - LAYOUT.rulerHeight - 12 + 1e-6);
});

test('fitText performs deterministic 12-iteration binary search on Vietnamese TextNode and MathExpr', () => {
  const longText = new TextNode({
    text: 'Định lý cơ bản của giải tích'.normalize('NFD'),
    fontSize: 64,
  });
  fitText(longText, { maxWidth: 420, minFontSize: 14 });
  const b = longText.getLocalBounds();
  assert.ok(b.width <= 420 + 1e-6, `Expected width <= 420, got ${b.width}`);
  assert.ok(longText.fontSize >= 14 && longText.fontSize < 64);

  // Already fits -> keeps maxFontSize / current fontSize
  const shortText = new TextNode({ text: 'OK', fontSize: 32 });
  fitText(shortText, { maxWidth: 500 });
  assert.equal(shortText.fontSize, 32);

  // Even minFontSize overflows -> clamps to minFontSize
  const tinyBoxText = new TextNode({ text: 'Rất dài không thể vừa trong 20px', fontSize: 48 });
  fitText(tinyBoxText, { maxWidth: 20, minFontSize: 14 });
  assert.equal(tinyBoxText.fontSize, 14);

  // MathExpr compatibility
  const eq = new MathExpr({ latex: '\\int_a^b f\'(x)\\,dx = f(b) - f(a)', fontSize: 60 });
  fitText(eq, { maxWidth: 260, minFontSize: 14 });
  assert.ok(eq.getLocalBounds().width <= 260 + 1e-6);

  assert.throws(() => fitText(null, { maxWidth: 100 }), TypeError);
  assert.throws(() => fitText(new Node(), { maxWidth: 100 }), TypeError);
  assert.throws(() => fitText(shortText, { maxWidth: 0 }), RangeError);
  assert.throws(() => fitText(shortText, { maxWidth: 100, minFontSize: -2 }), RangeError);
  assert.throws(() => fitText(shortText, { maxWidth: 100, minFontSize: 24, maxFontSize: 16 }), RangeError);
});

test('Stack, FlexRow, FlexCol validate options, pack children deterministically, and reflow via stage.relayout()', () => {
  assert.throws(() => new Stack({ direction: 'diagonal' }), RangeError);
  assert.throws(() => new Stack({ gap: -4 }), RangeError);
  assert.throws(() => new Stack({ padding: -1 }), RangeError);
  assert.throws(() => new Stack({ align: 'baseline' }), RangeError);
  assert.throws(() => new Stack({ justify: 'space-around' }), RangeError);
  assert.throws(() => new Stack({ width: -10 }), RangeError);
  assert.throws(() => new Stack({ height: NaN }), RangeError);

  const r1 = new RectBox({ width: 100, height: 40 });
  const r2 = new RectBox({ width: 60, height: 80 });
  const hidden = new RectBox({ width: 500, height: 500, visible: false });
  const row = new FlexRow({ gap: 20, padding: { top: 10, right: 15, bottom: 10, left: 15 }, align: 'end' });
  row.add(r1, hidden, r2);

  // Total innerW = 100 + 20 + 60 = 180; totalW = 180 + 30 = 210; totalH = 80 + 20 = 100
  const rb = row.getLocalBounds();
  assert.deepEqual(rb, { x: -105, y: -50, width: 210, height: 100 });
  // r1 aligned to bottom: innerBottom = 40 -> r1.y = 20; r1 left = -105 + 15 = -90 -> r1.x = -40
  assert.equal(r1.x, -40);
  assert.equal(r1.y, 20);
  // r2 left = -90 + 100 + 20 = 30 -> r2.x = 60, y = 0
  assert.equal(r2.x, 60);
  assert.equal(r2.y, 0);

  // space-between with fixed width
  const sb1 = new RectBox({ width: 40, height: 20 });
  const sb2 = new RectBox({ width: 40, height: 20 });
  const sb3 = new RectBox({ width: 40, height: 20 });
  const spacedRow = new FlexRow({ width: 320, padding: 10, justify: 'space-between' });
  spacedRow.add(sb1, sb2, sb3);
  assert.equal(sb1.x, -130); // innerLeft = -150, +20
  assert.equal(sb2.x, 0);
  assert.equal(sb3.x, 130);

  // stretch along cross-axis (idempotent across repeated relayout, and shrinks cleanly when wider sibling is removed/hidden)
  const st1 = new RectBox({ width: 40, height: 20 });
  const st2 = new RectBox({ width: 80, height: 20 });
  const col = new FlexCol({ gap: 10, align: 'stretch' });
  col.add(st1, st2);
  assert.equal(st1.scaleX, 2);
  assert.equal(st2.scaleX, 1);
  col.relayout();
  assert.equal(st1.scaleX, 2);

  st2.visible = false;
  col.relayout();
  assert.equal(st1.scaleX, 1, 'Removed/hidden wider sibling must allow stretched child to shrink back to baseline');
  assert.equal(col.getLocalBounds().width, 40);

  st2.visible = true;
  col.relayout();
  assert.equal(st1.scaleX, 2);
  col.remove(st2);
  assert.equal(st1.scaleX, 1);
  col.remove(st1);
  assert.equal(st1.scaleX, 1);

  // stage.relayout() walks bottom-up and triggers registered layout passes
  const stage = new Stage();
  const dynamicText = new TextNode({ text: 'Ngắn', fontSize: 30 });
  const innerRow = new FlexRow({ gap: 16 });
  const badge = new RectBox({ width: 40, height: 40 });
  innerRow.add(dynamicText, badge);

  const outerCol = new FlexCol({ gap: 20 });
  const header = new RectBox({ width: 200, height: 50 });
  outerCol.add(header, innerRow);

  const sideNote = new RectBox({ width: 80, height: 40 });
  stage.add(outerCol, sideNote);

  let passCount = 0;
  stage.registerLayoutPass(() => {
    passCount++;
    nextTo(sideNote, outerCol, 'right', { buff: 32 });
  });
  assert.throws(() => stage.registerLayoutPass('not-a-fn'), TypeError);

  stage.relayout();
  const widthBefore = outerCol.getLocalBounds().width;
  const sideXBefore = sideNote.x;

  // Simulate post-RenderGate font/text update
  dynamicText.text = 'Biểu thức giải tích dài hơn rất nhiều';
  dynamicText.invalidateBounds();
  stage.relayout();

  assert.equal(passCount, 2);
  assert.ok(outerCol.getLocalBounds().width > widthBefore);
  assert.ok(sideNote.x > sideXBefore);
});

test('TextNode & MathExpr getAnalyticalBounds() are independent of Canvas measureText / DOM getBoundingClientRect and getNodeLayoutBounds honors { analytical: true }', () => {
  const customMeasureCtx = {
    font: '',
    letterSpacing: '0px',
    save() {},
    restore() {},
    measureText(str) {
      return {
        width: str.length * 100,
        fontBoundingBoxAscent: 40,
        fontBoundingBoxDescent: 10,
      };
    },
  };
  const tn = new TextNode({
    text: 'Đạo hàm tức thời',
    fontSize: 32,
    measureCtx: customMeasureCtx,
  });

  const localB = tn.getLocalBounds();
  const analyticalB = tn.getAnalyticalBounds();
  assert.ok(localB.width >= 1500, `Expected mocked Canvas measureText width >= 1500, got ${localB.width}`);
  assert.ok(analyticalB.width > 100 && analyticalB.width < 600, `Expected analytical grapheme estimate in (100, 600), got ${analyticalB.width}`);
  assert.deepEqual(getNodeLayoutBounds(tn), localB);
  assert.deepEqual(getNodeLayoutBounds(tn, { analytical: true }), analyticalB);

  const math = new MathExpr({ latex: '\\frac{x^2 + 1}{x - 1}', fontSize: 40 });
  const mathAnalytical = math.getAnalyticalBounds();
  assert.ok(mathAnalytical.width > 0 && mathAnalytical.height > 0);
  assert.deepEqual(getNodeLayoutBounds(math, { analytical: true }), mathAnalytical);
});

test('Constitutional Laws 1, 4, 6 static hygiene on src/core/layout.js', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/layout.js'), 'utf8');
  assert.equal(/\bMath\.random\s*\(/.test(src), false, 'layout.js must not call Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(src), false, 'layout.js must not call Date.now()');
  assert.equal(/\bGeorgia\b/.test(src), false, 'layout.js must not reference Georgia');
  assert.equal(/['"]node:/.test(src), false, 'layout.js must remain browser-safe (zero static node:* imports)');
});
