import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const execFileAsync = promisify(execFile);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let cachedToolchainPromise = null;
let batchCounter = 0;

async function resolveDefaultBinary(key, explicitPath) {
  if (explicitPath) return explicitPath;
  if (!cachedToolchainPromise) {
    cachedToolchainPromise = import('./toolchain.mjs')
      .then((m) => m.resolveToolchain())
      .catch((err) => {
        cachedToolchainPromise = null;
        throw err;
      });
  }
  const tc = await cachedToolchainPromise;
  const entry = tc[key];
  if (!entry || !entry.ok || !entry.path) {
    throw new Error(`Required ${key} binary not found (${entry?.error || 'unknown reason'}).`);
  }
  return entry.path;
}

async function renameWithRetry(srcPath, dstPath, maxAttempts = 5) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(srcPath, dstPath);
      return;
    } catch (err) {
      const retryable = err && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

function parseFiniteNumber(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string' && !val.trim()) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function parseRational(str) {
  if (typeof str !== 'string' || !str.trim()) return null;
  const s = str.trim();
  if (s.includes('/')) {
    const [numStr, denStr] = s.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
    const val = num / den;
    return Number.isFinite(val) ? val : null;
  }
  const val = Number(s);
  return Number.isFinite(val) ? val : null;
}

export async function probeMp4(mp4Path, opts = {}) {
  if (!mp4Path || typeof mp4Path !== 'string') {
    throw new TypeError('probeMp4 requires a string mp4Path');
  }
  const ffprobePath = await resolveDefaultBinary('ffprobe', opts.ffprobePath);

  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'error', '-show_format', '-show_streams', '-print_format', 'json', mp4Path],
    {
      shell: false,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: opts.timeoutMs ?? 15_000,
    },
  );

  const json = JSON.parse(stdout);
  const streams = Array.isArray(json.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === 'video') || null;
  const a = streams.find((s) => s.codec_type === 'audio') || null;

  const avgFps = v ? parseRational(v.avg_frame_rate) : null;
  const rFps = v ? parseRational(v.r_frame_rate) : null;
  const fps = avgFps && avgFps > 0 ? avgFps : rFps;

  const width = parseFiniteNumber(v?.width);
  const height = parseFiniteNumber(v?.height);
  const formatDur = parseFiniteNumber(json.format?.duration);
  const vDur = v ? (parseFiniteNumber(v.duration) ?? formatDur) : null;
  const aDur = a ? (parseFiniteNumber(a.duration) ?? formatDur) : null;
  const hasVideo = Boolean(v);
  const hasAudio = Boolean(a);

  return {
    width,
    height,
    resolution: width != null && height != null ? `${width}x${height}` : null,
    fps,
    videoCodec: v?.codec_name ?? null,
    audioCodec: a?.codec_name ?? null,
    codec: v?.codec_name ?? null,
    sampleRate: parseFiniteNumber(a?.sample_rate),
    channels: parseFiniteNumber(a?.channels),
    duration: formatDur ?? vDur ?? aDur ?? 0,
    videoDuration: vDur,
    audioDuration: aDur,
    avSyncDelta:
      hasVideo && hasAudio && Number.isFinite(vDur) && Number.isFinite(aDur)
        ? Math.abs(vDur - aDur)
        : null,
    hasVideo,
    hasAudio,
    nbFrames: parseFiniteNumber(v?.nb_frames),
    pixFmt: v?.pix_fmt ?? null,
    raw: json,
  };
}

function normalizeKeyframeRequests(input, opts = {}) {
  if (input == null) {
    throw new TypeError('extractKeyframes requires framesOrTimes');
  }

  let rawItems = [];
  if (Array.isArray(input)) {
    if (input.length === 0) return [];
    const first = input[0];
    if (typeof first === 'number') {
      const mode =
        opts.mode === 'seconds'
          ? 'sec'
          : opts.mode === 'frames'
            ? 'frame'
            : input.every((n) => Number.isInteger(n))
              ? 'frame'
              : 'sec';
      rawItems = input.map((value) => ({ kind: mode, value }));
    } else if (first && typeof first === 'object') {
      rawItems = input.map((item) => {
        if (item.frame != null) return { kind: 'frame', value: item.frame };
        if (item.sec != null) return { kind: 'sec', value: item.sec };
        if (item.time != null) return { kind: 'sec', value: item.time };
        throw new TypeError(`Unsupported keyframe item: ${JSON.stringify(item)}`);
      });
    } else {
      throw new TypeError('Unsupported keyframe array element type');
    }
  } else if (typeof input === 'object') {
    if (Array.isArray(input.frames)) {
      rawItems = input.frames.map((value) => ({ kind: 'frame', value }));
    } else if (Array.isArray(input.seconds)) {
      rawItems = input.seconds.map((value) => ({ kind: 'sec', value }));
    } else if (Array.isArray(input.times)) {
      rawItems = input.times.map((value) => ({ kind: 'sec', value }));
    } else {
      throw new TypeError('extractKeyframes object must contain frames, seconds, or times array');
    }
  } else {
    throw new TypeError('Unsupported framesOrTimes argument');
  }

  for (const item of rawItems) {
    if (typeof item.value !== 'number' || !Number.isFinite(item.value) || item.value < 0) {
      throw new RangeError(`Keyframe ${item.kind} must be a finite number >= 0, got ${item.value}`);
    }
    if (item.kind === 'frame' && !Number.isInteger(item.value)) {
      throw new RangeError(`Keyframe frame index must be an integer, got ${item.value}`);
    }
  }

  return rawItems;
}

export async function extractKeyframes(mp4Path, framesOrTimes, outDir, opts = {}) {
  if (!mp4Path || typeof mp4Path !== 'string') {
    throw new TypeError('extractKeyframes requires mp4Path string');
  }
  if (!outDir || typeof outDir !== 'string') {
    throw new TypeError('extractKeyframes requires outDir string');
  }

  const requests = normalizeKeyframeRequests(framesOrTimes, opts);
  await fs.mkdir(outDir, { recursive: true });
  if (requests.length === 0) return [];

  const ffmpegPath = await resolveDefaultBinary('ffmpeg', opts.ffmpegPath);

  const uniqueFrames = [
    ...new Set(requests.filter((r) => r.kind === 'frame').map((r) => r.value)),
  ].sort((a, b) => a - b);

  const uniqueSecs = [
    ...new Set(requests.filter((r) => r.kind === 'sec').map((r) => r.value)),
  ].sort((a, b) => a - b);

  const frameMap = new Map();
  const batchSize = 32;

  for (let b = 0; b < uniqueFrames.length; b += batchSize) {
    const batch = uniqueFrames.slice(b, b + batchSize);
    const batchNonce = `${++batchCounter}_${crypto.randomBytes(4).toString('hex')}`;
    const batchDir = path.join(outDir, `_batch_${process.pid}_${b}_${Date.now()}_${batchNonce}`);
    await fs.mkdir(batchDir, { recursive: true });

    try {
      const expr = batch.map((n) => `eq(n\\,${n})`).join('+');
      const pattern = path.join(batchDir, 'k_%06d.png');
      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          mp4Path,
          '-vf',
          `select='${expr}'`,
          '-fps_mode',
          'vfr',
          pattern,
        ],
        {
          shell: false,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
          timeout: opts.timeoutMs ?? 60_000,
        },
      );

      const emitted = (await fs.readdir(batchDir))
        .filter((name) => name.endsWith('.png'))
        .sort();

      if (emitted.length !== batch.length) {
        throw new Error(
          `extractKeyframes expected ${batch.length} frame(s) [${batch.join(', ')}] from "${mp4Path}", ` +
            `but ffmpeg emitted ${emitted.length}. One or more frame indices may be out of range.`,
        );
      }

      for (let i = 0; i < batch.length; i++) {
        const frameIdx = batch[i];
        const srcPath = path.join(batchDir, emitted[i]);
        const dstPath = path.join(outDir, `frame_${String(frameIdx).padStart(6, '0')}.png`);
        await fs.rm(dstPath, { force: true }).catch(() => {});
        await renameWithRetry(srcPath, dstPath);
        frameMap.set(frameIdx, dstPath);
      }
    } finally {
      await fs.rm(batchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const secMap = new Map();
  for (let i = 0; i < uniqueSecs.length; i++) {
    const sec = uniqueSecs[i];
    const secTag = sec.toFixed(6).replace(/\./g, '_');
    const outFile = path.join(outDir, `time_${secTag}s.png`);
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(sec),
        '-i',
        mp4Path,
        '-frames:v',
        '1',
        outFile,
      ],
      {
        shell: false,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        timeout: opts.timeoutMs ?? 60_000,
      },
    );

    const stat = await fs.stat(outFile).catch(() => null);
    if (!stat || stat.size === 0) {
      throw new Error(`extractKeyframes failed to produce PNG at t=${sec}s from "${mp4Path}"`);
    }
    secMap.set(sec, outFile);
  }

  return requests.map((req) => (req.kind === 'frame' ? frameMap.get(req.value) : secMap.get(req.value)));
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function parsePngBuffer(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      : null;

  if (!buf) {
    throw new TypeError('parsePngBuffer requires a Buffer or Uint8Array');
  }
  if (buf.length < 8 || buf.subarray(0, 8).compare(PNG_SIGNATURE) !== 0) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let ihdr = null;
  const idatChunks = [];
  let sawIend = false;

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (ihdr !== null || offset !== 8 || length !== 13) {
        throw new Error(`Invalid IHDR chunk at offset ${offset} (length=${length})`);
      }
      const width = chunkData.readUInt32BE(0);
      const height = chunkData.readUInt32BE(4);
      const bitDepth = chunkData[8];
      const colorType = chunkData[9];
      const compression = chunkData[10];
      const filter = chunkData[11];
      const interlace = chunkData[12];
      ihdr = { width, height, bitDepth, colorType, compression, filter, interlace };
    } else if (type === 'IDAT') {
      if (!ihdr) {
        throw new Error('IDAT appeared before IHDR');
      }
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!ihdr) {
    throw new Error('PNG missing IHDR chunk');
  }
  if (!sawIend) {
    throw new Error('PNG missing IEND chunk');
  }
  if (ihdr.width === 0 || ihdr.height === 0) {
    throw new Error(`Invalid PNG dimensions: ${ihdr.width}x${ihdr.height}`);
  }
  if (ihdr.bitDepth !== 8) {
    throw new Error(`Unsupported PNG bitDepth=${ihdr.bitDepth} (expected 8)`);
  }
  if (ihdr.colorType !== 2 && ihdr.colorType !== 6) {
    throw new Error(`Unsupported PNG colorType=${ihdr.colorType} (expected 2 RGB or 6 RGBA)`);
  }
  if (ihdr.compression !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0) {
    throw new Error(
      `Unsupported PNG encoding flags (compression=${ihdr.compression}, filter=${ihdr.filter}, interlace=${ihdr.interlace})`,
    );
  }
  if (idatChunks.length === 0) {
    throw new Error('PNG missing IDAT image data');
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const { width, height, bitDepth, colorType } = ihdr;
  const bpp = colorType === 6 ? 4 : 3;
  const rowStride = width * bpp;
  const expectedMinLen = height * (1 + rowStride);
  if (inflated.length < expectedMinLen) {
    throw new Error(`Inflated PNG payload too short: got ${inflated.length}, expected >= ${expectedMinLen}`);
  }

  const rawBytes = Buffer.allocUnsafe(height * rowStride);
  for (let y = 0; y < height; y++) {
    const srcRowStart = y * (1 + rowStride);
    const filterType = inflated[srcRowStart];
    const dstRowStart = y * rowStride;
    const prevRowStart = (y - 1) * rowStride;

    for (let i = 0; i < rowStride; i++) {
      const x = inflated[srcRowStart + 1 + i];
      const left = i >= bpp ? rawBytes[dstRowStart + i - bpp] : 0;
      const up = y > 0 ? rawBytes[prevRowStart + i] : 0;
      const upLeft = y > 0 && i >= bpp ? rawBytes[prevRowStart + i - bpp] : 0;

      let recon;
      if (filterType === 0) recon = x;
      else if (filterType === 1) recon = (x + left) & 0xff;
      else if (filterType === 2) recon = (x + up) & 0xff;
      else if (filterType === 3) recon = (x + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) recon = (x + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error(`Unsupported PNG scanline filter type ${filterType} at row ${y}`);

      rawBytes[dstRowStart + i] = recon;
    }
  }

  let rgbaBuffer;
  if (colorType === 6) {
    rgbaBuffer = rawBytes;
  } else {
    rgbaBuffer = Buffer.allocUnsafe(width * height * 4);
    const totalPixels = width * height;
    for (let p = 0; p < totalPixels; p++) {
      const s = p * 3;
      const d = p * 4;
      rgbaBuffer[d] = rawBytes[s];
      rgbaBuffer[d + 1] = rawBytes[s + 1];
      rgbaBuffer[d + 2] = rawBytes[s + 2];
      rgbaBuffer[d + 3] = 255;
    }
  }

  return {
    width,
    height,
    bitDepth,
    colorType,
    rgbaBuffer,
  };
}

export async function parsePng(pngPathOrBuffer) {
  if (typeof pngPathOrBuffer === 'string') {
    const buf = await fs.readFile(pngPathOrBuffer);
    return parsePngBuffer(buf);
  }
  return parsePngBuffer(pngPathOrBuffer);
}

function normalizeRgba(color) {
  if (Array.isArray(color)) {
    return [
      Number(color[0] ?? 0),
      Number(color[1] ?? 0),
      Number(color[2] ?? 0),
      color.length >= 4 ? Number(color[3]) : 255,
    ];
  }
  if (color && typeof color === 'object' && 'r' in color && 'g' in color && 'b' in color) {
    return [
      Number(color.r),
      Number(color.g),
      Number(color.b),
      color.a !== undefined ? Number(color.a) : 255,
    ];
  }
  if (typeof color === 'string') {
    const s = color.trim();
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
        return [r, g, b, a];
      }
      if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
        return [r, g, b, a];
      }
    }
    const rgbMatch = s.match(/^rgba?\(\s*([^)]+)\s*\)$/i);
    if (rgbMatch) {
      const parts = rgbMatch[1].split(',').map((p) => Number(p.trim()));
      const alpha = parts.length >= 4 ? (parts[3] <= 1 ? Math.round(parts[3] * 255) : parts[3]) : 255;
      return [parts[0], parts[1], parts[2], alpha];
    }
  }
  throw new TypeError(`Unsupported color format: ${JSON.stringify(color)}`);
}

function compositeOver(fg, bg) {
  const af = Math.max(0, Math.min(1, fg[3] / 255));
  return [
    fg[0] * af + bg[0] * (1 - af),
    fg[1] * af + bg[1] * (1 - af),
    fg[2] * af + bg[2] * (1 - af),
    255,
  ];
}

function srgbChannelToLinear(c255) {
  const s = Math.max(0, Math.min(1, c255 / 255));
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb) {
  const r = srgbChannelToLinear(rgb[0]);
  const g = srgbChannelToLinear(rgb[1]);
  const b = srgbChannelToLinear(rgb[2]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function computeContrastRatio(fgRgba, bgRgba) {
  const rawBg = normalizeRgba(bgRgba);
  const rawFg = normalizeRgba(fgRgba);

  const bgOpaque = rawBg[3] < 255 ? compositeOver(rawBg, [0, 0, 0, 255]) : rawBg;
  const fgEffective = rawFg[3] < 255 ? compositeOver(rawFg, bgOpaque) : rawFg;

  const l1 = relativeLuminance(fgEffective);
  const l2 = relativeLuminance(bgOpaque);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function estimatePerimeterBgColor(width, height, rgbaBuffer) {
  const buckets = new Map();
  const samplePixel = (x, y) => {
    const idx = (y * width + x) * 4;
    const r = rgbaBuffer[idx];
    const g = rgbaBuffer[idx + 1];
    const b = rgbaBuffer[idx + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let entry = buckets.get(key);
    if (!entry) {
      entry = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
      buckets.set(key, entry);
    }
    entry.count += 1;
    entry.sumR += r;
    entry.sumG += g;
    entry.sumB += b;
  };

  for (let x = 0; x < width; x++) {
    samplePixel(x, 0);
    if (height > 1) samplePixel(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    samplePixel(0, y);
    if (width > 1) samplePixel(width - 1, y);
  }

  let best = null;
  for (const entry of buckets.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }

  if (!best || best.count === 0) {
    return [0, 0, 0, 255];
  }
  return [
    Math.round(best.sumR / best.count),
    Math.round(best.sumG / best.count),
    Math.round(best.sumB / best.count),
    255,
  ];
}

export function checkEdgeBleed(pngOrParsed, marginPx = 4, opts = {}) {
  const parsed = Buffer.isBuffer(pngOrParsed) || pngOrParsed instanceof Uint8Array
    ? parsePngBuffer(pngOrParsed)
    : pngOrParsed;

  if (!parsed || !parsed.rgbaBuffer || !parsed.width || !parsed.height) {
    throw new TypeError('checkEdgeBleed requires a parsed PNG object or PNG Buffer');
  }
  if (!Number.isInteger(marginPx) || marginPx < 0) {
    throw new RangeError(`marginPx must be a non-negative integer, got ${marginPx}`);
  }

  const { width, height, rgbaBuffer } = parsed;
  const tolerance = opts.tolerance ?? 32;
  const bgColor = opts.bgColor ? normalizeRgba(opts.bgColor) : estimatePerimeterBgColor(width, height, rgbaBuffer);

  let bleedCount = 0;
  let totalBorderPixels = 0;
  let maxDelta = 0;
  let firstViolation = null;
  const edges = { top: 0, right: 0, bottom: 0, left: 0 };

  if (marginPx === 0) {
    return {
      passed: true,
      bleedCount: 0,
      bleedRatio: 0,
      marginPx,
      tolerance,
      maxDelta: 0,
      edges,
      bgColor,
      firstViolation: null,
    };
  }

  for (let y = 0; y < height; y++) {
    const isTop = y < marginPx;
    const isBottom = y >= height - marginPx;
    for (let x = 0; x < width; x++) {
      const isLeft = x < marginPx;
      const isRight = x >= width - marginPx;
      if (!isTop && !isBottom && !isLeft && !isRight) continue;

      totalBorderPixels += 1;
      const idx = (y * width + x) * 4;
      const r = rgbaBuffer[idx];
      const g = rgbaBuffer[idx + 1];
      const b = rgbaBuffer[idx + 2];
      const a = rgbaBuffer[idx + 3];

      const alpha = Math.max(0, Math.min(1, a / 255));
      const rComp = r * alpha + bgColor[0] * (1 - alpha);
      const gComp = g * alpha + bgColor[1] * (1 - alpha);
      const bComp = b * alpha + bgColor[2] * (1 - alpha);

      const delta = Math.max(
        Math.abs(rComp - bgColor[0]),
        Math.abs(gComp - bgColor[1]),
        Math.abs(bComp - bgColor[2]),
      );
      if (delta > maxDelta) maxDelta = delta;

      if (delta > tolerance) {
        bleedCount += 1;
        if (isTop) edges.top += 1;
        if (isRight) edges.right += 1;
        if (isBottom) edges.bottom += 1;
        if (isLeft) edges.left += 1;
        if (!firstViolation) {
          firstViolation = { x, y, rgba: [r, g, b, a], delta };
        }
      }
    }
  }

  return {
    passed: bleedCount === 0,
    bleedCount,
    bleedRatio: totalBorderPixels > 0 ? bleedCount / totalBorderPixels : 0,
    marginPx,
    tolerance,
    maxDelta,
    edges,
    bgColor,
    firstViolation,
  };
}

function clampBox(box, imgWidth, imgHeight, label) {
  if (!box || typeof box !== 'object') {
    throw new TypeError(`${label} must be a { x, y, width, height } box`);
  }
  const x0 = box.x ?? box.left ?? box.x1 ?? 0;
  const y0 = box.y ?? box.top ?? box.y1 ?? 0;
  const w = box.width ?? (box.x2 != null ? box.x2 - x0 : 0);
  const h = box.height ?? (box.y2 != null ? box.y2 - y0 : 0);

  if (
    typeof x0 !== 'number' || !Number.isFinite(x0) ||
    typeof y0 !== 'number' || !Number.isFinite(y0) ||
    typeof w !== 'number' || !Number.isFinite(w) ||
    typeof h !== 'number' || !Number.isFinite(h)
  ) {
    throw new RangeError(
      `${label} coordinates and dimensions must be finite numbers (got x=${x0}, y=${y0}, width=${w}, height=${h})`,
    );
  }
  if (w <= 0 || h <= 0) {
    throw new RangeError(`${label} width and height must be > 0 (got width=${w}, height=${h})`);
  }

  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(imgWidth, Math.ceil(x0 + w));
  const bottom = Math.min(imgHeight, Math.ceil(y0 + h));

  if (right <= left || bottom <= top) {
    throw new RangeError(`${label} is empty after clamping to ${imgWidth}x${imgHeight}`);
  }
  return { left, top, right, bottom };
}

function medianChannel(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function medianRgba(pixels) {
  const rs = [];
  const gs = [];
  const bs = [];
  const as = [];
  for (const px of pixels) {
    rs.push(px[0]);
    gs.push(px[1]);
    bs.push(px[2]);
    as.push(px[3]);
  }
  return [medianChannel(rs), medianChannel(gs), medianChannel(bs), medianChannel(as)];
}

export function analyzePngBuffer(input) {
  const parsed = parsePngBuffer(input);
  const { width, height, bitDepth, colorType, rgbaBuffer } = parsed;

  const getPixel = (x, y) => {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= width || y < 0 || y >= height) {
      throw new RangeError(`Pixel coordinates (${x}, ${y}) out of bounds for ${width}x${height}`);
    }
    const idx = (y * width + x) * 4;
    return [rgbaBuffer[idx], rgbaBuffer[idx + 1], rgbaBuffer[idx + 2], rgbaBuffer[idx + 3]];
  };

  const measureContrast = (fgBox, bgBox, opts = {}) => {
    const fg = clampBox(fgBox, width, height, 'fgBox');
    const bgPixels = [];

    if (bgBox) {
      const bg = clampBox(bgBox, width, height, 'bgBox');
      for (let y = bg.top; y < bg.bottom; y++) {
        for (let x = bg.left; x < bg.right; x++) {
          bgPixels.push(getPixel(x, y));
        }
      }
    } else {
      const ring = opts.ringPx ?? 4;
      const rLeft = Math.max(0, fg.left - ring);
      const rTop = Math.max(0, fg.top - ring);
      const rRight = Math.min(width, fg.right + ring);
      const rBottom = Math.min(height, fg.bottom + ring);
      for (let y = rTop; y < rBottom; y++) {
        for (let x = rLeft; x < rRight; x++) {
          if (x >= fg.left && x < fg.right && y >= fg.top && y < fg.bottom) continue;
          bgPixels.push(getPixel(x, y));
        }
      }
      if (bgPixels.length === 0) {
        throw new Error('Could not sample surrounding background ring because fgBox covers full image');
      }
    }

    const bgRgba = medianRgba(bgPixels);
    const fgMinDistance = opts.fgMinDistance ?? 8;
    const qualifying = [];

    for (let y = fg.top; y < fg.bottom; y++) {
      for (let x = fg.left; x < fg.right; x++) {
        const px = getPixel(x, y);
        const dr = px[0] - bgRgba[0];
        const dg = px[1] - bgRgba[1];
        const db = px[2] - bgRgba[2];
        const dist = Math.hypot(dr, dg, db);
        if (dist >= fgMinDistance) {
          qualifying.push({ px, dist });
        }
      }
    }

    if (qualifying.length === 0) {
      return {
        ratio: 1,
        fgRgba: bgRgba,
        bgRgba,
        fgSampleCount: 0,
        bgSampleCount: bgPixels.length,
      };
    }

    qualifying.sort((a, b) => b.dist - a.dist);
    const maxDist = qualifying[0].dist;
    const minStrongDist = Math.max(fgMinDistance, maxDist * 0.5);
    const strong = qualifying.filter((item) => item.dist >= minStrongDist);
    const pool = strong.length > 0 ? strong : qualifying;
    const topCount = Math.max(1, Math.ceil(pool.length * (opts.topFraction ?? 0.15)));
    const topPixels = pool.slice(0, topCount).map((item) => item.px);
    const fgRgba = medianRgba(topPixels);

    return {
      ratio: computeContrastRatio(fgRgba, bgRgba),
      fgRgba,
      bgRgba,
      fgSampleCount: topPixels.length,
      bgSampleCount: bgPixels.length,
    };
  };

  return {
    width,
    height,
    bitDepth,
    colorType,
    rgbaBuffer,
    getPixel,
    checkEdgeBleed(marginPx = 4, opts = {}) {
      return checkEdgeBleed(parsed, marginPx, opts);
    },
    measureContrast,
    computeContrast(fgBox, bgBox, opts = {}) {
      return measureContrast(fgBox, bgBox, opts).ratio;
    },
  };
}

export async function analyzePng(pngPathOrBuffer) {
  if (typeof pngPathOrBuffer === 'string') {
    const buf = await fs.readFile(pngPathOrBuffer);
    return analyzePngBuffer(buf);
  }
  return analyzePngBuffer(pngPathOrBuffer);
}

export function parseWavBuffer(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      : null;

  if (!buf) {
    throw new TypeError('parseWavBuffer requires a Buffer or Uint8Array');
  }
  if (buf.length < 12) {
    throw new Error(`WAV buffer too short (${buf.length} bytes)`);
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid RIFF/WAVE header');
  }

  let offset = 12;
  let fmtChunk = null;
  let dataChunk = null;
  const chunks = [];

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) {
      throw new Error(`Truncated WAV chunk "${id}" at offset ${offset} (size=${size})`);
    }
    chunks.push({ id, offset, size });

    const payload = buf.subarray(dataStart, dataEnd);
    if (id === 'fmt ' && !fmtChunk) {
      fmtChunk = payload;
    } else if (id === 'data' && !dataChunk) {
      dataChunk = payload;
    }

    offset = dataEnd + (size & 1);
  }

  if (!fmtChunk) {
    throw new Error('WAV missing "fmt " chunk');
  }
  if (fmtChunk.length < 16) {
    throw new Error(`WAV "fmt " chunk too short (${fmtChunk.length} bytes)`);
  }
  if (!dataChunk) {
    throw new Error('WAV missing "data" chunk');
  }

  let audioFormat = fmtChunk.readUInt16LE(0);
  const channels = fmtChunk.readUInt16LE(2);
  const sampleRate = fmtChunk.readUInt32LE(4);
  const bitsPerSample = fmtChunk.readUInt16LE(14);

  if (audioFormat === 0xfffe && fmtChunk.length >= 26) {
    audioFormat = fmtChunk.readUInt16LE(24);
  }

  if (channels <= 0 || sampleRate <= 0) {
    throw new Error(`Invalid WAV format: channels=${channels}, sampleRate=${sampleRate}`);
  }
  if (![1, 3].includes(audioFormat)) {
    throw new Error(`Unsupported WAV audioFormat=${audioFormat} (expected 1 PCM or 3 IEEE Float)`);
  }
  if (audioFormat === 1 && ![16, 24, 32].includes(bitsPerSample)) {
    throw new Error(`Unsupported PCM bitsPerSample=${bitsPerSample} (expected 16, 24, or 32)`);
  }
  if (audioFormat === 3 && bitsPerSample !== 32) {
    throw new Error(`Unsupported IEEE Float bitsPerSample=${bitsPerSample} (expected 32)`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const totalFrames = Math.floor(dataChunk.length / blockAlign);
  const totalSamples = totalFrames * channels;
  const samples = new Float32Array(totalSamples);

  let peak = 0;
  let sumSq = 0;
  let clippingCount = 0;

  for (let i = 0; i < totalSamples; i++) {
    const off = i * bytesPerSample;
    let norm;
    if (audioFormat === 3) {
      norm = dataChunk.readFloatLE(off);
      if (!Number.isFinite(norm) || Math.abs(norm) >= 1.0) {
        clippingCount += 1;
      }
      if (!Number.isFinite(norm)) norm = 0;
    } else if (bitsPerSample === 16) {
      const raw = dataChunk.readInt16LE(off);
      if (raw === 32767 || raw === -32768) clippingCount += 1;
      norm = raw / 32768;
    } else if (bitsPerSample === 24) {
      let raw = dataChunk[off] | (dataChunk[off + 1] << 8) | (dataChunk[off + 2] << 16);
      if (raw & 0x800000) raw |= ~0xffffff;
      if (raw === 8388607 || raw === -8388608) clippingCount += 1;
      norm = raw / 8388608;
    } else {
      const raw = dataChunk.readInt32LE(off);
      if (raw === 2147483647 || raw === -2147483648) clippingCount += 1;
      norm = raw / 2147483648;
    }

    samples[i] = norm;
    const abs = Math.abs(norm);
    if (abs > peak) peak = abs;
    sumSq += norm * norm;
  }

  const rms = totalSamples > 0 ? Math.sqrt(sumSq / totalSamples) : 0;
  const durationSec = totalFrames / sampleRate;

  return {
    audioFormat,
    sampleRate,
    channels,
    bitsPerSample,
    durationSec,
    totalFrames,
    peak,
    rms,
    clippingCount,
    samples,
    chunks,
  };
}

export async function parseWav(wavPathOrBuffer) {
  if (typeof wavPathOrBuffer === 'string') {
    const buf = await fs.readFile(wavPathOrBuffer);
    return parseWavBuffer(buf);
  }
  return parseWavBuffer(wavPathOrBuffer);
}

export function createMediaProbe(toolchain) {
  const defaultFfmpeg = toolchain?.ffmpeg?.path;
  const defaultFfprobe = toolchain?.ffprobe?.path;

  return {
    probeMp4(mp4Path, opts = {}) {
      return probeMp4(mp4Path, { ffprobePath: defaultFfprobe, ...opts });
    },
    extractKeyframes(mp4Path, framesOrTimes, outDir, opts = {}) {
      return extractKeyframes(mp4Path, framesOrTimes, outDir, {
        ffmpegPath: defaultFfmpeg,
        ...opts,
      });
    },
    parsePng,
    parsePngBuffer,
    analyzePng,
    analyzePngBuffer,
    checkEdgeBleed,
    computeContrastRatio,
    parseWav,
    parseWavBuffer,
  };
}
