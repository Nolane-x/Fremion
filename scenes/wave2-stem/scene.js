import {
  PALETTE,
  LAYOUT,
  Group,
  TextNode,
  MathExpr,
  TimelineRuler,
  Molecule2D,
  createReactionCoordinatePlot,
  VectorField2D,
  WaveOptics,
  Iso3D,
  MockSilentVoiceAdapter,
} from '../../src/index.js';

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const BGM_AMBIENT_PATH = '../../assets/sfx/ambient_pad.mp3';
const SFX_CHIME_PATH = '../../assets/sfx/chime_harmonic.wav';
const SFX_IMPACT_PATH = '../../assets/sfx/impact_heavy.wav';
const SFX_WHOOSH_PATH = '../../assets/sfx/whoosh_air.mp3';
const SFX_TICK_PATH = '../../assets/sfx/clock_tick.wav';

const CHAPTERS = [
  { id: 'ch_01', title: 'CƠ CHẾ SN2'.normalize('NFC'), startSec: 0.0 },
  { id: 'ch_02', title: 'TRƯỜNG VÉCTƠ'.normalize('NFC'), startSec: 3.0 },
  { id: 'ch_03', title: 'GIAO THOA SÓNG'.normalize('NFC'), startSec: 6.0 },
  { id: 'ch_04', title: 'THIẾT DIỆN NÓN'.normalize('NFC'), startSec: 9.0 },
];

const NARRATIONS = [
  { start: 0.25, text: 'Tác nhân nucleophin tấn công ngược phía qua hàng rào năng lượng hoạt hóa.'.normalize('NFC') },
  { start: 3.25, text: 'Trường véctơ xoáy xác định quỹ đạo đường sức RK4 theo khung hình.'.normalize('NFC') },
  { start: 6.25, text: 'Hai khe Young kết hợp nhiễu xạ đơn khe và đồng hồ véc-tơ pha.'.normalize('NFC') },
  { start: 9.25, text: 'Mặt phẳng cắt nón đôi và véc-tơ mô-men lực trong không gian ba chiều.'.normalize('NFC') },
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

export const id = 'wave2-stem-flagship';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 720;

export async function setup({ stage, timeline, audio }) {
  // Persistent HUD ruler (occupies bottom y: 948..1080 in screen space -> world y <= 408 safe zone)
  const ruler = new TimelineRuler({
    id: 'w2_ruler',
    chapters: CHAPTERS,
    duration: 12.0,
    width: LAYOUT.width,
    height: LAYOUT.rulerHeight,
    accentColor: PALETTE.accentAmber,
  });
  stage.addHud(ruler);

  // Global understated editorial kicker (strictly >= 80px from top)
  const kicker = new TextNode({
    id: 'w2_kicker',
    text: 'FREMION WAVE 2 — KHOA HỌC & TOÁN HỌC TRỰC QUAN'.normalize('NFC'),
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
  // Beat 1 (0.0s -> 3.0s): Molecule2D SN2 Mechanism + Reaction Coordinate Plot
  // -------------------------------------------------------------------------
  const beat1 = new Group({ id: 'w2_beat_1', opacity: 1, visible: true });
  const title1 = new TextNode({
    id: 'w2_title_1',
    text: '1. Cơ chế thế lưỡng phân tử SN2 & Hàng rào năng lượng'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const molSn2 = new Molecule2D({
    id: 'w2_sn2_mol',
    x: -360,
    y: -30,
    atoms: [
      { id: 'Nu', element: 'O', x: -125, y: 18, charge: -1, lonePairs: 2 },
      { id: 'C1', element: 'C', x: 0, y: 0 },
      { id: 'H1', element: 'H', x: -16, y: -76 },
      { id: 'H2', element: 'H', x: 30, y: 74 },
      { id: 'Br', element: 'Br', x: 122, y: 0, lonePairs: 3 },
    ],
    orbitals: [
      { atomId: 'C1', type: 'sp3', angle: 0, size: 42, phaseColor: PALETTE.accentSlate, opacity: 0.45 },
    ],
    bonds: [
      { from: 'C1', to: 'H1', type: 'wedge' },
      { from: 'C1', to: 'H2', type: 'dash' },
      { from: 'C1', to: 'Br', type: 'single' },
    ],
    electronArrows: [
      { from: { atomId: 'Nu' }, to: { atomId: 'C1' }, electrons: 2, curvature: 30, color: PALETTE.accentAmber },
      { from: { atomId: 'C1', offsetX: 38, offsetY: 0 }, to: { atomId: 'Br' }, electrons: 2, curvature: -24, color: PALETTE.accentSlate },
    ],
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
    chargeColor: PALETTE.accentAmber,
    arrowColor: PALETTE.accentAmber,
    drawProgress: 0,
    electronProgress: 0,
  });

  const rxnPlot = createReactionCoordinatePlot({
    id: 'w2_rxn_plot',
    x: 340,
    y: -30,
    width: 480,
    height: 270,
    reactantEnergy: 0.35,
    activationEnergy: 1.0,
    productEnergy: 0.18,
    curveColor: PALETTE.accentSlate,
    barrierColor: PALETTE.accentAmber,
    markerColor: PALETTE.accentAmber,
    xLabel: 'Tiến trình phản ứng'.normalize('NFC'),
    yLabel: 'Năng lượng E'.normalize('NFC'),
    reactantLabel: 'Chất đầu'.normalize('NFC'),
    productLabel: 'Sản phẩm'.normalize('NFC'),
    transitionLabel: '‡'.normalize('NFC'),
    reactionProgress: 0,
  });

  const eqSn2 = new MathExpr({
    id: 'w2_eq_sn2',
    x: 0,
    y: 245,
    fontSize: 32,
    latex: '\\mathrm{HO}^- + \\mathrm{R{-}Br} \\longrightarrow [\\mathrm{HO{\\cdots}R{\\cdots}Br}]^{\\ddagger} \\longrightarrow \\mathrm{R{-}OH} + \\mathrm{Br}^-',
    color: PALETTE.inkPure,
  });

  beat1.add(title1, molSn2, rxnPlot.group, eqSn2);
  stage.add(beat1);

  molSn2.animateMechanism(timeline, {
    start: 0.15,
    bondDuration: 0.75,
    arrowDuration: 1.0,
    arrowDelay: 0.25,
    bondSfx: { preset: 'tick', volume: 0.35 },
    arrowSfx: { preset: 'whoosh', volume: 0.42 },
    completeSfx: { preset: 'chime', volume: 0.40 },
    advance: false,
  });
  timeline.to(rxnPlot.curve, { drawProgress: 1 }, { at: 0.2, from: { drawProgress: 0.15 }, duration: 1.4, ease: 'power2.inOut', advance: false });
  timeline.action((t) => {
    const prog = Math.max(0, Math.min(1, (t - 0.5) / 2.0));
    const pt = rxnPlot.evaluateProgress(prog);
    rxnPlot.marker.x = pt.px;
    rxnPlot.marker.y = pt.py;
  }, { at: 0, duration: 3.0, advance: false });

  // -------------------------------------------------------------------------
  // Beat 2 (3.0s -> 5.95s): VectorField2D Curl Backdrop + RK4 Streamlines
  // -------------------------------------------------------------------------
  const beat2 = new Group({ id: 'w2_beat_2', opacity: 0, visible: false });
  const title2 = new TextNode({
    id: 'w2_title_2',
    text: '2. Trường véctơ biến thiên & Đường sức RK4 xác định'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const vfield = new VectorField2D({
    id: 'w2_vfield',
    x: -180,
    y: 10,
    width: 640,
    height: 410,
    xRange: [-3.2, 3.2],
    yRange: [-2.1, 2.1],
    fn: (vx, vy, t) => ({
      vx: -vy + 0.25 * Math.cos(t * 2.2) * vx,
      vy: vx - 0.25 * Math.sin(t * 2.2) * vy,
    }),
    gridCols: 15,
    gridRows: 10,
    showBackdrop: true,
    backdropMode: 'curl',
    streamlines: {
      seeds: [[-2.0, 0.25], [2.0, -0.25], [0.25, 1.45], [-0.25, -1.45]],
      steps: 46,
      dt: 0.06,
      strokeWidth: 2.2,
    },
    drawProgress: 0,
    streamProgress: 0,
    arrowColor: PALETTE.inkPure,
    streamColor: PALETTE.accentSlate,
    accentColor: PALETTE.accentAmber,
  });
  const eqCurl = new MathExpr({
    id: 'w2_eq_curl',
    x: 470,
    y: -45,
    fontSize: 32,
    latex: '\\nabla \\times \\vec{F} = \\left(\\frac{\\partial F_y}{\\partial x} - \\frac{\\partial F_x}{\\partial y}\\right)\\hat{k}',
    color: PALETTE.inkPure,
  });
  const note2 = new TextNode({
    id: 'w2_vf_note',
    text: 'Độ xoáy (curl) & tích phân RK4 bất biến mọi frame'.normalize('NFC'),
    x: 470,
    y: 78,
    fontSize: 21,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
  });

  beat2.add(title2, vfield, eqCurl, note2);
  stage.add(beat2);

  timeline.set(beat1, { opacity: 0, visible: false }, { at: 3.0 });
  timeline.set(beat2, { opacity: 1, visible: true }, { at: 3.0 });
  timeline.to(vfield, { drawProgress: 1 }, { at: 3.05, from: { drawProgress: 0.1 }, duration: 0.9, ease: 'power2.out', sfx: { preset: 'whoosh', volume: 0.40 }, advance: false });
  timeline.to(vfield, { streamProgress: 1 }, { at: 3.55, from: { streamProgress: 0 }, duration: 1.8, ease: 'power2.inOut', sfx: { preset: 'tick', volume: 0.34 }, advance: false });

  // -------------------------------------------------------------------------
  // Beat 3 (5.95s -> 9.0s): WaveOptics Double-Slit Interference & Phasors
  // -------------------------------------------------------------------------
  const beat3 = new Group({ id: 'w2_beat_3', opacity: 0, visible: false });
  const title3 = new TextNode({
    id: 'w2_title_3',
    text: '3. Giao thoa hai khe Young & Giản đồ véc-tơ pha'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const waveOptics = new WaveOptics({
    id: 'w2_optics',
    x: 0,
    y: -35,
    width: 960,
    height: 380,
    slitCount: 2,
    wavelength: 1.0,
    slitWidth: 0.45,
    slitSeparation: 2.2,
    screenDistance: 10,
    yRange: [-10, 10],
    frequency: 2.0,
    showWavefronts: true,
    showIntensityPlot: true,
    showDiffractionEnvelope: true,
    showPhasorClock: true,
    waveColor: PALETTE.inkMuted,
    intensityColor: PALETTE.accentSlate,
    envelopeColor: PALETTE.accentSlate,
    diffractionEnvelopeColor: PALETTE.inkDim,
    phasorPrimaryColor: PALETTE.inkPure,
    phasorSecondaryColor: PALETTE.accentSlate,
    phasorResultColor: PALETTE.accentAmber,
  });
  const eqOptics = new MathExpr({
    id: 'w2_eq_optics',
    x: 0,
    y: 250,
    fontSize: 34,
    latex: 'I(\\theta) = I_0 \\cos^2(\\alpha)\\,\\mathrm{sinc}^2(\\beta)',
    color: PALETTE.inkPure,
  });

  beat3.add(title3, waveOptics, eqOptics);
  stage.add(beat3);

  timeline.set(beat2, { opacity: 0, visible: false }, { at: 5.95 });
  timeline.set(beat3, { opacity: 1, visible: true }, { at: 5.95 });
  waveOptics.animateScreenScan(timeline, -4.5, 4.5, {
    start: 6.15,
    duration: 2.3,
    ease: 'power3.inOut',
    sfx: { preset: 'whoosh', volume: 0.36 },
    peakSfx: { preset: 'chime', volume: 0.42 },
    advance: false,
  });

  // -------------------------------------------------------------------------
  // Beat 4 (9.0s -> 12.0s): Iso3D Conic Section + 2.5D Torque Vector Triad
  // -------------------------------------------------------------------------
  const beat4 = new Group({ id: 'w2_beat_4', opacity: 0, visible: false });
  const title4 = new TextNode({
    id: 'w2_title_4',
    text: '4. Thiết diện nón 3D & Véc-tơ mô-men lực τ = r × F'.normalize('NFC'),
    x: 0,
    y: -362,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const isoConic = new Iso3D({
    id: 'w2_iso_conic',
    x: -310,
    y: 25,
    shape: 'double-cone',
    conicPreset: 'ellipse',
    width: 210,
    height: 300,
    depth: 210,
    showSlice: true,
    showSlicePlane: true,
    stroke: PALETTE.inkPure,
    sliceColor: PALETTE.accentSlate,
    sliceCurveColor: PALETTE.accentAmber,
    torqueSpec: {
      r: [75, 0, 0],
      F: [0, 0, 85],
      L: [0, 105, 0],
      rColor: PALETTE.inkPure,
      fColor: PALETTE.accentSlate,
      lColor: PALETTE.accentSlate,
      torqueColor: PALETTE.accentAmber,
      rLabel: 'r',
      fLabel: 'F',
      torqueLabel: 'τ',
      lLabel: 'L',
      showSpinArc: true,
    },
  });
  const eqTorque = new MathExpr({
    id: 'w2_eq_torque',
    x: 340,
    y: -45,
    fontSize: 38,
    latex: '\\vec{\\tau} = \\vec{r} \\times \\vec{F} = \\frac{d\\vec{L}}{dt}',
    color: PALETTE.accentAmber,
  });
  const note4 = new TextNode({
    id: 'w2_iso_note',
    text: 'Hình học nón & mô-men 2.5D thuần Canvas2D không WebGL'.normalize('NFC'),
    x: 340,
    y: 78,
    fontSize: 21,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  beat4.add(title4, isoConic, eqTorque, note4);
  stage.add(beat4);

  timeline.set(beat3, { opacity: 0, visible: false }, { at: 9.0 });
  timeline.set(beat4, { opacity: 1, visible: true }, { at: 9.0 });
  timeline.to(
    isoConic,
    { yaw: 1.05, pitch: 0.48 },
    { at: 9.1, from: { yaw: 0.35, pitch: 0.35 }, duration: 2.4, ease: 'power2.inOut', sfx: { preset: 'whoosh', volume: 0.40 }, advance: false },
  );

  // Motion-coupled bundled SFX accents
  timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.45 }, 0.05);
  timeline.sfx({ sampleId: SFX_CHIME_PATH, volume: 0.45 }, 1.90);
  timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.42 }, 3.00);
  timeline.sfx({ sampleId: SFX_TICK_PATH, volume: 0.40, pitch: 1.04 }, 5.95);
  timeline.sfx({ sampleId: SFX_CHIME_PATH, volume: 0.45 }, 8.45);
  timeline.sfx({ sampleId: SFX_IMPACT_PATH, volume: 0.48 }, 11.40);

  // Deterministic VoiceoverAdapter hooks (MockSilentVoiceAdapter)
  const voAdapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
  for (const item of NARRATIONS) {
    await scheduleVoiceBeat(timeline, voAdapter, item.start, item.text);
  }

  // Subtle ducked obsidian ambient bed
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
