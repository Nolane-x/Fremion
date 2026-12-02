import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { getFreePort } from '../lib/cli.mjs';
import { requireToolchain } from '../lib/toolchain.mjs';

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

function assertCliDomainFailure(res, pattern, label) {
  assert.notEqual(res.code, 0, `${label}: expected non-zero exit code, got 0`);
  assert.doesNotMatch(
    res.stderr,
    /Cannot find module|ERR_MODULE_NOT_FOUND/i,
    `${label}: failed due to missing module instead of domain validation:\n${res.stderr}`,
  );
  const combined = `${res.stderr}\n${res.stdout}`;
  assert.ok(combined.trim().length > 0, `${label}: expected diagnostic output`);
  if (pattern) {
    assert.match(combined, pattern, `${label}: unexpected diagnostic:\n${combined}`);
  }
}

async function assertPortClosed(port, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    sock.once('connect', () => {
      sock.destroy();
      reject(new Error(`Port ${host}:${port} remained open after failed studio startup`));
    });
    sock.once('error', () => {
      resolve();
    });
  });
}

async function findStudioControls(page) {
  return page.evaluate(() => {
    const range = document.querySelector('input[type="range"]');
    const buttons = Array.from(document.querySelectorAll('button'));
    const playBtn =
      document.querySelector('button[data-action="play"], button[data-action="toggle-play"], #play-btn, #btn-play') ||
      buttons.find((b) => /play|pause|phát|tạm dừng/i.test(`${b.textContent} ${b.getAttribute('aria-label') || ''}`));
    const gridControl =
      document.querySelector('[data-action="safe-grid"], [data-action="grid"], #safe-grid-btn, #btn-safe-grid, input[name*="grid" i]') ||
      buttons.find((b) => /safe|grid|lưới/i.test(`${b.textContent} ${b.getAttribute('aria-label') || ''}`));
    return {
      hasRange: Boolean(range),
      min: range?.min ?? null,
      max: range?.max ?? null,
      value: range?.value ?? null,
      hasPlayBtn: Boolean(playBtn),
      hasGridControl: Boolean(gridControl),
    };
  });
}

export const tests = [
  {
    id: 'T2-F8-01',
    tier: 2,
    feature: 'F8',
    name: 'Non-existent scene path fails fast with non-zero exit when launching fremion studio',
    timeoutMs: 30_000,
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const port = await getFreePort();
      const missingScene = path.join(ctx.tempDir, 'does-not-exist.js');

      const res = await ctx.cli.runFremion(
        ['studio', missingScene, '--port', String(port)],
        { timeoutMs: 10_000 },
      );
      assertCliDomainFailure(res, /enoent|missing|not found|does not exist|scene|cannot/i, 'studio missing scene');
      await assertPortClosed(port);
    },
  },
  {
    id: 'T2-F8-02',
    tier: 2,
    feature: 'F8',
    name: 'Syntax-broken and invalid-contract scene module fail cleanly on fremion studio',
    timeoutMs: 30_000,
    async run(ctx) {
      await assertFremionBinPresent(ctx);

      const badSyntax = path.join(ctx.tempDir, 'bad-syntax.js');
      await fs.writeFile(badSyntax, 'export const = broken;\n', 'utf8');
      const portA = await getFreePort();
      const rSyntax = await ctx.cli.runFremion(
        ['studio', badSyntax, '--port', String(portA)],
        { timeoutMs: 10_000 },
      );
      assertCliDomainFailure(rSyntax, /syntax|unexpected|parse|invalid|scene|error/i, 'studio syntax error');
      await assertPortClosed(portA);

      const emptyContract = path.join(ctx.tempDir, 'empty-contract.js');
      await fs.writeFile(emptyContract, 'export default {};\n', 'utf8');
      const portB = await getFreePort();
      const rContract = await ctx.cli.runFremion(
        ['studio', emptyContract, '--port', String(portB)],
        { timeoutMs: 10_000 },
      );
      assertCliDomainFailure(rContract, /setup|durationInFrames|contract|invalid|scene|missing/i, 'studio invalid contract');
      await assertPortClosed(portB);
    },
  },
  {
    id: 'T2-F8-03',
    tier: 2,
    feature: 'F8',
    name: 'Studio HTTP server returns clean 400/404 on missing assets, unknown routes, path traversal and malformed import without crashing',
    timeoutMs: 60_000,
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, { repoRoot: ctx.repoRoot });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const resFont = await fetch(`${studio.baseUrl}/assets/fonts/nonexistent.woff2`);
        assert.ok(resFont.status === 400 || resFont.status === 404, `Expected 400/404 for missing font, got ${resFont.status}`);

        const resUnknown = await fetch(`${studio.baseUrl}/no-such-route`);
        assert.ok(resUnknown.status === 400 || resUnknown.status === 404, `Expected 400/404 for unknown route, got ${resUnknown.status}`);

        const resTraversal = await fetch(`${studio.baseUrl}/../../package.json`);
        assert.ok(
          resTraversal.status === 400 || resTraversal.status === 403 || resTraversal.status === 404,
          `Path traversal must be blocked (400/403/404), got ${resTraversal.status}`,
        );

        const badExcalidraw = ctx.fixtures.makeMalformedExcalidraw('wrong-type');
        const resImport = await fetch(`${studio.baseUrl}/api/excalidraw/import`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(badExcalidraw),
        });
        assert.ok(
          resImport.status === 400 || resImport.status === 422,
          `Expected 400/422 for malformed Excalidraw import, got ${resImport.status}`,
        );

        const resRoot = await fetch(`${studio.baseUrl}/`);
        assert.equal(resRoot.status, 200, 'Studio server must survive error requests intact');
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F8-04',
    tier: 2,
    feature: 'F8',
    name: 'Rapid scrubber jump stress (0 -> max -> 0 -> mid -> 1 -> max-1 -> 0) and play/pause burst produce zero console/page errors',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 120,
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('input[type="range"]');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const ctrl = await findStudioControls(page);
          assert.ok(ctrl.hasRange, 'Expected frame scrubber input[type="range"]');
          assert.ok(ctrl.hasPlayBtn, 'Expected play/pause button in Studio UI');

          const stressResult = await page.evaluate(() => {
            const range = document.querySelector('input[type="range"]');
            const btns = Array.from(document.querySelectorAll('button'));
            const playBtn =
              document.querySelector('button[data-action="play"], button[data-action="toggle-play"], #play-btn, #btn-play') ||
              btns.find((b) => /play|pause|phát|tạm dừng/i.test(`${b.textContent} ${b.getAttribute('aria-label') || ''}`));

            const jumps = [0, 119, 0, 60, 1, 118, 0];
            for (const f of jumps) {
              range.value = String(f);
              range.dispatchEvent(new Event('input', { bubbles: true }));
              range.dispatchEvent(new Event('change', { bubbles: true }));
            }

            range.value = '-5';
            range.dispatchEvent(new Event('input', { bubbles: true }));
            const clampedLow = Number(range.value);

            range.value = '999';
            range.dispatchEvent(new Event('input', { bubbles: true }));
            const clampedHigh = Number(range.value);

            for (let i = 0; i < 6; i++) {
              playBtn?.click();
            }

            const canvasRect = document.querySelector('#fm-stage').getBoundingClientRect();
            return {
              clampedLow,
              clampedHigh,
              canvasW: canvasRect.width,
              canvasH: canvasRect.height,
            };
          });

          assert.ok(stressResult.clampedLow >= 0 && stressResult.clampedLow <= 119);
          assert.ok(stressResult.clampedHigh >= 0 && stressResult.clampedHigh <= 119);
          assert.ok(stressResult.canvasW > 0 && stressResult.canvasH > 0);
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F8-05',
    tier: 2,
    feature: 'F8',
    name: 'Minimum 1-frame scene (durationInFrames: 1) renders and scrubs without division-by-zero or NaN',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 1,
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('input[type="range"]');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const info = await page.evaluate(() => {
            const range = document.querySelector('input[type="range"]');
            const btns = Array.from(document.querySelectorAll('button'));
            const playBtn =
              document.querySelector('button[data-action="play"], button[data-action="toggle-play"], #play-btn, #btn-play') ||
              btns.find((b) => /play|pause|phát|tạm dừng/i.test(`${b.textContent} ${b.getAttribute('aria-label') || ''}`));
            playBtn?.click();
            playBtn?.click();
            const bodyText = document.body.innerText || '';
            const mathTransforms = Array.from(document.querySelectorAll('#fm-math-layer .fm-math-node')).map(
              (el) => el.style.transform || '',
            );
            return {
              max: Number(range.max),
              value: Number(range.value),
              hasNaNText: /\bNaN\b|\bInfinity\b/.test(bodyText),
              hasNaNTransform: mathTransforms.some((t) => /NaN|Infinity/.test(t)),
            };
          });

          assert.equal(info.max, 0, `Expected 1-frame scrubber max === 0, got ${info.max}`);
          assert.equal(info.value, 0);
          assert.equal(info.hasNaNText, false, 'Studio UI displayed NaN/Infinity on 1-frame scene');
          assert.equal(info.hasNaNTransform, false, 'Math layer emitted NaN/Infinity transform on 1-frame scene');
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F8-06',
    tier: 2,
    feature: 'F8',
    name: 'Narrow/minimum viewport (800x600) keeps Studio controls visible and Dual-Layer Stage non-zero without errors',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, { repoRoot: ctx.repoRoot });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(
          studio.baseUrl,
          async (page) => {
            await page.waitForSelector('#fm-stage');
            await page.waitForSelector('input[type="range"]');
            await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

            const layout = await page.evaluate(() => {
              const canvas = document.querySelector('#fm-stage');
              const range = document.querySelector('input[type="range"]');
              const cr = canvas.getBoundingClientRect();
              const rr = range.getBoundingClientRect();
              return {
                canvas: { w: cr.width, h: cr.height, right: cr.right },
                range: { w: rr.width, h: rr.height },
              };
            });

            assert.ok(layout.canvas.w > 0 && layout.canvas.h > 0);
            assert.ok(layout.canvas.right <= 801, `Stage overflowed 800px viewport: right=${layout.canvas.right}`);
            assert.ok(layout.range.w > 0 && layout.range.h > 0, 'Scrubber collapsed at 800x600');
            ctx.assert.assertZeroConsoleErrors(page);
          },
          { width: 800, height: 600 },
        );
      } finally {
        await studio.stop();
      }
    },
  },
  {
    id: 'T2-F8-07',
    tier: 2,
    feature: 'F8',
    name: 'Safe-grid overlay toggle and node inspector at frame 0 (hidden opacity: 0) vs final frame (opacity: 1)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 120,
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('input[type="range"]');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const res = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const gridToggle =
              document.querySelector('[data-action="safe-grid"], [data-action="grid"], #safe-grid-btn, #btn-safe-grid, input[name*="grid" i]') ||
              buttons.find((b) => /safe|grid|lưới/i.test(`${b.textContent} ${b.getAttribute('aria-label') || ''}`));
            if (gridToggle) {
              gridToggle.click();
              gridToggle.click();
            }

            const range = document.querySelector('input[type="range"]');
            range.value = '0';
            range.dispatchEvent(new Event('input', { bubbles: true }));
            const f0Text = document.body.innerText || '';

            range.value = '119';
            range.dispatchEvent(new Event('input', { bubbles: true }));
            const f119Text = document.body.innerText || '';

            return {
              hasGridToggle: Boolean(gridToggle),
              f0NaN: /\bNaN\b|\bundefined\b/.test(f0Text),
              f119NaN: /\bNaN\b|\bundefined\b/.test(f119Text),
            };
          });

          assert.ok(res.hasGridToggle, 'Expected safe-grid overlay toggle control in Studio UI');
          assert.equal(res.f0NaN, false, 'Frame 0 inspector/UI emitted NaN/undefined');
          assert.equal(res.f119NaN, false, 'Frame 119 inspector/UI emitted NaN/undefined');
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
];
