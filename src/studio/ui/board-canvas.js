/**
 * Fremion Browser Studio — Interactive Infinite Storyboard Canvas UI (`W11-M2`, `ADR-050`)
 *
 * Pure browser ESM, zero node built-in imports, zero unseeded RNG or wall-clock calls,
 * bundled offline fonts only, zero external URLs, strictly safe DOM node construction,
 * and strict `.normalize('NFC')` on all user-facing strings.
 *
 * Reuses `renderBoardCanvas`, `computeBoardBounds`, `computeFrameBounds`, `resolveFrameList`,
 * and `BOARD_THEME` directly from `/board-renderer.js`.
 */

import {
  BOARD_THEME,
  getFrameHeaderLayout,
  renderBoardCanvas,
  computeBoardBounds,
  computeFrameBounds,
  resolveFrameList,
} from '/board-renderer.js';
import { t, normalizeNfc } from '/i18n.js';

function getSvgNs() {
  return document.querySelector('svg')?.namespaceURI || '';
}
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4.0;
const DEFAULT_FRAME_W = 1920;
const DEFAULT_FRAME_H = 1080;
const DEFAULT_FRAME_GAP = 160;

const TOOL_DEFS = Object.freeze([
  { id: 'select', key: 'V', labelKey: 'board.tool.select' },
  { id: 'hand', key: 'H', labelKey: 'board.tool.hand' },
  { id: 'frame', key: 'G', labelKey: 'board.tool.frame' },
  { id: 'rectangle', key: 'R', labelKey: 'board.tool.rectangle' },
  { id: 'ellipse', key: 'O', labelKey: 'board.tool.ellipse' },
  { id: 'diamond', key: 'D', labelKey: 'board.tool.diamond' },
  { id: 'line', key: 'L', labelKey: 'board.tool.line' },
  { id: 'arrow', key: 'A', labelKey: 'board.tool.arrow' },
  { id: 'text', key: 'T', labelKey: 'board.tool.text' },
  { id: 'freedraw', key: 'F', labelKey: 'board.tool.freedraw' },
]);

const STROKE_SWATCHES = Object.freeze([
  '#F5F5F7',
  '#A1A1AA',
  '#52525B',
  '#EAB308',
  '#60A5FA',
  '#F87171',
  '#14B8A6',
]);

const FILL_SWATCHES = Object.freeze([
  'transparent',
  '#0E0E12',
  '#18181F',
  '#27272A',
  '#3A2D0B',
  '#0B1D33',
]);

const STROKE_WIDTHS = Object.freeze([1, 2, 4]);
const SNAP_CYCLE = Object.freeze([0, 10, 20]);
const RESIZE_HANDLE_IDS = Object.freeze(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);

function nfc(val) {
  return normalizeNfc(val);
}

function clamp(val, lo, hi) {
  if (!Number.isFinite(val)) return lo;
  return val < lo ? lo : (val > hi ? hi : val);
}

function cloneJson(val) {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val));
}

function createEmptyDoc() {
  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio-board',
    elements: [],
    appState: {
      viewBackgroundColor: BOARD_THEME.bg,
      gridSize: 20,
      fremionBoard: {
        formatVersion: 1,
        frameWidth: DEFAULT_FRAME_W,
        frameHeight: DEFAULT_FRAME_H,
        seq: 0,
      },
    },
    files: {},
  };
}

function makeSvgIcon(toolId) {
  const svgNs = getSvgNs();
  const svg = svgNs ? document.createElementNS(svgNs, 'svg') : document.createElement('svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('fm-board-ico');

  const add = (tag, attrs) => {
    const el = svgNs ? document.createElementNS(svgNs, tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    svg.appendChild(el);
    return el;
  };

  if (toolId === 'select') {
    add('path', { d: 'M4 2.5L14 9.2L9.3 10.1L7.2 14.8L4 2.5Z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linejoin': 'round' });
  } else if (toolId === 'hand') {
    add('path', { d: 'M6 9V4.8a1 1 0 0 1 2 0V8M8 8V3.8a1 1 0 0 1 2 0V8M10 8V4.6a1 1 0 0 1 2 0V9.5M12 6.8a1 1 0 0 1 2 0V11c0 2.5-1.8 4.2-4.2 4.2H8.4c-1.5 0-2.6-.7-3.4-2L3.3 10.6a1 1 0 0 1 1.6-1.1L6 11', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  } else if (toolId === 'frame') {
    add('rect', { x: '2.5', y: '4', width: '13', height: '10', rx: '1', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' });
    add('line', { x1: '5', y1: '2.5', x2: '5', y2: '15.5', stroke: 'currentColor', 'stroke-width': '1.1', opacity: '0.6' });
    add('line', { x1: '13', y1: '2.5', x2: '13', y2: '15.5', stroke: 'currentColor', 'stroke-width': '1.1', opacity: '0.6' });
  } else if (toolId === 'rectangle') {
    add('rect', { x: '3', y: '4', width: '12', height: '10', rx: '1', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' });
  } else if (toolId === 'ellipse') {
    add('ellipse', { cx: '9', cy: '9', rx: '6', ry: '4.8', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' });
  } else if (toolId === 'diamond') {
    add('polygon', { points: '9,2.8 15.2,9 9,15.2 2.8,9', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linejoin': 'round' });
  } else if (toolId === 'line') {
    add('line', { x1: '3', y1: '14.5', x2: '15', y2: '3.5', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
  } else if (toolId === 'arrow') {
    add('line', { x1: '3', y1: '14.5', x2: '14.2', y2: '4', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
    add('path', { d: 'M9.5 3.6H14.5V8.6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  } else if (toolId === 'text') {
    add('path', { d: 'M4 4.2H14M9 4.2V14.2M6.5 14.2H11.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
  } else if (toolId === 'freedraw') {
    add('path', { d: 'M3 12.5C5.2 6.5 7.5 14 10 8C11.5 4.8 13 6 15 4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
  }
  return svg;
}

function getElementMetrics(el) {
  const x = Number.isFinite(el?.x) ? el.x : 0;
  const y = Number.isFinite(el?.y) ? el.y : 0;
  let w = Math.max(0, Number.isFinite(el?.width) ? el.width : 0);
  let h = Math.max(0, Number.isFinite(el?.height) ? el.height : 0);

  if ((el?.type === 'line' || el?.type === 'arrow' || el?.type === 'freedraw') && Array.isArray(el.points) && el.points.length > 0) {
    let minPx = Infinity;
    let minPy = Infinity;
    let maxPx = -Infinity;
    let maxPy = -Infinity;
    for (const pt of el.points) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const wx = x + (Number.isFinite(pt[0]) ? pt[0] : 0);
      const wy = y + (Number.isFinite(pt[1]) ? pt[1] : 0);
      if (wx < minPx) minPx = wx;
      if (wy < minPy) minPy = wy;
      if (wx > maxPx) maxPx = wx;
      if (wy > maxPy) maxPy = wy;
    }
    if (Number.isFinite(minPx)) {
      return {
        x: minPx,
        y: minPy,
        w: Math.max(0, maxPx - minPx),
        h: Math.max(0, maxPy - minPy),
        cx: (minPx + maxPx) * 0.5,
        cy: (minPy + maxPy) * 0.5,
        rawX: x,
        rawY: y,
        hasPoints: true,
      };
    }
  }

  if (el?.type === 'text' && (w === 0 || h === 0)) {
    const fontSize = Math.max(8, Number.isFinite(el.fontSize) ? el.fontSize : 28);
    const lines = nfc(el.text || '').split('\n');
    const maxLen = lines.reduce((acc, line) => Math.max(acc, Array.from(line).length), 1);
    if (w === 0) w = maxLen * fontSize * 0.58;
    if (h === 0) h = Math.max(1, lines.length) * fontSize * Math.max(0.8, Number.isFinite(el.lineHeight) ? el.lineHeight : 1.25);
  }

  return {
    x,
    y,
    w,
    h,
    cx: x + w * 0.5,
    cy: y + h * 0.5,
    rawX: x,
    rawY: y,
    hasPoints: false,
  };
}

function getElementAabb(el) {
  const m = getElementMetrics(el);
  const angle = Number.isFinite(el?.angle) ? el.angle : 0;
  if (angle === 0) {
    return { minX: m.x, minY: m.y, maxX: m.x + m.w, maxY: m.y + m.h, cx: m.cx, cy: m.cy, width: m.w, height: m.h };
  }
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const rw = m.w * cos + m.h * sin;
  const rh = m.w * sin + m.h * cos;
  return {
    minX: m.cx - rw * 0.5,
    minY: m.cy - rh * 0.5,
    maxX: m.cx + rw * 0.5,
    maxY: m.cy + rh * 0.5,
    cx: m.cx,
    cy: m.cy,
    width: rw,
    height: rh,
  };
}

function rotatePoint(px, py, cx, cy, angle) {
  if (!angle) return { x: px, y: py };
  const dx = px - cx;
  const dy = py - cy;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    x: cx + dx * c - dy * s,
    y: cy + dx * s + dy * c,
  };
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return Math.hypot(px - x1, py - y1);
  const proj = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (x1 + proj * dx), py - (y1 + proj * dy));
}

function buildHandleMap(el, zoom) {
  const m = getElementMetrics(el);
  const angle = Number.isFinite(el?.angle) ? el.angle : 0;
  const inv = 1 / Math.max(0.05, zoom);
  const pad = Math.max(3, 6 * inv);
  const left = m.x - pad;
  const right = m.x + m.w + pad;
  const top = m.y - pad;
  const bottom = m.y + m.h + pad;
  const midX = (left + right) * 0.5;
  const midY = (top + bottom) * 0.5;
  const rotDist = Math.max(18, 28 * inv);

  const localPts = {
    nw: { x: left, y: top },
    n: { x: midX, y: top },
    ne: { x: right, y: top },
    e: { x: right, y: midY },
    se: { x: right, y: bottom },
    s: { x: midX, y: bottom },
    sw: { x: left, y: bottom },
    w: { x: left, y: midY },
    rot: { x: midX, y: top - rotDist },
  };
  const out = {};
  for (const [k, pt] of Object.entries(localPts)) {
    out[k] = rotatePoint(pt.x, pt.y, m.cx, m.cy, angle);
  }
  return { points: out, metrics: m, angle, pad, left, right, top, bottom, midX, midY };
}

function sanitizeCompileOutPath(raw) {
  const clean = nfc(raw).trim().replace(/\\/g, '/');
  if (!clean) return { ok: false, key: 'board.compileErrRequired' };
  if (
    clean.includes('\0')
    || /%00/i.test(clean)
    || /%2e%2e/i.test(clean)
    || /\/\//.test(clean)
    || /\s/.test(clean)
    || /(?:^|\/)\.\.(?:\/|$)/.test(clean)
    || !clean.startsWith('scenes/')
    || !clean.endsWith('.js')
    || clean.length <= 'scenes/.js'.length
    || clean.includes(':')
  ) {
    return { ok: false, key: 'board.compileErrOutPath' };
  }
  return { ok: true, value: clean };
}

function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const selector = [
    'a[href]:not([aria-disabled="true"]):not([tabindex="-1"])',
    'button:not(:disabled):not([tabindex="-1"])',
    'input:not(:disabled):not([type="hidden"]):not([tabindex="-1"])',
    'select:not(:disabled):not([tabindex="-1"])',
    'textarea:not(:disabled):not([tabindex="-1"])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll(selector)).filter((el) => {
    if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false;
    if (el.closest?.('[hidden]')) return false;
    const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(el)
      : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
    return true;
  });
}

function trapModalTab(ev, dialogEl) {
  const focusables = getFocusableElements(dialogEl);
  if (focusables.length === 0) {
    ev.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!dialogEl.contains(active)) {
    ev.preventDefault();
    (ev.shiftKey ? last : first).focus();
    return;
  }
  if (ev.shiftKey && active === first) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && active === last) {
    ev.preventDefault();
    first.focus();
  }
}

function isValidPointPair(pt) {
  return Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]);
}

function sanitizeSceneId(raw) {
  return nfc(raw || '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9_.\-\u00C0-\u024F\u1E00-\u1EFF]/g, '')
    .slice(0, 80);
}

function computeDefaultCompilePath(sceneRelPath) {
  const raw = nfc(sceneRelPath || '').trim().replace(/\\/g, '/');
  const base = raw
    ? raw.replace(/^scenes\//, '').replace(/\/scene\.js$/i, '').replace(/\.js$/i, '')
    : 'storyboard';
  const slug = base.split('/').filter(Boolean).pop() || 'storyboard';
  const safeSlug = slug.replace(/[^A-Za-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'storyboard';
  return {
    outPath: `scenes/${safeSlug}-board/scene.js`,
    sceneId: `${safeSlug}-board`,
  };
}

function isEditableElement(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

export class BoardCanvasController {
  constructor(opts = {}) {
    this.rootEl = opts.rootEl ?? null;
    this.buildHeaders = typeof opts.buildHeaders === 'function' ? opts.buildHeaders : (() => ({ 'Content-Type': 'application/json' }));
    this.getSceneMeta = typeof opts.getSceneMeta === 'function' ? opts.getSceneMeta : (() => null);
    this.onHistoryChanged = typeof opts.onHistoryChanged === 'function' ? opts.onHistoryChanged : (() => {});
    this.onOpenCompiledScene = typeof opts.onOpenCompiledScene === 'function' ? opts.onOpenCompiledScene : null;
    this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : (() => {});

    this.active = false;
    this.doc = createEmptyDoc();
    this.frames = [];
    this.draftCount = 0;
    this.canUndo = false;
    this.canRedo = false;
    this.seq = 0;
    this.loadError = null;
    this._corrupted = false;

    this.camera = { x: 80, y: 80, zoom: 0.55 };
    this._hasFittedOnce = false;
    this.activeTool = 'select';
    this.snapGrid = 10;
    this.selectedIds = new Set();
    this.hoverId = null;

    this._defaults = {
      strokeColor: '#F5F5F7',
      backgroundColor: 'transparent',
      strokeWidth: 2,
      opacity: 100,
    };

    this._gesture = null;
    this._spaceHeld = false;
    this._editing = null;
    this._isInlineComposing = false;
    this._isTitleComposing = false;
    this._frameTitleCancelled = false;
    this._opacityRollbackDoc = null;
    this._pendingServerRefresh = false;
    this._clientIdSeq = 1;
    this._rafScheduled = false;
    this._renderRafId = null;
    this._animCameraRaf = null;
    this._toastTimer = null;
    this._activeToast = null;
    this._fetchSeq = 0;
    this._sceneGen = 0;
    this._loadPromise = null;
    this._mutationChain = Promise.resolve();
    this._inFlightLocalDraws = 0;
    this._compileResult = null;
    this._compileModalOpen = false;
    this._captureModalOpen = false;
    this._captureAbort = null;
    this._captureBlobUrl = null;
    this._captureState = 'idle';
    this._captureErrorInfo = null;
    this._ac = new AbortController();
    this._resizeObserver = null;
    this._prevFocus = null;

    this._dom = {};
    this._buildDom();
    this._bindEvents();
    this._syncToolbarUi();
    this._syncStyleBarUi();
    this._syncActionStripUi();
    this._syncFrameStripUi();
    this._syncCorruptedUi();
  }

  get isActive() {
    return this.active;
  }

  get isModalOpen() {
    return this._compileModalOpen || this._captureModalOpen;
  }

  get isEditing() {
    return Boolean(this._editing) || this._isInlineComposing || this._isTitleComposing;
  }

  get isCorrupted() {
    return this._corrupted;
  }

  getHistoryState() {
    return {
      canUndo: this.canUndo && !this._corrupted,
      canRedo: this.canRedo && !this._corrupted,
      seq: this.seq,
      draftCount: this.draftCount,
      corrupted: this._corrupted,
    };
  }

  _buildDom() {
    if (!this.rootEl) return;
    this.rootEl.textContent = '';

    // 1. Main Canvas Viewport
    const viewport = document.createElement('div');
    viewport.id = 'board-viewport';
    viewport.className = 'fm-board-viewport';

    const canvas = document.createElement('canvas');
    canvas.id = 'fm-board-canvas';
    canvas.className = 'fm-board-canvas';
    canvas.setAttribute('aria-label', t('board.ariaWorkspace'));
    viewport.appendChild(canvas);

    const inlineHost = document.createElement('div');
    inlineHost.id = 'board-inline-editor-host';
    inlineHost.className = 'fm-board-inline-host';
    viewport.appendChild(inlineHost);

    const emptyHint = document.createElement('div');
    emptyHint.id = 'board-empty-hint';
    emptyHint.className = 'fm-board-empty-hint';
    emptyHint.textContent = t('board.emptyHint');
    viewport.appendChild(emptyHint);

    // 2. Degraded Corrupted Banner (non-destructive, disables mutations)
    const corruptBanner = document.createElement('div');
    corruptBanner.id = 'board-corrupted-banner';
    corruptBanner.className = 'fm-board-corrupted-banner';
    corruptBanner.setAttribute('role', 'alert');
    corruptBanner.hidden = true;

    const corruptBody = document.createElement('div');
    corruptBody.className = 'fm-board-corrupted-content';
    const corruptTitle = document.createElement('div');
    corruptTitle.className = 'fm-board-corrupted-title';
    corruptTitle.textContent = t('board.corruptedTitle');
    const corruptDetail = document.createElement('div');
    corruptDetail.id = 'board-corrupted-detail';
    corruptDetail.className = 'fm-board-corrupted-detail';
    const corruptHint = document.createElement('div');
    corruptHint.className = 'fm-board-corrupted-hint';
    corruptHint.textContent = t('board.corruptedHint');
    corruptBody.appendChild(corruptTitle);
    corruptBody.appendChild(corruptDetail);
    corruptBody.appendChild(corruptHint);

    const reloadBtn = document.createElement('button');
    reloadBtn.id = 'board-reload-btn';
    reloadBtn.type = 'button';
    reloadBtn.className = 'fm-btn fm-btn-primary fm-btn-xs';
    reloadBtn.textContent = t('board.reloadBtn');

    corruptBanner.appendChild(corruptBody);
    corruptBanner.appendChild(reloadBtn);

    // 3. Left Floating Tool Rail
    const toolRail = document.createElement('div');
    toolRail.id = 'board-tool-rail';
    toolRail.className = 'fm-board-tool-rail';
    toolRail.setAttribute('role', 'toolbar');
    toolRail.setAttribute('aria-orientation', 'vertical');
    toolRail.setAttribute('aria-label', t('board.toolRailAria'));

    const toolButtons = new Map();
    for (const def of TOOL_DEFS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fm-board-tool-btn';
      btn.dataset.boardTool = def.id;
      btn.setAttribute('aria-pressed', String(def.id === this.activeTool));
      btn.setAttribute('aria-label', t(def.labelKey));
      btn.setAttribute('title', t(def.labelKey));
      btn.appendChild(makeSvgIcon(def.id));
      const keyBadge = document.createElement('span');
      keyBadge.className = 'fm-board-tool-key';
      keyBadge.textContent = def.key;
      keyBadge.setAttribute('aria-hidden', 'true');
      btn.appendChild(keyBadge);
      toolRail.appendChild(btn);
      toolButtons.set(def.id, btn);
    }

    // 4. Top-Center Contextual Style Bar
    const styleBar = document.createElement('div');
    styleBar.id = 'board-style-bar';
    styleBar.className = 'fm-board-style-bar';
    styleBar.setAttribute('role', 'toolbar');
    styleBar.setAttribute('aria-label', t('board.styleBarAria'));
    styleBar.hidden = true;

    const strokeGroup = document.createElement('div');
    strokeGroup.className = 'fm-board-style-group';
    const strokeLbl = document.createElement('span');
    strokeLbl.className = 'fm-board-style-label';
    strokeLbl.textContent = t('board.strokeColor');
    strokeGroup.appendChild(strokeLbl);
    const strokeBtns = [];
    for (const color of STROKE_SWATCHES) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'fm-board-swatch';
      sw.dataset.strokeColor = color;
      sw.setAttribute('aria-label', `${t('board.strokeColor')} ${color}`);
      sw.setAttribute('title', color);
      sw.style.backgroundColor = color;
      strokeGroup.appendChild(sw);
      strokeBtns.push(sw);
    }

    const fillGroup = document.createElement('div');
    fillGroup.className = 'fm-board-style-group';
    const fillLbl = document.createElement('span');
    fillLbl.className = 'fm-board-style-label';
    fillLbl.textContent = t('board.fillColor');
    fillGroup.appendChild(fillLbl);
    const fillBtns = [];
    for (const color of FILL_SWATCHES) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'fm-board-swatch';
      if (color === 'transparent') sw.classList.add('is-transparent');
      sw.dataset.fillColor = color;
      const lbl = color === 'transparent' ? t('board.fillTransparent') : color;
      sw.setAttribute('aria-label', `${t('board.fillColor')} ${lbl}`);
      sw.setAttribute('title', lbl);
      if (color !== 'transparent') sw.style.backgroundColor = color;
      fillGroup.appendChild(sw);
      fillBtns.push(sw);
    }

    const widthGroup = document.createElement('div');
    widthGroup.className = 'fm-board-style-group';
    const widthLbl = document.createElement('span');
    widthLbl.className = 'fm-board-style-label';
    widthLbl.textContent = t('board.strokeWidth');
    widthGroup.appendChild(widthLbl);
    const widthBtns = [];
    for (const w of STROKE_WIDTHS) {
      const wb = document.createElement('button');
      wb.type = 'button';
      wb.className = 'fm-btn fm-btn-xs fm-board-width-btn';
      wb.dataset.strokeWidth = String(w);
      wb.textContent = String(w);
      wb.setAttribute('aria-label', t('board.strokeWidthAria', { width: w }));
      wb.setAttribute('aria-pressed', 'false');
      widthGroup.appendChild(wb);
      widthBtns.push(wb);
    }

    const opacityGroup = document.createElement('div');
    opacityGroup.className = 'fm-board-style-group';
    const opacityLbl = document.createElement('span');
    opacityLbl.className = 'fm-board-style-label';
    opacityLbl.textContent = t('board.opacity');
    const opacitySlider = document.createElement('input');
    opacitySlider.id = 'board-opacity-slider';
    opacitySlider.type = 'range';
    opacitySlider.min = '10';
    opacitySlider.max = '100';
    opacitySlider.step = '5';
    opacitySlider.value = '100';
    opacitySlider.className = 'fm-board-opacity-slider';
    opacitySlider.setAttribute('aria-label', t('board.opacity'));
    const opacityVal = document.createElement('span');
    opacityVal.id = 'board-opacity-val';
    opacityVal.className = 'fm-board-opacity-val';
    opacityVal.textContent = '100%';
    opacityGroup.appendChild(opacityLbl);
    opacityGroup.appendChild(opacitySlider);
    opacityGroup.appendChild(opacityVal);

    const frameTitleGroup = document.createElement('div');
    frameTitleGroup.id = 'board-frame-title-group';
    frameTitleGroup.className = 'fm-board-style-group';
    frameTitleGroup.hidden = true;
    const frameTitleLbl = document.createElement('span');
    frameTitleLbl.className = 'fm-board-style-label';
    frameTitleLbl.textContent = t('board.frameTitleLabel');
    const frameTitleInput = document.createElement('input');
    frameTitleInput.id = 'board-frame-title-input';
    frameTitleInput.type = 'text';
    frameTitleInput.className = 'fm-board-frame-title-input';
    frameTitleInput.placeholder = t('board.frameTitlePlaceholder');
    frameTitleInput.setAttribute('aria-label', t('board.frameTitleLabel'));
    frameTitleGroup.appendChild(frameTitleLbl);
    frameTitleGroup.appendChild(frameTitleInput);

    const selActionsGroup = document.createElement('div');
    selActionsGroup.id = 'board-sel-actions-group';
    selActionsGroup.className = 'fm-board-style-group';
    selActionsGroup.hidden = true;
    const dupBtn = document.createElement('button');
    dupBtn.id = 'board-duplicate-btn';
    dupBtn.type = 'button';
    dupBtn.className = 'fm-btn fm-btn-xs';
    dupBtn.textContent = t('board.duplicate');
    const delBtn = document.createElement('button');
    delBtn.id = 'board-delete-btn';
    delBtn.type = 'button';
    delBtn.className = 'fm-btn fm-btn-xs fm-btn-danger';
    delBtn.textContent = t('board.delete');
    selActionsGroup.appendChild(dupBtn);
    selActionsGroup.appendChild(delBtn);

    styleBar.appendChild(strokeGroup);
    styleBar.appendChild(fillGroup);
    styleBar.appendChild(widthGroup);
    styleBar.appendChild(opacityGroup);
    styleBar.appendChild(frameTitleGroup);
    styleBar.appendChild(selActionsGroup);

    // 5. Top-Right Compact Action Strip
    const actionStrip = document.createElement('div');
    actionStrip.id = 'board-action-strip';
    actionStrip.className = 'fm-board-action-strip';
    actionStrip.setAttribute('role', 'toolbar');
    actionStrip.setAttribute('aria-label', t('board.actionStripAria'));

    const snapBtn = document.createElement('button');
    snapBtn.id = 'board-snap-btn';
    snapBtn.type = 'button';
    snapBtn.className = 'fm-btn fm-btn-xs';
    snapBtn.setAttribute('title', t('board.snapTitle'));

    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.id = 'board-zoom-out-btn';
    zoomOutBtn.type = 'button';
    zoomOutBtn.className = 'fm-btn fm-btn-xs fm-board-zoom-step';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.setAttribute('title', t('board.zoomOutTitle'));
    zoomOutBtn.setAttribute('aria-label', t('board.zoomOutTitle'));

    const zoomReadoutBtn = document.createElement('button');
    zoomReadoutBtn.id = 'board-zoom-readout-btn';
    zoomReadoutBtn.type = 'button';
    zoomReadoutBtn.className = 'fm-btn fm-btn-xs fm-board-zoom-readout';
    zoomReadoutBtn.textContent = '55%';
    zoomReadoutBtn.setAttribute('title', t('board.zoom100Title'));

    const zoomInBtn = document.createElement('button');
    zoomInBtn.id = 'board-zoom-in-btn';
    zoomInBtn.type = 'button';
    zoomInBtn.className = 'fm-btn fm-btn-xs fm-board-zoom-step';
    zoomInBtn.textContent = '+';
    zoomInBtn.setAttribute('title', t('board.zoomInTitle'));
    zoomInBtn.setAttribute('aria-label', t('board.zoomInTitle'));

    const fitBtn = document.createElement('button');
    fitBtn.id = 'board-fit-btn';
    fitBtn.type = 'button';
    fitBtn.className = 'fm-btn fm-btn-xs';
    fitBtn.textContent = t('board.fit');
    fitBtn.setAttribute('title', t('board.fitTitle'));

    const acceptBtn = document.createElement('button');
    acceptBtn.id = 'board-accept-drafts-btn';
    acceptBtn.type = 'button';
    acceptBtn.className = 'fm-btn fm-btn-xs fm-board-accept-btn';
    acceptBtn.setAttribute('title', t('board.acceptDraftsTitle'));
    acceptBtn.disabled = true;
    const acceptLbl = document.createElement('span');
    acceptLbl.className = 'fm-board-accept-label';
    acceptLbl.textContent = t('board.acceptDrafts');
    const acceptShort = document.createElement('span');
    acceptShort.className = 'fm-board-accept-short';
    acceptShort.setAttribute('aria-hidden', 'true');
    acceptShort.textContent = 'AI';
    const draftBadge = document.createElement('span');
    draftBadge.id = 'board-draft-badge';
    draftBadge.className = 'fm-board-draft-badge';
    draftBadge.textContent = '0';
    acceptBtn.setAttribute('aria-label', t('board.acceptDraftsAria', { count: 0 }));
    acceptBtn.appendChild(acceptLbl);
    acceptBtn.appendChild(acceptShort);
    acceptBtn.appendChild(draftBadge);

    const captureBtn = document.createElement('button');
    captureBtn.id = 'board-capture-btn';
    captureBtn.type = 'button';
    captureBtn.className = 'fm-btn fm-btn-xs';
    captureBtn.textContent = t('board.capturePng');
    captureBtn.setAttribute('title', t('board.capturePngTitle'));

    const compileBtn = document.createElement('button');
    compileBtn.id = 'board-compile-btn';
    compileBtn.type = 'button';
    compileBtn.className = 'fm-btn fm-btn-xs fm-btn-primary';
    compileBtn.textContent = t('board.compileBtn');
    compileBtn.setAttribute('title', t('board.compileBtnTitle'));

    actionStrip.appendChild(snapBtn);
    actionStrip.appendChild(zoomOutBtn);
    actionStrip.appendChild(zoomReadoutBtn);
    actionStrip.appendChild(zoomInBtn);
    actionStrip.appendChild(fitBtn);
    actionStrip.appendChild(acceptBtn);
    actionStrip.appendChild(captureBtn);
    actionStrip.appendChild(compileBtn);

    // 6. Bottom Frame Navigator Strip
    const frameStrip = document.createElement('div');
    frameStrip.id = 'board-frame-strip';
    frameStrip.className = 'fm-board-frame-strip';
    frameStrip.setAttribute('role', 'navigation');
    frameStrip.setAttribute('aria-label', t('board.frameNavAria'));

    const frameChips = document.createElement('div');
    frameChips.id = 'board-frame-chips';
    frameChips.className = 'fm-board-frame-chips';

    const addFrameBtn = document.createElement('button');
    addFrameBtn.id = 'board-add-frame-btn';
    addFrameBtn.type = 'button';
    addFrameBtn.className = 'fm-btn fm-btn-xs fm-board-add-frame-btn';
    addFrameBtn.textContent = t('board.addFrame');
    addFrameBtn.setAttribute('title', t('board.addFrameTitle'));

    frameStrip.appendChild(frameChips);
    frameStrip.appendChild(addFrameBtn);

    // 7. Non-intrusive Board Toast
    const toast = document.createElement('div');
    toast.id = 'board-toast';
    toast.className = 'fm-board-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.hidden = true;

    this.rootEl.appendChild(viewport);
    this.rootEl.appendChild(corruptBanner);
    this.rootEl.appendChild(toolRail);
    this.rootEl.appendChild(styleBar);
    this.rootEl.appendChild(actionStrip);
    this.rootEl.appendChild(frameStrip);
    this.rootEl.appendChild(toast);

    // 8. Honest 1-Way Compile -> Scene Modal
    const compileBackdrop = document.createElement('div');
    compileBackdrop.id = 'board-compile-modal-backdrop';
    compileBackdrop.className = 'fm-modal-backdrop fm-board-modal-backdrop';
    compileBackdrop.hidden = true;

    const compileDialog = document.createElement('div');
    compileDialog.id = 'board-compile-modal';
    compileDialog.className = 'fm-modal-dialog fm-board-compile-dialog';
    compileDialog.setAttribute('role', 'dialog');
    compileDialog.setAttribute('aria-modal', 'true');
    compileDialog.setAttribute('aria-labelledby', 'board-compile-modal-title');

    const compHeader = document.createElement('div');
    compHeader.className = 'fm-modal-header';
    const compTitle = document.createElement('h2');
    compTitle.id = 'board-compile-modal-title';
    compTitle.className = 'fm-modal-title';
    compTitle.textContent = t('board.compileTitle');
    const compCloseBtn = document.createElement('button');
    compCloseBtn.id = 'board-compile-close-btn';
    compCloseBtn.type = 'button';
    compCloseBtn.className = 'fm-btn fm-btn-xs';
    compCloseBtn.textContent = '×';
    compCloseBtn.setAttribute('aria-label', t('board.compileClose'));
    compHeader.appendChild(compTitle);
    compHeader.appendChild(compCloseBtn);

    const compBody = document.createElement('div');
    compBody.className = 'fm-modal-body';

    const oneWayBanner = document.createElement('div');
    oneWayBanner.id = 'board-compile-oneway-notice';
    oneWayBanner.className = 'fm-board-oneway-notice';
    oneWayBanner.textContent = t('board.compileOneWayNotice');

    const outField = document.createElement('label');
    outField.className = 'fm-modal-field';
    const outLbl = document.createElement('span');
    outLbl.className = 'fm-modal-label';
    outLbl.textContent = t('board.compileOutPathLabel');
    const outInput = document.createElement('input');
    outInput.id = 'board-compile-outpath';
    outInput.type = 'text';
    outInput.className = 'fm-modal-input';
    outInput.setAttribute('aria-describedby', 'board-compile-feedback');
    outInput.placeholder = t('board.compileOutPathPlaceholder');
    const outHint = document.createElement('span');
    outHint.className = 'fm-modal-hint';
    outHint.textContent = t('board.compileOutPathHint');
    outField.appendChild(outLbl);
    outField.appendChild(outInput);
    outField.appendChild(outHint);

    const idField = document.createElement('label');
    idField.className = 'fm-modal-field';
    const idLbl = document.createElement('span');
    idLbl.className = 'fm-modal-label';
    idLbl.textContent = t('board.compileSceneIdLabel');
    const idInput = document.createElement('input');
    idInput.id = 'board-compile-scene-id';
    idInput.type = 'text';
    idInput.className = 'fm-modal-input';
    idInput.placeholder = t('board.compileSceneIdPlaceholder');
    idField.appendChild(idLbl);
    idField.appendChild(idInput);

    const titleField = document.createElement('label');
    titleField.className = 'fm-modal-field';
    const titleLbl = document.createElement('span');
    titleLbl.className = 'fm-modal-label';
    titleLbl.textContent = t('board.compileTitleLabel');
    const titleInput = document.createElement('input');
    titleInput.id = 'board-compile-title';
    titleInput.type = 'text';
    titleInput.className = 'fm-modal-input';
    titleInput.placeholder = t('board.compileTitlePlaceholder');
    titleField.appendChild(titleLbl);
    titleField.appendChild(titleInput);

    const includeDraftsRow = document.createElement('label');
    includeDraftsRow.className = 'fm-export-check-row';
    const includeDraftsCheck = document.createElement('input');
    includeDraftsCheck.id = 'board-compile-include-drafts';
    includeDraftsCheck.type = 'checkbox';
    includeDraftsCheck.checked = true;
    const includeDraftsLbl = document.createElement('span');
    includeDraftsLbl.id = 'board-compile-include-drafts-label';
    includeDraftsLbl.textContent = t('board.compileIncludeDrafts', { count: 0 });
    includeDraftsRow.appendChild(includeDraftsCheck);
    includeDraftsRow.appendChild(includeDraftsLbl);

    const overwriteRow = document.createElement('label');
    overwriteRow.className = 'fm-export-check-row fm-board-overwrite-row';
    const overwriteCheck = document.createElement('input');
    overwriteCheck.id = 'board-compile-overwrite';
    overwriteCheck.type = 'checkbox';
    overwriteCheck.checked = false;
    const overwriteLbl = document.createElement('span');
    overwriteLbl.textContent = t('board.compileOverwrite');
    overwriteRow.appendChild(overwriteCheck);
    overwriteRow.appendChild(overwriteLbl);

    const compileFeedback = document.createElement('div');
    compileFeedback.id = 'board-compile-feedback';
    compileFeedback.className = 'fm-board-compile-feedback';
    compileFeedback.hidden = true;

    compBody.appendChild(oneWayBanner);
    compBody.appendChild(outField);
    compBody.appendChild(idField);
    compBody.appendChild(titleField);
    compBody.appendChild(includeDraftsRow);
    compBody.appendChild(overwriteRow);
    compBody.appendChild(compileFeedback);

    const compFooter = document.createElement('div');
    compFooter.className = 'fm-modal-footer';
    const openStageBtn = document.createElement('button');
    openStageBtn.id = 'board-compile-open-stage-btn';
    openStageBtn.type = 'button';
    openStageBtn.className = 'fm-btn fm-btn-primary';
    openStageBtn.textContent = t('board.compileOpenInStage');
    openStageBtn.hidden = true;
    const cancelBtn = document.createElement('button');
    cancelBtn.id = 'board-compile-cancel-btn';
    cancelBtn.type = 'button';
    cancelBtn.className = 'fm-btn';
    cancelBtn.textContent = t('board.compileCancel');
    const submitBtn = document.createElement('button');
    submitBtn.id = 'board-compile-submit-btn';
    submitBtn.type = 'button';
    submitBtn.className = 'fm-btn fm-btn-primary';
    submitBtn.textContent = t('board.compileSubmit');
    compFooter.appendChild(cancelBtn);
    compFooter.appendChild(submitBtn);
    compFooter.appendChild(openStageBtn);

    compileDialog.appendChild(compHeader);
    compileDialog.appendChild(compBody);
    compileDialog.appendChild(compFooter);
    compileBackdrop.appendChild(compileDialog);
    document.body.appendChild(compileBackdrop);

    // 9. Clean Inline Capture PNG Modal
    const captureBackdrop = document.createElement('div');
    captureBackdrop.id = 'board-capture-modal-backdrop';
    captureBackdrop.className = 'fm-modal-backdrop fm-board-modal-backdrop';
    captureBackdrop.hidden = true;

    const captureDialog = document.createElement('div');
    captureDialog.id = 'board-capture-modal';
    captureDialog.className = 'fm-modal-dialog fm-board-capture-dialog';
    captureDialog.setAttribute('role', 'dialog');
    captureDialog.setAttribute('aria-modal', 'true');
    captureDialog.setAttribute('aria-labelledby', 'board-capture-modal-title');

    const capHeader = document.createElement('div');
    capHeader.className = 'fm-modal-header';
    const capTitle = document.createElement('h2');
    capTitle.id = 'board-capture-modal-title';
    capTitle.className = 'fm-modal-title';
    capTitle.textContent = t('board.captureTitle');
    const capCloseBtn = document.createElement('button');
    capCloseBtn.id = 'board-capture-close-btn';
    capCloseBtn.type = 'button';
    capCloseBtn.className = 'fm-btn fm-btn-xs';
    capCloseBtn.textContent = '×';
    capCloseBtn.setAttribute('aria-label', t('board.captureClose'));
    capHeader.appendChild(capTitle);
    capHeader.appendChild(capCloseBtn);

    const capBody = document.createElement('div');
    capBody.className = 'fm-modal-body fm-board-capture-body';
    const capStatus = document.createElement('div');
    capStatus.id = 'board-capture-status';
    capStatus.className = 'fm-modal-hint';
    capStatus.textContent = t('board.captureLoading');
    const capImg = document.createElement('img');
    capImg.id = 'board-capture-img';
    capImg.className = 'fm-board-capture-img';
    capImg.alt = t('board.captureTitle');
    capBody.appendChild(capStatus);
    capBody.appendChild(capImg);

    const capFooter = document.createElement('div');
    capFooter.className = 'fm-modal-footer';
    const capRetryBtn = document.createElement('button');
    capRetryBtn.id = 'board-capture-retry-btn';
    capRetryBtn.type = 'button';
    capRetryBtn.className = 'fm-btn';
    capRetryBtn.textContent = t('board.captureRetry');
    capRetryBtn.hidden = true;
    const capDownloadLink = document.createElement('a');
    capDownloadLink.id = 'board-capture-download-link';
    capDownloadLink.className = 'fm-btn fm-btn-primary is-disabled';
    capDownloadLink.download = 'storyboard.png';
    capDownloadLink.setAttribute('aria-disabled', 'true');
    capDownloadLink.setAttribute('tabindex', '-1');
    capDownloadLink.textContent = t('board.captureDownload');
    capFooter.appendChild(capRetryBtn);
    capFooter.appendChild(capDownloadLink);

    captureDialog.appendChild(capHeader);
    captureDialog.appendChild(capBody);
    captureDialog.appendChild(capFooter);
    captureBackdrop.appendChild(captureDialog);
    document.body.appendChild(captureBackdrop);

    this._dom = {
      viewport,
      canvas,
      inlineHost,
      emptyHint,
      corruptBanner,
      corruptTitle,
      corruptDetail,
      corruptHint,
      reloadBtn,
      toolRail,
      toolButtons,
      styleBar,
      strokeLbl,
      strokeBtns,
      fillLbl,
      fillBtns,
      widthLbl,
      widthBtns,
      opacityLbl,
      opacitySlider,
      opacityVal,
      frameTitleGroup,
      frameTitleLbl,
      frameTitleInput,
      selActionsGroup,
      dupBtn,
      delBtn,
      actionStrip,
      snapBtn,
      zoomOutBtn,
      zoomReadoutBtn,
      zoomInBtn,
      fitBtn,
      acceptBtn,
      acceptLbl,
      draftBadge,
      captureBtn,
      compileBtn,
      frameStrip,
      frameChips,
      addFrameBtn,
      toast,
      compileBackdrop,
      compileDialog,
      compTitle,
      compCloseBtn,
      oneWayBanner,
      outLbl,
      outInput,
      outHint,
      idLbl,
      idInput,
      titleLbl,
      titleInput,
      includeDraftsCheck,
      includeDraftsLbl,
      overwriteCheck,
      overwriteLbl,
      compileFeedback,
      openStageBtn,
      cancelBtn,
      submitBtn,
      captureBackdrop,
      captureDialog,
      capTitle,
      capCloseBtn,
      capStatus,
      capImg,
      capRetryBtn,
      capDownloadLink,
    };
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };
    const {
      canvas,
      reloadBtn,
      toolRail,
      styleBar,
      opacitySlider,
      frameTitleInput,
      dupBtn,
      delBtn,
      snapBtn,
      zoomOutBtn,
      zoomReadoutBtn,
      zoomInBtn,
      fitBtn,
      acceptBtn,
      captureBtn,
      compileBtn,
      addFrameBtn,
      compileBackdrop,
      compCloseBtn,
      cancelBtn,
      submitBtn,
      openStageBtn,
      outInput,
      captureBackdrop,
      capCloseBtn,
      capRetryBtn,
      capDownloadLink,
    } = this._dom;

    if (!canvas) return;

    reloadBtn.addEventListener('click', () => {
      this.refresh({ fitIfEmpty: !this._hasFittedOnce, reload: true }).catch(() => {});
    }, sig);

    toolRail.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-board-tool]');
      if (!btn) return;
      this.setTool(btn.dataset.boardTool);
    }, sig);

    styleBar.addEventListener('click', (ev) => {
      const swStroke = ev.target?.closest?.('[data-stroke-color]');
      if (swStroke) {
        this._applyStylePatch({ strokeColor: swStroke.dataset.strokeColor });
        return;
      }
      const swFill = ev.target?.closest?.('[data-fill-color]');
      if (swFill) {
        this._applyStylePatch({ backgroundColor: swFill.dataset.fillColor });
        return;
      }
      const wBtn = ev.target?.closest?.('[data-stroke-width]');
      if (wBtn) {
        const val = Number(wBtn.dataset.strokeWidth);
        if (Number.isFinite(val)) this._applyStylePatch({ strokeWidth: val });
      }
    }, sig);

    opacitySlider.addEventListener('input', () => {
      if (!this._opacityRollbackDoc && this.selectedIds.size > 0) {
        this._opacityRollbackDoc = cloneJson(this.doc);
      }
      const val = clamp(Math.round(Number(opacitySlider.value)), 10, 100);
      this._dom.opacityVal.textContent = `${val}%`;
      this._defaults.opacity = val;
      if (this.selectedIds.size > 0 && !this._corrupted) {
        const byId = this._getElementMap();
        for (const id of this.selectedIds) {
          const el = byId.get(id);
          if (el) el.opacity = val;
        }
        this._scheduleRender();
      }
    }, sig);

    opacitySlider.addEventListener('change', () => {
      const val = clamp(Math.round(Number(opacitySlider.value)), 10, 100);
      const rollbackDoc = this._opacityRollbackDoc || null;
      this._opacityRollbackDoc = null;
      const queued = !this._corrupted && this.selectedIds.size > 0;
      this._applyStylePatch({ opacity: val }, rollbackDoc);
      if (!queued) {
        this._flushPendingServerRefresh();
      }
    }, sig);

    frameTitleInput.addEventListener('compositionstart', () => { this._isTitleComposing = true; }, sig);
    frameTitleInput.addEventListener('compositionend', () => { this._isTitleComposing = false; }, sig);
    frameTitleInput.addEventListener('focus', () => { this._frameTitleCancelled = false; }, sig);
    frameTitleInput.addEventListener('blur', () => {
      this._isTitleComposing = false;
    }, sig);
    frameTitleInput.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229 || this._isTitleComposing) return;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        frameTitleInput.blur();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        this._frameTitleCancelled = true;
        if (this.selectedIds.size === 1) {
          const id = Array.from(this.selectedIds)[0];
          const el = this._getElementById(id);
          if (el && el.type === 'frame') {
            frameTitleInput.value = nfc(el.name || '');
          }
        }
        frameTitleInput.blur();
      }
    }, sig);
    frameTitleInput.addEventListener('change', () => {
      if (this._frameTitleCancelled) {
        this._frameTitleCancelled = false;
        return;
      }
      if (this._corrupted || this._isTitleComposing || this.selectedIds.size !== 1) return;
      const id = Array.from(this.selectedIds)[0];
      const el = this._getElementById(id);
      if (!el || el.type !== 'frame') return;
      const frameIdx = this.frames.findIndex((f) => nfc(f.id) === nfc(el.id));
      const nextName = nfc(frameTitleInput.value).trim() || t('board.defaultFrameName', { num: frameIdx >= 0 ? frameIdx + 1 : 1 });
      if (nextName === el.name) return;
      this._commitElements([{ ...cloneJson(el), name: nextName }], { optimistic: true });
    }, sig);

    dupBtn.addEventListener('click', () => this.duplicateSelected(), sig);
    delBtn.addEventListener('click', () => this.deleteSelected(), sig);

    snapBtn.addEventListener('click', () => {
      const idx = SNAP_CYCLE.indexOf(this.snapGrid);
      this.snapGrid = SNAP_CYCLE[(idx + 1) % SNAP_CYCLE.length];
      this._syncActionStripUi();
      this._scheduleRender();
    }, sig);

    zoomOutBtn.addEventListener('click', () => this.zoomByFactor(1 / 1.25), sig);
    zoomInBtn.addEventListener('click', () => this.zoomByFactor(1.25), sig);
    zoomReadoutBtn.addEventListener('click', () => this.setZoom100(), sig);
    fitBtn.addEventListener('click', () => this.fitToBoard(), sig);

    acceptBtn.addEventListener('click', () => {
      this.acceptAllDrafts().catch(() => {});
    }, sig);

    captureBtn.addEventListener('click', () => this.openCaptureModal(), sig);
    compileBtn.addEventListener('click', () => this.openCompileModal(), sig);
    addFrameBtn.addEventListener('click', () => {
      this.addFrame().catch(() => {});
    }, sig);

    // Canvas Pointer & Wheel Events
    canvas.addEventListener('pointerdown', (ev) => this._onPointerDown(ev), sig);
    canvas.addEventListener('pointermove', (ev) => this._onPointerMove(ev), sig);
    canvas.addEventListener('pointerup', (ev) => this._onPointerUp(ev), sig);
    canvas.addEventListener('pointercancel', (ev) => this._onPointerUp(ev), sig);
    canvas.addEventListener('dblclick', (ev) => this._onDoubleClick(ev), sig);
    canvas.addEventListener('wheel', (ev) => this._onWheel(ev), { passive: false, signal: this._ac.signal });
    canvas.addEventListener('auxclick', (ev) => {
      if (ev.button === 1) ev.preventDefault();
    }, sig);

    window.addEventListener('keyup', (ev) => {
      if (ev.key === ' ') {
        this._spaceHeld = false;
        this._updateCursor();
      }
    }, sig);
    window.addEventListener('blur', () => {
      this._spaceHeld = false;
      this._cancelActiveGesture();
      this._updateCursor();
    }, sig);

    // Compile Modal events
    compCloseBtn.addEventListener('click', () => this.closeCompileModal(), sig);
    cancelBtn.addEventListener('click', () => this.closeCompileModal(), sig);
    compileBackdrop.addEventListener('pointerdown', (ev) => {
      if (ev.target === compileBackdrop) {
        ev.preventDefault();
        this.closeCompileModal();
      }
    }, sig);
    outInput.addEventListener('input', () => this._validateCompileModal(), sig);
    submitBtn.addEventListener('click', () => {
      this._submitCompile().catch(() => {});
    }, sig);
    openStageBtn.addEventListener('click', () => {
      this._openCompiledInStage().catch(() => {});
    }, sig);

    // Capture Modal events
    capCloseBtn.addEventListener('click', () => this.closeCaptureModal(), sig);
    capRetryBtn.addEventListener('click', () => {
      this._fetchCapturePng().catch(() => {});
    }, sig);
    capDownloadLink.addEventListener('click', (ev) => {
      if (capDownloadLink.getAttribute('aria-disabled') === 'true' || !this._captureBlobUrl) {
        ev.preventDefault();
      }
    }, sig);
    captureBackdrop.addEventListener('pointerdown', (ev) => {
      if (ev.target === captureBackdrop) {
        ev.preventDefault();
        this.closeCaptureModal();
      }
    }, sig);

    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => {
        if (this.active) {
          this.resize();
        }
      });
      this._resizeObserver.observe(this._dom.viewport);
    }
    window.addEventListener('resize', () => {
      if (this.active) this.resize();
    }, sig);
  }

  activate({ skipRefresh = false } = {}) {
    this.active = true;
    this.resize();
    this._scheduleRender();
    if (!skipRefresh && !this._corrupted) {
      this.refresh({ fitIfEmpty: !this._hasFittedOnce }).catch(() => {});
    }
  }

  ensureLoaded() {
    if (this._corrupted) return Promise.resolve(null);
    if (this._loadPromise) return this._loadPromise;
    return this.refresh({ fitIfEmpty: !this._hasFittedOnce });
  }

  deactivate() {
    this.active = false;
    if (this._editing) {
      this._cancelInlineEditor();
    }
    this._isInlineComposing = false;
    this._isTitleComposing = false;
    this._frameTitleCancelled = false;
    this._cancelActiveGesture();
    this._spaceHeld = false;
    this.closeCompileModal({ restoreFocus: false });
    this.closeCaptureModal({ restoreFocus: false });
    if (this._renderRafId !== null) {
      cancelAnimationFrame(this._renderRafId);
      this._renderRafId = null;
      this._rafScheduled = false;
    }
    if (this._animCameraRaf !== null) {
      cancelAnimationFrame(this._animCameraRaf);
      this._animCameraRaf = null;
    }
  }

  resize() {
    const { viewport, canvas } = this._dom;
    if (!viewport || !canvas) return;
    const rect = viewport.getBoundingClientRect();
    const cssW = Math.max(160, Math.round(rect.width));
    const cssH = Math.max(120, Math.round(rect.height));
    const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    this._cssW = cssW;
    this._cssH = cssH;
    this._dpr = dpr;
    this._scheduleRender();
  }

  _getCanvasMetrics() {
    if (!this._cssW || !this._cssH) {
      const rect = this._dom.viewport?.getBoundingClientRect?.();
      this._cssW = Math.max(160, Math.round(rect?.width || 1280));
      this._cssH = Math.max(120, Math.round(rect?.height || 720));
      this._dpr = clamp(window.devicePixelRatio || 1, 1, 2);
    }
    return { width: this._cssW, height: this._cssH, dpr: this._dpr || 1 };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.camera.x) / this.camera.zoom,
      y: (sy - this.camera.y) / this.camera.zoom,
    };
  }

  worldToScreen(wx, wy) {
    return {
      x: wx * this.camera.zoom + this.camera.x,
      y: wy * this.camera.zoom + this.camera.y,
    };
  }

  _eventToLocal(ev) {
    const rect = this._dom.canvas.getBoundingClientRect();
    return {
      sx: ev.clientX - rect.left,
      sy: ev.clientY - rect.top,
    };
  }

  _snap(val) {
    if (!this.snapGrid || this.snapGrid <= 0) return val;
    return Math.round(val / this.snapGrid) * this.snapGrid;
  }

  _getActiveElements() {
    return (Array.isArray(this.doc?.elements) ? this.doc.elements : []).filter(
      (el) => el && el.isDeleted !== true,
    );
  }

  _getElementById(id) {
    const key = nfc(id);
    return (this.doc?.elements ?? []).find((el) => el && el.isDeleted !== true && nfc(el.id) === key) ?? null;
  }

  _getElementMap() {
    const map = new Map();
    for (const el of this._getActiveElements()) {
      map.set(nfc(el.id), el);
    }
    return map;
  }

  _applySnapshot(snap, { fitIfFirst = false, fromMutation = false } = {}) {
    if (!snap || typeof snap !== 'object') return;
    if (fromMutation) {
      this._fetchSeq += 1;
    }
    if (snap.board && typeof snap.board === 'object') {
      this.doc = cloneJson(snap.board);
    }
    this.frames = Array.isArray(snap.frames) ? snap.frames : resolveFrameList(this.doc);
    this.draftCount = Number.isInteger(snap.draftCount)
      ? snap.draftCount
      : this._getActiveElements().filter((el) => el.customData?.fremionBoard?.draft === true).length;
    this.canUndo = Boolean(snap.canUndo);
    this.canRedo = Boolean(snap.canRedo);
    if (Number.isInteger(snap.seq)) this.seq = snap.seq;

    // Prune stale selected IDs
    const activeIds = new Set(this._getActiveElements().map((el) => nfc(el.id)));
    for (const id of Array.from(this.selectedIds)) {
      if (!activeIds.has(id)) this.selectedIds.delete(id);
    }
    if (this.hoverId && !activeIds.has(this.hoverId)) this.hoverId = null;

    this._corrupted = false;
    this.loadError = null;
    this._syncCorruptedUi();
    this._syncActionStripUi();
    this._syncFrameStripUi();
    this._syncStyleBarUi();
    this._syncEmptyHint();
    this.onHistoryChanged(this.getHistoryState());

    if (fitIfFirst && !this._hasFittedOnce) {
      this.fitToBoard({ animate: false });
      this._hasFittedOnce = true;
    } else {
      this._scheduleRender();
    }
  }

  setCorruptedError(message) {
    this._corrupted = true;
    this.loadError = nfc(message || t('board.corruptedFallback'));
    if (this._editing) this._cancelInlineEditor();
    this._isInlineComposing = false;
    this._isTitleComposing = false;
    this._frameTitleCancelled = false;
    this._opacityRollbackDoc = null;
    this._cancelActiveGesture();
    this.hoverId = null;
    if (this.activeTool !== 'select' && this.activeTool !== 'hand') {
      this.activeTool = 'select';
    }
    this._syncToolbarUi();
    this._syncCorruptedUi();
    this._syncActionStripUi();
    this._syncStyleBarUi();
    this._syncFrameStripUi();
    this._syncEmptyHint();
    this._updateCursor();
    this.onHistoryChanged(this.getHistoryState());
    this._scheduleRender();
  }

  resetForScene() {
    this._fetchSeq += 1;
    this._sceneGen += 1;
    this._loadPromise = null;
    this.closeCompileModal({ restoreFocus: false });
    this.closeCaptureModal({ restoreFocus: false });
    this._abortCaptureFetch();
    this._revokeCaptureBlobUrl();
    if (this._editing) this._cancelInlineEditor();
    this._isInlineComposing = false;
    this._isTitleComposing = false;
    this._frameTitleCancelled = false;
    this._opacityRollbackDoc = null;
    this._cancelActiveGesture();
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    this._activeToast = null;
    if (this._dom.toast) this._dom.toast.hidden = true;
    if (this._renderRafId !== null) {
      cancelAnimationFrame(this._renderRafId);
      this._renderRafId = null;
      this._rafScheduled = false;
    }
    if (this._animCameraRaf !== null) {
      cancelAnimationFrame(this._animCameraRaf);
      this._animCameraRaf = null;
    }
    this._pendingServerRefresh = false;
    this.doc = createEmptyDoc();
    this.frames = [];
    this.draftCount = 0;
    this.canUndo = false;
    this.canRedo = false;
    this.seq = 0;
    this.selectedIds.clear();
    this.hoverId = null;
    this._hasFittedOnce = false;
    this._corrupted = false;
    this.loadError = null;
    this._inFlightLocalDraws = 0;
    this._syncCorruptedUi();
    this._syncActionStripUi();
    this._syncFrameStripUi();
    this._syncStyleBarUi();
    this._syncEmptyHint();
    this.onHistoryChanged(this.getHistoryState());
    this._scheduleRender();
  }

  refresh({ fitIfEmpty = false, reload = false } = {}) {
    const seq = ++this._fetchSeq;
    const run = (async () => {
      try {
        const res = reload
          ? await fetch('/api/board/reload', {
              method: 'POST',
              headers: this.buildHeaders(),
              body: '{}',
            })
          : await fetch('/api/board', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (seq !== this._fetchSeq) return null;
        if (!res.ok) {
          if (data?.corrupted || res.status === 500) {
            this.setCorruptedError(data?.error || `HTTP ${res.status}`);
          } else {
            if (this._loadPromise === run) this._loadPromise = null;
            this._showToastKey('board.loadFailed', { error: data?.error || `HTTP ${res.status}` }, 'error');
          }
          return null;
        }
        if (!reload && Number.isInteger(data?.seq) && data.seq < this.seq) {
          return null;
        }
        this._applySnapshot(data, { fitIfFirst: fitIfEmpty, fromMutation: reload });
        return data;
      } catch (err) {
        if (seq !== this._fetchSeq) return null;
        if (this._loadPromise === run) this._loadPromise = null;
        this._showToastKey('board.loadFailed', { error: err?.message || t('board.errNetwork') }, 'error');
        return null;
      }
    })();
    this._loadPromise = run;
    return run;
  }

  handleServerUpdate(payload = {}) {
    const prevDrafts = this.draftCount;
    const nextDrafts = Number.isInteger(payload?.draftCount) ? payload.draftCount : prevDrafts;
    const isAiDraftIncrease = payload?.reason === 'draw' && nextDrafts > prevDrafts;
    const wasLocal = this._inFlightLocalDraws > 0;

    if (this._gesture || this._editing || this._isInlineComposing || this._isTitleComposing || this._opacityRollbackDoc) {
      this._pendingServerRefresh = true;
      if (isAiDraftIncrease) {
        this._showToastKey('board.aiDraftToast', { count: nextDrafts - prevDrafts }, 'ai');
      }
      return;
    }

    if (this.active) {
      this.refresh({ fitIfEmpty: payload?.reason === 'reload' && !this._hasFittedOnce }).then((data) => {
        if (!data) return;
        if (isAiDraftIncrease) {
          this._showToastKey('board.aiDraftToast', { count: nextDrafts - prevDrafts }, 'ai');
        } else if (payload?.reason === 'draw' && payload?.added?.length > 0 && !wasLocal) {
          this._showToastKey('board.serverSyncedToast', null, 'info');
        }
      }).catch(() => {});
    } else if (Number.isInteger(payload?.draftCount)) {
      this.draftCount = payload.draftCount;
      this._syncActionStripUi();
    }
  }

  _flushPendingServerRefresh() {
    if (
      !this._pendingServerRefresh
      || this._gesture
      || this._editing
      || this._isInlineComposing
      || this._isTitleComposing
      || this._opacityRollbackDoc
    ) {
      return;
    }
    this._pendingServerRefresh = false;
    this.refresh({ fitIfEmpty: false }).catch(() => {});
  }

  handleKeyDown(ev) {
    if (!this.active && !this.isModalOpen) return false;
    const rawKey = String(ev.key || '');
    const key = rawKey.toLowerCase();
    const mod = ev.ctrlKey || ev.metaKey;

    if (this._captureModalOpen) {
      if (rawKey === 'Escape' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        this.closeCaptureModal();
        return true;
      }
      if (rawKey === 'Tab') {
        trapModalTab(ev, this._dom.captureDialog);
        return true;
      }
      return true;
    }

    if (this._compileModalOpen) {
      if (rawKey === 'Escape' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        this.closeCompileModal();
        return true;
      }
      if (rawKey === 'Tab') {
        trapModalTab(ev, this._dom.compileDialog);
        return true;
      }
      return true;
    }

    if (ev.isComposing || ev.keyCode === 229 || this._isInlineComposing || this._isTitleComposing) {
      return true;
    }

    if (isEditableElement(ev.target)) {
      return true;
    }

    if (rawKey === 'Escape') {
      if (this._gesture) {
        ev.preventDefault();
        this._cancelActiveGesture();
        this._updateCursor();
        this._flushPendingServerRefresh();
        return true;
      }
      if (this._editing) {
        ev.preventDefault();
        this._cancelInlineEditor();
        return true;
      }
      if (this.selectedIds.size > 0) {
        ev.preventDefault();
        this.selectedIds.clear();
        this._syncStyleBarUi();
        this._scheduleRender();
        return true;
      }
      if (this.activeTool !== 'select') {
        ev.preventDefault();
        this.setTool('select');
        return true;
      }
      return false;
    }

    if (mod && !ev.altKey) {
      if (key === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        this.undo().catch(() => {});
        return true;
      }
      if (key === 'y' || (key === 'z' && ev.shiftKey)) {
        ev.preventDefault();
        this.redo().catch(() => {});
        return true;
      }
      if (key === 'd') {
        ev.preventDefault();
        this.duplicateSelected();
        return true;
      }
      if (key === 'a') {
        ev.preventDefault();
        this.selectAll();
        return true;
      }
      return false;
    }

    if (ev.altKey) return false;

    if (rawKey === ' ') {
      ev.preventDefault();
      this._spaceHeld = true;
      this._updateCursor();
      return true;
    }

    if (rawKey === 'Delete' || rawKey === 'Backspace') {
      if (this.selectedIds.size > 0) {
        ev.preventDefault();
        this.deleteSelected();
        return true;
      }
      return false;
    }

    if (rawKey === 'ArrowLeft' || rawKey === 'ArrowRight' || rawKey === 'ArrowUp' || rawKey === 'ArrowDown') {
      if (this.selectedIds.size > 0 && !this._corrupted) {
        ev.preventDefault();
        const step = ev.shiftKey ? (this.snapGrid || 10) : 1;
        const dx = rawKey === 'ArrowLeft' ? -step : (rawKey === 'ArrowRight' ? step : 0);
        const dy = rawKey === 'ArrowUp' ? -step : (rawKey === 'ArrowDown' ? step : 0);
        this.nudgeSelected(dx, dy);
        return true;
      }
      return false;
    }

    const toolShortcuts = {
      v: 'select',
      h: 'hand',
      g: 'frame',
      r: 'rectangle',
      o: 'ellipse',
      d: 'diamond',
      l: 'line',
      a: 'arrow',
      t: 'text',
      f: 'freedraw',
    };
    if (!ev.shiftKey && Object.hasOwn(toolShortcuts, key)) {
      ev.preventDefault();
      const targetTool = toolShortcuts[key];
      if (!this._corrupted || targetTool === 'select' || targetTool === 'hand') {
        this.setTool(targetTool);
      }
      return true;
    }
    if (rawKey === '0') {
      ev.preventDefault();
      this.fitToBoard();
      return true;
    }
    if (rawKey === '1') {
      ev.preventDefault();
      this.setZoom100();
      return true;
    }
    if (rawKey === '+' || rawKey === '=') {
      ev.preventDefault();
      this.zoomByFactor(1.25);
      return true;
    }
    if (rawKey === '-') {
      ev.preventDefault();
      this.zoomByFactor(1 / 1.25);
      return true;
    }

    return false;
  }

  setTool(toolId) {
    if (!TOOL_DEFS.some((d) => d.id === toolId)) return;
    if (this._corrupted && toolId !== 'select' && toolId !== 'hand') return;
    if (this._editing && !this._isInlineComposing && toolId !== 'text') {
      this._commitInlineEditor();
    }
    this.activeTool = toolId;
    this._syncToolbarUi();
    this._syncStyleBarUi();
    this._updateCursor();
  }

  _cancelActiveGesture() {
    const g = this._gesture;
    if (!g) return;
    this._gesture = null;
    if (g.pointerId !== undefined) {
      this._tryReleasePointerCapture(g.pointerId);
    }
    if (g.rollbackDoc) {
      this._restoreDoc(g.rollbackDoc);
    } else {
      this._scheduleRender();
    }
  }

  _updateCursor() {
    const canvas = this._dom.canvas;
    if (!canvas) return;
    if (this._gesture?.kind === 'pan') {
      canvas.style.cursor = 'grabbing';
    } else if (this._spaceHeld || this.activeTool === 'hand') {
      canvas.style.cursor = 'grab';
    } else if (this.activeTool === 'text') {
      canvas.style.cursor = 'text';
    } else if (this.activeTool === 'select') {
      canvas.style.cursor = 'default';
    } else {
      canvas.style.cursor = 'crosshair';
    }
  }

  _hitTestHandle(wx, wy) {
    if (this.selectedIds.size !== 1 || this._corrupted) return null;
    const id = Array.from(this.selectedIds)[0];
    const el = this._getElementById(id);
    if (!el || el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') {
      // Allow rotation handle only? Support all 8 + rot cleanly for box elements
      if (!el) return null;
    }
    const hm = buildHandleMap(el, this.camera.zoom);
    const hitRadius = Math.max(8, 12 / this.camera.zoom);
    if (Math.hypot(wx - hm.points.rot.x, wy - hm.points.rot.y) <= hitRadius) {
      return { id: nfc(el.id), handle: 'rot', info: hm, el };
    }
    if (el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') return null;
    for (const hId of RESIZE_HANDLE_IDS) {
      const pt = hm.points[hId];
      if (Math.abs(wx - pt.x) <= hitRadius && Math.abs(wy - pt.y) <= hitRadius) {
        return { id: nfc(el.id), handle: hId, info: hm, el };
      }
    }
    return null;
  }

  _hitTestElement(wx, wy) {
    const els = this._getActiveElements();
    const tol = Math.max(6, 10 / this.camera.zoom);

    // Check foreground elements in reverse draw order first
    const nonFrames = els.filter((e) => e.type !== 'frame');
    for (let i = nonFrames.length - 1; i >= 0; i--) {
      if (this._pointHitsElement(wx, wy, nonFrames[i], tol)) return nonFrames[i];
    }

    // Check frames (header strip OR frame border/interior) in reverse draw order
    const frames = els.filter((e) => e.type === 'frame');
    for (let i = frames.length - 1; i >= 0; i--) {
      if (this._pointHitsFrame(wx, wy, frames[i], tol)) return frames[i];
    }
    return null;
  }

  _pointHitsFrame(wx, wy, el, tol) {
    const m = getElementMetrics(el);
    const local = rotatePoint(wx, wy, m.cx, m.cy, -(Number.isFinite(el.angle) ? el.angle : 0));
    const headerReserve = Math.max(46, getFrameHeaderLayout(this.camera.zoom).totalReserve);
    const inHeader = local.x >= m.x - tol && local.x <= m.x + m.w + tol && local.y >= m.y - headerReserve - tol && local.y <= m.y + tol;
    if (inHeader) return true;
    const onBorder = local.x >= m.x - tol && local.x <= m.x + m.w + tol && local.y >= m.y - tol && local.y <= m.y + m.h + tol && (
      Math.abs(local.x - m.x) <= tol * 1.4
      || Math.abs(local.x - (m.x + m.w)) <= tol * 1.4
      || Math.abs(local.y - m.y) <= tol * 1.4
      || Math.abs(local.y - (m.y + m.h)) <= tol * 1.4
    );
    return onBorder;
  }

  _pointHitsFrameHeader(wx, wy, el) {
    const m = getElementMetrics(el);
    const local = rotatePoint(wx, wy, m.cx, m.cy, -(Number.isFinite(el.angle) ? el.angle : 0));
    const headerReserve = Math.max(46, getFrameHeaderLayout(this.camera.zoom).totalReserve);
    return local.x >= m.x && local.x <= m.x + m.w && local.y >= m.y - headerReserve && local.y <= m.y + 8;
  }

  _pointHitsElement(wx, wy, el, tol) {
    const m = getElementMetrics(el);
    const angle = Number.isFinite(el.angle) ? el.angle : 0;
    const local = rotatePoint(wx, wy, m.cx, m.cy, -angle);
    const isHollow = !el.backgroundColor || el.backgroundColor === 'transparent';

    if (el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') {
      const baseX = Number.isFinite(el.x) ? el.x : 0;
      const baseY = Number.isFinite(el.y) ? el.y : 0;
      let pts = Array.isArray(el.points) ? el.points.filter(isValidPointPair) : [];
      if (pts.length === 0) {
        if (el.type === 'freedraw') return false;
        pts = [[0, 0], [Number.isFinite(el.width) ? el.width : 0, Number.isFinite(el.height) ? el.height : 0]];
      }
      if (pts.length === 1) {
        return Math.hypot(local.x - (baseX + pts[0][0]), local.y - (baseY + pts[0][1])) <= tol;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const d = pointToSegmentDist(
          local.x,
          local.y,
          baseX + pts[i][0],
          baseY + pts[i][1],
          baseX + pts[i + 1][0],
          baseY + pts[i + 1][1],
        );
        if (d <= tol) return true;
      }
      return false;
    }

    if (el.type === 'ellipse') {
      const rx = Math.max(6, m.w * 0.5);
      const ry = Math.max(6, m.h * 0.5);
      const ox = (local.x - m.cx) / (rx + tol * 0.5);
      const oy = (local.y - m.cy) / (ry + tol * 0.5);
      if (ox * ox + oy * oy > 1) return false;
      if (isHollow) {
        const irx = rx - tol;
        const iry = ry - tol;
        if (irx > 2 && iry > 2) {
          const ix = (local.x - m.cx) / irx;
          const iy = (local.y - m.cy) / iry;
          if (ix * ix + iy * iy < 1) return false;
        }
      }
      return true;
    }

    if (el.type === 'diamond') {
      const rx = Math.max(6, m.w * 0.5);
      const ry = Math.max(6, m.h * 0.5);
      const outer = Math.abs(local.x - m.cx) / (rx + tol * 0.5) + Math.abs(local.y - m.cy) / (ry + tol * 0.5);
      if (outer > 1) return false;
      if (isHollow) {
        const irx = rx - tol;
        const iry = ry - tol;
        if (irx > 2 && iry > 2) {
          const inner = Math.abs(local.x - m.cx) / irx + Math.abs(local.y - m.cy) / iry;
          if (inner < 1) return false;
        }
      }
      return true;
    }

    if (el.type === 'rectangle') {
      const inOuter = local.x >= m.x - tol && local.x <= m.x + m.w + tol && local.y >= m.y - tol && local.y <= m.y + m.h + tol;
      if (!inOuter) return false;
      if (isHollow && m.w > tol * 2 && m.h > tol * 2) {
        const inInner = local.x > m.x + tol && local.x < m.x + m.w - tol && local.y > m.y + tol && local.y < m.y + m.h - tol;
        if (inInner) return false;
      }
      return true;
    }

    return local.x >= m.x - tol && local.x <= m.x + m.w + tol && local.y >= m.y - tol && local.y <= m.y + m.h + tol;
  }

  _trySetPointerCapture(pointerId) {
    try {
      this._dom.canvas?.setPointerCapture?.(pointerId);
    } catch {
      // ignore synthetic events or non-active pointer IDs
    }
  }

  _tryReleasePointerCapture(pointerId) {
    try {
      this._dom.canvas?.releasePointerCapture?.(pointerId);
    } catch {
      // ignore synthetic events or non-active pointer IDs
    }
  }

  _onPointerDown(ev) {
    if (!this.active) return;
    if (this._editing && !this._isInlineComposing) {
      this._commitInlineEditor();
    }
    const { sx, sy } = this._eventToLocal(ev);
    const world = this.screenToWorld(sx, sy);

    // Middle-mouse, Space+drag, or Hand tool always pan (even when corrupted/read-only)
    if (ev.button === 1 || this._spaceHeld || this.activeTool === 'hand') {
      ev.preventDefault();
      this._trySetPointerCapture(ev.pointerId);
      this._gesture = {
        kind: 'pan',
        pointerId: ev.pointerId,
        startSx: sx,
        startSy: sy,
        startCamX: this.camera.x,
        startCamY: this.camera.y,
      };
      this._updateCursor();
      return;
    }

    if (ev.button !== 0) return;

    if (this._corrupted) {
      return;
    }

    // Text tool creates an inline editor immediately
    if (this.activeTool === 'text') {
      ev.preventDefault();
      const tx = this._snap(world.x);
      const ty = this._snap(world.y);
      this._openInlineTextEditor({
        kind: 'text',
        isNew: true,
        x: tx,
        y: ty,
        width: 280,
        height: 44,
        fontSize: 32,
        text: '',
      });
      return;
    }

    if (this.activeTool === 'select') {
      // 1. Check handles on currently selected single element
      const handleHit = this._hitTestHandle(world.x, world.y);
      if (handleHit) {
        ev.preventDefault();
        this._trySetPointerCapture(ev.pointerId);
        const orig = cloneJson(handleHit.el);
        const m = handleHit.info.metrics;
        if (handleHit.handle === 'rot') {
          this._gesture = {
            kind: 'rotate',
            pointerId: ev.pointerId,
            id: handleHit.id,
            orig,
            rollbackDoc: cloneJson(this.doc),
            cx: m.cx,
            cy: m.cy,
            startAngle: Math.atan2(world.y - m.cy, world.x - m.cx),
            origAngle: Number.isFinite(orig.angle) ? orig.angle : 0,
            moved: false,
          };
        } else {
          this._gesture = {
            kind: 'resize',
            pointerId: ev.pointerId,
            id: handleHit.id,
            handle: handleHit.handle,
            orig,
            rollbackDoc: cloneJson(this.doc),
            startWorld: world,
            moved: false,
          };
        }
        return;
      }

      // 2. Hit test elements
      const hit = this._hitTestElement(world.x, world.y);
      if (hit) {
        ev.preventDefault();
        this._trySetPointerCapture(ev.pointerId);
        const hitId = nfc(hit.id);
        let shiftDeselected = false;
        if (ev.shiftKey) {
          if (this.selectedIds.has(hitId)) {
            this.selectedIds.delete(hitId);
            shiftDeselected = true;
          } else {
            this.selectedIds.add(hitId);
          }
        } else if (!this.selectedIds.has(hitId)) {
          this.selectedIds.clear();
          this.selectedIds.add(hitId);
        }
        this._syncStyleBarUi();
        if (shiftDeselected) {
          this._scheduleRender();
          return;
        }

        const snapshot = new Map();
        const byId = this._getElementMap();
        for (const id of this.selectedIds) {
          const el = byId.get(id);
          if (el) snapshot.set(id, cloneJson(el));
        }
        this._gesture = {
          kind: 'move',
          pointerId: ev.pointerId,
          startWorld: world,
          origById: snapshot,
          rollbackDoc: cloneJson(this.doc),
          moved: false,
        };
        this._scheduleRender();
        return;
      }

      // 3. Empty canvas -> marquee selection
      if (!ev.shiftKey) {
        this.selectedIds.clear();
        this._syncStyleBarUi();
      }
      this._trySetPointerCapture(ev.pointerId);
      this._gesture = {
        kind: 'marquee',
        pointerId: ev.pointerId,
        startWorld: world,
        curWorld: world,
        baseSelected: new Set(this.selectedIds),
      };
      this._scheduleRender();
      return;
    }

    // Drawing tools: frame, rectangle, ellipse, diamond, line, arrow, freedraw
    ev.preventDefault();
    this._trySetPointerCapture(ev.pointerId);
    const sxw = this.activeTool === 'freedraw' ? world.x : this._snap(world.x);
    const syw = this.activeTool === 'freedraw' ? world.y : this._snap(world.y);
    const tempId = `__draft_local_${this._clientIdSeq++}`;
    const newEl = this._createDraftElement(this.activeTool, tempId, sxw, syw);
    this._gesture = {
      kind: 'draw',
      tool: this.activeTool,
      pointerId: ev.pointerId,
      startWorld: { x: sxw, y: syw },
      tempEl: newEl,
      moved: false,
    };
    this._scheduleRender();
  }

  _createDraftElement(tool, id, x, y) {
    const base = {
      id,
      type: tool,
      x,
      y,
      width: 0,
      height: 0,
      angle: 0,
      strokeColor: tool === 'frame' ? BOARD_THEME.frameBorderStrong : this._defaults.strokeColor,
      backgroundColor: tool === 'frame' ? BOARD_THEME.frameFill : this._defaults.backgroundColor,
      strokeWidth: tool === 'frame' ? 2 : this._defaults.strokeWidth,
      strokeStyle: 'solid',
      opacity: tool === 'frame' ? 100 : this._defaults.opacity,
      groupIds: [],
      isDeleted: false,
    };
    if (tool === 'frame') {
      base.name = t('board.defaultFrameName', { num: this.frames.length + 1 });
      base.width = 0;
      base.height = 0;
    } else if (tool === 'line' || tool === 'arrow') {
      base.points = [[0, 0], [0, 0]];
      base.endArrowhead = tool === 'arrow' ? 'arrow' : null;
      base.startArrowhead = null;
    } else if (tool === 'freedraw') {
      base.points = [[0, 0]];
      base.pressures = [0.5];
      base.simulatePressure = true;
    } else if (tool === 'rectangle') {
      base.roundness = { type: 3 };
    }
    return base;
  }

  _onPointerMove(ev) {
    if (!this.active) return;
    const { sx, sy } = this._eventToLocal(ev);
    const world = this.screenToWorld(sx, sy);

    if (!this._gesture) {
      if (this.activeTool === 'select' && !this._corrupted) {
        const hHit = this._hitTestHandle(world.x, world.y);
        if (hHit) {
          const cursorMap = {
            nw: 'nwse-resize', se: 'nwse-resize',
            ne: 'nesw-resize', sw: 'nesw-resize',
            n: 'ns-resize', s: 'ns-resize',
            e: 'ew-resize', w: 'ew-resize',
            rot: 'grab',
          };
          this._dom.canvas.style.cursor = cursorMap[hHit.handle] || 'default';
          return;
        }
        const hit = this._hitTestElement(world.x, world.y);
        const nextHover = hit ? nfc(hit.id) : null;
        if (nextHover !== this.hoverId) {
          this.hoverId = nextHover;
          this._scheduleRender();
        }
        this._dom.canvas.style.cursor = hit ? 'move' : 'default';
      } else {
        this._updateCursor();
      }
      return;
    }

    const g = this._gesture;
    if (g.kind === 'pan') {
      this.camera.x = g.startCamX + (sx - g.startSx);
      this.camera.y = g.startCamY + (sy - g.startSy);
      this._positionInlineEditor();
      this._scheduleRender();
      return;
    }

    if (g.kind === 'move') {
      const rawDx = world.x - g.startWorld.x;
      const rawDy = world.y - g.startWorld.y;
      const dx = this.snapGrid ? Math.round(rawDx / this.snapGrid) * this.snapGrid : rawDx;
      const dy = this.snapGrid ? Math.round(rawDy / this.snapGrid) * this.snapGrid : rawDy;
      if (Math.hypot(dx, dy) > 0) g.moved = true;
      const byId = this._getElementMap();
      for (const [id, orig] of g.origById.entries()) {
        const cur = byId.get(id);
        if (!cur) continue;
        cur.x = orig.x + dx;
        cur.y = orig.y + dy;
      }
      this._scheduleRender();
      return;
    }

    if (g.kind === 'resize') {
      g.moved = true;
      const el = this._getElementById(g.id);
      if (!el) return;
      const orig = g.orig;
      const om = getElementMetrics(orig);
      const angle = Number.isFinite(orig.angle) ? orig.angle : 0;
      const curLocal = rotatePoint(world.x, world.y, om.cx, om.cy, -angle);
      const startLocal = rotatePoint(g.startWorld.x, g.startWorld.y, om.cx, om.cy, -angle);
      const dx = curLocal.x - startLocal.x;
      const dy = curLocal.y - startLocal.y;

      const h = g.handle;
      const hasE = h.includes('e');
      const hasW = h.includes('w');
      const hasS = h.includes('s');
      const hasN = h.includes('n');

      let nw = om.w;
      let nh = om.h;
      if (hasE) nw = om.w + dx;
      if (hasW) nw = om.w - dx;
      if (hasS) nh = om.h + dy;
      if (hasN) nh = om.h - dy;

      // Clamp BEFORE aspect lock so dragging past the opposite edge never flips/jumps
      nw = Math.max(12, nw);
      nh = Math.max(12, nh);

      if (this.snapGrid > 0) {
        if (hasE || hasW) nw = Math.max(12, this._snap(nw));
        if (hasS || hasN) nh = Math.max(12, this._snap(nh));
      }

      if (ev.shiftKey && om.w > 1 && om.h > 1) {
        const aspect = om.w / om.h;
        if ((hasE || hasW) && !(hasN || hasS)) {
          nh = Math.max(12, nw / aspect);
        } else if ((hasN || hasS) && !(hasE || hasW)) {
          nw = Math.max(12, nh * aspect);
        } else {
          const minScale = Math.max(12 / om.w, 12 / om.h);
          const scale = Math.max(minScale, Math.min(nw / om.w, nh / om.h));
          nw = om.w * scale;
          nh = om.h * scale;
        }
      }

      // Anchor opposite edge/corner in local frame, then rotate center delta into world space
      let nx = om.x;
      let ny = om.y;
      if (hasW) {
        nx = om.x + om.w - nw;
      } else if (!hasE && ev.shiftKey) {
        nx = om.cx - nw * 0.5;
      }
      if (hasN) {
        ny = om.y + om.h - nh;
      } else if (!hasS && ev.shiftKey) {
        ny = om.cy - nh * 0.5;
      }

      const localCx = nx + nw * 0.5;
      const localCy = ny + nh * 0.5;
      const deltaWorld = rotatePoint(localCx - om.cx, localCy - om.cy, 0, 0, angle);
      const worldCx = om.cx + deltaWorld.x;
      const worldCy = om.cy + deltaWorld.y;

      el.x = worldCx - nw * 0.5;
      el.y = worldCy - nh * 0.5;
      el.width = nw;
      el.height = nh;
      this._scheduleRender();
      return;
    }

    if (g.kind === 'rotate') {
      g.moved = true;
      const el = this._getElementById(g.id);
      if (!el) return;
      const curAngle = Math.atan2(world.y - g.cy, world.x - g.cx);
      let nextAngle = g.origAngle + (curAngle - g.startAngle);
      if (ev.shiftKey) {
        const step = Math.PI / 12; // 15 deg snap
        nextAngle = Math.round(nextAngle / step) * step;
      }
      el.angle = Math.round(nextAngle * 1000) / 1000;
      this._scheduleRender();
      return;
    }

    if (g.kind === 'marquee') {
      g.curWorld = world;
      const minX = Math.min(g.startWorld.x, world.x);
      const minY = Math.min(g.startWorld.y, world.y);
      const maxX = Math.max(g.startWorld.x, world.x);
      const maxY = Math.max(g.startWorld.y, world.y);
      this.selectedIds = new Set(g.baseSelected);
      for (const el of this._getActiveElements()) {
        const b = getElementAabb(el);
        const overlaps = b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY;
        if (overlaps) this.selectedIds.add(nfc(el.id));
      }
      this._syncStyleBarUi();
      this._scheduleRender();
      return;
    }

    if (g.kind === 'draw') {
      const el = g.tempEl;
      if (g.tool === 'freedraw') {
        const dx = world.x - g.startWorld.x;
        const dy = world.y - g.startWorld.y;
        const last = el.points[el.points.length - 1];
        if (Math.hypot(dx - last[0], dy - last[1]) >= 2 / Math.max(0.25, this.camera.zoom)) {
          el.points.push([Math.round(dx * 10) / 10, Math.round(dy * 10) / 10]);
          el.pressures.push(clamp(ev.pressure > 0 ? ev.pressure : 0.5, 0.15, 1));
          g.moved = true;
        }
        const m = getElementMetrics(el);
        el.width = m.w;
        el.height = m.h;
      } else if (g.tool === 'line' || g.tool === 'arrow') {
        const ex = this._snap(world.x);
        const ey = this._snap(world.y);
        const dx = ex - g.startWorld.x;
        const dy = ey - g.startWorld.y;
        el.points = [[0, 0], [dx, dy]];
        el.width = Math.abs(dx);
        el.height = Math.abs(dy);
        if (Math.hypot(dx, dy) > 4) g.moved = true;
      } else {
        const ex = this._snap(world.x);
        const ey = this._snap(world.y);
        let dx = ex - g.startWorld.x;
        let dy = ey - g.startWorld.y;
        if (g.tool === 'frame') {
          // Lock 16:9 aspect ratio for frames by default unless Shift unlocks
          if (!ev.shiftKey && Math.abs(dx) > 4) {
            const absH = Math.abs(dx) * (9 / 16);
            dy = (dy >= 0 ? 1 : -1) * absH;
          }
        } else if (ev.shiftKey) {
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          dx = (dx >= 0 ? 1 : -1) * side;
          dy = (dy >= 0 ? 1 : -1) * side;
        }
        el.x = dx >= 0 ? g.startWorld.x : g.startWorld.x + dx;
        el.y = dy >= 0 ? g.startWorld.y : g.startWorld.y + dy;
        el.width = Math.abs(dx);
        el.height = Math.abs(dy);
        if (el.width > 4 || el.height > 4) g.moved = true;
      }
      this._scheduleRender();
    }
  }

  _onPointerUp(ev) {
    if (!this._gesture) return;
    const g = this._gesture;
    if (ev.pointerId !== undefined && g.pointerId !== undefined && ev.pointerId !== g.pointerId) return;
    this._tryReleasePointerCapture(ev.pointerId);
    this._gesture = null;
    this._updateCursor();

    if (g.kind === 'pan' || g.kind === 'marquee') {
      this._scheduleRender();
      this._flushPendingServerRefresh();
      return;
    }

    if (g.kind === 'move') {
      if (!g.moved) {
        if (g.rollbackDoc) this._restoreDoc(g.rollbackDoc);
        this._flushPendingServerRefresh();
        return;
      }
      const updates = [];
      const byId = this._getElementMap();
      for (const id of g.origById.keys()) {
        const cur = byId.get(id);
        if (cur) updates.push(cloneJson(cur));
      }
      if (updates.length > 0) {
        this._commitElements(updates, { optimistic: false, rollbackDoc: g.rollbackDoc });
      }
      this._flushPendingServerRefresh();
      return;
    }

    if (g.kind === 'resize' || g.kind === 'rotate') {
      if (!g.moved) {
        if (g.rollbackDoc) this._restoreDoc(g.rollbackDoc);
        this._flushPendingServerRefresh();
        return;
      }
      const cur = this._getElementById(g.id);
      if (cur) {
        this._commitElements([cloneJson(cur)], { optimistic: false, rollbackDoc: g.rollbackDoc });
      }
      this._flushPendingServerRefresh();
      return;
    }

    if (g.kind === 'draw') {
      const el = g.tempEl;
      if (g.tool === 'frame') {
        if (!g.moved) {
          // Click with Frame tool creates a canonical 1920x1080 frame
          el.width = DEFAULT_FRAME_W;
          el.height = DEFAULT_FRAME_H;
          g.moved = true;
        } else {
          el.width = Math.max(160, el.width);
          el.height = Math.max(90, el.height);
        }
      }
      if (g.moved) {
        const cleanEl = cloneJson(el);
        delete cleanEl.id;
        this._commitElements([cleanEl], { optimistic: true, tempEl: el, selectCreated: true });
        if (g.tool !== 'freedraw') {
          this.setTool('select');
        }
      } else {
        this._scheduleRender();
      }
      this._flushPendingServerRefresh();
      return;
    }

    this._flushPendingServerRefresh();
  }

  _onDoubleClick(ev) {
    if (!this.active || this._corrupted || this._isInlineComposing) return;
    const { sx, sy } = this._eventToLocal(ev);
    const world = this.screenToWorld(sx, sy);

    const hit = this._hitTestElement(world.x, world.y);
    if (!hit) return;

    if (hit.type === 'text') {
      ev.preventDefault();
      this._openInlineTextEditor({
        kind: 'text',
        isNew: false,
        id: nfc(hit.id),
        x: hit.x,
        y: hit.y,
        width: Math.max(120, hit.width || 240),
        height: Math.max(36, hit.height || 44),
        fontSize: hit.fontSize || 28,
        text: nfc(hit.text || ''),
      });
      return;
    }

    if (hit.type === 'frame' && this._pointHitsFrameHeader(world.x, world.y, hit)) {
      ev.preventDefault();
      const headerReserve = Math.max(46, getFrameHeaderLayout(this.camera.zoom).totalReserve);
      this._openInlineTextEditor({
        kind: 'frame',
        isNew: false,
        id: nfc(hit.id),
        x: hit.x,
        y: hit.y - headerReserve,
        width: Math.max(240, Math.min(720, hit.width * 0.6)),
        height: 44,
        fontSize: 22,
        text: nfc(hit.name || ''),
      });
    }
  }

  _onWheel(ev) {
    if (!this.active) return;
    ev.preventDefault();
    const { sx, sy } = this._eventToLocal(ev);
    const scale = ev.deltaMode === 1 ? 16 : (ev.deltaMode === 2 ? (this._cssH || 720) : 1);
    const rawDx = ev.deltaX * scale;
    const rawDy = ev.deltaY * scale;

    if (ev.ctrlKey || ev.metaKey) {
      const worldBefore = this.screenToWorld(sx, sy);
      const factor = rawDy < 0 ? 1.12 : 1 / 1.12;
      const nextZoom = clamp(this.camera.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      this.camera.zoom = nextZoom;
      this.camera.x = sx - worldBefore.x * nextZoom;
      this.camera.y = sy - worldBefore.y * nextZoom;
      this._syncActionStripUi();
      this._positionInlineEditor();
      this._scheduleRender();
    } else {
      const dx = ev.shiftKey && Math.abs(rawDx) < 1 ? rawDy : rawDx;
      const dy = ev.shiftKey && Math.abs(rawDx) < 1 ? 0 : rawDy;
      this.camera.x -= dx;
      this.camera.y -= dy;
      this._positionInlineEditor();
      this._scheduleRender();
    }
  }

  _positionInlineEditor() {
    const ed = this._editing;
    if (!ed?.el) return;
    const pos = this.worldToScreen(ed.x, ed.y);
    const fontPx = clamp(Math.round((ed.fontSize || 28) * this.camera.zoom), 13, 42);
    const boxW = clamp(Math.round((ed.width || 240) * this.camera.zoom), 160, Math.max(220, (this._cssW || 800) - 48));
    ed.el.style.left = `${Math.round(clamp(pos.x, 8, Math.max(8, (this._cssW || 800) - boxW - 8)))}px`;
    ed.el.style.top = `${Math.round(clamp(pos.y, 48, Math.max(48, (this._cssH || 600) - 64)))}px`;
    ed.el.style.width = `${boxW}px`;
    ed.el.style.fontSize = `${fontPx}px`;
  }

  _openInlineTextEditor(spec) {
    if (this._editing) this._commitInlineEditor();
    const host = this._dom.inlineHost;
    if (!host) return;
    host.textContent = '';

    const el = document.createElement(spec.kind === 'frame' ? 'input' : 'textarea');
    el.id = 'board-inline-editor';
    el.className = spec.kind === 'frame' ? 'fm-board-inline-input' : 'fm-board-inline-textarea';
    if (spec.kind === 'frame') {
      el.type = 'text';
      el.placeholder = t('board.inlineFramePlaceholder');
    } else {
      el.rows = 2;
      el.placeholder = t('board.inlineTextPlaceholder');
    }
    el.value = nfc(spec.text || '');

    const state = {
      ...spec,
      el,
      committed: false,
      cancelled: false,
    };
    this._editing = state;
    this._positionInlineEditor();

    el.addEventListener('compositionstart', () => {
      this._isInlineComposing = true;
    });
    el.addEventListener('compositionend', () => {
      this._isInlineComposing = false;
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229 || this._isInlineComposing) {
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this._cancelInlineEditor();
        return;
      }
      if (ev.key === 'Enter' && (spec.kind === 'frame' || !ev.shiftKey)) {
        ev.preventDefault();
        ev.stopPropagation();
        this._commitInlineEditor();
      }
    });
    el.addEventListener('blur', () => {
      if (!state.committed && !state.cancelled && !this._isInlineComposing) {
        this._commitInlineEditor();
      }
    });

    host.appendChild(el);
    el.focus();
    if (spec.text) {
      el.select?.();
    }
  }

  _commitInlineEditor() {
    const ed = this._editing;
    if (!ed || ed.committed || ed.cancelled) return;
    ed.committed = true;
    const rawVal = nfc(ed.el.value || '');
    ed.el.remove();
    this._editing = null;
    this._isInlineComposing = false;

    const trimmed = rawVal.trim();
    if (ed.kind === 'frame') {
      const existing = this._getElementById(ed.id);
      if (existing && trimmed && trimmed !== existing.name) {
        this._commitElements([{ ...cloneJson(existing), name: trimmed }], { optimistic: true });
      }
    } else if (ed.isNew) {
      if (trimmed) {
        const fontSize = ed.fontSize || 32;
        const lines = rawVal.split('\n');
        const maxLen = lines.reduce((acc, line) => Math.max(acc, Array.from(line).length), 1);
        const estW = Math.max(120, Math.round(maxLen * fontSize * 0.62));
        const estH = Math.max(fontSize * 1.4, Math.round(lines.length * fontSize * 1.25));
        this._commitElements([{
          type: 'text',
          x: ed.x,
          y: ed.y,
          width: estW,
          height: estH,
          text: rawVal.normalize('NFC'),
          fontSize,
          lineHeight: 1.25,
          textAlign: 'left',
          verticalAlign: 'top',
          strokeColor: this._defaults.strokeColor,
          backgroundColor: 'transparent',
          strokeWidth: 1,
          opacity: this._defaults.opacity,
        }], { optimistic: false, selectCreated: true });
        this.setTool('select');
      }
    } else {
      const existing = this._getElementById(ed.id);
      if (existing) {
        if (!trimmed) {
          this._deleteIds([ed.id]);
        } else if (rawVal.normalize('NFC') !== nfc(existing.text || '')) {
          const fontSize = existing.fontSize || 28;
          const lines = rawVal.split('\n');
          const maxLen = lines.reduce((acc, line) => Math.max(acc, Array.from(line).length), 1);
          const estW = Math.max(120, Math.round(maxLen * fontSize * 0.62));
          const estH = Math.max(fontSize * 1.4, Math.round(lines.length * fontSize * 1.25));
          this._commitElements([{
            ...cloneJson(existing),
            text: rawVal.normalize('NFC'),
            width: estW,
            height: estH,
          }], { optimistic: true });
        }
      }
    }
    this._flushPendingServerRefresh();
  }

  _cancelInlineEditor() {
    const ed = this._editing;
    if (!ed) return;
    ed.cancelled = true;
    ed.el.remove();
    this._editing = null;
    this._isInlineComposing = false;
    this._flushPendingServerRefresh();
  }

  _applyStylePatch(patch, rollbackDoc = null) {
    if (patch.strokeColor !== undefined) this._defaults.strokeColor = patch.strokeColor;
    if (patch.backgroundColor !== undefined) this._defaults.backgroundColor = patch.backgroundColor;
    if (patch.strokeWidth !== undefined) this._defaults.strokeWidth = patch.strokeWidth;
    if (patch.opacity !== undefined) this._defaults.opacity = patch.opacity;
    this._syncStyleBarUi();

    if (this._corrupted || this.selectedIds.size === 0) return;
    const byId = this._getElementMap();
    const updates = [];
    for (const id of this.selectedIds) {
      const el = byId.get(id);
      if (!el) continue;
      const next = cloneJson(el);
      if (patch.strokeColor !== undefined) next.strokeColor = patch.strokeColor;
      if (patch.backgroundColor !== undefined) next.backgroundColor = patch.backgroundColor;
      if (patch.strokeWidth !== undefined) next.strokeWidth = patch.strokeWidth;
      if (patch.opacity !== undefined) next.opacity = patch.opacity;
      updates.push(next);
    }
    if (updates.length > 0) {
      this._commitElements(updates, { optimistic: true, rollbackDoc });
    }
  }

  selectAll() {
    this.selectedIds = new Set(this._getActiveElements().map((el) => nfc(el.id)));
    this._syncStyleBarUi();
    this._scheduleRender();
  }

  deleteSelected() {
    if (this._corrupted || this.selectedIds.size === 0) return;
    this._deleteIds(Array.from(this.selectedIds));
  }

  duplicateSelected() {
    if (this._corrupted || this.selectedIds.size === 0) return;
    const byId = this._getElementMap();
    const clones = [];
    for (const id of this.selectedIds) {
      const el = byId.get(id);
      if (!el) continue;
      const copy = cloneJson(el);
      delete copy.id;
      copy.x = (Number.isFinite(copy.x) ? copy.x : 0) + (copy.type === 'frame' ? 80 : 40);
      copy.y = (Number.isFinite(copy.y) ? copy.y : 0) + (copy.type === 'frame' ? 80 : 40);
      if (copy.type === 'frame') {
        copy.name = nfc(`${copy.name || t('board.defaultFrameName', { num: this.frames.length + 1 })}${t('board.frameCopySuffix')}`);
      }
      clones.push(copy);
    }
    if (clones.length > 0) {
      this._commitElements(clones, { optimistic: false, selectCreated: true });
    }
  }

  nudgeSelected(dx, dy) {
    if (this._corrupted || this.selectedIds.size === 0) return;
    const byId = this._getElementMap();
    const updates = [];
    for (const id of this.selectedIds) {
      const el = byId.get(id);
      if (!el) continue;
      const next = cloneJson(el);
      next.x = (Number.isFinite(next.x) ? next.x : 0) + dx;
      next.y = (Number.isFinite(next.y) ? next.y : 0) + dy;
      updates.push(next);
    }
    if (updates.length > 0) {
      this._commitElements(updates, { optimistic: true });
    }
  }

  _restoreDoc(prevDoc, prevSelectedIds = null) {
    this.doc = cloneJson(prevDoc);
    this.frames = resolveFrameList(this.doc);
    this.draftCount = this._getActiveElements().filter((el) => el.customData?.fremionBoard?.draft === true).length;
    if (prevSelectedIds) {
      this.selectedIds = new Set(prevSelectedIds);
    } else {
      const activeIds = new Set(this._getActiveElements().map((el) => nfc(el.id)));
      for (const id of Array.from(this.selectedIds)) {
        if (!activeIds.has(id)) this.selectedIds.delete(id);
      }
    }
    this._syncActionStripUi();
    this._syncFrameStripUi();
    this._syncStyleBarUi();
    this._syncEmptyHint();
    this._scheduleRender();
  }

  async addFrame(opts = {}) {
    if (this._corrupted) return null;
    const name = nfc(opts.name || t('board.defaultFrameName', { num: this.frames.length + 1 })).trim();
    const last = this.frames[this.frames.length - 1] ?? null;
    const x = Number.isFinite(opts.x) ? opts.x : (last ? last.x + last.width + DEFAULT_FRAME_GAP : 0);
    const y = Number.isFinite(opts.y) ? opts.y : (last ? last.y : 0);
    return this._enqueueMutation(async () => {
      const prevDoc = cloneJson(this.doc);
      const prevSel = new Set(this.selectedIds);
      this._inFlightLocalDraws += 1;
      try {
        const res = await fetch('/api/board/draw', {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify({
            addFrame: { name, x, y, width: DEFAULT_FRAME_W, height: DEFAULT_FRAME_H },
            author: 'human',
            draft: false,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        this._applySnapshot(data, { fromMutation: true });
        if (Array.isArray(data.added) && data.added.length > 0) {
          const fid = nfc(data.added[0]);
          this.selectedIds = new Set([fid]);
          this._syncStyleBarUi();
          this.focusFrame(fid, { animate: true });
        }
        return data;
      } catch (err) {
        this._restoreDoc(prevDoc, prevSel);
        this._showToastKey('board.saveFailed', { error: err?.message || t('board.errUnknown') }, 'error');
        return null;
      } finally {
        this._inFlightLocalDraws = Math.max(0, this._inFlightLocalDraws - 1);
      }
    });
  }

  _commitElements(elements, { optimistic = true, tempEl = null, selectCreated = false, rollbackDoc = null } = {}) {
    if (this._corrupted || !Array.isArray(elements) || elements.length === 0) return Promise.resolve(null);
    return this._enqueueMutation(async () => {
      const prevDoc = rollbackDoc ? cloneJson(rollbackDoc) : cloneJson(this.doc);
      const prevSel = new Set(this.selectedIds);
      if (optimistic) {
        if (tempEl) {
          this.doc.elements.push(tempEl);
        } else {
          const byId = this._getElementMap();
          for (const el of elements) {
            if (el.id && byId.has(nfc(el.id))) {
              Object.assign(byId.get(nfc(el.id)), el);
            }
          }
        }
        this._scheduleRender();
      }
      this._inFlightLocalDraws += 1;
      try {
        const res = await fetch('/api/board/draw', {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify({
            elements,
            author: 'human',
            draft: false,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        this._applySnapshot(data, { fromMutation: true });
        if (selectCreated && Array.isArray(data.added) && data.added.length > 0) {
          this.selectedIds = new Set(data.added.map((s) => nfc(s)));
          this._syncStyleBarUi();
          this._scheduleRender();
        }
        return data;
      } catch (err) {
        this._restoreDoc(prevDoc, prevSel);
        this._showToastKey('board.saveFailed', { error: err?.message || t('board.errUnknown') }, 'error');
        return null;
      } finally {
        this._inFlightLocalDraws = Math.max(0, this._inFlightLocalDraws - 1);
      }
    });
  }

  _deleteIds(ids) {
    if (this._corrupted || !Array.isArray(ids) || ids.length === 0) return Promise.resolve(null);
    return this._enqueueMutation(async () => {
      const prevDoc = cloneJson(this.doc);
      const prevSel = new Set(this.selectedIds);
      const delSet = new Set(ids.map((s) => nfc(s)));
      for (const el of this.doc.elements) {
        if (el && delSet.has(nfc(el.id))) el.isDeleted = true;
      }
      for (const id of delSet) this.selectedIds.delete(id);
      this._syncStyleBarUi();
      this._scheduleRender();
      this._inFlightLocalDraws += 1;
      try {
        const res = await fetch('/api/board/draw', {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify({
            elements: [],
            deleteIds: Array.from(delSet),
            author: 'human',
            draft: false,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        this._applySnapshot(data, { fromMutation: true });
        return data;
      } catch (err) {
        this._restoreDoc(prevDoc, prevSel);
        this._showToastKey('board.saveFailed', { error: err?.message || t('board.errUnknown') }, 'error');
        return null;
      } finally {
        this._inFlightLocalDraws = Math.max(0, this._inFlightLocalDraws - 1);
      }
    });
  }

  _enqueueMutation(fn) {
    const next = this._mutationChain.then(fn, fn);
    this._mutationChain = next.catch(() => {}).then(() => {
      if (this._pendingServerRefresh) {
        this._flushPendingServerRefresh();
      }
    });
    return next;
  }

  async undo() {
    if (this._corrupted) {
      this._showToastKey('board.corruptedTitle', null, 'error');
      return false;
    }
    if (!this.canUndo) {
      this._showToastKey('board.undoEmpty', null, 'info');
      return false;
    }
    return this._enqueueMutation(async () => {
      if (this._corrupted) {
        this._showToastKey('board.corruptedTitle', null, 'error');
        return false;
      }
      if (!this.canUndo) {
        return false;
      }
      try {
        const res = await fetch('/api/board/undo', {
          method: 'POST',
          headers: this.buildHeaders(),
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (data?.corrupted) this.setCorruptedError(data.error);
          else this._showToastKey('board.saveFailed', { error: data?.error || `HTTP ${res.status}` }, 'error');
          return false;
        }
        this._applySnapshot(data, { fromMutation: true });
        this._showToastKey('board.undoDone', null, 'info');
        return true;
      } catch (err) {
        this._showToastKey('board.saveFailed', { error: err?.message || t('board.errUnknown') }, 'error');
        return false;
      }
    });
  }

  async redo() {
    if (this._corrupted) {
      this._showToastKey('board.corruptedTitle', null, 'error');
      return false;
    }
    if (!this.canRedo) {
      this._showToastKey('board.redoEmpty', null, 'info');
      return false;
    }
    return this._enqueueMutation(async () => {
      if (this._corrupted) {
        this._showToastKey('board.corruptedTitle', null, 'error');
        return false;
      }
      if (!this.canRedo) {
        return false;
      }
      try {
        const res = await fetch('/api/board/redo', {
          method: 'POST',
          headers: this.buildHeaders(),
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (data?.corrupted) this.setCorruptedError(data.error);
          else this._showToastKey('board.saveFailed', { error: data?.error || `HTTP ${res.status}` }, 'error');
          return false;
        }
        this._applySnapshot(data, { fromMutation: true });
        this._showToastKey('board.redoDone', null, 'info');
        return true;
      } catch (err) {
        this._showToastKey('board.saveFailed', { error: err?.message || t('board.errUnknown') }, 'error');
        return false;
      }
    });
  }

  async acceptAllDrafts() {
    if (this._corrupted) return false;
    if (this.draftCount <= 0) {
      this._showToastKey('board.acceptDraftsEmpty', null, 'info');
      return false;
    }
    return this._enqueueMutation(async () => {
      if (this._corrupted || this.draftCount <= 0) return false;
      try {
        const res = await fetch('/api/board/accept-drafts', {
          method: 'POST',
          headers: this.buildHeaders(),
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        this._applySnapshot(data, { fromMutation: true });
        this._showToastKey('board.acceptDraftsDone', { count: data.acceptedCount ?? 0 }, 'ok');
        return true;
      } catch (err) {
        this._showToastKey('board.saveFailed', { error: err?.message || t('board.errUnknown') }, 'error');
        return false;
      }
    });
  }

  fitToBoard({ animate = false } = {}) {
    const { width, height } = this._getCanvasMetrics();
    const vpRect = this._dom.viewport?.getBoundingClientRect?.();
    let chromeBottom = width <= 1460 ? 84 : 52;
    if (vpRect && vpRect.height > 0) {
      const asRect = this._dom.actionStrip?.getBoundingClientRect?.();
      if (asRect && asRect.height > 0) {
        chromeBottom = Math.max(chromeBottom, asRect.bottom - vpRect.top);
      }
      if (this._dom.styleBar && !this._dom.styleBar.hidden) {
        const sbRect = this._dom.styleBar.getBoundingClientRect?.();
        if (sbRect && sbRect.height > 0) {
          chromeBottom = Math.max(chromeBottom, sbRect.bottom - vpRect.top);
        }
      }
    }
    // Always reserve >= 36px clearance above frame top/header for the rotation handle knob
    const padTop = Math.max(width <= 1460 ? 112 : 84, Math.ceil(chromeBottom) + 38);
    const padBottom = width <= 960 ? 74 : 68;
    const padX = width <= 960 ? 52 : 72;
    const innerW = Math.max(80, width - padX * 2);
    const innerH = Math.max(80, height - padTop - padBottom);
    const bounds = computeBoardBounds(this.doc, { zoom: 0.4 });
    const nextZoom = clamp(Math.min(innerW / Math.max(1, bounds.width), innerH / Math.max(1, bounds.height)), MIN_ZOOM, 1.5);
    const nextX = width * 0.5 - (bounds.x + bounds.width * 0.5) * nextZoom;
    const nextY = (padTop + (height - padBottom)) * 0.5 - (bounds.y + bounds.height * 0.5) * nextZoom;
    this._animateCameraTo(nextX, nextY, nextZoom, animate);
  }

  focusFrame(frameRef, { animate = true } = {}) {
    const fb = computeFrameBounds(this.doc, frameRef);
    if (!fb) return;
    const { width, height } = this._getCanvasMetrics();
    const pad = 72;
    const innerW = Math.max(80, width - pad * 2);
    const innerH = Math.max(80, height - pad * 2 - 44);
    const targetH = fb.height + 70;
    const nextZoom = clamp(Math.min(innerW / Math.max(1, fb.width), innerH / Math.max(1, targetH)), MIN_ZOOM, 2.0);
    const nextX = width * 0.5 - (fb.x + fb.width * 0.5) * nextZoom;
    const nextY = height * 0.5 - (fb.y - 24 + targetH * 0.5) * nextZoom;
    this.selectedIds = new Set([fb.id]);
    this._syncStyleBarUi();
    this._syncFrameStripUi();
    this._animateCameraTo(nextX, nextY, nextZoom, animate);
  }

  zoomByFactor(factor) {
    const { width, height } = this._getCanvasMetrics();
    const cx = width * 0.5;
    const cy = height * 0.5;
    const wb = this.screenToWorld(cx, cy);
    const nextZoom = clamp(this.camera.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    this.camera.zoom = nextZoom;
    this.camera.x = cx - wb.x * nextZoom;
    this.camera.y = cy - wb.y * nextZoom;
    this._syncActionStripUi();
    this._positionInlineEditor();
    this._scheduleRender();
  }

  setZoom100() {
    const { width, height } = this._getCanvasMetrics();
    const cx = width * 0.5;
    const cy = height * 0.5;
    const wb = this.screenToWorld(cx, cy);
    this.camera.zoom = 1.0;
    this.camera.x = cx - wb.x;
    this.camera.y = cy - wb.y;
    this._syncActionStripUi();
    this._positionInlineEditor();
    this._scheduleRender();
  }

  _animateCameraTo(tx, ty, tz, animate) {
    if (this._animCameraRaf !== null) {
      cancelAnimationFrame(this._animCameraRaf);
      this._animCameraRaf = null;
    }
    if (!animate) {
      this.camera = { x: tx, y: ty, zoom: tz };
      this._syncActionStripUi();
      this._scheduleRender();
      return;
    }
    const sx = this.camera.x;
    const sy = this.camera.y;
    const sz = this.camera.zoom;
    const startMs = performance.now();
    const durationMs = 200;
    const tick = (now) => {
      const p = clamp((now - startMs) / durationMs, 0, 1);
      const ease = 1 - (1 - p) ** 3;
      this.camera.x = sx + (tx - sx) * ease;
      this.camera.y = sy + (ty - sy) * ease;
      this.camera.zoom = sz + (tz - sz) * ease;
      this._syncActionStripUi();
      this._renderNow();
      if (p < 1) {
        this._animCameraRaf = requestAnimationFrame(tick);
      } else {
        this._animCameraRaf = null;
      }
    };
    this._animCameraRaf = requestAnimationFrame(tick);
  }

  _abortCaptureFetch() {
    if (this._captureAbort) {
      try { this._captureAbort.abort(); } catch { /* ignore */ }
      this._captureAbort = null;
    }
  }

  _revokeCaptureBlobUrl() {
    if (this._captureBlobUrl) {
      try { URL.revokeObjectURL(this._captureBlobUrl); } catch { /* ignore */ }
      this._captureBlobUrl = null;
    }
  }

  _setCaptureDownloadEnabled(enabled, blobUrl = '') {
    const link = this._dom.capDownloadLink;
    if (!link) return;
    if (enabled && blobUrl) {
      link.href = blobUrl;
      link.classList.remove('is-disabled');
      link.setAttribute('aria-disabled', 'false');
      link.removeAttribute('tabindex');
    } else {
      link.removeAttribute('href');
      link.classList.add('is-disabled');
      link.setAttribute('aria-disabled', 'true');
      link.setAttribute('tabindex', '-1');
    }
  }

  _syncCaptureStatusText() {
    const statusEl = this._dom.capStatus;
    if (!statusEl) return;
    if (this._captureState === 'loading') {
      statusEl.className = 'fm-modal-hint';
      statusEl.textContent = t('board.captureLoading');
      statusEl.hidden = false;
    } else if (this._captureState === 'error') {
      statusEl.className = 'fm-modal-hint fm-board-capture-error';
      if (this._captureErrorInfo?.status === 503) {
        statusEl.textContent = t('board.captureBusy');
      } else {
        statusEl.textContent = t('board.captureFailed', {
          error: this._captureErrorInfo?.message || t('board.errUnknown'),
        });
      }
      statusEl.hidden = false;
    } else {
      statusEl.hidden = true;
    }
  }

  async _fetchCapturePng() {
    this._abortCaptureFetch();
    this._revokeCaptureBlobUrl();
    const ac = new AbortController();
    this._captureAbort = ac;
    this._captureState = 'loading';
    this._captureErrorInfo = null;
    this._dom.capImg.hidden = true;
    this._dom.capImg.removeAttribute('src');
    this._dom.capRetryBtn.hidden = true;
    this._setCaptureDownloadEnabled(false);
    this._syncCaptureStatusText();

    const url = `/api/board/capture.png?frame=all&width=1280&height=720&seq=${this.seq}`;
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ac.signal });
      if (ac.signal.aborted || this._captureAbort !== ac) return;
      if (!res.ok) {
        let serverError = '';
        try {
          const errJson = await res.json();
          serverError = typeof errJson?.error === 'string' ? errJson.error : '';
        } catch {
          serverError = '';
        }
        this._captureState = 'error';
        this._captureErrorInfo = {
          status: res.status,
          message: serverError || `HTTP ${res.status}`,
        };
        this._dom.capRetryBtn.hidden = false;
        this._syncCaptureStatusText();
        return;
      }
      const mediaType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (mediaType !== 'image/png') {
        this._captureState = 'error';
        this._captureErrorInfo = {
          status: res.status,
          message: mediaType || `HTTP ${res.status}`,
        };
        this._dom.capRetryBtn.hidden = false;
        this._syncCaptureStatusText();
        return;
      }
      const blob = await res.blob();
      if (ac.signal.aborted || this._captureAbort !== ac) return;
      const blobUrl = URL.createObjectURL(blob);
      this._captureBlobUrl = blobUrl;
      this._dom.capImg.onload = () => {
        if (this._captureBlobUrl !== blobUrl) return;
        this._captureState = 'ready';
        this._syncCaptureStatusText();
        this._dom.capImg.hidden = false;
        this._setCaptureDownloadEnabled(true, blobUrl);
      };
      this._dom.capImg.onerror = () => {
        if (this._captureBlobUrl !== blobUrl) return;
        this._revokeCaptureBlobUrl();
        this._captureState = 'error';
        this._captureErrorInfo = { status: 0, message: t('board.errUnknown') };
        this._dom.capImg.hidden = true;
        this._dom.capRetryBtn.hidden = false;
        this._setCaptureDownloadEnabled(false);
        this._syncCaptureStatusText();
      };
      this._dom.capImg.src = blobUrl;
    } catch (err) {
      if (err?.name === 'AbortError' || ac.signal.aborted || this._captureAbort !== ac) return;
      this._captureState = 'error';
      this._captureErrorInfo = {
        status: 0,
        message: err?.message || t('board.errNetwork'),
      };
      this._dom.capRetryBtn.hidden = false;
      this._syncCaptureStatusText();
    } finally {
      if (this._captureAbort === ac) {
        this._captureAbort = null;
      }
    }
  }

  openCaptureModal() {
    if (this._corrupted) return;
    if (this._editing) this._cancelInlineEditor();
    this._prevFocus = document.activeElement instanceof Element ? document.activeElement : null;
    this._captureModalOpen = true;
    this._dom.captureBackdrop.hidden = false;
    this._fetchCapturePng().catch(() => {});
    this._dom.capCloseBtn.focus();
  }

  closeCaptureModal({ restoreFocus = true } = {}) {
    if (!this._captureModalOpen) return;
    this._captureModalOpen = false;
    this._abortCaptureFetch();
    this._dom.capImg.onload = null;
    this._dom.capImg.onerror = null;
    this._dom.capImg.removeAttribute('src');
    this._dom.capImg.hidden = true;
    this._setCaptureDownloadEnabled(false);
    this._revokeCaptureBlobUrl();
    this._captureState = 'idle';
    this._captureErrorInfo = null;
    this._dom.captureBackdrop.hidden = true;
    if (restoreFocus && this._prevFocus?.isConnected) {
      try { this._prevFocus.focus(); } catch { /* ignore */ }
    }
    this._prevFocus = null;
  }

  openCompileModal() {
    if (this._corrupted) return;
    if (this._editing) this._cancelInlineEditor();
    this._prevFocus = document.activeElement instanceof Element ? document.activeElement : null;
    this._compileModalOpen = true;
    this._compileResult = null;
    const meta = this.getSceneMeta();
    const defaults = computeDefaultCompilePath(meta?.relPath || '');
    this._dom.outInput.value = defaults.outPath;
    this._dom.idInput.value = defaults.sceneId;
    this._dom.titleInput.value = nfc(this.frames[0]?.name || '');
    this._dom.includeDraftsCheck.checked = true;
    this._dom.includeDraftsLbl.textContent = t('board.compileIncludeDrafts', { count: this.draftCount });
    this._dom.overwriteCheck.checked = false;
    this._dom.compileFeedback.hidden = true;
    this._dom.compileFeedback.textContent = '';
    this._dom.compileFeedback.className = 'fm-board-compile-feedback';
    this._dom.openStageBtn.hidden = true;
    this._dom.submitBtn.className = 'fm-btn fm-btn-primary';
    this._dom.submitBtn.textContent = t('board.compileSubmit');
    this._dom.compileBackdrop.hidden = false;
    this._validateCompileModal();
    this._dom.outInput.focus();
    this._dom.outInput.select?.();
  }

  closeCompileModal({ restoreFocus = true } = {}) {
    if (!this._compileModalOpen) return;
    this._compileModalOpen = false;
    this._dom.compileBackdrop.hidden = true;
    if (restoreFocus && this._prevFocus?.isConnected) {
      try { this._prevFocus.focus(); } catch { /* ignore */ }
    }
    this._prevFocus = null;
  }

  _validateCompileModal() {
    const check = sanitizeCompileOutPath(this._dom.outInput.value);
    const activeCount = this._getActiveElements().length;
    if (activeCount === 0) {
      this._dom.submitBtn.disabled = true;
      this._setCompileFeedback(t('board.compileErrEmpty'), 'error');
      return false;
    }
    if (!check.ok) {
      this._dom.submitBtn.disabled = true;
      this._dom.outInput.setAttribute('aria-invalid', 'true');
      this._compileResult = null;
      this._dom.openStageBtn.hidden = true;
      this._dom.submitBtn.className = 'fm-btn fm-btn-primary';
      this._setCompileFeedback(t(check.key), 'error');
      return false;
    }
    this._dom.outInput.removeAttribute('aria-invalid');
    this._dom.submitBtn.disabled = false;
    if (!this._compileResult) {
      this._dom.compileFeedback.hidden = true;
    }
    return true;
  }

  _setCompileFeedback(message, kind = 'info') {
    this._dom.compileFeedback.hidden = false;
    this._dom.compileFeedback.textContent = nfc(message);
    this._dom.compileFeedback.className = `fm-board-compile-feedback is-${kind}`;
  }

  async _submitCompile() {
    if (this._corrupted || !this._validateCompileModal()) return;
    const outPath = sanitizeCompileOutPath(this._dom.outInput.value).value;
    const sceneId = sanitizeSceneId(this._dom.idInput.value);
    const titleVal = nfc(this._dom.titleInput.value).trim();
    const includeDrafts = Boolean(this._dom.includeDraftsCheck.checked);
    const overwrite = Boolean(this._dom.overwriteCheck.checked);

    this._dom.submitBtn.disabled = true;
    this._dom.submitBtn.textContent = t('board.compileCompiling');
    this._dom.openStageBtn.hidden = true;
    this._compileResult = null;

    const sceneGen = this._sceneGen;
    try {
      const payload = { outPath, includeDrafts, overwrite };
      if (sceneId) payload.id = sceneId;
      if (titleVal) payload.title = titleVal;
      const res = await fetch('/api/board/compile', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (sceneGen !== this._sceneGen) return;
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      this._compileResult = data;
      const lines = [t('board.compileSuccess', { path: nfc(data.relPath || outPath) })];
      const hasWarn = data.warning === 'unapproved-drafts' && Number(data.draftCount) > 0;
      if (hasWarn) {
        lines.push(t('board.compileDraftWarning', { count: data.draftCount }));
      }
      this._setCompileFeedback(lines.join(' '), hasWarn ? 'warning' : 'success');
      this._dom.openStageBtn.hidden = false;
      this._dom.submitBtn.className = 'fm-btn';
      this.onStatus(t('board.compileSuccess', { path: nfc(data.relPath || outPath) }), false);
    } catch (err) {
      if (sceneGen !== this._sceneGen) return;
      this._setCompileFeedback(t('board.compileErrFailed', { error: err?.message || t('board.errUnknown') }), 'error');
    } finally {
      if (sceneGen === this._sceneGen) {
        this._dom.submitBtn.textContent = t('board.compileSubmit');
        this._validateCompileModal();
      }
    }
  }

  async _openCompiledInStage() {
    const relPath = this._compileResult?.relPath;
    if (!relPath) return;
    try {
      const res = await fetch('/api/scene/select', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ relPath }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      this.closeCompileModal({ restoreFocus: false });
      this.onOpenCompiledScene?.(data, relPath);
    } catch (err) {
      this._setCompileFeedback(t('board.compileOpenFailed', { error: err?.message || t('board.errUnknown') }), 'error');
    }
  }

  _showToastKey(key, params = null, kind = 'info') {
    this._activeToast = { key, params, kind };
    const message = params ? t(key, params) : t(key);
    this._renderToast(message, kind);
  }

  _showToast(message, kind = 'info') {
    this._activeToast = null;
    this._renderToast(message, kind);
  }

  _renderToast(message, kind = 'info') {
    const el = this._dom.toast;
    if (!el) return;
    el.textContent = nfc(message);
    el.className = `fm-board-toast is-${kind}`;
    el.hidden = false;
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
    }
    this._toastTimer = setTimeout(() => {
      el.hidden = true;
      this._toastTimer = null;
      this._activeToast = null;
    }, 3600);
  }

  _syncCorruptedUi() {
    const banner = this._dom.corruptBanner;
    if (!banner) return;
    banner.hidden = !this._corrupted;
    if (this._corrupted) {
      this._dom.corruptDetail.textContent = nfc(this.loadError || t('board.corruptedBody'));
    }
    const disabled = this._corrupted;
    for (const [id, btn] of this._dom.toolButtons.entries()) {
      if (id === 'select' || id === 'hand') {
        btn.disabled = false;
      } else {
        btn.disabled = disabled;
      }
    }
    this._dom.addFrameBtn.disabled = disabled;
    this._dom.compileBtn.disabled = disabled;
    this._dom.captureBtn.disabled = disabled;
    this._dom.dupBtn.disabled = disabled;
    this._dom.delBtn.disabled = disabled;
    this._dom.frameTitleInput.disabled = disabled;
  }

  _syncToolbarUi() {
    for (const [id, btn] of this._dom.toolButtons.entries()) {
      const active = id === this.activeTool;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  _syncActionStripUi() {
    const snapLbl = this.snapGrid === 0
      ? t('board.snapOff')
      : (this.snapGrid === 10 ? t('board.snap10') : t('board.snap20'));
    this._dom.snapBtn.textContent = `${t('board.snapLabel')}: ${snapLbl}`;
    this._dom.snapBtn.setAttribute('aria-pressed', String(this.snapGrid > 0));
    this._dom.zoomReadoutBtn.textContent = `${Math.round(this.camera.zoom * 100)}%`;
    this._dom.draftBadge.textContent = String(this.draftCount);
    this._dom.acceptBtn.classList.toggle('has-drafts', this.draftCount > 0);
    this._dom.acceptBtn.disabled = this._corrupted || this.draftCount <= 0;
    this._dom.acceptBtn.setAttribute('aria-label', t('board.acceptDraftsAria', { count: this.draftCount }));
  }

  _syncStyleBarUi() {
    const drawTool = this.activeTool !== 'select' && this.activeTool !== 'hand';
    const hasSel = this.selectedIds.size > 0;
    this._dom.styleBar.hidden = this._corrupted || (!hasSel && !drawTool);
    if (this._dom.styleBar.hidden) return;

    const single = this.selectedIds.size === 1
      ? this._getElementById(Array.from(this.selectedIds)[0])
      : null;
    const refStroke = (single?.strokeColor || this._defaults.strokeColor).toUpperCase();
    const refFill = (single?.backgroundColor || this._defaults.backgroundColor).toLowerCase();
    const refWidth = Number(single?.strokeWidth ?? this._defaults.strokeWidth);
    const refOpacity = clamp(Math.round(Number(single?.opacity ?? this._defaults.opacity)), 10, 100);

    for (const btn of this._dom.strokeBtns) {
      const active = btn.dataset.strokeColor.toUpperCase() === refStroke;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of this._dom.fillBtns) {
      const active = btn.dataset.fillColor.toLowerCase() === refFill;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of this._dom.widthBtns) {
      const active = Number(btn.dataset.strokeWidth) === refWidth;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    this._dom.opacitySlider.value = String(refOpacity);
    this._dom.opacityVal.textContent = `${refOpacity}%`;

    const isSingleFrame = Boolean(single && single.type === 'frame');
    this._dom.frameTitleGroup.hidden = !isSingleFrame;
    if (isSingleFrame && document.activeElement !== this._dom.frameTitleInput) {
      this._dom.frameTitleInput.value = nfc(single.name || '');
    }
    this._dom.selActionsGroup.hidden = !hasSel;
  }

  _syncFrameStripUi() {
    const container = this._dom.frameChips;
    if (!container) return;
    container.textContent = '';
    for (const f of this.frames) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'fm-board-frame-chip';
      chip.dataset.boardFrameId = nfc(f.id);
      chip.dataset.boardFrameIndex = String(f.index);
      if (this.selectedIds.has(nfc(f.id))) {
        chip.classList.add('is-active');
        chip.setAttribute('aria-current', 'true');
      }
      if (f.draft) chip.classList.add('is-draft');
      const idxSpan = document.createElement('span');
      idxSpan.className = 'fm-board-frame-chip-num';
      idxSpan.textContent = `#${f.index + 1}`;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'fm-board-frame-chip-name';
      nameSpan.textContent = nfc(f.name || f.id);
      chip.appendChild(idxSpan);
      chip.appendChild(nameSpan);
      chip.addEventListener('click', () => {
        this.focusFrame(f.id, { animate: true });
      });
      container.appendChild(chip);
    }
  }

  _syncEmptyHint() {
    const hasEls = this._getActiveElements().length > 0;
    this._dom.emptyHint.hidden = this._corrupted || hasEls;
  }

  refreshI18n() {
    this._dom.canvas.setAttribute('aria-label', t('board.ariaWorkspace'));
    this._dom.emptyHint.textContent = t('board.emptyHint');
    this._dom.corruptTitle.textContent = t('board.corruptedTitle');
    this._dom.corruptHint.textContent = t('board.corruptedHint');
    if (this._corrupted) {
      this._dom.corruptDetail.textContent = nfc(this.loadError || t('board.corruptedBody'));
    }
    this._dom.reloadBtn.textContent = t('board.reloadBtn');
    this._dom.toolRail.setAttribute('aria-label', t('board.toolRailAria'));
    for (const def of TOOL_DEFS) {
      const btn = this._dom.toolButtons.get(def.id);
      if (btn) {
        btn.setAttribute('aria-label', t(def.labelKey));
        btn.setAttribute('title', t(def.labelKey));
      }
    }
    this._dom.styleBar.setAttribute('aria-label', t('board.styleBarAria'));
    this._dom.strokeLbl.textContent = t('board.strokeColor');
    for (const btn of this._dom.strokeBtns) {
      btn.setAttribute('aria-label', `${t('board.strokeColor')} ${btn.dataset.strokeColor}`);
    }
    this._dom.fillLbl.textContent = t('board.fillColor');
    for (const btn of this._dom.fillBtns) {
      const color = btn.dataset.fillColor;
      const lbl = color === 'transparent' ? t('board.fillTransparent') : color;
      btn.setAttribute('aria-label', `${t('board.fillColor')} ${lbl}`);
      btn.setAttribute('title', lbl);
    }
    this._dom.widthLbl.textContent = t('board.strokeWidth');
    for (const btn of this._dom.widthBtns) {
      btn.setAttribute('aria-label', t('board.strokeWidthAria', { width: btn.dataset.strokeWidth }));
    }
    this._dom.opacityLbl.textContent = t('board.opacity');
    this._dom.opacitySlider.setAttribute('aria-label', t('board.opacity'));
    this._dom.frameTitleLbl.textContent = t('board.frameTitleLabel');
    this._dom.frameTitleInput.setAttribute('aria-label', t('board.frameTitleLabel'));
    this._dom.frameTitleInput.placeholder = t('board.frameTitlePlaceholder');
    this._dom.dupBtn.textContent = t('board.duplicate');
    this._dom.delBtn.textContent = t('board.delete');
    this._dom.actionStrip.setAttribute('aria-label', t('board.actionStripAria'));
    this._dom.snapBtn.setAttribute('title', t('board.snapTitle'));
    this._dom.zoomOutBtn.setAttribute('title', t('board.zoomOutTitle'));
    this._dom.zoomOutBtn.setAttribute('aria-label', t('board.zoomOutTitle'));
    this._dom.zoomInBtn.setAttribute('title', t('board.zoomInTitle'));
    this._dom.zoomInBtn.setAttribute('aria-label', t('board.zoomInTitle'));
    this._dom.zoomReadoutBtn.setAttribute('title', t('board.zoom100Title'));
    this._dom.fitBtn.textContent = t('board.fit');
    this._dom.fitBtn.setAttribute('title', t('board.fitTitle'));
    this._dom.acceptLbl.textContent = t('board.acceptDrafts');
    this._dom.acceptBtn.setAttribute('title', t('board.acceptDraftsTitle'));
    this._dom.captureBtn.textContent = t('board.capturePng');
    this._dom.captureBtn.setAttribute('title', t('board.capturePngTitle'));
    this._dom.compileBtn.textContent = t('board.compileBtn');
    this._dom.compileBtn.setAttribute('title', t('board.compileBtnTitle'));
    this._dom.frameStrip.setAttribute('aria-label', t('board.frameNavAria'));
    this._dom.addFrameBtn.textContent = t('board.addFrame');
    this._dom.addFrameBtn.setAttribute('title', t('board.addFrameTitle'));
    this._dom.compTitle.textContent = t('board.compileTitle');
    this._dom.compCloseBtn.setAttribute('aria-label', t('board.compileClose'));
    this._dom.oneWayBanner.textContent = t('board.compileOneWayNotice');
    this._dom.outLbl.textContent = t('board.compileOutPathLabel');
    this._dom.outInput.placeholder = t('board.compileOutPathPlaceholder');
    this._dom.outHint.textContent = t('board.compileOutPathHint');
    this._dom.idLbl.textContent = t('board.compileSceneIdLabel');
    this._dom.idInput.placeholder = t('board.compileSceneIdPlaceholder');
    this._dom.titleLbl.textContent = t('board.compileTitleLabel');
    this._dom.titleInput.placeholder = t('board.compileTitlePlaceholder');
    this._dom.includeDraftsLbl.textContent = t('board.compileIncludeDrafts', { count: this.draftCount });
    this._dom.overwriteLbl.textContent = t('board.compileOverwrite');
    this._dom.cancelBtn.textContent = t('board.compileCancel');
    this._dom.submitBtn.textContent = t('board.compileSubmit');
    this._dom.openStageBtn.textContent = t('board.compileOpenInStage');
    this._dom.capTitle.textContent = t('board.captureTitle');
    this._dom.capCloseBtn.setAttribute('aria-label', t('board.captureClose'));
    this._dom.capImg.alt = t('board.captureTitle');
    this._dom.capRetryBtn.textContent = t('board.captureRetry');
    this._dom.capDownloadLink.textContent = t('board.captureDownload');
    if (this._captureState === 'loading' || this._captureState === 'error') {
      this._syncCaptureStatusText();
    }
    if (this._activeToast && this._dom.toast && !this._dom.toast.hidden) {
      const msg = this._activeToast.params
        ? t(this._activeToast.key, this._activeToast.params)
        : t(this._activeToast.key);
      this._dom.toast.textContent = nfc(msg);
    }
    this._syncActionStripUi();
  }

  _scheduleRender() {
    if (this._rafScheduled || !this.active) return;
    this._rafScheduled = true;
    this._renderRafId = requestAnimationFrame(() => {
      this._rafScheduled = false;
      this._renderRafId = null;
      if (!this.active) return;
      this._renderNow();
    });
  }

  _renderNow() {
    const canvas = this._dom.canvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height, dpr } = this._getCanvasMetrics();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Build render document including temporary in-progress draw element (no duplication of renderer logic!)
    const renderDoc = this._gesture?.kind === 'draw' && this._gesture.tempEl
      ? { ...this.doc, elements: [...(this.doc.elements || []), this._gesture.tempEl] }
      : this.doc;

    renderBoardCanvas(ctx, renderDoc, {
      width,
      height,
      viewTransform: { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom },
      showGrid: true,
      showSafeMargins: true,
      showDraftBadges: true,
      showSelectionOverlay: false,
      hoverId: null,
    });

    // Draw interactive selection box, 8 resize handles, rotation handle & marquee overlay
    ctx.save();
    ctx.translate(this.camera.x, this.camera.y);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    const inv = 1 / Math.max(0.05, this.camera.zoom);
    const byId = this._getElementMap();

    // Hover outline (rotated cleanly, hidden in corrupted mode)
    if (!this._corrupted && this.hoverId && !this.selectedIds.has(this.hoverId)) {
      const hovered = byId.get(this.hoverId);
      if (hovered) {
        const hm = buildHandleMap(hovered, this.camera.zoom);
        ctx.save();
        ctx.translate(hm.metrics.cx, hm.metrics.cy);
        ctx.rotate(hm.angle);
        ctx.translate(-hm.metrics.cx, -hm.metrics.cy);
        ctx.setLineDash([5 * inv, 4 * inv]);
        ctx.lineWidth = Math.max(1, 1.5 * inv);
        ctx.strokeStyle = BOARD_THEME.hoverStroke;
        ctx.strokeRect(hm.left, hm.top, hm.right - hm.left, hm.bottom - hm.top);
        ctx.restore();
      }
    }

    const showSingleHandles = !this._corrupted && this.selectedIds.size === 1;
    if (!this._corrupted) for (const id of this.selectedIds) {
      const el = byId.get(id);
      if (!el) continue;
      const hm = buildHandleMap(el, this.camera.zoom);
      ctx.save();
      ctx.translate(hm.metrics.cx, hm.metrics.cy);
      ctx.rotate(hm.angle);
      ctx.translate(-hm.metrics.cx, -hm.metrics.cy);

      ctx.strokeStyle = BOARD_THEME.selectStroke;
      ctx.lineWidth = Math.max(1.2, 1.8 * inv);
      ctx.setLineDash([]);
      ctx.strokeRect(hm.left, hm.top, hm.right - hm.left, hm.bottom - hm.top);

      if (showSingleHandles) {
        // Rotation stem + circle above top center
        const rotDist = Math.max(18, 28 * inv);
        const rx = hm.midX;
        const ry = hm.top - rotDist;
        ctx.beginPath();
        ctx.moveTo(hm.midX, hm.top);
        ctx.lineTo(rx, ry);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(rx, ry, Math.max(4, 5.5 * inv), 0, Math.PI * 2);
        ctx.fillStyle = BOARD_THEME.handleFill;
        ctx.fill();
        ctx.lineWidth = Math.max(1.2, 1.6 * inv);
        ctx.stroke();

        // 8 resize handles for non-point elements
        if (el.type !== 'line' && el.type !== 'arrow' && el.type !== 'freedraw') {
          const hs = Math.max(6, 9 * inv);
          const half = hs * 0.5;
          const localHandles = [
            [hm.left, hm.top],
            [hm.midX, hm.top],
            [hm.right, hm.top],
            [hm.right, hm.midY],
            [hm.right, hm.bottom],
            [hm.midX, hm.bottom],
            [hm.left, hm.bottom],
            [hm.left, hm.midY],
          ];
          for (const [hx, hy] of localHandles) {
            ctx.fillStyle = BOARD_THEME.handleFill;
            ctx.strokeStyle = BOARD_THEME.handleStroke;
            ctx.fillRect(hx - half, hy - half, hs, hs);
            ctx.strokeRect(hx - half, hy - half, hs, hs);
          }
        }
      }
      ctx.restore();
    }

    // Marquee selection box
    if (this._gesture?.kind === 'marquee') {
      const a = this._gesture.startWorld;
      const b = this._gesture.curWorld;
      const mx = Math.min(a.x, b.x);
      const my = Math.min(a.y, b.y);
      const mw = Math.abs(b.x - a.x);
      const mh = Math.abs(b.y - a.y);
      ctx.save();
      ctx.fillStyle = 'rgba(234, 179, 8, 0.08)';
      ctx.strokeStyle = BOARD_THEME.selectStroke;
      ctx.lineWidth = Math.max(1, 1.4 * inv);
      ctx.setLineDash([5 * inv, 4 * inv]);
      ctx.fillRect(mx, my, mw, mh);
      ctx.strokeRect(mx, my, mw, mh);
      ctx.restore();
    }

    ctx.restore();
    ctx.restore();
  }

  dispose() {
    this.deactivate();
    this._abortCaptureFetch();
    this._revokeCaptureBlobUrl();
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this._ac.abort();
    this._dom.compileBackdrop?.remove();
    this._dom.captureBackdrop?.remove();
  }
}

export default {
  BoardCanvasController,
};
