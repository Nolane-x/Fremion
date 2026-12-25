/**
 * Fremion Studio — Wave 12 System 11: Preview & Playback Theater (`W12-M3`, `ADR-057`)
 *
 * Distraction-free Obsidian cinema playback workspace registered in `StudioPanelRegistry`
 * (`workspace-mode` slot). Reuses the live Stage renderer canvas (`#fm-stage`) + `#fm-math-layer`
 * cleanly with zero duplicate rendering engines.
 *
 * Zero unsafe DOM sinks, zero unseeded RNG, zero wall-clock calls, zero external URLs, strict NFC.
 */

const ASPECT_OPTIONS = ['16:9', '9:16', '1:1', '4:5'];
const GUIDE_OPTIONS = ['off', 'editorial', 'titleAction'];
const QUALITY_OPTIONS = [
  { val: '0.25', key: 'preview.quality025' },
  { val: '0.5', key: 'preview.quality05' },
  { val: '0.75', key: 'preview.quality075' },
  { val: '1', key: 'preview.quality1' },
];

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = String(v);
    } else if (k === 'text') {
      node.textContent = nfc(v);
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
    } else if (k === 'disabled') {
      node.disabled = Boolean(v);
    } else if (k === 'value') {
      node.value = String(v);
    } else if (k === 'selected') {
      node.selected = Boolean(v);
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (k === 'on' && typeof v === 'object') {
      for (const [evName, fn] of Object.entries(v)) {
        if (typeof fn === 'function') node.addEventListener(evName, fn);
      }
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const arr = Array.isArray(children) ? children : [children];
  for (const child of arr) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(nfc(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function formatTimecode(frame, fps) {
  const safeFps = Math.max(1, Math.round(Number(fps) || 60));
  const f = Math.max(0, Math.round(Number(frame) || 0));
  const ff = f % safeFps;
  const totalSec = Math.floor(f / safeFps);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
}

function parseTimecodeInput(raw, fps) {
  const s = nfc(raw).trim();
  if (!s) return null;
  if (/^\d+f?$/i.test(s)) {
    const n = parseInt(s, 10);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  const safeFps = Math.max(1, Math.round(Number(fps) || 60));
  const fullMatch = /^(\d{1,3}):(\d{1,2}):(\d{1,2}):(\d{1,3})$/.exec(s);
  if (fullMatch) {
    const hh = Number(fullMatch[1]);
    const mm = Number(fullMatch[2]);
    const ss = Number(fullMatch[3]);
    const ff = Number(fullMatch[4]);
    if (mm >= 60 || ss >= 60 || ff >= safeFps) return null;
    return Math.round(((hh * 3600) + (mm * 60) + ss) * safeFps + ff);
  }
  const shortMatch = /^(\d{1,3}):(\d{1,2})$/.exec(s);
  if (shortMatch) {
    const mm = Number(shortMatch[1]);
    const ss = Number(shortMatch[2]);
    if (ss >= 60) return null;
    return Math.round((mm * 60 + ss) * safeFps);
  }
  return null;
}

export class PreviewTheaterController {
  constructor({
    rootEl,
    panelRegistry = null,
    t = (k) => k,
    buildHeaders = () => ({ 'Content-Type': 'application/json' }),
    getPlaybackState = () => ({ frame: 0, durationInFrames: 300, fps: 60, isPlaying: false, width: 1920, height: 1080 }),
    getStageCanvas = () => document.getElementById('fm-stage'),
    getMathLayer = () => document.getElementById('fm-math-layer'),
    getWaveformCanvas = () => document.getElementById('waveform-canvas'),
    getMasteringReadout = () => document.getElementById('mastering-readout'),
    getMarkers = () => [],
    seekToFrame = () => {},
    restartPlaybackAt = null,
    togglePlay = () => {},
    pause = () => {},
    setProxyScale = () => {},
    onSelectShotScene = null,
    onJumpToEdit = () => {},
    onOpenSequence = () => {},
    onStatus = () => {},
  } = {}) {
    this.rootEl = rootEl;
    this.panelRegistry = panelRegistry;
    this.t = t;
    this.buildHeaders = buildHeaders;
    this.getPlaybackState = getPlaybackState;
    this.getStageCanvas = getStageCanvas;
    this.getMathLayer = getMathLayer;
    this.getWaveformCanvas = getWaveformCanvas;
    this.getMasteringReadout = getMasteringReadout;
    this.getMarkers = getMarkers;
    this.seekToFrame = seekToFrame;
    this.restartPlaybackAt = typeof restartPlaybackAt === 'function' ? restartPlaybackAt : null;
    this.togglePlay = togglePlay;
    this.pause = pause;
    this.setProxyScale = setProxyScale;
    this.onSelectShotScene = typeof onSelectShotScene === 'function' ? onSelectShotScene : null;
    this.onJumpToEdit = onJumpToEdit;
    this.onOpenSequence = onOpenSequence;
    this.onStatus = onStatus;

    this.isActive = false;
    this.scope = 'scene'; // 'scene' | 'shot' | 'sequence'
    this.quality = 1;
    this._priorProxyScale = null;
    this.aspect = '16:9';
    this.guide = 'editorial';
    this.theaterMode = false;
    this.loopEnabled = false;
    this.inFrame = null;
    this.outFrame = null;
    this.shuttleRate = 0; // -1, 0, 1, 2
    this._shuttleRaf = null;
    this._shuttleLastMs = 0;
    this._shuttleAccum = 0;
    this._switchingShotKey = null;
    this._lastLoadedShotKey = null;

    this.sequence = null;
    this.activeShotIndex = 0;
    this.seqGlobalFrame = 0;

    // A/B split-wipe state
    this.hasRefA = false;
    this.refAFrame = null;
    this.refACanvas = document.createElement('canvas');
    this.wipePct = 50;
    this._isDraggingWipe = false;

    // DOM refs built during mount
    this._els = {};
    this._mounted = false;

    if (this.rootEl && this.panelRegistry && !this.panelRegistry.get('workspace-preview')) {
      this.panelRegistry.register({
        id: 'workspace-preview',
        slot: 'workspace-mode',
        labelKey: 'mode.preview',
        order: 30,
        element: this.rootEl,
        tabButton: document.getElementById('mode-preview-btn') ?? null,
      });
    }
  }

  _ensureMounted() {
    if (this._mounted || !this.rootEl) return;
    this._mounted = true;
    clearEl(this.rootEl);

    const shell = el('div', { className: 'fm-preview-shell', id: 'preview-shell' });

    // Top control bar
    const scopeGroup = el('div', { className: 'fm-preview-seg', role: 'group', 'aria-label': this.t('preview.scopeLabel') });
    for (const sc of ['scene', 'shot', 'sequence']) {
      const btn = el('button', {
        id: `preview-scope-${sc}`,
        type: 'button',
        className: `fm-w12-btn fm-w12-btn-xs${this.scope === sc ? ' is-active' : ''}`,
        dataset: { previewScope: sc },
        on: { click: () => this.setScope(sc) },
      });
      scopeGroup.appendChild(btn);
      this._els[`scope_${sc}`] = btn;
    }

    const qualitySel = el('select', {
      id: 'preview-quality-select',
      className: 'fm-w12-select',
      'aria-label': this.t('preview.qualityLabel'),
      on: { change: () => this.setQuality(Number(qualitySel.value)) },
    }, QUALITY_OPTIONS.map((q) => el('option', { value: q.val, text: this.t(q.key), selected: Number(q.val) === this.quality })));

    const aspectSel = el('select', {
      id: 'preview-aspect-select',
      className: 'fm-w12-select',
      'aria-label': this.t('preview.aspectLabel'),
      on: {
        change: () => {
          this.aspect = aspectSel.value;
          this._syncOverlays();
        },
      },
    }, ASPECT_OPTIONS.map((a) => el('option', { value: a, text: a, selected: a === this.aspect })));

    const guideSel = el('select', {
      id: 'preview-guide-select',
      className: 'fm-w12-select',
      on: {
        change: () => {
          this.guide = guideSel.value;
          this._syncOverlays();
        },
      },
    }, GUIDE_OPTIONS.map((g) => el('option', {
      value: g,
      text: g === 'off' ? this.t('preview.aspectOff') : (g === 'editorial' ? this.t('preview.aspectSafe') : this.t('preview.aspectTitle')),
      selected: g === this.guide,
    })));

    const captureABtn = el('button', {
      id: 'preview-capture-a-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-xs',
      on: { click: () => this.captureReferenceA() },
    });
    const clearABtn = el('button', {
      id: 'preview-clear-a-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-xs',
      hidden: true,
      on: { click: () => this.clearReferenceA() },
    });
    const openSeqBtn = el('button', {
      id: 'preview-open-seq-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-xs',
      on: { click: () => this.onOpenSequence(this.sequence?.projectId ?? null) },
    });
    const theaterBtn = el('button', {
      id: 'preview-theater-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-xs',
      'aria-pressed': 'false',
      on: { click: () => this.toggleTheaterMode() },
    });
    const editBtn = el('button', {
      id: 'preview-edit-btn',
      type: 'button',
      className: 'fm-w12-btn fm-w12-btn-xs fm-w12-btn-primary',
      on: { click: () => this.jumpToEdit() },
    });

    const abGroup = el('div', { className: 'fm-preview-top-group', role: 'group', 'aria-label': this.t('preview.abLabel') }, [captureABtn, clearABtn, theaterBtn, editBtn]);
    const topBar = el('div', { className: 'fm-preview-topbar' }, [
      el('div', { className: 'fm-preview-top-group' }, [scopeGroup, openSeqBtn]),
      el('div', { className: 'fm-preview-top-group' }, [qualitySel, aspectSel, guideSel]),
      abGroup,
    ]);

    // Shot & fidelity status strip
    const shotBadge = el('span', { id: 'preview-shot-badge', className: 'fm-preview-pill', hidden: true });
    const transBadge = el('span', { id: 'preview-trans-badge', className: 'fm-preview-pill is-accent', hidden: true });
    const fidelityNote = el('span', { id: 'preview-fidelity-note', className: 'fm-preview-fidelity' });
    const metaStrip = el('div', { className: 'fm-preview-meta-strip' }, [
      el('div', { className: 'fm-preview-badges' }, [shotBadge, transBadge]),
      fidelityNote,
    ]);

    // Centered Cinema Viewport with A/B Split-Wipe
    const mainCanvas = el('canvas', { id: 'preview-mirror-canvas', className: 'fm-preview-canvas', width: '1920', height: '1080' });
    const mathMirror = el('div', { id: 'preview-math-mirror', className: 'fm-preview-math-mirror', 'aria-hidden': 'true' });
    const mathBClipWrap = el('div', { id: 'preview-math-b-clip', className: 'fm-preview-math-b-clip', 'aria-hidden': 'true' }, [mathMirror]);
    const mathAMirror = el('div', { id: 'preview-math-a-mirror', className: 'fm-preview-math-mirror', 'aria-hidden': 'true' });
    const refCanvas = el('canvas', { id: 'preview-ref-a-canvas', className: 'fm-preview-ref-canvas', width: '1920', height: '1080' });
    const refClipWrap = el('div', { id: 'preview-ref-a-clip', className: 'fm-preview-ref-clip', hidden: true }, [
      refCanvas,
      mathAMirror,
      el('span', { className: 'fm-preview-ab-tag is-a', id: 'preview-tag-a' }),
    ]);
    const tagB = el('span', { className: 'fm-preview-ab-tag is-b', id: 'preview-tag-b', hidden: true });

    const wipeDivider = el('div', { id: 'preview-wipe-divider', className: 'fm-preview-wipe-divider', hidden: true }, [
      el('span', { className: 'fm-preview-wipe-handle', 'aria-hidden': 'true', text: '⇄' }),
    ]);
    const wipeRange = el('input', {
      id: 'preview-wipe-range',
      type: 'range',
      min: '0',
      max: '100',
      step: '1',
      value: '50',
      className: 'fm-preview-wipe-range',
      hidden: true,
      on: {
        input: () => this.setWipePct(Number(wipeRange.value)),
        change: () => this.setWipePct(Number(wipeRange.value)),
      },
    });

    const aspectGuide = el('div', { id: 'preview-aspect-guide', className: 'fm-preview-guide-layer', 'aria-hidden': 'true' });
    const safeOuter = el('div', { className: 'fm-preview-safe-outer' });
    const safeInner = el('div', { className: 'fm-preview-safe-inner' });
    const safeRuler = el('div', { className: 'fm-preview-safe-ruler' });
    aspectGuide.appendChild(safeOuter);
    aspectGuide.appendChild(safeInner);
    aspectGuide.appendChild(safeRuler);

    const frameBox = el('div', { id: 'preview-frame-box', className: 'fm-preview-frame-box' }, [
      mainCanvas,
      mathBClipWrap,
      refClipWrap,
      tagB,
      aspectGuide,
      wipeDivider,
    ]);

    frameBox.addEventListener('pointerdown', (ev) => {
      if (!this.hasRefA) return;
      if (ev.target === wipeDivider || wipeDivider.contains(ev.target) || ev.target === frameBox || ev.target === mainCanvas || ev.target === refCanvas) {
        this._isDraggingWipe = true;
        this._updateWipeFromPointer(ev, frameBox);
        try { frameBox.setPointerCapture?.(ev.pointerId); } catch { /* ignore */ }
      }
    });
    frameBox.addEventListener('pointermove', (ev) => {
      if (!this._isDraggingWipe) return;
      this._updateWipeFromPointer(ev, frameBox);
    });
    const stopDrag = () => { this._isDraggingWipe = false; };
    frameBox.addEventListener('pointerup', stopDrag);
    frameBox.addEventListener('pointercancel', stopDrag);

    const viewport = el('div', { id: 'preview-viewport', className: 'fm-preview-viewport' }, [frameBox]);

    // Track bar (In/Out loop + sequence shot boundaries + playhead)
    const trackFill = el('div', { id: 'preview-loop-band', className: 'fm-preview-loop-band', hidden: true });
    const shotSegsLayer = el('div', { id: 'preview-shot-segs', className: 'fm-preview-shot-segs' });
    const markerTicksLayer = el('div', { id: 'preview-marker-ticks', className: 'fm-preview-marker-ticks' });
    const trackSlider = el('input', {
      id: 'preview-scrubber',
      type: 'range',
      min: '0',
      max: '300',
      step: '1',
      value: '0',
      className: 'fm-preview-scrubber',
      on: { input: () => this._handleScrub(Number(trackSlider.value)) },
    });
    const trackWrap = el('div', { className: 'fm-preview-track-wrap' }, [
      shotSegsLayer,
      trackFill,
      markerTicksLayer,
      trackSlider,
    ]);

    // A/V Sync Bar
    const waveMirror = el('canvas', { id: 'preview-wave-canvas', className: 'fm-preview-wave-canvas', width: '640', height: '32' });
    const lufsReadout = el('span', { id: 'preview-lufs-readout', className: 'fm-preview-lufs', text: '-14.0 LUFS / -1.0 dBTP' });
    const peakReadout = el('span', { id: 'preview-peak-readout', className: 'fm-preview-peak', text: 'Peak: -1.0 dB' });
    const avSyncBar = el('div', { className: 'fm-preview-av-bar' }, [
      el('span', { className: 'fm-preview-av-label', id: 'preview-av-label' }),
      waveMirror,
      lufsReadout,
      peakReadout,
    ]);

    // Transport Controls
    const btnStepBack = el('button', { id: 'preview-step-back', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: '−1f', on: { click: () => this.stepFrames(-1) } });
    const btnJ = el('button', { id: 'preview-shuttle-j', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: 'J', on: { click: () => this.shuttle(-1) } });
    const btnPlay = el('button', { id: 'preview-play-btn', type: 'button', className: 'fm-w12-btn fm-w12-btn-sm fm-w12-btn-primary', on: { click: () => this.handleTogglePlay() } });
    const btnK = el('button', { id: 'preview-shuttle-k', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: 'K', on: { click: () => this.shuttle(0) } });
    const btnL = el('button', { id: 'preview-shuttle-l', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: 'L', on: { click: () => this.shuttle(1) } });
    const btnStepFwd = el('button', { id: 'preview-step-fwd', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: '+1f', on: { click: () => this.stepFrames(1) } });

    const tcInput = el('input', {
      id: 'preview-timecode-input',
      type: 'text',
      className: 'fm-w12-input fm-preview-timecode',
      value: '00:00:00:00',
      on: {
        keydown: (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            this._commitTimecode(tcInput.value);
          }
        },
        blur: () => this._commitTimecode(tcInput.value),
      },
    });
    const frameBadge = el('span', { id: 'preview-frame-badge', className: 'fm-preview-frame-badge', text: '0 / 0' });

    const btnIn = el('button', { id: 'preview-set-in', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: 'I', on: { click: () => this.setInAtCurrent() } });
    const btnOut = el('button', { id: 'preview-set-out', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', text: 'O', on: { click: () => this.setOutAtCurrent() } });
    const btnLoop = el('button', { id: 'preview-loop-btn', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', 'aria-pressed': 'false', on: { click: () => this.toggleLoop() } });
    const btnClearLoop = el('button', { id: 'preview-clear-loop', type: 'button', className: 'fm-w12-btn fm-w12-btn-xs', on: { click: () => this.clearLoop() } });
    const ioReadout = el('span', { id: 'preview-io-readout', className: 'fm-preview-io-readout', text: 'I:— O:—' });

    const transportBar = el('div', { className: 'fm-preview-transport' }, [
      el('div', { className: 'fm-preview-transport-group' }, [btnStepBack, btnJ, btnPlay, btnK, btnL, btnStepFwd]),
      el('div', { className: 'fm-preview-transport-group' }, [tcInput, frameBadge]),
      el('div', { className: 'fm-preview-transport-group' }, [btnIn, btnOut, btnLoop, btnClearLoop, ioReadout, wipeRange]),
    ]);

    const hintsBar = el('div', { id: 'preview-shortcuts-hint', className: 'fm-preview-hints' });

    shell.appendChild(topBar);
    shell.appendChild(metaStrip);
    shell.appendChild(viewport);
    shell.appendChild(trackWrap);
    shell.appendChild(avSyncBar);
    shell.appendChild(transportBar);
    shell.appendChild(hintsBar);
    this.rootEl.appendChild(shell);

    Object.assign(this._els, {
      shell,
      qualitySel,
      aspectSel,
      guideSel,
      captureABtn,
      clearABtn,
      openSeqBtn,
      theaterBtn,
      editBtn,
      shotBadge,
      transBadge,
      fidelityNote,
      mainCanvas,
      mathMirror,
      mathBClipWrap,
      mathAMirror,
      refCanvas,
      refClipWrap,
      tagA: refClipWrap.querySelector('#preview-tag-a'),
      tagB,
      wipeDivider,
      wipeRange,
      aspectGuide,
      safeOuter,
      safeInner,
      safeRuler,
      frameBox,
      trackFill,
      shotSegsLayer,
      markerTicksLayer,
      trackSlider,
      waveMirror,
      lufsReadout,
      peakReadout,
      avLabel: avSyncBar.querySelector('#preview-av-label'),
      btnPlay,
      btnStepBack,
      btnJ,
      btnK,
      btnL,
      btnStepFwd,
      btnLoop,
      btnIn,
      btnOut,
      btnClearLoop,
      tcInput,
      frameBadge,
      ioReadout,
      hintsBar,
      abGroup,
    });

    this._onFullscreenChange = () => {
      if (this.theaterMode && !document.fullscreenElement) {
        this.toggleTheaterMode(false);
      }
    };
    document.addEventListener('fullscreenchange', this._onFullscreenChange);

    this._onResize = () => {
      if (this.isActive) this._updateMathScale();
    };
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => {
        if (this.isActive) this._updateMathScale();
      });
      this._resizeObserver.observe(frameBox);
    }

    this.refreshLanguage();
  }

  _updateMathScale() {
    if (!this._mounted) return;
    const pb = this.getPlaybackState();
    const boxRect = this._els.frameBox?.getBoundingClientRect?.();
    const baseW = Math.max(1, Number(pb.width) || 1920);
    const baseH = Math.max(1, Number(pb.height) || 1080);
    if (boxRect && boxRect.width > 0 && boxRect.height > 0) {
      const scale = Math.min(boxRect.width / baseW, boxRect.height / baseH);
      const offsetX = (boxRect.width - (baseW * scale)) / 2;
      const offsetY = (boxRect.height - (baseH * scale)) / 2;
      for (const node of [this._els.mathMirror, this._els.mathAMirror]) {
        if (!node) continue;
        node.style.setProperty('--fm-math-w', `${baseW}px`);
        node.style.setProperty('--fm-math-h', `${baseH}px`);
        node.style.setProperty('--fm-math-x', `${offsetX.toFixed(2)}px`);
        node.style.setProperty('--fm-math-y', `${offsetY.toFixed(2)}px`);
        node.style.setProperty('--fm-math-scale', scale.toFixed(5));
      }
    }
  }

  refreshLanguage() {
    if (!this._mounted) return;
    this._els.scope_scene.textContent = this.t('preview.scopeScene');
    this._els.scope_shot.textContent = this.t('preview.scopeShot');
    this._els.scope_sequence.textContent = this.t('preview.scopeSequence');
    this._els.openSeqBtn.textContent = this.t('preview.openSequence');
    this._els.captureABtn.textContent = this.t('preview.captureA');
    this._els.clearABtn.textContent = this.t('preview.clearA');
    this._els.theaterBtn.textContent = this.t(this.theaterMode ? 'preview.exitTheater' : 'preview.theater');
    this._els.editBtn.textContent = this.t('preview.editAtFrame');
    this._els.tagA.textContent = this.t('preview.labelA');
    this._els.tagB.textContent = this.t('preview.labelB');
    this._els.wipeRange.setAttribute('aria-label', this.t('preview.wipeAria'));
    this._els.avLabel.textContent = this.t('preview.avSyncTitle');
    this._els.tcInput.setAttribute('aria-label', this.t('preview.timecodeAria'));
    this._els.tcInput.setAttribute('placeholder', this.t('preview.timecodePlaceholder'));
    this._els.btnIn.title = this.t('preview.setIn');
    this._els.btnOut.title = this.t('preview.setOut');
    this._els.btnStepBack.setAttribute('aria-label', this.t('preview.stepBack'));
    this._els.btnStepBack.title = this.t('preview.stepBack');
    this._els.btnStepFwd.setAttribute('aria-label', this.t('preview.stepFwd'));
    this._els.btnStepFwd.title = this.t('preview.stepFwd');
    this._els.btnJ.setAttribute('aria-label', this.t('preview.shuttleBack'));
    this._els.btnJ.title = this.t('preview.shuttleBack');
    this._els.btnK.setAttribute('aria-label', this.t('preview.shuttleStop'));
    this._els.btnK.title = this.t('preview.shuttleStop');
    this._els.btnL.setAttribute('aria-label', this.t('preview.shuttleFwd'));
    this._els.btnL.title = this.t('preview.shuttleFwd');
    this._els.abGroup?.setAttribute('aria-label', this.t('preview.abLabel'));
    this._els.btnClearLoop.textContent = this.t('preview.clearLoop');
    this._els.btnLoop.textContent = this.t('preview.loop');
    this._els.hintsBar.textContent = this.t('preview.shortcutsHint');
    const qOpts = this._els.qualitySel.querySelectorAll('option');
    QUALITY_OPTIONS.forEach((q, idx) => {
      if (qOpts[idx]) qOpts[idx].textContent = this.t(q.key);
    });
    const gOpts = this._els.guideSel.querySelectorAll('option');
    if (gOpts[0]) gOpts[0].textContent = this.t('preview.aspectOff');
    if (gOpts[1]) gOpts[1].textContent = this.t('preview.aspectSafe');
    if (gOpts[2]) gOpts[2].textContent = this.t('preview.aspectTitle');
    this._els.fidelityNote.textContent = this.t('preview.fidelityNote', { scale: `${this.quality}x` });
    this.syncFromStage();
  }

  async activate({ scope = null, sequence = null, proxyScale = null } = {}) {
    this._ensureMounted();
    const wasActive = this.isActive;
    this.isActive = true;
    if (!wasActive && typeof proxyScale === 'number' && Number.isFinite(proxyScale)) {
      this._priorProxyScale = proxyScale;
      const normalized = [0.25, 0.5, 0.75, 1].includes(proxyScale) ? proxyScale : 1;
      this.quality = normalized;
      if (this._els.qualitySel) this._els.qualitySel.value = String(normalized);
      if (this._els.fidelityNote) {
        this._els.fidelityNote.textContent = this.t('preview.fidelityNote', { scale: `${normalized}x` });
      }
    }
    if (scope && ['scene', 'shot', 'sequence'].includes(scope)) {
      this.scope = scope;
    }
    this._syncScopeButtons();
    if (sequence) {
      this.sequence = sequence;
      this.activeShotIndex = 0;
      this.seqGlobalFrame = 0;
      this._lastLoadedShotKey = null;
    } else {
      await this.refreshSequence();
    }
    this._syncOverlays();
    this._renderShotSegments();
    this.syncFromStage();
  }

  deactivate() {
    const wasActive = this.isActive;
    this.isActive = false;
    this._stopShuttle();
    if (this.theaterMode) {
      this.theaterMode = false;
      this.rootEl?.classList.remove('is-theater');
      document.documentElement.dataset.fmTheaterMode = 'false';
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
    }
    if (wasActive && this._priorProxyScale !== null) {
      const restoreScale = this._priorProxyScale;
      this._priorProxyScale = null;
      this.setProxyScale(restoreScale);
    }
  }

  async refreshSequence() {
    try {
      const targetUrl = (this.sequence?.projectId && !this.sequence.readOnly)
        ? `/api/projects/${encodeURIComponent(this.sequence.projectId)}/sequence`
        : '/api/sequence/active';
      const res = await fetch(targetUrl, { headers: this.buildHeaders() });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.sequence) {
          this.sequence = data.sequence;
          this._renderShotSegments();
        }
      }
    } catch {
      // keep existing cached sequence
    }
  }

  handleSequenceUpdated(info = {}) {
    if (!this.isActive) return;
    if (info?.projectId && this.sequence?.projectId && info.projectId !== this.sequence.projectId) {
      return;
    }
    this.refreshSequence().then(() => this.syncFromStage()).catch(() => {});
  }

  setScope(nextScope) {
    if (!['scene', 'shot', 'sequence'].includes(nextScope)) return;
    const prevScope = this.scope;
    this.scope = nextScope;
    if (prevScope !== nextScope) {
      this.inFrame = null;
      this.outFrame = null;
    }
    this._syncScopeButtons();
    if (this.scope === 'sequence') {
      this._renderShotSegments();
      this.syncFromStage();
      if (!this.sequence || this.sequence.readOnly) {
        this.refreshSequence().then(() => {
          this._renderShotSegments();
          this.syncFromStage();
        }).catch(() => {});
      }
    } else {
      this._renderShotSegments();
      this.syncFromStage();
    }
  }

  _syncScopeButtons() {
    for (const sc of ['scene', 'shot', 'sequence']) {
      const btn = this._els[`scope_${sc}`];
      if (btn) {
        const active = this.scope === sc;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
  }

  setQuality(scale) {
    const allowed = [0.25, 0.5, 0.75, 1].includes(scale) ? scale : 1;
    this.quality = allowed;
    if (this._els.qualitySel) this._els.qualitySel.value = String(allowed);
    if (this._els.fidelityNote) {
      this._els.fidelityNote.textContent = this.t('preview.fidelityNote', { scale: `${allowed}x` });
    }
    this.setProxyScale(allowed);
    this.syncFromStage();
  }

  _syncOverlays() {
    if (!this._mounted) return;
    this._els.frameBox.dataset.aspect = this.aspect;
    this._els.frameBox.dataset.guide = this.guide;
    this._els.aspectGuide.hidden = this.guide === 'off';
    this._updateMathScale();
  }

  _getEffectiveRange() {
    const pb = this.getPlaybackState();
    if (this.scope === 'sequence' && this.sequence?.renderPlan?.totalFrames > 0) {
      return {
        min: 0,
        max: Math.max(0, this.sequence.renderPlan.totalFrames - 1),
        fps: this.sequence.renderPlan.fps || pb.fps || 60,
        isSequence: true,
      };
    }
    if (this.scope === 'shot' && this.sequence?.renderPlan?.shots?.length > 0) {
      const shot = this.sequence.renderPlan.shots[this.activeShotIndex] || this.sequence.renderPlan.shots[0];
      return {
        min: Math.max(0, Number(shot.inFrame) || 0),
        max: Math.max(Number(shot.inFrame) || 0, (Number(shot.outFrame) || pb.durationInFrames || 1) - 1),
        fps: Number(shot.fps) || pb.fps || 60,
        isSequence: false,
      };
    }
    return {
      min: 0,
      max: Math.max(0, (pb.durationInFrames || 1) - 1),
      fps: pb.fps || 60,
      isSequence: false,
    };
  }

  _renderShotSegments() {
    if (!this._mounted || !this._els.shotSegsLayer) return;
    clearEl(this._els.shotSegsLayer);
    const plan = this.sequence?.renderPlan;
    if (this.scope !== 'sequence' || !plan || !plan.shots?.length || plan.totalFrames <= 0) return;

    const total = Math.max(1, plan.totalFrames);
    plan.shots.forEach((sh, idx) => {
      const leftPct = (sh.startFrame / total) * 100;
      const widthPct = ((sh.endFrame - sh.startFrame) / total) * 100;
      const seg = el('div', {
        className: `fm-preview-shot-seg${idx === this.activeShotIndex ? ' is-active' : ''}${sh.transitionIn?.type && sh.transitionIn.type !== 'cut' ? ' has-trans' : ''}`,
        title: `${sh.title} (${sh.startFrame}–${sh.endFrame}f)`,
        dataset: { shotId: sh.id, transType: sh.transitionIn?.type || 'cut' },
      });
      seg.style.setProperty('--fm-seg-left', `${leftPct.toFixed(3)}%`);
      seg.style.setProperty('--fm-seg-width', `${Math.max(1, widthPct).toFixed(3)}%`);
      this._els.shotSegsLayer.appendChild(seg);
    });
  }

  _renderMarkerTicks(range) {
    if (!this._mounted || !this._els.markerTicksLayer) return;
    clearEl(this._els.markerTicksLayer);
    const markers = this.getMarkers() || [];
    const span = Math.max(1, range.max - range.min);
    for (const mk of markers) {
      const f = Number(mk?.frame);
      if (!Number.isFinite(f) || f < range.min || f > range.max) continue;
      const pct = ((f - range.min) / span) * 100;
      const tick = el('span', {
        className: `fm-preview-tick is-${mk.kind || 'marker'}`,
        title: `${mk.label || mk.kind || 'marker'} (${f}f)`,
      });
      tick.style.setProperty('--fm-tick-left', `${pct.toFixed(3)}%`);
      this._els.markerTicksLayer.appendChild(tick);
    }
  }

  syncFromStage() {
    if (!this._mounted || !this.isActive) return;
    const pb = this.getPlaybackState();
    const range = this._getEffectiveRange();

    // Keep global sequence frame synced with active shot playback & advance across shots
    if (this.scope === 'sequence' && pb.isPlaying && !this._switchingShotKey && this.sequence?.renderPlan?.shots?.length > 0) {
      const plan = this.sequence.renderPlan;
      const activeShot = plan.shots[this.activeShotIndex] || plan.shots[0];
      const hasValidIo = this.loopEnabled && this.inFrame !== null && this.outFrame !== null && this.outFrame > this.inFrame;

      if (pb.frame >= activeShot.outFrame - 1) {
        const nextIdx = this.activeShotIndex + 1;
        if (!hasValidIo && nextIdx < plan.shots.length) {
          this.activeShotIndex = nextIdx;
          const nextShot = plan.shots[nextIdx];
          this.seqGlobalFrame = nextShot.startFrame;
          this._renderShotSegments();
          this._activateShotPlayback(nextShot, nextShot.inFrame, { resumePlay: true });
          return;
        }
        if (this.loopEnabled && !hasValidIo && plan.shots.length > 0) {
          this.activeShotIndex = 0;
          const firstShot = plan.shots[0];
          this.seqGlobalFrame = firstShot.startFrame;
          this._renderShotSegments();
          this._activateShotPlayback(firstShot, firstShot.inFrame, { resumePlay: true });
          return;
        }
      }

      const clampedLocal = Math.max(activeShot.inFrame, Math.min(activeShot.outFrame - 1, pb.frame));
      this.seqGlobalFrame = Math.max(range.min, Math.min(range.max, activeShot.startFrame + (clampedLocal - activeShot.inFrame)));
    }

    // Enforce loop In/Out (or full-scope) region during active playback
    const hasValidIoLoop = this.inFrame !== null && this.outFrame !== null && this.outFrame > this.inFrame;
    if (this.loopEnabled && pb.isPlaying) {
      const loopStart = hasValidIoLoop ? this.inFrame : range.min;
      const loopEnd = hasValidIoLoop ? this.outFrame : range.max;
      const curPos = this.scope === 'sequence' ? this.seqGlobalFrame : pb.frame;
      if (hasValidIoLoop && curPos >= loopEnd) {
        let loopStageFrame = loopStart;
        if (this.scope === 'sequence' && this.sequence?.renderPlan?.shots?.length > 0) {
          this.seqGlobalFrame = loopStart;
          const plan = this.sequence.renderPlan;
          let idx = plan.shots.findIndex((s) => loopStart >= s.startFrame && loopStart < s.endFrame);
          if (idx < 0) idx = plan.shots.length - 1;
          this.activeShotIndex = idx;
          const targetShot = plan.shots[idx];
          const localFrame = Math.max(targetShot.inFrame, Math.min(targetShot.outFrame - 1, targetShot.inFrame + (loopStart - targetShot.startFrame)));
          this._renderShotSegments();
          this._activateShotPlayback(targetShot, localFrame, { resumePlay: true });
          return;
        }
        if (this.restartPlaybackAt) {
          this.restartPlaybackAt(loopStageFrame);
        } else {
          this.seekToFrame(loopStageFrame, { emitPresence: false });
        }
        return;
      }
      if (!hasValidIoLoop && this.scope !== 'sequence' && pb.frame >= loopEnd && loopEnd > loopStart) {
        if (this.restartPlaybackAt) {
          this.restartPlaybackAt(loopStart);
        } else {
          this.seekToFrame(loopStart, { emitPresence: false });
        }
        return;
      }
    }

    // Mirror active Stage canvas + KaTeX math layer
    const srcCanvas = this.getStageCanvas();
    const dstCanvas = this._els.mainCanvas;
    if (srcCanvas && dstCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
      const targetW = Math.max(320, Math.round((pb.width || 1920) * this.quality));
      const targetH = Math.max(180, Math.round((pb.height || 1080) * this.quality));
      if (dstCanvas.width !== targetW || dstCanvas.height !== targetH) {
        dstCanvas.width = targetW;
        dstCanvas.height = targetH;
      }
      const ctx = dstCanvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, targetW, targetH);
        try {
          ctx.drawImage(srcCanvas, 0, 0, targetW, targetH);
        } catch {
          // ignore empty source
        }
      }
    }

    const srcMath = this.getMathLayer();
    if (srcMath && this._els.mathMirror) {
      clearEl(this._els.mathMirror);
      for (const child of srcMath.children) {
        this._els.mathMirror.appendChild(child.cloneNode(true));
      }
      this._updateMathScale();
    }

    // Mirror waveform canvas & mastering readout
    const srcWave = this.getWaveformCanvas();
    const dstWave = this._els.waveMirror;
    if (srcWave && dstWave && srcWave.width > 0 && srcWave.height > 0) {
      const wCtx = dstWave.getContext('2d');
      if (wCtx) {
        wCtx.clearRect(0, 0, dstWave.width, dstWave.height);
        try { wCtx.drawImage(srcWave, 0, 0, dstWave.width, dstWave.height); } catch { /* ignore */ }
        const span = Math.max(1, range.max - range.min);
        const curPos = this.scope === 'sequence' ? this.seqGlobalFrame : pb.frame;
        const px = Math.round(((curPos - range.min) / span) * dstWave.width);
        wCtx.fillStyle = '#EAB308';
        wCtx.fillRect(Math.max(0, Math.min(dstWave.width - 2, px)), 0, 2, dstWave.height);
      }
    }
    const mEl = this.getMasteringReadout();
    if (mEl && this._els.lufsReadout) {
      this._els.lufsReadout.textContent = nfc(mEl.textContent || '-14.0 LUFS / -1.0 dBTP');
      const peakMatch = mEl.textContent?.match(/([+-]?\d+(?:\.\d+)?)\s*dBTP/i);
      this._els.peakReadout.textContent = this.t('preview.avPeak', { peak: peakMatch ? peakMatch[1] : '-1.0' });
    }

    // Update scrubber & timecode
    const currentDisplayFrame = this.scope === 'sequence' ? this.seqGlobalFrame : pb.frame;
    this._els.trackSlider.min = String(range.min);
    this._els.trackSlider.max = String(range.max);
    this._els.trackSlider.value = String(Math.max(range.min, Math.min(range.max, currentDisplayFrame)));
    if (document.activeElement !== this._els.tcInput) {
      this._els.tcInput.value = formatTimecode(currentDisplayFrame, range.fps);
    }
    this._els.frameBadge.textContent = `${currentDisplayFrame} / ${range.max}`;
    this._els.btnPlay.textContent = this.t(pb.isPlaying ? 'preview.pause' : 'preview.play');
    this._els.btnPlay.setAttribute('aria-pressed', String(Boolean(pb.isPlaying)));

    // Update loop band visual
    const hasLoop = this.inFrame !== null && this.outFrame !== null && this.outFrame > this.inFrame;
    this._els.ioReadout.textContent = `I:${this.inFrame ?? '—'} O:${this.outFrame ?? '—'}`;
    this._els.trackFill.hidden = !hasLoop;
    if (hasLoop) {
      const span = Math.max(1, range.max - range.min);
      const lPct = Math.max(0, Math.min(100, ((this.inFrame - range.min) / span) * 100));
      const rPct = Math.max(lPct, Math.min(100, ((this.outFrame - range.min) / span) * 100));
      this._els.trackFill.style.setProperty('--fm-loop-left', `${lPct.toFixed(3)}%`);
      this._els.trackFill.style.setProperty('--fm-loop-width', `${Math.max(0.5, rPct - lPct).toFixed(3)}%`);
    }

    // Update shot & transition badges in Shot/Sequence scopes
    const plan = this.sequence?.renderPlan;
    if ((this.scope === 'sequence' || this.scope === 'shot') && plan?.shots?.length > 0) {
      const activePlanShot = plan.shots[this.activeShotIndex] || plan.shots[0];
      this._els.shotBadge.hidden = false;
      this._els.shotBadge.textContent = this.t('preview.shotBadge', {
        idx: this.activeShotIndex + 1,
        total: plan.shots.length,
        title: activePlanShot.title,
      });
      if (activePlanShot.transitionIn?.type && activePlanShot.transitionIn.type !== 'cut') {
        this._els.transBadge.hidden = false;
        this._els.transBadge.textContent = this.t('preview.transitionBadge', {
          type: activePlanShot.transitionIn.type,
          frames: activePlanShot.transitionIn.durationFrames,
        });
      } else {
        this._els.transBadge.hidden = true;
      }
    } else if (this.scope === 'sequence' && (!plan?.shots || plan.shots.length === 0)) {
      this._els.shotBadge.hidden = false;
      this._els.shotBadge.textContent = this.t('preview.seqEmpty');
      this._els.transBadge.hidden = true;
    } else {
      this._els.shotBadge.hidden = true;
      this._els.transBadge.hidden = true;
    }

    this._renderMarkerTicks(range);
  }

  _activateShotPlayback(targetShot, localFrame, { resumePlay = false } = {}) {
    if (!targetShot) return;
    const projectId = this.sequence?.projectId;
    const shotKey = `${projectId || 'standalone'}::${targetShot.sceneRelPath}`;
    if (this.onSelectShotScene && projectId && !this.sequence?.readOnly && this._lastLoadedShotKey !== shotKey && this._switchingShotKey !== shotKey) {
      this._switchingShotKey = shotKey;
      this.onSelectShotScene({ projectId, shot: targetShot, localFrame, resumePlay })
        .then((ok) => {
          if (ok !== false) this._lastLoadedShotKey = shotKey;
        })
        .catch(() => {})
        .finally(() => {
          if (this._switchingShotKey === shotKey) this._switchingShotKey = null;
          this.syncFromStage();
        });
      return;
    }
    const pb = this.getPlaybackState();
    const stageFrame = Math.max(0, Math.min(Math.max(0, (pb.durationInFrames || 1) - 1), Math.round(localFrame)));
    if (resumePlay && this.restartPlaybackAt) {
      this.restartPlaybackAt(stageFrame);
    } else {
      this.seekToFrame(stageFrame, { emitPresence: false });
    }
  }

  _handleScrub(val) {
    const range = this._getEffectiveRange();
    const clamped = Math.max(range.min, Math.min(range.max, Math.round(val)));
    if (this.scope === 'sequence' && this.sequence?.renderPlan?.shots?.length > 0) {
      this.seqGlobalFrame = clamped;
      const plan = this.sequence.renderPlan;
      let idx = plan.shots.findIndex((s) => clamped >= s.startFrame && clamped < s.endFrame);
      if (idx < 0) idx = plan.shots.length - 1;
      const prevIdx = this.activeShotIndex;
      this.activeShotIndex = idx;
      const targetShot = plan.shots[idx];
      const localFrame = Math.max(targetShot.inFrame, Math.min(targetShot.outFrame - 1, targetShot.inFrame + (clamped - targetShot.startFrame)));
      this._renderShotSegments();
      if (prevIdx !== idx) {
        this._activateShotPlayback(targetShot, localFrame, { resumePlay: this.getPlaybackState().isPlaying });
      } else {
        const pb = this.getPlaybackState();
        const stageFrame = Math.max(0, Math.min(Math.max(0, pb.durationInFrames - 1), localFrame));
        this.seekToFrame(stageFrame, { emitPresence: false });
      }
      this.syncFromStage();
      return;
    }
    this.seekToFrame(clamped, { emitPresence: false });
    this.syncFromStage();
  }

  _commitTimecode(raw) {
    const range = this._getEffectiveRange();
    const parsed = parseTimecodeInput(raw, range.fps);
    if (parsed === null) {
      this.syncFromStage();
      return;
    }
    this._handleScrub(parsed);
  }

  handleTogglePlay() {
    this._stopShuttle();
    this.togglePlay();
    this.syncFromStage();
  }

  stepFrames(delta) {
    this._stopShuttle();
    this.pause();
    const range = this._getEffectiveRange();
    const cur = this.scope === 'sequence' ? this.seqGlobalFrame : this.getPlaybackState().frame;
    this._handleScrub(Math.max(range.min, Math.min(range.max, cur + delta)));
  }

  shuttle(dir) {
    if (dir === 0) {
      this._stopShuttle();
      this.pause();
      this.syncFromStage();
      return;
    }
    if (dir === 1 && this.shuttleRate >= 1) {
      this.shuttleRate = Math.min(2, this.shuttleRate + 1);
    } else if (dir === -1) {
      this.shuttleRate = -1;
    } else {
      this.shuttleRate = dir;
    }
    this.pause();
    if (this._shuttleRaf) cancelAnimationFrame(this._shuttleRaf);
    this._shuttleLastMs = performance.now();
    this._shuttleAccum = 0;
    const tick = (nowMs) => {
      if (this.shuttleRate === 0 || !this.isActive) {
        this._stopShuttle();
        return;
      }
      const range = this._getEffectiveRange();
      const dtSec = Math.max(0, Math.min(0.25, (nowMs - this._shuttleLastMs) / 1000));
      this._shuttleLastMs = nowMs;
      this._shuttleAccum += dtSec * range.fps * this.shuttleRate;
      const deltaFrames = Math.trunc(this._shuttleAccum);
      if (deltaFrames !== 0) {
        this._shuttleAccum -= deltaFrames;
        const cur = this.scope === 'sequence' ? this.seqGlobalFrame : this.getPlaybackState().frame;
        const next = cur + deltaFrames;
        if (next < range.min || next > range.max) {
          this._handleScrub(Math.max(range.min, Math.min(range.max, next)));
          this._stopShuttle();
          return;
        }
        this._handleScrub(next);
      }
      this._shuttleRaf = requestAnimationFrame(tick);
    };
    this._shuttleRaf = requestAnimationFrame(tick);
  }

  _stopShuttle() {
    this.shuttleRate = 0;
    this._shuttleAccum = 0;
    if (this._shuttleRaf) {
      cancelAnimationFrame(this._shuttleRaf);
      this._shuttleRaf = null;
    }
  }

  setInAtCurrent() {
    const cur = this.scope === 'sequence' ? this.seqGlobalFrame : this.getPlaybackState().frame;
    this.inFrame = Math.max(0, Math.round(cur));
    if (this.outFrame !== null && this.outFrame <= this.inFrame) {
      this.outFrame = null;
    }
    this.syncFromStage();
  }

  setOutAtCurrent() {
    const cur = this.scope === 'sequence' ? this.seqGlobalFrame : this.getPlaybackState().frame;
    const nextOut = Math.max(0, Math.round(cur));
    this.outFrame = nextOut;
    if (nextOut === 0) {
      this.inFrame = null;
    } else if (this.inFrame !== null && this.inFrame >= nextOut) {
      this.inFrame = 0;
    }
    this.syncFromStage();
  }

  clearLoop() {
    this.inFrame = null;
    this.outFrame = null;
    this.loopEnabled = false;
    this._els.btnLoop.classList.remove('is-active');
    this._els.btnLoop.setAttribute('aria-pressed', 'false');
    this.syncFromStage();
  }

  toggleLoop() {
    this.loopEnabled = !this.loopEnabled;
    this._els.btnLoop.classList.toggle('is-active', this.loopEnabled);
    this._els.btnLoop.setAttribute('aria-pressed', String(this.loopEnabled));
    this.syncFromStage();
  }

  // ===== A/B Split-Wipe Comparison =====

  captureReferenceA() {
    const src = this._els.mainCanvas;
    if (!src || src.width === 0 || src.height === 0) return;
    this.refACanvas.width = src.width;
    this.refACanvas.height = src.height;
    const rCtx = this.refACanvas.getContext('2d');
    if (rCtx) {
      rCtx.clearRect(0, 0, src.width, src.height);
      rCtx.drawImage(src, 0, 0);
    }
    const visCanvas = this._els.refCanvas;
    visCanvas.width = src.width;
    visCanvas.height = src.height;
    const vCtx = visCanvas.getContext('2d');
    if (vCtx) {
      vCtx.clearRect(0, 0, visCanvas.width, visCanvas.height);
      vCtx.drawImage(this.refACanvas, 0, 0);
    }
    if (this._els.mathAMirror && this._els.mathMirror) {
      clearEl(this._els.mathAMirror);
      for (const child of this._els.mathMirror.children) {
        this._els.mathAMirror.appendChild(child.cloneNode(true));
      }
    }
    this._updateMathScale();
    this.hasRefA = true;
    this.refAFrame = this.getPlaybackState().frame;
    this._els.refClipWrap.hidden = false;
    this._els.tagB.hidden = false;
    this._els.wipeDivider.hidden = false;
    this._els.wipeRange.hidden = false;
    this._els.clearABtn.hidden = false;
    this._els.frameBox.classList.add('is-ab-active');
    this.setWipePct(this.wipePct);
    this.onStatus(this.t('preview.noRefToast', { frame: this.refAFrame }), false);
  }

  clearReferenceA() {
    this.hasRefA = false;
    this.refAFrame = null;
    this._els.refClipWrap.hidden = true;
    this._els.tagB.hidden = true;
    this._els.wipeDivider.hidden = true;
    this._els.wipeRange.hidden = true;
    this._els.clearABtn.hidden = true;
    this._els.frameBox.classList.remove('is-ab-active');
    this.onStatus(this.t('preview.clearedAToast'), false);
  }

  setWipePct(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    this.wipePct = clamped;
    this._els.frameBox.style.setProperty('--fm-wipe-pct', `${clamped}%`);
    this._els.wipeRange.value = String(clamped);
  }

  _updateWipeFromPointer(ev, frameBox) {
    const rect = frameBox.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = ((ev.clientX - rect.left) / rect.width) * 100;
    this.setWipePct(pct);
  }

  // ===== Theater / Fullscreen =====

  toggleTheaterMode(force = null) {
    const next = force !== null ? Boolean(force) : !this.theaterMode;
    this.theaterMode = next;
    this.rootEl?.classList.toggle('is-theater', next);
    document.documentElement.dataset.fmTheaterMode = next ? 'true' : 'false';
    if (this._els.theaterBtn) {
      this._els.theaterBtn.setAttribute('aria-pressed', String(next));
      this._els.theaterBtn.textContent = this.t(next ? 'preview.exitTheater' : 'preview.theater');
    }
    if (next) {
      this.rootEl?.requestFullscreen?.().catch(() => {
        // Headless Chrome ignores fullscreen — CSS theater mode stays active cleanly
      });
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  jumpToEdit() {
    this._stopShuttle();
    const pb = this.getPlaybackState();
    const planShots = this.sequence?.renderPlan?.shots || [];
    const shot = (this.scope === 'sequence' || this.scope === 'shot')
      ? (planShots[this.activeShotIndex] ?? planShots[0] ?? null)
      : null;
    let targetFrame = pb.frame;
    if (this.scope === 'sequence' && shot) {
      const rawLocal = shot.inFrame + (this.seqGlobalFrame - shot.startFrame);
      targetFrame = Math.max(shot.inFrame, Math.min(Math.max(shot.inFrame, shot.outFrame - 1), rawLocal));
    }
    this.onJumpToEdit({
      frame: targetFrame,
      projectId: this.sequence?.projectId ?? null,
      shot,
    });
  }

  handleKeyDown(ev) {
    if (!this.isActive || ev.isComposing || ev.keyCode === 229) return;
    const tag = (ev.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target?.isContentEditable) {
      if (ev.key === 'Escape' && this.theaterMode) {
        ev.preventDefault();
        this.toggleTheaterMode(false);
      }
      return;
    }
    const key = ev.key;
    if (key === ' ') {
      ev.preventDefault();
      this.handleTogglePlay();
    } else if (key === 'ArrowLeft') {
      ev.preventDefault();
      this.stepFrames(ev.shiftKey ? -10 : -1);
    } else if (key === 'ArrowRight') {
      ev.preventDefault();
      this.stepFrames(ev.shiftKey ? 10 : 1);
    } else if (key === 'Home') {
      ev.preventDefault();
      this._handleScrub(this._getEffectiveRange().min);
    } else if (key === 'End') {
      ev.preventDefault();
      this._handleScrub(this._getEffectiveRange().max);
    } else if (key === 'j' || key === 'J') {
      ev.preventDefault();
      this.shuttle(-1);
    } else if (key === 'k' || key === 'K') {
      ev.preventDefault();
      this.shuttle(0);
    } else if (key === 'l' || key === 'L') {
      ev.preventDefault();
      this.shuttle(1);
    } else if (key === 'i' || key === 'I') {
      ev.preventDefault();
      this.setInAtCurrent();
    } else if (key === 'o' || key === 'O') {
      ev.preventDefault();
      this.setOutAtCurrent();
    } else if (key === 'f' || key === 'F') {
      ev.preventDefault();
      this.toggleTheaterMode();
    } else if (key === 'Escape' && this.theaterMode) {
      ev.preventDefault();
      this.toggleTheaterMode(false);
    }
  }

  dispose() {
    this._stopShuttle();
    if (this._onFullscreenChange) {
      document.removeEventListener('fullscreenchange', this._onFullscreenChange);
      this._onFullscreenChange = null;
    }
    if (this._onResize) {
      window.removeEventListener('resize', this._onResize);
      this._onResize = null;
    }
    this._resizeObserver?.disconnect?.();
    this._resizeObserver = null;
    this.panelRegistry?.unregister('workspace-preview');
  }
}

export default { PreviewTheaterController };
