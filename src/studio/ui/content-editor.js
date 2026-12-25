/**
 * Fremion Browser Studio — Direct Stage Node Authoring & Inspector Content Editor (`W11-M5`, `ADR-053`)
 *
 * Pure browser ESM, zero Node built-ins, zero unseeded RNG, zero wall-clock timers,
 * zero legacy serif fonts, zero external URLs, zero unsafe DOM sinks
 * (strictly `document.createElement` + `textContent` + KaTeX `render()` with `fremionKatexTrust`),
 * strict `.normalize('NFC')` on ALL strings.
 */

import katex from '/assets/katex/katex.mjs';
import {
  EASINGS,
  FOLEY_PRESETS,
  PALETTE,
  STICK_POSES,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
  TextNode,
  Text,
  Title,
  Paragraph,
  MarkupText,
  BulletedList,
  MathExpr,
  MathTex,
  Tex,
  Rectangle,
  Square,
  RoundedRectangle,
  Circle,
  Dot,
  Line,
  DashedLine,
  Arrow,
  DoubleArrow,
  VectorArrow,
  DecimalNumber,
  StickCharacterRig,
  SvgMobject,
  ArchivalMedia,
  fremionKatexTrust,
  sanitizeSvgXml,
} from '/src/index.js';
import {
  CONTENT_NODE_KINDS,
  analyzeNodeEditability,
  createEmptyContentSidecar,
  validateContentSidecar,
  validateSafeLocalMediaSrc,
} from '/content-sidecar.js';
import { t as studioT, normalizeNfc } from '/i18n.js';

export const OBSIDIAN_COLOR_SWATCHES = Object.freeze([
  '#FFFFFF',
  '#F5F5F7',
  '#A1A1AA',
  '#EAB308',
  '#60A5FA',
  '#F87171',
  '#14B8A6',
  'transparent',
]);

const REAL_EASING_NAMES = Object.freeze(Object.keys(EASINGS));
const REAL_EASING_SET = new Set(REAL_EASING_NAMES);
const DISALLOWED_LATEX_CMD_RE = /\\(?:href|url|includegraphics|htmlStyle|htmlClass|def|gdef|edef|xdef|newcommand|renewcommand|providecommand|let|csname)\b/;
const STRICT_CSS_COLOR_RE = /^(?:transparent|currentcolor|[a-zA-Z]{3,32}|#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)%?(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\)|rgba?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)%?(?:\s+[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*\/\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\)|hsla?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\)|hsla?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?(?:\s+[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*\/\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\))$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const SVG_EXT_RE = /\.svg$/i;
const MAX_SVG_XML_BYTES = 200_000;
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const DEFAULT_SVG_SNIPPET = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#EAB308" stroke-width="5"/></svg>';

function nfc(val) {
  if (val === undefined || val === null) return '';
  return normalizeNfc(val);
}

function cloneJson(val) {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val));
}

function round3(v) {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function parseOptionalFinite(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function isImeEvent(ev) {
  return Boolean(ev?.isComposing) || ev?.keyCode === 229;
}

function makeEl(tag, className = '', attrs = {}) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  return el;
}

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => (
    !el.hidden
    && el.getAttribute('aria-hidden') !== 'true'
    && (el.offsetParent !== null || el === document.activeElement)
  ));
}

function trapTabKey(ev, container) {
  if (ev.key !== 'Tab' || !container) return false;
  const items = getFocusableElements(container);
  if (items.length === 0) {
    ev.preventDefault();
    return true;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey) {
    if (active === first || !container.contains(active)) {
      ev.preventDefault();
      last.focus();
      return true;
    }
  } else if (active === last || !container.contains(active)) {
    ev.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

function normalizeSidecar(raw) {
  const base = raw && typeof raw === 'object' ? cloneJson(raw) : createEmptyContentSidecar();
  return {
    version: 1,
    addedNodes: Array.isArray(base.addedNodes) ? base.addedNodes : [],
    nodeOverrides: base.nodeOverrides && typeof base.nodeOverrides === 'object' && !Array.isArray(base.nodeOverrides)
      ? base.nodeOverrides
      : {},
    deletedNodeIds: Array.isArray(base.deletedNodeIds) ? base.deletedNodeIds : [],
    sfxCues: Array.isArray(base.sfxCues) ? base.sfxCues : [],
  };
}

function findNodeOnStage(stage, targetId) {
  const id = nfc(targetId).trim();
  if (!stage || !id) return null;
  const visited = new WeakSet();
  let found = null;
  const walk = (node) => {
    if (!node || found || visited.has(node)) return;
    visited.add(node);
    const n1 = nfc(node.id).trim();
    const n2 = nfc(node.meta?.fremion?.nodeId).trim();
    const n3 = nfc(node.meta?.contentNodeId).trim();
    if (n1 === id || n2 === id || n3 === id) {
      found = node;
      return;
    }
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) walk(pn);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return found;
}

function collectAllNodeIds(stage, sidecar) {
  const ids = new Set();
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const n1 = nfc(node.id).trim();
    const n2 = nfc(node.meta?.fremion?.nodeId).trim();
    const n3 = nfc(node.meta?.contentNodeId).trim();
    if (n1) ids.add(n1);
    if (n2) ids.add(n2);
    if (n3) ids.add(n3);
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) walk(pn);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage?.root);
  walk(stage?.hud);
  for (const spec of sidecar?.addedNodes ?? []) {
    if (spec?.id) ids.add(nfc(spec.id).trim());
  }
  for (const d of sidecar?.deletedNodeIds ?? []) {
    if (d) ids.add(nfc(d).trim());
  }
  return ids;
}

function isValidCssColor(raw) {
  if (typeof raw !== 'string') return false;
  const clean = nfc(raw).trim();
  if (!clean || clean.length > 128) return false;
  return STRICT_CSS_COLOR_RE.test(clean);
}

function validateAndRenderLatexPreview(rawLatex, previewEl, errorEl, tFn) {
  const clean = nfc(rawLatex);
  if (previewEl) previewEl.textContent = '';
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
  if (!clean.trim()) {
    if (previewEl) {
      const hint = makeEl('span', 'fm-content-latex-empty');
      hint.textContent = tFn('content.latexEmpty');
      previewEl.appendChild(hint);
    }
    return { ok: false, error: tFn('content.errLatexEmpty') };
  }
  if (DISALLOWED_LATEX_CMD_RE.test(clean)) {
    const msg = tFn('content.errLatexForbidden');
    if (errorEl) {
      errorEl.textContent = msg;
      errorEl.hidden = false;
    }
    return { ok: false, error: msg };
  }
  try {
    let trustRejected = false;
    const trackedTrust = (ctx) => {
      const allowed = fremionKatexTrust(ctx);
      if (!allowed) trustRejected = true;
      return allowed;
    };
    if (previewEl) {
      katex.render(clean, previewEl, {
        displayMode: true,
        throwOnError: true,
        trust: trackedTrust,
        strict: false,
      });
    } else {
      katex.renderToString(clean, {
        displayMode: true,
        throwOnError: true,
        trust: trackedTrust,
        strict: false,
      });
    }
    if (trustRejected) {
      if (previewEl) previewEl.textContent = '';
      const msg = tFn('content.errLatexForbidden');
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.hidden = false;
      }
      return { ok: false, error: msg };
    }
    return { ok: true, error: '' };
  } catch (err) {
    if (previewEl) previewEl.textContent = '';
    const msg = tFn('content.errLatexInvalid', { error: nfc(err?.message || 'syntax error') });
    if (errorEl) {
      errorEl.textContent = msg;
      errorEl.hidden = false;
    }
    return { ok: false, error: msg };
  }
}

function extractAssetLists(catalog) {
  const wf = catalog?.workspaceFiles ?? {};
  const toAbsAssets = (arr, re) => (Array.isArray(arr) ? arr : [])
    .map((p) => {
      const clean = nfc(p).replace(/^\/+/, '');
      if (!clean || !re.test(clean)) return null;
      return `/${clean}`;
    })
    .filter(Boolean);
  const toAbsScene = (arr, re) => (Array.isArray(arr) ? arr : [])
    .map((item) => {
      const rel = nfc(typeof item === 'string' ? item : item?.relPath).replace(/^\/+/, '');
      if (!rel || !re.test(rel)) return null;
      return `/__scene_dir/${rel}`;
    })
    .filter(Boolean);

  const images = [
    ...new Set([
      ...toAbsAssets(wf.archival, IMAGE_EXT_RE),
      ...toAbsAssets(wf.icons, IMAGE_EXT_RE),
      ...toAbsScene(wf.sceneFiles, IMAGE_EXT_RE),
    ]),
  ];
  const svgs = [
    ...new Set([
      ...toAbsAssets(wf.icons, SVG_EXT_RE),
      ...toAbsAssets(wf.archival, SVG_EXT_RE),
      ...toAbsScene(wf.sceneFiles, SVG_EXT_RE),
    ]),
  ];

  const validPoses = Object.keys(STICK_POSES);
  const extraPoses = (Array.isArray(catalog?.characterAssets?.poses) ? catalog.characterAssets.poses : [])
    .map((p) => nfc(p?.id || p).trim())
    .filter((id) => id && Object.hasOwn(STICK_POSES, id));
  const poses = [...new Set([...extraPoses, ...validPoses])];

  return { images, svgs, poses };
}

function isEditableColorField(node, addedSpec = null) {
  const kind = detectNodeKind(node, addedSpec);
  if (kind === 'text' || kind === 'math') return 'color';
  if (kind === 'line' || kind === 'arrow' || kind === 'character') return 'stroke';
  if (kind === 'image' || kind === 'svg') return null;
  return 'fill';
}

function detectNodeKind(node, addedSpec) {
  if (addedSpec?.kind) return addedSpec.kind;
  const metaKind = nfc(node?.meta?.contentKind).trim();
  if (metaKind) return metaKind;
  if (!node) return 'shape';
  if (
    node instanceof TextNode
    || node instanceof Text
    || node instanceof Title
    || node instanceof Paragraph
    || node instanceof MarkupText
    || node instanceof BulletedList
    || node instanceof DecimalNumber
  ) return 'text';
  if (
    node instanceof MathExpr
    || node instanceof MathTex
    || node instanceof Tex
  ) return 'math';
  if (node instanceof StickCharacterRig) return 'character';
  if (node instanceof VectorArrow || node instanceof Arrow || node instanceof DoubleArrow) return 'arrow';
  if (node instanceof Line || node instanceof DashedLine) return 'line';
  if (node instanceof SvgMobject) return 'svg';
  if (node instanceof ArchivalMedia) return 'image';
  if (node instanceof Circle || node instanceof Dot) return 'circle';
  if (node instanceof Rectangle || node instanceof Square || node instanceof RoundedRectangle) return 'rect';
  const ctor = node.constructor?.name || '';
  if (ctor === 'TextNode' || ctor === 'Text' || ctor === 'Title' || ctor === 'Paragraph' || ctor === 'MarkupText' || ctor === 'BulletedList' || ctor === 'DecimalNumber') return 'text';
  if (ctor === 'MathExpr' || ctor === 'MathTex' || ctor === 'Tex') return 'math';
  if (ctor === 'StickCharacterRig') return 'character';
  if (ctor === 'VectorArrow' || ctor === 'Arrow' || ctor === 'DoubleArrow') return 'arrow';
  if (ctor === 'Line' || ctor === 'DashedLine') return 'line';
  if (ctor === 'SvgMobject') return 'svg';
  if (ctor === 'ArchivalMedia') return 'image';
  if (ctor === 'Circle' || ctor === 'Dot') return 'circle';
  if (ctor === 'Rectangle' || ctor === 'Square' || ctor === 'RoundedRectangle') return 'rect';
  if (typeof node.latex === 'string') return 'math';
  if (typeof node.text === 'string') return 'text';
  return 'shape';
}

function isFormTargetInside(el, container) {
  if (!el || !container || (typeof Node !== 'undefined' && !(el instanceof Node)) || !container.contains(el)) return false;
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
  if (tag === 'input') {
    const type = String(el.type || 'text').toLowerCase();
    return type !== 'button' && type !== 'submit' && type !== 'reset';
  }
  return false;
}

export class ContentEditorController {
  constructor(opts = {}) {
    this.sectionEl = opts.sectionEl ?? null;
    this.addButtonEl = opts.addButtonEl ?? null;
    this.panelRegistry = opts.panelRegistry ?? null;
    this.t = typeof opts.t === 'function' ? opts.t : studioT;
    this.getSceneContext = typeof opts.getSceneContext === 'function' ? opts.getSceneContext : (() => ({}));
    this.getAssetsCatalog = typeof opts.getAssetsCatalog === 'function' ? opts.getAssetsCatalog : (() => null);
    this.onEnsureAssets = typeof opts.onEnsureAssets === 'function' ? opts.onEnsureAssets : null;
    this.onCommitContent = typeof opts.onCommitContent === 'function'
      ? opts.onCommitContent
      : (async (sc) => ({ ok: true, content: sc }));
    this.onSelectNode = typeof opts.onSelectNode === 'function' ? opts.onSelectNode : (() => {});
    this.onOpenCollabTab = typeof opts.onOpenCollabTab === 'function' ? opts.onOpenCollabTab : (() => {});
    this.onAuditionFoley = typeof opts.onAuditionFoley === 'function' ? opts.onAuditionFoley : (() => false);
    this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : (() => {});
    this.isNodeLocked = typeof opts.isNodeLocked === 'function' ? opts.isNodeLocked : (() => false);

    this._ac = new AbortController();
    this._addOpen = false;
    this._addKind = 'text';
    this._addSvgMode = 'asset';
    this._addPrevFocus = null;
    this._addSubmitting = false;
    this._addCounter = 1;
    this._sfxCounter = 1;

    this._selectedNodeId = null;
    this._draftDirty = false;
    this._sfxDirty = false;
    this._sfxDraftNodeId = null;
    this._isComposing = false;
    this._inspectorSaving = false;
    this._busyDisabledState = null;
    this._lastRenderedNodeId = null;
    this._lastRenderSig = '';
    this._ssePendingNotice = false;

    this._buildAddModalDom();
    this._buildInspectorDom();
    this._registerPanels();
    this._bindEvents();
    this.refresh({ force: true });
  }

  get isAddModalOpen() {
    return this._addOpen;
  }

  get isComposing() {
    return this._isComposing;
  }

  get isDirty() {
    return this._draftDirty || this._sfxDirty;
  }

  isTypingInside(targetEl) {
    if (this._isComposing || this._addOpen) return true;
    return isFormTargetInside(targetEl, this.sectionEl);
  }

  _registerPanels() {
    if (!this.panelRegistry) return;
    if (this.sectionEl && !this.panelRegistry.get('inspector-content-section')) {
      this.panelRegistry.register({
        id: 'inspector-content-section',
        slot: 'inspector-section',
        labelKey: 'content.sectionTitle',
        order: 15,
        element: this.sectionEl,
      });
    }
    if (this._addBackdrop && !this.panelRegistry.get('content-add-node-popover')) {
      this.panelRegistry.register({
        id: 'content-add-node-popover',
        slot: 'stage-overlay',
        labelKey: 'content.addModalTitle',
        order: 92,
        element: this._addBackdrop,
      });
    }
  }

  _nextNodeId(kind) {
    const ctx = this.getSceneContext();
    const existing = collectAllNodeIds(ctx.stage, ctx.contentSidecar);
    const prefix = `studio_${nfc(kind).replace(/[^a-z0-9]/gi, '_') || 'node'}`;
    while (existing.has(`${prefix}_${this._addCounter}`)) {
      this._addCounter += 1;
    }
    return `${prefix}_${this._addCounter++}`;
  }

  _nextSfxId(nodeId) {
    const ctx = this.getSceneContext();
    const sidecar = normalizeSidecar(ctx.contentSidecar);
    const existing = new Set(sidecar.sfxCues.map((c) => nfc(c?.id).trim()));
    const safeNode = nfc(nodeId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'node';
    while (existing.has(`sfx_${safeNode}_${this._sfxCounter}`)) {
      this._sfxCounter += 1;
    }
    return `sfx_${safeNode}_${this._sfxCounter++}`;
  }

  _buildAddModalDom() {
    this._addBackdrop = makeEl('div', 'fm-modal-backdrop fm-content-add-backdrop', {
      id: 'content-add-node-backdrop',
      hidden: true,
    });
    this._addDialog = makeEl('div', 'fm-modal-dialog fm-content-add-dialog', {
      id: 'content-add-node-popover',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'content-add-title',
    });

    const header = makeEl('div', 'fm-modal-header');
    this._addTitleEl = makeEl('h2', 'fm-modal-title', { id: 'content-add-title' });
    this._addTitleEl.textContent = this.t('content.addModalTitle');
    this._addCloseBtn = makeEl('button', 'fm-btn fm-btn-xs', {
      id: 'content-add-close-btn',
      type: 'button',
      'aria-label': this.t('content.addModalClose'),
    });
    this._addCloseBtn.textContent = '×';
    header.appendChild(this._addTitleEl);
    header.appendChild(this._addCloseBtn);

    const form = makeEl('form', 'fm-modal-body fm-content-add-body', {
      id: 'content-add-form',
      novalidate: true,
    });
    this._addForm = form;

    // Kind grid (all 9 content-sidecar node kinds)
    this._addKindLabel = makeEl('div', 'fm-modal-label', { id: 'content-kind-grid-label' });
    this._addKindLabel.textContent = this.t('content.kindGridLabel');
    this._addKindGrid = makeEl('div', 'fm-content-kind-grid', {
      role: 'radiogroup',
      'aria-labelledby': 'content-kind-grid-label',
    });
    this._addKindBtns = new Map();
    for (const kind of CONTENT_NODE_KINDS) {
      const btn = makeEl('button', 'fm-content-kind-btn', {
        id: `content-kind-${kind}`,
        type: 'button',
        role: 'radio',
        'data-node-kind': kind,
        'aria-checked': String(kind === this._addKind),
      });
      if (kind === this._addKind) btn.classList.add('is-active');
      btn.textContent = this.t(`content.kind.${kind}`);
      this._addKindBtns.set(kind, btn);
      this._addKindGrid.appendChild(btn);
    }

    // Dynamic kind-specific fields
    this._addFieldsWrap = makeEl('div', 'fm-content-add-fields', { id: 'content-add-fields' });

    // Common placement & timing row
    this._addMetaWrap = makeEl('div', 'fm-content-meta-grid', { id: 'content-add-meta' });

    const idField = makeEl('label', 'fm-modal-field');
    this._addIdLabel = makeEl('span', 'fm-modal-label');
    this._addIdLabel.textContent = this.t('content.fieldId');
    this._addIdInput = makeEl('input', 'fm-modal-input', {
      id: 'content-add-id-input',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: '120',
    });
    idField.appendChild(this._addIdLabel);
    idField.appendChild(this._addIdInput);

    const layerField = makeEl('label', 'fm-modal-field');
    this._addLayerLabel = makeEl('span', 'fm-modal-label');
    this._addLayerLabel.textContent = this.t('content.fieldLayer');
    this._addLayerSelect = makeEl('select', 'fm-modal-input', { id: 'content-add-layer-select' });
    this._addLayerWorldOpt = makeEl('option', '', { value: 'world' });
    this._addLayerWorldOpt.textContent = this.t('content.layerWorld');
    this._addLayerHudOpt = makeEl('option', '', { value: 'hud' });
    this._addLayerHudOpt.textContent = this.t('content.layerHud');
    this._addLayerSelect.appendChild(this._addLayerWorldOpt);
    this._addLayerSelect.appendChild(this._addLayerHudOpt);
    layerField.appendChild(this._addLayerLabel);
    layerField.appendChild(this._addLayerSelect);

    const xField = makeEl('label', 'fm-modal-field');
    this._addXLabel = makeEl('span', 'fm-modal-label');
    this._addXLabel.textContent = this.t('content.fieldX');
    this._addXInput = makeEl('input', 'fm-modal-input', {
      id: 'content-add-x-input',
      type: 'number',
      step: '10',
      value: '0',
    });
    xField.appendChild(this._addXLabel);
    xField.appendChild(this._addXInput);

    const yField = makeEl('label', 'fm-modal-field');
    this._addYLabel = makeEl('span', 'fm-modal-label');
    this._addYLabel.textContent = this.t('content.fieldY');
    this._addYInput = makeEl('input', 'fm-modal-input', {
      id: 'content-add-y-input',
      type: 'number',
      step: '10',
      value: '0',
    });
    yField.appendChild(this._addYLabel);
    yField.appendChild(this._addYInput);

    this._addMetaWrap.appendChild(idField);
    this._addMetaWrap.appendChild(layerField);
    this._addMetaWrap.appendChild(xField);
    this._addMetaWrap.appendChild(yField);

    this._addErrorEl = makeEl('div', 'fm-modal-error fm-modal-error-banner', {
      id: 'content-add-error',
      role: 'alert',
      hidden: true,
    });

    const footer = makeEl('div', 'fm-modal-footer');
    this._addCancelBtn = makeEl('button', 'fm-btn', { id: 'content-add-cancel-btn', type: 'button' });
    this._addCancelBtn.textContent = this.t('content.cancelBtn');
    this._addSubmitBtn = makeEl('button', 'fm-btn fm-btn-primary', { id: 'content-add-submit-btn', type: 'submit' });
    this._addSubmitBtn.textContent = this.t('content.createBtn');
    footer.appendChild(this._addCancelBtn);
    footer.appendChild(this._addSubmitBtn);

    form.appendChild(this._addKindLabel);
    form.appendChild(this._addKindGrid);
    form.appendChild(this._addFieldsWrap);
    form.appendChild(this._addMetaWrap);
    form.appendChild(this._addErrorEl);
    form.appendChild(footer);

    this._addDialog.appendChild(header);
    this._addDialog.appendChild(form);
    this._addBackdrop.appendChild(this._addDialog);
    document.body.appendChild(this._addBackdrop);

    this._renderAddKindFields();
  }

  _buildInspectorDom() {
    if (!this.sectionEl) return;
    this.sectionEl.textContent = '';

    const headRow = makeEl('div', 'fm-panel-heading-row');
    this._inspTitleEl = makeEl('span', 'fm-panel-heading');
    this._inspTitleEl.textContent = this.t('content.sectionTitle');
    this._inspBadgeEl = makeEl('span', 'fm-content-tier-badge', {
      id: 'content-editability-badge',
      hidden: true,
    });
    headRow.appendChild(this._inspTitleEl);
    headRow.appendChild(this._inspBadgeEl);
    this.sectionEl.appendChild(headRow);

    this._inspNoticeEl = makeEl('div', 'fm-content-sse-notice', {
      id: 'content-sse-notice',
      role: 'status',
      'aria-live': 'polite',
      hidden: true,
    });
    this.sectionEl.appendChild(this._inspNoticeEl);

    this._inspBodyEl = makeEl('div', 'fm-content-body', { id: 'content-editor-body' });
    this.sectionEl.appendChild(this._inspBodyEl);

    this._inspDeletedWrap = makeEl('div', 'fm-content-deleted-wrap', {
      id: 'content-deleted-list',
      hidden: true,
    });
    this.sectionEl.appendChild(this._inspDeletedWrap);
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };

    if (this.addButtonEl) {
      this.addButtonEl.addEventListener('click', () => {
        if (this._addOpen) this.closeAddModal();
        else this.openAddModal(this._addKind, this.addButtonEl);
      }, sig);
    }

    // Track Vietnamese Telex/VNI IME composition on both modal and inspector
    const bindIme = (el) => {
      if (!el) return;
      el.addEventListener('compositionstart', () => {
        this._isComposing = true;
      }, sig);
      el.addEventListener('compositionend', () => {
        this._isComposing = false;
      }, sig);
      el.addEventListener('focusout', (ev) => {
        if (!ev.target?.isConnected || !el.contains(ev.relatedTarget)) {
          this._isComposing = false;
        }
      }, sig);
    };
    bindIme(this._addDialog);
    bindIme(this.sectionEl);

    // Backdrop click closes Add Node modal
    this._addBackdrop.addEventListener('pointerdown', (ev) => {
      if (ev.target === this._addBackdrop) {
        ev.preventDefault();
        this.closeAddModal();
      }
    }, sig);

    this._addCloseBtn.addEventListener('click', () => this.closeAddModal(), sig);
    this._addCancelBtn.addEventListener('click', () => this.closeAddModal(), sig);

    this._addKindGrid.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-node-kind]');
      if (!btn) return;
      const nextKind = nfc(btn.dataset.nodeKind).trim();
      if (CONTENT_NODE_KINDS.includes(nextKind)) {
        this.setAddKind(nextKind);
      }
    }, sig);

    this._addDialog.addEventListener('keydown', (ev) => {
      if (!this._addOpen) return;
      if (isImeEvent(ev)) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeAddModal();
        return;
      }
      if (ev.key === 'Tab') {
        trapTabKey(ev, this._addDialog);
        ev.stopPropagation();
      }
    }, sig);

    this._addForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (this._isComposing || this._addSubmitting) return;
      this._handleAddSubmit();
    }, sig);

    // Stop Stage shortcuts when editing inside #inspector-content-section
    if (this.sectionEl) {
      this.sectionEl.addEventListener('keydown', (ev) => {
        if (isImeEvent(ev)) {
          ev.stopPropagation();
          return;
        }
        if (ev.key === 'Escape' && this._draftDirty && !this._inspectorSaving) {
          ev.preventDefault();
          ev.stopPropagation();
          this._draftDirty = false;
          this._ssePendingNotice = false;
          this._lastRenderSig = '';
          this.refresh({ force: true, resetDirty: true });
          return;
        }
        if (isFormTargetInside(ev.target, this.sectionEl)) {
          const mod = ev.ctrlKey || ev.metaKey;
          const k = String(ev.key || '').toLowerCase();
          if (ev.key === ' ' || k === 'p' || ev.key.startsWith('Arrow') || (mod && (k === 'k' || k === 'z' || k === 'y'))) {
            ev.stopPropagation();
          }
        }
      }, sig);
    }
  }

  handleKeyDown(ev) {
    if (!this._addOpen) return false;
    if (isImeEvent(ev)) return true;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      this.closeAddModal();
      return true;
    }
    if (ev.key === 'Tab') {
      trapTabKey(ev, this._addDialog);
      return true;
    }
    return false;
  }

  handleEscape() {
    if (this._addOpen) {
      this.closeAddModal();
      return true;
    }
    return false;
  }

  setAddKind(kind) {
    if (this._addSubmitting) return;
    const clean = nfc(kind).trim();
    if (!CONTENT_NODE_KINDS.includes(clean)) return;
    this._addKind = clean;
    for (const [k, btn] of this._addKindBtns.entries()) {
      const act = k === clean;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-checked', String(act));
    }
    this._setAddError('');
    this._renderAddKindFields();
  }

  openAddModal(initialKind = null, triggerEl = null) {
    const active = triggerEl ?? document.activeElement;
    if (active instanceof Element && typeof active.focus === 'function') {
      this._addPrevFocus = active;
    }
    if (initialKind && CONTENT_NODE_KINDS.includes(nfc(initialKind).trim())) {
      this._addKind = nfc(initialKind).trim();
    }
    this._addOpen = true;
    this._addBackdrop.hidden = false;
    this.addButtonEl?.setAttribute('aria-expanded', 'true');
    this._addIdInput.value = '';
    this._addXInput.value = '0';
    this._addYInput.value = '0';
    this._addLayerSelect.value = 'world';
    this._setAddError('');
    this.refreshI18n();
    this.setAddKind(this._addKind);

    if (!this.getAssetsCatalog() && this.onEnsureAssets) {
      Promise.resolve(this.onEnsureAssets())
        .then(() => {
          if (this._addOpen && (this._addKind === 'image' || this._addKind === 'svg' || this._addKind === 'character')) {
            this._renderAddKindFields();
          }
        })
        .catch(() => {});
    }

    const firstField = this._addFieldsWrap.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled])')
      || this._addKindBtns.get(this._addKind);
    firstField?.focus?.();
  }

  closeAddModal({ restoreFocus = true, force = false } = {}) {
    if (!this._addOpen) return;
    if (this._addSubmitting && !force) return;
    this._addOpen = false;
    this._isComposing = false;
    this._addBackdrop.hidden = true;
    this.addButtonEl?.setAttribute('aria-expanded', 'false');
    const prev = this._addPrevFocus;
    this._addPrevFocus = null;
    if (restoreFocus && prev && prev.isConnected && typeof prev.focus === 'function') {
      try {
        prev.focus();
      } catch {
        // ignore focus restoration failure
      }
    }
  }

  _setAddError(msg) {
    const clean = nfc(msg).trim();
    if (!this._addErrorEl) return;
    this._addErrorEl.textContent = clean;
    this._addErrorEl.hidden = !clean;
  }

  _createColorControl(idPrefix, labelText, initialValue, { allowTransparent = false, disabled = false, onChange = null } = {}) {
    const wrap = makeEl('div', 'fm-content-field fm-content-color-field');
    const label = makeEl('label', 'fm-modal-label', { for: `${idPrefix}-hex` });
    label.textContent = labelText;

    const swatchRow = makeEl('div', 'fm-content-swatch-row');
    const hexInput = makeEl('input', 'fm-modal-input fm-content-hex-input', {
      id: `${idPrefix}-hex`,
      type: 'text',
      value: nfc(initialValue || (allowTransparent ? 'transparent' : PALETTE.inkPure)),
      autocomplete: 'off',
      spellcheck: 'false',
      disabled,
    });

    const syncSwatches = (val) => {
      const norm = nfc(val).trim().toLowerCase();
      for (const btn of swatchRow.querySelectorAll('.fm-content-swatch')) {
        const sw = String(btn.dataset.color || '').toLowerCase();
        btn.classList.toggle('is-active', sw === norm);
      }
    };

    for (const color of OBSIDIAN_COLOR_SWATCHES) {
      if (color === 'transparent' && !allowTransparent) continue;
      const btn = makeEl('button', 'fm-content-swatch', {
        type: 'button',
        'data-color': color,
        disabled,
        'aria-label': this.t('content.swatchAria', { color: color === 'transparent' ? this.t('content.fieldTransparent') : color }),
        title: color === 'transparent' ? this.t('content.fieldTransparent') : color,
      });
      if (color === 'transparent') {
        btn.classList.add('is-transparent');
      } else {
        btn.style.backgroundColor = color;
      }
      btn.addEventListener('click', () => {
        hexInput.value = color;
        syncSwatches(color);
        if (typeof onChange === 'function') onChange(color);
      });
      swatchRow.appendChild(btn);
    }

    hexInput.addEventListener('input', () => {
      syncSwatches(hexInput.value);
      if (typeof onChange === 'function') onChange(hexInput.value);
    });

    syncSwatches(hexInput.value);
    wrap.appendChild(label);
    wrap.appendChild(swatchRow);
    wrap.appendChild(hexInput);
    return { wrap, input: hexInput };
  }

  _renderAddKindFields() {
    const wrap = this._addFieldsWrap;
    wrap.textContent = '';
    this._addInputs = {};
    const kind = this._addKind;
    const assets = extractAssetLists(this.getAssetsCatalog());

    const makeTextField = (key, labelKey, opts = {}) => {
      const field = makeEl('label', 'fm-modal-field');
      const lbl = makeEl('span', 'fm-modal-label');
      lbl.textContent = this.t(labelKey);
      const input = makeEl(opts.textarea ? 'textarea' : 'input', 'fm-modal-input', {
        id: `content-add-${key}-input`,
        ...(opts.textarea ? { rows: String(opts.rows ?? 3) } : { type: opts.type ?? 'text' }),
        ...(opts.step !== undefined ? { step: String(opts.step) } : {}),
        ...(opts.min !== undefined ? { min: String(opts.min) } : {}),
        ...(opts.max !== undefined ? { max: String(opts.max) } : {}),
        ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
        autocomplete: 'off',
        spellcheck: 'false',
      });
      input.value = opts.value !== undefined ? String(opts.value) : '';
      field.appendChild(lbl);
      field.appendChild(input);
      this._addInputs[key] = input;
      return field;
    };

    if (kind === 'text') {
      wrap.appendChild(makeTextField('text', 'content.fieldText', {
        textarea: true,
        rows: 2,
        value: this.t('content.defaultText'),
      }));
      const row = makeEl('div', 'fm-content-two-col');
      row.appendChild(makeTextField('fontSize', 'content.fieldFontSize', { type: 'number', min: 1, max: 1000, step: 2, value: 42 }));
      const col = this._createColorControl('content-add-color', this.t('content.fieldColor'), PALETTE.inkPure);
      this._addInputs.color = col.input;
      wrap.appendChild(row);
      wrap.appendChild(col.wrap);
    } else if (kind === 'math') {
      const latexField = makeTextField('latex', 'content.fieldLatex', {
        textarea: true,
        rows: 2,
        value: 'E = mc^2',
      });
      wrap.appendChild(latexField);

      const previewLabel = makeEl('div', 'fm-modal-label');
      previewLabel.textContent = this.t('content.latexPreview');
      const previewEl = makeEl('div', 'fm-content-latex-preview', { id: 'content-add-latex-preview' });
      const errEl = makeEl('div', 'fm-modal-error', { id: 'content-add-latex-error', role: 'alert', hidden: true });
      wrap.appendChild(previewLabel);
      wrap.appendChild(previewEl);
      wrap.appendChild(errEl);

      const updatePrev = () => validateAndRenderLatexPreview(this._addInputs.latex.value, previewEl, errEl, this.t);
      this._addInputs.latex.addEventListener('input', updatePrev);
      updatePrev();

      wrap.appendChild(makeTextField('fontSize', 'content.fieldFontSize', { type: 'number', min: 1, max: 1000, step: 2, value: 44 }));
      const col = this._createColorControl('content-add-color', this.t('content.fieldColor'), PALETTE.inkPure);
      this._addInputs.color = col.input;
      wrap.appendChild(col.wrap);
    } else if (kind === 'rect') {
      const g1 = makeEl('div', 'fm-content-three-col');
      g1.appendChild(makeTextField('width', 'content.fieldWidth', { type: 'number', min: 1, step: 10, value: 320 }));
      g1.appendChild(makeTextField('height', 'content.fieldHeight', { type: 'number', min: 1, step: 10, value: 180 }));
      g1.appendChild(makeTextField('cornerRadius', 'content.fieldCornerRadius', { type: 'number', min: 0, step: 2, value: 12 }));
      wrap.appendChild(g1);
      const fill = this._createColorControl('content-add-fill', this.t('content.fieldFill'), 'transparent', { allowTransparent: true });
      const stroke = this._createColorControl('content-add-stroke', this.t('content.fieldStroke'), PALETTE.accentAmber, { allowTransparent: true });
      this._addInputs.fill = fill.input;
      this._addInputs.stroke = stroke.input;
      wrap.appendChild(fill.wrap);
      wrap.appendChild(stroke.wrap);
      wrap.appendChild(makeTextField('strokeWidth', 'content.fieldStrokeWidth', { type: 'number', min: 0, step: 0.5, value: 2.5 }));
    } else if (kind === 'circle') {
      const g1 = makeEl('div', 'fm-content-two-col');
      g1.appendChild(makeTextField('radius', 'content.fieldRadius', { type: 'number', min: 1, step: 5, value: 90 }));
      g1.appendChild(makeTextField('strokeWidth', 'content.fieldStrokeWidth', { type: 'number', min: 0, step: 0.5, value: 2.5 }));
      wrap.appendChild(g1);
      const fill = this._createColorControl('content-add-fill', this.t('content.fieldFill'), 'transparent', { allowTransparent: true });
      const stroke = this._createColorControl('content-add-stroke', this.t('content.fieldStroke'), PALETTE.accentSlate, { allowTransparent: true });
      this._addInputs.fill = fill.input;
      this._addInputs.stroke = stroke.input;
      wrap.appendChild(fill.wrap);
      wrap.appendChild(stroke.wrap);
    } else if (kind === 'line' || kind === 'arrow') {
      const g1 = makeEl('div', 'fm-content-four-col');
      g1.appendChild(makeTextField('x1', 'content.fieldX1', { type: 'number', step: 10, value: -160 }));
      g1.appendChild(makeTextField('y1', 'content.fieldY1', { type: 'number', step: 10, value: 0 }));
      g1.appendChild(makeTextField('x2', 'content.fieldX2', { type: 'number', step: 10, value: 160 }));
      g1.appendChild(makeTextField('y2', 'content.fieldY2', { type: 'number', step: 10, value: 0 }));
      wrap.appendChild(g1);
      wrap.appendChild(makeTextField('strokeWidth', 'content.fieldStrokeWidth', { type: 'number', min: 0, step: 0.5, value: kind === 'arrow' ? 3 : 2.5 }));
      if (kind === 'arrow') {
        wrap.appendChild(makeTextField('label', 'content.fieldLabel', { value: '' }));
      }
      const stroke = this._createColorControl('content-add-stroke', this.t('content.fieldStroke'), kind === 'arrow' ? PALETTE.accentAmber : PALETTE.inkPure);
      this._addInputs.stroke = stroke.input;
      wrap.appendChild(stroke.wrap);
    } else if (kind === 'image') {
      const pickerField = makeEl('label', 'fm-modal-field');
      const pickerLbl = makeEl('span', 'fm-modal-label');
      pickerLbl.textContent = this.t('content.fieldImagePicker');
      const picker = makeEl('select', 'fm-modal-input', { id: 'content-add-image-picker' });
      const blankOpt = makeEl('option', '', { value: '' });
      blankOpt.textContent = assets.images.length > 0 ? '—' : this.t('content.noLocalImages');
      picker.appendChild(blankOpt);
      for (const src of assets.images) {
        const opt = makeEl('option', '', { value: src });
        opt.textContent = src;
        picker.appendChild(opt);
      }
      if (assets.images.length > 0) picker.value = assets.images[0];
      pickerField.appendChild(pickerLbl);
      pickerField.appendChild(picker);
      wrap.appendChild(pickerField);

      const srcField = makeTextField('src', 'content.fieldImageSrc', {
        value: assets.images[0] || '',
        placeholder: '/assets/archival/example.png',
      });
      wrap.appendChild(srcField);
      picker.addEventListener('change', () => {
        if (picker.value) this._addInputs.src.value = picker.value;
      });
      const g1 = makeEl('div', 'fm-content-two-col');
      g1.appendChild(makeTextField('width', 'content.fieldWidth', { type: 'number', min: 1, step: 10, value: 420 }));
      g1.appendChild(makeTextField('height', 'content.fieldHeight', { type: 'number', min: 1, step: 10, value: 280 }));
      wrap.appendChild(g1);
    } else if (kind === 'svg') {
      const modeRow = makeEl('div', 'fm-tab-row fm-content-svg-modes');
      const assetBtn = makeEl('button', `fm-tab${this._addSvgMode === 'asset' ? ' is-active' : ''}`, {
        id: 'content-svg-mode-asset',
        type: 'button',
      });
      assetBtn.textContent = this.t('content.svgModeAsset');
      const inlineBtn = makeEl('button', `fm-tab${this._addSvgMode === 'inline' ? ' is-active' : ''}`, {
        id: 'content-svg-mode-inline',
        type: 'button',
      });
      inlineBtn.textContent = this.t('content.svgModeInline');
      assetBtn.addEventListener('click', () => {
        this._addSvgMode = 'asset';
        this._renderAddKindFields();
      });
      inlineBtn.addEventListener('click', () => {
        this._addSvgMode = 'inline';
        this._renderAddKindFields();
      });
      modeRow.appendChild(assetBtn);
      modeRow.appendChild(inlineBtn);
      wrap.appendChild(modeRow);

      if (this._addSvgMode === 'asset') {
        const pickerField = makeEl('label', 'fm-modal-field');
        const pickerLbl = makeEl('span', 'fm-modal-label');
        pickerLbl.textContent = this.t('content.fieldSvgPicker');
        const picker = makeEl('select', 'fm-modal-input', { id: 'content-add-svg-picker' });
        const emptyOpt = makeEl('option', '', { value: '' });
        emptyOpt.textContent = assets.svgs.length > 0 ? '—' : this.t('content.noLocalSvgs');
        picker.appendChild(emptyOpt);
        for (const src of assets.svgs) {
          const opt = makeEl('option', '', { value: src });
          opt.textContent = src;
          picker.appendChild(opt);
        }
        if (assets.svgs.length > 0) picker.value = assets.svgs[0];
        pickerField.appendChild(pickerLbl);
        pickerField.appendChild(picker);
        wrap.appendChild(pickerField);

        wrap.appendChild(makeTextField('src', 'content.fieldImageSrc', {
          value: assets.svgs[0] || '',
          placeholder: '/assets/icons/example.svg',
        }));
        picker.addEventListener('change', () => {
          if (picker.value) this._addInputs.src.value = picker.value;
        });
      } else {
        wrap.appendChild(makeTextField('svgXml', 'content.fieldSvgXml', {
          textarea: true,
          rows: 3,
          value: DEFAULT_SVG_SNIPPET,
        }));
      }

      wrap.appendChild(makeTextField('fitWidth', 'content.fieldWidth', { type: 'number', min: 1, step: 10, value: 180 }));
    } else if (kind === 'character') {
      const g1 = makeEl('div', 'fm-content-two-col');

      const poseField = makeEl('label', 'fm-modal-field');
      const poseLbl = makeEl('span', 'fm-modal-label');
      poseLbl.textContent = this.t('content.fieldPose');
      const poseSelect = makeEl('select', 'fm-modal-input', { id: 'content-add-pose-select' });
      for (const pose of assets.poses) {
        const opt = makeEl('option', '', { value: pose });
        opt.textContent = pose;
        poseSelect.appendChild(opt);
      }
      poseSelect.value = Object.hasOwn(STICK_POSES, 'idle') ? 'idle' : (assets.poses[0] || 'idle');
      poseField.appendChild(poseLbl);
      poseField.appendChild(poseSelect);
      this._addInputs.pose = poseSelect;
      g1.appendChild(poseField);

      const exprField = makeEl('label', 'fm-modal-field');
      const exprLbl = makeEl('span', 'fm-modal-label');
      exprLbl.textContent = this.t('content.fieldExpression');
      const exprSelect = makeEl('select', 'fm-modal-input', { id: 'content-add-expression-select' });
      for (const expr of CHARACTER_EXPRESSIONS) {
        const opt = makeEl('option', '', { value: expr });
        opt.textContent = expr;
        exprSelect.appendChild(opt);
      }
      exprSelect.value = CHARACTER_EXPRESSIONS.includes('neutral') ? 'neutral' : CHARACTER_EXPRESSIONS[0];
      exprField.appendChild(exprLbl);
      exprField.appendChild(exprSelect);
      this._addInputs.expression = exprSelect;
      g1.appendChild(exprField);
      wrap.appendChild(g1);

      const g2 = makeEl('div', 'fm-content-two-col');
      const fpsField = makeEl('label', 'fm-modal-field');
      const fpsLbl = makeEl('span', 'fm-modal-label');
      fpsLbl.textContent = this.t('content.fieldCharFps');
      const fpsSelect = makeEl('select', 'fm-modal-input', { id: 'content-add-charfps-select' });
      for (const fps of VALID_CHARACTER_FPS) {
        const opt = makeEl('option', '', { value: String(fps) });
        opt.textContent = `${fps} fps`;
        fpsSelect.appendChild(opt);
      }
      fpsSelect.value = '60';
      fpsField.appendChild(fpsLbl);
      fpsField.appendChild(fpsSelect);
      this._addInputs.characterFps = fpsSelect;
      g2.appendChild(fpsField);

      g2.appendChild(makeTextField('scale', 'content.fieldScale', { type: 'number', min: 0.1, max: 10, step: 0.1, value: 1 }));
      wrap.appendChild(g2);
    }
  }

  _buildAddedNodeSpec() {
    const kind = this._addKind;
    const rawId = nfc(this._addIdInput.value).trim();
    if (rawId) {
      if (rawId === 'stage_root' || rawId === 'stage_hud' || /[\\/]/.test(rawId)) {
        throw new Error(this.t('content.errIdReserved', { id: rawId }));
      }
      const ctx = this.getSceneContext();
      const existingIds = collectAllNodeIds(ctx.stage, null);
      const sidecarIds = collectAllNodeIds(null, ctx.contentSidecar);
      if (existingIds.has(rawId) || sidecarIds.has(rawId)) {
        throw new Error(this.t('content.errIdCollision', { id: rawId }));
      }
    }
    const id = rawId || this._nextNodeId(kind);
    const layer = this._addLayerSelect.value === 'hud' ? 'hud' : 'world';
    const x = parseOptionalFinite(this._addXInput.value) ?? 0;
    const y = parseOptionalFinite(this._addYInput.value) ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(this.t('content.errInvalidCoord', { field: 'x/y' }));
    }

    const spec = { id, kind, layer, x: round3(x), y: round3(y) };
    const inp = this._addInputs;

    if (kind === 'text') {
      spec.text = nfc(inp.text?.value ?? '');
      const fs = parseOptionalFinite(inp.fontSize?.value);
      if (fs !== undefined) {
        if (!Number.isFinite(fs) || fs <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldFontSize') }));
        spec.fontSize = fs;
      }
      const c = nfc(inp.color?.value).trim();
      if (c) {
        if (!isValidCssColor(c)) throw new Error(this.t('content.errColorInvalid'));
        spec.color = c;
      }
    } else if (kind === 'math') {
      const latex = nfc(inp.latex?.value ?? '');
      const chk = validateAndRenderLatexPreview(latex, null, null, this.t);
      if (!chk.ok) throw new Error(chk.error);
      spec.latex = latex;
      const fs = parseOptionalFinite(inp.fontSize?.value);
      if (fs !== undefined) {
        if (!Number.isFinite(fs) || fs <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldFontSize') }));
        spec.fontSize = fs;
      }
      const c = nfc(inp.color?.value).trim();
      if (c) {
        if (!isValidCssColor(c)) throw new Error(this.t('content.errColorInvalid'));
        spec.color = c;
      }
    } else if (kind === 'rect') {
      const w = parseOptionalFinite(inp.width?.value);
      const h = parseOptionalFinite(inp.height?.value);
      const cr = parseOptionalFinite(inp.cornerRadius?.value);
      const sw = parseOptionalFinite(inp.strokeWidth?.value);
      if (!Number.isFinite(w) || w <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldWidth') }));
      if (!Number.isFinite(h) || h <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldHeight') }));
      spec.width = w;
      spec.height = h;
      if (cr !== undefined) {
        if (!Number.isFinite(cr) || cr < 0) throw new Error(this.t('content.errNonNegNum', { field: this.t('content.fieldCornerRadius') }));
        spec.cornerRadius = cr;
      }
      const fill = nfc(inp.fill?.value).trim();
      if (fill) {
        if (!isValidCssColor(fill)) throw new Error(this.t('content.errColorInvalid'));
        spec.fill = fill;
      }
      const stroke = nfc(inp.stroke?.value).trim();
      if (stroke) {
        if (!isValidCssColor(stroke)) throw new Error(this.t('content.errColorInvalid'));
        spec.stroke = stroke;
      }
      if (sw !== undefined) {
        if (!Number.isFinite(sw) || sw < 0) throw new Error(this.t('content.errNonNegNum', { field: this.t('content.fieldStrokeWidth') }));
        spec.strokeWidth = sw;
      }
    } else if (kind === 'circle') {
      const r = parseOptionalFinite(inp.radius?.value);
      const sw = parseOptionalFinite(inp.strokeWidth?.value);
      if (!Number.isFinite(r) || r <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldRadius') }));
      spec.radius = r;
      const fill = nfc(inp.fill?.value).trim();
      if (fill) {
        if (!isValidCssColor(fill)) throw new Error(this.t('content.errColorInvalid'));
        spec.fill = fill;
      }
      const stroke = nfc(inp.stroke?.value).trim();
      if (stroke) {
        if (!isValidCssColor(stroke)) throw new Error(this.t('content.errColorInvalid'));
        spec.stroke = stroke;
      }
      if (sw !== undefined) {
        if (!Number.isFinite(sw) || sw < 0) throw new Error(this.t('content.errNonNegNum', { field: this.t('content.fieldStrokeWidth') }));
        spec.strokeWidth = sw;
      }
    } else if (kind === 'line' || kind === 'arrow') {
      const x1 = parseOptionalFinite(inp.x1?.value) ?? -160;
      const y1 = parseOptionalFinite(inp.y1?.value) ?? 0;
      const x2 = parseOptionalFinite(inp.x2?.value) ?? 160;
      const y2 = parseOptionalFinite(inp.y2?.value) ?? 0;
      const sw = parseOptionalFinite(inp.strokeWidth?.value);
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
        throw new Error(this.t('content.errInvalidCoord', { field: 'x1/y1/x2/y2' }));
      }
      spec.x1 = x1;
      spec.y1 = y1;
      spec.x2 = x2;
      spec.y2 = y2;
      const stroke = nfc(inp.stroke?.value).trim();
      if (stroke) {
        if (!isValidCssColor(stroke)) throw new Error(this.t('content.errColorInvalid'));
        spec.stroke = stroke;
      }
      if (sw !== undefined) {
        if (!Number.isFinite(sw) || sw < 0) throw new Error(this.t('content.errNonNegNum', { field: this.t('content.fieldStrokeWidth') }));
        spec.strokeWidth = sw;
      }
      if (kind === 'arrow') {
        const lbl = nfc(inp.label?.value).trim();
        if (lbl) spec.label = lbl;
      }
    } else if (kind === 'image') {
      let src;
      try {
        src = validateSafeLocalMediaSrc(nfc(inp.src?.value).trim(), { requireImageExt: true });
      } catch {
        throw new Error(this.t('content.errSrcInvalid'));
      }
      spec.src = src;
      const w = parseOptionalFinite(inp.width?.value);
      const h = parseOptionalFinite(inp.height?.value);
      if (w !== undefined) {
        if (!Number.isFinite(w) || w <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldWidth') }));
        spec.width = w;
      }
      if (h !== undefined) {
        if (!Number.isFinite(h) || h <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldHeight') }));
        spec.height = h;
      }
    } else if (kind === 'svg') {
      if (this._addSvgMode === 'inline') {
        const rawXml = nfc(inp.svgXml?.value ?? '').trim();
        if (!rawXml) throw new Error(this.t('content.errSvgEmpty'));
        try {
          spec.svgXml = sanitizeSvgXml(rawXml, { maxBytes: MAX_SVG_XML_BYTES });
        } catch (err) {
          throw new Error(this.t('content.errSvgInvalid', { error: nfc(err?.message || 'invalid') }));
        }
      } else {
        let src;
        try {
          src = validateSafeLocalMediaSrc(nfc(inp.src?.value).trim(), { requireSvgExt: true });
        } catch {
          throw new Error(this.t('content.errSrcInvalid'));
        }
        spec.src = src;
      }
      const fw = parseOptionalFinite(inp.fitWidth?.value);
      if (fw !== undefined) {
        if (!Number.isFinite(fw) || fw <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldWidth') }));
        spec.fitWidth = fw;
      }
    } else if (kind === 'character') {
      spec.pose = nfc(inp.pose?.value || 'idle').trim();
      spec.expression = nfc(inp.expression?.value || 'neutral').trim();
      const fps = Number(inp.characterFps?.value ?? 60);
      if (VALID_CHARACTER_FPS.includes(fps)) spec.characterFps = fps;
      const sc = parseOptionalFinite(inp.scale?.value);
      if (sc !== undefined) {
        if (!Number.isFinite(sc) || sc <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldScale') }));
        spec.scale = sc;
      }
    }

    return spec;
  }

  async _handleAddSubmit() {
    this._setAddError('');
    let spec;
    let nextSidecar;
    try {
      spec = this._buildAddedNodeSpec();
      const cur = normalizeSidecar(this.getSceneContext().contentSidecar);
      nextSidecar = validateContentSidecar({
        ...cur,
        addedNodes: [...cur.addedNodes, spec],
      });
    } catch (err) {
      this._setAddError(err?.message || this.t('content.errInvalidNode'));
      return;
    }

    this._addSubmitting = true;
    this._addSubmitBtn.disabled = true;
    this._addSubmitBtn.textContent = this.t('content.saving');
    if (this._addCloseBtn) this._addCloseBtn.disabled = true;
    if (this._addCancelBtn) this._addCancelBtn.disabled = true;
    for (const btn of this._addKindBtns.values()) btn.disabled = true;
    try {
      const label = this.t('content.historyAdd', { kind: this.t(`content.kind.${spec.kind}`), id: spec.id });
      const res = await this.onCommitContent(nextSidecar, { label, selectNodeId: spec.id });
      if (res?.stale || !this._addOpen) return;
      this.closeAddModal({ restoreFocus: false, force: true });
      this._selectedNodeId = spec.id;
      this._draftDirty = false;
      this.refresh({ force: true, resetDirty: true });
      this.onStatus(this.t('content.statusAdded', { kind: this.t(`content.kind.${spec.kind}`), id: spec.id }));
    } catch (err) {
      this._setAddError(this.t('content.errSaveFailed', { error: nfc(err?.message || 'error') }));
    } finally {
      this._addSubmitting = false;
      this._addSubmitBtn.disabled = false;
      this._addSubmitBtn.textContent = this.t('content.createBtn');
      if (this._addCloseBtn) this._addCloseBtn.disabled = false;
      if (this._addCancelBtn) this._addCancelBtn.disabled = false;
      for (const btn of this._addKindBtns.values()) btn.disabled = false;
    }
  }

  setSelectedNode(nodeId) {
    const nextId = nodeId ? nfc(nodeId).trim() : null;
    if (nextId === this._selectedNodeId) return;
    this._selectedNodeId = nextId;
    this._isComposing = false;
    this._draftDirty = false;
    this._sfxDirty = false;
    this._sfxDraftNodeId = null;
    this._ssePendingNotice = false;
    this._lastRenderSig = '';
    this.refresh({ force: true, resetDirty: true });
  }

  refresh({ force = false, reason = 'sync', resetDirty = false } = {}) {
    if (!this.sectionEl) return;
    if (resetDirty) {
      this._draftDirty = false;
      this._sfxDirty = false;
      this._sfxDraftNodeId = null;
      this._ssePendingNotice = false;
    }
    const ctx = this.getSceneContext();
    const sidecar = normalizeSidecar(ctx.contentSidecar);
    const stage = ctx.stage ?? null;
    const activeId = this._selectedNodeId || (ctx.selectedNodeId ? nfc(ctx.selectedNodeId).trim() : null);

    // Protect active saving/typing/IME/unsaved drafts (including SFX draft inputs for active node) from SSE sidecar-updated clobbering
    const hasFocusedInput = isFormTargetInside(document.activeElement, this.sectionEl);
    const hasSfxDraftForActive = this._sfxDirty && this._sfxDraftNodeId === activeId;
    if (reason === 'sse' && !force && (this._inspectorSaving || this._draftDirty || hasSfxDraftForActive || this._isComposing || hasFocusedInput)) {
      this._ssePendingNotice = true;
      this._renderSseNotice();
      this._renderDeletedList(sidecar);
      return;
    }
    this._ssePendingNotice = false;
    this._renderSseNotice();

    const node = activeId ? findNodeOnStage(stage, activeId) : null;
    const addedSpec = activeId
      ? sidecar.addedNodes.find((n) => nfc(n?.id).trim() === activeId) ?? null
      : null;
    const override = activeId && Object.hasOwn(sidecar.nodeOverrides, activeId)
      ? sidecar.nodeOverrides[activeId]
      : null;

    const editability = node ? analyzeNodeEditability(node, sidecar) : null;
    const wf = this.getAssetsCatalog()?.workspaceFiles ?? {};
    const sig = JSON.stringify({
      activeId,
      hasNode: Boolean(node),
      tier: editability?.tier ?? null,
      addedSpec,
      override,
      deletedCount: sidecar.deletedNodeIds.length,
      sfx: sidecar.sfxCues.filter((c) => c?.targetNodeId === activeId),
      assetsCount: wf.icons?.length ?? 0,
      archivalCount: wf.archival?.length ?? 0,
      sceneFilesCount: wf.sceneFiles?.length ?? 0,
    });

    this._renderDeletedList(sidecar);
    if (!force && sig === this._lastRenderSig) return;
    const prevNodeId = this._lastRenderedNodeId ?? null;
    const sameNode = prevNodeId !== null && prevNodeId === activeId;
    const shouldPreserveDraft = !resetDirty && sameNode && this._draftDirty && Boolean(this._inspBodyEl);
    const shouldPreserveSfx = !resetDirty && this._sfxDirty && this._sfxDraftNodeId === activeId && Boolean(this._inspBodyEl);
    const preSnap = (shouldPreserveDraft || shouldPreserveSfx)
      ? this._snapshotFormValues(this._inspBodyEl)
      : null;
    this._lastRenderSig = sig;
    this._renderInspectorBody({ activeId, node, addedSpec, override, sidecar, editability, ctx });
    this._lastRenderedNodeId = activeId;
    if (preSnap && this._inspBodyEl) {
      const toRestore = new Map();
      for (const [id, entry] of preSnap.entries()) {
        if (shouldPreserveDraft && !id.startsWith('content-sfx-')) {
          toRestore.set(id, entry);
        } else if (shouldPreserveSfx && id.startsWith('content-sfx-')) {
          toRestore.set(id, entry);
        }
      }
      if (toRestore.size > 0) {
        this._restoreFormValues(this._inspBodyEl, toRestore);
        if (shouldPreserveDraft) {
          this._draftDirty = true;
          const dirtyBadge = this._inspBodyEl.querySelector('#content-dirty-badge');
          if (dirtyBadge) dirtyBadge.hidden = false;
        }
        if (shouldPreserveSfx) {
          const pSel = this._inspBodyEl.querySelector('#content-sfx-preset-select');
          const audBtn = this._inspBodyEl.querySelector('#content-sfx-audition-btn');
          if (pSel && audBtn) {
            audBtn.setAttribute('aria-label', this.t('content.sfxAuditionAria', { preset: pSel.value }));
          }
        }
      }
    }
  }

  _renderSseNotice() {
    if (!this._inspNoticeEl) return;
    if (this._ssePendingNotice) {
      this._inspNoticeEl.textContent = this.t('content.sseDraftNotice');
      this._inspNoticeEl.hidden = false;
    } else {
      this._inspNoticeEl.textContent = '';
      this._inspNoticeEl.hidden = true;
    }
  }

  _renderDeletedList(sidecar) {
    if (!this._inspDeletedWrap) return;
    this._inspDeletedWrap.textContent = '';
    const ids = sidecar.deletedNodeIds ?? [];
    if (ids.length === 0) {
      this._inspDeletedWrap.hidden = true;
      return;
    }
    this._inspDeletedWrap.hidden = false;
    const heading = makeEl('div', 'fm-content-subhead');
    heading.textContent = this.t('content.deletedHeading', { count: ids.length });
    this._inspDeletedWrap.appendChild(heading);

    for (const delId of ids) {
      const row = makeEl('div', 'fm-content-deleted-row');
      const name = makeEl('span', 'fm-content-deleted-id');
      name.textContent = nfc(delId);
      const restoreBtn = makeEl('button', 'fm-btn fm-btn-xs', {
        type: 'button',
        'data-restore-node-id': nfc(delId),
        'aria-label': this.t('content.restoreAria', { id: nfc(delId) }),
      });
      restoreBtn.textContent = this.t('content.restoreBtn');
      restoreBtn.addEventListener('click', () => this._handleRestoreNode(delId));
      row.appendChild(name);
      row.appendChild(restoreBtn);
      this._inspDeletedWrap.appendChild(row);
    }
  }

  _renderInspectorBody({ activeId, node, addedSpec, override, sidecar, editability, ctx }) {
    const body = this._inspBodyEl;
    body.textContent = '';

    if (!activeId || !node) {
      this._inspBadgeEl.hidden = true;
      this._inspBadgeEl.textContent = '';
      this._inspBadgeEl.dataset.tier = '';
      const hint = makeEl('div', 'fm-content-hint');
      hint.textContent = this.t('content.selectHint');
      body.appendChild(hint);
      return;
    }

    const tier = editability.tier;
    const blockedSet = new Set(editability.blockedFields || []);
    const isBlocked = (f) => blockedSet.has('*') || blockedSet.has(f);
    const kind = detectNodeKind(node, addedSpec);

    this._inspBadgeEl.hidden = false;
    this._inspBadgeEl.dataset.tier = tier;
    this._inspBadgeEl.textContent = this.t(`content.tier.${tier}`);

    // Header row: selected node ID + kind + unsaved badge
    const nodeMeta = makeEl('div', 'fm-content-node-meta');
    const idChip = makeEl('code', 'fm-content-node-id');
    idChip.textContent = `${activeId} · ${this.t(`content.kind.${kind}`)}`;
    nodeMeta.appendChild(idChip);
    const dirtyBadge = makeEl('span', 'fm-content-dirty-badge', { id: 'content-dirty-badge', hidden: !this._draftDirty });
    dirtyBadge.textContent = this.t('content.draftUnsavedBadge');
    nodeMeta.appendChild(dirtyBadge);
    body.appendChild(nodeMeta);

    const markDirty = () => {
      this._draftDirty = true;
      dirtyBadge.hidden = false;
    };

    // Imperative-guarded amber warning banner
    if (tier === 'imperative-guarded') {
      const banner = makeEl('div', 'fm-content-guarded-banner', {
        id: 'content-guarded-banner',
        role: 'alert',
      });
      const bTitle = makeEl('div', 'fm-content-guarded-title');
      bTitle.textContent = this.t('content.guardedTitle');
      const bBody = makeEl('div', 'fm-content-guarded-body');
      bBody.textContent = this.t('content.guardedBody', {
        fields: (editability.blockedFields || []).join(', '),
      });
      const coopBtn = makeEl('button', 'fm-btn fm-btn-xs fm-btn-accent', {
        id: 'content-open-coop-btn',
        type: 'button',
      });
      coopBtn.textContent = this.t('content.openCoopBtn');
      coopBtn.addEventListener('click', () => {
        this.onOpenCollabTab({ nodeId: activeId, reason: 'imperative-guarded' });
      });
      banner.appendChild(bTitle);
      banner.appendChild(bBody);
      banner.appendChild(coopBtn);
      body.appendChild(banner);
    }

    const controls = {};
    const makeLabel = (txt, forId) => {
      const lbl = makeEl('label', 'fm-content-label', forId ? { for: forId } : {});
      lbl.textContent = txt;
      return lbl;
    };

    // Text editor
    if (typeof node.text === 'string') {
      const wrap = makeEl('div', 'fm-content-field');
      wrap.appendChild(makeLabel(this.t('content.fieldText'), 'content-field-text'));
      const ta = makeEl('textarea', 'fm-content-input fm-content-textarea', {
        id: 'content-field-text',
        rows: '2',
        disabled: isBlocked('text'),
      });
      ta.value = nfc(override?.text ?? addedSpec?.text ?? node.text ?? '');
      ta.addEventListener('input', markDirty);
      wrap.appendChild(ta);
      body.appendChild(wrap);
      controls.text = ta;
    }

    // LaTeX editor + live safe KaTeX preview
    let inspLatexErrEl = null;
    if (typeof node.latex === 'string') {
      const wrap = makeEl('div', 'fm-content-field');
      wrap.appendChild(makeLabel(this.t('content.fieldLatex'), 'content-field-latex'));
      const ta = makeEl('textarea', 'fm-content-input fm-content-textarea fm-content-mono', {
        id: 'content-field-latex',
        rows: '2',
        disabled: isBlocked('latex'),
        spellcheck: 'false',
      });
      ta.value = nfc(override?.latex ?? addedSpec?.latex ?? node.latex ?? '');

      const previewEl = makeEl('div', 'fm-content-latex-preview', { id: 'content-latex-preview' });
      inspLatexErrEl = makeEl('div', 'fm-modal-error', {
        id: 'content-latex-error',
        role: 'alert',
        hidden: true,
      });

      const refreshPreview = () => validateAndRenderLatexPreview(ta.value, previewEl, inspLatexErrEl, this.t);
      ta.addEventListener('input', () => {
        markDirty();
        refreshPreview();
      });
      refreshPreview();

      wrap.appendChild(ta);
      wrap.appendChild(previewEl);
      wrap.appendChild(inspLatexErrEl);
      body.appendChild(wrap);
      controls.latex = ta;
    }

    // Font size for text / math
    if ((kind === 'text' && typeof node.text === 'string') || (kind === 'math' && typeof node.latex === 'string')) {
      const row = makeEl('div', 'fm-content-two-col');
      const fsWrap = makeEl('div', 'fm-content-field');
      fsWrap.appendChild(makeLabel(this.t('content.fieldFontSize'), 'content-field-fontsize'));
      const fsInput = makeEl('input', 'fm-content-input', {
        id: 'content-field-fontsize',
        type: 'number',
        min: '1',
        max: '1000',
        step: '2',
        disabled: isBlocked('fontSize') || isBlocked('text') || isBlocked('latex'),
      });
      const curFs = override?.fontSize ?? addedSpec?.fontSize ?? node.fontSize ?? 36;
      fsInput.value = String(curFs);
      fsInput.addEventListener('input', markDirty);
      fsWrap.appendChild(fsInput);
      row.appendChild(fsWrap);
      body.appendChild(row);
      controls.fontSize = fsInput;
    }

    // Color / Fill / Stroke controls
    const colorKey = isEditableColorField(node, addedSpec);
    if (colorKey === 'color' || colorKey === 'fill') {
      const curColor = override?.[colorKey] ?? addedSpec?.[colorKey] ?? (typeof node[colorKey] === 'string' ? node[colorKey] : '') ?? '';
      const colorCtrl = this._createColorControl(
        'content-field-color',
        this.t(colorKey === 'fill' ? 'content.fieldFill' : 'content.fieldColor'),
        curColor || (colorKey === 'fill' ? 'transparent' : PALETTE.inkPure),
        {
          allowTransparent: colorKey === 'fill',
          disabled: isBlocked(colorKey),
          onChange: markDirty,
        },
      );
      body.appendChild(colorCtrl.wrap);
      controls[colorKey] = colorCtrl.input;
    }

    if (kind !== 'text' && kind !== 'math' && kind !== 'image' && kind !== 'svg') {
      const strokeCur = override?.stroke ?? addedSpec?.stroke ?? (typeof node.stroke === 'string' ? node.stroke : '');
      const strokeCtrl = this._createColorControl(
        'content-field-stroke',
        this.t('content.fieldStroke'),
        strokeCur || PALETTE.inkPure,
        {
          allowTransparent: true,
          disabled: isBlocked('stroke'),
          onChange: markDirty,
        },
      );
      body.appendChild(strokeCtrl.wrap);
      controls.stroke = strokeCtrl.input;

      const swWrap = makeEl('div', 'fm-content-field');
      swWrap.appendChild(makeLabel(this.t('content.fieldStrokeWidth'), 'content-field-strokewidth'));
      const swInput = makeEl('input', 'fm-content-input', {
        id: 'content-field-strokewidth',
        type: 'number',
        min: '0',
        step: '0.5',
        disabled: isBlocked('strokeWidth'),
      });
      const curSw = override?.strokeWidth ?? addedSpec?.strokeWidth ?? node.strokeWidth ?? '';
      swInput.value = curSw === '' || curSw === undefined ? '' : String(curSw);
      swInput.addEventListener('input', markDirty);
      swWrap.appendChild(swInput);
      body.appendChild(swWrap);
      controls.strokeWidth = swInput;
    }

    // Character controls
    if (kind === 'character') {
      const assets = extractAssetLists(this.getAssetsCatalog());
      const charGrid = makeEl('div', 'fm-content-two-col');

      const poseWrap = makeEl('div', 'fm-content-field');
      poseWrap.appendChild(makeLabel(this.t('content.fieldPose'), 'content-field-pose'));
      const poseSel = makeEl('select', 'fm-content-input', {
        id: 'content-field-pose',
        disabled: isBlocked('pose'),
      });
      for (const pose of assets.poses) {
        const opt = makeEl('option', '', { value: pose });
        opt.textContent = pose;
        poseSel.appendChild(opt);
      }
      const curPose = typeof (override?.pose ?? addedSpec?.pose) === 'string'
        ? (override?.pose ?? addedSpec?.pose)
        : (typeof node.pose === 'string' ? node.pose : 'idle');
      if (assets.poses.includes(curPose)) poseSel.value = curPose;
      poseSel.addEventListener('change', markDirty);
      poseWrap.appendChild(poseSel);
      charGrid.appendChild(poseWrap);
      controls.pose = poseSel;

      const exprWrap = makeEl('div', 'fm-content-field');
      exprWrap.appendChild(makeLabel(this.t('content.fieldExpression'), 'content-field-expression'));
      const exprSel = makeEl('select', 'fm-content-input', {
        id: 'content-field-expression',
        disabled: isBlocked('expression'),
      });
      for (const expr of CHARACTER_EXPRESSIONS) {
        const opt = makeEl('option', '', { value: expr });
        opt.textContent = expr;
        exprSel.appendChild(opt);
      }
      const curExpr = override?.expression ?? addedSpec?.expression ?? node.expression ?? 'neutral';
      if (CHARACTER_EXPRESSIONS.includes(curExpr)) exprSel.value = curExpr;
      exprSel.addEventListener('change', markDirty);
      exprWrap.appendChild(exprSel);
      charGrid.appendChild(exprWrap);
      controls.expression = exprSel;
      body.appendChild(charGrid);

      const fpsWrap = makeEl('div', 'fm-content-field');
      fpsWrap.appendChild(makeLabel(this.t('content.fieldCharFps'), 'content-field-charfps'));
      const fpsSel = makeEl('select', 'fm-content-input', {
        id: 'content-field-charfps',
        disabled: isBlocked('characterFps'),
      });
      for (const fps of VALID_CHARACTER_FPS) {
        const opt = makeEl('option', '', { value: String(fps) });
        opt.textContent = `${fps} fps`;
        fpsSel.appendChild(opt);
      }
      const curFps = Number(override?.characterFps ?? addedSpec?.characterFps ?? node.characterFps ?? 60);
      if (VALID_CHARACTER_FPS.includes(curFps)) fpsSel.value = String(curFps);
      fpsSel.addEventListener('change', markDirty);
      fpsWrap.appendChild(fpsSel);
      body.appendChild(fpsWrap);
      controls.characterFps = fpsSel;
    }

    // Opacity slider & Visible checkbox (always editable even on imperative-guarded!)
    const opWrap = makeEl('div', 'fm-content-field');
    const opHeader = makeEl('div', 'fm-content-inline-between');
    opHeader.appendChild(makeLabel(this.t('content.fieldOpacity'), 'content-field-opacity'));
    const curOp = override?.opacity ?? addedSpec?.opacity ?? (Number.isFinite(node.opacity) ? node.opacity : 1);
    const opVal = makeEl('span', 'fm-content-readout', { id: 'content-opacity-value' });
    opVal.textContent = String(round3(curOp));
    opHeader.appendChild(opVal);
    const opSlider = makeEl('input', 'fm-content-range', {
      id: 'content-field-opacity',
      type: 'range',
      min: '0',
      max: '1',
      step: '0.05',
      value: String(Math.max(0, Math.min(1, curOp))),
      disabled: isBlocked('opacity'),
    });
    opSlider.addEventListener('input', () => {
      opVal.textContent = String(round3(Number(opSlider.value)));
      markDirty();
    });
    opWrap.appendChild(opHeader);
    opWrap.appendChild(opSlider);
    body.appendChild(opWrap);
    controls.opacity = opSlider;

    const visLabel = makeEl('label', 'fm-content-check-row', { for: 'content-field-visible' });
    const visInput = makeEl('input', '', {
      id: 'content-field-visible',
      type: 'checkbox',
      disabled: isBlocked('visible'),
    });
    const curVis = override?.visible ?? addedSpec?.visible ?? (node.visible !== false);
    visInput.checked = Boolean(curVis);
    visInput.addEventListener('change', markDirty);
    const visText = makeEl('span');
    visText.textContent = this.t('content.fieldVisible');
    visLabel.appendChild(visInput);
    visLabel.appendChild(visText);
    body.appendChild(visLabel);
    controls.visible = visInput;

    // Timing controls
    const timingHead = makeEl('div', 'fm-content-subhead');
    timingHead.textContent = this.t('content.timingHeading');
    body.appendChild(timingHead);

    const tGrid = makeEl('div', 'fm-content-two-col');
    const mkTimeInput = (key, labelKey, val) => {
      const f = makeEl('div', 'fm-content-field');
      f.appendChild(makeLabel(this.t(labelKey), `content-field-${key}`));
      const inp = makeEl('input', 'fm-content-input', {
        id: `content-field-${key}`,
        type: 'number',
        min: '0',
        step: '0.1',
        disabled: isBlocked(key),
      });
      inp.value = val !== undefined && val !== null ? String(val) : '';
      inp.addEventListener('input', markDirty);
      f.appendChild(inp);
      controls[key] = inp;
      return f;
    };
    const mergedEnter = override?.enterAt ?? addedSpec?.enterAt;
    const mergedEnterDur = override?.enterDuration ?? addedSpec?.enterDuration;
    const mergedExit = override?.exitAt ?? addedSpec?.exitAt;
    const mergedExitDur = override?.exitDuration ?? addedSpec?.exitDuration;
    tGrid.appendChild(mkTimeInput('enterAt', 'content.fieldEnterAt', mergedEnter));
    tGrid.appendChild(mkTimeInput('enterDuration', 'content.fieldEnterDur', mergedEnterDur));
    tGrid.appendChild(mkTimeInput('exitAt', 'content.fieldExitAt', mergedExit));
    tGrid.appendChild(mkTimeInput('exitDuration', 'content.fieldExitDur', mergedExitDur));
    body.appendChild(tGrid);

    const easeWrap = makeEl('div', 'fm-content-field');
    easeWrap.appendChild(makeLabel(this.t('content.fieldEase'), 'content-field-ease'));
    const easeSel = makeEl('select', 'fm-content-input', {
      id: 'content-field-ease',
      disabled: isBlocked('ease'),
    });
    const easeBlank = makeEl('option', '', { value: '' });
    easeBlank.textContent = this.t('content.easeDefault');
    easeSel.appendChild(easeBlank);
    for (const easeName of REAL_EASING_NAMES) {
      const opt = makeEl('option', '', { value: easeName });
      opt.textContent = easeName;
      easeSel.appendChild(opt);
    }
    const curEase = override?.ease ?? addedSpec?.ease ?? '';
    if (typeof curEase === 'string' && REAL_EASING_SET.has(curEase)) {
      easeSel.value = curEase;
    }
    easeSel.addEventListener('change', markDirty);
    easeWrap.appendChild(easeSel);
    body.appendChild(easeWrap);
    controls.ease = easeSel;

    const formErrEl = makeEl('div', 'fm-modal-error', {
      id: 'content-inspector-error',
      role: 'alert',
      hidden: true,
    });
    body.appendChild(formErrEl);

    // Apply & Delete/Hide action row
    const actionsRow = makeEl('div', 'fm-content-actions');
    const applyBtn = makeEl('button', 'fm-btn fm-btn-primary fm-btn-xs', {
      id: 'content-apply-btn',
      type: 'button',
    });
    applyBtn.textContent = this.t('content.applyBtn');
    applyBtn.addEventListener('click', () => {
      this._handleApplyInspector({
        activeId,
        tier,
        blockedSet,
        controls,
        formErrEl,
        latexErrEl: inspLatexErrEl,
        applyBtn,
      });
    });

    const delBtn = makeEl('button', 'fm-btn fm-btn-danger fm-btn-xs', {
      id: 'content-delete-node-btn',
      type: 'button',
    });
    delBtn.textContent = tier === 'studio-added' ? this.t('content.deleteBtn') : this.t('content.hideBtn');
    delBtn.addEventListener('click', () => this._handleDeleteOrHideNode(activeId, tier));

    actionsRow.appendChild(applyBtn);
    actionsRow.appendChild(delBtn);
    body.appendChild(actionsRow);

    // Foley SFX Cue Editor
    const sfxWrap = makeEl('div', 'fm-content-sfx-section', { id: 'content-sfx-section' });
    const nodeCues = sidecar.sfxCues.filter((c) => nfc(c?.targetNodeId).trim() === activeId);
    const sfxHead = makeEl('div', 'fm-content-subhead');
    sfxHead.textContent = this.t('content.sfxHeading', { count: nodeCues.length });
    sfxWrap.appendChild(sfxHead);

    if (nodeCues.length === 0) {
      const empty = makeEl('div', 'fm-content-hint');
      empty.textContent = this.t('content.sfxEmpty');
      sfxWrap.appendChild(empty);
    } else {
      const list = makeEl('div', 'fm-content-sfx-list');
      for (const cue of nodeCues) {
        const row = makeEl('div', 'fm-content-sfx-row');
        const meta = makeEl('span', 'fm-content-sfx-meta');
        const cueTime = cue.timeSec !== undefined ? round3(cue.timeSec) : round3((cue.frame ?? 0) / (ctx.fps || 60));
        meta.textContent = `${cue.preset} · ${cueTime}s · v:${round3(cue.volume ?? 0.75)} · p:${round3(cue.pan ?? 0)}`;
        const audBtn = makeEl('button', 'fm-btn fm-btn-xs', {
          type: 'button',
          'aria-label': this.t('content.sfxAuditionAria', { preset: cue.preset }),
        });
        audBtn.textContent = this.t('content.sfxAudition');
        audBtn.addEventListener('click', () => {
          this.onAuditionFoley(cue.preset, audBtn, {
            volume: cue.volume ?? 0.75,
            pan: cue.pan ?? 0,
            pitch: cue.pitch ?? 1,
            seed: 42,
            labelKey: 'content.sfxAudition',
          });
        });
        const rmBtn = makeEl('button', 'fm-btn fm-btn-xs fm-btn-danger', {
          type: 'button',
          'data-remove-sfx-id': cue.id,
        });
        rmBtn.textContent = this.t('content.sfxRemoveBtn');
        rmBtn.addEventListener('click', () => this._handleRemoveSfx(activeId, cue));
        row.appendChild(meta);
        row.appendChild(audBtn);
        row.appendChild(rmBtn);
        list.appendChild(row);
      }
      sfxWrap.appendChild(list);
    }

    // Add SFX form
    const sfxForm = makeEl('div', 'fm-content-sfx-form');
    const presetSel = makeEl('select', 'fm-content-input', {
      id: 'content-sfx-preset-select',
      'aria-label': this.t('content.sfxPreset'),
    });
    for (const preset of FOLEY_PRESETS) {
      const opt = makeEl('option', '', { value: preset });
      opt.textContent = preset;
      presetSel.appendChild(opt);
    }

    const sfxNums = makeEl('div', 'fm-content-three-col');
    const curTimeSec = round3(
      mergedEnter !== undefined && mergedEnter !== null
        ? mergedEnter
        : ((ctx.currentFrame ?? 0) / (ctx.fps > 0 ? ctx.fps : 60)),
    );
    const tInput = makeEl('input', 'fm-content-input', {
      id: 'content-sfx-time-input',
      type: 'number',
      min: '0',
      step: '0.05',
      value: String(curTimeSec),
      'aria-label': this.t('content.sfxTimeSec'),
    });
    const vInput = makeEl('input', 'fm-content-input', {
      id: 'content-sfx-volume-input',
      type: 'number',
      min: '0',
      max: '1',
      step: '0.05',
      value: '0.75',
      'aria-label': this.t('content.sfxVolume'),
    });
    const pInput = makeEl('input', 'fm-content-input', {
      id: 'content-sfx-pan-input',
      type: 'number',
      min: '-1',
      max: '1',
      step: '0.1',
      value: '0',
      'aria-label': this.t('content.sfxPan'),
    });
    const mkMini = (lblKey, input) => {
      const w = makeEl('label', 'fm-content-mini-field');
      const s = makeEl('span', 'fm-content-label');
      s.textContent = this.t(lblKey);
      w.appendChild(s);
      w.appendChild(input);
      return w;
    };
    sfxNums.appendChild(mkMini('content.sfxTimeSec', tInput));
    sfxNums.appendChild(mkMini('content.sfxVolume', vInput));
    sfxNums.appendChild(mkMini('content.sfxPan', pInput));

    const sfxBtns = makeEl('div', 'fm-content-actions');
    const auditionNewBtn = makeEl('button', 'fm-btn fm-btn-xs', {
      id: 'content-sfx-audition-btn',
      type: 'button',
      'aria-label': this.t('content.sfxAuditionAria', { preset: presetSel.value }),
    });
    auditionNewBtn.textContent = this.t('content.sfxAudition');
    const markSfxDirty = () => {
      this._sfxDirty = true;
      this._sfxDraftNodeId = activeId;
    };
    presetSel.addEventListener('change', () => {
      markSfxDirty();
      auditionNewBtn.setAttribute('aria-label', this.t('content.sfxAuditionAria', { preset: presetSel.value }));
    });
    for (const sfxInput of [tInput, vInput, pInput]) {
      sfxInput.addEventListener('input', markSfxDirty);
      sfxInput.addEventListener('change', markSfxDirty);
    }
    auditionNewBtn.addEventListener('click', () => {
      const vol = parseOptionalFinite(vInput.value);
      const pan = parseOptionalFinite(pInput.value);
      this.onAuditionFoley(presetSel.value, auditionNewBtn, {
        volume: Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 0.75,
        pan: Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0,
        seed: 42,
        labelKey: 'content.sfxAudition',
      });
    });

    const addSfxBtn = makeEl('button', 'fm-btn fm-btn-xs fm-btn-accent', {
      id: 'content-sfx-add-btn',
      type: 'button',
    });
    addSfxBtn.textContent = this.t('content.sfxAddBtn');
    addSfxBtn.addEventListener('click', () => {
      this._handleAddSfx(activeId, {
        preset: presetSel.value,
        timeRaw: tInput.value,
        volumeRaw: vInput.value,
        panRaw: pInput.value,
        formErrEl,
      });
    });

    sfxBtns.appendChild(auditionNewBtn);
    sfxBtns.appendChild(addSfxBtn);
    sfxForm.appendChild(presetSel);
    sfxForm.appendChild(sfxNums);
    sfxForm.appendChild(sfxBtns);
    sfxWrap.appendChild(sfxForm);
    body.appendChild(sfxWrap);
  }

  _setInspectorBusy(busy) {
    const nextBusy = Boolean(busy);
    this._inspectorSaving = nextBusy;
    if (!this.sectionEl) return;
    const selector = [
      '#content-apply-btn',
      '#content-delete-node-btn',
      '#content-sfx-add-btn',
      '[data-remove-sfx-id]',
      '[data-restore-node-id]',
      'input[id^="content-field-"]',
      'textarea[id^="content-field-"]',
      'select[id^="content-field-"]',
      'input[id^="content-sfx-"]',
      'select[id^="content-sfx-"]',
      'textarea[id^="content-sfx-"]',
    ].join(', ');
    if (nextBusy) {
      if (!this._busyDisabledState) {
        const saved = new Map();
        for (const el of this.sectionEl.querySelectorAll(selector)) {
          saved.set(el, Boolean(el.disabled));
          el.disabled = true;
        }
        this._busyDisabledState = saved;
      }
    } else {
      const saved = this._busyDisabledState;
      this._busyDisabledState = null;
      if (saved) {
        for (const [el, wasDisabled] of saved.entries()) {
          el.disabled = wasDisabled;
        }
      } else {
        for (const el of this.sectionEl.querySelectorAll(
          '#content-apply-btn, #content-delete-node-btn, #content-sfx-add-btn, [data-remove-sfx-id], [data-restore-node-id]',
        )) {
          el.disabled = false;
        }
      }
    }
  }

  async _handleApplyInspector({ activeId, tier, blockedSet, controls, formErrEl, latexErrEl, applyBtn }) {
    if (this._inspectorSaving) return;
    formErrEl.hidden = true;
    formErrEl.textContent = '';

    if (this.isNodeLocked(activeId)) {
      const msg = this.t('w12.obj.nodeLockedWarning');
      formErrEl.textContent = msg;
      formErrEl.hidden = false;
      this.onStatus(msg, true);
      return;
    }

    const isBlocked = (f) => blockedSet.has('*') || blockedSet.has(f);
    const cur = normalizeSidecar(this.getSceneContext().contentSidecar);
    const patch = {};
    const clearedKeys = [];

    try {
      if (controls.text && !isBlocked('text')) {
        patch.text = nfc(controls.text.value);
      }
      if (controls.latex && !isBlocked('latex')) {
        const chk = validateAndRenderLatexPreview(controls.latex.value, null, latexErrEl, this.t);
        if (!chk.ok) throw new Error(chk.error);
        patch.latex = nfc(controls.latex.value);
      }
      if (controls.fontSize && !isBlocked('fontSize') && !isBlocked('text') && !isBlocked('latex')) {
        const fs = parseOptionalFinite(controls.fontSize.value);
        if (fs !== undefined) {
          if (!Number.isFinite(fs) || fs <= 0) throw new Error(this.t('content.errPositiveNum', { field: this.t('content.fieldFontSize') }));
          patch.fontSize = fs;
        }
      }
      if (controls.color && !isBlocked('color')) {
        const c = nfc(controls.color.value).trim();
        if (c) {
          if (!isValidCssColor(c)) throw new Error(this.t('content.errColorInvalid'));
          patch.color = c;
        }
      }
      if (controls.fill && !isBlocked('fill')) {
        const f = nfc(controls.fill.value).trim();
        if (f) {
          if (!isValidCssColor(f)) throw new Error(this.t('content.errColorInvalid'));
          patch.fill = f;
        }
      }
      if (controls.stroke && !isBlocked('stroke')) {
        const s = nfc(controls.stroke.value).trim();
        if (s) {
          if (!isValidCssColor(s)) throw new Error(this.t('content.errColorInvalid'));
          patch.stroke = s;
        }
      }
      if (controls.strokeWidth && !isBlocked('strokeWidth')) {
        const rawSw = String(controls.strokeWidth.value ?? '').trim();
        if (!rawSw) {
          clearedKeys.push('strokeWidth');
        } else {
          const sw = Number(rawSw);
          if (!Number.isFinite(sw) || sw < 0) throw new Error(this.t('content.errNonNegNum', { field: this.t('content.fieldStrokeWidth') }));
          patch.strokeWidth = sw;
        }
      }
      if (controls.pose && !isBlocked('pose')) {
        patch.pose = nfc(controls.pose.value).trim();
      }
      if (controls.expression && !isBlocked('expression')) {
        patch.expression = nfc(controls.expression.value).trim();
      }
      if (controls.characterFps && !isBlocked('characterFps')) {
        const fps = Number(controls.characterFps.value);
        if (VALID_CHARACTER_FPS.includes(fps)) patch.characterFps = fps;
      }
      if (controls.opacity && !isBlocked('opacity')) {
        const op = parseOptionalFinite(controls.opacity.value);
        if (Number.isFinite(op)) patch.opacity = Math.max(0, Math.min(1, round3(op)));
      }
      if (controls.visible && !isBlocked('visible')) {
        patch.visible = Boolean(controls.visible.checked);
      }

      const timingKeys = ['enterAt', 'enterDuration', 'exitAt', 'exitDuration'];
      for (const tk of timingKeys) {
        if (!controls[tk] || isBlocked(tk)) continue;
        const raw = String(controls[tk].value ?? '').trim();
        if (!raw) {
          clearedKeys.push(tk);
        } else {
          const val = Number(raw);
          if (!Number.isFinite(val) || val < 0) throw new Error(this.t('content.errTimingInvalid'));
          patch[tk] = round3(val);
        }
      }
      if (controls.ease && !isBlocked('ease')) {
        const ez = nfc(controls.ease.value).trim();
        if (!ez) {
          clearedKeys.push('ease');
        } else if (REAL_EASING_SET.has(ez)) {
          patch.ease = ez;
        }
      }

      const existingOverride = Object.hasOwn(cur.nodeOverrides, activeId) ? cur.nodeOverrides[activeId] : null;
      const existingAddedIdx = cur.addedNodes.findIndex((n) => nfc(n?.id).trim() === activeId);
      const existingAdded = existingAddedIdx >= 0 ? cur.addedNodes[existingAddedIdx] : null;
      const clearedSet = new Set(clearedKeys);
      const mergedEnter = clearedSet.has('enterAt')
        ? undefined
        : (patch.enterAt !== undefined ? patch.enterAt : (existingOverride?.enterAt ?? existingAdded?.enterAt));
      const mergedExit = clearedSet.has('exitAt')
        ? undefined
        : (patch.exitAt !== undefined ? patch.exitAt : (existingOverride?.exitAt ?? existingAdded?.exitAt));
      if (mergedEnter !== undefined && mergedExit !== undefined && mergedExit < mergedEnter) {
        throw new Error(this.t('content.errExitBeforeEnter'));
      }

      const nextOverrides = { ...cur.nodeOverrides };
      const mergedOv = { ...(nextOverrides[activeId] || {}), ...patch };
      for (const ck of clearedKeys) {
        delete mergedOv[ck];
      }
      if (Object.keys(mergedOv).length > 0) {
        nextOverrides[activeId] = mergedOv;
      } else {
        delete nextOverrides[activeId];
      }

      let nextAddedNodes = cur.addedNodes;
      if (tier === 'studio-added' && existingAddedIdx >= 0 && clearedKeys.length > 0) {
        const updatedAdded = { ...cur.addedNodes[existingAddedIdx] };
        for (const ck of clearedKeys) {
          delete updatedAdded[ck];
        }
        nextAddedNodes = cur.addedNodes.slice();
        nextAddedNodes[existingAddedIdx] = updatedAdded;
      }

      const nextSidecar = validateContentSidecar({
        ...cur,
        addedNodes: nextAddedNodes,
        nodeOverrides: nextOverrides,
      });

      this._setInspectorBusy(true);
      applyBtn.textContent = this.t('content.saving');
      const res = await this.onCommitContent(nextSidecar, {
        label: this.t('content.historyEdit', { id: activeId }),
        selectNodeId: activeId,
      });
      if (res?.stale) return;
      this._draftDirty = false;
      this._ssePendingNotice = false;
      this._lastRenderSig = '';
      this.refresh({ force: true });
      this.onStatus(this.t('content.statusUpdated', { id: activeId }));
    } catch (err) {
      formErrEl.textContent = nfc(err?.message || this.t('content.errValidation'));
      formErrEl.hidden = false;
    } finally {
      this._setInspectorBusy(false);
      applyBtn.textContent = this.t('content.applyBtn');
    }
  }

  async _handleDeleteOrHideNode(nodeId, tier) {
    if (this._inspectorSaving) return;
    const id = nfc(nodeId).trim();
    if (!id) return;
    if (this.isNodeLocked(id)) {
      this.onStatus(this.t('w12.obj.nodeLockedWarning'), true);
      return;
    }
    const cur = normalizeSidecar(this.getSceneContext().contentSidecar);
    let nextSidecar;
    let label;
    let statusMsg;
    if (tier === 'studio-added') {
      const addedNodes = cur.addedNodes.filter((n) => nfc(n?.id).trim() !== id);
      const nodeOverrides = { ...cur.nodeOverrides };
      delete nodeOverrides[id];
      const sfxCues = cur.sfxCues.filter((c) => nfc(c?.targetNodeId).trim() !== id);
      nextSidecar = validateContentSidecar({ ...cur, addedNodes, nodeOverrides, sfxCues });
      label = this.t('content.historyDelete', { id });
      statusMsg = this.t('content.statusDeleted', { id });
    } else {
      const deletedNodeIds = cur.deletedNodeIds.includes(id)
        ? cur.deletedNodeIds
        : [...cur.deletedNodeIds, id];
      nextSidecar = validateContentSidecar({ ...cur, deletedNodeIds });
      label = this.t('content.historyHide', { id });
      statusMsg = this.t('content.statusHidden', { id });
    }
    this._setInspectorBusy(true);
    try {
      const res = await this.onCommitContent(nextSidecar, { label });
      if (res?.stale) return;
      this._draftDirty = false;
      if (tier === 'studio-added' && this._selectedNodeId === id) {
        this._selectedNodeId = null;
      }
      this._lastRenderSig = '';
      this.refresh({ force: true, resetDirty: true });
      this.onStatus(statusMsg);
    } catch (err) {
      this.onStatus(this.t('content.errSaveFailed', { error: nfc(err?.message || 'error') }), true);
    } finally {
      this._setInspectorBusy(false);
    }
  }

  async _handleRestoreNode(nodeId) {
    if (this._inspectorSaving) return;
    const id = nfc(nodeId).trim();
    if (!id) return;
    const cur = normalizeSidecar(this.getSceneContext().contentSidecar);
    const deletedNodeIds = cur.deletedNodeIds.filter((d) => nfc(d).trim() !== id);
    this._setInspectorBusy(true);
    try {
      const nextSidecar = validateContentSidecar({ ...cur, deletedNodeIds });
      const res = await this.onCommitContent(nextSidecar, {
        label: this.t('content.historyRestore', { id }),
      });
      if (res?.stale) return;
      this._lastRenderSig = '';
      this.refresh({ force: true });
      this.onStatus(this.t('content.statusRestored', { id }));
    } catch (err) {
      this.onStatus(this.t('content.errSaveFailed', { error: nfc(err?.message || 'error') }), true);
    } finally {
      this._setInspectorBusy(false);
    }
  }

  async _handleAddSfx(nodeId, { preset, timeRaw, volumeRaw, panRaw, formErrEl }) {
    if (this._inspectorSaving) return;
    if (formErrEl) {
      formErrEl.hidden = true;
      formErrEl.textContent = '';
    }
    this._setInspectorBusy(true);
    try {
      const timeSec = parseOptionalFinite(timeRaw);
      const volume = parseOptionalFinite(volumeRaw);
      const pan = parseOptionalFinite(panRaw);
      if (!Number.isFinite(timeSec) || timeSec < 0) {
        throw new Error(this.t('content.errNonNegNum', { field: this.t('content.sfxTimeSec') }));
      }
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
        throw new Error(this.t('content.errInvalidVolume'));
      }
      if (!Number.isFinite(pan) || pan < -1 || pan > 1) {
        throw new Error(this.t('content.errInvalidPan'));
      }
      const cur = normalizeSidecar(this.getSceneContext().contentSidecar);
      const cue = {
        id: this._nextSfxId(nodeId),
        preset: nfc(preset).trim(),
        timeSec: round3(timeSec),
        volume: round3(volume),
        pan: round3(pan),
        targetNodeId: nfc(nodeId).trim(),
      };
      const nextSidecar = validateContentSidecar({
        ...cur,
        sfxCues: [...cur.sfxCues, cue],
      });
      const res = await this.onCommitContent(nextSidecar, {
        label: this.t('content.historySfx', { id: nodeId }),
        selectNodeId: nodeId,
      });
      if (res?.stale) return;
      this._sfxDirty = false;
      this._sfxDraftNodeId = null;
      this._lastRenderSig = '';
      this.refresh({ force: true });
      this.onStatus(this.t('content.statusSfxAdded', { preset: cue.preset, id: nodeId }));
    } catch (err) {
      if (formErrEl) {
        formErrEl.textContent = nfc(err?.message || this.t('content.errSfx'));
        formErrEl.hidden = false;
      }
    } finally {
      this._setInspectorBusy(false);
    }
  }

  async _handleRemoveSfx(nodeId, cue) {
    if (this._inspectorSaving) return;
    const cur = normalizeSidecar(this.getSceneContext().contentSidecar);
    const sfxCues = cur.sfxCues.filter((c) => nfc(c?.id).trim() !== nfc(cue?.id).trim());
    this._setInspectorBusy(true);
    try {
      const nextSidecar = validateContentSidecar({ ...cur, sfxCues });
      const res = await this.onCommitContent(nextSidecar, {
        label: this.t('content.historySfx', { id: nodeId }),
        selectNodeId: nodeId,
      });
      if (res?.stale) return;
      this._lastRenderSig = '';
      this.refresh({ force: true });
      this.onStatus(this.t('content.statusSfxRemoved', { preset: nfc(cue?.preset || '') }));
    } catch (err) {
      this.onStatus(this.t('content.errSaveFailed', { error: nfc(err?.message || 'error') }), true);
    } finally {
      this._setInspectorBusy(false);
    }
  }

  _snapshotFormValues(container) {
    const snap = new Map();
    if (!container) return snap;
    for (const el of container.querySelectorAll('input[id], textarea[id], select[id]')) {
      const type = String(el.type || '').toLowerCase();
      if (type === 'checkbox' || type === 'radio') {
        snap.set(el.id, { kind: 'check', checked: el.checked });
      } else {
        snap.set(el.id, { kind: 'value', value: el.value });
      }
    }
    return snap;
  }

  _restoreFormValues(container, snap) {
    if (!container || !snap || snap.size === 0) return;
    for (const [id, entry] of snap.entries()) {
      const el = container.querySelector(`#${id}`);
      if (!el) continue;
      if (entry.kind === 'check') {
        el.checked = entry.checked;
      } else {
        el.value = entry.value;
      }
    }
    // Sync color swatches, opacity readout, and live KaTeX preview after restoring values
    for (const hex of container.querySelectorAll('.fm-content-hex-input')) {
      const norm = nfc(hex.value).trim().toLowerCase();
      const row = hex.closest('.fm-content-color-field');
      if (row) {
        for (const sw of row.querySelectorAll('.fm-content-swatch')) {
          sw.classList.toggle('is-active', String(sw.dataset.color || '').toLowerCase() === norm);
        }
      }
    }
    const opSlider = container.querySelector('#content-field-opacity');
    const opVal = container.querySelector('#content-opacity-value');
    if (opSlider && opVal) {
      opVal.textContent = String(round3(Number(opSlider.value)));
    }
    const addLatex = container.querySelector('#content-add-latex-input');
    if (addLatex) {
      validateAndRenderLatexPreview(
        addLatex.value,
        container.querySelector('#content-add-latex-preview'),
        container.querySelector('#content-add-latex-error'),
        this.t,
      );
    }
    const inspLatex = container.querySelector('#content-field-latex');
    if (inspLatex) {
      validateAndRenderLatexPreview(
        inspLatex.value,
        container.querySelector('#content-latex-preview'),
        container.querySelector('#content-latex-error'),
        this.t,
      );
    }
  }

  refreshI18n() {
    this._isComposing = false;
    const addSnap = this._addOpen ? this._snapshotFormValues(this._addFieldsWrap) : null;
    const ctx = this.getSceneContext();
    const activeId = this._selectedNodeId || (ctx.selectedNodeId ? nfc(ctx.selectedNodeId).trim() : null);
    const inspWasDirty = this._draftDirty;
    const sfxWasDirtyForActive = this._sfxDirty && this._sfxDraftNodeId === activeId;
    const inspSnap = this._inspBodyEl ? this._snapshotFormValues(this._inspBodyEl) : null;
    const activeEl = document.activeElement;
    const prevFocusId = (activeEl && activeEl.id && (this.sectionEl?.contains(activeEl) || this._addDialog?.contains(activeEl)))
      ? activeEl.id
      : null;
    const prevSelStart = (activeEl && typeof activeEl.selectionStart === 'number') ? activeEl.selectionStart : null;
    const prevSelEnd = (activeEl && typeof activeEl.selectionEnd === 'number') ? activeEl.selectionEnd : null;

    if (this._addTitleEl) this._addTitleEl.textContent = this.t('content.addModalTitle');
    if (this._addCloseBtn) this._addCloseBtn.setAttribute('aria-label', this.t('content.addModalClose'));
    if (this._addKindLabel) this._addKindLabel.textContent = this.t('content.kindGridLabel');
    for (const [kind, btn] of this._addKindBtns.entries()) {
      btn.textContent = this.t(`content.kind.${kind}`);
    }
    if (this._addIdLabel) this._addIdLabel.textContent = this.t('content.fieldId');
    if (this._addLayerLabel) this._addLayerLabel.textContent = this.t('content.fieldLayer');
    if (this._addLayerWorldOpt) this._addLayerWorldOpt.textContent = this.t('content.layerWorld');
    if (this._addLayerHudOpt) this._addLayerHudOpt.textContent = this.t('content.layerHud');
    if (this._addXLabel) this._addXLabel.textContent = this.t('content.fieldX');
    if (this._addYLabel) this._addYLabel.textContent = this.t('content.fieldY');
    if (this._addCancelBtn) this._addCancelBtn.textContent = this.t('content.cancelBtn');
    if (this._addSubmitBtn && !this._addSubmitting) this._addSubmitBtn.textContent = this.t('content.createBtn');
    if (this._inspTitleEl) this._inspTitleEl.textContent = this.t('content.sectionTitle');
    if (this._addOpen) {
      this._renderAddKindFields();
      this._restoreFormValues(this._addFieldsWrap, addSnap);
    }
    this._lastRenderSig = '';
    this.refresh({ force: true });
    if (inspWasDirty && this._inspBodyEl) {
      const toRestore = new Map();
      for (const [id, entry] of (inspSnap || new Map()).entries()) {
        if (!id.startsWith('content-sfx-') || sfxWasDirtyForActive) {
          toRestore.set(id, entry);
        }
      }
      this._restoreFormValues(this._inspBodyEl, toRestore);
      this._draftDirty = true;
      const dirtyBadge = this._inspBodyEl.querySelector('#content-dirty-badge');
      if (dirtyBadge) dirtyBadge.hidden = false;
    } else if (this._inspBodyEl && inspSnap && sfxWasDirtyForActive) {
      const sfxSnap = new Map();
      for (const [id, entry] of inspSnap.entries()) {
        if (id.startsWith('content-sfx-')) sfxSnap.set(id, entry);
      }
      if (sfxSnap.size > 0) {
        this._restoreFormValues(this._inspBodyEl, sfxSnap);
        const pSel = this._inspBodyEl.querySelector('#content-sfx-preset-select');
        const audBtn = this._inspBodyEl.querySelector('#content-sfx-audition-btn');
        if (pSel && audBtn) {
          audBtn.setAttribute('aria-label', this.t('content.sfxAuditionAria', { preset: pSel.value }));
        }
      }
    }
    if (prevFocusId) {
      const nextFocus = document.getElementById(prevFocusId);
      if (nextFocus && typeof nextFocus.focus === 'function') {
        try {
          nextFocus.focus();
          if (prevSelStart !== null && typeof nextFocus.setSelectionRange === 'function') {
            nextFocus.setSelectionRange(prevSelStart, prevSelEnd ?? prevSelStart);
          }
        } catch {
          // ignore non-selectable input types
        }
      }
    }
  }

  dispose() {
    this.closeAddModal({ restoreFocus: false, force: true });
    this._ac.abort();
    this._addBackdrop?.remove();
  }
}

export default ContentEditorController;
