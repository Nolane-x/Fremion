# ADR-064: Wave 12.5 Milestone 1 — 8-Mode Top Workspace Switcher, Responsive `More ▾` ARIA Menu, `Alt+1..8` Shortcuts & Left Utility Rail Quick-Access Hub (`W12.5-M1`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Wave / Milestone:** Wave 12.5 — Milestone 1 (`W12.5-M1`, Studio Navigation Shell)
- **Supersedes / Extends:** `ADR-044` (`W10-M2`), `ADR-056` (`W12-M2`), `ADR-057` (`W12-M3`), `ADR-062` (`W12-M8`), `ADR-063` (`W12-M9`)
- **Target Files:** `src/studio/ui/{index.html,studio.css,w12.css,i18n.js,studio.js}`, `src/studio/ui/w12/{sequence-panel,camera-panel,motion-rig-panel,render-queue-panel}.js`, `docs/adr/064-wave12-5-studio-topbar-navigation-rail.md`, `docs/adr/README.md`

---

## 1. Context & Problem Statement

After Wave 12 (`v1.12.0`), Fremion Studio exposed 12 creative systems, but only 4 workspaces (`Home`, `Stage`, `Board`, `Preview`) sat in the top mode switcher while `Sequence`, `Character`, `Camera`, and `Render` were tucked inside deep dock sections, tool drawers, or `Ctrl+K`. Secondary library tools (`Assets v2`, `Templates`, `Style`, `Layout`) likewise required multiple clicks to open.

`W12.5-M1` establishes the Blender + DaVinci Resolve-style navigation shell without altering any backend store, MCP surface (`8/34`, `v1.12.0`), `src/index.js`, `package.json`, or existing test file:
1. Promote all **8 canonical production-flow workspaces** into `#workspace-mode-toggle`: `Home` · `Sequence` · `Board` · `Stage` · `Character` · `Camera` · `Preview` · `Render`.
2. Preserve single-line `toolbarH <= 56px` and zero horizontal overflow across `1440×900`, `1280×720`, `1181×720`, `1180×720`, and `800×600` (both `VI` and `EN`, including `desktopMode: true` with `#open-scene-btn` visible and `#render-cancel-btn` visible).
3. Provide conflict-free `Alt+1..8` shortcuts and a 4-icon Left Utility Rail quick-access hub (`Media`, `Templates`, `Style`, `Layout`).

---

## 2. Architecture Decisions

### 2.1 8-Mode Topbar & Physical DOM Relocation (`<= 1180px`)
- Wrapped `#workspace-mode-toggle`, sibling `#mode-more-btn` (`Thêm ▾` / `More ▾`), and `#workspace-mode-more-menu` (`role="menu"`) inside `.fm-mode-bar`.
- Primary modes stay inside `#workspace-mode-toggle`: `home`, `board` (exact EN `'Board'`), `stage`, `preview`.
- Secondary modes carry `data-mode-tier="secondary"`: `sequence`, `character`, `camera`, `render`.
- At `window.matchMedia('(max-width: 1180px)')`:
  - Secondary buttons are **physically relocated** into `#workspace-mode-more-menu` with `role="menuitem"`, `tabindex="-1"`, and `aria-current="page"` when active (`aria-selected` removed).
  - `#mode-more-btn` unhides and gains `.is-active` (displaying an amber indicator dot) whenever a secondary mode is active.
  - Above `1180px`, all 8 buttons are restored in canonical order inside `#workspace-mode-toggle` with `role="tab"` and roving `tabindex` (`0` active, `-1` inactive).
- **Rationale:** Existing UI tests (`w12m3`, `w12m8`) measure bounding rects of every `#workspace-mode-toggle .fm-mode-btn` without filtering `display: none`. Physical DOM relocation ensures every element inside `#workspace-mode-toggle` is visible and on a single row at every viewport.

### 2.2 Keyboard ARIA & `Alt+1..8` Shortcuts
- `#workspace-mode-toggle` roving arrow keys (`ArrowLeft`/`ArrowRight`/`Home`/`End`) dynamically query current `[data-workspace-mode]` buttons inside the container (8 tabs at `> 1180px`, 4 primary tabs at `<= 1180px`), focusing the target button synchronously before invoking `setWorkspaceMode(next)` so focus tracks cleanly even during async panel loads.
- `#mode-more-btn`: `Click`, `Enter`, `Space`, `ArrowDown` open `#workspace-mode-more-menu` focusing the active secondary item (or first item). `Escape` closes and restores focus to `#mode-more-btn`.
- `#workspace-mode-more-menu`: `ArrowDown`/`ArrowUp` wrap, `Home`/`End` jump, `Enter`/`Space` activate mode & close, `Escape` and `Tab` close & restore focus to `#mode-more-btn`, outside `pointerdown` closes without stealing click target focus; all handlers honor `ev.isComposing` / `ev.keyCode === 229`.
- `Alt+1..8` switches to `home`, `sequence`, `board`, `stage`, `character`, `camera`, `preview`, `render`. Strictly blocked when `ctrlKey`/`metaKey`/`shiftKey` are pressed, `isComposing`, focus is inside ANY `input`/`textarea`/`select`/`[contenteditable]`, or any blocking modal/popover/palette (`isAnyBlockingModalOpen()`) is open.
- Secondary overlay lifecycle & focus sync: `sequence-panel.js`, `camera-panel.js`, `motion-rig-panel.js`, and `render-queue-panel.js` accept optional `{ restoreFocus = true }` on `close()` and an optional `onClose` callback (plus `isConnected` / `isOpen` guards). `closeSecondaryWorkspacePanels()` passes `{ restoreFocus: false }` so mode switches never steal focus back to the previous tab; closing an active secondary overlay via `×`/`Escape`/backdrop syncs `state.workspaceMode` back to `'stage'`; `syncModeBarOverflow()` remaps open-panel restore targets and preserves focus across `1180px` resize transitions.
- Accessible labels (`mode.moreAria`, `rail.*Aria`) follow WCAG 2.5.3 Label-in-Name in both `VI` and `EN`.
- Added `mode-home` (`cmd.modeHome`) to Command Palette without removing or renaming any existing command.

### 2.3 Topbar CSS Budget & `overflow: visible`
- Base `.fm-toolbar` uses `flex-wrap: nowrap; position: relative; z-index: 40;`, `.fm-brand { flex: 1 1 auto; }`, `.fm-controls { flex: 0 0 auto; }`.
- Progressive responsive tiers in `src/studio/ui/w12.css`:
  - `<= 1480px`: hide `.fm-controls .fm-btn-label` and `.fm-toolbar-center .fm-kbd`; tighten `.fm-mode-btn` padding to `0 7px`.
  - `<= 1360px`: hide `.fm-scene-meta` and `#cmd-palette-btn > span`; narrow `.fm-scene-title` (`100px`) and `.fm-scene-switcher` (`68–124px`).
  - `<= 1180px`: `min-height: 40px; overflow: visible;` (preventing `#workspace-mode-more-menu` clipping), hide `.fm-scene-title`, `.fm-scene-meta`, `.fm-presence-pill`, `.fm-cmd-trigger > span/.fm-kbd`; compact switcher (`56–92px`).
  - `<= 860px`: compact control padding (`3px 5px`, `gap: 3px`) keeping **all** toolbar controls `>= 11px`.
- Preserved `src/studio/ui/studio.css` `@media (max-width: 960px)` single-row toolbar parity (`861–960px` gap closed) and kept `--fm-w12-left-w, 248px` / `--fm-w12-right-w, 304px` untouched.

### 2.4 Left Utility Rail Quick-Access Hub
- Kept all 4 existing `data-left-tab` buttons and `#left-panel-assets` intact.
- Added a hairline `.fm-rail-sep` (`role="separator"`) followed by 4 `data-quick-tool` buttons opening Wave 12 managers with focus restoration:
  - `#rail-assets-v2-btn` (`assets-v2`) → `Media` / `Media`
  - `#rail-components-btn` (`components`) → `Mẫu` / `Templates`
  - `#rail-design-system-btn` (`design-system`) → `Phong cách` / `Style`
  - `#rail-layouts-btn` (`layouts`) → `Bố cục` / `Layout`
- Desktop rail scrolls vertically if needed (`overflow-y: auto`); at `<= 960px` stays single-row `height: 32px; flex-wrap: nowrap; overflow-x: auto;` with existing `10px` `.fm-rail-label` visibility preserved.

### 2.5 Pre-Existing Focus Preservation Fix (`src/studio/ui/w12/sequence-panel.js`)
- `SequencePanelController.render()` previously computed `prevModalFocus = this.modalEl.contains(document.activeElement)` *after* `clearEl(this.rootEl)` detached `this.modalEl` (causing browsers to reset `document.activeElement` to `document.body`). Exposed deterministically in `test/w12m3.sequence-preview-ui.test.js` line 558 when an in-flight `refresh()` completed while `#seq-chapter-modal` was open.
- Fixed in 2 lines by capturing `prevModalFocus` *before* `clearEl(this.rootEl)`.

---

## 3. Verification Matrix (Live Headless Chrome CDP, `desktopMode: true`)

| Viewport & Locale | `#render-cancel-btn` | `toolbarH` | `overflowX` | Toggle / Menu | `sameLine` | `minFontPx` | `railH` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `1440×900` VI | hidden / visible | `44px` / `44px` | `false` | `8 / 0` | `true` | `11px` | `656px` |
| `1440×900` EN | visible | `44px` | `false` | `8 / 0` | `true` | `11px` | `656px` |
| `1280×720` EN | hidden / visible | `44px` / `44px` | `false` | `8 / 0` | `true` | `11px` | `476px` |
| `1280×720` VI | visible | `44px` | `false` | `8 / 0` | `true` | `11px` | `476px` |
| `1181×720` VI | visible | `44px` | `false` | `8 / 0` | `true` | `11px` | `476px` |
| `1181×720` EN | visible | `44px` | `false` | `8 / 0` | `true` | `11px` | `476px` |
| `1180×720` VI | visible | `40px` | `false` | `4 / 4` | `true` | `11px` | `480px` |
| `1180×720` EN | visible | `40px` | `false` | `4 / 4` | `true` | `11px` | `480px` |
| `800×600` VI | hidden / visible | `40px` / `40px` | `false` | `4 / 4` | `true` | `11px` | `32px` |
| `800×600` EN | hidden / visible | `40px` / `40px` | `false` | `4 / 4` | `true` | `11px` | `32px` |

- `1:1` `vi`/`en` i18n parity verified (`1834` / `1834` keys, `0` duplicates, strict NFC).
- Pure-Node batch (`w12m8.render-workspace`, `w7m1.ci-hygiene`, `index.barrel`): `24/24` passed.
- All 8 untouched Chrome UI suites passed sequentially: `w10m2` (`4/4`), `w10m4` (`5/5`), `w11m2` (`5/5`), `w12m2` (`1/1`), `w12m3` (`1/1`), `w12m4` (`1/1`), `w12m5` (`1/1`), `w12m8` (`1/1`).

---

## 4. Known Issues & Follow-Up (`W12.5-M2`)
- **Untouched `S21` E2E expectation:** `test/e2e/tier4/s21-wave12-creative-suite.e2e.mjs` (`checkModeToggleSingleLine`, line 276) asserts `buttonCount === 4` at `1440×900` and `1280×720` (as well as `800×600`). Because `W12.5-M1` intentionally keeps all existing tests untouched, `S21` must be updated in `W12.5-M2` (or a dedicated test PR) to expect `8` tabs above `1180px` and `4` tabs at `<= 1180px`.
- In `W12.5-M1`, clicking or pressing `Alt+2`/`5`/`6`/`8` opens the existing Wave 12 modal overlays (`sequencePanel`, `motionPanel`, `cameraPanel`, `renderQueuePanel`) over the Stage context so there are zero dead buttons, syncing back to `stage` on close. `W12.5-M2` will promote all 4 secondary modes into first-class non-blocking split/full workspaces.
