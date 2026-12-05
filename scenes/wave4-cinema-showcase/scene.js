import {
  PALETTE,
  LAYOUT,
  Group,
  TextNode,
  MathExpr,
  VectorPath,
  Axes,
  CrossOut,
  TimelineRuler,
  VectorField2D,
  StickCharacterRig,
  Particles,
  InkStroke,
  TransformMatchingMath,
  CodeBlock,
  CODE_THEMES,
  MorphShape,
  ImpactFrameFX,
  scheduleImpactFrames,
  ShutterMotionBlur,
  ZoomedLens,
  showPassingFlash,
  hitStop,
  resolveEasing,
  lerp,
  clamp,
  MockSilentVoiceAdapter,
  loadLocalVoiceoverAdapter,
} from '../../src/index.js';

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const BGM_AMBIENT_PATH = '../../assets/sfx/ambient_pad.mp3';

export const id = 'wave4-cinema-showcase';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 3600;

const CHAPTERS = [
  { id: 'ch_01', title: 'NGHỊCH LÝ 0/0 & BÚT MỰC'.normalize('NFC'), startSec: 0.0 },
  { id: 'ch_02', title: 'TIẾP TUYẾN & KÍNH LÚP'.normalize('NFC'), startSec: 11.5 },
  { id: 'ch_03', title: 'TRƯỜNG XOÁY & BIẾN HÌNH'.normalize('NFC'), startSec: 24.0 },
  { id: 'ch_04', title: 'SAI PHÂN & NHỊP 12FPS'.normalize('NFC'), startSec: 36.0 },
  { id: 'ch_05', title: 'HỢP NHẤT & TOÀN CẢNH'.normalize('NFC'), startSec: 48.0 },
];

const SPATIAL_ZONES = [
  { id: 'zone_01_paradox', label: 'I · NGHỊCH LÝ 0/0'.normalize('NFC'), x: -2560, y: -750, accent: PALETTE.accentAmber },
  { id: 'zone_02_tangent', label: 'II · TIẾP TUYẾN'.normalize('NFC'), x: 0, y: -750, accent: PALETTE.accentSlate },
  { id: 'zone_03_curl', label: 'III · TRƯỜNG XOÁY'.normalize('NFC'), x: 2560, y: -750, accent: PALETTE.accentSlate },
  { id: 'zone_04_code', label: 'IV · SAI PHÂN 12FPS'.normalize('NFC'), x: 1280, y: 750, accent: PALETTE.accentAmber },
  { id: 'zone_05_finale', label: 'V · HỢP NHẤT'.normalize('NFC'), x: -1280, y: 750, accent: PALETTE.accentAmber },
];

const VOICE_BEATS = [
  { id: 'beat_01', chapter: 'ch_01', start: 0.15, end: 2.4, text: 'Khi cho h bằng không ngay lập tức, tỷ số biến thiên sụp đổ thành 0/0 vô định.'.normalize('NFC') },
  { id: 'beat_02', chapter: 'ch_01', start: 2.4, end: 4.8, text: 'Đừng thay số vội: hãy khai triển tử số để tách nhân tử chung h ra ngoài.'.normalize('NFC') },
  { id: 'beat_03', chapter: 'ch_01', start: 4.8, end: 7.2, text: 'Triệt tiêu h trước khi lấy giới hạn, biểu thức còn lại 2x cộng h rồi hội tụ về 2x.'.normalize('NFC') },
  { id: 'beat_04', chapter: 'ch_01', start: 7.2, end: 9.4, text: 'Nét bút dạ quang vàng đánh dấu đạo hàm tức thời tại mọi hoành độ x.'.normalize('NFC') },
  { id: 'beat_05', chapter: 'ch_01', start: 9.4, end: 11.5, text: 'Tia sáng lướt dọc parabol chuẩn bị chuyển cảnh sang hệ trục tọa độ.'.normalize('NFC') },

  { id: 'beat_06', chapter: 'ch_02', start: 11.5, end: 14.0, text: 'Trên mặt phẳng tọa độ, đường cong y bằng x bình phương hiện ra cùng diện tích tích phân.'.normalize('NFC') },
  { id: 'beat_07', chapter: 'ch_02', start: 14.0, end: 16.6, text: 'Cát tuyến nối hai điểm trên parabol khép dần khoảng cách h tiến sát về điểm tựa.'.normalize('NFC') },
  { id: 'beat_08', chapter: 'ch_02', start: 16.6, end: 19.2, text: 'Kính lúp ZoomedLens phóng đại vùng lân cận tại hoành độ 1,2 để quan sát tuyến tính cục bộ.'.normalize('NFC') },
  { id: 'beat_09', chapter: 'ch_02', start: 19.2, end: 21.6, text: 'Ở độ phóng đại cao, đường cong hòa làm một với tiếp tuyến có hệ số góc 2,4.'.normalize('NFC') },
  { id: 'beat_10', chapter: 'ch_02', start: 21.6, end: 24.0, text: 'Khép lại phép vi phân một biến, ta trượt ngang sang trường lưu chất hai chiều.'.normalize('NFC') },

  { id: 'beat_11', chapter: 'ch_03', start: 24.0, end: 26.4, text: 'Tại vùng không gian thứ ba, trường véctơ xoáy phô bày mật độ xoáy đơn sắc chuẩn xác.'.normalize('NFC') },
  { id: 'beat_12', chapter: 'ch_03', start: 26.4, end: 29.0, text: 'Bộ tích phân Runge-Kutta bậc bốn vẽ nên các đường sức khép kín quanh tâm xoáy.'.normalize('NFC') },
  { id: 'beat_13', chapter: 'ch_03', start: 29.0, end: 31.4, text: 'Song song đó, đường tròn cơ sở biến hình liên tục thành rô-to bốn thùy cân đối.'.normalize('NFC') },
  { id: 'beat_14', chapter: 'ch_03', start: 31.4, end: 33.8, text: 'Chu tuyến tiếp tục uốn lượn sang đường bao sóng tiếp tuyến khi pha dòng chảy dịch chuyển.'.normalize('NFC') },
  { id: 'beat_15', chapter: 'ch_03', start: 33.8, end: 36.0, text: 'Toán tử xoáy nabla nhân có hướng kết nối trực tiếp tốc độ biến thiên theo hai trục.'.normalize('NFC') },

  { id: 'beat_16', chapter: 'ch_04', start: 36.0, end: 38.6, text: 'Đưa giải tích vào máy tính, phép sai phân tiến ban đầu chỉ đạt độ chính xác bậc một.'.normalize('NFC') },
  { id: 'beat_17', chapter: 'ch_04', start: 38.6, end: 41.2, text: 'Thuật toán Patience Diff đối chiếu mã nguồn, chuyển sang sai phân trung tâm đối xứng bậc hai.'.normalize('NFC') },
  { id: 'beat_18', chapter: 'ch_04', start: 41.2, end: 43.6, text: 'Nhân vật diễn hoạt ở nhịp 12 khung hình trên giây nhún đà và bật nhảy parabol.'.normalize('NFC') },
  { id: 'beat_19', chapter: 'ch_04', start: 43.6, end: 45.8, text: 'Cú tiếp đất nén giãn và đóng băng hai khung hình nhấn mạnh công thức sai số bình phương.'.normalize('NFC') },
  { id: 'beat_20', chapter: 'ch_04', start: 45.8, end: 48.0, text: 'Khối mã ổn định cùng nhân vật dẫn đường tiến vào vùng hợp nhất cuối cùng.'.normalize('NFC') },

  { id: 'beat_21', chapter: 'ch_05', start: 48.0, end: 50.4, text: 'Từ nghịch lý 0/0 ban đầu, mọi khái niệm hội tụ tại trạm hợp nhất tri thức.'.normalize('NFC') },
  { id: 'beat_22', chapter: 'ch_05', start: 50.4, end: 53.6, text: 'Đạo hàm giải tích, độ xoáy trường véctơ và sai phân số hòa thành một phương trình thống nhất.'.normalize('NFC') },
  { id: 'beat_23', chapter: 'ch_05', start: 53.6, end: 56.8, text: 'Máy quay lùi ra toàn cảnh logarit, thu trọn năm vùng không gian hình chữ chi trên một mặt phẳng.'.normalize('NFC') },
  { id: 'beat_24', chapter: 'ch_05', start: 56.8, end: 60.0, text: 'Một tấm bản đồ toán học liền mạch, xác định từng khung hình và đồng bộ trọn vẹn âm thanh.'.normalize('NFC') },
];

const CAMERA_WAYPOINTS = [
  { id: 'wp_01', at: 0.0, flightDuration: 0.0, dwellDuration: 10.85, x: -2560, y: -750, zoom: 1.0, dwellZoomDelta: 0.04, driftAmp: 4.5, driftSpeed: 0.42 },
  { id: 'wp_02', at: 10.85, flightDuration: 0.65, dwellDuration: 11.85, x: 0, y: -750, zoom: 1.0, dwellZoomDelta: 0.0, pathArc: -120, driftAmp: 3.5, driftSpeed: 0.42, sfx: 'whooshSharp' },
  { id: 'wp_03', at: 23.35, flightDuration: 0.65, dwellDuration: 11.30, x: 2560, y: -750, zoom: 1.02, dwellZoomDelta: 0.03, pathArc: 120, driftAmp: 4.5, driftSpeed: 0.42, sfx: 'whoosh' },
  { id: 'wp_04', at: 35.30, flightDuration: 0.70, dwellDuration: 11.30, x: 1280, y: 750, zoom: 1.0, dwellZoomDelta: 0.03, pathArc: 150, driftAmp: 4.5, driftSpeed: 0.42, sfx: 'whooshSharp' },
  { id: 'wp_05', at: 47.30, flightDuration: 0.70, dwellDuration: 5.50, x: -1280, y: 750, zoom: 1.0, dwellZoomDelta: 0.04, pathArc: -120, driftAmp: 4.5, driftSpeed: 0.42, sfx: 'whoosh' },
  { id: 'wp_06_overview', at: 53.50, flightDuration: 1.80, dwellDuration: 4.70, x: 0, y: 0, zoom: 0.235, dwellZoomDelta: -0.025, pathArc: 90, driftAmp: 4.5, driftSpeed: 0.42, sfx: 'whoosh' },
];

function buildPolarContourPath(radiusFn, opts = {}) {
  const count = opts.count ?? 72;
  const pts = [];
  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2;
    const r = radiusFn(theta);
    pts.push({ x: r * Math.cos(theta), y: r * Math.sin(theta) });
  }
  return VectorPath.fromPoints(pts, {
    closed: true,
    stroke: opts.stroke ?? PALETTE.accentAmber,
    strokeWidth: opts.strokeWidth ?? 3.5,
    fill: opts.fill ?? PALETTE.accentAmberGlow,
    fillOpacity: opts.fillOpacity ?? 0.22,
  });
}

function buildFallbackWordTimings(text, durationSec) {
  const words = String(text ?? '').normalize('NFC').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const step = Math.max(0.04, durationSec / words.length);
  return words.map((word, idx) => ({
    word,
    start: Number((idx * step).toFixed(4)),
    end: Number(((idx + 1) * step).toFixed(4)),
  }));
}

/**
 * Schedule continuous 2D spatial camera flights with logarithmic zoom,
 * quadratic Bezier pan arcs, and subtle deterministic dwell breathing.
 */
function scheduleSpatialCameraJourney(timeline, camera, waypoints) {
  let prev = {
    x: waypoints[0].x,
    y: waypoints[0].y,
    zoom: waypoints[0].zoom,
    driftAmp: waypoints[0].driftAmp ?? 4.5,
    driftSpeed: waypoints[0].driftSpeed ?? 0.42,
  };

  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i];
    const flightDur = Math.max(0, wp.flightDuration ?? 0);
    const dwellDur = Math.max(0, wp.dwellDuration ?? 0);
    const startX = prev.x;
    const startY = prev.y;
    const startZoom = prev.zoom;
    const targetZoom = wp.zoom;
    const easeFn = resolveEasing(wp.ease ?? 'power3.inOut');
    const arc = wp.pathArc ?? 0;

    if (flightDur > 0.001) {
      const dx = wp.x - startX;
      const dy = wp.y - startY;
      const dist = Math.hypot(dx, dy);
      const nx = dist > 1 ? -dy / dist : 0;
      const ny = dist > 1 ? dx / dist : 0;
      const ctrlX = (startX + wp.x) * 0.5 + arc * nx;
      const ctrlY = (startY + wp.y) * 0.5 + arc * ny;
      const lnZ0 = Math.log(Math.max(0.05, startZoom));
      const lnZ1 = Math.log(Math.max(0.05, targetZoom));

      timeline.action(
        wp.at,
        flightDur,
        (rawP) => {
          const e = easeFn(clamp(rawP, 0, 1));
          const omt = 1 - e;
          camera.x = omt * omt * startX + 2 * omt * e * ctrlX + e * e * wp.x;
          camera.y = omt * omt * startY + 2 * omt * e * ctrlY + e * e * wp.y;
          camera.zoom = Math.exp(lerp(lnZ0, lnZ1, e));
          camera.driftAmp = (wp.driftAmp ?? 4.5) * Math.max(0, 1 - Math.sin(Math.PI * rawP));
          camera.driftSpeed = wp.driftSpeed ?? 0.42;
        },
        {
          target: camera,
          persist: true,
          advance: false,
          ease: 'linear',
          sfx: wp.sfx ?? undefined,
          label: `${wp.id}_flight`,
        },
      );
    }

    const dwellStart = wp.at + flightDur;
    const endZoom = targetZoom * (1 + (wp.dwellZoomDelta ?? 0));
    if (dwellDur > 0.001) {
      const lnD0 = Math.log(Math.max(0.05, targetZoom));
      const lnD1 = Math.log(Math.max(0.05, endZoom));
      timeline.action(
        dwellStart,
        dwellDur,
        (rawP) => {
          camera.x = wp.x;
          camera.y = wp.y;
          camera.zoom = Math.exp(lerp(lnD0, lnD1, clamp(rawP, 0, 1)));
          camera.driftAmp = wp.driftAmp ?? 4.5;
          camera.driftSpeed = wp.driftSpeed ?? 0.42;
        },
        {
          target: camera,
          persist: true,
          advance: false,
          ease: 'linear',
          label: `${wp.id}_dwell`,
        },
      );
    }

    prev = {
      x: wp.x,
      y: wp.y,
      zoom: endZoom,
      driftAmp: wp.driftAmp ?? 4.5,
      driftSpeed: wp.driftSpeed ?? 0.42,
    };
  }
}

export async function setup(ctx) {
  const { stage, timeline, audio, props } = ctx;

  // Global broadcast audio mastering configuration
  timeline.autoSpatialPan = true;
  timeline.maxAutoPan = 0.72;
  timeline.setReverb('room');
  timeline.loadBeats(VOICE_BEATS, CHAPTERS);

  // Initial camera parked cleanly on Zone 1 before baking
  stage.camera.x = -2560;
  stage.camera.y = -750;
  stage.camera.zoom = 1.0;
  stage.camera.driftAmp = 4.5;
  stage.camera.driftSpeed = 0.42;

  // Persistent HUD TimelineRuler (y: 948..1080 screen space, #EAB308 accent)
  const ruler = new TimelineRuler({
    id: 'w4_ruler',
    chapters: CHAPTERS,
    duration: 60.0,
    width: LAYOUT.width,
    height: LAYOUT.rulerHeight,
    accentColor: PALETTE.accentAmber,
  });
  stage.addHud(ruler);

  // -------------------------------------------------------------------------
  // Voiceover Synthesis (privacy-safe MockSilentVoiceAdapter by default)
  // -------------------------------------------------------------------------
  const useLocalVo = props?.useLocalVoiceover === true
    || (IS_NODE && process.env?.FREMION_USE_LOCAL_TTS === '1');
  const voAdapter = useLocalVo
    ? await loadLocalVoiceoverAdapter({ fallbackToMock: true })
    : new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });

  let voiceoverDir = props?.voiceoverDir ?? '';
  if (IS_NODE && !voiceoverDir) {
    const [osMod, pathMod, fsMod] = await Promise.all([
      import('node:os'),
      import('node:path'),
      import('node:fs/promises'),
    ]);
    voiceoverDir = pathMod.join(osMod.tmpdir(), 'fremion-wave4-cinema-vo');
    await fsMod.mkdir(voiceoverDir, { recursive: true });
  }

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
      : buildFallbackWordTimings(vb.text, res.durationSec);
    timeline.addVoice({
      beatId: vb.id,
      time: vb.start,
      adapterResult: { ...res, wordTimings },
      wordTimings,
      durationSec: res.durationSec,
      volume: 0.85,
      text: vb.text,
    });
  }

  // Subtle ducked ambient bed
  const bgmTrack = {
    time: 0,
    audioPath: BGM_AMBIENT_PATH,
    volume: 0.14,
    duckTo: 0.28,
    loop: true,
    fadeIn: 0.8,
    fadeOut: 1.2,
    end: 60.0,
  };
  if (audio && typeof audio.addBgm === 'function') {
    audio.addBgm(bgmTrack);
  } else {
    timeline.addBgm(bgmTrack);
  }

  // -------------------------------------------------------------------------
  // Serpentine Route Connectors (Backdrop, revealed during 53.5s..60s overview)
  // -------------------------------------------------------------------------
  const routeSegments = [
    [SPATIAL_ZONES[0], SPATIAL_ZONES[1]],
    [SPATIAL_ZONES[1], SPATIAL_ZONES[2]],
    [SPATIAL_ZONES[2], SPATIAL_ZONES[3]],
    [SPATIAL_ZONES[3], SPATIAL_ZONES[4]],
  ];
  const serpentineRoute = new Group({
    id: 'w4_serpentine_route',
    opacity: 0,
    visible: false,
    meta: { isBackdrop: true, allowOverlap: true },
  });
  routeSegments.forEach(([a, b], idx) => {
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5 + (idx % 2 === 0 ? -120 : 120);
    const conn = new VectorPath({
      id: `w4_route_seg_${idx + 1}`,
      segments: [[
        { x: a.x, y: a.y },
        { x: lerp(a.x, mx, 0.7), y: lerp(a.y, my, 0.7) },
        { x: lerp(b.x, mx, 0.7), y: lerp(b.y, my, 0.7) },
        { x: b.x, y: b.y },
      ]],
      stroke: idx % 2 === 0 ? PALETTE.accentAmber : PALETTE.accentSlate,
      strokeWidth: 8,
      lineDash: [24, 18],
      drawProgress: 0,
      meta: { isBackdrop: true, allowOverlap: true },
    });
    serpentineRoute.add(conn);
  });
  stage.add(serpentineRoute);

  // Helper to create each zone Group + macro overview beacon
  const denseCloseUpNodes = [];
  const overviewBeacons = [];
  const createZoneGroup = (zoneDef) => {
    const grp = new Group({
      id: zoneDef.id,
      x: zoneDef.x,
      y: zoneDef.y,
      meta: { spatialZone: zoneDef.id },
    });
    const beaconTitle = new TextNode({
      id: `${zoneDef.id}_beacon`,
      text: zoneDef.label,
      x: 0,
      y: -155,
      fontSize: 64,
      fontWeight: 700,
      fontFamily: 'sans',
      color: PALETTE.inkPure,
      opacity: 0,
      visible: false,
      meta: { spatialZone: zoneDef.id },
    });
    const beaconBar = VectorPath.line(
      { x: -280, y: -90 },
      { x: 280, y: -90 },
      {
        id: `${zoneDef.id}_beacon_bar`,
        stroke: zoneDef.accent,
        strokeWidth: 10,
        opacity: 0,
        visible: false,
        meta: { spatialZone: zoneDef.id },
      },
    );
    grp.add(beaconTitle, beaconBar);
    overviewBeacons.push(beaconTitle, beaconBar);
    stage.add(grp);
    return grp;
  };

  // =========================================================================
  // ZONE 1 (-2560, -750) — Act I: Nghịch Lý 0/0 & Bút Mực Vector (0.0s–11.5s)
  // =========================================================================
  const zone1 = createZoneGroup(SPATIAL_ZONES[0]);
  const z1Kicker = new TextNode({
    id: 'z1_kicker',
    text: 'CHƯƠNG I · NGHỊCH LÝ VÔ CÙNG BÉ & BÚT MỰC VECTOR'.normalize('NFC'),
    x: 0,
    y: -405,
    fontSize: 16,
    fontWeight: 600,
    letterSpacing: 1.6,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    meta: { spatialZone: 'zone_01_paradox' },
  });
  const z1Title = new TextNode({
    id: 'z1_title',
    text: '1. Nghịch Lý 0/0 — Khi Khoảng Cách Tiến Về Không'.normalize('NFC'),
    x: 0,
    y: -352,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_01_paradox' },
  });
  const z1Tmath = new TransformMatchingMath({
    id: 'z1_tmath',
    x: -260,
    y: -70,
    fontSize: 40,
    color: PALETTE.inkPure,
    pathArc: 0.48,
    source: '\\frac{(x+h)^2 - x^2}{h} \\longrightarrow \\frac{0}{0}',
    target: '\\frac{2xh + h^2}{h} = 2x + h \\longrightarrow 2x',
    progress: 0,
    meta: { spatialZone: 'zone_01_paradox' },
  });
  const z1CrossOut = new CrossOut({
    id: 'z1_crossout',
    target: z1Tmath,
    followTarget: true,
    color: PALETTE.accentAmber,
    strokeWidth: 4,
    padding: 10,
    drawProgress: 0,
    opacity: 0,
    visible: false,
    meta: { spatialZone: 'zone_01_paradox', allowOverlap: true },
  });
  const z1Ink = new InkStroke({
    id: 'z1_ink',
    mode: 'ink',
    color: PALETTE.inkPure,
    size: 9,
    thinning: 0.58,
    wobble: 1.3,
    wobbleSeed: 401,
    drawProgress: 0,
    opacity: 0,
    points: [
      { x: -490, y: 45, pressure: 0.35 },
      { x: -340, y: 52, pressure: 0.72 },
      { x: -180, y: 44, pressure: 0.9 },
      { x: -30, y: 48, pressure: 0.45 },
    ],
    meta: { spatialZone: 'zone_01_paradox' },
  });
  const z1Highlighter = new InkStroke({
    id: 'z1_highlighter',
    mode: 'highlighter',
    color: PALETTE.accentAmber,
    size: 28,
    opacity: 0,
    drawProgress: 0,
    points: [
      { x: -145, y: -70 },
      { x: -55, y: -70 },
    ],
    meta: { spatialZone: 'zone_01_paradox', allowOverlap: true },
  });
  const z1Parabola = VectorPath.fromPoints(
    Array.from({ length: 41 }, (_, i) => {
      const u = (i / 40) * 2 - 1; // [-1, 1]
      return { x: 340 + u * 160, y: 40 - u * u * 150 };
    }),
    {
      id: 'z1_parabola',
      closed: false,
      stroke: PALETTE.accentSlate,
      strokeWidth: 3.2,
      drawProgress: 0,
      meta: { spatialZone: 'zone_01_paradox' },
    },
  );
  const z1Note = new TextNode({
    id: 'z1_note',
    text: 'Triệt tiêu nhân tử h trước khi lấy giới hạn h → 0 mở khóa đạo hàm 2x.'.normalize('NFC'),
    x: 0,
    y: 235,
    fontSize: 22,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    opacity: 0.9,
    meta: { spatialZone: 'zone_01_paradox' },
  });
  zone1.add(z1Kicker, z1Title, z1Tmath, z1CrossOut, z1Ink, z1Highlighter, z1Parabola, z1Note);
  denseCloseUpNodes.push(z1Kicker, z1Title, z1Tmath, z1Ink, z1Highlighter, z1Parabola, z1Note);

  // Screen-locked 2-frame ImpactFrameFX at t = 1.6s
  const z1Impact = new ImpactFrameFX({
    id: 'z1_impact',
    parallax: 0,
    startFrame: Math.round(1.6 * fps),
    durationFrames: 2,
    insetMargin: 6,
    rayCount: 32,
    innerRadius: 95,
    outerRadius: 1120,
    origin: { x: -260, y: -70 },
    invertFlashColor: PALETTE.inkPure,
    darkFlashColor: PALETTE.bg,
  });
  stage.add(z1Impact);
  scheduleImpactFrames(timeline, z1Impact, {
    at: 1.6,
    durationFrames: 2,
    hitStopFrames: 2,
    camera: stage.camera,
    trauma: 0.42,
    shakeDuration: 0.34,
    sfx: 'impact',
  });

  const z1Flash = showPassingFlash(timeline, z1Parabola, {
    id: 'z1_flash',
    at: 8.6,
    duration: 2.1,
    color: PALETTE.accentAmber,
    flashWidth: 0.24,
    strokeWidth: 6,
    glowBlur: 10,
    sfx: 'whooshSharp',
    advance: false,
  });
  z1Flash.meta.spatialZone = 'zone_01_paradox';
  zone1.add(z1Flash);

  // =========================================================================
  // ZONE 2 (0, -750) — Act II: Tiếp Tuyến Tức Thời & Kính Lúp (11.5s–24.0s)
  // =========================================================================
  const zone2 = createZoneGroup(SPATIAL_ZONES[1]);
  const z2CanvasLayer = new Group({
    id: 'z2_canvas_layer',
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2Kicker = new TextNode({
    id: 'z2_kicker',
    text: 'CHƯƠNG II · TIẾP TUYẾN TỨC THỜI & KÍNH LÚP VI PHÂN'.normalize('NFC'),
    x: 0,
    y: -405,
    fontSize: 16,
    fontWeight: 600,
    letterSpacing: 1.6,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2Title = new TextNode({
    id: 'z2_title',
    text: '2. Cát Tuyến Hội Tụ Tiếp Tuyến Tại x = 1,2'.normalize('NFC'),
    x: 0,
    y: -352,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2Axes = new Axes({
    id: 'z2_axes',
    x: -240,
    y: 20,
    width: 680,
    height: 430,
    xRange: [-0.4, 2.5, 0.5],
    yRange: [-0.4, 5.2, 1],
    showGrid: true,
    axisColor: PALETTE.inkMuted,
    tickColor: PALETTE.inkDim,
    labelColor: PALETTE.inkMuted,
    gridColor: PALETTE.inkFaint,
    xLabel: 'x'.normalize('NFC'),
    yLabel: 'y = x²'.normalize('NFC'),
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2Curve = z2Axes.plot((x) => x * x, {
    id: 'z2_curve',
    stroke: PALETTE.accentSlate,
    strokeWidth: 3.2,
    samples: 180,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2Area = z2Axes.areaUnderCurve((x) => x * x, 0, 1.2, {
    id: 'z2_area',
    fill: PALETTE.accentSlateGlow,
    fillOpacity: 0.28,
    meta: { spatialZone: 'zone_02_tangent' },
  });

  const xAnchor = 1.2;
  const yAnchor = xAnchor * xAnchor;
  const secantEndpoints = (hVal) => {
    const x2 = xAnchor + hVal;
    const slope = (x2 * x2 - yAnchor) / hVal;
    const xA = 0.25;
    const xB = 2.15;
    const pA = z2Axes.c2p(xA, yAnchor + slope * (xA - xAnchor));
    const pB = z2Axes.c2p(xB, yAnchor + slope * (xB - xAnchor));
    return { pA, pB, pQ: z2Axes.c2p(x2, x2 * x2) };
  };
  const initSec = secantEndpoints(0.95);
  const z2Secant = VectorPath.line(initSec.pA, initSec.pB, {
    id: 'z2_secant',
    stroke: PALETTE.accentAmber,
    strokeWidth: 2.6,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const pAnchorLocal = z2Axes.c2p(xAnchor, yAnchor);
  const z2DotP = VectorPath.circle(0, 0, 5.5, {
    id: 'z2_dot_p',
    x: pAnchorLocal.x,
    y: pAnchorLocal.y,
    fill: PALETTE.accentAmber,
    stroke: PALETTE.inkPure,
    strokeWidth: 1.5,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2DotQ = VectorPath.circle(0, 0, 5, {
    id: 'z2_dot_q',
    x: initSec.pQ.x,
    y: initSec.pQ.y,
    fill: PALETTE.accentSlate,
    stroke: PALETTE.inkPure,
    strokeWidth: 1.5,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  z2Axes.add(z2Secant, z2DotP, z2DotQ);

  const z2Eq = new MathExpr({
    id: 'z2_eq',
    x: 410,
    y: 145,
    fontSize: 29,
    latex: "f'(1.2) = \\lim_{h \\to 0} \\frac{(1.2+h)^2 - 1.2^2}{h} = 2.4",
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  const z2Note = new TextNode({
    id: 'z2_note',
    text: 'ZoomedLens 2,8× phóng đại điểm tiếp xúc (1,2; 1,44)'.normalize('NFC'),
    x: 410,
    y: 245,
    fontSize: 20,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    meta: { spatialZone: 'zone_02_tangent' },
  });

  z2CanvasLayer.add(z2Axes);
  zone2.add(z2Kicker, z2Title, z2CanvasLayer, z2Eq, z2Note);
  denseCloseUpNodes.push(z2Kicker, z2Title, z2Axes, z2Curve, z2Area, z2Secant, z2DotP, z2DotQ, z2Eq, z2Note);

  // World-space ZoomedLens mounted on stage.root (parallax: 1, camera zoom: 1.0 during inspection)
  const lensSourceWorld = z2Axes.c2pWorld(1.2, 1.44);
  const z2Lens = new ZoomedLens({
    id: 'z2_lens',
    parallax: 1,
    x: SPATIAL_ZONES[1].x + 410,
    y: SPATIAL_ZONES[1].y - 65,
    width: 380,
    height: 240,
    shape: 'rounded',
    borderRadius: 16,
    magnification: 2.8,
    sourceX: lensSourceWorld.x,
    sourceY: lensSourceWorld.y,
    sourceNodes: [z2CanvasLayer],
    borderColor: PALETTE.accentAmber,
    reticleColor: PALETTE.accentAmber,
    borderWidth: 2,
    fillBg: PALETTE.bg,
    showReticle: true,
    showTether: true,
    opacity: 0,
    visible: false,
    meta: { spatialZone: 'zone_02_tangent' },
  });
  stage.add(z2Lens);

  // =========================================================================
  // ZONE 3 (+2560, -750) — Act III: Trường Xoáy & MorphShape (24.0s–36.0s)
  // =========================================================================
  const zone3 = createZoneGroup(SPATIAL_ZONES[2]);
  const z3Kicker = new TextNode({
    id: 'z3_kicker',
    text: 'CHƯƠNG III · TRƯỜNG VÉCTƠ XOÁY & BIẾN HÌNH CONTOUR'.normalize('NFC'),
    x: 0,
    y: -405,
    fontSize: 16,
    fontWeight: 600,
    letterSpacing: 1.6,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    meta: { spatialZone: 'zone_03_curl' },
  });
  const z3Title = new TextNode({
    id: 'z3_title',
    text: '3. Độ Xoáy Trường Lưu Chất & Đẳng Cấu Hình Học'.normalize('NFC'),
    x: 0,
    y: -352,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_03_curl' },
  });
  const z3Vfield = new VectorField2D({
    id: 'z3_vfield',
    x: -240,
    y: 15,
    width: 680,
    height: 430,
    xRange: [-3.2, 3.2],
    yRange: [-2.0, 2.0],
    fn: (vx, vy, t) => ({
      vx: -vy + 0.18 * Math.sin(vx + t * 1.2),
      vy: vx - 0.18 * Math.cos(vy - t * 1.2),
    }),
    cols: 15,
    rows: 9,
    backdropMode: 'curl',
    monochromeBackdrop: true,
    backdropOpacity: 0.34,
    arrowColor: PALETTE.ink,
    arrowWeakColor: PALETTE.inkDim,
    streamColor: PALETTE.accentSlate,
    streamStrokeWidth: 2.1,
    streamGridCols: 7,
    streamGridRows: 5,
    streamProgress: 0,
    streamPhase: 0,
    meta: { spatialZone: 'zone_03_curl' },
  });

  const circleContour = buildPolarContourPath(() => 108);
  const rotorContour = buildPolarContourPath((th) => 92 + 32 * Math.cos(4 * th));
  const waveContour = buildPolarContourPath((th) => 94 + 24 * Math.sin(2 * th) + 15 * Math.cos(6 * th));

  const z3Morph = new MorphShape({
    id: 'z3_morph',
    x: 390,
    y: -55,
    from: circleContour,
    samples: 128,
    smooth: true,
    stroke: PALETTE.accentAmber,
    strokeWidth: 3.5,
    fill: PALETTE.accentAmberGlow,
    fillOpacity: 0.22,
    meta: { spatialZone: 'zone_03_curl' },
  });
  const z3Eq = new MathExpr({
    id: 'z3_eq',
    x: 380,
    y: 165,
    fontSize: 28,
    latex: '\\nabla \\times \\vec{F} = \\left(\\frac{\\partial F_y}{\\partial x} - \\frac{\\partial F_x}{\\partial y}\\right)\\hat{k}',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_03_curl' },
  });
  const z3Note = new TextNode({
    id: 'z3_note',
    text: 'Đường sức RK4 & biến hình Flubber'.normalize('NFC'),
    x: 380,
    y: 255,
    fontSize: 20,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    meta: { spatialZone: 'zone_03_curl' },
  });
  zone3.add(z3Kicker, z3Title, z3Vfield, z3Morph, z3Eq, z3Note);
  denseCloseUpNodes.push(z3Kicker, z3Title, z3Vfield, z3Morph, z3Eq, z3Note);

  z3Morph.morphTo(timeline, rotorContour, { at: 28.4, duration: 2.3, ease: 'power3.inOut', sfx: 'whoosh', advance: false });
  z3Morph.morphTo(timeline, waveContour, { at: 31.4, duration: 2.3, ease: 'power3.inOut', sfx: 'spark', advance: false });

  // =========================================================================
  // ZONE 4 (+1280, +750) — Act IV: CodeBlock Diff & 12fps Rig (36.0s–48.0s)
  // =========================================================================
  const zone4 = createZoneGroup(SPATIAL_ZONES[3]);
  const z4Kicker = new TextNode({
    id: 'z4_kicker',
    text: 'CHƯƠNG IV · THUẬT TOÁN SAI PHÂN & DIỄN HOẠT 12FPS'.normalize('NFC'),
    x: 0,
    y: -405,
    fontSize: 16,
    fontWeight: 600,
    letterSpacing: 1.6,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    meta: { spatialZone: 'zone_04_code' },
  });
  const z4Title = new TextNode({
    id: 'z4_title',
    text: '4. Patience Diff O(h²) & Chuyển Động Bước 12fps'.normalize('NFC'),
    x: 0,
    y: -352,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_04_code' },
  });

  const codeForward = [
    '// Sai phân tiến bậc một: sai số O(h)',
    'function daoHam(f, x, h = 1e-4) {',
    '  return (f(x + h) - f(x)) / h;',
    '}',
  ].join('\n').normalize('NFC');
  const codeCentral = [
    '// Sai phân trung tâm đối xứng: sai số O(h²)',
    'function daoHam(f, x, h = 1e-4) {',
    '  return (f(x + h) - f(x - h)) / (2 * h);',
    '}',
  ].join('\n').normalize('NFC');

  const z4CodeTheme = {
    ...CODE_THEMES.obsidianAmber,
    diffAddColor: PALETTE.accentSlate,
    diffDelColor: PALETTE.inkMuted,
  };

  const z4Code = new CodeBlock({
    id: 'z4_code',
    x: -210,
    y: 5,
    width: 760,
    language: 'js',
    code: codeForward,
    theme: z4CodeTheme,
    fontSize: 21,
    lineHeight: 1.55,
    padding: 26,
    focusLines: [2, 3],
    revealProgress: 0,
    meta: { spatialZone: 'zone_04_code' },
  });
  const z4Eq = new MathExpr({
    id: 'z4_eq',
    x: -210,
    y: 195,
    fontSize: 30,
    latex: 'D_h f(x) = \\frac{f(x+h) - f(x-h)}{2h} + \\mathcal{O}(h^2)',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_04_code' },
  });
  const z4Rig = new StickCharacterRig({
    id: 'z4_rig',
    x: 540,
    y: 115,
    height: 210,
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    fpsStep: 12,
    pose: 'idle',
    meta: { spatialZone: 'zone_04_code' },
  });
  const z4RigBlur = new ShutterMotionBlur({
    id: 'z4_rig_blur',
    timeline,
    shutterAngle: 180,
    samples: 7,
    mode: 'accumulation',
    meta: { spatialZone: 'zone_04_code' },
  });
  z4RigBlur.add(z4Rig);

  const z4Note = new TextNode({
    id: 'z4_note',
    text: 'Nhân vật 12fps trong ShutterMotionBlur 180°'.normalize('NFC'),
    x: 380,
    y: 260,
    fontSize: 19,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    meta: { spatialZone: 'zone_04_code' },
  });
  zone4.add(z4Kicker, z4Title, z4Code, z4Eq, z4RigBlur, z4Note);
  denseCloseUpNodes.push(z4Kicker, z4Title, z4Code, z4Eq, z4Note);

  z4Code.morphTo(timeline, codeCentral, {
    at: 39.2,
    duration: 1.9,
    ease: 'power3.inOut',
    sfx: 'relay',
    advance: false,
  });
  z4Rig.jumpTo(timeline, { x: 325, y: 115 }, {
    at: 42.5,
    duration: 1.05,
    arcHeight: 125,
    hitStopFrames: 2,
    sfx: 'whooshSharp',
    landSfx: 'impact',
    advance: false,
  });

  // =========================================================================
  // ZONE 5 (-1280, +750) — Act V: Hợp Nhất & Toàn Cảnh (48.0s–60.0s)
  // =========================================================================
  const zone5 = createZoneGroup(SPATIAL_ZONES[4]);
  const z5IntroCard = new Group({
    id: 'z5_intro_card',
    meta: { spatialZone: 'zone_05_finale' },
  });
  const z5IntroLabel = new TextNode({
    id: 'z5_intro_label',
    text: 'CHƯƠNG V · HỢP NHẤT GIẢI TÍCH & KHÔNG GIAN'.normalize('NFC'),
    x: 0,
    y: -210,
    fontSize: 28,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.accentAmber,
    meta: { spatialZone: 'zone_05_finale' },
  });
  z5IntroCard.add(z5IntroLabel);

  const z5MainGroup = new Group({
    id: 'z5_main_group',
    meta: { spatialZone: 'zone_05_finale' },
  });
  const z5Kicker = new TextNode({
    id: 'z5_kicker',
    text: 'CHƯƠNG V · HỢP NHẤT ĐẠO HÀM · ĐỘ XOÁY · SAI PHÂN'.normalize('NFC'),
    x: 0,
    y: -405,
    fontSize: 16,
    fontWeight: 600,
    letterSpacing: 1.6,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    meta: { spatialZone: 'zone_05_finale' },
  });
  const z5Title = new TextNode({
    id: 'z5_title',
    text: '5. Một Ngôn Ngữ Hình Học Chung Từ 0/0 Đến Mã Nguồn'.normalize('NFC'),
    x: 0,
    y: -352,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_05_finale' },
  });
  const z5Tmath = new TransformMatchingMath({
    id: 'z5_tmath',
    x: 0,
    y: -25,
    fontSize: 40,
    color: PALETTE.inkPure,
    pathArc: 0.42,
    source: '\\lim_{h \\to 0} \\frac{f(x+h)-f(x)}{h} \\;\\leftrightarrow\\; \\nabla \\times \\vec{F}',
    target: "f'(x) \\;=\\; \\frac{f(x+h)-f(x-h)}{2h} + \\mathcal{O}(h^2)",
    progress: 0,
    meta: { spatialZone: 'zone_05_finale' },
  });
  const z5Particles = new Particles({
    id: 'z5_particles',
    mode: 'sparks',
    count: 140,
    seed: 4050,
    x: 0,
    y: -25,
    width: 1200,
    height: 540,
    color: PALETTE.accentAmber,
    minRadius: 1.5,
    maxRadius: 3.6,
    speed: 310,
    gravity: 95,
    drag: 1.9,
    burstAt: 51.8,
    duration: 2.2,
    meta: { allowOverlap: true, spatialZone: 'zone_05_finale' },
  });
  const z5Note = new TextNode({
    id: 'z5_note',
    text: 'Năm chương liên kết trên một mặt phẳng 2D — sẵn sàng thu phóng toàn cảnh.'.normalize('NFC'),
    x: 0,
    y: 175,
    fontSize: 22,
    fontWeight: 500,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    meta: { spatialZone: 'zone_05_finale' },
  });
  z5MainGroup.add(z5Kicker, z5Title, z5Tmath, z5Particles, z5Note);
  zone5.add(z5IntroCard, z5MainGroup);
  denseCloseUpNodes.push(z5IntroLabel, z5Kicker, z5Title, z5Tmath, z5Note);

  // Internal TransitionSeries inside Zone 5 ONLY (never hides Zone 4!)
  const act5Series = ctx.createTransitionSeries({
    startFrame: Math.round(47.2 * fps),
    name: 'act5_bridge',
  });
  act5Series.add({ durationInFrames: 68, node: z5IntroCard });
  act5Series.add({
    durationInFrames: 724,
    node: z5MainGroup,
    transition: {
      type: 'zoomThrough',
      durationInFrames: 24,
      zoomScale: 1.24,
      ease: 'power3.inOut',
      sfx: 'chime',
    },
  });

  // =========================================================================
  // Continuous CameraJourney & Voice-Locked Generator Choreography
  // =========================================================================
  scheduleSpatialCameraJourney(timeline, stage.camera, CAMERA_WAYPOINTS);

  timeline.choreograph(function* (c) {
    // --- Zone 1: 0/0 Paradox, InkStroke, Highlighter ---
    yield c.waitUntil('0/0', { beatId: 'beat_01', source: 'voice' });
    yield c.all(
      c.set(z1CrossOut, { visible: true, opacity: 1 }),
      c.to(z1CrossOut, { drawProgress: 1 }, { duration: 0.55, ease: 'power3.out', sfx: 'subDrop' }),
      c.to(z1Parabola, { drawProgress: 1 }, { duration: 1.4, ease: 'power2.inOut' }),
    );

    yield c.waitUntil('khai triển', { beatId: 'beat_02', source: 'voice' });
    yield c.all(
      c.to(z1CrossOut, { opacity: 0 }, { duration: 0.35, ease: 'power2.out' }),
      c.to(z1Tmath, { progress: 1 }, { duration: 2.4, ease: 'power3.inOut', sfx: 'whoosh' }),
    );
    yield c.set(z1CrossOut, { visible: false });

    yield c.waitUntil('2x', { beatId: 'beat_03', source: 'voice' });
    yield c.all(
      c.set(z1Ink, { opacity: 1 }),
      c.to(z1Ink, { drawProgress: 1 }, { duration: 0.9, ease: 'power3.out', sfx: 'penSweep' }),
    );

    yield c.waitUntil('dạ quang', { beatId: 'beat_04', source: 'voice' });
    yield c.all(
      c.set(z1Highlighter, { opacity: 0.34 }),
      c.to(z1Highlighter, { drawProgress: 1 }, { duration: 0.85, ease: 'power2.out', sfx: 'highlighter' }),
      c.sfx('shutterSnap', { offset: 0.7 }),
    );
    yield c.sfx('chime', { at: 10.6, volume: 0.65 });

    // --- Zone 2: Axes Secant -> Tangent & ZoomedLens ---
    yield c.waitUntil('parabol', { beatId: 'beat_07', source: 'voice' });
    yield c.all(
      c.action(
        13.5,
        6.2,
        (p) => {
          const hVal = lerp(0.95, 0.008, p);
          const { pA, pB, pQ } = secantEndpoints(hVal);
          z2Secant.segments = [[
            pA,
            { x: lerp(pA.x, pB.x, 1 / 3), y: lerp(pA.y, pB.y, 1 / 3) },
            { x: lerp(pA.x, pB.x, 2 / 3), y: lerp(pA.y, pB.y, 2 / 3) },
            pB,
          ]];
          z2DotQ.x = pQ.x;
          z2DotQ.y = pQ.y;
          z2DotQ.opacity = hVal < 0.05 ? clamp((hVal - 0.008) / 0.042, 0, 1) : 1;
        },
        { target: z2Secant, persist: true, ease: 'power3.inOut' },
      ),
      c.sequence(
        0.35,
        c.sfx('tick', { volume: 0.45, pitch: 0.95 }),
        c.sfx('tick', { volume: 0.48, pitch: 1.02 }),
        c.sfx('tick', { volume: 0.52, pitch: 1.10 }),
      ),
    );

    yield c.waitUntil('ZoomedLens', { beatId: 'beat_08', source: 'voice' });
    yield c.all(
      c.set(z2Lens, { visible: true }),
      c.to(z2Lens, { opacity: 1 }, { duration: 0.6, ease: 'power2.out', sfx: 'shutterSnap' }),
    );

    yield c.waitUntil('2,4', { beatId: 'beat_09', source: 'voice' });
    yield c.all(
      c.sfx('pen', { volume: 0.6 }),
      c.sfx('uiConfirm', { offset: 0.4, volume: 0.6 }),
      c.sfx('chime', { offset: 1.1, volume: 0.65 }),
    );
    yield c.to(z2Lens, { opacity: 0 }, { at: 23.0, duration: 0.5, ease: 'power2.in' });
    yield c.set(z2Lens, { visible: false }, { at: 23.52 });

    // --- Zone 3: VectorField2D Curl + MorphShape ---
    yield c.waitUntil('xoáy', { beatId: 'beat_11', source: 'voice' });
    yield c.all(
      c.sfx('riser', { volume: 0.55 }),
      c.to(z3Vfield, { streamProgress: 1 }, { duration: 3.1, ease: 'power2.inOut', sfx: 'tensionPulse' }),
    );

    yield c.waitUntil('dòng chảy', { beatId: 'beat_14', source: 'voice' });
    yield c.all(
      c.to(z3Vfield, { streamPhase: 2.0 }, { duration: 3.6, ease: 'linear' }),
      c.sfx('ping', { offset: 1.4, volume: 0.6 }),
    );

    // --- Zone 4: CodeBlock Reveal + 12fps Character Cadence ---
    yield c.waitUntil('sai phân', { beatId: 'beat_16', source: 'voice' });
    yield c.all(
      c.to(z4Code, { revealProgress: 1 }, { duration: 1.6, ease: 'power2.out' }),
      c.sequence(
        0.18,
        c.sfx('typewriter', { volume: 0.42, pitch: 0.96 }),
        c.sfx('typewriter', { volume: 0.44, pitch: 1.02 }),
        c.sfx('typewriter', { volume: 0.46, pitch: 1.08 }),
        c.sfx('latch', { volume: 0.55 }),
      ),
    );

    yield c.waitUntil('12', { beatId: 'beat_18', source: 'voice' });
    yield c.sfx('uiConfirm', { at: 44.2, volume: 0.62 });
    yield c.action(
      44.4,
      3.0,
      (p) => {
        z4Rig.setPose(p < 0.6 ? 'point' : 'idle');
      },
      { target: z4Rig, persist: true, ease: 'linear' },
    );

    // --- Zone 5: Final Unification + Macro Pullback ---
    yield c.waitUntil('hợp nhất', { beatId: 'beat_21', source: 'voice' });
    yield c.to(z5Tmath, { progress: 1 }, { at: 49.4, duration: 2.4, ease: 'power3.inOut', sfx: 'spark' });
    yield c.sfx('chime', { at: 51.85, volume: 0.72 });

    yield c.waitUntil('toàn cảnh', { beatId: 'beat_23', source: 'voice' });
    // Smoothly cross-dim departing/arriving zones during the 4 inter-zone flights so no partial border clip occurs
    yield c.all(
      // Flight 1 -> 2 (10.85..11.50)
      c.to(zone1, { opacity: 0.12 }, { at: 10.85, duration: 0.15, ease: 'power2.out' }),
      c.set(zone2, { opacity: 0.12 }, { at: 10.85 }),
      c.to(zone2, { opacity: 1 }, { at: 11.30, duration: 0.20, ease: 'power2.out' }),
      // Flight 2 -> 3 (23.35..24.00)
      c.to(zone2, { opacity: 0.12 }, { at: 23.35, duration: 0.15, ease: 'power2.out' }),
      c.set(zone3, { opacity: 0.12 }, { at: 23.35 }),
      c.to(zone3, { opacity: 1 }, { at: 23.80, duration: 0.20, ease: 'power2.out' }),
      // Flight 3 -> 4 (35.30..36.00)
      c.to(zone3, { opacity: 0.12 }, { at: 35.30, duration: 0.15, ease: 'power2.out' }),
      c.set(zone4, { opacity: 0.12 }, { at: 35.30 }),
      c.to(zone4, { opacity: 1 }, { at: 35.80, duration: 0.20, ease: 'power2.out' }),
      // Flight 4 -> 5 (47.30..48.00)
      c.to(zone4, { opacity: 0.12 }, { at: 47.30, duration: 0.15, ease: 'power2.out' }),
      c.set(zone5, { opacity: 0.12 }, { at: 47.30 }),
      c.to(zone5, { opacity: 1 }, { at: 47.80, duration: 0.20, ease: 'power2.out' }),
      // Macro pullback (53.30..55.80): restore all 5 zones with dimmed close-up details + crisp beacons
      c.set(serpentineRoute, { visible: true }, { at: 53.50 }),
      c.to(serpentineRoute, { opacity: 0.75 }, { at: 53.50, duration: 1.4, ease: 'power2.out', sfx: 'subDrop' }),
      ...serpentineRoute.children.map((seg, idx) =>
        c.to(seg, { drawProgress: 1 }, { at: 53.6 + idx * 0.4, duration: 1.2, ease: 'power2.inOut' }),
      ),
      ...denseCloseUpNodes.map((node) =>
        c.to(node, { opacity: 0.08 }, { at: 53.25, duration: 0.25, ease: 'power2.out' }),
      ),
      c.to(z4Rig, { opacity: 0.12 }, { at: 53.25, duration: 0.25, ease: 'power2.out' }),
      c.to(zone1, { opacity: 1 }, { at: 55.25, duration: 0.4, ease: 'power2.out' }),
      c.to(zone2, { opacity: 1 }, { at: 55.25, duration: 0.4, ease: 'power2.out' }),
      c.to(zone3, { opacity: 1 }, { at: 55.25, duration: 0.4, ease: 'power2.out' }),
      c.to(zone4, { opacity: 1 }, { at: 55.25, duration: 0.4, ease: 'power2.out' }),
      c.to(z4Rig, { opacity: 1 }, { at: 55.25, duration: 0.4, ease: 'power2.out' }),
      ...overviewBeacons.map((b) => c.set(b, { visible: true }, { at: 55.25 })),
      ...overviewBeacons.map((b) =>
        c.to(b, { opacity: 1 }, { at: 55.25, duration: 0.65, ease: 'power2.out' }),
      ),
    );
    yield c.sfx('chime', { at: 57.4, volume: 0.68 });
    yield c.sfx('ping', { at: 58.6, volume: 0.55 });
  }, { at: 0, advance: false });

  // Deterministic 2-frame hitStop on final spark peak at 51.8s
  hitStop(timeline, 2, { at: 51.8 });
}

export default { id, width, height, fps, durationInFrames, setup };
