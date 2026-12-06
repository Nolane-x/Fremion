import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { MathExpr } from '../src/primitives/math-expr.js';
import {
  matchMathTokens,
  TransformMatchingMath,
  transformMatchingMath,
} from '../src/primitives/transform-matching-math.js';
import {
  CODE_LANGUAGES,
  CODE_THEMES,
  tokenizeCode,
  patienceDiff,
  CodeBlock,
} from '../src/primitives/code-block.js';
import { HighlightBox } from '../src/primitives/annotations.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const calls = [];
  const stateStack = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '24px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() {
      stateStack.push({ globalAlpha: this.globalAlpha });
      calls.push({ op: 'save' });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) this.globalAlpha = prev.globalAlpha;
      calls.push({ op: 'restore' });
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    rect() {},
    roundRect() {},
    clip() {},
    fill() { calls.push({ op: 'fill', fillStyle: this.fillStyle, alpha: this.globalAlpha }); },
    stroke() { calls.push({ op: 'stroke', strokeStyle: this.strokeStyle, alpha: this.globalAlpha }); },
    fillRect(x, y, w, h) { calls.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, alpha: this.globalAlpha }); },
    strokeRect() {},
    fillText(text, x, y) {
      calls.push({
        op: 'fillText',
        text,
        x,
        y,
        fillStyle: this.fillStyle,
        font: this.font,
        textAlign: this.textAlign,
        alpha: this.globalAlpha,
      });
    },
    measureText(str) {
      return { width: String(str).length * 14.4 };
    },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, calls };
}

function createTransformSensitiveMockDom() {
  const prevDoc = globalThis.document;
  const fakeHead = { children: [], appendChild(el) { this.children.push(el); } };
  const fakeLayer = {
    id: 'fm-math-layer',
    children: [],
    appendChild(el) {
      el.parentNode = this;
      el.isConnected = true;
      const markConnected = (node) => {
        node.isConnected = true;
        for (const c of node.children || []) markConnected(c);
      };
      markConnected(el);
      if (!this.children.includes(el)) this.children.push(el);
      return el;
    },
  };
  const byId = new Map();

  function parseTranslateFromTransform(tr) {
    if (!tr || tr === 'none') return { dx: 0, dy: 0 };
    const m = String(tr).match(/translate\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px\s*\)/);
    if (!m) return { dx: 0, dy: 0 };
    return { dx: Number(m[1]), dy: Number(m[2]) };
  }

  function makeMockEl(tag) {
    let idVal = '';
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      innerHTML: '',
      attributes: {},
      dataset: {},
      style: {},
      children: [],
      parentNode: null,
      isConnected: false,
      offsetWidth: 240,
      offsetHeight: 60,
      appendChild(c) {
        c.parentNode = this;
        const markConn = (n, val) => {
          n.isConnected = val;
          for (const ch of n.children || []) markConn(ch, val);
        };
        markConn(c, this.isConnected);
        this.children.push(c);
        return c;
      },
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === 'id') this.id = String(v);
        if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] ?? this.dataset?.[k.replace(/^data-/, '')] ?? null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (sel === '[id]' && c.id) res.push(c);
            else if (sel === '[data-part]' && (c.attributes?.['data-part'] || c.dataset?.part)) res.push(c);
            else if (sel === '.katex-display' && String(c.className || '').includes('katex-display')) res.push(c);
            walk(c);
          }
        };
        walk(this);
        return res;
      },
      getBoundingClientRect() {
        // Assign deterministic base rects by part order/tag, AND intentionally corrupt
        // the rect if inline style.transform wasn't cleared prior to measurement!
        const isRootMath = String(this.className || '').split(/\s+/).includes('fm-math-node')
          && !String(this.className || '').includes('fm-tmath-node');
        if (isRootMath) {
          return { left: 100, top: 100, width: this.offsetWidth, height: this.offsetHeight };
        }
        const partName = this.attributes?.['data-part'] || this.id || '';
        let baseX = 110;
        if (partName.includes('fm_g0') || partName.includes('lhs') || partName.includes('a')) baseX = 120;
        if (partName.includes('fm_g1') || partName.includes('rhs') || partName.includes('b')) baseX = 240;
        const { dx, dy } = parseTranslateFromTransform(this.style.transform);
        return {
          left: baseX + dx,
          top: 112 + dy,
          width: 36,
          height: 28,
        };
      },
    };
    Object.defineProperty(el, 'id', {
      get() { return idVal; },
      set(v) {
        idVal = String(v ?? '');
        if (idVal) byId.set(idVal, el);
      },
    });
    return el;
  }

  globalThis.document = {
    head: fakeHead,
    fonts: { status: 'loaded', ready: Promise.resolve() },
    getElementById(id) { return id === 'fm-math-layer' ? fakeLayer : byId.get(id) || null; },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? ''), parentNode: null }; },
    createElementNS(_ns, tag) { return makeMockEl(tag); },
    createElement(tag) { return makeMockEl(tag); },
  };

  return {
    fakeLayer,
    restore() {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    },
  };
}

function isChromaticHex(hex) {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return false;
  const raw = hex.slice(1);
  if (raw.length !== 6) return false;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return Math.max(r, g, b) - Math.min(r, g, b) > 12;
}

// ============================================================================
// 1. matchMathTokens & TransformMatchingMath Tests
// ============================================================================

test('matchMathTokens validates inputs and resolves keyMap, ID match, and NFC text LCS fallback', () => {
  const exprA = new MathExpr({
    id: 'eq1',
    latex: '\\htmlId{fm_tok_eq1_lhs}{x} + {{ a }} + {{ b }}',
  });
  const exprB = new MathExpr({
    id: 'eq2',
    latex: '\\htmlId{fm_tok_eq2_rhs}{y} + {{ b }} + {{ a }}',
  });

  // Missing / invalid inputs throw TypeError
  assert.throws(() => matchMathTokens(null, exprB), TypeError);
  assert.throws(() => matchMathTokens(exprA, null), TypeError);
  assert.throws(() => matchMathTokens('x', exprB), TypeError);

  // Explicit keyMap maps lhs -> rhs, while {{ a }} + {{ b }} -> {{ b }} + {{ a }} uses LCS (pairs 'a' or 'b' without crossing)
  const res = matchMathTokens(exprA, exprB, { keyMap: { lhs: 'rhs' } });
  assert.ok(res.matched.some((m) => m.srcId === 'fm_tok_eq1_lhs' && m.dstId === 'fm_tok_eq2_rhs'));
  assert.equal(res.matched.length, 2); // lhs->rhs plus 1 LCS match ('a' or 'b')
  assert.equal(res.exit.length, 1);
  assert.equal(res.enter.length, 1);

  // Canonical/alias ID match across distinct node IDs
  const idA = new MathExpr({ id: 'm1', latex: '\\htmlId{fm_tok_m1_term}{x^2} + \\htmlData{part=op}{+}' });
  const idB = new MathExpr({ id: 'm2', latex: '\\htmlData{part=op}{+} + \\htmlId{fm_tok_m2_term}{x^2}' });
  const idRes = matchMathTokens(idA, idB, { matchByText: false });
  assert.deepEqual(
    idRes.matched.map((m) => [m.srcId, m.dstId]),
    [
      ['fm_tok_m1_term', 'fm_tok_m2_term'],
      ['op', 'op'],
    ],
  );
  assert.equal(idRes.exit.length, 0);
  assert.equal(idRes.enter.length, 0);

  // NFC text LCS fallback normalizes NFD Vietnamese text
  const nfdLatex = '\\text{Tie\u0302\u0301ng}';
  const nfcLatex = '\\text{Tiếng}';
  const vnA = new MathExpr({ latex: `{{ ${nfdLatex} }} + {{ 1 }}` });
  const vnB = new MathExpr({ latex: `{{ 2 }} + {{ ${nfcLatex} }}` });
  const vnRes = matchMathTokens(vnA, vnB);
  assert.equal(vnRes.matched.length, 1);
  assert.equal(vnRes.matched[0].srcId, 'fm_g0');
  assert.equal(vnRes.matched[0].dstId, 'fm_g1');

  // transformMismatches pairs residual unmatched tokens 1:1
  const mmRes = matchMathTokens(vnA, vnB, { transformMismatches: true });
  assert.equal(mmRes.matched.length, 2);
  assert.equal(mmRes.exit.length, 0);
  assert.equal(mmRes.enter.length, 0);
});

test('TransformMatchingMath validates inputs, owns internal exprs, curves along pathArc, and stays seek-invariant in Headless & DOM', () => {
  assert.throws(() => new TransformMatchingMath({}), TypeError);
  assert.throws(() => new TransformMatchingMath({ source: 'x' }), TypeError);
  assert.throws(() => new TransformMatchingMath({ source: 123, target: 'y' }), TypeError);

  // Straight vs curved pathArc bounds check in Node headless (left-to-right token move dx > 0)
  const straight = new TransformMatchingMath({
    source: '{{ a }} + 1',
    target: '1 + {{ a }}',
    pathArc: 0,
    progress: 0.5,
  });
  const arcUp = new TransformMatchingMath({
    source: '{{ a }} + 1',
    target: '1 + {{ a }}',
    pathArc: Math.PI / 2,
    progress: 0.5,
  });
  const arcDown = new TransformMatchingMath({
    source: '{{ a }} + 1',
    target: '1 + {{ a }}',
    pathArc: -Math.PI / 2,
    progress: 0.5,
  });

  const bStraight = straight.getLocalBounds();
  const bUp = arcUp.getLocalBounds();
  const bDown = arcDown.getLocalBounds();
  assert.ok(bUp.y < bStraight.y - 5, 'positive pathArc should curve upward');
  assert.ok(bDown.y + bDown.height > bStraight.y + bStraight.height + 5, 'negative pathArc should curve downward');

  // Mock DOM seek-invariance test: 0 -> 0.5 -> 1 -> 0.5 with transform-sensitive getBoundingClientRect
  const mockDom = createTransformSensitiveMockDom();
  try {
    const stage = new Stage({ mathLayer: mockDom.fakeLayer, grainOpacity: 0 });
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(stage.root);

    const { node } = transformMatchingMath(
      tl,
      '{{ a }} + {{ b }}',
      '{{ b }} + {{ a }}',
      { stage, duration: 1, ease: 'linear', pathArc: Math.PI / 3 },
    );

    // Internal _sourceExpr & _targetExpr must NOT be pushed to stage.root
    assert.equal(stage.root.children.length, 1);
    assert.equal(stage.root.children[0], node);
    assert.equal(node._sourceExpr.parent, null);
    assert.equal(node._targetExpr.parent, null);

    // SFX cue bound
    assert.ok(tl.sfxEvents.some((e) => e.preset === 'chime'));

    const { ctx } = createRecordingCtx();
    tl.bake();

    // Evaluate frame 0
    tl.evaluateFrame(0);
    stage.renderFrame(ctx, 0);
    assert.equal(mockDom.fakeLayer.children.length, 1);
    const rootDom = node.getDomElement();
    assert.ok(rootDom.className.includes('fm-math-node'));
    assert.ok(rootDom.className.includes('fm-tmath-node'));
    assert.equal(node._sourceHost.style.opacity, '1');
    assert.equal(node._targetHost.style.visibility, 'hidden');

    // Seek to frame 30 (p = 0.5)
    tl.evaluateFrame(30);
    stage.renderFrame(ctx, 0.5);
    const bounds30A = node.getLocalBounds();
    const plan = node._getMatchPlan();
    assert.equal(plan.matched.length, 1);
    const srcMatchedEl = node._sourceExpr.getPart(plan.matched[0].srcId).element;
    const dstMatchedEl = node._targetExpr.getPart(plan.matched[0].dstId).element;
    const exitEl = node._sourceExpr.getPart(plan.exit[0].srcId).element;
    const enterEl = node._targetExpr.getPart(plan.enter[0].dstId).element;
    const srcTransform30A = srcMatchedEl.style.transform;
    const dstTransform30A = dstMatchedEl.style.transform;
    assert.ok(srcTransform30A.includes('translate(') && srcTransform30A.includes('scale('));
    assert.ok(dstTransform30A.includes('translate(') && dstTransform30A.includes('scale('));
    assert.ok(exitEl.style.transform.includes('scale('));
    assert.ok(enterEl.style.transform.includes('scale('));

    // Seek to frame 60 (p = 1.0)
    tl.evaluateFrame(60);
    stage.renderFrame(ctx, 1);
    assert.equal(node._targetHost.style.opacity, '1');
    assert.equal(node._sourceHost.style.visibility, 'hidden');

    // Seek backward to frame 30 (p = 0.5) — prior transforms MUST be cleared before measuring!
    tl.evaluateFrame(30);
    stage.renderFrame(ctx, 0.5);
    const bounds30B = node.getLocalBounds();
    const srcTransform30B = srcMatchedEl.style.transform;
    const dstTransform30B = dstMatchedEl.style.transform;

    assert.deepEqual(bounds30A, bounds30B);
    assert.equal(srcTransform30A, srcTransform30B);
    assert.equal(dstTransform30A, dstTransform30B);

    // Confirm zero <foreignObject> anywhere in DOM
    assert.equal(JSON.stringify(mockDom.fakeLayer.children.map((c) => c.className)).includes('foreignObject'), false);
  } finally {
    mockDom.restore();
  }
});

// ============================================================================
// 2. tokenizeCode & patienceDiff Tests
// ============================================================================

test('tokenizeCode handles js, ts, py, plain, NFC Vietnamese, multiline states, and throws RangeError/TypeError', () => {
  assert.deepEqual(
    CODE_LANGUAGES,
    ['javascript', 'js', 'typescript', 'ts', 'python', 'py', 'plain'],
  );

  assert.throws(() => tokenizeCode('const x = 1;', 'rust'), RangeError);
  assert.throws(() => tokenizeCode(123, 'js'), TypeError);

  const jsNfd = '/* Chu\u0301 thi\u0301ch\nnhie\u0302\u0300u do\u0300ng */\nconst so\u0302\u0301 = 42;\nconst te\u0302n = `Xin cha\u0300o`;';
  const jsTokens = tokenizeCode(jsNfd, 'javascript');
  assert.equal(jsTokens.length, 4);
  assert.equal(jsTokens[0][0].type, 'comment');
  assert.equal(jsTokens[1][0].type, 'comment');
  assert.ok(jsTokens[2].some((t) => t.type === 'keyword' && t.text === 'const'));
  assert.ok(jsTokens[2].some((t) => t.type === 'number' && t.text === '42'));
  assert.ok(jsTokens[3].some((t) => t.type === 'string' && t.text === '`Xin chào`'));
  assert.equal(
    jsTokens.map((line) => line.map((t) => t.text).join('')).join('\n'),
    jsNfd.normalize('NFC'),
  );

  const tsTokens = tokenizeCode('interface Vector2D {\n  readonly x: number;\n}', 'ts');
  assert.ok(tsTokens[0].some((t) => t.type === 'keyword' && t.text === 'interface'));
  assert.ok(tsTokens[0].some((t) => t.type === 'type' && t.text === 'Vector2D'));
  assert.ok(tsTokens[1].some((t) => t.type === 'keyword' && t.text === 'readonly'));
  assert.ok(tsTokens[1].some((t) => t.type === 'type' && t.text === 'number'));

  const pyCode = '@staticmethod\ndef tinh_tong(n: int) -> int:\n  """Đa\u0323o ha\u0300m\n  ha\u0300m so\u0302\u0301"""\n  # ghi chú\n  return n + 1';
  const pyTokens = tokenizeCode(pyCode, 'python');
  assert.equal(pyTokens[0][0].type, 'type');
  assert.ok(pyTokens[1].some((t) => t.type === 'keyword' && t.text === 'def'));
  assert.equal(pyTokens[2].find((t) => t.text.includes('"""')).type, 'string');
  assert.equal(pyTokens[3].find((t) => t.text.includes('hàm số')).type, 'string');
  assert.ok(pyTokens[4].some((t) => t.type === 'comment' && t.text === '# ghi chú'));
  assert.ok(pyTokens[5].some((t) => t.type === 'keyword' && t.text === 'return'));

  const plainTokens = tokenizeCode('line 1\nline 2', 'plain');
  assert.deepEqual(plainTokens, [
    [{ type: 'plain', text: 'line 1' }],
    [{ type: 'plain', text: 'line 2' }],
  ]);
});

test('patienceDiff aligns unique anchors via Patience LIS and falls back cleanly on repeated lines', () => {
  const a = [
    'function calc() {',
    '  const a = 1;',
    '  const b = 2;',
    '  return a + b;',
    '}',
  ];
  const b = [
    'function calc() {',
    '  const a = 1;',
    '  const c = 3;',
    '  const b = 2;',
    '  return a + b + c;',
    '}',
  ];

  const ops = patienceDiff(a, b);
  assert.deepEqual(
    ops.filter((o) => o.op !== 'insert').map((o) => o.text),
    a,
  );
  assert.deepEqual(
    ops.filter((o) => o.op !== 'delete').map((o) => o.text),
    b,
  );
  assert.ok(ops.some((o) => o.op === 'equal' && o.text === '  const b = 2;'));
  assert.ok(ops.some((o) => o.op === 'insert' && o.text === '  const c = 3;'));
  assert.ok(ops.some((o) => o.op === 'delete' && o.text === '  return a + b;'));
  assert.ok(ops.some((o) => o.op === 'insert' && o.text === '  return a + b + c;'));

  // Gap with repeated lines (no unique anchors) still aligns deterministically
  const repOps = patienceDiff(['x', '}', 'y', '}', 'z'], ['x', '}', 'w', '}', 'z']);
  assert.equal(repOps.filter((o) => o.op === 'equal' && o.text === '}').length, 2);

  // NFC normalization during diff
  const nfdOps = patienceDiff(['// Tie\u0302\u0301ng Vie\u0323\u0302t'], ['// Tiếng Việt']);
  assert.deepEqual(nfdOps, [{ op: 'equal', oldIndex: 0, newIndex: 0, text: '// Tiếng Việt' }]);
});

// ============================================================================
// 3. CodeBlock Primitive Tests
// ============================================================================

test('CodeBlock enforces monochrome-first palette (<= 2 accents), TYPOGRAPHY.mono, line bounds, focusLines, and morphTo seek-invariance', () => {
  assert.throws(() => new CodeBlock({ code: 'x', language: 'cobol' }), RangeError);
  assert.throws(() => new CodeBlock({ code: 'x', startLine: 0 }), RangeError);
  assert.throws(() => new CodeBlock({ code: 42 }), TypeError);

  const cb = new CodeBlock({
    code: 'const a = 1;\n// Biến đếm\nconst b = "Xin cha\u0300o";\nreturn a + b;',
    language: 'js',
    fontSize: 24,
    startLine: 10,
    x: 100,
    y: 50,
  });

  // TYPOGRAPHY.mono & zero Georgia
  assert.equal(cb.fontFamily, TYPOGRAPHY.mono);
  assert.equal(/georgia/i.test(cb.fontFamily), false);
  assert.ok(cb.code.includes('Xin chào')); // NFC normalized

  // Default obsidianEditorial syntax theme uses <= 1 chromatic accent (#60A5FA)
  const syntaxTokens = ['plain', 'operator', 'punctuation', 'comment', 'keyword', 'type', 'string', 'number'];
  const syntaxChromatic = new Set(
    syntaxTokens.map((k) => CODE_THEMES.obsidianEditorial[k]).filter(isChromaticHex),
  );
  assert.ok(syntaxChromatic.size <= 1);
  assert.ok(syntaxChromatic.has(PALETTE.accentSlate));

  // Render without focusLines: <= 1 chromatic fillStyle emitted
  const rec1 = createRecordingCtx();
  cb.draw(rec1.ctx);
  const drawnColorsDefault = new Set(
    rec1.calls.filter((c) => c.fillStyle).map((c) => c.fillStyle).filter(isChromaticHex),
  );
  assert.ok(drawnColorsDefault.size <= 1);

  // Focus lines spotlight reserves 2nd chromatic accent (#EAB308) and dims unfocused lines
  cb.focusOnLines([11, 13]);
  const rec2 = createRecordingCtx();
  cb.draw(rec2.ctx);
  const drawnColorsFocused = new Set(
    rec2.calls.filter((c) => c.fillStyle).map((c) => c.fillStyle).filter(isChromaticHex),
  );
  assert.ok(drawnColorsFocused.size <= 2);
  assert.ok(drawnColorsFocused.has(PALETTE.accentAmber));

  const line10Texts = rec2.calls.filter((c) => c.op === 'fillText' && c.text === '10');
  const line11Texts = rec2.calls.filter((c) => c.op === 'fillText' && c.text === '11');
  assert.equal(line10Texts.length, 1);
  assert.equal(line11Texts.length, 1);
  assert.ok(line10Texts[0].alpha < line11Texts[0].alpha, 'unfocused line should be dimmed');

  // getLineBounds compatibility with HighlightBox
  const lb11 = cb.getLineBounds(11);
  assert.ok(lb11 && lb11.width > 0 && lb11.height > 0);
  assert.equal(cb.getLineBounds(9), null);
  assert.equal(cb.getLineBounds(14), null);
  const hb = new HighlightBox({ target: lb11 });
  assert.ok(hb.getLocalBounds().width >= lb11.width);

  // morphTo timeline animation & seek invariance (0 -> 0.5 -> 1 -> 0.5) with default diffMode: 'phased'
  const cbMorph = new CodeBlock({
    code: 'const x = 1;\nreturn x;',
    language: 'js',
    fontSize: 24,
  });
  assert.equal(cbMorph.diffMode, 'phased');
  const tl = new Timeline({ fps: 60 });
  const returnedTl = cbMorph.morphTo(tl, 'const x = 1;\nconst y = 2;\nreturn x + y;', {
    duration: 1,
    ease: 'linear',
  });
  assert.equal(returnedTl, tl);
  assert.ok(tl.sfxEvents.some((e) => e.preset === 'tick'));

  tl.bake();
  tl.evaluateFrame(0);
  const b0 = cbMorph.getLocalBounds();

  // Phase 1 (p = 0.25, frame 15): delete renders with accentCoral; insert does not render
  tl.evaluateFrame(15);
  const r15 = createRecordingCtx();
  cbMorph.draw(r15.ctx);
  assert.ok(r15.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral));
  assert.equal(r15.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal), false);

  // Mid-point (p = 0.5, frame 30): zero delete/insert overlap (only Phase 2 insert active)
  tl.evaluateFrame(30);
  const b30A = cbMorph.getLocalBounds();
  const r30A = createRecordingCtx();
  cbMorph.draw(r30A.ctx);
  assert.equal(r30A.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral), false);
  assert.ok(r30A.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal));

  // Phase 2 (p = 0.75, frame 45): insert renders with accentTeal; delete is gone
  tl.evaluateFrame(45);
  const r45 = createRecordingCtx();
  cbMorph.draw(r45.ctx);
  assert.equal(r45.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral), false);
  assert.ok(r45.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal));

  tl.evaluateFrame(60);
  const b60 = cbMorph.getLocalBounds();
  assert.ok(b60.height > b0.height);
  assert.ok(b30A.height > b0.height && b30A.height < b60.height);

  tl.evaluateFrame(30);
  const b30B = cbMorph.getLocalBounds();
  const r30B = createRecordingCtx();
  cbMorph.draw(r30B.ctx);

  assert.deepEqual(b30A, b30B);
  assert.deepEqual(
    r30A.calls.filter((c) => c.op === 'fillText'),
    r30B.calls.filter((c) => c.op === 'fillText'),
  );

  // Explicit diffMode: 'simultaneous' preserves legacy p = 0.5 dual-bar behavior
  const cbSim = new CodeBlock({
    code: 'const x = 1;\nreturn x;',
    nextCode: 'const x = 1;\nconst y = 2;\nreturn x + y;',
    diffMode: 'simultaneous',
    diffProgress: 0.5,
    language: 'js',
    fontSize: 24,
  });
  const rSim = createRecordingCtx();
  cbSim.draw(rSim.ctx);
  assert.ok(rSim.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral));
  assert.ok(rSim.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal));
});

// ============================================================================
// 4. Constitutional Static Determinism & Zero-Bloat Checks
// ============================================================================

test('CodeBlock.morphTo advances cursor cleanly across 3+ chained morphs without timestamp collision', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const cb = new CodeBlock({ code: 'const a = 1;', language: 'js' });
  stage.add(cb);
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);

  cb.morphTo(tl, 'const a = 2;', { duration: 0.5 });
  assert.ok(Math.abs(tl.cursor - 0.5) < 1e-6);
  cb.morphTo(tl, 'const a = 3;', { duration: 0.5 });
  assert.ok(Math.abs(tl.cursor - 1.0) < 1e-6, `2nd morphTo must advance cursor to 1.0, got ${tl.cursor}`);
  cb.morphTo(tl, 'const a = 4;', { duration: 0.5 });
  assert.ok(Math.abs(tl.cursor - 1.5) < 1e-6, `3rd morphTo must advance cursor to 1.5, got ${tl.cursor}`);

  tl.bake();
  tl.evaluateFrame(45); // t = 0.75s (stage 2: 2 -> 3)
  assert.equal(cb.code, 'const a = 2;');
  assert.equal(cb.nextCode, 'const a = 3;');
  tl.evaluateFrame(75); // t = 1.25s (stage 3: 3 -> 4)
  assert.equal(cb.code, 'const a = 3;');
  assert.equal(cb.nextCode, 'const a = 4;');
});

test('transform-matching-math.js and code-block.js contain zero Math.random, Date.now, Georgia, foreignObject, or node:* imports', async () => {
  const files = [
    path.join(ROOT, 'src/primitives/transform-matching-math.js'),
    path.join(ROOT, 'src/primitives/code-block.js'),
  ];
  for (const file of files) {
    const src = await fs.readFile(file, 'utf8');
    assert.equal(/\bMath\.random\b/.test(src), false, `${file} must not use Math.random`);
    assert.equal(/\bDate\.now\b/.test(src), false, `${file} must not use Date.now`);
    assert.equal(/georgia/i.test(src), false, `${file} must not reference Georgia`);
    assert.equal(/foreignObject/i.test(src), false, `${file} must not use foreignObject`);
    assert.equal(/['"]node:/.test(src), false, `${file} must not import node:*`);
  }
});
