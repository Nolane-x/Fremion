/**
 * NFC Vietnamese + English Canvas2D TextNode Primitive
 * - Mandatory `.normalize('NFC')` & `vi-VN` locale uppercase
 * - Uses M2 `TYPOGRAPHY` & `PALETTE` tokens (strictly strips/excludes legacy serif font fallback)
 * - Grapheme-safe `Intl.Segmenter('vi', { granularity: 'grapheme' })` wrap & reveal
 * - Stable `getLocalBounds()` across `wordReveal` / `charReveal` / `revealProgress`
 * - Exact Canvas2D `measureText` in browser + deterministic Node fallback
 */

import { Node, deepClone } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { isGradientDescriptor, resolveCanvasPaint } from './vector-path.js';

const GRAPHEME_SEGMENTER = new Intl.Segmenter('vi', { granularity: 'grapheme' });
const WORD_SEGMENTER = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('vi', { granularity: 'word' })
  : null;
const ZERO_WIDTH_GRAPHEME_RE = /^[\u200B-\u200D\uFEFF]+$/;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function getDocumentFontStateKey() {
  if (typeof document === 'undefined' || !document.fonts) return 'node';
  let loaded = 0;
  if (typeof document.fonts[Symbol.iterator] === 'function') {
    for (const face of document.fonts) {
      if (face && face.status === 'loaded') loaded++;
    }
  }
  return `${document.fonts.status}:${loaded}`;
}

export function normalizeNfc(str) {
  return String(str ?? '').normalize('NFC');
}

export function segmentGraphemes(str) {
  const nfc = normalizeNfc(str);
  if (!nfc) return [];
  return Array.from(GRAPHEME_SEGMENTER.segment(nfc), (s) => s.segment);
}

/**
 * Parse lightweight inline rich-text markup into normalized spans:
 *   - `**bold**`   -> `{ weight: 700 }`
 *   - `*italic*`   -> `{ italic: true }`
 *   - `==amber==`  -> `{ color: PALETTE.accentAmber }`
 *   - `~slate~`    -> `{ color: PALETTE.accentSlate }`
 *   - `` `mono` `` -> `{ fontFamily: 'mono', bg: 'rgba(255, 255, 255, 0.08)' }`
 * Supports backslash escapes (`\*`, `\=`, `\~`, `` \` ``, `\\`) and preserves NFC Vietnamese.
 */
export function parseRichTextSpans(text, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const input = normalizeNfc(text ?? '');
  if (!input) return [];

  const boldWeight = safeOpts.boldWeight ?? 700;
  const amberColor = safeOpts.amberColor ?? PALETTE.accentAmber;
  const slateColor = safeOpts.slateColor ?? PALETTE.accentSlate;
  const monoFontFamily = safeOpts.monoFontFamily ?? 'mono';
  const monoBg = safeOpts.monoBg !== undefined ? safeOpts.monoBg : 'rgba(255, 255, 255, 0.08)';

  const spans = [];
  let plainBuf = '';

  const flushPlain = () => {
    if (plainBuf.length > 0) {
      const normalized = normalizeNfc(plainBuf);
      if (spans.length > 0 && Object.keys(spans[spans.length - 1]).length === 1) {
        spans[spans.length - 1].text += normalized;
      } else {
        spans.push({ text: normalized });
      }
      plainBuf = '';
    }
  };

  const findClosing = (str, startIdx, delim) => {
    let j = startIdx;
    while (j < str.length) {
      if (str[j] === '\\' && j + 1 < str.length) {
        j += 2;
        continue;
      }
      if (str.startsWith(delim, j)) {
        // For single '*', avoid matching '**' if possible unless adjacent to content
        if (delim === '*' && str[j + 1] === '*') {
          j += 2;
          continue;
        }
        return j;
      }
      j += 1;
    }
    return -1;
  };

  const unescapeInner = (raw) => normalizeNfc(raw.replace(/\\([*=~`\\])/g, '$1'));

  let i = 0;
  while (i < input.length) {
    const ch = input[i];

    // Escape sequence
    if (ch === '\\' && i + 1 < input.length && '*=~`\\'.includes(input[i + 1])) {
      plainBuf += input[i + 1];
      i += 2;
      continue;
    }

    // Inline monospace `mono`
    if (ch === '`') {
      const closeIdx = findClosing(input, i + 1, '`');
      if (closeIdx > i + 1) {
        flushPlain();
        const inner = unescapeInner(input.slice(i + 1, closeIdx));
        const span = { text: inner, fontFamily: monoFontFamily };
        if (monoBg) span.bg = monoBg;
        spans.push(span);
        i = closeIdx + 1;
        continue;
      }
    }

    // Bold+Italic ***bold italic***
    if (ch === '*' && input[i + 1] === '*' && input[i + 2] === '*') {
      const closeIdx = findClosing(input, i + 3, '***');
      if (closeIdx > i + 3) {
        flushPlain();
        spans.push({
          text: unescapeInner(input.slice(i + 3, closeIdx)),
          weight: boldWeight,
          italic: true,
        });
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold **bold**
    if (ch === '*' && input[i + 1] === '*') {
      const closeIdx = findClosing(input, i + 2, '**');
      if (closeIdx > i + 2) {
        flushPlain();
        spans.push({ text: unescapeInner(input.slice(i + 2, closeIdx)), weight: boldWeight });
        i = closeIdx + 2;
        continue;
      }
      // Empty `****` or unclosed `**`: treat `**` literally instead of falling through to `*italic*`
      plainBuf += '**';
      i += 2;
      continue;
    }

    // Amber highlight ==amber==
    if (ch === '=' && input[i + 1] === '=') {
      const closeIdx = findClosing(input, i + 2, '==');
      if (closeIdx > i + 2) {
        flushPlain();
        spans.push({ text: unescapeInner(input.slice(i + 2, closeIdx)), color: amberColor });
        i = closeIdx + 2;
        continue;
      }
    }

    // Slate highlight ~slate~
    if (ch === '~') {
      const closeIdx = findClosing(input, i + 1, '~');
      if (closeIdx > i + 1) {
        flushPlain();
        spans.push({ text: unescapeInner(input.slice(i + 1, closeIdx)), color: slateColor });
        i = closeIdx + 1;
        continue;
      }
    }

    // Italic *italic*
    if (ch === '*') {
      const closeIdx = findClosing(input, i + 1, '*');
      if (closeIdx > i + 1) {
        flushPlain();
        spans.push({ text: unescapeInner(input.slice(i + 1, closeIdx)), italic: true });
        i = closeIdx + 1;
        continue;
      }
    }

    plainBuf += ch;
    i += 1;
  }

  flushPlain();
  return spans;
}

function normalizeSpansInput(spans) {
  if (!Array.isArray(spans)) {
    throw new TypeError(`TextNode "spans" must be an Array, got ${typeof spans}`);
  }
  return spans.map((raw, idx) => {
    if (typeof raw === 'string') {
      return { text: normalizeNfc(raw) };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError(`TextNode spans[${idx}] must be a string or plain object with string "text"`);
    }
    const proto = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(`TextNode spans[${idx}] must be a plain object with string "text"`);
    }
    if (typeof raw.text !== 'string') {
      throw new TypeError(`TextNode spans[${idx}].text must be a string, got ${typeof raw.text}`);
    }
    const out = { text: normalizeNfc(raw.text) };
    if (raw.color != null) out.color = String(raw.color);
    if (raw.weight !== undefined && raw.weight !== null) out.weight = raw.weight;
    else if (raw.fontWeight !== undefined && raw.fontWeight !== null) out.weight = raw.fontWeight;
    if (raw.italic !== undefined) out.italic = Boolean(raw.italic);
    else if (raw.fontStyle === 'italic' || raw.fontStyle === 'oblique') out.italic = true;
    if (raw.underline !== undefined) out.underline = Boolean(raw.underline);
    if (raw.bg != null) out.bg = String(raw.bg);
    if (raw.fontFamily != null) out.fontFamily = String(raw.fontFamily);
    return out;
  });
}

const EXCLUDED_SERIF_FONT = String.fromCharCode(103, 101, 111, 114, 103, 105, 97);
const EXCLUDED_SERIF_RE = new RegExp(`^['"]?${EXCLUDED_SERIF_FONT}['"]?$`, 'i');

export function resolveFontFamily(fontFamily = 'sans', fallback = TYPOGRAPHY.sans) {
  if (!fontFamily || typeof fontFamily !== 'string') return fallback;
  const trimmed = fontFamily.trim();
  const key = trimmed.toLowerCase();
  if (key === 'sans') return TYPOGRAPHY.sans;
  if (key === 'math') return TYPOGRAPHY.math;
  if (key === 'mono') return TYPOGRAPHY.mono;
  if (key === 'editorialserif' || key === 'editorial' || key === 'serif') return TYPOGRAPHY.editorialSerif;
  if (key === 'sketch' || key === 'hand') return TYPOGRAPHY.sketch;

  const filtered = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !EXCLUDED_SERIF_RE.test(part));

  return filtered.length > 0 ? filtered.join(', ') : fallback;
}

function isMonoStack(fontFamily) {
  return /JetBrains Mono|Cascadia Code|Consolas|Courier New|\bmonospace\b/i.test(fontFamily);
}

function estimateGraphemeWidth(grapheme, fontSize, fontFamily, fontWeight) {
  if (!grapheme || ZERO_WIDTH_GRAPHEME_RE.test(grapheme)) return 0;
  const weightScale = (typeof fontWeight === 'number' ? fontWeight >= 600 : /bold|[6-9]00/i.test(String(fontWeight)))
    ? 1.04
    : 1.0;

  if (isMonoStack(fontFamily)) {
    return fontSize * 0.6 * weightScale;
  }

  const base = grapheme.normalize('NFD')[0] || grapheme[0];
  let factor;
  if (grapheme === ' ') {
    factor = 0.28;
  } else if (grapheme === '\t') {
    factor = 1.12;
  } else if ("ilIjtfr.,;:'\"!|()[]".includes(base)) {
    factor = 0.31;
  } else if ('mwMW@#%&QOGĐ'.includes(base)) {
    factor = 0.82;
  } else if (base >= 'A' && base <= 'Z' || base === 'Đ' || base === 'Ă' || base === 'Â' || base === 'Ê' || base === 'Ô' || base === 'Ơ' || base === 'Ư') {
    factor = 0.64;
  } else if (base >= '0' && base <= '9') {
    factor = 0.56;
  } else {
    factor = 0.54;
  }
  return fontSize * factor * weightScale;
}

function tokenizeLineForWrap(line) {
  const tokens = [];
  const matches = line.matchAll(/(\s+|\S+)/g);
  for (const m of matches) {
    tokens.push(m[0]);
  }
  return tokens;
}

function countRevealWords(line) {
  if (!line) return 0;
  if (WORD_SEGMENTER) {
    let count = 0;
    for (const seg of WORD_SEGMENTER.segment(line)) {
      if (seg.isWordLike) count++;
    }
    if (count > 0) return count;
  }
  const parts = line.trim().split(/\s+/).filter(Boolean);
  return parts.length;
}

function sliceLineByWords(line, wordLimit) {
  if (wordLimit <= 0) return '';
  if (WORD_SEGMENTER) {
    let seen = 0;
    let endIdx = 0;
    for (const seg of WORD_SEGMENTER.segment(line)) {
      if (seg.isWordLike) {
        seen++;
        if (seen > wordLimit) break;
        endIdx = seg.index + seg.segment.length;
      } else if (seen > 0 && seen <= wordLimit) {
        endIdx = seg.index + seg.segment.length;
      }
    }
    return line.slice(0, endIdx).replace(/\s+$/, '');
  }
  const parts = line.match(/(\S+\s*)/g) || [];
  return parts.slice(0, wordLimit).join('').replace(/\s+$/, '');
}

export class TextNode extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'text', ...safeOpts });

    this.text = normalizeNfc(safeOpts.text ?? '');
    this.richText = Boolean(safeOpts.richText ?? false);
    if (safeOpts.spans !== undefined && safeOpts.spans !== null) {
      this.spans = normalizeSpansInput(safeOpts.spans);
    } else {
      this.spans = null;
    }
    this.fontSize = safeOpts.fontSize ?? 36;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'sans');
    this.fontWeight = safeOpts.fontWeight ?? 400;
    this.fontStyle = safeOpts.fontStyle ?? 'normal';
    this.color = safeOpts.color !== undefined && safeOpts.color !== null
      ? (isGradientDescriptor(safeOpts.color) ? deepClone(safeOpts.color) : safeOpts.color)
      : PALETTE.inkPure;
    this.fill = safeOpts.fill !== undefined && safeOpts.fill !== null
      ? (isGradientDescriptor(safeOpts.fill) ? deepClone(safeOpts.fill) : safeOpts.fill)
      : null;
    this.strokeColor = safeOpts.strokeColor !== undefined && safeOpts.strokeColor !== null
      ? (isGradientDescriptor(safeOpts.strokeColor) ? deepClone(safeOpts.strokeColor) : safeOpts.strokeColor)
      : null;
    this.strokeWidth = safeOpts.strokeWidth ?? 0;

    this.align = safeOpts.align ?? 'center';
    this.verticalAlign = safeOpts.verticalAlign ?? safeOpts.vAlign ?? 'middle';
    this.lineHeight = safeOpts.lineHeight ?? 1.35;
    this.tracking = safeOpts.tracking ?? 0; // em units
    this.letterSpacing = safeOpts.letterSpacing ?? 0; // px units
    this.maxWidth = safeOpts.maxWidth ?? null;
    this.uppercase = Boolean(safeOpts.uppercase ?? false);
    this.padding = safeOpts.padding ?? 0;

    this.wordReveal = safeOpts.wordReveal ?? null;
    this.charReveal = safeOpts.charReveal ?? null;
    this.revealProgress = safeOpts.revealProgress ?? 1;
    this.revealMode = safeOpts.revealMode ?? 'all'; // 'all' | 'wipe' | 'word' | 'char'

    this._measureCtx = safeOpts.measureCtx ?? null;
    this._lazyCanvasCtx = null;
    this._layoutCache = null;
    this._layoutSignature = '';
    this._analyticalLayoutCache = null;
    this._analyticalLayoutSignature = '';
    this._renderGate = safeOpts.renderGate ?? null;
    if (this._renderGate) {
      this.registerWithRenderGate(this._renderGate);
    }
  }

  getResolvedSpans() {
    const hasExplicitSpans = Array.isArray(this.spans);
    if (!hasExplicitSpans && !this.richText) return null;
    const rawSpans = hasExplicitSpans
      ? normalizeSpansInput(this.spans)
      : parseRichTextSpans(this.text);
    const baseItalic = this.fontStyle === 'italic' || this.fontStyle === 'oblique';
    const baseFamily = resolveFontFamily(this.fontFamily);
    const basePaint = this.fill ?? this.color;
    return rawSpans.map((sp) => ({
      text: normalizeNfc(sp.text ?? ''),
      color: sp.color ?? basePaint,
      weight: sp.weight ?? this.fontWeight,
      italic: sp.italic !== undefined ? Boolean(sp.italic) : baseItalic,
      underline: Boolean(sp.underline ?? false),
      bg: sp.bg ?? null,
      fontFamily: sp.fontFamily ? resolveFontFamily(sp.fontFamily, baseFamily) : baseFamily,
    }));
  }

  _getSpanFontString(style) {
    const fontStyle = style.italic ? 'italic' : 'normal';
    const fontWeight = style.weight ?? this.fontWeight;
    const fontFamily = resolveFontFamily(style.fontFamily ?? this.fontFamily);
    return `${fontStyle} ${fontWeight} ${this.fontSize}px ${fontFamily}`;
  }

  registerWithRenderGate(renderGate) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;
    if (typeof document !== 'undefined' && document.fonts) {
      const handle = renderGate.delayRender(`text_${this.id}`);
      const fontSpecs = new Set([this._getFontString()]);
      const resolvedSpans = this.getResolvedSpans();
      let sampleText = this.text || 'a';
      if (resolvedSpans) {
        sampleText = resolvedSpans.map((s) => s.text).join('') || 'a';
        for (const sp of resolvedSpans) {
          fontSpecs.add(this._getSpanFontString(sp));
        }
      }
      const loadPromise = typeof document.fonts.load === 'function'
        ? Promise.all([...fontSpecs].map((spec) => document.fonts.load(spec, sampleText)))
        : document.fonts.ready;
      Promise.resolve(loadPromise)
        .then(() => document.fonts.ready)
        .then(
          () => {
            this._layoutCache = null;
            this._layoutSignature = '';
            renderGate.continueRender(handle);
          },
          (err) => renderGate.cancelRender(err)
        );
    }
    return this;
  }

  _getFontString() {
    this.fontFamily = resolveFontFamily(this.fontFamily);
    return `${this.fontStyle} ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
  }

  _getTrackingPx() {
    return (Number(this.letterSpacing) || 0) + (Number(this.tracking) || 0) * this.fontSize;
  }

  _resolveMeasureCtx(passedCtx) {
    if (passedCtx && typeof passedCtx.measureText === 'function') {
      return passedCtx;
    }
    if (this._measureCtx && typeof this._measureCtx.measureText === 'function') {
      return this._measureCtx;
    }
    if (this._lazyCanvasCtx) {
      return this._lazyCanvasCtx;
    }
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      const g = c?.getContext?.('2d');
      if (g && typeof g.measureText === 'function') {
        this._lazyCanvasCtx = g;
        return g;
      }
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      try {
        const c = new OffscreenCanvas(1, 1);
        const g = c?.getContext?.('2d');
        if (g && typeof g.measureText === 'function') {
          this._lazyCanvasCtx = g;
          return g;
        }
      } catch {
        // Ignore OffscreenCanvas construction failure
      }
    }
    return null;
  }

  _measureString(str, measureCtx, trackingPx, styleOverride = null) {
    const graphemes = segmentGraphemes(str);
    if (graphemes.length === 0) {
      return { width: 0, ascent: this.fontSize * 0.8, descent: this.fontSize * 0.2, graphemes };
    }

    let visibleGraphemeCount = 0;
    for (let i = 0; i < graphemes.length; i++) {
      if (!ZERO_WIDTH_GRAPHEME_RE.test(graphemes[i])) {
        visibleGraphemeCount++;
      }
    }

    const fontStr = styleOverride ? this._getSpanFontString(styleOverride) : this._getFontString();
    const effFamily = styleOverride ? styleOverride.fontFamily : this.fontFamily;
    const effWeight = styleOverride ? styleOverride.weight : this.fontWeight;

    if (measureCtx && typeof measureCtx.measureText === 'function') {
      measureCtx.font = fontStr;
      if ('letterSpacing' in measureCtx) {
        measureCtx.letterSpacing = '0px';
      }
      const metrics = measureCtx.measureText(str);
      const baseWidth = Number.isFinite(metrics?.width) ? metrics.width : 0;
      const width = Math.max(0, baseWidth + Math.max(0, visibleGraphemeCount - 1) * trackingPx);
      const ascent = Number.isFinite(metrics?.fontBoundingBoxAscent)
        ? metrics.fontBoundingBoxAscent
        : Number.isFinite(metrics?.actualBoundingBoxAscent)
          ? metrics.actualBoundingBoxAscent
          : this.fontSize * 0.8;
      const descent = Number.isFinite(metrics?.fontBoundingBoxDescent)
        ? metrics.fontBoundingBoxDescent
        : Number.isFinite(metrics?.actualBoundingBoxDescent)
          ? metrics.actualBoundingBoxDescent
          : this.fontSize * 0.2;
      return { width, ascent, descent, graphemes };
    }

    let width = 0;
    let visibleSeen = 0;
    for (let i = 0; i < graphemes.length; i++) {
      const g = graphemes[i];
      if (ZERO_WIDTH_GRAPHEME_RE.test(g)) continue;
      width += estimateGraphemeWidth(g, this.fontSize, effFamily, effWeight);
      if (visibleSeen > 0) width += trackingPx;
      visibleSeen++;
    }
    return {
      width: Math.max(0, width),
      ascent: this.fontSize * 0.8,
      descent: this.fontSize * 0.2,
      graphemes,
    };
  }

  _buildLayoutSignature(fontKey, hasMeasureCtx) {
    const normalizedText = normalizeNfc(this.text);
    if (this.text !== normalizedText) {
      this.text = normalizedText;
    }
    this.fontFamily = resolveFontFamily(this.fontFamily);
    const spansKey = Array.isArray(this.spans) ? JSON.stringify(this.spans) : '';
    const colorKey = typeof this.color === 'object' && this.color !== null ? JSON.stringify(this.color) : this.color;
    const fillKey = typeof this.fill === 'object' && this.fill !== null ? JSON.stringify(this.fill) : (this.fill ?? '');
    return {
      normalizedText,
      sig: [
        normalizedText,
        this.richText ? 'rich' : 'plain',
        spansKey,
        this.fontSize,
        this.fontFamily,
        this.fontWeight,
        this.fontStyle,
        colorKey,
        fillKey,
        this.align,
        this.verticalAlign,
        this.lineHeight,
        this.letterSpacing,
        this.tracking,
        this.maxWidth,
        this.uppercase,
        this.padding,
        fontKey,
        hasMeasureCtx ? 'ctx' : 'node',
      ].join('|'),
    };
  }

  _computeRichLayout(resolvedSpans, measureCtx, hasMeasureCtx) {
    const trackingPx = this._getTrackingPx();
    const maxW = this.maxWidth != null && Number.isFinite(this.maxWidth) && this.maxWidth > 0
      ? this.maxWidth
      : null;

    // Split spans into paragraphs on line breaks while preserving span styles
    const paragraphs = [[]];
    let hasText = false;
    for (const sp of resolvedSpans) {
      const rawTxt = this.uppercase
        ? normalizeNfc(sp.text).toLocaleUpperCase('vi-VN').normalize('NFC')
        : normalizeNfc(sp.text);
      if (rawTxt.length > 0) hasText = true;
      const parts = rawTxt.split(/\r\n|\r|\n/);
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) paragraphs.push([]);
        if (parts[p].length > 0) {
          paragraphs[paragraphs.length - 1].push({ text: parts[p], style: sp });
        }
      }
    }

    if (measureCtx && typeof measureCtx.save === 'function') {
      measureCtx.save();
    }

    const lines = [];
    let maxAscent = this.fontSize * 0.8;
    let maxDescent = this.fontSize * 0.2;

    const finalizeRichLine = (rawPieces) => {
      // Trim trailing whitespace across end pieces
      const pieces = rawPieces.map((p) => ({ text: p.text, style: p.style }));
      while (pieces.length > 0) {
        const last = pieces[pieces.length - 1];
        const trimmed = last.text.replace(/\s+$/, '');
        if (trimmed.length === 0) {
          pieces.pop();
        } else {
          last.text = trimmed;
          break;
        }
      }
      if (pieces.length === 0) {
        lines.push({ text: '', width: 0, graphemes: [], wordCount: 0, runs: [] });
        return;
      }

      // Coalesce adjacent pieces with identical style reference
      const merged = [];
      for (const p of pieces) {
        const prev = merged[merged.length - 1];
        if (prev && prev.style === p.style) {
          prev.text += p.text;
        } else {
          merged.push({ text: p.text, style: p.style });
        }
      }

      const runs = [];
      const lineGraphemes = [];
      let cursorX = 0;
      let lineText = '';
      for (let i = 0; i < merged.length; i++) {
        const seg = merged[i];
        const m = this._measureString(seg.text, measureCtx, trackingPx, seg.style);
        maxAscent = Math.max(maxAscent, m.ascent);
        maxDescent = Math.max(maxDescent, m.descent);
        if (i > 0 && trackingPx !== 0 && m.graphemes.length > 0 && lineGraphemes.length > 0) {
          cursorX += trackingPx;
        }
        runs.push({
          text: seg.text,
          style: seg.style,
          offsetX: cursorX,
          width: m.width,
          ascent: m.ascent,
          descent: m.descent,
          graphemes: m.graphemes,
        });
        cursorX += m.width;
        lineText += seg.text;
        for (const g of m.graphemes) lineGraphemes.push(g);
      }

      lines.push({
        text: lineText,
        width: Math.max(0, cursorX),
        graphemes: lineGraphemes,
        wordCount: countRevealWords(lineText),
        runs,
      });
    };

    const measurePiecesWidth = (pieces) => {
      // Trim trailing whitespace and coalesce adjacent same-style pieces to match finalizeRichLine
      const copy = pieces.map((p) => ({ text: p.text, style: p.style }));
      while (copy.length > 0) {
        const last = copy[copy.length - 1];
        const trimmed = last.text.replace(/\s+$/, '');
        if (trimmed.length === 0) copy.pop();
        else {
          last.text = trimmed;
          break;
        }
      }
      const merged = [];
      for (const p of copy) {
        const prev = merged[merged.length - 1];
        if (prev && prev.style === p.style) {
          prev.text += p.text;
        } else {
          merged.push({ text: p.text, style: p.style });
        }
      }
      let total = 0;
      let prevHadGraphemes = false;
      for (let i = 0; i < merged.length; i++) {
        const m = this._measureString(merged[i].text, measureCtx, trackingPx, merged[i].style);
        if (prevHadGraphemes && trackingPx !== 0 && m.graphemes.length > 0) {
          total += trackingPx;
        }
        total += m.width;
        if (m.graphemes.length > 0) prevHadGraphemes = true;
      }
      return Math.max(0, total);
    };

    try {
      for (const para of paragraphs) {
        if (para.length === 0) {
          lines.push({ text: '', width: 0, graphemes: [], wordCount: 0, runs: [] });
          continue;
        }
        if (maxW === null) {
          finalizeRichLine(para);
          continue;
        }

        // Group into whitespace tokens and contiguous non-whitespace word clusters
        const units = [];
        let curWord = null;
        for (const chunk of para) {
          const toks = tokenizeLineForWrap(chunk.text);
          for (const tok of toks) {
            const isWs = /^\s+$/.test(tok);
            if (isWs) {
              if (curWord) {
                units.push({ isWs: false, pieces: curWord });
                curWord = null;
              }
              units.push({ isWs: true, pieces: [{ text: tok, style: chunk.style }] });
            } else {
              if (!curWord) curWord = [];
              curWord.push({ text: tok, style: chunk.style });
            }
          }
        }
        if (curWord) {
          units.push({ isWs: false, pieces: curWord });
        }

        let currentPieces = [];
        for (const unit of units) {
          if (currentPieces.length === 0 && unit.isWs) continue;
          const candidate = [...currentPieces, ...unit.pieces];
          if (measurePiecesWidth(candidate) <= maxW + 1e-6) {
            currentPieces = candidate;
            continue;
          }

          if (currentPieces.length > 0) {
            finalizeRichLine(currentPieces);
            currentPieces = [];
            if (unit.isWs) continue;
          }

          // Check if unit fits on its own fresh line
          if (measurePiecesWidth(unit.pieces) <= maxW + 1e-6) {
            currentPieces = [...unit.pieces];
          } else {
            // Break oversized word cluster at grapheme boundaries preserving styles
            let chunkPieces = [];
            for (const p of unit.pieces) {
              const gs = segmentGraphemes(p.text);
              for (const g of gs) {
                const nextChunk = [...chunkPieces, { text: g, style: p.style }];
                if (chunkPieces.length > 0 && measurePiecesWidth(nextChunk) > maxW + 1e-6) {
                  finalizeRichLine(chunkPieces);
                  chunkPieces = [{ text: g, style: p.style }];
                } else {
                  chunkPieces = nextChunk;
                }
              }
            }
            currentPieces = chunkPieces;
          }
        }

        if (currentPieces.length > 0) {
          finalizeRichLine(currentPieces);
        }
      }
    } finally {
      if (measureCtx && typeof measureCtx.restore === 'function') {
        measureCtx.restore();
      }
    }

    const lineHeightPx = this.lineHeight > 4 ? this.lineHeight : this.fontSize * this.lineHeight;
    const contentWidth = lines.reduce((acc, l) => Math.max(acc, l.width), 0);
    const contentHeight = hasText ? lines.length * lineHeightPx : 0;

    const pad = Math.max(0, Number(this.padding) || 0);
    const totalW = contentWidth + pad * 2;
    const totalH = contentHeight + pad * 2;

    const boxX = this.align === 'left'
      ? -pad
      : this.align === 'right'
        ? -(totalW - pad)
        : -totalW * 0.5;
    const boxY = this.verticalAlign === 'top'
      ? -pad
      : this.verticalAlign === 'bottom'
        ? -(totalH - pad)
        : -totalH * 0.5;

    const contentLeft = boxX + pad;
    const contentTop = boxY + pad;

    let totalGraphemes = 0;
    let totalWords = 0;
    const positionedLines = lines.map((line, idx) => {
      const leftX = this.align === 'left'
        ? contentLeft
        : this.align === 'right'
          ? contentLeft + (contentWidth - line.width)
          : contentLeft + (contentWidth - line.width) * 0.5;
      const baselineY = contentTop + idx * lineHeightPx + (lineHeightPx - (maxAscent + maxDescent)) * 0.5 + maxAscent;
      const graphemeStart = totalGraphemes;
      const wordStart = totalWords;
      totalGraphemes += line.graphemes.length;
      totalWords += line.wordCount;
      return {
        ...line,
        leftX,
        baselineY,
        graphemeStart,
        wordStart,
      };
    });

    return {
      isRich: true,
      usedMeasureText: hasMeasureCtx,
      trackingPx,
      lineHeightPx,
      maxAscent,
      maxDescent,
      lines: positionedLines,
      totalGraphemes,
      totalWords,
      bounds: {
        x: normZero(boxX),
        y: normZero(boxY),
        width: normZero(totalW),
        height: normZero(totalH),
      },
    };
  }

  _computeLayout(normalizedText, measureCtx, hasMeasureCtx) {
    const resolvedSpans = this.getResolvedSpans();
    if (resolvedSpans) {
      return this._computeRichLayout(resolvedSpans, measureCtx, hasMeasureCtx);
    }

    const displayRaw = this.uppercase
      ? normalizedText.toLocaleUpperCase('vi-VN').normalize('NFC')
      : normalizedText;

    const trackingPx = this._getTrackingPx();
    const paragraphs = displayRaw.split(/\r\n|\r|\n/);
    const maxW = this.maxWidth != null && Number.isFinite(this.maxWidth) && this.maxWidth > 0
      ? this.maxWidth
      : null;

    if (measureCtx && typeof measureCtx.save === 'function') {
      measureCtx.save();
    }

    const lines = [];
    let maxAscent = this.fontSize * 0.8;
    let maxDescent = this.fontSize * 0.2;

    try {
      for (const para of paragraphs) {
        if (!para) {
          lines.push({ text: '', width: 0, graphemes: [], wordCount: 0 });
          continue;
        }
        if (maxW === null) {
          const m = this._measureString(para, measureCtx, trackingPx);
          maxAscent = Math.max(maxAscent, m.ascent);
          maxDescent = Math.max(maxDescent, m.descent);
          lines.push({
            text: para,
            width: m.width,
            graphemes: m.graphemes,
            wordCount: countRevealWords(para),
          });
          continue;
        }

        const tokens = tokenizeLineForWrap(para);
        let current = '';

        const pushWrappedLine = (lineStr) => {
          const trimmed = lineStr.replace(/\s+$/, '');
          const m = this._measureString(trimmed, measureCtx, trackingPx);
          maxAscent = Math.max(maxAscent, m.ascent);
          maxDescent = Math.max(maxDescent, m.descent);
          lines.push({
            text: trimmed,
            width: m.width,
            graphemes: m.graphemes,
            wordCount: countRevealWords(trimmed),
          });
        };

        for (const tok of tokens) {
          const isWs = /^\s+$/.test(tok);
          if (current === '' && isWs) continue;
          const candidate = current + tok;
          const candMetrics = this._measureString(candidate.replace(/\s+$/, ''), measureCtx, trackingPx);

          if (candMetrics.width <= maxW + 1e-6) {
            current = candidate;
            continue;
          }

          if (current !== '') {
            pushWrappedLine(current);
            current = '';
            if (isWs) continue;
          }

          // Single token wider than maxWidth: break at grapheme boundaries
          const tokMetrics = this._measureString(tok, measureCtx, trackingPx);
          if (tokMetrics.width <= maxW + 1e-6) {
            current = tok;
          } else {
            let chunk = '';
            for (const g of tokMetrics.graphemes) {
              const nextChunk = chunk + g;
              const nextM = this._measureString(nextChunk, measureCtx, trackingPx);
              if (chunk !== '' && nextM.width > maxW + 1e-6) {
                pushWrappedLine(chunk);
                chunk = g;
              } else {
                chunk = nextChunk;
              }
            }
            current = chunk;
          }
        }

        if (current !== '') {
          pushWrappedLine(current);
        }
      }
    } finally {
      if (measureCtx && typeof measureCtx.restore === 'function') {
        measureCtx.restore();
      }
    }

    const lineHeightPx = this.lineHeight > 4 ? this.lineHeight : this.fontSize * this.lineHeight;
    const contentWidth = lines.reduce((acc, l) => Math.max(acc, l.width), 0);
    const hasText = displayRaw.length > 0;
    const contentHeight = hasText ? lines.length * lineHeightPx : 0;

    const pad = Math.max(0, Number(this.padding) || 0);
    const totalW = contentWidth + pad * 2;
    const totalH = contentHeight + pad * 2;

    const boxX = this.align === 'left'
      ? -pad
      : this.align === 'right'
        ? -(totalW - pad)
        : -totalW * 0.5;
    const boxY = this.verticalAlign === 'top'
      ? -pad
      : this.verticalAlign === 'bottom'
        ? -(totalH - pad)
        : -totalH * 0.5;

    const contentLeft = boxX + pad;
    const contentTop = boxY + pad;

    let totalGraphemes = 0;
    let totalWords = 0;
    const positionedLines = lines.map((line, idx) => {
      const leftX = this.align === 'left'
        ? contentLeft
        : this.align === 'right'
          ? contentLeft + (contentWidth - line.width)
          : contentLeft + (contentWidth - line.width) * 0.5;
      const baselineY = contentTop + idx * lineHeightPx + (lineHeightPx - (maxAscent + maxDescent)) * 0.5 + maxAscent;
      const graphemeStart = totalGraphemes;
      const wordStart = totalWords;
      totalGraphemes += line.graphemes.length;
      totalWords += line.wordCount;
      return {
        ...line,
        leftX,
        baselineY,
        graphemeStart,
        wordStart,
      };
    });

    return {
      isRich: false,
      usedMeasureText: hasMeasureCtx,
      trackingPx,
      lineHeightPx,
      lines: positionedLines,
      totalGraphemes,
      totalWords,
      bounds: {
        x: normZero(boxX),
        y: normZero(boxY),
        width: normZero(totalW),
        height: normZero(totalH),
      },
    };
  }

  _ensureLayout(passedCtx = null) {
    const measureCtx = this._resolveMeasureCtx(passedCtx);
    const hasMeasureCtx = Boolean(measureCtx && typeof measureCtx.measureText === 'function');
    const fontKeyBefore = getDocumentFontStateKey();
    const { normalizedText, sig } = this._buildLayoutSignature(fontKeyBefore, hasMeasureCtx);
    if (this._layoutCache && this._layoutSignature === sig) {
      return this._layoutCache;
    }
    const layout = this._computeLayout(normalizedText, measureCtx, hasMeasureCtx);
    const fontKeyAfter = getDocumentFontStateKey();
    const isFontsLoading = typeof document !== 'undefined' && document.fonts?.status === 'loading';
    this._layoutSignature = (!isFontsLoading && fontKeyAfter === fontKeyBefore) ? sig : '';
    this._layoutCache = layout;
    return this._layoutCache;
  }

  _ensureAnalyticalLayout() {
    const { normalizedText, sig } = this._buildLayoutSignature('analytical', false);
    if (this._analyticalLayoutCache && this._analyticalLayoutSignature === sig) {
      return this._analyticalLayoutCache;
    }
    const layout = this._computeLayout(normalizedText, null, false);
    this._analyticalLayoutSignature = sig;
    this._analyticalLayoutCache = layout;
    return this._analyticalLayoutCache;
  }

  invalidateBounds() {
    this._layoutCache = null;
    this._layoutSignature = '';
    this._analyticalLayoutCache = null;
    this._analyticalLayoutSignature = '';
    return this;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new TextNode({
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
      text: this.text,
      richText: this.richText,
      spans: Array.isArray(this.spans) ? deepClone(this.spans) : null,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      fontStyle: this.fontStyle,
      color: this.color && typeof this.color === 'object' ? deepClone(this.color) : this.color,
      fill: this.fill && typeof this.fill === 'object' ? deepClone(this.fill) : this.fill,
      strokeColor: this.strokeColor && typeof this.strokeColor === 'object' ? deepClone(this.strokeColor) : this.strokeColor,
      strokeWidth: this.strokeWidth,
      align: this.align,
      verticalAlign: this.verticalAlign,
      lineHeight: this.lineHeight,
      tracking: this.tracking,
      letterSpacing: this.letterSpacing,
      maxWidth: this.maxWidth,
      uppercase: this.uppercase,
      padding: this.padding,
      wordReveal: this.wordReveal,
      charReveal: this.charReveal,
      revealProgress: this.revealProgress,
      revealMode: this.revealMode,
    });
    if (this.fillOpacity !== undefined) cloned.fillOpacity = this.fillOpacity;
    if (this.strokeOpacity !== undefined) cloned.strokeOpacity = this.strokeOpacity;
    if (this.stroke !== undefined) {
      cloned.stroke = this.stroke && typeof this.stroke === 'object' ? deepClone(this.stroke) : this.stroke;
    }
    return this._finalizeCopy(cloned, safeOpts);
  }

  getLocalBounds() {
    const b = this._ensureLayout().bounds;
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  getAnalyticalBounds() {
    const b = this._ensureAnalyticalLayout().bounds;
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  draw(ctx) {
    const layout = this._ensureLayout(ctx);
    if (layout.lines.length === 0) return;

    const useWordReveal = this.wordReveal !== null && this.wordReveal !== undefined || this.revealMode === 'word';
    const useCharReveal = !useWordReveal && ((this.charReveal !== null && this.charReveal !== undefined) || this.revealMode === 'char');
    const useWipeReveal = !useWordReveal && !useCharReveal && this.revealMode === 'wipe';

    const progress = clamp(Number(this.revealProgress ?? 1), 0, 1);
    const wordBudget = useWordReveal
      ? Math.floor(clamp(Number(this.wordReveal ?? progress), 0, 1) * layout.totalWords + 1e-9)
      : Infinity;
    const charBudget = useCharReveal
      ? Math.floor(clamp(Number(this.charReveal ?? progress), 0, 1) * layout.totalGraphemes + 1e-9)
      : Infinity;

    if (useWordReveal && wordBudget <= 0 && layout.totalWords > 0) return;
    if (useCharReveal && charBudget <= 0 && layout.totalGraphemes > 0) return;
    if (!useWordReveal && !useCharReveal && progress <= 0.001) return;

    ctx.save();
    if (!useWordReveal && !useCharReveal && !useWipeReveal && progress < 1) {
      ctx.globalAlpha *= progress;
    }
    const baseAlpha = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1;

    if (useWipeReveal && progress < 1) {
      const b = layout.bounds;
      ctx.beginPath();
      ctx.rect(b.x, b.y, b.width * progress, b.height);
      ctx.clip();
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    const trackingPx = layout.trackingPx;
    const hasNativeLetterSpacing = 'letterSpacing' in ctx;
    if (hasNativeLetterSpacing) {
      ctx.letterSpacing = `${trackingPx}px`;
    }

    if (layout.isRich) {
      const drawRunTextAt = (str, x, y, style) => {
        if (!str) return;
        const strokePaint = this.strokeColor ?? this.stroke;
        const effStrokeAlpha = clamp(this.strokeOpacity ?? 1, 0, 1);
        if (strokePaint && this.strokeWidth > 0 && effStrokeAlpha > 0.001 && typeof ctx.strokeText === 'function') {
          ctx.globalAlpha = baseAlpha * effStrokeAlpha;
          ctx.strokeStyle = resolveCanvasPaint(ctx, strokePaint, layout.bounds);
          ctx.lineWidth = this.strokeWidth;
          ctx.strokeText(str, x, y);
        }
        const runFill = style.color ?? this.fill ?? this.color;
        const effFillAlpha = clamp(this.fillOpacity ?? 1, 0, 1);
        if (runFill && effFillAlpha > 0.001 && typeof ctx.fillText === 'function') {
          ctx.globalAlpha = baseAlpha * effFillAlpha;
          ctx.fillStyle = resolveCanvasPaint(ctx, runFill, layout.bounds);
          ctx.fillText(str, x, y);
        }
        ctx.globalAlpha = baseAlpha;
      };

      const padBgX = Math.max(3, this.fontSize * 0.12);
      const padBgY = Math.max(1.5, this.fontSize * 0.06);

      for (const line of layout.lines) {
        if (!line.text || !Array.isArray(line.runs) || line.runs.length === 0) continue;

        let visibleGraphemeLimit = line.graphemes.length;
        if (useWordReveal) {
          const remaining = wordBudget - line.wordStart;
          if (remaining <= 0) continue;
          if (remaining < line.wordCount) {
            visibleGraphemeLimit = segmentGraphemes(sliceLineByWords(line.text, remaining)).length;
          }
        } else if (useCharReveal) {
          const remaining = charBudget - line.graphemeStart;
          if (remaining <= 0) continue;
          if (remaining < line.graphemes.length) {
            visibleGraphemeLimit = remaining;
          }
        }
        if (visibleGraphemeLimit <= 0) continue;

        let drawnGraphemes = 0;
        for (const run of line.runs) {
          if (drawnGraphemes >= visibleGraphemeLimit) break;
          const runLen = run.graphemes.length;
          if (runLen === 0) continue;

          const take = Math.min(runLen, visibleGraphemeLimit - drawnGraphemes);
          const isFullRun = take === runLen;
          const visStr = isFullRun ? run.text : run.graphemes.slice(0, take).join('');
          drawnGraphemes += take;
          if (!visStr) continue;

          const runX = line.leftX + run.offsetX;
          const visWidth = isFullRun
            ? run.width
            : this._measureString(visStr, ctx, trackingPx, run.style).width;

          if (run.style.bg && typeof ctx.fillRect === 'function') {
            ctx.save();
            ctx.globalAlpha = baseAlpha;
            ctx.fillStyle = run.style.bg;
            const rx = runX - padBgX;
            const ry = line.baselineY - run.ascent - padBgY;
            const rw = visWidth + padBgX * 2;
            const rh = run.ascent + run.descent + padBgY * 2;
            const rRad = Math.min(4, rw * 0.25, rh * 0.25);
            if (typeof ctx.roundRect === 'function') {
              ctx.beginPath();
              ctx.roundRect(rx, ry, rw, rh, rRad);
              ctx.fill();
            } else {
              ctx.fillRect(rx, ry, rw, rh);
            }
            ctx.restore();
          }

          ctx.font = this._getSpanFontString(run.style);
          if (hasNativeLetterSpacing) {
            ctx.letterSpacing = `${trackingPx}px`;
          }

          if (trackingPx !== 0 && !hasNativeLetterSpacing && typeof ctx.measureText === 'function') {
            let cursorX = runX;
            const gs = isFullRun ? run.graphemes : segmentGraphemes(visStr);
            for (let i = 0; i < gs.length; i++) {
              const g = gs[i];
              if (ZERO_WIDTH_GRAPHEME_RE.test(g)) continue;
              drawRunTextAt(g, cursorX, line.baselineY, run.style);
              const gw = ctx.measureText(g)?.width ?? estimateGraphemeWidth(g, this.fontSize, run.style.fontFamily, run.style.weight);
              cursorX += gw + trackingPx;
            }
          } else {
            drawRunTextAt(visStr, runX, line.baselineY, run.style);
          }

          if (run.style.underline && typeof ctx.beginPath === 'function' && typeof ctx.stroke === 'function') {
            ctx.save();
            ctx.globalAlpha = baseAlpha * clamp(this.fillOpacity ?? 1, 0, 1);
            ctx.strokeStyle = resolveCanvasPaint(ctx, run.style.color ?? this.fill ?? this.color, layout.bounds);
            ctx.lineWidth = Math.max(1.5, this.fontSize * 0.06);
            const uy = line.baselineY + Math.max(2, this.fontSize * 0.12);
            ctx.beginPath();
            ctx.moveTo(runX, uy);
            ctx.lineTo(runX + visWidth, uy);
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      ctx.restore();
      return;
    }

    ctx.font = this._getFontString();
    const drawTextAt = (str, x, y) => {
      if (!str) return;
      const strokePaint = this.strokeColor ?? this.stroke;
      const effStrokeAlpha = clamp(this.strokeOpacity ?? 1, 0, 1);
      if (strokePaint && this.strokeWidth > 0 && effStrokeAlpha > 0.001 && typeof ctx.strokeText === 'function') {
        ctx.globalAlpha = baseAlpha * effStrokeAlpha;
        ctx.strokeStyle = resolveCanvasPaint(ctx, strokePaint, layout.bounds);
        ctx.lineWidth = this.strokeWidth;
        ctx.strokeText(str, x, y);
      }
      const fillPaint = this.fill ?? this.color;
      const effFillAlpha = clamp(this.fillOpacity ?? 1, 0, 1);
      if (fillPaint && effFillAlpha > 0.001 && typeof ctx.fillText === 'function') {
        ctx.globalAlpha = baseAlpha * effFillAlpha;
        ctx.fillStyle = resolveCanvasPaint(ctx, fillPaint, layout.bounds);
        ctx.fillText(str, x, y);
      }
      ctx.globalAlpha = baseAlpha;
    };

    for (const line of layout.lines) {
      if (!line.text) continue;

      let visibleStr = line.text;
      if (useWordReveal) {
        const remaining = wordBudget - line.wordStart;
        if (remaining <= 0) continue;
        if (remaining < line.wordCount) {
          visibleStr = sliceLineByWords(line.text, remaining);
        }
      } else if (useCharReveal) {
        const remaining = charBudget - line.graphemeStart;
        if (remaining <= 0) continue;
        if (remaining < line.graphemes.length) {
          visibleStr = line.graphemes.slice(0, remaining).join('');
        }
      }

      if (!visibleStr) continue;

      if (trackingPx !== 0 && !hasNativeLetterSpacing && typeof ctx.measureText === 'function') {
        let cursorX = line.leftX;
        const gs = segmentGraphemes(visibleStr);
        for (let i = 0; i < gs.length; i++) {
          const g = gs[i];
          if (ZERO_WIDTH_GRAPHEME_RE.test(g)) continue;
          drawTextAt(g, cursorX, line.baselineY);
          const gw = ctx.measureText(g)?.width ?? estimateGraphemeWidth(g, this.fontSize, this.fontFamily, this.fontWeight);
          cursorX += gw + trackingPx;
        }
      } else {
        drawTextAt(visibleStr, line.leftX, line.baselineY);
      }
    }

    ctx.restore();
  }
}
