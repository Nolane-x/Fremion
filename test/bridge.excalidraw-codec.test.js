import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { Stage } from '../src/core/stage.js';
import { Group } from '../src/core/node.js';
import { Timeline } from '../src/core/timeline.js';
import { Composition } from '../src/core/composition.js';
import { PALETTE } from '../src/core/palette.js';
import { TextNode } from '../src/primitives/text-node.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { HighlightBox, VectorArrow } from '../src/primitives/annotations.js';
import { GeoMap2D, SvgIcon, SubtitleTrack, CameraJourney, TransformMatchingMath } from '../src/index.js';
import { applyLayoutSidecar } from '../src/studio/server.js';
import {
  ExcalidrawCodecError,
  normalizeExcalidrawDocument,
  sceneToExcalidraw,
  excalidrawToSceneSpec,
  generateSceneModule,
} from '../src/bridge/excalidraw-codec.js';
import {
  VoiceoverAdapterError,
  MockSilentVoiceAdapter,
  FileAudioVoiceAdapter,
  HttpTtsAdapter,
} from '../src/audio/voiceover-adapter.js';
import { decodeWav } from '../src/audio/wav-encoder.js';
import {
  makeValidExcalidraw,
  makeMalformedExcalidraw,
  makePngBuffer,
  makeDirectorBrief,
} from './e2e/lib/fixtures.mjs';

test('excalidrawToSceneSpec rejects all 6 malformed Excalidraw kinds plus corrupt variants', () => {
  const kinds = [
    'wrong-type',
    'missing-elements',
    'invalid-json-text',
    'null',
    'bad-version',
    'corrupt-element',
  ];

  for (const kind of kinds) {
    const bad = makeMalformedExcalidraw(kind);
    assert.throws(
      () => excalidrawToSceneSpec(bad),
      (err) =>
        err instanceof ExcalidrawCodecError &&
        /excalidraw|invalid|version|elements|json|type|corrupt/i.test(err.message),
      `Expected ExcalidrawCodecError for malformed kind "${kind}"`,
    );
  }

  assert.throws(() => excalidrawToSceneSpec([]), ExcalidrawCodecError);
  assert.throws(
    () => excalidrawToSceneSpec({ type: 'excalidraw', elements: [] }),
    ExcalidrawCodecError,
  );
  assert.throws(
    () =>
      excalidrawToSceneSpec({
        type: 'excalidraw',
        version: 2,
        elements: [{ id: 'bad_w', type: 'rectangle', x: 0, y: 0, width: -10, height: 20 }],
      }),
    ExcalidrawCodecError,
  );
});

test('handles empty elements: [] board cleanly and round-trips back to elements: []', async () => {
  const emptyDoc = {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements: [],
    appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
    files: {},
  };

  const spec = excalidrawToSceneSpec(emptyDoc);
  assert.equal(spec.width, 1920);
  assert.equal(spec.height, 1080);
  assert.equal(spec.fps, 60);
  assert.ok(spec.durationInFrames >= 1);
  assert.equal(spec.nodes.length, 0);

  const code = generateSceneModule(spec);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-empty-'));
  try {
    const sceneFile = path.join(tmpDir, 'empty-scene.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const rt = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0 });
    assert.equal(rt.type, 'excalidraw');
    assert.equal(rt.version, 2);
    assert.deepEqual(rt.elements, []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('filters isDeleted: true elements before validation and normalizes legacy v1 fields', async () => {
  const base = makeValidExcalidraw({ includeDeleted: true, includeLegacy: true });
  base.version = 1;
  // Inject a corrupt deleted ghost to verify isDeleted filtering happens before element validation
  base.elements.push({ id: 'corrupt_deleted', isDeleted: true, x: 'NaN' });
  // Also test strokeSharpness: 'sharp'
  base.elements.push({
    id: 'legacy_sharp',
    type: 'diamond',
    x: 1400,
    y: 200,
    width: 120,
    height: 120,
    strokeColor: '#F5F5F7',
    opacity: 80,
    strokeSharpness: 'sharp',
    isDeleted: false,
  });

  const normalized = normalizeExcalidrawDocument(base);
  assert.equal(normalized.version, 2);
  assert.equal(normalized.elements.some((e) => e.id === 'deleted_ghost' || e.id === 'corrupt_deleted'), false);

  const legacyRectNorm = normalized.elements.find((e) => e.id === 'legacy_rect');
  assert.ok(legacyRectNorm);
  assert.equal(Object.hasOwn(legacyRectNorm, 'boundElementIds'), false);
  assert.equal(Object.hasOwn(legacyRectNorm, 'strokeSharpness'), false);
  assert.deepEqual(legacyRectNorm.boundElements, [{ id: 'arrow_1', type: 'arrow' }]);
  assert.deepEqual(legacyRectNorm.roundness, { type: 3 });

  const legacySharpNorm = normalized.elements.find((e) => e.id === 'legacy_sharp');
  assert.ok(legacySharpNorm);
  assert.equal(Object.hasOwn(legacySharpNorm, 'strokeSharpness'), false);
  assert.equal(legacySharpNorm.roundness, null);

  const spec = excalidrawToSceneSpec(base);
  const code = generateSceneModule(spec);
  assert.equal(code.includes('deleted_ghost'), false);
  assert.equal(code.includes('corrupt_deleted'), false);
  assert.equal(code.includes('boundElementIds'), false);
  assert.equal(code.includes('strokeSharpness'), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-legacy-'));
  try {
    const sceneFile = path.join(tmpDir, 'legacy-scene.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const rt = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0 });
    const rtLegacy = rt.elements.find((e) => e.id === 'legacy_rect');
    assert.ok(rtLegacy);
    assert.equal(Object.hasOwn(rtLegacy, 'boundElementIds'), false);
    assert.equal(Object.hasOwn(rtLegacy, 'strokeSharpness'), false);
    assert.ok(Array.isArray(rtLegacy.boundElements) && rtLegacy.boundElements[0].id === 'arrow_1');
    assert.deepEqual(rtLegacy.roundness, { type: 3 });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('normalizes NFD Vietnamese text to NFC and maps math delimiters, ellipses, diamonds, freedraw, and containerId', async () => {
  const nfdTitle = 'Đạo hàm & Tích phân — Ơ Ư Ả Ạ'.normalize('NFD');
  const nfcTitle = nfdTitle.normalize('NFC');
  const doc = makeValidExcalidraw({
    title: nfdTitle,
    latex: '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
  });
  doc.elements.find((e) => e.id === 'txt_title_vi').text = nfdTitle;

  doc.elements.push(
    {
      id: 'inline_math_text',
      type: 'text',
      x: 200,
      y: 120,
      width: 180,
      height: 50,
      strokeColor: '#F5F5F7',
      opacity: 100,
      text: '$e^{i\\pi}+1=0$',
      isDeleted: false,
    },
    {
      id: 'circle_geom',
      type: 'ellipse',
      x: 1500,
      y: 220,
      width: 140,
      height: 100,
      strokeColor: '#60A5FA',
      backgroundColor: '#101014',
      opacity: 100,
      isDeleted: false,
    },
    {
      id: 'diamond_geom',
      type: 'diamond',
      x: 1500,
      y: 420,
      width: 120,
      height: 120,
      strokeColor: '#14B8A6',
      opacity: 100,
      isDeleted: false,
    },
  );

  const spec = excalidrawToSceneSpec(doc);
  const titleNode = spec.nodes.find((n) => n.id === 'txt_title_vi');
  assert.ok(titleNode);
  assert.equal(titleNode.nodeType, 'TextNode');
  assert.equal(titleNode.text, nfcTitle);
  assert.ok(Math.abs(titleNode.x - 0) < 1e-3);
  assert.ok(Math.abs(titleNode.y - -288) < 1e-3);

  const eqNode = spec.nodes.find((n) => n.id === 'eq_integral');
  assert.ok(eqNode);
  assert.equal(eqNode.nodeType, 'MathExpr');
  assert.equal(eqNode.containerId, 'box_highlight');

  const inlineMath = spec.nodes.find((n) => n.id === 'inline_math_text');
  assert.ok(inlineMath);
  assert.equal(inlineMath.nodeType, 'MathExpr');
  assert.equal(inlineMath.latex, 'e^{i\\pi}+1=0');
  assert.equal(inlineMath.props.displayMode, false);

  const hlNode = spec.nodes.find((n) => n.id === 'box_highlight');
  assert.ok(hlNode);
  assert.equal(hlNode.nodeType, 'HighlightBox');
  assert.equal(hlNode.meta?.allowOverlap, true);

  const sketchNode = spec.nodes.find((n) => n.id === 'sketch_curve');
  assert.ok(sketchNode);
  assert.equal(sketchNode.nodeType, 'VectorPath');
  assert.ok(Math.abs(sketchNode.opacity - 0.9) < 1e-6);
  assert.ok(Array.isArray(sketchNode.props.segments) && sketchNode.props.segments.length === 3);

  const code = generateSceneModule(spec);
  assert.equal(code, code.normalize('NFC'));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-nfd-'));
  try {
    const sceneFile = path.join(tmpDir, 'nfd-scene.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const rt = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0 });
    const rtTitle = rt.elements.find((e) => e.id === 'txt_title_vi');
    const titleIn = doc.elements.find((e) => e.id === 'txt_title_vi');
    assert.ok(rtTitle);
    assert.equal(rtTitle.text, nfcTitle);
    assert.ok(Math.abs(rtTitle.x - titleIn.x) <= 2);
    assert.ok(Math.abs(rtTitle.y - titleIn.y) <= 2);

    const rtEq = rt.elements.find((e) => e.id === 'eq_integral');
    assert.ok(rtEq);
    assert.equal(rtEq.containerId, 'box_highlight');
    assert.equal(rtEq.customData?.fremion?.enterAt, 0.5);
    assert.equal(rtEq.customData?.fremion?.duration, 0.65);
    assert.equal(rtEq.customData?.fremion?.ease, 'power3.inOut');
    assert.equal(rtEq.customData?.fremion?.sfx, 'chime');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('preserves negative coords, angle, opacity 0/100, zero-dimension arrow/line, and enclosing frame offsets', async () => {
  const angle45 = 0.785398;
  const doc = {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements: [
      {
        id: 'shot_2',
        type: 'frame',
        x: 2040,
        y: 0,
        width: 1920,
        height: 1080,
        name: 'Shot 02',
        isDeleted: false,
      },
      {
        id: 'shot_2_title',
        type: 'text',
        frameId: 'shot_2',
        x: 2600,
        y: 500,
        width: 800,
        height: 80,
        strokeColor: '#F5F5F7',
        opacity: 100,
        text: 'Khung hình 2',
        isDeleted: false,
      },
      {
        id: 'neg_rot_box',
        type: 'rectangle',
        x: -120,
        y: -60,
        width: 240,
        height: 120,
        angle: angle45,
        strokeColor: '#F5F5F7',
        opacity: 0,
        isDeleted: false,
        customData: {
          fremion: { nodeType: 'VectorPath', nodeId: 'neg_rot_box', enterAt: 0, duration: 0.5 },
        },
      },
      {
        id: 'zero_w_arrow',
        type: 'arrow',
        x: 960,
        y: 470,
        width: 0,
        height: 140,
        points: [[0, 0], [0, 140]],
        strokeColor: '#EAB308',
        opacity: 100,
        isDeleted: false,
        customData: {
          fremion: { nodeType: 'VectorArrow', nodeId: 'zero_w_arrow', enterAt: 0.2, duration: 0.4 },
        },
      },
      {
        id: 'zero_h_line',
        type: 'line',
        x: 860,
        y: 540,
        width: 200,
        height: 0,
        points: [[0, 0], [200, 0]],
        strokeColor: '#60A5FA',
        opacity: 100,
        isDeleted: false,
      },
    ],
    appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
    files: {},
  };

  const spec = excalidrawToSceneSpec(doc);
  const shot2Title = spec.nodes.find((n) => n.id === 'shot_2_title');
  assert.ok(shot2Title);
  assert.ok(Math.abs(shot2Title.x - 0) <= 1e-3);
  assert.ok(Math.abs(shot2Title.y - 0) <= 1e-3);

  const code = generateSceneModule(spec);
  assert.doesNotMatch(code, /\bNaN\b|\bInfinity\b/);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-edge-'));
  try {
    const sceneFile = path.join(tmpDir, 'edge-scene.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const rt = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0 });
    for (const el of rt.elements) {
      assert.ok(Number.isFinite(el.x) && Number.isFinite(el.y));
      assert.ok(Number.isFinite(el.width) && Number.isFinite(el.height));
      assert.ok(Number.isFinite(el.angle) && Number.isFinite(el.opacity));
    }

    const rtRot = rt.elements.find((e) => e.id === 'neg_rot_box');
    assert.ok(rtRot);
    assert.ok(Math.abs(rtRot.x - -120) <= 2);
    assert.ok(Math.abs(rtRot.y - -60) <= 2);
    assert.ok(Math.abs(rtRot.angle - angle45) < 1e-4);
    assert.ok(rtRot.opacity <= 1);

    const rtArrow = rt.elements.find((e) => e.id === 'zero_w_arrow');
    assert.ok(rtArrow);
    assert.equal(rtArrow.width, 0);
    assert.equal(rtArrow.height, 140);
    assert.ok(rtArrow.opacity >= 99);

    const rtLine = rt.elements.find((e) => e.id === 'zero_h_line');
    assert.ok(rtLine);
    assert.equal(rtLine.width, 200);
    assert.equal(rtLine.height, 0);

    const rtShot2Title = rt.elements.find((e) => e.id === 'shot_2_title');
    assert.ok(rtShot2Title);
    assert.equal(rtShot2Title.frameId, 'shot_2');
    assert.ok(Math.abs(rtShot2Title.x - 2600) <= 2);
    assert.ok(Math.abs(rtShot2Title.y - 500) <= 2);

    // At frame 30 (0.5s), neg_rot_box has tweened to opacity ~100
    const rt30 = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 30 });
    const rtRot30 = rt30.elements.find((e) => e.id === 'neg_rot_box');
    assert.ok(rtRot30.opacity >= 99);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('maps embedded image + files to ArchivalMedia and round-trips dataURL files', async () => {
  const pngBuf = makePngBuffer({ width: 64, height: 64, bgRgba: [210, 210, 220, 255] });
  const dataURL = `data:image/png;base64,${pngBuf.toString('base64')}`;

  const doc = {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements: [
      {
        id: 'archival_img_1',
        type: 'image',
        x: 896,
        y: 476,
        width: 128,
        height: 128,
        angle: 0,
        opacity: 100,
        fileId: 'img_1',
        isDeleted: false,
      },
    ],
    appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
    files: {
      img_1: { id: 'img_1', mimeType: 'image/png', dataURL },
    },
  };

  const spec = excalidrawToSceneSpec(doc);
  const imgNode = spec.nodes.find((n) => n.id === 'archival_img_1');
  assert.ok(imgNode);
  assert.equal(imgNode.nodeType, 'ArchivalMedia');
  assert.equal(imgNode.src, dataURL);

  const code = generateSceneModule(spec);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-img-'));
  try {
    const sceneFile = path.join(tmpDir, 'img-scene.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const rt = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0 });
    const rtImg = rt.elements.find((e) => e.id === 'archival_img_1');
    assert.ok(rtImg);
    assert.equal(rtImg.type, 'image');
    assert.equal(rt.files?.[rtImg.fileId]?.dataURL, dataURL);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('carries appState.fremionBrief into blueprint.brief and emits timeline.loadBeats(brief) + chapters + sfx', async () => {
  const brief = makeDirectorBrief({ language: 'vi' });
  const doc = makeValidExcalidraw();
  doc.appState.fremionBrief = brief;

  const spec = excalidrawToSceneSpec(doc);
  assert.ok(spec.brief);
  assert.ok(spec.durationInFrames >= 360);

  const codeA = generateSceneModule(spec);
  const codeB = generateSceneModule(spec);
  assert.equal(codeA, codeB, 'generateSceneModule output must be deterministic');
  assert.equal(/Math\.random\s*\(/.test(codeA), false);
  assert.equal(/Georgia/i.test(codeA), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-brief-'));
  try {
    const sceneFile = path.join(tmpDir, 'brief-scene.mjs');
    await fs.writeFile(sceneFile, codeA, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    assert.ok(comp.durationInFrames >= 360);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);
    comp.evaluate(180, ctx);

    assert.equal(ctx.timeline.chapters.filter((c) => c.title === 'NGHỊCH LÝ 0/0').length, 1);
    assert.equal(ctx.timeline.chapters.filter((c) => c.title === 'CÁT TUYẾN HỘI TỤ').length, 1);
    assert.ok(ctx.timeline.sfxEvents.length >= 3);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Stage + Timeline -> sceneToExcalidraw -> excalidrawToSceneSpec preserves choreography and bounds', () => {
  const stage = new Stage({ width: 1920, height: 1080, seed: 604 });
  const timeline = new Timeline({ fps: 60 });
  timeline.registerRoot(stage.root);

  const title = new TextNode({ id: 'rt_title', text: 'Biến thiên liên tục', x: 0, y: -160, fontSize: 44 });
  const eq = new MathExpr({ id: 'rt_eq', latex: 'e^{i\\pi} + 1 = 0', x: 0, y: 40, fontSize: 48 });
  stage.add(title, eq);

  timeline
    .to(title, { opacity: 1 }, { at: 0, duration: 0.5, ease: 'expo.out', sfx: 'whoosh' })
    .to(eq, { opacity: 1 }, { at: 0.4, duration: 0.65, ease: 'power3.inOut', sfx: 'chime' });
  timeline.bake();

  const exported = sceneToExcalidraw(stage, timeline, { frame: 60, includeMeta: true });
  assert.equal(exported.type, 'excalidraw');
  assert.equal(exported.version, 2);
  assert.equal(exported.appState.viewBackgroundColor, PALETTE.bg);
  assert.equal(exported.elements.length, 2);

  const reimported = excalidrawToSceneSpec(exported);
  const eqSpec = reimported.nodes.find((n) => n.id === 'rt_eq');
  assert.ok(eqSpec);
  assert.equal(eqSpec.nodeType, 'MathExpr');
  assert.equal(eqSpec.fremion.enterAt, 0.4);
  assert.equal(eqSpec.fremion.duration, 0.65);
  assert.equal(eqSpec.fremion.ease, 'power3.inOut');
  assert.equal(eqSpec.fremion.sfx, 'chime');
});

test('browser-safety: zero static node:* imports in bridge/voiceover and MockSilentVoiceAdapter works in non-Node runtime', async () => {
  const codecSrc = await fs.readFile(path.resolve('src/bridge/excalidraw-codec.js'), 'utf8');
  const voiceSrc = await fs.readFile(path.resolve('src/audio/voiceover-adapter.js'), 'utf8');

  const staticNodeImportRe = /^\s*import\s+[^;]*from\s+['"]node:/m;
  assert.equal(staticNodeImportRe.test(codecSrc), false, 'excalidraw-codec.js must have zero static node:* imports');
  assert.equal(staticNodeImportRe.test(voiceSrc), false, 'voiceover-adapter.js must have zero static node:* imports');
  assert.equal(/Math\.random\s*\(/.test(codecSrc), false);
  assert.equal(/Georgia/i.test(codecSrc), false);

  // Simulate non-Node browser environment for MockSilentVoiceAdapter, FileAudioVoiceAdapter, HttpTtsAdapter
  const origVersions = process.versions;
  Object.defineProperty(process, 'versions', {
    value: {},
    configurable: true,
  });
  try {
    const mock = new MockSilentVoiceAdapter();
    const res = await mock.synthesize({
      text: 'Đạo hàm tại một điểm'.normalize('NFD'),
      language: 'vi',
      speed: 1.0,
    });
    assert.ok(res.audioPath.startsWith('data:audio/wav;base64,'));
    assert.equal(res.sampleRate, 48000);
    assert.equal(res.wordTimings.length, 5);
    assert.equal(res.wordTimings[0].word, 'Đạo');

    const b64 = res.audioPath.slice('data:audio/wav;base64,'.length);
    const wavBytes = new Uint8Array(Buffer.from(b64, 'base64'));
    const decoded = decodeWav(wavBytes);
    assert.equal(decoded.sampleRate, 48000);
    assert.ok(Math.abs(decoded.durationSec - res.durationSec) < 1e-4);

    const fileAdapter = new FileAudioVoiceAdapter({ manifest: { a: 'a.wav' } });
    await assert.rejects(
      () => fileAdapter.synthesize({ beatId: 'a', text: 'a', language: 'vi' }),
      VoiceoverAdapterError,
    );

    const httpAdapter = new HttpTtsAdapter({ endpoint: 'http://127.0.0.1:9999/tts', fetchFn: async () => new Response() });
    await assert.rejects(
      () => httpAdapter.synthesize({ text: 'a', language: 'vi' }),
      VoiceoverAdapterError,
    );
  } finally {
    Object.defineProperty(process, 'versions', {
      value: origVersions,
      configurable: true,
    });
  }
});

test('handles null options safely across ExcalidrawCodecError, excalidrawToSceneSpec, sceneToExcalidraw, and generateSceneModule', () => {
  const err = new ExcalidrawCodecError('test msg', null);
  assert.equal(err.name, 'ExcalidrawCodecError');
  assert.equal(err.message, 'test msg');

  const doc = makeValidExcalidraw();
  const spec = excalidrawToSceneSpec(doc, null);
  assert.equal(spec.width, 1920);
  assert.equal(spec.height, 1080);
  assert.equal(spec.fps, 60);

  const code = generateSceneModule(spec, null);
  assert.ok(code.includes('export async function setup'));

  const stage = new Stage({ width: 1920, height: 1080 });
  stage.add(new TextNode({ id: 'null_opt_txt', text: 'Xin chào', x: 0, y: 0 }));
  const exported = sceneToExcalidraw(stage, null, null);
  assert.equal(exported.type, 'excalidraw');
  assert.equal(exported.elements.length, 1);
});

test('sceneToExcalidraw decomposes ancestor Group world matrix (translation, rotation, non-uniform scale, negative scale, zero scale)', () => {
  const stage = new Stage({ width: 1920, height: 1080 });

  // 1. Ancestor Group with translation + rotation + non-uniform scale
  const rotGroup = new Group({ id: 'grp_rot', x: 200, y: -100, rotation: 0.5, scaleX: 2, scaleY: 1.5 });
  const childRect = VectorPath.rect(-50, -25, 100, 50, { id: 'child_rot_rect', x: 40, y: 20, stroke: PALETTE.ink });
  rotGroup.add(childRect);

  // 2. Dual-axis negative scale (-1, -1) -> 180-deg rotation (PI), positive dims
  const flipBothGroup = new Group({ id: 'grp_flip_both', x: -200, y: 0, scaleX: -1, scaleY: -1 });
  const childFlipBoth = VectorPath.rect(-40, -20, 80, 40, { id: 'child_flip_both', stroke: PALETTE.ink });
  flipBothGroup.add(childFlipBoth);

  // 3. Single-axis X-reflection (-2, 1) -> angle stays 0 (no spurious PI flip), width * 2
  const flipXGroup = new Group({ id: 'grp_flip_x', x: -400, y: 150, scaleX: -2, scaleY: 1 });
  const childFlipX = VectorPath.rect(-30, -20, 60, 40, { id: 'child_flip_x', stroke: PALETTE.ink });
  flipXGroup.add(childFlipX);

  // 4. Zero-scale fallback (scaleX = 0, scaleY = 2, rotation = 0.4) and both zero (scaleX = 0, scaleY = 0)
  const zeroXGroup = new Group({ id: 'grp_zero_x', x: 300, y: 200, rotation: 0.4, scaleX: 0, scaleY: 2 });
  const childZeroX = VectorPath.rect(-25, -25, 50, 50, { id: 'child_zero_x', stroke: PALETTE.ink });
  zeroXGroup.add(childZeroX);

  const zeroBothGroup = new Group({ id: 'grp_zero_both', x: 400, y: 200, rotation: 0.35, scaleX: 0, scaleY: 0 });
  const childZeroBoth = VectorPath.rect(-25, -25, 50, 50, { id: 'child_zero_both', stroke: PALETTE.ink });
  zeroBothGroup.add(childZeroBoth);

  stage.add(rotGroup, flipBothGroup, flipXGroup, zeroXGroup, zeroBothGroup);

  const exported = sceneToExcalidraw(stage, null, { frame: 0 });

  const elRot = exported.elements.find((e) => e.id === 'child_rot_rect');
  assert.ok(elRot);
  assert.ok(Math.abs(elRot.width - 200) < 1e-2, `Expected width 200, got ${elRot.width}`);
  assert.ok(Math.abs(elRot.height - 75) < 1e-2, `Expected height 75, got ${elRot.height}`);
  assert.ok(Math.abs(elRot.angle - 0.5) < 1e-4, `Expected angle 0.5, got ${elRot.angle}`);
  // Expected world center: (200 + cos(0.5)*80 - sin(0.5)*30, -100 + sin(0.5)*80 + cos(0.5)*30)
  const cos = Math.cos(0.5);
  const sin = Math.sin(0.5);
  const expectedCx = 200 + 80 * cos - 30 * sin;
  const expectedCy = -100 + 80 * sin + 30 * cos;
  assert.ok(Math.abs((elRot.x + elRot.width * 0.5) - (960 + expectedCx)) < 1e-2);
  assert.ok(Math.abs((elRot.y + elRot.height * 0.5) - (540 + expectedCy)) < 1e-2);

  const elFlipBoth = exported.elements.find((e) => e.id === 'child_flip_both');
  assert.ok(elFlipBoth);
  assert.equal(elFlipBoth.width, 80);
  assert.equal(elFlipBoth.height, 40);
  assert.ok(Math.abs(elFlipBoth.angle - Math.PI) < 1e-4, `Expected PI angle, got ${elFlipBoth.angle}`);

  const elFlipX = exported.elements.find((e) => e.id === 'child_flip_x');
  assert.ok(elFlipX);
  assert.equal(elFlipX.width, 120);
  assert.equal(elFlipX.height, 40);
  assert.ok(Math.abs(elFlipX.angle) < 1e-4, `Expected 0 angle for X-mirror, got ${elFlipX.angle}`);

  const elZeroX = exported.elements.find((e) => e.id === 'child_zero_x');
  assert.ok(elZeroX);
  assert.equal(elZeroX.width, 0);
  assert.equal(elZeroX.height, 100);
  assert.ok(Math.abs(elZeroX.angle - 0.4) < 1e-4, `Expected 0.4 angle fallback, got ${elZeroX.angle}`);

  const elZeroBoth = exported.elements.find((e) => e.id === 'child_zero_both');
  assert.ok(elZeroBoth);
  assert.equal(elZeroBoth.width, 0);
  assert.equal(elZeroBoth.height, 0);
  assert.ok(Math.abs(elZeroBoth.angle - 0.35) < 1e-4, `Expected 0.35 angle fallback, got ${elZeroBoth.angle}`);
});

function worldPointFromMatrix(m, lx, ly) {
  return {
    x: m[0] * lx + m[2] * ly + m[4],
    y: m[1] * lx + m[3] * ly + m[5],
  };
}

function worldPointFromSpecNode(bpNode, lx, ly) {
  const cos = Math.cos(bpNode.rotation || 0);
  const sin = Math.sin(bpNode.rotation || 0);
  return {
    x: bpNode.x + (lx * cos - ly * sin),
    y: bpNode.y + (lx * sin + ly * cos),
  };
}

function assertPointsSpanMatchesElementBox(el) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of el.points) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  assert.ok(Math.abs(minX) <= 1e-3, `${el.id} points minX expected 0, got ${minX}`);
  assert.ok(Math.abs(minY) <= 1e-3, `${el.id} points minY expected 0, got ${minY}`);
  assert.ok(Math.abs((maxX - minX) - el.width) <= 1e-3, `${el.id} span width ${maxX - minX} != el.width ${el.width}`);
  assert.ok(Math.abs((maxY - minY) - el.height) <= 1e-3, `${el.id} span height ${maxY - minY} != el.height ${el.height}`);
}

test('sceneToExcalidraw -> excalidrawToSceneSpec -> generateSceneModule round-trips scaled/rotated Group VectorPath & VectorArrow (< 0.05px)', async () => {
  const stage = new Stage({ width: 1920, height: 1080 });
  const g = new Group({ id: 'g_scaled', x: 100, y: -50, scaleX: 2, scaleY: 1.5, rotation: 0.2 });

  const vpFree = VectorPath.rect(-40, -20, 80, 40, { id: 'vp_free', x: 30, y: 10, stroke: PALETTE.ink });
  const vpLine = VectorPath.fromPoints(
    [{ x: -45, y: -15 }, { x: 0, y: 15 }, { x: 45, y: -5 }],
    {
      id: 'vp_line',
      x: -25,
      y: 35,
      closed: false,
      stroke: PALETTE.accentCyan,
      meta: { excalidraw: { type: 'line' } },
    },
  );
  const vpMeta = VectorPath.fromPoints(
    [{ x: -30, y: -10 }, { x: 30, y: 10 }],
    {
      id: 'vp_exmeta',
      x: 15,
      y: -25,
      closed: false,
      stroke: PALETTE.ink,
      meta: { excalidraw: { type: 'line', points: [[0, 0], [60, 20]], width: 60, height: 20 } },
    },
  );
  const vaStraight = new VectorArrow({
    id: 'va_straight',
    from: { x: -50, y: 0 },
    to: { x: 50, y: 0 },
    x: 30,
    y: 10,
    color: PALETTE.accentAmber,
  });
  const vaCurved = new VectorArrow({
    id: 'va_curved',
    from: { x: -40, y: 10 },
    to: { x: 40, y: 10 },
    controlPoint: { x: 0, y: -30 },
    x: -10,
    y: -20,
    color: PALETTE.accentTeal,
  });

  g.add(vpFree, vpLine, vpMeta, vaStraight, vaCurved);
  stage.add(g);

  const exported = sceneToExcalidraw(stage, null, { frame: 0 });
  const spec = excalidrawToSceneSpec(exported);

  for (const id of ['vp_free', 'vp_line', 'vp_exmeta', 'va_straight', 'va_curved']) {
    const el = exported.elements.find((e) => e.id === id);
    assert.ok(el, `Missing exported element ${id}`);
    assertPointsSpanMatchesElementBox(el);
  }

  // Check VectorPath world center & corner vertex fidelity
  const bpFree = spec.nodes.find((n) => n.id === 'vp_free');
  const wFree = vpFree.getWorldPosition();
  assert.ok(Math.hypot(bpFree.x - wFree.x, bpFree.y - wFree.y) < 0.05, `vp_free center delta too large`);
  assert.ok(Math.abs(bpFree.width - 160) < 0.05);
  assert.ok(Math.abs(bpFree.height - 60) < 0.05);

  const bpLine = spec.nodes.find((n) => n.id === 'vp_line');
  const mLine = vpLine.getWorldMatrix();
  const origLinePts = [{ x: -45, y: -15 }, { x: 0, y: 15 }, { x: 45, y: -5 }];
  for (let i = 0; i < origLinePts.length; i++) {
    const expW = worldPointFromMatrix(mLine, origLinePts[i].x, origLinePts[i].y);
    const gotW = worldPointFromSpecNode(bpLine, bpLine.props.points[i].x, bpLine.props.points[i].y);
    assert.ok(Math.hypot(gotW.x - expW.x, gotW.y - expW.y) < 0.05, `vp_line pt[${i}] delta >= 0.05`);
  }

  const bpMeta = spec.nodes.find((n) => n.id === 'vp_exmeta');
  const mMeta = vpMeta.getWorldMatrix();
  const expMetaStart = worldPointFromMatrix(mMeta, -30, -10);
  const expMetaEnd = worldPointFromMatrix(mMeta, 30, 10);
  const gotMetaStart = worldPointFromSpecNode(bpMeta, bpMeta.props.points[0].x, bpMeta.props.points[0].y);
  const gotMetaEnd = worldPointFromSpecNode(bpMeta, bpMeta.props.points[1].x, bpMeta.props.points[1].y);
  assert.ok(Math.hypot(gotMetaStart.x - expMetaStart.x, gotMetaStart.y - expMetaStart.y) < 0.05);
  assert.ok(Math.hypot(gotMetaEnd.x - expMetaEnd.x, gotMetaEnd.y - expMetaEnd.y) < 0.05);

  const bpStraight = spec.nodes.find((n) => n.id === 'va_straight');
  const mStraight = vaStraight.getWorldMatrix();
  const wStraight = vaStraight.getWorldPosition();
  assert.ok(Math.hypot(bpStraight.x - wStraight.x, bpStraight.y - wStraight.y) < 0.05);
  const expS0 = worldPointFromMatrix(mStraight, -50, 0);
  const expS1 = worldPointFromMatrix(mStraight, 50, 0);
  const gotS0 = worldPointFromSpecNode(bpStraight, bpStraight.props.from.x, bpStraight.props.from.y);
  const gotS1 = worldPointFromSpecNode(bpStraight, bpStraight.props.to.x, bpStraight.props.to.y);
  assert.ok(Math.hypot(gotS0.x - expS0.x, gotS0.y - expS0.y) < 0.05);
  assert.ok(Math.hypot(gotS1.x - expS1.x, gotS1.y - expS1.y) < 0.05);

  const bpCurved = spec.nodes.find((n) => n.id === 'va_curved');
  const mCurved = vaCurved.getWorldMatrix();
  const expC0 = worldPointFromMatrix(mCurved, -40, 10);
  const expCq = worldPointFromMatrix(mCurved, 0, -30);
  const expC1 = worldPointFromMatrix(mCurved, 40, 10);
  const gotC0 = worldPointFromSpecNode(bpCurved, bpCurved.props.from.x, bpCurved.props.from.y);
  const gotCq = worldPointFromSpecNode(bpCurved, bpCurved.props.controlPoint.x, bpCurved.props.controlPoint.y);
  const gotC1 = worldPointFromSpecNode(bpCurved, bpCurved.props.to.x, bpCurved.props.to.y);
  assert.ok(Math.hypot(gotC0.x - expC0.x, gotC0.y - expC0.y) < 0.05);
  assert.ok(Math.hypot(gotCq.x - expCq.x, gotCq.y - expCq.y) < 0.05);
  assert.ok(Math.hypot(gotC1.x - expC1.x, gotC1.y - expC1.y) < 0.05);

  // Execute generateSceneModule(spec) and re-export via sceneToExcalidraw
  const code = generateSceneModule(spec);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-scaled-grp-'));
  try {
    const sceneFile = path.join(tmpDir, 'scaled-grp-scene.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const rt2 = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0 });
    for (const id of ['vp_free', 'vp_line', 'vp_exmeta', 'va_straight', 'va_curved']) {
      const el1 = exported.elements.find((e) => e.id === id);
      const el2 = rt2.elements.find((e) => e.id === id);
      assert.ok(el2, `Missing second-pass element ${id}`);
      assertPointsSpanMatchesElementBox(el2);
      assert.ok(Math.abs(el2.x - el1.x) < 0.05, `${id} rt2 x delta`);
      assert.ok(Math.abs(el2.y - el1.y) < 0.05, `${id} rt2 y delta`);
      assert.ok(Math.abs(el2.width - el1.width) < 0.05, `${id} rt2 width delta`);
      assert.ok(Math.abs(el2.height - el1.height) < 0.05, `${id} rt2 height delta`);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('sceneToExcalidraw -> excalidrawToSceneSpec preserves negative scales, dual-flip (-1,-1), negative-direction VectorArrow, and nested sheared Groups (< 0.05px)', () => {
  const stage = new Stage({ width: 1920, height: 1080 });

  const gFlipX = new Group({ id: 'g_flip_x', x: -200, y: 100, scaleX: -2, scaleY: 1 });
  const vaFlipX = new VectorArrow({ id: 'va_flip_x', from: { x: -40, y: -10 }, to: { x: 40, y: 20 }, x: 10, y: 5 });
  const vpFlipX = VectorPath.rect(-20, -15, 40, 30, { id: 'vp_flip_x', x: -10, y: 15 });
  gFlipX.add(vaFlipX, vpFlipX);

  const gFlipY = new Group({ id: 'g_flip_y', x: 200, y: 100, scaleX: 1, scaleY: -1.5, rotation: 0.3 });
  const vaFlipY = new VectorArrow({ id: 'va_flip_y', from: { x: -30, y: -20 }, to: { x: 30, y: 20 } });
  const vpMetaFlipY = VectorPath.fromPoints(
    [{ x: -20, y: -10 }, { x: 20, y: 10 }],
    { id: 'vp_meta_flip_y', closed: false, meta: { excalidraw: { type: 'line', points: [[0, 0], [40, 20]], width: 40, height: 20 } } },
  );
  gFlipY.add(vaFlipY, vpMetaFlipY);

  const gFlipBoth = new Group({ id: 'g_flip_both', x: 0, y: -200, scaleX: -1, scaleY: -1 });
  const vaFlipBoth = new VectorArrow({ id: 'va_flip_both', from: { x: -50, y: -10 }, to: { x: 50, y: 10 }, x: 15, y: -5 });
  gFlipBoth.add(vaFlipBoth);

  const gOuter = new Group({ id: 'g_outer', x: 80, y: 60, rotation: 0.25, scaleX: 1.5, scaleY: 1.2 });
  const gInner = new Group({ id: 'g_inner', x: -20, y: 15, rotation: -0.15, scaleX: -1, scaleY: 1 });
  const vpShear = VectorPath.rect(-30, -20, 60, 40, { id: 'vp_shear', x: 12, y: -8 });
  const vaShear = new VectorArrow({ id: 'va_shear', from: { x: -35, y: -15 }, to: { x: 35, y: 15 }, x: -5, y: 10 });
  gInner.add(vpShear, vaShear);
  gOuter.add(gInner);

  const vaNegDir = new VectorArrow({ id: 'va_neg_dir', from: { x: 50, y: 20 }, to: { x: -50, y: -20 }, x: 0, y: 0 });

  stage.add(gFlipX, gFlipY, gFlipBoth, gOuter, vaNegDir);

  const exported = sceneToExcalidraw(stage, null, { frame: 0 });
  const spec = excalidrawToSceneSpec(exported);

  for (const el of exported.elements) {
    if (el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw') {
      assertPointsSpanMatchesElementBox(el);
    }
  }

  for (const [node, origFrom, origTo] of [
    [vaFlipX, { x: -40, y: -10 }, { x: 40, y: 20 }],
    [vaFlipY, { x: -30, y: -20 }, { x: 30, y: 20 }],
    [vaFlipBoth, { x: -50, y: -10 }, { x: 50, y: 10 }],
    [vaShear, { x: -35, y: -15 }, { x: 35, y: 15 }],
    [vaNegDir, { x: 50, y: 20 }, { x: -50, y: -20 }],
  ]) {
    const bp = spec.nodes.find((n) => n.id === node.id);
    const m = node.getWorldMatrix();
    const wCenter = worldPointFromMatrix(m, (origFrom.x + origTo.x) * 0.5, (origFrom.y + origTo.y) * 0.5);
    assert.ok(Math.hypot(bp.x - wCenter.x, bp.y - wCenter.y) < 0.05, `${node.id} center delta`);
    const exp0 = worldPointFromMatrix(m, origFrom.x, origFrom.y);
    const exp1 = worldPointFromMatrix(m, origTo.x, origTo.y);
    const got0 = worldPointFromSpecNode(bp, bp.props.from.x, bp.props.from.y);
    const got1 = worldPointFromSpecNode(bp, bp.props.to.x, bp.props.to.y);
    assert.ok(Math.hypot(got0.x - exp0.x, got0.y - exp0.y) < 0.05, `${node.id} from delta`);
    assert.ok(Math.hypot(got1.x - exp1.x, got1.y - exp1.y) < 0.05, `${node.id} to delta`);
  }

  for (const vpNode of [vpFlipX, vpShear]) {
    const bp = spec.nodes.find((n) => n.id === vpNode.id);
    const wCenter = vpNode.getWorldPosition();
    assert.ok(Math.hypot(bp.x - wCenter.x, bp.y - wCenter.y) < 0.05, `${vpNode.id} center delta`);
    const m = vpNode.getWorldMatrix();
    const localRectCorners = [
      { x: -vpNode.getLocalBounds().width * 0.5, y: -vpNode.getLocalBounds().height * 0.5 },
      { x: vpNode.getLocalBounds().width * 0.5, y: -vpNode.getLocalBounds().height * 0.5 },
      { x: vpNode.getLocalBounds().width * 0.5, y: vpNode.getLocalBounds().height * 0.5 },
      { x: -vpNode.getLocalBounds().width * 0.5, y: vpNode.getLocalBounds().height * 0.5 },
    ];
    for (let i = 0; i < 4; i++) {
      const expC = worldPointFromMatrix(m, localRectCorners[i].x, localRectCorners[i].y);
      const gotC = worldPointFromSpecNode(bp, bp.props.points[i].x, bp.props.points[i].y);
      assert.ok(Math.hypot(gotC.x - expC.x, gotC.y - expC.y) < 0.05, `${vpNode.id} corner[${i}] delta`);
    }
  }

  const bpMetaFlipY = spec.nodes.find((n) => n.id === 'vp_meta_flip_y');
  const mMetaFlipY = vpMetaFlipY.getWorldMatrix();
  const expMf0 = worldPointFromMatrix(mMetaFlipY, -20, -10);
  const expMf1 = worldPointFromMatrix(mMetaFlipY, 20, 10);
  const gotMf0 = worldPointFromSpecNode(bpMetaFlipY, bpMetaFlipY.props.points[0].x, bpMetaFlipY.props.points[0].y);
  const gotMf1 = worldPointFromSpecNode(bpMetaFlipY, bpMetaFlipY.props.points[1].x, bpMetaFlipY.props.points[1].y);
  assert.ok(Math.hypot(gotMf0.x - expMf0.x, gotMf0.y - expMf0.y) < 0.05);
  assert.ok(Math.hypot(gotMf1.x - expMf1.x, gotMf1.y - expMf1.y) < 0.05);
});

function findNodeInStage(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  if (Array.isArray(root.children)) {
    for (const c of root.children) {
      const hit = findNodeInStage(c, id);
      if (hit) return hit;
    }
  }
  return null;
}

function assertWorldBoundsNear(actual, expected, label, tol = 0.05) {
  assert.ok(Math.abs(actual.x - expected.x) < tol, `${label} x: ${actual.x} vs ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) < tol, `${label} y: ${actual.y} vs ${expected.y}`);
  assert.ok(Math.abs(actual.width - expected.width) < tol, `${label} width: ${actual.width} vs ${expected.width}`);
  assert.ok(Math.abs(actual.height - expected.height) < tol, `${label} height: ${actual.height} vs ${expected.height}`);
}

test('VectorPath.rect & straight-corner closed polygons (no exMeta) inside scaled/rotated Groups round-trip world bounds < 0.05px without Catmull-Rom bloat', async () => {
  const stage = new Stage({ width: 1920, height: 1080 });

  const gScaled = new Group({ id: 'g_rect_scaled', x: 120, y: -60, scaleX: 1.5, scaleY: 1.5 });
  const rectPlain = VectorPath.rect(-40, -25, 80, 50, {
    id: 'rect_no_meta',
    x: 40,
    y: 20,
    stroke: PALETTE.inkPure,
    strokeWidth: 2,
  });
  const rectRounded = VectorPath.rect(-40, -25, 80, 50, {
    id: 'rect_rounded_no_meta',
    x: -50,
    y: -10,
    rx: 10,
    stroke: PALETTE.accentCyan,
    strokeWidth: 2,
  });
  gScaled.add(rectPlain, rectRounded);

  const gRotNeg = new Group({ id: 'g_rect_rot_neg', x: -80, y: 40, scaleX: -2, scaleY: 1.5, rotation: 0.35 });
  const rectRotNeg = VectorPath.rect(-30, -20, 60, 40, {
    id: 'rect_rot_neg',
    x: 20,
    y: -15,
    stroke: PALETTE.inkPure,
  });
  const polyTri = VectorPath.fromPoints(
    [{ x: -30, y: -20 }, { x: 30, y: -20 }, { x: 0, y: 25 }],
    { id: 'poly_tri', x: -25, y: 20, closed: true, stroke: PALETTE.accentTeal },
  );
  gRotNeg.add(rectRotNeg, polyTri);

  stage.add(gScaled, gRotNeg);

  const origNodes = [rectPlain, rectRounded, rectRotNeg, polyTri];
  const origBounds = new Map(origNodes.map((n) => [n.id, n.getWorldBounds()]));

  // Pass 1: full metadata round-trip (sceneToExcalidraw -> excalidrawToSceneSpec -> generateSceneModule -> setup -> sceneToExcalidraw)
  const ex1 = sceneToExcalidraw(stage, null, { frame: 0, includeMeta: true });
  const spec = excalidrawToSceneSpec(ex1);
  const code = generateSceneModule(spec);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-rect-rt-'));
  try {
    const sceneFile = path.join(tmpDir, 'rect-rt.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    for (const orig of origNodes) {
      const rtNode = findNodeInStage(ctx.stage.root, orig.id);
      assert.ok(rtNode, `Missing reconstructed node ${orig.id}`);
      assert.equal(rtNode.closed, true, `${orig.id} should remain closed`);
      assertWorldBoundsNear(rtNode.getWorldBounds(), origBounds.get(orig.id), `${orig.id} world bounds`);
    }

    const ex2 = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0, includeMeta: true });
    for (const orig of origNodes) {
      const e1 = ex1.elements.find((e) => e.id === orig.id);
      const e2 = ex2.elements.find((e) => e.id === orig.id);
      assert.ok(e1 && e2, `Missing excalidraw element for ${orig.id}`);
      assertWorldBoundsNear(e2, e1, `${orig.id} ex1 vs ex2`);
      assert.ok(Math.abs(e2.angle - e1.angle) < 1e-4, `${orig.id} angle parity`);
    }

    // Pass 2: includeMeta: false fallback must still avoid Catmull-Rom corner bloat on sharp polygons
    const exNoMeta = sceneToExcalidraw(stage, null, { frame: 0, includeMeta: false });
    const specNoMeta = excalidrawToSceneSpec(exNoMeta);
    const codeNoMeta = generateSceneModule(specNoMeta);
    const sceneFileNoMeta = path.join(tmpDir, 'rect-nometa-rt.mjs');
    await fs.writeFile(sceneFileNoMeta, codeNoMeta, 'utf8');
    const modNoMeta = await import(pathToFileURL(sceneFileNoMeta).href);
    const compNoMeta = new Composition(modNoMeta.default ?? modNoMeta);
    const ctxNoMeta = await compNoMeta.setup();
    compNoMeta.evaluate(0, ctxNoMeta);

    for (const id of ['rect_no_meta', 'rect_rot_neg', 'poly_tri']) {
      const rtNode = findNodeInStage(ctxNoMeta.stage.root, id);
      assert.ok(rtNode, `Missing no-meta node ${id}`);
      assert.equal(rtNode.closed, true, `${id} (no-meta) should remain closed`);
      assertWorldBoundsNear(rtNode.getWorldBounds(), origBounds.get(id), `${id} (no-meta) world bounds`);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('excalidrawToSceneSpec invalidates stale cw.props.segments if freedraw points were externally resized', () => {
  const doc = makeValidExcalidraw();
  const sketch = doc.elements.find((e) => e.id === 'sketch_curve');
  sketch.customData = {
    fremion: {
      nodeType: 'VectorPath',
      nodeId: 'sketch_curve',
      props: {
        segments: [
          [{ x: -10, y: -10 }, { x: 0, y: -10 }, { x: 0, y: 10 }, { x: 10, y: 10 }],
        ],
      },
    },
  };
  const spec = excalidrawToSceneSpec(doc);
  const bp = spec.nodes.find((n) => n.id === 'sketch_curve');
  assert.ok(bp);
  assert.equal(bp.props.segments.length, 3, 'Should recompute Catmull-Rom segments when points span differs from stale cw.props.segments');
});

test('transformed Group with meta.excalidraw.type === "frame" (rotation-only and x/y/scaleX/scaleY/rotation) round-trips < 0.05px with identical ex1 vs ex2', async () => {
  const stage = new Stage({ width: 1920, height: 1080 });

  // 1. Rotation-only frame Group
  const gfRot = new Group({
    id: 'gf_rot',
    rotation: 0.25,
    meta: { excalidraw: { id: 'gf_rot', type: 'frame', x: 0, y: 0, width: 1920, height: 1080 } },
  });
  const cRotLine = VectorPath.fromPoints(
    [{ x: -30, y: -20 }, { x: 30, y: 20 }],
    { id: 'c_rot_line', stroke: PALETTE.inkPure },
  );
  const cRotRect = VectorPath.rect(-20, -15, 40, 30, { id: 'c_rot_rect', x: 50, y: -30, stroke: PALETTE.ink });
  gfRot.add(cRotLine, cRotRect);

  // 2. Full transform frame Group (translation + non-uniform negative scale + rotation + non-zero frame origin)
  const gfFull = new Group({
    id: 'gf_full',
    x: 100,
    y: -50,
    scaleX: 2,
    scaleY: -1,
    rotation: 0.25,
    meta: { excalidraw: { id: 'gf_full', type: 'frame', x: 2040, y: 0, width: 1920, height: 1080 } },
  });
  const cFullLine = VectorPath.fromPoints(
    [{ x: -30, y: -20 }, { x: 30, y: 20 }],
    { id: 'c_full_line', x: 15, y: 10, stroke: PALETTE.inkPure },
  );
  const cFullRect = VectorPath.rect(-25, -15, 50, 30, { id: 'c_full_rect', x: -20, y: 25, stroke: PALETTE.ink });
  const cFullArrow = new VectorArrow({
    id: 'c_full_arrow',
    from: { x: -40, y: -10 },
    to: { x: 40, y: 10 },
    x: 10,
    y: -15,
    color: PALETTE.accentCyan,
  });
  const cFullHl = new HighlightBox({
    id: 'c_full_hl',
    width: 60,
    height: 30,
    x: -10,
    y: -25,
    color: PALETTE.accentAmber,
  });
  gfFull.add(cFullLine, cFullRect, cFullArrow, cFullHl);

  stage.add(gfRot, gfFull);

  const trackedChildren = [cRotLine, cRotRect, cFullLine, cFullRect, cFullArrow, cFullHl];
  const worldBoundsChildren = [cRotLine, cRotRect, cFullLine, cFullRect, cFullHl];
  const origBounds = new Map(worldBoundsChildren.map((n) => [n.id, n.getWorldBounds()]));

  const ex1 = sceneToExcalidraw(stage, null, { frame: 0, includeMeta: true });
  const spec = excalidrawToSceneSpec(ex1);
  const code = generateSceneModule(spec);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-bridge-frame-xform-'));
  try {
    const sceneFile = path.join(tmpDir, 'frame-xform.mjs');
    await fs.writeFile(sceneFile, code, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    for (const orig of worldBoundsChildren) {
      const rtNode = findNodeInStage(ctx.stage.root, orig.id);
      assert.ok(rtNode, `Missing reconstructed frame child ${orig.id}`);
      assertWorldBoundsNear(rtNode.getWorldBounds(), origBounds.get(orig.id), `${orig.id} world bounds`);
    }

    // Verify c_full_arrow world endpoints (from, to, center) within < 0.05px
    const rtArrow = findNodeInStage(ctx.stage.root, 'c_full_arrow');
    assert.ok(rtArrow, 'Missing reconstructed c_full_arrow');
    const mOrigArrow = cFullArrow.getWorldMatrix();
    const mRtArrow = rtArrow.getWorldMatrix();
    for (const [label, ptOrig, ptRt] of [
      ['from', cFullArrow.from, rtArrow.from],
      ['to', cFullArrow.to, rtArrow.to],
    ]) {
      const expW = worldPointFromMatrix(mOrigArrow, ptOrig.x, ptOrig.y);
      const gotW = worldPointFromMatrix(mRtArrow, ptRt.x, ptRt.y);
      assert.ok(Math.hypot(gotW.x - expW.x, gotW.y - expW.y) < 0.05, `c_full_arrow ${label} delta`);
    }

    const ex2 = sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0, includeMeta: true });

    for (const fid of ['gf_rot', 'gf_full']) {
      const f1 = ex1.elements.find((e) => e.id === fid);
      const f2 = ex2.elements.find((e) => e.id === fid);
      assert.ok(f1 && f2, `Missing frame element ${fid}`);
      assertWorldBoundsNear(f2, f1, `${fid} frame box`);
      assert.ok(Math.abs(f2.angle - 0.25) < 1e-4, `${fid} angle expected 0.25, got ${f2.angle}`);
      assert.ok(Math.abs(f2.angle - f1.angle) < 1e-4, `${fid} ex1 vs ex2 angle parity`);
    }

    for (const orig of trackedChildren) {
      const e1 = ex1.elements.find((e) => e.id === orig.id);
      const e2 = ex2.elements.find((e) => e.id === orig.id);
      assert.ok(e1 && e2, `Missing excalidraw element for ${orig.id}`);
      assert.equal(e2.frameId, e1.frameId, `${orig.id} frameId parity`);
      assertWorldBoundsNear(e2, e1, `${orig.id} ex1 vs ex2`);
      assert.ok(Math.abs(e2.angle - e1.angle) < 1e-4, `${orig.id} ex1 vs ex2 angle parity`);
    }

    // Also verify includeMeta: false preserves rotation-only & full-transform frame children
    const exNoMeta = sceneToExcalidraw(stage, null, { frame: 0, includeMeta: false });
    const specNoMeta = excalidrawToSceneSpec(exNoMeta);
    const codeNoMeta = generateSceneModule(specNoMeta);
    const sceneFileNoMeta = path.join(tmpDir, 'frame-xform-nometa.mjs');
    await fs.writeFile(sceneFileNoMeta, codeNoMeta, 'utf8');
    const modNoMeta = await import(pathToFileURL(sceneFileNoMeta).href);
    const compNoMeta = new Composition(modNoMeta.default ?? modNoMeta);
    const ctxNoMeta = await compNoMeta.setup();
    compNoMeta.evaluate(0, ctxNoMeta);

    for (const orig of worldBoundsChildren) {
      const rtNode = findNodeInStage(ctxNoMeta.stage.root, orig.id);
      assert.ok(rtNode, `Missing no-meta frame child ${orig.id}`);
      assertWorldBoundsNear(rtNode.getWorldBounds(), origBounds.get(orig.id), `${orig.id} (no-meta) world bounds`);
    }
    const exNoMeta2 = sceneToExcalidraw(ctxNoMeta.stage, ctxNoMeta.timeline, { frame: 0, includeMeta: false });
    const fNoMeta1 = exNoMeta.elements.find((e) => e.id === 'gf_rot');
    const fNoMeta2 = exNoMeta2.elements.find((e) => e.id === 'gf_rot');
    assert.ok(Math.abs(fNoMeta2.angle - fNoMeta1.angle) < 1e-4, 'gf_rot no-meta angle parity');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('LOW-3: W5-M4 SubtitleTrack.fps, SvgIcon parsed-paths fallback, and GeoMap2D Track 4A props round-trip cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-codec-low3-'));
  try {
    const stage = new Stage({ width: 1920, height: 1080, background: PALETTE.bg });
    const tl = new Timeline({ fps: 30, duration: 3 });

    const sub = new SubtitleTrack({
      id: 'sub_low3',
      cues: [{ start: 0, end: 2, text: 'Test subtitle fps roundtrip' }],
      fps: 30,
      y: 380,
    });

    const icon = new SvgIcon({
      id: 'icon_low3',
      svg: '<svg viewBox="-20 -20 40 40"><path d="M -12 0 L 12 0 M 0 -12 L 0 12" /></svg>',
      size: 48,
      strokeWidth: 2.5,
      color: PALETTE.accentAmber,
      x: 320,
      y: -120,
    });
    // Force fallback to _parsedIcon.paths serialization (serializeSvgPath with subpathBreaks/closedSubpaths)
    icon.src = '';

    const geo = new GeoMap2D({
      id: 'geo_low3',
      width: 640,
      height: 400,
      x: -240,
      y: 0,
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'R1',
            properties: { name: 'Region One', layer: 'rivers' },
            geometry: { type: 'LineString', coordinates: [[104, 12], [107, 16], [109, 20]] },
          },
          {
            type: 'Feature',
            id: 'C1',
            properties: { name: 'City One', layer: 'cities' },
            geometry: { type: 'Point', coordinates: [106, 15] },
          },
        ],
      },
      riverStroke: PALETTE.accentSlate,
      riverWidth: 3.5,
      cityColor: PALETTE.accentCoral,
      cityRadius: 7,
      showFeatureLabels: true,
      layers: ['rivers', 'cities'],
      autoFitBounds: false,
      bounds: { minLon: 100, maxLon: 112, minLat: 8, maxLat: 24 },
      highlightRegions: ['R1'],
      highlightStroke: PALETTE.accentAmber,
    });

    stage.add(sub, icon, geo);
    tl.registerRoot(stage.root);
    tl.bake();
    tl.evaluate(0);

    const excal = sceneToExcalidraw(stage, tl, { frame: 0 });
    const spec = excalidrawToSceneSpec(excal);

    const subSpec = spec.nodes.find((n) => n.id === 'sub_low3');
    const iconSpec = spec.nodes.find((n) => n.id === 'icon_low3');
    const geoSpec = spec.nodes.find((n) => n.id === 'geo_low3');

    assert.equal(subSpec.props.fps, 30);
    assert.ok(typeof iconSpec.props.svg === 'string' && iconSpec.props.svg.includes('<path '), 'SvgIcon fallback must serialize valid SVG path markup');
    assert.ok(!iconSpec.props.svg.includes('undefined'), 'SvgIcon fallback must not contain undefined path data');

    assert.equal(geoSpec.props.riverStroke, PALETTE.accentSlate);
    assert.equal(geoSpec.props.riverWidth, 3.5);
    assert.equal(geoSpec.props.cityColor, PALETTE.accentCoral);
    assert.equal(geoSpec.props.cityRadius, 7);
    assert.equal(geoSpec.props.showFeatureLabels, true);
    assert.deepEqual(geoSpec.props.layers, ['rivers', 'cities']);
    assert.equal(geoSpec.props.autoFitBounds, false);
    assert.deepEqual(geoSpec.props.bounds, { minLon: 100, maxLon: 112, minLat: 8, maxLat: 24 });
    assert.deepEqual(geoSpec.props.highlightRegions, ['R1']);
    assert.equal(geoSpec.props.highlightStroke, PALETTE.accentAmber);

    const modSrc = generateSceneModule(spec, { id: 'low3_rt', importFrom: pathToFileURL(path.resolve('src/index.js')).href });
    const modPath = path.join(tmpDir, 'low3-roundtrip.mjs');
    await fs.writeFile(modPath, modSrc, 'utf8');
    const rtMod = await import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);
    const comp = new Composition(rtMod);
    const rtTl = new Timeline({ fps: 30, duration: 3 });
    const ctx = await comp.setup({}, { timeline: rtTl });
    const rtSub = findNodeInStage(ctx.stage.root, 'sub_low3') || findNodeInStage(ctx.stage.hud, 'sub_low3');
    const rtIcon = findNodeInStage(ctx.stage.root, 'icon_low3');
    const rtGeo = findNodeInStage(ctx.stage.root, 'geo_low3');

    assert.equal(rtSub.fps, 30);
    assert.ok(rtIcon._parsedIcon && rtIcon._parsedIcon.paths.length >= 1, 'Round-tripped SvgIcon must parse generated SVG paths');
    assert.equal(rtGeo.riverStroke, PALETTE.accentSlate);
    assert.equal(rtGeo.riverWidth, 3.5);
    assert.equal(rtGeo.cityColor, PALETTE.accentCoral);
    assert.equal(rtGeo.cityRadius, 7);
    assert.equal(rtGeo.showFeatureLabels, true);
    assert.deepEqual(rtGeo.layers, ['rivers', 'cities']);
    assert.equal(rtGeo.autoFitBounds, false);
    assert.deepEqual(rtGeo.bounds, { minLon: 100, maxLon: 112, minLat: 8, maxLat: 24 });

    // HIGH-3: ExcalidrawCodec.generateSceneModule attaches stage.meta.cameraJourney & fremionSpatialWorld
    // so waypoint overrides in layout sidecar steer live camera evaluation
    const spatialSpec = {
      id: 'excal_spatial_override',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 180,
      nodes: [
        { id: 'txt_a', nodeType: 'TextNode', props: { text: 'A'.normalize('NFC'), x: 0, y: 0, fontSize: 32 } },
      ],
      spatialWorld: {
        zones: [{ id: 'z1', label: 'Z1', x: 0, y: 0, width: 1200, height: 800, zoom: 1 }],
        waypoints: [
          { id: 'wp_01', zoneId: 'z1', at: 0, flightDuration: 0, dwellDuration: 1.5, x: 0, y: 0, zoom: 1, driftAmp: 0 },
          { id: 'wp_02', zoneId: 'z1', at: 1.5, flightDuration: 0.5, dwellDuration: 1.0, x: 400, y: 200, zoom: 1.2, driftAmp: 0 },
        ],
      },
    };
    const spSrc = generateSceneModule(spatialSpec, { id: 'excal_spatial_override', importFrom: pathToFileURL(path.resolve('src/index.js')).href });
    const spPath = path.join(tmpDir, 'excal-spatial.mjs');
    await fs.writeFile(spPath, spSrc, 'utf8');
    const spMod = await import(`${pathToFileURL(spPath).href}?t=${Date.now()}`);
    const spComp = new Composition(spMod.default ?? spMod);
    const spTl = new Timeline({ fps: 60, duration: 3 });
    const spCtx = await spComp.setup({}, { timeline: spTl });
    assert.ok(spCtx.stage.meta?.cameraJourney instanceof CameraJourney);
    assert.strictEqual(spCtx.stage.meta.fremionSpatialWorld.waypoints, spCtx.stage.meta.cameraJourney.waypoints);
    applyLayoutSidecar(spCtx.stage, spCtx.timeline, {
      version: 1,
      nodes: {},
      waypoints: { wp_02: { x: 980, y: -320, zoom: 1.4 } },
    });
    spComp.evaluate(150, spCtx);
    assert.ok(Math.abs(spCtx.camera.x - 980) < 1e-6);
    assert.ok(Math.abs(spCtx.camera.y - (-320)) < 1e-6);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ExcalidrawCodec preserves TransformMatchingMath per-expression isolation, distinct colors, partColors, and partStyles across full round-trip', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-codec-tmath-'));
  try {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 2 });
    const tm = new TransformMatchingMath({
      id: 'tmath_rich_rt',
      source: new MathExpr({
        latex: '\\RR: T(\\vec{v}) = A\\vec{v}',
        color: PALETTE.inkPure,
        macros: { '\\RR': '\\mathbb{R}' },
        substringsToIsolate: ['A', '\\vec{v}', '='],
        partColors: { A: PALETTE.accentSlate },
        partStyles: { '=': { scale: 1.2, opacity: 0.85 } },
      }),
      target: new MathExpr({
        latex: '\\RR: \\det(A) = ad - bc',
        color: PALETTE.accentAmber,
        macros: { '\\RR': '\\mathbb{R}' },
        substringsToIsolate: ['A', '='],
        partColors: { A: '#14B8A6' },
        partStyles: { '=': { scale: 1.1, opacity: 0.9 } },
      }),
      macros: { '\\RR': '\\mathbb{R}' },
      sourceOffset: { x: -16, y: 6 },
      targetOffset: { x: 16, y: -6 },
      keyMap: { A: 'A', '=': '=' },
      x: 40,
      y: -30,
      fontSize: 32,
    });
    stage.add(tm);
    tl.registerRoot(stage.root);
    tl.bake();
    tl.evaluate(0);

    const excal = sceneToExcalidraw(stage, tl, { frame: 0 });
    // Also verify NFD Vietnamese keys in customData.fremion.props normalize to strict NFC
    const nfdKey = 'Đạo hàm'.normalize('NFD');
    const nfcKey = 'Đạo hàm'.normalize('NFC');
    const tmExEl = excal.elements.find((e) => e.customData?.fremion?.nodeId === 'tmath_rich_rt');
    tmExEl.customData.fremion.props.sourcePartColors[nfdKey] = PALETTE.accentAmber;
    tmExEl.customData.fremion.props.keyMap[nfdKey] = nfdKey;

    const spec = excalidrawToSceneSpec(excal);
    const tmSpec = spec.nodes.find((n) => n.id === 'tmath_rich_rt');
    assert.ok(tmSpec, 'Expected TransformMatchingMath in decoded spec');
    assert.deepEqual(tmSpec.props.sourceSubstringsToIsolate, ['A', '\\vec{v}', '=']);
    assert.deepEqual(tmSpec.props.targetSubstringsToIsolate, ['A', '=']);
    assert.equal(tmSpec.props.sourceColor, PALETTE.inkPure);
    assert.equal(tmSpec.props.targetColor, PALETTE.accentAmber);
    assert.equal(Object.hasOwn(tmSpec.props.sourcePartColors, nfcKey), true, 'Expected NFD partColors key normalized to NFC');
    assert.equal(Object.hasOwn(tmSpec.props.sourcePartColors, nfdKey), false);
    assert.equal(Object.hasOwn(tmSpec.props.keyMap, nfcKey), true, 'Expected NFD keyMap key normalized to NFC');
    assert.equal(tmSpec.props.keyMap[nfcKey], nfcKey);
    delete tmSpec.props.sourcePartColors[nfcKey];
    delete tmSpec.props.keyMap[nfcKey];
    assert.deepEqual(tmSpec.props.sourcePartColors, { A: PALETTE.accentSlate });
    assert.deepEqual(tmSpec.props.targetPartColors, { A: '#14B8A6' });
    assert.deepEqual(tmSpec.props.sourcePartStyles, { '=': { scale: 1.2, opacity: 0.85 } });
    assert.deepEqual(tmSpec.props.targetPartStyles, { '=': { scale: 1.1, opacity: 0.9 } });
    assert.deepEqual(tmSpec.props.macros, { '\\RR': '\\mathbb{R}' });
    assert.deepEqual(tmSpec.props.sourceOffset, { x: -16, y: 6 });
    assert.deepEqual(tmSpec.props.targetOffset, { x: 16, y: -6 });

    const modSrc = generateSceneModule(spec, {
      id: 'tmath_rich_rt_mod',
      importFrom: pathToFileURL(path.resolve('src/index.js')).href,
    });
    const modPath = path.join(tmpDir, 'tmath-rich-rt.mjs');
    await fs.writeFile(modPath, modSrc, 'utf8');
    const rtMod = await import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);
    const comp = new Composition(rtMod.default ?? rtMod);
    const rtTl = new Timeline({ fps: 60, duration: 2 });
    const ctx = await comp.setup({}, { timeline: rtTl });
    const findNode = (root, id) => {
      if (!root) return null;
      if (root.id === id) return root;
      for (const ch of root.children || []) {
        const hit = findNode(ch, id);
        if (hit) return hit;
      }
      return null;
    };
    const rtTm = findNode(ctx.stage.root, 'tmath_rich_rt');
    assert.ok(rtTm, 'Expected reconstructed TransformMatchingMath');
    assert.equal(rtTm._sourceExpr.color, PALETTE.inkPure);
    assert.equal(rtTm._targetExpr.color, PALETTE.accentAmber);
    assert.deepEqual(rtTm._sourceExpr.substringsToIsolate, ['A', '\\vec{v}', '=']);
    assert.deepEqual(rtTm._targetExpr.substringsToIsolate, ['A', '=']);
    assert.deepEqual(rtTm._sourceExpr.partColors, { A: PALETTE.accentSlate });
    assert.deepEqual(rtTm._targetExpr.partColors, { A: '#14B8A6' });
    assert.deepEqual(rtTm._sourceExpr.partStyles, { '=': { scale: 1.2, opacity: 0.85 } });
    assert.deepEqual(rtTm._targetExpr.partStyles, { '=': { scale: 1.1, opacity: 0.9 } });
    assert.deepEqual(rtTm.macros, { '\\RR': '\\mathbb{R}' });
    assert.equal(rtTm._sourceExpr.x, -16);
    assert.equal(rtTm._sourceExpr.y, 6);
    assert.equal(rtTm._targetExpr.x, 16);
    assert.equal(rtTm._targetExpr.y, -6);
    assert.equal(rtTm._getMatchPlan().matched.length, 2, 'Expected A and = to remain matched after round-trip');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
