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
