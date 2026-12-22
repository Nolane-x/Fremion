# ADR-047: Cross-Platform Desktop Installer, Web PWA Manifest, Release Packager & Studio Guide (`W10-M5`)

**Status:** Accepted  
**Wave:** Wave 10 — Milestone M5 (`W10-M5`)  
**Dependencies:** `W10-M1` (`ADR-043`), `W10-M2` (`ADR-044`), `W10-M3` (`ADR-045`), `W10-M4` (`ADR-046`), `W6-M2` (`ADR-022`)  
**Target Files:** `src/studio/installer.js`, `bin/fremion.js`, `scripts/build-studio-exe.mjs`, `scripts/package-studio-release.mjs`, `src/studio/ui/{icon.svg,app-icon-192.png,app-icon-512.png,manifest.webmanifest,index.html}`, `src/studio/server.js`, `package.json`, `docs/STUDIO_GUIDE.md`, `test/w10m5.cross-platform-installer.test.js`, `.github/workflows/ci.yml`

---

## 1. Context

Through `W10-M4`, Fremion Studio gained a full 5-zone Obsidian workspace, bilingual `VI`/`EN` UI, `Ctrl+K` Command Palette, Human + AI Co-Creation (`CollabStore` + pure-Node MCP server + live Review Pins & Proposal Diffs), Project Hub, Scene Outliner, Asset/Foley Browser, and Unified Export Center.

However, installing and launching Studio across Windows, macOS, Linux, and Web PWA still required manual invocation of `dist/fremion-studio.exe` or CLI flags, with no unified installer/verifier/uninstaller, no offline PWA manifest/icons, no reproducible cross-platform release packager, and no consolidated bilingual user + AI co-creation manual.

## 2. Decisions

1. **Zero-Dependency Cross-Platform Installer Core (`src/studio/installer.js`):**
   - Pure Node ESM (`>= 22`), strictly validating `platform` (`'win32'`, `'darwin'`, `'linux'`), rejecting empty/null-byte/traversal `--prefix`, and failing loudly when required `fremion-studio.exe` is missing.
   - Exports `resolveInstallLayout()`, `installStudio()`, `getStudioInstallStatus()`, and `uninstallStudio()`.
   - **Windows (`win32`):** Installs `< 200 KB` `fremion-studio.exe` into `<LOCALAPPDATA>\FremionStudio` (or `<prefix>\FremionStudio`) with `manifest.json` SHA-256 verification and creates real UTF-16LE `.lnk` shortcuts via `powershell.exe` native Unicode `IShellLinkW` + `IPersistFile` COM interop (`execFileSync` array args + environment variables, zero string interpolation, full Vietnamese/Unicode path support) on Windows hosts (and deterministic `.lnk.json` descriptors cross-OS).
   - **macOS (`darwin`):** Emits a valid `Fremion Studio.app` bundle (`Contents/Info.plist`, executable `0o755` LF bash launcher checking `command -v node`, SVG/512px PNG icons, `Contents/Resources/manifest.json`).
   - **Linux (`linux`):** Installs XDG Base Directory layout (`bin/fremion-studio` `0o755` LF, XDG Desktop Entry v1.5 `.desktop`, hicolor scalable SVG & 512px PNG icons, `share/fremion-studio/manifest.json`).
   - **Safe Containment Uninstall:** `uninstallStudio()` removes only files/shortcuts recorded in `manifest.json` (plus empty install-owned dirs), checking strict path containment and `realpath()` parent bounds against symlink escapes. Supports `--dry-run`.

2. **CLI Integration (`bin/fremion.js`):**
   - Adds `fremion studio install`, `fremion studio uninstall`, and `fremion studio status` (all supporting `--prefix`, `--platform`, and `--json`) while keeping existing `fremion studio [scenePath] --desktop` semantics untouched.

3. **Offline Web PWA Manifest & Deterministic Icons (`src/studio/ui/` + `src/studio/server.js`):**
   - Reuses `renderObsidianPixels()` and `encodeRgbaAsPng()` exported from `scripts/build-studio-exe.mjs` to generate deterministic offline `app-icon-192.png` and `app-icon-512.png`, paired with geometric `icon.svg` and `manifest.webmanifest` (`display: "standalone"`, Obsidian `#060608`).
   - Linked from `src/studio/ui/index.html` and whitelisted in `src/studio/server.js` with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

4. **Deterministic Pure-Node Release Packager (`scripts/package-studio-release.mjs`):**
   - Uses built-in `node:zlib` and a deterministic POSIX ustar `.tar` writer (zero external `tar` dependency, sorted entries, zeroed uid/gid, `mtime = 0`, normalized gzip OS byte).
   - Emits untracked `dist/release/` artifacts: `fremion-studio-win-x64.exe` (`< 204,800` bytes), `fremion-studio-macos-app.tar.gz`, `fremion-studio-linux-xdg.tar.gz`, and sorted `SHA256SUMS.txt`.
   - Wired to `npm run package:studio-release`.

5. **Bilingual Manual (`docs/STUDIO_GUIDE.md`):**
   - Concise Vietnamese (NFC) + English guide covering cross-platform installation, Web PWA, MCP setup for Antigravity/Claude Desktop/Cursor/Codex, Human + AI Co-Creation workflow, Studio v7 tools, keyboard shortcuts, and troubleshooting — free of personal paths.

## 3. Verification & Constraints

- Zero changes to `src/index.js` (`88` browser-safe barrel modules / `710` exports preserved).
- Zero `Math.random()`, `Date.now()`, `Georgia`, external URLs, or unsafe DOM sinks in `src/studio/ui/*`.
- `dist/` remains 100% untracked in git; `dist/fremion-studio.exe < 204,800` bytes.
- Pure-Node test suite `test/w10m5.cross-platform-installer.test.js` runs in `unit-matrix` in `.github/workflows/ci.yml` with zero overlap with `linux-integration` and zero real `%LOCALAPPDATA%` side effects.
