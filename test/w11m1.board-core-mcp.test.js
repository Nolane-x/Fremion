/**
 * W11-M1 / ADR-049 Verification Suite (Pure-Node, Zero Chrome/FFmpeg):
 * 1. BoardStore CRUD, all 9 Excalidraw element types, NFC Vietnamese preservation,
 *    deterministic IDs/seeds/nonces, max-100 Undo/Redo independence from CollabStore,
 *    acceptDrafts, forbidden keys / traversal / symlink / reserved basename / NTFS ADS guards.
 * 2. Strictly 1-way compileBoardToScene -> runnable ESM under scenes/ with overwrite protection.
 * 3. Shared pure-Canvas2D board-renderer.js browser-safety & fake ctx coverage of all 9 types + AI draft pill.
 * 4. Studio HTTP REST/SSE board endpoints + CSRF/Origin/agentToken auth + capture.png param validation.
 * 5. Pure-Node MCP server: 6 resources (fremion://board) & 22 tools (studio_board_*), incl. mock PNG image block.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import { isBuiltin } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  BOARD_ELEMENT_TYPES,
  BOARD_FILENAME,
  BOARD_MAX_SAFE_COUNTER,
  BoardStore,
  canonicalizePath,
  createEmptyBoardDocument,
  normalizeBoardMeta,
  resolveBoardPath,
  validateBoardDocument,
} from '../src/studio/board-store.js';
import { CollabStore } from '../src/studio/collab-store.js';
import {
  BOARD_THEME,
  computeBoardBounds,
  computeFrameBounds,
  renderBoardCanvas,
  resolveFrameList,
} from '../src/studio/ui/board-renderer.js';
import * as studioServerMod from '../src/studio/server.js';
import { createMcpDispatcher, MCP_RESOURCES, MCP_TOOLS, MCP_SERVER_INFO } from '../bin/fremion-mcp.js';
import { listStudioSessions } from '../src/studio/session-discovery.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const launchStudio = studioServerMod.startStudioServer;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeTestSceneSource(id = 'w11m1-test-scene') {
  return `import { PALETTE, TextNode, TimelineRuler } from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const heading = new TextNode({
    id: 'heading',
    text: 'Kịch bản phân cảnh'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 1,
  });
  const ruler = new TimelineRuler({
    id: 'w11_ruler',
    timeline,
    durationSec: 2.0,
    chapters: [{ title: 'CẢNH 1'.normalize('NFC'), time: 0 }],
  });
  stage.add(heading);
  stage.addHud(ruler);
}

export function evaluate() {}

export default { id, width, height, fps, durationInFrames, setup, evaluate };
`;
}

function makeAllNineElementTypes(frameId = 'frame_intro') {
  const nfdTitle = 'Phân cảnh mở đầu — Đạo hàm'.normalize('NFD');
  const nfdBody = 'Định lý\nCơ bản của giải tích'.normalize('NFD');
  return [
    {
      id: frameId,
      type: 'frame',
      name: nfdTitle,
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      customData: { fremionBoard: { author: 'human', draft: false, authorName: 'Đạo diễn'.normalize('NFD'), note: 'Khung 1'.normalize('NFD'), frameIndex: 0 } },
    },
    {
      id: 'el_rect',
      type: 'rectangle',
      x: 160,
      y: 160,
      width: 320,
      height: 180,
      angle: 0.1,
      opacity: 90,
      strokeColor: '#EAB308',
      backgroundColor: '#17171D',
      strokeWidth: 3,
      roundness: { type: 3 },
      frameId,
      customData: {
        fremion: { nodeType: 'HighlightBox', nodeId: 'box_focus', enterAt: 0.2, duration: 0.8 },
        fremionBoard: { author: 'agent', draft: true, authorName: 'AI Trợ lý'.normalize('NFD'), note: 'Điểm nhấn'.normalize('NFD') },
      },
    },
    {
      id: 'el_ellipse',
      type: 'ellipse',
      x: 560,
      y: 180,
      width: 220,
      height: 140,
      strokeColor: '#60A5FA',
      backgroundColor: 'transparent',
      strokeWidth: 2,
      frameId,
      customData: { fremionBoard: { author: 'agent', draft: true } },
    },
    {
      id: 'el_diamond',
      type: 'diamond',
      x: 860,
      y: 160,
      width: 200,
      height: 180,
      strokeColor: '#F5F5F7',
      strokeWidth: 2,
      frameId,
    },
    {
      id: 'el_text',
      type: 'text',
      x: 180,
      y: 420,
      width: 540,
      height: 120,
      text: nfdBody,
      originalText: nfdBody,
      fontSize: 36,
      strokeColor: '#FFFFFF',
      textAlign: 'left',
      verticalAlign: 'top',
      frameId,
    },
    {
      id: 'el_line',
      type: 'line',
      x: 180,
      y: 620,
      points: [[0, 0], [400, 0], [480, 60]],
      strokeColor: '#A1A1AA',
      strokeWidth: 2,
      strokeStyle: 'dashed',
      frameId,
    },
    {
      id: 'el_arrow',
      type: 'arrow',
      x: 720,
      y: 620,
      points: [[0, 0], [280, -40]],
      strokeColor: '#EAB308',
      strokeWidth: 3,
      startArrowhead: 'dot',
      endArrowhead: 'triangle',
      frameId,
    },
    {
      id: 'el_freedraw',
      type: 'freedraw',
      x: 1120,
      y: 520,
      points: [[0, 0], [30, -25], [75, 18], [130, -10]],
      strokeColor: '#F5F5F7',
      strokeWidth: 3,
      frameId,
    },
    {
      id: 'el_image',
      type: 'image',
      name: 'Ảnh tư liệu'.normalize('NFD'),
      x: 1320,
      y: 180,
      width: 420,
      height: 280,
      fileId: 'img_fixture_01',
      frameId,
    },
  ];
}

function makeFakeCanvasContext() {
  const ops = [];
  const texts = [];
  const stateStack = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { stateStack.push({ globalAlpha: ctx.globalAlpha }); ops.push(['save']); },
    restore() { const s = stateStack.pop(); if (s) ctx.globalAlpha = s.globalAlpha; ops.push(['restore']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    rotate(a) { ops.push(['rotate', a]); },
    clip() { ops.push(['clip']); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    quadraticCurveTo(cpx, cpy, x, y) { ops.push(['quadraticCurveTo', cpx, cpy, x, y]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    ellipse(...args) { ops.push(['ellipse', ...args]); },
    arc(...args) { ops.push(['arc', ...args]); },
    fill() { ops.push(['fill', ctx.fillStyle]); },
    stroke() { ops.push(['stroke', ctx.strokeStyle]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, ctx.fillStyle]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, ctx.strokeStyle]); },
    setLineDash(arr) { ops.push(['setLineDash', arr]); },
    measureText(str) { return { width: String(str).length * 10 }; },
    fillText(str, x, y) { texts.push(str); ops.push(['fillText', str, x, y]); },
    drawImage(...args) { ops.push(['drawImage', ...args]); },
  };
  return { ctx, ops, texts };
}

describe('W11-M1: BoardStore core, validation, determinism, Undo/Redo & security', () => {
  it('supports empty shape, all 9 element types, NFC Vietnamese, customData.fremion preservation, and atomic reload', async () => {
    await withTempDir('fremion-board-core-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');

      assert.equal(BOARD_ELEMENT_TYPES.length, 9);
      const empty = createEmptyBoardDocument();
      assert.equal(empty.type, 'excalidraw');
      assert.equal(empty.version, 2);
      assert.equal(empty.appState.viewBackgroundColor, '#060608');
      assert.equal(empty.appState.gridSize, 20);
      assert.deepEqual(empty.appState.fremionBoard, {
        version: 1,
        seq: 0,
        frameWidth: 1920,
        frameHeight: 1080,
      });

      const store = new BoardStore(scenePath);
      const initSnap = await store.load();
      assert.equal(initSnap.path, BOARD_FILENAME);
      assert.equal(initSnap.board.elements.length, 0);
      assert.equal(initSnap.draftCount, 0);

      const els = makeAllNineElementTypes();
      const afterDraw = await store.upsertElements(els, { author: 'agent', draft: true, authorName: 'Trợ lý'.normalize('NFD'), note: 'Bản nháp'.normalize('NFD') });
      assert.equal(afterDraw.board.elements.length, 9);
      assert.equal(afterDraw.frames.length, 1);
      assert.equal(afterDraw.draftCount, 8); // frame_intro explicitly draft: false; 8 others are draft: true (explicit or inherited)

      const frameEl = afterDraw.board.elements.find((e) => e.id === 'frame_intro');
      assert.equal(frameEl.name, 'Phân cảnh mở đầu — Đạo hàm'.normalize('NFC'));
      assert.equal(frameEl.customData.fremionBoard.authorName, 'Đạo diễn'.normalize('NFC'));

      const rectEl = afterDraw.board.elements.find((e) => e.id === 'el_rect');
      assert.deepEqual(rectEl.customData.fremion, {
        nodeType: 'HighlightBox',
        nodeId: 'box_focus',
        enterAt: 0.2,
        duration: 0.8,
      });
      assert.equal(rectEl.customData.fremionBoard.draft, true);
      assert.equal(rectEl.customData.fremionBoard.authorName, 'AI Trợ lý'.normalize('NFC'));

      const textEl = afterDraw.board.elements.find((e) => e.id === 'el_text');
      assert.equal(textEl.text, 'Định lý\nCơ bản của giải tích'.normalize('NFC'));
      assert.equal(textEl.originalText, 'Định lý\nCơ bản của giải tích'.normalize('NFC'));

      // Accept only one draft
      const partialAccept = await store.acceptDrafts(['el_rect']);
      assert.equal(partialAccept.acceptedCount, 1);
      assert.equal(partialAccept.draftCount, 7);

      // Accept remaining drafts
      const allAccept = await store.acceptDrafts();
      assert.equal(allAccept.acceptedCount, 7);
      assert.equal(allAccept.draftCount, 0);

      // Reload from disk and verify board.excalidraw exists
      const reloaded = new BoardStore(scenePath);
      const reloadSnap = await reloaded.load();
      assert.equal(reloadSnap.board.elements.length, 9);
      assert.equal(reloadSnap.draftCount, 0);
      assert.equal(reloadSnap.canUndo, false);

      // Add second 16:9 frame and delete an element
      const frame2 = await store.addFrame16x9({ name: 'Cảnh kết'.normalize('NFD') });
      assert.equal(frame2.frames.length, 2);
      assert.equal(frame2.frame.x, 1920 + 160);
      assert.equal(frame2.frame.name, 'Cảnh kết'.normalize('NFC'));

      const delSnap = await store.deleteElements(['el_freedraw']);
      assert.deepEqual(delSnap.deleted, ['el_freedraw']);
      assert.equal(delSnap.board.elements.some((e) => e.id === 'el_freedraw'), false);
    });
  });

  it('produces identical deterministic IDs, seeds, versions, and nonces across two fresh stores with zero Math.random/Date.now', async () => {
    const src = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'board-store.js'), 'utf8');
    assert.equal(/Math\.random\s*\(/.test(src), false, 'board-store.js must not call Math.random()');
    assert.equal(/Date\.now\s*\(/.test(src), false, 'board-store.js must not call Date.now()');

    await withTempDir('fremion-board-det-a-', async (dirA) => {
      await withTempDir('fremion-board-det-b-', async (dirB) => {
        const sceneA = path.join(dirA, 'a.js');
        const sceneB = path.join(dirB, 'b.js');
        await fs.writeFile(sceneA, makeTestSceneSource('a'), 'utf8');
        await fs.writeFile(sceneB, makeTestSceneSource('b'), 'utf8');

        const sA = new BoardStore(sceneA);
        const sB = new BoardStore(sceneB);
        await sA.addFrame16x9({ name: 'Intro' });
        await sB.addFrame16x9({ name: 'Intro' });
        await sA.upsertElements([{ type: 'rectangle', x: 100, y: 120, width: 200, height: 100 }], { author: 'agent', draft: true });
        await sB.upsertElements([{ type: 'rectangle', x: 100, y: 120, width: 200, height: 100 }], { author: 'agent', draft: true });

        assert.deepEqual(sA.getSnapshot().board, sB.getSnapshot().board);
      });
    });
  });

  it('enforces max-100 independent Undo/Redo stack completely isolated from CollabStore', async () => {
    await withTempDir('fremion-board-hist-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');

      const collab = new CollabStore(scenePath);
      const board = new BoardStore(scenePath);
      await collab.load();
      await board.load();

      collab.recordHistory({
        actor: { role: 'human', name: 'Creator' },
        summary: 'Collab edit',
        target: 'layout',
        before: { x: 0 },
        after: { x: 1 },
      });

      for (let i = 1; i <= 105; i++) {
        await board.upsertElements([{ id: 'r1', type: 'rectangle', x: i * 10, y: 0, width: 50, height: 50 }]);
      }

      assert.equal(board.canUndo, true);
      assert.equal(board.canRedo, false);

      let undoCount = 0;
      while (board.canUndo) {
        await board.undo();
        undoCount += 1;
      }
      assert.equal(undoCount, 100);
      assert.equal(board.canRedo, true);
      assert.equal(board.getSnapshot().board.elements[0].x, 50); // snapshot before edit #6

      // CollabStore history is completely unaffected
      assert.equal(collab.getHistory().total, 1);
      assert.equal(collab.getHistory().cursor, 1);

      await board.redo();
      assert.equal(board.getSnapshot().board.elements[0].x, 60);
      assert.equal(collab.getHistory().total, 1);
    });
  });

  it('rejects invalid elements, forbidden prototype keys, traversal, symlinks, reserved names, and NTFS ADS', async () => {
    await withTempDir('fremion-board-sec-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');

      // Path containment checks
      assert.throws(() => resolveBoardPath('   '), /Invalid scenePath/);
      assert.throws(() => resolveBoardPath(path.join(dir, 'bad\0scene.js')), /Invalid scenePath/);
      assert.throws(() => resolveBoardPath(`${dir}/a/../scene.js`), /traversal/);
      assert.throws(() => resolveBoardPath(`${scenePath}:stream`), /alternate data stream/);
      assert.throws(() => resolveBoardPath(scenePath, 'CON.excalidraw'), /Invalid board filename/);
      assert.throws(() => resolveBoardPath(scenePath, 'PRN.excalidraw'), /Invalid board filename/);
      assert.throws(() => resolveBoardPath(scenePath, 'bad name.excalidraw'), /Invalid board filename/);
      assert.throws(() => resolveBoardPath(scenePath, 'board.excalidraw:ads'), /Invalid board filename/);
      assert.throws(() => resolveBoardPath(scenePath, 'board.json'), /Invalid board filename/);

      // Symlink escaping sceneDir (skip cleanly only if OS denies symlink creation)
      const outsideFile = path.join(os.tmpdir(), `fremion-outside-${process.pid}.excalidraw`);
      await fs.writeFile(outsideFile, '{}', 'utf8');
      const linkPath = path.join(dir, BOARD_FILENAME);
      let symlinkCreated = false;
      try {
        fsSync.symlinkSync(outsideFile, linkPath);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode / symlink privilege
      }
      try {
        if (symlinkCreated) {
          assert.throws(() => resolveBoardPath(scenePath), /symbolic link/i);
        }
      } finally {
        await fs.unlink(linkPath).catch(() => {});
        await fs.unlink(outsideFile).catch(() => {});
      }

      // Schema / prototype pollution / numeric / points checks
      const polluted = JSON.parse('{"type":"excalidraw","version":2,"elements":[],"appState":{"__proto__":{"polluted":true}},"files":{}}');
      assert.throws(() => validateBoardDocument(polluted), /Forbidden key/);

      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad1', type: 'unknown', x: 0, y: 0 }],
      }), /not one of/);

      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad2', type: 'rectangle', x: NaN, y: 0, width: 10, height: 10 }],
      }), /finite number/);

      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad3', type: 'rectangle', x: 0, y: 0, width: -5, height: 10 }],
      }), /must be in \[0/);

      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad4', type: 'arrow', x: 0, y: 0 }],
      }), /points must be a non-empty array/);

      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad5', type: 'text', x: 0, y: 0, opacity: 150 }],
      }), /opacity/);

      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad6', type: 'text', x: 0, y: 0, text: 'x'.repeat(4001) }],
      }), /<= 4000 chars/);

      // Deep nesting rejection
      let deep = { a: 1 };
      for (let i = 0; i < 30; i++) deep = { nested: deep };
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'bad7', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: deep }],
      }), /nesting depth/);

      // Max element count (5000)
      const tooMany = Array.from({ length: 5001 }, (_, i) => ({ id: `e${i}`, type: 'rectangle', x: 0, y: 0, width: 1, height: 1 }));
      assert.throws(() => validateBoardDocument({ type: 'excalidraw', version: 2, elements: tooMany }), /maximum element count/);

      // Duplicate element IDs rejected
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw',
        version: 2,
        elements: [
          { id: 'dup_el', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
          { id: 'dup_el', type: 'ellipse', x: 20, y: 20, width: 10, height: 10 },
        ],
      }), /Duplicate element id/);

      // Weak groupIds / boundElements rejected
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw',
        version: 2,
        elements: [{ id: 'g_bad', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, groupIds: [{}] }],
      }), /groupIds\[0\]/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw',
        version: 2,
        elements: [{ id: 'b_bad', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, boundElements: ['bad'] }],
      }), /boundElements\[0\]/);
    });
  });

  it('prevents seq drift on failed mutations, duplicate frame IDs, metadata clobbering, and concurrent rollback split-brain', async () => {
    await withTempDir('fremion-board-regress-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');

      // 1. Failed upsertElements / deleteIds / saveDocument must NOT mutate seq or doc.appState.fremionBoard.seq
      const sSeq = new BoardStore(scenePath);
      await sSeq.load();
      await assert.rejects(() => sSeq.upsertElements([{ id: 'bad', type: 'INVALID', x: 0, y: 0 }], { addFrame: { name: 'F1' } }), /not one of/);
      assert.equal(sSeq.seq, 0);
      assert.equal(sSeq.doc.appState.fremionBoard.seq, 0);
      await assert.rejects(() => sSeq.upsertElements([], { addFrame: { name: 'F2' }, deleteIds: [123] }), /non-empty strings/);
      assert.equal(sSeq.seq, 0);
      assert.equal(sSeq.doc.appState.fremionBoard.seq, 0);
      await assert.rejects(() => sSeq.saveDocument({
        type: 'excalidraw',
        version: 2,
        elements: [{ type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }, { type: 'BAD', x: 0, y: 0 }],
      }), /not one of/);
      assert.equal(sSeq.seq, 0);
      assert.equal(sSeq.doc.appState.fremionBoard.seq, 0);

      // 2. Duplicate frame ID rejected
      await sSeq.addFrame16x9({ id: 'dup_f', name: 'One' });
      await assert.rejects(() => sSeq.addFrame16x9({ id: 'dup_f', name: 'Two' }), /already exists/);
      await assert.rejects(() => sSeq.upsertElements([], { addFrame: { id: 'dup_f', name: 'Three' } }), /already exists/);

      // 3. Updating existing element honors caller author/draft/authorName/note unless overridden per-element
      await sSeq.upsertElements([{ id: 'h1', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }], {
        author: 'human',
        draft: false,
        authorName: 'Alice',
      });
      const agentEdit = await sSeq.upsertElements([{ id: 'h1', type: 'rectangle', x: 50, y: 0, width: 100, height: 100 }], {
        author: 'agent',
        draft: true,
        authorName: 'Bot',
        note: 'Moved box',
      });
      assert.deepEqual(agentEdit.board.elements.find((e) => e.id === 'h1').customData.fremionBoard, {
        author: 'agent',
        draft: true,
        authorName: 'Bot',
        note: 'Moved box',
        frameIndex: null,
      });
      const humanAcceptEdit = await sSeq.upsertElements([{ id: 'h1', type: 'rectangle', x: 60, y: 0, width: 100, height: 100 }], {
        author: 'human',
        draft: false,
        authorName: 'Alice',
      });
      assert.equal(humanAcceptEdit.board.elements.find((e) => e.id === 'h1').customData.fremionBoard.author, 'human');
      assert.equal(humanAcceptEdit.board.elements.find((e) => e.id === 'h1').customData.fremionBoard.draft, false);

      // 4. Serialized mutation queue prevents rollback split-brain when first concurrent write fails
      const sConc = new BoardStore(scenePath);
      await sConc.load();
      const origPersist = sConc._persistDoc.bind(sConc);
      let callNum = 0;
      sConc._persistDoc = async (doc) => {
        const n = ++callNum;
        if (n === 1) {
          await new Promise((r) => setTimeout(r, 30));
          throw new Error('SIMULATED_DISK_FULL');
        }
        return await origPersist(doc);
      };
      const [r1, r2] = await Promise.all([
        sConc.upsertElements([{ id: 'c1', type: 'rectangle', x: 1, y: 1, width: 10, height: 10 }]).catch((err) => ({ err: err.message })),
        sConc.upsertElements([{ id: 'c2', type: 'rectangle', x: 2, y: 2, width: 10, height: 10 }]).catch((err) => ({ err: err.message })),
      ]);
      assert.equal(r1.err, 'SIMULATED_DISK_FULL');
      assert.equal(r2.err, undefined);
      assert.equal(r2.board.elements.some((e) => e.id === 'c1'), false);
      assert.equal(r2.board.elements.some((e) => e.id === 'c2'), true);
      assert.deepEqual(
        sConc.getSnapshot().board.elements.map((e) => e.id),
        r2.board.elements.map((e) => e.id),
      );
    });
  });

  it('compiles board.excalidraw 1-way into runnable ESM under scenes/ and refuses overwrite without overwrite: true', async () => {
    await withTempDir('fremion-board-compile-', async (dir) => {
      const fakeScenes = path.join(dir, 'scenes');
      await fs.mkdir(fakeScenes, { recursive: true });
      const sceneDir = path.join(fakeScenes, 'src-board');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');

      const store = new BoardStore(scenePath, { repoRoot: dir, scenesRoot: fakeScenes });
      await store.load();
      await store.upsertElements(makeAllNineElementTypes());

      // Containment rejections
      await assert.rejects(() => store.compileBoardToScene({ outPath: '../escape.js' }), /traversal/);
      await assert.rejects(() => store.compileBoardToScene({ outPath: 'out.mjs' }), /must end with "\.js"/);
      await assert.rejects(() => store.compileBoardToScene({ outPath: 'CON.js' }), /Windows reserved/);
      await assert.rejects(() => store.compileBoardToScene({ outPath: 'bad name.js' }), /whitespace/);
      await assert.rejects(() => store.compileBoardToScene({ outPath: 'a.js:ads' }), /alternate data stream/);

      const result = await store.compileBoardToScene({
        outPath: 'scenes/compiled/storyboard-scene.js',
        importFrom: INDEX_URL,
      });
      assert.equal(result.ok, true);
      assert.equal(result.relPath, 'scenes/compiled/storyboard-scene.js');
      assert.equal(result.elementCount, 9);
      assert.equal(result.frameCount, 1);
      assert.ok(result.durationInFrames > 0);

      // Verify syntax via node --check
      execFileSync(process.execPath, ['--check', result.outPath], { stdio: 'pipe' });

      // Verify module imports cleanly
      const mod = await import(`${pathToFileURL(result.outPath).href}?t=${process.hrtime.bigint()}`);
      assert.equal(typeof mod.setup, 'function');
      assert.equal(mod.width, 1920);
      assert.equal(mod.height, 1080);

      // Refuse overwrite without overwrite: true
      await assert.rejects(
        () => store.compileBoardToScene({ outPath: 'scenes/compiled/storyboard-scene.js', importFrom: INDEX_URL }),
        /Refusing to overwrite/,
      );

      // Explicit overwrite: true succeeds
      const overwritten = await store.compileBoardToScene({
        outPath: 'scenes/compiled/storyboard-scene.js',
        overwrite: true,
        importFrom: INDEX_URL,
      });
      assert.equal(overwritten.ok, true);

      // Cross-OS CI fix: canonicalizePath resolves existing ancestors + non-existent trailing segments
      const canonNonExistent = canonicalizePath(path.join(fakeScenes, 'future', 'nested', 'out.js'));
      assert.equal(canonNonExistent, path.join(canonicalizePath(fakeScenes), 'future', 'nested', 'out.js'));

      // Simulate mismatched alias vs canonical path via directory symlink / junction
      const aliasRoot = path.join(dir, 'repo-alias');
      let aliasOk = false;
      try {
        fsSync.symlinkSync(dir, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
        aliasOk = true;
      } catch {
        // OS/FS denies symlink/junction
      }
      if (aliasOk) {
        const aliasScenes = path.join(aliasRoot, 'scenes');
        const aliasStore = new BoardStore(path.join(aliasScenes, 'src-board', 'scene.js'), {
          repoRoot: aliasRoot,
          scenesRoot: aliasScenes,
        });
        await aliasStore.load();
        await aliasStore.upsertElements(makeAllNineElementTypes());
        const aliasResult = await aliasStore.compileBoardToScene({
          outPath: 'scenes/compiled/alias-scene.js',
          importFrom: INDEX_URL,
        });
        assert.equal(aliasResult.relPath, 'scenes/compiled/alias-scene.js', 'relPath must keep scenes/ prefix even under alias/canonical mismatch');
        assert.equal(
          canonicalizePath(path.join(aliasScenes, 'compiled', 'does-not-exist-yet.js')),
          canonicalizePath(path.join(fakeScenes, 'compiled', 'does-not-exist-yet.js')),
        );
      }

      // Cross-OS CI fix: corrupted board loadError must NOT leak full host OS absolute path
      const badDir = path.join(fakeScenes, 'bad-json-dir');
      await fs.mkdir(badDir, { recursive: true });
      const badScene = path.join(badDir, 'scene.js');
      await fs.writeFile(badScene, makeTestSceneSource('bad-json'), 'utf8');
      await fs.writeFile(path.join(badDir, BOARD_FILENAME), '{corrupt', 'utf8');
      const badStore = new BoardStore(badScene, { repoRoot: dir, scenesRoot: fakeScenes });
      await assert.rejects(() => badStore.load());
      assert.ok(badStore.loadError.includes(BOARD_FILENAME));
      assert.equal(badStore.loadError.includes(badDir), false, `loadError must not leak full host OS path: ${badStore.loadError}`);
    });
  });

  it('enforces ALL Hostile QA BoardStore hardening fixes (#1,#2,#4,#5,#6,#8,#9,#10,#11,#12,#16,#17,#19,#22,#23,#24)', async () => {
    await withTempDir('fremion-board-hqa-', async (dir) => {
      const fakeScenes = path.join(dir, 'scenes');
      const sceneDirA = path.join(fakeScenes, 'scene-a');
      const sceneDirB = path.join(fakeScenes, 'scene-b');
      await fs.mkdir(sceneDirA, { recursive: true });
      await fs.mkdir(sceneDirB, { recursive: true });
      const sceneA = path.join(sceneDirA, 'scene.js');
      const sceneB = path.join(sceneDirB, 'scene.js');
      await fs.writeFile(sceneA, makeTestSceneSource('a'), 'utf8');
      await fs.writeFile(sceneB, makeTestSceneSource('b'), 'utf8');

      // #1: Intra-directory symlink & hardlink rejected in resolveBoardPath
      const realBoard = path.join(sceneDirA, 'real.excalidraw');
      await fs.writeFile(realBoard, JSON.stringify(createEmptyBoardDocument()), 'utf8');
      const intraLink = path.join(sceneDirA, BOARD_FILENAME);
      let symOk = false;
      try {
        fsSync.symlinkSync(realBoard, intraLink);
        symOk = true;
      } catch {
        // OS denies symlink creation
      }
      if (symOk) {
        assert.throws(() => resolveBoardPath(sceneA), /symbolic link/i);
        await fs.unlink(intraLink);
      }

      const hardTarget = path.join(dir, 'hard-target.excalidraw');
      await fs.writeFile(hardTarget, JSON.stringify(createEmptyBoardDocument()), 'utf8');
      const hardBoard = path.join(sceneDirA, BOARD_FILENAME);
      let hardOk = false;
      try {
        fsSync.linkSync(hardTarget, hardBoard);
        hardOk = true;
      } catch {
        // FS denies hardlink
      }
      if (hardOk) {
        assert.throws(() => resolveBoardPath(sceneA), /hardlink/i);
        await fs.unlink(hardBoard);
      }

      // #17: Trailing dot / space NTFS segment rejected in compile target
      const store = new BoardStore(sceneA, { repoRoot: dir, scenesRoot: fakeScenes });
      await store.load();
      assert.throws(() => store._resolveCompileTarget('scenes/bad./out.js', fakeScenes), /ending with "\." or space/);
      assert.throws(() => store._resolveCompileTarget('scenes/bad /out.js', fakeScenes), /whitespace|ending with/);

      // #1: Hardlink rejected in _resolveCompileTarget
      const compileHardSrc = path.join(dir, 'hl.js');
      const compileHardDst = path.join(fakeScenes, 'hl.js');
      await fs.writeFile(compileHardSrc, 'export default {};\n', 'utf8');
      let compileHardOk = false;
      try {
        fsSync.linkSync(compileHardSrc, compileHardDst);
        compileHardOk = true;
      } catch {
        // skip if OS denies
      }
      if (compileHardOk) {
        assert.throws(() => store._resolveCompileTarget('scenes/hl.js', fakeScenes), /hardlink/i);
        await fs.unlink(compileHardDst);
      }

      // #4: Coordinate & dimension bounds
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'c1', type: 'rectangle', x: 2e6, y: 0, width: 10, height: 10 }],
      }), /\[-1000000, 1000000\]/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'c2', type: 'rectangle', x: 0, y: 0, width: 2e6, height: 10 }],
      }), /\[0, 1000000\]/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'c3', type: 'line', x: 0, y: 0, points: [[0, 0], [0, -2e6]] }],
      }), /\[-1000000, 1000000\]/);

      // #5: seq and version safe-integer saturation guard
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [], appState: { fremionBoard: { seq: BOARD_MAX_SAFE_COUNTER + 1 } },
      }), /integer in \[0/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [], appState: { fremionBoard: { seq: 1.5 } },
      }), /integer in \[0/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'v1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: BOARD_MAX_SAFE_COUNTER + 1 }],
      }), /version must be an integer/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'v2', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 1.5 }],
      }), /version must be an integer/);

      // #8: files MIME allowlist, base64 prefix, counts & customData string caps
      const validPngUrl = 'data:image/png;base64,iVBORw0KGgo=';
      const okFilesDoc = validateBoardDocument({
        type: 'excalidraw',
        version: 2,
        elements: [],
        files: { img1: { id: 'img1', mimeType: 'image/png', dataURL: validPngUrl } },
      });
      assert.equal(okFilesDoc.files.img1.mimeType, 'image/png');
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [], files: { svg: { mimeType: 'image/svg+xml', dataURL: 'data:image/svg+xml;base64,PHN2Zz4=' } },
      }), /mimeType must be one of/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [], files: { mismatch: { mimeType: 'image/png', dataURL: 'data:image/jpeg;base64,/9j/' } },
      }), /matching mimeType/);
      const tooManyFiles = {};
      for (let i = 0; i < 65; i++) tooManyFiles[`f${i}`] = { mimeType: 'image/png', dataURL: validPngUrl };
      assert.throws(() => validateBoardDocument({ type: 'excalidraw', version: 2, elements: [], files: tooManyFiles }), /maximum entry count/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'g65', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, groupIds: Array.from({ length: 65 }, (_, i) => `g${i}`) }],
      }), /groupIds exceeds maximum length/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'b129', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, boundElements: Array.from({ length: 129 }, (_, i) => ({ id: `e${i}`, type: 'arrow' })) }],
      }), /boundElements exceeds maximum length/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'p_big', type: 'freedraw', x: 0, y: 0, points: [[0, 0]], pressures: Array.from({ length: 10_001 }, () => 0.5) }],
      }), /pressures exceeds maximum length/);
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw', version: 2, elements: [{ id: 'cd_big', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: { blob: 'x'.repeat(8001) } }],
      }), /maximum string length/);

      // #23: accent: 'amber' preserved in normalizeBoardMeta; invalid accent rejected
      assert.equal(normalizeBoardMeta({ accent: 'amber' }).accent, 'amber');
      assert.throws(() => normalizeBoardMeta({ accent: 'neon-pink' }), /"blue" or "amber"/);

      // #2 & #19: forceAuthor/forceDraft + strict typing
      await assert.rejects(() => store.upsertElements([], 'not-an-obj'), /plain object/);
      await assert.rejects(() => store.upsertElements([], { note: 123 }), /note must be a string/);
      await assert.rejects(() => store.acceptDrafts(null, { note: 456 }), /note must be a string/);
      await assert.rejects(() => store.acceptDrafts(null, 'bad'), /plain object/);
      await assert.rejects(() => store.addFrame16x9({ draft: 'false' }), /draft must be a boolean/);
      await assert.rejects(() => store.addFrame16x9({ draft: false, forceAuthor: 'agent', forceDraft: true }), /non-draft frame/);
      await assert.rejects(
        () => store.addFrame16x9({ author: ' human ', forceAuthor: 'agent', forceDraft: true }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.upsertElements([], { author: ' human ', forceAuthor: 'agent', forceDraft: true }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.upsertElements([], { addFrame: { author: ' human ' }, forceAuthor: 'agent', forceDraft: true }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.upsertElements([{ id: 'x1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: { fremionBoard: { author: ' human ' } } }], { forceAuthor: 'agent', forceDraft: true }),
        (err) => err.statusCode === 403,
      );
      await assert.rejects(
        () => store.upsertElements([{ id: 'x1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: { fremionBoard: { draft: false } } }], { forceAuthor: 'agent', forceDraft: true }),
        /draft to false/,
      );

      // #8: Empty base64 dataURL payload rejected
      assert.throws(() => validateBoardDocument({
        type: 'excalidraw',
        version: 2,
        elements: [],
        files: { empty_img: { mimeType: 'image/png', dataURL: 'data:image/png;base64,' } },
      }), /valid base64 data URL/);

      // #5: Runtime saturation at exact BOARD_MAX_SAFE_COUNTER preserves doc/seq/undo/redo stacks
      const satDir = path.join(dir, 'sat-scene');
      await fs.mkdir(satDir, { recursive: true });
      const satScene = path.join(satDir, 'scene.js');
      await fs.writeFile(satScene, makeTestSceneSource('sat'), 'utf8');
      const satStore = new BoardStore(satScene);
      await satStore.load();
      await satStore.upsertElements([{ id: 's_el', type: 'rectangle', x: 0, y: 0, width: 20, height: 20 }], { author: 'agent', draft: true });
      const satDoc = satStore.getSnapshot().board;
      satDoc.appState.fremionBoard.seq = BOARD_MAX_SAFE_COUNTER;
      await assert.rejects(() => satStore.saveDocument(satDoc), (err) => err.statusCode === 409 && /saturated/.test(err.message));
      satStore.seq = BOARD_MAX_SAFE_COUNTER;
      satStore.doc.appState.fremionBoard.seq = BOARD_MAX_SAFE_COUNTER;
      const undoBefore = satStore.canUndo;
      const redoBefore = satStore.canRedo;
      const docBefore = structuredClone(satStore.getSnapshot().board);
      await assert.rejects(() => satStore.undo(), (err) => err.statusCode === 409 && /saturated/.test(err.message));
      assert.equal(satStore.canUndo, undoBefore);
      assert.equal(satStore.canRedo, redoBefore);
      assert.deepEqual(satStore.getSnapshot().board, docBefore);
      satStore._redoStack.push(structuredClone(docBefore));
      await assert.rejects(() => satStore.redo(), (err) => err.statusCode === 409 && /saturated/.test(err.message));
      assert.equal(satStore._redoStack.length, 1);
      assert.deepEqual(satStore.getSnapshot().board, docBefore);
      satStore._redoStack.length = 0;
      await assert.rejects(() => satStore.acceptDrafts(), (err) => err.statusCode === 409 && /saturated/.test(err.message));
      assert.equal(satStore.getSnapshot().draftCount, 1);
      await assert.rejects(
        () => satStore.upsertElements([{ id: 's_el2', type: 'rectangle', x: 1, y: 1, width: 10, height: 10 }]),
        (err) => err.statusCode === 409 && /saturated/.test(err.message),
      );
      assert.equal(satStore.getSnapshot().board.elements.length, 1);

      // #9: Duplicate new IDs in a single batch + collision with addFrame.id -> 409
      await assert.rejects(
        () => store.upsertElements([
          { id: 'batch_dup', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
          { id: 'batch_dup', type: 'rectangle', x: 20, y: 0, width: 10, height: 10 },
        ]),
        (err) => err.statusCode === 409 && /Duplicate element id/.test(err.message),
      );
      await assert.rejects(
        () => store.upsertElements(
          [{ id: 'frame_col', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }],
          { addFrame: { id: 'frame_col', name: 'Collision' } },
        ),
        (err) => err.statusCode === 409 && /Duplicate element id/.test(err.message),
      );

      // #10: Type mutation rejected
      await store.upsertElements([{ id: 'typed_1', type: 'rectangle', x: 0, y: 0, width: 100, height: 50 }]);
      await assert.rejects(
        () => store.upsertElements([{ id: 'typed_1', type: 'text', x: 0, y: 0, text: 'oops' }]),
        (err) => err.statusCode === 400 && /Cannot change element type/.test(err.message),
      );

      // #11: deleteElements scrubs dangling references
      await store.upsertElements([
        { id: 'box_del', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
        { id: 'box_keep', type: 'rectangle', x: 200, y: 0, width: 100, height: 100, boundElements: [{ id: 'box_del', type: 'arrow' }] },
        { id: 'arr_keep', type: 'arrow', x: 100, y: 50, points: [[0, 0], [100, 0]], startBinding: { elementId: 'box_del', focus: 0, gap: 4 }, endBinding: { elementId: 'box_keep', focus: 0, gap: 4 } },
        { id: 'txt_keep', type: 'text', x: 10, y: 10, text: 'hi', containerId: 'box_del', frameId: 'box_del' },
      ]);
      const scrubbed = await store.deleteElements(['box_del']);
      const keptBox = scrubbed.board.elements.find((e) => e.id === 'box_keep');
      const keptArr = scrubbed.board.elements.find((e) => e.id === 'arr_keep');
      const keptTxt = scrubbed.board.elements.find((e) => e.id === 'txt_keep');
      assert.equal(keptBox.boundElements, null);
      assert.equal(keptArr.startBinding, null);
      assert.equal(keptArr.endBinding.elementId, 'box_keep');
      assert.equal(keptTxt.containerId, null);
      assert.equal(keptTxt.frameId, null);

      // #16 & #22: Compile empty board, draft visibility, float fps/width, missing src/index.js
      const emptyStore = new BoardStore(sceneB, { repoRoot: dir, scenesRoot: fakeScenes });
      await emptyStore.load();
      await assert.rejects(() => emptyStore.compileBoardToScene({ outPath: 'scenes/empty.js' }), /empty storyboard/);

      await store.upsertElements([{ id: 'draft_el', type: 'rectangle', x: 10, y: 10, width: 80, height: 60 }], { author: 'agent', draft: true });
      await assert.rejects(
        () => store.compileBoardToScene({ outPath: 'scenes/blocked.js', includeDrafts: false, importFrom: INDEX_URL }),
        (err) => err.statusCode === 409 && /unapproved draft/.test(err.message),
      );
      await assert.rejects(
        () => store.compileBoardToScene({ outPath: 'scenes/badfps.js', fps: 29.97, importFrom: INDEX_URL }),
        /fps must be an integer/,
      );
      await assert.rejects(
        () => store.compileBoardToScene({ outPath: 'scenes/missingidx.js' }),
        /missing.*index\.js/,
      );
      const compWarn = await store.compileBoardToScene({ outPath: 'scenes/warn.js', importFrom: INDEX_URL });
      assert.equal(compWarn.draftCount, 1);
      assert.deepEqual(compWarn.compiledDraftIds, ['draft_el']);
      assert.equal(compWarn.warning, 'unapproved-drafts');

      // #6 & #12: switchScene atomic state swap & degraded loadError on corrupt board.excalidraw
      const badSceneDir = path.join(fakeScenes, 'corrupt-scene');
      await fs.mkdir(badSceneDir, { recursive: true });
      const badScene = path.join(badSceneDir, 'scene.js');
      const badBoard = path.join(badSceneDir, BOARD_FILENAME);
      await fs.writeFile(badScene, makeTestSceneSource('corrupt'), 'utf8');
      await fs.writeFile(badBoard, '{broken json', 'utf8');

      // Atomic swap: failing path resolution keeps previous state untouched
      const prevScene = store.scenePath;
      await assert.rejects(() => store.switchScene(path.join(dir, 'no-such-dir', 'scene.js')), /not found/i);
      assert.equal(store.scenePath, prevScene);
      assert.equal(store.loadError, null);

      // Corrupt file puts store into degraded read-only state without wiping file
      const corruptSnap = await store.switchScene(badScene);
      assert.equal(corruptSnap.corrupted, true);
      assert.ok(store.loadError);
      assert.equal(store.isCorrupted, true);
      assert.equal(await fs.readFile(badBoard, 'utf8'), '{broken json');
      await assert.rejects(() => store.upsertElements([{ id: 'no', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }]), /read-only/);
      await assert.rejects(() => store.saveDocument(createEmptyBoardDocument()), /read-only/);
      await assert.rejects(() => store.compileBoardToScene({ outPath: 'scenes/x.js' }), /read-only/);

      // Recover explicitly with saveDocument({ recover: true })
      const recovered = await store.saveDocument(createEmptyBoardDocument(), { recover: true });
      assert.equal(recovered.loadError, null);
      assert.equal(store.isCorrupted, false);

      // #24: surrogate pair safe truncation (note with emoji at boundary)
      const emojiNote = `${'a'.repeat(1999)}😀tail`;
      await store.upsertElements([{ id: 'em1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }], { note: '' });
      const acc = await store.acceptDrafts(['em1'], { note: emojiNote });
      assert.equal(acc.acceptedCount, 0); // em1 wasn't draft
      await store.upsertElements([{ id: 'em2', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }], { author: 'agent', draft: true });
      const acc2 = await store.acceptDrafts(['em2'], { note: emojiNote });
      const savedNote = acc2.board.elements.find((e) => e.id === 'em2').customData.fremionBoard.note;
      assert.equal(savedNote.includes('\uFFFD'), false);
      assert.equal(savedNote.endsWith('\uD83D'), false); // never split high surrogate
    });
  });
});

describe('W11-M1: Shared pure-Canvas2D board-renderer.js', () => {
  it('remains 100% browser-safe (zero node:*, Math.random, Date.now, Georgia, unsafe DOM sinks, external URLs)', async () => {
    const rendererPath = path.join(REPO_ROOT, 'src', 'studio', 'ui', 'board-renderer.js');
    const src = await fs.readFile(rendererPath, 'utf8');
    assert.equal(/Math\.random\s*\(/.test(src), false);
    assert.equal(/Date\.now\s*\(/.test(src), false);
    assert.equal(/georgia/i.test(src), false);
    assert.equal(/innerHTML|outerHTML|document\.write|eval\s*\(|new\s+Function/.test(src), false);
    assert.equal(/https?:\/\//i.test(src), false);

    const importMatches = [...src.matchAll(/(?:import|export)\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of importMatches) {
      assert.equal(spec.startsWith('node:') || isBuiltin(spec), false, `Forbidden Node import ${spec}`);
    }
    assert.equal(BOARD_THEME.bg, '#060608');
  });

  it('computes bounds, resolves frames strictly, and renders all 9 types + AI draft pill + selection overlay', () => {
    const doc = {
      ...createEmptyBoardDocument(),
      elements: makeAllNineElementTypes('frame_1'),
    };
    const frames = resolveFrameList(doc);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].id, 'frame_1');

    const byIdx = computeFrameBounds(doc, '0');
    const byNum = computeFrameBounds(doc, 0);
    const byId = computeFrameBounds(doc, 'frame_1');
    assert.equal(byIdx.id, 'frame_1');
    assert.equal(byNum.id, 'frame_1');
    assert.equal(byId.id, 'frame_1');
    assert.equal(computeFrameBounds(doc, '99'), null);
    assert.equal(computeFrameBounds(doc, '01'), null);
    assert.equal(computeFrameBounds(doc, 'nonexistent'), null);

    // Rotated arrow AABB must reflect rotation around element center
    const rotatedArrowBounds = computeBoardBounds({
      type: 'excalidraw',
      version: 2,
      elements: [{
        id: 'rot_arrow',
        type: 'arrow',
        x: 100,
        y: 100,
        width: 200,
        height: 0,
        angle: Math.PI / 2,
        points: [[0, 0], [200, 0]],
      }],
    });
    assert.ok(rotatedArrowBounds.height >= 199 && rotatedArrowBounds.height <= 201, `Expected rotated arrow height ~200, got ${rotatedArrowBounds.height}`);
    assert.ok(rotatedArrowBounds.width <= 2, `Expected rotated arrow width ~1, got ${rotatedArrowBounds.width}`);

    const boardBounds = computeBoardBounds(doc);
    assert.equal(boardBounds.empty, false);
    assert.ok(boardBounds.width >= 1920);
    assert.ok(boardBounds.height >= 1080);

    const emptyBounds = computeBoardBounds(createEmptyBoardDocument());
    assert.equal(emptyBounds.empty, true);
    assert.equal(emptyBounds.width, 1920);
    assert.equal(emptyBounds.height, 1080);

    const { ctx, ops, texts } = makeFakeCanvasContext();
    const info = renderBoardCanvas(ctx, doc, {
      width: 1280,
      height: 720,
      frameRef: 'all',
      selectedIds: ['el_rect'],
      hoverId: 'el_ellipse',
      showSelectionOverlay: true,
      showDraftBadges: true,
      images: new Map(), // force safe placeholder branch
    });
    assert.equal(info.frameCount, 1);
    assert.equal(info.elementCount, 9);
    assert.ok(ops.some((o) => o[0] === 'ellipse'), 'Expected ellipse draw call');
    assert.ok(ops.some((o) => o[0] === 'quadraticCurveTo'), 'Expected freedraw smooth curve');
    assert.ok(ops.some((o) => o[0] === 'rotate'), 'Expected rotation transform');
    assert.ok(texts.includes('#1'), 'Expected frame index badge #1');
    assert.ok(texts.includes('AI'), 'Expected AI draft pill badge');
    assert.ok(texts.some((t) => t.includes('Phân cảnh mở đầu'.normalize('NFC'))), 'Expected NFC Vietnamese frame title');
    assert.ok(texts.some((t) => t.includes('Định lý'.normalize('NFC'))), 'Expected NFC Vietnamese multiline text');

    assert.throws(
      () => renderBoardCanvas(ctx, doc, { width: 1280, height: 720, frameRef: 'missing' }),
      /not found/i,
    );
  });

  it('guards drawDotGrid DoS, clips single-frame renders, wraps Vietnamese text, handles rotation/pressure/scale/zero-length arrows (#4,#14,#15,#23)', () => {
    // #4: drawDotGrid DoS guard with extreme zoom/view transform must terminate swiftly and cap dots
    const gridCtx = makeFakeCanvasContext();
    renderBoardCanvas(gridCtx.ctx, { ...createEmptyBoardDocument(), appState: { gridSize: 8 } }, {
      width: 1280,
      height: 720,
      viewTransform: { x: 1e18, y: -1e18, zoom: 1e-12 },
    });
    const dotRects = gridCtx.ops.filter((o) => o[0] === 'fillRect').length;
    assert.ok(dotRects <= 50_001, `Expected capped dot count, got ${dotRects}`);

    // #14: Single-frame clip excludes adjacent frame & its elements while keeping target frame header visible
    const twoFrameDoc = {
      ...createEmptyBoardDocument(),
      elements: [
        { id: 'f0', type: 'frame', name: 'Một'.repeat(60), x: 0, y: 0, width: 1920, height: 1080, strokeColor: '#F5F5F7' },
        { id: 'f1', type: 'frame', name: 'FRAME_TWO_SECRET', x: 2080, y: 0, width: 1920, height: 1080 },
        { id: 'in_f0', type: 'text', x: 100, y: 100, width: 200, height: 200, text: 'Đây là một câu tiếng Việt rất dài cần tự động xuống dòng'.normalize('NFC'), fontSize: 28, frameId: 'f0' },
        { id: 'in_f1', type: 'text', x: 2100, y: 100, width: 200, height: 100, text: 'SECRET_ADJACENT_ELEMENT', fontSize: 28, frameId: 'f1' },
        { id: 'zero_arr', type: 'arrow', x: 300, y: 300, points: [[0, 0], [0, 0]], endArrowhead: 'triangle', frameId: 'f0' },
        { id: 'dot_line', type: 'line', x: 350, y: 350, points: [[0, 0]], frameId: 'f0' },
        { id: 'fd_press', type: 'freedraw', x: 400, y: 400, points: [[0, 0], [40, 10], [80, -10]], pressures: [0.2, 1.0, 2.0], strokeWidth: 3, frameId: 'f0' },
        { id: 'img_flip', type: 'image', x: 500, y: 500, width: 100, height: 80, fileId: 'img_flip_id', scale: [-1, 1], name: 'VERY_LONG_IMAGE_FILENAME_FOR_TRUNCATION_TEST.png', frameId: 'f0' },
        { id: 'img_ph', type: 'image', x: 640, y: 500, width: 100, height: 80, scale: [-1, 1], name: 'VERY_LONG_IMAGE_FILENAME_FOR_TRUNCATION_TEST.png', frameId: 'f0' },
      ],
    };

    const single = makeFakeCanvasContext();
    const singleInfo = renderBoardCanvas(single.ctx, twoFrameDoc, {
      width: 1280,
      height: 720,
      frameRef: 0,
      padding: 40,
      images: new Map([['img_flip_id', { fake: true }]]),
    });
    assert.ok(single.ops.some((o) => o[0] === 'clip'), 'Expected clip() on single-frame capture');
    assert.equal(single.texts.some((t) => t.includes('FRAME_TWO_SECRET')), false);
    assert.equal(single.texts.some((t) => t.includes('SECRET_ADJACENT_ELEMENT')), false);
    assert.ok(single.texts.some((t) => t.includes('…')), 'Expected ellipsis truncation on long title/image label');
    // Text wrapped into multiple fillText lines
    const wrappedCount = single.texts.filter((t) => t.includes('Việt') || t.includes('dòng') || t.includes('xuống')).length;
    assert.ok(wrappedCount >= 1);
    assert.ok(single.ops.some((o) => o[0] === 'arc'), 'Expected dot for 1-point line');
    assert.ok(single.ops.some((o) => o[0] === 'scale' && o[1] === -1), 'Expected flip scale for image');
    // Intentional #F5F5F7 border preserved (not remapped to #3F3F46)
    assert.ok(single.ops.some((o) => o[0] === 'stroke' && o[1] === '#F5F5F7'));
    assert.ok(singleInfo.viewY >= 0 || singleInfo.bounds.y * singleInfo.zoom + singleInfo.viewY >= -1);

    // #15: Small 160x90 frame header reserve keeps top badge within canvas
    const tiny = makeFakeCanvasContext();
    const tinyInfo = renderBoardCanvas(tiny.ctx, twoFrameDoc, { width: 160, height: 90, frameRef: 0, padding: 0 });
    const headerScreenTop = tinyInfo.bounds.y * tinyInfo.zoom + tinyInfo.viewY;
    assert.ok(headerScreenTop >= -0.5, `Header badge clipped at 160x90: top=${headerScreenTop}`);

    // #15: Rotated frame bounds reflect angle
    const rotDoc = {
      ...createEmptyBoardDocument(),
      elements: [{ id: 'rf', type: 'frame', name: 'Rot', x: 0, y: 0, width: 1000, height: 500, angle: Math.PI / 2 }],
    };
    const rfb = computeFrameBounds(rotDoc, 0);
    assert.ok(rfb.width >= 499 && rfb.width <= 501, `Expected rotated frame width ~500, got ${rfb.width}`);
    assert.ok(rfb.height >= 999 && rfb.height <= 1001, `Expected rotated frame height ~1000, got ${rfb.height}`);

    // #15: Rotated arrow with points not starting at (0,0) uses true points bbox center consistently
    const offArrowDoc = {
      ...createEmptyBoardDocument(),
      elements: [{ id: 'oa', type: 'arrow', x: 100, y: 100, width: 0, height: 0, angle: Math.PI / 2, points: [[50, 0], [250, 0]] }],
    };
    const oaBounds = computeBoardBounds(offArrowDoc);
    assert.ok(oaBounds.height >= 199 && oaBounds.height <= 201);
    assert.ok(oaBounds.width <= 2);
  });
});

describe('W11-M1: Studio HTTP Board REST/SSE Endpoints & Auth', () => {
  it('serves /board-renderer.js, enforces CSRF/Origin/agentToken, emits board-updated SSE, and validates capture.png params', async () => {
    await withTempDir('fremion-studio-board-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');
      const registryPath = path.join(dir, 'sessions.json');
      const compileRel = `scenes/_w11m1_tmp_${process.pid}/compiled-board.js`;
      const compileAbsDir = path.join(REPO_ROOT, 'scenes', `_w11m1_tmp_${process.pid}`);

      const srv = await launchStudio(scenePath, {
        port: 0,
        host: '127.0.0.1',
        watch: false,
        sessionRegistryPath: registryPath,
      });

      try {
        // 1. Static /board-renderer.js route with nosniff + no-store
        const jsRes = await fetch(`${srv.url}/board-renderer.js`);
        assert.equal(jsRes.status, 200);
        assert.equal(jsRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(jsRes.headers.get('cache-control'), 'no-store');
        assert.ok((await jsRes.text()).includes('renderBoardCanvas'));

        // 2. Host header enforcement
        await new Promise((resolve, reject) => {
          const req = http.request(
            { host: '127.0.0.1', port: srv.port, path: '/api/board', method: 'GET', headers: { Host: `evil.example.com:${srv.port}` } },
            (res) => {
              assert.equal(res.statusCode, 403);
              res.resume();
              res.on('end', resolve);
            },
          );
          req.on('error', reject);
          req.end();
        });

        // 3. Auth checks on mutations
        assert.equal((await fetch(`${srv.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ elements: [] }),
        })).status, 403);
        assert.equal((await fetch(`${srv.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': 'bad-token-1234' },
          body: JSON.stringify({ elements: [] }),
        })).status, 403);

        // 4. Listen to SSE board-updated
        const sseEvents = [];
        const sseAbort = new AbortController();
        const ssePromise = (async () => {
          const res = await fetch(`${srv.url}/api/events`, { signal: sseAbort.signal });
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const blocks = buf.split('\n\n');
            buf = blocks.pop() || '';
            for (const block of blocks) {
              const evMatch = /^event:\s*(.+)$/m.exec(block);
              const dataMatch = /^data:\s*(.+)$/m.exec(block);
              if (evMatch && dataMatch) {
                sseEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
              }
            }
          }
        })().catch(() => {});
        await new Promise((r) => setTimeout(r, 80));

        // 5. GET /api/board
        const getInit = await (await fetch(`${srv.url}/api/board`)).json();
        assert.equal(getInit.ok, true);
        assert.equal(getInit.board.elements.length, 0);

        // 6. POST /api/board/draw via agentToken defaults draft: true
        const drawAgent = await fetch(`${srv.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({
            addFrame: { id: 'f_intro', name: 'Mở đầu'.normalize('NFD') },
            elements: [
              { id: 't_title', type: 'text', x: 200, y: 180, width: 500, height: 80, text: 'Xin chào'.normalize('NFD'), fontSize: 40, frameId: 'f_intro' },
            ],
          }),
        });
        assert.equal(drawAgent.status, 200);
        const drawAgentJson = await drawAgent.json();
        assert.equal(drawAgentJson.frames.length, 1);
        assert.equal(drawAgentJson.draftCount, 2); // frame + text both draft: true
        assert.equal(drawAgentJson.board.elements[0].customData.fremionBoard.author, 'agent');
        assert.equal(drawAgentJson.board.elements[0].customData.fremionBoard.draft, true);

        // 7. POST /api/board/accept-drafts via CSRF token (human)
        const acceptRes = await fetch(`${srv.url}/api/board/accept-drafts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
          body: JSON.stringify({}),
        });
        assert.equal(acceptRes.status, 200);
        const acceptJson = await acceptRes.json();
        assert.equal(acceptJson.acceptedCount, 2);
        assert.equal(acceptJson.draftCount, 0);

        // 8. Undo / Redo round-trip
        const undoRes = await fetch(`${srv.url}/api/board/undo`, {
          method: 'POST',
          headers: { 'X-Fremion-Token': srv.csrfToken },
        });
        assert.equal(undoRes.status, 200);
        assert.equal((await undoRes.json()).draftCount, 2);

        const redoRes = await fetch(`${srv.url}/api/board/redo`, {
          method: 'POST',
          headers: { 'X-Fremion-Token': srv.csrfToken },
        });
        assert.equal(redoRes.status, 200);
        assert.equal((await redoRes.json()).draftCount, 0);

        // 9. POST /api/board/save
        const saveDoc = structuredClone(acceptJson.board);
        saveDoc.elements.push({ id: 'r_box', type: 'rectangle', x: 200, y: 320, width: 300, height: 140, frameId: 'f_intro' });
        const saveRes = await fetch(`${srv.url}/api/board/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
          body: JSON.stringify(saveDoc),
        });
        assert.equal(saveRes.status, 200);
        assert.equal((await saveRes.json()).board.elements.length, 3);

        // 10. POST /api/board/compile
        const compRes = await fetch(`${srv.url}/api/board/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ outPath: compileRel }),
        });
        assert.equal(compRes.status, 200);
        const compJson = await compRes.json();
        assert.equal(compJson.ok, true);
        assert.equal(compJson.relPath, compileRel);
        execFileSync(process.execPath, ['--check', compJson.outPath], { stdio: 'pipe' });

        // Duplicate compile without overwrite -> 409
        const dupCompRes = await fetch(`${srv.url}/api/board/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ outPath: compileRel }),
        });
        assert.equal(dupCompRes.status, 409);

        // Compile rejects importFrom injection -> 400
        const injectCompRes = await fetch(`${srv.url}/api/board/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ outPath: compileRel, overwrite: true, importFrom: 'data:text/javascript,console.log(1);//' }),
        });
        assert.equal(injectCompRes.status, 400);

        // Agent token cannot impersonate human author role OR draft: false -> 403
        const spoofRes = await fetch(`${srv.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({
            author: { role: 'human', name: 'FakeDirector' },
            elements: [{ id: 'sp1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }],
          }),
        });
        assert.equal(spoofRes.status, 403);

        for (const badAgentBody of [
          { draft: false, elements: [] },
          { addFrame: { id: 'badf', draft: false }, elements: [] },
          { addFrame: { id: 'badf2', author: 'human' }, elements: [] },
          { elements: [{ id: 'sp2', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: { fremionBoard: { draft: false } } }] },
          { elements: [{ id: 'sp3', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: { fremionBoard: { author: 'human' } } }] },
          { elements: [{ id: 'sp4', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, customData: { fremionBoard: { author: ' human ' } } }] },
          { addFrame: { id: 'badf3', author: ' human ' }, elements: [] },
        ]) {
          const r = await fetch(`${srv.url}/api/board/draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
            body: JSON.stringify(badAgentBody),
          });
          assert.equal(r.status, 403, `Expected 403 for agent body ${JSON.stringify(badAgentBody)}`);
        }

        // #2: Updating previously human element via agentToken forces author: 'agent', draft: true
        const agentTouch = await fetch(`${srv.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({
            elements: [{ id: 'r_box', type: 'rectangle', x: 210, y: 320, width: 300, height: 140 }],
          }),
        });
        assert.equal(agentTouch.status, 200);
        const touchedEl = (await agentTouch.json()).board.elements.find((e) => e.id === 'r_box');
        assert.equal(touchedEl.customData.fremionBoard.author, 'agent');
        assert.equal(touchedEl.customData.fremionBoard.draft, true);

        // #3: Human-only endpoints reject agentToken with 403
        for (const ep of ['/api/board/save', '/api/board/undo', '/api/board/redo', '/api/board/accept-drafts']) {
          const r = await fetch(`${srv.url}${ep}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
            body: JSON.stringify({}),
          });
          assert.equal(r.status, 403, `Expected 403 on human-only endpoint ${ep}`);
        }

        // #3: Compile with overwrite: true rejects agentToken with 403
        const agentOverwrite = await fetch(`${srv.url}/api/board/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ outPath: compileRel, overwrite: true }),
        });
        assert.equal(agentOverwrite.status, 403);

        // #20: POST /api/board/save rejects extra keys when using { board }
        const saveExtra = await fetch(`${srv.url}/api/board/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
          body: JSON.stringify({ board: saveDoc, unexpected: true }),
        });
        assert.equal(saveExtra.status, 400);

        // #18: Strict CSP header on /__board-capture.html
        const capHtmlRes = await fetch(`${srv.url}/__board-capture.html`);
        assert.equal(capHtmlRes.status, 200);
        const csp = capHtmlRes.headers.get('content-security-policy') || '';
        assert.ok(csp.includes("default-src 'self'"), `Expected strict CSP, got "${csp}"`);

        // #6: HTTP scene switch to corrupted board.excalidraw surfaces boardError & enters degraded 500/409 mode
        const corruptRelDir = `_w11m1_corrupt_${process.pid}`;
        const corruptDir = path.join(REPO_ROOT, 'scenes', corruptRelDir);
        const corruptScenePath = path.join(corruptDir, 'scene.js');
        const corruptBoardPath = path.join(corruptDir, BOARD_FILENAME);
        await fs.mkdir(corruptDir, { recursive: true });
        await fs.writeFile(corruptScenePath, makeTestSceneSource('w11m1-corrupt-http'), 'utf8');
        await fs.writeFile(corruptBoardPath, '{invalid-json', 'utf8');
        try {
          const selRes = await fetch(`${srv.url}/api/scene/select`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
            body: JSON.stringify({ relPath: `scenes/${corruptRelDir}/scene.js` }),
          });
          assert.equal(selRes.status, 200);
          const selJson = await selRes.json();
          assert.ok(typeof selJson.boardError === 'string' && selJson.boardError.length > 0, `Expected boardError, got ${JSON.stringify(selJson)}`);

          const badGet = await fetch(`${srv.url}/api/board`);
          assert.equal(badGet.status, 500);
          const badGetJson = await badGet.json();
          assert.equal(badGetJson.ok, false);
          assert.equal(badGetJson.corrupted, true);
          assert.equal(badGetJson.error.includes(corruptDir), false, `API boardError must not leak full host OS path: ${badGetJson.error}`);

          // TOCTOU fix: GET /api/scene includes boardError
          const sceneMetaRes = await fetch(`${srv.url}/api/scene`);
          assert.equal(sceneMetaRes.status, 200);
          const sceneMetaJson = await sceneMetaRes.json();
          assert.ok(typeof sceneMetaJson.boardError === 'string' && sceneMetaJson.boardError.length > 0, 'GET /api/scene must include boardError');

          // Auth-safe reload: GET /api/board?reload=1 MUST stay strictly read-only, POST /api/board/reload rejects agentToken (403)
          await fs.writeFile(corruptBoardPath, JSON.stringify(createEmptyBoardDocument()), 'utf8');
          const readonlyGet = await fetch(`${srv.url}/api/board?reload=1`);
          assert.equal(readonlyGet.status, 500, 'GET /api/board?reload=1 must remain strictly read-only');
          const agentReload = await fetch(`${srv.url}/api/board/reload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
            body: '{}',
          });
          assert.equal(agentReload.status, 403, 'POST /api/board/reload must reject agentToken');
          const humanReload = await fetch(`${srv.url}/api/board/reload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
            body: '{}',
          });
          assert.equal(humanReload.status, 200, 'POST /api/board/reload must succeed for human CSRF token');
          const sceneMetaCleared = await (await fetch(`${srv.url}/api/scene`)).json();
          assert.equal(sceneMetaCleared.boardError, null);

          // Re-corrupt to verify mutations blocked with 409 while degraded
          await fs.writeFile(corruptBoardPath, '{invalid-json', 'utf8');
          const reCorruptReload = await fetch(`${srv.url}/api/board/reload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
            body: '{}',
          });
          assert.equal(reCorruptReload.status, 500);

          // Mutations blocked with 409 while degraded
          const blockedDraw = await fetch(`${srv.url}/api/board/draw`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
            body: JSON.stringify({ elements: [] }),
          });
          assert.equal(blockedDraw.status, 409);

          // Recover cleanly via POST /api/board/save with { board, recover: true }
          const recRes = await fetch(`${srv.url}/api/board/save`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
            body: JSON.stringify({ board: createEmptyBoardDocument(), recover: true }),
          });
          assert.equal(recRes.status, 200);
          const okGet = await fetch(`${srv.url}/api/board`);
          assert.equal(okGet.status, 200);
          assert.equal((await okGet.json()).loadError, null);

          // #6 + #12: Scene switch to a hardlinked board.excalidraw fails atomically with 403 (zero split-brain)
          const hlRelDir = `_w11m1_hardlink_${process.pid}`;
          const hlDir = path.join(REPO_ROOT, 'scenes', hlRelDir);
          const hlScenePath = path.join(hlDir, 'scene.js');
          const hlBoardPath = path.join(hlDir, BOARD_FILENAME);
          const hlTarget = path.join(hlDir, 'hardlink-target.excalidraw');
          await fs.mkdir(hlDir, { recursive: true });
          await fs.writeFile(hlScenePath, makeTestSceneSource('w11m1-hl-http'), 'utf8');
          await fs.writeFile(hlTarget, JSON.stringify(createEmptyBoardDocument()), 'utf8');
          let httpHardOk = false;
          try {
            fsSync.linkSync(hlTarget, hlBoardPath);
            httpHardOk = true;
          } catch {
            // OS/FS denies hardlinks
          }
          try {
            if (httpHardOk) {
              const prevSceneId = (await (await fetch(`${srv.url}/api/health`)).json()).id;
              const prevBoardPath = srv.boardStore.boardPath;
              const hlRes = await fetch(`${srv.url}/api/scene/select`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': srv.csrfToken },
                body: JSON.stringify({ relPath: `scenes/${hlRelDir}/scene.js` }),
              });
              assert.equal(hlRes.status, 403);
              const afterSceneId = (await (await fetch(`${srv.url}/api/health`)).json()).id;
              assert.equal(afterSceneId, prevSceneId, 'Active scene must not change when board preflight fails');
              assert.equal(srv.boardStore.boardPath, prevBoardPath, 'BoardStore must remain on previous scene');
            }
          } finally {
            await fs.rm(hlDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
          }
        } finally {
          await fs.rm(corruptDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }

        // 11. capture.png validation (no Chrome launched)
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?width=50`)).status, 400);
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?width=9999`)).status, 400);
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?height=10`)).status, 400);
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?height=9999`)).status, 400);
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?width=abc`)).status, 400);
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?frame=99`)).status, 404);
        assert.equal((await fetch(`${srv.url}/api/board/capture.png?frame=no_such_frame`)).status, 404);

        await new Promise((r) => setTimeout(r, 80));
        sseAbort.abort();
        await ssePromise;

        const boardReasons = new Set(
          sseEvents.filter((e) => e.event === 'board-updated').map((e) => e.data.reason),
        );
        for (const r of ['draw', 'accept-drafts', 'undo', 'redo', 'save', 'compile']) {
          assert.ok(boardReasons.has(r), `Expected SSE board-updated reason "${r}", got ${[...boardReasons].join(', ')}`);
        }
      } finally {
        await srv.close();
        await fs.rm(compileAbsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
      assert.equal((await listStudioSessions({ registryPath })).length, 0);
    });
  });
});

describe('W11-M1: MCP Server (`10` resources, `46` tools, storyboard + project + character motion + compositor + graph tools)', () => {
  it('exposes fremion://board, fremion://projects, fremion://character-motion, fremion://compositor & fremion://graph (10 resources) and 46 tools with version 1.13.0, handling live stdio + mock PNG image block', async () => {
    assert.equal(MCP_SERVER_INFO.version, '1.13.0');
    assert.equal(MCP_RESOURCES.length, 10);
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://board'));
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://projects'));
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://character-motion'));
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://compositor'));
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://graph'));
    assert.equal(MCP_TOOLS.length, 46);
    for (const name of ['studio_board_get', 'studio_board_draw', 'studio_board_capture_png', 'studio_board_compile']) {
      assert.ok(MCP_TOOLS.some((t) => t.name === name), `Missing MCP tool ${name}`);
    }

    // Verify studio_board_capture_png binary -> base64 image block + error handling with mock HTTP server
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const mockSrv = http.createServer((req, res) => {
      if (req.url?.startsWith('/api/board/capture.png?frame=0')) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': fakePng.byteLength });
        res.end(fakePng);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'frame not found' }));
    });
    await new Promise((resolve) => mockSrv.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const mockPort = mockSrv.address().port;
    try {
      const dispatcher = createMcpDispatcher({ url: `http://127.0.0.1:${mockPort}`, agentToken: 'tok_mock_123456' });
      const okRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_board_capture_png', arguments: { frame: 0, width: 640, height: 360 } },
      });
      assert.equal(okRes.result.isError, undefined);
      assert.equal(okRes.result.content[0].type, 'image');
      assert.equal(okRes.result.content[0].mimeType, 'image/png');
      assert.equal(okRes.result.content[0].data, fakePng.toString('base64'));
      assert.equal(okRes.result.content[1].type, 'text');

      const errRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'studio_board_capture_png', arguments: { frame: 'missing' } },
      });
      assert.equal(errRes.result.isError, true);
      assert.match(errRes.result.content[0].text, /404/);

      // #7: Strict inputSchema validation rejects stringified booleans, unknown args, range/enum violations
      const badOverwrite = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'studio_board_compile', arguments: { outPath: 'scenes/x.js', overwrite: 'false' } },
      });
      assert.equal(badOverwrite.error?.code, -32602);
      assert.match(badOverwrite.error.message, /boolean/);

      const badDraft = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'studio_board_draw', arguments: { draft: 'false' } },
      });
      assert.equal(badDraft.error?.code, -32602);
      assert.match(badDraft.error.message, /boolean/);

      const badExtra = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'studio_board_get', arguments: { sneaky: 1 } },
      });
      assert.equal(badExtra.error?.code, -32602);

      const badWidth = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'studio_board_capture_png', arguments: { width: 10 } },
      });
      assert.equal(badWidth.error?.code, -32602);
    } finally {
      await new Promise((resolve) => mockSrv.close(resolve));
    }

    // #21: expectBinary rejects non-PNG Content-Type and bad PNG magic bytes
    const badBinarySrv = http.createServer((req, res) => {
      if (req.url?.includes('frame=badct')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>not png</html>');
        return;
      }
      if (req.url?.includes('frame=spoofct')) {
        res.writeHead(200, { 'Content-Type': 'text/image/png' });
        res.end(fakePng);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from('NOT_A_PNG_MAGIC_BYTES'));
    });
    await new Promise((resolve) => badBinarySrv.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const badBinPort = badBinarySrv.address().port;
    try {
      const dispatcher = createMcpDispatcher({ url: `http://127.0.0.1:${badBinPort}`, agentToken: 'tok_mock_123456' });
      const badCtRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'studio_board_capture_png', arguments: { frame: 'badct' } },
      });
      assert.equal(badCtRes.result?.isError, true);
      assert.match(badCtRes.result.content[0].text, /image\/png/i);

      const badMagicRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'studio_board_capture_png', arguments: { frame: 'badmagic' } },
      });
      assert.equal(badMagicRes.result?.isError, true);
      assert.match(badMagicRes.result.content[0].text, /magic bytes/i);

      const spoofCtRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'studio_board_capture_png', arguments: { frame: 'spoofct' } },
      });
      assert.equal(spoofCtRes.result?.isError, true);
      assert.match(spoofCtRes.result.content[0].text, /image\/png/i);
    } finally {
      await new Promise((resolve) => badBinarySrv.close(resolve));
    }

    // Real stdio MCP server against live Studio
    await withTempDir('fremion-mcp-board-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');
      const registryPath = path.join(dir, 'sessions.json');
      const compileRel = `scenes/_w11m1_mcp_${process.pid}/scene.js`;
      const compileAbsDir = path.join(REPO_ROOT, 'scenes', `_w11m1_mcp_${process.pid}`);

      const srv = await launchStudio(scenePath, {
        port: 0,
        host: '127.0.0.1',
        watch: false,
        sessionRegistryPath: registryPath,
      });

      const mcpBin = path.join(REPO_ROOT, 'bin', 'fremion-mcp.js');
      const child = spawn(process.execPath, [mcpBin], {
        cwd: REPO_ROOT,
        env: { ...process.env, FREMION_SESSION_REGISTRY: registryPath },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const pending = new Map();
      let buf = '';
      let stderrBuf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.id !== undefined && pending.has(msg.id)) {
            const { resolve } = pending.get(msg.id);
            pending.delete(msg.id);
            resolve(msg);
          }
        }
      });
      child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });

      let seq = 0;
      const rpc = (method, params) => new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => reject(new Error(`Timeout on ${method}; stderr=${stderrBuf}`)), 10_000);
        pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m); } });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

      try {
        await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'w11m1', version: '1.0.0' } });
        const listRes = await rpc('resources/list');
        assert.equal(listRes.result.resources.length, 10);
        const listTools = await rpc('tools/list');
        assert.equal(listTools.result.tools.length, 46);

        const drawRes = await rpc('tools/call', {
          name: 'studio_board_draw',
          arguments: {
            addFrame: { id: 'mcp_f1', name: 'Cảnh MCP'.normalize('NFD') },
            elements: [{ id: 'mcp_r1', type: 'rectangle', x: 100, y: 100, width: 240, height: 120, frameId: 'mcp_f1' }],
          },
        });
        const drawn = JSON.parse(drawRes.result.content[0].text);
        assert.equal(drawn.draftCount, 2); // defaults draft=true!

        const getRes = await rpc('tools/call', { name: 'studio_board_get', arguments: {} });
        assert.equal(JSON.parse(getRes.result.content[0].text).frames.length, 1);

        const readRes = await rpc('resources/read', { uri: 'fremion://board' });
        assert.equal(JSON.parse(readRes.result.contents[0].text).frames[0].id, 'mcp_f1');

        const compRes = await rpc('tools/call', {
          name: 'studio_board_compile',
          arguments: { outPath: compileRel },
        });
        assert.equal(JSON.parse(compRes.result.content[0].text).ok, true);

        child.stdin.end();
        const code = await new Promise((r) => child.once('close', r));
        assert.equal(code, 0, `stderr=${stderrBuf}`);
      } finally {
        if (!child.killed && child.exitCode === null) child.kill();
        await srv.close();
        await fs.rm(compileAbsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });
  });
});
