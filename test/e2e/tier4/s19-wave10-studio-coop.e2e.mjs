/**
 * Tier 4 Opaque-Box E2E Verification — Wave 10 Studio Release & Human+AI Co-Creation (`W10-M6`, `ADR-048`)
 *
 * Covers BOTH official Wave 10 end-to-end flows in isolated temp directories:
 *   A. Cross-Platform Installer Lifecycle (real CLI `studio install | status | uninstall --json`)
 *   B. Live Human + AI Co-Creation Loop (real `bin/fremion-mcp.js` stdio JSON-RPC 2.0
 *      <-> real Studio HTTP/SSE server with isolated `FREMION_SESSION_REGISTRY`
 *      <-> real Headless Chrome CDP UI at 1440x900)
 *      plus Web PWA manifest/icons, `ProjectHub` `#new-scene-modal`, and `#export-center-modal`.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { MAX_STUDIO_EXE_BYTES } from '../../../src/studio/installer.js';
import { startStudioServer } from '../../../src/studio/server.js';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 10_000, intervalMs = 40, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  if (lastErr) throw lastErr;
  throw new Error(`waitUntil("${label}") timed out after ${timeoutMs}ms`);
}

function parsePngDimensions(buf) {
  assert.ok(buf.byteLength >= 24, 'PNG buffer too short');
  assert.equal(buf.subarray(0, 8).equals(PNG_SIG), true, 'Invalid PNG signature');
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', 'Expected IHDR chunk');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function createMcpStdioClient(child) {
  let nextId = 1;
  let stdoutBuf = '';
  let stderrBuf = '';
  const pending = new Map();

  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  child.stdin.on('error', () => {
    // Guard against unhandled EPIPE if the MCP child exits mid-write.
  });

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    while (true) {
      const nl = stdoutBuf.indexOf('\n');
      if (nl === -1) break;
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        for (const entry of pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`Invalid JSON on MCP stdout: ${line} (${err.message})\nstderr=${stderrBuf}`));
        }
        pending.clear();
        return;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`MCP RPC error (${msg.error.code}): ${msg.error.message}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  });

  child.once('exit', (code, signal) => {
    const reason = `MCP process exited unexpectedly (code=${code}, signal=${signal})\nstderr=${stderrBuf}`;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  });

  return {
    getStderr: () => stderrBuf,
    notify(method, params = {}) {
      const payload = { jsonrpc: '2.0', method, params };
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    },
    call(method, params = {}, timeoutMs = 15_000) {
      const id = nextId++;
      const payload = { jsonrpc: '2.0', id, method, params };
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP request "${method}" (id=${id}) timed out after ${timeoutMs}ms\nstderr=${stderrBuf}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      });
    },
    async close() {
      try {
        child.stdin.end();
      } catch {}
    },
  };
}

async function runInstallerLifecycle(ctx) {
  const targetPlatform = process.platform;
  const installPrefix = path.join(ctx.tempDir, 'installer-prefix');
  const installArgs = [
    'studio',
    'install',
    '--prefix',
    installPrefix,
    '--platform',
    targetPlatform,
    '--json',
  ];

  if (targetPlatform === 'win32') {
    const tempExe = path.join(ctx.tempDir, 'fremion-studio.exe');
    const { buildStudioExe } = await import('../../../scripts/build-studio-exe.mjs');
    const built = await buildStudioExe({ repoRoot: ctx.repoRoot, outPath: tempExe });
    assert.ok(
      built.sizeBytes > 0 && built.sizeBytes < MAX_STUDIO_EXE_BYTES,
      `Expected temp fremion-studio.exe < ${MAX_STUDIO_EXE_BYTES} bytes, got ${built.sizeBytes}`,
    );
    installArgs.push('--exe', tempExe);
  }

  const installRes = await ctx.cli.runFremion(installArgs, { timeoutMs: 60_000 });
  assert.equal(
    installRes.code,
    0,
    `fremion studio install failed (code=${installRes.code}):\nstdout=${installRes.stdout}\nstderr=${installRes.stderr}`,
  );
  const installed = JSON.parse(installRes.stdout.trim());
  assert.equal(installed.ok, true);
  assert.equal(installed.installed, true);
  assert.equal(installed.platform, targetPlatform);

  if (targetPlatform === 'win32') {
    assert.ok(installed.shortcuts.length >= 2, 'Expected Windows Desktop and Start Menu shortcuts');
    for (const sc of installed.shortcuts) {
      assert.equal(sc.kind, 'lnk');
      const scBuf = await fs.readFile(sc.path);
      assert.equal(scBuf.readUInt32LE(0), 0x4c, `Expected valid MS-SHLLINK .lnk header for ${sc.path}`);
    }
  }

  const statusOnRes = await ctx.cli.runFremion(
    ['studio', 'status', '--prefix', installPrefix, '--platform', targetPlatform, '--json'],
    { timeoutMs: 30_000 },
  );
  assert.equal(statusOnRes.code, 0, `fremion studio status failed:\n${statusOnRes.stderr}`);
  const statusOn = JSON.parse(statusOnRes.stdout.trim());
  assert.equal(statusOn.installed, true);
  assert.equal(statusOn.healthy, true);
  assert.equal(statusOn.hashOk, true);
  assert.deepEqual(statusOn.issues, []);

  const uninstallRes = await ctx.cli.runFremion(
    ['studio', 'uninstall', '--prefix', installPrefix, '--platform', targetPlatform, '--json'],
    { timeoutMs: 30_000 },
  );
  assert.equal(uninstallRes.code, 0, `fremion studio uninstall failed:\n${uninstallRes.stderr}`);
  const uninstalled = JSON.parse(uninstallRes.stdout.trim());
  assert.equal(uninstalled.uninstalled, true);

  const statusOffRes = await ctx.cli.runFremion(
    ['studio', 'status', '--prefix', installPrefix, '--platform', targetPlatform, '--json'],
    { timeoutMs: 30_000 },
  );
  assert.equal(statusOffRes.code, 0, `fremion studio status after uninstall failed:\n${statusOffRes.stderr}`);
  const statusOff = JSON.parse(statusOffRes.stdout.trim());
  assert.equal(statusOff.installed, false);
}

async function verifyPwaEndpoints(studioUrl) {
  const manifestRes = await fetch(`${studioUrl}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers.get('content-type') || '', /application\/(manifest\+)?json/i);
  assert.equal(manifestRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(manifestRes.headers.get('cache-control'), 'no-store');
  const manifest = await manifestRes.json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#060608');
  assert.equal(manifest.background_color, '#060608');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

  const svgRes = await fetch(`${studioUrl}/icon.svg`);
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/i);
  assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(svgRes.headers.get('cache-control'), 'no-store');
  const svgText = await svgRes.text();
  assert.match(svgText, /<svg\b/i);

  for (const [iconPath, expectedSize] of [
    ['/app-icon-192.png', 192],
    ['/app-icon-512.png', 512],
  ]) {
    const iconRes = await fetch(`${studioUrl}${iconPath}`);
    assert.equal(iconRes.status, 200, `${iconPath} returned ${iconRes.status}`);
    assert.match(iconRes.headers.get('content-type') || '', /image\/png/i);
    assert.equal(iconRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(iconRes.headers.get('cache-control'), 'no-store');
    const dims = parsePngDimensions(Buffer.from(await iconRes.arrayBuffer()));
    assert.equal(dims.width, expectedSize, `${iconPath} width mismatch`);
    assert.equal(dims.height, expectedSize, `${iconPath} height mismatch`);
  }
}

export const tests = [
  {
    id: 'S19',
    tier: 4,
    feature: 'Wave 10 Studio Release & AI Co-Op',
    name: 'Cross-platform installer lifecycle, Web PWA assets, live MCP stdio <-> Studio SSE <-> Chrome UI co-creation, ProjectHub & Export Center',
    timeoutMs: 180_000,
    async run(ctx) {
      // A. Cross-Platform Installer Lifecycle (isolated temp prefix, never touches real %LOCALAPPDATA%)
      await runInstallerLifecycle(ctx);

      // B. Live Human + AI Co-Creation Loop
      const coopDir = path.join(ctx.tempDir, 'coop-scene');
      await fs.mkdir(coopDir, { recursive: true });
      const baseScenePath = path.join(ctx.repoRoot, 'scenes', 'examples', 'manim', '02-math-tex-and-matching.js');
      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const baseSource = await fs.readFile(baseScenePath, 'utf8');
      const rewrittenSource = baseSource.replace("from '../../../src/index.js';", `from '${indexUrl}';`);
      assert.notEqual(rewrittenSource, baseSource, 'Expected scene import rewrite to match ../../../src/index.js');
      const scenePath = path.join(coopDir, 'scene.js');
      await fs.writeFile(scenePath, rewrittenSource, 'utf8');
      const layoutPath = path.join(coopDir, 'scene.layout.json');
      const collabPath = path.join(coopDir, 'scene.collab.json');
      const registryPath = path.join(ctx.tempDir, 'studio-sessions.json');
      const createdSceneName = `s19-e2e-tmp-${process.pid}.js`;
      const createdSceneAbs = path.join(ctx.repoRoot, 'scenes', createdSceneName);

      let studio = null;
      let mcpChild = null;
      let mcpClient = null;
      const onProcessExit = () => {
        try {
          if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
            mcpChild.kill();
          }
        } catch {}
        try {
          fsSync.rmSync(createdSceneAbs, { force: true });
        } catch {}
      };
      process.once('exit', onProcessExit);

      try {
        studio = await startStudioServer(scenePath, {
          port: 0,
          watch: false,
          sessionRegistryPath: registryPath,
        });

        await verifyPwaEndpoints(studio.url);

        // Spawn real `bin/fremion-mcp.js` over stdio JSON-RPC 2.0 with isolated session registry
        const mcpBin = path.join(ctx.repoRoot, 'bin', 'fremion-mcp.js');
        mcpChild = spawn(process.execPath, [mcpBin], {
          cwd: ctx.repoRoot,
          env: {
            ...process.env,
            FREMION_SESSION_REGISTRY: registryPath,
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
        mcpClient = createMcpStdioClient(mcpChild);

        const initResult = await mcpClient.call('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 's19-e2e-client', version: '1.0.0' },
        });
        assert.equal(initResult.protocolVersion, '2024-11-05');
        assert.equal(initResult.serverInfo?.name, 'fremion-studio-mcp');
        mcpClient.notify('notifications/initialized', {});

        // Auto-discovers live Studio from isolated registry (no --url / --agent-token passed)
        const statusCall = await mcpClient.call('tools/call', {
          name: 'studio_status',
          arguments: {},
        });
        const statusPayload = JSON.parse(statusCall.content[0].text);
        assert.equal(statusPayload.health?.ok, true);
        assert.equal(
          path.resolve(statusPayload.health?.scenePath || ''),
          path.resolve(scenePath),
          'Expected MCP studio_status to auto-discover the isolated temp Studio scene',
        );

        const pinTextNfc = 'Cần kiểm tra khoảng cách phương trình tại frame 48'.normalize('NFC');
        const proposalTitle = 'Shift Equation Left (S19)';

        await ctx.browser.withPage(studio.url, async (page) => {
          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page.waitForSelector('#fm-stage', { timeoutMs: 30_000 });
          await waitUntil(
            () => page.evaluate(() => document.documentElement.dataset.fmReady === 'true'),
            15_000,
            40,
            'fmReady',
          );

          // Open AI Co-Op right dock tab
          await page.evaluate(() => {
            document.getElementById('right-tab-collab')?.click();
          });
          await page.waitForSelector('#collab-subtab-proposals', { timeoutMs: 10_000 });

          // Capture equation initial rendered X position at frame 48
          await page.evaluate(() => {
            const scrubber = document.getElementById('frame-scrubber');
            if (scrubber) {
              scrubber.value = '48';
              scrubber.dispatchEvent(new Event('input', { bubbles: true }));
            }
          });
          const beforeEqX = await waitUntil(() => page.evaluate(() => {
            const el = document.querySelector('#fm-math-layer [data-node-id="tut02_eq1"]');
            if (!el) return null;
            return el.getBoundingClientRect().left;
          }), 8_000, 40, 'tut02_eq1 initial rect');

          // Real MCP stdio calls push presence, Vietnamese NFC pin, and layout patch proposal
          const presCall = await mcpClient.call('tools/call', {
            name: 'studio_set_presence',
            arguments: {
              id: 's19-mcp-agent',
              name: 'S19 AI Director',
              activeFrame: 48,
              activeNodeId: 'tut02_eq1',
              status: 'proposing',
            },
          });
          assert.equal(presCall.isError, undefined, `studio_set_presence failed: ${JSON.stringify(presCall)}`);

          const pinCall = await mcpClient.call('tools/call', {
            name: 'studio_add_annotation',
            arguments: {
              frame: 48,
              worldX: 0,
              worldY: -120,
              category: 'layout',
              text: pinTextNfc,
              authorName: 'S19 AI Director',
            },
          });
          assert.equal(pinCall.isError, undefined, `studio_add_annotation failed: ${JSON.stringify(pinCall)}`);
          const pinJson = JSON.parse(pinCall.content[0].text);
          const createdPinId = pinJson.annotation?.id;
          assert.ok(createdPinId, 'Expected annotation id from studio_add_annotation');

          const propCall = await mcpClient.call('tools/call', {
            name: 'studio_propose_patch',
            arguments: {
              title: proposalTitle,
              rationale: 'Leave extra breathing room on the right margin.',
              target: 'layout',
              patch: {
                version: 1,
                nodes: {
                  tut02_eq1: { x: -120, y: -150 },
                },
              },
              authorName: 'S19 AI Director',
            },
          });
          assert.equal(propCall.isError, undefined, `studio_propose_patch failed: ${JSON.stringify(propCall)}`);
          const propJson = JSON.parse(propCall.content[0].text);
          const propId = propJson.proposal?.id;
          assert.ok(propId, 'Expected proposal id from studio_propose_patch');

          // Assert live Chrome UI updates via SSE without manual reload
          const live = await waitUntil(
            () => page.evaluate(({ id, annId }) => {
              const pill = document.getElementById('collab-presence-pill');
              const pillText = document.getElementById('collab-presence-text')?.textContent || '';
              const badge = document.getElementById('collab-badge')?.textContent || '0';
              const canvasPin = document.querySelector(`.fm-canvas-pin[data-annotation-id="${annId}"]`);
              const card = document.querySelector(`[data-proposal-id="${id}"]`);
              const diffText = card?.querySelector('.fm-diff-table')?.textContent || '';
              if (pill?.dataset.collabState === 'agent' && pillText.includes('1 AI') && canvasPin && card) {
                return { pillText, badge, pinNum: canvasPin.dataset.pinNum, diffText };
              }
              return null;
            }, { id: propId, annId: createdPinId }),
            10_000,
            40,
            'SSE live AI updates',
          );
          assert.equal(live.pillText, '1 AI');
          // #collab-badge sums openAnnotations (1) + pendingProposals (1)
          assert.equal(live.badge, '2');
          assert.equal(live.pinNum, '1');
          assert.ok(live.diffText.includes('tut02_eq1.x'), `Expected diff row tut02_eq1.x, got "${live.diffText}"`);
          assert.ok(live.diffText.includes('-120'), `Expected proposed x=-120 in diff, got "${live.diffText}"`);

          // Verify Pins sub-tab displays the Vietnamese NFC pin
          await page.evaluate(() => document.getElementById('collab-subtab-pins')?.click());
          const pinCardFound = await waitUntil(
            () => page.evaluate(({ annId, expectedText }) => {
              const card = document.querySelector(`.fm-pin-card[data-annotation-id="${annId}"]`);
              return Boolean(card && card.textContent.includes(expectedText));
            }, { annId: createdPinId, expectedText: pinTextNfc }),
            6_000,
            40,
            'Pins sub-tab Vietnamese NFC text',
          );
          assert.equal(pinCardFound, true);

          // Return to Proposals tab, click Preview -> assert banner visible + Stage node shifts + disk untouched
          await page.evaluate(() => document.getElementById('collab-subtab-proposals')?.click());
          await page.click(`[data-proposal-id="${propId}"] [data-action="preview-proposal"]`);
          const previewState = await waitUntil(() => page.evaluate(() => {
            const banner = document.getElementById('collab-preview-banner');
            const eq = document.querySelector('#fm-math-layer [data-node-id="tut02_eq1"]');
            if (banner && !banner.hidden && eq) {
              return { bannerText: banner.textContent || '', eqX: eq.getBoundingClientRect().left };
            }
            return null;
          }), 8_000, 40, 'preview banner and shifted node');
          assert.ok(previewState.bannerText.includes(proposalTitle));
          assert.ok(
            previewState.eqX < beforeEqX - 10,
            `Expected Stage node tut02_eq1 to shift left during Preview (before=${beforeEqX}, preview=${previewState.eqX})`,
          );
          const layoutDuringPreview = await fs.access(layoutPath).then(() => true, () => false);
          assert.equal(layoutDuringPreview, false, 'Preview must NOT write scene.layout.json to disk');

          // Click Approve -> poll BOTH persisted layout AND .collab.json status === 'approved'
          // (server writes scene.layout.json before collabStore.save() finishes persisting scene.collab.json).
          await page.click(`[data-proposal-id="${propId}"] [data-action="approve-proposal"]`);
          const approvedCursor = await waitUntil(async () => {
            const [layoutOk, collabOk] = await Promise.all([
              fs.access(layoutPath).then(() => true, () => false),
              fs.access(collabPath).then(() => true, () => false),
            ]);
            if (!layoutOk || !collabOk) return null;
            const saved = JSON.parse(await fs.readFile(layoutPath, 'utf8'));
            if (saved?.nodes?.tut02_eq1?.x !== -120) return null;
            const collabDisk = JSON.parse(await fs.readFile(collabPath, 'utf8'));
            const approvedRecord = (collabDisk.proposals || []).find((p) => p.id === propId);
            if (approvedRecord?.status !== 'approved') return null;
            return collabDisk.historyCursor;
          }, 8_000, 40, 'layout and collab.json persisted on approve');

          await waitUntil(
            () => page.evaluate(() => {
              const btn = document.getElementById('undo-btn');
              return Boolean(btn && !btn.disabled);
            }),
            6_000,
            40,
            'undo button enabled',
          );

          // Click top-bar #undo-btn -> poll BOTH layout rollback AND collab.json historyCursor decrement.
          await page.click('#undo-btn');
          await waitUntil(async () => {
            const exists = await fs.access(layoutPath).then(() => true, () => false);
            const layoutReverted = !exists
              || JSON.parse(await fs.readFile(layoutPath, 'utf8'))?.nodes?.tut02_eq1?.x === undefined;
            if (!layoutReverted) return false;
            const collabExists = await fs.access(collabPath).then(() => true, () => false);
            if (!collabExists) return false;
            const collabDisk = JSON.parse(await fs.readFile(collabPath, 'utf8'));
            return collabDisk.historyCursor < approvedCursor;
          }, 8_000, 40, 'layout and collab.json rollback on undo');

          const afterUndoEqX = await waitUntil(() => page.evaluate((targetX) => {
            const eq = document.querySelector('#fm-math-layer [data-node-id="tut02_eq1"]');
            if (!eq) return null;
            const left = eq.getBoundingClientRect().left;
            return Math.abs(left - targetX) < 3 ? left : null;
          }, beforeEqX), 8_000, 40, 'tut02_eq1 post-undo rect');
          assert.ok(
            Math.abs(afterUndoEqX - beforeEqX) < 3,
            `Expected tut02_eq1 to revert to original X after Undo (before=${beforeEqX}, after=${afterUndoEqX})`,
          );

          // Test ProjectHub #new-scene-modal creation from template
          await page.click('[data-left-tab="scenes"]');
          await page.click('#new-scene-slot-btn');
          await page.waitForSelector('#new-scene-modal', { timeoutMs: 6_000 });
          await page.evaluate((fileName) => {
            const inp = document.getElementById('new-scene-name-input');
            inp.value = fileName;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }, createdSceneName);
          await page.click('#new-scene-submit-btn');
          await waitUntil(
            () => fs.access(createdSceneAbs).then(() => true, () => false),
            8_000,
            50,
            'new scene file created',
          );
          await waitUntil(
            () => page.evaluate(() => document.getElementById('new-scene-modal-backdrop')?.hidden === true),
            6_000,
            40,
            'new scene modal closed',
          );

          // Test Unified Export Center #export-center-modal open & real Escape close
          await page.click('[data-left-tab="tools"]');
          await page.click('#open-export-center-btn');
          await page.waitForSelector('#export-center-modal', { timeoutMs: 6_000 });
          await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await waitUntil(
            () => page.evaluate(() => document.getElementById('export-center-backdrop')?.hidden === true),
            6_000,
            40,
            'export center modal closed',
          );

          page.assertClean({ allowWarnings: false });
        }, { timeoutMs: 90_000 });
      } finally {
        process.off('exit', onProcessExit);
        if (mcpClient) await mcpClient.close().catch(() => {});
        if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
          await ctx.cli.killProcessTreeAsync(mcpChild.pid).catch(() => {});
        }
        if (studio) await studio.close().catch(() => {});
        await fs.rm(createdSceneAbs, { force: true }).catch(() => {});
      }

      // Ensure isolated session registry cleaned up cleanly
      const regExists = await fs.access(registryPath).then(() => true, () => false);
      if (regExists) {
        const regJson = JSON.parse(await fs.readFile(registryPath, 'utf8'));
        assert.equal((regJson.sessions || []).length, 0, 'Expected Studio close to unregister session');
      }
    },
  },
];
