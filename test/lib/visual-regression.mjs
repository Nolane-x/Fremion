/**
 * Pure-JS Zero-Dependency Visual Regression Harness (Wave 9 Milestone 6 / ADR-042)
 *
 * Uses only Node.js built-ins (`node:zlib`, `node:fs/promises`, `node:path`).
 * Supports full 8-bit RGB/RGBA PNG decoding/encoding across all 5 PNG scanline filters
 * (None, Sub, Up, Average, Paeth), windowed 8x8 SSIM, MAE, PSNR, diff PNG generation,
 * golden image assertions, and bit-identical frame determinism verification.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precomputed IEEE 802.3 CRC32 lookup table
const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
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

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

/**
 * Decode an 8-bit RGB (colorType 2) or RGBA (colorType 6) non-interlaced PNG buffer
 * supporting all 5 PNG scanline filters (None, Sub, Up, Average, Paeth).
 */
export function decodePngRgba(buffer) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    throw new TypeError('decodePngRgba expects a Buffer or Uint8Array');
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatChunks = [];

  let offset = 8;
  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      throw new Error(`Truncated PNG chunk header at offset ${offset}`);
    }
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) {
      throw new Error(`Invalid CRC32 for PNG chunk "${type}"`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (length !== 13) throw new Error(`Invalid IHDR length: ${length}`);
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const compression = chunkData[10];
      const filterMethod = chunkData[11];
      interlace = chunkData[12];
      if (width <= 0 || height <= 0) {
        throw new RangeError(`Invalid PNG dimensions ${width}x${height}`);
      }
      if (bitDepth !== 8) {
        throw new Error(`Unsupported PNG bitDepth ${bitDepth} (only 8-bit supported)`);
      }
      if (colorType !== 2 && colorType !== 6) {
        throw new Error(`Unsupported PNG colorType ${colorType} (only RGB=2 and RGBA=6 supported)`);
      }
      if (compression !== 0 || filterMethod !== 0 || interlace !== 0) {
        throw new Error(`Unsupported PNG encoding (compression=${compression}, filter=${filterMethod}, interlace=${interlace})`);
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      if (length !== 0) {
        throw new Error(`Invalid IEND length: ${length}`);
      }
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || idatChunks.length === 0) {
    throw new Error('PNG missing required IHDR or IDAT chunks');
  }
  if (!sawIend) {
    throw new Error('PNG missing required IEND chunk');
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const expectedRawLen = height * (stride + 1);
  if (raw.length < expectedRawLen) {
    throw new Error(`Inflated PNG data too short: got ${raw.length}, expected ${expectedRawLen}`);
  }

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const filtByte = raw[rowStart + 1 + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[prevRow + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[prevRow + x - bpp] : 0;
      let val;
      if (filter === 0) {
        val = filtByte;
      } else if (filter === 1) {
        val = (filtByte + a) & 0xff;
      } else if (filter === 2) {
        val = (filtByte + b) & 0xff;
      } else if (filter === 3) {
        val = (filtByte + ((a + b) >>> 1)) & 0xff;
      } else if (filter === 4) {
        val = (filtByte + paethPredictor(a, b, c)) & 0xff;
      } else {
        throw new Error(`Unknown PNG scanline filter type ${filter} on row ${y}`);
      }
      recon[dstRow + x] = val;
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: recon };
  }

  // Expand RGB -> RGBA with opaque alpha 255
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

/**
 * Encode an 8-bit RGBA `Uint8Array` into a valid PNG `Buffer` (with CRC32 + zlib).
 * Supports `opts.filterType` in `0..4` (None, Sub, Up, Average, Paeth) and `opts.colorType` (`6` RGBA or `2` RGB).
 */
export function encodePngRgba(width, height, rgba, opts = {}) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`encodePngRgba requires positive integer dimensions, got ${width}x${height}`);
  }
  if (!(rgba instanceof Uint8Array) && !Buffer.isBuffer(rgba)) {
    throw new TypeError('encodePngRgba expects Uint8Array or Buffer rgba data');
  }
  if (rgba.length !== width * height * 4) {
    throw new RangeError(`encodePngRgba expected ${width * height * 4} bytes, got ${rgba.length}`);
  }

  const filterType = opts.filterType ?? 0;
  if (!Number.isInteger(filterType) || filterType < 0 || filterType > 4) {
    throw new RangeError(`encodePngRgba filterType must be integer 0..4, got ${filterType}`);
  }
  const colorType = opts.colorType ?? 6;
  if (colorType !== 2 && colorType !== 6) {
    throw new RangeError(`encodePngRgba colorType must be 2 (RGB) or 6 (RGBA), got ${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  let srcPixels;
  if (bpp === 4) {
    srcPixels = rgba;
  } else {
    srcPixels = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      srcPixels[j] = rgba[i];
      srcPixels[j + 1] = rgba[i + 1];
      srcPixels[j + 2] = rgba[i + 2];
    }
  }

  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const outRow = y * (stride + 1);
    raw[outRow] = filterType;
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const cur = srcPixels[rowOff + x];
      const a = x >= bpp ? srcPixels[rowOff + x - bpp] : 0;
      const b = y > 0 ? srcPixels[prevOff + x] : 0;
      const c = (x >= bpp && y > 0) ? srcPixels[prevOff + x - bpp] : 0;
      let filtered;
      if (filterType === 0) {
        filtered = cur;
      } else if (filterType === 1) {
        filtered = (cur - a) & 0xff;
      } else if (filterType === 2) {
        filtered = (cur - b) & 0xff;
      } else if (filterType === 3) {
        filtered = (cur - ((a + b) >>> 1)) & 0xff;
      } else {
        filtered = (cur - paethPredictor(a, b, c)) & 0xff;
      }
      raw[outRow + 1 + x] = filtered;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = zlib.deflateSync(raw, { level: opts.level ?? 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function computeWindowedSsim(rgbaA, rgbaB, width, height, blockSize = 8) {
  // Wang et al. (2004) luminance SSIM on 8x8 blocks (Rec.709 Y)
  const C1 = (0.01 * 255) ** 2; // 6.5025
  const C2 = (0.03 * 255) ** 2; // 58.5225

  const lumA = new Float64Array(width * height);
  const lumB = new Float64Array(width * height);
  for (let i = 0, p = 0; p < width * height; p++, i += 4) {
    lumA[p] = 0.2126 * rgbaA[i] + 0.7152 * rgbaA[i + 1] + 0.0722 * rgbaA[i + 2];
    lumB[p] = 0.2126 * rgbaB[i] + 0.7152 * rgbaB[i + 1] + 0.0722 * rgbaB[i + 2];
  }

  let ssimSum = 0;
  let blockCount = 0;

  for (let by = 0; by < height; by += blockSize) {
    const bh = Math.min(blockSize, height - by);
    for (let bx = 0; bx < width; bx += blockSize) {
      const bw = Math.min(blockSize, width - bx);
      const n = bw * bh;
      let sumA = 0;
      let sumB = 0;
      for (let y = 0; y < bh; y++) {
        const row = (by + y) * width + bx;
        for (let x = 0; x < bw; x++) {
          sumA += lumA[row + x];
          sumB += lumB[row + x];
        }
      }
      const muA = sumA / n;
      const muB = sumB / n;

      let varA = 0;
      let varB = 0;
      let covAB = 0;
      for (let y = 0; y < bh; y++) {
        const row = (by + y) * width + bx;
        for (let x = 0; x < bw; x++) {
          const da = lumA[row + x] - muA;
          const db = lumB[row + x] - muB;
          varA += da * da;
          varB += db * db;
          covAB += da * db;
        }
      }
      varA /= n;
      varB /= n;
      covAB /= n;

      const num = (2 * muA * muB + C1) * (2 * covAB + C2);
      const den = (muA * muA + muB * muB + C1) * (varA + varB + C2);
      ssimSum += den > 0 ? num / den : 1;
      blockCount += 1;
    }
  }

  return blockCount > 0 ? ssimSum / blockCount : 1;
}

/**
 * Compare two PNG buffers with pixel diff ratio, MAE, max channel diff, PSNR, windowed 8x8 SSIM,
 * and optional visual diff PNG output.
 */
export function comparePngBuffers(actualBuf, expectedBuf, opts = {}) {
  const actual = decodePngRgba(actualBuf);
  const expected = decodePngRgba(expectedBuf);

  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new RangeError(
      `PNG dimension mismatch: actual ${actual.width}x${actual.height} vs expected ${expected.width}x${expected.height}`,
    );
  }

  const { width, height } = actual;
  const totalPixels = width * height;
  const channelTolerance = opts.channelTolerance ?? 0;
  const maxDiffRatio = opts.maxDiffRatio ?? 0.005;
  const minSsim = opts.minSsim ?? 0.99;
  const maxMae = opts.maxMae ?? 2.0;
  const generateDiff = Boolean(opts.generateDiff ?? false);

  const a = actual.rgba;
  const b = expected.rgba;
  const diffRgba = generateDiff ? new Uint8Array(totalPixels * 4) : null;

  let diffPixels = 0;
  let absSum = 0;
  let sqSum = 0;
  let maxChannelDiff = 0;

  for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const da = Math.abs(a[i + 3] - b[i + 3]);

    const maxPx = Math.max(dr, dg, db, da);
    if (maxPx > maxChannelDiff) maxChannelDiff = maxPx;
    absSum += dr + dg + db + da;
    sqSum += dr * dr + dg * dg + db * db;

    const isDiff = maxPx > channelTolerance;
    if (isDiff) diffPixels += 1;

    if (diffRgba) {
      if (isDiff) {
        const boost = Math.min(255, Math.max(96, maxPx * 2));
        diffRgba[i] = boost;
        diffRgba[i + 1] = Math.round(boost * 0.28);
        diffRgba[i + 2] = Math.round(boost * 0.36);
        diffRgba[i + 3] = 255;
      } else {
        const gray = Math.round((0.2126 * b[i] + 0.7152 * b[i + 1] + 0.0722 * b[i + 2]) * 0.35);
        diffRgba[i] = gray;
        diffRgba[i + 1] = gray;
        diffRgba[i + 2] = gray;
        diffRgba[i + 3] = 255;
      }
    }
  }

  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;
  const mae = totalPixels > 0 ? absSum / (totalPixels * 4) : 0;
  const mseRgb = totalPixels > 0 ? sqSum / (totalPixels * 3) : 0;
  const psnr = mseRgb === 0 ? Infinity : 10 * Math.log10((255 * 255) / mseRgb);
  const ssim = maxChannelDiff === 0 ? 1.0 : computeWindowedSsim(a, b, width, height, opts.ssimBlockSize ?? 8);
  const passed = diffRatio <= maxDiffRatio && ssim >= minSsim && mae <= maxMae;

  const result = {
    width,
    height,
    totalPixels,
    diffPixels,
    diffRatio,
    mae,
    maxChannelDiff,
    psnr,
    ssim,
    passed,
  };

  if (diffRgba) {
    result.diffPngBuffer = encodePngRgba(width, height, diffRgba);
  }
  return result;
}

/**
 * Assert pixel-for-pixel determinism (`diffPixels === 0`, `mae === 0`, `ssim === 1.0`)
 * across two independent frame renders, returning a `byteEqual` diagnostic.
 * Set `opts.requireByteEqual = true` to also throw if encoded PNG bytes differ.
 */
export function assertBitIdenticalFrames(bufA, bufB, label = 'frame', opts = {}) {
  let resolvedLabel = label;
  let safeOpts = opts;
  if (typeof label === 'object' && label !== null) {
    safeOpts = label;
    resolvedLabel = label.label ?? 'frame';
  }
  const requireByteEqual = Boolean(safeOpts?.requireByteEqual ?? false);

  if (!Buffer.isBuffer(bufA) && !(bufA instanceof Uint8Array)) {
    throw new TypeError(`assertBitIdenticalFrames(${resolvedLabel}): bufA must be a Buffer or Uint8Array`);
  }
  if (!Buffer.isBuffer(bufB) && !(bufB instanceof Uint8Array)) {
    throw new TypeError(`assertBitIdenticalFrames(${resolvedLabel}): bufB must be a Buffer or Uint8Array`);
  }
  const a = Buffer.isBuffer(bufA) ? bufA : Buffer.from(bufA.buffer, bufA.byteOffset, bufA.byteLength);
  const b = Buffer.isBuffer(bufB) ? bufB : Buffer.from(bufB.buffer, bufB.byteOffset, bufB.byteLength);

  const cmp = comparePngBuffers(a, b, {
    channelTolerance: 0,
    maxDiffRatio: 0,
    minSsim: 1.0,
    maxMae: 0,
  });
  const byteEqual = a.equals(b);
  if (cmp.diffPixels !== 0 || cmp.mae !== 0 || cmp.ssim !== 1.0) {
    throw new Error(
      `Determinism failure for ${resolvedLabel}: diffPixels=${cmp.diffPixels}/${cmp.totalPixels} (${(cmp.diffRatio * 100).toFixed(4)}%), mae=${cmp.mae.toFixed(4)}, ssim=${cmp.ssim.toFixed(6)}`,
    );
  }
  if (requireByteEqual && !byteEqual) {
    throw new Error(
      `Determinism failure for ${resolvedLabel}: decoded pixels match but encoded PNG bytes differ (lenA=${a.length}, lenB=${b.length})`,
    );
  }
  return {
    ...cmp,
    byteEqual,
    passed: true,
  };
}

/**
 * Compare `actualBuf` against a golden PNG file on disk (or update it when `updateGolden` / `FREMION_UPDATE_GOLDEN=1`).
 */
export async function assertVisualMatch(actualBuf, goldenPath, opts = {}) {
  const shouldUpdate = Boolean(opts.updateGolden || process.env.FREMION_UPDATE_GOLDEN === '1');
  if (shouldUpdate) {
    await fs.mkdir(path.dirname(goldenPath), { recursive: true });
    await fs.writeFile(goldenPath, actualBuf);
    return {
      updated: true,
      passed: true,
      goldenPath,
    };
  }

  const expectedBuf = await fs.readFile(goldenPath);
  const report = comparePngBuffers(actualBuf, expectedBuf, {
    ...opts,
    generateDiff: Boolean(opts.generateDiff || opts.diffPath),
  });

  if (!report.passed) {
    if (opts.diffPath && report.diffPngBuffer) {
      await fs.mkdir(path.dirname(opts.diffPath), { recursive: true });
      await fs.writeFile(opts.diffPath, report.diffPngBuffer);
    }
    throw new Error(
      `Visual regression mismatch against "${goldenPath}": diffPixels=${report.diffPixels}/${report.totalPixels} (${(report.diffRatio * 100).toFixed(3)}%), ssim=${report.ssim.toFixed(5)}, mae=${report.mae.toFixed(3)}, maxChannelDiff=${report.maxChannelDiff}`,
    );
  }

  return {
    updated: false,
    goldenPath,
    ...report,
  };
}
