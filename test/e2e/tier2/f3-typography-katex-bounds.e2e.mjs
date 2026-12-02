import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function loadSdk(ctx) {
  return import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
}

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

export const tests = [
  {
    id: 'T2-F3-01',
    tier: 2,
    feature: 'F3',
    name: 'NFD vs NFC Vietnamese diacritics produce identical normalized strings and bit-identical PNGs',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { TextNode, MathExpr } = await loadSdk(ctx);
      const rawTitle = 'Đạo hàm bậc nhất — Ắ Ằ Ẳ Ẵ Ặ Ơ Ư Đ Tiếng Việt';
      const nfcTitle = rawTitle.normalize('NFC');
      const nfdTitle = rawTitle.normalize('NFD');
      const rawLatex = '\\text{Tiếng Việt có dấu}';
      const nfcLatex = rawLatex.normalize('NFC');
      const nfdLatex = rawLatex.normalize('NFD');

      const tn = new TextNode({ text: nfdTitle });
      const me = new MathExpr({ latex: nfdLatex });
      assert.equal(tn.text, nfcTitle);
      assert.equal(me.latex, nfcLatex);

      const sceneNfc = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        fileName: 'scene-nfc.js',
        title: nfcTitle,
        latex: nfcLatex,
      });
      const sceneNfd = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        fileName: 'scene-nfd.js',
        title: nfdTitle,
        latex: nfdLatex,
      });

      const outNfc = path.join(ctx.tempDir, 'vn-nfc.png');
      const outNfd = path.join(ctx.tempDir, 'vn-nfd.png');
      const r1 = await ctx.cli.runFremion(['thumbnail', sceneNfc, '--frame', '75', '--out', outNfc]);
      assert.equal(r1.code, 0, `NFC thumbnail failed:\n${r1.stderr}`);
      const r2 = await ctx.cli.runFremion(['thumbnail', sceneNfd, '--frame', '75', '--out', outNfd]);
      assert.equal(r2.code, 0, `NFD thumbnail failed:\n${r2.stderr}`);

      const bufNfc = await fs.readFile(outNfc);
      const bufNfd = await fs.readFile(outNfd);
      ctx.assert.assertBufferEqualDeterministic(bufNfd, bufNfc, 'VN NFD vs NFC render');
    },
  },
  {
    id: 'T2-F3-02',
    tier: 2,
    feature: 'F3',
    name: 'Empty, whitespace-only, and very long wrapped Vietnamese+English text bounds and render',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { TextNode } = await loadSdk(ctx);

      const emptyNode = new TextNode({ text: '' });
      const emptyBounds = emptyNode.getLocalBounds();
      assert.equal(emptyBounds.width, 0);
      assert.equal(emptyBounds.height, 0);

      const wsNode = new TextNode({ text: '   \n\t  ' });
      const wsBounds = wsNode.getLocalBounds();
      assert.ok(Number.isFinite(wsBounds.width) && Number.isFinite(wsBounds.height));

      const longText = Array.from({ length: 12 }, () => 'Đạo hàm tiếp tuyến derivative').join(' ');
      const wrapped = new TextNode({ text: longText, maxWidth: 960, fontSize: 32 });
      const wb = wrapped.getLocalBounds();
      assert.ok(wb.width <= 960 + 1e-3, `Wrapped width ${wb.width} exceeded maxWidth 960`);
      assert.ok(wb.height > 32 * 2, `Expected multiline wrap height > 64, got ${wb.height}`);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'long-wrap-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, TextNode } from ${JSON.stringify(importUrl)};
export const id = 't2-f3-02-wrap';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  ctx.stage.add(new TextNode({
    id: 'wrapped_vn',
    text: ${JSON.stringify(longText)},
    maxWidth: 960,
    fontSize: 32,
    color: PALETTE.inkPure,
    x: 0,
    y: 0,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'wrapped.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `wrapped thumbnail failed:\n${res.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(outPng);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },
  {
    id: 'T2-F3-03',
    tier: 2,
    feature: 'F3',
    name: 'Malformed or broken KaTeX LaTeX graceful error handling (throwOnError false vs true)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { MathExpr } = await loadSdk(ctx);

      assert.throws(() => new MathExpr({ latex: 123 }), TypeError);
      assert.throws(() => new MathExpr({ latex: '\\frac{1}{', throwOnError: true }), /ParseError|KaTeX/i);

      const safeBroken = new MathExpr({ latex: '\\unknownMacro{x}', throwOnError: false });
      const b = safeBroken.getLocalBounds();
      assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.width) && Number.isFinite(b.height));

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'broken-katex-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, MathExpr } from ${JSON.stringify(importUrl)};
export const id = 't2-f3-03-katex-err';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  ctx.stage.add(new MathExpr({
    id: 'broken_eq',
    latex: '\\\\frac{1}{',
    throwOnError: false,
    color: PALETTE.inkPure,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'broken-katex.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `throwOnError: false scene failed:\n${res.stderr}`);
    },
  },
  {
    id: 'T2-F3-04',
    tier: 2,
    feature: 'F3',
    name: '\\htmlId / \\htmlData missing, null, and valid token getPart() lookup in Chrome DOM',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { MathExpr } = await loadSdk(ctx);
      const expr = new MathExpr({
        id: 'eq_parts',
        latex: '\\htmlId{num}{a} + \\htmlData{part=den}{b}',
      });
      assert.equal(expr.getPart('missing'), null);
      assert.equal(expr.getPart(null), null);
      const numPart = expr.getPart('num');
      const denPart = expr.getPart('den');
      assert.ok(numPart && numPart.screenBounds.width > 0 && numPart.screenBounds.height > 0);
      assert.ok(denPart && denPart.screenBounds.width > 0 && denPart.screenBounds.height > 0);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'katex-parts-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, MathExpr } from ${JSON.stringify(importUrl)};
export const id = 't2-f3-04-parts';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 20;
export async function setup(ctx) {
  ctx.stage.add(new MathExpr({
    id: 'eq_parts',
    latex: '\\\\htmlId{num}{a} + \\\\htmlData{part=den}{b}',
    color: PALETTE.inkPure,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer .fm-math-node[data-node-id="eq_parts"]');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const rects = await page.evaluate(() => {
            const root = document.querySelector('#fm-math-layer .fm-math-node[data-node-id="eq_parts"]');
            const numEl = root?.querySelector('[id*="num"]');
            const denEl = root?.querySelector('[data-part="den"]');
            const nr = numEl?.getBoundingClientRect();
            const dr = denEl?.getBoundingClientRect();
            return {
              num: nr ? { w: nr.width, h: nr.height } : null,
              den: dr ? { w: dr.width, h: dr.height } : null,
            };
          });
          assert.ok(rects.num && rects.num.w > 0 && rects.num.h > 0, `Missing/empty num token DOM rect: ${JSON.stringify(rects)}`);
          assert.ok(rects.den && rects.den.w > 0 && rects.den.h > 0, `Missing/empty den token DOM rect: ${JSON.stringify(rects)}`);
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F3-05',
    tier: 2,
    feature: 'F3',
    name: 'Georgia exclusion and offline WOFF2 font loading with zero external network failures',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { TextNode, TYPOGRAPHY } = await loadSdk(ctx);
      for (const stack of Object.values(TYPOGRAPHY)) {
        assert.doesNotMatch(stack, /georgia/i, `Forbidden Georgia found in TYPOGRAPHY: ${stack}`);
      }
      const n1 = new TextNode({ text: 'Tiếng Việt', fontFamily: 'Georgia, "Be Vietnam Pro"' });
      const n2 = new TextNode({ text: 'Tiếng Việt', fontFamily: 'Georgia' });
      assert.doesNotMatch(n1.fontFamily, /georgia/i);
      assert.doesNotMatch(n2.fontFamily, /georgia/i);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        title: 'Đạo hàm — Ắ Ằ Ẳ Ẵ Ặ Ơ Ư Đ',
        latex: '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
      });

      const externalRequests = [];
      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(null, async (page) => {
          page.on('Network.requestWillBeSent', (ev) => {
            const url = ev?.request?.url || '';
            if (url && !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]|^(data|blob):/i.test(url)) {
              externalRequests.push(url);
            }
          });
          await page.navigate(studio.baseUrl);
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const fontInfo = await page.evaluate(async () => {
            await document.fonts.ready;
            const families = [];
            for (const f of document.fonts) {
              families.push({ family: f.family, status: f.status });
            }
            return { status: document.fonts.status, count: families.length, families };
          });
          assert.equal(fontInfo.status, 'loaded');
          assert.ok(fontInfo.count > 0, 'Expected bundled fonts to load in Studio');
          assert.deepEqual(externalRequests, [], `Unexpected external network requests: ${externalRequests.join(', ')}`);
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F3-06',
    tier: 2,
    feature: 'F3',
    name: 'TextNode and MathExpr reveal extremes (revealProgress -0.5, 0, 1, 1.5; wordReveal: 0; charReveal: 0)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const { TextNode, MathExpr } = await loadSdk(ctx);

      const textNode = new TextNode({ text: 'Đạo hàm bậc nhất', fontSize: 44 });
      const baseBounds = textNode.getLocalBounds();
      for (const rp of [-0.5, 0, 1, 1.5]) {
        textNode.revealMode = 'wipe';
        textNode.revealProgress = rp;
        assert.deepEqual(textNode.getLocalBounds(), baseBounds);
      }
      textNode.revealMode = 'word';
      textNode.wordReveal = 0;
      assert.deepEqual(textNode.getLocalBounds(), baseBounds);
      textNode.revealMode = 'char';
      textNode.charReveal = 0;
      assert.deepEqual(textNode.getLocalBounds(), baseBounds);

      const mathNode = new MathExpr({ latex: 'x^2 + y^2 = r^2', revealProgress: 0 });
      const mb = mathNode.getLocalBounds();
      assert.ok(Number.isFinite(mb.width) && mb.width > 0);

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'reveal-zero-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, TextNode, MathExpr } from ${JSON.stringify(importUrl)};
export const id = 't2-f3-06-reveal-zero';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 30;
export async function setup(ctx) {
  ctx.stage.add(
    new TextNode({ id: 't_zero', text: 'Đạo hàm', revealMode: 'char', charReveal: 0, revealProgress: 0, y: -100, color: PALETTE.inkPure }),
    new MathExpr({ id: 'm_zero', latex: 'x^2+y^2=r^2', revealProgress: 0, y: 60, color: PALETTE.inkPure })
  );
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outPng = path.join(ctx.tempDir, 'reveal-zero.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `revealProgress=0 thumbnail failed:\n${res.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(outPng);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },
];
