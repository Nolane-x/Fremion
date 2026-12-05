import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SYSTEM_ARCH_MODES,
  BIG_O_FUNCTIONS,
  SystemArchitecture,
  buildConnectorCubic,
  evaluatePacketPulse,
} from '../src/primitives/system-architecture.js';
import { cubicPointAt, cubicTangentAt, cubicBounds } from '../src/primitives/vector-path.js';
import { Axes } from '../src/primitives/axes.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import { FOLEY_PRESETS } from '../src/audio/foley.js';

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
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { ops.push(['bezierCurveTo', c1x, c1y, c2x, c2y, x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    closePath() { ops.push(['closePath']); },
    fill(rule) { ops.push(['fill', this.fillStyle, this.globalAlpha, rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
  };
  return { ctx, ops };
}

test('SYSTEM_ARCH_MODES and BIG_O_FUNCTIONS match ADR-008 contracts including factorial edge cases', () => {
  assert.deepEqual(SYSTEM_ARCH_MODES, ['architecture', 'fsm', 'tape', 'big-o']);

  assert.equal(BIG_O_FUNCTIONS['O(1)'](100), 1);
  assert.equal(BIG_O_FUNCTIONS['O(log n)'](8), 3);
  assert.ok(Number.isNaN(BIG_O_FUNCTIONS['O(log n)'](0)));
  assert.ok(Number.isNaN(BIG_O_FUNCTIONS['O(log n)'](-2)));
  assert.equal(BIG_O_FUNCTIONS['O(n)'](12), 12);
  assert.equal(BIG_O_FUNCTIONS['O(n log n)'](8), 24);
  assert.ok(Number.isNaN(BIG_O_FUNCTIONS['O(n log n)'](0)));
  assert.equal(BIG_O_FUNCTIONS['O(n^2)'](7), 49);
  assert.equal(BIG_O_FUNCTIONS['O(2^n)'](10), 1024);
  assert.equal(BIG_O_FUNCTIONS['O(2^n)'](1024), Infinity);
  assert.ok(Number.isNaN(BIG_O_FUNCTIONS['O(2^n)'](NaN)));

  const fact = BIG_O_FUNCTIONS['O(n!)'];
  assert.equal(fact(0), 1);
  assert.equal(fact(1), 1);
  assert.equal(fact(5), 120);
  assert.equal(fact(3.7), 6);
  const f170 = fact(170);
  assert.ok(Number.isFinite(f170) && f170 > 7e306);
  assert.equal(fact(171), Infinity);
  assert.equal(fact(1000), Infinity);
  assert.ok(Number.isNaN(fact(-1)));
  assert.ok(Number.isNaN(fact(-Infinity)));
  assert.ok(Number.isNaN(fact(NaN)));
});

test('buildConnectorCubic computes perimeter ray-exit anchors, sagitta curvature, and teardrop self-loops', () => {
  // Horizontal rect-to-rect
  const a = { id: 'a', x: 0, y: 0, width: 100, height: 60, shape: 'rect' };
  const b = { id: 'b', x: 300, y: 0, width: 100, height: 60, shape: 'rect' };
  const segRect = buildConnectorCubic(a, b, { curvature: 40 });
  assert.equal(segRect.length, 4);
  assert.ok(Math.abs(segRect[0].x - 50) < 1e-6);
  assert.ok(Math.abs(segRect[0].y - 0) < 1e-6);
  assert.ok(Math.abs(segRect[3].x - 250) < 1e-6);
  assert.ok(Math.abs(segRect[3].y - 0) < 1e-6);
  const mid = cubicPointAt(segRect, 0.5);
  assert.ok(Math.abs(mid.x - 150) < 1e-6);
  assert.ok(Math.abs(mid.y - 40) < 1e-6);

  // Circle-to-circle diagonal
  const c1 = { id: 'c1', x: 0, y: 0, radius: 40, shape: 'circle' };
  const c2 = { id: 'c2', x: 120, y: 160, radius: 30, shape: 'circle' };
  const segCirc = buildConnectorCubic(c1, c2);
  assert.ok(Math.abs(Math.hypot(segCirc[0].x - c1.x, segCirc[0].y - c1.y) - 40) < 1e-6);
  assert.ok(Math.abs(Math.hypot(segCirc[3].x - c2.x, segCirc[3].y - c2.y) - 30) < 1e-6);

  // Overlapping nodes guard (never inverts or emits NaN)
  const closeA = { x: 0, y: 0, width: 100, height: 60 };
  const closeB = { x: 20, y: 0, width: 100, height: 60 };
  const segClose = buildConnectorCubic(closeA, closeB);
  assert.ok(segClose[3].x > segClose[0].x);
  assert.ok(segClose.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));

  // Teardrop self-loop
  const loopSeg = buildConnectorCubic(c1, c1, { selfLoopAngle: -Math.PI / 2, loopRadius: 40 });
  assert.ok(Math.hypot(loopSeg[3].x - loopSeg[0].x, loopSeg[3].y - loopSeg[0].y) > 10);
  const loopMid = cubicPointAt(loopSeg, 0.5);
  assert.ok(loopMid.y < c1.y - c1.radius - 20, 'Top self-loop apex extends well above node');
  const arrivalTan = cubicTangentAt(loopSeg, 1);
  assert.ok(Math.hypot(arrivalTan.x, arrivalTan.y) > 1);

  assert.throws(() => buildConnectorCubic(null, b), TypeError);
  assert.throws(() => buildConnectorCubic({ x: NaN, y: 0 }, b), RangeError);
});

test('evaluatePacketPulse computes pure-JS point, tangent, trail split, and inactive bounds', () => {
  const seg = buildConnectorCubic({ x: 0, y: 0 }, { x: 200, y: 0 }, { curvature: -30 });

  // Direct progress with trail
  const pHalf = evaluatePacketPulse(seg, 0.5, { trailLength: 0.2 });
  assert.equal(pHalf.active, true);
  assert.ok(Math.abs(pHalf.u - 0.5) < 1e-9);
  assert.ok(Math.abs(pHalf.trailStart - 0.3) < 1e-9);
  assert.ok(pHalf.trailSeg !== null);
  const expStart = cubicPointAt(seg, 0.3);
  const expEnd = cubicPointAt(seg, 0.5);
  assert.ok(Math.abs(pHalf.trailSeg[0].x - expStart.x) < 1e-6);
  assert.ok(Math.abs(pHalf.trailSeg[0].y - expStart.y) < 1e-6);
  assert.ok(Math.abs(pHalf.trailSeg[3].x - expEnd.x) < 1e-6);
  assert.ok(Math.abs(pHalf.trailSeg[3].y - expEnd.y) < 1e-6);

  // Zero progress / zero trail -> null trailSeg
  const pZero = evaluatePacketPulse(seg, 0, { trailLength: 0.2 });
  assert.equal(pZero.trailSeg, null);
  assert.deepEqual(pZero.point, seg[0]);

  // Non-repeating time window
  const timed = { tStart: 1.0, duration: 2.0, repeat: false, trailLength: 0.25 };
  assert.equal(evaluatePacketPulse(seg, 0.5, timed), null);
  const pMid = evaluatePacketPulse(seg, 2.0, timed);
  assert.ok(Math.abs(pMid.u - 0.5) < 1e-9);
  assert.equal(evaluatePacketPulse(seg, 3.01, timed), null);

  // Repeating packet with dead gap between duration and period
  const repeating = { tStart: 0.5, duration: 1.0, period: 1.5, repeat: true };
  assert.equal(evaluatePacketPulse(seg, 0.49, repeating), null);
  assert.ok(Math.abs(evaluatePacketPulse(seg, 1.0, repeating).u - 0.5) < 1e-9);
  assert.equal(evaluatePacketPulse(seg, 1.6, repeating), null); // gap [1.5, 2.0)
  assert.ok(Math.abs(evaluatePacketPulse(seg, 2.5, repeating).u - 0.5) < 1e-9); // 2nd cycle

  assert.throws(() => evaluatePacketPulse([], 0.5), TypeError);
  assert.throws(() => evaluatePacketPulse(seg, 0.5, { duration: 0 }), RangeError);
  assert.throws(() => evaluatePacketPulse(seg, 0.5, { repeat: true, duration: 1, period: -1 }), RangeError);
});

test('SystemArchitecture renders architecture packet-flow graphs and FSM diagrams with exact bounds', () => {
  const nfdNode = 'Cô\u0309ng API';
  const nfdEdge = 'Gư\u0309i go\u0301i';
  const arch = new SystemArchitecture({
    mode: 'architecture',
    nodes: [
      { id: 'gw', label: nfdNode, sublabel: 'Gateway', x: -180, y: 0, shape: 'pill', width: 160, height: 60 },
      { id: 'db', label: 'CSDL', x: 180, y: 0, shape: 'rect', width: 140, height: 64 },
    ],
    edges: [
      { id: 'req', from: 'gw', to: 'db', label: nfdEdge, curvature: -40 },
    ],
    packets: [
      { id: 'p1', edgeId: 'req', tStart: 0.2, duration: 1.0, trailLength: 0.2 },
    ],
    activeNodeId: 'db',
    activeEdgeId: 'req',
  });

  assert.equal(arch.getNodeById('gw').label, nfdNode.normalize('NFC'));
  assert.equal(arch.getNodeById('missing'), null);
  const seg = arch.getEdgeSegment('req');
  assert.ok(seg && seg.length === 4);
  assert.equal(arch.getEdgeSegment('missing'), null);

  const lb = arch.getLocalBounds();
  const cb = cubicBounds(seg);
  assert.ok(lb.x <= -180 - 80);
  assert.ok(lb.x + lb.width >= 180 + 70);
  assert.ok(lb.y <= cb.minY);
  assert.ok(lb.y + lb.height >= cb.maxY);

  const { ctx, ops } = createRecordingCtx();
  arch.draw(ctx, 0.7);
  const texts = ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(texts.includes(nfdNode.normalize('NFC')));
  assert.ok(texts.includes(nfdEdge.normalize('NFC')));
  // Packet pulse circle & trail rendered at t = 0.7 (u = 0.5)
  assert.ok(ops.some((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber));

  // FSM with initial, accepting, and self-loop
  const fsm = new SystemArchitecture({
    mode: 'fsm',
    nodes: [
      { id: 'q0', label: 'q0', x: -120, y: 0, initial: true, radius: 42 },
      { id: 'q1', label: 'q1', x: 120, y: 0, accepting: true, radius: 42 },
    ],
    transitions: [
      { id: 't01', from: 'q0', to: 'q1', label: '1' },
      { id: 't11', from: 'q1', to: 'q1', label: '0', selfLoopAngle: -Math.PI / 2, loopRadius: 40 },
    ],
  });
  const fsmBounds = fsm.getLocalBounds();
  assert.ok(fsmBounds.x <= -120 - 42 - 34, 'Bounds must include FSM initial entry arrow');
  const loopCubic = fsm.getEdgeSegment('t11');
  const loopCb = cubicBounds(loopCubic);
  assert.ok(fsmBounds.y <= loopCb.minY, 'Bounds must include FSM self-loop extrema');
  const fsmRec = createRecordingCtx();
  fsm.draw(fsmRec.ctx, 0);
  // Accepting state q1 draws outer + inner concentric rings -> at least 3 circles (q0, q1 outer, q1 inner)
  assert.ok(fsmRec.ops.filter((op) => op[0] === 'arc').length >= 3);

  // Empty payload yields zero bounds & zero NaNs
  const emptyArch = new SystemArchitecture({ mode: 'architecture', nodes: [] });
  assert.deepEqual(emptyArch.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const emptyRec = createRecordingCtx();
  emptyArch.draw(emptyRec.ctx, 0);
  assert.equal(emptyRec.ops.length, 0);
});

test('SystemArchitecture tape mode enforces JetBrains Mono, NFC, hex/dec addresses, and smooth head kinematics', () => {
  const nfdCell = 'Đo\u0323c';
  const nfdState = 'Tra\u0323ng tha\u0301i 1';
  const tape = new SystemArchitecture({
    mode: 'tape',
    cells: ['0', nfdCell, '1', '_'],
    cellWidth: 70,
    cellHeight: 64,
    addressStart: 10,
    addressFormat: 'hex',
    headIndex: 1.5,
    headState: nfdState,
    headPosition: 'bottom',
  });

  assert.equal(tape.fontFamily, TYPOGRAPHY.mono);
  assert.equal(/JetBrains Mono/i.test(tape.fontFamily), true);
  assert.equal(/Georgia/i.test(tape.fontFamily), false);
  assert.equal(tape.cells[1], nfdCell.normalize('NFC'));
  assert.equal(tape.headState, nfdState.normalize('NFC'));

  const c0 = tape.getTapeCellPosition(0);
  const c3 = tape.getTapeCellPosition(3);
  assert.ok(c0 && c3);
  assert.equal(c0.width, 70);
  assert.equal(c0.height, 64);
  assert.ok(Math.abs(c0.cx + c3.cx) < 1e-9, 'Tape cells centered symmetrically');
  assert.equal(tape.getTapeCellPosition(-1), null);
  assert.equal(tape.getTapeCellPosition(4), null);

  const { ctx, ops } = createRecordingCtx();
  tape.draw(ctx, 0);
  const textOps = ops.filter((op) => op[0] === 'fillText');
  const texts = textOps.map((op) => op[1]);
  assert.ok(texts.includes('0x0A'));
  assert.ok(texts.includes('0x0D'));
  assert.ok(texts.includes(nfdCell.normalize('NFC')));
  assert.ok(texts.includes(nfdState.normalize('NFC')));
  assert.ok(textOps.every((op) => /JetBrains Mono/i.test(op[4])));

  // Decimal addresses + top head
  const tapeDec = new SystemArchitecture({
    mode: 'tape',
    cells: ['A', 'B'],
    addressStart: 10,
    addressFormat: 'dec',
    headPosition: 'top',
  });
  const decRec = createRecordingCtx();
  tapeDec.draw(decRec.ctx, 0);
  const decTexts = decRec.ops.filter((op) => op[0] === 'fillText').map((op) => op[1]);
  assert.ok(decTexts.includes('10') && decTexts.includes('11'));

  const emptyTape = new SystemArchitecture({ mode: 'tape', cells: [] });
  assert.deepEqual(emptyTape.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
});

test('SystemArchitecture big-o mode plots O(n!) and O(2^n) without dropped segments and renders Axes behind curves', () => {
  const bigO = new SystemArchitecture({
    mode: 'big-o',
    width: 800,
    height: 440,
    xRange: [1, 12, 2],
    yRange: [0, 100, 20],
    curves: ['O(1)', 'O(log n)', 'O(n)', 'O(2^n)', 'O(n!)'],
    highlightCurve: 'O(n!)',
    samples: 240,
  });

  assert.ok(bigO.axes instanceof Axes);
  assert.equal(bigO.axes.children.length, 0, 'Axes.children must not accumulate detached plot nodes');
  assert.deepEqual(bigO.getLocalBounds(), { x: -400, y: -220, width: 800, height: 440 });

  // Verify O(n!) did NOT drop the 4! = 24 -> 5! = 120 clipped segment up to yMax = 100 (local y = -220)
  const factCurve = bigO._bigOCurves.find((c) => c.label === 'O(n!)');
  assert.ok(factCurve);
  const factSegs = factCurve.path.segments;
  assert.ok(factSegs.length > 0);
  const factMinY = Math.min(...factSegs.map((s) => Math.min(s[0].y, s[3].y)));
  assert.ok(Math.abs(factMinY - (-220)) < 1e-3, `Expected O(n!) to reach yMax (-220), got ${factMinY}`);

  // Verify O(2^n) also reaches yMax = 100 (local y = -220) cleanly
  const expCurve = bigO._bigOCurves.find((c) => c.label === 'O(2^n)');
  const expMinY = Math.min(...expCurve.path.segments.map((s) => Math.min(s[0].y, s[3].y)));
  assert.ok(Math.abs(expMinY - (-220)) < 1e-3, `Expected O(2^n) to reach yMax (-220), got ${expMinY}`);

  // Verify O(log n) handles n <= 0 cleanly (zero NaNs)
  const logZeroBigO = new SystemArchitecture({
    mode: 'big-o',
    xRange: [-2, 10, 2],
    yRange: [-2, 6, 2],
    curves: ['O(log n)'],
  });
  const logSegs = logZeroBigO._bigOCurves[0].path.segments;
  assert.ok(logSegs.length > 0);
  assert.ok(logSegs.every((s) => s.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))));

  // Verify render() draws Axes BEFORE Big-O curve strokes
  const { ctx, ops } = createRecordingCtx();
  bigO.render(ctx, 0);
  const firstAxisStroke = ops.findIndex((op) => op[0] === 'stroke' && op[1] === PALETTE.inkMuted);
  const highlightedCurveStroke = ops.findIndex((op) => op[0] === 'stroke' && op[1] === PALETTE.accentAmber);
  assert.ok(firstAxisStroke >= 0 && highlightedCurveStroke > firstAxisStroke);
});

test('SystemArchitecture satisfies affine bounds, Timeline seek invariance (0->500->120->500), attachSfxCues, and loud errors', async () => {
  // Static constitutional checks (G2 / G3 / G5)
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'system-architecture.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/Date\.now\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/src\/render\/|src\/studio\//.test(src), false);
  assert.equal(/Georgia/i.test(src), false);
  assert.equal(/getPointAtLength\s*\(/.test(src), false);

  // Affine Group bounds (G1 / G4)
  const stage = new Stage({ grainOpacity: 0 });
  const grp = new Group({ x: 100, y: 50, scaleX: 2, scaleY: 1, rotation: Math.PI / 2 });
  const arch = new SystemArchitecture({
    mode: 'tape',
    cells: ['1', '0', '1'],
    cellWidth: 60,
    cellHeight: 40,
    headIndex: 0,
  });
  grp.add(arch);
  stage.add(grp);

  const lb = arch.getLocalBounds();
  for (const val of [lb.x, lb.y, lb.width, lb.height]) {
    assert.equal(Object.is(val, -0), false);
  }
  const wb = arch.getWorldBounds();
  // Local width=180 along x becomes height=360 along y after scaleX=2 & rot=90deg
  assert.ok(Math.abs(wb.height - lb.width * 2) < 1e-6);
  assert.ok(Math.abs(wb.width - lb.height) < 1e-6);
  const cam = new Camera();
  const sb = arch.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width) < 1e-6);
  assert.ok(Math.abs(sb.height - wb.height) < 1e-6);

  // Seek-invariance test across 0 -> 500 -> 120 -> 500 (G3)
  const tlStage = new Stage({ grainOpacity: 0 });
  const tapeAnim = new SystemArchitecture({
    mode: 'tape',
    cells: ['0', '1', '0', '1', '_'],
    headIndex: 0,
  });
  const pktAnim = new SystemArchitecture({
    mode: 'architecture',
    nodes: [
      { id: 'n1', label: 'A', x: -150, y: 0 },
      { id: 'n2', label: 'B', x: 150, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2' }],
    packets: [{ id: 'pkt', edgeId: 'e1', tStart: 0, duration: 10, repeat: false }],
    drawProgress: 0,
  });
  tlStage.add(tapeAnim, pktAnim);
  const tl = new Timeline({ stage: tlStage, fps: 60 });
  tapeAnim.attachSfxCues(tl, { at: 0, steps: 4, stepDuration: 2, animate: true, targetHeadIndex: 4 });
  pktAnim.attachSfxCues(tl, { at: 0, duration: 5, animate: true });

  assert.ok(tl.sfxEvents.length >= 6);
  assert.ok(tl.sfxEvents.every((ev) => FOLEY_PRESETS.includes(ev.preset)));

  const snapAt = (frame) => {
    tl.evaluateFrame(frame);
    const t = frame / 60;
    const rec = createRecordingCtx();
    tapeAnim.draw(rec.ctx, t);
    pktAnim.draw(rec.ctx, t);
    return {
      headIndex: tapeAnim.headIndex,
      drawProgress: pktAnim.drawProgress,
      ops: rec.ops,
    };
  };

  const s0 = snapAt(0);
  const s500a = snapAt(500);
  const s120 = snapAt(120);
  const s500b = snapAt(500);

  assert.notEqual(s500a.headIndex, s0.headIndex);
  assert.notEqual(s120.headIndex, s500a.headIndex);
  assert.equal(s500a.headIndex, s500b.headIndex);
  assert.equal(s500a.drawProgress, s500b.drawProgress);
  assert.deepEqual(s500a.ops, s500b.ops);

  // Loud errors (G6)
  assert.throws(() => new SystemArchitecture({ mode: 'unknown-mode' }), RangeError);
  assert.throws(() => new SystemArchitecture({ mode: 'tape', cellWidth: 0 }), RangeError);
  assert.throws(() => new SystemArchitecture({ mode: 'tape', cellHeight: -10 }), RangeError);
  assert.throws(() => new SystemArchitecture({ mode: 'tape', addressFormat: 'octal' }), RangeError);
  assert.throws(() => new SystemArchitecture({ mode: 'tape', headPosition: 'left' }), RangeError);
  assert.throws(() => new SystemArchitecture({ mode: 'big-o', width: -100 }), RangeError);
  assert.throws(() => new SystemArchitecture({ mode: 'big-o', curves: ['O(n^99)'] }), Error);
  assert.throws(() => new SystemArchitecture({
    mode: 'architecture',
    nodes: [{ id: 'a', x: 0, y: 0 }],
    edges: [{ from: 'a', to: 'missing' }],
  }), Error);
  assert.throws(() => new SystemArchitecture({
    mode: 'architecture',
    nodes: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'e1', from: 'a', to: 'b' }],
    packets: [{ edgeId: 'missing' }],
  }), Error);
  assert.throws(() => new SystemArchitecture({
    mode: 'architecture',
    nodes: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'e1', from: 'a', to: 'b' }],
    packets: [{ edgeId: 'e1', duration: 0 }],
  }), RangeError);
  assert.throws(() => tapeAnim.attachSfxCues(tl, { ease: 'nonexistent.ease' }), Error);
  assert.throws(() => tapeAnim.attachSfxCues(tl, { sfx: 'unknown-sfx' }), Error);
});
