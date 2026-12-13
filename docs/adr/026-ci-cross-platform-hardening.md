# ADR-026: Cross-Platform CI, `.gitattributes` & Browser Launcher Hardening (`W7-M1`)

- **Status:** Accepted
- **Date:** 2026-12-13
- **Wave:** Wave 7 (Milestone 1)
- **Authors:** Fremion Core Team
- **Related:** `ADR-018`, `ADR-021`, `ADR-022`, `ADR-025`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

After shipping Waves 1–6 (`66` browser-safe modules, `249` SHA-256 verified offline assets, Studio v4 Character Director UI, and the `< 200 KB` Windows Desktop Studio `.exe`), GitHub Actions CI experienced 7 consecutive failures and significant cross-platform coverage gaps:

1. **Broken Static `Georgia` Gate & Stale Exemptions:** The Wave 1 static CI check exempted `axes.js` and `text-node.js` (stale after W5-M4 unified `resolveFontFamily()`), while failing on the legitimate negative-validator symbol `hasGeorgia` in `src/assets/manifest-verifier.js` (locked by public test contract `test/w5m4.assets-cartography.test.js:124`).
2. **Deprecated GitHub Action Node 20 Runtime:** `.github/workflows/ci.yml` pinned `actions/checkout@v4` and `actions/setup-node@v4`, triggering Node 20 deprecation warnings on GitHub Actions runners.
3. **Missing `.gitattributes` Line-Ending Policy:** Without repository-wide LF enforcement and explicit binary asset rules, Windows checkouts with `core.autocrlf=true` risk CRLF conversion of JSON/SVG/CSS/GeoJSON assets under `assets/`, causing SHA-256 digest drift against `assets/manifest.json`.
4. **Linux Container Sandbox & Cross-OS Browser Discovery Gaps:**
   - Headless Chrome/Chromium inside Linux CI containers (`ubuntu-latest`) requires `--no-sandbox` and `--disable-dev-shm-usage` strictly under Linux CI / opt-in container environments, without weakening local desktop Chrome security on macOS, Windows, or interactive Linux hosts.
   - Browser discovery helpers across `src/render/cdp-client.js`, `src/qa/visual-auditor.js`, and `test/e2e/lib/toolchain.mjs` missed `google-chrome-stable` on Linux and Microsoft Edge / Chromium `.app` bundles on macOS.
5. **Narrow Single-Job CI & Stale `README.md`:** CI only ran a handful of Wave 1 tests on Ubuntu, leaving macOS, Windows, `scripts/` syntax, asset manifest integrity, Linux Chrome/FFmpeg integration suites, and the Windows Desktop `.exe` build untested in automation; `README.md` still described Waves 1–4.

---

## Decision

### 1. Repository Line-Ending & Binary Asset Policy (`.gitattributes`)
- Enforce `* text=auto eol=lf` globally and `assets/** text=auto eol=lf` for `assets/` so explicit text rules enforce LF without corrupting unlisted future binary extensions, preserving bit-identical SHA-256 digests in `assets/manifest.json` across Linux, macOS, and Windows checkouts.
- Explicitly declare LF for all text extensions (`*.js`, `*.mjs`, `*.cjs`, `*.json`, `*.geojson`, `*.topojson`, `*.svg`, `*.css`, `*.html`, `*.md`, `*.yml`, `*.yaml`, `*.cs`, `*.sh`, `*.vtt`).
- Explicitly declare `binary` AFTER `assets/**` for all binary extensions (`*.woff2`, `*.woff`, `*.ttf`, `*.png`, `*.jpg`, `*.jpeg`, `*.webp`, `*.wav`, `*.mp3`, `*.ogg`, `*.mp4`, `*.ico`, `*.exe`), relying on gitattributes last-match-wins precedence so binary assets resolve to `-text` and are never line-ending converted.

### 2. Cross-Platform Chrome Sandbox & Discovery Hardening
- **Opt-In Linux CI Sandbox Flags (All 4 Chrome Launchers):**
  - Expose a pure, testable helper `getLinuxCiSandboxFlags({ platform, env })` across all 4 Chrome launchers (`src/render/cdp-client.js`, `src/qa/visual-auditor.js`, `test/e2e/lib/cdp-browser.mjs`, and re-exported in `src/studio/desktop-launcher.js`).
  - Return `['--no-sandbox', '--disable-dev-shm-usage']` **strictly** when `platform === 'linux' && (env.CI === 'true' || env.FREMION_CHROME_NO_SANDBOX === '1')`; return `[]` on `win32`, `darwin`, and non-CI Linux hosts.
  - Keep `src/qa/visual-auditor.js` 100% browser-safe (guarding `typeof process !== 'undefined'`, zero static `node:*`, `src/render/*`, or `src/studio/*` imports).
- **Hardened Cross-OS Browser Discovery (All 3 Discovery Helpers):**
  - Update `src/render/cdp-client.js`, `src/qa/visual-auditor.js` (via pure `getChromeDiscoveryCandidates({ platform, env })`), and `test/e2e/lib/toolchain.mjs` to include:
    - Linux: `google-chrome-stable` on `PATH`, `/usr/bin/google-chrome-stable`, and `/snap/bin/chromium`.
    - macOS: `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge` and `/Applications/Chromium.app/Contents/MacOS/Chromium`.

### 3. Three-Job Cross-Platform GitHub Actions Pipeline (`.github/workflows/ci.yml`)
- Upgrade workflow actions to verified Node 24-native official tags: `actions/checkout@v7` and `actions/setup-node@v7`, declare top-level least-privilege `permissions: { contents: read }`, and bound every job with `timeout-minutes` (`unit-matrix: 15`, `linux-integration: 25`, `windows-desktop: 20`).
- Standardize cross-OS shell steps with `shell: bash` and single-quoted Node ESM heredocs so scripts execute identically across `ubuntu-latest`, `windows-latest`, and `macos-latest`.
- **Job 1 (`unit-matrix`):** Matrix over `ubuntu-latest` (Node `22` & `24`), `windows-latest` (Node `22`), and `macos-latest` (Node `22`):
  1. `node --check` syntax verification across `src/`, `bin/`, `scenes/`, `scripts/`, and `test/`.
  2. Constitutional static invariant checks:
     - Zero `Math.random(` in `src/`, `bin/`, `scenes/`, `scripts/`.
     - Remove stale `axes.js` / `text-node.js` exemptions; enforce zero `Georgia` font-family declarations across ALL files (including validators) while permitting only the negative-validator code (`hasGeorgia`) in `src/assets/manifest-verifier.js` and `src/qa/asset-auditor.js` (preserving `test/w5m4.assets-cartography.test.js:124`).
     - Token-based static import/export walk verifying `src/index.js` browser-safe purity (rejecting `node:*`, `isBuiltin(spec)`, `render/`, `studio/`, `manifest-verifier.js`, and any bare non-relative specifier while ignoring comments/template-literal snippets).
     - Privacy leak gate rejecting personal Windows (`[A-Z]:\Users\<name>`) and POSIX (`/Users/<name>/`, `/home/<name>/`) home paths across tracked source/config/docs/tests and `assets/manifest.json`.
  3. Pure-Node offline asset & typography verification: `verifyAssetManifestDisk()`, `verifyFontVietnameseNfcCoverage()` (`hasGeorgia === false`, `hasRemoteUrl === false`), and `AssetRegistry.verifyAll()`.
  4. Full pure-Node unit suite (`53` verified zero-Chrome/zero-FFmpeg test files including `test/w7m1.ci-hygiene.test.js`).
- **Job 2 (`linux-integration`):** `ubuntu-latest` (Node `22`, `CI=true`) verifying/installing Chrome & FFmpeg (installing official Google Chrome `.deb` before falling back to Chromium, exporting `FREMION_CHROME_PATH`, and using pipefail-safe `awk 'NR==1'` version probes) and running Chrome/FFmpeg integration suites (`test/w5m4.assets-cartography.test.js`, `test/w6m1.render-resilience.test.js`, `test/w6m3.character-kinematics.test.js`, `test/w6m4.pose-action-library.test.js`, `test/w6m5.studio-v4.test.js`, `test/studio.v3.test.js`) with `--test-concurrency=2`.
- **Job 3 (`windows-desktop`):** `windows-latest` (Node `22`) building `dist/fremion-studio.exe` via `npm run build:studio-exe`, asserting size `< 200 KB` (`204,800` bytes), and running `node --test test/w6m2.desktop-studio.test.js`.

### 4. Documentation & Hygiene Verification
- Refresh `README.md` to accurately reflect Waves 1–6 capabilities (`66` modules, `249` verified assets, Studio v4, `< 200 KB` Desktop `.exe`, `12–60fps` kinematics, `32` poses / `18` Alan Becker actions, Wave 6 flagship showcase, `--recycle-every`, `--cdp-timeout`, `--desktop`).
- Update `docs/ROADMAP.md` with the Wave 7 roadmap (`W7-M1`..`W7-M5`) and add pure-Node CI hygiene tests in `test/w7m1.ci-hygiene.test.js`.

### 5. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero breaking changes to `Composition`, `Node`, `Timeline`, `AudioEventGraph`, `ExcalidrawCodec`, or `VisualAuditor` contracts; `hasGeorgia` public property preserved.
- **G2 (Zero Heavy Dependencies):** Zero new npm packages or bundled binaries; pure Node/JS ESM and GitHub-hosted runners only.
- **G3 (Seek-Invariance Determinism):** Pure deterministic helper functions (`getLinuxCiSandboxFlags`, `getChromeDiscoveryCandidates`); zero `Math.random()` or wall-clock drift.
- **G4 (Visual QA Compliance):** `src/qa/visual-auditor.js` remains 100% browser-safe and preserves all Pass 1 / Pass 2 guarantees.
- **G5 (Audio & Bilingual Support):** CI verifies `verifyFontVietnameseNfcCoverage()` across all 5 bundled Vietnamese WOFF2 families on every OS matrix leg.
- **G6 (Non-Goal Justification):** Strictly release-engineering, cross-platform reliability, and hygiene hardening—zero feature bloat.

---

## Consequences

- **Positive:** Resolves the 7 consecutive CI failures, eliminates Node 20 runner deprecation warnings, prevents cross-OS CRLF SHA-256 drift, enables headless Chrome integration testing on Linux CI runners without weakening local desktop Chrome sandboxing, and continuously verifies the Windows Desktop `.exe` build.
- **Trade-offs / Constraints:** The pure-Node unit test list in `.github/workflows/ci.yml` is maintained explicitly so Chrome/FFmpeg tests cannot accidentally enter the Chrome-less matrix; `test/w7m1.ci-hygiene.test.js` guards against drift and forbidden entries.

---

## Verification

- `node --check` across all modified/created `.js` and `.mjs` files.
- `git check-attr -a` & `git ls-files --eol` confirming LF for text assets and `-text` (`binary`) for `.woff2`/`.png`/`.wav`/`.mp3`.
- Local execution of exact CI static invariant checks, asset manifest/font coverage check, and all 53 pure-Node tests.
- Targeted verification: `node --test test/w7m1.ci-hygiene.test.js test/w5m4.assets-cartography.test.js test/w6m2.desktop-studio.test.js test/index.barrel.test.js`.
