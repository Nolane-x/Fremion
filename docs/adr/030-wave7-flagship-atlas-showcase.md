# ADR-030: Wave 7 Flagship Bilingual Documentary Atlas Showcase (`W7-M5`)

- **Status:** Accepted
- **Date:** 2026-12-14
- **Wave:** Wave 7 (Milestone 5 — Finale)
- **Authors:** Fremion Core Team
- **Related:** `ADR-026`, `ADR-027`, `ADR-028`, `ADR-029`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Wave 7 (`W7-M1`–`W7-M4`) hardened cross-platform CI (`ubuntu`/`windows`/`macos`) and offline asset integrity (`ADR-026`), shipped the zero-dependency TopoJSON v1 decoder and offline Natural Earth World (`110m`/`50m`) + high-detail Vietnam Sovereignty Atlas (`ADR-027`), upgraded `GeoMap2D` v2 with 5 editorial projections including a 3D rotating `orthographic` globe, curved graticules, zoomed Hoàng Sa & Trường Sa editorial inset panels, choropleth `featureStyles`, collision-free Pole-of-Inaccessibility labels, cartographic chrome, and seek-invariant `flyTo()`/`rotateGlobe()` (`ADR-028`), and delivered `TextNode` inline rich-text spans, non-rectangular `Node.clipShape` (Canvas2D + `#fm-math-layer` CSS `clip-path`), Browser/Desktop Studio v5 Creator Loop, AI Director v4, and Excalidraw `SimWorld` round-trip (`ADR-029`).

To prove every Wave 7 capability end-to-end in a single production-grade artifact (`W7-M5`), Fremion needs a canonical **45-second (`2,700`-frame @ `1920x1080`, `60fps`) Bilingual Documentary Atlas Showcase** (`scenes/wave7-vietnam-world-atlas/`) backed by a rendered & full-audited `output.mp4`, automated unit/integration + Tier 4 E2E coverage, CI integration, and finalized Wave 7 documentation.

---

## Decision

### 1. Flagship Bilingual Documentary Atlas Showcase (`scenes/wave7-vietnam-world-atlas/`)
- Author `director-brief.json` (valid `DirectorBrief` schema, 4 chapters, 15 Vietnamese narration beats, `45.0s` / `2,700` frames @ `1920x1080`, `60fps`, pacing score `>= 85`), `captions.vtt` (NFC Vietnamese WebVTT with word-level karaoke cues matching `INLINE_VTT` byte-for-byte), and `scene.js` (100% browser-safe pure ESM):
  - **Act 1 (`0s–11s`, frames `0–660`):** 3D rotating `orthographic` Earth globe (`assets/maps/world-countries-50m.topojson`), curved graticules, outer-rim graticule ticks, circular `Node.clipShape` aperture reveal, `rotateGlobe()` turning smoothly toward Vietnam & East Sea (`108°E, 16°N`), inline rich-text `TextNode` (`richText: true`), KaTeX great-circle spherical distance formula rendered in `#fm-math-layer` with circular `clipShape` CSS `clip-path`, and persistent `TimelineRuler` + `SubtitleTrack` + `SourceWatermark` HUD.
  - **Act 2 (`11s–23s`, frames `660–1380`):** `naturalEarth` editorial world map centered on Asia-Pacific (`centerLon: 108`), animated SLERP maritime trade routes (`animateRoute()`), linked `VNM` + **Quần đảo Hoàng Sa** + **Quần đảo Trường Sa** highlighting, `showScaleBar`, `showCompassRose`, and a **60fps Alan Becker stick narrator** (`StickCharacterRig`, `characterFps: 60`, `PoseActionLibrary` + `footLock`) gesturing cleanly toward the East Sea corridors.
  - **Act 3 (`23s–36s`, frames `1380–2160`):** High-detail **`vietnam-sovereignty-hd.topojson`** (`1:10m` S-curve mainland, 8-region choropleth `featureStyles`, collision-free Pole-of-Inaccessibility region labels, rivers, major cities, coastal islands incl. **Phú Quốc** & **Côn Đảo**), dedicated zoomed **`createVietnamSovereigntyInsets()`** editorial inset panels for **Quần đảo Hoàng Sa** (`15` named islands/reefs) and **Quần đảo Trường Sa** (`21` named islands/atolls) with dashed connectors, `showScaleBar`, `showCompassRose`, `showGraticuleLabels`, and deterministic `flyTo()` glides.
  - **Act 4 (`36s–45s`, frames `2160–2700`):** Editorial conclusion combining circular `Node.clipShape` rotating globe accent, inline rich-text Vietnamese summary (`**63 tỉnh/thành** · ==Hoàng Sa== · ==Trường Sa== · ~100% Offline SHA-256~`), `CitationBadge` (`Natural Earth Public Domain · WGS-84`), 60fps narrator closing gesture (`wave_greeting`, `dramatic_reveal_turn`, `present_two_hand` -> `proud_hips` -> `salute_nod`), and smooth broadcast fade-out.
  - **Broadcast Audio:** `AmbientScore` (`documentary-pulse`) + motion-coupled procedural foley (`whoosh`, `tick`, `chime`) + `MockSilentVoiceAdapter` narration (`inMemoryOnly: true`) + `SubtitleTrack` (`y <= 948`, zero overlap) mastered to `-14.0 LUFS` / `<= -1.0 dBTP`.

### 2. Resilient 1080p60 Export & Full 4-Auditor Post-Render Verification
- Export `scenes/wave7-vietnam-world-atlas/output.mp4` via chunked worker-recycling render (`--crf 22 --concurrency 1 --chunks --chunk-frames 180 --recycle-every 8`), enforcing `< 45 MB` file size and zero Chrome CDP or temp-dir leaks.
- Verify with `node bin/fremion.js audit scenes/wave7-vietnam-world-atlas/scene.js --full --mp4 scenes/wave7-vietnam-world-atlas/output.mp4` (all 4 auditors: Visual, Audio, Sim, Asset incl. Vietnam Sovereignty QA across all 4 `GeoMap2D` nodes).

### 3. Automated Integration Test, CI Wiring & Tier 4 E2E
- **`test/w7m5.flagship-atlas.test.js`:** Validates `director-brief.json`, `captions.vtt` NFC parity, seek-invariance (`0 -> 1500 -> 300 -> 2400 -> 300`), `AssetAuditor` (Vietnam Sovereignty QA), `VisualAuditor` across all 4 acts, `-14.0 LUFS / <= -1.0 dBTP` mastering, `output.mp4` `ffprobe` streams (`1920x1080`, `60fps`, `~45s`, H.264 + AAC 48kHz stereo, `< 45 MB`), and constitutional invariants. Wired into `.github/workflows/ci.yml` (`linux-integration` job).
- **`test/e2e/tier4/s16-wave7-atlas.e2e.mjs`:** Boots Studio v5 on `scenes/wave7-vietnam-world-atlas/scene.js`, verifies `GET /api/scenes` includes `wave7-vietnam-world-atlas`, verifies KaTeX `#fm-math-layer`, verifies circular `Node.clipShape` CSS `clip-path`, verifies `POST /api/audit` full 4-auditor pass in Studio UI, executes CLI `fremion audit --full --mp4`, and asserts zero external requests, zero console errors, zero edge bleed, and clean shutdown.

### 4. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Composes Wave 1–7 APIs with zero breaking contract edits and zero new `src/` barrel bloat (`68` browser-safe modules unchanged).
- **G2 (Zero Heavy Dependencies):** Pure JS ESM; zero new npm packages or external runtimes.
- **G3 (Strict Determinism):** Seek-invariance proven across arbitrary jumps (`0 -> 1500 -> 300 -> 2400 -> 300`); zero `Math.random()` / `Date.now()`.
- **G4 (Visual & Sovereignty QA Compliance):** `#060608` Obsidian Editorial palette, `<= 2` accents (`#EAB308`, `#60A5FA`), `>= 60%` negative space, `maxOverlapPx === 0`, WCAG contrast `>= 4.5`, and complete Hoàng Sa & Trường Sa sovereignty rendering verified by `AssetAuditor`.
- **G5 (Audio & Bilingual NFC):** Strict NFC Vietnamese across scene, captions, and brief; `-14.0 LUFS / <= -1.0 dBTP` mastering.
- **G6 (Opaque-Box Verification):** Dedicated `test/w7m5.flagship-atlas.test.js` (CI-wired) + Tier 4 E2E `s16-wave7-atlas.e2e.mjs` + rendered `output.mp4` audited via `fremion audit --full --mp4`.

---

## Consequences

- **Positive:** Fremion Wave 7 concludes with a real, visually verified, 45-second 1080p60 documentary atlas showcasing 3D orthographic globes, Asia-Pacific SLERP corridors, high-detail Vietnam sovereignty cartography with Hoàng Sa & Trường Sa insets, rich-text spans, circular `clipShape` masks, 60fps Alan Becker character direction, Studio v5 Creator Loop, and full 4-auditor QA.
- **Trade-offs / Constraints:** Committing `scenes/wave7-vietnam-world-atlas/output.mp4` adds a bounded (`< 45 MB`, `~13.5 MB` at `--crf 22`) reference artifact to the repo; `test/w7m5.flagship-atlas.test.js` audits the committed MP4 + scene directly instead of re-rendering 2,700 frames inside CI so `linux-integration` remains fast (`< 45s`).

---

## Verification

- `node --check` on all new/modified `.js`/`.mjs` files.
- `node --test test/w7m5.flagship-atlas.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js`.
- `node ./test/e2e/run-e2e.mjs --tier 4 --filter s16`.
- `node bin/fremion.js audit scenes/wave7-vietnam-world-atlas/scene.js --full --mp4 scenes/wave7-vietnam-world-atlas/output.mp4`.
