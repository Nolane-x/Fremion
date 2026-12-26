/**
 * Fremion Studio — Wave 12 System 8: Visual Composition & Layout Tools (`W12-M4`, `ADR-058`)
 *
 * Pure browser-safe ESM controller providing:
 * - Toggleable Stage Rulers (`px` | `%`) with live mouse crosshair ticks & drag-to-create guides
 * - Persistent draggable/editable guides (Lock/Clear/Add/Edit/Delete)
 * - Smart Guides snapping & equal-spacing distance pills during drag
 * - Align (`L`/`CH`/`R`/`T`/`MV`/`B`) × Target (`canvas` | `selection` | `keyObject`)
 * - Distribute (`H`/`V`), Exact Spacing (`px`), Auto-Arrange (`row` | `column` | `grid`)
 * - Safe Zones (`editorial`, `titleSafe`, `actionSafe`, `rulerReserve`) & Aspect Crop (`16:9`/`9:16`/`1:1`/`4:5`)
 * - Reusable Layout Grid presets (`thirds`, `golden`, `columns12`, `split50`, `split6040`, `mathStage`)
 * - 9-Point Pivot / Anchor matrix & proportional multi-node group transform box
 * - Stage Viewport Zoom (`25%`–`400%`), Fit Screen, Fit Selection, 100%, Hand Pan (`Space+Drag`)
 *
 * Zero node:* imports, zero unsafe DOM sinks, zero unseeded RNG, zero wall-clock calls,
 * zero external URLs, zero inline style strings, strict Vietnamese NFC normalization.
 */

import {
  ALIGN_OPS,
  ASPECT_CROP_PRESETS,
  LAYOUT_GRID_PRESETS,
  PIVOT_PRESETS,
  computeAlignDeltas,
  computeBoundsUnion,
  computeDistributeDeltas,
  computeGridArrangeDeltas,
  computeGroupTransform,
  computeLayoutGridLines,
  computeSafeZoneRects,
  computeSmartGuides,
  resolvePivotCoords,
} from '/src/studio/w12/sidecars/layout-guides-eval.js';

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function roundTo(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function getSvgNs() {
  return document.getElementById('stage-gizmo-overlay')?.namespaceURI
    || document.querySelector('svg')?.namespaceURI
    || '';
}

function svgEl(tag, attrs = {}) {
  const ns = getSvgNs();
  const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  return node;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = String(v);
    } else if (k === 'text') {
      node.textContent = nfc(v);
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
    } else if (k === 'disabled') {
      node.disabled = Boolean(v);
    } else if (k === 'checked') {
      node.checked = Boolean(v);
    } else if (k === 'selected') {
      node.selected = Boolean(v);
    } else if (k === 'value') {
      node.value = String(v);
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (k === 'on' && typeof v === 'object') {
      for (const [evName, fn] of Object.entries(v)) {
        if (typeof fn === 'function') node.addEventListener(evName, fn);
      }
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const arr = Array.isArray(children) ? children : [children];
  for (const child of arr) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(nfc(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4.0;

function isCanvasWorkspaceMode(mode) {
  return mode === 'stage' || mode === 'character' || mode === 'camera';
}

export class CompositionGuidesController {
  constructor(opts = {}) {
    this.t = typeof opts.t === 'function' ? opts.t : (k) => k;
    this.panelRegistry = opts.panelRegistry ?? null;
    this.stageViewportEl = opts.stageViewportEl ?? null;
    this.stageScaleBoxEl = opts.stageScaleBoxEl ?? null;
    this.inspectorPanelEl = opts.inspectorPanelEl ?? null;
    this.getStageContext = opts.getStageContext ?? (() => ({}));
    this.getObjectWorkspace = opts.getObjectWorkspace ?? (() => null);
    this.onCommitLayoutPatch = opts.onCommitLayoutPatch ?? (async () => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this.onSpacePanStart = typeof opts.onSpacePanStart === 'function' ? opts.onSpacePanStart : null;

    this._ac = new AbortController();
    this._localGuideSeq = 0;

    // Visual overlay state
    this.rulersVisible = false;
    this.activeSmartLines = [];
    this.alignTargetMode = 'selection';
    this.activePivot = 'MC';

    // Stage viewport zoom & pan state
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.handMode = false;
    this._spaceHeld = false;
    this._isPanning = false;
    this._spacePanUsed = false;
    this._activePanCleanup = null;
    this._resizeObserver = null;

    this._buildDom();
    this._registerPanels();
    this._bindEvents();
    this.refreshLanguage();
    this.renderOverlay();
  }

  get isPanActive() {
    return Boolean(this.handMode || this._spaceHeld || this._isPanning);
  }

  consumeSpacePan() {
    const used = this._spacePanUsed;
    this._spacePanUsed = false;
    return used;
  }

  _nextGuideId() {
    this._localGuideSeq += 1;
    const ws = this.getObjectWorkspace()?.workspace;
    return `guide-${(ws?.seq ?? 0) + 1}-${this._localGuideSeq}`;
  }

  _buildDom() {
    // 1. Composition SVG Overlay inside #stage-scale-box
    if (this.stageScaleBoxEl) {
      this._overlaySvg = svgEl('svg', {
        id: 'w12-composition-overlay',
        class: 'fm-w12-composition-overlay',
        viewBox: '0 0 1920 1080',
        'aria-hidden': 'true',
      });
      this.stageScaleBoxEl.appendChild(this._overlaySvg);
    }

    // 2. Stage Rulers & Viewport Zoom Bar inside #stage-viewport
    if (this.stageViewportEl) {
      this._rulersLayerEl = el('div', { id: 'w12-rulers-layer', className: 'fm-w12-rulers-layer', hidden: true });
      this._rulerCornerEl = el('button', {
        type: 'button',
        id: 'w12-ruler-unit-btn',
        className: 'fm-w12-ruler fm-w12-ruler-corner',
        text: 'px',
        on: { click: () => this.toggleGuideUnit() },
      });
      this._rulerTopEl = el('canvas', {
        id: 'w12-ruler-top',
        className: 'fm-w12-ruler fm-w12-ruler-top',
        width: '1400',
        height: '20',
        'aria-label': this.t('w12.layout.rulerTopAria'),
      });
      this._rulerLeftEl = el('canvas', {
        id: 'w12-ruler-left',
        className: 'fm-w12-ruler fm-w12-ruler-left',
        width: '20',
        height: '800',
        'aria-label': this.t('w12.layout.rulerLeftAria'),
      });
      this._rulersLayerEl.append(this._rulerCornerEl, this._rulerTopEl, this._rulerLeftEl);
      this.stageViewportEl.appendChild(this._rulersLayerEl);

      // Compact Stage Zoom & Pan Bar
      this._zoomBarEl = el('div', { id: 'w12-viewport-zoom-bar', className: 'fm-w12-zoom-bar', role: 'toolbar' });
      this._btnZoomOut = el('button', { type: 'button', id: 'w12-zoom-out-btn', className: 'fm-w12-chip-btn', text: '−', on: { click: () => this.setZoom(this.zoom - 0.25) } });
      this._zoomReadoutEl = el('span', { id: 'w12-zoom-readout', className: 'fm-w12-meta-pill', text: '100%' });
      this._btnZoomIn = el('button', { type: 'button', id: 'w12-zoom-in-btn', className: 'fm-w12-chip-btn', text: '+', on: { click: () => this.setZoom(this.zoom + 0.25) } });
      this._btnZoom100 = el('button', { type: 'button', id: 'w12-zoom-100-btn', className: 'fm-w12-chip-btn', text: '100%', on: { click: () => this.resetViewport() } });
      this._btnFitScreen = el('button', { type: 'button', id: 'w12-fit-screen-btn', className: 'fm-w12-chip-btn', on: { click: () => this.fitScreen() } });
      this._btnFitSelection = el('button', { type: 'button', id: 'w12-fit-selection-btn', className: 'fm-w12-chip-btn', on: { click: () => this.fitSelection() } });
      this._btnHandMode = el('button', { type: 'button', id: 'w12-hand-pan-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'false', on: { click: () => this.toggleHandMode() } });
      this._btnRulersQuick = el('button', { type: 'button', id: 'w12-rulers-toggle-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'false', on: { click: () => this.toggleRulers() } });
      this._zoomBarEl.append(
        this._btnZoomOut,
        this._zoomReadoutEl,
        this._btnZoomIn,
        this._btnZoom100,
        this._btnFitScreen,
        this._btnFitSelection,
        this._btnHandMode,
        this._btnRulersQuick,
      );
      this.stageViewportEl.appendChild(this._zoomBarEl);
    }

    // 3. Collapsible Layout & Composition Inspector Section
    this._sectionEl = el('section', {
      id: 'w12-layout-inspector-section',
      className: 'fm-panel-section fm-w12-layout-section is-collapsed',
      dataset: { collapsed: 'true' },
    });
    const head = el('div', { className: 'fm-panel-heading-row fm-section-header-row' });
    this._sectionToggleBtn = el('button', {
      type: 'button',
      id: 'w12-layout-section-toggle',
      className: 'fm-section-toggle',
      dataset: { sectionToggle: 'w12-layout-inspector-section' },
      'aria-expanded': 'false',
      'aria-controls': 'w12-layout-toolbar',
      on: {
        click: () => {
          if (this.panelRegistry?.get('w12-layout-inspector')) {
            this.panelRegistry.toggleSection('w12-layout-inspector');
          } else {
            const next = !this._bodyEl.hidden;
            this._bodyEl.hidden = next;
            this._sectionEl.classList.toggle('is-collapsed', next);
            this._sectionToggleBtn.setAttribute('aria-expanded', String(!next));
          }
        },
      },
    });
    this._sectionChevron = el('span', { className: 'fm-section-chevron', text: '▸', 'aria-hidden': 'true' });
    this._sectionTitleEl = el('span', { className: 'fm-panel-heading' });
    this._sectionToggleBtn.append(this._sectionChevron, this._sectionTitleEl);
    head.append(this._sectionToggleBtn);

    this._bodyEl = el('div', { id: 'w12-layout-toolbar', className: 'fm-w12-layout-body', dataset: { sectionBody: 'true' }, hidden: true });

    // --- Align Bar ---
    this._alignGroupLabel = el('div', { className: 'fm-w12-mini-label' });
    const alignRow = el('div', { className: 'fm-w12-action-strip' });
    this._alignBtns = {};
    for (const op of ALIGN_OPS) {
      const shortMap = { left: 'L', centerH: 'CH', right: 'R', top: 'T', middleV: 'MV', bottom: 'B' };
      const btn = el('button', {
        type: 'button',
        id: `w12-align-${op}`,
        className: 'fm-w12-chip-btn',
        dataset: { alignOp: op },
        text: shortMap[op],
        on: { click: () => this.alignSelection(op) },
      });
      this._alignBtns[op] = btn;
      alignRow.appendChild(btn);
    }
    this._alignTargetSelect = el('select', {
      id: 'w12-align-target-mode',
      className: 'fm-w12-select fm-w12-select-compact',
      on: { change: () => { this.alignTargetMode = this._alignTargetSelect.value || 'selection'; } },
    });

    // --- Distribute & Exact Spacing ---
    const distRow = el('div', { className: 'fm-w12-action-strip' });
    this._btnDistH = el('button', { type: 'button', id: 'w12-dist-h-btn', className: 'fm-w12-chip-btn', text: 'H', on: { click: () => this.distributeSelection('h', null) } });
    this._btnDistV = el('button', { type: 'button', id: 'w12-dist-v-btn', className: 'fm-w12-chip-btn', text: 'V', on: { click: () => this.distributeSelection('v', null) } });
    this._spacingInput = el('input', { type: 'number', id: 'w12-exact-spacing-input', className: 'fm-w12-input fm-w12-input-compact', value: '40', min: '-500', max: '2000', step: '4' });
    this._btnSpacingH = el('button', { type: 'button', id: 'w12-space-h-btn', className: 'fm-w12-chip-btn', on: { click: () => this.distributeSelection('h', Number(this._spacingInput.value)) } });
    this._btnSpacingV = el('button', { type: 'button', id: 'w12-space-v-btn', className: 'fm-w12-chip-btn', on: { click: () => this.distributeSelection('v', Number(this._spacingInput.value)) } });
    distRow.append(this._btnDistH, this._btnDistV, this._spacingInput, this._btnSpacingH, this._btnSpacingV);

    // --- Auto-Arrange (Row / Column / Grid) ---
    const arrangeRow = el('div', { className: 'fm-w12-action-strip' });
    this._btnArrangeRow = el('button', { type: 'button', id: 'w12-arrange-row-btn', className: 'fm-w12-chip-btn', on: { click: () => this.arrangeSelection('row') } });
    this._btnArrangeCol = el('button', { type: 'button', id: 'w12-arrange-col-btn', className: 'fm-w12-chip-btn', on: { click: () => this.arrangeSelection('column') } });
    this._arrangeColsInput = el('input', { type: 'number', id: 'w12-arrange-cols', className: 'fm-w12-input fm-w12-input-compact', value: '3', min: '1', max: '12', step: '1' });
    this._btnArrangeGrid = el('button', { type: 'button', id: 'w12-arrange-grid-btn', className: 'fm-w12-chip-btn', on: { click: () => this.arrangeSelection('grid') } });
    arrangeRow.append(this._btnArrangeRow, this._btnArrangeCol, this._arrangeColsInput, this._btnArrangeGrid);

    // --- Guides Controls ---
    this._guidesLabel = el('div', { className: 'fm-w12-mini-label' });
    const guideTools = el('div', { className: 'fm-w12-action-strip' });
    this._btnGuidesRulers = el('button', { type: 'button', id: 'w12-guides-rulers-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'false', on: { click: () => this.toggleRulers() } });
    this._btnGuidesLock = el('button', { type: 'button', id: 'w12-guides-lock-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'false', on: { click: () => this.toggleGuidesLock() } });
    this._btnGuidesClear = el('button', { type: 'button', id: 'w12-guides-clear-btn', className: 'fm-w12-chip-btn', on: { click: () => this.clearGuides() } });
    guideTools.append(this._btnGuidesRulers, this._btnGuidesLock, this._btnGuidesClear);

    const addGuideRow = el('div', { className: 'fm-w12-action-strip' });
    this._guideAxisSelect = el('select', { id: 'w12-guide-axis', className: 'fm-w12-select fm-w12-select-compact' });
    this._guideAxisSelect.append(el('option', { value: 'x', text: 'X (V)' }), el('option', { value: 'y', text: 'Y (H)' }));
    this._guidePosInput = el('input', { type: 'number', id: 'w12-guide-pos', className: 'fm-w12-input fm-w12-input-compact', value: '960', step: '1' });
    this._btnAddGuide = el('button', { type: 'button', id: 'w12-add-guide-btn', className: 'fm-w12-chip-btn fm-w12-chip-accent', on: { click: () => { if (this._guidePosInput.value.trim() !== '') this.addGuide(this._guideAxisSelect.value, Number(this._guidePosInput.value)); } } });
    addGuideRow.append(this._guideAxisSelect, this._guidePosInput, this._btnAddGuide);
    this._guidesListEl = el('div', { id: 'w12-guides-list', className: 'fm-w12-guides-list' });

    // --- Smart Guides / Snap / Layout Grid ---
    this._gridLabel = el('div', { className: 'fm-w12-mini-label' });
    this._gridPresetSelect = el('select', {
      id: 'w12-grid-preset-select',
      className: 'fm-w12-select',
      on: { change: () => this.updateLayoutGrid({ preset: this._gridPresetSelect.value, visible: this._gridPresetSelect.value !== 'none' }) },
    });
    const snapRow = el('div', { className: 'fm-w12-action-strip' });
    this._btnSnapObjects = el('button', { type: 'button', id: 'w12-snap-objects-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'true', on: { click: () => this.toggleLayoutGridFlag('snapToObjects') } });
    this._btnSnapGuides = el('button', { type: 'button', id: 'w12-snap-guides-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'true', on: { click: () => this.toggleLayoutGridFlag('snapToGuides') } });
    this._btnSnapGrid = el('button', { type: 'button', id: 'w12-snap-grid-btn', className: 'fm-w12-chip-btn', 'aria-pressed': 'false', on: { click: () => this.toggleLayoutGridFlag('snapToGrid') } });
    this._gridStepInput = el('input', {
      type: 'number',
      id: 'w12-grid-step-input',
      className: 'fm-w12-input fm-w12-input-compact',
      value: '20',
      min: '8',
      max: '200',
      step: '4',
      on: { change: () => this.updateLayoutGrid({ gridStep: Math.max(8, Math.min(200, Math.round(Number(this._gridStepInput.value) || 20))) }) },
    });
    snapRow.append(this._btnSnapObjects, this._btnSnapGuides, this._btnSnapGrid, this._gridStepInput);

    // --- Safe Zones & Aspect Crop ---
    this._safeLabel = el('div', { className: 'fm-w12-mini-label' });
    const safeRow = el('div', { className: 'fm-w12-action-strip' });
    this._safeBtns = {};
    for (const key of ['editorial', 'titleSafe', 'actionSafe', 'rulerReserve']) {
      const btn = el('button', {
        type: 'button',
        id: `w12-safe-${key}-btn`,
        className: 'fm-w12-chip-btn',
        'aria-pressed': 'false',
        on: { click: () => this.toggleSafeZone(key) },
      });
      this._safeBtns[key] = btn;
      safeRow.appendChild(btn);
    }
    this._aspectCropSelect = el('select', {
      id: 'w12-aspect-crop-select',
      className: 'fm-w12-select',
      on: { change: () => this.updateSafeZones({ aspectCrop: this._aspectCropSelect.value || 'none' }) },
    });

    // --- 9-Point Pivot / Anchor Matrix + Group Proportional Transform ---
    this._pivotLabel = el('div', { className: 'fm-w12-mini-label' });
    const pivotWrap = el('div', { className: 'fm-w12-pivot-wrap' });
    this._pivotMatrixEl = el('div', { id: 'w12-pivot-matrix', className: 'fm-w12-pivot-matrix', role: 'radiogroup' });
    this._pivotBtns = {};
    for (const preset of PIVOT_PRESETS) {
      const btn = el('button', {
        type: 'button',
        role: 'radio',
        className: `fm-w12-pivot-dot${preset === this.activePivot ? ' is-active' : ''}`,
        dataset: { pivotPreset: preset },
        'aria-checked': String(preset === this.activePivot),
        'aria-label': preset,
        on: { click: () => this.setPivot(preset) },
      });
      this._pivotBtns[preset] = btn;
      this._pivotMatrixEl.appendChild(btn);
    }
    const groupXform = el('div', { className: 'fm-w12-pivot-controls' });
    this._grpScaleInput = el('input', { type: 'number', id: 'w12-group-scale-input', className: 'fm-w12-input fm-w12-input-compact', value: '1.1', min: '0.1', max: '5', step: '0.05' });
    this._grpRotInput = el('input', { type: 'number', id: 'w12-group-rot-input', className: 'fm-w12-input fm-w12-input-compact', value: '0', min: '-360', max: '360', step: '5' });
    this._btnApplyGrpXform = el('button', {
      type: 'button',
      id: 'w12-apply-group-xform-btn',
      className: 'fm-w12-chip-btn fm-w12-chip-accent',
      on: {
        click: () => {
          const rawScale = this._grpScaleInput?.value;
          const scale = rawScale === '' || rawScale === undefined ? 1 : Number(rawScale);
          if (!Number.isFinite(scale) || scale <= 0) {
            this.onStatus(this.t('w12.layout.errInvalidScale'), true);
            return;
          }
          const rawRot = this._grpRotInput?.value;
          const rot = rawRot === '' || rawRot === undefined ? 0 : Number(rawRot);
          if (!Number.isFinite(rot)) {
            this.onStatus(this.t('w12.layout.errInvalidScale'), true);
            return;
          }
          this.applyGroupTransform({ scaleX: scale, scaleY: scale, rotationDeg: rot, preserveAspect: true });
        },
      },
    });
    groupXform.append(this._grpScaleInput, this._grpRotInput, this._btnApplyGrpXform);
    pivotWrap.append(this._pivotMatrixEl, groupXform);

    this._bodyEl.append(
      this._alignGroupLabel,
      alignRow,
      this._alignTargetSelect,
      distRow,
      arrangeRow,
      this._guidesLabel,
      guideTools,
      addGuideRow,
      this._guidesListEl,
      this._gridLabel,
      this._gridPresetSelect,
      snapRow,
      this._safeLabel,
      safeRow,
      this._aspectCropSelect,
      this._pivotLabel,
      pivotWrap,
    );
    this._sectionEl.append(head, this._bodyEl);

    if (this.inspectorPanelEl) {
      const target = document.getElementById('w12-batch-inspector-section') || document.getElementById('gizmo-section');
      if (target && target.parentNode === this.inspectorPanelEl) {
        this.inspectorPanelEl.insertBefore(this._sectionEl, target.nextSibling);
      } else {
        this.inspectorPanelEl.appendChild(this._sectionEl);
      }
    }
  }

  _registerPanels() {
    if (!this.panelRegistry) return;
    if (!this.panelRegistry.get('w12-layout-inspector')) {
      this.panelRegistry.register({
        id: 'w12-layout-inspector',
        slot: 'inspector-section',
        labelKey: 'w12.layout.title',
        order: 20,
        element: this._sectionEl,
        collapsible: true,
        defaultCollapsed: true,
      });
    }
    if (this._overlaySvg && !this.panelRegistry.get('w12-composition-overlay')) {
      this.panelRegistry.register({
        id: 'w12-composition-overlay',
        slot: 'stage-overlay',
        labelKey: 'w12.layout.title',
        order: 15,
        element: this._overlaySvg,
      });
    }
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };

    // Live crosshair ticks on rulers + drag-from-ruler guide creation
    if (this.stageViewportEl) {
      this.stageViewportEl.addEventListener('pointermove', (ev) => {
        if (!this.rulersVisible || !this.stageScaleBoxEl) return;
        const rect = this.stageScaleBoxEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const ctx = this.getStageContext();
        const W = ctx.width > 0 ? ctx.width : 1920;
        const H = ctx.height > 0 ? ctx.height : 1080;
        const sx = ((ev.clientX - rect.left) / rect.width) * W;
        const sy = ((ev.clientY - rect.top) / rect.height) * H;
        this._drawRulers({ cursorX: sx, cursorY: sy });
      }, sig);

      // Hand pan (Space+Drag or Hand tool)
      this.stageViewportEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if (!this.handMode && !this._spaceHeld) return;
        if (ev.target?.closest?.('button, input, select')) return;
        ev.preventDefault();
        const usedSpace = this._spaceHeld;
        if (usedSpace) {
          this._spacePanUsed = true;
          this.onSpacePanStart?.();
        }
        this._isPanning = true;
        const sx = ev.clientX;
        const sy = ev.clientY;
        const baseX = this.panX;
        const baseY = this.panY;
        const onMove = (mev) => {
          if (usedSpace && Math.hypot(mev.clientX - sx, mev.clientY - sy) >= 2) {
            this._spacePanUsed = true;
          }
          this.panX = roundTo(baseX + (mev.clientX - sx), 1);
          this.panY = roundTo(baseY + (mev.clientY - sy), 1);
          this._applyViewportTransform();
        };
        const cleanup = () => {
          this._isPanning = false;
          if (this._activePanCleanup === cleanup) this._activePanCleanup = null;
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', cleanup);
          window.removeEventListener('pointercancel', cleanup);
        };
        this._activePanCleanup?.();
        this._activePanCleanup = cleanup;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', cleanup);
        window.addEventListener('pointercancel', cleanup);
      }, sig);
    }

    // Drag from top/left ruler to drop a guide
    const bindRulerDrag = (rulerEl, axis) => {
      rulerEl?.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        const ws = this.getObjectWorkspace()?.workspace;
        if (ws?.guides?.locked) return;
        ev.preventDefault();
        let lastClient = axis === 'y' ? ev.clientY : ev.clientX;
        const onMove = (mev) => {
          lastClient = axis === 'y' ? mev.clientY : mev.clientX;
        };
        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', cleanup);
        };
        const onUp = () => {
          cleanup();
          const rect = this.stageScaleBoxEl?.getBoundingClientRect();
          if (!rect || !rect.width || !rect.height) return;
          const ctx = this.getStageContext();
          const W = ctx.width > 0 ? ctx.width : 1920;
          const H = ctx.height > 0 ? ctx.height : 1080;
          const unit = ws?.guides?.unit === '%' ? '%' : 'px';
          if (axis === 'y') {
            const px = ((lastClient - rect.top) / rect.height) * H;
            const pos = unit === '%' ? roundTo((px / H) * 100, 1) : roundTo(px, 0);
            if (px >= 0 && px <= H) this.addGuide('y', pos);
          } else {
            const px = ((lastClient - rect.left) / rect.width) * W;
            const pos = unit === '%' ? roundTo((px / W) * 100, 1) : roundTo(px, 0);
            if (px >= 0 && px <= W) this.addGuide('x', pos);
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', cleanup);
      }, sig);
    };
    bindRulerDrag(this._rulerTopEl, 'y');
    bindRulerDrag(this._rulerLeftEl, 'x');

    document.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      const target = ev.target;
      const tag = target?.tagName?.toLowerCase?.() || '';
      const role = typeof target?.getAttribute === 'function' ? String(target.getAttribute('role') || '').toLowerCase() : '';
      const isControl = tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a'
        || Boolean(target?.isContentEditable) || role === 'button' || role === 'tab' || role === 'menuitem';

      if (ev.code === 'Space' && !isControl) {
        if (isCanvasWorkspaceMode(document.documentElement?.dataset?.fmWorkspaceMode)) {
          if (!ev.repeat) {
            this._spacePanUsed = false;
          }
          this._spaceHeld = true;
        }
        return;
      }

      if (!isCanvasWorkspaceMode(document.documentElement?.dataset?.fmWorkspaceMode)) return;
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable)) return;
      if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (ev.code === 'Digit1' || ev.key === '!') {
          ev.preventDefault();
          this.fitScreen();
        } else if (ev.code === 'Digit2' || ev.key === '@') {
          ev.preventDefault();
          this.fitSelection();
        } else if (ev.code === 'Digit0' || ev.key === ')') {
          ev.preventDefault();
          this.resetViewport();
        }
      }
    }, sig);
    document.addEventListener('keyup', (ev) => {
      if (ev.code === 'Space') this._spaceHeld = false;
    }, sig);
    window.addEventListener('blur', () => {
      this._spaceHeld = false;
      this._activePanCleanup?.();
      this._isPanning = false;
    }, sig);

    if (typeof ResizeObserver !== 'undefined' && this.stageViewportEl) {
      this._resizeObserver = new ResizeObserver(() => {
        if (this.rulersVisible) this._drawRulers();
      });
      this._resizeObserver.observe(this.stageViewportEl);
      if (this.stageScaleBoxEl) this._resizeObserver.observe(this.stageScaleBoxEl);
    }
  }

  refreshLanguage() {
    const tr = this.t;
    if (this._sectionTitleEl) this._sectionTitleEl.textContent = tr('w12.layout.title');
    if (this._alignGroupLabel) this._alignGroupLabel.textContent = tr('w12.layout.alignLabel');
    for (const op of ALIGN_OPS) {
      this._alignBtns[op]?.setAttribute('title', tr(`w12.layout.align.${op}`));
    }
    if (this._alignTargetSelect) {
      const prev = this.alignTargetMode;
      clearEl(this._alignTargetSelect);
      for (const [val, key] of [
        ['selection', 'w12.layout.targetSelection'],
        ['canvas', 'w12.layout.targetCanvas'],
        ['keyObject', 'w12.layout.targetKeyObject'],
      ]) {
        this._alignTargetSelect.appendChild(el('option', { value: val, text: tr(key), selected: val === prev }));
      }
    }
    if (this._btnDistH) this._btnDistH.setAttribute('title', tr('w12.layout.distH'));
    if (this._btnDistV) this._btnDistV.setAttribute('title', tr('w12.layout.distV'));
    if (this._btnSpacingH) this._btnSpacingH.textContent = tr('w12.layout.spaceH');
    if (this._btnSpacingV) this._btnSpacingV.textContent = tr('w12.layout.spaceV');
    if (this._btnArrangeRow) this._btnArrangeRow.textContent = tr('w12.layout.arrangeRow');
    if (this._btnArrangeCol) this._btnArrangeCol.textContent = tr('w12.layout.arrangeCol');
    if (this._btnArrangeGrid) this._btnArrangeGrid.textContent = tr('w12.layout.arrangeGrid');

    if (this._guidesLabel) this._guidesLabel.textContent = tr('w12.layout.guidesLabel');
    if (this._btnGuidesRulers) this._btnGuidesRulers.textContent = tr('w12.layout.rulers');
    if (this._btnGuidesLock) this._btnGuidesLock.textContent = tr('w12.layout.lockGuides');
    if (this._btnGuidesClear) this._btnGuidesClear.textContent = tr('w12.layout.clearGuides');
    if (this._btnAddGuide) this._btnAddGuide.textContent = tr('w12.layout.addGuide');

    if (this._gridLabel) this._gridLabel.textContent = tr('w12.layout.gridLabel');
    if (this._gridPresetSelect) {
      const ws = this.getObjectWorkspace()?.workspace;
      const cur = ws?.layoutGrid?.preset || 'none';
      clearEl(this._gridPresetSelect);
      for (const preset of LAYOUT_GRID_PRESETS) {
        this._gridPresetSelect.appendChild(el('option', { value: preset, text: tr(`w12.layout.grid.${preset}`), selected: preset === cur }));
      }
    }
    if (this._btnSnapObjects) this._btnSnapObjects.textContent = tr('w12.layout.snapObjects');
    if (this._btnSnapGuides) this._btnSnapGuides.textContent = tr('w12.layout.snapGuides');
    if (this._btnSnapGrid) this._btnSnapGrid.textContent = tr('w12.layout.snapGrid');

    if (this._safeLabel) this._safeLabel.textContent = tr('w12.layout.safeZonesLabel');
    for (const [k, btn] of Object.entries(this._safeBtns || {})) {
      btn.textContent = tr(`w12.layout.safe.${k}`);
    }
    if (this._aspectCropSelect) {
      const ws = this.getObjectWorkspace()?.workspace;
      const cur = ws?.safeZones?.aspectCrop || 'none';
      clearEl(this._aspectCropSelect);
      for (const aspect of ASPECT_CROP_PRESETS) {
        const label = aspect === 'none' ? tr('w12.layout.cropNone') : `${tr('w12.layout.cropPrefix')} ${aspect}`;
        this._aspectCropSelect.appendChild(el('option', { value: aspect, text: label, selected: aspect === cur }));
      }
    }

    if (this._pivotLabel) this._pivotLabel.textContent = tr('w12.layout.pivotLabel');
    if (this._btnApplyGrpXform) this._btnApplyGrpXform.textContent = tr('w12.layout.applyTransform');
    if (this._btnFitScreen) this._btnFitScreen.textContent = tr('w12.layout.fitScreen');
    if (this._btnFitSelection) this._btnFitSelection.textContent = tr('w12.layout.fitSelection');
    if (this._btnHandMode) this._btnHandMode.textContent = tr('w12.layout.handPan');
    if (this._btnRulersQuick) this._btnRulersQuick.textContent = tr('w12.layout.rulers');

    this.syncFromWorkspace();
  }

  syncFromWorkspace() {
    const ws = this.getObjectWorkspace()?.workspace;
    const guides = ws?.guides ?? { unit: 'px', locked: false, items: [] };
    const grid = ws?.layoutGrid ?? { preset: 'none', visible: false, snapToGrid: false, snapToGuides: true, snapToObjects: true, gridStep: 20 };
    const safe = ws?.safeZones ?? { editorial: false, titleSafe: false, actionSafe: false, rulerReserve: false, aspectCrop: 'none' };

    if (this._rulerCornerEl) this._rulerCornerEl.textContent = guides.unit || 'px';
    const guidesLocked = Boolean(guides.locked);
    this._btnGuidesLock?.setAttribute('aria-pressed', String(guidesLocked));
    if (this._btnGuidesClear) this._btnGuidesClear.disabled = guidesLocked;
    if (this._btnAddGuide) this._btnAddGuide.disabled = guidesLocked;
    if (this._guidePosInput) this._guidePosInput.disabled = guidesLocked;
    if (this._guideAxisSelect) this._guideAxisSelect.disabled = guidesLocked;
    this._btnSnapObjects?.setAttribute('aria-pressed', String(grid.snapToObjects !== false));
    this._btnSnapGuides?.setAttribute('aria-pressed', String(grid.snapToGuides !== false));
    this._btnSnapGrid?.setAttribute('aria-pressed', String(Boolean(grid.snapToGrid)));
    if (this._gridPresetSelect) this._gridPresetSelect.value = grid.preset || 'none';
    if (this._gridStepInput) this._gridStepInput.value = String(grid.gridStep || 20);
    if (this._aspectCropSelect) this._aspectCropSelect.value = safe.aspectCrop || 'none';
    for (const [k, btn] of Object.entries(this._safeBtns || {})) {
      btn.setAttribute('aria-pressed', String(Boolean(safe[k])));
    }

    this._renderGuidesList(guides);
    if (this.rulersVisible) this._drawRulers();
    this.renderOverlay();
  }

  /* ======================== Guides, Grid & Safe Zones Mutations ======================== */

  toggleRulers() {
    this.rulersVisible = !this.rulersVisible;
    if (this._rulersLayerEl) this._rulersLayerEl.hidden = !this.rulersVisible;
    this._btnGuidesRulers?.setAttribute('aria-pressed', String(this.rulersVisible));
    this._btnRulersQuick?.setAttribute('aria-pressed', String(this.rulersVisible));
    if (this.rulersVisible) this._drawRulers();
    this.renderOverlay();
  }

  async toggleGuideUnit() {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    const prev = ws.workspace.guides?.unit === '%' ? '%' : 'px';
    const nextUnit = prev === 'px' ? '%' : 'px';
    const ctx = this.getStageContext();
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const items = (ws.workspace.guides?.items || []).map((g) => {
      const denom = g.axis === 'x' ? W : H;
      const converted = nextUnit === '%' ? (g.pos / denom) * 100 : (g.pos / 100) * denom;
      return { ...g, pos: roundTo(converted, nextUnit === '%' ? 1 : 0) };
    });
    if (this._guidePosInput) {
      const axis = this._guideAxisSelect?.value === 'y' ? 'y' : 'x';
      const denom = axis === 'x' ? W : H;
      const curVal = Number(this._guidePosInput.value);
      if (Number.isFinite(curVal)) {
        const nextVal = nextUnit === '%' ? (curVal / denom) * 100 : (curVal / 100) * denom;
        this._guidePosInput.value = String(roundTo(nextVal, nextUnit === '%' ? 1 : 0));
      } else {
        this._guidePosInput.value = nextUnit === '%' ? '50' : String(Math.round(denom * 0.5));
      }
    }
    await ws.patchWorkspace({ guides: { unit: nextUnit, items } });
  }

  async toggleGuidesLock() {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    await ws.patchWorkspace({ guides: { locked: !ws.workspace.guides?.locked } });
  }

  async addGuide(axis, pos) {
    const ws = this.getObjectWorkspace();
    if (!ws || pos === '' || pos === null || pos === undefined || !Number.isFinite(Number(pos))) return;
    if (ws.workspace.guides?.locked) {
      this.onStatus(this.t('w12.layout.guidesLockedHint'), true);
      return;
    }
    const cleanAxis = axis === 'y' ? 'y' : 'x';
    const items = [...(ws.workspace.guides?.items || []), { id: this._nextGuideId(), axis: cleanAxis, pos: roundTo(Number(pos), 1) }];
    await ws.patchWorkspace({ guides: { items } });
  }

  async updateGuidePos(guideId, nextPos) {
    const ws = this.getObjectWorkspace();
    if (!ws || nextPos === '' || nextPos === null || nextPos === undefined || !Number.isFinite(Number(nextPos))) return;
    if (ws.workspace.guides?.locked) {
      this.onStatus(this.t('w12.layout.guidesLockedHint'), true);
      return;
    }
    const items = (ws.workspace.guides?.items || []).map((g) => (g.id === guideId ? { ...g, pos: roundTo(Number(nextPos), 1) } : g));
    await ws.patchWorkspace({ guides: { items } });
  }

  async deleteGuide(guideId) {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    if (ws.workspace.guides?.locked) {
      this.onStatus(this.t('w12.layout.guidesLockedHint'), true);
      return;
    }
    const items = (ws.workspace.guides?.items || []).filter((g) => g.id !== guideId);
    await ws.patchWorkspace({ guides: { items } });
  }

  async clearGuides() {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    if (ws.workspace.guides?.locked) {
      this.onStatus(this.t('w12.layout.guidesLockedHint'), true);
      return;
    }
    await ws.patchWorkspace({ guides: { items: [] } });
  }

  async updateLayoutGrid(partial) {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    await ws.patchWorkspace({ layoutGrid: partial });
  }

  async toggleLayoutGridFlag(flag) {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    const cur = Boolean(ws.workspace.layoutGrid?.[flag]);
    await ws.patchWorkspace({ layoutGrid: { [flag]: !cur } });
  }

  async updateSafeZones(partial) {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    await ws.patchWorkspace({ safeZones: partial });
  }

  async toggleSafeZone(key) {
    const ws = this.getObjectWorkspace();
    if (!ws) return;
    const cur = Boolean(ws.workspace.safeZones?.[key]);
    await ws.patchWorkspace({ safeZones: { [key]: !cur } });
  }

  _renderGuidesList(guides) {
    if (!this._guidesListEl) return;
    clearEl(this._guidesListEl);
    const unit = guides.unit === '%' ? '%' : 'px';
    for (const g of guides.items || []) {
      const posInput = el('input', {
        type: 'number',
        className: 'fm-w12-input fm-w12-input-compact',
        value: String(g.pos),
        step: unit === '%' ? '0.5' : '1',
        disabled: Boolean(guides.locked),
        on: { change: () => this.updateGuidePos(g.id, Number(posInput.value)) },
      });
      const row = el('div', { className: 'fm-w12-guide-row', dataset: { w12GuideRow: g.id } }, [
        el('span', { className: 'fm-w12-meta-pill', text: `${g.axis.toUpperCase()} (${unit})` }),
        posInput,
        el('button', {
          type: 'button',
          className: 'fm-w12-chip-btn',
          text: '×',
          disabled: Boolean(guides.locked),
          on: { click: () => this.deleteGuide(g.id) },
        }),
      ]);
      this._guidesListEl.appendChild(row);
    }
  }

  /* ======================== Smart Guides Hook for Drag ======================== */

  snapBoundsDuringDrag(movingId, movingBounds) {
    const ws = this.getObjectWorkspace();
    const grid = ws?.workspace?.layoutGrid ?? { snapToGrid: false, snapToGuides: true, snapToObjects: true, gridStep: 20 };
    const ctx = this.getStageContext();
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const camera = ctx.camera ?? ctx.stage?.camera;

    const siblings = [];
    if (grid.snapToObjects !== false && ws) {
      for (const entry of ws.collectStageNodes()) {
        if (entry.id === movingId || ws.selectedIds.has(entry.id) || entry.node.visible === false) continue;
        try {
          const b = entry.node.getScreenBounds?.(camera, W, H, t);
          if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
            siblings.push({ id: entry.id, bounds: b });
          }
        } catch {
          // ignore
        }
      }
    }

    const res = computeSmartGuides(
      movingBounds,
      siblings,
      grid.snapToGuides !== false ? ws?.workspace?.guides : null,
      { width: W, height: H },
      8,
    );

    let dx = res.dx;
    let dy = res.dy;
    if (grid.snapToGrid) {
      const step = Math.max(8, grid.gridStep || 20);
      if (dx === 0) {
        dx = roundTo(Math.round(movingBounds.x / step) * step - movingBounds.x, 3);
      }
      if (dy === 0) {
        dy = roundTo(Math.round(movingBounds.y / step) * step - movingBounds.y, 3);
      }
    }

    this.activeSmartLines = res.lines || [];
    this.renderOverlay();
    return { dx, dy, lines: this.activeSmartLines };
  }

  clearSmartGuides() {
    if (this.activeSmartLines.length === 0) return;
    this.activeSmartLines = [];
    this.renderOverlay();
  }

  /* ======================== Align / Distribute / Arrange / Group Transform ======================== */

  _getSelectedNodeEntries({ includeLocked = false } = {}) {
    const ws = this.getObjectWorkspace();
    if (!ws) return [];
    const ctx = this.getStageContext();
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const camera = ctx.camera ?? ctx.stage?.camera;
    const out = [];
    for (const id of ws.selectedIds) {
      if (!includeLocked && ws.isNodeLocked(id)) continue;
      const node = ws.findNodeById(id);
      if (!node) continue;
      let bounds = { x: node.x ?? 0, y: node.y ?? 0, width: 0, height: 0 };
      try {
        const b = node.getScreenBounds?.(camera, W, H, t);
        if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) bounds = b;
      } catch {
        // fallback to x/y
      }
      out.push({
        id,
        node,
        x: Number.isFinite(node.x) ? node.x : 0,
        y: Number.isFinite(node.y) ? node.y : 0,
        scaleX: Number.isFinite(node.scaleX) ? node.scaleX : 1,
        scaleY: Number.isFinite(node.scaleY) ? node.scaleY : 1,
        rotation: Number.isFinite(node.rotation) ? node.rotation : 0,
        bounds,
      });
    }
    return out;
  }

  async alignSelection(op) {
    const ws = this.getObjectWorkspace();
    const includeLockedRef = this.alignTargetMode === 'keyObject';
    const allEntries = this._getSelectedNodeEntries({ includeLocked: includeLockedRef });
    if (allEntries.length === 0) return;
    const ctx = this.getStageContext();
    const deltas = computeAlignDeltas(
      allEntries,
      op,
      this.alignTargetMode,
      ws?.primaryId ?? null,
      { width: ctx.width > 0 ? ctx.width : 1920, height: ctx.height > 0 ? ctx.height : 1080 },
    );
    const unlockedEntries = includeLockedRef ? allEntries.filter((e) => !ws?.isNodeLocked?.(e.id)) : allEntries;
    if (unlockedEntries.length === 0) return;
    const unlockedSet = new Set(unlockedEntries.map((e) => e.id));
    await this._applyDeltas(unlockedEntries, deltas.filter((d) => unlockedSet.has(d.id)), `Align ${op}`);
  }

  async distributeSelection(axis, spacingPx = null) {
    const entries = this._getSelectedNodeEntries();
    if (entries.length < 2) return;
    const deltas = computeDistributeDeltas(entries, axis, spacingPx);
    await this._applyDeltas(entries, deltas, `Distribute ${axis}`);
  }

  async arrangeSelection(mode) {
    const entries = this._getSelectedNodeEntries();
    if (entries.length < 2) return;
    const cols = Math.max(1, Math.round(Number(this._arrangeColsInput?.value) || 3));
    const rawGap = this._spacingInput?.value;
    const gap = rawGap !== '' && rawGap !== undefined && rawGap !== null && Number.isFinite(Number(rawGap))
      ? Math.max(0, Number(rawGap))
      : 40;
    const deltas = computeGridArrangeDeltas(entries, { mode, columns: cols, gapX: gap, gapY: gap });
    await this._applyDeltas(entries, deltas, `Arrange ${mode}`);
  }

  setPivot(preset) {
    if (!PIVOT_PRESETS.includes(preset)) return;
    this.activePivot = preset;
    for (const [k, btn] of Object.entries(this._pivotBtns || {})) {
      const active = k === preset;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
    this.renderOverlay();
  }

  async applyGroupTransform(transform = {}) {
    const entries = this._getSelectedNodeEntries();
    if (entries.length === 0) return;
    // computeGroupTransform works in degrees; Fremion node.rotation is stored in radians.
    const degEntries = entries.map((e) => ({
      ...e,
      rotation: roundTo(e.rotation * (180 / Math.PI), 4),
    }));
    const nextList = computeGroupTransform(degEntries, { ...transform, pivot: this.activePivot });
    const patches = [];
    for (const res of nextList) {
      patches.push({
        id: res.id,
        patch: {
          x: res.x,
          y: res.y,
          scaleX: res.scaleX,
          scaleY: res.scaleY,
          rotation: roundTo((res.rotation * Math.PI) / 180, 4),
        },
      });
    }
    await this.onCommitLayoutPatch(patches, `Group transform (${this.activePivot})`);
    this.renderOverlay();
    this.onStatus(this.t('w12.layout.transformApplied', { count: patches.length }));
  }

  async _applyDeltas(entries, deltas, label) {
    const byId = new Map(entries.map((e) => [e.id, e]));
    const patches = [];
    for (const d of deltas) {
      const e = byId.get(d.id);
      if (!e || (d.dx === 0 && d.dy === 0)) continue;
      patches.push({
        id: d.id,
        patch: { x: roundTo(e.x + d.dx, 2), y: roundTo(e.y + d.dy, 2) },
      });
    }
    if (patches.length === 0) return;
    await this.onCommitLayoutPatch(patches, label);
    this.renderOverlay();
    this.onStatus(this.t('w12.layout.alignedStatus', { count: patches.length }));
  }

  /* ======================== Stage Viewport Zoom & Pan ======================== */

  getViewportTransform() {
    return { zoom: this.zoom, panX: this.panX, panY: this.panY };
  }

  setViewportTransform({ zoom, panX, panY } = {}) {
    if (Number.isFinite(zoom)) {
      this.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, roundTo(zoom, 2)));
    }
    if (Number.isFinite(panX)) this.panX = roundTo(panX, 1);
    if (Number.isFinite(panY)) this.panY = roundTo(panY, 1);
    this._applyViewportTransform();
  }

  setZoom(nextZoom) {
    this.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, roundTo(nextZoom, 2)));
    this._applyViewportTransform();
  }

  resetViewport() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this._applyViewportTransform();
  }

  fitScreen() {
    this.resetViewport();
  }

  fitSelection() {
    const entries = this._getSelectedNodeEntries();
    if (entries.length === 0) {
      this.fitScreen();
      return;
    }
    const union = computeBoundsUnion(entries);
    if (!union || union.width <= 0 || union.height <= 0) return;
    const ctx = this.getStageContext();
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const pad = 1.25;
    const z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.min(W / (union.width * pad), H / (union.height * pad))));
    this.zoom = roundTo(z, 2);
    const baseW = this.stageScaleBoxEl?.clientWidth || this.stageViewportEl?.clientWidth || W;
    const baseH = this.stageScaleBoxEl?.clientHeight || this.stageViewportEl?.clientHeight || H;
    const scaleX = baseW > 0 ? baseW / W : 1;
    const scaleY = baseH > 0 ? baseH / H : 1;
    this.panX = roundTo((W * 0.5 - union.cx) * scaleX * this.zoom, 1);
    this.panY = roundTo((H * 0.5 - union.cy) * scaleY * this.zoom, 1);
    this._applyViewportTransform();
  }

  toggleHandMode() {
    this.handMode = !this.handMode;
    this._btnHandMode?.setAttribute('aria-pressed', String(this.handMode));
    if (this.stageViewportEl) {
      this.stageViewportEl.dataset.handMode = String(this.handMode);
    }
  }

  _applyViewportTransform() {
    if (this.stageScaleBoxEl) {
      this.stageScaleBoxEl.style.setProperty('--fm-vp-zoom', String(this.zoom));
      this.stageScaleBoxEl.style.setProperty('--fm-vp-pan-x', `${this.panX}px`);
      this.stageScaleBoxEl.style.setProperty('--fm-vp-pan-y', `${this.panY}px`);
      this.stageScaleBoxEl.classList.toggle('has-vp-transform', this.zoom !== 1 || this.panX !== 0 || this.panY !== 0);
    }
    if (this._zoomReadoutEl) {
      this._zoomReadoutEl.textContent = `${Math.round(this.zoom * 100)}%`;
    }
    if (this.rulersVisible) {
      this._drawRulers();
    }
  }

  /* ======================== Ruler Canvas & SVG Overlay Render ======================== */

  _pickRulerStep(pxPerUnit, unit) {
    const candidates = unit === '%'
      ? [1, 2, 5, 10, 20, 25, 50]
      : [20, 50, 100, 200, 250, 400, 500, 1000];
    for (const c of candidates) {
      if (c * pxPerUnit >= 44) return c;
    }
    return candidates[candidates.length - 1];
  }

  _drawRulers({ cursorX = null, cursorY = null } = {}) {
    if (!this.rulersVisible || !this._rulerTopEl || !this._rulerLeftEl) return;
    const ctxStage = this.getStageContext();
    const W = ctxStage.width > 0 ? ctxStage.width : 1920;
    const H = ctxStage.height > 0 ? ctxStage.height : 1080;
    const ws = this.getObjectWorkspace()?.workspace;
    const unit = ws?.guides?.unit === '%' ? '%' : 'px';

    const boxRect = this.stageScaleBoxEl?.getBoundingClientRect?.() || null;
    const topRect = this._rulerTopEl.getBoundingClientRect();
    const leftRect = this._rulerLeftEl.getBoundingClientRect();

    const tw = Math.max(1, Math.round(topRect.width || this._rulerTopEl.width || 800));
    const th = 20;
    if (this._rulerTopEl.width !== tw) this._rulerTopEl.width = tw;
    if (this._rulerTopEl.height !== th) this._rulerTopEl.height = th;

    const topCtx = this._rulerTopEl.getContext('2d');
    if (topCtx) {
      topCtx.fillStyle = '#0e0e12';
      topCtx.fillRect(0, 0, tw, th);
      const originX = boxRect ? (boxRect.left - topRect.left) : 0;
      const spanW = boxRect && boxRect.width > 0 ? boxRect.width : tw;
      const maxVal = unit === '%' ? 100 : W;
      const pxPerUnit = spanW / maxVal;
      const step = this._pickRulerStep(pxPerUnit, unit);
      const startVal = Math.floor((-originX / pxPerUnit) / step) * step;
      const endVal = Math.ceil(((tw - originX) / pxPerUnit) / step) * step;

      topCtx.strokeStyle = '#32323a';
      topCtx.fillStyle = '#a1a1aa';
      topCtx.font = '11px "JetBrains Mono", monospace';
      for (let v = startVal; v <= endVal; v += step) {
        const px = Math.round(originX + v * pxPerUnit) + 0.5;
        if (px < -10 || px > tw + 10) continue;
        topCtx.beginPath();
        topCtx.moveTo(px, v === 0 ? 0 : th * 0.45);
        topCtx.lineTo(px, th);
        topCtx.stroke();
        topCtx.fillText(String(v), px + 3, 10);
      }
      if (cursorX !== null && Number.isFinite(cursorX)) {
        const val = unit === '%' ? (cursorX / W) * 100 : cursorX;
        const cx = originX + val * pxPerUnit;
        topCtx.strokeStyle = '#eab308';
        topCtx.beginPath();
        topCtx.moveTo(cx, 0);
        topCtx.lineTo(cx, th);
        topCtx.stroke();
      }
    }

    const lw = 20;
    const lh = Math.max(1, Math.round(leftRect.height || this._rulerLeftEl.height || 600));
    if (this._rulerLeftEl.width !== lw) this._rulerLeftEl.width = lw;
    if (this._rulerLeftEl.height !== lh) this._rulerLeftEl.height = lh;

    const leftCtx = this._rulerLeftEl.getContext('2d');
    if (leftCtx) {
      leftCtx.fillStyle = '#0e0e12';
      leftCtx.fillRect(0, 0, lw, lh);
      const originY = boxRect ? (boxRect.top - leftRect.top) : 0;
      const spanH = boxRect && boxRect.height > 0 ? boxRect.height : lh;
      const maxVal = unit === '%' ? 100 : H;
      const pxPerUnit = spanH / maxVal;
      const step = this._pickRulerStep(pxPerUnit, unit);
      const startVal = Math.floor((-originY / pxPerUnit) / step) * step;
      const endVal = Math.ceil(((lh - originY) / pxPerUnit) / step) * step;

      leftCtx.strokeStyle = '#32323a';
      leftCtx.fillStyle = '#a1a1aa';
      leftCtx.font = '11px "JetBrains Mono", monospace';
      for (let v = startVal; v <= endVal; v += step) {
        const py = Math.round(originY + v * pxPerUnit) + 0.5;
        if (py < -10 || py > lh + 10) continue;
        leftCtx.beginPath();
        leftCtx.moveTo(v === 0 ? 0 : lw * 0.45, py);
        leftCtx.lineTo(lw, py);
        leftCtx.stroke();
        leftCtx.save();
        leftCtx.translate(10, py + 3);
        leftCtx.rotate(-Math.PI / 2);
        leftCtx.textAlign = 'right';
        leftCtx.fillText(String(v), 0, 0);
        leftCtx.restore();
      }
      if (cursorY !== null && Number.isFinite(cursorY)) {
        const val = unit === '%' ? (cursorY / H) * 100 : cursorY;
        const cy = originY + val * pxPerUnit;
        leftCtx.strokeStyle = '#eab308';
        leftCtx.beginPath();
        leftCtx.moveTo(0, cy);
        leftCtx.lineTo(lw, cy);
        leftCtx.stroke();
      }
    }
  }

  renderOverlay() {
    if (!this._overlaySvg) return;
    clearEl(this._overlaySvg);
    const ctx = this.getStageContext();
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    this._overlaySvg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const ws = this.getObjectWorkspace()?.workspace;
    const grid = ws?.layoutGrid ?? { preset: 'none', visible: false, gridStep: 20 };
    const safe = ws?.safeZones ?? {};
    const guides = ws?.guides ?? { unit: 'px', locked: false, items: [] };

    // 1. Layout Grid Preset / Step lines
    if (grid.visible) {
      const stepForLines = (grid.snapToGrid || grid.preset === 'none') ? grid.gridStep : 0;
      const lines = computeLayoutGridLines({ width: W, height: H }, grid.preset, stepForLines);
      for (const ln of lines) {
        if (ln.axis === 'x') {
          this._overlaySvg.appendChild(svgEl('line', {
            x1: ln.pos, y1: 0, x2: ln.pos, y2: H,
            class: `fm-w12-grid-line is-${ln.kind}`,
          }));
        } else {
          this._overlaySvg.appendChild(svgEl('line', {
            x1: 0, y1: ln.pos, x2: W, y2: ln.pos,
            class: `fm-w12-grid-line is-${ln.kind}`,
          }));
        }
      }
    }

    // 2. Safe Zones & Aspect Crop Mask
    const { rects, cropMask } = computeSafeZoneRects({ width: W, height: H }, safe);
    for (const r of rects) {
      this._overlaySvg.appendChild(svgEl('rect', {
        x: r.x, y: r.y, width: r.width, height: r.height,
        class: `fm-w12-safe-rect${r.isKeepOut ? ' is-keepout' : ''}`,
        'data-w12-safe-zone': r.id,
      }));
      const label = svgEl('text', {
        x: r.x + 8, y: r.y + 18,
        class: 'fm-w12-overlay-label',
      });
      label.textContent = r.label;
      this._overlaySvg.appendChild(label);
    }
    if (cropMask) {
      this._overlaySvg.appendChild(svgEl('rect', {
        x: cropMask.x, y: cropMask.y, width: cropMask.width, height: cropMask.height,
        class: 'fm-w12-crop-frame',
        'data-w12-aspect-crop': cropMask.aspect,
      }));
      const lbl = svgEl('text', { x: cropMask.x + 12, y: cropMask.y + 26, class: 'fm-w12-overlay-label is-amber' });
      lbl.textContent = cropMask.aspect;
      this._overlaySvg.appendChild(lbl);
    }

    // 3. Persistent User Guides
    const unit = guides.unit === '%' ? '%' : 'px';
    for (const g of guides.items || []) {
      const px = g.axis === 'x'
        ? (unit === '%' ? (g.pos / 100) * W : g.pos)
        : (unit === '%' ? (g.pos / 100) * H : g.pos);
      if (g.axis === 'x') {
        this._overlaySvg.appendChild(svgEl('line', {
          x1: px, y1: 0, x2: px, y2: H,
          class: `fm-w12-user-guide${guides.locked ? ' is-locked' : ''}`,
          'data-w12-guide-id': g.id,
        }));
      } else {
        this._overlaySvg.appendChild(svgEl('line', {
          x1: 0, y1: px, x2: W, y2: px,
          class: `fm-w12-user-guide${guides.locked ? ' is-locked' : ''}`,
          'data-w12-guide-id': g.id,
        }));
      }
    }

    // 4. Smart Guide Snap Lines & Distance Pills
    for (const sl of this.activeSmartLines) {
      if (sl.axis === 'x') {
        this._overlaySvg.appendChild(svgEl('line', {
          x1: sl.pos, y1: 0, x2: sl.pos, y2: H,
          class: `fm-w12-smart-line is-${sl.kind}`,
        }));
      } else if (sl.axis === 'y') {
        this._overlaySvg.appendChild(svgEl('line', {
          x1: 0, y1: sl.pos, x2: W, y2: sl.pos,
          class: `fm-w12-smart-line is-${sl.kind}`,
        }));
      } else if (sl.axis === 'h-gap') {
        this._overlaySvg.appendChild(svgEl('line', {
          x1: sl.from, y1: sl.pos, x2: sl.to, y2: sl.pos,
          class: 'fm-w12-smart-line is-spacing',
        }));
        const pillText = svgEl('text', {
          x: (sl.from + sl.to) * 0.5, y: sl.pos - 8,
          'text-anchor': 'middle',
          class: 'fm-w12-overlay-label is-amber',
        });
        pillText.textContent = sl.label || '';
        this._overlaySvg.appendChild(pillText);
      } else if (sl.axis === 'v-gap') {
        this._overlaySvg.appendChild(svgEl('line', {
          x1: sl.pos, y1: sl.from, x2: sl.pos, y2: sl.to,
          class: 'fm-w12-smart-line is-spacing',
        }));
        const pillText = svgEl('text', {
          x: sl.pos + 8, y: (sl.from + sl.to) * 0.5 + 4,
          'text-anchor': 'start',
          class: 'fm-w12-overlay-label is-amber',
        });
        pillText.textContent = sl.label || '';
        this._overlaySvg.appendChild(pillText);
      }
    }

    // 5. Group Bounding Box & Pivot Marker when 2+ nodes selected
    const entries = this._getSelectedNodeEntries();
    if (entries.length >= 2) {
      const union = computeBoundsUnion(entries);
      if (union) {
        this._overlaySvg.appendChild(svgEl('rect', {
          x: union.x, y: union.y, width: union.width, height: union.height,
          class: 'fm-w12-group-bbox',
          'data-w12-group-bbox': 'true',
        }));
        const piv = resolvePivotCoords(union, this.activePivot);
        this._overlaySvg.appendChild(svgEl('circle', {
          cx: piv.x, cy: piv.y, r: 8,
          class: 'fm-w12-pivot-marker',
          'data-w12-pivot-marker': this.activePivot,
        }));
      }
    }
  }

  dispose() {
    this._activePanCleanup?.();
    this._ac.abort();
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this._overlaySvg?.remove();
    this._rulersLayerEl?.remove();
    this._zoomBarEl?.remove();
    this._sectionEl?.remove();
  }
}

export default CompositionGuidesController;
