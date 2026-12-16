/**
 * Wave 8 Milestone 6 (W8-M6 / ADR-036) — 55-Second Flagship 3Blue1Brown-Caliber Manim Masterpiece
 * «Vũ Trụ Toán Học Fremion · Wave 8 Manim Mastery»
 *
 * Pure browser-safe ESM (zero static `node:*`, `render/*`, or `studio/*` imports).
 * Integer-frame deterministic across 3,300 frames @ 1920x1080, 60fps.
 *
 * Acts:
 *   Act 1 (0.0s–11.0s)  : Đại Số Tuyến Tính & Ma Trận — LinearTransformGrid v2 (polar decomposition,
 *                         sequential matrices, eigenvectors, determinant area/label), ValueTracker `det_t`,
 *                         TransformMatchingMath v2, MathExpr v2 (`substringsToIsolate`, `write`, `indicatePart`,
 *                         `circumscribePart`), MatrixNode dot-product sweep & Gauss–Jordan RREF row ops.
 *   Act 2 (11.0s–22.0s) : Giải Tích Phức & Phép Biến Đổi Bảo Giác — ComplexPlane (`w = z^2` & pole-safe
 *                         `w = 1/z`), golden unit circle, ValueTracker `theta_z` + AlwaysRedraw live phasor &
 *                         live KaTeX coordinate readout, Euler's Identity (`e^{i\pi} + 1 = 0`) + circumscribePart.
 *   Act 3 (22.0s–34.0s) : Vũ Trụ Hình Học 3D Thuần Canvas2D — Dual Viewport3D (`a3_vp_saddle`: ThreeDAxes +
 *                         saddle ParametricSurface3D + gliding TangentPlane3D + normal + pinNodeTo3D KaTeX +
 *                         moveCamera orbit; `a3_vp_lorenz`: RK4 lorenzAttractor ParametricCurve3D + orbiting
 *                         truncatedIcosahedron Polyhedron3D with explode + Euler V - E + F = 2 KaTeX).
 *   Act 4 (34.0s–45.0s) : Fourier, Taylor, Đồ Thị Dijkstra & Bayes — Sub-act 4A (FourierEpicycles 5-point
 *                         star + Axes sin(x) + TaylorApproximation order 1->5 + SecantSlopeGroup dx 1.4->0.04);
 *                         Sub-act 4B (DiGraph Dijkstra live-synced via bindAdjacencyMatrix to MatrixNode +
 *                         3Blue1Brown SampleSpace Bayes animateWeights + UnitInterval P(H|E) = 0.68).
 *   Act 5 (45.0s–55.0s) : Hình Học Euclid, Boolean 2D & Khúc Vĩ Thanh — Sub-act 5A (3-4-5 right triangle,
 *                         computeCircumcircle, RightAngle, Angle, BraceBetweenPoints + booleanDifference,
 *                         booleanIntersection, Cutout(2 holes)); Sub-act 5B (Obsidian editorial finale + fade-out).
 */

import {
  PALETTE,
  LAYOUT,
  deriveSeed,
  lerp,
  ValueTracker,
  AlwaysRedraw,
  VectorPath,
  TextNode,
  MathExpr,
  TransformMatchingMath,
  indicatePart,
  circumscribePart,
  Axes,
  LinearTransformGrid,
  ComplexPlane,
  MatrixNode,
  computeRrefSteps,
  animateMatrixDotProduct,
  animateRowOperation,
  Camera3D,
  Viewport3D,
  ThreeDAxes,
  TangentPlane3D,
  ParametricSurface3D,
  ParametricCurve3D,
  Polyhedron3D,
  moveCamera,
  vec3Add,
  vec3Scale,
  FourierEpicycles,
  TaylorApproximation,
  createSecantSlopeGroup,
  DiGraph,
  SampleSpace,
  UnitInterval,
  computeCircumcircle,
  RightAngle,
  Angle,
  BraceBetweenPoints,
  RegularPolygon,
  StarPolygon,
  booleanDifference,
  booleanIntersection,
  Cutout,
  CitationBadge,
  SourceWatermark,
  SubtitleTrack,
  TimelineRuler,
  MockSilentVoiceAdapter,
  autoSlackVoiceoverSchedule,
} from '../../src/index.js';

export const id = 'wave8-manim-masterpiece';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 3300;

export const INLINE_VTT = `WEBVTT

00:00:00.500 --> 00:00:03.100
<00:00:00.500>Đại <00:00:00.658>số <00:00:00.815>tuyến <00:00:00.973>tính <00:00:01.130>biến <00:00:01.288>hình <00:00:01.445>học <00:00:01.603>không <00:00:01.760>gian <00:00:01.918>thành <00:00:02.075>ngôn <00:00:02.233>ngữ <00:00:02.390>ma <00:00:02.548>trận <00:00:02.705>thuần <00:00:02.863>khiết.

00:00:03.100 --> 00:00:05.800
<00:00:03.100>Phân <00:00:03.254>tích <00:00:03.408>cực <00:00:03.562>giữ <00:00:03.716>trọn <00:00:03.871>hướng <00:00:04.025>quay, <00:00:04.179>làm <00:00:04.333>nổi <00:00:04.487>bật <00:00:04.641>véctơ <00:00:04.795>riêng <00:00:04.949>và <00:00:05.104>định <00:00:05.258>thức <00:00:05.412>diện <00:00:05.566>tích.

00:00:05.800 --> 00:00:08.400
<00:00:05.800>Từng <00:00:05.968>tích <00:00:06.136>vô <00:00:06.304>hướng <00:00:06.472>ma <00:00:06.640>trận <00:00:06.808>sáng <00:00:06.976>lên <00:00:07.144>khớp <00:00:07.312>nhịp <00:00:07.480>cùng <00:00:07.648>thuật <00:00:07.816>toán <00:00:07.984>khử <00:00:08.152>Gauss–Jordan.

00:00:08.400 --> 00:00:10.900
<00:00:08.400>Mọi <00:00:08.561>công <00:00:08.723>thức <00:00:08.884>KaTeX <00:00:09.045>biến <00:00:09.207>hình <00:00:09.368>mượt <00:00:09.529>mà <00:00:09.691>theo <00:00:09.852>từng <00:00:10.013>phần <00:00:10.175>tử <00:00:10.336>trên <00:00:10.497>nền <00:00:10.659>Obsidian.

00:00:11.200 --> 00:00:13.800
<00:00:11.200>Trên <00:00:11.348>mặt <00:00:11.496>phẳng <00:00:11.645>phức, <00:00:11.793>phép <00:00:11.941>ánh <00:00:12.089>xạ <00:00:12.238>bình <00:00:12.386>phương <00:00:12.534>uốn <00:00:12.682>cong <00:00:12.831>lưới <00:00:12.979>nhưng <00:00:13.127>giữ <00:00:13.275>nguyên <00:00:13.424>góc <00:00:13.572>vuông.

00:00:13.800 --> 00:00:16.500
<00:00:13.800>Đẳng <00:00:13.938>thức <00:00:14.076>Euler <00:00:14.214>kết <00:00:14.352>nối <00:00:14.489>năm <00:00:14.627>hằng <00:00:14.765>số <00:00:14.903>nền <00:00:15.041>tảng <00:00:15.179>của <00:00:15.317>toán <00:00:15.455>học <00:00:15.593>trong <00:00:15.731>một <00:00:15.868>phương <00:00:16.006>trình <00:00:16.144>duy <00:00:16.282>nhất.

00:00:16.500 --> 00:00:19.200
<00:00:16.500>Phép <00:00:16.646>nghịch <00:00:16.791>đảo <00:00:16.937>một <00:00:17.082>chia <00:00:17.228>z <00:00:17.373>tách <00:00:17.519>nhánh <00:00:17.664>an <00:00:17.810>toàn <00:00:17.956>quanh <00:00:18.101>điểm <00:00:18.247>cực <00:00:18.392>mà <00:00:18.538>không <00:00:18.683>rách <00:00:18.829>đường <00:00:18.974>lưới.

00:00:19.200 --> 00:00:21.800
<00:00:19.200>Bộ <00:00:19.326>theo <00:00:19.452>dõi <00:00:19.578>góc <00:00:19.704>pha <00:00:19.830>cập <00:00:19.956>nhật <00:00:20.082>tức <00:00:20.208>thì <00:00:20.334>véctơ <00:00:20.460>đơn <00:00:20.586>vị <00:00:20.712>và <00:00:20.838>tọa <00:00:20.964>độ <00:00:21.090>phức <00:00:21.216>theo <00:00:21.342>thời <00:00:21.468>gian <00:00:21.594>thực.

00:00:22.200 --> 00:00:25.000
<00:00:22.200>Toàn <00:00:22.381>bộ <00:00:22.563>không <00:00:22.744>gian <00:00:22.925>ba <00:00:23.107>chiều <00:00:23.288>được <00:00:23.469>dựng <00:00:23.651>thuần <00:00:23.832>trên <00:00:24.013>Canvas2D <00:00:24.195>mà <00:00:24.376>không <00:00:24.557>cần <00:00:24.739>WebGL.

00:00:25.000 --> 00:00:28.000
<00:00:25.000>Mặt <00:00:25.162>yên <00:00:25.324>ngựa <00:00:25.487>cùng <00:00:25.649>tiếp <00:00:25.811>diện <00:00:25.973>và <00:00:26.136>pháp <00:00:26.298>tuyến <00:00:26.460>trượt <00:00:26.622>mượt <00:00:26.784>trong <00:00:26.947>quỹ <00:00:27.109>đạo <00:00:27.271>camera <00:00:27.433>xoay <00:00:27.596>liên <00:00:27.758>tục.

00:00:28.000 --> 00:00:31.000
<00:00:28.000>Hệ <00:00:28.162>phương <00:00:28.324>trình <00:00:28.487>Lorenz <00:00:28.649>tích <00:00:28.811>phân <00:00:28.973>bậc <00:00:29.136>bốn <00:00:29.298>vẽ <00:00:29.460>nên <00:00:29.622>đôi <00:00:29.784>cánh <00:00:29.947>bướm <00:00:30.109>hỗn <00:00:30.271>loạn <00:00:30.433>sâu <00:00:30.596>ba <00:00:30.758>chiều.

00:00:31.000 --> 00:00:33.800
<00:00:31.000>Khối <00:00:31.151>đa <00:00:31.302>diện <00:00:31.453>sáu <00:00:31.604>mươi <00:00:31.756>đỉnh <00:00:31.907>nở <00:00:32.058>nhẹ <00:00:32.209>từng <00:00:32.360>mặt, <00:00:32.511>chứng <00:00:32.662>minh <00:00:32.813>bất <00:00:32.964>biến <00:00:33.116>Euler <00:00:33.267>luôn <00:00:33.418>bằng <00:00:33.569>hai.

00:00:34.200 --> 00:00:36.800
<00:00:34.200>Các <00:00:34.340>vòng <00:00:34.480>tròn <00:00:34.620>ngoại <00:00:34.760>luân <00:00:34.900>Fourier <00:00:35.040>tổng <00:00:35.180>hợp <00:00:35.320>chính <00:00:35.460>xác <00:00:35.600>ngôi <00:00:35.740>sao <00:00:35.880>năm <00:00:36.020>cánh <00:00:36.160>bằng <00:00:36.300>chuỗi <00:00:36.440>điều <00:00:36.580>hòa.

00:00:36.800 --> 00:00:39.400
<00:00:36.800>Đa <00:00:36.933>thức <00:00:37.065>Taylor <00:00:37.198>bậc <00:00:37.331>năm <00:00:37.463>ôm <00:00:37.596>sát <00:00:37.728>đường <00:00:37.861>sin <00:00:37.994>khi <00:00:38.126>cát <00:00:38.259>tuyến <00:00:38.392>tiến <00:00:38.524>dần <00:00:38.657>về <00:00:38.789>tiếp <00:00:38.922>tuyến <00:00:39.055>tức <00:00:39.187>thời.

00:00:39.600 --> 00:00:42.200
<00:00:39.600>Thuật <00:00:39.740>toán <00:00:39.880>Dijkstra <00:00:40.020>tìm <00:00:40.160>đường <00:00:40.300>đi <00:00:40.440>ngắn <00:00:40.580>nhất <00:00:40.720>và <00:00:40.860>đồng <00:00:41.000>bộ <00:00:41.140>trực <00:00:41.280>tiếp <00:00:41.420>từng <00:00:41.560>ô <00:00:41.700>ma <00:00:41.840>trận <00:00:41.980>kề.

00:00:42.200 --> 00:00:44.800
<00:00:42.200>Không <00:00:42.348>gian <00:00:42.496>mẫu <00:00:42.645>Bayes <00:00:42.793>trực <00:00:42.941>quan <00:00:43.089>hóa <00:00:43.238>xác <00:00:43.386>suất <00:00:43.534>hậu <00:00:43.682>nghiệm <00:00:43.831>đúng <00:00:43.979>sáu <00:00:44.127>mươi <00:00:44.275>tám <00:00:44.424>phần <00:00:44.572>trăm.

00:00:45.200 --> 00:00:47.800
<00:00:45.200>Tam <00:00:45.333>giác <00:00:45.465>vuông <00:00:45.598>ba <00:00:45.731>bốn <00:00:45.863>năm <00:00:45.996>nội <00:00:46.128>tiếp <00:00:46.261>đường <00:00:46.394>tròn <00:00:46.526>chính <00:00:46.659>xác <00:00:46.792>cùng <00:00:46.924>ký <00:00:47.057>hiệu <00:00:47.189>góc <00:00:47.322>và <00:00:47.455>kích <00:00:47.587>thước.

00:00:47.800 --> 00:00:50.400
<00:00:47.800>Phép <00:00:47.926>hiệu, <00:00:48.052>giao <00:00:48.178>và <00:00:48.304>cắt <00:00:48.430>hai <00:00:48.556>lỗ <00:00:48.682>trên <00:00:48.808>đa <00:00:48.934>giác <00:00:49.060>phẳng <00:00:49.186>hoạt <00:00:49.312>động <00:00:49.438>hoàn <00:00:49.564>toàn <00:00:49.690>tất <00:00:49.816>định <00:00:49.942>từng <00:00:50.068>điểm <00:00:50.194>ảnh.

00:00:50.600 --> 00:00:52.600
<00:00:50.600>Tám <00:00:50.728>mươi <00:00:50.856>mô-đun <00:00:50.984>trình <00:00:51.112>duyệt <00:00:51.240>thuần <00:00:51.368>JavaScript <00:00:51.496>hợp <00:00:51.624>nhất <00:00:51.752>toán <00:00:51.880>học <00:00:52.008>Manim <00:00:52.136>ở <00:00:52.264>chuẩn <00:00:52.392>1080p60.

00:00:52.600 --> 00:00:54.500
<00:00:52.600>Fremion <00:00:52.701>Wave <00:00:52.802>8 <00:00:52.903>— <00:00:53.004>kiệt <00:00:53.106>tác <00:00:53.207>trực <00:00:53.308>quan <00:00:53.409>hóa <00:00:53.510>toán <00:00:53.611>học <00:00:53.712>ngoại <00:00:53.813>tuyến, <00:00:53.914>chuẩn <00:00:54.016>âm <00:00:54.117>thanh <00:00:54.218>phát <00:00:54.319>sóng.
`.normalize('NFC');

const CHAPTERS = [
  { id: 'ch_01', title: 'I. Đại Số Tuyến Tính'.normalize('NFC'), startSec: 0.0, time: 0.0 },
  { id: 'ch_02', title: 'II. Giải Tích Phức'.normalize('NFC'), startSec: 11.0, time: 11.0 },
  { id: 'ch_03', title: 'III. Hình Học 3D'.normalize('NFC'), startSec: 22.0, time: 22.0 },
  { id: 'ch_04', title: 'IV. Fourier, Đồ Thị & Bayes'.normalize('NFC'), startSec: 34.0, time: 34.0 },
  { id: 'ch_05', title: 'V. Euclid, Boolean & Vĩ Thanh'.normalize('NFC'), startSec: 45.0, time: 45.0 },
];

const VOICE_BEATS = [
  { id: 'beat_01', chapter: 'ch_01', start: 0.5, end: 3.1, text: 'Đại số tuyến tính biến hình học không gian thành ngôn ngữ ma trận thuần khiết.'.normalize('NFC') },
  { id: 'beat_02', chapter: 'ch_01', start: 3.1, end: 5.8, text: 'Phân tích cực giữ trọn hướng quay, làm nổi bật véctơ riêng và định thức diện tích.'.normalize('NFC') },
  { id: 'beat_03', chapter: 'ch_01', start: 5.8, end: 8.4, text: 'Từng tích vô hướng ma trận sáng lên khớp nhịp cùng thuật toán khử Gauss–Jordan.'.normalize('NFC') },
  { id: 'beat_04', chapter: 'ch_01', start: 8.4, end: 10.9, text: 'Mọi công thức KaTeX biến hình mượt mà theo từng phần tử trên nền Obsidian.'.normalize('NFC') },
  { id: 'beat_05', chapter: 'ch_02', start: 11.2, end: 13.8, text: 'Trên mặt phẳng phức, phép ánh xạ bình phương uốn cong lưới nhưng giữ nguyên góc vuông.'.normalize('NFC') },
  { id: 'beat_06', chapter: 'ch_02', start: 13.8, end: 16.5, text: 'Đẳng thức Euler kết nối năm hằng số nền tảng của toán học trong một phương trình duy nhất.'.normalize('NFC') },
  { id: 'beat_07', chapter: 'ch_02', start: 16.5, end: 19.2, text: 'Phép nghịch đảo một chia z tách nhánh an toàn quanh điểm cực mà không rách đường lưới.'.normalize('NFC') },
  { id: 'beat_08', chapter: 'ch_02', start: 19.2, end: 21.8, text: 'Bộ theo dõi góc pha cập nhật tức thì véctơ đơn vị và tọa độ phức theo thời gian thực.'.normalize('NFC') },
  { id: 'beat_09', chapter: 'ch_03', start: 22.2, end: 25.0, text: 'Toàn bộ không gian ba chiều được dựng thuần trên Canvas2D mà không cần WebGL.'.normalize('NFC') },
  { id: 'beat_10', chapter: 'ch_03', start: 25.0, end: 28.0, text: 'Mặt yên ngựa cùng tiếp diện và pháp tuyến trượt mượt trong quỹ đạo camera xoay liên tục.'.normalize('NFC') },
  { id: 'beat_11', chapter: 'ch_03', start: 28.0, end: 31.0, text: 'Hệ phương trình Lorenz tích phân bậc bốn vẽ nên đôi cánh bướm hỗn loạn sâu ba chiều.'.normalize('NFC') },
  { id: 'beat_12', chapter: 'ch_03', start: 31.0, end: 33.8, text: 'Khối đa diện sáu mươi đỉnh nở nhẹ từng mặt, chứng minh bất biến Euler luôn bằng hai.'.normalize('NFC') },
  { id: 'beat_13', chapter: 'ch_04', start: 34.2, end: 36.8, text: 'Các vòng tròn ngoại luân Fourier tổng hợp chính xác ngôi sao năm cánh bằng chuỗi điều hòa.'.normalize('NFC') },
  { id: 'beat_14', chapter: 'ch_04', start: 36.8, end: 39.4, text: 'Đa thức Taylor bậc năm ôm sát đường sin khi cát tuyến tiến dần về tiếp tuyến tức thời.'.normalize('NFC') },
  { id: 'beat_15', chapter: 'ch_04', start: 39.6, end: 42.2, text: 'Thuật toán Dijkstra tìm đường đi ngắn nhất và đồng bộ trực tiếp từng ô ma trận kề.'.normalize('NFC') },
  { id: 'beat_16', chapter: 'ch_04', start: 42.2, end: 44.8, text: 'Không gian mẫu Bayes trực quan hóa xác suất hậu nghiệm đúng sáu mươi tám phần trăm.'.normalize('NFC') },
  { id: 'beat_17', chapter: 'ch_05', start: 45.2, end: 47.8, text: 'Tam giác vuông ba bốn năm nội tiếp đường tròn chính xác cùng ký hiệu góc và kích thước.'.normalize('NFC') },
  { id: 'beat_18', chapter: 'ch_05', start: 47.8, end: 50.4, text: 'Phép hiệu, giao và cắt hai lỗ trên đa giác phẳng hoạt động hoàn toàn tất định từng điểm ảnh.'.normalize('NFC') },
  { id: 'beat_19', chapter: 'ch_05', start: 50.6, end: 52.6, text: 'Tám mươi mô-đun trình duyệt thuần JavaScript hợp nhất toán học Manim ở chuẩn 1080p60.'.normalize('NFC') },
  { id: 'beat_20', chapter: 'ch_05', start: 52.6, end: 54.5, text: 'Fremion Wave 8 — kiệt tác trực quan hóa toán học ngoại tuyến, chuẩn âm thanh phát sóng.'.normalize('NFC') },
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

function fmtSignedImag(val) {
  const clean = Math.abs(val) < 0.005 ? 0 : val;
  const sign = clean >= 0 ? '+' : '-';
  return `${sign} ${Math.abs(clean).toFixed(2)}i`;
}

export async function setup(ctx) {
  const { stage, timeline, camera, props = {} } = ctx;

  stage.background = PALETTE.bg;

  timeline.loadBeats(
    VOICE_BEATS,
    CHAPTERS.map((c) => ({ id: c.id, title: c.title, startSec: c.startSec })),
  );

  // =========================================================================
  // REGISTERED VALUETRACKERS (Studio v6 #fm-tracker-panel live sliders)
  // =========================================================================
  const detTracker = new ValueTracker(0, { name: 'det_t', min: 0, max: 1, step: 0.01 });
  const thetaTracker = new ValueTracker(0.55, { name: 'theta_z', min: 0, max: 6.28, step: 0.05 });
  stage.registerTracker('det_t', detTracker);
  stage.registerTracker('theta_z', thetaTracker);

  // =========================================================================
  // PERSISTENT HUD (parallax: 0, TimelineRuler y <= 948, SubtitleTrack y <= 930)
  // =========================================================================
  const hudRuler = new TimelineRuler({
    id: 'hud_timeline_ruler',
    durationSec: 55,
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
    fontSize: 21,
    maxWidth: 1120,
    paddingX: 20,
    paddingY: 9,
    activeWordColor: PALETTE.inkPure,
    inactiveWordColor: '#D4D4D8',
  });
  const hudWatermark = new SourceWatermark({
    id: 'hud_watermark',
    text: 'FREMION · WAVE 8 MANIM MASTERY'.normalize('NFC'),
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
    act4a: [],
    act4b: [],
    act5a: [],
    act5b: [],
  };

  // =========================================================================
  // ACT 1 (0.0s - 11.0s, frames 0..660): Đại Số Tuyến Tính & Ma Trận
  // =========================================================================
  const a1_title = new TextNode({
    id: 'a1_title',
    text: '**ĐẠI SỐ TUYẾN TÍNH** · ==Ma Trận & Định Thức=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -385,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
  });
  const a1_subtitle = new TextNode({
    id: 'a1_subtitle',
    text: 'Phân tích cực *Polar* · Véctơ riêng · Khử ~Gauss–Jordan~ & Biến hình KaTeX'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -342,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
  });

  const a1_ltgrid = new LinearTransformGrid({
    id: 'a1_ltgrid',
    x: -380,
    y: -10,
    width: 510,
    height: 410,
    xRange: [-3, 3, 1],
    yRange: [-2.4, 2.4, 1],
    matrices: [
      [1.55, 0.22, -0.18, 0.92],
      [1.18, 0.15, -0.10, 0.96],
    ],
    interpolation: 'polar',
    progress: 0,
    showEigenvectors: true,
    showEigenlines: true,
    showDeterminantArea: true,
    showDeterminantLabel: true,
    basisIColor: PALETTE.accentAmber,
    basisJColor: PALETTE.accentSlate,
    eigenColor: PALETTE.inkPure,
    fontSize: 16,
  });
  a1_ltgrid.addUpdater((node) => {
    node.progress = detTracker.getValue();
  }, { id: 'a1_sync_det_t', priority: 10 });

  const a1_tmath = new TransformMatchingMath({
    id: 'a1_tmath',
    source: new MathExpr({
      id: 'a1_tmath_src',
      latex: 'T(\\vec{v}) = A\\vec{v}',
      fontSize: 30,
      color: PALETTE.inkPure,
      substringsToIsolate: ['A', '\\vec{v}', '='],
    }),
    target: new MathExpr({
      id: 'a1_tmath_dst',
      latex: '\\det(A) = ad - bc',
      fontSize: 30,
      color: PALETTE.accentAmber,
      substringsToIsolate: ['A', '='],
    }),
    x: 335,
    y: -235,
    progress: 0,
    pathArc: 0.45,
    keyMap: { A: 'A', '=': '=' },
  });

  const a1_mat_a = new MatrixNode({
    id: 'a1_mat_a',
    x: 115,
    y: -75,
    rows: [[2, 1], [1, 3]],
    bracketType: 'square',
    cellWidth: 52,
    cellHeight: 38,
    fontSize: 20,
    color: PALETTE.inkPure,
    bracketColor: PALETTE.accentAmber,
    precision: 0,
  });
  const a1_mul_op = new TextNode({
    id: 'a1_mul_op',
    text: '×'.normalize('NFC'),
    x: 215,
    y: -75,
    fontSize: 24,
    fontFamily: 'mono',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
  });
  const a1_mat_b = new MatrixNode({
    id: 'a1_mat_b',
    x: 285,
    y: -75,
    rows: [[1], [2]],
    bracketType: 'square',
    cellWidth: 48,
    cellHeight: 38,
    fontSize: 20,
    color: PALETTE.inkPure,
    bracketColor: PALETTE.accentSlate,
    precision: 0,
  });
  const a1_eq_op = new TextNode({
    id: 'a1_eq_op',
    text: '='.normalize('NFC'),
    x: 355,
    y: -75,
    fontSize: 24,
    fontFamily: 'mono',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
  });
  const a1_mat_out = new MatrixNode({
    id: 'a1_mat_out',
    x: 425,
    y: -75,
    rows: [[0], [0]],
    bracketType: 'square',
    cellWidth: 50,
    cellHeight: 38,
    fontSize: 20,
    color: PALETTE.accentAmber,
    bracketColor: PALETTE.inkPure,
    precision: 0,
  });

  const rrefInput = [[2, 1, 5], [1, 3, 5]];
  const rrefPlan = computeRrefSteps(rrefInput, { augmentedCol: 2 });
  const a1_mat_rref = new MatrixNode({
    id: 'a1_mat_rref',
    x: 335,
    y: 78,
    rows: rrefInput,
    bracketType: 'square',
    augmentedCol: 2,
    rowLabels: ['R1', 'R2'],
    colLabels: ['x', 'y', 'b'],
    cellWidth: 56,
    cellHeight: 36,
    fontSize: 19,
    labelFontSize: 14,
    color: PALETTE.inkPure,
    bracketColor: PALETTE.accentSlate,
    precision: 1,
  });

  const a1_eigen_eq = new MathExpr({
    id: 'a1_eigen_eq',
    latex: 'A\\vec{v} = \\lambda\\vec{v}',
    substringsToIsolate: ['A', '\\lambda', '\\vec{v}'],
    revealMode: 'write',
    revealProgress: 0,
    x: 335,
    y: 222,
    fontSize: 32,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });
  a1_eigen_eq.setColorByTex('\\lambda', PALETTE.accentAmber);

  stage.add(
    a1_title,
    a1_subtitle,
    a1_ltgrid,
    a1_tmath,
    a1_mat_a,
    a1_mul_op,
    a1_mat_b,
    a1_eq_op,
    a1_mat_out,
    a1_mat_rref,
    a1_eigen_eq,
  );
  actNodes.act1.push(
    a1_title,
    a1_subtitle,
    a1_ltgrid,
    a1_tmath,
    a1_mat_a,
    a1_mul_op,
    a1_mat_b,
    a1_eq_op,
    a1_mat_out,
    a1_mat_rref,
    a1_eigen_eq,
  );

  // Act 1 animations & motion-coupled SFX (volume <= 0.30, >= 0.35s spacing)
  timeline.to(detTracker, { value: 1 }, {
    at: 0.6,
    duration: 5.6,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.28 },
    advance: false,
    label: 'a1_polar_warp',
  });
  timeline.to(a1_tmath, { progress: 1 }, {
    at: 3.1,
    duration: 1.5,
    ease: 'power3.inOut',
    sfx: { preset: 'chime', volume: 0.28 },
    advance: false,
    label: 'a1_tmath_morph',
  });
  timeline.set(a1_eigen_eq, { visible: true, opacity: 1 }, { at: 1.55, label: 'a1_eigen_show' });
  timeline.to(a1_eigen_eq, { revealProgress: 1 }, {
    at: 1.6,
    duration: 1.0,
    ease: 'power2.out',
    advance: false,
    label: 'a1_eigen_write',
  });
  animateMatrixDotProduct(timeline, a1_mat_a, a1_mat_b, a1_mat_out, {
    at: 5.8,
    duration: 1.5,
    sfx: false,
    advance: false,
    label: 'a1_mat_dot',
  });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a1_dot_tick_1' }, 5.85, { target: a1_mat_out });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a1_dot_tick_2' }, 6.55, { target: a1_mat_out });

  let rrefCursor = 7.4;
  const rrefStepDur = Math.min(0.7, 2.2 / Math.max(1, rrefPlan.steps.length));
  for (let idx = 0; idx < rrefPlan.steps.length; idx++) {
    animateRowOperation(timeline, a1_mat_rref, rrefPlan.steps[idx], {
      at: rrefCursor,
      duration: rrefStepDur,
      sfx: false,
      advance: false,
      label: `a1_rref_step_${idx}`,
    });
    if (idx === 0 || idx === 2) {
      timeline.sfx({ preset: 'click', volume: 0.26, label: `a1_rref_sfx_${idx}` }, rrefCursor, { target: a1_mat_rref });
    }
    rrefCursor += rrefStepDur + 0.08;
  }

  indicatePart(timeline, a1_eigen_eq, '\\lambda', {
    at: 8.1,
    duration: 0.8,
    color: PALETTE.accentAmber,
    sfx: false,
    advance: false,
    label: 'a1_indicate_lambda',
  });
  circumscribePart(timeline, a1_eigen_eq, 'A', {
    at: 9.0,
    duration: 1.2,
    color: PALETTE.accentAmber,
    sfx: { preset: 'chime', volume: 0.28 },
    advance: false,
    label: 'a1_circumscribe_A',
  });

  // =========================================================================
  // ACT 2 (11.0s - 22.0s, frames 660..1320): Giải Tích Phức & Phép Biến Đổi Bảo Giác
  // =========================================================================
  const a2_title = new TextNode({
    id: 'a2_title',
    text: '**GIẢI TÍCH PHỨC** · ==Phép Biến Đổi Bảo Giác=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -385,
    fontSize: 32,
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
    text: 'Ánh xạ ~w = z²~ · Nghịch đảo an toàn cực ~w = 1/z~ · Đẳng thức **Euler**'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -342,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a2_cplane = new ComplexPlane({
    id: 'a2_cplane',
    x: -360,
    y: -10,
    width: 510,
    height: 410,
    xRange: [-2.8, 2.8, 1],
    yRange: [-2.2, 2.2, 1],
    showPolarGrid: true,
    showBackgroundGrid: true,
    transformedGridColor: 'rgba(96, 165, 250, 0.52)',
    transformedImagGridColor: 'rgba(234, 179, 8, 0.45)',
    xLabel: 'Re(z)',
    yLabel: 'Im(z)',
    opacity: 0,
    visible: false,
  });
  // Golden unit circle |z| = 1
  a2_cplane.plotComplexCurve(
    (u) => ({ re: Math.cos(u), im: Math.sin(u) }),
    {
      id: 'a2_unit_circle',
      tRange: [0, Math.PI * 2],
      samples: 96,
      applyMap: false,
      closed: true,
      stroke: PALETTE.accentAmber,
      strokeWidth: 2.2,
    },
  );

  // Reactive phasor inside ComplexPlane driven by ValueTracker `theta_z`
  const a2_phasor_reactive = new AlwaysRedraw({
    id: 'a2_phasor_reactive',
    keyFn: () => thetaTracker.getValue().toFixed(3),
    builder: () => {
      const th = thetaTracker.getValue();
      return a2_cplane.drawComplexVector(
        { re: Math.cos(th), im: Math.sin(th) },
        {
          attach: false,
          applyMap: false,
          color: PALETTE.accentAmber,
          strokeWidth: 3.0,
          showAngleArc: true,
          angleArcColor: PALETTE.accentSlate,
          angleArcRadius: 36,
        },
      );
    },
  });
  a2_cplane.add(a2_phasor_reactive);

  const a2_map_badge = new TextNode({
    id: 'a2_map_badge',
    text: 'w = z²   →   w = 1/z  (tách nhánh an toàn cực)'.normalize('NFC'),
    x: 340,
    y: -215,
    fontSize: 18,
    fontFamily: 'mono',
    color: PALETTE.accentSlate,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a2_euler_eq = new MathExpr({
    id: 'a2_euler_eq',
    latex: 'e^{i\\pi} + 1 = 0',
    substringsToIsolate: ['e^{i\\pi}', '1', '0'],
    x: 340,
    y: -95,
    fontSize: 48,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });
  a2_euler_eq.setColorByTex('e^{i\\pi}', PALETTE.accentAmber);

  // Top-level AlwaysRedraw live KaTeX readout driven by ValueTracker `theta_z`
  const a2_readout_reactive = new AlwaysRedraw({
    id: 'a2_readout_reactive',
    x: 340,
    y: 62,
    opacity: 0,
    visible: false,
    keyFn: () => thetaTracker.getValue().toFixed(2),
    builder: () => {
      const th = thetaTracker.getValue();
      const c = Math.cos(th);
      const s = Math.sin(th);
      const cStr = (Math.abs(c) < 0.005 ? 0 : c).toFixed(2);
      const latex = `e^{i\\cdot ${th.toFixed(2)}} = ${cStr} ${fmtSignedImag(s)}`;
      return new MathExpr({
        latex,
        x: 0,
        y: 0,
        fontSize: 28,
        color: PALETTE.accentSlate,
      });
    },
  });

  const a2_caption = new TextNode({
    id: 'a2_caption',
    text: 'Phép ánh xạ chỉnh hình bảo toàn góc giao trên toàn mặt phẳng phức'.normalize('NFC'),
    x: 340,
    y: 192,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  stage.add(a2_title, a2_subtitle, a2_cplane, a2_map_badge, a2_euler_eq, a2_readout_reactive, a2_caption);
  actNodes.act2.push(a2_title, a2_subtitle, a2_cplane, a2_map_badge, a2_euler_eq, a2_readout_reactive, a2_caption);

  a2_cplane.animateComplexMap(timeline, 'square', {
    at: 11.4,
    duration: 2.5,
    from: 0,
    to: 0.82,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.28 },
    advance: false,
    label: 'a2_map_square',
  });
  a2_cplane.animateComplexMap(timeline, 'square', {
    at: 15.2,
    duration: 1.0,
    from: 0.82,
    to: 0,
    ease: 'power2.inOut',
    sfx: false,
    advance: false,
    label: 'a2_map_unwind',
  });
  a2_cplane.animateComplexMap(timeline, 'reciprocal', {
    at: 16.5,
    duration: 2.8,
    from: 0,
    to: 0.78,
    ease: 'power2.inOut',
    sfx: { preset: 'whoosh', volume: 0.28 },
    advance: false,
    label: 'a2_map_reciprocal',
  });

  timeline.to(thetaTracker, { value: Math.PI }, {
    at: 11.4,
    duration: 4.0,
    ease: 'power2.inOut',
    advance: false,
    label: 'a2_theta_to_pi',
  });
  timeline.to(thetaTracker, { value: 5.35 }, {
    at: 16.2,
    duration: 5.0,
    ease: 'power2.inOut',
    advance: false,
    label: 'a2_theta_orbit',
  });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a2_phasor_tick' }, 19.3, { target: a2_readout_reactive });

  circumscribePart(timeline, a2_euler_eq, 'e^{i\\pi}', {
    at: 13.4,
    duration: 1.6,
    color: PALETTE.accentAmber,
    sfx: { preset: 'chime', volume: 0.28 },
    advance: false,
    label: 'a2_circumscribe_euler',
  });

  // =========================================================================
  // ACT 3 (22.0s - 34.0s, frames 1320..2040): Vũ Trụ Hình Học 3D Thuần Canvas2D
  // =========================================================================
  const a3_title = new TextNode({
    id: 'a3_title',
    text: '**HÌNH HỌC 3D THUẦN CANVAS2D** · ==Painter Sort & RK4=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -385,
    fontSize: 32,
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
    text: 'Mặt yên ngựa + Tiếp diện trượt · Hệ hỗn loạn ~Lorenz~ · Đa diện **C60**'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -342,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const saddleFn = (u, v) => [u, v, 0.35 * (u * u - v * v)];
  const a3_vp_saddle = new Viewport3D({
    id: 'a3_vp_saddle',
    x: -365,
    y: -32,
    width: 560,
    height: 400,
    borderColor: '#27272A',
    borderWidth: 1,
    clipViewport: true,
    camera3d: new Camera3D({
      phi: 1.06,
      theta: -0.78,
      gamma: 0,
      distance: 10.5,
      focalLength: 10.5,
      zoom: 1.0,
      scalePx: 60,
    }),
    opacity: 0,
    visible: false,
  });
  const a3_axes = new ThreeDAxes({
    xRange: [-2.1, 2.1, 1],
    yRange: [-2.1, 2.1, 1],
    zRange: [-1.7, 1.7, 1],
    showAxisLabels: true,
    showGridXY: true,
    axisColor: '#71717A',
    gridColor: 'rgba(82, 82, 91, 0.4)',
    labelColor: '#D4D4D8',
  });
  const a3_saddle = new ParametricSurface3D({
    preset: 'saddle',
    uRange: [-1.75, 1.75],
    vRange: [-1.75, 1.75],
    uSegments: 16,
    vSegments: 16,
    colorMode: 'height',
    lowColor: PALETTE.accentSlate,
    midColor: '#52525B',
    highColor: PALETTE.accentAmber,
    fillOpacity: 0.62,
    showWireframe: true,
  });
  const a3_tangent = new TangentPlane3D({
    fn: saddleFn,
    u0: -0.75,
    v0: -0.45,
    size: 1.25,
    segments: 5,
    showNormal: true,
    normalColor: PALETTE.accentAmber,
    normalLength: 1.65,
    fill: 'rgba(234, 179, 8, 0.24)',
    stroke: PALETTE.accentAmber,
  });
  a3_vp_saddle.add3D(a3_axes, a3_saddle, a3_tangent);

  const a3_normal_katex = new MathExpr({
    id: 'a3_normal_katex',
    latex: '\\hat{n}(x_0, y_0)',
    x: -365,
    y: -80,
    fontSize: 22,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  const a3_saddle_eq = new MathExpr({
    id: 'a3_saddle_eq',
    latex: 'z = 0.35\\,(x^2 - y^2)',
    x: -365,
    y: 222,
    fontSize: 25,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  const a3_vp_lorenz = new Viewport3D({
    id: 'a3_vp_lorenz',
    x: 365,
    y: -32,
    width: 560,
    height: 400,
    borderColor: '#27272A',
    borderWidth: 1,
    clipViewport: true,
    camera3d: new Camera3D({
      phi: 1.15,
      theta: -1.08,
      gamma: 0,
      distance: 10.8,
      focalLength: 10.8,
      zoom: 1.0,
      scalePx: 58,
    }),
    opacity: 0,
    visible: false,
  });
  const a3_lorenz = new ParametricCurve3D({
    preset: 'lorenzAttractor',
    samples: 1800,
    progress: 0.14,
    stroke: PALETTE.accentSlate,
    strokeWidth: 2.1,
    depthFade: true,
  });
  const a3_poly = new Polyhedron3D({
    preset: 'truncatedIcosahedron',
    radius: 1.08,
    center: [0, 0, 0.12],
    rotation: [0.2, 0.3, 0],
    explode: 0,
    fill: PALETTE.accentSlate,
    pentagonFill: PALETTE.accentAmber,
    stroke: PALETTE.inkPure,
    strokeWidth: 1.0,
    fillOpacity: 0.86,
    opacity: 0,
    visible: false,
  });
  a3_vp_lorenz.add3D(a3_lorenz, a3_poly);

  const a3_lorenz_eq = new MathExpr({
    id: 'a3_lorenz_eq',
    latex: '\\dot{x} = \\sigma(y - x),\\;\\sigma = 10,\\;\\rho = 28',
    x: 365,
    y: 222,
    fontSize: 23,
    color: PALETTE.accentSlate,
    opacity: 0,
    visible: false,
  });

  const a3_euler_poly_eq = new MathExpr({
    id: 'a3_euler_poly_eq',
    latex: 'V - E + F = 60 - 90 + 32 = 2',
    x: 365,
    y: 222,
    fontSize: 24,
    color: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
  });

  stage.add(
    a3_title,
    a3_subtitle,
    a3_vp_saddle,
    a3_normal_katex,
    a3_saddle_eq,
    a3_vp_lorenz,
    a3_lorenz_eq,
    a3_euler_poly_eq,
  );
  actNodes.act3.push(
    a3_title,
    a3_subtitle,
    a3_vp_saddle,
    a3_normal_katex,
    a3_saddle_eq,
    a3_vp_lorenz,
    a3_lorenz_eq,
  );

  // Pin KaTeX normal label to live normal tip of gliding TangentPlane3D
  a3_vp_saddle.pinNodeTo3D(
    a3_normal_katex,
    () => {
      const f = a3_tangent.evaluateFrameAt();
      if (!f) return [0, 0, 1.75];
      return vec3Add(f.point, vec3Scale(f.normal, 1.8));
    },
    { offset: [24, -14], hideWhenBehind: true, priority: 30 },
  );

  // Act 3 animations: saddle orbit + tangent glide + Lorenz progress + C60 explode
  moveCamera(timeline, a3_vp_saddle, { theta: 0.85, phi: 0.94 }, {
    at: 22.3,
    duration: 11.0,
    ease: 'power2.inOut',
    advance: false,
    label: 'a3_saddle_orbit',
  });
  timeline.action(22.4, 10.8, (p) => {
    const ang = -2.2 + p * Math.PI * 1.65;
    a3_tangent.u0 = Number((0.8 * Math.cos(ang)).toFixed(4));
    a3_tangent.v0 = Number((0.7 * Math.sin(ang)).toFixed(4));
  }, {
    target: a3_vp_saddle,
    at: 22.4,
    duration: 10.8,
    ease: 'power2.inOut',
    persist: true,
    advance: false,
    label: 'a3_tangent_glide',
  });

  moveCamera(timeline, a3_vp_lorenz, { theta: -0.38, phi: 1.02 }, {
    at: 22.3,
    duration: 11.0,
    ease: 'power2.inOut',
    advance: false,
    label: 'a3_lorenz_orbit',
  });
  timeline.action(22.3, 6.2, (p) => {
    a3_lorenz.progress = Number(lerp(0.14, 1.0, p).toFixed(4));
  }, {
    target: a3_vp_lorenz,
    at: 22.3,
    duration: 6.2,
    ease: 'power2.inOut',
    persist: true,
    sfx: { preset: 'whoosh', volume: 0.28 },
    advance: false,
    label: 'a3_lorenz_sweep',
  });
  timeline.action(28.8, 4.5, (p) => {
    a3_lorenz.opacity = Number(lerp(1.0, 0.35, Math.min(1, p * 2.5)).toFixed(4));
    a3_poly.visible = true;
    a3_poly.opacity = Number(Math.min(1, p * 3.0).toFixed(4));
    a3_poly.rotation = [0.2 + p * 0.9, 0.3 + p * 1.8, p * 0.4];
    a3_poly.explode = Number((0.24 * Math.sin(p * Math.PI)).toFixed(4));
  }, {
    target: a3_vp_lorenz,
    at: 28.8,
    duration: 4.5,
    ease: 'power2.inOut',
    persist: true,
    advance: false,
    label: 'a3_poly_explode',
  });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a3_tangent_tick' }, 25.1, { target: a3_vp_saddle });
  timeline.sfx({ preset: 'whoosh', volume: 0.26, label: 'a3_lorenz_mid_whoosh' }, 28.1, { target: a3_vp_lorenz });
  timeline.sfx({ preset: 'chime', volume: 0.28, label: 'a3_poly_chime' }, 31.0, { target: a3_vp_lorenz });

  // =========================================================================
  // ACT 4A (34.0s - 39.5s, frames 2040..2370): Fourier Epicycles, Taylor & Secant
  // =========================================================================
  const a4a_title = new TextNode({
    id: 'a4a_title',
    text: '**FOURIER & GIẢI TÍCH** · ==Chuỗi Điều Hòa & Taylor=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -385,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a4a_subtitle = new TextNode({
    id: 'a4a_subtitle',
    text: 'Vòng tròn ngoại luân *DFT* · Đa thức ~Taylor bậc 1→5~ · Cát tuyến → Tiếp tuyến'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -342,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a4_star = new StarPolygon({ n: 5, outerRadius: 155, innerRadius: 72 });
  const a4_fourier = new FourierEpicycles({
    id: 'a4_fourier',
    x: -410,
    y: 0,
    path: a4_star,
    maxHarmonics: 24,
    numHarmonics: 20,
    progress: 0.08,
    traceColor: PALETTE.accentAmber,
    tipColor: PALETTE.accentAmber,
    circleColor: 'rgba(96, 165, 250, 0.36)',
    armColor: '#A1A1AA',
    opacity: 0,
    visible: false,
  });

  const a4_axes = new Axes({
    id: 'a4_axes',
    x: 285,
    y: -18,
    width: 610,
    height: 375,
    xRange: [-3.4, 3.4, 1],
    yRange: [-1.8, 1.8, 1],
    showGrid: true,
    opacity: 0,
    visible: false,
  });
  a4_axes.plot(Math.sin, { id: 'a4_sin_curve', stroke: '#A1A1AA', strokeWidth: 2 });
  const a4_taylor = new TaylorApproximation({
    id: 'a4_taylor',
    axes: a4_axes,
    fn: Math.sin,
    center: 0,
    maxOrder: 7,
    order: 1,
    stroke: PALETTE.accentSlate,
    strokeWidth: 2.8,
  });
  a4_axes.add(a4_taylor);
  const a4_secant = createSecantSlopeGroup(a4_axes, Math.sin, {
    id: 'a4_secant',
    x0: 0.55,
    dx: 1.4,
    showDeltaTriangle: true,
    showSlopeLabel: true,
    secantColor: PALETTE.accentAmber,
    deltaColor: PALETTE.accentSlate,
  });

  const a4a_eq = new MathExpr({
    id: 'a4a_eq',
    latex: '\\sin(x) \\approx x - \\frac{x^3}{3!} + \\frac{x^5}{5!}',
    x: 285,
    y: 230,
    fontSize: 25,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  stage.add(a4a_title, a4a_subtitle, a4_fourier, a4_axes, a4a_eq);
  actNodes.act4a.push(a4a_title, a4a_subtitle, a4_fourier, a4_axes, a4a_eq);

  timeline.to(a4_fourier, { progress: 1.0 }, {
    at: 34.3,
    duration: 4.5,
    ease: 'linear',
    sfx: { preset: 'whoosh', volume: 0.28 },
    advance: false,
    label: 'a4_fourier_trace',
  });
  timeline.to(a4_taylor, { order: 5 }, {
    at: 34.4,
    duration: 3.4,
    ease: 'power2.inOut',
    advance: false,
    label: 'a4_taylor_order',
  });
  timeline.to(a4_secant, { dx: 0.04 }, {
    at: 35.1,
    duration: 3.7,
    ease: 'power2.inOut',
    advance: false,
    label: 'a4_secant_converge',
  });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a4a_taylor_tick' }, 36.8, { target: a4_axes });

  // =========================================================================
  // ACT 4B (39.5s - 45.0s, frames 2370..2700): DiGraph Dijkstra + Adjacency + Bayes
  // =========================================================================
  const a4b_title = new TextNode({
    id: 'a4b_title',
    text: '**ĐỒ THỊ DIJKSTRA & XÁC SUẤT BAYES** · ==Đồng Bộ Trực Tiếp=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -385,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a4b_subtitle = new TextNode({
    id: 'a4b_subtitle',
    text: 'Đường đi ngắn nhất ~Dijkstra~ đồng bộ Ma trận kề · Không gian mẫu **Bayes**'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -342,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a4_digraph = new DiGraph({
    id: 'a4_digraph',
    x: -410,
    y: -115,
    width: 440,
    height: 210,
    vertices: ['A', 'B', 'C', 'D', 'E'],
    edges: [
      ['A', 'B', 4],
      ['A', 'C', 1],
      ['C', 'B', 2],
      ['B', 'C', 3],
      ['B', 'D', 1],
      ['C', 'D', 5],
      ['D', 'E', 2],
    ],
    layout: 'custom',
    vertexPositions: {
      A: [-175, 0],
      B: [-40, -72],
      C: [-40, 72],
      D: [90, 0],
      E: [185, 0],
    },
    showWeights: true,
    vertexRadius: 19,
    opacity: 0,
    visible: false,
  });
  const a4_adj_mat = a4_digraph.toAdjacencyMatrix({
    id: 'a4_adj_mat',
    x: -410,
    y: 148,
    weighted: true,
    cellWidth: 42,
    cellHeight: 30,
    fontSize: 16,
    labelFontSize: 13,
    bracketColor: PALETTE.accentSlate,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });
  a4_digraph.bindAdjacencyMatrix(a4_adj_mat);

  const a4_bayes = new SampleSpace({
    id: 'a4_bayes',
    x: 340,
    y: -88,
    width: 380,
    height: 248,
    title: 'Phân hoạch Bayes P(H | E)'.normalize('NFC'),
    topLabels: ['H', '¬H'],
    showPercentages: true,
    fontSize: 15,
    opacity: 0,
    visible: false,
  });
  a4_bayes
    .divideVertically([0.36, 0.64], { ids: ['H', 'notH'] })
    .subdivide('H', 'y', [0.72, 0.28], {
      ids: ['EH', 'nEH'],
      labels: ['E ∩ H', '¬E ∩ H'],
      colors: [PALETTE.accentAmber, '#17171D'],
    })
    .subdivide('notH', 'y', [0.22, 0.78], {
      ids: ['EnH', 'nEnH'],
      labels: ['E ∩ ¬H', '¬E ∩ ¬H'],
      colors: [PALETTE.accentSlate, '#22222A'],
    });

  const a4_unit = new UnitInterval({
    id: 'a4_unit',
    x: 340,
    y: 138,
    length: 430,
    decimalPlaces: 2,
    opacity: 0,
    visible: false,
  });
  a4_unit.highlightInterval(0, 0.68, { color: PALETTE.accentAmber, openStart: false, openEnd: false });
  a4_unit.addMarker(0.68, {
    label: 'P(H|E) = 0.68',
    color: PALETTE.accentAmber,
    labelDirection: 'above',
    fontSize: 16,
  });

  const a4_bayes_eq = new MathExpr({
    id: 'a4_bayes_eq',
    latex: 'P(H \\mid E) = \\frac{0.17}{0.17 + 0.08} = 0.68',
    x: 340,
    y: 234,
    fontSize: 23,
    color: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
  });

  stage.add(a4b_title, a4b_subtitle, a4_digraph, a4_adj_mat, a4_bayes, a4_unit, a4_bayes_eq);
  actNodes.act4b.push(a4b_title, a4b_subtitle, a4_digraph, a4_adj_mat, a4_bayes, a4_unit, a4_bayes_eq);

  const a4DijResult = a4_digraph.runDijkstra('A', 'E');
  a4_digraph.animateTraversal(timeline, a4DijResult, {
    at: 39.8,
    duration: 4.3,
    sfx: false,
    label: 'a4_dijkstra_run',
  });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a4b_dij_tick_1' }, 39.85, { target: a4_digraph });
  timeline.sfx({ preset: 'tick', volume: 0.26, label: 'a4b_dij_tick_2' }, 41.2, { target: a4_digraph });

  a4_bayes.animateWeights(
    timeline,
    {
      root: [0.20, 0.80],
      H: [0.85, 0.15],
      notH: [0.10, 0.90],
    },
    {
      at: 40.0,
      duration: 2.2,
      ease: 'power2.inOut',
      sfx: false,
      label: 'a4_bayes_weights',
    },
  );
  timeline.sfx({ preset: 'chime', volume: 0.28, label: 'a4b_bayes_chime' }, 42.6, { target: a4_bayes });

  // =========================================================================
  // ACT 5A (45.0s - 50.5s, frames 2700..3030): Hình Học Euclid & Boolean 2D
  // =========================================================================
  const a5a_title = new TextNode({
    id: 'a5a_title',
    text: '**HÌNH HỌC EUCLID & BOOLEAN 2D** · ==Ngoại Tiếp & Cắt Đa Giác=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -385,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a5a_subtitle = new TextNode({
    id: 'a5a_subtitle',
    text: 'Tam giác vuông 3–4–5 ngoại tiếp · ~A \\ B~ · ==A ∩ B== · **Cutout(2 lỗ)**'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -342,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  // Left: 3-4-5 right triangle (legs 280 x 210, hypotenuse 350, circumradius 175)
  const pA = { x: -535, y: 100 };
  const pB = { x: -255, y: 100 };
  const pC = { x: -535, y: -110 };
  const cc = computeCircumcircle(pA, pB, pC);

  const a5_circum = VectorPath.circle(cc.cx, cc.cy, cc.r, {
    id: 'a5_circum',
    stroke: PALETTE.accentSlate,
    strokeWidth: 2,
    lineDash: [6, 5],
    fill: null,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_tri = VectorPath.fromPoints([pA, pB, pC], {
    id: 'a5_tri',
    closed: true,
    stroke: PALETTE.inkPure,
    strokeWidth: 2.5,
    fill: '#17171D',
    fillOpacity: 0.55,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_right = new RightAngle({
    id: 'a5_right',
    vertex: pA,
    p1: pB,
    p2: pC,
    length: 22,
    stroke: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_angle = new Angle({
    id: 'a5_angle',
    vertex: pB,
    p1: pA,
    p2: pC,
    radius: 44,
    dot: true,
    label: '36.9°',
    labelRadius: 74,
    stroke: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_brace = new BraceBetweenPoints({
    id: 'a5_brace',
    p1: pC,
    p2: pB,
    buff: 14,
    direction: -1,
    stroke: '#D4D4D8',
    label: 'Cạnh huyền c = 5'.normalize('NFC'),
    labelColor: PALETTE.inkPure,
    fontSize: 17,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_euclid_eq = new MathExpr({
    id: 'a5_euclid_eq',
    latex: '3^2 + 4^2 = 5^2 \\implies R = \\frac{5}{2}',
    x: -395,
    y: 232,
    fontSize: 24,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  // Right: 2D Boolean Difference, Intersection & Cutout(2 holes)
  const polyHex = new RegularPolygon({ n: 6, radius: 105, x: 170, y: -15 });
  const polyStar = new StarPolygon({ n: 5, outerRadius: 105, innerRadius: 48, x: 268, y: -15 });
  const a5_bool_diff = booleanDifference(polyHex, polyStar, {
    id: 'a5_bool_diff',
    stroke: PALETTE.accentSlate,
    strokeWidth: 2,
    fill: PALETTE.accentSlate,
    fillOpacity: 0.24,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_bool_inter = booleanIntersection(polyHex, polyStar, {
    id: 'a5_bool_inter',
    stroke: PALETTE.accentAmber,
    strokeWidth: 2.6,
    fill: PALETTE.accentAmber,
    fillOpacity: 0.36,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a5_cutout = Cutout(
    VectorPath.rect(450, -120, 215, 215),
    [
      new RegularPolygon({ n: 32, radius: 38, x: 518, y: -48 }),
      new RegularPolygon({ n: 32, radius: 38, x: 598, y: 28 }),
    ],
    {
      id: 'a5_cutout',
      stroke: PALETTE.inkPure,
      strokeWidth: 2.2,
      fill: PALETTE.accentSlate,
      fillOpacity: 0.34,
      opacity: 0,
      visible: false,
    },
  );
  const a5_bool_caption = new TextNode({
    id: 'a5_bool_caption',
    text: 'A \\ B  ·  A ∩ B  ·  Cutout(2 lỗ) — 100% Tất Định'.normalize('NFC'),
    x: 375,
    y: 232,
    fontSize: 19,
    fontFamily: 'mono',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  stage.add(
    a5a_title,
    a5a_subtitle,
    a5_circum,
    a5_tri,
    a5_right,
    a5_angle,
    a5_brace,
    a5_euclid_eq,
    a5_bool_diff,
    a5_bool_inter,
    a5_cutout,
    a5_bool_caption,
  );
  actNodes.act5a.push(
    a5a_title,
    a5a_subtitle,
    a5_circum,
    a5_tri,
    a5_right,
    a5_angle,
    a5_brace,
    a5_euclid_eq,
    a5_bool_diff,
    a5_bool_inter,
    a5_cutout,
    a5_bool_caption,
  );

  timeline.sfx({ preset: 'whoosh', volume: 0.28, label: 'a5a_enter_whoosh' }, 45.2, { target: a5_tri });
  timeline.to(a5_bool_inter, { scaleX: 1.04, scaleY: 1.04 }, {
    at: 47.7,
    duration: 0.9,
    ease: 'power2.inOut',
    sfx: { preset: 'pop', volume: 0.28 },
    advance: false,
    label: 'a5a_bool_pulse',
  });
  timeline.to(a5_bool_inter, { scaleX: 1.0, scaleY: 1.0 }, {
    at: 48.7,
    duration: 0.8,
    ease: 'power2.inOut',
    advance: false,
    label: 'a5a_bool_settle',
  });

  // =========================================================================
  // ACT 5B (50.5s - 55.0s, frames 3030..3300): Obsidian Editorial Finale & Fade-Out
  // =========================================================================
  const a5b_kicker = new TextNode({
    id: 'a5b_kicker',
    text: 'CHƯƠNG V · KHÚC VĨ THANH · WAVE 8 MANIM MASTERY'.normalize('NFC'),
    x: 0,
    y: -220,
    fontSize: 16,
    fontWeight: 700,
    fontFamily: 'mono',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a5b_headline = new TextNode({
    id: 'a5b_headline',
    text: '**Fremion** · ==Wave 8 Manim Mastery=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -148,
    fontSize: 42,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a5b_rule = VectorPath.line(-340, -90, 340, -90, {
    id: 'a5b_rule',
    stroke: PALETTE.accentAmber,
    strokeWidth: 2,
    opacity: 0,
    visible: false,
  });
  const a5b_summary = new TextNode({
    id: 'a5b_summary',
    text: '**Fremion** · ==80 Browser-Safe Modules== · ~Pure JS ESM~ · **1080p60**'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -30,
    fontSize: 24,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a5b_details = new TextNode({
    id: 'a5b_details',
    text: 'Đại số tuyến tính · Giải tích phức · 3D Canvas2D · Fourier · Dijkstra · Bayes · Boolean 2D'.normalize('NFC'),
    x: 0,
    y: 34,
    fontSize: 19,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a5b_eq = new MathExpr({
    id: 'a5b_eq',
    latex: 'e^{i\\pi} + 1 = 0 \\quad \\cdot \\quad V - E + F = 2',
    x: 0,
    y: 118,
    fontSize: 28,
    color: PALETTE.accentAmber,
    opacity: 0,
    visible: false,
  });
  const a5b_cite = new CitationBadge({
    id: 'a5b_cite',
    x: 0,
    y: 215,
    prefix: 'FREMION'.normalize('NFC'),
    source: '100% Offline · Integer-Frame Deterministic · -14.0 LUFS'.normalize('NFC'),
    year: 'Wave 8',
    icon: 'check-circle',
    accentColor: PALETTE.accentAmber,
    textColor: PALETTE.inkPure,
    mutedColor: '#D4D4D8',
    maxWidth: 740,
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  stage.add(a5b_kicker, a5b_headline, a5b_rule, a5b_summary, a5b_details, a5b_eq, a5b_cite);
  actNodes.act5b.push(a5b_kicker, a5b_headline, a5b_rule, a5b_summary, a5b_details, a5b_eq, a5b_cite);

  // =========================================================================
  // GLOBAL CHOREOGRAPHY: Strict Zero-Overlap Act Handoffs & Subtle Camera Motion
  // =========================================================================
  timeline.choreograph(function* (c) {
    const fadeNodes = (nodes, targetOpacity, at, duration, ease = 'power2.out') =>
      nodes.map((n) => c.to(n, { opacity: targetOpacity }, { at, duration, ease }));
    const setNodes = (nodes, propsMap, at) =>
      nodes.map((n) => c.set(n, propsMap, { at }));

    // Act 1 gentle push
    yield c.to(camera, { zoom: 1.012 }, { at: 2.2, duration: 4.0, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 6.8, duration: 3.4, ease: 'power2.inOut' });

    // Strict zero-overlap transition: Act 1 -> Act 2
    yield c.all(...fadeNodes(actNodes.act1, 0, 10.65, 0.25));
    yield c.all(...setNodes(actNodes.act1, { visible: false }, 10.92));
    yield c.all(...setNodes(actNodes.act2, { visible: true }, 11.00));
    yield c.all(...fadeNodes(actNodes.act2, 1, 11.00, 0.30));

    // Act 2 subtle push
    yield c.to(camera, { zoom: 1.012 }, { at: 13.8, duration: 3.6, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 18.0, duration: 3.2, ease: 'power2.inOut' });

    // Strict zero-overlap transition: Act 2 -> Act 3
    yield c.all(...fadeNodes(actNodes.act2, 0, 21.65, 0.25));
    yield c.all(...setNodes(actNodes.act2, { visible: false }, 21.92));
    yield c.all(...setNodes(actNodes.act3, { visible: true }, 22.00));
    yield c.all(...fadeNodes(actNodes.act3, 1, 22.00, 0.30));

    // Act 3 subtle push + strict zero-overlap Lorenz ODE -> Euler Polyhedron equation swap
    yield c.to(camera, { zoom: 1.012 }, { at: 24.8, duration: 4.0, ease: 'power2.inOut' });
    yield c.to(a3_lorenz_eq, { opacity: 0 }, { at: 28.48, duration: 0.22, ease: 'power2.out' });
    yield c.set(a3_lorenz_eq, { visible: false }, { at: 28.72 });
    yield c.set(a3_euler_poly_eq, { visible: true }, { at: 28.80 });
    yield c.to(a3_euler_poly_eq, { opacity: 1 }, { at: 28.80, duration: 0.28, ease: 'power2.out' });
    yield c.to(camera, { zoom: 1.0 }, { at: 29.4, duration: 3.8, ease: 'power2.inOut' });

    // Strict zero-overlap transition: Act 3 -> Act 4A
    const act3ExitNodes = [...actNodes.act3.filter((n) => n !== a3_lorenz_eq), a3_euler_poly_eq];
    yield c.all(...fadeNodes(act3ExitNodes, 0, 33.65, 0.25));
    yield c.all(...setNodes(act3ExitNodes, { visible: false }, 33.92));
    yield c.all(...setNodes(actNodes.act4a, { visible: true }, 34.00));
    yield c.all(...fadeNodes(actNodes.act4a, 1, 34.00, 0.25));

    // Strict zero-overlap transition: Act 4A -> Act 4B
    yield c.all(...fadeNodes(actNodes.act4a, 0, 39.15, 0.23));
    yield c.all(...setNodes(actNodes.act4a, { visible: false }, 39.40));
    yield c.all(...setNodes(actNodes.act4b, { visible: true }, 39.50));
    yield c.all(...fadeNodes(actNodes.act4b, 1, 39.50, 0.25));

    // Strict zero-overlap transition: Act 4B -> Act 5A
    yield c.all(...fadeNodes(actNodes.act4b, 0, 44.65, 0.23));
    yield c.all(...setNodes(actNodes.act4b, { visible: false }, 44.90));
    yield c.all(...setNodes(actNodes.act5a, { visible: true }, 45.00));
    yield c.all(...fadeNodes(actNodes.act5a, 1, 45.00, 0.25));

    // Strict zero-overlap transition: Act 5A -> Act 5B (Finale)
    yield c.all(...fadeNodes(actNodes.act5a, 0, 50.15, 0.23));
    yield c.all(...setNodes(actNodes.act5a, { visible: false }, 50.40));
    yield c.all(...setNodes(actNodes.act5b, { visible: true }, 50.50));
    yield c.all(...fadeNodes(actNodes.act5b, 1, 50.50, 0.35));
    yield c.sfx('chime', { at: 50.65, volume: 0.28 });

    // Finale gentle push & graceful broadcast fade-out (after t = 52.5s keyframe)
    yield c.to(camera, { zoom: 1.012 }, { at: 50.9, duration: 2.0, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 53.0, duration: 1.6, ease: 'power2.inOut' });
    yield c.sfx('chime', { at: 52.65, volume: 0.26 });
    yield c.all(...fadeNodes(actNodes.act5b, 0, 53.6, 1.25, 'power2.inOut'));
  }, { at: 0, advance: false });

  // =========================================================================
  // BROADCAST AUDIO: AmbientScore + Foley + MockSilentVoiceAdapter (-14 LUFS)
  // =========================================================================
  timeline.addAmbientScore({
    preset: 'minimal-clarity',
    durationSec: 55.0,
    bpm: 84,
    seed: deriveSeed(2026, 'w8m6_manim_masterpiece'),
    volume: 0.72,
    duckTo: 0.65,
    fadeIn: 1.0,
    fadeOut: 1.6,
    tensionCurve: [
      { time: 0.0, tension: 0.38 },
      { time: 11.0, tension: 0.52 },
      { time: 22.0, tension: 0.70 },
      { time: 34.0, tension: 0.64 },
      { time: 45.0, tension: 0.50 },
      { time: 55.0, tension: 0.22 },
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
