/**
 * Persistent Bottom HUD TimelineRuler Primitive
 * - Screen-locked HUD (parallax = 0, height = LAYOUT.rulerHeight = 132, y = 474 -> [0, 948, 1920, 132])
 * - Accepts durationSec ?? duration ?? timeline?.getDuration() ?? 10
 * - Exposes this.currentTime (default null) -> active time = currentTime ?? (Number.isFinite(t) ? t : timeline?.cursor ?? 0)
 * - Era/chapter ticks, #EAB308 playhead dot, active vi-VN uppercase NFC era label (TYPOGRAPHY.sans/mono)
 * - Keeps all visible strokes & labels inside safe horizontal margin [-840, +840] (zero 4px edge-bleed)
 */

import { Node } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';

function normZero(v) {
  return v === 0 ? 0 : v;
}

function formatTimecode(sec) {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  const mm = String(mins).padStart(2, '0');
  const ss = rem.toFixed(1).padStart(4, '0');
  return `${mm}:${ss}`;
}

function normalizeChapters(rawChapters) {
  if (!Array.isArray(rawChapters)) return [];
  return rawChapters
    .filter((ch) => ch && typeof ch === 'object')
    .map((ch) => ({
      title: normalizeNfc(ch.title ?? ch.label ?? ch.name ?? '').toLocaleUpperCase('vi-VN').normalize('NFC'),
      time: Math.max(0, Number(ch.time ?? ch.startSec ?? ch.at ?? 0) || 0),
    }))
    .sort((a, b) => a.time - b.time);
}

export class TimelineRuler extends Node {
  constructor(opts = {}) {
    const width = Math.max(120, Number(opts.width ?? LAYOUT.width) || LAYOUT.width);
    const height = Math.max(48, Number(opts.height ?? LAYOUT.rulerHeight) || LAYOUT.rulerHeight);
    const defaultY = LAYOUT.height * 0.5 - height * 0.5;
    super({
      idPrefix: 'ruler',
      ...opts,
      parallax: opts.parallax ?? 0,
      x: opts.x ?? 0,
      y: opts.y ?? defaultY,
    });

    this.parallax = opts.parallax ?? 0;
    this.width = width;
    this.height = height;

    this._timeline = opts.timeline ?? null;
    const rawDuration = opts.durationSec ?? opts.duration ?? this._timeline?.getDuration?.() ?? 10;
    this.duration = Number.isFinite(Number(rawDuration)) && Number(rawDuration) > 0
      ? Number(rawDuration)
      : 10;
    this.currentTime = opts.currentTime ?? null;

    const rawChapters = opts.chapters ?? this._timeline?.chapters ?? [];
    this.chapters = normalizeChapters(rawChapters);

    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'sans');
    this.monoFontFamily = resolveFontFamily(opts.monoFontFamily ?? 'mono');
    this.accentColor = opts.accentColor ?? PALETTE.accentAmber;
    this.ruleColor = opts.ruleColor ?? PALETTE.inkFaint;
    this.tickColor = opts.tickColor ?? PALETTE.inkDim;
    this.labelColor = opts.labelColor ?? PALETTE.inkPure;
    this.mutedColor = opts.mutedColor ?? PALETTE.inkMuted;
    this.bgColor = opts.bgColor ?? 'rgba(6, 6, 8, 0.88)';
    this.tracking = Number.isFinite(Number(opts.tracking)) ? Number(opts.tracking) : 0.16;
  }

  getActiveTime(t) {
    const raw = this.currentTime !== null && this.currentTime !== undefined
      ? this.currentTime
      : (Number.isFinite(t) ? t : (this._timeline?.cursor ?? 0));
    return clamp(Number.isFinite(Number(raw)) ? Number(raw) : 0, 0, this.duration);
  }

  getActiveChapter(timeSec) {
    const chs = normalizeChapters(this.chapters);
    if (chs.length === 0) return null;
    let active = chs[0];
    for (const ch of chs) {
      if (timeSec + 1e-6 >= ch.time) {
        active = ch;
      } else {
        break;
      }
    }
    return active;
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  _drawTrackedLabel(ctx, text, x, y, fontSize, trackingEm, color) {
    if (!text) return;
    ctx.save();
    ctx.font = `600 ${fontSize}px ${this.fontFamily}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const trackingPx = trackingEm * fontSize;
    if ('letterSpacing' in ctx) {
      ctx.letterSpacing = `${trackingPx}px`;
      if (typeof ctx.fillText === 'function') ctx.fillText(text, x, y);
    } else if (typeof ctx.measureText === 'function' && typeof ctx.fillText === 'function') {
      let cx = x;
      for (const g of segmentGraphemes(text)) {
        ctx.fillText(g, cx, y);
        cx += (ctx.measureText(g)?.width ?? fontSize * 0.55) + trackingPx;
      }
    } else if (typeof ctx.fillText === 'function') {
      ctx.fillText(text, x, y);
    }
    ctx.restore();
  }

  draw(ctx, t) {
    this.fontFamily = resolveFontFamily(this.fontFamily);
    this.monoFontFamily = resolveFontFamily(this.monoFontFamily);

    const activeTime = this.getActiveTime(t);
    const progress = this.duration > 0 ? clamp(activeTime / this.duration, 0, 1) : 0;
    const hw = this.width * 0.5;
    const hh = this.height * 0.5;

    // Keep all visible strokes/labels inside safe horizontal margin [-840, +840]
    const padX = this.width >= 1200 ? LAYOUT.safeX : Math.max(16, this.width * 0.06);
    const trackLeft = -hw + padX;
    const trackRight = hw - padX;
    const trackSpan = Math.max(1, trackRight - trackLeft);
    const trackY = 12;
    const headerY = -20;
    const dividerY = -48;
    const playheadX = trackLeft + trackSpan * progress;

    ctx.save();

    // Subtle dark obsidian backing (matches #060608 so perimeter 4px has zero edge bleed)
    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(-hw, -hh, this.width, this.height);
    }

    // Top 1px divider inside safe bounds
    ctx.strokeStyle = this.ruleColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(trackLeft, dividerY);
    ctx.lineTo(trackRight, dividerY);
    ctx.stroke();

    // Active NFC uppercase era label
    const activeChapter = this.getActiveChapter(activeTime);
    const eraText = activeChapter?.title || 'TIMELINE';
    this._drawTrackedLabel(ctx, eraText, trackLeft, headerY, 15, this.tracking, this.labelColor);

    // Monospace timecode on right
    const tcText = `${formatTimecode(activeTime)} / ${formatTimecode(this.duration)}`;
    ctx.save();
    ctx.font = `500 15px ${this.monoFontFamily}`;
    ctx.fillStyle = this.mutedColor;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    if (typeof ctx.fillText === 'function') {
      ctx.fillText(tcText, trackRight, headerY);
    }
    ctx.restore();

    // Minor ruler ticks
    const tickCount = Math.max(10, Math.min(60, Math.round(this.duration * 4)));
    ctx.strokeStyle = this.tickColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= tickCount; i++) {
      const tx = trackLeft + (i / tickCount) * trackSpan;
      const isMajor = i % 4 === 0;
      ctx.moveTo(tx, trackY + (isMajor ? -7 : -3));
      ctx.lineTo(tx, trackY + (isMajor ? 7 : 3));
    }
    ctx.stroke();

    // Chapter marker ticks
    const chs = normalizeChapters(this.chapters);
    for (const ch of chs) {
      const frac = this.duration > 0 ? clamp(ch.time / this.duration, 0, 1) : 0;
      const cx = trackLeft + trackSpan * frac;
      ctx.strokeStyle = ch.time <= activeTime + 1e-6 ? this.accentColor : this.mutedColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, trackY - 12);
      ctx.lineTo(cx, trackY + 12);
      ctx.stroke();
    }

    // Track baseline
    ctx.strokeStyle = this.ruleColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(trackLeft, trackY);
    ctx.lineTo(trackRight, trackY);
    ctx.stroke();

    // Active progress line
    if (progress > 0) {
      ctx.strokeStyle = this.accentColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(trackLeft, trackY);
      ctx.lineTo(playheadX, trackY);
      ctx.stroke();
    }

    // #EAB308 playhead dot with subtle glow
    ctx.save();
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 8;
    ctx.fillStyle = this.accentColor;
    ctx.beginPath();
    ctx.arc(playheadX, trackY, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = PALETTE.inkPure;
    ctx.beginPath();
    ctx.arc(playheadX, trackY, 1.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }
}
