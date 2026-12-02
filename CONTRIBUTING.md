# Contributing to Fremion

Fremion prioritizes **craft, mathematical precision, and deterministic reproducibility** over feature sprawl. Every contribution—engine module, visual primitive, audio preset, or scene—must satisfy Fremion's [Constitutional Laws](docs/NORTH_STAR.md) and [R5 Anti-Bloat Entry Gates](docs/ROADMAP.md#5-r5-anti-bloat-entry-gates-mandatory-for-all-wave-2--wave-3-features).

## Prerequisites

- **Node.js `>= 22.0.0`** (tested on `v24.16.0`)
- **System Chrome or Microsoft Edge** (for headless CDP rendering, Browser Studio tests, and DOM `VisualAuditor`)
- **FFmpeg & ffprobe** on `PATH` (for H.264/AAC muxing, `.mp3`/`.wav` decoding, and media probing)

```bash
git clone https://github.com/Nolane-x/Fremion.git
cd Fremion
npm install
```

## Architectural Rules

1. **Zero-Bloat Runtime:** Pure JavaScript ESM (`"type": "module"`). Do not introduce Python, TeXLive, WebGL/Three.js, React/Webpack, or bundled Chromium binaries.
2. **Browser-Safe Public Barrel:** `src/index.js` must remain 100% free of static `node:*`, `src/render/*`, and `src/studio/*` imports.
3. **Strict Determinism:** Zero `Math.random()` or module-global `_nextId` counters anywhere in `src/`, `bin/`, or `scenes/`. Randomness must flow through `createPrng(seed)` / `deriveSeed()` (`Mulberry32`).
4. **Vietnamese NFC + KaTeX Integrity:** Normalize all text with `.normalize('NFC')`, never add `Georgia` to any font stack, and render equations exclusively via `MathExpr` inside `#fm-math-layer`.
5. **No Hollow Shells or Weakened Tests:** Every new option, CLI flag, or contract field must be backed by real implementation and deterministic tests. Never weaken test assertions to make a failing check pass.

## Required Verification Checklist

Before opening a pull request:

```bash
# 1. Unit & integration suite
npm test

# 2. E2E harness self-tests
node test/e2e/harness.self.mjs

# 3. Full 4-tier opaque-box E2E suite (requires Chrome + FFmpeg)
npm run test:e2e

# 4. Flagship scene visual audit
node bin/fremion.js audit scenes/wave1-physics-math/scene.js --mp4 scenes/wave1-physics-math/output.mp4
```
