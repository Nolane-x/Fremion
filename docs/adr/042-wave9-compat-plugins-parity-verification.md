# ADR-042: Wave 9 Milestone 6 — Extensible Plugin Registry, Manim CE Compat Layer, Runnable Tutorials, Pure-JS Visual Regression Harness & 120-Row Parity Verification

- **Status:** Accepted
- **Date:** 2026-12-21
- **Wave / Milestone:** Wave 9 — Milestone 6 (`W9-M6`, Final Wave 9 Completion)
- **Supersedes / Extends:** `ADR-037` (`W9-M1`), `ADR-038` (`W9-M2`), `ADR-039` (`W9-M3`), `ADR-040` (`W9-M4`), `ADR-041` (`W9-M5`)

---

## 1. Context & Problem Statement

Milestones `W9-M1` through `W9-M5` delivered the full technical core of Manim CE v0.22.1 parity inside Fremion: general Mobject tree operations, deep copy isolation, unified `zIndex`, gradients, `Animation` hierarchy + `node.animate` + `Scene` lifecycle + section rendering, `MovingCamera`/`MultiCamera` + `Camera3D` parity, pure-Canvas2D indexed `Mesh3D` + pure-JS `SvgMobject`, and analytical probability distributions + statistical plots + reactive Euclidean geometry + KaTeX `MathTable`.

To close Wave 9 authoritatively with **zero `"Chưa xác minh"` / `"Unverified"` gaps**, four final P2 & verification deliverables were needed:
1. A clean, browser-safe, transactional **Plugin Architecture** (`PluginRegistry`) for user/third-party primitives, animations, easings, cameras, and lifecycle hooks.
2. A zero-hollow-shell **Manim CE Ergonomics & Constants Layer** (`manim-compat.js`) providing familiar direction/math constants, subclass-preserving Mobjects (`VMobject`, `VGroup`, `Circle`, `Square`, `Rectangle`, `RoundedRectangle`, `Dot`, `Line`, `Arrow`, `DoubleArrow`, `Tex`, `MathTex`, `Text`, `MarkupText`, `BulletedList`, `Title`, `Paragraph`), and the `rateFuncs` namespace (camelCase + snake_case).
3. **Six runnable, QA-audited tutorial scenes** (`scenes/examples/manim/01..06*.js`) plus a **pure-JS zero-dependency Visual Regression Harness** (`test/lib/visual-regression.mjs`) with full 5-filter PNG encode/decode, windowed `8×8` SSIM, MAE, PSNR, diff PNG output, and bit-identical frame determinism assertions.
4. **Authoritative parity & migration documentation** (`docs/MANIM_PARITY_MATRIX.md` mapping all 120 rows + 14 P0/P1/P2 gates with zero unverified rows, `docs/MANIM_MIGRATION_GUIDE.md`) and a **Tier 4 opaque-box E2E test** (`test/e2e/tier4/s18-wave9-manim-parity.e2e.mjs`).

---

## 2. Architecture Decisions

### 2.1 Extensible `PluginRegistry` (`src/core/plugin-registry.js`)
- Strict schema validation: non-empty NFC plugin `name`, strict semver `version`, duplicate guard unless `{ overwrite: true }`, callable validation on every primitive/animation/easing/camera/hook.
- **Transactional rollback:** `register(plugin)` snapshots registry state before applying entries and invoking `setup(scopedRegistry)`. If validation fails or `setup()` throws, the registry is restored byte-for-byte to its pre-call state with zero orphaned primitives/hooks.
- **Clean unregistration:** `unregister(pluginName)` removes all primitives, animations, easings, cameras, and hooks owned by that plugin.
- **Deterministic hooks & scoped isolation:** `runHooks(eventName, payload)` executes in exact registration order; `createChild()` returns an isolated child registry with read-through parent lookup for scenes and tests; `defaultPluginRegistry` provides the module-level singleton.

### 2.2 Manim CE Ergonomics Layer (`src/primitives/manim-compat.js`)
- Exports frozen constants `MANIM_UNIT_PX = 100`, `ORIGIN`, `UP`, `DOWN`, `LEFT`, `RIGHT`, `UL`, `UR`, `DL`, `DR`, `IN`, `OUT`, `PI`, `TAU`, `DEGREES`, and validated `scaleVec(v, s = 1)`.
- Every Mobject class is a real subclass of `VectorPath`, `Group`, `MathExpr`, or `TextNode` with Obsidian Editorial defaults, strict `.normalize('NFC')`, zero `Georgia`, and subclass-preserving `copy()` (e.g., `circle.copy() instanceof Circle`).
- `MathTex` / `Tex` accept string OR array of parts (`new MathTex(['a^2', '+', 'b^2', '=', 'c^2'])`) and automatically emit deterministic FNV-1a scoped `\htmlId{fm_tok_<nodeId>_p_<hash>}{...}` tokens so `TransformMatchingTex` matches reordered terms seamlessly while keeping zero duplicate DOM `id`s in `#fm-math-layer`.
- `MarkupText` parses `<b>`, `<i>`, `<u>`, `<span color="...">` into pure Canvas2D `TextNode` spans with `<script>`/`<style>` stripping and zero DOM `innerHTML` injection.
- `BulletedList` aligns bulleted `TextNode`/`MathExpr` items with `.getItem(i)` and `.fadeAllBut(index, opacity = 0.25)`.
- `rateFuncs` exposes a frozen map of all Manim CE rate functions in both camelCase and snake_case (`rushInto`/`rush_into`, `slowInto`/`slow_into`, `exponentialDecay`/`exponential_decay`, `squishRateFunc`/`squish_rate_func`, etc.).
- New container/math types (`VGroup`, `MarkupText`, `BulletedList`, `Title`, `Paragraph`, `Tex`, `MathTex`, `Text`) are registered in `src/qa/visual-auditor.js`.

### 2.3 Pure-JS Visual Regression Harness (`test/lib/visual-regression.mjs`)
- Zero third-party npm packages — uses only Node built-ins (`node:zlib`, `node:fs/promises`, `node:path`).
- Implements complete 8-bit RGB & RGBA PNG decoding and encoding across all 5 PNG scanline filters (`None`, `Sub`, `Up`, `Average`, `Paeth`), IEEE 802.3 CRC32, windowed `8×8` Rec.709 luminance SSIM, MAE, PSNR, visual diff PNG output, golden comparison (`assertVisualMatch`), and bit-identical dual-render determinism (`assertBitIdenticalFrames`).

### 2.4 Runnable Tutorials & CI Hygiene
- All 6 tutorials reside under `scenes/examples/manim/01..06*.js` (preserving `ci.yml`'s literal `['src', 'bin', 'scenes', 'scripts', 'test']` syntax-check roots).
- `src/index.js` expands from `86` to **`88` browser-safe ESM modules** (`visited.size >= 89`) with zero collisions and zero static `node:*` imports.
- Pure-Node suite `test/w9m6.compat-plugin-parity.test.js` is wired into `.github/workflows/ci.yml` `unit-matrix`, Chrome/FFmpeg suite `test/w9m6.visual-regression.integration.test.js` is wired into `linux-integration` (zero overlap), and opaque-box Tier 4 E2E `test/e2e/tier4/s18-wave9-manim-parity.e2e.mjs` is auto-discovered by `test/e2e/run-e2e.mjs`.

---

## 3. R5 Anti-Bloat Gate Verification

| Gate | Compliance |
|---|---|
| **G1. Core Contract Purity** | Preserves integer-frame `Timeline`, `Stage`, `Composition`, `AudioEventGraph`, and `VisualAuditor` contracts cleanly. |
| **G2. Zero Heavy Dependencies** | Pure JS ESM + Node built-in `zlib`; zero npm bloat, zero Python/TeXLive/WebGL/Electron. |
| **G3. Seek-Invariance & Determinism** | Dual-render Headless Chrome PNGs verified bit-identical (`diffPixels === 0`, `ssim === 1.0`, `mae === 0.0`). |
| **G4. Visual QA Compliance** | All 6 tutorials under `scenes/examples/manim/` pass `fremion audit` with `0` errors. |
| **G5. Audio & Bilingual Support** | All tutorials use `.normalize('NFC')` Vietnamese titles/labels, bundled offline fonts/KaTeX, and deterministic Foley cues. |
| **G6. Non-Goal Justification** | Directly closes the Manim CE v0.22.1 parity roadmap (`P0`/`P1`/`P2`) and 4-layer verification discipline. |

---

## 4. Verification Criteria

- `node --check` passes on all new and modified `.js`/`.mjs` files (including all 6 tutorials & `s18-wave9-manim-parity.e2e.mjs`).
- `test/index.barrel.test.js` passes (`88` modules, `visited.size >= 89`, zero symbol collisions).
- `test/w7m1.ci-hygiene.test.js` passes (zero overlap between `unit-matrix` & `linux-integration`, zero personal path leaks, zero `Georgia`).
- `test/w9m6.compat-plugin-parity.test.js` passes (PluginRegistry, Manim compat layer, visual-regression 5-filter PNG/SSIM harness, programmatic 120-row parity matrix symbol check, dry-run checks on all 6 tutorials).
- `test/w9m6.visual-regression.integration.test.js` passes (all 6 tutorials pass `runVisualAudit` with `0` errors; independent Chrome CDP renders verified bit-identical via `assertBitIdenticalFrames`; animation frames verified visually distinct).
- Tier 4 E2E `test/e2e/tier4/s18-wave9-manim-parity.e2e.mjs` passes via `node test/e2e/run-e2e.mjs --tier 4 --filter S18`.
