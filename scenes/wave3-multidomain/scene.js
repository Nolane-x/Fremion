import {
  PALETTE,
  LAYOUT,
  Group,
  TextNode,
  MathExpr,
  VectorPath,
  TimelineRuler,
  followThrough,
  DataSeries,
  GeoMap2D,
  ArchivalMedia,
  SystemArchitecture,
  StickCharacterRig,
  MockSilentVoiceAdapter,
} from '../../src/index.js';

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const BGM_AMBIENT_PATH = '../../assets/sfx/ambient_pad.mp3';
const SFX_CHIME_PATH = '../../assets/sfx/chime_harmonic.wav';
const SFX_IMPACT_PATH = '../../assets/sfx/impact_heavy.wav';
const SFX_WHOOSH_PATH = '../../assets/sfx/whoosh_air.mp3';
const SFX_TICK_PATH = '../../assets/sfx/clock_tick.wav';

const CHAPTERS = [
  { id: 'ch_01', title: 'TÀI CHÍNH KÉP'.normalize('NFC'), startSec: 0.0 },
  { id: 'ch_02', title: 'CON ĐƯỜNG TƠ LỤA'.normalize('NFC'), startSec: 3.0 },
  { id: 'ch_03', title: 'KIẾN TRÚC GÓI TIN'.normalize('NFC'), startSec: 6.0 },
  { id: 'ch_04', title: 'NHÂN VẬT 2D'.normalize('NFC'), startSec: 9.0 },
];

const NARRATIONS = [
  { start: 0.25, text: 'Tăng trưởng kép hàm mũ bỏ xa đường tuyến tính qua nhiều chu kỳ.'.normalize('NFC') },
  { start: 3.25, text: 'Bản đồ ngoại tuyến vẽ hành trình Á Âu cùng tư liệu lưu trữ.'.normalize('NFC') },
  { start: 6.25, text: 'Kiến trúc hệ thống truyền gói tin và đầu đọc băng bộ nhớ xác định.'.normalize('NFC') },
  { start: 9.25, text: 'Nhân vật hai chiều diễn hoạt động học ngược và bước nhảy parabol.'.normalize('NFC') },
];

async function scheduleVoiceBeat(timeline, voAdapter, timeSec, text) {
  const cleanText = String(text).normalize('NFC');
  let adapterResult;
  if (!IS_NODE) {
    adapterResult = await voAdapter.synthesize({ text: cleanText, language: 'vi', speed: 1.0 });
  } else {
    const words = cleanText.trim().split(/\s+/).filter(Boolean);
    const stepSec = 60 / (voAdapter.wordsPerMinuteVi || 185);
    const durationSec = Math.max(0.35, Number((words.length * stepSec).toFixed(4)));
    adapterResult = {
      audioPath: SFX_TICK_PATH,
      durationSec,
      sampleRate: 48000,
      pcm: { left: new Float32Array(1), right: new Float32Array(1), sampleRate: 48000 },
    };
  }
  timeline.addVoice({ time: timeSec, adapterResult, volume: 0.72, text: cleanText });
}

export const id = 'wave3-multidomain-flagship';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 720;

export async function setup({ stage, timeline, audio, renderGate }) {
  // Persistent TimelineRuler HUD (safe zone y <= 408 world / y <= 948 screen)
  const ruler = new TimelineRuler({
    id: 'w3_ruler',
    chapters: CHAPTERS,
    duration: 12.0,
    width: LAYOUT.width,
    height: LAYOUT.rulerHeight,
    accentColor: PALETTE.accentAmber,
  });
  stage.addHud(ruler);

  const kicker = new TextNode({
    id: 'w3_kicker',
    text: 'FREMION WAVE 3 — HỆ SINH THÁI ĐA MIỀN TRI THỨC'.normalize('NFC'),
    x: 0,
    y: -412,
    fontSize: 16,
    fontWeight: 600,
    letterSpacing: 1.8,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
  });
  stage.add(kicker);

  // -------------------------------------------------------------------------
  // Beat 1 (0.0s -> 3.0s): DataSeries Compounding vs Linear + KaTeX Equation
  // -------------------------------------------------------------------------
  const beat1 = new Group({ id: 'w3_beat_1', opacity: 1, visible: true });
  const title1 = new TextNode({
    id: 'w3_title_1',
    text: '1. Tăng trưởng kép hàm mũ & So sánh tuyến tính'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const finSeries = new DataSeries({
    id: 'w3_fin_compounding',
    mode: 'compounding',
    x: -170,
    y: 15,
    width: 660,
    height: 390,
    data: {
      principal: 1000,
      rate: 0.14,
      years: 20,
      compoundingsPerPeriod: 12,
      showLinearBaseline: true,
    },
    curveColor: PALETTE.accentAmber,
    secondaryColor: PALETTE.accentSlate,
    negativeColor: PALETTE.inkMuted,
    accentColor: PALETTE.accentAmber,
    bearColor: PALETTE.accentSlate,
    xLabel: 'Thời gian t (năm)'.normalize('NFC'),
    yLabel: 'Giá trị A(t)'.normalize('NFC'),
    drawProgress: 0,
  });
  const eqFin = new MathExpr({
    id: 'w3_fin_eq',
    x: 470,
    y: -45,
    fontSize: 34,
    latex: 'A(t) = P\\left(1 + \\frac{r}{n}\\right)^{nt}',
    color: PALETTE.inkPure,
  });
  const note1 = new TextNode({
    id: 'w3_fin_note',
    text: 'Tích lũy kép vượt tuyến tính khi t tăng dài hạn'.normalize('NFC'),
    x: 470,
    y: 78,
    fontSize: 21,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
  });

  beat1.add(title1, finSeries, eqFin, note1);
  stage.add(beat1);

  timeline.to(
    finSeries,
    { drawProgress: 1 },
    { at: 0.15, from: { drawProgress: 0.08 }, duration: 2.2, ease: 'power3.inOut', sfx: { preset: 'whoosh', volume: 0.38 }, advance: false },
  );

  // -------------------------------------------------------------------------
  // Beat 2 (3.0s -> 5.95s): Offline GeoMap2D Eurasia + ArchivalMedia Ken Burns
  // -------------------------------------------------------------------------
  const beat2 = new Group({ id: 'w3_beat_2', opacity: 0, visible: false });
  const title2 = new TextNode({
    id: 'w3_title_2',
    text: '2. Con đường Tơ lụa Á–Âu & Tư liệu lưu trữ ngoại tuyến'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const geoMap = new GeoMap2D({
    id: 'w3_hist_map',
    src: '/assets/maps/world-countries-50m.topojson',
    projection: 'equirectangular',
    bounds: { minLon: -12, maxLon: 145, minLat: 0, maxLat: 62 },
    x: -210,
    y: 15,
    width: 640,
    height: 360,
    highlightRegions: ['ITA', 'SAU', 'IRN', 'CHN'],
    highlightStroke: PALETTE.accentAmber,
    landStroke: PALETTE.inkMuted,
    borderColor: PALETTE.inkMuted,
    routeColor: PALETTE.accentAmber,
    routeProgress: 0,
    routes: [
      {
        id: 'silk_road',
        points: [
          { lon: 12.5, lat: 41.9 },
          { lon: 66.9, lat: 39.7 },
          { lon: 108.9, lat: 34.3 },
        ],
        color: PALETTE.accentAmber,
      },
    ],
    markers: [
      { id: 'rome', lon: 12.5, lat: 41.9, label: 'Rome'.normalize('NFC'), color: PALETTE.accentSlate, radius: 5 },
      { id: 'chang_an', lon: 108.94, lat: 34.34, label: 'Trường An'.normalize('NFC'), color: PALETTE.accentAmber, radius: 5 },
    ],
    renderGate,
  });
  const portrait = new ArchivalMedia({
    id: 'w3_hist_portrait',
    src: '/assets/archival/portrait-scholar-01.png',
    strictOffline: true,
    strictAsset: true,
    grayscale: true,
    vignette: true,
    vignetteStrength: 0.72,
    x: 410,
    y: -15,
    width: 320,
    height: 250,
    kenBurns: true,
    kenBurnsStart: 3.0,
    kenBurnsDuration: 2.9,
    zoomFrom: 1.0,
    zoomTo: 1.12,
    borderColor: PALETTE.inkMuted,
    renderGate,
  });
  if (renderGate && typeof portrait.registerWithRenderGate === 'function') {
    portrait.registerWithRenderGate(renderGate);
  }
  const note2 = new TextNode({
    id: 'w3_hist_note',
    text: 'Tư liệu khắc gỗ ngoại tuyến (Ken Burns)'.normalize('NFC'),
    x: 410,
    y: 160,
    fontSize: 20,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
  });

  beat2.add(title2, geoMap, portrait, note2);
  stage.add(beat2);

  timeline.set(beat1, { opacity: 0, visible: false }, { at: 3.0 });
  timeline.set(beat2, { opacity: 1, visible: true }, { at: 3.0 });
  geoMap.animateRoute(timeline, 'silk_road', {
    at: 3.15,
    duration: 2.2,
    ease: 'power2.inOut',
    sfx: 'whoosh',
    endSfx: 'chime',
    advance: false,
  });

  // -------------------------------------------------------------------------
  // Beat 3 (5.95s -> 9.0s): SystemArchitecture Packet DAG + JetBrains Mono Tape
  // -------------------------------------------------------------------------
  const beat3 = new Group({ id: 'w3_beat_3', opacity: 0, visible: false });
  const title3 = new TextNode({
    id: 'w3_title_3',
    text: '3. Kiến trúc hệ thống luồng gói tin & Băng bộ nhớ'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const sysGraph = new SystemArchitecture({
    id: 'w3_cs_graph',
    mode: 'architecture',
    x: 0,
    y: -115,
    width: 920,
    height: 240,
    nodes: [
      { id: 'client', label: 'Client'.normalize('NFC'), x: -320, y: 0 },
      { id: 'gateway', label: 'Gateway'.normalize('NFC'), x: 0, y: -55 },
      { id: 'worker', label: 'Renderer'.normalize('NFC'), x: 320, y: 0 },
    ],
    edges: [
      { id: 'e1', from: 'client', to: 'gateway', curvature: -30, color: PALETTE.accentSlate },
      { id: 'e2', from: 'gateway', to: 'worker', curvature: 30, color: PALETTE.accentAmber },
    ],
    packets: [
      { id: 'p1', edgeId: 'e1', tStart: 6.0, duration: 1.4, color: PALETTE.accentSlate },
      { id: 'p2', edgeId: 'e2', tStart: 7.1, duration: 1.4, color: PALETTE.accentAmber },
    ],
    drawProgress: 0,
    activeColor: PALETTE.accentAmber,
  });
  const sysTape = new SystemArchitecture({
    id: 'w3_cs_tape',
    mode: 'tape',
    x: 0,
    y: 175,
    width: 720,
    height: 150,
    cells: ['F', 'R', 'E', 'M', 'I', 'O', 'N'],
    headIndex: 0,
    headState: 'q1',
    headColor: PALETTE.accentAmber,
    activeColor: PALETTE.accentAmber,
  });

  beat3.add(title3, sysGraph, sysTape);
  stage.add(beat3);

  timeline.set(beat2, { opacity: 0, visible: false }, { at: 5.95 });
  timeline.set(beat3, { opacity: 1, visible: true }, { at: 5.95 });
  timeline.to(
    sysGraph,
    { drawProgress: 1 },
    { at: 6.05, from: { drawProgress: 0.15 }, duration: 1.0, ease: 'power2.out', sfx: { preset: 'tick', volume: 0.36 }, advance: false },
  );
  timeline.to(
    sysTape,
    { headIndex: 6 },
    { at: 6.15, from: { headIndex: 0 }, duration: 2.3, ease: 'power2.inOut', sfx: { preset: 'chime', volume: 0.36 }, advance: false },
  );

  // -------------------------------------------------------------------------
  // Beat 4 (9.0s -> 12.0s): StickCharacterRig 2D Parabolic Jump + FollowThrough
  // -------------------------------------------------------------------------
  const beat4 = new Group({ id: 'w3_beat_4', opacity: 0, visible: false });
  const title4 = new TextNode({
    id: 'w3_title_4',
    text: '4. Diễn hoạt nhân vật 2D FK/IK & Đàn hồi vật lý'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const rig = new StickCharacterRig({
    id: 'w3_story_rig',
    x: -360,
    y: 75,
    height: 220,
    stroke: PALETTE.inkPure,
    accentColor: PALETTE.accentAmber,
    showAccentBand: true,
    pose: 'idle',
  });
  const scarf = new VectorPath({
    id: 'w3_story_scarf',
    x: -360,
    y: -15,
    segments: [[{ x: 0, y: 0 }, { x: -26, y: 8 }, { x: -48, y: 22 }, { x: -74, y: 16 }]],
    stroke: PALETTE.accentAmber,
    strokeWidth: 4,
    fillOpacity: 0,
    meta: { allowOverlap: true },
  });

  const eqStory = new MathExpr({
    id: 'w3_story_eq',
    x: 380,
    y: -35,
    fontSize: 44,
    latex: '\\vec{p} = m\\vec{v}',
    color: PALETTE.accentSlate,
  });
  const note4 = new TextNode({
    id: 'w3_story_note',
    text: 'Động học ngược hai khớp, quỹ đạo parabol & hitStop'.normalize('NFC'),
    x: 380,
    y: 78,
    fontSize: 21,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
  });

  beat4.add(title4, scarf, rig, eqStory, note4);
  stage.add(beat4);

  timeline.set(beat3, { opacity: 0, visible: false }, { at: 9.0 });
  timeline.set(beat4, { opacity: 1, visible: true }, { at: 9.0 });

  rig.jumpTo(
    timeline,
    { x: -20, y: 75 },
    {
      at: 9.25,
      duration: 1.25,
      arcHeight: 135,
      hitStopFrames: 2,
      sfx: { preset: 'whoosh', volume: 0.42 },
      advance: false,
    },
  );
  followThrough(scarf, rig, {
    timeline,
    at: 9.25,
    duration: 2.2,
    lagFrames: 4,
    offsetX: -12,
    offsetY: -88,
    sway: 0.012,
  });

  // Motion-coupled bundled SFX accents
  timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.44 }, 0.05);
  timeline.sfx({ sampleId: SFX_CHIME_PATH, volume: 0.44 }, 2.35);
  timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.40 }, 3.05);
  timeline.sfx({ sampleId: SFX_TICK_PATH, volume: 0.40, pitch: 1.05 }, 5.95);
  timeline.sfx({ sampleId: SFX_CHIME_PATH, volume: 0.44 }, 8.45);
  timeline.sfx({ sampleId: SFX_IMPACT_PATH, volume: 0.48 }, 10.75);

  // Deterministic VoiceoverAdapter hooks (MockSilentVoiceAdapter)
  const voAdapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
  for (const item of NARRATIONS) {
    await scheduleVoiceBeat(timeline, voAdapter, item.start, item.text);
  }

  // Subtle ducked ambient pad
  const bgmTrack = {
    time: 0,
    audioPath: BGM_AMBIENT_PATH,
    volume: 0.14,
    duckTo: 0.28,
    loop: true,
    end: null,
    fadeIn: 0.5,
    fadeOut: 0.8,
  };
  if (audio && typeof audio.addBgm === 'function') {
    audio.addBgm(bgmTrack);
  } else {
    timeline.addBgm(bgmTrack);
  }
}

export default { id, width, height, fps, durationInFrames, setup };
