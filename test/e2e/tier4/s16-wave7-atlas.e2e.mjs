import assert from 'node:assert/strict';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLocalOrDataUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return true;
  try {
    const u = new URL(rawUrl);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:')
      && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

export const tests = [
  {
    id: 'S16',
    tier: 4,
    feature: 'Wave 7 Flagship Atlas Showcase',
    name: 'Studio v5 GET /api/scenes, KaTeX #fm-math-layer, circular clipShape CSS clip-path, POST /api/audit 4-auditor pass & CLI audit --full --mp4',
    timeoutMs: 360_000,
    run: async (ctx) => {
      const sceneRel = 'scenes/wave7-vietnam-world-atlas/scene.js';
      const mp4Rel = 'scenes/wave7-vietnam-world-atlas/output.mp4';

      const studio = await ctx.cli.startStudio(sceneRel, {
        timeoutMs: 45_000,
      });

      try {
        // 1. Verify GET /api/scenes lists wave7-vietnam-world-atlas
        const scenesRes = await fetch(`${studio.baseUrl}/api/scenes`);
        assert.equal(scenesRes.status, 200, `Expected 200 from GET /api/scenes, got ${scenesRes.status}`);
        const scenesPayload = await scenesRes.json();
        assert.equal(scenesPayload.ok, true);
        const foundAtlas = (scenesPayload.scenes ?? []).find(
          (s) => s.relPath === sceneRel || s.id === 'wave7-vietnam-world-atlas',
        );
        assert.ok(
          foundAtlas,
          `Expected wave7-vietnam-world-atlas in GET /api/scenes, got ${JSON.stringify(scenesPayload.scenes)}`,
        );

        await ctx.browser.withPage(null, async (page) => {
          const networkUrls = [];
          await page.send('Network.enable');
          const unbindNet = page.on('Network.requestWillBeSent', (params) => {
            const url = params?.request?.url;
            if (url) networkUrls.push(url);
          });

          try {
            await page.navigate(studio.baseUrl, { timeoutMs: 45_000 });
            await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 45_000 });
            await page.waitForSelector('#run-full-audit-btn', { visible: true, timeoutMs: 45_000 });

            // Seek Studio scrubber to Act 1 reveal (f=60, t=1.0s) so a1_math circular aperture is visible
            for (let i = 0; i < 60; i++) {
              const ready = await page.evaluate(() => {
                const scrubber = document.getElementById('frame-scrubber');
                if (!scrubber || Number(scrubber.max) < 60) return false;
                scrubber.value = '60';
                scrubber.dispatchEvent(new Event('input', { bubbles: true }));
                scrubber.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
              });
              if (ready) break;
              await sleep(150);
            }

            // Wait for Act 1 KaTeX #fm-math-layer to mount and render
            let mathCheck = null;
            for (let i = 0; i < 80; i++) {
              const info = await page.evaluate(() => {
                const layer = document.getElementById('fm-math-layer');
                const canvas = document.getElementById('fm-stage');
                if (!layer || !canvas) return null;
                const katexEls = [...layer.querySelectorAll('.katex')];
                if (katexEls.length < 1) return null;
                const allEls = [...layer.querySelectorAll('*')];
                const clipPaths = allEls
                  .map((el) => window.getComputedStyle(el).clipPath || el.style.clipPath || '')
                  .filter((cp) => cp && cp !== 'none');
                const katexRects = katexEls.map((el) => el.getBoundingClientRect());
                const katexWidth = Math.min(...katexRects.map((r) => r.width));
                const katexHeight = Math.min(...katexRects.map((r) => r.height));
                const dataUrl = canvas.toDataURL('image/png');
                return {
                  katexCount: katexEls.length,
                  katexWidth,
                  katexHeight,
                  clipPaths,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  canvasDataUrlLen: dataUrl.length,
                };
              });
              if (
                info
                && info.katexCount >= 2
                && info.katexWidth > 50
                && info.katexHeight > 12
                && info.clipPaths.some((cp) => /circle\(/i.test(cp))
              ) {
                mathCheck = info;
                break;
              }
              await sleep(150);
            }

            assert.ok(mathCheck, 'Expected rendered KaTeX elements and circular clip-path in #fm-math-layer');
            assert.equal(mathCheck.canvasWidth, 1920);
            assert.equal(mathCheck.canvasHeight, 1080);
            assert.ok(mathCheck.canvasDataUrlLen > 500, 'Expected non-blank untainted canvas');
            assert.ok(mathCheck.katexCount >= 2, `Expected >= 2 KaTeX equations in Act 1, got ${mathCheck.katexCount}`);
            assert.ok(mathCheck.katexWidth > 50 && mathCheck.katexHeight > 12, 'Expected visible KaTeX dimensions');
            assert.ok(
              mathCheck.clipPaths.some((cp) => /circle\(/i.test(cp)),
              `Expected circular Node.clipShape CSS clip-path in #fm-math-layer, got ${JSON.stringify(mathCheck.clipPaths)}`,
            );

            // 2. Trigger Studio v5 Full 4-Auditor QA (POST /api/audit) via UI button and wait for 4 passing pills
            await page.evaluate(() => {
              document.getElementById('run-full-audit-btn')?.click();
              return true;
            });
            let qaResult = null;
            let lastQaText = '';
            for (let i = 0; i < 720; i++) {
              const info = await page.evaluate(() => {
                const box = document.getElementById('qa-full-report');
                if (!box || box.hidden) return { ready: false, text: '' };
                const pills = [...box.querySelectorAll('.fm-qa-auditor-pill')].map((el) => ({
                  text: el.textContent.trim(),
                  className: el.className,
                }));
                return {
                  ready: pills.length >= 4,
                  pills,
                  fullText: box.textContent.trim(),
                };
              });
              if (info?.fullText) lastQaText = info.fullText;
              if (info?.ready) {
                qaResult = info;
                break;
              }
              await sleep(250);
            }

            assert.ok(
              qaResult,
              `POST /api/audit did not populate #qa-full-report with 4 auditor pills (lastText=${JSON.stringify(lastQaText)})`,
            );
            assert.equal(qaResult.pills.length, 4, `Expected 4 auditor pills, got ${JSON.stringify(qaResult.pills)}`);
            for (const label of ['Visual', 'Audio', 'Sim', 'Asset']) {
              const pill = qaResult.pills.find((p) => p.text.includes(label));
              assert.ok(pill, `Missing "${label}" pill in #qa-full-report: ${JSON.stringify(qaResult.pills)}`);
              assert.ok(
                pill.className.includes('is-pass') && /\bPASS\b/.test(pill.text),
                `Auditor "${label}" did not pass in Studio v5 POST /api/audit: ${JSON.stringify(pill)} (${qaResult.fullText})`,
              );
              if (label === 'Audio') {
                assert.equal(
                  /\d+W\b/.test(pill.text),
                  false,
                  `AudioAuditor emitted warnings in Studio v5 POST /api/audit: ${JSON.stringify(pill)} (${qaResult.fullText})`,
                );
              }
              assert.equal(
                /fail|error/i.test(pill.text) || /is-fail|fail/i.test(pill.className),
                false,
                `Auditor "${label}" failed in Studio v5 POST /api/audit: ${JSON.stringify(pill)} (${qaResult.fullText})`,
              );
            }

            // 3. Zero external network requests & zero console/page errors
            const externalUrls = networkUrls.filter((u) => !isLocalOrDataUrl(u));
            assert.deepEqual(externalUrls, [], `Unexpected external network requests: ${JSON.stringify(externalUrls)}`);
            page.assertClean();
          } finally {
            unbindNet?.();
          }
        });
      } finally {
        await studio.stop();
      }

      // 4. Verify CLI `fremion audit --full --mp4` exits 0 with zero edge bleed
      const auditRun = await ctx.cli.runFremion(
        ['audit', sceneRel, '--full', '--mp4', mp4Rel],
        { timeoutMs: 120_000 },
      );
      assert.equal(
        auditRun.code,
        0,
        `fremion audit --full --mp4 failed (code=${auditRun.code}):\n${auditRun.stdout}\n${auditRun.stderr}`,
      );
      assert.match(auditRun.stdout, /Full QA audit PASSED/);
      assert.equal(/edge-bleed/i.test(auditRun.stdout), false, `Unexpected edge-bleed violation:\n${auditRun.stdout}`);
    },
  },
];
