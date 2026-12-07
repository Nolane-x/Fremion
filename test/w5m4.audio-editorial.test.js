import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { RenderGate } from '../src/core/composition.js';
import { Stage } from '../src/core/stage.js';
import { Timeline, validateVoiceoverSchedule, autoSlackVoiceoverSchedule } from '../src/core/timeline.js';
import {
  AMBIENT_SCORE_PRESETS,
  AMBIENT_SCORE_SCALES,
  AmbientScore,
  generateAmbientScoreSamples,
  validateAmbientScoreRecipe,
} from '../src/audio/ambient-score.js';
import { OfflineMixer, mixAudioGraph, createTimelineAudioBridge } from '../src/audio/offline-mixer.js';
import { WebAudioPlayer } from '../src/audio/webaudio-player.js';
import { decodeWav, encodeWav } from '../src/audio/wav-encoder.js';
import { measureLoudnessLufs } from '../src/audio/loudness.js';
import {
  MockSilentVoiceAdapter,
  HttpTtsAdapter,
  estimateVoiceoverDuration,
  computeVoiceoverWordCues,
  alignBeatDurations,
} from '../src/audio/voiceover-adapter.js';
import { computeContrastRatio } from '../src/qa/visual-auditor.js';
import {
  EditorialKit,
  EditorialCallout,
  LowerThird,
  CitationBadge,
  SourceWatermark,
  SvgIcon,
  parseSvgIcon,
  loadSvgIcon,
} from '../src/primitives/editorial-kit.js';
import {
  SubtitleTrack,
  parseSrt,
  formatSrt,
  parseVtt,
  formatVtt,
} from '../src/primitives/subtitle-track.js';

function rmsSlice(buf, startIdx, endIdx) {
  let sum = 0;
  const lo = Math.max(0, Math.round(startIdx));
  const hi = Math.min(buf.length, Math.round(endIdx));
  for (let i = lo; i < hi; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, hi - lo));
}

function createMockAudioContext(sampleRate = 48000) {
  const createdBuffers = [];
  const startedSources = [];
  const gainNodes = [];

  const createGain = () => {
    const events = [];
    const node = {
      gain: {
        value: 1,
        events,
        setValueAtTime(val, time) {
          events.push({ type: 'setValueAtTime', val, time });
        },
        linearRampToValueAtTime(val, time) {
          events.push({ type: 'linearRampToValueAtTime', val, time });
        },
        cancelScheduledValues(time) {
          events.push({ type: 'cancelScheduledValues', time });
        },
      },
      connections: [],
      disconnected: false,
      connect(dest) {
        node.connections.push(dest);
        return dest;
      },
      disconnect() {
        node.disconnected = true;
      },
    };
    gainNodes.push(node);
    return node;
  };

  return {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    createdBuffers,
    startedSources,
    gainNodes,
    async resume() { this.state = 'running'; },
    async close() { this.state = 'closed'; },
    createGain,
    createBuffer(channels, length, sr) {
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        copyToChannel(src, ch) { chData[ch].set(src); },
        getChannelData(ch) { return chData[ch]; },
      };
      createdBuffers.push(buf);
      return buf;
    },
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        onended: null,
        startedAt: null,
        startedOffset: null,
        stoppedAt: null,
        disconnected: false,
        connections: [],
        connect(dest) { src.connections.push(dest); return dest; },
        disconnect() { src.disconnected = true; },
        start(when = 0, offset = 0) {
          src.startedAt = when;
          src.startedOffset = offset;
          startedSources.push(src);
        },
        stop(when = 0) { src.stoppedAt = when; },
      };
      return src;
    },
  };
}

function createRecordingCanvasCtx() {
  const ops = [];
  return {
    ops,
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    bezierCurveTo(a, b, c, d, e, f) { ops.push(['bezier', a, b, c, d, e, f]); },
    quadraticCurveTo(a, b, c, d) { ops.push(['quad', a, b, c, d]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    fill(rule) { ops.push(['fill', rule ?? 'nonzero']); },
    stroke() { ops.push(['stroke']); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    fillText(str, x, y) { ops.push(['fillText', str, Number(x.toFixed(4)), Number(y.toFixed(4)), this.fillStyle]); },
    setLineDash(d) { ops.push(['setLineDash', d]); },
  };
}

// ---------------------------------------------------------------------------
// 1. Constitutional Browser-Safety & Hygiene Across Track 4B Source Files
// ---------------------------------------------------------------------------

test('Track 4B source modules obey browser-safety, determinism, and zero-Georgia invariants', async () => {
  const files = [
    '../src/audio/ambient-score.js',
    '../src/audio/offline-mixer.js',
    '../src/audio/webaudio-player.js',
    '../src/audio/voiceover-adapter.js',
    '../src/core/timeline.js',
    '../src/primitives/editorial-kit.js',
    '../src/primitives/subtitle-track.js',
  ];

  for (const rel of files) {
    const abs = path.resolve(import.meta.dirname, rel);
    const code = await fs.readFile(abs, 'utf8');
    assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(code), false, `${rel} must have zero static node:* imports`);
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${rel} must not use Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(code), false, `${rel} must not use Date.now()`);
    assert.equal(/\b_nextId\b/.test(code), false, `${rel} must not use module-global _nextId`);
    assert.equal(/\bGeorgia\b/i.test(code), false, `${rel} must not reference Georgia`);
  }
});

// ---------------------------------------------------------------------------
// 2. AmbientScore Synthesis, Caching & Loud Validation
// ---------------------------------------------------------------------------

test('AmbientScore synthesizes deterministic PCM across all 4 presets with swells and caching', () => {
  assert.deepEqual(AMBIENT_SCORE_PRESETS, [
    'obsidian-drone',
    'documentary-pulse',
    'kinetic-tension',
    'minimal-clarity',
  ]);
  assert.equal(AMBIENT_SCORE_SCALES.length, 5);

  for (const preset of AMBIENT_SCORE_PRESETS) {
    const pcmA = generateAmbientScoreSamples({ preset, durationSec: 1.5, seed: 4242 });
    const pcmB = generateAmbientScoreSamples({ preset, durationSec: 1.5, seed: 4242 });
    const pcmOtherSeed = generateAmbientScoreSamples({ preset, durationSec: 1.5, seed: 9999 });

    assert.equal(pcmA.left.length, 48000 * 1.5);
    assert.equal(pcmA.right.length, 48000 * 1.5);
    assert.deepEqual(pcmA.left, pcmB.left, `${preset} must be bit-identical for same seed`);
    assert.deepEqual(pcmA.right, pcmB.right);
    assert.notDeepEqual(pcmA.left, pcmOtherSeed.left, `${preset} must vary deterministically with seed`);

    let maxAbs = 0;
    for (let i = 0; i < pcmA.left.length; i++) {
      assert.ok(Number.isFinite(pcmA.left[i]) && Number.isFinite(pcmA.right[i]));
      maxAbs = Math.max(maxAbs, Math.abs(pcmA.left[i]), Math.abs(pcmA.right[i]));
    }
    assert.ok(maxAbs > 0.01 && maxAbs <= 1.0, `${preset} peak ${maxAbs} out of expected (0.01, 1.0]`);
  }

  // Tension curve + swells increase energy toward peak
  const swelled = generateAmbientScoreSamples({
    preset: 'kinetic-tension',
    durationSec: 4.0,
    seed: 77,
    tensionCurve: [
      { time: 0, tension: 0.1 },
      { time: 3.0, tension: 0.95 },
    ],
    swells: [{ time: 3.0, duration: 1.5, intensity: 1.0 }],
  });
  const earlyRms = rmsSlice(swelled.left, 0.2 * 48000, 1.0 * 48000);
  const peakRms = rmsSlice(swelled.left, 2.3 * 48000, 3.0 * 48000);
  assert.ok(peakRms > earlyRms * 1.15, `Expected swell peak RMS (${peakRms}) > early RMS (${earlyRms})`);

  // Class caching & deferred durationSec
  const score = new AmbientScore({ preset: 'obsidian-drone', seed: 101, title: 'Nền\u0020âm'.normalize('NFD') });
  assert.equal(score.recipe.durationSec, null);
  assert.equal(score.recipe.title, 'Nền âm'.normalize('NFC'));
  const cached1 = score.synthesize({ durationSec: 0.5 });
  const cached2 = score.synthesize({ durationSec: 0.5 });
  assert.equal(cached1, cached2, 'AmbientScore.synthesize must cache by canonical recipe key');

  // Loud error matrix
  assert.throws(() => validateAmbientScoreRecipe(null), TypeError);
  assert.throws(() => validateAmbientScoreRecipe({ preset: 'dubstep-wobble', durationSec: 1 }), RangeError);
  assert.throws(() => validateAmbientScoreRecipe({ preset: 'obsidian-drone', scale: 'locrian', durationSec: 1 }), RangeError);
  assert.throws(() => generateAmbientScoreSamples({ preset: 'obsidian-drone' }), RangeError);
  assert.throws(() => generateAmbientScoreSamples({ preset: 'obsidian-drone', durationSec: 0 }), RangeError);
  assert.throws(() => generateAmbientScoreSamples({ preset: 'obsidian-drone', durationSec: 1, bpm: 220 }), RangeError);
  assert.throws(() => generateAmbientScoreSamples({ preset: 'obsidian-drone', durationSec: 1, rootHz: 10 }), RangeError);
});

// ---------------------------------------------------------------------------
// 3. OfflineMixer vs WebAudioPlayer Parity, Ducking, Reverb Send & -14 LUFS
// ---------------------------------------------------------------------------

test('AmbientScore integrates with Timeline, OfflineMixer, and WebAudioPlayer with bit-identical PCM, ducking, reverb send, and -14 LUFS mastering', async () => {
  const sr = 48000;
  const mockCtx = createMockAudioContext(sr);
  const tl = new Timeline({ fps: 60, seed: 505, duration: 4.0 });

  // Silent voice track [1.2s, 2.6s] to test pure sidechain ducking on AmbientScore
  const silentVoice = new Float32Array(Math.round(1.4 * sr));
  tl.addVoice({
    time: 1.2,
    durationSec: 1.4,
    pcm: { left: silentVoice, right: silentVoice, sampleRate: sr },
  });

  // Bridge addAmbientScore with lazy durationSec
  const bridge = createTimelineAudioBridge(tl);
  bridge.addAmbientScore(
    new AmbientScore({ preset: 'documentary-pulse', seed: 1337 }),
    { time: 0, volume: 0.45, duckTo: 0.25, fadeIn: 0.05, fadeOut: 0.05 }
  );

  // Snapshot & shiftAfter test on Timeline.ambientScores
  const snap = tl.captureTimingSnapshot();
  tl.shiftAfter(0, 0.5, { extendDuration: false });
  assert.equal(tl.ambientScores[0].time, 0.5);
  tl.restoreTimingSnapshot(snap);
  assert.equal(tl.ambientScores[0].time, 0);

  const graph = tl.toAudioEventGraph();
  assert.equal(graph.ambientScores.length, 1);
  assert.equal(graph.ambientScores[0].durationSec, 4.0);

  // WebAudioPlayer prepares bit-identical PCM from generateAmbientScoreSamples
  const player = new WebAudioPlayer({ audioContext: mockCtx, fps: 60 });
  await player.prepareGraph(graph);
  const expectedPcm = generateAmbientScoreSamples({
    ...graph.ambientScores[0].recipe,
    durationSec: 4.0,
    sampleRate: sr,
  });
  assert.equal(player._bgmSchedule.length, 1);
  assert.deepEqual(player._bgmSchedule[0].buffer.getChannelData(0), expectedPcm.left);
  assert.deepEqual(player._bgmSchedule[0].buffer.getChannelData(1), expectedPcm.right);

  player.play(0);
  try {
    const ambGain = mockCtx.gainNodes[1];
    const duckDown = ambGain.gain.events.find(
      (e) => e.type === 'linearRampToValueAtTime' && Math.abs(e.time - 1.2) < 1e-6
    );
    assert.ok(duckDown && Math.abs(duckDown.val - 0.45 * 0.25) < 1e-5, 'WebAudioPlayer must duck AmbientScore during voice');
  } finally {
    player.dispose();
  }

  // OfflineMixer sidechain ducking
  const mixed = await mixAudioGraph(graph);
  const unduckedRms = rmsSlice(mixed.left, Math.round(0.2 * sr), Math.round(0.9 * sr));
  const duckedRms = rmsSlice(mixed.left, Math.round(1.4 * sr), Math.round(2.4 * sr));
  const recoveredRms = rmsSlice(mixed.left, Math.round(3.0 * sr), Math.round(3.7 * sr));
  const ratio = duckedRms / unduckedRms;
  assert.ok(ratio > 0.16 && ratio < 0.36, `Expected OfflineMixer AmbientScore duck ratio ~0.25, got ${ratio.toFixed(4)}`);
  assert.ok(recoveredRms > unduckedRms * 0.8, 'OfflineMixer AmbientScore must recover after voice');

  // hasPositiveSend(ambientScores) initializes reverb bus even when no other track sends reverb
  const wetOnlyTl = new Timeline({ fps: 60, seed: 12, duration: 1.5 });
  wetOnlyTl.addAmbientScore('minimal-clarity', {
    time: 0,
    end: 0.4,
    durationSec: 0.4,
    volume: 0.5,
    fadeIn: 0.02,
    fadeOut: 0.02,
    reverb: 0.9,
    seed: 9,
  });
  const dryRefTl = new Timeline({ fps: 60, seed: 12, duration: 1.5 });
  dryRefTl.addAmbientScore('minimal-clarity', {
    time: 0,
    end: 0.4,
    durationSec: 0.4,
    volume: 0.5,
    fadeIn: 0.02,
    fadeOut: 0.02,
    reverb: 0,
    seed: 9,
  });
  const wetMix = await mixAudioGraph(wetOnlyTl);
  const dryMix = await mixAudioGraph(dryRefTl);
  assert.equal(rmsSlice(dryMix.left, Math.round(0.55 * sr), Math.round(1.0 * sr)), 0);
  assert.ok(rmsSlice(wetMix.left, Math.round(0.55 * sr), Math.round(1.0 * sr)) > 1e-4, 'hasPositiveSend(ambientScores) must activate reverb tail');

  // Broadcast -14.0 LUFS / -1.0 dBTP mastering parity
  const voiceBurst = Float32Array.from({ length: Math.round(2.5 * sr) }, (_, i) => (
    0.18 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.07 * Math.sin((2 * Math.PI * 880 * i) / sr)
  ));
  const masterTl = new Timeline({ fps: 60, seed: 91, duration: 3.0 });
  masterTl.addVoice({ time: 0.2, durationSec: 2.5, pcm: { left: voiceBurst, right: voiceBurst, sampleRate: sr } });
  masterTl.addAmbientScore('obsidian-drone', { time: 0, volume: 0.25, duckTo: 0.3, fadeIn: 0.1, fadeOut: 0.2 });

  const mastered = await mixAudioGraph(masterTl, { mastering: true });
  const decoded = decodeWav(mastered.wavBytes);
  const lufs = measureLoudnessLufs(decoded);
  assert.ok(Math.abs(lufs.integratedLufs - -14.0) <= 0.15, `Expected -14.0 LUFS, got ${lufs.integratedLufs}`);
  assert.ok(lufs.truePeakDbtp <= -1.0 + 1e-3, `Expected <= -1.0 dBTP, got ${lufs.truePeakDbtp}`);
});

// ---------------------------------------------------------------------------
// 4. EditorialKit, SvgIcon & Offline Asset Loading
// ---------------------------------------------------------------------------

test('EditorialKit primitives enforce NFC, Obsidian WCAG contrast, center-origin bounds, safe corners, and world-space getAuditSubBounds', () => {
  const nfdKicker = 'Đi\u0323nh ly\u0301'.normalize('NFD');
  const nfdTitle = 'Phương tri\u0300nh Euler'.normalize('NFD');
  const nfdBody = 'Liên hệ giữa năm hằng số cơ bản trong giải tích phức.'.normalize('NFD');

  const callout = new EditorialCallout({
    x: 100,
    y: -40,
    kicker: nfdKicker,
    title: nfdTitle,
    body: nfdBody,
    width: 560,
    icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>',
  });
  assert.equal(callout.kicker, nfdKicker.normalize('NFC'));
  assert.equal(callout.title, nfdTitle.normalize('NFC'));
  assert.equal(callout.body, nfdBody.normalize('NFC'));
  const cb = callout.getLocalBounds();
  assert.equal(cb.x, -cb.width * 0.5);
  assert.equal(cb.y, -cb.height * 0.5);
  assert.deepEqual(callout.getAnalyticalBounds(), cb);

  const subBounds = callout.getAuditSubBounds(0);
  assert.equal(subBounds.length, 4);
  for (const sb of subBounds) {
    assert.ok(sb.x >= 100 + cb.x - 1e-6 && sb.x + sb.width <= 100 + cb.x + cb.width + 1e-6);
    assert.ok(sb.y >= -40 + cb.y - 1e-6 && sb.y + sb.height <= -40 + cb.y + cb.height + 1e-6);
  }

  // LowerThird safe-corner placement above TimelineRuler (screen y <= 948)
  const lt = new LowerThird({
    name: 'GS. Hoàng Tụy'.normalize('NFD'),
    role: 'Nhà toán học',
    organization: 'Viện Toán học',
    hasTimelineRuler: true,
  });
  assert.equal(lt.name, 'GS. Hoàng Tụy'.normalize('NFC'));
  const ltBounds = lt.getLocalBounds();
  assert.equal(ltBounds.x, -ltBounds.width * 0.5);
  assert.ok(lt.x - ltBounds.width * 0.5 >= -LAYOUT.width * 0.5 + LAYOUT.safeX - 1e-6);
  const ltScreenBottom = LAYOUT.height * 0.5 + lt.y + ltBounds.height * 0.5;
  assert.ok(ltScreenBottom <= LAYOUT.height - LAYOUT.rulerHeight, `LowerThird bottom ${ltScreenBottom} must stay above ruler`);

  // CitationBadge shares PALETTE.accentAmber & SourceWatermark meets >= 4.5:1 WCAG contrast
  const badge = new CitationBadge({
    source: 'Annals of Mathematics',
    year: '1995',
    icon: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>',
  });
  assert.equal(badge.accentColor, PALETTE.accentAmber);
  assert.equal(badge.getAuditSubBounds().length, 3);

  const wm = new SourceWatermark({ text: 'Nguồn: Lưu trữ Quốc gia' });
  assert.equal(wm.color, PALETTE.inkMuted);
  const wmContrast = computeContrastRatio(wm.color, PALETTE.bg);
  assert.ok(wmContrast >= 4.5, `SourceWatermark contrast ${wmContrast.toFixed(2)} must be >= 4.5`);
  assert.equal(wm.getAuditSubBounds().length, 1);

  // EditorialKit factory & Canvas2D draw without throwing
  const kitCallout = EditorialKit.createCallout({ title: 'Test', body: 'Body' });
  const ctx = createRecordingCanvasCtx();
  kitCallout.draw(ctx);
  lt.draw(ctx);
  badge.draw(ctx);
  wm.draw(ctx);
  assert.ok(ctx.ops.some((op) => op[0] === 'fillText'));
});

test('SvgIcon & parseSvgIcon/loadSvgIcon support all SVG shapes, VectorPath subcurves, local files, and fail loudly on remote URLs or missing files', async () => {
  const parsed = parseSvgIcon(
    '<svg viewBox="0 0 24 24" stroke-width="1.5"><path d="M4 12 L20 12"/><circle cx="12" cy="12" r="8"/><rect x="6" y="6" width="12" height="12" rx="2"/><line x1="2" y1="2" x2="22" y2="22"/><polyline points="2,20 12,10 22,20"/><polygon points="12,2 20,20 4,20"/></svg>',
    { size: 48 }
  );
  assert.equal(parsed.paths.length, 6);

  // Reject unsafe SVG payloads & remote URLs
  assert.throws(() => parseSvgIcon('<svg><script>alert(1)</script></svg>'), /forbids/);
  assert.throws(() => parseSvgIcon('<svg><foreignObject/></svg>'), /forbids/);
  assert.throws(() => new SvgIcon({ src: 'https://cdn.example.com/icon.svg' }), /forbids remote URLs/);
  assert.throws(() => new SvgIcon({ src: '../secret.svg' }), /traversal/);
  assert.throws(() => new SvgIcon({ size: 0 }), RangeError);
  assert.throws(() => new SvgIcon({ drawProgress: 1.2 }), RangeError);
  await assert.rejects(() => loadSvgIcon('https://example.com/x.svg'), /forbids remote URLs/);

  const icon = new SvgIcon({
    svg: '<svg viewBox="0 0 24 24"><path d="M2 12 L22 12"/></svg>',
    size: 40,
    strokeWidth: 2,
    drawProgress: 0.5,
  });
  const lb = icon.getLocalBounds();
  assert.equal(lb.width, 42); // size 40 + 2 * (strokeWidth * 0.5)
  const vps = icon.toVectorPaths();
  assert.equal(vps.length, 1);
  assert.equal(vps[0].drawProgress, 0.5);
  const ctx = createRecordingCanvasCtx();
  icon.draw(ctx);
  assert.ok(ctx.ops.some((op) => op[0] === 'bezier'));

  // Missing file -> RenderGate.cancelRender
  const gate = new RenderGate({ timeoutMs: 2000 });
  new SvgIcon({ src: 'assets/icons/__definitely_missing_w5m4__.svg', renderGate: gate });
  await assert.rejects(() => gate.waitForReady(), /Missing local SVG icon/);

  // Temp local SVG file + mock AssetRegistry resolution
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-svg-'));
  try {
    const svgPath = path.join(tmpDir, 'test-icon.svg');
    await fs.writeFile(svgPath, '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/></svg>', 'utf8');
    const mockRegistry = {
      manifest: { version: 1 },
      has: (id) => id === 'icon/test-icon',
      resolve: () => svgPath,
    };
    const loaded = await loadSvgIcon('icon/test-icon', { registry: mockRegistry, size: 24 });
    assert.equal(loaded.paths.length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. SubtitleTrack, .srt/.vtt Round-Trip & Integer-Frame Seek Invariance
// ---------------------------------------------------------------------------

test('parseSrt/formatSrt & parseVtt/formatVtt round-trip NFC Vietnamese cues and inline word timings, rejecting malformed inputs', () => {
  const rawSrt = '\uFEFF1\r\n00:00:00,500 --> 00:00:02.250\r\nĐi\u0323nh ly\u0301 Py-ta-go\r\nDòng hai\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,500\r\nTiếp theo\r\n';
  const srtCues = parseSrt(rawSrt);
  assert.equal(srtCues.length, 2);
  assert.equal(srtCues[0].text, 'Định lý Py-ta-go\nDòng hai'.normalize('NFC'));
  assert.equal(srtCues[0].start, 0.5);
  assert.equal(srtCues[0].end, 2.25);

  const srtRound = parseSrt(formatSrt(srtCues));
  assert.deepEqual(srtRound, srtCues);

  const rawVtt = [
    'WEBVTT',
    '',
    'NOTE ignored comment block',
    '',
    'STYLE',
    '::cue { color: white; }',
    '',
    'intro',
    '00:01.000 --> 00:03.000 align:middle',
    '<00:01.000><c>Xin</c> <00:01.500><c>chào</c> <00:02.200><c>Việt</c> <00:02.600><c>Nam</c>',
  ].join('\n');
  const vttCues = parseVtt(rawVtt);
  assert.equal(vttCues.length, 1);
  assert.equal(vttCues[0].id, 'intro');
  assert.equal(vttCues[0].text, 'Xin chào Việt Nam');
  assert.equal(vttCues[0].words.length, 4);
  assert.equal(vttCues[0].words[1].start, 1.5);
  assert.equal(vttCues[0].words[1].end, 2.2);

  const vttRound = parseVtt(formatVtt(vttCues));
  assert.deepEqual(vttRound, vttCues);

  // Loud error matrix
  assert.throws(() => parseSrt(123), TypeError);
  assert.throws(() => parseSrt('1\n00:00:02,000 --> 00:00:01,000\nBad'), RangeError);
  assert.throws(() => parseSrt('1\n99:99:99,000 --> 00:00:01,000\nBad'), RangeError);
  assert.throws(() => parseVtt('NOT_VTT\n\n00:00.000 --> 00:01.000\nHi'), SyntaxError);
  assert.throws(() => parseVtt('WEBVTT\n\n00:02.000 --> 00:01.000\nHi'), RangeError);
});

test('SubtitleTrack seeks bit-identically (0 -> 600 -> 90 -> 600), binds voiceTracks, and respects safe-area above TimelineRuler', () => {
  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const tl = new Timeline({ fps: 60 });

  const sub = new SubtitleTrack({
    hasTimelineRuler: true,
    maxWidth: 760,
    voiceTracks: [
      {
        time: 1.0,
        durationSec: 2.0,
        text: 'Phương trình đạo hàm bậc nhất',
        wordTimings: [
          { word: 'Phương', start: 0.0, end: 0.4 },
          { word: 'trình', start: 0.4, end: 0.8 },
          { word: 'đạo', start: 0.8, end: 1.2 },
          { word: 'hàm', start: 1.2, end: 1.6 },
          { word: 'bậc', start: 1.6, end: 1.8 },
          { word: 'nhất', start: 1.8, end: 2.0 },
        ],
      },
      {
        time: 9.5,
        durationSec: 2.0,
        text: 'Kết luận bài toán và kiểm chứng lại kết quả rất dài để xuống dòng thứ hai rõ ràng',
      },
    ],
  });
  assert.equal(sub.isTimeDependent, true);
  stage.hud.add(sub);
  tl.registerRoot(stage.root);
  tl.registerTarget(sub);

  // Silent at frame 0 -> empty bounds
  tl.evaluateFrame(0);
  assert.deepEqual(sub.getLocalBounds(0), { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(sub.getAuditSubBounds(0), []);

  // Active at frame 90 (t = 1.5s -> 'trình' index 1), frame 150 (t = 2.5s -> 'hàm' index 3), and frame 600 (t = 10.0s -> 2-line caption)
  tl.evaluateFrame(90);
  const b90First = sub.getScreenBounds(stage.camera, 1920, 1080, 90 / 60);
  const activeWord90 = sub.getActiveWordIndex(sub.getCueAtTime(90 / 60), 90 / 60);
  assert.equal(activeWord90, 1);

  tl.evaluateFrame(150);
  const activeWord150 = sub.getActiveWordIndex(sub.getCueAtTime(150 / 60), 150 / 60);
  assert.equal(activeWord150, 3);

  tl.evaluateFrame(600);
  const b600First = sub.getScreenBounds(stage.camera, 1920, 1080, 600 / 60);
  const layout600 = sub._computeCueLayout(sub.getCueAtTime(600 / 60));
  assert.ok(layout600.lines.length >= 2, 'Long caption at frame 600 should wrap to 2+ lines');
  const ctx600A = createRecordingCanvasCtx();
  sub.draw(ctx600A, 600 / 60, stage);
  assert.ok(b600First.y + b600First.height <= 1080 - LAYOUT.rulerHeight, '2-line caption must stay above TimelineRuler (<= 948)');

  // Seek backward 600 -> 90 -> 600
  tl.evaluateFrame(90);
  const b90Second = sub.getScreenBounds(stage.camera, 1920, 1080, 90 / 60);
  assert.deepEqual(b90Second, b90First);

  tl.evaluateFrame(600);
  const b600Second = sub.getScreenBounds(stage.camera, 1920, 1080, 600 / 60);
  const ctx600B = createRecordingCanvasCtx();
  sub.draw(ctx600B, 600 / 60, stage);
  assert.deepEqual(b600Second, b600First);
  assert.deepEqual(ctx600B.ops, ctx600A.ops, 'SubtitleTrack draw must be bit-identical on backward/forward seek');
});

// ---------------------------------------------------------------------------
// 6. Voiceover Duration Estimation, Word Cues & Auto-Slack
// ---------------------------------------------------------------------------

test('estimateVoiceoverDuration matches MockSilentVoiceAdapter and computeVoiceoverWordCues synthesizes deterministic fallback cues', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-vo-est-'));
  try {
    const adapter = new MockSilentVoiceAdapter();
    const cases = [
      { text: 'Phương trình bậc hai có hai nghiệm phân biệt', language: 'vi', speed: 1.0 },
      { text: 'Calculus connects instantaneous change with accumulated area', language: 'en', speed: 1.25 },
    ];
    for (const c of cases) {
      const res = await adapter.synthesize({ ...c, outputDir: tmpDir });
      const est = estimateVoiceoverDuration(c.text, c.language, { speed: c.speed });
      assert.equal(est, res.durationSec);
    }

    // Fallback grapheme-proportional cues when wordTimings absent
    const cues = computeVoiceoverWordCues([
      { time: 1.0, durationSec: 2.0, beatId: 'b1', text: 'Ngắn DàiHơnNhiều' },
    ]);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].start, 1.0);
    assert.equal(cues[1].end, 3.0);
    assert.ok((cues[1].end - cues[1].start) > (cues[0].end - cues[0].start), 'Longer grapheme word should receive wider span');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('autoSlackVoiceoverSchedule, alignBeatDurations & Timeline.autoSlackVoiceover fix 2.6x overflow while preserving valid schedules', () => {
  // 1. Valid manual schedule remains untouched
  const validBeats = [
    { id: 'b1', start: 0, end: 3.0 },
    { id: 'b2', start: 3.0, end: 6.0 },
  ];
  const validTracks = [
    { beatId: 'b1', time: 0, durationSec: 2.2 },
    { beatId: 'b2', time: 3.0, durationSec: 2.1 },
  ];
  const untouched = autoSlackVoiceoverSchedule(validBeats, validTracks);
  assert.equal(untouched.reflowed, false);
  assert.deepEqual(untouched.shifts, []);
  assert.equal(untouched.beats[1].start, 3.0);

  // 2. Synthetic 2.6x overflow reflows monotonically & passes strict validation
  const overflowBeats = [
    { id: 'b1', start: 0, end: 2.0 },
    { id: 'b2', start: 2.0, end: 4.0 },
    { id: 'b3', start: 4.0, end: 6.0 },
  ];
  const overflowTracks = [
    { beatId: 'b1', time: 0, durationSec: 5.2 },
    { beatId: 'b2', time: 2.0, durationSec: 3.1 },
    { beatId: 'b3', time: 4.0, durationSec: 1.2 },
  ];
  assert.throws(() => validateVoiceoverSchedule(overflowTracks, overflowBeats, { strict: true }), RangeError);

  const reflowed = autoSlackVoiceoverSchedule(overflowBeats, overflowTracks, { gapSec: 0.25 });
  assert.equal(reflowed.reflowed, true);
  assert.equal(reflowed.shifts.length, 3);
  assert.ok(reflowed.beats[0].end >= 5.45 - 1e-6);
  assert.ok(reflowed.beats[1].start >= reflowed.beats[0].end - 1e-6);
  assert.ok(reflowed.voiceTracks[1].time >= reflowed.beats[1].start - 1e-6);
  assert.doesNotThrow(() => validateVoiceoverSchedule(reflowed.voiceTracks, reflowed.beats, { strict: true }));

  // 3. alignBeatDurations synchronous metadata calculation
  const aligned = alignBeatDurations(
    [
      { id: 'intro', start: 0, end: 1.0, narration: 'Đây là một câu thuyết minh tiếng Việt khá dài để kiểm tra tự động giãn nhịp' },
      { id: 'body', start: 1.0, end: 2.0, narration: 'Và nhịp tiếp theo cũng được dịch chuyển chính xác' },
    ],
    [],
    { fps: 60 }
  );
  assert.equal(aligned.validation.valid, true);
  assert.ok(aligned.durationSec > 4.0);
  assert.equal(aligned.durationInFrames, Math.ceil(aligned.durationSec * 60));

  // 4. Timeline.autoSlackVoiceover updates beats, voiceTracks, and unlocked markers
  const tl = new Timeline({ fps: 60 });
  tl.loadBeats([
    { id: 'b1', start: 0, end: 2.0, narration: 'Nhịp 1' },
    { id: 'b2', start: 2.0, end: 4.0, narration: 'Nhịp 2' },
  ]);
  tl.addMarker('b2', 2.0, { metadata: { beatId: 'b2' } });
  tl.addVoice({ beatId: 'b1', time: 0, durationSec: 4.5, text: 'Nhịp 1 dài' });
  tl.addVoice({ beatId: 'b2', time: 2.0, durationSec: 1.5, text: 'Nhịp 2' });

  const tlRes = tl.autoSlackVoiceover({ gapSec: 0.25 });
  assert.equal(tlRes.reflowed, true);
  assert.doesNotThrow(() => tl.validateVoiceoverSchedule({ strict: true }));
  assert.ok(tl.getMarker('b2').time >= 4.75 - 1e-6);

  // Loud error matrix
  assert.throws(() => autoSlackVoiceoverSchedule(null, []), TypeError);
  assert.throws(() => autoSlackVoiceoverSchedule([], 'bad'), TypeError);
  assert.throws(() => autoSlackVoiceoverSchedule([], [], { gapSec: -0.1 }), RangeError);
  assert.throws(() => autoSlackVoiceoverSchedule([], [], { toleranceSec: -1 }), RangeError);

  // time: null falls back to matchedBeat.start rather than Number(null) === 0
  const nullTimeRes = autoSlackVoiceoverSchedule(
    [
      { id: 'b1', start: 0, end: 2.0 },
      { id: 'b2', start: 2.0, end: 4.0 },
    ],
    [
      { beatId: 'b1', time: null, durationSec: 1.0 },
      { beatId: 'b2', time: null, durationSec: 1.0 },
    ]
  );
  assert.equal(nullTimeRes.reflowed, false);
  assert.equal(nullTimeRes.voiceTracks[1].time, 2.0);
});

test('EditorialCallout align center/right sub-bounds, SubtitleTrack overlapping cues, and HttpTtsAdapter HTTP-date Retry-After', async () => {
  // 1. EditorialCallout align='center' and 'right' keep getAuditSubBounds consistent with draw()
  for (const align of ['center', 'right']) {
    const callout = new EditorialCallout({
      kicker: 'MỤC TIÊU',
      title: 'Ngắn',
      body: 'Nội dung',
      width: 560,
      align,
    });
    const subs = callout.getAuditSubBounds(0);
    const titleSub = subs.find((s) => s.id.endsWith('_title'));
    const ctx = createRecordingCanvasCtx();
    callout.draw(ctx);
    const titleDraw = ctx.ops.find((op) => op[0] === 'fillText' && op[1] === 'Ngắn');
    assert.ok(titleSub && titleDraw);
    const anchorX = titleDraw[2];
    if (align === 'center') {
      assert.ok(Math.abs(anchorX - (titleSub.x + titleSub.width * 0.5)) < 1e-3);
    } else {
      assert.ok(Math.abs(anchorX - (titleSub.x + titleSub.width)) < 1e-3);
    }
  }

  // 2. SubtitleTrack overlapping long cue [0, 25] + short cue [5, 6] queried at t = 20
  const overlapSub = new SubtitleTrack({
    cues: [
      { start: 0, end: 25, text: 'Chú thích dài xuyên suốt' },
      { start: 5, end: 6, text: 'Ghi chú ngắn' },
    ],
  });
  const cueAt20 = overlapSub.getCueAtTime(20);
  assert.ok(cueAt20 && cueAt20.text === 'Chú thích dài xuyên suốt');

  // 3. HttpTtsAdapter 429 HTTP-date Retry-After (both with and without Date header)
  const wavSamples = new Float32Array(2400);
  const wavBytes = encodeWav({ left: wavSamples, right: wavSamples, sampleRate: 48000 });
  for (const includeDateHeader of [true, false]) {
    let attempts = 0;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-http-date-'));
    try {
      const adapter = new HttpTtsAdapter({
        endpoint: 'https://tts.example.invalid/synth',
        maxRetries: 1,
        retryDelayMs: 5,
        maxRetryAfterMs: 120,
        fetchFn: async () => {
          attempts += 1;
          if (attempts === 1) {
            const baseNow = performance.timeOrigin + performance.now();
            const headers = new Map([
              ['retry-after', new Date(baseNow + 20).toUTCString()],
            ]);
            if (includeDateHeader) {
              headers.set('date', new Date(baseNow).toUTCString());
            }
            return {
              ok: false,
              status: 429,
              statusText: 'Too Many Requests',
              headers: { get: (k) => headers.get(String(k).toLowerCase()) ?? null },
              text: async () => 'rate limited',
            };
          }
          return {
            ok: true,
            status: 200,
            headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/wav' : null) },
            arrayBuffer: async () => wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength),
          };
        },
      });
      const res = await adapter.synthesize({ text: 'Xin chào', language: 'vi', outputDir: tmpDir });
      assert.equal(attempts, 2);
      assert.ok(res.audioPath.endsWith('.wav'));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }
});

test('MEDIUM-2: SubtitleTrack captureInitialState & resetToInitialState restore frame-0 time and bounds', () => {
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height });
  const tl = new Timeline({ fps: LAYOUT.fps });
  const sub = new SubtitleTrack({
    id: 'sub_reset',
    cues: [
      { start: 0, end: 1.5, text: 'Frame zero line' },
      { start: 2.0, end: 4.5, text: 'Later line one\nLater line two' },
    ],
    y: 420,
    fps: LAYOUT.fps,
  });
  stage.add(sub);
  tl.registerRoot(stage.root);
  tl.bake();

  sub.captureInitialState();
  tl.evaluate(0);
  const frame0Bounds = { ...sub.getLocalBounds() };
  assert.equal(sub._lastEvalTime, 0);

  // Advance to a later cue (non-zero time and 2-line bounds)
  tl.evaluate(Math.round(3.0 * LAYOUT.fps));
  assert.ok(sub._lastEvalTime > 2.5);
  const frameLaterBounds = sub.getLocalBounds();
  assert.ok(frameLaterBounds.height > frame0Bounds.height);

  // Reset to initial state must reset _lastEvalTime and restore frame-0 bounds
  sub.resetToInitialState();
  assert.equal(sub._lastEvalTime, 0);
  const resetBounds = sub.getLocalBounds();
  assert.equal(resetBounds.height, frame0Bounds.height);
  assert.equal(resetBounds.width, frame0Bounds.width);
});

test('LOW-1: SubtitleTrack highlightActiveWord highlights active words across multi-line cues', () => {
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height });
  const tl = new Timeline({ fps: LAYOUT.fps });
  const sub = new SubtitleTrack({
    id: 'sub_multiline_karaoke',
    cues: [
      {
        start: 0,
        end: 4,
        text: 'Alpha Beta\nGamma Delta',
        words: [
          { word: 'Alpha', start: 0, end: 1 },
          { word: 'Beta', start: 1, end: 2 },
          { word: 'Gamma', start: 2, end: 3 },
          { word: 'Delta', start: 3, end: 4 },
        ],
      },
    ],
    highlightActiveWord: true,
    activeWordColor: PALETTE.accentAmber,
    color: PALETTE.ink,
    fps: LAYOUT.fps,
  });
  stage.add(sub);
  tl.registerRoot(stage.root);
  tl.bake();

  // Check active word on line 1 ('Beta' at t = 1.5s)
  tl.evaluate(1.5);
  const ctx1 = createRecordingCanvasCtx();
  sub.draw(ctx1, 1.5, stage);
  const betaDraw = ctx1.ops.find((c) => c[0] === 'fillText' && String(c[1]).includes('Beta'));
  assert.ok(betaDraw, 'Line 1 word Beta must be drawn');
  assert.equal(String(betaDraw[4]).toLowerCase(), PALETTE.accentAmber.toLowerCase());

  // Check active word on line 2 ('Gamma' at t = 2.5s)
  tl.evaluate(2.5);
  const ctx2 = createRecordingCanvasCtx();
  sub.draw(ctx2, 2.5, stage);
  const gammaDraw = ctx2.ops.find((c) => c[0] === 'fillText' && String(c[1]).includes('Gamma'));
  const alphaDraw = ctx2.ops.find((c) => c[0] === 'fillText' && String(c[1]).includes('Alpha'));
  assert.ok(gammaDraw, 'Line 2 word Gamma must be drawn');
  assert.equal(String(gammaDraw[4]).toLowerCase(), PALETTE.accentAmber.toLowerCase(), 'Line 2 active word Gamma must use activeWordColor');
  assert.ok(alphaDraw && String(alphaDraw[4]).toLowerCase() !== PALETTE.accentAmber.toLowerCase(), 'Inactive word Alpha must not use activeWordColor');
});

