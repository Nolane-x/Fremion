/**
 * Fremion Browser Studio — Interactive Dual-Layer Stage & Timeline Controller
 *
 * - Scaled Dual-Layer Stage (`#fm-stage` + `#fm-math-layer`)
 * - Integer-frame scrubber (`0..durationInFrames - 1`) with synchronous clamping
 * - Play/Pause at scene `fps`, gesture-gated `WebAudioPlayer` (0 Chromium warnings)
 * - Safe-grid overlay toggle, NFC chapter/beat markers, NaN-free bounds inspector
 * - Excalidraw export/import UI + SSE live reload on `/api/events`
 */

import {
  Composition,
  normalizeSceneModule,
  Timeline,
  ValueTracker,
  Signal,
  createTimelineAudioBridge,
  WebAudioPlayer,
  mulMatrix,
  transformPoint,
  applyPosePreset,
  playCharacterAction,
} from '/src/index.js';
import { WaveformStripController } from '/waveform.js';
import { CurveEditorPopover } from '/curve-editor.js';
import {
  runLiveQaAudit,
  drawVisualAuditOverlay,
  renderQaSummary,
  renderFullAuditReport,
} from '/qa-overlay.js';
import { StageGizmoController } from '/stage-gizmo.js';
import { DopeSheetController } from '/dope-sheet.js';
import { SpatialMinimapController } from '/spatial-minimap.js';
import { CharacterPanelController, detectStickCharacterRigs } from '/character-panel.js';
import { getLocale, setLocale, toggleLocale, t, applyI18nToDom } from '/i18n.js';
import { CommandPaletteController, buildBilingualKeywords } from '/command-palette.js';
import { createStudioPanelRegistry } from '/panel-registry.js';
import { CollabPanelController } from '/collab-panel.js';
import { ProjectHubController } from '/project-hub.js';
import { BoardCanvasController } from '/board-canvas.js';
import { TimelineEditorController } from '/timeline-editor.js';
import { ContentEditorController } from '/content-editor.js';
import { ProjectHomeController } from '/w12/project-home.js';
import { SequencePanelController } from '/w12/sequence-panel.js';
import { PreviewTheaterController } from '/w12/preview-theater.js';
import { ObjectWorkspaceController } from '/w12/object-workspace.js';
import { CompositionGuidesController } from '/w12/composition-guides.js';
import { AssetBrowserV2Controller } from '/w12/asset-browser-v2.js';
import { ComponentLibraryController } from '/w12/component-library-panel.js';
import { DesignSystemPanelController } from '/w12/design-system-panel.js';
import { CameraPanelController } from '/w12/camera-panel.js';
import { MotionRigPanelController } from '/w12/motion-rig-panel.js';
import { RenderQueuePanelController } from '/w12/render-queue-panel.js';
import { VfxGraphPanelController } from '/w12/vfx-graph-panel.js';
import { DockLayoutManager } from '/w12/dock-layout-manager.js';
import { applyDesignSystemSidecar } from '/src/studio/w12/sidecars/design-tokens-eval.js';
import { applyCompositorSidecar } from '/src/studio/w12/sidecars/compositor-sidecar.js';
import { applyGraphSidecar } from '/src/studio/w12/sidecars/graph-sidecar.js';
import {
  applyAllSidecarsToScene,
  evaluateSidecarsAtFrame,
} from '/src/studio/w12/sidecars/sidecar-pipeline.js';
import {
  analyzeNodeEditability,
  applyContentSidecar,
  createEmptyContentSidecar,
  validateContentSidecar,
} from '/src/studio/content-sidecar.js';

const MAX_CONTENT_SVG_BYTES = 200_000;

async function preloadBrowserContentSvgs(contentSidecar) {
  const out = {};
  if (!contentSidecar || !Array.isArray(contentSidecar.addedNodes)) return out;
  const enc = new TextEncoder();
  const tasks = [];
  for (const spec of contentSidecar.addedNodes) {
    if (!spec || spec.kind !== 'svg' || !spec.src || spec.svgXml) continue;
    if (!spec.src.startsWith('/assets/') && !spec.src.startsWith('/__scene_dir/')) continue;
    if (Object.hasOwn(out, spec.src)) continue;
    out[spec.src] = null;
    tasks.push(
      (async () => {
        const res = await fetch(spec.src, { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`Local SVG asset load failed (HTTP ${res.status}): "${spec.src}"`);
        }
        const lenHeader = Number(res.headers?.get?.('content-length'));
        if (Number.isFinite(lenHeader) && lenHeader > MAX_CONTENT_SVG_BYTES) {
          throw new Error(`SVG asset "${spec.src}" (${lenHeader} bytes) exceeds maximum allowed size (${MAX_CONTENT_SVG_BYTES} bytes)`);
        }
        const txt = await res.text();
        if (!txt) {
          throw new Error(`Local SVG asset is empty: "${spec.src}"`);
        }
        const byteLen = enc.encode(txt).byteLength;
        if (byteLen > MAX_CONTENT_SVG_BYTES) {
          throw new Error(`SVG asset "${spec.src}" (${byteLen} bytes) exceeds maximum allowed size (${MAX_CONTENT_SVG_BYTES} bytes)`);
        }
        out[spec.src] = txt;
      })(),
    );
  }
  if (tasks.length > 0) await Promise.all(tasks);
  return out;
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function safeNum(val, digits = 1, fallback = '0') {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const factor = 10 ** digits;
  const rounded = Math.round(n * factor) / factor;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function clampInt(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

const WORKSPACE_MODE_ORDER = ['home', 'sequence', 'board', 'stage', 'character', 'camera', 'preview', 'render'];
const SECONDARY_WORKSPACE_MODES = new Set(['sequence', 'character', 'camera', 'render']);
const MODE_MORE_MQL = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(max-width: 1180px)')
  : null;

function isCanvasWorkspaceMode(mode) {
  return mode === 'stage' || mode === 'character' || mode === 'camera';
}

const dom = {
  sceneTitle: document.getElementById('scene-title'),
  sceneSwitcher: document.getElementById('scene-switcher'),
  sceneMeta: document.getElementById('scene-meta'),
  cmdPaletteBtn: document.getElementById('cmd-palette-btn'),
  workspaceModeToggle: document.getElementById('workspace-mode-toggle'),
  modeHomeBtn: document.getElementById('mode-home-btn'),
  modeSequenceBtn: document.getElementById('mode-sequence-btn'),
  modeBoardBtn: document.getElementById('mode-board-btn'),
  modeStageBtn: document.getElementById('mode-stage-btn'),
  modeCharacterBtn: document.getElementById('mode-character-btn'),
  modeCameraBtn: document.getElementById('mode-camera-btn'),
  modePreviewBtn: document.getElementById('mode-preview-btn'),
  modeRenderBtn: document.getElementById('mode-render-btn'),
  modeMoreBtn: document.getElementById('mode-more-btn'),
  workspaceModeMoreMenu: document.getElementById('workspace-mode-more-menu'),
  homeWorkspace: document.getElementById('project-home-workspace'),
  workspaceMain: document.getElementById('fm-workspace-main'),
  modeDock: document.getElementById('w12-mode-dock'),
  previewWorkspace: document.getElementById('preview-workspace'),
  renderWorkspace: document.getElementById('render-workspace'),
  sequenceWorkspace: document.getElementById('sequence-workspace'),
  boardWorkspace: document.getElementById('board-workspace'),
  collabPresencePill: document.getElementById('collab-presence-pill'),
  collabPresenceText: document.getElementById('collab-presence-text'),
  openSceneBtn: document.getElementById('open-scene-btn'),
  undoBtn: document.getElementById('undo-btn'),
  redoBtn: document.getElementById('redo-btn'),
  langToggleBtn: document.getElementById('lang-toggle-btn'),
  rightDockToggleBtn: document.getElementById('right-dock-toggle-btn'),
  leftRail: document.getElementById('left-rail'),
  leftDrawer: document.getElementById('left-drawer'),
  leftDrawerTitle: document.getElementById('left-drawer-title'),
  leftDrawerCloseBtn: document.getElementById('left-drawer-close-btn'),
  leftScenesList: document.getElementById('left-scenes-list'),
  panelScenes: document.getElementById('panel-scenes'),
  scenesSearchInput: document.getElementById('scenes-search-input'),
  newSceneSlotBtn: document.getElementById('new-scene-slot-btn'),
  panelOutliner: document.getElementById('panel-outliner'),
  outlinerSearchInput: document.getElementById('outliner-search-input'),
  leftOutlinerList: document.getElementById('left-outliner-list'),
  panelAssets: document.getElementById('panel-assets'),
  assetsSearchInput: document.getElementById('assets-search-input'),
  assetsSubtabs: document.getElementById('assets-subtabs'),
  assetsBrowserList: document.getElementById('assets-browser-list'),
  leftAssetsList: document.getElementById('left-assets-list'),
  openExportCenterBtn: document.getElementById('open-export-center-btn'),
  openExportCenterQaBtn: document.getElementById('open-export-center-qa-btn'),
  openRenderQueueToolsBtn: document.getElementById('open-render-queue-tools-btn'),
  openRenderQueueQaBtn: document.getElementById('open-render-queue-qa-btn'),
  openWorkspaceLayoutBtn: document.getElementById('open-workspace-layout-btn'),
  stepBackBtn: document.getElementById('step-back-btn'),
  playBtn: document.getElementById('play-btn'),
  stepFwdBtn: document.getElementById('step-fwd-btn'),
  loopBtn: document.getElementById('loop-btn'),
  audioBtn: document.getElementById('audio-btn'),
  safeGridBtn: document.getElementById('safe-grid-btn'),
  rippleModeBtn: document.getElementById('ripple-mode-btn'),
  curveEditorBtn: document.getElementById('curve-editor-btn'),
  qaOverlayBtn: document.getElementById('qa-overlay-btn'),
  proxyScaleSelect: document.getElementById('proxy-scale-select'),
  dopeSheetToggleBtn: document.getElementById('dope-sheet-toggle-btn'),
  renderThumbBtn: document.getElementById('render-thumb-btn'),
  renderMp4Btn: document.getElementById('render-mp4-btn'),
  renderCancelBtn: document.getElementById('render-cancel-btn'),
  exportTimingsBtn: document.getElementById('export-timings-btn'),
  exportBtn: document.getElementById('export-excalidraw-btn'),
  importBtn: document.getElementById('import-excalidraw-btn'),
  importFile: document.getElementById('import-excalidraw-file'),
  stageViewport: document.getElementById('stage-viewport'),
  stageScaleBox: document.getElementById('stage-scale-box'),
  canvas: document.getElementById('fm-stage'),
  mathLayer: document.getElementById('fm-math-layer'),
  qaOverlay: document.getElementById('qa-overlay'),
  gizmoSvg: document.getElementById('stage-gizmo-overlay'),
  pinOverlay: document.getElementById('pin-overlay'),
  orbitGizmo: document.getElementById('fm-orbit-gizmo'),
  inspectorPanel: document.getElementById('inspector-panel'),
  rightTabInspector: document.getElementById('right-tab-inspector'),
  rightTabCollab: document.getElementById('right-tab-collab'),
  collabBadge: document.getElementById('collab-badge'),
  rightTabQa: document.getElementById('right-tab-qa'),
  rightPanelInspector: document.getElementById('right-panel-inspector'),
  rightPanelCollab: document.getElementById('right-panel-collab'),
  rightPanelQa: document.getElementById('right-panel-qa'),
  qaSection: document.getElementById('qa-section'),
  qaMountInspector: document.getElementById('qa-mount-inspector'),
  qaMountQa: document.getElementById('qa-mount-qa'),
  collabDockRoot: document.getElementById('collab-dock-root'),
  gizmoSnapBtn: document.getElementById('gizmo-snap-btn'),
  gizmoReadout: document.getElementById('gizmo-readout'),
  contentAddNodeBtn: document.getElementById('content-add-node-btn'),
  inspectorContentSection: document.getElementById('inspector-content-section'),
  trackerSection: document.getElementById('tracker-section'),
  trackerPanel: document.getElementById('fm-tracker-panel'),
  trackerResetAllBtn: document.getElementById('tracker-reset-all-btn'),
  characterDirectorSection: document.getElementById('character-director-section'),
  characterDirectorToggleBtn: document.getElementById('character-director-toggle-btn'),
  characterRigCountPill: document.getElementById('character-rig-count-pill'),
  characterDirectorPanel: document.getElementById('character-director-panel'),
  spatialMinimapSection: document.getElementById('spatial-minimap-section'),
  spatialMinimapToggleBtn: document.getElementById('spatial-minimap-toggle-btn'),
  spatialMinimapCanvas: document.getElementById('spatial-minimap-canvas'),
  dopeSheetPanel: document.getElementById('dope-sheet-panel'),
  dopeSheetTracks: document.getElementById('dope-sheet-tracks'),
  qaSummary: document.getElementById('qa-summary'),
  runFullAuditBtn: document.getElementById('run-full-audit-btn'),
  qaFullReport: document.getElementById('qa-full-report'),
  waveformCanvas: document.getElementById('waveform-canvas'),
  waveformMarkerTrack: document.getElementById('waveform-marker-track'),
  timelineBar: document.getElementById('timeline-bar'),
  timelineDockHeader: document.getElementById('timeline-dock-header'),
  timelineResizer: document.getElementById('timeline-resizer'),
  timelineRulerTicks: document.getElementById('timeline-ruler-ticks'),
  curvePopover: document.getElementById('curve-editor-popover'),
  scrubber: document.getElementById('frame-scrubber'),
  scrubberCounter: document.getElementById('scrubber-counter'),
  frameReadout: document.getElementById('frame-readout'),
  masteringReadout: document.getElementById('mastering-readout'),
  statusBanner: document.getElementById('status-banner'),
  markersList: document.getElementById('markers-list'),
  timelineMarkers: document.getElementById('timeline-markers'),
  boundsInspector: document.getElementById('bounds-inspector'),
};

const canvasCtx = dom.canvas.getContext('2d');

function getCsrfToken() {
  const metaEl = document.querySelector('meta[name="fremion-csrf-token"]');
  const domToken = metaEl?.getAttribute('content') || '';
  return domToken || state.sceneMeta?.csrfToken || '';
}

function getDesktopToken() {
  const metaEl = document.querySelector('meta[name="fremion-desktop-token"]');
  return metaEl?.getAttribute('content') || '';
}

const FORBIDDEN_SIDECAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function getStudioClientId() {
  if (state.collabPanel?.selfId) {
    state.clientId = state.collabPanel.selfId;
    return state.clientId;
  }
  if (state.clientId) return state.clientId;
  let suffix = 'studio';
  try {
    if (typeof window.crypto?.getRandomValues === 'function') {
      const buf = new Uint8Array(4);
      window.crypto.getRandomValues(buf);
      suffix = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    suffix = 'studio';
  }
  state.clientId = `studio-client-${suffix}`;
  return state.clientId;
}

function buildCreatorHeaders(extra = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Fremion-Token': getCsrfToken(),
    'X-Fremion-Client-Id': getStudioClientId(),
    ...extra,
  };
  const desktopToken = getDesktopToken();
  if (desktopToken) {
    headers['X-Fremion-Desktop-Token'] = desktopToken;
  }
  return headers;
}

function updateDesktopControlsUi() {
  if (dom.openSceneBtn) {
    dom.openSceneBtn.hidden = !Boolean(getDesktopToken());
  }
}

const state = {
  sceneMeta: null,
  comp: null,
  compCtx: null,
  width: 1920,
  height: 1080,
  fps: 60,
  durationInFrames: 1,
  currentFrame: 0,
  proxyScale: 1.0,
  qaFullCanvas: null,
  showGrid: false,
  rippleMode: false,
  showQaOverlay: false,
  isPlaying: false,
  loopPlayback: false,
  muted: false,
  activeLeftTab: null,
  activeRightTab: 'inspector',
  rightDockOpen: true,
  workspaceMode: 'stage',
  modeBarCompact: null,
  projectHome: null,
  sequencePanel: null,
  previewTheater: null,
  objectWorkspace: null,
  compositionGuides: null,
  assetBrowserV2: null,
  componentLibrary: null,
  designSystemPanel: null,
  designSystemDoc: null,
  cameraPanel: null,
  motionPanel: null,
  vfxGraphPanel: null,
  renderQueuePanel: null,
  dockLayout: null,
  lastSnappedDragPatch: null,
  boardCanvas: null,
  boardError: null,
  lastBoardSceneRelPath: null,
  commandPalette: null,
  panelRegistry: null,
  collabPanel: null,
  projectHub: null,
  collabState: null,
  clientId: null,
  proposalPreview: null,
  lastUndoSource: 'local',
  assetsCatalog: null,
  assetsError: null,
  assetsSeq: 0,
  lastStatus: null,
  characterRigCount: 0,
  sceneList: [],
  lastOutlinerNodes: [],
  playToken: 0,
  rafId: null,
  playStartPerfMs: 0,
  playStartFrame: 0,
  player: null,
  waveform: null,
  curveEditor: null,
  gizmo: null,
  dopeSheet: null,
  timelineEditor: null,
  contentEditor: null,
  minimap: null,
  characterPanel: null,
  characterOverrides: new Map(),
  previewCharacterSlot: null,
  trackerOverrides: new Map(),
  discoveredTrackers: [],
  previewCamera3dOverrides: new Map(),
  orbitPreDragSnap: null,
  dopeDragSnapshot: null,
  layoutSidecar: { version: 1, nodes: {}, waypoints: {} },
  timingsSidecar: null,
  baseTimingsSnapshot: null,
  baseMarkerNames: new Set(),
  baseBeatIds: new Set(),
  baseChapterTitles: new Set(),
  contentSidecar: null,
  contentSvgXmlBySrc: {},
  editability: null,
  spatialWorld: { zones: [], waypoints: [], overviewCamera: null },
  audioPreparedVersion: null,
  audioPreparingVersion: 0,
  audioPreparePromise: null,
  audioPrepareChain: Promise.resolve(),
  sceneVersion: 0,
  lastOpenedSceneVersion: null,
  activeSceneLoadPromise: null,
  activeSceneLoadVersion: null,
  pendingLocalOpen: false,
  pendingOpenTargetMode: null,
  pendingOpenLoadPromise: null,
  pendingSceneSwitch: false,
  renderBusy: false,
  activeRenderJobId: null,
  finishedRenderJobIds: new Set(),
  auditBusy: false,
  loadSeq: 0,
  contentApplySeq: 0,
  pendingLocalContentVersions: new Set(),
  activeContentApplyVersions: new Map(),
  eventSource: null,
  history: {
    undoStack: [],
    redoStack: [],
    maxHistory: 50,
    isApplying: false,
  },
  gizmoIkPreDragSnap: null,
  markerDragEditBefore: null,
  curvePrePreviewSnapshot: null,
};

function clonePlainJson(val) {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val));
}

function captureCharacterOverridesSnapshot() {
  const out = [];
  for (const [rigId, ov] of state.characterOverrides.entries()) {
    if (!ov || typeof ov !== 'object') continue;
    const clean = {};
    if (ov.characterFps != null) clean.characterFps = ov.characterFps;
    if (ov.pose != null) clean.pose = ov.pose;
    if (ov.expression != null) clean.expression = ov.expression;
    if (ov.ikTargets && typeof ov.ikTargets === 'object') {
      clean.ikTargets = clonePlainJson(ov.ikTargets);
    }
    if (Object.hasOwn(ov, 'headLookAt')) {
      clean.headLookAt = ov.headLookAt ? clonePlainJson(ov.headLookAt) : ov.headLookAt;
    }
    out.push([rigId, clean]);
  }
  return out;
}

function captureCharacterActionsSnapshot(tl) {
  if (!tl || !Array.isArray(tl.actions)) return [];
  return tl.actions.map((act, idx) => ({
    index: idx,
    order: Number.isInteger(act?._order) ? act._order : null,
    start: Number.isFinite(act?.start) ? act.start : 0,
    end: Number.isFinite(act?.end) ? act.end : 0,
    duration: Number.isFinite(act?.duration) ? act.duration : 0.05,
  }));
}

function attachDeletedTimingIds(payload, sidecar, exclude = null) {
  if (!payload || typeof payload !== 'object' || !sidecar || typeof sidecar !== 'object') {
    return payload;
  }
  const exKey = exclude?.id ? nfc(exclude.id).trim() : '';
  const exField = exclude?.kind === 'marker'
    ? 'deletedMarkers'
    : (exclude?.kind === 'beat' ? 'deletedBeats' : (exclude?.kind === 'chapter' ? 'deletedChapters' : ''));
  for (const delKey of ['deletedMarkers', 'deletedBeats', 'deletedChapters']) {
    const raw = sidecar[delKey];
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const filtered = delKey === exField && exKey
      ? raw.filter((item) => nfc(item).trim() !== exKey)
      : raw;
    if (filtered.length > 0) {
      payload[delKey] = clonePlainJson(filtered);
    }
  }
  return payload;
}

function getMaxContentVersion() {
  let max = typeof state.sceneVersion === 'number' ? state.sceneVersion : -Infinity;
  for (const v of state.activeContentApplyVersions.values()) {
    if (typeof v === 'number' && v > max) max = v;
  }
  return max;
}

function captureEditSnapshot() {
  const tl = state.compCtx?.timeline ?? null;
  return {
    layoutSidecar: clonePlainJson(state.layoutSidecar ?? { version: 1, nodes: {}, waypoints: {} }),
    timings: tl && typeof tl.exportTimings === 'function' ? clonePlainJson(tl.exportTimings()) : null,
    timingsSidecar: state.timingsSidecar ? clonePlainJson(state.timingsSidecar) : null,
    hasTimingsSidecar: Boolean(state.timingsSidecar),
    contentSidecar: state.contentSidecar ? clonePlainJson(state.contentSidecar) : createEmptyContentSidecar(),
    characterActions: captureCharacterActionsSnapshot(tl),
    characterOverrides: captureCharacterOverridesSnapshot(),
  };
}

function getServerCollabHistory() {
  const h = state.collabPanel?.getHistory?.() ?? state.collabState?.history;
  if (!h || typeof h !== 'object') {
    return { cursor: 0, total: 0, canUndo: false, canRedo: false, entries: [] };
  }
  return h;
}

function updateUndoRedoUi() {
  if (!isCanvasWorkspaceMode(state.workspaceMode) && state.workspaceMode !== 'board') {
    if (dom.undoBtn) {
      dom.undoBtn.disabled = true;
      dom.undoBtn.dataset.undoCount = '0';
    }
    if (dom.redoBtn) {
      dom.redoBtn.disabled = true;
      dom.redoBtn.dataset.redoCount = '0';
    }
    return;
  }
  if (state.workspaceMode === 'board') {
    const bh = state.boardCanvas?.getHistoryState?.() ?? { canUndo: false, canRedo: false };
    if (dom.undoBtn) {
      dom.undoBtn.disabled = !bh.canUndo;
      dom.undoBtn.dataset.undoCount = bh.canUndo ? '1' : '0';
    }
    if (dom.redoBtn) {
      dom.redoBtn.disabled = !bh.canRedo;
      dom.redoBtn.dataset.redoCount = bh.canRedo ? '1' : '0';
    }
    return;
  }
  const localUndoLen = state.history.undoStack.length;
  const localRedoLen = state.history.redoStack.length;
  const localOnlyUndoLen = state.history.undoStack.filter((e) => !e.serverSynced).length;
  const localOnlyRedoLen = state.history.redoStack.filter((e) => !e.serverSynced).length;
  const serverHist = getServerCollabHistory();
  const canUseServerRedo = Boolean(serverHist.canRedo)
    && (state.lastUndoSource === 'server' || (localUndoLen === 0 && localRedoLen === 0));
  const canUndo = localUndoLen > 0 || Boolean(serverHist.canUndo);
  const canRedo = localRedoLen > 0 || canUseServerRedo;
  const serverUndoLen = serverHist.cursor || 0;
  const undoCount = serverUndoLen > 0 ? localOnlyUndoLen + serverUndoLen : localUndoLen;
  const serverRedoLen = canUseServerRedo ? Math.max(0, (serverHist.total || 0) - serverUndoLen) : 0;
  const redoCount = serverRedoLen > 0 ? localOnlyRedoLen + serverRedoLen : localRedoLen;
  if (dom.undoBtn) {
    dom.undoBtn.disabled = !canUndo || state.history.isApplying;
    dom.undoBtn.dataset.undoCount = String(undoCount);
  }
  if (dom.redoBtn) {
    dom.redoBtn.disabled = !canRedo || state.history.isApplying;
    dom.redoBtn.dataset.redoCount = String(redoCount);
  }
}

function reconcileLocalStacksForServerTarget(target) {
  if (!target) return;
  const match = target === 'layout'
    ? (e) => e.kind === 'layout'
    : (target === 'content'
        ? (e) => e.kind === 'content'
        : (target === 'timings' ? (e) => e.kind === 'timings' || e.kind === 'easing' || e.kind === 'marker' : null));
  if (!match) return;
  state.history.undoStack = state.history.undoStack.filter((e) => !match(e));
  state.history.redoStack = state.history.redoStack.filter((e) => !match(e));
}

function clearUndoHistory() {
  state.history.undoStack.length = 0;
  state.history.redoStack.length = 0;
  state.lastUndoSource = 'local';
  state.gizmoIkPreDragSnap = null;
  state.orbitPreDragSnap = null;
  state.markerDragEditBefore = null;
  state.curvePrePreviewSnapshot = null;
  updateUndoRedoUi();
}

function captureRawScheduleState(tl, rig) {
  if (!tl) return null;
  const cloneFootLock = (fl) => (fl
    ? {
        left: Array.isArray(fl.left) ? fl.left.map((w) => (Array.isArray(w) ? [...w] : { ...w })) : [],
        right: Array.isArray(fl.right) ? fl.right.map((w) => (Array.isArray(w) ? [...w] : { ...w })) : [],
        ...(typeof fl.sampleAt === 'function' ? { sampleAt: fl.sampleAt } : {}),
      }
    : null);
  return {
    actions: Array.isArray(tl.actions) ? tl.actions.slice() : [],
    sfxEvents: Array.isArray(tl.sfxEvents) ? tl.sfxEvents.slice() : [],
    cursor: tl.cursor,
    rig: rig ?? null,
    footLock: rig ? cloneFootLock(rig.footLock) : null,
    characterFps: rig?.characterFps,
    fpsStep: rig?.fpsStep,
    initialFootLock: rig?._initialState ? cloneFootLock(rig._initialState.footLock) : null,
    initialCharFps: rig?._initialState?.characterFps,
    initialFpsStep: rig?._initialState?.fpsStep,
    appliedIds: rig?._appliedAssetIds instanceof Set ? Array.from(rig._appliedAssetIds) : null,
  };
}

function attachRawScheduleState(snapshot, rawSchedule) {
  if (snapshot && rawSchedule) {
    Object.defineProperty(snapshot, '_rawSchedule', {
      value: rawSchedule,
      enumerable: false,
      configurable: true,
    });
  }
  return snapshot;
}

function recordFinishedRenderJob(jobId) {
  if (!jobId) return;
  state.finishedRenderJobIds.add(jobId);
  while (state.finishedRenderJobIds.size > 32) {
    const first = state.finishedRenderJobIds.values().next().value;
    state.finishedRenderJobIds.delete(first);
  }
}

function pushUndoEntry(label, before, after, kind = 'edit', meta = {}) {
  if (state.history.isApplying || !before || !after) return;
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  state.history.undoStack.push({
    label: nfc(label || kind),
    kind,
    before,
    after,
    serverSynced: Boolean(meta?.serverSynced),
    historyEntryId: meta?.historyEntryId || null,
  });
  while (state.history.undoStack.length > state.history.maxHistory) {
    state.history.undoStack.shift();
  }
  state.history.redoStack.length = 0;
  state.lastUndoSource = 'local';
  updateUndoRedoUi();
}

async function applyEditSnapshot(snapshot, kind = 'edit') {
  if (!snapshot || !state.compCtx) return;
  const tl = state.compCtx.timeline;
  const stage = state.compCtx.stage;

  const hadPreview = Boolean(state.proposalPreview);
  if (hadPreview) {
    state.proposalPreview = null;
    state.collabPanel?.clearPreview({ silent: true });
  }
  const restoreStageFromSidecar = () => {
    if (state.baseLayoutDefaults) {
      applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
    }
    if (state.layoutSidecar) {
      applyLayoutToStage(stage, tl, state.layoutSidecar);
    }
  };

  // 1. Persist layout sidecar FIRST when kind === 'layout' so server failure aborts cleanly without desyncing UI
  if (snapshot.layoutSidecar) {
    let nextLayout = clonePlainJson(snapshot.layoutSidecar);
    let nextSpatialWorld = null;
    if (kind === 'layout') {
      let data;
      try {
        const res = await fetch('/api/layout', {
          method: 'POST',
          headers: buildCreatorHeaders(),
          body: JSON.stringify(nextLayout),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || `Layout sync failed (HTTP ${res.status})`);
        }
        data = await res.json();
      } catch (err) {
        if (hadPreview) {
          restoreStageFromSidecar();
          renderCurrentFrame();
        }
        throw err;
      }
      state.lastLocalCommitVersion = data.version;
      state.sceneVersion = data.version;
      if (data.layout) nextLayout = data.layout;
      if (data.spatialWorld) nextSpatialWorld = data.spatialWorld;
    }
    state.layoutSidecar = nextLayout;
    if (nextSpatialWorld) {
      state.spatialWorld = extractClientSpatialWorld(stage, tl, nextSpatialWorld);
    }
    if (state.baseLayoutDefaults) {
      applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
    }
    applyLayoutToStage(stage, tl, state.layoutSidecar);
  } else if (hadPreview) {
    restoreStageFromSidecar();
  }

  // 2. Persist content sidecar FIRST when kind === 'content' so server failure aborts cleanly without desyncing UI
  if (stage && kind === 'content' && snapshot.contentSidecar) {
    const startLoadSeq = state.loadSeq;
    const nextContentPayload = clonePlainJson(snapshot.contentSidecar);
    const res = await fetch('/api/content', {
      method: 'POST',
      headers: buildCreatorHeaders(),
      body: JSON.stringify(nextContentPayload),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `Content sync failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    const committedVer = typeof data.version === 'number' ? data.version : null;
    if (state.loadSeq !== startLoadSeq || state.compCtx?.stage !== stage) {
      return;
    }
    if (committedVer !== null && committedVer < getMaxContentVersion()) {
      return;
    }
    const applySeq = ++state.contentApplySeq;
    if (committedVer !== null) {
      state.pendingLocalContentVersions.add(committedVer);
      state.activeContentApplyVersions.set(applySeq, committedVer);
    }
    const committedContent = clonePlainJson(data.content ?? nextContentPayload);
    let svgXmlBySrc;
    try {
      svgXmlBySrc = await preloadBrowserContentSvgs(committedContent);
    } catch (err) {
      if (committedVer !== null) state.pendingLocalContentVersions.delete(committedVer);
      state.activeContentApplyVersions.delete(applySeq);
      if (state.loadSeq === startLoadSeq && state.contentApplySeq === applySeq) {
        setStatus(t('content.errContentSidecar', { error: err?.message || 'failed' }), true);
      }
      throw err;
    }
    if (committedVer !== null) state.pendingLocalContentVersions.delete(committedVer);
    state.activeContentApplyVersions.delete(applySeq);
    if (state.loadSeq !== startLoadSeq || state.contentApplySeq !== applySeq || state.compCtx?.stage !== stage) {
      return;
    }
    if (committedVer !== null && committedVer < state.sceneVersion) {
      return;
    }
    if (committedVer !== null) {
      state.lastLocalCommitVersion = committedVer;
      if (committedVer >= state.sceneVersion) state.sceneVersion = committedVer;
    }
    state.contentSidecar = committedContent;
    state.contentSvgXmlBySrc = svgXmlBySrc;
    if (data.editability) state.editability = data.editability;
    if (state.baseLayoutDefaults) {
      applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
    }
    applyContentSidecar(stage, tl, committedContent, { svgXmlBySrc });
    if (state.layoutSidecar) {
      applyLayoutToStage(stage, tl, state.layoutSidecar);
    }
    state.objectWorkspace?.applyNodeStatesToStage?.();
    if (tl && typeof tl.bake === 'function') tl.bake();
    state.audioPreparedVersion = null;
    refreshWaveformPeaks().catch(() => {});
    state.contentEditor?.refresh({ force: true, resetDirty: true });
    state.projectHub?.renderOutliner?.({ force: true, onlyIfVisible: true });
  }

  // 2b. Persist timings sidecar FIRST when kind === 'timings' | 'easing' | 'marker' so server failure aborts cleanly
  if (tl && (snapshot.timingsSidecar || snapshot.timings) && (kind === 'timings' || kind === 'easing' || kind === 'marker')) {
    const nextTimingsPayload = kind === 'timings' && snapshot.hasTimingsSidecar && snapshot.timingsSidecar
      ? clonePlainJson(snapshot.timingsSidecar)
      : attachDeletedTimingIds(clonePlainJson(snapshot.timings ?? snapshot.timingsSidecar), snapshot.timingsSidecar);
    const res = await fetch('/api/timings', {
      method: 'POST',
      headers: buildCreatorHeaders(),
      body: JSON.stringify(nextTimingsPayload),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `Timings sync failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    state.lastLocalCommitVersion = data.version;
    state.sceneVersion = data.version;
    state.timingsSidecar = clonePlainJson(data.timings ?? nextTimingsPayload);
    if (state.baseTimingsSnapshot && typeof tl.restoreTimingSnapshot === 'function') {
      tl.restoreTimingSnapshot(state.baseTimingsSnapshot);
    }
    tl.loadTimings(clonePlainJson(state.timingsSidecar));
    if (state.contentSidecar && stage) {
      applyContentSidecar(stage, tl, state.contentSidecar, {
        svgXmlBySrc: state.contentSvgXmlBySrc ?? {},
      });
    }
    if (state.layoutSidecar && stage) {
      applyLayoutToStage(stage, tl, state.layoutSidecar);
    }
    state.objectWorkspace?.applyNodeStatesToStage?.();
    tl.bake();
  }

  // 2b. Restore scheduled character actions (add/remove) when kind === 'scheduleAction'
  if (tl && kind === 'scheduleAction' && snapshot._rawSchedule) {
    const raw = snapshot._rawSchedule;
    if (Array.isArray(tl.actions) && Array.isArray(raw.actions)) {
      tl.actions.splice(0, tl.actions.length, ...raw.actions);
    }
    if (Array.isArray(tl.sfxEvents) && Array.isArray(raw.sfxEvents)) {
      tl.sfxEvents.splice(0, tl.sfxEvents.length, ...raw.sfxEvents);
    }
    if (Number.isFinite(raw.cursor)) {
      tl.cursor = raw.cursor;
    }
    if (raw.rig) {
      raw.rig.footLock = raw.footLock;
      if (raw.characterFps !== undefined) raw.rig.characterFps = raw.characterFps;
      if (raw.fpsStep !== undefined) raw.rig.fpsStep = raw.fpsStep;
      raw.rig._footLockPinCache?.clear?.();
      if (raw.rig._initialState) {
        raw.rig._initialState.footLock = raw.initialFootLock;
        if (raw.initialCharFps !== undefined) raw.rig._initialState.characterFps = raw.initialCharFps;
        if (raw.initialFpsStep !== undefined) raw.rig._initialState.fpsStep = raw.initialFpsStep;
      }
      if (Array.isArray(raw.appliedIds)) {
        raw.rig._appliedAssetIds = new Set(raw.appliedIds);
      }
    }
    tl.bake();
  } else if (tl && Array.isArray(snapshot.characterActions) && Array.isArray(tl.actions)) {
    for (const saved of snapshot.characterActions) {
      const act = (Number.isInteger(saved.order)
        ? tl.actions.find((a) => a?._order === saved.order)
        : null) ?? tl.actions[saved.index];
      if (!act) continue;
      const prevStart = Number.isFinite(act.start) ? act.start : 0;
      const stepDelta = saved.start - prevStart;
      act.start = saved.start;
      act.end = saved.end;
      act.duration = Math.max(0.05, saved.duration);
      if (Math.abs(stepDelta) > 1e-9 && typeof act._shiftCharacterWindow === 'function') {
        act._shiftCharacterWindow(stepDelta);
      }
    }
    tl.bake();
  }

  // 3. Restore character overrides
  state.characterOverrides.clear();
  if (Array.isArray(snapshot.characterOverrides)) {
    for (const [rigId, ov] of snapshot.characterOverrides) {
      state.characterOverrides.set(nfc(rigId), clonePlainJson(ov));
    }
  }
  const rigs = detectStickCharacterRigs(stage);
  for (const rig of rigs) {
    if (rig?._initialState && typeof rig.resetToInitialState === 'function') {
      rig.resetToInitialState();
    }
    if (typeof rig.clearIkTargets === 'function') {
      rig.clearIkTargets();
    } else {
      rig.ikTargets = { handL: null, handR: null, footL: null, footR: null };
      if (typeof rig.headLookAt === 'function') {
        rig.headLookAt(null);
      } else {
        rig.headLookConfig = null;
        rig._headLookNode = null;
      }
    }
  }
  applyCharacterOverrides();

  syncSceneDurationFromTimeline();
  renderMarkers();
  state.curveEditor?.refreshTweens();
  state.contentEditor?.refresh({ force: true, resetDirty: kind === 'content' });
  renderCurrentFrame();
  state.characterPanel?.refresh({ stage, timeline: tl });
}

async function performUndo() {
  if (!isCanvasWorkspaceMode(state.workspaceMode) && state.workspaceMode !== 'board') {
    return;
  }
  if (state.workspaceMode === 'board') {
    await state.boardCanvas?.undo();
    return;
  }
  if (state.history.isApplying) return;
  const localCanUndo = state.history.undoStack.length > 0;
  const serverCanUndo = Boolean(getServerCollabHistory().canUndo);
  if (!localCanUndo && !serverCanUndo) return;

  if ((state.lastUndoSource === 'server' && serverCanUndo) || (!localCanUndo && serverCanUndo)) {
    state.history.isApplying = true;
    updateUndoRedoUi();
    try {
      await state.collabPanel?.performServerUndo();
    } finally {
      state.history.isApplying = false;
      updateUndoRedoUi();
    }
    return;
  }

  const entry = state.history.undoStack[state.history.undoStack.length - 1];
  const serverHist = getServerCollabHistory();
  const topServer = serverHist.entries?.[serverHist.cursor - 1];
  if (entry?.serverSynced && entry.historyEntryId && topServer?.id === entry.historyEntryId && state.collabPanel) {
    state.history.isApplying = true;
    updateUndoRedoUi();
    try {
      const ok = await state.collabPanel.performServerUndo({ skipLocalReconcile: true });
      if (ok) {
        state.history.undoStack.pop();
        state.history.redoStack.push(entry);
        state.lastUndoSource = 'local';
      }
    } finally {
      state.history.isApplying = false;
      updateUndoRedoUi();
    }
    return;
  }

  state.history.isApplying = true;
  updateUndoRedoUi();
  try {
    await applyEditSnapshot(entry.before, entry.kind);
    state.history.undoStack.pop();
    state.history.redoStack.push(entry);
    setStatusKey('status.undoDone', { label: entry.label });
  } catch (err) {
    setStatusKey('status.undoFailed', { error: err?.message || 'error' }, true);
    throw err;
  } finally {
    state.history.isApplying = false;
    updateUndoRedoUi();
  }
}

async function performRedo() {
  if (!isCanvasWorkspaceMode(state.workspaceMode) && state.workspaceMode !== 'board') {
    return;
  }
  if (state.workspaceMode === 'board') {
    await state.boardCanvas?.redo();
    return;
  }
  if (state.history.isApplying) return;
  const localUndoLen = state.history.undoStack.length;
  const localCanRedo = state.history.redoStack.length > 0;
  const serverHist = getServerCollabHistory();
  const serverCanRedo = Boolean(serverHist.canRedo);
  const allowServerRedo = serverCanRedo && (state.lastUndoSource === 'server' || (localUndoLen === 0 && !localCanRedo));
  if (!localCanRedo && !allowServerRedo) return;

  if (allowServerRedo && (state.lastUndoSource === 'server' || !localCanRedo)) {
    state.history.isApplying = true;
    updateUndoRedoUi();
    try {
      await state.collabPanel?.performServerRedo();
    } finally {
      state.history.isApplying = false;
      updateUndoRedoUi();
    }
    return;
  }

  const entry = state.history.redoStack[state.history.redoStack.length - 1];
  const nextServer = serverHist.entries?.[serverHist.cursor];
  if (entry?.serverSynced && entry.historyEntryId && nextServer?.id === entry.historyEntryId && state.collabPanel) {
    state.history.isApplying = true;
    updateUndoRedoUi();
    try {
      const ok = await state.collabPanel.performServerRedo({ skipLocalReconcile: true });
      if (ok) {
        state.history.redoStack.pop();
        state.history.undoStack.push(entry);
        state.lastUndoSource = 'local';
      }
    } finally {
      state.history.isApplying = false;
      updateUndoRedoUi();
    }
    return;
  }

  state.history.isApplying = true;
  updateUndoRedoUi();
  try {
    await applyEditSnapshot(entry.after, entry.kind);
    state.history.redoStack.pop();
    state.history.undoStack.push(entry);
    setStatusKey('status.redoDone', { label: entry.label });
  } catch (err) {
    setStatusKey('status.redoFailed', { error: err?.message || 'error' }, true);
    throw err;
  } finally {
    state.history.isApplying = false;
    updateUndoRedoUi();
  }
}

async function hydrateRenderStatus() {
  try {
    const res = await fetch('/api/render/status', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    state.renderBusy = Boolean(data?.busy);
    state.activeRenderJobId = state.renderBusy ? (data?.job?.id ?? null) : null;
    updateRenderControlsUi();
    state.projectHub?.updateRenderJob(data?.job ?? null, state.renderBusy);
  } catch {
    // ignore transient startup status check errors
  }
}

function updateRenderControlsUi() {
  if (dom.renderThumbBtn) dom.renderThumbBtn.disabled = state.renderBusy;
  if (dom.renderMp4Btn) dom.renderMp4Btn.disabled = state.renderBusy;
  if (dom.renderCancelBtn) dom.renderCancelBtn.hidden = !state.renderBusy;
}

async function refreshSceneList() {
  if (!dom.sceneSwitcher) return;
  try {
    const res = await fetch('/api/scenes', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const scenes = Array.isArray(data.scenes) ? data.scenes : [];
    state.sceneList = scenes;
    const activeRel = nfc(data.activeSceneRelPath || state.sceneMeta?.relPath || '');
    dom.sceneSwitcher.textContent = '';
    let hasActiveOption = false;
    for (const sc of scenes) {
      const opt = document.createElement('option');
      opt.value = nfc(sc.relPath);
      opt.textContent = nfc(sc.name || sc.relPath);
      const isActive = activeRel ? sc.relPath === activeRel : Boolean(sc.active);
      if (isActive) {
        opt.selected = true;
        hasActiveOption = true;
      }
      dom.sceneSwitcher.appendChild(opt);
    }
    if (!hasActiveOption && activeRel) {
      const opt = document.createElement('option');
      opt.value = activeRel;
      opt.textContent = nfc(state.sceneMeta?.id || activeRel);
      opt.selected = true;
      dom.sceneSwitcher.insertBefore(opt, dom.sceneSwitcher.firstChild);
    }
    renderLeftScenes();
  } catch {
    // ignore scene list fetch errors
  }
}

function setStatus(message, isError = false) {
  state.lastStatus = { key: null, vars: null, raw: nfc(message), isError: Boolean(isError) };
  if (!dom.statusBanner) return;
  dom.statusBanner.textContent = state.lastStatus.raw;
  dom.statusBanner.classList.toggle('fm-status-error', state.lastStatus.isError);
}

function setStatusKey(key, vars = {}, isError = false) {
  state.lastStatus = { key, vars, raw: null, isError: Boolean(isError) };
  if (!dom.statusBanner) return;
  dom.statusBanner.textContent = t(key, vars);
  dom.statusBanner.classList.toggle('fm-status-error', state.lastStatus.isError);
}

function getTimelineHeightBounds() {
  const narrow = window.innerWidth <= 960;
  const minH = narrow ? 92 : 120;
  const overhead = narrow ? 410 : 300;
  const maxH = Math.max(minH, Math.min(420, window.innerHeight - overhead));
  return { minH, maxH };
}

function updateStageScale() {
  if (dom.timelineBar) {
    const { minH, maxH } = getTimelineHeightBounds();
    if (dom.timelineResizer) {
      dom.timelineResizer.setAttribute('aria-valuemin', String(minH));
      dom.timelineResizer.setAttribute('aria-valuemax', String(maxH));
    }
    if (dom.timelineBar.style.height) {
      const parsedH = parseInt(dom.timelineBar.style.height, 10);
      if (Number.isFinite(parsedH) && (parsedH > maxH || parsedH < minH)) {
        const clampedH = clampInt(parsedH, minH, maxH);
        dom.timelineBar.style.height = `${clampedH}px`;
        dom.timelineResizer?.setAttribute('aria-valuenow', String(clampedH));
      } else if (Number.isFinite(parsedH)) {
        dom.timelineResizer?.setAttribute('aria-valuenow', String(parsedH));
      }
    } else if (dom.timelineResizer) {
      const actualH = Math.round(dom.timelineBar.getBoundingClientRect().height);
      if (actualH > 0) {
        dom.timelineResizer.setAttribute('aria-valuenow', String(clampInt(actualH, minH, maxH)));
      }
    }
  }
  const rect = dom.stageViewport.getBoundingClientRect();
  let zoomBarReserveW = 0;
  let zoomBarReserveH = 0;
  const zoomBar = document.getElementById('w12-viewport-zoom-bar');
  if (zoomBar && zoomBar.offsetParent !== null) {
    const zbPos = getComputedStyle(zoomBar).position;
    if (zbPos !== 'absolute' && zbPos !== 'fixed') {
      const vpDir = getComputedStyle(dom.stageViewport).flexDirection;
      const zbRect = zoomBar.getBoundingClientRect();
      if (vpDir === 'column' || vpDir === 'column-reverse') {
        zoomBarReserveH = zbRect.height + 4;
      } else {
        zoomBarReserveW = zbRect.width + 10;
      }
    }
  }
  const availW = Math.max(16, rect.width - 16 - zoomBarReserveW);
  const availH = Math.max(16, rect.height - 16 - zoomBarReserveH);
  const sceneW = state.width > 0 ? state.width : 1920;
  const sceneH = state.height > 0 ? state.height : 1080;

  const scale = Math.min(availW / sceneW, availH / sceneH);
  const dispW = Math.max(1, Math.floor(sceneW * scale));
  const dispH = Math.max(1, Math.floor(sceneH * scale));
  const exactScale = dispW / sceneW;

  dom.stageScaleBox.style.width = `${dispW}px`;
  dom.stageScaleBox.style.height = `${dispH}px`;
  dom.mathLayer.style.width = `${sceneW}px`;
  dom.mathLayer.style.height = `${sceneH}px`;
  dom.mathLayer.style.transform = `scale(${exactScale})`;
}

function invalidateTreeBounds(node, visited = new WeakSet()) {
  if (!node || visited.has(node)) return;
  visited.add(node);
  if (typeof node.invalidateBounds === 'function') {
    node.invalidateBounds();
  }
  if (node._planeNodes instanceof Map) {
    for (const pNode of node._planeNodes.values()) {
      invalidateTreeBounds(pNode, visited);
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      invalidateTreeBounds(child, visited);
    }
  }
}

function collectNodes(stage, camera, width, height, t) {
  const rows = [];
  if (!stage) return rows;
  const visited = new WeakSet();

  const computeHostedBounds = (node, hostMat, hostParallax) => {
    if (!hostMat) {
      return typeof node.getScreenBounds === 'function'
        ? node.getScreenBounds(camera, width, height, t)
        : { x: 0, y: 0, width: 0, height: 0 };
    }
    const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
    const camMat = camera
      ? camera.getTransformMatrix(width, height, t, effParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const worldMat = typeof node.getWorldMatrix === 'function'
      ? mulMatrix(hostMat, node.getWorldMatrix())
      : hostMat;
    const screenMat = mulMatrix(camMat, worldMat);
    const lb = typeof node.getLocalBounds === 'function'
      ? node.getLocalBounds(t, stage)
      : { x: 0, y: 0, width: 0, height: 0 };
    const lx = lb?.x ?? 0;
    const ly = lb?.y ?? 0;
    const lw = lb?.width ?? 0;
    const lh = lb?.height ?? 0;
    const p1 = transformPoint(screenMat, lx, ly);
    const p2 = transformPoint(screenMat, lx + lw, ly);
    const p3 = transformPoint(screenMat, lx + lw, ly + lh);
    const p4 = transformPoint(screenMat, lx, ly + lh);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
    return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
  };

  const visit = (node, layer, hostMat = null, hostParallax = null, alwaysRedrawParentId = null) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const typeName = nfc(node.constructor?.name || node.type || 'Node');
    const isAr = typeName === 'AlwaysRedraw'
      || (typeof node.rebuild === 'function' && (typeof node._builderFn === 'function' || typeof node.builderFn === 'function'));
    const isVp3d = typeName === 'Viewport3D'
      || (node.camera3d && typeof node.camera3d === 'object' && typeof node.camera3d.project === 'function');
    if (node.id !== 'stage_root' && node.id !== 'stage_hud') {
      let bounds = { x: 0, y: 0, width: 0, height: 0 };
      try {
        bounds = computeHostedBounds(node, hostMat, hostParallax);
      } catch {
        bounds = { x: 0, y: 0, width: 0, height: 0 };
      }
      rows.push({
        id: nfc(node.id || 'node'),
        type: typeName,
        layer,
        opacity: Number.isFinite(node.opacity) ? node.opacity : 1,
        visible: node.visible !== false,
        isAlwaysRedraw: isAr,
        childCount: Array.isArray(node.children) ? node.children.length : 0,
        hasKeyFn: isAr && (typeof node._keyFn === 'function' || typeof node.keyFn === 'function'),
        alwaysRedrawParentId,
        isViewport3D: isVp3d,
        bounds: {
          x: Number.isFinite(bounds?.x) ? bounds.x : 0,
          y: Number.isFinite(bounds?.y) ? bounds.y : 0,
          width: Number.isFinite(bounds?.width) ? bounds.width : 0,
          height: Number.isFinite(bounds?.height) ? bounds.height : 0,
        },
      });
    }
    const nextArParentId = alwaysRedrawParentId ?? (isAr ? nfc(node.id || 'always_redraw') : null);
    if (node._planeNodes instanceof Map) {
      const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
      const mpmMat = typeof node.getWorldMatrix === 'function'
        ? node.getWorldMatrix()
        : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
      const baseHostMat = hostMat ? mulMatrix(hostMat, mpmMat) : mpmMat;
      const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
      for (const [pId, pNode] of node._planeNodes.entries()) {
        const planeSpec = planeMap?.get(pId);
        let dx = 0;
        let dy = 0;
        if (planeSpec && typeof node._computePlaneParallaxOffset === 'function') {
          const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
          dx = Number.isFinite(off?.dx) ? off.dx : 0;
          dy = Number.isFinite(off?.dy) ? off.dy : 0;
        }
        const px = (Number.isFinite(planeSpec?.x) ? planeSpec.x : 0) + dx;
        const py = (Number.isFinite(planeSpec?.y) ? planeSpec.y : 0) + dy;
        const nextHostMat = mulMatrix(baseHostMat, [1, 0, 0, 1, px, py]);
        visit(pNode, layer, nextHostMat, effParallax, nextArParentId);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, layer, hostMat, hostParallax, nextArParentId);
      }
    }
  };

  visit(stage.root, 'world');
  visit(stage.hud, 'hud');
  return rows;
}

function renderInspector() {
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  const frame = clampInt(state.currentFrame, 0, maxFrame);
  const fps = state.fps > 0 ? state.fps : 60;
  const t = frame / fps;

  dom.scrubber.min = '0';
  dom.scrubber.max = String(maxFrame);
  dom.scrubber.value = String(frame);
  dom.scrubberCounter.textContent = `${frame} / ${maxFrame}`;
  dom.frameReadout.textContent = `Frame ${frame} / ${maxFrame} · ${safeNum(t, 2)}s`;

  if (!state.compCtx) {
    dom.boundsInspector.textContent = '';
    return;
  }

  const nodes = collectNodes(
    state.compCtx.stage,
    state.compCtx.stage?.camera ?? state.compCtx.camera,
    state.width,
    state.height,
    t,
  );

  const selectedNodeId = state.gizmo?.selected?.kind === 'node' ? nfc(state.gizmo.selected.id) : null;
  const formatBoundMeta = (item) => {
    const b = item.bounds;
    const base = `op:${safeNum(item.opacity, 2)} [${safeNum(b.x, 0)},${safeNum(b.y, 0)} ${safeNum(b.width, 0)}×${safeNum(b.height, 0)}]`;
    if (item.isAlwaysRedraw) {
      return `children:${item.childCount} · ${item.hasKeyFn ? 'key:cached' : 'key:frame'} · ${base}`;
    }
    if (item.alwaysRedrawParentId) {
      return `ephemeral→${item.alwaysRedrawParentId} · ${base}`;
    }
    return base;
  };
  const renderRowTitle = (titleEl, item) => {
    titleEl.textContent = `${item.id} (${item.type})`;
    if (item.isAlwaysRedraw) {
      const badge = document.createElement('span');
      badge.className = 'fm-badge-reactive';
      badge.textContent = 'REACTIVE';
      titleEl.appendChild(badge);
    }
  };

  const existingRows = Array.from(dom.boundsInspector.children);
  const canReuse = existingRows.length === nodes.length
    && existingRows.every((row, idx) => (
      row.dataset.nodeId === nodes[idx].id
      && row.dataset.isReactive === String(Boolean(nodes[idx].isAlwaysRedraw))
      && (row.dataset.arParent || '') === (nodes[idx].alwaysRedrawParentId || '')
    ));

  if (canReuse) {
    for (let i = 0; i < nodes.length; i++) {
      const item = nodes[i];
      const row = existingRows[i];
      row.classList.toggle('is-selected', selectedNodeId === item.id);
      const nextMeta = formatBoundMeta(item);
      if (row.lastChild && row.lastChild.textContent !== nextMeta) {
        row.lastChild.textContent = nextMeta;
      }
    }
  } else {
    dom.boundsInspector.textContent = '';
    const frag = document.createDocumentFragment();
    for (const item of nodes) {
      const row = document.createElement('div');
      row.className = 'fm-bound-row';
      if (item.isAlwaysRedraw) row.classList.add('is-reactive');
      if (item.alwaysRedrawParentId) row.classList.add('is-reactive-child');
      if (selectedNodeId === item.id) row.classList.add('is-selected');
      row.dataset.nodeId = item.id;
      row.dataset.nodeType = item.type;
      row.dataset.isReactive = String(Boolean(item.isAlwaysRedraw));
      if (item.alwaysRedrawParentId) {
        row.dataset.arParent = item.alwaysRedrawParentId;
      }
      row.addEventListener('click', () => {
        state.gizmo?.selectNode(item.id);
      });

      const title = document.createElement('div');
      title.className = 'fm-bound-id';
      renderRowTitle(title, item);

      const meta = document.createElement('div');
      meta.className = 'fm-bound-meta';
      meta.textContent = formatBoundMeta(item);

      row.appendChild(title);
      row.appendChild(meta);
      frag.appendChild(row);
    }
    dom.boundsInspector.appendChild(frag);
  }
  state.lastOutlinerNodes = nodes;
  renderLeftOutliner();
  state.dopeSheet?.updatePlayhead(frame, state.durationInFrames);
  updateMarkerActiveStates(t);
  renderTrackerPanel();
}

function updateMarkerActiveStates(t) {
  const buttons = document.querySelectorAll('[data-marker-start]');
  for (const btn of buttons) {
    const start = Number(btn.dataset.markerStart);
    const end = Number(btn.dataset.markerEnd);
    const active = Number.isFinite(start) && Number.isFinite(end)
      ? t >= start && t <= end
      : false;
    btn.classList.toggle('is-active', active);
  }
}

function renderMarkers() {
  dom.markersList.textContent = '';
  dom.timelineMarkers.textContent = '';

  const tl = state.compCtx?.timeline;
  const chapters = Array.isArray(tl?.chapters) && tl.chapters.length > 0
    ? tl.chapters
    : (state.sceneMeta?.chapters ?? []);
  const beats = tl?.beats instanceof Map && tl.beats.size > 0
    ? Array.from(tl.beats.values())
    : (state.sceneMeta?.beats ?? []);
  const markers = tl && typeof tl.listMarkers === 'function'
    ? tl.listMarkers()
    : (state.sceneMeta?.markers ?? []);

  const fps = state.fps > 0 ? state.fps : 60;
  const maxFrame = Math.max(0, state.durationInFrames - 1);

  const listFrag = document.createDocumentFragment();
  const chipFrag = document.createDocumentFragment();

  for (const m of markers) {
    const name = nfc(m?.name ?? '');
    const time = Number.isFinite(m?.time) ? m.time : 0;
    if (!name) continue;
    const targetFrame = clampInt(Math.round(time * fps), 0, maxFrame);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fm-marker-item';
    btn.dataset.markerName = name;
    btn.dataset.markerStart = String(time);
    btn.dataset.markerEnd = String(time);
    btn.addEventListener('click', () => {
      pausePlayback();
      seekToFrame(targetFrame);
    });

    const tSpan = document.createElement('span');
    tSpan.className = 'fm-marker-title';
    tSpan.textContent = name;
    const sSpan = document.createElement('span');
    sSpan.className = 'fm-marker-sub';
    sSpan.textContent = `marker · ${safeNum(time, 2)}s · f${targetFrame}`;
    btn.appendChild(tSpan);
    btn.appendChild(sSpan);
    listFrag.appendChild(btn);
  }

  for (const ch of chapters) {
    const title = nfc(ch?.title ?? '');
    const time = Number.isFinite(ch?.time) ? ch.time : 0;
    if (!title) continue;
    const targetFrame = clampInt(Math.round(time * fps), 0, maxFrame);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fm-marker-item';
    btn.dataset.chapter = title;
    btn.dataset.markerStart = String(time);
    btn.dataset.markerEnd = String(time);
    btn.addEventListener('click', () => {
      pausePlayback();
      seekToFrame(targetFrame);
    });

    const tSpan = document.createElement('span');
    tSpan.className = 'fm-marker-title';
    tSpan.textContent = title;
    const sSpan = document.createElement('span');
    sSpan.className = 'fm-marker-sub';
    sSpan.textContent = `${safeNum(time, 2)}s · f${targetFrame}`;
    btn.appendChild(tSpan);
    btn.appendChild(sSpan);
    listFrag.appendChild(btn);

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'fm-chip chapter-marker';
    chip.dataset.chapter = title;
    chip.textContent = title;
    chip.addEventListener('click', () => {
      pausePlayback();
      seekToFrame(targetFrame);
    });
    chipFrag.appendChild(chip);
  }

  for (const beat of beats) {
    const beatId = nfc(beat?.id ?? '');
    const start = Number.isFinite(beat?.start) ? beat.start : 0;
    const end = Number.isFinite(beat?.end) ? beat.end : start;
    const text = nfc(beat?.text ?? '');
    if (!beatId) continue;
    const targetFrame = clampInt(Math.round(start * fps), 0, maxFrame);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fm-marker-item beat-marker';
    btn.dataset.beatId = beatId;
    btn.dataset.markerStart = String(start);
    btn.dataset.markerEnd = String(end);
    btn.addEventListener('click', () => {
      pausePlayback();
      seekToFrame(targetFrame);
    });

    const tSpan = document.createElement('span');
    tSpan.className = 'fm-marker-title';
    tSpan.textContent = beatId;
    const sSpan = document.createElement('span');
    sSpan.className = 'fm-marker-sub';
    sSpan.textContent = `${safeNum(start, 2)}s–${safeNum(end, 2)}s ${text}`.trim();
    btn.appendChild(tSpan);
    btn.appendChild(sSpan);
    listFrag.appendChild(btn);

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'fm-chip beat-marker';
    chip.dataset.beatId = beatId;
    chip.dataset.markerStart = String(start);
    chip.dataset.markerEnd = String(end);
    chip.textContent = beatId;
    chip.addEventListener('click', () => {
      pausePlayback();
      seekToFrame(targetFrame);
    });
    chipFrag.appendChild(chip);
  }

  dom.markersList.appendChild(listFrag);
  dom.timelineMarkers.appendChild(chipFrag);
  renderTimelineRulerTicks();
  state.waveform?.setMarkers({ markers, beats, chapters });
  const tweens = tl && typeof tl.exportTimings === 'function'
    ? tl.exportTimings().tweens
    : (state.sceneMeta?.tweens ?? []);
  const characterActions = extractCharacterActions(state.compCtx?.stage, tl);
  state.dopeSheet?.setData({
    tweens,
    beats,
    markers,
    waypoints: state.spatialWorld?.waypoints ?? [],
    characterActions,
  });
  state.timelineEditor?.refresh();
}

function isStickCharacterRigNode(node) {
  if (!node || typeof node !== 'object') return false;
  return (
    node.type === 'StickCharacterRig'
    || node.constructor?.name === 'StickCharacterRig'
    || typeof node.setIkTarget === 'function'
  );
}

function extractCharacterActions(stage, timeline) {
  const rigs = detectStickCharacterRigs(stage);
  if (!timeline || !Array.isArray(timeline.actions) || rigs.length === 0) {
    return [];
  }
  const rigSet = new Set(rigs);
  const lib = state.characterPanel?.library ?? null;
  const out = [];

  for (let i = 0; i < timeline.actions.length; i++) {
    const act = timeline.actions[i];
    if (!act) continue;
    let rig = isStickCharacterRigNode(act.target) ? act.target : null;
    if (!rig && Array.isArray(act.meta?.targets)) {
      rig = act.meta.targets.find((t) => rigSet.has(t) || isStickCharacterRigNode(t)) ?? null;
    }
    if (!rig) continue;

    const start = Number.isFinite(act.start) ? act.start : 0;
    const end = Number.isFinite(act.end) ? Math.max(start + 0.05, act.end) : (start + Math.max(0.05, act.duration || 0.5));
    const label = nfc(act.label || `action_${i}`);

    const footLock = { left: [], right: [] };
    if (rig.footLock && typeof rig.footLock === 'object') {
      for (const side of ['left', 'right']) {
        const wins = Array.isArray(rig.footLock[side]) ? rig.footLock[side] : [];
        for (const win of wins) {
          const t0 = Array.isArray(win) ? win[0] : (win?.t0 ?? win?.start);
          const t1 = Array.isArray(win) ? win[1] : (win?.t1 ?? win?.end);
          if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= start - 1e-6 && t0 <= end + 1e-6) {
            footLock[side].push([Math.max(start, t0), Math.min(end, t1)]);
          }
        }
      }
    }

    const expressionBeats = [];
    if (lib && label.startsWith('action_')) {
      const clipId = label.slice('action_'.length);
      const clip = lib.getAction?.(clipId);
      if (clip && Array.isArray(clip.keyframes)) {
        const span = Math.max(0.05, end - start);
        let lastExpr = null;
        for (const kf of clip.keyframes) {
          if (kf.expression && kf.expression !== lastExpr) {
            lastExpr = kf.expression;
            expressionBeats.push({
              time: start + (Number.isFinite(kf.t) ? kf.t : 0) * span,
              expression: nfc(kf.expression),
            });
          }
        }
      }
    }
    if (expressionBeats.length === 0 && typeof rig.expression === 'string') {
      expressionBeats.push({ time: start, expression: nfc(rig.expression) });
    }

    out.push({
      id: `${nfc(rig.id)}::${i}::${label}`,
      actionIndex: i,
      actionOrder: Number.isInteger(act._order) ? act._order : null,
      rigId: nfc(rig.id),
      label,
      start,
      end,
      footLock,
      expressionBeats,
      appliedAssetIds: rig._appliedAssetIds instanceof Set ? Array.from(rig._appliedAssetIds) : [],
    });
  }

  return out;
}

function getOrCreateCharacterOverride(rigId) {
  const key = nfc(rigId);
  let ov = state.characterOverrides.get(key);
  if (!ov) {
    ov = {};
    state.characterOverrides.set(key, ov);
  }
  return ov;
}

function applyCharacterOverrides() {
  if (!state.compCtx?.stage || state.characterOverrides.size === 0) return;
  const rigs = detectStickCharacterRigs(state.compCtx.stage);
  if (rigs.length === 0) return;
  const byId = new Map(rigs.map((r) => [nfc(r.id), r]));

  for (const [rigId, ov] of state.characterOverrides.entries()) {
    const rig = byId.get(rigId);
    if (!rig || !ov) continue;

    if (ov.characterFps != null) {
      if (typeof rig.setCharacterFps === 'function') {
        rig.setCharacterFps(ov.characterFps);
      } else {
        rig.characterFps = ov.characterFps;
        rig.fpsStep = ov.characterFps;
      }
    }
    if (ov.pose && state.characterPanel?.library) {
      try {
        applyPosePreset(rig, ov.pose, {
          library: state.characterPanel.library,
          preserveIk: true,
          applyExpression: ov.expression == null,
        });
      } catch {
        // ignore stale pose id across scene switch
      }
    }
    if (ov.expression != null) {
      if (typeof rig.setExpression === 'function') {
        rig.setExpression(ov.expression, { showExpression: true });
      } else {
        rig.expression = ov.expression;
        rig.showExpression = true;
      }
    }
    if (ov.ikTargets && typeof rig.setIkTarget === 'function') {
      if (rig.footLock && typeof rig.footLock === 'object') {
        const nextLock = {
          left: Array.isArray(rig.footLock.left) ? rig.footLock.left : [],
          right: Array.isArray(rig.footLock.right) ? rig.footLock.right : [],
        };
        let lockMutated = false;
        if (ov.ikTargets.footL) {
          nextLock.left = [];
          lockMutated = true;
        }
        if (ov.ikTargets.footR) {
          nextLock.right = [];
          lockMutated = true;
        }
        if (lockMutated) {
          rig.footLock = nextLock;
        }
      }
      for (const limb of ['handL', 'handR', 'footL', 'footR']) {
        if (Object.hasOwn(ov.ikTargets, limb)) {
          rig.setIkTarget(limb, ov.ikTargets[limb]);
        }
      }
    }
    if (Object.hasOwn(ov, 'headLookAt')) {
      if (typeof rig.setHeadLookAt === 'function') {
        rig.setHeadLookAt(ov.headLookAt);
      } else if (typeof rig.headLookAt === 'function') {
        rig.headLookAt(ov.headLookAt);
      }
    }
  }
}

function syncSceneDurationFromTimeline() {
  const tl = state.compCtx?.timeline;
  if (!tl) return;
  const fps = state.fps > 0 ? state.fps : 60;
  const durSec = Math.max(1 / fps, tl.getDuration());
  const nextFrames = Math.max(1, Math.round(durSec * fps));
  state.durationInFrames = nextFrames;
  const maxFrame = Math.max(0, nextFrames - 1);
  if (state.currentFrame > maxFrame) {
    state.currentFrame = maxFrame;
  }
  dom.sceneMeta.textContent = `${state.width}×${state.height} · ${fps}fps · ${nextFrames}f`;
}

async function refreshWaveformPeaks() {
  try {
    const res = await fetch('/api/audio-peaks?buckets=480&mode=split', { cache: 'no-store' });
    if (!res.ok) return;
    const peaks = await res.json();
    state.waveform?.setPeaks(peaks);
  } catch {
    // ignore transient peak fetch error
  }
}

function renderQaPass(frame) {
  if (!dom.qaOverlay) return;
  if (!state.showQaOverlay || !state.compCtx) {
    dom.qaOverlay.hidden = true;
    renderQaSummary(dom.qaSummary, null, false, { offLabel: t('qa.auditOff') });
    return;
  }
  dom.qaOverlay.hidden = false;
  if (dom.qaOverlay.width !== state.width) dom.qaOverlay.width = state.width;
  if (dom.qaOverlay.height !== state.height) dom.qaOverlay.height = state.height;
  try {
    let auditCanvas = dom.canvas;
    if (state.proxyScale !== 1) {
      if (!state.qaFullCanvas) {
        state.qaFullCanvas = document.createElement('canvas');
      }
      if (state.qaFullCanvas.width !== state.width) state.qaFullCanvas.width = state.width;
      if (state.qaFullCanvas.height !== state.height) state.qaFullCanvas.height = state.height;
      const fullCtx = state.qaFullCanvas.getContext('2d');
      const t = frame / (state.fps > 0 ? state.fps : 60);
      fullCtx.setTransform(1, 0, 0, 1, 0, 0);
      state.compCtx.stage.renderFrame(fullCtx, t, {
        frame,
        showGrid: state.showGrid,
      });
      auditCanvas = state.qaFullCanvas;
    }
    const qaResult = runLiveQaAudit(state.compCtx.stage, auditCanvas, frame);
    drawVisualAuditOverlay(dom.qaOverlay, qaResult);
    renderQaSummary(dom.qaSummary, qaResult, true);
  } catch (err) {
    setStatus(`QA Audit error: ${err?.message || 'error'}`, true);
  }
}

function applyProxyCanvasDimensions() {
  const scale = state.proxyScale > 0 ? state.proxyScale : 1;
  const targetW = Math.max(1, Math.round(state.width * scale));
  const targetH = Math.max(1, Math.round(state.height * scale));
  if (dom.canvas.width !== targetW) dom.canvas.width = targetW;
  if (dom.canvas.height !== targetH) dom.canvas.height = targetH;
}

function isValueTrackerLike(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj instanceof ValueTracker || obj instanceof Signal) {
    return typeof obj.value === 'number' && Number.isFinite(obj.value);
  }
  if (obj.children || typeof obj.render === 'function') return false;
  return (
    typeof obj.value === 'number'
    && Number.isFinite(obj.value)
    && (
      typeof obj.getValue === 'function'
      || typeof obj.setValue === 'function'
      || typeof obj.get === 'function'
      || typeof obj.set === 'function'
    )
  );
}

function readTrackerValue(tracker) {
  if (!tracker) return 0;
  if (typeof tracker.getValue === 'function') {
    const v = tracker.getValue();
    if (Number.isFinite(v)) return v;
  }
  if (typeof tracker.get === 'function') {
    const v = tracker.get();
    if (Number.isFinite(v)) return v;
  }
  return Number.isFinite(tracker.value) ? tracker.value : 0;
}

function writeTrackerValue(tracker, val) {
  if (!tracker || !Number.isFinite(val)) return;
  if (typeof tracker.setValue === 'function') {
    tracker.setValue(val);
  } else if (typeof tracker.set === 'function') {
    tracker.set(val);
  } else {
    tracker.value = val;
  }
}

function computeTrackerRange(tracker, timeline) {
  const vals = [];
  const initVal = Number.isFinite(tracker?._initialValue) ? tracker._initialValue : readTrackerValue(tracker);
  if (Number.isFinite(initVal)) vals.push(initVal);
  if (timeline && Array.isArray(timeline.tweens)) {
    for (const tw of timeline.tweens) {
      if (tw?.target !== tracker) continue;
      if (Number.isFinite(tw.props?.value)) vals.push(tw.props.value);
      if (Number.isFinite(tw.from?.value)) vals.push(tw.from.value);
      if (Number.isFinite(tw._resolvedFrom?.value)) vals.push(tw._resolvedFrom.value);
    }
  }
  const explicitMin = Number.isFinite(tracker?.min) ? tracker.min : (Number.isFinite(tracker?.meta?.min) ? tracker.meta.min : null);
  const explicitMax = Number.isFinite(tracker?.max) ? tracker.max : (Number.isFinite(tracker?.meta?.max) ? tracker.meta.max : null);
  const explicitStep = Number.isFinite(tracker?.step) && tracker.step > 0
    ? tracker.step
    : (Number.isFinite(tracker?.meta?.step) && tracker.meta.step > 0 ? tracker.meta.step : null);

  let minV = vals.length > 0 ? Math.min(...vals) : 0;
  let maxV = vals.length > 0 ? Math.max(...vals) : 1;
  const absMag = Number.isFinite(initVal) ? Math.abs(initVal) : 0;
  if (explicitMin !== null && explicitMax !== null && explicitMax > explicitMin) {
    minV = explicitMin;
    maxV = explicitMax;
  } else if (explicitMin !== null && explicitMax === null) {
    const dataMax = vals.length > 0 ? Math.max(...vals) : explicitMin;
    const baseSpan = Math.max(2, dataMax - explicitMin, absMag * 0.5, Math.abs(explicitMin) * 0.25);
    minV = explicitMin;
    maxV = dataMax > explicitMin
      ? Math.ceil((dataMax + baseSpan * 0.25) * 10) / 10
      : Math.ceil((explicitMin + baseSpan) * 10) / 10;
    if (maxV <= minV) {
      maxV = minV + Math.max(1, Math.abs(minV) * 0.25);
    }
  } else if (explicitMax !== null && explicitMin === null) {
    const dataMin = vals.length > 0 ? Math.min(...vals) : explicitMax;
    const baseSpan = Math.max(2, explicitMax - dataMin, absMag * 0.5, Math.abs(explicitMax) * 0.25);
    maxV = explicitMax;
    if (dataMin < explicitMax) {
      minV = dataMin >= 0 && dataMin <= 1 && explicitMax > 0
        ? 0
        : Math.floor((dataMin - baseSpan * 0.25) * 10) / 10;
    } else {
      minV = Math.floor((explicitMax - baseSpan) * 10) / 10;
    }
    if (minV >= maxV) {
      minV = maxV - Math.max(1, Math.abs(maxV) * 0.25);
    }
  } else if (minV >= 0 && maxV <= 1) {
    minV = 0;
    maxV = 1;
  } else {
    const span = Math.max(2, maxV - minV, absMag * 0.5);
    const pad = span * 0.25;
    minV = Math.floor((minV - pad) * 10) / 10;
    maxV = Math.ceil((maxV + pad) * 10) / 10;
  }
  if (!(maxV > minV)) {
    maxV = minV + 1;
  }
  const span = Math.max(1e-3, maxV - minV);
  const step = explicitStep ?? (span <= 2 ? 0.01 : span <= 20 ? 0.05 : 0.1);
  return { min: minV, max: maxV, step };
}

function discoverValueTrackers(stage, timeline, compCtx, comp) {
  const entries = [];
  const seen = new Set();
  const usedKeys = new Set();

  const register = (rawName, candidate) => {
    if (!isValueTrackerLike(candidate) || seen.has(candidate)) return;
    seen.add(candidate);
    const baseName = nfc(
      rawName
      || candidate.name
      || candidate.id
      || candidate.label
      || `tracker_${entries.length + 1}`,
    );
    let key = baseName;
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${baseName}_${suffix++}`;
    }
    usedKeys.add(key);
    const range = computeTrackerRange(candidate, timeline);
    const initialVal = Number.isFinite(candidate._initialValue)
      ? candidate._initialValue
      : readTrackerValue(candidate);
    entries.push({
      key,
      name: baseName,
      tracker: candidate,
      min: range.min,
      max: range.max,
      step: range.step,
      initialValue: initialVal,
      timelineValue: initialVal,
    });
  };

  const registerCollection = (col, prefix = '') => {
    if (!col) return;
    if (col instanceof Map) {
      for (const [k, v] of col.entries()) {
        register(prefix ? `${prefix}.${k}` : String(k), v);
      }
    } else if (Array.isArray(col)) {
      col.forEach((v, idx) => register(prefix ? `${prefix}_${idx}` : null, v));
    } else if (typeof col === 'object') {
      for (const [k, v] of Object.entries(col)) {
        register(prefix ? `${prefix}.${k}` : k, v);
      }
    }
  };

  if (stage && typeof stage.getTrackers === 'function') {
    registerCollection(stage.getTrackers());
  }
  registerCollection(compCtx?.setupResult?.trackers);
  registerCollection(comp?.scene?.trackers);
  registerCollection(comp?.trackers);
  registerCollection(stage?.meta?.trackers);

  const visitedNodes = new WeakSet();
  const scanNode = (node) => {
    if (!node || visitedNodes.has(node)) return;
    visitedNodes.add(node);
    const nId = nfc(node.id || '');
    if (node.meta?.valueTracker) register(nId ? `${nId}.value` : null, node.meta.valueTracker);
    if (node.meta?.trackers) registerCollection(node.meta.trackers, nId);
    if (node.tracker) register(nId ? `${nId}.tracker` : null, node.tracker);
    if (node.valueTracker) register(nId ? `${nId}.value` : null, node.valueTracker);
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) scanNode(pn);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) scanNode(ch);
    }
  };
  if (stage?.root) scanNode(stage.root);
  if (stage?.hud) scanNode(stage.hud);

  if (timeline?._targets) {
    for (const target of timeline._targets) {
      register(null, target);
    }
  }
  if (Array.isArray(timeline?.tweens)) {
    for (const tw of timeline.tweens) {
      if (tw?.target) register(tw.label ? `${tw.label}` : null, tw.target);
    }
  }

  return entries;
}

const SIDECAR_CAMERA3D_UPDATER_ID = '__fm_sidecar_camera3d';
const SIDECAR_CAMERA3D_SKIP_SET = new Set([SIDECAR_CAMERA3D_UPDATER_ID]);

function runNodeUpdaters(stage, timeline, frame, t, { skipUpdaterIds = null, skipUpdaterForNodes = null, runCompEvaluate = false } = {}) {
  if (!stage) return;

  const allCameras = [];
  const cameraSet = new Set();
  const addCam = (cam) => {
    if (!cam || typeof cam !== 'object' || cameraSet.has(cam)) return;
    cameraSet.add(cam);
    allCameras.push(cam);
    if (cam.isMultiCamera === true && typeof cam.getViewports === 'function') {
      for (const vp of cam.getViewports()) {
        if (vp && vp.camera) addCam(vp.camera);
      }
    }
  };
  if (stage.camera) addCam(stage.camera);
  if (timeline?._cameras) {
    for (const c of timeline._cameras) addCam(c);
  }
  if (timeline?._targets) {
    for (const target of timeline._targets) {
      if (target && typeof target === 'object' && (target.isMultiCamera === true || typeof target.getTransformMatrix === 'function')) {
        addCam(target);
      }
    }
  }

  const updaterEntries = [];
  const updaterVisited = new Set();
  let treeVisitIdx = 0;
  const collectUpdaters = (obj) => {
    if (!obj || typeof obj !== 'object' || updaterVisited.has(obj) || cameraSet.has(obj)) return;
    updaterVisited.add(obj);
    const myTreeIdx = treeVisitIdx++;
    if (!(obj._updatersSuspended || obj._animUpdatersSuspended) && Array.isArray(obj._updaters) && obj._updaters.length > 0) {
      const skipOnThisNode = !skipUpdaterForNodes || skipUpdaterForNodes.has(obj);
      for (const u of obj._updaters) {
        if (skipOnThisNode && skipUpdaterIds && u.id && skipUpdaterIds.has(u.id)) continue;
        updaterEntries.push({
          node: obj,
          ref: u,
          fn: u.fn,
          priority: u.priority,
          regOrder: u.regOrder,
          treeIdx: myTreeIdx,
          localOrder: u.localOrder,
        });
      }
    }
    if (Array.isArray(obj.children)) {
      for (const ch of obj.children) collectUpdaters(ch);
    }
  };
  collectUpdaters(stage.root);
  collectUpdaters(stage.hud);
  if (timeline?._targets) {
    for (const target of timeline._targets) collectUpdaters(target);
  }
  if (updaterEntries.length > 0) {
    updaterEntries.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const ra = a.regOrder ?? Infinity;
      const rb = b.regOrder ?? Infinity;
      if (ra !== rb) return ra - rb;
      if (a.treeIdx !== b.treeIdx) return a.treeIdx - b.treeIdx;
      return a.localOrder - b.localOrder;
    });
    for (const u of updaterEntries) {
      if (u.node._updatersSuspended || u.node._animUpdatersSuspended || !u.node._updaters?.includes(u.ref)) continue;
      const nodeT = (typeof u.node._animWarpedTime === 'number' && Number.isFinite(u.node._animWarpedTime))
        ? u.node._animWarpedTime
        : t;
      const nodeFrame = Math.round(nodeT * (timeline?.fps ?? 60));
      u.fn(u.node, nodeT, nodeFrame, timeline);
    }
  }

  // Re-evaluate AlwaysRedraw and any node with onTimelineEvaluate
  const evalVisited = new Set();
  const notifyEval = (obj) => {
    if (!obj || typeof obj !== 'object' || evalVisited.has(obj)) return;
    evalVisited.add(obj);
    if (typeof obj.onTimelineEvaluate === 'function') {
      const evalT = (typeof obj._animWarpedTime === 'number' && Number.isFinite(obj._animWarpedTime))
        ? obj._animWarpedTime
        : t;
      obj.onTimelineEvaluate(evalT, timeline);
    }
    if (Array.isArray(obj.children)) {
      for (const ch of obj.children) notifyEval(ch);
    }
  };
  notifyEval(stage.root);
  notifyEval(stage.hud);

  // Run reactive Camera updaters AFTER node updaters & onTimelineEvaluate (parity with Timeline)
  const camUpdaterEntries = [];
  for (let camIdx = 0; camIdx < allCameras.length; camIdx++) {
    const cam = allCameras[camIdx];
    if (!cam || cam._updatersSuspended || cam._animUpdatersSuspended) continue;
    if (!Array.isArray(cam._updaters) || cam._updaters.length === 0) continue;
    for (const u of cam._updaters) {
      camUpdaterEntries.push({
        cam,
        ref: u,
        fn: u.fn,
        priority: u.priority ?? 100,
        regOrder: u.regOrder,
        camIdx,
        localOrder: u.localOrder ?? 0,
      });
    }
  }
  if (camUpdaterEntries.length > 0) {
    camUpdaterEntries.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const ra = a.regOrder ?? Infinity;
      const rb = b.regOrder ?? Infinity;
      if (ra !== rb) return ra - rb;
      if (a.camIdx !== b.camIdx) return a.camIdx - b.camIdx;
      return a.localOrder - b.localOrder;
    });
    const camFrame = Math.round(t * (timeline?.fps ?? 60));
    for (const entry of camUpdaterEntries) {
      if (entry.cam._updatersSuspended || entry.cam._animUpdatersSuspended || !entry.cam._updaters?.includes(entry.ref)) continue;
      entry.fn(entry.cam, t, camFrame, timeline);
    }
  }

  if (runCompEvaluate && typeof state.comp?._evaluate === 'function') {
    state.comp._evaluate(frame, state.compCtx);
  }
  invalidateTreeBounds(stage.root);
  invalidateTreeBounds(stage.hud);
}

function applyTrackerOverridesAndReevaluate(frame, t) {
  const stage = state.compCtx?.stage;
  const tl = state.compCtx?.timeline;
  if (!stage) return;

  for (const entry of state.discoveredTrackers) {
    entry.timelineValue = readTrackerValue(entry.tracker);
  }
  if (state.trackerOverrides.size === 0) return;

  let anyApplied = false;
  for (const entry of state.discoveredTrackers) {
    if (state.trackerOverrides.has(entry.key)) {
      const ovVal = state.trackerOverrides.get(entry.key);
      if (Number.isFinite(ovVal)) {
        writeTrackerValue(entry.tracker, ovVal);
        anyApplied = true;
      }
    }
  }
  if (!anyApplied) return;

  runNodeUpdaters(stage, tl, frame, t, { runCompEvaluate: true });
}

function renderTrackerPanel() {
  if (!dom.trackerSection || !dom.trackerPanel) return;
  const list = state.discoveredTrackers || [];
  if (list.length === 0) {
    dom.trackerSection.hidden = true;
    dom.trackerPanel.textContent = '';
    return;
  }
  dom.trackerSection.hidden = false;
  if (dom.trackerResetAllBtn) {
    dom.trackerResetAllBtn.disabled = state.trackerOverrides.size === 0;
  }

  const existing = Array.from(dom.trackerPanel.children);
  const canReuse = existing.length === list.length
    && existing.every((el, idx) => el.dataset.trackerKey === list[idx].key);

  const activeEl = document.activeElement;
  if (canReuse) {
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const card = existing[i];
      const isOv = state.trackerOverrides.has(entry.key);
      const val = isOv ? state.trackerOverrides.get(entry.key) : readTrackerValue(entry.tracker);
      card.classList.toggle('is-overridden', isOv);
      card.dataset.overridden = String(isOv);
      const valSpan = card.querySelector('.fm-tracker-value');
      if (valSpan) {
        valSpan.textContent = safeNum(val, 3);
      }
      const slider = card.querySelector('.fm-tracker-slider');
      if (slider && slider !== activeEl) {
        const nextMin = Math.min(entry.min, val);
        const nextMax = Math.max(entry.max, val);
        slider.min = String(nextMin);
        slider.max = String(nextMax);
        slider.value = String(val);
      }
      const numInp = card.querySelector('.fm-tracker-num');
      if (numInp && numInp !== activeEl) {
        numInp.value = safeNum(val, 3);
      }
      const resetBtn = card.querySelector('.fm-tracker-reset');
      if (resetBtn) resetBtn.disabled = !isOv;
    }
    return;
  }

  dom.trackerPanel.textContent = '';
  const frag = document.createDocumentFragment();
  for (const entry of list) {
    const isOv = state.trackerOverrides.has(entry.key);
    const val = isOv ? state.trackerOverrides.get(entry.key) : readTrackerValue(entry.tracker);

    const card = document.createElement('div');
    card.className = 'fm-tracker-card';
    if (isOv) card.classList.add('is-overridden');
    card.dataset.trackerKey = entry.key;
    card.dataset.trackerName = entry.name;
    card.dataset.overridden = String(isOv);

    const header = document.createElement('div');
    header.className = 'fm-tracker-header';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'fm-tracker-name';
    nameSpan.textContent = entry.name;
    const valSpan = document.createElement('span');
    valSpan.className = 'fm-tracker-value';
    valSpan.textContent = safeNum(val, 3);
    header.appendChild(nameSpan);
    header.appendChild(valSpan);

    const controls = document.createElement('div');
    controls.className = 'fm-tracker-controls';

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'fm-tracker-slider';
    slider.min = String(Math.min(entry.min, val));
    slider.max = String(Math.max(entry.max, val));
    slider.step = String(entry.step);
    slider.value = String(val);
    slider.setAttribute('aria-label', `${entry.name} slider`);

    const numInp = document.createElement('input');
    numInp.type = 'number';
    numInp.className = 'fm-tracker-num';
    numInp.step = String(entry.step);
    numInp.value = safeNum(val, 3);
    numInp.setAttribute('aria-label', `${entry.name} value`);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'fm-btn fm-btn-sm fm-tracker-reset';
    resetBtn.textContent = 'Reset';
    resetBtn.disabled = !isOv;

    const applyLiveVal = (raw) => {
      if (typeof raw === 'string' && raw.trim() === '') return;
      const n = Number(raw);
      if (!Number.isFinite(n)) return;
      state.trackerOverrides.set(entry.key, n);
      renderCurrentFrame();
    };

    slider.addEventListener('input', () => applyLiveVal(slider.value));
    numInp.addEventListener('input', () => applyLiveVal(numInp.value));
    numInp.addEventListener('change', () => applyLiveVal(numInp.value));
    resetBtn.addEventListener('click', () => {
      state.trackerOverrides.delete(entry.key);
      renderCurrentFrame();
      setStatus(`Restored tracker '${entry.name}' to timeline`);
    });

    controls.appendChild(slider);
    controls.appendChild(numInp);
    controls.appendChild(resetBtn);

    card.appendChild(header);
    card.appendChild(controls);
    frag.appendChild(card);
  }
  dom.trackerPanel.appendChild(frag);
}

function applyCamera3dOverrides(stage, frame, t) {
  if (!stage) return;
  const sidecarNodes = state.layoutSidecar?.nodes && typeof state.layoutSidecar.nodes === 'object'
    ? state.layoutSidecar.nodes
    : {};
  const hasPreview = state.previewCamera3dOverrides.size > 0;
  const hasSidecar = Object.values(sidecarNodes).some((p) => p && typeof p.camera3d === 'object');
  if (!hasPreview && !hasSidecar) return;

  let anyChanged = false;
  const previewNodes = new Set();
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    if (node.camera3d && typeof node.camera3d === 'object') {
      const keys = [nfc(node.id), nfc(node.meta?.fremion?.nodeId)].filter(Boolean);
      let camPatch = null;
      for (const k of keys) {
        if (state.previewCamera3dOverrides.has(k)) {
          camPatch = state.previewCamera3dOverrides.get(k);
          previewNodes.add(node);
          break;
        }
      }
      if (!camPatch) {
        for (const k of keys) {
          if (Object.hasOwn(sidecarNodes, k) && sidecarNodes[k]?.camera3d && typeof sidecarNodes[k].camera3d === 'object') {
            camPatch = sidecarNodes[k].camera3d;
            break;
          }
        }
      }
      if (camPatch && typeof camPatch === 'object') {
        const nearClip = Number.isFinite(node.camera3d.nearClip) ? node.camera3d.nearClip : 0.25;
        for (const prop of ['phi', 'theta', 'gamma', 'zoom', 'distance']) {
          if (Number.isFinite(camPatch[prop])) {
            if (prop === 'zoom' && camPatch[prop] <= 0) continue;
            if (prop === 'distance' && camPatch[prop] <= nearClip) continue;
            if (!Object.is(node.camera3d[prop], camPatch[prop])) {
              node.camera3d[prop] = camPatch[prop];
              anyChanged = true;
            }
          }
        }
      }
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

  if (anyChanged || hasPreview) {
    runNodeUpdaters(stage, state.compCtx?.timeline ?? null, frame, t, {
      skipUpdaterIds: SIDECAR_CAMERA3D_SKIP_SET,
      skipUpdaterForNodes: previewNodes.size > 0 ? previewNodes : null,
    });
  }
}

function renderCurrentFrame() {
  if (!state.comp || !state.compCtx) return;
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  const frame = clampInt(state.currentFrame, 0, maxFrame);
  state.currentFrame = frame;

  const fps = state.fps > 0 ? state.fps : 60;
  const t = frame / fps;

  // Restore every discovered ValueTracker to its baseline before timeline evaluation
  // so non-tweened trackers cleanly revert on Reset instead of staying stuck at overridden values.
  for (const entry of state.discoveredTrackers) {
    if (Number.isFinite(entry.initialValue)) {
      writeTrackerValue(entry.tracker, entry.initialValue);
    }
  }

  state.motionPanel?.restoreIfInactive?.();
  state.cameraPanel?.restoreIfInactive?.();
  state.comp.evaluate(frame, state.compCtx);
  applyTrackerOverridesAndReevaluate(frame, t);
  applyCamera3dOverrides(state.compCtx.stage, frame, t);
  state.motionPanel?.applyAtFrame?.(frame);
  const rawGraphDoc = state.vfxGraphPanel?.getGraphDoc?.() ?? null;
  const rawCompDoc = state.vfxGraphPanel?.getCompositorDoc?.() ?? null;
  const hadGraphState = Boolean(state.compCtx.stage._graphState);
  const hadCompState = Boolean(state.compCtx.stage._compositorState);
  const activeGraphDoc = rawGraphDoc && (rawGraphDoc.enabled || hadGraphState) ? rawGraphDoc : null;
  const activeCompDoc = rawCompDoc && (rawCompDoc.enabled || hadCompState) ? rawCompDoc : null;
  if (activeGraphDoc) {
    evaluateSidecarsAtFrame(state.compCtx.stage, state.compCtx.timeline, {
      graph: activeGraphDoc,
    }, frame, {
      sceneFps: fps,
      comp: state.comp,
      compCtx: state.compCtx,
      applyGraph: applyGraphSidecar,
      validate: false,
    });
    if (!rawGraphDoc.enabled && hadGraphState) {
      delete state.compCtx.stage._graphState;
    }
  }
  state.cameraPanel?.applyAtFrame?.(frame, state.comp, state.compCtx, {
    afterRestore: () => {
      applyTrackerOverridesAndReevaluate(frame, t);
      applyCamera3dOverrides(state.compCtx.stage, frame, t);
      state.motionPanel?.applyAtFrame?.(frame);
      if (rawGraphDoc?.enabled) {
        evaluateSidecarsAtFrame(state.compCtx.stage, state.compCtx.timeline, {
          graph: rawGraphDoc,
        }, frame, {
          sceneFps: fps,
          comp: state.comp,
          compCtx: state.compCtx,
          applyGraph: applyGraphSidecar,
          validate: false,
        });
      }
    },
  });
  if (activeCompDoc) {
    evaluateSidecarsAtFrame(state.compCtx.stage, state.compCtx.timeline, {
      compositor: activeCompDoc,
    }, frame, {
      sceneFps: fps,
      comp: state.comp,
      compCtx: state.compCtx,
      applyCompositor: applyCompositorSidecar,
      validate: false,
    });
    if (!rawCompDoc.enabled && hadCompState) {
      delete state.compCtx.stage._compositorState;
    }
  }
  applyCharacterOverrides();
  applyProxyCanvasDimensions();
  canvasCtx.save();
  canvasCtx.setTransform(state.proxyScale, 0, 0, state.proxyScale, 0, 0);
  state.compCtx.stage.renderFrame(canvasCtx, t, {
    frame,
    showGrid: state.showGrid,
  });
  canvasCtx.restore();

  renderInspector();
  applyCharacterOverrides();
  state.waveform?.draw();
  state.gizmo?.render();
  state.cameraPanel?.renderOverlay?.();
  state.motionPanel?.renderOverlay?.();
  state.minimap?.draw();
  state.collabPanel?.renderCanvasPins();
  renderQaPass(frame);
  if (state.workspaceMode === 'preview') {
    state.previewTheater?.syncFromStage?.();
  }
}

function seekToFrame(targetFrame, { emitPresence = true } = {}) {
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  const clamped = clampInt(targetFrame, 0, maxFrame);
  state.currentFrame = clamped;
  renderCurrentFrame();
  state.collabPanel?.onFrameChanged(clamped, { emitPresence, renderPins: false });

  if (state.player && !state.isPlaying && state.audioPreparedVersion === state.sceneVersion) {
    state.player.seek(clamped, { unit: 'frame', fps: state.fps, audition: false }).catch(() => {});
  }
}

function ensurePlayerInGesture() {
  if (!state.player) {
    state.player = new WebAudioPlayer({
      fps: state.fps,
      muted: state.muted,
    });
  }
  state.player.fps = state.fps;
  state.player.init();
  state.player.setMuted(state.muted);
  if (state.player.ctx && state.player.ctx.state === 'suspended' && typeof state.player.ctx.resume === 'function') {
    state.player.ctx.resume().catch(() => {});
  }
  return state.player;
}

function updateMasteringReadout() {
  if (!dom.masteringReadout) return;
  if (!state.player) {
    dom.masteringReadout.textContent = '-14.0 LUFS / -1.0 dBTP';
    dom.masteringReadout.dataset.masteringActive = 'false';
    return;
  }
  const ms = state.player.getMasteringState();
  const meas = Number.isFinite(ms.measuredLufs) ? `${safeNum(ms.measuredLufs, 1)}` : 'silent';
  const gain = safeNum(ms.makeupGainDb, 1);
  const tLufs = Number.isFinite(ms.targetLufs) ? ms.targetLufs.toFixed(1) : '-14.0';
  const tpDb = Number.isFinite(ms.truePeakDb) ? ms.truePeakDb.toFixed(1) : '-1.0';
  dom.masteringReadout.textContent = `${tLufs} LUFS / ${tpDb} dBTP`;
  dom.masteringReadout.dataset.masteringActive = String(Boolean(ms.enabled));
  dom.masteringReadout.dataset.measuredLufs = meas;
  dom.masteringReadout.dataset.makeupGainDb = gain;
  dom.masteringReadout.dataset.limiterActive = String(Boolean(ms.limiterActive));
  dom.masteringReadout.title = `Input: ${meas} LUFS · Makeup: ${Number(gain) >= 0 ? '+' : ''}${gain} dB · Limiter: ${ms.limiterActive ? 'on' : 'off'}`;
}

function ensureAudioGraphPrepared() {
  if (!state.compCtx || !state.player) return Promise.resolve(false);
  const targetVersion = state.sceneVersion;
  if (state.audioPreparedVersion === targetVersion) {
    return Promise.resolve(true);
  }
  if (state.audioPreparingVersion === targetVersion && state.audioPreparePromise) {
    return state.audioPreparePromise;
  }

  const timeline = state.compCtx.timeline;
  const player = state.player;
  state.audioPreparingVersion = targetVersion;

  const p = state.audioPrepareChain
    .catch(() => {})
    .then(async () => {
      if (state.sceneVersion !== targetVersion || state.player !== player) {
        return false;
      }
      await player.prepareGraph(timeline);
      if (state.sceneVersion === targetVersion && state.audioPreparePromise === p && state.player === player) {
        state.audioPreparedVersion = targetVersion;
        state.audioPreparingVersion = 0;
        updateMasteringReadout();
        return true;
      }
      return false;
    })
    .catch(() => {
      if (state.sceneVersion === targetVersion && state.audioPreparePromise === p) {
        state.audioPreparedVersion = 0;
        state.audioPreparingVersion = 0;
        state.audioPreparePromise = null;
      }
      return false;
    });

  state.audioPreparePromise = p;
  state.audioPrepareChain = p;
  return p;
}

function updatePlayButtonUi() {
  dom.playBtn.textContent = state.isPlaying ? t('transport.pause') : t('transport.play');
  dom.playBtn.setAttribute('aria-pressed', String(state.isPlaying));
}

function updateAudioButtonUi() {
  dom.audioBtn.textContent = state.muted ? t('transport.audioMuted') : t('transport.audioOn');
  dom.audioBtn.setAttribute('aria-pressed', String(state.muted));
}

function updateLoopButtonUi() {
  if (!dom.loopBtn) return;
  dom.loopBtn.setAttribute('aria-pressed', String(state.loopPlayback));
}

function stepFrame(delta) {
  if (state.isPlaying) {
    pausePlayback();
  }
  seekToFrame(state.currentFrame + delta);
}

function renderTimelineRulerTicks() {
  if (!dom.timelineRulerTicks) return;
  dom.timelineRulerTicks.textContent = '';
  const fps = state.fps > 0 ? state.fps : 60;
  const durSec = Math.max(1 / fps, state.durationInFrames / fps);
  const tiers = [1, 2, 5, 10, 15, 30, 60, 120, 300];
  let stepSec = tiers[tiers.length - 1];
  for (const tier of tiers) {
    if (Math.floor(durSec / tier) + 1 <= 16) {
      stepSec = tier;
      break;
    }
  }
  const frag = document.createDocumentFragment();
  for (let s = 0; s <= durSec + 1e-6; s += stepSec) {
    const pct = Math.min(98, (s / durSec) * 100);
    const tick = document.createElement('span');
    tick.className = 'fm-ruler-tick';
    tick.style.left = `${pct}%`;
    tick.textContent = `${s}s`;
    frag.appendChild(tick);
  }
  dom.timelineRulerTicks.appendChild(frag);
}

function renderLeftScenes() {
  if (state.projectHub) {
    const activeRel = nfc(dom.sceneSwitcher?.value || state.sceneMeta?.relPath || '');
    state.projectHub.setScenes(state.sceneList, activeRel);
    return;
  }
  if (!dom.leftScenesList) return;
  dom.leftScenesList.textContent = '';
  const activeRel = nfc(dom.sceneSwitcher?.value || state.sceneMeta?.relPath || '');
  const list = Array.isArray(state.sceneList) ? state.sceneList : [];
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'fm-char-empty';
    empty.textContent = nfc(activeRel || state.sceneMeta?.id || 'scene');
    dom.leftScenesList.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const sc of list) {
    const rel = nfc(sc.relPath || '');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fm-drawer-item';
    if (rel === activeRel) {
      btn.classList.add('is-active');
    }
    btn.dataset.sceneRel = rel;
    const title = document.createElement('span');
    title.textContent = nfc(sc.name || rel);
    const sub = document.createElement('span');
    sub.className = 'fm-drawer-item-sub';
    sub.textContent = rel;
    btn.appendChild(title);
    btn.appendChild(sub);
    btn.addEventListener('click', () => {
      if (dom.sceneSwitcher && rel && dom.sceneSwitcher.value !== rel) {
        dom.sceneSwitcher.value = rel;
        dom.sceneSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    frag.appendChild(btn);
  }
  dom.leftScenesList.appendChild(frag);
}

function renderLeftOutliner() {
  if (state.projectHub) {
    state.projectHub.renderOutliner({ onlyIfVisible: true });
    return;
  }
  if (!dom.leftOutlinerList) return;
  if (state.activeLeftTab !== 'outliner' || dom.leftDrawer?.hidden) return;
  dom.leftOutlinerList.textContent = '';
  const nodes = Array.isArray(state.lastOutlinerNodes) ? state.lastOutlinerNodes : [];
  if (nodes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'fm-char-empty';
    empty.textContent = t('left.outlinerEmpty');
    dom.leftOutlinerList.appendChild(empty);
    return;
  }
  const selectedId = state.gizmo?.selected?.kind === 'node' ? nfc(state.gizmo.selected.id) : null;
  const frag = document.createDocumentFragment();
  for (const item of nodes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fm-drawer-item';
    if (selectedId === item.id) btn.classList.add('is-active');
    btn.dataset.outlinerNodeId = item.id;
    const title = document.createElement('span');
    title.textContent = `${item.id} (${item.type})`;
    const sub = document.createElement('span');
    sub.className = 'fm-drawer-item-sub';
    sub.textContent = `${item.layer} · op:${safeNum(item.opacity, 2)}`;
    btn.appendChild(title);
    btn.appendChild(sub);
    btn.addEventListener('click', () => {
      state.gizmo?.selectNode(item.id);
    });
    frag.appendChild(btn);
  }
  dom.leftOutlinerList.appendChild(frag);
  state.objectWorkspace?.applyOutlinerFilterAndBadges?.();
}

function renderLeftAssets() {
  state.contentEditor?.refresh({ force: false });
  if (state.projectHub) {
    state.projectHub.setAssets(state.assetsCatalog, state.assetsError);
    return;
  }
  if (!dom.leftAssetsList) return;
  dom.leftAssetsList.textContent = '';
  if (state.assetsError) {
    const errWrap = document.createElement('div');
    errWrap.className = 'fm-drawer-item';
    const msg = document.createElement('span');
    msg.className = 'fm-char-empty';
    msg.textContent = `${t('left.assetsError')}: ${nfc(state.assetsError)}`;
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'fm-btn fm-btn-xs';
    retryBtn.dataset.assetsRetry = 'true';
    retryBtn.textContent = t('left.assetsRetry');
    retryBtn.addEventListener('click', () => {
      refreshAssetsCatalog().catch(() => {});
    });
    errWrap.appendChild(msg);
    errWrap.appendChild(retryBtn);
    dom.leftAssetsList.appendChild(errWrap);
    return;
  }
  const cat = state.assetsCatalog;
  if (!cat) {
    const msg = document.createElement('div');
    msg.className = 'fm-char-empty';
    msg.textContent = t('left.assetsLoading');
    dom.leftAssetsList.appendChild(msg);
    return;
  }
  const fontsCount = Array.isArray(cat.fonts?.families)
    ? cat.fonts.families.length
    : (Array.isArray(cat.fonts) ? cat.fonts.length : 0);
  const foleyCount = Array.isArray(cat.foleyPresets?.presets)
    ? cat.foleyPresets.presets.length
    : (Array.isArray(cat.foleyPresets) ? cat.foleyPresets.length : 0);
  const posesCount = Array.isArray(cat.characterAssets?.poses)
    ? cat.characterAssets.poses.length
    : (Array.isArray(cat.poses) ? cat.poses.length : 0);
  const actionsCount = Array.isArray(cat.characterAssets?.actions)
    ? cat.characterAssets.actions.length
    : (Array.isArray(cat.actions) ? cat.actions.length : 0);
  const mapsCount = Array.isArray(cat.workspaceFiles?.maps)
    ? cat.workspaceFiles.maps.length
    : (Array.isArray(cat.maps) ? cat.maps.length : 0);
  const iconsCount = Array.isArray(cat.workspaceFiles?.icons)
    ? cat.workspaceFiles.icons.length
    : (Array.isArray(cat.icons) ? cat.icons.length : 0);
  const templatesCount = (Array.isArray(cat.templates?.projectTemplates) ? cat.templates.projectTemplates.length : 0)
    + (Array.isArray(cat.templates?.manimTutorials) ? cat.templates.manimTutorials.length : 0)
    + (Array.isArray(cat.templates) ? cat.templates.length : 0);
  const groups = [
    ['fonts', t('left.assetFonts'), fontsCount],
    ['foley', t('left.assetFoley'), foleyCount],
    ['poses', t('left.assetPoses'), posesCount],
    ['actions', t('left.assetActions'), actionsCount],
    ['mapsIcons', t('left.assetMapsIcons'), mapsCount + iconsCount],
    ['templates', t('left.assetTemplates'), templatesCount],
  ];
  const frag = document.createDocumentFragment();
  for (const [key, label, count] of groups) {
    const card = document.createElement('div');
    card.className = 'fm-drawer-item';
    card.dataset.assetGroup = key;
    card.dataset.assetCount = String(count);
    const title = document.createElement('span');
    title.textContent = `${label}: ${count}`;
    card.appendChild(title);
    frag.appendChild(card);
  }
  dom.leftAssetsList.appendChild(frag);
}

async function refreshAssetsCatalog() {
  const seq = ++state.assetsSeq;
  state.assetsError = null;
  try {
    const res = await fetch('/api/assets', { cache: 'no-store' });
    if (seq !== state.assetsSeq) return;
    if (!res.ok) {
      state.assetsError = `HTTP ${res.status}`;
      renderLeftAssets();
      return;
    }
    const data = await res.json();
    if (seq !== state.assetsSeq) return;
    state.assetsCatalog = data;
    state.assetsError = null;
    renderLeftAssets();
  } catch (err) {
    if (seq !== state.assetsSeq) return;
    state.assetsError = nfc(err?.message || 'network error');
    renderLeftAssets();
  }
}

function setLeftTab(tabName) {
  const valid = new Set(['scenes', 'outliner', 'assets', 'tools']);
  const shouldCollapse = !tabName || !valid.has(tabName) || (state.activeLeftTab === tabName && !dom.leftDrawer?.hidden);
  state.activeLeftTab = shouldCollapse ? null : tabName;
  if (dom.leftDrawer) {
    dom.leftDrawer.hidden = shouldCollapse;
  }
  if (dom.leftRail) {
    for (const btn of dom.leftRail.querySelectorAll('[data-left-tab]')) {
      const active = !shouldCollapse && btn.dataset.leftTab === tabName;
      btn.setAttribute('aria-pressed', String(active));
    }
  }
  if (!shouldCollapse && dom.leftDrawer) {
    for (const panel of dom.leftDrawer.querySelectorAll('[data-left-panel]')) {
      panel.hidden = panel.dataset.leftPanel !== tabName;
    }
    if (dom.leftDrawerTitle) {
      const titleKey = `left.${tabName}Title`;
      dom.leftDrawerTitle.dataset.i18n = titleKey;
      dom.leftDrawerTitle.textContent = t(titleKey);
    }
    if (tabName === 'scenes') renderLeftScenes();
    if (tabName === 'outliner') renderLeftOutliner();
    if (tabName === 'assets') {
      renderLeftAssets();
      if (!state.assetsCatalog) {
        refreshAssetsCatalog().catch(() => {});
      }
    }
  }
  state.dockLayout?.onLeftDrawerChanged?.();
  updateStageScale();
}

function getModeButtonsMap() {
  return {
    home: dom.modeHomeBtn,
    sequence: dom.modeSequenceBtn,
    board: dom.modeBoardBtn,
    stage: dom.modeStageBtn,
    character: dom.modeCharacterBtn,
    camera: dom.modeCameraBtn,
    preview: dom.modePreviewBtn,
    render: dom.modeRenderBtn,
  };
}

function isModeMoreMenuOpen() {
  return Boolean(dom.workspaceModeMoreMenu && !dom.workspaceModeMoreMenu.hidden);
}

function getModeMoreItems() {
  if (!dom.workspaceModeMoreMenu) return [];
  return Array.from(dom.workspaceModeMoreMenu.querySelectorAll('[data-workspace-mode]'));
}

function closeModeMoreMenu({ restoreFocus = false } = {}) {
  if (dom.workspaceModeMoreMenu) {
    dom.workspaceModeMoreMenu.hidden = true;
  }
  if (dom.modeMoreBtn) {
    dom.modeMoreBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !dom.modeMoreBtn.hidden) {
      dom.modeMoreBtn.focus();
    }
  }
}

function openModeMoreMenu({ focusActive = true } = {}) {
  if (!state.modeBarCompact || !dom.workspaceModeMoreMenu || !dom.modeMoreBtn) return;
  const items = getModeMoreItems();
  if (!items.length) return;
  dom.workspaceModeMoreMenu.hidden = false;
  dom.modeMoreBtn.setAttribute('aria-expanded', 'true');
  if (focusActive) {
    const activeItem = items.find((el) => el.dataset.workspaceMode === state.workspaceMode) || items[0];
    activeItem?.focus();
  }
}

function syncModeButtonStates() {
  const buttons = getModeButtonsMap();
  const isCompact = Boolean(state.modeBarCompact);
  const current = state.workspaceMode;
  const secondaryActive = SECONDARY_WORKSPACE_MODES.has(current);

  for (const mode of WORKSPACE_MODE_ORDER) {
    const btn = buttons[mode];
    if (!btn) continue;
    const isAct = current === mode;
    const inMoreMenu = isCompact && SECONDARY_WORKSPACE_MODES.has(mode);
    btn.classList.toggle('is-active', isAct);
    if (inMoreMenu) {
      btn.setAttribute('role', 'menuitem');
      btn.removeAttribute('aria-selected');
      btn.setAttribute('tabindex', '-1');
      if (isAct) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    } else {
      btn.setAttribute('role', 'tab');
      btn.removeAttribute('aria-current');
      btn.setAttribute('aria-selected', String(isAct));
      const fallbackTab = isCompact && secondaryActive && mode === 'home';
      btn.setAttribute('tabindex', (isAct || fallbackTab) ? '0' : '-1');
    }
  }

  if (dom.modeMoreBtn) {
    dom.modeMoreBtn.classList.toggle('is-active', secondaryActive);
  }
}

function syncModeBarOverflow({ force = false } = {}) {
  if (!dom.workspaceModeToggle || !dom.workspaceModeMoreMenu || !dom.modeMoreBtn) return;
  const isCompact = Boolean(MODE_MORE_MQL ? MODE_MORE_MQL.matches : window.innerWidth <= 1180);
  if (!force && state.modeBarCompact === isCompact) {
    syncModeButtonStates();
    return;
  }
  state.modeBarCompact = isCompact;
  const buttons = getModeButtonsMap();
  const prevActive = document.activeElement;
  const secondaryModeBtns = new Set([...SECONDARY_WORKSPACE_MODES].map((m) => buttons[m]).filter(Boolean));

  const remapRestoreTarget = (el, panelMode) => {
    if (!el) return el;
    if (isCompact && secondaryModeBtns.has(el)) return dom.modeMoreBtn;
    if (!isCompact && el === dom.modeMoreBtn) return buttons[panelMode] || dom.modeStageBtn;
    return el;
  };
  if (state.sequencePanel?.isOpen) {
    state.sequencePanel.setRestoreFocusTarget?.(remapRestoreTarget(state.sequencePanel.getRestoreFocusTarget?.(), 'sequence'));
  }
  if (state.motionPanel?.isOpen) {
    state.motionPanel.setRestoreFocusTarget?.(remapRestoreTarget(state.motionPanel.getRestoreFocusTarget?.(), 'character'));
  }
  if (state.cameraPanel?.isOpen) {
    state.cameraPanel.setRestoreFocusTarget?.(remapRestoreTarget(state.cameraPanel.getRestoreFocusTarget?.(), 'camera'));
  }
  if (state.renderQueuePanel?.isOpen) {
    state.renderQueuePanel.setRestoreFocusTarget?.(remapRestoreTarget(state.renderQueuePanel.getRestoreFocusTarget?.(), 'render'));
  }

  if (isCompact) {
    for (const mode of WORKSPACE_MODE_ORDER) {
      const btn = buttons[mode];
      if (!btn) continue;
      const targetParent = SECONDARY_WORKSPACE_MODES.has(mode)
        ? dom.workspaceModeMoreMenu
        : dom.workspaceModeToggle;
      targetParent.appendChild(btn);
    }
    dom.modeMoreBtn.hidden = false;
  } else {
    closeModeMoreMenu({ restoreFocus: false });
    for (const mode of WORKSPACE_MODE_ORDER) {
      const btn = buttons[mode];
      if (!btn) continue;
      dom.workspaceModeToggle.appendChild(btn);
    }
    dom.modeMoreBtn.hidden = true;
    dom.workspaceModeMoreMenu.hidden = true;
  }

  syncModeButtonStates();

  if (isCompact && secondaryModeBtns.has(prevActive) && !dom.modeMoreBtn.hidden) {
    dom.modeMoreBtn.focus();
  } else if (!isCompact && prevActive === dom.modeMoreBtn) {
    (buttons[state.workspaceMode] || dom.modeStageBtn)?.focus();
  } else if (!isCompact && secondaryModeBtns.has(prevActive) && !prevActive.hidden) {
    prevActive.focus();
  }
}

function syncSecondaryClosedToStage(mode) {
  if (state.workspaceMode !== mode) return;
  setWorkspaceMode('stage');
}

function closeSecondaryWorkspacePanels({ except = null } = {}) {
  if (except !== 'sequence' && state.sequencePanel?.isOpen) {
    state.sequencePanel.close({ restoreFocus: false, notifyClose: false });
  }
  if (except !== 'character') {
    if (state.motionPanel?.isWorkspaceActive) {
      state.motionPanel.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    } else if (state.motionPanel?.isModalOpen) {
      state.motionPanel.close({ restoreFocus: false, notifyClose: false });
    }
  }
  if (except !== 'camera') {
    if (state.cameraPanel?.isWorkspaceActive) {
      state.cameraPanel.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    } else if (state.cameraPanel?.isModalOpen) {
      state.cameraPanel.close({ restoreFocus: false, notifyClose: false });
    }
  }
  if (except !== 'render') {
    if (state.renderQueuePanel?.isWorkspaceActive) {
      state.renderQueuePanel.deactivateWorkspace({ restoreFocus: false, notifyClose: false });
    } else if (state.renderQueuePanel?.isModalOpen) {
      state.renderQueuePanel.close({ restoreFocus: false, notifyClose: false });
    }
  }
}

function isAnyBlockingModalOpen() {
  return Boolean(
    state.projectHub?.isModalOpen
    || state.boardCanvas?.isModalOpen
    || state.contentEditor?.isAddModalOpen
    || state.timelineEditor?.isPopoverOpen
    || state.sequencePanel?.isOverlayModalOpen
    || state.sequencePanel?.isModalOpen
    || state.cameraPanel?.isModalOpen
    || state.motionPanel?.isModalOpen
    || state.renderQueuePanel?.isModalOpen
    || state.assetBrowserV2?.isOpen
    || state.componentLibrary?.isOpen
    || state.designSystemPanel?.isOpen
    || state.dockLayout?.isModalOpen
    || state.projectHome?.isModalOpen
    || document.querySelector('.fm-w12-modal-backdrop:not([hidden])'),
  );
}

function setWorkspaceMode(mode, opts = {}) {
  const next = WORKSPACE_MODE_ORDER.includes(mode) ? mode : 'stage';
  closeModeMoreMenu({ restoreFocus: false });
  state.workspaceMode = next;
  document.documentElement.dataset.fmWorkspaceMode = next;

  const isHome = next === 'home';
  const isSequence = next === 'sequence';
  const isBoard = next === 'board';
  const isPreview = next === 'preview';
  const isRender = next === 'render';
  const isCharacter = next === 'character';
  const isCamera = next === 'camera';
  const isModeDock = isCharacter || isCamera;
  const isSecondary = SECONDARY_WORKSPACE_MODES.has(next);
  const buttons = getModeButtonsMap();
  const restoreFocusEl = state.modeBarCompact ? dom.modeMoreBtn : (buttons[next] || null);

  syncModeButtonStates();
  closeSecondaryWorkspacePanels({ except: isSecondary ? next : null });

  if (isHome) {
    if (state.isPlaying) pausePlayback();
    state.previewTheater?.deactivate?.();
    state.boardCanvas?.deactivate();
    state.curveEditor?.close?.();
    state.timelineEditor?.closePopover?.({ restoreFocus: false, force: true });
    state.timelineEditor?.closePanel?.({ restoreFocus: false });
    state.contentEditor?.closeAddModal?.({ restoreFocus: false, force: true });
    if (dom.workspaceMain) dom.workspaceMain.hidden = true;
    if (dom.timelineBar) dom.timelineBar.hidden = true;
    if (dom.modeDock) dom.modeDock.hidden = true;
    if (dom.boardWorkspace) dom.boardWorkspace.hidden = true;
    if (dom.previewWorkspace) dom.previewWorkspace.hidden = true;
    if (dom.renderWorkspace) dom.renderWorkspace.hidden = true;
    if (dom.homeWorkspace) dom.homeWorkspace.hidden = false;
    state.dockLayout?.onWorkspaceModeChanged?.();
    state.projectHome?.activate?.();
  } else if (isSequence) {
    if (state.isPlaying) pausePlayback();
    state.previewTheater?.deactivate?.();
    state.boardCanvas?.deactivate();
    state.curveEditor?.close?.();
    state.timelineEditor?.closePopover?.({ restoreFocus: false, force: true });
    state.timelineEditor?.closePanel?.({ restoreFocus: false });
    state.contentEditor?.closeAddModal?.({ restoreFocus: false, force: true });
    if (dom.homeWorkspace) dom.homeWorkspace.hidden = true;
    if (dom.boardWorkspace) dom.boardWorkspace.hidden = true;
    if (dom.previewWorkspace) dom.previewWorkspace.hidden = true;
    if (dom.renderWorkspace) dom.renderWorkspace.hidden = true;
    if (dom.workspaceMain) dom.workspaceMain.hidden = true;
    if (dom.timelineBar) dom.timelineBar.hidden = true;
    if (dom.modeDock) dom.modeDock.hidden = true;
    state.dockLayout?.onWorkspaceModeChanged?.();
    if (!state.sequencePanel?.isWorkspaceActive) {
      state.sequencePanel?.open?.({ restoreFocusEl, presentation: 'workspace' });
    }
  } else if (isBoard) {
    if (state.isPlaying) pausePlayback();
    state.previewTheater?.deactivate?.();
    state.curveEditor?.close?.();
    state.timelineEditor?.closePopover?.({ restoreFocus: false, force: true });
    state.timelineEditor?.closePanel?.({ restoreFocus: false });
    state.contentEditor?.closeAddModal?.({ restoreFocus: false, force: true });
    if (dom.homeWorkspace) dom.homeWorkspace.hidden = true;
    if (dom.workspaceMain) dom.workspaceMain.hidden = true;
    if (dom.timelineBar) dom.timelineBar.hidden = true;
    if (dom.modeDock) dom.modeDock.hidden = true;
    if (dom.previewWorkspace) dom.previewWorkspace.hidden = true;
    if (dom.renderWorkspace) dom.renderWorkspace.hidden = true;
    if (dom.boardWorkspace) dom.boardWorkspace.hidden = false;
    state.dockLayout?.onWorkspaceModeChanged?.();
    state.boardCanvas?.activate({ skipRefresh: Boolean(state.boardError) });
    if (state.boardError) {
      state.boardCanvas?.setCorruptedError(state.boardError);
    }
  } else if (isPreview) {
    state.boardCanvas?.deactivate();
    state.curveEditor?.close?.();
    state.timelineEditor?.closePopover?.({ restoreFocus: false, force: true });
    state.timelineEditor?.closePanel?.({ restoreFocus: false });
    state.contentEditor?.closeAddModal?.({ restoreFocus: false, force: true });
    if (dom.homeWorkspace) dom.homeWorkspace.hidden = true;
    if (dom.boardWorkspace) dom.boardWorkspace.hidden = true;
    if (dom.renderWorkspace) dom.renderWorkspace.hidden = true;
    if (dom.workspaceMain) dom.workspaceMain.hidden = true;
    if (dom.timelineBar) dom.timelineBar.hidden = true;
    if (dom.modeDock) dom.modeDock.hidden = true;
    if (dom.previewWorkspace) dom.previewWorkspace.hidden = false;
    state.dockLayout?.onWorkspaceModeChanged?.();
    renderCurrentFrame();
    state.previewTheater?.activate?.({
      scope: opts.scope ?? null,
      sequence: opts.sequence ?? null,
      proxyScale: state.proxyScale,
    });
  } else if (isRender) {
    if (state.isPlaying) pausePlayback();
    state.previewTheater?.deactivate?.();
    state.boardCanvas?.deactivate();
    state.curveEditor?.close?.();
    state.timelineEditor?.closePopover?.({ restoreFocus: false, force: true });
    state.timelineEditor?.closePanel?.({ restoreFocus: false });
    state.contentEditor?.closeAddModal?.({ restoreFocus: false, force: true });
    if (dom.homeWorkspace) dom.homeWorkspace.hidden = true;
    if (dom.boardWorkspace) dom.boardWorkspace.hidden = true;
    if (dom.previewWorkspace) dom.previewWorkspace.hidden = true;
    if (dom.workspaceMain) dom.workspaceMain.hidden = true;
    if (dom.timelineBar) dom.timelineBar.hidden = true;
    if (dom.modeDock) dom.modeDock.hidden = true;
    if (dom.renderWorkspace) dom.renderWorkspace.hidden = false;
    state.dockLayout?.onWorkspaceModeChanged?.();
    if (!state.renderQueuePanel?.isWorkspaceActive) {
      state.renderQueuePanel?.activateWorkspace?.(dom.renderWorkspace, { restoreFocusEl });
    }
  } else {
    state.previewTheater?.deactivate?.();
    state.boardCanvas?.deactivate();
    if (dom.homeWorkspace) dom.homeWorkspace.hidden = true;
    if (dom.boardWorkspace) dom.boardWorkspace.hidden = true;
    if (dom.previewWorkspace) dom.previewWorkspace.hidden = true;
    if (dom.renderWorkspace) dom.renderWorkspace.hidden = true;
    if (dom.workspaceMain) dom.workspaceMain.hidden = false;
    if (dom.timelineBar) dom.timelineBar.hidden = false;
    if (dom.inspectorPanel) dom.inspectorPanel.hidden = isModeDock || !state.rightDockOpen;
    if (dom.modeDock) dom.modeDock.hidden = !isModeDock;
    state.dockLayout?.onWorkspaceModeChanged?.();
    updateStageScale();
    if (isCharacter && dom.modeDock && !state.motionPanel?.isWorkspaceActive) {
      state.motionPanel?.activateWorkspace?.(dom.modeDock, { restoreFocusEl });
    } else if (isCamera && dom.modeDock && !state.cameraPanel?.isWorkspaceActive) {
      state.cameraPanel?.activateWorkspace?.(dom.modeDock, { restoreFocusEl });
    }
    state.waveform?.resize();
    state.minimap?.resize();
    state.minimap?.draw();
    renderCurrentFrame();
  }
  updateUndoRedoUi();
}

function setRightDockOpen(open) {
  state.rightDockOpen = Boolean(open);
  const inModeDock = state.workspaceMode === 'character' || state.workspaceMode === 'camera';
  if (dom.inspectorPanel) {
    dom.inspectorPanel.hidden = inModeDock || !state.rightDockOpen;
  }
  if (dom.rightDockToggleBtn) {
    dom.rightDockToggleBtn.setAttribute('aria-pressed', String(state.rightDockOpen));
  }
  state.dockLayout?.onRightDockChanged?.();
  updateStageScale();
}

function setRightTab(tabName) {
  const valid = new Set(['inspector', 'collab', 'qa']);
  const next = valid.has(tabName) ? tabName : 'inspector';
  state.activeRightTab = next;
  state.vfxGraphPanel?.hide?.();
  if (!state.rightDockOpen) {
    setRightDockOpen(true);
  }
  for (const btn of document.querySelectorAll('[data-right-tab]')) {
    const isAct = btn.dataset.rightTab === next;
    btn.classList.toggle('is-active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
    btn.setAttribute('tabindex', isAct ? '0' : '-1');
  }
  if (dom.rightPanelInspector) dom.rightPanelInspector.hidden = next !== 'inspector';
  if (dom.rightPanelCollab) dom.rightPanelCollab.hidden = next !== 'collab';
  if (dom.rightPanelQa) dom.rightPanelQa.hidden = next !== 'qa';

  // Keep #qa-section mounted in the active view without duplicating IDs
  if (dom.qaSection) {
    if (next === 'qa' && dom.qaMountQa) {
      dom.qaMountQa.appendChild(dom.qaSection);
    } else if (next === 'inspector' && dom.qaMountInspector) {
      dom.qaMountInspector.appendChild(dom.qaSection);
    }
  }

  if (next === 'inspector') {
    state.minimap?.resize();
    state.minimap?.draw();
  } else if (next === 'collab') {
    refreshCollabState().catch(() => {});
  }
}

function mergeLayoutPatchForPreview(baseLayout, patch) {
  const merged = {
    version: 1,
    nodes: clonePlainJson(baseLayout?.nodes ?? {}),
    waypoints: clonePlainJson(baseLayout?.waypoints ?? {}),
  };
  if (patch?.nodes && typeof patch.nodes === 'object') {
    for (const [id, val] of Object.entries(patch.nodes)) {
      if (FORBIDDEN_SIDECAR_KEYS.has(id) || !val || typeof val !== 'object') continue;
      const cur = merged.nodes[id] && typeof merged.nodes[id] === 'object' ? merged.nodes[id] : {};
      const nextNode = { ...cur };
      for (const [prop, pVal] of Object.entries(val)) {
        if (FORBIDDEN_SIDECAR_KEYS.has(prop)) continue;
        if (prop === 'camera3d' && pVal && typeof pVal === 'object') {
          const nextCam = { ...(cur.camera3d || {}) };
          for (const [cProp, cVal] of Object.entries(pVal)) {
            if (!FORBIDDEN_SIDECAR_KEYS.has(cProp)) nextCam[cProp] = clonePlainJson(cVal);
          }
          nextNode.camera3d = nextCam;
        } else {
          nextNode[prop] = clonePlainJson(pVal);
        }
      }
      merged.nodes[id] = nextNode;
    }
  }
  if (patch?.waypoints && typeof patch.waypoints === 'object') {
    for (const [id, val] of Object.entries(patch.waypoints)) {
      if (FORBIDDEN_SIDECAR_KEYS.has(id) || !val || typeof val !== 'object') continue;
      const cur = merged.waypoints[id] && typeof merged.waypoints[id] === 'object' ? merged.waypoints[id] : {};
      const nextWp = { ...cur };
      for (const [prop, pVal] of Object.entries(val)) {
        if (!FORBIDDEN_SIDECAR_KEYS.has(prop)) nextWp[prop] = clonePlainJson(pVal);
      }
      merged.waypoints[id] = nextWp;
    }
  }
  return merged;
}

function applyProposalPreview(proposal) {
  const stage = state.compCtx?.stage;
  const tl = state.compCtx?.timeline;
  if (!stage) return;

  if (!proposal || proposal.target !== 'layout' || !proposal.patch) {
    if (!state.proposalPreview) return;
    state.proposalPreview = null;
    if (state.baseLayoutDefaults) {
      applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
    }
    if (state.layoutSidecar) {
      applyLayoutToStage(stage, tl, state.layoutSidecar);
    }
    renderCurrentFrame();
    return;
  }

  const mergedLayout = mergeLayoutPatchForPreview(state.layoutSidecar, proposal.patch);
  state.proposalPreview = { proposalId: proposal.id, mergedLayout };
  if (state.baseLayoutDefaults) {
    applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
  }
  applyLayoutToStage(stage, tl, mergedLayout);
  renderCurrentFrame();
}

function renderCollabDock() {
  if (state.collabPanel) {
    state.collabPanel.setState(state.collabState);
  }
}

async function refreshCollabState() {
  if (state.collabPanel) {
    const data = await state.collabPanel.refreshState();
    if (data) state.collabState = data;
    return data;
  }
  try {
    const res = await fetch('/api/collab/state', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    state.collabState = data;
    return data;
  } catch {
    return null;
  }
}

function syncCharacterDirectorSectionUi(rigCount, { resetOverrides = false } = {}) {
  const safeCount = Math.max(0, Number.isFinite(Number(rigCount)) ? Math.round(Number(rigCount)) : 0);
  state.characterRigCount = safeCount;
  if (dom.characterRigCountPill) {
    const rigCountKey = safeCount === 1 ? 'char.rigCountOne' : 'char.rigCount';
    dom.characterRigCountPill.textContent = t(rigCountKey, { count: safeCount });
    dom.characterRigCountPill.classList.toggle('has-items', safeCount > 0);
  }
  state.panelRegistry?.syncContextualVisibility({ rigCount: safeCount }, { resetOverrides });
  if (dom.characterDirectorToggleBtn) {
    const collapsed = state.panelRegistry?.isSectionCollapsed('character-director-section') ?? (safeCount === 0);
    const ariaKey = collapsed ? 'char.expandSection' : 'char.collapseSection';
    dom.characterDirectorToggleBtn.setAttribute('aria-expanded', String(!collapsed));
    dom.characterDirectorToggleBtn.dataset.i18nAriaLabel = ariaKey;
    dom.characterDirectorToggleBtn.setAttribute('aria-label', t(ariaKey));
  }
}

function updateLanguageUi() {
  const loc = getLocale();
  if (dom.langToggleBtn) {
    dom.langToggleBtn.textContent = loc === 'vi' ? 'VI' : 'EN';
  }
  applyI18nToDom(document);
  updatePlayButtonUi();
  updateAudioButtonUi();
  updateLoopButtonUi();
  state.minimap?.refreshI18n?.();
  if (dom.gizmoReadout && !state.gizmo?.selected) {
    dom.gizmoReadout.textContent = t('inspector.gizmoHint');
  }
  if (dom.qaSummary && !state.showQaOverlay) {
    renderQaSummary(dom.qaSummary, null, false, { offLabel: t('qa.auditOff') });
  }
  if (state.lastStatus?.key && dom.statusBanner) {
    const nextVars = state.lastStatus.labelKey
      ? { ...state.lastStatus.vars, label: t(state.lastStatus.labelKey) }
      : state.lastStatus.vars;
    dom.statusBanner.textContent = t(state.lastStatus.key, nextVars);
    dom.statusBanner.classList.toggle('fm-status-error', state.lastStatus.isError);
  }
  syncCharacterDirectorSectionUi(state.characterRigCount);
  state.characterPanel?.refreshI18n();
  state.dopeSheet?.refreshI18n();
  state.timelineEditor?.refreshI18n();
  state.contentEditor?.refreshI18n();
  state.collabPanel?.refreshI18n();
  state.boardCanvas?.refreshI18n();
  state.projectHome?.refreshLanguage?.();
  state.sequencePanel?.refreshLanguage?.();
  state.previewTheater?.refreshLanguage?.();
  state.objectWorkspace?.refreshLanguage?.();
  state.compositionGuides?.refreshLanguage?.();
  state.assetBrowserV2?.refreshLanguage?.();
  state.componentLibrary?.refreshLanguage?.();
  state.designSystemPanel?.refreshLanguage?.();
  state.cameraPanel?.refreshLanguage?.();
  state.motionPanel?.refreshLanguage?.();
  state.vfxGraphPanel?.refreshLanguage?.();
  state.renderQueuePanel?.refreshLanguage?.();
  state.dockLayout?.refreshLanguage?.();
  if (state.projectHub) {
    state.projectHub.refreshI18n();
  } else {
    renderLeftScenes();
    renderLeftOutliner();
    renderLeftAssets();
  }
  state.commandPalette?.refreshI18n();
  updateStageScale();
}

function buildPaletteCommands() {
  const gTransport = t('palette.group.transport');
  const gEdit = t('palette.group.edit');
  const gTimeline = t('palette.group.timeline');
  const gCollab = t('palette.group.collab');
  const gExport = t('palette.group.export');
  const gBoard = t('palette.group.board');
  const gScenes = t('palette.group.scenes');

  const commands = [
    {
      id: 'tl-add-marker',
      groupLabel: gTimeline,
      label: t('cmd.tlAddMarker'),
      keywords: buildBilingualKeywords('cmd.tlAddMarker', 'marker add playhead moc timeline'),
      run: () => {
        setWorkspaceMode('stage');
        state.timelineEditor?.openAdd('marker', document.getElementById('timeline-add-marker-btn'));
      },
    },
    {
      id: 'tl-add-beat',
      groupLabel: gTimeline,
      label: t('cmd.tlAddBeat'),
      keywords: buildBilingualKeywords('cmd.tlAddBeat', 'beat add nhip timeline'),
      run: () => {
        setWorkspaceMode('stage');
        state.timelineEditor?.openAdd('beat', document.getElementById('timeline-add-beat-btn'));
      },
    },
    {
      id: 'tl-add-chapter',
      groupLabel: gTimeline,
      label: t('cmd.tlAddChapter'),
      keywords: buildBilingualKeywords('cmd.tlAddChapter', 'chapter add chuong timeline'),
      run: () => {
        setWorkspaceMode('stage');
        state.timelineEditor?.openAdd('chapter', document.getElementById('timeline-add-chapter-btn'));
      },
    },
    {
      id: 'tl-open-editor',
      groupLabel: gTimeline,
      label: t('cmd.tlOpenEditor'),
      keywords: buildBilingualKeywords('cmd.tlOpenEditor', 'timeline editor crud beat chapter marker'),
      run: () => {
        setWorkspaceMode('stage');
        state.timelineEditor?.openPanel(document.getElementById('timeline-editor-toggle-btn'));
      },
    },
    {
      id: 'mode-home',
      groupLabel: gBoard,
      label: t('cmd.modeHome'),
      keywords: buildBilingualKeywords('cmd.modeHome', 'home project launcher obsidian ledger du an'),
      run: () => setWorkspaceMode('home'),
    },
    {
      id: 'mode-board',
      groupLabel: gBoard,
      label: t('cmd.modeBoard'),
      keywords: buildBilingualKeywords('cmd.modeBoard', 'board storyboard canvas excalidraw'),
      run: () => setWorkspaceMode('board'),
    },
    {
      id: 'mode-stage',
      groupLabel: gBoard,
      label: t('cmd.modeStage'),
      keywords: buildBilingualKeywords('cmd.modeStage', 'stage timeline preview'),
      run: () => setWorkspaceMode('stage'),
    },
    {
      id: 'mode-preview',
      groupLabel: gBoard,
      label: t('seq.cmdPreview'),
      keywords: buildBilingualKeywords('seq.cmdPreview', 'preview theater playback fullscreen ab wipe xem'),
      run: () => setWorkspaceMode('preview'),
    },
    {
      id: 'open-sequence',
      groupLabel: gScenes,
      label: t('seq.cmdOpen'),
      keywords: buildBilingualKeywords('seq.cmdOpen', 'sequence shot chapter trinh tu canh quay'),
      run: () => setWorkspaceMode('sequence'),
    },
    {
      id: 'open-asset-manager-v2',
      groupLabel: gScenes,
      label: t('w12.assets.title'),
      keywords: buildBilingualKeywords('w12.assets.title', 'asset media manager import library tai nguyen'),
      run: () => {
        state.assetBrowserV2?.open?.({ restoreFocusEl: document.activeElement });
      },
    },
    {
      id: 'open-component-library',
      groupLabel: gScenes,
      label: t('w12.comp.title'),
      keywords: buildBilingualKeywords('w12.comp.title', 'component template library variant mau tai su dung'),
      run: () => {
        state.componentLibrary?.open?.({ restoreFocusEl: document.activeElement });
      },
    },
    {
      id: 'open-design-system',
      groupLabel: gScenes,
      label: t('w12.ds.title'),
      keywords: buildBilingualKeywords('w12.ds.title', 'design system style token theme palette thiet ke'),
      run: () => {
        state.designSystemPanel?.open?.({ restoreFocusEl: document.activeElement });
      },
    },
    {
      id: 'open-camera-director',
      groupLabel: gScenes,
      label: t('w12.cam.title'),
      keywords: buildBilingualKeywords('w12.cam.title', 'camera director keyframe bezier shot 3d path may quay quy dao'),
      run: () => setWorkspaceMode('camera'),
    },
    {
      id: 'open-motion-designer',
      groupLabel: gScenes,
      label: t('w12.motion.title'),
      keywords: buildBilingualKeywords('w12.motion.title', 'character motion rig ik fk pose layer clip nhan vat chuyen dong'),
      run: () => setWorkspaceMode('character'),
    },
    {
      id: 'open-render-queue',
      groupLabel: gExport,
      label: t('w12.render.openBtn'),
      keywords: buildBilingualKeywords('w12.render.title', 'render queue export batch mp4 4k png wav bundle compare ket xuat hang doi'),
      run: () => setWorkspaceMode('render'),
    },
    {
      id: 'open-workspace-layouts',
      groupLabel: gEdit,
      label: t('w12.ws.openManager'),
      keywords: buildBilingualKeywords('w12.ws.title', 'workspace layout preset dock panel float tuy chinh khong gian bo cuc'),
      run: () => {
        state.dockLayout?.open?.({ restoreFocusEl: document.activeElement });
      },
    },
    ...['default', 'storyboard', 'character-animation', 'camera-layout', 'preview-review', 'production'].map((presetId) => ({
      id: `ws-preset-${presetId}`,
      groupLabel: gEdit,
      label: `${t('w12.ws.title')}: ${t(`w12.ws.preset.${presetId}`)}`,
      keywords: buildBilingualKeywords(`w12.ws.preset.${presetId}`, `workspace layout preset ${presetId} bo cuc`),
      run: () => state.dockLayout?.applyPreset?.(presetId),
    })),
    {
      id: 'board-add-frame',
      groupLabel: gBoard,
      label: t('cmd.boardAddFrame'),
      keywords: buildBilingualKeywords('cmd.boardAddFrame', 'board frame 16:9 add'),
      run: async () => {
        setWorkspaceMode('board');
        await state.boardCanvas?.ensureLoaded?.();
        return state.boardCanvas?.addFrame();
      },
    },
    {
      id: 'board-accept-drafts',
      groupLabel: gBoard,
      label: t('cmd.boardAcceptDrafts'),
      keywords: buildBilingualKeywords('cmd.boardAcceptDrafts', 'board accept ai drafts'),
      run: async () => {
        setWorkspaceMode('board');
        await state.boardCanvas?.ensureLoaded?.();
        return state.boardCanvas?.acceptAllDrafts();
      },
    },
    {
      id: 'board-fit',
      groupLabel: gBoard,
      label: t('cmd.boardFit'),
      keywords: buildBilingualKeywords('cmd.boardFit', 'board fit zoom view'),
      shortcut: '0',
      run: () => {
        setWorkspaceMode('board');
        state.boardCanvas?.fitToBoard();
      },
    },
    {
      id: 'board-compile',
      groupLabel: gBoard,
      label: t('cmd.boardCompile'),
      keywords: buildBilingualKeywords('cmd.boardCompile', 'board compile scene'),
      run: async () => {
        setWorkspaceMode('board');
        await state.boardCanvas?.ensureLoaded?.();
        state.boardCanvas?.openCompileModal();
      },
    },
    {
      id: 'play-pause',
      groupLabel: gTransport,
      label: t('cmd.playPause'),
      keywords: buildBilingualKeywords('cmd.playPause', 'play pause space'),
      shortcut: 'Space',
      run: () => dom.playBtn?.click(),
    },
    {
      id: 'step-back',
      groupLabel: gTransport,
      label: t('cmd.stepBack'),
      keywords: buildBilingualKeywords('cmd.stepBack', 'frame back prev'),
      shortcut: '←',
      run: () => stepFrame(-1),
    },
    {
      id: 'step-fwd',
      groupLabel: gTransport,
      label: t('cmd.stepFwd'),
      keywords: buildBilingualKeywords('cmd.stepFwd', 'frame forward next'),
      shortcut: '→',
      run: () => stepFrame(1),
    },
    {
      id: 'jump-start',
      groupLabel: gTransport,
      label: t('cmd.jumpStart'),
      keywords: buildBilingualKeywords('cmd.jumpStart', 'home start 0'),
      shortcut: 'Home',
      run: () => {
        if (state.isPlaying) pausePlayback();
        seekToFrame(0);
      },
    },
    {
      id: 'jump-end',
      groupLabel: gTransport,
      label: t('cmd.jumpEnd'),
      keywords: buildBilingualKeywords('cmd.jumpEnd', 'end last'),
      shortcut: 'End',
      run: () => {
        if (state.isPlaying) pausePlayback();
        seekToFrame(Math.max(0, state.durationInFrames - 1));
      },
    },
    {
      id: 'toggle-loop',
      groupLabel: gTransport,
      label: t('cmd.toggleLoop'),
      keywords: buildBilingualKeywords('cmd.toggleLoop', 'loop repeat'),
      run: () => dom.loopBtn?.click(),
    },
    {
      id: 'toggle-audio',
      groupLabel: gTransport,
      label: t('cmd.toggleAudio'),
      keywords: buildBilingualKeywords('cmd.toggleAudio', 'audio mute sound'),
      run: () => dom.audioBtn?.click(),
    },
    {
      id: 'toggle-safe-grid',
      groupLabel: gTransport,
      label: t('cmd.toggleSafeGrid'),
      keywords: buildBilingualKeywords('cmd.toggleSafeGrid', 'safe grid layout'),
      shortcut: 'G',
      run: () => dom.safeGridBtn?.click(),
    },
    {
      id: 'toggle-qa-overlay',
      groupLabel: gTransport,
      label: t('cmd.toggleQaOverlay'),
      keywords: buildBilingualKeywords('cmd.toggleQaOverlay', 'qa audit overlay'),
      shortcut: 'Q',
      run: () => dom.qaOverlayBtn?.click(),
    },
    {
      id: 'toggle-dope-sheet',
      groupLabel: gTransport,
      label: t('cmd.toggleDopeSheet'),
      keywords: buildBilingualKeywords('cmd.toggleDopeSheet', 'dopesheet timeline'),
      run: () => dom.dopeSheetToggleBtn?.click(),
    },
    {
      id: 'toggle-left-rail',
      groupLabel: gTransport,
      label: t('cmd.toggleLeftRail'),
      keywords: buildBilingualKeywords('cmd.toggleLeftRail', 'left rail drawer'),
      run: () => setLeftTab(state.activeLeftTab || 'scenes'),
    },
    {
      id: 'toggle-right-dock',
      groupLabel: gTransport,
      label: t('cmd.toggleRightDock'),
      keywords: buildBilingualKeywords('cmd.toggleRightDock', 'right dock inspector'),
      run: () => setRightDockOpen(!state.rightDockOpen),
    },
    {
      id: 'proxy-1',
      groupLabel: gTransport,
      label: t('cmd.proxy1'),
      keywords: buildBilingualKeywords('cmd.proxy1', 'proxy 1.0x'),
      run: () => {
        if (dom.proxyScaleSelect) {
          dom.proxyScaleSelect.value = '1';
          dom.proxyScaleSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
    },
    {
      id: 'proxy-05',
      groupLabel: gTransport,
      label: t('cmd.proxy05'),
      keywords: buildBilingualKeywords('cmd.proxy05', 'proxy 0.5x'),
      run: () => {
        if (dom.proxyScaleSelect) {
          dom.proxyScaleSelect.value = '0.5';
          dom.proxyScaleSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
    },
    {
      id: 'proxy-025',
      groupLabel: gTransport,
      label: t('cmd.proxy025'),
      keywords: buildBilingualKeywords('cmd.proxy025', 'proxy 0.25x'),
      run: () => {
        if (dom.proxyScaleSelect) {
          dom.proxyScaleSelect.value = '0.25';
          dom.proxyScaleSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
    },
    {
      id: 'toggle-lang',
      groupLabel: gTransport,
      label: t('cmd.toggleLang'),
      keywords: buildBilingualKeywords('cmd.toggleLang', 'language vi en english vietnamese'),
      run: () => {
        toggleLocale();
        updateLanguageUi();
      },
    },
    {
      id: 'undo',
      groupLabel: gEdit,
      label: t('cmd.undo'),
      keywords: buildBilingualKeywords('cmd.undo', 'undo history'),
      shortcut: 'Ctrl+Z',
      run: () => performUndo(),
    },
    {
      id: 'redo',
      groupLabel: gEdit,
      label: t('cmd.redo'),
      keywords: buildBilingualKeywords('cmd.redo', 'redo history'),
      shortcut: 'Ctrl+Y',
      run: () => performRedo(),
    },
    {
      id: 'toggle-ripple',
      groupLabel: gEdit,
      label: t('cmd.toggleRipple'),
      keywords: buildBilingualKeywords('cmd.toggleRipple', 'ripple'),
      run: () => dom.rippleModeBtn?.click(),
    },
    {
      id: 'toggle-curve',
      groupLabel: gEdit,
      label: t('cmd.toggleCurve'),
      keywords: buildBilingualKeywords('cmd.toggleCurve', 'curve easing spring bezier'),
      run: () => dom.curveEditorBtn?.click(),
    },
    {
      id: 'toggle-snap',
      groupLabel: gEdit,
      label: t('cmd.toggleSnap'),
      keywords: buildBilingualKeywords('cmd.toggleSnap', 'gizmo snap 10px'),
      run: () => dom.gizmoSnapBtn?.click(),
    },
    {
      id: 'tab-inspector',
      groupLabel: gCollab,
      label: t('cmd.tabInspector'),
      keywords: buildBilingualKeywords('cmd.tabInspector', 'inspector tab'),
      run: () => setRightTab('inspector'),
    },
    {
      id: 'tab-collab',
      groupLabel: gCollab,
      label: t('cmd.tabCollab'),
      keywords: buildBilingualKeywords('cmd.tabCollab', 'ai collab co-op'),
      run: () => setRightTab('collab'),
    },
    {
      id: 'tab-qa',
      groupLabel: gCollab,
      label: t('cmd.tabQa'),
      keywords: buildBilingualKeywords('cmd.tabQa', 'qa export tab'),
      run: () => setRightTab('qa'),
    },
    {
      id: 'w13-open-compositor',
      groupLabel: gCollab,
      label: t('cmd.openVfxPanel'),
      keywords: buildBilingualKeywords('cmd.openVfxPanel', 'vfx compositor lift gamma gain halation grain wave13'),
      run: () => state.vfxGraphPanel?.open?.('compositor'),
    },
    {
      id: 'w13-open-graph',
      groupLabel: gCollab,
      label: t('cmd.openGraphPanel'),
      keywords: buildBilingualKeywords('cmd.openGraphPanel', 'procedural graph dag fluid cloth voronoi wave13'),
      run: () => state.vfxGraphPanel?.open?.('graph'),
    },
    {
      id: 'toggle-pin-mode',
      groupLabel: gCollab,
      label: t('cmd.togglePinMode'),
      keywords: buildBilingualKeywords('cmd.togglePinMode', 'review pin annotation'),
      shortcut: 'P',
      run: () => state.collabPanel?.togglePinMode(),
    },
    {
      id: 'collab-tab-proposals',
      groupLabel: gCollab,
      label: t('cmd.collabTabProposals'),
      keywords: buildBilingualKeywords('cmd.collabTabProposals', 'proposals queue diff ai'),
      run: () => {
        setRightTab('collab');
        state.collabPanel?.setSubTab('proposals');
      },
    },
    {
      id: 'collab-tab-pins',
      groupLabel: gCollab,
      label: t('cmd.collabTabPins'),
      keywords: buildBilingualKeywords('cmd.collabTabPins', 'review pins annotations'),
      run: () => {
        setRightTab('collab');
        state.collabPanel?.setSubTab('pins');
      },
    },
    {
      id: 'collab-tab-thread',
      groupLabel: gCollab,
      label: t('cmd.collabTabThread'),
      keywords: buildBilingualKeywords('cmd.collabTabThread', 'ai thread chat messages'),
      run: () => {
        setRightTab('collab');
        state.collabPanel?.setSubTab('thread');
      },
    },
    {
      id: 'collab-copy-mcp',
      groupLabel: gCollab,
      label: t('cmd.collabCopyMcp'),
      keywords: buildBilingualKeywords('cmd.collabCopyMcp', 'copy mcp config json'),
      run: () => state.collabPanel?.copyMcpConfig(),
    },
    {
      id: 'collab-undo',
      groupLabel: gCollab,
      label: t('cmd.collabUndo'),
      keywords: buildBilingualKeywords('cmd.collabUndo', 'undo server collab history'),
      run: () => state.collabPanel?.performServerUndo(),
    },
    {
      id: 'collab-redo',
      groupLabel: gCollab,
      label: t('cmd.collabRedo'),
      keywords: buildBilingualKeywords('cmd.collabRedo', 'redo server collab history'),
      run: () => state.collabPanel?.performServerRedo(),
    },
    {
      id: 'run-full-audit',
      groupLabel: gCollab,
      label: t('cmd.runFullAudit'),
      keywords: buildBilingualKeywords('cmd.runFullAudit', 'audit 4-auditor qa'),
      run: () => {
        setRightTab('qa');
        dom.runFullAuditBtn?.click();
      },
    },
    {
      id: 'auto-repair',
      groupLabel: gCollab,
      label: t('cmd.requestAutoRepair'),
      keywords: buildBilingualKeywords('cmd.requestAutoRepair', 'auto repair ai proposal'),
      run: () => {
        setRightTab('collab');
        state.collabPanel?.requestAutoRepair();
      },
    },
    {
      id: 'new-scene-template',
      groupLabel: gExport,
      label: t('cmd.newScene'),
      keywords: buildBilingualKeywords('cmd.newScene', 'new scene create template modal'),
      run: () => state.projectHub?.openNewSceneModal(),
    },
    {
      id: 'open-export-center',
      groupLabel: gExport,
      label: t('cmd.openExportCenter'),
      keywords: buildBilingualKeywords('cmd.openExportCenter', 'export center mp4 png section range'),
      run: () => state.projectHub?.openExportCenter('mp4'),
    },
    {
      id: 'focus-outliner',
      groupLabel: gTransport,
      label: t('cmd.focusOutliner'),
      keywords: buildBilingualKeywords('cmd.focusOutliner', 'outliner hierarchy tree nodes'),
      run: () => {
        if (state.activeLeftTab !== 'outliner' || dom.leftDrawer?.hidden) {
          setLeftTab('outliner');
        }
        dom.outlinerSearchInput?.focus();
      },
    },
    {
      id: 'content-add-text',
      groupLabel: t('palette.group.content'),
      label: t('cmd.contentAddText'),
      keywords: buildBilingualKeywords('cmd.contentAddText', 'add node text vietnamese'),
      run: () => state.contentEditor?.openAddModal('text'),
    },
    {
      id: 'content-add-math',
      groupLabel: t('palette.group.content'),
      label: t('cmd.contentAddMath'),
      keywords: buildBilingualKeywords('cmd.contentAddMath', 'add node katex math latex equation'),
      run: () => state.contentEditor?.openAddModal('math'),
    },
    {
      id: 'content-add-shape',
      groupLabel: t('palette.group.content'),
      label: t('cmd.contentAddShape'),
      keywords: buildBilingualKeywords('cmd.contentAddShape', 'add node rect circle line arrow shape'),
      run: () => state.contentEditor?.openAddModal('rect'),
    },
    {
      id: 'content-add-character',
      groupLabel: t('palette.group.content'),
      label: t('cmd.contentAddCharacter'),
      keywords: buildBilingualKeywords('cmd.contentAddCharacter', 'add node character 2d rig stick'),
      run: () => state.contentEditor?.openAddModal('character'),
    },
    {
      id: 'content-open-inspector',
      groupLabel: t('palette.group.content'),
      label: t('cmd.contentOpenInspector'),
      keywords: buildBilingualKeywords('cmd.contentOpenInspector', 'content inspector edit node sidecar'),
      run: () => {
        setRightTab('inspector');
        dom.inspectorContentSection?.scrollIntoView?.({ block: 'nearest' });
      },
    },
    {
      id: 'browse-assets',
      groupLabel: gTransport,
      label: t('cmd.browseAssets'),
      keywords: buildBilingualKeywords('cmd.browseAssets', 'assets foley sfx poses actions svg media'),
      run: () => {
        if (state.activeLeftTab !== 'assets' || dom.leftDrawer?.hidden) {
          setLeftTab('assets');
        }
        dom.assetsSearchInput?.focus();
      },
    },
    {
      id: 'render-png',
      groupLabel: gExport,
      label: t('cmd.renderPng'),
      keywords: buildBilingualKeywords('cmd.renderPng', 'render png thumbnail'),
      run: () => dom.renderThumbBtn?.click(),
    },
    {
      id: 'export-mp4',
      groupLabel: gExport,
      label: t('cmd.exportMp4'),
      keywords: buildBilingualKeywords('cmd.exportMp4', 'export render mp4 video'),
      run: () => dom.renderMp4Btn?.click(),
    },
    {
      id: 'export-timings',
      groupLabel: gExport,
      label: t('cmd.exportTimings'),
      keywords: buildBilingualKeywords('cmd.exportTimings', 'export timings json'),
      run: () => dom.exportTimingsBtn?.click(),
    },
    {
      id: 'export-excalidraw',
      groupLabel: gExport,
      label: t('cmd.exportExcalidraw'),
      keywords: buildBilingualKeywords('cmd.exportExcalidraw', 'export excalidraw'),
      run: () => dom.exportBtn?.click(),
    },
    {
      id: 'import-excalidraw',
      groupLabel: gExport,
      label: t('cmd.importExcalidraw'),
      keywords: buildBilingualKeywords('cmd.importExcalidraw', 'import excalidraw'),
      run: () => dom.importBtn?.click(),
    },
  ];

  if (getDesktopToken()) {
    commands.push({
      id: 'open-scene',
      groupLabel: gExport,
      label: t('cmd.openScene'),
      keywords: buildBilingualKeywords('cmd.openScene', 'desktop open scene'),
      run: () => dom.openSceneBtn?.click(),
    });
  }

  if (dom.sceneSwitcher) {
    for (const opt of Array.from(dom.sceneSwitcher.options || [])) {
      const rel = nfc(opt.value || '');
      const name = nfc(opt.textContent || rel);
      if (!rel) continue;
      commands.push({
        id: `scene:${rel}`,
        groupLabel: gScenes,
        label: t('cmd.switchScene', { name }),
        keywords: `scene switch ${name} ${rel}`,
        badge: rel === dom.sceneSwitcher.value ? t('palette.activeBadge') : '',
        run: () => {
          if (dom.sceneSwitcher) {
            dom.sceneSwitcher.value = rel;
            dom.sceneSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
          }
        },
      });
    }
  }

  return commands;
}

function pausePlayback() {
  state.playToken += 1;
  state.isPlaying = false;
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.player) {
    try {
      state.player.pause();
    } catch {
      // ignore pause errors
    }
  }
  updatePlayButtonUi();
}

function startPlayback() {
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  if (maxFrame === 0) {
    state.currentFrame = 0;
    renderCurrentFrame();
    pausePlayback();
    return;
  }

  if (state.currentFrame >= maxFrame) {
    state.currentFrame = 0;
    renderCurrentFrame();
  }

  state.playToken += 1;
  const token = state.playToken;
  const targetSceneVersion = state.sceneVersion;
  const fps = state.fps > 0 ? state.fps : 60;
  state.isPlaying = true;
  state.playStartFrame = state.currentFrame;
  updatePlayButtonUi();

  // Strictly inside user click gesture
  let playerReady = false;
  try {
    ensurePlayerInGesture();
    playerReady = true;
  } catch {
    playerReady = false;
  }

  state.playStartPerfMs = performance.now();

  if (playerReady) {
    if (state.audioPreparedVersion === targetSceneVersion) {
      try {
        state.player.play(state.playStartFrame, { unit: 'frame', fps });
      } catch {
        // ignore audio start failure
      }
    } else {
      ensureAudioGraphPrepared()
        .then((ok) => {
          if (!ok || !state.isPlaying || token !== state.playToken || state.sceneVersion !== targetSceneVersion) {
            return;
          }
          const startOffsetSec = (state.playStartFrame / fps) + Math.max(0, (performance.now() - state.playStartPerfMs) / 1000);
          if (startOffsetSec >= state.durationInFrames / fps) {
            return;
          }
          try {
            state.player.play(startOffsetSec, { unit: 'seconds', fps });
          } catch {
            // ignore audio start failure
          }
        })
        .catch(() => {});
    }
  }

  const tick = (now) => {
    if (!state.isPlaying || token !== state.playToken) return;
    const tickFps = state.fps > 0 ? state.fps : 60;
    const elapsedSec = Math.max(0, (now - state.playStartPerfMs) / 1000);
    const nextFrame = clampInt(state.playStartFrame + Math.floor(elapsedSec * tickFps), 0, maxFrame);

    if (nextFrame !== state.currentFrame) {
      state.currentFrame = nextFrame;
      renderCurrentFrame();
    }

    if (nextFrame >= maxFrame) {
      if (state.loopPlayback) {
        state.playStartFrame = 0;
        state.playStartPerfMs = now;
        state.currentFrame = 0;
        renderCurrentFrame();
        if (state.player && state.audioPreparedVersion === targetSceneVersion) {
          try {
            state.player.play(0, { unit: 'frame', fps: tickFps });
          } catch {
            // ignore audio loop restart failure
          }
        }
        state.rafId = requestAnimationFrame(tick);
        return;
      }
      pausePlayback();
      return;
    }

    state.rafId = requestAnimationFrame(tick);
  };

  state.rafId = requestAnimationFrame(tick);
}

function hasNodeType(node, typeName, visited = new WeakSet()) {
  if (!node || visited.has(node)) return false;
  visited.add(node);
  const t = node.constructor?.name || node.type || '';
  if (t === typeName) return true;
  if (node._planeNodes instanceof Map) {
    for (const pNode of node._planeNodes.values()) {
      if (hasNodeType(pNode, typeName, visited)) return true;
    }
  }
  if (Array.isArray(node.children)) {
    return node.children.some((c) => hasNodeType(c, typeName, visited));
  }
  return false;
}

async function preloadFontsForScene(stage) {
  if (!document.fonts) return;
  try {
    const loads = [];
    if (typeof document.fonts.load === 'function') {
      const vnSample = 'Abc 0123 Ước lượng Đạo hàm Tiếng Việt';
      loads.push(
        document.fonts.load('400 16px "Be Vietnam Pro"', vnSample).catch(() => {}),
        document.fonts.load('600 16px "Be Vietnam Pro"', vnSample).catch(() => {}),
        document.fonts.load('700 16px "Be Vietnam Pro"', vnSample).catch(() => {}),
        document.fonts.load('400 16px "JetBrains Mono"', 'Abc 0123').catch(() => {}),
      );
      if (hasNodeType(stage?.root, 'MathExpr') || hasNodeType(stage?.hud, 'MathExpr')) {
        loads.push(
          document.fonts.load('400 16px "KaTeX_Main"', '123+x=0').catch(() => {}),
          document.fonts.load('italic 16px "KaTeX_Math"', 'xyzabc').catch(() => {}),
          document.fonts.load('400 16px "KaTeX_Size1"', '()').catch(() => {}),
        );
      }
    }
    if (loads.length > 0) {
      await Promise.all(loads);
    }
    await document.fonts.ready;
  } catch {
    // ignore font preload error
  }
}

function extractClientSpatialWorld(stage, timeline, metaSpatial) {
  const zones = Array.isArray(metaSpatial?.zones) && metaSpatial.zones.length > 0
    ? metaSpatial.zones.map((z) => ({ ...z }))
    : [];
  if (zones.length === 0 && stage?.root?.children) {
    for (const ch of stage.root.children) {
      if (ch?.meta?.spatialZone || ch?.meta?.worldFrame) {
        zones.push({
          id: nfc(ch.id),
          label: nfc(ch.meta?.label || ch.id),
          x: Number.isFinite(ch.x) ? ch.x : 0,
          y: Number.isFinite(ch.y) ? ch.y : 0,
          width: Number.isFinite(ch.meta?.width) ? ch.meta.width : state.width,
          height: Number.isFinite(ch.meta?.height) ? ch.meta.height : state.height,
          zoom: Number.isFinite(ch.meta?.zoom) ? ch.meta.zoom : 1,
          accentColor: ch.meta?.accentColor ?? null,
        });
      }
    }
  }
  const rawWps = stage?.meta?.cameraJourney?.waypoints
    ?? stage?.meta?.fremionSpatialWorld?.waypoints
    ?? metaSpatial?.waypoints
    ?? [];
  const waypoints = Array.isArray(rawWps) ? rawWps.map((w) => ({ ...w })) : [];
  return {
    zones,
    waypoints,
    overviewCamera: metaSpatial?.overviewCamera ?? null,
  };
}

function applyLayoutToStage(stage, timeline, layout, { isBaseReset = false, preserveMissingCamera3d = false } = {}) {
  if (!stage || !layout || typeof layout !== 'object') return;
  const nodesMap = layout.nodes && typeof layout.nodes === 'object' ? layout.nodes : {};
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const keys = [nfc(node.id), nfc(node.meta?.fremion?.nodeId)].filter(Boolean);
    let matchedPatch = null;
    for (const k of keys) {
      if (Object.hasOwn(nodesMap, k)) {
        matchedPatch = nodesMap[k];
        break;
      }
    }
    if (matchedPatch && typeof matchedPatch === 'object') {
      for (const prop of ['x', 'y', 'scaleX', 'scaleY', 'rotation']) {
        if (Number.isFinite(matchedPatch[prop])) {
          node[prop] = matchedPatch[prop];
          if (node._initialState && typeof node._initialState === 'object') {
            node._initialState[prop] = matchedPatch[prop];
          }
        }
      }
      if (node.camera3d && typeof node.camera3d === 'object') {
        if (matchedPatch.camera3d && typeof matchedPatch.camera3d === 'object') {
          const nearClip = Number.isFinite(node.camera3d.nearClip) ? node.camera3d.nearClip : 0.25;
          const camEntries = [];
          for (const cProp of ['phi', 'theta', 'gamma', 'zoom', 'distance']) {
            if (Number.isFinite(matchedPatch.camera3d[cProp])) {
              const cVal = matchedPatch.camera3d[cProp];
              if (cProp === 'zoom' && cVal <= 0) continue;
              if (cProp === 'distance' && cVal <= nearClip) continue;
              node.camera3d[cProp] = cVal;
              if (node.camera3d._initialState && typeof node.camera3d._initialState === 'object') {
                node.camera3d._initialState[cProp] = cVal;
              }
              if (node._initialCamera3d && typeof node._initialCamera3d === 'object') {
                node._initialCamera3d[cProp] = cVal;
              }
              if (node._initialState && typeof node._initialState === 'object') {
                node._initialState[cProp] = cVal;
              }
              camEntries.push([cProp, cVal]);
            }
          }
          if (!isBaseReset && camEntries.length > 0 && typeof node.addUpdater === 'function') {
            node.addUpdater((n) => {
              if (!n?.camera3d) return;
              for (let i = 0; i < camEntries.length; i++) {
                n.camera3d[camEntries[i][0]] = camEntries[i][1];
              }
            }, { priority: -1e9, id: SIDECAR_CAMERA3D_UPDATER_ID });
          } else if (isBaseReset || (!preserveMissingCamera3d && camEntries.length === 0)) {
            node.removeUpdater?.(SIDECAR_CAMERA3D_UPDATER_ID);
          }
        } else if (isBaseReset || !preserveMissingCamera3d) {
          node.removeUpdater?.(SIDECAR_CAMERA3D_UPDATER_ID);
        }
      }
      node.invalidateBounds?.();
    } else if (node.camera3d && (isBaseReset || !preserveMissingCamera3d)) {
      node.removeUpdater?.(SIDECAR_CAMERA3D_UPDATER_ID);
    }
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);

  const wpMap = layout.waypoints && typeof layout.waypoints === 'object' ? layout.waypoints : {};
  const wpLists = [
    stage?.meta?.cameraJourney?.waypoints,
    stage?.meta?.fremionSpatialWorld?.waypoints,
    stage?.meta?.spatialWorld?.waypoints,
    state.spatialWorld?.waypoints,
  ];
  for (const list of wpLists) {
    if (!Array.isArray(list)) continue;
    for (const wp of list) {
      if (!wp || !wp.id) continue;
      const patch = Object.hasOwn(wpMap, nfc(wp.id)) ? wpMap[nfc(wp.id)] : null;
      if (!patch) continue;
      if (Number.isFinite(patch.x)) wp.x = patch.x;
      if (Number.isFinite(patch.y)) wp.y = patch.y;
      if (Number.isFinite(patch.zoom) && patch.zoom > 0.05 && patch.zoom <= 10) wp.zoom = patch.zoom;
      if (Number.isFinite(patch.rotation)) wp.rotation = patch.rotation;
    }
  }
  if (timeline && stage?.camera && Array.isArray(timeline.tweens)) {
    const camTweens = timeline.tweens.filter((tw) => tw.target === stage.camera);
    camTweens.forEach((tw, idx) => {
      const key = nfc(tw.label || `wp_${String(idx + 1).padStart(2, '0')}`);
      const patch = Object.hasOwn(wpMap, key) ? wpMap[key] : null;
      if (!patch) return;
      if (Number.isFinite(patch.x) && tw.props.x !== undefined) tw.props.x = patch.x;
      if (Number.isFinite(patch.y) && tw.props.y !== undefined) tw.props.y = patch.y;
      if (Number.isFinite(patch.zoom) && tw.props.zoom !== undefined) tw.props.zoom = patch.zoom;
      if (Number.isFinite(patch.rotation) && tw.props.rotation !== undefined) tw.props.rotation = patch.rotation;
    });
  }
  timeline?.bake?.();
}

function loadActiveScene(opts = {}) {
  const version = opts?.version !== undefined ? opts.version : state.lastOpenedSceneVersion;
  const p = _loadActiveSceneImpl(opts);
  state.activeSceneLoadPromise = p;
  state.activeSceneLoadVersion = version;
  p.finally(() => {
    if (state.activeSceneLoadPromise === p) {
      state.activeSceneLoadPromise = null;
    }
  }).catch(() => {});
  return p;
}

async function _loadActiveSceneImpl({ preserveFrame = true } = {}) {
  const loadSeq = ++state.loadSeq;
  state.contentApplySeq += 1;
  state.pendingLocalContentVersions.clear();
  state.activeContentApplyVersions.clear();
  document.documentElement.dataset.fmReady = 'false';
  pausePlayback();
  try {
    state.player?.stop();
  } catch {
    // ignore stop errors
  }

  const res = await fetch('/api/scene', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to fetch /api/scene: HTTP ${res.status}`);
  }
  const meta = await res.json();
  if (loadSeq !== state.loadSeq) return;

  const modUrl = `${meta.moduleUrl || '/api/scene-module'}${meta.moduleUrl?.includes('?') ? '&' : '?'}t=${loadSeq}`;
  const mod = await import(modUrl);
  if (loadSeq !== state.loadSeq) return;

  const sceneDef = normalizeSceneModule(mod);

  const width = Number.isFinite(sceneDef.width) && sceneDef.width > 0 ? sceneDef.width : (meta.width || 1920);
  const height = Number.isFinite(sceneDef.height) && sceneDef.height > 0 ? sceneDef.height : (meta.height || 1080);
  const fps = Number.isFinite(sceneDef.fps) && sceneDef.fps > 0 ? sceneDef.fps : (meta.fps || 60);
  const durationInFrames = Number.isInteger(sceneDef.durationInFrames) && sceneDef.durationInFrames >= 1
    ? sceneDef.durationInFrames
    : (meta.durationInFrames || 1);
  const id = nfc(sceneDef.id || meta.id || 'fremion_scene');

  state.sceneMeta = meta;
  const nextBoardRel = nfc(meta.relPath || '');
  const sceneChanged = state.lastBoardSceneRelPath !== null && state.lastBoardSceneRelPath !== nextBoardRel;
  state.lastBoardSceneRelPath = nextBoardRel;
  if (sceneChanged) {
    state.boardCanvas?.resetForScene();
  }
  if (Object.hasOwn(meta, 'boardError')) {
    state.boardError = meta.boardError ?? null;
  }
  if (state.boardError) {
    state.boardCanvas?.setCorruptedError(state.boardError);
  } else if (state.workspaceMode === 'board') {
    state.boardCanvas?.refresh({ fitIfEmpty: sceneChanged }).catch(() => {});
  }
  state.width = width;
  state.height = height;
  state.fps = fps;
  state.durationInFrames = durationInFrames;
  state.sceneVersion = meta.version ?? loadSeq;
  state.audioPreparedVersion = null;
  state.audioPreparingVersion = 0;
  state.audioPreparePromise = null;
  state.layoutSidecar = meta.layoutSidecar
    ? {
        version: 1,
        nodes: { ...(meta.layoutSidecar.nodes || {}) },
        waypoints: { ...(meta.layoutSidecar.waypoints || {}) },
      }
    : { version: 1, nodes: {}, waypoints: {} };

  applyProxyCanvasDimensions();
  dom.sceneTitle.textContent = id;
  dom.sceneMeta.textContent = `${width}×${height} · ${fps}fps · ${durationInFrames}f`;
  updateStageScale();

  dom.mathLayer.textContent = '';

  const comp = new Composition({
    ...sceneDef,
    id,
    width,
    height,
    fps,
    durationInFrames,
  });
  const timeline = new Timeline({
    fps,
    seed: 1337,
    duration: durationInFrames / fps,
  });
  const audio = createTimelineAudioBridge(timeline);

  const compCtx = await comp.setup(sceneDef.defaultProps ?? {}, {
    timeline,
    audio,
    mathLayer: dom.mathLayer,
    readyOptions: { checkFonts: true, checkMedia: true },
  });
  if (loadSeq !== state.loadSeq) return;

  state.timelineEditor?.closePopover?.({ restoreFocus: false, force: true });
  state.contentEditor?.closeAddModal?.({ restoreFocus: false, force: true });
  state.baseTimingsSnapshot = typeof timeline.captureTimingSnapshot === 'function'
    ? timeline.captureTimingSnapshot()
    : null;
  state.baseMarkerNames = new Set(
    typeof timeline.listMarkers === 'function'
      ? timeline.listMarkers().map((m) => nfc(m?.name ?? '').trim()).filter(Boolean)
      : [],
  );
  state.baseBeatIds = new Set(
    timeline.beats instanceof Map
      ? Array.from(timeline.beats.values()).map((b) => nfc(b?.id ?? '').trim()).filter(Boolean)
      : [],
  );
  state.baseChapterTitles = new Set(
    Array.isArray(timeline.chapters)
      ? timeline.chapters.map((c) => nfc(c?.title ?? '').trim()).filter(Boolean)
      : [],
  );
  state.timingsSidecar = meta.timingsSidecar ? clonePlainJson(meta.timingsSidecar) : null;

  if (meta.timingsSidecar) {
    try {
      timeline.loadTimings(meta.timingsSidecar);
    } catch (err) {
      setStatus(`Timings sidecar error: ${err?.message || 'invalid'}`, true);
    }
  }

  state.comp = comp;
  state.compCtx = compCtx;
  if (!preserveFrame) {
    state.gizmo?.clearSelection?.();
    if (dom.gizmoReadout && !state.gizmo?.selected) {
      dom.gizmoReadout.textContent = t('inspector.gizmoHint');
    }
  }
  state.characterOverrides.clear();
  state.trackerOverrides.clear();
  state.previewCamera3dOverrides.clear();
  state.orbitPreDragSnap = null;
  state.previewCharacterSlot = null;
  state.discoveredTrackers = discoverValueTrackers(compCtx.stage, timeline, compCtx, comp);
  state.spatialWorld = extractClientSpatialWorld(compCtx.stage, timeline, meta.spatialWorld);
  // Capture pristine pre-content, pre-layout transforms (canonical order: timings -> content -> layout)
  const baseNodes = {};
  const walkBase = (n, seen = new WeakSet()) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    if (n.id && n.id !== 'stage_root' && n.id !== 'stage_hud') {
      const entry = {
        x: Number.isFinite(n.x) ? n.x : 0,
        y: Number.isFinite(n.y) ? n.y : 0,
        scaleX: Number.isFinite(n.scaleX) ? n.scaleX : 1,
        scaleY: Number.isFinite(n.scaleY) ? n.scaleY : 1,
        rotation: Number.isFinite(n.rotation) ? n.rotation : 0,
      };
      if (n.camera3d && typeof n.camera3d === 'object') {
        entry.camera3d = {
          phi: Number.isFinite(n.camera3d.phi) ? n.camera3d.phi : 1.134,
          theta: Number.isFinite(n.camera3d.theta) ? n.camera3d.theta : -0.7854,
          gamma: Number.isFinite(n.camera3d.gamma) ? n.camera3d.gamma : 0,
          zoom: Number.isFinite(n.camera3d.zoom) ? n.camera3d.zoom : 1,
          distance: Number.isFinite(n.camera3d.distance) ? n.camera3d.distance : 12,
        };
      }
      baseNodes[nfc(n.id)] = entry;
    }
    if (n._planeNodes instanceof Map) {
      for (const pn of n._planeNodes.values()) walkBase(pn, seen);
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walkBase(ch, seen);
    }
  };
  walkBase(compCtx.stage.root);
  walkBase(compCtx.stage.hud);
  const baseWaypoints = {};
  for (const wp of state.spatialWorld?.waypoints || []) {
    if (wp?.id) {
      baseWaypoints[nfc(wp.id)] = {
        x: wp.x,
        y: wp.y,
        zoom: wp.zoom,
        rotation: wp.rotation,
      };
    }
  }
  state.baseLayoutDefaults = { version: 1, nodes: baseNodes, waypoints: baseWaypoints };

  state.contentSidecar = meta.contentSidecar ?? null;
  state.contentSvgXmlBySrc = {};
  state.editability = meta.editability ?? null;
  if (state.contentSidecar) {
    try {
      const svgXmlBySrc = await preloadBrowserContentSvgs(state.contentSidecar);
      if (loadSeq !== state.loadSeq) return;
      state.contentSvgXmlBySrc = svgXmlBySrc;
      applyContentSidecar(compCtx.stage, timeline, state.contentSidecar, { svgXmlBySrc });
    } catch (err) {
      setStatus(t('content.errContentSidecar', { error: err?.message || 'invalid' }), true);
    }
  }

  applyLayoutToStage(compCtx.stage, timeline, state.layoutSidecar);

  const maxFrame = Math.max(0, durationInFrames - 1);
  state.currentFrame = preserveFrame ? clampInt(state.currentFrame, 0, maxFrame) : 0;

  if (state.characterPanel) {
    state.characterPanel.refresh({ stage: compCtx.stage, timeline });
    await state.characterPanel.loadLibrary().catch(() => {});
    if (loadSeq !== state.loadSeq) return;
    state.characterPanel.refresh({ stage: compCtx.stage, timeline });
  }
  syncCharacterDirectorSectionUi(detectStickCharacterRigs(compCtx.stage).length, {
    resetOverrides: !preserveFrame,
  });

  if (sceneChanged) {
    state.cameraPanel?.resetForSceneSwitch?.();
    state.motionPanel?.resetForSceneSwitch?.();
    state.vfxGraphPanel?.resetForSceneSwitch?.();
  }
  renderMarkers();
  renderCurrentFrame();

  await preloadFontsForScene(compCtx.stage);
  if (loadSeq !== state.loadSeq) return;

  invalidateTreeBounds(compCtx.stage.root);
  invalidateTreeBounds(compCtx.stage.hud);
  syncSceneDurationFromTimeline();
  renderMarkers();
  state.curveEditor?.refreshTweens();
  state.minimap?.resize();
  if (state.player) {
    ensureAudioGraphPrepared().catch(() => {});
  }
  updateMasteringReadout();
  renderCurrentFrame();
  await refreshWaveformPeaks();
  if (loadSeq !== state.loadSeq) return;

  state.proposalPreview = null;
  if (!preserveFrame) {
    state.collabPanel?.resetSceneState();
    state.collabState = null;
    refreshCollabState().catch(() => {});
  } else {
    state.collabPanel?.clearPreview({ silent: true });
  }
  if (state.sceneMeta?.relPath) {
    state.projectHub?.cacheSceneMeta(state.sceneMeta.relPath, {
      width: state.width,
      height: state.height,
      fps: state.fps,
      durationInFrames: state.durationInFrames,
    });
  }
  await Promise.all([
    state.objectWorkspace?.loadWorkspace?.({ sceneKey: state.sceneMeta?.relPath || state.sceneMeta?.id || '' }).catch(() => {}),
    state.designSystemPanel?.load?.().catch(() => {}),
    state.cameraPanel?.load?.().catch(() => {}),
    state.motionPanel?.load?.().catch(() => {}),
    state.vfxGraphPanel?.load?.().catch(() => {}),
    state.dockLayout?.load?.().catch(() => {}),
  ]);
  if (loadSeq !== state.loadSeq) return;
  state.compositionGuides?.syncFromWorkspace?.();
  if (state.motionPanel?.isWorkspaceActive) {
    state.motionPanel.toggleOverlay(true);
    state.motionPanel.autoFrameActiveRig();
  }
  state.projectHub?.onSceneLoaded?.({ preserveFrame });
  state.contentEditor?.setSelectedNode?.(state.gizmo?.selected?.kind === 'node' ? state.gizmo.selected.id : null);
  state.contentEditor?.refresh?.({ force: true, resetDirty: true });
  state.collabPanel?.scheduleHumanPresence({ status: 'idle', immediate: true });
  setStatusKey('status.loadedScene', { id });
  document.documentElement.dataset.fmReady = 'true';
}

function applyTimelineMetaUpdate(meta) {
  if (!meta || typeof meta !== 'object') return;
  const tl = state.compCtx?.timeline;
  const prevVersion = state.sceneVersion;
  state.sceneMeta = state.sceneMeta && typeof state.sceneMeta === 'object'
    ? { ...state.sceneMeta, ...meta }
    : { ...meta };
  if (typeof meta.version === 'number') {
    state.sceneVersion = meta.version;
  }
  if (Number.isFinite(meta.fps) && meta.fps > 0) {
    state.fps = meta.fps;
  }

  if (tl && typeof meta.version === 'number' && meta.version > prevVersion) {
    state.audioPreparedVersion = null;
    const nextSidecar = (meta.timings && typeof meta.timings === 'object')
      ? meta.timings
      : ((meta.timingsSidecar && typeof meta.timingsSidecar === 'object') ? meta.timingsSidecar : null);
    if (nextSidecar) {
      state.timingsSidecar = clonePlainJson(nextSidecar);
    }
    if (meta.version !== state.lastLocalCommitVersion) {
      if (nextSidecar && state.baseTimingsSnapshot && typeof tl.restoreTimingSnapshot === 'function') {
        tl.restoreTimingSnapshot(state.baseTimingsSnapshot);
        if (state.compCtx?.stage) {
          const gDoc = state.vfxGraphPanel?.getGraphDoc?.() ?? null;
          const cDoc = state.vfxGraphPanel?.getCompositorDoc?.() ?? null;
          applyAllSidecarsToScene(state.compCtx.stage, tl, {
            timings: clonePlainJson(nextSidecar),
            content: state.contentSidecar ?? null,
            designSystem: state.designSystemDoc ?? null,
            layout: state.layoutSidecar ?? null,
            graph: gDoc && (gDoc.enabled || state.compCtx.stage._graphState) ? gDoc : null,
            compositor: cDoc && (cDoc.enabled || state.compCtx.stage._compositorState) ? cDoc : null,
            contentSvgXmlBySrc: state.contentSvgXmlBySrc ?? {},
          }, {
            frame: state.currentFrame,
            sceneFps: state.fps,
            applyGraph: applyGraphSidecar,
            applyCompositor: applyCompositorSidecar,
            validate: false,
          });
          if (gDoc && !gDoc.enabled && state.compCtx.stage._graphState) {
            delete state.compCtx.stage._graphState;
          }
          if (cDoc && !cDoc.enabled && state.compCtx.stage._compositorState) {
            delete state.compCtx.stage._compositorState;
          }
        } else {
          tl.loadTimings(clonePlainJson(nextSidecar));
        }
        state.objectWorkspace?.applyNodeStatesToStage?.();
        tl.bake();
      } else {
        if (meta.markerOp && typeof meta.markerOp.markerName === 'string' && Number.isFinite(meta.markerOp.time)) {
          tl.updateMarker(meta.markerOp.markerName, meta.markerOp.time, {
            ripple: Boolean(meta.markerOp.ripple),
            upsert: true,
          });
        }
        if (Number.isFinite(meta.durationSec) && meta.durationSec > 0) {
          tl.durationOverride = Math.max(tl.durationOverride ?? 0, meta.durationSec);
        }
        tl.loadTimings({
          ...(Number.isFinite(meta.fps) && meta.fps > 0 ? { fps: meta.fps } : {}),
          ...(Array.isArray(meta.markers) ? { replaceMarkers: true } : {}),
          ...(Array.isArray(meta.beats) ? { replaceBeats: true } : {}),
          ...(Array.isArray(meta.chapters) ? { replaceChapters: true } : {}),
          markers: meta.markers ?? [],
          beats: meta.beats ?? [],
          chapters: meta.chapters ?? [],
          tweens: meta.tweens ?? [],
          ...(Array.isArray(meta.voiceTracks) ? { voiceTracks: meta.voiceTracks } : {}),
        });
      }
    }
    syncSceneDurationFromTimeline();
    renderMarkers();
    state.curveEditor?.refreshTweens();
    renderCurrentFrame();
  }
  refreshWaveformPeaks();
}

function initStudioControllers() {
  if (dom.waveformCanvas && dom.waveformMarkerTrack && !state.waveform) {
    state.waveform = new WaveformStripController({
      canvas: dom.waveformCanvas,
      markerTrack: dom.waveformMarkerTrack,
      getDurationSec: () => Math.max(1e-6, state.compCtx?.timeline?.getDuration?.() ?? (state.durationInFrames / Math.max(1, state.fps))),
      getFps: () => state.fps,
      getCurrentFrame: () => state.currentFrame,
      getDurationInFrames: () => state.durationInFrames,
      getRippleMode: () => state.rippleMode,
      onMarkersRendered: () => state.collabPanel?.renderTimelinePins(),
      onSeek: (targetFrame) => {
        if (state.isPlaying) pausePlayback();
        if (targetFrame !== state.currentFrame) {
          seekToFrame(targetFrame);
        }
      },
      onMarkerStart: () => {
        const tl = state.compCtx?.timeline;
        state.markerDragEditBefore = captureEditSnapshot();
        state.markerDragSnapshot = tl ? tl.captureTimingSnapshot() : null;
      },
      onMarkerDrag: (name, snappedTime, effectiveRipple) => {
        const tl = state.compCtx?.timeline;
        if (!tl) return;
        try {
          if (state.markerDragSnapshot) {
            tl.restoreTimingSnapshot(state.markerDragSnapshot);
          }
          tl.updateMarker(name, snappedTime, { ripple: effectiveRipple, upsert: true });
          tl.bake();
          if (effectiveRipple) {
            state.audioPreparedVersion = null;
          }
          syncSceneDurationFromTimeline();
          renderCurrentFrame();
        } catch (err) {
          if (state.markerDragSnapshot) {
            tl.restoreTimingSnapshot(state.markerDragSnapshot);
            tl.bake();
            syncSceneDurationFromTimeline();
            renderCurrentFrame();
          }
          setStatus(`Marker drag error: ${err?.message || 'error'}`, true);
        }
      },
      onMarkerCommit: async (name, snappedTime, effectiveRipple) => {
        const tl = state.compCtx?.timeline;
        if (!tl) return;
        const preDrag = state.markerDragSnapshot;
        const beforeSnap = state.markerDragEditBefore ?? captureEditSnapshot();
        state.markerDragSnapshot = null;
        state.markerDragEditBefore = null;
        try {
          if (preDrag) {
            tl.restoreTimingSnapshot(preDrag);
          }
          tl.updateMarker(name, snappedTime, { ripple: effectiveRipple, upsert: true });
          tl.bake();
          syncSceneDurationFromTimeline();
          if (effectiveRipple) {
            state.audioPreparedVersion = null;
          }
          renderMarkers();
          renderCurrentFrame();

          const res = await fetch('/api/timeline/markers', {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify({ markerName: name, time: snappedTime, ripple: effectiveRipple }),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            if (preDrag) {
              tl.restoreTimingSnapshot(preDrag);
              tl.bake();
              syncSceneDurationFromTimeline();
              renderMarkers();
              renderCurrentFrame();
            }
            setStatusKey('status.markerSyncFailed', { error: errJson.error || res.status }, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          if (data.timingsSidecar && typeof data.timingsSidecar === 'object') {
            state.timingsSidecar = clonePlainJson(data.timingsSidecar);
          } else if (data.timings && typeof data.timings === 'object') {
            state.timingsSidecar = clonePlainJson(data.timings);
          }
          state.sceneMeta = {
            ...(state.sceneMeta || {}),
            version: data.version,
            durationSec: data.durationSec,
            durationInFrames: data.durationInFrames,
            markers: data.markers,
            beats: data.beats,
            chapters: data.chapters,
            tweens: data.tweens,
            timingsSidecar: state.timingsSidecar,
          };
          pushUndoEntry(`Marker ${name}`, beforeSnap, captureEditSnapshot(), 'marker');
          if (effectiveRipple) {
            state.audioPreparedVersion = null;
          }
          syncSceneDurationFromTimeline();
          renderMarkers();
          state.curveEditor?.refreshTweens();
          state.timelineEditor?.refresh?.();
          renderCurrentFrame();
          await refreshWaveformPeaks();
          setStatusKey('status.markerUpdated', { name, time: snappedTime.toFixed(2), ripple: effectiveRipple ? 'on' : 'off' });
        } catch (err) {
          if (preDrag) {
            tl.restoreTimingSnapshot(preDrag);
            tl.bake();
            syncSceneDurationFromTimeline();
            renderMarkers();
            renderCurrentFrame();
          }
          setStatusKey('status.markerCommitFailed', { error: err?.message || 'error' }, true);
        }
      },
    });
  }

  if (dom.curvePopover && dom.curveEditorBtn && !state.curveEditor) {
    state.curveEditor = new CurveEditorPopover({
      popover: dom.curvePopover,
      toggleBtn: dom.curveEditorBtn,
      getTweens: () => {
        if (state.compCtx?.timeline) {
          return state.compCtx.timeline.exportTimings().tweens;
        }
        return state.sceneMeta?.tweens ?? [];
      },
      onPreviewEasing: ({ targetKey, ease }) => {
        const tl = state.compCtx?.timeline;
        if (!tl) return;
        try {
          if (!state.curvePrePreviewSnapshot) {
            state.curvePrePreviewSnapshot = captureEditSnapshot();
          }
          tl.setTweenEasing(targetKey, ease);
          tl.bake();
          renderCurrentFrame();
        } catch (err) {
          setStatus(`Easing preview error: ${err?.message || 'error'}`, true);
        }
      },
      onCommitEasing: async ({ order, choreoKey, targetKey, ease }) => {
        const tl = state.compCtx?.timeline;
        if (!tl) return;
        const beforeSnap = state.curvePrePreviewSnapshot ?? captureEditSnapshot();
        state.curvePrePreviewSnapshot = null;
        try {
          tl.setTweenEasing(targetKey, ease);
          tl.bake();
          renderCurrentFrame();

          const res = await fetch('/api/timeline/easing', {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify({ order, choreoKey, ease }),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            if (beforeSnap?.timings) {
              tl.loadTimings(clonePlainJson(beforeSnap.timings));
              tl.bake();
              renderCurrentFrame();
            }
            setStatusKey('status.easingSaveFailed', { error: errJson.error || res.status }, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          if (data.timingsSidecar && typeof data.timingsSidecar === 'object') {
            state.timingsSidecar = clonePlainJson(data.timingsSidecar);
          } else if (data.timings && typeof data.timings === 'object') {
            state.timingsSidecar = clonePlainJson(data.timings);
          }
          state.sceneMeta = {
            ...(state.sceneMeta || {}),
            version: data.version,
            tweens: data.tweens,
            timingsSidecar: state.timingsSidecar,
          };
          pushUndoEntry(`Easing ${data.tween?.easeName || 'custom'}`, beforeSnap, captureEditSnapshot(), 'easing');
          state.curveEditor?.refreshTweens();
          state.timelineEditor?.refresh?.();
          setStatusKey('status.easingUpdated', { ease: data.tween?.easeName || 'custom' });
        } catch (err) {
          if (beforeSnap?.timings) {
            tl.loadTimings(clonePlainJson(beforeSnap.timings));
            tl.bake();
            renderCurrentFrame();
          }
          setStatusKey('status.easingUpdateFailed', { error: err?.message || 'error' }, true);
        }
      },
      onStatus: (msg) => setStatus(msg),
    });
  }

  if (dom.gizmoSvg && !state.gizmo) {
    state.gizmo = new StageGizmoController({
      svg: dom.gizmoSvg,
      readoutEl: dom.gizmoReadout,
      snapBtn: dom.gizmoSnapBtn,
      orbitOverlayEl: dom.orbitGizmo,
      getEmptyHint: () => t('inspector.gizmoHint'),
      getStageContext: () => ({
        stage: state.compCtx?.stage ?? null,
        camera: state.compCtx?.stage?.camera ?? state.compCtx?.camera ?? null,
        width: state.width,
        height: state.height,
        currentFrame: state.currentFrame,
        fps: state.fps,
        waypoints: state.spatialWorld?.waypoints ?? [],
      }),
      getBaseCamera3d: (nodeId) => state.baseLayoutDefaults?.nodes?.[nfc(nodeId)]?.camera3d ?? null,
      canDragNode: (nodeId) => !state.objectWorkspace?.isNodeLocked?.(nodeId),
      onLockedDrag: () => setStatus(t('w12.obj.allLocked'), true),
      onSelectTarget: (sel) => {
        if (!sel && dom.gizmoReadout) {
          dom.gizmoReadout.textContent = t('inspector.gizmoHint');
        } else if (sel?.kind === 'waypoint') {
          state.minimap?.setSelectedWaypoint(sel.id);
        } else if (sel?.kind === 'node') {
          state.characterPanel?.setSelectedRig(sel.id);
          if (sel.routedFromChildId) {
            setStatus(`Reactive child '${sel.routedFromChildId}' routed to AlwaysRedraw '${sel.id}'`);
          }
        }
        renderInspector();
        state.contentEditor?.setSelectedNode(sel?.kind === 'node' ? sel.id : null);
        state.projectHub?.syncSelectedNode(sel?.kind === 'node' ? sel.id : null);
        state.objectWorkspace?.syncExternalSelection?.(sel?.kind === 'node' ? sel.id : null);
        state.compositionGuides?.renderOverlay?.();
        state.collabPanel?.onSelectionChanged(sel?.kind === 'node' ? sel.id : null);
      },
      onPreviewCamera3D: ({ id, camera3d, cancelled }) => {
        if (!id || !state.compCtx?.stage) return;
        const nid = nfc(id);
        if (!cancelled && state.objectWorkspace?.isNodeLocked?.(nid)) return;
        if (cancelled) {
          state.orbitPreDragSnap = null;
          state.previewCamera3dOverrides.delete(nid);
          if (state.baseLayoutDefaults) {
            applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, state.baseLayoutDefaults, { isBaseReset: true });
          }
          applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, state.layoutSidecar);
          renderCurrentFrame();
          return;
        }
        if (!state.orbitPreDragSnap) {
          state.orbitPreDragSnap = captureEditSnapshot();
        }
        if (camera3d && typeof camera3d === 'object') {
          state.previewCamera3dOverrides.set(nid, { ...camera3d });
        }
        renderCurrentFrame();
      },
      onCommitCamera3D: async ({ id, camera3d, reset }) => {
        if (!id || (!reset && !camera3d)) return;
        const nid = nfc(id);
        if (state.objectWorkspace?.isNodeLocked?.(nid)) {
          setStatus(t('w12.obj.allLocked'), true);
          return;
        }
        if (state.proposalPreview) {
          state.proposalPreview = null;
          state.collabPanel?.clearPreview({ silent: true });
        }
        const beforeSnap = state.orbitPreDragSnap ?? captureEditSnapshot();
        state.orbitPreDragSnap = null;
        state.previewCamera3dOverrides.delete(nid);

        const nextLayout = {
          version: 1,
          nodes: { ...(state.layoutSidecar?.nodes || {}) },
          waypoints: { ...(state.layoutSidecar?.waypoints || {}) },
        };
        if (reset) {
          if (nextLayout.nodes[nid] && typeof nextLayout.nodes[nid] === 'object') {
            const { camera3d: _removed, ...restNode } = nextLayout.nodes[nid];
            if (Object.keys(restNode).length > 0) {
              nextLayout.nodes[nid] = restNode;
            } else {
              delete nextLayout.nodes[nid];
            }
          }
        } else {
          const cleanCam = {};
          for (const prop of ['phi', 'theta', 'gamma', 'zoom', 'distance']) {
            if (Number.isFinite(camera3d[prop])) {
              cleanCam[prop] = camera3d[prop];
            }
          }
          nextLayout.nodes[nid] = {
            ...(nextLayout.nodes[nid] || {}),
            camera3d: cleanCam,
          };
        }
        try {
          const res = await fetch('/api/sidecar', {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify({ layout: nextLayout }),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            if (state.baseLayoutDefaults) {
              applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
            }
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.layoutSidecar);
            renderCurrentFrame();
            setStatus(`3D orbit save failed: ${errJson.error || res.status}`, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          state.layoutSidecar = data.layout;
          if (state.baseLayoutDefaults) {
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
          }
          applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, data.layout);
          pushUndoEntry(
            reset ? `Reset Orbit 3D ${nid}` : `Orbit 3D ${nid}`,
            beforeSnap,
            captureEditSnapshot(),
            'layout',
            { serverSynced: Boolean(data.historyEntry), historyEntryId: data.historyEntry?.id ?? null },
          );
          renderCurrentFrame();
          setStatus(`${reset ? 'Reset' : 'Saved'} 3D orbit (${nid})`);
        } catch (err) {
          if (state.baseLayoutDefaults) {
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
          }
          applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.layoutSidecar);
          renderCurrentFrame();
          setStatus(`3D orbit commit error: ${err?.message || 'error'}`, true);
        }
      },
      onPreviewCharacterIk: ({ id, limb, localPt, worldPt, ikTargets, headLookAt, cancelled }) => {
        if (!id) return;
        if (!cancelled && state.objectWorkspace?.isNodeLocked?.(id)) return;
        if (!cancelled && !state.gizmoIkPreDragSnap) {
          state.gizmoIkPreDragSnap = captureEditSnapshot();
        }
        const ov = getOrCreateCharacterOverride(id);
        const UNSET = Symbol.for('fremion.unsetHeadLook');
        if (cancelled) {
          state.gizmoIkPreDragSnap = null;
          if (limb === 'headLookAt') {
            const hadPrev = Object.hasOwn(ov, '_preDragHeadLook');
            const prev = ov._preDragHeadLook;
            delete ov._preDragHeadLook;
            if (hadPrev) {
              if (prev === UNSET) {
                delete ov.headLookAt;
              } else {
                ov.headLookAt = prev ? { ...prev } : prev;
              }
            } else if (headLookAt) {
              ov.headLookAt = { ...headLookAt };
            } else {
              delete ov.headLookAt;
            }
          } else if (ikTargets && typeof ikTargets === 'object') {
            const restored = {};
            let any = false;
            for (const l of ['handL', 'handR', 'footL', 'footR']) {
              if (ikTargets[l]) {
                restored[l] = { ...ikTargets[l] };
                any = true;
              }
            }
            if (any) {
              ov.ikTargets = restored;
            } else {
              delete ov.ikTargets;
            }
          } else if (limb) {
            if (ov.ikTargets) {
              delete ov.ikTargets[limb];
              if (Object.keys(ov.ikTargets).length === 0) delete ov.ikTargets;
            }
          }
        } else if (limb) {
          if (limb === 'headLookAt') {
            if (!Object.hasOwn(ov, '_preDragHeadLook')) {
              ov._preDragHeadLook = Object.hasOwn(ov, 'headLookAt')
                ? (ov.headLookAt ? { ...ov.headLookAt } : ov.headLookAt)
                : UNSET;
            }
            ov.headLookAt = worldPt ? { ...worldPt } : null;
          } else {
            ov.ikTargets = ov.ikTargets || {};
            ov.ikTargets[limb] = localPt ? { ...localPt } : null;
          }
        }
        renderCurrentFrame();
      },
      onCommitCharacterIk: ({ id, limb, localPt, worldPt }) => {
        if (!id || !limb) return;
        if (state.objectWorkspace?.isNodeLocked?.(id)) {
          state.gizmoIkPreDragSnap = null;
          setStatus(t('w12.obj.allLocked'), true);
          return;
        }
        const beforeSnap = state.gizmoIkPreDragSnap ?? captureEditSnapshot();
        state.gizmoIkPreDragSnap = null;
        const ov = getOrCreateCharacterOverride(id);
        if (limb === 'headLookAt') {
          delete ov._preDragHeadLook;
          ov.headLookAt = worldPt ? { ...worldPt } : null;
          setStatus(`IK ${id}.headLookAt -> (${safeNum(worldPt?.x, 1)}, ${safeNum(worldPt?.y, 1)})`);
        } else {
          ov.ikTargets = ov.ikTargets || {};
          ov.ikTargets[limb] = localPt ? { ...localPt } : null;
          setStatus(`IK ${id}.${limb} -> (${safeNum(localPt?.x, 1)}, ${safeNum(localPt?.y, 1)})`);
        }
        pushUndoEntry(`IK ${id}.${limb}`, beforeSnap, captureEditSnapshot(), 'character');
        renderCurrentFrame();
      },
      onPreviewTransform: ({ kind, id, patch, cancelled }) => {
        if (!state.compCtx?.stage || !patch) return;
        if (cancelled) {
          state.lastSnappedDragPatch = null;
          state.compositionGuides?.clearSmartGuides?.();
          const restoreLayout = {
            version: 1,
            nodes: kind === 'node' ? { [id]: patch } : {},
            waypoints: kind === 'waypoint' ? { [id]: patch } : {},
          };
          applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, restoreLayout, { preserveMissingCamera3d: true });
          renderCurrentFrame();
          return;
        }
        if (kind === 'node' && state.objectWorkspace?.isNodeLocked?.(id)) {
          state.lastSnappedDragPatch = null;
          return;
        }
        let nextPatch = { ...patch };
        const rawPreviewLayout = {
          version: 1,
          nodes: kind === 'node' ? { [id]: patch } : {},
          waypoints: kind === 'waypoint' ? { [id]: patch } : {},
        };
        applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, rawPreviewLayout, { preserveMissingCamera3d: true });
        if (kind === 'node' && state.compositionGuides && !state.gizmo?.snapEnabled && Number.isFinite(patch.x) && Number.isFinite(patch.y)) {
          const node = state.objectWorkspace?.findNodeById?.(id);
          if (node) {
            const cam = state.compCtx?.stage?.camera ?? state.compCtx?.camera ?? null;
            const tt = (state.currentFrame || 0) / (state.fps > 0 ? state.fps : 60);
            node.invalidateBounds?.();
            const curB = node.getScreenBounds?.(cam, state.width, state.height, tt);
            if (curB && Number.isFinite(curB.x) && Number.isFinite(curB.y)) {
              const snap = state.compositionGuides.snapBoundsDuringDrag(id, curB);
              if (snap.dx !== 0 || snap.dy !== 0) {
                const parallax = typeof node.getEffectiveParallax === 'function'
                  ? node.getEffectiveParallax()
                  : (Number.isFinite(node.parallax) ? node.parallax : 1);
                const camMat = typeof cam?.getTransformMatrix === 'function'
                  ? cam.getTransformMatrix(state.width, state.height, tt, parallax)
                  : [1, 0, 0, 1, state.width * 0.5, state.height * 0.5];
                const parent = node.parent;
                const parentMat = (parent && parent.id !== 'stage_root' && parent.id !== 'stage_hud' && typeof parent.getWorldMatrix === 'function')
                  ? parent.getWorldMatrix()
                  : null;
                const m = parentMat
                  ? [
                      camMat[0] * parentMat[0] + camMat[2] * parentMat[1],
                      camMat[1] * parentMat[0] + camMat[3] * parentMat[1],
                      camMat[0] * parentMat[2] + camMat[2] * parentMat[3],
                      camMat[1] * parentMat[2] + camMat[3] * parentMat[3],
                      camMat[0] * parentMat[4] + camMat[2] * parentMat[5] + camMat[4],
                      camMat[1] * parentMat[4] + camMat[3] * parentMat[5] + camMat[5],
                    ]
                  : camMat;
                const det = m[0] * m[3] - m[1] * m[2];
                let localDx;
                let localDy;
                if (Number.isFinite(det) && Math.abs(det) > 1e-8) {
                  localDx = (m[3] * snap.dx - m[2] * snap.dy) / det;
                  localDy = (-m[1] * snap.dx + m[0] * snap.dy) / det;
                } else {
                  const zoomScale = Number.isFinite(cam?.zoom) && cam.zoom > 0 ? cam.zoom : 1;
                  localDx = snap.dx / zoomScale;
                  localDy = snap.dy / zoomScale;
                }
                nextPatch = {
                  ...patch,
                  x: Math.round((patch.x + localDx) * 100) / 100,
                  y: Math.round((patch.y + localDy) * 100) / 100,
                };
                applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, {
                  version: 1,
                  nodes: { [id]: nextPatch },
                  waypoints: {},
                }, { preserveMissingCamera3d: true });
              }
            }
          }
          state.lastSnappedDragPatch = { kind, id, patch: nextPatch };
        } else {
          state.lastSnappedDragPatch = null;
        }
        renderCurrentFrame();
      },
      onCommitTransform: async ({ kind, id, patch }) => {
        if (!patch) return;
        const snapped = state.lastSnappedDragPatch;
        state.lastSnappedDragPatch = null;
        state.compositionGuides?.clearSmartGuides?.();
        if (kind === 'node' && state.objectWorkspace?.isNodeLocked?.(id)) {
          if (state.baseLayoutDefaults) {
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
          }
          applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.layoutSidecar);
          renderCurrentFrame();
          setStatus(t('w12.obj.allLocked'), true);
          return;
        }
        const effectivePatch = (snapped && snapped.kind === kind && snapped.id === id)
          ? { ...patch, ...snapped.patch }
          : patch;
        if (state.proposalPreview) {
          state.proposalPreview = null;
          state.collabPanel?.clearPreview({ silent: true });
        }
        const beforeSnap = captureEditSnapshot();
        const nextLayout = {
          version: 1,
          nodes: { ...(state.layoutSidecar?.nodes || {}) },
          waypoints: { ...(state.layoutSidecar?.waypoints || {}) },
        };
        if (kind === 'node') {
          nextLayout.nodes[id] = {
            ...(nextLayout.nodes[id] || {}),
            ...effectivePatch,
          };
        } else if (kind === 'waypoint') {
          nextLayout.waypoints[id] = {
            ...(nextLayout.waypoints[id] || {}),
            ...effectivePatch,
          };
        }
        try {
          const res = await fetch('/api/layout', {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify(nextLayout),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            if (state.baseLayoutDefaults) {
              applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
            }
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.layoutSidecar);
            renderCurrentFrame();
            setStatus(`Layout save failed: ${errJson.error || res.status}`, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          state.layoutSidecar = data.layout;
          if (state.baseLayoutDefaults) {
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
          }
          applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, data.layout);
          if (data.spatialWorld) {
            state.spatialWorld = extractClientSpatialWorld(
              state.compCtx?.stage,
              state.compCtx?.timeline,
              data.spatialWorld,
            );
          }
          pushUndoEntry(
            `Move ${kind}:${id}`,
            beforeSnap,
            captureEditSnapshot(),
            'layout',
            { serverSynced: Boolean(data.historyEntry), historyEntryId: data.historyEntry?.id ?? null },
          );
          renderMarkers();
          renderCurrentFrame();
          setStatus(`Saved layout (${kind}:${id})`);
        } catch (err) {
          if (state.baseLayoutDefaults) {
            applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
          }
          applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.layoutSidecar);
          renderCurrentFrame();
          setStatus(`Layout commit error: ${err?.message || 'error'}`, true);
        }
      },
    });
  }

  if (dom.dopeSheetPanel && dom.dopeSheetTracks && !state.dopeSheet) {
    state.dopeSheet = new DopeSheetController({
      container: dom.dopeSheetPanel,
      tracksEl: dom.dopeSheetTracks,
      toggleBtn: dom.dopeSheetToggleBtn,
      t,
      getDurationSec: () => Math.max(1e-6, state.compCtx?.timeline?.getDuration?.() ?? (state.durationInFrames / Math.max(1, state.fps))),
      getFps: () => state.fps,
      getCurrentFrame: () => state.currentFrame,
      getDurationInFrames: () => state.durationInFrames,
      onSeek: (targetFrame) => {
        if (state.isPlaying) pausePlayback();
        seekToFrame(targetFrame);
      },
      onSelectWaypoint: (wp) => {
        if (wp?.id) {
          state.gizmo?.selectWaypoint(wp.id);
          state.minimap?.setSelectedWaypoint(wp.id);
        }
      },
      onNudgeStart: () => {
        const tl = state.compCtx?.timeline;
        state.dopeDragEditBefore = captureEditSnapshot();
        state.dopeDragSnapshot = tl ? tl.captureTimingSnapshot() : null;
        if (state.dopeDragSnapshot && Array.isArray(tl?.actions)) {
          state.dopeDragSnapshot._actions = tl.actions.map((a) => ({
            action: a,
            start: a.start,
            end: a.end,
          }));
        }
      },
      onNudgePreview: (nudge) => {
        const tl = state.compCtx?.timeline;
        if (!tl || !nudge) return;
        if (nudge.kind === 'marker') {
          tl.updateMarker(nudge.id, nudge.time, { upsert: true, ripple: false });
        } else if (nudge.kind === 'beat') {
          const b = tl.beats.get(nfc(nudge.id));
          if (b) {
            b.start = nudge.start;
            b.end = nudge.end;
            b.duration = Math.max(0.05, b.end - b.start);
          }
        } else if (nudge.kind === 'characterAction') {
          const act = (Number.isInteger(nudge.actionOrder)
            ? tl.actions?.find((a) => a?._order === nudge.actionOrder)
            : null) ?? (Number.isInteger(nudge.actionIndex) ? tl.actions?.[nudge.actionIndex] : null);
          if (act) {
            const prevStart = Number.isFinite(act.start) ? act.start : 0;
            const stepDelta = nudge.start - prevStart;
            act.start = nudge.start;
            act.end = nudge.end;
            act.duration = Math.max(0.05, nudge.end - nudge.start);
            if (Math.abs(stepDelta) > 1e-9 && typeof act._shiftCharacterWindow === 'function') {
              act._shiftCharacterWindow(stepDelta);
            }
          }
        }
        tl.bake();
        renderCurrentFrame();
      },
      onNudgeCommit: async (nudge) => {
        const tl = state.compCtx?.timeline;
        if (!tl || !nudge) return;
        const preDrag = state.dopeDragSnapshot;
        const beforeSnap = state.dopeDragEditBefore ?? captureEditSnapshot();
        state.dopeDragSnapshot = null;
        state.dopeDragEditBefore = null;
        if (nudge.kind === 'characterAction') {
          const act = (Number.isInteger(nudge.actionOrder)
            ? tl.actions?.find((a) => a?._order === nudge.actionOrder)
            : null) ?? (Number.isInteger(nudge.actionIndex) ? tl.actions?.[nudge.actionIndex] : null);
          if (act) {
            const prevStart = Number.isFinite(act.start) ? act.start : 0;
            const stepDelta = nudge.start - prevStart;
            act.start = nudge.start;
            act.end = nudge.end;
            act.duration = Math.max(0.05, nudge.end - nudge.start);
            if (Math.abs(stepDelta) > 1e-9 && typeof act._shiftCharacterWindow === 'function') {
              act._shiftCharacterWindow(stepDelta);
            }
          }
          tl.bake();
          pushUndoEntry(`Nudge ${nfc(nudge.rigId || 'rig')} action`, beforeSnap, captureEditSnapshot(), 'characterAction');
          syncSceneDurationFromTimeline();
          renderMarkers();
          renderCurrentFrame();
          setStatus(`Nudged ${nfc(nudge.rigId || 'rig')} action -> ${nudge.start.toFixed(2)}s`);
          return;
        }
        if (nudge.kind === 'marker') {
          tl.updateMarker(nudge.id, nudge.time, { upsert: true, ripple: false });
        } else if (nudge.kind === 'beat') {
          const b = tl.beats.get(nfc(nudge.id));
          if (b) {
            b.start = nudge.start;
            b.end = nudge.end;
            b.duration = Math.max(0.05, b.end - b.start);
          }
        }
        tl.bake();
        const timingsPayload = attachDeletedTimingIds(
          tl.exportTimings(),
          state.timingsSidecar,
          { kind: nudge.kind, id: nudge.id },
        );
        try {
          const res = await fetch('/api/timings', {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify(timingsPayload),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            if (preDrag) {
              tl.restoreTimingSnapshot(preDrag);
              tl.bake();
              syncSceneDurationFromTimeline();
              renderMarkers();
              renderCurrentFrame();
            }
            setStatus(`Timings save failed: ${errJson.error || res.status}`, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          state.timingsSidecar = clonePlainJson(data.timings ?? timingsPayload);
          pushUndoEntry(
            `Nudge ${nudge.kind}:${nudge.id}`,
            beforeSnap,
            captureEditSnapshot(),
            'timings',
            { serverSynced: Boolean(data.historyEntry), historyEntryId: data.historyEntry?.id ?? null },
          );
          syncSceneDurationFromTimeline();
          renderMarkers();
          state.curveEditor?.refreshTweens();
          renderCurrentFrame();
          await refreshWaveformPeaks();
          setStatus(`Saved timings (${nudge.kind}:${nudge.id})`);
        } catch (err) {
          if (preDrag) {
            tl.restoreTimingSnapshot(preDrag);
            tl.bake();
            syncSceneDurationFromTimeline();
            renderMarkers();
            renderCurrentFrame();
          }
          setStatus(`Timings commit error: ${err?.message || 'error'}`, true);
        }
      },
    });
  }

  const clearTransientPreviewSlot = (tl) => {
    const slot = state.previewCharacterSlot;
    state.previewCharacterSlot = null;
    if (!slot || !tl || slot.timeline !== tl) return;
    if (Array.isArray(tl.actions)) {
      tl.actions.length = Math.min(tl.actions.length, slot.prevActionCount);
    }
    if (Array.isArray(tl.sfxEvents)) {
      const removedSfx = tl.sfxEvents.slice(slot.prevSfxCount);
      tl.sfxEvents.length = Math.min(tl.sfxEvents.length, slot.prevSfxCount);
      for (const ev of removedSfx) tl._sfxTargets?.delete?.(ev);
    }
    tl.cursor = slot.prevCursor;
    const pr = slot.rig;
    if (pr) {
      pr.footLock = slot.prevFootLock;
      pr.characterFps = slot.prevCharFps;
      pr.fpsStep = slot.prevFpsStep;
      pr._footLockPinCache?.clear?.();
      if (pr._initialState) {
        pr._initialState.footLock = slot.prevInitialFootLock;
        pr._initialState.characterFps = slot.prevInitialCharFps;
        pr._initialState.fpsStep = slot.prevInitialFpsStep;
      }
      if (slot.prevAppliedIds) {
        pr._appliedAssetIds = new Set(slot.prevAppliedIds);
      }
    }
  };

  if (dom.characterDirectorPanel && !state.characterPanel) {
    state.characterPanel = new CharacterPanelController({
      container: dom.characterDirectorPanel,
      t,
      getStage: () => state.compCtx?.stage ?? null,
      getTimeline: () => state.compCtx?.timeline ?? null,
      getCurrentTime: () => state.currentFrame / (state.fps > 0 ? state.fps : 60),
      onSelectRig: (rig) => {
        if (rig?.id) {
          state.gizmo?.selectNode(rig.id);
        }
      },
      onChangeFps: (rig, fpsVal) => {
        if (!rig?.id) return;
        const beforeSnap = captureEditSnapshot();
        const ov = getOrCreateCharacterOverride(rig.id);
        ov.characterFps = fpsVal;
        pushUndoEntry(`Character FPS ${rig.id} -> ${fpsVal}fps`, beforeSnap, captureEditSnapshot(), 'character');
      },
      onChangeExpression: (rig, expr) => {
        if (!rig?.id) return;
        const beforeSnap = captureEditSnapshot();
        const ov = getOrCreateCharacterOverride(rig.id);
        ov.expression = expr;
        pushUndoEntry(`Expression ${rig.id} -> ${expr}`, beforeSnap, captureEditSnapshot(), 'character');
      },
      onApplyPose: (rig, pose) => {
        if (!rig?.id) return;
        const beforeSnap = captureEditSnapshot();
        const ov = getOrCreateCharacterOverride(rig.id);
        ov.pose = pose.id;
        delete ov.ikTargets;
        if (pose.expression) ov.expression = pose.expression;
        pushUndoEntry(`Pose ${rig.id} -> ${pose.id}`, beforeSnap, captureEditSnapshot(), 'character');
        renderMarkers();
      },
      onClearPreview: () => {
        clearTransientPreviewSlot(state.compCtx?.timeline ?? null);
      },
      onPreviewAction: (rig, action) => {
        const tl = state.compCtx?.timeline;
        if (!rig || !tl) return;
        const cloneFootLockSnap = (fl) => (fl
          ? {
              left: Array.isArray(fl.left) ? fl.left.map((w) => (Array.isArray(w) ? [...w] : { ...w })) : [],
              right: Array.isArray(fl.right) ? fl.right.map((w) => (Array.isArray(w) ? [...w] : { ...w })) : [],
              ...(typeof fl.sampleAt === 'function' ? { sampleAt: fl.sampleAt } : {}),
            }
          : null);
        clearTransientPreviewSlot(tl);
        if (rig.id) {
          const ov = state.characterOverrides.get(nfc(rig.id));
          if (ov) {
            delete ov.pose;
            delete ov.expression;
            delete ov.ikTargets;
          }
        }
        if (rig._initialState && typeof rig.resetToInitialState === 'function') {
          rig.resetToInitialState();
        }
        state.previewCharacterSlot = {
          timeline: tl,
          rig,
          prevActionCount: tl.actions.length,
          prevSfxCount: tl.sfxEvents.length,
          prevCursor: tl.cursor,
          prevFootLock: cloneFootLockSnap(rig.footLock),
          prevCharFps: rig.characterFps,
          prevFpsStep: rig.fpsStep,
          prevInitialFootLock: cloneFootLockSnap(rig._initialState?.footLock),
          prevInitialCharFps: rig._initialState?.characterFps,
          prevInitialFpsStep: rig._initialState?.fpsStep,
          prevAppliedIds: rig._appliedAssetIds instanceof Set ? Array.from(rig._appliedAssetIds) : null,
        };
        const fps = state.fps > 0 ? state.fps : 60;
        const at = Math.max(0, state.currentFrame / fps);
        const res = playCharacterAction(rig, tl, action.id, {
          at,
          library: state.characterPanel.library,
        });
        if (rig._initialState && typeof rig.captureInitialState === 'function') {
          rig.captureInitialState();
        }
        tl.bake();
        syncSceneDurationFromTimeline();
        renderMarkers();
        const previewSec = at + Math.max(0.05, (res?.duration ?? action?.durationSec ?? 0.5) * 0.35);
        state.currentFrame = clampInt(Math.round(previewSec * fps), 0, Math.max(0, state.durationInFrames - 1));
        renderCurrentFrame();
      },
      onBeforeScheduleAction: (rig) => {
        const tl = state.compCtx?.timeline;
        const snap = captureEditSnapshot();
        return attachRawScheduleState(snap, captureRawScheduleState(tl, rig));
      },
      onScheduleAction: (rig, action, _res, beforeSnap) => {
        const tl = state.compCtx?.timeline;
        if (rig?.id) {
          const ov = state.characterOverrides.get(nfc(rig.id));
          if (ov) {
            delete ov.pose;
            delete ov.expression;
            delete ov.ikTargets;
          }
        }
        tl?.bake?.();
        if (beforeSnap) {
          const afterSnap = attachRawScheduleState(captureEditSnapshot(), captureRawScheduleState(tl, rig));
          pushUndoEntry(`Schedule ${nfc(action?.id || 'action')}`, beforeSnap, afterSnap, 'scheduleAction');
        }
        syncSceneDurationFromTimeline();
        renderMarkers();
      },
      onClearIk: (rig) => {
        if (!rig?.id) return;
        const beforeSnap = captureEditSnapshot();
        const ov = state.characterOverrides.get(nfc(rig.id));
        if (ov) {
          delete ov.ikTargets;
          delete ov.headLookAt;
        }
        pushUndoEntry(`Clear IK ${rig.id}`, beforeSnap, captureEditSnapshot(), 'character');
      },
      onRender: () => {
        renderCurrentFrame();
      },
      onStatus: (msg, isErr = false) => setStatus(msg, isErr),
    });
  }

  if (dom.spatialMinimapCanvas && !state.minimap) {
    state.minimap = new SpatialMinimapController({
      canvas: dom.spatialMinimapCanvas,
      sectionEl: dom.spatialMinimapSection,
      toggleBtn: dom.spatialMinimapToggleBtn,
      t,
      getSpatialData: () => ({
        zones: state.spatialWorld?.zones ?? [],
        waypoints: state.spatialWorld?.waypoints ?? [],
        camera: state.compCtx?.stage?.camera ?? state.compCtx?.camera ?? null,
        width: state.width,
        height: state.height,
        fps: state.fps,
        durationInFrames: state.durationInFrames,
        currentFrame: state.currentFrame,
      }),
      onSeek: (targetFrame) => {
        if (state.isPlaying) pausePlayback();
        seekToFrame(targetFrame);
      },
      onSelectWaypoint: (wp) => {
        if (wp?.id) {
          state.gizmo?.selectWaypoint(wp.id);
        }
      },
    });
  }

  if (!state.panelRegistry) {
    state.panelRegistry = createStudioPanelRegistry();
    for (const [idx, tabId] of ['scenes', 'outliner', 'assets', 'tools'].entries()) {
      state.panelRegistry.register({
        id: `left-${tabId}`,
        slot: 'left-rail',
        labelKey: `rail.${tabId}`,
        order: (idx + 1) * 10,
        element: document.getElementById(`left-panel-${tabId}`),
        tabButton: dom.leftRail?.querySelector(`[data-left-tab="${tabId}"]`) ?? null,
      });
    }
    for (const [idx, tabId] of ['inspector', 'collab', 'qa'].entries()) {
      state.panelRegistry.register({
        id: `right-${tabId}`,
        slot: 'right-dock',
        labelKey: `dock.${tabId}`,
        order: (idx + 1) * 10,
        element: document.getElementById(`right-panel-${tabId}`),
        tabButton: document.getElementById(`right-tab-${tabId}`),
      });
    }
    if (dom.characterDirectorSection) {
      state.panelRegistry.register({
        id: 'character-director-section',
        slot: 'inspector-section',
        labelKey: 'inspector.characterDirector',
        order: 30,
        element: dom.characterDirectorSection,
        collapsible: true,
        defaultCollapsed: true,
        shouldExpand: (ctx) => Number(ctx?.rigCount) > 0,
      });
    }
    if (dom.homeWorkspace) {
      state.panelRegistry.register({
        id: 'workspace-home',
        slot: 'workspace-mode',
        labelKey: 'mode.home',
        order: 10,
        element: dom.homeWorkspace,
        tabButton: dom.modeHomeBtn ?? null,
      });
    }
    if (dom.boardWorkspace) {
      state.panelRegistry.register({
        id: 'workspace-board',
        slot: 'workspace-mode',
        labelKey: 'mode.board',
        order: 20,
        element: dom.boardWorkspace,
        tabButton: dom.modeBoardBtn ?? null,
      });
    }
    syncCharacterDirectorSectionUi(0);
  }

  const finishManagedProjectOpen = async (data, targetMode, { targetFrame = null, skipPreviewActivate = false } = {}) => {
    try {
      clearUndoHistory();
      renderFullAuditReport(dom.qaFullReport, null);
      const alreadyTriggered = data?.version != null
        && state.lastOpenedSceneVersion === data.version
        && Boolean(state.pendingOpenLoadPromise);
      if (data?.version != null) state.lastOpenedSceneVersion = data.version;
      if (!skipPreviewActivate) {
        setWorkspaceMode(targetMode);
      }
      if (alreadyTriggered) {
        await state.pendingOpenLoadPromise;
      } else {
        await loadActiveScene({ preserveFrame: false });
      }
      if (targetFrame !== null && Number.isFinite(Number(targetFrame))) {
        const clamped = Math.max(0, Math.min(Math.max(0, state.durationInFrames - 1), Math.round(Number(targetFrame))));
        seekToFrame(clamped, { emitPresence: false });
      }
      await refreshSceneList();
    } finally {
      state.pendingOpenTargetMode = null;
      state.pendingOpenLoadPromise = null;
    }
  };

  if (dom.homeWorkspace && !state.projectHome) {
    state.projectHome = new ProjectHomeController({
      rootEl: dom.homeWorkspace,
      t,
      buildHeaders: buildCreatorHeaders,
      onBeforeOpen: (mode) => {
        state.pendingOpenTargetMode = mode === 'board' ? 'board' : 'stage';
        state.pendingOpenLoadPromise = null;
      },
      onOpenAbort: () => {
        state.pendingOpenTargetMode = null;
        state.pendingOpenLoadPromise = null;
      },
      onOpenInStage: async (data) => {
        await finishManagedProjectOpen(data, 'stage');
      },
      onOpenInBoard: async (data) => {
        await finishManagedProjectOpen(data, 'board');
      },
      onOpenSequence: async (projectId, restoreFocusEl) => {
        await state.sequencePanel?.open?.({ projectId, restoreFocusEl });
      },
      onOpenLegacyScene: async (sceneRelPath) => {
        state.pendingOpenTargetMode = 'stage';
        state.pendingOpenLoadPromise = null;
        let res;
        let data = {};
        try {
          res = await fetch('/api/scene/select', {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify({ scenePath: sceneRelPath }),
          });
          data = await res.json().catch(() => ({}));
        } catch (err) {
          state.pendingOpenTargetMode = null;
          state.pendingOpenLoadPromise = null;
          setStatus(`Scene switch failed: ${err?.message || 'network error'}`, true);
          return;
        }
        if (!res.ok) {
          state.pendingOpenTargetMode = null;
          state.pendingOpenLoadPromise = null;
          setStatus(`Scene switch failed: ${data.error || res.status}`, true);
          return;
        }
        await finishProjectOpen(data, 'stage');
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  const openProjectShotInStage = async (projectId, shot, { targetFrame = null } = {}) => {
    state.pendingOpenTargetMode = 'stage';
    state.pendingOpenLoadPromise = null;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/open`, {
        method: 'POST',
        headers: buildCreatorHeaders(),
        body: JSON.stringify({ scenePath: shot.sceneRelPath }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        state.pendingOpenTargetMode = null;
        state.pendingOpenLoadPromise = null;
        setStatus(`Failed to open shot: ${data.error || res.status}`, true);
        return false;
      }
      await finishManagedProjectOpen(data, 'stage', { targetFrame });
      return true;
    } catch (err) {
      state.pendingOpenTargetMode = null;
      state.pendingOpenLoadPromise = null;
      setStatus(`Failed to open shot: ${err?.message || 'network error'}`, true);
      return false;
    }
  };

  if (dom.sequenceWorkspace && !state.sequencePanel) {
    state.sequencePanel = new SequencePanelController({
      rootEl: dom.sequenceWorkspace,
      panelRegistry: state.panelRegistry,
      t,
      buildHeaders: buildCreatorHeaders,
      onOpenShotInStage: async ({ projectId, shot }) => {
        if (!projectId || !shot?.sceneRelPath) {
          setWorkspaceMode('stage');
          return;
        }
        const initialFrame = Number.isInteger(shot.inFrame) && shot.inFrame >= 0 ? shot.inFrame : null;
        await openProjectShotInStage(projectId, shot, { targetFrame: initialFrame });
      },
      onPreviewSequence: async (sequence) => {
        setWorkspaceMode('preview', { scope: 'sequence', sequence });
      },
      onSequenceChanged: (seq) => {
        state.previewTheater?.handleSequenceUpdated?.(seq?.projectId ? { projectId: seq.projectId } : {});
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
      onClose: () => syncSecondaryClosedToStage('sequence'),
    });
  }

  if (dom.previewWorkspace && !state.previewTheater) {
    state.previewTheater = new PreviewTheaterController({
      rootEl: dom.previewWorkspace,
      panelRegistry: state.panelRegistry,
      t,
      buildHeaders: buildCreatorHeaders,
      getPlaybackState: () => ({
        frame: state.currentFrame,
        durationInFrames: state.durationInFrames,
        fps: state.fps,
        isPlaying: state.isPlaying,
        width: state.width,
        height: state.height,
      }),
      getStageCanvas: () => dom.canvas,
      getMathLayer: () => dom.mathLayer,
      getWaveformCanvas: () => dom.waveformCanvas,
      getMasteringReadout: () => dom.masteringReadout,
      getMarkers: () => state.compCtx?.timeline?.getMarkers?.() ?? state.sceneMeta?.markers ?? [],
      seekToFrame: (frame, opts) => seekToFrame(frame, opts),
      restartPlaybackAt: (targetFrame) => {
        const maxFrame = Math.max(0, state.durationInFrames - 1);
        const clamped = clampInt(targetFrame, 0, maxFrame);
        state.playStartFrame = clamped;
        state.playStartPerfMs = performance.now();
        state.currentFrame = clamped;
        renderCurrentFrame();
        if (state.player && state.audioPreparedVersion === state.sceneVersion) {
          try {
            state.player.play(clamped, { unit: 'frame', fps: state.fps > 0 ? state.fps : 60 });
          } catch {
            // ignore audio loop restart failure
          }
        }
      },
      togglePlay: () => {
        if (state.isPlaying) pausePlayback();
        else startPlayback();
      },
      pause: () => pausePlayback(),
      setProxyScale: (scale) => {
        const allowed = scale === 0.25 || scale === 0.5 || scale === 0.75 || scale === 1 ? scale : 1;
        state.proxyScale = allowed;
        if (dom.proxyScaleSelect) {
          dom.proxyScaleSelect.value = String(allowed);
        }
        applyProxyCanvasDimensions();
        renderCurrentFrame();
      },
      onSelectShotScene: async ({ projectId, shot, localFrame, resumePlay }) => {
        if (!projectId || !shot?.sceneRelPath) return false;
        try {
          const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/open`, {
            method: 'POST',
            headers: buildCreatorHeaders(),
            body: JSON.stringify({ scenePath: shot.sceneRelPath }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) return false;
          await finishManagedProjectOpen(data, 'preview', { targetFrame: localFrame, skipPreviewActivate: true });
          if (resumePlay) {
            const clamped = Math.max(0, Math.min(Math.max(0, state.durationInFrames - 1), Math.round(Number(localFrame) || 0)));
            state.playStartFrame = clamped;
            state.playStartPerfMs = performance.now();
            state.currentFrame = clamped;
            if (!state.isPlaying) startPlayback();
            else renderCurrentFrame();
          }
          return true;
        } catch {
          return false;
        }
      },
      onJumpToEdit: async ({ frame, projectId, shot }) => {
        if (projectId && shot?.sceneRelPath) {
          const normActive = String(state.sceneMeta?.relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
          const normShot = String(shot.sceneRelPath).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
          const expectedProjRel = `projects/${String(projectId).toLowerCase()}/${normShot}`;
          const matchesActive = normActive === expectedProjRel || normActive.endsWith(`/${expectedProjRel}`);
          if (!matchesActive) {
            const opened = await openProjectShotInStage(projectId, shot, { targetFrame: frame });
            if (opened) return;
          }
        }
        setWorkspaceMode('stage');
        const target = Math.max(0, Math.min(Math.max(0, state.durationInFrames - 1), Number(frame) || 0));
        seekToFrame(target, { emitPresence: false });
      },
      onOpenSequence: async (projectId) => {
        await state.sequencePanel?.open?.({ projectId, restoreFocusEl: document.activeElement });
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  if (dom.boardWorkspace && !state.boardCanvas) {
    state.boardCanvas = new BoardCanvasController({
      rootEl: dom.boardWorkspace,
      buildHeaders: buildCreatorHeaders,
      getSceneMeta: () => state.sceneMeta,
      onHistoryChanged: () => {
        if (state.workspaceMode === 'board') {
          updateUndoRedoUi();
        }
      },
      onOpenCompiledScene: async (data, relPath) => {
        clearUndoHistory();
        renderFullAuditReport(dom.qaFullReport, null);
        setWorkspaceMode('stage');
        if (data?.version != null) {
          state.lastOpenedSceneVersion = data.version;
        }
        await loadActiveScene({ preserveFrame: false });
        await refreshSceneList();
        setStatus(t('board.compileSuccess', { path: nfc(relPath || data?.relPath || 'scene.js') }), false);
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  if (dom.collabDockRoot && !state.collabPanel) {
    state.collabPanel = new CollabPanelController({
      rootEl: dom.collabDockRoot,
      presencePillEl: dom.collabPresencePill,
      presenceTextEl: dom.collabPresenceText,
      badgeEl: dom.collabBadge,
      pinOverlayEl: dom.pinOverlay,
      timelinePinTrackEl: dom.waveformMarkerTrack,
      panelRegistry: state.panelRegistry,
      t,
      buildHeaders: buildCreatorHeaders,
      getSceneContext: () => ({
        stage: state.compCtx?.stage ?? null,
        timeline: state.compCtx?.timeline ?? null,
        comp: state.comp ?? null,
        compCtx: state.compCtx ?? null,
        width: state.width,
        height: state.height,
        fps: state.fps,
        durationInFrames: state.durationInFrames,
        currentFrame: state.currentFrame,
        layoutSidecar: state.layoutSidecar,
        baseLayoutDefaults: state.baseLayoutDefaults,
        spatialWorld: state.spatialWorld,
        selectedNodeId: state.gizmo?.selected?.kind === 'node' ? state.gizmo.selected.id : null,
        scenePath: state.sceneMeta?.scenePath ?? null,
        sceneName: state.sceneMeta?.id ?? '',
        mcpEntryPath: state.sceneMeta?.mcpEntryPath ?? '',
      }),
      onSeek: (targetFrame) => {
        if (state.isPlaying) pausePlayback();
        seekToFrame(targetFrame);
      },
      onSelectNode: (nodeId) => {
        if (nodeId) state.gizmo?.selectNode(nodeId);
      },
      onPreviewLayout: (proposal) => {
        applyProposalPreview(proposal);
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
      onOpenCollabTab: () => setRightTab('collab'),
      onSyncHistoryUi: () => updateUndoRedoUi(),
      onServerHistoryApplied: (_action, entry, opts) => {
        state.lastUndoSource = 'server';
        if (opts && Object.hasOwn(opts, 'timingsSidecar')) {
          state.timingsSidecar = opts.timingsSidecar ? clonePlainJson(opts.timingsSidecar) : null;
          if (state.sceneMeta) state.sceneMeta.timingsSidecar = state.timingsSidecar;
          state.timelineEditor?.refresh?.();
        }
        if (opts && Object.hasOwn(opts, 'layoutSidecar')) {
          state.layoutSidecar = opts.layoutSidecar
            ? clonePlainJson(opts.layoutSidecar)
            : { version: 1, nodes: {}, waypoints: {} };
        }
        if (opts && Object.hasOwn(opts, 'contentSidecar')) {
          const nextContent = opts.contentSidecar ? clonePlainJson(opts.contentSidecar) : createEmptyContentSidecar();
          const histLoadSeq = state.loadSeq;
          const applySeq = ++state.contentApplySeq;
          preloadBrowserContentSvgs(nextContent)
            .then((svgXmlBySrc) => {
              if (state.loadSeq !== histLoadSeq || state.contentApplySeq !== applySeq) return;
              state.contentSidecar = nextContent;
              state.contentSvgXmlBySrc = svgXmlBySrc;
              const stage = state.compCtx?.stage;
              const tl = state.compCtx?.timeline;
              if (stage) {
                if (state.baseLayoutDefaults) {
                  applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
                }
                applyContentSidecar(stage, tl, nextContent, { svgXmlBySrc });
                if (state.layoutSidecar) {
                  applyLayoutToStage(stage, tl, state.layoutSidecar);
                }
                state.objectWorkspace?.applyNodeStatesToStage?.();
                if (tl && typeof tl.bake === 'function') tl.bake();
              }
              state.audioPreparedVersion = null;
              refreshWaveformPeaks().catch(() => {});
              state.contentEditor?.refresh({ force: true, resetDirty: true });
              state.projectHub?.renderOutliner?.({ force: true, onlyIfVisible: true });
              renderMarkers();
              renderCurrentFrame();
            })
            .catch((err) => {
              if (state.loadSeq === histLoadSeq && state.contentApplySeq === applySeq) {
                setStatus(t('content.errContentSidecar', { error: err?.message || 'failed' }), true);
              }
            });
        }
        if (!opts?.skipLocalReconcile) {
          reconcileLocalStacksForServerTarget(entry?.target);
        }
        updateUndoRedoUi();
      },
      onPinModeChanged: (active) => {
        setStatusKey(active ? 'status.pinModeOn' : 'status.pinModeOff', { label: t('collab.pinMode') });
        if (state.lastStatus) state.lastStatus.labelKey = 'collab.pinMode';
      },
    });
  }

  if (!state.projectHub) {
    state.projectHub = new ProjectHubController({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      scenesPanelEl: dom.panelScenes,
      scenesListEl: dom.leftScenesList,
      scenesSearchEl: dom.scenesSearchInput,
      outlinerPanelEl: dom.panelOutliner,
      outlinerListEl: dom.leftOutlinerList,
      outlinerSearchEl: dom.outlinerSearchInput,
      assetsPanelEl: dom.panelAssets,
      assetsListEl: dom.leftAssetsList,
      assetsSearchEl: dom.assetsSearchInput,
      assetsBrowserEl: dom.assetsBrowserList,
      assetsTabListEl: dom.assetsSubtabs,
      getSceneContext: () => ({
        stage: state.compCtx?.stage ?? null,
        sceneId: state.sceneMeta?.id ?? 'scene',
        relPath: state.sceneMeta?.relPath ?? '',
        width: state.width,
        height: state.height,
        fps: state.fps,
        durationInFrames: state.durationInFrames,
        currentFrame: state.currentFrame,
        sections: Array.isArray(state.sceneMeta?.sections) ? state.sceneMeta.sections : [],
      }),
      getSelectedNodeId: () => (state.gizmo?.selected?.kind === 'node' ? state.gizmo.selected.id : null),
      onSwitchScene: (rel) => {
        if (state.pendingSceneSwitch) return;
        if (dom.sceneSwitcher && rel && dom.sceneSwitcher.value !== rel) {
          dom.sceneSwitcher.value = rel;
          dom.sceneSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
      onSceneCreated: async (data) => {
        clearUndoHistory();
        renderFullAuditReport(dom.qaFullReport, null);
        const alreadyLoaded = data?.version != null && state.lastOpenedSceneVersion === data.version;
        if (!alreadyLoaded) {
          if (data?.version != null) {
            state.lastOpenedSceneVersion = data.version;
          }
          await loadActiveScene({ preserveFrame: false, version: data?.version ?? null });
        } else if (state.activeSceneLoadPromise && state.activeSceneLoadVersion === data.version) {
          await state.activeSceneLoadPromise;
        }
        await refreshSceneList();
        setStatusKey('status.newSceneCreated', { path: nfc(data?.relPath || data?.id || 'scene') });
      },
      onSelectNode: (nodeId) => {
        if (nodeId) state.gizmo?.selectNode(nodeId);
      },
      onRetryAssets: () => refreshAssetsCatalog(),
      onRenderStarted: (job) => {
        state.activeRenderJobId = job?.id ?? state.activeRenderJobId;
        state.renderBusy = true;
        updateRenderControlsUi();
      },
      onRenderCancelled: (job) => {
        if (job?.id) recordFinishedRenderJob(job.id);
        state.activeRenderJobId = null;
        state.renderBusy = false;
        updateRenderControlsUi();
      },
      onExportExcalidraw: () => exportExcalidrawJson({ rethrow: true }),
      onExportTimings: () => exportTimingsJson({ rethrow: true }),
      onStatus: (msg, isError = false) => setStatus(msg, isError),
      onOpenLeftTab: (tabId) => setLeftTab(tabId),
    });
  }

  const commitW12LayoutBatch = async (patches, label = 'Batch layout edit', { skipUndoPush = false } = {}) => {
    if (!Array.isArray(patches) || patches.length === 0) return false;
    const allowedProps = new Set(['x', 'y', 'scaleX', 'scaleY', 'rotation']);
    const beforeSnap = captureEditSnapshot();
    const nextLayout = {
      version: 1,
      nodes: { ...(state.layoutSidecar?.nodes || {}) },
      waypoints: { ...(state.layoutSidecar?.waypoints || {}) },
    };
    let applied = 0;
    for (const item of patches) {
      if (!item?.id || !item?.patch) continue;
      if (state.objectWorkspace?.isNodeLocked?.(item.id)) continue;
      const cleanPatch = {};
      for (const [k, v] of Object.entries(item.patch)) {
        if (allowedProps.has(k) && typeof v === 'number' && Number.isFinite(v)) {
          cleanPatch[k] = v;
        }
      }
      if (Object.keys(cleanPatch).length === 0) continue;
      nextLayout.nodes[item.id] = {
        ...(nextLayout.nodes[item.id] || {}),
        ...cleanPatch,
      };
      applied += 1;
    }
    if (applied === 0) return false;
    try {
      const res = await fetch('/api/layout', {
        method: 'POST',
        headers: buildCreatorHeaders(),
        body: JSON.stringify(nextLayout),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setStatus(`Layout batch failed: ${errJson.error || res.status}`, true);
        return false;
      }
      const data = await res.json();
      state.lastLocalCommitVersion = data.version;
      state.sceneVersion = data.version;
      state.layoutSidecar = data.layout;
      if (state.baseLayoutDefaults) {
        applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
      }
      applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, data.layout);
      state.objectWorkspace?.applyNodeStatesToStage?.();
      if (!skipUndoPush) {
        pushUndoEntry(
          label,
          beforeSnap,
          captureEditSnapshot(),
          'layout',
          { serverSynced: Boolean(data.historyEntry), historyEntryId: data.historyEntry?.id ?? null },
        );
      }
      renderCurrentFrame();
      state.compositionGuides?.renderOverlay?.();
      return true;
    } catch (err) {
      setStatus(`Layout batch error: ${err?.message || 'error'}`, true);
      return false;
    }
  };

  let w12CloneSeq = 0;
  const makeW12UniqueNodeId = (baseId, takenIds) => {
    const stem = String(baseId || 'node').replace(/[^A-Za-z0-9_-]/g, '_').replace(/_copy\d*$/, '') || 'node';
    for (let i = 1; i <= 500; i += 1) {
      w12CloneSeq += 1;
      const cand = `${stem}_copy${i}`;
      if (!takenIds.has(cand)) {
        takenIds.add(cand);
        return cand;
      }
    }
    return `${stem}_copy_${w12CloneSeq}`;
  };

  const buildW12ContentSpec = (rawItem, node, takenIds, offsetX = 24, offsetY = 24) => {
    const baseSrc = rawItem || {};
    const curSidecar = state.contentSidecar || createEmptyContentSidecar();
    const existingAdded = baseSrc.sourceId
      ? (curSidecar.addedNodes || []).find((a) => a.id === baseSrc.sourceId)
      : (node?.id ? (curSidecar.addedNodes || []).find((a) => a.id === node.id) : null);

    if (existingAdded) {
      const nextId = makeW12UniqueNodeId(existingAdded.id, takenIds);
      const srcX = Number.isFinite(baseSrc.x) ? baseSrc.x : (Number.isFinite(existingAdded.x) ? existingAdded.x : 0);
      const srcY = Number.isFinite(baseSrc.y) ? baseSrc.y : (Number.isFinite(existingAdded.y) ? existingAdded.y : 0);
      return {
        ...clonePlainJson(existingAdded),
        id: nextId,
        x: Math.round((srcX + offsetX) * 100) / 100,
        y: Math.round((srcY + offsetY) * 100) / 100,
      };
    }

    const typeName = String(baseSrc.type || node?.constructor?.name || node?.type || '');
    const bx = Number.isFinite(baseSrc.x) ? baseSrc.x : (Number.isFinite(node?.x) ? node.x : 0);
    const by = Number.isFinite(baseSrc.y) ? baseSrc.y : (Number.isFinite(node?.y) ? node.y : 0);
    const id = makeW12UniqueNodeId(baseSrc.sourceId || node?.id || 'node', takenIds);
    const layer = node?.parent === state.compCtx?.stage?.hud ? 'hud' : 'world';

    if (typeName === 'TextNode' || typeName === 'Text' || typeName === 'text') {
      return {
        id,
        kind: 'text',
        layer,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
        text: String(baseSrc.text ?? node?.text ?? 'Text').normalize('NFC'),
        fontSize: Number.isFinite(baseSrc.fontSize ?? node?.fontSize) ? Number(baseSrc.fontSize ?? node.fontSize) : 36,
        color: String(baseSrc.color || node?.color || '#F5F5F7'),
      };
    }
    if (typeName === 'MathExpr' || typeName === 'Tex' || typeName === 'MathTex' || typeName === 'math') {
      return {
        id,
        kind: 'math',
        layer,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
        latex: String(baseSrc.latex ?? node?.latex ?? 'x').normalize('NFC'),
        fontSize: Number.isFinite(baseSrc.fontSize ?? node?.fontSize) ? Number(baseSrc.fontSize ?? node.fontSize) : 44,
        color: String(baseSrc.color || node?.color || '#F5F5F7'),
      };
    }
    if (typeName === 'Line' || typeName === 'DashedLine' || typeName === 'line') {
      const x1 = Number.isFinite(baseSrc.x1 ?? node?.x1) ? Number(baseSrc.x1 ?? node.x1) : -100;
      const y1 = Number.isFinite(baseSrc.y1 ?? node?.y1) ? Number(baseSrc.y1 ?? node.y1) : 0;
      const x2 = Number.isFinite(baseSrc.x2 ?? node?.x2) ? Number(baseSrc.x2 ?? node.x2) : 100;
      const y2 = Number.isFinite(baseSrc.y2 ?? node?.y2) ? Number(baseSrc.y2 ?? node.y2) : 0;
      const spec = {
        id,
        kind: 'line',
        layer,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
        x1,
        y1,
        x2,
        y2,
      };
      const stroke = baseSrc.stroke || node?.stroke || baseSrc.color || node?.color;
      const sw = Number.isFinite(baseSrc.strokeWidth) ? baseSrc.strokeWidth : node?.strokeWidth;
      if (typeof stroke === 'string' && stroke) spec.stroke = stroke;
      if (Number.isFinite(sw) && sw >= 0) spec.strokeWidth = sw;
      return spec;
    }
    if (typeName === 'Arrow' || typeName === 'DoubleArrow' || typeName === 'VectorArrow' || typeName === 'arrow') {
      const x1 = Number.isFinite(baseSrc.x1 ?? node?.x1) ? Number(baseSrc.x1 ?? node.x1) : -100;
      const y1 = Number.isFinite(baseSrc.y1 ?? node?.y1) ? Number(baseSrc.y1 ?? node.y1) : 0;
      const x2 = Number.isFinite(baseSrc.x2 ?? node?.x2) ? Number(baseSrc.x2 ?? node.x2) : 100;
      const y2 = Number.isFinite(baseSrc.y2 ?? node?.y2) ? Number(baseSrc.y2 ?? node.y2) : 0;
      const spec = {
        id,
        kind: 'arrow',
        layer,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
        x1,
        y1,
        x2,
        y2,
        doubleHeaded: Boolean(baseSrc.doubleHeaded ?? (typeName === 'DoubleArrow' || node?.doubleHeaded)),
      };
      const stroke = baseSrc.stroke || node?.stroke || baseSrc.color || node?.color;
      const sw = Number.isFinite(baseSrc.strokeWidth) ? baseSrc.strokeWidth : node?.strokeWidth;
      const headSize = Number.isFinite(baseSrc.headSize) ? baseSrc.headSize : node?.headSize;
      if (typeof stroke === 'string' && stroke) spec.stroke = stroke;
      if (Number.isFinite(sw) && sw >= 0) spec.strokeWidth = sw;
      if (Number.isFinite(headSize) && headSize > 0) spec.headSize = headSize;
      return spec;
    }
    if (typeName === 'VectorPath' || typeName === 'Polygon' || typeName === 'Rect' || typeName === 'Rectangle' || typeName === 'RoundedRect' || typeName === 'RoundedRectangle' || typeName === 'Square' || typeName === 'rect') {
      const lb = node?.getLocalBounds?.() || null;
      const w = Number.isFinite(baseSrc.width) && baseSrc.width > 0 ? baseSrc.width : (lb?.width > 0 ? lb.width : 200);
      const h = Number.isFinite(baseSrc.height) && baseSrc.height > 0 ? baseSrc.height : (lb?.height > 0 ? lb.height : 120);
      const cx = lb ? (bx + lb.x + lb.width * 0.5) : bx;
      const cy = lb ? (by + lb.y + lb.height * 0.5) : by;
      const spec = {
        id,
        kind: 'rect',
        layer,
        x: Math.round((cx + offsetX) * 100) / 100,
        y: Math.round((cy + offsetY) * 100) / 100,
        width: Math.max(1, Math.round(w * 100) / 100),
        height: Math.max(1, Math.round(h * 100) / 100),
      };
      const fill = baseSrc.fill || node?.fill;
      const stroke = baseSrc.stroke || node?.stroke;
      const sw = Number.isFinite(baseSrc.strokeWidth) ? baseSrc.strokeWidth : node?.strokeWidth;
      if (typeof fill === 'string' && fill) spec.fill = fill;
      if (typeof stroke === 'string' && stroke) spec.stroke = stroke;
      if (Number.isFinite(sw) && sw >= 0) spec.strokeWidth = sw;
      return spec;
    }
    if (typeName === 'Circle' || typeName === 'Dot' || typeName === 'circle') {
      const spec = {
        id,
        kind: 'circle',
        layer,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
        radius: Math.max(1, Number.isFinite(baseSrc.radius ?? node?.radius) ? Number(baseSrc.radius ?? node.radius) : 60),
      };
      const fill = baseSrc.fill || node?.fill;
      const stroke = baseSrc.stroke || node?.stroke;
      if (typeof fill === 'string' && fill) spec.fill = fill;
      if (typeof stroke === 'string' && stroke) spec.stroke = stroke;
      return spec;
    }
    if (typeName === 'ArchivalMedia' || typeName === 'ImageNode' || typeName === 'image') {
      const src = typeof (baseSrc.src ?? node?.src) === 'string' ? String(baseSrc.src ?? node.src).trim() : '';
      if (!src) return null;
      const spec = {
        id,
        kind: 'image',
        layer,
        src,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
      };
      if (Number.isFinite(baseSrc.width ?? node?.width) && Number(baseSrc.width ?? node.width) > 0) {
        spec.width = Number(baseSrc.width ?? node.width);
      }
      if (Number.isFinite(baseSrc.height ?? node?.height) && Number(baseSrc.height ?? node.height) > 0) {
        spec.height = Number(baseSrc.height ?? node.height);
      }
      return spec;
    }
    if (typeName === 'SvgMobject' || typeName === 'svg') {
      const svgXml = typeof (baseSrc.svgXml ?? node?.svgXml ?? node?._svgXml) === 'string'
        ? String(baseSrc.svgXml ?? node?.svgXml ?? node?._svgXml)
        : '';
      const src = typeof (baseSrc.src ?? node?.src) === 'string' ? String(baseSrc.src ?? node.src).trim() : '';
      if (!svgXml && !src) return null;
      const spec = {
        id,
        kind: 'svg',
        layer,
        x: Math.round((bx + offsetX) * 100) / 100,
        y: Math.round((by + offsetY) * 100) / 100,
      };
      if (svgXml) spec.svgXml = svgXml;
      else spec.src = src;
      if (Number.isFinite(baseSrc.width ?? node?.width) && Number(baseSrc.width ?? node.width) > 0) {
        spec.width = Number(baseSrc.width ?? node.width);
      }
      if (Number.isFinite(baseSrc.height ?? node?.height) && Number(baseSrc.height ?? node.height) > 0) {
        spec.height = Number(baseSrc.height ?? node.height);
      }
      return spec;
    }
    return null;
  };

  const commitW12ContentPatch = async (overridesByNodeId, label = 'Batch content edit', { skipUndoPush = false } = {}) => {
    if (!state.contentEditor?.onCommitContent || !overridesByNodeId) return 0;
    const cur = state.contentSidecar || createEmptyContentSidecar();
    const nextOverrides = clonePlainJson(cur.nodeOverrides || {});
    let count = 0;
    for (const [id, rawPatch] of Object.entries(overridesByNodeId)) {
      if (!rawPatch || typeof rawPatch !== 'object') continue;
      if (state.objectWorkspace?.isNodeLocked?.(id)) continue;
      const node = state.objectWorkspace?.findNodeById?.(id);
      if (!node) continue;
      const edit = analyzeNodeEditability(node, cur);
      const editableSet = new Set(edit.editableFields || []);
      const prev = nextOverrides[id] && typeof nextOverrides[id] === 'object' ? { ...nextOverrides[id] } : {};
      let nodeChanged = false;
      for (const [k, v] of Object.entries(rawPatch)) {
        if (k === 'color') {
          if (editableSet.has('color')) { prev.color = v; nodeChanged = true; }
          else if (editableSet.has('fill')) { prev.fill = v; nodeChanged = true; }
          else if (editableSet.has('stroke')) { prev.stroke = v; nodeChanged = true; }
          continue;
        }
        if (editableSet.has(k)) {
          prev[k] = v;
          nodeChanged = true;
        }
      }
      if (nodeChanged) {
        nextOverrides[id] = prev;
        count += 1;
      }
    }
    if (count === 0) return 0;
    try {
      const nextSidecar = validateContentSidecar({ ...cur, nodeOverrides: nextOverrides });
      await state.contentEditor.onCommitContent(nextSidecar, { label, skipUndoPush });
      state.compositionGuides?.renderOverlay?.();
      return count;
    } catch (err) {
      setStatus(`Content batch failed: ${err?.message || 'error'}`, true);
      return 0;
    }
  };

  const commitW12CombinedBatch = async (layoutPatches, contentOverrides, label = 'Batch edit') => {
    const beforeSnap = captureEditSnapshot();
    let anyCommitted = false;
    if (Array.isArray(layoutPatches) && layoutPatches.length > 0) {
      const ok = await commitW12LayoutBatch(layoutPatches, label, { skipUndoPush: true });
      if (ok) anyCommitted = true;
    }
    if (contentOverrides && Object.keys(contentOverrides).length > 0) {
      const count = await commitW12ContentPatch(contentOverrides, label, { skipUndoPush: true });
      if (count > 0) anyCommitted = true;
    }
    if (anyCommitted) {
      pushUndoEntry(label, beforeSnap, captureEditSnapshot(), 'content');
    }
  };

  if (dom.panelOutliner && dom.leftOutlinerList && !state.objectWorkspace) {
    state.objectWorkspace = new ObjectWorkspaceController({
      t,
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      outlinerPanelEl: dom.panelOutliner,
      outlinerListEl: dom.leftOutlinerList,
      outlinerSearchEl: dom.outlinerSearchInput,
      inspectorPanelEl: document.getElementById('right-panel-inspector'),
      stageViewportEl: dom.stageViewport,
      stageScaleBoxEl: dom.stageScaleBox,
      gizmoSvgEl: dom.gizmoSvg,
      getStageContext: () => ({
        stage: state.compCtx?.stage ?? null,
        camera: state.compCtx?.stage?.camera ?? state.compCtx?.camera ?? null,
        width: state.width,
        height: state.height,
        fps: state.fps,
        currentFrame: state.currentFrame,
        isGizmoDragging: () => Boolean(state.gizmo?._drag),
      }),
      getLayoutSidecar: () => state.layoutSidecar,
      getContentSidecar: () => state.contentSidecar,
      onCommitLayoutPatch: commitW12LayoutBatch,
      onCommitContentPatch: commitW12ContentPatch,
      onCommitCombinedBatch: commitW12CombinedBatch,
      isPanActive: () => Boolean(state.compositionGuides?.isPanActive),
      onSelectPrimary: (nodeId) => {
        if (nodeId) state.gizmo?.selectNode?.(nodeId);
        else state.gizmo?.clearSelection?.();
      },
      onSelectionChanged: () => {
        state.compositionGuides?.renderOverlay?.();
      },
      onFocusNode: () => {
        state.compositionGuides?.fitSelection?.();
      },
      onDuplicateNodes: async (ids) => {
        if (!state.contentEditor?.onCommitContent || !Array.isArray(ids) || ids.length === 0) return 0;
        const cur = state.contentSidecar || createEmptyContentSidecar();
        const taken = new Set([
          ...(state.objectWorkspace?.collectStageNodes?.() || []).map((e) => e.id),
          ...(cur.addedNodes || []).map((a) => a.id),
        ]);
        const specs = [];
        for (const id of ids) {
          const node = state.objectWorkspace?.findNodeById?.(id);
          const spec = buildW12ContentSpec({ sourceId: id }, node, taken, 24, 24);
          if (spec) specs.push(spec);
        }
        if (specs.length === 0) return 0;
        try {
          const nextSidecar = validateContentSidecar({ ...cur, addedNodes: [...(cur.addedNodes || []), ...specs] });
          await state.contentEditor.onCommitContent(nextSidecar, { label: `Duplicate ${specs.length} node(s)`, selectNodeId: specs[0].id });
          state.objectWorkspace?.setMultiSelection?.(specs.map((s) => s.id), specs[0].id);
          return specs.length;
        } catch (err) {
          setStatus(`Duplicate failed: ${err?.message || 'error'}`, true);
          return 0;
        }
      },
      onPasteNodes: async (items) => {
        if (!state.contentEditor?.onCommitContent || !Array.isArray(items) || items.length === 0) return 0;
        const cur = state.contentSidecar || createEmptyContentSidecar();
        const taken = new Set([
          ...(state.objectWorkspace?.collectStageNodes?.() || []).map((e) => e.id),
          ...(cur.addedNodes || []).map((a) => a.id),
        ]);
        const specs = [];
        for (const it of items) {
          const node = it?.sourceId ? state.objectWorkspace?.findNodeById?.(it.sourceId) : null;
          const spec = buildW12ContentSpec(it, node, taken, 0, 0);
          if (spec) specs.push(spec);
        }
        if (specs.length === 0) return 0;
        try {
          const nextSidecar = validateContentSidecar({ ...cur, addedNodes: [...(cur.addedNodes || []), ...specs] });
          await state.contentEditor.onCommitContent(nextSidecar, { label: `Paste ${specs.length} node(s)`, selectNodeId: specs[0].id });
          state.objectWorkspace?.setMultiSelection?.(specs.map((s) => s.id), specs[0].id);
          return specs.length;
        } catch (err) {
          setStatus(`Paste failed: ${err?.message || 'error'}`, true);
          return 0;
        }
      },
      onDeleteNodes: async (ids) => {
        if (!state.contentEditor?.onCommitContent || !Array.isArray(ids) || ids.length === 0) return 0;
        const cur = state.contentSidecar || createEmptyContentSidecar();
        let addedNodes = [...(cur.addedNodes || [])];
        const deletedSet = new Set(cur.deletedNodeIds || []);
        let removed = 0;
        for (const id of ids) {
          if (state.objectWorkspace?.isNodeLocked?.(id)) continue;
          const isAdded = addedNodes.some((a) => a.id === id);
          if (isAdded) {
            addedNodes = addedNodes.filter((a) => a.id !== id);
            removed += 1;
          } else if (!deletedSet.has(id)) {
            deletedSet.add(id);
            removed += 1;
          }
        }
        if (removed === 0) return 0;
        try {
          const nextSidecar = validateContentSidecar({ ...cur, addedNodes, deletedNodeIds: [...deletedSet] });
          await state.contentEditor.onCommitContent(nextSidecar, { label: `Delete/hide ${removed} node(s)` });
          return removed;
        } catch (err) {
          setStatus(`Delete failed: ${err?.message || 'error'}`, true);
          return 0;
        }
      },
      onReplaceNode: async (nodeId) => {
        if (!nodeId) return;
        const clip = state.objectWorkspace?._clipboard;
        if (!Array.isArray(clip) || clip.length === 0) {
          state.gizmo?.selectNode?.(nodeId);
          setRightTab('inspector');
          setStatus(t('w12.obj.replaceEmptyHint'));
          return;
        }
        if (state.objectWorkspace?.isNodeLocked?.(nodeId)) {
          setStatus(t('w12.obj.nodeLockedWarning'), true);
          return;
        }
        const targetNode = state.objectWorkspace?.findNodeById?.(nodeId);
        if (!targetNode || !state.contentEditor?.onCommitContent) {
          state.gizmo?.selectNode?.(nodeId);
          setRightTab('inspector');
          return;
        }
        const cur = state.contentSidecar || createEmptyContentSidecar();
        const taken = new Set([
          ...(state.objectWorkspace?.collectStageNodes?.() || []).map((e) => e.id),
          ...(cur.addedNodes || []).map((a) => a.id),
        ]);
        const srcNode = clip[0]?.sourceId ? state.objectWorkspace?.findNodeById?.(clip[0].sourceId) : null;
        const spec = buildW12ContentSpec(clip[0], srcNode, taken, 0, 0);
        if (!spec) {
          setStatus(t('w12.obj.replaceEmptyHint'), true);
          return;
        }
        // Preserve target position & timing
        if (Number.isFinite(targetNode.x)) spec.x = targetNode.x;
        if (Number.isFinite(targetNode.y)) spec.y = targetNode.y;
        const existingIdx = (cur.addedNodes || []).findIndex((a) => a.id === nodeId);
        const existingOv = cur.nodeOverrides?.[nodeId] || null;
        const timingSource = existingIdx >= 0 ? cur.addedNodes[existingIdx] : existingOv;
        for (const tk of ['enterAt', 'enterDuration', 'exitAt', 'exitDuration', 'ease']) {
          if (timingSource && timingSource[tk] !== undefined) {
            spec[tk] = timingSource[tk];
          }
        }
        let nextSidecar;
        let nextSelectedId = spec.id;
        if (existingIdx >= 0) {
          spec.id = nodeId;
          nextSelectedId = nodeId;
          const nextAdded = cur.addedNodes.slice();
          nextAdded[existingIdx] = spec;
          nextSidecar = validateContentSidecar({ ...cur, addedNodes: nextAdded });
        } else {
          const deletedSet = new Set(cur.deletedNodeIds || []);
          deletedSet.add(nodeId);
          nextSidecar = validateContentSidecar({
            ...cur,
            addedNodes: [...(cur.addedNodes || []), spec],
            deletedNodeIds: [...deletedSet],
          });
        }
        try {
          await state.contentEditor.onCommitContent(nextSidecar, { label: `Replace ${nodeId}`, selectNodeId: nextSelectedId });
          state.objectWorkspace?.setMultiSelection?.([nextSelectedId], nextSelectedId);
          setStatus(`Replaced ${nodeId}`);
        } catch (err) {
          setStatus(`Replace failed: ${err?.message || 'error'}`, true);
        }
      },
      onWorkspaceChanged: () => {
        state.compositionGuides?.syncFromWorkspace?.();
      },
      onRequestRender: () => renderCurrentFrame(),
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  if (dom.stageViewport && !state.compositionGuides) {
    state.compositionGuides = new CompositionGuidesController({
      t,
      panelRegistry: state.panelRegistry,
      stageViewportEl: dom.stageViewport,
      stageScaleBoxEl: dom.stageScaleBox,
      inspectorPanelEl: document.getElementById('right-panel-inspector'),
      getStageContext: () => ({
        stage: state.compCtx?.stage ?? null,
        camera: state.compCtx?.stage?.camera ?? state.compCtx?.camera ?? null,
        width: state.width,
        height: state.height,
        fps: state.fps,
        currentFrame: state.currentFrame,
      }),
      getObjectWorkspace: () => state.objectWorkspace,
      onCommitLayoutPatch: commitW12LayoutBatch,
      onSpacePanStart: () => {
        if (state._spaceToggledPlay) {
          state._spaceToggledPlay = false;
          if (state._spaceTogglePrevPlaying) startPlayback();
          else pausePlayback();
        }
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  if (dom.timelineDockHeader && !state.timelineEditor) {
    state.timelineEditor = new TimelineEditorController({
      hostBarEl: dom.timelineBar,
      dockHeaderEl: dom.timelineDockHeader,
      panelRegistry: state.panelRegistry,
      t,
      isNodeLocked: (nodeId) => Boolean(state.objectWorkspace?.isNodeLocked?.(nodeId)),
      getSceneContext: () => ({
        timeline: state.compCtx?.timeline ?? null,
        fps: state.fps,
        currentFrame: state.currentFrame,
        durationInFrames: state.durationInFrames,
        timingsSidecar: state.timingsSidecar,
        baseMarkerNames: state.baseMarkerNames,
        baseBeatIds: state.baseBeatIds,
        baseChapterTitles: state.baseChapterTitles,
      }),
      onSeek: (targetFrame) => {
        if (state.isPlaying) pausePlayback();
        seekToFrame(targetFrame);
      },
      onCommitTimings: async (nextSidecar, { label = t('tlEditor.panelTitle') } = {}) => {
        const tl = state.compCtx?.timeline;
        const stage = state.compCtx?.stage;
        if (!tl) throw new Error(t('tlEditor.errNoTimeline'));
        const startLoadSeq = state.loadSeq;
        const beforeSnap = captureEditSnapshot();
        const res = await fetch('/api/timings', {
          method: 'POST',
          headers: buildCreatorHeaders(),
          body: JSON.stringify(nextSidecar),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        if (state.loadSeq !== startLoadSeq || state.compCtx?.timeline !== tl) {
          return { ...data, stale: true };
        }
        const committed = clonePlainJson(data.timings ?? nextSidecar);
        state.lastLocalCommitVersion = data.version;
        state.sceneVersion = data.version;
        state.timingsSidecar = committed;
        state.audioPreparedVersion = null;
        if (state.baseTimingsSnapshot && typeof tl.restoreTimingSnapshot === 'function') {
          tl.restoreTimingSnapshot(state.baseTimingsSnapshot);
        }
        tl.loadTimings(clonePlainJson(committed));
        if (state.contentSidecar && stage) {
          applyContentSidecar(stage, tl, state.contentSidecar, {
            svgXmlBySrc: state.contentSvgXmlBySrc ?? {},
          });
        }
        if (state.layoutSidecar && stage) {
          applyLayoutToStage(stage, tl, state.layoutSidecar);
        }
        state.objectWorkspace?.applyNodeStatesToStage?.();
        tl.bake();
        state.sceneMeta = {
          ...(state.sceneMeta || {}),
          version: data.version,
          durationSec: data.durationSec,
          durationInFrames: data.durationInFrames,
          markers: data.markers,
          beats: data.beats,
          chapters: data.chapters,
          tweens: data.tweens,
          timingsSidecar: committed,
        };
        pushUndoEntry(
          label,
          beforeSnap,
          captureEditSnapshot(),
          'timings',
          { serverSynced: Boolean(data.historyEntry), historyEntryId: data.historyEntry?.id ?? null },
        );
        syncSceneDurationFromTimeline();
        renderMarkers();
        state.curveEditor?.refreshTweens();
        renderCurrentFrame();
        refreshWaveformPeaks().catch(() => {});
        return data;
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  if (!state.contentEditor && dom.inspectorContentSection) {
    state.contentEditor = new ContentEditorController({
      sectionEl: dom.inspectorContentSection,
      addButtonEl: dom.contentAddNodeBtn,
      panelRegistry: state.panelRegistry,
      t,
      isNodeLocked: (nodeId) => Boolean(state.objectWorkspace?.isNodeLocked?.(nodeId)),
      getSceneContext: () => ({
        stage: state.compCtx?.stage ?? null,
        timeline: state.compCtx?.timeline ?? null,
        fps: state.fps,
        currentFrame: state.currentFrame,
        durationInFrames: state.durationInFrames,
        contentSidecar: state.contentSidecar,
        selectedNodeId: state.gizmo?.selected?.kind === 'node' ? state.gizmo.selected.id : null,
      }),
      getAssetsCatalog: () => state.assetsCatalog,
      onEnsureAssets: () => (state.assetsCatalog ? Promise.resolve(state.assetsCatalog) : refreshAssetsCatalog()),
      onCommitContent: async (nextSidecar, { label = t('content.sectionTitle'), selectNodeId = null, skipUndoPush = false } = {}) => {
        const stage = state.compCtx?.stage;
        const tl = state.compCtx?.timeline;
        if (!stage) throw new Error(t('content.errNoStage'));
        const startLoadSeq = state.loadSeq;
        const beforeSnap = captureEditSnapshot();
        const res = await fetch('/api/content', {
          method: 'POST',
          headers: buildCreatorHeaders(),
          body: JSON.stringify(nextSidecar),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        const committedVer = typeof data.version === 'number' ? data.version : null;
        if (state.loadSeq !== startLoadSeq || state.compCtx?.stage !== stage) {
          return { ...data, stale: true };
        }
        if (committedVer !== null && committedVer < getMaxContentVersion()) {
          return { ...data, stale: true };
        }
        const applySeq = ++state.contentApplySeq;
        if (committedVer !== null) {
          state.pendingLocalContentVersions.add(committedVer);
          state.activeContentApplyVersions.set(applySeq, committedVer);
        }
        const committed = clonePlainJson(data.content ?? nextSidecar);
        let svgXmlBySrc;
        try {
          svgXmlBySrc = await preloadBrowserContentSvgs(committed);
        } catch (err) {
          if (state.loadSeq === startLoadSeq && state.contentApplySeq === applySeq) {
            setStatus(t('content.errContentSidecar', { error: err?.message || 'failed' }), true);
          }
          throw err;
        } finally {
          if (committedVer !== null) state.pendingLocalContentVersions.delete(committedVer);
          state.activeContentApplyVersions.delete(applySeq);
        }
        if (state.loadSeq !== startLoadSeq || state.contentApplySeq !== applySeq || state.compCtx?.stage !== stage) {
          return { ...data, stale: true };
        }
        if (committedVer !== null && committedVer < state.sceneVersion) {
          return { ...data, stale: true };
        }
        if (committedVer !== null) {
          state.lastLocalCommitVersion = committedVer;
          if (committedVer >= state.sceneVersion) state.sceneVersion = committedVer;
        }
        state.contentSidecar = committed;
        state.contentSvgXmlBySrc = svgXmlBySrc;
        if (data.editability) state.editability = data.editability;
        if (state.baseLayoutDefaults) {
          applyLayoutToStage(stage, tl, state.baseLayoutDefaults, { isBaseReset: true });
        }
        applyContentSidecar(stage, tl, committed, { svgXmlBySrc });
        if (state.layoutSidecar) {
          applyLayoutToStage(stage, tl, state.layoutSidecar);
        }
        state.objectWorkspace?.applyNodeStatesToStage?.();
        if (tl && typeof tl.bake === 'function') tl.bake();
        state.audioPreparedVersion = null;
        if (!skipUndoPush) {
          pushUndoEntry(
            label,
            beforeSnap,
            captureEditSnapshot(),
            'content',
            { serverSynced: Boolean(data.historyEntry), historyEntryId: data.historyEntry?.id ?? null },
          );
        }
        if (selectNodeId && isCanvasWorkspaceMode(state.workspaceMode) && state.gizmo?.selected?.id !== selectNodeId && (!state.contentEditor || state.contentEditor.isAddModalOpen)) {
          state.gizmo?.selectNode?.(selectNodeId);
        }
        renderMarkers();
        renderCurrentFrame();
        refreshWaveformPeaks().catch(() => {});
        state.projectHub?.renderOutliner?.({ force: true, onlyIfVisible: true });
        return data;
      },
      onSelectNode: (nodeId) => {
        if (nodeId) state.gizmo?.selectNode?.(nodeId);
      },
      onOpenCollabTab: () => {
        setRightTab('collab');
      },
      onAuditionFoley: (preset, btnEl, opts) => {
        if (state.projectHub?.auditionFoley) {
          return state.projectHub.auditionFoley(preset, btnEl, opts);
        }
        return false;
      },
      onStatus: (msg, isError = false) => setStatus(msg, isError),
    });
  }

  if (!state.assetBrowserV2) {
    state.assetBrowserV2 = new AssetBrowserV2Controller({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      getActiveProjectId: () => state.sceneMeta?.projectId || null,
      legacyAssetsPanelEl: document.getElementById('left-panel-assets'),
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
      onInsertAsset: async (asset) => {
        if (asset.kind !== 'svg' && asset.kind !== 'image') {
          throw new Error(t('w12.assets.insertNonVisualTip'));
        }
        const current = state.contentSidecar ? clonePlainJson(state.contentSidecar) : createEmptyContentSidecar();
        const nextNodes = Array.isArray(current.addedNodes) ? [...current.addedNodes] : [];
        const baseId = `asset_${String(asset.name || 'item').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 24)}`;
        let nodeId = baseId;
        let idx = 1;
        const used = new Set(nextNodes.map((n) => n.id));
        while (used.has(nodeId)) {
          idx += 1;
          nodeId = `${baseId}_${idx}`;
        }
        const srcUrl = asset.url || (asset.relPath?.startsWith('assets/') ? `/${asset.relPath}` : `/__scene_dir/${asset.relPath}`);
        const enterAt = state.fps > 0 ? Math.round(((state.currentFrame || 0) / state.fps) * 1000) / 1000 : 0;
        if (asset.kind === 'svg') {
          nextNodes.push({ id: nodeId, kind: 'svg', src: srcUrl, x: 0, y: 0, height: 180, enterAt });
        } else if (asset.kind === 'image') {
          nextNodes.push({ id: nodeId, kind: 'image', src: srcUrl, x: 0, y: 0, width: 420, enterAt });
        }
        const res = await fetch('/api/content', {
          method: 'POST',
          headers: buildCreatorHeaders(),
          body: JSON.stringify({ ...current, addedNodes: nextNodes }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `HTTP ${res.status}`);
        }
        const data = await res.json();
        if (data.content) {
          state.contentSidecar = data.content;
          if (state.compCtx?.stage) {
            const svgMap = await preloadBrowserContentSvgs(data.content);
            state.contentSvgXmlBySrc = svgMap;
            applyContentSidecar(state.compCtx.stage, state.compCtx.timeline, data.content, { svgXmlBySrc: svgMap });
            if (state.designSystemDoc) {
              applyDesignSystemSidecar(state.compCtx.stage, state.designSystemDoc);
            }
            if (state.layoutSidecar) {
              applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, state.layoutSidecar);
            }
            state.compCtx.timeline?.bake?.();
            renderCurrentFrame();
          }
        }
      },
    });
  }

  if (!state.componentLibrary) {
    state.componentLibrary = new ComponentLibraryController({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      getActiveProjectId: () => state.sceneMeta?.projectId || null,
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
      getSelectedNodeSnapshot: () => {
        const selId = state.gizmo?.selected?.kind === 'node' ? state.gizmo.selected.id : null;
        if (!selId) return null;
        const fromContent = (state.contentSidecar?.addedNodes || []).find((n) => n.id === selId);
        if (fromContent) {
          const { id: _i, meta: _m, ...rest } = clonePlainJson(fromContent);
          return rest;
        }
        const node = state.objectWorkspace?.findNodeById?.(selId);
        if (!node) return null;
        if (typeof node.text === 'string') {
          return {
            kind: 'text',
            text: nfc(node.text),
            fontSize: Number.isFinite(node.fontSize) ? node.fontSize : 36,
            color: typeof node.color === 'string' ? node.color : '#F5F5F7',
            x: Number.isFinite(node.x) ? node.x : 0,
            y: Number.isFinite(node.y) ? node.y : 0,
            enterAt: state.fps > 0 ? Math.round(((state.currentFrame || 0) / state.fps) * 1000) / 1000 : 0,
          };
        }
        return {
          kind: 'rect',
          width: Number.isFinite(node.width) ? node.width : 260,
          height: Number.isFinite(node.height) ? node.height : 140,
          fill: typeof node.fill === 'string' ? node.fill : '#18181F',
          stroke: typeof node.stroke === 'string' ? node.stroke : '#EAB308',
          strokeWidth: Number.isFinite(node.strokeWidth) ? node.strokeWidth : 2,
          x: Number.isFinite(node.x) ? node.x : 0,
          y: Number.isFinite(node.y) ? node.y : 0,
          enterAt: state.fps > 0 ? Math.round(((state.currentFrame || 0) / state.fps) * 1000) / 1000 : 0,
        };
      },
      getLinkedInstances: () => (state.contentSidecar?.addedNodes || []).filter((n) => Boolean(n.meta?.componentRef)),
      onAfterSceneMutation: async () => {
        const res = await fetch('/api/content', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        if (data.content) {
          state.contentSidecar = data.content;
          if (state.compCtx?.stage) {
            const svgMap = await preloadBrowserContentSvgs(data.content);
            state.contentSvgXmlBySrc = svgMap;
            applyContentSidecar(state.compCtx.stage, state.compCtx.timeline, data.content, { svgXmlBySrc: svgMap });
            if (state.designSystemDoc) {
              applyDesignSystemSidecar(state.compCtx.stage, state.designSystemDoc);
            }
            if (state.layoutSidecar) {
              applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, state.layoutSidecar);
            }
            state.compCtx.timeline?.bake?.();
            renderCurrentFrame();
          }
          state.projectHub?.renderOutliner?.({ force: true, onlyIfVisible: true });
        }
      },
    });
  }

  if (!state.designSystemPanel) {
    state.designSystemPanel = new DesignSystemPanelController({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      getActiveProjectId: () => state.sceneMeta?.projectId || null,
      getStage: () => state.compCtx?.stage ?? null,
      getSelectedNodeIds: () => {
        const multi = state.objectWorkspace?.getSelectedIds?.();
        if (Array.isArray(multi) && multi.length > 0) return multi;
        const single = state.gizmo?.selected?.kind === 'node' ? state.gizmo.selected.id : null;
        return single ? [single] : [];
      },
      onDesignSystemApplied: (doc) => {
        state.designSystemDoc = doc || null;
        if (doc && state.compCtx?.stage) {
          applyDesignSystemSidecar(state.compCtx.stage, doc);
          state.compCtx.timeline?.bake?.();
          renderCurrentFrame();
        }
      },
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
    });
  }

  const hasTopmostForegroundOverlay = () => Boolean(
    state.commandPalette?.isOpen
    || state.projectHub?.isModalOpen
    || state.collabPanel?.isMcpPopoverOpen
    || state.contentEditor?.isAddModalOpen
    || state.timelineEditor?.isPopoverOpen
    || state.boardCanvas?.isModalOpen
    || isAnyBlockingModalOpen()
  );

  if (!state.cameraPanel) {
    state.cameraPanel = new CameraPanelController({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      getStage: () => state.compCtx?.stage ?? null,
      getCurrentFrame: () => state.currentFrame,
      getFps: () => state.fps,
      getDurationInFrames: () => state.durationInFrames,
      seekToFrame: (f) => seekToFrame(f),
      renderStage: () => renderCurrentFrame(),
      stageScaleBoxEl: document.getElementById('stage-scale-box'),
      hasTopmostOverlay: hasTopmostForegroundOverlay,
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
      onClose: () => syncSecondaryClosedToStage('camera'),
    });
  }

  if (!state.motionPanel) {
    state.motionPanel = new MotionRigPanelController({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      getStage: () => state.compCtx?.stage ?? null,
      getCurrentFrame: () => state.currentFrame,
      getFps: () => state.fps,
      getDurationInFrames: () => state.durationInFrames,
      seekToFrame: (f) => seekToFrame(f),
      renderStage: () => renderCurrentFrame(),
      stageScaleBoxEl: document.getElementById('stage-scale-box'),
      getViewportTransform: () => state.compositionGuides?.getViewportTransform?.() ?? { zoom: 1, panX: 0, panY: 0 },
      setViewportTransform: (tf) => state.compositionGuides?.setViewportTransform?.(tf),
      hasTopmostOverlay: hasTopmostForegroundOverlay,
      onOpenSampleScene: () => openCharacterSampleScene(),
      onNewScene: () => {
        if (state.projectHub?.openNewSceneModal) state.projectHub.openNewSceneModal();
        else setWorkspaceMode('home');
      },
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
      onClose: () => syncSecondaryClosedToStage('character'),
    });
  }

  if (!state.vfxGraphPanel) {
    state.vfxGraphPanel = new VfxGraphPanelController({
      panelRegistry: state.panelRegistry,
      buildHeaders: buildCreatorHeaders,
      getStage: () => state.compCtx?.stage ?? null,
      getCurrentFrame: () => state.currentFrame,
      onBeforeOpen: () => {
        if (state.workspaceMode !== 'stage') setWorkspaceMode('stage');
        if (!state.rightDockOpen) setRightDockOpen(true);
        for (const btn of document.querySelectorAll('[data-right-tab]')) {
          btn.classList.remove('is-active');
          btn.setAttribute('aria-selected', 'false');
          btn.setAttribute('tabindex', '-1');
        }
        if (dom.rightPanelInspector) dom.rightPanelInspector.hidden = true;
        if (dom.rightPanelCollab) dom.rightPanelCollab.hidden = true;
        if (dom.rightPanelQa) dom.rightPanelQa.hidden = true;
      },
      onClose: () => {
        setRightTab(state.activeRightTab || 'inspector');
      },
      onChanged: () => renderCurrentFrame(),
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
    });
  }

  if (!state.renderQueuePanel) {
    state.renderQueuePanel = new RenderQueuePanelController({
      buildHeaders: buildCreatorHeaders,
      getSceneMeta: () => ({
        id: state.sceneMeta?.id || '',
        width: state.width,
        height: state.height,
        fps: state.fps,
        durationInFrames: state.durationInFrames,
        sections: Array.isArray(state.sceneMeta?.sections) ? state.sceneMeta.sections : [],
      }),
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
      onClose: () => syncSecondaryClosedToStage('render'),
    });
  }

  if (!state.dockLayout) {
    state.dockLayout = new DockLayoutManager({
      buildHeaders: buildCreatorHeaders,
      workspaceMainEl: dom.workspaceMain,
      leftDrawerEl: dom.leftDrawer,
      rightDockEl: dom.inspectorPanel,
      modeDockEl: dom.modeDock,
      timelineBarEl: dom.timelineBar,
      timelineResizerEl: dom.timelineResizer,
      setWorkspaceMode: (m) => setWorkspaceMode(m),
      getWorkspaceMode: () => state.workspaceMode,
      setLeftTab: (tb) => setLeftTab(tb),
      getLeftTab: () => state.activeLeftTab,
      isLeftDrawerOpen: () => Boolean(dom.leftDrawer && !dom.leftDrawer.hidden),
      setRightTab: (tb) => setRightTab(tb),
      getRightTab: () => state.activeRightTab,
      setRightDockOpen: (open) => setRightDockOpen(open),
      isRightDockOpen: () => Boolean(state.rightDockOpen),
      isSafeGridOn: () => Boolean(state.showGrid),
      setSafeGrid: (on) => {
        state.showGrid = Boolean(on);
        dom.safeGridBtn?.setAttribute('aria-pressed', String(state.showGrid));
        renderCurrentFrame();
      },
      panelRegistry: state.panelRegistry,
      onLayoutChanged: () => {
        updateStageScale();
        state.waveform?.resize();
        state.minimap?.resize();
        state.minimap?.draw();
      },
      onStatus: (msg, severity) => setStatus(msg, severity === 'error'),
      onStatusKey: (key, vars, severity) => setStatusKey(key, vars, severity === 'error'),
    });
  }

  if (!state.commandPalette) {
    state.commandPalette = new CommandPaletteController({
      getCommands: () => buildPaletteCommands(),
      onError: (_cmd, err) => {
        setStatusKey('status.paletteCmdFailed', { error: err?.message || String(err || 'error') }, true);
      },
    });
  }
}

async function openCharacterSampleScene() {
  try {
    const res = await fetch('/api/scenes', { cache: 'no-store' });
    const data = res.ok ? await res.json().catch(() => ({})) : {};
    const scenes = Array.isArray(data.scenes) ? data.scenes : [];
    const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const sample = scenes.find((s) => norm(s.relPath) === 'scenes/wave6-character-showcase/scene.js')
      || scenes.find((s) => /character/i.test(`${s.relPath || ''} ${s.name || ''}`))
      || scenes.find((s) => /showcase/i.test(`${s.relPath || ''} ${s.name || ''}`));
    if (!sample?.relPath) {
      setStatusKey('w12.motion.sampleFallbackHome');
      setWorkspaceMode('home');
      return false;
    }
    const selRes = await fetch('/api/scene/select', {
      method: 'POST',
      headers: buildCreatorHeaders(),
      body: JSON.stringify({ scenePath: sample.relPath }),
    });
    const selData = await selRes.json().catch(() => ({}));
    if (!selRes.ok) {
      setStatus(`Scene switch failed: ${selData.error || selRes.status}`, true);
      return false;
    }
    clearUndoHistory();
    renderFullAuditReport(dom.qaFullReport, null);
    if (selData.version == null || state.lastOpenedSceneVersion !== selData.version) {
      state.lastOpenedSceneVersion = selData.version ?? state.lastOpenedSceneVersion;
      await loadActiveScene({ preserveFrame: false });
    } else if (state.activeSceneLoadPromise && state.activeSceneLoadVersion === selData.version) {
      await state.activeSceneLoadPromise;
    }
    await refreshSceneList();
    if (state.workspaceMode !== 'character') {
      setWorkspaceMode('character');
    } else if (state.motionPanel?.isWorkspaceActive) {
      state.motionPanel.toggleOverlay(true);
      state.motionPanel.autoFrameActiveRig();
      renderCurrentFrame();
    }
    setStatusKey('status.loadedScene', { id: nfc(selData.id || sample.name || sample.relPath) });
    return true;
  } catch {
    setStatusKey('w12.motion.sampleFallbackHome');
    setWorkspaceMode('home');
    return false;
  }
}

async function exportTimingsJson({ rethrow = false } = {}) {
  try {
    let patch = null;
    const res = await fetch('/api/timeline/patch', { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      patch = json.patch;
    } else if (state.compCtx?.timeline) {
      patch = state.compCtx.timeline.exportTimings();
    }
    if (!patch) {
      const err = new Error('Timings export unavailable');
      setStatus(err.message, true);
      if (rethrow) throw err;
      return false;
    }
    const blob = new Blob([JSON.stringify(patch, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${nfc(state.sceneMeta?.id || 'scene')}.timings.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusKey('status.exportedTimings');
    return true;
  } catch (err) {
    setStatus(`Timings export failed: ${err?.message || 'error'}`, true);
    if (rethrow) throw err;
    return false;
  }
}

async function exportExcalidrawJson({ rethrow = false } = {}) {
  try {
    const res = await fetch('/api/excalidraw/export', { cache: 'no-store' });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      setStatus(`Export failed: ${err.message}`, true);
      if (rethrow) throw err;
      return false;
    }
    const data = await res.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${nfc(state.sceneMeta?.id || 'scene')}.excalidraw`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusKey('status.exportedExcalidraw');
    return true;
  } catch (err) {
    setStatus(`Export failed: ${err?.message || 'error'}`, true);
    if (rethrow) throw err;
    return false;
  }
}

function bindEvents() {
  dom.scrubber.addEventListener('input', () => {
    const maxFrame = Math.max(0, state.durationInFrames - 1);
    const clamped = clampInt(dom.scrubber.value, 0, maxFrame);
    dom.scrubber.value = String(clamped);
    if (state.isPlaying) {
      pausePlayback();
    }
    seekToFrame(clamped);
  });

  dom.scrubber.addEventListener('change', () => {
    const maxFrame = Math.max(0, state.durationInFrames - 1);
    const clamped = clampInt(dom.scrubber.value, 0, maxFrame);
    dom.scrubber.value = String(clamped);
    if (state.isPlaying) {
      pausePlayback();
    }
    if (clamped !== state.currentFrame) {
      seekToFrame(clamped);
    }
  });

  dom.playBtn.addEventListener('click', () => {
    if (state.isPlaying) {
      pausePlayback();
    } else {
      startPlayback();
    }
  });

  dom.audioBtn.addEventListener('click', () => {
    state.muted = !state.muted;
    updateAudioButtonUi();
    try {
      ensurePlayerInGesture();
      ensureAudioGraphPrepared().catch(() => {});
    } catch {
      // ignore if AudioContext unavailable
    }
  });

  dom.safeGridBtn.addEventListener('click', () => {
    state.showGrid = !state.showGrid;
    dom.safeGridBtn.setAttribute('aria-pressed', String(state.showGrid));
    renderCurrentFrame();
  });

  dom.rippleModeBtn?.addEventListener('click', () => {
    state.rippleMode = !state.rippleMode;
    dom.rippleModeBtn.setAttribute('aria-pressed', String(state.rippleMode));
    setStatusKey(state.rippleMode ? 'status.rippleOn' : 'status.rippleOff');
  });

  dom.qaOverlayBtn?.addEventListener('click', () => {
    state.showQaOverlay = !state.showQaOverlay;
    dom.qaOverlayBtn.setAttribute('aria-pressed', String(state.showQaOverlay));
    renderCurrentFrame();
  });

  dom.undoBtn?.addEventListener('click', () => {
    performUndo().catch((err) => setStatus(`Undo failed: ${err?.message || 'error'}`, true));
  });

  dom.redoBtn?.addEventListener('click', () => {
    performRedo().catch((err) => setStatus(`Redo failed: ${err?.message || 'error'}`, true));
  });

  dom.stepBackBtn?.addEventListener('click', () => stepFrame(-1));
  dom.stepFwdBtn?.addEventListener('click', () => stepFrame(1));

  dom.loopBtn?.addEventListener('click', () => {
    state.loopPlayback = !state.loopPlayback;
    updateLoopButtonUi();
  });

  dom.cmdPaletteBtn?.addEventListener('click', () => {
    state.commandPalette?.toggle();
  });

  const modeButtons = getModeButtonsMap();
  for (const mode of WORKSPACE_MODE_ORDER) {
    modeButtons[mode]?.addEventListener('click', () => {
      closeModeMoreMenu({ restoreFocus: false });
      setWorkspaceMode(mode);
    });
  }

  dom.workspaceModeToggle?.addEventListener('keydown', (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'Home' || ev.key === 'End') {
      const visibleBtns = Array.from(dom.workspaceModeToggle.querySelectorAll('[data-workspace-mode]'));
      if (!visibleBtns.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      const order = visibleBtns.map((el) => el.dataset.workspaceMode);
      const focusedIdx = visibleBtns.indexOf(document.activeElement);
      const curIdx = focusedIdx !== -1 ? focusedIdx : Math.max(0, order.indexOf(state.workspaceMode));
      let nextIdx = curIdx;
      if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = visibleBtns.length - 1;
      else if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % visibleBtns.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + visibleBtns.length) % visibleBtns.length;
      const next = order[nextIdx];
      visibleBtns[nextIdx]?.focus();
      setWorkspaceMode(next);
    }
  });

  dom.modeMoreBtn?.addEventListener('click', () => {
    if (isModeMoreMenuOpen()) {
      closeModeMoreMenu({ restoreFocus: false });
    } else {
      openModeMoreMenu({ focusActive: true });
    }
  });

  dom.modeMoreBtn?.addEventListener('keydown', (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      if (!isModeMoreMenuOpen()) {
        openModeMoreMenu({ focusActive: true });
      } else {
        getModeMoreItems()[0]?.focus();
      }
    } else if (ev.key === 'Escape' && isModeMoreMenuOpen()) {
      ev.preventDefault();
      ev.stopPropagation();
      closeModeMoreMenu({ restoreFocus: true });
    }
  });

  dom.workspaceModeMoreMenu?.addEventListener('keydown', (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    const items = getModeMoreItems();
    if (!items.length) return;
    const curIdx = items.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      items[(curIdx + 1 + items.length) % items.length]?.focus();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      items[(curIdx <= 0 ? items.length - 1 : curIdx - 1)]?.focus();
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      ev.stopPropagation();
      items[0]?.focus();
    } else if (ev.key === 'End') {
      ev.preventDefault();
      ev.stopPropagation();
      items[items.length - 1]?.focus();
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      const target = items[curIdx >= 0 ? curIdx : 0];
      if (!target) return;
      ev.preventDefault();
      ev.stopPropagation();
      const mode = target.dataset.workspaceMode;
      closeModeMoreMenu({ restoreFocus: false });
      setWorkspaceMode(mode);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeModeMoreMenu({ restoreFocus: true });
    } else if (ev.key === 'Tab') {
      ev.preventDefault();
      ev.stopPropagation();
      closeModeMoreMenu({ restoreFocus: true });
    }
  });

  const handleModeMorePointerDown = (ev) => {
    if (!isModeMoreMenuOpen()) return;
    const target = ev.target;
    if (dom.modeMoreBtn?.contains(target) || dom.workspaceModeMoreMenu?.contains(target)) {
      return;
    }
    closeModeMoreMenu({ restoreFocus: false });
  };
  document.addEventListener('pointerdown', handleModeMorePointerDown);

  const handleModeMqlChange = () => syncModeBarOverflow();
  MODE_MORE_MQL?.addEventListener?.('change', handleModeMqlChange);
  syncModeBarOverflow({ force: true });

  dom.langToggleBtn?.addEventListener('click', () => {
    toggleLocale();
    updateLanguageUi();
  });

  dom.rightDockToggleBtn?.addEventListener('click', () => {
    setRightDockOpen(!state.rightDockOpen);
  });

  dom.collabPresencePill?.addEventListener('click', () => {
    setRightTab('collab');
  });

  dom.leftRail?.addEventListener('click', (ev) => {
    const quickBtn = ev.target?.closest?.('[data-quick-tool]');
    if (quickBtn) {
      const tool = quickBtn.dataset.quickTool;
      if (tool === 'assets-v2') {
        state.assetBrowserV2?.open?.({ restoreFocusEl: quickBtn });
      } else if (tool === 'components') {
        state.componentLibrary?.open?.({ restoreFocusEl: quickBtn });
      } else if (tool === 'design-system') {
        state.designSystemPanel?.open?.({ restoreFocusEl: quickBtn });
      } else if (tool === 'layouts') {
        state.dockLayout?.open?.({ restoreFocusEl: quickBtn });
      }
      return;
    }
    const btn = ev.target?.closest?.('[data-left-tab]');
    if (!btn) return;
    setLeftTab(btn.dataset.leftTab);
  });

  dom.leftDrawerCloseBtn?.addEventListener('click', () => {
    setLeftTab(null);
  });

  dom.newSceneSlotBtn?.addEventListener('click', () => {
    state.projectHub?.openNewSceneModal();
  });

  dom.openExportCenterBtn?.addEventListener('click', () => {
    state.projectHub?.openExportCenter('mp4');
  });

  dom.openExportCenterQaBtn?.addEventListener('click', () => {
    state.projectHub?.openExportCenter('mp4');
  });

  dom.openRenderQueueToolsBtn?.addEventListener('click', () => {
    state.renderQueuePanel?.open?.({ restoreFocusEl: dom.openRenderQueueToolsBtn });
  });

  dom.openRenderQueueQaBtn?.addEventListener('click', () => {
    state.renderQueuePanel?.open?.({ restoreFocusEl: dom.openRenderQueueQaBtn });
  });

  dom.openWorkspaceLayoutBtn?.addEventListener('click', () => {
    state.dockLayout?.open?.({ restoreFocusEl: dom.openWorkspaceLayoutBtn });
  });

  dom.characterDirectorToggleBtn?.addEventListener('click', () => {
    if (!state.panelRegistry) return;
    const collapsed = state.panelRegistry.toggleSection('character-director-section');
    const ariaKey = collapsed ? 'char.expandSection' : 'char.collapseSection';
    dom.characterDirectorToggleBtn.setAttribute('aria-expanded', String(!collapsed));
    dom.characterDirectorToggleBtn.dataset.i18nAriaLabel = ariaKey;
    dom.characterDirectorToggleBtn.setAttribute('aria-label', t(ariaKey));
  });

  const rightDockTabList = dom.inspectorPanel?.querySelector('.fm-dock-tabs[role="tablist"]');
  rightDockTabList?.addEventListener('keydown', (ev) => {
    const tabs = Array.from(rightDockTabList.querySelectorAll('[data-right-tab]'));
    if (!tabs.length) return;
    const curIdx = tabs.indexOf(ev.target);
    const activeIdx = curIdx !== -1 ? curIdx : Math.max(0, tabs.findIndex((el) => el.dataset.rightTab === state.activeRightTab));
    let nextIdx = -1;
    if (ev.key === 'ArrowRight') nextIdx = (activeIdx + 1) % tabs.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (activeIdx - 1 + tabs.length) % tabs.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = tabs.length - 1;
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    const targetTab = tabs[nextIdx];
    const nextName = targetTab?.dataset?.rightTab;
    if (nextName) {
      setRightTab(nextName);
      targetTab.focus();
    }
  });

  for (const tabBtn of document.querySelectorAll('[data-right-tab]')) {
    tabBtn.addEventListener('click', () => {
      setRightTab(tabBtn.dataset.rightTab);
    });
  }

  for (const mirrorBtn of document.querySelectorAll('[data-mirror-click]')) {
    mirrorBtn.addEventListener('click', () => {
      const targetId = mirrorBtn.getAttribute('data-mirror-click');
      if (targetId) {
        document.getElementById(targetId)?.click();
      }
    });
  }

  if (dom.timelineResizer && dom.timelineBar) {
    const applyTimelineHeight = (nextH, persist = false) => {
      const { minH, maxH } = getTimelineHeightBounds();
      const clamped = clampInt(nextH, minH, maxH);
      if (state.dockLayout) {
        state.dockLayout.setTimelineHeight(clamped, { persist });
      } else {
        dom.timelineBar.style.setProperty('--fm-w12-timeline-h', `${clamped}px`);
      }
      dom.timelineResizer.setAttribute('aria-valuemin', String(minH));
      dom.timelineResizer.setAttribute('aria-valuemax', String(maxH));
      dom.timelineResizer.setAttribute('aria-valuenow', String(clamped));
      updateStageScale();
      state.waveform?.resize();
    };

    dom.timelineResizer.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      const startY = ev.clientY;
      const startH = dom.timelineBar.getBoundingClientRect().height || 180;
      const pid = ev.pointerId;
      let moved = false;
      try {
        dom.timelineResizer.setPointerCapture?.(pid);
      } catch {
        // synthetic PointerEvent fallback
      }
      const onMove = (moveEv) => {
        if (!moved && Math.abs(moveEv.clientY - startY) < 1) return;
        moved = true;
        applyTimelineHeight(startH + (startY - moveEv.clientY), false);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        dom.timelineResizer.removeEventListener('lostpointercapture', onUp);
        try {
          if (pid !== undefined && dom.timelineResizer.hasPointerCapture?.(pid)) {
            dom.timelineResizer.releasePointerCapture?.(pid);
          }
        } catch {
          // ignore
        }
        if (moved) {
          applyTimelineHeight(dom.timelineBar.getBoundingClientRect().height || 180, true);
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      dom.timelineResizer.addEventListener('lostpointercapture', onUp);
    });

    dom.timelineResizer.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
      ev.preventDefault();
      const step = ev.shiftKey ? 36 : 12;
      const curH = dom.timelineBar.getBoundingClientRect().height || 180;
      applyTimelineHeight(curH + (ev.key === 'ArrowUp' ? step : -step), true);
    });
  }

  dom.trackerResetAllBtn?.addEventListener('click', () => {
    if (state.trackerOverrides.size === 0) return;
    state.trackerOverrides.clear();
    renderCurrentFrame();
    setStatusKey('status.restoreTrackers');
  });

  window.addEventListener('keydown', (ev) => {
    const mod = ev.ctrlKey || ev.metaKey;
    const rawKey = String(ev.key || '');
    const key = rawKey.toLowerCase();

    if (state.projectHub?.isModalOpen) {
      if (rawKey === 'Escape' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        state.projectHub.handleEscape();
      }
      return;
    }

    if (state.collabPanel?.isMcpPopoverOpen) {
      if (rawKey === 'Escape') {
        ev.preventDefault();
        state.collabPanel.closeMcpPopover();
      }
      return;
    }

    if (state.contentEditor?.isAddModalOpen) {
      if (!ev.isComposing && ev.keyCode !== 229) {
        state.contentEditor.handleKeyDown(ev);
      }
      return;
    }

    if (state.contentEditor?.isTypingInside?.(ev.target)) {
      return;
    }

    if (state.timelineEditor?.isPopoverOpen) {
      if (!ev.isComposing && ev.keyCode !== 229) {
        state.timelineEditor.handleKeyDown(ev);
      }
      return;
    }

    if (state.boardCanvas?.isModalOpen) {
      if ((rawKey === 'Escape' || rawKey === 'Tab') && !ev.isComposing && ev.keyCode !== 229) {
        state.boardCanvas.handleKeyDown(ev);
      }
      return;
    }

    if (mod && !ev.altKey && key === 'k') {
      if (isAnyBlockingModalOpen()) {
        ev.preventDefault();
        return;
      }
      ev.preventDefault();
      state.commandPalette?.toggle();
      return;
    }

    if (state.commandPalette?.isOpen) {
      if (rawKey === 'Escape') {
        ev.preventDefault();
        state.commandPalette.close();
      }
      return;
    }

    if (isAnyBlockingModalOpen()) {
      return;
    }

    if (ev.altKey && !mod && !ev.shiftKey && !ev.isComposing && ev.keyCode !== 229) {
      const altDigit = /^[1-8]$/.exec(rawKey);
      if (altDigit) {
        const tEl = ev.target?.nodeType === 1 ? ev.target : ev.target?.parentElement;
        const inEditable = Boolean(
          tEl && (
            tEl.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
            || tEl.isContentEditable
          ),
        );
        if (!inEditable) {
          const nextMode = WORKSPACE_MODE_ORDER[Number(altDigit[0]) - 1];
          if (nextMode) {
            ev.preventDefault();
            ev.stopPropagation();
            closeModeMoreMenu({ restoreFocus: false });
            setWorkspaceMode(nextMode);
            return;
          }
        }
      }
    }

    if (state.workspaceMode === 'home' || state.workspaceMode === 'sequence' || state.workspaceMode === 'render') {
      return;
    }

    if (state.workspaceMode === 'preview') {
      state.previewTheater?.handleKeyDown?.(ev);
      return;
    }

    if (state.workspaceMode === 'board') {
      state.boardCanvas?.handleKeyDown(ev);
      return;
    }

    if (rawKey === 'Escape') {
      if (ev.defaultPrevented) return;
      if (state.collabPanel?.isComposerOpen) {
        state.collabPanel.handleEscape();
        ev.preventDefault();
        return;
      }
      if (dom.curvePopover && !dom.curvePopover.hidden) {
        ev.preventDefault();
        state.curveEditor?.close();
        return;
      }
      if (state.timelineEditor?.isPanelOpen) {
        ev.preventDefault();
        state.timelineEditor.closePanel();
        return;
      }
      if (state.collabPanel?.handleEscape()) {
        ev.preventDefault();
        return;
      }
      return;
    }

    const target = ev.target;
    if (ev.isComposing || ev.keyCode === 229) {
      return;
    }
    const tag = (target?.tagName || '').toLowerCase();
    const role = typeof target?.getAttribute === 'function' ? String(target.getAttribute('role') || '').toLowerCase() : '';
    const inputType = tag === 'input' ? String(target?.type || 'text').toLowerCase() : '';
    const isTextInput = tag === 'textarea'
      || Boolean(target?.isContentEditable)
      || (tag === 'input' && /^(text|search|url|tel|email|password|number|date|time|datetime-local|month|week|color)$/.test(inputType));
    if (isTextInput) {
      return;
    }

    if (role === 'tab' && (rawKey === 'ArrowLeft' || rawKey === 'ArrowRight' || rawKey === 'Home' || rawKey === 'End' || rawKey === ' ')) {
      return;
    }

    if (mod && !ev.altKey) {
      if (key === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        performUndo().catch((err) => setStatus(`Undo failed: ${err?.message || 'error'}`, true));
      } else if (key === 'y' || (key === 'z' && ev.shiftKey)) {
        ev.preventDefault();
        performRedo().catch((err) => setStatus(`Redo failed: ${err?.message || 'error'}`, true));
      }
      return;
    }

    if (ev.altKey || tag === 'select') {
      return;
    }

    const isRangeInput = tag === 'input' && inputType === 'range';
    const isToggleInput = tag === 'input' && (inputType === 'checkbox' || inputType === 'radio');

    if (ev.defaultPrevented) {
      return;
    }

    if (rawKey === ' ') {
      if (tag === 'button' || tag === 'a' || isToggleInput || role === 'button' || role === 'tab' || role === 'menuitem') return;
      ev.preventDefault();
      if (!ev.repeat) {
        state._spaceTogglePrevPlaying = state.isPlaying;
        state._spaceToggledPlay = true;
        if (state.isPlaying) pausePlayback();
        else startPlayback();
      }
    } else if (rawKey === 'ArrowLeft') {
      if (isRangeInput) return;
      ev.preventDefault();
      stepFrame(ev.shiftKey ? -10 : -1);
    } else if (rawKey === 'ArrowRight') {
      if (isRangeInput) return;
      ev.preventDefault();
      stepFrame(ev.shiftKey ? 10 : 1);
    } else if (rawKey === 'Home') {
      if (isRangeInput) return;
      ev.preventDefault();
      if (state.isPlaying) pausePlayback();
      seekToFrame(0);
    } else if (rawKey === 'End') {
      if (isRangeInput) return;
      ev.preventDefault();
      if (state.isPlaying) pausePlayback();
      seekToFrame(Math.max(0, state.durationInFrames - 1));
    } else if (key === 'j') {
      ev.preventDefault();
      stepFrame(-1);
    } else if (key === 'k') {
      ev.preventDefault();
      pausePlayback();
    } else if (key === 'l') {
      ev.preventDefault();
      if (!state.isPlaying) startPlayback();
    } else if (key === 'g') {
      ev.preventDefault();
      dom.safeGridBtn?.click();
    } else if (key === 'q') {
      ev.preventDefault();
      dom.qaOverlayBtn?.click();
    } else if (key === 'p') {
      ev.preventDefault();
      state.collabPanel?.togglePinMode();
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (ev.key !== ' ' && ev.code !== 'Space') return;
    state._spaceToggledPlay = false;
  });

  window.addEventListener('blur', () => {
    state._spaceToggledPlay = false;
  });

  dom.sceneSwitcher?.addEventListener('change', async () => {
    const selected = dom.sceneSwitcher.value;
    if (!selected || state.pendingSceneSwitch) return;
    state.pendingSceneSwitch = true;
    dom.sceneSwitcher.disabled = true;
    try {
      const res = await fetch('/api/scene/select', {
        method: 'POST',
        headers: buildCreatorHeaders(),
        body: JSON.stringify({ scenePath: selected }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(`Scene switch failed: ${data.error || res.status}`, true);
        await refreshSceneList();
        return;
      }
      clearUndoHistory();
      renderFullAuditReport(dom.qaFullReport, null);
      if (data.version == null || state.lastOpenedSceneVersion !== data.version) {
        state.lastOpenedSceneVersion = data.version ?? state.lastOpenedSceneVersion;
        await loadActiveScene({ preserveFrame: false });
      }
      await refreshSceneList();
      setStatus(`Switched to ${nfc(data.id || selected)}`);
    } catch (err) {
      setStatus(`Scene switch error: ${err?.message || 'error'}`, true);
    } finally {
      state.pendingSceneSwitch = false;
      if (dom.sceneSwitcher) dom.sceneSwitcher.disabled = false;
    }
  });

  const triggerInAppRender = async (mode) => {
    if (state.renderBusy) return;
    state.renderBusy = true;
    updateRenderControlsUi();
    state.projectHub?.updateRenderJob(undefined, true);
    setStatus(mode === 'thumbnail' ? `Rendering PNG frame ${state.currentFrame}…` : 'Exporting MP4…');
    try {
      const payload = mode === 'thumbnail'
        ? { mode: 'thumbnail', frame: state.currentFrame }
        : { mode: 'mp4', proxy: state.proxyScale };
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: buildCreatorHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && data.job) {
          state.activeRenderJobId = data.job?.id ?? state.activeRenderJobId;
          state.renderBusy = true;
          updateRenderControlsUi();
          state.projectHub?.updateRenderJob(data.job, true);
        } else {
          state.renderBusy = false;
          state.activeRenderJobId = null;
          updateRenderControlsUi();
          state.projectHub?.updateRenderJob(undefined, false);
        }
        setStatus(`Render rejected: ${data.error || res.status}`, true);
        return;
      }
      state.activeRenderJobId = data.job?.id ?? state.activeRenderJobId;
      if (data.job) state.projectHub?.updateRenderJob(data.job, true);
      setStatus(`Render started -> ${nfc(data.job?.outPath || mode)}`);
    } catch (err) {
      state.renderBusy = false;
      updateRenderControlsUi();
      state.projectHub?.updateRenderJob(undefined, false);
      setStatus(`Render failed: ${err?.message || 'error'}`, true);
    }
  };

  dom.renderThumbBtn?.addEventListener('click', () => {
    triggerInAppRender('thumbnail');
  });

  dom.renderMp4Btn?.addEventListener('click', () => {
    triggerInAppRender('mp4');
  });

  dom.renderCancelBtn?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/render/cancel', {
        method: 'POST',
        headers: buildCreatorHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(`Cancel failed: ${data.error || res.status}`, true);
        return;
      }
      if (data.job?.id) recordFinishedRenderJob(data.job.id);
      state.activeRenderJobId = null;
      state.renderBusy = false;
      updateRenderControlsUi();
      setStatus(data.cancelled ? 'Render cancelled' : 'No active render');
    } catch (err) {
      setStatus(`Cancel error: ${err?.message || 'error'}`, true);
    }
  });

  dom.runFullAuditBtn?.addEventListener('click', async () => {
    if (state.auditBusy) return;
    state.auditBusy = true;
    dom.runFullAuditBtn.disabled = true;
    renderFullAuditReport(dom.qaFullReport, { loading: true });
    setStatus('Running 4-Auditor QA…');
    try {
      const res = await fetch('/api/audit', {
        method: 'POST',
        headers: buildCreatorHeaders(),
        body: JSON.stringify({ mode: 'full' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        renderFullAuditReport(dom.qaFullReport, { error: data.error || `HTTP ${res.status}` });
        setStatus(`4-Auditor QA failed: ${data.error || res.status}`, true);
        return;
      }
      renderFullAuditReport(dom.qaFullReport, data);
      setStatus(data.passed ? '4-Auditor QA PASSED' : `4-Auditor QA FAILED (${data.summary?.totalErrors ?? 0} errors)`, !data.passed);
    } catch (err) {
      renderFullAuditReport(dom.qaFullReport, { error: err?.message || 'Audit error' });
      setStatus(`4-Auditor QA error: ${err?.message || 'error'}`, true);
    } finally {
      state.auditBusy = false;
      if (dom.runFullAuditBtn) dom.runFullAuditBtn.disabled = false;
    }
  });

  dom.proxyScaleSelect?.addEventListener('change', () => {
    const raw = Number(dom.proxyScaleSelect.value);
    const allowed = raw === 0.25 || raw === 0.5 || raw === 0.75 || raw === 1 ? raw : 1;
    state.proxyScale = allowed;
    applyProxyCanvasDimensions();
    renderCurrentFrame();
    setStatus(`Proxy scrub: ${allowed}x`);
  });

  dom.exportTimingsBtn?.addEventListener('click', () => {
    exportTimingsJson({ rethrow: false }).catch(() => {});
  });

  dom.exportBtn.addEventListener('click', () => {
    exportExcalidrawJson({ rethrow: false }).catch(() => {});
  });

  dom.openSceneBtn?.addEventListener('click', async () => {
    if (state.pendingLocalOpen) return;
    const desktopToken = getDesktopToken();
    if (!desktopToken) return;
    state.pendingLocalOpen = true;
    dom.openSceneBtn.disabled = true;
    try {
      const res = await fetch('/api/desktop/open-scene', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fremion-Token': getCsrfToken(),
          'X-Fremion-Desktop-Token': desktopToken,
        },
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(`Open scene failed: ${data.error || res.status}`, true);
        return;
      }
      if (data.cancelled) {
        setStatus('Open scene cancelled');
        return;
      }
      if (data.version == null || state.lastOpenedSceneVersion !== data.version) {
        state.lastOpenedSceneVersion = data.version ?? state.lastOpenedSceneVersion;
        clearUndoHistory();
        renderFullAuditReport(dom.qaFullReport, null);
        await loadActiveScene({ preserveFrame: false });
        await refreshSceneList();
      }
      setStatus(`Opened ${nfc(data.id || 'scene')}`);
    } catch (err) {
      setStatus(`Open scene failed: ${err?.message || 'error'}`, true);
    } finally {
      state.pendingLocalOpen = false;
      if (dom.openSceneBtn) {
        dom.openSceneBtn.disabled = false;
      }
    }
  });

  dom.importBtn.addEventListener('click', () => {
    dom.importFile.value = '';
    dom.importFile.click();
  });

  dom.importFile.addEventListener('change', async () => {
    const file = dom.importFile.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await fetch('/api/excalidraw/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fremion-Token': getCsrfToken(),
        },
        body: text,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setStatus(`Import rejected: ${errJson.error || res.status}`, true);
        return;
      }
      await loadActiveScene({ preserveFrame: true });
      setStatus('Imported .excalidraw');
    } catch (err) {
      setStatus(`Import failed: ${err?.message || 'error'}`, true);
    }
  });

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      updateStageScale();
      state.motionPanel?.reframeOnResize?.();
    });
    ro.observe(dom.stageViewport);
  }
  const handleWindowResize = () => {
    syncModeBarOverflow();
    updateStageScale();
    state.motionPanel?.reframeOnResize?.();
  };
  window.addEventListener('resize', handleWindowResize);
  window.addEventListener('load', updateStageScale);

  const es = new EventSource('/api/events');
  state.eventSource = es;
  es.addEventListener('scene-updated', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    if (info && Object.hasOwn(info, 'boardError')) {
      state.boardError = info.boardError ?? null;
      if (state.boardError) {
        state.boardCanvas?.setCorruptedError(state.boardError);
      } else if (state.boardCanvas?.isCorrupted) {
        state.boardCanvas.refresh({ fitIfEmpty: true }).catch(() => {});
      }
    }
    if (info?.version != null && info.version === state.lastOpenedSceneVersion) {
      return;
    }
    const localTargetMode = state.pendingOpenTargetMode;
    if ((localTargetMode || state.pendingLocalOpen) && info?.version != null) {
      state.lastOpenedSceneVersion = info.version;
    }
    const preserveFrame = (state.pendingLocalOpen || Boolean(localTargetMode)) ? false : !Boolean(info?.scenePath);
    if (info?.scenePath && state.workspaceMode === 'home') {
      setWorkspaceMode(localTargetMode || 'stage');
    }
    const loadPromise = loadActiveScene({ preserveFrame }).catch((err) => {
      setStatus(`Reload failed: ${err?.message || 'error'}`, true);
    });
    if (localTargetMode) {
      state.pendingOpenLoadPromise = loadPromise;
    }
  });
  es.addEventListener('scene-reloaded', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    loadActiveScene({ preserveFrame: true })
      .then(() => {
        if (info?.file) {
          setStatus(`Hot-reloaded ${info.file}`);
        }
      })
      .catch((err) => {
        setStatus(`Hot-reload failed: ${err?.message || 'error'}`, true);
      });
  });
  es.addEventListener('scene-reload-error', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    const detail = info?.error || 'Scene reload error';
    const prefix = info?.file ? `Reload failed (${info.file}): ` : 'Reload failed: ';
    setStatus(`${prefix}${detail}`, true);
  });
  es.addEventListener('sidecar-updated', (ev) => {
    let data = null;
    try {
      data = JSON.parse(ev.data || '{}');
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;
    if (data.version === state.lastLocalCommitVersion) return;

    if (data.kind === 'layout' && data.layout) {
      state.proposalPreview = null;
      state.collabPanel?.clearPreview({ silent: true });
      state.layoutSidecar = data.layout;
      if (state.baseLayoutDefaults) {
        applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, state.baseLayoutDefaults, { isBaseReset: true });
      }
      if (state.contentSidecar && state.compCtx?.stage) {
        try {
          applyContentSidecar(state.compCtx.stage, state.compCtx.timeline, state.contentSidecar, {
            svgXmlBySrc: state.contentSvgXmlBySrc ?? {},
          });
        } catch (err) {
          setStatus(t('content.errContentSidecar', { error: err?.message || 'invalid' }), true);
        }
      }
      applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, data.layout);
      state.objectWorkspace?.applyNodeStatesToStage?.();
      if (data.spatialWorld) {
        state.spatialWorld = extractClientSpatialWorld(
          state.compCtx?.stage,
          state.compCtx?.timeline,
          data.spatialWorld,
        );
      }
      renderMarkers();
      renderCurrentFrame();
      setStatus('Applied layout sidecar');
    } else if (data.kind === 'timings') {
      applyTimelineMetaUpdate(data);
      setStatus('Applied timings sidecar');
    } else if (data.kind === 'content') {
      const nextContent = data.content ?? createEmptyContentSidecar();
      const nextVersion = typeof data.version === 'number' ? data.version : null;
      if (nextVersion !== null && state.pendingLocalContentVersions.has(nextVersion)) return;
      if (nextVersion !== null && nextVersion < getMaxContentVersion()) return;
      const sseLoadSeq = state.loadSeq;
      const applySeq = ++state.contentApplySeq;
      if (nextVersion !== null) state.activeContentApplyVersions.set(applySeq, nextVersion);
      preloadBrowserContentSvgs(nextContent)
        .then((svgXmlBySrc) => {
          state.activeContentApplyVersions.delete(applySeq);
          if (state.loadSeq !== sseLoadSeq || state.contentApplySeq !== applySeq) return;
          if (nextVersion !== null && state.pendingLocalContentVersions.has(nextVersion)) return;
          if (nextVersion !== null && nextVersion < state.sceneVersion) return;
          if (nextVersion !== null) state.sceneVersion = nextVersion;
          state.contentSidecar = nextContent;
          if (data.editability) {
            state.editability = data.editability;
          }
          state.contentSvgXmlBySrc = svgXmlBySrc;
          if (state.compCtx?.stage) {
            if (state.baseLayoutDefaults) {
              applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, state.baseLayoutDefaults, { isBaseReset: true });
            }
            applyContentSidecar(state.compCtx.stage, state.compCtx.timeline, nextContent, { svgXmlBySrc });
            if (state.layoutSidecar) {
              applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, state.layoutSidecar);
            }
            state.objectWorkspace?.applyNodeStatesToStage?.();
          }
          state.audioPreparedVersion = null;
          refreshWaveformPeaks();
          state.contentEditor?.refresh({ reason: 'sse' });
          state.projectHub?.renderOutliner?.({ force: true, onlyIfVisible: true });
          renderMarkers();
          renderCurrentFrame();
          setStatus('Applied content sidecar');
        })
        .catch((err) => {
          state.activeContentApplyVersions.delete(applySeq);
          if (state.loadSeq === sseLoadSeq && state.contentApplySeq === applySeq) {
            setStatus(t('content.errContentSidecar', { error: err?.message || 'failed' }), true);
          }
        });
    }
  });
  es.addEventListener('scene-switched', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    if (info && Object.hasOwn(info, 'boardError')) {
      state.boardError = info.boardError ?? null;
      if (state.boardError) {
        state.boardCanvas?.setCorruptedError(state.boardError);
      } else if (state.boardCanvas?.isCorrupted) {
        state.boardCanvas.refresh({ fitIfEmpty: true }).catch(() => {});
      }
    }
    if (info?.version != null && info.version === state.lastOpenedSceneVersion) {
      refreshSceneList().catch(() => {});
      return;
    }
    if (info?.version != null) {
      state.lastOpenedSceneVersion = info.version;
    }
    clearUndoHistory();
    renderFullAuditReport(dom.qaFullReport, null);
    const loadPromise = loadActiveScene({ preserveFrame: false, version: info?.version ?? null });
    const switchSeq = state.loadSeq;
    loadPromise
      .then(() => {
        if (state.loadSeq !== switchSeq) return;
        return refreshSceneList();
      })
      .then(() => {
        if (state.loadSeq !== switchSeq) return;
        setStatus(`Switched to ${nfc(info?.id || info?.relPath || 'scene')}`);
      })
      .catch((err) => {
        if (state.loadSeq !== switchSeq) return;
        setStatus(`Scene switch reload failed: ${err?.message || 'error'}`, true);
      });
  });
  es.addEventListener('render-progress', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    if (info?.jobId && state.finishedRenderJobIds.has(info.jobId)) {
      return;
    }
    if (info?.jobId) state.activeRenderJobId = info.jobId;
    state.renderBusy = true;
    updateRenderControlsUi();
    state.projectHub?.updateRenderJob(info, true);
    const pct = Number.isFinite(info?.progress) ? Math.round(info.progress * 100) : 0;
    setStatus(`Rendering ${info?.mode || 'output'} (${pct}%) -> ${nfc(info?.outPath || '')}`);
  });
  es.addEventListener('render-complete', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    if (info?.jobId) recordFinishedRenderJob(info.jobId);
    state.activeRenderJobId = null;
    state.renderBusy = false;
    updateRenderControlsUi();
    state.projectHub?.updateRenderJob({ ...(info || {}), status: 'completed', progress: 1 }, false);
    setStatus(`Render complete -> ${nfc(info?.outPath || '')}`);
  });
  es.addEventListener('render-cancelled', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    if (info?.jobId) recordFinishedRenderJob(info.jobId);
    state.activeRenderJobId = null;
    state.renderBusy = false;
    updateRenderControlsUi();
    state.projectHub?.updateRenderJob({ ...(info || {}), status: 'cancelled' }, false);
    setStatus(`Render cancelled (${nfc(info?.outPath || '')})`);
  });
  es.addEventListener('render-error', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    if (info?.jobId) recordFinishedRenderJob(info.jobId);
    state.activeRenderJobId = null;
    state.renderBusy = false;
    updateRenderControlsUi();
    state.projectHub?.updateRenderJob({ ...(info || {}), status: 'error' }, false);
    setStatus(`Render error: ${nfc(info?.error || 'failed')}`, true);
  });
  es.addEventListener('timeline-updated', async () => {
    try {
      const res = await fetch('/api/scene', { cache: 'no-store' });
      if (!res.ok) return;
      const meta = await res.json();
      applyTimelineMetaUpdate(meta);
    } catch {
      // ignore transient SSE update errors
    }
  });
  es.addEventListener('board-updated', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    if (info && Object.hasOwn(info, 'boardError')) {
      state.boardError = info.boardError ?? null;
      if (state.boardError) {
        state.boardCanvas?.setCorruptedError(state.boardError);
        return;
      }
    }
    state.boardCanvas?.handleServerUpdate(info || {});
  });
  es.addEventListener('project-updated', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    state.projectHome?.handleServerUpdate?.(info || {});
  });
  es.addEventListener('sequence-updated', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    state.sequencePanel?.handleServerUpdate?.(info || {});
    state.previewTheater?.handleSequenceUpdated?.(info || {});
  });
  es.addEventListener('workspace-updated', (ev) => {
    let info = null;
    try {
      info = JSON.parse(ev.data || '{}');
    } catch {
      info = null;
    }
    state.objectWorkspace?.handleServerUpdate?.(info || {});
  });
  es.addEventListener('assets-updated', () => {
    state.assetBrowserV2?.handleServerUpdate?.();
  });
  es.addEventListener('components-updated', () => {
    state.componentLibrary?.handleServerUpdate?.();
  });
  es.addEventListener('design-system-updated', () => {
    state.designSystemPanel?.handleServerUpdate?.();
  });
  es.addEventListener('camera-updated', () => {
    state.cameraPanel?.handleServerUpdate?.();
  });
  es.addEventListener('motion-updated', () => {
    state.motionPanel?.handleServerUpdate?.();
  });
  es.addEventListener('compositor-updated', () => {
    state.vfxGraphPanel?.handleServerUpdate?.('compositor');
  });
  es.addEventListener('graph-updated', () => {
    state.vfxGraphPanel?.handleServerUpdate?.('graph');
  });
  es.addEventListener('render-queue-updated', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    state.renderQueuePanel?.handleServerUpdate?.(info || null);
  });
  es.addEventListener('workspace-layout-updated', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    state.dockLayout?.handleServerUpdate?.(info || null);
  });
  es.addEventListener('scene-created', () => {
    refreshSceneList().catch(() => {});
  });
  es.addEventListener('collab-presence', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    if (Array.isArray(info?.active) && state.collabPanel) {
      state.collabPanel.setPresence(info.active);
      return;
    }
    refreshCollabState().catch(() => {});
  });
  for (const collabEvt of ['collab-annotation', 'collab-proposal', 'collab-message', 'collab-history']) {
    es.addEventListener(collabEvt, (ev) => {
      if (collabEvt === 'collab-history') {
        let info = null;
        try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
        const isSelfHistory = info?.clientId && info.clientId === getStudioClientId();
        if (!isSelfHistory) {
          state.lastUndoSource = 'server';
          if ((info?.action === 'undo' || info?.action === 'redo') && !state.history.isApplying) {
            reconcileLocalStacksForServerTarget(info?.entry?.target);
          }
        }
      }
      refreshCollabState().catch(() => {});
    });
  }
  es.addEventListener('collab-seek', (ev) => {
    let info = null;
    try { info = JSON.parse(ev.data || '{}'); } catch { info = null; }
    if (Number.isInteger(info?.frame)) {
      if (state.isPlaying) pausePlayback();
      seekToFrame(info.frame, { emitPresence: false });
      const actorName = nfc(info?.author?.name || t('presence.ai'));
      setStatusKey('status.agentSeek', { name: actorName, frame: info.frame });
    }
  });

  const cleanup = () => {
    pausePlayback();
    document.removeEventListener('pointerdown', handleModeMorePointerDown);
    MODE_MORE_MQL?.removeEventListener?.('change', handleModeMqlChange);
    window.removeEventListener('resize', handleWindowResize);
    if (state.boardCanvas) {
      state.boardCanvas.dispose();
      state.boardCanvas = null;
    }
    if (state.contentEditor) {
      state.contentEditor.dispose();
      state.contentEditor = null;
    }
    if (state.timelineEditor) {
      state.timelineEditor.dispose();
      state.timelineEditor = null;
    }
    if (state.commandPalette) {
      state.commandPalette.dispose();
      state.commandPalette = null;
    }
    if (state.projectHub) {
      state.projectHub.dispose();
      state.projectHub = null;
    }
    if (state.collabPanel) {
      state.collabPanel.dispose();
      state.collabPanel = null;
    }
    if (state.projectHome) {
      state.projectHome.dispose();
      state.projectHome = null;
    }
    if (state.sequencePanel) {
      state.sequencePanel.dispose();
      state.sequencePanel = null;
    }
    if (state.previewTheater) {
      state.previewTheater.dispose();
      state.previewTheater = null;
    }
    if (state.compositionGuides) {
      state.compositionGuides.dispose();
      state.compositionGuides = null;
    }
    if (state.objectWorkspace) {
      state.objectWorkspace.dispose();
      state.objectWorkspace = null;
    }
    if (state.assetBrowserV2) {
      state.assetBrowserV2.dispose();
      state.assetBrowserV2 = null;
    }
    if (state.componentLibrary) {
      state.componentLibrary.dispose();
      state.componentLibrary = null;
    }
    if (state.designSystemPanel) {
      state.designSystemPanel.dispose();
      state.designSystemPanel = null;
    }
    if (state.cameraPanel) {
      state.cameraPanel.dispose();
      state.cameraPanel = null;
    }
    if (state.motionPanel) {
      state.motionPanel.dispose();
      state.motionPanel = null;
    }
    if (state.vfxGraphPanel) {
      state.vfxGraphPanel.dispose();
      state.vfxGraphPanel = null;
    }
    if (state.renderQueuePanel) {
      state.renderQueuePanel.dispose();
      state.renderQueuePanel = null;
    }
    if (state.dockLayout) {
      state.dockLayout.dispose();
      state.dockLayout = null;
    }
    if (state.eventSource) {
      try {
        state.eventSource.close();
      } catch {
        // ignore
      }
      state.eventSource = null;
    }
    if (state.waveform) {
      state.waveform.dispose();
      state.waveform = null;
    }
    if (state.gizmo) {
      state.gizmo.dispose();
      state.gizmo = null;
    }
    if (state.dopeSheet) {
      state.dopeSheet.dispose();
      state.dopeSheet = null;
    }
    if (state.minimap) {
      state.minimap.dispose();
      state.minimap = null;
    }
    if (state.characterPanel) {
      state.characterPanel.destroy();
      state.characterPanel = null;
    }
    state.characterOverrides.clear();
    state.previewCharacterSlot = null;
    if (state.player) {
      try {
        state.player.dispose();
      } catch {
        // ignore
      }
      state.player = null;
    }
  };

  window.addEventListener('pagehide', cleanup);
  window.addEventListener('beforeunload', cleanup);
}

bindEvents();
initStudioControllers();
const _initParams = new URLSearchParams(window.location.search || '');
const _initialMode = (_initParams.get('view') === 'home' || (_initParams.get('desktop') === '1' && !_initParams.get('scene')))
  ? 'home'
  : 'stage';
setWorkspaceMode(_initialMode);
updateLanguageUi();
updateDesktopControlsUi();
updateUndoRedoUi();
updateRenderControlsUi();
updateStageScale();
try {
  await loadActiveScene({ preserveFrame: false });
  await refreshSceneList();
  await hydrateRenderStatus();
  await refreshCollabState();
} catch (err) {
  setStatus(`Studio init error: ${err?.message || 'unknown'}`, true);
}
