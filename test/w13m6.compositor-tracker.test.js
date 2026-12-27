/**
 * W13-M6 (ADR-072): Pillar 5 — VFX Compositing, Rotoscoping, Planar Tracking
 * & Match-Move pure-Node unit + adversarial test suite.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  Stage,
  COMPOSITOR_BLEND_MODES,
  MATTE_MODES,
  MASK_FILL_RULES,
  GARBAGE_MASK_MODES,
  boxBlurAlphaFloat32,
  boxBlurRgbaUint8,
  rasterizeMaskContour,
  RotoscopeMask,
  compositeRgbaLayers,
  compositeFrameBuffer,
  gradeBufferLiftGammaGain,
  applyHalationPass,
  applyFilmGrainFromStage,
  renderToCanvasCtx,
  CompositorPipeline,
  MAX_GARBAGE_MASK_DEPTH,
  toGrayscaleFloat32,
  buildGrayscalePyramid,
  computeNccScore,
  trackFeaturePoint,
  trackPlanarQuad,
  isStrictlyConvexQuad,
  normalizePointsHartley2D,
  solveHomographyDLT,
  invertHomography3x3,
  projectPointHomography,
  estimateHomographyRansac,
  warpImageHomography,
  computeSubdividedQuadTriangles,
  warpQuadProjectiveCanvas,
  decomposeHomographyToCameraHint,
  exportMatchMoveToCameraSidecar,
  createPrng,
} from '../src/index.js';
import {
  CAMERA_SCHEMA,
  validateCameraSidecar,
} from '../src/studio/w12/sidecars/camera-sidecar.js';
import {
  COMPOSITOR_SCHEMA,
  createDefaultCompositorSidecar,
  validateCompositorSidecar,
  cloneCompositorSidecar,
  evaluateCompositorAtFrame,
  applyCompositorSidecar,
  mergeCompositorPatch,
} from '../src/studio/w12/sidecars/compositor-sidecar.js';
import {
  computeSceneCacheKey,
  resolveSceneSidecars,
} from '../src/render/headless-renderer.js';
import * as VisualAuditorMod from '../src/qa/visual-auditor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function sha256Bytes(typedArr) {
  return crypto.createHash('sha256').update(Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength)).digest('hex');
}

function makeSolidRgba(w, h, r, g, b, a = 255) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    const idx = i * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = a;
  }
  return buf;
}

function makeSquarePoints(x0, y0, x1, y1) {
  return [
    { x: x0, y: y0, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
    { x: x1, y: y0, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
    { x: x1, y: y1, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
    { x: x0, y: y1, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
  ];
}

function makeSyntheticTexturedGray(w, h, shiftX = 0, shiftY = 0, seed = 4242) {
  // Deterministic continuous multi-frequency field so sub-pixel shifts are exact.
  const prng = createPrng(seed);
  const freqs = [];
  for (let i = 0; i < 6; i += 1) {
    freqs.push({
      fx: prng.float(0.08, 0.35),
      fy: prng.float(0.08, 0.35),
      ph: prng.float(0, Math.PI * 2),
      amp: prng.float(0.4, 1.0),
    });
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const sx = x - shiftX;
      const sy = y - shiftY;
      let v = 0;
      for (const f of freqs) {
        v += f.amp * Math.sin(sx * f.fx + f.ph) * Math.cos(sy * f.fy - f.ph * 0.5);
      }
      out[y * w + x] = 0.5 + 0.1 * v;
    }
  }
  return out;
}

function stripJsComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

describe('W13-M6 (ADR-072): Pure-JS Separable Box-Blur & RotoscopeMask', () => {
  it('preserves constant images, impulse symmetry, energy conservation, zero NaNs, and deterministic hashes', () => {
    const W = 25;
    const H = 25;
    const constant = new Float32Array(W * H).fill(0.42);
    const constOut = boxBlurAlphaFloat32(constant, W, H, 4, { passes: 3 });
    for (let i = 0; i < constOut.length; i += 1) {
      assert.ok(Math.abs(constOut[i] - 0.42) < 1e-6, `Constant drift at ${i}: ${constOut[i]}`);
    }

    const impulse = new Float32Array(W * H);
    impulse[12 * W + 12] = 100;
    const impOut = boxBlurAlphaFloat32(impulse, W, H, 3, { passes: 2 });
    let energy = 0;
    for (let i = 0; i < impOut.length; i += 1) {
      assert.equal(Number.isFinite(impOut[i]), true);
      energy += impOut[i];
    }
    assert.ok(Math.abs(energy - 100) < 1e-4, `Expected energy 100, got ${energy}`);
    for (let dy = 0; dy <= 12; dy += 1) {
      for (let dx = 0; dx <= 12; dx += 1) {
        const q1 = impOut[(12 + dy) * W + (12 + dx)];
        const q2 = impOut[(12 + dy) * W + (12 - dx)];
        const q3 = impOut[(12 - dy) * W + (12 + dx)];
        const q4 = impOut[(12 - dy) * W + (12 - dx)];
        assert.ok(Math.abs(q1 - q2) < 1e-6);
        assert.ok(Math.abs(q1 - q3) < 1e-6);
        assert.ok(Math.abs(q1 - q4) < 1e-6);
      }
    }

    const h1 = sha256Bytes(boxBlurAlphaFloat32(impulse, W, H, 4, { passes: 2 }));
    const h2 = sha256Bytes(boxBlurAlphaFloat32(impulse, W, H, 4, { passes: 2 }));
    assert.equal(h1, h2);

    // RGBA constant invariance, impulse symmetry & premultiplied blur
    const rgbaConst = makeSolidRgba(16, 16, 120, 80, 200, 180);
    const rgbaBlur = boxBlurRgbaUint8(rgbaConst, 16, 16, 2, { passes: 2, premultiply: true });
    assert.equal(rgbaBlur[0], 120);
    assert.equal(rgbaBlur[1], 80);
    assert.equal(rgbaBlur[2], 200);
    assert.equal(rgbaBlur[3], 180);

    const rgbaImp = new Uint8ClampedArray(15 * 15 * 4);
    const rc = (7 * 15 + 7) * 4;
    rgbaImp[rc] = 255; rgbaImp[rc + 1] = 200; rgbaImp[rc + 2] = 100; rgbaImp[rc + 3] = 255;
    const rgbaImpOut = boxBlurRgbaUint8(rgbaImp, 15, 15, 2, { passes: 2 });
    for (let dy = 0; dy <= 7; dy += 1) {
      for (let dx = 0; dx <= 7; dx += 1) {
        const i1 = ((7 + dy) * 15 + (7 + dx)) * 4;
        const i2 = ((7 + dy) * 15 + (7 - dx)) * 4;
        const i3 = ((7 - dy) * 15 + (7 + dx)) * 4;
        const i4 = ((7 - dy) * 15 + (7 - dx)) * 4;
        assert.equal(rgbaImpOut[i1], rgbaImpOut[i2]);
        assert.equal(rgbaImpOut[i1], rgbaImpOut[i3]);
        assert.equal(rgbaImpOut[i1], rgbaImpOut[i4]);
      }
    }

    // Zero radius returns identical copy
    const r0 = boxBlurAlphaFloat32(constant, W, H, 0);
    assert.equal(sha256Bytes(r0), sha256Bytes(constant));

    // Rejects NaN, out-of-range radius/passes, bad buffers, prototype pollution
    const nanBuf = new Float32Array(16);
    nanBuf[3] = Number.NaN;
    assert.throws(() => boxBlurAlphaFloat32(nanBuf, 4, 4, 1), RangeError);
    assert.throws(() => boxBlurAlphaFloat32(new Float32Array(16), 4, 4, -1), RangeError);
    assert.throws(() => boxBlurAlphaFloat32(new Float32Array(16), 4, 4, 300), RangeError);
    assert.throws(() => boxBlurAlphaFloat32(new Float32Array(16), 4, 4, 1, { passes: 4 }), RangeError);
    assert.throws(() => boxBlurAlphaFloat32(new Float32Array(16), 4, 4, 1, JSON.parse('{"__proto__":{"x":1}}')), RangeError);
    assert.throws(() => boxBlurRgbaUint8(new Uint8ClampedArray(10), 4, 4, 1), RangeError);
  });

  it('evaluates animated RotoscopeMask with feathering, inversion, garbageMask, and seek invariance 0->600->120->600', () => {
    const garbage = new RotoscopeMask({
      id: 'garbage_1',
      keyframes: [{ frame: 0, controlPoints: makeSquarePoints(14, 14, 22, 22) }],
      supersample: 2,
    });
    const mask = new RotoscopeMask({
      id: 'roto_hero',
      fillRule: 'nonzero',
      featherPx: 2,
      featherPasses: 2,
      supersample: 2,
      garbageMask: garbage,
      garbageMaskMode: 'subtract',
      keyframes: [
        { frame: 0, easing: 'linear', controlPoints: makeSquarePoints(4, 4, 20, 20) },
        { frame: 600, easing: 'power2.inOut', controlPoints: makeSquarePoints(10, 10, 26, 26) },
      ],
    });

    const m0 = mask.rasterize(32, 32, 0);
    const m600a = mask.rasterize(32, 32, 600);
    const m120 = mask.rasterize(32, 32, 120);
    const m600b = mask.rasterize(32, 32, 600);
    assert.equal(sha256Bytes(m600a), sha256Bytes(m600b));
    assert.notEqual(sha256Bytes(m0), sha256Bytes(m120));
    // Inside garbage hole at (18, 18) on frame 600 should be subtracted near 0
    assert.ok(m600a[18 * 32 + 18] < 0.05, `Expected garbage mask cut, got ${m600a[18 * 32 + 18]}`);
    // Inside solid mask region away from hole at (12, 12) on frame 600 should be bright
    assert.ok(m600a[12 * 32 + 12] > 0.4, `Expected mask interior > 0.4, got ${m600a[12 * 32 + 12]}`);

    // Inverted mask flips empty corner to ~1
    const invMask = new RotoscopeMask({
      id: 'inv_m',
      inverted: true,
      keyframes: [{ frame: 0, controlPoints: makeSquarePoints(10, 10, 22, 22) }],
      supersample: 1,
    });
    const invBuf = invMask.rasterize(32, 32, 0);
    assert.equal(invBuf[0], 1);
    assert.equal(invBuf[16 * 32 + 16], 0);

    // Mismatched vertex count & unknown easing throw loudly
    assert.throws(() => new RotoscopeMask({
      id: 'bad_cnt',
      keyframes: [
        { frame: 0, controlPoints: makeSquarePoints(0, 0, 10, 10) },
        { frame: 10, controlPoints: makeSquarePoints(0, 0, 10, 10).slice(0, 3) },
      ],
    }), RangeError);
    assert.throws(() => new RotoscopeMask({
      id: 'bad_ease',
      keyframes: [{ frame: 0, easing: 'totally.invalid.ease', controlPoints: makeSquarePoints(0, 0, 10, 10) }],
    }));

    // Evenodd nested ring produces hollow center
    const outer = makeSquarePoints(2, 2, 30, 30);
    const holeCheck = rasterizeMaskContour(outer, 32, 32, { fillRule: 'evenodd', supersample: 1 });
    assert.equal(holeCheck[16 * 32 + 16], 1);
    assert.equal(holeCheck[0], 0);
    assert.deepEqual(MASK_FILL_RULES, ['nonzero', 'evenodd']);
    assert.deepEqual(GARBAGE_MASK_MODES, ['subtract', 'intersect']);

    // garbageMaskMode 'intersect' keeps only overlap
    const gmInt = new RotoscopeMask({
      id: 'gm_int',
      supersample: 1,
      keyframes: [{ frame: 0, controlPoints: makeSquarePoints(10, 10, 20, 20) }],
    });
    const mInt = new RotoscopeMask({
      id: 'm_int',
      supersample: 1,
      garbageMask: gmInt,
      garbageMaskMode: 'intersect',
      keyframes: [{ frame: 0, controlPoints: makeSquarePoints(0, 0, 15, 15) }],
    });
    const intBuf = mInt.rasterize(32, 32, 0);
    assert.equal(intBuf[5 * 32 + 5], 0);
    assert.equal(intBuf[12 * 32 + 12], 1);
    assert.equal(intBuf[18 * 32 + 18], 0);

    // Reject NaN controlPoint / malformed tangent bypass in rasterizeMaskContour
    assert.throws(() => rasterizeMaskContour([
      { x: Number.NaN, y: 0, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
      { x: 10, y: 0, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
      { x: 10, y: 10, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
    ], 16, 16), RangeError);
    assert.throws(() => rasterizeMaskContour([
      { x: 0, y: 0, inTangent: 'bad', outTangent: { x: 0, y: 0 } },
      { x: 10, y: 0, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
      { x: 10, y: 10, inTangent: { x: 0, y: 0 }, outTangent: { x: 0, y: 0 } },
    ], 16, 16), TypeError);
  });
});

describe('W13-M6 (ADR-072): CompositorPipeline Blend/Matte/Grade/Halation/Grain', () => {
  it('supports all 7 blend modes, all 5 matte modes, and premultiplied-safe compositing', () => {
    assert.equal(COMPOSITOR_BLEND_MODES.length, 7);
    assert.equal(MATTE_MODES.length, 5);

    const base = makeSolidRgba(2, 2, 100, 150, 200, 255);
    const over = makeSolidRgba(2, 2, 200, 50, 100, 255);
    const expected = {
      normal: [200, 50, 100],
      multiply: [Math.round((100 / 255) * (200 / 255) * 255), Math.round((150 / 255) * (50 / 255) * 255), Math.round((200 / 255) * (100 / 255) * 255)],
      screen: [
        Math.round((100 / 255 + 200 / 255 - (100 * 200) / (255 * 255)) * 255),
        Math.round((150 / 255 + 50 / 255 - (150 * 50) / (255 * 255)) * 255),
        Math.round((200 / 255 + 100 / 255 - (200 * 100) / (255 * 255)) * 255),
      ],
      overlay: [
        Math.round((2 * (100 / 255) * (200 / 255)) * 255),
        Math.round((1 - 2 * (1 - 150 / 255) * (1 - 50 / 255)) * 255),
        Math.round((1 - 2 * (1 - 200 / 255) * (1 - 100 / 255)) * 255),
      ],
      add: [255, 200, 255],
      darken: [100, 50, 100],
      lighten: [200, 150, 200],
    };

    for (const mode of COMPOSITOR_BLEND_MODES) {
      const out = compositeFrameBuffer(base, [{ pixels: over, blendMode: mode, opacity: 1 }], 2, 2);
      assert.ok(Math.abs(out[0] - expected[mode][0]) <= 1, `${mode} R: got ${out[0]}, exp ${expected[mode][0]}`);
      assert.ok(Math.abs(out[1] - expected[mode][1]) <= 1, `${mode} G: got ${out[1]}, exp ${expected[mode][1]}`);
      assert.ok(Math.abs(out[2] - expected[mode][2]) <= 1, `${mode} B: got ${out[2]}, exp ${expected[mode][2]}`);
      assert.equal(out[3], 255);
    }

    // All 5 matte modes
    const matteRgba = makeSolidRgba(2, 2, 255, 255, 255, 128);
    const outNone = compositeFrameBuffer(base, [{ pixels: over, matteMode: 'none' }], 2, 2);
    const outAlpha = compositeFrameBuffer(base, [{ pixels: over, matteMode: 'alpha', matte: matteRgba }], 2, 2);
    const outInvAlpha = compositeFrameBuffer(base, [{ pixels: over, matteMode: 'invertedAlpha', matte: matteRgba }], 2, 2);
    const outLuma = compositeFrameBuffer(base, [{ pixels: over, matteMode: 'luma', matte: makeSolidRgba(2, 2, 0, 0, 0, 255) }], 2, 2);
    const outInvLuma = compositeFrameBuffer(base, [{ pixels: over, matteMode: 'invertedLuma', matte: makeSolidRgba(2, 2, 0, 0, 0, 255) }], 2, 2);
    assert.equal(outNone[0], 200);
    assert.ok(outAlpha[0] > 140 && outAlpha[0] < 160);
    assert.ok(outInvAlpha[0] > 140 && outInvAlpha[0] < 160);
    assert.equal(outLuma[0], 100);
    assert.equal(outInvLuma[0], 200);

    // Premultiplied-safe transparent background + half-alpha source (zero NaN / dark fringe)
    const emptyBase = makeSolidRgba(2, 2, 0, 0, 0, 0);
    const premulSrc = makeSolidRgba(2, 2, 100, 0, 0, 128); // straight red ~199 at alpha ~0.502
    const compPremul = compositeFrameBuffer(emptyBase, [{ pixels: premulSrc, premultiplied: true, blendMode: 'multiply' }], 2, 2);
    assert.ok(compPremul[0] >= 195 && compPremul[0] <= 202);
    assert.equal(compPremul[3], 128);

    // Reject unknown blendMode, matteMode, missing matte, non-boolean flags & prototype pollution
    assert.throws(() => compositeRgbaLayers(2, 2, [{ pixels: over, blendMode: 'bogus' }]), RangeError);
    assert.throws(() => compositeRgbaLayers(2, 2, [{ pixels: over, matteMode: 'bogus', matte: matteRgba }]), RangeError);
    assert.throws(() => compositeRgbaLayers(2, 2, [{ pixels: over, matteMode: 'alpha' }]), RangeError);
    assert.throws(() => compositeRgbaLayers(2, 2, [{ pixels: over, enabled: 'false' }]), TypeError);
    assert.throws(() => compositeRgbaLayers(2, 2, [{ pixels: over }], { basePremultiplied: 'yes' }), TypeError);
    assert.throws(() => compositeRgbaLayers(2, 2, [JSON.parse('{"__proto__":{"a":1}}')]), RangeError);
    assert.throws(() => compositeRgbaLayers(2, 2, [{ pixels: over }], JSON.parse('{"__proto__":{"a":1}}')), RangeError);
    assert.throws(() => gradeBufferLiftGammaGain(over, 2, 2, { premultiplied: 'true' }), TypeError);
    assert.throws(() => applyHalationPass(over, 2, 2, { inPlace: 1 }), TypeError);
    assert.throws(() => applyFilmGrainFromStage(over, 2, 2, 0, 60, { inPlace: 'yes' }), TypeError);
    // Transparent pixels stay clean under film grain
    const transp = makeSolidRgba(4, 4, 0, 0, 0, 0);
    const transpGrain = applyFilmGrainFromStage(transp, 4, 4, 0, 60, { enabled: true, opacity: 0.2, grainSize: 16 });
    assert.equal(transpGrain[0], 0);
    assert.equal(transpGrain[3], 0);
  });

  it('applies exact Lift/Gamma/Gain formula, halation spread, Stage._grainTiles reuse, and renderToCanvasCtx', () => {
    const src = makeSolidRgba(16, 16, 128, 128, 128, 255);
    const grade = { lift: [0.1, 0, -0.1], gamma: [2.0, 1.0, 0.5], gain: [1.1, 1.0, 0.9], saturation: 1.0 };
    const graded = gradeBufferLiftGammaGain(src, 16, 16, grade);
    const inVal = 128 / 255;
    const expR = Math.round(Math.pow(Math.max(0, 1.1 * (inVal + 0.1 * (1 - inVal))), 1 / 2.0) * 255);
    const expG = Math.round(inVal * 255);
    const expB = Math.round(Math.pow(Math.max(0, 0.9 * (inVal - 0.1 * (1 - inVal))), 1 / 0.5) * 255);
    assert.ok(Math.abs(graded[0] - expR) <= 1, `R: ${graded[0]} vs ${expR}`);
    assert.ok(Math.abs(graded[1] - expG) <= 1, `G: ${graded[1]} vs ${expG}`);
    assert.ok(Math.abs(graded[2] - expB) <= 1, `B: ${graded[2]} vs ${expB}`);
    assert.equal(graded[3], 255);

    // Eager constructor validation catches invalid gamma immediately
    assert.throws(() => new CompositorPipeline({ width: 8, height: 8, colorGrade: { gamma: [0, 1, 1] } }), RangeError);

    // Halation spreads warm glow outward from a bright center pixel
    const halSrc = makeSolidRgba(21, 21, 0, 0, 0, 255);
    const cIdx = (10 * 21 + 10) * 4;
    halSrc[cIdx] = 255;
    halSrc[cIdx + 1] = 255;
    halSrc[cIdx + 2] = 255;
    const halOut = applyHalationPass(halSrc, 21, 21, { enabled: true, threshold: 0.5, radius: 3, intensity: 0.8, passes: 2 });
    const neighborIdx = (10 * 21 + 11) * 4;
    assert.ok(halOut[neighborIdx] > halOut[neighborIdx + 2], 'Warm halation tint should boost R > B');
    assert.ok(halOut[neighborIdx] > 0, 'Halation should bleed energy to neighbors');

    // Stage._grainTiles reuse matches deterministic standalone seed identically
    const stage = new Stage({ seed: 777, grainSize: 64, grainOpacity: 0.08, grainFps: 24 });
    stage._ensureGrainTiles();
    assert.equal(stage._grainTiles.length, 8);
    const base = makeSolidRgba(16, 16, 60, 60, 60, 255);
    const gFromStage = applyFilmGrainFromStage(base, 16, 16, 15, 60, { enabled: true, stage });
    const gStandalone = applyFilmGrainFromStage(base, 16, 16, 15, 60, {
      enabled: true,
      seed: 777,
      grainSize: 64,
      opacity: 0.08,
      grainFps: 24,
      grainPhase: 0,
    });
    assert.equal(sha256Bytes(gFromStage), sha256Bytes(gStandalone));

    // Full pipeline + renderToCanvasCtx without ctx.filter
    let putCount = 0;
    let lastData = null;
    const mockCtx = {
      createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData(img) { putCount += 1; lastData = img; },
    };
    const pipe = new CompositorPipeline({
      width: 16,
      height: 16,
      layers: [{ pixels: base, opacity: 1, blendMode: 'normal', startFrame: 0, endFrame: 100 }],
      colorGrade: { enabled: true, lift: [0.02, 0.02, 0.02], gamma: [1, 1, 1], gain: [1, 1, 1], saturation: 1 },
      halation: { enabled: true, threshold: 0.7, radius: 2, intensity: 0.3 },
      grain: { enabled: true, opacity: 0.05, grainSize: 64 },
      seed: 777,
    });
    pipe.renderToCanvasCtx(mockCtx, 15, { stage });
    assert.equal(putCount, 1);
    assert.equal(lastData.data.length, 16 * 16 * 4);
    assert.equal(renderToCanvasCtx(mockCtx, base, 16, 16).width, 16);

    // Frame-window gating (startFrame / endFrame)
    const winBase = makeSolidRgba(4, 4, 0, 0, 0, 255);
    const winFg = makeSolidRgba(4, 4, 255, 255, 255, 255);
    const winPipe = new CompositorPipeline({
      width: 4,
      height: 4,
      layers: [{ pixels: winFg, startFrame: 5, endFrame: 10 }],
    });
    assert.equal(winPipe.evaluate(4, { baseBuffer: winBase })[0], 0);
    assert.equal(winPipe.evaluate(5, { baseBuffer: winBase })[0], 255);
    assert.equal(winPipe.evaluate(10, { baseBuffer: winBase })[0], 255);
    assert.equal(winPipe.evaluate(11, { baseBuffer: winBase })[0], 0);
  });
});

describe('W13-M6 (ADR-072): PlanarTracker, Hartley DLT, Quad Warp & fremion.camera/v1', () => {
  it('tracks sub-pixel synthetic translation via NCC pyramid and handles flat zero-variance patches without NaN', () => {
    const W = 96;
    const H = 96;
    const frame0 = makeSyntheticTexturedGray(W, H, 0, 0, 1234);
    const frame1 = makeSyntheticTexturedGray(W, H, 5.4, -3.25, 1234);

    const pyr = buildGrayscalePyramid(frame0, W, H, 3);
    assert.equal(pyr.length, 3);
    assert.equal(pyr[1].width, 48);
    assert.equal(pyr[2].width, 24);

    const tracked = trackFeaturePoint(frame0, frame1, { x: 48, y: 48 }, { width: W, height: H, levels: 3, halfWin: 7, searchRadius: 8 });
    assert.equal(tracked.valid, true);
    assert.ok(tracked.score > 0.95, `Expected high NCC score, got ${tracked.score}`);
    assert.ok(Math.abs(tracked.dx - 5.4) < 0.35, `Expected dx~5.4, got ${tracked.dx}`);
    assert.ok(Math.abs(tracked.dy - (-3.25)) < 0.35, `Expected dy~-3.25, got ${tracked.dy}`);

    // Flat zero-variance patch -> valid: false, score: 0, zero NaN
    const flat = new Float32Array(64 * 64).fill(0.5);
    const nccFlat = computeNccScore(flat, 64, 64, 32, 32, flat, 64, 64, 32, 32, 6);
    assert.equal(nccFlat.valid, false);
    assert.equal(nccFlat.score, 0);
    assert.equal(Number.isNaN(nccFlat.score), false);
    const trFlat = trackFeaturePoint(flat, flat, { x: 32, y: 32 }, { width: 64, height: 64 });
    assert.equal(trFlat.valid, false);
    assert.equal(Number.isNaN(trFlat.dx), false);

    // Grayscale RGBA buffer conversion sanity
    const rgba = makeSolidRgba(4, 4, 255, 0, 0, 255);
    const gray = toGrayscaleFloat32(rgba, 4, 4);
    assert.ok(Math.abs(gray[0] - 0.2126) < 1e-4);
  });

  it('solves Hartley-normalized DLT homography (< 1e-4 px), rejects collinear sets, and filters outliers via seeded RANSAC', () => {
    const Htrue = [
      1.12, -0.18, 24.5,
      0.14, 0.96, -12.25,
      0.00025, -0.00015, 1.0,
    ];
    const srcPts = [
      { x: 100, y: 120 },
      { x: 520, y: 110 },
      { x: 560, y: 420 },
      { x: 90, y: 410 },
      { x: 310, y: 260 },
      { x: 240, y: 150 },
      { x: 430, y: 340 },
    ];
    const dstPts = srcPts.map((p) => projectPointHomography(Htrue, p));

    // Hartley normalization property: mean radius == sqrt(2)
    const norm = normalizePointsHartley2D(srcPts);
    const meanR = norm.points.reduce((acc, p) => acc + Math.hypot(p.x, p.y), 0) / norm.points.length;
    assert.ok(Math.abs(meanR - Math.SQRT2) < 1e-9);

    const Hest = solveHomographyDLT(srcPts, dstPts);
    for (let i = 0; i < srcPts.length; i += 1) {
      const p = projectPointHomography(Hest, srcPts[i]);
      const err = Math.hypot(p.x - dstPts[i].x, p.y - dstPts[i].y);
      assert.ok(err < 1e-4, `Reprojection error too large at ${i}: ${err}`);
    }

    const Hinv = invertHomography3x3(Hest);
    const back = projectPointHomography(Hinv, dstPts[0]);
    assert.ok(Math.hypot(back.x - srcPts[0].x, back.y - srcPts[0].y) < 1e-4);

    // Collinear & too-few points throw loudly
    assert.throws(() => solveHomographyDLT(
      [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }, { x: 30, y: 30 }],
      [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 20, y: 40 }, { x: 30, y: 60 }],
    ), RangeError);
    assert.throws(() => solveHomographyDLT(
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }, { x: 15, y: 15 }],
      [{ x: 0, y: 5 }, { x: 10, y: 5 }, { x: 20, y: 5 }, { x: 30, y: 5 }, { x: 15, y: 25 }],
    ), RangeError);
    assert.throws(() => solveHomographyDLT(
      [JSON.parse('{"x":1,"y":2,"__proto__":{"evil":1}}'), { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    ), RangeError);
    assert.throws(() => solveHomographyDLT(srcPts.slice(0, 3), dstPts.slice(0, 3)), RangeError);
    assert.throws(() => trackFeaturePoint(new Float32Array(32 * 32).fill(0.5), new Float32Array(32 * 32).fill(0.5), { x: 16, y: 16 }, { width: 32, height: 32, bogusKey: 1 }), RangeError);

    // Seeded RANSAC rejects corrupted outlier points deterministically
    const noisyDst = dstPts.map((p, idx) => (idx === 5 ? { x: p.x + 150, y: p.y - 120 } : p));
    const r1 = estimateHomographyRansac(srcPts, noisyDst, { seed: 99, iterations: 100, reprojThresholdPx: 1.0 });
    const r2 = estimateHomographyRansac(srcPts, noisyDst, { seed: 99, iterations: 100, reprojThresholdPx: 1.0 });
    assert.deepEqual(r1.H, r2.H);
    assert.equal(r1.inlierCount, 6);
    assert.equal(r1.inliers.includes(5), false);
    assert.ok(r1.reprojectionError < 1e-4);

    // Planar quad tracking over 3 translated frames
    const f0 = makeSyntheticTexturedGray(96, 96, 0, 0, 555);
    const f1 = makeSyntheticTexturedGray(96, 96, 2.0, 1.0, 555);
    const f2 = makeSyntheticTexturedGray(96, 96, 4.0, 2.0, 555);
    const trk = trackPlanarQuad(
      [{ data: f0, width: 96, height: 96 }, { data: f1, width: 96, height: 96 }, { data: f2, width: 96, height: 96 }],
      [{ x: 24, y: 24 }, { x: 70, y: 24 }, { x: 70, y: 70 }, { x: 24, y: 70 }],
      { gridSize: 4, levels: 2, halfWin: 5, searchRadius: 6, seed: 7 },
    );
    assert.equal(trk.frames.length, 3);
    assert.equal(trk.frames[2].valid, true);
    assert.ok(Math.abs(trk.quads[2][0].x - 28.0) < 0.75, `Expected x~28, got ${trk.quads[2][0].x}`);
    assert.ok(Math.abs(trk.quads[2][0].y - 26.0) < 0.75, `Expected y~26, got ${trk.quads[2][0].y}`);

    // Recovery after mid-sequence flat/occluded frame (matches against last valid frame)
    const flatMid = new Float32Array(96 * 96).fill(0.5);
    const trkRecover = trackPlanarQuad(
      [{ data: f0, width: 96, height: 96 }, { data: flatMid, width: 96, height: 96 }, { data: f1, width: 96, height: 96 }],
      [{ x: 24, y: 24 }, { x: 70, y: 24 }, { x: 70, y: 70 }, { x: 24, y: 70 }],
      { gridSize: 4, levels: 2, halfWin: 5, searchRadius: 6, seed: 7 },
    );
    assert.equal(trkRecover.frames[1].valid, false);
    assert.equal(trkRecover.frames[2].valid, true);
    assert.ok(Math.abs(trkRecover.quads[2][0].x - 26.0) < 0.75);
  });

  it('computes 12x12/8x8 subdivided projective quad mesh with 0.5px bleed and pixel-accurate warpImageHomography', () => {
    const quad = [{ x: 40, y: 30 }, { x: 260, y: 10 }, { x: 280, y: 210 }, { x: 20, y: 190 }];
    const mesh12 = computeSubdividedQuadTriangles(quad, 100, 80, { subdivisions: 12, edgeBleedPx: 0.5 });
    const mesh8 = computeSubdividedQuadTriangles(quad, 100, 80, { subdivisions: 8, edgeBleedPx: 0.5 });
    assert.equal(mesh12.triangles.length, 12 * 12 * 2);
    assert.equal(mesh8.triangles.length, 8 * 8 * 2);
    const mesh0 = computeSubdividedQuadTriangles(quad, 100, 80, { subdivisions: 12, edgeBleedPx: 0 });
    // Verify outward expansion moved vertices by ~0.5px away from centroid
    const dMove = Math.hypot(
      mesh12.triangles[0].dst[0].x - mesh0.triangles[0].dst[0].x,
      mesh12.triangles[0].dst[0].y - mesh0.triangles[0].dst[0].y,
    );
    assert.ok(Math.abs(dMove - 0.5) < 1e-6, `Expected 0.5px bleed, got ${dMove}`);

    // Canvas helper draw count matches 2*N*N without ctx.filter
    let draws = 0;
    const mockCtx = {
      save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {}, transform() {},
      drawImage() { draws += 1; },
    };
    warpQuadProjectiveCanvas(mockCtx, { width: 100, height: 80 }, quad, { subdivisions: 8, edgeBleedPx: 0.5 });
    assert.equal(draws, 128);
    assert.throws(() => warpQuadProjectiveCanvas(mockCtx, { width: 100, height: 80 }, quad, 'bad'), TypeError);

    // Pure-JS inverse homography warp: identity + pure translation
    const src = makeSolidRgba(16, 16, 20, 40, 200, 255);
    const idWarp = warpImageHomography(src, 16, 16, 16, 16, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    assert.equal(sha256Bytes(idWarp), sha256Bytes(src));
    const txWarp = warpImageHomography(src, 16, 16, 20, 20, [1, 0, 3, 0, 1, 2, 0, 0, 1]);
    assert.equal(txWarp[(1 * 20 + 1) * 4 + 3], 0);
    assert.equal(txWarp[(5 * 20 + 6) * 4 + 2], 200);
  });

  it('exports match-move tracking strictly into shipped fremion.camera/v1 passing validateCameraSidecar verbatim', () => {
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const panH = [1, 0, 12, 0, 1, -6, 0, 0, 1];
    const hint = decomposeHomographyToCameraHint(identity, { width: 1920, height: 1080, fovDeg: 42 });
    // Fremion right-handed Z-up: identity sits along -Y looking at origin with up3d = [0, 0, 1]
    assert.deepEqual(hint.camera3d.pos3d, [0, -1, 0]);
    assert.deepEqual(hint.camera3d.up3d, [0, 0, 1]);
    assert.equal(hint.camera3d.orbit.elevationDeg, 0);
    assert.equal(hint.camera3d.orbit.azimuthDeg, -90);
    // Forward vector must not be collinear with up3d
    const fwd = [
      hint.camera3d.target3d[0] - hint.camera3d.pos3d[0],
      hint.camera3d.target3d[1] - hint.camera3d.pos3d[1],
      hint.camera3d.target3d[2] - hint.camera3d.pos3d[2],
    ];
    const up = hint.camera3d.up3d;
    const sinAng = Math.hypot(
      fwd[1] * up[2] - fwd[2] * up[1],
      fwd[2] * up[0] - fwd[0] * up[2],
      fwd[0] * up[1] - fwd[1] * up[0],
    ) / (Math.hypot(...fwd) * Math.hypot(...up));
    assert.ok(sinAng > 0.99, `Expected orthogonal up3d, got sin(angle)=${sinAng}`);
    assert.ok(hint.camera3d.orbit.elevationDeg >= -89.5 && hint.camera3d.orbit.elevationDeg <= 89.5);

    // Singular H ([1,0,0, 0,1,1, 0,0,0]) must now throw RangeError (H5).
    assert.throws(
      () => decomposeHomographyToCameraHint([1, 0, 0, 0, 1, 1, 0, 0, 0], { width: 1920, height: 1080, focalPx: 1, cx: 0, cy: 0 }),
      RangeError,
    );

    // Genuine non-singular 90-degree pitch homography [1,0,0, 0,0,-1, 0,1,0] (det = +1, SO(3)).
    const pitch90 = [1, 0, 0, 0, 0, -1, 0, 1, 0];
    const pitchHint = decomposeHomographyToCameraHint(pitch90, { width: 1920, height: 1080, focalPx: 1, cx: 0, cy: 0 });
    assert.ok(pitchHint.camera3d.orbit.distance >= pitchHint.camera3d.near + 0.05);
    assert.ok(Number.isFinite(pitchHint.camera3d.orbit.azimuthDeg));
    assert.ok(pitchHint.camera3d.orbit.elevationDeg >= -89.5 && pitchHint.camera3d.orbit.elevationDeg <= 89.5);
    const pR = pitchHint.rotation;
    const pDet = pR[0] * (pR[4] * pR[8] - pR[5] * pR[7]) - pR[1] * (pR[3] * pR[8] - pR[5] * pR[6]) + pR[2] * (pR[3] * pR[7] - pR[4] * pR[6]);
    assert.ok(Math.abs(pDet - 1) < 1e-6, `Expected det(R)=+1, got ${pDet}`);
    const pFwd = [
      pitchHint.camera3d.target3d[0] - pitchHint.camera3d.pos3d[0],
      pitchHint.camera3d.target3d[1] - pitchHint.camera3d.pos3d[1],
      pitchHint.camera3d.target3d[2] - pitchHint.camera3d.pos3d[2],
    ];
    const pUp = pitchHint.camera3d.up3d;
    const pDot = Math.abs(pFwd[0] * pUp[0] + pFwd[1] * pUp[1] + pFwd[2] * pUp[2]) / (Math.hypot(...pFwd) * Math.hypot(...pUp));
    assert.ok(pDot < 1e-3, `Expected up3d perpendicular to forward, got |dot|=${pDot}`);

    // Accepts Float32Array homography
    const f32Doc = exportMatchMoveToCameraSidecar({ homography: new Float32Array(identity) });
    validateCameraSidecar(f32Doc);

    const exported = exportMatchMoveToCameraSidecar({
      width: 1920,
      height: 1080,
      frames: [
        { frame: 0, homography: identity, valid: true },
        { frame: 10, homography: panH, valid: true },
      ],
    }, {
      cameraId: 'cam_mm_1',
      cameraName: 'Bàn Tracking NFC Tiếng Việt',
      projection: 'perspective3d',
      focalMm: 35,
      aspectRatio: '16:9',
    });

    assert.equal(exported.schema, CAMERA_SCHEMA);
    const validated = validateCameraSidecar(exported);
    assert.equal(validated.activeCameraId, 'cam_mm_1');
    assert.equal(validated.cameras[0].projection, 'perspective3d');
    assert.equal(validated.cameras[0].keyframes.length, 2);
    assert.equal(validated.cameras[0].keyframes[1].x, 12);
    assert.equal(validated.cameras[0].keyframes[1].y, -6);

    // Reject invalid projection, non-plain trackResult, non-boolean safeZones, negative frame, non-finite H
    assert.throws(() => exportMatchMoveToCameraSidecar({ homography: identity }, { projection: 'fisheye' }), RangeError);
    assert.throws(() => exportMatchMoveToCameraSidecar({ homography: [1, 0, Number.NaN, 0, 1, 0, 0, 0, 1] }), RangeError);
    assert.throws(() => exportMatchMoveToCameraSidecar(new Date()), TypeError);
    assert.throws(() => exportMatchMoveToCameraSidecar({ homography: identity }, { safeZones: { actionSafe: 'false' } }), TypeError);
    assert.throws(() => exportMatchMoveToCameraSidecar({ frames: [{ frame: -5, homography: identity, valid: true }] }), RangeError);
  });
});

describe('W13-M6 (ADR-072): compositor-sidecar.js, Security, CacheKey & Static Hygiene', () => {
  it('validates, clones, evaluates, merges, and rejects prototype pollution / non-enum / Symbol / duplicate NFC keys', () => {
    const def = createDefaultCompositorSidecar(0);
    assert.equal(def.schema, COMPOSITOR_SCHEMA);
    const valid = validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      seq: 1,
      enabled: true,
      masks: [{
        id: 'm_main',
        name: 'Mặt nạ chính',
        featherPx: 4,
        keyframes: [{ frame: 0, controlPoints: makeSquarePoints(0, 0, 100, 100) }],
      }],
      tracks: [{
        id: 'tr_1',
        name: 'Track 1',
        keyframes: [
          { frame: 0, quad: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] },
          { frame: 10, quad: [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }] },
        ],
      }],
      layers: [{
        id: 'layer_fg',
        name: 'Foreground',
        kind: 'plate',
        sourceRef: 'plate.mp4',
        blendMode: 'screen',
        matteMode: 'alpha',
        matteMaskId: 'm_main',
        trackId: 'tr_1',
        opacity: 0.85,
      }],
      colorGrade: { enabled: true, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1.05, 1, 0.98], saturation: 1 },
      halation: { enabled: true, threshold: 0.8, radius: 4, intensity: 0.2 },
      grain: { enabled: true, opacity: 0.03, seed: 42 },
    });

    const cloned = cloneCompositorSidecar(valid);
    assert.deepEqual(cloned, valid);

    const eval5 = evaluateCompositorAtFrame(valid, 5);
    assert.equal(eval5.activeLayers.length, 1);
    assert.equal(eval5.tracks.tr_1.quad[0].x, 5);

    const stageMock = { existingField: 'untouched' };
    applyCompositorSidecar(stageMock, valid, 5);
    assert.equal(stageMock.existingField, 'untouched');
    assert.equal(stageMock._compositorState.frame, 5);

    const merged = mergeCompositorPatch(valid, { enabled: false, layers: undefined, colorGrade: { saturation: 0.8, lift: undefined } });
    assert.equal(merged.seq, 2);
    assert.equal(merged.enabled, false);
    assert.equal(merged.layers.length, 1, 'undefined patch field must not wipe existing layers');
    assert.equal(merged.colorGrade.saturation, 0.8);
    assert.deepEqual(merged.colorGrade.lift, [0, 0, 0]);

    // Disabled evaluateCompositorAtFrame with validate:false must not leak mutable grade/halation arrays
    const disEval = evaluateCompositorAtFrame(merged, 0, { validate: false });
    disEval.colorGrade.lift[0] = 0.99;
    disEval.halation.tint[0] = 0.5;
    assert.equal(merged.colorGrade.lift[0], 0);
    assert.equal(merged.halation.tint[0], 1.0);

    // Enabled evaluateCompositorAtFrame preserves garbageMask metadata & segmentsPerCurve
    assert.equal(eval5.masks.m_main.segmentsPerCurve, 16);
    assert.equal(eval5.masks.m_main.garbageMaskId, '');
    assert.equal(eval5.masks.m_main.garbageMaskMode, 'subtract');

    // Nested pollution / non-enum / Symbol / null rejected in mergeCompositorPatch
    const nonEnumG = { saturation: 0.9 };
    Object.defineProperty(nonEnumG, 'hidden', { value: 1, enumerable: false });
    assert.throws(() => mergeCompositorPatch(valid, { colorGrade: JSON.parse('{"__proto__":{"p":1}}') }));
    assert.throws(() => mergeCompositorPatch(valid, { colorGrade: nonEnumG }));
    assert.throws(() => mergeCompositorPatch(valid, { halation: { [Symbol('s')]: 1 } }));
    assert.throws(() => mergeCompositorPatch(valid, { grain: null }));

    // Adversarial prototype pollution, non-enumerable, Symbol, duplicate NFC, traversal, remote URLs
    const nonEnum = { ...def };
    Object.defineProperty(nonEnum, 'hidden', { value: 1, enumerable: false });
    const withSym = { ...def, [Symbol('s')]: 1 };
    const dupNfc = {
      schema: COMPOSITOR_SCHEMA,
      ['e\u0301']: 1,
      ['\u00e9']: 2,
    };
    const protoPolluted = JSON.parse('{"schema":"fremion.compositor/v1","__proto__":{"x":1}}');
    for (const bad of [nonEnum, withSym, dupNfc, protoPolluted, new Date(), new Map(), []]) {
      assert.throws(() => validateCompositorSidecar(bad));
    }
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', sourceRef: 'https://evil.example/a.mp4' }],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', sourceRef: '../secret.mp4' }],
    }), RangeError);
    // Cyclic garbageMaskId check
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      masks: [
        { id: 'm1', garbageMaskId: 'm2', keyframes: [{ frame: 0, controlPoints: makeSquarePoints(0, 0, 5, 5) }] },
        { id: 'm2', garbageMaskId: 'm1', keyframes: [{ frame: 0, controlPoints: makeSquarePoints(0, 0, 5, 5) }] },
      ],
    }), RangeError);
    // Missing matteMaskId & matteMode without matte source checks
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', matteMaskId: 'does_not_exist' }],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', matteMode: 'alpha' }],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', name: 123 }],
    }), TypeError);
  });

  it('hashes compositor sidecar SHA-256 into computeSceneCacheKey() (R10) and auto-discovers <stem>.compositor.json', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m6-ck-'));
    try {
      const scenePath = path.join(tmpDir, 'demo.js');
      await fs.writeFile(scenePath, 'export const id="demo"; export const width=640; export const height=360; export const fps=60; export const durationInFrames=60; export function setup(){}\n', 'utf8');
      const sceneDef = { id: 'demo', scenePath, sceneDir: tmpDir, width: 640, height: 360, fps: 60, durationInFrames: 60 };
      const params = { crf: 18, preset: 'fast', imageFormat: 'png', dedupStaticFrames: true, proxy: 1 };

      const keyNone = await computeSceneCacheKey(sceneDef, params, {});
      const compPath = path.join(tmpDir, 'demo.compositor.json');
      const compDoc = createDefaultCompositorSidecar(1);
      compDoc.enabled = true;
      await fs.writeFile(compPath, JSON.stringify(compDoc), 'utf8');
      const resolved = await resolveSceneSidecars(scenePath);
      assert.equal(resolved.compositorSource, 'auto');
      assert.equal(resolved.compositor.enabled, true);

      const keyA = await computeSceneCacheKey(sceneDef, params, {});
      compDoc.seq = 2;
      compDoc.colorGrade.saturation = 0.5;
      await fs.writeFile(compPath, JSON.stringify(compDoc), 'utf8');
      const keyB = await computeSceneCacheKey(sceneDef, params, {});

      assert.notEqual(keyNone, keyA, 'Adding compositor sidecar must change cache key');
      assert.notEqual(keyA, keyB, 'Editing compositor sidecar must invalidate cache key');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces zero ctx.filter across all 4 new W13-M6 files + archival-media.js, and keeps visual-auditor.js at 15 exports / 0 static studio/render imports', async () => {
    const checkFiles = [
      'src/primitives/compositor-pipeline.js',
      'src/primitives/planar-tracker.js',
      'src/studio/w12/sidecars/compositor-sidecar.js',
      'src/render/video-plate-io.js',
      'src/primitives/archival-media.js',
    ];
    for (const rel of checkFiles) {
      const raw = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
      const stripped = stripJsComments(raw);
      assert.equal(/\.filter\s*=/.test(stripped), false, `Forbidden ctx.filter assignment in ${rel}`);
      assert.equal(/\bMath\.random\s*\(/.test(stripped), false, `Forbidden Math.random in ${rel}`);
      assert.equal(/\bDate\.now\s*\(/.test(stripped), false, `Forbidden Date.now in ${rel}`);
      assert.equal(/\bperformance\.now\s*\(/.test(stripped), false, `Forbidden performance.now in ${rel}`);
      assert.equal(/\bGeorgia\b/i.test(stripped), false, `Forbidden Georgia in ${rel}`);
      assert.equal(/\binnerHTML\b/.test(stripped), false, `Forbidden innerHTML in ${rel}`);
      if (rel.startsWith('src/primitives/')) {
        assert.equal(/from\s+['"]node:/.test(stripped), false, `Forbidden node:* import in ${rel}`);
        assert.equal(/from\s+['"][^'"]*(?:render|studio)\//.test(stripped), false, `Forbidden render/studio import in ${rel}`);
      }
      if (rel.startsWith('src/studio/w12/sidecars/')) {
        assert.equal(/from\s+['"]node:/.test(stripped), false, `Forbidden node:* import in ${rel}`);
      }
    }

    // visual-auditor.js export count & zero static studio/render imports
    const vaExports = Object.keys(VisualAuditorMod);
    assert.equal(vaExports.length, 15, `Expected 15 visual-auditor runtime exports (14 named + default), got ${vaExports.length}`);
    const vaSrc = stripJsComments(await fs.readFile(path.join(REPO_ROOT, 'src/qa/visual-auditor.js'), 'utf8'));
    const staticRe = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
    let m;
    while ((m = staticRe.exec(vaSrc)) !== null) {
      assert.equal(/(?:^|\/)(?:studio|render)(?:\/|$)/.test(m[1]), false, `Forbidden static studio/render import in visual-auditor.js: ${m[1]}`);
    }
  });
});

describe('W13-M6 QA remediation regressions (H3-H6, M4-M14, L1-L14)', () => {
  it('H3/H4: blocks RotoscopeMask cycles, > MAX_GARBAGE_MASK_DEPTH chains, and multi-layer matteLayerId cycles', () => {
    const sq = makeSquarePoints(0, 0, 10, 10);
    const m1 = new RotoscopeMask({ id: 'm1', keyframes: [{ frame: 0, controlPoints: sq }] });
    const m2 = new RotoscopeMask({ id: 'm2', keyframes: [{ frame: 0, controlPoints: sq }] });
    m1.garbageMask = m2;
    m2.garbageMask = m1;
    assert.throws(() => m1.rasterize(16, 16, 0), RangeError);

    // 16 chained RotoscopeMask instances exceed MAX_GARBAGE_MASK_DEPTH (8)
    let deep = new RotoscopeMask({ id: 'd0', keyframes: [{ frame: 0, controlPoints: sq }] });
    assert.throws(() => {
      for (let i = 1; i <= 16; i += 1) {
        deep = new RotoscopeMask({ id: `d${i}`, garbageMask: deep, keyframes: [{ frame: 0, controlPoints: sq }] });
      }
    }, RangeError);

    // Depth exactly MAX_GARBAGE_MASK_DEPTH (8 garbage links below root) passes
    let okChain = new RotoscopeMask({ id: 'ok0', keyframes: [{ frame: 0, controlPoints: sq }] });
    for (let i = 1; i <= MAX_GARBAGE_MASK_DEPTH; i += 1) {
      okChain = new RotoscopeMask({ id: `ok${i}`, garbageMask: okChain, keyframes: [{ frame: 0, controlPoints: sq }] });
    }
    assert.equal(okChain.rasterize(8, 8, 0).length, 64);

    // 12 chained sidecar masks via garbageMaskId exceed MAX_GARBAGE_MASK_DEPTH
    const sidecarMasks = [];
    for (let i = 0; i < 12; i += 1) {
      sidecarMasks.push({
        id: `sm${i}`,
        ...(i > 0 ? { garbageMaskId: `sm${i - 1}` } : {}),
        keyframes: [{ frame: 0, controlPoints: sq }],
      });
    }
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, masks: sidecarMasks }), RangeError);

    // Multi-layer matteLayerId cycle (l1 -> l2 -> l1 and 3-layer cycle)
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [
        { id: 'l1', matteMode: 'alpha', matteLayerId: 'l2' },
        { id: 'l2', matteMode: 'alpha', matteLayerId: 'l1' },
      ],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [
        { id: 'a', matteMode: 'alpha', matteLayerId: 'b' },
        { id: 'b', matteMode: 'alpha', matteLayerId: 'c' },
        { id: 'c', matteMode: 'alpha', matteLayerId: 'a' },
      ],
    }), RangeError);
  });

  it('H5: enforces singularity, SO(3), up3d perpendicularity, scale invariance, min distance, and reflection rejection', () => {
    const id = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    assert.throws(() => decomposeHomographyToCameraHint([1, 0, 0, 0, 1, 1, 0, 0, 0]), RangeError);
    assert.throws(() => decomposeHomographyToCameraHint([0, 0, 0, 1, 2, 0, 0, 0, 1]), RangeError);
    assert.throws(() => decomposeHomographyToCameraHint([-1, 0, 0, 0, 1, 0, 0, 0, 1]), RangeError);
    assert.throws(() => decomposeHomographyToCameraHint([-1, 0, 0, 0, 1, 0, 0, 0, -1]), RangeError);

    // Scale invariance: I, 2*I, -I yield identical transform2d & camera3d
    const h1 = decomposeHomographyToCameraHint(id);
    const h2 = decomposeHomographyToCameraHint(id.map((v) => v * 2));
    const hNeg = decomposeHomographyToCameraHint(id.map((v) => -v));
    assert.deepEqual(h2.transform2d, h1.transform2d);
    assert.deepEqual(hNeg.transform2d, h1.transform2d);
    assert.deepEqual(h2.camera3d, h1.camera3d);
    assert.deepEqual(hNeg.camera3d, h1.camera3d);

    // Non-zero tx, ty must keep up3d strictly orthogonal to forward and det(R) = +1
    const txTy = decomposeHomographyToCameraHint([1, 0, 500, 0, 1, 400, 0, 0, 1], { near: 0.25 });
    const R = txTy.rotation;
    const det = R[0] * (R[4] * R[8] - R[5] * R[7]) - R[1] * (R[3] * R[8] - R[5] * R[6]) + R[2] * (R[3] * R[7] - R[4] * R[6]);
    assert.ok(Math.abs(det - 1) < 1e-6);
    const fwd = [
      txTy.camera3d.target3d[0] - txTy.camera3d.pos3d[0],
      txTy.camera3d.target3d[1] - txTy.camera3d.pos3d[1],
      txTy.camera3d.target3d[2] - txTy.camera3d.pos3d[2],
    ];
    const up = txTy.camera3d.up3d;
    const dot = Math.abs(fwd[0] * up[0] + fwd[1] * up[1] + fwd[2] * up[2]) / (Math.hypot(...fwd) * Math.hypot(...up));
    assert.ok(dot < 1e-3, `Expected up3d perpendicular to forward, got |dot|=${dot}`);
    assert.ok(Math.hypot(...fwd) >= 0.25 + 0.05);

    // Tiny tz near-coincident guard guarantees dist >= near + 0.05 after rounding
    const tiny = decomposeHomographyToCameraHint([1, 0, 0, 0, 1, 0, 0, 0, 1000], { near: 0.5 });
    const dTiny = Math.hypot(
      tiny.camera3d.pos3d[0] - tiny.camera3d.target3d[0],
      tiny.camera3d.pos3d[1] - tiny.camera3d.target3d[1],
      tiny.camera3d.pos3d[2] - tiny.camera3d.target3d[2],
    );
    assert.ok(dTiny >= 0.5 + 0.05, `Expected distance >= 0.55, got ${dTiny}`);
  });

  it('H6: enforces strict quad convexity, periodic texture ambiguity flag, and drift rejection', () => {
    const bowTie = [{ x: 0, y: 0 }, { x: 20, y: 20 }, { x: 20, y: 0 }, { x: 0, y: 20 }];
    const concave = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 40 }];
    const collinear = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }];
    for (const bad of [bowTie, concave, collinear]) {
      assert.equal(isStrictlyConvexQuad(bad), false);
      assert.throws(() => computeSubdividedQuadTriangles(bad, 32, 32), RangeError);
      assert.throws(() => trackPlanarQuad([new Uint8Array(64 * 64)], bad, { width: 64, height: 64 }), RangeError);
    }

    // Periodic sine grating produces competing NCC peaks -> ambiguous: true
    const W = 80;
    const H = 80;
    const periodic = new Float32Array(W * H);
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        periodic[y * W + x] = 0.5 + 0.5 * Math.sin((x * 2 * Math.PI) / 8) * Math.sin((y * 2 * Math.PI) / 8);
      }
    }
    const ptr = trackFeaturePoint(periodic, periodic, { x: 40, y: 40 }, { width: W, height: H, levels: 1, halfWin: 5, searchRadius: 10, minScore: 0.5 });
    assert.equal(ptr.valid, true);
    assert.equal(ptr.ambiguous, true);

    // Area-ratio drift guard (< 0.1) rejects collapsed quad with >= 4 matched patches without advancing prevH/lastValidFrameIdx.
    const dW = 128;
    const dH = 128;
    const q0 = [{ x: 16, y: 16 }, { x: 112, y: 16 }, { x: 112, y: 112 }, { x: 16, y: 112 }];
    const halfWinD = 4;
    const patchSize = halfWinD * 2 + 1;
    const makeUniquePatch = (seedVal) => {
      const prng = createPrng(seedVal);
      const p = new Float32Array(patchSize * patchSize);
      for (let i = 0; i < p.length; i += 1) p[i] = prng.float(0.05, 0.95);
      return p;
    };
    const stampPatch = (img, cx, cy, patch) => {
      for (let dy = -halfWinD; dy <= halfWinD; dy += 1) {
        for (let dx = -halfWinD; dx <= halfWinD; dx += 1) {
          img[(cy + dy) * dW + (cx + dx)] = patch[(dy + halfWinD) * patchSize + (dx + halfWinD)];
        }
      }
    };
    // Exact interior sample coordinates matching trackPlanarQuad(gridSize=2, halfWin=4, w=128, h=128)
    const marginD = Math.max(0.05, Math.min(0.25, (halfWinD + 1) / Math.min(dW, dH)));
    const pCoords0 = [
      [Math.round(16 + 96 * marginD), Math.round(16 + 96 * marginD)],
      [Math.round(16 + 96 * (1 - marginD)), Math.round(16 + 96 * marginD)],
      [Math.round(16 + 96 * marginD), Math.round(16 + 96 * (1 - marginD))],
      [Math.round(16 + 96 * (1 - marginD)), Math.round(16 + 96 * (1 - marginD))],
    ];
    const patches = [101, 202, 303, 404].map(makeUniquePatch);
    const frameBase = new Float32Array(dW * dH).fill(0.5);
    const frameCollapsed = new Float32Array(dW * dH).fill(0.5);
    const frameShifted = new Float32Array(dW * dH).fill(0.5);
    // Collapsed target corners shrunk to ~10px apart around center (64,64) -> areaRatio << 0.1
    const pCollapsed = [[59, 59], [69, 59], [59, 69], [69, 69]];
    for (let i = 0; i < 4; i += 1) {
      stampPatch(frameBase, pCoords0[i][0], pCoords0[i][1], patches[i]);
      stampPatch(frameCollapsed, pCollapsed[i][0], pCollapsed[i][1], patches[i]);
      stampPatch(frameShifted, pCoords0[i][0] + 2, pCoords0[i][1] + 1, patches[i]);
    }
    const trDrift = trackPlanarQuad(
      [
        { data: frameBase, width: dW, height: dH },
        { data: frameCollapsed, width: dW, height: dH },
        { data: frameShifted, width: dW, height: dH },
      ],
      q0,
      { gridSize: 2, levels: 1, halfWin: halfWinD, searchRadius: 56, minScore: 0.9, useRansac: false },
    );
    assert.equal(trDrift.frames[1].inlierCount, 4, 'All 4 patches must match collapsed positions to exercise area-ratio drift guard');
    assert.equal(trDrift.frames[1].valid, false, 'Collapsed quad (areaRatio < 0.1) must be marked invalid');
    assert.deepEqual(trDrift.frames[1].homography, [1, 0, 0, 0, 1, 0, 0, 0, 1], 'prevH must stay pinned on drift rejection');
    assert.equal(trDrift.frames[2].valid, true, 'Frame 2 must recover against lastValidFrameIdx === 0');
    assert.ok(Math.abs(trDrift.quads[2][0].x - 18) < 1.5, `Expected x~18 after recovery, got ${trDrift.quads[2][0].x}`);
  });

  it('M4/M5/M9/M10/M11/L13: hardens compositor-sidecar.js validation, tie-break, track eval, and opts', () => {
    const sq = makeSquarePoints(0, 0, 10, 10);
    // M4: unsafe sourceRefs & length caps (no silent slice)
    for (const badRef of [
      '\\\\?\\C:\\a.mp4',
      '\\\\server\\share\\a.mp4',
      '//server/share/a.mp4',
      'C:\\a.mp4',
      'C:a.mp4',
      '/abs.mp4',
      '\\abs.mp4',
      'bad\x01.mp4',
      'a:stream.mp4',
      'CON.mp4',
      'NUL',
      '%252e%252e/a.mp4',
      'a/.%2e/b.mp4',
      'a/%2e./b.mp4',
      'dir%2fa.mp4',
      'dir%5ca.mp4',
      'trailing.',
      'trailing ',
      'ftp://evil/a.mp4',
      'custom:foo',
      `${'a'.repeat(261)}.mp4`,
    ]) {
      assert.throws(() => validateCompositorSidecar({
        schema: COMPOSITOR_SCHEMA,
        layers: [{ id: 'l1', sourceRef: badRef }],
      }), RangeError, `Expected sourceRef "${badRef}" to throw RangeError`);
    }
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', name: 'x'.repeat(81) }],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      layers: [{ id: 'l1', nodeId: 'x'.repeat(121) }],
    }), RangeError);

    // M5: aligned grain.seed [0, 0xFFFFFFFF] and integer featherPx/halation.radius
    const maxSeedDoc = validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      grain: { enabled: true, seed: 0xFFFFFFFF, grainSize: 16 },
    });
    assert.equal(maxSeedDoc.grain.seed, 0xFFFFFFFF);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, grain: { seed: -1 } }), RangeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, grain: { grainSize: 15 } }), RangeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, halation: { radius: 1.5 } }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      masks: [{ id: 'm1', featherPx: 2.5, keyframes: [{ frame: 0, controlPoints: sq }] }],
    }), RangeError);

    // M9: deterministic code-unit sorting ('Z_layer' < 'a_layer')
    const tieDoc = validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      enabled: true,
      layers: [
        { id: 'a_layer', zIndex: 0 },
        { id: 'Z_layer', zIndex: 0 },
      ],
    });
    assert.deepEqual(evaluateCompositorAtFrame(tieDoc, 0).activeLayers.map((l) => l.id), ['Z_layer', 'a_layer']);

    // M10: non-string coercion rejected with TypeError
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, masks: [{ id: 'm1', fillRule: ['nonzero'], keyframes: [{ frame: 0, controlPoints: sq }] }] }), TypeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, masks: [{ id: 'm1', garbageMaskMode: 123, keyframes: [{ frame: 0, controlPoints: sq }] }] }), TypeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, masks: [{ id: 'm1', keyframes: [{ frame: 0, easing: ['linear'], controlPoints: sq }] }] }), TypeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, layers: [{ id: 'l1', kind: 123 }] }), TypeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, layers: [{ id: 'l1', blendMode: ['screen'] }] }), TypeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, layers: [{ id: 'l1', matteMode: ['alpha'] }] }), TypeError);
    assert.throws(() => validateCompositorSidecar({ schema: COMPOSITOR_SCHEMA, layers: [{ id: 'l1', nodeId: 42 }] }), TypeError);

    // M11: exact valid keyframe preserved when next keyframe is invalid; I -> -I midpoint never returns zero matrix
    const trDoc = validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      enabled: true,
      tracks: [{
        id: 'tr1',
        keyframes: [
          { frame: 0, quad: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], homography: [1, 0, 0, 0, 1, 0, 0, 0, 1], valid: true },
          { frame: 10, quad: [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }], homography: [1, 0, 0, 0, 1, 0, 0, 0, 1], valid: true },
          { frame: 20, quad: [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 20, y: 10 }], homography: [-1, 0, 0, 0, -1, 0, 0, 0, -1], valid: false },
        ],
      }],
    });
    const at10 = evaluateCompositorAtFrame(trDoc, 10);
    assert.equal(at10.tracks.tr1.valid, true, 'Exact valid keyframe 10 must not be clobbered by invalid keyframe 20');
    const at15 = evaluateCompositorAtFrame(trDoc, 15);
    assert.equal(at15.tracks.tr1.valid, false);
    assert.ok(at15.tracks.tr1.homography && Math.hypot(...at15.tracks.tr1.homography) > 0.5, 'Must never return zeroed singular matrix');

    // M11: CW -> CCW flipped quad interpolation collapses to non-convex midpoint -> valid: false
    const flipDoc = validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      enabled: true,
      tracks: [{
        id: 'tr_flip',
        keyframes: [
          { frame: 0, quad: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], valid: true },
          { frame: 10, quad: [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }], valid: true },
        ],
      }],
    });
    assert.equal(evaluateCompositorAtFrame(flipDoc, 5).tracks.tr_flip.valid, false);

    // L13: createDefaultCompositorSidecar validates seq; dual matteMaskId+matteLayerId; non-convex/singular track; opts validation
    assert.throws(() => createDefaultCompositorSidecar(-1), RangeError);
    assert.throws(() => createDefaultCompositorSidecar(1.5), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      masks: [{ id: 'm1', keyframes: [{ frame: 0, controlPoints: sq }] }],
      layers: [
        { id: 'l1', matteMode: 'alpha', matteMaskId: 'm1', matteLayerId: 'l2' },
        { id: 'l2' },
      ],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      tracks: [{
        id: 'tr_bad',
        keyframes: [{ frame: 0, quad: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }],
      }],
    }), RangeError);
    assert.throws(() => validateCompositorSidecar({
      schema: COMPOSITOR_SCHEMA,
      tracks: [{
        id: 'tr_zero',
        keyframes: [{ frame: 0, quad: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], homography: [0, 0, 0, 0, 0, 0, 0, 0, 0] }],
      }],
    }), RangeError);
    assert.throws(() => evaluateCompositorAtFrame(tieDoc, 0, 'bad'), TypeError);
    assert.throws(() => evaluateCompositorAtFrame(tieDoc, 0, { unknownKey: true }), RangeError);
    assert.throws(() => applyCompositorSidecar({}, tieDoc, 0, { unknownKey: true }), RangeError);
    assert.doesNotThrow(() => applyCompositorSidecar({}, tieDoc, 0, { sceneFps: 60, timeline: null, comp: null, compCtx: null }));
  });

  it('M5/M6/M7/M8/M12/M13/L1/L2/L3/L4/L5/L6/L11/L12/L14: compositor & planar-tracker edge regressions', () => {
    // M5: stage fallback validation in applyFilmGrainFromStage (plus non-object / array rejection)
    const buf = makeSolidRgba(4, 4, 100, 100, 100, 255);
    assert.throws(() => applyFilmGrainFromStage(buf, 4, 4, 0, 60, { enabled: true, stage: { grainOpacity: Number.NaN } }), RangeError);
    assert.throws(() => applyFilmGrainFromStage(buf, 4, 4, 0, 60, { enabled: true, stage: { grainFps: -5 } }), RangeError);
    assert.throws(() => applyFilmGrainFromStage(buf, 4, 4, 0, 60, { enabled: true, stage: { seed: 'oops' } }), RangeError);
    assert.throws(() => applyFilmGrainFromStage(buf, 4, 4, 0, 60, { enabled: true, stage: 123 }), TypeError);
    assert.throws(() => applyFilmGrainFromStage(buf, 4, 4, 0, 60, { enabled: false, stage: 123 }), TypeError);
    assert.throws(() => new CompositorPipeline({ width: 4, height: 4, grain: { enabled: false, stage: [] } }), TypeError);

    // M6: exportMatchMoveToCameraSidecar rejects unknown key / __proto__ in trackResult.frames[i]
    assert.throws(() => exportMatchMoveToCameraSidecar({
      frames: [JSON.parse('{"frame":0,"homography":[1,0,0,0,1,0,0,0,1],"valid":true,"__proto__":{"p":1}}')],
    }), RangeError);

    // M7: warpImageHomography canonicalizes -H, normalizes extreme scale (1e13*I / 1e15*I), and skips w <= 1e-12
    const src = makeSolidRgba(8, 8, 50, 120, 200, 255);
    const wPos = warpImageHomography(src, 8, 8, 8, 8, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const wNeg = warpImageHomography(src, 8, 8, 8, 8, [-1, 0, 0, 0, -1, 0, 0, 0, -1]);
    const wBig13 = warpImageHomography(src, 8, 8, 8, 8, [1e13, 0, 0, 0, 1e13, 0, 0, 0, 1e13]);
    const wBig15 = warpImageHomography(src, 8, 8, 8, 8, [1e15, 0, 0, 0, 1e15, 0, 0, 0, 1e15]);
    assert.deepEqual(wNeg, wPos);
    assert.deepEqual(wBig13, wPos);
    assert.deepEqual(wBig15, wPos);

    // M8: compositeFrameBuffer validates opts before spreading
    assert.throws(() => compositeFrameBuffer(buf, [], 4, 4, JSON.parse('{"__proto__":{"x":1}}')), RangeError);
    assert.throws(() => compositeFrameBuffer(buf, [], 4, 4, { bogus: 1 }), RangeError);

    // M12: computeNccScore validates buffer type, length, and finiteness
    assert.throws(() => computeNccScore([0, 0, 0, 0], 2, 2, 1, 1, new Float32Array(4), 2, 2, 1, 1, 1), TypeError);
    assert.throws(() => computeNccScore(new Float32Array(3), 2, 2, 1, 1, new Float32Array(4), 2, 2, 1, 1, 1), RangeError);
    const nanBuf = new Float32Array(16).fill(1);
    nanBuf[5] = Number.NaN;
    assert.throws(() => computeNccScore(nanBuf, 4, 4, 1, 1, new Float32Array(16).fill(1), 4, 4, 1, 1, 1), RangeError);

    // M13: scale-relative invertHomography3x3 & Hartley-normalized solveHomographyDLT (1e5 -> 1e-4, 1e6 -> 1e-2)
    const invSmall = invertHomography3x3([1e-5, 0, 0, 0, 1e-5, 0, 0, 0, 1e-5]);
    const invLarge = invertHomography3x3([1e5, 0, 0, 0, 1e5, 0, 0, 0, 1e5]);
    assert.ok(Math.abs(invSmall[0] - 1e5) < 1e-3);
    assert.ok(Math.abs(invLarge[0] - 1e-5) < 1e-12);
    for (const [srcScale, dstScale] of [[1e5, 1e-4], [1e6, 1e-2]]) {
      const sPts = [{ x: 0, y: 0 }, { x: srcScale, y: 0 }, { x: srcScale, y: srcScale }, { x: 0, y: srcScale }];
      const dPts = [{ x: 0, y: 0 }, { x: dstScale, y: 0 }, { x: dstScale, y: dstScale }, { x: 0, y: dstScale }];
      const hExtreme = solveHomographyDLT(sPts, dPts);
      const pCheck = projectPointHomography(hExtreme, { x: srcScale, y: srcScale });
      assert.ok(Math.hypot(pCheck.x - dstScale, pCheck.y - dstScale) < 1e-9, `Extreme DLT ${srcScale}->${dstScale} failed: ${JSON.stringify(pCheck)}`);
    }
    assert.throws(() => solveHomographyDLT(
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 10 }],
    ), RangeError);

    // L1: alpha === 0 RGB preserved untouched
    const zeroAlpha = new Uint8ClampedArray([12, 34, 56, 0, 250, 250, 250, 255]);
    const graded = gradeBufferLiftGammaGain(zeroAlpha, 2, 1, { lift: [0.5, 0.5, 0.5], premultiplied: false });
    assert.deepEqual(Array.from(graded.slice(0, 4)), [12, 34, 56, 0]);
    const halo = applyHalationPass(zeroAlpha, 2, 1, { enabled: true, threshold: 0.1, radius: 1, intensity: 1.0 });
    assert.deepEqual(Array.from(halo.slice(0, 4)), [12, 34, 56, 0]);

    // L2: border feature falls back from clipped coarse pyramid level to level 0
    const bW = 48;
    const bH = 48;
    const bImg = new Float32Array(bW * bH);
    for (let y = 0; y < bH; y += 1) {
      for (let x = 0; x < bW; x += 1) {
        bImg[y * bW + x] = ((x * 13 + y * 7) % 17) / 16;
      }
    }
    const borderTrack = trackFeaturePoint(bImg, bImg, { x: 4, y: 4 }, { width: bW, height: bH, levels: 4, halfWin: 2, searchRadius: 2 });
    assert.equal(borderTrack.valid, true);

    // L3: transparent RGBA produces 0 grayscale luminance
    const transGray = toGrayscaleFloat32(new Uint8ClampedArray([
      255, 0, 0, 0,
      0, 255, 0, 255,
      0, 0, 255, 128,
      255, 255, 255, 0,
    ]), 2, 2);
    assert.equal(transGray[0], 0);
    assert.equal(transGray[3], 0);

    // L4: CompositorPipeline deep-clones colorGrade/halation arrays and validates grain.stage
    const liftArr = [0, 0, 0];
    const tintArr = [1, 0.5, 0.2];
    const pipe = new CompositorPipeline({
      width: 4,
      height: 4,
      layers: [{ pixels: buf }],
      colorGrade: { enabled: true, lift: liftArr },
      halation: { enabled: true, tint: tintArr },
    });
    liftArr[0] = 0.99;
    tintArr[0] = 0.01;
    assert.equal(pipe.colorGrade.lift[0], 0);
    assert.equal(pipe.halation.tint[0], 1);
    assert.throws(() => new CompositorPipeline({ width: 4, height: 4, grain: { enabled: false, stage: {} } }), RangeError);

    // L5: non-integer blur radii rejected
    assert.throws(() => boxBlurAlphaFloat32(new Float32Array(16), 4, 4, 1.5), RangeError);
    assert.throws(() => boxBlurRgbaUint8(buf, 4, 4, 1.5), RangeError);

    // L6: non-integer seed rejected in planar-tracker
    assert.throws(() => estimateHomographyRansac(
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 }],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 }],
      { seed: 1.5 },
    ), RangeError);

    // L11: inPlace honored for Uint8Array
    const u8a = new Uint8Array(buf);
    assert.equal(applyHalationPass(u8a, 4, 4, { enabled: true, threshold: 0.1, radius: 1, intensity: 0.2, inPlace: true }), u8a);
    assert.equal(applyFilmGrainFromStage(u8a, 4, 4, 0, 60, { enabled: true, opacity: 0.05, grainSize: 16, inPlace: true }), u8a);

    // L12: disabled RotoscopeMask still validates frame; compositeRgbaLayers validates disabled layer & dual matte
    const disMask = new RotoscopeMask({ id: 'dm', enabled: false, keyframes: [{ frame: 0, controlPoints: makeSquarePoints(0, 0, 2, 2) }] });
    assert.throws(() => disMask.rasterize(4, 4, Number.NaN), RangeError);
    assert.equal(disMask.rasterize(4, 4, 0).every((v) => v === 0), true);
    assert.throws(() => compositeRgbaLayers(4, 4, [{ pixels: buf, enabled: false, matteMode: 'alpha' }]), RangeError);
    assert.throws(() => compositeRgbaLayers(4, 4, [{ pixels: buf, matte: new Float32Array(16), matteLayer: buf }]), RangeError);

    // L14: 35mm at 16:9 exports vertical FOV (~32.27 deg), NOT horizontal (~54.4 deg)
    const camV = exportMatchMoveToCameraSidecar({ homography: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, { width: 1920, height: 1080, focalMm: 35 });
    assert.ok(camV.cameras[0].camera3d.fovDeg > 31 && camV.cameras[0].camera3d.fovDeg < 34, `Expected vertical FOV ~32.27, got ${camV.cameras[0].camera3d.fovDeg}`);
  });

  it('M14: resolveSceneSidecars trims and rejects encoded separators/double-encoding/extended prefixes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m6-m14-'));
    try {
      const scenePath = path.join(tmpDir, 'demo.js');
      await fs.writeFile(scenePath, 'export const id="demo"; export const width=64; export const height=64; export const fps=60; export const durationInFrames=60; export function setup(){}\n', 'utf8');
      await assert.rejects(() => resolveSceneSidecars(scenePath, { compositorPath: '   \\\\?\\C:\\evil.compositor.json' }), /extended or device/i);
      await assert.rejects(() => resolveSceneSidecars(scenePath, { compositorPath: 'a%252e%252e/evil.compositor.json' }), /encoded traversal/i);
      await assert.rejects(() => resolveSceneSidecars(scenePath, { compositorPath: 'dir%2fevil.compositor.json' }), /encoded traversal/i);
      await assert.rejects(() => resolveSceneSidecars(scenePath, { compositorPath: 'dir%5cevil.compositor.json' }), /encoded traversal/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
