import {
  PALETTE,
  Group,
  TextNode,
  MathExpr,
  Axes,
  VectorPath,
  Iso3D,
  HighlightBox,
  Underbrace,
  CrossOut,
  Table,
  TimelineRuler,
  Particles,
  squashStretch,
  arcMove,
  hitStop,
  MockSilentVoiceAdapter,
} from '../../src/index.js';

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const BGM_AMBIENT_PATH = '../../assets/sfx/ambient_pad.mp3';
const SFX_CHIME_PATH = '../../assets/sfx/chime_harmonic.wav';
const SFX_IMPACT_PATH = '../../assets/sfx/impact_heavy.wav';
const SFX_WHOOSH_PATH = '../../assets/sfx/whoosh_air.mp3';
const SFX_TICK_PATH = '../../assets/sfx/clock_tick.wav';

const BRIEF = {
  id: 'wave1-derivative-geometry-vi',
  title: "Đạo Hàm Qua Hình Học — Vì Sao (x³)' = 3x²".normalize('NFC'),
  language: 'vi',
  fps: 60,
  width: 1920,
  height: 1080,
  durationSec: 14.0,
  chapters: [
    { id: 'ch_01', title: 'NGHỊCH LÝ 0/0'.normalize('NFC'), startSec: 0.0 },
    { id: 'ch_02', title: 'KHỐI LẬP PHƯƠNG x³'.normalize('NFC'), startSec: 4.5 },
    { id: 'ch_03', title: 'ĐỘ DỐC TIẾP TUYẾN 3x²'.normalize('NFC'), startSec: 9.5 },
  ],
  beats: [
    {
      id: 'beat_01',
      chapter: 'ch_01',
      start: 0.0,
      end: 2.3,
      narration: 'Thay Δx bằng không trực tiếp: phân số đạo hàm sụp đổ thành không chia không.'.normalize('NFC'),
    },
    {
      id: 'beat_02',
      chapter: 'ch_01',
      start: 2.3,
      end: 4.5,
      narration: 'Đừng chia vội — hãy nhìn phần thể tích tăng thêm của khối lập phương.'.normalize('NFC'),
    },
    {
      id: 'beat_03',
      chapter: 'ch_02',
      start: 4.5,
      end: 7.0,
      narration: 'Khi cạnh x tăng thêm dx, khối lập phương mở rộng thêm ba tấm phẳng x² nhân dx.'.normalize('NFC'),
    },
    {
      id: 'beat_04',
      chapter: 'ch_02',
      start: 7.0,
      end: 9.5,
      narration: 'Khi dx tiến về không, các phần tử bậc hai và bậc ba triệt tiêu hoàn toàn.'.normalize('NFC'),
    },
    {
      id: 'beat_05',
      chapter: 'ch_03',
      start: 9.5,
      end: 11.8,
      narration: 'Chia cho dx, độ dốc tiếp tuyến của đồ thị x³ tại mọi điểm x chính là 3x².'.normalize('NFC'),
    },
    {
      id: 'beat_06',
      chapter: 'ch_03',
      start: 11.8,
      end: 14.0,
      narration: 'Đạo hàm là hình chiếu phẳng của phần thể tích tăng thêm.'.normalize('NFC'),
    },
  ],
};

async function scheduleVoiceBeat(timeline, voAdapter, timeSec, text) {
  const cleanText = String(text).normalize('NFC');
  let adapterResult;
  if (!IS_NODE) {
    adapterResult = await voAdapter.synthesize({ text: cleanText, language: 'vi', speed: 1.0 });
  } else {
    const words = cleanText.trim().split(/\s+/).filter(Boolean);
    const stepSec = 60 / (voAdapter.wordsPerMinuteVi || 185);
    const durationSec = Math.max(0.25, Number((words.length * stepSec).toFixed(4)));
    adapterResult = {
      audioPath: SFX_TICK_PATH,
      durationSec,
      sampleRate: 48000,
      pcm: { left: new Float32Array(1), right: new Float32Array(1), sampleRate: 48000 },
      wordTimings: words.map((word, idx) => ({
        word,
        start: Number((idx * stepSec).toFixed(4)),
        end: Number(((idx + 1) * stepSec).toFixed(4)),
      })),
    };
  }
  timeline.addVoice({
    time: timeSec,
    adapterResult,
    durationSec: adapterResult.durationSec,
    volume: 0.92,
    text: cleanText,
  });
}

export default {
  id: BRIEF.id,
  width: 1920,
  height: 1080,
  fps: 60,
  durationInFrames: 840,
  defaultProps: {},

  async setup(ctx) {
    const { stage, camera, timeline, audio, renderGate } = ctx;
    timeline.loadBeats(BRIEF);

    // -----------------------------------------------------------------------
    // 0. Persistent Obsidian Backdrop & HUD TimelineRuler
    // -----------------------------------------------------------------------
    const bgDust = new Particles({
      id: 'bg_dust',
      mode: 'dust',
      count: 42,
      seed: 1337,
      width: 1920,
      height: 1080,
      margin: 16,
      color: PALETTE.inkMuted,
      minRadius: 0.8,
      maxRadius: 1.8,
      speed: 14,
      opacity: 0.22,
    });
    stage.add(bgDust);

    const hudRuler = new TimelineRuler({
      id: 'hud_ruler',
      timeline,
      durationSec: BRIEF.durationSec,
      chapters: BRIEF.chapters,
      accentColor: PALETTE.accentAmber,
      ruleColor: PALETTE.inkFaint,
      tickColor: PALETTE.inkDim,
      labelColor: PALETTE.inkPure,
      mutedColor: PALETTE.inkMuted,
    });
    stage.addHud(hudRuler);

    // -----------------------------------------------------------------------
    // ACT I (0.0s - 4.5s): 0/0 Paradox & Algebraic Pivot
    // Active chromatic accents: Beat 1 {#EAB308 ruler, #F87171 cross}; Beat 2 {#EAB308}
    // -----------------------------------------------------------------------
    const act1Group = new Group({ id: 'act1_paradox' });
    stage.add(act1Group);

    const txtKickerCh1 = new TextNode({
      id: 'txt_kicker_ch1',
      text: 'CHƯƠNG 1  ·  NGHỊCH LÝ 0/0  ·  THE 0/0 PARADOX'.normalize('NFC'),
      x: 0,
      y: -360,
      fontSize: 18,
      fontWeight: 600,
      tracking: 0.16,
      uppercase: true,
      color: PALETTE.inkMuted,
      opacity: 1,
      renderGate,
    });

    const txtHookVi = new TextNode({
      id: 'txt_hook_vi',
      text: 'Vì sao đạo hàm của x³ lại bằng 3x²?'.normalize('NFC'),
      x: 0,
      y: -290,
      fontSize: 38,
      fontWeight: 700,
      color: PALETTE.inkPure,
      revealMode: 'wipe',
      revealProgress: 0,
      opacity: 0,
      renderGate,
    });

    const eqParadox = new MathExpr({
      id: 'eq_paradox',
      latex: "f'(x) = \\lim_{\\Delta x \\to 0} \\frac{(x + \\Delta x)^3 - x^3}{\\Delta x} = \\htmlData{part=zero_div}{\\frac{0}{0}}",
      x: 0,
      y: -40,
      fontSize: 44,
      color: PALETTE.inkPure,
      revealProgress: 0,
      opacity: 0,
      renderGate,
    });

    const crossParadox = new CrossOut({
      id: 'cross_paradox',
      target: eqParadox,
      partId: 'zero_div',
      padding: 12,
      color: PALETTE.accentCoral,
      strokeWidth: 3.5,
      drawProgress: 0.15,
      opacity: 0,
      meta: { allowOverlap: true },
    });

    const txtBeat1Sub = new TextNode({
      id: 'txt_beat1_sub',
      text: 'Thay Δx = 0 trực tiếp: tử số và mẫu số đều sụp đổ về 0/0.'.normalize('NFC'),
      x: 0,
      y: 140,
      fontSize: 24,
      fontWeight: 400,
      color: PALETTE.ink,
      opacity: 0,
      renderGate,
    });

    const eqDv = new MathExpr({
      id: 'eq_dv',
      latex: '\\htmlData{part=dv}{\\Delta V} = (x + dx)^3 - x^3',
      x: 0,
      y: -30,
      fontSize: 48,
      color: PALETTE.inkPure,
      revealProgress: 0,
      opacity: 0,
      renderGate,
    });

    const hlDv = new HighlightBox({
      id: 'hl_dv',
      target: eqDv,
      partId: 'dv',
      padding: 10,
      color: PALETTE.accentAmber,
      glowColor: PALETTE.accentAmber,
      fill: PALETTE.accentAmberGlow,
      fillOpacity: 0.16,
      drawProgress: 0.15,
      opacity: 0,
      meta: { allowOverlap: true },
    });

    const txtBeat2Sub = new TextNode({
      id: 'txt_beat2_sub',
      text: 'Thay vì rút gọn mù quáng, hãy xem x³ như một khối lập phương cạnh x.'.normalize('NFC'),
      x: 0,
      y: 130,
      fontSize: 24,
      fontWeight: 400,
      color: PALETTE.ink,
      opacity: 0,
      renderGate,
    });

    act1Group.add(
      txtKickerCh1,
      txtHookVi,
      eqParadox,
      crossParadox,
      txtBeat1Sub,
      eqDv,
      hlDv,
      txtBeat2Sub,
    );

    // -----------------------------------------------------------------------
    // ACT II (4.5s - 9.5s): 3D Cube Slice & Order-of-Magnitude Sieve
    // Active chromatic accents: {#EAB308, #60A5FA}
    // -----------------------------------------------------------------------
    const act2Group = new Group({ id: 'act2_cube_proof' });
    stage.add(act2Group);

    const txtKickerCh2 = new TextNode({
      id: 'txt_kicker_ch2',
      text: 'CHƯƠNG 2  ·  KHỐI LẬP PHƯƠNG (x + dx)³  ·  3D VOLUME PROOF'.normalize('NFC'),
      x: 0,
      y: -390,
      fontSize: 18,
      fontWeight: 600,
      tracking: 0.16,
      uppercase: true,
      color: PALETTE.inkMuted,
      opacity: 0,
      renderGate,
    });

    const isoCube = new Iso3D({
      id: 'iso_cube',
      shape: 'cube',
      size: 220,
      x: -430,
      y: -20,
      yaw: 0.65,
      pitch: 0.52,
      stroke: PALETTE.inkPure,
      rimColor: PALETTE.inkMuted,
      strokeWidth: 2,
      showSlice: true,
      sliceColor: PALETTE.accentSlate,
      sliceFill: 'rgba(96, 165, 250, 0.24)',
      sliceWidth: 2.4,
      sliceY: 108,
      opacity: 0,
    });

    const txtCubeLabel = new TextNode({
      id: 'txt_cube_label',
      text: '3 mặt tăng thêm: 3 × (x² · dx)'.normalize('NFC'),
      x: -430,
      y: 210,
      fontSize: 22,
      fontWeight: 500,
      color: PALETTE.accentSlate,
      opacity: 0,
      renderGate,
    });

    const eqExpand = new MathExpr({
      id: 'eq_expand',
      latex: '(x + dx)^3 - x^3 = \\htmlData{part=main_term}{3x^2\\,dx} + \\htmlData{part=tail}{3x\\,dx^2 + dx^3}',
      x: 270,
      y: -155,
      fontSize: 32,
      color: PALETTE.inkPure,
      revealProgress: 0,
      opacity: 0,
      renderGate,
    });

    const hlMainTerm = new HighlightBox({
      id: 'hl_main_term',
      target: eqExpand,
      partId: 'main_term',
      padding: 8,
      color: PALETTE.accentAmber,
      glowColor: PALETTE.accentAmber,
      fill: PALETTE.accentAmberGlow,
      fillOpacity: 0.16,
      drawProgress: 0.15,
      opacity: 0,
      meta: { allowOverlap: true },
    });

    const ubMainTerm = new Underbrace({
      id: 'ub_main_term',
      target: eqExpand,
      partId: 'main_term',
      direction: 'down',
      label: '3 tấm phẳng x² · dx'.normalize('NFC'),
      fontSize: 18,
      braceHeight: 12,
      gap: 12,
      color: PALETTE.inkMuted,
      labelColor: PALETTE.inkPure,
      drawProgress: 0.15,
      opacity: 0,
    });

    const tblOrders = new Table({
      id: 'tbl_orders',
      x: 270,
      y: 125,
      headers: ['THÀNH PHẦN'.normalize('NFC'), 'BẬC'.normalize('NFC'), 'KHI dx → 0'.normalize('NFC')],
      rows: [
        ['3x² · dx'.normalize('NFC'), 'O(dx)', 'Giữ lại → 3x²'.normalize('NFC')],
        ['3x · dx²'.normalize('NFC'), 'O(dx²)', 'Triệt tiêu → 0'.normalize('NFC')],
        ['dx³'.normalize('NFC'), 'O(dx³)', 'Triệt tiêu → 0'.normalize('NFC')],
      ],
      colWidths: [190, 120, 230],
      headerHeight: 44,
      rowHeight: 42,
      fontSize: 20,
      headerFontSize: 16,
      color: PALETTE.ink,
      headerColor: PALETTE.inkPure,
      ruleColor: PALETTE.inkFaint,
      headerRuleColor: PALETTE.inkMuted,
      highlightCells: {
        '0,0': { color: PALETTE.accentAmber, fill: 'rgba(234, 179, 8, 0.14)' },
      },
      revealProgress: 0,
      opacity: 0,
    });

    act2Group.add(
      txtKickerCh2,
      isoCube,
      txtCubeLabel,
      eqExpand,
      hlMainTerm,
      ubMainTerm,
      tblOrders,
    );

    // -----------------------------------------------------------------------
    // ACT III (9.5s - 14.0s): Tangent Slope 3x² & QED Proof
    // Active chromatic accents: {#EAB308, #60A5FA}
    // -----------------------------------------------------------------------
    const act3Group = new Group({ id: 'act3_tangent_qed' });
    stage.add(act3Group);

    const txtKickerCh3 = new TextNode({
      id: 'txt_kicker_ch3',
      text: 'CHƯƠNG 3  ·  ĐỘ DỐC TIẾP TUYẾN 3x²  ·  TANGENT SLOPE'.normalize('NFC'),
      x: 0,
      y: -390,
      fontSize: 18,
      fontWeight: 600,
      tracking: 0.16,
      uppercase: true,
      color: PALETTE.inkMuted,
      opacity: 0,
      renderGate,
    });

    const axesCubic = new Axes({
      id: 'axes_cubic',
      x: -330,
      y: 0,
      width: 560,
      height: 420,
      xRange: [-0.2, 2.2, 0.5],
      yRange: [-0.5, 8.5, 2],
      xLabel: 'x',
      yLabel: 'y = x³'.normalize('NFC'),
      showGrid: true,
      axisColor: PALETTE.inkMuted,
      tickColor: PALETTE.inkDim,
      labelColor: PALETTE.ink,
      gridColor: PALETTE.inkFaint,
      opacity: 0,
    });

    const curveX3 = axesCubic.plot((x) => x * x * x, {
      xRange: [0, 2.02],
      stroke: PALETTE.accentSlate,
      strokeWidth: 3,
      drawProgress: 0.1,
      opacity: 0,
    });

    const tangentX3 = axesCubic.tangentLine((x) => x * x * x, 1.3, {
      stroke: PALETTE.accentAmber,
      strokeWidth: 2.5,
      pixelLength: 180,
      drawProgress: 0.1,
      opacity: 0,
    });

    const areaX3 = axesCubic.areaUnderCurve((x) => x * x * x, 0, 1.5, {
      fill: PALETTE.accentSlate,
      fillOpacity: 0.28,
      opacity: 0,
    });

    const eqFinal = new MathExpr({
      id: 'eq_final',
      latex: '\\frac{d}{dx}(x^3) = \\htmlData{part=result}{3x^2}',
      x: 340,
      y: -100,
      fontSize: 52,
      color: PALETTE.inkPure,
      revealProgress: 0,
      opacity: 0,
      renderGate,
    });

    const hlFinal = new HighlightBox({
      id: 'hl_final',
      target: eqFinal,
      partId: 'result',
      padding: 12,
      color: PALETTE.accentAmber,
      glowColor: PALETTE.accentAmber,
      fill: PALETTE.accentAmberGlow,
      fillOpacity: 0.16,
      drawProgress: 0.15,
      opacity: 0,
      meta: { allowOverlap: true },
    });

    const txtSlopeBadge = new TextNode({
      id: 'txt_slope_badge',
      text: "TANGENT SLOPE  ·  (x³)' = 3x²",
      x: 340,
      y: 15,
      fontSize: 17,
      fontWeight: 600,
      tracking: 0.15,
      uppercase: true,
      color: PALETTE.accentSlate,
      opacity: 0,
      renderGate,
    });

    const txtBeat6Takeaway = new TextNode({
      id: 'txt_beat6_takeaway',
      text: 'Đạo hàm là hình chiếu phẳng của thể tích tăng thêm.'.normalize('NFC'),
      x: 340,
      y: 115,
      fontSize: 24,
      fontWeight: 500,
      color: PALETTE.ink,
      opacity: 0,
      renderGate,
    });

    const tangentWorldPt = axesCubic.c2pWorld(1.3, 1.3 * 1.3 * 1.3);
    const dotTangent = VectorPath.circle(0, 0, 7, {
      id: 'dot_tangent',
      x: 120,
      y: -120,
      fill: PALETTE.accentAmber,
      stroke: PALETTE.inkPure,
      strokeWidth: 1.5,
      opacity: 0,
      meta: { allowOverlap: true },
    });

    const sparksQed = new Particles({
      id: 'sparks_qed',
      mode: 'sparks',
      count: 28,
      seed: 2026,
      x: 340,
      y: -100,
      width: 320,
      height: 220,
      margin: 10,
      color: PALETTE.accentAmber,
      minRadius: 1.2,
      maxRadius: 2.8,
      speed: 210,
      burstAt: 12.45,
      duration: 1.25,
      opacity: 0,
      meta: { allowOverlap: true, isBackdrop: false },
    });

    act3Group.add(
      txtKickerCh3,
      axesCubic,
      eqFinal,
      hlFinal,
      txtSlopeBadge,
      txtBeat6Takeaway,
      dotTangent,
      sparksQed,
    );

    // -----------------------------------------------------------------------
    // Timeline Choreography (14.0s @ 60fps = 840 frames)
    // -----------------------------------------------------------------------
    // Beat 1 (0.0s - 2.3s)
    timeline.to(txtHookVi, { opacity: 1, revealProgress: 1 }, { at: 0.02, duration: 0.43, ease: 'expo.out' });
    timeline.to(eqParadox, { opacity: 1, revealProgress: 1 }, {
      at: 0.25,
      duration: 0.65,
      ease: 'power3.out',
      sfx: { preset: 'whoosh', volume: 0.55 },
    });
    squashStretch(eqParadox, 1.06, { timeline, at: 0.90, duration: 0.25 });
    timeline.to(crossParadox, { opacity: 1, drawProgress: 1 }, {
      at: 1.25,
      duration: 0.35,
      ease: 'power2.out',
      sfx: { preset: 'impact', volume: 0.65 },
    });
    hitStop(timeline, 2, { at: 1.35 });
    timeline.impact(camera, {
      at: 1.35,
      trauma: 0.34,
      duration: 0.32,
      sfx: { preset: 'impact', volume: 0.55 },
    });
    timeline.to(txtBeat1Sub, { opacity: 1 }, { at: 1.40, duration: 0.40, ease: 'power2.out' });

    // Beat 1 -> Beat 2 transition: fade CrossOut (#F87171) strictly to 0 by 2.55s
    timeline.to(eqParadox, { opacity: 0 }, { at: 2.25, duration: 0.28, ease: 'power2.in' });
    timeline.to(crossParadox, { opacity: 0 }, { at: 2.25, duration: 0.25, ease: 'power2.in' });
    timeline.to(txtBeat1Sub, { opacity: 0 }, { at: 2.25, duration: 0.28, ease: 'power2.in' });

    // Beat 2 (2.3s - 4.5s)
    timeline.to(eqDv, { opacity: 1, revealProgress: 1 }, {
      at: 2.68,
      duration: 0.55,
      ease: 'expo.out',
      sfx: { preset: 'chime', volume: 0.52 },
    });
    timeline.to(hlDv, { opacity: 1, drawProgress: 1 }, {
      at: 3.30,
      duration: 0.48,
      ease: 'power2.out',
      sfx: { preset: 'tick', volume: 0.45 },
    });
    timeline.to(txtBeat2Sub, { opacity: 1 }, { at: 3.40, duration: 0.45, ease: 'power2.out' });

    // Act I -> Act II clean fade-out (4.20s - 4.50s)
    timeline.to(txtKickerCh1, { opacity: 0 }, { at: 4.20, duration: 0.28 });
    timeline.to(txtHookVi, { opacity: 0 }, { at: 4.20, duration: 0.28 });
    timeline.to(eqDv, { opacity: 0 }, { at: 4.20, duration: 0.28 });
    timeline.to(hlDv, { opacity: 0 }, { at: 4.20, duration: 0.28 });
    timeline.to(txtBeat2Sub, { opacity: 0 }, { at: 4.20, duration: 0.28 });

    // Act II: Beats 3 & 4 (4.5s - 9.5s)
    timeline.to(camera, { zoom: 1.02 }, { at: 4.50, duration: 2.40, ease: 'power2.inOut' });
    timeline.to(txtKickerCh2, { opacity: 1 }, { at: 4.60, duration: 0.35, ease: 'power2.out' });
    timeline.to(isoCube, { opacity: 1 }, {
      at: 4.60,
      duration: 0.50,
      ease: 'power3.out',
      sfx: { preset: 'whoosh', volume: 0.5 },
    });
    timeline.to(isoCube, { yaw: 0.88, sliceY: 64 }, { at: 4.65, duration: 1.45, ease: 'power2.inOut' });
    timeline.to(isoCube, { sliceY: 96 }, { at: 6.10, duration: 0.90, ease: 'power2.out' });
    timeline.to(eqExpand, { opacity: 1, revealProgress: 1 }, {
      at: 5.10,
      duration: 0.65,
      ease: 'power3.out',
      sfx: { preset: 'pen', volume: 0.5 },
    });
    timeline.to(txtCubeLabel, { opacity: 1 }, { at: 5.40, duration: 0.40, ease: 'power2.out' });
    timeline.to(hlMainTerm, { opacity: 1, drawProgress: 1 }, {
      at: 6.00,
      duration: 0.45,
      ease: 'power2.out',
      sfx: { preset: 'chime', volume: 0.52 },
    });
    timeline.to(ubMainTerm, { opacity: 1, drawProgress: 1 }, { at: 6.15, duration: 0.50, ease: 'power2.out' });
    timeline.to(tblOrders, { opacity: 1, revealProgress: 1 }, {
      at: 7.05,
      duration: 1.05,
      ease: 'power2.out',
      sfx: { preset: 'tick', volume: 0.48 },
    });

    // Act II -> Act III clean fade-out (9.12s - 9.45s)
    timeline.to(txtKickerCh2, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(isoCube, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(txtCubeLabel, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(eqExpand, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(hlMainTerm, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(ubMainTerm, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(tblOrders, { opacity: 0 }, { at: 9.12, duration: 0.30 });
    timeline.to(camera, { zoom: 1.0 }, { at: 9.15, duration: 0.55, ease: 'power2.inOut' });

    // Act III: Beats 5 & 6 (9.5s - 14.0s)
    timeline.to(txtKickerCh3, { opacity: 1 }, { at: 9.52, duration: 0.32, ease: 'power2.out' });
    timeline.to(axesCubic, { opacity: 1 }, {
      at: 9.55,
      duration: 0.40,
      ease: 'power2.out',
      sfx: { preset: 'whoosh', volume: 0.5 },
    });
    timeline.to(curveX3, { opacity: 1, drawProgress: 1 }, {
      at: 9.80,
      duration: 0.80,
      ease: 'power2.out',
      sfx: { preset: 'pen', volume: 0.5 },
    });
    timeline.to(eqFinal, { opacity: 1, revealProgress: 1 }, {
      at: 10.20,
      duration: 0.65,
      ease: 'expo.out',
      sfx: { preset: 'chime', volume: 0.6 },
    });
    timeline.to(tangentX3, { opacity: 1, drawProgress: 1 }, {
      at: 10.40,
      duration: 0.65,
      ease: 'power2.out',
    });
    // Subtle translucent area fill stays < 0.8 opacity so Pass 2 contrast checks solid strokes/text
    timeline.to(areaX3, { opacity: 0.55 }, { at: 10.80, duration: 0.55, ease: 'power2.out' });
    timeline.to(hlFinal, { opacity: 1, drawProgress: 1 }, { at: 11.00, duration: 0.45, ease: 'power2.out' });
    timeline.to(txtSlopeBadge, { opacity: 1 }, { at: 11.15, duration: 0.40, ease: 'power2.out' });

    // Beat 6: arcMove tangent dot + sparks burst + hitStop + takeaway
    timeline.to(dotTangent, { opacity: 1 }, { at: 11.80, duration: 0.18 });
    arcMove(
      timeline,
      dotTangent,
      { x: 120, y: -120 },
      tangentWorldPt,
      90,
      {
        at: 11.80,
        duration: 0.65,
        ease: 'power3.inOut',
        sfx: { preset: 'whoosh', volume: 0.52 },
      },
    );
    timeline.set(sparksQed, { opacity: 1 }, { at: 12.45 });
    hitStop(timeline, 2, { at: 12.45 });
    timeline.to(txtBeat6Takeaway, { opacity: 1 }, { at: 12.50, duration: 0.50, ease: 'power2.out' });

    // -----------------------------------------------------------------------
    // Motion-Coupled Audio: Bundled SFX + MockSilentVoiceAdapter + Ducked BGM
    // -----------------------------------------------------------------------
    timeline.sfx({ preset: 'subDrop', volume: 0.68, seed: 11 }, 0.05);
    timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.55 }, 0.25);
    timeline.sfx({ sampleId: SFX_IMPACT_PATH, volume: 0.62 }, 1.35);
    timeline.sfx({ sampleId: SFX_CHIME_PATH, volume: 0.55 }, 2.68);
    timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.50 }, 4.60);
    timeline.sfx({ sampleId: SFX_TICK_PATH, volume: 0.52, pitch: 1.04 }, 7.05);
    timeline.sfx({ sampleId: SFX_WHOOSH_PATH, volume: 0.50 }, 9.55);
    timeline.sfx({ sampleId: SFX_CHIME_PATH, volume: 0.60 }, 10.20);
    timeline.sfx({ sampleId: SFX_IMPACT_PATH, volume: 0.58 }, 12.45);

    const voAdapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
    for (const beat of BRIEF.beats) {
      await scheduleVoiceBeat(timeline, voAdapter, beat.start + 0.12, beat.narration);
    }

    const bgmTrack = {
      time: 0,
      audioPath: BGM_AMBIENT_PATH,
      volume: 0.15,
      duckTo: 0.28,
      loop: true,
      end: null,
      fadeIn: 0.6,
      fadeOut: 0.9,
    };
    if (audio && typeof audio.addBgm === 'function') {
      audio.addBgm(bgmTrack);
    } else {
      timeline.addBgm(bgmTrack);
    }
  },

  evaluate() {
    // Pure timeline-driven evaluation via Composition.evaluate(frame, ctx)
  },
};
