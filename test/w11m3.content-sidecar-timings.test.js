/**
 * W11-M3 / ADR-051 Pure-Node Unit & Studio Server Tests (`unit-matrix`, zero Chrome/FFmpeg):
 * - Browser-safe static checks on `src/studio/content-sidecar.js`
 * - All 9 `addedNodes` kinds, `nodeOverrides`, `deletedNodeIds`, `sfxCues`
 * - Strict validation (prototype pollution, XSS SVG, unsafe URLs, unknown ease/foley, caps, NFC)
 * - 3-tier `analyzeNodeEditability` (`studio-added`, `sidecar-editable`, `imperative-guarded`)
 * - Idempotency & seek-safety (`0 -> 180 -> 30 -> 180`) + full restore on undo
 * - `Timeline.loadTimings()` full `beat`/`chapter`/`marker` add/rename/edit/delete CRUD
 * - `resolveSidecarPath` `'content'` safety, `GET/POST /api/content` auth & Undo/Redo, SSE `sidecar-updated`
 * - `resolveSceneSidecars` auto-discovery & local `.svg` preload
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import { isBuiltin } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  CONTENT_NODE_KINDS,
  CONTENT_SIDECAR_VERSION,
  analyzeNodeEditability,
  applyContentSidecar,
  createEmptyContentSidecar,
  validateContentSidecar,
  validateSafeLocalMediaSrc,
} from '../src/studio/content-sidecar.js';
import { COLLAB_PROPOSAL_TARGETS, CollabStore } from '../src/studio/collab-store.js';
import {
  resolveSidecarPath,
  startStudioServer as bootStudio,
  validateTimingsSidecar,
} from '../src/studio/server.js';
import {
  computeSceneCacheKey,
  resolveSceneSidecars,
} from '../src/render/headless-renderer.js';
import { fremionKatexTrust } from '../src/primitives/math-expr.js';
import katexEsm from '../assets/katex/katex.mjs';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Signal } from '../src/core/signal.js';
import { AlwaysRedraw } from '../src/core/always-redraw.js';
import { TextNode } from '../src/primitives/text-node.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { VectorArrow } from '../src/primitives/annotations.js';
import { ArchivalMedia } from '../src/primitives/archival-media.js';
import { SvgMobject } from '../src/primitives/svg-mobject.js';
import { StickCharacterRig } from '../src/primitives/stick-character-rig.js';
import { Viewport3D } from '../src/primitives/camera-3d.js';
import { createBoxMesh } from '../src/primitives/mesh-3d.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function httpRequest(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, 'utf8') : null;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: opts.method || 'GET',
        headers: {
          ...(opts.headers || {}),
          ...(bodyBuf ? { 'Content-Length': bodyBuf.byteLength } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* not json */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function createTempScene(files = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w11m3-unit-'));
  const scenePath = path.join(dir, 'scene.js');
  const source = files.sceneSource ?? `
import { TextNode, MathExpr, VectorPath, AlwaysRedraw, PALETTE } from ${JSON.stringify(INDEX_URL)};
export const id = 'w11m3-unit';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 180;
export async function setup({ stage, timeline }) {
  timeline.loadBeats({
    chapters: [
      { id: 'ch1', title: 'Chương 1', startSec: 0 },
      { id: 'ch2', title: 'Chương 2', startSec: 1.5 },
    ],
    beats: [
      { id: 'b1', chapter: 'ch1', start: 0, end: 1.5, narration: 'Mở đầu' },
      { id: 'b2', chapter: 'ch2', start: 1.5, end: 3.0, narration: 'Kết thúc' },
    ],
  });
  timeline.addMarker('m1', 0.5);
  const title = new TextNode({ id: 'orig_title', text: 'Tiêu đề gốc', x: 0, y: -180, fontSize: 44, color: PALETTE.inkPure });
  const box = VectorPath.rect(-100, -50, 200, 100, { id: 'orig_box', fill: '#27272A', stroke: PALETTE.inkPure });
  const eq = new MathExpr({ id: 'orig_math', latex: 'E = mc^2', x: 0, y: 120, fontSize: 42 });
  const dyn = new AlwaysRedraw({ id: 'orig_dynamic', builder: () => VectorPath.circle(0, 0, 20, { fill: '#60A5FA' }) });
  stage.add(title, box, eq, dyn);
  timeline.to(title, { y: -160 }, { at: 0, duration: 0.5, ease: 'power3.out' });
}
export function evaluate() {}
export default { id, width, height, fps, durationInFrames, setup, evaluate };
`;
  await fs.writeFile(scenePath, source, 'utf8');
  for (const [name, content] of Object.entries(files)) {
    if (name === 'sceneSource') continue;
    await fs.writeFile(path.join(dir, name), content, 'utf8');
  }
  return { dir, scenePath };
}

test('W11-M3: content-sidecar.js is 100% browser-safe pure ESM', async () => {
  const filePath = path.join(REPO_ROOT, 'src', 'studio', 'content-sidecar.js');
  const rawCode = await fs.readFile(filePath, 'utf8');
  const code = rawCode.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  const importMatches = [...code.matchAll(/(?:import|export)\s+[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/g)];
  assert.ok(importMatches.length >= 5);
  for (const m of importMatches) {
    const spec = m[1];
    assert.equal(spec.startsWith('node:'), false, `Forbidden node:* import: ${spec}`);
    assert.equal(isBuiltin(spec), false, `Forbidden builtin import: ${spec}`);
    assert.equal(/^https?:/i.test(spec), false, `Forbidden remote import: ${spec}`);
  }
  assert.equal(/\bMath\.random\s*\(/.test(code), false, 'Must not use Math.random()');
  assert.equal(/\bDate\.now\s*\(/.test(code), false, 'Must not use Date.now()');
  assert.equal(/['"]\s*Georgia\s*['"]/i.test(code), false, 'Must not reference Georgia font');
  assert.equal(/\binnerHTML\b|\bouterHTML\b|\bdocument\.write\b|\beval\s*\(|\bnew\s+Function\b/.test(code), false, 'Must not use unsafe DOM/eval sinks');
});

test('W11-M3: validateContentSidecar & applyContentSidecar support all 9 node kinds with NFC Vietnamese', () => {
  const nfdText = 'Tie\u0302\u0301ng Vie\u0323\u0302t đe\u0323p';
  const expectedNfc = nfdText.normalize('NFC');
  assert.notEqual(nfdText, expectedNfc);

  const rawSidecar = {
    version: CONTENT_SIDECAR_VERSION,
    addedNodes: [
      { id: 'n_text', kind: 'text', text: nfdText, fontSize: 40, color: '#FFFFFF', x: 0, y: -200, enterAt: 0.2, enterDuration: 0.4, ease: 'power3.out' },
      { id: 'n_math', kind: 'math', latex: 'a^2 + b^2 = c^2', fontSize: 42, color: '#EAB308', x: 0, y: 0 },
      { id: 'n_rect', kind: 'rect', width: 220, height: 110, cornerRadius: 12, fill: '#18181B', stroke: '#60A5FA', strokeWidth: 2, x: -300, y: 120 },
      { id: 'n_circle', kind: 'circle', radius: 48, fill: '#14B8A6', stroke: '#FFFFFF', strokeWidth: 2, x: 300, y: 120 },
      { id: 'n_line', kind: 'line', x1: -100, y1: 0, x2: 100, y2: 0, stroke: '#A1A1AA', strokeWidth: 3 },
      { id: 'n_arrow', kind: 'arrow', x1: -150, y1: 150, x2: 150, y2: 150, stroke: '#EAB308', strokeWidth: 3, label: nfdText },
      { id: 'n_image', kind: 'image', src: '/assets/sample.png', width: 320, height: 180, x: -450, y: -120 },
      { id: 'n_svg', kind: 'svg', svgXml: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#60A5FA"/></svg>', width: 120, height: 120, x: 450, y: -120 },
      { id: 'n_char', kind: 'character', pose: 'point', expression: 'excited', characterFps: 24, scale: 0.9, color: '#FFFFFF', x: 420, y: 200 },
    ],
    nodeOverrides: {
      orig_text: { text: nfdText, color: '#EAB308', opacity: 0.85 },
      orig_math: { latex: 'f(x) = x^3', fontSize: 50 },
    },
    deletedNodeIds: ['orig_del'],
    sfxCues: [
      { id: 'sfx_time', preset: 'chime', timeSec: 0.5, volume: 0.6, pan: -0.2 },
      { id: 'sfx_frame', preset: 'whoosh', frame: 60, volume: 0.5, pan: 0.2 },
    ],
  };

  assert.equal(CONTENT_NODE_KINDS.length, 9);
  const validated = validateContentSidecar(rawSidecar);
  assert.equal(validated.addedNodes.length, 9);
  assert.equal(validated.addedNodes[0].text, expectedNfc);
  assert.equal(validated.addedNodes[5].label, expectedNfc);
  assert.equal(validated.nodeOverrides.orig_text.text, expectedNfc);

  const stage = new Stage({ width: 1920, height: 1080 });
  const tl = new Timeline({ fps: 60, seed: 42, duration: 5 });
  const origText = new TextNode({ id: 'orig_text', text: 'Original', color: '#FFFFFF', opacity: 1 });
  const origMath = new MathExpr({ id: 'orig_math', latex: 'x = 1', fontSize: 32 });
  const origDel = VectorPath.rect(-40, -40, 80, 80, { id: 'orig_del', fill: '#F87171', opacity: 1 });
  stage.add(origText, origMath, origDel);

  const res = applyContentSidecar(stage, tl, validated);
  assert.equal(res.createdNodes.length, 9);
  assert.ok(res.createdNodes[0] instanceof TextNode);
  assert.ok(res.createdNodes[1] instanceof MathExpr);
  assert.ok(res.createdNodes[2] instanceof VectorPath);
  assert.ok(res.createdNodes[3] instanceof VectorPath);
  assert.ok(res.createdNodes[4] instanceof VectorPath);
  assert.ok(res.createdNodes[5] instanceof VectorArrow);
  assert.ok(res.createdNodes[6] instanceof ArchivalMedia);
  assert.ok(res.createdNodes[7] instanceof SvgMobject);
  assert.ok(res.createdNodes[8] instanceof StickCharacterRig);
  assert.equal(res.createdNodes[8].characterFps, 24);
  assert.equal(res.createdNodes[8].expression, 'excited');
  assert.equal(res.createdNodes[0].meta.studioAdded, true);

  // Non-destructive delete preserves JS reference inside stage.root.children
  assert.ok(stage.root.children.includes(origDel));
  assert.equal(origDel.visible, false);
  assert.equal(origDel.opacity, 0);

  // Overrides applied
  assert.equal(origText.text, expectedNfc);
  assert.equal(origText.color, '#EAB308');
  assert.equal(origMath.latex, 'f(x) = x^3');
  assert.equal(origMath.fontSize, 50);

  // SFX wired deterministically
  assert.equal(tl.sfxEvents.length, 2);
  assert.equal(tl.sfxEvents[0].time, 0.5);
  assert.equal(tl.sfxEvents[1].time, 1.0);
});

test('W11-M3: applyContentSidecar is idempotent, seek-safe, and cleanly reversible on undo', () => {
  const stage = new Stage({ width: 1920, height: 1080 });
  const tl = new Timeline({ fps: 60, seed: 77, duration: 5 });
  const orig = new TextNode({ id: 'hero', text: 'Gốc', color: '#FFFFFF', opacity: 1 });
  stage.add(orig);
  tl.registerRoot(stage.root);
  tl.to(orig, { opacity: 0.9 }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  const sc = {
    version: 1,
    addedNodes: [
      { id: 'fade_box', kind: 'rect', width: 100, height: 100, x: 0, y: 0, fill: '#EAB308', enterAt: 0.5, enterDuration: 1.0, exitAt: 2.5, exitDuration: 0.5, ease: 'linear' },
    ],
    nodeOverrides: {
      hero: { text: 'Đã sửa', color: '#60A5FA' },
    },
    deletedNodeIds: ['hero'],
    sfxCues: [{ id: 'c1', preset: 'impact', timeSec: 1.0, volume: 0.8 }],
  };

  // Apply 3x — zero duplicates!
  applyContentSidecar(stage, tl, sc);
  const countAfter1 = stage.root.children.length;
  const tweensAfter1 = tl.tweens.length;
  const sfxAfter1 = tl.sfxEvents.length;

  applyContentSidecar(stage, tl, sc);
  applyContentSidecar(stage, tl, sc);

  assert.equal(stage.root.children.length, countAfter1);
  assert.equal(tl.tweens.length, tweensAfter1);
  assert.equal(tl.sfxEvents.length, sfxAfter1);

  const fadeBox = stage.root.children.find((n) => n.id === 'fade_box');
  assert.ok(fadeBox);

  // Seek-invariance: 0 -> 180 -> 30 -> 60 -> 180 -> 0
  tl.evaluateFrame(0);
  assert.equal(fadeBox.opacity, 0);
  assert.equal(orig.visible, false);
  assert.equal(orig.opacity, 0);

  tl.evaluateFrame(60); // t=1.0s => halfway into enter [0.5, 1.5]
  assert.ok(Math.abs(fadeBox.opacity - 0.5) < 0.05, `Expected ~0.5 opacity at t=1.0s, got ${fadeBox.opacity}`);
  assert.equal(orig.visible, false); // stays hidden despite scene tween!

  tl.evaluateFrame(120); // t=2.0s => fully visible
  assert.ok(Math.abs(fadeBox.opacity - 1.0) < 0.02);

  tl.evaluateFrame(180); // t=3.0s => exited
  assert.ok(fadeBox.opacity < 0.02);

  tl.evaluateFrame(60);
  assert.ok(Math.abs(fadeBox.opacity - 0.5) < 0.05);

  // Undo to empty sidecar restores original hero text/color/visibility & removes added node/tweens/sfx
  applyContentSidecar(stage, tl, createEmptyContentSidecar());
  assert.equal(stage.root.children.some((n) => n.id === 'fade_box'), false);
  assert.equal(tl.sfxEvents.length, 0);
  tl.evaluateFrame(0);
  assert.equal(orig.text, 'Gốc');
  assert.equal(orig.color, '#FFFFFF');
  assert.equal(orig.visible, true);
  assert.equal(orig.opacity, 1);
});

test('W11-M3: analyzeNodeEditability classifies all 3 tiers accurately', () => {
  const studioNode = new TextNode({ id: 'sa_1', text: 'Studio', meta: { studioAdded: true } });
  const edStudio = analyzeNodeEditability(studioNode);
  assert.equal(edStudio.tier, 'studio-added');
  assert.equal(edStudio.warningKey, null);
  assert.deepEqual(edStudio.blockedFields, []);
  assert.ok(edStudio.editableFields.includes('text'));

  const staticNode = new TextNode({ id: 'st_1', text: 'Static' });
  const edStatic = analyzeNodeEditability(staticNode);
  assert.equal(edStatic.tier, 'sidecar-editable');
  assert.equal(edStatic.warningKey, null);
  assert.ok(edStatic.editableFields.includes('text'));

  // W11-M5 [H3]: Only meta.studioAdded === true grants 'studio-added'; forged addedNodes IDs cannot promote scene nodes.
  const inAddedList = new TextNode({ id: 'added_via_sc', text: 'From list' });
  assert.equal(analyzeNodeEditability(inAddedList, { addedNodes: [{ id: 'added_via_sc', kind: 'text', text: 'x' }] }).tier, 'sidecar-editable');
  const forgedAr = new AlwaysRedraw({ id: 'forged_ar', builder: () => VectorPath.circle(0, 0, 10) });
  assert.equal(analyzeNodeEditability(forgedAr, { addedNodes: [{ id: 'forged_ar', kind: 'circle', radius: 10 }] }).tier, 'imperative-guarded');

  const alwaysRedraw = new AlwaysRedraw({ id: 'ar_1', builder: () => VectorPath.circle(0, 0, 10) });
  const edAr = analyzeNodeEditability(alwaysRedraw);
  assert.equal(edAr.tier, 'imperative-guarded');
  assert.equal(edAr.warningKey, 'content.imperativeWarning');
  assert.ok(edAr.blockedFields.length > 0);

  const vp3d = new Viewport3D({ id: 'vp_1' });
  assert.equal(analyzeNodeEditability(vp3d).tier, 'imperative-guarded');

  const mesh3d = createBoxMesh({ id: 'mesh_1' });
  assert.equal(analyzeNodeEditability(mesh3d).tier, 'imperative-guarded');

  const updaterNode = new TextNode({ id: 'upd_1', text: 'Dynamic' });
  updaterNode.addUpdater((n, t) => { n.x = t * 10; });
  assert.equal(analyzeNodeEditability(updaterNode).tier, 'imperative-guarded');

  const sigNode = new TextNode({ id: 'sig_1', text: 'Signal' });
  sigNode.value = new Signal(42);
  assert.equal(analyzeNodeEditability(sigNode).tier, 'imperative-guarded');
  assert.ok(analyzeNodeEditability(sigNode).blockedFields.includes('value'));
});

test('W11-M3: validateContentSidecar strictly rejects unsafe payloads', () => {
  const badCases = [
    ['non-plain', null],
    ['array', []],
    ['bad version', { version: 2 }],
    ['unknown top key', { version: 1, evil: true }],
    ['__proto__ key', JSON.parse('{"version":1,"nodeOverrides":{"__proto__":{"opacity":0}}}')],
    ['constructor key', { version: 1, nodeOverrides: { constructor: { opacity: 0 } } }],
    ['duplicate added id', { version: 1, addedNodes: [{ id: 'a', kind: 'circle', radius: 10 }, { id: 'a', kind: 'circle', radius: 20 }] }],
    ['unknown kind', { version: 1, addedNodes: [{ id: 'a', kind: 'video', src: '/assets/a.mp4' }] }],
    ['unknown ease', { version: 1, addedNodes: [{ id: 'a', kind: 'circle', radius: 10, ease: 'nonexistentEase' }] }],
    ['unknown foley', { version: 1, sfxCues: [{ id: 's1', preset: 'explosion999', timeSec: 0.1 }] }],
    ['duplicate sfx id', { version: 1, sfxCues: [{ id: 's1', preset: 'tick', timeSec: 0.1 }, { id: 's1', preset: 'pop', timeSec: 0.2 }] }],
    ['svg script XSS', { version: 1, addedNodes: [{ id: 'sv', kind: 'svg', svgXml: '<svg><script>alert(1)</script></svg>' }] }],
    ['svg onload XSS', { version: 1, addedNodes: [{ id: 'sv', kind: 'svg', svgXml: '<svg onload="alert(1)"><circle r="5"/></svg>' }] }],
    ['svg XXE', { version: 1, addedNodes: [{ id: 'sv', kind: 'svg', svgXml: '<!DOCTYPE svg><svg></svg>' }] }],
    ['image http URL', { version: 1, addedNodes: [{ id: 'im', kind: 'image', src: 'https://evil.example/x.png' }] }],
    ['image javascript URL', { version: 1, addedNodes: [{ id: 'im', kind: 'image', src: 'javascript:alert(1)' }] }],
    ['image data html URL', { version: 1, addedNodes: [{ id: 'im', kind: 'image', src: 'data:text/html,<script>alert(1)</script>' }] }],
    ['image traversal', { version: 1, addedNodes: [{ id: 'im', kind: 'image', src: '/assets/../package.json' }] }],
    ['image encoded traversal', { version: 1, addedNodes: [{ id: 'im', kind: 'image', src: '/assets/%2e%2e/secret.png' }] }],
    ['image null byte', { version: 1, addedNodes: [{ id: 'im', kind: 'image', src: '/assets/a.png\0.txt' }] }],
    ['svg non-svg ext', { version: 1, addedNodes: [{ id: 'sv', kind: 'svg', src: '/assets/a.png' }] }],
    ['non-finite x', { version: 1, addedNodes: [{ id: 'c', kind: 'circle', radius: 10, x: Infinity }] }],
    ['bad characterFps', { version: 1, addedNodes: [{ id: 'ch', kind: 'character', characterFps: 17 }] }],
    ['Georgia font', { version: 1, addedNodes: [{ id: 't', kind: 'text', text: 'hi', fontFamily: 'Georgia' }] }],
    ['empty latex', { version: 1, addedNodes: [{ id: 'm', kind: 'math', latex: '   ' }] }],
    ['addedNodes cap > 200', { version: 1, addedNodes: Array.from({ length: 201 }, (_, i) => ({ id: `c${i}`, kind: 'circle', radius: 5 })) }],
    ['sfxCues cap > 200', { version: 1, sfxCues: Array.from({ length: 201 }, (_, i) => ({ id: `s${i}`, preset: 'tick', timeSec: 0 })) }],
    ['deletedNodeIds cap > 500', { version: 1, deletedNodeIds: Array.from({ length: 501 }, (_, i) => `d${i}`) }],
    ['text cap > 8000', { version: 1, addedNodes: [{ id: 't', kind: 'text', text: 'a'.repeat(8001) }] }],
    ['svgXml cap > 200000', { version: 1, addedNodes: [{ id: 'sv', kind: 'svg', svgXml: `<svg>${' '.repeat(200_005)}</svg>` }] }],
  ];
  for (const [label, payload] of badCases) {
    assert.throws(() => validateContentSidecar(payload), `Expected rejection for "${label}"`);
  }
  assert.equal(validateSafeLocalMediaSrc('/assets/foo/bar.png'), '/assets/foo/bar.png');
  assert.equal(validateSafeLocalMediaSrc('/__scene_dir/icon.svg', { requireSvgExt: true }), '/__scene_dir/icon.svg');
});

test('W11-M3: Timeline.loadTimings() & validateTimingsSidecar() support full beat/chapter/marker CRUD', () => {
  const tl = new Timeline({ fps: 60, duration: 10 });
  tl.loadBeats({
    chapters: [
      { id: 'c1', title: 'Mở đầu', startSec: 0 },
      { id: 'c2', title: 'Phân tích', startSec: 4 },
    ],
    beats: [
      { id: 'b1', chapter: 'c1', start: 0, end: 2, narration: 'Câu 1' },
      { id: 'b2', chapter: 'c2', start: 4, end: 6, narration: 'Câu 2' },
    ],
  });
  tl.addMarker('mark_a', 1.0);
  tl.addMarker('mark_b', 3.0);

  const patch = {
    version: 1,
    deletedMarkers: ['mark_b'],
    markers: [
      { previousName: 'mark_a', name: 'mark_renamed', timeSec: 1.5, color: '#EAB308', note: 'Ghi chú tiếng Việt' },
      { name: 'mark_frame', frame: 180, color: '#60A5FA' },
    ],
    deletedBeats: ['b2'],
    beats: [
      { previousId: 'b1', id: 'b1_renamed', label: 'Mở đầu mới', startSec: 0.5, durationSec: 2.5, ease: 'expo.out' },
      { id: 'b3_added', startFrame: 240, durationSec: 2.0, text: 'Nhịp thêm mới', ease: 'power3.inOut' },
    ],
    deletedChapters: ['Phân tích'],
    chapters: [
      { previousTitle: 'Mở đầu', title: 'Khởi đầu mới', startSec: 0.25, durationSec: 3.0 },
      { id: 'ch_new', title: 'Kết luận', startSec: 5.0, endSec: 8.0 },
    ],
  };

  validateTimingsSidecar(patch);
  tl.loadTimings(patch);

  // Markers CRUD
  assert.equal(tl.hasMarker('mark_a'), false);
  assert.equal(tl.hasMarker('mark_b'), false);
  assert.equal(tl.getMarker('mark_renamed').time, 1.5);
  assert.equal(tl.getMarker('mark_renamed').color, '#EAB308');
  assert.equal(tl.getMarker('mark_frame').time, 3.0);

  // Beats CRUD
  assert.equal(tl.beats.has('b1'), false);
  assert.equal(tl.beats.has('b2'), false);
  const b1r = tl.beats.get('b1_renamed');
  assert.ok(b1r);
  assert.equal(b1r.start, 0.5);
  assert.equal(b1r.end, 3.0);
  assert.equal(b1r.ease, 'expo.out');
  const b3 = tl.beats.get('b3_added');
  assert.ok(b3);
  assert.equal(b3.start, 4.0);
  assert.equal(b3.end, 6.0);

  // Chapters CRUD
  assert.equal(tl.chapters.some((c) => c.title === 'Phân tích'), false);
  assert.equal(tl.chapters.some((c) => c.title === 'Mở đầu'), false);
  assert.equal(tl.chapters[0].title, 'Khởi đầu mới');
  assert.equal(tl.chapters[0].time, 0.25);
  assert.equal(tl.chapters[1].title, 'Kết luận');
  assert.equal(tl.chapters[1].time, 5.0);
  assert.equal(tl.chapters[1].end, 8.0);

  // Idempotent on second apply
  const snap1 = tl.exportTimings();
  tl.loadTimings(patch);
  assert.deepEqual(tl.exportTimings(), snap1);

  // Reject invalid beat ease and end < start
  assert.throws(() => validateTimingsSidecar({ version: 1, beats: [{ id: 'x', start: 1, end: 2, ease: 'badEase' }] }));
  assert.throws(() => validateTimingsSidecar({ version: 1, beats: [{ id: 'x', start: 3, end: 1 }] }));
});

test('W11-M3: Studio /api/content, /api/timings CRUD Undo/Redo, SSE, auth & resolveSceneSidecars', async () => {
  assert.ok(COLLAB_PROPOSAL_TARGETS.includes('content'));

  const svgContent = '<svg viewBox="0 0 80 80"><rect x="10" y="10" width="60" height="60" fill="#14B8A6"/></svg>';
  const { dir, scenePath } = await createTempScene({
    'badge.svg': svgContent,
    'scene.content.json': JSON.stringify({
      version: 1,
      addedNodes: [{ id: 'auto_svg', kind: 'svg', src: '/__scene_dir/badge.svg', x: 100, y: 0, width: 80, height: 80 }],
      nodeOverrides: {},
      deletedNodeIds: [],
      sfxCues: [{ id: 'auto_sfx', preset: 'pop', timeSec: 0.4, volume: 0.7 }],
    }),
  });

  let studio = null;
  try {
    // resolveSidecarPath safety
    const contentPath = resolveSidecarPath(scenePath, 'content');
    assert.equal(path.basename(contentPath), 'scene.content.json');
    assert.throws(() => resolveSidecarPath(scenePath, 'content', '../evil.content.json'));
    assert.throws(() => resolveSidecarPath(scenePath, 'content', 'CON.json'));

    // resolveSceneSidecars auto-discovery & SVG preload
    const sidecars = await resolveSceneSidecars(scenePath);
    assert.equal(sidecars.contentSource, 'auto');
    assert.equal(sidecars.content.addedNodes[0].id, 'auto_svg');
    assert.ok(sidecars.contentSvgXmlBySrc['/__scene_dir/badge.svg']?.includes('<svg'));

    studio = await bootStudio(scenePath, { port: 0, watch: false, disableSessionRegistry: true });
    const base = studio.url;

    // /content-sidecar.js shim headers & single-module re-export
    const shimRes = await httpRequest(`${base}/content-sidecar.js`);
    assert.equal(shimRes.status, 200);
    assert.equal(shimRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(shimRes.headers['cache-control'], 'no-store');
    assert.match(shimRes.text, /\/src\/studio\/content-sidecar\.js/);

    // GET /api/scene includes contentSidecar + editability
    const sceneRes = await httpRequest(`${base}/api/scene`);
    assert.equal(sceneRes.status, 200);
    assert.equal(sceneRes.json.contentSidecar.addedNodes[0].id, 'auto_svg');
    assert.equal(sceneRes.json.editability.auto_svg.tier, 'studio-added');
    assert.equal(sceneRes.json.editability.orig_title.tier, 'sidecar-editable');
    assert.equal(sceneRes.json.editability.orig_dynamic.tier, 'imperative-guarded');
    const csrf = sceneRes.json.csrfToken;

    // Auth enforcement: missing CSRF & bad origin => 403
    const badCsrf = await httpRequest(`${base}/api/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(createEmptyContentSidecar()),
    });
    assert.equal(badCsrf.status, 403);

    const badOrigin = await httpRequest(`${base}/api/content`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Fremion-Token': csrf,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify(createEmptyContentSidecar()),
    });
    assert.equal(badOrigin.status, 403);

    // Subscribe to SSE for sidecar-updated
    const sseEvents = [];
    const sseReq = http.get(`${base}/api/events`, (sseRes) => {
      let buf = '';
      sseRes.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const evMatch = /^event:\s*(.+)$/m.exec(block);
          const dataMatch = /^data:\s*(.+)$/m.exec(block);
          if (evMatch && dataMatch) {
            try { sseEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) }); } catch { /* ignore */ }
          }
        }
      });
    });
    await new Promise((r) => setTimeout(r, 80));

    // POST /api/content with valid CSRF
    const updatedContent = {
      version: 1,
      addedNodes: [{ id: 'new_vi', kind: 'text', text: 'Xin chào Việt Nam', x: 0, y: 0, fontSize: 48, color: '#EAB308' }],
      nodeOverrides: { orig_title: { text: 'Tiêu đề đã đổi' } },
      deletedNodeIds: ['orig_box'],
      sfxCues: [{ id: 'hit1', preset: 'impact', timeSec: 1.0, volume: 0.7 }],
    };
    const postRes = await httpRequest(`${base}/api/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify(updatedContent),
    });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.json.content.addedNodes[0].id, 'new_vi');
    assert.equal(postRes.json.editability.new_vi.tier, 'studio-added');

    await new Promise((r) => setTimeout(r, 80));
    assert.ok(sseEvents.some((e) => e.event === 'sidecar-updated' && e.data.kind === 'content'));

    // GET /api/content reflects disk update
    const getContent = await httpRequest(`${base}/api/content`);
    assert.equal(getContent.status, 200);
    assert.equal(getContent.json.content.addedNodes[0].id, 'new_vi');

    // Undo / Redo for 'content'
    const undoRes = await httpRequest(`${base}/api/collab/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.json.contentSidecar.addedNodes[0].id, 'auto_svg');

    const redoRes = await httpRequest(`${base}/api/collab/redo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(redoRes.status, 200);
    assert.equal(redoRes.json.contentSidecar.addedNodes[0].id, 'new_vi');

    // POST /api/timings CRUD + Undo/Redo
    const tPost = await httpRequest(`${base}/api/timings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({
        version: 1,
        deletedBeats: ['b2'],
        beats: [{ id: 'b_extra', startSec: 1.5, durationSec: 1.0, ease: 'expo.out' }],
        deletedChapters: ['Chương 2'],
        chapters: [{ title: 'Chương mới', startSec: 1.5 }],
        deletedMarkers: ['m1'],
        markers: [{ name: 'm_new', timeSec: 2.0 }],
      }),
    });
    assert.equal(tPost.status, 200);
    assert.equal(tPost.json.beats.some((b) => b.id === 'b2'), false);
    assert.equal(tPost.json.beats.some((b) => b.id === 'b_extra'), true);
    assert.equal(tPost.json.chapters.some((c) => c.title === 'Chương mới'), true);
    assert.equal(tPost.json.markers.some((m) => m.name === 'm_new'), true);

    const tUndo = await httpRequest(`${base}/api/collab/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(tUndo.status, 200);
    const afterUndoScene = await httpRequest(`${base}/api/scene`);
    assert.equal(afterUndoScene.json.beats.some((b) => b.id === 'b2'), true);
    assert.equal(afterUndoScene.json.beats.some((b) => b.id === 'b_extra'), false);
    assert.equal(afterUndoScene.json.markers.some((m) => m.name === 'm1'), true);

    // CollabStore rejects invalid content proposal
    const store = new CollabStore(scenePath);
    assert.throws(() => store.createProposal({
      author: { role: 'agent', name: 'qa-bot' },
      target: 'content',
      title: 'Bad SVG',
      patch: { version: 1, addedNodes: [{ id: 'x', kind: 'svg', svgXml: '<svg><script>1</script></svg>' }] },
    }), (e) => e.statusCode === 400);

    sseReq.destroy();
  } finally {
    await studio?.close?.();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const makeTempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w11m3-qa-'));

test('W11-M3 QA [C1, H5]: resolveSidecarPath rejects symlinks, hardlinks, cross-kind/non-sidecar, reserved segments & drive-relative paths', async () => {
  const dir = await makeTempDir();
  const outside = await makeTempDir();
  try {
    const scenePath = path.join(dir, 'scene.js');
    await fs.writeFile(scenePath, 'export default {};\n', 'utf8');
    const outsideFile = path.join(outside, 'leak.content.json');
    await fs.writeFile(outsideFile, '{}', 'utf8');

    // Cross-kind & non-sidecar rejections
    assert.throws(() => resolveSidecarPath(scenePath, 'content', 'package.json'), (e) => e.statusCode === 400);
    assert.throws(() => resolveSidecarPath(scenePath, 'content', 'scene.layout.json'), (e) => e.statusCode === 400);
    assert.throws(() => resolveSidecarPath(scenePath, 'content', 'scene.js'), (e) => e.statusCode === 400);
    assert.throws(() => resolveSidecarPath(scenePath, 'content', '.content.json'), (e) => e.statusCode === 400);
    assert.throws(() => resolveSidecarPath(scenePath, 'layout', 'dir-as-layout.json'), (e) => e.statusCode === 400);

    // Valid custom path passes
    const validDraft = resolveSidecarPath(scenePath, 'content', 'draft.content.json');
    assert.equal(path.basename(validDraft), 'draft.content.json');

    // H5: Windows reserved segments, trailing dot/space, drive-relative, ADS
    for (const bad of [
      'CON .content.json',
      'CON.content.json',
      'sub/NUL/x.content.json',
      'sub/LPT1 .content.json',
      'bad /x.content.json',
      'bad./x.content.json',
      'C:foo.content.json',
      'foo.content.json:ads',
      '%252e%252e/evil.content.json',
    ]) {
      assert.throws(
        () => resolveSidecarPath(scenePath, 'content', bad),
        (e) => e.statusCode === 403 || e.statusCode === 400,
        `Expected rejection for "${bad}"`,
      );
    }

    // Hardlink defense (nlink > 1)
    const hardSrc = path.join(dir, 'orig.content.json');
    const hardLink = path.join(dir, 'hard.content.json');
    await fs.writeFile(hardSrc, '{}', 'utf8');
    let hardLinked = false;
    try {
      await fs.link(hardSrc, hardLink);
      hardLinked = true;
    } catch { /* FS denies hardlinks */ }
    if (hardLinked) {
      assert.throws(() => resolveSidecarPath(scenePath, 'content', 'hard.content.json'), (e) => e.statusCode === 403);
      await fs.unlink(hardLink);
    }
    await fs.unlink(hardSrc);

    // Symlink rejection on default, custom, and intermediate dir (skip only if OS denies symlinks)
    const defaultLink = path.join(dir, 'scene.content.json');
    let symOk = false;
    try {
      await fs.symlink(outsideFile, defaultLink, 'file');
      symOk = true;
    } catch { /* Windows without Developer Mode */ }
    if (symOk) {
      assert.throws(() => resolveSidecarPath(scenePath, 'content'), (e) => e.statusCode === 403);
      await fs.unlink(defaultLink);

      const customLink = path.join(dir, 'sym.content.json');
      const localReal = path.join(dir, 'local.content.json');
      await fs.writeFile(localReal, '{}', 'utf8');
      await fs.symlink(localReal, customLink, 'file');
      assert.throws(() => resolveSidecarPath(scenePath, 'content', 'sym.content.json'), (e) => e.statusCode === 403);
      await fs.unlink(customLink);
      await fs.unlink(localReal);

      const subSymDir = path.join(dir, 'linked_dir');
      await fs.symlink(outside, subSymDir, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(
        () => resolveSidecarPath(scenePath, 'content', 'linked_dir/leak.content.json'),
        (e) => e.statusCode === 403,
      );
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test('W11-M3 QA [C2]: fremionKatexTrust & content-sidecar block XSS/macro/ID-clobber & CSS color injection', () => {
  // fremionKatexTrust direct unit checks
  assert.equal(fremionKatexTrust({ command: '\\htmlData', attributes: { 'data-part': 'rhs_1' } }), true);
  assert.equal(fremionKatexTrust({ command: '\\htmlData', attributes: { 'data-part': 'x" onclick="1' } }), false);
  assert.equal(fremionKatexTrust({ command: '\\htmlData', attributes: { 'data-other': 'abc' } }), false);
  assert.equal(fremionKatexTrust({ command: '\\htmlId', id: 'fm_tok_eq1_a' }), true);
  assert.equal(fremionKatexTrust({ command: '\\htmlId', id: 'tok_lhs' }), true);
  assert.equal(fremionKatexTrust({ command: '\\htmlId', id: 'fm-math-layer' }), false);
  assert.equal(fremionKatexTrust({ command: '\\htmlId', id: 'fm-stage' }), false);
  assert.equal(fremionKatexTrust({ command: '\\htmlId', id: 'scene-select' }), false);
  for (const studioId of [
    'stage-viewport',
    'status-banner',
    'left-rail',
    'right-panel-inspector',
    'render-mp4-btn',
    'frame-scrubber',
    'pin-overlay',
    'bounds-inspector',
    'waveform-canvas',
  ]) {
    assert.equal(fremionKatexTrust({ command: '\\htmlId', id: studioId }), false, `Expected "${studioId}" to be blocked`);
  }
  assert.equal(fremionKatexTrust({ command: '\\href', url: 'javascript:alert(1)' }), false);
  assert.equal(fremionKatexTrust({ command: '\\url', url: 'https://evil.example' }), false);
  assert.equal(fremionKatexTrust({ command: '\\includegraphics', url: 'x.png' }), false);
  assert.equal(fremionKatexTrust({ command: '\\htmlStyle', style: 'color:red' }), false);
  assert.equal(fremionKatexTrust({ command: '\\htmlClass', class: 'evil' }), false);

  // Macro expansion attack blocked by KaTeX trust callback
  const expandedMarkup = katexEsm.__renderToHTMLTree('\\def\\x{\\href}\\x{javascript:alert(1)}{click}', {
    displayMode: true,
    trust: fremionKatexTrust,
    strict: false,
    throwOnError: false,
  }).toMarkup();
  assert.equal(expandedMarkup.includes('<a '), false, 'Macro-expanded \\href must NOT render an anchor');
  assert.equal(expandedMarkup.includes('javascript:'), false, 'Macro-expanded \\href must NOT emit javascript: URL');

  // validateContentSidecar rejects dangerous LaTeX commands & CSS color injection
  for (const badLatex of [
    '\\def\\x{\\href}\\x{javascript:alert(1)}{click}',
    '\\href{https://evil.example}{x}',
    '\\url{https://evil.example}',
    '\\includegraphics{foo.png}',
    '\\htmlStyle{position:fixed}{x}',
    '\\htmlClass{hidden}{x}',
    '\\newcommand{\\a}{1}\\a',
    '\\csname href\\endcsname{x}{y}',
  ]) {
    assert.throws(
      () => validateContentSidecar({ version: 1, addedNodes: [{ id: 'm', kind: 'math', latex: badLatex }] }),
      (e) => e.statusCode === 400,
      `Expected disallowed LaTeX rejection for: ${badLatex}`,
    );
  }
  assert.throws(
    () => validateContentSidecar({ version: 1, nodeOverrides: { m: { latex: '\\href{x}{y}' } } }),
    (e) => e.statusCode === 400,
  );

  for (const badColor of [
    'red; background:url(x)',
    '#fff}',
    '{#fff',
    'url(https://evil)',
    '#fff\\0',
    "'red'",
    '"#fff"',
    'not-a-real-css-func(1,2)',
  ]) {
    assert.throws(
      () => validateContentSidecar({ version: 1, addedNodes: [{ id: 't', kind: 'text', text: 'ok', color: badColor }] }),
      (e) => e.statusCode === 400,
      `Expected disallowed color rejection for: ${badColor}`,
    );
  }
  // Valid colors still accepted
  assert.doesNotThrow(() => validateContentSidecar({
    version: 1,
    addedNodes: [
      { id: 'c1', kind: 'text', text: 'a', color: '#EAB308' },
      { id: 'c2', kind: 'text', text: 'b', color: 'rgba(234, 179, 8, 0.5)' },
      { id: 'c3', kind: 'text', text: 'c', color: 'hsl(45deg 93% 47% / 0.8)' },
      { id: 'c4', kind: 'text', text: 'd', color: 'transparent' },
    ],
  }));
});

test('W11-M3 QA [H3, H4, M3, M4, M5, L1, L2, L3]: timing merge, ArchivalMedia, SvgMobject single-scale, IK restore, editability & validation', () => {
  // H3: Timing override on studio-added node keeps target opacity and emits SINGLE enter tween
  const stageH3 = new Stage({ width: 1920, height: 1080 });
  const tlH3 = new Timeline({ fps: 60 });
  applyContentSidecar(stageH3, tlH3, {
    version: 1,
    addedNodes: [{ id: 's_node', kind: 'rect', width: 100, height: 60, fill: '#EAB308' }],
    nodeOverrides: { s_node: { enterAt: 1.0, enterDuration: 0.5 } },
    deletedNodeIds: [],
    sfxCues: [],
  });
  const enterTweens = tlH3.tweens.filter((tw) => tw.label === 'content:enter:s_node');
  assert.equal(enterTweens.length, 1, 'Expected exactly one enter tween on studio-added node');
  tlH3.evaluateFrame(0);
  const sNode = stageH3.root.children.find((n) => n.id === 's_node');
  assert.equal(sNode.opacity, 0);
  tlH3.evaluateTime(1.5);
  assert.ok(Math.abs(sNode.opacity - 1) < 1e-6, `Expected opacity=1 after enter, got ${sNode.opacity}`);

  // Also test override with explicit opacity 0.65 alongside enterAt
  applyContentSidecar(stageH3, tlH3, {
    version: 1,
    addedNodes: [{ id: 's_node', kind: 'rect', width: 100, height: 60, fill: '#EAB308', enterAt: 0.5, enterDuration: 0.5 }],
    nodeOverrides: { s_node: { opacity: 0.65 } },
    deletedNodeIds: [],
    sfxCues: [],
  });
  const sNode2 = stageH3.root.children.find((n) => n.id === 's_node');
  tlH3.evaluateFrame(0);
  assert.equal(sNode2.opacity, 0);
  tlH3.evaluateTime(1.0);
  assert.ok(Math.abs(sNode2.opacity - 0.65) < 1e-6, `Expected opacity=0.65 after enter, got ${sNode2.opacity}`);

  // H4: ArchivalMedia grayscale & vignette mapping
  const stageH4 = new Stage({ width: 1920, height: 1080 });
  const tlH4 = new Timeline({ fps: 60 });
  applyContentSidecar(stageH4, tlH4, {
    version: 1,
    addedNodes: [
      { id: 'img_partial', kind: 'image', src: '/assets/demo.png', width: 200, height: 120, grayscale: 0.35, vignette: 0.45 },
      { id: 'img_off', kind: 'image', src: '/assets/demo.png', width: 200, height: 120, grayscale: 0, vignette: 0 },
    ],
    nodeOverrides: {},
    deletedNodeIds: [],
    sfxCues: [],
  });
  const imgPartial = stageH4.root.children.find((n) => n.id === 'img_partial');
  const imgOff = stageH4.root.children.find((n) => n.id === 'img_off');
  assert.equal(imgPartial.grayscale, true);
  assert.equal(imgPartial.desaturate, 0.35);
  assert.equal(imgPartial.vignette, true);
  assert.equal(imgPartial.vignetteStrength, 0.45);
  assert.equal(imgOff.grayscale, false);
  assert.equal(imgOff.desaturate, 0);
  assert.equal(imgOff.vignette, false);
  assert.equal(imgOff.vignetteStrength, 0);

  // M3: SvgMobject single scaling (no vertex + node double-scale)
  const stageM3 = new Stage({ width: 1920, height: 1080 });
  const tlM3 = new Timeline({ fps: 60 });
  const unitSvg = '<svg viewBox="0 0 100 50"><rect x="0" y="0" width="100" height="50" fill="#EAB308"/></svg>';
  applyContentSidecar(stageM3, tlM3, {
    version: 1,
    addedNodes: [{ id: 'svg_scaled', kind: 'svg', svgXml: unitSvg, width: 100, height: 50, scale: 2 }],
    nodeOverrides: {},
    deletedNodeIds: [],
    sfxCues: [],
  });
  const svgScaled = stageM3.root.children.find((n) => n.id === 'svg_scaled');
  assert.equal(svgScaled.scaleX, 2);
  assert.equal(svgScaled.scaleY, 2);
  const localB = svgScaled.getLocalBounds();
  assert.ok(Math.abs(localB.width - 100) < 2, `Expected unbaked local width ~100, got ${localB.width}`);
  const worldB = svgScaled.getWorldBounds();
  assert.ok(Math.abs(worldB.width - 200) < 4, `Expected single-scaled world width ~200, got ${worldB.width}`);

  // M4: StickCharacterRig ikTargets, ikBendOverrides & solved joint nodes restored on Undo/clear
  const stageM4 = new Stage({ width: 1920, height: 1080 });
  const tlM4 = new Timeline({ fps: 60 });
  const rig = new StickCharacterRig({ id: 'rig_ik', pose: 'idle' });
  rig.ikTargets = { handL: { x: -40, y: -60 }, handR: null, footL: null, footR: null };
  rig.ikBendOverrides = { handL: -1, handR: null, footL: null, footR: null };
  rig._syncJointNodes(rig._solveJoints());
  const origHandL = { ...rig._solveJoints().handL };
  stageM4.add(rig);
  applyContentSidecar(stageM4, tlM4, {
    version: 1,
    addedNodes: [],
    nodeOverrides: { rig_ik: { pose: 'point' } },
    deletedNodeIds: [],
    sfxCues: [],
  });
  assert.equal(rig.ikTargets.handL, null);
  applyContentSidecar(stageM4, tlM4, createEmptyContentSidecar());
  assert.deepEqual(rig.ikTargets.handL, { x: -40, y: -60 });
  assert.equal(rig.ikBendOverrides.handL, -1);
  // Also assert the rig's live synced joint node matches the restored IK hand position!
  const restoredHandL = rig._jointNodes?.handL ?? rig._solveJoints().handL;
  assert.ok(Math.abs(restoredHandL.x - origHandL.x) < 1e-3 && Math.abs(restoredHandL.y - origHandL.y) < 1e-3,
    `Expected restored handL joint (${origHandL.x}, ${origHandL.y}), got (${restoredHandL.x}, ${restoredHandL.y})`);

  // M5: exitAt < enterAt rejected directly AND across merged addedNodes + nodeOverrides
  assert.throws(() => validateContentSidecar({
    version: 1,
    addedNodes: [{ id: 'bad_t', kind: 'text', text: 'x', enterAt: 3, exitAt: 2 }],
  }), (e) => e.statusCode === 400);
  assert.throws(() => validateContentSidecar({
    version: 1,
    addedNodes: [{ id: 'merged_t', kind: 'text', text: 'x', enterAt: 4 }],
    nodeOverrides: { merged_t: { exitAt: 2 } },
  }), (e) => e.statusCode === 400);

  // L1: analyzeNodeEditability includes Signal-bound own props even when _valueSignal != null
  const sigNode = new TextNode({ id: 'sig_both', text: '0' });
  sigNode._valueSignal = new Signal(1);
  sigNode.x = new Signal(100);
  const ed = analyzeNodeEditability(sigNode);
  assert.equal(ed.tier, 'imperative-guarded');
  assert.ok(ed.blockedFields.includes('text'));
  assert.ok(ed.blockedFields.includes('x'), 'Expected own Signal prop "x" to be blocked even with _valueSignal set');

  // L2: validateSafeLocalMediaSrc rejects // and double-encoded traversal
  assert.throws(() => validateSafeLocalMediaSrc('/assets//evil.png'), (e) => e.statusCode === 400);
  assert.throws(() => validateSafeLocalMediaSrc('/assets/%252e%252e/evil.png'), (e) => e.statusCode === 400);
  assert.equal(validateSafeLocalMediaSrc('/__scene_dir/my%20badge.svg', { requireSvgExt: true }), '/__scene_dir/my%20badge.svg');

  // L3: arrow.label max length aligned to 120 chars
  assert.throws(() => validateContentSidecar({
    version: 1,
    addedNodes: [{ id: 'arr_long', kind: 'arrow', x1: 0, y1: 0, x2: 100, y2: 0, label: 'a'.repeat(121) }],
  }), (e) => e.statusCode === 400);
});

test('W11-M3 QA [M1]: Timeline.loadTimings & validateTimingsSidecar are atomic and preserve beat duration on move', () => {
  const tl = new Timeline({ fps: 60 });
  tl.addMarker('m_orig', 1.0);
  tl.beats.set('b1', { id: 'b1', start: 0, end: 2.5, duration: 2.5, text: 'First', chapter: null });

  // Atomic: invalid second beat leaves markers and beat b1 untouched!
  assert.throws(() => tl.loadTimings({
    markers: [{ name: 'm_should_not_persist', timeSec: 5 }],
    beats: [
      { id: 'b_good', startSec: 1, durationSec: 1 },
      { id: 'b_bad', startSec: 2, endSec: 2 },
    ],
  }), RangeError);
  assert.equal(tl.markers.has('m_should_not_persist'), false);
  assert.equal(tl.beats.has('b_good'), false);
  assert.equal(tl.markers.has('m_orig'), true);

  // Rejects duration: 0, end === start, cross-unit startFrame/fps >= endSec, >500 deletes
  assert.throws(() => tl.loadTimings({ beats: [{ id: 'z', startSec: 1, durationSec: 0 }] }), RangeError);
  assert.throws(() => tl.loadTimings({ beats: [{ id: 'z', startFrame: 120, endSec: 1.5 }] }), RangeError);
  assert.throws(() => tl.loadTimings({ deletedBeats: Array.from({ length: 501 }, (_, i) => `b${i}`) }), RangeError);
  assert.throws(() => validateTimingsSidecar({ version: 1, beats: [{ id: 'z', startSec: 1, durationSec: 0 }] }), (e) => e.statusCode === 400);
  assert.throws(() => validateTimingsSidecar({ version: 1, beats: [{ id: 'z', startFrame: 180, endSec: 2.0 }] }), (e) => e.statusCode === 400);
  assert.throws(() => validateTimingsSidecar({ version: 1, deletedMarkers: Array.from({ length: 501 }, (_, i) => `m${i}`) }), (e) => e.statusCode === 400);

  // Marker object-map supports `frame`
  assert.doesNotThrow(() => validateTimingsSidecar({ version: 1, markers: { m_fr: { frame: 90 } } }));
  tl.loadTimings({ markers: { m_fr: { frame: 90 } } });
  assert.equal(tl.markers.get('m_fr').time, 1.5);

  // Moving beat b1 via { id: 'b1', start: 5 } preserves its 2.5s duration -> end = 7.5
  tl.loadTimings({ beats: [{ id: 'b1', start: 5 }] });
  const moved = tl.beats.get('b1');
  assert.equal(moved.start, 5);
  assert.equal(moved.end, 7.5);
  assert.equal(moved.duration, 2.5);

  // CollabStore validateTimingsPatch M1 parity
  const storeTmp = path.join(os.tmpdir(), 'fremion-collab-m1-parity.js');
  const collab = new CollabStore(storeTmp);
  assert.throws(() => collab.createProposal({
    author: { role: 'agent', name: 'qa-bot' },
    target: 'timings',
    title: 'Too many deletes',
    patch: { version: 1, deletedBeats: Array.from({ length: 501 }, (_, i) => `b${i}`) },
  }), (e) => e.statusCode === 400);
  assert.throws(() => collab.createProposal({
    author: { role: 'agent', name: 'qa-bot' },
    target: 'timings',
    title: 'Zero dur beat',
    patch: { version: 1, beats: [{ id: 'z', startSec: 1, durationSec: 0 }] },
  }), (e) => e.statusCode === 400);
  assert.throws(() => collab.createProposal({
    author: { role: 'agent', name: 'qa-bot' },
    target: 'timings',
    title: 'Equal start/end',
    patch: { version: 1, beats: [{ id: 'z', startSec: 2, endSec: 2 }] },
  }), (e) => e.statusCode === 400);
  assert.throws(() => collab.createProposal({
    author: { role: 'agent', name: 'qa-bot' },
    target: 'timings',
    title: 'Cross-unit beat',
    patch: { version: 1, beats: [{ id: 'z', startFrame: 120, endSec: 1.5 }] },
  }), (e) => e.statusCode === 400);
  assert.doesNotThrow(() => collab.createProposal({
    author: { role: 'agent', name: 'qa-bot' },
    target: 'timings',
    title: 'Marker frame obj-map',
    patch: { version: 1, markers: { m_fr: { frame: 90 } } },
  }));
});

test('W11-M3 QA [H1, H2, H6, H7, M2]: customPath scoping/Undo, baseLayoutSnapshot order, SVG %20 decode, size cap & cache invalidation', async () => {
  const dir = await makeTempDir();
  const scenePath = path.join(dir, 'scene.js');
  const svgPath = path.join(dir, 'my icon.svg');
  await fs.writeFile(svgPath, '<svg viewBox="0 0 40 40"><rect x="0" y="0" width="40" height="40" fill="#EAB308"/></svg>', 'utf8');
  await fs.writeFile(scenePath, `
import { TextNode, PALETTE } from ${JSON.stringify(INDEX_URL)};
export const id = 'qa-scene';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 180;
export function setup({ stage, timeline }) {
  const t = new TextNode({ id: 'orig_title', text: 'Gốc', x: 10, y: 20, fontSize: 40, color: PALETTE.inkPure });
  stage.add(t);
  timeline.registerTarget(t);
  timeline.addMarker('m0', 0.5);
  return { t };
}
export function draw({ frame, timeline }) {
  timeline.evaluateFrame(frame);
}
`, 'utf8');

  // H7 + M2: %20 SVG preload & computeSceneCacheKey invalidation on SVG byte change
  const contentWithSpaceSvg = {
    version: 1,
    addedNodes: [{ id: 'sp_svg', kind: 'svg', src: '/__scene_dir/my%20icon.svg', x: 200, y: 0, width: 40, height: 40 }],
    nodeOverrides: {},
    deletedNodeIds: [],
    sfxCues: [],
  };
  await fs.writeFile(path.join(dir, 'scene.content.json'), JSON.stringify(contentWithSpaceSvg), 'utf8');

  const resolved1 = await resolveSceneSidecars(scenePath);
  assert.ok(resolved1.contentSvgXmlBySrc['/__scene_dir/my%20icon.svg']?.includes('#EAB308'));
  const sceneDefMock = { scenePath, sceneDir: dir, id: 'qa-scene', width: 1920, height: 1080, fps: 60, durationInFrames: 180 };
  const paramsMock = { crf: 18, preset: 'fast', imageFormat: 'png', dedupStaticFrames: true };
  const key1 = await computeSceneCacheKey(sceneDefMock, paramsMock, null);
  await fs.writeFile(svgPath, '<svg viewBox="0 0 40 40"><rect x="0" y="0" width="40" height="40" fill="#60A5FA"/></svg>', 'utf8');
  const key2 = await computeSceneCacheKey(sceneDefMock, paramsMock, null);
  assert.notEqual(key1, key2, 'Cache key MUST change when external .svg bytes change');

  // M2: Oversized (> 200KB) & missing SVG fail loudly
  const bigSvgPath = path.join(dir, 'huge.svg');
  await fs.writeFile(bigSvgPath, `<svg viewBox="0 0 10 10">${' '.repeat(200_050)}</svg>`, 'utf8');
  await assert.rejects(() => resolveSceneSidecars(scenePath, {
    content: { version: 1, addedNodes: [{ id: 'big', kind: 'svg', src: '/__scene_dir/huge.svg' }] },
  }), /200000/);
  await assert.rejects(() => resolveSceneSidecars(scenePath, {
    content: { version: 1, addedNodes: [{ id: 'miss', kind: 'svg', src: '/__scene_dir/missing.svg' }] },
  }));

  // Studio server checks: H1, H2, H6
  let studio = null;
  try {
    studio = await bootStudio(scenePath, { port: 0, watch: false, disableSessionRegistry: true });
    const base = studio.url;
    const meta = (await httpRequest(`${base}/api/scene`)).json;
    const csrf = meta.csrfToken;

    // H1: ENOENT GET on custom path returns empty sidecar, NOT live scene.content.json!
    const draftGet = await httpRequest(`${base}/api/content?path=${encodeURIComponent('missing.content.json')}`);
    assert.equal(draftGet.status, 200);
    assert.equal(draftGet.json.content.addedNodes.length, 0);

    // Attach live SSE client to prove custom draft POST emits ZERO sidecar-updated events
    const draftSseEvents = [];
    const draftSseReq = http.get(`${base}/api/events`, (sseRes) => {
      let buf = '';
      sseRes.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const evMatch = /^event:\s*(.+)$/m.exec(block);
          const dataMatch = /^data:\s*(.+)$/m.exec(block);
          if (evMatch && dataMatch) {
            try { draftSseEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) }); } catch { /* ignore */ }
          }
        }
      });
    });
    await new Promise((r) => setTimeout(r, 80));

    // H1: POST to draft.content.json writes draft WITHOUT polluting live state or SSE
    const draftPost = await httpRequest(`${base}/api/content?path=${encodeURIComponent('draft.content.json')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({
        version: 1,
        addedNodes: [{ id: 'draft_only', kind: 'text', text: 'Draft', x: 0, y: 0 }],
      }),
    });
    assert.equal(draftPost.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(draftSseEvents.some((e) => e.event === 'sidecar-updated'), false, 'Custom draft POST must NOT broadcast sidecar-updated');
    const liveScene = (await httpRequest(`${base}/api/scene`)).json;
    assert.equal(liveScene.contentSidecar.addedNodes[0].id, 'sp_svg');
    assert.equal(fsSync.existsSync(path.join(dir, 'draft.content.json')), true);

    // H1: Overwriting existing draft.content.json and calling Undo restores previous draft (does NOT unlink!)
    const draftPost2 = await httpRequest(`${base}/api/content?path=${encodeURIComponent('draft.content.json')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({
        version: 1,
        addedNodes: [{ id: 'draft_v2', kind: 'text', text: 'Draft V2', x: 0, y: 0 }],
      }),
    });
    assert.equal(draftPost2.status, 200);
    const undoDraftOverwrite = await httpRequest(`${base}/api/collab/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(undoDraftOverwrite.status, 200);
    assert.equal(fsSync.existsSync(path.join(dir, 'draft.content.json')), true);
    const restoredDraft = JSON.parse(await fs.readFile(path.join(dir, 'draft.content.json'), 'utf8'));
    assert.equal(restoredDraft.addedNodes[0].id, 'draft_only');

    // H1: Second Undo removes the newly created draft.content.json without touching live content
    const undoDraft = await httpRequest(`${base}/api/collab/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(undoDraft.status, 200);
    assert.equal(fsSync.existsSync(path.join(dir, 'draft.content.json')), false);
    const liveAfterUndo = (await httpRequest(`${base}/api/scene`)).json;
    assert.equal(liveAfterUndo.contentSidecar.addedNodes[0].id, 'sp_svg');
    draftSseReq.destroy();

    // H2: POST /api/layout preserves studio-added node & positions both scene & content nodes
    const layPost = await httpRequest(`${base}/api/layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({ version: 1, nodes: { orig_title: { x: 150 }, sp_svg: { x: 350 } }, waypoints: {} }),
    });
    assert.equal(layPost.status, 200);
    const sceneAfterLay = (await httpRequest(`${base}/api/scene`)).json;
    assert.equal(sceneAfterLay.nodes.find((n) => n.id === 'orig_title')?.x, 150);
    assert.equal(sceneAfterLay.nodes.find((n) => n.id === 'sp_svg')?.x, 350);

    // H2 rollback: POST /api/layout write failure restores BOTH original & studio-added nodes to prior layout (NOT failed x=999)
    const dirAsLayout = path.join(dir, 'fail.layout.json');
    await fs.mkdir(dirAsLayout);
    const lFail = await httpRequest(`${base}/api/layout?path=${encodeURIComponent('fail.layout.json')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({ version: 1, nodes: { orig_title: { x: 999 }, sp_svg: { x: 999 } }, waypoints: {} }),
    });
    assert.ok(lFail.status >= 400);
    const sceneAfterLFail = (await httpRequest(`${base}/api/scene`)).json;
    assert.equal(sceneAfterLFail.nodes.find((n) => n.id === 'orig_title')?.x, 150);
    assert.equal(sceneAfterLFail.nodes.find((n) => n.id === 'sp_svg')?.x, 350);

    // H6: Timings write failure rolls back AND keeps layoutSidecar applied
    const dirAsTimings = path.join(dir, 'fail.timings.json');
    await fs.mkdir(dirAsTimings);
    const tFail = await httpRequest(`${base}/api/timings?path=${encodeURIComponent('fail.timings.json')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({ version: 1, markers: [{ name: 'm_fail', timeSec: 2.0 }] }),
    });
    assert.ok(tFail.status >= 400);
    const sceneAfterTFail = (await httpRequest(`${base}/api/scene`)).json;
    assert.equal(sceneAfterTFail.nodes.find((n) => n.id === 'orig_title')?.x, 150);
    assert.equal(sceneAfterTFail.nodes.find((n) => n.id === 'sp_svg')?.x, 350);

    // H6: Live collabStore.save() failure leaves ZERO ghost history entries in /api/collab/state
    const collabPath = path.join(dir, 'scene.collab.json');
    await fs.rm(collabPath, { recursive: true, force: true });
    await fs.mkdir(collabPath);
    const beforeCollabState = (await httpRequest(`${base}/api/collab/state`)).json;
    const beforeHistLen = beforeCollabState.history.total;
    const postGhostRes = await httpRequest(`${base}/api/content?path=${encodeURIComponent('ghost-check.content.json')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({ version: 1, addedNodes: [{ id: 'g1', kind: 'text', text: 'G', x: 0, y: 0 }] }),
    });
    assert.equal(postGhostRes.status, 200);
    assert.equal(postGhostRes.json.historyEntry, null);
    const afterCollabState = (await httpRequest(`${base}/api/collab/state`)).json;
    assert.equal(afterCollabState.history.total, beforeHistLen, 'Failed collabStore.save() must NOT leave a ghost history entry');
    await fs.rm(collabPath, { recursive: true, force: true });

    // H6: CollabStore capture/restore prevents ghost history entries
    const store = new CollabStore(scenePath);
    const histSnap = store.captureHistorySnapshot();
    store.recordHistory({
      actor: { role: 'human', name: 'qa' },
      summary: 'Ghost candidate',
      target: 'content',
      before: {},
      after: {},
    });
    assert.equal(store.history.length, 1);
    store.restoreHistorySnapshot(histSnap);
    assert.equal(store.history.length, 0);
  } finally {
    await studio?.close?.();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('W11-M3 regression: POST /api/content records clean relative path & Undo returns 200 through directory alias/junction/symlink', async () => {
  const realDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w11m3-alias-real-'));
  const linkParent = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w11m3-alias-link-'));
  const aliasDir = path.join(linkParent, 'scene_alias');
  let studio;
  try {
    const sceneSrc = `
import { TextNode, PALETTE } from ${JSON.stringify(INDEX_URL)};
export const id = 'w11m3-alias';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 180;
export async function setup({ stage, timeline }) {
  stage.add(new TextNode({ id: 'orig_title', text: 'Alias Title', x: 0, y: 0, fontSize: 44, color: PALETTE.inkPure }));
  timeline.loadBeats({
    chapters: [{ id: 'ch1', title: 'Chương 1', startSec: 0 }],
    beats: [{ id: 'b1', chapter: 'ch1', start: 0, end: 2, narration: 'Mở đầu' }],
  });
}
`;
    await fs.writeFile(path.join(realDir, 'scene.js'), sceneSrc, 'utf8');
    await fs.symlink(realDir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir');

    const aliasedScenePath = path.join(aliasDir, 'scene.js');
    studio = await bootStudio(aliasedScenePath, { port: 0, watch: false, disableSessionRegistry: true });
    const base = studio.url.replace(/\/$/, '');
    const csrf = (await httpRequest(`${base}/api/scene`)).json.csrfToken;

    const postRes = await httpRequest(`${base}/api/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({
        version: 1,
        addedNodes: [{ id: 'alias_note', kind: 'text', text: 'Via Alias', x: 0, y: 0 }],
      }),
    });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.json.historyEntry?.before?.path, 'scene.content.json');
    assert.equal(postRes.json.historyEntry?.after?.path, 'scene.content.json');
    assert.equal(String(postRes.json.historyEntry?.before?.path || '').includes('..'), false);
    assert.equal(String(postRes.json.historyEntry?.after?.path || '').includes('..'), false);

    // Absolute path through the directory alias also resolves cleanly (without hiding internal symlinks)
    const aliasedCustomPath = path.join(aliasDir, 'draft-alias.content.json');
    const draftRes = await httpRequest(`${base}/api/content?path=${encodeURIComponent(aliasedCustomPath)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({
        version: 1,
        addedNodes: [{ id: 'draft_alias', kind: 'text', text: 'Draft Alias', x: 0, y: 0 }],
      }),
    });
    assert.equal(draftRes.status, 200);
    assert.equal(draftRes.json.historyEntry?.after?.path, 'draft-alias.content.json');

    // Internal symlink pointing INSIDE realDir must still be rejected with 403 even via aliased absolute path
    const innerTarget = path.join(realDir, 'inner_real');
    const innerLink = path.join(realDir, 'inner_link');
    await fs.mkdir(innerTarget, { recursive: true });
    await fs.symlink(innerTarget, innerLink, process.platform === 'win32' ? 'junction' : 'dir');
    const symlinkRes = await httpRequest(`${base}/api/content?path=${encodeURIComponent(path.join(aliasDir, 'inner_link', 'evil.content.json'))}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: JSON.stringify({ version: 1, addedNodes: [] }),
    });
    assert.equal(symlinkRes.status, 403);

    // Internal loop symlink pointing back to realDir itself must ALSO be rejected with 403 (direct & aliased)
    const loopLink = path.join(realDir, 'loop_to_self');
    await fs.symlink(realDir, loopLink, process.platform === 'win32' ? 'junction' : 'dir');
    for (const loopTarget of [
      path.join(realDir, 'loop_to_self', 'evil-loop.content.json'),
      path.join(aliasDir, 'loop_to_self', 'evil-loop.content.json'),
    ]) {
      const loopRes = await httpRequest(`${base}/api/content?path=${encodeURIComponent(loopTarget)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
        body: JSON.stringify({ version: 1, addedNodes: [] }),
      });
      assert.equal(loopRes.status, 403, `Loop symlink must be rejected with 403: ${loopTarget}`);
    }

    // Both Undos succeed with 200 instead of 403 path traversal
    const undo1 = await httpRequest(`${base}/api/collab/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(undo1.status, 200);
    assert.equal(fsSync.existsSync(path.join(realDir, 'draft-alias.content.json')), false);

    const undo2 = await httpRequest(`${base}/api/collab/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
      body: '{}',
    });
    assert.equal(undo2.status, 200);
    assert.equal(undo2.json.contentSidecar, null);
    assert.equal(fsSync.existsSync(path.join(realDir, 'scene.content.json')), false);
  } finally {
    await studio?.close?.();
    await fs.rm(linkParent, { recursive: true, force: true });
    await fs.rm(realDir, { recursive: true, force: true });
  }
});
