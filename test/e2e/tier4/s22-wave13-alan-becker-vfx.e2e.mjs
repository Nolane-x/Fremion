/**
 * Tier 4 Opaque-Box E2E Verification — Wave 13 Flagship Showcase (`W13-M10` / `ADR-076`)
 *
 * Verifies:
 *   1. CLI `fremion audit scenes/wave13-alan-becker-vfx/scene.js --full --out <report.json>`
 *      (`Full QA audit PASSED`, `sidecars.graphApplied === true`, `sidecars.compositorApplied === true`,
 *      0 errors across Visual/Audio/Sim/Asset auditors).
 *   2. Real isolated `startStudioServer` + real stdio `bin/fremion-mcp.js`:
 *      `version === '1.13.0'`, `10` resources (`fremion://compositor`, `fremion://graph`),
 *      `46` tools, live `studio_graph_validate_asset`, live `studio_compositor_add_layer`,
 *      and HTTP `403` non-destructive agent guard when attempting to modify human `enabled`/layer.
 *   3. CLI `fremion thumbnail` dual-render bit-identical determinism (`diffPixels === 0, ssim === 1.0`)
 *      and Act 1 vs Act 3 progression (`f=30` vs `f=920`, `ssim < 0.99`).
 *   4. CLI `fremion render scenes/wave13-alan-becker-vfx/scene.js --start-frame 0 --end-frame 30 --out <tmp.mp4>`
 *      + `ffprobe` (`1920x1080`, `60fps`, H.264 + AAC).
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startStudioServer } from '../../../src/studio/server.js';
import {
  comparePngBuffers,
  assertBitIdenticalFrames,
} from '../../lib/visual-regression.mjs';

function createMcpStdioClient(child) {
  let nextId = 1;
  let stdoutBuf = '';
  let stderrBuf = '';
  const pending = new Map();

  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });
  child.stdin.on('error', () => {});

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
    const reason = `MCP exited unexpectedly (code=${code}, signal=${signal})\nstderr=${stderrBuf}`;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  });

  return {
    getStderr: () => stderrBuf,
    call(method, params, timeoutMs = 20_000) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP call "${method}" timed out after ${timeoutMs}ms\nstderr=${stderrBuf}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      try {
        child.stdin.end();
      } catch {}
      if (child.exitCode === null && child.signalCode === null) {
        await Promise.race([
          new Promise((resolve) => child.once('exit', resolve)),
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]);
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill();
          } catch {}
        }
      }
    },
  };
}

export const tests = [
  {
    id: 'S22',
    tier: 4,
    feature: 'Wave 13 Alan Becker 2D+3D & VFX Flagship',
    name: 'Full 4-auditor QA + sidecars (graph/compositor), live MCP v1.13.0 (10/46) & 403 guard, bit-identical dual-thumbnail, and 1080p60 section MP4 render',
    timeoutMs: 300_000,
    run: async (ctx) => {
      const sceneRel = 'scenes/wave13-alan-becker-vfx/scene.js';
      const sceneSrcDir = path.join(ctx.repoRoot, 'scenes', 'wave13-alan-becker-vfx');
      const auditJsonPath = path.join(ctx.tempDir, 'w13-audit-report.json');

      // 1. CLI `fremion audit --full --out <report.json>`
      const auditRun = await ctx.cli.runFremion(
        ['audit', sceneRel, '--full', '--out', auditJsonPath],
        { timeoutMs: 180_000 },
      );
      assert.equal(
        auditRun.code,
        0,
        `fremion audit ${sceneRel} --full failed (code=${auditRun.code}):\n${auditRun.stdout}\n${auditRun.stderr}`,
      );
      assert.match(auditRun.stdout, /Full QA audit PASSED/);

      const report = JSON.parse(await fs.readFile(auditJsonPath, 'utf8'));
      assert.equal(report.passed, true);
      assert.equal(report.sidecars?.graphApplied, true, 'Expected sidecars.graphApplied === true');
      assert.equal(report.sidecars?.compositorApplied, true, 'Expected sidecars.compositorApplied === true');
      for (const key of ['visual', 'audio', 'sim', 'asset']) {
        assert.equal(report[key]?.passed, true, `Expected report.${key}.passed === true`);
        assert.ok(Array.isArray(report[key]?.errors), `Expected report.${key}.errors to be an array`);
        assert.equal(report[key].errors.length, 0, `${key} errors: ${JSON.stringify(report[key].errors)}`);
      }

      // 2. Isolated Studio server + real stdio MCP v1.13.0 (10/46) + agent 403 guard
      const sandboxRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-s22-w13-'));
      const sandboxSceneDir = path.join(sandboxRoot, 'scenes', 'wave13-alan-becker-vfx');
      const registryPath = path.join(sandboxRoot, 'studio-sessions.json');
      let studio = null;
      let mcpChild = null;
      let mcpClient = null;
      try {
        await fs.mkdir(sandboxSceneDir, { recursive: true });
        // Link repo src/ at sandboxRoot/src so ../../src/index.js resolves cleanly
        await fs.symlink(
          path.join(ctx.repoRoot, 'src'),
          path.join(sandboxRoot, 'src'),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        for (const fname of ['scene.js', 'director-brief.json', 'captions.vtt', 'scene.graph.json', 'scene.compositor.json']) {
          await fs.copyFile(path.join(sceneSrcDir, fname), path.join(sandboxSceneDir, fname));
        }

        const sandboxScenePath = path.join(sandboxSceneDir, 'scene.js');
        const agentToken = `s22-agent-${crypto.randomBytes(8).toString('hex')}`;
        const desktopToken = `s22-desk-${crypto.randomBytes(8).toString('hex')}`;

        studio = await startStudioServer(sandboxScenePath, {
          port: 0,
          host: '127.0.0.1',
          watch: false,
          desktopMode: true,
          desktopToken,
          agentToken,
          sessionRegistryPath: registryPath,
        });

        const mcpBin = path.join(ctx.repoRoot, 'bin', 'fremion-mcp.js');
        mcpChild = spawn(
          process.execPath,
          [mcpBin, '--url', studio.url, '--agent-token', agentToken],
          {
            cwd: ctx.repoRoot,
            env: { ...process.env, FREMION_SESSION_REGISTRY: registryPath },
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            windowsHide: true,
          },
        );
        mcpClient = createMcpStdioClient(mcpChild);

        const initRes = await mcpClient.call('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 's22-e2e-client', version: '1.0.0' },
        });
        assert.equal(initRes.protocolVersion, '2024-11-05');
        assert.equal(initRes.serverInfo?.name, 'fremion-studio-mcp');
        assert.equal(initRes.serverInfo?.version, '1.13.0');
        mcpClient.notify('notifications/initialized', {});

        const resList = await mcpClient.call('resources/list', {});
        const resUris = (resList.resources || []).map((r) => r.uri);
        assert.equal(resUris.length, 10, `Expected 10 MCP resources, got ${resUris.length}`);
        assert.ok(resUris.includes('fremion://compositor'), 'Missing fremion://compositor');
        assert.ok(resUris.includes('fremion://graph'), 'Missing fremion://graph');

        const toolList = await mcpClient.call('tools/list', {});
        const toolNames = (toolList.tools || []).map((t) => t.name);
        assert.equal(toolNames.length, 46, `Expected 46 MCP tools, got ${toolNames.length}`);

        // Call studio_graph_validate_asset
        const valCall = await mcpClient.call('tools/call', {
          name: 'studio_graph_validate_asset',
          arguments: {
            asset: {
              schemaVersion: 'fremion.graph/v1',
              id: 's22_ok_subgraph',
              nodes: [{ id: 'w', op: 'waveSine', inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
              edges: [],
            },
          },
        });
        const valJson = JSON.parse(valCall.content[0].text);
        assert.equal(valJson.valid, true, `Expected valid graph asset: ${valCall.content[0].text}`);

        // Call studio_compositor_add_layer (non-destructive addition allowed for agent)
        const addLayerCall = await mcpClient.call('tools/call', {
          name: 'studio_compositor_add_layer',
          arguments: {
            layer: {
              id: 's22_agent_overlay',
              name: 'Lớp kiểm thử S22'.normalize('NFC'),
              kind: 'solid',
              enabled: true,
              startFrame: 0,
              endFrame: 120,
              opacity: 0.1,
              blendMode: 'normal',
              matteMode: 'none',
              color: '#101014',
              zIndex: 5,
            },
          },
        });
        assert.equal(addLayerCall.isError, undefined, `studio_compositor_add_layer failed: ${JSON.stringify(addLayerCall)}`);
        const addLayerJson = JSON.parse(addLayerCall.content[0].text);
        assert.ok(
          addLayerJson.compositor?.layers?.some((l) => l.id === 's22_agent_overlay'),
          'Expected added layer s22_agent_overlay to persist',
        );

        // Verify agent HTTP 403 non-destructive guard on PATCH /api/compositor (toggling enabled)
        const curCompResp = await fetch(`${studio.url}/api/compositor`, {
          headers: { 'X-Fremion-Agent-Token': agentToken },
        });
        assert.equal(curCompResp.status, 200);
        const curComp = await curCompResp.json();
        const curSeq = curComp.compositor?.seq ?? curComp.seq;
        const guardResp = await fetch(`${studio.url}/api/compositor`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': agentToken,
            'If-Match': String(curSeq),
          },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(guardResp.status, 403, `Expected HTTP 403 agent guard on compositor.enabled flip, got ${guardResp.status}`);
      } finally {
        if (mcpClient) await mcpClient.close();
        if (studio) await studio.close();
        await fs.rm(sandboxRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }

      // 3. Dual-thumbnail bit-identical determinism & Act 1 vs Act 3 progression
      const thumbA = path.join(ctx.tempDir, 'w13-f920-a.png');
      const thumbB = path.join(ctx.tempDir, 'w13-f920-b.png');
      const thumbEarly = path.join(ctx.tempDir, 'w13-f30.png');
      for (const [frame, outPath] of [
        ['920', thumbA],
        ['920', thumbB],
        ['30', thumbEarly],
      ]) {
        const res = await ctx.cli.runFremion(
          ['thumbnail', sceneRel, '--frame', frame, '--out', outPath],
          { timeoutMs: 120_000 },
        );
        assert.equal(
          res.code,
          0,
          `fremion thumbnail frame=${frame} failed (code=${res.code}):\n${res.stdout}\n${res.stderr}`,
        );
      }

      const [bufA, bufB, bufEarly] = await Promise.all([
        fs.readFile(thumbA),
        fs.readFile(thumbB),
        fs.readFile(thumbEarly),
      ]);
      const det = assertBitIdenticalFrames(bufA, bufB, 'S22-w13-f920');
      assert.equal(det.diffPixels, 0);
      assert.equal(det.ssim, 1.0);
      assert.equal(det.mae, 0);

      const cmp = comparePngBuffers(bufEarly, bufA, { maxDiffRatio: 0.001 });
      assert.ok(cmp.diffPixels > 1000, `Expected > 1000 differing pixels between f=30 and f=920, got ${cmp.diffPixels}`);
      assert.ok(cmp.ssim < 0.99, `Expected ssim < 0.99 between f=30 and f=920, got ${cmp.ssim}`);

      // 4. Short section MP4 render (`--start-frame 0 --end-frame 30`) + ffprobe check
      const sectionMp4 = path.join(ctx.tempDir, 's22-w13-0-30.mp4');
      const renderRun = await ctx.cli.runFremion(
        ['render', sceneRel, '--start-frame', '0', '--end-frame', '30', '--out', sectionMp4, '--crf', '22'],
        { timeoutMs: 180_000 },
      );
      assert.equal(
        renderRun.code,
        0,
        `fremion render section failed (code=${renderRun.code}):\n${renderRun.stdout}\n${renderRun.stderr}`,
      );
      const probe = await ctx.mediaProbe.probeMp4(sectionMp4);
      assert.equal(probe.width, 1920, `Expected 1920 width, got ${probe.width}`);
      assert.equal(probe.height, 1080, `Expected 1080 height, got ${probe.height}`);
      assert.equal(probe.codec, 'h264', `Expected h264 video codec, got ${probe.codec}`);
      assert.ok(probe.fps >= 59.5 && probe.fps <= 60.5, `Expected ~60fps, got ${probe.fps}`);
      assert.ok(probe.hasAudio, 'Expected valid AAC audio track in rendered section MP4');
      assert.equal(probe.sampleRate, 48000, `Expected 48000 Hz audio sampleRate, got ${probe.sampleRate}`);
      assert.equal(probe.channels, 2, `Expected 2 stereo audio channels, got ${probe.channels}`);
      assert.ok(probe.nbFrames >= 29 && probe.nbFrames <= 31, `Expected ~30 rendered frames (0..30), got ${probe.nbFrames}`);
      assert.ok(Number.isFinite(probe.avSyncDelta) && probe.avSyncDelta <= 0.1, `Expected avSyncDelta <= 0.1s, got ${probe.avSyncDelta}`);
    },
  },
];
