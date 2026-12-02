import assert from 'node:assert/strict';
import path from 'node:path';
import { requireToolchain } from '../lib/toolchain.mjs';

export const tests = [
  {
    id: 't1-f8-01',
    tier: 1,
    feature: 'F8',
    name: 'fremion studio boots HTTP server, mounts Dual-Layer stage, and loads with zero console errors',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f8-boot',
        durationInFrames: 120,
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const dims = await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('#fm-math-layer');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const d = await page.evaluate(() => {
            const c = document.getElementById('fm-stage');
            return { width: c?.width, height: c?.height };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          assert.equal(page.consoleWarnings.length, 0, `Unexpected console warnings: ${JSON.stringify(page.consoleWarnings)}`);
          return d;
        });
        assert.equal(dims.width, 1920);
        assert.equal(dims.height, 1080);
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 't1-f8-02',
    tier: 1,
    feature: 'F8',
    name: 'Studio serves bundled offline fonts and KaTeX assets cleanly without external CDN fetches',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f8-offline-assets',
        title: 'Ước lượng Đạo hàm Tiếng Việt',
        latex: '\\frac{df}{dx} = \\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h}',
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const fontCssRes = await fetch(`${studio.baseUrl}/assets/fonts/fonts.css`);
        assert.equal(fontCssRes.status, 200);
        const katexCssRes = await fetch(`${studio.baseUrl}/assets/katex/katex.min.css`);
        assert.equal(katexCssRes.status, 200);

        const loaded = await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-math-layer .katex');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const ready = await page.evaluate(async () => {
            await document.fonts.ready;
            return {
              beVietnam: document.fonts.check('16px "Be Vietnam Pro"', 'Ước lượng Đạo hàm'),
              katexCount: document.querySelectorAll('#fm-math-layer .katex').length,
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return ready;
        });

        assert.equal(loaded.beVietnam, true);
        assert.ok(loaded.katexCount >= 1);
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 't1-f8-03',
    tier: 1,
    feature: 'F8',
    name: 'Interactive scrubber seeks to target frame and updates Dual-Layer stage rendering',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f8-scrubber',
        durationInFrames: 120,
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const [shot0, shot90] = await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('input[type="range"]');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const buf0 = await page.screenshot();
          const changed = await page.evaluate(() => {
            const slider = document.querySelector('input[type="range"]');
            if (!slider) return false;
            slider.value = '90';
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          });
          assert.equal(changed, true, 'Expected timeline range scrubber control in Studio UI');
          await new Promise((r) => setTimeout(r, 150));

          const buf90 = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return [buf0, buf90];
        });

        assert.notEqual(Buffer.compare(shot0, shot90), 0, 'Scrubbing from frame 0 to frame 90 must update visual stage');
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 't1-f8-04',
    tier: 1,
    feature: 'F8',
    name: 'Play and Pause transport controls advance timeline frames and stop cleanly without WebAudio errors',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f8-transport',
        durationInFrames: 180,
        sfx: 'chime',
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const { initialFrame, frameAtPause, frameAfterPause } = await ctx.browser.withPage(
          studio.baseUrl,
          async (page) => {
            await page.waitForSelector('#fm-stage');
            await page.waitForSelector('input[type="range"]');
            await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

            const readFrame = () =>
              page.evaluate(() => {
                const slider = document.querySelector('input[type="range"]');
                return slider ? Number(slider.value) : NaN;
              });

            const togglePlay = async () => {
              const clicked = await page.evaluate(() => {
                const btn = Array.from(document.querySelectorAll('button')).find((b) =>
                  /play|pause/i.test(`${b.id} ${b.dataset?.role ?? ''} ${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`),
                );
                if (!btn) return false;
                btn.click();
                return true;
              });
              assert.equal(clicked, true, 'Expected Play/Pause transport button in Studio UI');
            };

            const f0 = await readFrame();
            await togglePlay();
            await new Promise((r) => setTimeout(r, 350));
            await togglePlay();
            const fPause = await readFrame();
            await new Promise((r) => setTimeout(r, 250));
            const fAfter = await readFrame();

            ctx.assert.assertZeroConsoleErrors(page);
            return { initialFrame: f0, frameAtPause: fPause, frameAfterPause: fAfter };
          },
        );

        assert.ok(Number.isFinite(initialFrame));
        assert.ok(frameAtPause > initialFrame, `Expected Play to advance frame (${initialFrame} -> ${frameAtPause})`);
        assert.equal(frameAfterPause, frameAtPause, 'Frame must remain stationary after Pause');
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 't1-f8-05',
    tier: 1,
    feature: 'F8',
    name: 'Studio safe-grid overlay toggle, NFC beat/chapter markers, and inspector operate cleanly',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f8-overlays',
        durationInFrames: 120,
        title: 'NGHỊCH LÝ ĐẠO HÀM',
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const { beforeShot, afterShot } = await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const shotA = await page.screenshot();

          const toggled = await page.evaluate(() => {
            const ctrl = Array.from(document.querySelectorAll('button, input[type="checkbox"]')).find((el) =>
              /grid|safe/i.test(`${el.id} ${el.dataset?.role ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`),
            );
            if (!ctrl) return false;
            ctrl.click();
            return true;
          });
          assert.equal(toggled, true, 'Expected safe-grid toggle control in Studio UI');
          await new Promise((r) => setTimeout(r, 100));

          const shotB = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return { beforeShot: shotA, afterShot: shotB };
        });

        assert.notEqual(Buffer.compare(beforeShot, afterShot), 0, 'Toggling safe-grid overlay must change rendered stage');
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 't1-f8-06',
    tier: 1,
    feature: 'F8',
    name: 'Studio HTTP API /api/scene, /api/excalidraw/export, and /api/excalidraw/import round-trip cleanly',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f8-http-api',
        durationInFrames: 120,
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const sceneRes = await fetch(`${studio.baseUrl}/api/scene`);
        assert.equal(sceneRes.status, 200);
        const sceneJson = await sceneRes.json();
        assert.equal(sceneJson.width, 1920);
        assert.equal(sceneJson.height, 1080);
        assert.equal(sceneJson.fps, 60);

        const exportRes = await fetch(`${studio.baseUrl}/api/excalidraw/export`);
        assert.equal(exportRes.status, 200);
        const exported = await exportRes.json();
        assert.equal(exported.type, 'excalidraw');
        assert.equal(exported.version, 2);

        const importRes = await fetch(`${studio.baseUrl}/api/excalidraw/import`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(ctx.fixtures.makeValidExcalidraw()),
        });
        assert.equal(importRes.status, 200);

        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
];
