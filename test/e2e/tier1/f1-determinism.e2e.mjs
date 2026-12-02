import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

export const tests = [
  {
    id: 't1-f1-01',
    tier: 1,
    feature: 'F1',
    name: 'Non-sequential seek invariance produces identical evaluated state across backward/forward seeks',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Composition } = await import(srcUrl(ctx.repoRoot, 'src/core/composition.js'));
      const { TextNode } = await import(srcUrl(ctx.repoRoot, 'src/primitives/text-node.js'));
      const { VectorPath } = await import(srcUrl(ctx.repoRoot, 'src/primitives/vector-path.js'));

      let heading;
      let arc;
      const comp = new Composition({
        id: 't1-f1-seek-invariance',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 120,
        async setup({ stage, camera, timeline }) {
          heading = new TextNode({
            id: 'seek_heading',
            text: 'Đạo hàm tức thời',
            x: -200,
            y: -100,
            opacity: 0,
            scale: 0.8,
          });
          arc = VectorPath.circle(0, 0, 80, { id: 'seek_arc', drawProgress: 0 });
          stage.add(heading, arc);

          timeline
            .to(heading, { x: 0, y: -40, opacity: 1, scale: 1.1 }, { at: 0, duration: 1.0, ease: 'power3.inOut' })
            .to(arc, { drawProgress: 1, rotation: Math.PI * 0.5 }, { at: 0.25, duration: 1.0, ease: 'expo.out' })
            .to(camera, { x: 80, zoom: 1.4 }, { at: 0.5, duration: 1.0, ease: 'smooth' });
        },
      });

      const compCtx = await comp.setup({}, { seed: 2025 });

      const snapshotAt = (frame) => {
        comp.evaluate(frame, compCtx);
        return {
          heading: {
            x: heading.x,
            y: heading.y,
            opacity: heading.opacity,
            scaleX: heading.scaleX,
            scaleY: heading.scaleY,
            worldBounds: heading.getWorldBounds(),
            screenBounds: heading.getScreenBounds(compCtx.camera, 1920, 1080, frame / 60),
          },
          arc: {
            drawProgress: arc.drawProgress,
            rotation: arc.rotation,
            worldBounds: arc.getWorldBounds(),
          },
          camera: {
            x: compCtx.camera.x,
            zoom: compCtx.camera.zoom,
            matrix: compCtx.camera.getTransformMatrix(1920, 1080, frame / 60, 1),
          },
        };
      };

      const direct45 = snapshotAt(45);
      // Seek forward to 90, backward to 0, forward to 119, then back to 45
      snapshotAt(90);
      snapshotAt(0);
      snapshotAt(119);
      const revisited45 = snapshotAt(45);

      assert.deepEqual(revisited45, direct45, 'State at frame 45 must match identically regardless of seek history');
    },
  },

  {
    id: 't1-f1-02',
    tier: 1,
    feature: 'F1',
    name: 'Repeated full MP4 renders via fremion CLI produce byte-identical keyframes',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f1-dual-render',
        durationInFrames: 60,
        title: 'Tính tất định khung hình',
        latex: 'f(x) = x^2',
      });
      const mp4A = path.join(ctx.tempDir, 'render-a.mp4');
      const mp4B = path.join(ctx.tempDir, 'render-b.mp4');

      const resA = await ctx.cli.runFremion(['render', scenePath, '--out', mp4A], { timeoutMs: 240_000 });
      assert.equal(resA.code, 0, `First render failed:\n${resA.stderr}`);

      const resB = await ctx.cli.runFremion(['render', scenePath, '--out', mp4B], { timeoutMs: 240_000 });
      assert.equal(resB.code, 0, `Second render failed:\n${resB.stderr}`);

      const probeA = await ctx.mediaProbe.probeMp4(mp4A);
      const probeB = await ctx.mediaProbe.probeMp4(mp4B);
      ctx.assert.assertValidMp4(probeA, { expectedDurationSec: 1.0 });
      ctx.assert.assertValidMp4(probeB, { expectedDurationSec: 1.0 });

      const framesA = await ctx.mediaProbe.extractKeyframes(mp4A, [0, 30, 59], path.join(ctx.tempDir, 'kf-a'));
      const framesB = await ctx.mediaProbe.extractKeyframes(mp4B, [0, 30, 59], path.join(ctx.tempDir, 'kf-b'));
      assert.equal(framesA.length, 3);
      assert.equal(framesB.length, 3);

      const fs = await import('node:fs/promises');
      for (let i = 0; i < 3; i++) {
        const bufA = await fs.readFile(framesA[i]);
        const bufB = await fs.readFile(framesB[i]);
        ctx.assert.assertBufferEqualDeterministic(bufA, bufB, `dual-render-keyframe-${i}`);
      }
    },
  },

  {
    id: 't1-f1-03',
    tier: 1,
    feature: 'F1',
    name: 'Sequence and Series time-scope local frames and child visibility deterministically',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Composition } = await import(srcUrl(ctx.repoRoot, 'src/core/composition.js'));
      const { Node } = await import(srcUrl(ctx.repoRoot, 'src/core/node.js'));

      const nodeSeq = new Node({ id: 'seq_node' });
      const nodeS1 = new Node({ id: 'series_1' });
      const nodeS2 = new Node({ id: 'series_2' });

      let seq;
      let series;
      const comp = new Composition({
        id: 't1-f1-sequence-series',
        durationInFrames: 80,
        async setup(c) {
          c.stage.add(nodeSeq, nodeS1, nodeS2);
          seq = c.addSequence({ from: 10, durationInFrames: 20, name: 'intro', node: nodeSeq });
          series = c.createSeries({ startFrame: 0, name: 'acts' });
          series
            .add({ durationInFrames: 30, name: 'act1', node: nodeS1 })
            .add({ durationInFrames: 30, name: 'act2', node: nodeS2 });
        },
      });

      const compCtx = await comp.setup();
      assert.equal(series.getTotalDurationInFrames(), 60);

      comp.evaluate(0, compCtx);
      assert.equal(seq.isActive(0), false);
      assert.equal(seq.getLocalFrame(0), null);
      assert.equal(nodeSeq.visible, false);
      assert.equal(nodeS1.visible, true);
      assert.equal(nodeS2.visible, false);

      comp.evaluate(10, compCtx);
      assert.equal(seq.isActive(10), true);
      assert.equal(seq.getLocalFrame(10), 0);
      assert.equal(nodeSeq.visible, true);

      comp.evaluate(29, compCtx);
      assert.equal(seq.getLocalFrame(29), 19);
      assert.equal(nodeS1.visible, true);

      comp.evaluate(30, compCtx);
      assert.equal(seq.isActive(30), false);
      assert.equal(nodeSeq.visible, false);
      assert.equal(nodeS1.visible, false);
      assert.equal(nodeS2.visible, true);
      assert.equal(series.getActiveSequence(30).name, 'act2');

      // Backward seek restores act1 and hides act2
      comp.evaluate(5, compCtx);
      assert.equal(nodeS1.visible, true);
      assert.equal(nodeS2.visible, false);
      assert.equal(nodeSeq.visible, false);
    },
  },

  {
    id: 't1-f1-04',
    tier: 1,
    feature: 'F1',
    name: 'RenderGate blocks readiness until async delayRender/continueRender handles settle',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Composition, RenderGate } = await import(srcUrl(ctx.repoRoot, 'src/core/composition.js'));

      const gate = new RenderGate();
      let asyncWorkDone = false;
      const h1 = gate.delayRender('font-load', { timeoutMs: 5000 });
      const h2 = gate.delayRender('asset-decode', { timeoutMs: 5000 });
      assert.equal(gate.pendingCount, 2);

      let resolved = false;
      const waitPromise = gate.waitForReady({ checkFonts: false, checkMedia: false }).then(() => {
        resolved = true;
      });

      await new Promise((r) => setTimeout(r, 25));
      assert.equal(resolved, false, 'RenderGate must remain pending while handles are open');
      gate.continueRender(h1);
      await Promise.resolve();
      assert.equal(resolved, false);
      gate.continueRender(h2);
      await waitPromise;
      assert.equal(resolved, true);
      assert.equal(gate.pendingCount, 0);

      const comp = new Composition({
        id: 't1-f1-render-gate-comp',
        durationInFrames: 30,
        async setup({ delayRender, continueRender }) {
          const tok = delayRender('deferred-asset', { timeoutMs: 5000 });
          setTimeout(() => {
            asyncWorkDone = true;
            continueRender(tok);
          }, 20);
        },
      });

      await comp.setup({}, { readyOptions: { checkFonts: false, checkMedia: false } });
      assert.equal(asyncWorkDone, true, 'Composition.setup must await RenderGate completion');
    },
  },

  {
    id: 't1-f1-05',
    tier: 1,
    feature: 'F1',
    name: 'Signal/Computed graph and Remotion-accurate spring, interpolate, and cubicBezier remain pure on seeks',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Signal, Computed } = await import(srcUrl(ctx.repoRoot, 'src/core/signal.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { spring, interpolate, cubicBezier, resolveEasing } = await import(srcUrl(ctx.repoRoot, 'src/core/easing.js'));

      const xSig = new Signal(0, { name: 'x' });
      const derived = new Computed(() => interpolate(xSig.value, [0, 50, 100], [0, 200, 100], { easing: 'power2.out' }), {
        name: 'derived',
      });

      const tl = new Timeline({ fps: 60 });
      tl.to(xSig, { value: 100 }, { at: 0, duration: 1.0, ease: 'linear' });
      tl.bake();

      tl.evaluateFrame(15);
      const valAt15First = derived.value;
      tl.evaluateFrame(60);
      assert.equal(derived.value, 100);
      tl.evaluateFrame(45);
      tl.evaluateFrame(15);
      assert.equal(derived.value, valAt15First, 'Computed value at frame 15 must be seek-invariant');

      // Verify all 3 analytical spring regimes + reverse + delay
      const underdamped = spring({ frame: 20, fps: 60, config: { stiffness: 200, damping: 10 } });
      const critical = spring({ frame: 20, fps: 60, config: { stiffness: 100, damping: 20 } }); // zeta = 1
      const overdamped = spring({ frame: 20, fps: 60, config: { stiffness: 100, damping: 40 } }); // zeta = 2
      assert.ok(underdamped > 0 && critical > 0 && overdamped > 0);
      assert.ok(overdamped <= 1.0001, `Overdamped spring must not overshoot 1, got ${overdamped}`);
      assert.equal(spring({ frame: 5, fps: 60, from: 10, to: 50, delay: 10 }), 10);
      assert.equal(spring({ frame: 0, fps: 60, from: 10, to: 50, reverse: true }), 50);

      // Verify cubicBezier extreme inflection accuracy and named preset resolution
      const extreme = cubicBezier(0.999, 0, 0.001, 1);
      const midY = extreme(0.5);
      assert.ok(Number.isFinite(midY) && midY > 0 && midY < 1);
      assert.equal(typeof resolveEasing('power3.inOut'), 'function');
      assert.equal(typeof resolveEasing('springGentle'), 'function');
    },
  },

  {
    id: 't1-f1-06',
    tier: 1,
    feature: 'F1',
    name: 'Timeline freezes tween from baselines, supports staggerTo/loadBeats, and preserves Node affine bounds',
    timeoutMs: 30_000,
    async run(ctx) {
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { Group, Node } = await import(srcUrl(ctx.repoRoot, 'src/core/node.js'));
      const { Camera } = await import(srcUrl(ctx.repoRoot, 'src/core/camera.js'));

      const parent = new Group({ id: 'affine_parent', x: 100, y: 50, rotation: Math.PI / 2, scale: 2, glowBlur: 10 });
      const child = new Node({ id: 'affine_child', x: 50, y: 0 });
      parent.add(child);

      const worldPos = child.getWorldPosition();
      assert.ok(Math.abs(worldPos.x - 100) < 1e-6, `Expected world x=100, got ${worldPos.x}`);
      assert.ok(Math.abs(worldPos.y - 150) < 1e-6, `Expected world y=150, got ${worldPos.y}`);

      const targets = [
        new Node({ id: 'stagger_0', opacity: 0 }),
        new Node({ id: 'stagger_1', opacity: 0 }),
      ];
      const cam = new Camera();
      const tl = new Timeline({ fps: 60, seed: 99 });
      tl.registerRoot(parent).registerCamera(cam);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      tl.loadBeats(brief);
      assert.equal(tl.chapters.length, brief.chapters.length, 'Each DirectorBrief chapter should register once');
      assert.equal(tl.chapters[0].title, brief.chapters[0].title.normalize('NFC'));

      // Sequential overlapping tweens on child.x: from baseline must remain frozen across seeks
      tl.to(child, { x: 150 }, { at: 0, duration: 1.0, ease: 'linear' })
        .to(child, { x: 350 }, { at: 0.5, duration: 1.0, ease: 'linear' })
        .staggerTo(targets, { opacity: 1 }, { at: 0, stagger: 0.2, duration: 0.4, sfx: 'tick', sfxPitchStep: 0.04 })
        .impact(cam, { at: 0.8, trauma: 0.6 });

      tl.bake();
      tl.evaluateFrame(15); // t = 0.25s: first tween at 25% => 50 + 0.25*(150-50) = 75
      assert.ok(Math.abs(child.x - 75) < 1e-6, `Expected child.x=75 at frame 15, got ${child.x}`);

      tl.evaluateFrame(60);
      assert.ok(Math.abs(targets[1].opacity - 1) < 1e-6);

      // Seeking back to frame 0 restores exact initial snapshot
      tl.evaluateFrame(0);
      assert.equal(child.x, 50);
      assert.equal(targets[0].opacity, 0);
      assert.equal(cam.shakeTrauma, 0);

      // Verify SFX pitch stepping from staggerTo and impact SFX cue
      const graph = tl.toAudioEventGraph();
      const ticks = graph.sfxEvents.filter((e) => e.preset === 'tick');
      assert.equal(ticks.length, 2);
      assert.ok(Math.abs(ticks[1].pitch - (ticks[0].pitch + 0.04)) < 1e-9);
      assert.ok(graph.sfxEvents.some((e) => e.preset === 'impact'));
    },
  },
];
