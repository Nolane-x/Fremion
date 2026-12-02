import test from 'node:test';
import assert from 'node:assert/strict';
import { Composition } from '../src/core/composition.js';
import { Node, Group } from '../src/core/node.js';
import { signal, computed } from '../src/core/signal.js';
import { spring, interpolate } from '../src/core/easing.js';

function createSnapshotHarness() {
  const drawCalls = [];
  const stateStack = [];
  const fakeLayer = {
    appendChild(el) {
      el.parentNode = fakeLayer;
    },
  };
  const fakeCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: '',
    shadowBlur: 0,
    save() {
      stateStack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
        shadowColor: this.shadowColor,
        shadowBlur: this.shadowBlur,
      });
      drawCalls.push(['save']);
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(this, prev);
      drawCalls.push(['restore']);
    },
    fillRect(x, y, w, h) {
      const style = typeof this.fillStyle === 'string' ? this.fillStyle : this.fillStyle?.kind ?? 'gradient';
      drawCalls.push(['fillRect', x, y, w, h, style, this.globalAlpha]);
    },
    translate(x, y) { drawCalls.push(['translate', +x.toFixed(6), +y.toFixed(6)]); },
    rotate(r) { drawCalls.push(['rotate', +r.toFixed(6)]); },
    scale(x, y) { drawCalls.push(['scale', +x.toFixed(6), +y.toFixed(6)]); },
    transform(a, b, c, d, e, f) {
      drawCalls.push(['transform', +a.toFixed(6), +b.toFixed(6), +c.toFixed(6), +d.toFixed(6), +e.toFixed(6), +f.toFixed(6)]);
    },
    beginPath() {},
    rect() {},
    clip() {},
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      return {
        kind: `radial(${x0},${y0},${r0},${x1},${y1},${r1})`,
        stops,
        addColorStop(offset, color) { stops.push([offset, color]); },
      };
    },
  };
  return { drawCalls, fakeLayer, fakeCtx };
}

async function buildFullCoreComposition(mathLayer) {
  const mathDom = { parentNode: null, offsetWidth: 160, offsetHeight: 60, style: {} };

  class DemoBox extends Node {
    constructor(opts) {
      super({ idPrefix: 'demo', ...opts });
      this.color = opts.color ?? '#FFFFFF';
    }
    getLocalBounds() {
      return { x: -40, y: -20, width: 80, height: 40 };
    }
    draw(ctx) {
      ctx.fillStyle = this.color;
      ctx.fillRect(-40, -20, 80, 40);
    }
  }

  class MockMath extends Node {
    getLocalBounds() {
      return { x: -80, y: -30, width: 160, height: 60 };
    }
    getDomElement() {
      return mathDom;
    }
  }

  let tracker;
  let derived;
  let box;
  let mathNode;

  const comp = new Composition({
    id: 'determinism-benchmark',
    width: 1920,
    height: 1080,
    fps: 60,
    durationInFrames: 540,
    async setup(ctx) {
      tracker = signal(0, { name: 'phase' });
      derived = computed(() => Math.sin(tracker.value * Math.PI) * 50, { name: 'waveY' });

      const group = new Group({ x: 0, y: 0, rotation: 0 });
      box = new DemoBox({ x: 100, y: 0, color: '#FFFFFF', glowColor: '#EAB308', glowBlur: 12 });
      mathNode = new MockMath({ x: -120, y: -80, opacity: 0 });
      group.add(box, mathNode);
      ctx.stage.add(group);

      ctx.addSequence({ from: 60, durationInFrames: 420, node: mathNode });

      ctx.timeline.loadBeats({
        chapters: [{ id: 'c1', title: 'ĐỊNH LÝ CƠ BẢN', startSec: 0 }],
        beats: [{ id: 'b1', chapter: 'c1', start: 0, end: 8.5, narration: 'Khảo sát giới hạn 0/0' }],
      });

      ctx.timeline
        .to(tracker, { value: 2 }, { at: 0, duration: 6, ease: 'smooth' })
        .to(group, { rotation: Math.PI / 3 }, { at: 1, duration: 4, ease: 'snappy', sfx: 'whoosh' })
        .to(box, { x: 260, color: '#EAB308' }, { at: 1.5, duration: 3, ease: 'springSnappy' })
        .to(box, { x: -50 }, { at: 3.0, duration: 2.5, ease: 'power3.inOut' })
        .to(mathNode, { opacity: 1 }, { at: 1.0, duration: 1.0, ease: 'expo.out' })
        .to(ctx.camera, { x: 80, y: -20, zoom: 1.8, driftAmp: 4 }, { at: 2.0, duration: 3.0, ease: 'power3.inOut' })
        .impact(ctx.camera, { at: 4.5, trauma: 0.7, duration: 0.6 });

      ctx.timeline.action((p) => {
        box.scale = 1 + 0.15 * p;
      }, { at: 2.0, duration: 2.0, persist: true });

      ctx.stage.grainOpacity = 0; // keep canvas mock focused on deterministic draw calls
      ctx.derivedRef = derived;
      ctx.boxRef = box;
      ctx.mathNodeRef = mathNode;
    },
    evaluate(frame, ctx) {
      const springVal = spring({
        frame,
        fps: ctx.fps,
        from: 0,
        to: 1,
        config: { stiffness: 220, damping: 16 },
        delay: 120,
      });
      ctx.boxRef.y = ctx.derivedRef.value + interpolate(springVal, [0, 1], [0, 30]);
    },
  });

  const ctx = await comp.setup({}, { seed: 2026, mathLayer });
  return { comp, ctx, mathDom };
}

function captureFrameSignature(comp, ctx, mathDom, frame, harness) {
  harness.drawCalls.length = 0;
  comp.evaluate(frame, ctx);
  ctx.stage.renderFrame(harness.fakeCtx, frame / ctx.fps);
  return {
    frame,
    boxPos: ctx.boxRef.getWorldPosition(),
    boxBounds: ctx.boxRef.getWorldBounds(),
    boxScreen: ctx.boxRef.getScreenBounds(ctx.camera, 1920, 1080, frame / ctx.fps),
    boxColor: ctx.boxRef.color,
    boxScale: ctx.boxRef.scale,
    camMatrix: ctx.camera.getTransformMatrix(1920, 1080, frame / ctx.fps, 1),
    derived: ctx.derivedRef.value,
    mathStyle: { ...mathDom.style },
    drawCalls: harness.drawCalls.slice(),
  };
}

test('Full 9-module Composition produces bit-identical state on non-linear seeks vs linear sweep', async () => {
  // Run 1: Linear sweep 0..500 recording frames [0, 45, 120, 500]
  const h1 = createSnapshotHarness();
  const r1 = await buildFullCoreComposition(h1.fakeLayer);
  const linearTargets = new Map();
  for (let f = 0; f <= 500; f++) {
    const sig = captureFrameSignature(r1.comp, r1.ctx, r1.mathDom, f, h1);
    if (f === 0 || f === 45 || f === 120 || f === 500) {
      linearTargets.set(f, sig);
    }
  }

  // Run 2: Non-linear chaotic seek sequence 0 -> 500 -> 120 -> 500 -> 45 -> 120
  const h2 = createSnapshotHarness();
  const r2 = await buildFullCoreComposition(h2.fakeLayer);
  const seekOrder = [0, 500, 120, 500, 45, 120];
  const seekSnapshots = new Map();

  for (const f of seekOrder) {
    const sig = captureFrameSignature(r2.comp, r2.ctx, r2.mathDom, f, h2);
    assert.deepEqual(sig, linearTargets.get(f), `Non-linear seek mismatch at frame ${f}`);
    if (seekSnapshots.has(f)) {
      assert.deepEqual(sig, seekSnapshots.get(f), `Repeated seek mismatch at frame ${f}`);
    }
    seekSnapshots.set(f, sig);
  }

  // AudioEventGraph parity across independent runs
  assert.deepEqual(r1.ctx.timeline.toAudioEventGraph(), r2.ctx.timeline.toAudioEventGraph());
});
