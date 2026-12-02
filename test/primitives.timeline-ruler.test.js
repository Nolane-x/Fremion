import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { TimelineRuler } from '../src/primitives/timeline-ruler.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'middle',
    globalAlpha: 1,
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    letterSpacing: '0px',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    fill() { ops.push(['fill', this.fillStyle]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle]); },
  };
  return { ctx, ops };
}

test('TimelineRuler standalone HUD bounds sit inside [0, 948, 1920, 132] with parallax = 0', () => {
  const ruler = new TimelineRuler({
    chapters: [
      { title: 'Nghịch lý 0/0', time: 0 },
      { title: 'Cát tuyến hội tụ', time: 3 },
    ],
    durationSec: 6,
  });

  assert.equal(ruler.parallax, 0);
  assert.equal(ruler.height, LAYOUT.rulerHeight);
  assert.equal(ruler.y, 474);
  assert.equal('currentTime' in ruler, true);
  assert.equal(ruler.currentTime, null);

  const cam = new Camera({ x: 300, y: -200, zoom: 2.5 });
  const sb = ruler.getScreenBounds(cam, 1920, 1080, 0);
  assert.deepEqual(sb, { x: 0, y: 948, width: 1920, height: 132 });
});

test('TimelineRuler resolves currentTime / t / timeline.cursor, NFC vi-VN uppercase era labels, and #EAB308 playhead', () => {
  const tl = new Timeline({ fps: 60, duration: 8 });
  const nfdTitle = 'Chươ\u0300ng 1: Giơ\u0301i ha\u0323n';
  const ruler = new TimelineRuler({
    timeline: tl,
    duration: 8,
    chapters: [
      { title: nfdTitle, time: 0 },
      { title: 'Định lý cơ bản', time: 4 },
    ],
  });
  assert.equal(ruler.duration, 8);

  // When currentTime is null, t passed by Stage.renderFrame(ctx, t) drives playhead & active chapter
  const recT1 = createRecordingCtx();
  ruler.draw(recT1.ctx, 2.0);
  const eraT1 = recT1.ops.find((op) => op[0] === 'fillText' && !op[1].includes('/'));
  assert.equal(eraT1[1], nfdTitle.normalize('NFC').toLocaleUpperCase('vi-VN').normalize('NFC'));

  const recT5 = createRecordingCtx();
  ruler.draw(recT5.ctx, 5.0);
  const eraT5 = recT5.ops.find((op) => op[0] === 'fillText' && !op[1].includes('/'));
  assert.equal(eraT5[1], 'ĐỊNH LÝ CƠ BẢN');

  // Playhead #EAB308 dot moved forward between t=2 and t=5
  const dotIdx1 = recT1.ops.findIndex((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber);
  const dotIdx5 = recT5.ops.findIndex((op) => op[0] === 'fill' && op[1] === PALETTE.accentAmber);
  assert.ok(dotIdx1 > 0 && dotIdx5 > 0);
  const arc1 = recT1.ops[dotIdx1 - 1];
  const arc5 = recT5.ops[dotIdx5 - 1];
  assert.equal(arc1[0], 'arc');
  assert.ok(arc5[1] > arc1[1], 'Playhead x must advance as t increases');

  // Explicit currentTime overrides t
  ruler.currentTime = 1.0;
  const recOverride = createRecordingCtx();
  ruler.draw(recOverride.ctx, 7.0);
  const tcOverride = recOverride.ops.find((op) => op[0] === 'fillText' && op[1].includes('/'));
  assert.equal(tcOverride[1], '00:01.0 / 00:08.0');

  // Fallback to timeline.cursor when both currentTime is null and t is undefined
  ruler.currentTime = null;
  tl.cursor = 4.0;
  const recCursor = createRecordingCtx();
  ruler.draw(recCursor.ctx);
  const tcCursor = recCursor.ops.find((op) => op[0] === 'fillText' && op[1].includes('/'));
  assert.equal(tcCursor[1], '00:04.0 / 00:08.0');
});

test('TimelineRuler keeps visible strokes inside safe horizontal margins [-840, +840] and passes invariants', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'timeline-ruler.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);

  const stage = new Stage({ grainOpacity: 0 });
  const ruler = new TimelineRuler({ durationSec: 4, chapters: [] });
  stage.addHud(ruler);
  const { ctx, ops } = createRecordingCtx();
  ruler.draw(ctx, 2.0);

  for (const op of ops) {
    if (op[0] === 'moveTo' || op[0] === 'lineTo' || op[0] === 'arc') {
      assert.ok(op[1] >= -840 && op[1] <= 840, `Stroke/arc x=${op[1]} escaped safe horizontal margin`);
    }
  }
});
