/**
 * Wave 5 Milestone 6 (W5-M6) — Flagship 90-Second Living Explainer
 * «Từ Dao Động Đến Trí Tuệ»
 *
 * Pure browser-safe ESM (zero static `node:*`, `render/*`, or `studio/*` imports).
 * Integer-frame deterministic across 5,400 frames @ 1920x1080, 60fps.
 */

import {
  PALETTE,
  LAYOUT,
  deriveSeed,
  VectorPath,
  TextNode,
  Group,
  MathExpr,
  MathDerivation,
  TransformMatchingMath,
  CodeBlock,
  CODE_THEMES,
  patienceDiff,
  createNewtonsCradle,
  AgentSim2D,
  AlgoTrace,
  NeuralNetViz,
  StickCharacterRig,
  SpringRibbon,
  SwingSmear,
  FeatheredHalo,
  ImpactFrameFX,
  scheduleImpactFrames,
  VectorField2D,
  computeLinearEigenmodes,
  Molecule2D,
  Iso3D,
  GeoMap2D,
  ArchivalMedia,
  MultiPlaneMedia,
  StackedAreaSeries,
  DecimalNumber,
  Odometer,
  Particles,
  TracedPath,
  EditorialCallout,
  LowerThird,
  CitationBadge,
  SourceWatermark,
  SvgIcon,
  SubtitleTrack,
  TimelineRuler,
  SpatialWorld,
  CameraJourney,
  MockSilentVoiceAdapter,
  autoSlackVoiceoverSchedule,
} from '../../src/index.js';

export const id = 'wave5-living-explainer';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 5400;

export const INLINE_VTT = `WEBVTT

00:00:00.000 --> 00:00:02.600
<00:00:00.000>Một <00:00:00.163>viên <00:00:00.326>bi <00:00:00.489>chạm <00:00:00.652>nhẹ, <00:00:00.815>năng <00:00:00.978>lượng <00:00:01.141>truyền <00:00:01.304>xuyên <00:00:01.467>hàng <00:00:01.630>thép <00:00:01.793>không <00:00:01.956>mất <00:00:02.119>nhịp.

00:00:02.600 --> 00:00:05.800
<00:00:02.600>Cơ <00:00:02.831>chế <00:00:03.062>tất <00:00:03.294>định <00:00:03.525>đánh <00:00:03.756>thức <00:00:03.987>con <00:00:04.218>lắc <00:00:04.450>trên <00:00:04.681>từng <00:00:04.912>khung <00:00:05.143>hình <00:00:05.375>nguyên.

00:00:05.800 --> 00:00:08.600
<00:00:05.800>Phương <00:00:06.002>trình <00:00:06.205>vi <00:00:06.407>phân <00:00:06.610>giữ <00:00:06.812>trọn <00:00:07.015>bảo <00:00:07.217>toàn <00:00:07.420>cơ <00:00:07.622>năng <00:00:07.825>qua <00:00:08.027>mọi <00:00:08.230>chu <00:00:08.432>kỳ.

00:00:08.600 --> 00:00:12.200
<00:00:08.600>Nhịp <00:00:08.842>vung <00:00:09.083>tay <00:00:09.325>của <00:00:09.567>nhân <00:00:09.808>vật <00:00:10.050>khóa <00:00:10.292>khớp <00:00:10.533>với <00:00:10.775>dải <00:00:11.017>ruy-băng <00:00:11.258>đàn <00:00:11.500>hồi.

00:00:12.200 --> 00:00:15.000
<00:00:12.200>Một <00:00:12.419>giọt <00:00:12.639>cơ <00:00:12.858>học <00:00:13.077>đơn <00:00:13.297>giản <00:00:13.516>mở <00:00:13.735>ra <00:00:13.955>ngôn <00:00:14.174>ngữ <00:00:14.393>động <00:00:14.613>lực <00:00:14.832>học.

00:00:15.000 --> 00:00:18.000
<00:00:15.000>Rời <00:00:15.201>khỏi <00:00:15.403>quỹ <00:00:15.604>đạo <00:00:15.806>đơn <00:00:16.007>lẻ, <00:00:16.209>ta <00:00:16.410>bước <00:00:16.611>vào <00:00:16.813>không <00:00:17.014>gian <00:00:17.216>pha <00:00:17.417>hai <00:00:17.619>chiều.

00:00:18.000 --> 00:00:20.500
<00:00:18.000>Dòng <00:00:18.181>chảy <00:00:18.362>liên <00:00:18.542>tục <00:00:18.723>cuộn <00:00:18.904>xoáy <00:00:19.085>về <00:00:19.265>tâm <00:00:19.446>hút <00:00:19.627>theo <00:00:19.808>các <00:00:19.988>vectơ <00:00:20.169>riêng.

00:00:20.500 --> 00:00:23.900
<00:00:20.500>Giá <00:00:20.728>trị <00:00:20.957>riêng <00:00:21.185>định <00:00:21.413>đoạt <00:00:21.641>liệu <00:00:21.870>hệ <00:00:22.098>thống <00:00:22.326>hội <00:00:22.555>tụ <00:00:22.783>ổn <00:00:23.011>định <00:00:23.240>hay <00:00:23.468>phân <00:00:23.696>kỳ.

00:00:23.900 --> 00:00:26.600
<00:00:23.900>Mặt <00:00:24.081>cắt <00:00:24.263>nón <00:00:24.444>ba <00:00:24.625>chiều <00:00:24.807>lộ <00:00:24.988>rõ <00:00:25.169>giao <00:00:25.351>tuyến <00:00:25.532>elip <00:00:25.713>trên <00:00:25.895>mặt <00:00:26.076>phẳng <00:00:26.257>nghiêng.

00:00:26.600 --> 00:00:30.000
<00:00:26.600>Đại <00:00:26.828>số <00:00:27.057>tuyến <00:00:27.285>tính <00:00:27.513>thu <00:00:27.741>gọn <00:00:27.970>biển <00:00:28.198>dòng <00:00:28.426>chảy <00:00:28.655>thành <00:00:28.883>hai <00:00:29.111>hướng <00:00:29.340>bất <00:00:29.568>biến.

00:00:30.000 --> 00:00:32.600
<00:00:30.000>Thu <00:00:30.188>nhỏ <00:00:30.376>xuống <00:00:30.564>thang <00:00:30.752>nguyên <00:00:30.940>tử, <00:00:31.128>cộng <00:00:31.316>hưởng <00:00:31.504>điện <00:00:31.692>tử <00:00:31.880>không <00:00:32.068>đứng <00:00:32.256>yên.

00:00:32.600 --> 00:00:36.100
<00:00:32.600>Mũi <00:00:32.853>tên <00:00:33.106>cong <00:00:33.359>dẫn <00:00:33.612>đường <00:00:33.865>cho <00:00:34.118>cặp <00:00:34.372>electron <00:00:34.625>xoay <00:00:34.878>quanh <00:00:35.131>vòng <00:00:35.384>thơm.

00:00:36.100 --> 00:00:39.000
<00:00:36.100>Bóng <00:00:36.310>đổ <00:00:36.519>chiều <00:00:36.729>sâu <00:00:36.939>tách <00:00:37.149>biệt <00:00:37.358>từng <00:00:37.568>lớp <00:00:37.778>liên <00:00:37.988>kết <00:00:38.197>trong <00:00:38.407>phân <00:00:38.617>tử.

00:00:39.000 --> 00:00:41.600
<00:00:39.000>Năng <00:00:39.188>lượng <00:00:39.376>tự <00:00:39.564>do <00:00:39.752>Gibbs <00:00:39.940>cân <00:00:40.128>bằng <00:00:40.316>entanpi <00:00:40.504>và <00:00:40.692>độ <00:00:40.880>hỗn <00:00:41.068>loạn <00:00:41.256>entropy.

00:00:41.600 --> 00:00:45.000
<00:00:41.600>Cộng <00:00:41.846>hưởng <00:00:42.092>vi <00:00:42.338>mô <00:00:42.584>là <00:00:42.830>nhịp <00:00:43.076>tim <00:00:43.322>tạo <00:00:43.568>nên <00:00:43.814>bền <00:00:44.060>vững <00:00:44.306>hóa <00:00:44.552>học.

00:00:45.000 --> 00:00:48.200
<00:00:45.000>Khi <00:00:45.215>quy <00:00:45.430>tắc <00:00:45.645>cục <00:00:45.860>bộ <00:00:46.074>nhân <00:00:46.289>rộng, <00:00:46.504>mạng <00:00:46.719>lưới <00:00:46.934>quốc <00:00:47.149>gia <00:00:47.364>định <00:00:47.579>hình <00:00:47.794>làn <00:00:48.009>sóng.

00:00:48.200 --> 00:00:51.800
<00:00:48.200>Ba <00:00:48.460>vùng <00:00:48.721>động <00:00:48.981>lực <00:00:49.242>tại <00:00:49.502>Việt <00:00:49.762>Nam <00:00:50.023>nối <00:00:50.283>liền <00:00:50.544>hành <00:00:50.804>lang <00:00:51.064>lan <00:00:51.325>truyền.

00:00:51.800 --> 00:00:54.200
<00:00:51.800>Từ <00:00:51.974>bản <00:00:52.147>thảo <00:00:52.321>cổ <00:00:52.494>sang <00:00:52.668>mô <00:00:52.842>phỏng <00:00:53.015>tác <00:00:53.189>nhân, <00:00:53.362>trạng <00:00:53.536>thái <00:00:53.709>chuyển <00:00:53.883>liên <00:00:54.057>hoàn.

00:00:54.200 --> 00:00:57.400
<00:00:54.200>Số <00:00:54.415>ca <00:00:54.630>nhiễm <00:00:54.845>bùng <00:00:55.060>lên <00:00:55.274>rồi <00:00:55.489>thoái <00:00:55.704>trào <00:00:55.919>trên <00:00:56.134>đồ <00:00:56.349>thị <00:00:56.564>miền <00:00:56.779>hồi <00:00:56.994>phục.

00:00:57.400 --> 00:01:00.000
<00:00:57.400>Một <00:00:57.563>trăm <00:00:57.726>tám <00:00:57.889>mươi <00:00:58.052>tác <00:00:58.215>nhân <00:00:58.378>phơi <00:00:58.541>bày <00:00:58.704>quy <00:00:58.867>luật <00:00:59.030>tập <00:00:59.193>thể <00:00:59.356>tự <00:00:59.519>tổ <00:00:59.682>chức.

00:01:00.000 --> 00:01:02.800
<00:01:00.000>Từ <00:01:00.175>quan <00:01:00.351>sát <00:01:00.526>lan <00:01:00.702>truyền, <00:01:00.877>trí <00:01:01.053>tuệ <00:01:01.228>nhân <00:01:01.404>tạo <00:01:01.579>tìm <00:01:01.755>đường <00:01:01.930>tối <00:01:02.106>ưu <00:01:02.281>đồ <00:01:02.457>thị.

00:01:02.800 --> 00:01:06.200
<00:01:02.800>Thuật <00:01:03.046>toán <00:01:03.292>A-sao <00:01:03.538>cân <00:01:03.784>đối <00:01:04.030>chi <00:01:04.276>phí <00:01:04.522>thực <00:01:04.768>tế <00:01:05.014>và <00:01:05.260>hàm <00:01:05.506>ước <00:01:05.752>lượng.

00:01:06.200 --> 00:01:08.700
<00:01:06.200>Bản <00:01:06.357>vá <00:01:06.513>mã <00:01:06.670>nguồn <00:01:06.827>chuyển <00:01:06.983>từ <00:01:07.140>ước <00:01:07.297>lượng <00:01:07.453>thô <00:01:07.610>sang <00:01:07.767>chuẩn <00:01:07.923>hóa <00:01:08.080>hàm <00:01:08.237>đánh <00:01:08.393>giá.

00:01:08.700 --> 00:01:12.200
<00:01:08.700>Mạng <00:01:08.935>nơ-ron <00:01:09.170>uốn <00:01:09.405>cong <00:01:09.640>ranh <00:01:09.875>giới <00:01:10.110>phi <00:01:10.345>tuyến <00:01:10.580>trên <00:01:10.815>dữ <00:01:11.050>liệu <00:01:11.285>xoắn <00:01:11.520>ốc.

00:01:12.200 --> 00:01:15.000
<00:01:12.200>Tối <00:01:12.388>ưu <00:01:12.576>Adam <00:01:12.764>hạ <00:01:12.952>dần <00:01:13.140>hàm <00:01:13.328>mất <00:01:13.516>mát <00:01:13.704>qua <00:01:13.892>từng <00:01:14.080>bước <00:01:14.268>lan <00:01:14.456>truyền <00:01:14.644>ngược.

00:01:15.000 --> 00:01:17.800
<00:01:15.000>Nhìn <00:01:15.202>lại <00:01:15.405>hành <00:01:15.607>trình <00:01:15.810>từ <00:01:16.012>cơ <00:01:16.215>học, <00:01:16.417>trường <00:01:16.620>dòng <00:01:16.822>đến <00:01:17.025>mạng <00:01:17.227>trí <00:01:17.430>tuệ.

00:01:17.800 --> 00:01:20.400
<00:01:17.800>Mọi <00:01:18.004>hệ <00:01:18.207>thống <00:01:18.411>phức <00:01:18.615>tạp <00:01:18.818>hội <00:01:19.022>tụ <00:01:19.226>về <00:01:19.429>toán <00:01:19.633>tử <00:01:19.837>cập <00:01:20.040>nhật <00:01:20.244>tất <00:01:20.448>định.

00:01:20.400 --> 00:01:23.500
<00:01:20.400>Khoảnh <00:01:20.608>khắc <00:01:20.816>hợp <00:01:21.024>nhất <00:01:21.232>năm <00:01:21.440>nghìn <00:01:21.648>bốn <00:01:21.856>trăm <00:01:22.064>khung <00:01:22.272>hình <00:01:22.480>khóa <00:01:22.688>chặt <00:01:22.896>nhịp <00:01:23.104>toán.

00:01:23.500 --> 00:01:27.000
<00:01:23.500>Thu <00:01:23.735>phóng <00:01:23.970>toàn <00:01:24.205>cảnh <00:01:24.440>phơi <00:01:24.675>bày <00:01:24.910>sáu <00:01:25.145>thế <00:01:25.380>giới <00:01:25.615>trên <00:01:25.850>bản <00:01:26.085>đồ <00:01:26.320>hình <00:01:26.555>sin.

00:01:27.000 --> 00:01:30.000
<00:01:27.000>Từ <00:01:27.201>dao <00:01:27.402>động <00:01:27.604>đầu <00:01:27.805>tiên <00:01:28.007>đến <00:01:28.208>trí <00:01:28.410>tuệ, <00:01:28.611>tất <00:01:28.812>cả <00:01:29.014>nằm <00:01:29.215>trọn <00:01:29.417>trong <00:01:29.618>toán <00:01:29.820>học.
`.normalize('NFC');

const CHAPTERS = [
  { id: 'ch_01', title: 'I. Dao Động'.normalize('NFC'), startSec: 0.0, time: 0.0, zone: 'act1_oscillation', x: -2600, y: -900, accent: '#EAB308' },
  { id: 'ch_02', title: 'II. Trường Dòng'.normalize('NFC'), startSec: 15.0, time: 15.0, zone: 'act2_flow', x: 0, y: -900, accent: '#60A5FA' },
  { id: 'ch_03', title: 'III. Phản Ứng'.normalize('NFC'), startSec: 30.0, time: 30.0, zone: 'act3_chemistry', x: 2600, y: -900, accent: '#14B8A6' },
  { id: 'ch_04', title: 'IV. Lan Truyền'.normalize('NFC'), startSec: 45.0, time: 45.0, zone: 'act4_society', x: 2600, y: 900, accent: '#60A5FA' },
  { id: 'ch_05', title: 'V. Trí Tuệ'.normalize('NFC'), startSec: 60.0, time: 60.0, zone: 'act5_intelligence', x: 0, y: 900, accent: '#EAB308' },
  { id: 'ch_06', title: 'VI. Hợp Nhất'.normalize('NFC'), startSec: 75.0, time: 75.0, zone: 'act6_synthesis', x: -2600, y: 900, accent: '#EAB308' },
];

const VOICE_BEATS = [
  { id: 'beat_01', chapter: 'ch_01', start: 0.0, end: 2.6, text: 'Một viên bi chạm nhẹ, năng lượng truyền xuyên hàng thép không mất nhịp.'.normalize('NFC') },
  { id: 'beat_02', chapter: 'ch_01', start: 2.6, end: 5.8, text: 'Cơ chế tất định đánh thức con lắc trên từng khung hình nguyên.'.normalize('NFC') },
  { id: 'beat_03', chapter: 'ch_01', start: 5.8, end: 8.6, text: 'Phương trình vi phân giữ trọn bảo toàn cơ năng qua mọi chu kỳ.'.normalize('NFC') },
  { id: 'beat_04', chapter: 'ch_01', start: 8.6, end: 12.2, text: 'Nhịp vung tay của nhân vật khóa khớp với dải ruy-băng đàn hồi.'.normalize('NFC') },
  { id: 'beat_05', chapter: 'ch_01', start: 12.2, end: 15.0, text: 'Một giọt cơ học đơn giản mở ra ngôn ngữ động lực học.'.normalize('NFC') },
  { id: 'beat_06', chapter: 'ch_02', start: 15.0, end: 18.0, text: 'Rời khỏi quỹ đạo đơn lẻ, ta bước vào không gian pha hai chiều.'.normalize('NFC') },
  { id: 'beat_07', chapter: 'ch_02', start: 18.0, end: 20.5, text: 'Dòng chảy liên tục cuộn xoáy về tâm hút theo các vectơ riêng.'.normalize('NFC') },
  { id: 'beat_08', chapter: 'ch_02', start: 20.5, end: 23.9, text: 'Giá trị riêng định đoạt liệu hệ thống hội tụ ổn định hay phân kỳ.'.normalize('NFC') },
  { id: 'beat_09', chapter: 'ch_02', start: 23.9, end: 26.6, text: 'Mặt cắt nón ba chiều lộ rõ giao tuyến elip trên mặt phẳng nghiêng.'.normalize('NFC') },
  { id: 'beat_10', chapter: 'ch_02', start: 26.6, end: 30.0, text: 'Đại số tuyến tính thu gọn biển dòng chảy thành hai hướng bất biến.'.normalize('NFC') },
  { id: 'beat_11', chapter: 'ch_03', start: 30.0, end: 32.6, text: 'Thu nhỏ xuống thang nguyên tử, cộng hưởng điện tử không đứng yên.'.normalize('NFC') },
  { id: 'beat_12', chapter: 'ch_03', start: 32.6, end: 36.1, text: 'Mũi tên cong dẫn đường cho cặp electron xoay quanh vòng thơm.'.normalize('NFC') },
  { id: 'beat_13', chapter: 'ch_03', start: 36.1, end: 39.0, text: 'Bóng đổ chiều sâu tách biệt từng lớp liên kết trong phân tử.'.normalize('NFC') },
  { id: 'beat_14', chapter: 'ch_03', start: 39.0, end: 41.6, text: 'Năng lượng tự do Gibbs cân bằng entanpi và độ hỗn loạn entropy.'.normalize('NFC') },
  { id: 'beat_15', chapter: 'ch_03', start: 41.6, end: 45.0, text: 'Cộng hưởng vi mô là nhịp tim tạo nên bền vững hóa học.'.normalize('NFC') },
  { id: 'beat_16', chapter: 'ch_04', start: 45.0, end: 48.2, text: 'Khi quy tắc cục bộ nhân rộng, mạng lưới quốc gia định hình làn sóng.'.normalize('NFC') },
  { id: 'beat_17', chapter: 'ch_04', start: 48.2, end: 51.8, text: 'Ba vùng động lực tại Việt Nam nối liền hành lang lan truyền.'.normalize('NFC') },
  { id: 'beat_18', chapter: 'ch_04', start: 51.8, end: 54.2, text: 'Từ bản thảo cổ sang mô phỏng tác nhân, trạng thái chuyển liên hoàn.'.normalize('NFC') },
  { id: 'beat_19', chapter: 'ch_04', start: 54.2, end: 57.4, text: 'Số ca nhiễm bùng lên rồi thoái trào trên đồ thị miền hồi phục.'.normalize('NFC') },
  { id: 'beat_20', chapter: 'ch_04', start: 57.4, end: 60.0, text: 'Một trăm tám mươi tác nhân phơi bày quy luật tập thể tự tổ chức.'.normalize('NFC') },
  { id: 'beat_21', chapter: 'ch_05', start: 60.0, end: 62.8, text: 'Từ quan sát lan truyền, trí tuệ nhân tạo tìm đường tối ưu đồ thị.'.normalize('NFC') },
  { id: 'beat_22', chapter: 'ch_05', start: 62.8, end: 66.2, text: 'Thuật toán A-sao cân đối chi phí thực tế và hàm ước lượng.'.normalize('NFC') },
  { id: 'beat_23', chapter: 'ch_05', start: 66.2, end: 68.7, text: 'Bản vá mã nguồn chuyển từ ước lượng thô sang chuẩn hóa hàm đánh giá.'.normalize('NFC') },
  { id: 'beat_24', chapter: 'ch_05', start: 68.7, end: 72.2, text: 'Mạng nơ-ron uốn cong ranh giới phi tuyến trên dữ liệu xoắn ốc.'.normalize('NFC') },
  { id: 'beat_25', chapter: 'ch_05', start: 72.2, end: 75.0, text: 'Tối ưu Adam hạ dần hàm mất mát qua từng bước lan truyền ngược.'.normalize('NFC') },
  { id: 'beat_26', chapter: 'ch_06', start: 75.0, end: 77.8, text: 'Nhìn lại hành trình từ cơ học, trường dòng đến mạng trí tuệ.'.normalize('NFC') },
  { id: 'beat_27', chapter: 'ch_06', start: 77.8, end: 80.4, text: 'Mọi hệ thống phức tạp hội tụ về toán tử cập nhật tất định.'.normalize('NFC') },
  { id: 'beat_28', chapter: 'ch_06', start: 80.4, end: 83.5, text: 'Khoảnh khắc hợp nhất năm nghìn bốn trăm khung hình khóa chặt nhịp toán.'.normalize('NFC') },
  { id: 'beat_29', chapter: 'ch_06', start: 83.5, end: 87.0, text: 'Thu phóng toàn cảnh phơi bày sáu thế giới trên bản đồ hình sin.'.normalize('NFC') },
  { id: 'beat_30', chapter: 'ch_06', start: 87.0, end: 90.0, text: 'Từ dao động đầu tiên đến trí tuệ, tất cả nằm trọn trong toán học.'.normalize('NFC') },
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

function buildLinearCurvePoints(x0, y0, x1, y1) {
  return [
    { x: x0, y: y0 },
    { x: x0 + (x1 - x0) * 0.5, y: y0 + (y1 - y0) * 0.5 },
    { x: x1, y: y1 },
  ];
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

  // Deterministic stage backdrop (#060608)
  stage.background = PALETTE.bg;

  // 1. SpatialWorld 3x2 Serpentine Grid + CameraJourney
  const world = new SpatialWorld({
    width: LAYOUT.width,
    height: LAYOUT.height,
    gutterX: 680,
    gutterY: 720,
  });
  for (const ch of CHAPTERS) {
    world.addZone({
      id: ch.zone,
      label: ch.title,
      x: ch.x,
      y: ch.y,
      width: LAYOUT.width,
      height: LAYOUT.height,
      accentColor: ch.accent,
    });
  }

  const waypoints = [
    {
      id: 'wp_act1',
      zoneId: 'act1_oscillation',
      x: -2600,
      y: -900,
      zoom: 1.0,
      at: 0.0,
      flightDuration: 0,
      dwellDuration: 14.6,
      ease: 'power3.inOut',
      driftAmp: 2.5,
      driftSpeed: 0.35,
    },
    {
      id: 'wp_act2',
      zoneId: 'act2_flow',
      x: 0,
      y: -900,
      zoom: 1.0,
      at: 14.6,
      flightDuration: 1.4,
      dwellDuration: 13.6,
      ease: 'power3.inOut',
      pathArc: -110,
      driftAmp: 2.5,
      driftSpeed: 0.35,
      sfx: { preset: 'whoosh', volume: 0.32 },
    },
    {
      id: 'wp_act3',
      zoneId: 'act3_chemistry',
      x: 2600,
      y: -900,
      zoom: 1.0,
      at: 29.6,
      flightDuration: 1.4,
      dwellDuration: 13.6,
      ease: 'power3.inOut',
      pathArc: -110,
      driftAmp: 2.5,
      driftSpeed: 0.35,
      sfx: { preset: 'whoosh', volume: 0.32 },
    },
    {
      id: 'wp_act4',
      zoneId: 'act4_society',
      x: 2600,
      y: 900,
      zoom: 1.0,
      at: 44.6,
      flightDuration: 1.4,
      dwellDuration: 13.6,
      ease: 'power3.inOut',
      pathArc: 110,
      driftAmp: 2.5,
      driftSpeed: 0.35,
      sfx: { preset: 'whoosh', volume: 0.32 },
    },
    {
      id: 'wp_act5',
      zoneId: 'act5_intelligence',
      x: 0,
      y: 900,
      zoom: 1.0,
      at: 59.6,
      flightDuration: 1.4,
      dwellDuration: 13.6,
      ease: 'power3.inOut',
      pathArc: 110,
      driftAmp: 2.5,
      driftSpeed: 0.35,
      sfx: { preset: 'whoosh', volume: 0.32 },
    },
    {
      id: 'wp_act6',
      zoneId: 'act6_synthesis',
      x: -2600,
      y: 900,
      zoom: 1.0,
      at: 74.6,
      flightDuration: 1.4,
      dwellDuration: 7.0,
      ease: 'power3.inOut',
      pathArc: 110,
      driftAmp: 2.2,
      driftSpeed: 0.32,
      sfx: { preset: 'whoosh', volume: 0.32 },
    },
    {
      id: 'wp_overview',
      zoneId: 'overview_all',
      x: 0,
      y: 40,
      zoom: 0.225,
      at: 83.0,
      flightDuration: 2.2,
      dwellDuration: 4.8,
      ease: 'power3.inOut',
      pathArc: 0,
      driftAmp: 0,
      driftSpeed: 0,
      sfx: { preset: 'whoosh', volume: 0.32 },
    },
  ];

  const journey = new CameraJourney({
    ease: 'power3.inOut',
    driftAmp: 2.5,
    driftSpeed: 0.35,
  });
  for (const wp of waypoints) {
    journey.addWaypoint(wp);
  }
  journey.schedule(timeline, camera);

  // Attach world metadata for Studio SpatialMinimap & VisualAuditor
  stage.meta = stage.meta ?? {};
  stage.meta.fremionSpatialWorld = world.toJSON();
  stage.meta.fremionSpatialWorld.waypoints = journey.waypoints.map((w) => ({ ...w }));
  stage.meta.cameraJourney = journey;

  // Load Chapters & Beats onto Timeline
  timeline.loadBeats(VOICE_BEATS, CHAPTERS.map((c) => ({ id: c.id, title: c.title, startSec: c.startSec })));

  // 2. Persistent Screen-Locked HUD (stage.hud, parallax: 0)
  const hudRuler = new TimelineRuler({
    id: 'hud_timeline_ruler',
    durationSec: 90,
    timeline,
    width: LAYOUT.width,
    chapters: CHAPTERS.map((c) => ({ title: c.title, time: c.time })),
    accentColor: '#EAB308',
    height: LAYOUT.rulerHeight,
  });
  const hudSubtitles = new SubtitleTrack({
    id: 'hud_subtitles',
    vtt: INLINE_VTT,
    hasTimelineRuler: true,
    fontSize: 23,
    maxWidth: 1080,
    activeWordColor: '#FFFFFF',
    inactiveWordColor: '#A1A1AA',
  });
  const hudWatermark = new SourceWatermark({
    id: 'hud_watermark',
    text: 'FREMION · ĐẠI SỐ ĐẾN TRÍ TUỆ'.normalize('NFC'),
    x: 660,
    y: -433,
    fontSize: 14,
    color: '#D4D4D8',
    opacity: 0.88,
  });
  stage.hud.add(hudRuler, hudSubtitles, hudWatermark);

  // 3. Overview Serpentine Path & Beacons (Backdrop + 83.0-90.0s reveal)
  const routeSegs = [];
  const routePts = CHAPTERS.map((c) => ({ x: c.x, y: c.y }));
  for (let i = 0; i < routePts.length - 1; i++) {
    const a = routePts[i];
    const b = routePts[i + 1];
    routeSegs.push([
      a,
      { x: a.x + (b.x - a.x) * 0.33, y: a.y + (b.y - a.y) * 0.33 },
      { x: a.x + (b.x - a.x) * 0.67, y: a.y + (b.y - a.y) * 0.67 },
      b,
    ]);
  }
  const serpentineRoute = new VectorPath({
    id: 'overview_serpentine_route',
    segments: routeSegs,
    stroke: '#A1A1AA',
    strokeWidth: 8,
    lineDash: [36, 26],
    opacity: 0,
    visible: false,
    zIndex: -5,
    meta: { isBackdrop: true, allowOverlap: true, allowSafeMargin: true },
  });
  stage.add(serpentineRoute);

  const overviewBeacons = [];
  const overviewBars = [];
  for (let i = 0; i < CHAPTERS.length; i++) {
    const ch = CHAPTERS[i];
    const bGroup = new Group({
      id: `overview_beacon_${i + 1}`,
      x: ch.x,
      y: ch.y,
      opacity: 0,
      visible: false,
      zIndex: 30,
    });
    const frameRect = VectorPath.rect(-780, -400, 1560, 800, {
      id: `overview_frame_${i + 1}`,
      stroke: ch.accent === '#14B8A6' ? '#60A5FA' : ch.accent,
      fill: 'rgba(16, 16, 22, 0.88)',
      fillOpacity: 0.88,
      strokeWidth: 10,
      rx: 28,
      meta: { isBackdrop: true, allowOverlap: true },
    });
    const badgeTitle = new TextNode({
      id: `overview_title_${i + 1}`,
      text: ch.title,
      x: 0,
      y: -90,
      fontSize: 96,
      fontWeight: 700,
      fontFamily: 'sans',
      color: '#FFFFFF',
      align: 'center',
      baseline: 'middle',
    });
    const progTrack = VectorPath.rect(-460, 90, 920, 32, {
      id: `overview_track_${i + 1}`,
      fill: '#27272A',
      fillOpacity: 1,
      stroke: '#71717A',
      strokeWidth: 3,
      rx: 16,
      meta: { isBackdrop: true, allowOverlap: true },
    });
    const progBar = VectorPath.rect(-460, 90, 920, 32, {
      id: `overview_bar_${i + 1}`,
      fill: ch.accent === '#14B8A6' ? '#60A5FA' : ch.accent,
      fillOpacity: 1,
      rx: 16,
      scaleX: 0.25,
    });
    bGroup.add(frameRect, badgeTitle, progTrack, progBar);
    stage.add(bGroup);
    overviewBeacons.push(bGroup);
    overviewBars.push(progBar);
  }

  // Track dense close-up groups per act so cross-dimming prevents midflight & overview clipping
  const actNodes = {
    act1: [],
    act2: [],
    act3: [],
    act4PhaseA: [],
    act4PhaseB: [],
    act4Persistent: [],
    act5: [],
    act6: [],
  };

  // =========================================================================
  // ACT I — `act1_oscillation` (-2600, -900) · 0.00 - 15.00s (#EAB308, #60A5FA)
  // =========================================================================
  const Z1X = -2600;
  const Z1Y = -900;

  const a1_plate = VectorPath.rect(-230, -4, 460, 8, {
    id: 'a1_plate',
    x: Z1X - 480,
    y: Z1Y + 76,
    fill: '#71717A',
    fillOpacity: 1,
    stroke: '#A1A1AA',
    strokeWidth: 1.5,
    rx: 2,
  });

  const a1_frame_top = VectorPath.rect(-230, -2, 460, 4, {
    id: 'a1_frame_top',
    x: Z1X - 480,
    y: Z1Y - 180,
    fill: '#27272A',
    fillOpacity: 1,
    stroke: '#71717A',
    strokeWidth: 1,
    rx: 1,
    meta: { isBackdrop: true, allowOverlap: true },
  });
  const a1_frame_l = VectorPath.rect(-2, -128, 4, 256, {
    id: 'a1_frame_l',
    x: Z1X - 480 - 226,
    y: Z1Y - 52,
    fill: '#27272A',
    fillOpacity: 1,
    stroke: '#71717A',
    strokeWidth: 1,
    meta: { isBackdrop: true, allowOverlap: true },
  });
  const a1_frame_r = VectorPath.rect(-2, -128, 4, 256, {
    id: 'a1_frame_r',
    x: Z1X - 480 + 226,
    y: Z1Y - 52,
    fill: '#27272A',
    fillOpacity: 1,
    stroke: '#71717A',
    strokeWidth: 1,
    meta: { isBackdrop: true, allowOverlap: true },
  });

  const a1_physics = createNewtonsCradle({
    id: 'a1_physics',
    count: 5,
    releaseCount: 1,
    radius: 22,
    length: 190,
    restitution: 1.0,
    durationInFrames: 900,
    seed: deriveSeed(1337, 'act1_cradle'),
    autoBake: false,
    x: Z1X - 480,
    y: Z1Y - 40,
    bodyColor: '#F5F5F7',
    strokeColor: '#A1A1AA',
    impactColor: '#EAB308',
    constraintColor: '#52525B',
  });
  a1_physics.addColliderFromNode(a1_plate, { restitution: 1.0, friction: 0 });
  a1_physics.bake();
  a1_physics.bindSfx(timeline, {
    timeOffset: 0,
    types: ['collision', 'bounce'],
    presetMap: { collision: 'impact', bounce: 'tick' },
    minVolume: 0.12,
    maxVolume: 0.28,
    defaultVolume: 0.20,
    minIntervalSec: 0.09,
    autoPan: true,
  });

  const bobTargetPt = { x: Z1X - 480, y: Z1Y - 20 };
  const a1_rig = new StickCharacterRig({
    id: 'a1_rig',
    x: Z1X - 175,
    y: Z1Y + 60,
    height: 190,
    stroke: '#F5F5F7',
    showAccentBand: true,
    accentColor: '#60A5FA',
    headLookAt: bobTargetPt,
    poseLayers: [
      { id: 'speaking', mode: 'additive', pose: { headTilt: 0.04, shoulderL: -0.18 }, weight: 0.5 },
      { id: 'pointing', mode: 'override', pose: { shoulderR: -0.62, elbowR: -0.22 }, weight: 0.35 },
    ],
  });

  const a1_wand = VectorPath.line(0, 0, 0, -40, {
    id: 'a1_wand',
    stroke: '#EAB308',
    strokeWidth: 3.2,
    lineCap: 'round',
    meta: { allowOverlap: true },
  });
  a1_rig.attachProp('handR', a1_wand, { offset: { x: 0, y: -3 } });

  const a1_scarf = new SpringRibbon({
    id: 'a1_scarf',
    segments: 10,
    segmentLength: 10,
    anchor: { rig: a1_rig, socket: 'neck' },
    durationInFrames: 900,
    color: '#60A5FA',
    strokeColor: '#F5F5F7',
    strokeWidth: 0.8,
    meta: { allowOverlap: true },
  });

  const a1_smear = new SwingSmear({
    id: 'a1_smear',
    rig: a1_rig,
    limb: 'handR',
    timeline,
    color: '#EAB308',
    opacity: 0.5,
    meta: { allowOverlap: true },
  });

  const a1_halo = new FeatheredHalo({
    id: 'a1_halo',
    x: Z1X - 480,
    y: Z1Y + 20,
    radius: 56,
    color: '#EAB308',
    opacity: 0,
    meta: { allowOverlap: true },
  });

  const a1_callout = new EditorialCallout({
    id: 'a1_callout',
    x: Z1X + 390,
    y: Z1Y - 225,
    width: 640,
    kicker: 'CHƯƠNG I · CƠ HỌC TẤT ĐỊNH'.normalize('NFC'),
    title: 'Bảo toàn động lượng Newton'.normalize('NFC'),
    body: 'Xung lực truyền tức thời qua từng va chạm đàn hồi mà không sai lệch một khung hình.'.normalize('NFC'),
    icon: 'pendulum',
    accentColor: '#EAB308',
    textColor: '#F5F5F7',
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
  });

  const a1_eq = new MathExpr({
    id: 'a1_eq',
    latex: '\\ddot{\\theta} + \\frac{g}{L}\\sin\\theta = 0',
    x: Z1X + 390,
    y: Z1Y - 25,
    fontSize: 38,
    color: '#F5F5F7',
    opacity: 0,
  });

  const a1_energy = new DecimalNumber({
    id: 'a1_energy',
    value: 0.985,
    decimals: 3,
    prefix: 'E = ',
    suffix: ' J',
    x: Z1X + 210,
    y: Z1Y + 125,
    fontSize: 30,
    color: '#EAB308',
  });
  const a1_energy_label = new TextNode({
    id: 'a1_energy_label',
    text: 'Cơ năng bảo toàn'.normalize('NFC'),
    x: Z1X + 210,
    y: Z1Y + 162,
    fontSize: 15,
    color: '#D4D4D8',
  });

  const a1_cite = new CitationBadge({
    id: 'a1_cite',
    x: Z1X + 545,
    y: Z1Y + 125,
    prefix: 'NGUỒN'.normalize('NFC'),
    source: 'Christiaan Huygens'.normalize('NFC'),
    year: '1673',
    icon: 'book-open',
    accentColor: '#60A5FA',
    textColor: '#F5F5F7',
    mutedColor: '#D4D4D8',
    renderGate: ctx.renderGate,
  });

  stage.add(a1_frame_top, a1_frame_l, a1_frame_r, a1_plate, a1_physics, a1_halo, a1_rig, a1_scarf, a1_smear, a1_callout, a1_eq, a1_energy, a1_energy_label, a1_cite);
  actNodes.act1.push(a1_frame_top, a1_frame_l, a1_frame_r, a1_plate, a1_physics, a1_halo, a1_rig, a1_scarf, a1_smear, a1_callout, a1_eq, a1_energy, a1_energy_label, a1_cite);

  // Act I Choreography
  const walkCurve = buildLinearCurvePoints(Z1X - 180, Z1Y + 60, Z1X - 135, Z1Y + 60);
  timeline.action(
    (p) => {
      a1_rig.walkAlongCurve(walkCurve, p, { strideFreq: 2.2 });
    },
    { target: a1_rig, at: 0.6, duration: 2.8, persist: true, advance: false, label: 'a1_walk' },
  );
  a1_rig.anticipateAndStrike(timeline, { at: 3.8, duration: 1.8, direction: -1, intensity: 0.9, sfx: false });
  a1_scarf.bake(900, { timeline });

  // =========================================================================
  // ACT II — `act2_flow` (0, -900) · 15.00 - 30.00s (#EAB308, #60A5FA)
  // =========================================================================
  const Z2X = 0;
  const Z2Y = -900;
  const jacobianSpiral = [[-0.35, -1.4], [1.4, -0.35]];
  const eigSummary = computeLinearEigenmodes(jacobianSpiral);

  const a2_icon = new SvgIcon({
    id: 'a2_icon',
    icon: 'axis-xy',
    size: 28,
    x: Z2X - 710,
    y: Z2Y - 332,
    color: '#EAB308',
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });
  const a2_header = new TextNode({
    id: 'a2_header',
    text: `Không gian pha 2D (${eigSummary.kind === 'complex' ? 'λ = -0.35 ± 1.40i' : '2D'})`.normalize('NFC'),
    x: Z2X - 485,
    y: Z2Y - 332,
    fontSize: 21,
    fontFamily: 'sans',
    fontWeight: 600,
    color: '#F5F5F7',
    align: 'center',
    baseline: 'middle',
    opacity: 0.1,
  });

  const a2_vfield = new VectorField2D({
    id: 'a2_vfield',
    x: Z2X - 410,
    y: Z2Y - 35,
    width: 620,
    height: 460,
    xRange: [-3, 3],
    yRange: [-2.2, 2.2],
    fn: (x, y) => ({ vx: -0.35 * x - 1.4 * y, vy: 1.4 * x - 0.35 * y }),
    jacobianMatrix: jacobianSpiral,
    showLic: true,
    showParticleRibbons: true,
    showEigenmodes: true,
    monochromeBackdrop: true,
    particleColor: '#EAB308',
    eigenPosColor: '#60A5FA',
    eigenNegColor: '#EAB308',
    streamColor: '#60A5FA',
    arrowColor: '#A1A1AA',
    opacity: 0.1,
  });

  const a2_orbit = new TracedPath({
    id: 'a2_orbit',
    startTime: 16.0,
    maxPoints: 160,
    stroke: '#EAB308',
    strokeWidth: 2.5,
    samplePointFn: (t) => {
      const tau = Math.max(0, t - 16.0) * 0.65;
      const r = 165 * Math.exp(-0.22 * tau);
      return {
        x: Z2X - 410 + r * Math.cos(1.65 * tau),
        y: Z2Y - 35 + r * Math.sin(1.65 * tau),
      };
    },
    opacity: 0.1,
    meta: { allowOverlap: true },
  });

  const a2_iso = new Iso3D({
    id: 'a2_iso',
    x: Z2X + 380,
    y: Z2Y - 150,
    shape: 'cone',
    size: 205,
    shadingMode: 'smooth',
    yaw: 0.65,
    pitch: 0.58,
    slicePlanes: [{ id: 's1', sliceY: 0.15, sliceTilt: 0.35, sliceColor: '#EAB308' }],
    intersections: [
      {
        id: 'ix1',
        kind: 'plane-cone',
        plane: { normal: [0.3, 0.88, 0.36], d: 0.1 },
        color: '#60A5FA',
        hiddenColor: '#52525B',
        strokeWidth: 2.2,
      },
    ],
    opacity: 0.1,
  });

  const a2_tmath = new TransformMatchingMath({
    id: 'a2_tmath',
    source: '\\dot{\\mathbf{x}} {{=}} {{\\mathbf{A}}}\\mathbf{x}',
    target: '{{\\mathbf{A}}}\\mathbf{v}_i {{=}} \\lambda_i\\mathbf{v}_i',
    x: Z2X + 380,
    y: Z2Y + 150,
    fontSize: 38,
    color: '#F5F5F7',
    pathArc: 0.45,
    progress: 0,
    opacity: 0.1,
  });

  stage.add(a2_icon, a2_header, a2_vfield, a2_orbit, a2_iso, a2_tmath);
  actNodes.act2.push(a2_icon, a2_header, a2_vfield, a2_orbit, a2_iso, a2_tmath);

  // =========================================================================
  // ACT III — `act3_chemistry` (+2600, -900) · 30.00 - 45.00s (#EAB308, #14B8A6)
  // =========================================================================
  const Z3X = 2600;
  const Z3Y = -900;

  const a3_mol = new Molecule2D({
    id: 'a3_mol',
    x: Z3X - 390,
    y: Z3Y - 40,
    depthShading: true,
    color: '#F5F5F7',
    arrowColor: '#EAB308',
    resonanceBracketColor: '#14B8A6',
    resonanceArrowColor: '#14B8A6',
    atoms: [
      { id: 'c1', element: 'C', x: 0, y: -120 },
      { id: 'c2', element: 'C', x: 104, y: -60 },
      { id: 'c3', element: 'C', x: 104, y: 60 },
      { id: 'c4', element: 'C', x: 0, y: 120 },
      { id: 'c5', element: 'C', x: -104, y: 60 },
      { id: 'c6', element: 'C', x: -104, y: -60 },
    ],
    bonds: [
      { id: 'b1', from: 'c1', to: 'c2', order: 2 },
      { id: 'b2', from: 'c2', to: 'c3', order: 1 },
      { id: 'b3', from: 'c3', to: 'c4', order: 2 },
      { id: 'b4', from: 'c4', to: 'c5', order: 1 },
      { id: 'b5', from: 'c5', to: 'c6', order: 2 },
      { id: 'b6', from: 'c6', to: 'c1', order: 1 },
    ],
    resonanceBrackets: [
      { id: 'rb1', atomIds: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], padding: 34 },
    ],
    curvedArrows: [
      { id: 'ca1', from: { bondId: 'b1' }, to: { bondId: 'b2' }, electrons: 2, drawProgress: 0 },
      { id: 'ca2', from: { bondId: 'b3' }, to: { bondId: 'b4' }, electrons: 2, drawProgress: 0 },
      { id: 'ca3', from: { bondId: 'b5' }, to: { bondId: 'b6' }, electrons: 2, drawProgress: 0 },
    ],
    opacity: 0.1,
  });

  const a3_halo = new FeatheredHalo({
    id: 'a3_halo',
    x: Z3X - 390,
    y: Z3Y - 40,
    radius: 135,
    color: '#14B8A6',
    opacity: 0,
    meta: { allowOverlap: true },
  });

  const a3_callout = new EditorialCallout({
    id: 'a3_callout',
    x: Z3X + 390,
    y: Z3Y - 205,
    width: 640,
    kicker: 'CHƯƠNG III · CỘNG HƯỞNG PHÂN TỬ'.normalize('NFC'),
    title: 'Giải tỏa liên kết pi vòng thơm'.normalize('NFC'),
    body: 'Các cặp electron pi dịch chuyển đồng bộ quanh sáu tâm cacbon tạo trạng thái bền vững.'.normalize('NFC'),
    icon: 'molecule',
    accentColor: '#14B8A6',
    textColor: '#F5F5F7',
    kickerColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });

  const a3_deriv = new MathDerivation({
    id: 'a3_deriv',
    x: Z3X + 390,
    y: Z3Y + 75,
    fontSize: 32,
    color: '#F5F5F7',
    steps: [
      '\\Delta G = \\Delta H - T\\Delta S',
      '\\Delta G^{\\circ} = -RT\\ln K_{\\mathrm{cb}}',
      'P_i \\propto \\exp(-E_i / k_B T)',
    ],
    progress: 0,
    opacity: 0.1,
  });

  stage.add(a3_halo, a3_mol, a3_callout, a3_deriv);
  actNodes.act3.push(a3_halo, a3_mol, a3_callout, a3_deriv);

  // =========================================================================
  // ACT IV — `act4_society` (+2600, +900) · 45.00 - 60.00s (#EAB308, #60A5FA)
  // =========================================================================
  const Z4X = 2600;
  const Z4Y = 900;

  const a4_vietnam_map = new GeoMap2D({
    id: 'a4_vietnam_map',
    x: Z4X - 400,
    y: Z4Y - 45,
    width: 580,
    height: 490,
    src: '../../assets/maps/vietnam-regions-provinces.geojson',
    layers: ['region', 'island', 'archipelago', 'river', 'city'],
    autoFitBounds: true,
    highlightRegions: ['vn_dbsh', 'vn_dong_nam_bo', 'vn_dbscl'],
    highlightStroke: '#60A5FA',
    highlightFill: 'rgba(96, 165, 250, 0.16)',
    riverStroke: '#60A5FA',
    routeColor: '#EAB308',
    secondaryRouteColor: '#60A5FA',
    landStroke: '#71717A',
    markers: [
      { id: 'hn', lon: 105.85, lat: 21.03, label: 'Hà Nội'.normalize('NFC'), color: '#EAB308', ringColor: '#EAB308', highlight: true, labelOffsetX: 12, labelOffsetY: -8 },
      { id: 'hcm', lon: 106.7, lat: 10.78, label: 'TP.HCM'.normalize('NFC'), color: '#EAB308', ringColor: '#EAB308', highlight: true, labelOffsetX: 12, labelOffsetY: -12 },
      { id: 'ct', lon: 105.78, lat: 10.03, label: 'Cần Thơ'.normalize('NFC'), color: '#60A5FA', ringColor: '#60A5FA', highlight: false, labelOffsetX: 12, labelOffsetY: 14 },
    ],
    routes: [
      { id: 'corridor', points: [[105.85, 21.03], [106.7, 10.78], [105.78, 10.03]], color: '#EAB308' },
    ],
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });

  // Phase A (45.0 - 51.8s)
  const a4_mpm = new MultiPlaneMedia({
    id: 'a4_mpm',
    x: Z4X + 380,
    y: Z4Y - 150,
    width: 580,
    height: 230,
    parallaxStrength: 0.012,
    showBorder: true,
    borderColor: '#A1A1AA',
    borderWidth: 1.5,
    strictAsset: true,
    strictOffline: true,
    renderGate: ctx.renderGate,
    planes: [
      { id: 'p_bg', src: '../../assets/archival/engraved-parchment-obsidian-hd.png', depth: 0.25, width: 560, height: 214, opacity: 0.48 },
      { id: 'p_mid', src: '../../assets/archival/manuscript-diagram-plate-hd.png', depth: 0.65, width: 540, height: 204, opacity: 0.82, borderColor: '#71717A', borderWidth: 1 },
      { id: 'p_fg', src: '../../assets/archival/scholar-silhouette-plate-hd.png', depth: 1.0, width: 520, height: 194, opacity: 0.95, borderColor: '#E4E4E7', borderWidth: 1.5 },
    ],
    opacity: 0.1,
  });

  const a4_lower_third = new LowerThird({
    id: 'a4_lower_third',
    x: Z4X + 380,
    y: Z4Y + 70,
    width: 560,
    name: 'Mạng lưới liên vùng Việt Nam'.normalize('NFC'),
    role: 'Ba cực động lực · Hành lang Bắc – Nam'.normalize('NFC'),
    icon: 'map-pin',
    accentColor: '#EAB308',
    nameColor: '#F5F5F7',
    roleColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });

  const a4_cite = new CitationBadge({
    id: 'a4_cite',
    x: Z4X + 380,
    y: Z4Y + 195,
    prefix: 'ĐỊA LÝ'.normalize('NFC'),
    source: 'Việt Nam · 3 vùng trọng điểm'.normalize('NFC'),
    year: '2026',
    icon: 'compass',
    accentColor: '#60A5FA',
    textColor: '#F5F5F7',
    mutedColor: '#D4D4D8',
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });

  // Phase B (52.0 - 60.0s)
  const a4_agents = mountLocalSim(
    new AgentSim2D({
      id: 'a4_agents',
      x: Z4X + 380,
      y: Z4Y - 140,
      width: 580,
      height: 265,
      mode: 'sir',
      agentCount: 180,
      durationInFrames: 480,
      seed: deriveSeed(1337, 'act4_sir'),
      primaryColor: '#F5F5F7',
      accentColor: '#EAB308',
      secondaryAccentColor: '#60A5FA',
      mutedColor: '#52525B',
      stateColors: ['#60A5FA', '#EAB308', '#A1A1AA'],
      stateLabels: ['Khỏe'.normalize('NFC'), 'Nhiễm'.normalize('NFC'), 'Hồi phục'.normalize('NFC')],
      opacity: 0,
      visible: false,
    }),
    52.0,
    fps,
  );
  a4_agents.bindSfx(timeline, {
    timeOffset: 52.0,
    minIntervalSec: 0.25,
    minVolume: 0.10,
    maxVolume: 0.24,
    defaultVolume: 0.18,
    autoPan: true,
  });

  const a4_stacked = mountLocalSim(
    new StackedAreaSeries({
      id: 'a4_stacked',
      x: Z4X + 380,
      y: Z4Y + 135,
      width: 580,
      height: 185,
      source: a4_agents,
      labels: ['Khỏe'.normalize('NFC'), 'Nhiễm'.normalize('NFC'), 'Hồi phục'.normalize('NFC')],
      colors: ['#60A5FA', '#EAB308', '#A1A1AA'],
      normalize: true,
      showPlayhead: true,
      opacity: 0,
      visible: false,
    }),
    52.0,
    fps,
  );

  stage.add(a4_vietnam_map, a4_mpm, a4_lower_third, a4_cite, a4_agents, a4_stacked);
  actNodes.act4Persistent.push(a4_vietnam_map);
  actNodes.act4PhaseA.push(a4_mpm, a4_lower_third, a4_cite);
  actNodes.act4PhaseB.push(a4_agents, a4_stacked);

  // =========================================================================
  // ACT V — `act5_intelligence` (0, +900) · 60.00 - 75.00s (#EAB308, #60A5FA)
  // =========================================================================
  const Z5X = 0;
  const Z5Y = 900;

  const codeBeforeLines = [
    'function heuristic(a, b) {',
    '  // Ước lượng thô Manhattan'.normalize('NFC'),
    '  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);',
    '}',
  ];
  const codeAfterLines = [
    'function heuristic(a, b) {',
    '  // Chuẩn hóa Euclid có trọng số'.normalize('NFC'),
    '  return Math.hypot(a.x - b.x, a.y - b.y) * 1.05;',
    '}',
  ];
  const diffOps = patienceDiff(codeBeforeLines, codeAfterLines);

  const a5_astar = mountLocalSim(
    new AlgoTrace({
      id: 'a5_astar',
      x: Z5X - 410,
      y: Z5Y - 155,
      width: 640,
      height: 350,
      algorithm: 'astar',
      cols: 8,
      rows: 4,
      start: [0, 1],
      goal: [7, 2],
      walls: [[2, 1], [2, 2], [5, 1], [5, 2]],
      durationInFrames: 900,
      framesPerStep: 10,
      seed: deriveSeed(1337, 'act5_astar'),
      accentColor: '#EAB308',
      secondaryColor: '#60A5FA',
      opacity: 0.1,
    }),
    60.0,
    fps,
  );
  a5_astar.bindSfx(timeline, {
    timeOffset: 60.0,
    pitchMode: 'pentatonic',
    minIntervalSec: 0.15,
    minVolume: 0.10,
    maxVolume: 0.22,
    defaultVolume: 0.16,
    autoPan: true,
  });

  const a5_code = new CodeBlock({
    id: 'a5_code',
    x: Z5X - 410,
    y: Z5Y + 135,
    width: 640,
    fontSize: 16,
    language: 'js',
    theme: {
      ...CODE_THEMES.obsidianEditorial,
      lineNumberColor: '#D4D4D8',
      comment: '#D4D4D8',
      plain: '#FFFFFF',
      operator: '#F5F5F7',
      punctuation: '#E4E4E7',
      diffAddColor: '#60A5FA',
      diffDelColor: '#EAB308',
    },
    code: codeBeforeLines.join('\n'),
    nextCode: codeAfterLines.join('\n'),
    diffProgress: 0,
    meta: { diffOpCount: diffOps.length },
    opacity: 0.1,
  });

  const a5_nn_icon = new SvgIcon({
    id: 'a5_nn_icon',
    icon: 'neural-net',
    size: 28,
    x: Z5X + 100,
    y: Z5Y - 275,
    color: '#60A5FA',
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });

  const a5_loss_eq = new MathExpr({
    id: 'a5_loss_eq',
    latex: '\\theta_{t+1} = \\theta_t - \\eta\\nabla_\\theta\\mathcal{L}',
    x: Z5X + 425,
    y: Z5Y - 265,
    fontSize: 34,
    color: '#F5F5F7',
    opacity: 0.1,
  });

  const a5_nn = mountLocalSim(
    new NeuralNetViz({
      id: 'a5_nn',
      x: Z5X + 400,
      y: Z5Y + 45,
      width: 640,
      height: 370,
      dataset: 'spiral',
      layers: [2, 6, 6, 1],
      activation: 'tanh',
      optimizer: 'adam',
      durationInFrames: 900,
      stepsPerFrame: 4,
      heatmapAlpha: 0.36,
      seed: deriveSeed(1337, 'act5_nn'),
      positiveColor: '#60A5FA',
      negativeColor: '#EAB308',
      opacity: 0.1,
    }),
    60.0,
    fps,
  );
  a5_nn.bindSfx(timeline, {
    timeOffset: 60.0,
    minIntervalSec: 0.25,
    minVolume: 0.10,
    maxVolume: 0.22,
    defaultVolume: 0.16,
    autoPan: true,
  });

  stage.add(a5_astar, a5_code, a5_nn_icon, a5_loss_eq, a5_nn);
  actNodes.act5.push(a5_astar, a5_code, a5_nn_icon, a5_loss_eq, a5_nn);

  // =========================================================================
  // ACT VI — `act6_synthesis` (-2600, +900) · 75.00 - 90.00s (#EAB308, #60A5FA)
  // =========================================================================
  const Z6X = -2600;
  const Z6Y = 900;

  const a6_archival = new ArchivalMedia({
    id: 'a6_archival',
    x: Z6X - 430,
    y: Z6Y - 45,
    width: 540,
    height: 400,
    src: '../../assets/archival/manuscript-diagram-plate-hd.png',
    grayscale: true,
    vignette: true,
    vignetteStrength: 0.32,
    strictAsset: true,
    strictOffline: true,
    renderGate: ctx.renderGate,
    opacity: 0.1,
  });

  const a6_unified_eq = new TransformMatchingMath({
    id: 'a6_unified_eq',
    source: '\\mathbf{S}_{n+1} = {{\\Phi}}(\\mathbf{S}_n, \\Delta t)',
    target: '\\mathcal{F}(n) \\equiv {{\\Phi}}^n(\\mathbf{S}_0)',
    x: Z6X + 360,
    y: Z6Y - 150,
    fontSize: 38,
    color: '#F5F5F7',
    pathArc: -0.4,
    progress: 0,
    opacity: 0.1,
  });

  const a6_frame_counter = new Odometer({
    id: 'a6_frame_counter',
    value: 0,
    integerDigits: 4,
    fontSize: 44,
    color: '#EAB308',
    x: Z6X + 360,
    y: Z6Y + 110,
    opacity: 0.1,
  });
  const a6_frame_label = new TextNode({
    id: 'a6_frame_label',
    text: 'KHUNG HÌNH TẤT ĐỊNH'.normalize('NFC'),
    x: Z6X + 360,
    y: Z6Y + 158,
    fontSize: 15,
    color: '#D4D4D8',
    opacity: 0.1,
  });

  const a6_impact = new ImpactFrameFX({
    id: 'a6_impact',
    startFrame: 4830,
    durationFrames: 4,
    origin: { x: 360, y: 110 },
    insetMargin: 8,
  });

  const a6_particles = new Particles({
    id: 'a6_particles',
    mode: 'sparks',
    count: 42,
    width: 640,
    height: 360,
    x: Z6X + 360,
    y: Z6Y + 110,
    color: '#EAB308',
    minRadius: 1.8,
    maxRadius: 4.5,
    burstAt: 80.5,
    duration: 2.2,
    seed: deriveSeed(1337, 'act6_particles'),
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true, allowSafeMargin: true, isBackdrop: true },
  });

  stage.add(a6_archival, a6_unified_eq, a6_frame_counter, a6_frame_label, a6_impact, a6_particles);
  actNodes.act6.push(a6_archival, a6_unified_eq, a6_frame_counter, a6_frame_label, a6_particles);

  scheduleImpactFrames(timeline, a6_impact, {
    at: 80.5,
    durationFrames: 4,
    hitStopFrames: 4,
    sfx: { preset: 'impact', volume: 0.32 },
  });

  // =========================================================================
  // GLOBAL CHOREOGRAPHY: Cross-Dimming, Node Animations, & Motion-Coupled Audio
  // =========================================================================
  timeline.choreograph(function* (c) {
    const fadeNodes = (nodes, targetOpacity, at, duration, ease = 'power2.out') =>
      nodes.map((n) => c.to(n, { opacity: targetOpacity }, { at, duration, ease }));
    const setNodes = (nodes, propsMap, at) =>
      nodes.map((n) => c.set(n, propsMap, { at }));

    // Act I beats & kinetic motion
    yield c.set(a1_eq, { opacity: 0 }, { at: 0.0 });
    yield c.to(a1_halo, { opacity: 0.35 }, { at: 1.0, duration: 0.5, ease: 'power2.out' });
    yield c.to(a1_halo, { opacity: 0.08 }, { at: 1.6, duration: 0.6, ease: 'power2.out' });
    yield c.to(a1_eq, { opacity: 1 }, { at: 5.8, duration: 0.8, ease: 'power2.out' });
    yield c.to(a1_energy, { value: 1.0 }, { at: 5.8, duration: 2.2, ease: 'power2.inOut' });
    yield c.to(a1_halo, { opacity: 0.38 }, { at: 9.2, duration: 0.4, ease: 'power2.out' });
    yield c.to(a1_halo, { opacity: 0.12 }, { at: 9.8, duration: 0.8, ease: 'power2.out' });

    // Transition Act I -> Act II (14.3s - 16.2s)
    yield c.all(...fadeNodes(actNodes.act1, 0.1, 14.3, 0.3));
    yield c.all(...setNodes(actNodes.act1, { visible: false }, 15.9));
    yield c.all(...fadeNodes(actNodes.act2, 1, 15.7, 0.45));

    // Act II animations (TransformMatchingMath morph settles cleanly before t = 22.0s)
    yield c.to(a2_vfield, { streamPhase: 12 }, { at: 16.0, duration: 13.5, ease: 'linear' });
    yield c.to(a2_iso, { yaw: 2.85 }, { at: 16.0, duration: 13.5, ease: 'power2.inOut' });
    yield c.to(a2_tmath, { progress: 1 }, { at: 20.2, duration: 0.9, ease: 'power3.inOut' });
    yield c.sfx('chime', { at: 20.5, volume: 0.28 });
    yield c.sfx('ping', { at: 24.5, volume: 0.20, target: a2_iso });

    // Transition Act II -> Act III (29.3s - 31.2s)
    yield c.all(...fadeNodes(actNodes.act2, 0.1, 29.3, 0.3));
    yield c.all(...setNodes(actNodes.act2, { visible: false }, 30.9));
    yield c.all(...fadeNodes(actNodes.act3, 1, 30.7, 0.45));

    // Act III animations
    yield c.to(a3_halo, { opacity: 0.28 }, { at: 31.2, duration: 0.8, ease: 'power2.out' });
    for (let i = 0; i < a3_mol.electronArrows.length; i++) {
      yield c.action(
        (p) => {
          const arrow = a3_mol.electronArrows?.[i];
          if (arrow) arrow.drawProgress = p;
        },
        { at: 32.6 + i * 0.7, duration: 1.4, ease: 'power2.inOut', persist: true, target: a3_mol, label: `a3_arrow_${i}` },
      );
      yield c.sfx('ping', { at: 32.6 + i * 0.7, volume: 0.22 });
    }
    yield c.to(a3_deriv, { progress: 1 }, { at: 38.8, duration: 4.5, ease: 'power2.inOut' });
    yield c.sfx('chime', { at: 39.0, volume: 0.28 });

    // Transition Act III -> Act IV (44.3s - 46.2s)
    yield c.all(...fadeNodes(actNodes.act3, 0.1, 44.3, 0.3));
    yield c.all(...setNodes(actNodes.act3, { visible: false }, 45.9));
    yield c.all(...fadeNodes(actNodes.act4Persistent, 1, 45.7, 0.45));
    yield c.all(...fadeNodes(actNodes.act4PhaseA, 1, 45.7, 0.45));

    // Act IV Phase A -> Phase B swap (Phase B fully visible by t = 52.0s)
    yield c.to(a4_mpm, { opacity: 0.92 }, { at: 48.2, duration: 2.5, ease: 'power2.inOut' });
    yield c.all(...fadeNodes(actNodes.act4PhaseA, 0, 51.1, 0.4));
    yield c.all(...setNodes(actNodes.act4PhaseA, { visible: false }, 51.52));
    yield c.all(...setNodes(actNodes.act4PhaseB, { visible: true }, 51.55));
    yield c.all(...fadeNodes(actNodes.act4PhaseB, 1, 51.55, 0.4));

    // Transition Act IV -> Act V (59.3s - 61.2s)
    yield c.all(...fadeNodes([...actNodes.act4Persistent, ...actNodes.act4PhaseB], 0.1, 59.3, 0.3));
    yield c.all(...setNodes([...actNodes.act4Persistent, ...actNodes.act4PhaseB], { visible: false }, 60.9));
    yield c.all(...fadeNodes(actNodes.act5, 1, 60.7, 0.45));

    // Act V patienceDiff code transition at 66.2s (settles cleanly before t = 67.0s)
    yield c.to(a5_code, { diffProgress: 1 }, { at: 66.2, duration: 0.75, ease: 'power2.inOut' });
    yield c.sfx('tick', { at: 66.2, volume: 0.24 });

    // Transition Act V -> Act VI (74.3s - 76.2s)
    yield c.all(...fadeNodes(actNodes.act5, 0.1, 74.3, 0.3));
    yield c.all(...setNodes(actNodes.act5, { visible: false }, 75.9));
    yield c.all(...fadeNodes(actNodes.act6, 1, 75.7, 0.45));

    // Act VI Synthesis (TransformMatchingMath morph settles cleanly before t = 79.0s) & Climax at t = 80.5s
    yield c.to(a6_unified_eq, { progress: 1 }, { at: 77.4, duration: 0.9, ease: 'power3.inOut' });
    yield c.to(a6_frame_counter, { value: 5400 }, { at: 76.0, duration: 6.4, ease: 'power2.out' });
    yield c.set(a6_particles, { visible: true }, { at: 80.5 });
    yield c.to(a6_particles, { opacity: 0.9 }, { at: 80.5, duration: 0.25, ease: 'power2.out' });
    yield c.sfx('subDrop', { at: 80.6, volume: 0.32 });

    // Pullback to overview_all (82.6s - 90.0s)
    yield c.all(...fadeNodes(actNodes.act6, 0.08, 82.6, 0.35));
    yield c.all(...setNodes(actNodes.act6, { visible: false }, 83.05));
    yield c.set(serpentineRoute, { visible: true }, { at: 83.2 });
    yield c.to(serpentineRoute, { opacity: 0.72 }, { at: 83.2, duration: 0.65, ease: 'power2.out' });

    for (let i = 0; i < overviewBeacons.length; i++) {
      yield c.set(overviewBeacons[i], { visible: true }, { at: 83.2 });
      yield c.to(overviewBeacons[i], { opacity: 1 }, { at: 83.2 + i * 0.12, duration: 0.65, ease: 'power2.out' });
      yield c.to(overviewBars[i], { scaleX: 1.0 }, { at: 84.5 + i * 0.15, duration: 4.0, ease: 'power2.out' });
    }
    yield c.sfx('chime', { at: 85.2, volume: 0.30 });
    yield c.sfx('chime', { at: 88.2, volume: 0.26 });
  }, { at: 0, advance: false });

  // =========================================================================
  // 4. AmbientScore + VoiceoverAdapter
  // =========================================================================
  timeline.addAmbientScore({
    preset: 'documentary-pulse',
    durationSec: 90.0,
    bpm: 84,
    seed: deriveSeed(1337, 'ambient'),
    volume: 0.80,
    duckTo: 0.72,
    fadeIn: 1.2,
    fadeOut: 1.8,
    tensionCurve: [
      { time: 0.0, tension: 0.25 },
      { time: 15.0, tension: 0.45 },
      { time: 30.0, tension: 0.55 },
      { time: 45.0, tension: 0.78 },
      { time: 60.0, tension: 0.88 },
      { time: 75.0, tension: 0.40 },
      { time: 90.0, tension: 0.28 },
    ],
  });

  const voiceoverDir = typeof props?.voiceoverDir === 'string' ? props.voiceoverDir.trim() : '';
  const voAdapter = new MockSilentVoiceAdapter({
    wordsPerMinuteVi: 380,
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
