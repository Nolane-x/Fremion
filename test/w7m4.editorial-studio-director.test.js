/**
 * W7-M4 / ADR-029 Verification Suite:
 * 1. TextNode Inline Rich-Text Spans (parseRichTextSpans, structured spans, NFC wrapping, reveals,
 *    bounds, initial-state reset, baseAlpha, VisualAuditor accent-budget/contrast, Headless Chrome CDP).
 * 2. Non-Rectangular Node.clipShape (circle, roundedRect, polygon — Canvas2D, validation,
 *    initial-state reset, and real Headless Chrome CDP #fm-math-layer CSS clip-path).
 * 3. Browser & Desktop Studio v5 Creator Loop (Scene Switcher, In-App Render Thumbnail + MP4 Cancel
 *    & 409 lock + zero orphans, Full 4-Auditor QA, Bounded Undo/Redo Ctrl+Z/Ctrl+Y, security guards,
 *    and real Headless Chrome CDP DOM flow with 0 console errors).
 * 4. AI Director v4 (core/layout.js, PhysicsWorld2D, 60fps StickCharacterRig + PoseActionLibrary,
 *    GeoMap2D v2 Vietnam insets & global projections, TextNode richText: true) passing VisualAuditor + AssetAuditor.
 * 5. Excalidraw SimWorld (PhysicsWorld2D) + Rich-Text Round-Trip preservation.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  PALETTE,
  Node,
  Group,
  Stage,
  Camera,
  Timeline,
  Composition,
  RenderGate,
  normalizeClipShape,
  TextNode,
  parseRichTextSpans,
  MathExpr,
  PhysicsWorld2D,
  StickCharacterRig,
  auditSceneGeometry,
  runVisualAudit,
  auditAssets,
  DirectorPipeline,
  DirectorValidationError,
  directorV4SceneModule,
  sceneToExcalidraw,
  excalidrawToSceneSpec,
  generateSceneModule,
} from '../src/index.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WAVE1_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');
const WAVE6_SCENE = path.join(REPO_ROOT, 'scenes', 'wave6-character-showcase', 'scene.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createRecordingCtx() {
  const ops = [];
  const stack = [];
  const ctx = {
    fillStyle: '#FFFFFF',
    strokeStyle: '#FFFFFF',
    lineWidth: 1,
    globalAlpha: 1,
    font: '24px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        font: this.font,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
      });
      ops.push(['save']);
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(this, prev);
      ops.push(['restore']);
    },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    roundRect(x, y, w, h, r) { ops.push(['roundRect', x, y, w, h, r]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    arcTo(x1, y1, x2, y2, r) { ops.push(['arcTo', x1, y1, x2, y2, r]); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    clip() { ops.push(['clip']); },
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    fillText(text, x, y) {
      ops.push(['fillText', text, x, y, this.font, this.fillStyle, this.globalAlpha]);
    },
    measureText(text) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? Number(m[1]) : 24;
      return { width: String(text).length * px * 0.56 };
    },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
  };
  return { ctx, ops };
}

function httpRequestRaw({ host, port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function readPngDimensions(buf) {
  assert.ok(Buffer.isBuffer(buf) && buf.length >= 24, 'Buffer too small to be a PNG');
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(buf.subarray(0, 8).equals(sig), true, 'Invalid PNG signature');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function importTempModule(source, prefix = 'w7m4') {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `fremion-${prefix}-`));
  const filePath = path.join(tmpDir, 'scene.mjs');
  await fs.writeFile(filePath, source, 'utf8');
  const mod = await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
  return {
    mod,
    filePath,
    cleanup: () => fs.rm(tmpDir, { recursive: true, force: true }),
  };
}

function openSseCollector(url) {
  const events = [];
  const ac = new AbortController();
  let closed = false;

  const ready = (async () => {
    const res = await fetch(url, {
      headers: { Accept: 'text/event-stream' },
      signal: ac.signal,
    });
    if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let curEvent = 'message';
    let curData = [];

    (async () => {
      try {
        while (!closed) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (line === '') {
              if (curData.length > 0) {
                const raw = curData.join('\n');
                let parsed = raw;
                try { parsed = JSON.parse(raw); } catch { /* raw */ }
                events.push({ event: curEvent, data: parsed });
              }
              curEvent = 'message';
              curData = [];
            } else if (line.startsWith('event:')) {
              curEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              curData.push(line.slice(5).trim());
            }
          }
        }
      } catch {
        // aborted on close
      }
    })();
  })();

  return {
    ready,
    events,
    async waitFor(predicate, timeoutMs = 15000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = events.find(predicate);
        if (hit) return hit;
        await sleep(50);
      }
      throw new Error(`Timed out waiting for SSE event; captured=${JSON.stringify(events.map((e) => e.event))}`);
    },
    close() {
      closed = true;
      ac.abort();
    },
  };
}

describe('W7-M4 Part 1 — TextNode Inline Rich-Text Spans & VisualAuditor', () => {
  it('parses inline markup (**bold**, *italic*, ==amber==, ~slate~, `mono`, escapes) with NFC Vietnamese & plain-text backwards compatibility', () => {
    const nfdInput = `${'Việt '.normalize('NFD')}**Nam** *${'tinh tế'.normalize('NFD')}* ==${'hoàng sa'.normalize('NFD')}== ~${'phụ chú'.normalize('NFD')}~ \`E=mc^2\` \\*lit\\*`;
    const spans = parseRichTextSpans(nfdInput);
    assert.ok(Array.isArray(spans) && spans.length >= 6);

    const joined = spans.map((s) => s.text).join('');
    assert.equal(joined, joined.normalize('NFC'), 'All parsed spans must be NFC normalized');
    assert.ok(joined.includes('Việt '));
    assert.ok(joined.includes('*lit*'), 'Escaped delimiters should remain literal');

    const boldSpan = spans.find((s) => s.text === 'Nam');
    assert.equal(boldSpan?.weight, 700);
    const italicSpan = spans.find((s) => s.text.includes('tinh tế'));
    assert.equal(italicSpan?.italic, true);
    const amberSpan = spans.find((s) => s.text.includes('hoàng sa'));
    assert.equal(amberSpan?.color, PALETTE.accentAmber);
    const slateSpan = spans.find((s) => s.text.includes('phụ chú'));
    assert.equal(slateSpan?.color, PALETTE.accentSlate);
    const monoSpan = spans.find((s) => s.text === 'E=mc^2');
    assert.equal(monoSpan?.fontFamily, 'mono');

    // Edge cases: empty `****`, `***bold italic***`, unclosed `**` before `*italic*`
    assert.deepEqual(parseRichTextSpans('****'), [{ text: '****' }]);
    assert.deepEqual(parseRichTextSpans('***đậm nghiêng***'), [{ text: 'đậm nghiêng'.normalize('NFC'), weight: 700, italic: true }]);
    const unclosedMixed = parseRichTextSpans('**chưa đóng *nghiêng*');
    assert.equal(unclosedMixed[0]?.text, '**chưa đóng '.normalize('NFC'));
    assert.equal(unclosedMixed[1]?.italic, true);
    assert.equal(unclosedMixed[1]?.text, 'nghiêng'.normalize('NFC'));

    // Plain-text TextNode MUST NOT parse inline delimiters when richText is omitted/false
    const plain = new TextNode({ text: '**giữ nguyên** ==không đổi==', fontSize: 28 });
    assert.equal(plain.richText, false);
    assert.equal(plain.spans, null);
    assert.equal(plain.getResolvedSpans(), null);
    const { ctx, ops } = createRecordingCtx();
    plain.draw(ctx);
    const drawn = ops.filter((o) => o[0] === 'fillText').map((o) => o[1]).join('');
    assert.equal(drawn, '**giữ nguyên** ==không đổi==');
  });

  it('wraps styled spans across maxWidth, preserves wordReveal/charReveal, exact bounds, baseAlpha, and resetToInitialState', () => {
    const node = new TextNode({
      id: 'rich_demo',
      spans: [
        { text: 'Định luật '.normalize('NFD'), weight: 700, color: PALETTE.inkPure },
        { text: 'bảo toàn '.normalize('NFD'), color: PALETTE.accentAmber, underline: true, bg: 'rgba(234, 179, 8, 0.16)' },
        { text: 'động lượng '.normalize('NFD'), italic: true, color: PALETTE.ink },
        { text: 'p = mv', fontFamily: 'mono', color: PALETTE.accentSlate },
      ],
      maxWidth: 260,
      fontSize: 28,
      align: 'center',
      verticalAlign: 'middle',
      opacity: 0.25,
    });

    const resolved = node.getResolvedSpans();
    assert.equal(resolved.length, 4);
    assert.equal(resolved[0].text, resolved[0].text.normalize('NFC'));

    // Bounds must be multi-line and bounded by maxWidth
    const bounds = node.getLocalBounds();
    assert.ok(bounds.width > 0 && bounds.width <= 320, `Unexpected wrapped width: ${bounds.width}`);
    assert.ok(bounds.height >= 28 * 1.3 * 1.5, `Expected multi-line wrapped height, got ${bounds.height}`);

    // Draw with baseAlpha = 0.25 and verify all alpha uses respect <= 0.25
    const rec = createRecordingCtx();
    rec.ctx.globalAlpha = 0.25;
    node.draw(rec.ctx);
    const fillTextOps = rec.ops.filter((o) => o[0] === 'fillText');
    const bgFillOps = rec.ops.filter((o) => o[0] === 'fillRect' || o[0] === 'fill');
    const underlineOps = rec.ops.filter((o) => o[0] === 'stroke');
    assert.ok(fillTextOps.length >= 4, 'Expected styled spans drawn via fillText');
    assert.ok(bgFillOps.length >= 1, 'Expected bg pill draw call');
    assert.ok(underlineOps.length >= 1, 'Expected underline stroke call');
    for (const op of fillTextOps) {
      assert.ok(op[6] <= 0.250001, `fillText globalAlpha ${op[6]} exceeded baseAlpha 0.25`);
    }
    for (const op of underlineOps) {
      assert.ok(op[3] <= 0.250001, `underline globalAlpha ${op[3]} exceeded baseAlpha 0.25`);
    }

    // wordReveal & charReveal (normalized [0, 1] fractions matching plain-text TextNode contract)
    const wordSeg = new Intl.Segmenter('vi', { granularity: 'word' });
    const fullText = node.getResolvedSpans().map((s) => s.text).join('');
    const totalWords = [...wordSeg.segment(fullText)].filter((s) => s.isWordLike).length;
    node.wordReveal = 2 / totalWords;
    const recWord = createRecordingCtx();
    node.draw(recWord.ctx);
    const wordText = recWord.ops.filter((o) => o[0] === 'fillText').map((o) => o[1]).join('').trim();
    assert.equal(wordText.split(/\s+/).length, 2, `Expected 2 words revealed, got "${wordText}"`);

    node.wordReveal = null;
    const seg = new Intl.Segmenter('vi', { granularity: 'grapheme' });
    const recChar = createRecordingCtx();
    const totalLayoutGraphemes = node._ensureLayout(recChar.ctx).totalGraphemes;
    node.charReveal = 4 / totalLayoutGraphemes;
    node.draw(recChar.ctx);
    const charText = recChar.ops.filter((o) => o[0] === 'fillText').map((o) => o[1]).join('');
    assert.equal([...seg.segment(charText)].length, 4, `Expected 4 graphemes revealed, got "${charText}"`);

    // captureInitialState / resetToInitialState deep clone
    node.charReveal = null;
    node.captureInitialState();
    node.spans[0].text = 'MUTATED';
    node.spans.push({ text: 'EXTRA', color: PALETTE.accentRed });
    node.resetToInitialState();
    assert.equal(node.spans.length, 4);
    assert.equal(node.spans[0].text.normalize('NFC'), 'Định luật ');
  });

  it('VisualAuditor accounts for styled spans[].color and spans[].bg in accent-budget and WCAG contrast checks', () => {
    const stageBudget = new Stage();
    stageBudget.add(new TextNode({
      id: 'three_accent_spans',
      x: 0,
      y: 0,
      fontSize: 30,
      spans: [
        { text: 'Amber ', color: PALETTE.accentAmber },
        { text: 'Slate ', color: PALETTE.accentSlate },
        { text: 'Coral', color: PALETTE.accentCoral },
      ],
    }));
    const tlBudget = new Timeline({ fps: 60, duration: 2 });
    const budgetAudit = auditSceneGeometry(stageBudget, tlBudget, [0], { camera: new Camera(), hasTimelineRuler: false });
    const budgetErr = budgetAudit.violations.find((v) => v.rule === 'accent-budget');
    assert.ok(budgetErr, 'Expected accent-budget violation for 3 chromatic span colors');

    const stageContrast = new Stage();
    stageContrast.add(new TextNode({
      id: 'low_contrast_span',
      x: 0,
      y: 0,
      fontSize: 30,
      spans: [
        { text: 'Bright ', color: PALETTE.inkPure },
        { text: 'Unreadable', color: '#18181B' },
      ],
    }));
    const tlContrast = new Timeline({ fps: 60, duration: 2 });
    const contrastAudit = auditSceneGeometry(stageContrast, tlContrast, [0], { camera: new Camera(), hasTimelineRuler: false });
    const contrastErr = contrastAudit.violations.find((v) => v.rule === 'contrast');
    assert.ok(contrastErr, 'Expected contrast violation for dark span #18181B on #060608');
  });
});

describe('W7-M4 Part 2 — Non-Rectangular Node.clipShape (Canvas2D + Validation + Chrome CDP #fm-math-layer)', () => {
  it('validates clipShape loudly, preserves captureInitialState/resetToInitialState, and emits Canvas2D clip paths', () => {
    assert.throws(() => normalizeClipShape({ type: 'star', r: 10 }), RangeError);
    assert.throws(() => normalizeClipShape({ type: 'circle', cx: 0, cy: 0, r: -5 }), RangeError);
    assert.throws(() => normalizeClipShape({ type: 'circle', cx: NaN, cy: 0, r: 20 }), RangeError);
    assert.throws(() => normalizeClipShape({ type: 'roundedRect', x: 0, y: 0, width: -10, height: 20, radius: 4 }), RangeError);
    assert.throws(() => normalizeClipShape({ type: 'roundedRect', x: 0, y: 0, width: 20, height: 20, radius: -1 }), RangeError);
    assert.throws(() => normalizeClipShape({ type: 'polygon', points: [[0, 0], [10, 0]] }), RangeError);
    assert.throws(() => normalizeClipShape('invalid'), TypeError);

    const n = new Node({
      id: 'poly_node',
      clipShape: { type: 'polygon', points: [[0, -50], [50, 0], [0, 50], [-50, 0]] },
    });
    n.captureInitialState();
    n.clipShape.points[0][1] = -999;
    n.resetToInitialState();
    assert.equal(n.clipShape.points[0][1], -50);

    // Canvas2D clip emission for circle, roundedRect, polygon
    const shapes = [
      { shape: { type: 'circle', cx: 0, cy: 0, r: 45 }, expectedOp: 'arc' },
      { shape: { type: 'roundedRect', x: -40, y: -25, width: 80, height: 50, radius: 10 }, expectedOp: 'roundRect' },
      { shape: { type: 'polygon', points: [[-30, -30], [30, -30], [0, 30]] }, expectedOp: 'lineTo' },
    ];
    for (const { shape, expectedOp } of shapes) {
      const box = new TextNode({ text: 'Clip', clipShape: shape });
      const { ctx, ops } = createRecordingCtx();
      box.render(ctx);
      assert.ok(ops.some((o) => o[0] === 'clip'), `Expected ctx.clip() for ${shape.type}`);
      const hasGeomOp = ops.some((o) => o[0] === expectedOp || (expectedOp === 'roundRect' && o[0] === 'arcTo'));
      assert.ok(hasGeomOp, `Expected ${expectedOp} path op for ${shape.type}`);
    }

    // Concave polygon clipShape combined with containing clipRect must preserve all 6 concave vertices in Stage._syncMathLayer
    const fakeEl = { offsetWidth: 200, offsetHeight: 100, style: {}, dataset: {}, parentNode: null };
    const stConcave = new Stage();
    const mathConcave = new MathExpr({
      id: 'm_concave_clip',
      latex: 'x',
      x: 0,
      y: 0,
      clipRect: { x: -100, y: -50, width: 200, height: 100 },
      clipShape: { type: 'polygon', points: [[-80, -40], [80, -40], [80, -10], [-20, -10], [-20, 40], [-80, 40]] },
    });
    mathConcave.getDomElement = () => fakeEl;
    stConcave.add(mathConcave);
    stConcave.mathLayer = { appendChild() {}, style: {} };
    stConcave._syncMathLayer(0);
    const polyPts = (fakeEl.style.clipPath.match(/px\s+-?[\d.]+px/g) || []).length;
    assert.equal(polyPts, 6, `Expected 6 concave polygon vertices preserved under clipRect, got "${fakeEl.style.clipPath}"`);
  });

  it('renders TextNode rich-text pixels and synchronizes Node.clipShape CSS clip-path onto #fm-math-layer in real Headless Chrome CDP', async () => {
    const tempSceneCode = `
import {
  PALETTE,
  Group,
  TextNode,
  MathExpr,
} from '../../src/index.js';

export const id = 'w7m4-cdp-richtext-clipshape';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export const background = PALETTE.bg;

export function setup({ stage, renderGate }) {
  const rich = new TextNode({
    id: 'cdp_rich_text',
    text: '==Việt Nam== **tinh tế** ~chú thích~ \`E=mc^2\`',
    richText: true,
    x: 0,
    y: -260,
    fontSize: 44,
    maxWidth: 1100,
    align: 'center',
    verticalAlign: 'middle',
    renderGate,
  });
  stage.add(rich);

  const mathCircle = new MathExpr({
    id: 'math_clip_circle',
    latex: 'E = mc^2',
    x: -420,
    y: 40,
    fontSize: 44,
    color: PALETTE.inkPure,
    clipShape: { type: 'circle', cx: 0, cy: 0, r: 72 },
    renderGate,
  });
  stage.add(mathCircle);

  const mathRound = new MathExpr({
    id: 'math_clip_round',
    latex: 'a^2 + b^2 = c^2',
    x: 0,
    y: 40,
    fontSize: 44,
    color: PALETTE.inkPure,
    clipShape: { type: 'roundedRect', x: -120, y: -42, width: 240, height: 84, radius: 16 },
    renderGate,
  });
  stage.add(mathRound);

  const polyGroup = new Group({
    id: 'math_clip_poly_grp',
    x: 440,
    y: 40,
    clipShape: { type: 'polygon', points: [[0, -70], [120, 0], [0, 70], [-120, 0]] },
  });
  const mathPoly = new MathExpr({
    id: 'math_clip_poly',
    latex: '\\\\int_0^1 x^2\\\\,dx',
    x: 0,
    y: 0,
    fontSize: 40,
    color: PALETTE.inkPure,
    renderGate,
  });
  polyGroup.add(mathPoly);
  stage.add(polyGroup);
}
`;
    await fs.mkdir(path.join(REPO_ROOT, 'renders'), { recursive: true });
    const tmpDir = await fs.mkdtemp(path.join(REPO_ROOT, 'renders', '.w7m4-cdp-'));
    const sceneFile = path.join(tmpDir, 'scene.js');
    await fs.writeFile(sceneFile, tempSceneCode, 'utf8');

    const studio = await startStudioServer(sceneFile, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        // Wait until Studio finishes loading and mounts #fm-math-layer children
        const evalRes = await (async () => {
          for (let i = 0; i < 60; i++) {
            const val = await cdp.evaluate(() => {
              const layer = document.getElementById('fm-math-layer');
              const canvas = document.getElementById('fm-stage');
              if (!layer || !canvas || layer.children.length < 3) return null;
              const clips = {};
              for (const el of layer.children) {
                const id = el.dataset?.nodeId || el.getAttribute('data-node-id') || '';
                clips[id] = {
                  inlineClip: el.style.clipPath || '',
                  computedClip: getComputedStyle(el).clipPath || '',
                };
              }
              const ctx = canvas.getContext('2d');
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
              let amberPixels = 0;
              let brightPixels = 0;
              for (let p = 0; p < img.length; p += 16) {
                const r = img[p], g = img[p + 1], b = img[p + 2];
                if (r > 180 && g > 130 && b < 70) amberPixels++;
                if (r > 200 && g > 200 && b > 200) brightPixels++;
              }
              return { clips, amberPixels, brightPixels };
            });
            if (val) return val;
            await sleep(150);
          }
          return null;
        })();

        const consoleErrs = (cdp.getConsoleEvents?.() ?? []).filter((e) => e.level === 'error' || e.type === 'error' || e.kind === 'exception');
        assert.ok(evalRes, 'Timed out waiting for Studio #fm-math-layer to mount 3 MathExpr nodes');
        assert.equal(consoleErrs.length, 0, `Unexpected console errors: ${JSON.stringify(consoleErrs)}`);

        // Rich-text pixels rendered (both amber ==Việt Nam== and bright **tinh tế**)
        assert.ok(evalRes.amberPixels > 20, `Expected amber rich-text pixels > 20, got ${evalRes.amberPixels}`);
        assert.ok(evalRes.brightPixels > 40, `Expected bright rich-text pixels > 40, got ${evalRes.brightPixels}`);

        // #fm-math-layer CSS clip-path checks
        const cCircle = evalRes.clips.math_clip_circle?.computedClip || evalRes.clips.math_clip_circle?.inlineClip || '';
        const cRound = evalRes.clips.math_clip_round?.computedClip || evalRes.clips.math_clip_round?.inlineClip || '';
        const cPoly = evalRes.clips.math_clip_poly?.computedClip || evalRes.clips.math_clip_poly?.inlineClip || '';

        assert.match(cCircle, /^circle\(/i, `Expected circle(...) CSS clip-path, got "${cCircle}"`);
        assert.match(cRound, /^inset\(.+round/i, `Expected inset(... round ...) CSS clip-path, got "${cRound}"`);
        assert.match(cPoly, /^polygon\(/i, `Expected polygon(...) CSS clip-path from ancestor Group, got "${cPoly}"`);
      }, { viewport: { width: 1280, height: 720 } });
    } finally {
      await studio.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('W7-M4 Part 3 — Browser & Desktop Studio v5 Creator Loop (Security, Render, Audit, Undo/Redo, Chrome CDP)', () => {
  it('enforces zero Date.now(), zero Math.random(), and zero Georgia across all src/studio/ui/* files', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const entries = await fs.readdir(uiDir);
    for (const file of entries) {
      if (!/\.(js|mjs|css|html)$/i.test(file)) continue;
      const content = await fs.readFile(path.join(uiDir, file), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(content), false, `Math.random found in src/studio/ui/${file}`);
      assert.equal(/\bDate\.now\s*\(/.test(content), false, `Date.now found in src/studio/ui/${file}`);
      assert.equal(/\bGeorgia\b/i.test(content), false, `Georgia font found in src/studio/ui/${file}`);
    }
  });

  it('guards /api/scenes, /api/scene/select, /api/render, /api/render/cancel, and /api/audit with CSRF, loopback Host, desktop token & path containment', async () => {
    const desktopToken = 'w7m4_desktop_secret_token_999';
    const studio = await startStudioServer(WAVE1_SCENE, {
      port: 0,
      watch: false,
      desktopMode: true,
      desktopToken,
    });
    const urlObj = new URL(studio.url);
    const thumbRel = `renders/.w7m4-thumb-test-${process.pid}.png`;
    const thumbAbs = path.join(REPO_ROOT, thumbRel);
    const cancelRel = `renders/.w7m4-cancel-test-${process.pid}.mp4`;
    const cancelAbs = path.join(REPO_ROOT, cancelRel);

    try {
      // 1. GET /api/scenes lists valid scenes under scenes/
      const scenesRes = await fetchJson(`${studio.url}/api/scenes`);
      assert.equal(scenesRes.status, 200);
      assert.ok(Array.isArray(scenesRes.json?.scenes) && scenesRes.json.scenes.length >= 2);
      assert.ok(scenesRes.json.scenes.some((s) => s.relPath === 'scenes/wave1-physics-math/scene.js'));
      assert.ok(scenesRes.json.scenes.some((s) => s.relPath === 'scenes/wave6-character-showcase/scene.js'));

      const validHeaders = {
        'Content-Type': 'application/json',
        Origin: studio.url,
        'X-Fremion-Token': studio.csrfToken,
        'X-Fremion-Desktop-Token': desktopToken,
      };

      // 2. Security rejections on POST /api/scene/select
      const noCsrf = await fetchJson(`${studio.url}/api/scene/select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Desktop-Token': desktopToken },
        body: JSON.stringify({ path: 'scenes/wave6-character-showcase/scene.js' }),
      });
      assert.equal(noCsrf.status, 403, 'Missing CSRF must be rejected with 403');

      const noDesktopTok = await fetchJson(`${studio.url}/api/scene/select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': studio.csrfToken },
        body: JSON.stringify({ path: 'scenes/wave6-character-showcase/scene.js' }),
      });
      assert.equal(noDesktopTok.status, 403, 'Missing desktop token in desktopMode must be rejected with 403');

      const badHost = await httpRequestRaw({
        host: '127.0.0.1',
        port: Number(urlObj.port),
        method: 'POST',
        reqPath: '/api/scene/select',
        headers: {
          ...validHeaders,
          Host: 'evil.example.com',
        },
        body: JSON.stringify({ path: 'scenes/wave6-character-showcase/scene.js' }),
      });
      assert.equal(badHost.status, 403, 'Non-loopback Host must be rejected with 403');

      const traversalSelect = await fetchJson(`${studio.url}/api/scene/select`, {
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify({ path: '../package.json' }),
      });
      assert.equal(traversalSelect.status, 403, 'Traversal outside scenes/ must be rejected with 403');

      // 3. Valid POST /api/scene/select bumps sceneEpoch & emits SSE scene-switched
      const sse = openSseCollector(`${studio.url}/api/events`);
      await sse.ready;
      try {
        const beforeScene = await fetchJson(`${studio.url}/api/scene`);
        const selectOk = await fetchJson(`${studio.url}/api/scene/select`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({ path: 'scenes/wave6-character-showcase/scene.js' }),
        });
        assert.equal(selectOk.status, 200);
        assert.equal(selectOk.json?.ok, true);
        assert.ok((selectOk.json?.sceneEpoch ?? 0) > (beforeScene.json?.sceneEpoch ?? 0));

        const switchedEvt = await sse.waitFor((e) => e.event === 'scene-switched', 5000);
        assert.equal(switchedEvt.data?.relPath, 'scenes/wave6-character-showcase/scene.js');

        // Switch back to wave1 for fast thumbnail + audit tests
        const backOk = await fetchJson(`${studio.url}/api/scene/select`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({ path: 'scenes/wave1-physics-math/scene.js' }),
        });
        assert.equal(backOk.status, 200);

        // 4. Security rejections on POST /api/render
        const renderNoCsrf = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Desktop-Token': desktopToken },
          body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: thumbRel }),
        });
        assert.equal(renderNoCsrf.status, 403);

        for (const badOut of ['../escape.png', '\\\\server\\share\\x.png', path.join(os.tmpdir(), 'outside.png')]) {
          const badRes = await fetchJson(`${studio.url}/api/render`, {
            method: 'POST',
            headers: validHeaders,
            body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: badOut }),
          });
          assert.ok(badRes.status === 400 || badRes.status === 403, `Expected 400/403 for bad outPath "${badOut}", got ${badRes.status}`);
        }

        // 5. Real Thumbnail Export via POST /api/render -> SSE render-complete -> valid 1920x1080 PNG
        const thumbStart = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: thumbRel }),
        });
        assert.equal(thumbStart.status, 202, `Expected 202 starting thumbnail render, got ${thumbStart.status}: ${thumbStart.text}`);

        const completeEvt = await sse.waitFor(
          (e) => e.event === 'render-complete' || e.event === 'render-error',
          45000,
        );
        assert.equal(completeEvt.event, 'render-complete', `Thumbnail render failed: ${JSON.stringify(completeEvt.data)}`);
        const pngBuf = await fs.readFile(thumbAbs);
        const dims = readPngDimensions(pngBuf);
        assert.equal(dims.width, 1920);
        assert.equal(dims.height, 1080);

        // 6. Single-active-job 409 lock (including simultaneous TOCTOU race) + POST /api/render/cancel + verified zero orphan PIDs
        const [raceA, raceB] = await Promise.all([
          fetchJson(`${studio.url}/api/render`, {
            method: 'POST',
            headers: validHeaders,
            body: JSON.stringify({ mode: 'mp4', outPath: cancelRel, proxy: 0.5, crf: 24 }),
          }),
          fetchJson(`${studio.url}/api/render`, {
            method: 'POST',
            headers: validHeaders,
            body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: thumbRel }),
          }),
        ]);
        const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
        assert.deepEqual(raceStatuses, [202, 409], `Concurrent POST /api/render must serialize to [202, 409], got ${JSON.stringify(raceStatuses)}`);
        const winner = raceA.status === 202 ? raceA : raceB;
        const activePid = winner.json?.job?.pid;
        assert.ok(Number.isInteger(activePid) && activePid > 0, `Expected real child PID in render job response, got ${JSON.stringify(winner.json?.job)}`);

        const cancelRes = await fetchJson(`${studio.url}/api/render/cancel`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({}),
        });
        assert.equal(cancelRes.status, 200);
        assert.equal(cancelRes.json?.ok, true);

        await sse.waitFor(
          (e) => e.event === 'render-cancelled' || e.event === 'render-complete' || e.event === 'render-error',
          15000,
        );
        await sleep(300);
        const statusAfter = await fetchJson(`${studio.url}/api/render/status`);
        assert.equal(statusAfter.status, 200);
        assert.equal(statusAfter.json?.busy, false);
        assert.equal(isPidAlive(activePid), false, `Cancelled render child PID ${activePid} is still alive!`);
      } finally {
        sse.close();
      }

      // 7. POST /api/audit (CSRF + full 4-auditor response)
      const auditNoCsrf = await fetchJson(`${studio.url}/api/audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Desktop-Token': desktopToken },
        body: JSON.stringify({}),
      });
      assert.equal(auditNoCsrf.status, 403);

      const auditOk = await fetchJson(`${studio.url}/api/audit`, {
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(auditOk.status, 200, `POST /api/audit failed: ${auditOk.text}`);
      assert.equal(auditOk.json?.ok, true);
      for (const k of ['visual', 'audio', 'sim', 'asset']) {
        assert.ok(auditOk.json?.auditors?.[k], `Missing auditor "${k}" in /api/audit response`);
        assert.equal(typeof auditOk.json.auditors[k].passed, 'boolean');
      }
    } finally {
      await studio.close();
      await fs.rm(thumbAbs, { force: true }).catch(() => {});
      await fs.rm(cancelAbs, { force: true }).catch(() => {});
    }
  });

  it('exercises Scene Switcher, Undo/Redo (Ctrl+Z/Ctrl+Y), and Full 4-Auditor QA UI in real Headless Chrome CDP with 0 console errors', async () => {
    const studio = await startStudioServer(WAVE6_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);

        // Wait for Studio UI & scene switcher & character panel ready
        const ready = await (async () => {
          for (let i = 0; i < 80; i++) {
            const val = await cdp.evaluate(() => {
              const sw = document.getElementById('scene-switcher');
              const exprSel = document.querySelector('[data-char-control="expression-select"]');
              const undoBtn = document.getElementById('undo-btn');
              const auditBtn = document.getElementById('run-full-audit-btn');
              if (!sw || sw.options.length < 2 || !exprSel || !undoBtn || !auditBtn) return null;
              return {
                options: [...sw.options].map((o) => o.value),
                selected: sw.value,
                exprVal: exprSel.value,
                undoDisabled: undoBtn.disabled,
              };
            });
            if (val) return val;
            await sleep(150);
          }
          return null;
        })();

        assert.ok(ready, 'Studio v5 toolbar elements did not initialize in Chrome');
        assert.ok(ready.options.includes('scenes/wave6-character-showcase/scene.js'));
        assert.ok(ready.options.includes('scenes/wave1-physics-math/scene.js'));
        assert.equal(ready.undoDisabled, true, 'Undo button should start disabled');

        // 1. Trigger CharacterPanel expression change -> assert Undo enabled -> Ctrl+Z reverts -> Ctrl+Y reapplies
        const uf = await cdp.evaluate(async () => {
          const exprSel = document.querySelector('[data-char-control="expression-select"]');
          const undoBtn = document.getElementById('undo-btn');
          const redoBtn = document.getElementById('redo-btn');
          const beforeVal = exprSel.value;
          const nextVal = beforeVal === 'excited' ? 'determined' : 'excited';
          exprSel.value = nextVal;
          exprSel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 150));
          const afterEdit = {
            val: exprSel.value,
            undoDisabled: undoBtn.disabled,
            undoCount: undoBtn.dataset.undoCount,
          };

          // Undo via Ctrl+Z directly from focused <select> element
          exprSel.focus();
          exprSel.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
          await new Promise((r) => setTimeout(r, 150));
          const afterUndo = {
            val: exprSel.value,
            undoDisabled: undoBtn.disabled,
            redoDisabled: redoBtn.disabled,
            redoCount: redoBtn.dataset.redoCount,
          };

          // Redo via Ctrl+Y
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
          await new Promise((r) => setTimeout(r, 150));
          const afterRedo = {
            val: exprSel.value,
            undoDisabled: undoBtn.disabled,
            redoDisabled: redoBtn.disabled,
          };

          // Revert back via undo button click
          undoBtn.click();
          await new Promise((r) => setTimeout(r, 150));
          return { beforeVal, nextVal, afterEdit, afterUndo, afterRedo, finalVal: exprSel.value };
        });

        assert.ok(uf, 'Undo/Redo evaluation returned null');
        assert.equal(uf.afterEdit.val, uf.nextVal);
        assert.equal(uf.afterEdit.undoDisabled, false);
        assert.equal(uf.afterEdit.undoCount, '1');
        assert.equal(uf.afterUndo.val, uf.beforeVal, 'Ctrl+Z should restore previous character expression');
        assert.equal(uf.afterUndo.redoDisabled, false);
        assert.equal(uf.afterRedo.val, uf.nextVal, 'Ctrl+Y should reapply character expression');
        assert.equal(uf.finalVal, uf.beforeVal, 'Clicking #undo-btn should revert back');

        // 2. Switch scene via #scene-switcher to wave1-physics-math and wait for reload
        await cdp.evaluate(() => {
          const sw = document.getElementById('scene-switcher');
          sw.value = 'scenes/wave1-physics-math/scene.js';
          sw.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        });

        let switchedOk = false;
        for (let i = 0; i < 60; i++) {
          const info = await cdp.evaluate(() => ({
            swVal: document.getElementById('scene-switcher')?.value || '',
            sceneTitle: document.getElementById('scene-title')?.textContent || '',
          }));
          if (info.swVal === 'scenes/wave1-physics-math/scene.js' && /wave1/i.test(info.sceneTitle)) {
            switchedOk = true;
            break;
          }
          await sleep(150);
        }
        assert.equal(switchedOk, true, 'Scene switcher did not reload wave1-physics-math in Chrome');

        // 3. Click #run-full-audit-btn and verify 4 auditor pills render in #qa-full-report
        await cdp.evaluate(() => {
          document.getElementById('run-full-audit-btn')?.click();
          return true;
        });

        let qaDom = null;
        for (let i = 0; i < 300; i++) {
          const val = await cdp.evaluate(() => {
            const box = document.getElementById('qa-full-report');
            if (!box || box.hidden) return null;
            const pills = [...box.querySelectorAll('.fm-qa-auditor-pill')].map((el) => el.textContent.trim());
            if (pills.length < 4) return null;
            return { pills, text: box.textContent.trim() };
          });
          if (val) {
            qaDom = val;
            break;
          }
          await sleep(250);
        }
        assert.ok(qaDom, 'Full 4-Auditor QA UI did not populate #qa-full-report');
        assert.equal(qaDom.pills.length, 4, `Expected 4 auditor pills, got ${JSON.stringify(qaDom.pills)}`);
        for (const label of ['Visual', 'Audio', 'Sim', 'Asset']) {
          assert.ok(qaDom.pills.some((p) => p.includes(label)), `Missing "${label}" pill in #qa-full-report`);
        }

        const consoleErrs = (cdp.getConsoleEvents?.() ?? []).filter((e) => e.level === 'error' || e.type === 'error' || e.kind === 'exception');
        assert.equal(consoleErrs.length, 0, `Unexpected Chrome console errors: ${JSON.stringify(consoleErrs)}`);
      }, { viewport: { width: 1280, height: 720 } });
    } finally {
      await studio.close();
    }
  });
});

describe('W7-M4 Part 4 — AI Director v4 (Layout, SimWorld, 60fps StickActionLibrary, GeoMap2D v2, RichText)', () => {
  it('generates a runnable Vietnam + Physics + Character Director v4 scene that passes VisualAuditor and AssetAuditor (incl. Vietnam Sovereignty QA)', async () => {
    const brief = {
      id: 'w7m4-director-v4-vn-stem',
      title: 'Việt Nam và Cơ học Con lắc',
      domain: 'history',
      width: 1920,
      height: 1080,
      fps: 60,
      accentBudget: [PALETTE.accentAmber],
      hookParadox: 'Từ bản đồ biển đảo Hoàng Sa, Trường Sa đến dao động điều hòa của con lắc.',
      beats: [
        {
          id: 'b1_geo',
          start: 0,
          end: 4.5,
          kind: 'map',
          spatialZone: 'zone_vietnam',
          visualIntent: 'Bản đồ Việt Nam với Hoàng Sa và Trường Sa',
          narration: 'Lãnh thổ Việt Nam gồm đất liền và hai quần đảo Hoàng Sa, Trường Sa.',
          sfx: ['whoosh'],
        },
        {
          id: 'b2_physics',
          start: 4.5,
          end: 9.0,
          kind: 'physics',
          sim: { preset: 'pendulum' },
          spatialZone: 'zone_physics',
          visualIntent: 'Mô phỏng con lắc đơn bằng PhysicsWorld2D',
          narration: 'Con lắc dao động điều hòa dưới tác dụng của trọng lực ổn định.',
          sfx: ['tick'],
        },
        {
          id: 'b3_char',
          start: 9.0,
          end: 13.5,
          kind: 'character',
          action: 'point_and_explain',
          spatialZone: 'zone_narrator',
          visualIntent: 'Nhân vật dẫn chuyện chỉ tay giải thích nguyên lý',
          narration: 'Người dẫn chuyện 60fps tổng kết trực quan quy luật chuyển động.',
          sfx: ['chime'],
        },
      ],
    };

    const pipeline = new DirectorPipeline();
    const source = pipeline.toDirectorV4Scene(brief, { autoSlack: false });
    assert.equal(source, directorV4SceneModule(brief, { autoSlack: false }));

    // Verify emitted v4 constructs
    assert.match(source, /\bnextTo\(/);
    assert.match(source, /\balignTo\(/);
    assert.match(source, /\bfitIntoSafeArea\(/);
    assert.match(source, /\bcreatePendulum\(/);
    assert.match(source, /\bStickCharacterRig\(/);
    assert.match(source, /"characterFps":60/);
    assert.match(source, /\bPoseActionLibrary\b/);
    assert.match(source, /\bplayCharacterAction\(/);
    assert.match(source, /vietnam-sovereignty-hd\.topojson/);
    assert.match(source, /\bcreateVietnamSovereigntyInsets\(/);
    assert.match(source, /"richText":true/);

    // Execute the emitted ESM in Composition and run VisualAuditor + AssetAuditor
    const loaded = await importTempModule(source, 'director-v4-vn');
    try {
      const def = loaded.mod.default ?? loaded.mod;
      const comp = await Composition.fromScene(def);
      const ctx = await comp.setup();
      await ctx.renderGate.waitForReady();

      // Audit each zone dwell frame with VisualAuditor
      const vis = auditSceneGeometry(ctx.stage, ctx.timeline, [15, 300, 600], {
        camera: ctx.camera,
        hasTimelineRuler: true,
      });
      const errors = vis.violations.filter((v) => v.severity === 'error');
      assert.equal(
        vis.passed,
        true,
        `Director v4 VisualAuditor failed: ${JSON.stringify(errors)}`,
      );

      // AssetAuditor (including Vietnam Sovereignty QA)
      const assetReport = await auditAssets({
        stage: ctx.stage,
        timeline: ctx.timeline,
        rootDir: REPO_ROOT,
        checkDisk: true,
        verifySha256: false,
      });
      assert.equal(
        assetReport.passed,
        true,
        `Director v4 AssetAuditor failed: ${JSON.stringify(assetReport.errors)}`,
      );
      assert.ok(
        (assetReport.metrics?.vietnamMapsAudited ?? 0) >= 1,
        `Expected Vietnam Sovereignty QA to audit the Director v4 GeoMap2D, got ${JSON.stringify(assetReport.metrics)}`,
      );

      // Real Headless Chrome CDP runVisualAudit() on the generated Director v4 scene (H-05 regression)
      const chromeAudit = await runVisualAudit(loaded.filePath, {
        frames: [15, 300, 600],
        checkMomentum: false,
        includeSpatialPan: true,
      });
      const chromeErrors = (chromeAudit.violations ?? []).filter((v) => v.severity === 'error');
      assert.equal(
        chromeAudit.passed,
        true,
        `Director v4 real Chrome CDP runVisualAudit failed: ${JSON.stringify(chromeErrors)}`,
      );
      assert.equal(
        chromeErrors.filter((v) => v.nodeIds?.includes('director_citation')).length,
        0,
        `director_citation must have 0 Chrome CDP safe-margin errors: ${JSON.stringify(chromeErrors)}`,
      );
    } finally {
      await loaded.cleanup();
    }
  });

  it('emits naturalEarth and orthographic global GeoMap2D v2 scenes for non-Vietnam global topics', () => {
    const globalBrief = {
      id: 'w7m4-director-v4-global',
      title: 'Global Ocean Currents',
      domain: 'geography',
      width: 1920,
      height: 1080,
      fps: 60,
      accentBudget: [PALETTE.accentAmber],
      hookParadox: 'How planetary circulation connects distant oceans.',
      beats: [
        {
          id: 'g1_nat',
          start: 0,
          end: 4,
          kind: 'map',
          spatialZone: 'zone_world',
          visualIntent: 'World map of global ocean trade',
          narration: 'Continental shelves steer major currents across the world.',
          sfx: ['whoosh'],
        },
        {
          id: 'g2_ortho',
          start: 4,
          end: 8,
          kind: 'map',
          geoProjection: 'orthographic',
          spatialZone: 'zone_globe',
          visualIntent: '3D orthographic globe view of Earth',
          narration: 'Seen as a globe, polar gyres wrap around the planet.',
          sfx: ['chime'],
        },
      ],
    };
    const source = directorV4SceneModule(globalBrief, { autoSlack: false });
    assert.match(source, /world-countries-110m\.topojson/);
    assert.match(source, /"projection":"naturalEarth"/);
    assert.match(source, /"projection":"orthographic"/);

    // Explicit kind / geoProjection / custom sim.bodies must NOT be overridden by narration keywords
    const overrideBrief = {
      id: 'w7m4-director-v4-explicit-precedence',
      title: 'Earth Gravity Explained',
      domain: 'physics',
      width: 1920,
      height: 1080,
      fps: 60,
      accentBudget: [PALETTE.accentAmber],
      hookParadox: 'How Earth gravity works.',
      beats: [
        {
          id: 'e1_nat',
          start: 0,
          end: 3,
          kind: 'map',
          geoProjection: 'naturalEarth',
          visualIntent: 'Flat map of Earth',
          narration: 'Planet Earth viewed in Natural Earth projection.',
          sfx: ['whoosh'],
        },
        {
          id: 'e2_custom_phys',
          start: 3,
          end: 6,
          kind: 'physics',
          sim: { bodies: [{ id: 'custom_orb', shape: 'circle', radius: 20, x: 0, y: -40, mass: 2 }] },
          visualIntent: 'Newton falling orb',
          narration: 'Newton modeled falling objects under gravity.',
          sfx: ['tick'],
        },
        {
          id: 'e3_char',
          start: 6,
          end: 9,
          kind: 'character',
          action: 'wave_greeting',
          visualIntent: 'Narrator summarizes gravity and pendulum physics',
          narration: 'Our narrator wraps up gravity, momentum, and collisions.',
          sfx: ['chime'],
        },
      ],
    };
    const ovSrc = directorV4SceneModule(overrideBrief, { autoSlack: true });
    assert.match(ovSrc, /"projection":"naturalEarth"/, 'Explicit naturalEarth must not be overridden by Earth keyword');
    assert.match(ovSrc, /new PhysicsWorld2D\(\{[\s\S]*custom_orb[\s\S]*durationInFrames:\s*_runtimeDurationFrames/, 'Custom sim.bodies must emit PhysicsWorld2D with _runtimeDurationFrames');
    assert.match(ovSrc, /new StickCharacterRig\(/, 'Explicit kind:character must not be misclassified by physics keywords');
  });
});

describe('W7-M4 Part 5 — Excalidraw SimWorld (PhysicsWorld2D) & Rich-Text Round-Trip', () => {
  it('preserves PhysicsWorld2D world parameters, bodies, colliders, constraints & deterministic frame states across Excalidraw round-trip', async () => {
    const stage = new Stage({ width: 1920, height: 1080 });
    const sim = new PhysicsWorld2D({
      id: 'sim_pendulum_rt',
      x: 120,
      y: -40,
      fps: 60,
      durationInFrames: 120,
      substeps: 10,
      seed: 4242,
      gravity: { x: 0, y: 780 },
      damping: 0.01,
      bounds: { x: -240, y: -150, width: 480, height: 300 },
      arenaWalls: false,
      impactColor: PALETTE.accentAmber,
      autoBake: false,
    });
    sim.addBody({
      id: 'bob_a',
      shape: 'circle',
      radius: 20,
      x: 90,
      y: -20,
      mass: 2,
      restitution: 0.9,
      friction: 0.05,
    });
    sim.addBody({
      id: 'box_b',
      shape: 'box',
      width: 48,
      height: 32,
      x: -70,
      y: 40,
      mass: 1.5,
      restitution: 0.6,
      friction: 0.1,
      label: 'Khối B',
    });
    sim.addBody({
      id: 'static_post',
      shape: 'box',
      width: 24,
      height: 24,
      x: 140,
      y: 90,
      isStatic: true,
      label: 'Mỏ neo',
    });
    sim.addCollider({
      id: 'ledge_1',
      shape: 'box',
      x: -70,
      y: 110,
      width: 180,
      height: 18,
      angle: 0.1,
      friction: 0.2,
      restitution: 0.4,
    });
    sim.addConstraint({
      id: 'rod_1',
      type: 'distance',
      bodyA: 0,
      anchorB: { x: 0, y: -110 },
      length: 127,
      compliance: 0,
    });
    sim.bake(120);
    stage.add(sim);

    const richTitle = new TextNode({
      id: 'rt_title',
      text: '==Bảo toàn== **động lượng**',
      richText: true,
      x: -200,
      y: -260,
      fontSize: 32,
    });
    stage.add(richTitle);

    // Export -> Import -> Generate ESM -> Execute
    const exDoc = sceneToExcalidraw(stage, { includeMeta: true });
    const simElem = exDoc.elements.find((el) => el.customData?.fremion?.nodeType === 'PhysicsWorld2D');
    assert.ok(simElem, 'Expected PhysicsWorld2D element in exported Excalidraw document');
    assert.ok(simElem.customData.fremion.simWorld, 'Expected customData.fremion.simWorld metadata');
    assert.equal(simElem.customData.fremion.simWorld.seed, 4242);
    assert.equal(simElem.customData.fremion.simWorld.substeps, 10);

    const spec = excalidrawToSceneSpec(exDoc);
    const modSrc = generateSceneModule(spec, {
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
      durationInFrames: 120,
      fps: 60,
    });
    assert.match(modSrc, /\bPhysicsWorld2D\b/);
    assert.match(modSrc, /"richText":true/);

    const loaded = await importTempModule(modSrc, 'excalidraw-simworld');
    try {
      const def = loaded.mod.default ?? loaded.mod;
      const comp = await Composition.fromScene({
        ...def,
        id: def.id || 'excalidraw_simworld_rt',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 120,
      });
      const ctx = await comp.setup();

      let rtSim = null;
      let rtText = null;
      const walk = (n) => {
        if (n instanceof PhysicsWorld2D) rtSim = n;
        if (n instanceof TextNode && n.richText) rtText = n;
        if (Array.isArray(n.children)) n.children.forEach(walk);
      };
      walk(ctx.stage.root);

      assert.ok(rtSim, 'Reconstructed scene must contain a PhysicsWorld2D instance');
      assert.equal(rtSim.seed, 4242);
      assert.equal(rtSim.substeps, 10);
      assert.deepEqual(rtSim.gravity, { x: 0, y: 780 });
      assert.equal(rtSim._bodies.length, 3);
      assert.equal(rtSim._bodies[1].label, 'Khối B'.normalize('NFC'));
      assert.equal(rtSim._bodies[2].isStatic, true);
      assert.equal(rtSim._bodies[2].label, 'Mỏ neo'.normalize('NFC'));
      assert.equal(rtSim._colliders.length, 1);
      assert.equal(rtSim._constraints.length, 1);

      // Verify bit-identical simulated frame states (via sim.trace.sampleAtFrame) AND world bounds
      const origWb = sim.getWorldBounds();
      const rtWb = rtSim.getWorldBounds();
      assert.ok(Math.abs(origWb.x - rtWb.x) < 0.05, `WorldBounds x mismatch: ${origWb.x} vs ${rtWb.x}`);
      assert.ok(Math.abs(origWb.y - rtWb.y) < 0.05, `WorldBounds y mismatch: ${origWb.y} vs ${rtWb.y}`);
      assert.ok(Math.abs(origWb.width - rtWb.width) < 0.05, `WorldBounds w mismatch: ${origWb.width} vs ${rtWb.width}`);
      assert.ok(Math.abs(origWb.height - rtWb.height) < 0.05, `WorldBounds h mismatch: ${origWb.height} vs ${rtWb.height}`);

      for (const f of [0, 30, 60, 119]) {
        const sOrig = sim.trace.sampleAtFrame(f);
        const sRt = rtSim.trace.sampleAtFrame(f);
        for (const bodyIdx of [0, 1, 2]) {
          assert.ok(
            Math.abs(sOrig.get(bodyIdx, 0) - sRt.get(bodyIdx, 0)) < 1e-5,
            `Simulated body ${bodyIdx} x mismatch at frame ${f}: ${sOrig.get(bodyIdx, 0)} vs ${sRt.get(bodyIdx, 0)}`,
          );
          assert.ok(
            Math.abs(sOrig.get(bodyIdx, 1) - sRt.get(bodyIdx, 1)) < 1e-5,
            `Simulated body ${bodyIdx} y mismatch at frame ${f}: ${sOrig.get(bodyIdx, 1)} vs ${sRt.get(bodyIdx, 1)}`,
          );
        }
      }

      assert.ok(rtText, 'Reconstructed scene must preserve richText TextNode');
      assert.equal(rtText.richText, true);
      assert.equal(rtText.text, '==Bảo toàn== **động lượng**'.normalize('NFC'));
    } finally {
      await loaded.cleanup();
    }
  });
});

describe('W7-M4 Hostile QA Remediation Regressions (H-01..H-05, M-01..M-06, L-01..L-04)', () => {
  it('[H-01, H-02, M-01, M-03, L-01, L-04] hardens Studio render outPath containment, DNS-rebinding, desktopToken, memory-mode 409, strict param types, and cancel lock', async () => {
    const desktopToken = 'w7m4_remediation_desktop_tok_777';
    const studio = await startStudioServer(WAVE1_SCENE, {
      port: 0,
      watch: false,
      desktopMode: true,
      desktopToken,
    });
    const urlObj = new URL(studio.url);
    const port = Number(urlObj.port);
    const validHeaders = {
      'Content-Type': 'application/json',
      Origin: studio.url,
      'X-Fremion-Token': studio.csrfToken,
      'X-Fremion-Desktop-Token': desktopToken,
    };

    const existingDirAbs = path.join(REPO_ROOT, 'renders', `.w7m4-dir-guard-${process.pid}.png`);
    const junctionDirAbs = path.join(REPO_ROOT, 'renders', `.w7m4-junc-guard-${process.pid}`);
    const cancelOutRel = `renders/.w7m4-h02-cancel-${process.pid}.mp4`;
    const cancelOutAbs = path.join(REPO_ROOT, cancelOutRel);
    const scenesNonJsLink = path.join(REPO_ROOT, 'scenes', `.w7m4-nonjs-link-${process.pid}.js`);

    try {
      // [H-01] Restrict POST /api/render outPath strictly to renders/
      for (const forbiddenOut of [
        '.git/evil.png',
        'src/evil.png',
        'bin/evil.png',
        'assets/evil.png',
        'package.json',
        'test/evil.png',
        'docs/evil.png',
      ]) {
        const res = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: forbiddenOut }),
        });
        assert.equal(res.status, 403, `[H-01] Expected 403 for outPath "${forbiddenOut}", got ${res.status}: ${res.text}`);
      }

      // [H-01] Reject existing directory target inside renders/ with 400
      await fs.mkdir(existingDirAbs, { recursive: true });
      const dirRes = await fetchJson(`${studio.url}/api/render`, {
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: `renders/${path.basename(existingDirAbs)}` }),
      });
      assert.equal(dirRes.status, 400, `[H-01] Expected 400 for directory outPath, got ${dirRes.status}: ${dirRes.text}`);

      // [H-01] Reject symlink/junction inside renders/ with 403
      try {
        await fs.symlink(
          path.join(REPO_ROOT, 'src'),
          junctionDirAbs,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        const symRes = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: `renders/${path.basename(junctionDirAbs)}/escape.png` }),
        });
        assert.equal(symRes.status, 403, `[H-01] Expected 403 for symlinked parent dir inside renders/, got ${symRes.status}: ${symRes.text}`);
      } catch (err) {
        if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
      }

      // [L-01] Reject non-number frame, non-string outPath, non-boolean chunks with 400
      for (const badPayload of [
        { mode: 'thumbnail', frame: '' },
        { mode: 'thumbnail', frame: '0' },
        { mode: 'thumbnail', frame: 0, outPath: [] },
        { mode: 'mp4', chunks: 'yes' },
        { mode: 'mp4', chunks: 1 },
      ]) {
        const res = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify(badPayload),
        });
        assert.equal(res.status, 400, `[L-01] Expected 400 for payload ${JSON.stringify(badPayload)}, got ${res.status}: ${res.text}`);
      }

      // [M-01] Reject DNS-rebinding Host header on read/SSE endpoints
      for (const reqPath of [
        '/api/events',
        '/api/health',
        '/api/layout',
        '/api/timings',
        '/api/excalidraw/export',
        '/api/scene-module',
      ]) {
        const rebindRes = await httpRequestRaw({
          host: '127.0.0.1',
          port,
          method: 'GET',
          reqPath,
          headers: { Host: 'evil.attacker.com:80' },
        });
        assert.equal(rebindRes.status, 403, `[M-01] Expected 403 for Host DNS-rebinding on ${reqPath}, got ${rebindRes.status}`);
      }

      // [M-01] POST /api/layout and POST /api/timings require X-Fremion-Desktop-Token when desktopMode: true
      const csrfOnlyHeaders = {
        'Content-Type': 'application/json',
        Origin: studio.url,
        'X-Fremion-Token': studio.csrfToken,
      };
      const layoutNoDesk = await fetchJson(`${studio.url}/api/layout`, {
        method: 'POST',
        headers: csrfOnlyHeaders,
        body: JSON.stringify({ version: 1, nodes: {}, waypoints: {} }),
      });
      assert.equal(layoutNoDesk.status, 403, '[M-01] POST /api/layout without desktopToken in desktopMode must return 403');
      const timingsNoDesk = await fetchJson(`${studio.url}/api/timings`, {
        method: 'POST',
        headers: csrfOnlyHeaders,
        body: JSON.stringify({ version: 1, markers: [] }),
      });
      assert.equal(timingsNoDesk.status, 403, '[M-01] POST /api/timings without desktopToken in desktopMode must return 403');

      // [L-04] POST /api/scene/select rejects a .js symlink pointing to a non-JS file inside scenes/
      const nonJsInsideScenes = path.join(REPO_ROOT, 'scenes', `.w7m4-nonjs-target-${process.pid}.json`);
      await fs.writeFile(nonJsInsideScenes, '{"ok":true}\n', 'utf8');
      try {
        try {
          await fs.symlink(nonJsInsideScenes, scenesNonJsLink, 'file');
          const selBadExt = await fetchJson(`${studio.url}/api/scene/select`, {
            method: 'POST',
            headers: validHeaders,
            body: JSON.stringify({ path: `scenes/${path.basename(scenesNonJsLink)}` }),
          });
          assert.ok(
            selBadExt.status === 400 || selBadExt.status === 403,
            `[L-04] Expected 400/403 for .js symlink -> .json target, got ${selBadExt.status}`,
          );
        } catch (err) {
          if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
        }
      } finally {
        await fs.rm(scenesNonJsLink, { force: true }).catch(() => {});
        await fs.rm(nonJsInsideScenes, { force: true }).catch(() => {});
      }

      // [H-02] Cancel lock holds until PID termination finishes & no trailing render-progress after render-cancelled
      const sse = openSseCollector(`${studio.url}/api/events`);
      await sse.ready;
      try {
        const startMp4 = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers: validHeaders,
          body: JSON.stringify({ mode: 'mp4', outPath: cancelOutRel, proxy: 0.5, crf: 28 }),
        });
        assert.equal(startMp4.status, 202);
        const childPid = startMp4.json?.job?.pid;
        const jobId = startMp4.json?.job?.id;
        assert.ok(Number.isInteger(childPid) && childPid > 0);

        const [cancelRes, overlapRes] = await Promise.all([
          fetchJson(`${studio.url}/api/render/cancel`, {
            method: 'POST',
            headers: validHeaders,
            body: '{}',
          }),
          fetchJson(`${studio.url}/api/render`, {
            method: 'POST',
            headers: validHeaders,
            body: JSON.stringify({ mode: 'thumbnail', frame: 0, outPath: `renders/.w7m4-h02-overlap-${process.pid}.png` }),
          }),
        ]);
        assert.equal(cancelRes.status, 200);
        if (overlapRes.status === 202) {
          await fetchJson(`${studio.url}/api/render/cancel`, { method: 'POST', headers: validHeaders, body: '{}' });
        } else {
          assert.equal(overlapRes.status, 409);
        }
        assert.equal(isPidAlive(childPid), false, '[H-02] Child PID must be terminated before cancel returns');

        const cancelledIdx = sse.events.findIndex((e) => e.event === 'render-cancelled' && e.data?.jobId === jobId);
        if (cancelledIdx >= 0) {
          const trailingProgress = sse.events
            .slice(cancelledIdx + 1)
            .filter((e) => e.event === 'render-progress' && e.data?.jobId === jobId);
          assert.equal(trailingProgress.length, 0, `[H-02] Trailing render-progress emitted after cancel: ${JSON.stringify(trailingProgress)}`);
        }
      } finally {
        sse.close();
      }

      // [M-03 + L-04] After Excalidraw import (mode === 'memory'), POST /api/render and POST /api/audit return 409
      const minimalExDoc = {
        type: 'excalidraw',
        version: 2,
        source: 'fremion-test',
        elements: [
          {
            id: 'mem_text_1',
            type: 'text',
            x: 760,
            y: 500,
            width: 400,
            height: 48,
            angle: 0,
            strokeColor: '#FFFFFF',
            backgroundColor: 'transparent',
            opacity: 100,
            text: 'In-memory scene',
            originalText: 'In-memory scene',
            fontSize: 36,
            fontFamily: 1,
            textAlign: 'center',
            verticalAlign: 'middle',
            isDeleted: false,
          },
        ],
        appState: { viewBackgroundColor: '#060608' },
      };
      const impRes = await fetchJson(`${studio.url}/api/excalidraw/import`, {
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify(minimalExDoc),
      });
      assert.equal(impRes.status, 200, `[M-03] Excalidraw import failed: ${impRes.text}`);

      const memRender = await fetchJson(`${studio.url}/api/render`, {
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify({ mode: 'thumbnail', frame: 0 }),
      });
      assert.equal(memRender.status, 409, `[M-03] POST /api/render in memory mode must return 409, got ${memRender.status}`);

      const memAudit = await fetchJson(`${studio.url}/api/audit`, {
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify({ mode: 'geometry' }),
      });
      assert.equal(memAudit.status, 409, `[M-03] POST /api/audit in memory mode must return 409, got ${memAudit.status}`);
    } finally {
      await studio.close();
      await fs.rm(existingDirAbs, { recursive: true, force: true }).catch(() => {});
      await fs.rm(junctionDirAbs, { recursive: true, force: true }).catch(() => {});
      await fs.rm(cancelOutAbs, { force: true }).catch(() => {});
      await fs.rm(path.join(REPO_ROOT, 'renders', `.w7m4-h02-overlap-${process.pid}.png`), { force: true }).catch(() => {});
    }
  });

  it('[H-03] studio.close() aborts an in-flight POST /api/audit Chrome CDP run and awaits clean teardown', async () => {
    const studio = await startStudioServer(WAVE1_SCENE, {
      port: 0,
      watch: false,
    });
    const headers = {
      'Content-Type': 'application/json',
      Origin: studio.url,
      'X-Fremion-Token': studio.csrfToken,
    };

    const auditReq = fetchJson(`${studio.url}/api/audit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'full' }),
    }).catch((err) => ({ abortedByClose: true, err }));

    await sleep(600);
    const t0 = Date.now();
    await studio.close();
    const closeMs = Date.now() - t0;
    const auditOutcome = await auditReq;

    assert.ok(closeMs < 25_000, `[H-03] studio.close() should abort in-flight audit promptly, took ${closeMs}ms`);
    assert.ok(
      auditOutcome?.abortedByClose || auditOutcome?.status === 503 || auditOutcome?.status === 200,
      `[H-03] Expected clean abort/503 or completed 200 on close, got ${JSON.stringify(auditOutcome)}`,
    );
  });

  it('[H-04] Excalidraw PhysicsWorld2D round-trip preserves non-centered bounds, bounds:null, springs & 1e-7 XPBD compliance with exact worldBounds & trace', async () => {
    const stage = new Stage({ width: 1920, height: 1080 });

    const simOffset = new PhysicsWorld2D({
      id: 'sim_non_centered',
      x: 110,
      y: -65,
      fps: 60,
      durationInFrames: 90,
      substeps: 8,
      seed: 9001,
      gravity: { x: 0, y: 620 },
      bounds: { x: 45, y: 30, width: 320, height: 210 },
      arenaWalls: false,
      autoBake: false,
    });
    simOffset.addBody({ id: 'a0', shape: 'circle', radius: 18, x: 140, y: 80, mass: 1.5 });
    simOffset.addBody({ id: 'a1', shape: 'circle', radius: 18, x: 240, y: 120, mass: 2.0 });
    simOffset.addConstraint({
      id: 'pin_soft',
      type: 'pin',
      bodyA: 0,
      anchorB: { x: 120, y: 60 },
      compliance: 1e-7,
    });
    simOffset.addConstraint({
      id: 'spring_ab',
      type: 'spring',
      bodyA: 0,
      bodyB: 1,
      restLength: 95,
      stiffness: 180,
      damping: 3.5,
    });
    simOffset.bake(90);
    stage.add(simOffset);

    const simUnbounded = new PhysicsWorld2D({
      id: 'sim_unbounded',
      x: -210,
      y: 75,
      fps: 60,
      durationInFrames: 90,
      substeps: 8,
      seed: 7777,
      gravity: { x: 0, y: 500 },
      bounds: null,
      arenaWalls: false,
      autoBake: false,
    });
    simUnbounded.addBody({ id: 'u0', shape: 'circle', radius: 22, x: 80, y: -40, mass: 1 });
    simUnbounded.addBody({ id: 'u1', shape: 'box', width: 44, height: 24, x: 180, y: 30, mass: 2 });
    simUnbounded.bake(90);
    stage.add(simUnbounded);

    const exDoc = sceneToExcalidraw(stage, { includeMeta: true });
    const spec = excalidrawToSceneSpec(exDoc);
    const modSrc = generateSceneModule(spec, {
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
      durationInFrames: 90,
      fps: 60,
    });

    const loaded = await importTempModule(modSrc, 'h04-simworld-bounds');
    try {
      const def = loaded.mod.default ?? loaded.mod;
      const comp = await Composition.fromScene({
        ...def,
        id: 'h04_simworld_rt',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 90,
      });
      const ctx = await comp.setup();

      const sims = new Map();
      const walk = (n) => {
        if (n instanceof PhysicsWorld2D) sims.set(n.id, n);
        if (Array.isArray(n.children)) n.children.forEach(walk);
      };
      walk(ctx.stage.root);

      const rtOffset = sims.get('sim_non_centered');
      const rtUnbounded = sims.get('sim_unbounded');
      assert.ok(rtOffset && rtUnbounded, '[H-04] Both PhysicsWorld2D worlds must round-trip');

      assert.ok(Math.abs(rtOffset.x - 110) < 0.05, `[H-04] non-centered x mismatch: ${rtOffset.x}`);
      assert.ok(Math.abs(rtOffset.y - -65) < 0.05, `[H-04] non-centered y mismatch: ${rtOffset.y}`);
      const origOffWb = simOffset.getWorldBounds();
      const rtOffWb = rtOffset.getWorldBounds();
      assert.ok(Math.abs(origOffWb.x - rtOffWb.x) < 0.05 && Math.abs(origOffWb.y - rtOffWb.y) < 0.05);
      const pinCn = rtOffset._constraints.find((c) => c.id === 'pin_soft');
      assert.equal(pinCn?.compliance, 1e-7, `[H-04] compliance 1e-7 must not be truncated, got ${pinCn?.compliance}`);

      assert.equal(rtUnbounded.bounds, null, '[H-04] Unbounded PhysicsWorld2D must remain bounds: null');
      assert.ok(Math.abs(rtUnbounded.x - -210) < 0.05, `[H-04] unbounded x mismatch: ${rtUnbounded.x}`);
      assert.ok(Math.abs(rtUnbounded.y - 75) < 0.05, `[H-04] unbounded y mismatch: ${rtUnbounded.y}`);
      const origUnbWb = simUnbounded.getWorldBounds();
      const rtUnbWb = rtUnbounded.getWorldBounds();
      assert.ok(Math.abs(origUnbWb.x - rtUnbWb.x) < 0.05 && Math.abs(origUnbWb.y - rtUnbWb.y) < 0.05);

      for (const f of [0, 30, 60, 89]) {
        for (const [origS, rtS, label] of [[simOffset, rtOffset, 'offset'], [simUnbounded, rtUnbounded, 'unbounded']]) {
          const s0 = origS.trace.sampleAtFrame(f);
          const s1 = rtS.trace.sampleAtFrame(f);
          for (let bi = 0; bi < 2; bi++) {
            assert.ok(Math.abs(s0.get(bi, 0) - s1.get(bi, 0)) < 1e-5, `[H-04] ${label} body ${bi} x mismatch at f=${f}`);
            assert.ok(Math.abs(s0.get(bi, 1) - s1.get(bi, 1)) < 1e-5, `[H-04] ${label} body ${bi} y mismatch at f=${f}`);
          }
        }
      }
    } finally {
      await loaded.cleanup();
    }
  });

  it('[M-02] StickCharacterRig.clearIkTargets() resets IK + headLookAt and Studio UI captures Schedule Action undo & hydrates render status', async () => {
    const rig = new StickCharacterRig({ id: 'rig_ik_test', height: 180 });
    rig.setIkTarget('handR', { x: 42, y: -35 });
    rig.headLookAt({ x: 300, y: -120 });
    assert.ok(rig.ikTargets.handR !== null);
    assert.ok(rig.headLookConfig !== null);
    rig.clearIkTargets();
    assert.deepEqual(rig.ikTargets, { handL: null, handR: null, footL: null, footR: null });
    assert.equal(rig.headLookConfig, null);
    assert.equal(rig._headLookNode, null);

    const studio = await startStudioServer(WAVE6_SCENE, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        await cdp.evaluate(async () => {
          for (let i = 0; i < 160; i++) {
            if (document.getElementById('scrubber')?.max && Number(document.getElementById('scrubber').max) > 0) break;
            await new Promise((r) => setTimeout(r, 50));
          }
        });

        const charRes = await cdp.evaluate(async () => {
          const undoBtn = document.getElementById('undo-btn');
          const redoBtn = document.getElementById('redo-btn');
          const beforeUndoCount = Number(undoBtn?.dataset?.undoCount || '0');
          let schedBtn = null;
          for (let i = 0; i < 80; i++) {
            schedBtn = document.querySelector('[data-char-action="schedule-action"]');
            if (schedBtn && !schedBtn.disabled) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          if (!schedBtn) return { missing: true };
          schedBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const afterSchedCount = Number(undoBtn?.dataset?.undoCount || '0');
          undoBtn.click();
          await new Promise((r) => setTimeout(r, 100));
          const afterUndoCount = Number(undoBtn?.dataset?.undoCount || '0');
          const afterRedoCount = Number(redoBtn?.dataset?.redoCount || '0');
          redoBtn.click();
          await new Promise((r) => setTimeout(r, 100));
          const afterRedoBackUndo = Number(undoBtn?.dataset?.undoCount || '0');
          return { beforeUndoCount, afterSchedCount, afterUndoCount, afterRedoCount, afterRedoBackUndo };
        });
        assert.equal(charRes.missing, undefined, '[M-02] Expected Schedule Action button in wave6 Studio UI');
        assert.equal(charRes.afterSchedCount, charRes.beforeUndoCount + 1, '[M-02] Schedule Action must push an undo entry');
        assert.equal(charRes.afterUndoCount, charRes.beforeUndoCount, '[M-02] Undo after Schedule Action must pop undo stack');
        assert.equal(charRes.afterRedoCount, 1, '[M-02] Undo after Schedule Action must push onto redo stack');
        assert.equal(charRes.afterRedoBackUndo, charRes.beforeUndoCount + 1, '[M-02] Redo after Schedule Action must restore undo stack');

        // Verify CurveEditor easing commit pushes undo entry AND failed /api/timings on Undo aborts stack move
        const easingFailRes = await cdp.evaluate(async () => {
          const curveBtn = document.getElementById('curve-editor-btn');
          const undoBtn = document.getElementById('undo-btn');
          if (!curveBtn || !undoBtn) return { skipped: true };
          curveBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const presetSel = document.querySelector('#curve-popover [data-curve-preset], #curve-popover select[data-curve-control="preset"], #curve-popover select:nth-of-type(2)');
          if (!presetSel || presetSel.options.length < 2) return { skipped: true };
          const beforeUndo = Number(undoBtn.dataset.undoCount || '0');
          const nextOpt = [...presetSel.options].find((o) => o.value && o.value !== presetSel.value);
          if (!nextOpt) return { skipped: true };
          presetSel.value = nextOpt.value;
          presetSel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));
          const afterCommitUndo = Number(undoBtn.dataset.undoCount || '0');
          // Now simulate server failure on POST /api/timings during Undo -> stack must NOT move!
          const origFetch = window.fetch;
          window.fetch = async (url, init) => {
            if (String(url).includes('/api/timings') && init?.method === 'POST') {
              return new Response(JSON.stringify({ ok: false, error: 'Simulated disk error' }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          undoBtn.click();
          await new Promise((r) => setTimeout(r, 200));
          window.fetch = origFetch;
          const afterFailedUndo = Number(undoBtn.dataset.undoCount || '0');
          return { skipped: false, beforeUndo, afterCommitUndo, afterFailedUndo };
        });
        if (!easingFailRes.skipped) {
          assert.equal(easingFailRes.afterCommitUndo, easingFailRes.beforeUndo + 1, '[M-02] CurveEditor commit must push undo entry');
          assert.equal(easingFailRes.afterFailedUndo, easingFailRes.afterCommitUndo, '[M-02] Failed /api/timings during Undo must abort stack move');
        }

        const statusRes = await cdp.evaluate(async () => {
          const r = await fetch('/api/render/status');
          return r.json();
        });
        assert.equal(statusRes.ok, true);
        assert.equal(statusRes.busy, false);
      }, { viewport: { width: 1280, height: 720 } });
    } finally {
      await studio.close();
    }
  });

  it('[M-04] Stage._syncMathLayer composes nested multi-concave Node.clipShape via nested CSS clip wrapper divs without truncating concavities', () => {
    const makeFakeEl = (tag = 'div') => {
      const el = {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        offsetWidth: 200,
        offsetHeight: 200,
        parentNode: null,
        children: [],
        ownerDocument: null,
        appendChild(child) {
          if (child.parentNode && Array.isArray(child.parentNode.children)) {
            const idx = child.parentNode.children.indexOf(child);
            if (idx >= 0) child.parentNode.children.splice(idx, 1);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child) {
          const idx = el.children.indexOf(child);
          if (idx >= 0) el.children.splice(idx, 1);
          child.parentNode = null;
          return child;
        },
      };
      return el;
    };
    const fakeDoc = { createElement: (tag) => { const e = makeFakeEl(tag); e.ownerDocument = fakeDoc; return e; } };
    const fakeLayer = fakeDoc.createElement('div');
    const mathDom = fakeDoc.createElement('div');

    const concaveL1 = {
      type: 'polygon',
      points: [[-80, -80], [80, -80], [80, -10], [0, -10], [0, 80], [-80, 80]],
    };
    const concaveL2 = {
      type: 'polygon',
      points: [[-70, -70], [70, -70], [70, 70], [10, 70], [10, 0], [-70, 0]],
    };

    const stage = new Stage({ mathLayer: fakeLayer, grainOpacity: 0, vignette: 0 });
    const outerGrp = new Group({ id: 'outer_concave', clipShape: concaveL1 });
    const mathNode = new Node({ id: 'inner_concave', clipShape: concaveL2 });
    mathNode._domElement = mathDom;
    mathNode.getLocalBounds = () => ({ x: -100, y: -100, width: 200, height: 200 });
    outerGrp.add(mathNode);
    stage.add(outerGrp);

    stage._syncMathLayer(0, 0);

    assert.equal(fakeLayer.children.length, 1);
    const wrapper = fakeLayer.children[0];
    assert.notEqual(wrapper, mathDom, '[M-04] Multi-concave clipShape must wrap math DOM element in a clip wrapper div');
    assert.equal(wrapper.children[0], mathDom);
    assert.match(wrapper.style.clipPath, /^polygon\(/);
    assert.match(mathDom.style.clipPath, /^polygon\(/);
    assert.equal(mathDom.style.transform, 'none', '[M-04] Wrapped math element must not double-apply transform');
    assert.match(wrapper.style.transform, /^matrix\(/);

    mathNode.visible = false;
    stage._syncMathLayer(0, 0);
    assert.equal(fakeLayer.children.length, 1);
    assert.equal(fakeLayer.children[0], mathDom, '[M-04] Unwrap must restore math element directly under layer');
  });

  it('[M-05, L-03] enforces strict TextNode spans validation, escaped backticks, Excalidraw spans preview, spanBg opacity scaling & ROADMAP whitespace', async () => {
    assert.throws(() => new TextNode({ spans: 'not-an-array' }), TypeError);
    assert.throws(() => new TextNode({ spans: 42 }), TypeError);
    assert.throws(() => new TextNode({ spans: [null] }), TypeError);
    assert.throws(() => new TextNode({ spans: [{ text: 123 }] }), TypeError);
    assert.throws(() => new TextNode({ spans: [{}] }), TypeError);

    const parsedBacktick = parseRichTextSpans('`a \\` b`');
    assert.equal(parsedBacktick.length, 1);
    assert.equal(parsedBacktick[0].text, 'a ` b');
    assert.equal(parsedBacktick[0].fontFamily, 'mono');

    const stage = new Stage({ width: 1920, height: 1080 });
    const spanOnly = new TextNode({
      id: 'spans_only_node',
      spans: [{ text: 'Xin ' }, { text: 'chào', color: PALETTE.accentAmber }],
      fontSize: 32,
      x: 0,
      y: 0,
    });
    stage.add(spanOnly);
    const exDoc = sceneToExcalidraw(stage, { includeMeta: true });
    const textEl = exDoc.elements.find((e) => e.customData?.fremion?.nodeId === 'spans_only_node');
    assert.equal(textEl?.text, 'Xin chào'.normalize('NFC'));

    const auditStage = new Stage({ width: 1920, height: 1080, bg: '#060608' });
    const tl = new Timeline({ fps: 60, duration: 1 });
    const semiSpan = new TextNode({
      id: 'semi_bg_span',
      spans: [{ text: 'Test', color: '#FFFFFF', bg: '#8C8C8C' }],
      opacity: 0.85,
      fontSize: 32,
      x: 0,
      y: 0,
    });
    auditStage.add(semiSpan);
    const vis = auditSceneGeometry(auditStage, tl, [0]);
    const contrastErr = vis.violations.find((v) => v.rule === 'contrast' && v.nodeIds.includes('semi_bg_span'));
    assert.ok(contrastErr, '[L-03] Expected contrast check to report details for low-contrast span');
    assert.ok(contrastErr.details.bgRgba[0] <= 122, `[L-03] Expected opacity-scaled bgRgba[0] ~120, got ${contrastErr.details.bgRgba[0]}`);

    const roadmap = await fs.readFile(path.join(REPO_ROOT, 'docs', 'ROADMAP.md'), 'utf8');
    const line3 = roadmap.split(/\r?\n/)[2] ?? '';
    assert.equal(line3, line3.trimEnd(), '[L-03] docs/ROADMAP.md line 3 must have no trailing whitespace');
  });

  it('[M-06, L-02] Director v4 respects beat.richText:false, forwards character props, strips frameCount under autoSlack, honors explicit geoProjection opt-out, merges numeric sim overrides & validates unknown kind/geoProjection', () => {
    const baseBrief = {
      id: 'w7m4-val-test',
      title: 'Validation Test',
      domain: 'physics',
      width: 1920,
      height: 1080,
      fps: 60,
      accentBudget: [PALETTE.accentAmber],
      hookParadox: 'Testing validation.',
      beats: [{ id: 'b1', start: 0, end: 3, visualIntent: 'X', narration: 'Y', sfx: ['tick'] }],
    };
    assert.throws(
      () => directorV4SceneModule({ ...baseBrief, beats: [{ ...baseBrief.beats[0], kind: 'bogus_kind' }] }),
      DirectorValidationError,
    );
    assert.throws(
      () => directorV4SceneModule({ ...baseBrief, beats: [{ ...baseBrief.beats[0], geoProjection: 'bogus_proj' }] }),
      DirectorValidationError,
    );

    const fidBrief = {
      id: 'w7m4-director-v4-fidelity',
      title: 'Việt Nam trong Bối cảnh Toàn cầu',
      domain: 'physics',
      width: 1920,
      height: 1080,
      fps: 60,
      accentBudget: [PALETTE.accentAmber],
      hookParadox: 'Kiểm tra tôn trọng tuỳ chọn Director v4.',
      beats: [
        {
          id: 'f1_globe',
          start: 0,
          end: 3,
          kind: 'map',
          geoProjection: 'orthographic',
          richText: false,
          spatialZone: 'z1',
          visualIntent: 'Global orthographic view',
          narration: 'Plain narration without rich markup.',
          sfx: ['whoosh'],
        },
        {
          id: 'f2_cradle',
          start: 3,
          end: 6,
          kind: 'physics',
          sim: { preset: 'cradle', count: 5, length: 165, angle: 0.72 },
          richText: false,
          spatialZone: 'z2',
          visualIntent: 'Cradle numeric overrides',
          narration: 'Five balls swinging.',
          sfx: ['tick'],
        },
        {
          id: 'f3_custom_fc',
          start: 6,
          end: 9,
          kind: 'physics',
          sim: { frameCount: 77, bodies: [{ id: 'orb', shape: 'circle', radius: 16, x: 0, y: 0, mass: 1 }] },
          spatialZone: 'z3',
          visualIntent: 'Custom body with frameCount stripped',
          narration: 'AutoSlack must control durationInFrames.',
          sfx: ['tick'],
        },
        {
          id: 'f4_char',
          start: 9,
          end: 12,
          kind: 'character',
          character: {
            action: 'wave_greeting',
            characterFps: 24,
            height: 215,
            expression: 'happy',
            pose: 'pointing',
          },
          richText: false,
          spatialZone: 'z4',
          visualIntent: 'Custom character rig options',
          narration: 'Character narrator at 24fps.',
          sfx: ['chime'],
        },
      ],
    };

    const src = directorV4SceneModule(fidBrief, { autoSlack: true });
    assert.match(src, /"projection":"orthographic"/);
    assert.doesNotMatch(src, /createVietnamSovereigntyInsets\(/, '[M-06] Explicit geoProjection must opt out of Vietnam insets');
    assert.match(src, /"text":"Việt Nam trong Bối cảnh Toàn cầu — Kiểm tra tôn trọng tuỳ chọn Director v4\.","richText":false/);
    assert.match(src, /"text":"Cradle numeric overrides","richText":false/);
    assert.match(src, /"text":"Custom character rig options","richText":false/);
    assert.match(src, /"height":215/);
    assert.match(src, /"characterFps":24/);
    assert.match(src, /"expression":"happy"/);
    assert.match(src, /"pose":"pointing"/);
    assert.match(src, /playCharacterAction\([^\n]*characterFps:\s*24/);
    assert.doesNotMatch(src, /new PhysicsWorld2D\(\{[^)]*"frameCount"/, '[M-06] frameCount must be stripped when autoSlack overrides durationInFrames');
    assert.match(src, /createNewtonsCradle\(\{[^\n]*"count":5[^\n]*"length":165[^\n]*"releaseAngle":0\.72/);
  });
});
