/**
 * Tier 4 Opaque-Box E2E Verification — Wave 12 Complete 12-System Creative Suite (`W12-M9`, `ADR-063`)
 *
 * Exercises ALL 12 Wave 12 Creative Systems + MCP `10` resources / `46` tools (`v1.13.0`)
 * + responsive `#workspace-mode-toggle` single-line visual audit (`1440×900`, `1280×720`, `800×600`, `VI` & `EN`)
 * + real CLI `fremion render --no-dedup` MP4/`ffprobe`/pixel parity preserving `scene.js` byte-for-byte
 * inside an isolated temporary workspace (`projectsRoot`, `packagesRoot`, `userLibraryRoot`, `sessionRegistryPath`).
 *
 * Optional visual audit captures via `FREMION_CAPTURE_SCREENSHOT_DIR`:
 *   - `w12m9_home_ledger_1440x900_vi.png`
 *   - `w12m9_stage_suite_1440x900_vi.png`
 *   - `w12m9_stage_suite_1280x720_en.png`
 *   - `w12m9_stage_suite_800x600_vi.png`
 */

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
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

async function waitUntil(fn, timeoutMs = 15_000, intervalMs = 50, label = 'condition') {
  const deadline = performance.now() + timeoutMs;
  let lastErr;
  while (performance.now() < deadline) {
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

function measureNonBlackPixels(parsedPng, threshold = 18) {
  const { width, height, rgbaBuffer } = parsedPng;
  let brightCount = 0;
  const total = width * height;
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    if (rgbaBuffer[o] > threshold || rgbaBuffer[o + 1] > threshold || rgbaBuffer[o + 2] > threshold) {
      brightCount += 1;
    }
  }
  return {
    brightCount,
    total,
    ratio: total > 0 ? brightCount / total : 0,
  };
}

function countBandMatchingPixels(parsedPng, x0, y0, x1, y1, predicate) {
  const { width, height, rgbaBuffer } = parsedPng;
  const cx0 = Math.max(0, Math.floor(x0));
  const cy0 = Math.max(0, Math.floor(y0));
  const cx1 = Math.min(width, Math.ceil(x1));
  const cy1 = Math.min(height, Math.ceil(y1));
  let count = 0;
  for (let y = cy0; y < cy1; y += 1) {
    for (let x = cx0; x < cx1; x += 1) {
      const o = (y * width + x) * 4;
      if (predicate(rgbaBuffer[o], rgbaBuffer[o + 1], rgbaBuffer[o + 2], rgbaBuffer[o + 3])) {
        count += 1;
      }
    }
  }
  return count;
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
  for (let i = 0; i < sampleCount; i += 1) {
    const s = stdout.readFloatLE(i * 4);
    if (Number.isFinite(s)) {
      sumSq += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
  }
  return { rms: Math.sqrt(sumSq / sampleCount), peak, sampleCount };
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
    call(method, params = {}, timeoutMs = 25_000) {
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
      } catch {
        // ignore close errors
      }
    },
  };
}

async function maybeCaptureScreenshot(page, screenshotDir, fileName) {
  if (!screenshotDir) return;
  await fs.mkdir(screenshotDir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(screenshotDir, fileName), Buffer.from(shot.data, 'base64'));
}

async function assertApiJson(url, opts = {}, expectedStatus = 200, label = url) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  assert.equal(res.status, expectedStatus, `${label}: expected HTTP ${expectedStatus}, got ${res.status} (${text.slice(0, 400)})`);
  return json;
}

async function checkModeToggleSingleLine(page, label) {
  const metrics = await page.evaluate(() => {
    const toggle = document.getElementById('workspace-mode-toggle');
    if (!toggle) return { found: false };
    const buttons = Array.from(toggle.querySelectorAll('button')).filter((b) => b.offsetParent !== null);
    const tops = buttons.map((b) => b.getBoundingClientRect().top);
    const minTop = tops.length ? Math.min(...tops) : 0;
    const maxTop = tops.length ? Math.max(...tops) : 0;
    const wrappedButtons = [];
    for (const b of buttons) {
      const r = b.getBoundingClientRect();
      const span = b.querySelector('span') || b;
      const range = document.createRange();
      range.selectNodeContents(span);
      const lineRects = Array.from(range.getClientRects()).filter((cr) => cr.width > 0.5 && cr.height > 0.5);
      if (lineRects.length > 1 || r.height > 40 || b.scrollWidth > b.clientWidth + 1) {
        wrappedButtons.push({
          id: b.id,
          text: b.textContent?.trim(),
          lineCount: lineRects.length,
          height: r.height,
          scrollW: b.scrollWidth,
          clientW: b.clientWidth,
        });
      }
    }
    const toggleRect = toggle.getBoundingClientRect();
    return {
      found: true,
      buttonCount: buttons.length,
      rowSpreadPx: maxTop - minTop,
      wrappedButtons,
      toggleScrollW: toggle.scrollWidth,
      toggleClientW: toggle.clientWidth,
      toggleRight: toggleRect.right,
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
      locale: document.documentElement.dataset.fmLocale || document.documentElement.lang,
    };
  });
  assert.equal(metrics.found, true, `${label}: #workspace-mode-toggle missing`);
  const expectedButtonCount = metrics.innerWidth <= 1180 ? 4 : 8;
  assert.equal(
    metrics.buttonCount,
    expectedButtonCount,
    `${label}: expected ${expectedButtonCount} visible mode buttons (innerWidth=${metrics.innerWidth}), got ${metrics.buttonCount}`,
  );
  assert.ok(metrics.rowSpreadPx <= 2, `${label}: #workspace-mode-toggle buttons wrapped across rows (${metrics.rowSpreadPx}px spread)`);
  assert.deepEqual(metrics.wrappedButtons, [], `${label}: #workspace-mode-toggle button text wrapped/clipped: ${JSON.stringify(metrics.wrappedButtons)}`);
  assert.ok(metrics.toggleScrollW <= metrics.toggleClientW + 1, `${label}: #workspace-mode-toggle overflows horizontally (${metrics.toggleScrollW} > ${metrics.toggleClientW})`);
  assert.ok(metrics.docScrollW <= metrics.docClientW + 1, `${label}: viewport horizontal overflow (${metrics.docScrollW} > ${metrics.docClientW})`);
  return metrics;
}

export const tests = [
  {
    id: 'S21',
    tier: 4,
    feature: 'Wave 12 Creative Suite (12 Systems)',
    name: 'All 12 Wave 12 systems + MCP 10/46 (v1.13.0) + Wave 13 seams + responsive VI/EN single-line audit + real fremion render --no-dedup parity',
    timeoutMs: 300_000,
    async run(ctx) {
      const screenshotDir = process.env.FREMION_CAPTURE_SCREENSHOT_DIR || '';
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-s21-w12-'));
      const projectsRoot = path.join(tmpRoot, 'projects');
      const packagesRoot = path.join(tmpRoot, 'packages');
      const userLibraryRoot = path.join(tmpRoot, 'user-lib');
      const registryPath = path.join(tmpRoot, 'sessions.json');
      const outMp4Path = path.join(tmpRoot, 's21-wave12-render.mp4');
      const repoUserLibPath = path.join(ctx.repoRoot, '.fremion-library');
      const bootScenePath = path.join(ctx.repoRoot, 'scenes', 'wave1-physics-math', 'scene.js');

      const repoLibExistedBefore = fsSync.existsSync(repoUserLibPath);

      await fs.mkdir(projectsRoot, { recursive: true });
      await fs.mkdir(packagesRoot, { recursive: true });
      await fs.mkdir(userLibraryRoot, { recursive: true });
      // Link src/ at tmpRoot/src so projects/<slug>/scene.js resolves ../../src/index.js cleanly
      // with ZERO symlinks inside projects/<slug>/ (required by deterministic USTAR packager).
      await fs.symlink(
        path.join(ctx.repoRoot, 'src'),
        path.join(tmpRoot, 'src'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      const desktopToken = `s21-desk-${crypto.randomBytes(8).toString('hex')}`;
      const agentToken = `s21-agent-${crypto.randomBytes(8).toString('hex')}`;
      const projectSlug = 's21-suite-demo';
      const projectDir = path.join(projectsRoot, projectSlug);
      const scenePath = path.join(projectDir, 'scene.js');
      const shotBPath = path.join(projectDir, 'shot-b.js');

      const mainSceneSource = [
        "import { PALETTE, StickCharacterRig, TextNode, Rectangle, Circle, TimelineRuler } from '../../src/index.js';",
        `export const id = ${JSON.stringify(projectSlug)};`,
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 90;',
        'export async function setup({ stage, timeline }) {',
        "  const panel = new Rectangle({ id: 's21_panel', x: 0, y: 110, width: 760, height: 420, fill: '#18181F', fillOpacity: 1, stroke: '#27272A', strokeWidth: 2 });",
        "  const accent = new Circle({ id: 's21_accent', x: 260, y: 20, radius: 36, fill: '#EAB308', fillOpacity: 1, stroke: '#F5F5F7', strokeWidth: 2 });",
        "  const title = new TextNode({ id: 's21_title', text: 'Tổ hợp Sáng tạo Wave 12'.normalize('NFC'), x: 0, y: -320, fontSize: 54, color: PALETTE.inkPure, opacity: 1 });",
        "  const hero = new StickCharacterRig({ id: 's21_hero', x: -80, y: 120, height: 320, strokeWidth: 7, showAccentBand: true, accentColor: '#EAB308', expression: 'neutral', pose: 'idle' });",
        "  const ruler = new TimelineRuler({ id: 's21_ruler', timeline, durationSec: 1.5, chapters: [{ title: 'CHƯƠNG 1'.normalize('NFC'), time: 0 }] });",
        '  stage.add(panel);',
        '  stage.add(accent);',
        '  stage.add(title);',
        '  stage.add(hero);',
        '  stage.addHud(ruler);',
        "  timeline.to(title, { y: -340 }, { at: 0, duration: 0.5, ease: 'expo.out' });",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n').normalize('NFC');

      const shotBSource = [
        "import { PALETTE, TextNode } from '../../src/index.js';",
        "export const id = 's21-shot-b';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 60;',
        'export function setup({ stage }) {',
        "  stage.add(new TextNode({ id: 's21_b_title', text: 'Cảnh B — Chuỗi liên tiếp'.normalize('NFC'), x: 0, y: 0, fontSize: 48, color: PALETTE.inkPure }));",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n').normalize('NFC');

      let studio = null;
      let mcpChild = null;
      let mcpClient = null;
      const onProcessExit = () => {
        try {
          if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
            mcpChild.kill();
          }
        } catch {
          // ignore cleanup failure
        }
        try {
          fsSync.rmSync(tmpRoot, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      };
      process.once('exit', onProcessExit);

      try {
        // 1. Launch real Studio server in isolated workspace + real stdio MCP server (10/46, v1.13.0)
        studio = await startStudioServer(bootScenePath, {
          port: 0,
          host: '127.0.0.1',
          watch: false,
          desktopMode: true,
          desktopToken,
          agentToken,
          projectsRoot,
          packagesRoot,
          userLibraryRoot,
          sessionRegistryPath: registryPath,
        });

        const humanHeaders = {
          'Content-Type': 'application/json',
          Origin: studio.url,
          'X-Fremion-Token': studio.csrfToken,
          'X-Fremion-Desktop-Token': desktopToken,
        };
        const readHeaders = {
          'X-Fremion-Agent-Token': agentToken,
        };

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
          clientInfo: { name: 's21-e2e-client', version: '1.0.0' },
        });
        assert.equal(initRes.protocolVersion, '2024-11-05');
        assert.equal(initRes.serverInfo?.name, 'fremion-studio-mcp');
        assert.equal(initRes.serverInfo?.version, '1.13.0');
        mcpClient.notify('notifications/initialized', {});

        const resList = await mcpClient.call('resources/list', {});
        const resUris = (resList.resources || []).map((r) => r.uri);
        assert.equal(resUris.length, 10, `Expected 10 MCP resources, got ${resUris.length}: ${resUris.join(', ')}`);
        for (const reqUri of ['fremion://projects', 'fremion://character-motion', 'fremion://board']) {
          assert.ok(resUris.includes(reqUri), `Missing MCP resource ${reqUri}`);
        }

        const toolList = await mcpClient.call('tools/list', {});
        const toolNames = (toolList.tools || []).map((t) => t.name);
        assert.equal(toolNames.length, 46, `Expected 46 MCP tools, got ${toolNames.length}: ${toolNames.join(', ')}`);
        for (const reqTool of [
          'studio_project_create',
          'studio_project_open',
          'studio_project_checkpoint',
          'studio_project_integrity',
          'studio_project_package',
          'studio_character_get_rig',
          'studio_character_set_pose',
          'studio_character_add_keyframe',
          'studio_character_apply_action',
          'studio_character_save_pose',
          'studio_character_capture_preview',
        ]) {
          assert.ok(toolNames.includes(reqTool), `Missing MCP tool ${reqTool}`);
        }

        // System 12: Create managed project via MCP, populate rich rig scene + shot-b, open, checkpoint, integrity, package
        const createCall = await mcpClient.call('tools/call', {
          name: 'studio_project_create',
          arguments: {
            slug: projectSlug,
            title: 'Dự án Tổ hợp Wave 12'.normalize('NFC'),
            description: 'Kiểm thử toàn diện 12 hệ thống sáng tạo Wave 12.'.normalize('NFC'),
            template: 'blank',
            aspect: '16:9',
            fps: 60,
            locale: 'vi',
            tags: ['wave12', 's21'],
          },
        });
        assert.equal(createCall.isError, undefined, `studio_project_create failed: ${JSON.stringify(createCall)}`);
        const createPayload = JSON.parse(createCall.content[0].text);
        assert.equal(createPayload.project?.projectId, projectSlug);

        await fs.writeFile(scenePath, mainSceneSource, 'utf8');
        await fs.writeFile(shotBPath, shotBSource, 'utf8');
        const origSceneSha256 = sha256(await fs.readFile(scenePath));

        const openCall = await mcpClient.call('tools/call', {
          name: 'studio_project_open',
          arguments: { projectId: projectSlug },
        });
        assert.equal(openCall.isError, undefined, `studio_project_open failed: ${JSON.stringify(openCall)}`);

        const ckptCall = await mcpClient.call('tools/call', {
          name: 'studio_project_checkpoint',
          arguments: {
            projectId: projectSlug,
            action: 'create',
            name: 'Bản chốt ban đầu S21'.normalize('NFC'),
            note: 'Trước khi áp dụng sidecar Wave 12.'.normalize('NFC'),
          },
        });
        assert.equal(ckptCall.isError, undefined, `studio_project_checkpoint failed: ${JSON.stringify(ckptCall)}`);
        const ckptPayload = JSON.parse(ckptCall.content[0].text);
        assert.ok(ckptPayload.checkpoint?.id, 'Expected checkpoint ID');

        const integrityCall = await mcpClient.call('tools/call', {
          name: 'studio_project_integrity',
          arguments: { projectId: projectSlug },
        });
        assert.equal(integrityCall.isError, undefined, `studio_project_integrity failed: ${JSON.stringify(integrityCall)}`);
        const integrityPayload = JSON.parse(integrityCall.content[0].text);
        assert.equal(integrityPayload.healthy, true, `Project integrity failed: ${JSON.stringify(integrityPayload)}`);

        const dryPkgCall = await mcpClient.call('tools/call', {
          name: 'studio_project_package',
          arguments: { projectId: projectSlug, dryRun: true },
        });
        assert.equal(dryPkgCall.isError, undefined, `dryRun studio_project_package failed: ${JSON.stringify(dryPkgCall)}`);
        const dryPkg = JSON.parse(dryPkgCall.content[0].text);
        assert.equal(dryPkg.dryRun, true);

        const realPkgCallA = await mcpClient.call('tools/call', {
          name: 'studio_project_package',
          arguments: { projectId: projectSlug, dryRun: false },
        });
        assert.equal(realPkgCallA.isError, undefined, `studio_project_package failed: ${JSON.stringify(realPkgCallA)}`);
        const realPkgA = JSON.parse(realPkgCallA.content[0].text);
        assert.ok(realPkgA.sha256 && /^[a-f0-9]{64}$/.test(realPkgA.sha256), 'Expected valid SHA-256 on packaged archive');
        assert.ok(fsSync.existsSync(realPkgA.archivePath), `Archive missing at ${realPkgA.archivePath}`);

        const realPkgCallB = await mcpClient.call('tools/call', {
          name: 'studio_project_package',
          arguments: { projectId: projectSlug, dryRun: false },
        });
        const realPkgB = JSON.parse(realPkgCallB.content[0].text);
        assert.equal(realPkgA.sha256, realPkgB.sha256, 'Deterministic USTAR .tar.gz export SHA-256 must match across runs');

        // System 7: Create 2-shot sequence plan & verify render-plan + continuity
        const seqCurrent = await assertApiJson(
          `${studio.url}/api/projects/${projectSlug}/sequence`,
          { headers: readHeaders },
          200,
          'GET sequence',
        );
        const seqSave = await assertApiJson(
          `${studio.url}/api/projects/${projectSlug}/sequence`,
          {
            method: 'PUT',
            headers: humanHeaders,
            body: JSON.stringify({
              schema: 'fremion.sequence/v1',
              seq: seqCurrent.sequence.seq,
              projectId: projectSlug,
              title: 'Chuỗi S21 — Hai cảnh'.normalize('NFC'),
              fps: 60,
              nextIdNum: 4,
              chapters: [{ id: 'ch_1', title: 'Hồi 1'.normalize('NFC'), color: '#EAB308', order: 0, collapsed: false, notes: '' }],
              shots: [
                {
                  id: 'shot_1',
                  title: 'Cảnh 1 — Chính'.normalize('NFC'),
                  sceneRelPath: 'scene.js',
                  chapterId: 'ch_1',
                  order: 0,
                  durationFrames: 90,
                  inFrame: 0,
                  outFrame: 90,
                  fps: 60,
                  transitionIn: { type: 'cut', durationFrames: 0 },
                  status: 'draft',
                  tags: ['s21'],
                  notes: '',
                  goal: '',
                  thumbnailHint: '',
                  templateUsed: 'blank',
                },
                {
                  id: 'shot_2',
                  title: 'Cảnh 2 — Kết'.normalize('NFC'),
                  sceneRelPath: 'shot-b.js',
                  chapterId: 'ch_1',
                  order: 1,
                  durationFrames: 60,
                  inFrame: 0,
                  outFrame: 60,
                  fps: 60,
                  transitionIn: { type: 'fade', durationFrames: 12 },
                  status: 'draft',
                  tags: ['s21'],
                  notes: '',
                  goal: '',
                  thumbnailHint: '',
                  templateUsed: null,
                },
              ],
            }),
          },
          200,
          'PUT sequence',
        );
        assert.equal(seqSave.sequence.shots.length, 2);

        const renderPlanRes = await assertApiJson(
          `${studio.url}/api/projects/${projectSlug}/sequence/render-plan`,
          { headers: readHeaders },
          200,
          'GET sequence render-plan',
        );
        const plan = renderPlanRes.renderPlan;
        assert.equal(plan?.shotCount, 2, `Expected 2 shots in render plan: ${JSON.stringify(plan)}`);
        assert.equal(plan.shots.length, 2);
        assert.equal(plan.shots[0].startFrame, 0);
        assert.equal(plan.shots[0].endFrame, 90);
        assert.equal(plan.shots[1].overlapFrames, 12);
        assert.ok(plan.shots[1].startFrame > plan.shots[0].startFrame, 'Expected monotonic shot startFrame');
        assert.equal(plan.totalFrames, 138, `Expected 90 + 60 - 12 = 138 totalFrames, got ${plan.totalFrames}`);

        const continuityRes = await assertApiJson(
          `${studio.url}/api/projects/${projectSlug}/sequence/continuity`,
          { headers: readHeaders },
          200,
          'GET sequence continuity',
        );
        assert.equal(continuityRes.ok, true, `Expected continuity audit ok: ${JSON.stringify(continuityRes)}`);

        // Open real Headless Chrome CDP UI on Home Ledger (`/?view=home`) at 1440×900 VI
        await ctx.browser.withPage(`${studio.url}/?view=home`, async (page) => {
          await page.send('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await waitUntil(() => page.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 20_000, 50, 'fmReady home');
          await waitUntil(
            () => page.evaluate((slug) => (
              !document.getElementById('project-home-workspace')?.hidden
              && Boolean(document.querySelector(`#home-project-list [data-project-id="${slug}"]`))
            ), projectSlug),
            12_000,
            50,
            'Home Ledger lists created project',
          );
          await sleep(220);
          await checkModeToggleSingleLine(page, 'Home 1440x900 VI');
          await maybeCaptureScreenshot(page, screenshotDir, 'w12m9_home_ledger_1440x900_vi.png');
          page.assertClean({ allowWarnings: false });

          // System 11: Preview & Playback Theater — A/B split-wipe + Loop I/O
          await page.click('#mode-preview-btn');
          await waitUntil(
            () => page.evaluate(() => Boolean(document.getElementById('preview-workspace') && !document.getElementById('preview-workspace').hidden)),
            8_000,
            40,
            'Preview Theater visible',
          );
          await sleep(160);
          await page.click('#preview-capture-a-btn');
          await waitUntil(
            () => page.evaluate(() => {
              const wipe = document.getElementById('preview-wipe-range');
              const divider = document.getElementById('preview-wipe-divider');
              return Boolean(wipe && !wipe.hidden && wipe.offsetParent !== null && divider && !divider.hidden);
            }),
            5_000,
            40,
            'Preview A/B wipe slider & divider visible',
          );
          await page.evaluate(() => {
            const wipe = document.getElementById('preview-wipe-range');
            wipe.value = '35';
            wipe.dispatchEvent(new Event('input', { bubbles: true }));
          });
          assert.equal(await page.evaluate(() => document.getElementById('preview-wipe-range')?.value), '35');
          await page.click('#preview-set-in');
          await page.click('#preview-step-fwd');
          await page.click('#preview-step-fwd');
          await page.click('#preview-set-out');
          await page.click('#preview-loop-btn');
          const loopPressed = await page.evaluate(() => document.getElementById('preview-loop-btn')?.getAttribute('aria-pressed'));
          assert.equal(loopPressed, 'true', 'Expected Preview Loop I/O active');

          // Switch to Stage mode and install lightweight SSE event counter to assert zero `scene-reloaded` on camera/workspace mutations
          await page.click('#mode-stage-btn');
          await waitUntil(
            () => page.evaluate(() => (
              !document.getElementById('fm-workspace-main')?.hidden
              && Boolean(document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="s21_hero"]'))
            )),
            12_000,
            50,
            'Stage active with s21_hero',
          );

          // Track real SSE `scene-reloaded` events via fetch listener in parallel Node stream
          let sceneReloadEvents = 0;
          const sseAbort = new AbortController();
          const sseTask = (async () => {
            try {
              const sseRes = await fetch(`${studio.url}/api/events`, { signal: sseAbort.signal });
              const reader = sseRes.body.getReader();
              const dec = new TextDecoder();
              let buf = '';
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                const chunks = buf.split('\n\n');
                buf = chunks.pop() || '';
                for (const c of chunks) {
                  if (/^event:\s*scene-reloaded$/m.test(c)) {
                    sceneReloadEvents += 1;
                  }
                }
              }
            } catch {
              // expected on abort
            }
          })();
          await sleep(120);

          // System 1 (Object & Layer Workspace) & System 8 (Visual Composition & Layout Tools)
          // Note: opacity & Foley SFX live in scene.content.json; visibility/lock/group/guides/grid/safeZones live in scene.workspace.json
          await assertApiJson(
            `${studio.url}/api/content`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({
                content: {
                  version: 1,
                  nodeOverrides: {
                    s21_panel: { opacity: 0.9 },
                  },
                  sfxCues: [
                    { id: 's21_chime', preset: 'chime', timeSec: 0.35, volume: 0.65, pan: 0 },
                  ],
                },
              }),
            },
            200,
            'POST /api/content opacity + chime SFX',
          );
          const buildWsPayload = (accentHidden) => ({
            groups: [
              {
                id: 'grp_s21_focus',
                name: 'Nhóm Trọng tâm'.normalize('NFC'),
                parentGroupId: null,
                memberNodeIds: ['s21_panel', 's21_accent'],
                collapsed: false,
                locked: false,
                hidden: false,
                order: 0,
              },
            ],
            nodeStates: {
              s21_accent: {
                locked: true,
                hidden: accentHidden,
                zOrder: 10,
                label: 'Điểm nhấn vàng'.normalize('NFC'),
                pivot: { x: 0, y: 0, preset: 'MC' },
              },
            },
            guides: {
              unit: 'px',
              locked: false,
              items: [{ id: 'g_h1', axis: 'y', pos: 0 }],
            },
            layoutGrid: {
              preset: 'thirds',
              visible: true,
              snapToGrid: true,
              snapToGuides: true,
              snapToObjects: false,
              gridStep: 20,
            },
            safeZones: {
              editorial: true,
              titleSafe: true,
              actionSafe: false,
              rulerReserve: true,
              aspectCrop: 'none',
            },
          });
          // Toggle hidden=true first, verify persisted & live SSE, then restore hidden=false
          await assertApiJson(
            `${studio.url}/api/workspace`,
            { method: 'PATCH', headers: humanHeaders, body: JSON.stringify(buildWsPayload(true)) },
            200,
            'PATCH /api/workspace hidden=true',
          );
          const wsHiddenRead = await assertApiJson(`${studio.url}/api/workspace`, { headers: readHeaders }, 200, 'GET /api/workspace hidden=true');
          assert.equal(wsHiddenRead.workspace.nodeStates.s21_accent.hidden, true);
          const wsRes = await assertApiJson(
            `${studio.url}/api/workspace`,
            { method: 'PATCH', headers: humanHeaders, body: JSON.stringify(buildWsPayload(false)) },
            200,
            'PATCH /api/workspace hidden=false',
          );
          assert.equal(wsRes.workspace.layoutGrid.preset, 'thirds');
          assert.equal(wsRes.workspace.groups[0].id, 'grp_s21_focus');
          const wsRead = await assertApiJson(`${studio.url}/api/workspace`, { headers: readHeaders }, 200, 'GET /api/workspace');
          assert.equal(wsRead.workspace.nodeStates.s21_accent.locked, true);
          assert.equal(wsRead.workspace.nodeStates.s21_accent.hidden, false);
          assert.equal(wsRead.workspace.guides.items.length, 1);

          // Assert Stage DOM reflects workspace group, layout grid, guide line & safe zones
          await waitUntil(
            () => page.evaluate(() => Boolean(
              document.querySelector('#w12-groups-list [data-w12-group-id="grp_s21_focus"]')
              && document.querySelectorAll('#w12-composition-overlay .fm-w12-grid-line').length >= 4
              && document.querySelector('#w12-composition-overlay [data-w12-guide-id="g_h1"]')
              && document.querySelector('#w12-composition-overlay [data-w12-safe-zone="editorial"]'),
            )),
            8_000,
            50,
            'Stage DOM reflects workspace group, grid, guide & safe zone',
          );

          // System 2 (Asset Manager v2 — actual route `/api/assets/v2`)
          const assetIndex = await assertApiJson(
            `${studio.url}/api/assets/v2?projectId=${encodeURIComponent(projectSlug)}`,
            { headers: readHeaders },
            200,
            'GET /api/assets/v2',
          );
          assert.ok(Array.isArray(assetIndex.assets) && assetIndex.assets.length > 0, 'Expected indexed workspace assets');

          // System 9 (Reusable Components — project scope keeps repo root .fremion-library untouched)
          const compCreated = await assertApiJson(
            `${studio.url}/api/components`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({
                projectId: projectSlug,
                scope: 'project',
                id: 's21_callout',
                name: 'Thẻ ghi chú S21'.normalize('NFC'),
                category: 'callout',
                tags: ['s21'],
                rootSpec: {
                  kind: 'text',
                  text: 'Thành phần tái sử dụng'.normalize('NFC'),
                  fontSize: 28,
                  fontFamily: 'Be Vietnam Pro',
                  color: '#EAB308',
                  align: 'center',
                  x: 0,
                  y: 365,
                  enterAt: 0,
                },
                overridableProps: ['text', 'color', 'x', 'y'],
              }),
            },
            201,
            'POST /api/components',
          );
          assert.equal(compCreated.component.id, 's21_callout');
          const compInserted = await assertApiJson(
            `${studio.url}/api/components/s21_callout/insert`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({
                projectId: projectSlug,
                scope: 'project',
                nodeId: 's21_comp_inst',
                commit: true,
              }),
            },
            200,
            'POST /api/components/s21_callout/insert',
          );
          assert.equal(compInserted.committed, true);
          assert.equal(compInserted.nodeSpec.id, 's21_comp_inst');

          // System 10 (Design System Manager + banned-font HTTP 400 rejection + $token resolution)
          const bannedFont = ['G', 'eorgia'].join('');
          const dsBanned = await assertApiJson(
            `${studio.url}/api/design-system`,
            {
              method: 'PATCH',
              headers: humanHeaders,
              body: JSON.stringify({
                projectId: projectSlug,
                textStyles: {
                  title: {
                    id: 'title',
                    name: 'Title',
                    extends: null,
                    fontFamily: bannedFont,
                    fontSize: 48,
                    fontWeight: 700,
                    letterSpacing: 0,
                    lineHeight: 1.2,
                    align: 'left',
                    colorToken: '$inkPrimary',
                  },
                },
              }),
            },
            400,
            'PATCH /api/design-system banned font rejection',
          );
          assert.equal(dsBanned.ok, false);

          const dsPatched = await assertApiJson(
            `${studio.url}/api/design-system`,
            {
              method: 'PATCH',
              headers: humanHeaders,
              body: JSON.stringify({
                projectId: projectSlug,
                palette: { accentPrimary: '#14B8A6' },
                styleBindings: {
                  s21_title: { styleId: 'display', kind: 'text', localOverrides: { color: '$accentPrimary' } },
                },
              }),
            },
            200,
            'PATCH /api/design-system theme token',
          );
          assert.equal(dsPatched.designSystem.palette.accentPrimary, '#14B8A6');
          assert.equal(dsPatched.designSystem.styleBindings.s21_title.localOverrides.color, '$accentPrimary');

          // Confirm component insertion preserved existing sfxCues & nodeOverrides in scene.content.json
          const contentAfterInsert = JSON.parse(await fs.readFile(path.join(projectDir, 'scene.content.json'), 'utf8'));
          assert.ok((contentAfterInsert.sfxCues || []).some((c) => c.id === 's21_chime' && c.preset === 'chime'), 'Component insert must preserve sfxCues');
          assert.equal(contentAfterInsert.nodeOverrides?.s21_panel?.opacity, 0.9, 'Component insert must preserve nodeOverrides');

          // System 3 (Camera Director Workspace — 2D keyframe + Wave 13 3D seam + live overlay update, zero scene-reloaded)
          await page.click('#w12-toggle-camera-overlay-btn');
          await waitUntil(
            () => page.evaluate(() => {
              const svg = document.getElementById('w12-camera-path-overlay');
              return Boolean(svg && !svg.hasAttribute('hidden') && svg.querySelector('.fm-w12-cam-frustum'));
            }),
            6_000,
            40,
            'Camera Director overlay visible',
          );
          const camPathBefore = await page.evaluate(() => document.querySelector('#w12-camera-path-overlay .fm-w12-cam-path-line')?.getAttribute('d') || '');

          const camLoaded = await assertApiJson(`${studio.url}/api/camera`, { headers: readHeaders }, 200, 'GET /api/camera');
          const mainCam = structuredClone(camLoaded.camera.cameras[0]);
          mainCam.projection = 'perspective3d';
          mainCam.framing = {
            ...mainCam.framing,
            focalMm: 50,
            aspectRatio: '16:9',
          };
          mainCam.camera3d = {
            controlMode: 'orbit',
            pos3d: [0, -8, 3],
            target3d: [0, 0, 0],
            up3d: [0, 0, 1],
            fovDeg: 42,
            near: 0.1,
            far: 1000,
            orbit: { azimuthDeg: 35, elevationDeg: 20, distance: 8 },
          };
          const camPatched = await assertApiJson(
            `${studio.url}/api/camera`,
            {
              method: 'PATCH',
              headers: humanHeaders,
              body: JSON.stringify({
                enabled: true,
                cameras: [mainCam],
              }),
            },
            200,
            'PATCH /api/camera Wave 13 seam',
          );
          assert.equal(camPatched.camera.enabled, true);
          assert.equal(camPatched.camera.cameras[0].projection, 'perspective3d');
          assert.equal(camPatched.camera.cameras[0].framing.focalMm, 50);
          assert.equal(camPatched.camera.cameras[0].camera3d.orbit.azimuthDeg, 35);

          await assertApiJson(
            `${studio.url}/api/camera/keyframes`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({ cameraId: mainCam.id, frame: 0, x: 0, y: 0, zoom: 1.0, rotation: 0, easing: 'linear', pathMode: 'linear' }),
            },
            201,
            'POST /api/camera/keyframes f0',
          );
          await assertApiJson(
            `${studio.url}/api/camera/keyframes`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({ cameraId: mainCam.id, frame: 60, x: 0, y: -12, zoom: 1.05, rotation: 0, easing: 'power2.out', pathMode: 'linear' }),
            },
            201,
            'POST /api/camera/keyframes f60',
          );
          await waitUntil(
            () => page.evaluate((prev) => {
              const d = document.querySelector('#w12-camera-path-overlay .fm-w12-cam-path-line')?.getAttribute('d') || '';
              return Boolean(d && d !== prev && d.includes('L '));
            }, camPathBefore),
            6_000,
            40,
            'Camera overlay trajectory path updated live',
          );
          await sleep(140);
          assert.equal(sceneReloadEvents, 0, `Expected zero scene-reloaded SSE events during workspace/camera edits, got ${sceneReloadEvents}`);
          sseAbort.abort();
          await sseTask;
          // Hide camera overlay before responsive audit screenshots so Stage artwork stays crisp
          await page.click('#w12-toggle-camera-overlay-btn');

          // System 4 (Character Motion Designer via real stdio MCP + Wave 13 fremion.motion/v2 seam + PNG preview)
          const getRigCall = await mcpClient.call('tools/call', {
            name: 'studio_character_get_rig',
            arguments: { rigId: 's21_hero' },
          });
          assert.equal(getRigCall.isError, undefined, `studio_character_get_rig failed: ${JSON.stringify(getRigCall)}`);

          const setPoseCall = await mcpClient.call('tools/call', {
            name: 'studio_character_set_pose',
            arguments: {
              rigId: 's21_hero',
              pose: { shoulderR: 1.15, elbowR: 0.45 },
              expression: 'excited',
              space: '2.5d',
            },
          });
          assert.equal(setPoseCall.isError, undefined, `studio_character_set_pose failed: ${JSON.stringify(setPoseCall)}`);

          const addKfCall = await mcpClient.call('tools/call', {
            name: 'studio_character_add_keyframe',
            arguments: {
              rigId: 's21_hero',
              frame: 30,
              pose: { shoulderR: 1.65, elbowR: 0.2 },
              easing: 'power3.out',
            },
          });
          assert.equal(addKfCall.isError, undefined, `studio_character_add_keyframe failed: ${JSON.stringify(addKfCall)}`);

          const applyActionCall = await mcpClient.call('tools/call', {
            name: 'studio_character_apply_action',
            arguments: {
              rigId: 's21_hero',
              actionId: 'wave',
              startFrame: 0,
              durationFrames: 60,
              loop: true,
            },
          });
          assert.equal(applyActionCall.isError, undefined, `studio_character_apply_action failed: ${JSON.stringify(applyActionCall)}`);

          const savePoseCall = await mcpClient.call('tools/call', {
            name: 'studio_character_save_pose',
            arguments: {
              name: 'Chào mừng S21'.normalize('NFC'),
              pose: { shoulderR: 1.8, elbowR: 0.3 },
              scope: 'project',
            },
          });
          assert.equal(savePoseCall.isError, undefined, `studio_character_save_pose failed: ${JSON.stringify(savePoseCall)}`);

          await assertApiJson(
            `${studio.url}/api/motion/layers`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({
                rigId: 's21_hero',
                name: 'Lớp tay S21'.normalize('NFC'),
                mode: 'additive',
                weight: 0.75,
                boneGroup: 'arms',
                keyframes: [{ id: 'kf_s21_layer_30', frame: 30, pose: { shoulderL: -0.5 }, easing: 'power2.out' }],
              }),
            },
            201,
            'POST /api/motion/layers',
          );

          await assertApiJson(
            `${studio.url}/api/motion/characters/s21_hero/constraints`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({
                jointConstraints: {
                  elbowR: { minAngle: 0.1, maxAngle: 2.2, twistLimit: 0.4, rule: 'hinge' },
                },
              }),
            },
            200,
            'POST motion jointConstraints',
          );

          const motionCheck = await assertApiJson(`${studio.url}/api/motion`, { headers: readHeaders }, 200, 'GET /api/motion');
          const heroChar = (motionCheck.motion.characters || []).find((c) => c.rigId === 's21_hero');
          assert.ok(heroChar, 'Expected s21_hero in fremion.motion/v2 sidecar');
          assert.equal(heroChar.space, '2.5d');
          assert.equal(heroChar.jointConstraints?.elbowR?.maxAngle, 2.2);
          assert.ok((heroChar.layers || []).length >= 1, 'Expected additive motion layer persisted');

          const charPreviewCall = await mcpClient.call('tools/call', {
            name: 'studio_character_capture_preview',
            arguments: { frame: 30, rigId: 's21_hero' },
          }, 45_000);
          assert.equal(charPreviewCall.isError, undefined, `studio_character_capture_preview failed: ${JSON.stringify(charPreviewCall)}`);
          const charImgBlock = (charPreviewCall.content || []).find((c) => c.type === 'image');
          assert.ok(charImgBlock && charImgBlock.mimeType === 'image/png' && charImgBlock.data, 'Expected PNG image block from studio_character_capture_preview');
          const charPngBuf = Buffer.from(charImgBlock.data, 'base64');
          const charPngDims = parsePngDimensions(charPngBuf);
          assert.ok(charPngDims.width >= 320 && charPngDims.height >= 180, `Unexpected preview dimensions: ${JSON.stringify(charPngDims)}`);
          const charPreviewPath = path.join(tmpRoot, 'char-preview.png');
          await fs.writeFile(charPreviewPath, charPngBuf);
          const charPxStats = measureNonBlackPixels(await ctx.mediaProbe.parsePng(charPreviewPath), 18);
          assert.ok(charPxStats.brightCount > 500, `Expected non-blank character preview PNG pixels > 500, got ${charPxStats.brightCount}`);

          // System 5 (Render Manager: two real PNG thumbnails at different frames + deterministic compare)
          const qA = await assertApiJson(
            `${studio.url}/api/render-queue/jobs`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({ presetId: 'png-thumbnail', scope: 'frame', frame: 0, width: 640, height: 360 }),
            },
            201,
            'enqueue thumbnail A',
          );
          const qB = await assertApiJson(
            `${studio.url}/api/render-queue/jobs`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({ presetId: 'png-thumbnail', scope: 'frame', frame: 45, width: 640, height: 360 }),
            },
            201,
            'enqueue thumbnail B',
          );
          const jobIdA = qA.createdJobs[0].id;
          const jobIdB = qB.createdJobs[0].id;
          await waitUntil(async () => {
            const rq = await assertApiJson(`${studio.url}/api/render-queue`, { headers: readHeaders }, 200, 'poll render-queue');
            const hA = (rq.queue.history || []).find((h) => h.id === jobIdA);
            const hB = (rq.queue.history || []).find((h) => h.id === jobIdB);
            if (hA?.status === 'failed' || hB?.status === 'failed') {
              throw new Error(`Render queue job failed: A=${JSON.stringify(hA)} B=${JSON.stringify(hB)}`);
            }
            return hA?.status === 'completed' && hB?.status === 'completed';
          }, 60_000, 200, 'Render Manager thumbnail jobs completed');

          const cmpRes = await assertApiJson(
            `${studio.url}/api/render-queue/compare`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({ jobIdA, jobIdB }),
            },
            200,
            'POST /api/render-queue/compare',
          );
          assert.equal(cmpRes.comparison.jobA.outputExists, true);
          assert.equal(cmpRes.comparison.jobB.outputExists, true);
          assert.ok(cmpRes.comparison.jobA.sha256 && cmpRes.comparison.jobB.sha256);
          assert.notEqual(
            cmpRes.comparison.jobA.sha256,
            cmpRes.comparison.jobB.sha256,
            'Expected distinct SHA-256 checksums for thumbnails rendered at frame 0 vs frame 45',
          );

          // System 6 (Workspace Customization: 6 built-in presets + custom preset CRUD + Ctrl+K preset switching)
          const wsLayouts = await assertApiJson(`${studio.url}/api/workspace-layouts`, { headers: readHeaders }, 200, 'GET /api/workspace-layouts');
          const builtInIds = (wsLayouts.workspaceLayouts?.presets || []).filter((p) => p.builtIn === true).map((p) => p.id);
          assert.equal(builtInIds.length, 6, `Expected 6 built-in layout presets, got ${builtInIds.join(', ')}`);
          for (const pid of ['default', 'storyboard', 'character-animation', 'camera-layout', 'preview-review', 'production']) {
            assert.ok(builtInIds.includes(pid), `Missing built-in preset ${pid}`);
          }
          const customCreated = await assertApiJson(
            `${studio.url}/api/workspace-layouts/presets`,
            {
              method: 'POST',
              headers: humanHeaders,
              body: JSON.stringify({
                name: 'S21 Tùy biến'.normalize('NFC'),
                scope: 'user',
                layout: { panes: { leftWidth: 260, rightWidth: 340, timelineHeight: 200 } },
              }),
            },
            201,
            'POST custom layout preset',
          );
          const customPresetId = customCreated.preset.id;
          await assertApiJson(
            `${studio.url}/api/workspace-layouts/presets/${encodeURIComponent(customPresetId)}`,
            {
              method: 'PATCH',
              headers: humanHeaders,
              body: JSON.stringify({ name: 'S21 Tùy biến v2'.normalize('NFC'), scope: 'user' }),
            },
            200,
            'PATCH custom layout preset',
          );
          await assertApiJson(
            `${studio.url}/api/workspace-layouts/presets/${encodeURIComponent(customPresetId)}?scope=user`,
            { method: 'DELETE', headers: humanHeaders },
            200,
            'DELETE custom layout preset',
          );

          // Ctrl+K instant preset switch: Default -> Production -> Default
          const runPalettePreset = async (presetId) => {
            await page.evaluate((pid) => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
              const inp = document.getElementById('command-palette-input');
              if (!inp) throw new Error('Command palette input missing');
              inp.value = pid;
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              const item = document.querySelector(`#command-palette-list .fm-palette-item[data-command-id="ws-preset-${pid}"]`);
              if (!item) {
                const seen = Array.from(document.querySelectorAll('#command-palette-list .fm-palette-item')).map((e) => e.dataset.commandId);
                throw new Error(`Command palette item ws-preset-${pid} not found (seen: ${seen.join(', ')})`);
              }
              item.click();
            }, presetId);
          };
          await runPalettePreset('production');
          await waitUntil(
            () => page.evaluate(() => document.getElementById('right-tab-qa')?.getAttribute('aria-selected') === 'true'),
            6_000,
            40,
            'Production preset activated QA tab',
          );
          await runPalettePreset('default');
          await waitUntil(
            () => page.evaluate(() => document.getElementById('right-tab-inspector')?.getAttribute('aria-selected') === 'true'),
            6_000,
            40,
            'Default preset restored Inspector tab',
          );

          // Seek Stage to frame 30 for crisp audit captures
          await page.evaluate(() => {
            const scrub = document.getElementById('frame-scrubber');
            if (scrub) {
              scrub.value = '30';
              scrub.dispatchEvent(new Event('input', { bubbles: true }));
            }
          });
          await sleep(250);

          // Responsive single-line `#workspace-mode-toggle` audit across 1440×900, 1280×720, 800×600 (VI & EN)
          await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
          await sleep(160);
          await checkModeToggleSingleLine(page, 'Stage 1440x900 VI');
          await maybeCaptureScreenshot(page, screenshotDir, 'w12m9_stage_suite_1440x900_vi.png');

          await page.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
          await waitUntil(() => page.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 4_000, 30, 'locale EN');
          await sleep(160);
          await checkModeToggleSingleLine(page, 'Stage 1440x900 EN');
          const enUiCheck = await page.evaluate(() => ({
            statusText: document.getElementById('status-banner')?.textContent?.trim() || '',
            rigCountText: document.getElementById('character-rig-count-pill')?.textContent?.trim() || '',
          }));
          assert.equal(enUiCheck.statusText, 'Workspace layout applied.', `Expected re-localized EN status banner, got "${enUiCheck.statusText}"`);
          assert.equal(enUiCheck.rigCountText, '1 rig', `Expected singular EN rig count pill, got "${enUiCheck.rigCountText}"`);

          await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
          await sleep(180);
          await checkModeToggleSingleLine(page, 'Stage 1280x720 EN');
          await maybeCaptureScreenshot(page, screenshotDir, 'w12m9_stage_suite_1280x720_en.png');

          await page.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
          await waitUntil(() => page.evaluate(() => document.documentElement.dataset.fmLocale === 'vi'), 4_000, 30, 'locale VI');
          await sleep(160);
          await checkModeToggleSingleLine(page, 'Stage 1280x720 VI');

          await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
          await sleep(220);
          await checkModeToggleSingleLine(page, 'Stage 800x600 VI');
          const zoomClearance = await page.evaluate(() => {
            const box = document.getElementById('stage-scale-box')?.getBoundingClientRect();
            const bar = document.getElementById('w12-viewport-zoom-bar')?.getBoundingClientRect();
            if (!box || !bar) return { found: false };
            const disjoint = bar.left >= box.right - 1
              || bar.right <= box.left + 1
              || bar.top >= box.bottom - 1
              || bar.bottom <= box.top + 1;
            return {
              found: true,
              disjoint,
              boxW: box.width,
              boxH: box.height,
              barRight: bar.right,
              boxLeft: box.left,
              boxRight: box.right,
              boxBottom: box.bottom,
              barLeft: bar.left,
              barTop: bar.top,
              barBottom: bar.bottom,
            };
          });
          assert.equal(zoomClearance.found, true, 'Missing stage-scale-box or w12-viewport-zoom-bar at 800x600');
          assert.equal(zoomClearance.disjoint, true, `800x600 zoom bar overlaps Stage preview: ${JSON.stringify(zoomClearance)}`);
          assert.ok(zoomClearance.boxW > 180 && zoomClearance.boxH > 100, `800x600 Stage preview shrunk too small: ${JSON.stringify(zoomClearance)}`);
          assert.ok(zoomClearance.barRight <= 801, `800x600 zoom bar overflows right edge: ${JSON.stringify(zoomClearance)}`);
          await maybeCaptureScreenshot(page, screenshotDir, 'w12m9_stage_suite_800x600_vi.png');

          await page.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
          await waitUntil(() => page.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 4_000, 30, 'locale EN 800');
          await sleep(160);
          await checkModeToggleSingleLine(page, 'Stage 800x600 EN');

          page.assertClean({ allowWarnings: false });
        }, { timeoutMs: 180_000 });

        // Close MCP & Studio before CLI render
        await mcpClient.close().catch(() => {});
        mcpClient = null;
        if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
          await ctx.cli.killProcessTreeAsync(mcpChild.pid).catch(() => {});
        }
        mcpChild = null;
        await studio.close();
        studio = null;

        // Verify all Wave 12 sidecars exist on disk before CLI render
        for (const sidecarFile of [
          'scene.content.json',
          'scene.workspace.json',
          'design-system.json',
          'scene.camera.json',
          'scene.motion.json',
        ]) {
          assert.equal(fsSync.existsSync(path.join(projectDir, sidecarFile)), true, `Expected active sidecar ${sidecarFile}`);
        }

        // 8. Real CLI `fremion render --no-dedup` parity & `scene.js` byte-for-byte invariance
        const renderRes = await ctx.cli.runFremion(
          ['render', scenePath, '--out', outMp4Path, '--no-dedup'],
          { timeoutMs: 150_000 },
        );
        assert.equal(
          renderRes.code,
          0,
          `fremion render failed (code=${renderRes.code}):\nstdout=${renderRes.stdout}\nstderr=${renderRes.stderr}`,
        );

        const probe = await ctx.mediaProbe.probeMp4(outMp4Path);
        assert.equal(probe.width, 1920);
        assert.equal(probe.height, 1080);
        assert.equal(probe.videoCodec, 'h264');
        assert.equal(probe.hasAudio, true, 'Expected AAC audio stream from chime SFX cue');
        assert.equal(probe.audioCodec, 'aac');
        assert.equal(probe.sampleRate, 48000);
        assert.equal(probe.channels, 2);
        assert.ok(probe.fps >= 59.5 && probe.fps <= 60.5, `Expected 60fps, got ${probe.fps}`);
        if (Number.isFinite(probe.nbFrames)) {
          assert.equal(probe.nbFrames, 90, `Expected exactly 90 rendered frames, got ${probe.nbFrames}`);
        }

        const frameDir = path.join(tmpRoot, 'frames');
        const [frame30Path] = await ctx.mediaProbe.extractKeyframes(outMp4Path, [30], frameDir);
        const parsedFrame = await ctx.mediaProbe.parsePng(frame30Path);
        const pxStats = measureNonBlackPixels(parsedFrame, 18);
        assert.ok(pxStats.brightCount > 1000, `Expected non-black rendered frame pixels > 1000, got ${pxStats.brightCount}/${pxStats.total}`);

        // Verify Design System $accentPrimary (#14B8A6) teal resolved on centered s21_title
        const titleTealPx = countBandMatchingPixels(parsedFrame, 420, 110, 1500, 290, (r, g, b) => g > 100 && g > r + 35 && b > r + 25);
        assert.ok(titleTealPx > 200, `Expected teal $accentPrimary pixels in s21_title band, got ${titleTealPx}`);

        // Verify Reusable Component amber (#EAB308) text inserted via System 9 -> content.json
        const compAmberPx = countBandMatchingPixels(parsedFrame, 620, 855, 1300, 945, (r, g, b) => r > 150 && g > 110 && b < 100);
        assert.ok(compAmberPx > 100, `Expected amber component pixels in s21_comp_inst band, got ${compAmberPx}`);

        // Verify filled Circle s21_accent (fillOpacity: 1 -> amber #EAB308 disk near x=1220, y=560)
        const accentFillPx = countBandMatchingPixels(parsedFrame, 1140, 490, 1300, 650, (r, g, b) => r > 180 && g > 130 && b < 90);
        assert.ok(accentFillPx > 500, `Expected filled amber s21_accent circle pixels > 500, got ${accentFillPx}`);

        // Verify non-silent audio RMS around chime cue (0.35s..0.95s)
        const ffmpegBin = ctx.toolchain.ffmpeg.path;
        assert.ok(ffmpegBin, 'Expected ffmpeg binary path from toolchain');
        const rmsStats = await computeAudioRmsWindow(ffmpegBin, outMp4Path, 0.35, 0.6);
        assert.ok(
          rmsStats.rms > 0.001,
          `Expected non-silent audio RMS around chime cue (0.35s..0.95s), got rms=${rmsStats.rms}, peak=${rmsStats.peak}`,
        );

        // Hand-written scene.js MUST remain 100% byte-for-byte identical
        const finalSceneSha256 = sha256(await fs.readFile(scenePath));
        assert.equal(finalSceneSha256, origSceneSha256, 'Original scene.js SHA-256 changed!');
      } finally {
        process.off('exit', onProcessExit);
        if (mcpClient) await mcpClient.close().catch(() => {});
        if (mcpChild && mcpChild.exitCode === null && mcpChild.signalCode === null) {
          await ctx.cli.killProcessTreeAsync(mcpChild.pid).catch(() => {});
        }
        if (studio) await studio.close().catch(() => {});
        await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
      }

      // Confirm repo root .fremion-library was not created
      if (!repoLibExistedBefore) {
        assert.equal(
          fsSync.existsSync(repoUserLibPath),
          false,
          `S21 leaked .fremion-library into repo root: ${repoUserLibPath}`,
        );
      }
      assert.equal(fsSync.existsSync(tmpRoot), false, `Leftover temp workspace: ${tmpRoot}`);
    },
  },
];
