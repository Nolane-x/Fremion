# ADR-048: Wave 10 Milestone 6 — Full Visual Design Audit, Tier 4 E2E `S19`, Documentation Sync & `v1.10.0` Release Readiness (`W10-M6`)

- **Status:** Accepted
- **Date:** 2026-12-22
- **Wave / Milestone:** Wave 10 — Milestone 6 (`W10-M6`, Final Wave 10 Completion)
- **Supersedes / Extends:** `ADR-043` (`W10-M1`), `ADR-044` (`W10-M2`), `ADR-045` (`W10-M3`), `ADR-046` (`W10-M4`), `ADR-047` (`W10-M5`)
- **Target Files:** `test/e2e/tier4/s19-wave10-studio-coop.e2e.mjs`, `src/studio/ui/studio.css`, `package.json`, `package-lock.json`, `desktop/FremionStudioLauncher.cs`, `bin/fremion-mcp.js`, `docs/adr/048-wave10-studio-release-e2e.md`, `docs/adr/README.md`, `docs/ROADMAP.md`, `README.md`

---

## 1. Context & Problem Statement

Milestones `W10-M1` through `W10-M5` shipped the complete Wave 10 Studio & Co-Creation stack:
1. **`CollabStore` + Pure-Node MCP Server (`W10-M1`, `ADR-043`):** Atomic `<scene>.collab.json`, session auto-discovery (`FREMION_SESSION_REGISTRY` / `~/.fremion/studio-sessions.json`), REST/SSE collab endpoints, and `bin/fremion-mcp.js` (`fremion mcp`, 18 tools & 5 resources).
2. **Studio UI v7 Workspace (`W10-M2`, `ADR-044`):** 5-zone Obsidian Editorial NLE workspace, bilingual `VI` (`NFC`) / `EN` (`i18n.js`), and `Ctrl+K` Command Palette (`command-palette.js`).
3. **Interactive Human + AI Co-Creation UI (`W10-M3`, `ADR-045`):** Live AI presence strip, Canvas & Timeline Review Pins (`P`), Before → After proposal diff table with non-destructive live Stage Preview / Approve / Reject / Undo, shared thread, and Copy MCP Config fallback (`collab-panel.js`).
4. **Project Hub, Outliner, Asset Browser & Export Center (`W10-M4`, `ADR-046`):** Searchable scene hub, `#new-scene-modal` (5 templates), hierarchical Scene Outliner, searchable Foley/Pose/Media Asset Browser with WebAudio audition, and Unified Export Center `#export-center-modal` (`project-hub.js`).
5. **Cross-Platform Desktop Installer, Web PWA & Release Packager (`W10-M5`, `ADR-047`):** Zero-dependency `src/studio/installer.js` (`win32`, `darwin`, `linux`), offline PWA `manifest.webmanifest` + deterministic icons (`icon.svg`, `app-icon-192.png`, `app-icon-512.png`), pure-Node reproducible ustar release packager `scripts/package-studio-release.mjs`, and bilingual manual `docs/STUDIO_GUIDE.md`.

To close Wave 10 for release (`v1.10.0`), Fremion required:
- An opaque-box **Tier 4 E2E scenario `S19`** driving BOTH official Wave 10 end-to-end workflows (cross-platform installer CLI lifecycle AND live `fremion-mcp.js` stdio ↔ Studio HTTP/SSE ↔ Headless Chrome UI co-creation + PWA + Project Hub + Export Center) inside isolated temp sandboxes.
- A full rendered **visual design audit** across `1440×900`, `1280×720`, and `800×600` (Vietnamese `VI` and English `EN`), fixing any subtle clipping, wrapping, or badge truncation defects.
- Synchronized release documentation across `README.md`, `docs/ROADMAP.md`, and `docs/adr/README.md` without breaking any `test/w7m1.ci-hygiene.test.js` historical checks or leaking personal paths.

---

## 2. Decisions & Changes

### 2.1 Tier 4 Opaque-Box E2E `S19` (`test/e2e/tier4/s19-wave10-studio-coop.e2e.mjs`)
- Automatically discovered by `test/e2e/run-e2e.mjs` (zero harness modifications required).
- **Flow A — Cross-Platform Installer Lifecycle:** Installs into an isolated temp `--prefix` using real CLI `node bin/fremion.js studio install --prefix <tmp> --platform <process.platform> --json` (building a temporary `< 200 KB` `fremion-studio.exe` via `buildStudioExe()` on `win32` without relying on untracked `dist/`), asserts real MS-SHLLINK `.lnk` headers (`0x4c`) on Windows, verifies `studio status --json` (`installed: true, healthy: true, hashOk: true, issues: []`), runs `studio uninstall --json`, and verifies `status --json` reports `installed: false`.
- **Flow B — Live Human + AI Co-Creation Loop:** Copies `scenes/examples/manim/02-math-tex-and-matching.js` into a temp directory, boots a real `startStudioServer()` on `port: 0` with an isolated `sessionRegistryPath`, verifies PWA endpoints (`/manifest.webmanifest`, `/icon.svg`, `/app-icon-192.png`, `/app-icon-512.png` with `nosniff`, `no-store`, exact MIME types, and PNG IHDR dimensions), spawns real `node bin/fremion-mcp.js` over stdio JSON-RPC 2.0 (auto-discovering Studio via `FREMION_SESSION_REGISTRY` with zero hardcoded URL/token), executes `initialize`, `studio_status`, `studio_set_presence`, `studio_add_annotation` (Vietnamese NFC review pin), and `studio_propose_patch` (shifting `tut02_eq1`).
- Verifies live Headless Chrome CDP (`1440×900`) updates via SSE without manual reload (`1 AI` pill, `#collab-badge === '2'` for 1 open pin + 1 pending proposal, canvas pin `#1`, Vietnamese NFC pin text, pending Before → After diff), then drives real human clicks: `Preview` (asserts `#collab-preview-banner` visible, `#fm-math-layer` node visibly shifts left, `scene.layout.json` NOT written), `Approve` (asserts disk persistence & `scene.collab.json` status `'approved'`), and `#undo-btn` (asserts disk rollback & `#fm-math-layer` node reverts to original X within `3px`).
- Also exercises `ProjectHub` `#new-scene-modal` template creation (cleaning up the temp scene file inside `finally`) and `#export-center-modal` open/Escape close, finishing with `page.assertClean({ allowWarnings: false })` and verified session registry teardown.

### 2.2 Visual Design Audit & Responsive CSS Polish (`src/studio/ui/studio.css`)
- Audited rendered PNG captures across `1440×900` (`VI`, AI Co-Op Proposals & Export Center modal), `1280×720` (`EN`, Outliner & Inspector), and `800×600` (`VI`, compact responsive AI Co-Op) with zero horizontal overflow on all viewports (`scrollWidth === clientWidth`).
- Applied targeted CSS refinements (zero unsafe sinks, zero external URLs, zero `Georgia`, strictly NFC):
  1. Prevented awkward 2-line wrapping on `.fm-presence-chip-status` and `.fm-presence-chip-frame` inside narrow right docks (`white-space: nowrap; flex-shrink: 0;`).
  2. Added `display: inline-block; line-height: 1.3; vertical-align: middle;` alongside `max-width: 84px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` on `.fm-outliner-badges .fm-hub-badge` (overriding `.fm-hub-badge`'s `display: inline-flex`, which prevented `text-overflow: ellipsis` from rendering `...`) so long class labels (`TransformMatchingMath`, `CircumscribeRing`) truncate cleanly with ellipses in the 248px Scene Outliner drawer.
  3. Tightened `@media (max-width: 960px)` compact layout (`.fm-canvas-pin` `16×16px` / `9px`, `.fm-stage-viewport` padding `4px 8px`, compact `.fm-stage-transport`/`.fm-collab-*` spacing, `.fm-ds-row` `15px` / `.fm-ds-block` `13px` / `line-height: 11px`, `.fm-wf-pin`/`.fm-wf-marker` `16px` / `line-height: 14px` to prevent vertical glyph clipping, and `.fm-right-dock` `max-height: min(210px, 34vh)` preserved), keeping `.fm-collab-subpanels` at `90px`, `timelineH = 123px` (`>= 92px`), and `800×600` stage preview at `197×110px` (above `w10m2`'s `stageW > 180 && stageH > 100` gate) with zero vertical slicing and `overflowX: false`.

### 2.3 Release Readiness, Version Parity & Documentation Sync
- Aligned release version `1.10.0` across `package.json`, `package-lock.json` (root & `packages[""]`), `desktop/FremionStudioLauncher.cs`, and `bin/fremion-mcp.js`; added `"mcp": "node ./bin/fremion-mcp.js"` to `package.json` so all 7/7 CLI subcommands map to `npm run`.
- Synchronized `README.md`, `docs/ROADMAP.md`, and `docs/adr/README.md` with Wave 10 completion (`W10-M1`–`W10-M6`, `ADR-043`–`ADR-048`), linking `docs/STUDIO_GUIDE.md` while preserving all historical Wave 1–9 content and `test/w7m1.ci-hygiene.test.js` checks (`66`, `249`, `--recycle-every`, `--cdp-timeout`, `--desktop`, `fremion-studio.exe`).
- `src/index.js` remains untouched (`88` browser-safe ESM modules / `710` exports); `dist/` remains 100% untracked in git.

---

## 3. R5 Anti-Bloat & Constitutional Verification

- **G1–G6 & Non-Negotiables:** Pure JS ESM (`Node >= 22`), zero external runtime deps, zero Electron/React/Webpack, zero `Math.random()`/`Date.now()`/`Georgia`/unsafe DOM sinks in `src/studio/ui/*`, strict `.normalize('NFC')`, zero personal paths.
- **Verification:**
  - `node --check` on `bin/fremion-mcp.js` and `test/e2e/tier4/s19-wave10-studio-coop.e2e.mjs`
  - `node test/e2e/run-e2e.mjs --tier 4 --filter S19` (PASS ×2 back-to-back)
  - Regression E2E: `S14` (`s14-desktop-studio`) & `S18` (`Wave 9 Manim CE Parity`)
  - Unit & Studio suites: `w7m1.ci-hygiene`, `index.barrel`, `w10m1`–`w10m5`, `studio.server-ui`, `studio.v2`, `studio.v3`, `w7m4`, `w8m5`
