# Fremion v2.0 (Wave 4 & Wave 5) — Nghiên Cứu Chuyên Sâu Đỉnh Cao Về Động Cơ Video, Kể Chuyện YouTube & Kiến Trúc Nâng Cấp

> **Trạng thái:** Hồ sơ Nghiên cứu Kiến trúc Độc lập (Chưa sửa mã nguồn)  
> **Cơ sở tham chiếu:** Khảo sát trực tiếp mã nguồn **Fremion** (`e:\video-engine\`, commit `ed72649`), đối chiếu **Context7** (`/remotion-dev/remotion`, `/motion-canvas/motion-canvas`, `/3b1b/manim`, `/steveruizok/perfect-freehand`, `/shikijs/shiki`), khảo sát **Median-Lab** (`median_lab_research.md`), và phân tích **11 framework/engine** cùng **16+ kênh YouTube** hàng đầu thế giới (*Alan Becker*, *3Blue1Brown*, *Median-Lab*, *Kurzgesagt*, *Johnny Harris*, *Vox*, *LEMMiNO*, *Fern*, *Veritasium*, *Welch Labs*, *Primer*, *Reducible*, *Sebastian Lague*, *Fireship*, *Hyperplexed*, *ByteByteGo*).

---

## 1. Luận Điểm Cốt Lõi: Vì Sao Wave 4 Phải Là Một Bước Nhảy Kiến Trúc?

Tại cột mốc commit `ed72649`, **Fremion Wave 1–3** đã hoàn thành xuất sắc nền móng "vững và sạch":
- **36 module 100% browser-safe** trong [`src/index.js`](../src/index.js) (0 `node:*`, 0 `Math.random()`, 0 `Georgia`, 100% tiếng Việt NFC & KaTeX DOM không taint Canvas2D).
- **537 bài kiểm thử vượt qua 100%** (`261` unit/integration tests + `19` E2E harness self-tests + `257` opaque-box E2E tests qua Chrome CDP thật & FFmpeg thật).
- **3 video 1080p60 mẫu hoàn chỉnh** (`scenes/wave1-physics-math/`, `scenes/wave2-stem/`, `scenes/wave3-multidomain/`) chứng minh đủ phổ STEM (hóa học, trường véctơ, quang học sóng, nón đôi 3D) lẫn đa miền (tài chính, bản đồ lịch sử GeoJSON, tư liệu Ken Burns, kiến trúc hệ thống, nhân vật 2D FK/IK).

Tuy nhiên, đặt cạnh chuẩn **Remotion / Manim / Motion Canvas / Alan Becker / Median-Lab** để làm **tập phim thực thụ dài 5–15 phút** đạt tầm triệu view, Fremion hiện vẫn vấp phải **5 trần giới hạn kiến trúc**:

| # | Trần giới hạn hiện tại ở Fremion Wave 1–3 | Chuẩn đỉnh cao thế giới | Tác động trực tiếp lên sản phẩm |
|---|---|---|---|
| **1** | **Ngắt quãng kiểu bật/tắt Beat** (`opacity: 0/1`) & công thức chỉ quét rèm (`revealProgress`) | **3Blue1Brown** (`TransformMatchingTex`, `ZoomedScene`, `ShowPassingFlash`), **Motion Canvas** (`Code` Patience Diff), **Welch Labs** (camera bay trên 1 thế giới không gian liên tục) | Người xem vẫn cảm nhận ranh giới giữa "các cảnh nối tiếp" thay vì dòng chảy tư duy liên tục không vết cắt. |
| **2** | **Thiếu độ "điện ảnh & xúc giác" tầng pixel/nét vẽ** (`motion-fx.js` mới dừng ở 5 hàm cơ bản; nét vẽ vector đều đặn kiểu kỹ thuật) | **Alan Becker** (*Impact Frames* 1–2 frame đảo tương phản + speed-lines, *Smear Geometry*), **Remotion** (`@remotion/motion-blur` 180° shutter), **perfect-freehand** (nét bút có áp lực đậm-nhạt), **Johnny Harris / Vox** (*Stepped 12fps* trên lớp phác thảo + vệt bút dạ quang + parallax đa tầng) | Video sạch, sắc nét nhưng thiếu sức nặng va chạm, thiếu chất liệu thủ công có linh hồn. |
| **3** | **Hardcode mốc giây chết (`at: 3.15`)** & **Browser Studio v1** mới dừng ở trình xem thụ động | **Motion Canvas** (`waitUntil('marker')` co giãn tự động theo thoại), **Remotion** (`wordTimings`), **Theatre.js** (Waveform timeline + Curve Editor + kéo-thả trực tiếp trên Stage) | Đổi tốc độ giọng đọc AI sau này sẽ làm lệch hàng trăm mốc tween phía sau nếu không neo theo **Voice/Word Marker**. |
| **4** | **Trần tốc độ render CPU (`~600 ms/frame`)** khi chạy tuần tự PNG không cache, không song song, không `--resume` | **HyperFrames / CDP** (`HeadlessExperimental.beginFrame`), **Remotion + Mediabunny** (`jpeg` mode, static frame dedup, multi-tab concurrency, **Chunked Parallel `--resume`**) | Video 10 phút 60fps (`36,000` frame) sẽ mất **~5.5–6 giờ** một mạch — gần như không thể sản xuất dài kỳ ổn định trên máy PC vừa phải. |
| **5** | **Âm thanh mới dừng ở 7 preset Foley + giới hạn mô phỏng sống** (chưa có auto-panning không gian, reverb, chuẩn `-14 LUFS`, và lõi mô phỏng va chạm/NN/thuật toán pre-baked) | **Median-Lab / LEMMiNO / Kurzgesagt** (Foley hữu cơ dày + spatial stereo + **`-14 LUFS / -1.0 dBTP` ITU-R BS.1770-4**), **Primer / Reducible / Sebastian Lague** (mô phỏng pre-baked bất biến khi tua ngược) | Thiếu chiều sâu không gian âm thanh chuẩn YouTube và thiếu năng lực tạo video mô phỏng hệ thống phức hợp. |

---

## 2. Giải Phẫu 11 Open-Source Engine & Toolkit Hàng Đầu Thế Giới

Bảng đối chiếu chuyên sâu rút trực tiếp từ tài liệu nguồn (Context7 & GitHub architecture):

| Hệ thống | Cơ chế cốt lõi xuất sắc nhất | Điểm yếu / Phạm vi không phù hợp với Fremion | Bài học áp dụng cho Fremion (`ADOPT` / `ADAPT` / `REJECT`) |
|---|---|---|---|
| **Remotion** (`remotion-dev/remotion` + **Mediabunny**) | • `@remotion/motion-blur` (`<CameraMotionBlur shutterAngle={180} samples={5..10}>`, `<HtmlInCanvasMotionBlur>`).<br>• `@remotion/transitions` (`<TransitionSeries>` tích hợp `springTiming` + `motionBlur`).<br>• `@remotion/captions` khóa theo từng từ.<br>• `renderMedia()` mặc định `imageFormat: 'jpeg'`, concurrency đa tab (`cycleBrowserTabs` xoay `bringToFront()`).<br>• Mediabunny WebCodecs streaming thay parser cũ. | Nặng về hệ sinh thái React/Bundler; tải Chromium riêng ~300MB; mặc định thiếu kỷ luật chống "AI slide". | **ADOPT:** `imageFormat: 'jpeg'` cho MP4 thông thường (giữ PNG cho audit/alpha), multi-frame shutter motion blur `180°`, `TransitionSeries` có mờ chuyển động, concurrency đa tab.<br>**REJECT:** React/Webpack runtime và tải Chromium 300MB. |
| **Motion Canvas** (`motion-canvas/motion-canvas`) | • **Generator Choreography (`function*`)**: `yield* all()`, `chain()`, `sequence()`, `waitFor()`.<br>• **`waitUntil('event')` Time Events**: neo animation vào tên sự kiện âm thanh trong editor; dời 1 pill tự động dịch toàn bộ chuỗi phía sau (trừ khi giữ `Shift`).<br>• **`Code` node dùng Patience Diff**: `code.replace(range, newStr, 0.6)`, `prepend()`, `append()`, `selection(lines(1))`, `findAllRanges(/regex/)`. | Editor gắn chặt Vite + TypeScript; thiếu kiểm định WCAG/overlap tự động. | **ADOPT:** `waitUntil` semantic markers + ripple-shift timing JSON; Patience Diff token animation cho `CodeBlock`; API `all`/`chain`/`sequence` biên dịch xuống `Timeline` để giữ seek invariance 100%.<br>**REJECT:** Bắt buộc TypeScript/Vite build step. |
| **Revideo** (`midrender/revideo`) | Tách lõi Motion Canvas thành engine render headless quy mô server, nhận tham số động cho video dữ liệu. | Không có lớp đạo diễn sư phạm và luật Median-Lab. | **ADOPT:** Chuẩn hóa Scene Parameters + Chunked Worker API để chạy batch render dài. |
| **ManimGL / Manim CE** (`3b1b/manim`, `manimcommunity/manim`) | • **`TransformMatchingTex`** (`isolate`, `key_map`, `path_arc`, `transform_mismatches=True`): giữ nguyên danh tính từng ký hiệu khi biến đổi đại số.<br>• **`ZoomedScene`**: cửa sổ PIP phóng đại cục bộ nối với khung tracking toàn cảnh.<br>• **`ShowPassingFlash` & `Indicate`**: quét tia sáng tạm thời dọc path dẫn mắt.<br>• **`always_redraw`**: ràng buộc hình học động vào biến độc lập. | Python + Cairo + OpenGL + TeXLive nặng; `dt` updater dễ lệch khi tua ngược. | **ADOPT:** Thuật toán AST/token matching kiểu `TransformMatchingTex` trên KaTeX `#fm-math-layer`; `ZoomedLens`; `ShowPassingFlash`; ràng buộc qua `Signal`/`Computed`.<br>**REJECT:** TeXLive, Python, `dt` updater. |
| **JAnim** (`jkjkil4/JAnim`) | Tách định nghĩa animation khỏi viewport để tua mượt tức thì gần thời gian thực. | Hệ sinh thái Python riêng nhỏ hơn Manim. | **ADAPT:** Kiến trúc tách Timeline State Snapshot khỏi Renderer để Browser Studio tua mượt 60fps ngay cả khi scene nặng. |
| **HyperFrames** (`heygen-com/hyperframes`) | `--enable-begin-frame-control` + `--run-all-compositor-stages-before-draw` + `HeadlessExperimental.beginFrame` kiểm soát xung clock compositor tuyệt đối thay vì chờ `requestAnimationFrame`. | Chủ yếu phục vụ DOM HTML chung, thiếu primitive toán/vật lý chuyên sâu. | **ADOPT:** Dùng `HeadlessExperimental.beginFrame` trong `cdp-client.js` (kèm fallback `rAF` tự động nếu flag không bật trên phiên bản Edge/Chrome cũ). |
| **Theatre.js** (`theatre-js/theatre`) | Giao diện **Curve Editor** gắn trực tiếp trên app Web, chỉnh easing/spring trực quan và lưu state JSON ngược về code. | Định hướng web app chung & Three.js. | **ADOPT:** Thiết kế **Studio v2 Easing & Spring Curve Editor** đọc/ghi directly về `.timings.json` / Scene Blueprint. |
| **Rive** (`rive-app/rive`) | • **Vector Feathering**: làm mềm viền / tạo vầng hào quang trực tiếp bằng hình học toán học mà không tốn raster `shadowBlur` nặng.<br>• **IK Constraints & State Machine blending**: chồng lớp chuyển động thở/nháy mắt lên dáng đi. | Định dạng nhị phân `.riv` đóng, cần editor GUI riêng. | **ADAPT:** Vector halo/feathering đa lớp nhẹ trong Canvas2D và blending pose phụ (breathing + walk + IK) cho `StickCharacterRig`. |
| **perfect-freehand** (`steveruizok/perfect-freehand`) | Thuật toán `getStroke(points, { size, thinning, smoothing, streamline })` chuyển tập điểm thành đa giác viền nét bút có đầu vuốt nhọn, phình/thót theo tốc độ. | Không phải video engine. | **ADOPT (Pure JS thuật toán):** Viết `InkStroke` pure-JS theo toán học `getStroke` (100% deterministic, ~180 dòng JS, 0 phụ thuộc ngoài). |
| **flubber** & **Rough.js** | `flubber`: nội suy mượt mọi đa giác / đường SVG bất kỳ kể cả khác số đỉnh. `Rough.js`: nét vẽ tay có độ rung và hachure hữu cơ có kiểm soát. | Không tự gắn timeline hay audio. | **ADAPT:** Nâng `alignPaths` thành bất kỳ contour đóng/mở (`Flubber`-grade polygon resampling) + thêm chế độ nét hữu cơ deterministic từ seed `Mulberry32`. |
| **Shiki Magic Move** (`shikijs/shiki`) | So khớp token AST/highlight giữa 2 đoạn code, animate vị trí/opacity từng token thêm/xóa/giữ nguyên. | Phụ thuộc Shiki theme runtime nặng nếu nhúng nguyên bộ ngôn ngữ. | **ADAPT:** Tokenizer nhẹ offline pure-JS cho JS/TS/Python/Rust/C/SQL + Patience Diff render trên Canvas2D (`CodeBlock`). |

---

## 3. Phân Tích Nghệ Thuật 16+ Kênh YouTube Đỉnh Cao Theo 5 Nhóm Kiểu Hình

Để Fremion tránh bẫy "kênh công nghệ khô khan", mọi nâng cấp kỹ thuật phải phục vụ trực tiếp **ngôn ngữ giữ chân khán giả (retention craft)**:

| Nhóm kênh & Đại diện | Bí quyết thị giác & Kể chuyện đặc trưng | Điểm Fremion hiện có | Năng lực Fremion CẦN BỔ SUNG để chạm ngưỡng đỉnh cao |
|---|---|---|---|
| **1. Toán / Vật lý Biên tập Tối giản**<br>*Median-Lab*, *3Blue1Brown* | • Hook nghịch lý 0–10s.<br>• 95% đơn sắc `#060608`, 1–2 màu nhấn `#EAB308`/`#60A5FA`.<br>• Biến số giữ danh tính xuyên suốt phép biến đổi (`TransformMatchingTex`).<br>• Camera bay liền mạch giữa ý nhỏ và bức tranh lớn.<br>• SFX khóa theo từng micro-chuyển động. | Nền tảng `#060608`, `VisualAuditor`, `AudioEventGraph`, `TimelineRuler`, `HighlightBox`, `Underbrace`. | • **`TransformMatchingMath`** cho phép biến trong `#fm-math-layer` tự bay/xoay (`pathArc`) khi rút gọn phương trình.<br>• **`CameraJourney` (2D Spatial World)** nối các beat thành một bản đồ không gian.<br>• **`ZoomedLens` & `ShowPassingFlash`**. |
| **2. Hoạt hình Vật lý Kịch tính**<br>*Alan Becker*, *Kurzgesagt* | • **Impact Frames**: 1–2 frame đảo nền trắng/đen + tia tốc độ hướng tâm tại cú va chạm.<br>• **Smear Geometry** thật khi lao nhanh.<br>• Công thức toán đóng vai *địa hình & vũ khí* tương tác vật lý.<br>• Juxtaposition tỷ lệ (từ 1 điểm phóng vọt ra hệ thiên hà).<br>• Micro-foley dày + nhịp điệu cảm xúc tăng/giảm (sinusoidal pacing). | `StickCharacterRig` 15 khớp IK, `squashStretch`, `arcMove`, `smearTrail`, `followThrough`, `hitStop`. | • **`ImpactFrameFX`** (chớp tương phản cao 1–2 frame + radial speed-lines deterministic).<br>• **Shutter Motion Blur (`180°`)** khi camera/vật thể lướt nhanh.<br>• **`InkStroke` có đầu vuốt nhọn** cho kiếm/tia năng lượng/vết chém.<br>• Hệ thống **Foley 24+ lớp âm thanh** + auto spatial panning theo tọa độ X. |
| **3. Tài liệu Điều tra & Lịch sử**<br>*Johnny Harris*, *Vox*, *LEMMiNO*, *Fern* | • **Stepped Framerate (12fps)** trên lớp bản vẽ/giấy cắt đặt trên nền camera 60fps mượt.<br>• **Multi-Plane Parallax Diorama**: tách ảnh lưu trữ thành 2–3 lớp độ sâu Z.<br>• **Bút dạ quang (Highlighter Sweep)** quét qua dòng chữ tài liệu có tiếng sột soạt giấy.<br>• Bản đồ **GEOlayers-style push-in** với nhãn ghim trôi theo camera.<br>• Âm thanh neo-noir (low drone riser, paper rustle, mechanical click). | `GeoMap2D` GeoJSON offline, `ArchivalMedia` grayscale + Ken Burns, `TimelineRuler`. | • **`fpsStep` per-node (ví dụ `12fps` quantized evaluation trên Stage 60fps)** để tạo cảm giác thủ công/tài liệu.<br>• **`MultiPlaneMedia` / Z-parallax diorama**.<br>• **`HighlighterStroke` hữu cơ** quét dọc bbox text/công thức.<br>• Foley giấy/bút/riser + **Convolution Room Reverb** nhẹ. |
| **4. Mô phỏng Sống & Khoa học Máy tính**<br>*Welch Labs*, *Primer*, *Reducible*, *Sebastian Lague*, *Fireship*, *Hyperplexed*, *ByteByteGo* | • Quy trình 4 tầng: *State → Trace → Visualizer → Timeline*.<br>• Zoom liền mạch từ 1 tế bào/nơ-ron ra toàn quần thể/mạng lưới kèm đồ thị phân phối cập nhật thực tế.<br>• **Code Diff sống** (highlight dòng, morph token khi refactor thuật toán).<br>• Luồng gói tin hệ thống phân tán (`ByteByteGo` style) đồng bộ với độ trễ & throughput. | `SystemArchitecture`, `DataSeries`, `VectorField2D`. | • **`CodeBlock` với Patience Diff + Syntax Highlight offline**.<br>• **Lõi Mô phỏng Pre-Baked Deterministic (`SimWorld`)**: mô phỏng va chạm 2D, mạng nơ-ron, thuật toán đồ thị (A\*/Dijkstra/Sort), mô hình agent + histogram nối trực tiếp vào `Signal`. |
| **5. Sư phạm Giữ chân Khán giả (Retention Engine)**<br>*Veritasium* | • Câu hỏi Socratic phá vỡ trực giác sai.<br>• Nhịp **Pattern Interrupt** mỗi 4–7s (không để màn hình tĩnh quá lâu).<br>• Cân bằng âm lượng đạt chuẩn YouTube để không bị tụt gain hoặc méo tiếng khi chuyển đoạn. | Luật `<= 8s` static hold trong guide. | • Kiểm định **Visual Momentum** tự động trong `VisualAuditor`.<br>• **Voice-Locked `waitUntil`** để mọi pattern interrupt bám khít từng âm tiết thoại.<br>• **YouTube Mastering `-14 LUFS` / `-1.0 dBTP`**. |

---

## 4. Kiểm Toán Nội Bộ Từng Dòng Mã Fremion (`e:\video-engine\src\`)

Đọc trực tiếp mã nguồn đang chạy trên máy xác nhận 5 điểm nghẽn và cơ hội nâng cấp sau:

### 4.1 Điểm nghẽn Render Loop (`headless-renderer.js`, `cdp-client.js`, `ffmpeg-muxer.js`)
Kiểm tra trực tiếp [`src/render/headless-renderer.js:650-1054`](../src/render/headless-renderer.js#L650-L1054), [`src/render/cdp-client.js:852-890`](../src/render/cdp-client.js#L852-L890), và [`src/render/ffmpeg-muxer.js:335-365`](../src/render/ffmpeg-muxer.js#L335-L365) cho thấy nguyên nhân khiến 12 giây video mất ~7–8 phút:

1. **Vòng lặp chụp tuần tự chặn lẫn nhau (`headless-renderer.js:1007-1019`):**
   - Mỗi frame thực hiện nối tiếp: `cdp.evaluate(__fremionRenderFrame)` → đợi `requestAnimationFrame` trong trang (`L728`, tốn thêm ~16.6ms nhàn rỗi) → `document.fonts` scan lặp lại (`L731-751`) → `Page.captureScreenshot({ format: 'png' })` (`cdp-client.js:869`) → giải mã Base64 sang `Buffer` → `mux.writeFrame(pngBuf)` (`image2pipe -vcodec png`, `ffmpeg-muxer.js:341-343`).
2. **Nghịch lý Film Grain + PNG Zlib (Phát hiện đắt giá nhất):**
   - Ở `Stage.renderFrame()`, lớp phủ hạt phim `_renderFilmGrain` (`Mulberry32` trên toàn canvas `1920x1080`) tạo nhiễu ngẫu nhiên từng pixel trên 2 triệu điểm ảnh mỗi frame. Do nền `#060608` bị phủ nhiễu tần số cao, bộ nén PNG `zlib` không thể nén vùng tối đồng màu → kích thước mỗi ảnh PNG gửi qua WebSocket phình lên **`~1.35–1.50 MB/frame`** (~`1.9 MB` Base64 JSON/frame)! Đọc showcase frame thực tế vừa trích xuất cũng xác nhận: 1 ảnh PNG tĩnh 1080p từ engine hiện nặng `1.36–1.50 MB`!
3. **Thiếu Static-Frame Dedup & Chunked Checkpointing:**
   - Khi hai frame liên tiếp giống hệt nhau (ví dụ đoạn giữ nhấn 0.8s cuối beat), engine vẫn chụp, mã hóa PNG, truyền 1.9 MB qua WebSocket lại từ đầu thay vì tái sử dụng frame trước (hoặc đánh dấu hash nhanh).
   - Không có `--chunks` / `--resume`: nếu render video 10 phút bị ngắt ở phút thứ 8, hoặc chỉ sửa lại một đoạn 5 giây ở phút thứ 4, phải render lại 100% từ frame `0`.

**Đòn bẩy tăng tốc 4×–8× hoàn toàn trong giới hạn R5 (`i3-7020U`, `7.9 GB RAM`):**
- Thêm tùy chọn `imageFormat: 'jpeg'` (`quality: 94`, mặc định cho MP4 export cuối; giữ `png` cho `fremion thumbnail`, `audit`, và chế độ `--lossless`), giúp giảm payload frame từ `~1.4 MB` xuống `~90–140 KB` (nhanh hơn rõ rệt cả JPEG encode lẫn IPC WebSocket).
- Dùng `HeadlessExperimental.beginFrame` (`--enable-begin-frame-control`) khi Chrome hỗ trợ để bỏ độ trễ chờ `requestAnimationFrame` (~16.67ms/frame).
- Cho phép chuyển film grain sang bộ lọc xác định siêu nhẹ hoặc tách hạt grain khỏi pass chụp tĩnh khi bật **Static-Frame Reuse**.
- Thêm **Content-Addressed Chunked Render & `--resume`** (`chunks` 15–30s lưu cache theo hash cảnh + ghép bằng FFmpeg `concat -c copy`) và **bộ đệm pipelined 1-ahead capture**.

### 4.2 Điểm nghẽn Biểu diễn Toán, Code & Chuyển động
- [`src/primitives/math-expr.js`](../src/primitives/math-expr.js): Đã có KaTeX DOM + `getPart(tokenId)` trả `getBoundingClientRect()` chính xác từng token (`MathExpr`), nhưng chưa có cơ chế **so khớp AST/token giữa 2 `MathExpr` (`TransformMatchingMath`)** để tự tính đường cong `arcMove` từng ký hiệu khi biến đổi phương trình.
- [`src/primitives/motion-fx.js`](../src/primitives/motion-fx.js): Đã có 5 helper (`squashStretch`, `arcMove`, `smearTrail`, `followThrough`, `hitStop`), chưa có **Impact Frames**, **Shutter Motion Blur**, **ZoomedLens**, **ShowPassingFlash**, và **per-node `fpsStep`** (12fps trên 60fps stage).
- Chưa có **`InkStroke`** (variable-width tapered polygon kiểu `perfect-freehand` để vẽ mũi tên, vòng khoanh, chữ ký, highlighter hữu cơ) và **`CodeBlock`** (Patience Diff + syntax highlight offline cho video CS/AI).

### 4.3 Điểm nghẽn Studio, Choreography & Audio
- [`src/studio/ui/studio.js`](../src/studio/ui/studio.js): Giao diện Studio hiện sạch, ổn định ở `1280x720` và `800x600`, nhưng chưa có **Audio Waveform canvas**, chưa có **kéo-thả mốc `waitUntil`**, chưa có **Bezier/Spring Curve Editor**, và chưa cho phép click/kéo node trực tiếp trên `#fm-stage` hay bật **Live `VisualAuditor` Overlay**.
- [`src/audio/foley.js`](../src/audio/foley.js) & `offline-mixer.js`: Mới có 7 preset Foley; `pan` phải truyền thủ công thay vì **Auto-Spatial Panning** nối vào tọa độ `screenX` của node trên Camera; thiếu convolution room reverb nhẹ và thiếu chuỗi **ITU-R BS.1770-4 K-weighted Loudness (`-14.0 LUFS`) + 4× oversampled True-Peak Limiter (`<= -1.0 dBTP`)**.

---

## 5. Ma Trận Chấm Điểm Các Trụ Cột Nâng Cấp & Rà Soát R5

Mỗi trụ cột ứng viên được chấm theo thang **1–10** và kiểm tra qua **6 Cổng Chống Phình To R5** (`G1` Core Purity, `G2` Zero Heavy Deps, `G3` Seek-Invariance, `G4` Visual QA, `G5` Audio/Bilingual NFC, `G6` Non-Goal Justification):

| Trụ cột nâng cấp | Sức nặng thị giác / âm thanh | Mở khóa làm phim dài 5–15 phút | Đòn bẩy cho AI Director | Cổng R5 (`G1–G6`) | Rủi ro bất định (Determinism) | Kết luận ưu tiên |
|---|---|---|---|---|---|---|
| **A. Cinema & Morph Engine** (`TransformMatchingMath`, `CodeBlock` Patience Diff, `InkStroke` áp lực, `ImpactFrameFX`, `ShutterMotionBlur`, `ZoomedLens`, `ShowPassingFlash`, `fpsStep`, `TransitionSeries`) | **10 / 10** | 8 / 10 | **9 / 10** | Đạt **6/6** (Pure JS Canvas2D + KaTeX DOM, 0 WebGL) | Thấp (mọi sub-sample & path morph đều tính từ `frame`) | **ƯU TIÊN #1 (Lõi Wave 4)** |
| **B. Voice-Locked Choreography & Studio v2** (`waitUntil`, `Generator` DSL compile-to-Timeline, `wordTimings` sync, Studio Waveform + Curve Editor + Live Auditor Overlay + Spatial World Director v2) | 7 / 10 | **10 / 10** | **10 / 10** | Đạt **6/6** (Zero Vite/React; Vanilla ESM trên `studio/server.js`) | Trung bình nếu generator không compile phẳng → bắt buộc **flatten tại `bake()`** | **ƯU TIÊN #1 (Lõi Wave 4)** |
| **C. Hyper-Render & Broadcast Audio** (`beginFrame`, `jpeg`/buffer pipeline, Static Dedup, Chunked `--resume`, 24+ Foley, Auto-Spatial Pan, Reverb, **ITU-R BS.1770 `-14 LUFS` / `-1.0 dBTP`**) | 8 / 10 | **10 / 10** | 7 / 10 | Đạt **6/6** (Zero GPU lock-in, tương thích `i3-7020U`) | Thấp (Dual-render `--lossless` & hash từng chunk) | **ƯU TIÊN #1 (Lõi Wave 4)** |
| **D. Pre-Baked Deterministic Simulation Pack** (`PhysicsWorld2D` va chạm/lò xo/N-vật, `NeuralNetViz`, `AlgoTrace` A\*/Dijkstra/Sort + live histogram) | **9 / 10** | 7 / 10 | 8 / 10 | Đạt **6/6** nếu **pre-bake 1 lần ở `setup()`** | Trung bình–Cao nếu cập nhật `dt` trực tiếp → chỉ nhận snapshot pre-baked | **ƯU TIÊN #2 (Wave 5)** |

### Những Thứ Kiên Quyết TỪ CHỐI (R5 Scope Guardrails)
Để giữ vững lời hứa *"thu hẹp trong khoảng hệ thống video như của Median + Alan Becker, không biến thành quái vật phình to đầy lỗi"*:
1. **TỪ CHỐI WebGL / Three.js / PBR Shaders:** Phá vỡ sự gọn nhẹ và làm phức tạp headless Chromium trên máy không có GPU rời. Canvas2D + 2.5D projection là đủ cho mọi ý tưởng 2D/isometric.
2. **TỪ CHỐI biến Studio thành Premiere/After Effects (đa track video/LUT/keying/React rewrite):** Studio chỉ phục vụ **code-first timeline inspection, waveform marker drag, curve tuning, bounds/QA inspection, và Excalidraw sync**.
3. **TỪ CHỐI nhúng Whisper / mô hình TTS nặng trong repo:** Giữ nguyên biên giới `VoiceoverAdapter` để bạn tự cắm mô hình AI giọng đọc tự train sau này mà không phình repo hay phá tính xác định.
4. **TỪ CHỐI mô phỏng `dt`-stateful không tua ngược được:** Mọi mô phỏng (kể cả Wave 5) phải cho ra kết quả khớp từng byte khi tua `0 -> 500 -> 120 -> 500`.

---

## 6. Lộ Trình Đề Xuất: **Fremion v2.0 ("Hyper-Cinema & Director")**

### Kiến Trúc Tổng Thể Sau Nâng Cấp

```mermaid
flowchart TB
    subgraph W4_Author["1. Authoring & Spatial Choreography (Trụ cột B)"]
        DSL["Generator DSL & waitUntil('marker')<br/>all / chain / sequence -> Flatten tại Timeline.bake()"]
        VOICE["VoiceoverAdapter wordTimings<br/>(Tự co giãn timing theo AI Voiceover tự train)"]
        STUDIO2["Browser Studio v2<br/>Audio Waveform + Draggable Markers + Curve Editor + Live QA Overlay"]
        DIR2["AI Director v2<br/>Continuous 2D Spatial World + CameraJourney + Momentum Audit"]
    end

    subgraph W4_Cinema["2. Cinema Visual & Morph Core (Trụ cột A)"]
        TMATH["TransformMatchingMath<br/>(AST token diff & arc flight trên #fm-math-layer)"]
        CODE["CodeBlock (Patience Diff + Offline Syntax)<br/>InkStroke (Variable-Width Taper & Highlighter)"]
        CINEMA["Kinetic & Cinema Optics<br/>ImpactFrameFX + Shutter Motion Blur (180°)<br/>ZoomedLens + ShowPassingFlash + fpsStep (12fps)"]
        TRANS["TransitionSeries & Flubber Contour Morph"]
    end

    subgraph W4_Engine["3. Hyper-Render & -14 LUFS Audio (Trụ cột C)"]
        HYPER["Headless Hyper-Render<br/>beginFrame + fast JPEG + Static Dedup<br/>Chunked Cache & --resume"]
        AUDIO2["Broadcast Mastering Audio<br/>24+ Foley + Auto-Spatial Pan(screenX) + Reverb<br/>ITU-R BS.1770 (-14 LUFS) & 4x True-Peak (-1 dBTP)"]
    end

    W4_Author --> W4_Cinema
    DSL --> W4_Engine
    W4_Cinema --> W4_Engine
```

### Đề Xuất Chia Milestone Cho Wave 4 (Chặt Chẽ, Kiểm Chứng Từng Cấp, Không Làm Ẩu)

- **`W4-M1` — Hyper-Render Engine (`beginFrame`, Fast-JPEG, Static Dedup, Chunked `--resume`)**
  - Giữ tương thích 100% với `537/537` bài test hiện có (chế độ PNG mặc định cho `thumbnail`/`audit`).
  - Benchmark thực tế trên `i3-7020U`: mục tiêu rút thời gian xuất MP4 1080p60 nhanh hơn tối thiểu **3.5×–5×**, resume được từ chunk hỏng mà vẫn giữ `ffprobe` & determinism 100%.
- **`W4-M2` — Cinema Optics, Variable-Width Ink & Morph Core**
  - Implement pure-JS `InkStroke` (tapering kiểu `perfect-freehand` + `highlighter`), `TransformMatchingMath` (`#fm-math-layer` AST diff + `arcMove` token matching), `CodeBlock` (Patience Diff + syntax tokenizer offline), `Flubber`-grade contour morph, `ImpactFrameFX`, `ShutterMotionBlur` (deterministic multi-subframe accumulation), `ZoomedLens`, `ShowPassingFlash`, `fpsStep` per-node (`12fps` stepped tactile motion), và `TransitionSeries`.
- **`W4-M3` — Broadcast Audio & Auto-Spatial Soundscape (`-14 LUFS`)**
  - Mở rộng `foley.js` lên 24+ chất âm (paper, chalk, penSweep, highlighter, riser, boom, relay, latch...), thêm **Auto-Spatial Stereo Panning** tự động từ `node.getScreenBounds()`, convolution room reverb pure-JS, và bộ chuẩn hóa loudness **ITU-R BS.1770-4 (`-14.0 LUFS`) + 4× Oversampled True-Peak (`<= -1.0 dBTP`)** khớp cả `OfflineMixer` lẫn `WebAudioPlayer`.
- **`W4-M4` — Voice-Locked `waitUntil` DSL & Browser Studio v2**
  - Choreography Generator DSL (`waitUntil`, `all`, `chain`, `sequence`) biên dịch phẳng xuống `Timeline` để giữ 100% seek invariance; đồng bộ `wordTimings` từ `VoiceoverAdapter`.
  - Nâng cấp `src/studio/ui/`: Audio Waveform Canvas, kéo-thả Voice Markers có ripple-shift, Cubic-Bezier/Spring Curve Editor, Direct Node Inspector, và Live `VisualAuditor` Overlay.
- **`W4-M5` — AI Director v2 (Spatial World) + Flagship Cinema 60s Showcase**
  - AI Director dàn toàn bộ kịch bản thành bản đồ không gian 2D liên tục (`CameraJourney`), tự chèn `TransformMatchingMath` & `TransitionSeries`, thêm luật **Visual Momentum** vào `VisualAuditor`.
  - Chứng minh toàn bộ hệ thống bằng **1 video flagship 60 giây (`3,600` frames @ `1080p60`)** (gấp ~5 lần thời lượng video demo Wave 1–3!) dùng **100% camera liên tục + `TransformMatchingMath` + `CodeBlock` + `InkStroke` + `StickCharacterRig` + `ImpactFrameFX` + `ShutterMotionBlur` + `waitUntil` voice markers + audio chuẩn `-14 LUFS`**, render qua **Chunked Hyper-Render**, và pass toàn bộ Unit + E2E Tiers 1–4 mới + cũ.
- **Wave 5 (Tiếp nối ngay sau Wave 4):** Gói **Pre-Baked Deterministic Simulation (`PhysicsWorld2D`, `NeuralNetViz`, `AlgoTrace` + `SimHistogram`)** để chạm nốt phân khúc *Welch Labs / Primer / Reducible / Sebastian Lague*.

---

## 7. Đề Xuất Cách Vận Hành Đội Ngũ AI Agent Cho Wave 4

Đúng theo nguyên tắc bạn đã dặn *(ưu tiên chất lượng tuyệt đối, AI QA từng dòng code gay gắt, tôn trọng giới hạn usage, không làm vỏ rỗng)*, mỗi Milestone `W4-M1..M5` sẽ vận hành theo vòng lặp **4 vai trò tách biệt** trước khi được đánh dấu xong:
1. **Research & ADR Architect:** Viết **ADR khóa hợp đồng toán học + edge case** trước khi code bất kỳ file `src/` nào.
2. **Core / Feature Engineers:** Chỉ implement đúng hợp đồng ADR, pure JS ESM, zero `Math.random()`, zero `Georgia`, 100% browser-safe.
3. **Adversarial Code QA Reviewer:** Soi diff từng dòng (tính bất biến khi tua ngược, rò rỉ bộ nhớ/Chrome, chia `0`/`NaN`/`Infinity`, contrast WCAG, Unicode NFD/NFC).
4. **Opaque-Box E2E Verifier:** Chỉ công nhận xong khi Unit tests + Chrome CDP thật + FFmpeg `ffprobe`/WAV/PNG pixel thật đạt 100%, không bỏ qua hay nới lỏng bất kỳ assertion nào.
