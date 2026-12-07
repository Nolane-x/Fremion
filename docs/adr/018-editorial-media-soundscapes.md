# ADR-018: Editorial Media Pack, Offline Asset Registry, Cartography & Procedural Soundscapes (`W5-M4`)

**Status:** Accepted  
**Wave:** Wave 5 — Milestone 4 (`W5-M4`: Editorial Media Pack, Offline Asset Registry, Cartography & Procedural Soundscapes)  
**Parent Research:** [`../WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md)  
**Target File(s):**
- **Track 4A (Offline `AssetRegistry`, Vietnamese Fonts, 72+ SVG Icons, Archival Plates & Multi-Tier Cartography):**
  - `src/core/asset-registry.js` (**New, browser-safe:** `AssetRegistry`, `ASSET_CATEGORIES`, `validateAssetManifest`, `loadAssetManifest`, `createDefaultAssetRegistry`) & `src/core/composition.js` (`Composition.setup()` hooking `services.assets?.registerWithRenderGate?.(renderGate)`)
  - `src/assets/manifest-verifier.js` (**New, Node-only CLI/QA helper outside `src/index.js`:** `computeFileSha256`, `generateAssetManifest`, `verifyAssetManifestDisk`, `verifyFontVietnameseNfcCoverage`)
  - `src/core/palette.js` (`TYPOGRAPHY.editorialSerif`, `TYPOGRAPHY.sketch`, zero `Georgia`) & `src/primitives/text-node.js` (`resolveFontFamily()` aliases `'editorialSerif' | 'editorial' | 'serif'` and `'sketch' | 'hand'`, plus `axes.js` / `numeric-readout.js` parity)
  - `assets/manifest.json` (**New:** SHA-256 & metadata index for bundled fonts, icons, archival plates, maps, SFX)
  - `assets/fonts/` (`fonts.css` + bundled WOFF2s from `@fontsource/newsreader` & `@fontsource/playpen-sans` + `package.json` deps)
  - `assets/icons/` (`>= 72` MIT 1.5px stroke SVG icons, `viewBox="0 0 24 24"`, `currentColor`)
  - `assets/archival/` (upgraded high-resolution `>= 1280×960` deterministic archival PNG plates)
  - `assets/maps/` (`world-countries-tier1.geojson`, `vietnam-regions-provinces.geojson`, `world-rivers-cities.geojson`) & `src/primitives/geo-map-2d.js` (`LineString`/`MultiLineString`/`Point`/`MultiPoint` support + `fitBounds()` + `autoFitBounds`)
- **Track 4B (Procedural `AmbientScore`, `EditorialKit`, `SubtitleTrack` & Voiceover Auto-Slack):**
  - `src/audio/ambient-score.js` (**New, browser-safe:** `AMBIENT_SCORE_PRESETS`, `AmbientScore`, `generateAmbientScoreSamples`, `validateAmbientScoreRecipe`)
  - `src/audio/offline-mixer.js` (`createTimelineAudioBridge().addAmbientScore`, `OfflineMixer.mix()` consuming `graph.ambientScores` with sidechain ducking, reverb send & `-14.0 LUFS` / `-1.0 dBTP` mastering parity)
  - `src/audio/webaudio-player.js` (`WebAudioPlayer.prepareGraph()` consuming `graph.ambientScores` with identical `generateAmbientScoreSamples()` PCM math, ducking & reverb send)
  - `src/primitives/editorial-kit.js` (**New, browser-safe:** `EditorialKit`, `EditorialCallout`, `LowerThird`, `CitationBadge`, `SourceWatermark`, `SvgIcon`, `parseSvgIcon`, `loadSvgIcon`)
  - `src/primitives/subtitle-track.js` (**New, browser-safe:** `SubtitleTrack`, `parseSrt`, `formatSrt`, `parseVtt`, `formatVtt`)
  - `src/audio/voiceover-adapter.js` & `src/core/timeline.js` (`Timeline.addAmbientScore`, `AudioEventGraph.ambientScores`, `estimateVoiceoverDuration`, `computeVoiceoverWordCues`, `autoSlackVoiceoverSchedule`, `alignBeatDurations`)
- **Track 4C (Director v3 Domain-Native Synthesis, `ExcalidrawCodec` Mode 2, Barrel, QA & Integration):**
  - `src/director/director-pipeline.js` & `src/director/spatial-world.js` (`DOMAIN_PRESETS`, `scoreRetentionPacing`, domain-native synthesis & opt-in `autoSlack` integration)
  - `src/bridge/excalidraw-codec.js` (Mode 2 round-trip for `EditorialCallout`, `LowerThird`, `CitationBadge`, `SourceWatermark`, `SubtitleTrack`, `SvgIcon` within `< 0.05px` world-bounds accuracy)
  - `src/qa/visual-auditor.js` (`TEXT_CONTRAST_TYPES`, `SAFE_MARGIN_ERROR_TYPES`, `CANVAS_TEXT_TYPES`, `collectNodeChromaticColors`, `buildSceneObjectWrapperSource`, `Newsreader`/`Playpen Sans` preload, `.srt`/`.vtt` MIME)
  - `src/render/headless-renderer.js` & `src/studio/server.js` (`isDynamicNode` parity, `Newsreader`/`Playpen Sans` preload, `.srt`/`.vtt` MIME/cache/rewriting, `computeSceneCacheKey()` `'w5-m4'`)
  - `src/index.js` & `test/index.barrel.test.js` (`57 -> 61` browser-safe modules, `visited.size >= 62`)
  - `test/w5m4.integration.test.js`

**Dependencies:**
- `W5-M1` (`ADR-015`: `Node.isTimeDependent`, `Node.getAnalyticalBounds()`, `RenderGate`, `layout.js`, `resolveSceneMetadata()`, `validateVoiceoverSchedule()`)
- `W5-M2` (`ADR-016`: `HeadlessExperimental.beginFrame`, `SimTrace`, `DEFAULT_TARGET_LUFS = -14.0`, `DEFAULT_TRUE_PEAK_DB = -1.0`)
- `W5-M3` (`ADR-017`: `MultiPlaneMedia`, `getAuditSubBounds()`, `FeatheredHalo`)
- `src/core/{prng,palette,easing,node,stage,timeline,composition,layout}.js`
- `src/audio/{foley,loudness,reverb,sample-bank,offline-mixer,webaudio-player,voiceover-adapter}.js`

---

## 1. Context, Codebase Audit & Architectural Invariants

[`docs/WAVE5_DEEP_RESEARCH.md`](../WAVE5_DEEP_RESEARCH.md#L48) identified concrete media, typography, cartography, and audio-bed gaps in Fremion's Wave 1–4 corpus:

1. **Thin Offline Media Corpus & No Unified Integrity Registry:** `assets/` currently holds only 3 archival files (`portrait-scholar-01.png`, `archival-grid-plate.png`, `archival-plate.svg`), 2 simplified continent/Silk-Road GeoJSON files (`world-simplified.geojson`, `eurasia-silk-road.geojson`), 1 static BGM loop (`ambient_pad.mp3`), zero editorial display serif or hand-drawn sketch fonts, zero SVG icon library, and no SHA-256 `assets/manifest.json` integrity verification tied to `RenderGate`.
2. **No Editorial Display Serif or Sketch Typography:** `src/core/palette.js` defines `TYPOGRAPHY.{sans,math,mono}` (`Be Vietnam Pro`, `Inter`, `KaTeX_Main`, `JetBrains Mono`) and `src/primitives/text-node.js` implements `resolveFontFamily()` (with local mirrors in `src/primitives/axes.js` and `src/primitives/numeric-readout.js`). *(Note: `src/core/typography.js` does not exist in this repository; `TYPOGRAPHY` lives in `src/core/palette.js` and `resolveFontFamily()` lives in `src/primitives/text-node.js`.)* Editorial callouts, documentary citations, and sketch annotations lack Vietnamese-complete serif and hand-drawn fonts.
3. **Cartography Bounds & Multi-Layer Gaps:** `GeoMap2D` (`src/primitives/geo-map-2d.js`) only parses `Polygon`/`MultiPolygon` GeoJSON features and requires manual `bounds` coordinates, lacking `LineString`/`MultiLineString`/`Point` layers (rivers, borders, cities) and automatic `fitBounds()` framing.
4. **Static BGM vs. Beat-Coupled Procedural Soundscapes:** `OfflineMixer` and `WebAudioPlayer` share `generateFoleySamples()` for SFX and `bgmTracks` for static loops, but lack a deterministic `Mulberry32`-seeded procedural ambient score synthesizer (`AmbientScore`) that adapts harmonic beds and tension swells to scene duration and narrative beats.
5. **Missing Editorial Overlay & Caption Primitives + VO Auto-Slack:** Scenes must hand-roll lower-thirds, citations, source watermarks, and `.srt`/`.vtt` captions, while `validateVoiceoverSchedule()` (`src/core/timeline.js`) detects collisions without providing deterministic auto-slack reflow (`autoSlackVoiceoverSchedule`).

### Mandatory Cross-Cutting Invariants (R5 `G1`–`G6`)

1. **100% Browser-Safe Barrel & Static Graph Purity (Law 6 / `G2`, `G6`):**
   - `src/index.js` MUST remain 100% browser-safe (`test/index.barrel.test.js` enforces zero static `node:*`, `src/render/*`, `src/studio/*`, `Math.random()`, or `Georgia` in the transitive static graph).
   - Therefore, `src/core/asset-registry.js` MUST NOT contain static `import ... from 'node:fs'` or `'node:crypto'`. Any Node-only disk SHA-256 hashing (`generateAssetManifest`, `verifyAssetManifestDisk`, WOFF2 table inspection) MUST live in `src/assets/manifest-verifier.js`, which is NOT imported by `src/index.js` (and `src/core/asset-registry.js` uses only browser `fetch()` + WebCrypto `crypto.subtle` or lazy `process.getBuiltinModule?.('node:fs')` / `('node:crypto')` matching `ArchivalMedia` and `GeoMap2D`).
2. **Strict Zero-Network & Loud-Failure Guarantee (Law 2):**
   - Every offline loader (`AssetRegistry`, `SvgIcon`, `ArchivalMedia`, `GeoMap2D`) MUST reject `http://`, `https://`, `ws://`, `wss://`, `ftp://`, and `//` URLs loudly (`Error`) and report missing/corrupted/mismatched-SHA-256 assets via `RenderGate.cancelRender(err)`.
3. **First-Class Vietnamese NFC & Zero `Georgia` (Law 4 / `G5`):**
   - Every string (icon labels, citations, lower-thirds, captions, SRT/VTT cues, map feature names, recipe titles) passes `.normalize('NFC')`.
   - `Georgia` MUST NOT appear anywhere in `TYPOGRAPHY`, `resolveFontFamily()`, CSS, scenes, or tests.
   - All bundled fonts MUST be empirically verified to carry complete Vietnamese NFC coverage (`ă â đ ê ô ơ ư` + all 5 tone marks in lower/upper + `₫`).
4. **Integer-Frame Determinism & Studio/Offline Audio Parity (Law 1, Law 5 / `G1`, `G3`):**
   - `SubtitleTrack` derives active cues and word highlights strictly from integer `frame` (`t = frame / fps`, `isTimeDependent = true`).
   - `AmbientScore` generates sample-exact 48kHz stereo `Float32Array` PCM via `Mulberry32` (`createPrng` / `deriveSeed`) with identical output in `OfflineMixer` and `WebAudioPlayer`.
5. **Obsidian Editorial Restraint & Privacy Hygiene (Law 3 / `G4`):**
   - Canvas `#060608`, `>= 95%` monochrome ramp, `<= 2` chromatic accents per shot, `>= 4.5:1` WCAG text contrast, `>= 60%` negative space, zero decorative drop-shadow card grids, and zero private local TTS tool names/paths/identifiers anywhere.

---

## 2. Track 4A — Offline `AssetRegistry`, Vietnamese Fonts, 72+ SVG Icons, Archival Plates & Multi-Tier Cartography

### 2.1 `src/core/asset-registry.js` & `src/assets/manifest-verifier.js`

#### 2.1.1 Canonical Manifest Schema (`assets/manifest.json`)
```json
{
  "version": 1,
  "generatedBy": "fremion-manifest-v1",
  "assets": [
    {
      "id": "icon/compass",
      "path": "assets/icons/compass.svg",
      "category": "icon",
      "mimeType": "image/svg+xml",
      "sha256": "<64-hex>",
      "bytes": 412,
      "license": "MIT",
      "tags": ["navigation", "history", "cartography"],
      "viewBox": "0 0 24 24",
      "strokeWidth": 1.5
    }
  ]
}
```
- `ASSET_CATEGORIES = Object.freeze(['font', 'icon', 'archival', 'map', 'sfx', 'katex'])`.
- Every `id` and `path` is normalized via `.normalize('NFC')`, POSIX forward-slashed (`assets/...`), and strictly checked against path traversal (`..`, `\0`, absolute drive paths, or remote protocols -> throws `RangeError`/`Error`).

#### 2.1.2 Browser-Safe Core API (`src/core/asset-registry.js`)
- **`validateAssetManifest(rawManifest)`:**
  - Rejects non-objects / missing `version !== 1` / non-array `assets` (`TypeError`/`RangeError`).
  - Validates each entry has non-empty unique `id`, valid `category ∈ ASSET_CATEGORIES`, relative `path` under `assets/`, valid 64-char lowercase hex `sha256`, and non-negative integer `bytes` (`RangeError` on duplicate `id` or malformed fields).
- **`class AssetRegistry`:**
  - `constructor({ manifest = null, manifestPath = 'assets/manifest.json', baseUrl = null, verifySha256 = false, renderGate = null } = {})`
  - Rejects remote URLs in `manifestPath` / `baseUrl` (`http(s)://`, `ws(s)://`, `ftp://`, `//` -> throws `Error`).
  - `load({ manifestPath, fetchFn } = {}) -> Promise<AssetRegistry>`: loads & validates `assets/manifest.json` once (`fetch` in browser, `process.getBuiltinModule?.('node:fs/promises')` in Node resolving `assets/...` via `baseUrl`, `process.cwd()`, and `new URL('../../assets/...', import.meta.url)` fallback so Node resolution succeeds regardless of `cwd`). Stores promise in `this._readyPromise`; failures reject loudly.
  - `has(id) -> boolean`, `get(id) -> Readonly<AssetEntry> | null`, `list({ category?, tag? } = {}) -> AssetEntry[]`, `findByPath(assetPath) -> AssetEntry | null`.
  - `resolve(idOrPath) -> string`: resolves either a manifest `id` (e.g., `'icon/compass'`, `'map/vietnam-provinces'`, `'archival/plate-blueprint-01'`) or a validated `assets/...` relative path into a deterministic runtime URL/path (`/${rel}` in browser, `assets/...` in Node). Unknown `id` throws `RangeError`; remote URLs throw `Error`; traversal throws `Error`.
  - `async verifyAsset(idOrPath) -> { id, path, ok, expectedSha256, actualSha256, bytes }`: verifies existence + byte length + SHA-256 (`crypto.subtle.digest('SHA-256', ...)` in browser/Node 22, or `process.getBuiltinModule?.('node:crypto')` in Node). Throws `Error` on mismatch or missing file.
  - `async verifyAll() -> { valid, checked, errors }`: verifies every manifest entry (or all pre-registered entries).
  - `registerWithRenderGate(renderGate, assetIds = null) -> this`: if `this.manifest == null` and `load()` has not yet started, triggers `this.load()` automatically; attaches a `RenderGate` barrier via `delayRender('asset_registry')` waiting for `this._readyPromise` (and optional `verifyAsset` / `verifyAll` when `verifySha256: true`), calling `renderGate.cancelRender(err)` on any missing or SHA-256-corrupted asset!
  - **`Composition.setup()` (`src/core/composition.js:736`):** Preserves `assets: services.assets ?? null` (no implicit disk I/O breaking Wave 1–4 tests), and if `ctx.assets` exposes `registerWithRenderGate`, attaches it automatically to `ctx.renderGate` before `renderGate.waitForReady()`.
- **`loadAssetManifest(opts)` & `createDefaultAssetRegistry(opts)`:** convenience async/sync factories.

#### 2.1.3 Node-Only Disk Verifier (`src/assets/manifest-verifier.js`)
- Intentionally outside `src/index.js` static graph; uses `node:crypto`, `node:fs/promises`, `node:path`, `node:zlib` (for PNG IHDR / WOFF2 header checks):
  - `computeFileSha256(filePath) -> Promise<{ sha256, bytes }>`
  - `generateAssetManifest(repoRoot, opts = {}) -> Promise<Manifest>` (deterministically scans `assets/{fonts,icons,archival,maps,sfx,katex}`, sorted lexicographically by `id`)
  - `verifyAssetManifestDisk(repoRoot, opts = {}) -> Promise<{ valid, checked, missing, mismatched, extra }>`
  - `verifyFontVietnameseNfcCoverage(fontCssPath, woff2Dir)` (parses `assets/fonts/fonts.css` `@font-face` `unicode-range` blocks + verifies referenced `.woff2` files exist on disk, non-empty WOFF2 `wOF2` magic bytes `0x774F4632`, zero `Georgia` declarations, and complete coverage of all Vietnamese NFC codepoints).

### 2.2 Bundled Vietnamese-Complete Editorial Serif & Sketch Fonts (`assets/fonts/` + `src/core/palette.js`)

#### 2.2.1 Font Selection & Empirical Vietnamese Subset Proof
Querying the authoritative Fontsource registry (`@fontsource/*@5.3.1`) proves:
- **`@fontsource/newsreader`** (`Newsreader`, SIL OFL-1.1): ships `vietnamese`, `latin-ext`, and `latin` subsets across weights `200..800` in both `normal` and `italic`. Selected as **Editorial Display Serif**.
- **`@fontsource/playpen-sans`** (`Playpen Sans`, SIL OFL-1.1): ships `vietnamese`, `latin-ext`, and `latin` subsets across weights `100..800` (`400`, `600`, `700`). Selected as **Hand-Drawn Sketch** primary font (`@fontsource/patrick-hand` also includes `vietnamese` at weight `400`, though it is not required once `Playpen Sans` is bundled).
- **Explicit Rejection of `@fontsource/caveat`:** Fontsource metadata proves `Caveat` only ships `cyrillic`, `cyrillic-ext`, `latin`, and `latin-ext`—it has **no `vietnamese` subset** and MUST NOT be used.
- **Explicit Rejection of `Georgia`:** Permanently banned (missing 92 Vietnamese diacritics).

#### 2.2.2 Bundled Files & CSS (`package.json`, `assets/fonts/fonts.css`)
- Add `@fontsource/newsreader` and `@fontsource/playpen-sans` to `package.json` `dependencies`.
- Bundle WOFF2 subsets (`vietnamese`, `latin-ext`, `latin`) into `assets/fonts/files/` (`newsreader-{vietnamese,latin-ext,latin}-{400,500,600,700}-{normal,italic}.woff2` and `playpen-sans-{vietnamese,latin-ext,latin}-{400,600,700}-normal.woff2`) and declare `@font-face` blocks (`font-display: block`) in `assets/fonts/fonts.css` with zero remote URLs.
- Index every `.woff2` and `fonts.css` in `assets/manifest.json`.

#### 2.2.3 `TYPOGRAPHY` & `resolveFontFamily()` Updates (`src/core/palette.js`, `src/primitives/text-node.js`)
- Update `TYPOGRAPHY` in `src/core/palette.js`:
  ```js
  export const TYPOGRAPHY = Object.freeze({
    sans: '"Be Vietnam Pro", "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
    math: '"KaTeX_Main", "Cambria Math", "Times New Roman", "Be Vietnam Pro", "Segoe UI", serif',
    mono: '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
    editorialSerif: '"Newsreader", "Times New Roman", "Be Vietnam Pro", "Segoe UI", serif',
    sketch: '"Playpen Sans", "Be Vietnam Pro", "Segoe UI", cursive, sans-serif',
  });
  ```
- Update `resolveFontFamily(fontFamily = 'sans', fallback = TYPOGRAPHY.sans)` in `src/primitives/text-node.js`, and unify `src/primitives/axes.js` and `src/primitives/numeric-readout.js` to import `resolveFontFamily` from `./text-node.js` (zero circular dependency; eliminates duplicated local resolvers):
  - `'editorialSerif'` / `'editorial'` / `'serif'` -> `TYPOGRAPHY.editorialSerif`
  - `'sketch'` / `'hand'` -> `TYPOGRAPHY.sketch`
  - `'sans'` -> `TYPOGRAPHY.sans`, `'math'` -> `TYPOGRAPHY.math`, `'mono'` -> `TYPOGRAPHY.mono`
  - Continues stripping `Georgia` (`EXCLUDED_SERIF_RE`) from any custom comma-separated stack.
- Update Chrome font preloading regexes in `src/render/headless-renderer.js` (`initializeHarnessInPage`) and `src/qa/visual-auditor.js` (`runVisualAudit`) from `/^(Be Vietnam Pro|Inter|JetBrains Mono)$/i` to `/^(Be Vietnam Pro|Inter|JetBrains Mono|Newsreader|Playpen Sans)$/i`.
- **Vietnamese NFC Coverage Gate:** Verify all 134 Vietnamese NFC characters (`a á à ả ã ạ ă ắ ằ ẳ ẵ ặ â ấ ầ ẩ ẫ ậ e é è ẻ ẽ ẹ ê ế ề ể ễ ệ i í ì ỉ ĩ ị o ó ò ỏ õ ọ ô ố ồ ổ ỗ ộ ơ ớ ờ ở ỡ ợ u ú ù ủ ũ ụ ư ứ ừ ử ữ ự y ý ỳ ỷ ỹ ỵ đ` uppercase + lowercase + `₫`) map to at least one bundled `@font-face` `unicode-range` for `Be Vietnam Pro`, `Inter`, `JetBrains Mono`, `Newsreader`, and `Playpen Sans`.

### 2.3 72+ MIT 1.5px Stroke SVG Icons (`assets/icons/` + `SvgIcon`)

- **Asset Set (`>= 72` SVG files under `assets/icons/<name>.svg`):**
  - Strictly MIT-authored clean geometric 1.5px-stroke icons (`24×24` `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.5"`, `stroke-linecap="round"`, `stroke-linejoin="round"`), zero `<script>`, `<foreignObject>`, `<image>`, or external `href`.
  - Organized across 6 domain packs (12+ icons each = 72+ icons total):
    1. **Editorial & Documentary (12):** `quote`, `book-open`, `scroll`, `newspaper`, `bookmark`, `archive`, `feather`, `award`, `calendar`, `clock`, `hourglass`, `eye`
    2. **Math & Geometry (12):** `sigma`, `integral`, `infinity`, `function-fx`, `angle`, `compass-tool`, `triangle`, `cube`, `sphere`, `grid`, `axis-xy`, `delta`
    3. **Physics & Chemistry (12):** `atom`, `wave`, `magnet`, `prism`, `pendulum`, `beaker`, `molecule`, `bolt`, `thermometer`, `orbit`, `lens`, `scale`
    4. **CS, Systems & AI (12):** `cpu`, `database`, `network`, `server`, `terminal`, `code-brackets`, `git-branch`, `lock`, `layers`, `neural-net`, `packet`, `bug`
    5. **Finance & Cartography (12):** `candlestick`, `trending-up`, `trending-down`, `coins`, `bank`, `balance-scale`, `compass`, `globe`, `map-pin`, `route`, `flag`, `landmark`
    6. **Media, Sound & Direction (12):** `play`, `pause`, `volume-high`, `waveform`, `mic`, `headphones`, `camera`, `aperture`, `target`, `sparkles`, `alert-triangle`, `check-circle`
- **`SvgIcon` (`src/primitives/editorial-kit.js`, `extends Node`):**
  - Constructor options: `{ icon / name / src, registry?, size = 32, color = PALETTE.inkPure, strokeWidth = null, fill = null, drawProgress = 1, renderGate = null }` (`size > 0`, `drawProgress ∈ [0, 1]`, `RangeError` otherwise; `src` rejects remote URLs).
  - Resolves icon SVG from `registry` (`'icon/<name>'`), local `assets/icons/<name>.svg` (via offline Node `fs` / browser `fetch` + `RenderGate` barrier), or inline `<svg>...</svg>` / `d` path string, parses `<path>`, `<circle>`, `<rect>`, `<line>`, `<polyline>`, `<polygon>` elements into normalized `VectorPath` sub-paths scaled cleanly from `viewBox` (`24×24`) to `[-size/2, +size/2]`.
  - Supports `drawProgress` stroke-reveal animation via `VectorPath.subcurve(0, drawProgress)`.
  - `getLocalBounds()` returns `{ x: -size * 0.5, y: -size * 0.5, width: size, height: size }` (padded by `strokeWidth * 0.5`).
  - `VectorPath` integration: `SvgIcon.toVectorPaths()` returns normalized `VectorPath[]` for `MorphShape` or `ShowPassingFlash` choreography!

### 2.4 Upgraded High-Resolution Offline Archival Plates (`assets/archival/`)

- Retain existing Wave 3 fixtures (`portrait-scholar-01.png`, `archival-grid-plate.png`, `archival-plate.svg`) for backwards compatibility, and add **upgraded high-resolution (`>= 1280×960` / `1600×1200`) deterministic archival PNG plates** generated purely offline via `Mulberry32` + pure-JS zlib PNG encoding (`assets/archival/`):
  - `engraved-parchment-obsidian-hd.png` (`1600×1200`, subtle engraved cartographic/mathematical hairline grid + fine paper fiber noise + copperplate border)
  - `scholar-silhouette-plate-hd.png` (`1280×1600`, high-DPI engraved cross-hatched documentary portrait plate tuned to `#060608` -> `#F5F5F7` grayscale luminance)
  - `manuscript-diagram-plate-hd.png` (`1600×1000`, technical blueprint/folio plate with compass rose, golden-ratio spiral lines, and subtle ruled margins)
- All plates indexed in `assets/manifest.json` (`category: 'archival'`) with `width`, `height`, `sha256`, `bytes`, and verified via `ArchivalMedia` (`strictAsset: true`, `strictOffline: true`) + `RenderGate`.

### 2.5 Multi-Tier Offline Cartography & `GeoMap2D.fitBounds()` (`assets/maps/` + `src/primitives/geo-map-2d.js`)

#### 2.5.1 Multi-Tier Offline GeoJSON Datasets (`assets/maps/`)
Keep `world-simplified.geojson` and `eurasia-silk-road.geojson` untouched for existing tests, and add:
1. `assets/maps/world-countries-tier1.geojson` (detailed country polygons with `id` ISO-3, `name` NFC, `code`, `region`, `tier: 'country'`).
2. `assets/maps/vietnam-regions-provinces.geojson` (Vietnam macro-regions & key provinces/cities: `Đồng bằng sông Hồng`, `Đông Bắc`, `Tây Bắc`, `Bắc Trung Bộ`, `Duyên hải Nam Trung Bộ`, `Tây Nguyên`, `Đông Nam Bộ`, `Đồng bằng sông Cửu Long`, plus `Hà Nội`, `Huế`, `Đà Nẵng`, `TP. Hồ Chí Minh`, `Sông Hồng`, `Sông Mê Kông` with strict `.normalize('NFC')` labels and `properties.layer` tags `'region' | 'province' | 'river' | 'city'`).
3. `assets/maps/world-rivers-cities.geojson` (major historical/scientific rivers as `LineString`/`MultiLineString` and landmark cities as `Point` features).

#### 2.5.2 Extended GeoJSON Geometry & `GeoMap2D.fitBounds()` Contract (`src/primitives/geo-map-2d.js`)
- **Geometry Support:** Extend `normalizeGeoFeature()` to support `LineString`, `MultiLineString`, `Point`, and `MultiPoint` cleanly alongside `Polygon` and `MultiPolygon`, and update `_compileFeaturePath()` / `draw()` so `LineString`/`MultiLineString` render as **open** unclosed strokes (`closedSubpaths: [false]`, `fill: null`) using `riverStroke` / `riverWidth` while `Point`/`MultiPoint` project and render as crisp city dots (`cityRadius`, `cityColor`, optional NFC `showFeatureLabels`) without triggering polygon ring errors.
- **New Style Options (backwards-compatible defaults):** `riverStroke`, `riverWidth`, `cityRadius`, `cityColor`, `showFeatureLabels = false`, `layers = null` (optional `string[]` filter over `feat.layer`), `autoFitBounds = false`, `fitBoundsPadding = 0.08`, `fitBoundsMinSpanDeg = 0.05`.
- **`GeoMap2D.fitBounds(boundsOrFeatures = null, opts = {}) -> this`:**
  - **Inputs accepted:**
    1. `null` / `undefined`: uses `this._features` (filtered by `opts.layers ?? this.layers` when specified, plus `this.routes` and `this.markers` when `includeOverlays !== false`).
    2. `{ minLon, maxLon, minLat, maxLat }` bounds object.
    3. Array of GeoJSON `Feature` / normalized feature objects / `[lon, lat]` / `{ lon, lat }` points, or `{ features: [...] }` FeatureCollection, or `string[]` feature IDs/codes/names matching `this._features`.
  - **Deterministic Computation:**
    1. Extract all finite `(lon, lat)` coordinates from matched features/points/routes/markers (throws `RangeError` on empty/non-finite inputs unless `fallbackToDefault: true`).
    2. Compute raw `[rawMinLon, rawMaxLon, rawMinLat, rawMaxLat]`.
    3. Guard degenerate / single-point / collinear bounds: enforce `minSpanDeg` (default `0.05`, validated `> 0`) centered on midpoint so `spanLon >= minSpanDeg` and `spanLat >= minSpanDeg` (zero division-by-zero, zero `NaN`s).
    4. Apply symmetric padding `padRatio = clamp(opts.padding ?? this.fitBoundsPadding, 0, 0.45)`.
    5. When `opts.preserveAspect !== false`: expand the narrower geographic axis around its center so geographic degree/Mercator aspect (clamping Mercator latitudes to `[-MERC_MAX_LAT, MERC_MAX_LAT]` before `mercatorPsi`) matches `this.width / this.height` (preventing squashed countries!).
    6. Clamp latitude cleanly (`[-89.9, 89.9]` for equirectangular, `[-85.05112878, 85.05112878]` for mercator) and longitude to `[-180, 180]` (unless `clampWorld === false`), shifting intervals inward rather than collapsing when a single point lies near `±180°` or `±85°`, guaranteeing `maxLon > minLon && maxLat > minLat`.
    7. Update `this.bounds`, clear `this._featurePathsCache` and `this._routeCache`, and recompile cached route paths if needed.
  - When `opts.autoFitBounds === true`: invoke `fitBounds(opts.fitTarget ?? null, opts.fitOptions)` synchronously once data is loaded (`_ready === true`, including inside async `fetch` / `fsPromises` completion before resolving `whenReady()` / `RenderGate`).

---

## 3. Track 4B — Procedural `AmbientScore`, `EditorialKit`, `SubtitleTrack` & Voiceover Auto-Slack

### 3.1 `src/audio/ambient-score.js` (`AmbientScore`) + Mixer/Studio Parity

#### 3.1.1 Presets & Declarative Recipe Schema
```js
export const AMBIENT_SCORE_PRESETS = Object.freeze([
  'obsidian-drone',     // Deep warm sub-harmonic pad + gentle air bed (default STEM/math)
  'documentary-pulse',  // Warm root-fifth drone + subtle muted pulse arpeggio (history/cartography)
  'kinetic-tension',    // Rising harmonic fifths + filtered noise swell (paradox/climax)
  'minimal-clarity',    // Sparse airy fifth + crystal harmonic overtones (clean explanation)
]);
```
- **Recipe Schema (`validateAmbientScoreRecipe(recipe, opts = { requireDuration: true })`):**
  - `preset`: `'obsidian-drone' | 'documentary-pulse' | 'kinetic-tension' | 'minimal-clarity'` (unknown throws `RangeError`)
  - `durationSec`: optional `null | undefined` on `new AmbientScore()` / `Timeline.addAmbientScore()` (validated positive finite `> 0` whenever provided; **required** positive finite `> 0` inside `generateAmbientScoreSamples(recipe)`, throwing `RangeError` if `<= 0` or missing!)
  - `sampleRate`: integer `> 0` (default `48000`)
  - `seed`: `uint32` (default `1337`)
  - `rootHz`: finite `number` in `[32, 440]` (default per preset, e.g., `65.41` C2 / `73.42` D2)
  - `scale`: `'minor-pentatonic' | 'dorian' | 'natural-minor' | 'lydian' | 'major-pentatonic'` (default `'minor-pentatonic'`)
  - `bpm`: finite `number` in `[40, 180]` (default `72`)
  - `droneGain`: `[0, 1]` (default `0.45`), `noiseGain`: `[0, 1]` (default `0.08`), `pulseGain`: `[0, 1]` (default `0.22`), `riserGain`: `[0, 1]` (default `0.28`)
  - `tensionCurve`: optional sorted array of `{ time: number, tension: number }` (`tension ∈ [0, 1]`), piecewise-linearly interpolated to modulate harmonic brightness, pulse density, and riser swells deterministically!
  - `swells`: optional array of `{ time: number, duration?: number, intensity?: number }` for beat-aligned tension risers (`exp`-curved filtered noise + octave-fifth shimmer peaking cleanly at `time`).

#### 3.1.2 Deterministic Sample-Exact PCM Synthesis (`generateAmbientScoreSamples`)
- `generateAmbientScoreSamples(recipe)` returns `{ left: Float32Array, right: Float32Array, sampleRate, durationSec, recipe }`.
- **100% Pure-JS IEEE-754 DSP (zero `node:*`, zero `Math.random()`):**
  1. **Drone Harmonics:** Fundamental `f0`, fifth `1.5 * f0`, octave `2 * f0`, and subtle stereo-detuned pair (`±0.35 Hz`) modulated by slow deterministic LFO (`0.08–0.17 Hz`, `Mulberry32`-seeded initial phases) with stereo phase spread.
  2. **Filtered Noise Bed:** `Mulberry32`-seeded stereo white noise shaped through a deterministic 2-pole state-variable lowpass filter whose cutoff (`280 Hz .. 1400 Hz`) tracks `tension(t)` smoothly.
  3. **Subtle Pulse Arpeggio:** Step-sequenced at eighth/quarter-note grid from `bpm` along the selected `scale`, using raised-cosine bell envelopes (`sin^2` attack/decay, zero clicks) panned subtly (`±0.28`) in stereo.
  4. **Tension Risers / Swells:** For each entry in `swells`, adds an exponential sweep + rising fifth shimmer over `[time - duration, time]` with soft release tail (`0.25s`) so impacts/reveals land on a natural harmonic peak.
  5. **Clickless Boundary Envelope:** Smooth 30ms cosine fade-in/out at `[0, durationSec]` + soft `tanh` saturation guard so samples never exceed `[-1, 1]`.
- **`class AmbientScore`:** encapsulates validated recipe, `synthesize(opts)` (caches by canonical recipe key), and `toTrackSpec(opts)` for `Timeline.addAmbientScore()`.

#### 3.1.3 `AudioEventGraph`, `OfflineMixer` & `WebAudioPlayer` Parity
- **`Timeline` (`src/core/timeline.js`):**
  - Add `this.ambientScores = []` and wire it symmetrically with `this.bgmTracks` across `getDuration()`, `_computeMaxEventEnd()`, `shiftAfter()`, `captureTimingSnapshot()`, and `restoreTimingSnapshot()`.
  - Add `timeline.addAmbientScore(scoreOrRecipe, opts = {}) -> this`: accepts `AmbientScore` or plain recipe/track `{ preset, recipe, time = 0, end = null, durationSec = null, volume = 0.16, duckTo = 0.28, fadeIn = 1.5, fadeOut = 2.0, reverb = 0, loop = false, seed }`. Validates `preset` / `volume >= 0` / `duckTo ∈ [0, 1]` loudly while allowing deferred `durationSec` until `toAudioEventGraph()` resolves `Math.max(0.1, (end ?? graphDuration) - start)`.
  - Export `ambientScores` inside `Timeline.toAudioEventGraph()`.
- **`createTimelineAudioBridge` (`src/audio/offline-mixer.js`):** expose `addAmbientScore(scoreOrRecipe, opts)`.
- **`OfflineMixer.mix()` (`src/audio/offline-mixer.js`):**
  - Include `hasPositiveSend(ambientScores)` in `hasEventSend` so reverb-bus initialization triggers even when only an `ambientScore` carries `reverb > 0`.
  - After `voiceTracks` populate `duckSpans` and alongside `bgmTracks`, iterate `graph.ambientScores`:
    - Resolve duration (`score.durationSec ?? Math.max(0.1, endSec - startSec)`), synthesize deterministic stereo PCM via `generateAmbientScoreSamples(...)` (or reuse `score.pcm` if pre-synthesized with matching sampleRate/recipe).
    - Apply identical `fadeIn`, `fadeOut`, `computeSidechainDuckGain(tSec, duckSpans, duckTo)`, `baseVolume`, and `reverbSend` onto `mixLeft`/`mixRight` and `sendLeft`/`sendRight`.
    - Passes cleanly through `masterAudioBuffer()` (`DEFAULT_TARGET_LUFS = -14.0`, `DEFAULT_TRUE_PEAK_DB = -1.0`)!
- **`WebAudioPlayer.prepareGraph()` (`src/audio/webaudio-player.js`):**
  - Include `hasPositiveSend(ambientScores)` in `hasEventSend`.
  - Consumes `graph.ambientScores` using the exact same `generateAmbientScoreSamples()` PCM generator, populates an `AudioBuffer` via `populateAudioBuffer`, and schedules it through `_scheduleBgmTrack()` (sharing identical source PCM, `duckSpans`, `duckTo`, `fadeIn`/`fadeOut`, `volume`, and `reverbSend`; note `WebAudioPlayer` uses `linearRampToValueAtTime` across duck ramps while `OfflineMixer` uses cosine ducking, matching `bgmTracks` parity).

### 3.2 `src/primitives/editorial-kit.js` (`EditorialKit`, `EditorialCallout`, `LowerThird`, `CitationBadge`, `SourceWatermark`, `SvgIcon`)

All classes extend `Node`, enforce `.normalize('NFC')`, resolve fonts via `resolveFontFamily()` (zero `Georgia`), use **center-origin `getLocalBounds()`** (`{ x: -w * 0.5, y: -h * 0.5, width: w, height: h }`) plus `getAnalyticalBounds()` and `getAuditSubBounds()` (ensuring `< 0.05px` `ExcalidrawCodec` round-trip fidelity), obey `#060608` Obsidian editorial tokens (`>= 4.5:1` WCAG text contrast, `<= 2` chromatic accents, hairline `#27272A` / `#52525B` dividers, zero drop-shadow card grids), and support `revealProgress ∈ [0, 1]`.

1. **`EditorialCallout` (`idPrefix: 'ed_callout'`):**
   - Options: `{ kicker = '', title = '', body = '', width = 560, padding = 24, accentColor = PALETTE.accentAmber, bgColor = PALETTE.bgElevated, borderColor = PALETTE.inkFaint, dividerColor = PALETTE.inkDim, kickerFontFamily = 'mono', titleFontFamily = 'editorialSerif', bodyFontFamily = 'sans', kickerFontSize = 15, titleFontSize = 30, bodyFontSize = 20, icon = null, registry = null, revealProgress = 1, align = 'left', renderGate = null }`.
   - Design: left-edge `3px` surgical accent rule (`accentColor`) + optional crisp `1px` hairline border (`borderColor`), optional `SvgIcon` beside uppercase NFC `kicker` (`#A1A1AA` >= 7.5:1 contrast), `Newsreader` editorial serif `title` (`#FFFFFF`), `1px` hairline divider, and wrapped `Be Vietnam Pro`/`Inter` `body` (`#F5F5F7`).
   - `getAuditSubBounds()` exposes separate `{ kicker, title, body, icon }` boxes for `VisualAuditor`.
2. **`LowerThird` (`idPrefix: 'lower_third'`):**
   - Options: `{ name, role = '', organization = '', accentColor = PALETTE.accentAmber, bgColor = 'rgba(16, 16, 20, 0.92)', nameFontFamily = 'editorialSerif', roleFontFamily = 'sans', nameFontSize = 32, roleFontSize = 18, paddingX = 24, paddingY = 16, minWidth = 340, maxWidth = 760, icon = null, revealProgress = 1, anchorSafe = true, hasTimelineRuler = true }`.
   - Design: vertical `3px` accent bar + compact matte `#101014` plate + `Newsreader` speaker/subject `name` (`#FFFFFF`) + `1px` hairline + `role` / `organization` (`#A1A1AA`).
   - When `anchorSafe` & `placeInSafeCorner(stage, opts)` are used, anchors cleanly at bottom-left (`x - w/2 >= -W/2 + LAYOUT.safeX`, `y + h/2 <= H/2 - (hasTimelineRuler ? LAYOUT.rulerHeight + 20 : LAYOUT.safeY)`).
3. **`CitationBadge` (`idPrefix: 'citation_badge'`):**
   - Options: `{ source, year = '', detail = '', prefix = 'NGUỒN', icon = 'book-open', registry = null, accentColor = PALETTE.accentAmber, textColor = PALETTE.ink, mutedColor = PALETTE.inkMuted, bgColor = PALETTE.bgElevated, borderColor = PALETTE.inkFaint, fontSize = 16, maxWidth = 640, paddingX = 16, paddingY = 10, revealProgress = 1 }`.
   - Design: compact horizontal scholarly pill/bar with optional `16px` `SvgIcon`, monospace `prefix` + `year`, and NFC `source` / `detail` (`>= 4.5:1` contrast). Shares `PALETTE.accentAmber` by default so combining `EditorialCallout`, `LowerThird`, and `CitationBadge` in one frame uses only 1 accent slot (`accentSlate` remains explicitly selectable).
4. **`SourceWatermark` (`idPrefix: 'source_watermark'`):**
   - Options: `{ text, prefix = '', fontSize = 15, fontFamily = 'mono', color = PALETTE.inkMuted, opacity = 0.85, align = 'right', corner = 'top-right', hasTimelineRuler = true }`.
   - Note contrast discipline: default color uses `PALETTE.inkMuted` (`#A1A1AA`, `8.16:1` on `#060608`) rather than `#52525B` (`2.66:1`), ensuring `TEXT_CONTRAST_TYPES` WCAG `>= 4.5:1` compliance whenever `opacity >= 0.8`.
5. **`SvgIcon` (`idPrefix: 'svg_icon'`):** (specified in §2.3).
6. **`EditorialKit` helper object:** `{ Callout: EditorialCallout, LowerThird, CitationBadge, SourceWatermark, SvgIcon, createCallout, createLowerThird, createCitationBadge, createSourceWatermark, createSvgIcon }`.

### 3.3 `src/primitives/subtitle-track.js` (`SubtitleTrack`, `parseSrt`, `formatSrt`, `parseVtt`, `formatVtt`)

#### 3.3.1 Pure-JS `.srt` & `.vtt` Parser & Serializer
- **Normalized Cue Schema:** `{ index: number, id?: string, start: number, end: number, text: string, words?: Array<{ word: string, start: number, end: number }> }` (`start >= 0`, `end > start`, `text` `.normalize('NFC')`, sorted deterministically by `start`).
- **`parseSrt(srtText)` / `formatSrt(cues)`:**
  - Supports `HH:MM:SS,mmm` and `HH:MM:SS.mmm` timestamps, BOM stripping, `\r\n` / `\n` line endings, and multi-line cue payloads.
  - Throws `TypeError` on non-string input and `RangeError` / `SyntaxError` on malformed timestamps or `end < start`.
- **`parseVtt(vttText)` / `formatVtt(cues)`:**
  - Validates `WEBVTT` header (throws `SyntaxError` if missing), skips `NOTE` / `STYLE` / `REGION` blocks cleanly, parses `HH:MM:SS.mmm` and `MM:SS.mmm` timestamps, optional cue settings (`align:...` stripped safely), and inline `<c>` / `<b>` / `<i>` / `<HH:MM:SS.mmm>` timestamp tags into optional `words` timings!

#### 3.3.2 `SubtitleTrack extends Node`
- Sets `this.isTimeDependent = true` (`idPrefix: 'subtitle_track'`).
- **Inputs (at least one, or empty cues `[]`):**
  - `cues`: `Array<SubtitleCue>`
  - `srt` / `vtt`: raw `.srt` or `.vtt` string parsed deterministically in constructor
  - `voiceTracks` / `timeline`: extracts aligned word-timed cues via `computeVoiceoverWordCues()` (grouping into readable `maxCharsPerLine = 44`, `maxLines = 2` caption windows!)
- **Styling & Editorial Restraint (No TikTok/Slop Bloat per `G6`):**
  - `fontSize = 28`, `fontFamily = 'sans'`, `fontWeight = 500`, `color = PALETTE.ink` (`#F5F5F7`), `activeWordColor = PALETTE.inkPure` (`#FFFFFF`) or `PALETTE.accentAmber` (`#EAB308`, configurable; default subtle bright-white emphasis `#FFFFFF` + subtle `#A1A1AA` inactive words when `highlightActiveWord: true`, zero bouncing scale animations!), `bgColor = 'rgba(6, 6, 8, 0.84)'`, `borderColor = PALETTE.inkFaint`, `maxWidth = 1280`, `paddingX = 24`, `paddingY = 12`, `hasTimelineRuler = true`, `fps = LAYOUT.fps`.
- **Safe-Area Positioning:**
  - Uses center-origin `getLocalBounds()` (`{ x: -w/2, y: -h/2, width: w, height: h }`) so `ExcalidrawCodec` round-trips cleanly.
  - Default `y` (when `opts.y === undefined`) anchors the **bottom edge** of the active caption box cleanly above `TimelineRuler` (`bottomY = H/2 - LAYOUT.rulerHeight - 24 = 384`, i.e., `centerY = bottomY - h / 2`, guaranteeing `yScreen + h/2 <= 924 < 948` even for 2-line captions!) when `hasTimelineRuler === true`, or above bottom `safeY` (`bottomY = H/2 - LAYOUT.safeY - 24 = 436`, `centerY = bottomY - h / 2`) when `false`.
  - When mounted on `stage.hud` alongside full-frame world content, scenes MAY pass `meta: { allowOverlap: true }` (or reserve bottom margin via `fitIntoSafeArea` / `placeInSafeBottom`) so captions do not trigger false world-overlap errors.
- **Methods:**
  - `getCueAtTime(tSec) -> SubtitleCue | null` (binary/linear deterministic lookup over sorted `cues`)
  - `getActiveWordIndex(cue, tSec) -> number`
  - `getLocalBounds(t = null)` / `getAnalyticalBounds(t = null)` / `getAuditSubBounds(frame = 0)`: always returns finite, tight center-origin caption box bounds (`{ x: -w/2, y: -h/2, width: w, height: h }` matching active cue at `t ?? this._lastEvalTime`, or `{ x: 0, y: 0, width: 0, height: 0 }` when silent).
  - `draw(ctx, t = 0, stage = null)`: renders only when an active cue covers `t`, strictly from `t` (100% seek-invariant!).

### 3.4 Voiceover Word-Timing Alignment & Auto-Slack (`src/audio/voiceover-adapter.js`, `src/core/timeline.js`)

1. **`estimateVoiceoverDuration(text, language = 'vi', opts = {})` (exported in `src/audio/voiceover-adapter.js`):**
   - Pure synchronous deterministic duration calculator matching `MockSilentVoiceAdapter`'s exact WPM (`wordsPerMinuteVi = 185`, `wordsPerMinuteEn = 165`, `speed = 1.0`, `minDurationSec = 0.25`) and `sampleRate = 48000` sample-frame rounding, enabling synchronous `briefToSpatialWorld()` / `directorV2SceneModule()` auto-slack without requiring async disk I/O.
2. **`computeVoiceoverWordCues(voiceTracks, opts = {})` (exported in `src/audio/voiceover-adapter.js` & re-exported in `src/index.js`):**
   - Accepts `Array<VoiceTrack>` (each with `time`, `durationSec`, `beatId`, `wordTimings` or `adapterResult.wordTimings`, optional `text`).
   - If `wordTimings` is present, maps each word `{ word: wt.word.normalize('NFC'), start: trackStart + wt.start, end: trackStart + wt.end, beatId, trackIndex }`.
   - If `wordTimings` is missing but `text` & `durationSec > 0` are provided (`opts.synthesizeFallbackTimings !== false`), deterministically distributes words proportional to grapheme length across `[trackStart, trackStart + durationSec]` (never `Math.random()`).
   - Returns sorted array of global-time word cues.
2. **`autoSlackVoiceoverSchedule(beats, voiceTracksOrResults, opts = {})` (exported in `src/core/timeline.js` & `src/audio/voiceover-adapter.js`):**
   - Options: `{ gapSec = 0.25, toleranceSec = 0.05, minBeatDuration = 0.25, maxHoldSec = 8.0, forceReflow = false }`.
   - First runs `validateVoiceoverSchedule(tracks, beats, { toleranceSec, strict: false })`.
   - If `valid === true && !forceReflow`, returns **unchanged** cloned `{ reflowed: false, beats, voiceTracks, shifts: [], totalDurationSec }`, guaranteeing valid manual timings are never disturbed.
   - When `valid === false || forceReflow`: walks beats in chronological order, computes `requiredDur = Math.max(minBeatDuration, actualVoiceDur + gapSec, explicitVisualDur)`, shifts subsequent beats & bound `voiceTracks` monotonically forward so `next.start >= prev.end` and `track.time + track.durationSec <= beat.end` (recording exact `{ beatId, oldStart, oldEnd, newStart, newEnd, deltaSec }` in `shifts`, and warning if any beat without `allowStaticHold` exceeds `maxHoldSec`).
3. **`alignBeatDurations(beats, voiceResults, opts = {})`:**
   - Convenience wrapper returning `{ beats, voiceTracks, durationSec, durationInFrames: Math.max(1, Math.ceil(durationSec * fps)), shifts, validation }` designed for `calculateMetadata()` so `Wave 5` scenes never reproduce the `W5-M1` `2.6×` voiceover overflow bug.
4. **`Timeline.autoSlackVoiceover(opts = {})`:**
   - Instance method applying `autoSlackVoiceoverSchedule` directly to `this.beats`, `this.voiceTracks`, and bound `beat` markers, marking `this._baked = false`.

---

## 4. Track 4C — Director v3 Domain-Native Synthesis, `ExcalidrawCodec` Mode 2, Barrel & Real Chrome CDP Verification

### 4.1 Director v3 Domain-Native Synthesis & `scoreRetentionPacing()` (`src/director/director-pipeline.js`, `src/director/spatial-world.js`)

#### 4.1.1 Domain-Native Preset Table (`DOMAIN_PRESETS`)
Add opt-in domain-native synthesis presets (100% backwards-compatible with existing Mode 1 & Mode 2 tests; enabled when `brief.domain` matches or `opts.domainPreset` / `opts.enableDomainSynthesis === true` is supplied):
- `'math'` / `'physics'` / `'stem'`: `EditorialCallout` theorem/paradox frame, `Newsreader` title + `KaTeX` focal equation, `'obsidian-drone'` `AmbientScore`, `'sigma'` / `'atom'` `SvgIcon` markers.
- `'history'` / `'documentary'` / `'geography'`: `GeoMap2D` with `autoFitBounds: true` + `vietnam-regions-provinces.geojson` / `world-countries-tier1.geojson`, `ArchivalMedia` high-res plate, `CitationBadge` + `LowerThird`, `'documentary-pulse'` `AmbientScore`.
- `'finance'` / `'economics'`: `DataSeries` + `CitationBadge` + `LowerThird`, `'minimal-clarity'` `AmbientScore`, `'candlestick'` `SvgIcon`.
- `'cs'` / `'systems'`: `SystemArchitecture` / `CodeBlock` + `EditorialCallout`, `'minimal-clarity'` `AmbientScore`, `'cpu'` `SvgIcon`.
- `'editorial'` / `'storytelling'`: `EditorialCallout` + `LowerThird` + `SubtitleTrack` (auto-bound to `VoiceoverAdapter` word timings), `'kinetic-tension'` `AmbientScore`.

When `opts.autoSlack === true` (opt-in on `briefToSpatialWorld` / `directorV2SceneModule` to preserve 100% backwards compatibility with existing Wave 4 `SpatialWorld` & `TransitionSeries` tests, and enabled automatically when `opts.enableDomainSynthesis === true` / Director v3 mode): runs synchronous `alignBeatDurations()` using `estimateVoiceoverDuration()` (or supplied `opts.voiceResults`), AND emits `calculateMetadata` / `timeline.autoSlackVoiceover()` hooks when live TTS adapters (`voiceover: 'local-optional'`) return longer audio so camera waypoints and `beat.end` never collide with narration audio!

#### 4.1.2 `scoreRetentionPacing(briefOrWorldOrTimeline, opts = {})`
- Deterministic pure function analyzing hook strength, pacing cadence, and tension arc:
  1. **Hook Window (`0–5s`, `0–10s`):** verifies non-empty `hookParadox` / first beat starts `<= 2.0s` (or `<= 10.0s`) with immediate visual/SFX activity.
  2. **Beat Cadence & Static-Hold Penalty:** samples 0.5s intervals across `durationSec`; penalizes holds `> 4.0s` (warning) and `> 8.0s` (hard deduction), plus monotonous identical-length beat stretches (`CV < 0.08`).
  3. **Tension Curve & Peak Placement:** computes per-beat pacing energy from beat density, SFX density, camera transitions (`CameraJourney` flights / zoom deltas), and `AmbientScore` `swells`/`tensionCurve`, verifying escalation toward climax (`55–85%` mark) and clean resolution.
- Returns `{ score: number /* [0..100] */, grade: 'A'|'B'|'C'|'D', metrics: { hookLatencySec, meanBeatSec, beatDurationCv, maxStaticHoldSec, sfxPerMin, transitionCount }, curve: Array<{ time, energy }>, warnings: string[] }`.

### 4.2 `ExcalidrawCodec` Mode 2 Round-Trip (`src/bridge/excalidraw-codec.js`)

- Register `EditorialCallout`, `LowerThird`, `CitationBadge`, `SourceWatermark`, `SubtitleTrack`, and `SvgIcon` in `ATOMIC_COMPOSITE_TYPES` and `WAVE2_WAVE3_ATOMIC_TYPES`.
- **`sceneToExcalidraw(stage, timeline, opts)`:**
  - Serializes world bounding box (`computeNodeCanvasBox` -> `< 0.05px` accuracy), `customData.fremion.nodeType`, `nodeId`, and full JSON-safe `props` (NFC-normalized strings, colors, font families/sizes, `icon` id/src, `size` for `SvgIcon`, `cues` / `srt` / `vtt` / `maxWidth` for `SubtitleTrack`).
  - For `SubtitleTrack`, if silent at `opts.frame` (`0x0` box), either evaluates at first active cue time when `opts.previewActiveSubtitle !== false` or preserves `0x0` box explicitly without defaulting to `400x260`.
- **`excalidrawToSceneSpec(excalidrawJson, opts)`:**
  - Reconstructs exact center `(x, y)`, `(width, height)` (avoiding `400x260` fallback when `SubtitleTrack` is intentionally empty, mapping `size` cleanly for `SvgIcon`, and preserving intrinsic sizing vs `maxWidth` on `LowerThird`/`CitationBadge`/`SourceWatermark`), `rotation`, `opacity`, and `props` for all 6 new types.
- **`generateSceneModule(blueprint, opts)`:**
  - Updates **BOTH** the `explicitImport` barrel statement and the relative URL import block (`src/primitives/editorial-kit.js`, `src/primitives/subtitle-track.js`) and emits valid `new EditorialCallout(...)`, `new LowerThird(...)`, `new CitationBadge(...)`, `new SourceWatermark(...)`, `new SvgIcon(...)`, `new SubtitleTrack(...)` constructors.

### 4.3 `src/index.js` Barrel, `VisualAuditor` & `headless-renderer.js` Integration

#### 4.3.1 Barrel Expansion (`57 -> 61` Browser-Safe Modules)
Add to `src/index.js` (preserving **ZERO** `node:*`, `src/render/*`, `src/studio/*`, `Math.random()`, or `Georgia` in the static graph):
1. `export * from './core/asset-registry.js';` (`core/` goes `11 -> 12`)
2. `export * from './primitives/editorial-kit.js';` (`primitives/` goes `28 -> 30`)
3. `export * from './primitives/subtitle-track.js';`
4. `export * from './audio/ambient-score.js';` (`audio/` goes `9 -> 10`)

- Update `test/index.barrel.test.js`:
  - `moduleCount`: `57 -> 61`
  - `visited.size >= 62`
  - Required symbol smoke checks: `'AssetRegistry'`, `'ASSET_CATEGORIES'`, `'validateAssetManifest'`, `'loadAssetManifest'`, `'createDefaultAssetRegistry'`, `'EditorialKit'`, `'EditorialCallout'`, `'LowerThird'`, `'CitationBadge'`, `'SourceWatermark'`, `'SvgIcon'`, `'parseSvgIcon'`, `'loadSvgIcon'`, `'SubtitleTrack'`, `'parseSrt'`, `'formatSrt'`, `'parseVtt'`, `'formatVtt'`, `'AMBIENT_SCORE_PRESETS'`, `'AmbientScore'`, `'generateAmbientScoreSamples'`, `'validateAmbientScoreRecipe'`, `'estimateVoiceoverDuration'`, `'computeVoiceoverWordCues'`, `'autoSlackVoiceoverSchedule'`, `'alignBeatDurations'`, `'DOMAIN_PRESETS'`, `'scoreRetentionPacing'`.

#### 4.3.2 `VisualAuditor` (`src/qa/visual-auditor.js`), `headless-renderer.js` & `studio/server.js`
- `TEXT_CONTRAST_TYPES`: add `'EditorialCallout'`, `'LowerThird'`, `'CitationBadge'`, `'SourceWatermark'`, `'SubtitleTrack'`.
- `SAFE_MARGIN_ERROR_TYPES`: add `'EditorialCallout'`, `'LowerThird'`, `'CitationBadge'`, `'SourceWatermark'`, `'SubtitleTrack'`, `'SvgIcon'`.
- `CANVAS_TEXT_TYPES`: add `'EditorialCallout'`, `'LowerThird'`, `'CitationBadge'`, `'SourceWatermark'`, `'SubtitleTrack'`.
- `collectNodeChromaticColors(node)`: register:
  - `EditorialCallout`: `accentColor`, `bgColor`, `borderColor`, `dividerColor`, `textColor`, `titleColor`, `kickerColor`
  - `LowerThird`: `accentColor`, `bgColor`, `borderColor`, `nameColor`, `roleColor`
  - `CitationBadge`: `accentColor`, `bgColor`, `borderColor`, `textColor`, `mutedColor`
  - `SourceWatermark`: `color`
  - `SubtitleTrack`: `color`, `activeWordColor`, `bgColor`, `borderColor`
  - `SvgIcon`: `color`, `fill`
  - `GeoMap2D`: add `riverStroke`, `cityColor` alongside existing land/route/marker colors.
- `buildSceneObjectWrapperSource(sceneObj)`: add imports & destructuring for `src/core/asset-registry.js`, `src/primitives/editorial-kit.js`, `src/primitives/subtitle-track.js`, `src/audio/ambient-score.js`.
- `headless-renderer.js` & `studio/server.js` & `visual-auditor.js`:
  - `isDynamicNode(node)`: add `'SubtitleTrack'` (also sets `isTimeDependent = true`), `'SvgIcon'` when `drawProgress < 1` or animated, and `'EditorialCallout'` / `'LowerThird'` / `'CitationBadge'` when `revealProgress` is tweened.
  - Add `.srt` (`text/plain; charset=utf-8`) and `.vtt` (`text/vtt; charset=utf-8`) to `MIME_TYPES`, `CACHE_ASSET_EXTS`, and `DATA_EXTS` (`'.json'`, `'.geojson'`, `'.srt'`, `'.vtt'`) relative-path rewriting/serving.
  - Bump `computeSceneCacheKey()` `engineVersion: 'w5-m4'`.

---

## 5. Error Handling Matrix & Loud Failure Contracts

| Module / API | Invalid Input / Condition | Exact Thrown Error / Barrier |
|---|---|---|
| `AssetRegistry` / `validateAssetManifest` | Non-object manifest, `version !== 1`, duplicate `id`, traversal (`..`), `http(s)://` URL | `TypeError` / `RangeError` / `Error` |
| `AssetRegistry.registerWithRenderGate` / `verifyAsset` | Missing offline file, byte count mismatch, SHA-256 mismatch | `RenderGate.cancelRender(Error)` / rejected `Promise<Error>` |
| `SvgIcon` / `EditorialKit` | Remote `src`, negative `size`, `drawProgress` outside `[0, 1]`, missing icon file | `TypeError` / `RangeError` / `Error` via `RenderGate` |
| `GeoMap2D.fitBounds` | Empty feature/point list (without fallback), non-finite coords, `minSpanDeg <= 0` | `RangeError` / `TypeError` (zero `NaN`s on valid single-point bounds!) |
| `AmbientScore` / `generateAmbientScoreSamples` | Unknown `preset` or `scale`, `durationSec <= 0`, `bpm` out of `[40, 180]`, `rootHz` out of `[32, 440]` | `RangeError` / `TypeError` |
| `parseSrt` / `parseVtt` / `SubtitleTrack` | Non-string input, missing `WEBVTT` header in `parseVtt`, malformed timestamp or `end < start` | `TypeError` / `SyntaxError` / `RangeError` |
| `autoSlackVoiceoverSchedule` | Non-iterable beats/tracks, negative `gapSec` or `toleranceSec` | `TypeError` / `RangeError` |
| `resolveFontFamily` / `TYPOGRAPHY` | Any reference to `Georgia` | Stripped silently by `resolveFontFamily()`, banned by unit tests |

---

## 6. Verification & Integration Test Plan (`test/w5m4.integration.test.js` + Real Chrome CDP)

All `W5-M4` implementation PRs MUST pass the following non-negotiable verification suite:

1. **Asset Manifest & Vietnamese Font NFC Verification (`src/assets/manifest-verifier.js`):**
   - `verifyAssetManifestDisk(REPO_ROOT)` passes 100% (`0` missing, `0` SHA-256 mismatches across `>= 72` icons, bundled WOFF2 fonts, high-res archival PNG plates, and multi-tier GeoJSON maps).
   - `verifyFontVietnameseNfcCoverage()` confirms all 134 Vietnamese NFC characters + `₫` are covered by bundled `Newsreader` (`editorialSerif`) and `Playpen Sans` (`sketch`) WOFF2 subsets, with `0` occurrences of `Georgia` across `src/` and `assets/`.
2. **Barrel & Browser-Safety Check (`test/index.barrel.test.js`):**
   - `moduleCount === 61`, `visited.size >= 62`, zero static `node:*`, `src/render/*`, `src/studio/*`, `Math.random()`, or `Georgia`.
3. **Unit & Contract Tests (`test/w5m4.integration.test.js` + module unit tests):**
   - `AssetRegistry` rejects remote URLs, fails loudly via `RenderGate.cancelRender` on tampered SHA-256 or missing files.
   - `GeoMap2D.fitBounds()` frames Vietnam provinces/rivers/cities and degenerates (single point, identical lon/lat) with `maxLon > minLon`, `maxLat > minLat`, and `0` `NaN`s.
   - `AmbientScore` deterministic PCM hash (`seed` invariance), `OfflineMixer` vs `WebAudioPlayer` sample-level + ducking parity, and `OfflineMixer` `{ mastering: true }` achieves `-14.0 LUFS` (`±0.2 LU`) and `<= -1.0 dBTP`.
   - `parseSrt`/`formatSrt` & `parseVtt`/`formatVtt` round-trip NFC Vietnamese cues + word timestamps cleanly; `SubtitleTrack` seeks `0 -> 600 -> 90 -> 600` bit-identically.
   - `EditorialKit` (`EditorialCallout`, `LowerThird`, `CitationBadge`, `SourceWatermark`, `SvgIcon`) passes `getLocalBounds()`, `getAuditSubBounds()`, `VisualAuditor.auditSceneGeometry()`, and `ExcalidrawCodec` Mode 2 round-trip (`< 0.05px` delta).
   - `autoSlackVoiceoverSchedule` / `alignBeatDurations` resolves synthetic `2.6×` Vietnamese narration overflow with `validateVoiceoverSchedule({ strict: true })` passing afterward, while leaving already-valid manual schedules untouched.
   - `Director v3` + `scoreRetentionPacing()` produces valid, audited multi-domain scenes without breaking Wave 1–4 Director tests.
4. **Real Headless Chrome CDP & FFmpeg Verification:**
   - Render a multi-track `W5-M4` verification scene (featuring `Newsreader` `EditorialCallout`, `Playpen Sans` sketch annotation, `SvgIcon`, high-res `ArchivalMedia`, `GeoMap2D.fitBounds()` Vietnam map, `SubtitleTrack`, and `AmbientScore` + `VoiceoverAdapter`) via `node bin/fremion.js render ...` and `node bin/fremion.js audit ... --mp4 ...`.
   - Verify `document.fonts` loads `Newsreader` & `Playpen Sans` cleanly in Chrome (`0` network requests, `0` console errors), `VisualAuditor` Pass 1 + Pass 2 pass with `0` errors (`>= 4.5:1` contrast, `>= 60%` negative space, `<= 2` accents), `ffprobe` confirms `1920x1080` `60fps` + `-14.0 LUFS` audio track, and `npm run test:e2e` passes 100%.

---

## 7. R5 Anti-Bloat Gate Verification (`G1`–`G6`)

| Gate | `W5-M4` Compliance |
|---|---|
| **G1. Core Contract Purity** | Preserves `Composition.evaluate(frame, ctx)`, `Node` bounds/snapshot contracts, `AudioEventGraph` schema (additive `ambientScores`), `ExcalidrawCodec`, and `VoiceoverAdapter`. |
| **G2. Zero Heavy Dependencies** | Pure JS ESM + bundled MIT/OFL offline fonts/SVGs/GeoJSON/PNGs only; Node-only SHA-256 disk verifier isolated in `src/assets/manifest-verifier.js` outside `src/index.js`. Zero WebGL, Python, TeXLive, or network calls. |
| **G3. Seek-Invariance Determinism** | `SubtitleTrack`, `SvgIcon` `drawProgress`, `EditorialKit` `revealProgress`, `GeoMap2D.fitBounds()`, and `Mulberry32`-seeded `AmbientScore` are 100% deterministic from integer `frame` / seed. |
| **G4. Visual QA Compliance** | All new primitives implement `getLocalBounds()`, `getAnalyticalBounds()`, `getAuditSubBounds()`, register in `VisualAuditor` type/color tables, enforce `#060608` + `<= 2` accents + `>= 4.5:1` contrast + `>= 60%` negative space. |
| **G5. Audio & Bilingual Support** | Full Vietnamese NFC coverage verified for `Newsreader` & `Playpen Sans` (zero `Caveat`, zero `Georgia`); `AmbientScore` parity across `OfflineMixer` & `WebAudioPlayer`; `autoSlackVoiceoverSchedule` prevents beat collisions. |
| **G6. Non-Goal Justification** | No NLE multi-track UI, no DAW/VST plugin host, no remote CDN asset fetching, no external scraper, no bouncing karaoke captions—every asset and synthesizer directly powers deterministic AI-directed educational explainers. |
