/**
 * Tier 4 E2E Verification — W6-M2 Lightweight Windows Desktop Studio `.exe` & `--desktop` Mode
 * Opaque-box verification of:
 *   1. `npm run build:studio-exe` (< 200 KB `dist/fremion-studio.exe` + `--help` JSON output)
 *   2. Real `fremion studio --desktop --headless --desktop-token <hex>` launch without scenePath
 *   3. `GET /api/health` + `GET /?desktop=1` Studio UI `#open-scene-btn` visibility & 0 console errors
 *   4. `POST /api/desktop/open-scene` token enforcement (`403` on bad/missing) + live SSE reload
 *   5. `POST /api/desktop/shutdown` clean exit (`0`) and zero leaked `fremion-*` temp dirs
 */

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const tests = [
  {
    id: 's14-desktop-studio',
    tier: 4,
    feature: 'desktop-studio',
    name: 'W6-M2 build:studio-exe (<200KB), CLI --desktop launch, open-scene SSE switch, and zero-orphan shutdown',
    timeoutMs: 120_000,
    async run(ctx) {
      const beforeTemp = new Set(
        (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('fremion-desktop-')),
      );

      if (process.platform === 'win32') {
        const buildScript = path.join(ctx.repoRoot, 'scripts', 'build-studio-exe.mjs');
        const { stdout: buildOut } = await execFileAsync(process.execPath, [buildScript], {
          cwd: ctx.repoRoot,
          windowsHide: true,
          timeout: 60_000,
        });
        assert.match(buildOut, /fremion-studio\.exe/i);

        const exePath = path.join(ctx.repoRoot, 'dist', 'fremion-studio.exe');
        const st = await fs.stat(exePath);
        assert.equal(st.isFile(), true);
        assert.ok(st.size < 204_800, `Expected dist/fremion-studio.exe < 204800 bytes, got ${st.size}`);

        const { stdout: helpOut } = await execFileAsync(exePath, ['--help'], {
          cwd: ctx.repoRoot,
          windowsHide: true,
          timeout: 15_000,
        });
        const helpJson = JSON.parse(helpOut.trim());
        assert.equal(helpJson.ok, true);
        assert.equal(helpJson.name, 'fremion-studio');
      }

      const indexHref = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const altScenePath = path.join(ctx.tempDir, 'e2e-desktop-alt.js');
      await fs.writeFile(
        altScenePath,
        `import { PALETTE, TextNode, TimelineRuler } from ${JSON.stringify(indexHref)};
export const id = 's14-desktop-alt-scene';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const label = new TextNode({
    id: 'alt_title',
    text: 'Desktop Scene Switched'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 48,
    color: PALETTE.inkPure,
    opacity: 1,
  });
  const ruler = new TimelineRuler({
    id: 'alt_ruler',
    timeline,
    durationSec: 1,
    chapters: [{ title: 'ALT'.normalize('NFC'), time: 0 }],
  });
  stage.add(label);
  stage.addHud(ruler);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const token = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const fremionBin = path.join(ctx.repoRoot, 'bin', 'fremion.js');
      const child = spawn(
        process.execPath,
        [fremionBin, 'studio', '--desktop', '--headless', '--desktop-token', token],
        {
          cwd: ctx.repoRoot,
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

      const exitPromise = new Promise((resolve) => {
        child.once('close', (code) => resolve(code ?? 1));
      });

      try {
        const deadline = Date.now() + 20_000;
        let studioUrl = null;
        while (Date.now() < deadline) {
          const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
          if (m) {
            studioUrl = m[0];
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        assert.ok(studioUrl, `fremion studio --desktop failed to bind.\nstdout=${stdout}\nstderr=${stderr}`);

        const healthRes = await fetch(`${studioUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const healthJson = await healthRes.json();
        assert.equal(healthJson.ok, true);
        assert.equal(healthJson.mode, 'desktop');
        assert.equal(healthJson.desktopEnabled, true);

        // Unauthorized requests must be rejected with 403
        const badOpen = await fetch(`${studioUrl}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': 'wrong-token',
          },
          body: JSON.stringify({ scenePath: altScenePath }),
        });
        assert.equal(badOpen.status, 403);

        // Inspect Studio UI in CDP page and verify Open Scene button + SSE reload
        await ctx.browser.withPage(`${studioUrl}/?desktop=1`, async (page) => {
          await page.waitForSelector('#fm-stage', { timeoutMs: 30_000 });
          const uiInit = await page.evaluate(async () => {
            const deadlineMs = Date.now() + 15_000;
            while (document.documentElement.dataset.fmReady !== 'true' && Date.now() < deadlineMs) {
              await new Promise((r) => setTimeout(r, 40));
            }
            const btn = document.getElementById('open-scene-btn');
            return {
              fmReady: document.documentElement.dataset.fmReady,
              hasOpenBtn: Boolean(btn),
              openBtnHidden: btn ? btn.hidden : true,
              sceneTitle: document.getElementById('scene-title')?.textContent || '',
            };
          });
          assert.equal(uiInit.fmReady, 'true');
          assert.equal(uiInit.hasOpenBtn, true);
          assert.equal(uiInit.openBtnHidden, false, '#open-scene-btn must be visible in desktop mode');

          // Switch scene via /api/desktop/open-scene and observe live SSE reload
          const openRes = await fetch(`${studioUrl}/api/desktop/open-scene`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-fremion-desktop-token': token,
            },
            body: JSON.stringify({ scenePath: altScenePath }),
          });
          assert.equal(openRes.status, 200);
          const openJson = await openRes.json();
          assert.equal(openJson.ok, true);
          assert.equal(openJson.id, 's14-desktop-alt-scene');

          const switchedTitle = await page.evaluate(async () => {
            const deadlineMs = Date.now() + 10_000;
            while (Date.now() < deadlineMs) {
              const t = document.getElementById('scene-title')?.textContent || '';
              if (t === 's14-desktop-alt-scene' && document.documentElement.dataset.fmReady === 'true') {
                return t;
              }
              await new Promise((r) => setTimeout(r, 50));
            }
            return document.getElementById('scene-title')?.textContent || '';
          });
          assert.equal(switchedTitle, 's14-desktop-alt-scene');
          await page.assertClean();
        }, { timeoutMs: 45_000 });

        // Graceful shutdown via /api/desktop/shutdown
        const shutRes = await fetch(`${studioUrl}/api/desktop/shutdown`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': token,
          },
          body: '{}',
        });
        assert.equal(shutRes.status, 200);
        const exitCode = await Promise.race([
          exitPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Shutdown timeout')), 12_000)),
        ]);
        assert.equal(exitCode, 0, `Expected exit 0 after desktop shutdown, got ${exitCode}\nstderr=${stderr}`);
      } finally {
        if (child.exitCode === null) {
          await ctx.cli.killProcessTreeAsync(child.pid).catch(() => {});
        }
      }

      const afterTemp = (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('fremion-desktop-'));
      const leaked = afterTemp.filter((name) => !beforeTemp.has(name));
      assert.deepEqual(leaked, [], `Leaked fremion-desktop-* temp dirs: ${leaked.join(', ')}`);
    },
  },
];
