/**
 * Tier 4 E2E Verification — W5-M6 Flagship 90s Living Explainer («Từ Dao Động Đến Trí Tuệ»)
 * Opaque-box verification of CLI (`audit --full`), Browser Studio v3 loading,
 * `#fm-math-layer` KaTeX rendering, `SpatialMinimap` 6-zone navigation,
 * `DopeSheet` scrubbing across Acts I-VI, zero console/network errors, and zero leaked temp dirs.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';

const SCENE_REL = 'scenes/wave5-living-explainer/scene.js';

export const tests = [
  {
    id: 's13-wave5-living-explainer',
    tier: 4,
    feature: 'wave5-living-explainer',
    name: 'W5-M6 90s flagship CLI audit --full, Studio KaTeX, SpatialMinimap 6-zone nav, and DopeSheet scrub',
    timeoutMs: 420_000,
    async run(ctx) {
      const beforeTemp = new Set(
        (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('fremion-')),
      );

      // 1. Opaque-box CLI full 4-auditor verification
      const auditRes = await ctx.cli.runFremion(['audit', SCENE_REL, '--full'], {
        timeoutMs: 240_000,
      });
      assert.equal(auditRes.code, 0, `fremion audit --full failed:\n${auditRes.stdout}\n${auditRes.stderr}`);
      assert.match(auditRes.stdout, /Full QA audit PASSED/);

      // 2. Launch Browser Studio v3 on scenes/wave5-living-explainer/scene.js
      const studio = await ctx.cli.startStudio(SCENE_REL, {
        repoRoot: ctx.repoRoot,
        timeoutMs: 30_000,
      });

      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          const externalRequests = [];
          await page.send('Network.enable');
          page.on('Network.requestWillBeSent', (params) => {
            const url = params?.request?.url || '';
            if (/^https?:\/\//i.test(url) && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url)) {
              externalRequests.push(url);
            }
          });

          // Wait for Studio shell, stage canvas, SpatialMinimap, DopeSheet, and scene metadata
          await page.waitForSelector('#fm-stage', { timeoutMs: 45_000 });
          await page.waitForSelector('#spatial-minimap-canvas', { timeoutMs: 30_000 });
          await page.waitForSelector('[data-ds-beat="beat_01"]', { timeoutMs: 45_000 });

          // Wait for initial render frame to settle
          const initState = await page.evaluate(async () => {
            const deadline = Date.now() + 25_000;
            while (Date.now() < deadline) {
              const title = document.getElementById('scene-title')?.textContent || '';
              const meta = document.getElementById('scene-meta')?.textContent || '';
              const beats = document.querySelectorAll('[data-ds-beat]').length;
              const minimap = document.getElementById('spatial-minimap-canvas');
              const mmNonEmpty = Boolean(minimap && minimap.width > 0 && minimap.height > 0);
              if (meta.includes('5400') || (title && beats === 30 && mmNonEmpty)) {
                return { title, meta, beats, mmNonEmpty };
              }
              await new Promise((r) => setTimeout(r, 120));
            }
            return {
              title: document.getElementById('scene-title')?.textContent || '',
              meta: document.getElementById('scene-meta')?.textContent || '',
              beats: document.querySelectorAll('[data-ds-beat]').length,
              mmNonEmpty: false,
            };
          });

          assert.equal(initState.beats, 30, `Expected 30 DopeSheet beats, got ${initState.beats}`);
          assert.equal(initState.mmNonEmpty, true, 'SpatialMinimap canvas must initialize with non-zero dimensions');

          // Verify SpatialMinimap 6-zone navigation seeks across Acts I-VI
          const zoneMinimapCoords = [
            { zone: 'act1_oscillation', rx: 44 / 260, ry: 44 / 148, minFrame: 0, maxFrame: 899 },
            { zone: 'act2_flow', rx: 130 / 260, ry: 44 / 148, minFrame: 850, maxFrame: 1799 },
            { zone: 'act3_chemistry', rx: 216 / 260, ry: 44 / 148, minFrame: 1750, maxFrame: 2699 },
            { zone: 'act4_society', rx: 216 / 260, ry: 104 / 148, minFrame: 2650, maxFrame: 3599 },
            { zone: 'act5_intelligence', rx: 130 / 260, ry: 104 / 148, minFrame: 3550, maxFrame: 4499 },
            { zone: 'act6_synthesis', rx: 44 / 260, ry: 104 / 148, minFrame: 4450, maxFrame: 5399 },
          ];

          const zoneFrames = [];
          for (const z of zoneMinimapCoords) {
            const readout = await page.evaluate(async ({ rx, ry }) => {
              const canvas = document.getElementById('spatial-minimap-canvas');
              const rect = canvas.getBoundingClientRect();
              const clientX = rect.left + rect.width * rx;
              const clientY = rect.top + rect.height * ry;
              canvas.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true,
                cancelable: true,
                button: 0,
                clientX,
                clientY,
              }));
              await new Promise((r) => setTimeout(r, 180));
              return document.getElementById('frame-readout')?.textContent || '';
            }, { rx: z.rx, ry: z.ry });

            const match = readout.match(/Frame\s+(\d+)\s+\//i);
            assert.ok(match, `Missing frame readout after clicking minimap ${z.zone}: "${readout}"`);
            const f = Number(match[1]);
            zoneFrames.push({ zone: z.zone, frame: f });
            assert.ok(
              f >= z.minFrame && f <= z.maxFrame,
              `Minimap zone ${z.zone} sought to frame ${f}, expected [${z.minFrame}, ${z.maxFrame}]`,
            );
          }

          // Verify DopeSheet beat scrubbing across Acts I-VI + Overview, and KaTeX #fm-math-layer rendering
          const dsTargets = [
            { beatId: 'beat_03', expectKatex: true },  // Act I pendulum ODE
            { beatId: 'beat_08', expectKatex: true },  // Act II TransformMatchingMath
            { beatId: 'beat_14', expectKatex: true },  // Act III MathDerivation
            { beatId: 'beat_18', expectKatex: false }, // Act IV SIR + GeoMap2D
            { beatId: 'beat_25', expectKatex: true },  // Act V gradient update equation
            { beatId: 'beat_27', expectKatex: true },  // Act VI unified operator
            { beatId: 'beat_29', expectKatex: false }, // Overview pullback
          ];

          const scrubbedFrames = [];
          for (const target of dsTargets) {
            await page.click(`[data-ds-beat="${target.beatId}"]`);
            const state = await page.evaluate(async () => {
              await new Promise((r) => setTimeout(r, 220));
              const readout = document.getElementById('frame-readout')?.textContent || '';
              const m = readout.match(/Frame\s+(\d+)\s+\//i);
              const frame = m ? Number(m[1]) : -1;
              const mathLayer = document.getElementById('fm-math-layer');
              const katexNodes = mathLayer ? mathLayer.querySelectorAll('.katex').length : 0;
              const stage = document.getElementById('fm-stage');
              const ctx2d = stage?.getContext('2d');
              let nonBg = 0;
              if (ctx2d && stage) {
                const sample = ctx2d.getImageData(0, 0, stage.width, stage.height).data;
                for (let i = 0; i < sample.length; i += 4 * 97) {
                  if (sample[i] > 16 || sample[i + 1] > 16 || sample[i + 2] > 16) {
                    nonBg++;
                    if (nonBg > 40) break;
                  }
                }
              }
              return { frame, katexNodes, hasStagePixels: nonBg > 10 };
            });

            assert.ok(state.frame >= 0, `Invalid frame after DopeSheet click ${target.beatId}`);
            assert.equal(state.hasStagePixels, true, `Blank canvas at ${target.beatId} (frame ${state.frame})`);
            if (target.expectKatex) {
              assert.ok(state.katexNodes > 0, `Expected KaTeX DOM nodes in #fm-math-layer at ${target.beatId} (frame ${state.frame})`);
            }
            scrubbedFrames.push(state.frame);
          }

          // Verify scrubbed frames progress monotonically across Acts I-VI -> Overview
          for (let i = 1; i < scrubbedFrames.length; i++) {
            assert.ok(
              scrubbedFrames[i] > scrubbedFrames[i - 1],
              `Expected increasing frames across DopeSheet scrub, got ${JSON.stringify(scrubbedFrames)}`,
            );
          }

          // Verify zero external network requests and zero console/page errors
          assert.deepEqual(externalRequests, [], `Unexpected external requests: ${externalRequests.join(', ')}`);
          await page.assertClean();
        }, { timeoutMs: 120_000 });
      } finally {
        await studio.stop();
      }

      const afterTemp = (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('fremion-'));
      const leaked = afterTemp.filter((name) => !beforeTemp.has(name));
      assert.equal(leaked.length, 0, `Leaked fremion-* temp dirs: ${leaked.join(', ')}`);
    },
  },
];
