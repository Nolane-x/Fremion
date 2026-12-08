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
  Timeline,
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
} from '/qa-overlay.js';
import { StageGizmoController } from '/stage-gizmo.js';
import { DopeSheetController } from '/dope-sheet.js';
import { SpatialMinimapController } from '/spatial-minimap.js';
import { CharacterPanelController, detectStickCharacterRigs } from '/character-panel.js';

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

const dom = {
  sceneTitle: document.getElementById('scene-title'),
  sceneMeta: document.getElementById('scene-meta'),
  openSceneBtn: document.getElementById('open-scene-btn'),
  playBtn: document.getElementById('play-btn'),
  audioBtn: document.getElementById('audio-btn'),
  safeGridBtn: document.getElementById('safe-grid-btn'),
  rippleModeBtn: document.getElementById('ripple-mode-btn'),
  curveEditorBtn: document.getElementById('curve-editor-btn'),
  qaOverlayBtn: document.getElementById('qa-overlay-btn'),
  proxyScaleSelect: document.getElementById('proxy-scale-select'),
  dopeSheetToggleBtn: document.getElementById('dope-sheet-toggle-btn'),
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
  gizmoSnapBtn: document.getElementById('gizmo-snap-btn'),
  gizmoReadout: document.getElementById('gizmo-readout'),
  characterDirectorPanel: document.getElementById('character-director-panel'),
  spatialMinimapSection: document.getElementById('spatial-minimap-section'),
  spatialMinimapToggleBtn: document.getElementById('spatial-minimap-toggle-btn'),
  spatialMinimapCanvas: document.getElementById('spatial-minimap-canvas'),
  dopeSheetPanel: document.getElementById('dope-sheet-panel'),
  dopeSheetTracks: document.getElementById('dope-sheet-tracks'),
  qaSummary: document.getElementById('qa-summary'),
  waveformCanvas: document.getElementById('waveform-canvas'),
  waveformMarkerTrack: document.getElementById('waveform-marker-track'),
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
  muted: false,
  playToken: 0,
  rafId: null,
  playStartPerfMs: 0,
  playStartFrame: 0,
  player: null,
  waveform: null,
  curveEditor: null,
  gizmo: null,
  dopeSheet: null,
  minimap: null,
  characterPanel: null,
  characterOverrides: new Map(),
  previewCharacterSlot: null,
  dopeDragSnapshot: null,
  layoutSidecar: { version: 1, nodes: {}, waypoints: {} },
  spatialWorld: { zones: [], waypoints: [], overviewCamera: null },
  audioPreparedVersion: null,
  audioPreparingVersion: 0,
  audioPreparePromise: null,
  audioPrepareChain: Promise.resolve(),
  sceneVersion: 0,
  lastOpenedSceneVersion: null,
  pendingLocalOpen: false,
  loadSeq: 0,
  eventSource: null,
};

function setStatus(message, isError = false) {
  if (!dom.statusBanner) return;
  dom.statusBanner.textContent = nfc(message);
  dom.statusBanner.classList.toggle('fm-status-error', Boolean(isError));
}

function updateStageScale() {
  const rect = dom.stageViewport.getBoundingClientRect();
  const availW = Math.max(16, rect.width - 16);
  const availH = Math.max(16, rect.height - 16);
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

  const visit = (node, layer, hostMat = null, hostParallax = null) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    if (node.id !== 'stage_root' && node.id !== 'stage_hud') {
      let bounds = { x: 0, y: 0, width: 0, height: 0 };
      try {
        bounds = computeHostedBounds(node, hostMat, hostParallax);
      } catch {
        bounds = { x: 0, y: 0, width: 0, height: 0 };
      }
      rows.push({
        id: nfc(node.id || 'node'),
        type: nfc(node.constructor?.name || node.type || 'Node'),
        layer,
        opacity: Number.isFinite(node.opacity) ? node.opacity : 1,
        visible: node.visible !== false,
        bounds: {
          x: Number.isFinite(bounds?.x) ? bounds.x : 0,
          y: Number.isFinite(bounds?.y) ? bounds.y : 0,
          width: Number.isFinite(bounds?.width) ? bounds.width : 0,
          height: Number.isFinite(bounds?.height) ? bounds.height : 0,
        },
      });
    }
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
        visit(pNode, layer, nextHostMat, effParallax);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, layer, hostMat, hostParallax);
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
    state.compCtx.camera,
    state.width,
    state.height,
    t,
  );

  const existingRows = Array.from(dom.boundsInspector.children);
  const canReuse = existingRows.length === nodes.length
    && existingRows.every((row, idx) => row.dataset.nodeId === nodes[idx].id);

  if (canReuse) {
    for (let i = 0; i < nodes.length; i++) {
      const item = nodes[i];
      const row = existingRows[i];
      const b = item.bounds;
      const nextTitle = `${item.id} (${item.type})`;
      const nextMeta = `op:${safeNum(item.opacity, 2)} [${safeNum(b.x, 0)},${safeNum(b.y, 0)} ${safeNum(b.width, 0)}×${safeNum(b.height, 0)}]`;
      if (row.firstChild && row.firstChild.textContent !== nextTitle) {
        row.firstChild.textContent = nextTitle;
      }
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
      row.dataset.nodeId = item.id;
      row.addEventListener('click', () => {
        state.gizmo?.selectNode(item.id);
      });

      const title = document.createElement('div');
      title.className = 'fm-bound-id';
      title.textContent = `${item.id} (${item.type})`;

      const meta = document.createElement('div');
      meta.className = 'fm-bound-meta';
      const b = item.bounds;
      meta.textContent = `op:${safeNum(item.opacity, 2)} [${safeNum(b.x, 0)},${safeNum(b.y, 0)} ${safeNum(b.width, 0)}×${safeNum(b.height, 0)}]`;

      row.appendChild(title);
      row.appendChild(meta);
      frag.appendChild(row);
    }
    dom.boundsInspector.appendChild(frag);
  }
  state.dopeSheet?.updatePlayhead(frame, state.durationInFrames);
  updateMarkerActiveStates(t);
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
    renderQaSummary(dom.qaSummary, null, false);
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

function renderCurrentFrame() {
  if (!state.comp || !state.compCtx) return;
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  const frame = clampInt(state.currentFrame, 0, maxFrame);
  state.currentFrame = frame;

  const fps = state.fps > 0 ? state.fps : 60;
  const t = frame / fps;

  state.comp.evaluate(frame, state.compCtx);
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
  state.minimap?.draw();
  renderQaPass(frame);
}

function seekToFrame(targetFrame) {
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  const clamped = clampInt(targetFrame, 0, maxFrame);
  state.currentFrame = clamped;
  renderCurrentFrame();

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
    dom.masteringReadout.textContent = 'Preview: -14.0 LUFS / -1.0 dBTP';
    dom.masteringReadout.dataset.masteringActive = 'false';
    return;
  }
  const ms = state.player.getMasteringState();
  const meas = Number.isFinite(ms.measuredLufs) ? `${safeNum(ms.measuredLufs, 1)}` : 'silent';
  const gain = safeNum(ms.makeupGainDb, 1);
  const tLufs = Number.isFinite(ms.targetLufs) ? ms.targetLufs.toFixed(1) : '-14.0';
  const tpDb = Number.isFinite(ms.truePeakDb) ? ms.truePeakDb.toFixed(1) : '-1.0';
  dom.masteringReadout.textContent = `Preview: ${tLufs} LUFS / ${tpDb} dBTP`;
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
  dom.playBtn.textContent = state.isPlaying ? 'Pause' : 'Play';
  dom.playBtn.setAttribute('aria-pressed', String(state.isPlaying));
}

function updateAudioButtonUi() {
  dom.audioBtn.textContent = state.muted ? 'Audio: Muted' : 'Audio: On';
  dom.audioBtn.setAttribute('aria-pressed', String(state.muted));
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

function applyLayoutToStage(stage, timeline, layout) {
  if (!stage || !layout || typeof layout !== 'object') return;
  const nodesMap = layout.nodes && typeof layout.nodes === 'object' ? layout.nodes : {};
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const keys = [nfc(node.id), nfc(node.meta?.fremion?.nodeId)].filter(Boolean);
    for (const k of keys) {
      if (Object.hasOwn(nodesMap, k)) {
        const patch = nodesMap[k];
        if (patch && typeof patch === 'object') {
          for (const prop of ['x', 'y', 'scaleX', 'scaleY', 'rotation']) {
            if (Number.isFinite(patch[prop])) {
              node[prop] = patch[prop];
              if (node._initialState && typeof node._initialState === 'object') {
                node._initialState[prop] = patch[prop];
              }
            }
          }
          node.invalidateBounds?.();
        }
        break;
      }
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

async function loadActiveScene({ preserveFrame = true } = {}) {
  const loadSeq = ++state.loadSeq;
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

  const sceneDef = mod.default && typeof mod.default === 'object'
    ? { ...mod.default, ...mod }
    : { ...mod };

  const width = Number.isFinite(sceneDef.width) && sceneDef.width > 0 ? sceneDef.width : (meta.width || 1920);
  const height = Number.isFinite(sceneDef.height) && sceneDef.height > 0 ? sceneDef.height : (meta.height || 1080);
  const fps = Number.isFinite(sceneDef.fps) && sceneDef.fps > 0 ? sceneDef.fps : (meta.fps || 60);
  const durationInFrames = Number.isInteger(sceneDef.durationInFrames) && sceneDef.durationInFrames >= 1
    ? sceneDef.durationInFrames
    : (meta.durationInFrames || 1);
  const id = nfc(sceneDef.id || meta.id || 'fremion_scene');

  state.sceneMeta = meta;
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

  if (meta.timingsSidecar) {
    try {
      timeline.loadTimings(meta.timingsSidecar);
    } catch {
      // ignore invalid remote timings patch
    }
  }

  state.comp = comp;
  state.compCtx = compCtx;
  state.characterOverrides.clear();
  state.previewCharacterSlot = null;
  state.spatialWorld = extractClientSpatialWorld(compCtx.stage, timeline, meta.spatialWorld);
  applyLayoutToStage(compCtx.stage, timeline, state.layoutSidecar);

  const maxFrame = Math.max(0, durationInFrames - 1);
  state.currentFrame = preserveFrame ? clampInt(state.currentFrame, 0, maxFrame) : 0;

  if (state.characterPanel) {
    state.characterPanel.refresh({ stage: compCtx.stage, timeline });
    await state.characterPanel.loadLibrary().catch(() => {});
    if (loadSeq !== state.loadSeq) return;
    state.characterPanel.refresh({ stage: compCtx.stage, timeline });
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

  document.documentElement.dataset.fmReady = 'true';
  setStatus(`Loaded ${id}`);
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
    if (meta.version !== state.lastLocalCommitVersion) {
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
        markers: meta.markers ?? [],
        beats: meta.beats ?? [],
        chapters: meta.chapters ?? [],
        tweens: meta.tweens ?? [],
        ...(Array.isArray(meta.voiceTracks) ? { voiceTracks: meta.voiceTracks } : {}),
      });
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
      onSeek: (targetFrame) => {
        if (state.isPlaying) pausePlayback();
        if (targetFrame !== state.currentFrame) {
          seekToFrame(targetFrame);
        }
      },
      onMarkerStart: () => {
        const tl = state.compCtx?.timeline;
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
        state.markerDragSnapshot = null;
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
            headers: {
              'Content-Type': 'application/json',
              'X-Fremion-Token': getCsrfToken(),
            },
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
            setStatus(`Marker sync failed: ${errJson.error || res.status}`, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          state.sceneMeta = {
            ...(state.sceneMeta || {}),
            version: data.version,
            durationSec: data.durationSec,
            durationInFrames: data.durationInFrames,
            markers: data.markers,
            beats: data.beats,
            chapters: data.chapters,
            tweens: data.tweens,
          };
          if (effectiveRipple) {
            state.audioPreparedVersion = null;
          }
          syncSceneDurationFromTimeline();
          renderMarkers();
          state.curveEditor?.refreshTweens();
          renderCurrentFrame();
          await refreshWaveformPeaks();
          setStatus(`Marker '${name}' -> ${snappedTime.toFixed(2)}s (ripple=${effectiveRipple ? 'on' : 'off'})`);
        } catch (err) {
          if (preDrag) {
            tl.restoreTimingSnapshot(preDrag);
            tl.bake();
            syncSceneDurationFromTimeline();
            renderMarkers();
            renderCurrentFrame();
          }
          setStatus(`Marker commit failed: ${err?.message || 'error'}`, true);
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
        try {
          tl.setTweenEasing(targetKey, ease);
          tl.bake();
          renderCurrentFrame();

          const res = await fetch('/api/timeline/easing', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Fremion-Token': getCsrfToken(),
            },
            body: JSON.stringify({ order, choreoKey, ease }),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            setStatus(`Easing save failed: ${errJson.error || res.status}`, true);
            return;
          }
          const data = await res.json();
          state.sceneVersion = data.version;
          state.sceneMeta = {
            ...(state.sceneMeta || {}),
            version: data.version,
            tweens: data.tweens,
          };
          state.curveEditor?.refreshTweens();
          setStatus(`Updated easing -> ${data.tween?.easeName || 'custom'}`);
        } catch (err) {
          setStatus(`Easing update failed: ${err?.message || 'error'}`, true);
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
      getStageContext: () => ({
        stage: state.compCtx?.stage ?? null,
        camera: state.compCtx?.camera ?? null,
        width: state.width,
        height: state.height,
        currentFrame: state.currentFrame,
        fps: state.fps,
        waypoints: state.spatialWorld?.waypoints ?? [],
      }),
      onSelectTarget: (sel) => {
        if (sel?.kind === 'waypoint') {
          state.minimap?.setSelectedWaypoint(sel.id);
        } else if (sel?.kind === 'node') {
          state.characterPanel?.setSelectedRig(sel.id);
        }
      },
      onPreviewCharacterIk: ({ id, limb, localPt, worldPt, ikTargets, headLookAt, cancelled }) => {
        if (!id) return;
        const ov = getOrCreateCharacterOverride(id);
        const UNSET = Symbol.for('fremion.unsetHeadLook');
        if (cancelled) {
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
        renderCurrentFrame();
      },
      onPreviewTransform: ({ kind, id, patch }) => {
        if (!state.compCtx?.stage || !patch) return;
        const previewLayout = {
          version: 1,
          nodes: kind === 'node' ? { [id]: patch } : {},
          waypoints: kind === 'waypoint' ? { [id]: patch } : {},
        };
        applyLayoutToStage(state.compCtx.stage, state.compCtx.timeline, previewLayout);
        renderCurrentFrame();
      },
      onCommitTransform: async ({ kind, id, patch }) => {
        if (!patch) return;
        const nextLayout = {
          version: 1,
          nodes: { ...(state.layoutSidecar?.nodes || {}) },
          waypoints: { ...(state.layoutSidecar?.waypoints || {}) },
        };
        if (kind === 'node') {
          nextLayout.nodes[id] = {
            ...(nextLayout.nodes[id] || {}),
            ...patch,
          };
        } else if (kind === 'waypoint') {
          nextLayout.waypoints[id] = {
            ...(nextLayout.waypoints[id] || {}),
            ...patch,
          };
        }
        try {
          const res = await fetch('/api/layout', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Fremion-Token': getCsrfToken(),
            },
            body: JSON.stringify(nextLayout),
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            setStatus(`Layout save failed: ${errJson.error || res.status}`, true);
            return;
          }
          const data = await res.json();
          state.lastLocalCommitVersion = data.version;
          state.sceneVersion = data.version;
          state.layoutSidecar = data.layout;
          applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, data.layout);
          if (data.spatialWorld) {
            state.spatialWorld = extractClientSpatialWorld(
              state.compCtx?.stage,
              state.compCtx?.timeline,
              data.spatialWorld,
            );
          }
          renderMarkers();
          renderCurrentFrame();
          setStatus(`Saved layout (${kind}:${id})`);
        } catch (err) {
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
        state.dopeDragSnapshot = null;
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
        const timingsPayload = tl.exportTimings();
        try {
          const res = await fetch('/api/timings', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Fremion-Token': getCsrfToken(),
            },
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
        const ov = getOrCreateCharacterOverride(rig.id);
        ov.characterFps = fpsVal;
      },
      onChangeExpression: (rig, expr) => {
        if (!rig?.id) return;
        const ov = getOrCreateCharacterOverride(rig.id);
        ov.expression = expr;
      },
      onApplyPose: (rig, pose) => {
        if (!rig?.id) return;
        const ov = getOrCreateCharacterOverride(rig.id);
        ov.pose = pose.id;
        delete ov.ikTargets;
        if (pose.expression) ov.expression = pose.expression;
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
      onScheduleAction: (rig) => {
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
        syncSceneDurationFromTimeline();
        renderMarkers();
      },
      onClearIk: (rig) => {
        if (!rig?.id) return;
        const ov = state.characterOverrides.get(nfc(rig.id));
        if (ov) {
          delete ov.ikTargets;
          delete ov.headLookAt;
        }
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
      getSpatialData: () => ({
        zones: state.spatialWorld?.zones ?? [],
        waypoints: state.spatialWorld?.waypoints ?? [],
        camera: state.compCtx?.camera ?? null,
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
    setStatus(`Ripple mode ${state.rippleMode ? 'enabled' : 'disabled'}`);
  });

  dom.qaOverlayBtn?.addEventListener('click', () => {
    state.showQaOverlay = !state.showQaOverlay;
    dom.qaOverlayBtn.setAttribute('aria-pressed', String(state.showQaOverlay));
    renderCurrentFrame();
  });

  dom.proxyScaleSelect?.addEventListener('change', () => {
    const raw = Number(dom.proxyScaleSelect.value);
    const allowed = raw === 0.25 || raw === 0.5 || raw === 1 ? raw : 1;
    state.proxyScale = allowed;
    applyProxyCanvasDimensions();
    renderCurrentFrame();
    setStatus(`Proxy scrub: ${allowed}x`);
  });

  dom.exportTimingsBtn?.addEventListener('click', async () => {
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
        setStatus('Timings export unavailable', true);
        return;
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
      setStatus('Exported .timings.json');
    } catch (err) {
      setStatus(`Timings export failed: ${err?.message || 'error'}`, true);
    }
  });

  dom.exportBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/excalidraw/export', { cache: 'no-store' });
      if (!res.ok) {
        setStatus(`Export failed: HTTP ${res.status}`, true);
        return;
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
      setStatus('Exported .excalidraw');
    } catch (err) {
      setStatus(`Export failed: ${err?.message || 'error'}`, true);
    }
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
        await loadActiveScene({ preserveFrame: false });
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
    const ro = new ResizeObserver(() => updateStageScale());
    ro.observe(dom.stageViewport);
  }
  window.addEventListener('resize', updateStageScale);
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
    if (info?.version != null && info.version === state.lastOpenedSceneVersion) {
      return;
    }
    if (state.pendingLocalOpen && info?.version != null) {
      state.lastOpenedSceneVersion = info.version;
    }
    const preserveFrame = state.pendingLocalOpen ? false : !Boolean(info?.scenePath);
    loadActiveScene({ preserveFrame }).catch((err) => {
      setStatus(`Reload failed: ${err?.message || 'error'}`, true);
    });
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
      state.layoutSidecar = data.layout;
      applyLayoutToStage(state.compCtx?.stage, state.compCtx?.timeline, data.layout);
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
    }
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

  const cleanup = () => {
    pausePlayback();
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
updatePlayButtonUi();
updateAudioButtonUi();
updateDesktopControlsUi();
updateStageScale();
try {
  await loadActiveScene({ preserveFrame: false });
} catch (err) {
  setStatus(`Studio init error: ${err?.message || 'unknown'}`, true);
}
