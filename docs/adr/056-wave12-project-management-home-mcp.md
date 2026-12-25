# ADR-056: Wave 12 Milestone 2 — System 12 Project History & Management, Obsidian Editorial Ledger Home & MCP Project Tools (`W12-M2`)

- **Status:** Accepted
- **Date:** 2026-12-25
- **Wave / Milestone:** Wave 12 — Milestone 2 (`W12-M2`)
- **Extends:** `ADR-055` (`W12-M1`, Wave 12 Architecture Blueprint)
- **Target Files:** `src/studio/w12/project-store.js`, `src/studio/w12/project-routes.js`, `src/studio/ui/w12/project-home.js`, `src/studio/ui/w12.css`, `src/studio/server.js`, `src/studio/ui/{index.html,studio.js,i18n.js}`, `bin/{fremion-mcp.js,fremion.js}`, `test/{w12m2.project-manager,w12m2.project-home-ui}.test.js`, `.github/workflows/ci.yml`

---

## 1. Context & Problem Statement

Before `W12-M2`, Fremion Studio booted directly into a single active scene on `Stage` and had no durable project-level lifecycle: no project manifest, no crash-recovery journal, no named snapshots/diff/rollback, no integrity auditor or safe asset relinking, no deterministic offline `.tar.gz` packager, and no AI MCP tools for creating/inspecting projects.

`W12-M2` delivers System 12 (**Project History & Management**) plus the flagship **Obsidian Editorial Ledger** Project Launcher Home while keeping `src/studio/server.js`, `src/studio/ui/studio.js`, and `src/index.js` untouched or minimally delegated.

---

## 2. Decisions

### 2.1 Isolated Wave 12 Module Layout
- Backend store: `src/studio/w12/project-store.js` (`fremion.project/v1` under `projects/<slug>/fremion.project.json`, `.fremion/journal.json`, `.fremion/checkpoints/<id>.json`).
- Route dispatcher: `src/studio/w12/project-routes.js` mounted thinly in `src/studio/server.js`.
- Static serving: `/w12.css` and `/w12/*.js` served from `src/studio/ui/` with strict containment and `.js`/`.css` extension allowlisting.
- Frontend controller & CSS: `src/studio/ui/w12/project-home.js` and `src/studio/ui/w12.css`, registered through `StudioPanelRegistry` (`workspace-mode` slot, `id: 'workspace-home'`, `order: 10`).
- `src/index.js` remains **100% untouched** (`88` browser-safe barrel modules); `package.json` and `MCP_SERVER_INFO.version` remain **`1.11.0`** (bumped to `1.12.0` in `W12-M9`).

### 2.2 Security, Containment & Deterministic USTAR Packaging
- Reuses `canonicalizePath()` from `src/studio/board-store.js` and `PROJECT_TEMPLATES` / `buildTemplateSceneSource()` from `src/studio/collab-helpers.js`.
- Rejects path traversal (`..`), encoded traversal (`%2e%2e`, `%2f`, `%5c`), NUL bytes, drive prefixes/NTFS ADS, Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`), intermediate and final symlinks (`lstat`), hardlinks (`nlink > 1`), and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) in both raw JSON scanning and parsed object validation.
- All mutations increment monotonic integer `seq` counters with zero `Math.random(` and zero `Date.now(` calls across `src/studio/w12/**`, `src/studio/ui/w12/**`, `src/studio/ui/studio.js`, and `src/studio/server.js`.
- Pure-Node `node:zlib` POSIX USTAR `.tar.gz` packager writes sorted POSIX paths with `mtime = 0`, `uid = 0`, `gid = 0`, empty `uname`/`gname`, and normalized gzip header (`mtime = 0`, `OS = 0x03`). The archive validator strictly rejects typeflags **`'1'`** (hardlink), **`'2'`** (symlink), **`'3'`** (char dev), **`'4'`** (block dev), **`'6'`** (FIFO), PAX/GNU extended headers, checksum mismatches, and path escapes.

### 2.3 Safe Checkpoints, Diff & Pre-Restore Backup
- `createCheckpoint` captures `fremion.project.json`, scene sources (`.js`, `.mjs`), and sidecars (`.json`, `.excalidraw`, `.vtt`, `.srt`) with SHA-256 digests under `.fremion/checkpoints/<id>.json`.
- `diffCheckpoints` compares any two snapshots or a snapshot vs. working tree, returning added/removed/modified files plus field-level diffs on `fremion.project.json`.
- `restoreCheckpoint` **always creates an automatic `pre-restore-*` safety checkpoint** before overwriting or removing working files so rollback is reversible.

### 2.4 Workspace Landing & Mode Isolation
- `fremion studio --home` launches Studio onto `/?view=home` using the default scene behind the scenes for Stage compatibility. Bare `fremion studio` (no `--desktop`, no `--home`, no `<scenePath>`) continues exiting non-zero matching `/scenePath|missing/i`.
- `/?view=home` or `/?desktop=1` (without an explicit `scene` query param) opens in **`'home'`** mode while still loading `#fm-stage` in the background so `dataset.fmReady === 'true'` and `#open-scene-btn` stays visible. Receiving `/api/desktop/open-scene` (`scene-updated` SSE with `scenePath`) transitions cleanly to `'stage'`.
- Explicit `<scenePath>` launches continue opening directly in **`'stage'`** mode with `#mode-home-btn` visible in the 3-tab `#workspace-mode-toggle` (`Home` | `Stage` | `Board`).
- Undo/redo and Stage/Board keyboard shortcuts are strictly suppressed when `state.workspaceMode === 'home'`.

### 2.5 MCP Evolution (`6/22` → `7/28`) & Route Authorization Matrix
- Added resource **`fremion://projects`** (`7` total).
- Added 6 tools (`28` total): `studio_project_list`, `studio_project_create`, `studio_project_open`, `studio_project_checkpoint`, `studio_project_integrity`, and `studio_project_package`.
- `studio_project_create` authenticates via `agentToken`, marks `lastAuthor: 'agent'`, and broadcasts live SSE `project-updated` so new AI-created project rows appear immediately in the Home ledger.
- *Note vs. `ADR-055` draft:* Exact tool names follow the authoritative `W12-M2` contract (`list`, `create`, `open`, `checkpoint` with `action: create|list|diff|restore`, `integrity`, `package`), consolidating checkpoint ops cleanly into `studio_project_checkpoint` while covering project opening, integrity auditing, and portable packaging.

#### Route Authorization Matrix (Human-Only vs Agent-Allowed)

| Route | Auth Guard | `agentToken` Allowed? | Notes |
|---|---|---|---|
| `GET /api/projects` | `verifyCollabRead` | Yes | Lists managed projects + legacy scenes |
| `GET /api/projects/:id` | `verifyCollabRead` | Yes | Project detail, recovery, checkpoints |
| `GET /api/projects/:id/recovery` | `verifyCollabRead` | Yes | Read autosave journal recovery state |
| `GET /api/projects/:id/checkpoints` | `verifyCollabRead` | Yes | List named checkpoints |
| `GET /api/projects/:id/checkpoints/diff` | `verifyCollabRead` | Yes | Structured diff |
| `GET /api/projects/:id/integrity` | `verifyCollabRead` | Yes | Integrity audit report |
| `POST /api/projects` | `verifyCreatorMutation` | Yes | Create project (AI Co-Op MCP tool) |
| `POST /api/projects/:id/open` | `verifyCreatorMutation` | Yes | Open project scene in Studio |
| `POST /api/projects/:id/clone` | `verifyCreatorMutation` | Yes | Clone project to new slug |
| `POST /api/projects/:id/import-scene` | `verifyCreatorMutation` | Yes | Non-destructive import from `scenes/` |
| `POST /api/projects/:id/autosave` | `verifyCreatorMutation` | Yes | Journal dirty/commit autosave |
| `POST /api/projects/:id/recovery/restore` | `verifyCreatorMutation` | Yes | Recover uncommitted snapshot |
| `POST /api/projects/:id/checkpoints` | `verifyCreatorMutation` | Yes | Create named checkpoint |
| `POST /api/projects/:id/checkpoints/restore` | `verifyCreatorMutation` | Yes | Safe rollback with pre-restore backup |
| `POST /api/projects/:id/package` | `verifyCreatorMutation` | Yes | Deterministic POSIX USTAR `.tar.gz` |
| `PATCH /api/projects/:id` (no `archived`) | `verifyCreatorMutation` | Yes | Metadata/settings/pin updates |
| `PATCH /api/projects/:id` (with `archived`) | `verifyHumanMutation` | **No (`403`)** | Archival requires human authorization |
| `POST /api/projects/:id/rename` | `verifyHumanMutation` | **No (`403`)** | Directory rename / slug change |
| `POST /api/projects/:id/archive` | `verifyHumanMutation` | **No (`403`)** | Archive / unarchive lifecycle |
| `POST /api/projects/:id/recovery/dismiss` | `verifyHumanMutation` | **No (`403`)** | Permanently discards uncommitted journal |
| `POST /api/projects/:id/relink` | `verifyHumanMutation` | **No (`403`)** | Source-file reference rewriting |
| `POST /api/projects/:id/delete` | `verifyHumanMutation` | **No (`403`)** | Permanent deletion (requires confirm/slug) |

### 2.6 Obsidian Editorial Ledger Visual Contract
- `#060608` base, `#18181F` elevated surface, hairline `#242429`/`#32323A`, `border-radius: 0`, `max-width: 1320px`, bundled offline `Newsreader` masthead (zero `Georgia`), `Be Vietnam Pro` Vietnamese NFC copy, `JetBrains Mono` tabular numerals, `#8F8F98` secondary ink (`5.51:1` on `#18181F`), `<= 2` chromatic accents (`#EAB308`, `#60A5FA`), zero rounded card-grid bloat, and `@media (prefers-reduced-motion: reduce)` support.
- All DOM construction uses `document.createElement` / `document.createElementNS` exclusively (zero unsafe HTML-string sinks).
- Complete 1:1 `vi` / `en` parity for `mode.home`, `mode.homeTitle`, and all `home.*` keys in `src/studio/ui/i18n.js`.

### 2.7 CSP Evaluation Note (`GET /`)
- `GET /` currently emits `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` without a `Content-Security-Policy` header. Adding CSP to `GET /` was deferred in `W12-M2` to avoid unverified interference with KaTeX inline styles, WebAudio blobs, and legacy Studio flows; it should be enabled only after a dedicated KaTeX + WebAudio + E2E compatibility sweep.

---

## 3. Verification
- Pure-Node unit & recursive UI hygiene suite: `test/w12m2.project-manager.test.js` (registered in `ci.yml` `unit-matrix`).
- Headless Chrome CDP integration & responsive screenshot suite: `test/w12m2.project-home-ui.test.js` (registered in `ci.yml` `linux-integration`).
- Regression suites: `w10m1`, `w11m1`, `w11m2`, `w6m2`, `w7m1`, `index.barrel`, `studio.v2`, `studio.v3`, `w6m5`, plus Tier 4 E2E `S14`, `S19`, `S20`.
