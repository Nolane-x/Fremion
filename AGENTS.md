# Fremion — AI Agent & Engineering Operating Manual

You are working inside **Fremion** (`https://github.com/Nolane-x/Fremion`), a deterministic, code-first 2D educational & explainer video engine in Pure JavaScript ESM (`Node >= 22.0.0`).

Read [docs/NORTH_STAR.md](docs/NORTH_STAR.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/AI_DIRECTOR_GUIDE.md](docs/AI_DIRECTOR_GUIDE.md), and [docs/ROADMAP.md](docs/ROADMAP.md) before authoring scenes or modifying engine internals.

---

## Non-Negotiable Constitutional Laws

1. **Integer-Frame & Sample Determinism:**
   - All visual evaluation derives strictly from integer `frame` (`t = frame / fps`, canonical `fps = 60`, `1920x1080`).
   - NEVER use `Math.random()`, `Date.now()`, wall-clock timers, `requestAnimationFrame` `dt` accumulators, or module-global mutable counters (`_nextId`) inside `src/`, `bin/`, or `scenes/`. Use `createPrng(seed)` / `deriveSeed()` (`Mulberry32`) and scene/stage-scoped IDs.
2. **Zero Hollow Shells or Silent Fallbacks:**
   - Every option, CLI flag, node primitive, and interface contract must be backed by real behavior and real tests. Unknown easing names must throw; failed media/font loads must fail loudly via `RenderGate`.
3. **Obsidian Editorial Restraint (Zero "AI Slop"):**
   - Canvas base `#060608` (`PALETTE.bg`), `>= 95%` monochrome hierarchy (`#FFFFFF`, `#F5F5F7`, `#A1A1AA`, `#52525B`, `#27272A`), `>= 60%` unobstructed negative space, `<= 2` chromatic accent hues per shot (`#EAB308`, `#60A5FA`, `#F87171`, `#14B8A6`).
   - Respect `LAYOUT.safeX = 120`, `LAYOUT.safeY = 80`, and `LAYOUT.rulerHeight = 132` (`y <= 948` screen space) whenever `TimelineRuler` is mounted.
   - Banned: PowerPoint card grids, multi-color neon gradients, decorative drop shadows on every container, static holds `> 8.0s`, silent heavy impacts/reveals.
4. **First-Class Vietnamese NFC & KaTeX Math Fidelity:**
   - Normalize ALL user-facing Vietnamese/Unicode strings via `.normalize('NFC')` before rendering.
   - **NEVER include `Georgia`** anywhere in font stacks or CSS (verified missing 92 Vietnamese diacritics). Use bundled offline `@fontsource/be-vietnam-pro`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, and `katex` under `assets/`.
   - Render KaTeX equations exclusively via `#fm-math-layer` (`MathExpr` + `Stage._syncMathLayer`), never `<svg><foreignObject>` onto `<canvas>`.
5. **Motion-Coupled Audio Parity:**
   - Bind significant motion (`timeline.to`, `staggerTo`, `impact`, `action`) to deterministic cues in `AudioEventGraph`, sharing identical `Mulberry32`-seeded `generateFoleySamples()` PCM math across `OfflineMixer` (headless WAV/MP4) and `WebAudioPlayer` (Browser Studio).
   - Route spoken narration strictly through `VoiceoverAdapter` (`MockSilentVoiceAdapter`, `FileAudioVoiceAdapter`, `HttpTtsAdapter`).
6. **Zero-Bloat Scope Discipline (R5):**
   - Preserve `src/index.js` 100% browser-safe (zero static `node:*`, `src/render/*`, or `src/studio/*` imports).
   - Do not introduce Python, Manim, TeXLive, Three.js/WebGL, React/Webpack, or a bundled browser binary. Any Wave 2/3 extension must satisfy all 6 R5 entry gates in `docs/ROADMAP.md`.

---

## Required Verification Before Completing Any Change

- Syntax check: `node --check` on modified `.js`/`.mjs` files
- Unit & integration suite: `npm test` (must pass 100% with 0 Chrome/temp leaks)
- Visual QA on any new or edited scene:
  ```bash
  node bin/fremion.js audit path/to/scene.js
  ```
- Post-render verification on exported MP4s:
  ```bash
  node bin/fremion.js render path/to/scene.js --out path/to/output.mp4
  node bin/fremion.js audit path/to/scene.js --mp4 path/to/output.mp4
  ```
- Opaque-box E2E verification (when modifying core contracts, bridge, studio, renderer, or CLI):
  ```bash
  npm run test:e2e
  ```
