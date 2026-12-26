/**
 * Fremion Studio — Wave 12 System 6: Dock & Workspace Layout Manager (`W12-M8`, `ADR-062`)
 *
 * Manages:
 * - 6 built-in named workspace presets + user/project custom preset CRUD
 * - Accessible draggable splitters (`#w12-left-resizer`, `#w12-right-resizer`) + `#timeline-resizer` sync
 * - Right Dock compact control bar (Tab Move Left/Right, Pin, Float/Re-dock, Layout Manager)
 * - Draggable floating Right Dock clamped inside viewport bounds (suspended automatically <= 960px)
 * - Right Dock tab reordering preserving `#right-tab-inspector`, `#right-tab-collab`, `#right-tab-qa`
 * - Accessible Workspace Layout Manager modal (`.fm-w12-modal-backdrop`, focus trap, inline confirm)
 *
 * Zero unsafe DOM sinks, zero inline style strings, zero external URLs, zero Math.random/Date.now/performance.now.
 */

import { t, normalizeNfc } from '/i18n.js';

const RIGHT_TABS = Object.freeze(['inspector', 'collab', 'qa']);
const LEFT_MIN = 200;
const LEFT_MAX = 440;
const RIGHT_MIN = 240;
const RIGHT_MAX = 520;
const MODE_DOCK_MIN = 320;
const MODE_DOCK_MAX = 520;
const MODE_DOCK_DEFAULT = 380;
const TIMELINE_MIN = 120;
const TIMELINE_MAX = 420;
const COMPACT_BREAKPOINT = 960;

function nfc(v) {
  return normalizeNfc(v);
}

function clamp(v, min, max) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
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

function trapModalTab(dialogEl, ev) {
  if (!dialogEl || ev.key !== 'Tab') return;
  const focusables = Array.from(
    dialogEl.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
  ).filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (ev.shiftKey) {
    if (document.activeElement === first || !dialogEl.contains(document.activeElement)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !dialogEl.contains(document.activeElement)) {
    ev.preventDefault();
    first.focus();
  }
}

export class DockLayoutManager {
  constructor({
    buildHeaders = () => ({}),
    workspaceMainEl = null,
    leftDrawerEl = null,
    rightDockEl = null,
    modeDockEl = null,
    timelineBarEl = null,
    timelineResizerEl = null,
    setWorkspaceMode = () => {},
    getWorkspaceMode = () => 'stage',
    setLeftTab = () => {},
    getLeftTab = () => null,
    isLeftDrawerOpen = () => false,
    setRightTab = () => {},
    getRightTab = () => 'inspector',
    setRightDockOpen = () => {},
    isRightDockOpen = () => true,
    isSafeGridOn = () => false,
    setSafeGrid = () => {},
    panelRegistry = null,
    onLayoutChanged = () => {},
    onStatus = () => {},
    onStatusKey = null,
  } = {}) {
    this._buildHeaders = buildHeaders;
    this._workspaceMain = workspaceMainEl || document.getElementById('fm-workspace-main');
    this._leftDrawer = leftDrawerEl || document.getElementById('left-drawer');
    this._rightDock = rightDockEl || document.getElementById('inspector-panel');
    this._modeDock = modeDockEl || document.getElementById('w12-mode-dock');
    this._modeDockWidth = MODE_DOCK_DEFAULT;
    this._timelineBar = timelineBarEl || document.getElementById('timeline-bar');
    this._timelineResizer = timelineResizerEl || document.getElementById('timeline-resizer');
    this._setWorkspaceMode = setWorkspaceMode;
    this._getWorkspaceMode = getWorkspaceMode;
    this._setLeftTab = setLeftTab;
    this._getLeftTab = getLeftTab;
    this._isLeftDrawerOpen = isLeftDrawerOpen;
    this._setRightTab = setRightTab;
    this._getRightTab = getRightTab;
    this._setRightDockOpen = setRightDockOpen;
    this._isRightDockOpen = isRightDockOpen;
    this._isSafeGridOn = isSafeGridOn;
    this._setSafeGrid = setSafeGrid;
    this._panelRegistry = panelRegistry;
    this._onLayoutChanged = onLayoutChanged;
    this._onStatus = onStatus;
    this._onStatusKey = typeof onStatusKey === 'function' ? onStatusKey : null;

    this.isModalOpen = false;
    this._state = null;
    this._hasAppliedInitial = false;
    this._lastProjectId = null;
    this._loadSeq = 0;
    this._liveSeq = 0;
    this._mutating = false;
    this._pendingLivePatch = null;
    this._livePatchInFlight = false;
    this._activeDragCleanups = new Set();
    this._restoreFocusEl = null;
    this._inlineConfirm = null;
    this._confirmRestoreSelector = null;
    this._renamePresetId = null;
    this._renameValue = '';
    this._newName = '';
    this._newScope = 'user';
    this._live = {
      panes: { leftWidth: 248, rightWidth: 304, timelineHeight: 200 },
      collapsed: { leftDrawer: true, rightDock: false, timeline: false },
      pinned: { leftDrawer: false, rightDock: true },
      floating: { rightDock: false, x: 48, y: 72, width: 340, height: 520 },
      activeTabs: { leftTab: 'scenes', rightTab: 'inspector' },
      rightTabOrder: [...RIGHT_TABS],
      guides: { showGrid: false, showSafeMargins: false, expandCharacterDirector: false },
    };

    this._leftResizer = null;
    this._rightResizer = null;
    this._dockControls = null;
    this._backdrop = null;
    this._dialog = null;
    this._bodyEl = null;
    this._titleEl = null;
    this._closeBtn = null;
    this._keyHandler = (ev) => this._onKeyDown(ev);
    this._resizeHandler = () => this._syncResponsiveState();

    this._injectSplitters();
    this._injectDockControls();
    this._buildModal();
    window.addEventListener('resize', this._resizeHandler);
    this._syncResponsiveState();
  }

  _headers(json = false) {
    const base = typeof this._buildHeaders === 'function' ? (this._buildHeaders() || {}) : {};
    return json ? { ...base, 'Content-Type': 'application/json' } : { ...base };
  }

  _isCompact() {
    return window.innerWidth <= COMPACT_BREAKPOINT;
  }

  _syncResponsiveState() {
    const compact = this._isCompact();
    document.documentElement.classList.toggle('fm-w12-compact-layout', compact);
    this._applyDomGeometry();
    this._syncResizerVisibility();
  }

  _isCanvasMode() {
    const mode = this._getWorkspaceMode();
    return mode === 'stage' || mode === 'character' || mode === 'camera';
  }

  _isSplitModeDock() {
    const mode = this._getWorkspaceMode();
    return mode === 'character' || mode === 'camera';
  }

  _syncResizerVisibility() {
    const compact = this._isCompact();
    const isCanvas = this._isCanvasMode();
    const isSplitDock = this._isSplitModeDock();
    if (this._leftResizer) {
      this._leftResizer.hidden = compact || !isCanvas || !this._leftDrawer || this._leftDrawer.hidden;
    }
    if (this._rightResizer) {
      if (isSplitDock && this._modeDock && this._rightResizer.nextElementSibling !== this._modeDock) {
        this._modeDock.before(this._rightResizer);
      } else if (!isSplitDock && this._rightDock && this._rightResizer.nextElementSibling !== this._rightDock) {
        this._rightDock.before(this._rightResizer);
      }
      const floating = Boolean(this._live.floating.rightDock) && !compact;
      if (isSplitDock) {
        this._rightResizer.hidden = compact || !this._modeDock || this._modeDock.hidden;
        this._rightResizer.setAttribute('aria-valuemin', String(MODE_DOCK_MIN));
        this._rightResizer.setAttribute('aria-valuemax', String(MODE_DOCK_MAX));
        this._rightResizer.setAttribute('aria-valuenow', String(clamp(this._modeDockWidth, MODE_DOCK_MIN, MODE_DOCK_MAX)));
      } else {
        this._rightResizer.hidden = compact || !isCanvas || floating || !this._rightDock || this._rightDock.hidden;
        this._rightResizer.setAttribute('aria-valuemin', String(RIGHT_MIN));
        this._rightResizer.setAttribute('aria-valuemax', String(RIGHT_MAX));
        this._rightResizer.setAttribute('aria-valuenow', String(clamp(this._live.panes.rightWidth, RIGHT_MIN, RIGHT_MAX)));
      }
    }
  }

  _injectSplitters() {
    if (this._leftDrawer && this._workspaceMain && !document.getElementById('w12-left-resizer')) {
      const lr = el('div', 'fm-w12-splitter fm-w12-splitter-left', {
        id: 'w12-left-resizer',
        role: 'separator',
        'aria-orientation': 'vertical',
        'aria-valuemin': String(LEFT_MIN),
        'aria-valuemax': String(LEFT_MAX),
        'aria-valuenow': String(this._live.panes.leftWidth),
        'aria-label': t('w12.ws.leftResizerAria'),
        tabindex: '0',
      });
      this._leftDrawer.after(lr);
      this._wireVerticalSplitter(lr, 'left');
      this._leftResizer = lr;
    }

    if (this._rightDock && this._workspaceMain && !document.getElementById('w12-right-resizer')) {
      const rr = el('div', 'fm-w12-splitter fm-w12-splitter-right', {
        id: 'w12-right-resizer',
        role: 'separator',
        'aria-orientation': 'vertical',
        'aria-valuemin': String(RIGHT_MIN),
        'aria-valuemax': String(RIGHT_MAX),
        'aria-valuenow': String(this._live.panes.rightWidth),
        'aria-label': t('w12.ws.rightResizerAria'),
        tabindex: '0',
      });
      this._rightDock.before(rr);
      this._wireVerticalSplitter(rr, 'right');
      this._rightResizer = rr;
    }
  }

  _wireVerticalSplitter(splitter, side) {
    const getBounds = () => {
      if (side === 'left') return { min: LEFT_MIN, max: LEFT_MAX, splitDock: false };
      if (this._isSplitModeDock()) return { min: MODE_DOCK_MIN, max: MODE_DOCK_MAX, splitDock: true };
      return { min: RIGHT_MIN, max: RIGHT_MAX, splitDock: false };
    };
    const getCur = () => {
      if (side === 'left') return this._live.panes.leftWidth;
      return this._isSplitModeDock() ? this._modeDockWidth : this._live.panes.rightWidth;
    };
    const apply = (nextW, persist = false, forceSplitDock = null) => {
      const bounds = getBounds();
      const splitDock = side === 'left' ? false : (forceSplitDock ?? bounds.splitDock);
      const min = side === 'left' ? LEFT_MIN : (splitDock ? MODE_DOCK_MIN : RIGHT_MIN);
      const max = side === 'left' ? LEFT_MAX : (splitDock ? MODE_DOCK_MAX : RIGHT_MAX);
      const clamped = clamp(nextW, min, max);
      if (side === 'left') this._live.panes.leftWidth = clamped;
      else if (splitDock) this._modeDockWidth = clamped;
      else this._live.panes.rightWidth = clamped;
      this._applyDomGeometry();
      this._onLayoutChanged();
      if (persist && !splitDock) {
        this._persistLivePatch({ panes: { [side === 'left' ? 'leftWidth' : 'rightWidth']: clamped } });
      }
    };

    splitter.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      if (this._isCompact()) return;
      ev.preventDefault();
      const startX = ev.clientX;
      const startW = getCur();
      const startSplitDock = side === 'right' && this._isSplitModeDock();
      const pid = ev.pointerId;
      try { splitter.setPointerCapture?.(pid); } catch { /* ignore */ }
      const onMove = (me) => {
        const dx = me.clientX - startX;
        apply(side === 'left' ? startW + dx : startW - dx, false, startSplitDock);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        splitter.removeEventListener('lostpointercapture', onUp);
        this._activeDragCleanups.delete(cleanup);
        try {
          if (pid !== undefined && splitter.hasPointerCapture?.(pid)) splitter.releasePointerCapture?.(pid);
        } catch { /* ignore */ }
      };
      const onUp = () => {
        cleanup();
        if (!startSplitDock) {
          this._persistLivePatch({ panes: { [side === 'left' ? 'leftWidth' : 'rightWidth']: getCur() } });
        }
      };
      this._activeDragCleanups.add(cleanup);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      splitter.addEventListener('lostpointercapture', onUp);
    });

    splitter.addEventListener('keydown', (ev) => {
      const { min, max } = getBounds();
      const step = ev.shiftKey ? 32 : 12;
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        apply(side === 'left' ? getCur() + step : getCur() - step, true);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        apply(side === 'left' ? getCur() - step : getCur() + step, true);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        apply(min, true);
      } else if (ev.key === 'End') {
        ev.preventDefault();
        apply(max, true);
      }
    });
  }

  _injectDockControls() {
    if (!this._rightDock || document.getElementById('w12-dock-controls')) return;
    const tabsBar = this._rightDock.querySelector('.fm-dock-tabs');
    if (!tabsBar) return;

    const strip = el('div', 'fm-w12-dock-controls', {
      id: 'w12-dock-controls',
      'aria-label': t('w12.ws.dockControlsAria'),
    });

    const dragLabel = el('span', 'fm-w12-dock-drag-handle', {
      id: 'w12-dock-drag-handle',
      text: t('w12.ws.dockGrip'),
      title: t('w12.ws.dragFloatHint'),
    });

    const btnGroup = el('div', 'fm-w12-dock-btn-group');
    const moveL = el('button', 'fm-w12-dock-mini-btn', {
      id: 'dock-tab-move-left-btn',
      type: 'button',
      title: t('w12.ws.tabMoveLeft'),
      'aria-label': t('w12.ws.tabMoveLeft'),
      text: '‹',
    });
    moveL.addEventListener('click', () => this.moveActiveRightTab(-1));

    const moveR = el('button', 'fm-w12-dock-mini-btn', {
      id: 'dock-tab-move-right-btn',
      type: 'button',
      title: t('w12.ws.tabMoveRight'),
      'aria-label': t('w12.ws.tabMoveRight'),
      text: '›',
    });
    moveR.addEventListener('click', () => this.moveActiveRightTab(1));

    const pinBtn = el('button', 'fm-w12-dock-mini-btn', {
      id: 'dock-pin-btn',
      type: 'button',
      'aria-pressed': String(this._live.pinned.rightDock),
      title: t('w12.ws.pinDock'),
      'aria-label': t('w12.ws.pinDock'),
      text: t('w12.ws.pinShort'),
    });
    pinBtn.addEventListener('click', () => this.toggleRightPin());

    const floatBtn = el('button', 'fm-w12-dock-mini-btn', {
      id: 'dock-float-btn',
      type: 'button',
      'aria-pressed': String(this._live.floating.rightDock),
      title: t('w12.ws.floatDock'),
      'aria-label': t('w12.ws.floatDock'),
      text: t('w12.ws.floatShort'),
    });
    floatBtn.addEventListener('click', () => this.toggleRightFloat());

    const layoutBtn = el('button', 'fm-w12-dock-mini-btn', {
      id: 'dock-workspace-btn',
      type: 'button',
      title: t('w12.ws.openManager'),
      'aria-label': t('w12.ws.openManager'),
      text: t('w12.ws.layoutShort'),
    });
    layoutBtn.addEventListener('click', () => this.open({ restoreFocusEl: layoutBtn }));

    btnGroup.appendChild(moveL);
    btnGroup.appendChild(moveR);
    btnGroup.appendChild(pinBtn);
    btnGroup.appendChild(floatBtn);
    btnGroup.appendChild(layoutBtn);

    strip.appendChild(dragLabel);
    strip.appendChild(btnGroup);
    tabsBar.after(strip);
    this._dockControls = strip;
    this._wireFloatingDrag(strip);
  }

  _wireFloatingDrag(handle) {
    handle.addEventListener('pointerdown', (ev) => {
      if (!this._live.floating.rightDock || this._isCompact()) return;
      if (ev.target?.closest?.('button')) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origX = this._live.floating.x;
      const origY = this._live.floating.y;
      const pid = ev.pointerId;
      try { handle.setPointerCapture?.(pid); } catch { /* ignore */ }
      const onMove = (me) => {
        const maxX = Math.max(0, window.innerWidth - this._live.floating.width);
        const maxY = Math.max(0, window.innerHeight - 120);
        this._live.floating.x = clamp(origX + (me.clientX - startX), 0, maxX);
        this._live.floating.y = clamp(origY + (me.clientY - startY), 40, maxY);
        this._applyDomGeometry();
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        handle.removeEventListener('lostpointercapture', onUp);
        this._activeDragCleanups.delete(cleanup);
        try {
          if (pid !== undefined && handle.hasPointerCapture?.(pid)) handle.releasePointerCapture?.(pid);
        } catch { /* ignore */ }
      };
      const onUp = () => {
        cleanup();
        this._persistLivePatch({
          floating: {
            rightDock: true,
            x: this._live.floating.x,
            y: this._live.floating.y,
          },
        });
      };
      this._activeDragCleanups.add(cleanup);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      handle.addEventListener('lostpointercapture', onUp);
    });
  }

  _buildModal() {
    const backdrop = el('div', 'fm-w12-modal-backdrop fm-w12-ws-backdrop', {
      id: 'w12-workspace-layout-backdrop',
      hidden: true,
    });
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) this.close();
    });

    const dialog = el('div', 'fm-w12-modal fm-w12-modal-wide fm-w12-ws-modal', {
      id: 'w12-workspace-layout-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'w12-ws-title',
    });

    const head = el('div', 'fm-w12-modal-head fm-w12-ws-head');
    const title = el('h2', 'fm-w12-modal-title fm-w12-ws-title', {
      id: 'w12-ws-title',
      text: t('w12.ws.title'),
    });
    const closeBtn = el('button', 'fm-w12-btn fm-w12-ws-close', {
      id: 'w12-ws-close-btn',
      type: 'button',
      'aria-label': t('w12.ws.close'),
      text: '×',
    });
    closeBtn.addEventListener('click', () => this.close());
    head.appendChild(title);
    head.appendChild(closeBtn);

    const body = el('div', 'fm-w12-ws-body', { id: 'w12-ws-body' });
    dialog.appendChild(head);
    dialog.appendChild(body);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    this._backdrop = backdrop;
    this._dialog = dialog;
    this._bodyEl = body;
    this._titleEl = title;
    this._closeBtn = closeBtn;
  }

  _restoreAfterConfirm() {
    const sel = this._confirmRestoreSelector;
    this._confirmRestoreSelector = null;
    const target = (sel && this._bodyEl?.querySelector(sel)) || this._closeBtn;
    if (target && typeof target.focus === 'function' && target.isConnected) target.focus();
  }

  _onKeyDown(ev) {
    if (!this.isModalOpen) return;
    if (ev.isComposing) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      if (this._inlineConfirm) {
        this._inlineConfirm = null;
        this._renderModalBody();
        this._restoreAfterConfirm();
        return;
      }
      if (this._renamePresetId) {
        const renId = this._renamePresetId;
        this._renamePresetId = null;
        this._renderModalBody();
        const focusBtn = this._bodyEl?.querySelector(`[data-ws-rename-preset="${CSS.escape ? CSS.escape(renId) : renId}"]`) || this._closeBtn;
        focusBtn?.focus?.();
        return;
      }
      this.close();
      return;
    }
    trapModalTab(this._dialog, ev);
  }

  async open({ restoreFocusEl = null } = {}) {
    this._restoreFocusEl = restoreFocusEl || document.activeElement;
    this.isModalOpen = true;
    this._backdrop.hidden = false;
    window.addEventListener('keydown', this._keyHandler, true);
    this._renderModalBody();
    await this.load({ applyToDom: false });
    if (this.isModalOpen && !this._renamePresetId && !this._inlineConfirm && !this._dialog?.contains(document.activeElement)) {
      this._closeBtn?.focus();
    }
  }

  close() {
    if (!this.isModalOpen) return;
    this.isModalOpen = false;
    this._inlineConfirm = null;
    this._renamePresetId = null;
    this._backdrop.hidden = true;
    window.removeEventListener('keydown', this._keyHandler, true);
    const target = this._restoreFocusEl;
    this._restoreFocusEl = null;
    if (target && typeof target.focus === 'function' && target.isConnected) {
      target.focus();
    }
  }

  refreshLanguage() {
    if (this._titleEl) this._titleEl.textContent = t('w12.ws.title');
    if (this._closeBtn) this._closeBtn.setAttribute('aria-label', t('w12.ws.close'));
    if (this._leftResizer) this._leftResizer.setAttribute('aria-label', t('w12.ws.leftResizerAria'));
    if (this._rightResizer) this._rightResizer.setAttribute('aria-label', t('w12.ws.rightResizerAria'));
    if (this._dockControls) {
      this._dockControls.setAttribute('aria-label', t('w12.ws.dockControlsAria'));
      const grip = this._dockControls.querySelector('#w12-dock-drag-handle');
      if (grip) {
        grip.textContent = t('w12.ws.dockGrip');
        grip.setAttribute('title', t('w12.ws.dragFloatHint'));
      }
      const setBtn = (id, labelKey, textKey = null) => {
        const b = this._dockControls.querySelector(`#${id}`);
        if (!b) return;
        b.setAttribute('title', t(labelKey));
        b.setAttribute('aria-label', t(labelKey));
        if (textKey) b.textContent = t(textKey);
      };
      setBtn('dock-tab-move-left-btn', 'w12.ws.tabMoveLeft');
      setBtn('dock-tab-move-right-btn', 'w12.ws.tabMoveRight');
      setBtn('dock-pin-btn', 'w12.ws.pinDock', 'w12.ws.pinShort');
      setBtn('dock-float-btn', this._live.floating.rightDock ? 'w12.ws.redockDock' : 'w12.ws.floatDock', this._live.floating.rightDock ? 'w12.ws.redockShort' : 'w12.ws.floatShort');
      setBtn('dock-workspace-btn', 'w12.ws.openManager', 'w12.ws.layoutShort');
    }
    if (this.isModalOpen) this._renderModalBody();
  }

  _applyDomGeometry() {
    const compact = this._isCompact();
    if (this._leftDrawer) {
      this._leftDrawer.style.setProperty('--fm-w12-left-w', `${clamp(this._live.panes.leftWidth, LEFT_MIN, LEFT_MAX)}px`);
      this._leftDrawer.classList.toggle('is-pinned', Boolean(this._live.pinned.leftDrawer));
    }
    if (this._rightDock) {
      this._rightDock.style.setProperty('--fm-w12-right-w', `${clamp(this._live.panes.rightWidth, RIGHT_MIN, RIGHT_MAX)}px`);
      this._rightDock.classList.toggle('is-pinned', Boolean(this._live.pinned.rightDock));
      const shouldFloat = Boolean(this._live.floating.rightDock) && !compact;
      this._rightDock.classList.toggle('is-floating', shouldFloat);
      if (shouldFloat) {
        const maxX = Math.max(0, window.innerWidth - this._live.floating.width);
        const maxY = Math.max(40, window.innerHeight - 120);
        const fx = clamp(this._live.floating.x, 0, maxX);
        const fy = clamp(this._live.floating.y, 40, maxY);
        this._rightDock.style.setProperty('--fm-w12-float-x', `${fx}px`);
        this._rightDock.style.setProperty('--fm-w12-float-y', `${fy}px`);
        this._rightDock.style.setProperty('--fm-w12-float-w', `${clamp(this._live.floating.width, 260, 640)}px`);
        this._rightDock.style.setProperty('--fm-w12-float-h', `${clamp(this._live.floating.height, 260, 1440)}px`);
      }
    }
    if (this._modeDock) {
      this._modeDock.style.setProperty('--fm-w12-mode-dock-w', `${clamp(this._modeDockWidth, MODE_DOCK_MIN, MODE_DOCK_MAX)}px`);
    }
    if (this._timelineBar) {
      this._timelineBar.style.setProperty('--fm-w12-timeline-h', `${clamp(this._live.panes.timelineHeight, TIMELINE_MIN, TIMELINE_MAX)}px`);
      this._timelineBar.classList.toggle('is-collapsed-timeline', Boolean(this._live.collapsed.timeline));
    }
    if (this._timelineResizer) {
      this._timelineResizer.setAttribute('aria-valuenow', String(clamp(this._live.panes.timelineHeight, TIMELINE_MIN, TIMELINE_MAX)));
    }
    if (this._leftResizer) {
      this._leftResizer.setAttribute('aria-valuenow', String(clamp(this._live.panes.leftWidth, LEFT_MIN, LEFT_MAX)));
    }
    if (this._rightResizer) {
      this._rightResizer.setAttribute('aria-valuenow', String(clamp(this._live.panes.rightWidth, RIGHT_MIN, RIGHT_MAX)));
    }
    this._applyRightTabOrder();
    this._syncDockButtons();
    this._syncResizerVisibility();
  }

  _applyRightTabOrder() {
    const tabsBar = this._rightDock?.querySelector('.fm-dock-tabs');
    if (!tabsBar) return;
    const order = Array.isArray(this._live.rightTabOrder) ? this._live.rightTabOrder : RIGHT_TABS;
    for (const id of order) {
      const btn = document.getElementById(`right-tab-${id}`);
      if (btn && btn.parentElement === tabsBar) {
        tabsBar.appendChild(btn);
      }
    }
  }

  _syncDockButtons() {
    if (!this._dockControls) return;
    const pinBtn = this._dockControls.querySelector('#dock-pin-btn');
    if (pinBtn) pinBtn.setAttribute('aria-pressed', String(this._live.pinned.rightDock));
    const floatBtn = this._dockControls.querySelector('#dock-float-btn');
    if (floatBtn) {
      const fl = Boolean(this._live.floating.rightDock);
      floatBtn.setAttribute('aria-pressed', String(fl));
      floatBtn.textContent = fl ? t('w12.ws.redockShort') : t('w12.ws.floatShort');
      floatBtn.setAttribute('title', fl ? t('w12.ws.redockDock') : t('w12.ws.floatDock'));
      floatBtn.setAttribute('aria-label', fl ? t('w12.ws.redockDock') : t('w12.ws.floatDock'));
    }
  }

  _applyLayoutObject(layout, { applyMode = true, applyTabs = true, applyGuides = true } = {}) {
    if (!layout) return;
    this._live = {
      panes: { ...this._live.panes, ...(layout.panes || {}) },
      collapsed: { ...this._live.collapsed, ...(layout.collapsed || {}) },
      pinned: { ...this._live.pinned, ...(layout.pinned || {}) },
      floating: { ...this._live.floating, ...(layout.floating || {}) },
      activeTabs: { ...this._live.activeTabs, ...(layout.activeTabs || {}) },
      rightTabOrder: Array.isArray(layout.rightTabOrder) ? [...layout.rightTabOrder] : [...RIGHT_TABS],
      guides: { ...this._live.guides, ...(layout.guides || {}) },
    };

    if (applyMode && layout.workspaceMode) {
      this._setWorkspaceMode(layout.workspaceMode);
    }
    if (applyTabs) {
      if (this._live.collapsed.leftDrawer) {
        if (this._isLeftDrawerOpen()) this._setLeftTab(null);
      } else {
        const lt = this._live.activeTabs.leftTab || 'scenes';
        if (!this._isLeftDrawerOpen() || this._getLeftTab() !== lt) {
          this._setLeftTab(lt);
        }
      }
      this._setRightDockOpen(!this._live.collapsed.rightDock);
      if (!this._live.collapsed.rightDock && this._live.activeTabs.rightTab) {
        this._setRightTab(this._live.activeTabs.rightTab);
      }
    }
    if (applyGuides) {
      if (typeof this._isSafeGridOn === 'function' && typeof this._setSafeGrid === 'function') {
        if (Boolean(this._isSafeGridOn()) !== Boolean(this._live.guides.showGrid)) {
          this._setSafeGrid(Boolean(this._live.guides.showGrid));
        }
      }
      if (this._panelRegistry && this._live.guides.expandCharacterDirector !== undefined) {
        this._panelRegistry.setSectionCollapsed('character-director-section', !this._live.guides.expandCharacterDirector, { isUserOverride: false });
      }
    }
    this._applyDomGeometry();
    this._onLayoutChanged();
  }

  captureCurrentLayout() {
    const mode = this._getWorkspaceMode();
    const safeMode = mode === 'board' || mode === 'preview' ? mode : 'stage';
    return {
      workspaceMode: safeMode,
      panes: {
        leftWidth: clamp(this._live.panes.leftWidth, LEFT_MIN, LEFT_MAX),
        rightWidth: clamp(this._live.panes.rightWidth, RIGHT_MIN, RIGHT_MAX),
        timelineHeight: clamp(this._live.panes.timelineHeight, TIMELINE_MIN, TIMELINE_MAX),
      },
      collapsed: {
        leftDrawer: !this._isLeftDrawerOpen(),
        rightDock: !this._isRightDockOpen(),
        timeline: Boolean(this._live.collapsed.timeline),
      },
      pinned: { ...this._live.pinned },
      floating: { ...this._live.floating },
      activeTabs: {
        leftTab: this._getLeftTab() || this._live.activeTabs.leftTab || 'scenes',
        rightTab: this._getRightTab() || this._live.activeTabs.rightTab || 'inspector',
      },
      rightTabOrder: [...this._live.rightTabOrder],
      guides: {
        ...this._live.guides,
        showGrid: Boolean(this._isSafeGridOn()),
      },
    };
  }

  setTimelineHeight(height, { persist = false } = {}) {
    const clamped = clamp(height, TIMELINE_MIN, TIMELINE_MAX);
    this._live.panes.timelineHeight = clamped;
    this._live.collapsed.timeline = false;
    this._applyDomGeometry();
    if (persist) {
      this._persistLivePatch({ panes: { timelineHeight: clamped }, collapsed: { timeline: false } });
    }
    return clamped;
  }

  onLeftDrawerChanged() {
    this._syncResizerVisibility();
  }

  onRightDockChanged() {
    this._syncResizerVisibility();
  }

  onWorkspaceModeChanged() {
    this._applyDomGeometry();
  }

  moveActiveRightTab(delta) {
    const curTab = this._getRightTab() || 'inspector';
    const order = [...this._live.rightTabOrder];
    const idx = order.indexOf(curTab);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= order.length) return;
    const tmp = order[idx];
    order[idx] = order[nextIdx];
    order[nextIdx] = tmp;
    this._live.rightTabOrder = order;
    this._applyRightTabOrder();
    this._persistLivePatch({ rightTabOrder: order });
    if (this.isModalOpen) this._renderModalBody();
  }

  toggleRightPin() {
    this._live.pinned.rightDock = !this._live.pinned.rightDock;
    this._applyDomGeometry();
    this._persistLivePatch({ pinned: { rightDock: this._live.pinned.rightDock } });
  }

  toggleRightFloat() {
    if (this._isCompact()) {
      if (this._onStatusKey) this._onStatusKey('w12.ws.floatSuspendedCompact', {}, 'info');
      else this._onStatus(t('w12.ws.floatSuspendedCompact'), 'info');
      return;
    }
    this._live.floating.rightDock = !this._live.floating.rightDock;
    this._applyDomGeometry();
    this._onLayoutChanged();
    this._persistLivePatch({ floating: { rightDock: this._live.floating.rightDock } });
  }

  toggleTimelineCollapse() {
    this._live.collapsed.timeline = !this._live.collapsed.timeline;
    this._applyDomGeometry();
    this._onLayoutChanged();
    this._persistLivePatch({ collapsed: { timeline: this._live.collapsed.timeline } });
  }

  async load({ applyToDom = true, forceApply = false } = {}) {
    const seq = ++this._loadSeq;
    const startLiveSeq = this._liveSeq;
    const res = await fetch('/api/workspace-layouts', { cache: 'no-store', headers: this._headers(false) });
    if (seq !== this._loadSeq) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return null;
    const incomingProj = data.workspaceLayouts?.projectId ?? null;
    const isProjectSwitch = this._hasAppliedInitial && incomingProj !== this._lastProjectId;
    if (!forceApply && !isProjectSwitch && (this._livePatchInFlight || this._liveSeq !== startLiveSeq)) {
      return this._state;
    }
    this._state = data.workspaceLayouts || null;
    if (this._state && applyToDom && this._state.effectiveLayout) {
      const nextProj = this._state.projectId ?? null;
      const projChanged = this._hasAppliedInitial && nextProj !== this._lastProjectId;
      const hasCustom = Boolean(this._state.liveOverrides)
        || (this._state.activeLayoutId && this._state.activeLayoutId !== 'default');
      const shouldApply = forceApply
        || (!this._hasAppliedInitial && hasCustom)
        || projChanged;
      this._hasAppliedInitial = true;
      this._lastProjectId = nextProj;
      if (shouldApply) {
        this._applyLayoutObject(this._state.effectiveLayout, { applyMode: false, applyTabs: true, applyGuides: true });
      }
    }
    if (this.isModalOpen) this._renderModalBody();
    return this._state;
  }

  handleServerUpdate(info = null) {
    const isResetOrApply = info?.action === 'applied' || info?.action === 'reset';
    if (this._renamePresetId && !isResetOrApply) return;
    if (this.isModalOpen || isResetOrApply) {
      this.load({ applyToDom: isResetOrApply, forceApply: isResetOrApply }).catch(() => {});
    }
  }

  async _mutate(url, method, body = null, okMsgKey = null) {
    if (this._mutating) return null;
    this._mutating = true;
    try {
      const res = await fetch(url, {
        method,
        headers: this._headers(Boolean(body)),
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this._onStatus(data.error || `HTTP ${res.status}`, 'error');
        return null;
      }
      if (data.workspaceLayouts) this._state = data.workspaceLayouts;
      if (okMsgKey) {
        if (this._onStatusKey) this._onStatusKey(okMsgKey, {}, 'info');
        else this._onStatus(t(okMsgKey), 'info');
      }
      if (this.isModalOpen) this._renderModalBody();
      return data;
    } catch (err) {
      if (!err?.message && this._onStatusKey) this._onStatusKey('w12.ws.errorGeneric', {}, 'error');
      else this._onStatus(err?.message || t('w12.ws.errorGeneric'), 'error');
      return null;
    } finally {
      this._mutating = false;
    }
  }

  _mergeLivePatch(base, incoming) {
    const out = base ? { ...base } : {};
    for (const [k, v] of Object.entries(incoming || {})) {
      if (k === 'panes' || k === 'collapsed' || k === 'pinned' || k === 'floating' || k === 'activeTabs' || k === 'guides') {
        out[k] = { ...(out[k] || {}), ...v };
      } else if (k === 'rightTabOrder' && Array.isArray(v)) {
        out.rightTabOrder = [...v];
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  async _persistLivePatch(patch) {
    this._liveSeq += 1;
    this._pendingLivePatch = this._mergeLivePatch(this._pendingLivePatch, patch);
    if (this._livePatchInFlight) return;
    this._livePatchInFlight = true;
    try {
      while (this._pendingLivePatch) {
        const nextPatch = this._pendingLivePatch;
        this._pendingLivePatch = null;
        const scope = this._state?.hasProjectOverride ? 'project' : 'user';
        const res = await fetch('/api/workspace-layouts/live', {
          method: 'PATCH',
          headers: this._headers(true),
          body: JSON.stringify({ patch: nextPatch, scope }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          this._onStatus(data.error || `HTTP ${res.status}`, 'error');
        } else if (data.workspaceLayouts) {
          this._state = data.workspaceLayouts;
        }
      }
    } catch (err) {
      if (!err?.message && this._onStatusKey) this._onStatusKey('w12.ws.errorGeneric', {}, 'error');
      else this._onStatus(err?.message || t('w12.ws.errorGeneric'), 'error');
    } finally {
      this._livePatchInFlight = false;
      if (this._pendingLivePatch) this._persistLivePatch({});
    }
  }

  async applyPreset(presetId, { scope = null } = {}) {
    const targetScope = scope || (this._state?.hasProjectOverride ? 'project' : 'user');
    const data = await this._mutate('/api/workspace-layouts/apply', 'POST', {
      presetId,
      scope: targetScope,
    }, 'w12.ws.msgApplied');
    if (data?.workspaceLayouts?.effectiveLayout) {
      this._applyLayoutObject(data.workspaceLayouts.effectiveLayout, { applyMode: true, applyTabs: true, applyGuides: true });
    }
    return data;
  }

  _presetTitle(preset) {
    if (preset.builtIn && preset.labelKey) return t(preset.labelKey);
    return nfc(preset.name || preset.id);
  }

  _renderModalBody() {
    if (!this._bodyEl) return;
    clearEl(this._bodyEl);

    if (this._inlineConfirm) {
      const box = el('div', 'fm-w12-inline-confirm', { role: 'alertdialog' });
      box.appendChild(el('span', 'fm-w12-inline-confirm-text', {
        text: t('w12.ws.confirmDelete', { name: this._inlineConfirm.name }),
      }));
      const acts = el('div', 'fm-w12-inline-confirm-actions');
      const cBtn = el('button', 'fm-w12-btn fm-w12-btn-sm', { type: 'button', text: t('w12.ws.cancel') });
      const dBtn = el('button', 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-danger', { type: 'button', text: t('w12.ws.delete') });
      cBtn.addEventListener('click', () => {
        this._inlineConfirm = null;
        this._renderModalBody();
        this._restoreAfterConfirm();
      });
      dBtn.addEventListener('click', async () => {
        const tgt = this._inlineConfirm;
        this._inlineConfirm = null;
        const data = await this._mutate(
          `/api/workspace-layouts/presets/${encodeURIComponent(tgt.id)}?scope=${encodeURIComponent(tgt.scope || 'user')}`,
          'DELETE',
          null,
          'w12.ws.msgDeleted',
        );
        if (data?.workspaceLayouts?.effectiveLayout) {
          this._applyLayoutObject(data.workspaceLayouts.effectiveLayout, { applyMode: false, applyTabs: true, applyGuides: true });
        }
        this._restoreAfterConfirm();
      });
      acts.appendChild(cBtn);
      acts.appendChild(dBtn);
      box.appendChild(acts);
      this._bodyEl.appendChild(box);
      queueMicrotask(() => {
        if (this.isModalOpen && this._inlineConfirm && cBtn.isConnected) cBtn.focus();
      });
    }

    if (!this._state) {
      this._bodyEl.appendChild(el('p', 'fm-w12-rq-empty', { text: t('w12.ws.loading') }));
      return;
    }

    // Section 1: Presets grid (6 built-in + custom)
    const presetSec = el('section', 'fm-w12-ws-section');
    presetSec.appendChild(el('h3', 'fm-w12-rq-sec-title', { text: t('w12.ws.presetsHeading') }));
    const grid = el('div', 'fm-w12-ws-preset-grid');
    for (const preset of this._state.presets || []) {
      const isAct = this._state.activeLayoutId === preset.id;
      const card = el('div', `fm-w12-ws-preset-card${isAct ? ' is-active' : ''}`, { 'data-layout-preset-id': preset.id });
      const top = el('div', 'fm-w12-ws-card-top');
      top.appendChild(el('span', 'fm-w12-ws-card-name', { text: this._presetTitle(preset) }));
      const badgeText = preset.builtIn
        ? t('w12.ws.badgeBuiltIn')
        : t(preset.scope === 'project' ? 'w12.ws.badgeProject' : 'w12.ws.badgeUser');
      top.appendChild(el('span', 'fm-w12-rq-pill', { text: badgeText }));
      card.appendChild(top);

      card.appendChild(el('div', 'fm-w12-ws-card-meta fm-w12-mono', {
        text: `${t(`w12.ws.mode.${preset.workspaceMode}`)} · L:${preset.panes.leftWidth} R:${preset.panes.rightWidth} T:${preset.panes.timelineHeight}`,
      }));

      if (this._renamePresetId === preset.id) {
        const renRow = el('div', 'fm-w12-ws-rename-row');
        const renLbl = el('label', 'fm-w12-rq-field', { for: `w12-ws-rename-${preset.id}` });
        renLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.ws.renameLabel') }));
        const renInp = el('input', 'fm-w12-input', { id: `w12-ws-rename-${preset.id}`, type: 'text' });
        renInp.value = this._renameValue;
        const commitRename = async () => {
          const ok = await this._mutate(`/api/workspace-layouts/presets/${encodeURIComponent(preset.id)}`, 'PATCH', {
            name: this._renameValue.trim(),
            scope: preset.scope || 'user',
          }, 'w12.ws.msgUpdated');
          if (ok) {
            this._renamePresetId = null;
            this._renderModalBody();
          }
        };
        renInp.addEventListener('input', () => { this._renameValue = renInp.value; });
        renInp.addEventListener('keydown', (ev) => {
          if (ev.isComposing) return;
          if (ev.key === 'Enter') {
            ev.preventDefault();
            commitRename();
          }
        });
        renLbl.appendChild(renInp);
        const saveRen = el('button', 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-primary', { type: 'button', text: t('w12.ws.save') });
        saveRen.addEventListener('click', commitRename);
        renRow.appendChild(renLbl);
        renRow.appendChild(saveRen);
        card.appendChild(renRow);
        queueMicrotask(() => {
          if (this.isModalOpen && this._renamePresetId === preset.id && renInp.isConnected) {
            renInp.focus();
            renInp.select();
          }
        });
      }

      const acts = el('div', 'fm-w12-ws-card-acts');
      const applyBtn = el('button', `fm-w12-btn fm-w12-btn-xs${isAct ? '' : ' fm-w12-btn-primary'}`, {
        type: 'button',
        text: isAct ? t('w12.ws.active') : t('w12.ws.apply'),
      });
      applyBtn.addEventListener('click', () => this.applyPreset(preset.id));
      acts.appendChild(applyBtn);

      const dupBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button', text: t('w12.ws.duplicate') });
      dupBtn.addEventListener('click', () => {
        const srcScope = preset.builtIn ? 'user' : (preset.scope || 'user');
        const targetScope = (srcScope === 'project' && this._state?.projectId) ? 'project' : 'user';
        this._mutate(`/api/workspace-layouts/presets/${encodeURIComponent(preset.id)}/duplicate`, 'POST', {
          scope: targetScope,
        }, 'w12.ws.msgDuplicated');
      });
      acts.appendChild(dupBtn);

      if (!preset.builtIn) {
        const renBtn = el('button', 'fm-w12-btn fm-w12-btn-xs', {
          type: 'button',
          'data-ws-rename-preset': preset.id,
          text: t('w12.ws.rename'),
        });
        renBtn.addEventListener('click', () => {
          this._renamePresetId = preset.id;
          this._renameValue = preset.name;
          this._renderModalBody();
        });
        const delBtn = el('button', 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-danger', { type: 'button', text: t('w12.ws.delete') });
        delBtn.addEventListener('click', () => {
          this._confirmRestoreSelector = `[data-layout-preset-id="${preset.id}"] .fm-w12-btn-danger`;
          this._inlineConfirm = { kind: 'delete', id: preset.id, scope: preset.scope || 'user', name: preset.name };
          this._renderModalBody();
        });
        acts.appendChild(renBtn);
        acts.appendChild(delBtn);
      }

      card.appendChild(acts);
      grid.appendChild(card);
    }
    presetSec.appendChild(grid);
    this._bodyEl.appendChild(presetSec);

    // Section 2: Save current layout & quick panel controls
    const lower = el('div', 'fm-w12-ws-lower');

    const saveSec = el('section', 'fm-w12-ws-section');
    saveSec.appendChild(el('h3', 'fm-w12-rq-sec-title', { text: t('w12.ws.saveCurrentHeading') }));
    const nameLbl = el('label', 'fm-w12-rq-field', { for: 'w12-ws-new-name' });
    nameLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.ws.presetNameLabel') }));
    const nameInp = el('input', 'fm-w12-input', {
      id: 'w12-ws-new-name',
      type: 'text',
      placeholder: t('w12.ws.presetNamePlaceholder'),
    });
    nameInp.value = this._newName;
    nameInp.addEventListener('input', () => { this._newName = nameInp.value; });
    nameLbl.appendChild(nameInp);
    saveSec.appendChild(nameLbl);

    const scopeLbl = el('label', 'fm-w12-rq-field', { for: 'w12-ws-new-scope' });
    scopeLbl.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.ws.scopeLabel') }));
    const scopeSel = el('select', 'fm-w12-select', { id: 'w12-ws-new-scope' });
    const optUser = el('option', '', { value: 'user', text: t('w12.ws.scopeUser') });
    if (this._newScope === 'user' || !this._state.projectId) optUser.selected = true;
    scopeSel.appendChild(optUser);
    const optProj = el('option', '', {
      value: 'project',
      disabled: !this._state.projectId,
      text: this._state.projectId ? t('w12.ws.scopeProject', { id: this._state.projectId }) : t('w12.ws.scopeProjectDisabled'),
    });
    if (this._newScope === 'project' && this._state.projectId) optProj.selected = true;
    scopeSel.appendChild(optProj);
    scopeSel.addEventListener('change', () => { this._newScope = scopeSel.value; });
    scopeLbl.appendChild(scopeSel);
    saveSec.appendChild(scopeLbl);

    const saveRow = el('div', 'fm-w12-ws-btn-row');
    const saveBtn = el('button', 'fm-w12-btn fm-w12-btn-primary', {
      id: 'w12-ws-save-btn',
      type: 'button',
      text: t('w12.ws.savePresetBtn'),
    });
    saveBtn.addEventListener('click', async () => {
      const targetScope = (this._newScope === 'project' && this._state.projectId) ? 'project' : 'user';
      const data = await this._mutate('/api/workspace-layouts/presets', 'POST', {
        name: this._newName.trim(),
        scope: targetScope,
        layout: this.captureCurrentLayout(),
      }, 'w12.ws.msgSaved');
      if (data) {
        this._newName = '';
        this._renderModalBody();
      }
    });
    const resetBtn = el('button', 'fm-w12-btn', {
      id: 'w12-ws-reset-btn',
      type: 'button',
      text: t('w12.ws.resetDefault'),
    });
    resetBtn.addEventListener('click', async () => {
      const data = await this._mutate('/api/workspace-layouts/reset', 'POST', {
        scope: this._state.activeScope || 'user',
        clearProjectOverride: Boolean(this._state.hasProjectOverride),
      }, 'w12.ws.msgReset');
      if (data?.workspaceLayouts?.effectiveLayout) {
        this._applyLayoutObject(data.workspaceLayouts.effectiveLayout, { applyMode: true, applyTabs: true, applyGuides: true });
      }
    });
    saveRow.appendChild(saveBtn);
    saveRow.appendChild(resetBtn);
    saveSec.appendChild(saveRow);

    const panelSec = el('section', 'fm-w12-ws-section');
    panelSec.appendChild(el('h3', 'fm-w12-rq-sec-title', { text: t('w12.ws.panelControlsHeading') }));
    const toggleGrid = el('div', 'fm-w12-ws-toggle-grid');
    const makeToggle = (id, label, active, onClick) => {
      const b = el('button', `fm-w12-btn fm-w12-btn-sm${active ? ' fm-w12-btn-primary' : ''}`, {
        id,
        type: 'button',
        'aria-pressed': String(Boolean(active)),
        text: label,
      });
      b.addEventListener('click', onClick);
      return b;
    };
    toggleGrid.appendChild(makeToggle('w12-ws-tog-left', t('w12.ws.togLeftDrawer'), this._isLeftDrawerOpen(), () => {
      this._setLeftTab(this._isLeftDrawerOpen() ? null : (this._getLeftTab() || 'scenes'));
      this._persistLivePatch({ collapsed: { leftDrawer: !this._isLeftDrawerOpen() } });
      this._renderModalBody();
    }));
    toggleGrid.appendChild(makeToggle('w12-ws-tog-right', t('w12.ws.togRightDock'), this._isRightDockOpen(), () => {
      this._setRightDockOpen(!this._isRightDockOpen());
      this._persistLivePatch({ collapsed: { rightDock: !this._isRightDockOpen() } });
      this._renderModalBody();
    }));
    toggleGrid.appendChild(makeToggle('w12-ws-tog-timeline', t('w12.ws.togTimeline'), !this._live.collapsed.timeline, () => {
      this.toggleTimelineCollapse();
      this._renderModalBody();
    }));
    toggleGrid.appendChild(makeToggle('w12-ws-tog-pin', t('w12.ws.pinDock'), this._live.pinned.rightDock, () => {
      this.toggleRightPin();
      this._renderModalBody();
    }));
    toggleGrid.appendChild(makeToggle('w12-ws-tog-float', this._live.floating.rightDock ? t('w12.ws.redockDock') : t('w12.ws.floatDock'), this._live.floating.rightDock, () => {
      this.toggleRightFloat();
      this._renderModalBody();
    }));
    panelSec.appendChild(toggleGrid);

    const orderRow = el('div', 'fm-w12-ws-order-row');
    orderRow.appendChild(el('span', 'fm-w12-rq-label', { text: t('w12.ws.tabOrderLabel') }));
    orderRow.appendChild(el('span', 'fm-w12-mono fm-w12-ws-order-list', {
      text: this._live.rightTabOrder.map((id) => t(`dock.${id}`)).join(' → '),
    }));
    const orderBtns = el('div', 'fm-w12-ws-btn-row');
    const ml = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button', text: t('w12.ws.tabMoveLeft') });
    ml.addEventListener('click', () => this.moveActiveRightTab(-1));
    const mr = el('button', 'fm-w12-btn fm-w12-btn-xs', { type: 'button', text: t('w12.ws.tabMoveRight') });
    mr.addEventListener('click', () => this.moveActiveRightTab(1));
    orderBtns.appendChild(ml);
    orderBtns.appendChild(mr);
    orderRow.appendChild(orderBtns);
    panelSec.appendChild(orderRow);

    lower.appendChild(saveSec);
    lower.appendChild(panelSec);
    this._bodyEl.appendChild(lower);
  }

  dispose() {
    for (const cleanup of [...this._activeDragCleanups]) cleanup();
    this._activeDragCleanups.clear();
    this.close();
    window.removeEventListener('resize', this._resizeHandler);
    this._leftResizer?.remove();
    this._rightResizer?.remove();
    this._dockControls?.remove();
    this._backdrop?.remove();
    this._backdrop = null;
  }
}

export default DockLayoutManager;
