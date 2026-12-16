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

async function seekStudioFrame(page, targetFrame) {
  for (let i = 0; i < 60; i++) {
    const ok = await page.evaluate((f) => {
      const scrubber = document.getElementById('frame-scrubber');
      if (!scrubber || Number(scrubber.max) < f) return false;
      scrubber.value = String(f);
      scrubber.dispatchEvent(new Event('input', { bubbles: true }));
      scrubber.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, targetFrame);
    if (ok) return true;
    await sleep(150);
  }
  return false;
}

export const tests = [
  {
    id: 'S17',
    tier: 4,
    feature: 'Wave 8 Flagship Manim Masterpiece',
    name: 'Studio v6 GET /api/scenes, #fm-tracker-panel sliders, AlwaysRedraw REACTIVE badge, Act 3 Viewport3D #fm-orbit-gizmo, KaTeX #fm-math-layer, POST /api/audit 4-auditor pass & CLI audit --full --mp4',
    timeoutMs: 360_000,
    run: async (ctx) => {
      const sceneRel = 'scenes/wave8-manim-masterpiece/scene.js';
      const mp4Rel = 'scenes/wave8-manim-masterpiece/output.mp4';

      const studio = await ctx.cli.startStudio(sceneRel, {
        timeoutMs: 45_000,
      });

      try {
        // 1. Verify GET /api/scenes lists wave8-manim-masterpiece
        const scenesRes = await fetch(`${studio.baseUrl}/api/scenes`);
        assert.equal(scenesRes.status, 200, `Expected 200 from GET /api/scenes, got ${scenesRes.status}`);
        const scenesPayload = await scenesRes.json();
        assert.equal(scenesPayload.ok, true);
        const foundManim = (scenesPayload.scenes ?? []).find(
          (s) => s.relPath === sceneRel || s.id === 'wave8-manim-masterpiece',
        );
        assert.ok(
          foundManim,
          `Expected wave8-manim-masterpiece in GET /api/scenes, got ${JSON.stringify(scenesPayload.scenes)}`,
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

            // Wait for Studio v6 ready & #fm-tracker-panel populated with det_t & theta_z
            let trackerCheck = null;
            for (let i = 0; i < 80; i++) {
              const info = await page.evaluate(() => {
                if (document.documentElement.dataset.fmReady !== 'true') return null;
                const panel = document.getElementById('fm-tracker-panel');
                const section = document.getElementById('tracker-section');
                if (!panel || section?.hidden) return null;
                const cards = [...panel.querySelectorAll('.fm-tracker-card')].map((card) => ({
                  name: card.dataset.trackerName,
                  hasSlider: Boolean(card.querySelector('.fm-tracker-slider')),
                  hasNum: Boolean(card.querySelector('.fm-tracker-num')),
                  val: card.querySelector('.fm-tracker-value')?.textContent?.trim(),
                }));
                if (cards.length < 2) return null;
                return { cards };
              });
              if (info) {
                trackerCheck = info;
                break;
              }
              await sleep(150);
            }
            assert.ok(trackerCheck, 'Expected Studio v6 #fm-tracker-panel to display >= 2 ValueTracker cards');
            assert.ok(
              trackerCheck.cards.some((c) => c.name === 'det_t' && c.hasSlider && c.hasNum),
              `Missing det_t slider in #fm-tracker-panel: ${JSON.stringify(trackerCheck.cards)}`,
            );
            assert.ok(
              trackerCheck.cards.some((c) => c.name === 'theta_z' && c.hasSlider && c.hasNum),
              `Missing theta_z slider in #fm-tracker-panel: ${JSON.stringify(trackerCheck.cards)}`,
            );

            // 2. Seek to Act 2 (f = 840, t = 14.0s): verify KaTeX #fm-math-layer & AlwaysRedraw REACTIVE badge
            const soughtAct2 = await seekStudioFrame(page, 840);
            assert.equal(soughtAct2, true, 'Failed to seek Studio scrubber to Act 2 (f=840)');

            let act2Check = null;
            for (let i = 0; i < 80; i++) {
              const info = await page.evaluate(() => {
                const layer = document.getElementById('fm-math-layer');
                const canvas = document.getElementById('fm-stage');
                const inspector = document.getElementById('bounds-inspector');
                if (!layer || !canvas || !inspector) return null;
                const katexEls = [...layer.querySelectorAll('.katex')].filter((el) => {
                  const r = el.getBoundingClientRect();
                  return r.width > 20 && r.height > 10;
                });
                const reactiveBadges = [...inspector.querySelectorAll('.fm-badge-reactive')].map((b) => ({
                  text: b.textContent.trim(),
                  nodeId: b.closest('.fm-bound-row')?.dataset?.nodeId || '',
                }));
                const dataUrl = canvas.toDataURL('image/png');
                return {
                  katexCount: katexEls.length,
                  reactiveBadges,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  canvasDataUrlLen: dataUrl.length,
                };
              });
              if (
                info
                && info.katexCount >= 2
                && info.reactiveBadges.some((b) => b.text === 'REACTIVE')
              ) {
                act2Check = info;
                break;
              }
              await sleep(150);
            }

            assert.ok(act2Check, 'Expected visible KaTeX equations and AlwaysRedraw REACTIVE badge in Act 2');
            assert.equal(act2Check.canvasWidth, 1920);
            assert.equal(act2Check.canvasHeight, 1080);
            assert.ok(act2Check.canvasDataUrlLen > 500, 'Expected non-blank untainted canvas');
            assert.ok(act2Check.katexCount >= 2, `Expected >= 2 visible KaTeX elements in Act 2, got ${act2Check.katexCount}`);
            assert.ok(
              act2Check.reactiveBadges.some((b) => b.text === 'REACTIVE'),
              `Expected REACTIVE badge on AlwaysRedraw in #bounds-inspector, got ${JSON.stringify(act2Check.reactiveBadges)}`,
            );

            // 2b. Adjust theta_z live slider in #fm-tracker-panel and verify reactive readout updates in #fm-math-layer
            const liveTrackerUpdate = await page.evaluate(() => {
              const card = document.querySelector('#fm-tracker-panel .fm-tracker-card[data-tracker-name="theta_z"]');
              const slider = card?.querySelector('.fm-tracker-slider');
              const layer = document.getElementById('fm-math-layer');
              if (!slider || !layer) return null;
              const beforeVal = slider.value;
              const beforeText = layer.textContent || '';
              slider.value = '1.05';
              slider.dispatchEvent(new Event('input', { bubbles: true }));
              return { beforeVal, beforeText };
            });
            assert.ok(liveTrackerUpdate, 'Expected interactive theta_z slider in #fm-tracker-panel');
            let sliderReacted = false;
            for (let i = 0; i < 30; i++) {
              const after = await page.evaluate((prev) => {
                const text = document.getElementById('fm-math-layer')?.textContent || '';
                const valLbl = document.querySelector('#fm-tracker-panel .fm-tracker-card[data-tracker-name="theta_z"] .fm-tracker-value')?.textContent?.trim() || '';
                return { changed: text !== prev && text.includes('1.05'), valLbl };
              }, liveTrackerUpdate.beforeText);
              if (after.changed) {
                sliderReacted = true;
                break;
              }
              await sleep(100);
            }
            assert.equal(sliderReacted, true, 'Expected live theta_z slider input to update AlwaysRedraw KaTeX readout');
            await page.evaluate((orig) => {
              const slider = document.querySelector('#fm-tracker-panel .fm-tracker-card[data-tracker-name="theta_z"] .fm-tracker-slider');
              if (slider) {
                slider.value = orig;
                slider.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }, liveTrackerUpdate.beforeVal);

            // 3. Seek to Act 3 (f = 1500, t = 25.0s): select Viewport3D a3_vp_saddle & verify #fm-orbit-gizmo
            const soughtAct3 = await seekStudioFrame(page, 1500);
            assert.equal(soughtAct3, true, 'Failed to seek Studio scrubber to Act 3 (f=1500)');

            let orbitCheck = null;
            for (let i = 0; i < 60; i++) {
              const info = await page.evaluate(() => {
                const row = document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="a3_vp_saddle"]');
                if (!row) return null;
                if (!row.classList.contains('is-selected')) row.click();
                const gizmo = document.getElementById('fm-orbit-gizmo');
                if (!gizmo || gizmo.hidden) return null;
                const svg = gizmo.querySelector('.fm-orbit-svg');
                const phiInp = gizmo.querySelector('input[data-orbit-prop="phi"]');
                const thetaInp = gizmo.querySelector('input[data-orbit-prop="theta"]');
                return {
                  visible: !gizmo.hidden,
                  hasSvg: Boolean(svg),
                  phi: Number(phiInp?.value),
                  theta: Number(thetaInp?.value),
                };
              });
              if (info && info.visible && info.hasSvg && Number.isFinite(info.phi) && Number.isFinite(info.theta)) {
                orbitCheck = info;
                break;
              }
              await sleep(150);
            }
            assert.ok(orbitCheck, 'Expected Act 3 Viewport3D a3_vp_saddle to activate Studio v6 #fm-orbit-gizmo');

            // 4. Trigger Studio v6 Full 4-Auditor QA (POST /api/audit) via UI button & verify 4 passing pills (0 Audio warnings)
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
                `Auditor "${label}" did not pass in Studio v6 POST /api/audit: ${JSON.stringify(pill)} (${qaResult.fullText})`,
              );
              if (label === 'Audio') {
                assert.equal(
                  /\d+W\b/.test(pill.text),
                  false,
                  `AudioAuditor emitted warnings in Studio v6 POST /api/audit: ${JSON.stringify(pill)} (${qaResult.fullText})`,
                );
              }
              assert.equal(
                /fail|error/i.test(pill.text) || /is-fail|fail/i.test(pill.className),
                false,
                `Auditor "${label}" failed in Studio v6 POST /api/audit: ${JSON.stringify(pill)} (${qaResult.fullText})`,
              );
            }

            // 5. Zero external network requests & zero console/page errors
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

      // 6. Verify CLI `fremion audit --full --mp4` exits 0 with zero edge bleed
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
