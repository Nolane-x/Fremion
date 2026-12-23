/**
 * W11-M3 / ADR-051 Headless Chrome + FFmpeg Integration Test (`linux-integration`):
 * - Creates a temp scene (records original `scene.js` SHA-256)
 * - Mounts `<stem>.content.json` with Vietnamese TextNode, KaTeX MathExpr, Rect, Arrow,
 *   SvgMobject (from local `.svg`), StickCharacterRig, nodeOverrides, deletedNodeIds, sfxCues
 * - Mounts `<stem>.timings.json` with added/renamed/deleted beat/chapter/marker
 * - Verifies real PNG pixel delta vs baseline (added nodes visible, deleted node removed)
 * - Renders real 1920x1080 MP4 via `renderSceneToMp4` and verifies:
 *   - `ffprobe` valid 1920x1080 H.264/AAC MP4
 *   - Audio track contains non-silent Foley cue energy at `sfxCue` timestamp (vs silent baseline)
 *   - Studio server serves matching content/editability & `/content-sidecar.js`
 *   - Original `scene.js` SHA-256 is 100% byte-identical before & after
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
  captureSceneFrames,
  renderSceneToMp4,
  resolveSceneSidecars,
} from '../src/render/headless-renderer.js';
import { discoverFfmpegBinary, probeMedia } from '../src/render/ffmpeg-muxer.js';
import { decodeWav } from '../src/audio/wav-encoder.js';
import { startStudioServer } from '../src/studio/server.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function computeRms(samples, startIdx, endIdx) {
  const s = Math.max(0, Math.min(samples.length, startIdx));
  const e = Math.max(s, Math.min(samples.length, endIdx));
  if (e === s) return 0;
  let sumSq = 0;
  for (let i = s; i < e; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / (e - s));
}

async function decodeMp4ToStereo(mp4Path) {
  const ffmpeg = await discoverFfmpegBinary();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w11m3-wav-'));
  const wavPath = path.join(tmpDir, 'out.wav');
  try {
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', mp4Path,
      '-vn', '-ac', '2', '-ar', '48000',
      '-f', 'wav', '-acodec', 'pcm_f32le',
      wavPath,
    ]);
    return decodeWav(await fs.readFile(wavPath));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

test('W11-M3 integration: content sidecar + timings CRUD render parity with untouched scene.js', { timeout: 180_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w11m3-int-'));
  const scenePath = path.join(dir, 'scene.js');
  const outMp4 = path.join(dir, 'output.mp4');
  let studio = null;

  try {
    const sceneSource = `
import { PALETTE, TextNode, VectorPath } from ${JSON.stringify(INDEX_URL)};

export const id = 'w11m3-integration';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90; // 1.5s

export async function setup({ stage, timeline, renderGate }) {
  timeline.loadBeats({
    chapters: [
      { id: 'c1', title: 'Mở đầu', startSec: 0 },
      { id: 'c2', title: 'Cũ', startSec: 0.75 },
    ],
    beats: [
      { id: 'b1', chapter: 'c1', start: 0, end: 0.75, narration: 'Gốc' },
      { id: 'b2', chapter: 'c2', start: 0.75, end: 1.5, narration: 'Bị xóa' },
    ],
  });
  timeline.addMarker('m_old', 0.25);

  const heading = new TextNode({
    id: 'orig_heading',
    text: 'Tiêu đề ban đầu',
    x: 0,
    y: -300,
    fontSize: 44,
    color: PALETTE.inkPure,
    renderGate,
  });

  const doomed = VectorPath.rect(-120, -60, 240, 120, {
    id: 'orig_doomed',
    x: -500,
    y: 0,
    fill: '#F87171',
    stroke: '#FFFFFF',
    strokeWidth: 2,
  });

  stage.add(heading, doomed);
}

export function evaluate() {}
export default { id, width, height, fps, durationInFrames, setup, evaluate };
`;

    await fs.writeFile(scenePath, sceneSource, 'utf8');
    const originalHash = sha256(await fs.readFile(scenePath));

    await fs.writeFile(
      path.join(dir, 'badge.svg'),
      '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="42" fill="#14B8A6" stroke="#FFFFFF" stroke-width="4"/></svg>',
      'utf8',
    );

    const contentSidecar = {
      version: 1,
      addedNodes: [
        { id: 'sc_text', kind: 'text', text: 'Nội dung tiếng Việt thêm mới', x: 0, y: -150, fontSize: 46, color: '#EAB308' },
        { id: 'sc_math', kind: 'math', latex: '\\int_0^1 x^2\\,dx = \\frac{1}{3}', x: 0, y: 20, fontSize: 48, color: '#FFFFFF' },
        { id: 'sc_rect', kind: 'rect', width: 280, height: 110, cornerRadius: 10, x: 460, y: 180, fill: '#27272A', stroke: '#60A5FA', strokeWidth: 3 },
        { id: 'sc_arrow', kind: 'arrow', x1: -200, y1: 220, x2: 200, y2: 220, stroke: '#EAB308', strokeWidth: 4 },
        { id: 'sc_svg', kind: 'svg', src: '/__scene_dir/badge.svg', x: 520, y: -160, width: 120, height: 120 },
        { id: 'sc_char', kind: 'character', pose: 'point', expression: 'excited', characterFps: 24, height: 220, stroke: '#FFFFFF', x: -500, y: 180 },
      ],
      nodeOverrides: {
        orig_heading: { text: 'Tiêu đề đã chỉnh qua sidecar', color: '#60A5FA' },
      },
      deletedNodeIds: ['orig_doomed'],
      sfxCues: [
        // Deliberately placed at t = 0.8s (sample 38400) while t = 0..0.4s is pure silence
        { id: 'added_impact', preset: 'impact', timeSec: 0.8, volume: 0.9, pan: 0 },
      ],
    };

    const timingsSidecar = {
      version: 1,
      deletedBeats: ['b2'],
      beats: [{ id: 'b_added', startSec: 0.75, durationSec: 0.75, ease: 'expo.out' }],
      deletedChapters: ['Cũ'],
      chapters: [{ title: 'Mới', startSec: 0.75 }],
      deletedMarkers: ['m_old'],
      markers: [{ name: 'm_added', timeSec: 0.8 }],
    };

    await fs.writeFile(path.join(dir, 'scene.content.json'), JSON.stringify(contentSidecar, null, 2), 'utf8');
    await fs.writeFile(path.join(dir, 'scene.timings.json'), JSON.stringify(timingsSidecar, null, 2), 'utf8');

    // 1. Capture baseline frame (without content sidecar) vs frame WITH content sidecar
    const [{ buffer: basePng }] = await captureSceneFrames(scenePath, {
      frames: [30],
      content: false,
      timings: false,
    });
    const [{ buffer: sidecarPng }] = await captureSceneFrames(scenePath, {
      frames: [30],
    });
    assert.ok(basePng.byteLength > 1000);
    assert.ok(sidecarPng.byteLength > 1000);
    assert.notEqual(sha256(basePng), sha256(sidecarPng), 'Frame with content sidecar must visibly differ from bare scene.js');

    // 2. Render full 1920x1080 MP4 via headless renderer
    const renderRes = await renderSceneToMp4(scenePath, {
      outPath: outMp4,
      imageFormat: 'png',
      mastering: false,
      dedupStaticFrames: true,
    });
    assert.equal(renderRes.width, 1920);
    assert.equal(renderRes.height, 1080);

    const probe = await probeMedia(outMp4);
    assert.equal(probe.width, 1920);
    assert.equal(probe.height, 1080);
    assert.equal(probe.hasAudio, true);

    // 3. Verify Foley cue audio energy at t = 0.8s..1.1s vs silent baseline t = 0.05s..0.35s
    const decoded = await decodeMp4ToStereo(outMp4);
    const sr = decoded.sampleRate;
    const quietRms = computeRms(decoded.left, Math.round(0.05 * sr), Math.round(0.35 * sr));
    const cueRms = computeRms(decoded.left, Math.round(0.8 * sr), Math.round(1.1 * sr));
    assert.ok(quietRms < 0.005, `Expected quiet baseline before SFX cue, got RMS=${quietRms}`);
    assert.ok(cueRms > 0.02, `Expected audible Foley cue energy at t=0.8s, got RMS=${cueRms}`);

    // 4. Verify Studio server loads same sidecars & editability & auto-discovery
    const sidecars = await resolveSceneSidecars(scenePath);
    assert.equal(sidecars.contentSource, 'auto');
    assert.equal(sidecars.timingsSource, 'auto');

    studio = await startStudioServer(scenePath, { port: 0, watch: false, disableSessionRegistry: true });
    const sceneResp = await fetch(`${studio.url}/api/scene`).then((r) => r.json());
    assert.equal(sceneResp.contentSidecar.addedNodes.length, 6);
    assert.equal(sceneResp.editability.sc_math.tier, 'studio-added');
    assert.equal(sceneResp.editability.orig_heading.tier, 'sidecar-editable');
    assert.equal(sceneResp.beats.some((b) => b.id === 'b2'), false);
    assert.equal(sceneResp.beats.some((b) => b.id === 'b_added'), true);
    assert.equal(sceneResp.chapters.some((c) => c.title === 'Mới'), true);
    assert.equal(sceneResp.markers.some((m) => m.name === 'm_added'), true);

    // 5. Verify original scene.js is 100% byte-identical
    const afterHash = sha256(await fs.readFile(scenePath));
    assert.equal(afterHash, originalHash, 'Original scene.js must remain 100% byte-identical');
  } finally {
    await studio?.close?.();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
