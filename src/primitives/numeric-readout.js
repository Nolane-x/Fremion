/**
 * Deterministic Numeric Readout Primitives: DecimalNumber, Variable, Odometer
 * - 100% browser-safe pure ESM (zero static node:* imports)
 * - Supports static numbers and reactive Signal / Computed / .get() sources
 * - Fixed-width digit advance table (_digitAdvance) + tabular numerals for zero horizontal jitter
 * - NFC-normalized strings & bundled offline typography (excludes legacy serif fallback)
 */

import { Node, deepClone } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { Signal, Computed } from '../core/signal.js';
import { clamp } from '../core/easing.js';
import { resolveFontFamily } from './text-node.js';

function normalizeNfc(str) {
  return String(str ?? '').normalize('NFC');
}

function isMonoStack(fontFamily) {
  return /JetBrains Mono|Cascadia Code|Consolas|Courier New|\bmonospace\b/i.test(fontFamily);
}

function isReactiveSource(val) {
  if (val === null || typeof val !== 'object') return false;
  if (typeof val.get === 'function') return true;
  if (val instanceof Signal || val instanceof Computed) return true;
  return 'value' in val && typeof val.peek === 'function';
}

function readReactiveSource(src) {
  if (typeof src.get === 'function') return src.get();
  return src.value;
}

function defineReactiveValueProperty(instance, label) {
  Object.defineProperty(instance, 'value', {
    enumerable: true,
    configurable: true,
    get() {
      if (this._valueSignal) {
        return validateFiniteNumber(readReactiveSource(this._valueSignal), label);
      }
      return this._numericValue;
    },
    set(v) {
      if (isReactiveSource(v)) {
        this._valueSignal = v;
        if (!this._hasExplicitTimeDependent) this.isTimeDependent = true;
        return;
      }
      validateFiniteNumber(v, label);
      this._valueSignal = null;
      this._numericValue = v;
      if (!this._hasExplicitTimeDependent) this.isTimeDependent = false;
    },
  });
}

function validateFiniteNumber(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a finite number or reactive Signal, got ${typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be finite, got ${val}`);
  }
  return val;
}

function validateIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function validatePositiveFinite(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new RangeError(`${label} must be a positive finite number, got ${val}`);
  }
  return val;
}

function resolveMeasureCtx(passedCtx, cachedCtx) {
  if (passedCtx && typeof passedCtx.measureText === 'function') return passedCtx;
  if (cachedCtx && typeof cachedCtx.measureText === 'function') return cachedCtx;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    const g = c?.getContext?.('2d');
    if (g && typeof g.measureText === 'function') return g;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const c = new OffscreenCanvas(1, 1);
      const g = c?.getContext?.('2d');
      if (g && typeof g.measureText === 'function') return g;
    } catch {
      // ignore OffscreenCanvas failure
    }
  }
  return null;
}

function estimateCharAdvance(ch, fontSize, fontFamily, fontWeight, digitAdvance) {
  if (ch >= '0' && ch <= '9') return digitAdvance;
  const weightScale = (typeof fontWeight === 'number' ? fontWeight >= 600 : /bold|[6-9]00/i.test(String(fontWeight)))
    ? 1.04
    : 1.0;
  if (isMonoStack(fontFamily)) {
    return fontSize * 0.6 * weightScale;
  }
  if (ch === ' ') return fontSize * 0.28;
  if (ch === '.' || ch === ',' || ch === ':' || ch === ';') return fontSize * 0.3;
  if (ch === '+' || ch === '-' || ch === '=') return fontSize * 0.56;
  if (ch >= 'A' && ch <= 'Z') return fontSize * 0.64 * weightScale;
  return fontSize * 0.54 * weightScale;
}

function computeDigitAdvance(measureCtx, fontStr, fontSize, fontFamily, fontWeight) {
  const weightScale = (typeof fontWeight === 'number' ? fontWeight >= 600 : /bold|[6-9]00/i.test(String(fontWeight)))
    ? 1.04
    : 1.0;
  if (measureCtx && typeof measureCtx.measureText === 'function') {
    measureCtx.save?.();
    measureCtx.font = fontStr;
    let maxW = 0;
    for (let d = 0; d <= 9; d++) {
      const w = measureCtx.measureText(String(d))?.width ?? 0;
      if (Number.isFinite(w) && w > maxW) maxW = w;
    }
    measureCtx.restore?.();
    if (maxW > 0) return maxW;
  }
  return fontSize * (isMonoStack(fontFamily) ? 0.6 : 0.58) * weightScale;
}

function measureRunWithFixedDigits(str, measureCtx, fontStr, fontSize, fontFamily, fontWeight, digitAdvance) {
  const text = normalizeNfc(str);
  if (!text) return 0;

  if (measureCtx && typeof measureCtx.measureText === 'function') {
    measureCtx.save?.();
    measureCtx.font = fontStr;
    let width = 0;
    let buf = '';
    const flushBuf = () => {
      if (!buf) return;
      const w = measureCtx.measureText(buf)?.width;
      width += Number.isFinite(w) ? w : buf.length * fontSize * 0.55;
      buf = '';
    };
    for (const ch of text) {
      if (ch >= '0' && ch <= '9') {
        flushBuf();
        width += digitAdvance;
      } else {
        buf += ch;
      }
    }
    flushBuf();
    measureCtx.restore?.();
    return width;
  }

  let width = 0;
  for (const ch of text) {
    width += estimateCharAdvance(ch, fontSize, fontFamily, fontWeight, digitAdvance);
  }
  return width;
}

function drawRunWithFixedDigits(ctx, str, startX, baselineY, color, fontStr, fontSize, fontFamily, fontWeight, digitAdvance) {
  const text = normalizeNfc(str);
  if (!text || typeof ctx.fillText !== 'function') return startX;

  ctx.font = fontStr;
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const hasMeasure = typeof ctx.measureText === 'function';
  let cursorX = startX;
  let buf = '';

  const flushBuf = () => {
    if (!buf) return;
    ctx.textAlign = 'left';
    ctx.fillText(buf, cursorX, baselineY);
    if (hasMeasure) {
      const w = ctx.measureText(buf)?.width;
      cursorX += Number.isFinite(w) ? w : buf.length * fontSize * 0.55;
    } else {
      for (const c of buf) {
        cursorX += estimateCharAdvance(c, fontSize, fontFamily, fontWeight, digitAdvance);
      }
    }
    buf = '';
  };

  for (const ch of text) {
    if (ch >= '0' && ch <= '9') {
      flushBuf();
      ctx.textAlign = 'center';
      ctx.fillText(ch, cursorX + digitAdvance * 0.5, baselineY);
      cursorX += digitAdvance;
    } else {
      buf += ch;
    }
  }
  flushBuf();

  return cursorX;
}

function formatNumericCore(num, { decimals, showSign, grouping, formatFn }) {
  if (formatFn) {
    return normalizeNfc(formatFn(num, { decimals, showSign, grouping }));
  }

  const threshold = decimals > 0 ? 0.5 * Math.pow(10, -decimals) : 0.5;
  const normalized = Math.abs(num) < threshold ? 0 : num;
  const isNegative = normalized < 0;
  const absFixed = Math.abs(normalized).toFixed(decimals);

  let numStr = absFixed;
  if (grouping) {
    const [intPart, decPart] = absFixed.split('.');
    const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    numStr = decPart !== undefined ? `${groupedInt}.${decPart}` : groupedInt;
  }

  const sign = isNegative ? '-' : (showSign && normalized > 0 ? '+' : '');
  return `${sign}${numStr}`;
}

export class DecimalNumber extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rawValue = safeOpts.value !== undefined ? safeOpts.value : 0;
    const reactive = isReactiveSource(rawValue);
    if (!reactive) {
      validateFiniteNumber(rawValue, 'DecimalNumber.value');
    }

    super({
      idPrefix: 'decimal_number',
      ...safeOpts,
      isTimeDependent: safeOpts.isTimeDependent ?? reactive,
    });

    this._hasExplicitTimeDependent = safeOpts.isTimeDependent !== undefined;
    this._valueSignal = reactive ? rawValue : null;
    this._numericValue = reactive ? 0 : rawValue;
    this._initialNumericValue = this._numericValue;
    this._initialValueSignal = this._valueSignal;
    defineReactiveValueProperty(this, 'DecimalNumber.value');

    this.decimals = validateIntRange(safeOpts.decimals ?? 2, 0, 20, 'DecimalNumber.decimals');
    this.prefix = normalizeNfc(safeOpts.prefix ?? '');
    this.suffix = normalizeNfc(safeOpts.suffix ?? '');
    this.unit = normalizeNfc(safeOpts.unit ?? '');

    this.fontSize = validatePositiveFinite(safeOpts.fontSize ?? 36, 'DecimalNumber.fontSize');
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.fontWeight = safeOpts.fontWeight ?? 500;
    this.fontStyle = safeOpts.fontStyle ?? 'normal';

    this.color = safeOpts.color ?? PALETTE.inkPure;
    this.prefixColor = safeOpts.prefixColor ?? null;
    this.suffixColor = safeOpts.suffixColor ?? null;
    this.unitColor = safeOpts.unitColor ?? PALETTE.inkMuted;

    this.showSign = Boolean(safeOpts.showSign ?? false);
    this.grouping = Boolean(safeOpts.grouping ?? false);
    if (safeOpts.formatFn != null && typeof safeOpts.formatFn !== 'function') {
      throw new TypeError('DecimalNumber.formatFn must be a function or null');
    }
    this.formatFn = safeOpts.formatFn ?? null;

    this.align = safeOpts.align ?? 'center';
    this.verticalAlign = safeOpts.verticalAlign ?? 'middle';
    this.padding = Math.max(0, Number(safeOpts.padding ?? 0) || 0);

    this._measureCtx = safeOpts.measureCtx ?? null;
    this._digitAdvance = this._computeDigitAdvance(null);
  }

  get value() {
    if (this._valueSignal) {
      return validateFiniteNumber(readReactiveSource(this._valueSignal), 'DecimalNumber.value');
    }
    return this._numericValue;
  }

  set value(v) {
    if (isReactiveSource(v)) {
      this._valueSignal = v;
      if (!this._hasExplicitTimeDependent) this.isTimeDependent = true;
      return;
    }
    validateFiniteNumber(v, 'DecimalNumber.value');
    this._valueSignal = null;
    this._numericValue = v;
    if (!this._hasExplicitTimeDependent) this.isTimeDependent = false;
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialNumericValue = this._numericValue;
    this._initialValueSignal = this._valueSignal;
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._numericValue = this._initialNumericValue;
    this._valueSignal = this._initialValueSignal;
    if (!this._hasExplicitTimeDependent) {
      this.isTimeDependent = Boolean(this._valueSignal);
    }
  }

  _getFontString() {
    this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    return `${this.fontStyle} ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
  }

  _computeDigitAdvance(passedCtx) {
    const mCtx = resolveMeasureCtx(passedCtx, this._measureCtx);
    const fontStr = this._getFontString();
    const adv = computeDigitAdvance(mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight);
    this._digitAdvance = adv;
    return adv;
  }

  formatValue(num = this.value) {
    validateFiniteNumber(num, 'DecimalNumber.value');
    const core = formatNumericCore(num, {
      decimals: this.decimals,
      showSign: this.showSign,
      grouping: this.grouping,
      formatFn: this.formatFn,
    });
    const unitPart = this.unit ? (this.unit.startsWith(' ') ? this.unit : ` ${this.unit}`) : '';
    return `${normalizeNfc(this.prefix)}${core}${normalizeNfc(this.suffix)}${unitPart}`.normalize('NFC');
  }

  _computeLayout(passedCtx = null) {
    const mCtx = resolveMeasureCtx(passedCtx, this._measureCtx);
    const fontStr = this._getFontString();
    const digitAdvance = this._computeDigitAdvance(mCtx);
    const num = this.value;

    const prefixStr = normalizeNfc(this.prefix);
    const coreStr = formatNumericCore(num, {
      decimals: this.decimals,
      showSign: this.showSign,
      grouping: this.grouping,
      formatFn: this.formatFn,
    });
    const suffixStr = normalizeNfc(this.suffix);
    const unitRaw = normalizeNfc(this.unit);
    const unitStr = unitRaw ? (unitRaw.startsWith(' ') ? unitRaw : ` ${unitRaw}`) : '';

    const runs = [];
    if (prefixStr) {
      runs.push({
        text: prefixStr,
        color: this.prefixColor ?? this.color,
        width: measureRunWithFixedDigits(prefixStr, mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
      });
    }
    runs.push({
      text: coreStr,
      color: this.color,
      width: measureRunWithFixedDigits(coreStr, mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
    });
    if (suffixStr) {
      runs.push({
        text: suffixStr,
        color: this.suffixColor ?? this.color,
        width: measureRunWithFixedDigits(suffixStr, mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
      });
    }
    if (unitStr) {
      runs.push({
        text: unitStr,
        color: this.unitColor ?? this.color,
        width: measureRunWithFixedDigits(unitStr, mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
      });
    }

    const contentWidth = runs.reduce((acc, r) => acc + r.width, 0);
    const contentHeight = this.fontSize * 1.25;
    const pad = this.padding;
    const totalW = contentWidth + pad * 2;
    const totalH = contentHeight + pad * 2;

    const boxX = this.align === 'left' ? -pad : this.align === 'right' ? -(totalW - pad) : -totalW * 0.5;
    const boxY = this.verticalAlign === 'top' ? -pad : this.verticalAlign === 'bottom' ? -(totalH - pad) : -totalH * 0.5;
    const baselineY = boxY + pad + contentHeight * 0.5 + this.fontSize * 0.32;

    return {
      fontStr,
      digitAdvance,
      runs,
      startX: boxX + pad,
      baselineY,
      bounds: {
        x: boxX === 0 ? 0 : boxX,
        y: boxY === 0 ? 0 : boxY,
        width: totalW,
        height: totalH,
      },
    };
  }

  getLocalBounds() {
    return { ...this._computeLayout().bounds };
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clonePaint = (v) => (v && typeof v === 'object' ? deepClone(v) : v);
    const cloned = new DecimalNumber({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      ...(this._hasExplicitTimeDependent ? { isTimeDependent: this.isTimeDependent } : {}),
      value: this._valueSignal ? this._valueSignal : this._numericValue,
      decimals: this.decimals,
      prefix: this.prefix,
      suffix: this.suffix,
      unit: this.unit,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      fontStyle: this.fontStyle,
      color: clonePaint(this.color),
      prefixColor: clonePaint(this.prefixColor),
      suffixColor: clonePaint(this.suffixColor),
      unitColor: clonePaint(this.unitColor),
      showSign: this.showSign,
      grouping: this.grouping,
      formatFn: this.formatFn,
      align: this.align,
      verticalAlign: this.verticalAlign,
      padding: this.padding,
      measureCtx: this._measureCtx,
    });
    this._finalizeCopy(cloned, safeOpts);
    cloned._hasExplicitTimeDependent = this._hasExplicitTimeDependent;
    cloned._numericValue = this._numericValue;
    cloned._initialNumericValue = this._initialNumericValue;
    cloned._digitAdvance = this._digitAdvance;
    return cloned;
  }

  draw(ctx) {
    const layout = this._computeLayout(ctx);
    ctx.save();
    if ('fontVariantNumeric' in ctx) {
      ctx.fontVariantNumeric = 'tabular-nums';
    }
    let cursorX = layout.startX;
    for (const run of layout.runs) {
      cursorX = drawRunWithFixedDigits(
        ctx,
        run.text,
        cursorX,
        layout.baselineY,
        run.color,
        layout.fontStr,
        this.fontSize,
        this.fontFamily,
        this.fontWeight,
        layout.digitAdvance,
      );
    }
    ctx.restore();
  }
}

export class Variable extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    if (safeOpts.name !== undefined && typeof safeOpts.name !== 'string') {
      throw new TypeError(`Variable.name must be a string, got ${typeof safeOpts.name}`);
    }
    const rawValue = safeOpts.value !== undefined ? safeOpts.value : 0;
    const reactive = isReactiveSource(rawValue);
    if (!reactive) {
      validateFiniteNumber(rawValue, 'Variable.value');
    }

    super({
      idPrefix: 'variable',
      ...safeOpts,
      isTimeDependent: safeOpts.isTimeDependent ?? reactive,
    });

    this._hasExplicitTimeDependent = safeOpts.isTimeDependent !== undefined;
    this._valueSignal = reactive ? rawValue : null;
    this._numericValue = reactive ? 0 : rawValue;
    this._initialNumericValue = this._numericValue;
    this._initialValueSignal = this._valueSignal;
    defineReactiveValueProperty(this, 'Variable.value');

    this.name = normalizeNfc(safeOpts.name ?? 'x');
    this.separator = normalizeNfc(safeOpts.separator ?? ' = ');
    this.decimals = validateIntRange(safeOpts.decimals ?? 2, 0, 20, 'Variable.decimals');
    this.prefix = normalizeNfc(safeOpts.prefix ?? '');
    this.suffix = normalizeNfc(safeOpts.suffix ?? '');
    this.unit = normalizeNfc(safeOpts.unit ?? '');

    this.fontSize = validatePositiveFinite(safeOpts.fontSize ?? 36, 'Variable.fontSize');
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(safeOpts.labelFontFamily ?? 'sans', TYPOGRAPHY.sans);
    this.fontWeight = safeOpts.fontWeight ?? 500;
    this.labelFontWeight = safeOpts.labelFontWeight ?? 600;
    this.fontStyle = safeOpts.fontStyle ?? 'normal';

    this.labelColor = safeOpts.labelColor ?? PALETTE.inkMuted;
    this.separatorColor = safeOpts.separatorColor ?? PALETTE.inkMuted;
    this.valueColor = safeOpts.valueColor ?? PALETTE.accentAmber;
    this.unitColor = safeOpts.unitColor ?? PALETTE.inkMuted;

    this.showSign = Boolean(safeOpts.showSign ?? false);
    this.grouping = Boolean(safeOpts.grouping ?? false);
    if (safeOpts.formatFn != null && typeof safeOpts.formatFn !== 'function') {
      throw new TypeError('Variable.formatFn must be a function or null');
    }
    this.formatFn = safeOpts.formatFn ?? null;

    this.align = safeOpts.align ?? 'center';
    this.verticalAlign = safeOpts.verticalAlign ?? 'middle';
    this.padding = Math.max(0, Number(safeOpts.padding ?? 0) || 0);
    this._measureCtx = safeOpts.measureCtx ?? null;
    this._digitAdvance = this._computeDigitAdvance(null);
  }

  get value() {
    if (this._valueSignal) {
      return validateFiniteNumber(readReactiveSource(this._valueSignal), 'Variable.value');
    }
    return this._numericValue;
  }

  set value(v) {
    if (isReactiveSource(v)) {
      this._valueSignal = v;
      if (!this._hasExplicitTimeDependent) this.isTimeDependent = true;
      return;
    }
    validateFiniteNumber(v, 'Variable.value');
    this._valueSignal = null;
    this._numericValue = v;
    if (!this._hasExplicitTimeDependent) this.isTimeDependent = false;
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialNumericValue = this._numericValue;
    this._initialValueSignal = this._valueSignal;
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._numericValue = this._initialNumericValue;
    this._valueSignal = this._initialValueSignal;
    if (!this._hasExplicitTimeDependent) {
      this.isTimeDependent = Boolean(this._valueSignal);
    }
  }

  _getValueFontString() {
    this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    return `${this.fontStyle} ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
  }

  _getLabelFontString() {
    this.labelFontFamily = resolveFontFamily(this.labelFontFamily, TYPOGRAPHY.sans);
    return `${this.fontStyle} ${this.labelFontWeight} ${this.fontSize}px ${this.labelFontFamily}`;
  }

  _computeDigitAdvance(passedCtx) {
    const mCtx = resolveMeasureCtx(passedCtx, this._measureCtx);
    const adv = computeDigitAdvance(mCtx, this._getValueFontString(), this.fontSize, this.fontFamily, this.fontWeight);
    this._digitAdvance = adv;
    return adv;
  }

  formatText(num = this.value) {
    validateFiniteNumber(num, 'Variable.value');
    const core = formatNumericCore(num, {
      decimals: this.decimals,
      showSign: this.showSign,
      grouping: this.grouping,
      formatFn: this.formatFn,
    });
    const unitPart = this.unit ? (this.unit.startsWith(' ') ? this.unit : ` ${this.unit}`) : '';
    return `${normalizeNfc(this.name)}${normalizeNfc(this.separator)}${normalizeNfc(this.prefix)}${core}${normalizeNfc(this.suffix)}${unitPart}`.normalize('NFC');
  }

  _computeLayout(passedCtx = null) {
    const mCtx = resolveMeasureCtx(passedCtx, this._measureCtx);
    const labelFontStr = this._getLabelFontString();
    const valueFontStr = this._getValueFontString();
    const digitAdvance = this._computeDigitAdvance(mCtx);
    const num = this.value;

    const nameStr = normalizeNfc(this.name);
    const sepStr = normalizeNfc(this.separator);
    const coreStr = `${normalizeNfc(this.prefix)}${formatNumericCore(num, {
      decimals: this.decimals,
      showSign: this.showSign,
      grouping: this.grouping,
      formatFn: this.formatFn,
    })}${normalizeNfc(this.suffix)}`;
    const unitRaw = normalizeNfc(this.unit);
    const unitStr = unitRaw ? (unitRaw.startsWith(' ') ? unitRaw : ` ${unitRaw}`) : '';

    const labelDigitAdv = computeDigitAdvance(mCtx, labelFontStr, this.fontSize, this.labelFontFamily, this.labelFontWeight);
    const runs = [];
    if (nameStr) {
      runs.push({
        text: nameStr,
        color: this.labelColor,
        fontStr: labelFontStr,
        fontFamily: this.labelFontFamily,
        fontWeight: this.labelFontWeight,
        digitAdvance: labelDigitAdv,
        width: measureRunWithFixedDigits(nameStr, mCtx, labelFontStr, this.fontSize, this.labelFontFamily, this.labelFontWeight, labelDigitAdv),
      });
    }
    if (sepStr) {
      runs.push({
        text: sepStr,
        color: this.separatorColor,
        fontStr: valueFontStr,
        fontFamily: this.fontFamily,
        fontWeight: this.fontWeight,
        digitAdvance,
        width: measureRunWithFixedDigits(sepStr, mCtx, valueFontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
      });
    }
    runs.push({
      text: coreStr,
      color: this.valueColor,
      fontStr: valueFontStr,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      digitAdvance,
      width: measureRunWithFixedDigits(coreStr, mCtx, valueFontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
    });
    if (unitStr) {
      runs.push({
        text: unitStr,
        color: this.unitColor,
        fontStr: valueFontStr,
        fontFamily: this.fontFamily,
        fontWeight: this.fontWeight,
        digitAdvance,
        width: measureRunWithFixedDigits(unitStr, mCtx, valueFontStr, this.fontSize, this.fontFamily, this.fontWeight, digitAdvance),
      });
    }

    const contentWidth = runs.reduce((acc, r) => acc + r.width, 0);
    const contentHeight = this.fontSize * 1.25;
    const pad = this.padding;
    const totalW = contentWidth + pad * 2;
    const totalH = contentHeight + pad * 2;

    const boxX = this.align === 'left' ? -pad : this.align === 'right' ? -(totalW - pad) : -totalW * 0.5;
    const boxY = this.verticalAlign === 'top' ? -pad : this.verticalAlign === 'bottom' ? -(totalH - pad) : -totalH * 0.5;
    const baselineY = boxY + pad + contentHeight * 0.5 + this.fontSize * 0.32;

    return {
      runs,
      startX: boxX + pad,
      baselineY,
      bounds: {
        x: boxX === 0 ? 0 : boxX,
        y: boxY === 0 ? 0 : boxY,
        width: totalW,
        height: totalH,
      },
    };
  }

  getLocalBounds() {
    return { ...this._computeLayout().bounds };
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clonePaint = (v) => (v && typeof v === 'object' ? deepClone(v) : v);
    const cloned = new Variable({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      ...(this._hasExplicitTimeDependent ? { isTimeDependent: this.isTimeDependent } : {}),
      name: this.name,
      separator: this.separator,
      value: this._valueSignal ? this._valueSignal : this._numericValue,
      decimals: this.decimals,
      prefix: this.prefix,
      suffix: this.suffix,
      unit: this.unit,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      labelFontFamily: this.labelFontFamily,
      fontWeight: this.fontWeight,
      labelFontWeight: this.labelFontWeight,
      fontStyle: this.fontStyle,
      labelColor: clonePaint(this.labelColor),
      separatorColor: clonePaint(this.separatorColor),
      valueColor: clonePaint(this.valueColor),
      unitColor: clonePaint(this.unitColor),
      showSign: this.showSign,
      grouping: this.grouping,
      formatFn: this.formatFn,
      align: this.align,
      verticalAlign: this.verticalAlign,
      padding: this.padding,
      measureCtx: this._measureCtx,
    });
    this._finalizeCopy(cloned, safeOpts);
    cloned._hasExplicitTimeDependent = this._hasExplicitTimeDependent;
    cloned._numericValue = this._numericValue;
    cloned._initialNumericValue = this._initialNumericValue;
    cloned._digitAdvance = this._digitAdvance;
    return cloned;
  }

  draw(ctx) {
    const layout = this._computeLayout(ctx);
    ctx.save();
    if ('fontVariantNumeric' in ctx) {
      ctx.fontVariantNumeric = 'tabular-nums';
    }
    let cursorX = layout.startX;
    for (const run of layout.runs) {
      cursorX = drawRunWithFixedDigits(
        ctx,
        run.text,
        cursorX,
        layout.baselineY,
        run.color,
        run.fontStr,
        this.fontSize,
        run.fontFamily,
        run.fontWeight,
        run.digitAdvance,
      );
    }
    ctx.restore();
  }
}

export class Odometer extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rawValue = safeOpts.value !== undefined ? safeOpts.value : 0;
    const reactive = isReactiveSource(rawValue);
    if (!reactive) {
      validateFiniteNumber(rawValue, 'Odometer.value');
    }

    super({
      idPrefix: 'odometer',
      ...safeOpts,
      isTimeDependent: safeOpts.isTimeDependent ?? reactive,
    });

    this._hasExplicitTimeDependent = safeOpts.isTimeDependent !== undefined;
    this._valueSignal = reactive ? rawValue : null;
    this._numericValue = reactive ? 0 : rawValue;
    this._initialNumericValue = this._numericValue;
    this._initialValueSignal = this._valueSignal;
    defineReactiveValueProperty(this, 'Odometer.value');

    this.integerDigits = validateIntRange(safeOpts.integerDigits ?? 4, 1, 12, 'Odometer.integerDigits');
    this.decimals = validateIntRange(safeOpts.decimals ?? 0, 0, 8, 'Odometer.decimals');
    this.fontSize = validatePositiveFinite(safeOpts.fontSize ?? 44, 'Odometer.fontSize');
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.fontWeight = safeOpts.fontWeight ?? 600;
    this.fontStyle = safeOpts.fontStyle ?? 'normal';

    this.color = safeOpts.color ?? PALETTE.inkPure;
    this.signColor = safeOpts.signColor ?? PALETTE.inkMuted;
    this.decimalColor = safeOpts.decimalColor ?? PALETTE.inkMuted;

    const rawSlotH = safeOpts.slotHeight ?? Math.round(this.fontSize * 1.28);
    this.slotHeight = validatePositiveFinite(rawSlotH, 'Odometer.slotHeight');
    const rawDigitW = safeOpts.digitWidth ?? Math.ceil(this.fontSize * 0.68);
    this.digitWidth = validatePositiveFinite(rawDigitW, 'Odometer.digitWidth');
    this.gap = Math.max(0, Number(safeOpts.gap ?? 2) || 0);
    this.clipDigits = Boolean(safeOpts.clipDigits ?? true);
    this.showSign = Boolean(safeOpts.showSign ?? false);
    this.showLeadingZeros = Boolean(safeOpts.showLeadingZeros ?? true);
    this.prefix = normalizeNfc(safeOpts.prefix ?? '');
    this.suffix = normalizeNfc(safeOpts.suffix ?? '');
    this.padding = Math.max(0, Number(safeOpts.padding ?? 0) || 0);
    this._measureCtx = safeOpts.measureCtx ?? null;
  }

  get value() {
    if (this._valueSignal) {
      return validateFiniteNumber(readReactiveSource(this._valueSignal), 'Odometer.value');
    }
    return this._numericValue;
  }

  set value(v) {
    if (isReactiveSource(v)) {
      this._valueSignal = v;
      if (!this._hasExplicitTimeDependent) this.isTimeDependent = true;
      return;
    }
    validateFiniteNumber(v, 'Odometer.value');
    this._valueSignal = null;
    this._numericValue = v;
    if (!this._hasExplicitTimeDependent) this.isTimeDependent = false;
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialNumericValue = this._numericValue;
    this._initialValueSignal = this._valueSignal;
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._numericValue = this._initialNumericValue;
    this._valueSignal = this._initialValueSignal;
    if (!this._hasExplicitTimeDependent) {
      this.isTimeDependent = Boolean(this._valueSignal);
    }
  }

  _getFontString() {
    this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    return `${this.fontStyle} ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
  }

  getDigitOffsets(val = this.value) {
    validateFiniteNumber(val, 'Odometer.value');
    const totalDigits = this.integerDigits + this.decimals;
    const scaleFactor = Math.pow(10, this.decimals);
    const rawScaled = Math.abs(val) * scaleFactor;
    const nearestScaled = Math.round(rawScaled);
    const scaled = Math.abs(rawScaled - nearestScaled) < 1e-9 ? nearestScaled : rawScaled;
    const isNegative = val < 0 && scaled > 0;
    const signChar = isNegative ? '-' : (this.showSign && scaled > 0 ? '+' : '');

    const slots = [];
    let seenNonZero = false;

    for (let place = totalDigits - 1; place >= 0; place--) {
      const unit = Math.pow(10, place);
      const floored = Math.floor(scaled / unit);
      const digit = floored % 10;
      const lower = scaled - floored * unit;
      const frac = place === 0
        ? clamp(scaled - Math.floor(scaled), 0, 1)
        : (lower >= unit - 1 ? clamp(lower - (unit - 1), 0, 1) : 0);

      const isIntegerSlot = place >= this.decimals;
      if (digit !== 0 || place === this.decimals || !isIntegerSlot) {
        seenNonZero = true;
      }
      const visible = this.showLeadingZeros || seenNonZero || frac > 0;

      slots.push({
        place,
        digit,
        nextDigit: (digit + 1) % 10,
        fraction: frac,
        offsetPx: -frac * this.slotHeight,
        visible,
        isDecimalStart: this.decimals > 0 && place === this.decimals - 1,
      });
    }

    return {
      isNegative,
      signChar,
      slots,
    };
  }

  _computeLayout(passedCtx = null) {
    const mCtx = resolveMeasureCtx(passedCtx, this._measureCtx);
    const fontStr = this._getFontString();
    const prefixStr = normalizeNfc(this.prefix);
    const suffixStr = normalizeNfc(this.suffix);

    const prefixW = prefixStr
      ? measureRunWithFixedDigits(prefixStr, mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight, this.digitWidth)
      : 0;
    const suffixW = suffixStr
      ? measureRunWithFixedDigits(suffixStr, mCtx, fontStr, this.fontSize, this.fontFamily, this.fontWeight, this.digitWidth)
      : 0;

    const { signChar, slots } = this.getDigitOffsets(this.value);
    const showSignSlot = this.showSign || signChar !== '';
    const signW = showSignSlot ? this.digitWidth * 0.75 : 0;
    const dotW = this.decimals > 0 ? this.digitWidth * 0.48 : 0;

    const totalDigits = slots.length;
    const digitsWidth =
      totalDigits * this.digitWidth +
      Math.max(0, totalDigits - 1) * this.gap +
      dotW;

    const contentWidth = prefixW + signW + digitsWidth + suffixW;
    const contentHeight = this.slotHeight;
    const pad = this.padding;
    const totalW = contentWidth + pad * 2;
    const totalH = contentHeight + pad * 2;

    return {
      fontStr,
      prefixStr,
      suffixStr,
      prefixW,
      suffixW,
      signChar,
      showSignSlot,
      signW,
      dotW,
      slots,
      bounds: {
        x: -totalW * 0.5,
        y: -totalH * 0.5,
        width: totalW,
        height: totalH,
      },
    };
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clonePaint = (v) => (v && typeof v === 'object' ? deepClone(v) : v);
    const cloned = new Odometer({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      ...(this._hasExplicitTimeDependent ? { isTimeDependent: this.isTimeDependent } : {}),
      value: this._valueSignal ? this._valueSignal : this._numericValue,
      integerDigits: this.integerDigits,
      decimals: this.decimals,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      fontStyle: this.fontStyle,
      color: clonePaint(this.color),
      signColor: clonePaint(this.signColor),
      decimalColor: clonePaint(this.decimalColor),
      slotHeight: this.slotHeight,
      digitWidth: this.digitWidth,
      gap: this.gap,
      clipDigits: this.clipDigits,
      showSign: this.showSign,
      showLeadingZeros: this.showLeadingZeros,
      prefix: this.prefix,
      suffix: this.suffix,
      padding: this.padding,
      measureCtx: this._measureCtx,
    });
    this._finalizeCopy(cloned, safeOpts);
    cloned._hasExplicitTimeDependent = this._hasExplicitTimeDependent;
    cloned._numericValue = this._numericValue;
    cloned._initialNumericValue = this._initialNumericValue;
    return cloned;
  }

  getLocalBounds() {
    return { ...this._computeLayout().bounds };
  }

  draw(ctx) {
    const layout = this._computeLayout(ctx);
    const { bounds } = layout;
    const startX = bounds.x + this.padding;
    const slotTop = -this.slotHeight * 0.5;
    const baselineOffset = this.fontSize * 0.34;

    ctx.save();
    ctx.font = layout.fontStr;
    if ('fontVariantNumeric' in ctx) {
      ctx.fontVariantNumeric = 'tabular-nums';
    }

    let cx = startX;
    if (layout.prefixStr) {
      cx = drawRunWithFixedDigits(
        ctx,
        layout.prefixStr,
        cx,
        baselineOffset,
        this.color,
        layout.fontStr,
        this.fontSize,
        this.fontFamily,
        this.fontWeight,
        this.digitWidth,
      );
    }

    if (layout.showSignSlot) {
      if (layout.signChar && typeof ctx.fillText === 'function') {
        ctx.fillStyle = this.signColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(layout.signChar, cx + layout.signW * 0.5, baselineOffset);
      }
      cx += layout.signW;
    }

    for (let i = 0; i < layout.slots.length; i++) {
      const slot = layout.slots[i];
      if (slot.isDecimalStart) {
        if (typeof ctx.fillText === 'function') {
          ctx.fillStyle = this.decimalColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText('.', cx + layout.dotW * 0.5, baselineOffset);
        }
        cx += layout.dotW;
      }

      if (slot.visible && typeof ctx.fillText === 'function') {
        ctx.save();
        if (this.clipDigits) {
          ctx.beginPath();
          ctx.rect(cx, slotTop, this.digitWidth, this.slotHeight);
          ctx.clip();
        }
        ctx.fillStyle = this.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';

        const centerX = cx + this.digitWidth * 0.5;
        ctx.fillText(String(slot.digit), centerX, baselineOffset + slot.offsetPx);
        if (slot.fraction > 1e-6) {
          ctx.fillText(
            String(slot.nextDigit),
            centerX,
            baselineOffset + slot.offsetPx + this.slotHeight,
          );
        }
        ctx.restore();
      }

      cx += this.digitWidth + (i < layout.slots.length - 1 ? this.gap : 0);
    }

    if (layout.suffixStr) {
      drawRunWithFixedDigits(
        ctx,
        layout.suffixStr,
        cx,
        baselineOffset,
        this.color,
        layout.fontStr,
        this.fontSize,
        this.fontFamily,
        this.fontWeight,
        this.digitWidth,
      );
    }

    ctx.restore();
  }
}
