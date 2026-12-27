/**
 * Fremion Studio — Wave 12 System 4: Character Motion Designer UI & Interactive Rig/IK/FK Overlay (`W12-M7`, `ADR-061`)
 *
 * Pure browser-safe ESM, safe DOM builders (zero unsafe HTML sinks, zero inline style strings,
 * zero external URLs, zero legacy fonts), Obsidian Editorial CSS in `w12.css`, and 1:1 VI/EN NFC localization.
 */

import { t, normalizeNfc } from '/i18n.js';
import {
  MOTION_SCHEMA,
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_IK_LIMBS,
  STICK_PROP_SOCKETS,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
  HARD_JOINT_LIMITS,
  DEFAULT_JOINT_CONSTRAINTS,
  BUILTIN_MOTION_ACTIONS,
  STICK_SKELETON_EDGES,
  STICK_JOINT_NAMES,
  MOTION_SPACES,
  LAYER_MODES,
  RETARGET_KINDS,
  PHYSICS_MODES,
  createDefaultMotionSidecar,
  createDefaultCharacterEntry,
  clampPoseToConstraints,
  mirrorPoseLR,
  buildBuiltinPoses,
  applyMotionSidecar,
  restoreStageMotionBaseIfActive,
  solveRigIkWithConstraints,
  collectStageRigNodes,
  worldPointToRigLocal,
  roundNum,
} from '/src/studio/w12/sidecars/motion-sidecar.js';
import { transformPoint } from '/src/core/node.js';

const EASING_CHOICES = Object.freeze([
  'linear',
  'power2.in',
  'power2.out',
  'power2.inOut',
  'power3.in',
  'power3.out',
  'power3.inOut',
  'power4.out',
  'expo.out',
  'sine.inOut',
  'back.out',
]);

const DEFAULT_STAGE_W = 1920;
const DEFAULT_STAGE_H = 1080;
const IK_LIMB_SET = new Set(STICK_IK_LIMBS);
const BONE_GROUP_KEYS = Object.freeze(Object.keys(STICK_BONE_GROUPS));

function nfc(v) {
  return normalizeNfc(v);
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

function worldToScreenWithMatrix(m, wx, wy) {
  const [a, b, c, d, e, f] = m;
  return { x: a * wx + c * wy + e, y: b * wx + d * wy + f };
}

function screenToWorldWithMatrix(m, sx, sy) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return { x: 0, y: 0 };
  const dx = sx - e;
  const dy = sy - f;
  return { x: (d * dx - c * dy) / det, y: (-b * dx + a * dy) / det };
}

function radToDeg(r) {
  const d = roundNum((Number(r) || 0) * (180 / Math.PI), 1);
  return Object.is(d, -0) ? 0 : d;
}

function degToRad(deg) {
  return (Number(deg) || 0) * (Math.PI / 180);
}

function formatDeg(r) {
  return `${radToDeg(r)}°`;
}

function jointLabel(bone) {
  return t(`w12.motion.joint.${bone}`);
}

function trapModalTab(dialogEl, ev) {
  if (!dialogEl || ev.key !== 'Tab') return;
  const focusables = Array.from(
    dialogEl.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
  ).filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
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

export class MotionRigPanelController {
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
    this.getViewportTransform = typeof opts.getViewportTransform === 'function' ? opts.getViewportTransform : null;
    this.setViewportTransform = typeof opts.setViewportTransform === 'function' ? opts.setViewportTransform : null;
    this.onOpenSampleScene = typeof opts.onOpenSampleScene === 'function' ? opts.onOpenSampleScene : null;
    this.onNewScene = typeof opts.onNewScene === 'function' ? opts.onNewScene : null;
    this.onStatus = opts.onStatus ?? (() => {});
    this.onClose = typeof opts.onClose === 'function' ? opts.onClose : null;
    this.hasTopmostOverlay = typeof opts.hasTopmostOverlay === 'function' ? opts.hasTopmostOverlay : null;

    this._ac = new AbortController();
    this._isModalOpen = false;
    this._isWorkspaceActive = false;
    this._workspaceHostEl = null;
    this._prevOverlayVisibleBeforeWorkspace = null;
    this._prevViewportTransformBeforeWorkspace = null;
    this._lastAutoFrameTransform = null;
    this._activeTab = 'rig';
    this._overlayVisible = false;
    this._doc = createDefaultMotionSidecar(0);
    this._posesLibrary = { builtin: buildBuiltinPoses(), project: [], personal: [] };
    this._serverRigs = [];
    this._selectedRigId = null;
    this._selectedLayerId = null;
    this._poseSearch = '';
    this._poseScope = 'project';
    this._confirmMode = null;
    this._restoreFocusEl = null;
    this._confirmTriggerKey = null;
    this._dragState = null;
    this._pendingPoseHold = null;
    this._mutationQueue = Promise.resolve();
    this._loadSeq = 0;
    this._conDraft = null;
    this._layerDraft = null;
    this._clipDraft = null;
    this._poseDraft = null;
    this._w13Draft = null;

    this._buildOverlay();
    this._mountTriggerButton();
    this._buildModal();
    this._registerPanel();
    this._bindEvents();
  }

  get isOpen() { return this._isModalOpen || this._isWorkspaceActive; }
  get isModalOpen() { return this._isModalOpen; }
  get isWorkspaceActive() { return this._isWorkspaceActive; }
  get overlayVisible() { return this._overlayVisible; }
  get activeTab() { return this._activeTab; }
  get doc() { return this._doc; }
  get selectedRigId() { return this._selectedRigId; }

  getRestoreFocusTarget() {
    return this._restoreFocusEl;
  }

  setRestoreFocusTarget(el) {
    this._restoreFocusEl = el || null;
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

  _getRigParallax(rig = null) {
    const target = rig || this._getActiveRigNode();
    if (!target) return 1;
    if (typeof target.getEffectiveParallax === 'function') {
      const p = target.getEffectiveParallax();
      if (Number.isFinite(p)) return p;
    }
    return Number.isFinite(target.parallax) ? target.parallax : 1;
  }

  _getCameraMatrix(parallax = null) {
    const stage = this.getStage();
    const { width, height } = this._stageDims();
    const effParallax = parallax !== null && Number.isFinite(parallax) ? parallax : this._getRigParallax();
    const cam = stage?.camera;
    if (cam) {
      if (cam.isMultiCamera && typeof cam.getActiveCamera === 'function') {
        const subCam = cam.getActiveCamera();
        const vp = typeof cam.getActiveViewport === 'function' ? cam.getActiveViewport() : null;
        if (subCam && typeof subCam.getTransformMatrix === 'function') {
          if (vp && typeof vp.resolveRect === 'function') {
            const rect = vp.resolveRect(width, height);
            if (rect && rect.width > 0 && rect.height > 0 && Number.isFinite(rect.x) && Number.isFinite(rect.y)) {
              const m = subCam.getTransformMatrix(rect.width, rect.height, this._currentTimeSec(), effParallax);
              return [m[0], m[1], m[2], m[3], m[4] + rect.x, m[5] + rect.y];
            }
          }
          return subCam.getTransformMatrix(width, height, this._currentTimeSec(), effParallax);
        }
      }
      if (typeof cam.getTransformMatrix === 'function') {
        return cam.getTransformMatrix(width, height, this._currentTimeSec(), effParallax);
      }
    }
    return [1, 0, 0, 1, width * 0.5, height * 0.5];
  }

  _projectWorldPoint(wx, wy, parallax = null) {
    const mat = this._getCameraMatrix(parallax);
    return worldToScreenWithMatrix(mat, wx, wy);
  }

  _getStageRigs() {
    const stage = this.getStage();
    return stage ? collectStageRigNodes(stage) : [];
  }

  _getActiveRigNode() {
    const rigs = this._getStageRigs();
    if (rigs.length === 0) return null;
    if (this._selectedRigId) {
      const hit = rigs.find((r) => nfc(r.id) === nfc(this._selectedRigId));
      if (hit) return hit;
    }
    return rigs[0];
  }

  _ensureSelectedRigId() {
    const stageRigs = this._getStageRigs();
    if (this._selectedRigId) {
      const inStage = stageRigs.some((r) => nfc(r.id) === nfc(this._selectedRigId));
      const inDoc = this._doc.characters.some((c) => c.rigId === this._selectedRigId);
      if (inStage || inDoc) return this._selectedRigId;
    }
    if (stageRigs.length > 0) {
      this._selectedRigId = nfc(stageRigs[0].id);
      return this._selectedRigId;
    }
    if (this._doc.characters.length > 0) {
      this._selectedRigId = this._doc.characters[0].rigId;
      return this._selectedRigId;
    }
    if (this._serverRigs.length > 0) {
      this._selectedRigId = this._serverRigs[0].rigId;
      return this._selectedRigId;
    }
    return 'rig_main';
  }

  _getActiveCharacterDoc() {
    const rigId = this._ensureSelectedRigId();
    const existing = this._doc.characters.find((c) => c.rigId === rigId || c.id === rigId);
    if (existing) return existing;
    const node = this._getActiveRigNode();
    return createDefaultCharacterEntry(rigId, {
      name: rigId,
      facing: node?.facing === -1 ? -1 : 1,
      fps: VALID_CHARACTER_FPS.includes(node?.characterFps) ? node.characterFps : 60,
      expression: CHARACTER_EXPRESSIONS.includes(node?.expression) ? node.expression : 'neutral',
      basePose: node?.pose ? { ...node.pose } : undefined,
    });
  }

  _syncStageAndOverlay() {
    if (this._hasRenderStage) {
      this.renderStage();
    } else {
      this.renderOverlay();
    }
  }

  _mountTriggerButton() {
    const host = document.getElementById('character-director-section') || document.getElementById('right-panel-inspector');
    if (!host) return;
    const existing = document.getElementById('w12-open-motion-designer-btn');
    if (existing) {
      this._openBtn = existing;
      this._overlayQuickBtn = document.getElementById('w12-toggle-motion-overlay-btn');
      this._launchWrap = existing.closest('.fm-w12-motion-launch-wrap');
      return;
    }
    const wrap = el('div', 'fm-w12-motion-launch-wrap');
    const openBtn = el('button', 'fm-w12-btn fm-w12-btn-block', {
      id: 'w12-open-motion-designer-btn',
      type: 'button',
      text: t('w12.motion.openBtn'),
    });
    const overlayBtn = el('button', 'fm-w12-btn fm-w12-btn-block', {
      id: 'w12-toggle-motion-overlay-btn',
      type: 'button',
      text: this._overlayVisible ? t('w12.motion.overlayHide') : t('w12.motion.overlayToggle'),
    });
    wrap.appendChild(openBtn);
    wrap.appendChild(overlayBtn);
    const bodyEl = document.getElementById('character-director-body');
    if (bodyEl && bodyEl.parentNode === host) {
      host.insertBefore(wrap, bodyEl);
    } else {
      host.appendChild(wrap);
    }
    this._launchWrap = wrap;
    this._openBtn = openBtn;
    this._overlayQuickBtn = overlayBtn;
  }

  _buildOverlay() {
    if (!this.stageScaleBoxEl) return;
    const existing = document.getElementById('w12-motion-rig-overlay');
    if (existing) existing.remove();
    const overlay = svgEl('svg', {
      id: 'w12-motion-rig-overlay',
      class: 'fm-w12-motion-overlay',
      role: 'group',
      'aria-label': t('w12.motion.overlayAria'),
      viewBox: `0 0 ${DEFAULT_STAGE_W} ${DEFAULT_STAGE_H}`,
    });
    overlay.setAttribute('hidden', '');
    this.stageScaleBoxEl.appendChild(overlay);
    this._overlayEl = overlay;
  }

  _buildModal() {
    const existing = document.getElementById('w12-motion-backdrop');
    if (existing) existing.remove();

    const backdrop = el('div', 'fm-w12-lib-backdrop fm-w12-motion-backdrop', {
      id: 'w12-motion-backdrop',
      hidden: true,
    });
    const modal = el('div', 'fm-w12-lib-modal fm-w12-motion-modal', {
      id: 'w12-motion-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-motion-modal-title',
    });

    const header = el('div', 'fm-w12-lib-header fm-w12-motion-header');
    const titleWrap = el('div', 'fm-w12-motion-title-wrap');
    const titleEl = el('h2', 'fm-w12-lib-title fm-w12-motion-title', {
      id: 'w12-motion-modal-title',
      text: t('w12.motion.title'),
    });
    titleWrap.appendChild(titleEl);

    const tabs = el('div', 'fm-w12-lib-tabs fm-w12-motion-tabs', {
      role: 'tablist',
      'aria-label': t('w12.motion.tabsAria'),
    });
    this._tabBtns = {};
    for (const tabId of ['rig', 'layers', 'actions', 'wave13']) {
      const btn = el('button', 'fm-w12-lib-tab', {
        id: `w12-motion-tab-${tabId}`,
        type: 'button',
        role: 'tab',
        'aria-selected': String(tabId === this._activeTab),
        'aria-controls': 'w12-motion-body',
        text: t(`w12.motion.tab.${tabId}`),
      });
      if (tabId === this._activeTab) btn.classList.add('is-active');
      btn.addEventListener('click', () => this._switchTab(tabId), { signal: this._ac.signal });
      tabs.appendChild(btn);
      this._tabBtns[tabId] = btn;
    }

    const closeBtn = el('button', 'fm-w12-btn fm-w12-motion-close', {
      id: 'w12-motion-close-btn',
      type: 'button',
      'aria-label': t('w12.motion.close'),
      title: t('w12.motion.close'),
      text: '×',
    });
    closeBtn.addEventListener('click', () => {
      if (this._isWorkspaceActive) this.deactivateWorkspace({ restoreFocus: false, notifyClose: true });
      else this.close();
    }, { signal: this._ac.signal });

    header.appendChild(titleWrap);
    header.appendChild(tabs);
    header.appendChild(closeBtn);

    const body = el('div', 'fm-w12-lib-body fm-w12-motion-body', {
      id: 'w12-motion-body',
      role: 'tabpanel',
    });

    modal.appendChild(header);
    modal.appendChild(body);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    this._backdropEl = backdrop;
    this._modalEl = modal;
    this._titleEl = titleEl;
    this._tabsEl = tabs;
    this._closeBtn = closeBtn;
    this._bodyEl = body;
  }

  _registerPanel() {
    if (!this.panelRegistry || typeof this.panelRegistry.register !== 'function') return;
    if (this._overlayEl) {
      this.panelRegistry.register({
        id: 'w12-motion-rig-overlay',
        slot: 'stage-overlay',
        labelKey: 'w12.motion.title',
        order: 60,
        element: this._overlayEl,
      });
    }
  }

  _dismissConfirm({ restoreFocus = true } = {}) {
    const triggerKey = this._confirmTriggerKey || this._confirmMode;
    this._confirmMode = null;
    this._confirmTriggerKey = null;
    this._renderBody();
    if (restoreFocus && triggerKey && this._bodyEl) {
      const target = Array.from(this._bodyEl.querySelectorAll('[data-confirm-trigger]'))
        .find((node) => node.getAttribute('data-confirm-trigger') === triggerKey);
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
    }
  }

  _bindEvents() {
    const sig = this._ac.signal;
    this._openBtn?.addEventListener('click', () => this.open({ restoreFocusEl: this._openBtn }), { signal: sig });
    this._overlayQuickBtn?.addEventListener('click', () => this.toggleOverlay(), { signal: sig });

    this._backdropEl?.addEventListener('click', (ev) => {
      if (ev.target === this._backdropEl) this.close();
    }, { signal: sig });

    document.addEventListener('keydown', (ev) => {
      if (!this.isOpen) return;
      if (this._isModalOpen && ev.key === 'Tab') {
        trapModalTab(this._modalEl, ev);
        return;
      }
      if (ev.key === 'Escape' && !ev.isComposing && ev.keyCode !== 229 && !ev.defaultPrevented) {
        if (this._confirmMode) {
          if (!this._isModalOpen && this.hasTopmostOverlay?.()) return;
          ev.preventDefault();
          ev.stopPropagation();
          this._dismissConfirm({ restoreFocus: true });
          return;
        }
        if (this._isModalOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          this.close();
        }
      }
    }, { signal: sig });

    if (this._overlayEl) {
      this._overlayEl.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      }, { capture: true, signal: sig });
      this._overlayEl.addEventListener('pointerdown', (ev) => this._onOverlayPointerDown(ev), { signal: sig });
      this._overlayEl.addEventListener('pointermove', (ev) => this._onOverlayPointerMove(ev), { signal: sig });
      this._overlayEl.addEventListener('pointerup', (ev) => this._onOverlayPointerUp(ev), { signal: sig });
      this._overlayEl.addEventListener('pointercancel', (ev) => this._onOverlayPointerCancel(ev), { signal: sig });
    }
  }

  _onOverlayPointerDown(ev) {
    if (ev.button !== 0 || !this._overlayVisible) return;
    const handle = ev.target?.closest?.('[data-ik-limb]');
    if (!handle) return;
    const limb = handle.getAttribute('data-ik-limb');
    if (!IK_LIMB_SET.has(limb)) return;
    const rig = this._getActiveRigNode();
    if (!rig) return;

    ev.preventDefault();
    ev.stopPropagation();
    const prevPose = { ...rig.pose };
    const prevIkTarget = rig.ikTargets?.[limb] ? { ...rig.ikTargets[limb] } : null;
    this._dragState = {
      pointerId: ev.pointerId,
      limb,
      rig,
      rigId: nfc(rig.id),
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
      prevPose,
      prevIkTarget,
      hadIkTarget: prevIkTarget !== null,
      latestPose: { ...prevPose },
    };
    try {
      this._overlayEl.setPointerCapture(ev.pointerId);
    } catch {
      // ignore if unsupported
    }
  }

  _pointerEventToRigLocal(ev, rig) {
    let sx;
    let sy;
    const ctm = typeof this._overlayEl.getScreenCTM === 'function' ? this._overlayEl.getScreenCTM() : null;
    if (ctm && typeof ctm.inverse === 'function' && typeof DOMPoint === 'function') {
      try {
        const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
        sx = pt.x;
        sy = pt.y;
      } catch {
        sx = undefined;
      }
    }
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
      const rect = this._overlayEl.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
      const { width, height } = this._stageDims();
      sx = ((ev.clientX - rect.left) / rect.width) * width;
      sy = ((ev.clientY - rect.top) / rect.height) * height;
    }
    const mat = this._getCameraMatrix(this._getRigParallax(rig));
    const worldPt = screenToWorldWithMatrix(mat, sx, sy);
    return worldPointToRigLocal(rig, worldPt);
  }

  _onOverlayPointerMove(ev) {
    const ds = this._dragState;
    if (!ds || ev.pointerId !== ds.pointerId) return;
    ev.preventDefault();
    if (!ds.moved) {
      if (Math.hypot(ev.clientX - ds.startX, ev.clientY - ds.startY) <= 1) {
        return;
      }
      ds.moved = true;
      if (ds.rig.ikTargets && ds.rig.ikTargets[ds.limb]) {
        ds.rig.ikTargets = { ...ds.rig.ikTargets, [ds.limb]: null };
      }
    }
    const localTarget = this._pointerEventToRigLocal(ev, ds.rig);
    const charDoc = this._getActiveCharacterDoc();
    try {
      const solved = solveRigIkWithConstraints(ds.rig, ds.limb, localTarget, charDoc.jointConstraints);
      const nextPose = clampPoseToConstraints({ ...ds.rig.pose, ...solved.pose }, charDoc.jointConstraints, { fillDefaults: true });
      ds.rig.pose = { ...nextPose };
      if (typeof ds.rig._syncJointNodes === 'function' && typeof ds.rig._solveJoints === 'function') {
        ds.rig._syncJointNodes(ds.rig._solveJoints());
      }
      ds.latestPose = nextPose;
      this.renderOverlay();
    } catch (err) {
      this.onStatus(t('w12.motion.errorPrefix', { error: err?.message || 'IK error' }), 'error');
    }
  }

  async _onOverlayPointerUp(ev) {
    const ds = this._dragState;
    if (!ds || ev.pointerId !== ds.pointerId) return;
    this._dragState = null;
    try {
      this._overlayEl.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    if (!ds.moved) {
      return;
    }
    this._pendingPoseHold = { rig: ds.rig, pose: { ...ds.latestPose }, limb: ds.limb, clearIk: ds.hadIkTarget };
    try {
      const charDoc = this._getActiveCharacterDoc();
      const bodyPayload = { pose: ds.latestPose };
      if (ds.hadIkTarget) {
        bodyPayload.ikTargets = { ...(charDoc.ikTargets || {}), [ds.limb]: null };
      }
      await this._enqueueMutation(() => this._apiPost(`/api/motion/characters/${encodeURIComponent(ds.rigId)}/pose`, {
        ...bodyPayload,
        expectedSeq: this._doc.seq,
      }));
      this._pendingPoseHold = null;
      this.onStatus(t('w12.motion.ikCommitted', { limb: ds.limb }));
      this._syncStageAndOverlay();
    } catch (err) {
      this._pendingPoseHold = null;
      ds.rig.pose = { ...ds.prevPose };
      if (ds.hadIkTarget && ds.rig.ikTargets) {
        ds.rig.ikTargets = { ...ds.rig.ikTargets, [ds.limb]: ds.prevIkTarget };
      }
      if (typeof ds.rig._syncJointNodes === 'function' && typeof ds.rig._solveJoints === 'function') {
        ds.rig._syncJointNodes(ds.rig._solveJoints());
      }
      this.renderOverlay();
      this.onStatus(t('w12.motion.errorPrefix', { error: err?.message || 'Save failed' }), 'error');
    }
  }

  _onOverlayPointerCancel(ev) {
    const ds = this._dragState;
    if (!ds || ev.pointerId !== ds.pointerId) return;
    this._dragState = null;
    try {
      this._overlayEl.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    ds.rig.pose = { ...ds.prevPose };
    if (ds.hadIkTarget && ds.rig.ikTargets) {
      ds.rig.ikTargets = { ...ds.rig.ikTargets, [ds.limb]: ds.prevIkTarget };
    }
    if (typeof ds.rig._syncJointNodes === 'function' && typeof ds.rig._solveJoints === 'function') {
      ds.rig._syncJointNodes(ds.rig._solveJoints());
    }
    this.renderOverlay();
    this.onStatus(t('w12.motion.ikCancelled'));
  }

  _enqueueMutation(task) {
    const run = this._mutationQueue.catch(() => {}).then(task);
    this._mutationQueue = run.catch(() => {});
    return run;
  }

  async _apiRequest(method, url, body = undefined, { applyDoc = true } = {}) {
    const headers = this.buildHeaders();
    if (body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || json.ok === false) {
      const err = new Error(json?.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    if (applyDoc && json.motion) this._doc = json.motion;
    return json;
  }

  async _apiPost(url, body) {
    const json = await this._apiRequest('POST', url, body);
    this._syncStageAndOverlay();
    if (this.isOpen) this._renderBody();
    return json;
  }

  async load() {
    const seq = ++this._loadSeq;
    try {
      const json = await this._apiRequest('GET', '/api/motion', undefined, { applyDoc: false });
      if (seq !== this._loadSeq) return this._doc;
      this._doc = json.motion || createDefaultMotionSidecar(0);
      this._serverRigs = Array.isArray(json.rigs) ? json.rigs : [];
      if (json.poses) this._posesLibrary = json.poses;
      this._ensureSelectedRigId();
      this._syncStageAndOverlay();
      if (this.isOpen) this._renderBody({ fromBackground: true });
      return this._doc;
    } catch {
      return this._doc;
    }
  }

  async handleServerUpdate() {
    await this.load();
  }

  resetForSceneSwitch() {
    this._loadSeq += 1;
    this._dragState = null;
    this._pendingPoseHold = null;
    this._conDraft = null;
    this._layerDraft = null;
    this._clipDraft = null;
    this._poseDraft = null;
    this._w13Draft = null;
    this._confirmMode = null;
    this._confirmTriggerKey = null;
    this._lastAutoFrameTransform = null;
    if (this._isWorkspaceActive && this.setViewportTransform) {
      this._lastAutoFrameTransform = { zoom: 1, panX: 0, panY: 0 };
      this.setViewportTransform({ zoom: 1, panX: 0, panY: 0 });
    }
    this._selectedRigId = null;
    this._selectedLayerId = null;
    this._serverRigs = [];
    this._doc = createDefaultMotionSidecar(0);
    const stage = this.getStage();
    if (stage) restoreStageMotionBaseIfActive(stage);
    this.renderOverlay();
    if (this.isOpen) this._renderBody();
  }

  restoreIfInactive() {
    if (!this._doc?.enabled || !Array.isArray(this._doc.characters) || this._doc.characters.length === 0) {
      const stage = this.getStage();
      if (stage) restoreStageMotionBaseIfActive(stage);
    }
  }

  applyAtFrame(frame) {
    const stage = this.getStage();
    if (!stage) return;
    if (this._dragState) return;
    applyMotionSidecar(stage, this._doc, frame, { sceneFps: this.getFps() });
    if (this._pendingPoseHold?.rig) {
      const hold = this._pendingPoseHold;
      hold.rig.pose = { ...hold.pose };
      if (hold.clearIk && hold.rig.ikTargets) {
        hold.rig.ikTargets = { ...hold.rig.ikTargets, [hold.limb]: null };
      }
      if (typeof hold.rig._syncJointNodes === 'function' && typeof hold.rig._solveJoints === 'function') {
        hold.rig._syncJointNodes(hold.rig._solveJoints());
      }
    }
  }

  toggleOverlay(forceState) {
    this._overlayVisible = typeof forceState === 'boolean' ? forceState : !this._overlayVisible;
    if (this._overlayQuickBtn) {
      this._overlayQuickBtn.textContent = this._overlayVisible ? t('w12.motion.overlayHide') : t('w12.motion.overlayToggle');
      this._overlayQuickBtn.classList.toggle('is-active', this._overlayVisible);
    }
    this.renderOverlay();
    if (this.isOpen) this._renderBody();
    return this._overlayVisible;
  }

  renderOverlay() {
    const svg = this._overlayEl;
    if (!svg) return;
    clearEl(svg);
    if (!this._overlayVisible) {
      svg.setAttribute('hidden', '');
      return;
    }
    const rig = this._getActiveRigNode();
    if (!rig) {
      svg.setAttribute('hidden', '');
      return;
    }
    const { width, height } = this._stageDims();
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.removeAttribute('hidden');

    const pts = rig.getJointPositions();
    const wm = typeof rig.getWorldMatrix === 'function' ? rig.getWorldMatrix() : [1, 0, 0, 1, rig.x ?? 0, rig.y ?? 0];
    const rigParallax = this._getRigParallax(rig);
    const screenPts = {};
    for (const name of STICK_JOINT_NAMES) {
      if (!pts[name]) continue;
      const wp = transformPoint(wm, pts[name].x, pts[name].y);
      screenPts[name] = this._projectWorldPoint(wp.x, wp.y, rigParallax);
    }

    // Skeleton bone lines
    for (const [a, b] of STICK_SKELETON_EDGES) {
      const pa = screenPts[a];
      const pb = screenPts[b];
      if (!pa || !pb) continue;
      svg.appendChild(svgEl('line', {
        x1: roundNum(pa.x, 1),
        y1: roundNum(pa.y, 1),
        x2: roundNum(pb.x, 1),
        y2: roundNum(pb.y, 1),
        class: 'fm-w12-motion-bone',
      }));
    }

    // FK joint pivots
    for (const name of STICK_JOINT_NAMES) {
      const sp = screenPts[name];
      if (!sp || IK_LIMB_SET.has(name)) continue;
      svg.appendChild(svgEl('circle', {
        cx: roundNum(sp.x, 1),
        cy: roundNum(sp.y, 1),
        r: name === 'pelvis' ? 7 : 5,
        class: name === 'pelvis' ? 'fm-w12-motion-joint is-root' : 'fm-w12-motion-joint',
        'data-joint': name,
      }));
    }

    // Draggable IK limb handles (handL, handR, footL, footR)
    for (const limb of STICK_IK_LIMBS) {
      const sp = screenPts[limb];
      if (!sp) continue;
      const g = svgEl('g', {
        class: 'fm-w12-motion-ik-handle',
        'data-ik-limb': limb,
        role: 'button',
        'aria-label': t('w12.motion.ikHandleAria', { limb }),
        tabindex: '0',
      });
      g.appendChild(svgEl('circle', {
        cx: roundNum(sp.x, 1),
        cy: roundNum(sp.y, 1),
        r: 22,
        class: 'fm-w12-motion-ik-hit',
      }));
      g.appendChild(svgEl('circle', {
        cx: roundNum(sp.x, 1),
        cy: roundNum(sp.y, 1),
        r: 10,
        class: limb.startsWith('hand') ? 'fm-w12-motion-ik-dot is-hand' : 'fm-w12-motion-ik-dot is-foot',
      }));
      const isLeftLimb = limb.endsWith('L');
      const lbl = svgEl('text', {
        x: roundNum(isLeftLimb ? sp.x - 28 : sp.x + 28, 1),
        y: roundNum(sp.y + 9, 1),
        'text-anchor': isLeftLimb ? 'end' : 'start',
        class: 'fm-w12-motion-ik-label',
      });
      lbl.textContent = limb;
      g.appendChild(lbl);
      svg.appendChild(g);
    }
  }

  _syncCloseButtonPresentation() {
    if (!this._closeBtn) return;
    if (this._isWorkspaceActive) {
      const label = t('w12.motion.backToStage');
      this._closeBtn.textContent = `← ${label}`;
      this._closeBtn.setAttribute('aria-label', label);
      this._closeBtn.title = label;
    } else {
      const label = t('w12.motion.close');
      this._closeBtn.textContent = '×';
      this._closeBtn.setAttribute('aria-label', label);
      this._closeBtn.title = label;
    }
  }

  _computeRigScreenBounds(rig) {
    if (!rig || typeof rig.getJointPositions !== 'function') return null;
    const pts = rig.getJointPositions();
    if (!pts) return null;
    const wm = typeof rig.getWorldMatrix === 'function' ? rig.getWorldMatrix() : [1, 0, 0, 1, rig.x ?? 0, rig.y ?? 0];
    const rigParallax = this._getRigParallax(rig);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const name of STICK_JOINT_NAMES) {
      if (!pts[name]) continue;
      const wp = transformPoint(wm, pts[name].x, pts[name].y);
      const sp = this._projectWorldPoint(wp.x, wp.y, rigParallax);
      if (!Number.isFinite(sp.x) || !Number.isFinite(sp.y)) continue;
      if (sp.x < minX) minX = sp.x;
      if (sp.x > maxX) maxX = sp.x;
      if (sp.y < minY) minY = sp.y;
      if (sp.y > maxY) maxY = sp.y;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
    const pad = Math.max(40, (Number(rig.headRadius) || 18) * 2.5);
    minX -= pad;
    maxX += pad;
    minY -= pad * 1.3;
    maxY += pad * 0.9;
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
    };
  }

  autoFrameActiveRig() {
    if (!this.setViewportTransform) return false;
    const rig = this._getActiveRigNode();
    if (!rig) {
      if (this._isWorkspaceActive && this.setViewportTransform) {
        this._lastAutoFrameTransform = { zoom: 1, panX: 0, panY: 0 };
        this.setViewportTransform({ zoom: 1, panX: 0, panY: 0 });
      }
      return false;
    }
    const bounds = this._computeRigScreenBounds(rig);
    if (!bounds) return false;
    if (typeof window !== 'undefined' && window.innerWidth <= 960) {
      this._lastAutoFrameTransform = { zoom: 1, panX: 0, panY: 0 };
      this.setViewportTransform({ zoom: 1, panX: 0, panY: 0 });
      return true;
    }
    const { width: W, height: H } = this._stageDims();
    const fitZ = Math.min((W * 0.55) / bounds.width, (H * 0.62) / bounds.height);
    const zoom = roundNum(Math.max(1.15, Math.min(2.0, fitZ)), 2);
    const baseW = Number.parseFloat(this.stageScaleBoxEl?.style?.width) || this.stageScaleBoxEl?.clientWidth || W;
    const baseH = Number.parseFloat(this.stageScaleBoxEl?.style?.height) || this.stageScaleBoxEl?.clientHeight || H;
    const scaleX = baseW > 0 ? baseW / W : 1;
    const scaleY = baseH > 0 ? baseH / H : 1;
    const panX = roundNum((W * 0.5 - bounds.cx) * scaleX * zoom, 1);
    const panY = roundNum((H * 0.5 - bounds.cy) * scaleY * zoom, 1);
    this._lastAutoFrameTransform = { zoom, panX, panY };
    this.setViewportTransform({ zoom, panX, panY });
    return true;
  }

  reframeOnResize() {
    if (!this._isWorkspaceActive || !this._lastAutoFrameTransform || !this.getViewportTransform) return false;
    const cur = this.getViewportTransform();
    const last = this._lastAutoFrameTransform;
    if (
      !cur
      || Math.abs((cur.zoom ?? 1) - last.zoom) > 0.01
      || Math.abs((cur.panX ?? 0) - last.panX) > 1.0
      || Math.abs((cur.panY ?? 0) - last.panY) > 1.0
    ) {
      return false;
    }
    return this.autoFrameActiveRig();
  }

  activateWorkspace(dockHostEl, { restoreFocusEl = null, tab = null } = {}) {
    if (!dockHostEl || !this._modalEl) return;
    if (this._isModalOpen) {
      this._isModalOpen = false;
      if (this._backdropEl) this._backdropEl.hidden = true;
    }
    const alreadyDocked = this._isWorkspaceActive;
    if (!alreadyDocked) {
      this._prevOverlayVisibleBeforeWorkspace = this._overlayVisible;
      this._prevViewportTransformBeforeWorkspace = this.getViewportTransform ? this.getViewportTransform() : null;
    }
    this._restoreFocusEl = restoreFocusEl || this._restoreFocusEl || null;
    if (tab && this._tabBtns[tab]) this._activeTab = tab;
    this._workspaceHostEl = dockHostEl;
    this._isWorkspaceActive = true;
    this._confirmMode = null;
    this._confirmTriggerKey = null;

    if (this._backdropEl) this._backdropEl.hidden = true;
    if (this._modalEl.parentNode !== dockHostEl) {
      dockHostEl.appendChild(this._modalEl);
    }
    this._modalEl.classList.add('is-docked');
    this._modalEl.setAttribute('role', 'region');
    this._modalEl.setAttribute('aria-modal', 'false');
    this._syncCloseButtonPresentation();
    this._updateTabButtons();

    this.toggleOverlay(true);
    if (!alreadyDocked) {
      this.autoFrameActiveRig();
    }
    this._renderBody();
    this.load().catch(() => {});
  }

  deactivateWorkspace({ restoreFocus = false, notifyClose = false } = {}) {
    if (!this._isWorkspaceActive) return;
    this._isWorkspaceActive = false;
    this._confirmMode = null;
    this._confirmTriggerKey = null;

    const prevOverlay = this._prevOverlayVisibleBeforeWorkspace;
    this._prevOverlayVisibleBeforeWorkspace = null;
    if (prevOverlay === false) {
      this.toggleOverlay(false);
    }

    const prevVp = this._prevViewportTransformBeforeWorkspace;
    this._prevViewportTransformBeforeWorkspace = null;
    this._lastAutoFrameTransform = null;
    if (prevVp && this.setViewportTransform) {
      this.setViewportTransform(prevVp);
    }

    if (this._modalEl) {
      this._modalEl.classList.remove('is-docked');
      this._modalEl.setAttribute('role', 'dialog');
      this._modalEl.setAttribute('aria-modal', 'true');
      if (this._backdropEl && this._modalEl.parentNode !== this._backdropEl) {
        this._backdropEl.appendChild(this._modalEl);
      }
    }
    this._workspaceHostEl = null;
    this._syncCloseButtonPresentation();

    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      try { target.focus(); } catch { /* ignore */ }
    }
    if (notifyClose) {
      this.onClose?.();
    }
  }

  open({ restoreFocusEl = null, tab = null } = {}) {
    if (this._isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    }
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    if (tab && this._tabBtns[tab]) this._activeTab = tab;
    this._isModalOpen = true;
    this._confirmMode = null;
    if (this._modalEl) {
      this._modalEl.classList.remove('is-docked');
      this._modalEl.setAttribute('role', 'dialog');
      this._modalEl.setAttribute('aria-modal', 'true');
      if (this._backdropEl && this._modalEl.parentNode !== this._backdropEl) {
        this._backdropEl.appendChild(this._modalEl);
      }
    }
    this._syncCloseButtonPresentation();
    if (this._backdropEl) this._backdropEl.hidden = false;
    this._updateTabButtons();
    this._renderBody();
    this.load().catch(() => {});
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
    this._confirmTriggerKey = null;
    if (this._backdropEl) this._backdropEl.hidden = true;
    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (restoreFocus && target && typeof target.focus === 'function' && target.isConnected) {
      try { target.focus(); } catch { /* ignore */ }
    }
    if (notifyClose) {
      this.onClose?.();
    }
  }

  _switchTab(tabId) {
    if (!this._tabBtns[tabId]) return;
    this._activeTab = tabId;
    this._confirmMode = null;
    this._updateTabButtons();
    this._renderBody();
  }

  _updateTabButtons() {
    for (const [id, btn] of Object.entries(this._tabBtns || {})) {
      const active = id === this._activeTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
  }

  refreshLanguage() {
    if (this._titleEl) this._titleEl.textContent = t('w12.motion.title');
    if (this._tabsEl) this._tabsEl.setAttribute('aria-label', t('w12.motion.tabsAria'));
    this._syncCloseButtonPresentation();
    for (const [id, btn] of Object.entries(this._tabBtns || {})) {
      btn.textContent = t(`w12.motion.tab.${id}`);
    }
    if (this._openBtn) this._openBtn.textContent = t('w12.motion.openBtn');
    if (this._overlayQuickBtn) {
      this._overlayQuickBtn.textContent = this._overlayVisible ? t('w12.motion.overlayHide') : t('w12.motion.overlayToggle');
    }
    if (this._overlayEl) this._overlayEl.setAttribute('aria-label', t('w12.motion.overlayAria'));
    if (this.isOpen) this._renderBody();
    if (this._overlayVisible) this.renderOverlay();
  }

  _renderRigStatusBadge(badgeEl) {
    if (!badgeEl) return;
    const seq = this._doc?.seq ?? 0;
    const isCustomActive = Boolean(this._doc?.enabled);
    const label = isCustomActive ? t('w12.motion.statusCustomActive') : t('w12.motion.statusDefault');
    clearEl(badgeEl);
    badgeEl.classList.toggle('is-active', isCustomActive);
    badgeEl.setAttribute('title', `seq:${seq}`);
    badgeEl.setAttribute('data-seq', String(seq));
    badgeEl.appendChild(document.createTextNode(nfc(label)));
    badgeEl.appendChild(el('span', 'fm-w12-motion-seq-meta fm-sr-only', { text: ` · seq:${seq}` }));
  }

  _renderBody({ fromBackground = false } = {}) {
    if (!this._bodyEl) return;
    if (fromBackground && this._bodyEl.contains(document.activeElement)) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        const badge = this._bodyEl.querySelector('.fm-w12-motion-rig-bar .fm-w12-motion-badge');
        this._renderRigStatusBadge(badge);
        return;
      }
    }
    clearEl(this._bodyEl);
    if (this._activeTab === 'rig') this._renderRigTab(this._bodyEl);
    else if (this._activeTab === 'layers') this._renderLayersTab(this._bodyEl);
    else if (this._activeTab === 'actions') this._renderActionsTab(this._bodyEl);
    else if (this._activeTab === 'wave13') this._renderWave13Tab(this._bodyEl);
  }

  _buildRigHeader(container, charDoc) {
    const row = el('div', 'fm-w12-motion-rig-bar');
    const rigIds = new Set();
    for (const r of this._getStageRigs()) rigIds.add(nfc(r.id));
    for (const r of this._serverRigs) rigIds.add(r.rigId);
    for (const c of this._doc.characters) rigIds.add(c.rigId);
    if (rigIds.size === 0) rigIds.add(charDoc.rigId);

    const lbl = el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-rig-select', text: t('w12.motion.rigLabel') });
    const sel = el('select', 'fm-w12-lib-input fm-w12-motion-select', { id: 'w12-motion-rig-select' });
    for (const rid of rigIds) {
      const opt = el('option', '', { value: rid, text: rid });
      if (rid === charDoc.rigId) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => {
      this._selectedRigId = sel.value;
      this._selectedLayerId = null;
      this._renderBody();
      this.renderOverlay();
    });

    const overlayBtn = el('button', `fm-w12-btn${this._overlayVisible ? ' is-active' : ''}`, {
      id: 'w12-motion-modal-overlay-btn',
      type: 'button',
      text: this._overlayVisible ? t('w12.motion.overlayHide') : t('w12.motion.overlayToggle'),
    });
    overlayBtn.addEventListener('click', () => this.toggleOverlay());

    const badge = el('span', 'fm-w12-motion-badge');
    this._renderRigStatusBadge(badge);

    row.appendChild(lbl);
    row.appendChild(sel);
    row.appendChild(overlayBtn);
    row.appendChild(badge);
    container.appendChild(row);
  }

  _renderEmptyRigCard(container) {
    const card = el('div', 'fm-w12-motion-empty-card', { id: 'w12-motion-empty-rig-card' });
    card.appendChild(el('h3', 'fm-w12-motion-empty-title', { text: t('w12.motion.emptyRigTitle') }));
    card.appendChild(el('p', 'fm-w12-motion-empty-desc', { text: t('w12.motion.emptyRigDesc') }));
    const acts = el('div', 'fm-w12-motion-empty-actions');
    const sampleBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-motion-open-sample-btn',
      type: 'button',
      text: t('w12.motion.openSampleBtn'),
    });
    sampleBtn.addEventListener('click', async () => {
      if (!this.onOpenSampleScene) return;
      sampleBtn.disabled = true;
      try {
        await this.onOpenSampleScene();
      } finally {
        if (sampleBtn.isConnected) sampleBtn.disabled = false;
      }
    });
    const newBtn = el('button', 'fm-w12-btn', {
      id: 'w12-motion-new-scene-btn',
      type: 'button',
      text: t('w12.motion.newSceneBtn'),
    });
    newBtn.addEventListener('click', () => {
      this.onNewScene?.();
    });
    acts.appendChild(sampleBtn);
    acts.appendChild(newBtn);
    card.appendChild(acts);
    container.appendChild(card);
  }

  _renderRigTab(container) {
    const charDoc = this._getActiveCharacterDoc();
    this._buildRigHeader(container, charDoc);

    if (this._getStageRigs().length === 0) {
      this._renderEmptyRigCard(container);
    }

    // Quick Pose Meta Controls (Expression, Facing, FPS, Mirror L<->R)
    const metaSet = el('fieldset', 'fm-w12-motion-fieldset');
    metaSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.poseControls') }));
    const metaGrid = el('div', 'fm-w12-motion-grid4');

    const exprWrap = el('div', 'fm-w12-motion-field');
    exprWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-expr', text: t('w12.motion.expression') }));
    const exprSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-expr' });
    for (const e of CHARACTER_EXPRESSIONS) {
      const o = el('option', '', { value: e, text: t(`w12.motion.expr.${e}`) });
      if (e === charDoc.expression) o.selected = true;
      exprSel.appendChild(o);
    }
    exprWrap.appendChild(exprSel);

    const fpsWrap = el('div', 'fm-w12-motion-field');
    fpsWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-fps', text: t('w12.motion.fps') }));
    const fpsSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-fps' });
    for (const f of VALID_CHARACTER_FPS) {
      const o = el('option', '', { value: String(f), text: `${f} fps` });
      if (f === charDoc.fps) o.selected = true;
      fpsSel.appendChild(o);
    }
    fpsWrap.appendChild(fpsSel);

    const faceWrap = el('div', 'fm-w12-motion-field');
    faceWrap.appendChild(el('span', 'fm-w12-motion-lbl', { text: t('w12.motion.facing') }));
    const faceGroup = el('div', 'fm-w12-motion-btn-row');
    const faceR = el('button', `fm-w12-btn${charDoc.facing === 1 ? ' is-active' : ''}`, { id: 'w12-motion-facing-r', type: 'button', text: t('w12.motion.facingRight') });
    const faceL = el('button', `fm-w12-btn${charDoc.facing === -1 ? ' is-active' : ''}`, { id: 'w12-motion-facing-l', type: 'button', text: t('w12.motion.facingLeft') });
    faceR.addEventListener('click', () => this._savePose(charDoc.rigId, { facing: 1 }));
    faceL.addEventListener('click', () => this._savePose(charDoc.rigId, { facing: -1 }));
    faceGroup.appendChild(faceL);
    faceGroup.appendChild(faceR);
    faceWrap.appendChild(faceGroup);

    const mirrorWrap = el('div', 'fm-w12-motion-field');
    mirrorWrap.appendChild(el('span', 'fm-w12-motion-lbl', { text: t('w12.motion.mirrorLabel') }));
    const mirrorBtn = el('button', 'fm-w12-btn', { id: 'w12-motion-mirror-btn', type: 'button', text: t('w12.motion.mirrorBtn') });
    mirrorBtn.addEventListener('click', () => {
      const mirrored = mirrorPoseLR(draftPose);
      this._savePose(charDoc.rigId, { pose: mirrored });
    });
    mirrorWrap.appendChild(mirrorBtn);

    metaGrid.appendChild(exprWrap);
    metaGrid.appendChild(fpsWrap);
    metaGrid.appendChild(faceWrap);
    metaGrid.appendChild(mirrorWrap);
    metaSet.appendChild(metaGrid);
    container.appendChild(metaSet);

    exprSel.addEventListener('change', () => this._savePose(charDoc.rigId, { expression: exprSel.value }));
    fpsSel.addEventListener('change', () => this._savePose(charDoc.rigId, { fps: Number(fpsSel.value) }));

    // FK Sliders for all 10 STICK_POSE_BONE_KEYS
    const fkSet = el('fieldset', 'fm-w12-motion-fieldset');
    fkSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.fkBonesLegend') }));
    const fkGrid = el('div', 'fm-w12-motion-grid2');
    const draftPose = { ...charDoc.basePose };

    for (const bone of STICK_POSE_BONE_KEYS) {
      const c = charDoc.jointConstraints?.[bone] || DEFAULT_JOINT_CONSTRAINTS[bone];
      const field = el('div', 'fm-w12-motion-slider-row');
      const id = `w12-motion-bone-${bone}`;
      const degId = `w12-motion-bone-deg-${bone}`;
      const humanName = jointLabel(bone);
      const initRad = Number(draftPose[bone]) || 0;
      const initTitle = `${bone} · ${roundNum(initRad, 2)} rad`;

      const lblRow = el('div', 'fm-w12-motion-slider-head');
      const lbl = el('label', 'fm-w12-motion-lbl', { for: id, text: humanName, title: initTitle });
      const degGroup = el('div', 'fm-w12-motion-deg-group');
      const readout = el('span', 'fm-w12-motion-mono fm-w12-motion-deg-readout', {
        text: formatDeg(initRad),
        title: initTitle,
      });
      const degInput = el('input', 'fm-w12-lib-input fm-w12-motion-deg-input', {
        id: degId,
        type: 'number',
        step: '0.1',
        min: String(radToDeg(c.minAngle)),
        max: String(radToDeg(c.maxAngle)),
        value: String(radToDeg(initRad)),
        'aria-label': `${humanName} (°)`,
        title: initTitle,
      });
      const unit = el('span', 'fm-w12-motion-deg-unit', { 'aria-hidden': 'true', text: '°' });
      degGroup.appendChild(readout);
      degGroup.appendChild(degInput);
      degGroup.appendChild(unit);
      lblRow.appendChild(lbl);
      lblRow.appendChild(degGroup);

      const input = el('input', 'fm-w12-motion-range', {
        id,
        type: 'range',
        min: String(c.minAngle),
        max: String(c.maxAngle),
        step: '0.02',
        value: String(initRad),
        title: initTitle,
      });

      const applyBoneRad = (rawRad, { syncDegInput = true } = {}) => {
        const clampedVal = Math.max(c.minAngle, Math.min(c.maxAngle, Number(rawRad) || 0));
        draftPose[bone] = clampedVal;
        const tip = `${bone} · ${roundNum(clampedVal, 2)} rad`;
        input.value = String(clampedVal);
        input.title = tip;
        lbl.title = tip;
        readout.textContent = formatDeg(clampedVal);
        readout.title = tip;
        degInput.title = tip;
        if (syncDegInput) degInput.value = String(radToDeg(clampedVal));
        const rig = this._getActiveRigNode();
        if (rig) {
          const clamped = clampPoseToConstraints(draftPose, charDoc.jointConstraints, { fillDefaults: true });
          rig.pose = { ...clamped };
          if (typeof rig._syncJointNodes === 'function' && typeof rig._solveJoints === 'function') {
            rig._syncJointNodes(rig._solveJoints());
          }
          this.renderOverlay();
        }
      };

      input.addEventListener('input', () => {
        applyBoneRad(Number(input.value), { syncDegInput: true });
      });
      input.addEventListener('change', () => {
        this._savePose(charDoc.rigId, { pose: draftPose });
      });
      degInput.addEventListener('input', () => {
        if (degInput.value === '' || !Number.isFinite(Number(degInput.value))) return;
        applyBoneRad(degToRad(Number(degInput.value)), { syncDegInput: false });
      });
      degInput.addEventListener('change', () => {
        if (degInput.value === '' || !Number.isFinite(Number(degInput.value))) {
          degInput.value = String(radToDeg(draftPose[bone]));
          return;
        }
        applyBoneRad(degToRad(Number(degInput.value)), { syncDegInput: true });
        this._savePose(charDoc.rigId, { pose: draftPose });
      });

      field.appendChild(lblRow);
      field.appendChild(input);
      fkGrid.appendChild(field);
    }
    fkSet.appendChild(fkGrid);
    container.appendChild(fkSet);

    // Anatomical Joint Constraints Editor (all 10 STICK_POSE_BONE_KEYS)
    const conSet = el('fieldset', 'fm-w12-motion-fieldset');
    conSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.constraintsLegend') }));
    const conGrid = el('div', 'fm-w12-motion-grid2');
    const conDraft = (this._conDraft && this._conDraft.rigId === charDoc.rigId)
      ? this._conDraft.values
      : Object.fromEntries(STICK_POSE_BONE_KEYS.map((bone) => [
          bone,
          { ...(charDoc.jointConstraints?.[bone] || DEFAULT_JOINT_CONSTRAINTS[bone]) },
        ]));
    this._conDraft = { rigId: charDoc.rigId, values: conDraft };
    for (const bone of STICK_POSE_BONE_KEYS) {
      const c = conDraft[bone] || DEFAULT_JOINT_CONSTRAINTS[bone];
      const hard = HARD_JOINT_LIMITS[bone];
      const humanName = jointLabel(bone);
      const wrap = el('div', 'fm-w12-motion-con-row');
      wrap.appendChild(el('span', 'fm-w12-motion-mono', {
        text: `${humanName} (${t(`w12.motion.rule.${c.rule}`)})`,
        title: `${bone} · ${formatDeg(c.minAngle)} .. ${formatDeg(c.maxAngle)}`,
      }));
      const minBox = el('div', 'fm-w12-motion-con-head');
      const minDeg = el('span', 'fm-w12-motion-con-deg', {
        text: formatDeg(c.minAngle),
        title: `${bone} · ${roundNum(c.minAngle, 2)} rad`,
      });
      minBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: `w12-motion-con-min-${bone}`, text: t('w12.motion.conMinLabel') }));
      const minIn = el('input', 'fm-w12-lib-input fm-w12-motion-num', {
        id: `w12-motion-con-min-${bone}`,
        type: 'number',
        step: '0.05',
        min: String(hard.minAngle),
        max: String(hard.maxAngle),
        value: String(c.minAngle),
        'aria-label': `${humanName} ${t('w12.motion.conMinLabel')}`,
        title: `${bone} · ${roundNum(c.minAngle, 2)} rad (${formatDeg(c.minAngle)})`,
      });
      minBox.appendChild(minIn);
      minBox.appendChild(minDeg);
      const maxBox = el('div', 'fm-w12-motion-con-head');
      const maxDeg = el('span', 'fm-w12-motion-con-deg', {
        text: formatDeg(c.maxAngle),
        title: `${bone} · ${roundNum(c.maxAngle, 2)} rad`,
      });
      maxBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: `w12-motion-con-max-${bone}`, text: t('w12.motion.conMaxLabel') }));
      const maxIn = el('input', 'fm-w12-lib-input fm-w12-motion-num', {
        id: `w12-motion-con-max-${bone}`,
        type: 'number',
        step: '0.05',
        min: String(hard.minAngle),
        max: String(hard.maxAngle),
        value: String(c.maxAngle),
        'aria-label': `${humanName} ${t('w12.motion.conMaxLabel')}`,
        title: `${bone} · ${roundNum(c.maxAngle, 2)} rad (${formatDeg(c.maxAngle)})`,
      });
      maxBox.appendChild(maxIn);
      maxBox.appendChild(maxDeg);
      const updateBound = (inputEl, degEl, key) => {
        if (inputEl.value === '') return;
        const n = Number(inputEl.value);
        if (Number.isFinite(n)) {
          conDraft[bone][key] = n;
          degEl.textContent = formatDeg(n);
          degEl.title = `${bone} · ${roundNum(n, 2)} rad`;
          inputEl.title = `${bone} · ${roundNum(n, 2)} rad (${formatDeg(n)})`;
        }
      };
      minIn.addEventListener('input', () => updateBound(minIn, minDeg, 'minAngle'));
      minIn.addEventListener('change', () => updateBound(minIn, minDeg, 'minAngle'));
      maxIn.addEventListener('input', () => updateBound(maxIn, maxDeg, 'maxAngle'));
      maxIn.addEventListener('change', () => updateBound(maxIn, maxDeg, 'maxAngle'));
      wrap.appendChild(minBox);
      wrap.appendChild(maxBox);
      conGrid.appendChild(wrap);
    }
    conSet.appendChild(conGrid);
    const conActions = el('div', 'fm-w12-motion-btn-row');
    const saveConBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-motion-save-constraints-btn',
      type: 'button',
      text: t('w12.motion.saveConstraintsBtn'),
    });
    saveConBtn.addEventListener('click', () => {
      saveConBtn.disabled = true;
      this._enqueueMutation(() => this._apiPost(`/api/motion/characters/${encodeURIComponent(charDoc.rigId)}/constraints`, {
        jointConstraints: conDraft,
        expectedSeq: this._doc.seq,
      })).then(() => {
        if (this._conDraft?.rigId === charDoc.rigId) this._conDraft = null;
        this.onStatus(t('w12.motion.savedOk'));
      }).catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'))
        .finally(() => { saveConBtn.disabled = false; });
    });
    conActions.appendChild(saveConBtn);

    if (this._confirmMode === 'reset') {
      const confirmTxt = el('span', 'fm-w12-motion-confirm-text', { text: t('w12.motion.resetConfirm') });
      const yesBtn = el('button', 'fm-w12-btn fm-w12-btn-danger', { id: 'w12-motion-reset-confirm-btn', type: 'button', text: t('w12.motion.confirmYes') });
      const noBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.cancel') });
      yesBtn.addEventListener('click', async () => {
        yesBtn.disabled = true;
        try {
          await this._enqueueMutation(() => this._apiRequest('DELETE', '/api/motion', { expectedSeq: this._doc.seq }));
          this._confirmMode = null;
          this._confirmTriggerKey = null;
          this._selectedLayerId = null;
          this._conDraft = null;
          this._layerDraft = null;
          this._clipDraft = null;
          this._w13Draft = null;
          this.restoreIfInactive();
          this._syncStageAndOverlay();
          this._renderBody();
          this.onStatus(t('w12.motion.resetOk'));
        } catch (err) {
          this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error');
        } finally {
          yesBtn.disabled = false;
        }
      });
      noBtn.addEventListener('click', () => this._dismissConfirm({ restoreFocus: true }));
      conActions.appendChild(confirmTxt);
      conActions.appendChild(yesBtn);
      conActions.appendChild(noBtn);
    } else {
      const resetBtn = el('button', 'fm-w12-btn', {
        id: 'w12-motion-reset-btn',
        type: 'button',
        'data-confirm-trigger': 'reset',
        text: t('w12.motion.resetBtn'),
      });
      resetBtn.addEventListener('click', () => {
        this._confirmMode = 'reset';
        this._confirmTriggerKey = 'reset';
        this._renderBody();
      });
      conActions.appendChild(resetBtn);
    }
    conSet.appendChild(conActions);
    container.appendChild(conSet);
  }

  _savePose(rigId, partialBody) {
    return this._enqueueMutation(() => this._apiPost(`/api/motion/characters/${encodeURIComponent(rigId)}/pose`, {
      ...partialBody,
      expectedSeq: this._doc.seq,
    })).then(() => { this.onStatus(t('w12.motion.savedOk')); return true; })
      .catch((err) => { this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'); return false; });
  }

  _renderLayersTab(container) {
    const charDoc = this._getActiveCharacterDoc();
    this._buildRigHeader(container, charDoc);

    // Add Layer form
    const layerDraft = (this._layerDraft && this._layerDraft.rigId === charDoc.rigId)
      ? this._layerDraft
      : { rigId: charDoc.rigId, name: '', mode: 'override', boneGroup: 'all' };
    this._layerDraft = layerDraft;

    const addSet = el('fieldset', 'fm-w12-motion-fieldset');
    addSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.addLayerLegend') }));
    const addRow = el('div', 'fm-w12-motion-grid4');

    const nameBox = el('div', 'fm-w12-motion-field');
    nameBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-layer-name', text: t('w12.motion.layerNameLabel') }));
    const nameIn = el('input', 'fm-w12-lib-input', {
      id: 'w12-motion-layer-name',
      type: 'text',
      placeholder: t('w12.motion.layerNamePlaceholder'),
      value: layerDraft.name,
    });
    nameIn.addEventListener('input', () => { layerDraft.name = nameIn.value; });
    nameBox.appendChild(nameIn);

    const modeBox = el('div', 'fm-w12-motion-field');
    modeBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-layer-mode', text: t('w12.motion.layerModeLabel') }));
    const modeSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-layer-mode' });
    for (const m of LAYER_MODES) {
      const o = el('option', '', { value: m, text: t(`w12.motion.mode.${m}`) });
      if (m === layerDraft.mode) o.selected = true;
      modeSel.appendChild(o);
    }
    modeSel.addEventListener('change', () => { layerDraft.mode = modeSel.value; });
    modeBox.appendChild(modeSel);

    const groupBox = el('div', 'fm-w12-motion-field');
    groupBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-layer-group', text: t('w12.motion.boneGroupLabel') }));
    const groupSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-layer-group' });
    for (const g of BONE_GROUP_KEYS) {
      const o = el('option', '', { value: g, text: t(`w12.motion.group.${g}`) });
      if (g === layerDraft.boneGroup) o.selected = true;
      groupSel.appendChild(o);
    }
    groupSel.addEventListener('change', () => { layerDraft.boneGroup = groupSel.value; });
    groupBox.appendChild(groupSel);

    const addBtnWrap = el('div', 'fm-w12-motion-add-btn-wrap');
    const addBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-motion-add-layer-btn',
      type: 'button',
      text: t('w12.motion.addLayerBtn'),
    });
    addBtn.addEventListener('click', () => {
      addBtn.disabled = true;
      this._enqueueMutation(() => this._apiPost('/api/motion/layers', {
        rigId: charDoc.rigId,
        name: nameIn.value.trim() || `Layer ${charDoc.layers.length + 1}`,
        mode: modeSel.value,
        boneGroup: groupSel.value,
        weight: 1,
        expectedSeq: this._doc.seq,
      })).then((res) => {
        if (res.layer?.id) this._selectedLayerId = res.layer.id;
        if (this._layerDraft === layerDraft) this._layerDraft = null;
        this.onStatus(t('w12.motion.layerAddedOk'));
        this._renderBody();
      }).catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'))
        .finally(() => { addBtn.disabled = false; });
    });
    addBtnWrap.appendChild(addBtn);

    addRow.appendChild(nameBox);
    addRow.appendChild(modeBox);
    addRow.appendChild(groupBox);
    addRow.appendChild(addBtnWrap);
    addSet.appendChild(addRow);
    container.appendChild(addSet);

    if (charDoc.layers.length === 0) {
      container.appendChild(el('p', 'fm-w12-motion-empty', { text: t('w12.motion.noLayers') }));
      return;
    }

    if (!this._selectedLayerId || !charDoc.layers.some((l) => l.id === this._selectedLayerId)) {
      this._selectedLayerId = charDoc.layers[0].id;
    }

    const list = el('div', 'fm-w12-motion-list');
    for (const layer of charDoc.layers) {
      const card = el('div', `fm-w12-motion-item${layer.id === this._selectedLayerId ? ' is-selected' : ''}`);
      const head = el('div', 'fm-w12-motion-item-head');
      const selectBtn = el('button', 'fm-w12-btn', {
        type: 'button',
        text: `${layer.name} (${t(`w12.motion.mode.${layer.mode}`)} · ${t(`w12.motion.group.${layer.boneGroup}`)})`,
      });
      selectBtn.addEventListener('click', () => {
        this._selectedLayerId = layer.id;
        this._renderBody();
      });

      const toggleBtn = el('button', `fm-w12-btn${layer.enabled ? ' is-active' : ''}`, {
        type: 'button',
        text: layer.enabled ? t('w12.motion.enabled') : t('w12.motion.disabled'),
      });
      toggleBtn.addEventListener('click', () => {
        this._enqueueMutation(() => this._apiRequest('PATCH', `/api/motion/layers/${encodeURIComponent(layer.id)}`, {
          rigId: charDoc.rigId,
          enabled: !layer.enabled,
          expectedSeq: this._doc.seq,
        })).then(() => { this._syncStageAndOverlay(); this._renderBody(); })
          .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
      });

      const weightWrap = el('div', 'fm-w12-motion-weight-wrap');
      const weightId = `w12-motion-layer-weight-${layer.id}`;
      weightWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: weightId, text: t('w12.motion.weightLabel') }));
      const weightIn = el('input', 'fm-w12-motion-range fm-w12-motion-weight', {
        id: weightId,
        type: 'range',
        min: '0',
        max: '1',
        step: '0.05',
        value: String(layer.weight),
        'aria-label': t('w12.motion.weightAria', { name: layer.name }),
      });
      weightIn.addEventListener('change', () => {
        this._enqueueMutation(() => this._apiRequest('PATCH', `/api/motion/layers/${encodeURIComponent(layer.id)}`, {
          rigId: charDoc.rigId,
          weight: Number(weightIn.value),
          expectedSeq: this._doc.seq,
        })).then(() => { this._syncStageAndOverlay(); this._renderBody(); })
          .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
      });
      weightWrap.appendChild(weightIn);

      head.appendChild(selectBtn);
      head.appendChild(toggleBtn);
      head.appendChild(weightWrap);
      head.appendChild(el('span', 'fm-w12-motion-mono', { text: `${Math.round(layer.weight * 100)}%` }));

      const cKey = `del-layer:${layer.id}`;
      if (this._confirmMode === cKey) {
        const yes = el('button', 'fm-w12-btn fm-w12-btn-danger', { type: 'button', text: t('w12.motion.confirmYes') });
        const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.cancel') });
        yes.addEventListener('click', () => {
          this._enqueueMutation(() => this._apiRequest(
            'DELETE',
            `/api/motion/layers/${encodeURIComponent(layer.id)}?rigId=${encodeURIComponent(charDoc.rigId)}`,
            { expectedSeq: this._doc.seq },
          )).then(() => { this._confirmMode = null; this._confirmTriggerKey = null; this._syncStageAndOverlay(); this._renderBody(); })
            .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
        });
        no.addEventListener('click', () => this._dismissConfirm({ restoreFocus: true }));
        head.appendChild(yes);
        head.appendChild(no);
      } else {
        const del = el('button', 'fm-w12-btn', { type: 'button', 'data-confirm-trigger': cKey, text: t('w12.motion.deleteBtn') });
        del.addEventListener('click', () => {
          this._confirmMode = cKey;
          this._confirmTriggerKey = cKey;
          this._renderBody();
        });
        head.appendChild(del);
      }
      card.appendChild(head);
      list.appendChild(card);
    }
    container.appendChild(list);

    // Keyframes for selected layer
    const activeLayer = charDoc.layers.find((l) => l.id === this._selectedLayerId);
    if (!activeLayer) return;
    const kfSet = el('fieldset', 'fm-w12-motion-fieldset');
    kfSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.keyframesLegend', { layer: activeLayer.name }) }));

    const kfAddRow = el('div', 'fm-w12-motion-btn-row');
    const easeBox = el('div', 'fm-w12-motion-weight-wrap');
    easeBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-kf-ease', text: t('w12.motion.easingLabel') }));
    const easeSel = el('select', 'fm-w12-lib-input fm-w12-motion-select', { id: 'w12-motion-kf-ease' });
    for (const e of EASING_CHOICES) {
      const o = el('option', '', { value: e, text: e });
      if (e === 'power3.inOut') o.selected = true;
      easeSel.appendChild(o);
    }
    easeBox.appendChild(easeSel);
    const addKfBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-motion-add-kf-btn',
      type: 'button',
      text: t('w12.motion.addKfAtPlayhead', { frame: this.getCurrentFrame() }),
    });
    addKfBtn.addEventListener('click', () => {
      addKfBtn.disabled = true;
      const rig = this._getActiveRigNode();
      const poseNow = rig?.pose ? { ...rig.pose } : { ...charDoc.basePose };
      this._enqueueMutation(() => this._apiPost('/api/motion/keyframes', {
        rigId: charDoc.rigId,
        layerId: activeLayer.id,
        frame: this.getCurrentFrame(),
        pose: poseNow,
        expression: charDoc.expression,
        facing: charDoc.facing,
        easing: easeSel.value,
        expectedSeq: this._doc.seq,
      })).then(() => this.onStatus(t('w12.motion.kfAddedOk')))
        .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'))
        .finally(() => { addKfBtn.disabled = false; });
    });
    kfAddRow.appendChild(easeBox);
    kfAddRow.appendChild(addKfBtn);
    kfSet.appendChild(kfAddRow);

    if (activeLayer.keyframes.length === 0) {
      kfSet.appendChild(el('p', 'fm-w12-motion-empty', { text: t('w12.motion.noKeyframes') }));
    } else {
      for (const kf of activeLayer.keyframes) {
        const kr = el('div', 'fm-w12-motion-item-head fm-w12-motion-kf-row');
        const jump = el('button', 'fm-w12-btn', { type: 'button', text: `f${kf.frame}` });
        jump.addEventListener('click', () => this.seekToFrame(kf.frame));
        kr.appendChild(jump);
        const kfEaseSel = el('select', 'fm-w12-lib-input fm-w12-motion-select', {
          'aria-label': `${t('w12.motion.easingLabel')} f${kf.frame}`,
        });
        for (const e of EASING_CHOICES) {
          const o = el('option', '', { value: e, text: e });
          if (e === kf.easing) o.selected = true;
          kfEaseSel.appendChild(o);
        }
        kfEaseSel.addEventListener('change', () => {
          this._enqueueMutation(() => this._apiRequest('PATCH', `/api/motion/keyframes/${encodeURIComponent(kf.id)}`, {
            rigId: charDoc.rigId,
            layerId: activeLayer.id,
            easing: kfEaseSel.value,
            expectedSeq: this._doc.seq,
          })).then(() => { this._syncStageAndOverlay(); this._renderBody(); this.onStatus(t('w12.motion.kfUpdatedOk')); })
            .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
        });
        kr.appendChild(kfEaseSel);
        if (kf.expression) {
          kr.appendChild(el('span', 'fm-w12-motion-mono', { text: t(`w12.motion.expr.${kf.expression}`) }));
        }
        const updPoseBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.updateKfPoseBtn') });
        updPoseBtn.addEventListener('click', () => {
          const rig = this._getActiveRigNode();
          const poseNow = rig?.pose ? { ...rig.pose } : { ...charDoc.basePose };
          this._enqueueMutation(() => this._apiRequest('PATCH', `/api/motion/keyframes/${encodeURIComponent(kf.id)}`, {
            rigId: charDoc.rigId,
            layerId: activeLayer.id,
            pose: poseNow,
            expression: charDoc.expression,
            facing: charDoc.facing,
            expectedSeq: this._doc.seq,
          })).then(() => { this._syncStageAndOverlay(); this._renderBody(); this.onStatus(t('w12.motion.kfUpdatedOk')); })
            .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
        });
        kr.appendChild(updPoseBtn);
        const ck = `del-kf:${kf.id}`;
        if (this._confirmMode === ck) {
          const yes = el('button', 'fm-w12-btn fm-w12-btn-danger', { type: 'button', text: t('w12.motion.confirmYes') });
          const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.cancel') });
          yes.addEventListener('click', () => {
            this._enqueueMutation(() => this._apiRequest(
              'DELETE',
              `/api/motion/keyframes/${encodeURIComponent(kf.id)}?rigId=${encodeURIComponent(charDoc.rigId)}&layerId=${encodeURIComponent(activeLayer.id)}`,
              { expectedSeq: this._doc.seq },
            )).then(() => { this._confirmMode = null; this._confirmTriggerKey = null; this._syncStageAndOverlay(); this._renderBody(); })
              .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
          });
          no.addEventListener('click', () => this._dismissConfirm({ restoreFocus: true }));
          kr.appendChild(yes);
          kr.appendChild(no);
        } else {
          const del = el('button', 'fm-w12-btn', { type: 'button', 'data-confirm-trigger': ck, text: t('w12.motion.deleteBtn') });
          del.addEventListener('click', () => {
            this._confirmMode = ck;
            this._confirmTriggerKey = ck;
            this._renderBody();
          });
          kr.appendChild(del);
        }
        kfSet.appendChild(kr);
      }
    }
    container.appendChild(kfSet);
  }

  _renderActionsTab(container) {
    const charDoc = this._getActiveCharacterDoc();
    this._buildRigHeader(container, charDoc);

    // Action Clip Builder
    const clipDraft = (this._clipDraft && this._clipDraft.rigId === charDoc.rigId)
      ? this._clipDraft
      : {
          rigId: charDoc.rigId,
          actionId: BUILTIN_MOTION_ACTIONS[0]?.id || 'idle',
          startFrame: String(this.getCurrentFrame()),
          durationFrames: '60',
          speed: '1',
          loop: false,
          reverse: false,
        };
    this._clipDraft = clipDraft;

    const clipSet = el('fieldset', 'fm-w12-motion-fieldset');
    clipSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.clipsLegend') }));
    const grid = el('div', 'fm-w12-motion-grid4');

    const actionWrap = el('div', 'fm-w12-motion-field');
    actionWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-clip-action', text: t('w12.motion.actionLabel') }));
    const actionSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-clip-action' });
    for (const a of BUILTIN_MOTION_ACTIONS) {
      const o = el('option', '', { value: a.id, text: `${a.label} (${a.defaultDurationFrames}f)` });
      if (a.id === clipDraft.actionId) o.selected = true;
      actionSel.appendChild(o);
    }
    actionSel.addEventListener('change', () => { clipDraft.actionId = actionSel.value; });
    actionWrap.appendChild(actionSel);

    const startWrap = el('div', 'fm-w12-motion-field');
    startWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-clip-start', text: t('w12.motion.startFrame') }));
    const startIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-clip-start', type: 'number', min: '0', value: clipDraft.startFrame });
    startIn.addEventListener('input', () => { clipDraft.startFrame = startIn.value; });
    startWrap.appendChild(startIn);

    const durWrap = el('div', 'fm-w12-motion-field');
    durWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-clip-dur', text: t('w12.motion.durationFrames') }));
    const durIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-clip-dur', type: 'number', min: '1', value: clipDraft.durationFrames });
    durIn.addEventListener('input', () => { clipDraft.durationFrames = durIn.value; });
    durWrap.appendChild(durIn);

    const speedWrap = el('div', 'fm-w12-motion-field');
    speedWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-clip-speed', text: t('w12.motion.speed') }));
    const speedIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-clip-speed', type: 'number', min: '0.1', max: '8', step: '0.1', value: clipDraft.speed });
    speedIn.addEventListener('input', () => { clipDraft.speed = speedIn.value; });
    speedWrap.appendChild(speedIn);

    const flags = el('div', 'fm-w12-motion-btn-row');
    const loopLbl = el('label', 'fm-w12-motion-check');
    const loopCb = el('input', '', { id: 'w12-motion-clip-loop', type: 'checkbox' });
    loopCb.checked = Boolean(clipDraft.loop);
    loopCb.addEventListener('change', () => { clipDraft.loop = loopCb.checked; });
    loopLbl.appendChild(loopCb);
    loopLbl.appendChild(el('span', '', { text: t('w12.motion.loop') }));

    const revLbl = el('label', 'fm-w12-motion-check');
    const revCb = el('input', '', { id: 'w12-motion-clip-rev', type: 'checkbox' });
    revCb.checked = Boolean(clipDraft.reverse);
    revCb.addEventListener('change', () => { clipDraft.reverse = revCb.checked; });
    revLbl.appendChild(revCb);
    revLbl.appendChild(el('span', '', { text: t('w12.motion.reverse') }));

    const addClipBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', { id: 'w12-motion-add-clip-btn', type: 'button', text: t('w12.motion.addClipBtn') });
    addClipBtn.addEventListener('click', () => {
      addClipBtn.disabled = true;
      this._enqueueMutation(() => this._apiPost('/api/motion/clips', {
        rigId: charDoc.rigId,
        actionId: actionSel.value,
        startFrame: Number(startIn.value) || 0,
        durationFrames: Math.max(1, Number(durIn.value) || 60),
        speed: Number(speedIn.value) || 1,
        loop: loopCb.checked,
        reverse: revCb.checked,
        expectedSeq: this._doc.seq,
      })).then(() => {
        if (this._clipDraft === clipDraft) this._clipDraft = null;
        this.onStatus(t('w12.motion.clipAddedOk'));
      }).catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'))
        .finally(() => { addClipBtn.disabled = false; });
    });

    grid.appendChild(actionWrap);
    grid.appendChild(startWrap);
    grid.appendChild(durWrap);
    grid.appendChild(speedWrap);
    flags.appendChild(loopLbl);
    flags.appendChild(revLbl);
    flags.appendChild(addClipBtn);
    clipSet.appendChild(grid);
    clipSet.appendChild(flags);

    if (charDoc.clips.length === 0) {
      clipSet.appendChild(el('p', 'fm-w12-motion-empty', { text: t('w12.motion.noClips') }));
    } else {
      for (const clip of charDoc.clips) {
        const cr = el('div', 'fm-w12-motion-item-head fm-w12-motion-kf-row');
        const actionDef = BUILTIN_MOTION_ACTIONS.find((a) => a.id === clip.actionId);
        cr.appendChild(el('span', 'fm-w12-motion-mono', {
          text: `${actionDef?.label || clip.name || clip.actionId} [f${clip.startFrame}..${clip.startFrame + clip.durationFrames}] ×${clip.speed}${clip.reverse ? ' ↺' : ''}${clip.loop ? ' ∞' : ''}`,
        }));
        const revBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.reverseBtn') });
        revBtn.addEventListener('click', () => {
          this._enqueueMutation(() => this._apiRequest('PATCH', `/api/motion/clips/${encodeURIComponent(clip.id)}`, { rigId: charDoc.rigId, toggleReverse: true, expectedSeq: this._doc.seq }))
            .then(() => { this._syncStageAndOverlay(); this._renderBody(); })
            .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
        });
        const dupBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.dupBtn') });
        dupBtn.addEventListener('click', () => {
          this._enqueueMutation(() => this._apiPost('/api/motion/clips', { rigId: charDoc.rigId, duplicateFromId: clip.id, expectedSeq: this._doc.seq }))
            .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
        });
        cr.appendChild(revBtn);
        cr.appendChild(dupBtn);
        const ck = `del-clip:${clip.id}`;
        if (this._confirmMode === ck) {
          const yes = el('button', 'fm-w12-btn fm-w12-btn-danger', { type: 'button', text: t('w12.motion.confirmYes') });
          const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.cancel') });
          yes.addEventListener('click', () => {
            this._enqueueMutation(() => this._apiRequest(
              'DELETE',
              `/api/motion/clips/${encodeURIComponent(clip.id)}?rigId=${encodeURIComponent(charDoc.rigId)}`,
              { expectedSeq: this._doc.seq },
            )).then(() => { this._confirmMode = null; this._confirmTriggerKey = null; this._syncStageAndOverlay(); this._renderBody(); })
              .catch((err) => this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error'));
          });
          no.addEventListener('click', () => this._dismissConfirm({ restoreFocus: true }));
          cr.appendChild(yes);
          cr.appendChild(no);
        } else {
          const del = el('button', 'fm-w12-btn', { type: 'button', 'data-confirm-trigger': ck, text: t('w12.motion.deleteBtn') });
          del.addEventListener('click', () => {
            this._confirmMode = ck;
            this._confirmTriggerKey = ck;
            this._renderBody();
          });
          cr.appendChild(del);
        }
        clipSet.appendChild(cr);
      }
    }
    container.appendChild(clipSet);

    // Pose Library (Built-in + Project + Personal)
    const poseDraft = this._poseDraft || { name: '', scope: this._poseScope };
    this._poseDraft = poseDraft;

    const poseSet = el('fieldset', 'fm-w12-motion-fieldset');
    poseSet.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.poseLibLegend') }));
    const saveRow = el('div', 'fm-w12-motion-grid3');
    const poseNameBox = el('div', 'fm-w12-motion-field');
    poseNameBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-pose-name', text: t('w12.motion.poseNameLabel') }));
    const poseNameIn = el('input', 'fm-w12-lib-input', {
      id: 'w12-motion-pose-name',
      type: 'text',
      placeholder: t('w12.motion.poseNamePlaceholder'),
      value: poseDraft.name,
    });
    poseNameIn.addEventListener('input', () => { poseDraft.name = poseNameIn.value; });
    poseNameBox.appendChild(poseNameIn);

    const scopeBox = el('div', 'fm-w12-motion-field');
    scopeBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-pose-scope', text: t('w12.motion.poseScopeLabel') }));
    const scopeSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-pose-scope' });
    scopeSel.appendChild(el('option', '', { value: 'project', text: t('w12.motion.scopeProject') }));
    scopeSel.appendChild(el('option', '', { value: 'personal', text: t('w12.motion.scopePersonal') }));
    scopeSel.value = poseDraft.scope || this._poseScope;
    scopeSel.addEventListener('change', () => {
      this._poseScope = scopeSel.value;
      poseDraft.scope = scopeSel.value;
    });
    scopeBox.appendChild(scopeSel);

    const savePoseWrap = el('div', 'fm-w12-motion-add-btn-wrap');
    const savePoseBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', { id: 'w12-motion-save-pose-btn', type: 'button', text: t('w12.motion.savePoseBtn') });
    savePoseBtn.addEventListener('click', () => {
      savePoseBtn.disabled = true;
      const rig = this._getActiveRigNode();
      const poseNow = rig?.pose ? { ...rig.pose } : { ...charDoc.basePose };
      const chosenName = poseNameIn.value.trim() || t('w12.motion.defaultPoseName');
      const chosenScope = scopeSel.value;
      this._enqueueMutation(() => this._apiPost('/api/motion/poses', {
        name: chosenName,
        pose: poseNow,
        expression: charDoc.expression,
        scope: chosenScope,
        expectedSeq: this._doc.seq,
      })).then(async () => {
        if (this._poseDraft === poseDraft) this._poseDraft = null;
        await this.load();
        this.onStatus(t('w12.motion.poseSavedOk'));
      }).catch((err) => {
        this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error');
      }).finally(() => {
        savePoseBtn.disabled = false;
      });
    });
    savePoseWrap.appendChild(savePoseBtn);
    saveRow.appendChild(poseNameBox);
    saveRow.appendChild(scopeBox);
    saveRow.appendChild(savePoseWrap);
    poseSet.appendChild(saveRow);

    const searchBox = el('div', 'fm-w12-motion-field');
    searchBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-pose-search', text: t('w12.motion.poseSearchLabel') }));
    const searchIn = el('input', 'fm-w12-lib-input fm-w12-motion-search', {
      id: 'w12-motion-pose-search',
      type: 'search',
      placeholder: t('w12.motion.poseSearchPlaceholder'),
      value: this._poseSearch,
    });
    searchBox.appendChild(searchIn);
    poseSet.appendChild(searchBox);

    const pGrid = el('div', 'fm-w12-motion-pose-grid');
    const renderPoseCards = ({ restoreFocusKey = null } = {}) => {
      clearEl(pGrid);
      const q = this._poseSearch.normalize('NFC').trim().toLowerCase();
      const allPoses = [
        ...(this._posesLibrary.project || []),
        ...(this._posesLibrary.personal || []),
        ...(this._posesLibrary.builtin || buildBuiltinPoses()),
      ].filter((p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));

      for (const p of allPoses) {
        const card = el('div', 'fm-w12-motion-pose-card');
        card.appendChild(el('span', 'fm-w12-motion-pose-name', { text: p.name }));
        card.appendChild(el('span', 'fm-w12-motion-badge', { text: t(`w12.motion.source.${p.source}`) }));
        const applyBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.applyPoseBtn') });
        applyBtn.addEventListener('click', () => this._savePose(charDoc.rigId, { pose: p.pose, expression: p.expression }));
        card.appendChild(applyBtn);
        if (p.source === 'project' || p.source === 'personal') {
          const ck = `del-pose:${p.source}:${p.id}`;
          if (this._confirmMode === ck) {
            const btnRow = el('div', 'fm-w12-motion-btn-row');
            const yes = el('button', 'fm-w12-btn fm-w12-btn-danger', { type: 'button', text: t('w12.motion.confirmYes') });
            const no = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.cancel') });
            yes.addEventListener('click', async () => {
              yes.disabled = true;
              try {
                await this._enqueueMutation(() => this._apiRequest('DELETE', `/api/motion/poses/${encodeURIComponent(p.id)}?scope=${p.source}`, { expectedSeq: this._doc.seq }));
                this._confirmMode = null;
                this._confirmTriggerKey = null;
                await this.load();
              } catch (err) {
                this.onStatus(t('w12.motion.errorPrefix', { error: err.message }), 'error');
              } finally {
                yes.disabled = false;
              }
            });
            no.addEventListener('click', () => {
              const key = this._confirmTriggerKey || ck;
              this._confirmMode = null;
              this._confirmTriggerKey = null;
              renderPoseCards({ restoreFocusKey: key });
            });
            btnRow.appendChild(yes);
            btnRow.appendChild(no);
            card.appendChild(btnRow);
          } else {
            const del = el('button', 'fm-w12-btn', { type: 'button', 'data-confirm-trigger': ck, text: t('w12.motion.deleteBtn') });
            del.addEventListener('click', () => {
              this._confirmMode = ck;
              this._confirmTriggerKey = ck;
              renderPoseCards();
            });
            card.appendChild(del);
          }
        }
        pGrid.appendChild(card);
      }
      if (restoreFocusKey) {
        const target = Array.from(pGrid.querySelectorAll('[data-confirm-trigger]'))
          .find((node) => node.getAttribute('data-confirm-trigger') === restoreFocusKey);
        target?.focus();
      }
    };
    searchIn.addEventListener('input', () => {
      this._poseSearch = searchIn.value;
      renderPoseCards();
    });
    renderPoseCards();
    poseSet.appendChild(pGrid);
    container.appendChild(poseSet);
  }

  _renderWave13Tab(container) {
    const charDoc = this._getActiveCharacterDoc();
    this._buildRigHeader(container, charDoc);

    const badgeRow = el('div', 'fm-w12-motion-w13-banner');
    badgeRow.appendChild(el('span', 'fm-w12-motion-w13-badge', { text: `${MOTION_SCHEMA} · ${t('w12.motion.w13Ready')}` }));
    badgeRow.appendChild(el('span', 'fm-w12-motion-empty', { text: t('w12.motion.w13Desc') }));
    container.appendChild(badgeRow);

    const summaryBar = el('div', 'fm-w13-motion-summary-bar', { id: 'w13-motion-summary-bar' });
    const sumSpaceEl = el('span', '', { id: 'w13-motion-sum-space' });
    const sumSmEl = el('span', '', { id: 'w13-motion-sum-sm' });
    const sumBehEl = el('span', '', { id: 'w13-motion-sum-behavior' });
    const sumPhysEl = el('span', '', { id: 'w13-motion-sum-physics' });
    summaryBar.appendChild(sumSpaceEl);
    summaryBar.appendChild(sumSmEl);
    summaryBar.appendChild(sumBehEl);
    summaryBar.appendChild(sumPhysEl);
    container.appendChild(summaryBar);

    const set = el('fieldset', 'fm-w12-motion-fieldset');
    set.appendChild(el('legend', 'fm-w12-motion-legend', { text: t('w12.motion.w13SeamsLegend') }));

    const draft = (this._w13Draft && this._w13Draft.rigId === charDoc.rigId)
      ? this._w13Draft
      : {
          rigId: charDoc.rigId,
          space: charDoc.space || '2d',
          retargetKind: charDoc.retargetSource?.kind || 'manual',
          retargetRef: charDoc.retargetSource?.sourceRef || '',
          retargetConfidenceMin: charDoc.retargetSource?.confidenceMin ?? 0.5,
          retargetFps: charDoc.retargetSource?.fps ?? charDoc.fps,
          retargetMapping: charDoc.retargetSource?.mapping ? { ...charDoc.retargetSource.mapping } : {},
          mood: charDoc.behaviorIntent?.mood || 'curious',
          focusTargetId: charDoc.behaviorIntent?.focusTargetId || '',
          energy: charDoc.behaviorIntent?.energy ?? 0.5,
          notes: charDoc.behaviorIntent?.notes || '',
          smText: charDoc.stateMachine ? JSON.stringify(charDoc.stateMachine, null, 2) : '',
          physList: Array.isArray(charDoc.physicsBindings) ? charDoc.physicsBindings.map((b) => ({ ...b })) : [],
        };
    this._w13Draft = draft;

    const refreshW13Summary = () => {
      sumSpaceEl.textContent = t('w13.motion.summarySpace', { space: String(draft.space || '2d').toUpperCase() });
      const rawSm = String(draft.smText || '').trim();
      if (!rawSm) {
        sumSmEl.textContent = t('w13.motion.summarySmNone');
        delete sumSmEl.dataset.invalid;
      } else {
        try {
          const parsed = JSON.parse(rawSm);
          const sc = Array.isArray(parsed?.states) ? parsed.states.length : 0;
          const tc = Array.isArray(parsed?.transitions) ? parsed.transitions.length : 0;
          sumSmEl.textContent = t('w13.motion.summarySm', { states: sc, transitions: tc });
          delete sumSmEl.dataset.invalid;
        } catch {
          sumSmEl.textContent = t('w13.motion.summarySmInvalid');
          sumSmEl.dataset.invalid = 'true';
        }
      }
      sumBehEl.textContent = t('w13.motion.summaryBehavior', {
        mood: String(draft.mood || 'neutral').trim() || 'neutral',
        energy: draft.energy !== '' && Number.isFinite(Number(draft.energy)) ? Number(draft.energy) : 0.5,
      });
      sumPhysEl.textContent = t('w13.motion.summaryPhysics', { count: draft.physList.length });
    };
    refreshW13Summary();

    const spaceWrap = el('div', 'fm-w12-motion-field');
    spaceWrap.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-space', text: t('w12.motion.spaceLabel') }));
    const spaceSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-space' });
    for (const s of MOTION_SPACES) {
      const o = el('option', '', { value: s, text: s.toUpperCase() });
      if (s === draft.space) o.selected = true;
      spaceSel.appendChild(o);
    }
    spaceSel.addEventListener('change', () => { draft.space = spaceSel.value; refreshW13Summary(); });
    spaceWrap.appendChild(spaceSel);

    const retWrap = el('div', 'fm-w12-motion-grid2');
    const retKindBox = el('div', 'fm-w12-motion-field');
    retKindBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-retarget-kind', text: t('w12.motion.retargetKind') }));
    const retKindSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-retarget-kind' });
    for (const k of RETARGET_KINDS) {
      const o = el('option', '', { value: k, text: t(`w12.motion.retargetKindOpt.${k}`) });
      if (k === draft.retargetKind) o.selected = true;
      retKindSel.appendChild(o);
    }
    retKindSel.addEventListener('change', () => { draft.retargetKind = retKindSel.value; });
    retKindBox.appendChild(retKindSel);

    const retRefBox = el('div', 'fm-w12-motion-field');
    retRefBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-retarget-ref', text: t('w12.motion.retargetRefPlaceholder') }));
    const retRefIn = el('input', 'fm-w12-lib-input', {
      id: 'w12-motion-retarget-ref',
      type: 'text',
      placeholder: t('w12.motion.retargetRefPlaceholder'),
      value: draft.retargetRef,
    });
    retRefIn.addEventListener('input', () => { draft.retargetRef = retRefIn.value; });
    retRefBox.appendChild(retRefIn);
    retWrap.appendChild(retKindBox);
    retWrap.appendChild(retRefBox);

    const behWrap = el('div', 'fm-w12-motion-grid3');
    const moodBox = el('div', 'fm-w12-motion-field');
    moodBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-beh-mood', text: t('w12.motion.behaviorMood') }));
    const moodIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-beh-mood', type: 'text', placeholder: t('w12.motion.behaviorMood'), value: draft.mood });
    moodIn.addEventListener('input', () => { draft.mood = moodIn.value; refreshW13Summary(); });
    moodBox.appendChild(moodIn);

    const focusBox = el('div', 'fm-w12-motion-field');
    focusBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-beh-focus', text: t('w12.motion.behaviorFocus') }));
    const focusIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-beh-focus', type: 'text', placeholder: t('w12.motion.behaviorFocus'), value: draft.focusTargetId });
    focusIn.addEventListener('input', () => { draft.focusTargetId = focusIn.value; });
    focusBox.appendChild(focusIn);

    const energyBox = el('div', 'fm-w12-motion-field');
    energyBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-beh-energy', text: t('w12.motion.behaviorEnergy') }));
    const energyIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-beh-energy', type: 'number', min: '0', max: '1', step: '0.05', value: String(draft.energy) });
    energyIn.addEventListener('input', () => {
      if (energyIn.value !== '') draft.energy = energyIn.value;
      refreshW13Summary();
    });
    energyBox.appendChild(energyIn);
    behWrap.appendChild(moodBox);
    behWrap.appendChild(focusBox);
    behWrap.appendChild(energyBox);

    const notesLabel = el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-beh-notes', text: t('w12.motion.behaviorNotes') });
    const notesIn = el('textarea', 'fm-w12-lib-input fm-w12-motion-textarea', {
      id: 'w12-motion-beh-notes',
      rows: '2',
      placeholder: t('w12.motion.behaviorNotes'),
    });
    notesIn.value = draft.notes;
    notesIn.addEventListener('input', () => { draft.notes = notesIn.value; });

    const smLabel = el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-sm-json', text: t('w12.motion.stateMachineLabel') });
    const smArea = el('textarea', 'fm-w12-lib-input fm-w12-motion-textarea fm-w12-motion-mono', { id: 'w12-motion-sm-json', rows: '4' });
    smArea.value = draft.smText;
    smArea.addEventListener('input', () => { draft.smText = smArea.value; refreshW13Summary(); });

    // Physics bindings editor (keeps unsaved Wave 13 draft intact!)
    const physRow = el('div', 'fm-w12-motion-grid3');
    const sockBox = el('div', 'fm-w12-motion-field');
    sockBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-phys-socket', text: t('w12.motion.socketLabel') }));
    const sockSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-phys-socket' });
    for (const s of STICK_PROP_SOCKETS) sockSel.appendChild(el('option', '', { value: s, text: s }));
    sockBox.appendChild(sockSel);

    const targetBox = el('div', 'fm-w12-motion-field');
    targetBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-phys-target', text: t('w12.motion.physTargetPlaceholder') }));
    const targetIn = el('input', 'fm-w12-lib-input', { id: 'w12-motion-phys-target', type: 'text', placeholder: t('w12.motion.physTargetPlaceholder') });
    targetBox.appendChild(targetIn);

    const modeBox = el('div', 'fm-w12-motion-field');
    modeBox.appendChild(el('label', 'fm-w12-motion-lbl', { for: 'w12-motion-phys-mode', text: t('w12.motion.physModeLabel') }));
    const physModeSel = el('select', 'fm-w12-lib-input', { id: 'w12-motion-phys-mode' });
    for (const m of PHYSICS_MODES) physModeSel.appendChild(el('option', '', { value: m, text: t(`w12.motion.physMode.${m}`) }));
    modeBox.appendChild(physModeSel);
    physRow.appendChild(sockBox);
    physRow.appendChild(targetBox);
    physRow.appendChild(modeBox);

    const addPhysBtn = el('button', 'fm-w12-btn', { id: 'w12-motion-add-phys-btn', type: 'button', text: t('w12.motion.addPhysBtn') });
    const physListEl = el('div', 'fm-w12-motion-list');
    const physCountLbl = el('span', 'fm-w12-motion-lbl', { text: t('w12.motion.physicsBindingsLabel', { count: draft.physList.length }) });
    const renderPhysRows = () => {
      clearEl(physListEl);
      physCountLbl.textContent = t('w12.motion.physicsBindingsLabel', { count: draft.physList.length });
      draft.physList.forEach((b, idx) => {
        const row = el('div', 'fm-w12-motion-item-head fm-w12-motion-kf-row');
        row.appendChild(el('span', 'fm-w12-motion-mono', { text: `• ${b.socket} → ${b.targetId} (${t(`w12.motion.physMode.${b.mode}`)})` }));
        const remBtn = el('button', 'fm-w12-btn', { type: 'button', text: t('w12.motion.removeBtn') });
        remBtn.addEventListener('click', () => {
          draft.physList.splice(idx, 1);
          renderPhysRows();
        });
        row.appendChild(remBtn);
        physListEl.appendChild(row);
      });
      refreshW13Summary();
    };
    addPhysBtn.addEventListener('click', () => {
      const targetId = targetIn.value.trim();
      if (!targetId) return;
      draft.physList.push({ socket: sockSel.value, targetId, mode: physModeSel.value, stiffness: 120, damping: 12, seed: 42 });
      targetIn.value = '';
      renderPhysRows();
    });
    renderPhysRows();

    const saveBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-motion-save-w13-btn',
      type: 'button',
      text: t('w12.motion.saveW13Btn'),
    });
    saveBtn.addEventListener('click', () => {
      let stateMachine = null;
      const smText = smArea.value.trim();
      if (smText) {
        try {
          stateMachine = JSON.parse(smText);
        } catch (err) {
          this.onStatus(t('w12.motion.errorPrefix', { error: t('w12.motion.stateMachineJsonErr', { error: err.message }) }), 'error');
          return;
        }
      }
      saveBtn.disabled = true;
      const rawEnergy = energyIn.value === '' ? Number(draft.energy) : Number(energyIn.value);
      const safeEnergy = Number.isFinite(rawEnergy) ? Math.max(0, Math.min(1, rawEnergy)) : 0.5;
      this._savePose(charDoc.rigId, {
        space: spaceSel.value,
        retargetSource: retRefIn.value.trim()
          ? {
              kind: retKindSel.value,
              sourceRef: retRefIn.value.trim(),
              confidenceMin: Number.isFinite(draft.retargetConfidenceMin) ? draft.retargetConfidenceMin : 0.5,
              fps: Number.isFinite(draft.retargetFps) ? draft.retargetFps : charDoc.fps,
              mapping: draft.retargetMapping && typeof draft.retargetMapping === 'object' ? { ...draft.retargetMapping } : {},
            }
          : null,
        behaviorIntent: {
          mood: moodIn.value.trim() || 'neutral',
          focusTargetId: focusIn.value.trim(),
          energy: safeEnergy,
          notes: notesIn.value.trim(),
        },
        stateMachine,
        physicsBindings: draft.physList,
      }).then((ok) => {
        if (ok && this._w13Draft === draft) this._w13Draft = null;
      }).finally(() => {
        saveBtn.disabled = false;
      });
    });

    set.appendChild(spaceWrap);
    set.appendChild(el('span', 'fm-w12-motion-lbl', { text: t('w12.motion.retargetLabel') }));
    set.appendChild(retWrap);
    set.appendChild(el('span', 'fm-w12-motion-lbl', { text: t('w12.motion.behaviorLabel') }));
    set.appendChild(behWrap);
    set.appendChild(notesLabel);
    set.appendChild(notesIn);
    set.appendChild(smLabel);
    set.appendChild(smArea);
    set.appendChild(physCountLbl);
    set.appendChild(physRow);
    set.appendChild(addPhysBtn);
    set.appendChild(physListEl);
    set.appendChild(saveBtn);
    container.appendChild(set);
  }

  dispose() {
    this._ac.abort();
    if (this._isWorkspaceActive) {
      this.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    }
    if (this.panelRegistry && typeof this.panelRegistry.unregister === 'function') {
      this.panelRegistry.unregister('w12-motion-rig-overlay');
    }
    const stage = this.getStage();
    if (stage) restoreStageMotionBaseIfActive(stage);
    this._overlayEl?.remove();
    this._modalEl?.remove();
    this._backdropEl?.remove();
    this._launchWrap?.remove();
  }
}

export default MotionRigPanelController;
