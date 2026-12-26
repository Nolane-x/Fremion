/**
 * Fremion Studio — Wave 12 System 3: Camera Director Workspace UI & Interactive Stage Overlay (`W12-M6`, `ADR-060`)
 *
 * Pure browser-safe ESM, safe DOM creation, Obsidian Editorial CSS classes in `w12.css`,
 * deterministic integer-frame evaluation, and 1:1 bilingual NFC localization.
 */

import { t, normalizeNfc } from '/i18n.js';
import {
  CAMERA_PRESETS,
  ALLOWED_ASPECT_RATIOS,
  ASPECT_RATIO_VALUES,
  ALLOWED_TRACKING_MODES,
  ALLOWED_PATH_MODES,
  ALLOWED_SHOT_TRANSITIONS,
  ALLOWED_PROJECTIONS,
  ALLOWED_3D_CONTROL_MODES,
  FOCAL_MIN_MM,
  FOCAL_MAX_MM,
  FOV_MIN_DEG,
  FOV_MAX_DEG,
  NEAR_MIN,
  NEAR_MAX,
  FAR_MAX,
  ZOOM_MIN,
  ZOOM_MAX,
  createDefaultCameraSidecar,
  sampleCameraPathPolyline,
  evaluateCameraSidecarAtFrame,
  applyCameraSidecarWithSampling,
  restoreStageCameraBase,
  restoreStageCameraBaseIfActive,
  focalMmToHorizontalFovDeg,
  collectStageCamera3dNodes,
  collectStageTargetNodes,
  validateCameraSidecar,
} from '/src/studio/w12/sidecars/camera-sidecar.js';

const EASING_CHOICES = Object.freeze([
  'linear',
  'power2.in',
  'power2.out',
  'power2.inOut',
  'power3.in',
  'power3.out',
  'power3.inOut',
  'power4.out',
  'power4.inOut',
  'expo.out',
  'expo.inOut',
  'sine.inOut',
  'back.out',
]);

const DEFAULT_STAGE_W = 1920;
const DEFAULT_STAGE_H = 1080;

function nfc(v) {
  return normalizeNfc(v);
}

function round(v, d = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** d;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function radToDeg(rad) {
  return round((Number(rad) || 0) * (180 / Math.PI), 2);
}

function degToRad(deg) {
  return (Number(deg) || 0) * (Math.PI / 180);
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

function el(tag, className = '', attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (v === true) node.setAttribute(k, '');
    else if (k === 'text') node.textContent = nfc(v);
    else node.setAttribute(k, String(v));
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function screenToWorldWithMatrix(m, sx, sy) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return { x: 0, y: 0 };
  const dx = sx - e;
  const dy = sy - f;
  return {
    x: (d * dx - c * dy) / det,
    y: (-b * dx + a * dy) / det,
  };
}

function worldToScreenWithMatrix(m, wx, wy) {
  const [a, b, c, d, e, f] = m;
  return {
    x: a * wx + c * wy + e,
    y: b * wx + d * wy + f,
  };
}

function trapModalTab(dialogEl, ev) {
  if (!dialogEl || ev.key !== 'Tab') return;
  const focusables = Array.from(dialogEl.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'))
    .filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey) {
    if (active === first || !dialogEl.contains(active)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (active === last || !dialogEl.contains(active)) {
    ev.preventDefault();
    first.focus();
  }
}

export class CameraPanelController {
  constructor(opts = {}) {
    this.panelRegistry = opts.panelRegistry ?? null;
    this.buildHeaders = opts.buildHeaders ?? (() => ({ 'Content-Type': 'application/json' }));
    this.getStage = opts.getStage ?? (() => null);
    this.getCurrentFrame = opts.getCurrentFrame ?? (() => 0);
    this.getFps = opts.getFps ?? (() => 60);
    this.getDurationInFrames = opts.getDurationInFrames ?? (() => 300);
    this.seekToFrame = opts.seekToFrame ?? (() => {});
    this._hasRenderStage = typeof opts.renderStage === 'function';
    this.renderStage = this._hasRenderStage ? opts.renderStage : (() => {});
    this.stageScaleBoxEl = opts.stageScaleBoxEl ?? document.getElementById('stage-scale-box');
    this.onStatus = opts.onStatus ?? (() => {});
    this.onClose = typeof opts.onClose === 'function' ? opts.onClose : null;
    this.hasTopmostOverlay = typeof opts.hasTopmostOverlay === 'function' ? opts.hasTopmostOverlay : null;

    this._ac = new AbortController();
    this._loadSeq = 0;
    this._isModalOpen = false;
    this._isWorkspaceActive = false;
    this._workspaceHostEl = null;
    this._prevOverlayVisibleBeforeWorkspace = null;
    this._activeTab = 'cameras';
    this._overlayVisible = false;
    this._doc = createDefaultCameraSidecar(0);
    this._restoreFocusEl = null;
    this._confirmMode = null; // null | 'reset' | 'delete-camera' | 'delete-kf:<id>' | 'delete-shot:<id>'
    this._confirmReturnFocusId = null;
    this._dragState = null;

    this._buildOverlay();
    this._mountTriggerButton();
    this._buildModal();
    this._registerPanel();
    this._bindEvents();
  }

  _stageDims() {
    const stage = this.getStage();
    const width = Number.isFinite(stage?.width) && stage.width > 0 ? stage.width : DEFAULT_STAGE_W;
    const height = Number.isFinite(stage?.height) && stage.height > 0 ? stage.height : DEFAULT_STAGE_H;
    return { width, height };
  }

  _currentTimeSec() {
    const fps = this.getFps();
    return Number.isFinite(fps) && fps > 0 ? this.getCurrentFrame() / fps : 0;
  }

  _getCameraMatrix() {
    const stage = this.getStage();
    const { width, height } = this._stageDims();
    const cam = stage?.camera;
    if (cam && !cam.isMultiCamera && typeof cam.getTransformMatrix === 'function') {
      return cam.getTransformMatrix(width, height, this._currentTimeSec(), 1);
    }
    return [1, 0, 0, 1, width * 0.5, height * 0.5];
  }

  _syncStageAndOverlay() {
    if (this._hasRenderStage) {
      // Studio's renderCurrentFrame() invokes cameraPanel.renderOverlay() once.
      this.renderStage();
    } else {
      this.renderOverlay();
    }
  }

  _mountTriggerButton() {
    const inspectorPanel = document.getElementById('right-panel-inspector');
    if (!inspectorPanel) return;
    const existingOpen = document.getElementById('w12-open-camera-director-btn');
    if (existingOpen) {
      this._openBtn = existingOpen;
      this._overlayQuickBtn = document.getElementById('w12-toggle-camera-overlay-btn');
      this._launchWrap = existingOpen.closest('.fm-w12-cam-launch-wrap');
      return;
    }
    const wrap = el('div', 'fm-panel-section fm-w12-cam-launch-wrap');
    const btn = el('button', 'fm-w12-btn fm-w12-btn-block', {
      id: 'w12-open-camera-director-btn',
      type: 'button',
      text: t('w12.cam.title'),
    });
    const overlayQuick = el('button', 'fm-w12-btn fm-w12-btn-block', {
      id: 'w12-toggle-camera-overlay-btn',
      type: 'button',
      text: this._overlayVisible ? t('w12.cam.overlayHide') : t('w12.cam.overlayToggle'),
    });
    wrap.appendChild(btn);
    wrap.appendChild(overlayQuick);
    const afterEl = document.getElementById('gizmo-section');
    if (afterEl && afterEl.nextSibling) {
      inspectorPanel.insertBefore(wrap, afterEl.nextSibling);
    } else {
      inspectorPanel.appendChild(wrap);
    }
    this._launchWrap = wrap;
    this._openBtn = btn;
    this._overlayQuickBtn = overlayQuick;
  }

  get isOpen() {
    return this._isModalOpen || this._isWorkspaceActive;
  }

  get isModalOpen() {
    return this._isModalOpen;
  }

  get isWorkspaceActive() {
    return this._isWorkspaceActive;
  }

  getRestoreFocusTarget() {
    return this._restoreFocusEl;
  }

  setRestoreFocusTarget(el) {
    this._restoreFocusEl = el || null;
  }

  get overlayVisible() {
    return this._overlayVisible;
  }

  get cameraDoc() {
    return this._doc;
  }

  _activeCamera() {
    const cams = Array.isArray(this._doc?.cameras) ? this._doc.cameras : [];
    if (cams.length === 0) return null;
    return cams.find((c) => c.id === this._doc.activeCameraId) || cams[0];
  }

  _isMultiCameraStage() {
    return Boolean(this.getStage()?.camera?.isMultiCamera === true);
  }

  _parseNumberInput(inputEl, { label, min = -Infinity, max = Infinity, integer = false } = {}) {
    const raw = String(inputEl?.value ?? '').trim();
    const num = raw === '' ? Number.NaN : Number(raw);
    const valid = raw !== ''
      && Number.isFinite(num)
      && (!integer || Number.isInteger(num))
      && num >= min
      && num <= max;
    if (!valid) {
      inputEl?.setAttribute('aria-invalid', 'true');
      inputEl?.focus?.();
      this.onStatus(t('w12.cam.invalidNumber', { field: label }), 'error');
      return { ok: false, value: null };
    }
    inputEl?.removeAttribute('aria-invalid');
    return { ok: true, value: Object.is(num, -0) ? 0 : num };
  }

  _setConfirm(mode, returnFocusId = null) {
    this._confirmMode = mode;
    this._confirmReturnFocusId = returnFocusId;
  }

  _clearConfirmAndRestoreFocus() {
    const returnId = this._confirmReturnFocusId;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;
    if (returnId) {
      const target = document.getElementById(returnId);
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
    }
  }

  _buildOverlay() {
    const { width, height } = this._stageDims();
    this._overlaySvg = svgEl('svg', {
      id: 'w12-camera-path-overlay',
      class: 'fm-w12-cam-overlay',
      viewBox: `0 0 ${width} ${height}`,
      'aria-label': t('w12.cam.overlayAria'),
      role: 'img',
    });
    this._overlaySvg.setAttribute('hidden', '');
    if (this.stageScaleBoxEl) {
      this.stageScaleBoxEl.appendChild(this._overlaySvg);
    }
  }

  _buildModal() {
    this._backdrop = el('div', 'fm-w12-modal-backdrop', { id: 'w12-cam-backdrop', hidden: true });
    this._dialog = el('div', 'fm-w12-modal fm-w12-cam-modal', {
      id: 'w12-cam-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-cam-title',
    });

    const header = el('div', 'fm-w12-cam-header');
    this._titleEl = el('h2', 'fm-w12-cam-title', { id: 'w12-cam-title', text: t('w12.cam.title') });

    const tabs = el('div', 'fm-w12-lib-tabs', { role: 'tablist' });
    this._tabBtns = {};
    for (const [id, key] of [
      ['cameras', 'w12.cam.tabCameras'],
      ['keyframes', 'w12.cam.tabKeyframes'],
      ['shots', 'w12.cam.tabShots'],
      ['3d', 'w12.cam.tab3d'],
    ]) {
      const btn = el('button', `fm-w12-lib-tab${id === 'cameras' ? ' is-active' : ''}`, {
        id: `w12-cam-tab-${id}`,
        type: 'button',
        role: 'tab',
        'aria-selected': String(id === 'cameras'),
        text: t(key),
      });
      btn.addEventListener('click', () => this._setTab(id));
      this._tabBtns[id] = btn;
      tabs.appendChild(btn);
    }

    this._closeBtn = el('button', 'fm-w12-btn', {
      id: 'w12-cam-close-btn',
      type: 'button',
      'aria-label': t('w12.cam.close'),
      text: '×',
    });

    header.appendChild(this._titleEl);
    header.appendChild(tabs);
    header.appendChild(this._closeBtn);

    this._topBar = el('div', 'fm-w12-cam-topbar');
    this._bodyEl = el('div', 'fm-w12-cam-body', { id: 'w12-cam-body' });

    this._dialog.appendChild(header);
    this._dialog.appendChild(this._topBar);
    this._dialog.appendChild(this._bodyEl);
    this._backdrop.appendChild(this._dialog);
    document.body.appendChild(this._backdrop);
  }

  _registerPanel() {
    if (!this.panelRegistry || this.panelRegistry.get('w12-camera-director')) return;
    this.panelRegistry.register({
      id: 'w12-camera-director',
      slot: 'stage-overlay',
      labelKey: 'w12.cam.title',
      order: 95,
      element: this._backdrop,
    });
  }

  _bindEvents() {
    const sig = this._ac.signal;
    this._openBtn?.addEventListener('click', () => this.open({ restoreFocusEl: this._openBtn }), { signal: sig });
    this._overlayQuickBtn?.addEventListener('click', () => this.setOverlayVisible(!this._overlayVisible), { signal: sig });
    this._closeBtn.addEventListener('click', () => {
      if (this._isWorkspaceActive) this.deactivateWorkspace({ restoreFocus: false, notifyClose: true });
      else this.close();
    }, { signal: sig });
    this._backdrop.addEventListener('click', (ev) => {
      if (ev.target === this._backdrop) this.close();
    }, { signal: sig });

    document.addEventListener('keydown', (ev) => {
      if (!this.isOpen) return;
      if (ev.key === 'Escape') {
        if (ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
        if (this._confirmMode) {
          if (!this._isModalOpen && this.hasTopmostOverlay?.()) return;
          ev.preventDefault();
          ev.stopPropagation();
          const prevMode = this._confirmMode;
          this._clearConfirmAndRestoreFocus();
          if (prevMode === 'reset') this._renderTopBar();
          else this._renderBody();
          return;
        }
        if (this._isModalOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          this.close();
        }
        return;
      }
      if (this._isModalOpen) {
        trapModalTab(this._dialog, ev);
      }
    }, { signal: sig });

    this._overlaySvg.addEventListener('pointerdown', (ev) => this._onOverlayPointerDown(ev), { signal: sig });
    this._overlaySvg.addEventListener('contextmenu', (ev) => {
      if (ev.target && typeof ev.target.getAttribute === 'function' && ev.target.getAttribute('data-kf-id')) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, { signal: sig });
    window.addEventListener('pointermove', (ev) => this._onOverlayPointerMove(ev), { signal: sig });
    window.addEventListener('pointerup', () => this._onOverlayPointerUp(), { signal: sig });
    window.addEventListener('pointercancel', () => this._onOverlayPointerCancel(), { signal: sig });
  }

  _clientToOverlayCoords(clientX, clientY) {
    const rect = this._overlaySvg.getBoundingClientRect();
    const { width, height } = this._stageDims();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: ((clientX - rect.left) / rect.width) * width,
      y: ((clientY - rect.top) / rect.height) * height,
    };
  }

  _onOverlayPointerDown(ev) {
    if (ev.button !== 0) return;
    const target = ev.target;
    if (!target || typeof target.getAttribute !== 'function') return;
    const kfId = target.getAttribute('data-kf-id');
    if (!kfId) return;
    const handleType = target.getAttribute('data-handle') || 'waypoint';
    const cam = this._activeCamera();
    if (!cam) return;
    const kf = cam.keyframes.find((k) => k.id === kfId);
    if (!kf) return;

    ev.preventDefault();
    ev.stopPropagation();
    if (handleType === 'waypoint' && cam.tracking?.enabled && cam.tracking.mode !== 'lookAt') {
      this.onStatus(t('w12.cam.trackOverrideHint', { mode: cam.tracking.mode }), 'info');
    }
    // Freeze the camera affine matrix at drag start so dragging feels 1:1 with zero feedback loop
    const startMatrix = this._getCameraMatrix();
    const pt = this._clientToOverlayCoords(ev.clientX, ev.clientY);
    const startWorld = screenToWorldWithMatrix(startMatrix, pt.x, pt.y);
    this._dragState = {
      cameraId: cam.id,
      keyframeId: kf.id,
      handleType,
      startMatrix,
      startWorldX: startWorld.x,
      startWorldY: startWorld.y,
      origX: kf.x,
      origY: kf.y,
      origHandleDx: handleType === 'in' ? kf.inHandle.dx : (handleType === 'out' ? kf.outHandle.dx : 0),
      origHandleDy: handleType === 'in' ? kf.inHandle.dy : (handleType === 'out' ? kf.outHandle.dy : 0),
      moved: false,
    };
  }

  _rollbackDrag(drag) {
    const curCam = this._doc.cameras.find((c) => c.id === drag.cameraId);
    const curKf = curCam?.keyframes?.find((k) => k.id === drag.keyframeId);
    if (!curKf) return;
    if (drag.handleType === 'waypoint') {
      curKf.x = drag.origX;
      curKf.y = drag.origY;
    } else if (drag.handleType === 'in') {
      curKf.inHandle = { dx: drag.origHandleDx, dy: drag.origHandleDy };
    } else if (drag.handleType === 'out') {
      curKf.outHandle = { dx: drag.origHandleDx, dy: drag.origHandleDy };
    }
    this._syncStageAndOverlay();
  }

  _onOverlayPointerMove(ev) {
    if (!this._dragState) return;
    const cam = this._doc.cameras.find((c) => c.id === this._dragState.cameraId);
    if (!cam) return;
    const kf = cam.keyframes.find((k) => k.id === this._dragState.keyframeId);
    if (!kf) return;

    const pt = this._clientToOverlayCoords(ev.clientX, ev.clientY);
    const curWorld = screenToWorldWithMatrix(this._dragState.startMatrix, pt.x, pt.y);
    const dx = curWorld.x - this._dragState.startWorldX;
    const dy = curWorld.y - this._dragState.startWorldY;
    if (Math.hypot(dx, dy) > 0.5) {
      this._dragState.moved = true;
    }

    if (this._dragState.handleType === 'waypoint') {
      kf.x = round(this._dragState.origX + dx, 1);
      kf.y = round(this._dragState.origY + dy, 1);
    } else if (this._dragState.handleType === 'in') {
      kf.inHandle = {
        dx: round(this._dragState.origHandleDx + dx, 1),
        dy: round(this._dragState.origHandleDy + dy, 1),
      };
    } else if (this._dragState.handleType === 'out') {
      kf.outHandle = {
        dx: round(this._dragState.origHandleDx + dx, 1),
        dy: round(this._dragState.origHandleDy + dy, 1),
      };
    }
    this._syncStageAndOverlay();
  }

  _onOverlayPointerCancel() {
    if (!this._dragState) return;
    const drag = this._dragState;
    this._dragState = null;
    this._rollbackDrag(drag);
  }

  async _onOverlayPointerUp() {
    if (!this._dragState) return;
    const drag = this._dragState;
    this._dragState = null;
    if (!drag.moved) return;

    const cam = this._doc.cameras.find((c) => c.id === drag.cameraId);
    const kf = cam?.keyframes?.find((k) => k.id === drag.keyframeId);
    if (!kf) return;

    const patch = drag.handleType === 'waypoint'
      ? { cameraId: drag.cameraId, x: kf.x, y: kf.y }
      : (drag.handleType === 'in'
        ? { cameraId: drag.cameraId, inHandle: kf.inHandle }
        : { cameraId: drag.cameraId, outHandle: kf.outHandle });

    const seqBefore = this._doc.seq;
    const res = await this._api(`/api/camera/keyframes/${encodeURIComponent(kf.id)}`, 'PATCH', patch, { includeSeq: true });
    if (!res && this._doc.seq === seqBefore) {
      this._rollbackDrag(drag);
    } else if (res && this.isOpen) {
      this._renderBody();
    }
  }

  async _api(url, method = 'GET', body = null, { includeSeq = false, applyDoc = true } = {}) {
    const headers = { ...this.buildHeaders() };
    if (includeSeq && Number.isInteger(this._doc?.seq)) {
      headers['If-Match'] = String(this._doc.seq);
    }
    try {
      const res = await fetch(url, {
        method,
        headers,
        cache: 'no-store',
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && Number.isInteger(data?.currentSeq)) {
          await this.load();
        }
        const msg = t('w12.cam.errorPrefix', { error: data?.error || `HTTP ${res.status}` });
        this.onStatus(msg, 'error');
        return null;
      }
      if (applyDoc && data?.camera) {
        this._doc = validateCameraSidecar(data.camera);
        this._syncStageAndOverlay();
      }
      return data;
    } catch (err) {
      this.onStatus(t('w12.cam.errorPrefix', { error: err?.message || 'network' }), 'error');
      return null;
    }
  }

  resetForSceneSwitch() {
    this._loadSeq += 1;
    this._dragState = null;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;
    this._doc = createDefaultCameraSidecar(0);
    restoreStageCameraBase(this.getStage());
    this.renderOverlay();
    if (this.isOpen) {
      this._renderTopBar();
      this._renderBody();
    }
  }

  async load() {
    const seq = ++this._loadSeq;
    const res = await this._api('/api/camera', 'GET', null, { applyDoc: false });
    if (seq !== this._loadSeq) return this._doc;
    if (res?.camera) {
      this._doc = validateCameraSidecar(res.camera);
      this._syncStageAndOverlay();
    } else if (!res) {
      // Never retain stale camera doc from a previous scene on load failure
      this._doc = createDefaultCameraSidecar(0);
      this._syncStageAndOverlay();
    }
    if (this.isOpen) {
      this._renderTopBar();
      this._renderBody();
    }
    return res?.camera ?? this._doc;
  }

  async handleServerUpdate() {
    if (this._dragState) return;
    await this.load();
  }

  restoreIfInactive() {
    const stage = this.getStage();
    if (!stage) return;
    if (!this._doc || !this._doc.enabled || this._doc.cameras.length === 0 || stage.camera?.isMultiCamera === true) {
      restoreStageCameraBaseIfActive(stage);
    }
  }

  applyAtFrame(frame, comp = null, compCtx = null, opts = {}) {
    const stage = this.getStage();
    if (!stage) return { active: false };
    if (!this._doc || !this._doc.enabled || this._doc.cameras.length === 0) {
      restoreStageCameraBaseIfActive(stage);
      return { active: false };
    }
    return applyCameraSidecarWithSampling(stage, this._doc, frame, comp, compCtx, opts);
  }

  setOverlayVisible(visible) {
    this._overlayVisible = Boolean(visible);
    if (this._overlayVisible) {
      this._overlaySvg.removeAttribute('hidden');
      this.renderOverlay();
    } else {
      this._overlaySvg.setAttribute('hidden', '');
    }
    if (this._overlayQuickBtn) {
      this._overlayQuickBtn.textContent = this._overlayVisible ? t('w12.cam.overlayHide') : t('w12.cam.overlayToggle');
      this._overlayQuickBtn.classList.toggle('is-accent', this._overlayVisible);
    }
    if (this.isOpen) this._renderTopBar();
  }

  renderOverlay() {
    if (!this._overlaySvg) return;
    if (!this._overlayVisible) {
      this._overlaySvg.setAttribute('hidden', '');
      return;
    }
    const { width: stageW, height: stageH } = this._stageDims();
    this._overlaySvg.setAttribute('viewBox', `0 0 ${stageW} ${stageH}`);
    this._overlaySvg.removeAttribute('hidden');
    clearEl(this._overlaySvg);

    const cam = this._activeCamera();
    if (!cam) return;
    const frame = this.getCurrentFrame();
    const stage = this.getStage();
    const evaluated = this._doc.enabled
      ? evaluateCameraSidecarAtFrame(stage, this._doc, frame)
      : {
          active: false,
          x: cam.transform.x,
          y: cam.transform.y,
          zoom: cam.transform.zoom,
          rotation: cam.transform.rotation,
          aspectRatio: cam.framing.aspectRatio,
          safeZones: cam.framing.safeZones,
        };

    const sz = evaluated.safeZones || cam.framing.safeZones;
    const cx = stageW * 0.5;
    const cy = stageH * 0.5;
    const camMatrix = this._getCameraMatrix();
    const toScreen = (wx, wy) => worldToScreenWithMatrix(camMatrix, wx, wy);

    // 1. Aspect-ratio framing matte bars (screen space)
    const arKey = evaluated.aspectRatio || cam.framing.aspectRatio || '16:9';
    const targetAr = ASPECT_RATIO_VALUES[arKey] || (stageW / stageH);
    const stageAr = stageW / stageH;
    let matteW = stageW;
    let matteH = stageH;
    if (targetAr > stageAr + 0.005) {
      matteH = stageW / targetAr;
    } else if (targetAr < stageAr - 0.005) {
      matteW = stageH * targetAr;
    }
    if (matteW < stageW - 1 || matteH < stageH - 1) {
      const matteG = svgEl('g', { class: 'fm-w12-cam-mattes', 'pointer-events': 'none' });
      const barX = (stageW - matteW) * 0.5;
      const barY = (stageH - matteH) * 0.5;
      if (barY > 0.5) {
        matteG.appendChild(svgEl('rect', { x: 0, y: 0, width: stageW, height: barY, class: 'fm-w12-cam-matte' }));
        matteG.appendChild(svgEl('rect', { x: 0, y: stageH - barY, width: stageW, height: barY, class: 'fm-w12-cam-matte' }));
      }
      if (barX > 0.5) {
        matteG.appendChild(svgEl('rect', { x: 0, y: 0, width: barX, height: stageH, class: 'fm-w12-cam-matte' }));
        matteG.appendChild(svgEl('rect', { x: stageW - barX, y: 0, width: barX, height: stageH, class: 'fm-w12-cam-matte' }));
      }
      this._overlaySvg.appendChild(matteG);
    }

    // 2. Safe-zone framing guides inside the active aspect matte
    const guidesG = svgEl('g', { class: 'fm-w12-cam-guides', 'pointer-events': 'none' });
    const matteLeft = (stageW - matteW) * 0.5;
    const matteTop = (stageH - matteH) * 0.5;
    if (sz.actionSafe) {
      const w = matteW * 0.9;
      const h = matteH * 0.9;
      guidesG.appendChild(svgEl('rect', { x: (stageW - w) / 2, y: (stageH - h) / 2, width: w, height: h, class: 'fm-w12-cam-safe-action' }));
    }
    if (sz.titleSafe) {
      const w = matteW * 0.8;
      const h = matteH * 0.8;
      guidesG.appendChild(svgEl('rect', { x: (stageW - w) / 2, y: (stageH - h) / 2, width: w, height: h, class: 'fm-w12-cam-safe-title' }));
    }
    if (sz.ruleOfThirds) {
      for (const frac of [1 / 3, 2 / 3]) {
        guidesG.appendChild(svgEl('line', { x1: matteLeft + matteW * frac, y1: matteTop, x2: matteLeft + matteW * frac, y2: matteTop + matteH, class: 'fm-w12-cam-thirds' }));
        guidesG.appendChild(svgEl('line', { x1: matteLeft, y1: matteTop + matteH * frac, x2: matteLeft + matteW, y2: matteTop + matteH * frac, class: 'fm-w12-cam-thirds' }));
      }
    }
    if (sz.centerCross) {
      guidesG.appendChild(svgEl('line', { x1: cx - 24, y1: cy, x2: cx + 24, y2: cy, class: 'fm-w12-cam-cross' }));
      guidesG.appendChild(svgEl('line', { x1: cx, y1: cy - 24, x2: cx, y2: cy + 24, class: 'fm-w12-cam-cross' }));
    }
    this._overlaySvg.appendChild(guidesG);

    // 3. Active Camera Frustum Polygon projected from world space through stage.camera.worldToScreen()
    const evalX = evaluated.x ?? 0;
    const evalY = evaluated.y ?? 0;
    const zoom = Math.max(ZOOM_MIN, evaluated.zoom ?? 1);
    const halfW = (matteW * 0.5) / zoom;
    const halfH = (matteH * 0.5) / zoom;
    const invCos = Math.cos(-(evaluated.rotation ?? 0));
    const invSin = Math.sin(-(evaluated.rotation ?? 0));
    const localCorners = [
      [-halfW, -halfH],
      [halfW, -halfH],
      [halfW, halfH],
      [-halfW, halfH],
    ];
    const screenCorners = localCorners.map(([lx, ly]) => {
      const wx = evalX + lx * invCos - ly * invSin;
      const wy = evalY + lx * invSin + ly * invCos;
      return toScreen(wx, wy);
    });
    const frustumPts = screenCorners.map((p) => `${round(p.x, 1)},${round(p.y, 1)}`).join(' ');
    const frustumCenter = toScreen(evalX, evalY);
    const frustumG = svgEl('g', { class: 'fm-w12-cam-frustum-group', 'pointer-events': 'none' });
    frustumG.appendChild(svgEl('polygon', { points: frustumPts, class: 'fm-w12-cam-frustum' }));
    frustumG.appendChild(svgEl('circle', { cx: round(frustumCenter.x, 1), cy: round(frustumCenter.y, 1), r: 5, class: 'fm-w12-cam-frustum-center' }));
    this._overlaySvg.appendChild(frustumG);

    // 4. Trajectory Bézier/Linear Polyline projected through stage.camera
    const samples = sampleCameraPathPolyline(cam, 24);
    if (samples.length >= 2) {
      const d = samples.map((pt, i) => {
        const sp = toScreen(pt.x, pt.y);
        return `${i === 0 ? 'M' : 'L'} ${round(sp.x, 1)} ${round(sp.y, 1)}`;
      }).join(' ');
      this._overlaySvg.appendChild(svgEl('path', {
        d,
        class: 'fm-w12-cam-path-line',
        'pointer-events': 'none',
      }));
    }

    // 5. Tangent Handles & Draggable Numbered Waypoints in screen space
    const handlesG = svgEl('g', { class: 'fm-w12-cam-handles' });
    cam.keyframes.forEach((kf, idx) => {
      const wp = toScreen(kf.x, kf.y);

      if (kf.pathMode === 'bezier') {
        if (idx > 0 && (Math.abs(kf.inHandle?.dx ?? 0) > 0.5 || Math.abs(kf.inHandle?.dy ?? 0) > 0.5)) {
          const inPt = toScreen(kf.x + kf.inHandle.dx, kf.y + kf.inHandle.dy);
          handlesG.appendChild(svgEl('line', { x1: round(wp.x, 1), y1: round(wp.y, 1), x2: round(inPt.x, 1), y2: round(inPt.y, 1), class: 'fm-w12-cam-tangent-line', 'pointer-events': 'none' }));
          handlesG.appendChild(svgEl('circle', {
            cx: round(inPt.x, 1),
            cy: round(inPt.y, 1),
            r: 7,
            class: 'fm-w12-cam-tangent-knob',
            'data-kf-id': kf.id,
            'data-handle': 'in',
          }));
        }

        if (idx < cam.keyframes.length - 1 && (Math.abs(kf.outHandle?.dx ?? 0) > 0.5 || Math.abs(kf.outHandle?.dy ?? 0) > 0.5)) {
          const outPt = toScreen(kf.x + kf.outHandle.dx, kf.y + kf.outHandle.dy);
          handlesG.appendChild(svgEl('line', { x1: round(wp.x, 1), y1: round(wp.y, 1), x2: round(outPt.x, 1), y2: round(outPt.y, 1), class: 'fm-w12-cam-tangent-line', 'pointer-events': 'none' }));
          handlesG.appendChild(svgEl('circle', {
            cx: round(outPt.x, 1),
            cy: round(outPt.y, 1),
            r: 7,
            class: 'fm-w12-cam-tangent-knob',
            'data-kf-id': kf.id,
            'data-handle': 'out',
          }));
        }
      }

      const wpG = svgEl('g', { class: 'fm-w12-cam-waypoint', 'data-kf-id': kf.id, 'data-kf-index': idx + 1 });
      wpG.appendChild(svgEl('circle', {
        cx: round(wp.x, 1),
        cy: round(wp.y, 1),
        r: 16,
        class: 'fm-w12-cam-waypoint-dot',
        'data-kf-id': kf.id,
        'data-handle': 'waypoint',
      }));
      const label = svgEl('text', {
        x: round(wp.x, 1),
        y: round(wp.y + 5, 1),
        'text-anchor': 'middle',
        class: 'fm-w12-cam-waypoint-label',
        'pointer-events': 'none',
      });
      label.textContent = String(idx + 1);
      wpG.appendChild(label);
      handlesG.appendChild(wpG);
    });
    this._overlaySvg.appendChild(handlesG);
  }

  _syncCloseButtonPresentation() {
    if (!this._closeBtn) return;
    if (this._isWorkspaceActive) {
      const label = t('w12.cam.backToStage');
      this._closeBtn.textContent = `← ${label}`;
      this._closeBtn.setAttribute('aria-label', label);
      this._closeBtn.title = label;
    } else {
      const label = t('w12.cam.close');
      this._closeBtn.textContent = '×';
      this._closeBtn.setAttribute('aria-label', label);
      this._closeBtn.title = label;
    }
  }

  refreshLanguage() {
    this._titleEl.textContent = t('w12.cam.title');
    this._syncCloseButtonPresentation();
    this._overlaySvg.setAttribute('aria-label', t('w12.cam.overlayAria'));
    if (this._openBtn) this._openBtn.textContent = t('w12.cam.title');
    if (this._overlayQuickBtn) {
      this._overlayQuickBtn.textContent = this._overlayVisible ? t('w12.cam.overlayHide') : t('w12.cam.overlayToggle');
    }
    const tabMap = {
      cameras: 'w12.cam.tabCameras',
      keyframes: 'w12.cam.tabKeyframes',
      shots: 'w12.cam.tabShots',
      '3d': 'w12.cam.tab3d',
    };
    for (const [id, key] of Object.entries(tabMap)) {
      if (this._tabBtns[id]) this._tabBtns[id].textContent = t(key);
    }
    if (this.isOpen) {
      this._renderTopBar();
      this._renderBody();
    }
  }

  async activateWorkspace(dockHostEl, { restoreFocusEl = null, tab = null } = {}) {
    if (!dockHostEl || !this._dialog) return;
    if (this._isModalOpen) {
      this._isModalOpen = false;
      this._backdrop.hidden = true;
    }
    if (!this._isWorkspaceActive) {
      this._prevOverlayVisibleBeforeWorkspace = this._overlayVisible;
    }
    this._restoreFocusEl = restoreFocusEl || this._restoreFocusEl || null;
    this._workspaceHostEl = dockHostEl;
    this._isWorkspaceActive = true;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;
    if (tab && this._tabBtns[tab]) this._activeTab = tab;

    this._backdrop.hidden = true;
    if (this._dialog.parentNode !== dockHostEl) {
      dockHostEl.appendChild(this._dialog);
    }
    this._dialog.classList.add('is-docked');
    this._dialog.setAttribute('role', 'region');
    this._dialog.setAttribute('aria-modal', 'false');
    this._syncCloseButtonPresentation();
    this._updateTabButtons();
    this.setOverlayVisible(true);
    await this.load();
  }

  deactivateWorkspace({ restoreFocus = false, notifyClose = false } = {}) {
    if (!this._isWorkspaceActive) return;
    this._isWorkspaceActive = false;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;

    const prevOverlay = this._prevOverlayVisibleBeforeWorkspace;
    this._prevOverlayVisibleBeforeWorkspace = null;
    if (prevOverlay === false) {
      this.setOverlayVisible(false);
    }

    this._dialog.classList.remove('is-docked');
    this._dialog.setAttribute('role', 'dialog');
    this._dialog.setAttribute('aria-modal', 'true');
    if (this._backdrop && this._dialog.parentNode !== this._backdrop) {
      this._backdrop.appendChild(this._dialog);
    }
    this._workspaceHostEl = null;
    this._syncCloseButtonPresentation();

    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      try {
        target.focus();
      } catch {
        // ignore detached focus target
      }
    }
    if (notifyClose) {
      this.onClose?.();
    }
  }

  async open({ restoreFocusEl = null, tab = null } = {}) {
    if (this._isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    }
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    this._isModalOpen = true;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;
    if (tab && this._tabBtns[tab]) this._activeTab = tab;
    this._dialog.classList.remove('is-docked');
    this._dialog.setAttribute('role', 'dialog');
    this._dialog.setAttribute('aria-modal', 'true');
    if (this._backdrop && this._dialog.parentNode !== this._backdrop) {
      this._backdrop.appendChild(this._dialog);
    }
    this._syncCloseButtonPresentation();
    this._backdrop.hidden = false;
    this._updateTabButtons();
    await this.load();
    if (!this._isModalOpen) return;
    this._closeBtn?.focus();
  }

  close({ restoreFocus = true, notifyClose = true } = {}) {
    if (this._isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus, notifyClose });
      return;
    }
    if (!this._isModalOpen) return;
    this._isModalOpen = false;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;
    this._backdrop.hidden = true;
    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      try {
        target.focus();
      } catch {
        // ignore detached focus target
      }
    }
    if (notifyClose) {
      this.onClose?.();
    }
  }

  _setTab(tabId) {
    this._activeTab = tabId;
    this._confirmMode = null;
    this._confirmReturnFocusId = null;
    this._updateTabButtons();
    this._renderBody();
  }

  _updateTabButtons() {
    for (const [id, btn] of Object.entries(this._tabBtns)) {
      const active = id === this._activeTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
  }

  _renderTopBar() {
    clearEl(this._topBar);
    const enableWrap = el('label', 'fm-w12-cam-check', { for: 'w12-cam-enable-toggle' });
    const enableCb = el('input', '', { id: 'w12-cam-enable-toggle', type: 'checkbox' });
    enableCb.checked = Boolean(this._doc.enabled);
    enableCb.addEventListener('change', async () => {
      const res = await this._api('/api/camera', 'PATCH', { enabled: enableCb.checked }, { includeSeq: true });
      if (!res) {
        enableCb.checked = Boolean(this._doc.enabled);
        return;
      }
      this._renderTopBar();
    });
    enableWrap.appendChild(enableCb);
    enableWrap.appendChild(el('span', '', { text: t('w12.cam.enableLabel') }));

    const overlayBtn = el('button', `fm-w12-btn${this._overlayVisible ? ' is-accent' : ''}`, {
      id: 'w12-cam-overlay-toggle',
      type: 'button',
      text: this._overlayVisible ? t('w12.cam.overlayHide') : t('w12.cam.overlayToggle'),
    });
    overlayBtn.addEventListener('click', () => {
      this.setOverlayVisible(!this._overlayVisible);
    });

    const spacer = el('div', 'fm-w12-cam-spacer');

    const resetWrap = el('div', 'fm-w12-cam-inline-actions');
    if (this._confirmMode === 'reset') {
      const msg = el('span', 'fm-w12-cam-confirm-msg', { text: t('w12.cam.resetConfirm') });
      const yes = el('button', 'fm-w12-btn is-danger', { id: 'w12-cam-reset-confirm-yes', type: 'button', text: t('w12.cam.confirmYes') });
      yes.addEventListener('click', async () => {
        const res = await this._api('/api/camera', 'DELETE', null, { includeSeq: true });
        if (!res) return;
        this._confirmMode = null;
        this._confirmReturnFocusId = null;
        this.onStatus(t('w12.cam.resetOk'), 'info');
        this._renderTopBar();
        this._renderBody();
      });
      const no = el('button', 'fm-w12-btn', { id: 'w12-cam-reset-confirm-no', type: 'button', text: t('w12.cam.confirmCancel') });
      no.addEventListener('click', () => {
        this._confirmMode = null;
        this._renderTopBar();
        document.getElementById('w12-cam-reset-btn')?.focus();
      });
      resetWrap.appendChild(msg);
      resetWrap.appendChild(yes);
      resetWrap.appendChild(no);
      queueMicrotask(() => yes.focus());
    } else {
      const resetBtn = el('button', 'fm-w12-btn', { id: 'w12-cam-reset-btn', type: 'button', text: t('w12.cam.resetBtn') });
      resetBtn.addEventListener('click', () => {
        this._setConfirm('reset', 'w12-cam-reset-btn');
        this._renderTopBar();
      });
      resetWrap.appendChild(resetBtn);
    }

    this._topBar.appendChild(enableWrap);
    this._topBar.appendChild(overlayBtn);
    this._topBar.appendChild(spacer);
    this._topBar.appendChild(resetWrap);
  }

  _renderBody() {
    clearEl(this._bodyEl);
    if (this._isMultiCameraStage()) {
      const warn = el('div', 'fm-w12-cam-warn-banner', { role: 'status' });
      warn.appendChild(el('span', '', { text: t('w12.cam.multiCameraSkipped') }));
      this._bodyEl.appendChild(warn);
    }
    if (this._activeTab === 'cameras') this._renderCamerasTab();
    else if (this._activeTab === 'keyframes') this._renderKeyframesTab();
    else if (this._activeTab === 'shots') this._renderShotsTab();
    else if (this._activeTab === '3d') this._render3dTab();
  }

  _makeField(id, labelText, inputEl, badgeEl = null) {
    const wrap = el('div', 'fm-w12-cam-field');
    if (badgeEl) {
      const row = el('div', 'fm-w12-cam-label-row');
      row.appendChild(el('label', 'fm-w12-cam-label', { for: id, text: labelText }));
      row.appendChild(badgeEl);
      wrap.appendChild(row);
    } else {
      wrap.appendChild(el('label', 'fm-w12-cam-label', { for: id, text: labelText }));
    }
    inputEl.id = id;
    wrap.appendChild(inputEl);
    return wrap;
  }

  _renderCamerasTab() {
    const cam = this._activeCamera();
    if (!cam) return;

    // 1. Multi-camera selector row
    const selRow = el('div', 'fm-w12-cam-row');
    const sel = el('select', 'fm-w12-cam-select', { id: 'w12-cam-select' });
    for (const c of this._doc.cameras) {
      const opt = el('option', '', { value: c.id, text: `${c.name} (${c.id})` });
      if (c.id === cam.id) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', async () => {
      const prevCamId = this._doc.activeCameraId;
      this._confirmMode = null;
      this._confirmReturnFocusId = null;
      const res = await this._api('/api/camera', 'PATCH', { activeCameraId: sel.value }, { includeSeq: true });
      if (!res) {
        sel.value = prevCamId;
        return;
      }
      this._renderBody();
    });
    selRow.appendChild(this._makeField('w12-cam-select', t('w12.cam.cameraSelectLabel'), sel));

    const nameInput = el('input', 'fm-w12-cam-input', { type: 'text', value: cam.name });
    nameInput.addEventListener('change', async () => {
      const clean = nfc(nameInput.value).trim();
      if (!clean) {
        nameInput.setAttribute('aria-invalid', 'true');
        this.onStatus(t('w12.cam.invalidNumber', { field: t('w12.cam.cameraNameLabel') }), 'error');
        return;
      }
      nameInput.removeAttribute('aria-invalid');
      const res = await this._api('/api/camera', 'PATCH', { camera: { id: cam.id, name: clean } }, { includeSeq: true });
      if (res) this._renderBody();
    });
    selRow.appendChild(this._makeField('w12-cam-name-input', t('w12.cam.cameraNameLabel'), nameInput));

    const actions = el('div', 'fm-w12-cam-inline-actions');
    const newBtn = el('button', 'fm-w12-btn is-accent', { id: 'w12-cam-new-btn', type: 'button', text: t('w12.cam.newCameraBtn') });
    newBtn.addEventListener('click', async () => {
      const name = t('w12.cam.defaultCameraName', { n: this._doc.cameras.length + 1 });
      const res = await this._api('/api/camera/cameras', 'POST', { name, setActive: true }, { includeSeq: true });
      if (res) {
        this._confirmMode = null;
        this._renderBody();
      }
    });
    const dupBtn = el('button', 'fm-w12-btn', { id: 'w12-cam-dup-btn', type: 'button', text: t('w12.cam.dupCameraBtn') });
    dupBtn.addEventListener('click', async () => {
      const name = t('w12.cam.duplicateName', { name: cam.name });
      const res = await this._api('/api/camera/cameras', 'POST', { duplicateFromId: cam.id, name, setActive: true }, { includeSeq: true });
      if (res) {
        this._confirmMode = null;
        this._renderBody();
      }
    });
    actions.appendChild(newBtn);
    actions.appendChild(dupBtn);

    if (this._doc.cameras.length > 1) {
      if (this._confirmMode === 'delete-camera') {
        const msg = el('span', 'fm-w12-cam-confirm-msg', { text: t('w12.cam.delCameraConfirm') });
        const yes = el('button', 'fm-w12-btn is-danger', { id: 'w12-cam-del-confirm-yes', type: 'button', text: t('w12.cam.confirmYes') });
        yes.addEventListener('click', async () => {
          const res = await this._api(`/api/camera/cameras/${encodeURIComponent(cam.id)}`, 'DELETE', null, { includeSeq: true });
          if (!res) return;
          this._confirmMode = null;
          this._confirmReturnFocusId = null;
          this._renderBody();
        });
        const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.cam.confirmCancel') });
        no.addEventListener('click', () => {
          this._confirmMode = null;
          this._renderBody();
          document.getElementById('w12-cam-del-btn')?.focus();
        });
        actions.appendChild(msg);
        actions.appendChild(yes);
        actions.appendChild(no);
        queueMicrotask(() => yes.focus());
      } else {
        const delBtn = el('button', 'fm-w12-btn', { id: 'w12-cam-del-btn', type: 'button', text: t('w12.cam.delCameraBtn') });
        delBtn.addEventListener('click', () => {
          this._setConfirm('delete-camera', 'w12-cam-del-btn');
          this._renderBody();
        });
        actions.appendChild(delBtn);
      }
    }
    this._bodyEl.appendChild(selRow);
    this._bodyEl.appendChild(actions);

    // 2. Transform 2D section
    const trSection = el('section', 'fm-w12-cam-section');
    trSection.appendChild(el('h3', 'fm-w12-cam-h3', { text: t('w12.cam.sectionTransform') }));
    const trGrid = el('div', 'fm-w12-cam-grid4');
    const inX = el('input', 'fm-w12-cam-input', { type: 'number', step: '1', value: round(cam.transform.x, 1) });
    const inY = el('input', 'fm-w12-cam-input', { type: 'number', step: '1', value: round(cam.transform.y, 1) });
    const inZoom = el('input', 'fm-w12-cam-input', { type: 'number', step: '0.05', min: String(ZOOM_MIN), max: String(ZOOM_MAX), value: round(cam.transform.zoom, 3) });
    const inRot = el('input', 'fm-w12-cam-input', { type: 'number', step: '1', value: radToDeg(cam.transform.rotation) });
    trGrid.appendChild(this._makeField('w12-cam-tr-x', t('w12.cam.posX'), inX));
    trGrid.appendChild(this._makeField('w12-cam-tr-y', t('w12.cam.posY'), inY));
    trGrid.appendChild(this._makeField('w12-cam-tr-zoom', t('w12.cam.zoom'), inZoom));
    trGrid.appendChild(this._makeField('w12-cam-tr-rot', t('w12.cam.rotationDeg'), inRot));
    trSection.appendChild(trGrid);

    const saveTrBtn = el('button', 'fm-w12-btn is-accent fm-w12-cam-btn-fit', { id: 'w12-cam-save-tr-btn', type: 'button', text: t('w12.cam.applyTransformBtn') });
    saveTrBtn.addEventListener('click', async () => {
      const px = this._parseNumberInput(inX, { label: t('w12.cam.posX'), min: -50000, max: 50000 });
      if (!px.ok) return;
      const py = this._parseNumberInput(inY, { label: t('w12.cam.posY'), min: -50000, max: 50000 });
      if (!py.ok) return;
      const pz = this._parseNumberInput(inZoom, { label: t('w12.cam.zoom'), min: ZOOM_MIN, max: ZOOM_MAX });
      if (!pz.ok) return;
      const pr = this._parseNumberInput(inRot, { label: t('w12.cam.rotationDeg'), min: -2880, max: 2880 });
      if (!pr.ok) return;
      const res = await this._api('/api/camera', 'PATCH', {
        enabled: true,
        camera: {
          id: cam.id,
          transform: {
            x: px.value,
            y: py.value,
            zoom: pz.value,
            rotation: degToRad(pr.value),
          },
        },
      }, { includeSeq: true });
      if (res) {
        this.onStatus(t('w12.cam.savedOk'), 'info');
        this._renderTopBar();
      }
    });
    trSection.appendChild(saveTrBtn);
    this._bodyEl.appendChild(trSection);

    // 3. Framing & Safe Zones (with live Lens/HFOV metadata badge)
    const frSection = el('section', 'fm-w12-cam-section');
    frSection.appendChild(el('h3', 'fm-w12-cam-h3', { text: t('w12.cam.sectionFraming') }));
    const frGrid = el('div', 'fm-w12-cam-grid2');
    const inFocal = el('input', 'fm-w12-cam-input', { type: 'number', min: String(FOCAL_MIN_MM), max: String(FOCAL_MAX_MM), step: '1', value: cam.framing.focalMm });
    const fovBadge = el('span', 'fm-w12-cam-fov-badge', {
      id: 'w12-cam-fov-badge',
      text: t('w12.cam.fovEquivBadge', { fov: focalMmToHorizontalFovDeg(cam.framing.focalMm) }),
    });
    const selAspect = el('select', 'fm-w12-cam-select');
    for (const ar of ALLOWED_ASPECT_RATIOS) {
      const opt = el('option', '', { value: ar, text: ar });
      if (ar === cam.framing.aspectRatio) opt.selected = true;
      selAspect.appendChild(opt);
    }
    const commitFraming = async (safeOverride = null, revertCb = null) => {
      const pf = this._parseNumberInput(inFocal, { label: t('w12.cam.focalMm'), min: FOCAL_MIN_MM, max: FOCAL_MAX_MM });
      if (!pf.ok) {
        if (revertCb) revertCb();
        return;
      }
      const res = await this._api('/api/camera', 'PATCH', {
        camera: {
          id: cam.id,
          framing: {
            focalMm: pf.value,
            aspectRatio: selAspect.value,
            safeZones: safeOverride || cam.framing.safeZones,
          },
        },
      }, { includeSeq: true });
      if (!res) {
        selAspect.value = cam.framing.aspectRatio;
        if (revertCb) revertCb();
        return;
      }
      fovBadge.textContent = t('w12.cam.fovEquivBadge', { fov: focalMmToHorizontalFovDeg(pf.value) });
    };
    inFocal.addEventListener('change', () => commitFraming());
    selAspect.addEventListener('change', () => commitFraming());
    frGrid.appendChild(this._makeField('w12-cam-focal', t('w12.cam.focalMm'), inFocal, fovBadge));
    frGrid.appendChild(this._makeField('w12-cam-aspect', t('w12.cam.aspectRatio'), selAspect));
    frSection.appendChild(frGrid);

    const szRow = el('div', 'fm-w12-cam-checks');
    for (const [key, lblKey] of [
      ['actionSafe', 'w12.cam.safeAction'],
      ['titleSafe', 'w12.cam.safeTitle'],
      ['ruleOfThirds', 'w12.cam.safeThirds'],
      ['centerCross', 'w12.cam.safeCenter'],
    ]) {
      const cbId = `w12-cam-sz-${key}`;
      const lbl = el('label', 'fm-w12-cam-check', { for: cbId });
      const cb = el('input', '', { id: cbId, type: 'checkbox' });
      cb.checked = Boolean(cam.framing.safeZones[key]);
      cb.addEventListener('change', () => {
        commitFraming(
          { ...cam.framing.safeZones, [key]: cb.checked },
          () => { cb.checked = Boolean(cam.framing.safeZones[key]); },
        );
      });
      lbl.appendChild(cb);
      lbl.appendChild(el('span', '', { text: t(lblKey) }));
      szRow.appendChild(lbl);
    }
    frSection.appendChild(szRow);
    this._bodyEl.appendChild(frSection);

    // 4. Target Tracking (preserves missing/stale targetNodeId cleanly!)
    const trkSection = el('section', 'fm-w12-cam-section');
    trkSection.appendChild(el('h3', 'fm-w12-cam-h3', { text: t('w12.cam.sectionTracking') }));
    const trkEnableLbl = el('label', 'fm-w12-cam-check', { for: 'w12-cam-track-enabled' });
    const trkCb = el('input', '', { id: 'w12-cam-track-enabled', type: 'checkbox' });
    trkCb.checked = Boolean(cam.tracking.enabled);
    trkEnableLbl.appendChild(trkCb);
    trkEnableLbl.appendChild(el('span', '', { text: t('w12.cam.trackEnabled') }));
    trkSection.appendChild(trkEnableLbl);

    const trkGrid = el('div', 'fm-w12-cam-grid4');
    const targetSel = el('select', 'fm-w12-cam-select');
    targetSel.appendChild(el('option', '', { value: '', text: t('w12.cam.trackTargetNone') }));
    const stageNodes = collectStageTargetNodes(this.getStage());
    const foundTargetIds = new Set();
    for (const nodeInfo of stageNodes) {
      foundTargetIds.add(nodeInfo.id);
      const opt = el('option', '', { value: nodeInfo.id, text: `${nodeInfo.id} (${nodeInfo.type})` });
      if (nodeInfo.id === cam.tracking.targetNodeId) opt.selected = true;
      targetSel.appendChild(opt);
    }
    if (cam.tracking.targetNodeId && !foundTargetIds.has(cam.tracking.targetNodeId)) {
      const missingOpt = el('option', '', {
        value: cam.tracking.targetNodeId,
        text: t('w12.cam.trackTargetMissing', { id: cam.tracking.targetNodeId }),
      });
      missingOpt.selected = true;
      targetSel.appendChild(missingOpt);
    }
    const modeSel = el('select', 'fm-w12-cam-select');
    const modeKeys = { lock: 'w12.cam.trackModeLock', follow: 'w12.cam.trackModeFollow', lookAt: 'w12.cam.trackModeLookAt' };
    for (const m of ALLOWED_TRACKING_MODES) {
      const opt = el('option', '', { value: m, text: t(modeKeys[m]) });
      if (m === cam.tracking.mode) opt.selected = true;
      modeSel.appendChild(opt);
    }
    const dampIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '0', max: '1', step: '0.05', value: cam.tracking.damping });
    const offXIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '10', value: cam.tracking.offsetX });
    const offYIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '10', value: cam.tracking.offsetY });

    const commitTracking = async () => {
      const revertControls = () => {
        trkCb.checked = Boolean(cam.tracking.enabled);
        targetSel.value = cam.tracking.targetNodeId;
        modeSel.value = cam.tracking.mode;
      };
      const pd = this._parseNumberInput(dampIn, { label: t('w12.cam.trackDamping'), min: 0, max: 1 });
      if (!pd.ok) {
        revertControls();
        return;
      }
      const pox = this._parseNumberInput(offXIn, { label: t('w12.cam.trackOffsetX'), min: -20000, max: 20000 });
      if (!pox.ok) {
        revertControls();
        return;
      }
      const poy = this._parseNumberInput(offYIn, { label: t('w12.cam.trackOffsetY'), min: -20000, max: 20000 });
      if (!poy.ok) {
        revertControls();
        return;
      }
      const res = await this._api('/api/camera', 'PATCH', {
        camera: {
          id: cam.id,
          tracking: {
            enabled: trkCb.checked,
            targetNodeId: targetSel.value,
            mode: modeSel.value,
            damping: pd.value,
            offsetX: pox.value,
            offsetY: poy.value,
          },
        },
      }, { includeSeq: true });
      if (!res) revertControls();
    };
    trkCb.addEventListener('change', commitTracking);
    targetSel.addEventListener('change', commitTracking);
    modeSel.addEventListener('change', commitTracking);
    dampIn.addEventListener('change', commitTracking);
    offXIn.addEventListener('change', commitTracking);
    offYIn.addEventListener('change', commitTracking);

    trkGrid.appendChild(this._makeField('w12-cam-track-target', t('w12.cam.trackTarget'), targetSel));
    trkGrid.appendChild(this._makeField('w12-cam-track-mode', t('w12.cam.trackMode'), modeSel));
    trkGrid.appendChild(this._makeField('w12-cam-track-damping', t('w12.cam.trackDamping'), dampIn));
    trkGrid.appendChild(this._makeField('w12-cam-track-offx', t('w12.cam.trackOffsetX'), offXIn));
    trkGrid.appendChild(this._makeField('w12-cam-track-offy', t('w12.cam.trackOffsetY'), offYIn));
    trkSection.appendChild(trkGrid);
    this._bodyEl.appendChild(trkSection);

    // 5. Built-in Movement Presets (human explicitly sends replace: true)
    const presetSection = el('section', 'fm-w12-cam-section');
    presetSection.appendChild(el('h3', 'fm-w12-cam-h3', { text: t('w12.cam.sectionPresets') }));
    const presetGrid = el('div', 'fm-w12-cam-preset-grid');
    for (const preset of CAMERA_PRESETS) {
      const btn = el('button', 'fm-w12-cam-preset-btn', {
        type: 'button',
        'data-preset-id': preset.id,
      });
      btn.appendChild(el('span', 'fm-w12-cam-preset-name', { text: t(preset.labelKey) }));
      btn.appendChild(el('span', 'fm-w12-cam-preset-desc', { text: t(preset.descKey) }));
      btn.addEventListener('click', async () => {
        const dur = Math.max(2, this.getDurationInFrames());
        const startFrame = Math.min(this.getCurrentFrame(), dur - 2);
        const endFrame = Math.min(dur - 1, Math.max(startFrame + 1, startFrame + preset.defaultDurationFrames));
        const res = await this._api('/api/camera/presets/apply', 'POST', {
          presetId: preset.id,
          cameraId: cam.id,
          startFrame,
          endFrame,
          durationInFrames: dur,
          replace: true,
        }, { includeSeq: true });
        if (res) {
          this.onStatus(t('w12.cam.presetAppliedOk', { preset: t(preset.labelKey) }), 'info');
          this._renderTopBar();
          this._renderBody();
        }
      });
      presetGrid.appendChild(btn);
    }
    presetSection.appendChild(presetGrid);
    this._bodyEl.appendChild(presetSection);
  }

  _renderKeyframesTab() {
    const cam = this._activeCamera();
    if (!cam) return;

    this._bodyEl.appendChild(el('p', 'fm-w12-cam-hint', { text: t('w12.cam.overlayHint') }));
    if (cam.tracking.enabled && cam.tracking.mode !== 'lookAt') {
      const warn = el('div', 'fm-w12-cam-warn-banner', { role: 'status' });
      warn.appendChild(el('span', '', { text: t('w12.cam.trackOverrideHint', { mode: cam.tracking.mode }) }));
      this._bodyEl.appendChild(warn);
    }

    const bar = el('div', 'fm-w12-cam-inline-actions');
    const curFrame = this.getCurrentFrame();
    const addBtn = el('button', 'fm-w12-btn is-accent', {
      id: 'w12-cam-add-kf-btn',
      type: 'button',
      text: t('w12.cam.addKfAtPlayhead', { frame: curFrame }),
    });
    addBtn.addEventListener('click', async () => {
      const evaluated = this._doc.enabled
        ? evaluateCameraSidecarAtFrame(this.getStage(), this._doc, curFrame)
        : cam.transform;
      const res = await this._api('/api/camera/keyframes', 'POST', {
        cameraId: cam.id,
        frame: curFrame,
        x: round(evaluated.x ?? cam.transform.x, 1),
        y: round(evaluated.y ?? cam.transform.y, 1),
        zoom: round(evaluated.zoom ?? cam.transform.zoom, 3),
        rotation: round(evaluated.rotation ?? cam.transform.rotation, 4),
        pathMode: 'bezier',
        outHandle: { dx: 80, dy: -40 },
      }, { includeSeq: true });
      if (res) {
        this._renderTopBar();
        this._renderBody();
      }
    });
    bar.appendChild(addBtn);
    this._bodyEl.appendChild(bar);

    if (cam.keyframes.length === 0) {
      this._bodyEl.appendChild(el('p', 'fm-w12-cam-empty', { text: t('w12.cam.kfEmpty') }));
      return;
    }

    const list = el('div', 'fm-w12-cam-list');
    cam.keyframes.forEach((kf, idx) => {
      const card = el('div', 'fm-w12-cam-item', { 'data-kf-row': kf.id });
      const head = el('div', 'fm-w12-cam-item-head');
      head.appendChild(el('span', 'fm-w12-cam-badge', { text: `#${idx + 1} · f${kf.frame}` }));

      const jumpBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.cam.kfJump') });
      jumpBtn.addEventListener('click', () => this.seekToFrame(kf.frame));

      const fIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '0', step: '1', value: kf.frame });
      const xIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '1', value: round(kf.x, 1) });
      const yIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '1', value: round(kf.y, 1) });
      const zIn = el('input', 'fm-w12-cam-input', { type: 'number', min: String(ZOOM_MIN), max: String(ZOOM_MAX), step: '0.05', value: round(kf.zoom, 3) });
      const rIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '1', value: radToDeg(kf.rotation) });
      const easeSel = el('select', 'fm-w12-cam-select');
      for (const name of EASING_CHOICES) {
        const opt = el('option', '', { value: name, text: name });
        if (name === kf.easing) opt.selected = true;
        easeSel.appendChild(opt);
      }
      const pmSel = el('select', 'fm-w12-cam-select');
      for (const pm of ALLOWED_PATH_MODES) {
        const opt = el('option', '', { value: pm, text: pm === 'bezier' ? t('w12.cam.kfBezier') : t('w12.cam.kfLinear') });
        if (pm === kf.pathMode) opt.selected = true;
        pmSel.appendChild(opt);
      }
      const inDxIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '5', value: round(kf.inHandle?.dx ?? 0, 1) });
      const inDyIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '5', value: round(kf.inHandle?.dy ?? 0, 1) });
      const outDxIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '5', value: round(kf.outHandle?.dx ?? 0, 1) });
      const outDyIn = el('input', 'fm-w12-cam-input', { type: 'number', step: '5', value: round(kf.outHandle?.dy ?? 0, 1) });
      const holdCb = el('input', '', { id: `w12-cam-kf-hold-${idx}`, type: 'checkbox' });
      holdCb.checked = Boolean(kf.hold);
      const holdLbl = el('label', 'fm-w12-cam-check', { for: `w12-cam-kf-hold-${idx}` });
      holdLbl.appendChild(holdCb);
      holdLbl.appendChild(el('span', '', { text: t('w12.cam.kfHold') }));

      const saveBtn = el('button', 'fm-w12-btn is-accent', { type: 'button', text: t('w12.cam.kfSave') });
      saveBtn.addEventListener('click', async () => {
        const pf = this._parseNumberInput(fIn, { label: t('w12.cam.kfFrame'), min: 0, max: 10_000_000, integer: true });
        if (!pf.ok) return;
        const px = this._parseNumberInput(xIn, { label: t('w12.cam.posX'), min: -50000, max: 50000 });
        if (!px.ok) return;
        const py = this._parseNumberInput(yIn, { label: t('w12.cam.posY'), min: -50000, max: 50000 });
        if (!py.ok) return;
        const pz = this._parseNumberInput(zIn, { label: t('w12.cam.zoom'), min: ZOOM_MIN, max: ZOOM_MAX });
        if (!pz.ok) return;
        const pr = this._parseNumberInput(rIn, { label: t('w12.cam.rotationDeg'), min: -2880, max: 2880 });
        if (!pr.ok) return;
        const pinX = this._parseNumberInput(inDxIn, { label: t('w12.cam.kfInDx'), min: -20000, max: 20000 });
        if (!pinX.ok) return;
        const pinY = this._parseNumberInput(inDyIn, { label: t('w12.cam.kfInDy'), min: -20000, max: 20000 });
        if (!pinY.ok) return;
        const poutX = this._parseNumberInput(outDxIn, { label: t('w12.cam.kfOutDx'), min: -20000, max: 20000 });
        if (!poutX.ok) return;
        const poutY = this._parseNumberInput(outDyIn, { label: t('w12.cam.kfOutDy'), min: -20000, max: 20000 });
        if (!poutY.ok) return;

        let nextIn = { dx: pinX.value, dy: pinY.value };
        let nextOut = { dx: poutX.value, dy: poutY.value };
        if (
          pmSel.value === 'bezier'
          && kf.pathMode !== 'bezier'
          && Math.abs(nextIn.dx) <= 0.5 && Math.abs(nextIn.dy) <= 0.5
          && Math.abs(nextOut.dx) <= 0.5 && Math.abs(nextOut.dy) <= 0.5
        ) {
          if (idx > 0) nextIn = { dx: -80, dy: -40 };
          if (idx < cam.keyframes.length - 1) nextOut = { dx: 80, dy: -40 };
        }
        const res = await this._api(`/api/camera/keyframes/${encodeURIComponent(kf.id)}`, 'PATCH', {
          cameraId: cam.id,
          frame: pf.value,
          x: px.value,
          y: py.value,
          zoom: pz.value,
          rotation: degToRad(pr.value),
          easing: easeSel.value,
          pathMode: pmSel.value,
          inHandle: nextIn,
          outHandle: nextOut,
          hold: holdCb.checked,
        }, { includeSeq: true });
        if (res) this._renderBody();
      });

      const headBtns = el('div', 'fm-w12-cam-inline-actions');
      headBtns.appendChild(jumpBtn);
      headBtns.appendChild(saveBtn);

      const confirmKey = `delete-kf:${kf.id}`;
      const delBtnId = `w12-cam-kf-del-${idx}`;
      if (this._confirmMode === confirmKey) {
        headBtns.appendChild(el('span', 'fm-w12-cam-confirm-msg', { text: t('w12.cam.delKfConfirm') }));
        const yes = el('button', 'fm-w12-btn is-danger', { id: `w12-cam-kf-del-yes-${idx}`, type: 'button', text: t('w12.cam.confirmYes') });
        yes.addEventListener('click', async () => {
          const res = await this._api(`/api/camera/keyframes/${encodeURIComponent(kf.id)}?cameraId=${encodeURIComponent(cam.id)}`, 'DELETE', null, { includeSeq: true });
          if (!res) return;
          this._confirmMode = null;
          this._confirmReturnFocusId = null;
          this._renderBody();
        });
        const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.cam.confirmCancel') });
        no.addEventListener('click', () => {
          this._confirmMode = null;
          this._renderBody();
          document.getElementById(delBtnId)?.focus();
        });
        headBtns.appendChild(yes);
        headBtns.appendChild(no);
        queueMicrotask(() => yes.focus());
      } else {
        const delBtn = el('button', 'fm-w12-btn', { id: delBtnId, type: 'button', text: t('w12.cam.kfDelete') });
        delBtn.addEventListener('click', () => {
          this._setConfirm(confirmKey, delBtnId);
          this._renderBody();
        });
        headBtns.appendChild(delBtn);
      }

      head.appendChild(headBtns);
      card.appendChild(head);

      const grid = el('div', 'fm-w12-cam-grid4');
      grid.appendChild(this._makeField(`w12-cam-kff-${idx}`, t('w12.cam.kfFrame'), fIn));
      grid.appendChild(this._makeField(`w12-cam-kfx-${idx}`, t('w12.cam.posX'), xIn));
      grid.appendChild(this._makeField(`w12-cam-kfy-${idx}`, t('w12.cam.posY'), yIn));
      grid.appendChild(this._makeField(`w12-cam-kfz-${idx}`, t('w12.cam.zoom'), zIn));
      grid.appendChild(this._makeField(`w12-cam-kfr-${idx}`, t('w12.cam.rotationDeg'), rIn));
      grid.appendChild(this._makeField(`w12-cam-kfe-${idx}`, t('w12.cam.kfEasing'), easeSel));
      grid.appendChild(this._makeField(`w12-cam-kfpm-${idx}`, t('w12.cam.kfPathMode'), pmSel));
      card.appendChild(grid);
      const handleGrid = el('div', 'fm-w12-cam-grid4');
      handleGrid.appendChild(this._makeField(`w12-cam-kfix-${idx}`, t('w12.cam.kfInDx'), inDxIn));
      handleGrid.appendChild(this._makeField(`w12-cam-kfiy-${idx}`, t('w12.cam.kfInDy'), inDyIn));
      handleGrid.appendChild(this._makeField(`w12-cam-kfox-${idx}`, t('w12.cam.kfOutDx'), outDxIn));
      handleGrid.appendChild(this._makeField(`w12-cam-kfoy-${idx}`, t('w12.cam.kfOutDy'), outDyIn));
      card.appendChild(handleGrid);
      card.appendChild(holdLbl);
      list.appendChild(card);
    });
    this._bodyEl.appendChild(list);
  }

  _renderShotsTab() {
    const cam = this._activeCamera();
    const bar = el('div', 'fm-w12-cam-inline-actions');
    const addBtn = el('button', 'fm-w12-btn is-accent', {
      id: 'w12-cam-add-shot-btn',
      type: 'button',
      text: t('w12.cam.addShotBtn'),
    });
    addBtn.addEventListener('click', async () => {
      const lastShot = this._doc.shots.length > 0 ? this._doc.shots[this._doc.shots.length - 1] : null;
      const start = lastShot ? lastShot.endFrame + 1 : this.getCurrentFrame();
      const maxEnd = Math.max(start, this.getDurationInFrames() - 1);
      const end = Math.max(start, Math.min(maxEnd, start + 120));
      const res = await this._api('/api/camera/shots', 'POST', {
        name: t('w12.cam.defaultShotName', { n: this._doc.shots.length + 1 }),
        cameraId: cam?.id || this._doc.activeCameraId,
        startFrame: start,
        endFrame: end,
        transition: this._doc.shots.length > 0 ? 'ease' : 'cut',
        transitionFrames: this._doc.shots.length > 0 ? 24 : 0,
      }, { includeSeq: true });
      if (res) {
        this._renderTopBar();
        this._renderBody();
      }
    });
    bar.appendChild(addBtn);
    this._bodyEl.appendChild(bar);

    if (this._doc.shots.length === 0) {
      this._bodyEl.appendChild(el('p', 'fm-w12-cam-empty', { text: t('w12.cam.shotsEmpty') }));
      return;
    }

    const transLabelKeys = {
      cut: 'w12.cam.transCut',
      ease: 'w12.cam.transEase',
      dolly: 'w12.cam.transDolly',
      pan: 'w12.cam.transPan',
      zoom: 'w12.cam.transZoom',
    };

    const list = el('div', 'fm-w12-cam-list');
    this._doc.shots.forEach((sh, idx) => {
      const card = el('div', 'fm-w12-cam-item', { 'data-shot-row': sh.id });
      const head = el('div', 'fm-w12-cam-item-head');
      head.appendChild(el('span', 'fm-w12-cam-badge', { text: `${sh.name} · f${sh.startFrame}–f${sh.endFrame}` }));

      const nameIn = el('input', 'fm-w12-cam-input', { type: 'text', value: sh.name });
      const camSel = el('select', 'fm-w12-cam-select');
      for (const c of this._doc.cameras) {
        const opt = el('option', '', { value: c.id, text: c.name });
        if (c.id === sh.cameraId) opt.selected = true;
        camSel.appendChild(opt);
      }
      const startIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '0', step: '1', value: sh.startFrame });
      const endIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '0', step: '1', value: sh.endFrame });
      const trSel = el('select', 'fm-w12-cam-select');
      for (const tr of ALLOWED_SHOT_TRANSITIONS) {
        const opt = el('option', '', { value: tr, text: t(transLabelKeys[tr]) });
        if (tr === sh.transition) opt.selected = true;
        trSel.appendChild(opt);
      }
      const tfIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '0', max: '3600', step: '1', value: sh.transitionFrames });
      const shEaseSel = el('select', 'fm-w12-cam-select');
      for (const name of EASING_CHOICES) {
        const opt = el('option', '', { value: name, text: name });
        if (name === sh.easing) opt.selected = true;
        shEaseSel.appendChild(opt);
      }

      const jumpBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.cam.kfJump') });
      jumpBtn.addEventListener('click', () => this.seekToFrame(sh.startFrame));
      const saveBtn = el('button', 'fm-w12-btn is-accent', { type: 'button', text: t('w12.cam.kfSave') });
      saveBtn.addEventListener('click', async () => {
        const ps = this._parseNumberInput(startIn, { label: t('w12.cam.shotStart'), min: 0, max: 10_000_000, integer: true });
        if (!ps.ok) return;
        const pe = this._parseNumberInput(endIn, { label: t('w12.cam.shotEnd'), min: ps.value, max: 10_000_000, integer: true });
        if (!pe.ok) return;
        const ptf = this._parseNumberInput(tfIn, { label: t('w12.cam.shotTransFrames'), min: 0, max: 3600, integer: true });
        if (!ptf.ok) return;
        const cleanName = nfc(nameIn.value).trim();
        if (!cleanName) {
          nameIn.setAttribute('aria-invalid', 'true');
          this.onStatus(t('w12.cam.invalidNumber', { field: t('w12.cam.shotName') }), 'error');
          return;
        }
        nameIn.removeAttribute('aria-invalid');
        const res = await this._api(`/api/camera/shots/${encodeURIComponent(sh.id)}`, 'PATCH', {
          name: cleanName,
          cameraId: camSel.value,
          startFrame: ps.value,
          endFrame: pe.value,
          transition: trSel.value,
          transitionFrames: ptf.value,
          easing: shEaseSel.value,
        }, { includeSeq: true });
        if (res) this._renderBody();
      });

      const headBtns = el('div', 'fm-w12-cam-inline-actions');
      headBtns.appendChild(jumpBtn);
      headBtns.appendChild(saveBtn);

      const confirmKey = `delete-shot:${sh.id}`;
      const delBtnId = `w12-cam-sh-del-${idx}`;
      if (this._confirmMode === confirmKey) {
        headBtns.appendChild(el('span', 'fm-w12-cam-confirm-msg', { text: t('w12.cam.delShotConfirm') }));
        const yes = el('button', 'fm-w12-btn is-danger', { id: `w12-cam-sh-del-yes-${idx}`, type: 'button', text: t('w12.cam.confirmYes') });
        yes.addEventListener('click', async () => {
          const res = await this._api(`/api/camera/shots/${encodeURIComponent(sh.id)}`, 'DELETE', null, { includeSeq: true });
          if (!res) return;
          this._confirmMode = null;
          this._confirmReturnFocusId = null;
          this._renderBody();
        });
        const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.cam.confirmCancel') });
        no.addEventListener('click', () => {
          this._confirmMode = null;
          this._renderBody();
          document.getElementById(delBtnId)?.focus();
        });
        headBtns.appendChild(yes);
        headBtns.appendChild(no);
        queueMicrotask(() => yes.focus());
      } else {
        const delBtn = el('button', 'fm-w12-btn', { id: delBtnId, type: 'button', text: t('w12.cam.kfDelete') });
        delBtn.addEventListener('click', () => {
          this._setConfirm(confirmKey, delBtnId);
          this._renderBody();
        });
        headBtns.appendChild(delBtn);
      }

      head.appendChild(headBtns);
      card.appendChild(head);

      const grid = el('div', 'fm-w12-cam-grid3');
      grid.appendChild(this._makeField(`w12-cam-sh-name-${idx}`, t('w12.cam.shotName'), nameIn));
      grid.appendChild(this._makeField(`w12-cam-sh-cam-${idx}`, t('w12.cam.shotCamera'), camSel));
      grid.appendChild(this._makeField(`w12-cam-sh-start-${idx}`, t('w12.cam.shotStart'), startIn));
      grid.appendChild(this._makeField(`w12-cam-sh-end-${idx}`, t('w12.cam.shotEnd'), endIn));
      grid.appendChild(this._makeField(`w12-cam-sh-tr-${idx}`, t('w12.cam.shotTransition'), trSel));
      grid.appendChild(this._makeField(`w12-cam-sh-tf-${idx}`, t('w12.cam.shotTransFrames'), tfIn));
      grid.appendChild(this._makeField(`w12-cam-sh-ease-${idx}`, t('w12.cam.kfEasing'), shEaseSel));
      card.appendChild(grid);
      list.appendChild(card);
    });
    this._bodyEl.appendChild(list);
  }

  _render3dTab() {
    const cam = this._activeCamera();
    if (!cam) return;
    const c3 = cam.camera3d;
    const nodes3d = collectStageCamera3dNodes(this.getStage());

    const banner = el('div', 'fm-w12-cam-w13-banner');
    banner.appendChild(el('span', 'fm-w12-cam-badge is-w13', { text: t('w12.cam.w13Badge') }));
    banner.appendChild(el('span', 'fm-w12-cam-w13-msg', {
      text: nodes3d.length > 0
        ? t('w12.cam.w13NodeDetected', { count: nodes3d.length })
        : t('w12.cam.w13Fallback2d'),
    }));
    this._bodyEl.appendChild(banner);

    const gridTop = el('div', 'fm-w12-cam-grid2');
    const projSel = el('select', 'fm-w12-cam-select');
    const projKeys = { '2d': 'w12.cam.proj2d', perspective3d: 'w12.cam.projPersp3d', orthographic3d: 'w12.cam.projOrtho3d' };
    for (const p of ALLOWED_PROJECTIONS) {
      const opt = el('option', '', { value: p, text: t(projKeys[p]) });
      if (p === cam.projection) opt.selected = true;
      projSel.appendChild(opt);
    }
    const ctrlSel = el('select', 'fm-w12-cam-select');
    const ctrlKeys = { orbit: 'w12.cam.ctrlOrbit', position: 'w12.cam.ctrlPosition' };
    for (const cm of ALLOWED_3D_CONTROL_MODES) {
      const opt = el('option', '', { value: cm, text: t(ctrlKeys[cm]) });
      if (cm === c3.controlMode) opt.selected = true;
      ctrlSel.appendChild(opt);
    }
    gridTop.appendChild(this._makeField('w12-cam-3d-proj', t('w12.cam.projectionLabel'), projSel));
    gridTop.appendChild(this._makeField('w12-cam-3d-ctrl', t('w12.cam.controlMode3d'), ctrlSel));
    this._bodyEl.appendChild(gridTop);

    const vecRow = (prefix, label, vec) => {
      const sec = el('fieldset', 'fm-w12-cam-fieldset');
      sec.appendChild(el('legend', 'fm-w12-cam-label', { text: label }));
      const g = el('div', 'fm-w12-cam-grid3');
      const ix = el('input', 'fm-w12-cam-input', { type: 'number', step: '0.1', value: round(vec[0], 3) });
      const iy = el('input', 'fm-w12-cam-input', { type: 'number', step: '0.1', value: round(vec[1], 3) });
      const iz = el('input', 'fm-w12-cam-input', { type: 'number', step: '0.1', value: round(vec[2], 3) });
      g.appendChild(this._makeField(`${prefix}-x`, t('w12.cam.axisX'), ix));
      g.appendChild(this._makeField(`${prefix}-y`, t('w12.cam.axisY'), iy));
      g.appendChild(this._makeField(`${prefix}-z`, t('w12.cam.axisZ'), iz));
      sec.appendChild(g);
      return {
        sec,
        read: () => {
          const rx = this._parseNumberInput(ix, { label: `${label} X`, min: -100000, max: 100000 });
          if (!rx.ok) return null;
          const ry = this._parseNumberInput(iy, { label: `${label} Y`, min: -100000, max: 100000 });
          if (!ry.ok) return null;
          const rz = this._parseNumberInput(iz, { label: `${label} Z`, min: -100000, max: 100000 });
          if (!rz.ok) return null;
          return [rx.value, ry.value, rz.value];
        },
      };
    };

    const posR = vecRow('w12-cam-3d-pos', t('w12.cam.pos3dLabel'), c3.pos3d);
    const tgtR = vecRow('w12-cam-3d-tgt', t('w12.cam.target3dLabel'), c3.target3d);
    const upR = vecRow('w12-cam-3d-up', t('w12.cam.up3dLabel'), c3.up3d);
    this._bodyEl.appendChild(posR.sec);
    this._bodyEl.appendChild(tgtR.sec);
    this._bodyEl.appendChild(upR.sec);

    const lensGrid = el('div', 'fm-w12-cam-grid3');
    const fovIn = el('input', 'fm-w12-cam-input', { type: 'number', min: String(FOV_MIN_DEG), max: String(FOV_MAX_DEG), step: '1', value: c3.fovDeg });
    const nearIn = el('input', 'fm-w12-cam-input', { type: 'number', min: String(NEAR_MIN), max: String(NEAR_MAX), step: '0.05', value: c3.near });
    const farIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '1', max: String(FAR_MAX), step: '10', value: c3.far });
    lensGrid.appendChild(this._makeField('w12-cam-3d-fov', t('w12.cam.fovDeg'), fovIn));
    lensGrid.appendChild(this._makeField('w12-cam-3d-near', t('w12.cam.nearPlane'), nearIn));
    lensGrid.appendChild(this._makeField('w12-cam-3d-far', t('w12.cam.farPlane'), farIn));
    this._bodyEl.appendChild(lensGrid);

    const orbitGrid = el('div', 'fm-w12-cam-grid3');
    const azIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '-3600', max: '3600', step: '5', value: c3.orbit.azimuthDeg });
    const elIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '-89.5', max: '89.5', step: '5', value: c3.orbit.elevationDeg });
    const distIn = el('input', 'fm-w12-cam-input', { type: 'number', min: '0.2', max: String(FAR_MAX), step: '0.5', value: c3.orbit.distance });
    orbitGrid.appendChild(this._makeField('w12-cam-3d-az', t('w12.cam.orbitAzimuth'), azIn));
    orbitGrid.appendChild(this._makeField('w12-cam-3d-el', t('w12.cam.orbitElevation'), elIn));
    orbitGrid.appendChild(this._makeField('w12-cam-3d-dist', t('w12.cam.orbitDistance'), distIn));
    this._bodyEl.appendChild(orbitGrid);

    const saveBtn = el('button', 'fm-w12-btn is-accent fm-w12-cam-btn-fit', { id: 'w12-cam-save-3d-btn', type: 'button', text: t('w12.cam.save3dBtn') });
    saveBtn.addEventListener('click', async () => {
      const pos3d = posR.read();
      if (!pos3d) return;
      const target3d = tgtR.read();
      if (!target3d) return;
      const up3d = upR.read();
      if (!up3d) return;
      const pfov = this._parseNumberInput(fovIn, { label: t('w12.cam.fovDeg'), min: FOV_MIN_DEG, max: FOV_MAX_DEG });
      if (!pfov.ok) return;
      const pnear = this._parseNumberInput(nearIn, { label: t('w12.cam.nearPlane'), min: NEAR_MIN, max: NEAR_MAX });
      if (!pnear.ok) return;
      const pfar = this._parseNumberInput(farIn, { label: t('w12.cam.farPlane'), min: pnear.value + 0.01, max: FAR_MAX });
      if (!pfar.ok) return;
      const paz = this._parseNumberInput(azIn, { label: t('w12.cam.orbitAzimuth'), min: -3600, max: 3600 });
      if (!paz.ok) return;
      const pel = this._parseNumberInput(elIn, { label: t('w12.cam.orbitElevation'), min: -89.5, max: 89.5 });
      if (!pel.ok) return;
      const pdist = this._parseNumberInput(distIn, { label: t('w12.cam.orbitDistance'), min: pnear.value + 0.05, max: FAR_MAX });
      if (!pdist.ok) return;

      const res = await this._api('/api/camera', 'PATCH', {
        enabled: true,
        camera: {
          id: cam.id,
          projection: projSel.value,
          camera3d: {
            controlMode: ctrlSel.value,
            pos3d,
            target3d,
            up3d,
            fovDeg: pfov.value,
            near: pnear.value,
            far: pfar.value,
            orbit: {
              azimuthDeg: paz.value,
              elevationDeg: pel.value,
              distance: pdist.value,
            },
          },
        },
      }, { includeSeq: true });
      if (res) {
        this.onStatus(t('w12.cam.savedOk'), 'info');
        this._renderTopBar();
      }
    });
    this._bodyEl.appendChild(saveBtn);
  }

  dispose() {
    this._ac.abort();
    if (this._isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    }
    restoreStageCameraBase(this.getStage());
    this._launchWrap?.remove();
    if (this._overlaySvg?.parentNode) this._overlaySvg.parentNode.removeChild(this._overlaySvg);
    if (this._dialog?.parentNode) this._dialog.parentNode.removeChild(this._dialog);
    if (this._backdrop?.parentNode) this._backdrop.parentNode.removeChild(this._backdrop);
    if (this.panelRegistry) {
      try {
        this.panelRegistry.unregister?.('w12-camera-director');
      } catch {
        // ignore if unsupported
      }
    }
  }
}

export default CameraPanelController;
