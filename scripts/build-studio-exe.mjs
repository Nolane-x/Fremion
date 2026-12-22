import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');
export const MAX_STUDIO_EXE_BYTES = 204_800;

const PALETTE_RGBA = {
  bg: [0x06, 0x06, 0x08, 0xff],
  border: [0x27, 0x27, 0x2a, 0xff],
  ink: [0xf5, 0xf5, 0xf7, 0xff],
  amber: [0xea, 0xb3, 0x08, 0xff],
};

// Deterministic 11x7 pixel bitmap for "FM" monogram (row-major strings)
const FM_GLYPH_BITMAP = [
  '11110.10001',
  '10000.11011',
  '11100.10101',
  '10000.10001',
  '10000.10001',
  '10000.10001',
  '10000.10001',
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function renderObsidianPixels(size) {
  const rgba = new Uint8Array(size * size * 4);
  const setPx = (x, y, [r, g, b, a]) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = a;
  };

  // Fill Obsidian #060608 ground
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      setPx(x, y, PALETTE_RGBA.bg);
    }
  }

  // 1px (or proportional) subtle #27272A outer border
  const borderW = Math.max(1, Math.round(size / 32));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (x < borderW || y < borderW || x >= size - borderW || y >= size - borderW) {
        setPx(x, y, PALETTE_RGBA.border);
      }
    }
  }

  // #EAB308 amber editorial accent bar near bottom
  const barH = Math.max(2, Math.round(size * 0.1));
  const barPadX = Math.max(borderW + 1, Math.round(size * 0.14));
  const barY0 = size - borderW - barH - Math.max(1, Math.round(size * 0.08));
  for (let y = barY0; y < barY0 + barH; y++) {
    for (let x = barPadX; x < size - barPadX; x++) {
      setPx(x, y, PALETTE_RGBA.amber);
    }
  }

  // Crisp #F5F5F7 "FM" monogram centered above accent bar
  const glyphW = FM_GLYPH_BITMAP[0].length;
  const glyphH = FM_GLYPH_BITMAP.length;
  const availW = size - barPadX * 2;
  const availH = Math.max(glyphH, barY0 - borderW - Math.max(2, Math.round(size * 0.12)));
  const scale = Math.max(1, Math.floor(Math.min(availW / glyphW, availH / glyphH)));
  const drawW = glyphW * scale;
  const drawH = glyphH * scale;
  const ox = Math.floor((size - drawW) / 2);
  const oy = Math.floor((barY0 - drawH) / 2);

  for (let gy = 0; gy < glyphH; gy++) {
    const row = FM_GLYPH_BITMAP[gy];
    for (let gx = 0; gx < glyphW; gx++) {
      if (row[gx] !== '1') continue;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          setPx(ox + gx * scale + sx, oy + gy * scale + sy, PALETTE_RGBA.ink);
        }
      }
    }
  }

  return rgba;
}

function encodeRgbaAsIcoDib(size, rgba) {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andStride = Math.ceil(size / 32) * 4;
  const andSize = andStride * size;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8); // ICO DIB height = 2x (XOR + AND)
  buf.writeUInt16LE(1, 12); // planes
  buf.writeUInt16LE(32, 14); // bitCount
  buf.writeUInt32LE(0, 16); // BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20);

  // Bottom-up BGRA pixels
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const srcIdx = (srcY * size + x) * 4;
      const dstIdx = headerSize + (y * size + x) * 4;
      buf[dstIdx] = rgba[srcIdx + 2];     // B
      buf[dstIdx + 1] = rgba[srcIdx + 1]; // G
      buf[dstIdx + 2] = rgba[srcIdx];     // R
      buf[dstIdx + 3] = rgba[srcIdx + 3]; // A
    }
  }
  return buf;
}

export function encodeRgbaAsPng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4 + 1;
  const raw = Buffer.allocUnsafe(stride * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type 0
    raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), rowStart + 1);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Synthesize a deterministic multi-resolution Obsidian `.ico` (16, 32, 48 DIB + 256 PNG).
 */
export function generateObsidianIcoBuffer() {
  const sizes = [16, 32, 48, 256];
  const frames = sizes.map((size) => {
    const rgba = renderObsidianPixels(size);
    const data = size === 256 ? encodeRgbaAsPng(size, rgba) : encodeRgbaAsIcoDib(size, rgba);
    return { size, data };
  });

  const dirHeaderSize = 6;
  const entrySize = 16;
  const tableSize = dirHeaderSize + entrySize * frames.length;
  const totalPayload = frames.reduce((acc, f) => acc + f.data.length, 0);
  const out = Buffer.alloc(tableSize + totalPayload);

  out.writeUInt16LE(0, 0); // Reserved
  out.writeUInt16LE(1, 2); // Type = Icon
  out.writeUInt16LE(frames.length, 4);

  let offset = tableSize;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const entryOffset = dirHeaderSize + i * entrySize;
    out[entryOffset] = f.size >= 256 ? 0 : f.size;
    out[entryOffset + 1] = f.size >= 256 ? 0 : f.size;
    out[entryOffset + 2] = 0; // ColorCount
    out[entryOffset + 3] = 0; // Reserved
    out.writeUInt16LE(1, entryOffset + 4);  // Planes
    out.writeUInt16LE(32, entryOffset + 6); // BitCount
    out.writeUInt32LE(f.data.length, entryOffset + 8);
    out.writeUInt32LE(offset, entryOffset + 12);

    f.data.copy(out, offset);
    offset += f.data.length;
  }

  return out;
}

export function discoverCscCompiler({
  platform = process.platform,
  env = process.env,
  existsSync = fsSync.existsSync,
} = {}) {
  if (platform !== 'win32') {
    throw new Error(`Windows Desktop Studio .exe compilation requires win32 csc.exe (current platform: ${platform})`);
  }

  const override = env?.FREMION_CSC_PATH?.trim();
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`FREMION_CSC_PATH points to missing csc.exe: "${override}"`);
    }
    return override;
  }

  const winDir = env?.SystemRoot || env?.WINDIR || 'C:\\Windows';
  const candidates = [
    path.win32.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.win32.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const cand of candidates) {
    if (existsSync(cand)) return cand;
  }

  throw new Error(
    `Could not locate .NET Framework 4.x csc.exe in ${candidates.join(' or ')}.`,
  );
}

export async function buildStudioExe(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
  const sourcePath = path.resolve(options.sourcePath || path.join(repoRoot, 'desktop', 'FremionStudioLauncher.cs'));
  const outPath = path.resolve(options.outPath || path.join(repoRoot, 'dist', 'fremion-studio.exe'));
  const maxSizeBytes = options.maxSizeBytes ?? MAX_STUDIO_EXE_BYTES;

  if (!Number.isInteger(maxSizeBytes) || maxSizeBytes <= 0) {
    throw new RangeError(`maxSizeBytes must be a positive integer, got ${maxSizeBytes}`);
  }

  const cscPath = discoverCscCompiler();
  await fs.access(sourcePath);
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  const buildTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-ico-'));
  let icoPath;
  let iconBytes;

  try {
    if (options.iconPath) {
      icoPath = path.resolve(options.iconPath);
      iconBytes = fsSync.statSync(icoPath).size;
    } else {
      const icoBuffer = generateObsidianIcoBuffer();
      icoPath = path.join(buildTmpDir, 'fremion-studio.ico');
      await fs.writeFile(icoPath, icoBuffer);
      iconBytes = icoBuffer.length;
    }

    const args = [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      '/platform:anycpu',
      `/win32icon:${icoPath}`,
      `/out:${outPath}`,
      '/reference:System.dll',
      '/reference:System.Windows.Forms.dll',
      '/reference:System.Drawing.dll',
      '/reference:System.Core.dll',
      '/reference:System.Management.dll',
      '/reference:System.Web.Extensions.dll',
      sourcePath,
    ];

    try {
      await execFileAsync(cscPath, args, {
        cwd: repoRoot,
        windowsHide: true,
        timeout: 60_000,
      });
    } catch (err) {
      const stdout = err?.stdout ? `\n${err.stdout}` : '';
      const stderr = err?.stderr ? `\n${err.stderr}` : '';
      throw new Error(`csc.exe failed compiling ${sourcePath}: ${err.message}${stdout}${stderr}`, { cause: err });
    }

    const st = await fs.stat(outPath);
    if (!st.isFile() || st.size === 0) {
      throw new Error(`Compiled launcher missing or empty at "${outPath}"`);
    }
    if (st.size >= maxSizeBytes) {
      throw new Error(
        `Compiled launcher "${outPath}" (${st.size} bytes) exceeded maximum budget ${maxSizeBytes} bytes (< 200 KB).`,
      );
    }

    return {
      ok: true,
      outPath,
      sizeBytes: st.size,
      cscPath,
      iconBytes,
    };
  } finally {
    await fs.rm(buildTmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const isMain = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  : false;

if (isMain && !process.env.NODE_TEST_CONTEXT) {
  try {
    const res = await buildStudioExe();
    process.stdout.write(
      `Built ${res.outPath} (${res.sizeBytes} bytes, icon=${res.iconBytes} bytes) via ${res.cscPath}\n`,
    );
  } catch (err) {
    process.stderr.write(`Error: ${err?.message || err}\n`);
    process.exitCode = 1;
  }
}
