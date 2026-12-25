# ADR-059: Wave 12 System 2 (Asset & Media Manager) + System 9 (Reusable Components & Templates) + System 10 (Design System & Style Manager + Headless Render Parity) (`W12-M5`)

- **Status:** Accepted
- **Date:** 2026-12-25
- **Wave / Milestone:** Wave 12 — Milestone 5 (`W12-M5`)
- **Supersedes / Extends:** `ADR-055` (`W12-M1`), `ADR-058` (`W12-M4`)
- **Target Files:**
  - `src/studio/content-sidecar.js` (exported `isBannedFontFamily` / `assertSafeFontFamily`, optional `meta.componentRef` validation on `addedNodes`)
  - `src/studio/w12/sidecars/design-tokens-eval.js` (100% browser-safe evaluator)
  - `src/studio/w12/{asset-index-store,component-store,design-system-store,library-routes}.js`
  - `src/studio/ui/w12/{asset-browser-v2,component-library-panel,design-system-panel}.js`
  - `src/studio/ui/{w12.css,i18n.js,studio.js}`
  - `src/studio/server.js`, `src/render/headless-renderer.js`
  - `test/{w12m5.libraries-design-system,w12m5.libraries-ui}.test.js`
  - `.github/workflows/ci.yml`, `docs/adr/{059-wave12-assets-components-design-system,README}.md`

---

## 1. Context & Architectural Decisions

1. **System 2 — Asset & Media Manager (`assets.index.json`, schema `'fremion.assets-index/v1'`):**
   - Unifies verified shared offline assets (`assets/manifest.json`) with project-local media (`projects/<slug>/media/*` or active scene folder media).
   - Pure-JS zero-dep binary/text metadata parsers (PNG IHDR, JPEG SOF, SVG viewBox/dims + `sanitizeSvgXml`, WAV RIFF fmt/data, SHA-256).
   - SHA-256 deduplication on import unless `forceCopy: true`, magic-byte validation, `MAX_IMPORT_BYTES = 10 MB`.
   - Project-wide usage tracker, health audit (`missing`, `duplicate`, `unused`, `invalid-path`), safe JSON/quote-preserving relink/rename/move protecting `.fremion/**` and `fremion.project.json`, safe delete blocking shared assets and in-use files without `force: true`.
   - Legacy `#left-panel-assets` DOM IDs (`#left-assets-list`, `#assets-search-input`, `#assets-subtabs`, `#assets-tab-foley`, `#assets-tab-poses`, `#assets-tab-media`, `#assets-browser-list`) remain 100% intact for `test/w10m4.project-hub-export.test.js`.

2. **System 9 — Reusable Components & Templates (`components.json`, schema `'fremion.components/v1'`):**
   - 8 built-in Obsidian Editorial presets (`editorial_title`, `lower_third`, `math_callout`, `infographic_stat`, `comparison_table`, `chapter_intro`, `video_outro`, `proof_frame`) aligned natively with `content-sidecar.js` `addedNodes` schema (`kind`, `enterAt`).
   - Supports `'builtin'` (read-only), `'project'` (`components.json`), and `'personal'` (`.fremion-library/components.json` inside workspace containment).
   - Master ↔ Instance tracking via optional strictly validated `meta.componentRef = { componentId, version, variantId, localOverrides }`.
   - Master update propagation strictly preserves every instance's `localOverrides`.
   - Detach removes `meta.componentRef` cleanly without deleting the node.

3. **System 10 — Design System & Style Manager (`design-system.json`, schema `'fremion.design-system/v1'`):**
   - Browser-safe `src/studio/w12/sidecars/design-tokens-eval.js` (zero `node:*` imports) shared identically by Studio and Headless Chrome/FFmpeg.
   - Delegates banned-font validation (`Georgia` → HTTP 400) to allowlisted `src/studio/content-sidecar.js` (`assertSafeFontFamily` / `isBannedFontFamily`), avoiding any unauthorized literal reference outside `GEORGIA_VALIDATOR_ALLOWLIST`.
   - Palette restraint checks (`<= 2` chromatic accent hues, WCAG 2.1 contrast badges), cycle-safe style `extends` inheritance, token dereferencing (`$accentPrimary` → `#EAB308`), and `applyDesignSystemSidecar(stage, doc)` updating both runtime props and `_initialState` while preserving `localOverrides` and skipping `__fm_content_deleted`.
   - Wired into `src/render/headless-renderer.js` (`resolveSceneSidecars`, `applySidecarsToScene`, `initializeHarnessInPage`, `computeSceneCacheKey` with `designSystemSidecarSha256`, single-session & chunked `renderSceneVideo`).

4. **HTTP Route Auth Matrix (`src/studio/w12/library-routes.js`):**
   - `GET /api/assets/v2*`, `GET /api/components*`, `POST /api/components/:id/dependencies`, `GET /api/design-system*`: `verifyCollabRead`
   - Non-destructive `POST`/`PATCH`/`PUT` mutations (`/api/assets/v2/import`, `PATCH /api/assets/v2/:id`, `/folders`, `/collections`, `/replace`, `/rename`, `/move`, `POST/PATCH /api/components*`, `/variants`, `/insert`, `/propagate`, `/detach`, `PUT/PATCH /api/design-system`, `/themes`, `/activate`, `/duplicate`, `/export`, `/bind`, `/unbind`): `verifyCreatorMutation`
   - Destructive deletes/relinks/resets (`POST|DELETE /api/assets/v2/delete`, `POST /api/assets/v2/relink`, `DELETE /api/components/:id`, `DELETE /api/design-system`, `DELETE /api/design-system/themes/:id`): `verifyHumanMutation` (human-only CSRF/Origin/Host/desktop)
   - SSE broadcasts: `assets-updated`, `components-updated`, `design-system-updated`.

5. **Security & Constitutional Invariants:**
   - All stores reuse `canonicalizePath()`, check raw path segments (`..`, NUL, NTFS ADS, Windows reserved names, case-insensitive `.fremion` / `fremion.project.json`) before `path.resolve()`, reject symlinks and hardlinks (`nlink > 1`) before canonicalizing targets, use `parseSafeJson()`, strict `If-Match` `/^\d+$/`, atomic Windows rename retries serialized on `sharedStoreQueues`.
   - Zero `Math.random()`, zero `Date.now()`, zero new runtime dependencies, `src/index.js` / `package.json` / `package-lock.json` untouched (`1.11.0`).
   - Zero `data-template-id` in any W12 UI; `.fm-toolbar` untouched (`<= 56px`, `boardLabel === 'Board'`).
