import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DATA_SERIES_MODES,
  DataSeries,
  computeOhlcStats,
  solveSupplyDemandEquilibrium,
  evaluateCompounding,
} from '../src/primitives/data-series.js';
import { Axes } from '../src/primitives/axes.js';
import { Table } from '../src/primitives/table.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { Group, Node } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import { FOLEY_PRESETS } from '../src/audio/foley.js';
import { OfflineMixer } from '../src/audio/offline-mixer.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    letterSpacing: '0px',
    lineDashOffset: 0,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    arc(x, y, r, a0, a1) { ops.push(['arc', x, y, r, a0, a1]); },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', rule, this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    setLineDash(d) { ops.push(['setLineDash', Array.isArray(d) ? [...d] : d]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    transform(a, b, c, d, e, f) { ops.push(['transform', a, b, c, d, e, f]); },
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
    drawImage() { ops.push(['drawImage']); },
  };
  return { ctx, ops };
}

function childLocalRect(child) {
  const b = child.getLocalBounds();
  return {
    x: child.x + b.x,
    y: child.y + b.y,
    width: b.width,
    height: b.height,
  };
}

function rectIntersectionArea(a, b) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

test('DATA_SERIES_MODES and pure analytical helpers (OHLC, Supply/Demand, Compounding) with loud errors', () => {
  assert.deepEqual(DATA_SERIES_MODES, [
    'candlestick',
    'ohlc',
    'yield-curve',
    'supply-demand',
    'compounding',
  ]);
  assert.equal(Object.isFrozen(DATA_SERIES_MODES), true);

  // computeOhlcStats
  assert.deepEqual(computeOhlcStats([]), {
    count: 0,
    minLow: null,
    maxHigh: null,
    startOpen: null,
    endClose: null,
    totalReturnPct: 0,
  });

  const stats = computeOhlcStats([
    { open: 100, high: 112, low: 96, close: 108 },
    { open: 108, high: 125, low: 104, close: 120 },
  ]);
  assert.equal(stats.count, 2);
  assert.equal(stats.minLow, 96);
  assert.equal(stats.maxHigh, 125);
  assert.equal(stats.startOpen, 100);
  assert.equal(stats.endClose, 120);
  assert.ok(Math.abs(stats.totalReturnPct - 20) < 1e-9);

  assert.throws(() => computeOhlcStats('bad'), TypeError);
  assert.throws(() => computeOhlcStats([null]), TypeError);
  assert.throws(() => computeOhlcStats([{ open: 10, high: 8, low: 9, close: 9.5 }]), RangeError);
  assert.throws(() => computeOhlcStats([{ open: 10, high: 12, low: 11, close: 11.5 }]), RangeError);
  assert.throws(() => computeOhlcStats([{ open: 10, high: 12, low: 9, close: NaN }]), RangeError);
  assert.throws(() => computeOhlcStats([{ open: null, high: 12, low: 9, close: 10 }]), RangeError);

  // solveSupplyDemandEquilibrium
  const eqLinear = solveSupplyDemandEquilibrium({ a: 10, b: 0.8 }, { a: 90, b: -1.2 });
  assert.ok(eqLinear);
  assert.ok(Math.abs(eqLinear.q - 40) < 1e-9);
  assert.ok(Math.abs(eqLinear.p - 42) < 1e-9);

  const eqAlt = solveSupplyDemandEquilibrium({ intercept: 10, slope: 0.8 }, { intercept: 90, slope: -1.2 });
  assert.deepEqual(eqAlt, eqLinear);

  assert.equal(solveSupplyDemandEquilibrium({ a: 10, b: 1 }, { a: 20, b: 1 }), null);

  const eqPts = solveSupplyDemandEquilibrium(
    [{ q: 0, p: 10 }, { q: 50, p: 60 }, { q: 100, p: 110 }],
    [[0, 90], [100, 10]]
  );
  assert.ok(eqPts);
  // S: p = 10 + q, D: p = 90 - 0.8q => 1.8q = 80 => q = 44.444..., p = 54.444...
  assert.ok(Math.abs(eqPts.q - 80 / 1.8) < 1e-6);
  assert.ok(Math.abs(eqPts.p - (10 + 80 / 1.8)) < 1e-6);

  const eqFn = solveSupplyDemandEquilibrium((q) => 5 + 0.5 * q, (q) => 65 - q, { xRange: [0, 100] });
  assert.ok(eqFn);
  assert.ok(Math.abs(eqFn.q - 40) < 0.25);
  assert.ok(Math.abs(eqFn.p - 25) < 0.25);

  assert.throws(() => solveSupplyDemandEquilibrium(null, { a: 10, b: -1 }), TypeError);
  assert.throws(() => solveSupplyDemandEquilibrium({}, { a: 10, b: -1 }), TypeError);

  // evaluateCompounding
  assert.ok(Math.abs(evaluateCompounding(1000, 0.1, 2, 1) - 1210) < 1e-9);
  assert.ok(Math.abs(evaluateCompounding(1000, 0.1, 2, 4) - 1000 * Math.pow(1.025, 8)) < 1e-9);
  assert.ok(Math.abs(evaluateCompounding(1000, 0.1, 2, Infinity) - 1000 * Math.exp(0.2)) < 1e-9);
  assert.equal(evaluateCompounding(1000, 0.1, 0, 12), 1000);

  assert.throws(() => evaluateCompounding(-100, 0.05, 5), RangeError);
  assert.throws(() => evaluateCompounding(100, 0.05, 5, 0), RangeError);
  assert.throws(() => evaluateCompounding(100, 0.05, 5, -2), RangeError);
  assert.throws(() => evaluateCompounding(100, -1.5, 5, 1), RangeError);
  assert.throws(() => evaluateCompounding(100, NaN, 5, 1), RangeError);

  // DataSeries constructor validation
  assert.throws(() => new DataSeries({ mode: 'invalid-mode' }), RangeError);
  assert.throws(() => new DataSeries({ width: 0 }), RangeError);
  assert.throws(() => new DataSeries({ strokeWidth: -1 }), RangeError);
  assert.throws(() => new DataSeries({ mode: 'candlestick', data: { bad: true } }), TypeError);
  assert.throws(() => new DataSeries({ mode: 'supply-demand', data: [] }), TypeError);
  assert.throws(() => new DataSeries({ mode: 'compounding', data: { principal: -1, rate: 0.05, years: 10 } }), RangeError);
  assert.throws(() => new DataSeries({ mode: 'compounding', data: { principal: 100, rate: 0.05, years: 0 } }), RangeError);
  assert.throws(() => new DataSeries({
    mode: 'candlestick',
    data: [{ open: 10, high: 12, low: 8, close: 11 }],
    table: { position: 'left', headers: ['A'], rows: [['1']] },
  }), RangeError);
  assert.throws(() => new DataSeries({
    mode: 'candlestick',
    data: [{ open: 10, high: 12, low: 8, close: 11 }],
    formula: { position: 'center', latex: 'x' },
  }), RangeError);
});

test('DataSeries candlestick & ohlc modes render Obsidian hollow/solid bodies, wicks, highlights, and empty data safely', () => {
  const candles = [
    { open: 100, high: 112, low: 95, close: 110, label: 'T1' },
    { open: 110, high: 114, low: 98, close: 102, label: 'T2' },
    { open: 105, high: 105, low: 105, close: 105, label: 'Doji' },
  ];

  const dsCandle = new DataSeries({
    mode: 'candlestick',
    data: candles,
    highlightIndex: 0,
    width: 800,
    height: 440,
  });
  assert.ok(dsCandle instanceof Node);
  assert.ok(dsCandle.axes instanceof Axes);

  const b0 = dsCandle.getCandleBounds(0);
  assert.ok(b0);
  assert.equal(b0.bullish, true);
  assert.ok(b0.highY <= b0.closeY && b0.closeY <= b0.openY && b0.openY <= b0.lowY);
  assert.equal(dsCandle.getCandleBounds(-1), null);
  assert.equal(dsCandle.getCandleBounds(3), null);
  assert.equal(dsCandle.getCandleBounds(0.5), null);

  const { ctx, ops } = createRecordingCtx();
  dsCandle.draw(ctx, 0);
  // Hollow bullish candle draws PALETTE.bg fill + strokeRect; bearish draws solid bearColor fillRect
  assert.ok(ops.some((op) => op[0] === 'fillRect' && op[5] === PALETTE.bg));
  assert.ok(ops.some((op) => op[0] === 'strokeRect' && op[5] === PALETTE.accentAmber));
  assert.ok(ops.some((op) => op[0] === 'fillRect' && op[5] === PALETTE.accentCoral));

  // OHLC mode
  const dsOhlc = new DataSeries({
    mode: 'ohlc',
    data: candles,
    highlightIndex: 1,
  });
  const recOhlc = createRecordingCtx();
  dsOhlc.draw(recOhlc.ctx, 0);
  const strokes = recOhlc.ops.filter((op) => op[0] === 'stroke');
  assert.ok(strokes.some((op) => op[1] === PALETTE.inkPure));
  assert.ok(strokes.some((op) => op[1] === PALETTE.accentAmber));

  // Empty candlestick array renders zero NaNs
  const dsEmpty = new DataSeries({ mode: 'candlestick', data: [] });
  assert.equal(dsEmpty.getCandleBounds(0), null);
  const eb = dsEmpty.getLocalBounds();
  assert.ok(Number.isFinite(eb.x) && Number.isFinite(eb.y) && eb.width === 960 && eb.height === 520);
  const recEmpty = createRecordingCtx();
  dsEmpty.render(recEmpty.ctx, 0);
  assert.ok(recEmpty.ops.length > 0);
});

test('DataSeries yield-curve, supply-demand, and compounding modes render and solve analytics accurately', () => {
  // 1. Yield curve (normal vs inverted + comparePoints morph)
  const dsYield = new DataSeries({
    mode: 'yield-curve',
    data: {
      points: [
        { x: 1, y: 2.2 },
        { x: 5, y: 3.1 },
        { x: 10, y: 3.8 },
        { x: 30, y: 4.3 },
      ],
      comparePoints: [
        { x: 1, y: 5.1 },
        { x: 5, y: 4.2 },
        { x: 10, y: 3.7 },
        { x: 30, y: 3.4 },
      ],
    },
    shiftProgress: 1,
    highlightIndex: 0,
  });
  const recY = createRecordingCtx();
  dsYield.draw(recY.ctx, 0);
  assert.ok(recY.ops.some((op) => op[0] === 'bezierCurveTo'));
  // Inverted curve at shiftProgress=1 uses negativeColor (#F87171)
  assert.ok(recY.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentCoral));

  // 2. Supply / Demand equilibrium shifts
  const dsSd = new DataSeries({
    mode: 'supply-demand',
    data: {
      supply: { a: 10, b: 1 },
      demand: { a: 110, b: -1 },
      shiftedSupply: { a: 30, b: 1 },
      showSurplus: true,
    },
    shiftProgress: 0,
  });
  const eq0 = dsSd.getEquilibrium();
  assert.ok(eq0);
  assert.ok(Math.abs(eq0.q - 50) < 1e-9);
  assert.ok(Math.abs(eq0.p - 60) < 1e-9);
  const c2pEq0 = dsSd.c2p(50, 60);
  assert.ok(Math.abs(eq0.px - c2pEq0.x) < 1e-9 && Math.abs(eq0.py - c2pEq0.y) < 1e-9);

  const eq1 = dsSd.getEquilibrium(1);
  assert.ok(eq1);
  assert.ok(Math.abs(eq1.q - 40) < 1e-9);
  assert.ok(Math.abs(eq1.p - 70) < 1e-9);

  dsSd.shiftProgress = 1;
  const recSd = createRecordingCtx();
  dsSd.draw(recSd.ctx, 0);
  assert.ok(recSd.ops.some((op) => op[0] === 'fill' && op[2] === PALETTE.accentAmber));
  assert.ok(recSd.ops.some((op) => op[0] === 'setLineDash' && op[1].length === 2));

  assert.equal(dsYield.getEquilibrium(), null);

  // 3. Compounding growth vs linear baseline
  const dsComp = new DataSeries({
    mode: 'compounding',
    data: {
      principal: 1000,
      rate: 0.12,
      years: 20,
      compoundingsPerPeriod: Infinity,
      compareRate: 0.08,
      showLinearBaseline: true,
    },
    drawProgress: 1,
  });
  const recComp = createRecordingCtx();
  dsComp.draw(recComp.ctx, 0);
  assert.ok(recComp.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber));
  assert.ok(recComp.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.inkMuted));
  assert.ok(recComp.ops.some((op) => op[0] === 'fill' && op[2] === PALETTE.accentAmber));
});

test('DataSeries enforces M1 bottom-stacking overlap === 0 across Table + MathExpr positions and renders Axes behind series', () => {
  // CRITICAL M1 CAVEAT: table: { position: 'bottom' } + formula: { position: 'bottom' }
  const dsBottomStack = new DataSeries({
    mode: 'compounding',
    width: 820,
    height: 360,
    data: { principal: 1000, rate: 0.1, years: 15, compoundingsPerPeriod: 12 },
    table: {
      position: 'bottom',
      gap: 28,
      headers: ['Năm', 'Đơn', 'Kép'],
      rows: [['5', '1500', '1645'], ['10', '2000', '2707']],
    },
    formula: {
      position: 'bottom',
      gap: 24,
      latex: 'A(t) = P\\left(1 + \\frac{r}{n}\\right)^{nt}',
    },
  });

  assert.ok(dsBottomStack.table instanceof Table);
  assert.ok(dsBottomStack.formula instanceof MathExpr);

  const rAxes = childLocalRect(dsBottomStack.axes);
  const rTable = childLocalRect(dsBottomStack.table);
  const rFormula = childLocalRect(dsBottomStack.formula);

  // Verify strict top-to-bottom disjoint stacking: axes -> table -> formula
  const axesBottom = rAxes.y + rAxes.height;
  const tableTop = rTable.y;
  const tableBottom = rTable.y + rTable.height;
  const formulaTop = rFormula.y;
  assert.ok(tableTop >= axesBottom + 28 - 1e-6, 'Table must sit below Axes by >= gap');
  assert.ok(formulaTop >= tableBottom + 24 - 1e-6, 'Formula must stack below Table bottom, not Axes bottom');

  assert.equal(rectIntersectionArea(rAxes, rTable), 0);
  assert.equal(rectIntersectionArea(rAxes, rFormula), 0);
  assert.equal(rectIntersectionArea(rTable, rFormula), 0);

  // Also test table: 'right' + formula: 'top' and 'top-right' -> overlap === 0 and c2p/p2c round-trip
  const dsRightTop = new DataSeries({
    mode: 'supply-demand',
    width: 760,
    height: 400,
    data: { supply: { a: 5, b: 0.5 }, demand: { a: 85, b: -0.5 } },
    table: {
      position: 'right',
      gap: 36,
      headers: ['Q*', 'P*'],
      rows: [['80', '45']],
    },
    formula: {
      position: 'top-left',
      gap: 20,
      latex: 'Q^* = 80,\\; P^* = 45',
    },
  });

  assert.ok(dsRightTop.axes.x < 0, 'Axes shifts left to center Axes + right Table');
  const pxEq = dsRightTop.c2p(80, 45);
  const backEq = dsRightTop.p2c(pxEq.x, pxEq.y);
  assert.ok(Math.abs(backEq.x - 80) < 1e-9 && Math.abs(backEq.y - 45) < 1e-9);

  assert.equal(rectIntersectionArea(childLocalRect(dsRightTop.axes), childLocalRect(dsRightTop.table)), 0);
  assert.equal(rectIntersectionArea(childLocalRect(dsRightTop.axes), childLocalRect(dsRightTop.formula)), 0);
  assert.equal(rectIntersectionArea(childLocalRect(dsRightTop.table), childLocalRect(dsRightTop.formula)), 0);

  // insideAxes: true sets meta.allowOverlap = true
  const dsInside = new DataSeries({
    mode: 'yield-curve',
    data: { points: [{ x: 1, y: 2 }, { x: 10, y: 4 }] },
    formula: { latex: 'y(t)', insideAxes: true, position: 'top-right' },
  });
  assert.equal(dsInside.formula.meta.allowOverlap, true);

  // Render ordering: Axes draws BEFORE DataSeries series geometry, which draws BEFORE Table
  const callOrder = [];
  const origAxesRender = dsBottomStack.axes.render.bind(dsBottomStack.axes);
  const origDraw = dsBottomStack.draw.bind(dsBottomStack);
  const origTableRender = dsBottomStack.table.render.bind(dsBottomStack.table);
  dsBottomStack.axes.render = (...args) => { callOrder.push('axes'); return origAxesRender(...args); };
  dsBottomStack.draw = (...args) => { callOrder.push('series'); return origDraw(...args); };
  dsBottomStack.table.render = (...args) => { callOrder.push('table'); return origTableRender(...args); };

  const { ctx } = createRecordingCtx();
  dsBottomStack.render(ctx, 0);
  assert.deepEqual(callOrder, ['axes', 'series', 'table']);
});

test('DataSeries affine bounds, Stage #fm-math-layer sync, Timeline seek-invariance (0 -> 500 -> 120 -> 500), NFC & Foley audio', async () => {
  // Static R5 Gate G2/G3/Law 1/Law 4/Law 6 checks on source file
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'data-series.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false, 'Must never use Math.random()');
  assert.equal(/Date\.now\s*\(/.test(src), false, 'Must never use Date.now()');
  assert.equal(/Georgia/i.test(src), false, 'Must never reference Georgia');
  assert.equal(/from\s+['"]node:/.test(src), false, 'Must stay 100% browser-safe (no node:* imports)');
  assert.equal(/src\/render\/|src\/studio\//.test(src), false, 'Must never import render/ or studio/');

  // Minimal DOM mock for #fm-math-layer verification
  const prevDoc = globalThis.document;
  const fakeHead = { children: [], appendChild(el) { this.children.push(el); } };
  const fakeLayer = { children: [], appendChild(el) { el.parentNode = this; this.children.push(el); } };
  const makeMockEl = (tag) => ({
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    innerHTML: '',
    attributes: {},
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    isConnected: false,
    offsetWidth: 0,
    offsetHeight: 0,
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
    },
    getAttribute(k) {
      return this.attributes[k] ?? this.dataset?.[k.replace(/^data-/, '')] ?? null;
    },
    querySelectorAll() { return []; },
  });
  globalThis.document = {
    head: fakeHead,
    fonts: { status: 'loaded', ready: Promise.resolve() },
    getElementById(id) { return id === 'fm-math-layer' ? fakeLayer : null; },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? ''), parentNode: null }; },
    createElementNS(_ns, tag) { return makeMockEl(tag); },
    createElement(tag) { return makeMockEl(tag); },
  };

  try {
    const nfdX = 'Thơ\u0300i gian (năm)';
    const nfdY = 'Gia\u0301 tri\u0323';
    const nfdHeader = 'Côt\u0323 mô\u0323t';

    const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0, seed: 42 });
    const grp = new Group({ x: 100, y: -40, scaleX: 1.5, scaleY: 2, rotation: Math.PI / 2 });
    const ds = new DataSeries({
      mode: 'supply-demand',
      width: 600,
      height: 360,
      xLabel: nfdX,
      yLabel: nfdY,
      fontFamily: 'Georgia, "Be Vietnam Pro"',
      labelFontFamily: 'Georgia, "Inter"',
      drawProgress: 0,
      shiftProgress: 0,
      data: {
        supply: { a: 10, b: 1 },
        demand: { a: 90, b: -1 },
        shiftedSupply: { a: 30, b: 1 },
        supplyLabel: 'Cung\u0300 S',
        demandLabel: 'Câ\u0300u D',
      },
      table: {
        position: 'right',
        headers: [nfdHeader, 'Giá'],
        rows: [['1', '50']],
      },
      formula: {
        position: 'top',
        latex: 'P^* = 50',
      },
    });
    grp.add(ds);
    stage.add(grp);

    // NFC + zero Georgia checks
    assert.equal(ds.axes.xLabel, nfdX.normalize('NFC'));
    assert.equal(ds.axes.yLabel, nfdY.normalize('NFC'));
    assert.equal(ds.table.headers[0], nfdHeader.normalize('NFC'));
    assert.equal(/Georgia/i.test(ds.axes.fontFamily), false);
    assert.equal(/Georgia/i.test(ds.axes.labelFontFamily), false);
    assert.equal(ds.axes.labelFontFamily, '"Inter"');
    assert.equal(ds.axes.fontFamily, '"Be Vietnam Pro"');
    assert.equal(new DataSeries({ mode: 'candlestick', data: [] }).axes.labelFontFamily, TYPOGRAPHY.sans);

    // Affine bounds under Group(scaleX=1.5, scaleY=2, rotation=PI/2) + Camera(zoom=1.25)
    const lb = ds.getLocalBounds();
    assert.equal(Object.is(lb.x, -0), false);
    assert.equal(Object.is(lb.y, -0), false);
    const wb = ds.getWorldBounds();
    assert.ok(Math.abs(wb.width - lb.height * 2) < 1e-5);
    assert.ok(Math.abs(wb.height - lb.width * 1.5) < 1e-5);
    const cam = new Camera({ zoom: 1.25 });
    const sb = ds.getScreenBounds(cam, 1920, 1080, 0);
    assert.ok(Math.abs(sb.width - wb.width * 1.25) < 1e-5);

    // Stage #fm-math-layer sync check
    const recStage = createRecordingCtx();
    stage.renderFrame(recStage.ctx, 0);
    const domEl = ds.formula.getDomElement();
    assert.ok(domEl);
    assert.equal(domEl.parentNode, fakeLayer);
    assert.ok(domEl.style.transform.includes('translate(-50%, -50%)'));
    assert.equal(domEl.style.visibility, 'visible');

    // Timeline + attachSfxCues + seek-invariance (0 -> 500 -> 120 -> 500)
    const tl = new Timeline({ fps: 60, seed: 777 });
    tl.registerRoot(stage.root);

    assert.throws(() => ds.attachSfxCues(tl, { ease: 'nonExistentEase' }), Error);

    tl.to(ds, { drawProgress: 1 }, { at: 0, duration: 4, ease: 'power3.inOut' });
    ds.attachSfxCues(tl, { at: 4, duration: 6, ease: 'power3.inOut', shift: true });
    tl.bake();

    const graph = tl.toAudioEventGraph();
    assert.ok(graph.sfxEvents.length >= 2);
    for (const ev of graph.sfxEvents) {
      assert.ok(FOLEY_PRESETS.includes(ev.preset), `Unexpected foley preset: ${ev.preset}`);
    }

    const mixer = new OfflineMixer();
    const mixRes = await mixer.mix(graph);
    assert.ok(mixRes.left instanceof Float32Array && mixRes.left.length > 0);
    let maxAbs = 0;
    for (let i = 0; i < mixRes.left.length; i++) {
      const a = Math.abs(mixRes.left[i]);
      if (a > maxAbs) maxAbs = a;
    }
    assert.ok(maxAbs > 0.01, 'Expected audible procedural Foley output from attachSfxCues');

    // Seek invariance: 0 -> 500 -> 120 -> 500
    tl.evaluateFrame(0);
    assert.equal(ds.drawProgress, 0);
    assert.equal(ds.shiftProgress, 0);

    tl.evaluateFrame(500);
    const state500A = {
      drawProgress: ds.drawProgress,
      shiftProgress: ds.shiftProgress,
      eq: ds.getEquilibrium(),
      lb: ds.getLocalBounds(),
    };
    const rec500A = createRecordingCtx();
    ds.render(rec500A.ctx, 500 / 60, stage);

    tl.evaluateFrame(120);
    assert.ok(ds.drawProgress > 0 && ds.drawProgress < 1);
    assert.equal(ds.shiftProgress, 0);

    tl.evaluateFrame(500);
    const state500B = {
      drawProgress: ds.drawProgress,
      shiftProgress: ds.shiftProgress,
      eq: ds.getEquilibrium(),
      lb: ds.getLocalBounds(),
    };
    const rec500B = createRecordingCtx();
    ds.render(rec500B.ctx, 500 / 60, stage);

    assert.deepEqual(state500A, state500B);
    assert.deepEqual(rec500A.ops, rec500B.ops);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('DataSeries candlestick attachSfxCues schedules staggered pitched ticks + highlight chime', () => {
  const ds = new DataSeries({
    mode: 'candlestick',
    drawProgress: 0,
    highlightIndex: 2,
    data: [
      { open: 10, high: 12, low: 9, close: 11 },
      { open: 11, high: 14, low: 10, close: 13 },
      { open: 13, high: 16, low: 12, close: 15 },
      { open: 15, high: 17, low: 13, close: 14 },
    ],
  });
  const tl = new Timeline({ fps: 60, seed: 101 });
  tl.registerRoot(ds);
  const ret = ds.attachSfxCues(tl, { at: 0.5, duration: 2.0, sfxPitchStep: 0.05 });
  assert.equal(ret, tl);
  tl.bake();

  const ticks = tl.sfxEvents.filter((e) => e.preset === 'tick');
  const chimes = tl.sfxEvents.filter((e) => e.preset === 'chime');
  assert.equal(ticks.length, 4);
  assert.equal(chimes.length, 1);
  assert.ok(Math.abs(ticks[1].pitch - 1.05) < 1e-9);
  assert.ok(Math.abs(ticks[3].pitch - 1.15) < 1e-9);
});
