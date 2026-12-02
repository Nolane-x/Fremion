import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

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

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function makePngBuffer(opts = {}) {
  const width = opts.width ?? 64;
  const height = opts.height ?? 64;
  const colorType = opts.colorType ?? 6;
  if (colorType !== 2 && colorType !== 6) {
    throw new Error(`makePngBuffer supports colorType 2 or 6, got ${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const bg = opts.bgRgba ?? [6, 6, 8, 255];
  const rects = opts.rects ?? [];
  const filterMode = opts.filterMode ?? 0;
  const maxIdatSize = opts.maxIdatSize ?? 0;

  const rawRows = Buffer.allocUnsafe(height * width * bpp);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = bg[0] ?? 0;
      let g = bg[1] ?? 0;
      let b = bg[2] ?? 0;
      let a = bg[3] ?? 255;

      for (const rect of rects) {
        if (
          x >= rect.x &&
          x < rect.x + rect.width &&
          y >= rect.y &&
          y < rect.y + rect.height
        ) {
          r = rect.rgba[0];
          g = rect.rgba[1];
          b = rect.rgba[2];
          a = rect.rgba[3] ?? 255;
        }
      }

      const idx = (y * width + x) * bpp;
      rawRows[idx] = r;
      rawRows[idx + 1] = g;
      rawRows[idx + 2] = b;
      if (bpp === 4) rawRows[idx + 3] = a;
    }
  }

  const rowStride = width * bpp;
  const filtered = Buffer.allocUnsafe(height * (1 + rowStride));

  for (let y = 0; y < height; y++) {
    const fType = filterMode === 'mixed' ? (y % 5) : Number(filterMode);
    if (![0, 1, 2, 3, 4].includes(fType)) {
      throw new Error(`Invalid PNG filterMode: ${filterMode}`);
    }
    const dstRow = y * (1 + rowStride);
    filtered[dstRow] = fType;
    const srcRow = y * rowStride;
    const prevRow = (y - 1) * rowStride;

    for (let i = 0; i < rowStride; i++) {
      const xByte = rawRows[srcRow + i];
      const left = i >= bpp ? rawRows[srcRow + i - bpp] : 0;
      const up = y > 0 ? rawRows[prevRow + i] : 0;
      const upLeft = y > 0 && i >= bpp ? rawRows[prevRow + i - bpp] : 0;

      let out;
      if (fType === 0) out = xByte;
      else if (fType === 1) out = (xByte - left) & 0xff;
      else if (fType === 2) out = (xByte - up) & 0xff;
      else if (fType === 3) out = (xByte - ((left + up) >> 1)) & 0xff;
      else out = (xByte - paethPredictor(left, up, upLeft)) & 0xff;

      filtered[dstRow + 1 + i] = out;
    }
  }

  const compressed = zlib.deflateSync(filtered);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idatChunks = [];
  if (maxIdatSize > 0 && compressed.length > maxIdatSize) {
    for (let off = 0; off < compressed.length; off += maxIdatSize) {
      idatChunks.push(makePngChunk('IDAT', compressed.subarray(off, off + maxIdatSize)));
    }
  } else {
    idatChunks.push(makePngChunk('IDAT', compressed));
  }

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    ...idatChunks,
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function writeTempPng(dir, opts = {}) {
  await fs.mkdir(dir, { recursive: true });
  const fileName = opts.fileName ?? 'fixture.png';
  const outPath = path.join(dir, fileName);
  await fs.writeFile(outPath, makePngBuffer(opts));
  return outPath;
}

function makeRiffChunk(id, payload) {
  const idBuf = Buffer.from(id.padEnd(4, ' ').slice(0, 4), 'ascii');
  const sizeBuf = Buffer.allocUnsafe(4);
  sizeBuf.writeUInt32LE(payload.length, 0);
  const pad = payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([idBuf, sizeBuf, payload, pad]);
}

export function makeWavBuffer(opts = {}) {
  const sampleRate = opts.sampleRate ?? 48000;
  const channels = opts.channels ?? 2;
  const bitsPerSample = opts.bitsPerSample ?? 16;
  const audioFormat = opts.audioFormat ?? 1;
  const durationSec = opts.durationSec ?? 0.25;
  const frequency = opts.frequency ?? 440;
  const amplitude = opts.amplitude ?? 0.25;
  const extraChunks = opts.extraChunks ?? [];

  if (![1, 3].includes(audioFormat)) {
    throw new Error(`makeWavBuffer supports audioFormat 1 or 3, got ${audioFormat}`);
  }
  if (audioFormat === 3 && bitsPerSample !== 32) {
    throw new Error('Float32 WAV requires bitsPerSample=32');
  }
  if (audioFormat === 1 && ![16, 24, 32].includes(bitsPerSample)) {
    throw new Error(`PCM WAV supports bitsPerSample 16, 24, or 32, got ${bitsPerSample}`);
  }

  const totalFrames = Math.max(1, Math.round(sampleRate * durationSec));
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  const fmtPayload = Buffer.allocUnsafe(16);
  fmtPayload.writeUInt16LE(audioFormat, 0);
  fmtPayload.writeUInt16LE(channels, 2);
  fmtPayload.writeUInt32LE(sampleRate, 4);
  fmtPayload.writeUInt32LE(byteRate, 8);
  fmtPayload.writeUInt16LE(blockAlign, 12);
  fmtPayload.writeUInt16LE(bitsPerSample, 14);

  const dataPayload = Buffer.allocUnsafe(totalFrames * blockAlign);
  for (let frame = 0; frame < totalFrames; frame++) {
    const t = frame / sampleRate;
    const rawSample = amplitude * Math.sin(2 * Math.PI * frequency * t);
    const clamped = Math.max(-1, Math.min(1, rawSample));

    for (let ch = 0; ch < channels; ch++) {
      const off = (frame * channels + ch) * bytesPerSample;
      if (audioFormat === 3) {
        dataPayload.writeFloatLE(clamped, off);
      } else if (bitsPerSample === 16) {
        const val = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767)));
        dataPayload.writeInt16LE(val, off);
      } else if (bitsPerSample === 24) {
        const val = Math.max(-8388608, Math.min(8388607, Math.round(clamped * 8388607)));
        dataPayload[off] = val & 0xff;
        dataPayload[off + 1] = (val >> 8) & 0xff;
        dataPayload[off + 2] = (val >> 16) & 0xff;
      } else {
        const val = Math.max(-2147483648, Math.min(2147483647, Math.round(clamped * 2147483647)));
        dataPayload.writeInt32LE(val, off);
      }
    }
  }

  const beforeFmt = [];
  const beforeData = [];
  const afterData = [];
  for (const chunk of extraChunks) {
    const payload = Buffer.isBuffer(chunk.data)
      ? chunk.data
      : Buffer.from(String(chunk.data ?? ''), 'utf8');
    const encoded = makeRiffChunk(chunk.id || 'JUNK', payload);
    if (chunk.position === 'beforeFmt') beforeFmt.push(encoded);
    else if (chunk.position === 'afterData') afterData.push(encoded);
    else beforeData.push(encoded);
  }

  const body = Buffer.concat([
    Buffer.from('WAVE', 'ascii'),
    ...beforeFmt,
    makeRiffChunk('fmt ', fmtPayload),
    ...beforeData,
    makeRiffChunk('data', dataPayload),
    ...afterData,
  ]);

  const riffHeader = Buffer.allocUnsafe(8);
  riffHeader.write('RIFF', 0, 'ascii');
  riffHeader.writeUInt32LE(body.length, 4);
  return Buffer.concat([riffHeader, body]);
}

export async function writeTempWav(dir, opts = {}) {
  await fs.mkdir(dir, { recursive: true });
  const fileName = opts.fileName ?? 'fixture.wav';
  const outPath = path.join(dir, fileName);
  await fs.writeFile(outPath, makeWavBuffer(opts));
  return outPath;
}

export function makeValidExcalidraw(opts = {}) {
  const titleText = (opts.title ?? 'Đạo hàm & Tích phân').normalize('NFC');
  const latex = opts.latex ?? '\\int_0^1 x^2 \\, dx = \\frac{1}{3}';
  const elements = [
    {
      id: 'frame_shot_1',
      type: 'frame',
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      angle: 0,
      strokeColor: '#27272A',
      backgroundColor: 'transparent',
      opacity: 100,
      name: 'Shot 01',
      isDeleted: false,
      customData: {
        fremion: {
          nodeType: 'Group',
          nodeId: 'shot_01',
          beatId: 'beat_01',
          enterAt: 0,
          duration: 3.0,
        },
      },
    },
    {
      id: 'box_highlight',
      type: 'rectangle',
      x: 460,
      y: 360,
      width: 1000,
      height: 280,
      angle: 0,
      strokeColor: '#EAB308',
      backgroundColor: 'transparent',
      opacity: 100,
      roundness: { type: 3 },
      boundElements: [{ id: 'arrow_1', type: 'arrow' }],
      isDeleted: false,
      customData: {
        fremion: {
          nodeType: 'HighlightBox',
          nodeId: 'box_highlight',
          beatId: 'beat_01',
          enterAt: 0.4,
          duration: 0.5,
          ease: 'power3.inOut',
          sfx: 'tick',
        },
      },
    },
    {
      id: 'txt_title_vi',
      type: 'text',
      x: 560,
      y: 220,
      width: 800,
      height: 64,
      angle: 0,
      strokeColor: '#F5F5F7',
      backgroundColor: 'transparent',
      opacity: 100,
      text: titleText,
      fontSize: 42,
      fontFamily: 1,
      textAlign: 'center',
      verticalAlign: 'middle',
      isDeleted: false,
      customData: {
        fremion: {
          nodeType: 'TextNode',
          nodeId: 'txt_title_vi',
          beatId: 'beat_01',
          enterAt: 0.1,
          duration: 0.6,
          ease: 'expo.out',
          sfx: 'whoosh',
        },
      },
    },
    {
      id: 'eq_integral',
      type: 'text',
      x: 610,
      y: 440,
      width: 700,
      height: 110,
      angle: 0,
      strokeColor: '#F5F5F7',
      backgroundColor: 'transparent',
      opacity: 100,
      text: `$$${latex}$$`,
      fontSize: 36,
      fontFamily: 3,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: 'box_highlight',
      isDeleted: false,
      customData: {
        fremion: {
          nodeType: 'MathExpr',
          nodeId: 'eq_integral',
          beatId: 'beat_01',
          enterAt: 0.5,
          duration: 0.65,
          ease: 'power3.inOut',
          sfx: 'chime',
          latex,
          props: { displayMode: true },
        },
      },
    },
    {
      id: 'arrow_1',
      type: 'arrow',
      x: 960,
      y: 290,
      width: 0,
      height: 70,
      points: [
        [0, 0],
        [0, 70],
      ],
      angle: 0,
      strokeColor: '#60A5FA',
      backgroundColor: 'transparent',
      opacity: 100,
      startBinding: { elementId: 'txt_title_vi', focus: 0, gap: 6 },
      endBinding: { elementId: 'box_highlight', focus: 0, gap: 6 },
      isDeleted: false,
    },
    {
      id: 'sketch_curve',
      type: 'freedraw',
      x: 240,
      y: 700,
      width: 300,
      height: 120,
      points: [
        [0, 120],
        [100, 80],
        [200, 35],
        [300, 0],
      ],
      angle: 0,
      strokeColor: '#60A5FA',
      backgroundColor: 'transparent',
      opacity: 90,
      isDeleted: false,
    },
  ];

  if (opts.includeDeleted) {
    elements.push({
      id: 'deleted_ghost',
      type: 'rectangle',
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      strokeColor: '#F87171',
      opacity: 100,
      isDeleted: true,
    });
  }

  if (opts.includeLegacy) {
    elements.push({
      id: 'legacy_rect',
      type: 'rectangle',
      x: 1500,
      y: 740,
      width: 180,
      height: 90,
      angle: 0,
      strokeColor: '#A1A1AA',
      backgroundColor: 'transparent',
      opacity: 100,
      strokeSharpness: 'round',
      boundElementIds: ['arrow_1'],
      isDeleted: false,
    });
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements,
    appState: {
      gridSize: null,
      viewBackgroundColor: '#060608',
      theme: 'dark',
    },
    files: {},
  };
}

export function makeMalformedExcalidraw(kind = 'wrong-type') {
  switch (kind) {
    case 'wrong-type':
      return { type: 'not-excalidraw', version: 2, elements: [], appState: {}, files: {} };
    case 'missing-elements':
      return { type: 'excalidraw', version: 2, elements: null, appState: {}, files: {} };
    case 'invalid-json-text':
      return '{ "type": "excalidraw", broken';
    case 'null':
      return null;
    case 'bad-version':
      return { type: 'excalidraw', version: 999, elements: [], appState: {}, files: {} };
    case 'corrupt-element':
      return {
        type: 'excalidraw',
        version: 2,
        elements: [{ x: 'NaN' }],
        appState: {},
        files: {},
      };
    default:
      throw new Error(`Unknown malformed excalidraw kind: ${kind}`);
  }
}

export function makeFremionSceneSource(opts = {}) {
  const id = opts.id ?? 'e2e-fixture-scene';
  const durationInFrames = opts.durationInFrames ?? 120;
  const title = (opts.title ?? 'Định lý Cơ bản của Giải tích').normalize('NFC');
  const latex = opts.latex ?? '\\int_a^b f\'(x)\\,dx = f(b) - f(a)';
  const sfx = opts.sfx ?? 'chime';
  const repoRoot = opts.repoRoot ?? process.cwd();
  const importFrom =
    opts.importFrom ?? pathToFileURL(path.join(repoRoot, 'src', 'index.js')).href;
  const withDelayRender = Boolean(opts.withDelayRender);
  const withVoiceover = Boolean(opts.withVoiceover);
  const violation = opts.violation ?? null;

  const titleColor = violation === 'contrast' ? '#121216' : '#F5F5F7';
  const titleX = violation === 'bleed' ? -955 : 0;
  const titleY = violation === 'overlap' ? 0 : -140;
  const eqY = violation === 'overlap' ? 0 : 40;

  return `import { PALETTE, TextNode, MathExpr } from ${JSON.stringify(importFrom)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = ${durationInFrames};
export const defaultProps = {
  title: ${JSON.stringify(title)},
  latex: ${JSON.stringify(latex)},
};

export async function setup(ctx) {
  const { stage, timeline, audio, props, delayRender, continueRender } = ctx;
  const token = ${withDelayRender ? "delayRender('fixture-async-setup')" : 'null'};

  const heading = new TextNode({
    id: 'heading',
    text: (props?.title ?? defaultProps.title).normalize('NFC'),
    x: ${titleX},
    y: ${titleY},
    fontSize: 48,
    color: ${JSON.stringify(titleColor)} ?? PALETTE.ink,
    opacity: 0,
  });

  const equation = new MathExpr({
    id: 'equation',
    latex: props?.latex ?? defaultProps.latex,
    x: 0,
    y: ${eqY},
    color: PALETTE.ink,
    opacity: 0,
  });

  stage.add(heading);
  stage.add(equation);

  timeline.to(heading, { opacity: 1 }, { at: 0, duration: 0.5, ease: 'expo.out' });
  timeline.to(equation, { opacity: 1 }, { at: 0.4, duration: 0.65, ease: 'power3.inOut' });

  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx({ time: 0.4, preset: ${JSON.stringify(sfx)}, volume: 0.7, pitch: 1, pan: 0, seed: 42 });
  }
${
  withVoiceover
    ? `
  if (audio && typeof audio.addVoiceover === 'function' && props?.voiceTrack) {
    audio.addVoiceover(props.voiceTrack);
  }`
    : ''
}
  if (token !== null) {
    await Promise.resolve();
    continueRender(token);
  }
}

export function evaluate(frame) {
  return { frame };
}

export default {
  id,
  width,
  height,
  fps,
  durationInFrames,
  defaultProps,
  setup,
  evaluate,
};
`;
}

export async function writeFremionScene(dir, opts = {}) {
  await fs.mkdir(dir, { recursive: true });
  const fileName = opts.fileName ?? 'scene.js';
  const outPath = path.join(dir, fileName);
  await fs.writeFile(outPath, makeFremionSceneSource(opts), 'utf8');
  return outPath;
}

function shortTextHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function createMockVoiceoverAdapter(opts = {}) {
  const adapterId = opts.id ?? 'e2e-mock-voiceover';
  const sampleRate = opts.sampleRate ?? 48000;
  const languageDefault = opts.language ?? 'vi';
  let synthCounter = 0;

  return {
    id: adapterId,
    async listVoices() {
      return [
        { id: 'vi-north-1', name: 'Vietnamese Studio Mock', language: 'vi' },
        { id: 'en-us-1', name: 'English Studio Mock', language: 'en' },
      ];
    },
    async synthesize({ text, language = languageDefault, voiceId = 'vi-north-1', speed = 1.0, outputDir }) {
      if (!outputDir) {
        throw new Error('VoiceoverAdapter.synthesize requires outputDir');
      }
      await fs.mkdir(outputDir, { recursive: true });
      synthCounter += 1;
      const normalizedText = String(text ?? '').normalize('NFC').trim();
      const words = normalizedText ? normalizedText.split(/\s+/) : [];
      const safeSpeed = speed > 0 ? speed : 1.0;
      const wordStep = 0.3 / safeSpeed;
      const durationSec = Math.max(0.25, Number((words.length * wordStep).toFixed(4)));
      const fileTag = `${String(synthCounter).padStart(3, '0')}-${words.length}-${shortTextHash(normalizedText)}`;
      const fileName = `vo-${language}-${voiceId}-${fileTag}.wav`;
      const audioPath = path.join(outputDir, fileName);

      await fs.writeFile(
        audioPath,
        makeWavBuffer({
          sampleRate,
          channels: 2,
          bitsPerSample: 16,
          durationSec,
          frequency: language === 'vi' ? 330 : 440,
          amplitude: 0.2,
        }),
      );

      const wordTimings = words.map((word, idx) => ({
        word,
        start: Number((idx * wordStep).toFixed(4)),
        end: Number(((idx + 1) * wordStep).toFixed(4)),
      }));

      return {
        audioPath,
        durationSec,
        sampleRate,
        wordTimings,
      };
    },
  };
}

export function makeVoiceoverAdapterSource(opts = {}) {
  const id = opts.id ?? 'e2e-mock-voiceover';
  return `import fs from 'node:fs/promises';
import path from 'node:path';

export const id = ${JSON.stringify(id)};

let synthCounter = 0;

function shortTextHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export async function listVoices() {
  return [
    { id: 'vi-north-1', name: 'Vietnamese Studio Mock', language: 'vi' },
    { id: 'en-us-1', name: 'English Studio Mock', language: 'en' },
  ];
}

export async function synthesize({ text, language = 'vi', voiceId = 'vi-north-1', speed = 1.0, outputDir }) {
  if (!outputDir) {
    throw new Error('VoiceoverAdapter.synthesize requires outputDir');
  }
  await fs.mkdir(outputDir, { recursive: true });
  synthCounter += 1;
  const normalizedText = String(text ?? '').normalize('NFC').trim();
  const words = normalizedText ? normalizedText.split(/\\s+/).filter(Boolean) : [];
  const step = 0.3 / (speed > 0 ? speed : 1.0);
  const durationSec = Math.max(0.25, Number((words.length * step).toFixed(4)));
  const sampleRate = 48000;
  const channels = 2;
  const totalFrames = Math.max(1, Math.round(sampleRate * durationSec));
  const dataSize = totalFrames * channels * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < totalFrames; i++) {
    const sample = Math.round(0.2 * 32767 * Math.sin((2 * Math.PI * 330 * i) / sampleRate));
    buf.writeInt16LE(sample, 44 + i * 4);
    buf.writeInt16LE(sample, 46 + i * 4);
  }
  const fileTag = \`\${String(synthCounter).padStart(3, '0')}-\${words.length}-\${shortTextHash(normalizedText)}\`;
  const audioPath = path.join(outputDir, \`vo-\${language}-\${voiceId}-\${fileTag}.wav\`);
  await fs.writeFile(audioPath, buf);
  return {
    audioPath,
    durationSec,
    sampleRate,
    wordTimings: words.map((word, idx) => ({
      word,
      start: Number((idx * step).toFixed(4)),
      end: Number(((idx + 1) * step).toFixed(4)),
    })),
  };
}

export default { id, listVoices, synthesize };
`;
}

export async function writeVoiceoverAdapter(dir, opts = {}) {
  await fs.mkdir(dir, { recursive: true });
  const fileName = opts.fileName ?? 'mock-voiceover-adapter.mjs';
  const outPath = path.join(dir, fileName);
  await fs.writeFile(outPath, makeVoiceoverAdapterSource(opts), 'utf8');
  return outPath;
}

export function makeDirectorBrief(opts = {}) {
  const language = opts.language ?? 'vi';
  const title = (
    opts.title ??
    (language === 'vi'
      ? 'Vì Sao Đạo Hàm Là Độ Dốc Tiếp Tuyến?'
      : 'Why Is the Derivative the Slope of the Tangent?')
  ).normalize('NFC');

  return {
    id: opts.id ?? `director-brief-${language}`,
    title,
    language,
    fps: 60,
    width: 1920,
    height: 1080,
    hookParadox: (
      opts.hookParadox ??
      (language === 'vi'
        ? 'Khi hai điểm tiến sát về 0, phân số 0/0 bỗng trở thành một con số chính xác.'
        : 'As two points collapse together, 0/0 suddenly becomes an exact number.')
    ).normalize('NFC'),
    accentBudget: opts.accentBudget ?? ['#EAB308', '#60A5FA'],
    chapters: opts.chapters ?? [
      { id: 'ch_01', title: language === 'vi' ? 'NGHỊCH LÝ 0/0' : 'THE 0/0 PARADOX', startSec: 0.0 },
      { id: 'ch_02', title: language === 'vi' ? 'CÁT TUYẾN HỘI TỤ' : 'CONVERGING SECANTS', startSec: 3.0 },
    ],
    beats: opts.beats ?? [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0.0,
        end: 3.0,
        narration: (
          language === 'vi'
            ? 'Nếu bạn chia quãng đường bằng không cho thời gian bằng không, toán học sụp đổ.'
            : 'Divide zero distance by zero time and arithmetic breaks down.'
        ).normalize('NFC'),
        visualIntent: 'Center equation f\'(x) = 0/0 with coral cross-out over #060608 void',
        camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'eq_paradox' },
        nodes: ['eq_paradox', 'cross_paradox'],
        sfx: ['subDrop', 'whoosh'],
      },
      {
        id: 'beat_02',
        chapter: 'ch_02',
        start: 3.0,
        end: 6.0,
        narration: (
          language === 'vi'
            ? 'Nhưng khi khoảng cách tiến dần về không, cát tuyến hội tụ thành tiếp tuyến.'
            : 'Yet as the interval shrinks toward zero, the secant converges to the tangent.'
        ).normalize('NFC'),
        visualIntent: 'Plot y = x^2 with sliding secant converging into amber tangent line',
        camera: { x: 0, y: 0, zoom: 1.1, focusNodeId: 'plot_tangent' },
        nodes: ['plot_tangent', 'eq_limit'],
        sfx: ['chime'],
      },
    ],
  };
}
