import test from 'node:test';
import assert from 'node:assert/strict';

import { PALETTE } from '../src/core/palette.js';
import {
  CODE_THEMES,
  CodeBlock,
  wcagContrastRatio,
  minAlphaForContrast,
} from '../src/primitives/code-block.js';

function createRecordingCtx() {
  const calls = [];
  const stateStack = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '24px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() {
      stateStack.push({ globalAlpha: this.globalAlpha });
      calls.push({ op: 'save' });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) this.globalAlpha = prev.globalAlpha;
      calls.push({ op: 'restore' });
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    rect() {},
    roundRect() {},
    clip() {},
    fill() { calls.push({ op: 'fill', fillStyle: this.fillStyle, alpha: this.globalAlpha }); },
    stroke() { calls.push({ op: 'stroke', strokeStyle: this.strokeStyle, alpha: this.globalAlpha }); },
    fillRect(x, y, w, h) {
      calls.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, alpha: this.globalAlpha });
    },
    strokeRect() {},
    fillText(text, x, y) {
      calls.push({
        op: 'fillText',
        text,
        x,
        y,
        fillStyle: this.fillStyle,
        font: this.font,
        textAlign: this.textAlign,
        alpha: this.globalAlpha,
      });
    },
    measureText(str) {
      return { width: String(str).length * 14.4 };
    },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform() {},
  };
  return { ctx, calls };
}

test('CODE_THEMES obsidianEditorial and obsidianAmber meet WCAG >= 4.5:1 on comments and line numbers', () => {
  for (const theme of [CODE_THEMES.obsidianEditorial, CODE_THEMES.obsidianAmber]) {
    assert.equal(theme.comment, PALETTE.inkMuted);
    assert.equal(theme.lineNumberColor, PALETTE.inkMuted);
    const commentCr = wcagContrastRatio(theme.comment, theme.bgColor, 1);
    const numCr = wcagContrastRatio(theme.lineNumberColor, theme.bgColor, 1);
    assert.ok(commentCr >= 4.5, `${theme.name} comment contrast must be >= 4.5, got ${commentCr}`);
    assert.ok(numCr >= 4.5, `${theme.name} lineNumber contrast must be >= 4.5, got ${numCr}`);
  }
});

test('CodeBlock clamps unfocused line alpha to meet >= 4.5:1 WCAG contrast while staying < 1.0 and supports opt-out', () => {
  const cb = new CodeBlock({
    code: '// Ghi chú đầu dòng\nconst x = 1;\nreturn x;',
    language: 'js',
    focusLines: [2],
    dimOpacity: 0.28,
  });

  const rec = createRecordingCtx();
  cb.draw(rec.ctx);

  const textCalls = rec.calls.filter((c) => c.op === 'fillText');
  const line1Num = textCalls.find((c) => c.text === '1');
  const line2Num = textCalls.find((c) => c.text === '2');
  const commentCall = textCalls.find((c) => c.text.includes('Ghi chú'));
  const returnKw = textCalls.find((c) => c.text === 'return');

  assert.ok(line1Num && line2Num && commentCall && returnKw);
  assert.equal(line2Num.alpha, 1);
  assert.ok(line1Num.alpha < 1, `Unfocused line number alpha must be < 1, got ${line1Num.alpha}`);
  assert.ok(commentCall.alpha < 1, `Unfocused comment alpha must be < 1, got ${commentCall.alpha}`);
  assert.ok(returnKw.alpha < 1, `Unfocused keyword alpha must be < 1, got ${returnKw.alpha}`);

  const bg = cb.theme.bgColor;
  for (const call of [line1Num, commentCall, returnKw]) {
    const cr = wcagContrastRatio(call.fillStyle, bg, call.alpha);
    assert.ok(cr >= 4.49, `Unfocused "${call.text}" (${call.fillStyle} @ ${call.alpha}) contrast ${cr} < 4.5`);
  }

  // minAlphaForContrast directly computes expected threshold
  const floorMuted = minAlphaForContrast(PALETTE.inkMuted, PALETTE.bgElevated, 4.5);
  assert.ok(floorMuted > 0.7 && floorMuted < 0.8);

  // dimOpacity: 0 hides unfocused lines completely
  const cbHidden = new CodeBlock({
    code: '// hidden\nconst x = 1;',
    focusLines: [2],
    dimOpacity: 0,
  });
  const recHidden = createRecordingCtx();
  cbHidden.draw(recHidden.ctx);
  assert.equal(recHidden.calls.some((c) => c.op === 'fillText' && c.text.includes('hidden')), false);

  // enforceContrast: false opts out cleanly to raw dimOpacity
  const cbRaw = new CodeBlock({
    code: '// raw\nconst x = 1;',
    focusLines: [2],
    dimOpacity: 0.28,
    enforceContrast: false,
  });
  const recRaw = createRecordingCtx();
  cbRaw.draw(recRaw.ctx);
  const rawComment = recRaw.calls.find((c) => c.op === 'fillText' && c.text.includes('raw'));
  assert.ok(Math.abs(rawComment.alpha - 0.28) < 1e-9);
});

test('CodeBlock phased diff transitions [0, 0.45] -> [0.45, 1.0] prevent line collision and preserve simultaneous opt-in', () => {
  assert.throws(() => new CodeBlock({ code: 'a', diffMode: 'merge' }), RangeError);

  const codeA = [
    'const a = 1;',
    'const oldLine = 2;',
    'return a + oldLine;',
  ].join('\n');
  const codeB = [
    'const a = 1;',
    'const newLine = 3;',
    'const extra = 4;',
    'return a + newLine + extra;',
  ].join('\n');

  const cb = new CodeBlock({
    code: codeA,
    nextCode: codeB,
    language: 'js',
    fontSize: 24,
  });
  assert.equal(cb.diffMode, 'phased');

  // Phase 1 (p = 0.25): deleted lines slide left & fade out; inserted lines absent; equal lines stay at oldIndex
  cb.diffProgress = 0.25;
  const r25 = createRecordingCtx();
  cb.draw(r25.ctx);
  assert.ok(r25.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral));
  assert.equal(r25.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal), false);
  assert.ok(r25.calls.some((c) => c.op === 'fillText' && c.text.includes('oldLine')));
  assert.equal(r25.calls.some((c) => c.op === 'fillText' && c.text.includes('newLine')), false);

  // Boundary p = 0.45: Phase 1 complete, delete faded to 0, insert still absent
  cb.diffProgress = 0.45;
  const r45 = createRecordingCtx();
  cb.draw(r45.ctx);
  assert.equal(r45.calls.some((c) => c.op === 'fillText' && c.text.includes('oldLine')), false);
  assert.equal(r45.calls.some((c) => c.op === 'fillText' && c.text.includes('newLine')), false);

  // Midpoint p = 0.5: zero delete/insert overlap; equal lines begin gliding
  cb.diffProgress = 0.5;
  const r50 = createRecordingCtx();
  cb.draw(r50.ctx);
  assert.equal(r50.calls.some((c) => c.op === 'fillText' && c.text.includes('oldLine')), false);
  assert.ok(r50.calls.some((c) => c.op === 'fillText' && c.text.includes('newLine')));
  assert.equal(r50.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral), false);
  assert.ok(r50.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal));

  // Phase 2 (p = 0.75): insert bars active, zero delete bars, and newLine/extra at distinct y coordinates
  cb.diffProgress = 0.75;
  const r75 = createRecordingCtx();
  cb.draw(r75.ctx);
  const yNew = r75.calls.find((c) => c.op === 'fillText' && c.text.includes('newLine')).y;
  const yExtra = r75.calls.find((c) => c.op === 'fillText' && c.text.includes('extra')).y;
  assert.ok(yExtra > yNew + 10);
  assert.equal(r75.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentCoral), false);
  assert.ok(r75.calls.some((c) => c.op === 'fillRect' && c.fillStyle === PALETTE.accentTeal));

  // Explicit simultaneous mode renders both delete & insert at p = 0.5
  const cbSim = new CodeBlock({
    code: codeA,
    nextCode: codeB,
    diffMode: 'simultaneous',
    diffProgress: 0.5,
  });
  const rSim = createRecordingCtx();
  cbSim.draw(rSim.ctx);
  assert.ok(rSim.calls.some((c) => c.op === 'fillText' && c.text.includes('oldLine')));
  assert.ok(rSim.calls.some((c) => c.op === 'fillText' && c.text.includes('newLine')));
});
