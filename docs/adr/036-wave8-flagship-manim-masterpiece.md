# ADR-036: Wave 8 Flagship 3Blue1Brown-Caliber Manim Masterpiece (`W8-M6`)

- **Status:** Accepted
- **Date:** 2026-12-16
- **Wave:** Wave 8 (Milestone 6 — Finale)
- **Authors:** Fremion Core Team
- **Related:** `ADR-031`, `ADR-032`, `ADR-033`, `ADR-034`, `ADR-035`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Wave 8 (`W8-M1`–`W8-M5`) expanded Fremion's browser-safe pure JS ESM core to **80 modules** covering Manim-caliber mathematical visualization:
- **`W8-M1` (`ADR-031`):** `ValueTracker`, `AlwaysRedraw`, global-priority updaters, 10 Manim rate functions, Manim animation library, `MathExpr` v2 (`substringsToIsolate`, `setColorByTex`, `revealMode: 'write'`), and `TransformMatchingMath` v2 (`indicatePart`, `circumscribePart`).
- **`W8-M2` (`ADR-032`):** `LinearTransformGrid` v2 (exact 2x2 polar decomposition, sequential matrices, eigenvectors/eigenlines, determinant area/label), `ComplexPlane` (pole-safe conformal maps `w = z^2`, `w = 1/z`, `animateComplexMap`), `MatrixNode` (dot-product sweeps & Gauss–Jordan RREF `computeRrefSteps` / `animateRowOperation`), `PolarPlane.plotPolarArea`, and `Axes.plotContours`.
- **`W8-M3` (`ADR-033`):** Pure Canvas2D 3D mathematical engine (`Camera3D`, `Viewport3D`, `ThreeDAxes`, `Vector3D`, `Plane3D`, `TangentPlane3D`, `LinearTransform3D`, `ParametricSurface3D`, `ParametricCurve3D` RK4 `lorenzAttractor`, `Polyhedron3D` `truncatedIcosahedron` Euler $V - E + F = 2$, `moveCamera`, and `pinNodeTo3D`).
- **`W8-M4` (`ADR-034`):** `NumberLine`/`UnitInterval`, `GeometryKit` (`computeCircumcircle`, `RightAngle`, `Angle`, `BraceBetweenPoints`, snapped planar-arrangement 2D booleans `booleanDifference`/`booleanIntersection`/`Cutout`), `MathGraph`/`DiGraph` (`runDijkstra` + live `bindAdjacencyMatrix`), `CalculusKit` (`FourierEpicycles`, `TaylorApproximation`, `SecantSlopeGroup`), and 3Blue1Brown `SampleSpace`.
- **`W8-M5` (`ADR-035`):** Full Wave 8 `ExcalidrawCodec` round-trip, AI Director v5 STEM Manim presets/archetypes, and Browser Studio v6 (`#fm-tracker-panel`, `AlwaysRedraw` `REACTIVE` badge, `Viewport3D` `#fm-orbit-gizmo`).

To prove every Wave 8 milestone end-to-end in a single production artifact (`W8-M6`), Fremion delivers a **55-second (`3,300`-frame @ `1920x1080`, `60fps`) 5-Act Flagship 3Blue1Brown-Caliber Manim Masterpiece** (`scenes/wave8-manim-masterpiece/`) with rendered & audited `output.mp4`, CI-wired integration tests, Tier 4 E2E `S17`, and finalized Wave 8 documentation.

---

## Decision

### 1. Flagship 5-Act Manim Masterpiece (`scenes/wave8-manim-masterpiece/`)
- Author `director-brief.json` (valid `DirectorBrief`, 5 chapters, 20 Vietnamese narration beats, `55.0s` / `3,300` frames @ `1920x1080`, `60fps`, retention pacing score `100/100`), `captions.vtt` (strict NFC Vietnamese WebVTT `00:00:00.500` → `00:00:54.500` matching `INLINE_VTT` byte-for-byte), and `scene.js` (100% browser-safe pure ESM):
  - **Persistent HUD & Trackers:** `TimelineRuler` (5 chapter markers across 55s, `y <= 948`), `SubtitleTrack` cleanly anchored above `TimelineRuler` (`y <= 930`), `SourceWatermark`, and two registered `ValueTracker`s (`det_t`, `theta_z`) exposed in Studio v6 `#fm-tracker-panel`.
  - **Act 1 (`0.0s–11.0s`, frames `0..660`) — Đại Số Tuyến Tính & Ma Trận:** `LinearTransformGrid` v2 (`interpolation: 'polar'`, sequential matrices, eigenvectors/eigenlines, determinant parallelogram/label) driven live by `det_t`; `TransformMatchingMath` v2 (`T(\vec{v}) = A\vec{v} \to \det(A) = ad - bc`); `MathExpr` v2 (`substringsToIsolate`, `revealMode: 'write'`, `indicatePart`, `circumscribePart`); `MatrixNode` `animateMatrixDotProduct` and `computeRrefSteps` / `animateRowOperation` with synchronized foley.
  - **Act 2 (`11.0s–22.0s`, frames `660..1320`) — Giải Tích Phức & Phép Biến Đổi Bảo Giác:** `ComplexPlane` with `animateComplexMap` (`square` & pole-safe `reciprocal`), golden unit circle, `AlwaysRedraw` phasor and live KaTeX coordinate readout driven by `theta_z`, beside Euler's Identity (`e^{i\pi} + 1 = 0`) with `substringsToIsolate` & `circumscribePart`.
  - **Act 3 (`22.0s–34.0s`, frames `1320..2040`) — Vũ Trụ Hình Học 3D Thuần Canvas2D:** Dual `Viewport3D` (`a3_vp_saddle`: `ThreeDAxes` + `'saddle'` `ParametricSurface3D` + gliding `TangentPlane3D` + subdivided normal + `pinNodeTo3D` KaTeX $\hat{n}(x_0, y_0)$ + `moveCamera` orbit; `a3_vp_lorenz`: RK4 `lorenzAttractor` `ParametricCurve3D` + orbiting/exploding `truncatedIcosahedron` `Polyhedron3D` + KaTeX $V - E + F = 60 - 90 + 32 = 2$).
  - **Act 4 (`34.0s–45.0s`, frames `2040..2700`) — Fourier, Taylor, Đồ Thị Dijkstra & Bayes:**
    - Sub-act 4A (`34.0s–39.5s`): `FourierEpicycles` tracing a golden 5-point star + `Axes` with $\sin(x)$, `TaylorApproximation` (`order: 1 -> 5`), and `SecantSlopeGroup` (`dx: 1.4 -> 0.04`).
    - Sub-act 4B (`39.5s–45.0s`): `DiGraph` running `runDijkstra` (`animateTraversal`) live-synced via `bindAdjacencyMatrix` to `MatrixNode`, beside 3Blue1Brown `SampleSpace` Bayes (`animateWeights`) + `UnitInterval` ($P(H|E) = 0.68$).
  - **Act 5 (`45.0s–55.0s`, frames `2700..3300`) — Hình Học Euclid, Boolean 2D & Khúc Vĩ Thanh:**
    - Sub-act 5A (`45.0s–50.5s`): 3-4-5 right triangle with `computeCircumcircle`, `RightAngle`, `Angle`, `BraceBetweenPoints` beside `booleanDifference`, `booleanIntersection`, and `Cutout(2 holes)`.
    - Sub-act 5B (`50.5s–55.0s`): Obsidian editorial finale card (`Fremion · 80 Browser-Safe Modules · Pure JS ESM · 1080p60`) + graceful broadcast fade-out.
  - **Strict Zero-Overlap Handoffs:** Every previous act/sub-act fades to `opacity: 0` and sets `visible: false` BEFORE the next act becomes `visible: true`, yielding **0 errors across ALL 3,300 frames (`step = 1`)**.
  - **Broadcast Audio Mix:** `AmbientScore` (`minimal-clarity`, smooth fade-in/fade-out, `volume: 0.72`, `duckTo: 0.65`) + spaced spatial foley cues (`whoosh`, `tick`, `click`, `chime`, `pop`, `volume <= 0.28`) + `MockSilentVoiceAdapter` narration (`inMemoryOnly: true`), mastered cleanly to `-14.0 ± 0.5 LUFS` / `<= -1.0 dBTP` with **0 `AudioAuditor` errors and 0 warnings**.

### 2. Resilient 1080p60 Export & Full 4-Auditor Post-Render Verification
- Export `scenes/wave8-manim-masterpiece/output.mp4` via resilient chunked worker-recycling render (`--crf 22 --concurrency 1 --chunks --chunk-frames 180 --recycle-every 8`), enforcing `< 45 MB` size and zero Chrome/temp leaks.
- Verify with `node bin/fremion.js audit scenes/wave8-manim-masterpiece/scene.js --full --mp4 scenes/wave8-manim-masterpiece/output.mp4` (0 errors, 0 Audio warnings, zero edge bleed).

### 3. Engine Hardening, QA Parity & Automated Verification
- **`src/primitives/transform-matching-math.js` & `src/primitives/math-expr.js`:** Preserve `MathExpr` `substringsToIsolate`, `partColors`, `partStyles`, and per-expression colors across `TransformMatchingMath` and `MathDerivation` (when `opts.color` is omitted); key `_getMatchPlan()` cache on prepared LaTeX (`_preparedLatex`) + serialized `macros` after calling `_ensurePrepared()`; prevent positional `iso_*` cross-matching without `keyMap`; suspend `partStyles` transform/opacity overrides via `_suspendPartStyleTransforms` during unstyled measurement and compose `{ scale, opacity, offsetX, offsetY }` smoothly with `lerp` across `0 < p < 1`.
- **`src/qa/visual-auditor.js`:** Extend `collectNodeChromaticColors()`, Pass 1 `domMathColors` serialization, and Pass 2 worst-case contrast evaluation to inspect active `_sourceExpr`/`_targetExpr` sub-expression colors (`color`, `partColors`, `partStyles`) on `TransformMatchingMath` and `MathDerivation` according to active `progress`.
- **`src/bridge/excalidraw-codec.js`:** Preserve optional `sourceSubstringsToIsolate`/`targetSubstringsToIsolate`, distinct `sourceColor`/`targetColor`, `sourcePartColors`/`targetPartColors`, and `sourcePartStyles`/`targetPartStyles` across `TransformMatchingMath` round-trips (`sceneToExcalidraw` → `excalidrawToSceneSpec` → `generateSceneModule`).
- **`test/w8m6.flagship-manim.test.js`:** Validates constitutional invariants, `director-brief.json` + pacing `>= 85`, `captions.vtt` NFC parity, core Wave 8 primitives, chaos seek-invariance (`0 -> 1800 -> 450 -> 2850 -> 450`, including Act 3 tangent plane `u0`/`v0`, Lorenz opacity, and C60 visibility/opacity/rotation/explode), dense geometry + transition boundaries (`0` errors, `maxOverlapAreaPx === 0`), `AssetAuditor`, `OfflineMixer` + `AudioAuditor` (`0` errors, `0` warnings), real Headless Chrome 2-pass `runVisualAudit` across all 5 acts, and `output.mp4` `ffprobe` streams (`1920x1080`, `60fps`, `~55s`, H.264 + AAC 48kHz stereo, `< 45 MB`). Wired into `.github/workflows/ci.yml` (`linux-integration`).
- **`test/primitives.transform-matching-math.test.js`, `test/bridge.excalidraw-codec.test.js`, `test/qa.visual-auditor.test.js`, & `test/w5m4.integration.test.js`:** Permanent regression suites covering `TransformMatchingMath`/`MathDerivation` color/style/cache/bounds parity, `VisualAuditor` active-subexpression chromatic & contrast auditing, `ExcalidrawCodec` rich `TransformMatchingMath` round-trips, and Wave 8 `DOMAIN_PRESETS` extensibility (`>= 5` presets).
- **`test/e2e/tier4/s17-wave8-manim.e2e.mjs`:** Boots Studio v6 on `scenes/wave8-manim-masterpiece/scene.js`, verifies `GET /api/scenes`, `#fm-tracker-panel` sliders (`det_t`, `theta_z`), Act 2 `AlwaysRedraw` `REACTIVE` badge & `#fm-math-layer` KaTeX, Act 3 `Viewport3D` `#fm-orbit-gizmo`, `POST /api/audit` 4-auditor pass with 0 Audio warnings, zero external network requests, zero console errors, and CLI `fremion audit --full --mp4`.

### 4. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Composes all Wave 1–8 APIs with strictly backward-compatible bug fixes in `TransformMatchingMath`/`MathExpr`, `VisualAuditor`, and `ExcalidrawCodec`, and zero barrel bloat (`80` browser-safe modules unchanged).
- **G2 (Zero Heavy Dependencies):** Pure JS ESM; zero WebGL/Three.js, zero Python/Manim/TeXLive.
- **G3 (Strict Determinism):** Chaos seek-invariance (`0 -> 1800 -> 450 -> 2850 -> 450`) proven bit-identical; zero `Math.random()` / `Date.now()`.
- **G4 (Visual QA Compliance):** `#060608` Obsidian Editorial palette, `<= 2` accents (`#EAB308`, `#60A5FA`), `>= 72%` negative space, `maxOverlapAreaPx === 0` across all `3,300` frames (`step = 1`), and WCAG contrast compliance verified in Chrome CDP.
- **G5 (Audio & Bilingual NFC):** Strict NFC Vietnamese across scene, captions, and brief; `-14.0 LUFS / <= -1.0 dBTP` mastering with 0 `AudioAuditor` warnings.
- **G6 (Opaque-Box Verification):** Dedicated `test/w8m6.flagship-manim.test.js` (CI-wired) + Tier 4 E2E `s17-wave8-manim.e2e.mjs` + rendered `output.mp4` audited via `fremion audit --full --mp4`.

---

## Consequences

- **Positive:** Fremion Wave 8 concludes with a visually verified 55-second 1080p60 flagship Manim showcase proving linear algebra polar transforms, conformal complex maps, pure Canvas2D 3D surfaces/RK4 attractors/polyhedra, Fourier epicycles, Taylor/secant calculus, Dijkstra live adjacency sync, Bayes sample spaces, planar-arrangement 2D booleans/cutouts, Studio v6 live trackers/orbit gizmo, and broadcast `-14 LUFS` audio in one offline ESM codebase.
- **Trade-offs / Constraints:** Shipping `scenes/wave8-manim-masterpiece/output.mp4` adds a bounded (`< 45 MB` at `--crf 22`) reference artifact so CI verifies rendered streams via `probeMedia` + `fremion audit --full --mp4` without re-rendering 3,300 frames on every commit.

---

## Verification

- `node --check` on all new/modified `.js`/`.mjs` files.
- `node --test test/w8m6.flagship-manim.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js`.
- `node ./test/e2e/run-e2e.mjs --tier 4 --filter s17`.
- `node bin/fremion.js audit scenes/wave8-manim-masterpiece/scene.js --full --mp4 scenes/wave8-manim-masterpiece/output.mp4`.
