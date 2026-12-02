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
  exportBtn: document.getElementById('export-excalidraw-btn'),
  importBtn: document.getElementById('import-excalidraw-btn'),
  importFile: document.getElementById('import-excalidraw-file'),
  stageViewport: document.getElementById('stage-viewport'),
  stageScaleBox: document.getElementById('stage-scale-box'),
  canvas: document.getElementById('fm-stage'),
  mathLayer: document.getElementById('fm-math-layer'),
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
  isPlaying: false,
  muted: false,
  playToken: 0,
  rafId: null,
  playStartPerfMs: 0,
  playStartFrame: 0,
  player: null,
  audioPreparedVersion: 0,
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

  const fps = state.fps > 0 ? state.fps : 60;
  const maxFrame = Math.max(0, state.durationInFrames - 1);

  const listFrag = document.createDocumentFragment();
  const chipFrag = document.createDocumentFragment();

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
  state.audioPreparedVersion = 0;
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
  renderCurrentFrame();

  document.documentElement.dataset.fmReady = 'true';
  setStatus(`Loaded ${id}`);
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
updatePlayButtonUi();
updateAudioButtonUi();
updateStageScale();
try {
  await loadActiveScene({ preserveFrame: false });
} catch (err) {
  setStatus(`Studio init error: ${err?.message || 'unknown'}`, true);
}
