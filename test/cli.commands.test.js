import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parsePngBuffer } from '../src/qa/visual-auditor.js';
import { probeMedia } from '../src/render/ffmpeg-muxer.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const FREMION_BIN = path.join(REPO_ROOT, 'bin', 'fremion.js');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

async function runCli(args, { cwd = REPO_ROOT, timeoutMs = 360_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [FREMION_BIN, ...args], {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (process.platform === 'win32' && child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5000,
          });
        } catch {
          // ignore
        }
      } else {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      reject(new Error(`CLI timed out after ${timeoutMs}ms: ${JSON.stringify(args)}\n${stderr}`));
    }, timeoutMs);

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

async function assertPortClosed(port) {
  await new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.once('connect', () => {
      sock.destroy();
      reject(new Error(`Port 127.0.0.1:${port} remained open`));
    });
    sock.once('error', () => resolve());
  });
}

async function assertFileAbsent(filePath) {
  await assert.rejects(() => fs.access(filePath), { code: 'ENOENT' });
}

function makeCleanSceneSource({ id = 'cli-test-scene', durationInFrames = 30, violation = null } = {}) {
  const titleColor = violation === 'contrast' ? "'#121216'" : 'PALETTE.inkPure';
  const eqY = violation === 'overlap' ? -120 : 40;
  return `import { PALETTE, TextNode, MathExpr, TimelineRuler } from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = ${durationInFrames};
export const defaultProps = {};

export async function setup(ctx) {
  const { stage, timeline, audio, renderGate } = ctx;
  const heading = new TextNode({
    id: 'heading',
    text: 'Đạo hàm & Cát tuyến'.normalize('NFC'),
    x: 0,
    y: -120,
    fontSize: 48,
    color: ${titleColor},
    opacity: 1,
    renderGate,
  });
  const eq = new MathExpr({
    id: 'equation',
    latex: "f'(x) = \\\\lim_{h \\\\to 0} \\\\frac{f(x+h)-f(x)}{h}",
    x: 0,
    y: ${eqY},
    fontSize: 40,
    color: PALETTE.inkPure,
    opacity: 1,
    renderGate,
  });
  const ruler = new TimelineRuler({
    id: 'cli_ruler',
    timeline,
    durationSec: durationInFrames / fps,
    chapters: [{ title: 'CHƯƠNG 1'.normalize('NFC'), time: 0 }],
  });
  stage.add(heading, eq);
  stage.addHud(ruler);
  timeline.to(heading, { y: -125 }, { at: 0, duration: 0.4, ease: 'expo.out' });
  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx({ time: 0.05, preset: 'chime', volume: 0.55, seed: 11 });
  }
}

export function evaluate(_frame, _ctx) {}
export default { id, width, height, fps, durationInFrames, defaultProps, setup, evaluate };
`;
}

function makeValidBrief() {
  return {
    id: 'cli_brief_vi',
    title: 'Định lý Giá trị Trung bình'.normalize('NFC'),
    language: 'vi',
    fps: 60,
    width: 1920,
    height: 1080,
    hookParadox: 'Khi vận tốc trung bình bằng vận tốc tức thời.'.normalize('NFC'),
    accentBudget: ['#EAB308', '#60A5FA'],
    chapters: [{ id: 'ch_01', title: 'NHẬP ĐỀ'.normalize('NFC'), startSec: 0 }],
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0,
        end: 2.0,
        narration: 'Đạo hàm tại một điểm đo tốc độ biến thiên tức thời.'.normalize('NFC'),
        visualIntent: "Formula f'(x) centered over #060608",
        latex: "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h}",
        sfx: ['chime'],
      },
    ],
  };
}

function makeValidBoard() {
  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements: [
      {
        id: 'frame_shot_1',
        type: 'frame',
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        angle: 0,
        opacity: 100,
        name: 'Shot 1',
        isDeleted: false,
      },
      {
        id: 'deleted_ghost',
        type: 'rectangle',
        x: 200,
        y: 200,
        width: 100,
        height: 100,
        angle: 0,
        opacity: 100,
        isDeleted: true,
      },
      {
        id: 'txt_vi',
        type: 'text',
        x: 560,
        y: 220,
        width: 800,
        height: 64,
        angle: 0,
        strokeColor: '#FFFFFF',
        backgroundColor: 'transparent',
        opacity: 100,
        text: 'Giải tích Hàm số'.normalize('NFD'),
        originalText: 'Giải tích Hàm số'.normalize('NFD'),
        fontSize: 40,
        fontFamily: 1,
        textAlign: 'center',
        verticalAlign: 'middle',
        frameId: 'frame_shot_1',
        isDeleted: false,
        customData: {
          fremion: { nodeType: 'TextNode', nodeId: 'txt_vi', enterAt: 0, duration: 0.5, ease: 'expo.out' },
        },
      },
      {
        id: 'math_1',
        type: 'text',
        x: 560,
        y: 440,
        width: 800,
        height: 100,
        angle: 0,
        strokeColor: '#F5F5F7',
        backgroundColor: 'transparent',
        opacity: 100,
        text: '$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$',
        originalText: '$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$',
        fontSize: 40,
        fontFamily: 3,
        textAlign: 'center',
        verticalAlign: 'middle',
        frameId: 'frame_shot_1',
        isDeleted: false,
        customData: {
          fremion: { nodeType: 'MathExpr', nodeId: 'math_1', enterAt: 0.2, duration: 0.6 },
        },
      },
    ],
    appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
    files: {},
  };
}

test('CLI global parsing: --help / -h / help exit 0; unknown command, unknown flag, and missing flag values exit 1 with no partial outputs', async () => {
  await withTempDir('fm-cli-parse-', async (dir) => {
    for (const helpArgs of [['--help'], ['-h'], ['help'], ['render', '--help']]) {
      const res = await runCli(helpArgs);
      assert.equal(res.code, 0, `Expected exit 0 for ${JSON.stringify(helpArgs)}, got ${res.code}: ${res.stderr}`);
      assert.match(res.stdout, /Usage:/i);
      assert.match(res.stdout, /--crf <0\.\.51>/);
    }

    const scenePath = path.join(dir, 'scene.js');
    await fs.writeFile(scenePath, makeCleanSceneSource(), 'utf8');
    const neverOut = path.join(dir, 'never-created.mp4');
    const neverThumb = path.join(dir, 'never-thumb.png');

    const failCases = [
      ['empty-args', [], /command|usage/i],
      ['unknown-subcommand', ['bogus-cmd'], /unknown|command|usage/i],
      ['unknown-global-flag', ['--bogus-flag'], /unknown|option|usage/i],
      ['unknown-flag', ['render', scenePath, '--out', neverOut, '--unknown-flag'], /unknown|flag|option/i],
      ['missing-flag-value-eof', ['render', scenePath, '--out'], /missing value|flag/i],
      ['missing-flag-value-before-flag', ['render', scenePath, '--out', '--fps', '60'], /missing value|flag/i],
      ['missing-out', ['render', scenePath], /--out|required|missing/i],
      ['missing-frame', ['thumbnail', scenePath, '--out', neverThumb], /--frame|required|missing/i],
      ['missing-thumb-out', ['thumbnail', scenePath, '--frame', '0'], /--out|required|missing/i],
    ];

    for (const [label, args, pattern] of failCases) {
      const res = await runCli(args);
      assert.notEqual(res.code, 0, `${label}: expected non-zero exit`);
      assert.match(res.stderr, pattern, `${label}: unexpected stderr:\n${res.stderr}`);
    }

    await assertFileAbsent(neverOut);
    await assertFileAbsent(neverThumb);
  });
});

test('fremion new rejects invalid names and non-empty dirs, and scaffolds a runnable project passing thumbnail and audit', async () => {
  await withTempDir('fm-cli-new-', async (dir) => {
    // Reject missing name, traversal, invalid chars
    for (const badArgs of [
      ['new'],
      ['new', ''],
      ['new', '../escape'],
      ['new', 'sub/dir'],
      ['new', '..'],
    ]) {
      const res = await runCli(badArgs, { cwd: dir });
      assert.notEqual(res.code, 0, `Expected failure for ${JSON.stringify(badArgs)}`);
    }

    // Reject existing non-empty directory without clobbering
    const existingDir = path.join(dir, 'occupied');
    await fs.mkdir(existingDir);
    const keepFile = path.join(existingDir, 'keep.txt');
    await fs.writeFile(keepFile, 'do-not-clobber', 'utf8');
    const occupiedRes = await runCli(['new', 'occupied'], { cwd: dir });
    assert.notEqual(occupiedRes.code, 0);
    assert.equal(await fs.readFile(keepFile, 'utf8'), 'do-not-clobber');

    // Scaffold fresh project
    const projName = 'demo-calculus';
    const newRes = await runCli(['new', projName], { cwd: dir });
    assert.equal(newRes.code, 0, `fremion new failed:\n${newRes.stderr}`);

    const projDir = path.join(dir, projName);
    const sceneFile = path.join(projDir, 'scene.js');
    const boardFile = path.join(projDir, 'storyboard.excalidraw');
    const briefFile = path.join(projDir, 'director-brief.json');

    const sceneSrc = await fs.readFile(sceneFile, 'utf8');
    assert.equal(/Math\.random\s*\(/.test(sceneSrc), false);
    assert.equal(/Georgia/i.test(sceneSrc), false);
    assert.equal(sceneSrc, sceneSrc.normalize('NFC'));

    const board = JSON.parse(await fs.readFile(boardFile, 'utf8'));
    assert.equal(board.type, 'excalidraw');
    assert.equal(board.version, 2);
    assert.ok(Array.isArray(board.elements) && board.elements.length > 0);

    const brief = JSON.parse(await fs.readFile(briefFile, 'utf8'));
    assert.equal(brief.fps, 60);
    assert.equal(brief.width, 1920);
    assert.equal(brief.height, 1080);

    // Run thumbnail & audit from outside repoRoot to verify file:// src/index.js import works anywhere
    const thumbOut = path.join(dir, 'scaffold-f0.png');
    const thumbRes = await runCli(['thumbnail', sceneFile, '--frame', '0', '--out', thumbOut], { cwd: dir });
    assert.equal(thumbRes.code, 0, `thumbnail on scaffold failed:\n${thumbRes.stderr}`);
    const png = parsePngBuffer(await fs.readFile(thumbOut));
    assert.equal(png.width, 1920);
    assert.equal(png.height, 1080);

    const auditOut = path.join(dir, 'scaffold-audit.json');
    const auditRes = await runCli(['audit', sceneFile, '--out', auditOut], { cwd: dir });
    assert.equal(auditRes.code, 0, `audit on scaffold failed:\n${auditRes.stderr}`);
    const report = JSON.parse(await fs.readFile(auditOut, 'utf8'));
    assert.equal(report.passed, true);
  });
});

test('fremion studio fails fast before binding port on bad scenes and serves 200 / when valid', async () => {
  await withTempDir('fm-cli-studio-', async (dir) => {
    const missingScene = path.join(dir, 'missing.js');
    const badSyntax = path.join(dir, 'syntax-err.js');
    const emptyContract = path.join(dir, 'empty.js');
    const validScene = path.join(dir, 'valid.js');

    await fs.writeFile(badSyntax, 'export const x = ;\n', 'utf8');
    await fs.writeFile(emptyContract, 'export default {};\n', 'utf8');
    await fs.writeFile(validScene, makeCleanSceneSource(), 'utf8');

    for (const bad of [missingScene, badSyntax, emptyContract]) {
      const port = await getFreePort();
      const res = await runCli(['studio', bad, '--port', String(port)], { timeoutMs: 15_000 });
      assert.notEqual(res.code, 0, `Expected non-zero exit for ${bad}`);
      await assertPortClosed(port);
    }

    const badPortRes = await runCli(['studio', validScene, '--port', '99999']);
    assert.notEqual(badPortRes.code, 0);

    // Start live Studio subprocess and verify HTTP 200 /
    const livePort = await getFreePort();
    const child = spawn(process.execPath, [FREMION_BIN, 'studio', validScene, '--port', String(livePort)], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    try {
      const deadline = Date.now() + 10_000;
      let readyUrl = null;
      while (Date.now() < deadline) {
        const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          const resp = await fetch(`http://127.0.0.1:${m[1]}/`).catch(() => null);
          if (resp && resp.status === 200) {
            await resp.arrayBuffer();
            readyUrl = `http://127.0.0.1:${m[1]}`;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      assert.ok(readyUrl, `Studio did not become ready. stdout=${stdout} stderr=${stderr}`);
      const apiRes = await fetch(`${readyUrl}/api/scene`);
      assert.equal(apiRes.status, 200);
      const sceneMeta = await apiRes.json();
      assert.equal(sceneMeta.width, 1920);
      assert.equal(sceneMeta.height, 1080);
    } finally {
      if (child.pid) {
        if (process.platform === 'win32') {
          try {
            execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true,
              timeout: 5000,
            });
          } catch {
            // ignore
          }
        } else {
          child.kill('SIGTERM');
        }
      }
    }
  });
});

test('fremion storyboard performs all 4 conversions and rejects invalid inputs without partial outputs', async () => {
  await withTempDir('fm-cli-sb-', async (dir) => {
    const boardIn = path.join(dir, 'board.excalidraw');
    const briefIn = path.join(dir, 'brief.json');
    const sceneFromBoard = path.join(dir, 'from-board.js');
    const boardFromBrief = path.join(dir, 'from-brief.excalidraw');
    const sceneFromBrief = path.join(dir, 'from-brief.mjs');
    const boardFromScene = path.join(dir, 'from-scene.excalidraw');

    await fs.writeFile(boardIn, JSON.stringify(makeValidBoard(), null, 2), 'utf8');
    await fs.writeFile(briefIn, JSON.stringify(makeValidBrief(), null, 2), 'utf8');

    // (a) .excalidraw -> .js
    const r1 = await runCli(['storyboard', boardIn, '--out', sceneFromBoard]);
    assert.equal(r1.code, 0, r1.stderr);
    await execFileAsync(process.execPath, ['--check', sceneFromBoard], { windowsHide: true });
    const s1 = await fs.readFile(sceneFromBoard, 'utf8');
    assert.equal(s1.includes('deleted_ghost'), false);
    assert.equal(s1, s1.normalize('NFC'));

    // (b) .json -> .excalidraw
    const r2 = await runCli(['storyboard', briefIn, '--out', boardFromBrief]);
    assert.equal(r2.code, 0, r2.stderr);
    const b2 = JSON.parse(await fs.readFile(boardFromBrief, 'utf8'));
    assert.equal(b2.type, 'excalidraw');
    assert.equal(b2.version, 2);

    // (c) .json -> .mjs
    const r3 = await runCli(['storyboard', briefIn, '--out', sceneFromBrief]);
    assert.equal(r3.code, 0, r3.stderr);
    await execFileAsync(process.execPath, ['--check', sceneFromBrief], { windowsHide: true });

    // (d) default-export-only .js wrapper -> .excalidraw
    const wrapperPath = path.join(dir, 'wrapper.js');
    await fs.writeFile(
      wrapperPath,
      `import base from ${JSON.stringify(pathToFileURL(sceneFromBoard).href)};\nexport default { ...base, defaultProps: {} };\n`,
      'utf8',
    );
    const r4 = await runCli(['storyboard', wrapperPath, '--out', boardFromScene]);
    assert.equal(r4.code, 0, r4.stderr);
    const b4 = JSON.parse(await fs.readFile(boardFromScene, 'utf8'));
    assert.equal(b4.type, 'excalidraw');
    assert.equal(b4.version, 2);
    assert.ok(b4.elements.length >= 2);

    // Error cases leave zero partial outputs
    const badExtOut = path.join(dir, 'bad.png');
    const rBadExt = await runCli(['storyboard', boardIn, '--out', badExtOut]);
    assert.notEqual(rBadExt.code, 0);
    await assertFileAbsent(badExtOut);

    const badJsonIn = path.join(dir, 'bad-brief.json');
    const badJsonOut = path.join(dir, 'bad-brief-out.js');
    await fs.writeFile(badJsonIn, '{ broken', 'utf8');
    const rBadJson = await runCli(['storyboard', badJsonIn, '--out', badJsonOut]);
    assert.notEqual(rBadJson.code, 0);
    await assertFileAbsent(badJsonOut);
  });
});

test('fremion thumbnail enforces strict frame bounds and renders deterministic PNGs', async () => {
  await withTempDir('fm-cli-thumb-', async (dir) => {
    const scenePath = path.join(dir, 'scene.js');
    await fs.writeFile(scenePath, makeCleanSceneSource({ durationInFrames: 30 }), 'utf8');

    for (const badFrame of ['-1', '30', '999', '1.5', 'abc']) {
      const outPng = path.join(dir, `bad-${badFrame}.png`);
      const res = await runCli(['thumbnail', scenePath, '--frame', badFrame, '--out', outPng]);
      assert.notEqual(res.code, 0, `Expected failure for --frame ${badFrame}`);
      await assertFileAbsent(outPng);
    }

    const out0 = path.join(dir, 'f0.png');
    const outLast = path.join(dir, 'f29.png');
    const r0 = await runCli(['thumbnail', scenePath, '--frame', '0', '--out', out0]);
    assert.equal(r0.code, 0, r0.stderr);
    const rLast = await runCli(['thumbnail', scenePath, '--frame', '29', '--out', outLast]);
    assert.equal(rLast.code, 0, rLast.stderr);

    assert.equal(parsePngBuffer(await fs.readFile(out0)).width, 1920);
    assert.equal(parsePngBuffer(await fs.readFile(outLast)).height, 1080);
  });
});

test('fremion audit writes --out JSON even when audit fails and skips --out on missing scene/mp4', async () => {
  await withTempDir('fm-cli-audit-', async (dir) => {
    const missingScene = path.join(dir, 'missing.js');
    const missingOut = path.join(dir, 'missing-report.json');
    const rMissing = await runCli(['audit', missingScene, '--out', missingOut]);
    assert.notEqual(rMissing.code, 0);
    await assertFileAbsent(missingOut);

    const cleanScene = path.join(dir, 'clean.js');
    await fs.writeFile(cleanScene, makeCleanSceneSource({ durationInFrames: 30 }), 'utf8');
    const missingMp4Out = path.join(dir, 'missing-mp4-report.json');
    const rMissingMp4 = await runCli([
      'audit',
      cleanScene,
      '--mp4',
      path.join(dir, 'nope.mp4'),
      '--out',
      missingMp4Out,
    ]);
    assert.notEqual(rMissingMp4.code, 0);
    await assertFileAbsent(missingMp4Out);

    // Passing audit
    const passReportPath = path.join(dir, 'pass-report.json');
    const rPass = await runCli(['audit', cleanScene, '--out', passReportPath]);
    assert.equal(rPass.code, 0, rPass.stderr);
    const passReport = JSON.parse(await fs.readFile(passReportPath, 'utf8'));
    assert.equal(passReport.passed, true);

    // Failing audit STILL writes --out JSON and exits 1
    const failScene = path.join(dir, 'fail-overlap.js');
    await fs.writeFile(failScene, makeCleanSceneSource({ durationInFrames: 30, violation: 'overlap' }), 'utf8');
    const failReportPath = path.join(dir, 'fail-report.json');
    const rFail = await runCli(['audit', failScene, '--out', failReportPath]);
    assert.equal(rFail.code, 1, `Expected exit 1 on failing audit, got ${rFail.code}`);
    assert.match(rFail.stderr, /overlap|fail|violation/i);
    const failReport = JSON.parse(await fs.readFile(failReportPath, 'utf8'));
    assert.equal(failReport.passed, false);
    assert.ok(failReport.violations.some((v) => v.rule === 'overlap' && v.severity === 'error'));
  });
});

test('fremion render rejects odd dims and non-positive bounds, and renders valid MP4 verified by probeMedia + audit --mp4', async () => {
  await withTempDir('fm-cli-render-', async (dir) => {
    const scenePath = path.join(dir, 'scene.js');
    await fs.writeFile(scenePath, makeCleanSceneSource({ durationInFrames: 24 }), 'utf8');

    for (const [label, extra] of [
      ['odd', ['--width', '1921', '--height', '1081']],
      ['zero-w', ['--width', '0', '--height', '1080']],
      ['zero-fps', ['--fps', '0']],
      ['neg-fps', ['--fps', '-30']],
    ]) {
      const badMp4 = path.join(dir, `${label}.mp4`);
      const res = await runCli(['render', scenePath, '--out', badMp4, ...extra]);
      assert.notEqual(res.code, 0, `${label}: expected non-zero exit`);
      await assertFileAbsent(badMp4);
    }

    const outMp4720 = path.join(dir, 'rendered-720p30.mp4');
    const rRender720 = await runCli([
      'render',
      scenePath,
      '--out',
      outMp4720,
      '--width',
      '1280',
      '--height',
      '720',
      '--fps',
      '30',
    ]);
    assert.equal(rRender720.code, 0, `render 720p30 failed:\n${rRender720.stderr}`);

    const probe720 = await probeMedia(outMp4720);
    assert.equal(probe720.hasVideo, true);
    assert.equal(probe720.hasAudio, true);
    assert.equal(probe720.width, 1280);
    assert.equal(probe720.height, 720);
    assert.ok(Math.abs(probe720.fps - 30) <= 0.05, `Expected fps ~30, got ${probe720.fps}`);
    assert.equal(probe720.videoCodec, 'h264');
    assert.equal(probe720.audioCodec, 'aac');
    assert.equal(probe720.sampleRate, 48000);
    assert.equal(probe720.channels, 2);
    assert.ok(probe720.avSyncDelta <= 0.1, `avSyncDelta too high: ${probe720.avSyncDelta}`);

    const outMp4 = path.join(dir, 'rendered-1080p60.mp4');
    const rRender = await runCli(['render', scenePath, '--out', outMp4]);
    assert.equal(rRender.code, 0, `render 1080p60 failed:\n${rRender.stderr}`);

    const probe = await probeMedia(outMp4);
    assert.equal(probe.width, 1920);
    assert.equal(probe.height, 1080);
    assert.ok(Math.abs(probe.fps - 60) <= 0.05, `Expected fps ~60, got ${probe.fps}`);

    const mp4AuditReport = path.join(dir, 'mp4-audit.json');
    const rMp4Audit = await runCli(['audit', scenePath, '--mp4', outMp4, '--out', mp4AuditReport]);
    assert.equal(rMp4Audit.code, 0, `audit --mp4 failed:\n${rMp4Audit.stderr}`);
    const parsedReport = JSON.parse(await fs.readFile(mp4AuditReport, 'utf8'));
    assert.equal(parsedReport.passed, true);
  });
});
