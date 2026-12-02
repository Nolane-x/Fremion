import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HighlightBox,
  Underbrace,
  VectorArrow,
  CrossOut,
  Callout,
} from '../src/primitives/annotations.js';
import { Node, Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { VectorPath } from '../src/primitives/vector-path.js';

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '16px sans-serif',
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
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    setLineDash(d) { ops.push(['setLineDash', [...d]]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font]); },
    measureText(str) {
      const m = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const size = m ? Number(m[1]) : 16;
      return {
        width: String(str).length * size * 0.55,
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
      };
    },
  };
  return { ctx, ops };
}

function assertFiniteOps(ops) {
  for (const op of ops) {
    for (let i = 1; i < op.length; i++) {
      if (typeof op[i] === 'number') {
        assert.ok(Number.isFinite(op[i]), `Non-finite draw op arg in ${JSON.stringify(op)}`);
      }
    }
  }
}

test('All 5 annotation classes extend Node, expose positive center-origin bounds, and default allowOverlap cleanly', () => {
  const hb = new HighlightBox({ width: 240, height: 90 });
  const hbWithMeta = new HighlightBox({ width: 120, height: 50, meta: { tag: 'proof' } });
  const ub = new Underbrace({ width: 220, label: 'Đạo hàm' });
  const va = new VectorArrow({ from: { x: -120, y: 0 }, to: { x: 120, y: -60 } });
  const co = new CrossOut({ width: 120, height: 60 });
  const coWithMeta = new CrossOut({ width: 80, height: 40, meta: { tag: 'err' } });
  const ca = new Callout({ anchor: { x: 40, y: -20 }, text: 'Cực trị' });

  for (const node of [hb, hbWithMeta, ub, va, co, coWithMeta, ca]) {
    assert.ok(node instanceof Node);
    const lb = node.getLocalBounds();
    assert.ok(Number.isFinite(lb.x) && Number.isFinite(lb.y));
    assert.ok(Number.isFinite(lb.width) && lb.width > 0);
    assert.ok(Number.isFinite(lb.height) && lb.height > 0);
  }

  assert.equal(hb.meta.allowOverlap, true);
  assert.equal(hbWithMeta.meta.allowOverlap, true);
  assert.equal(hbWithMeta.meta.tag, 'proof');
  assert.equal(hb.color, PALETTE.accentAmber);
  assert.equal(hb.strokeColor, PALETTE.accentAmber);
  assert.ok(hb.glowBlur > 0);

  assert.equal(co.meta.allowOverlap, true);
  assert.equal(coWithMeta.meta.allowOverlap, true);
  assert.equal(co.color, PALETTE.accentCoral);

  assert.deepEqual(hb.getLocalBounds(), { x: -120, y: -45, width: 240, height: 90 });
  assert.deepEqual(co.getLocalBounds(), { x: -60, y: -30, width: 120, height: 60 });
});

test('HighlightBox and Underbrace support target, MathExpr.getPart() live tracking, and explicit override precedence', () => {
  const expr = new MathExpr({
    id: 'eq_deriv',
    latex: '\\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h}',
    parts: { lim: '\\lim_{h \\to 0}' },
    x: 100,
    y: -80,
    fontSize: 40,
  });

  const part = expr.getPart('lim');
  assert.ok(part && part.width > 0 && part.height > 0);

  // With partId: tracks live getPart() even if fallback x/y/width/height were provided
  const hlPart = new HighlightBox({
    target: expr,
    partId: 'lim',
    x: -999,
    y: -999,
    width: 10,
    height: 10,
    padding: 8,
  });
  const hlBounds = hlPart.getWorldBounds();
  assert.ok(Math.abs(hlBounds.width - (part.width + 16)) < 1e-6);
  assert.ok(Math.abs(hlBounds.height - (part.height + 16)) < 1e-6);
  assert.ok(Math.abs(hlBounds.x - (part.worldBounds.x - 8)) < 1e-6);

  // Move MathExpr -> live tracking updates HighlightBox automatically
  expr.x = 220;
  const movedPart = expr.getPart('lim');
  const hlMoved = hlPart.getWorldBounds();
  assert.ok(Math.abs(hlMoved.x - (movedPart.worldBounds.x - 8)) < 1e-6);

  // Without partId and WITH explicit x/y/width/height: preserves explicit box
  const hlExplicit = new HighlightBox({
    target: expr,
    x: 0,
    y: -230,
    width: 680,
    height: 110,
  });
  assert.deepEqual(hlExplicit.getWorldBounds(), { x: -340, y: -285, width: 680, height: 110 });

  // followTarget: true overrides explicit box and tracks target node
  const targetNode = new HighlightBox({ x: 50, y: 25, width: 100, height: 40 });
  const hlFollow = new HighlightBox({
    target: targetNode,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    padding: 5,
    followTarget: true,
  });
  assert.deepEqual(hlFollow.getWorldBounds(), { x: -5, y: 0, width: 110, height: 50 });

  // Underbrace tracking target part below & above
  const ubDown = new Underbrace({ target: expr, partId: 'lim', label: 'Giới hạn' });
  const ubUp = new Underbrace({ target: expr, partId: 'lim', direction: 'up', label: 'Trên' });
  assert.ok(ubDown.y > movedPart.worldBounds.y + movedPart.worldBounds.height);
  assert.ok(ubUp.y < movedPart.worldBounds.y);
});

test('Underbrace and Callout normalize NFD strings to NFC and strip Georgia fontFamily', () => {
  const nfdBrace = 'Đa\u0323o ha\u0300m cu\u0309a ha\u0300m sô\u0301'.normalize('NFD');
  const nfdCallout = 'Cư\u0323c tri\u0323 đi\u0323a phương'.normalize('NFD');
  const nfdArrow = 'Vâ\u0323n tô\u0301c'.normalize('NFD');

  const ub = new Underbrace({ width: 200, label: nfdBrace, fontFamily: 'Georgia, "Be Vietnam Pro"' });
  const ca = new Callout({ anchor: { x: 0, y: 0 }, text: nfdCallout, fontFamily: 'Georgia' });
  const va = new VectorArrow({ from: { x: -80, y: 0 }, to: { x: 80, y: 0 }, label: nfdArrow, fontFamily: '"Georgia"' });

  assert.equal(ub.label, nfdBrace.normalize('NFC'));
  assert.equal(ca.text, nfdCallout.normalize('NFC'));
  assert.equal(va.label, nfdArrow.normalize('NFC'));

  for (const n of [ub, ca, va]) {
    assert.ok(!/georgia/i.test(n.fontFamily), `Georgia must be stripped from ${n.fontFamily}`);
  }

  const rec = createRecordingCtx();
  ub.draw(rec.ctx);
  ca.draw(rec.ctx);
  va.draw(rec.ctx);
  assertFiniteOps(rec.ops);
  const texts = rec.ops.filter((op) => op[0] === 'fillText');
  assert.equal(texts.length, 3);
  assert.equal(texts[0][1], nfdBrace.normalize('NFC'));
  assert.equal(texts[1][1], nfdCallout.normalize('NFC'));
  assert.equal(texts[2][1], nfdArrow.normalize('NFC'));
});

test('VectorArrow supports curved/doubleHeaded progressive drawProgress and guards zero-length without NaNs', () => {
  const zero = new VectorArrow({ from: { x: 40, y: -20 }, to: { x: 40, y: -20 } });
  assert.deepEqual(zero.getLocalBounds(), { x: 40, y: -20, width: 0, height: 0 });
  const recZero = createRecordingCtx();
  zero.draw(recZero.ctx);
  assert.equal(recZero.ops.length, 0);

  const curved = new VectorArrow({
    from: { x: -100, y: 0 },
    to: { x: 100, y: 0 },
    curvature: 50,
    doubleHeaded: true,
    drawProgress: 0.5,
    color: PALETTE.accentSlate,
  });
  const cb = curved.getLocalBounds();
  assert.ok(Number.isFinite(cb.x) && Number.isFinite(cb.y));
  assert.ok(cb.width >= 200 - 1e-9);
  assert.ok(cb.height >= 50 - 1e-9);

  const recCurved = createRecordingCtx();
  curved.draw(recCurved.ctx);
  assertFiniteOps(recCurved.ops);
  assert.ok(recCurved.ops.some((op) => op[0] === 'bezierCurveTo'));
  assert.equal(recCurved.ops.filter((op) => op[0] === 'fill').length, 2);

  curved.drawProgress = 0;
  const recNone = createRecordingCtx();
  curved.draw(recNone.ctx);
  assert.equal(recNone.ops.length, 0);
});

test('CrossOut progressive drawProgress animates two strokes sequentially and guards zero size', () => {
  const cross = new CrossOut({ width: 100, height: 60, drawProgress: 0.25 });
  const r1 = createRecordingCtx();
  cross.draw(r1.ctx);
  assertFiniteOps(r1.ops);
  assert.equal(r1.ops.filter((op) => op[0] === 'stroke').length, 1);

  cross.drawProgress = 1;
  const r2 = createRecordingCtx();
  cross.draw(r2.ctx);
  assertFiniteOps(r2.ops);
  assert.equal(r2.ops.filter((op) => op[0] === 'stroke').length, 2);
});

test('Annotations respect M2 affine Group rotation/scale bounds and Timeline seek invariance', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const group = new Group({ x: 100, y: 50, scaleX: 2, scaleY: 2, rotation: Math.PI / 2 });
  const box = new HighlightBox({ width: 40, height: 20, drawProgress: 0 });
  group.add(box);
  stage.add(group);

  const wb = box.getWorldBounds();
  assert.ok(Math.abs(wb.x - 80) < 1e-6);
  assert.ok(Math.abs(wb.y - 10) < 1e-6);
  assert.ok(Math.abs(wb.width - 40) < 1e-6);
  assert.ok(Math.abs(wb.height - 80) < 1e-6);

  const cam = new Camera({ zoom: 1 });
  const sb = box.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.x - 1040) < 1e-6);
  assert.ok(Math.abs(sb.y - 550) < 1e-6);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(box, { drawProgress: 1, width: 80 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(60);
  const s60a = { p: box.drawProgress, w: box.width, wb: box.getWorldBounds() };
  tl.evaluateFrame(15);
  const s15a = { p: box.drawProgress, w: box.width, wb: box.getWorldBounds() };
  tl.evaluateFrame(60);
  const s60b = { p: box.drawProgress, w: box.width, wb: box.getWorldBounds() };
  tl.evaluateFrame(0);
  assert.equal(box.drawProgress, 0);
  assert.equal(box.width, 40);
  tl.evaluateFrame(60);
  assert.deepEqual(s60a, s60b);
  assert.ok(s15a.w > 40 && s15a.w < 80);
});

test('Stage.renderFrame() translates HighlightBox, Underbrace, and CrossOut to live-synced target worldBounds', () => {
  const stage = new Stage({ grainOpacity: 0, radialGlow: 0, vignetteOpacity: 0 });
  const target = VectorPath.rect(-40, -40, 80, 80, { x: 0, y: 0 });
  const hl = new HighlightBox({ target, followTarget: true, padding: 10 });
  const ub = new Underbrace({ target, followTarget: true, label: 'Target' });
  const co = new CrossOut({ target, followTarget: true, padding: 5 });

  stage.add(target, hl, ub, co);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(target, { x: 300, y: -120 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  // Track full 2D affine matrix stack in recording ctx to capture exact render-time screen translation
  function createTransformTrackingCtx() {
    const stack = [[1, 0, 0, 1, 0, 0]];
    const drawnTranslations = [];
    const cur = () => stack[stack.length - 1];
    const mul = (m, [a, b, c, d, e, f]) => [
      m[0] * a + m[2] * b,
      m[1] * a + m[3] * b,
      m[0] * c + m[2] * d,
      m[1] * c + m[3] * d,
      m[0] * e + m[2] * f + m[4],
      m[1] * e + m[3] * f + m[5],
    ];
    const ctx = {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '16px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      shadowColor: 'rgba(0,0,0,0)',
      shadowBlur: 0,
      save() { stack.push([...cur()]); },
      restore() { if (stack.length > 1) stack.pop(); },
      transform(a, b, c, d, e, f) {
        stack[stack.length - 1] = mul(cur(), [a, b, c, d, e, f]);
      },
      translate(x, y) {
        stack[stack.length - 1] = mul(cur(), [1, 0, 0, 1, x, y]);
      },
      rotate(r) {
        const c = Math.cos(r);
        const s = Math.sin(r);
        stack[stack.length - 1] = mul(cur(), [c, s, -s, c, 0, 0]);
      },
      scale(sx, sy) {
        stack[stack.length - 1] = mul(cur(), [sx, 0, 0, sy, 0, 0]);
      },
      beginPath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      arc() {},
      closePath() {},
      rect() {},
      clip() {},
      setLineDash() {},
      fillRect() {},
      createRadialGradient() { return { addColorStop() {} }; },
      fill() {},
      stroke() { drawnTranslations.push({ tx: cur()[4], ty: cur()[5] }); },
      fillText() { drawnTranslations.push({ tx: cur()[4], ty: cur()[5] }); },
      measureText(str) {
        return { width: String(str).length * 9, actualBoundingBoxAscent: 14, actualBoundingBoxDescent: 4 };
      },
    };
    return { ctx, drawnTranslations };
  }

  tl.evaluateFrame(60);
  const rec = createTransformTrackingCtx();
  stage.renderFrame(rec.ctx, 1);

  const worldToScreenCenter = (wb) => ({
    tx: stage.width * 0.5 + wb.x + wb.width * 0.5,
    ty: stage.height * 0.5 + wb.y + wb.height * 0.5,
  });

  const hlWb = hl.getWorldBounds();
  const ubWb = ub.getWorldBounds();
  const coWb = co.getWorldBounds();
  const hlScreen = worldToScreenCenter(hlWb);
  const ubScreen = worldToScreenCenter(ubWb);
  const coScreen = worldToScreenCenter(coWb);

  assert.ok(Math.abs((hlWb.x + hlWb.width * 0.5) - 300) < 1e-6);
  assert.ok(Math.abs((hlWb.y + hlWb.height * 0.5) - (-120)) < 1e-6);
  assert.ok(Math.abs((coWb.x + coWb.width * 0.5) - 300) < 1e-6);
  assert.ok(Math.abs((ubWb.x + ubWb.width * 0.5) - 300) < 1e-6);

  const hasCoord = (pt) => rec.drawnTranslations.some(
    (d) => Math.abs(d.tx - pt.tx) < 1e-6 && Math.abs(d.ty - pt.ty) < 1e-6,
  );
  assert.ok(hasCoord(hlScreen), 'Stage.renderFrame must translate HighlightBox to live worldBounds center');
  assert.ok(hasCoord(ubScreen), 'Stage.renderFrame must translate Underbrace to live worldBounds center');
  assert.ok(hasCoord(coScreen), 'Stage.renderFrame must translate CrossOut to live worldBounds center');

  // Late-available MathExpr.getPart() simulation (e.g., DOM mount occurring after construction)
  let mounted = false;
  const lateTarget = {
    getPart(id) {
      if (!mounted || id !== 'lim') return null;
      return { worldBounds: { x: 140, y: 200, width: 120, height: 40 } };
    },
  };
  const stage2 = new Stage({ grainOpacity: 0, radialGlow: 0, vignetteOpacity: 0 });
  const lateHl = new HighlightBox({ target: lateTarget, partId: 'lim', x: -500, y: -500, padding: 10 });
  const lateUb = new Underbrace({ target: lateTarget, partId: 'lim', x: -500, y: -500, label: 'L' });
  const lateCo = new CrossOut({ target: lateTarget, partId: 'lim', x: -500, y: -500, padding: 0 });
  stage2.add(lateHl, lateUb, lateCo);

  mounted = true;
  const rec2 = createTransformTrackingCtx();
  stage2.renderFrame(rec2.ctx, 0);

  const hasLateCoord = (node) => {
    const pt = worldToScreenCenter(node.getWorldBounds());
    return rec2.drawnTranslations.some(
      (d) => Math.abs(d.tx - pt.tx) < 1e-6 && Math.abs(d.ty - pt.ty) < 1e-6,
    );
  };
  assert.ok(hasLateCoord(lateHl), 'Stage.renderFrame must translate HighlightBox to late-mounted getPart()');
  assert.ok(hasLateCoord(lateUb), 'Stage.renderFrame must translate Underbrace to late-mounted getPart()');
  assert.ok(hasLateCoord(lateCo), 'Stage.renderFrame must translate CrossOut to late-mounted getPart()');
});

test('Zero-sized HighlightBox, Underbrace, and CrossOut normalize -0 to +0 in getLocalBounds()', () => {
  const hb = new HighlightBox({ width: 0, height: 0 });
  const ub = new Underbrace({ width: 0, braceHeight: 0, label: '' });
  const co = new CrossOut({ width: 0, height: 0 });

  for (const node of [hb, ub, co]) {
    const lb = node.getLocalBounds();
    assert.ok(Object.is(lb.x, 0), `${node.type}.getLocalBounds().x must be +0, got ${lb.x}`);
    assert.ok(Object.is(lb.y, 0), `${node.type}.getLocalBounds().y must be +0, got ${lb.y}`);
    assert.ok(Object.is(lb.width, 0), `${node.type}.getLocalBounds().width must be +0, got ${lb.width}`);
    assert.ok(Object.is(lb.height, 0), `${node.type}.getLocalBounds().height must be +0, got ${lb.height}`);
  }
});
