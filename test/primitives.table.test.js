import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Table } from '../src/primitives/table.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE } from '../src/core/palette.js';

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
    letterSpacing: '0px',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha, this.letterSpacing]); },
  };
  return { ctx, ops };
}

test('Table normalizes Vietnamese NFD to NFC, enforces vi-VN uppercase header tracking, and rejects Georgia', () => {
  const nfdHeader = 'Bươ\u0301c đi\u0323nh ly\u0301';
  const nfdCell = 'Đa\u0323o ha\u0300m ha\u0300m sô\u0301';
  const table = new Table({
    headers: [nfdHeader, 'Biểu thức'],
    rows: [['1', nfdCell], ['2', "f'(x) = 2x"]],
    fontFamily: 'Georgia, "Be Vietnam Pro"',
    headerTracking: 0.2,
  });

  assert.equal(table.headers[0], nfdHeader.normalize('NFC'));
  assert.equal(table.rows[0][1], nfdCell.normalize('NFC'));
  assert.equal(/Georgia/i.test(table.cellFontFamily), false);
  assert.equal(/Georgia/i.test(table.headerFontFamily), false);

  const lb = table.getLocalBounds();
  assert.ok(lb.width > 180 && lb.height > 100);
  assert.ok(Math.abs(lb.x + lb.width * 0.5) < 1e-9);
  assert.ok(Math.abs(lb.y + lb.height * 0.5) < 1e-9);

  const { ctx, ops } = createRecordingCtx();
  table.draw(ctx);

  const texts = ops.filter((op) => op[0] === 'fillText');
  assert.equal(texts[0][1], nfdHeader.normalize('NFC').toLocaleUpperCase('vi-VN').normalize('NFC'));
  assert.ok(texts[0][7] !== '0px', 'Expected non-zero header letterSpacing tracking');
  assert.ok(texts.some((t) => t[1] === nfdCell.normalize('NFC')));

  const rules = ops.filter((op) => (op[0] === 'strokeRect' || op[0] === 'stroke') && op[op[0] === 'strokeRect' ? 5 : 1] === PALETTE.inkFaint);
  assert.ok(rules.length >= 1, 'Expected 1px obsidian rule strokes');
});

test('Table supports cell highlight hooks, row stagger, and empty rows/headers', () => {
  const table = new Table({
    headers: ['n', 'x_n'],
    rows: [['0', '1.0'], ['1', '0.5'], ['2', '0.25']],
    highlightCells: { '1,1': PALETTE.accentAmber },
    revealProgress: 0.5,
    rowStagger: 0.2,
  });
  table.highlightCell(2, 0, { color: PALETTE.accentSlate });

  // Staggered row opacities decrease monotonically
  const a0 = table.getRowOpacity(0, 3);
  const a1 = table.getRowOpacity(1, 3);
  const a2 = table.getRowOpacity(2, 3);
  assert.ok(a0 >= a1 && a1 >= a2);
  assert.ok(a0 > a2);

  table.revealProgress = 1;
  const { ctx, ops } = createRecordingCtx();
  table.draw(ctx);
  assert.ok(ops.some((op) => op[0] === 'strokeRect' && op[5] === PALETTE.accentAmber));
  assert.ok(ops.some((op) => op[0] === 'strokeRect' && op[5] === PALETTE.accentSlate));

  // Empty rows only
  const headerOnly = new Table({ headers: ['A', 'B'], rows: [] });
  const hb = headerOnly.getLocalBounds();
  assert.ok(hb.width > 0 && hb.height === headerOnly.headerHeight);
  const recH = createRecordingCtx();
  headerOnly.draw(recH.ctx);
  assert.equal(recH.ops.filter((op) => op[0] === 'fillText').length, 2);

  // Empty headers & empty rows
  const totallyEmpty = new Table({ headers: [], rows: [] });
  assert.deepEqual(totallyEmpty.getLocalBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const recE = createRecordingCtx();
  totallyEmpty.draw(recE.ctx);
  assert.equal(recE.ops.length, 0);
});

test('Table affine Group bounds, Timeline seek invariance, and constitutional checks', async () => {
  const src = await fs.readFile(path.join(ROOT, 'src', 'primitives', 'table.js'), 'utf8');
  assert.equal(/Math\.random\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/Georgia/i.test(src), false);

  const stage = new Stage({ grainOpacity: 0 });
  const grp = new Group({ x: 80, y: 40, scaleX: 1.5, scaleY: 2, rotation: Math.PI / 2 });
  const table = new Table({
    headers: ['X', 'Y'],
    rows: [['1', '2']],
    revealProgress: 0,
  });
  grp.add(table);
  stage.add(grp);

  const lb = table.getLocalBounds();
  const wb = table.getWorldBounds();
  assert.ok(Math.abs(wb.width - lb.height * 2) < 1e-6);
  assert.ok(Math.abs(wb.height - lb.width * 1.5) < 1e-6);

  const cam = new Camera({ zoom: 1.2 });
  const sb = table.getScreenBounds(cam, 1920, 1080, 0);
  assert.ok(Math.abs(sb.width - wb.width * 1.2) < 1e-6);

  const tl = new Timeline({ fps: 60 });
  tl.registerRoot(stage.root);
  tl.to(table, { revealProgress: 1 }, { at: 0, duration: 1 });
  tl.bake();

  tl.evaluateFrame(30);
  const p30 = table.revealProgress;
  const recA = createRecordingCtx();
  table.draw(recA.ctx);

  tl.evaluateFrame(0);
  assert.equal(table.revealProgress, 0);
  tl.evaluateFrame(30);
  assert.equal(table.revealProgress, p30);
  const recB = createRecordingCtx();
  table.draw(recB.ctx);
  assert.deepEqual(recA.ops, recB.ops);
});
