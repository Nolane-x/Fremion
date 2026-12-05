/**
 * WaveOptics — Analytical Fraunhofer Interference/Diffraction & Phasor Clocks
 * - Singularity-free `sinc(u)` with Taylor branch near u = 0
 * - Exact analytical N-slit Fraunhofer interference (cos^2 / sin^2(N*alpha)/(N*sin(alpha))^2)
 *   and single-slit diffraction envelope (sinc^2(beta))
 * - Exact phasor vector chain conserving |R|^2 === I(y)
 * - Reactive Signal/Computed graph (`wavelengthSignal`, `slitWidthSignal`,
 *   `slitSeparationSignal`, `screenYSignal`, `phaseSignal`, `timeSignal`)
 * - Composes inset child `Axes` + integer-frame deterministic Canvas2D wavefronts & phasor clock
 */

import { Node } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, resolveEasing } from '../core/easing.js';
import { Signal, Computed } from '../core/signal.js';
import { Axes } from './axes.js';
import { normalizeNfc, resolveFontFamily } from './text-node.js';

function unwrapSignal(val) {
  if (val instanceof Signal) return val.value;
  if (val && typeof val === 'object' && 'value' in val && typeof val.peek === 'function') {
    return val.value;
  }
  return val;
}

function readFiniteNumber(val, fallback, name) {
  const raw = val === undefined ? fallback : unwrapSignal(val);
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new TypeError(`WaveOptics "${name}" must be a finite number, got ${String(raw)}`);
  }
  return raw;
}

function parseHexColor(color) {
  if (typeof color !== 'string') return null;
  const s = color.trim();
  if (!s.startsWith('#')) return null;
  const hex = s.slice(1);
  if (hex.length === 3) {
    const r = parseInt(hex[0] + hex[0], 16);
    const g = parseInt(hex[1] + hex[1], 16);
    const b = parseInt(hex[2] + hex[2], 16);
    if ([r, g, b].some(Number.isNaN)) return null;
    return [r, g, b];
  }
  if (hex.length === 6) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if ([r, g, b].some(Number.isNaN)) return null;
    return [r, g, b];
  }
  return null;
}

function withAlpha(color, alpha) {
  const rgb = parseHexColor(color);
  const a = clamp(alpha, 0, 1);
  if (rgb) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
  }
  return color;
}

function drawArrow2D(ctx, x0, y0, x1, y1, color, lineWidth = 2, headSize = 8) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (len < 1e-6) {
    ctx.beginPath();
    ctx.arc(x0, y0, Math.max(1.5, lineWidth), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  const angle = Math.atan2(dy, dx);
  const headAngle = 0.42;
  const headLen = Math.min(headSize, len * 0.42);
  const shaftTrim = headLen * Math.cos(headAngle) * 0.55;
  const sx = x1 - shaftTrim * Math.cos(angle);
  const sy = y1 - shaftTrim * Math.sin(angle);

  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(sx, sy);
  ctx.stroke();

  if (headLen > 1.2) {
    const a1 = angle - headAngle;
    const a2 = angle + headAngle;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - headLen * Math.cos(a1), y1 - headLen * Math.sin(a1));
    ctx.lineTo(x1 - headLen * Math.cos(a2), y1 - headLen * Math.sin(a2));
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function validateOpticsParams(params = {}) {
  if (!params || typeof params !== 'object') {
    throw new TypeError('WaveOptics parameters must be an object');
  }

  const slitCount = readFiniteNumber(params.slitCount, 2, 'slitCount');
  if (!Number.isInteger(slitCount) || slitCount < 1) {
    throw new RangeError(`WaveOptics "slitCount" must be an integer >= 1, got ${slitCount}`);
  }

  const wavelength = readFiniteNumber(params.wavelength, 1.0, 'wavelength');
  if (wavelength <= 0) {
    throw new RangeError(`WaveOptics "wavelength" must be > 0, got ${wavelength}`);
  }

  const slitWidth = readFiniteNumber(params.slitWidth, 0.45, 'slitWidth');
  if (slitWidth < 0) {
    throw new RangeError(`WaveOptics "slitWidth" must be >= 0, got ${slitWidth}`);
  }

  const slitSeparation = readFiniteNumber(params.slitSeparation, 2.2, 'slitSeparation');
  if (slitCount >= 2 && slitSeparation <= 0) {
    throw new RangeError(`WaveOptics "slitSeparation" must be > 0 when slitCount >= 2, got ${slitSeparation}`);
  }
  if (slitSeparation < 0) {
    throw new RangeError(`WaveOptics "slitSeparation" must be >= 0, got ${slitSeparation}`);
  }

  const screenDistance = readFiniteNumber(params.screenDistance, 10, 'screenDistance');
  if (screenDistance <= 0) {
    throw new RangeError(`WaveOptics "screenDistance" must be > 0, got ${screenDistance}`);
  }

  const approximation = params.approximation ?? 'exact';
  if (approximation !== 'exact' && approximation !== 'small-angle') {
    throw new RangeError(`WaveOptics "approximation" must be 'exact' or 'small-angle', got ${String(approximation)}`);
  }

  const frequency = readFiniteNumber(params.frequency, 1.0, 'frequency');
  const phase = readFiniteNumber(params.phase, 0, 'phase');
  const screenY = readFiniteNumber(params.screenY, 0, 'screenY');

  return {
    slitCount,
    wavelength,
    slitWidth,
    slitSeparation,
    screenDistance,
    approximation,
    frequency,
    phase,
    screenY,
  };
}

/**
 * Unnormalized mathematical sinc(u) = sin(u) / u with Taylor series guard near u = 0.
 */
export function sinc(u) {
  const val = readFiniteNumber(u, undefined, 'u');
  if (Math.abs(val) < 1e-4) {
    const u2 = val * val;
    return 1 - u2 / 6 + (u2 * u2) / 120;
  }
  return Math.sin(val) / val;
}

/**
 * Compute analytical Fraunhofer multi-slit interference + single-slit diffraction intensity.
 */
export function computeFraunhoferIntensity(y, params = {}) {
  const yVal = readFiniteNumber(y, undefined, 'y');
  const p = validateOpticsParams(params);

  const sinTheta = p.approximation === 'exact'
    ? yVal / Math.hypot(yVal, p.screenDistance)
    : yVal / p.screenDistance;

  const beta = (Math.PI * p.slitWidth * sinTheta) / p.wavelength;
  const alpha = (Math.PI * p.slitSeparation * sinTheta) / p.wavelength;

  const diffraction = p.slitWidth === 0 ? 1 : Math.pow(sinc(beta), 2);

  let interference;
  if (p.slitCount === 1) {
    interference = 1;
  } else if (p.slitCount === 2) {
    interference = Math.pow(Math.cos(alpha), 2);
  } else {
    const sinA = Math.sin(alpha);
    if (Math.abs(sinA) < 1e-7) {
      interference = 1;
    } else {
      interference = Math.pow(Math.sin(p.slitCount * alpha) / (p.slitCount * sinA), 2);
    }
  }

  const intensity = clamp(interference * diffraction, 0, 1);

  return {
    intensity,
    interference,
    diffraction,
    alpha,
    beta,
    sinTheta,
  };
}

/**
 * Compute tip-to-tail rotating phasor vectors and resultant R conserving |R|^2 === I(y).
 */
export function computePhasorVectors(params = {}, t = 0) {
  const tVal = readFiniteNumber(t, 0, 't');
  const p = validateOpticsParams(params);

  const { intensity, alpha, beta } = computeFraunhoferIntensity(p.screenY, p);
  const deltaPhi = 2 * alpha;
  const omega = 2 * Math.PI * p.frequency;
  const phi0 = -omega * tVal + p.phase;
  const signedAmp = (p.slitWidth === 0 ? 1 : sinc(beta)) / p.slitCount;

  const phasors = [];
  let cx = 0;
  let cy = 0;
  const centerOffset = (p.slitCount - 1) * 0.5;

  for (let k = 0; k < p.slitCount; k++) {
    const angle = phi0 + (k - centerOffset) * deltaPhi;
    const vx = signedAmp * Math.cos(angle);
    const vy = signedAmp * Math.sin(angle);
    phasors.push({
      index: k,
      x0: cx,
      y0: cy,
      x1: cx + vx,
      y1: cy + vy,
      vx,
      vy,
      angle,
      magnitude: Math.abs(signedAmp),
    });
    cx += vx;
    cy += vy;
  }

  const resultant = {
    x: cx,
    y: cy,
    magnitude: Math.hypot(cx, cy),
    angle: Math.atan2(cy, cx),
  };

  return {
    phi0,
    deltaPhi,
    phasors,
    resultant,
    intensity,
  };
}

export class WaveOptics extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'wave_optics', ...safeOpts });

    const width = safeOpts.width ?? 1240;
    const height = safeOpts.height ?? 540;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`WaveOptics "width" must be finite > 0, got ${String(width)}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`WaveOptics "height" must be finite > 0, got ${String(height)}`);
    }
    this.width = width;
    this.height = height;

    const rawYRange = safeOpts.yRange ?? [-12, 12];
    if (
      !Array.isArray(rawYRange)
      || rawYRange.length < 2
      || typeof rawYRange[0] !== 'number'
      || typeof rawYRange[1] !== 'number'
      || !Number.isFinite(rawYRange[0])
      || !Number.isFinite(rawYRange[1])
      || rawYRange[1] <= rawYRange[0]
    ) {
      throw new RangeError(`WaveOptics "yRange" must be [yMin, yMax] with yMax > yMin, got ${JSON.stringify(rawYRange)}`);
    }
    this.yRange = [rawYRange[0], rawYRange[1]];

    const samples = safeOpts.samples ?? 280;
    if (typeof samples !== 'number' || !Number.isFinite(samples) || samples < 16) {
      throw new RangeError(`WaveOptics "samples" must be finite >= 16, got ${String(samples)}`);
    }
    this.samples = Math.round(samples);

    const plotOrientation = safeOpts.plotOrientation ?? 'vertical';
    if (plotOrientation !== 'vertical' && plotOrientation !== 'horizontal') {
      throw new RangeError(`WaveOptics "plotOrientation" must be 'vertical' or 'horizontal', got ${String(plotOrientation)}`);
    }
    this.plotOrientation = plotOrientation;

    const approximation = safeOpts.approximation ?? 'exact';
    if (approximation !== 'exact' && approximation !== 'small-angle') {
      throw new RangeError(`WaveOptics "approximation" must be 'exact' or 'small-angle', got ${String(approximation)}`);
    }
    this.approximation = approximation;

    const slitCount = readFiniteNumber(safeOpts.slitCount, 2, 'slitCount');
    if (!Number.isInteger(slitCount) || slitCount < 1) {
      throw new RangeError(`WaveOptics "slitCount" must be an integer >= 1, got ${slitCount}`);
    }
    this.slitCount = slitCount;

    const screenDistance = readFiniteNumber(safeOpts.screenDistance, 10, 'screenDistance');
    if (screenDistance <= 0) {
      throw new RangeError(`WaveOptics "screenDistance" must be > 0, got ${screenDistance}`);
    }
    this.screenDistance = screenDistance;

    this.frequency = readFiniteNumber(safeOpts.frequency, 1.0, 'frequency');

    this.showBarrier = Boolean(safeOpts.showBarrier ?? true);
    this.showWavefronts = Boolean(safeOpts.showWavefronts ?? true);
    this.showIntensityPlot = Boolean(safeOpts.showIntensityPlot ?? true);
    this.showPhasorClock = Boolean(safeOpts.showPhasorClock ?? true);
    this.showDiffractionEnvelope = Boolean(safeOpts.showDiffractionEnvelope ?? true);

    this.barrierColor = safeOpts.barrierColor ?? PALETTE.inkMuted;
    this.waveColor = safeOpts.waveColor ?? PALETTE.inkMuted;
    this.envelopeColor = safeOpts.envelopeColor ?? PALETTE.accentSlate;
    this.intensityColor = safeOpts.intensityColor ?? PALETTE.accentSlate;
    this.diffractionEnvelopeColor = safeOpts.diffractionEnvelopeColor ?? PALETTE.inkDim;
    this.phasorPrimaryColor = safeOpts.phasorPrimaryColor ?? PALETTE.inkPure;
    this.phasorSecondaryColor = safeOpts.phasorSecondaryColor ?? PALETTE.accentSlate;
    this.phasorResultColor = safeOpts.phasorResultColor ?? PALETTE.accentAmber;

    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'sans');
    const rawLabels = safeOpts.labels && typeof safeOpts.labels === 'object' ? safeOpts.labels : {};
    this.labels = {
      intensityTitle: rawLabels.intensityTitle != null ? normalizeNfc(rawLabels.intensityTitle) : '',
      phasorTitle: rawLabels.phasorTitle != null ? normalizeNfc(rawLabels.phasorTitle) : '',
      barrierLabel: rawLabels.barrierLabel != null ? normalizeNfc(rawLabels.barrierLabel) : '',
    };

    const toSignal = (val, fallback, name) => (val instanceof Signal ? val : new Signal(val ?? fallback, { name }));
    this.wavelengthSignal = toSignal(safeOpts.wavelength, 1.0, 'wavelength');
    this.slitWidthSignal = toSignal(safeOpts.slitWidth, 0.45, 'slitWidth');
    this.slitSeparationSignal = toSignal(safeOpts.slitSeparation, 2.2, 'slitSeparation');
    this.screenYSignal = toSignal(safeOpts.screenY, 0, 'screenY');
    this.phaseSignal = toSignal(safeOpts.phase, 0, 'phase');
    this.timeSignal = new Signal(0, { name: 'time' });

    // Validate initial optical parameters loudly
    validateOpticsParams(this._readParams());

    this.intensityComputed = new Computed(
      () => this.evaluateIntensity(this.screenYSignal.value),
      { name: 'intensity' },
    );
    this.phaseDeltaComputed = new Computed(
      () => this.evaluatePhaseDelta(this.screenYSignal.value),
      { name: 'phaseDelta' },
    );
    this.phasorComputed = new Computed(
      () => this.getPhasorState(this.timeSignal.value),
      { name: 'phasor' },
    );

    // Sub-panel partitioning and inset Axes placement
    this._layout = this._computePanelLayout();
    const ip = this._layout.intensity;
    const insetLeft = Math.min(52, ip.width * 0.22);
    const insetRight = Math.min(20, ip.width * 0.12);
    const insetTop = Math.min(36, ip.height * 0.18);
    const insetBottom = Math.min(32, ip.height * 0.16);
    const axesW = Math.max(24, ip.width - insetLeft - insetRight);
    const axesH = Math.max(24, ip.height - insetTop - insetBottom);
    const axesX = ip.x + insetLeft + axesW * 0.5;
    const axesY = ip.y + insetTop + axesH * 0.5;

    const [yMin, yMax] = this.yRange;
    const yStep = Number(((yMax - yMin) / 4).toPrecision(4));
    const xRange = this.plotOrientation === 'vertical' ? [0, 1.08, 0.5] : [yMin, yMax, yStep];
    const yRange = this.plotOrientation === 'vertical' ? [yMin, yMax, yStep] : [0, 1.08, 0.5];

    this.axes = new Axes({
      id: safeOpts.axesId,
      x: axesX,
      y: axesY,
      width: axesW,
      height: axesH,
      xRange,
      yRange,
      axisColor: PALETTE.inkMuted,
      tickColor: PALETTE.inkDim,
      labelColor: PALETTE.inkMuted,
      gridColor: PALETTE.inkFaint,
      showGrid: false,
      showTicks: true,
      showTickLabels: true,
      showArrows: true,
      tickLength: 6,
      fontSize: safeOpts.axesFontSize ?? 13,
      fontFamily: 'mono',
      labelFontFamily: this.fontFamily,
      xLabel: '',
      yLabel: '',
      clipPlots: true,
    });
    this.axes.visible = Boolean(this.showIntensityPlot);
    this.add(this.axes);
  }

  get wavelength() {
    return this.wavelengthSignal.value;
  }

  set wavelength(v) {
    this.wavelengthSignal.value = v;
  }

  get slitWidth() {
    return this.slitWidthSignal.value;
  }

  set slitWidth(v) {
    this.slitWidthSignal.value = v;
  }

  get slitSeparation() {
    return this.slitSeparationSignal.value;
  }

  set slitSeparation(v) {
    this.slitSeparationSignal.value = v;
  }

  get screenY() {
    return this.screenYSignal.value;
  }

  set screenY(v) {
    this.screenYSignal.value = v;
  }

  get phase() {
    return this.phaseSignal.value;
  }

  set phase(v) {
    this.phaseSignal.value = v;
  }

  _ownedSignals() {
    return [
      this.wavelengthSignal,
      this.slitWidthSignal,
      this.slitSeparationSignal,
      this.screenYSignal,
      this.phaseSignal,
      this.timeSignal,
    ];
  }

  captureInitialState() {
    super.captureInitialState();
    for (const sig of this._ownedSignals()) {
      sig.captureInitialState();
    }
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    for (const sig of this._ownedSignals()) {
      sig.resetToInitialState();
    }
  }

  _readParams() {
    return {
      slitCount: this.slitCount,
      wavelength: this.wavelengthSignal.value,
      slitWidth: this.slitWidthSignal.value,
      slitSeparation: this.slitSeparationSignal.value,
      screenDistance: this.screenDistance,
      approximation: this.approximation,
      frequency: this.frequency,
      phase: this.phaseSignal.value,
      screenY: this.screenYSignal.value,
    };
  }

  _computePanelLayout() {
    const leftEdge = -this.width * 0.5;
    const topEdge = -this.height * 0.5;
    const gutter = Math.min(24, this.width * 0.04);

    const hasWave = this.showBarrier || this.showWavefronts;
    const hasIntensity = this.showIntensityPlot;
    const hasPhasor = this.showPhasorClock;

    const weights = {
      wave: hasWave ? 0.36 : 0,
      intensity: hasIntensity ? 0.38 : 0,
      phasor: hasPhasor ? 0.26 : 0,
    };
    const activeCount = (hasWave ? 1 : 0) + (hasIntensity ? 1 : 0) + (hasPhasor ? 1 : 0);
    const totalWeight = weights.wave + weights.intensity + weights.phasor;

    if (activeCount === 0 || totalWeight <= 0) {
      const box = { x: leftEdge, y: topEdge, width: this.width, height: this.height };
      return { wave: box, intensity: box, phasor: box };
    }

    const totalGutter = gutter * Math.max(0, activeCount - 1);
    const usableW = Math.max(60, this.width - totalGutter);

    let cursorX = leftEdge;
    const makeRect = (wRatio) => {
      const w = usableW * (wRatio / totalWeight);
      const rect = { x: cursorX, y: topEdge, width: w, height: this.height };
      cursorX += w + gutter;
      return rect;
    };

    const wave = hasWave ? makeRect(weights.wave) : { x: leftEdge, y: topEdge, width: 0, height: this.height };
    const intensity = hasIntensity
      ? makeRect(weights.intensity)
      : { x: leftEdge, y: topEdge, width: this.width * 0.38, height: this.height };
    const phasor = hasPhasor ? makeRect(weights.phasor) : { x: leftEdge, y: topEdge, width: 0, height: this.height };

    return { wave, intensity, phasor };
  }

  evaluateIntensity(y = this.screenYSignal.value) {
    return computeFraunhoferIntensity(y, this._readParams());
  }

  evaluatePhaseDelta(y = this.screenYSignal.value) {
    return 2 * this.evaluateIntensity(y).alpha;
  }

  getPhasorState(t = this.timeSignal.value) {
    const params = this._readParams();
    return computePhasorVectors(params, t);
  }

  animateScreenScan(timeline, yFrom, yTo, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function' || typeof timeline.sfx !== 'function') {
      throw new TypeError('WaveOptics.animateScreenScan requires a valid Timeline instance');
    }
    const y0 = readFiniteNumber(yFrom, undefined, 'yFrom');
    const y1 = readFiniteNumber(yTo, undefined, 'yTo');
    const safeOpts = opts && typeof opts === 'object' ? opts : {};

    const startTime = safeOpts.at ?? safeOpts.start ?? 0;
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`WaveOptics.animateScreenScan start time must be finite >= 0, got ${String(startTime)}`);
    }

    const duration = safeOpts.duration ?? 1.6;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
      throw new RangeError(`WaveOptics.animateScreenScan duration must be finite > 0, got ${String(duration)}`);
    }

    const ease = safeOpts.ease ?? 'power3.inOut';
    resolveEasing(ease);

    const sfx = safeOpts.sfx !== undefined
      ? safeOpts.sfx
      : { id: 'whoosh', volume: 0.16 };
    const peakSfx = safeOpts.peakSfx === undefined
      ? { id: 'chime', volume: 0.14 }
      : (typeof safeOpts.peakSfx === 'string' ? { id: safeOpts.peakSfx, volume: 0.14 } : safeOpts.peakSfx);

    timeline.to(
      this.screenYSignal,
      { value: y1 },
      {
        from: { value: y0 },
        at: startTime,
        duration,
        ease,
        sfx,
        label: safeOpts.label ?? 'wave_optics_scan',
        advance: safeOpts.advance,
      },
    );

    if (peakSfx) {
      timeline.sfx(peakSfx, startTime + duration);
    }

    return timeline;
  }

  getLocalBounds() {
    return {
      x: -this.width * 0.5,
      y: -this.height * 0.5,
      width: this.width,
      height: this.height,
    };
  }

  _drawPanelTitle(ctx, title, cx, y) {
    if (!title || typeof ctx.fillText !== 'function') return;
    const text = normalizeNfc(title);
    ctx.save();
    ctx.fillStyle = PALETTE.ink;
    ctx.font = `600 15px ${resolveFontFamily(this.fontFamily)}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, y);
    ctx.restore();
  }

  _drawWavefrontPanel(ctx, panel, params, evalT, evalRes) {
    if (!this.showBarrier && !this.showWavefronts) return;
    if (panel.width <= 0 || panel.height <= 0) return;

    this._drawPanelTitle(ctx, this.labels.barrierLabel, panel.x + panel.width * 0.5, panel.y + 16);

    const topPad = this.labels.barrierLabel ? 32 : 14;
    const bottomPad = 14;
    const innerTop = panel.y + topPad;
    const innerBottom = panel.y + panel.height - bottomPad;
    const innerH = Math.max(20, innerBottom - innerTop);
    const centerY = (innerTop + innerBottom) * 0.5;

    const barrierX = panel.x + Math.min(64, Math.max(24, panel.width * 0.16));
    const screenX = panel.x + panel.width - 14;

    const maxSlitSpanPx = innerH * 0.62;
    const rawStep = Math.max(18, Math.min(54, params.slitSeparation * 18));
    const slitStepPx = params.slitCount > 1 && (params.slitCount - 1) * rawStep > maxSlitSpanPx
      ? maxSlitSpanPx / (params.slitCount - 1)
      : rawStep;
    const slitGapPx = params.slitWidth === 0
      ? 4
      : clamp(params.slitWidth * 22, 6, Math.max(8, slitStepPx * 0.65));

    const slitYs = [];
    const offset = (params.slitCount - 1) * 0.5;
    for (let k = 0; k < params.slitCount; k++) {
      slitYs.push(centerY + (k - offset) * slitStepPx);
    }

    const [yMin, yMax] = this.yRange;
    const clampedScreenY = clamp(params.screenY, yMin, yMax);
    const yNorm = (clampedScreenY - yMin) / (yMax - yMin);
    const probePy = innerBottom - yNorm * innerH;

    if (this.showWavefronts) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(panel.x, innerTop, panel.width, innerH);
      ctx.clip();

      const lambdaPx = clamp(params.wavelength * 28, 16, 64);
      const rawFrac = (params.frequency * evalT - params.phase / (2 * Math.PI)) % 1;
      const frac = rawFrac < 0 ? rawFrac + 1 : rawFrac;

      // Incoming planar wavefronts left of barrier
      ctx.strokeStyle = withAlpha(this.waveColor, 0.25);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const leftSpan = Math.max(0, barrierX - panel.x - 4);
      const incomingCount = Math.ceil(leftSpan / lambdaPx) + 1;
      for (let m = 0; m < incomingCount; m++) {
        const wx = barrierX - (m + (1 - frac)) * lambdaPx;
        if (wx >= panel.x + 2 && wx < barrierX - 2) {
          ctx.moveTo(wx, innerTop + 6);
          ctx.lineTo(wx, innerBottom - 6);
        }
      }
      ctx.stroke();

      // Circular Huygens wavefront arcs per slit
      const maxR = Math.max(40, screenX - barrierX + 20);
      const numRings = Math.ceil(maxR / lambdaPx) + 1;
      for (let m = 0; m < numRings; m++) {
        const r = (m + frac) * lambdaPx;
        if (r <= 1 || r > maxR) continue;
        const fade = clamp(1 - (r / maxR) * 0.65, 0.12, 0.48);
        ctx.strokeStyle = withAlpha(this.waveColor, fade);
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        for (const sy of slitYs) {
          ctx.moveTo(barrierX + r * Math.cos(-Math.PI * 0.44), sy + r * Math.sin(-Math.PI * 0.44));
          ctx.arc(barrierX, sy, r, -Math.PI * 0.44, Math.PI * 0.44);
        }
        ctx.stroke();
      }

      // Observation plane guide + traveling interference envelope
      ctx.strokeStyle = withAlpha(PALETTE.inkDim, 0.6);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(screenX, innerTop + 2);
      ctx.lineTo(screenX, innerBottom - 2);
      ctx.stroke();

      const waveAmpPx = Math.min(26, Math.max(10, (screenX - barrierX) * 0.12));
      const carrierCos = Math.cos(-2 * Math.PI * params.frequency * evalT + params.phase);
      const envSteps = Math.max(64, Math.min(160, this.samples));
      ctx.strokeStyle = this.envelopeColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= envSteps; i++) {
        const u = i / envSteps;
        const yPhys = yMin + u * (yMax - yMin);
        const py = innerBottom - u * innerH;
        const res = computeFraunhoferIntensity(yPhys, params);
        const envX = screenX - Math.sqrt(res.intensity) * waveAmpPx * Math.abs(carrierCos * 0.5 + 0.5);
        if (i === 0) ctx.moveTo(envX, py);
        else ctx.lineTo(envX, py);
      }
      ctx.stroke();

      // Coherent rays from slits to active probe position on observation plane
      ctx.save();
      ctx.strokeStyle = withAlpha(this.phasorResultColor, 0.42);
      ctx.lineWidth = 1.25;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (const sy of slitYs) {
        ctx.moveTo(barrierX, sy);
        ctx.lineTo(screenX, probePy);
      }
      ctx.stroke();
      ctx.restore();

      // Active probe marker on observation screen
      ctx.fillStyle = this.phasorResultColor;
      ctx.beginPath();
      ctx.arc(screenX, probePy, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }

    if (this.showBarrier) {
      ctx.save();
      ctx.strokeStyle = this.barrierColor;
      ctx.lineWidth = 4;
      ctx.lineCap = 'butt';
      ctx.beginPath();

      const sortedSlits = slitYs.slice().sort((a, b) => a - b);
      let curY = innerTop + 4;
      for (const sy of sortedSlits) {
        const gapTop = Math.max(curY, sy - slitGapPx * 0.5);
        const gapBot = Math.min(innerBottom - 4, sy + slitGapPx * 0.5);
        if (gapTop > curY) {
          ctx.moveTo(barrierX, curY);
          ctx.lineTo(barrierX, gapTop);
        }
        curY = Math.max(curY, gapBot);
      }
      if (curY < innerBottom - 4) {
        ctx.moveTo(barrierX, curY);
        ctx.lineTo(barrierX, innerBottom - 4);
      }
      ctx.stroke();
      ctx.restore();
    }

    void evalRes;
  }

  _drawIntensityPanel(ctx, panel, params, evalRes) {
    if (!this.showIntensityPlot) return;

    this._drawPanelTitle(ctx, this.labels.intensityTitle, panel.x + panel.width * 0.5, panel.y + 16);

    const [yMin, yMax] = this.yRange;
    const toLocal = (iVal, yVal) => {
      const p = this.plotOrientation === 'vertical'
        ? this.axes.c2p(iVal, yVal)
        : this.axes.c2p(yVal, iVal);
      return {
        x: this.axes.x + p.x,
        y: this.axes.y + p.y,
      };
    };

    const ptsIntensity = [];
    const ptsDiff = [];
    for (let i = 0; i <= this.samples; i++) {
      const yVal = yMin + (i / this.samples) * (yMax - yMin);
      const r = computeFraunhoferIntensity(yVal, params);
      ptsIntensity.push(toLocal(r.intensity, yVal));
      ptsDiff.push(toLocal(r.diffraction, yVal));
    }

    ctx.save();
    // Clip strictly to the Axes plotting area so strokes never escape sub-panel
    const ab = this.axes.getLocalBounds();
    ctx.beginPath();
    ctx.rect(this.axes.x + ab.x - 2, this.axes.y + ab.y - 2, ab.width + 4, ab.height + 4);
    ctx.clip();

    // Subtle translucent area fill under intensity curve
    if (ptsIntensity.length >= 2) {
      const baseStart = toLocal(0, yMin);
      const baseEnd = toLocal(0, yMax);
      ctx.fillStyle = withAlpha(this.intensityColor, 0.14);
      ctx.beginPath();
      ctx.moveTo(baseStart.x, baseStart.y);
      for (const p of ptsIntensity) {
        ctx.lineTo(p.x, p.y);
      }
      ctx.lineTo(baseEnd.x, baseEnd.y);
      ctx.closePath();
      ctx.fill();
    }

    // Dashed single-slit diffraction envelope (#52525B drawn inside WaveOptics.draw)
    if (this.showDiffractionEnvelope && params.slitWidth > 0 && ptsDiff.length >= 2) {
      ctx.save();
      ctx.strokeStyle = this.diffractionEnvelopeColor;
      ctx.lineWidth = 1.6;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([6, 5]);
      ctx.beginPath();
      for (let i = 0; i < ptsDiff.length; i++) {
        const p = ptsDiff[i];
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Solid primary intensity profile curve (#60A5FA)
    if (ptsIntensity.length >= 2) {
      ctx.strokeStyle = this.intensityColor;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < ptsIntensity.length; i++) {
        const p = ptsIntensity[i];
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    // Active screenY probe crosshair & marker dot (#EAB308)
    const probeY = clamp(params.screenY, yMin, yMax);
    const probeBase = toLocal(0, probeY);
    const probePt = toLocal(evalRes.intensity, probeY);

    ctx.save();
    ctx.strokeStyle = withAlpha(this.phasorResultColor, 0.6);
    ctx.lineWidth = 1.4;
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(probeBase.x, probeBase.y);
    ctx.lineTo(probePt.x, probePt.y);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = this.phasorResultColor;
    ctx.beginPath();
    ctx.arc(probePt.x, probePt.y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = PALETTE.inkPure;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.restore();
  }

  _drawPhasorPanel(ctx, panel, phasorState) {
    if (!this.showPhasorClock) return;
    if (panel.width <= 0 || panel.height <= 0) return;

    this._drawPanelTitle(ctx, this.labels.phasorTitle, panel.x + panel.width * 0.5, panel.y + 16);

    const topReserve = this.labels.phasorTitle ? 36 : 18;
    const bottomReserve = 48;
    const availH = Math.max(40, panel.height - topReserve - bottomReserve);
    const R = Math.max(16, Math.min((panel.width - 28) * 0.45, availH * 0.45));
    const cx = panel.x + panel.width * 0.5;
    const cy = panel.y + topReserve + availH * 0.5;

    ctx.save();

    // Unit reference circle & crosshairs
    ctx.strokeStyle = PALETTE.inkFaint;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.moveTo(cx - R - 6, cy);
    ctx.lineTo(cx + R + 6, cy);
    ctx.moveTo(cx, cy - R - 6);
    ctx.lineTo(cx, cy + R + 6);
    ctx.stroke();

    // Tip-to-tail slit phasors
    for (const ph of phasorState.phasors) {
      const x0 = cx + ph.x0 * R;
      const y0 = cy - ph.y0 * R;
      const x1 = cx + ph.x1 * R;
      const y1 = cy - ph.y1 * R;
      const color = ph.index === 0 ? this.phasorPrimaryColor : this.phasorSecondaryColor;
      drawArrow2D(ctx, x0, y0, x1, y1, color, 1.9, 7);
    }

    // Resultant phasor vector R
    const rx = cx + phasorState.resultant.x * R;
    const ry = cy - phasorState.resultant.y * R;
    drawArrow2D(ctx, cx, cy, rx, ry, this.phasorResultColor, 2.6, 9);

    // Numeric conservation readout inside panel bounds
    if (typeof ctx.fillText === 'function') {
      ctx.font = `500 13px ${TYPOGRAPHY.mono}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = PALETTE.ink;
      const readoutY = Math.min(panel.y + panel.height - 18, cy + R + 24);
      const readout = `I = ${phasorState.intensity.toFixed(3)}   |R| = ${phasorState.resultant.magnitude.toFixed(3)}`.normalize('NFC');
      ctx.fillText(readout, cx, readoutY);
    }

    ctx.restore();
  }

  draw(ctx, t = 0) {
    const evalT = Number.isFinite(t) ? t : 0;
    this.timeSignal.value = evalT;

    const params = this._readParams();
    const evalRes = this.intensityComputed.value;
    const phasorState = this.phasorComputed.value;
    this.axes.visible = Boolean(this.showIntensityPlot);

    if (!ctx) return;

    this._drawWavefrontPanel(ctx, this._layout.wave, params, evalT, evalRes);
    this._drawIntensityPanel(ctx, this._layout.intensity, params, evalRes);
    this._drawPhasorPanel(ctx, this._layout.phasor, phasorState);
  }
}
