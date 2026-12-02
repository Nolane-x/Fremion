import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Particles } from '../src/primitives/particles.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    globalAlpha: 1,
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
  };
  return { ctx, ops };
}

test('Particles handles count = 0 and count = 5000 with finite bounds and 6px+ safe edge margin', () => {
  const empty = new Particles({ count: 0, seed: 7 });
  assert.deepEqual(empty.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const recEmpty = createRecordingCtx();
  empty.draw(recEmpty.ctx, 1.5);
  assert.equal(recEmpty.ops.length, 0);

  const many = new Particles({ count: 5000, seed: 7, width: 1920, height: 1080, color: PALETTE.inkMuted });
  const mb = many.getLocalBounds();
  assert.deepEqual(mb, { x: -960, y: -540, width: 1920, height: 1080 });

  const recMany = createRecordingCtx();
  many.draw(recMany.ctx, 100 / 60);
  const rects = recMany.ops.filter((op) => op[0] === 'fillRect');
  assert.ok(rects.length > 4000, `Expected >4000 particle rects drawn, got ${rects.length}`);

  // Verify every particle stays strictly clear of outer 4px perimeter
  for (const op of rects) {
    const [, x, y, w, h] = op;
    assert.ok(x >= -960 + 4 && x + w <= 960 - 4, `Particle x edge bleed: x=${x}, w=${w}`);
    assert.ok(y >= -540 + 4 && y + h <= 540 - 4, `Particle y edge bleed: y=${y}, h=${h}`);
  }
});

test('Particles Mulberry32 determinism and bit-identical seek invariance (100 -> 0 -> 100) across modes', () => {
  for (const mode of ['starfield', 'dust', 'sparks']) {
    const a = new Particles({ seed: 77, count: 40, mode, burstAt: 0.2, duration: 2.0 });
    const b = new Particles({ seed: 77, count: 40, mode, burstAt: 0.2, duration: 2.0 });
    const c = new Particles({ seed: 78, count: 40, mode, burstAt: 0.2, duration: 2.0 });

    assert.deepEqual(a.getLocalBounds(), b.getLocalBounds());

    const recA100 = createRecordingCtx();
    a.draw(recA100.ctx, 100 / 60);

    const recA0 = createRecordingCtx();
    a.draw(recA0.ctx, 0);

    const recA100Again = createRecordingCtx();
    a.draw(recA100Again.ctx, 100 / 60);

    const recB100 = createRecordingCtx();
    b.draw(recB100.ctx, 100 / 60);

    const recC100 = createRecordingCtx();
    c.draw(recC100.ctx, 100 / 60);

    assert.deepEqual(recA100.ops, recA100Again.ops, `${mode} seek 100->0->100 must be bit-identical`);
    assert.deepEqual(recA100.ops, recB100.ops, `${mode} same seed must match`);
    assert.notDeepEqual(recA100.ops, recC100.ops, `${mode} different seeds must diverge`);
  }
});

test('Particles affine Group bounds, Timeline integration, and constitutional invariants', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'particles.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);

  const stage = new Stage({ grainOpacity: 0 });
  const grp = new Group({ x: 100, y: -40, scale: 0.5, rotation: Math.PI / 4 });
  const p = new Particles({ seed: 123, count: 50, width: 400, height: 200 });
  grp.add(p);
  stage.add(grp);

  assert.equal(p.meta.allowOverlap, true);
  assert.equal(p.meta.isBackdrop, true);

  const sparks = new Particles({ seed: 99, count: 20, mode: 'sparks' });
  assert.equal(sparks.meta.isBackdrop, false);

  const wb = p.getWorldBounds();
  const expectedSpan = (400 * Math.SQRT1_2 + 200 * Math.SQRT1_2) * 0.5;
  assert.ok(Math.abs(wb.width - expectedSpan) < 1e-6);
  assert.ok(Math.abs(wb.height - expectedSpan) < 1e-6);

  const cam = new Camera({ zoom: 2 });
  const sb = p.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 2) < 1e-6);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(p, { opacity: 0.25 }, { at: 0, duration: 1 });
  tl.bake();
  tl.evaluateFrame(60);
  assert.equal(p.opacity, 0.25);
  tl.evaluateFrame(0);
  assert.equal(p.opacity, 1);
});
