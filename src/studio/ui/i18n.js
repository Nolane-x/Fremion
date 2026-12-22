/**
 * Fremion Browser Studio v7 — Bilingual Vietnamese (NFC) & English Engine
 *
 * Pure browser ESM, zero external URLs, zero Math.random/Date.now, zero legacy serif fonts.
 * Default locale: 'vi' (strict NFC normalization on every user-facing string).
 */

const STORAGE_KEY = 'fremion.studio.locale';
const SUPPORTED_LOCALES = new Set(['vi', 'en']);

export function normalizeNfc(value) {
  if (value === undefined || value === null) return '';
  return String(value).normalize('NFC');
}

const RAW_DICTIONARY = {
  vi: {
    'toolbar.switchScene': 'Chuyển cảnh làm việc',
    'toolbar.cmdPalette': 'Bảng lệnh',
    'toolbar.cmdPaletteTitle': 'Mở bảng lệnh (Ctrl+K)',
    'toolbar.openScene': 'Mở cảnh…',
    'toolbar.undo': 'Hoàn tác',
    'toolbar.undoTitle': 'Hoàn tác (Ctrl+Z)',
    'toolbar.redo': 'Làm lại',
    'toolbar.redoTitle': 'Làm lại (Ctrl+Y)',
    'toolbar.langToggleTitle': 'Chuyển ngôn ngữ Tiếng Việt / English',
    'toolbar.renderPng': 'Xuất PNG',
    'toolbar.renderPngTitle': 'Kết xuất ảnh PNG tại khung hình hiện tại',
    'toolbar.exportMp4': 'Xuất MP4',
    'toolbar.exportMp4Title': 'Kết xuất video MP4 1080p60',
    'toolbar.cancelRender': 'Hủy',
    'toolbar.cancelRenderTitle': 'Hủy tác vụ kết xuất đang chạy',

    'presence.solo': 'Chế độ đơn',
    'presence.human': 'Người',
    'presence.ai': 'AI',
    'presence.online': 'đang kết nối',
    'presence.idle': 'Chưa có cộng tác viên AI',

    'rail.scenes': 'Cảnh',
    'rail.scenesTitle': 'Danh sách cảnh & Tạo cảnh mới',
    'rail.outliner': 'Cấu trúc',
    'rail.outlinerTitle': 'Cây đối tượng trong cảnh',
    'rail.assets': 'Tài nguyên',
    'rail.assetsTitle': 'Phông chữ, Foley, Dáng & Bản đồ ngoại tuyến',
    'rail.tools': 'Công cụ',
    'rail.toolsTitle': 'Xuất / Nhập Excalidraw & Timings',
    'rail.collapse': 'Thu gọn thanh bên',

    'left.scenesTitle': 'Cảnh trong dự án',
    'left.newScene': '+ Tạo cảnh mới',
    'left.newSceneHint': 'Khởi tạo mẫu cảnh Obsidian từ kho tài nguyên',
    'left.outlinerTitle': 'Cây cấu trúc cảnh',
    'left.outlinerEmpty': 'Chưa có đối tượng nào trên sân khấu.',
    'left.assetsTitle': 'Tài nguyên ngoại tuyến',
    'left.assetsLoading': 'Đang tải danh mục tài nguyên…',
    'left.assetsError': 'Không đọc được danh sách tài nguyên',
    'left.assetsRetry': 'Thử lại',
    'left.assetFonts': 'Phông chữ',
    'left.assetFoley': 'Âm thanh Foley',
    'left.assetPoses': 'Tư thế nhân vật',
    'left.assetActions': 'Hành động',
    'left.assetMapsIcons': 'Bản đồ & Biểu tượng',
    'left.assetTemplates': 'Mẫu cảnh',
    'left.toolsTitle': 'Công cụ & Trao đổi tệp',
    'left.toolsHint': 'Xuất hoặc nhập dữ liệu thời gian và bảng Excalidraw.',

    'transport.stepBack': 'Lùi 1 khung hình (←)',
    'transport.stepFwd': 'Tiến 1 khung hình (→)',
    'transport.play': 'Phát',
    'transport.pause': 'Tạm dừng',
    'transport.playTitle': 'Phát / Tạm dừng (Space)',
    'transport.loop': 'Lặp',
    'transport.loopTitle': 'Bật / Tắt phát lặp lại',
    'transport.audioOn': 'Âm: Bật',
    'transport.audioMuted': 'Âm: Tắt',
    'transport.audioTitle': 'Bật / Tắt âm thanh xem trước',
    'transport.safeGrid': 'Lưới',
    'transport.safeGridTitle': 'Bật / Tắt lưới vùng an toàn (G)',
    'transport.ripple': 'Ripple',
    'transport.rippleTitle': 'Bật / Tắt chế độ dịch chuyển Ripple',
    'transport.curveEditor': 'Đ.cong',
    'transport.curveEditorTitle': 'Mở trình chỉnh đường cong easing',
    'transport.qaAudit': 'QA',
    'transport.qaAuditTitle': 'Bật / Tắt lớp kiểm định hình ảnh trực tiếp (Q)',
    'transport.proxy': 'Proxy',
    'transport.proxyTitle': 'Độ phân giải xem trước khi kéo thanh thời gian',
    'transport.exportTimings': 'Xuất Timings',
    'transport.exportExcalidraw': 'Xuất Excalidraw',
    'transport.importExcalidraw': 'Nhập Excalidraw',

    'dock.inspector': 'Thuộc tính',
    'dock.collab': 'Cộng tác AI',
    'dock.qa': 'QA & Xuất',
    'dock.toggleTitle': 'Ẩn / Hiện bảng bên phải',

    'inspector.gizmo': 'Điều khiển sân khấu',
    'inspector.snap10px': 'Bắt lưới 10px',
    'inspector.gizmoHint': 'Nhấn vào đối tượng hoặc điểm dừng camera',
    'inspector.trackers': 'ValueTrackers',
    'inspector.resetAll': 'Đặt lại',
    'inspector.characterDirector': 'Đạo diễn nhân vật',
    'inspector.spatialWorld': 'Không gian 2D',
    'inspector.hide': 'Ẩn',
    'inspector.show': 'Hiện',
    'inspector.chaptersBeats': 'Chương & Nhịp',
    'inspector.visualQa': 'Kiểm định hình ảnh',
    'inspector.fullAuditBtn': 'QA 4 lớp',
    'inspector.boundsInspector': 'Danh sách vùng bao',

    'collab.title': 'Cộng tác AI',
    'collab.refresh': 'Làm mới',
    'collab.pinMode': 'Chế độ ghim góp ý (P)',
    'collab.pinModeShort': 'Ghim góp ý (P)',
    'collab.autoRepair': 'Tự sửa QA',
    'collab.copyMcp': 'Sao chép MCP',
    'collab.mcpCopied': 'Đã sao chép cấu hình MCP vào clipboard',
    'collab.mcpSelectHint': 'Đã bôi đen JSON — nhấn Ctrl+C để sao chép',
    'collab.mcpTitle': 'Cấu hình MCP Studio',
    'collab.mcpHint': 'Dán đoạn JSON này vào cấu hình MCP client (chạy từ thư mục gốc repo Fremion hoặc dùng đường dẫn tuyệt đối bên dưới):',
    'collab.mcpClose': 'Đóng',
    'collab.mcpCopyAgain': 'Sao chép JSON',
    'collab.presenceHeading': 'Thành viên trực tuyến',
    'collab.noPresence': 'Chưa có thành viên nào báo trạng thái.',
    'collab.presenceYou': 'Bạn',
    'collab.presenceJump': 'Nhảy tới khung hình f{frame}',
    'collab.presenceStatus.idle': 'rảnh',
    'collab.presenceStatus.inspecting': 'đang xem',
    'collab.presenceStatus.proposing': 'đang đề xuất',
    'collab.presenceStatus.editing': 'đang sửa',
    'collab.presenceStatus.rendering': 'đang xuất',
    'collab.summaryHeading': 'Tổng quan phiên làm việc',
    'collab.annotationsLabel': 'Ghim góp ý',
    'collab.proposalsLabel': 'Đề xuất AI',
    'collab.messagesLabel': 'Tin nhắn',
    'collab.subtab.proposals': 'Đề xuất',
    'collab.subtab.pins': 'Ghim',
    'collab.subtab.thread': 'Trao đổi',
    'collab.subtab.history': 'Lịch sử',
    'collab.subtabsAria': 'Các mục Cộng tác AI',
    'collab.recentMessages': 'Trao đổi gần đây',
    'collab.noMessages': 'Chưa có tin nhắn trao đổi nào.',
    'collab.recentProposals': 'Đề xuất gần đây',
    'collab.noProposals': 'Chưa có đề xuất chỉnh sửa nào.',
    'collab.noProposalsFiltered': 'Không có đề xuất khớp bộ lọc.',
    'collab.filter.all': 'Tất cả',
    'collab.filter.pending': 'Chờ duyệt',
    'collab.filter.decided': 'Đã xử lý',
    'collab.filter.open': 'Đang mở',
    'collab.filter.resolved': 'Đã xong',
    'collab.target.layout': 'bố cục',
    'collab.target.timings': 'thời gian',
    'collab.target.annotation': 'ghim',
    'collab.status.pending': 'chờ duyệt',
    'collab.status.approved': 'đã duyệt',
    'collab.status.rejected': 'từ chối',
    'collab.status.superseded': 'đã thay thế',
    'collab.status.open': 'đang mở',
    'collab.status.in_progress': 'đang xử lý',
    'collab.status.resolved': 'đã xong',
    'collab.diffProp': 'Thuộc tính',
    'collab.diffBefore': 'Trước',
    'collab.diffAfter': 'Sau',
    'collab.diffCurrent': 'hiện tại',
    'collab.diffCount': '{count} mục',
    'collab.previewBtn': 'Xem trước',
    'collab.previewStopBtn': 'Dừng xem',
    'collab.previewBanner': 'Đang xem trước đề xuất: {title}',
    'collab.approveBtn': 'Duyệt',
    'collab.rejectBtn': 'Từ chối',
    'collab.rejectNotePlaceholder': 'Ghi chú từ chối (tùy chọn)…',
    'collab.proposalApproved': 'Đã duyệt và áp dụng: {title}',
    'collab.proposalRejected': 'Đã từ chối: {title}',
    'collab.proposalFailed': 'Xử lý đề xuất thất bại: {error}',
    'collab.noPins': 'Chưa có ghim góp ý nào. Nhấn P để ghim lên sân khấu.',
    'collab.noPinsFiltered': 'Không có ghim khớp bộ lọc.',
    'collab.cat.layout': 'Bố cục',
    'collab.cat.timing': 'Thời gian',
    'collab.cat.math': 'Công thức',
    'collab.cat.audio': 'Âm thanh',
    'collab.cat.style': 'Phong cách',
    'collab.cat.general': 'Chung',
    'collab.pinComposerTitle': 'Ghim góp ý tại f{frame}',
    'collab.pinComposerCategory': 'Danh mục',
    'collab.pinComposerPlaceholder': 'Nhập góp ý (Ctrl+Enter để lưu)…',
    'collab.pinSaveBtn': 'Lưu ghim',
    'collab.pinCancelBtn': 'Hủy',
    'collab.pinSaved': 'Đã thêm ghim #{num} tại f{frame}',
    'collab.pinSaveFailed': 'Lưu ghim thất bại: {error}',
    'collab.pinReplyPlaceholder': 'Trả lời ghim này…',
    'collab.pinReplyBtn': 'Trả lời',
    'collab.pinResolveBtn': 'Hoàn tất',
    'collab.pinReopenBtn': 'Mở lại',
    'collab.pinDeleteBtn': 'Xóa',
    'collab.pinNodeLabel': 'node: {nodeId}',
    'collab.threadPlaceholder': 'Nhắn tin với trợ lý AI (Ctrl+Enter để gửi)…',
    'collab.threadSendBtn': 'Gửi',
    'collab.threadSendFailed': 'Gửi tin nhắn thất bại: {error}',
    'collab.role.human': 'Người',
    'collab.role.agent': 'AI',
    'collab.role.system': 'Hệ thống',
    'collab.historyEmpty': 'Chưa có lịch sử chỉnh sửa cộng tác.',
    'collab.historyCurrent': 'Hiện tại',
    'collab.historyUndo': 'Hoàn tác máy chủ',
    'collab.historyRedo': 'Làm lại máy chủ',
    'collab.historyUndone': 'Đã hoàn tác: {summary}',
    'collab.historyRedone': 'Đã làm lại: {summary}',
    'collab.historyFailed': 'Lỗi lịch sử cộng tác: {error}',
    'collab.historyCursor': '{cursor} / {total}',

    'qa.exportTitle': 'Xuất bản & Kết xuất',
    'qa.exportDesc': 'Xuất tệp thời gian, Excalidraw hoặc chạy kiểm định toàn diện 4 bộ kiểm tra.',
    'qa.auditOff': 'Chưa bật kiểm định QA',

    'dope.tweens': 'Chuyển động',
    'dope.beats': 'Nhịp',
    'dope.camera': 'Máy quay',
    'dope.actions': 'Hành động',
    'dope.toggleHide': 'DopeSheet −',
    'dope.toggleShow': 'DopeSheet +',

    'char.rig': 'Nhân vật',
    'char.clearIk': 'Xóa IK',
    'char.fps': 'FPS',
    'char.expr': 'Biểu cảm',
    'char.allCategories': 'Tất cả danh mục',
    'char.searchPlaceholder': 'Tìm tư thế / hành động…',
    'char.noRigs': 'Chưa có nhân vật StickCharacterRig trong cảnh',
    'char.none': '(không có)',
    'char.loading': 'Đang tải thư viện tư thế & hành động ngoại tuyến…',
    'char.loadError': 'Không tải được thư viện tư thế/hành động ngoại tuyến',
    'char.poses': 'Tư thế',
    'char.actions': 'Hành động',
    'char.applyPose': 'Áp dụng tư thế',
    'char.previewAction': 'Xem trước',
    'char.scheduleAction': 'Lên lịch',
    'char.noFilterMatch': 'Không có tư thế hoặc hành động khớp bộ lọc',
    'char.rigCount': '{count} rig',
    'char.expandSection': 'Mở rộng Đạo diễn nhân vật',
    'char.collapseSection': 'Thu gọn Đạo diễn nhân vật',

    'aria.leftRail': 'Thanh công cụ trái',
    'aria.leftDrawer': 'Ngăn kéo không gian làm việc',
    'aria.stageViewport': 'Khung nhìn sân khấu',
    'aria.stageGizmo': 'Lớp điều khiển sân khấu',
    'aria.pinOverlay': 'Lớp ghim góp ý',
    'aria.orbitGizmo': 'Điều khiển góc quay 3D',
    'aria.stageTransport': 'Thanh phát sân khấu',
    'aria.playBtn': 'Phát / Tạm dừng',
    'aria.audioBtn': 'Âm thanh / Tắt tiếng',
    'aria.proxyScale': 'Tỷ lệ độ phân giải Proxy',
    'aria.dopeSheetToggle': 'Ẩn / Hiện DopeSheet',
    'aria.inspectorPanel': 'Bảng thuộc tính cảnh',
    'aria.dockTabs': 'Các thẻ bảng phải',
    'aria.spatialMinimap': 'Bản đồ không gian 2D',
    'aria.runFullAudit': 'Chạy kiểm định QA 4 lớp',
    'aria.curvePopover': 'Trình chỉnh đường cong Easing',
    'aria.curveTabs': 'Chế độ đường cong Easing',
    'aria.curveSvg': 'Xem trước đường cong Easing',

    'status.loadedScene': 'Đã tải {id}',
    'status.rippleOn': 'Đã bật chế độ Ripple',
    'status.rippleOff': 'Đã tắt chế độ Ripple',
    'status.pinModeOn': '{label}: BẬT',
    'status.pinModeOff': '{label}: TẮT',
    'status.newScenePrompt': 'Nhập tên cảnh mới (vd: bai-giang-1):',
    'status.newSceneCreated': 'Đã tạo cảnh mới: {path}',
    'status.newSceneFailed': 'Tạo cảnh mới thất bại: {error}',
    'status.paletteCmdFailed': 'Lỗi thực thi lệnh: {error}',
    'status.autoRepairDone': 'Tự sửa bố cục: {count} đề xuất',
    'status.autoRepairFailed': 'Tự sửa bố cục thất bại: {error}',
    'status.restoreTrackers': 'Đã khôi phục tất cả ValueTrackers theo timeline',
    'status.undoDone': 'Hoàn tác: {label}',
    'status.redoDone': 'Làm lại: {label}',
    'status.agentSeek': '{name} đã chuyển tới khung hình {frame}',

    'curve.title': 'Trình chỉnh Đường cong',
    'curve.close': 'Đóng',
    'curve.tween': 'Chuyển động',
    'curve.preset': 'Mẫu sẵn',
    'curve.cubicBezier': 'Cubic-Bezier',
    'curve.spring': 'Lò xo',
    'curve.stiffness': 'Độ cứng',
    'curve.damping': 'Giảm chấn',
    'curve.mass': 'Khối lượng',
    'curve.clampOvershoot': 'Chặn vượt ngưỡng',
    'curve.copy': 'Sao chép',

    'timeline.resizerLabel': 'Kéo để thay đổi chiều cao thanh thời gian',
    'timeline.waveformLabel': 'Dạng sóng âm thanh',
    'timeline.markersTrackLabel': 'Các mốc thời gian kéo thả được',
    'timeline.scrubberLabel': 'Thanh tua khung hình',

    'palette.ariaLabel': 'Bảng lệnh nhanh',
    'palette.activeBadge': 'ĐANG MỞ',
    'palette.placeholder': 'Gõ lệnh, tên cảnh hoặc phím tắt…',
    'palette.empty': 'Không tìm thấy lệnh phù hợp.',
    'palette.hint': '↑↓ di chuyển · Enter thực thi · Esc đóng',
    'palette.group.transport': 'Điều khiển & Hiển thị',
    'palette.group.edit': 'Chỉnh sửa & Lịch sử',
    'palette.group.collab': 'AI & Cộng tác',
    'palette.group.scenes': 'Chuyển cảnh',
    'palette.group.export': 'Xuất bản & Tệp',

    'cmd.playPause': 'Phát / Tạm dừng',
    'cmd.stepBack': 'Lùi 1 khung hình',
    'cmd.stepFwd': 'Tiến 1 khung hình',
    'cmd.jumpStart': 'Về khung hình đầu (0)',
    'cmd.jumpEnd': 'Tới khung hình cuối',
    'cmd.toggleLoop': 'Bật / Tắt phát lặp lại',
    'cmd.toggleAudio': 'Bật / Tắt âm thanh',
    'cmd.toggleSafeGrid': 'Bật / Tắt Lưới An Toàn',
    'cmd.toggleQaOverlay': 'Bật / Tắt lớp Kiểm định QA',
    'cmd.toggleDopeSheet': 'Đóng / Mở bảng DopeSheet',
    'cmd.toggleLeftRail': 'Đóng / Mở ngăn trái',
    'cmd.toggleRightDock': 'Đóng / Mở bảng phải',
    'cmd.proxy1': 'Độ phân giải xem trước 1.0x',
    'cmd.proxy05': 'Độ phân giải xem trước 0.5x',
    'cmd.proxy025': 'Độ phân giải xem trước 0.25x',
    'cmd.toggleLang': 'Chuyển ngôn ngữ (Tiếng Việt / English)',
    'cmd.undo': 'Hoàn tác thao tác',
    'cmd.redo': 'Làm lại thao tác',
    'cmd.toggleRipple': 'Bật / Tắt chế độ Ripple',
    'cmd.toggleCurve': 'Mở / Đóng Trình chỉnh Đường cong',
    'cmd.toggleSnap': 'Bật / Tắt bắt lưới Gizmo 10px',
    'cmd.tabInspector': 'Mở thẻ Thuộc tính',
    'cmd.tabCollab': 'Mở thẻ Cộng tác AI',
    'cmd.tabQa': 'Mở thẻ QA & Xuất',
    'cmd.togglePinMode': 'Bật / Tắt chế độ Ghim góp ý',
    'cmd.collabTabProposals': 'Mở hàng đợi Đề xuất AI',
    'cmd.collabTabPins': 'Mở danh sách Ghim góp ý',
    'cmd.collabTabThread': 'Mở luồng Trao đổi AI',
    'cmd.collabCopyMcp': 'Sao chép cấu hình MCP Studio',
    'cmd.collabUndo': 'Hoàn tác chỉnh sửa Cộng tác (máy chủ)',
    'cmd.collabRedo': 'Làm lại chỉnh sửa Cộng tác (máy chủ)',
    'cmd.runFullAudit': 'Chạy kiểm định QA 4 lớp',
    'cmd.requestAutoRepair': 'Yêu cầu AI đề xuất tự sửa bố cục',
    'cmd.renderPng': 'Kết xuất ảnh PNG tại khung hình này',
    'cmd.exportMp4': 'Xuất video MP4',
    'cmd.exportTimings': 'Xuất tệp .timings.json',
    'cmd.exportExcalidraw': 'Xuất tệp .excalidraw',
    'cmd.importExcalidraw': 'Nhập tệp .excalidraw',
    'cmd.openScene': 'Mở tệp cảnh từ máy tính…',
    'cmd.switchScene': 'Chuyển sang cảnh: {name}',
  },
  en: {
    'toolbar.switchScene': 'Switch Workspace Scene',
    'toolbar.cmdPalette': 'Command Palette',
    'toolbar.cmdPaletteTitle': 'Open Command Palette (Ctrl+K)',
    'toolbar.openScene': 'Open Scene…',
    'toolbar.undo': 'Undo',
    'toolbar.undoTitle': 'Undo (Ctrl+Z)',
    'toolbar.redo': 'Redo',
    'toolbar.redoTitle': 'Redo (Ctrl+Y)',
    'toolbar.langToggleTitle': 'Toggle Vietnamese / English UI',
    'toolbar.renderPng': 'Render PNG',
    'toolbar.renderPngTitle': 'Render PNG thumbnail at current frame',
    'toolbar.exportMp4': 'Export MP4',
    'toolbar.exportMp4Title': 'Export 1080p60 MP4 video',
    'toolbar.cancelRender': 'Cancel',
    'toolbar.cancelRenderTitle': 'Cancel active render job',

    'presence.solo': 'Solo',
    'presence.human': 'Human',
    'presence.ai': 'AI',
    'presence.online': 'online',
    'presence.idle': 'No AI collaborators connected',

    'rail.scenes': 'Scenes',
    'rail.scenesTitle': 'Workspace scenes & New Scene',
    'rail.outliner': 'Outliner',
    'rail.outlinerTitle': 'Scene node hierarchy',
    'rail.assets': 'Assets',
    'rail.assetsTitle': 'Offline fonts, Foley, poses & maps',
    'rail.tools': 'Tools',
    'rail.toolsTitle': 'Export / Import Excalidraw & Timings',
    'rail.collapse': 'Collapse left drawer',

    'left.scenesTitle': 'Workspace Scenes',
    'left.newScene': '+ New Scene',
    'left.newSceneHint': 'Scaffold a new Obsidian scene template',
    'left.outlinerTitle': 'Scene Outliner',
    'left.outlinerEmpty': 'No stage nodes evaluated yet.',
    'left.assetsTitle': 'Offline Assets',
    'left.assetsLoading': 'Loading asset catalog…',
    'left.assetsError': 'Failed to load asset catalog',
    'left.assetsRetry': 'Retry',
    'left.assetFonts': 'Fonts',
    'left.assetFoley': 'Foley SFX',
    'left.assetPoses': 'Poses',
    'left.assetActions': 'Actions',
    'left.assetMapsIcons': 'Maps / Icons',
    'left.assetTemplates': 'Templates',
    'left.toolsTitle': 'Tools & Exchange',
    'left.toolsHint': 'Export or import timeline timings and Excalidraw boards.',

    'transport.stepBack': 'Step back 1 frame (←)',
    'transport.stepFwd': 'Step forward 1 frame (→)',
    'transport.play': 'Play',
    'transport.pause': 'Pause',
    'transport.playTitle': 'Play / Pause (Space)',
    'transport.loop': 'Loop',
    'transport.loopTitle': 'Toggle loop playback',
    'transport.audioOn': 'Audio: On',
    'transport.audioMuted': 'Audio: Muted',
    'transport.audioTitle': 'Toggle preview audio mute',
    'transport.safeGrid': 'Grid',
    'transport.safeGridTitle': 'Toggle Safe Grid overlay (G)',
    'transport.ripple': 'Ripple',
    'transport.rippleTitle': 'Toggle Ripple edit mode',
    'transport.curveEditor': 'Curve',
    'transport.curveEditorTitle': 'Toggle easing Curve Editor',
    'transport.qaAudit': 'QA',
    'transport.qaAuditTitle': 'Toggle live Visual QA overlay (Q)',
    'transport.proxy': 'Proxy',
    'transport.proxyTitle': 'Proxy live scrubbing resolution',
    'transport.exportTimings': 'Export Timings',
    'transport.exportExcalidraw': 'Export Excalidraw',
    'transport.importExcalidraw': 'Import Excalidraw',

    'dock.inspector': 'Inspector',
    'dock.collab': 'AI Co-Op',
    'dock.qa': 'QA & Export',
    'dock.toggleTitle': 'Toggle right dock visibility',

    'inspector.gizmo': 'Stage Gizmo',
    'inspector.snap10px': 'Snap 10px',
    'inspector.gizmoHint': 'Click a stage node or waypoint',
    'inspector.trackers': 'ValueTrackers',
    'inspector.resetAll': 'Reset All',
    'inspector.characterDirector': 'Character Director',
    'inspector.spatialWorld': 'Spatial World',
    'inspector.hide': 'Hide',
    'inspector.show': 'Show',
    'inspector.chaptersBeats': 'Chapters & Beats',
    'inspector.visualQa': 'Visual QA',
    'inspector.fullAuditBtn': '4-Auditor QA',
    'inspector.boundsInspector': 'Bounds Inspector',

    'collab.title': 'AI Co-Op',
    'collab.refresh': 'Refresh',
    'collab.pinMode': 'Review Pin Mode (P)',
    'collab.pinModeShort': 'Drop Pin (P)',
    'collab.autoRepair': 'Auto-Fix QA',
    'collab.copyMcp': 'Copy MCP Config',
    'collab.mcpCopied': 'MCP config copied to clipboard',
    'collab.mcpSelectHint': 'JSON selected — press Ctrl+C to copy',
    'collab.mcpTitle': 'Studio MCP Config',
    'collab.mcpHint': 'Paste this JSON into your MCP client config (run from the Fremion repo root cwd or use the absolute entry path below):',
    'collab.mcpClose': 'Close',
    'collab.mcpCopyAgain': 'Copy JSON',
    'collab.presenceHeading': 'Active Presence',
    'collab.noPresence': 'No collaborators active right now.',
    'collab.presenceYou': 'You',
    'collab.presenceJump': 'Jump to frame f{frame}',
    'collab.presenceStatus.idle': 'idle',
    'collab.presenceStatus.inspecting': 'inspecting',
    'collab.presenceStatus.proposing': 'proposing',
    'collab.presenceStatus.editing': 'editing',
    'collab.presenceStatus.rendering': 'rendering',
    'collab.summaryHeading': 'Session Summary',
    'collab.annotationsLabel': 'Review Pins',
    'collab.proposalsLabel': 'Proposals',
    'collab.messagesLabel': 'Messages',
    'collab.subtab.proposals': 'Proposals',
    'collab.subtab.pins': 'Pins',
    'collab.subtab.thread': 'Thread',
    'collab.subtab.history': 'History',
    'collab.subtabsAria': 'AI Co-Op Sections',
    'collab.recentMessages': 'Recent Thread',
    'collab.noMessages': 'No messages yet.',
    'collab.recentProposals': 'Recent Proposals',
    'collab.noProposals': 'No proposals queued.',
    'collab.noProposalsFiltered': 'No proposals match this filter.',
    'collab.filter.all': 'All',
    'collab.filter.pending': 'Pending',
    'collab.filter.decided': 'Decided',
    'collab.filter.open': 'Open',
    'collab.filter.resolved': 'Resolved',
    'collab.target.layout': 'layout',
    'collab.target.timings': 'timings',
    'collab.target.annotation': 'annotation',
    'collab.status.pending': 'pending',
    'collab.status.approved': 'approved',
    'collab.status.rejected': 'rejected',
    'collab.status.superseded': 'superseded',
    'collab.status.open': 'open',
    'collab.status.in_progress': 'in progress',
    'collab.status.resolved': 'resolved',
    'collab.diffProp': 'Property',
    'collab.diffBefore': 'Before',
    'collab.diffAfter': 'After',
    'collab.diffCurrent': 'current',
    'collab.diffCount': '{count} items',
    'collab.previewBtn': 'Preview',
    'collab.previewStopBtn': 'Stop Preview',
    'collab.previewBanner': 'Previewing proposal: {title}',
    'collab.approveBtn': 'Approve',
    'collab.rejectBtn': 'Reject',
    'collab.rejectNotePlaceholder': 'Reject note (optional)…',
    'collab.proposalApproved': 'Approved & applied: {title}',
    'collab.proposalRejected': 'Rejected: {title}',
    'collab.proposalFailed': 'Proposal action failed: {error}',
    'collab.noPins': 'No review pins yet. Press P to drop a pin on stage.',
    'collab.noPinsFiltered': 'No pins match this filter.',
    'collab.cat.layout': 'Layout',
    'collab.cat.timing': 'Timing',
    'collab.cat.math': 'Math',
    'collab.cat.audio': 'Audio',
    'collab.cat.style': 'Style',
    'collab.cat.general': 'General',
    'collab.pinComposerTitle': 'Review Pin at f{frame}',
    'collab.pinComposerCategory': 'Category',
    'collab.pinComposerPlaceholder': 'Write review note (Ctrl+Enter to save)…',
    'collab.pinSaveBtn': 'Save Pin',
    'collab.pinCancelBtn': 'Cancel',
    'collab.pinSaved': 'Saved pin #{num} at f{frame}',
    'collab.pinSaveFailed': 'Failed to save pin: {error}',
    'collab.pinReplyPlaceholder': 'Reply to this pin…',
    'collab.pinReplyBtn': 'Reply',
    'collab.pinResolveBtn': 'Resolve',
    'collab.pinReopenBtn': 'Reopen',
    'collab.pinDeleteBtn': 'Delete',
    'collab.pinNodeLabel': 'node: {nodeId}',
    'collab.threadPlaceholder': 'Message AI collaborator (Ctrl+Enter to send)…',
    'collab.threadSendBtn': 'Send',
    'collab.threadSendFailed': 'Failed to send message: {error}',
    'collab.role.human': 'Human',
    'collab.role.agent': 'AI',
    'collab.role.system': 'System',
    'collab.historyEmpty': 'No server collab history yet.',
    'collab.historyCurrent': 'Current',
    'collab.historyUndo': 'Undo',
    'collab.historyRedo': 'Redo',
    'collab.historyUndone': 'Undone: {summary}',
    'collab.historyRedone': 'Redone: {summary}',
    'collab.historyFailed': 'Server history error: {error}',
    'collab.historyCursor': '{cursor} / {total}',

    'qa.exportTitle': 'Export & Render',
    'qa.exportDesc': 'Export timings/Excalidraw sidecars or run full 4-Auditor verification.',
    'qa.auditOff': 'QA Audit off',

    'dope.tweens': 'Tweens',
    'dope.beats': 'Beats',
    'dope.camera': 'Camera',
    'dope.actions': 'Actions',
    'dope.toggleHide': 'DopeSheet −',
    'dope.toggleShow': 'DopeSheet +',

    'char.rig': 'Rig',
    'char.clearIk': 'Clear IK',
    'char.fps': 'FPS',
    'char.expr': 'Expr',
    'char.allCategories': 'All categories',
    'char.searchPlaceholder': 'Search poses / actions…',
    'char.noRigs': 'No StickCharacterRig in active scene',
    'char.none': '(none)',
    'char.loading': 'Loading offline pose & action library…',
    'char.loadError': 'Offline pose/action library failed to load',
    'char.poses': 'Poses',
    'char.actions': 'Actions',
    'char.applyPose': 'Apply Pose',
    'char.previewAction': 'Preview Action',
    'char.scheduleAction': 'Schedule Action',
    'char.noFilterMatch': 'No poses or actions match current filter',
    'char.rigCount': '{count} rigs',
    'char.expandSection': 'Expand Character Director',
    'char.collapseSection': 'Collapse Character Director',

    'aria.leftRail': 'Workspace Rail',
    'aria.leftDrawer': 'Workspace Drawer',
    'aria.stageViewport': 'Stage Viewport',
    'aria.stageGizmo': 'Stage Gizmo Overlay',
    'aria.pinOverlay': 'Review Pins Overlay',
    'aria.orbitGizmo': 'Viewport3D Orbital Gizmo',
    'aria.stageTransport': 'Stage Transport',
    'aria.playBtn': 'Play / Pause',
    'aria.audioBtn': 'Audio / Mute',
    'aria.proxyScale': 'Proxy Scale',
    'aria.dopeSheetToggle': 'Toggle DopeSheet',
    'aria.inspectorPanel': 'Scene Inspector',
    'aria.dockTabs': 'Inspector Tabs',
    'aria.spatialMinimap': 'Spatial World Minimap',
    'aria.runFullAudit': 'Run Full 4-Auditor QA',
    'aria.curvePopover': 'Easing Curve Editor',
    'aria.curveTabs': 'Easing Mode',
    'aria.curveSvg': 'Easing curve preview',

    'status.loadedScene': 'Loaded {id}',
    'status.rippleOn': 'Ripple mode enabled',
    'status.rippleOff': 'Ripple mode disabled',
    'status.pinModeOn': '{label}: ON',
    'status.pinModeOff': '{label}: OFF',
    'status.newScenePrompt': 'Enter new scene name (e.g. lesson-1):',
    'status.newSceneCreated': 'Created new scene: {path}',
    'status.newSceneFailed': 'Failed to create scene: {error}',
    'status.paletteCmdFailed': 'Command failed: {error}',
    'status.autoRepairDone': 'Auto-repair: {count} proposal(s)',
    'status.autoRepairFailed': 'Auto-repair failed: {error}',
    'status.restoreTrackers': 'Restored all ValueTrackers to timeline',
    'status.undoDone': 'Undo: {label}',
    'status.redoDone': 'Redo: {label}',
    'status.agentSeek': '{name} jumped to frame {frame}',

    'curve.title': 'Curve Editor',
    'curve.close': 'Close',
    'curve.tween': 'Tween',
    'curve.preset': 'Preset',
    'curve.cubicBezier': 'Cubic-Bezier',
    'curve.spring': 'Spring',
    'curve.stiffness': 'Stiffness',
    'curve.damping': 'Damping',
    'curve.mass': 'Mass',
    'curve.clampOvershoot': 'Clamp overshoot',
    'curve.copy': 'Copy',

    'timeline.resizerLabel': 'Drag to resize timeline height',
    'timeline.waveformLabel': 'Audio waveform',
    'timeline.markersTrackLabel': 'Draggable timeline markers',
    'timeline.scrubberLabel': 'Frame scrubber',

    'palette.ariaLabel': 'Command Palette',
    'palette.activeBadge': 'ACTIVE',
    'palette.placeholder': 'Type a command, scene name, or shortcut…',
    'palette.empty': 'No matching commands found.',
    'palette.hint': '↑↓ navigate · Enter run · Esc close',
    'palette.group.transport': 'Transport & View',
    'palette.group.edit': 'Edit & History',
    'palette.group.collab': 'AI & Collaboration',
    'palette.group.scenes': 'Switch Scene',
    'palette.group.export': 'Scenes & Export',

    'cmd.playPause': 'Play / Pause',
    'cmd.stepBack': 'Step Frame Back',
    'cmd.stepFwd': 'Step Frame Forward',
    'cmd.jumpStart': 'Jump to Start (Frame 0)',
    'cmd.jumpEnd': 'Jump to End Frame',
    'cmd.toggleLoop': 'Toggle Loop Playback',
    'cmd.toggleAudio': 'Toggle Audio Mute',
    'cmd.toggleSafeGrid': 'Toggle Safe Grid',
    'cmd.toggleQaOverlay': 'Toggle QA Overlay',
    'cmd.toggleDopeSheet': 'Toggle DopeSheet',
    'cmd.toggleLeftRail': 'Toggle Left Rail Drawer',
    'cmd.toggleRightDock': 'Toggle Right Dock',
    'cmd.proxy1': 'Set Proxy Resolution 1.0x',
    'cmd.proxy05': 'Set Proxy Resolution 0.5x',
    'cmd.proxy025': 'Set Proxy Resolution 0.25x',
    'cmd.toggleLang': 'Toggle Language (VI / EN)',
    'cmd.undo': 'Undo',
    'cmd.redo': 'Redo',
    'cmd.toggleRipple': 'Toggle Ripple Mode',
    'cmd.toggleCurve': 'Toggle Curve Editor',
    'cmd.toggleSnap': 'Toggle Stage Gizmo Snap 10px',
    'cmd.tabInspector': 'Switch to Inspector Tab',
    'cmd.tabCollab': 'Switch to AI Co-Op Tab',
    'cmd.tabQa': 'Switch to QA & Export Tab',
    'cmd.togglePinMode': 'Drop Review Pin (P)',
    'cmd.collabTabProposals': 'Open Proposals Queue',
    'cmd.collabTabPins': 'Open Review Pins',
    'cmd.collabTabThread': 'Open AI Thread',
    'cmd.collabCopyMcp': 'Copy MCP Config',
    'cmd.collabUndo': 'Undo Server Collab Edit',
    'cmd.collabRedo': 'Redo Server Collab Edit',
    'cmd.runFullAudit': 'Run 4-Auditor QA',
    'cmd.requestAutoRepair': 'Request Auto-Repair Proposals',
    'cmd.renderPng': 'Render PNG Thumbnail',
    'cmd.exportMp4': 'Export MP4',
    'cmd.exportTimings': 'Export Timings (.timings.json)',
    'cmd.exportExcalidraw': 'Export Excalidraw',
    'cmd.importExcalidraw': 'Import Excalidraw',
    'cmd.openScene': 'Open Scene…',
    'cmd.switchScene': 'Switch to scene: {name}',
  },
};

const DICTIONARY = Object.freeze({
  vi: Object.freeze(Object.fromEntries(
    Object.entries(RAW_DICTIONARY.vi).map(([k, v]) => [k, normalizeNfc(v)]),
  )),
  en: Object.freeze(Object.fromEntries(
    Object.entries(RAW_DICTIONARY.en).map(([k, v]) => [k, normalizeNfc(v)]),
  )),
});

function readStoredLocale() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved && SUPPORTED_LOCALES.has(saved)) {
        return saved;
      }
    }
  } catch {
    // ignore storage access errors in restricted origins
  }
  return 'vi';
}

function writeStoredLocale(locale) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, locale);
    }
  } catch {
    // ignore storage access errors in restricted origins
  }
}

let currentLocale = readStoredLocale();

export function getLocale() {
  return currentLocale;
}

export function setLocale(locale) {
  const next = normalizeNfc(locale).trim().toLowerCase();
  if (!SUPPORTED_LOCALES.has(next)) {
    throw new RangeError(`Unsupported Studio locale "${locale}"; expected "vi" or "en"`);
  }
  currentLocale = next;
  writeStoredLocale(next);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = next;
    document.documentElement.dataset.fmLocale = next;
  }
  return currentLocale;
}

export function toggleLocale() {
  return setLocale(currentLocale === 'vi' ? 'en' : 'vi');
}

export function t(key, vars = {}) {
  const table = DICTIONARY[currentLocale] ?? DICTIONARY.vi;
  const template = table[key] ?? DICTIONARY.en[key] ?? DICTIONARY.vi[key] ?? key;
  let out = normalizeNfc(template);
  if (vars && typeof vars === 'object') {
    out = out.replace(/\{(\w+)\}/g, (match, k) => (
      Object.hasOwn(vars, k) ? normalizeNfc(vars[k]) : match
    ));
  }
  return out.normalize('NFC');
}

export function tIn(locale, key, vars = {}) {
  const table = DICTIONARY[locale] ?? DICTIONARY.vi;
  let out = normalizeNfc(table[key] ?? key);
  if (vars && typeof vars === 'object') {
    out = out.replace(/\{(\w+)\}/g, (match, k) => (
      Object.hasOwn(vars, k) ? normalizeNfc(vars[k]) : match
    ));
  }
  return out.normalize('NFC');
}

export function applyI18nToDom(root = typeof document !== 'undefined' ? document : null) {
  if (!root || typeof root.querySelectorAll !== 'function') return;

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = currentLocale;
    document.documentElement.dataset.fmLocale = currentLocale;
  }

  for (const el of root.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = t(key);
    }
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const key = el.getAttribute('data-i18n-title');
    if (key) {
      el.setAttribute('title', t(key));
    }
  }
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) {
      el.setAttribute('aria-label', t(key));
    }
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      el.setAttribute('placeholder', t(key));
    }
  }
}

export default {
  getLocale,
  setLocale,
  toggleLocale,
  t,
  tIn,
  applyI18nToDom,
  normalizeNfc,
};
