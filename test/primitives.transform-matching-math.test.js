import test from 'node:test';
import assert from 'node:assert/strict';

import katex from '../assets/katex/katex.mjs';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import {
  autoInstrumentLatex,
  matchMathTokens,
  TransformMatchingMath,
  MathDerivation,
} from '../src/primitives/transform-matching-math.js';

function createMockMathDom() {
  const prevDoc = globalThis.document;
  const fakeHead = { children: [], appendChild(el) { this.children.push(el); } };
  const fakeLayer = {
    id: 'fm-math-layer',
    children: [],
    appendChild(el) {
      el.parentNode = this;
      const mark = (n) => {
        n.isConnected = true;
        for (const c of n.children || []) mark(c);
      };
      mark(el);
      if (!this.children.includes(el)) this.children.push(el);
      return el;
    },
  };
  const byId = new Map();

  function parseTranslate(tr) {
    const m = String(tr || '').match(/translate\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px\s*\)/);
    return m ? { dx: Number(m[1]), dy: Number(m[2]) } : { dx: 0, dy: 0 };
  }

  function makeEl(tag) {
    let idVal = '';
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      _innerHTML: '',
      attributes: {},
      dataset: {},
      style: {},
      children: [],
      parentNode: null,
      isConnected: false,
      offsetWidth: 260,
      offsetHeight: 64,
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(val) {
        this._innerHTML = String(val ?? '');
      },
      appendChild(c) {
        c.parentNode = this;
        const mark = (n, v) => {
          n.isConnected = v;
          for (const ch of n.children || []) mark(ch, v);
        };
        mark(c, this.isConnected);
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
        const cls = String(this.className || '');
        if (cls.split(/\s+/).includes('fm-math-node') && !cls.includes('fm-tmath-node') && !cls.includes('fm-derivation-node')) {
          return { left: 100, top: 100, width: this.offsetWidth, height: this.offsetHeight };
        }
        const part = this.attributes?.['data-part'] || this.id || '';
        const idxMatch = part.match(/(\d+)/);
        const idx = idxMatch ? Number(idxMatch[1]) : 0;
        const baseX = 110 + idx * 24;
        const { dx, dy } = parseTranslate(this.style.transform);
        return { left: baseX + dx, top: 112 + dy, width: 22, height: 28 };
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

  // Minimal mock katex.render populating [data-part] spans inside container
  const mockKatex = {
    __renderToHTMLTree: katex.__renderToHTMLTree.bind(katex),
    render(preparedLatex, container) {
      container.children = [];
      const re = /\\htmlData\{part=([^}]+)\}\{((?:[^{}]|\{[^{}]*\})*)\}/g;
      let m;
      while ((m = re.exec(preparedLatex)) !== null) {
        const span = makeEl('span');
        span.setAttribute('data-part', m[1]);
        span.textContent = m[2];
        container.appendChild(span);
      }
    },
  };

  globalThis.document = {
    head: fakeHead,
    fonts: { status: 'loaded', ready: Promise.resolve() },
    getElementById(id) { return id === 'fm-math-layer' ? fakeLayer : byId.get(id) || null; },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? ''), parentNode: null }; },
    createElementNS(_ns, tag) { return makeEl(tag); },
    createElement(tag) { return makeEl(tag); },
  };

  return {
    fakeLayer,
    mockKatex,
    restore() {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    },
  };
}

test('autoInstrumentLatex safely wraps leaf tokens without breaking KaTeX syntax and preserves explicit tags', () => {
  assert.throws(() => autoInstrumentLatex(123), TypeError);
  assert.equal(autoInstrumentLatex(''), '');

  // Explicit tags are preserved untouched
  const tagged = '\\htmlData{part=lhs}{x} + {{ y }}';
  assert.equal(autoInstrumentLatex(tagged, 'eq'), tagged);

  const formulas = [
    '\\frac{(x+h)^2 - x^2}{h}',
    '\\frac{2xh + h^2}{h}',
    '2x + h',
    '2x',
    '\\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h} \\;\\leftrightarrow\\; \\nabla \\times \\vec{F}',
    "f'(x) \\;=\\; \\frac{f(x+h)-f(x-h)}{2h} + \\mathcal{O}(h^2)",
    '\\sqrt[3]{x+1} + \\left( \\frac{a}{b} \\right)^2',
    '\\begin{cases} x & y \\\\ 1 & 2 \\end{cases}',
    '\\begin{array}{cc} a & b \\\\ \\hline c & d \\end{array}',
    '\\substack{i=0 \\\\ i \\neq j}',
    '\\htmlStyle{color:red}{x+1} + \\href{https://example.com}{y}',
    '\\rule{2em}{1em} + \\raisebox{2pt}{z+1}',
    '\\operatorname*{argmax}_{x \\in S} f(x)',
  ];

  for (const f of formulas) {
    const inst = autoInstrumentLatex(f, 'test');
    if (f !== '\\rule{2em}{1em}') {
      assert.ok(inst.includes('\\htmlData{part='), `Expected auto tokens in ${inst}`);
    }
    const tree = katex.__renderToHTMLTree(inst, {
      displayMode: true,
      trust: true,
      strict: false,
      throwOnError: true,
    });
    assert.ok(tree, `KaTeX must parse instrumented formula: ${f}`);
  }

  // \operatorname* with subscript must retain KaTeX op-limits class (subscripts stay underneath)
  const argmaxTree = katex.__renderToHTMLTree(autoInstrumentLatex('\\operatorname*{argmax}_{x \\in S} f(x)', 'op'), {
    displayMode: true,
    trust: true,
    strict: false,
    throwOnError: true,
  });
  assert.ok(argmaxTree.toMarkup().includes('op-limits'), '\\operatorname*_{...} must preserve op-limits');
});

test('TransformMatchingMath auto-tokenizes untagged LaTeX strings and matches tokens via matchMathTokens()', () => {
  const tmFrac = new TransformMatchingMath({
    source: '\\frac{(x+h)^2 - x^2}{h}',
    target: '\\frac{2xh + h^2}{h}',
  });
  const planFrac = matchMathTokens(tmFrac._sourceExpr, tmFrac._targetExpr);
  assert.ok(planFrac.matched.length >= 4, `Expected >= 4 matched tokens, got ${planFrac.matched.length}`);
  assert.ok(planFrac.exit.length >= 1);

  const tmSimple = new TransformMatchingMath({
    source: '2x + h',
    target: '2x',
  });
  const planSimple = matchMathTokens(tmSimple._sourceExpr, tmSimple._targetExpr);
  assert.equal(planSimple.matched.length, 2);
  assert.equal(planSimple.exit.length, 2); // '+' and 'h'
  assert.equal(planSimple.enter.length, 0);

  // Showcase Zone 1 & Zone 5 untagged formulas yield >= 6 matched tokens
  const z1 = new TransformMatchingMath({
    source: '\\frac{(x+h)^2 - x^2}{h} \\longrightarrow \\frac{0}{0}',
    target: '\\frac{2xh + h^2}{h} = 2x + h \\longrightarrow 2x',
  });
  assert.ok(z1._getMatchPlan().matched.length >= 6);

  const z5 = new TransformMatchingMath({
    source: '\\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h} \\;\\leftrightarrow\\; \\nabla \\times \\vec{F}',
    target: "f'(x) \\;=\\; \\frac{f(x+h)-f(x-h)}{2h} + \\mathcal{O}(h^2)",
  });
  assert.ok(z5._getMatchPlan().matched.length >= 6);

  // autoTokenize: false opts out cleanly
  const tmOptOut = new TransformMatchingMath({
    source: '2x + h',
    target: '2x',
    autoTokenize: false,
  });
  assert.equal(tmOptOut._sourceExpr.getPartIds().length, 0);
  assert.equal(tmOptOut._targetExpr.getPartIds().length, 0);
  assert.equal(tmOptOut._getMatchPlan().matched.length, 0);
});

test('TransformMatchingMath eliminates 0.75 mid-flight opacity dip on matched tokens and preserves seek invariance', () => {
  const mock = createMockMathDom();
  try {
    const stage = new Stage({ mathLayer: mock.fakeLayer, grainOpacity: 0 });
    const tm = new TransformMatchingMath({
      id: 'no_dip',
      source: '2x + h',
      target: '2x',
      katex: mock.mockKatex,
      progress: 0,
    });
    stage.add(tm);

    const plan = tm._getMatchPlan();
    assert.equal(plan.matched.length, 2);
    assert.equal(plan.exit.length, 2);

    // Check p = 0.25, 0.5, 0.75
    for (const p of [0.25, 0.5, 0.75]) {
      tm.progress = p;
      tm.getDomElement();
      assert.equal(tm._sourceHost.style.opacity, '1');
      assert.equal(tm._targetHost.style.opacity, '1');

      for (const pair of plan.matched) {
        const sOp = Number(tm._sourceExpr._partElements.get(pair.srcId).style.opacity);
        const dOp = Number(tm._targetExpr._partElements.get(pair.dstId).style.opacity);
        assert.equal(sOp + dOp, 1, `Identical token opacity sum must be strictly 1.000 at p=${p}`);
        assert.ok(sOp === 0 || sOp === 1);
        assert.ok(dOp === 0 || dOp === 1);
      }

      for (const ex of plan.exit) {
        const exOp = Number(tm._sourceExpr._partElements.get(ex.srcId).style.opacity);
        assert.ok(Math.abs(exOp - (1 - p)) < 1e-9);
      }
    }

    // Mismatched pair with transformMismatches: true uses boosted trig crossfade (>= 0.967 combined peak)
    const tmMismatch = new TransformMatchingMath({
      id: 'mismatch_boost',
      source: '{{ a }}',
      target: '{{ b }}',
      transformMismatches: true,
      katex: mock.mockKatex,
      progress: 0.5,
    });
    tmMismatch.getDomElement();
    const mmPlan = tmMismatch._getMatchPlan();
    const sOp = Number(tmMismatch._sourceExpr._partElements.get(mmPlan.matched[0].srcId).style.opacity);
    const dOp = Number(tmMismatch._targetExpr._partElements.get(mmPlan.matched[0].dstId).style.opacity);
    const combinedApprox = 1 - (1 - sOp) * (1 - dOp);
    assert.ok(combinedApprox >= 0.96, `Expected boosted combined peak >= 0.96, got ${combinedApprox}`);

    // Seek invariance check: 0.5 -> 1.0 -> 0.0 -> 0.5
    tm.progress = 0.5;
    tm.getDomElement();
    const bA = tm.getLocalBounds();
    const opA = tm._sourceExpr._partElements.get(plan.matched[0].srcId).style.opacity;

    tm.progress = 1.0;
    tm.getDomElement();
    tm.progress = 0.0;
    tm.getDomElement();

    tm.progress = 0.5;
    tm.getDomElement();
    const bB = tm.getLocalBounds();
    const opB = tm._sourceExpr._partElements.get(plan.matched[0].srcId).style.opacity;

    assert.deepEqual(bA, bB);
    assert.equal(opA, opB);
    assert.ok(tm.getAnalyticalBounds().width > 0);
  } finally {
    mock.restore();
  }
});

test('MathDerivation validates inputs, schedules multi-step transitions, mounts unified DOM, and is seek-invariant', () => {
  assert.throws(() => new MathDerivation({}), TypeError);
  assert.throws(() => new MathDerivation({ steps: [] }), TypeError);
  assert.throws(() => new MathDerivation({ steps: [123] }), TypeError);
  assert.throws(() => new MathDerivation({ steps: ['x'], pathArc: NaN }), RangeError);
  assert.throws(() => new MathDerivation({ steps: ['x'], progress: NaN }), RangeError);

  const steps = [
    '\\frac{(x+h)^2 - x^2}{h}',
    { latex: '\\frac{2xh + h^2}{h}', morphDurationSec: 0.8, pauseSec: 0.2 },
    '2x + h',
    '2x',
  ];

  const deriv = new MathDerivation({
    id: 'deriv_test',
    steps,
    fontSize: 40,
    color: PALETTE.inkPure,
  });

  assert.equal(deriv.getStepCount(), 4);
  assert.throws(() => deriv.schedule(null), TypeError);

  const tl = new Timeline({ fps: 60 });
  const stage = new Stage({ grainOpacity: 0 });
  const ret = deriv.schedule(tl, { stage, stepDuration: 0.8, holdDuration: 0.2, ease: 'linear' });
  assert.equal(ret, tl);
  assert.equal(stage.root.children.length, 1);
  assert.equal(stage.root.children[0], deriv);
  assert.ok(tl.sfxEvents.length === 3);

  tl.bake();

  // Seek 0 -> end -> mid -> end
  tl.evaluateFrame(0);
  const p0 = deriv.getStepProgress();
  assert.equal(p0.stepIndex, 0);
  assert.equal(p0.localProgress, 0);
  const a0 = deriv.getAnalyticalBounds();
  assert.ok(a0.width > 0 && a0.height > 0);

  // Mid of step 1->2 (total progress = 0.5)
  deriv.stepIndex = 1.5;
  const pMid = deriv.getStepProgress();
  assert.equal(pMid.transitionIndex, 1);
  assert.ok(Math.abs(pMid.localProgress - 0.5) < 1e-9);
  assert.ok(Math.abs(deriv.progress - 0.5) < 1e-9);

  // Seek end frame
  const endFrame = Math.round(tl.cursor * 60);
  tl.evaluateFrame(endFrame);
  const pEndA = deriv.getStepProgress();
  const bEndA = deriv.getLocalBounds();
  assert.equal(pEndA.stepIndex, 3);
  assert.equal(pEndA.localProgress, 1);

  // Seek backward then forward to endFrame
  tl.evaluateFrame(30);
  const p30A = deriv.getStepProgress();
  const b30A = deriv.getLocalBounds();

  tl.evaluateFrame(endFrame);
  assert.deepEqual(deriv.getStepProgress(), pEndA);
  assert.deepEqual(deriv.getLocalBounds(), bEndA);

  tl.evaluateFrame(30);
  assert.deepEqual(deriv.getStepProgress(), p30A);
  assert.deepEqual(deriv.getLocalBounds(), b30A);

  // Mock DOM containment check
  const mock = createMockMathDom();
  try {
    const domStage = new Stage({ mathLayer: mock.fakeLayer, grainOpacity: 0 });
    const domDeriv = new MathDerivation({
      id: 'dom_deriv',
      steps: ['2x + h', '2x', 'x'],
      katex: mock.mockKatex,
    });
    domStage.add(domDeriv);
    domDeriv.progress = 0.25;
    const domEl = domDeriv.getDomElement();
    assert.ok(domEl.className.includes('fm-math-node'));
    assert.ok(domEl.className.includes('fm-derivation-node'));
    assert.equal(domEl.children.length, 2);
    assert.equal(domEl.children[0].style.visibility, 'visible');
    assert.equal(domEl.children[1].style.visibility, 'hidden');

    domDeriv.progress = 0.75;
    domDeriv.getDomElement();
    assert.equal(domEl.children[0].style.visibility, 'hidden');
    assert.equal(domEl.children[1].style.visibility, 'visible');
  } finally {
    mock.restore();
  }

  // Explicit { at, advance: true } advances timeline.cursor per Timeline.to convention
  const advDeriv = new MathDerivation({ steps: ['a', 'b'] });
  const advTl = new Timeline({ fps: 60 });
  advDeriv.schedule(advTl, { at: 1.0, stepDuration: 0.75, advance: true });
  assert.ok(Math.abs(advTl.cursor - 1.75) < 1e-9);
});

test('TransformMatchingMath fades untagged KaTeX structural elements (.frac-line, .mop) during 0 < p < 1 and clears at 0/1', () => {
  const mock = createMockMathDom();
  try {
    let fracLineSrc = null;
    let fracLineDst = null;
    const structuralKatex = {
      __renderToHTMLTree: katex.__renderToHTMLTree.bind(katex),
      render(preparedLatex, container) {
        container.children = [];
        const kHtml = globalThis.document.createElement('span');
        kHtml.className = 'katex-html';
        const fracLine = globalThis.document.createElement('span');
        fracLine.className = 'frac-line';
        kHtml.appendChild(fracLine);
        if (preparedLatex.includes('auto_0') && !fracLineSrc) fracLineSrc = fracLine;
        else fracLineDst = fracLine;
        const re = /\\htmlData\{part=([^}]+)\}\{((?:[^{}]|\{[^{}]*\})*)\}/g;
        let m;
        while ((m = re.exec(preparedLatex)) !== null) {
          const span = globalThis.document.createElement('span');
          span.setAttribute('data-part', m[1]);
          span.textContent = m[2];
          kHtml.appendChild(span);
        }
        container.appendChild(kHtml);
      },
    };

    const tm = new TransformMatchingMath({
      id: 'frac_struct',
      source: '\\frac{a}{b}',
      target: '\\frac{a}{c}',
      katex: structuralKatex,
      progress: 0.25,
    });
    tm.getDomElement();
    assert.equal(fracLineSrc.style.opacity, '0.75');
    assert.equal(fracLineDst.style.opacity, '0.25');

    tm.progress = 1;
    tm.getDomElement();
    assert.equal(fracLineSrc.style.opacity, '');
    assert.equal(fracLineDst.style.opacity, '');
  } finally {
    mock.restore();
  }
});

test('TransformMatchingMath preserves MathExpr substringsToIsolate, per-expression color, and synthetic iso_* text matching', () => {
  const src = new MathExpr({
    latex: 'T(\\vec{v}) = A\\vec{v}',
    color: '#FFFFFF',
    substringsToIsolate: ['A', '\\vec{v}', '='],
  });
  const dst = new MathExpr({
    latex: '\\det(A) = ad - bc',
    color: '#EAB308',
    substringsToIsolate: ['A', '='],
  });
  const tm = new TransformMatchingMath({
    source: src,
    target: dst,
    keyMap: { A: 'A', '=': '=' },
  });
  assert.equal(tm._sourceExpr.color, '#FFFFFF');
  assert.equal(tm._targetExpr.color, '#EAB308');
  assert.ok(tm._sourceExpr.getPartIds().length >= 3);
  assert.ok(tm._targetExpr.getPartIds().length >= 2);
  const plan = tm._getMatchPlan();
  assert.equal(plan.matched.length, 2, 'Expected both A and = to match via keyMap');

  // Without keyMap, synthetic iso_1 (\vec{v}) must NOT falsely match iso_1 (=) by positional ID
  const tmNoKey = new TransformMatchingMath({ source: src, target: dst });
  const noKeyPlan = tmNoKey._getMatchPlan();
  assert.equal(noKeyPlan.matched.length, 1);
  assert.equal(noKeyPlan.matched[0].srcId, 'iso_0');
  assert.equal(noKeyPlan.matched[0].dstId, 'iso_0');
});

test('TransformMatchingMath forwards partColors (partColors-only & setColorByTex) and invalidates _getMatchPlan cache on part/macro mutations', () => {
  // Finding #1: partColors-only MathExpr (no substringsToIsolate) retains colors + isolated parts
  const srcPartColors = new MathExpr({
    latex: 'x + y',
    partColors: { x: '#EAB308' },
  });
  const dstSetColor = new MathExpr({ latex: 'y + x' });
  dstSetColor.setColorByTex('x', '#60A5FA');

  const tm = new TransformMatchingMath({
    source: srcPartColors,
    target: dstSetColor,
    keyMap: { x: 'x' },
  });
  assert.deepEqual(tm._sourceExpr.partColors, { x: '#EAB308' });
  assert.deepEqual(tm._targetExpr.partColors, { x: '#60A5FA' });
  assert.ok(tm._sourceExpr.getPartIds().length >= 1, 'Expected partColors-only source to retain isolated parts');
  assert.ok(tm._targetExpr.getPartIds().length >= 1, 'Expected setColorByTex target to retain isolated parts');
  assert.equal(tm._getMatchPlan().matched.length, 1, 'Expected x to match across partColors-only & setColorByTex exprs');

  // Shallow-clone isolation: mutating original input.partColors must not mutate internal expression
  srcPartColors.partColors.x = '#F87171';
  assert.equal(tm._sourceExpr.partColors.x, '#EAB308');

  // Verify DOM applies forwarded partColors
  const mock = createMockMathDom();
  try {
    const domTm = new TransformMatchingMath({
      id: 'dom_part_colors',
      source: new MathExpr({ latex: 'a + b', partColors: { a: '#EAB308' }, katex: mock.mockKatex }),
      target: new MathExpr({ latex: 'b + a', partColors: { a: '#60A5FA' }, katex: mock.mockKatex }),
      katex: mock.mockKatex,
      progress: 0,
    });
    domTm.getDomElement();
    const srcSpanA = domTm._sourceExpr._partElements.get('iso_0');
    assert.ok(srcSpanA, 'Expected isolated span for partColors-only token');
    assert.equal(srcSpanA.style.color, '#EAB308');
  } finally {
    mock.restore();
  }

  // Finding #2: _getMatchPlan() cache invalidates on partColors, partStyles, parts, and macros mutations
  const cacheTm = new TransformMatchingMath({
    source: new MathExpr({ latex: '\\foo + b', substringsToIsolate: ['\\foo'], macros: { '\\foo': 'x' } }),
    target: new MathExpr({ latex: '\\foo + c', substringsToIsolate: ['\\foo'], macros: { '\\foo': 'x' } }),
  });
  const planInitial = cacheTm._getMatchPlan();
  assert.equal(planInitial.matched.length, 1, 'Expected \\foo to match \\foo');

  // Mutating macros invalidates cache and recomputes fresh srcPart metrics
  cacheTm._sourceExpr.macros = { '\\foo': 'xxxxx' };
  const planAfterMacro = cacheTm._getMatchPlan();
  assert.notEqual(planAfterMacro, planInitial, 'Expected macro mutation to invalidate _getMatchPlan cache');
  assert.ok(
    planAfterMacro.matched[0].srcPart.localBounds.width > planInitial.matched[0].srcPart.localBounds.width,
    'Expected recomputed srcPart width to reflect updated macro expansion',
  );

  // Mutating partColors on internal expr auto-isolates new part 'b' -> invalidates cache
  cacheTm._sourceExpr.partColors = { b: '#EAB308' };
  cacheTm._targetExpr.partStyles = { c: { color: '#60A5FA' } };
  const planAfterPartColorStyle = cacheTm._getMatchPlan();
  assert.ok(cacheTm._sourceExpr.getPartIds().length >= 2, 'Expected partColors mutation to prepare new isolated part');
  assert.ok(cacheTm._targetExpr.getPartIds().length >= 2, 'Expected partStyles mutation to prepare new isolated part');
  assert.notEqual(planAfterPartColorStyle, planAfterMacro);

  // Mutating parts on internal expr adds explicit named part -> invalidates cache and matches by ID
  const partsTm = new TransformMatchingMath({
    source: new MathExpr({ latex: 'u + v', substringsToIsolate: ['u'] }),
    target: new MathExpr({ latex: 'w + v', substringsToIsolate: ['w'] }),
  });
  assert.equal(partsTm._getMatchPlan().matched.length, 0);
  partsTm._sourceExpr.parts = { shared_v: 'v' };
  partsTm._targetExpr.parts = { shared_v: 'v' };
  const planAfterParts = partsTm._getMatchPlan();
  assert.equal(planAfterParts.matched.length, 1);
  assert.equal(planAfterParts.matched[0].srcId, 'shared_v');
  assert.equal(planAfterParts.matched[0].dstId, 'shared_v');

  // Pipe delimiter in LaTeX must never cause _getMatchPlan() cache-key collision
  const pipeTm = new TransformMatchingMath({
    source: new MathExpr({ latex: '\\htmlData{part=p1}{x}|' }),
    target: new MathExpr({ latex: '\\htmlData{part=p2}{y}' }),
    autoTokenize: false,
  });
  const planPipe1 = pipeTm._getMatchPlan();
  const keyPipe1 = pipeTm._matchCacheKey;
  pipeTm._sourceExpr.latex = '\\htmlData{part=p1}{x}';
  pipeTm._targetExpr.latex = '|\\htmlData{part=p2}{y}';
  const planPipe2 = pipeTm._getMatchPlan();
  assert.notEqual(pipeTm._matchCacheKey, keyPipe1, 'Expected JSON cache key to avoid "|" delimiter collision');
  assert.notEqual(planPipe2, planPipe1);
});

test('TransformMatchingMath suspends partStyles transforms during unstyled measurement and composes scale/opacity/offset smoothly across p = 0 -> 0.5 -> 1', () => {
  const mock = createMockMathDom();
  try {
    // Wrap createElement so part spans' getBoundingClientRect reflects applied CSS scale() too
    const origCreateElement = globalThis.document.createElement.bind(globalThis.document);
    globalThis.document.createElement = (tag) => {
      const el = origCreateElement(tag);
      const origRect = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => {
        const base = origRect();
        const cls = String(el.className || '');
        if (cls.split(/\s+/).includes('fm-math-node')) return base;
        const scMatch = String(el.style.transform || '').match(/scale\(\s*([-\d.]+)(?:\s*,\s*([-\d.]+))?\s*\)/);
        if (!scMatch) return base;
        const sx = Number(scMatch[1]);
        const sy = scMatch[2] !== undefined ? Number(scMatch[2]) : sx;
        return {
          left: base.left,
          top: base.top,
          width: base.width * sx,
          height: base.height * sy,
        };
      };
      return el;
    };

    const parseTransform = (tr) => {
      const tM = String(tr || '').match(/translate\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px\s*\)/);
      const sM = String(tr || '').match(/scale\(\s*([-\d.]+)(?:\s*,\s*([-\d.]+))?\s*\)/);
      return {
        dx: tM ? Number(tM[1]) : 0,
        dy: tM ? Number(tM[2]) : 0,
        sx: sM ? Number(sM[1]) : 1,
        sy: sM ? Number(sM[2] ?? sM[1]) : 1,
      };
    };

    const tm = new TransformMatchingMath({
      id: 'styled_morph',
      source: new MathExpr({
        latex: 'x + y',
        substringsToIsolate: ['x', 'y'],
        partStyles: {
          x: { color: '#EAB308', scale: 1.5, opacity: 0.6, offsetX: 10, offsetY: -4 },
          y: { scale: 1.2, opacity: 0.8, offsetX: 4, offsetY: 2 },
        },
        katex: mock.mockKatex,
      }),
      target: new MathExpr({
        latex: 'x + z',
        substringsToIsolate: ['x', 'z'],
        partStyles: {
          x: { color: '#60A5FA', scale: 1.1, opacity: 1.0, offsetX: 2, offsetY: 4 },
          z: { scale: 1.3, opacity: 0.9, offsetX: -6, offsetY: 3 },
        },
        katex: mock.mockKatex,
      }),
      katex: mock.mockKatex,
      progress: 0,
    });
    const stage = new Stage({ mathLayer: mock.fakeLayer, grainOpacity: 0 });
    stage.add(tm);

    // p = 0: source part styles applied directly
    tm.progress = 0;
    tm.getDomElement();
    const srcX = tm._sourceExpr._partElements.get('iso_0');
    const srcY = tm._sourceExpr._partElements.get('iso_1');
    const dstX = tm._targetExpr._partElements.get('iso_0');
    const dstZ = tm._targetExpr._partElements.get('iso_1');
    assert.equal(srcX.style.color, '#EAB308');
    assert.deepEqual(parseTransform(srcX.style.transform), { dx: 10, dy: -4, sx: 1.5, sy: 1.5 });
    assert.equal(Number(srcX.style.opacity), 0.6);

    // Calling getLocalBounds() must not corrupt or mutate live DOM styles
    const bAt0 = tm.getLocalBounds();
    assert.ok(bAt0.width > 0 && bAt0.height > 0);
    assert.deepEqual(parseTransform(srcX.style.transform), { dx: 10, dy: -4, sx: 1.5, sy: 1.5 });
    assert.equal(Number(srcX.style.opacity), 0.6);

    // p = 0.001: continuous handoff from p = 0 (zero scale/opacity/offset jump!)
    tm.progress = 0.001;
    tm.getDomElement();
    const tr001 = parseTransform(srcX.style.transform);
    assert.equal(srcX.style.color, '#EAB308', 'Color must remain applied while transforms are suspended');
    assert.ok(Math.abs(tr001.sx - 1.5) < 0.01, `Expected smooth scale near 1.5 at p=0.001, got ${tr001.sx}`);
    assert.ok(Math.abs(tr001.dx - 10) < 0.05, `Expected smooth dx near 10 at p=0.001, got ${tr001.dx}`);
    assert.ok(Math.abs(tr001.dy - (-4)) < 0.05, `Expected smooth dy near -4 at p=0.001, got ${tr001.dy}`);
    assert.ok(Math.abs(Number(srcX.style.opacity) - 0.6) < 0.01, `Expected smooth opacity near 0.6 at p=0.001, got ${srcX.style.opacity}`);
    // Exiting part y starts from scale 1.2, offset (4, 2), opacity ~0.8
    const trY001 = parseTransform(srcY.style.transform);
    assert.ok(Math.abs(trY001.sx - 1.2) < 0.01, `Expected exit scale near 1.2 at p=0.001, got ${trY001.sx}`);
    assert.ok(Math.abs(trY001.dx - 4) < 0.01 && Math.abs(trY001.dy - 2) < 0.01);
    assert.ok(Math.abs(Number(srcY.style.opacity) - 0.8) < 0.01);

    // p = 0.5: midpoint interpolation (scale = lerp(1.5, 1.1, 0.5) = 1.3, opacity = lerp(0.6, 1.0, 0.5) = 0.8)
    tm.progress = 0.5;
    tm.getDomElement();
    const trMidDst = parseTransform(dstX.style.transform);
    assert.ok(Math.abs(trMidDst.sx - 1.3) < 0.01, `Expected midpoint scale 1.3, got ${trMidDst.sx}`);
    assert.ok(Math.abs(Number(dstX.style.opacity) - 0.8) < 0.01, `Expected midpoint opacity 0.8, got ${dstX.style.opacity}`);
    // Calling getLocalBounds() mid-morph must NEVER clobber live mid-morph span transforms/opacities
    const liveMidSnap = [srcX, srcY, dstX, dstZ].map((el) => ({
      tr: el.style.transform,
      op: el.style.opacity,
    }));
    // Unstyled measurement prevented double-scaling: width must be bounded by single-scaled part (~22 * 1.3 = 28.6), never 1.5^2
    const bMid = tm.getLocalBounds();
    assert.ok(bMid.width > 0 && bMid.width < 120, `Expected non-inflated mid bounds, got ${bMid.width}`);
    assert.deepEqual(
      [srcX, srcY, dstX, dstZ].map((el) => ({ tr: el.style.transform, op: el.style.opacity })),
      liveMidSnap,
      'getLocalBounds() at p = 0.5 must preserve all live mid-morph span transforms and opacities',
    );

    // p = 0.999 -> p = 1: continuous handoff to target partStyles
    tm.progress = 0.999;
    tm.getDomElement();
    const tr999 = parseTransform(dstX.style.transform);
    assert.ok(Math.abs(tr999.sx - 1.1) < 0.01, `Expected smooth scale near 1.1 at p=0.999, got ${tr999.sx}`);
    assert.ok(Math.abs(tr999.dx - 2) < 0.05 && Math.abs(tr999.dy - 4) < 0.05);
    assert.ok(Math.abs(Number(dstX.style.opacity) - 1.0) < 0.01);
    const trZ999 = parseTransform(dstZ.style.transform);
    assert.ok(Math.abs(trZ999.sx - 1.3) < 0.01);
    assert.ok(Math.abs(trZ999.dx - (-6)) < 0.01 && Math.abs(trZ999.dy - 3) < 0.01);
    assert.ok(Math.abs(Number(dstZ.style.opacity) - 0.9) < 0.01);

    tm.progress = 1;
    tm.getDomElement();
    assert.deepEqual(parseTransform(dstX.style.transform), { dx: 2, dy: 4, sx: 1.1, sy: 1.1 });
    assert.equal(Number(dstX.style.opacity), 1);
  } finally {
    mock.restore();
  }
});

test('MathDerivation preserves per-step MathExpr colors when opts.color is omitted and overrides when explicit', () => {
  const step0 = new MathExpr({ latex: 'a + b', color: '#FFFFFF' });
  const step1 = new MathExpr({ latex: 'b + a', color: '#EAB308' });
  const step2 = new MathExpr({ latex: 'c', color: '#60A5FA' });

  // Omitting opts.color preserves distinct per-step MathExpr colors
  const deriv = new MathDerivation({ steps: [step0, step1, step2] });
  assert.equal(deriv._transitions[0]._sourceExpr.color, '#FFFFFF');
  assert.equal(deriv._transitions[0]._targetExpr.color, '#EAB308');
  assert.equal(deriv._transitions[1]._sourceExpr.color, '#EAB308');
  assert.equal(deriv._transitions[1]._targetExpr.color, '#60A5FA');

  // Single-step MathDerivation also preserves MathExpr color when opts.color is omitted
  const singleDeriv = new MathDerivation({ steps: [step1] });
  assert.equal(singleDeriv._transitions[0]._sourceExpr.color, '#EAB308');
  assert.equal(singleDeriv._transitions[0]._targetExpr.color, '#EAB308');

  // Explicit opts.color overrides all step transitions
  const overrideDeriv = new MathDerivation({ steps: [step0, step1], color: '#14B8A6' });
  assert.equal(overrideDeriv._transitions[0]._sourceExpr.color, '#14B8A6');
  assert.equal(overrideDeriv._transitions[0]._targetExpr.color, '#14B8A6');
});
