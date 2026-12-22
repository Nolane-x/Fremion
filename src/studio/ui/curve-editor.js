/**
 * Fremion Browser Studio v2 — Interactive Cubic-Bezier & Spring Curve Editor Popover
 *
 * Pure browser ESM using bundled `EASINGS`, `resolveEasing`, `describeEasing` from `/src/index.js`.
 * Zero external URLs, zero legacy system serif fallbacks, zero Math.random/Date.now.
 */

import {
  EASINGS,
  resolveEasing,
  describeEasing,
} from '/src/index.js';

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function round3(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

const PLOT_MIN_X = 24;
const PLOT_MAX_X = 216;
const PLOT_MIN_Y = 24;
const PLOT_MAX_Y = 216;
const Y_DOMAIN_MIN = -0.35;
const Y_DOMAIN_MAX = 1.35;

function uToSvgX(u) {
  return PLOT_MIN_X + clamp(u, 0, 1) * (PLOT_MAX_X - PLOT_MIN_X);
}

function svgXToU(svgX) {
  return clamp((svgX - PLOT_MIN_X) / (PLOT_MAX_X - PLOT_MIN_X), 0, 1);
}

function valToSvgY(val) {
  const norm = (val - Y_DOMAIN_MIN) / (Y_DOMAIN_MAX - Y_DOMAIN_MIN);
  return PLOT_MAX_Y - norm * (PLOT_MAX_Y - PLOT_MIN_Y);
}

function svgYToVal(svgY) {
  const norm = (PLOT_MAX_Y - svgY) / (PLOT_MAX_Y - PLOT_MIN_Y);
  return Y_DOMAIN_MIN + norm * (Y_DOMAIN_MAX - Y_DOMAIN_MIN);
}

function estimateSpringSettlingSec({ stiffness, damping, mass }) {
  const m = Math.max(0.05, Number(mass) || 1);
  const k = Math.max(1, Number(stiffness) || 280);
  const c = Math.max(0.1, Number(damping) || 20);
  const omega0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const decayRate = zeta < 1 ? zeta * omega0 : omega0 * (zeta - Math.sqrt(Math.max(0, zeta * zeta - 1)));
  if (decayRate <= 1e-6) return 10;
  return clamp(-Math.log(0.005) / decayRate, 0.05, 10);
}

function createSvgEl(svgRoot, tag, attrs = {}) {
  const ns = svgRoot?.namespaceURI;
  const el = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export class CurveEditorPopover {
  constructor(opts = {}) {
    if (!opts.popover || !opts.toggleBtn) {
      throw new TypeError('CurveEditorPopover requires popover and toggleBtn elements');
    }
    this.popover = opts.popover;
    this.toggleBtn = opts.toggleBtn;
    this.getTweens = opts.getTweens ?? (() => []);
    this.onPreviewEasing = opts.onPreviewEasing ?? (() => {});
    this.onCommitEasing = opts.onCommitEasing ?? (async () => {});
    this.onStatus = opts.onStatus ?? (() => {});

    this.isOpen = false;
    this.mode = 'cubicBezier';
    this.selectedTweenKey = null;
    this.tweens = [];

    this.presetName = 'power3.inOut';
    this.bezier = { x1: 0.42, y1: 0, x2: 0.2, y2: 1 };
    this.spring = { stiffness: 280, damping: 20, mass: 1, overshootClamping: false };

    this._queryDom();
    this._buildSvgScene();
    this._populatePresets();
    this._bindEvents();
    this.setMode('cubicBezier', { apply: false });
  }

  _queryDom() {
    const q = (id) => this.popover.querySelector(`#${id}`);
    this.dom = {
      tweenSelect: q('curve-tween-select'),
      modeTabs: Array.from(this.popover.querySelectorAll('[data-curve-mode]')),
      svg: q('curve-editor-svg'),
      presetPanel: q('curve-preset-panel'),
      presetSelect: q('curve-preset-select'),
      bezierPanel: q('curve-bezier-panel'),
      x1: q('curve-x1'),
      y1: q('curve-y1'),
      x2: q('curve-x2'),
      y2: q('curve-y2'),
      springPanel: q('curve-spring-panel'),
      stiffness: q('curve-stiffness'),
      stiffnessNum: q('curve-stiffness-num'),
      damping: q('curve-damping'),
      dampingNum: q('curve-damping-num'),
      mass: q('curve-mass'),
      massNum: q('curve-mass-num'),
      overshoot: q('curve-overshoot'),
      settleBadge: q('curve-settle-badge'),
      snippet: q('curve-snippet'),
      copyBtn: q('curve-copy-btn'),
      closeBtn: q('curve-close-btn'),
    };
  }

  _buildSvgScene() {
    const svg = this.dom.svg;
    if (!svg) return;
    svg.textContent = '';

    // Plot border & unit [0,1]x[0,1] guide box
    svg.appendChild(createSvgEl(svg, 'rect', {
      x: PLOT_MIN_X,
      y: PLOT_MIN_Y,
      width: PLOT_MAX_X - PLOT_MIN_X,
      height: PLOT_MAX_Y - PLOT_MIN_Y,
      fill: '#060608',
      stroke: '#27272A',
      'stroke-width': 1,
    }));

    const yZero = valToSvgY(0);
    const yOne = valToSvgY(1);
    svg.appendChild(createSvgEl(svg, 'rect', {
      x: PLOT_MIN_X,
      y: yOne,
      width: PLOT_MAX_X - PLOT_MIN_X,
      height: yZero - yOne,
      fill: 'none',
      stroke: '#27272A',
      'stroke-dasharray': '3 3',
      'stroke-width': 1,
    }));

    // Diagonal y = u reference
    svg.appendChild(createSvgEl(svg, 'line', {
      x1: uToSvgX(0),
      y1: yZero,
      x2: uToSvgX(1),
      y2: yOne,
      stroke: '#27272A',
      'stroke-width': 1.5,
    }));

    this.svgCurve = createSvgEl(svg, 'polyline', {
      fill: 'none',
      stroke: '#EAB308',
      'stroke-width': 2.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      points: '',
    });
    svg.appendChild(this.svgCurve);

    this.svgLine1 = createSvgEl(svg, 'line', {
      x1: uToSvgX(0),
      y1: yZero,
      x2: uToSvgX(0.42),
      y2: yZero,
      stroke: 'rgba(234, 179, 8, 0.55)',
      'stroke-width': 1.25,
    });
    this.svgLine2 = createSvgEl(svg, 'line', {
      x1: uToSvgX(1),
      y1: yOne,
      x2: uToSvgX(0.2),
      y2: yOne,
      stroke: 'rgba(96, 165, 250, 0.55)',
      'stroke-width': 1.25,
    });
    svg.appendChild(this.svgLine1);
    svg.appendChild(this.svgLine2);

    this.svgP1 = createSvgEl(svg, 'circle', {
      cx: uToSvgX(0.42),
      cy: yZero,
      r: 6,
      fill: '#EAB308',
      stroke: '#060608',
      'stroke-width': 1.5,
      'data-handle': 'p1',
      style: 'cursor: grab;',
    });
    this.svgP2 = createSvgEl(svg, 'circle', {
      cx: uToSvgX(0.2),
      cy: yOne,
      r: 6,
      fill: '#60A5FA',
      stroke: '#060608',
      'stroke-width': 1.5,
      'data-handle': 'p2',
      style: 'cursor: grab;',
    });
    svg.appendChild(this.svgP1);
    svg.appendChild(this.svgP2);
  }

  _populatePresets() {
    if (!this.dom.presetSelect) return;
    this.dom.presetSelect.textContent = '';
    for (const key of Object.keys(EASINGS)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = key;
      this.dom.presetSelect.appendChild(opt);
    }
    this.dom.presetSelect.value = this.presetName;
  }

  _bindEvents() {
    this.toggleBtn.addEventListener('click', () => {
      if (this.isOpen) this.close();
      else this.open();
    });

    this.dom.closeBtn?.addEventListener('click', () => this.close());

    this.dom.tweenSelect?.addEventListener('change', () => {
      this.selectedTweenKey = this.dom.tweenSelect.value || null;
      const tw = this._findSelectedTween();
      if (tw) {
        this._syncFromTween(tw);
      }
    });

    for (const tab of this.dom.modeTabs) {
      tab.addEventListener('click', () => {
        const mode = tab.dataset.curveMode;
        if (mode) {
          this.setMode(mode, { apply: true, commit: true });
        }
      });
    }

    const tabList = this.popover.querySelector('.fm-tab-row[role="tablist"]');
    tabList?.addEventListener('keydown', (ev) => {
      const tabs = this.dom.modeTabs;
      if (!tabs.length) return;
      const curIdx = tabs.indexOf(ev.target);
      const activeIdx = curIdx !== -1 ? curIdx : Math.max(0, tabs.findIndex((el) => el.dataset.curveMode === this.mode));
      let nextIdx = -1;
      if (ev.key === 'ArrowRight') nextIdx = (activeIdx + 1) % tabs.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (activeIdx - 1 + tabs.length) % tabs.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = tabs.length - 1;
      else return;
      ev.preventDefault();
      ev.stopPropagation();
      const targetTab = tabs[nextIdx];
      const mode = targetTab?.dataset?.curveMode;
      if (mode) {
        this.setMode(mode, { apply: true, commit: true });
        targetTab.focus();
      }
    });

    this.dom.presetSelect?.addEventListener('change', () => {
      this.presetName = this.dom.presetSelect.value;
      this.setMode('preset', { apply: true, commit: true });
    });

    const bindBezierInput = (input, key, min, max) => {
      if (!input) return;
      const update = (commit) => {
        const val = Number(input.value);
        if (!Number.isFinite(val)) return;
        this.bezier[key] = round3(clamp(val, min, max));
        if (this.mode !== 'cubicBezier') {
          this.mode = 'cubicBezier';
          this._updateModeUi();
        }
        this._syncInputs();
        this._drawPlot();
        this._emitPreview();
        if (commit) this._emitCommit();
      };
      input.addEventListener('input', () => update(false));
      input.addEventListener('change', () => update(true));
    };

    bindBezierInput(this.dom.x1, 'x1', 0, 1);
    bindBezierInput(this.dom.y1, 'y1', -2, 3);
    bindBezierInput(this.dom.x2, 'x2', 0, 1);
    bindBezierInput(this.dom.y2, 'y2', -2, 3);

    const bindSpringPair = (rangeEl, numEl, key, min, max) => {
      const update = (rawVal, commit) => {
        const val = Number(rawVal);
        if (!Number.isFinite(val)) return;
        this.spring[key] = round3(clamp(val, min, max));
        if (this.mode !== 'spring') {
          this.mode = 'spring';
          this._updateModeUi();
        }
        this._syncInputs();
        this._drawPlot();
        this._emitPreview();
        if (commit) this._emitCommit();
      };
      rangeEl?.addEventListener('input', () => update(rangeEl.value, false));
      rangeEl?.addEventListener('change', () => update(rangeEl.value, true));
      numEl?.addEventListener('input', () => update(numEl.value, false));
      numEl?.addEventListener('change', () => update(numEl.value, true));
    };

    bindSpringPair(this.dom.stiffness, this.dom.stiffnessNum, 'stiffness', 40, 800);
    bindSpringPair(this.dom.damping, this.dom.dampingNum, 'damping', 4, 80);
    bindSpringPair(this.dom.mass, this.dom.massNum, 'mass', 0.2, 5.0);

    this.dom.overshoot?.addEventListener('change', () => {
      this.spring.overshootClamping = Boolean(this.dom.overshoot.checked);
      this._syncInputs();
      this._drawPlot();
      this._emitPreview();
      this._emitCommit();
    });

    this.dom.copyBtn?.addEventListener('click', async () => {
      const text = this.dom.snippet?.textContent || '';
      if (!text) return;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        }
        this.onStatus(`Copied ${text}`);
      } catch {
        this.onStatus(text);
      }
    });

    this._bindHandleDrag(this.svgP1, 'p1');
    this._bindHandleDrag(this.svgP2, 'p2');
  }

  _bindHandleDrag(circle, which) {
    if (!circle || !this.dom.svg) return;

    const updateFromClient = (clientX, clientY) => {
      const rect = this.dom.svg.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const svgX = ((clientX - rect.left) / rect.width) * 240;
      const svgY = ((clientY - rect.top) / rect.height) * 240;
      const u = round3(svgXToU(svgX));
      const v = round3(clamp(svgYToVal(svgY), -2, 3));
      if (which === 'p1') {
        this.bezier.x1 = u;
        this.bezier.y1 = v;
      } else {
        this.bezier.x2 = u;
        this.bezier.y2 = v;
      }
      if (this.mode !== 'cubicBezier') {
        this.mode = 'cubicBezier';
        this._updateModeUi();
      }
      this._syncInputs();
      this._drawPlot();
      this._emitPreview();
    };

    circle.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        circle.setPointerCapture?.(e.pointerId);
      } catch {
        // synthetic PointerEvent fallback
      }

      const onMove = (ev) => updateFromClient(ev.clientX, ev.clientY);
      const onUp = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        try {
          circle.releasePointerCapture?.(ev.pointerId);
        } catch {
          // ignore
        }
        updateFromClient(ev.clientX, ev.clientY);
        this._emitCommit();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  open() {
    this.isOpen = true;
    this.popover.hidden = false;
    this.toggleBtn.setAttribute('aria-pressed', 'true');
    this.refreshTweens();
    this._drawPlot();
  }

  close() {
    this.isOpen = false;
    this.popover.hidden = true;
    this.toggleBtn.setAttribute('aria-pressed', 'false');
  }

  _tweenKey(tw) {
    if (!tw) return '';
    return tw.choreoKey != null ? String(tw.choreoKey) : String(tw.order);
  }

  _findSelectedTween() {
    return this.tweens.find((tw) => this._tweenKey(tw) === this.selectedTweenKey) ?? this.tweens[0] ?? null;
  }

  refreshTweens() {
    this.tweens = Array.isArray(this.getTweens()) ? this.getTweens() : [];
    const sel = this.dom.tweenSelect;
    if (!sel) return;

    const prevKey = this.selectedTweenKey;
    sel.textContent = '';

    if (this.tweens.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(No tweens in scene)';
      sel.appendChild(opt);
      this.selectedTweenKey = null;
      return;
    }

    for (const tw of this.tweens) {
      const key = this._tweenKey(tw);
      const opt = document.createElement('option');
      opt.value = key;
      const start = Number.isFinite(tw.start) ? tw.start.toFixed(2) : '0.00';
      const end = Number.isFinite(tw.end) ? tw.end.toFixed(2) : '0.00';
      opt.textContent = `#${tw.order} ${tw.label || 'tween'} (${start}s–${end}s · ${tw.easeName || 'ease'})`;
      sel.appendChild(opt);
    }

    const match = this.tweens.find((tw) => this._tweenKey(tw) === prevKey) ?? this.tweens[0];
    this.selectedTweenKey = this._tweenKey(match);
    sel.value = this.selectedTweenKey;
    this._syncFromTween(match);
  }

  _syncFromTween(tw) {
    if (!tw) return;
    let spec = tw.easeSpec;
    if (!spec && tw.easeName) {
      try {
        spec = describeEasing(resolveEasing(tw.easeName), tw.easeName);
      } catch {
        spec = null;
      }
    }
    if (!spec) return;

    if (spec.kind === 'cubicBezier') {
      this.bezier = {
        x1: round3(spec.x1 ?? 0.42),
        y1: round3(spec.y1 ?? 0),
        x2: round3(spec.x2 ?? 0.2),
        y2: round3(spec.y2 ?? 1),
      };
      this.setMode('cubicBezier', { apply: false });
    } else if (spec.kind === 'spring') {
      this.spring = {
        stiffness: round3(spec.stiffness ?? 280),
        damping: round3(spec.damping ?? 20),
        mass: round3(spec.mass ?? 1),
        overshootClamping: Boolean(spec.overshootClamping),
      };
      this.setMode('spring', { apply: false });
    } else if (spec.kind === 'preset' && spec.name) {
      this.presetName = spec.name;
      if (Number.isFinite(spec.x1)) {
        this.bezier = { x1: spec.x1, y1: spec.y1, x2: spec.x2, y2: spec.y2 };
      }
      if (Number.isFinite(spec.stiffness)) {
        this.spring = {
          stiffness: spec.stiffness,
          damping: spec.damping,
          mass: spec.mass ?? 1,
          overshootClamping: Boolean(spec.overshootClamping),
        };
      }
      this.setMode('preset', { apply: false });
    }
  }

  setMode(mode, { apply = false, commit = false } = {}) {
    if (mode !== 'preset' && mode !== 'cubicBezier' && mode !== 'spring') return;
    this.mode = mode;
    this._updateModeUi();
    this._syncInputs();
    this._drawPlot();
    if (apply) this._emitPreview();
    if (commit) this._emitCommit();
  }

  _updateModeUi() {
    for (const tab of this.dom.modeTabs) {
      const active = tab.dataset.curveMode === this.mode;
      tab.setAttribute('aria-selected', String(active));
      tab.setAttribute('tabindex', active ? '0' : '-1');
      tab.classList.toggle('is-active', active);
    }
    if (this.dom.presetPanel) this.dom.presetPanel.hidden = this.mode !== 'preset';
    if (this.dom.bezierPanel) this.dom.bezierPanel.hidden = this.mode !== 'cubicBezier';
    if (this.dom.springPanel) this.dom.springPanel.hidden = this.mode !== 'spring';

    const showHandles = this.mode === 'cubicBezier';
    for (const el of [this.svgLine1, this.svgLine2, this.svgP1, this.svgP2]) {
      if (el) el.style.display = showHandles ? '' : 'none';
    }
  }

  getCurrentEaseSpec() {
    if (this.mode === 'preset') {
      return this.presetName;
    }
    if (this.mode === 'cubicBezier') {
      return {
        kind: 'cubicBezier',
        x1: this.bezier.x1,
        y1: this.bezier.y1,
        x2: this.bezier.x2,
        y2: this.bezier.y2,
      };
    }
    return {
      kind: 'spring',
      stiffness: this.spring.stiffness,
      damping: this.spring.damping,
      mass: this.spring.mass,
      overshootClamping: this.spring.overshootClamping,
    };
  }

  getSnippetString() {
    if (this.mode === 'preset') {
      return JSON.stringify(this.presetName);
    }
    if (this.mode === 'cubicBezier') {
      return `cubicBezier(${this.bezier.x1}, ${this.bezier.y1}, ${this.bezier.x2}, ${this.bezier.y2})`;
    }
    const oc = this.spring.overshootClamping ? ', overshootClamping: true' : '';
    return `springEasing({ stiffness: ${this.spring.stiffness}, damping: ${this.spring.damping}, mass: ${this.spring.mass}${oc} })`;
  }

  _syncInputs() {
    if (this.dom.presetSelect && this.dom.presetSelect.value !== this.presetName) {
      this.dom.presetSelect.value = this.presetName;
    }
    if (this.dom.x1) this.dom.x1.value = String(this.bezier.x1);
    if (this.dom.y1) this.dom.y1.value = String(this.bezier.y1);
    if (this.dom.x2) this.dom.x2.value = String(this.bezier.x2);
    if (this.dom.y2) this.dom.y2.value = String(this.bezier.y2);

    if (this.dom.stiffness) this.dom.stiffness.value = String(this.spring.stiffness);
    if (this.dom.stiffnessNum) this.dom.stiffnessNum.value = String(this.spring.stiffness);
    if (this.dom.damping) this.dom.damping.value = String(this.spring.damping);
    if (this.dom.dampingNum) this.dom.dampingNum.value = String(this.spring.damping);
    if (this.dom.mass) this.dom.mass.value = String(this.spring.mass);
    if (this.dom.massNum) this.dom.massNum.value = String(this.spring.mass);
    if (this.dom.overshoot) this.dom.overshoot.checked = Boolean(this.spring.overshootClamping);

    if (this.dom.settleBadge) {
      const settleSec = estimateSpringSettlingSec(this.spring);
      this.dom.settleBadge.textContent = `Settling: ${settleSec.toFixed(2)}s`;
    }

    if (this.dom.snippet) {
      this.dom.snippet.textContent = this.getSnippetString();
    }
  }

  _drawPlot() {
    if (!this.svgCurve) return;
    let fn;
    try {
      fn = resolveEasing(this.getCurrentEaseSpec());
    } catch {
      return;
    }

    const pts = [];
    const N = 64;
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const y = fn(u);
      pts.push(`${uToSvgX(u).toFixed(2)},${valToSvgY(y).toFixed(2)}`);
    }
    this.svgCurve.setAttribute('points', pts.join(' '));

    if (this.mode === 'cubicBezier') {
      const p1x = uToSvgX(this.bezier.x1);
      const p1y = valToSvgY(this.bezier.y1);
      const p2x = uToSvgX(this.bezier.x2);
      const p2y = valToSvgY(this.bezier.y2);

      this.svgLine1?.setAttribute('x2', p1x.toFixed(2));
      this.svgLine1?.setAttribute('y2', p1y.toFixed(2));
      this.svgLine2?.setAttribute('x2', p2x.toFixed(2));
      this.svgLine2?.setAttribute('y2', p2y.toFixed(2));
      this.svgP1?.setAttribute('cx', p1x.toFixed(2));
      this.svgP1?.setAttribute('cy', p1y.toFixed(2));
      this.svgP2?.setAttribute('cx', p2x.toFixed(2));
      this.svgP2?.setAttribute('cy', p2y.toFixed(2));
    }
  }

  _resolveTargetPayload() {
    const tw = this._findSelectedTween();
    if (!tw) return null;
    return {
      order: tw.order,
      choreoKey: tw.choreoKey ?? null,
      targetKey: tw.choreoKey != null ? tw.choreoKey : tw.order,
      ease: this.getCurrentEaseSpec(),
    };
  }

  _emitPreview() {
    const payload = this._resolveTargetPayload();
    if (!payload) return;
    this.onPreviewEasing(payload);
  }

  _emitCommit() {
    const payload = this._resolveTargetPayload();
    if (!payload) return;
    this.onCommitEasing(payload);
  }
}

export default {
  CurveEditorPopover,
};
