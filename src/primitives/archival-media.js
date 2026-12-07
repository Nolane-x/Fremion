/**
 * Browser-Safe ArchivalMedia Primitive
 * - Zero top-level static `node:*` imports (uses process.getBuiltinModule?.('node:fs') in Node)
 * - Synchronous dimension resolution: explicit opts > data: PNG IHDR > Node fs PNG IHDR / JPEG SOF > 640x480
 * - RenderGate decode barrier (registerWithRenderGate)
 * - ITU-R BT.709 grayscale luminance matrix + radial dark vignette into #060608
 * - Deterministic Ken Burns pan/zoom purely from t / kenBurnsProgress
 */

import { Node } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';

function normZero(v) {
  return v === 0 ? 0 : v;
}

/**
 * Pure ITU-R BT.709 grayscale luminance conversion on RGBA byte array.
 * Y = 0.2126 * R + 0.7152 * G + 0.0722 * B
 */
export function applyBt709Grayscale(rgbaData, amount = 1) {
  const amt = clamp(Number.isFinite(Number(amount)) ? Number(amount) : 1, 0, 1);
  if (!rgbaData || amt <= 0) return rgbaData;
  for (let i = 0; i < rgbaData.length; i += 4) {
    const r = rgbaData[i];
    const g = rgbaData[i + 1];
    const b = rgbaData[i + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    rgbaData[i] = Math.round(lerp(r, y, amt));
    rgbaData[i + 1] = Math.round(lerp(g, y, amt));
    rgbaData[i + 2] = Math.round(lerp(b, y, amt));
  }
  return rgbaData;
}

function decodeBase64Bytes(b64) {
  if (typeof globalThis.Buffer === 'function') {
    return new Uint8Array(globalThis.Buffer.from(b64, 'base64'));
  }
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return null;
}

function parsePngDimensions(bytes) {
  if (!bytes || bytes.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47
    || bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a
  ) {
    return null;
  }
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
  const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
  if (width > 0 && height > 0) return { width, height };
  return null;
}

function parseJpegDimensions(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) break;
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segLen < 2) break;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
      if (offset + 7 <= bytes.length) {
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        if (width > 0 && height > 0) return { width, height };
      }
      break;
    }
    offset += segLen;
  }
  return null;
}

function parseSvgLengthAttr(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.endsWith('%')) return null;
  const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(px)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseSvgDimensions(svgText) {
  if (typeof svgText !== 'string' || !svgText) return null;
  const tagMatch = svgText.match(/<svg\b([^>]*)>/i);
  if (!tagMatch) return null;
  const attrs = tagMatch[1];

  const widthMatch = attrs.match(/\bwidth\s*=\s*(['"])(.*?)\1/i);
  const heightMatch = attrs.match(/\bheight\s*=\s*(['"])(.*?)\1/i);
  const viewBoxMatch = attrs.match(/\bviewBox\s*=\s*(['"])(.*?)\1/i);

  const attrW = widthMatch ? parseSvgLengthAttr(widthMatch[2]) : null;
  const attrH = heightMatch ? parseSvgLengthAttr(heightMatch[2]) : null;

  let vbW = null;
  let vbH = null;
  if (viewBoxMatch) {
    const parts = viewBoxMatch[2].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      vbW = parts[2];
      vbH = parts[3];
    }
  }

  if (attrW && attrH) return { width: attrW, height: attrH };
  if (vbW && vbH) {
    if (attrW) return { width: attrW, height: (attrW * vbH) / vbW };
    if (attrH) return { width: (attrH * vbW) / vbH, height: attrH };
    return { width: vbW, height: vbH };
  }
  return null;
}

function decodeUtf8Bytes(bytes) {
  if (!bytes) return '';
  if (typeof TextDecoder === 'function') {
    return new TextDecoder('utf-8').decode(bytes);
  }
  if (typeof globalThis.Buffer === 'function') {
    return globalThis.Buffer.from(bytes).toString('utf8');
  }
  return '';
}

function resolveNodeLocalPaths(src, baseUrl = null) {
  const candidates = [];
  if (src.startsWith('file://')) {
    try {
      const urlMod = process.getBuiltinModule?.('node:url');
      if (urlMod?.fileURLToPath) {
        candidates.push(urlMod.fileURLToPath(src));
      } else {
        candidates.push(new URL(src));
      }
    } catch {
      // ignore invalid file URL
    }
    return candidates;
  }

  const pathMod = process.getBuiltinModule?.('node:path');
  const urlMod = process.getBuiltinModule?.('node:url');
  const fsMod = process.getBuiltinModule?.('node:fs');
  const cleanSrc = src.replace(/\\/g, '/').split('?')[0].split('#')[0];
  const hasParentSegment = (p) => p.split('/').includes('..');

  if (cleanSrc.startsWith('/assets/')) {
    if (hasParentSegment(cleanSrc)) return candidates;
    if (urlMod?.fileURLToPath) {
      candidates.push(urlMod.fileURLToPath(new URL(`../..${cleanSrc}`, import.meta.url)));
    }
    if (pathMod?.resolve) {
      candidates.push(pathMod.resolve(process.cwd(), cleanSrc.slice(1)));
    }
    candidates.push(src);
    return [...new Set(candidates)];
  }

  if (cleanSrc.startsWith('assets/')) {
    if (hasParentSegment(cleanSrc)) return candidates;
    if (pathMod?.resolve) {
      candidates.push(pathMod.resolve(process.cwd(), cleanSrc));
    }
    if (urlMod?.fileURLToPath) {
      candidates.push(urlMod.fileURLToPath(new URL(`../../${cleanSrc}`, import.meta.url)));
    }
    candidates.push(src);
    return [...new Set(candidates)];
  }

  if (cleanSrc.startsWith('./') || cleanSrc.startsWith('../')) {
    if (baseUrl) {
      try {
        const u = new URL(cleanSrc, baseUrl);
        candidates.push(urlMod?.fileURLToPath ? urlMod.fileURLToPath(u) : u);
      } catch {
        // ignore invalid baseUrl
      }
    }
    const stripped = cleanSrc.replace(/^(?:\.\.?\/)+/, '');
    if (stripped.startsWith('assets/') && !hasParentSegment(stripped)) {
      if (pathMod?.resolve) {
        const cwdAssets = pathMod.resolve(process.cwd(), stripped);
        if (!fsMod?.existsSync || fsMod.existsSync(cwdAssets)) {
          candidates.push(cwdAssets);
        }
      }
      if (urlMod?.fileURLToPath) {
        candidates.push(urlMod.fileURLToPath(new URL(`../../${stripped}`, import.meta.url)));
      }
    } else if (pathMod?.resolve && !hasParentSegment(cleanSrc)) {
      candidates.push(pathMod.resolve(process.cwd(), cleanSrc));
    }
    if (hasParentSegment(cleanSrc)) {
      return [...new Set(candidates)];
    }
  }

  if (hasParentSegment(cleanSrc)) {
    return candidates;
  }

  candidates.push(src);
  return [...new Set(candidates)];
}

function readDimensionsSyncFromSrc(src, baseUrl = null) {
  if (typeof src !== 'string' || !src) return null;

  if (src.startsWith('data:image/png')) {
    const comma = src.indexOf(',');
    if (comma !== -1) {
      const b64 = src.slice(comma + 1).slice(0, 128);
      const bytes = decodeBase64Bytes(b64);
      const dims = parsePngDimensions(bytes);
      if (dims) return dims;
    }
  }

  if (src.startsWith('data:image/jpeg') || src.startsWith('data:image/jpg')) {
    const comma = src.indexOf(',');
    if (comma !== -1) {
      const bytes = decodeBase64Bytes(src.slice(comma + 1));
      const dims = parseJpegDimensions(bytes);
      if (dims) return dims;
    }
  }

  if (src.startsWith('data:image/svg+xml')) {
    const comma = src.indexOf(',');
    if (comma !== -1) {
      const header = src.slice(0, comma).toLowerCase();
      const payload = src.slice(comma + 1);
      let svgText = '';
      if (header.includes(';base64')) {
        svgText = decodeUtf8Bytes(decodeBase64Bytes(payload));
      } else {
        try {
          svgText = decodeURIComponent(payload);
        } catch {
          svgText = payload;
        }
      }
      const dims = parseSvgDimensions(svgText);
      if (dims) return dims;
    }
  }

  // Node local file sync dimension probe without static node:* imports
  if (
    !src.startsWith('data:')
    && !src.startsWith('http://')
    && !src.startsWith('https://')
    && !src.startsWith('blob:')
    && typeof process !== 'undefined'
    && typeof process.getBuiltinModule === 'function'
  ) {
    try {
      const fs = process.getBuiltinModule('node:fs');
      if (fs && typeof fs.openSync === 'function') {
        const candidates = resolveNodeLocalPaths(src, baseUrl);
        for (const filePath of candidates) {
          let fd = null;
          try {
            fd = fs.openSync(filePath, 'r');
          } catch {
            continue;
          }
          try {
            const buf = new Uint8Array(65536);
            const n = fs.readSync(fd, buf, 0, buf.length, 0);
            const slice = buf.subarray(0, n);
            const rasterDims = parsePngDimensions(slice) || parseJpegDimensions(slice);
            if (rasterDims) return rasterDims;

            const isSvgExt = src.split('?')[0].toLowerCase().endsWith('.svg');
            const headText = decodeUtf8Bytes(slice);
            if (isSvgExt || /<svg\b/i.test(headText)) {
              const svgDims = parseSvgDimensions(headText);
              if (svgDims) return svgDims;
            }
          } finally {
            fs.closeSync(fd);
          }
        }
      }
    } catch {
      return null;
    }
  }
  return null;
}

export class ArchivalMedia extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'media', ...opts });

    this.src = opts.src ? String(opts.src) : '';
    this._baseUrl = opts.baseUrl ?? null;
    this.strictOffline = Boolean(opts.strictOffline ?? false);
    this.strictAsset = Boolean(opts.strictAsset ?? false);
    if (
      this.strictOffline
      && this.src
      && (/^(?:https?|wss?|ftp):\/\//i.test(this.src) || this.src.startsWith('//'))
    ) {
      throw new Error('ArchivalMedia strictOffline forbids remote URLs');
    }

    const probed = readDimensionsSyncFromSrc(this.src, this._baseUrl);
    const natW = Number.isFinite(Number(opts.naturalWidth)) && Number(opts.naturalWidth) > 0
      ? Number(opts.naturalWidth)
      : (probed?.width ?? 640);
    const natH = Number.isFinite(Number(opts.naturalHeight)) && Number(opts.naturalHeight) > 0
      ? Number(opts.naturalHeight)
      : (probed?.height ?? 480);
    this.naturalWidth = natW;
    this.naturalHeight = natH;

    let w = Number.isFinite(Number(opts.width)) && Number(opts.width) >= 0
      ? Number(opts.width)
      : (probed?.width ?? 640);
    let h = Number.isFinite(Number(opts.height)) && Number(opts.height) >= 0
      ? Number(opts.height)
      : (probed?.height ?? 480);

    if (opts.maxWidth && w > opts.maxWidth && w > 0) {
      const ratio = opts.maxWidth / w;
      w = opts.maxWidth;
      if (!opts.height) h *= ratio;
    }
    if (opts.maxHeight && h > opts.maxHeight && h > 0) {
      const ratio = opts.maxHeight / h;
      h = opts.maxHeight;
      if (!opts.width) w *= ratio;
    }

    this.width = w;
    this.height = h;

    this.grayscale = opts.grayscale ?? true;
    this.desaturate = Number.isFinite(Number(opts.desaturate))
      ? clamp(Number(opts.desaturate), 0, 1)
      : (this.grayscale ? 1 : 0);
    this.contrast = Number.isFinite(Number(opts.contrast)) ? Number(opts.contrast) : 1.0;
    this.vignette = opts.vignette ?? true;
    this.vignetteStrength = Number.isFinite(Number(opts.vignetteStrength))
      ? clamp(Number(opts.vignetteStrength), 0, 1)
      : (this.vignette ? 0.72 : 0);
    this.borderColor = opts.borderColor ?? PALETTE.inkFaint;
    this.borderWidth = Number.isFinite(Number(opts.borderWidth)) ? Math.max(0, Number(opts.borderWidth)) : 1;

    // Deterministic Ken Burns pan/zoom
    this.kenBurns = Boolean(opts.kenBurns ?? false);
    this.kenBurnsProgress = opts.kenBurnsProgress ?? null;
    this.kenBurnsStart = Number.isFinite(Number(opts.kenBurnsStart)) ? Number(opts.kenBurnsStart) : 0;
    this.kenBurnsDuration = Math.max(0.001, Number.isFinite(Number(opts.kenBurnsDuration)) ? Number(opts.kenBurnsDuration) : 5);
    this.zoomFrom = Number.isFinite(Number(opts.zoomFrom ?? opts.zoomStart))
      ? Number(opts.zoomFrom ?? opts.zoomStart)
      : (Number.isFinite(Number(opts.zoom)) ? Number(opts.zoom) : 1.0);
    this.zoomTo = Number.isFinite(Number(opts.zoomTo ?? opts.zoomEnd))
      ? Number(opts.zoomTo ?? opts.zoomEnd)
      : (this.kenBurns ? this.zoomFrom * 1.12 : this.zoomFrom);
    this.panFromX = Number.isFinite(Number(opts.panFromX)) ? Number(opts.panFromX) : 0;
    this.panToX = Number.isFinite(Number(opts.panToX ?? opts.panX))
      ? Number(opts.panToX ?? opts.panX)
      : (this.kenBurns ? -18 : 0);
    this.panFromY = Number.isFinite(Number(opts.panFromY)) ? Number(opts.panFromY) : 0;
    this.panToY = Number.isFinite(Number(opts.panToY ?? opts.panY))
      ? Number(opts.panToY ?? opts.panY)
      : (this.kenBurns ? -10 : 0);

    this._image = null;
    this._processedCanvas = null;
    this._processedKey = '';
    this._ready = false;
    this._loadError = null;
    this._readyPromise = Promise.resolve(this);
    this._crossOrigin = opts.crossOrigin ?? 'anonymous';
    this._renderGate = opts.renderGate ?? null;

    this._initBrowserImage();
    if (this._renderGate) {
      this.registerWithRenderGate(this._renderGate);
    }
  }

  _initBrowserImage() {
    if (!this.src) {
      this._ready = true;
      return;
    }

    if (typeof Image === 'undefined') {
      if (
        this.strictAsset
        && !this.src.startsWith('data:')
        && !this.src.startsWith('blob:')
        && !/^(?:https?|wss?|ftp):\/\//i.test(this.src)
        && !this.src.startsWith('//')
        && typeof process !== 'undefined'
        && typeof process.getBuiltinModule === 'function'
      ) {
        const fsPromises = process.getBuiltinModule('node:fs/promises');
        if (fsPromises && typeof fsPromises.access === 'function') {
          const candidates = resolveNodeLocalPaths(this.src, this._baseUrl);
          this._readyPromise = (async () => {
            for (const filePath of candidates) {
              try {
                await fsPromises.access(filePath);
                this._ready = true;
                return this;
              } catch {
                // try next candidate
              }
            }
            const err = new Error(`ArchivalMedia missing local asset: ${this.src.slice(0, 120)}`);
            this._loadError = err;
            throw err;
          })();
          this._readyPromise.catch(() => {});
          return;
        }
      }
      this._ready = true;
      return;
    }

    const img = new Image();
    if (!this.src.startsWith('data:') && this._crossOrigin) {
      img.crossOrigin = this._crossOrigin;
    }
    this._image = img;

    this._readyPromise = new Promise((resolve, reject) => {
      const finalize = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          this.naturalWidth = img.naturalWidth;
          this.naturalHeight = img.naturalHeight;
        }
        this._bakeProcessedCanvas();
        this._ready = true;
        resolve(this);
      };

      img.onload = () => {
        if (typeof img.decode === 'function') {
          Promise.resolve(img.decode()).then(finalize, finalize);
        } else {
          finalize();
        }
      };

      img.onerror = () => {
        const err = new Error(`ArchivalMedia failed to load image: ${this.src.slice(0, 120)}`);
        this._loadError = err;
        reject(err);
      };

      img.src = this.src;
      if (img.complete && img.naturalWidth > 0) {
        finalize();
      }
    });
  }

  registerWithRenderGate(renderGate) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;
    if (!this.src) return this;
    if (typeof Image === 'undefined' && !this.strictAsset) return this;

    const handle = renderGate.delayRender(`media_${this.id}`);
    this._readyPromise.then(
      () => renderGate.continueRender(handle),
      (err) => renderGate.cancelRender(err),
    );
    return this;
  }

  whenReady() {
    return this._readyPromise;
  }

  getMediaElement() {
    return this._image;
  }

  _bakeProcessedCanvas() {
    if (!this._image || !(this._image.naturalWidth > 0 && this._image.naturalHeight > 0)) return;
    const desat = this.grayscale ? this.desaturate : 0;
    const key = `${desat}|${this.contrast}|${this.naturalWidth}x${this.naturalHeight}`;
    if (this._processedCanvas && this._processedKey === key) return;

    let canvas = null;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = this._image.naturalWidth;
      canvas.height = this._image.naturalHeight;
    } else if (typeof OffscreenCanvas !== 'undefined') {
      canvas = new OffscreenCanvas(this._image.naturalWidth, this._image.naturalHeight);
    }
    if (!canvas) return;

    const gctx = canvas.getContext('2d');
    if (!gctx) return;

    gctx.drawImage(this._image, 0, 0);
    if (desat > 0 && typeof gctx.getImageData === 'function' && typeof gctx.putImageData === 'function') {
      try {
        const imgData = gctx.getImageData(0, 0, canvas.width, canvas.height);
        applyBt709Grayscale(imgData.data, desat);
        gctx.putImageData(imgData, 0, 0);
      } catch {
        // Fallback when cross-origin image taints pixel readback
        gctx.clearRect(0, 0, canvas.width, canvas.height);
        if ('filter' in gctx) {
          gctx.filter = `grayscale(${Math.round(desat * 100)}%)`;
        }
        gctx.drawImage(this._image, 0, 0);
      }
    }
    this._processedCanvas = canvas;
    this._processedKey = key;
  }

  getKenBurnsTransform(t = 0) {
    const p = this.kenBurnsProgress !== null && this.kenBurnsProgress !== undefined
      ? clamp(Number(this.kenBurnsProgress) || 0, 0, 1)
      : (this.kenBurns
        ? clamp(((Number.isFinite(t) ? t : 0) - this.kenBurnsStart) / this.kenBurnsDuration, 0, 1)
        : 0);
    return {
      progress: p,
      scale: lerp(this.zoomFrom, this.zoomTo, p),
      tx: lerp(this.panFromX, this.panToX, p),
      ty: lerp(this.panFromY, this.panToY, p),
    };
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(Math.max(0, this.width)),
      height: normZero(Math.max(0, this.height)),
    };
  }

  draw(ctx, t = 0) {
    if (this.width <= 0 || this.height <= 0) return;

    const hw = this.width * 0.5;
    const hh = this.height * 0.5;
    const kb = this.getKenBurnsTransform(t);

    if (this._image && this._image.complete && this._image.naturalWidth > 0 && !this._processedCanvas) {
      this._bakeProcessedCanvas();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(-hw, -hh, this.width, this.height);
    ctx.clip();

    // Ken Burns pan/zoom transform
    ctx.save();
    ctx.translate(kb.tx, kb.ty);
    ctx.scale(kb.scale, kb.scale);

    const drawable = this._processedCanvas || (this._image && this._image.complete && this._image.naturalWidth > 0 ? this._image : null);
    if (drawable && typeof ctx.drawImage === 'function') {
      ctx.drawImage(drawable, -hw, -hh, this.width, this.height);
    } else {
      // Deterministic dark archival plate placeholder in headless Node recording ctx
      ctx.fillStyle = PALETTE.bgElevated;
      ctx.fillRect(-hw, -hh, this.width, this.height);
    }
    ctx.restore();

    // Radial dark vignette blending edges into #060608
    if (this.vignette && this.vignetteStrength > 0 && typeof ctx.createRadialGradient === 'function') {
      const r0 = Math.min(this.width, this.height) * 0.22;
      const r1 = Math.hypot(this.width, this.height) * 0.52;
      const grad = ctx.createRadialGradient(0, 0, r0, 0, 0, r1);
      grad.addColorStop(0, 'rgba(6, 6, 8, 0)');
      grad.addColorStop(0.68, `rgba(6, 6, 8, ${(this.vignetteStrength * 0.45).toFixed(4)})`);
      grad.addColorStop(1, `rgba(6, 6, 8, ${this.vignetteStrength.toFixed(4)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(-hw, -hh, this.width, this.height);
    }

    if (this.borderWidth > 0) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = this.borderWidth;
      ctx.strokeRect(-hw + 0.5, -hh + 0.5, Math.max(0, this.width - 1), Math.max(0, this.height - 1));
    }

    ctx.restore();
  }
}
