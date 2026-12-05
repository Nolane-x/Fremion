# ADR-007: `GeoMap2D` + `ArchivalMedia` + Offline `assets/` Cartography & Documentary Plates

**Status:** Accepted  
**Wave:** Wave 3 (Multi-Domain Thin Composition & Offline Assets — History & Documentary)  
**Target File(s):** `src/primitives/geo-map-2d.js`, `src/primitives/archival-media.js`, `assets/maps/`, `assets/archival/`  
**Dependencies:**
- Wave 1 Core & Primitives: `src/core/node.js` (`Node`), `src/core/palette.js` (`PALETTE`, `TYPOGRAPHY`), `src/core/easing.js` (`clamp`, `lerp`, `resolveEasing`), `src/primitives/vector-path.js` (`VectorPath`), `src/primitives/text-node.js` (`normalizeNfc`, `resolveFontFamily`), `src/primitives/timeline-ruler.js` (`TimelineRuler`), `src/primitives/archival-media.js` (`ArchivalMedia`, `applyBt709Grayscale`)
- Audio & Cross-Cutting: `src/audio/foley.js` (`FOLEY_PRESETS`), `src/index.js`, `test/index.barrel.test.js`, `src/studio/server.js`, `src/render/headless-renderer.js`, `src/qa/visual-auditor.js`, `src/bridge/excalidraw-codec.js`

---

## 1. Context & Problem Statement

History and Documentary explainers require monochrome historical cartography (`GeoMap2D`: simplified borders, highlighted regions, great-circle/trade/migration route animations via `VectorPath.subcurve`, city markers), desaturated vignette documentary plates (`ArchivalMedia`), and era progression anchored by `TimelineRuler`. Per R3.2 and Constitutional Law 6 (`G2`), all map border data and archival images MUST be bundled locally inside `assets/maps/` and `assets/archival/` so rendering, auditing, and testing execute with **zero network calls**. Furthermore, verification of Wave 1 `src/studio/server.js`, `src/render/headless-renderer.js`, and `src/qa/visual-auditor.js` uncovered concrete `.geojson` MIME and `DATA_EXTS` string-rewriting gaps that must be resolved in lockstep.

---

## 2. Comparative Architectural Analysis (Remotion vs. Manim vs. Alan Becker vs. Fremion)

| Dimension | Remotion | Manim | Alan Becker Animation | **Fremion `GeoMap2D` + `ArchivalMedia` Decision** |
|---|---|---|---|---|
| **Map Data & Offline Integrity** | Mapbox GL / Leaflet / CDN GeoJSON fetches (fails offline, non-deterministic tile loads). | Manual static SVG import (`SVGMobject`) lacking geographic projection math. | Crisp hand-drawn border silhouettes with bold route traces. | **ADOPT** bundled simplified GeoJSON/JSON/SVG fixtures in `assets/maps/` + pure-JS Equirectangular/Mercator projections; **REJECT** Mapbox/CDNs/network fetches (`G2`, `G3`). |
| **Route Animation** | CSS `stroke-dashoffset` (breaks across clipped multi-segment polygons). | `Create()` / `ShowPassingFlash` on `VMobject`. | Dynamic glowing arc paths between landmarks. | **ADOPT** Spherical SLERP great-circle waypoints + `VectorPath.subcurve(0, routeProgress)` with antimeridian discontinuity splitting. |
| **Archival Plates** | DOM `<img>` + CSS `filter: grayscale()` (inconsistent readback). | `ImageMobject` lacking BT.709 vignette fade. | High-contrast dark plates blending into void. | **ADOPT** Existing `ArchivalMedia` (`applyBt709Grayscale`, radial `#060608` vignette, deterministic Ken Burns) enhanced with SVG dimension probing & optional `strictAsset` guard. |

**Rationale:** Pure-JS Equirectangular/Mercator projection over compact `assets/maps/*.geojson` (`~5-25 KB`) renders bit-identically in headless Node tests, Browser Studio, VisualAuditor, and Chrome CDP MP4 export with zero external GIS libraries or network latency.

---

## 3. Exact API, Offline Assets & Option Contracts

### 3.1 Bundled Offline Assets (`assets/maps/` & `assets/archival/`)
Created in M3 with zero third-party copyright restrictions and zero external network dependencies:
1. `assets/maps/world-simplified.geojson`: Simplified GeoJSON `FeatureCollection` (`Polygon`/`MultiPolygon` continents & major regions, coordinates rounded to `0.1°`–`0.5°`, `< 30 KB`).
2. `assets/maps/eurasia-silk-road.geojson`: Regional Eurasia/Silk Road GeoJSON `FeatureCollection` supporting trade/migration routes and Vietnamese/bilingual documentary scenes.
3. `assets/archival/portrait-scholar-01.png` & `assets/archival/archival-grid-plate.png`: Deterministic, high-contrast procedural grayscale archival portrait/plate PNG fixtures (`512x640` / `640x480`) bundled offline for `ArchivalMedia` (`applyBt709Grayscale` + `#060608` radial vignette).

### 3.2 `src/primitives/geo-map-2d.js` Exports & Constructor Contract
```js
export const MAP_PROJECTIONS = Object.freeze(['equirectangular', 'mercator']);

export class GeoMap2D extends Node { ... }
export function projectGeoCoord(lon, lat, opts = {}) { ... }
export function unprojectGeoCoord(px, py, opts = {}) { ... }
export function greatCircleWaypoints(p0, p1, segments = 24) { ... }
```
**`new GeoMap2D(opts = {})`:** Inherits standard `Node` options (`idPrefix: 'geomap'`).

| Option | Type | Default | Description |
|---|---|---|---|
| `width` / `height` | `number` / `number` | `1120` / `560` | Map viewport dimensions (px, `> 0`). |
| `projection` | `'equirectangular' \| 'mercator'` | `'equirectangular'` | Projection formula (throws `RangeError` if unknown). |
| `bounds` | `{ minLon, maxLon, minLat, maxLat }` | `{ minLon: -180, maxLon: 180, minLat: -70, maxLat: 80 }` | Geographic bounding window (`maxLon > minLon`, `maxLat > minLat`; Mercator clamps lat to `±85.05112878°`). |
| `data` | `object \| null` | `null` | Inline GeoJSON (`FeatureCollection`/`Feature`/`Geometry`), simplified `{ regions }`, or `{ svgPaths }`. |
| `src` | `string \| null` | `null` | Local path to bundled `.geojson` / `.json` / `.svg` (e.g., `'../../assets/maps/world-simplified.geojson'`). **Rejects `http://` / `https://` URLs loudly!** |
| `renderGate` | `RenderGate \| null` | `null` | Awaits local asset fetch/parse before frame `0` capture; missing/corrupt files invoke `renderGate.cancelRender(err)`. |
| `bgColor` | `string \| null` | `PALETTE.bgElevated` | Map ocean/plate background (`#101014` or `null` transparent). |
| `landFill` | `string` | `PALETTE.bgSubtle` | Landmass polygon fill (`#17171D`). |
| `landStroke` | `string` | `PALETTE.inkDim` | Coastline/border stroke (`#52525B`). |
| `strokeWidth` | `number` | `1.2` | Coastline stroke width (px). |
| `highlightRegions` | `Array<string>` | `[]` | Feature `id` or `properties.name` entries highlighted with `highlightFill` & `highlightStroke`. |
| `highlightFill` | `string` | `'rgba(234, 179, 8, 0.16)'` | Highlighted region wash. |
| `highlightStroke` | `string` | `PALETTE.accentAmber` | Highlighted region border (`#EAB308`). |
| `graticule` | `boolean` | `false` | Draw subtle lon/lat grid lines. |
| `graticuleStep` | `number` | `30` | Degrees between graticule lines (`> 0`). |
| `graticuleColor` | `string` | `PALETTE.inkFaint` | Graticule line color (`#27272A`). |
| `routeColor` | `string` | `PALETTE.accentAmber` | Default animated route stroke (`#EAB308`). |
| `secondaryRouteColor` | `string` | `PALETTE.accentSlate` | Secondary route accent (`#60A5FA`). |
| `borderColor` | `string` | `PALETTE.inkFaint` | Outer map frame border (`#27272A`). |
| `borderWidth` | `number` | `1` | Outer border width (px). |
| `drawProgress` | `number` | `1` | Animatable `[0, 1]` coastline reveal. |
| `routeProgress` | `number` | `1` | Animatable `[0, 1]` progressive `VectorPath.subcurve` draw across routes. |
| `routes` | `Array<RouteSpec>` | `[]` | `[{ id?, points: [{ lon, lat }], geodesic?: true, color?, strokeWidth?: 2.5, drawProgress?, showHead?: true, label? }]`. |
| `markers` | `Array<MarkerSpec>` | `[]` | `[{ id?, lon, lat, label?, color?: PALETTE.inkPure, radius?: 4 }]` (`label` normalized via `.normalize('NFC')`). |
| `fontFamily` | `string` | `'sans'` | Resolved via `resolveFontFamily()` (zero `Georgia`). |
| `fontSize` | `number` | `15` | Marker/route label font size (px). |

**Public Methods on `GeoMap2D`:**
- `project(lon, lat) -> { x, y }` & `unproject(px, py) -> { lon, lat }`
- `addRoute(routeOpts) -> VectorPath`
- `addMarker(markerOpts) -> this`
- `whenReady() -> Promise<this>` & `registerWithRenderGate(renderGate) -> this`
- `animateRoute(timeline, routeIdOrIndex, opts = {}) -> Timeline` (validates `opts.ease` via `resolveEasing()`, animates `routeProgress` with `'whoosh'`/`'chime'` SFX)
- `getLocalBounds() -> { x: -width/2, y: -height/2, width, height }`, `draw(ctx, t, stage)`

### 3.3 Backward-Compatible `ArchivalMedia` Enhancements (`src/primitives/archival-media.js`)
Verified against `src/primitives/archival-media.js:95-285` and `test/primitives.archival-media.test.js:112-113`:
1. Extend `readDimensionsSyncFromSrc()` (`lines 95-145`) to parse SVG `width` / `height` / `viewBox` attributes for `.svg` files and `data:image/svg+xml` URLs alongside PNG IHDR and JPEG SOF.
2. Add optional `strictOffline = false` (rejects `http://`/`https://` URLs when `true`) and optional `strictAsset = false` (when `true`, Node `whenReady()`/`registerWithRenderGate()` checks local file readability via `process.getBuiltinModule('node:fs')` and rejects/cancels `RenderGate` loudly if missing—while preserving existing `test/primitives.archival-media.test.js:112` default non-throwing behavior when `strictAsset` is omitted!).

---

## 4. Exact Coordinate, Analytical Math & Bounds Specifications

1. **Equirectangular Projection:**
   $$x = \left(\frac{\lambda - \lambda_{\min}}{\lambda_{\max} - \lambda_{\min}} - 0.5\right) W, \qquad y = \left(0.5 - \frac{\varphi - \varphi_{\min}}{\varphi_{\max} - \varphi_{\min}}\right) H$$
2. **Mercator Projection (Pole-Safe $\varphi_c = \operatorname{clamp}(\varphi, -85.05112878, +85.05112878)$):**
   $$\psi(\varphi) = \ln\!\left(\tan\!\left(\frac{\pi}{4} + \frac{\varphi_c \pi}{360}\right)\right)$$
   $$x = \left(\frac{\lambda - \lambda_{\min}}{\lambda_{\max} - \lambda_{\min}} - 0.5\right) W, \qquad y = \left(0.5 - \frac{\psi(\varphi) - \psi(\varphi_{\min})}{\psi(\varphi_{\max}) - \psi(\varphi_{\min})}\right) H$$
3. **Great-Circle Spherical SLERP (`greatCircleWaypoints`):**
   Convert $(\lambda_i, \varphi_i)$ in radians to unit 3D sphere vectors $\hat{u}_i = (\cos\varphi_i\cos\lambda_i,\; \cos\varphi_i\sin\lambda_i,\; \sin\varphi_i)$. With $\Omega = \arccos(\operatorname{clamp}(\hat{u}_0 \cdot \hat{u}_1, -1, 1))$ and antipodal orthogonal unit axis $\hat{a} = \operatorname{normalize}(\hat{u}_0 \times \hat{e})$ where $\hat{e} = (|\hat{u}_{0,x}| < 0.9) \;?\; (1, 0, 0) : (0, 1, 0)$:
   $$\hat{u}(t) = \begin{cases} \operatorname{normalize}(\operatorname{lerp}(\hat{u}_0, \hat{u}_1, t)), & \Omega < 10^{-6} \\ \cos(t\pi)\hat{u}_0 + \sin(t\pi)\hat{a}, & \pi - \Omega < 10^{-6} \\ \dfrac{\sin((1 - t)\Omega)\hat{u}_0 + \sin(t\Omega)\hat{u}_1}{\sin\Omega}, & \text{otherwise} \end{cases}$$
   Guarantees $\|\hat{u}(t)\| \equiv 1$ across coincident and antipodal routes alike. Convert $\hat{u}(t) = (u_x, u_y, u_z)$ back to $(\lambda = \operatorname{atan2}(u_y, u_x),\; \varphi = \arcsin(\operatorname{clamp}(u_z, -1, 1)))$ in degrees. Consecutive points with $|\Delta\lambda| > 180^\circ$ split into separate `VectorPath` sub-paths so routes never draw across the full map canvas at the antimeridian.
4. **Route Curve Rendering:**
   Projected waypoints compile into smooth Catmull-Rom cubic `VectorPath` segments and draw progressively using `routePath.subcurve(0, clamp(route.drawProgress ?? this.routeProgress, 0, 1))`.
5. **Exact Bounds (`getLocalBounds()`):**
   `{ x: -this.width * 0.5, y: -this.height * 0.5, width: this.width, height: this.height }` (drawn geometry clipped inside viewport rect), with `getWorldBounds()` / `getScreenBounds()` inheriting `Node` affine projection.

---

## 5. Edge Cases & Loud Error Conditions

- `RangeError`: unknown `projection`, `width <= 0`, `height <= 0`, `bounds.maxLon <= bounds.minLon`, `bounds.maxLat <= bounds.minLat`, `graticuleStep <= 0`, non-finite `lon`/`lat`.
- `Error`: remote `http://` or `https://` `src` passed to `GeoMap2D` (`'GeoMap2D forbids remote network fetches; bundle map under assets/maps/'`); missing or malformed local `.geojson`/`.json` asset (cancels `RenderGate` and rejects `whenReady()`); unknown easing string in `animateRoute` (`resolveEasing()`).
- **Browser-Safe Node Loading:** In Node runtime (`typeof fetch === 'undefined'` or filesystem path), `GeoMap2D` uses `process.getBuiltinModule?.('node:fs')` (zero static `node:*` imports!) so `test/index.barrel.test.js` browser-safety passes 100%.

---

## 6. `VisualAuditor`, `ExcalidrawCodec`, Serving & Barrel Compatibility Notes

- **Barrel (`src/index.js`, `test/index.barrel.test.js`):** Add `export * from './primitives/geo-map-2d.js';`; update module count (`32 -> 36`).
- **Offline `.geojson` / `.json` Asset Serving & Rewriting (Critical Cross-Cutting Fix):**
  1. `src/studio/server.js`: Add `'.geojson': 'application/geo+json; charset=utf-8'` to `MIME_TYPES` (`lines 35-57`); add `const DATA_EXTS = new Set(['.json', '.geojson']);` alongside `IMAGE_EXTS` (`line 32`); include `DATA_EXTS.has(ext)` in `rewriteStringValue()` (`lines 291, 301`) and `/__scene_dir/` (`line 748`).
  2. `src/render/headless-renderer.js`: Add `'.geojson': 'application/geo+json; charset=utf-8'` to `MIME_TYPES` (`lines 33-51`); add `DATA_EXTS` (`'.json'`, `'.geojson'`) to `rewriteSceneModuleSource()` (`line 354`).
  3. `src/qa/visual-auditor.js`: Add `'.geojson': 'application/geo+json; charset=utf-8'` to `MIME` (`lines 1964-1977`); update `rewriteSceneImportsForHttp()` (`lines 1294-1323`) to rewrite `file:///.../assets/...` -> `/assets/...` and relative `./` / `../` asset/data paths.
- **`VisualAuditor` (`src/qa/visual-auditor.js`):**
  - Add `'GeoMap2D'` to `SAFE_MARGIN_ERROR_TYPES` and `CANVAS_TEXT_TYPES`.
  - Add `else if (type === 'GeoMap2D')` branch in `collectNodeChromaticColors` inspecting `bgColor`, `landFill`, `landStroke`, `highlightFill`, `highlightStroke`, `routeColor`, `secondaryRouteColor`, `borderColor`, and per-route/marker colors.
  - Add import + destructuring in `buildSceneObjectWrapperSource` (`lines 1333-1387`).
- **`ExcalidrawCodec` (`src/bridge/excalidraw-codec.js`):**
  - Export `GeoMap2D` as atomic composite (`customData.fremion = { nodeType: 'GeoMap2D', props: { width, height, projection, bounds, src, highlightRegions, routes, markers, ... } }`) and emit `new GeoMap2D(...)` in `generateSceneModule`.

---

## 7. Verification Checklist (Constitutional Laws & R5 Entry Gates)

- [x] **Law 1 / G3 (Determinism & Seek-Invariance):** Pure projection formulas, deterministic SLERP & `VectorPath.subcurve`, zero `Math.random()`, zero `dt` state; `0 -> 500 -> 120 -> 500` seek-invariant.
- [x] **Law 2 (Zero Hollow Shells):** Rejects remote URLs, unknown projections, bad bounds, and missing local map/image assets via `RenderGate.cancelRender()`.
- [x] **Law 3 / G4 (Obsidian Editorial & Visual QA):** `#101014`/`#17171D`/`#52525B` monochrome cartography + `#EAB308`/`#60A5FA` surgical accents (`<= 2`); BT.709 grayscale vignette plates; exact `getLocalBounds()`.
- [x] **Law 4 / G5 (Vietnamese NFC, Zero `Georgia`, KaTeX):** `.normalize('NFC')` on all marker/route/era labels; `resolveFontFamily()` strips `Georgia`; pairs cleanly with `TimelineRuler`.
- [x] **Law 5 / G5 (Motion-Coupled Audio):** `animateRoute` binds `'whoosh'`/`'chime'` SFX cues on `Timeline`.
- [x] **Law 6 / G1, G2, G6 (Thin, Browser-Safe, Domain-Native):** Zero network calls, bundled `assets/maps/` + `assets/archival/`, zero static `node:*` imports, zero external GIS libraries.
