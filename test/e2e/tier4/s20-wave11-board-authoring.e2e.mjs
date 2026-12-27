/**
 * Tier 4 Opaque-Box E2E Verification — Wave 11 Board & Direct Studio Authoring (`W11-M6`, `ADR-054`)
 *
 * Covers BOTH official Wave 11 end-to-end workflows in isolated temporary sandboxes:
 *   A. Infinite Storyboard Canvas (`Board` <-> `Stage`, strictly 1-way flow):
 *      real stdio `bin/fremion-mcp.js` (`6` resources incl. `fremion://board`, `22` tools incl.
 *      `studio_board_{get,draw,capture_png,compile}`) <-> real Studio HTTP/SSE <-> real Headless
 *      Chrome CDP UI (AI draft badge, human shape draw, Accept AI Drafts, PNG magic/IHDR verification,
 *      1-way compile to `compiled.js`, `node --check`, load in `Stage` with 0 console errors).
 *   B. Direct Video Authoring in Studio UI + Real `fremion render` FFmpeg Parity:
 *      TimelineEditor CRUD (`beat`, `chapter`, `marker` -> `<stem>.timings.json`),
 *      ContentEditor (`+ Node` Vietnamese NFC `Text` + `KaTeX Math` + `chime` Foley SFX cue -> `scene.content.json`),
 *      `Undo` / `Redo` round-trip, real CLI `fremion render --no-dedup`, `ffprobe` (`1920x1080` H.264 + AAC 48kHz stereo),
 *      non-black frame pixels + non-silent audio RMS around `chime` cue, and byte-identical untouched `scene.js`.
 */

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { startStudioServer } from '../../../src/studio/server.js';

const execFileAsync = promisify(execFile);
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function waitUntil(fn, timeoutMs = 12_000, intervalMs = 40, label = 'condition') {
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
  assert.equal(buf.subarray(0, 8).equals(PNG_SIG), true, 'Invalid PNG magic bytes');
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
    // Guard against EPIPE if MCP exits mid-write.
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
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    call(method, params = {}, timeoutMs = 20_000) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP request "${method}" (id=${id}) timed out after ${timeoutMs}ms\nstderr=${stderrBuf}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    async close() {
      try {
        child.stdin.end();
      } catch {}
    },
  };
}

async function setValueAndInput(page, selector, value) {
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`Missing selector: ${sel}`);
    el.focus();
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { sel: selector, val: value });
}

async function maybeCaptureScreenshot(page, screenshotDir, fileName) {
  if (!screenshotDir) return;
  await fs.mkdir(screenshotDir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(screenshotDir, fileName), Buffer.from(shot.data, 'base64'));
}

async function computeAudioRmsWindow(ffmpegPath, mp4Path, startSec, durationSec) {
  const { stdout } = await execFileAsync(
    ffmpegPath,
    [
      '-v', 'error',
      '-ss', String(startSec),
      '-t', String(durationSec),
      '-i', mp4Path,
      '-vn',
      '-ac', '2',
      '-ar', '48000',
      '-f', 'f32le',
      '-',
    ],
    {
      encoding: 'buffer',
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      timeout: 20_000,
    },
  );
  assert.ok(stdout.byteLength >= 16, `Expected non-empty PCM audio slice from ${mp4Path}`);
  const sampleCount = Math.floor(stdout.byteLength / 4);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < sampleCount; i++) {
    const s = stdout.readFloatLE(i * 4);
    if (Number.isFinite(s)) {
      sumSq += s * s;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
    }
  }
  return {
    sampleCount,
    rms: Math.sqrt(sumSq / sampleCount),
    peak,
  };
}

function measureNonBlackPixels(parsedPng, threshold = 18) {
  const { width, height, rgbaBuffer } = parsedPng;
  let brightCount = 0;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    const r = rgbaBuffer[o];
    const g = rgbaBuffer[o + 1];
    const b = rgbaBuffer[o + 2];
    if (r > threshold || g > threshold || b > threshold) {
      brightCount += 1;
    }
  }
  return {
    brightCount,
    total,
    ratio: total > 0 ? brightCount / total : 0,
  };
}

export const tests = [
  {
    id: 'S20',
    tier: 4,
    feature: 'Wave 11 Board & Direct Authoring',
    name: 'Infinite Storyboard Canvas (Board<->Stage 1-way, MCP 10/46 tools, capture.png) + Direct Timeline/Content UI + real fremion render parity',
    timeoutMs: 240_000,
    async run(ctx) {
      const screenshotDir = process.env.FREMION_S20_SCREENSHOT_DIR || '';
      const nonce = crypto.randomBytes(4).toString('hex');
      const dirName = `_s20_w11_${process.pid}_${nonce}`;
      const sceneDir = path.join(ctx.repoRoot, 'scenes', dirName);
      await fs.mkdir(sceneDir, { recursive: true });

      const scenePath = path.join(sceneDir, 'scene.js');
      const sceneRelPath = `scenes/${dirName}/scene.js`;
      const boardPath = path.join(sceneDir, 'board.excalidraw');
      const timingsPath = path.join(sceneDir, 'scene.timings.json');
      const contentPath = path.join(sceneDir, 'scene.content.json');
      const compiledRelPath = `scenes/${dirName}/compiled.js`;
      const compiledAbsPath = path.join(sceneDir, 'compiled.js');
      const registryPath = path.join(ctx.tempDir, 'studio-sessions.json');
      const outMp4Path = path.join(ctx.tempDir, 's20-render.mp4');

      const sceneSource = [
        "import { PALETTE, TextNode, TimelineRuler } from '../../src/index.js';",
        `export const id = ${JSON.stringify(dirName)};`,
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 120;',
        'export async function setup({ stage, timeline }) {',
        "  const title = new TextNode({ id: 's20_base_title', text: 'Khung cảnh gốc S20'.normalize('NFC'), x: 0, y: -220, fontSize: 54, color: PALETTE.inkPure, opacity: 1 });",
        "  const ruler = new TimelineRuler({ id: 's20_ruler', timeline, durationSec: 2.0, chapters: [{ title: 'CHƯƠNG 0'.normalize('NFC'), time: 0 }] });",
        '  stage.add(title);',
        '  stage.addHud(ruler);',
        "  timeline.to(title, { y: -240 }, { at: 0, duration: 0.6, ease: 'expo.out' });",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n').normalize('NFC');

      await fs.writeFile(scenePath, sceneSource, 'utf8');
      const origSceneSha256 = sha256(await fs.readFile(scenePath));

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
          fsSync.rmSync(sceneDir, { recursive: true, force: true });
        } catch {}
      };
      process.once('exit', onProcessExit);

      try {
        studio = await startStudioServer(scenePath, {
          port: 0,
          watch: false,
          sessionRegistryPath: registryPath,
        });

        // Spawn real stdio MCP server with explicit --url and --agent-token
        const mcpBin = path.join(ctx.repoRoot, 'bin', 'fremion-mcp.js');
        mcpChild = spawn(
          process.execPath,
          [mcpBin, '--url', studio.url, '--agent-token', studio.agentToken],
          {
            cwd: ctx.repoRoot,
            env: {
              ...process.env,
              FREMION_SESSION_REGISTRY: registryPath,
            },
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            windowsHide: true,
          },
        );
        mcpClient = createMcpStdioClient(mcpChild);

        const initRes = await mcpClient.call('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 's20-e2e-client', version: '1.0.0' },
        });
        assert.equal(initRes.protocolVersion, '2024-11-05');
        assert.equal(initRes.serverInfo?.name, 'fremion-studio-mcp');
        assert.equal(initRes.serverInfo?.version, '1.13.0');
        mcpClient.notify('notifications/initialized', {});

        // Verify MCP resources/list (10 incl. fremion://board, fremion://projects, fremion://character-motion, fremion://compositor & fremion://graph) and tools/list (46 incl. studio_board_*, studio_project_*, studio_character_*, studio_compositor_* & studio_graph_*)
        const resList = await mcpClient.call('resources/list', {});
        const resUris = (resList.resources || []).map((r) => r.uri);
        assert.equal(resUris.length, 10, `Expected 10 MCP resources, got ${resUris.length}: ${resUris.join(', ')}`);
        assert.ok(resUris.includes('fremion://board'), 'Missing fremion://board resource');
        assert.ok(resUris.includes('fremion://projects'), 'Missing fremion://projects resource');
        assert.ok(resUris.includes('fremion://character-motion'), 'Missing fremion://character-motion resource');

        const toolList = await mcpClient.call('tools/list', {});
        const toolNames = (toolList.tools || []).map((t) => t.name);
        assert.equal(toolNames.length, 46, `Expected 46 MCP tools, got ${toolNames.length}: ${toolNames.join(', ')}`);
        for (const reqTool of ['studio_board_get', 'studio_board_draw', 'studio_board_capture_png', 'studio_board_compile']) {
          assert.ok(toolNames.includes(reqTool), `Missing MCP tool ${reqTool}`);
        }

        // Flow A: MCP sketches 16:9 Frame + Vietnamese NFC title + AI draft shapes
        const frameTitleNfc = 'Cảnh 1 — Đạo hàm'.normalize('NFC');
        const aiDrawCall = await mcpClient.call('tools/call', {
          name: 'studio_board_draw',
          arguments: {
            addFrame: { id: 'frame_s20_1', name: frameTitleNfc, x: 0, y: 0, width: 1920, height: 1080 },
            elements: [
              {
                id: 'ai_rect_focus',
                type: 'rectangle',
                x: 200,
                y: 220,
                width: 440,
                height: 240,
                strokeColor: '#EAB308',
                backgroundColor: '#17171D',
                strokeWidth: 3,
                frameId: 'frame_s20_1',
              },
              {
                id: 'ai_text_heading',
                type: 'text',
                x: 240,
                y: 290,
                width: 360,
                height: 100,
                text: frameTitleNfc,
                originalText: frameTitleNfc,
                fontSize: 36,
                strokeColor: '#F5F5F7',
                frameId: 'frame_s20_1',
              },
            ],
            draft: true,
            authorName: 'S20 AI Director',
          },
        });
        assert.equal(aiDrawCall.isError, undefined, `studio_board_draw failed: ${JSON.stringify(aiDrawCall)}`);
        const aiDrawPayload = JSON.parse(aiDrawCall.content[0].text);
        assert.ok(aiDrawPayload.draftCount >= 1, `Expected draftCount >= 1, got ${aiDrawPayload.draftCount}`);

        const expectedAiDraftCount = aiDrawPayload.draftCount;
        let humanElId = null;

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

          // Switch topbar to Board mode
          await page.click('#mode-board-btn');
          await page.waitForSelector('#fm-board-canvas', { timeoutMs: 10_000 });

          // Verify hydrated AI draft badge >= 1 and canvas rendered non-background pixels
          const boardState = await waitUntil(
            () => page.evaluate((minDrafts) => {
              const ws = document.getElementById('board-workspace');
              const canvas = document.getElementById('fm-board-canvas');
              const badge = document.getElementById('board-draft-badge');
              const count = Number(badge?.textContent || '0');
              const rect = canvas?.getBoundingClientRect();
              if (ws && !ws.hidden && rect && rect.width > 300 && rect.height > 200 && count >= minDrafts) {
                return { count, width: rect.width, height: rect.height };
              }
              return null;
            }, expectedAiDraftCount),
            10_000,
            40,
            'Board mode AI draft badge visible',
          );
          assert.ok(boardState.count >= 1);

          // Verify #fm-board-canvas actually painted non-background pixels & capture baseline pixel hash
          const boardBeforeSse = await page.evaluate(() => {
            const canvas = document.getElementById('fm-board-canvas');
            const ctx2d = canvas?.getContext('2d');
            if (!canvas || !ctx2d || canvas.width < 10 || canvas.height < 10) return { nonBg: 0, hash: '' };
            const data = ctx2d.getImageData(0, 0, canvas.width, canvas.height).data;
            let nonBg = 0;
            let h = 2166136261;
            for (let i = 0; i < data.length; i += 16) {
              const r = data[i];
              const g = data[i + 1];
              const b = data[i + 2];
              if (r > 18 || g > 18 || b > 20) nonBg += 1;
              h = Math.imul(h ^ r, 16777619);
              h = Math.imul(h ^ g, 16777619);
              h = Math.imul(h ^ b, 16777619);
            }
            return { nonBg, hash: (h >>> 0).toString(16) };
          });
          assert.ok(boardBeforeSse.nonBg > 20, `Expected #fm-board-canvas non-background pixels > 20, got ${boardBeforeSse.nonBg}`);

          // Verify live SSE push: draw an additional AI draft while Chrome is already open on Board mode
          const sseDrawCall = await mcpClient.call('tools/call', {
            name: 'studio_board_draw',
            arguments: {
              elements: [
                {
                  id: 'ai_sse_dot',
                  type: 'ellipse',
                  x: 1180,
                  y: 260,
                  width: 96,
                  height: 96,
                  strokeColor: '#60A5FA',
                  backgroundColor: '#17171D',
                  strokeWidth: 3,
                  frameId: 'frame_s20_1',
                },
              ],
              draft: true,
              authorName: 'S20 AI SSE Probe',
            },
          });
          assert.equal(sseDrawCall.isError, undefined, `Live SSE studio_board_draw failed: ${JSON.stringify(sseDrawCall)}`);
          const sseDrawPayload = JSON.parse(sseDrawCall.content[0].text);
          assert.ok(sseDrawPayload.draftCount > boardState.count, 'Expected live AI draft count to increment');
          await waitUntil(
            () => page.evaluate((expected) => Number(document.getElementById('board-draft-badge')?.textContent || '0') === expected, sseDrawPayload.draftCount),
            8_000,
            40,
            'Board AI draft badge incremented live via SSE',
          );
          await waitUntil(
            () => page.evaluate((prevHash) => {
              const canvas = document.getElementById('fm-board-canvas');
              const ctx2d = canvas?.getContext('2d');
              if (!canvas || !ctx2d || canvas.width < 10 || canvas.height < 10) return false;
              const data = ctx2d.getImageData(0, 0, canvas.width, canvas.height).data;
              let h = 2166136261;
              for (let i = 0; i < data.length; i += 16) {
                h = Math.imul(h ^ data[i], 16777619);
                h = Math.imul(h ^ data[i + 1], 16777619);
                h = Math.imul(h ^ data[i + 2], 16777619);
              }
              return (h >>> 0).toString(16) !== prevHash;
            }, boardBeforeSse.hash),
            8_000,
            40,
            '#fm-board-canvas pixels updated after live SSE push',
          );

          // Human draws a rectangle via synthetic PointerEvent drag sequence on #fm-board-canvas (persists via POST /api/board/draw)
          await page.evaluate(() => {
            document.getElementById('board-fit-btn')?.click();
          });
          await sleep(120);
          await page.evaluate(() => {
            document.querySelector('[data-board-tool="rectangle"]')?.click();
            const canvas = document.getElementById('fm-board-canvas');
            const rect = canvas.getBoundingClientRect();
            const mk = (type, x, y, buttons) => new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 1,
              button: 0,
              buttons,
              clientX: rect.left + x,
              clientY: rect.top + y,
              pressure: 0.6,
            });
            canvas.dispatchEvent(mk('pointerdown', 740, 320, 1));
            for (let i = 1; i <= 5; i++) {
              const p = i / 5;
              canvas.dispatchEvent(mk('pointermove', 740 + 220 * p, 320 + 130 * p, 1));
            }
            canvas.dispatchEvent(mk('pointerup', 960, 450, 0));
          });

          // Wait for human element to persist in board.excalidraw and verify exact type + non-draft status
          const humanEl = await waitUntil(async () => {
            const disk = JSON.parse(await fs.readFile(boardPath, 'utf8'));
            const added = (disk.elements || []).find(
              (el) => el.id !== 'frame_s20_1' && el.id !== 'ai_rect_focus' && el.id !== 'ai_text_heading' && el.id !== 'ai_sse_dot',
            );
            return added || null;
          }, 8_000, 50, 'human board shape persisted');
          assert.ok(humanEl?.id, 'Expected human-drawn rectangle persisted to board.excalidraw');
          assert.equal(humanEl.type, 'rectangle', `Expected human-drawn shape type 'rectangle', got '${humanEl.type}'`);
          assert.notEqual(humanEl.draft, true, 'Human-drawn shape must not be marked draft');
          assert.notEqual(humanEl.customData?.fremionBoard?.draft, true, 'Human-drawn shape customData must not be marked draft');
          humanElId = humanEl.id;

          // Capture responsive Board screenshots (1440x900 VI with active AI draft badge, 1280x720 overflow, 800x600 EN)
          const boardOverflow1440 = await page.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
          }));
          assert.ok(boardOverflow1440.scrollW <= boardOverflow1440.clientW + 1, `Board 1440x900 overflow: ${JSON.stringify(boardOverflow1440)}`);
          await maybeCaptureScreenshot(page, screenshotDir, 'w11m6_board_1440x900_vi.png');

          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 720,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(120);
          const boardOverflow1280 = await page.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
          }));
          assert.ok(boardOverflow1280.scrollW <= boardOverflow1280.clientW + 1, `Board 1280x720 overflow: ${JSON.stringify(boardOverflow1280)}`);

          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 800,
            height: 600,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
          await waitUntil(() => page.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 4_000, 30, 'Board locale switched to EN');
          await sleep(180);
          const boardOverflow800 = await page.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
            locale: document.documentElement.dataset.fmLocale,
          }));
          assert.equal(boardOverflow800.locale, 'en');
          assert.ok(boardOverflow800.scrollW <= boardOverflow800.clientW + 1, `Board 800x600 overflow: ${JSON.stringify(boardOverflow800)}`);
          await maybeCaptureScreenshot(page, screenshotDir, 'w11m6_board_800x600_en.png');

          // Restore VI & 1440x900
          await page.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
          await waitUntil(() => page.evaluate(() => document.documentElement.dataset.fmLocale === 'vi'), 4_000, 30, 'Board locale switched back to VI');
          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(140);

          // Human clicks Accept AI Drafts -> draftCount === 0
          await page.click('#board-accept-drafts-btn');
          await waitUntil(async () => {
            const badgeText = await page.evaluate(() => document.getElementById('board-draft-badge')?.textContent || '');
            if (badgeText.trim() !== '0') return false;
            const disk = JSON.parse(await fs.readFile(boardPath, 'utf8'));
            const remaining = (disk.elements || []).filter((el) => el.customData?.fremionBoard?.draft === true);
            return remaining.length === 0;
          }, 8_000, 50, 'draftCount === 0 after Accept AI Drafts');

          // MCP calls studio_board_get (sees both human + AI elements, draftCount === 0)
          const getCall = await mcpClient.call('tools/call', {
            name: 'studio_board_get',
            arguments: {},
          });
          assert.equal(getCall.isError, undefined, `studio_board_get failed: ${JSON.stringify(getCall)}`);
          const getPayload = JSON.parse(getCall.content[0].text);
          assert.equal(getPayload.draftCount, 0);
          const boardIds = (getPayload.board?.elements || []).map((e) => e.id);
          assert.ok(boardIds.includes('frame_s20_1'));
          assert.ok(boardIds.includes('ai_rect_focus'));
          assert.ok(boardIds.includes('ai_text_heading'));
          assert.ok(boardIds.includes(humanElId), `Expected human shape "${humanElId}" in studio_board_get`);

          // MCP calls studio_board_capture_png -> verify real base64 PNG magic bytes & IHDR
          const capCall = await mcpClient.call('tools/call', {
            name: 'studio_board_capture_png',
            arguments: { frame: 'all', width: 960, height: 540 },
          }, 30_000);
          assert.equal(capCall.isError, undefined, `studio_board_capture_png failed: ${JSON.stringify(capCall)}`);
          const imgBlock = (capCall.content || []).find((c) => c.type === 'image');
          assert.ok(imgBlock && imgBlock.mimeType === 'image/png' && imgBlock.data, 'Expected image/png block');
          const pngBuf = Buffer.from(imgBlock.data, 'base64');
          const pngDims = parsePngDimensions(pngBuf);
          assert.equal(pngDims.width, 960);
          assert.equal(pngDims.height, 540);
          const capPngPath = path.join(ctx.tempDir, 's20-board-capture.png');
          await fs.writeFile(capPngPath, pngBuf);
          const capParsed = await ctx.mediaProbe.parsePng(capPngPath);
          const capPx = measureNonBlackPixels(capParsed, 18);
          assert.ok(
            capPx.brightCount > 200,
            `Expected studio_board_capture_png non-background pixels > 200, got ${capPx.brightCount}/${capPx.total}`,
          );

          // MCP calls studio_board_compile (strictly 1-way into compiled.js, never overwrites scene.js)
          const compileCall = await mcpClient.call('tools/call', {
            name: 'studio_board_compile',
            arguments: {
              outPath: compiledRelPath,
              overwrite: false,
              includeDrafts: false,
            },
          });
          assert.equal(compileCall.isError, undefined, `studio_board_compile failed: ${JSON.stringify(compileCall)}`);
          const compilePayload = JSON.parse(compileCall.content[0].text);
          assert.equal(compilePayload.ok, true);
          assert.equal(compilePayload.relPath, compiledRelPath);
          execFileSync(process.execPath, ['--check', compiledAbsPath], { stdio: 'pipe' });
          const compiledSrc = await fs.readFile(compiledAbsPath, 'utf8');
          assert.ok(compiledSrc.includes('ai_rect_focus'), 'compiled.js must contain ai_rect_focus');
          assert.ok(compiledSrc.includes('ai_text_heading'), 'compiled.js must contain ai_text_heading');
          assert.ok(compiledSrc.includes(humanElId), `compiled.js must contain human element ${humanElId}`);
          assert.ok(compiledSrc.includes(frameTitleNfc), 'compiled.js must contain Vietnamese NFC heading label');
          assert.equal(sha256(await fs.readFile(scenePath)), origSceneSha256, 'Compile MUST NOT modify original scene.js');

          // Switch to Stage mode and select compiled.js
          await page.click('#mode-stage-btn');
          await waitUntil(
            () => page.evaluate(() => Boolean(document.getElementById('fm-workspace-main') && !document.getElementById('fm-workspace-main').hidden)),
            6_000,
            40,
            'Stage workspace visible',
          );
          await page.evaluate(async (relPath) => {
            const csrf = document.querySelector('meta[name="fremion-csrf-token"]')?.content || '';
            const res = await fetch('/api/scene/select', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
              body: JSON.stringify({ relPath }),
            });
            if (!res.ok) throw new Error(`Failed selecting compiled scene: HTTP ${res.status}`);
          }, compiledRelPath);
          await waitUntil(
            () => page.evaluate(({ expected, ids }) => (
              document.documentElement.dataset.fmReady === 'true'
              && document.getElementById('scene-switcher')?.value === expected
              && !document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="s20_base_title"]')
              && ids.every((id) => Boolean(document.querySelector(`#bounds-inspector .fm-bound-row[data-node-id="${id}"]`)))
            ), { expected: compiledRelPath, ids: ['ai_rect_focus', 'ai_text_heading', humanElId] }),
            12_000,
            50,
            'compiled scene nodes loaded in Stage',
          );
          await sleep(180);
          page.assertClean({ allowWarnings: false });

          // Flow B: Switch back to original scene.js and verify SHA-256 unchanged
          await page.evaluate(async (relPath) => {
            const csrf = document.querySelector('meta[name="fremion-csrf-token"]')?.content || '';
            const res = await fetch('/api/scene/select', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
              body: JSON.stringify({ relPath }),
            });
            if (!res.ok) throw new Error(`Failed selecting original scene: HTTP ${res.status}`);
          }, sceneRelPath);
          await waitUntil(
            () => page.evaluate(() => (
              document.documentElement.dataset.fmReady === 'true'
              && Boolean(document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="s20_base_title"]'))
            )),
            12_000,
            50,
            'original scene reloaded in Stage',
          );
          assert.equal(sha256(await fs.readFile(scenePath)), origSceneSha256);

          // TimelineEditor CRUD: add Vietnamese beat, chapter, and marker -> persisted in scene.timings.json
          await page.click('#timeline-editor-toggle-btn');
          await waitUntil(
            () => page.evaluate(() => !document.getElementById('timeline-editor-panel')?.hidden),
            4_000,
            30,
            'timeline editor panel open',
          );

          // Add marker
          await page.click('#timeline-add-marker-btn');
          await waitUntil(() => page.evaluate(() => !document.getElementById('timeline-crud-popover')?.hidden), 4_000);
          await setValueAndInput(page, '#tl-crud-name', 'Mốc 1 — Điểm nhấn'.normalize('NFC'));
          await setValueAndInput(page, '#tl-crud-time-sec', '0.5');
          await page.click('#tl-crud-save-btn');
          await waitUntil(() => page.evaluate(() => document.getElementById('timeline-crud-popover')?.hidden === true), 5_000);

          // Add chapter
          await page.click('#timeline-add-chapter-btn');
          await waitUntil(() => page.evaluate(() => !document.getElementById('timeline-crud-popover')?.hidden), 4_000);
          await setValueAndInput(page, '#tl-crud-name', 'Chương 1 — Giới thiệu'.normalize('NFC'));
          await setValueAndInput(page, '#tl-crud-start-sec', '0.2');
          await setValueAndInput(page, '#tl-crud-duration-sec', '1.2');
          await page.click('#tl-crud-save-btn');
          await waitUntil(() => page.evaluate(() => document.getElementById('timeline-crud-popover')?.hidden === true), 5_000);

          // Add beat
          await page.click('#timeline-add-beat-btn');
          await waitUntil(() => page.evaluate(() => !document.getElementById('timeline-crud-popover')?.hidden), 4_000);
          await setValueAndInput(page, '#tl-crud-name', 'Nhịp 1 — Khởi đầu'.normalize('NFC'));
          await setValueAndInput(page, '#tl-crud-start-sec', '0.1');
          await setValueAndInput(page, '#tl-crud-duration-sec', '0.9');
          await page.click('#tl-crud-save-btn');
          await waitUntil(() => page.evaluate(() => document.getElementById('timeline-crud-popover')?.hidden === true), 5_000);

          const timingsDisk = JSON.parse(await fs.readFile(timingsPath, 'utf8'));
          const expectedBeatName = 'Nhịp 1 — Khởi đầu'.normalize('NFC');
          assert.ok(timingsDisk.markers.some((m) => m.name === 'Mốc 1 — Điểm nhấn'.normalize('NFC')));
          assert.ok(timingsDisk.chapters.some((c) => c.title === 'Chương 1 — Giới thiệu'.normalize('NFC')));
          assert.ok(timingsDisk.beats.some((b) => b.label === expectedBeatName && b.id === expectedBeatName));

          // ContentEditor: add Vietnamese NFC Text node + KaTeX Math node + chime Foley SFX cue
          await page.click('#content-add-node-btn');
          await waitUntil(() => page.evaluate(() => !document.getElementById('content-add-node-backdrop')?.hidden), 4_000);
          await setValueAndInput(page, '#content-add-id-input', 's20_vn_text');
          await setValueAndInput(page, '#content-add-text-input', 'Đạo hàm trực quan'.normalize('NFC'));
          await setValueAndInput(page, '#content-add-x-input', '0');
          await setValueAndInput(page, '#content-add-y-input', '-20');
          await page.click('#content-add-submit-btn');
          await waitUntil(() => page.evaluate(() => document.getElementById('content-add-node-backdrop')?.hidden === true), 6_000);

          await page.click('#content-add-node-btn');
          await waitUntil(() => page.evaluate(() => !document.getElementById('content-add-node-backdrop')?.hidden), 4_000);
          await page.click('#content-kind-math');
          await setValueAndInput(page, '#content-add-id-input', 's20_math_eq');
          await setValueAndInput(page, '#content-add-latex-input', '\\frac{d}{dx}x^2 = 2x');
          await setValueAndInput(page, '#content-add-x-input', '0');
          await setValueAndInput(page, '#content-add-y-input', '140');
          await page.click('#content-add-submit-btn');
          await waitUntil(() => page.evaluate(() => document.getElementById('content-add-node-backdrop')?.hidden === true), 6_000);
          await waitUntil(
            () => page.evaluate(() => Boolean(document.querySelector('#fm-math-layer [data-node-id="s20_math_eq"] .katex'))),
            6_000,
            40,
            'KaTeX math node rendered',
          );

          // Select math node & attach chime Foley SFX cue at 0.4s
          await waitUntil(
            () => page.evaluate(() => Boolean(document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="s20_math_eq"]'))),
            6_000,
            40,
            's20_math_eq row in bounds inspector',
          );
          await page.evaluate(() => {
            document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="s20_math_eq"]').click();
          });
          await waitUntil(
            () => page.evaluate(() => (
              Boolean(document.getElementById('content-sfx-preset-select'))
              && (document.getElementById('inspector-content-section')?.textContent || '').includes('s20_math_eq')
            )),
            6_000,
            40,
            'inspector content section bound to s20_math_eq',
          );
          await setValueAndInput(page, '#content-sfx-preset-select', 'chime');
          await setValueAndInput(page, '#content-sfx-time-input', '0.4');
          await page.evaluate(() => {
            const btn = document.getElementById('content-sfx-add-btn');
            btn?.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
          });
          await sleep(60);
          await page.click('#content-sfx-add-btn');
          try {
            await waitUntil(async () => {
              const exists = await fs.access(contentPath).then(() => true, () => false);
              if (!exists) return false;
              const c = JSON.parse(await fs.readFile(contentPath, 'utf8'));
              return (c.sfxCues || []).some((s) => s.preset === 'chime');
            }, 6_000, 40, 'chime SFX cue persisted');
          } catch (err) {
            const diag = await page.evaluate(() => {
              const btn = document.getElementById('content-sfx-add-btn');
              const r = btn?.getBoundingClientRect();
              const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
              return {
                errText: document.getElementById('content-inspector-error')?.textContent || '',
                statusText: document.getElementById('status-banner')?.textContent || '',
                presetVal: document.getElementById('content-sfx-preset-select')?.value || '',
                timeVal: document.getElementById('content-sfx-time-input')?.value || '',
                btnDisabled: btn?.disabled ?? null,
                hitId: hit?.id || hit?.tagName || null,
                sectionText: (document.getElementById('inspector-content-section')?.textContent || '').slice(0, 160),
              };
            }).catch(() => ({}));
            throw new Error(`${err.message}\nSFX diag: ${JSON.stringify(diag)}`);
          }

          // Scroll Inspector Content section into view & capture Stage Authoring screenshots (1440x900 VI + 800x600 VI)
          await page.evaluate(() => {
            const scrubber = document.getElementById('frame-scrubber');
            if (scrubber) {
              scrubber.value = '60';
              scrubber.dispatchEvent(new Event('input', { bubbles: true }));
            }
            document.getElementById('inspector-content-section')?.scrollIntoView?.({ block: 'start' });
          });
          await sleep(220);
          const checkStageLayout = async () => page.evaluate(() => {
            const topbar = document.querySelector('header.fm-toolbar, header[role="banner"]')?.getBoundingClientRect();
            const panel = document.getElementById('timeline-editor-panel')?.getBoundingClientRect();
            const transport = document.getElementById('stage-transport-bar')?.getBoundingClientRect();
            const track = document.getElementById('waveform-marker-track')?.getBoundingClientRect();
            const chips = Array.from(document.querySelectorAll('#waveform-marker-track .fm-wf-pin, #waveform-marker-track .fm-wf-marker'))
              .map((el) => {
                const r = el.getBoundingClientRect();
                return { text: el.textContent, left: r.left, right: r.right };
              })
              .sort((a, b) => a.left - b.left);
            const chipOverlaps = [];
            for (let i = 1; i < chips.length; i++) {
              if (chips[i].left < chips[i - 1].right - 0.5) {
                chipOverlaps.push({ a: chips[i - 1], b: chips[i] });
              }
            }
            const clippedChips = track
              ? chips.filter((c) => c.left < track.left - 1 || c.right > track.right + 1)
              : [];
            return {
              scrollW: document.documentElement.scrollWidth,
              clientW: document.documentElement.clientWidth,
              panelClearsTopbar: Boolean(panel && topbar && panel.top >= topbar.bottom - 1),
              panelClearsTransport: Boolean(panel && transport && panel.bottom <= transport.top + 1),
              topbarBottom: topbar?.bottom ?? -1,
              panelTop: panel?.top ?? -1,
              panelBottom: panel?.bottom ?? -1,
              panelHeight: panel?.height ?? 0,
              transportTop: transport?.top ?? -1,
              chipCount: chips.length,
              chipOverlaps,
              clippedChips,
              trackLeft: track?.left ?? -1,
              trackRight: track?.right ?? -1,
            };
          });

          const stageOverflow1440 = await checkStageLayout();
          assert.ok(stageOverflow1440.scrollW <= stageOverflow1440.clientW + 1, `Stage 1440x900 overflow: ${JSON.stringify(stageOverflow1440)}`);
          assert.equal(stageOverflow1440.panelClearsTopbar, true, `Timeline editor panel overlaps topbar at 1440x900: ${JSON.stringify(stageOverflow1440)}`);
          assert.equal(stageOverflow1440.panelClearsTransport, true, `Timeline editor panel overlaps transport bar at 1440x900: ${JSON.stringify(stageOverflow1440)}`);
          assert.equal(stageOverflow1440.chipOverlaps.length, 0, `Waveform marker chips overlap at 1440x900: ${JSON.stringify(stageOverflow1440.chipOverlaps)}`);
          assert.equal(stageOverflow1440.clippedChips.length, 0, `Waveform marker chips clip track bounds at 1440x900: ${JSON.stringify(stageOverflow1440)}`);
          await maybeCaptureScreenshot(page, screenshotDir, 'w11m6_stage_authoring_1440x900_vi.png');

          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 720,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(160);
          const stageOverflow1280 = await checkStageLayout();
          assert.ok(stageOverflow1280.scrollW <= stageOverflow1280.clientW + 1, `Stage 1280x720 overflow: ${JSON.stringify(stageOverflow1280)}`);
          assert.equal(stageOverflow1280.panelClearsTopbar, true, `Timeline editor panel overlaps topbar at 1280x720: ${JSON.stringify(stageOverflow1280)}`);
          assert.equal(stageOverflow1280.panelClearsTransport, true, `Timeline editor panel overlaps transport bar at 1280x720: ${JSON.stringify(stageOverflow1280)}`);
          assert.equal(stageOverflow1280.chipOverlaps.length, 0, `Waveform marker chips overlap at 1280x720: ${JSON.stringify(stageOverflow1280.chipOverlaps)}`);
          assert.equal(stageOverflow1280.clippedChips.length, 0, `Waveform marker chips clip track bounds at 1280x720: ${JSON.stringify(stageOverflow1280)}`);

          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 800,
            height: 600,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(220);
          const stageOverflow800 = await checkStageLayout();
          assert.ok(stageOverflow800.scrollW <= stageOverflow800.clientW + 1, `Stage 800x600 overflow: ${JSON.stringify(stageOverflow800)}`);
          assert.equal(stageOverflow800.panelClearsTopbar, true, `Timeline editor panel overlaps topbar at 800x600: ${JSON.stringify(stageOverflow800)}`);
          assert.equal(stageOverflow800.panelClearsTransport, true, `Timeline editor panel overlaps transport bar at 800x600: ${JSON.stringify(stageOverflow800)}`);
          assert.ok(stageOverflow800.panelHeight <= 205, `Timeline editor panel too tall at 800x600: ${stageOverflow800.panelHeight}px`);
          assert.equal(stageOverflow800.chipOverlaps.length, 0, `Waveform marker chips overlap at 800x600: ${JSON.stringify(stageOverflow800.chipOverlaps)}`);
          assert.equal(stageOverflow800.clippedChips.length, 0, `Waveform marker chips clip track bounds at 800x600: ${JSON.stringify(stageOverflow800)}`);
          await maybeCaptureScreenshot(page, screenshotDir, 'w11m6_stage_authoring_800x600_vi.png');

          // Restore 1440x900 for Undo/Redo check
          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(120);

          // Verify Undo reverts last edit (chime cue removed) and Redo restores it
          await waitUntil(() => page.evaluate(() => Boolean(document.getElementById('undo-btn') && !document.getElementById('undo-btn').disabled)), 5_000);
          await page.click('#undo-btn');
          await waitUntil(async () => {
            const c = JSON.parse(await fs.readFile(contentPath, 'utf8'));
            return !(c.sfxCues || []).some((s) => s.preset === 'chime');
          }, 6_000, 40, 'Undo removed chime SFX cue');

          await waitUntil(() => page.evaluate(() => Boolean(document.getElementById('redo-btn') && !document.getElementById('redo-btn').disabled)), 5_000);
          await page.click('#redo-btn');
          await waitUntil(async () => {
            const c = JSON.parse(await fs.readFile(contentPath, 'utf8'));
            return (c.sfxCues || []).some((s) => s.preset === 'chime');
          }, 6_000, 40, 'Redo restored chime SFX cue');

          // Confirm all authored content & NFC preserved
          const finalContent = JSON.parse(await fs.readFile(contentPath, 'utf8'));
          assert.ok(finalContent.addedNodes.some((n) => n.id === 's20_vn_text' && n.text === 'Đạo hàm trực quan'.normalize('NFC')));
          assert.ok(finalContent.addedNodes.some((n) => n.id === 's20_math_eq' && n.latex === '\\frac{d}{dx}x^2 = 2x'));
          assert.ok(finalContent.sfxCues.some((s) => s.preset === 'chime' && Math.abs((s.timeSec ?? s.time ?? 0) - 0.4) < 0.01));

          page.assertClean({ allowWarnings: false });
        }, { timeoutMs: 120_000 });

        // Close Studio before CLI render to free resources & avoid file watch interference
        await mcpClient.close().catch(() => {});
        mcpClient = null;
        if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
          await ctx.cli.killProcessTreeAsync(mcpChild.pid).catch(() => {});
        }
        mcpChild = null;
        await studio.close();
        studio = null;

        // Real CLI `fremion render <scenePath> --out <outMp4Path> --no-dedup` (note: bin/fremion.js uses --no-dedup)
        const renderRes = await ctx.cli.runFremion(
          ['render', scenePath, '--out', outMp4Path, '--no-dedup'],
          { timeoutMs: 120_000 },
        );
        assert.equal(
          renderRes.code,
          0,
          `fremion render failed (code=${renderRes.code}):\nstdout=${renderRes.stdout}\nstderr=${renderRes.stderr}`,
        );

        // Verify via ffprobe: 1920x1080 H.264 video + AAC 48kHz stereo audio
        const probe = await ctx.mediaProbe.probeMp4(outMp4Path);
        assert.equal(probe.width, 1920);
        assert.equal(probe.height, 1080);
        assert.equal(probe.videoCodec, 'h264');
        assert.equal(probe.audioCodec, 'aac');
        assert.equal(probe.sampleRate, 48000);
        assert.equal(probe.channels, 2);

        // Extract frame 60 & verify non-black pixels globally AND inside exact s20_vn_text / s20_math_eq bands
        const frameDir = path.join(ctx.tempDir, 'frames');
        const [frame60Path] = await ctx.mediaProbe.extractKeyframes(outMp4Path, [60], frameDir);
        const parsedFrame = await ctx.mediaProbe.parsePng(frame60Path);
        const pxStats = measureNonBlackPixels(parsedFrame, 18);
        assert.ok(
          pxStats.brightCount > 1000,
          `Expected non-black rendered frame pixels > 1000, got ${pxStats.brightCount}/${pxStats.total}`,
        );
        const countBandBright = (x0, y0, x1, y1, threshold = 24) => {
          const { width, height, rgbaBuffer } = parsedFrame;
          const cx0 = Math.max(0, Math.floor(x0));
          const cy0 = Math.max(0, Math.floor(y0));
          const cx1 = Math.min(width, Math.ceil(x1));
          const cy1 = Math.min(height, Math.ceil(y1));
          let count = 0;
          for (let y = cy0; y < cy1; y++) {
            for (let x = cx0; x < cx1; x++) {
              const o = (y * width + x) * 4;
              if (rgbaBuffer[o] > threshold || rgbaBuffer[o + 1] > threshold || rgbaBuffer[o + 2] > threshold) {
                count += 1;
              }
            }
          }
          return count;
        };
        // Stage origin is (960, 540): s20_vn_text (0, -20) -> (960, 520), s20_math_eq (0, +140) -> (960, 680)
        const vnTextBandCount = countBandBright(460, 460, 1460, 580);
        const mathEqBandCount = countBandBright(460, 600, 1460, 760);
        assert.ok(
          vnTextBandCount > 200,
          `Expected non-background pixels inside s20_vn_text band (960+x, 540-20), got ${vnTextBandCount}`,
        );
        assert.ok(
          mathEqBandCount > 200,
          `Expected non-background pixels inside s20_math_eq band (960+x, 540+140), got ${mathEqBandCount}`,
        );

        // Extract audio around chime cue (0.35s -> 0.95s) & verify non-silent RMS
        const ffmpegBin = ctx.toolchain.ffmpeg.path;
        assert.ok(ffmpegBin, 'Expected ffmpeg binary path from toolchain');
        const rmsStats = await computeAudioRmsWindow(ffmpegBin, outMp4Path, 0.35, 0.6);
        assert.ok(
          rmsStats.rms > 0.001,
          `Expected non-silent audio RMS around chime cue (0.35s..0.95s), got rms=${rmsStats.rms}, peak=${rmsStats.peak}`,
        );

        // Final invariant: hand-written scene.js is 100% byte-identical
        const finalSceneSha256 = sha256(await fs.readFile(scenePath));
        assert.equal(finalSceneSha256, origSceneSha256, 'Original scene.js must remain byte-identical!');
      } finally {
        process.off('exit', onProcessExit);
        if (mcpClient) await mcpClient.close().catch(() => {});
        if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
          await ctx.cli.killProcessTreeAsync(mcpChild.pid).catch(() => {});
        }
        if (studio) await studio.close().catch(() => {});
        await fs.rm(sceneDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
      }

      // Ensure no leftover temp dir in scenes/ and empty isolated session registry
      const sceneDirStillExists = await fs.access(sceneDir).then(() => true, () => false);
      assert.equal(sceneDirStillExists, false, `Leftover temp scene directory: ${sceneDir}`);
      const regExists = await fs.access(registryPath).then(() => true, () => false);
      if (regExists) {
        const regJson = JSON.parse(await fs.readFile(registryPath, 'utf8'));
        assert.equal((regJson.sessions || []).length, 0, 'Expected Studio close to unregister session');
      }
    },
  },
];
