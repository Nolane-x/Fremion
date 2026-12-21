import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as Fremion from '../src/index.js';
import {
  PluginRegistry,
  defaultPluginRegistry,
  MANIM_UNIT_PX,
  ORIGIN,
  UP,
  DOWN,
  LEFT,
  RIGHT,
  UL,
  UR,
  DL,
  DR,
  IN,
  OUT,
  PI,
  TAU,
  DEGREES,
  scaleVec,
  VMobject,
  VGroup,
  Circle,
  Square,
  Rectangle,
  RoundedRectangle,
  Dot,
  Line,
  Arrow,
  DoubleArrow,
  Tex,
  MathTex,
  Text,
  MarkupText,
  BulletedList,
  Title,
  Paragraph,
  rateFuncs,
  TransformMatchingMath,
  VectorPath,
  Animation,
  Camera,
  Stage,
  Timeline,
  resolveSceneMetadata,
  normalizeSceneModule,
  PALETTE,
} from '../src/index.js';

import {
  decodePngRgba,
  encodePngRgba,
  comparePngBuffers,
  assertBitIdenticalFrames,
  assertVisualMatch,
} from './lib/visual-regression.mjs';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

// ============================================================================
// 1. PluginRegistry & defaultPluginRegistry
// ============================================================================

test('W9-M6: PluginRegistry register, query, duplicate guard, transactional rollback, unregister & child isolation', () => {
  assert.ok(defaultPluginRegistry instanceof PluginRegistry);

  const reg = new PluginRegistry();

  class StarHex extends VectorPath {}
  class PulseAnim extends Animation {}
  class WideCam extends Camera {}
  const customEase = (t) => t * t;
  const hookOrder = [];

  reg.register({
    name: 'math-pack',
    version: '1.2.3',
    primitives: { StarHex },
    animations: { PulseAnim },
    easings: { customEase },
    cameras: { WideCam },
    hooks: {
      'scene:init': (payload) => {
        hookOrder.push(`math-pack:${payload.id}`);
        return 'from-math-pack';
      },
    },
    setup(scoped) {
      scoped.registerEasing('setupEase', (t) => 1 - (1 - t) * (1 - t));
      scoped.registerHook('scene:init', (payload) => {
        hookOrder.push(`math-pack-setup:${payload.id}`);
        return 'from-setup';
      });
    },
  });

  assert.equal(reg.has('math-pack'), true);
  assert.equal(reg.get('math-pack').version, '1.2.3');
  assert.deepEqual(reg.list().map((p) => p.name), ['math-pack']);
  assert.equal(reg.getPrimitive('StarHex'), StarHex);
  assert.equal(reg.getAnimation('PulseAnim'), PulseAnim);
  assert.equal(reg.getEasing('customEase'), customEase);
  assert.equal(typeof reg.getEasing('setupEase'), 'function');
  assert.equal(reg.getCamera('WideCam'), WideCam);
  assert.deepEqual(reg.listPrimitives(), ['StarHex']);
  assert.deepEqual(reg.listAnimations(), ['PulseAnim']);
  assert.deepEqual(reg.listEasings(), ['customEase', 'setupEase']);
  assert.deepEqual(reg.listCameras(), ['WideCam']);

  // Duplicate guard
  assert.throws(
    () => reg.register({ name: 'math-pack', version: '1.2.4' }),
    /already registered/,
  );

  // Strict schema validation
  assert.throws(() => reg.register(null), TypeError);
  assert.throws(() => reg.register({ name: '   ', version: '1.0.0' }), RangeError);
  assert.throws(() => reg.register({ name: 'bad-ver', version: 'v1' }), RangeError);
  assert.throws(
    () => reg.register({ name: 'bad-prim', version: '1.0.0', primitives: { Foo: 42 } }),
    TypeError,
  );

  // Transactional rollback on failing setup()
  class OrphanNode extends VectorPath {}
  assert.throws(
    () => reg.register({
      name: 'broken-plugin',
      version: '0.1.0',
      primitives: { OrphanNode },
      hooks: { 'scene:init': () => 'should-not-run' },
      setup(scoped) {
        scoped.registerEasing('orphanEase', (t) => t);
        throw new Error('setup boom');
      },
    }),
    /setup boom/,
  );
  assert.equal(reg.has('broken-plugin'), false);
  assert.equal(reg.getPrimitive('OrphanNode'), undefined);
  assert.equal(reg.getEasing('orphanEase'), undefined);

  // Transactional rollback on overwrite failure restores prior plugin intact
  assert.throws(
    () => reg.register({
      name: 'math-pack',
      version: '2.0.0',
      setup() {
        throw new Error('upgrade failed');
      },
    }, { overwrite: true }),
    /upgrade failed/,
  );
  assert.equal(reg.get('math-pack').version, '1.2.3');
  assert.equal(reg.getPrimitive('StarHex'), StarHex);

  // Deterministic hook execution order
  const res = reg.runHooks('scene:init', { id: 'demo' });
  assert.deepEqual(res, ['from-math-pack', 'from-setup']);
  assert.deepEqual(hookOrder, ['math-pack:demo', 'math-pack-setup:demo']);

  // Isolated child registry inherits parent without leaking mutations upward
  const child = reg.createChild();
  class ChildShape extends VectorPath {}
  child.register({
    name: 'child-ext',
    version: '1.0.0',
    primitives: { ChildShape },
    hooks: {
      'scene:init': () => 'from-child',
    },
  });
  assert.equal(child.has('math-pack'), true);
  assert.equal(child.has('child-ext'), true);
  assert.equal(child.getPrimitive('StarHex'), StarHex);
  assert.equal(child.getPrimitive('ChildShape'), ChildShape);
  assert.equal(reg.has('child-ext'), false);
  assert.equal(reg.getPrimitive('ChildShape'), undefined);
  assert.deepEqual(child.runHooks('scene:init', { id: 'c1' }), ['from-math-pack', 'from-setup', 'from-child']);

  const snap = child.snapshot();
  assert.equal(Object.isFrozen(snap), true);
  assert.deepEqual(snap.primitives, ['StarHex', 'ChildShape']);
  assert.equal(snap.hooks['scene:init'], 3);

  // Unregister cleanly removes ALL contributed items & hooks
  assert.equal(reg.unregister('math-pack'), true);
  assert.equal(reg.unregister('math-pack'), false);
  assert.equal(reg.has('math-pack'), false);
  assert.equal(reg.getPrimitive('StarHex'), undefined);
  assert.equal(reg.getAnimation('PulseAnim'), undefined);
  assert.equal(reg.getEasing('customEase'), undefined);
  assert.equal(reg.getEasing('setupEase'), undefined);
  assert.equal(reg.getCamera('WideCam'), undefined);
  assert.deepEqual(reg.runHooks('scene:init', { id: 'after' }), []);

  child.clear();
  assert.deepEqual(child.listPrimitives(), []);

  // Overwrite ownership cleanup across plugins & direct registrations
  const ownReg = new PluginRegistry();
  class PrimA extends VectorPath {}
  class PrimB extends VectorPath {}
  class PrimC extends VectorPath {}
  ownReg.register({ name: 'plugA', version: '1.0.0', primitives: { Shared: PrimA } });
  ownReg.register({ name: 'plugB', version: '1.0.0', primitives: { Shared: PrimB } }, { overwrite: true });
  assert.deepEqual(ownReg.get('plugA').primitives, [], 'Overwritten primitive must detach from prior plugin record');
  assert.deepEqual(ownReg.get('plugB').primitives, ['Shared']);
  assert.equal(ownReg.getPrimitive('Shared'), PrimB);

  ownReg.registerPrimitive('Shared', PrimC, { overwrite: true });
  assert.deepEqual(ownReg.get('plugB').primitives, [], 'Direct overwrite must detach primitive from plugin record');
  assert.equal(ownReg.getPrimitive('Shared'), PrimC);

  // Child plugin shadowing same-named parent plugin shadows its hooks cleanly
  const pReg = new PluginRegistry();
  pReg.register({
    name: 'core',
    version: '1.0.0',
    hooks: { init: () => 'parent-core' },
  });
  pReg.register({
    name: 'aux',
    version: '1.0.0',
    hooks: { init: () => 'parent-aux' },
  });
  const cReg = pReg.createChild();
  cReg.register({
    name: 'core',
    version: '2.0.0',
    hooks: { init: () => 'child-core' },
  });
  assert.deepEqual(cReg.runHooks('init'), ['parent-aux', 'child-core']);
  assert.deepEqual(pReg.runHooks('init'), ['parent-core', 'parent-aux']);

  // setup(registry) exposes full query API (list, listPrimitives, runHooks, snapshot)
  let setupSawList = null;
  ownReg.register({
    name: 'query-setup',
    version: '1.0.0',
    setup(scoped) {
      setupSawList = {
        prims: scoped.listPrimitives(),
        plugins: scoped.list().map((p) => p.name),
        snap: scoped.snapshot(),
      };
    },
  });
  assert.deepEqual(setupSawList.prims, ['Shared']);
  assert.ok(setupSawList.plugins.includes('query-setup'));
  assert.equal(Object.isFrozen(setupSawList.snap), true);
});

// ============================================================================
// 2. Manim CE Compat Layer (Constants, Mobjects, Copy, rateFuncs)
// ============================================================================

test('W9-M6: manim-compat constants, scaleVec & rateFuncs (camelCase + snake_case)', () => {
  assert.equal(MANIM_UNIT_PX, 100);
  assert.deepEqual(ORIGIN, [0, 0]);
  assert.deepEqual(UP, [0, -1]);
  assert.deepEqual(DOWN, [0, 1]);
  assert.deepEqual(LEFT, [-1, 0]);
  assert.deepEqual(RIGHT, [1, 0]);
  assert.deepEqual(UL, [-1, -1]);
  assert.deepEqual(UR, [1, -1]);
  assert.deepEqual(DL, [-1, 1]);
  assert.deepEqual(DR, [1, 1]);
  assert.deepEqual(IN, [0, 0, -1]);
  assert.deepEqual(OUT, [0, 0, 1]);
  assert.equal(Object.isFrozen(UP), true);
  assert.equal(PI, Math.PI);
  assert.equal(TAU, Math.PI * 2);
  assert.ok(Math.abs(90 * DEGREES - Math.PI / 2) < 1e-12);

  assert.deepEqual(scaleVec(RIGHT, MANIM_UNIT_PX), [100, 0]);
  assert.deepEqual(scaleVec(UP, 50), [0, -50]);
  assert.deepEqual(scaleVec(OUT, 3), [0, 0, 3]);
  assert.deepEqual(scaleVec([3, 4]), [3, 4]);
  assert.throws(() => scaleVec([1]), TypeError);
  assert.throws(() => scaleVec([1, NaN], 2), RangeError);
  assert.throws(() => scaleVec(UP, Infinity), RangeError);

  assert.equal(Object.isFrozen(rateFuncs), true);
  for (const [camel, snake] of [
    ['rushInto', 'rush_into'],
    ['rushFrom', 'rush_from'],
    ['slowInto', 'slow_into'],
    ['doubleSmooth', 'double_smooth'],
    ['thereAndBack', 'there_and_back'],
    ['thereAndBackWithPause', 'there_and_back_with_pause'],
    ['runningStart', 'running_start'],
    ['exponentialDecay', 'exponential_decay'],
    ['notQuiteThere', 'not_quite_there'],
    ['squishRateFunc', 'squish_rate_func'],
  ]) {
    assert.equal(rateFuncs[camel], rateFuncs[snake], `rateFuncs.${camel} must alias rateFuncs.${snake}`);
  }

  assert.equal(rateFuncs.linear(0.5), 0.5);
  assert.equal(rateFuncs.smooth(0), 0);
  assert.equal(rateFuncs.smooth(1), 1);
  assert.equal(rateFuncs.slowInto(0), 0);
  assert.equal(rateFuncs.slowInto(1), 1);
  assert.ok(Math.abs(rateFuncs.slowInto(0.5) - Math.sqrt(0.75)) < 1e-12);
  assert.equal(rateFuncs.exponentialDecay(0), 0);
  assert.ok(rateFuncs.exponentialDecay(0.1, 0.1) > 0.49 && rateFuncs.exponentialDecay(0.1, 0.1) < 0.51);
  assert.equal(rateFuncs.thereAndBack(0.5), 1);
  assert.equal(rateFuncs.wiggle(0), 0);
  assert.equal(rateFuncs.lingering(0.9), 1);
  const sq = rateFuncs.squishRateFunc(rateFuncs.linear, 0.25, 0.75);
  assert.equal(sq(0.25), 0);
  assert.equal(sq(0.5), 0.5);
  assert.equal(sq(0.75), 1);
});

test('W9-M6: manim-compat Mobject subclasses, methods, NFC, XSS-safe MarkupText & subclass-preserving copy()', () => {
  // VMobject, Circle, Square, Rectangle, RoundedRectangle, Dot
  const vm = new VMobject({ points: [[0, 0], [50, 0], [50, 50]], closed: true, color: PALETTE.accentSlate });
  const vmCopy = vm.copy();
  assert.ok(vmCopy instanceof VMobject);
  assert.notEqual(vmCopy, vm);

  const circle = new Circle({ radius: 100, x: 20, y: -10, color: PALETTE.accentSlate });
  const p0 = circle.pointAtAngle(0);
  assert.ok(Math.abs(p0.x - 120) < 1e-9 && Math.abs(p0.y - (-10)) < 1e-9);
  const p90 = circle.pointAtAngle(Math.PI / 2);
  assert.ok(Math.abs(p90.x - 20) < 1e-9 && Math.abs(p90.y - 90) < 1e-9);
  const cCopy = circle.copy();
  assert.ok(cCopy instanceof Circle);
  assert.equal(cCopy.radius, 100);
  cCopy.x = 500;
  assert.equal(circle.x, 20);

  const sq = new Square({ sideLength: 120 });
  assert.ok(sq.copy() instanceof Square);
  assert.equal(sq.getLocalBounds().width, 120);

  const rect = new Rectangle({ width: 200, height: 100 });
  assert.ok(rect.copy() instanceof Rectangle);
  assert.equal(rect.getLocalBounds().width, 200);

  const rrect = new RoundedRectangle({ width: 200, height: 100, cornerRadius: 16 });
  assert.ok(rrect.copy() instanceof RoundedRectangle);
  assert.equal(rrect.cornerRadius, 16);

  const dot = new Dot({ point: [30, -40], radius: 10 });
  assert.equal(dot.x, 30);
  assert.equal(dot.y, -40);
  assert.ok(dot.copy() instanceof Dot);
  const dot2 = new Dot([15, 25], { radius: 12, color: PALETTE.accentAmber });
  assert.equal(dot2.x, 15);
  assert.equal(dot2.y, 25);
  assert.equal(dot2.radius, 12);
  assert.equal(dot2.color, PALETTE.accentAmber);

  // VGroup variadic + array+opts + copy
  const vg1 = new VGroup(circle, sq);
  assert.equal(vg1.children.length, 2);
  const vg2 = new VGroup([rect, rrect], { x: 50, y: 20 });
  assert.equal(vg2.children.length, 2);
  assert.equal(vg2.x, 50);
  const vgCopy = vg2.copy();
  assert.ok(vgCopy instanceof VGroup);
  assert.equal(vgCopy.children.length, 2);
  assert.throws(() => new VGroup('not-a-node'), TypeError);

  // Line, Arrow, DoubleArrow
  const line = new Line([0, 0], [30, 40]);
  assert.deepEqual(line.getStart(), { x: 0, y: 0 });
  assert.deepEqual(line.getEnd(), { x: 30, y: 40 });
  assert.ok(Math.abs(line.getLength() - 50) < 1e-9);
  assert.ok(Math.abs(line.getAngle() - Math.atan2(40, 30)) < 1e-9);
  assert.deepEqual(line.getUnitVector(), [0.6, 0.8]);
  assert.ok(line.copy() instanceof Line);

  const arrow = new Arrow({ start: [-100, 0], end: [100, 0], color: PALETTE.accentAmber });
  assert.deepEqual(arrow.getTip(), { x: 100, y: 0 });
  assert.equal(arrow.getLength(), 200);
  assert.ok(arrow.copy() instanceof Arrow);

  const darrow = new DoubleArrow([0, -50], [0, 50]);
  assert.deepEqual(darrow.getTip(), { x: 0, y: 50 });
  assert.deepEqual(darrow.getStartTip(), { x: 0, y: -50 });
  assert.ok(darrow.copy() instanceof DoubleArrow);

  // Tex & MathTex with multi-part auto-\htmlId for TransformMatchingTex
  const eq1 = new MathTex(['a^2', '+', 'b^2', '=', 'c^2'], { id: 'mt_1' });
  const eq2 = new MathTex(['c^2', '=', 'a^2', '+', 'b^2'], { id: 'mt_2' });
  assert.match(eq1.latex, /\\htmlId\{fm_tok_mt_1_/);
  assert.equal(eq1.getPartIds().length, 5);
  const tm = new TransformMatchingMath({ source: eq1, target: eq2 });
  const plan = tm._getMatchPlan();
  assert.equal(plan.matched.length, 5, 'All 5 reordered MathTex array parts must match cleanly');
  assert.equal(plan.exit.length, 0);
  assert.equal(plan.enter.length, 0);
  const eq1Copy = eq1.copy();
  assert.ok(eq1Copy instanceof MathTex);
  assert.notEqual(eq1Copy.id, eq1.id);
  assert.notEqual(eq1Copy.latex, eq1.latex, 'MathTex.copy() must re-scope \\htmlId to avoid duplicate DOM IDs');
  assert.ok(eq1.getPart('0'), 'MathTex multi-part must resolve numeric index alias "0"');
  assert.ok(eq1.getPart('a^2'), 'MathTex multi-part must resolve raw TeX alias "a^2"');
  assert.ok(eq1Copy.getPart('a^2'), 'MathTex.copy() must preserve part aliases');

  // Duplicate LaTeX tokens inside MathTex array must match 1:1 without collapsing
  const dup1 = new MathTex(['x', '+', 'x', '=', '2x'], { id: 'dup_1' });
  const dup2 = new MathTex(['2x', '=', 'x', '+', 'x'], { id: 'dup_2' });
  const dupPlan = new TransformMatchingMath({ source: dup1, target: dup2 })._getMatchPlan();
  assert.equal(dupPlan.matched.length, 5);
  assert.equal(dupPlan.exit.length, 0);
  assert.equal(dupPlan.enter.length, 0);

  const tex = new Tex('\\text{Định lý } a^2 + b^2 = c^2');
  assert.ok(tex.copy() instanceof Tex);

  // Text (NFC)
  const nfd = 'Tie\u0302\u0301ng Vie\u0323\u0302t';
  const txt = new Text(nfd);
  assert.equal(txt.text, nfd.normalize('NFC'));
  assert.ok(txt.copy() instanceof Text);

  // MarkupText (bold, italic, underline, span color, XSS strip, NFC)
  const mt = new MarkupText(
    '<b>Đậm</b> <i>nghiêng</i> <u>gạch</u> <span color="#EAB308">vàng</span><script>alert(1)</script><img src=x onerror=alert(2)>',
  );
  assert.equal(mt.lineNodes.length, 1);
  assert.equal(mt.parsedSpans.some((s) => s.weight === 700 && s.text === 'Đậm'), true);
  assert.equal(mt.parsedSpans.some((s) => s.italic === true && s.text === 'nghiêng'), true);
  assert.equal(mt.parsedSpans.some((s) => s.underline === true && s.text === 'gạch'), true);
  assert.equal(mt.parsedSpans.some((s) => s.color === '#EAB308' && s.text === 'vàng'), true);
  const renderedAll = mt.parsedSpans.map((s) => s.text).join('');
  assert.equal(renderedAll.includes('alert'), false, 'MarkupText must strip <script> contents and unsafe tags');
  assert.ok(mt.copy() instanceof MarkupText);

  // MarkupText edge cases: inequalities, misnested tags, self-closing tags, unclosed <script>, multiline <br/> + \n
  const mtIneq = new MarkupText('a < b > c');
  assert.deepEqual(mtIneq.parsedSpans, [{ text: 'a < b > c' }]);

  const mtMisnested = new MarkupText('<b><i>A</b>B</i>');
  assert.deepEqual(mtMisnested.parsedSpans, [
    { text: 'A', weight: 700, italic: true },
    { text: 'B', italic: true },
  ]);

  const mtMisnestedSpan = new MarkupText('<span color="#EAB308"><b>A</span>B</b>');
  assert.deepEqual(mtMisnestedSpan.parsedSpans, [
    { text: 'A', weight: 700, color: '#EAB308' },
    { text: 'B', weight: 700 },
  ]);

  const mtSelfClose = new MarkupText('<span color="#EAB308" />plain');
  assert.deepEqual(mtSelfClose.parsedSpans, [{ text: 'plain' }]);

  const mtUnclosedScript = new MarkupText('ok<script>alert(1)');
  assert.deepEqual(mtUnclosedScript.parsedSpans, [{ text: 'ok' }]);

  const mtMulti = new MarkupText('L1<br/>L2<br>L3\nL4');
  assert.equal(mtMulti.lineNodes.length, 4);

  // BulletedList & fadeAllBut (plus $$ edge case & math items)
  const bl = new BulletedList(['Mục một', 'Mục hai', 'Mục ba']);
  assert.equal(bl.children.length, 3);
  bl.fadeAllBut(1, 0.25);
  assert.equal(bl.getItem(0).opacity, 0.25);
  assert.equal(bl.getItem(1).opacity, 1);
  assert.equal(bl.getItem(2).opacity, 0.25);
  assert.throws(() => bl.getItem(5), RangeError);
  assert.throws(() => bl.fadeAllBut(-1), RangeError);
  assert.ok(bl.copy() instanceof BulletedList);

  const blEmptyDollar = new BulletedList(['$$', '$x^2$']);
  assert.equal(blEmptyDollar.getItem(0).type, 'TextNode', 'Empty "$$" must not create empty MathExpr');
  assert.equal(blEmptyDollar.getItem(1).type, 'Group');

  // Auto-ID uniqueness across multiple un-ID'd composite instances mounted on a Stage
  const idStage = new Stage();
  const tA = new Title('A', { overlay: true, glowColor: '#EAB308', glowBlur: 6 });
  const tB = new Title('B');
  const mA = new MarkupText('<b>A</b>');
  const mB = new MarkupText('<b>B</b>');
  const bA = new BulletedList(['$x^2$', 'one']);
  const bB = new BulletedList(['$y^2$', 'two']);
  const pA = new Paragraph(['p1']);
  const pB = new Paragraph(['p2']);
  idStage.root.add(tA, tB, mA, mB, bA, bB, pA, pB);
  const allIds = idStage.root.getFamily({ includeSelf: false }).map((n) => n.id);
  assert.equal(new Set(allIds).size, allIds.length, `Duplicate descendant IDs detected: ${JSON.stringify(allIds)}`);

  // Base Node properties preserved on composite copy()
  const tACopy = tA.copy();
  assert.equal(tACopy.overlay, true);
  assert.equal(tACopy.glowColor, '#EAB308');
  assert.equal(tACopy.glowBlur, 6);

  // Title & Paragraph
  const title = new Title(nfd);
  assert.equal(title.text, nfd.normalize('NFC'));
  assert.ok(title.textNode);
  assert.ok(title.underline);
  assert.ok(title.copy() instanceof Title);

  const para = new Paragraph(['Dòng 1', 'Dòng 2', 'Dòng 3'], { alignment: 'center', lineSpacing: 14 });
  assert.equal(para.lineNodes.length, 3);
  assert.equal(para.getLine(1).text, 'Dòng 2');
  assert.ok(para.copy() instanceof Paragraph);
  assert.ok(new BulletedList().copy() instanceof BulletedList);
  assert.ok(new Paragraph().copy() instanceof Paragraph);
  assert.throws(() => new BulletedList(123), TypeError);
  assert.throws(() => new Paragraph(123), TypeError);
});

// ============================================================================
// 3. Pure-JS Visual Regression Harness (5 PNG Filters, SSIM, MAE, Diff, Golden)
// ============================================================================

test('W9-M6: Pure-JS visual-regression PNG encode/decode across all 5 filters, SSIM, MAE, diff PNG & golden match', async () => {
  const width = 32;
  const height = 24;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = (x * 7 + y * 3) & 0xff;
      rgba[i + 1] = (x * 5 + y * 11) & 0xff;
      rgba[i + 2] = (x * 13 + y * 2) & 0xff;
      rgba[i + 3] = 255;
    }
  }

  // Test ALL 5 PNG scanline filters (0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth)
  for (let filterType = 0; filterType <= 4; filterType++) {
    const pngBuf = encodePngRgba(width, height, rgba, { filterType, colorType: 6 });
    const decoded = decodePngRgba(pngBuf);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    assert.deepEqual(decoded.rgba, rgba, `RGBA round-trip failed for PNG filterType=${filterType}`);

    const rgbBuf = encodePngRgba(width, height, rgba, { filterType, colorType: 2 });
    const decodedRgb = decodePngRgba(rgbBuf);
    assert.deepEqual(decodedRgb.rgba, rgba, `RGB round-trip failed for PNG filterType=${filterType}`);
  }

  const basePng = encodePngRgba(width, height, rgba, { filterType: 4 });
  const identical = comparePngBuffers(basePng, basePng);
  assert.equal(identical.diffPixels, 0);
  assert.equal(identical.diffRatio, 0);
  assert.equal(identical.mae, 0);
  assert.equal(identical.maxChannelDiff, 0);
  assert.equal(identical.psnr, Infinity);
  assert.equal(identical.ssim, 1.0);
  assert.equal(identical.passed, true);

  assertBitIdenticalFrames(basePng, Buffer.from(basePng), 'synthetic-identical');

  // Mutate a 10x10 patch and verify detection + diff PNG generation
  const mutatedRgba = new Uint8Array(rgba);
  for (let y = 4; y < 14; y++) {
    for (let x = 4; x < 14; x++) {
      const i = (y * width + x) * 4;
      mutatedRgba[i] = 255 - mutatedRgba[i];
      mutatedRgba[i + 1] = 255 - mutatedRgba[i + 1];
      mutatedRgba[i + 2] = 255 - mutatedRgba[i + 2];
    }
  }
  const mutatedPng = encodePngRgba(width, height, mutatedRgba, { filterType: 3 });
  const diffRes = comparePngBuffers(mutatedPng, basePng, { generateDiff: true, maxDiffRatio: 0.01 });
  assert.equal(diffRes.diffPixels, 100);
  assert.ok(diffRes.ssim < 0.95, `Expected ssim < 0.95 on mutated patch, got ${diffRes.ssim}`);
  assert.ok(diffRes.mae > 1, `Expected mae > 1, got ${diffRes.mae}`);
  assert.equal(diffRes.passed, false);

  // channelTolerance hiding diffs must STILL compute real SSIM (not shortcut to 1.0)
  const shiftedRgba = new Uint8Array(rgba);
  for (let i = 0; i < shiftedRgba.length; i += 4) {
    shiftedRgba[i] = Math.min(255, shiftedRgba[i] + 5);
    shiftedRgba[i + 1] = Math.min(255, shiftedRgba[i + 1] + 5);
    shiftedRgba[i + 2] = Math.min(255, shiftedRgba[i + 2] + 5);
  }
  const shiftedPng = encodePngRgba(width, height, shiftedRgba);
  const tolRes = comparePngBuffers(shiftedPng, basePng, { channelTolerance: 10 });
  assert.equal(tolRes.diffPixels, 0);
  assert.equal(tolRes.maxChannelDiff, 5);
  assert.ok(tolRes.ssim < 1.0, `Expected real SSIM < 1.0 when pixels differ within channelTolerance, got ${tolRes.ssim}`);
  assert.ok(Buffer.isBuffer(diffRes.diffPngBuffer));
  const decodedDiff = decodePngRgba(diffRes.diffPngBuffer);
  assert.equal(decodedDiff.width, width);
  assert.equal(decodedDiff.height, height);

  assert.throws(() => assertBitIdenticalFrames(basePng, mutatedPng, 'mutated'), /Determinism failure/);

  // Golden write, match, and mismatch
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m6-visreg-'));
  try {
    const goldenPath = path.join(tmpDir, 'golden.png');
    const diffPath = path.join(tmpDir, 'diff.png');
    const up = await assertVisualMatch(basePng, goldenPath, { updateGolden: true });
    assert.equal(up.updated, true);

    const ok = await assertVisualMatch(basePng, goldenPath);
    assert.equal(ok.passed, true);
    assert.equal(ok.ssim, 1.0);

    await assert.rejects(
      () => assertVisualMatch(mutatedPng, goldenPath, { diffPath, maxDiffRatio: 0.01 }),
      /Visual regression mismatch/,
    );
    const diffStat = await fs.stat(diffPath);
    assert.ok(diffStat.size > 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. Programmatic Parity Matrix Verification (All 120 Rows, Zero Unverified)
// ============================================================================

test('W9-M6: docs/MANIM_PARITY_MATRIX.md maps all 120 rows with zero unverified entries and real src/index.js symbols', async () => {
  const matrixPath = path.join(REPO_ROOT, 'docs', 'MANIM_PARITY_MATRIX.md');
  const raw = await fs.readFile(matrixPath, 'utf8');

  assert.equal(/Chưa xác minh/i.test(raw), false, 'MANIM_PARITY_MATRIX.md must contain ZERO "Chưa xác minh" rows');
  assert.equal(/\bUnverified\b/i.test(raw.replace(/Unverified Rows Remaining:\*\*\s*\*\*0\*\*/g, '').replace(/ZERO unverified entries/gi, '')), false);
  assert.equal(/\bTBD\b/.test(raw), false, 'MANIM_PARITY_MATRIX.md must contain zero TBD placeholders');

  const rowLines = raw
    .split(/\r?\n/)
    .filter((line) => /^\|\s*[A-Z]\d{2}\s*\|/.test(line));

  assert.equal(rowLines.length, 120, `Expected all 120 feature rows in MANIM_PARITY_MATRIX.md, found ${rowLines.length}`);

  const seenIds = new Set();
  for (const line of rowLines) {
    const cols = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    assert.equal(cols.length, 7, `Expected 7 columns on parity row: ${line}`);
    const [id, priority, _feature, symbolsCol, filesCol, statusCol, evidenceCol] = cols;
    assert.equal(seenIds.has(id), false, `Duplicate parity row ID "${id}"`);
    seenIds.add(id);
    assert.match(priority, /^P[012]$/);
    assert.match(statusCol, /✅ Parity Complete/);

    // Verify EVERY cited repo file path actually exists on disk
    const fileMatches = [...filesCol.matchAll(/`((?:src|bin|desktop|scenes|docs|test)\/[^`]+)`/g)].map((m) => m[1]);
    assert.ok(fileMatches.length >= 1, `Row ${id} must cite at least one source file`);
    for (const relPath of fileMatches) {
      await fs.access(path.join(REPO_ROOT, relPath));
    }

    // Verify EVERY cited test evidence file actually exists on disk
    const testMatches = [...evidenceCol.matchAll(/`(test\/[^`]+)`/g)].map((m) => m[1]);
    assert.ok(testMatches.length >= 1, `Row ${id} must cite at least one verification test file`);
    for (const relTest of testMatches) {
      await fs.access(path.join(REPO_ROOT, relTest));
    }

    // Verify EVERY barrel symbol (top-level backticked identifier outside parenthetical method/CLI notes) exists in src/index.js
    const topLevelPart = symbolsCol.replace(/\([^)]*\)/g, '');
    const symMatches = [...topLevelPart.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)`/g)].map((m) => m[1]);
    for (const sym of symMatches) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(Fremion, sym),
        `Row ${id} references symbol "${sym}" which is NOT exported from src/index.js`,
      );
    }
  }
});

// ============================================================================
// 5. Dry-Run Metadata, Setup & Seek-Invariance Check on All 6 Tutorials
// ============================================================================

test('W9-M6: All 6 Manim tutorial scenes load, resolve metadata, bake, and evaluate deterministically', async () => {
  const tutorialFiles = [
    'scenes/examples/manim/01-basic-shapes-and-animate.js',
    'scenes/examples/manim/02-math-tex-and-matching.js',
    'scenes/examples/manim/03-calculus-and-riemann.js',
    'scenes/examples/manim/04-multi-camera-and-sections.js',
    'scenes/examples/manim/05-3d-mesh-and-camera3d.js',
    'scenes/examples/manim/06-svg-geometry-and-stats.js',
  ];

  for (const rel of tutorialFiles) {
    const abs = path.join(REPO_ROOT, rel);
    const mod = await import(pathToFileURL(abs).href);
    const def = normalizeSceneModule(mod.default);
    const meta = await resolveSceneMetadata(def);

    assert.equal(meta.width, 1920, `${rel}: width must be 1920`);
    assert.equal(meta.height, 1080, `${rel}: height must be 1080`);
    assert.equal(meta.fps, 60, `${rel}: fps must be 60`);
    assert.ok(meta.durationInFrames >= 120, `${rel}: durationInFrames must be >= 120, got ${meta.durationInFrames}`);

    const stage = new Stage({ width: meta.width, height: meta.height, fps: meta.fps });
    const timeline = new Timeline({ fps: meta.fps, duration: meta.durationInFrames / meta.fps });
    timeline.registerRoot(stage.root);
    timeline.registerRoot(stage.hud);

    await def.setup({ stage, timeline, fps: meta.fps, width: meta.width, height: meta.height });
    timeline.bake();

    const mid = Math.floor(meta.durationInFrames / 2);
    const end = meta.durationInFrames - 1;

    const snapshotNodes = () => stage.root.getFamily({ includeSelf: false }).map((n) => ({
      id: n.id,
      x: Number(n.x.toFixed(6)),
      y: Number(n.y.toFixed(6)),
      opacity: Number(n.opacity.toFixed(6)),
      visible: n.visible,
    }));

    timeline.evaluateFrame(mid);
    const midA = snapshotNodes();
    timeline.evaluateFrame(end);
    timeline.evaluateFrame(0);
    timeline.evaluateFrame(mid);
    const midB = snapshotNodes();

    assert.deepEqual(midB, midA, `${rel}: chaos-seek (mid -> end -> 0 -> mid) must be deterministic`);

    if (rel.includes('04-multi-camera-and-sections')) {
      assert.ok(Array.isArray(meta.sections) && meta.sections.length >= 2, 'Tutorial 04 must expose >= 2 sections');
      assert.deepEqual(meta.sections.map((s) => s.name), ['overview', 'closeup']);
    }
  }
});

// ============================================================================
// 6. W9-M6 QA Hardening Regression Suite (C1, H1-H5, M1-M5, L1-L4)
// ============================================================================

test('W9-M6 QA [C1]: ALL 17 manim-compat classes preserve children & non-zero getLocalBounds() across copy()', () => {
  const mkCircle = new Circle({ radius: 60, color: PALETTE.accentSlate });
  const mkSq = new Square({ sideLength: 90 });

  const blFade = new BulletedList(
    ['Mục một', '$a^2 + b^2 = c^2$', 'Định lý $E = mc^2$ đúng'],
    { id: 'bl_fade_orig', fontSize: 28, buff: 20 },
  );
  blFade.fadeAllBut(1, 0.25);

  const instances = [
    [VMobject, new VMobject({ points: [[0, 0], [80, 0], [40, 60]], closed: true })],
    [VGroup, new VGroup(mkCircle, mkSq)],
    [Circle, new Circle({ radius: 75 })],
    [Square, new Square({ sideLength: 100 })],
    [Rectangle, new Rectangle({ width: 180, height: 90 })],
    [RoundedRectangle, new RoundedRectangle({ width: 180, height: 90, cornerRadius: 18 })],
    [Dot, new Dot([10, -20], { radius: 9 })],
    [Line, new Line([-40, -10], [60, 30])],
    [Arrow, new Arrow([-60, 0], [60, 0])],
    [DoubleArrow, new DoubleArrow([-60, 0], [60, 0])],
    [Tex, new Tex('\\text{Định lý } a^2 + b^2 = c^2')],
    [MathTex, new MathTex(['a^2', '+', 'b^2', '=', 'c^2'])],
    [Text, new Text('Tiếng Việt NFC')],
    [MarkupText, new MarkupText('<b>Đậm</b> · <span color="#EAB308">Vàng</span>\nDòng hai')],
    [BulletedList, blFade],
    [Title, new Title('Tiêu đề Chính', { includeUnderline: true })],
    [Paragraph, new Paragraph(['Dòng một', 'Dòng hai', 'Dòng ba'], { alignment: 'center', lineSpacing: 10 })],
  ];

  assert.equal(instances.length, 17, 'Must verify all 17 manim-compat Mobject classes');

  for (const [Ctor, orig] of instances) {
    const cloned = orig.copy();
    assert.ok(cloned instanceof Ctor, `${Ctor.name}.copy() must preserve subclass`);
    assert.notEqual(cloned, orig, `${Ctor.name}.copy() must return a new instance`);
    assert.equal(
      cloned.children.length,
      orig.children.length,
      `${Ctor.name}.copy() must preserve children.length (${cloned.children.length} !== ${orig.children.length})`,
    );
    const origB = orig.getLocalBounds();
    const copyB = cloned.getLocalBounds();
    assert.ok(origB.width > 0 && origB.height > 0, `${Ctor.name} original must have non-zero local bounds`);
    assert.ok(copyB.width > 0 && copyB.height > 0, `${Ctor.name}.copy() must have non-zero local bounds`);
    assert.ok(Math.abs(copyB.width - origB.width) < 1e-6, `${Ctor.name}.copy() width mismatch`);
    assert.ok(Math.abs(copyB.height - origB.height) < 1e-6, `${Ctor.name}.copy() height mismatch`);
  }

  // Composite internals consistency & independence
  const mtOrig = new MarkupText('<b>A</b>\n<i>B</i>', { id: 'mt_orig' });
  const mtCopy = mtOrig.copy({ id: 'mt_copy' });
  assert.equal(mtCopy.lineNodes.length, 2);
  assert.equal(mtCopy.children.length, 2);
  assert.equal(mtCopy.children[0], mtCopy.lineNodes[0]);
  assert.notEqual(mtCopy.lineNodes[0], mtOrig.lineNodes[0]);
  assert.equal(mtCopy.lineNodes[0].parent, mtCopy);

  const blCopy = blFade.copy({ id: 'bl_fade_copy' });
  assert.equal(blCopy._itemNodes.length, 3);
  assert.equal(blCopy.children.length, 3);
  assert.equal(blCopy.children[0], blCopy._itemNodes[0]);
  assert.equal(blCopy.getItem(0).opacity, 0.25, 'BulletedList.copy() must preserve fadeAllBut dimmed opacity');
  assert.equal(blCopy.getItem(1).opacity, 1, 'BulletedList.copy() must preserve fadeAllBut focused opacity');
  assert.equal(blCopy.getItem(2).opacity, 0.25);
  blCopy.fadeAllBut(0, 0.1);
  assert.equal(blFade.getItem(1).opacity, 1, 'Mutating BulletedList copy must not mutate original');

  const titleOrig = new Title('Tiêu đề', { id: 'title_orig' });
  const titleCopy = titleOrig.copy({ id: 'title_copy' });
  assert.equal(titleCopy.children.length, 2);
  assert.equal(titleCopy.children[0], titleCopy.textNode);
  assert.equal(titleCopy.children[1], titleCopy.underline);
  assert.notEqual(titleCopy.textNode, titleOrig.textNode);
  assert.notEqual(titleCopy.underline, titleOrig.underline);

  const paraOrig = new Paragraph(['P1', 'P2'], { id: 'para_orig' });
  const paraCopy = paraOrig.copy({ id: 'para_copy' });
  assert.equal(paraCopy.children.length, 2);
  assert.equal(paraCopy.lineNodes.length, 2);
  assert.equal(paraCopy.children[1], paraCopy.lineNodes[1]);
  assert.notEqual(paraCopy.lineNodes[0], paraOrig.lineNodes[0]);
});

test('W9-M6 QA [H1] & [L2]: decodePngRgba rejects bad CRC32 and truncated/missing IEND; assertBitIdenticalFrames requireByteEqual', () => {
  const width = 8;
  const height = 8;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 120;
    rgba[i + 1] = 180;
    rgba[i + 2] = 240;
    rgba[i + 3] = 255;
  }
  const pngF0 = encodePngRgba(width, height, rgba, { filterType: 0 });
  const pngF4 = encodePngRgba(width, height, rgba, { filterType: 4 });

  // Corrupt CRC32 byte of IHDR chunk (offset 8 + 4 len + 4 type + 13 data = 29..32)
  const badIhdrCrc = Buffer.from(pngF0);
  badIhdrCrc[32] ^= 0xff;
  assert.throws(() => decodePngRgba(badIhdrCrc), /Invalid CRC32 for PNG chunk "IHDR"/);

  // Corrupt CRC32 byte of IEND chunk (last byte of buffer)
  const badIendCrc = Buffer.from(pngF0);
  badIendCrc[badIendCrc.length - 1] ^= 0x01;
  assert.throws(() => decodePngRgba(badIendCrc), /Invalid CRC32 for PNG chunk "IEND"/);

  // Truncated IEND (trailing 5 bytes chopped off)
  assert.throws(() => decodePngRgba(pngF0.subarray(0, pngF0.length - 5)), /Truncated PNG chunk/);

  // Completely stripped IEND (12 bytes removed)
  assert.throws(() => decodePngRgba(pngF0.subarray(0, pngF0.length - 12)), /missing required IEND/);

  // [L2] Identical decoded pixels with different PNG encodings (filter 0 vs filter 4)
  assert.equal(pngF0.equals(pngF4), false, 'Precondition: filter 0 and filter 4 PNG bytes should differ');
  const pxRes = assertBitIdenticalFrames(pngF0, pngF4, 'diff-filter-same-pixels');
  assert.equal(pxRes.passed, true);
  assert.equal(pxRes.diffPixels, 0);
  assert.equal(pxRes.byteEqual, false);

  assert.throws(
    () => assertBitIdenticalFrames(pngF0, pngF4, 'strict-bytes', { requireByteEqual: true }),
    /encoded PNG bytes differ/,
  );
  const strictSame = assertBitIdenticalFrames(pngF0, Buffer.from(pngF0), 'strict-same', { requireByteEqual: true });
  assert.equal(strictSame.byteEqual, true);
});

test('W9-M6 QA [H2], [M2], [M5], [L1]: PluginRegistry child shadowing, null scopedApi opts, snapshot hooks omission, mid-dispatch unregister & async setup rejection', () => {
  class OldPrim extends VectorPath {}
  class NewPrim extends VectorPath {}
  class AuxPrim extends VectorPath {}
  class DirectPrim extends VectorPath {}
  class OldAnim extends Animation {}
  class NewAnim extends Animation {}
  class OldCam extends Camera {}
  class NewCam extends Camera {}
  const oldEase = (t) => t;
  const newEase = (t) => t * t;

  const grand = new PluginRegistry();
  grand.registerPrimitive('DirectPrim', DirectPrim);
  grand.register({
    name: 'core',
    version: '1.0.0',
    primitives: { OldPrim },
    animations: { OldAnim },
    easings: { oldEase },
    cameras: { OldCam },
    hooks: {
      'only:legacy': () => 'legacy',
      'shared:ev': () => 'core-v1',
    },
  });

  const parent = grand.createChild();
  parent.register({
    name: 'aux',
    version: '1.0.0',
    primitives: { AuxPrim },
    hooks: { 'shared:ev': () => 'aux' },
  });

  const child = parent.createChild();
  child.register({
    name: 'core',
    version: '2.0.0',
    primitives: { NewPrim },
    animations: { NewAnim },
    easings: { newEase },
    cameras: { NewCam },
    hooks: { 'shared:ev': () => 'core-v2' },
  });

  // [H2] Child shadowing 'core' v1.0.0 must NOT leak parent/grandparent 'core' v1.0.0 entries
  assert.equal(child.getPrimitive('OldPrim'), undefined);
  assert.equal(child.getAnimation('OldAnim'), undefined);
  assert.equal(child.getEasing('oldEase'), undefined);
  assert.equal(child.getCamera('OldCam'), undefined);
  assert.equal(child.getPrimitive('NewPrim'), NewPrim);
  assert.equal(child.getPrimitive('AuxPrim'), AuxPrim);
  assert.equal(child.getPrimitive('DirectPrim'), DirectPrim);
  assert.deepEqual(child.listPrimitives(), ['DirectPrim', 'AuxPrim', 'NewPrim']);
  assert.deepEqual(child.listAnimations(), ['NewAnim']);
  assert.deepEqual(child.listEasings(), ['newEase']);
  assert.deepEqual(child.listCameras(), ['NewCam']);

  // Parent & grandparent remain unaffected
  assert.equal(parent.getPrimitive('OldPrim'), OldPrim);
  assert.equal(grand.getPrimitive('OldPrim'), OldPrim);

  // [M5] snapshot().hooks must omit events whose active hook count is 0 due to shadowing
  const childSnap = child.snapshot();
  assert.equal(Object.prototype.hasOwnProperty.call(childSnap.hooks, 'only:legacy'), false);
  assert.equal(childSnap.hooks['shared:ev'], 2);

  // [M2] scopedApi accepts null opts cleanly
  const nullOptsReg = new PluginRegistry();
  nullOptsReg.register({
    name: 'null-opts-plugin',
    version: '1.0.0',
    setup(api) {
      api.registerPrimitive('NP', VectorPath, null);
      api.registerAnimation('NA', Animation, null);
      api.registerEasing('NE', (t) => t, null);
      api.registerCamera('NC', Camera, null);
    },
  });
  assert.equal(nullOptsReg.getPrimitive('NP'), VectorPath);
  assert.equal(nullOptsReg.getAnimation('NA'), Animation);
  assert.equal(typeof nullOptsReg.getEasing('NE'), 'function');
  assert.equal(nullOptsReg.getCamera('NC'), Camera);

  // [L1a] runHooks checks live membership so plugins unregistered mid-dispatch do not execute
  const midReg = new PluginRegistry();
  const calls = [];
  midReg.register({
    name: 'first',
    version: '1.0.0',
    hooks: {
      tick(_payload, ctx) {
        calls.push('first');
        ctx.registry.unregister('second');
        return 'first';
      },
    },
  });
  midReg.register({
    name: 'second',
    version: '1.0.0',
    hooks: {
      tick() {
        calls.push('second');
        return 'second';
      },
    },
  });
  const hookResults = midReg.runHooks('tick', {});
  assert.deepEqual(calls, ['first']);
  assert.deepEqual(hookResults, ['first']);

  // [L1b] async/thenable setup() is rejected loudly with transactional rollback
  const asyncReg = new PluginRegistry();
  assert.throws(
    () => asyncReg.register({
      name: 'async-bad',
      version: '1.0.0',
      primitives: { OldPrim },
      async setup(api) {
        api.registerEasing('leaked', (t) => t);
      },
    }),
    /must be synchronous/,
  );
  assert.equal(asyncReg.has('async-bad'), false);
  assert.equal(asyncReg.getPrimitive('OldPrim'), undefined);
  assert.equal(asyncReg.getEasing('leaked'), undefined);
});

test('W9-M6 QA [H3] & [H5]: VisualAuditor checks Text/Tex/MathTex accents & span contrast and ignores unrendered VectorPath compat this.color', () => {
  // [H3a] Text with 3 chromatic span colors must trigger accent-budget
  const s1 = new Stage();
  const t1 = new Timeline({ fps: 60, duration: 1 });
  const text3 = new Text({
    id: 'txt_3acc',
    text: 'A B C',
    spans: [
      { text: 'A ', color: PALETTE.accentAmber },
      { text: 'B ', color: PALETTE.accentSlate },
      { text: 'C', color: PALETTE.accentCoral },
    ],
  });
  s1.add(text3);
  t1.registerRoot(s1.root);
  t1.bake();
  const r1 = auditSceneGeometry(s1, t1, [0]);
  assert.ok(r1.violations.some((v) => v.rule === 'accent-budget'), 'Text with 3 chromatic span accents must trigger accent-budget');

  // [H3b] MathTex and Tex with 3 chromatic partColors/partStyles must trigger accent-budget
  for (const [label, node] of [
    ['MathTex', new MathTex(['a', '+', 'b', '+', 'c'], {
      id: 'mt_3acc',
      partColors: { a: PALETTE.accentAmber, b: PALETTE.accentSlate },
      partStyles: { c: { color: PALETTE.accentTeal } },
    })],
    ['Tex', new Tex('\\htmlId{x}{x} + \\htmlId{y}{y} + \\htmlId{z}{z}', {
      id: 'tx_3acc',
      partColors: { x: PALETTE.accentAmber, y: PALETTE.accentSlate },
      partStyles: { z: { color: PALETTE.accentCoral } },
    })],
  ]) {
    const s = new Stage();
    const tl = new Timeline({ fps: 60, duration: 1 });
    s.add(node);
    tl.registerRoot(s.root);
    tl.bake();
    const rep = auditSceneGeometry(s, tl, [0]);
    assert.ok(rep.violations.some((v) => v.rule === 'accent-budget'), `${label} with 3 chromatic part accents must trigger accent-budget`);
  }

  // [H3c] Text with low-contrast span must trigger WCAG 4.5:1 contrast violation
  const s2 = new Stage();
  const t2 = new Timeline({ fps: 60, duration: 1 });
  const lowContrastText = new Text({
    id: 'txt_low_contrast',
    text: 'Dim text',
    spans: [{ text: 'Dim text', color: '#18181B' }],
  });
  s2.add(lowContrastText);
  t2.registerRoot(s2.root);
  t2.bake();
  const r2 = auditSceneGeometry(s2, t2, [0]);
  assert.ok(
    r2.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes('txt_low_contrast')),
    'Text with low-contrast span must trigger contrast error',
  );

  // [H5] VectorPath compat shapes with overridden monochrome stroke/fill (or fillOpacity: 0) must NOT count unused this.color
  const s3 = new Stage();
  const t3 = new Timeline({ fps: 60, duration: 1 });
  const c1 = new Circle({ id: 'c_mono', radius: 50, x: -300, y: 0, stroke: PALETTE.inkPure }); // default color is accentSlate!
  const sq1 = new Square({ id: 'sq_mono', sideLength: 80, x: -160, y: 0, color: PALETTE.accentCoral, stroke: PALETTE.inkPure });
  const r3 = new Rectangle({ id: 'r_mono', width: 90, height: 60, x: 0, y: 0, color: PALETTE.accentTeal, stroke: PALETTE.inkPure, fill: PALETTE.accentAmber, fillOpacity: 0 });
  const rr1 = new RoundedRectangle({ id: 'rr_mono', width: 90, height: 60, x: 160, y: 0, color: PALETTE.accentAmber, stroke: PALETTE.inkPure });
  const d1 = new Dot([300, 0], { id: 'd_mono', radius: 10, color: PALETTE.accentCoral, fill: PALETTE.inkPure });
  const l1 = new Line([-300, 120], [-180, 120], { id: 'l_mono', color: PALETTE.accentTeal, stroke: PALETTE.inkPure });
  const a1 = new Arrow([-120, 120], [0, 120], { id: 'a_mono', color: PALETTE.accentCoral, stroke: PALETTE.inkPure, fill: PALETTE.inkPure });
  const da1 = new DoubleArrow([60, 120], [180, 120], { id: 'da_mono', color: PALETTE.accentAmber, stroke: PALETTE.inkPure, fill: PALETTE.inkPure });
  const vm1 = new VMobject({ id: 'vm_mono', points: [[220, 100], [280, 100], [250, 140]], closed: true, color: PALETTE.accentSlate, stroke: PALETTE.inkPure });
  s3.add(c1, sq1, r3, rr1, d1, l1, a1, da1, vm1);
  t3.registerRoot(s3.root);
  t3.bake();
  const rep3 = auditSceneGeometry(s3, t3, [0]);
  assert.equal(rep3.geometryPerFrame[0].accents.length, 0, `Expected 0 chromatic accents on monochrome-rendered compat shapes, got ${JSON.stringify(rep3.geometryPerFrame[0].accents)}`);
  assert.equal(rep3.violations.some((v) => v.rule === 'accent-budget'), false);

  // Confirm setColor() updates fill/stroke cleanly and IS counted
  c1.setColor(PALETTE.accentAmber);
  assert.equal(c1.stroke, PALETTE.accentAmber);
  d1.setColor(PALETTE.accentSlate);
  assert.equal(d1.fill, PALETTE.accentSlate);
  a1.setColor(PALETTE.accentCoral);
  assert.equal(a1.stroke, PALETTE.accentCoral);
  assert.equal(a1.fill, PALETTE.accentCoral);
  s3.root.captureInitialState();
  const rep4 = auditSceneGeometry(s3, t3, [0]);
  assert.equal(rep4.geometryPerFrame[0].accents.length, 3);
  assert.ok(rep4.violations.some((v) => v.rule === 'accent-budget'));
});

test('W9-M6 QA [H4]: Tex.copy() & MathTex.copy() re-scope explicit \\htmlId in string & array forms while preserving getPart()', () => {
  const mStr = new MathTex('\\htmlId{lhs}{a^2} + \\htmlId{rhs}{b^2}', { id: 'm_str' });
  const mStrCopy = mStr.copy({ id: 'm_str_copy' });
  assert.doesNotMatch(mStrCopy.latex, /\\htmlId\{lhs\}/, 'MathTex.copy() must re-scope explicit \\htmlId{lhs}');
  assert.match(mStrCopy.latex, /\\htmlId\{fm_tok_m_str_copy_lhs\}/);
  assert.ok(mStr.getPart('lhs'), 'Original MathTex must keep getPart("lhs")');
  assert.ok(mStrCopy.getPart('lhs'), 'Copied MathTex must preserve logical getPart("lhs")');
  assert.ok(mStrCopy.getPart('rhs'), 'Copied MathTex must preserve logical getPart("rhs")');

  const tStr = new Tex('\\htmlId{lhs}{a^2} + b^2', { id: 't_str' });
  const tStrCopy = tStr.copy({ id: 't_str_copy' });
  assert.doesNotMatch(tStrCopy.latex, /\\htmlId\{lhs\}/);
  assert.match(tStrCopy.latex, /\\htmlId\{fm_tok_t_str_copy_lhs\}/);
  assert.ok(tStr.getPart('lhs'));
  assert.ok(tStrCopy.getPart('lhs'));

  // Array form with nested explicit \htmlId inside a part
  const mArr = new MathTex(['\\htmlId{inner}{a^2}', '+', 'b^2'], { id: 'm_arr' });
  const mArrCopy = mArr.copy({ id: 'm_arr_copy' });
  assert.doesNotMatch(mArrCopy.latex, /\\htmlId\{inner\}/, 'Array MathTex.copy() must re-scope nested explicit \\htmlId{inner}');
  assert.match(mArrCopy.latex, /\\htmlId\{fm_tok_m_arr_copy_inner\}/);
  assert.ok(mArr.getPart('inner'));
  assert.ok(mArrCopy.getPart('inner'));
  assert.ok(mArrCopy.getPart('0'));
  assert.ok(mArrCopy.getPart('b^2'));

  // Auto-ID stage attachment must also re-scope cleanly with zero duplicate IDs
  const stage = new Stage();
  const unidOrig = new MathTex('\\htmlId{lhs}{x^2} + 1');
  const unidCopy1 = unidOrig.copy();
  const unidCopy2 = unidOrig.copy();
  stage.add(unidOrig, unidCopy1, unidCopy2);
  const allHtmlIds = [unidOrig, unidCopy1, unidCopy2].flatMap(
    (n) => [...n.latex.matchAll(/\\htmlId\{([^}]+)\}/g)].map((m) => m[1]),
  );
  assert.equal(new Set(allHtmlIds).size, allHtmlIds.length, `Duplicate \\htmlId after stage attach: ${JSON.stringify(allHtmlIds)}`);
  assert.ok(unidOrig.getPart('lhs'));
  assert.ok(unidCopy1.getPart('lhs'));
  assert.ok(unidCopy2.getPart('lhs'));
});

test('W9-M6 QA [M1], [M4], [L3], [L4]: MarkupText hardening, RoundedRectangle clamp, Arrow tiny-shaft proportionality & BulletedList mixed KaTeX+text', () => {
  // [M1] rgba(..., 1.0), unquoted attrs, </script >, and quoted '>' in attributes
  const mtRgba = new MarkupText('<span color="rgba(234, 179, 8, 1.0)">alpha1</span>');
  assert.deepEqual(mtRgba.parsedSpans, [{ text: 'alpha1', color: 'rgba(234, 179, 8, 1.0)' }]);

  const mtBadRgba = new MarkupText('<span color="rgba(234, 179, 8, 1.5)">bad</span>');
  assert.equal(mtBadRgba.parsedSpans[0].color, undefined, 'Invalid alpha > 1 must be rejected');

  const mtUnquoted = new MarkupText('<span color=#EAB308 weight=bold>unquoted</span>');
  assert.deepEqual(mtUnquoted.parsedSpans, [{ text: 'unquoted', color: '#EAB308', weight: 700 }]);

  const mtScriptWs = new MarkupText('<script>alert(1)</script >VISIBLE');
  assert.deepEqual(mtScriptWs.parsedSpans, [{ text: 'VISIBLE' }]);

  const mtStyleWs = new MarkupText('<style>body{color:red}</style \t>OK');
  assert.deepEqual(mtStyleWs.parsedSpans, [{ text: 'OK' }]);

  const mtQuotedGt = new MarkupText('<span color="#EAB308" title="a>b">hi</span>');
  assert.deepEqual(mtQuotedGt.parsedSpans, [{ text: 'hi', color: '#EAB308' }]);

  const mtXssGt = new MarkupText('<img onerror="x>alert(1)">hello');
  assert.deepEqual(mtXssGt.parsedSpans, [{ text: 'hello' }]);

  // [M4] RoundedRectangle cornerRadius clamped to min(width, height) * 0.5
  const clampedRr = new RoundedRectangle({ width: 100, height: 60, cornerRadius: 999 });
  assert.equal(clampedRr.cornerRadius, 30);
  assert.equal(clampedRr.copy().cornerRadius, 30);

  // [L3] Arrow & DoubleArrow tiny shaft scales halfW proportionally with clamped tLen
  const tinyArrow = new Arrow([0, 0], [10, 0], { tipLength: 18, tipWidth: 12 });
  const tinyArrowB = tinyArrow.getLocalBounds();
  const expectedArrowW = 12 * ((10 * 0.7) / 18);
  assert.ok(
    Math.abs(tinyArrowB.height - expectedArrowW) < 1e-6,
    `Tiny Arrow width must scale proportionally (${tinyArrowB.height} vs ${expectedArrowW})`,
  );

  const tinyDArrow = new DoubleArrow([0, 0], [10, 0], { tipLength: 18, tipWidth: 12 });
  const tinyDArrowB = tinyDArrow.getLocalBounds();
  const expectedDArrowW = 12 * ((10 * 0.42) / 18);
  assert.ok(
    Math.abs(tinyDArrowB.height - expectedDArrowW) < 1e-6,
    `Tiny DoubleArrow width must scale proportionally (${tinyDArrowB.height} vs ${expectedDArrowW})`,
  );

  // [L4] lineSpacing >= 0 accepted, < 0 rejected on MarkupText & Paragraph
  assert.equal(new MarkupText('A\nB', { lineSpacing: 0 }).lineSpacing, 0);
  assert.equal(new Paragraph(['A', 'B'], { lineSpacing: 0 }).lineSpacing, 0);
  assert.throws(() => new MarkupText('A\nB', { lineSpacing: -1 }), RangeError);
  assert.throws(() => new Paragraph(['A', 'B'], { lineSpacing: -2 }), RangeError);

  // [L4] BulletedList mixed inline $latex$ + plain text renders non-overlapping children
  const mixedBl = new BulletedList([
    'Định lý $a^2 + b^2 = c^2$ đúng',
    '$x^2$ và $y^2$',
    'Giá $50 bình thường',
  ], { fontSize: 28, buff: 18 });

  const row0 = mixedBl.getItem(0);
  assert.equal(row0.type, 'Group');
  assert.equal(row0.children.length, 4, 'Mixed row must have bullet + text + MathExpr + text');
  assert.equal(row0.children[2].type, 'MathExpr');
  // Verify strictly non-overlapping horizontal spans across all children in row0
  const spans0 = row0.children.map((ch) => {
    const b = ch.getLocalBounds();
    return { left: ch.x + b.x, right: ch.x + b.x + b.width };
  });
  for (let i = 1; i < spans0.length; i++) {
    assert.ok(
      spans0[i].left >= spans0[i - 1].right - 1e-6,
      `Mixed BulletedList row children[${i - 1}] and [${i}] overlap: ${JSON.stringify(spans0)}`,
    );
  }

  const row1 = mixedBl.getItem(1);
  assert.equal(row1.type, 'Group');
  assert.equal(row1.children.filter((c) => c.type === 'MathExpr').length, 2, 'Two inline math spans must create two MathExpr nodes');

  const row2 = mixedBl.getItem(2);
  assert.equal(row2.type, 'TextNode', 'Unmatched single "$" must remain plain TextNode');
});

test('W9-M6 QA [M3]: docs/MANIM_PARITY_MATRIX.md rows M04, M08, S05, L02 match exact source files & layouts', async () => {
  const raw = await fs.readFile(path.join(REPO_ROOT, 'docs', 'MANIM_PARITY_MATRIX.md'), 'utf8');
  const getRow = (id) => raw.split(/\r?\n/).find((l) => l.startsWith(`| ${id} |`));

  const m04 = getRow('M04');
  assert.ok(m04.includes('`src/core/always-redraw.js`'), 'M04 must cite src/core/always-redraw.js');
  assert.ok(m04.includes('`src/primitives/camera-3d.js`'), 'M04 must cite src/primitives/camera-3d.js');

  const m08 = getRow('M08');
  assert.ok(m08.includes('`src/primitives/geometry-kit.js`'), 'M08 must cite src/primitives/geometry-kit.js');

  const s05 = getRow('S05');
  assert.ok(s05.includes('`src/core/node.js`'), 'S05 must cite src/core/node.js');

  const l02 = getRow('L02');
  assert.ok(l02.includes('`custom`'), 'L02 must cite actual custom layout');
  assert.equal(l02.includes('`planar`'), false, 'L02 must not cite non-existent planar layout');
});
