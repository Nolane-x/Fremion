/**
 * Browser-Safe SubtitleTrack Primitive & Pure-JS .srt / .vtt Parser/Formatter
 * - 100% Pure-JS ESM: zero static node:* imports, zero unseeded randomness, zero wall-clock timers, zero banned serif fallbacks
 * - First-class Vietnamese NFC normalization across cues & word timings
 * - Strictly seek-invariant from integer frame (t = frame / fps, isTimeDependent = true)
 * - Center-origin getLocalBounds(), safe-margin bottom anchoring above TimelineRuler (<= 948px)
 */

import { Node, mulMatrix, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';
import { computeVoiceoverWordCues } from '../audio/voiceover-adapter.js';

const ZERO_WIDTH_RE = /^[\u200B-\u200D\uFEFF]+$/;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function isMonoStack(fontFamily) {
  return /JetBrains Mono|Cascadia Code|Consolas|Courier New|\bmonospace\b/i.test(fontFamily);
}

function estimateGraphemeWidth(grapheme, fontSize, fontFamily, fontWeight) {
  if (!grapheme || ZERO_WIDTH_RE.test(grapheme)) return 0;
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
  } else if (
    (base >= 'A' && base <= 'Z')
    || base === 'Đ' || base === 'Ă' || base === 'Â'
    || base === 'Ê' || base === 'Ô' || base === 'Ơ' || base === 'Ư'
  ) {
    factor = 0.64;
  } else if (base >= '0' && base <= '9') {
    factor = 0.56;
  } else {
    factor = 0.54;
  }
  return fontSize * factor * weightScale;
}

function getMeasureCtx(passedCtx = null) {
  if (passedCtx && typeof passedCtx.measureText === 'function') return passedCtx;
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
      // ignore
    }
  }
  return null;
}

function measureStrWidth(str, fontSize, fontFamily, fontWeight = 500, passedCtx = null) {
  const nfc = normalizeNfc(str);
  if (!nfc) return 0;
  const resolved = resolveFontFamily(fontFamily, TYPOGRAPHY.sans);
  const mctx = getMeasureCtx(passedCtx);
  if (mctx) {
    mctx.font = `normal ${fontWeight} ${fontSize}px ${resolved}`;
    if ('letterSpacing' in mctx) mctx.letterSpacing = '0px';
    const w = mctx.measureText(nfc)?.width;
    if (Number.isFinite(w)) return Math.max(0, w);
  }
  let total = 0;
  for (const g of segmentGraphemes(nfc)) {
    total += estimateGraphemeWidth(g, fontSize, resolved, fontWeight);
  }
  return Math.max(0, total);
}

// ---------------------------------------------------------------------------
// Pure-JS .srt and .vtt Parser & Formatter
// ---------------------------------------------------------------------------

function parseTimestamp(raw, allowShortMmSs = false) {
  const s = String(raw ?? '').trim();
  const fullMatch = s.match(/^(\d{1,4}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (fullMatch) {
    const h = Number(fullMatch[1]);
    const m = Number(fullMatch[2]);
    const sec = Number(fullMatch[3]);
    const ms = Number(fullMatch[4].padEnd(3, '0'));
    if (m >= 60 || sec >= 60) {
      throw new RangeError(`Timestamp minutes/seconds out of range in "${s}"`);
    }
    return Number((h * 3600 + m * 60 + sec + ms / 1000).toFixed(6));
  }
  if (allowShortMmSs) {
    const shortMatch = s.match(/^(\d{1,2}):(\d{2})[,.](\d{1,3})$/);
    if (shortMatch) {
      const m = Number(shortMatch[1]);
      const sec = Number(shortMatch[2]);
      const ms = Number(shortMatch[3].padEnd(3, '0'));
      if (m >= 60 || sec >= 60) {
        throw new RangeError(`Timestamp minutes/seconds out of range in "${s}"`);
      }
      return Number((m * 60 + sec + ms / 1000).toFixed(6));
    }
  }
  throw new SyntaxError(`Malformed subtitle timestamp "${s}"`);
}

function formatTimestamp(sec, sep = ',') {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) {
    throw new RangeError(`Subtitle timestamp must be finite >= 0, got ${sec}`);
  }
  const totalMs = Math.round(sec * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
}

function parseVttInlinePayload(rawPayload, cueStart, cueEnd) {
  const tokenRe = /<([^>]+)>/g;
  let hasInlineTimestamp = false;
  const segments = [];
  let lastIdx = 0;
  let currentStart = cueStart;
  let m;

  while ((m = tokenRe.exec(rawPayload)) !== null) {
    if (m.index > lastIdx) {
      segments.push({ text: rawPayload.slice(lastIdx, m.index), start: currentStart });
    }
    const inner = m[1].trim();
    if (/^\d{1,4}:\d{2}(?::\d{2})?[,.]\d{1,3}$/.test(inner)) {
      hasInlineTimestamp = true;
      currentStart = clamp(parseTimestamp(inner, true), cueStart, cueEnd);
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < rawPayload.length) {
    segments.push({ text: rawPayload.slice(lastIdx), start: currentStart });
  }

  const cleanText = rawPayload.replace(/<[^>]+>/g, '').normalize('NFC');
  if (!hasInlineTimestamp) {
    return { text: cleanText, words: undefined };
  }

  const words = [];
  for (const seg of segments) {
    const cleaned = seg.text.normalize('NFC');
    const tokens = cleaned.match(/\S+/g) || [];
    for (const tok of tokens) {
      words.push({
        word: tok,
        start: Number(seg.start.toFixed(6)),
        end: Number(cueEnd.toFixed(6)),
      });
    }
  }
  for (let i = 0; i < words.length - 1; i++) {
    words[i].end = Number(Math.max(words[i].start, words[i + 1].start).toFixed(6));
  }
  return { text: cleanText, words: words.length > 0 ? words : undefined };
}

function normalizeCueObject(rawCue, idx) {
  if (!rawCue || typeof rawCue !== 'object') {
    throw new TypeError(`Subtitle cue[${idx}] must be an object`);
  }
  const start = Number(rawCue.start);
  const end = Number(rawCue.end);
  if (!Number.isFinite(start) || start < 0) {
    throw new RangeError(`Subtitle cue[${idx}] start must be >= 0, got ${rawCue.start}`);
  }
  if (!Number.isFinite(end) || end <= start) {
    throw new RangeError(`Subtitle cue[${idx}] end (${rawCue.end}) must be > start (${rawCue.start})`);
  }
  const text = normalizeNfc(rawCue.text ?? '');
  const cue = {
    index: Number.isInteger(rawCue.index) && rawCue.index > 0 ? rawCue.index : idx + 1,
    start: Number(start.toFixed(6)),
    end: Number(end.toFixed(6)),
    text,
  };
  if (rawCue.id !== undefined && rawCue.id !== null && String(rawCue.id).trim() !== '') {
    cue.id = normalizeNfc(rawCue.id);
  }
  if (Array.isArray(rawCue.words) && rawCue.words.length > 0) {
    cue.words = rawCue.words
      .filter((w) => w && typeof w.word === 'string' && w.word.length > 0)
      .map((w) => {
        const ws = Number.isFinite(Number(w.start)) ? Math.max(0, Number(w.start)) : cue.start;
        const we = Number.isFinite(Number(w.end)) ? Math.max(ws, Number(w.end)) : cue.end;
        return {
          word: normalizeNfc(w.word),
          start: Number(ws.toFixed(6)),
          end: Number(we.toFixed(6)),
        };
      });
  }
  return cue;
}

function sortAndReindexCues(cues) {
  const sorted = cues
    .map((c, origIdx) => ({ c, origIdx }))
    .sort((a, b) => (a.c.start - b.c.start) || (a.c.end - b.c.end) || (a.origIdx - b.origIdx))
    .map(({ c }, idx) => ({
      ...c,
      index: idx + 1,
    }));
  return sorted;
}

/**
 * Parse SubRip (.srt) string into normalized NFC SubtitleCue[].
 */
export function parseSrt(srtText) {
  if (typeof srtText !== 'string') {
    throw new TypeError(`parseSrt expects a string, got ${typeof srtText}`);
  }
  const cleaned = srtText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return [];

  const blocks = cleaned.split(/\n{2,}/);
  const cues = [];

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const lines = blocks[bIdx].split('\n');
    if (lines.length === 0) continue;

    let lineIdx = 0;
    let cueId;
    if (!lines[0].includes('-->')) {
      if (lines.length < 2 || !lines[1].includes('-->')) {
        throw new SyntaxError(`Invalid SRT block at index ${bIdx}: missing "-->" timing line`);
      }
      const firstTrimmed = lines[0].trim();
      if (!/^\d+$/.test(firstTrimmed)) {
        cueId = normalizeNfc(firstTrimmed);
      }
      lineIdx = 1;
    }

    const timingLine = lines[lineIdx];
    const arrowParts = timingLine.split('-->');
    if (arrowParts.length !== 2) {
      throw new SyntaxError(`Malformed SRT timing line: "${timingLine}"`);
    }
    const start = parseTimestamp(arrowParts[0], false);
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const end = parseTimestamp(endToken, false);
    if (end <= start) {
      throw new RangeError(`SRT cue end (${end}) must be > start (${start})`);
    }

    const text = lines.slice(lineIdx + 1).join('\n').normalize('NFC');
    cues.push({
      index: cues.length + 1,
      ...(cueId ? { id: cueId } : {}),
      start,
      end,
      text,
    });
  }

  return sortAndReindexCues(cues);
}

/**
 * Serialize SubtitleCue[] to deterministic UTF-8 NFC SubRip (.srt) format.
 */
export function formatSrt(cues) {
  if (!Array.isArray(cues)) {
    throw new TypeError('formatSrt expects an array of SubtitleCue objects');
  }
  const normalized = sortAndReindexCues(cues.map((c, idx) => normalizeCueObject(c, idx)));
  return normalized
    .map((cue) => `${cue.index}\n${formatTimestamp(cue.start, ',')} --> ${formatTimestamp(cue.end, ',')}\n${cue.text}`)
    .join('\n\n');
}

/**
 * Parse WebVTT (.vtt) string into normalized NFC SubtitleCue[] (including inline word timestamps).
 */
export function parseVtt(vttText) {
  if (typeof vttText !== 'string') {
    throw new TypeError(`parseVtt expects a string, got ${typeof vttText}`);
  }
  const cleaned = vttText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmed = cleaned.trim();
  if (!trimmed) {
    throw new SyntaxError('Invalid WebVTT: missing WEBVTT header');
  }

  const blocks = trimmed.split(/\n{2,}/);
  const headerFirstLine = blocks[0].split('\n')[0];
  if (!/^WEBVTT(?:[ \t].*)?$/.test(headerFirstLine)) {
    throw new SyntaxError('Invalid WebVTT: missing WEBVTT header');
  }

  const cues = [];
  for (let bIdx = 1; bIdx < blocks.length; bIdx++) {
    const block = blocks[bIdx];
    const lines = block.split('\n');
    const firstTrimmed = lines[0].trim();
    if (!firstTrimmed) continue;
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(firstTrimmed)) {
      continue;
    }

    let lineIdx = 0;
    let cueId;
    if (!lines[0].includes('-->')) {
      if (lines.length < 2 || !lines[1].includes('-->')) {
        throw new SyntaxError(`Invalid WebVTT cue block at index ${bIdx}: missing "-->" timing line`);
      }
      cueId = normalizeNfc(firstTrimmed);
      lineIdx = 1;
    }

    const timingLine = lines[lineIdx];
    const arrowParts = timingLine.split('-->');
    if (arrowParts.length !== 2) {
      throw new SyntaxError(`Malformed WebVTT timing line: "${timingLine}"`);
    }
    const start = parseTimestamp(arrowParts[0], true);
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const end = parseTimestamp(endToken, true);
    if (end <= start) {
      throw new RangeError(`WebVTT cue end (${end}) must be > start (${start})`);
    }

    const rawPayload = lines.slice(lineIdx + 1).join('\n');
    const { text, words } = parseVttInlinePayload(rawPayload, start, end);
    const cue = {
      index: cues.length + 1,
      ...(cueId ? { id: cueId } : {}),
      start,
      end,
      text,
    };
    if (words) {
      cue.words = words;
    }
    cues.push(cue);
  }

  return sortAndReindexCues(cues);
}

/**
 * Serialize SubtitleCue[] to deterministic UTF-8 NFC WebVTT (.vtt) format.
 */
export function formatVtt(cues, opts = {}) {
  if (!Array.isArray(cues)) {
    throw new TypeError('formatVtt expects an array of SubtitleCue objects');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const includeWordTimings = safeOpts.includeWordTimings !== false;
  const normalized = sortAndReindexCues(cues.map((c, idx) => normalizeCueObject(c, idx)));
  if (normalized.length === 0) return 'WEBVTT\n';

  const body = normalized
    .map((cue) => {
      const header = cue.id ? `${cue.id}\n` : '';
      const timing = `${formatTimestamp(cue.start, '.')} --> ${formatTimestamp(cue.end, '.')}`;
      let payload = cue.text;
      if (includeWordTimings && Array.isArray(cue.words) && cue.words.length > 0) {
        payload = cue.words
          .map((w) => `<${formatTimestamp(w.start, '.')}><c>${w.word}</c>`)
          .join(' ');
      }
      return `${header}${timing}\n${payload}`;
    })
    .join('\n\n');

  return `WEBVTT\n\n${body}`;
}

// ---------------------------------------------------------------------------
// VoiceTrack Word-Cue Windowing
// ---------------------------------------------------------------------------

function buildCuesFromVoiceTracks(voiceTracks, opts = {}) {
  const wordCues = computeVoiceoverWordCues(voiceTracks);
  if (wordCues.length === 0) return [];

  const maxCharsPerLine = Math.max(16, Number(opts.maxCharsPerLine ?? 44));
  const maxLines = Math.max(1, Math.trunc(opts.maxLines ?? 2));
  const maxCharsPerCue = maxCharsPerLine * maxLines;
  const maxCueDurationSec = Math.max(0.5, Number(opts.maxCueDurationSec ?? 4.5));

  const out = [];
  let bucket = [];
  let charLen = 0;

  const flush = () => {
    if (bucket.length === 0) return;
    const start = bucket[0].start;
    const end = Math.max(start + 0.05, bucket[bucket.length - 1].end);
    const text = bucket.map((w) => w.word).join(' ').normalize('NFC');
    out.push({
      index: out.length + 1,
      start: Number(start.toFixed(6)),
      end: Number(end.toFixed(6)),
      text,
      words: bucket.map((w) => ({ word: w.word, start: w.start, end: w.end })),
    });
    bucket = [];
    charLen = 0;
  };

  for (const wc of wordCues) {
    const wLen = Array.from(wc.word).length;
    const nextCharLen = charLen === 0 ? wLen : charLen + 1 + wLen;
    const spanDur = bucket.length > 0 ? (wc.end - bucket[0].start) : 0;
    const trackChanged = bucket.length > 0 && wc.trackIndex !== bucket[0].trackIndex;
    const pauseGap = bucket.length > 0 ? (wc.start - bucket[bucket.length - 1].end) > 0.65 : false;

    if (
      bucket.length > 0
      && (trackChanged || pauseGap || nextCharLen > maxCharsPerCue || spanDur > maxCueDurationSec)
    ) {
      flush();
    }
    bucket.push(wc);
    charLen = charLen === 0 ? wLen : charLen + 1 + wLen;
  }
  flush();

  return sortAndReindexCues(out);
}

// ---------------------------------------------------------------------------
// SubtitleTrack Node Primitive
// ---------------------------------------------------------------------------

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = clamp(r, 0, Math.min(w, h) * 0.5);
  ctx.beginPath();
  if (rad <= 0.5) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export class SubtitleTrack extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({
      idPrefix: 'subtitle_track',
      ...safeOpts,
      isTimeDependent: true,
    });

    this.fps = Number.isFinite(Number(safeOpts.fps)) && Number(safeOpts.fps) > 0
      ? Number(safeOpts.fps)
      : LAYOUT.fps;
    this.fontSize = Math.max(12, Number(safeOpts.fontSize ?? 28));
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'sans', TYPOGRAPHY.sans);
    this.fontWeight = safeOpts.fontWeight ?? 500;
    this.lineHeight = Math.max(1.0, Number(safeOpts.lineHeight ?? 1.32));

    this.color = safeOpts.color ?? PALETTE.ink;
    this.activeWordColor = safeOpts.activeWordColor ?? PALETTE.inkPure;
    this.inactiveWordColor = safeOpts.inactiveWordColor ?? PALETTE.inkMuted;
    this.highlightActiveWord = Boolean(safeOpts.highlightActiveWord ?? true);

    this.bgColor = safeOpts.bgColor ?? 'rgba(6, 6, 8, 0.84)';
    this.borderColor = safeOpts.borderColor ?? PALETTE.inkFaint;
    this.borderWidth = Math.max(0, Number(safeOpts.borderWidth ?? 1));
    this.borderRadius = Math.max(0, Number(safeOpts.borderRadius ?? 6));

    this.maxWidth = Math.max(160, Number(safeOpts.maxWidth ?? 1280));
    this.paddingX = Math.max(0, Number(safeOpts.paddingX ?? 24));
    this.paddingY = Math.max(0, Number(safeOpts.paddingY ?? 12));

    this.hasTimelineRuler = Boolean(safeOpts.hasTimelineRuler ?? true);
    this.stageWidth = Number(safeOpts.stageWidth ?? LAYOUT.width);
    this.stageHeight = Number(safeOpts.stageHeight ?? LAYOUT.height);
    this.safeY = Number(safeOpts.safeY ?? LAYOUT.safeY);
    this.rulerHeight = Number(safeOpts.rulerHeight ?? LAYOUT.rulerHeight);

    this._hasExplicitY = safeOpts.y !== undefined && safeOpts.y !== null;
    this._lastEvalTime = 0;

    let rawCues = [];
    if (Array.isArray(safeOpts.cues)) {
      rawCues = sortAndReindexCues(safeOpts.cues.map((c, idx) => normalizeCueObject(c, idx)));
    } else if (typeof safeOpts.srt === 'string') {
      rawCues = parseSrt(safeOpts.srt);
    } else if (typeof safeOpts.vtt === 'string') {
      rawCues = parseVtt(safeOpts.vtt);
    } else if (Array.isArray(safeOpts.voiceTracks) || safeOpts.timeline?.voiceTracks) {
      const vt = Array.isArray(safeOpts.voiceTracks) ? safeOpts.voiceTracks : safeOpts.timeline.voiceTracks;
      rawCues = buildCuesFromVoiceTracks(vt, safeOpts);
    }
    this.cues = rawCues;
    this._prefixMaxEnd = new Array(rawCues.length);
    let maxEnd = 0;
    for (let i = 0; i < rawCues.length; i++) {
      if (rawCues[i].end > maxEnd) maxEnd = rawCues[i].end;
      this._prefixMaxEnd[i] = maxEnd;
    }

    this._syncPositionForTime(0);
  }

  _getSafeBottomY(stage = null) {
    const H = stage?.height ?? this._stage?.height ?? this.stageHeight ?? LAYOUT.height;
    const reserve = this.hasTimelineRuler ? (this.rulerHeight + 24) : (this.safeY + 24);
    return H * 0.5 - reserve;
  }

  _syncPositionForTime(tSec, stage = null) {
    if (this._hasExplicitY) return;
    const lb = this.getLocalBounds(tSec);
    const bottomY = this._getSafeBottomY(stage);
    this.y = normZero(bottomY - lb.height * 0.5);
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialLastEvalTime = 0;
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._lastEvalTime = Number.isFinite(this._initialLastEvalTime) ? this._initialLastEvalTime : 0;
    this._syncPositionForTime(this._lastEvalTime, this._stage);
    return this;
  }

  onTimelineEvaluate(t) {
    if (typeof t === 'number' && Number.isFinite(t)) {
      this._lastEvalTime = t;
      this._syncPositionForTime(t);
    }
  }

  onBeforeRender(t, stage) {
    if (typeof t === 'number' && Number.isFinite(t)) {
      this._lastEvalTime = t;
      this._syncPositionForTime(t, stage);
    }
  }

  getCueAtTime(tSec) {
    if (!Number.isFinite(tSec) || this.cues.length === 0) return null;
    // Binary search for last cue with start <= tSec + 1e-9
    let lo = 0;
    let hi = this.cues.length - 1;
    let candidate = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.cues[mid].start <= tSec + 1e-9) {
        candidate = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    for (let i = candidate; i >= 0; i--) {
      if (this._prefixMaxEnd && this._prefixMaxEnd[i] < tSec - 1e-9) break;
      const cue = this.cues[i];
      if (tSec >= cue.start - 1e-9 && tSec < cue.end - 1e-9) {
        return cue;
      }
    }
    return null;
  }

  getActiveWordIndex(cue, tSec) {
    if (!cue || !Array.isArray(cue.words) || cue.words.length === 0 || !Number.isFinite(tSec)) {
      return -1;
    }
    let lastStarted = -1;
    for (let i = 0; i < cue.words.length; i++) {
      const w = cue.words[i];
      if (tSec >= w.start - 1e-9 && tSec < w.end - 1e-9) {
        return i;
      }
      if (tSec >= w.start - 1e-9) {
        lastStarted = i;
      }
    }
    return tSec < cue.end - 1e-9 ? lastStarted : -1;
  }

  _computeCueLayout(cue, passedCtx = null) {
    if (!cue || !cue.text) {
      return { lines: [], width: 0, height: 0, lineHeightPx: this.fontSize * this.lineHeight };
    }
    const innerMaxW = Math.max(60, this.maxWidth - this.paddingX * 2);
    const lineHeightPx = this.fontSize * this.lineHeight;
    const paragraphs = cue.text.split(/\r\n|\r|\n/);

    const hasWords = Array.isArray(cue.words) && cue.words.length > 0;
    const lines = [];

    if (hasWords && paragraphs.length === 1) {
      // Wrap word-by-word preserving exact word index mapping for active highlight
      const spaceW = measureStrWidth(' ', this.fontSize, this.fontFamily, this.fontWeight, passedCtx);
      let currentWords = [];
      let currentW = 0;
      for (let i = 0; i < cue.words.length; i++) {
        const wText = cue.words[i].word;
        const wWidth = measureStrWidth(wText, this.fontSize, this.fontFamily, this.fontWeight, passedCtx);
        const addW = currentWords.length === 0 ? wWidth : (spaceW + wWidth);
        if (currentWords.length > 0 && currentW + addW > innerMaxW + 1e-6) {
          lines.push({
            text: currentWords.map((cw) => cw.word).join(' '),
            width: currentW,
            words: currentWords,
          });
          currentWords = [{ word: wText, width: wWidth, wordIndex: i }];
          currentW = wWidth;
        } else {
          currentWords.push({ word: wText, width: wWidth, wordIndex: i });
          currentW += addW;
        }
      }
      if (currentWords.length > 0) {
        lines.push({
          text: currentWords.map((cw) => cw.word).join(' '),
          width: currentW,
          words: currentWords,
        });
      }
    } else if (hasWords && paragraphs.length > 1) {
      const spaceW = measureStrWidth(' ', this.fontSize, this.fontFamily, this.fontWeight, passedCtx);
      const paraWordLists = paragraphs.map((p) => (p ? (p.match(/\S+/g) || []) : []));
      const totalParaWords = paraWordLists.reduce((sum, list) => sum + list.length, 0);
      const exactSequential = totalParaWords === cue.words.length;
      let wordCursor = 0;

      for (const paraWords of paraWordLists) {
        if (paraWords.length === 0) {
          lines.push({ text: '', width: 0, words: null });
          continue;
        }
        let currentWords = [];
        let currentW = 0;
        for (const tok of paraWords) {
          let wordIndex = -1;
          if (exactSequential) {
            wordIndex = wordCursor++;
          } else {
            const normTok = normalizeNfc(tok);
            for (let k = wordCursor; k < cue.words.length; k++) {
              if (normalizeNfc(cue.words[k].word) === normTok) {
                wordIndex = k;
                wordCursor = k + 1;
                break;
              }
            }
          }
          const wWidth = measureStrWidth(tok, this.fontSize, this.fontFamily, this.fontWeight, passedCtx);
          const addW = currentWords.length === 0 ? wWidth : (spaceW + wWidth);
          if (currentWords.length > 0 && currentW + addW > innerMaxW + 1e-6) {
            lines.push({
              text: currentWords.map((cw) => cw.word).join(' '),
              width: currentW,
              words: currentWords,
            });
            currentWords = [{ word: tok, width: wWidth, wordIndex }];
            currentW = wWidth;
          } else {
            currentWords.push({ word: tok, width: wWidth, wordIndex });
            currentW += addW;
          }
        }
        if (currentWords.length > 0) {
          lines.push({
            text: currentWords.map((cw) => cw.word).join(' '),
            width: currentW,
            words: currentWords,
          });
        }
      }
    } else {
      for (const para of paragraphs) {
        if (!para) {
          lines.push({ text: '', width: 0, words: null });
          continue;
        }
        const tokens = [];
        for (const m of para.matchAll(/(\s+|\S+)/g)) tokens.push(m[0]);
        let current = '';
        const pushLine = (str) => {
          const tStr = str.replace(/\s+$/, '');
          lines.push({
            text: tStr,
            width: measureStrWidth(tStr, this.fontSize, this.fontFamily, this.fontWeight, passedCtx),
            words: null,
          });
        };
        for (const tok of tokens) {
          const isWs = /^\s+$/.test(tok);
          if (current === '' && isWs) continue;
          const cand = current + tok;
          const candW = measureStrWidth(cand.replace(/\s+$/, ''), this.fontSize, this.fontFamily, this.fontWeight, passedCtx);
          if (candW <= innerMaxW + 1e-6) {
            current = cand;
          } else {
            if (current !== '') {
              pushLine(current);
              current = isWs ? '' : tok;
            } else {
              pushLine(tok);
              current = '';
            }
          }
        }
        if (current !== '') pushLine(current);
      }
    }

    const contentW = lines.reduce((m, l) => Math.max(m, l.width), 0);
    const totalW = Math.min(this.maxWidth, Math.ceil(contentW + this.paddingX * 2));
    const totalH = Math.ceil(lines.length * lineHeightPx + this.paddingY * 2);

    return {
      lines,
      width: totalW,
      height: totalH,
      lineHeightPx,
    };
  }

  getLocalBounds(t = null, passedCtx = null) {
    const evalT = t !== null && t !== undefined && Number.isFinite(t) ? t : this._lastEvalTime;
    const cue = this.getCueAtTime(evalT);
    if (!cue || !cue.text) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const layout = this._computeCueLayout(cue, passedCtx);
    return {
      x: normZero(-layout.width * 0.5),
      y: normZero(-layout.height * 0.5),
      width: normZero(layout.width),
      height: normZero(layout.height),
    };
  }

  getAnalyticalBounds(t = null) {
    return this.getLocalBounds(t, null);
  }

  getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const safeT = Number.isFinite(t) ? t : 0;
    this._lastEvalTime = safeT;
    this._syncPositionForTime(safeT, { width, height });

    const lb = this.getLocalBounds(safeT);
    const effectiveParallax = this.getEffectiveParallax();
    const camMat = camera
      ? camera.getTransformMatrix(width, height, safeT, effectiveParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const screenMat = mulMatrix(camMat, this.getWorldMatrix());

    const p1 = transformPoint(screenMat, lb.x, lb.y);
    const p2 = transformPoint(screenMat, lb.x + lb.width, lb.y);
    const p3 = transformPoint(screenMat, lb.x + lb.width, lb.y + lb.height);
    const p4 = transformPoint(screenMat, lb.x, lb.y + lb.height);

    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  getAuditSubBounds(frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const effFps = Number.isFinite(this._stage?.fps) && this._stage.fps > 0 ? this._stage.fps : this.fps;
    const t = (Number.isFinite(frame) ? frame : 0) / effFps;
    const cue = this.getCueAtTime(t);
    if (!cue || !cue.text) return [];

    this._syncPositionForTime(t, this._stage);
    const lb = this.getLocalBounds(t);
    if (lb.width <= 0 || lb.height <= 0) return [];

    const wm = this.getWorldMatrix();
    const p1 = transformPoint(wm, lb.x, lb.y);
    const p2 = transformPoint(wm, lb.x + lb.width, lb.y);
    const p3 = transformPoint(wm, lb.x + lb.width, lb.y + lb.height);
    const p4 = transformPoint(wm, lb.x, lb.y + lb.height);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return [{
      id: `${this.id}_caption`,
      kind: 'text',
      label: cue.text,
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    }];
  }

  draw(ctx, t = 0, stage = null) {
    const safeT = Number.isFinite(t) ? t : 0;
    this._lastEvalTime = safeT;
    this._syncPositionForTime(safeT, stage);

    const cue = this.getCueAtTime(safeT);
    if (!cue || !cue.text) return;

    const layout = this._computeCueLayout(cue, ctx);
    if (layout.lines.length === 0 || layout.width <= 0 || layout.height <= 0) return;

    const left = -layout.width * 0.5;
    const top = -layout.height * 0.5;

    ctx.save();
    drawRoundedRectPath(ctx, left, top, layout.width, layout.height, this.borderRadius);
    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fill();
    }
    if (this.borderColor && this.borderWidth > 0) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = this.borderWidth;
      ctx.stroke();
    }

    if (typeof ctx.fillText === 'function') {
      const activeIdx = this.highlightActiveWord ? this.getActiveWordIndex(cue, safeT) : -1;
      const spaceW = measureStrWidth(' ', this.fontSize, this.fontFamily, this.fontWeight, ctx);
      ctx.font = `normal ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
      ctx.textBaseline = 'middle';

      for (let i = 0; i < layout.lines.length; i++) {
        const line = layout.lines[i];
        const cy = top + this.paddingY + i * layout.lineHeightPx + layout.lineHeightPx * 0.5;

        if (line.words && this.highlightActiveWord && activeIdx >= 0) {
          ctx.textAlign = 'left';
          let cx = -line.width * 0.5;
          for (let j = 0; j < line.words.length; j++) {
            const wEntry = line.words[j];
            ctx.fillStyle = wEntry.wordIndex === activeIdx
              ? this.activeWordColor
              : this.inactiveWordColor;
            ctx.fillText(wEntry.word, cx, cy);
            cx += wEntry.width + spaceW;
          }
        } else {
          ctx.textAlign = 'center';
          ctx.fillStyle = this.color;
          ctx.fillText(line.text, 0, cy);
        }
      }
    }

    ctx.restore();
  }
}
