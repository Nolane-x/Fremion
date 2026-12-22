/**
 * Fremion Browser Studio v4 — Character Director Panel Controller
 *
 * Pure browser ESM:
 * - Zero external URLs, strict deterministic state (zero wall-clock or random calls), zero banned serif fonts.
 * - Strict .normalize('NFC') across labels, categories, and search queries.
 * - XSS-safe DOM creation (exclusively textContent / createElement, zero innerHTML).
 */

import {
  VALID_CHARACTER_FPS,
  CHARACTER_EXPRESSIONS,
  PoseActionLibrary,
  applyPosePreset,
  playCharacterAction,
} from '/src/index.js';
import { t as studioT } from '/i18n.js';

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function isStickCharacterRig(node) {
  if (!node || typeof node !== 'object') return false;
  return (
    node.type === 'StickCharacterRig'
    || node.constructor?.name === 'StickCharacterRig'
    || typeof node.setIkTarget === 'function'
  );
}

export function detectStickCharacterRigs(stage) {
  const rigs = [];
  if (!stage) return rigs;
  const visited = new WeakSet();

  const walk = (node) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);

    if (node.id !== 'stage_root' && node.id !== 'stage_hud' && isStickCharacterRig(node)) {
      rigs.push(node);
    }

    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) {
        walk(pNode);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child);
      }
    }
  };

  walk(stage.root);
  walk(stage.hud);
  return rigs;
}

export class CharacterPanelController {
  constructor(opts = {}) {
    if (!opts || typeof opts !== 'object' || !opts.container) {
      throw new TypeError('CharacterPanelController requires a container element');
    }
    this.container = opts.container;
    this.getStage = typeof opts.getStage === 'function' ? opts.getStage : (() => opts.stage ?? null);
    this.getTimeline = typeof opts.getTimeline === 'function' ? opts.getTimeline : (() => opts.timeline ?? null);
    this.getCurrentTime = typeof opts.getCurrentTime === 'function' ? opts.getCurrentTime : (() => 0);

    this.onSelectRig = opts.onSelectRig ?? (() => {});
    this.onChangeFps = opts.onChangeFps ?? (() => {});
    this.onChangeExpression = opts.onChangeExpression ?? (() => {});
    this.onApplyPose = opts.onApplyPose ?? (() => {});
    this.onPreviewAction = opts.onPreviewAction ?? null;
    this.onClearPreview = opts.onClearPreview ?? null;
    this.onBeforeScheduleAction = opts.onBeforeScheduleAction ?? null;
    this.onScheduleAction = opts.onScheduleAction ?? (() => {});
    this.onClearIk = opts.onClearIk ?? (() => {});
    this.onRender = opts.onRender ?? (() => {});
    this.onStatus = opts.onStatus ?? (() => {});
    this._t = typeof opts.t === 'function' ? opts.t : studioT;

    this.library = opts.library ?? new PoseActionLibrary({
      baseUrl: opts.baseUrl ?? null,
      registry: opts.registry ?? null,
      fetchFn: opts.fetchFn ?? null,
    });

    this._rigs = [];
    this._selectedRigId = null;
    this._category = 'all';
    this._query = '';
    this._loaded = false;
    this._loadPromise = null;
    this._loadError = null;
    this._destroyed = false;
    this._ac = new AbortController();

    this._els = {};
    this._buildDom();
    this.refresh();
  }

  _buildDom() {
    this.container.textContent = '';
    const sig = this._ac.signal;

    const root = document.createElement('div');
    root.className = 'fm-char-root';

    // 1. Rig selector + Clear IK
    const rigRow = document.createElement('div');
    rigRow.className = 'fm-char-row';

    const rigLabel = document.createElement('label');
    rigLabel.className = 'fm-char-label';
    rigLabel.textContent = nfc(this._t('char.rig'));

    const rigSelect = document.createElement('select');
    rigSelect.className = 'fm-select fm-char-select';
    rigSelect.dataset.charControl = 'rig-select';
    rigSelect.setAttribute('aria-label', nfc(this._t('char.rig')));
    rigSelect.addEventListener('change', () => {
      this._selectedRigId = nfc(rigSelect.value) || null;
      const rig = this.getSelectedRig();
      this._syncRigControls(rig);
      this.onSelectRig(rig);
    }, { signal: sig });

    const clearIkBtn = document.createElement('button');
    clearIkBtn.type = 'button';
    clearIkBtn.className = 'fm-btn fm-btn-xs';
    clearIkBtn.dataset.charControl = 'clear-ik';
    clearIkBtn.textContent = nfc(this._t('char.clearIk'));
    clearIkBtn.addEventListener('click', () => {
      const rig = this.getSelectedRig();
      if (!rig) return;
      if (typeof rig.clearIk === 'function') {
        rig.clearIk();
      } else if (typeof rig.setIkTarget === 'function') {
        for (const limb of ['handL', 'handR', 'footL', 'footR']) {
          rig.setIkTarget(limb, null);
        }
      }
      if (typeof rig.setHeadLookAt === 'function') {
        rig.setHeadLookAt(null);
      } else if (typeof rig.headLookAt === 'function') {
        rig.headLookAt(null);
      }
      this.onClearIk(rig);
      this.onRender();
      this.onStatus(`Cleared IK on ${nfc(rig.id)}`);
    }, { signal: sig });

    rigRow.appendChild(rigLabel);
    rigRow.appendChild(rigSelect);
    rigRow.appendChild(clearIkBtn);
    root.appendChild(rigRow);

    // 2. Live characterFps cadence toggle (12 | 24 | 30 | 45 | 60)
    const fpsRow = document.createElement('div');
    fpsRow.className = 'fm-char-row';

    const fpsLabel = document.createElement('span');
    fpsLabel.className = 'fm-char-label';
    fpsLabel.textContent = nfc(this._t('char.fps'));

    const fpsGroup = document.createElement('div');
    fpsGroup.className = 'fm-char-fps-group';
    fpsGroup.setAttribute('role', 'group');
    fpsGroup.setAttribute('aria-label', nfc(this._t('char.fps')));

    const fpsButtons = new Map();
    for (const fpsVal of VALID_CHARACTER_FPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fm-btn fm-btn-xs fm-char-fps-btn';
      btn.dataset.charFps = String(fpsVal);
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = String(fpsVal);
      btn.addEventListener('click', () => {
        const rig = this.getSelectedRig();
        if (!rig) return;
        if (typeof rig.setCharacterFps === 'function') {
          rig.setCharacterFps(fpsVal);
        } else {
          rig.characterFps = fpsVal;
          rig.fpsStep = fpsVal;
        }
        this._syncFpsButtons(fpsVal);
        this.onChangeFps(rig, fpsVal);
        this.onRender();
        this.onStatus(`${nfc(rig.id)} cadence -> ${fpsVal}fps`);
      }, { signal: sig });
      fpsButtons.set(fpsVal, btn);
      fpsGroup.appendChild(btn);
    }

    fpsRow.appendChild(fpsLabel);
    fpsRow.appendChild(fpsGroup);
    root.appendChild(fpsRow);

    // 3. Expression selector
    const exprRow = document.createElement('div');
    exprRow.className = 'fm-char-row';

    const exprLabel = document.createElement('label');
    exprLabel.className = 'fm-char-label';
    exprLabel.textContent = nfc(this._t('char.expr'));

    const exprSelect = document.createElement('select');
    exprSelect.className = 'fm-select fm-char-select';
    exprSelect.dataset.charControl = 'expression-select';
    exprSelect.setAttribute('aria-label', nfc(this._t('char.expr')));
    for (const exprName of CHARACTER_EXPRESSIONS) {
      const opt = document.createElement('option');
      opt.value = exprName;
      opt.textContent = nfc(exprName);
      exprSelect.appendChild(opt);
    }
    exprSelect.addEventListener('change', () => {
      const rig = this.getSelectedRig();
      const expr = nfc(exprSelect.value);
      if (!rig || !expr) return;
      if (typeof rig.setExpression === 'function') {
        rig.setExpression(expr, { showExpression: true });
      } else {
        rig.expression = expr;
        rig.showExpression = true;
      }
      this.onChangeExpression(rig, expr);
      this.onRender();
      this.onStatus(`${nfc(rig.id)} expression -> ${expr}`);
    }, { signal: sig });

    exprRow.appendChild(exprLabel);
    exprRow.appendChild(exprSelect);
    root.appendChild(exprRow);

    // 4. Category filter + NFC text search
    const filterRow = document.createElement('div');
    filterRow.className = 'fm-char-filter-col';

    const catSelect = document.createElement('select');
    catSelect.className = 'fm-select';
    catSelect.dataset.charControl = 'category-select';
    catSelect.setAttribute('aria-label', nfc(this._t('char.allCategories')));
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = nfc(this._t('char.allCategories'));
    catSelect.appendChild(allOpt);
    catSelect.addEventListener('change', () => {
      this._category = nfc(catSelect.value) || 'all';
      this._renderLibraryList();
    }, { signal: sig });

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'fm-input';
    searchInput.dataset.charControl = 'search-input';
    searchInput.setAttribute('aria-label', nfc(this._t('char.searchPlaceholder')));
    searchInput.placeholder = nfc(this._t('char.searchPlaceholder'));
    searchInput.addEventListener('input', () => {
      this._query = nfc(searchInput.value);
      this._renderLibraryList();
    }, { signal: sig });

    filterRow.appendChild(catSelect);
    filterRow.appendChild(searchInput);
    root.appendChild(filterRow);

    // 5. Empty rig hint + Library status + Scrollable drawer
    const emptyHint = document.createElement('div');
    emptyHint.className = 'fm-char-empty';
    emptyHint.dataset.charEmpty = 'true';
    emptyHint.textContent = nfc(this._t('char.noRigs'));
    emptyHint.hidden = true;
    root.appendChild(emptyHint);

    const libraryDrawer = document.createElement('div');
    libraryDrawer.className = 'fm-char-library';
    libraryDrawer.dataset.charLibrary = 'true';
    root.appendChild(libraryDrawer);

    this.container.appendChild(root);

    this._els = {
      root,
      rigLabel,
      rigSelect,
      clearIkBtn,
      fpsLabel,
      fpsGroup,
      fpsButtons,
      exprLabel,
      exprSelect,
      catSelect,
      searchInput,
      emptyHint,
      libraryDrawer,
    };
  }

  refreshI18n() {
    if (this._destroyed || !this._els.root) return;
    if (this._els.rigLabel) this._els.rigLabel.textContent = nfc(this._t('char.rig'));
    if (this._els.rigSelect) this._els.rigSelect.setAttribute('aria-label', nfc(this._t('char.rig')));
    if (this._els.clearIkBtn) this._els.clearIkBtn.textContent = nfc(this._t('char.clearIk'));
    if (this._els.fpsLabel) this._els.fpsLabel.textContent = nfc(this._t('char.fps'));
    if (this._els.fpsGroup) this._els.fpsGroup.setAttribute('aria-label', nfc(this._t('char.fps')));
    if (this._els.exprLabel) this._els.exprLabel.textContent = nfc(this._t('char.expr'));
    if (this._els.exprSelect) this._els.exprSelect.setAttribute('aria-label', nfc(this._t('char.expr')));
    if (this._els.catSelect) {
      this._els.catSelect.setAttribute('aria-label', nfc(this._t('char.allCategories')));
      const firstOpt = this._els.catSelect.querySelector('option[value="all"]');
      if (firstOpt) firstOpt.textContent = nfc(this._t('char.allCategories'));
    }
    if (this._els.searchInput) {
      const ph = nfc(this._t('char.searchPlaceholder'));
      this._els.searchInput.setAttribute('aria-label', ph);
      this._els.searchInput.placeholder = ph;
    }
    if (this._els.emptyHint) {
      this._els.emptyHint.textContent = nfc(this._t('char.noRigs'));
    }
    if (this._rigs.length === 0 && this._els.rigSelect?.options?.[0]?.value === '') {
      this._els.rigSelect.options[0].textContent = nfc(this._t('char.none'));
    }
    this._renderLibraryList();
  }

  async loadLibrary({ verifySha256 = false } = {}) {
    if (this._destroyed) return null;
    if (this._loaded) {
      return {
        poses: this.library.listPoses(),
        actions: this.library.listActions(),
      };
    }
    if (this._loadPromise) return this._loadPromise;

    this._loadError = null;
    this._loadPromise = this.library.loadAll({ verifySha256 })
      .then((res) => {
        if (this._destroyed) return null;
        this._loaded = true;
        this._populateCategoryOptions();
        this._renderLibraryList();
        return res;
      })
      .catch((err) => {
        this._loadPromise = null;
        if (this._destroyed) return null;
        this._loadError = err;
        this._renderLibraryList();
        this.onStatus(`Character library error: ${err?.message || 'load failed'}`, true);
        throw err;
      });

    return this._loadPromise;
  }

  _populateCategoryOptions() {
    const catSelect = this._els.catSelect;
    if (!catSelect) return;

    const categories = new Set();
    for (const p of this.library.listPoses()) {
      if (p.category) categories.add(nfc(p.category));
    }
    for (const a of this.library.listActions()) {
      if (a.category) categories.add(nfc(a.category));
    }
    const sorted = Array.from(categories).sort((a, b) => a.localeCompare(b, 'vi'));

    const prev = this._category;
    catSelect.textContent = '';

    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = nfc(this._t('char.allCategories'));
    catSelect.appendChild(allOpt);

    for (const cat of sorted) {
      const opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = cat;
      catSelect.appendChild(opt);
    }

    if (prev !== 'all' && categories.has(prev)) {
      catSelect.value = prev;
      this._category = prev;
    } else {
      catSelect.value = 'all';
      this._category = 'all';
    }
  }

  getSelectedRig() {
    if (this._rigs.length === 0) return null;
    if (this._selectedRigId) {
      const found = this._rigs.find((r) => nfc(r.id) === this._selectedRigId);
      if (found) return found;
    }
    return this._rigs[0] ?? null;
  }

  setSelectedRig(rigId) {
    const norm = nfc(rigId);
    const match = this._rigs.find((r) => nfc(r.id) === norm);
    this._selectedRigId = match ? nfc(match.id) : (this._rigs[0] ? nfc(this._rigs[0].id) : null);
    if (this._els.rigSelect && this._selectedRigId) {
      this._els.rigSelect.value = this._selectedRigId;
    }
    this._syncRigControls(this.getSelectedRig());
    return this.getSelectedRig();
  }

  _syncFpsButtons(activeFps) {
    for (const [fpsVal, btn] of this._els.fpsButtons.entries()) {
      const isMatch = fpsVal === activeFps;
      btn.setAttribute('aria-pressed', String(isMatch));
      btn.classList.toggle('is-active', isMatch);
    }
  }

  _syncRigControls(rig) {
    const hasRig = Boolean(rig);
    if (this._els.rigSelect) this._els.rigSelect.disabled = !hasRig;
    if (this._els.clearIkBtn) this._els.clearIkBtn.disabled = !hasRig;
    if (this._els.exprSelect) this._els.exprSelect.disabled = !hasRig;
    for (const btn of this._els.fpsButtons.values()) {
      btn.disabled = !hasRig;
    }
    if (this._els.emptyHint) {
      this._els.emptyHint.hidden = hasRig;
    }

    if (!rig) {
      this._syncFpsButtons(null);
      return;
    }
    const fps = Number.isFinite(rig.characterFps)
      ? rig.characterFps
      : (Number.isFinite(rig.fpsStep) ? rig.fpsStep : 60);
    this._syncFpsButtons(fps);
    if (this._els.exprSelect && typeof rig.expression === 'string') {
      const normExpr = nfc(rig.expression);
      if (CHARACTER_EXPRESSIONS.includes(normExpr)) {
        this._els.exprSelect.value = normExpr;
      }
    }
  }

  refresh({ stage = null } = {}) {
    if (this._destroyed) return;
    const targetStage = stage ?? this.getStage();
    this._rigs = detectStickCharacterRigs(targetStage);

    const rigSelect = this._els.rigSelect;
    if (rigSelect) {
      const prevId = this._selectedRigId;
      rigSelect.textContent = '';
      if (this._rigs.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = nfc(this._t('char.none'));
        rigSelect.appendChild(opt);
        this._selectedRigId = null;
      } else {
        for (const rig of this._rigs) {
          const rid = nfc(rig.id || 'rig');
          const opt = document.createElement('option');
          opt.value = rid;
          opt.textContent = rid;
          rigSelect.appendChild(opt);
        }
        const keep = prevId && this._rigs.some((r) => nfc(r.id) === prevId);
        this._selectedRigId = keep ? prevId : nfc(this._rigs[0].id || 'rig');
        rigSelect.value = this._selectedRigId;
      }
    }

    this._syncRigControls(this.getSelectedRig());
    this._renderLibraryList();
  }

  _getFilteredAssets() {
    const filterOpts = {};
    if (this._category && this._category !== 'all') {
      filterOpts.category = this._category;
    }
    if (this._query && this._query.trim()) {
      filterOpts.query = nfc(this._query).trim();
    }
    return {
      poses: this.library.listPoses(filterOpts),
      actions: this.library.listActions(filterOpts),
    };
  }

  _renderLibraryList() {
    const drawer = this._els.libraryDrawer;
    if (!drawer || this._destroyed) return;
    drawer.textContent = '';

    if (this._loadError) {
      const errEl = document.createElement('div');
      errEl.className = 'fm-char-empty';
      errEl.textContent = nfc(this._loadError.message || this._t('char.loadError'));
      drawer.appendChild(errEl);
      return;
    }

    if (!this._loaded) {
      const loadingEl = document.createElement('div');
      loadingEl.className = 'fm-char-empty';
      loadingEl.textContent = nfc(this._t('char.loading'));
      drawer.appendChild(loadingEl);
      return;
    }

    const { poses, actions } = this._getFilteredAssets();
    const rig = this.getSelectedRig();
    const frag = document.createDocumentFragment();

    const makeSubheading = (labelText, count) => {
      const h = document.createElement('div');
      h.className = 'fm-char-subhead';
      h.textContent = `${nfc(labelText)} (${count})`;
      return h;
    };

    frag.appendChild(makeSubheading(this._t('char.poses'), poses.length));
    for (const pose of poses) {
      const card = document.createElement('div');
      card.className = 'fm-char-card';
      card.dataset.poseId = pose.id;

      const title = document.createElement('div');
      title.className = 'fm-char-card-title';
      title.textContent = nfc(pose.name);

      const meta = document.createElement('div');
      meta.className = 'fm-char-card-meta';
      meta.textContent = `${nfc(pose.category)} · ${nfc(pose.expression)}`;

      const btnRow = document.createElement('div');
      btnRow.className = 'fm-char-card-actions';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'fm-btn fm-btn-xs';
      applyBtn.dataset.charAction = 'apply-pose';
      applyBtn.dataset.poseId = pose.id;
      applyBtn.disabled = !rig;
      applyBtn.textContent = nfc(this._t('char.applyPose'));
      applyBtn.addEventListener('click', () => {
        if (this._destroyed) return;
        const activeRig = this.getSelectedRig();
        if (!activeRig) return;
        this.onClearPreview?.();
        applyPosePreset(activeRig, pose.id, { library: this.library });
        this._syncRigControls(activeRig);
        this.onApplyPose(activeRig, pose);
        this.onRender();
        this.onStatus(`Applied pose ${nfc(pose.id)} -> ${nfc(activeRig.id)}`);
      });

      btnRow.appendChild(applyBtn);
      card.appendChild(title);
      card.appendChild(meta);
      card.appendChild(btnRow);
      frag.appendChild(card);
    }

    frag.appendChild(makeSubheading(this._t('char.actions'), actions.length));
    for (const action of actions) {
      const card = document.createElement('div');
      card.className = 'fm-char-card';
      card.dataset.actionId = action.id;

      const title = document.createElement('div');
      title.className = 'fm-char-card-title';
      title.textContent = nfc(action.name);

      const meta = document.createElement('div');
      meta.className = 'fm-char-card-meta';
      meta.textContent = `${nfc(action.category)} · ${action.durationSec}s · ${action.defaultFps}fps`;

      const btnRow = document.createElement('div');
      btnRow.className = 'fm-char-card-actions';

      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'fm-btn fm-btn-xs';
      previewBtn.dataset.charAction = 'preview-action';
      previewBtn.dataset.actionId = action.id;
      previewBtn.disabled = !rig;
      previewBtn.textContent = nfc(this._t('char.previewAction'));
      previewBtn.addEventListener('click', () => {
        if (this._destroyed) return;
        const activeRig = this.getSelectedRig();
        if (!activeRig) return;
        if (typeof this.onPreviewAction === 'function') {
          this.onPreviewAction(activeRig, action);
        } else {
          const tl = this.getTimeline();
          if (tl) {
            if (activeRig._initialState && typeof activeRig.resetToInitialState === 'function') {
              activeRig.resetToInitialState();
            }
            const at = Math.max(0, Number(this.getCurrentTime()) || 0);
            playCharacterAction(activeRig, tl, action.id, { at, library: this.library });
            if (activeRig._initialState && typeof activeRig.captureInitialState === 'function') {
              activeRig.captureInitialState();
            }
            tl.bake?.();
            this.onRender();
          }
        }
        this.onStatus(`Previewing ${nfc(action.id)} on ${nfc(activeRig.id)}`);
      });

      const scheduleBtn = document.createElement('button');
      scheduleBtn.type = 'button';
      scheduleBtn.className = 'fm-btn fm-btn-xs fm-btn-primary';
      scheduleBtn.dataset.charAction = 'schedule-action';
      scheduleBtn.dataset.actionId = action.id;
      scheduleBtn.disabled = !rig;
      scheduleBtn.textContent = nfc(this._t('char.scheduleAction'));
      scheduleBtn.addEventListener('click', () => {
        if (this._destroyed) return;
        const activeRig = this.getSelectedRig();
        const tl = this.getTimeline();
        if (!activeRig || !tl) return;
        this.onClearPreview?.();
        const beforeCtx = this.onBeforeScheduleAction?.(activeRig, action);
        if (activeRig._initialState && typeof activeRig.resetToInitialState === 'function') {
          activeRig.resetToInitialState();
        }
        const at = Math.max(0, Number(this.getCurrentTime()) || 0);
        const res = playCharacterAction(activeRig, tl, action.id, { at, library: this.library });
        if (activeRig._initialState && typeof activeRig.captureInitialState === 'function') {
          activeRig.captureInitialState();
        }
        tl.bake?.();
        this.onScheduleAction(activeRig, action, res, beforeCtx);
        this.onRender();
        this.onStatus(`Scheduled ${nfc(action.id)} @ ${at.toFixed(2)}s`);
      });

      btnRow.appendChild(previewBtn);
      btnRow.appendChild(scheduleBtn);
      card.appendChild(title);
      card.appendChild(meta);
      card.appendChild(btnRow);
      frag.appendChild(card);
    }

    if (poses.length === 0 && actions.length === 0) {
      const emptyFilter = document.createElement('div');
      emptyFilter.className = 'fm-char-empty';
      emptyFilter.textContent = nfc(this._t('char.noFilterMatch'));
      frag.appendChild(emptyFilter);
    }

    drawer.appendChild(frag);
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._ac.abort();
    this._rigs = [];
    this._els = {};
    if (this.container) {
      this.container.textContent = '';
    }
  }

  dispose() {
    this.destroy();
  }
}

export default {
  CharacterPanelController,
  detectStickCharacterRigs,
};
