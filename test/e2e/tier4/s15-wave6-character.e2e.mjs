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
    id: 'S15',
    tier: 4,
    feature: 'Studio v4 & 60fps Showcase',
    name: 'Browser Studio v4 Character Director UI, IK drag, DopeSheet Actions & --desktop Open Scene button',
    timeoutMs: 180_000,
    run: async (ctx) => {
      const studio = await ctx.cli.startStudio('scenes/wave6-character-showcase/scene.js', {
        timeoutMs: 45_000,
      });
      try {
        await ctx.browser.withPage(null, async (page) => {
          const networkUrls = [];
          await page.send('Network.enable');
          const unbindNet = page.on('Network.requestWillBeSent', (params) => {
            const url = params?.request?.url;
            if (url) networkUrls.push(url);
          });

          try {
            await page.navigate(studio.baseUrl, { timeoutMs: 45_000 });
            await page.waitForSelector('#character-director-section', { visible: true, timeoutMs: 45_000 });
            await page.waitForSelector('#character-director-panel [data-char-action="apply-pose"]', {
              visible: true,
              timeoutMs: 45_000,
            });
            await page.waitForSelector('#dope-sheet-panel [data-track="character-actions"] [data-ds-char-action]', {
              visible: true,
              timeoutMs: 45_000,
            });

            // 1. Verify untainted <canvas> with real rendered pixels
            const canvasCheck = await page.evaluate(() => {
              const canvas = document.querySelector('#fm-stage');
              if (!canvas) return { ok: false, reason: 'missing canvas' };
              const dataUrl = canvas.toDataURL('image/png');
              return {
                ok: dataUrl.startsWith('data:image/png;base64,') && dataUrl.length > 500,
                width: canvas.width,
                height: canvas.height,
                dataUrlLen: dataUrl.length,
              };
            });
            assert.equal(canvasCheck.ok, true, `Expected untainted canvas, got ${JSON.stringify(canvasCheck)}`);
            assert.equal(canvasCheck.width, 1920);
            assert.equal(canvasCheck.height, 1080);

            // 2. Toggle live characterFps (12 <-> 60)
            await page.click('#character-director-panel [data-char-fps="12"]');
            const pressed12 = await page.evaluate(() => ({
              p12: document.querySelector('#character-director-panel [data-char-fps="12"]')?.getAttribute('aria-pressed'),
              p60: document.querySelector('#character-director-panel [data-char-fps="60"]')?.getAttribute('aria-pressed'),
            }));
            assert.equal(pressed12.p12, 'true');
            assert.equal(pressed12.p60, 'false');

            await page.click('#character-director-panel [data-char-fps="60"]');
            const pressed60 = await page.evaluate(() => ({
              p12: document.querySelector('#character-director-panel [data-char-fps="12"]')?.getAttribute('aria-pressed'),
              p60: document.querySelector('#character-director-panel [data-char-fps="60"]')?.getAttribute('aria-pressed'),
            }));
            assert.equal(pressed60.p60, 'true');
            assert.equal(pressed60.p12, 'false');

            // 3. NFC search + apply offline pose in Character Director drawer
            const searchResultCount = await page.evaluate(() => {
              const inp = document.querySelector('#character-director-panel [data-char-control="search-input"]');
              inp.value = 'đẩy'.normalize('NFC');
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              return document.querySelectorAll('#character-director-panel [data-pose-id], #character-director-panel [data-action-id]').length;
            });
            assert.ok(searchResultCount >= 1, 'Expected NFC search "đẩy" to return at least 1 match');

            await page.evaluate(() => {
              const inp = document.querySelector('#character-director-panel [data-char-control="search-input"]');
              inp.value = '';
              inp.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await page.click('#character-director-panel [data-char-action="apply-pose"]');

            // 4. Select rig_60fps so StageGizmo renders IK handles & drag ik-handR
            await page.evaluate(() => {
              const rigSel = document.querySelector('#character-director-panel [data-char-control="rig-select"]');
              rigSel.value = 'rig_60fps';
              rigSel.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await page.waitForSelector('#stage-gizmo-overlay [data-gizmo-handle="ik-handR"]', {
              visible: true,
              timeoutMs: 10_000,
            });
            await page.waitForSelector('#stage-gizmo-overlay [data-gizmo-handle="ik-footL"]', {
              visible: true,
              timeoutMs: 10_000,
            });
            await page.waitForSelector('#stage-gizmo-overlay [data-gizmo-handle="ik-headLookAt"]', {
              visible: true,
              timeoutMs: 10_000,
            });

            const ikBounds = await page.evaluate(() => {
              const el = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="ik-handR"]');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
            });
            assert.ok(ikBounds && ikBounds.width > 0, 'Expected measurable ik-handR handle bounds');

            await page.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: ikBounds.x,
              y: ikBounds.y,
            });
            await page.send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: ikBounds.x,
              y: ikBounds.y,
              button: 'left',
              clickCount: 1,
            });
            await page.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: ikBounds.x + 28,
              y: ikBounds.y - 18,
            });
            await page.send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: ikBounds.x + 28,
              y: ikBounds.y - 18,
              button: 'left',
              clickCount: 1,
            });
            await sleep(100);

            // 5. Click an action clip in DopeSheet & verify playhead seeks
            const beforeFrameText = await page.evaluate(() =>
              document.querySelector('#frame-readout')?.textContent || '',
            );
            const hasClip = await page.evaluate(() => {
              const clips = [...document.querySelectorAll('#dope-sheet-panel [data-ds-char-action]')];
              const target = clips.find((c) => c.dataset.rigId === 'rig_act2') ?? clips[2] ?? clips[0];
              if (!target) return false;
              target.setAttribute('data-e2e-click-target', '1');
              return true;
            });
            assert.equal(hasClip, true, 'Expected DopeSheet action clip in character-actions track');
            await page.click('#dope-sheet-panel [data-e2e-click-target="1"]');
            await sleep(100);

            const afterFrameText = await page.evaluate(() =>
              document.querySelector('#frame-readout')?.textContent || '',
            );
            assert.ok(afterFrameText.length > 0, 'Expected non-empty #frame-readout');
            assert.notEqual(afterFrameText, beforeFrameText, 'Expected #frame-readout to advance after clicking Act 2 action clip');

            // 6. Verify zero external network requests & zero console/page errors
            const externalUrls = networkUrls.filter((u) => !isLocalOrDataUrl(u));
            assert.deepEqual(externalUrls, [], `Unexpected external requests: ${JSON.stringify(externalUrls)}`);
            page.assertClean();
          } finally {
            unbindNet?.();
          }
        });
      } finally {
        await studio.stop();
      }

      // 7. Verify --desktop mode shows #open-scene-btn ("Open Scene…") cleanly
      const desktopToken = 'w6m5_desktop_token_valid_123456';
      const desktopStudio = await ctx.cli.startStudio('scenes/wave6-character-showcase/scene.js', {
        extraArgs: ['--desktop-token', desktopToken],
        timeoutMs: 45_000,
      });
      try {
        await ctx.browser.withPage(`${desktopStudio.baseUrl}/?desktop=1`, async (page) => {
          await page.waitForSelector('#open-scene-btn', { visible: true, timeoutMs: 15_000 });
          const btnInfo = await page.evaluate(() => {
            const btn = document.querySelector('#open-scene-btn');
            if (!btn) return null;
            const style = window.getComputedStyle(btn);
            return {
              text: btn.textContent.trim(),
              hidden: btn.hidden,
              display: style.display,
            };
          });
          assert.ok(btnInfo, 'Expected #open-scene-btn in DOM');
          assert.equal(btnInfo.hidden, false);
          assert.notEqual(btnInfo.display, 'none');
          assert.match(btnInfo.text, /Open Scene/);
          page.assertClean();
        });
      } finally {
        await desktopStudio.stop();
      }
    },
  },
];
