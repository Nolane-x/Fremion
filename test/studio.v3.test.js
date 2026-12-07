import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { WebAudioPlayer } from '../src/audio/webaudio-player.js';
import { DEFAULT_TARGET_LUFS, DEFAULT_TRUE_PEAK_DB, measureLoudnessLufs } from '../src/audio/loudness.js';
import { OfflineMixer } from '../src/audio/offline-mixer.js';
import { encodeWav } from '../src/audio/wav-encoder.js';
import { Timeline } from '../src/core/timeline.js';
import {
  startStudioServer,
  resolveSidecarPath,
  validateLayoutSidecar,
  validateTimingsSidecar,
} from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1')), '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function waitUntil(fn, timeoutMs = 6000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (lastErr) throw lastErr;
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

function createMasteringMockAudioContext(sampleRate = 48000) {
  const gainNodes = [];
  const compressors = [];
  const startedSources = [];

  const createGain = () => {
    const events = [];
    const node = {
      kind: 'gain',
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

  const createDynamicsCompressor = () => {
    const node = {
      kind: 'compressor',
      threshold: { value: -24 },
      knee: { value: 30 },
      ratio: { value: 12 },
      attack: { value: 0.003 },
      release: { value: 0.25 },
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
    compressors.push(node);
    return node;
  };

  return {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    gainNodes,
    compressors,
    startedSources,
    async resume() {},
    async close() {},
    createGain,
    createDynamicsCompressor,
    createBuffer(channels, length, sr) {
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        copyToChannel(src, ch) {
          chData[ch].set(src);
        },
        getChannelData(ch) {
          return chData[ch];
        },
      };
    },
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        onended: null,
        connections: [],
        connect(dest) {
          src.connections.push(dest);
          return dest;
        },
        disconnect() {},
        start(when = 0, offset = 0) {
          src.startedAt = when;
          src.startedOffset = offset;
          startedSources.push(src);
        },
        stop() {},
      };
      return src;
    },
  };
}

function makeToneWavBuffer({ durationSec = 1.5, freq = 440, amp = 0.2, sampleRate = 24000 } = {}) {
  const n = Math.max(1, Math.round(durationSec * sampleRate));
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    left[i] = s;
    right[i] = s;
  }
  return encodeWav({ left, right, sampleRate }, { sampleRate, applyLimiter: false });
}

function makeSpatialStudioScene({ id = 'studio-v3-spatial', durationInFrames = 180, voiceWavPath = null } = {}) {
  const ambientPath = path.join(REPO_ROOT, 'assets', 'sfx', 'ambient_pad.mp3');
  const voiceBlock = voiceWavPath
    ? `timeline.addVoice({
    time: 0.15,
    audioPath: ${JSON.stringify(voiceWavPath)},
    durationSec: 1.5,
    beatId: 'beat_01',
    wordTimings: [
      { word: 'Không'.normalize('NFC'), start: 0.05, end: 0.45 },
      { word: 'gian'.normalize('NFC'), start: 0.46, end: 0.95 },
    ],
  });`
    : '';

  return `import {
  PALETTE,
  Group,
  TextNode,
  MathExpr,
  TimelineRuler,
  SpatialWorld,
  CameraJourney,
} from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = ${durationInFrames};

export async function setup(ctx) {
  const { stage, camera, timeline, audio } = ctx;
  timeline.loadBeats({
    chapters: [
      { id: 'ch_01', title: 'KHỞI ĐẦU'.normalize('NFC'), startSec: 0 },
      { id: 'ch_02', title: 'HỘI TỤ'.normalize('NFC'), startSec: 1.5 },
    ],
    beats: [
      { id: 'beat_01', chapter: 'ch_01', start: 0, end: 1.5, narration: 'Khởi đầu không gian'.normalize('NFC') },
      { id: 'beat_02', chapter: 'ch_02', start: 1.5, end: 3.0, narration: 'Hội tụ đạo hàm'.normalize('NFC') },
    ],
  });
  timeline.addMarker('cue_mid', 1.2);
  timeline.addMarker('cue_locked', 2.6, { locked: true });
  ${voiceBlock}

  const world = new SpatialWorld({ id: 'studio_v3_world', layout: 'horizontal-strip' });
  world.autoPlaceZones([
    { id: 'zone_01', label: 'VÙNG 1'.normalize('NFC'), beatIds: ['beat_01'], accentColor: PALETTE.accentAmber },
    { id: 'zone_02', label: 'VÙNG 2'.normalize('NFC'), beatIds: ['beat_02'], accentColor: PALETTE.accentSlate },
  ]);
  const zones = world.listZones();

  const journey = new CameraJourney({ dwellDriftAmp: 0 });
  journey.addWaypoint({
    id: 'wp_01',
    zoneId: 'zone_01',
    at: 0,
    flightDuration: 0,
    dwellDuration: 1.2,
    x: zones[0].x,
    y: zones[0].y,
    zoom: 1.0,
    driftAmp: 0,
  });
  journey.addWaypoint({
    id: 'wp_02',
    zoneId: 'zone_02',
    at: 1.2,
    flightDuration: 0.6,
    dwellDuration: 1.2,
    x: zones[1].x,
    y: zones[1].y,
    zoom: 1.0,
    pathArc: 180,
    driftAmp: 0,
  });
  journey.schedule(timeline, camera);

  stage.meta = stage.meta || {};
  stage.meta.fremionSpatialWorld = world.toJSON();
  stage.meta.fremionSpatialWorld.waypoints = journey.waypoints.map((w) => ({ ...w }));
  stage.meta.cameraJourney = journey;

  const g1 = new Group({ id: 'zone_01', x: zones[0].x, y: zones[0].y });
  const titleNode = new TextNode({
    id: 'title_node',
    text: 'Đạo hàm & Không gian'.normalize('NFC'),
    x: 0,
    y: -120,
    fontSize: 46,
    color: PALETTE.inkPure,
    opacity: 1,
  });
  const mathNode = new MathExpr({
    id: 'math_node',
    latex: 'f\\'(x) = \\\\lim_{h \\\\to 0} \\\\frac{f(x+h)-f(x)}{h}',
    x: 0,
    y: 40,
    fontSize: 38,
    color: PALETTE.ink,
    opacity: 1,
  });
  g1.add(titleNode, mathNode);

  const g2 = new Group({ id: 'zone_02', x: zones[1].x, y: zones[1].y });
  const zone2Text = new TextNode({
    id: 'zone2_title',
    text: 'Độ dốc tiếp tuyến'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 44,
    color: PALETTE.accentSlate,
    opacity: 1,
  });
  g2.add(zone2Text);

  const ruler = new TimelineRuler({
    id: 'v3_ruler',
    timeline,
    durationSec: ${durationInFrames} / 60,
    chapters: timeline.chapters,
  });

  stage.add(g1, g2);
  stage.addHud(ruler);

  timeline.to(titleNode, { scaleX: 1.05 }, { at: 0.2, duration: 0.4, ease: 'power3.out', label: 'title_scale' });
  timeline.sfx('chime', 0.2);
  audio?.addBgm?.({ time: 0, audioPath: ${JSON.stringify(ambientPath)}, volume: 0.12, duckTo: 0.28, loop: true });
}
`;
}

function attachNetworkMonitor(cdp) {
  const failedRequests = [];
  const httpErrors = [];
  const urlsByRequestId = new Map();

  cdp.on('Network.requestWillBeSent', (params) => {
    if (params.requestId && params.request?.url) {
      urlsByRequestId.set(params.requestId, params.request.url);
    }
  });
  cdp.on('Network.loadingFailed', (params) => {
    if (params.canceled) return;
    failedRequests.push({
      url: urlsByRequestId.get(params.requestId) || params.requestId,
      errorText: params.errorText || 'loadingFailed',
    });
  });
  cdp.on('Network.responseReceived', (params) => {
    const status = params.response?.status;
    if (typeof status === 'number' && status >= 400) {
      httpErrors.push({ url: params.response.url, status });
    }
  });

  return { failedRequests, httpErrors };
}

function assertCleanPage(cdp, monitor, label) {
  const events = cdp.getConsoleEvents();
  const errors = events.filter((e) => e.kind === 'exception' || e.type === 'error');
  const warnings = events.filter((e) => e.type === 'warning');
  assert.equal(errors.length, 0, `${label}: unexpected console/page errors: ${JSON.stringify(errors)}`);
  assert.equal(warnings.length, 0, `${label}: unexpected console warnings: ${JSON.stringify(warnings)}`);
  assert.equal(monitor.failedRequests.length, 0, `${label}: failed requests: ${JSON.stringify(monitor.failedRequests)}`);
  assert.equal(monitor.httpErrors.length, 0, `${label}: HTTP >=400 responses: ${JSON.stringify(monitor.httpErrors)}`);
}

describe('Track 5B — Studio v3 Hygiene & Constitutional Laws', () => {
  it('enforces zero Math.random, zero Date.now, zero Georgia, zero external URLs across Studio UI v3 & WebAudioPlayer', async () => {
    const uiFiles = [
      'src/studio/ui/index.html',
      'src/studio/ui/studio.js',
      'src/studio/ui/studio.css',
      'src/studio/ui/stage-gizmo.js',
      'src/studio/ui/dope-sheet.js',
      'src/studio/ui/spatial-minimap.js',
      'src/audio/webaudio-player.js',
    ];
    for (const rel of uiFiles) {
      const text = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${rel} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${rel} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(text), false, `${rel} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(text), false, `${rel} must not contain external http(s) URLs`);
    }
    const serverText = await fs.readFile(path.join(REPO_ROOT, 'src/studio/server.js'), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(serverText), false, 'src/studio/server.js must not use Math.random()');
    assert.equal(/\bDate\.now\s*\(/.test(serverText), false, 'src/studio/server.js must not use Date.now()');
    const playerText = await fs.readFile(path.join(REPO_ROOT, 'src/audio/webaudio-player.js'), 'utf8');
    assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(playerText), false, 'webaudio-player.js must stay 100% browser-safe');
  });
});

describe('Track 5B — WebAudioPlayer -14 LUFS Preview Mastering & Limiter Parity', () => {
  it('validates mastering options loudly, builds preMaster -> DynamicsCompressor -> ceilingGain -> masterGain topology, and matches OfflineMixer -14 LUFS', async () => {
    assert.throws(() => new WebAudioPlayer({ targetLufs: -61 }), RangeError);
    assert.throws(() => new WebAudioPlayer({ targetLufs: 0.5 }), RangeError);
    assert.throws(() => new WebAudioPlayer({ targetLufs: NaN }), RangeError);
    assert.throws(() => new WebAudioPlayer({ truePeakDb: -21 }), RangeError);
    assert.throws(() => new WebAudioPlayer({ truePeakDb: 0.5 }), RangeError);
    assert.throws(() => new WebAudioPlayer({ limiter: 'bad' }), TypeError);
    assert.throws(() => new WebAudioPlayer({ limiter: { ratio: NaN } }), RangeError);
    assert.throws(() => new WebAudioPlayer({ limiter: { knee: Infinity } }), RangeError);

    const mockCtx = createMasteringMockAudioContext(48000);
    const player = new WebAudioPlayer({
      audioContext: mockCtx,
      masteringPreview: true,
      targetLufs: DEFAULT_TARGET_LUFS,
      truePeakDb: DEFAULT_TRUE_PEAK_DB,
      limiter: true,
    });

    // Quiet ~ -26 LUFS stereo sine voice track
    const n = 48000 * 2;
    const voicePcm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      voicePcm[i] = 0.055 * Math.sin((2 * Math.PI * 330 * i) / 48000);
    }

    const tl = new Timeline({ fps: 60, seed: 42, duration: 2.0 });
    tl.addVoice({
      time: 0,
      durationSec: 2.0,
      pcm: { left: voicePcm, right: voicePcm, sampleRate: 48000 },
    });
    tl.sfx({ preset: 'click', volume: 0.5, seed: 7 }, 0.4);

    await player.prepareGraph(tl);

    // Topology check: preMasterGain -> limiterNode -> ceilingGain -> masterGain -> destination
    assert.equal(mockCtx.compressors.length, 1);
    const limiter = mockCtx.compressors[0];
    assert.equal(limiter.threshold.value, -1.0);
    assert.equal(limiter.knee.value, 0.0);
    assert.equal(limiter.ratio.value, 20);
    assert.equal(limiter.attack.value, 0.001);
    assert.equal(limiter.release.value, 0.05);

    assert.ok(player._preMasterGain.connections.includes(limiter));
    assert.ok(limiter.connections.includes(player._ceilingGain));
    assert.ok(player._ceilingGain.connections.includes(player.masterGain));
    assert.ok(player.masterGain.connections.includes(mockCtx.destination));

    const expectedCeil = Math.pow(10, -1.0 / 20);
    assert.ok(player._ceilingGain.gain.value <= expectedCeil + 1e-9);

    const state = player.getMasteringState();
    assert.equal(state.enabled, true);
    assert.equal(state.targetLufs, -14.0);
    assert.equal(state.truePeakDb, -1.0);
    assert.equal(state.limiterActive, true);
    assert.ok(Number.isFinite(state.measuredLufs));
    assert.ok(state.makeupGain > 1.0 && state.makeupGain <= 4.0);
    assert.ok(Math.abs(player._preMasterGain.gain.value - state.makeupGain) < 1e-6);

    // Compare parity against OfflineMixer({ mastering: true })
    const mixer = new OfflineMixer({ sampleRate: 48000, mastering: true });
    const offline = await mixer.mix(tl);
    const offlineLufs = measureLoudnessLufs({ left: offline.left, right: offline.right, sampleRate: 48000 });
    const previewEffectiveLufs = state.measuredLufs + state.makeupGainDb;
    assert.ok(
      Math.abs(previewEffectiveLufs - offlineLufs.integratedLufs) < 1.0,
      `Preview LUFS (${previewEffectiveLufs}) must track OfflineMixer LUFS (${offlineLufs.integratedLufs})`,
    );

    // Downstream masterVolume & mute still control masterGain
    player.setMasterVolume(0.6);
    assert.equal(player.masterGain.gain.value, 0.6);
    player.setMuted(true);
    assert.equal(player.masterGain.gain.value, 0);
    player.setMuted(false);
    assert.equal(player.masterGain.gain.value, 0.6);

    // setMasteringPreview toggle & softKnee option
    player.setMasteringPreview(false);
    assert.equal(player.getMasteringState().enabled, false);
    assert.equal(player.getMasteringState().limiterActive, false);
    assert.equal(player._preMasterGain.gain.value, 1.0);
    assert.equal(player._ceilingGain.gain.value, 1.0);
    assert.equal(limiter.threshold.value, 0);
    assert.equal(limiter.ratio.value, 1);
    player.setMasteringPreview({ enabled: true, targetLufs: -16, truePeakDb: -1.5, limiter: { softKnee: true } });
    assert.equal(player.getMasteringState().targetLufs, -16);
    assert.equal(limiter.knee.value, 3.0);
    assert.ok(player._ceilingGain.gain.value <= Math.pow(10, -1.5 / 20) + 1e-9);

    // Loud signal (~ -4 LUFS) attenuates preMasterGain < 1.0 toward -14 LUFS
    const loudPcm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      loudPcm[i] = 0.65 * Math.sin((2 * Math.PI * 330 * i) / 48000);
    }
    await player.prepareGraph({
      durationSec: 2.0,
      sfxEvents: [],
      voiceTracks: [{ time: 0, durationSec: 2.0, pcm: { left: loudPcm, right: loudPcm, sampleRate: 48000 } }],
      bgmTracks: [],
    });
    const loudState = player.getMasteringState();
    assert.ok(loudState.measuredLufs > -10, `Expected loud measuredLufs > -10, got ${loudState.measuredLufs}`);
    assert.ok(loudState.makeupGain < 0.7 && loudState.makeupGain >= 0.1, `Expected attenuation < 0.7, got ${loudState.makeupGain}`);

    // Fallback reverb dryGain must not be double-applied in loudness estimation
    const revPlayer = new WebAudioPlayer({ audioContext: createMasteringMockAudioContext(48000) });
    await revPlayer.prepareGraph({
      durationSec: 1.5,
      reverb: { preset: 'room', dry: 0.5, wet: 0.2, seed: 3 },
      sfxEvents: [],
      voiceTracks: [{ time: 0, durationSec: 1.5, pcm: { left: voicePcm.subarray(0, 48000 * 1.5), right: voicePcm.subarray(0, 48000 * 1.5), sampleRate: 48000 } }],
      bgmTracks: [],
    });
    const revState = revPlayer.getMasteringState();
    // -26 LUFS scaled by 0.5 (-6 dB) -> ~ -32 LUFS (not -38 LUFS from double-applying 0.5)
    assert.ok(revState.measuredLufs > -35, `Expected single dryGain application (~-32 LUFS), got ${revState.measuredLufs}`);
    revPlayer.dispose();

    player.dispose();
    assert.equal(limiter.disconnected, true);
  });
});

describe('Track 5B — Studio Server v3 CSRF, Path Containment, Sidecars & fs.watch Hot-Reload', () => {
  it('enforces CSRF + Origin/Host checks, rejects sidecar path traversal, persists sidecars atomically, and hot-reloads cleanly with zero handle leaks', async () => {
    await withTempDir('fm-studio-v3-api-', async (dir) => {
      const scenePath = path.join(dir, 'demo.scene.mjs');
      await fs.writeFile(scenePath, makeSpatialStudioScene({ id: 'v3-api-scene' }), 'utf8');

      // Direct resolveSidecarPath containment checks
      assert.equal(
        path.basename(resolveSidecarPath(scenePath, 'layout')),
        'demo.scene.layout.json',
      );
      assert.equal(
        path.basename(resolveSidecarPath(scenePath, 'timings')),
        'demo.scene.timings.json',
      );
      assert.throws(() => resolveSidecarPath(scenePath, 'layout', '../evil.json'), (e) => e.statusCode === 403);
      assert.throws(() => resolveSidecarPath(scenePath, 'layout', 'bad\0.json'), (e) => e.statusCode === 403);
      assert.throws(() => resolveSidecarPath(scenePath, 'layout', os.tmpdir()), (e) => e.statusCode === 403);
      assert.throws(() => validateLayoutSidecar({ version: 1, nodes: { a: { x: 'bad' } } }), (e) => e.statusCode === 400);
      assert.throws(() => validateLayoutSidecar({ version: 1, unknownKey: true }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, markers: [{ name: 'm', time: -2 }] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, beats: [{ id: 'b1', start: 2, end: 1 }] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, tweens: [null] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, voiceTracks: [{ time: -1 }] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, voiceTracks: [{ start: -1 }] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, voiceTracks: [{ durationSec: -0.5 }] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, voiceTracks: [{ volume: -0.1 }] }), (e) => e.statusCode === 400);
      assert.throws(() => validateTimingsSidecar({ version: 1, voiceTracks: [{ index: -1 }] }), (e) => e.statusCode === 400);

      const studio = await startStudioServer(scenePath, { port: 0 });
      const ac = new AbortController();
      try {
        // 1. HTML meta tag & /api/scene csrfToken match
        const html = await (await fetch(`${studio.url}/`)).text();
        const metaMatch = html.match(/<meta name="fremion-csrf-token" content="([0-9a-f]+)">/i);
        assert.ok(metaMatch && metaMatch[1], 'index.html must include fremion-csrf-token meta tag');
        const sceneJson = await (await fetch(`${studio.url}/api/scene`)).json();
        assert.equal(sceneJson.csrfToken, metaMatch[1]);
        assert.equal(sceneJson.spatialWorld.zones.length, 2);
        assert.equal(sceneJson.spatialWorld.waypoints.length, 2);
        const token = sceneJson.csrfToken;

        // 2. CSRF & Origin enforcement on /api/layout and /api/timings
        const rNoToken = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: 1, nodes: {}, waypoints: {} }),
        });
        assert.equal(rNoToken.status, 403);

        const rBadToken = await fetch(`${studio.url}/api/timings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': '0'.repeat(48) },
          body: JSON.stringify({ version: 1, markers: [] }),
        });
        assert.equal(rBadToken.status, 403);

        const rEvilOrigin = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': token,
            'Origin': 'http://evil.example',
          },
          body: JSON.stringify({ version: 1, nodes: {}, waypoints: {} }),
        });
        assert.equal(rEvilOrigin.status, 403);

        // Cross-origin on v2 route must also be blocked with 403
        const rEvilV2 = await fetch(`${studio.url}/api/timeline/markers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Origin': 'http://evil.example',
          },
          body: JSON.stringify({ markerName: 'cue_mid', time: 1.1 }),
        });
        assert.equal(rEvilV2.status, 403);

        // Path traversal query & body overrides rejected
        const rTravQuery = await fetch(`${studio.url}/api/layout?path=${encodeURIComponent('../escape.json')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': token },
          body: JSON.stringify({ version: 1, nodes: {}, waypoints: {} }),
        });
        assert.equal(rTravQuery.status, 403);

        const rEmptyQueryEscapeBody = await fetch(`${studio.url}/api/layout?path=`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': token },
          body: JSON.stringify({ version: 1, path: '../escape.json', nodes: {}, waypoints: {} }),
        });
        assert.equal(rEmptyQueryEscapeBody.status, 403);

        const rNonStringPath = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': token },
          body: JSON.stringify({ version: 1, path: 123, nodes: {}, waypoints: {} }),
        });
        assert.equal(rNonStringPath.status, 400);

        // Malformed schema -> 400
        const rBadSchema = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': token },
          body: JSON.stringify({ version: 1, waypoints: { wp_01: { zoom: 0.01 } } }),
        });
        assert.equal(rBadSchema.status, 400);

        // 3. Connect SSE listener before valid sidecar write + fs.watch edit
        const sseEvents = [];
        const sseRes = await fetch(`${studio.url}/api/events`, { signal: ac.signal });
        assert.equal(sseRes.status, 200);
        const reader = sseRes.body.getReader();
        const decoder = new TextDecoder();
        let sseBuf = '';
        const pumpSse = (async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              sseBuf += decoder.decode(value, { stream: true });
              let idx;
              while ((idx = sseBuf.indexOf('\n\n')) !== -1) {
                const block = sseBuf.slice(0, idx);
                sseBuf = sseBuf.slice(idx + 2);
                const evMatch = block.match(/^event:\s*(.+)$/m);
                const dataMatch = block.match(/^data:\s*(.+)$/m);
                if (evMatch && dataMatch) {
                  sseEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
                }
              }
            }
          } catch {
            // AbortError expected on cleanup
          }
        })();

        // 4. Valid POST /api/layout + POST /api/timings
        const layoutPayload = {
          version: 1,
          nodes: { title_node: { x: 140, y: -90, scaleX: 1.15, scaleY: 1.15, rotation: 0.25 } },
          waypoints: { wp_02: { x: 2600, y: 50, zoom: 1.25 } },
        };
        const rLayoutOk = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': token },
          body: JSON.stringify(layoutPayload),
        });
        assert.equal(rLayoutOk.status, 200);

        const layoutDisk = JSON.parse(await fs.readFile(path.join(dir, 'demo.scene.layout.json'), 'utf8'));
        assert.equal(layoutDisk.nodes.title_node.x, 140);
        assert.equal(layoutDisk.waypoints.wp_02.zoom, 1.25);

        const timingsPayload = {
          version: 1,
          markers: [{ name: 'cue_mid', time: 1.35, locked: false, source: 'manual' }],
        };
        const rTimingsOk = await fetch(`${studio.url}/api/timings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': token },
          body: JSON.stringify(timingsPayload),
        });
        assert.equal(rTimingsOk.status, 200);
        const timingsDisk = JSON.parse(await fs.readFile(path.join(dir, 'demo.scene.timings.json'), 'utf8'));
        assert.equal(timingsDisk.markers[0].time, 1.35);

        // Verify sidecar-updated SSE arrived and NO fs.watch echo scene-reloaded occurred for our own write
        await waitUntil(() => sseEvents.filter((e) => e.event === 'sidecar-updated').length >= 2);
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(
          sseEvents.some((e) => e.event === 'scene-reloaded'),
          false,
          'Self-initiated atomic sidecar writes must not trigger fs.watch scene-reloaded echo',
        );

        // 5. External edit to demo.scene.mjs triggers debounced fs.watch scene-reloaded SSE
        const updatedScene = makeSpatialStudioScene({ id: 'v3-api-scene-reloaded' });
        await fs.writeFile(scenePath, updatedScene, 'utf8');
        const reloadedEvent = await waitUntil(() => sseEvents.find((e) => e.event === 'scene-reloaded'), 6000);
        assert.equal(reloadedEvent.data.reason, 'fs-watch');
        assert.equal(reloadedEvent.data.timestamp, null);
        assert.equal(reloadedEvent.data.generation, 1);

        const sceneAfterReload = await (await fetch(`${studio.url}/api/scene`)).json();
        assert.equal(sceneAfterReload.id, 'v3-api-scene-reloaded');
        assert.equal(sceneAfterReload.layoutSidecar.nodes.title_node.x, 140);
        assert.equal(sceneAfterReload.timingsSidecar.markers[0].time, 1.35);

        ac.abort();
        await pumpSse;
      } finally {
        ac.abort();
        await studio.close();
      }
    });
  });
});

describe('Track 5B — Studio v3 UI in Headless Chrome CDP (1280x720 & 800x600)', () => {
  it('exercises StageGizmo, DopeSheet, SpatialWorld minimap, and 0.5x/0.25x proxy scrubbing with 0 console errors/warnings', async () => {
    await withTempDir('fm-studio-v3-cdp-', async (dir) => {
      const voWav = path.join(dir, 'vo_v3.wav');
      await fs.writeFile(voWav, makeToneWavBuffer({ durationSec: 1.5, freq: 340, amp: 0.15 }));

      const scenePath = path.join(dir, 'v3-scene.mjs');
      await fs.writeFile(scenePath, makeSpatialStudioScene({ id: 'v3-cdp-scene', voiceWavPath: voWav }), 'utf8');

      const studio = await startStudioServer(scenePath, { port: 0 });
      try {
        await withCdpBrowser(async (cdp) => {
          await cdp.send('Network.enable');
          const monitor = attachNetworkMonitor(cdp);
          await cdp.navigate(studio.url);

          // Wait until ready
          const initInfo = await cdp.evaluate(async () => {
            const deadline = Date.now() + 15000;
            while (document.documentElement.dataset.fmReady !== 'true' && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 25));
            }
            const mm = document.getElementById('spatial-minimap-canvas');
            const mmCtx = mm?.getContext('2d');
            const img = mmCtx ? mmCtx.getImageData(0, 0, mm.width, mm.height).data : [];
            let nonBgPixels = 0;
            for (let i = 0; i < img.length; i += 4) {
              if (img[i] !== 6 || img[i + 1] !== 6 || img[i + 2] !== 8) {
                nonBgPixels += 1;
              }
            }
            return {
              fmReady: document.documentElement.dataset.fmReady,
              masteringText: document.getElementById('mastering-readout')?.textContent || '',
              dopeRows: document.querySelectorAll('#dope-sheet-tracks .fm-ds-row').length,
              dopeBeats: document.querySelectorAll('#dope-sheet-tracks [data-ds-beat]').length,
              dopeWaypoints: document.querySelectorAll('#dope-sheet-tracks [data-ds-waypoint]').length,
              minimapNonBg: nonBgPixels,
              bodyText: (document.body.innerText || '').normalize('NFC'),
            };
          });
          assert.equal(initInfo.fmReady, 'true');
          assert.match(initInfo.masteringText, /-14\.0 LUFS.*-1\.0 dBTP/);
          assert.equal(initInfo.dopeRows, 3);
          assert.ok(initInfo.dopeBeats >= 2);
          assert.ok(initInfo.dopeWaypoints >= 2);
          assert.ok(initInfo.minimapNonBg > 80, `Expected non-empty spatial minimap pixels, got ${initInfo.minimapNonBg}`);
          assert.equal(/\bNaN\b|\bInfinity\b|\bundefined\b/.test(initInfo.bodyText), false);

          // 1. StageGizmo: select title_node via Bounds Inspector, drag move handle, test Escape cancel, then commit drag
          await cdp.evaluate(() => {
            document.querySelector('[data-node-id="title_node"]')?.click();
          });
          const gizmoSelected = await cdp.evaluate(() => ({
            hasMove: Boolean(document.querySelector('[data-gizmo-handle="move"]')),
            hasRotate: Boolean(document.querySelector('[data-gizmo-handle="rotate"]')),
            hasScale: Boolean(document.querySelector('[data-gizmo-handle="scale-se"]')),
            readout: document.getElementById('gizmo-readout')?.textContent || '',
          }));
          assert.equal(gizmoSelected.hasMove, true);
          assert.equal(gizmoSelected.hasRotate, true);
          assert.equal(gizmoSelected.hasScale, true);
          assert.match(gizmoSelected.readout, /title_node/);

          // Test Escape cancel mid-drag does NOT write layout.json
          await cdp.evaluate(() => {
            const h = document.querySelector('[data-gizmo-handle="move"]');
            const r = h.getBoundingClientRect();
            const sx = r.left + r.width * 0.5;
            const sy = r.top + r.height * 0.5;
            h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 21, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 21, clientX: sx + 40, clientY: sy + 20 }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 21, clientX: sx + 40, clientY: sy + 20 }));
          });
          const readoutAfterEsc = await cdp.evaluate(() => document.getElementById('gizmo-readout')?.textContent || '');
          assert.match(readoutAfterEsc, /x:0\b/);

          // Real drag move + commit -> saves v3-scene.layout.json
          await cdp.evaluate(() => {
            const h = document.querySelector('[data-gizmo-handle="move"]');
            const r = h.getBoundingClientRect();
            const sx = r.left + r.width * 0.5;
            const sy = r.top + r.height * 0.5;
            h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 22, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 22, clientX: sx + 50, clientY: sy + 25 }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 22, clientX: sx + 50, clientY: sy + 25 }));
          });

          const layoutFile = path.join(dir, 'v3-scene.layout.json');
          const savedLayout = await waitUntil(async () => {
            try {
              const json = JSON.parse(await fs.readFile(layoutFile, 'utf8'));
              return json?.nodes?.title_node ? json : null;
            } catch {
              return null;
            }
          });
          assert.ok(savedLayout.nodes.title_node.x > 20, `Expected title_node.x > 20, got ${savedLayout.nodes.title_node.x}`);

          // Drag scale-se and rotate handles -> updates scaleX/scaleY and rotation in v3-scene.layout.json
          await cdp.evaluate(() => {
            const sh = document.querySelector('[data-gizmo-handle="scale-se"]');
            const sr = sh.getBoundingClientRect();
            const sx = sr.left + sr.width * 0.5;
            const sy = sr.top + sr.height * 0.5;
            sh.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 26, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 26, clientX: sx + 35, clientY: sy + 20 }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 26, clientX: sx + 35, clientY: sy + 20 }));
          });
          const scaledLayout = await waitUntil(async () => {
            const json = JSON.parse(await fs.readFile(layoutFile, 'utf8'));
            return json?.nodes?.title_node?.scaleX > 1.05 ? json : null;
          });
          assert.ok(scaledLayout.nodes.title_node.scaleX > 1.05);

          await cdp.evaluate(() => {
            const rh = document.querySelector('[data-gizmo-handle="rotate"]');
            const rr = rh.getBoundingClientRect();
            const sx = rr.left + rr.width * 0.5;
            const sy = rr.top + rr.height * 0.5;
            rh.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 27, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 27, clientX: sx + 40, clientY: sy + 15 }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 27, clientX: sx + 40, clientY: sy + 15 }));
          });
          const rotatedLayout = await waitUntil(async () => {
            const json = JSON.parse(await fs.readFile(layoutFile, 'utf8'));
            return Math.abs(json?.nodes?.title_node?.rotation || 0) > 0.05 ? json : null;
          });
          assert.ok(Math.abs(rotatedLayout.nodes.title_node.rotation) > 0.05);

          // Enable Snap 10px and drag title_node -> x & y snap cleanly to multiples of 10
          await cdp.evaluate(() => {
            document.getElementById('gizmo-snap-btn')?.click();
            const h = document.querySelector('[data-gizmo-handle="move"]');
            const r = h.getBoundingClientRect();
            const sx = r.left + r.width * 0.5;
            const sy = r.top + r.height * 0.5;
            h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 28, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 28, clientX: sx + 17, clientY: sy + 13 }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 28, clientX: sx + 17, clientY: sy + 13 }));
          });
          const snappedLayout = await waitUntil(async () => {
            const json = JSON.parse(await fs.readFile(layoutFile, 'utf8'));
            const tn = json?.nodes?.title_node;
            if (tn && Math.abs(tn.x % 10) < 1e-6 && Math.abs(tn.y % 10) < 1e-6 && tn.x !== savedLayout.nodes.title_node.x) {
              return json;
            }
            return null;
          });
          assert.equal(Math.abs(snappedLayout.nodes.title_node.x % 10), 0);
          assert.equal(Math.abs(snappedLayout.nodes.title_node.y % 10), 0);
          await cdp.evaluate(() => document.getElementById('gizmo-snap-btn')?.click());

          // 2. SpatialWorld Minimap click seeks to wp_02 arrival/dwell frame (at=1.2 + flight=0.6 = 1.8s -> f108) & selects wp_02
          await cdp.evaluate(() => {
            const mm = document.getElementById('spatial-minimap-canvas');
            const rect = mm.getBoundingClientRect();
            // Right-half zone/waypoint wp_02 sits around 75% width, 50% height
            mm.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId: 23,
              clientX: rect.left + rect.width * 0.75,
              clientY: rect.top + rect.height * 0.5,
            }));
          });
          const afterMinimapClick = await cdp.evaluate(() => ({
            frame: Number(document.getElementById('frame-scrubber').value),
            hasWpHandle: Boolean(document.querySelector('[data-gizmo-handle="waypoint-move"][data-gizmo-waypoint="wp_02"]')),
            readout: document.getElementById('gizmo-readout')?.textContent || '',
          }));
          assert.equal(afterMinimapClick.frame, 108);
          assert.equal(afterMinimapClick.hasWpHandle, true);
          assert.match(afterMinimapClick.readout, /WP wp_02/);

          // Drag waypoint wp_02 handle -> updates waypoints.wp_02 in v3-scene.layout.json
          await cdp.evaluate(() => {
            const wpH = document.querySelector('[data-gizmo-handle="waypoint-move"]');
            const r = wpH.getBoundingClientRect();
            const sx = r.left + r.width * 0.5;
            const sy = r.top + r.height * 0.5;
            wpH.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 24, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 24, clientX: sx + 30, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 24, clientX: sx + 30, clientY: sy }));
          });
          const savedWpLayout = await waitUntil(async () => {
            const json = JSON.parse(await fs.readFile(layoutFile, 'utf8'));
            return json?.waypoints?.wp_02 ? json : null;
          });
          assert.ok(Number.isFinite(savedWpLayout.waypoints.wp_02.x));

          // 3. DopeSheet drag-to-nudge marker -> saves v3-scene.timings.json
          await cdp.evaluate(() => {
            const lane = document.querySelector('[data-track="beats"] .fm-ds-lane');
            const key = lane.querySelector('[data-ds-marker="cue_mid"]');
            const kRect = key.getBoundingClientRect();
            const lRect = lane.getBoundingClientRect();
            const sx = kRect.left + kRect.width * 0.5;
            const sy = kRect.top + kRect.height * 0.5;
            const ex = lRect.left + lRect.width * 0.55;
            key.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 25, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 25, clientX: ex, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 25, clientX: ex, clientY: sy }));
          });

          const timingsFile = path.join(dir, 'v3-scene.timings.json');
          const savedTimings = await waitUntil(async () => {
            try {
              const json = JSON.parse(await fs.readFile(timingsFile, 'utf8'));
              return Array.isArray(json?.markers) ? json : null;
            } catch {
              return null;
            }
          });
          const nudgedMarker = savedTimings.markers.find((m) => m.name === 'cue_mid');
          assert.ok(nudgedMarker && nudgedMarker.time > 1.3, `Expected cue_mid nudged > 1.3s, got ${nudgedMarker?.time}`);

          // 4. Proxy Live Scrubbing toggle (0.5x & 0.25x) preserves logical 1920x1080 math/gizmo coords
          const proxyCheck = await cdp.evaluate(() => {
            const sel = document.getElementById('proxy-scale-select');
            const stage = document.getElementById('fm-stage');
            const box = document.getElementById('stage-scale-box');
            const gizmo = document.getElementById('stage-gizmo-overlay');
            const boxRectBefore = box.getBoundingClientRect();

            sel.value = '0.5';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const halfW = stage.width;
            const halfH = stage.height;

            sel.value = '0.25';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const qtrW = stage.width;
            const qtrH = stage.height;
            const boxRectAfter = box.getBoundingClientRect();

            // Enable QA Audit at 0.25x proxy scale to verify canonical full-res audit path
            document.getElementById('qa-overlay-btn').click();
            const qaText = document.getElementById('qa-summary')?.innerText || '';
            document.getElementById('qa-overlay-btn').click();

            sel.value = '1';
            sel.dispatchEvent(new Event('change', { bubbles: true }));

            return {
              halfW,
              halfH,
              qtrW,
              qtrH,
              boxSameW: Math.abs(boxRectBefore.width - boxRectAfter.width) <= 1,
              gizmoViewBox: gizmo.getAttribute('viewBox'),
              qaText,
            };
          });
          assert.equal(proxyCheck.halfW, 960);
          assert.equal(proxyCheck.halfH, 540);
          assert.equal(proxyCheck.qtrW, 480);
          assert.equal(proxyCheck.qtrH, 270);
          assert.equal(proxyCheck.boxSameW, true);
          assert.equal(proxyCheck.gizmoViewBox, '0 0 1920 1080');
          assert.match(proxyCheck.qaText, /PASS|FAIL/);

          // 5. Responsive 800x600 viewport check
          await cdp.setViewport(800, 600);
          await new Promise((r) => setTimeout(r, 80));
          const narrowCheck = await cdp.evaluate(() => {
            const c = document.getElementById('fm-stage').getBoundingClientRect();
            const sc = document.getElementById('frame-scrubber').getBoundingClientRect();
            const ds = document.getElementById('dope-sheet-panel').getBoundingClientRect();
            const mm = document.getElementById('spatial-minimap-canvas').getBoundingClientRect();
            return {
              cw: c.width,
              ch: c.height,
              cRight: c.right,
              scW: sc.width,
              dsH: ds.height,
              mmW: mm.width,
              docScrollW: document.documentElement.scrollWidth,
              hasNaN: /\bNaN\b|\bInfinity\b|\bundefined\b/.test(document.body.innerText || ''),
            };
          });
          assert.ok(narrowCheck.cw > 0 && narrowCheck.ch > 0);
          assert.ok(narrowCheck.cRight <= 801);
          assert.ok(narrowCheck.scW > 0);
          assert.ok(narrowCheck.dsH > 0);
          assert.ok(narrowCheck.mmW > 0);
          assert.ok(narrowCheck.docScrollW <= 801, `Horizontal overflow at 800x600: ${narrowCheck.docScrollW}`);
          assert.equal(narrowCheck.hasNaN, false);

          assertCleanPage(cdp, monitor, 'Studio v3 CDP');
        }, { width: 1280, height: 720, workspacePrefix: 'fm-studio-v3-' });
      } finally {
        await studio.close();
      }
    });
  });

  it('remediates HIGH-2 (MultiPlaneMedia._planeNodes), MED-6 (getEffectiveParallax drag), MED-13 (/api/layout rollback), LOW-15 (SSE meta/error), LOW-16 (DopeSheet drag cancel)', async () => {
    await withTempDir('fm-studio-mpm-rollback-', async (dir) => {
      const mpmScenePath = path.join(dir, 'mpm-scene.mjs');
      await fs.writeFile(
        mpmScenePath,
        `import { PALETTE, Group, TextNode, MultiPlaneMedia } from ${JSON.stringify(INDEX_URL)};
export const id = 'mpm-studio-parity';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  const { stage, camera, timeline } = ctx;
  camera.zoom = 2.5;
  camera.x = 200;
  camera.y = -150;
  const pTxt = new TextNode({ id: 'srv_plane_txt', text: 'Lớp sâu'.normalize('NFC'), x: 0, y: 0, fontSize: 32, color: PALETTE.inkPure });
  const mpm = new MultiPlaneMedia({
    id: 'srv_mpm',
    x: -200,
    y: 0,
    width: 320,
    height: 180,
    clipToBounds: false,
    planes: [{ id: 'txt', node: pTxt, depth: 0 }],
  });
  stage.add(mpm);
  const hudGroup = new Group({ id: 'hud_grp', x: 0, y: 0, parallax: 0 });
  const hudChild = new TextNode({ id: 'hud_label', text: 'HUD', x: 0, y: 0, fontSize: 28, color: PALETTE.inkPure });
  hudGroup.add(hudChild);
  stage.addHud(hudGroup);
  timeline.registerRoot(stage.root);
  timeline.bake();
}
export function evaluate() {}
export default { id, width, height, fps, durationInFrames, setup, evaluate };
`,
        'utf8',
      );

      const studio = await startStudioServer(mpmScenePath, { port: 0 });
      try {
        const meta = await (await fetch(`${studio.url}/api/scene`)).json();
        const planeNodeBefore = meta.nodes.find((n) => n.id === 'srv_plane_txt');
        assert.ok(planeNodeBefore, 'GET /api/scene must include MultiPlaneMedia._planeNodes child');
        // With camera (x=200, y=-150, zoom=2.5), mpm at (-200, 0) -> screenX = ( -200 - 200 ) * 2.5 + 960 = -40
        assert.ok(Number.isFinite(planeNodeBefore.bounds.x) && planeNodeBefore.bounds.width > 0);

        // Persist valid layout moving srv_plane_txt by +120px X
        const saveOk = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': meta.csrfToken },
          body: JSON.stringify({ version: 1, nodes: { srv_plane_txt: { x: 120, y: 40 } }, waypoints: {} }),
        });
        assert.equal(saveOk.status, 200);
        const sceneAfter = await (await fetch(`${studio.url}/api/scene`)).json();
        const planeNodeAfter = sceneAfter.nodes.find((n) => n.id === 'srv_plane_txt');
        assert.equal(planeNodeAfter.x, 120);
        assert.equal(planeNodeAfter.y, 40);
        const afterCx = planeNodeAfter.bounds.x + planeNodeAfter.bounds.width * 0.5;
        const beforeCx = planeNodeBefore.bounds.x + planeNodeBefore.bounds.width * 0.5;
        // Moved +120 in world X at zoom=2.5 -> +300px in screen X
        assert.ok(Math.abs((afterCx - beforeCx) - 300) <= 3, `Expected +300px screen delta, got ${afterCx - beforeCx}`);

        // MED-13: Force writeSidecarAtomic failure using a directory path for ?path=
        const dirAsLayout = path.join(dir, 'dir-as-layout.json');
        await fs.mkdir(dirAsLayout);
        const failRes = await fetch(`${studio.url}/api/layout?path=${encodeURIComponent(dirAsLayout)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': meta.csrfToken },
          body: JSON.stringify({ version: 1, nodes: { srv_plane_txt: { x: 999, y: 999 } }, waypoints: {} }),
        });
        assert.ok(failRes.status >= 400, `Expected failure status when layout target is a directory, got ${failRes.status}`);

        // State must roll back to pre-failed layout (x: 120, y: 40), NOT remain mutated to 999!
        const sceneRolledBack = await (await fetch(`${studio.url}/api/scene`)).json();
        const planeRolledBack = sceneRolledBack.nodes.find((n) => n.id === 'srv_plane_txt');
        assert.equal(planeRolledBack.x, 120);
        assert.equal(planeRolledBack.y, 40);

        // Browser CDP checks for HIGH-2 (StageGizmo), MED-6 (getEffectiveParallax), LOW-15 (SSE), LOW-16 (DopeSheet)
        await withCdpBrowser(async (cdp) => {
          await cdp.send('Network.enable');
          const monitor = attachNetworkMonitor(cdp);
          await cdp.navigate(studio.url);

          const cdpRes = await cdp.evaluate(async () => {
            const deadline = Date.now() + 15000;
            while (document.documentElement.dataset.fmReady !== 'true' && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 25));
            }
            const { Stage } = await import('/src/core/stage.js');
            const { Group } = await import('/src/core/node.js');
            const { TextNode } = await import('/src/primitives/text-node.js');
            const { MultiPlaneMedia } = await import('/src/primitives/multi-plane-media.js');
            const { PALETTE } = await import('/src/core/palette.js');
            const { StageGizmoController } = await import('/stage-gizmo.js');
            const { DopeSheetController } = await import('/dope-sheet.js');

            const st = new Stage({ grainOpacity: 0 });
            st.camera.zoom = 2.5;
            st.camera.x = 200;
            st.camera.y = -150;
            const hudGrp = new Group({ id: 'hud_g', x: 0, y: 0, parallax: 0 });
            const hudLbl = new TextNode({ id: 'hud_lbl', text: 'HUD', x: 0, y: 0, fontSize: 28, color: PALETTE.inkPure });
            hudGrp.add(hudLbl);
            st.addHud(hudGrp);
            const pNode = new TextNode({ id: 'p_lbl', text: 'Sâu', x: 0, y: 0, fontSize: 28, color: PALETTE.inkPure });
            const pDeep = new TextNode({ id: 'p_deep', text: 'Parallax', x: 0, y: 0, fontSize: 24, color: PALETTE.inkPure });
            const mpm = new MultiPlaneMedia({
              id: 'c_mpm',
              x: -200,
              y: 100,
              width: 300,
              height: 180,
              clipToBounds: false,
              planes: [
                { id: 'p1', node: pNode, depth: 0 },
                { id: 'p2', node: pDeep, depth: 2.0 },
              ],
            });
            st.add(mpm);

            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.style.width = '1920px';
            svg.style.height = '1080px';
            document.body.appendChild(svg);
            svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1920, height: 1080 });

            let lastPatch = null;
            const gizmo = new StageGizmoController({
              svg,
              getStageContext: () => ({
                stage: st,
                camera: st.camera,
                width: 1920,
                height: 1080,
                currentFrame: 0,
                fps: 60,
                waypoints: [],
              }),
              onPreviewTransform: ({ patch }) => { lastPatch = patch; },
            });
            const foundPlane = gizmo._findNodeById(st, 'p_lbl') === pNode;
            const clickableItems = gizmo._collectClickableNodes(st, st.camera, 1920, 1080, 0);
            const clickableHasPlane = clickableItems.some((it) => it.node === pNode);
            // Verify _findNodeEntryById + _computeNodeScreenBounds matches _collectClickableNodes for depth != 0 parallax plane
            const deepClickable = clickableItems.find((it) => it.node === pDeep);
            const deepEntry = gizmo._findNodeEntryById(st, 'p_deep', 0);
            const deepSelectedBounds = gizmo._computeNodeScreenBounds(
              deepEntry.node,
              st.camera,
              1920,
              1080,
              0,
              deepEntry.hostMatrix,
              deepEntry.hostParallax,
            );
            const deepBoundsMatch = Boolean(
              deepClickable
              && Math.abs(deepClickable.bounds.x - deepSelectedBounds.x) < 1e-4
              && Math.abs(deepClickable.bounds.y - deepSelectedBounds.y) < 1e-4,
            );
            gizmo.selectNode('hud_lbl');
            gizmo._startDrag({ clientX: 500, clientY: 500 }, 'move', { requireThreshold: false });
            window.dispatchEvent(new PointerEvent('pointermove', { clientX: 600, clientY: 540 }));
            window.dispatchEvent(new PointerEvent('pointerup', { clientX: 600, clientY: 540 }));
            svg.remove();
            gizmo.dispose();

            // LOW-16: DopeSheetController.render() cancels active drag cleanly
            const dsBox = document.createElement('div');
            const dsTracks = document.createElement('div');
            dsBox.appendChild(dsTracks);
            document.body.appendChild(dsBox);
            let dsPreviews = 0;
            let dsCommits = 0;
            const ds = new DopeSheetController({
              container: dsBox,
              tracksEl: dsTracks,
              getDurationSec: () => 4,
              getFps: () => 60,
              getDurationInFrames: () => 240,
              onNudgePreview: () => { dsPreviews += 1; },
              onNudgeCommit: () => { dsCommits += 1; },
            });
            ds.setData({ markers: [{ name: 'cue_1', time: 1.0, locked: false }], beats: [], tweens: [], waypoints: [] });
            const mBtn = dsTracks.querySelector('[data-ds-marker="cue_1"]');
            if (mBtn) {
              mBtn.parentElement.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 30 });
              mBtn.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 100, pointerId: 1, bubbles: true }));
            }
            const hadCleanupBeforeRender = typeof ds._activeDragCleanup === 'function';
            ds.render();
            const hasCleanupAfterRender = ds._activeDragCleanup !== null;
            window.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, pointerId: 1 }));
            window.dispatchEvent(new PointerEvent('pointerup', { clientX: 200, pointerId: 1 }));
            ds.dispose();
            dsBox.remove();

            // Verify live studio.js #bounds-inspector collected srv_plane_txt from MultiPlaneMedia._planeNodes
            const inspectorHasPlane = Boolean(document.querySelector('#bounds-inspector [data-node-id="srv_plane_txt"]'));

            return {
              foundPlane,
              clickableHasPlane,
              deepBoundsMatch,
              inspectorHasPlane,
              hudPatch: lastPatch,
              hadCleanupBeforeRender,
              hasCleanupAfterRender,
              dsPreviews,
              dsCommits,
            };
          });

          assert.equal(cdpRes.foundPlane, true);
          assert.equal(cdpRes.clickableHasPlane, true);
          assert.equal(cdpRes.deepBoundsMatch, true, 'Expected _findNodeEntryById and _collectClickableNodes to match on depth!=0 parallax plane');
          assert.equal(cdpRes.inspectorHasPlane, true, 'Expected studio.js #bounds-inspector to list MultiPlaneMedia._planeNodes child');
          assert.ok(cdpRes.hudPatch);
          assert.ok(Math.abs(cdpRes.hudPatch.x - 100) < 1e-6, `Expected HUD Group child x=100 (parallax=0), got ${cdpRes.hudPatch.x}`);
          assert.ok(Math.abs(cdpRes.hudPatch.y - 40) < 1e-6, `Expected HUD Group child y=40 (parallax=0), got ${cdpRes.hudPatch.y}`);
          assert.equal(cdpRes.hadCleanupBeforeRender, true);
          assert.equal(cdpRes.hasCleanupAfterRender, false);
          assert.equal(cdpRes.dsPreviews, 0);
          assert.equal(cdpRes.dsCommits, 0);

          // Live LOW-15 & MED-4 SSE checks in Chrome CDP:
          // 1) POST /api/timings emits sidecar-updated with fps + voiceTracks & preserves sceneMeta
          const timingsSseRes = await fetch(`${studio.url}/api/timings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': meta.csrfToken },
            body: JSON.stringify({
              version: 1,
              fps: 30,
              markers: [{ name: 'cue_sse', time: 0.5, locked: false, source: 'manual' }],
            }),
          });
          assert.equal(timingsSseRes.status, 200);
          const timingsSseJson = await timingsSseRes.json();
          assert.equal(timingsSseJson.fps, 30);
          assert.ok(Array.isArray(timingsSseJson.voiceTracks));

          await waitUntil(async () => cdp.evaluate(() => {
            const metaText = document.getElementById('scene-meta')?.textContent || '';
            const statusText = document.getElementById('status-banner')?.textContent || '';
            return metaText.includes('30fps') && statusText.includes('Applied timings sidecar');
          }), 6000);

          // 2) Live scene-reload-error SSE when scene file gets syntax error
          await fs.writeFile(mpmScenePath, 'export const broken = ;\n', 'utf8');
          const reloadErrStatus = await waitUntil(async () => cdp.evaluate(() => {
            const el = document.getElementById('status-banner');
            if (!el || !el.classList.contains('fm-status-error')) return null;
            return el.textContent || '';
          }), 6000);
          assert.match(reloadErrStatus, /Reload failed/i);

          assertCleanPage(cdp, monitor, 'Studio v3 remediation CDP');
        }, { width: 1280, height: 720, workspacePrefix: 'fm-studio-v3-rem-' });
      } finally {
        await studio.close();
      }
    });

    // LOW-15: Verify studio.js handles scene-reload-error SSE and preserves state.sceneMeta on sidecar-updated
    const studioJsSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'studio.js'), 'utf8');
    assert.ok(studioJsSrc.includes("addEventListener('scene-reload-error'"));
    assert.ok(studioJsSrc.includes('{ ...state.sceneMeta, ...meta }'));
  });
});
