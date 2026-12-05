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
} from '/src/index.js';
import { WaveformStripController } from '/waveform.js';
import { CurveEditorPopover } from '/curve-editor.js';
import {
  runLiveQaAudit,
  drawVisualAuditOverlay,
  renderQaSummary,
} from '/qa-overlay.js';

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
  playBtn: document.getElementById('play-btn'),
  audioBtn: document.getElementById('audio-btn'),
  safeGridBtn: document.getElementById('safe-grid-btn'),
  rippleModeBtn: document.getElementById('ripple-mode-btn'),
  curveEditorBtn: document.getElementById('curve-editor-btn'),
  qaOverlayBtn: document.getElementById('qa-overlay-btn'),
  exportTimingsBtn: document.getElementById('export-timings-btn'),
  exportBtn: document.getElementById('export-excalidraw-btn'),
  importBtn: document.getElementById('import-excalidraw-btn'),
  importFile: document.getElementById('import-excalidraw-file'),
  stageViewport: document.getElementById('stage-viewport'),
  stageScaleBox: document.getElementById('stage-scale-box'),
  canvas: document.getElementById('fm-stage'),
  mathLayer: document.getElementById('fm-math-layer'),
  qaOverlay: document.getElementById('qa-overlay'),
  qaSummary: document.getElementById('qa-summary'),
  waveformCanvas: document.getElementById('waveform-canvas'),
  waveformMarkerTrack: document.getElementById('waveform-marker-track'),
  curvePopover: document.getElementById('curve-editor-popover'),
  scrubber: document.getElementById('frame-scrubber'),
  scrubberCounter: document.getElementById('scrubber-counter'),
  frameReadout: document.getElementById('frame-readout'),
  statusBanner: document.getElementById('status-banner'),
  markersList: document.getElementById('markers-list'),
  timelineMarkers: document.getElementById('timeline-markers'),
  boundsInspector: document.getElementById('bounds-inspector'),
};

const canvasCtx = dom.canvas.getContext('2d');

const state = {
  sceneMeta: null,
  comp: null,
  compCtx: null,
  width: 1920,
  height: 1080,
  fps: 60,
  durationInFrames: 1,
  currentFrame: 0,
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
  audioPreparedVersion: null,
  audioPreparingVersion: 0,
  audioPreparePromise: null,
  audioPrepareChain: Promise.resolve(),
  sceneVersion: 0,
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

function invalidateTreeBounds(node) {
  if (!node) return;
  if (typeof node.invalidateBounds === 'function') {
    node.invalidateBounds();
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      invalidateTreeBounds(child);
    }
  }
}

function collectNodes(stage, camera, width, height, t) {
  const rows = [];
  if (!stage) return rows;

  const visit = (node, layer) => {
    if (!node) return;
    if (node.id !== 'stage_root' && node.id !== 'stage_hud') {
      let bounds = { x: 0, y: 0, width: 0, height: 0 };
      try {
        if (typeof node.getScreenBounds === 'function') {
          bounds = node.getScreenBounds(camera, width, height, t);
        }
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
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, layer);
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
    const qaResult = runLiveQaAudit(state.compCtx.stage, dom.canvas, frame);
    drawVisualAuditOverlay(dom.qaOverlay, qaResult);
    renderQaSummary(dom.qaSummary, qaResult, true);
  } catch (err) {
    setStatus(`QA Audit error: ${err?.message || 'error'}`, true);
  }
}

function renderCurrentFrame() {
  if (!state.comp || !state.compCtx) return;
  const maxFrame = Math.max(0, state.durationInFrames - 1);
  const frame = clampInt(state.currentFrame, 0, maxFrame);
  state.currentFrame = frame;

  const fps = state.fps > 0 ? state.fps : 60;
  const t = frame / fps;

  state.comp.evaluate(frame, state.compCtx);
  state.compCtx.stage.renderFrame(canvasCtx, t, {
    frame,
    showGrid: state.showGrid,
  });

  renderInspector();
  state.waveform?.draw();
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

function hasNodeType(node, typeName) {
  if (!node) return false;
  const t = node.constructor?.name || node.type || '';
  if (t === typeName) return true;
  if (Array.isArray(node.children)) {
    return node.children.some((c) => hasNodeType(c, typeName));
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

  dom.canvas.width = width;
  dom.canvas.height = height;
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

  state.comp = comp;
  state.compCtx = compCtx;

  const maxFrame = Math.max(0, durationInFrames - 1);
  state.currentFrame = preserveFrame ? clampInt(state.currentFrame, 0, maxFrame) : 0;

  renderMarkers();
  renderCurrentFrame();

  await preloadFontsForScene(compCtx.stage);
  if (loadSeq !== state.loadSeq) return;

  invalidateTreeBounds(compCtx.stage.root);
  invalidateTreeBounds(compCtx.stage.hud);
  syncSceneDurationFromTimeline();
  renderMarkers();
  state.curveEditor?.refreshTweens();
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
  state.sceneMeta = meta;
  if (typeof meta.version === 'number') {
    state.sceneVersion = meta.version;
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
        markers: meta.markers ?? [],
        beats: meta.beats ?? [],
        chapters: meta.chapters ?? [],
        tweens: meta.tweens ?? [],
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
            headers: { 'Content-Type': 'application/json' },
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
            headers: { 'Content-Type': 'application/json' },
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
        headers: { 'Content-Type': 'application/json' },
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
  es.addEventListener('scene-updated', () => {
    loadActiveScene({ preserveFrame: true }).catch((err) => {
      setStatus(`Reload failed: ${err?.message || 'error'}`, true);
    });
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
updateStageScale();
try {
  await loadActiveScene({ preserveFrame: false });
} catch (err) {
  setStatus(`Studio init error: ${err?.message || 'unknown'}`, true);
}
