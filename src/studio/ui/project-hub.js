/**
 * Fremion Browser Studio v7 — Project Hub, Interactive Outliner,
 * Searchable Asset/Foley/Pose Browser & Unified Export Center (`W10-M4`, `ADR-046`)
 *
 * Pure browser ESM, zero external deps, zero external URLs, deterministic timing only,
 * bundled offline fonts only, zero unsafe DOM sinks (`document.createElement` + `textContent` only),
 * strict Vietnamese NFC normalization.
 */

import { generateFoleySamples } from '/src/index.js';
import { t, normalizeNfc } from '/i18n.js';
import { foldVietnamese } from '/command-palette.js';

const BUILTIN_TEMPLATES = Object.freeze([
  Object.freeze({ id: 'blank', nameKey: 'newScene.tpl.blank.name', descKey: 'newScene.tpl.blank.desc' }),
  Object.freeze({ id: 'manim_proof', nameKey: 'newScene.tpl.manim_proof.name', descKey: 'newScene.tpl.manim_proof.desc' }),
  Object.freeze({ id: 'calculus_riemann', nameKey: 'newScene.tpl.calculus_riemann.name', descKey: 'newScene.tpl.calculus_riemann.desc' }),
  Object.freeze({ id: 'multi_camera', nameKey: 'newScene.tpl.multi_camera.name', descKey: 'newScene.tpl.multi_camera.desc' }),
  Object.freeze({ id: 'mesh_3d', nameKey: 'newScene.tpl.mesh_3d.name', descKey: 'newScene.tpl.mesh_3d.desc' }),
]);

const ASSET_SUBTABS = Object.freeze(['foley', 'poses', 'media']);
const EXPORT_MODES = Object.freeze(['mp4', 'section', 'range', 'png', 'sidecars']);
const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function nfc(val) {
  return normalizeNfc(val);
}

function safeNum(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return String(Object.is(r, -0) ? 0 : r);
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

function matchesSearch(queryFolded, ...fields) {
  if (!queryFolded) return true;
  for (const f of fields) {
    if (foldVietnamese(f).includes(queryFolded)) return true;
  }
  return false;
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

export function validateSceneNameInput(rawInput) {
  const raw = nfc(rawInput).trim();
  if (!raw) {
    return { ok: false, errorKey: 'newScene.errRequired', stem: '', relPath: null, targetPreview: '' };
  }
  if (
    raw === '.'
    || raw === '..'
    || raw.startsWith('.')
    || raw.includes('..')
    || raw.includes('/')
    || raw.includes('\\')
    || raw.includes('\0')
  ) {
    return { ok: false, errorKey: 'newScene.errTraversal', stem: '', relPath: null, targetPreview: '' };
  }
  if (/[<>:"|?*\x00-\x1f\s]/.test(raw)) {
    return { ok: false, errorKey: 'newScene.errIllegalChars', stem: '', relPath: null, targetPreview: '' };
  }

  const dotIdx = raw.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = raw.slice(dotIdx).toLowerCase();
    if (ext !== '.js' && ext !== '.mjs') {
      return { ok: false, errorKey: 'newScene.errExtension', stem: '', relPath: null, targetPreview: '' };
    }
    const stem = raw.slice(0, dotIdx);
    if (!stem || stem.startsWith('.') || /[<>:"/\\|?*\x00-\x1f\s]/.test(stem)) {
      return { ok: false, errorKey: 'newScene.errIllegalChars', stem: '', relPath: null, targetPreview: '' };
    }
    return {
      ok: true,
      errorKey: '',
      stem,
      relPath: raw,
      targetPreview: `scenes/${raw}`,
    };
  }

  return {
    ok: true,
    errorKey: '',
    stem: raw,
    relPath: null,
    targetPreview: `scenes/${raw}/scene.js`,
  };
}

function normalizeExportOutPath(rawOutPath, requiredExt = null) {
  const raw = nfc(rawOutPath).trim().replace(/\\/g, '/');
  if (!raw) return { ok: true, value: null, errorKey: '' };
  if (
    raw.includes('\0')
    || /%2e%2e|%00/i.test(raw)
    || /(?:^|\/)\.\.(?:\/|$)/.test(raw)
    || /^[a-zA-Z]:/.test(raw)
    || raw.startsWith('/')
  ) {
    return { ok: false, value: null, errorKey: 'exportCenter.errOutPath' };
  }
  let normalized;
  if (/^renders\//i.test(raw)) {
    const rest = raw.slice('renders/'.length).trim();
    if (!rest) return { ok: false, value: null, errorKey: 'exportCenter.errOutPath' };
    normalized = `renders/${rest}`;
  } else {
    normalized = `renders/${raw}`;
  }
  if (requiredExt && !normalized.toLowerCase().endsWith(requiredExt.toLowerCase())) {
    return { ok: false, value: null, errorKey: 'exportCenter.errOutPathExt', requiredExt };
  }
  return { ok: true, value: normalized, errorKey: '' };
}

function swapExportOutPathExtension(rawOutPath, targetExt) {
  const raw = nfc(rawOutPath).trim().replace(/\\/g, '/');
  if (!raw) return '';
  if (/\.(mp4|png)$/i.test(raw)) {
    return raw.replace(/\.(mp4|png)$/i, targetExt);
  }
  if (raw.endsWith('/')) return raw;
  return `${raw}${targetExt}`;
}

function escapeJsString(str) {
  return JSON.stringify(nfc(str));
}

function buildAssetSnippet(kind, item) {
  if (kind === 'foley') {
    const preset = nfc(item.id || item);
    return `this.timeline.sfx(${escapeJsString(preset)}, { at: this.time, gain: 0.28, seed: 42 });`;
  }
  if (kind === 'audioFile') {
    const rel = nfc(item.relPath || '');
    return `this.timeline.sfx({ preset: 'sample', sampleId: ${escapeJsString(rel)}, gain: 0.5 }, { at: this.time });`;
  }
  if (kind === 'pose') {
    return `applyPosePreset(rig, ${escapeJsString(item.id)});`;
  }
  if (kind === 'action') {
    return `playCharacterAction(rig, this.timeline, ${escapeJsString(item.id)}, { at: this.time });`;
  }
  if (kind === 'map') {
    return `new GeoMap2D({ id: 'map_node', src: ${escapeJsString(item.relPath)}, projection: 'naturalEarth' });`;
  }
  if (kind === 'icon' || kind === 'svg') {
    if (String(item.relPath || '').toLowerCase().endsWith('.svg')) {
      const rel = nfc(item.relPath || '');
      return `new SvgMobject(fs.readFileSync(${escapeJsString(rel)}, 'utf8'), { id: 'svg_node', height: 120 });`;
    }
    return `new ArchivalMedia({ id: 'media_node', src: ${escapeJsString(item.relPath)}, width: 640 });`;
  }
  if (kind === 'archival' || kind === 'sceneFile') {
    return `new ArchivalMedia({ id: 'media_node', src: ${escapeJsString(item.relPath)}, width: 640 });`;
  }
  if (kind === 'font') {
    return `new Text('Nội dung Tiếng Việt'.normalize('NFC'), { fontFamily: ${escapeJsString(item.id)}, fontSize: 32 });`;
  }
  return nfc(item.relPath || item.id || '');
}

function getSafeRenderStatusText(job) {
  if (!job) return t('exportCenter.progressIdle');
  const status = nfc(job.status);
  const out = nfc(job.outPath || job.relOutPath || '');
  const mode = nfc(job.mode || 'mp4');
  const pct = Number.isFinite(job.progress) ? Math.max(0, Math.min(100, Math.round(job.progress * 100))) : 0;
  if (status === 'running') {
    return t('exportCenter.progressRunning', { mode, pct, out });
  }
  if (status === 'completed') {
    return t('exportCenter.progressDone', { out });
  }
  if (status === 'cancelled') {
    return t('exportCenter.progressCancelled', { out });
  }
  if (status === 'error') {
    return t('exportCenter.progressError', { error: nfc(job.error || 'failed') });
  }
  return t('exportCenter.progressIdle');
}

export class ProjectHubController {
  constructor(opts = {}) {
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.getSceneContext = opts.getSceneContext ?? (() => ({}));
    this.getSelectedNodeId = opts.getSelectedNodeId ?? (() => null);
    this.onSwitchScene = opts.onSwitchScene ?? (() => {});
    this.onSceneCreated = opts.onSceneCreated ?? (async () => {});
    this.onSelectNode = opts.onSelectNode ?? (() => {});
    this.onRetryAssets = opts.onRetryAssets ?? (async () => {});
    this.onRenderStarted = opts.onRenderStarted ?? (() => {});
    this.onRenderCancelled = opts.onRenderCancelled ?? (() => {});
    this.onExportExcalidraw = opts.onExportExcalidraw ?? (async () => {});
    this.onExportTimings = opts.onExportTimings ?? (async () => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this.onOpenLeftTab = opts.onOpenLeftTab ?? (() => {});

    this.scenesPanelEl = opts.scenesPanelEl ?? null;
    this.scenesListEl = opts.scenesListEl ?? null;
    this.scenesSearchEl = opts.scenesSearchEl ?? null;
    this.outlinerPanelEl = opts.outlinerPanelEl ?? null;
    this.outlinerListEl = opts.outlinerListEl ?? null;
    this.outlinerSearchEl = opts.outlinerSearchEl ?? null;
    this.assetsPanelEl = opts.assetsPanelEl ?? null;
    this.assetsListEl = opts.assetsListEl ?? null;
    this.assetsSearchEl = opts.assetsSearchEl ?? null;
    this.assetsBrowserEl = opts.assetsBrowserEl ?? null;
    this.assetsTabListEl = opts.assetsTabListEl ?? null;

    this._ac = new AbortController();
    this._scenes = [];
    this._activeSceneRel = '';
    this._sceneMetaCache = new Map();
    this._scenesFilter = '';
    this._outlinerFilter = '';
    this._outlinerCollapsed = new Set();
    this._lastOutlinerSig = '';
    this._lastOutlinerSelected = null;
    this._lastOutlinerSelectedKey = null;
    this._lastOutlinerSceneKey = '';
    this._outlinerFocusedKey = null;
    this._outlinerRowsMeta = new Map();

    this._assetsCatalog = null;
    this._assetsError = null;
    this._assetsFilter = '';
    this._activeAssetSubtab = 'foley';

    this._audioCtx = null;
    this._activeSource = null;
    this._activeFoleyBtn = null;
    this._activeFoleyPreset = null;
    this._activeFoleyTimer = null;
    this._foleyPlayToken = 0;

    this._newSceneOpen = false;
    this._newScenePrevFocus = null;
    this._selectedTemplate = 'blank';
    this._creatingScene = false;

    this._exportOpen = false;
    this._exportPrevFocus = null;
    this._exportMode = 'mp4';
    this._exportSubmitting = false;
    this._outPathTouched = false;
    this._exportServerError = '';
    this._cancellingRender = false;
    this._exportingExcalidraw = false;
    this._exportingTimings = false;
    this._renderJob = null;
    this._renderBusy = false;

    this._buildSnippetFallbackDom();
    this._buildNewSceneModalDom();
    this._buildExportModalDom();
    this._registerPanels();
    this._bindEvents();
  }

  get isModalOpen() {
    return Boolean(this._newSceneOpen || this._exportOpen || this._snippetFallbackOpen);
  }

  get isNewSceneModalOpen() {
    return this._newSceneOpen;
  }

  get isExportModalOpen() {
    return this._exportOpen;
  }

  _registerPanels() {
    if (!this.panelRegistry) return;
    const entries = [
      { id: 'project-hub-scenes', slot: 'left-rail', labelKey: 'rail.scenes', order: 15, element: this.scenesPanelEl },
      { id: 'project-hub-outliner', slot: 'left-rail', labelKey: 'rail.outliner', order: 25, element: this.outlinerPanelEl },
      { id: 'project-hub-assets', slot: 'left-rail', labelKey: 'rail.assets', order: 35, element: this.assetsPanelEl },
      { id: 'new-scene-modal', slot: 'stage-overlay', labelKey: 'newScene.title', order: 90, element: this._newSceneBackdrop },
      { id: 'export-center-modal', slot: 'stage-overlay', labelKey: 'exportCenter.title', order: 91, element: this._exportBackdrop },
    ];
    for (const desc of entries) {
      if (!desc.element || this.panelRegistry.get(desc.id)) continue;
      this.panelRegistry.register(desc);
    }
  }

  _buildSnippetFallbackDom() {
    this._snippetFallbackOpen = false;
    this._snippetFallbackPrevFocus = null;
    this._snippetFallback = makeEl('div', 'fm-snippet-fallback-backdrop', { id: 'asset-copy-fallback', hidden: true });
    const dlg = makeEl('div', 'fm-modal-dialog fm-snippet-fallback-dialog', {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'asset-copy-fallback-title',
    });
    const head = makeEl('div', 'fm-modal-header');
    this._snippetFallbackTitle = makeEl('h2', 'fm-modal-title', { id: 'asset-copy-fallback-title' });
    this._snippetFallbackTitle.textContent = t('hub.snippetFallbackTitle');
    this._snippetFallbackClose = makeEl('button', 'fm-btn fm-btn-xs', {
      type: 'button',
      'aria-label': t('hub.snippetFallbackClose'),
    });
    this._snippetFallbackClose.textContent = '×';
    head.appendChild(this._snippetFallbackTitle);
    head.appendChild(this._snippetFallbackClose);

    this._snippetFallbackArea = makeEl('textarea', 'fm-modal-input fm-snippet-textarea', {
      id: 'asset-copy-fallback-text',
      readonly: true,
      rows: '3',
      'aria-label': t('hub.snippetFallbackTitle'),
    });

    const foot = makeEl('div', 'fm-modal-footer');
    this._snippetFallbackDone = makeEl('button', 'fm-btn', { type: 'button' });
    this._snippetFallbackDone.textContent = t('hub.snippetFallbackClose');
    foot.appendChild(this._snippetFallbackDone);

    dlg.appendChild(head);
    dlg.appendChild(this._snippetFallbackArea);
    dlg.appendChild(foot);
    this._snippetFallback.appendChild(dlg);
    this._snippetFallbackDlg = dlg;
    document.body.appendChild(this._snippetFallback);
  }

  _buildNewSceneModalDom() {
    this._newSceneBackdrop = makeEl('div', 'fm-modal-backdrop', { id: 'new-scene-modal-backdrop', hidden: true });
    this._newSceneDialog = makeEl('div', 'fm-modal-dialog fm-new-scene-dialog', {
      id: 'new-scene-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'new-scene-modal-title',
    });

    const header = makeEl('div', 'fm-modal-header');
    this._newSceneTitleEl = makeEl('h2', 'fm-modal-title', { id: 'new-scene-modal-title' });
    this._newSceneTitleEl.textContent = t('newScene.title');
    this._newSceneCloseBtn = makeEl('button', 'fm-btn fm-btn-xs', {
      id: 'new-scene-close-btn',
      type: 'button',
      'aria-label': t('newScene.close'),
    });
    this._newSceneCloseBtn.textContent = '×';
    header.appendChild(this._newSceneTitleEl);
    header.appendChild(this._newSceneCloseBtn);

    const form = makeEl('form', 'fm-modal-body', { id: 'new-scene-form', novalidate: true });
    this._newSceneForm = form;

    // Template picker
    const tplField = makeEl('div', 'fm-modal-field');
    this._newSceneTplLabel = makeEl('div', 'fm-modal-label', { id: 'new-scene-template-label' });
    this._newSceneTplLabel.textContent = t('newScene.templateLabel');
    this._newSceneTplGrid = makeEl('div', 'fm-template-grid', {
      role: 'radiogroup',
      'aria-labelledby': 'new-scene-template-label',
    });
    tplField.appendChild(this._newSceneTplLabel);
    tplField.appendChild(this._newSceneTplGrid);

    // Filename field
    const nameField = makeEl('div', 'fm-modal-field');
    this._newSceneNameLabel = makeEl('label', 'fm-modal-label', { for: 'new-scene-name-input' });
    this._newSceneNameLabel.textContent = t('newScene.nameLabel');
    this._newSceneNameInput = makeEl('input', 'fm-modal-input', {
      id: 'new-scene-name-input',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: t('newScene.namePlaceholder'),
      'aria-describedby': 'new-scene-name-hint new-scene-name-error',
    });
    this._newSceneNameHint = makeEl('div', 'fm-modal-hint', { id: 'new-scene-name-hint' });
    this._newSceneNameHint.textContent = t('newScene.nameHint');
    this._newSceneNameError = makeEl('div', 'fm-modal-error', { id: 'new-scene-name-error', role: 'alert', hidden: true });
    nameField.appendChild(this._newSceneNameLabel);
    nameField.appendChild(this._newSceneNameInput);
    nameField.appendChild(this._newSceneNameHint);
    nameField.appendChild(this._newSceneNameError);

    // Optional Vietnamese/English title field
    const titleField = makeEl('div', 'fm-modal-field');
    this._newSceneDisplayTitleLabel = makeEl('label', 'fm-modal-label', { for: 'new-scene-title-input' });
    this._newSceneDisplayTitleLabel.textContent = t('newScene.titleLabel');
    this._newSceneDisplayTitleInput = makeEl('input', 'fm-modal-input', {
      id: 'new-scene-title-input',
      type: 'text',
      autocomplete: 'off',
      maxlength: '200',
      placeholder: t('newScene.titlePlaceholder'),
    });
    titleField.appendChild(this._newSceneDisplayTitleLabel);
    titleField.appendChild(this._newSceneDisplayTitleInput);

    this._newSceneFormError = makeEl('div', 'fm-modal-error fm-modal-error-banner', {
      id: 'new-scene-form-error',
      role: 'alert',
      hidden: true,
    });

    const footer = makeEl('div', 'fm-modal-footer');
    this._newSceneCancelBtn = makeEl('button', 'fm-btn', { id: 'new-scene-cancel-btn', type: 'button' });
    this._newSceneCancelBtn.textContent = t('newScene.cancel');
    this._newSceneSubmitBtn = makeEl('button', 'fm-btn fm-btn-primary', { id: 'new-scene-submit-btn', type: 'submit' });
    this._newSceneSubmitBtn.textContent = t('newScene.submit');
    footer.appendChild(this._newSceneCancelBtn);
    footer.appendChild(this._newSceneSubmitBtn);

    form.appendChild(tplField);
    form.appendChild(nameField);
    form.appendChild(titleField);
    form.appendChild(this._newSceneFormError);
    form.appendChild(footer);

    this._newSceneDialog.appendChild(header);
    this._newSceneDialog.appendChild(form);
    this._newSceneBackdrop.appendChild(this._newSceneDialog);
    document.body.appendChild(this._newSceneBackdrop);

    this._renderTemplateCards();
  }

  _buildExportModalDom() {
    this._exportBackdrop = makeEl('div', 'fm-modal-backdrop', { id: 'export-center-backdrop', hidden: true });
    this._exportDialog = makeEl('div', 'fm-modal-dialog fm-export-dialog', {
      id: 'export-center-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'export-center-title',
    });

    const header = makeEl('div', 'fm-modal-header');
    this._exportTitleEl = makeEl('h2', 'fm-modal-title', { id: 'export-center-title' });
    this._exportTitleEl.textContent = t('exportCenter.title');
    this._exportCloseBtn = makeEl('button', 'fm-btn fm-btn-xs', {
      id: 'export-center-close-btn',
      type: 'button',
      'aria-label': t('exportCenter.close'),
    });
    this._exportCloseBtn.textContent = '×';
    header.appendChild(this._exportTitleEl);
    header.appendChild(this._exportCloseBtn);

    // Mode tabs
    this._exportTabList = makeEl('div', 'fm-modal-tabs', {
      role: 'tablist',
      'aria-label': t('exportCenter.tabsAria'),
    });
    this._exportTabBtns = new Map();
    for (const mode of EXPORT_MODES) {
      const btn = makeEl('button', 'fm-dock-tab', {
        id: `export-tab-${mode}`,
        type: 'button',
        role: 'tab',
        'data-export-mode': mode,
        'aria-selected': String(mode === this._exportMode),
        'aria-controls': 'export-center-body',
        tabindex: mode === this._exportMode ? '0' : '-1',
      });
      if (mode === this._exportMode) btn.classList.add('is-active');
      btn.textContent = t(`exportCenter.mode.${mode}`);
      this._exportTabBtns.set(mode, btn);
      this._exportTabList.appendChild(btn);
    }

    const body = makeEl('div', 'fm-modal-body', { id: 'export-center-body', role: 'tabpanel' });

    // Shared output path row
    this._exportOutField = makeEl('div', 'fm-modal-field');
    this._exportOutLabel = makeEl('label', 'fm-modal-label', { for: 'export-out-path-input' });
    this._exportOutLabel.textContent = t('exportCenter.outPathLabel');
    this._exportOutInput = makeEl('input', 'fm-modal-input', {
      id: 'export-out-path-input',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': t('exportCenter.outPathLabel'),
    });
    this._exportOutField.appendChild(this._exportOutLabel);
    this._exportOutField.appendChild(this._exportOutInput);

    // MP4 options grid
    this._exportVideoGrid = makeEl('div', 'fm-export-grid', { id: 'export-video-options' });

    const crfWrap = makeEl('div', 'fm-modal-field');
    this._exportCrfLabel = makeEl('label', 'fm-modal-label', { for: 'export-crf-input' });
    this._exportCrfLabel.textContent = t('exportCenter.crfLabel');
    this._exportCrfInput = makeEl('input', 'fm-modal-input', {
      id: 'export-crf-input', type: 'number', min: '0', max: '51', step: '1', value: '18',
    });
    crfWrap.appendChild(this._exportCrfLabel);
    crfWrap.appendChild(this._exportCrfInput);

    const proxyWrap = makeEl('div', 'fm-modal-field');
    this._exportProxyLabel = makeEl('label', 'fm-modal-label', { for: 'export-proxy-select' });
    this._exportProxyLabel.textContent = t('exportCenter.proxyLabel');
    this._exportProxySelect = makeEl('select', 'fm-modal-input', { id: 'export-proxy-select' });
    for (const val of ['1', '0.5', '0.25']) {
      const opt = makeEl('option', '', { value: val });
      opt.textContent = `${val === '1' ? '1.0' : val}x`;
      this._exportProxySelect.appendChild(opt);
    }
    proxyWrap.appendChild(this._exportProxyLabel);
    proxyWrap.appendChild(this._exportProxySelect);

    this._exportWidthWrap = makeEl('div', 'fm-modal-field');
    this._exportWidthLabel = makeEl('label', 'fm-modal-label', { for: 'export-width-input' });
    this._exportWidthLabel.textContent = t('exportCenter.widthLabel');
    this._exportWidthInput = makeEl('input', 'fm-modal-input', {
      id: 'export-width-input', type: 'number', min: '64', max: '7680', step: '2', value: '1920',
    });
    this._exportWidthWrap.appendChild(this._exportWidthLabel);
    this._exportWidthWrap.appendChild(this._exportWidthInput);

    this._exportHeightWrap = makeEl('div', 'fm-modal-field');
    this._exportHeightLabel = makeEl('label', 'fm-modal-label', { for: 'export-height-input' });
    this._exportHeightLabel.textContent = t('exportCenter.heightLabel');
    this._exportHeightInput = makeEl('input', 'fm-modal-input', {
      id: 'export-height-input', type: 'number', min: '64', max: '7680', step: '2', value: '1080',
    });
    this._exportHeightWrap.appendChild(this._exportHeightLabel);
    this._exportHeightWrap.appendChild(this._exportHeightInput);

    this._exportFpsWrap = makeEl('div', 'fm-modal-field');
    this._exportFpsLabel = makeEl('label', 'fm-modal-label', { for: 'export-fps-input' });
    this._exportFpsLabel.textContent = t('exportCenter.fpsLabel');
    this._exportFpsInput = makeEl('input', 'fm-modal-input', {
      id: 'export-fps-input', type: 'number', min: '1', max: '120', step: '1', value: '60',
    });
    this._exportFpsWrap.appendChild(this._exportFpsLabel);
    this._exportFpsWrap.appendChild(this._exportFpsInput);

    this._exportChunksWrap = makeEl('label', 'fm-export-check-row', { for: 'export-chunks-checkbox' });
    this._exportChunksInput = makeEl('input', '', { id: 'export-chunks-checkbox', type: 'checkbox' });
    this._exportChunksLabel = makeEl('span', '');
    this._exportChunksLabel.textContent = t('exportCenter.chunksLabel');
    this._exportChunksWrap.appendChild(this._exportChunksInput);
    this._exportChunksWrap.appendChild(this._exportChunksLabel);

    this._exportVideoGrid.appendChild(crfWrap);
    this._exportVideoGrid.appendChild(proxyWrap);
    this._exportVideoGrid.appendChild(this._exportWidthWrap);
    this._exportVideoGrid.appendChild(this._exportHeightWrap);
    this._exportVideoGrid.appendChild(this._exportFpsWrap);
    this._exportVideoGrid.appendChild(this._exportChunksWrap);

    // Section selector
    this._exportSectionField = makeEl('div', 'fm-modal-field', { id: 'export-section-field', hidden: true });
    this._exportSectionLabel = makeEl('label', 'fm-modal-label', { for: 'export-section-select' });
    this._exportSectionLabel.textContent = t('exportCenter.sectionLabel');
    this._exportSectionSelect = makeEl('select', 'fm-modal-input', { id: 'export-section-select' });
    this._exportNoSectionsMsg = makeEl('div', 'fm-modal-hint', { id: 'export-no-sections-msg', hidden: true });
    this._exportNoSectionsMsg.textContent = t('exportCenter.noSections');
    this._exportSectionField.appendChild(this._exportSectionLabel);
    this._exportSectionField.appendChild(this._exportSectionSelect);
    this._exportSectionField.appendChild(this._exportNoSectionsMsg);

    // Frame range inputs
    this._exportRangeField = makeEl('div', 'fm-export-grid', { id: 'export-range-field', hidden: true });
    const startWrap = makeEl('div', 'fm-modal-field');
    this._exportStartLabel = makeEl('label', 'fm-modal-label', { for: 'export-start-frame-input' });
    this._exportStartLabel.textContent = t('exportCenter.startFrameLabel');
    this._exportStartInput = makeEl('input', 'fm-modal-input', {
      id: 'export-start-frame-input', type: 'number', min: '0', step: '1', value: '0',
    });
    startWrap.appendChild(this._exportStartLabel);
    startWrap.appendChild(this._exportStartInput);

    const endWrap = makeEl('div', 'fm-modal-field');
    this._exportEndLabel = makeEl('label', 'fm-modal-label', { for: 'export-end-frame-input' });
    this._exportEndLabel.textContent = t('exportCenter.endFrameLabel');
    this._exportEndInput = makeEl('input', 'fm-modal-input', {
      id: 'export-end-frame-input', type: 'number', min: '0', step: '1', value: '0',
    });
    endWrap.appendChild(this._exportEndLabel);
    endWrap.appendChild(this._exportEndInput);
    this._exportRangeHint = makeEl('div', 'fm-modal-hint fm-export-span-2', { id: 'export-range-hint' });
    this._exportRangeField.appendChild(startWrap);
    this._exportRangeField.appendChild(endWrap);
    this._exportRangeField.appendChild(this._exportRangeHint);

    // PNG frame input
    this._exportPngField = makeEl('div', 'fm-modal-field', { id: 'export-png-field', hidden: true });
    this._exportPngLabel = makeEl('label', 'fm-modal-label', { for: 'export-png-frame-input' });
    this._exportPngLabel.textContent = t('exportCenter.pngFrameLabel');
    this._exportPngInput = makeEl('input', 'fm-modal-input', {
      id: 'export-png-frame-input', type: 'number', min: '0', step: '1', value: '0',
    });
    this._exportPngField.appendChild(this._exportPngLabel);
    this._exportPngField.appendChild(this._exportPngInput);

    // Sidecars panel
    this._exportSidecarsField = makeEl('div', 'fm-export-sidecars', { id: 'export-sidecars-field', hidden: true });
    this._exportSidecarsHint = makeEl('p', 'fm-modal-hint');
    this._exportSidecarsHint.textContent = t('exportCenter.sidecarsHint');
    const sidecarBtns = makeEl('div', 'fm-export-sidecar-btns');
    this._exportExcalidrawBtn = makeEl('button', 'fm-btn fm-btn-block', { id: 'export-center-excalidraw-btn', type: 'button' });
    this._exportExcalidrawBtn.textContent = t('exportCenter.exportExcalidraw');
    this._exportTimingsBtn = makeEl('button', 'fm-btn fm-btn-block', { id: 'export-center-timings-btn', type: 'button' });
    this._exportTimingsBtn.textContent = t('exportCenter.exportTimings');
    sidecarBtns.appendChild(this._exportExcalidrawBtn);
    sidecarBtns.appendChild(this._exportTimingsBtn);
    this._exportSidecarsField.appendChild(this._exportSidecarsHint);
    this._exportSidecarsField.appendChild(sidecarBtns);

    // Validation error
    this._exportErrorEl = makeEl('div', 'fm-modal-error fm-modal-error-banner', {
      id: 'export-center-error',
      role: 'alert',
      hidden: true,
    });

    // Progress box
    this._exportProgressBox = makeEl('div', 'fm-export-progress-box', { id: 'export-center-progress' });
    const progressTrack = makeEl('div', 'fm-progress-track');
    this._exportProgressBar = makeEl('div', 'fm-progress-bar', {
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
    });
    progressTrack.appendChild(this._exportProgressBar);
    this._exportProgressLabel = makeEl('div', 'fm-export-progress-label', {
      id: 'export-center-status',
      role: 'status',
      'aria-live': 'polite',
    });
    this._exportProgressLabel.textContent = t('exportCenter.progressIdle');
    this._exportProgressBox.appendChild(progressTrack);
    this._exportProgressBox.appendChild(this._exportProgressLabel);

    body.appendChild(this._exportSectionField);
    body.appendChild(this._exportRangeField);
    body.appendChild(this._exportPngField);
    body.appendChild(this._exportSidecarsField);
    body.appendChild(this._exportOutField);
    body.appendChild(this._exportVideoGrid);
    body.appendChild(this._exportErrorEl);
    body.appendChild(this._exportProgressBox);

    const footer = makeEl('div', 'fm-modal-footer');
    this._exportCancelRenderBtn = makeEl('button', 'fm-btn fm-btn-danger', {
      id: 'export-center-cancel-render-btn',
      type: 'button',
      hidden: true,
    });
    this._exportCancelRenderBtn.textContent = t('exportCenter.cancelBtn');
    this._exportCloseFooterBtn = makeEl('button', 'fm-btn', { id: 'export-center-dismiss-btn', type: 'button' });
    this._exportCloseFooterBtn.textContent = t('newScene.cancel');
    this._exportStartBtn = makeEl('button', 'fm-btn fm-btn-primary', { id: 'export-center-start-btn', type: 'button' });
    this._exportStartBtn.textContent = t('exportCenter.startBtn');
    footer.appendChild(this._exportCancelRenderBtn);
    footer.appendChild(this._exportCloseFooterBtn);
    footer.appendChild(this._exportStartBtn);

    this._exportDialog.appendChild(header);
    this._exportDialog.appendChild(this._exportTabList);
    this._exportDialog.appendChild(body);
    this._exportDialog.appendChild(footer);
    this._exportBackdrop.appendChild(this._exportDialog);
    document.body.appendChild(this._exportBackdrop);
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };

    // Searches
    this.scenesSearchEl?.addEventListener('input', () => {
      this._scenesFilter = nfc(this.scenesSearchEl.value || '').trim();
      this.renderScenes();
    }, sig);

    this.outlinerSearchEl?.addEventListener('input', () => {
      this._outlinerFilter = nfc(this.outlinerSearchEl.value || '').trim();
      this._lastOutlinerSig = '';
      this.renderOutliner({ force: true });
    }, sig);

    this.assetsSearchEl?.addEventListener('input', () => {
      this._assetsFilter = nfc(this.assetsSearchEl.value || '').trim();
      this._renderAssetsBrowser();
    }, sig);

    // Outliner tree keyboard navigation (WAI-ARIA TreeView roving tabindex)
    if (this.outlinerListEl) {
      this.outlinerListEl.addEventListener('keydown', (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        const items = Array.from(this.outlinerListEl.querySelectorAll('[role="treeitem"]'));
        if (!items.length) return;
        const curEl = ev.target?.closest?.('[role="treeitem"]') || items.find((el) => el.getAttribute('tabindex') === '0') || items[0];
        const curIdx = items.indexOf(curEl);
        if (curIdx === -1) return;
        const curKey = curEl.dataset.outlinerKey || '';
        const curMeta = this._outlinerRowsMeta.get(curKey);
        const focusTreeEl = (el) => {
          if (!el) return;
          for (const it of items) it.setAttribute('tabindex', it === el ? '0' : '-1');
          this._outlinerFocusedKey = el.dataset.outlinerKey || null;
          el.focus();
        };

        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (curIdx + 1 < items.length) focusTreeEl(items[curIdx + 1]);
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          if (curIdx - 1 >= 0) focusTreeEl(items[curIdx - 1]);
        } else if (ev.key === 'Home') {
          ev.preventDefault();
          focusTreeEl(items[0]);
        } else if (ev.key === 'End') {
          ev.preventDefault();
          focusTreeEl(items[items.length - 1]);
        } else if (ev.key === 'ArrowRight') {
          if (!curMeta) return;
          if (curMeta.hasChildren && curMeta.isCollapsed) {
            ev.preventDefault();
            this._outlinerCollapsed.delete(curKey);
            this._outlinerFocusedKey = curKey;
            this._lastOutlinerSig = '';
            this.renderOutliner({ force: true, onlyIfVisible: false });
            this.outlinerListEl.querySelector(`[data-outliner-key="${curKey}"]`)?.focus();
          } else if (curMeta.hasChildren && !curMeta.isCollapsed && curIdx + 1 < items.length) {
            ev.preventDefault();
            focusTreeEl(items[curIdx + 1]);
          }
        } else if (ev.key === 'ArrowLeft') {
          if (!curMeta) return;
          if (curMeta.hasChildren && !curMeta.isCollapsed) {
            ev.preventDefault();
            this._outlinerCollapsed.add(curKey);
            this._outlinerFocusedKey = curKey;
            this._lastOutlinerSig = '';
            this.renderOutliner({ force: true, onlyIfVisible: false });
            this.outlinerListEl.querySelector(`[data-outliner-key="${curKey}"]`)?.focus();
          } else if (curMeta.parentKey) {
            const parentEl = this.outlinerListEl.querySelector(`[data-outliner-key="${curMeta.parentKey}"]`);
            if (parentEl) {
              ev.preventDefault();
              focusTreeEl(parentEl);
            }
          }
        }
      }, sig);
    }

    // Document-level modal Tab focus trap (prevents Tab escaping from document.body behind open modal)
    document.addEventListener('keydown', (ev) => {
      if (!this.isModalOpen || ev.defaultPrevented) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key !== 'Tab') return;
      const activeDlg = this._snippetFallbackOpen
        ? this._snippetFallbackDlg
        : (this._newSceneOpen ? this._newSceneDialog : (this._exportOpen ? this._exportDialog : null));
      if (activeDlg) {
        trapTabKey(ev, activeDlg);
      }
    }, sig);

    // Asset sub-tabs click & arrow-key nav
    if (this.assetsTabListEl) {
      this.assetsTabListEl.addEventListener('click', (ev) => {
        const btn = ev.target?.closest?.('[data-asset-subtab]');
        if (!btn) return;
        this.setAssetSubtab(btn.dataset.assetSubtab);
      }, sig);
      this.assetsTabListEl.addEventListener('keydown', (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        const tabs = Array.from(this.assetsTabListEl.querySelectorAll('[data-asset-subtab]'));
        if (!tabs.length) return;
        const curIdx = tabs.indexOf(ev.target);
        const activeIdx = curIdx !== -1 ? curIdx : Math.max(0, ASSET_SUBTABS.indexOf(this._activeAssetSubtab));
        let nextIdx = -1;
        if (ev.key === 'ArrowRight') nextIdx = (activeIdx + 1) % tabs.length;
        else if (ev.key === 'ArrowLeft') nextIdx = (activeIdx - 1 + tabs.length) % tabs.length;
        else if (ev.key === 'Home') nextIdx = 0;
        else if (ev.key === 'End') nextIdx = tabs.length - 1;
        if (nextIdx !== -1) {
          ev.preventDefault();
          const nextTab = tabs[nextIdx];
          this.setAssetSubtab(nextTab.dataset.assetSubtab);
          nextTab.focus();
        }
      }, sig);
    }

    // Snippet fallback modal events
    this._snippetFallback.addEventListener('pointerdown', (ev) => {
      if (ev.target === this._snippetFallback) {
        ev.preventDefault();
        this.closeSnippetFallback();
      }
    }, sig);
    this._snippetFallbackClose.addEventListener('click', () => this.closeSnippetFallback(), sig);
    this._snippetFallbackDone.addEventListener('click', () => this.closeSnippetFallback(), sig);
    this._snippetFallbackDlg.addEventListener('keydown', (ev) => {
      if (!this._snippetFallbackOpen) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeSnippetFallback();
      }
    }, sig);

    // New Scene Modal events
    this._newSceneBackdrop.addEventListener('pointerdown', (ev) => {
      if (ev.target === this._newSceneBackdrop) {
        ev.preventDefault();
        if (this._creatingScene) return;
        this.closeNewSceneModal();
      }
    }, sig);
    this._newSceneCloseBtn.addEventListener('click', () => this.closeNewSceneModal(), sig);
    this._newSceneCancelBtn.addEventListener('click', () => this.closeNewSceneModal(), sig);
    this._newSceneNameInput.addEventListener('input', () => this._validateNewSceneLive(), sig);
    this._newSceneTplGrid.addEventListener('keydown', (ev) => {
      if (!this._newSceneOpen || ev.isComposing || ev.keyCode === 229) return;
      const cards = Array.from(this._newSceneTplGrid.querySelectorAll('[data-template-id]'));
      if (!cards.length) return;
      const curIdx = cards.indexOf(ev.target?.closest?.('[data-template-id]'));
      const activeIdx = curIdx !== -1 ? curIdx : Math.max(0, cards.findIndex((c) => c.dataset.templateId === this._selectedTemplate));
      let nextIdx = -1;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') nextIdx = (activeIdx + 1) % cards.length;
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') nextIdx = (activeIdx - 1 + cards.length) % cards.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = cards.length - 1;
      if (nextIdx !== -1) {
        ev.preventDefault();
        const nextCard = cards[nextIdx];
        this._selectTemplate(nextCard.dataset.templateId);
        nextCard.focus();
      }
    }, sig);
    this._newSceneDialog.addEventListener('keydown', (ev) => {
      if (!this._newSceneOpen) return;
      if (ev.isComposing || ev.keyCode === 229) {
        if (ev.key === 'Enter' || ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
        }
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (this._creatingScene) return;
        this.closeNewSceneModal();
      }
    }, sig);
    this._newSceneForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this._submitNewScene().catch(() => {});
    }, sig);

    // Export Center Modal events
    this._exportBackdrop.addEventListener('pointerdown', (ev) => {
      if (ev.target === this._exportBackdrop) {
        ev.preventDefault();
        this.closeExportCenter();
      }
    }, sig);
    this._exportCloseBtn.addEventListener('click', () => this.closeExportCenter(), sig);
    this._exportCloseFooterBtn.addEventListener('click', () => this.closeExportCenter(), sig);
    this._exportDialog.addEventListener('keydown', (ev) => {
      if (!this._exportOpen) return;
      if (ev.isComposing || ev.keyCode === 229) {
        if (ev.key === 'Enter' || ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
        }
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeExportCenter();
      }
    }, sig);
    this._exportTabList.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-export-mode]');
      if (!btn) return;
      this.setExportMode(btn.dataset.exportMode);
    }, sig);
    this._exportTabList.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      const tabs = Array.from(this._exportTabList.querySelectorAll('[data-export-mode]'));
      if (!tabs.length) return;
      const curIdx = tabs.indexOf(ev.target);
      const activeIdx = curIdx !== -1 ? curIdx : Math.max(0, EXPORT_MODES.indexOf(this._exportMode));
      let nextIdx = -1;
      if (ev.key === 'ArrowRight') nextIdx = (activeIdx + 1) % tabs.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (activeIdx - 1 + tabs.length) % tabs.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = tabs.length - 1;
      if (nextIdx !== -1) {
        ev.preventDefault();
        const nextBtn = tabs[nextIdx];
        this.setExportMode(nextBtn.dataset.exportMode);
        nextBtn.focus();
      }
    }, sig);

    this._exportOutInput.addEventListener('input', () => {
      this._outPathTouched = true;
      this._exportServerError = '';
      this._validateExportForm();
    }, sig);
    this._exportOutInput.addEventListener('change', () => {
      this._outPathTouched = true;
      this._exportServerError = '';
      this._validateExportForm();
    }, sig);
    for (const input of [
      this._exportCrfInput,
      this._exportWidthInput,
      this._exportHeightInput,
      this._exportFpsInput,
      this._exportStartInput,
      this._exportEndInput,
      this._exportPngInput,
      this._exportSectionSelect,
    ]) {
      input.addEventListener('input', () => {
        this._exportServerError = '';
        this._validateExportForm();
      }, sig);
      input.addEventListener('change', () => {
        this._exportServerError = '';
        this._validateExportForm();
      }, sig);
    }

    this._exportStartBtn.addEventListener('click', () => {
      this._submitExport().catch(() => {});
    }, sig);
    this._exportCancelRenderBtn.addEventListener('click', () => {
      this._cancelActiveRender().catch(() => {});
    }, sig);
    this._exportExcalidrawBtn.addEventListener('click', async () => {
      if (this._exportingExcalidraw) return;
      this._exportingExcalidraw = true;
      this._exportExcalidrawBtn.disabled = true;
      try {
        await this.onExportExcalidraw();
        this._setExportFeedback(t('exportCenter.sidecarDone', { file: '.excalidraw' }), false);
      } catch (err) {
        this._setExportFeedback(t('exportCenter.sidecarFail', { error: nfc(err?.message || 'error') }), true);
      } finally {
        this._exportingExcalidraw = false;
        this._exportExcalidrawBtn.disabled = false;
      }
    }, sig);
    this._exportTimingsBtn.addEventListener('click', async () => {
      if (this._exportingTimings) return;
      this._exportingTimings = true;
      this._exportTimingsBtn.disabled = true;
      try {
        await this.onExportTimings();
        this._setExportFeedback(t('exportCenter.sidecarDone', { file: '.timings.json' }), false);
      } catch (err) {
        this._setExportFeedback(t('exportCenter.sidecarFail', { error: nfc(err?.message || 'error') }), true);
      } finally {
        this._exportingTimings = false;
        this._exportTimingsBtn.disabled = false;
      }
    }, sig);
  }

  handleEscape() {
    if (this._snippetFallbackOpen) {
      this.closeSnippetFallback();
      return true;
    }
    if (this._newSceneOpen) {
      if (this._creatingScene) return true;
      this.closeNewSceneModal();
      return true;
    }
    if (this._exportOpen) {
      this.closeExportCenter();
      return true;
    }
    return false;
  }

  onSceneLoaded({ preserveFrame = true } = {}) {
    if (!preserveFrame) {
      this._outlinerCollapsed.clear();
      this._lastOutlinerSig = '';
      this._lastOutlinerSelectedKey = null;
      this._outlinerFocusedKey = null;
      this._outlinerRowsMeta.clear();
      this._outPathTouched = false;
      this.renderOutliner({ onlyIfVisible: true });
    }
    if (this._exportOpen) {
      this._syncExportDefaultsFromScene({ preserveOutPath: preserveFrame && this._outPathTouched });
      this._validateExportForm();
    }
  }

  // ── Scenes & Templates Hub ──────────────────────────────────────────────────

  setScenes(list, activeRel = '') {
    const nextActive = nfc(activeRel);
    if (this._activeSceneRel && nextActive && nextActive !== this._activeSceneRel) {
      this._outlinerCollapsed.clear();
      this._lastOutlinerSig = '';
      this._lastOutlinerSelectedKey = null;
      this._outlinerFocusedKey = null;
      this._outlinerRowsMeta.clear();
      this._outPathTouched = false;
    }
    this._scenes = Array.isArray(list) ? list : [];
    this._activeSceneRel = nextActive;
    this.renderScenes();
  }

  cacheSceneMeta(relPath, meta) {
    const key = nfc(relPath).trim();
    if (!key || !meta) return;
    this._sceneMetaCache.set(key, {
      width: Number(meta.width) || 1920,
      height: Number(meta.height) || 1080,
      fps: Number(meta.fps) || 60,
      durationInFrames: Number(meta.durationInFrames) || 1,
    });
    this.renderScenes();
  }

  renderScenes() {
    if (!this.scenesListEl) return;
    this.scenesListEl.textContent = '';
    const activeRel = this._activeSceneRel;
    const q = foldVietnamese(this._scenesFilter).trim();
    const list = this._scenes.filter((sc) => matchesSearch(q, sc?.name, sc?.relPath));

    if (list.length === 0) {
      const empty = makeEl('div', 'fm-char-empty');
      empty.textContent = this._scenes.length === 0
        ? nfc(activeRel || this.getSceneContext()?.sceneId || 'scene')
        : t('hub.scenesEmpty');
      this.scenesListEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const sc of list) {
      const rel = nfc(sc.relPath || '');
      const isActive = rel === activeRel;
      const btn = makeEl('button', 'fm-drawer-item fm-scene-card', {
        type: 'button',
        'data-scene-rel': rel,
        'aria-current': isActive ? 'true' : null,
      });
      if (isActive) btn.classList.add('is-active');

      const topRow = makeEl('span', 'fm-scene-card-top');
      const title = makeEl('span', 'fm-scene-card-name');
      title.textContent = nfc(sc.name || rel);
      topRow.appendChild(title);
      if (isActive) {
        const badge = makeEl('span', 'fm-hub-badge fm-hub-badge-amber');
        badge.textContent = t('hub.activeBadge');
        topRow.appendChild(badge);
      }

      const pathLine = makeEl('span', 'fm-drawer-item-sub');
      pathLine.textContent = rel;

      const metaLine = makeEl('span', 'fm-scene-card-meta');
      const cached = this._sceneMetaCache.get(rel);
      metaLine.textContent = cached
        ? `${cached.width}×${cached.height} · ${cached.fps}fps · ${cached.durationInFrames}f`
        : t('hub.metaPending');

      btn.appendChild(topRow);
      btn.appendChild(pathLine);
      btn.appendChild(metaLine);
      btn.addEventListener('click', () => {
        if (rel && rel !== this._activeSceneRel) {
          this.onSwitchScene(rel);
        }
      });
      frag.appendChild(btn);
    }
    this.scenesListEl.appendChild(frag);
  }

  _getTemplateDescriptors() {
    const serverTemplates = Array.isArray(this._assetsCatalog?.templates?.projectTemplates)
      ? this._assetsCatalog.templates.projectTemplates
      : [];
    const byId = new Map(serverTemplates.map((tpl) => [nfc(tpl.id), tpl]));
    return BUILTIN_TEMPLATES.map((bt) => {
      const serverMatch = byId.get(bt.id);
      return {
        id: bt.id,
        name: t(bt.nameKey),
        desc: t(bt.descKey) || nfc(serverMatch?.description || ''),
      };
    });
  }

  _selectTemplate(templateId) {
    if (!BUILTIN_TEMPLATES.some((bt) => bt.id === templateId)) return;
    this._selectedTemplate = templateId;
    if (!this._newSceneTplGrid) return;
    for (const el of this._newSceneTplGrid.querySelectorAll('[data-template-id]')) {
      const isSel = el.dataset.templateId === templateId;
      el.classList.toggle('is-selected', isSel);
      el.setAttribute('aria-checked', String(isSel));
      el.setAttribute('tabindex', isSel ? '0' : '-1');
    }
  }

  _renderTemplateCards() {
    if (!this._newSceneTplGrid) return;
    this._newSceneTplGrid.textContent = '';
    const templates = this._getTemplateDescriptors();
    const frag = document.createDocumentFragment();
    for (const tpl of templates) {
      const selected = tpl.id === this._selectedTemplate;
      const card = makeEl('button', 'fm-template-card', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(selected),
        tabindex: selected ? '0' : '-1',
        'data-template-id': tpl.id,
      });
      if (selected) card.classList.add('is-selected');
      const name = makeEl('span', 'fm-template-card-name');
      name.textContent = tpl.name;
      const idTag = makeEl('span', 'fm-template-card-id');
      idTag.textContent = tpl.id;
      const desc = makeEl('span', 'fm-template-card-desc');
      desc.textContent = tpl.desc;
      card.appendChild(name);
      card.appendChild(idTag);
      card.appendChild(desc);
      card.addEventListener('click', () => {
        this._selectTemplate(tpl.id);
      });
      frag.appendChild(card);
    }
    this._newSceneTplGrid.appendChild(frag);
  }

  openNewSceneModal() {
    if (this._snippetFallbackOpen) this.closeSnippetFallback({ restoreFocus: false });
    if (this._exportOpen) this.closeExportCenter({ restoreFocus: false });
    if (this._newSceneOpen) return;
    const active = document.activeElement;
    this._newScenePrevFocus = (active instanceof Element && typeof active.focus === 'function') ? active : null;
    this._newSceneOpen = true;
    this._selectedTemplate = 'blank';
    this._newSceneBackdrop.hidden = false;
    this._newSceneFormError.hidden = true;
    this._newSceneFormError.textContent = '';
    this._newSceneNameInput.value = '';
    this._newSceneDisplayTitleInput.value = '';
    this._newSceneNameError.hidden = true;
    this._newSceneNameError.textContent = '';
    this._newSceneNameHint.textContent = t('newScene.nameHint');
    this._newSceneSubmitBtn.disabled = true;
    this._newSceneCloseBtn.disabled = false;
    this._newSceneCancelBtn.disabled = false;
    this._renderTemplateCards();
    this._newSceneNameInput.focus();
  }

  closeNewSceneModal({ restoreFocus = true, force = false } = {}) {
    if (!this._newSceneOpen) return;
    if (this._creatingScene && !force) return;
    this._newSceneOpen = false;
    this._newSceneBackdrop.hidden = true;
    if (restoreFocus && this._newScenePrevFocus?.isConnected) {
      try {
        this._newScenePrevFocus.focus();
      } catch {
        // ignore detached focus target
      }
    }
    this._newScenePrevFocus = null;
  }

  _validateNewSceneLive() {
    const res = validateSceneNameInput(this._newSceneNameInput.value);
    if (!this._newSceneNameInput.value.trim()) {
      this._newSceneNameError.hidden = true;
      this._newSceneNameError.textContent = '';
      this._newSceneNameHint.textContent = t('newScene.nameHint');
      this._newSceneNameInput.setAttribute('aria-invalid', 'false');
      this._newSceneSubmitBtn.disabled = true;
      return res;
    }
    if (!res.ok) {
      this._newSceneNameError.hidden = false;
      this._newSceneNameError.textContent = t(res.errorKey);
      this._newSceneNameHint.textContent = t('newScene.nameHint');
      this._newSceneNameInput.setAttribute('aria-invalid', 'true');
      this._newSceneSubmitBtn.disabled = true;
      return res;
    }
    this._newSceneNameError.hidden = true;
    this._newSceneNameError.textContent = '';
    this._newSceneNameHint.textContent = t('newScene.namePreview', { path: res.targetPreview });
    this._newSceneNameInput.setAttribute('aria-invalid', 'false');
    this._newSceneSubmitBtn.disabled = this._creatingScene;
    return res;
  }

  async _submitNewScene() {
    if (this._creatingScene) return;
    const check = this._validateNewSceneLive();
    if (!check.ok) {
      this._newSceneNameError.hidden = false;
      this._newSceneNameError.textContent = t(check.errorKey);
      this._newSceneNameInput.focus();
      return;
    }
    this._creatingScene = true;
    this._newSceneSubmitBtn.disabled = true;
    this._newSceneCloseBtn.disabled = true;
    this._newSceneCancelBtn.disabled = true;
    this._newSceneSubmitBtn.textContent = t('newScene.creating');
    this._newSceneFormError.hidden = true;
    this._newSceneFormError.textContent = '';

    const payload = {
      name: check.stem,
      template: this._selectedTemplate,
      select: true,
    };
    if (check.relPath) {
      payload.relPath = check.relPath;
    }
    const cleanTitle = nfc(this._newSceneDisplayTitleInput.value || '').trim();
    if (cleanTitle) {
      payload.title = cleanTitle;
    }

    let createdData = null;
    try {
      const res = await fetch('/api/project/create', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = nfc(data.error || `HTTP ${res.status}`);
        this._newSceneFormError.hidden = false;
        this._newSceneFormError.textContent = t('status.newSceneFailed', { error: msg });
        this.onStatus(t('status.newSceneFailed', { error: msg }), true);
        return;
      }
      createdData = data;
      this.closeNewSceneModal({ restoreFocus: false, force: true });
    } catch (err) {
      const msg = nfc(err?.message || 'network error');
      this._newSceneFormError.hidden = false;
      this._newSceneFormError.textContent = t('status.newSceneFailed', { error: msg });
      this.onStatus(t('status.newSceneFailed', { error: msg }), true);
      return;
    } finally {
      this._creatingScene = false;
      this._newSceneCloseBtn.disabled = false;
      this._newSceneCancelBtn.disabled = false;
      this._newSceneSubmitBtn.textContent = t('newScene.submit');
      this._validateNewSceneLive();
    }

    try {
      await this.onSceneCreated(createdData);
    } catch (err) {
      const msg = nfc(err?.message || 'scene load error');
      this.onStatus(t('status.newSceneFailed', { error: msg }), true);
    } finally {
      const switcher = document.getElementById('scene-switcher');
      const newBtn = document.getElementById('new-scene-slot-btn');
      const focusTarget = (switcher && !switcher.disabled && switcher.offsetParent !== null)
        ? switcher
        : ((newBtn && !newBtn.disabled && newBtn.offsetParent !== null) ? newBtn : null);
      if (focusTarget) {
        try {
          focusTarget.focus();
        } catch {
          // ignore
        }
      }
    }
  }

  // ── Interactive Hierarchical Scene Outliner ─────────────────────────────────

  _buildOutlinerTree(stage) {
    const roots = [];
    if (!stage) return roots;
    const visited = new WeakSet();

    const buildNode = (node, layer, depth, parentKey, siblingIdx = 0, isPlane = false, planeSpec = null) => {
      if (!node || visited.has(node)) return null;
      visited.add(node);
      const isRoot = node === stage.root || node === stage.hud;
      const typeName = nfc(node.constructor?.name || node.type || 'Node');
      const id = nfc(node.meta?.fremion?.nodeId || node.id || (isPlane ? planeSpec?.id : '') || 'node');
      const key = `${layer}:${parentKey}/${siblingIdx}`;
      const isAr = typeName === 'AlwaysRedraw'
        || (typeof node.rebuild === 'function' && (typeof node._builderFn === 'function' || typeof node.builderFn === 'function'));
      const opacity = Number.isFinite(node.opacity) ? node.opacity : 1;
      const visible = node.visible !== false && (!planeSpec || planeSpec.visible !== false);

      const children = [];
      let childIdx = 0;
      const nextParentKey = isRoot ? parentKey : `${parentKey}/${siblingIdx}`;
      if (node._planeNodes instanceof Map) {
        const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
        for (const [pId, pNode] of node._planeNodes.entries()) {
          const built = buildNode(pNode, layer, isRoot ? depth : depth + 1, nextParentKey, childIdx++, true, planeMap?.get(pId) || { id: pId });
          if (built) children.push(built);
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          const built = buildNode(ch, layer, isRoot ? depth : depth + 1, nextParentKey, childIdx++, false, null);
          if (built) children.push(built);
        }
      }

      if (isRoot) return children;
      return {
        key,
        parentKey: depth > 0 ? `${layer}:${parentKey}` : null,
        id,
        type: typeName,
        layer,
        depth,
        visible,
        opacity,
        isAlwaysRedraw: isAr,
        isPlane,
        children,
      };
    };

    const worldKids = buildNode(stage.root, 'world', 0, '', 0);
    if (Array.isArray(worldKids)) roots.push(...worldKids);
    const hudKids = buildNode(stage.hud, 'hud', 0, '', 0);
    if (Array.isArray(hudKids)) roots.push(...hudKids);
    return roots;
  }

  _flattenTree(roots, queryFolded) {
    const out = [];
    const matchMemo = new Map();
    const matchesAnyDescendant = (item) => {
      if (!queryFolded) return true;
      if (matchMemo.has(item.key)) return matchMemo.get(item.key);
      const matched = matchesSearch(queryFolded, item.id, item.type, item.layer)
        || item.children.some((c) => matchesAnyDescendant(c));
      matchMemo.set(item.key, matched);
      return matched;
    };

    const walkGroup = (siblings, parentKey) => {
      const visibleSiblings = queryFolded ? siblings.filter((it) => matchesAnyDescendant(it)) : siblings;
      const setSize = visibleSiblings.length;
      for (let i = 0; i < setSize; i += 1) {
        const item = visibleSiblings[i];
        const hasChildren = item.children.length > 0;
        const isCollapsed = !queryFolded && this._outlinerCollapsed.has(item.key);
        out.push({
          item,
          parentKey,
          hasChildren,
          isCollapsed,
          posInSet: i + 1,
          setSize,
        });
        if (hasChildren && !isCollapsed) {
          walkGroup(item.children, item.key);
        }
      }
    };

    walkGroup(roots, null);
    return out;
  }

  _findAncestorKeys(roots, targetId) {
    const path = [];
    const walk = (item, stack) => {
      if (item.id === targetId) {
        path.push(...stack);
        return true;
      }
      for (const ch of item.children) {
        if (walk(ch, [...stack, item.key])) return true;
      }
      return false;
    };
    for (const r of roots) {
      if (walk(r, [])) break;
    }
    return path;
  }

  _computeOutlinerSignature(rows, selectedId) {
    const parts = [this._outlinerFilter, selectedId || '', String(rows.length)];
    for (const r of rows) {
      const it = r.item;
      parts.push(
        `${it.key}|${r.hasChildren ? 1 : 0}|${r.isCollapsed ? 1 : 0}|${r.posInSet}/${r.setSize}`,
      );
    }
    return parts.join(';');
  }

  _patchOutlinerVisInPlace(rows) {
    if (!this.outlinerListEl) return;
    for (const r of rows) {
      const it = r.item;
      const btn = this.outlinerListEl.querySelector(`[data-outliner-key="${it.key}"]`);
      if (!btn) continue;
      const isHiddenNode = !it.visible || it.opacity <= 0.01;
      if (btn.classList.contains('is-hidden-node') !== isHiddenNode) {
        btn.classList.toggle('is-hidden-node', isHiddenNode);
      }
      const visBadge = btn.querySelector('.fm-outliner-vis');
      if (!visBadge) continue;
      const nextText = isHiddenNode ? '○' : '●';
      const opVal = safeNum(it.opacity, 2);
      const nextTitle = isHiddenNode ? t('hub.outlinerHidden') : t('hub.outlinerOpacityShort', { val: opVal });
      const nextAria = isHiddenNode ? t('hub.outlinerHidden') : t('hub.outlinerOpacity', { val: opVal });
      if (visBadge.textContent !== nextText) visBadge.textContent = nextText;
      if (visBadge.getAttribute('title') !== nextTitle) visBadge.setAttribute('title', nextTitle);
      if (visBadge.getAttribute('aria-label') !== nextAria) visBadge.setAttribute('aria-label', nextAria);
    }
  }

  syncSelectedNode(nodeId) {
    const clean = nodeId ? nfc(nodeId) : null;
    if (clean === this._lastOutlinerSelected && this._outlinerFocusedKey === this._lastOutlinerSelectedKey) return;
    this._lastOutlinerSelected = clean;
    if (!this.outlinerListEl) return;

    const stage = this.getSceneContext()?.stage ?? null;
    if (clean && stage) {
      const roots = this._buildOutlinerTree(stage);
      const ancestors = this._findAncestorKeys(roots, clean);
      let expandedAny = false;
      for (const key of ancestors) {
        if (this._outlinerCollapsed.delete(key)) expandedAny = true;
      }
      if (expandedAny) {
        this._lastOutlinerSig = '';
        this.renderOutliner({ force: true });
      }
    }

    const allRows = Array.from(this.outlinerListEl.querySelectorAll('[data-outliner-node-id]'));
    let matchedRow = null;
    if (clean) {
      matchedRow = allRows.find((r) => r.dataset.outlinerNodeId === clean && r.dataset.outlinerKey === this._outlinerFocusedKey)
        || allRows.find((r) => r.dataset.outlinerNodeId === clean)
        || null;
    }
    if (matchedRow?.dataset?.outlinerKey) {
      this._outlinerFocusedKey = matchedRow.dataset.outlinerKey;
      this._lastOutlinerSelectedKey = matchedRow.dataset.outlinerKey;
    } else {
      this._lastOutlinerSelectedKey = null;
    }
    for (const row of allRows) {
      const isActive = Boolean(matchedRow) && row === matchedRow;
      row.classList.toggle('is-active', isActive);
      row.setAttribute('aria-selected', String(isActive));
      if (matchedRow) {
        row.setAttribute('tabindex', isActive ? '0' : '-1');
      }
    }
    if (matchedRow && typeof matchedRow.scrollIntoView === 'function') {
      matchedRow.scrollIntoView({ block: 'nearest' });
    }
  }

  renderOutliner({ force = false, onlyIfVisible = true } = {}) {
    if (!this.outlinerListEl) return;
    if (onlyIfVisible) {
      const panel = this.outlinerPanelEl?.closest?.('[data-left-panel]');
      const drawer = this.outlinerPanelEl?.closest?.('#left-drawer');
      if (panel?.hidden || drawer?.hidden) return;
    }

    const ctx = this.getSceneContext() || {};
    const sceneKey = nfc(ctx.relPath || ctx.sceneId || '');
    if (sceneKey && this._lastOutlinerSceneKey && sceneKey !== this._lastOutlinerSceneKey) {
      this._outlinerCollapsed.clear();
      this._lastOutlinerSig = '';
      this._lastOutlinerSelectedKey = null;
      this._outlinerFocusedKey = null;
      this._outlinerRowsMeta.clear();
    }
    this._lastOutlinerSceneKey = sceneKey;

    const stage = ctx.stage ?? null;
    const roots = this._buildOutlinerTree(stage);
    const q = foldVietnamese(this._outlinerFilter).trim();
    const rows = this._flattenTree(roots, q);
    const selectedId = this.getSelectedNodeId() ? nfc(this.getSelectedNodeId()) : null;
    this._lastOutlinerSelected = selectedId;

    const sig = this._computeOutlinerSignature(rows, selectedId);
    if (!force && sig === this._lastOutlinerSig) {
      this._patchOutlinerVisInPlace(rows);
      return;
    }
    this._lastOutlinerSig = sig;
    this._outlinerRowsMeta.clear();
    this.outlinerListEl.textContent = '';

    if (roots.length === 0) {
      const empty = makeEl('div', 'fm-char-empty');
      empty.textContent = t('left.outlinerEmpty');
      this.outlinerListEl.appendChild(empty);
      return;
    }
    if (rows.length === 0) {
      const empty = makeEl('div', 'fm-char-empty');
      empty.textContent = t('hub.outlinerNoMatch');
      this.outlinerListEl.appendChild(empty);
      return;
    }

    const preferredSelectedKey = (selectedId && this._outlinerFocusedKey && rows.some((r) => r.item.key === this._outlinerFocusedKey && r.item.id === selectedId))
      ? this._outlinerFocusedKey
      : (selectedId ? (rows.find((r) => r.item.id === selectedId)?.item.key ?? null) : null);
    this._lastOutlinerSelectedKey = preferredSelectedKey;
    let tabStopKey = null;
    if (this._outlinerFocusedKey && rows.some((r) => r.item.key === this._outlinerFocusedKey)) {
      tabStopKey = this._outlinerFocusedKey;
    } else if (preferredSelectedKey) {
      tabStopKey = preferredSelectedKey;
    } else {
      tabStopKey = rows[0].item.key;
    }
    this._outlinerFocusedKey = tabStopKey;

    const frag = document.createDocumentFragment();
    for (const { item, parentKey, hasChildren, isCollapsed, posInSet, setSize } of rows) {
      this._outlinerRowsMeta.set(item.key, { parentKey, hasChildren, isCollapsed });
      const rowWrap = makeEl('div', 'fm-outliner-row', { role: 'none' });
      rowWrap.style.paddingLeft = `${Math.min(item.depth, 6) * 12 + 4}px`;

      if (hasChildren) {
        const chev = makeEl('button', 'fm-outliner-chevron', {
          type: 'button',
          role: 'presentation',
          tabindex: '-1',
          'aria-hidden': 'true',
          'data-outliner-toggle': item.key,
        });
        chev.textContent = isCollapsed ? '▸' : '▾';
        chev.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this._outlinerCollapsed.has(item.key)) this._outlinerCollapsed.delete(item.key);
          else this._outlinerCollapsed.add(item.key);
          this._outlinerFocusedKey = item.key;
          this._lastOutlinerSig = '';
          this.renderOutliner({ force: true, onlyIfVisible: false });
        });
        rowWrap.appendChild(chev);
      } else {
        const spacer = makeEl('span', 'fm-outliner-chevron-spacer', { role: 'presentation', 'aria-hidden': 'true' });
        rowWrap.appendChild(spacer);
      }

      const isSelected = preferredSelectedKey !== null && item.key === preferredSelectedKey;
      const isHiddenNode = !item.visible || item.opacity <= 0.01;
      const btn = makeEl('button', 'fm-outliner-item', {
        type: 'button',
        role: 'treeitem',
        tabindex: item.key === tabStopKey ? '0' : '-1',
        'aria-level': String(item.depth + 1),
        'aria-setsize': String(setSize),
        'aria-posinset': String(posInSet),
        'aria-expanded': hasChildren ? String(!isCollapsed) : null,
        'data-outliner-node-id': item.id,
        'data-outliner-key': item.key,
        'aria-selected': String(isSelected),
      });
      if (isSelected) btn.classList.add('is-active');
      if (isHiddenNode) btn.classList.add('is-hidden-node');

      const nameSpan = makeEl('span', 'fm-outliner-name');
      nameSpan.textContent = item.id;
      btn.appendChild(nameSpan);

      const badges = makeEl('span', 'fm-outliner-badges');
      const typeBadge = makeEl('span', 'fm-hub-badge');
      typeBadge.textContent = item.type;
      badges.appendChild(typeBadge);
      if (item.layer === 'hud') {
        const hudBadge = makeEl('span', 'fm-hub-badge fm-hub-badge-slate');
        hudBadge.textContent = t('hub.outlinerHud');
        badges.appendChild(hudBadge);
      }
      if (item.isPlane) {
        const planeBadge = makeEl('span', 'fm-hub-badge fm-hub-badge-teal');
        planeBadge.textContent = t('hub.outlinerPlane');
        badges.appendChild(planeBadge);
      }
      if (item.isAlwaysRedraw) {
        const arBadge = makeEl('span', 'fm-hub-badge fm-hub-badge-amber');
        arBadge.textContent = t('hub.outlinerReactive');
        badges.appendChild(arBadge);
      }
      const opVal = safeNum(item.opacity, 2);
      const visBadge = makeEl('span', 'fm-outliner-vis', {
        role: 'img',
        title: isHiddenNode ? t('hub.outlinerHidden') : t('hub.outlinerOpacityShort', { val: opVal }),
        'aria-label': isHiddenNode ? t('hub.outlinerHidden') : t('hub.outlinerOpacity', { val: opVal }),
      });
      visBadge.textContent = isHiddenNode ? '○' : '●';
      badges.appendChild(visBadge);

      btn.appendChild(badges);
      btn.addEventListener('click', () => {
        this._outlinerFocusedKey = item.key;
        this.onSelectNode(item.id);
        this.syncSelectedNode(this.getSelectedNodeId());
      });
      rowWrap.appendChild(btn);
      frag.appendChild(rowWrap);
    }

    this.outlinerListEl.appendChild(frag);
  }

  // ── Searchable Asset, Foley & Pose Browser ──────────────────────────────────

  setAssets(catalog, error = null) {
    this._assetsCatalog = catalog ?? null;
    this._assetsError = error ? nfc(error) : null;
    this.renderAssets();
    if (this._newSceneOpen) {
      this._renderTemplateCards();
    }
  }

  setAssetSubtab(tabId) {
    if (!ASSET_SUBTABS.includes(tabId)) return;
    this._activeAssetSubtab = tabId;
    if (this.assetsTabListEl) {
      for (const btn of this.assetsTabListEl.querySelectorAll('[data-asset-subtab]')) {
        const active = btn.dataset.assetSubtab === tabId;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.setAttribute('tabindex', active ? '0' : '-1');
      }
    }
    if (this.assetsBrowserEl) {
      this.assetsBrowserEl.setAttribute('aria-labelledby', `assets-tab-${tabId}`);
    }
    this._renderAssetsBrowser();
  }

  renderAssets() {
    if (!this.assetsListEl) return;
    this.assetsListEl.textContent = '';

    if (this._assetsError) {
      const errWrap = makeEl('div', 'fm-drawer-item');
      const msg = makeEl('span', 'fm-char-empty');
      msg.textContent = `${t('left.assetsError')}: ${this._assetsError}`;
      const retryBtn = makeEl('button', 'fm-btn fm-btn-xs', {
        type: 'button',
        'data-assets-retry': 'true',
      });
      retryBtn.textContent = t('left.assetsRetry');
      retryBtn.addEventListener('click', () => {
        this.onRetryAssets().catch(() => {});
      });
      errWrap.appendChild(msg);
      errWrap.appendChild(retryBtn);
      this.assetsListEl.appendChild(errWrap);
      if (this.assetsBrowserEl) this.assetsBrowserEl.textContent = '';
      return;
    }

    const cat = this._assetsCatalog;
    if (!cat) {
      const msg = makeEl('div', 'fm-char-empty');
      msg.textContent = t('left.assetsLoading');
      this.assetsListEl.appendChild(msg);
      if (this.assetsBrowserEl) this.assetsBrowserEl.textContent = '';
      return;
    }

    const fontsCount = Array.isArray(cat.fonts?.families) ? cat.fonts.families.length : 0;
    const foleyCount = Array.isArray(cat.foleyPresets?.presets) ? cat.foleyPresets.presets.length : 0;
    const posesCount = Array.isArray(cat.characterAssets?.poses) ? cat.characterAssets.poses.length : 0;
    const actionsCount = Array.isArray(cat.characterAssets?.actions) ? cat.characterAssets.actions.length : 0;
    const mapsCount = Array.isArray(cat.workspaceFiles?.maps) ? cat.workspaceFiles.maps.length : 0;
    const iconsCount = Array.isArray(cat.workspaceFiles?.icons) ? cat.workspaceFiles.icons.length : 0;
    const templatesCount = (Array.isArray(cat.templates?.projectTemplates) ? cat.templates.projectTemplates.length : 0)
      + (Array.isArray(cat.templates?.manimTutorials) ? cat.templates.manimTutorials.length : 0);

    const groups = [
      ['fonts', t('left.assetFonts'), fontsCount, 'media'],
      ['foley', t('left.assetFoley'), foleyCount, 'foley'],
      ['poses', t('left.assetPoses'), posesCount, 'poses'],
      ['actions', t('left.assetActions'), actionsCount, 'poses'],
      ['mapsIcons', t('left.assetMapsIcons'), mapsCount + iconsCount, 'media'],
      ['templates', t('left.assetTemplates'), templatesCount, null],
    ];
    const frag = document.createDocumentFragment();
    for (const [key, label, count, targetSubtab] of groups) {
      const card = makeEl('button', 'fm-asset-summary-pill', {
        type: 'button',
        'data-asset-group': key,
        'data-asset-count': String(count),
      });
      const labelEl = makeEl('span', 'fm-asset-summary-label');
      labelEl.textContent = label;
      const countEl = makeEl('span', 'fm-asset-summary-count');
      countEl.textContent = String(count);
      card.appendChild(labelEl);
      card.appendChild(countEl);
      card.addEventListener('click', () => {
        if (targetSubtab) this.setAssetSubtab(targetSubtab);
        else if (key === 'templates') this.openNewSceneModal();
      });
      frag.appendChild(card);
    }
    this.assetsListEl.appendChild(frag);
    this._renderAssetsBrowser();
  }

  _renderAssetsBrowser() {
    if (!this.assetsBrowserEl) return;
    this.assetsBrowserEl.textContent = '';
    const cat = this._assetsCatalog;
    if (!cat || this._assetsError) return;

    const q = foldVietnamese(this._assetsFilter).trim();
    const frag = document.createDocumentFragment();
    let count = 0;

    if (this._activeAssetSubtab === 'foley') {
      const presetCats = new Map();
      const catsObj = cat.foleyPresets?.categories;
      if (catsObj && typeof catsObj === 'object') {
        for (const [catName, list] of Object.entries(catsObj)) {
          if (!Array.isArray(list)) continue;
          for (const preset of list) presetCats.set(nfc(preset), nfc(catName));
        }
      }
      const presets = Array.isArray(cat.foleyPresets?.presets) ? cat.foleyPresets.presets : [];
      for (const rawPreset of presets) {
        const preset = nfc(rawPreset);
        const category = presetCats.get(preset) || 'sfx';
        if (!matchesSearch(q, preset, category)) continue;
        count += 1;
        const row = makeEl('div', 'fm-asset-row', { 'data-asset-item': preset, 'data-asset-kind': 'foley' });
        const info = makeEl('div', 'fm-asset-row-info');
        const name = makeEl('span', 'fm-asset-row-name');
        name.textContent = preset;
        const meta = makeEl('span', 'fm-asset-row-meta');
        meta.textContent = category;
        info.appendChild(name);
        info.appendChild(meta);

        const actions = makeEl('div', 'fm-asset-row-actions');
        const isActiveFoley = this._activeFoleyPreset === preset && Boolean(this._activeSource);
        const playBtn = makeEl('button', 'fm-btn fm-btn-xs fm-foley-play-btn', {
          type: 'button',
          'data-foley-play': preset,
          'aria-pressed': String(isActiveFoley),
          'aria-label': t('hub.foleyPlayAria', { name: preset }),
        });
        if (isActiveFoley) {
          playBtn.classList.add('is-playing');
          playBtn.textContent = t('hub.foleyStop');
          this._activeFoleyBtn = playBtn;
        } else {
          playBtn.textContent = t('hub.foleyPlay');
        }
        playBtn.addEventListener('click', () => {
          this.auditionFoley(preset, playBtn);
        });

        const copyBtn = this._makeCopyButton('foley', { id: preset }, preset);
        actions.appendChild(playBtn);
        actions.appendChild(copyBtn);
        row.appendChild(info);
        row.appendChild(actions);
        frag.appendChild(row);
      }

      const audioFiles = Array.isArray(cat.foleyPresets?.audioFiles) ? cat.foleyPresets.audioFiles : [];
      for (const af of audioFiles) {
        const id = nfc(af.id || af.relPath);
        const rel = nfc(af.relPath || '');
        if (!matchesSearch(q, id, rel, 'audio file')) continue;
        count += 1;
        const row = makeEl('div', 'fm-asset-row', { 'data-asset-item': id, 'data-asset-kind': 'audioFile' });
        const info = makeEl('div', 'fm-asset-row-info');
        const name = makeEl('span', 'fm-asset-row-name');
        name.textContent = id;
        const meta = makeEl('span', 'fm-asset-row-meta');
        meta.textContent = rel;
        info.appendChild(name);
        info.appendChild(meta);
        row.appendChild(info);
        row.appendChild(this._makeCopyButton('audioFile', { id, relPath: rel }, id));
        frag.appendChild(row);
      }
    } else if (this._activeAssetSubtab === 'poses') {
      const poseTag = t('hub.assetTagPose');
      const poses = Array.isArray(cat.characterAssets?.poses) ? cat.characterAssets.poses : [];
      for (const p of poses) {
        const id = nfc(p.id);
        const label = nfc(p.name || p.id);
        const category = nfc(p.category || 'pose');
        if (!matchesSearch(q, id, label, category, 'pose', poseTag)) continue;
        count += 1;
        const row = makeEl('div', 'fm-asset-row', { 'data-asset-item': id, 'data-asset-kind': 'pose' });
        const info = makeEl('div', 'fm-asset-row-info');
        const name = makeEl('span', 'fm-asset-row-name');
        name.textContent = label;
        const meta = makeEl('span', 'fm-asset-row-meta');
        meta.textContent = `${poseTag} · ${category}`;
        info.appendChild(name);
        info.appendChild(meta);
        row.appendChild(info);
        row.appendChild(this._makeCopyButton('pose', { id, relPath: p.relPath }, label));
        frag.appendChild(row);
      }

      const actionTag = t('hub.assetTagAction');
      const actionsList = Array.isArray(cat.characterAssets?.actions) ? cat.characterAssets.actions : [];
      for (const a of actionsList) {
        const id = nfc(a.id);
        const label = nfc(a.name || a.id);
        const category = nfc(a.category || 'action');
        if (!matchesSearch(q, id, label, category, 'action', actionTag)) continue;
        count += 1;
        const row = makeEl('div', 'fm-asset-row', { 'data-asset-item': id, 'data-asset-kind': 'action' });
        const info = makeEl('div', 'fm-asset-row-info');
        const name = makeEl('span', 'fm-asset-row-name');
        name.textContent = label;
        const meta = makeEl('span', 'fm-asset-row-meta');
        const dur = Number.isFinite(a.durationSec) ? ` · ${safeNum(a.durationSec, 2)}s` : '';
        meta.textContent = `${actionTag} · ${category}${dur}`;
        info.appendChild(name);
        info.appendChild(meta);
        row.appendChild(info);
        row.appendChild(this._makeCopyButton('action', { id, relPath: a.relPath }, label));
        frag.appendChild(row);
      }
    } else if (this._activeAssetSubtab === 'media') {
      const mediaGroups = [
        ['map', cat.workspaceFiles?.maps || [], t('hub.assetTagMap'), 'map'],
        ['icon', cat.workspaceFiles?.icons || [], t('hub.assetTagSvgIcon'), 'svg/icon'],
        ['archival', cat.workspaceFiles?.archival || [], t('hub.assetTagArchival'), 'archival'],
      ];
      for (const [kind, list, tag, enTag] of mediaGroups) {
        for (const rawPath of list) {
          const rel = nfc(typeof rawPath === 'string' ? rawPath : rawPath?.relPath || '');
          if (!rel) continue;
          const shortName = rel.split('/').pop() || rel;
          if (!matchesSearch(q, shortName, rel, tag, enTag)) continue;
          count += 1;
          const row = makeEl('div', 'fm-asset-row', { 'data-asset-item': rel, 'data-asset-kind': kind });
          const info = makeEl('div', 'fm-asset-row-info');
          const name = makeEl('span', 'fm-asset-row-name');
          name.textContent = shortName;
          const meta = makeEl('span', 'fm-asset-row-meta');
          meta.textContent = `${tag} · ${rel}`;
          info.appendChild(name);
          info.appendChild(meta);
          row.appendChild(info);
          row.appendChild(this._makeCopyButton(kind, { id: shortName, relPath: rel }, shortName));
          frag.appendChild(row);
        }
      }
      const fontTag = t('hub.assetTagFontOffline');
      const fonts = Array.isArray(cat.fonts?.families) ? cat.fonts.families : [];
      for (const rawFam of fonts) {
        const fam = nfc(rawFam);
        if (!matchesSearch(q, fam, 'font', fontTag)) continue;
        count += 1;
        const row = makeEl('div', 'fm-asset-row', { 'data-asset-item': fam, 'data-asset-kind': 'font' });
        const info = makeEl('div', 'fm-asset-row-info');
        const name = makeEl('span', 'fm-asset-row-name');
        name.textContent = fam;
        const meta = makeEl('span', 'fm-asset-row-meta');
        meta.textContent = fontTag;
        info.appendChild(name);
        info.appendChild(meta);
        row.appendChild(info);
        row.appendChild(this._makeCopyButton('font', { id: fam }, fam));
        frag.appendChild(row);
      }
    }

    if (count === 0) {
      const empty = makeEl('div', 'fm-char-empty');
      empty.textContent = t('hub.assetsNoMatch');
      this.assetsBrowserEl.appendChild(empty);
      return;
    }
    this.assetsBrowserEl.appendChild(frag);
  }

  _makeCopyButton(kind, item, displayName) {
    const btn = makeEl('button', 'fm-btn fm-btn-xs fm-asset-copy-btn', {
      type: 'button',
      'data-copy-snippet': kind,
      'aria-label': t('hub.copySnippetAria', { name: displayName }),
    });
    btn.textContent = t('hub.copySnippet');
    btn.addEventListener('click', () => {
      const snippet = buildAssetSnippet(kind, item);
      this.copySnippet(snippet, displayName).catch(() => {});
    });
    return btn;
  }

  stopFoleyAudition() {
    this._foleyPlayToken += 1;
    if (this._activeFoleyTimer !== null) {
      clearTimeout(this._activeFoleyTimer);
      this._activeFoleyTimer = null;
    }
    if (this._activeSource) {
      try {
        this._activeSource.onended = null;
        this._activeSource.stop();
        this._activeSource.disconnect();
      } catch {
        // ignore already stopped source
      }
      this._activeSource = null;
    }
    if (this._activeFoleyBtn) {
      this._activeFoleyBtn.classList.remove('is-playing');
      this._activeFoleyBtn.setAttribute('aria-pressed', 'false');
      this._activeFoleyBtn.textContent = t(this._activeFoleyOrigLabelKey || 'hub.foleyPlay');
      this._activeFoleyBtn = null;
      this._activeFoleyOrigLabelKey = '';
    }
    this._activeFoleyPreset = null;
  }

  auditionFoley(presetName, btnEl = null, opts = {}) {
    const cleanPreset = nfc(presetName);
    const sameBtn = !btnEl || this._activeFoleyBtn === btnEl;
    const wasSame = this._activeFoleyPreset === cleanPreset && Boolean(this._activeSource) && sameBtn;
    this.stopFoleyAudition();
    if (wasSame) return true;

    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtor !== 'function') {
      this.onStatus(t('hub.foleyUnavailable'), true);
      return false;
    }

    const vol = Number.isFinite(opts?.volume) ? Math.max(0, Math.min(1, opts.volume)) : 0.55;
    const pan = Number.isFinite(opts?.pan) ? Math.max(-1, Math.min(1, opts.pan)) : 0;
    const pitch = Number.isFinite(opts?.pitch) && opts.pitch > 0 ? Math.max(0.25, Math.min(4, opts.pitch)) : 1;
    const seed = Number.isFinite(opts?.seed) ? (opts.seed >>> 0) : 42;
    const origLabelKey = typeof opts?.labelKey === 'string' && opts.labelKey ? opts.labelKey : 'hub.foleyPlay';

    const token = this._foleyPlayToken;
    const startWithCtx = (ctx) => {
      if (token !== this._foleyPlayToken) return false;
      const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 8000 ? ctx.sampleRate : 48000;
      const samples = generateFoleySamples(cleanPreset, { seed, volume: vol, pan, pitch }, sampleRate);
      const buffer = ctx.createBuffer(2, samples.left.length, samples.sampleRate);
      buffer.getChannelData(0).set(samples.left);
      buffer.getChannelData(1).set(samples.right);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      this._activeSource = source;
      this._activeFoleyPreset = cleanPreset;
      if (btnEl) {
        this._activeFoleyBtn = btnEl;
        this._activeFoleyOrigLabelKey = origLabelKey;
        btnEl.classList.add('is-playing');
        btnEl.setAttribute('aria-pressed', 'true');
        btnEl.textContent = t('hub.foleyStop');
      }
      source.onended = () => {
        if (this._activeSource === source) this.stopFoleyAudition();
      };
      source.start(0);
      const durationMs = Math.max(80, Math.round(samples.durationSec * 1000) + 60);
      this._activeFoleyTimer = setTimeout(() => {
        if (this._activeSource === source) this.stopFoleyAudition();
      }, durationMs);
      return true;
    };

    try {
      if (!this._audioCtx) {
        this._audioCtx = new AudioCtor();
      }
      const ctx = this._audioCtx;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        const resumeResult = ctx.resume();
        if (resumeResult && typeof resumeResult.then === 'function') {
          resumeResult.then(() => {
            if (token !== this._foleyPlayToken) return;
            try {
              startWithCtx(ctx);
            } catch (err) {
              this.stopFoleyAudition();
              this.onStatus(t('hub.foleyPlayFailed', { error: nfc(err?.message || 'audio error') }), true);
            }
          }).catch((err) => {
            if (token !== this._foleyPlayToken) return;
            this.stopFoleyAudition();
            this.onStatus(t('hub.foleyPlayFailed', { error: nfc(err?.message || 'audio suspended') }), true);
          });
          return true;
        }
      }
      return startWithCtx(ctx);
    } catch (err) {
      this.stopFoleyAudition();
      this.onStatus(t('hub.foleyPlayFailed', { error: nfc(err?.message || 'audio error') }), true);
      return false;
    }
  }

  async copySnippet(snippet, displayName = '') {
    const clean = nfc(snippet);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(clean);
        this.onStatus(t('hub.snippetCopied', { name: displayName }));
        return true;
      }
    } catch {
      // fall through to accessible inline copy popover
    }
    this.openSnippetFallback(clean);
    return false;
  }

  openSnippetFallback(snippet) {
    const active = document.activeElement;
    this._snippetFallbackPrevFocus = (active instanceof Element && typeof active.focus === 'function') ? active : null;
    this._snippetFallbackOpen = true;
    this._snippetFallbackArea.value = nfc(snippet);
    this._snippetFallback.hidden = false;
    this._snippetFallbackArea.focus();
    this._snippetFallbackArea.select();
  }

  closeSnippetFallback({ restoreFocus = true } = {}) {
    if (!this._snippetFallbackOpen) return;
    this._snippetFallbackOpen = false;
    this._snippetFallback.hidden = true;
    if (restoreFocus && this._snippetFallbackPrevFocus?.isConnected) {
      try {
        this._snippetFallbackPrevFocus.focus();
      } catch {
        // ignore
      }
    }
    this._snippetFallbackPrevFocus = null;
  }

  // ── Unified Export Center Modal ─────────────────────────────────────────────

  openExportCenter(initialMode = 'mp4') {
    if (this._creatingScene) return;
    if (this._snippetFallbackOpen) this.closeSnippetFallback({ restoreFocus: false });
    if (this._newSceneOpen) this.closeNewSceneModal({ restoreFocus: false });
    if (this._exportOpen) return;
    const active = document.activeElement;
    this._exportPrevFocus = (active instanceof Element && typeof active.focus === 'function') ? active : null;
    this._exportOpen = true;
    this._outPathTouched = false;
    this._exportServerError = '';
    this._exportBackdrop.hidden = false;
    this._syncExportDefaultsFromScene({ preserveOutPath: false });
    this.setExportMode(EXPORT_MODES.includes(initialMode) ? initialMode : 'mp4');
    this._renderExportProgress();
    const firstTab = this._exportTabBtns.get(this._exportMode);
    if (firstTab) firstTab.focus();
  }

  closeExportCenter({ restoreFocus = true } = {}) {
    if (!this._exportOpen) return;
    this._exportOpen = false;
    this._exportBackdrop.hidden = true;
    if (restoreFocus && this._exportPrevFocus?.isConnected) {
      try {
        this._exportPrevFocus.focus();
      } catch {
        // ignore
      }
    }
    this._exportPrevFocus = null;
  }

  _syncExportDefaultsFromScene({ preserveOutPath = false } = {}) {
    const ctx = this.getSceneContext() || {};
    const sceneId = nfc(ctx.sceneId || 'scene').replace(/[^a-zA-Z0-9._-]/g, '_') || 'scene';
    const maxFrame = Math.max(0, (Number(ctx.durationInFrames) || 1) - 1);
    const curFrame = Math.max(0, Math.min(maxFrame, Math.round(Number(ctx.currentFrame) || 0)));

    this._exportWidthInput.value = String(Number(ctx.width) || 1920);
    this._exportHeightInput.value = String(Number(ctx.height) || 1080);
    this._exportFpsInput.value = String(Number(ctx.fps) || 60);
    this._exportStartInput.value = '0';
    this._exportStartInput.max = String(maxFrame);
    this._exportEndInput.value = String(maxFrame);
    this._exportEndInput.max = String(maxFrame);
    this._exportPngInput.value = String(curFrame);
    this._exportPngInput.max = String(maxFrame);
    this._exportRangeHint.textContent = t('exportCenter.rangeHint', { max: maxFrame });

    if (!preserveOutPath) {
      this._outPathTouched = false;
      let defaultFile;
      if (this._exportMode === 'png') {
        defaultFile = `renders/${sceneId}-f${curFrame}.png`;
      } else {
        const suffix = this._exportMode === 'section' ? '-section' : (this._exportMode === 'range' ? '-range' : '');
        defaultFile = `renders/${sceneId}${suffix}.mp4`;
      }
      this._exportOutInput.value = defaultFile;
    }

    const sections = Array.isArray(ctx.sections) ? ctx.sections : [];
    this._exportSectionSelect.textContent = '';
    if (sections.length === 0) {
      this._exportSectionSelect.disabled = true;
      this._exportNoSectionsMsg.hidden = false;
    } else {
      this._exportSectionSelect.disabled = false;
      this._exportNoSectionsMsg.hidden = true;
      sections.forEach((sec, idx) => {
        const rawName = nfc(sec?.name ?? '');
        const trimmedName = rawName.trim();
        const optVal = (rawName && rawName === trimmedName) ? rawName : String(sec?.index ?? idx);
        const optLabel = trimmedName || `section_${sec?.index ?? idx}`;
        const opt = makeEl('option', '', { value: optVal });
        const sf = Number.isInteger(sec?.startFrame) ? sec.startFrame : '?';
        const ef = Number.isInteger(sec?.endFrame) ? sec.endFrame : '?';
        opt.textContent = `${optLabel} (${sf}..${ef})`;
        this._exportSectionSelect.appendChild(opt);
      });
    }
  }

  setExportMode(mode) {
    if (!EXPORT_MODES.includes(mode)) return;
    this._exportMode = mode;
    this._exportServerError = '';
    for (const [m, btn] of this._exportTabBtns.entries()) {
      const active = m === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.setAttribute('tabindex', active ? '0' : '-1');
    }

    const isVideo = mode === 'mp4' || mode === 'section' || mode === 'range';
    this._exportOutField.hidden = mode === 'sidecars';
    this._exportVideoGrid.hidden = !isVideo;
    this._exportWidthWrap.hidden = mode !== 'mp4';
    this._exportHeightWrap.hidden = mode !== 'mp4';
    this._exportFpsWrap.hidden = mode !== 'mp4';
    this._exportChunksWrap.hidden = mode !== 'mp4';
    this._exportSectionField.hidden = mode !== 'section';
    this._exportRangeField.hidden = mode !== 'range';
    this._exportPngField.hidden = mode !== 'png';
    this._exportSidecarsField.hidden = mode !== 'sidecars';
    this._exportStartBtn.hidden = mode === 'sidecars';

    if (mode === 'png' || isVideo) {
      const targetExt = mode === 'png' ? '.png' : '.mp4';
      if (this._outPathTouched && this._exportOutInput.value.trim()) {
        this._exportOutInput.value = swapExportOutPathExtension(this._exportOutInput.value, targetExt);
      } else {
        const ctx = this.getSceneContext() || {};
        const sceneId = nfc(ctx.sceneId || 'scene').replace(/[^a-zA-Z0-9._-]/g, '_') || 'scene';
        const curFrame = Math.max(0, Math.round(Number(ctx.currentFrame) || 0));
        if (mode === 'png') {
          this._exportOutInput.value = `renders/${sceneId}-f${curFrame}.png`;
        } else {
          const suffix = mode === 'section' ? '-section' : (mode === 'range' ? '-range' : '');
          this._exportOutInput.value = `renders/${sceneId}${suffix}.mp4`;
        }
      }
    }

    this._validateExportForm();
  }

  _validateExportForm() {
    if (this._exportMode === 'sidecars') {
      this._exportErrorEl.hidden = true;
      this._exportErrorEl.textContent = '';
      return { ok: true, payload: null };
    }

    const ctx = this.getSceneContext() || {};
    const maxFrame = Math.max(0, (Number(ctx.durationInFrames) || 1) - 1);
    const showErr = (msg) => {
      this._exportErrorEl.hidden = false;
      this._exportErrorEl.textContent = msg;
      this._exportStartBtn.disabled = true;
      return { ok: false, error: msg, payload: null };
    };

    const requiredExt = this._exportMode === 'png' ? '.png' : '.mp4';
    const outCheck = normalizeExportOutPath(this._exportOutInput.value, requiredExt);
    if (!outCheck.ok) {
      const msg = outCheck.errorKey === 'exportCenter.errOutPathExt'
        ? t('exportCenter.errOutPathExt', { ext: requiredExt })
        : t('exportCenter.errOutPath');
      return showErr(msg);
    }

    let payload;
    if (this._exportMode === 'png') {
      const fNum = Number(this._exportPngInput.value);
      if (this._exportPngInput.value.trim() === '' || !Number.isInteger(fNum) || fNum < 0 || fNum > maxFrame) {
        return showErr(t('exportCenter.errFrameInvalid', { max: maxFrame }));
      }
      payload = { mode: 'thumbnail', frame: fNum };
      if (outCheck.value) payload.outPath = outCheck.value;
    } else {
      const rawCrf = this._exportCrfInput.value.trim();
      const crf = Number(rawCrf);
      if (rawCrf === '' || !Number.isInteger(crf) || crf < 0 || crf > 51) {
        return showErr(t('exportCenter.errCrf'));
      }
      const proxy = Number(this._exportProxySelect.value);
      payload = {
        mode: 'mp4',
        crf,
        proxy: Number.isFinite(proxy) && proxy >= 0.1 && proxy <= 1 ? proxy : 1,
      };
      if (outCheck.value) payload.outPath = outCheck.value;

      if (this._exportMode === 'mp4') {
        const w = Number(this._exportWidthInput.value);
        const h = Number(this._exportHeightInput.value);
        const fps = Number(this._exportFpsInput.value);
        if (!Number.isInteger(w) || w < 64 || w > 7680 || w % 2 !== 0 || !Number.isInteger(h) || h < 64 || h > 7680 || h % 2 !== 0) {
          return showErr(t('exportCenter.errDim'));
        }
        if (!Number.isInteger(fps) || fps < 1 || fps > 120) {
          return showErr(t('exportCenter.errFps'));
        }
        payload.width = w;
        payload.height = h;
        payload.fps = fps;
        if (this._exportChunksInput.checked) payload.chunks = true;
      } else if (this._exportMode === 'section') {
        const sections = Array.isArray(ctx.sections) ? ctx.sections : [];
        if (sections.length === 0 || !this._exportSectionSelect.value) {
          return showErr(t('exportCenter.noSections'));
        }
        payload.section = nfc(this._exportSectionSelect.value).trim();
      } else if (this._exportMode === 'range') {
        const rawS = this._exportStartInput.value.trim();
        const rawE = this._exportEndInput.value.trim();
        const s = Number(rawS);
        const e = Number(rawE);
        if (rawS === '' || rawE === '' || !Number.isInteger(s) || !Number.isInteger(e)) {
          return showErr(t('exportCenter.errRangeInt'));
        }
        if (s < 0 || e < 0 || s > maxFrame || e > maxFrame) {
          return showErr(t('exportCenter.errRangeBounds', { max: maxFrame }));
        }
        if (s > e) {
          return showErr(t('exportCenter.errRangeOrder'));
        }
        payload.startFrame = s;
        payload.endFrame = e;
      }
    }

    if (this._exportServerError) {
      this._exportErrorEl.hidden = false;
      this._exportErrorEl.textContent = this._exportServerError;
    } else {
      this._exportErrorEl.hidden = true;
      this._exportErrorEl.textContent = '';
    }
    this._exportStartBtn.disabled = this._renderBusy || this._exportSubmitting;
    return { ok: true, payload };
  }

  _setExportFeedback(text, isError = false) {
    this._exportProgressLabel.textContent = nfc(text);
    this._exportProgressLabel.classList.toggle('is-error', Boolean(isError));
  }

  updateRenderJob(job, busy = null) {
    if (job === null) {
      this._renderJob = null;
    } else if (job !== undefined) {
      const nextId = job.jobId ?? job.id ?? null;
      const curId = this._renderJob?.jobId ?? this._renderJob?.id ?? null;
      if (this._renderJob && nextId && curId && nextId === curId) {
        this._renderJob = { ...this._renderJob, ...job };
      } else {
        this._renderJob = { ...job };
      }
    }
    if (typeof busy === 'boolean') {
      this._renderBusy = busy;
    } else if (job === null) {
      this._renderBusy = false;
    } else if (job?.status) {
      this._renderBusy = job.status === 'running';
    }
    if (job?.status === 'completed' || job?.status === 'cancelled') {
      this._exportServerError = '';
    }
    this._renderExportProgress();
    if (this._exportOpen) {
      this._validateExportForm();
    }
  }

  _renderExportProgress() {
    const job = this._renderJob;
    const pct = job && Number.isFinite(job.progress)
      ? Math.max(0, Math.min(100, Math.round(job.progress * 100)))
      : (job?.status === 'completed' ? 100 : 0);
    this._exportProgressBar.style.width = `${pct}%`;
    this._exportProgressBar.setAttribute('aria-valuenow', String(pct));
    this._exportProgressBar.classList.toggle('is-error', job?.status === 'error');
    this._exportProgressBar.classList.toggle('is-done', job?.status === 'completed');
    this._exportCancelRenderBtn.hidden = !this._renderBusy;
    this._setExportFeedback(getSafeRenderStatusText(job), job?.status === 'error');
  }

  async _submitExport() {
    if (this._exportSubmitting || this._renderBusy) return;
    this._exportServerError = '';
    const check = this._validateExportForm();
    if (!check.ok || !check.payload) return;
    this._exportSubmitting = true;
    this._exportStartBtn.disabled = true;

    try {
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(check.payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = nfc(data.error || `HTTP ${res.status}`);
        const errText = t('exportCenter.rejected', { error: msg });
        this._exportServerError = errText;
        if (res.status === 409 && data.job) {
          this.updateRenderJob(data.job, true);
        }
        this._exportErrorEl.hidden = false;
        this._exportErrorEl.textContent = errText;
        this._setExportFeedback(errText, true);
        this.onStatus(errText, true);
        return;
      }
      this._exportServerError = '';
      this.updateRenderJob(data.job ?? { status: 'running', mode: check.payload.mode, progress: 0 }, true);
      this.onRenderStarted(data.job);
      this.onStatus(t('exportCenter.started', { out: nfc(data.job?.outPath || check.payload.mode) }));
    } catch (err) {
      const msg = nfc(err?.message || 'network error');
      const errText = t('exportCenter.rejected', { error: msg });
      this._exportServerError = errText;
      this._exportErrorEl.hidden = false;
      this._exportErrorEl.textContent = errText;
      this._setExportFeedback(errText, true);
    } finally {
      this._exportSubmitting = false;
      this._validateExportForm();
    }
  }

  async _cancelActiveRender() {
    if (this._cancellingRender) return;
    this._cancellingRender = true;
    this._exportCancelRenderBtn.disabled = true;
    try {
      const res = await fetch('/api/render/cancel', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this._setExportFeedback(t('exportCenter.progressError', { error: nfc(data.error || res.status) }), true);
        return;
      }
      this.updateRenderJob(data.job ?? { status: 'cancelled' }, false);
      this.onRenderCancelled(data.job);
    } catch (err) {
      this._setExportFeedback(t('exportCenter.progressError', { error: nfc(err?.message || 'error') }), true);
    } finally {
      this._cancellingRender = false;
      this._exportCancelRenderBtn.disabled = false;
    }
  }

  refreshI18n() {
    this._newSceneTitleEl.textContent = t('newScene.title');
    this._newSceneCloseBtn.setAttribute('aria-label', t('newScene.close'));
    this._newSceneTplLabel.textContent = t('newScene.templateLabel');
    this._newSceneNameLabel.textContent = t('newScene.nameLabel');
    this._newSceneNameInput.placeholder = t('newScene.namePlaceholder');
    this._newSceneDisplayTitleLabel.textContent = t('newScene.titleLabel');
    this._newSceneDisplayTitleInput.placeholder = t('newScene.titlePlaceholder');
    this._newSceneCancelBtn.textContent = t('newScene.cancel');
    this._newSceneSubmitBtn.textContent = this._creatingScene ? t('newScene.creating') : t('newScene.submit');
    this._renderTemplateCards();
    if (this._newSceneOpen) this._validateNewSceneLive();

    this._snippetFallbackTitle.textContent = t('hub.snippetFallbackTitle');
    this._snippetFallbackClose.setAttribute('aria-label', t('hub.snippetFallbackClose'));
    this._snippetFallbackDone.textContent = t('hub.snippetFallbackClose');
    this._snippetFallbackArea.setAttribute('aria-label', t('hub.snippetFallbackTitle'));

    this._exportTitleEl.textContent = t('exportCenter.title');
    this._exportCloseBtn.setAttribute('aria-label', t('exportCenter.close'));
    this._exportTabList.setAttribute('aria-label', t('exportCenter.tabsAria'));
    for (const [m, btn] of this._exportTabBtns.entries()) {
      btn.textContent = t(`exportCenter.mode.${m}`);
    }
    this._exportOutLabel.textContent = t('exportCenter.outPathLabel');
    this._exportOutInput.setAttribute('aria-label', t('exportCenter.outPathLabel'));
    this._exportCrfLabel.textContent = t('exportCenter.crfLabel');
    this._exportProxyLabel.textContent = t('exportCenter.proxyLabel');
    this._exportWidthLabel.textContent = t('exportCenter.widthLabel');
    this._exportHeightLabel.textContent = t('exportCenter.heightLabel');
    this._exportFpsLabel.textContent = t('exportCenter.fpsLabel');
    this._exportChunksLabel.textContent = t('exportCenter.chunksLabel');
    this._exportSectionLabel.textContent = t('exportCenter.sectionLabel');
    this._exportNoSectionsMsg.textContent = t('exportCenter.noSections');
    this._exportStartLabel.textContent = t('exportCenter.startFrameLabel');
    this._exportEndLabel.textContent = t('exportCenter.endFrameLabel');
    this._exportPngLabel.textContent = t('exportCenter.pngFrameLabel');
    this._exportSidecarsHint.textContent = t('exportCenter.sidecarsHint');
    this._exportExcalidrawBtn.textContent = t('exportCenter.exportExcalidraw');
    this._exportTimingsBtn.textContent = t('exportCenter.exportTimings');
    this._exportStartBtn.textContent = t('exportCenter.startBtn');
    this._exportCancelRenderBtn.textContent = t('exportCenter.cancelBtn');
    this._exportCloseFooterBtn.textContent = t('newScene.cancel');
    if (this._exportOpen) {
      const maxFrame = Math.max(0, (Number(this.getSceneContext()?.durationInFrames) || 1) - 1);
      this._exportRangeHint.textContent = t('exportCenter.rangeHint', { max: maxFrame });
      this._validateExportForm();
    }
    this._renderExportProgress();

    this.renderScenes();
    this._lastOutlinerSig = '';
    this.renderOutliner({ force: true });
    this.renderAssets();
  }

  dispose() {
    this.stopFoleyAudition();
    if (this._audioCtx) {
      try {
        this._audioCtx.close().catch(() => {});
      } catch {
        // ignore
      }
      this._audioCtx = null;
    }
    this._ac.abort();
    this._snippetFallback?.remove();
    this._newSceneBackdrop?.remove();
    this._exportBackdrop?.remove();
    if (this.panelRegistry) {
      for (const id of ['project-hub-scenes', 'project-hub-outliner', 'project-hub-assets', 'new-scene-modal', 'export-center-modal']) {
        this.panelRegistry.unregister(id);
      }
    }
  }
}

export default {
  ProjectHubController,
  validateSceneNameInput,
};
