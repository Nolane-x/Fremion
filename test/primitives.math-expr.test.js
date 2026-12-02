import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import katex from '../assets/katex/katex.mjs';
import { MathExpr, instrumentLatex } from '../src/primitives/math-expr.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { RenderGate, Composition } from '../src/core/composition.js';
import { PALETTE } from '../src/core/palette.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { withPage } from './e2e/lib/cdp-browser.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    strokeRect() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    rect() {},
    clip() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createPattern() { return null; },
  };
  return { ctx, ops };
}

test('MathExpr normalizes NFD Vietnamese in \\text{} before KaTeX parsing and honors throwOnError policy', () => {
  const nfd = '\\text{Tie\u0302\u0301ng Vie\u0323\u0302t: Đa\u0323o ha\u0300m} = \\frac{0}{0}';
  // Raw NFD with \u0323 throws in KaTeX directly
  assert.throws(() => katex.__renderToHTMLTree(nfd, { displayMode: true, trust: true, strict: false }));

  // MathExpr normalizes to NFC before KaTeX, so it succeeds cleanly
  const expr = new MathExpr({ latex: nfd });
  assert.equal(expr.latex, nfd.normalize('NFC'));
  const lb = expr.getLocalBounds();
  assert.ok(lb.width > 50 && lb.height > 20);
  assert.ok(Math.abs(lb.x + lb.width * 0.5) < 1e-9);
  assert.ok(Math.abs(lb.y + lb.height * 0.5) < 1e-9);

  // Invalid LaTeX throws when throwOnError: true, degrades cleanly when false
  assert.throws(() => new MathExpr({ latex: '\\unknownCommandXYZ', throwOnError: true }));
  const safeErr = new MathExpr({ latex: '\\unknownCommandXYZ', throwOnError: false });
  assert.ok(safeErr.getLocalBounds().width > 0);
});

test('instrumentLatex and MathExpr.getPart support \\htmlId, \\htmlData, balanced {{ ... }}, and opts.parts', () => {
  // Balanced {{ ... }} must NOT break \frac{a}{b} or a^{2}
  const inst = instrumentLatex('\\frac{a}{b} + {{ {x} + {y} }} = {{ z^{2} }}', 'm1');
  assert.ok(inst.prepared.includes('\\frac{a}{b}'));
  assert.ok(inst.prepared.includes('\\htmlData{part=fm_g0}{ {x} + {y} }'));
  assert.ok(inst.prepared.includes('\\htmlData{part=fm_g1}{ z^{2} }'));
  assert.ok(inst.orderedParts.includes('fm_g0'));
  assert.ok(inst.orderedParts.includes('fm_g1'));

  const expr = new MathExpr({
    id: 'm1',
    latex: '\\htmlId{fm_tok_m1_num}{x^2} + \\htmlData{part=rhs}{y^2} = {{ z^2 }}',
    fontSize: 48,
  });

  const pNum = expr.getPart('num');
  const pNumFull = expr.getPart('fm_tok_m1_num');
  const pRhs = expr.getPart('rhs');
  const pGroup = expr.getPart('fm_g0');
  const pByIdx = expr.getPart('2') ?? expr.getPart('0'); // {{ z^2 }} is fm_g0 (idx 0)
  const pMissing = expr.getPart('does_not_exist');

  assert.ok(pNum && pNumFull && pRhs && pGroup && pByIdx);
  assert.equal(pMissing, null);
  assert.deepEqual(pNum.localBounds, pNumFull.localBounds);

  // Left-to-right ordering of parts in Node fallback
  assert.ok(pNum.localBounds.x < pRhs.localBounds.x);
  assert.ok(pRhs.localBounds.x < pGroup.localBounds.x);

  // Contained inside overall getLocalBounds
  const lb = expr.getLocalBounds();
  for (const p of [pNum, pRhs, pGroup]) {
    assert.ok(p.localBounds.x >= lb.x - 1e-6);
    assert.ok(p.localBounds.x + p.localBounds.width <= lb.x + lb.width + 1e-6);
  }

  // opts.parts auto-wrapping
  const autoExpr = new MathExpr({
    latex: 'E = m c^2',
    parts: { energy: 'E', mass: 'm' },
  });
  assert.ok(autoExpr.getPart('energy'));
  assert.ok(autoExpr.getPart('mass'));
  assert.ok(autoExpr.getPart('energy').localBounds.x < autoExpr.getPart('mass').localBounds.x);
});

test('MathExpr conforms to M2 Node affine transforms, Stage._syncMathLayer clipPath separation, Camera.focusOn, RenderGate, and Timeline seek invariance', async () => {
  // Mock minimal DOM to verify Stage._syncMathLayer + inner _contentElement clipPath isolation
  const prevDoc = globalThis.document;
  const fakeHead = { children: [], appendChild(el) { this.children.push(el); } };
  const fakeLayer = { children: [], appendChild(el) { el.parentNode = this; this.children.push(el); } };
  const byId = new Map();
  const makeMockEl = (tag) => {
    const el = {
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
    };
    return el;
  };
  let fontResolve;
  const fontReadyPromise = new Promise((r) => { fontResolve = r; });
  globalThis.document = {
    head: fakeHead,
    fonts: { status: 'loading', ready: fontReadyPromise },
    getElementById(id) { return id === 'fm-math-layer' ? fakeLayer : byId.get(id) || null; },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text ?? ''), parentNode: null };
    },
    createElementNS(_ns, tag) {
      return this.createElement(tag);
    },
    createElement(tag) {
      const el = makeMockEl(tag);
      const origSetId = Object.getOwnPropertyDescriptor(el, 'id');
      Object.defineProperty(el, 'id', {
        get() { return origSetId.value; },
        set(v) { origSetId.value = v; if (v) byId.set(v, el); },
      });
      return el;
    },
  };

  try {
    const gate = new RenderGate();
    const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0 });
    const group = new Group({ x: 100, y: 0, scale: 2, rotation: Math.PI / 4, clipRect: { x: -100, y: -100, width: 200, height: 200 } });
    const expr = new MathExpr({
      latex: '\\htmlData{part=lhs}{E} = \\htmlData{part=rhs}{mc^2}',
      fontSize: 48,
      rotation: 0.2,
      revealProgress: 0.5,
      renderGate: gate,
    });
    group.add(expr);
    stage.add(group);

    assert.equal(expr.id, 'math_1');
    assert.equal(gate.pendingCount, 1);

    // Resolving fonts clears RenderGate
    globalThis.document.fonts.status = 'loaded';
    fontResolve();
    await gate.waitForReady({ checkFonts: false, checkMedia: false });
    assert.equal(gate.pendingCount, 0);

    const { ctx } = createRecordingCtx();
    stage.renderFrame(ctx, 0);

    // Stage sets transform & group clipPath on outer _domElement, while revealProgress stays on inner _contentElement
    const domEl = expr.getDomElement();
    assert.ok(domEl.style.transform.includes('translate(-50%, -50%)'));
    assert.ok(domEl.style.clipPath.startsWith('polygon('));
    assert.equal(expr._contentElement.style.clipPath, 'inset(0 50.0000% 0 0)');

    // getPart + Camera.focusOn compatibility
    const part = expr.getPart('rhs', stage.camera, 1920, 1080, 0);
    assert.ok(part && part.width > 0 && part.height > 0);
    stage.camera.focusOn(part);
    assert.ok(Math.abs(stage.camera.x - (part.x + part.width * 0.5)) < 1e-6);

    // Timeline non-linear seek determinism
    const tl = new Timeline({ fps: 60 });
    tl.registerRoot(stage.root);
    tl.to(expr, { revealProgress: 1, color: PALETTE.accentAmber }, { duration: 1, ease: 'linear' });
    tl.bake();

    tl.evaluateFrame(0);
    assert.equal(expr.revealProgress, 0.5);
    tl.evaluateFrame(60);
    const f60A = { r: expr.revealProgress, c: expr.color };
    tl.evaluateFrame(15);
    const f15A = { r: expr.revealProgress, c: expr.color };
    tl.evaluateFrame(60);
    const f60B = { r: expr.revealProgress, c: expr.color };
    tl.evaluateFrame(15);
    const f15B = { r: expr.revealProgress, c: expr.color };

    assert.deepEqual(f60A, f60B);
    assert.deepEqual(f15A, f15B);
    assert.equal(f60A.c, PALETTE.accentAmber);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function startStaticServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/__test_math.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <link rel="stylesheet" href="/assets/katex/katex.min.css">
  <style>
    body { margin: 0; background: #060608; overflow: hidden; }
    #stage-wrap { position: relative; width: 1920px; height: 1080px; }
    #fm-stage { position: absolute; left: 0; top: 0; }
    #fm-math-layer { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; pointer-events: none; overflow: hidden; }
  </style>
</head>
<body>
  <div id="stage-wrap">
    <canvas id="fm-stage" width="1920" height="1080"></canvas>
    <div id="fm-math-layer"></div>
  </div>
</body>
</html>`);
        return;
      }
      const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('MathExpr renders Vietnamese KaTeX with accurate DOM getPart() bounds in real Headless Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startStaticServer(ROOT);
  try {
    await withPage(`${srv.baseUrl}/__test_math.html`, async (page) => {
      const res = await page.evaluate(async () => {
        const { Stage } = await import('/src/core/stage.js');
        const { RenderGate } = await import('/src/core/composition.js');
        const { MathExpr } = await import('/src/primitives/math-expr.js');
        const { PALETTE } = await import('/src/core/palette.js');

        const gate = new RenderGate();
        const canvas = document.getElementById('fm-stage');
        const ctx = canvas.getContext('2d');
        const stage = new Stage({ grainOpacity: 0 });
        stage.camera.zoom = 1.5;

        const expr = new MathExpr({
          id: 'eq_main',
          latex: '\\text{Giơ\u0301i ha\u0323n: } \\lim_{x \\to 0} \\htmlId{fm_tok_eq_main_num}{\\frac{\\sin x}{x}} = {{ 1 }}',
          fontSize: 48,
          color: PALETTE.inkPure,
          renderGate: gate,
        });
        stage.add(expr);
        await gate.waitForReady();
        const fontsReadyBeforeRender = {
          katexMain: document.fonts.check('48px "KaTeX_Main"', '123'),
          katexMath: document.fonts.check('italic 48px "KaTeX_Math"', 'x'),
          beVietnamPro: document.fonts.check('48px "Be Vietnam Pro"', 'Giới hạn'),
        };
        stage.renderFrame(ctx, 0);

        const lb = expr.getLocalBounds();
        const kdEl = expr.getDomElement().querySelector('.katex-display');
        const kdMarginTop = kdEl ? getComputedStyle(kdEl).marginTop : null;
        const pNum = expr.getPart('num', stage.camera, 1920, 1080, 0);
        const pOne = expr.getPart('fm_g0', stage.camera, 1920, 1080, 0);

        const numDomRect = pNum?.element?.getBoundingClientRect?.();
        return {
          latex: expr.latex,
          fontsReadyBeforeRender,
          lb,
          kdMarginTop,
          pNumScreen: pNum?.screenBounds,
          pOneScreen: pOne?.screenBounds,
          numDomRect: numDomRect
            ? { x: numDomRect.x, y: numDomRect.y, width: numDomRect.width, height: numDomRect.height }
            : null,
        };
      });

      const shot = await page.screenshot();
      page.assertClean();

      assert.ok(shot.length > 2000, 'Expected non-trivial PNG screenshot');
      assert.equal(res.fontsReadyBeforeRender.katexMain, true, 'KaTeX_Main must be loaded before Frame 0 render');
      assert.equal(res.fontsReadyBeforeRender.katexMath, true, 'KaTeX_Math italic must be loaded before Frame 0 render');
      assert.equal(res.fontsReadyBeforeRender.beVietnamPro, true, 'Be Vietnam Pro must be loaded before Frame 0 render');
      assert.ok(res.latex.includes('Giới hạn:'), 'Expected NFC normalized Vietnamese in KaTeX');
      assert.equal(res.kdMarginTop, '0px', 'Expected .katex-display margin reset to 0px');
      assert.ok(res.lb.width > 100 && res.lb.height > 40);
      assert.ok(res.pNumScreen && res.pOneScreen);
      assert.ok(res.pNumScreen.width > 20 && res.pNumScreen.height > 20);
      assert.ok(res.pNumScreen.x < res.pOneScreen.x, 'Expected left-to-right token screen ordering');

      // Real DOM rect matches screenBounds computed from localBounds * camera(1.5x)
      assert.ok(Math.abs(res.pNumScreen.x - res.numDomRect.x) < 4, `screenBounds.x ${res.pNumScreen.x} vs DOM ${res.numDomRect.x}`);
      assert.ok(Math.abs(res.pNumScreen.width - res.numDomRect.width) < 4, `screenBounds.width ${res.pNumScreen.width} vs DOM ${res.numDomRect.width}`);
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});

test('MathExpr instrumentLatex handles whitespace macro args, safe opts.parts, nested pre-order, and normalized -0 bounds', () => {
  // Whitespace and unbraced 1st args between macro and {{ ... }} must NOT unwrap macro arguments
  for (const latex of [
    '\\frac {{x}} {{y}}',
    '\\frac 1 {{ 2 }}',
    '\\frac1{{ 2 }}',
    '\\frac \\alpha {{ \\beta }}',
    '\\binom n {{ k }}',
    '\\overset a {{ b }}',
    '\\overset {{a}} {{b}}',
    '\\sqrt {{x}}',
    '\\sqrt[3] {{x}}',
    'x^ {{2}}',
  ]) {
    const expr = new MathExpr({ latex, throwOnError: true });
    assert.equal(expr.getPartIds().length, 0, `Expected macro args not unwrapped in: ${latex}`);
    assert.ok(expr.getLocalBounds().width > 0);
  }

  // Non-attached {{ ... }} after trailing tokens or completed macros still instruments fm_g0
  for (const latex of [
    '\\text{Giả sử } {{ x > 0 }}',
    'a + 1 {{ + 2 }}',
    'x {{ y }}',
    '\\frac \\alpha \\gamma {{ \\beta }}',
    '\\sqrt[3] 2 {{ + 1 }}',
  ]) {
    const expr = new MathExpr({ latex, throwOnError: true });
    assert.deepEqual(expr.getPartIds(), ['fm_g0'], `Expected fm_g0 instrumented in: ${latex}`);
    assert.ok(expr.getPart('fm_g0'));
  }

  // opts.parts safely wraps unbraced ^/_ and unbraced multi-arg positions, and skips non-math command args
  const supSub = new MathExpr({ latex: 'x^2 + y_1', parts: { exp: '2', sub: '1' }, throwOnError: true });
  assert.ok(supSub.getPart('exp'));
  assert.ok(supSub.getPart('sub'));

  const unbracedFracSecondArg = new MathExpr({ latex: '\\frac \\alpha \\beta', parts: { b: '\\beta' }, throwOnError: true });
  assert.ok(unbracedFracSecondArg.getPart('b'));

  const colorOutside = new MathExpr({ latex: '\\color{red}{x} + red', parts: { r: 'red' }, throwOnError: true });
  assert.ok(colorOutside.getPart('r'));

  const colorInsideOnly = new MathExpr({ latex: '\\color{red}{x}', parts: { r: 'red' }, throwOnError: true });
  assert.equal(colorInsideOnly.getPart('r'), null);

  const envSkip = new MathExpr({ latex: '\\begin{matrix} a \\\\ b \\end{matrix}', parts: { m: 'matrix' }, throwOnError: true });
  assert.equal(envSkip.getPart('m'), null);

  const arraySkip = new MathExpr({ latex: '\\begin{array}{cc} 1 & 2 \\end{array}', parts: { c: 'c' }, throwOnError: true });
  assert.equal(arraySkip.getPart('c'), null);

  const darrayBodyPart = new MathExpr({ latex: '\\begin{darray}{cc} c & c \\end{darray}', parts: { c: 'c' }, throwOnError: true });
  assert.ok(darrayBodyPart.getPart('c'));

  const darrayColSpecSkip = new MathExpr({ latex: '\\begin{darray}{cc} 1 & 2 \\end{darray}', parts: { c: 'c' }, throwOnError: true });
  assert.equal(darrayColSpecSkip.getPart('c'), null);

  const vnTextPart = new MathExpr({ latex: '\\text{Tiếng Việt}', parts: { vn: 'Việt' }, throwOnError: true });
  assert.ok(vnTextPart.getPart('vn'));

  // Nested {{ {{ a }} + b }} preserves left-to-right pre-order
  const nested = new MathExpr({ latex: '{{ {{ a }} + b }} = c', parts: { rhs: 'c' }, throwOnError: true });
  assert.deepEqual(nested.getPartIds(), ['fm_g0', 'fm_g1', 'rhs']);

  // Empty latex normalizes -0 to +0
  const empty = new MathExpr({ latex: '' });
  const eb = empty.getLocalBounds();
  assert.ok(Object.is(eb.x, 0) && Object.is(eb.y, 0));
  assert.deepEqual(eb, { x: 0, y: 0, width: 0, height: 0 });
});

test('MathExpr Composition.setup() prevents Frame 0 FOUT and revealMode=tokens preserves nested visibility in Chrome', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const srv = await startStaticServer(ROOT);
  try {
    await withPage(`${srv.baseUrl}/__test_math.html`, async (page) => {
      const res = await page.evaluate(async () => {
        const { Composition } = await import('/src/core/composition.js');
        const { MathExpr } = await import('/src/primitives/math-expr.js');
        const { PALETTE } = await import('/src/core/palette.js');

        const canvas = document.getElementById('fm-stage');
        const canvasCtx = canvas.getContext('2d');

        let exprMain = null;
        let exprNested = null;
        const comp = new Composition({
          id: 'math_fout_and_tokens',
          durationInFrames: 60,
          async setup(ctx) {
            exprMain = new MathExpr({
              y: -80,
              latex: '\\int_0^1 x^2\\,dx + \\text{Tiếng Việt}',
              fontSize: 48,
              color: PALETTE.inkPure,
              renderGate: ctx.renderGate,
            });
            exprNested = new MathExpr({
              y: 80,
              latex: '{{ {{ a }} + b }} = c',
              parts: { rhs: 'c' },
              fontSize: 48,
              color: PALETTE.inkPure,
              revealMode: 'tokens',
              revealProgress: 0.25,
              renderGate: ctx.renderGate,
            });
            ctx.stage.add(exprMain, exprNested);
          },
        });

        const ctx = await comp.setup();
        const fontsBeforeFrame0 = {
          katexMain: document.fonts.check('48px "KaTeX_Main"', '123+x=0'),
          katexMath: document.fonts.check('italic 48px "KaTeX_Math"', 'x'),
          beVietnamPro: document.fonts.check('48px "Be Vietnam Pro"', 'Tiếng Việt'),
        };

        ctx.stage.renderFrame(canvasCtx, 0);

        const p0 = exprNested.getPart('fm_g0');
        const p1 = exprNested.getPart('fm_g1');
        const op0 = p0?.element ? Number(getComputedStyle(p0.element).opacity) : 0;
        const op1 = p1?.element ? Number(getComputedStyle(p1.element).opacity) : 0;

        return {
          fontsBeforeFrame0,
          orderedParts: exprNested.getPartIds(),
          op0,
          op1,
          mainWidth: exprMain.getLocalBounds().width,
        };
      });

      page.assertClean();
      assert.equal(res.fontsBeforeFrame0.katexMain, true);
      assert.equal(res.fontsBeforeFrame0.katexMath, true);
      assert.equal(res.fontsBeforeFrame0.beVietnamPro, true);
      assert.deepEqual(res.orderedParts, ['fm_g0', 'fm_g1', 'rhs']);
      assert.ok(res.op0 > 0, `Expected enclosing fm_g0 opacity > 0 at progress=0.25, got ${res.op0}`);
      assert.ok(res.op1 >= 0);
      assert.ok(res.mainWidth > 100);
    }, { toolchain: tc, disableGpu: true });
  } finally {
    await srv.close();
  }
});
