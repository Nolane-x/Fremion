/**
 * Wave 7 Milestone 5 (W7-M5 / ADR-030) — 45-Second Flagship Bilingual Documentary Atlas Showcase
 * «Bản Đồ Thế Giới & Chủ Quyền Việt Nam»
 *
 * Pure browser-safe ESM (zero static `node:*`, `render/*`, or `studio/*` imports).
 * Integer-frame deterministic across 2,700 frames @ 1920x1080, 60fps.
 *
 * Acts:
 *   Act 1 (0s–11s)  : 3D Rotating Orthographic Globe (world-countries-50m.topojson),
 *                     curved graticules, outer-rim ticks, circular Node.clipShape aperture reveal,
 *                     rich-text TextNode, KaTeX great-circle formula in #fm-math-layer (with circular clipShape).
 *   Act 2 (11s–23s) : Natural Earth Asia-Pacific world map (centerLon: 108), animated SLERP routes,
 *                     linked VNM + Hoàng Sa + Trường Sa highlighting, scale bar & compass rose,
 *                     60fps Alan Becker stick narrator with footLock gesturing toward East Sea corridors.
 *   Act 3 (23s–36s) : High-detail vietnam-sovereignty-hd.topojson (1:10m mainland, 8-region choropleth,
 *                     Pole-of-Inaccessibility labels, rivers, cities, Phú Quốc & Côn Đảo),
 *                     dedicated zoomed Hoàng Sa (15) & Trường Sa (21) insets, deterministic flyTo() glide.
 *   Act 4 (36s–45s) : Editorial conclusion combining circular clipShape globe accent, rich-text Vietnamese summary,
 *                     CitationBadge (Natural Earth Public Domain · WGS-84), 60fps narrator closing gesture,
 *                     and smooth broadcast fade-out.
 */

import {
  PALETTE,
  LAYOUT,
  deriveSeed,
  lerp,
  VectorPath,
  TextNode,
  MathExpr,
  GeoMap2D,
  createVietnamSovereigntyInsets,
  StickCharacterRig,
  PoseActionLibrary,
  sequenceCharacterActions,
  EditorialCallout,
  CitationBadge,
  SourceWatermark,
  SubtitleTrack,
  TimelineRuler,
  MockSilentVoiceAdapter,
  autoSlackVoiceoverSchedule,
} from '../../src/index.js';

export const id = 'wave7-vietnam-world-atlas';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 2700;

export const INLINE_VTT = `WEBVTT

00:00:00.000 --> 00:00:02.600
<00:00:00.000>Từ <00:00:00.144>quỹ <00:00:00.289>đạo <00:00:00.433>không <00:00:00.578>gian, <00:00:00.722>phép <00:00:00.867>chiếu <00:00:01.011>trực <00:00:01.156>giao <00:00:01.300>ba <00:00:01.444>chiều <00:00:01.589>mở <00:00:01.733>ra <00:00:01.878>đường <00:00:02.022>chân <00:00:02.167>trời <00:00:02.311>Trái <00:00:02.456>Đất.

00:00:02.600 --> 00:00:05.800
<00:00:02.600>Địa <00:00:02.768>cầu <00:00:02.937>xoay <00:00:03.105>mượt <00:00:03.274>về <00:00:03.442>tọa <00:00:03.611>độ <00:00:03.779>108 <00:00:03.947>độ <00:00:04.116>Đông, <00:00:04.284>16 <00:00:04.453>độ <00:00:04.621>Bắc <00:00:04.789>hướng <00:00:04.958>thẳng <00:00:05.126>về <00:00:05.295>Biển <00:00:05.463>Đông <00:00:05.632>Việt <00:00:05.720>Nam.

00:00:05.800 --> 00:00:08.200
<00:00:05.800>Khoảng <00:00:05.941>cách <00:00:06.082>trắc <00:00:06.224>địa <00:00:06.365>trên <00:00:06.506>mặt <00:00:06.647>cầu <00:00:06.788>được <00:00:06.929>tính <00:00:07.071>chính <00:00:07.212>xác <00:00:07.353>bằng <00:00:07.494>công <00:00:07.635>thức <00:00:07.776>cung <00:00:07.918>tròn <00:00:08.059>lớn.

00:00:08.200 --> 00:00:11.000
<00:00:08.200>Mọi <00:00:08.375>đường <00:00:08.550>kinh <00:00:08.725>vĩ <00:00:08.900>tuyến <00:00:09.075>cong <00:00:09.250>đều <00:00:09.425>dựng <00:00:09.600>hoàn <00:00:09.775>toàn <00:00:09.950>ngoại <00:00:10.125>tuyến <00:00:10.300>từ <00:00:10.475>dữ <00:00:10.650>liệu <00:00:10.825>Natural <00:00:10.910>Earth.

00:00:11.000 --> 00:00:13.700
<00:00:11.000>Chuyển <00:00:11.159>sang <00:00:11.318>phép <00:00:11.476>chiếu <00:00:11.635>Natural <00:00:11.794>Earth <00:00:11.953>lấy <00:00:12.112>tâm <00:00:12.271>châu <00:00:12.429>Á <00:00:12.588>– <00:00:12.747>Thái <00:00:12.906>Bình <00:00:13.065>Dương <00:00:13.224>tại <00:00:13.382>108 <00:00:13.541>độ <00:00:13.620>Đông.

00:00:13.700 --> 00:00:17.300
<00:00:13.700>Các <00:00:13.925>tuyến <00:00:14.150>hàng <00:00:14.375>hải <00:00:14.600>trắc <00:00:14.825>địa <00:00:15.050>SLERP <00:00:15.275>nối <00:00:15.500>liền <00:00:15.725>Singapore, <00:00:15.950>Biển <00:00:16.175>Đông, <00:00:16.400>Đà <00:00:16.625>Nẵng <00:00:16.850>và <00:00:17.075>Tokyo.

00:00:17.300 --> 00:00:19.900
<00:00:17.300>Việt <00:00:17.453>Nam <00:00:17.606>cùng <00:00:17.759>hai <00:00:17.912>quần <00:00:18.065>đảo <00:00:18.218>Hoàng <00:00:18.371>Sa <00:00:18.524>và <00:00:18.676>Trường <00:00:18.829>Sa <00:00:18.982>nổi <00:00:19.135>bật <00:00:19.288>tại <00:00:19.441>trung <00:00:19.594>tâm <00:00:19.747>tuyến <00:00:19.825>biển.

00:00:19.900 --> 00:00:23.000
<00:00:19.900>Người <00:00:20.082>dẫn <00:00:20.265>chuyện <00:00:20.447>sáu <00:00:20.629>mươi <00:00:20.812>khung <00:00:20.994>hình <00:00:21.176>với <00:00:21.359>khóa <00:00:21.541>gót <00:00:21.724>chân <00:00:21.906>chỉ <00:00:22.088>rõ <00:00:22.271>mạng <00:00:22.453>lưới <00:00:22.635>giao <00:00:22.818>thương.

00:00:23.000 --> 00:00:26.800
<00:00:23.000>Phóng <00:00:23.211>cận <00:00:23.422>cảnh <00:00:23.633>bản <00:00:23.844>đồ <00:00:24.056>Việt <00:00:24.267>Nam <00:00:24.478>tỉ <00:00:24.689>lệ <00:00:24.900>một <00:00:25.111>phần <00:00:25.322>mười <00:00:25.533>triệu <00:00:25.744>với <00:00:25.956>đầy <00:00:26.167>đủ <00:00:26.378>tám <00:00:26.589>vùng <00:00:26.700>địa <00:00:26.750>lý.

00:00:26.800 --> 00:00:29.500
<00:00:26.800>Hệ <00:00:26.950>thống <00:00:27.100>sông <00:00:27.250>lớn, <00:00:27.400>đô <00:00:27.550>thị <00:00:27.700>trọng <00:00:27.850>điểm <00:00:28.000>cùng <00:00:28.150>đảo <00:00:28.300>Phú <00:00:28.450>Quốc <00:00:28.600>và <00:00:28.750>Côn <00:00:28.900>Đảo <00:00:29.050>hiện <00:00:29.200>lên <00:00:29.350>sắc <00:00:29.425>nét.

00:00:29.500 --> 00:00:33.100
<00:00:29.500>Hai <00:00:29.712>khung <00:00:29.924>phóng <00:00:30.135>đại <00:00:30.347>chuyên <00:00:30.559>biệt <00:00:30.771>hiển <00:00:30.982>thị <00:00:31.194>15 <00:00:31.406>đảo <00:00:31.618>Hoàng <00:00:31.829>Sa <00:00:32.041>và <00:00:32.253>21 <00:00:32.465>đảo <00:00:32.676>Trường <00:00:32.888>Sa <00:00:33.000>định <00:00:33.050>danh.

00:00:33.100 --> 00:00:36.000
<00:00:33.100>Nhãn <00:00:33.261>vùng <00:00:33.422>địa <00:00:33.583>lý <00:00:33.744>tự <00:00:33.906>động <00:00:34.067>tránh <00:00:34.228>va <00:00:34.389>chạm <00:00:34.550>và <00:00:34.711>camera <00:00:34.872>lướt <00:00:35.033>mượt <00:00:35.194>dọc <00:00:35.356>theo <00:00:35.517>dải <00:00:35.678>đất <00:00:35.839>chữ <00:00:35.920>S.

00:00:36.000 --> 00:00:39.200
<00:00:36.000>Sáu <00:00:36.178>mươi <00:00:36.356>ba <00:00:36.533>tỉnh <00:00:36.711>thành, <00:00:36.889>Hoàng <00:00:37.067>Sa <00:00:37.244>và <00:00:37.422>Trường <00:00:37.600>Sa <00:00:37.778>được <00:00:37.956>xác <00:00:38.133>thực <00:00:38.311>hoàn <00:00:38.489>toàn <00:00:38.667>ngoại <00:00:38.844>tuyến <00:00:39.022>bằng <00:00:39.110>SHA-256.

00:00:39.200 --> 00:00:42.100
<00:00:39.200>Toàn <00:00:39.371>bộ <00:00:39.541>khung <00:00:39.712>hình <00:00:39.882>tất <00:00:40.053>định, <00:00:40.224>chữ <00:00:40.394>đa <00:00:40.565>định <00:00:40.735>dạng, <00:00:40.906>mặt <00:00:41.076>nạ <00:00:41.247>cắt <00:00:41.418>tròn <00:00:41.588>và <00:00:41.759>kiểm <00:00:41.929>thử <00:00:42.015>bốn <00:00:42.055>tầng.

00:00:42.100 --> 00:00:45.000
<00:00:42.100>Fremion <00:00:42.271>Wave <00:00:42.441>7 <00:00:42.612>— <00:00:42.782>chuẩn <00:00:42.953>bản <00:00:43.124>đồ <00:00:43.294>giáo <00:00:43.465>dục <00:00:43.635>số <00:00:43.806>với <00:00:43.976>âm <00:00:44.147>thanh <00:00:44.318>phát <00:00:44.488>sóng <00:00:44.659>âm <00:00:44.829>mười <00:00:44.915>bốn <00:00:44.955>LUFS.
`.normalize('NFC');

const CHAPTERS = [
  { id: 'ch_01', title: 'I. Địa Cầu Trực Giao'.normalize('NFC'), startSec: 0.0, time: 0.0 },
  { id: 'ch_02', title: 'II. Hành Lang Biển Đông'.normalize('NFC'), startSec: 11.0, time: 11.0 },
  { id: 'ch_03', title: 'III. Chủ Quyền Việt Nam'.normalize('NFC'), startSec: 23.0, time: 23.0 },
  { id: 'ch_04', title: 'IV. Chuẩn Bản Đồ Số'.normalize('NFC'), startSec: 36.0, time: 36.0 },
];

const VOICE_BEATS = [
  { id: 'beat_01', chapter: 'ch_01', start: 0.0, end: 2.6, text: 'Từ quỹ đạo không gian, phép chiếu trực giao ba chiều mở ra đường chân trời Trái Đất.'.normalize('NFC') },
  { id: 'beat_02', chapter: 'ch_01', start: 2.6, end: 5.8, text: 'Địa cầu xoay mượt về tọa độ 108 độ Đông, 16 độ Bắc hướng thẳng về Biển Đông Việt Nam.'.normalize('NFC') },
  { id: 'beat_03', chapter: 'ch_01', start: 5.8, end: 8.2, text: 'Khoảng cách trắc địa trên mặt cầu được tính chính xác bằng công thức cung tròn lớn.'.normalize('NFC') },
  { id: 'beat_04', chapter: 'ch_01', start: 8.2, end: 11.0, text: 'Mọi đường kinh vĩ tuyến cong đều dựng hoàn toàn ngoại tuyến từ dữ liệu Natural Earth.'.normalize('NFC') },
  { id: 'beat_05', chapter: 'ch_02', start: 11.0, end: 13.7, text: 'Chuyển sang phép chiếu Natural Earth lấy tâm châu Á – Thái Bình Dương tại 108 độ Đông.'.normalize('NFC') },
  { id: 'beat_06', chapter: 'ch_02', start: 13.7, end: 17.3, text: 'Các tuyến hàng hải trắc địa SLERP nối liền Singapore, Biển Đông, Đà Nẵng và Tokyo.'.normalize('NFC') },
  { id: 'beat_07', chapter: 'ch_02', start: 17.3, end: 19.9, text: 'Việt Nam cùng hai quần đảo Hoàng Sa và Trường Sa nổi bật tại trung tâm tuyến biển.'.normalize('NFC') },
  { id: 'beat_08', chapter: 'ch_02', start: 19.9, end: 23.0, text: 'Người dẫn chuyện sáu mươi khung hình với khóa gót chân chỉ rõ mạng lưới giao thương.'.normalize('NFC') },
  { id: 'beat_09', chapter: 'ch_03', start: 23.0, end: 26.8, text: 'Phóng cận cảnh bản đồ Việt Nam tỉ lệ một phần mười triệu với đầy đủ tám vùng địa lý.'.normalize('NFC') },
  { id: 'beat_10', chapter: 'ch_03', start: 26.8, end: 29.5, text: 'Hệ thống sông lớn, đô thị trọng điểm cùng đảo Phú Quốc và Côn Đảo hiện lên sắc nét.'.normalize('NFC') },
  { id: 'beat_11', chapter: 'ch_03', start: 29.5, end: 33.1, text: 'Hai khung phóng đại chuyên biệt hiển thị 15 đảo Hoàng Sa và 21 đảo Trường Sa định danh.'.normalize('NFC') },
  { id: 'beat_12', chapter: 'ch_03', start: 33.1, end: 36.0, text: 'Nhãn vùng địa lý tự động tránh va chạm và camera lướt mượt dọc theo dải đất chữ S.'.normalize('NFC') },
  { id: 'beat_13', chapter: 'ch_04', start: 36.0, end: 39.2, text: 'Sáu mươi ba tỉnh thành, Hoàng Sa và Trường Sa được xác thực hoàn toàn ngoại tuyến bằng SHA-256.'.normalize('NFC') },
  { id: 'beat_14', chapter: 'ch_04', start: 39.2, end: 42.1, text: 'Toàn bộ khung hình tất định, chữ đa định dạng, mặt nạ cắt tròn và kiểm thử bốn tầng.'.normalize('NFC') },
  { id: 'beat_15', chapter: 'ch_04', start: 42.1, end: 45.0, text: 'Fremion Wave 7 — chuẩn bản đồ giáo dục số với âm thanh phát sóng âm mười bốn LUFS.'.normalize('NFC') },
];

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

  // =========================================================================
  // PERSISTENT HUD (parallax: 0, TimelineRuler <= 948px)
  // =========================================================================
  const hudRuler = new TimelineRuler({
    id: 'hud_timeline_ruler',
    durationSec: 45,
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
    fontSize: 22,
    maxWidth: 1060,
    paddingX: 20,
    paddingY: 10,
    activeWordColor: PALETTE.inkPure,
    inactiveWordColor: '#D4D4D8',
  });
  const hudWatermark = new SourceWatermark({
    id: 'hud_watermark',
    text: 'FREMION · WAVE 7 ATLAS SHOWCASE'.normalize('NFC'),
    x: 650,
    y: -435,
    fontSize: 13,
    color: '#D4D4D8',
    opacity: 0.85,
  });
  stage.hud.add(hudRuler, hudSubtitles, hudWatermark);

  const actNodes = {
    act1: [],
    act2: [],
    act3: [],
    act4: [],
  };

  // =========================================================================
  // ACT 1 (0.0s - 11.0s): 3D Rotating Orthographic Globe & Great-Circle Math
  // =========================================================================
  const a1_title = new TextNode({
    id: 'a1_title',
    text: '**ĐỊA CẦU TRỰC GIAO** · ==108°E, 16°N=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -378,
    fontSize: 34,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
  });
  const a1_subtitle = new TextNode({
    id: 'a1_subtitle',
    text: 'Phép chiếu *Orthographic* 3D trên lưới kinh vĩ tuyến cong · ~Natural Earth 1:50m~'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -332,
    fontSize: 19,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
  });

  const a1_globe = new GeoMap2D({
    id: 'a1_globe',
    src: '../../assets/maps/world-countries-50m.topojson',
    baseUrl: import.meta.url,
    x: -365,
    y: -5,
    width: 520,
    height: 520,
    projection: 'orthographic',
    centerLon: 26,
    centerLat: 24,
    roll: -6,
    globeScale: 0.80,
    graticule: true,
    graticuleStep: 20,
    graticuleColor: '#3F3F46',
    showGraticuleLabels: { color: '#D4D4D8', fontSize: 11 },
    bgColor: null,
    borderWidth: 0,
    oceanFill: '#0B0D12',
    rimColor: '#52525B',
    rimWidth: 1.5,
    landFill: '#18181F',
    landStroke: '#A1A1AA',
    strokeWidth: 0.95,
    highlightRegions: ['VNM', 'hoang_sa', 'truong_sa'],
    highlightFill: 'rgba(234, 179, 8, 0.24)',
    highlightStroke: PALETTE.accentAmber,
    archipelagoStroke: PALETTE.accentAmber,
    showArchipelagoBounds: false,
    showArchipelagoLabels: false,
    routeColor: PALETTE.accentSlate,
    secondaryRouteColor: PALETTE.accentAmber,
    clipShape: { type: 'circle', cx: 0, cy: 0, r: 88 },
    renderGate: ctx.renderGate,
  });
  a1_globe.addRoute({
    id: 'a1_great_circle',
    points: [
      { lon: 32.5, lat: 30.0 },
      { lon: 79.9, lat: 6.9 },
      { lon: 108.2, lat: 16.1 },
      { lon: 139.7, lat: 35.7 },
    ],
    geodesic: true,
    segments: 32,
    color: PALETTE.accentSlate,
    strokeWidth: 2.4,
    drawProgress: 0,
    showHead: true,
  });
  a1_globe.addMarker({
    id: 'a1_mk_danang',
    lon: 108.2,
    lat: 16.1,
    label: 'Đà Nẵng (108°E)'.normalize('NFC'),
    color: PALETTE.inkPure,
    ringColor: PALETTE.accentAmber,
    highlight: true,
    radius: 3.8,
    labelOffsetX: 10,
    labelOffsetY: -10,
  });

  const a1_formula_kicker = new TextNode({
    id: 'a1_formula_kicker',
    text: '==KHOẢNG CÁCH CUNG TRÒN LỚN== · ~Great-Circle Geodesic~'.normalize('NFC'),
    richText: true,
    x: 345,
    y: -175,
    fontSize: 18,
    fontFamily: 'mono',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
  });

  const a1_math = new MathExpr({
    id: 'a1_math',
    latex: '\\Delta\\sigma = \\arccos\\!\\left(\\sin\\phi_1\\sin\\phi_2 + \\cos\\phi_1\\cos\\phi_2\\cos\\Delta\\lambda\\right)',
    x: 345,
    y: -92,
    fontSize: 22,
    color: PALETTE.inkPure,
    clipShape: { type: 'circle', cx: 0, cy: 0, r: 120 },
    opacity: 0,
  });

  const a1_math_dist = new MathExpr({
    id: 'a1_math_dist',
    latex: 'd = R_{\\oplus}\\,\\Delta\\sigma \\approx 6371\\,\\text{km} \\cdot \\Delta\\sigma',
    x: 345,
    y: -15,
    fontSize: 23,
    color: PALETTE.accentSlate,
  });

  const a1_callout = new EditorialCallout({
    id: 'a1_callout',
    x: 345,
    y: 135,
    width: 600,
    kicker: 'CHƯƠNG I · TỌA ĐỘ TRẮC ĐỊA WGS-84'.normalize('NFC'),
    title: 'Từ quỹ đạo trực giao đến Biển Đông'.normalize('NFC'),
    body: 'Tọa độ 108°E, 16°N đặt Việt Nam tại trung tâm tuyến hàng hải Á–Âu trên quả địa cầu ngoại tuyến.'.normalize('NFC'),
    icon: 'globe',
    accentColor: PALETTE.accentAmber,
    textColor: PALETTE.inkPure,
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
  });

  stage.add(a1_title, a1_subtitle, a1_globe, a1_formula_kicker, a1_math, a1_math_dist, a1_callout);
  actNodes.act1.push(a1_title, a1_subtitle, a1_globe, a1_formula_kicker, a1_math, a1_math_dist, a1_callout);

  // Act 1 Circular Aperture Reveals & Globe Rotation
  timeline.action(0.0, 1.5, (p) => {
    a1_globe.clipShape = { type: 'circle', cx: 0, cy: 0, r: Number(lerp(88, 258, p).toFixed(2)) };
  }, {
    target: a1_globe,
    at: 0.0,
    duration: 1.5,
    ease: 'power3.out',
    persist: true,
    sfx: { preset: 'whoosh', volume: 0.32 },
    advance: false,
    label: 'a1_globe_aperture_reveal',
  });

  timeline.action(0.4, 1.4, (p) => {
    a1_math.clipShape = { type: 'circle', cx: 0, cy: 0, r: Number(lerp(120, 420, p).toFixed(2)) };
  }, {
    target: a1_math,
    at: 0.4,
    duration: 1.4,
    ease: 'power2.out',
    persist: true,
    advance: false,
    label: 'a1_math_aperture_reveal',
  });
  timeline.to(a1_math, { opacity: 1 }, {
    at: 0.4,
    duration: 0.45,
    ease: 'power2.out',
    advance: false,
    label: 'a1_math_fade_in',
  });

  a1_globe.rotateGlobe(timeline, { centerLon: 108, centerLat: 16, roll: 0 }, {
    from: { centerLon: 26, centerLat: 24, roll: -6 },
    at: 1.6,
    duration: 7.4,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.32 },
    endSfx: { preset: 'chime', volume: 0.32 },
    advance: false,
    label: 'a1_globe_rotate_vietnam',
  });
  a1_globe.animateRoute(timeline, 'a1_great_circle', {
    at: 3.6,
    duration: 4.8,
    ease: 'power2.inOut',
    sfx: { preset: 'tick', volume: 0.32 },
    endSfx: { preset: 'tick', volume: 0.32 },
    advance: false,
    label: 'a1_route_draw',
  });

  // =========================================================================
  // ACT 2 (11.0s - 23.0s): Natural Earth Asia-Pacific + SLERP + 60fps Narrator
  // =========================================================================
  const a2_title = new TextNode({
    id: 'a2_title',
    text: '**HÀNH LANG BIỂN ĐÔNG** · ~Natural Earth (108°E)~'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -378,
    fontSize: 34,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a2_subtitle = new TextNode({
    id: 'a2_subtitle',
    text: 'Tuyến trắc địa SLERP kết nối **Việt Nam**, ==Hoàng Sa== & ==Trường Sa=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -332,
    fontSize: 19,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a2_callout = new EditorialCallout({
    id: 'a2_callout',
    x: -590,
    y: -155,
    width: 390,
    kicker: 'CHƯƠNG II · GIAO THƯƠNG Á–ÂU'.normalize('NFC'),
    title: 'Cửa ngõ Biển Đông'.normalize('NFC'),
    body: 'Liên kết VNM cùng Hoàng Sa và Trường Sa trên trục hàng hải quốc tế.'.normalize('NFC'),
    icon: 'compass',
    accentColor: PALETTE.accentSlate,
    textColor: PALETTE.inkPure,
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a2_floor = VectorPath.line(-745, 240, -455, 240, {
    id: 'a2_floor',
    stroke: '#52525B',
    strokeWidth: 2,
    opacity: 0,
    visible: false,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const a2WalkStartPose = library.getPose('pose/walk_contact_a');
  const rig_act2 = new StickCharacterRig({
    id: 'rig_act2',
    x: -660,
    y: 150,
    height: 200,
    characterFps: 60,
    groundY: 240,
    groundSpace: 'world',
    pose: a2WalkStartPose.bones,
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'focused',
    showExpression: true,
    opacity: 0,
    visible: false,
  });

  const a2_world_map = new GeoMap2D({
    id: 'a2_world_map',
    src: '../../assets/maps/world-countries-50m.topojson',
    baseUrl: import.meta.url,
    x: 205,
    y: -15,
    width: 940,
    height: 495,
    projection: 'naturalEarth',
    centerLon: 108,
    graticule: true,
    graticuleStep: 30,
    graticuleColor: '#3F3F46',
    bgColor: '#09090D',
    oceanFill: '#0B0D12',
    rimColor: '#52525B',
    rimWidth: 1.25,
    borderColor: '#27272A',
    borderWidth: 1,
    landFill: '#18181F',
    landStroke: '#A1A1AA',
    strokeWidth: 0.9,
    highlightRegions: ['VNM', 'hoang_sa', 'truong_sa'],
    highlightFill: 'rgba(234, 179, 8, 0.25)',
    highlightStroke: PALETTE.accentAmber,
    archipelagoStroke: PALETTE.accentAmber,
    showArchipelagoBounds: true,
    showArchipelagoLabels: false,
    showScaleBar: { position: 'bottom-left', color: '#D4D4D8' },
    showCompassRose: { position: 'top-right', color: '#D4D4D8' },
    routeColor: PALETTE.accentAmber,
    secondaryRouteColor: PALETTE.accentSlate,
    fontSize: 13,
    labelColor: '#F5F5F7',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  a2_world_map.addRoute({
    id: 'route_east_sea_trunk',
    points: [
      { lon: 103.8, lat: 1.3 },
      { lon: 106.7, lat: 10.8 },
      { lon: 113.0, lat: 10.5 },
      { lon: 112.3, lat: 16.5 },
      { lon: 108.2, lat: 16.1 },
      { lon: 139.7, lat: 35.7 },
    ],
    geodesic: true,
    segments: 28,
    color: PALETTE.accentAmber,
    strokeWidth: 2.6,
    drawProgress: 0,
    showHead: true,
  });
  a2_world_map.addRoute({
    id: 'route_suez_east_sea',
    points: [
      { lon: 32.5, lat: 30.0 },
      { lon: 79.9, lat: 6.9 },
      { lon: 101.5, lat: 2.5 },
      { lon: 108.2, lat: 16.1 },
    ],
    geodesic: true,
    segments: 28,
    color: PALETTE.accentSlate,
    strokeWidth: 2.2,
    lineDash: [7, 5],
    drawProgress: 0,
    showHead: true,
  });
  a2_world_map.addRoute({
    id: 'route_pacific_south',
    points: [
      { lon: 106.7, lat: 20.8 },
      { lon: 121.0, lat: 14.6 },
      { lon: 151.2, lat: -33.9 },
    ],
    geodesic: true,
    segments: 24,
    color: PALETTE.accentSlate,
    strokeWidth: 2.0,
    drawProgress: 0,
    showHead: true,
  });

  a2_world_map
    .addMarker({
      id: 'a2_mk_sgp',
      lon: 103.8,
      lat: 1.3,
      label: 'Singapore',
      color: PALETTE.inkPure,
      radius: 3.4,
      labelOffsetX: -72,
      labelOffsetY: 12,
    })
    .addMarker({
      id: 'a2_mk_vn',
      lon: 108.2,
      lat: 16.1,
      label: 'Việt Nam'.normalize('NFC'),
      color: PALETTE.inkPure,
      ringColor: PALETTE.accentAmber,
      highlight: true,
      radius: 4.0,
      labelOffsetX: -72,
      labelOffsetY: -12,
    })
    .addMarker({
      id: 'a2_mk_tyo',
      lon: 139.7,
      lat: 35.7,
      label: 'Tokyo',
      color: PALETTE.inkPure,
      radius: 3.4,
      labelOffsetX: 9,
      labelOffsetY: -8,
    });

  stage.add(a2_title, a2_subtitle, a2_callout, a2_floor, rig_act2, a2_world_map);
  actNodes.act2.push(a2_title, a2_subtitle, a2_callout, a2_floor, rig_act2, a2_world_map);

  a2_world_map.animateRoute(timeline, 'route_east_sea_trunk', {
    at: 12.1,
    duration: 4.5,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.32 },
    endSfx: { preset: 'chime', volume: 0.32 },
    advance: false,
    label: 'a2_route_trunk',
  });
  a2_world_map.animateRoute(timeline, 'route_suez_east_sea', {
    at: 14.65,
    duration: 4.2,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.32 },
    endSfx: { preset: 'tick', volume: 0.32 },
    advance: false,
    label: 'a2_route_suez',
  });
  a2_world_map.animateRoute(timeline, 'route_pacific_south', {
    at: 17.5,
    duration: 3.8,
    ease: 'power2.inOut',
    sfx: { preset: 'tick', volume: 0.32 },
    advance: false,
    label: 'a2_route_pacific',
  });

  sequenceCharacterActions(rig_act2, timeline, [
    { action: 'action/walk_cycle_60', loopCount: 1, scaleRoot: 0.9, muteSfx: true },
    { action: 'action/point_and_explain', scaleRoot: 0.85, muteSfx: true },
    { action: 'action/think_to_eureka', scaleRoot: 0.85, muteSfx: true },
    { action: 'action/point_and_explain', scaleRoot: 0.85, muteSfx: true },
  ], {
    at: 11.4,
    crossfadeSec: 0.14,
    characterFps: 60,
    library,
    advance: false,
    label: 'a2_narrator_sequence',
  });
  timeline.sfx({ preset: 'tick', volume: 0.32, label: 'a2_walk_step_1' }, 11.42, { target: rig_act2 });
  timeline.sfx({ preset: 'tick', volume: 0.32, label: 'a2_walk_step_2' }, 11.82, { target: rig_act2 });
  timeline.sfx({ preset: 'whoosh', volume: 0.32, label: 'a2_point1_whoosh' }, 12.51, { target: rig_act2 });
  timeline.sfx({ preset: 'uiConfirm', volume: 0.32, label: 'a2_point1_confirm' }, 12.97, { target: rig_act2 });
  timeline.sfx({ preset: 'tick', volume: 0.30, label: 'a2_eureka_think_tick' }, 13.46, { target: rig_act2 });
  timeline.sfx({ preset: 'spark', volume: 0.32, label: 'a2_eureka_spark' }, 14.22, { target: rig_act2 });
  timeline.sfx({ preset: 'whoosh', volume: 0.32, label: 'a2_point2_whoosh' }, 14.98, { target: rig_act2 });
  timeline.sfx({ preset: 'uiConfirm', volume: 0.32, label: 'a2_point2_confirm' }, 15.44, { target: rig_act2 });

  const a2PosePoint = library.getPose('pose/point_board');
  const a2PosePresent = library.getPose('pose/present_two_hand');
  rig_act2.playPoseTrack(timeline, [
    { u: 0.0, pose: a2PosePresent.bones, expression: 'proud', squash: 1.0 },
    { u: 0.14, pose: a2PosePoint.bones, expression: 'focused', squash: 1.0 },
    { u: 0.48, pose: a2PosePoint.bones, expression: 'excited', squash: 1.02 },
    { u: 0.78, pose: a2PosePresent.bones, expression: 'proud', squash: 1.01 },
    { u: 1.0, pose: a2PosePresent.bones, expression: 'proud', squash: 1.0 },
  ], {
    at: 16.0,
    duration: 6.6,
    interpolation: 'catmull-rom',
    anchor: 'bottom',
    applyRootOffset: false,
    applySquash: true,
    applyExpression: true,
    persist: true,
    advance: false,
    label: 'a2_narrator_point_hold',
  });
  if (!(rig_act2._appliedAssetIds instanceof Set)) {
    rig_act2._appliedAssetIds = new Set();
  }
  rig_act2._appliedAssetIds.add('pose/point_board');
  rig_act2._appliedAssetIds.add('pose/present_two_hand');

  // =========================================================================
  // ACT 3 (23.0s - 36.0s): High-Detail Vietnam Sovereignty HD Atlas & Insets
  // =========================================================================
  const a3_title = new TextNode({
    id: 'a3_title',
    text: '**CHỦ QUYỀN VIỆT NAM** · ==Hoàng Sa== & ==Trường Sa=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -378,
    fontSize: 34,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3_subtitle = new TextNode({
    id: 'a3_subtitle',
    text: 'Bản đồ chi tiết ~1:10m~ · 8 vùng địa lý, sông lớn, đảo ven bờ & khung phóng đại quần đảo'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -332,
    fontSize: 19,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const vnStartBounds = { minLon: 98.6, maxLon: 121.6, minLat: 5.6, maxLat: 24.4 };
  const vnMidBounds = { minLon: 99.6, maxLon: 120.2, minLat: 6.0, maxLat: 23.6 };
  const vnEndBounds = { minLon: 99.0, maxLon: 121.0, minLat: 5.8, maxLat: 24.0 };

  const a3_vn_map = new GeoMap2D({
    id: 'a3_vn_map',
    src: '../../assets/maps/vietnam-sovereignty-hd.topojson',
    baseUrl: import.meta.url,
    x: -185,
    y: -12,
    width: 900,
    height: 540,
    projection: 'mercator',
    bounds: vnStartBounds,
    layers: ['region', 'island', 'archipelago', 'river', 'city'],
    graticule: true,
    graticuleStep: 4,
    graticuleColor: '#3F3F46',
    showGraticuleLabels: { color: '#D4D4D8', fontSize: 11 },
    showScaleBar: { position: 'bottom-left', color: '#D4D4D8' },
    showCompassRose: { position: 'top-left', color: '#D4D4D8' },
    bgColor: '#09090D',
    borderColor: '#27272A',
    borderWidth: 1,
    landFill: '#18181F',
    landStroke: '#A1A1AA',
    strokeWidth: 1.0,
    highlightRegions: ['VNM', 'hoang_sa', 'truong_sa', 'vn_city_hanoi', 'vn_city_danang', 'vn_city_hcmc'],
    highlightFill: 'rgba(234, 179, 8, 0.22)',
    highlightStroke: PALETTE.accentAmber,
    archipelagoStroke: PALETTE.accentAmber,
    riverStroke: PALETTE.accentSlate,
    riverWidth: 1.5,
    cityColor: PALETTE.inkPure,
    cityRadius: 3.2,
    showFeatureLabels: true,
    showArchipelagoBounds: true,
    showArchipelagoLabels: false,
    enableLabelCollisionAvoidance: true,
    fontSize: 13,
    labelColor: '#E4E4E7',
    featureStyles: {
      vn_dong_bac: { fill: 'rgba(161, 161, 170, 0.16)', stroke: '#A1A1AA', strokeWidth: 1.0, label: 'Đông Bắc'.normalize('NFC') },
      vn_tay_bac: { fill: 'rgba(161, 161, 170, 0.12)', stroke: '#A1A1AA', strokeWidth: 1.0, label: 'Tây Bắc'.normalize('NFC') },
      vn_dbsh: { fill: 'rgba(234, 179, 8, 0.22)', stroke: PALETTE.accentAmber, strokeWidth: 1.25, label: 'ĐB Sông Hồng'.normalize('NFC') },
      vn_bac_trung_bo: { fill: 'rgba(96, 165, 250, 0.16)', stroke: PALETTE.accentSlate, strokeWidth: 1.1, label: 'Bắc Trung Bộ'.normalize('NFC') },
      vn_nam_trung_bo: { fill: 'rgba(234, 179, 8, 0.20)', stroke: PALETTE.accentAmber, strokeWidth: 1.25, label: 'Nam Trung Bộ'.normalize('NFC') },
      vn_tay_nguyen: { fill: 'rgba(161, 161, 170, 0.18)', stroke: '#A1A1AA', strokeWidth: 1.0, label: 'Tây Nguyên'.normalize('NFC') },
      vn_dong_nam_bo: { fill: 'rgba(234, 179, 8, 0.22)', stroke: PALETTE.accentAmber, strokeWidth: 1.25, label: 'Đông Nam Bộ'.normalize('NFC') },
      vn_dbscl: { fill: 'rgba(96, 165, 250, 0.18)', stroke: PALETTE.accentSlate, strokeWidth: 1.1, label: 'ĐB Sông Cửu Long'.normalize('NFC') },
      vn_isl_phu_quoc: { fill: 'rgba(234, 179, 8, 0.35)', stroke: PALETTE.accentAmber, strokeWidth: 1.4, label: 'Phú Quốc'.normalize('NFC') },
      vn_isl_con_dao: { fill: 'rgba(234, 179, 8, 0.35)', stroke: PALETTE.accentAmber, strokeWidth: 1.4, label: 'Côn Đảo'.normalize('NFC') },
    },
    insets: createVietnamSovereigntyInsets({
      width: 244,
      hoangSaHeight: 196,
      truongSaHeight: 220,
      margin: 14,
      connector: true,
      showIslandLabels: true,
      maxIslandLabels: 6,
      borderColor: PALETTE.accentAmber,
      highlightStroke: PALETTE.accentAmber,
      archipelagoStroke: PALETTE.accentAmber,
      bgColor: '#0A0B0F',
    }),
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a3_callout_hs = new EditorialCallout({
    id: 'a3_callout_hs',
    x: 560,
    y: -152,
    width: 440,
    kicker: 'QUẦN ĐẢO HOÀNG SA · TP. ĐÀ NẴNG'.normalize('NFC'),
    title: '15 đảo & bãi đá định danh'.normalize('NFC'),
    body: 'Phú Lâm, Hoàng Sa, Tri Tôn, Linh Côn, Quang Hòa — tọa độ 15°45′–17°15′N, 111°–113°E.'.normalize('NFC'),
    icon: 'map-pin',
    accentColor: PALETTE.accentAmber,
    textColor: PALETTE.inkPure,
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a3_callout_ts = new EditorialCallout({
    id: 'a3_callout_ts',
    x: 560,
    y: 115,
    width: 440,
    kicker: 'QUẦN ĐẢO TRƯỜNG SA · KHÁNH HÒA'.normalize('NFC'),
    title: '21 đảo & bãi đá định danh'.normalize('NFC'),
    body: 'Trường Sa Lớn, Song Tử Tây, Nam Yết, Sinh Tồn, An Bang — tọa độ 6°30′–12°N, 111°–117°30′E.'.normalize('NFC'),
    icon: 'compass',
    accentColor: PALETTE.accentSlate,
    textColor: PALETTE.inkPure,
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  stage.add(a3_title, a3_subtitle, a3_vn_map, a3_callout_hs, a3_callout_ts);
  actNodes.act3.push(a3_title, a3_subtitle, a3_vn_map, a3_callout_hs, a3_callout_ts);

  // Deterministic flyTo() glides across Vietnam Sovereignty Atlas
  a3_vn_map.flyTo(timeline, vnMidBounds, {
    from: vnStartBounds,
    at: 26.6,
    duration: 4.4,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.32 },
    endSfx: { preset: 'tick', volume: 0.32 },
    advance: false,
    label: 'a3_vn_flyto_focus',
  });
  a3_vn_map.flyTo(timeline, vnEndBounds, {
    from: vnMidBounds,
    at: 31.8,
    duration: 3.6,
    ease: 'power2.inOut',
    sfx: { preset: 'tick', volume: 0.32 },
    advance: false,
    label: 'a3_vn_flyto_settle',
  });

  // =========================================================================
  // ACT 4 (36.0s - 45.0s): Editorial Conclusion, Circular Globe Accent & Outro
  // =========================================================================
  const a4_globe_accent = new GeoMap2D({
    id: 'a4_globe_accent',
    src: '../../assets/maps/world-countries-50m.topojson',
    baseUrl: import.meta.url,
    x: -535,
    y: -30,
    width: 340,
    height: 340,
    projection: 'orthographic',
    centerLon: 96,
    centerLat: 16,
    roll: 0,
    globeScale: 0.90,
    graticule: true,
    graticuleStep: 30,
    graticuleColor: '#3F3F46',
    bgColor: null,
    borderWidth: 0,
    oceanFill: '#0B0D12',
    rimColor: PALETTE.accentAmber,
    rimWidth: 1.6,
    landFill: '#18181F',
    landStroke: '#A1A1AA',
    strokeWidth: 0.9,
    highlightRegions: ['VNM', 'hoang_sa', 'truong_sa'],
    highlightFill: 'rgba(234, 179, 8, 0.28)',
    highlightStroke: PALETTE.accentAmber,
    archipelagoStroke: PALETTE.accentAmber,
    showArchipelagoBounds: false,
    showArchipelagoLabels: false,
    clipShape: { type: 'circle', cx: 0, cy: 0, r: 166 },
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a4_kicker = new TextNode({
    id: 'a4_kicker',
    text: 'CHƯƠNG IV · FREMION WAVE 7 ATLAS'.normalize('NFC'),
    x: 40,
    y: -240,
    fontSize: 16,
    fontWeight: 700,
    fontFamily: 'mono',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a4_headline = new TextNode({
    id: 'a4_headline',
    text: '**Bản Đồ Thế Giới** & ==Chủ Quyền Việt Nam=='.normalize('NFC'),
    richText: true,
    x: 40,
    y: -178,
    fontSize: 36,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a4_summary = new TextNode({
    id: 'a4_summary',
    text: '**63 tỉnh/thành** · ==Hoàng Sa== · ==Trường Sa== · ~100% Offline SHA-256~'.normalize('NFC'),
    richText: true,
    x: 40,
    y: -96,
    fontSize: 23,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    maxWidth: 700,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a4_details = new TextNode({
    id: 'a4_details',
    text: '5 phép chiếu · Nhãn *Pole-of-Inaccessibility* · Âm thanh ~-14.0 LUFS~'.normalize('NFC'),
    richText: true,
    x: 40,
    y: -26,
    fontSize: 19,
    fontFamily: 'sans',
    color: '#D4D4D8',
    maxWidth: 780,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a4_cite = new CitationBadge({
    id: 'a4_cite',
    x: 40,
    y: 85,
    prefix: 'NGUỒN'.normalize('NFC'),
    source: 'Natural Earth Public Domain · WGS-84'.normalize('NFC'),
    year: '1:50m / 1:10m',
    icon: 'check-circle',
    accentColor: PALETTE.accentAmber,
    textColor: PALETTE.inkPure,
    mutedColor: '#D4D4D8',
    maxWidth: 640,
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  const a4_floor = VectorPath.line(485, 185, 715, 185, {
    id: 'a4_floor',
    stroke: '#52525B',
    strokeWidth: 2,
    opacity: 0,
    visible: false,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const rig_act4 = new StickCharacterRig({
    id: 'rig_act4',
    x: 600,
    y: 95,
    height: 200,
    characterFps: 60,
    groundY: 185,
    groundSpace: 'world',
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'proud',
    showExpression: true,
    opacity: 0,
    visible: false,
  });

  stage.add(a4_globe_accent, a4_kicker, a4_headline, a4_summary, a4_details, a4_cite, a4_floor, rig_act4);
  actNodes.act4.push(a4_globe_accent, a4_kicker, a4_headline, a4_summary, a4_details, a4_cite, a4_floor, rig_act4);

  a4_globe_accent.rotateGlobe(timeline, { centerLon: 112, centerLat: 15, roll: 0 }, {
    from: { centerLon: 96, centerLat: 16, roll: 0 },
    at: 36.2,
    duration: 7.4,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.32 },
    endSfx: { preset: 'chime', volume: 0.32 },
    advance: false,
    label: 'a4_globe_closing_turn',
  });

  sequenceCharacterActions(rig_act4, timeline, [
    { action: 'action/wave_greeting', scaleRoot: 0.9, muteSfx: true },
    { action: 'action/dramatic_reveal_turn', duration: 1.05, scaleRoot: 0.9, muteSfx: true },
  ], {
    at: 36.3,
    crossfadeSec: 0.14,
    characterFps: 60,
    library,
    advance: false,
    label: 'a4_narrator_closing',
  });
  timeline.sfx({ preset: 'whoosh', volume: 0.32, label: 'a4_wave_whoosh' }, 36.56, { target: rig_act4 });
  timeline.sfx({ preset: 'pop', volume: 0.32, label: 'a4_wave_pop' }, 36.87, { target: rig_act4 });
  timeline.sfx({ preset: 'whoosh', volume: 0.32, label: 'a4_reveal_whoosh' }, 37.62, { target: rig_act4 });
  timeline.sfx({ preset: 'shutterSnap', volume: 0.32, label: 'a4_reveal_snap' }, 37.89, { target: rig_act4 });
  timeline.sfx({ preset: 'chime', volume: 0.32, label: 'a4_reveal_chime' }, 38.15, { target: rig_act4 });

  const posePresent = library.getPose('pose/present_two_hand');
  const poseProud = library.getPose('pose/proud_hips');
  const poseSalute = library.getPose('pose/salute_nod');
  rig_act4.playPoseTrack(timeline, [
    { u: 0.0, pose: posePresent.bones, expression: 'proud', squash: 1.0 },
    { u: 0.45, pose: poseProud.bones, expression: 'proud', squash: 1.03 },
    { u: 0.85, pose: poseSalute.bones, expression: 'proud', squash: 1.0 },
    { u: 1.0, pose: poseSalute.bones, expression: 'proud', squash: 1.0 },
  ], {
    at: 38.31,
    duration: 5.34,
    interpolation: 'catmull-rom',
    anchor: 'bottom',
    applyRootOffset: false,
    applySquash: true,
    applyExpression: true,
    persist: true,
    advance: false,
    label: 'a4_narrator_salute_hold',
  });
  if (!(rig_act4._appliedAssetIds instanceof Set)) {
    rig_act4._appliedAssetIds = new Set();
  }
  rig_act4._appliedAssetIds.add('pose/present_two_hand');
  rig_act4._appliedAssetIds.add('pose/proud_hips');
  rig_act4._appliedAssetIds.add('pose/salute_nod');

  // =========================================================================
  // GLOBAL CHOREOGRAPHY: Act Transitions, Subtle Camera Motion & Broadcast Fade-Out
  // =========================================================================
  timeline.choreograph(function* (c) {
    const fadeNodes = (nodes, targetOpacity, at, duration, ease = 'power2.out') =>
      nodes.map((n) => c.to(n, { opacity: targetOpacity }, { at, duration, ease }));
    const setNodes = (nodes, propsMap, at) =>
      nodes.map((n) => c.set(n, propsMap, { at }));

    // Act 1 gentle push
    yield c.to(camera, { zoom: 1.015 }, { at: 2.5, duration: 4.5, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 7.5, duration: 3.0, ease: 'power2.inOut' });

    // Transition Act 1 -> Act 2 (10.75s - 11.35s)
    yield c.all(...fadeNodes(actNodes.act1, 0, 10.75, 0.25));
    yield c.all(...setNodes(actNodes.act1, { visible: false }, 11.02));
    yield c.all(...setNodes(actNodes.act2, { visible: true }, 11.05));
    yield c.all(...fadeNodes(actNodes.act2, 1, 11.05, 0.35));

    // Act 2 subtle push
    yield c.to(camera, { zoom: 1.015 }, { at: 14.0, duration: 4.0, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 18.8, duration: 3.5, ease: 'power2.inOut' });

    // Transition Act 2 -> Act 3 (22.75s - 23.35s)
    yield c.all(...fadeNodes(actNodes.act2, 0, 22.75, 0.25));
    yield c.all(...setNodes(actNodes.act2, { visible: false }, 23.02));
    yield c.all(...setNodes(actNodes.act3, { visible: true }, 23.05));
    yield c.all(...fadeNodes(actNodes.act3, 1, 23.05, 0.35));
    yield c.sfx('chime', { at: 29.6, volume: 0.32 });

    // Act 3 subtle push
    yield c.to(camera, { zoom: 1.015 }, { at: 26.8, duration: 4.2, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 31.8, duration: 3.6, ease: 'power2.inOut' });

    // Transition Act 3 -> Act 4 (35.75s - 36.35s)
    yield c.all(...fadeNodes(actNodes.act3, 0, 35.75, 0.25));
    yield c.all(...setNodes(actNodes.act3, { visible: false }, 36.02));
    yield c.all(...setNodes(actNodes.act4, { visible: true }, 36.05));
    yield c.all(...fadeNodes(actNodes.act4, 1, 36.05, 0.35));

    // Act 4 subtle push & broadcast fade-out (after t = 43.0s keyframe!)
    yield c.to(camera, { zoom: 1.01 }, { at: 38.0, duration: 3.2, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 41.5, duration: 1.5, ease: 'power2.inOut' });
    yield c.sfx('chime', { at: 42.2, volume: 0.30 });
    yield c.all(...fadeNodes(actNodes.act4, 0, 43.8, 1.15, 'power2.inOut'));
  }, { at: 0, advance: false });

  // =========================================================================
  // BROADCAST AUDIO: AmbientScore + Foley + MockSilentVoiceAdapter (-14 LUFS)
  // =========================================================================
  timeline.addAmbientScore({
    preset: 'documentary-pulse',
    durationSec: 45.0,
    bpm: 96,
    seed: deriveSeed(2026, 'w7m5_vietnam_world_atlas'),
    volume: 0.72,
    duckTo: 0.65,
    fadeIn: 0.9,
    fadeOut: 1.5,
    tensionCurve: [
      { time: 0.0, tension: 0.42 },
      { time: 11.0, tension: 0.58 },
      { time: 23.0, tension: 0.72 },
      { time: 36.0, tension: 0.48 },
      { time: 45.0, tension: 0.25 },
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

export default { id, width, height, fps, durationInFrames, INLINE_VTT, setup };
