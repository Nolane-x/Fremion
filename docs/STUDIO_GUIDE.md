# Fremion Studio — Hướng Dẫn Sử Dụng & Cộng Tác AI (User + AI Co-Creation Guide)

> **Ngôn ngữ / Languages:** Tiếng Việt (NFC) & English  
> **Yêu cầu / Requirements:** Node.js `>= 22.0.0`, Google Chrome / Microsoft Edge / Chromium, FFmpeg (cho xuất MP4 / for MP4 export)  
> **Kiến trúc / Architecture:** Zero-bloat local-first (`127.0.0.1`), 100% offline, deterministic integer-frame (`1920×1080 @ 60fps`).

---

## 1. Cài Đặt & Khởi Chạy Đa Nền Tảng (Cross-Platform Installation & Launch)

Fremion Studio không dùng Electron hay Node SEA. Mọi nền tảng đều khởi chạy cửa sổ desktop cô lập (`--app=`) trực tiếp bằng trình duyệt hệ thống (Edge/Chrome/Chromium) kết nối tới máy chủ loopback `127.0.0.1`.

### 1.1 Windows (`win32`)

Vị trí mặc định: `%LOCALAPPDATA%\FremionStudio` (kèm lối tắt Start Menu và Desktop).

```powershell
# 1. Biên dịch launcher gốc < 200 KB (nếu chưa có dist/fremion-studio.exe)
npm run build:studio-exe

# 2. Cài đặt chính thức vào %LOCALAPPDATA%\FremionStudio + tạo lối tắt
node <repo-root>/bin/fremion.js studio install

# 3. Kiểm tra tình trạng cài đặt và SHA-256
node <repo-root>/bin/fremion.js studio status

# 4. Gỡ cài đặt (xem trước bằng --dry-run)
node <repo-root>/bin/fremion.js studio uninstall --dry-run
node <repo-root>/bin/fremion.js studio uninstall
```

- **Khởi chạy trực tiếp:** Nhấp đúp `Fremion Studio` trên Desktop/Start Menu, hoặc chạy `dist/fremion-studio.exe --root "<repo-root>"`.
- **Cài đặt thử nghiệm (sandbox):** Thêm `--prefix <temp-dir>` để không chạm tới `%LOCALAPPDATA%` thật.
- **Tùy chọn CLI:** `--no-shortcuts`, `--force`, `--build`, `--exe <path>`, `--json`.

### 1.2 macOS (`darwin`)

Vị trí mặc định: `~/Applications/Fremion Studio.app`.

```bash
# Cài đặt gói ứng dụng macOS (.app bundle kèm Info.plist & icon Retina)
node <repo-root>/bin/fremion.js studio install --platform darwin

# Kiểm tra trạng thái & mã băm SHA-256
node <repo-root>/bin/fremion.js studio status --platform darwin

# Khởi chạy qua Spotlight / Launchpad / Finder hoặc CLI:
open "$HOME/Applications/Fremion Studio.app"
```

### 1.3 Linux (`linux` — Chuẩn XDG Desktop Entry v1.5)

Vị trí mặc định: `~/.local/bin/fremion-studio`, `~/.local/share/applications/fremion-studio.desktop`, và icon `hicolor` (scalable SVG + `512×512` PNG).

```bash
node <repo-root>/bin/fremion.js studio install --platform linux
node <repo-root>/bin/fremion.js studio status --platform linux
```

Sau khi cài đặt, tìm **Fremion Studio** trong menu ứng dụng của GNOME / KDE / XFCE hoặc chạy `fremion-studio`.

### 1.4 Web PWA (Chrome / Edge "Install app")

Khi mở Fremion Studio trên trình duyệt:

```bash
node <repo-root>/bin/fremion.js studio scenes/wave1-physics-math/scene.js --port 4173
```

1. Truy cập `http://127.0.0.1:4173`.
2. Nhấn biểu tượng **Install Fremion Studio / Cài đặt ứng dụng** trên thanh địa chỉ của Chrome hoặc Edge.
3. Trình duyệt sử dụng `/manifest.webmanifest`, `/icon.svg`, `/app-icon-192.png`, và `/app-icon-512.png` (100% offline, Obsidian `#060608`).

### 1.5 Đóng Gói Phát Hành (Release Packager)

```bash
npm run package:studio-release
```

Xuất ra `dist/release/` (untracked trong git):
- `fremion-studio-win-x64.exe` (`< 204,800` bytes)
- `fremion-studio-macos-app.tar.gz` (`Fremion Studio.app/` + `install.sh` + `README-MACOS.txt`)
- `fremion-studio-linux-xdg.tar.gz` (XDG layout + `install.sh` + `README-LINUX.txt`)
- `SHA256SUMS.txt` (mã băm SHA-256 chữ thường, đã sắp xếp)

---

## 2. Kết Nối Tác Tử AI Qua MCP (`fremion mcp`)

Fremion Studio tích hợp sẵn máy chủ **Model Context Protocol (MCP)** chạy qua `stdio` JSON-RPC 2.0 (zero external dependencies) phiên bản **`1.13.0`** với **46 công cụ** và **10 tài nguyên** (`fremion://scene`, `fremion://collab/state`, `fremion://collab/annotations`, `fremion://collab/proposals`, `fremion://assets`, `fremion://board`, `fremion://projects`, `fremion://character-motion`, `fremion://compositor`, `fremion://graph`).

> **Mẹo nhanh / Quick Copy:** Mở tab **Cộng tác AI (`AI Co-Op`)** trong Studio và nhấn nút **Sao chép cấu hình MCP (`Copy MCP Config`)** để lấy JSON sẵn có cho phiên Studio đang mở.

### 2.1 Cấu hình JSON dùng chung (Antigravity / Claude Desktop / Cursor / Codex)

Thay `<repo-root>` bằng đường dẫn tuyệt đối tới thư mục mã nguồn Fremion trên máy bạn:

```json
{
  "mcpServers": {
    "fremion-studio": {
      "command": "node",
      "args": ["<repo-root>/bin/fremion-mcp.js"],
      "env": {
        "FREMION_WORKSPACE": "<repo-root>"
      }
    }
  }
}
```

Hoặc dùng CLI subcommand (hữu ích khi `fremion` đã được link trên `PATH`):

```json
{
  "mcpServers": {
    "fremion-studio": {
      "command": "fremion",
      "args": ["mcp", "--workspace", "<repo-root>"]
    }
  }
}
```

| Công cụ AI | Vị trí cấu hình gợi ý |
|---|---|
| **Antigravity** | Bảng cấu hình MCP / `mcp_config.json` của workspace hoặc user profile |
| **Claude Desktop** | `claude_desktop_config.json` (trong thư mục cấu hình Claude Desktop của hệ điều hành) |
| **Cursor** | `.cursor/mcp.json` trong dự án hoặc cài đặt **Settings → MCP** |
| **Codex** | Khai báo `[mcp_servers.fremion-studio]` trỏ tới `node <repo-root>/bin/fremion-mcp.js` |

### 2.2 Tự động phát hiện phiên & bảo mật token

Khi Studio chạy, phiên làm việc được đăng ký vào `~/.fremion/studio-sessions.json` (quyền `0o600` trên POSIX). `fremion-mcp.js` tự động tìm phiên đang hoạt động và xác thực bằng `x-fremion-agent-token` trên loopback `127.0.0.1`. Có thể chỉ định tường minh bằng `--url <url> --agent-token <token>`.

### 2.3 Danh sách 46 công cụ MCP (`v1.13.0`)

- **Quan sát & điều khiển:** `studio_status`, `studio_get_scene`, `studio_seek_frame`, `studio_capture_frame`
- **Cộng tác & ghi chú:** `studio_get_collab_state`, `studio_list_annotations`, `studio_add_annotation`, `studio_update_annotation`, `studio_reply_annotation`, `studio_post_message`, `studio_set_presence`
- **Đề xuất & QA:** `studio_list_proposals`, `studio_propose_patch`, `studio_run_audit`, `studio_auto_repair_propose`
- **Tài nguyên & xuất bản:** `studio_list_assets`, `studio_create_scene`, `studio_export_mp4`
- **Bảng vẽ Storyboard (Wave 11 / `fremion://board`):** `studio_board_get`, `studio_board_draw`, `studio_board_capture_png`, `studio_board_compile`
- **Quản lý Dự án (Wave 12 / `fremion://projects`):** `studio_project_list`, `studio_project_create`, `studio_project_open`, `studio_project_checkpoint`, `studio_project_integrity`, `studio_project_package`
- **Hoạt ảnh Nhân vật (Wave 12 / `fremion://character-motion`):** `studio_character_get_rig`, `studio_character_set_pose`, `studio_character_add_keyframe`, `studio_character_apply_action`, `studio_character_save_pose`, `studio_character_capture_preview`
- **Compositor VFX (Wave 13 / `fremion://compositor`):** `studio_compositor_get`, `studio_compositor_patch`, `studio_compositor_add_layer`, `studio_compositor_add_mask`, `studio_compositor_add_track`
- **Đồ thị Thủ tục (Wave 13 / `fremion://graph`):** `studio_graph_get`, `studio_graph_patch`, `studio_graph_add_node`, `studio_graph_validate_asset`
- **Nhân vật & Camera Wave 13:** `studio_character_set_state_machine`, `studio_character_retarget_landmarks`, `studio_camera_apply_match_move`

---

## 3. Quy Trình Cộng Tác Người + AI (Human + AI Co-Creation Workflow)

### 3.1 Dải Hiện Diện Trực Tiếp (Presence Strip)
- Trên thanh lệnh trên cùng có **Presence Pill** hiển thị trạng thái cộng tác (`Chế độ đơn / Solo` hoặc số tác tử AI đang trực tuyến).
- Nhấp vào cộng tác viên AI để **nhảy nhanh tới đúng frame** tác tử đang xem hoặc chỉnh sửa.
- Sự kiện SSE `collab-seek` cho phép Studio đồng bộ playhead theo thời gian thực khi AI kiểm tra khung hình.

### 3.2 Ghim Đánh Giá Trên Sân Khấu (Review Pins — Phím `P`)
1. Nhấn **`P`** để bật chế độ đặt ghim (Pin Drop Mode).
2. Nhấp trực tiếp lên vùng cần góp ý trên Stage (`1920×1080` world coordinates).
3. Nhập nhận xét tiếng Việt hoặc tiếng Anh rồi lưu — ghim hiển thị ngay trên **Pin Overlay** và dưới dạng chấm đánh dấu trên **Timeline Waveform Track**.
4. Tác tử AI đọc ghim qua `studio_list_annotations`, phản hồi trực tiếp qua `studio_reply_annotation`, và đánh dấu giải quyết khi hoàn tất.

### 3.3 Hàng Đợi Đề Xuất & Diff Trước → Sau (Proposals Queue)
1. AI gửi đề xuất chỉnh sửa qua `studio_propose_patch` (hoặc `studio_auto_repair_propose`).
2. Mở tab **Cộng tác AI → Đề xuất (`Proposals`)** để xem bảng **Trước → Sau (Before → After)** từng thuộc tính (`x`, `y`, `opacity`, `color`, `duration`, ...).
3. Nhấn **Xem trước (`Preview`)** để áp dụng thử không phá hủy ngay trên Stage.
4. Nhấn **Phê duyệt (`Approve`)** để lưu vào sidecar + ghi vào lịch sử hoàn tác, hoặc **Từ chối (`Reject`)** để giữ nguyên.

### 3.4 Luồng Trao Đổi Chung & Tự Sửa Lỗi QA (Shared Thread & Auto-Fix QA)
- **Thread:** Trao đổi trực tiếp giữa Người và AI ngay trong tab **Luồng (`Thread`)**; nhấn `Ctrl+Enter` để gửi nhanh.
- **Auto-Fix QA:** Nhấn nút **Auto-Fix QA** để Studio chạy kiểm tra hình học và tạo đề xuất sửa chồng lấn / lề an toàn / vùng trống âm (`>= 60%`) dưới dạng proposal có thể xem trước trước khi duyệt.

### 3.5 Hoàn Tác / Làm Lại Giao Dịch (Transactional Undo/Redo)
- Mọi thao tác chỉnh gizmo, phê duyệt proposal, và sửa layout đều được ghi vào `<scene>.collab.json` với `seq` đơn điệu (tối đa `100` bước lịch sử).
- Dùng **`Ctrl+Z` / `Ctrl+Y`** (hoặc nút trên thanh công cụ / tab **Lịch sử (`History`)**). Nếu ghi đĩa thất bại, trạng thái tự động rollback an toàn.

---

## 4. Không Gian Làm Việc Studio v7 (Workspace Tour)

### 4.1 Project Hub & Tạo Cảnh Mới Từ 5 Mẫu (Templates)
Mở ngăn **Cảnh (`Scenes`)** bên thanh công cụ trái để tìm kiếm cảnh theo tên/đường dẫn, chuyển cảnh tức thời, hoặc nhấn **+ Tạo cảnh mới** (inline modal Obsidian, không dùng `window.prompt`):

| Mẫu (`template`) | Mô tả |
|---|---|
| `blank` | Cảnh Obsidian `#060608` tối giản kèm tiêu đề, phụ đề và `TimelineRuler` |
| `manim_proof` | Chứng minh toán học kiểu Manim với hình khối & phương trình KaTeX |
| `calculus_riemann` | Hệ trục `Axes`, đường cong giải tích và tổng Riemann trực quan |
| `multi_camera` | Bố cục chia đôi khung hình (`MultiCamera` + `MovingCamera` / `StaticCamera`) |
| `mesh_3d` | Khối `Mesh3D` thuần Canvas2D (không cần WebGL) với chiếu sáng & xoay 3D |

### 4.2 Cây Cấu Trúc Cảnh (Scene Outliner)
- Mở ngăn **Cấu trúc (`Outliner`)** để duyệt cây node phân cấp, thu gọn/mở rộng container, và lọc nhanh theo ID hoặc loại node.
- Nhấp node trong Outliner sẽ đồng bộ chọn trực tiếp với **Stage Gizmo** và ngược lại.

### 4.3 Trình Duyệt Tài Nguyên / Foley / Tư Thế (Asset Browser)
- Mở ngăn **Tài nguyên (`Assets`)** với 3 mục con:
  - **Foley SFX:** Nghe thử tức thời bằng `WebAudio` xác định (`generateFoleySamples`) và sao chép đoạn code `audio.addSfx(...)`.
  - **Tư thế / HĐ (`Poses / Actions`):** Duyệt thư viện Alan Becker (`32` tư thế, `18` hành động 60fps).
  - **Media / SVG:** Duyệt bản đồ offline và bộ icon SVG kèm nút sao chép snippet.

### 4.4 Trung Tâm Xuất Bản Hợp Nhất (Unified Export Center)
Mở từ ngăn **Công cụ (`Tools`)** hoặc tab **QA & Xuất (`QA & Export`)**:
- Xuất **MP4 (`1080p60` H.264/AAC)** toàn cảnh, theo **Section**, hoặc theo **Frame Range** (`startFrame`–`endFrame`).
- Theo dõi tiến độ trực tiếp và nhấn **Hủy (`Cancel`)** bất kỳ lúc nào.
- Xuất **PNG Thumbnail**, **Excalidraw v2 (`.excalidraw`)**, và **Timings (`.timings.json`)**.

---

## 4.5. Wave 11 — Bảng Vẽ Storyboard Vô Cực & Biên Tập Trực Tiếp Trên Studio (`v1.11.0`)

### A. Không gian `Board` ↔ `Stage` (Infinite Storyboard Canvas — luồng 1 chiều)
- Chuyển đổi chế độ trực tiếp trên thanh trên cùng giữa **`Sân khấu` (`Stage`, `#mode-stage-btn`)** và **`Bảng vẽ` (`Board`, `#mode-board-btn`)**.
- Vẽ phác thảo kịch bản phân cảnh bằng thanh công cụ 10 nút Obsidian (`Select`, `Hand`, `Frame 16:9`, `Rect`, `Ellipse`, `Diamond`, `Line`, `Arrow`, `Text` hỗ trợ IME tiếng Việt NFC, `Freedraw`), pan/zoom, snap-to-grid, và hoàn tác/làm lại độc lập (`board.excalidraw`, tối đa `100` bước).
- **Cộng tác AI trên Bảng vẽ:** AI gọi `studio_board_draw` (mặc định `draft: true`), `studio_board_get`, và `studio_board_capture_png` (trả về PNG thực qua Headless Chrome). Giao diện tự cập nhật qua SSE `board-updated`, hiển thị huy hiệu số bản nháp AI và nút **`Chấp nhận bản nháp AI` (`Accept AI Drafts`, `#board-accept-drafts-btn`)**.
- **Biên dịch 1 chiều (`Board → Stage`):** Nhấn **Biên dịch (`Compile`, `#board-compile-btn`)** hoặc gọi MCP `studio_board_compile` để xuất file ESM mới vào `scenes/<...>.js`. File `scene.js` gốc **không bao giờ bị ghi đè** (mặc định `overwrite: false`).

### B. Direct Timeline CRUD (`Beat` / `Chapter` / `Marker`)
- Thanh tiêu đề Timeline cung cấp nút **`+ Beat`**, **`+ Chapter`**, **`+ Marker`** và ngăn quản lý trực tiếp (`TimelineEditorController`).
- Đồng bộ hai chiều `timeSec ↔ frame` và `durationSec ↔ endSec`, bảng màu Obsidian, danh sách `EASINGS` thực từ `src/core/easing.js`, nhãn nguồn gốc (`scene.js` / `sidecar` / `scene.js + sidecar`), và lưu vết xóa an toàn (`deletedBeats`/`deletedChapters`/`deletedMarkers`) trong `<scene>.timings.json` mà **không chỉnh sửa `scene.js`**.

### C. Direct Stage Node Authoring (`+ Node`), Inspector Content Editor & Render Parity
- Nút **`+ Node` (`#content-add-node-btn`)** mở hộp thoại Obsidian hỗ trợ đầy đủ **9 loại node**: `text`, `math` (xem trước KaTeX an toàn qua `fremionKatexTrust`), `rect`, `circle`, `line`, `arrow`, `image` cục bộ, `svg` (từ asset hoặc XML nội tuyến được làm sạch qua `sanitizeSvgXml`), và `character` (`StickCharacterRig`).
- Mục **Nội dung & Hiệu ứng (`#inspector-content-section`)** trong tab `Inspector` tự động phân loại **3 tầng chỉnh sửa**:
  - `studio-added` — node thêm từ Studio (chỉnh sửa/xóa đầy đủ).
  - `sidecar-editable` — node từ `scene.js` cho phép ghi đè không phá hủy (`text`, `latex`, màu, `opacity`, `visible`, timing, easing, ẩn/khôi phục).
  - `imperative-guarded` — node điều khiển bằng code (`AlwaysRedraw`, `Viewport3D`, `Mesh3D`, Signal/updater). Giao diện hiện biểu ngữ cảnh báo màu hổ phách, khóa các trường bị chặn, và cung cấp nút **Mở Cộng tác AI (`Open AI Co-Op`)** 1 chạm.
- Tích hợp trình soạn thảo **Foley SFX (`28` preset)** với nút nghe thử `WebAudio` xác định.
- **Bảo toàn Render Parity (`<scene>.content.json`):** Cả **Browser Studio** và lệnh CLI **`fremion render <scenePath> --out <output.mp4>`** đều tự động nạp theo thứ tự `timings` → `content` → `layout` mà **giữ nguyên `scene.js` từng byte (`SHA-256` bất biến)**, đi kèm lịch sử `Undo`/`Redo` qua `CollabStore`.

---

## 4.6. Wave 12 & 12.5 — Tổ Hợp 12 Hệ Thống Sáng Tạo & Nâng Cấp Điều Hướng Trực Tiếp (`v1.12.1` / 12-System Creative Suite + Studio UX Overhaul)

Wave 12 hoàn thiện toàn bộ 12 hệ thống làm việc sáng tạo trên kiến trúc mô-đun (`src/studio/w12/`, `src/studio/w12/sidecars/`, `src/studio/ui/w12/`), giữ nguyên `scene.js` từng byte (`SHA-256` bất biến) và tương thích hai chiều với kết xuất headless `fremion render --no-dedup`. Wave 12.5 (`v1.12.1`, `ADR-064`–`ADR-066`) nâng cấp thanh chuyển chế độ `#workspace-mode-toggle` thành **8 không gian làm việc trên 1 dòng** ở màn hình rộng (`> 1180px`): **`Dự án` (`Home`)** | **`Trình tự` (`Sequence`)** | **`Bảng vẽ` (`Board`)** | **`Sân khấu` (`Stage`)** | **`Nhân vật` (`Character`)** | **`Camera`** | **`Xem` (`Preview`)** | **`Xuất` (`Render`)**. Khi thu gọn `<= 1180px` (bao gồm `800×600`), 4 chế độ lõi ở lại thanh chính và 4 chế độ phụ tự động chuyển vào menu ARIA **`Thêm ▾` (`More ▾`)** có chấm vàng hổ phách báo trạng thái đang hoạt động.

- **Thanh tiện ích trái (`#left-rail` Quick-Access Hub):** Truy cập 1 chạm tới 4 trình quản lý Wave 12 (`Media`, `Mẫu` / `Templates`, `Phong cách` / `Style`, `Bố cục` / `Layout`) và trả tiêu điểm bàn phím sạch khi đóng.
- **Không gian làm việc trực tiếp không chặn màn hình:** `Nhân vật` & `Camera` gắn trực tiếp vào khung bên `#w12-mode-dock` cạnh Sân khấu sống (giữ `Space`, `Ctrl+K` hoạt động bình thường); `Trình tự` hiển thị trong luồng `#sequence-workspace[data-presentation="workspace"]`; `Xuất` gắn trực tiếp trong `#render-workspace`.
- **Trải nghiệm chỉnh khớp nhân vật thân thiện (`Nhân vật`):** 10 tên khớp song ngữ tiếng Việt NFC / tiếng Anh (`Thân trên` → `Gối phải` / `Upper Torso` → `Right Knee`), ô nhập góc **độ (`°`)** đồng bộ hai chiều với radian trong `<stem>.motion.json`, nhãn trạng thái dễ hiểu (**`Chưa chỉnh sửa riêng`** / **`Đang áp dụng bản chỉnh`** | EN: **`No custom overrides`** / **`Custom overrides active`**), thẻ CTA mở cảnh mẫu khi cảnh chưa có nhân vật, tự động phóng vừa nhân vật trên desktop (`> 960px`) và giữ nguyên `100%` không che thanh zoom trên màn hình nhỏ (`<= 960px`).

| # | Hệ thống (System) | Lược đồ / API chính | Điểm nổi bật (`VI` / `EN`) |
|---|---|---|---|
| **12** | **Quản lý Dự án & Trang chủ Obsidian Editorial Ledger** (*Project Manager & Home*) | `fremion.project/v1` · `/api/projects*` · MCP `fremion://projects` (`studio_project_*`) | Mở bằng `--home`, `--desktop`, hoặc `/?view=home`; 5 mẫu khởi tạo, nhật ký phục hồi crash (`.fremion/journal.json`), checkpoint/diff/khôi phục an toàn, kiểm định toàn vẹn & relink, đóng gói `.tar.gz` POSIX USTAR xác định. |
| **7** | **Quản lý Chuỗi & Cảnh quay** (*Sequence & Shot Manager*) | `fremion.sequence/v1` · `/api/projects/:id/sequence*` | Lập kế hoạch nhiều chương/cảnh quay, kiểm tra tính liên tục (`continuity`), tạo `render-plan` có mốc frame toàn cục đơn điệu. |
| **11** | **Rạp Xem trước & Phát lại** (*Preview & Playback Theater*) | `#mode-preview-btn` · `preview-theater.js` | So sánh A/B split-wipe (`#preview-capture-a-btn`, `#preview-wipe-range`), vòng lặp In/Out (`I`/`O`), tốc độ shuttle `J`/`K`/`L`, chọn chất lượng proxy & khung tỷ lệ (`16:9`, `9:16`, `1:1`, `4:5`). |
| **1** | **Không gian Đối tượng & Lớp** (*Object & Layer Workspace*) | `fremion.workspace/v1` · `/api/workspace` (`<stem>.workspace.json`) | Nhóm lớp lồng nhau, khóa/ẩn/thứ tự `zOrder`/nhãn tiếng Việt NFC/điểm xoay `pivot` cộng thêm mà không sửa `validateLayoutSidecar`. |
| **8** | **Công cụ Bố cục & Dẫn hướng** (*Visual Composition & Layout Tools*) | `layout-guides-eval.js` · `composition-guides.js` | Thước dẫn hướng (`guides`), lưới bố cục (`thirds`, `golden`, `columns12`, `split50`, `split6040`, `mathStage`), bắt lưới thông minh, vùng an toàn & khoảng trống âm `>= 60%`. |
| **2** | **Trình quản lý Tài nguyên v2** (*Asset & Media Manager v2*) | `/api/assets/v2*` (`assets.index.json`) | Đánh chỉ mục metadata PNG/SVG/WAV không phụ thuộc bên ngoài, chống trùng SHA-256, theo dõi sử dụng & relink an toàn. |
| **9** | **Thư viện Thành phần Tái sử dụng** (*Reusable Components & Templates*) | `fremion.components/v1` · `/api/components*` | 8 mẫu biên tập sẵn có, CRUD phạm vi `project`/`personal`, biến thể (`variants`), chèn instance bảo toàn `localOverrides`, tách liên kết (`detach`). |
| **10** | **Trình quản lý Hệ thống Thiết kế** (*Design System & Style Manager*) | `fremion.design-system/v1` · `/api/design-system*` | Bảng màu Obsidian, `$token.*` tự động phân giải, kiểm tra tương phản & hạn mức màu nhấn (`<= 2` hue), từ chối phông chữ bị cấm với mã lỗi HTTP `400`. |
| **3** | **Đạo diễn Camera** (*Camera Director Workspace*) | `fremion.camera/v1` · `/api/camera*` (`<stem>.camera.json`) | Keyframe 2D/Bézier không reload cảnh (`0` `scene-reloaded`), đa góc máy & shot cut, kèm seam chuẩn bị Wave 13 (`projection`, `framing.focalMm`, `camera3d.orbit`). |
| **4** | **Thiết kế Chuyển động Nhân vật** (*Character Motion Designer*) | `fremion.motion/v2` · `/api/motion*` · MCP `fremion://character-motion` (`studio_character_*`) | Lớp override/additive, giới hạn khớp giải phẫu (`jointConstraints`), lật đối xứng L/R, action clips (`12–60fps`), xem trước PNG qua MCP `studio_character_capture_preview`, và seam Wave 13 (`space`, `stateMachine`, `retargetSource`, `behaviorIntent`, `physicsBindings`). |
| **5** | **Trình quản lý Kết xuất** (*Render Manager*) | `fremion.render-queue/v1` · `/api/render-queue*` | Hàng đợi FIFO đơn luồng bền vững, 8 preset mặc định (`mp4-1080p60`, `mp4-4k60`, `mp4-shorts-9x16`, `mp4-square-1x1`, `png-sequence`, `png-thumbnail`, `wav-audio`, `project-bundle`), tạm dừng/tiếp tục/hủy/thử lại, truyền phát HTTP `Range`, và so sánh đầu ra bằng SHA-256 + split-wipe. |
| **6** | **Tùy chỉnh Không gian làm việc** (*Workspace Customization*) | `fremion.workspace-layouts/v1` · `/api/workspace-layouts*` | **6 bố cục tích hợp sẵn** (`Authoring / Default`, `Storyboard`, `Character Animation`, `Camera & Layout`, `Preview & Review`, `Production`), CRUD preset riêng (`user`/`project`), thanh kéo chia khung, ghim/nổi (float/re-dock) Right Dock, sắp xếp lại tab & chuyển tức thời qua **`Ctrl+K`**. |

### Bố cục Preset nhanh qua `Ctrl+K` (*Workspace Presets*)
Nhấn **`Ctrl+K`** (hoặc `Cmd+K`) và gõ tên bố cục (không phân biệt dấu tiếng Việt) để chuyển tức thời giữa `default`, `storyboard`, `character-animation`, `camera-layout`, `preview-review`, và `production`.

### Render Manager & Bảo toàn `scene.js`
Mọi tệp cấu hình Wave 12 & Wave 13 (`scene.layout.json`, `scene.workspace.json`, `design-system.json`, `scene.camera.json`, `scene.motion.json`, `scene.content.json`, `scene.timings.json`, `scene.graph.json`, `scene.compositor.json`) đều được đưa vào `computeSceneCacheKey()` và áp dụng giống hệt nhau giữa **Browser Studio** và **`fremion render --no-dedup`**.

---

## 4.7. Wave 13 — Alan Becker 2D+3D, State Machine, Compositor & VFX Graph (`v1.13.0` / `ADR-067`–`ADR-076`)

Wave 13 hợp nhất **7 trụ cột** vào trong 8 không gian làm việc hiện có của Wave 12.5 và 5 khe `StudioPanelRegistry` (không phình thanh topbar):

- **Ngăn `VFX / Graph` (khe `'right-dock'`):** Truy cập từ thanh tiện ích trái (`Left Utility Rail`) để chỉnh sửa **Compositor** (`fremion.compositor/v1`: lớp blend/matte, Lift/Gamma/Gain, halation, grain từ `Stage._grainTiles`) và **Procedural Graph** (`fremion.graph/v1`: kiểm định `.fremion-graph.json` qua `POST /api/graph/validate-asset`, lưu an toàn kèm `If-Match`).
- **Tab `Wave 13 (v2)` trong không gian `Nhân vật` (`Character`):** Hiển thị và đồng bộ tóm tắt `CharacterRig3D` (`spaceBlend`), `MotionStateMachine`, `retargetSource`, `behaviorIntent`, `physicsBindings` và `ProceduralLocomotion`.
- **12 công cụ MCP & 2 tài nguyên mới (`8/34` → `10/46`):**
  - Tài nguyên: `fremion://compositor`, `fremion://graph`.
  - Công cụ: `studio_compositor_{get,patch,add_layer,add_mask,add_track}`, `studio_graph_{get,patch,add_node,validate_asset}`, `studio_character_set_state_machine`, `studio_character_retarget_landmarks`, `studio_camera_apply_match_move`.
  - Mọi thao tác ghi đè/xóa dữ liệu Wave 13 do con người tạo bởi tác tử AI đều được bảo vệ bằng mã **HTTP `403`** (`_assertAgentNonDestructiveSeams`).

---

## 5. Bảng Phím Tắt (Keyboard Shortcuts Cheat-Sheet)

| Phím tắt | Chức năng / Action |
|---|---|
| `Ctrl+K` / `Cmd+K` | Mở / đóng Bảng lệnh (`Command Palette`, tìm kiếm mờ không dấu tiếng Việt) |
| `Alt+1` – `Alt+8` | Chuyển nhanh 8 không gian làm việc (`Dự án`, `Trình tự`, `Bảng vẽ`, `Sân khấu`, `Nhân vật`, `Camera`, `Xem`, `Xuất`) — tự động khóa khi đang gõ trong ô nhập hoặc tổ hợp IME |
| `Space` | Phát / Tạm dừng (Play / Pause) |
| `←` / `→` | Lùi / Tiến 1 frame |
| `Home` / `End` | Nhảy tới frame đầu / cuối |
| `G` | Bật / tắt lưới vùng an toàn (`Safe Grid`) |
| `Q` | Bật / tắt lớp kiểm định QA (`QA Overlay`) |
| `P` | Bật / tắt chế độ đặt Ghim đánh giá (`Review Pin Mode`) |
| `Ctrl+Z` / `Cmd+Z` | Hoàn tác (`Undo`) |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Làm lại (`Redo`) |
| `Ctrl+Enter` | Gửi tin nhắn trong luồng trao đổi AI (`Thread`) |
| `Esc` | Đóng modal / bảng lệnh / popover / thoát chế độ đặt ghim |

---

## 6. Xử Lý Sự Cố Thường Gặp (Troubleshooting)

- **Thiếu `fremion-studio.exe` trên Windows:** Chạy `npm run build:studio-exe` (cần `.NET Framework 4.x csc.exe` tích hợp sẵn của Windows) hoặc thêm cờ `--build` khi gọi `fremion studio install`.
- **Không tìm thấy trình duyệt desktop:** Cài Google Chrome, Microsoft Edge hoặc Chromium; có thể chỉ định thủ công qua biến môi trường `FREMION_DESKTOP_BROWSER`.
- **Cảnh báo SHA-256 mismatch khi chạy `fremion studio status`:** Tệp launcher hoặc metadata đã bị chỉnh sửa sau khi cài. Chạy `fremion studio install --force` để khôi phục sạch.
- **Không có âm thanh khi xem thử:** Kiểm tra nút **`Âm: Bật`** trên thanh Transport và đảm bảo bạn đã tương tác ít nhất một lần trên cửa sổ để trình duyệt mở khóa `AudioContext`.
