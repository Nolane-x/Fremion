/**
 * Wave 6 Milestone 5 (W6-M5 / ADR-025) — 30-Second 60fps Alan Becker Flagship Showcase
 * «Kỹ Thuật Diễn Hoạt 60fps & Studio v4»
 *
 * Pure browser-safe ESM (zero static `node:*`, `render/*`, or `studio/*` imports).
 * Integer-frame deterministic across 1,800 frames @ 1920x1080, 60fps.
 */

import {
  PALETTE,
  LAYOUT,
  deriveSeed,
  VectorPath,
  TextNode,
  MathExpr,
  StickCharacterRig,
  PoseActionLibrary,
  sequenceCharacterActions,
  SpringRibbon,
  SwingSmear,
  ImpactFrameFX,
  scheduleImpactFrames,
  VectorField2D,
  PhysicsWorld2D,
  EditorialCallout,
  CitationBadge,
  SourceWatermark,
  SubtitleTrack,
  TimelineRuler,
  MockSilentVoiceAdapter,
  autoSlackVoiceoverSchedule,
} from '../../src/index.js';

export const id = 'wave6-character-showcase';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 1800;

export const INLINE_VTT = `WEBVTT

00:00:00.000 --> 00:00:02.100
<00:00:00.000>Cùng <00:00:00.130>một <00:00:00.260>chuỗi <00:00:00.390>động <00:00:00.520>tác <00:00:00.650>bước <00:00:00.780>vào <00:00:00.910>đối <00:00:01.040>đầu <00:00:01.170>trực <00:00:01.300>diện <00:00:01.430>giữa <00:00:01.560>hai <00:00:01.690>nhịp <00:00:01.820>khung <00:00:01.950>hình.

00:00:02.100 --> 00:00:05.300
<00:00:02.100>Đường <00:00:02.300>cong <00:00:02.500>Hermite <00:00:02.700>cùng <00:00:02.900>vệt <00:00:03.100>SwingSmear <00:00:03.300>làm <00:00:03.500>đòn <00:00:03.700>đánh <00:00:03.900>sáu <00:00:04.100>mươi <00:00:04.300>khung <00:00:04.500>hình <00:00:04.700>sắc <00:00:04.900>bén.

00:00:05.300 --> 00:00:07.500
<00:00:05.300>Mỗi <00:00:05.450>bước <00:00:05.600>dừng <00:00:05.750>đều <00:00:05.900>giữ <00:00:06.050>nguyên <00:00:06.200>tính <00:00:06.350>tất <00:00:06.500>định <00:00:06.650>trên <00:00:06.800>từng <00:00:06.950>khung <00:00:07.100>hình <00:00:07.250>nguyên.

00:00:07.500 --> 00:00:10.900
<00:00:07.500>Nhân <00:00:07.710>vật <00:00:07.920>tiến <00:00:08.130>vào <00:00:08.340>với <00:00:08.550>khóa <00:00:08.760>gót <00:00:08.970>chân <00:00:09.180>footLock <00:00:09.390>triệt <00:00:09.600>tiêu <00:00:09.810>hoàn <00:00:10.020>toàn <00:00:10.230>trượt <00:00:10.440>sàn.

00:00:10.900 --> 00:00:13.000
<00:00:10.900>Hai <00:00:11.040>tay <00:00:11.180>bám <00:00:11.320>sát <00:00:11.460>phương <00:00:11.600>trình <00:00:11.740>KaTeX <00:00:11.880>rồi <00:00:12.020>đẩy <00:00:12.160>khối <00:00:12.300>công <00:00:12.440>thức <00:00:12.580>dịch <00:00:12.720>chuyển <00:00:12.860>mượt.

00:00:13.000 --> 00:00:15.500
<00:00:13.000>Khoảnh <00:00:13.160>khắc <00:00:13.320>suy <00:00:13.480>tư <00:00:13.640>chuyển <00:00:13.800>sang <00:00:13.960>bừng <00:00:14.120>sáng <00:00:14.280>với <00:00:14.440>biểu <00:00:14.600>cảm <00:00:14.760>hình <00:00:14.920>học <00:00:15.080>tối <00:00:15.240>giản.

00:00:15.500 --> 00:00:18.800
<00:00:15.500>Giữa <00:00:15.720>trường <00:00:15.940>dòng <00:00:16.160>VectorField <00:00:16.380>và <00:00:16.600>mô <00:00:16.820>phỏng <00:00:17.040>vật <00:00:17.260>lý, <00:00:17.480>cú <00:00:17.700>nhảy <00:00:17.920>bật <00:00:18.140>đà <00:00:18.360>khóa <00:00:18.580>khớp.

00:00:18.800 --> 00:00:21.000
<00:00:18.800>Phản <00:00:18.960>xạ <00:00:19.120>né <00:00:19.280>đòn <00:00:19.440>và <00:00:19.600>khung <00:00:19.760>dừng <00:00:19.920>ImpactFrame <00:00:20.080>tạo <00:00:20.240>điểm <00:00:20.400>nhấn <00:00:20.560>động <00:00:20.720>học <00:00:20.880>rõ.

00:00:21.000 --> 00:00:23.500
<00:00:21.000>Cú <00:00:21.170>lộn <00:00:21.340>ngược <00:00:21.510>tiếp <00:00:21.680>đất <00:00:21.850>giữ <00:00:22.020>trọn <00:00:22.190>thể <00:00:22.360>tích <00:00:22.530>nén <00:00:22.700>giãn <00:00:22.870>trước <00:00:23.040>màn <00:00:23.210>kết.

00:00:23.500 --> 00:00:26.900
<00:00:23.500>Ba <00:00:23.720>mươi <00:00:23.940>hai <00:00:24.160>tư <00:00:24.380>thế <00:00:24.600>và <00:00:24.820>mười <00:00:25.040>tám <00:00:25.260>chuỗi <00:00:25.480>hành <00:00:25.700>động <00:00:25.920>sẵn <00:00:26.140>sàng <00:00:26.360>cho <00:00:26.580>Studio.

00:00:26.900 --> 00:00:30.000
<00:00:26.900>Tất <00:00:27.120>định <00:00:27.340>trên <00:00:27.560>từng <00:00:27.780>khung <00:00:28.000>hình <00:00:28.220>nguyên, <00:00:28.440>âm <00:00:28.660>thanh <00:00:28.880>chuẩn <00:00:29.100>âm <00:00:29.320>mười <00:00:29.540>bốn <00:00:29.760>LUFS.
`.normalize('NFC');

const CHAPTERS = [
  { id: 'ch_01', title: 'I. Đấu Nhịp 12 vs 60fps'.normalize('NFC'), startSec: 0.0, time: 0.0 },
  { id: 'ch_02', title: 'II. Đẩy Phương Trình'.normalize('NFC'), startSec: 7.5, time: 7.5 },
  { id: 'ch_03', title: 'III. Động Lực & Va Chạm'.normalize('NFC'), startSec: 15.5, time: 15.5 },
  { id: 'ch_04', title: 'IV. Chiến Thắng 60fps'.normalize('NFC'), startSec: 23.5, time: 23.5 },
];

const VOICE_BEATS = [
  { id: 'beat_01', chapter: 'ch_01', start: 0.0, end: 2.1, text: 'Cùng một chuỗi động tác bước vào đối đầu trực diện giữa hai nhịp khung hình.'.normalize('NFC') },
  { id: 'beat_02', chapter: 'ch_01', start: 2.1, end: 5.3, text: 'Đường cong Hermite cùng vệt SwingSmear làm đòn đánh sáu mươi khung hình sắc bén.'.normalize('NFC') },
  { id: 'beat_03', chapter: 'ch_01', start: 5.3, end: 7.5, text: 'Mỗi bước dừng đều giữ nguyên tính tất định trên từng khung hình nguyên.'.normalize('NFC') },
  { id: 'beat_04', chapter: 'ch_02', start: 7.5, end: 10.9, text: 'Nhân vật tiến vào với khóa gót chân footLock triệt tiêu hoàn toàn trượt sàn.'.normalize('NFC') },
  { id: 'beat_05', chapter: 'ch_02', start: 10.9, end: 13.0, text: 'Hai tay bám sát phương trình KaTeX rồi đẩy khối công thức dịch chuyển mượt.'.normalize('NFC') },
  { id: 'beat_06', chapter: 'ch_02', start: 13.0, end: 15.5, text: 'Khoảnh khắc suy tư chuyển sang bừng sáng với biểu cảm hình học tối giản.'.normalize('NFC') },
  { id: 'beat_07', chapter: 'ch_03', start: 15.5, end: 18.8, text: 'Giữa trường dòng VectorField và mô phỏng vật lý, cú nhảy bật đà khóa khớp.'.normalize('NFC') },
  { id: 'beat_08', chapter: 'ch_03', start: 18.8, end: 21.0, text: 'Phản xạ né đòn và khung dừng ImpactFrame tạo điểm nhấn động học rõ.'.normalize('NFC') },
  { id: 'beat_09', chapter: 'ch_03', start: 21.0, end: 23.5, text: 'Cú lộn ngược tiếp đất giữ trọn thể tích nén giãn trước màn kết.'.normalize('NFC') },
  { id: 'beat_10', chapter: 'ch_04', start: 23.5, end: 26.9, text: 'Ba mươi hai tư thế và mười tám chuỗi hành động sẵn sàng cho Studio.'.normalize('NFC') },
  { id: 'beat_11', chapter: 'ch_04', start: 26.9, end: 30.0, text: 'Tất định trên từng khung hình nguyên, âm thanh chuẩn âm mười bốn LUFS.'.normalize('NFC') },
];

export function mountLocalSim(simNode, startSec, localFps = 60) {
  const startFrame = Math.round(startSec * localFps);
  const origDraw = simNode.draw.bind(simNode);
  simNode.draw = (ctx, t = 0, stage = null) =>
    origDraw(ctx, Math.max(0, t - startSec), stage);
  if (typeof simNode.getAuditSubBounds === 'function') {
    const origSub = simNode.getAuditSubBounds.bind(simNode);
    simNode.getAuditSubBounds = (frame = 0, opts = {}) =>
      origSub(Math.max(0, frame - startFrame), opts);
  }
  return simNode;
}

function makeFallbackWordTimings(text, durationSec) {
  const words = String(text).normalize('NFC').split(/\s+/).filter(Boolean);
  const step = Math.max(0.05, durationSec / Math.max(1, words.length));
  return words.map((word, idx) => ({
    word,
    start: Number((idx * step).toFixed(4)),
    end: Number(((idx + 1) * step).toFixed(4)),
  }));
}

export async function setup(ctx) {
  const { stage, timeline, camera, props = {} } = ctx;

  stage.background = PALETTE.bg;

  // Offline Pose & Action Library (SHA-256 verified via RenderGate, 0 remote URLs)
  const library = new PoseActionLibrary({ renderGate: ctx.renderGate });
  await library.loadAll({ verifySha256: true });

  timeline.loadBeats(
    VOICE_BEATS,
    CHAPTERS.map((c) => ({ id: c.id, title: c.title, startSec: c.startSec })),
  );

  // Persistent HUD (parallax: 0, TimelineRuler <= 948px)
  const hudRuler = new TimelineRuler({
    id: 'hud_timeline_ruler',
    durationSec: 30,
    timeline,
    width: LAYOUT.width,
    chapters: CHAPTERS.map((c) => ({ title: c.title, time: c.time })),
    accentColor: PALETTE.accentAmber,
    height: LAYOUT.rulerHeight,
  });
  const hudSubtitles = new SubtitleTrack({
    id: 'hud_subtitles',
    vtt: INLINE_VTT,
    hasTimelineRuler: true,
    fontSize: 23,
    maxWidth: 1080,
    activeWordColor: PALETTE.inkPure,
    inactiveWordColor: PALETTE.inkMuted,
  });
  const hudWatermark = new SourceWatermark({
    id: 'hud_watermark',
    text: 'FREMION · 60FPS ALAN BECKER SHOWCASE'.normalize('NFC'),
    x: 640,
    y: -433,
    fontSize: 14,
    color: '#D4D4D8',
    opacity: 0.88,
  });
  stage.hud.add(hudRuler, hudSubtitles, hudWatermark);

  const actNodes = {
    act1: [],
    act2: [],
    act3: [],
    act4: [],
  };

  // =========================================================================
  // ACT 1 (0.0s - 7.5s): 12fps vs 60fps Cadence Duel
  // =========================================================================
  const a1_title = new TextNode({
    id: 'a1_title',
    text: 'NHỊP ĐỘ CHUYỂN ĐỘNG: 12FPS ĐỐI ĐẦU 60FPS'.normalize('NFC'),
    x: 0,
    y: -365,
    fontSize: 38,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
  });
  const a1_subtitle = new TextNode({
    id: 'a1_subtitle',
    text: 'Cùng chuỗi hành động Alan Becker — Hermite C¹ và vệt SwingSmear'.normalize('NFC'),
    x: 0,
    y: -315,
    fontSize: 20,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    align: 'center',
    baseline: 'middle',
  });
  const a1_divider = VectorPath.line(0, -210, 0, 210, {
    id: 'a1_divider',
    stroke: '#27272A',
    strokeWidth: 2,
    lineDash: [10, 10],
    meta: { isBackdrop: true, allowOverlap: true },
  });
  const a1_floor_l = VectorPath.line(-640, 195, -80, 195, {
    id: 'a1_floor_l',
    stroke: '#52525B',
    strokeWidth: 2.5,
    meta: { isBackdrop: true, allowOverlap: true },
  });
  const a1_floor_r = VectorPath.line(80, 195, 640, 195, {
    id: 'a1_floor_r',
    stroke: '#52525B',
    strokeWidth: 2.5,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const rig_12fps = new StickCharacterRig({
    id: 'rig_12fps',
    x: -440,
    y: 95,
    height: 210,
    characterFps: 12,
    groundY: 195,
    groundSpace: 'world',
    stroke: PALETTE.ink,
    showAccentBand: true,
    accentColor: PALETTE.accentSlate,
    expression: 'focused',
    showExpression: true,
  });
  const rig_60fps = new StickCharacterRig({
    id: 'rig_60fps',
    x: 180,
    y: 95,
    height: 210,
    characterFps: 60,
    groundY: 195,
    groundSpace: 'world',
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'excited',
    showExpression: true,
  });

  const a1_ribbon = new SpringRibbon({
    id: 'a1_ribbon',
    segments: 10,
    segmentLength: 9,
    anchor: { rig: rig_60fps, socket: 'neck' },
    durationInFrames: 450,
    color: PALETTE.accentAmber,
    strokeColor: PALETTE.inkPure,
    strokeWidth: 0.8,
    meta: { allowOverlap: true },
  });
  const a1_smear = new SwingSmear({
    id: 'a1_smear',
    rig: rig_60fps,
    limb: 'handR',
    timeline,
    color: PALETTE.accentAmber,
    opacity: 0.52,
    meta: { allowOverlap: true },
  });

  const a1_badge_12 = new TextNode({
    id: 'a1_badge_12',
    text: '12 FPS · STEPPED'.normalize('NFC'),
    x: -360,
    y: 250,
    fontSize: 22,
    fontWeight: 700,
    fontFamily: 'mono',
    color: PALETTE.accentSlate,
    align: 'center',
    baseline: 'middle',
  });
  const a1_badge_60 = new TextNode({
    id: 'a1_badge_60',
    text: '60 FPS · CATMULL-ROM'.normalize('NFC'),
    x: 340,
    y: 250,
    fontSize: 22,
    fontWeight: 700,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    align: 'center',
    baseline: 'middle',
  });

  stage.add(
    a1_title, a1_subtitle, a1_divider, a1_floor_l, a1_floor_r,
    rig_12fps, rig_60fps, a1_ribbon, a1_smear, a1_badge_12, a1_badge_60,
  );
  actNodes.act1.push(
    a1_title, a1_subtitle, a1_divider, a1_floor_l, a1_floor_r,
    rig_12fps, rig_60fps, a1_ribbon, a1_smear, a1_badge_12, a1_badge_60,
  );

  sequenceCharacterActions(rig_12fps, timeline, [
    { action: 'action/walk_cycle_60', loopCount: 2, scaleRoot: 1.15, characterFps: 12 },
    { action: 'action/anticipation_strike', scaleRoot: 1.15, characterFps: 12 },
    { action: 'action/point_and_explain', scaleRoot: 1.05, characterFps: 12 },
  ], {
    at: 0.4,
    crossfadeSec: 0.1,
    characterFps: 12,
    library,
    muteSfx: true,
    advance: false,
    label: 'action_duel_12fps',
  });

  sequenceCharacterActions(rig_60fps, timeline, [
    { action: 'action/walk_cycle_60', loopCount: 2, scaleRoot: 1.15, characterFps: 60 },
    { action: 'action/anticipation_strike', scaleRoot: 1.15, characterFps: 60 },
    { action: 'action/point_and_explain', scaleRoot: 1.05, characterFps: 60 },
  ], {
    at: 0.4,
    crossfadeSec: 0.12,
    characterFps: 60,
    library,
    ribbon: a1_ribbon,
    advance: false,
    label: 'action_duel_60fps',
  });

  // =========================================================================
  // ACT 2 (7.5s - 15.5s): 60fps Alan Becker Math Interaction + footLock
  // =========================================================================
  const a2_callout = new EditorialCallout({
    id: 'a2_callout',
    x: -410,
    y: -270,
    width: 660,
    kicker: 'CHƯƠNG II · KHÓA GÓT CHÂN FOOTLOCK'.normalize('NFC'),
    title: 'Đẩy phương trình KaTeX không trượt chân'.normalize('NFC'),
    body: 'Giải IK hai khớp giữ gót chân ghim ≤ 0.01 px rồi đẩy khối toán học mượt mà ở 60fps.'.normalize('NFC'),
    icon: 'compass',
    accentColor: PALETTE.accentSlate,
    textColor: PALETTE.inkPure,
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a2_floor = VectorPath.line(-720, 195, 720, 195, {
    id: 'a2_floor',
    stroke: '#52525B',
    strokeWidth: 2.5,
    opacity: 0,
    visible: false,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const rig_act2 = new StickCharacterRig({
    id: 'rig_act2',
    x: -360,
    y: 95,
    height: 215,
    characterFps: 60,
    groundY: 195,
    groundSpace: 'world',
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'focused',
    showExpression: true,
    opacity: 0,
    visible: false,
  });

  const a2_eq = new MathExpr({
    id: 'a2_eq',
    latex: '\\mathbf{F} = m\\ddot{\\mathbf{x}} + c\\dot{\\mathbf{x}} + k\\mathbf{x}',
    x: 165,
    y: 55,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  const a2_eq_caption = new TextNode({
    id: 'a2_eq_caption',
    text: 'Động lực học tuyến tính'.normalize('NFC'),
    x: 315,
    y: 135,
    fontSize: 18,
    fontFamily: 'mono',
    color: PALETTE.accentSlate,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  stage.add(a2_callout, a2_floor, rig_act2, a2_eq, a2_eq_caption);
  actNodes.act2.push(a2_callout, a2_floor, rig_act2, a2_eq, a2_eq_caption);

  sequenceCharacterActions(rig_act2, timeline, [
    { action: 'action/walk_cycle_60', loopCount: 2, scaleRoot: 1.25 },
    { action: 'action/push_equation', scaleRoot: 1.25 },
    { action: 'action/think_to_eureka', scaleRoot: 1.0 },
  ], {
    at: 7.8,
    crossfadeSec: 0.12,
    characterFps: 60,
    library,
    advance: false,
    label: 'action_math_push',
  });

  // =========================================================================
  // ACT 3 (15.5s - 23.5s): Kinetic PhysicsWorld2D & VectorField2D Showcase
  // =========================================================================
  const a3_title = new TextNode({
    id: 'a3_title',
    text: 'ĐỘNG LỰC HỌC LIÊN TỤC & PHẢN XẠ KINETIC'.normalize('NFC'),
    x: 0,
    y: -365,
    fontSize: 36,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a3_vfield = new VectorField2D({
    id: 'a3_vfield',
    x: -460,
    y: -15,
    width: 440,
    height: 340,
    xRange: [-2.6, 2.6],
    yRange: [-2.0, 2.0],
    fn: (vxIn, vyIn) => ({
      vx: -0.35 * vxIn - 1.35 * vyIn,
      vy: 1.35 * vxIn - 0.35 * vyIn,
    }),
    showLic: true,
    showParticleRibbons: true,
    monochromeBackdrop: true,
    streamColor: PALETTE.accentSlate,
    particleColor: PALETTE.accentAmber,
    arrowColor: '#A1A1AA',
    opacity: 0,
    visible: false,
  });

  const a3_floor = VectorPath.line(-160, 195, 160, 195, {
    id: 'a3_floor',
    stroke: '#52525B',
    strokeWidth: 2.5,
    opacity: 0,
    visible: false,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const rig_act3 = new StickCharacterRig({
    id: 'rig_act3',
    x: -35,
    y: 95,
    height: 205,
    characterFps: 60,
    groundY: 195,
    groundSpace: 'world',
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'focused',
    showExpression: true,
    opacity: 0,
    visible: false,
  });

  const a3_ribbon = new SpringRibbon({
    id: 'a3_ribbon',
    segments: 10,
    segmentLength: 9,
    anchor: { rig: rig_act3, socket: 'neck' },
    durationInFrames: 1410,
    color: PALETTE.accentSlate,
    strokeColor: PALETTE.inkPure,
    strokeWidth: 0.8,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });

  const a3_smear = new SwingSmear({
    id: 'a3_smear',
    rig: rig_act3,
    limb: 'footR',
    timeline,
    color: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });

  const a3_physics = new PhysicsWorld2D({
    id: 'a3_physics',
    x: 455,
    y: -15,
    width: 400,
    height: 340,
    bounds: { x: -200, y: -170, width: 400, height: 340 },
    arenaWalls: true,
    collideWithBounds: true,
    showBounds: true,
    gravity: { x: 0, y: 680 },
    durationInFrames: 480,
    seed: deriveSeed(1337, 'w6m5_act3_physics'),
    autoBake: false,
    wallRestitution: 0.88,
    wallFriction: 0.05,
    strokeColor: '#E4E4E7',
    colliderColor: '#A1A1AA',
    constraintColor: '#A1A1AA',
    impactColor: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
  });
  a3_physics
    .addRamp({ id: 'ramp_a', x: -55, y: 35, length: 190, thickness: 14, angleDeg: 18, restitution: 0.86, color: '#A1A1AA' })
    .addBody({ id: 'orb_1', shape: 'circle', x: -110, y: -110, radius: 18, vx: 65, vy: 0, restitution: 0.88, color: PALETTE.inkPure })
    .addBody({ id: 'orb_2', shape: 'circle', x: 15, y: -125, radius: 22, vx: -45, vy: 20, restitution: 0.86, color: PALETTE.accentAmber })
    .addBody({ id: 'blk_1', shape: 'box', x: 95, y: -95, width: 32, height: 32, vx: -35, vy: 0, restitution: 0.82, color: PALETTE.accentSlate })
    .bake();
  a3_physics.bindSfx(timeline, {
    timeOffset: 15.5,
    types: ['collision', 'bounce'],
    presetMap: { collision: 'impact', bounce: 'tick' },
    minVolume: 0.10,
    maxVolume: 0.24,
    defaultVolume: 0.18,
    minIntervalSec: 0.14,
    autoPan: true,
  });
  mountLocalSim(a3_physics, 15.5, 60);

  const a3_impact = new ImpactFrameFX({
    id: 'a3_impact',
    startFrame: 1200,
    durationFrames: 3,
    origin: { x: 30, y: 60 },
    insetMargin: 10,
  });

  stage.add(a3_title, a3_vfield, a3_floor, rig_act3, a3_ribbon, a3_smear, a3_physics, a3_impact);
  actNodes.act3.push(a3_title, a3_vfield, a3_floor, rig_act3, a3_ribbon, a3_smear, a3_physics);

  sequenceCharacterActions(rig_act3, timeline, [
    { action: 'action/hero_leap_land', scaleRoot: 1.0 },
    { action: 'action/dodge_and_counter', scaleRoot: 1.0 },
    { action: 'action/backflip_settle', scaleRoot: 1.0 },
  ], {
    at: 15.9,
    crossfadeSec: 0.12,
    characterFps: 60,
    library,
    ribbon: a3_ribbon,
    advance: false,
    label: 'action_kinetic_suite',
  });

  scheduleImpactFrames(timeline, a3_impact, {
    at: 20.0,
    durationFrames: 3,
    hitStopFrames: 3,
    sfx: { preset: 'impact', volume: 0.42 },
  });

  // =========================================================================
  // ACT 4 (23.5s - 30.0s): Victory & Editorial Outro
  // =========================================================================
  const a4_floor = VectorPath.line(-580, 195, -80, 195, {
    id: 'a4_floor',
    stroke: '#52525B',
    strokeWidth: 2.5,
    opacity: 0,
    visible: false,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const rig_act4 = new StickCharacterRig({
    id: 'rig_act4',
    x: -360,
    y: 95,
    height: 220,
    characterFps: 60,
    groundY: 195,
    groundSpace: 'world',
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'excited',
    showExpression: true,
    opacity: 0,
    visible: false,
  });

  const a4_math = new MathExpr({
    id: 'a4_math',
    latex: '\\mathcal{H}(u) = (2u^3 - 3u^2 + 1)\\mathbf{p}_0 + (u^3 - 2u^2 + u)\\mathbf{m}_0 + \\cdots',
    x: 270,
    y: -275,
    fontSize: 28,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  const a4_callout = new EditorialCallout({
    id: 'a4_callout',
    x: 270,
    y: -80,
    width: 640,
    kicker: 'CHƯƠNG IV · HỆ SINH THÁI FREMION V3.5'.normalize('NFC'),
    title: '60fps Tất Định · Sẵn Sàng Sản Xuất'.normalize('NFC'),
    body: '32 tư thế chuẩn, 18 chuỗi hành động Alan Becker và âm thanh -14.0 LUFS trên mọi khung hình nguyên.'.normalize('NFC'),
    icon: 'award',
    accentColor: PALETTE.accentAmber,
    textColor: PALETTE.inkPure,
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a4_cite = new CitationBadge({
    id: 'a4_cite',
    x: 270,
    y: 120,
    prefix: 'CHUẨN'.normalize('NFC'),
    source: 'Fremion Studio v4 · ADR-025'.normalize('NFC'),
    year: '60fps',
    icon: 'check-circle',
    accentColor: PALETTE.accentSlate,
    textColor: PALETTE.inkPure,
    mutedColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  stage.add(a4_floor, rig_act4, a4_math, a4_callout, a4_cite);
  actNodes.act4.push(a4_floor, rig_act4, a4_math, a4_callout, a4_cite);

  sequenceCharacterActions(rig_act4, timeline, [
    { action: 'action/celebrate_jump', scaleRoot: 1.0 },
    { action: 'action/wave_greeting', scaleRoot: 1.0 },
    { action: 'action/dramatic_reveal_turn', scaleRoot: 1.0 },
  ], {
    at: 23.7,
    crossfadeSec: 0.12,
    characterFps: 60,
    library,
    advance: false,
    label: 'action_victory_outro',
  });

  // Smooth proud_hips -> salute_nod transition from 26.55s -> 28.95s
  const posePresent = library.getPose('pose/present_two_hand');
  const poseProud = library.getPose('pose/proud_hips');
  const poseSalute = library.getPose('pose/salute_nod');
  rig_act4.playPoseTrack(timeline, [
    { u: 0.0, pose: posePresent.bones, expression: 'proud', squash: 1.0 },
    { u: 0.45, pose: poseProud.bones, expression: 'proud', squash: 1.03 },
    { u: 1.0, pose: poseSalute.bones, expression: 'proud', squash: 1.0 },
  ], {
    at: 26.55,
    duration: 2.35,
    interpolation: 'catmull-rom',
    anchor: 'bottom',
    applyRootOffset: false,
    applySquash: true,
    applyExpression: true,
    persist: true,
    advance: false,
    label: 'action_proud_salute_hold',
  });
  if (!(rig_act4._appliedAssetIds instanceof Set)) {
    rig_act4._appliedAssetIds = new Set();
  }
  rig_act4._appliedAssetIds.add('pose/present_two_hand');
  rig_act4._appliedAssetIds.add('pose/proud_hips');
  rig_act4._appliedAssetIds.add('pose/salute_nod');

  // =========================================================================
  // GLOBAL CHOREOGRAPHY: Act Visibility Cross-Fades & Camera Framing
  // =========================================================================
  timeline.choreograph(function* (c) {
    const fadeNodes = (nodes, targetOpacity, at, duration, ease = 'power2.out') =>
      nodes.map((n) => c.to(n, { opacity: targetOpacity }, { at, duration, ease }));
    const setNodes = (nodes, propsMap, at) =>
      nodes.map((n) => c.set(n, propsMap, { at }));

    // Subtle Act 1 push
    yield c.to(camera, { zoom: 1.02 }, { at: 2.0, duration: 2.8, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 5.4, duration: 1.8, ease: 'power2.inOut' });

    // Transition Act 1 -> Act 2 (7.25s - 7.75s)
    yield c.all(...fadeNodes(actNodes.act1, 0, 7.25, 0.25));
    yield c.all(...setNodes(actNodes.act1, { visible: false }, 7.52));
    yield c.all(...setNodes(actNodes.act2, { visible: true }, 7.55));
    yield c.all(...fadeNodes(actNodes.act2, 1, 7.55, 0.35));

    // Act 2 equation push coupled with push_equation (~9.45s - 10.65s)
    yield c.to(a2_eq, { x: 265 }, { at: 9.45, duration: 1.2, ease: 'power2.inOut' });
    yield c.to(a2_eq_caption, { x: 405 }, { at: 9.45, duration: 1.2, ease: 'power2.inOut' });
    yield c.sfx('chime', { at: 14.1, volume: 0.32 });

    // Transition Act 2 -> Act 3 (15.25s - 15.75s)
    yield c.all(...fadeNodes(actNodes.act2, 0, 15.25, 0.25));
    yield c.all(...setNodes(actNodes.act2, { visible: false }, 15.52));
    yield c.all(...setNodes(actNodes.act3, { visible: true }, 15.55));
    yield c.all(...fadeNodes(actNodes.act3, 1, 15.55, 0.35));
    yield c.to(a3_vfield, { streamPhase: 10 }, { at: 15.6, duration: 7.5, ease: 'linear' });

    // Transition Act 3 -> Act 4 (23.25s - 23.75s)
    yield c.all(...fadeNodes(actNodes.act3, 0, 23.25, 0.25));
    yield c.all(...setNodes(actNodes.act3, { visible: false }, 23.52));
    yield c.all(...setNodes(actNodes.act4, { visible: true }, 23.55));
    yield c.all(...fadeNodes(actNodes.act4, 1, 23.55, 0.35));
    yield c.sfx('chime', { at: 28.5, volume: 0.30 });
  }, { at: 0, advance: false });

  // =========================================================================
  // AUDIO: AmbientScore + MockSilentVoiceAdapter (inMemoryOnly: !voiceoverDir)
  // =========================================================================
  timeline.addAmbientScore({
    preset: 'kinetic-tension',
    durationSec: 30.0,
    bpm: 108,
    seed: deriveSeed(1337, 'w6m5_ambient'),
    volume: 0.72,
    duckTo: 0.68,
    fadeIn: 0.8,
    fadeOut: 1.4,
    tensionCurve: [
      { time: 0.0, tension: 0.45 },
      { time: 7.5, tension: 0.55 },
      { time: 15.5, tension: 0.85 },
      { time: 23.5, tension: 0.48 },
      { time: 30.0, tension: 0.30 },
    ],
  });

  const voiceoverDir = typeof props?.voiceoverDir === 'string' ? props.voiceoverDir.trim() : '';
  const voAdapter = new MockSilentVoiceAdapter({
    wordsPerMinuteVi: 360,
    inMemoryOnly: !voiceoverDir,
  });

  const synthResults = [];
  for (const vb of VOICE_BEATS) {
    const res = await voAdapter.synthesize({
      beatId: vb.id,
      text: vb.text,
      language: 'vi',
      speed: 1.0,
      ...(voiceoverDir ? { outputDir: voiceoverDir } : {}),
    });
    const wordTimings = Array.isArray(res.wordTimings) && res.wordTimings.length > 0
      ? res.wordTimings
      : makeFallbackWordTimings(vb.text, res.durationSec);
    synthResults.push({
      id: vb.id,
      beatId: vb.id,
      text: vb.text,
      start: vb.start,
      targetStartSec: vb.start,
      audioPath: res.audioPath,
      durationSec: Math.min(res.durationSec, Math.max(0.2, vb.end - vb.start - 0.05)),
      wordTimings,
      pcm: res.pcm,
      volume: 1.0,
    });
  }

  const scheduled = autoSlackVoiceoverSchedule(
    VOICE_BEATS,
    synthResults.map(({ pcm: _pcm, ...rest }) => rest),
    {
      gapSec: 0.04,
      toleranceSec: 0.05,
    },
  );
  const scheduledClips = Array.isArray(scheduled?.voiceTracks) ? scheduled.voiceTracks : synthResults;
  for (let i = 0; i < scheduledClips.length; i++) {
    const clip = scheduledClips[i];
    const src = synthResults[i];
    timeline.addVoice({
      beatId: src.beatId,
      time: clip.time ?? clip.start ?? src.start,
      adapterResult: {
        audioPath: src.audioPath,
        durationSec: clip.durationSec ?? clip.duration ?? src.durationSec,
        wordTimings: src.wordTimings,
        ...(src.pcm ? { pcm: src.pcm } : {}),
      },
      volume: 1.0,
    });
  }
}

export default { id, width, height, fps, durationInFrames, INLINE_VTT, mountLocalSim, setup };
