# ADR-022: Lightweight Windows Desktop Studio `.exe` & `--desktop` Mode (`W6-M2`)

- **Status:** Accepted
- **Wave:** Wave 6 — Milestone 2 (`W6-M2`)
- **Parent Research:** [WAVE6_DEEP_RESEARCH.md](../WAVE6_DEEP_RESEARCH.md) (§2 Track 1 & §7 `W6-M2`)
- **Target File(s):**
  - `desktop/FremionStudioLauncher.cs`
  - `scripts/build-studio-exe.mjs`
  - `package.json` (`build:studio-exe`)
  - `src/studio/desktop-launcher.js`
  - `src/studio/server.js` (`/api/health`, `/api/desktop/health`, `/api/desktop/open-scene`, `/api/desktop/shutdown`)
  - `src/studio/ui/{index.html,studio.js}` (`#open-scene-btn` + desktop token bootstrap)
  - `bin/fremion.js` (`cmdStudio` `--desktop` / `--desktop-token` / `--browser-bin` / `--headless`)
  - `test/w6m2.desktop-studio.test.js`, `test/e2e/tier4/s14-desktop-studio.e2e.mjs`
- **Dependencies:** [ADR-019](./019-automated-qa-studio-v3.md) (Browser Studio v3), [ROADMAP.md](../ROADMAP.md) (R5 Entry Gates `G1`–`G6`)

---

## 1. Context & Problem Statement

Running Browser Studio via `node bin/fremion.js studio <scene.js>` previously required manual terminal invocation, manual URL copy-pasting into a user browser tab, and manual `Ctrl+C` shutdown. Meanwhile, heavyweight wrappers such as Electron (`~150–220 MB`) or Node SEA (`~90 MB` copied `node.exe` binary) violate R5 Gate `G2` (Zero Heavy Dependencies) and complicate local ESM scene loading plus `/assets/katex/` and `/assets/fonts/` serving.

On stock Windows, both `.NET Framework 4.x` (`csc.exe`) and Chromium-based Edge/Chrome (`msedge.exe` / `chrome.exe`) are already installed. Delegating rendering to an isolated `--app=` Chromium window backed by `node bin/fremion.js studio` achieves 100% Canvas2D + KaTeX `#fm-math-layer` + `WebAudioPlayer` parity in a `< 200 KB` native `.exe` with zero npm dependencies.

---

## 2. Architectural Decisions

### 2.1 Zero-Dependency `< 200 KB` Native C# Launcher (`desktop/FremionStudioLauncher.cs` & `scripts/build-studio-exe.mjs`)

- **Build Pipeline (`npm run build:studio-exe`):**
  - `scripts/build-studio-exe.mjs` deterministically synthesizes a multi-resolution Obsidian `.ico` (`16x16`, `32x32`, `48x48` 32-bit DIBs + `256x256` PNG frame: `#060608` ground, `#27272A` frame, `#F5F5F7` `FM` monogram, `#EAB308` accent bar) in pure JS using built-in `node:zlib`.
  - Discovers stock Windows `.NET Framework 4.x` `csc.exe` (`Framework64\v4.0.30319\csc.exe` or `Framework` fallback), compiles `desktop/FremionStudioLauncher.cs` with `/target:winexe /optimize+ /win32icon:...` referencing only standard `.NET` assemblies (`System.dll`, `System.Windows.Forms.dll`, `System.Drawing.dll`, `System.Core.dll`, `System.Web.Extensions.dll`), and asserts `dist/fremion-studio.exe` size `< 204_800` bytes (`< 200 KB`).
- **Launcher CLI & Runtime Lifecycle (`FremionStudioLauncher.cs`):**
  - Supports `[scenePath]`, `--help`/`--version` (prints JSON metadata and exits `0` immediately with zero GUI), `--pick-scene` (hidden STA `OpenFileDialog` filtered to `*.js;*.mjs`, prints UTF-8 JSON `{ ok, cancelled, scenePath? }` and exits `0`), `--root <dir>`, `--port <n>`, and `--host <ip>` (strictly loopback-validated).
  - Full launch locates the workspace root (`bin/fremion.js` + `package.json`) and `node.exe`, generates a 256-bit `desktopToken` (`RNGCryptoServiceProvider`), spawns `node bin/fremion.js studio [scenePath] --port <port> --desktop-token <token>` invisibly (`CreateNoWindow = true`), polls `GET /api/health`, opens Edge/Chrome with `--app=<url>/?desktop=1 --user-data-dir=<temp>/fremion-desktop-<id> --window-size=1440,900 --no-first-run --no-default-browser-check --disable-extensions`, waits for browser window exit, triggers `POST /api/desktop/shutdown`, terminates any leftover server child PID, and deletes the temporary `--user-data-dir` profile.

### 2.2 Desktop Studio Server Endpoints & Loopback Security (`src/studio/server.js`)

- **Options & Optional Scene Default:**
  - `startStudioServer(scenePath, opts)` accepts `desktopMode` (`boolean`), `desktopToken` (`string`), `openScenePicker` (`function`), and `onShutdown` (`function`).
  - When `desktopMode` (or `allowDefaultScene`) is active and `scenePath` is omitted, Studio resolves the default bundled scene (`scenes/wave1-physics-math/scene.js`) cleanly; plain `fremion studio` without `--desktop` continues to require `<scenePath>` loudly.
- **Health & Desktop Control Endpoints:**
  - `GET /api/health` and `GET /api/desktop/health` report `{ ok: true, mode: desktopMode ? 'desktop' : 'browser', desktopEnabled, scenePath, sceneId, version }` without exposing any secret tokens.
  - `POST /api/desktop/open-scene` and `POST /api/desktop/shutdown` enforce:
    1. `desktopMode === true` (`403` when disabled),
    2. Loopback `Host` + `Origin` parity (`127.0.0.1`, `localhost`, `::1`, `[::1]` with matching `actualPort`),
    3. Constant-time `crypto.timingSafeEqual` on `x-fremion-desktop-token` (`403` on missing/mismatched token) plus optional `x-fremion-token` CSRF check when supplied by the Studio window.
  - `POST /api/desktop/open-scene` validates `{ scenePath }` (rejecting null bytes, `..` traversal, non-`.js`/`.mjs` extensions, missing/non-file paths, syntax errors, and invalid scene contracts via `validateStudioScene()` before swapping `activeState`), re-arms the file watcher, and broadcasts SSE `scene-updated`. When `scenePath` is omitted, it invokes `openScenePicker` (or `pickSceneFileNative()`), returning `{ ok: true, cancelled: true }` on dialog cancellation.
  - `POST /api/desktop/shutdown` responds `200 { ok: true, shuttingDown: true }`, closes file watchers, SSE streams, and HTTP connections cleanly, and invokes `onShutdown()`.
- **Studio UI Integration (`src/studio/ui/{index.html,studio.js}`):**
  - Injects `<meta name="fremion-desktop-token" content="...">` into `GET /` HTML strictly when `desktopMode === true`, enabling the toolbar `"Open Scene…"` button (`#open-scene-btn`) only in desktop sessions.

### 2.3 Cross-Platform `--desktop` CLI Mode (`src/studio/desktop-launcher.js`, `bin/fremion.js`)

- `launchDesktopStudio()` provides cross-platform isolated `--app=` desktop hosting using `discoverDesktopBrowserBinary()` (`FREMION_DESKTOP_BROWSER` -> `discoverChromeBinary()`), ephemeral `127.0.0.1:0` server binding, `/api/health` readiness polling, isolated `--user-data-dir=fremion-desktop-*` profiles, and PID-scoped teardown (`0` unrelated browser processes touched, `0` orphan processes or temp dirs).
- `bin/fremion.js studio` adds `--host <ip>` (loopback-validated), `--desktop`, `--desktop-token <hex>`, `--browser-bin <path>`, and `--headless`, keeping `scenePath` mandatory when neither `--desktop` nor `--desktop-token` is provided.

---

## 3. R5 Anti-Bloat Entry Gates (`G1`–`G6`)

- **G1 (Core Contract Purity):** Zero modifications to `Composition`, `Node`, `Timeline`, `VisualAuditor`, or `src/index.js` (`src/index.js` stays 100% browser-safe).
- **G2 (Zero Heavy Dependencies):** `< 200 KB` native `.exe` via built-in `csc.exe` + stock OS Edge/Chrome; zero Electron, zero Node SEA, zero new npm packages.
- **G3 (Seek-Invariance Determinism):** Desktop Studio renders and scrubs identically to Browser Studio and headless CDP.
- **G4 (Visual QA Compliance):** Generated `.ico` and Studio toolbar button strictly obey the Obsidian `#060608` / `#F5F5F7` / `#EAB308` grammar; `1440×900` default window preserves stage aspect.
- **G5 (Audio & Bilingual Support):** Full NFC path handling across C# UTF-8 JSON, Node ESM, and WinForms `OpenFileDialog`.
- **G6 (Non-Goal Justification):** Lightweight host solely for Fremion Studio (not a general IDE or NLE).
