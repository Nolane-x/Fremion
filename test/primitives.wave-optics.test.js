import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  WaveOptics,
  sinc,
  computeFraunhoferIntensity,
  computePhasorVectors,
} from '../src/primitives/wave-optics.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { Signal } from '../src/core/signal.js';
import { PALETTE } from '../src/core/palette.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, a0, a1) { ops.push(['arc', x, y, r, a0, a1]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    closePath() { ops.push(['closePath']); },
    setLineDash(d) { ops.push(['setLineDash', ...d]); },
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fillText(str, x, y) { ops.push(['fillText', str, x, y, this.fillStyle, this.font]); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
  };
  return { ctx, ops };
}

test('sinc(u) handles u = 0 Taylor branch, small u accuracy, and TypeError on non-finite inputs', () => {
  assert.equal(sinc(0), 1);
  assert.ok(Math.abs(sinc(1e-7) - 1) < 1e-12);
  assert.ok(Math.abs(sinc(-1e-7) - 1) < 1e-12);
  assert.ok(Math.abs(sinc(Math.PI)) < 1e-12);
  assert.ok(Math.abs(sinc(Math.PI / 2) - 2 / Math.PI) < 1e-12);

  const sig = new Signal(0);
  assert.equal(sinc(sig), 1);

  assert.throws(() => sinc(NaN), TypeError);
  assert.throws(() => sinc(Infinity), TypeError);
  assert.throws(() => sinc('0'), TypeError);
});

test('computeFraunhoferIntensity matches analytical cos^2 * sinc^2 and N-slit principal maxima', () => {
  // Central maximum at y = 0
  const center = computeFraunhoferIntensity(0, { slitCount: 2, wavelength: 1, slitWidth: 0.4, slitSeparation: 2 });
  assert.equal(center.intensity, 1);
  assert.equal(center.interference, 1);
  assert.equal(center.diffraction, 1);

  // Ideal point slits (slitWidth = 0) yield diffraction === 1
  const pointSlits = computeFraunhoferIntensity(2.5, { slitCount: 2, wavelength: 1, slitWidth: 0, slitSeparation: 2.2 });
  assert.equal(pointSlits.diffraction, 1);

  // Single slit (N = 1) yields interference === 1 and intensity === sinc^2(beta)
  const single = computeFraunhoferIntensity(3.0, { slitCount: 1, wavelength: 1.0, slitWidth: 0.5, screenDistance: 10 });
  assert.equal(single.interference, 1);
  const sinT1 = 3.0 / Math.hypot(3.0, 10);
  const beta1 = (Math.PI * 0.5 * sinT1) / 1.0;
  assert.ok(Math.abs(single.intensity - Math.pow(sinc(beta1), 2)) < 1e-12);

  // Double slit exact & small-angle comparison against closed-form cos^2(alpha) * sinc^2(beta)
  for (const approximation of ['exact', 'small-angle']) {
    const params = {
      slitCount: 2,
      wavelength: 0.8,
      slitWidth: 0.35,
      slitSeparation: 1.9,
      screenDistance: 12,
      approximation,
    };
    for (const y of [-7.5, -2.1, 0, 1.4, 6.2]) {
      const res = computeFraunhoferIntensity(y, params);
      const st = approximation === 'exact' ? y / Math.hypot(y, 12) : y / 12;
      const a = (Math.PI * 1.9 * st) / 0.8;
      const b = (Math.PI * 0.35 * st) / 0.8;
      const expected = Math.pow(Math.cos(a), 2) * Math.pow(sinc(b), 2);
      assert.ok(Math.abs(res.intensity - expected) < 1e-12);
    }
  }

  // N = 5 slit principal maximum where d * sin(theta) / lambda = 1 (sin(alpha) === 0 singularity)
  // Using small-angle: y / L = lambda / d => y = 10 * 1 / 2 = 5
  const n5Max = computeFraunhoferIntensity(5, {
    slitCount: 5,
    wavelength: 1,
    slitWidth: 0.25,
    slitSeparation: 2,
    screenDistance: 10,
    approximation: 'small-angle',
  });
  assert.ok(Number.isFinite(n5Max.interference));
  assert.ok(Math.abs(n5Max.interference - 1) < 1e-12);
});

test('computePhasorVectors preserves tip-to-tail continuity and exact |R|^2 === I conservation', () => {
  for (const slitCount of [1, 2, 3, 5]) {
    for (const slitWidth of [0, 0.45]) {
      for (const screenY of [-5.2, -1.3, 0, 2.7, 6.4]) {
        for (const t of [0, 0.37, 1.85]) {
          const params = {
            slitCount,
            wavelength: 1.1,
            slitWidth,
            slitSeparation: 2.4,
            screenDistance: 10,
            frequency: 1.5,
            phase: 0.4,
            screenY,
          };
          const out = computePhasorVectors(params, t);
          assert.equal(out.phasors.length, slitCount);

          // Tip-to-tail chaining check
          let px = 0;
          let py = 0;
          for (const ph of out.phasors) {
            assert.ok(Math.abs(ph.x0 - px) < 1e-12);
            assert.ok(Math.abs(ph.y0 - py) < 1e-12);
            px = ph.x1;
            py = ph.y1;
          }
          assert.ok(Math.abs(px - out.resultant.x) < 1e-12);
          assert.ok(Math.abs(py - out.resultant.y) < 1e-12);

          // Conservation identity |R|^2 === I
          const rSq = out.resultant.magnitude ** 2;
          assert.ok(
            Math.abs(rSq - out.intensity) < 1e-10,
            `Failed conservation for N=${slitCount}, a=${slitWidth}, y=${screenY}: |R|^2=${rSq}, I=${out.intensity}`,
          );
        }
      }
    }
  }
});

test('WaveOptics throws explicit RangeError, TypeError, and Error on invalid inputs', () => {
  assert.throws(() => new WaveOptics({ wavelength: 0 }), RangeError);
  assert.throws(() => new WaveOptics({ wavelength: -1 }), RangeError);
  assert.throws(() => new WaveOptics({ slitWidth: -0.1 }), RangeError);
  assert.throws(() => new WaveOptics({ slitCount: 2, slitSeparation: 0 }), RangeError);
  assert.throws(() => new WaveOptics({ screenDistance: 0 }), RangeError);
  assert.throws(() => new WaveOptics({ slitCount: 0 }), RangeError);
  assert.throws(() => new WaveOptics({ slitCount: 1.5 }), RangeError);
  assert.throws(() => new WaveOptics({ width: 0 }), RangeError);
  assert.throws(() => new WaveOptics({ height: -10 }), RangeError);
  assert.throws(() => new WaveOptics({ yRange: [5, 5] }), RangeError);
  assert.throws(() => new WaveOptics({ samples: 4 }), RangeError);
  assert.throws(() => new WaveOptics({ approximation: 'paraxial' }), RangeError);
  assert.throws(() => new WaveOptics({ plotOrientation: 'diagonal' }), RangeError);

  assert.throws(() => new WaveOptics({ wavelength: NaN }), TypeError);
  assert.throws(() => new WaveOptics({ phase: Infinity }), TypeError);
  assert.throws(() => computeFraunhoferIntensity(NaN, {}), TypeError);
  assert.throws(() => computePhasorVectors({}, Infinity), TypeError);

  const wo = new WaveOptics();
  const tl = new Timeline();
  assert.throws(() => wo.animateScreenScan(null, -4, 4), TypeError);
  assert.throws(() => wo.animateScreenScan(tl, NaN, 4), TypeError);
  assert.throws(() => wo.animateScreenScan(tl, -4, 4, { ease: 'not_an_easing' }), Error);
});

test('WaveOptics Signal/Computed reactivity, state reset, animateScreenScan, AudioEventGraph, and seek-invariance (0 -> 500 -> 120 -> 500)', () => {
  const sharedLambda = new Signal(1.0, { name: 'sharedLambda' });
  const stage = new Stage({ grainOpacity: 0 });
  const wo = new WaveOptics({
    wavelength: sharedLambda,
    slitCount: 3,
    slitWidth: 0.4,
    slitSeparation: 2.0,
    screenY: 0,
  });
  stage.add(wo);

  // Reactive Computed checks
  const iAtZero = wo.intensityComputed.value.intensity;
  assert.equal(iAtZero, 1);

  wo.screenYSignal.value = 2.5;
  const iAt25 = wo.intensityComputed.value.intensity;
  assert.ok(iAt25 < 1);
  const delta25 = wo.phaseDeltaComputed.value;
  assert.ok(Math.abs(delta25 - 2 * wo.intensityComputed.value.alpha) < 1e-12);

  sharedLambda.value = 1.6;
  const iNewLambda = wo.intensityComputed.value.intensity;
  assert.notEqual(iNewLambda, iAt25);

  // captureInitialState / resetToInitialState restores all 6 Signals
  wo.captureInitialState();
  wo.wavelengthSignal.value = 2.5;
  wo.slitWidthSignal.value = 0.9;
  wo.slitSeparationSignal.value = 3.5;
  wo.screenYSignal.value = -6;
  wo.phaseSignal.value = 1.2;
  wo.timeSignal.value = 4.5;
  wo.resetToInitialState();
  assert.equal(wo.wavelengthSignal.value, 1.6);
  assert.equal(wo.slitWidthSignal.value, 0.4);
  assert.equal(wo.slitSeparationSignal.value, 2.0);
  assert.equal(wo.screenYSignal.value, 2.5);
  assert.equal(wo.phaseSignal.value, 0);
  assert.equal(wo.timeSignal.value, 0);

  // animateScreenScan with opts.start + opts.at + SFX + AudioEventGraph
  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  wo.animateScreenScan(tl, -8, 8, {
    start: 0,
    duration: 2,
    ease: 'power3.inOut',
    sfx: 'whoosh',
    peakSfx: 'chime',
  });
  tl.bake();

  const graph = tl.toAudioEventGraph();
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'whoosh' && Math.abs(e.time - 0) < 1e-6));
  assert.ok(graph.sfxEvents.some((e) => e.preset === 'chime' && Math.abs(e.time - 2) < 1e-6));

  // Verify opts.at is also respected
  const tlAt = new Timeline({ fps: 60 });
  const woAt = new WaveOptics();
  tlAt.registerRoot(woAt);
  woAt.animateScreenScan(tlAt, -4, 4, { at: 1.5, duration: 1.0 });
  tlAt.bake();
  tlAt.evaluateFrame(60); // t = 1.0 < 1.5
  assert.equal(woAt.screenYSignal.value, 0);
  tlAt.evaluateFrame(90); // t = 1.5
  assert.equal(woAt.screenYSignal.value, -4);
  tlAt.evaluateFrame(150); // t = 2.5
  assert.equal(woAt.screenYSignal.value, 4);

  // Seek invariance: 0 -> 500 -> 120 -> 500
  const captureAt = (frame) => {
    tl.evaluateFrame(frame);
    const rec = createRecordingCtx();
    stage.root.render(rec.ctx, frame / 60, stage);
    for (const op of rec.ops) {
      if (op[0] === 'moveTo' || op[0] === 'lineTo' || op[0] === 'arc') {
        assert.ok(op.slice(1).every(Number.isFinite), `Non-finite draw op at frame ${frame}: ${JSON.stringify(op)}`);
      }
    }
    return {
      ops: rec.ops,
      screenY: wo.screenYSignal.value,
      intensity: wo.intensityComputed.value.intensity,
      phasor: wo.phasorComputed.value,
    };
  };

  const snap0 = captureAt(0);
  assert.equal(snap0.screenY, -8);

  const snap500A = captureAt(500);
  assert.equal(snap500A.screenY, 8);

  const snap120 = captureAt(120);
  assert.equal(snap120.screenY, 8);

  const snap500B = captureAt(500);
  assert.equal(snap500B.screenY, snap500A.screenY);
  assert.equal(snap500B.intensity, snap500A.intensity);
  assert.deepEqual(snap500B.phasor, snap500A.phasor);
  assert.deepEqual(snap500B.ops, snap500A.ops);
});

test('WaveOptics satisfies bounds, horizontal/vertical layouts, VisualAuditor G4, NFC Vietnamese, and browser-safe static checks', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'wave-optics.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/Date\.now\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/['"]\.\.\/(render|studio)\//.test(src), false);
  assert.equal(/Georgia/i.test(src), false);

  // Affine Group bounds & Camera screen bounds
  const grp = new Group({ x: 80, y: -40, scale: 0.75, rotation: Math.PI / 6 });
  const nfdIntensity = 'Cường độ giao thoa'.normalize('NFD');
  const nfdPhasor = 'Giản đồ pha'.normalize('NFD');
  const nfdBarrier = 'Màn hai khe'.normalize('NFD');

  const wo = new WaveOptics({
    width: 1200,
    height: 520,
    fontFamily: 'Georgia, "Be Vietnam Pro", sans-serif',
    labels: {
      intensityTitle: nfdIntensity,
      phasorTitle: nfdPhasor,
      barrierLabel: nfdBarrier,
    },
  });
  assert.equal(wo.labels.intensityTitle, nfdIntensity.normalize('NFC'));
  assert.equal(wo.labels.phasorTitle, nfdPhasor.normalize('NFC'));
  assert.equal(wo.labels.barrierLabel, nfdBarrier.normalize('NFC'));
  assert.equal(/Georgia/i.test(wo.fontFamily), false);

  grp.add(wo);
  const lb = wo.getLocalBounds();
  assert.deepEqual(lb, { x: -600, y: -260, width: 1200, height: 520 });

  const wb = wo.getWorldBounds();
  const expectedW = (lb.width * Math.abs(Math.cos(Math.PI / 6)) + lb.height * Math.abs(Math.sin(Math.PI / 6))) * 0.75;
  const expectedH = (lb.width * Math.abs(Math.sin(Math.PI / 6)) + lb.height * Math.abs(Math.cos(Math.PI / 6))) * 0.75;
  assert.ok(Math.abs(wb.width - expectedW) < 1e-6);
  assert.ok(Math.abs(wb.height - expectedH) < 1e-6);

  const cam = new Camera({ zoom: 1.2 });
  const sb = wo.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 1.2) < 1e-6);

  // Horizontal orientation draws cleanly with Axes strictly inside WaveOptics local bounds
  const woHoriz = new WaveOptics({
    plotOrientation: 'horizontal',
    width: 1100,
    height: 460,
    labels: { intensityTitle: 'Phân bố cường độ' },
  });
  const horizBounds = woHoriz.getLocalBounds();
  const axesBounds = woHoriz.axes.getLocalBounds();
  assert.ok(woHoriz.axes.x + axesBounds.x >= horizBounds.x);
  assert.ok(woHoriz.axes.x + axesBounds.x + axesBounds.width <= horizBounds.x + horizBounds.width);
  assert.ok(woHoriz.axes.y + axesBounds.y >= horizBounds.y);
  assert.ok(woHoriz.axes.y + axesBounds.y + axesBounds.height <= horizBounds.y + horizBounds.height);
  const recHoriz = createRecordingCtx();
  assert.doesNotThrow(() => woHoriz.render(recHoriz.ctx, 0.5, null));
  assert.ok(recHoriz.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate));
  assert.ok(recHoriz.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.inkDim));
  assert.ok(recHoriz.ops.some((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber));

  // VisualAuditor Pass 1 Geometry audit
  const stage = new Stage({ grainOpacity: 0 });
  const sceneWo = new WaveOptics({
    width: 1240,
    height: 540,
    labels: {
      intensityTitle: 'Cường độ giao thoa',
      phasorTitle: 'Giản đồ pha',
      barrierLabel: 'Khe Young',
    },
  });
  stage.add(sceneWo);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  sceneWo.animateScreenScan(tl, -9, 9, { start: 0, duration: 2 });
  tl.bake();

  const audit = auditSceneGeometry(stage, tl, [0, 30, 60, 90, 120]);
  assert.equal(audit.passed, true, `VisualAuditor violations: ${JSON.stringify(audit.violations)}`);
  assert.equal(audit.violations.filter((v) => v.rule === 'overlap').length, 0);
  assert.equal(audit.violations.filter((v) => v.rule === 'clipping').length, 0);
  assert.ok(audit.metrics.minNegativeSpaceRatio >= 0.6);
  for (const frameGeo of audit.geometryPerFrame) {
    assert.ok(frameGeo.accents.length <= 2);
  }

  // Partial-panel & degenerate point-slit toggles render cleanly without NaN
  const pointSingle = new WaveOptics({
    slitCount: 1,
    slitWidth: 0,
    slitSeparation: 0,
    showPhasorClock: false,
    showDiffractionEnvelope: false,
  });
  const recSingle = createRecordingCtx();
  assert.doesNotThrow(() => pointSingle.render(recSingle.ctx, 0.25, null));
  assert.ok(recSingle.ops.some((op) => op[0] === 'stroke' && op[1] === PALETTE.accentSlate));
});
