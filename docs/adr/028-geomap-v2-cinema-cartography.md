# ADR-028: Cinema-Grade `GeoMap2D` v2 Cartography Engine (`W7-M3`)

- **Status:** Accepted
- **Date:** 2026-12-13
- **Wave:** Wave 7 (Milestone 3)
- **Authors:** Fremion Core Team
- **Related:** `ADR-007`, `ADR-018`, `ADR-026`, `ADR-027`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Wave 7 Milestone 2 (`ADR-027`) replaced Fremion's coarse schematic maps with real Public Domain Natural Earth coastlines (`world-countries-110m.topojson`, `world-countries-50m.topojson`) and a high-detail Vietnam Sovereignty Atlas (`vietnam-sovereignty-hd.topojson`). However, `GeoMap2D` v1 still exhibited five production limitations for documentary and educational explainers:

1. **Limited Planar Projections:** Only `equirectangular` and `mercator` were supported—neither suited for editorial global storytelling (distorted polar scale) or 3D rotating Earth reveals.
2. **Straight-Segment Graticules & Unbounded Caches:** Graticules drew 2-point straight lines that broke on curved projections; `_featurePathsCache` and `_routeCache` grew unboundedly during animated viewport pans/zooms, risking OOM over long timelines; and every landmass polygon allocated per-edge cubic Bézier `VectorPath` objects even at `drawProgress === 1`.
3. **Polygon Hole & Antimeridian Fill Artifacts:** Multi-ring polygons (enclaves/lakes) filled with default `'nonzero'` instead of `'evenodd'`, and unsplit antimeridian-crossing rings could produce cross-viewport fill chords.
4. **Macro-Scale Archipelago Readability & Label Collisions:** On national Vietnam maps, **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa** span wide maritime zones whose individual named islands (Đảo Phú Lâm, Đảo Hoàng Sa, Đảo Tri Tôn, Đảo Linh Côn; Đảo Trường Sa Lớn, Đảo Song Tử Tây, Đảo Nam Yết, Đảo Sinh Tồn, Đảo An Bang, Đảo Sơn Ca) require dedicated zoomed inset panels to read cleanly; meanwhile naive vertex-average centroids could place polygon labels in water on C/S-shaped landmasses and collide with adjacent labels.
5. **Missing Cartographic Chrome, Camera Flight & Chromatic Accounting:** `GeoMap2D` lacked opt-in scale bars, compass roses, graticule tick labels, choropleth `featureStyles`, deterministic `flyTo()` / `rotateGlobe()` helpers, and `VisualAuditor` did not account for `marker.ringColor`, `featureStyles`, or `insets` chromatic hues.

---

## Decision

### 1. Editorial Cartographic Projections Module (`src/primitives/geo-projections.js`)
- Add a 100% browser-safe, zero-dependency pure-JS ESM module re-exported from `src/index.js` (`68` modules across `src/{core,sim,primitives,audio,bridge,director,qa}`, `>= 69` files in the static dependency graph) and `src/primitives/geo-map-2d.js`.
- Implement **5 canonical projections** (`MAP_PROJECTIONS`) and reject unknown names loudly via `RangeError`:
  1. `'equirectangular'` — 100% backwards-compatible Plate Carrée.
  2. `'mercator'` — 100% backwards-compatible Web Mercator with `±85.05112878°` pole clamping.
  3. `'naturalEarth'` — Tom Patterson Natural Earth I polynomial forward (Šavrič et al. 2011) + safeguarded Newton-Raphson inverse (`< 1e-6` deg round-trip accuracy, zero NaNs across `[-180..180, -90..90]`).
  4. `'equalEarth'` — Šavrič et al. (2018) Equal Earth forward + safeguarded Newton-Raphson inverse (`< 1e-6` deg round-trip accuracy).
  5. `'orthographic'` — 3D rotating spherical globe parameterized by `{ centerLon, centerLat, roll, globeScale }` with hemisphere visibility check (`cosC >= 0`), exact horizon-limb clipping (`clipOrthographicPolyline`, `clipOrthographicRing`) that traces back-hemisphere crossings along the circular horizon rim with zero interior chord artifacts, and `unprojectGeoCoord` returning `null` outside the unit disc.
- Export deterministic `haversineDistanceKm(p0, p1)` and `buildProjectionBoundary(opts)`.

### 2. Cinema-Grade `GeoMap2D` v2 Renderer (`src/primitives/geo-map-2d.js`)
- **Curved Graticules & Globe/Map Boundary Rim:** Sample meridians and parallels along `3°–4°` arc steps (never 2-point straight lines), clip to the curved boundary on `naturalEarth`/`equalEarth` and circular disc on `orthographic`, fill a subtle monochrome Obsidian ocean disc/lobe (`oceanFill`), and stroke a crisp editorial horizon/boundary rim (`rimColor`, `rimWidth`).
- **True Polygon Holes (`evenodd`) & Antimeridian Ring Splitting:** Fill multi-ring polygons with `'evenodd'` (both native `Path2D` and fallback Canvas2D / `VectorPath`), and split any antimeridian-crossing ring at `±180°` with interpolated crossing latitudes so zero fill chords cross the viewport.
- **Fast Polyline / `Path2D` Renderer & Bounded LRU Viewport Cache:**
  - Replace unbounded caches with a single LRU `this._viewportCache` bounded to `<= 4` viewports (`maxViewportCacheEntries`, default `4`), guaranteeing `O(1)` memory across 3,600-frame `flyTo()` and rotating globe sequences.
  - When `drawProgress >= 0.9999` on `geo` features, compile once per viewport with a hoisted fast projector closure and render directly via cached native `Path2D` (Chrome Skia) or fast polyline Canvas2D calls (Node/mock), skipping per-edge cubic Bézier `VectorPath` allocation while preserving `VectorPath.subcurve` animated draw-on for `drawProgress < 1` and SVG maps.
- **Zoomed Inset Map Panels (`insets` & `createVietnamSovereigntyInsets()`):**
  - Support framed Obsidian inset panels (`{ id, title, badge, bounds, rect | position, width, height, layers, highlightRegions, showArchipelagoBounds, showArchipelagoLabels, showIslandLabels, islandLabelIds, maxIslandLabels, graticule, graticuleStep, connector, borderColor, bgColor }`) with optional dashed connector lines to the main map's archipelago box, NFC title header, priority island double-dot markers, and collision-free island labels.
  - Export `createVietnamSovereigntyInsets(opts)` returning ready-to-use **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa** editorial inset specs highlighting Đảo Phú Lâm, Đảo Hoàng Sa, Đảo Tri Tôn, Đảo Linh Côn, Đảo Trường Sa Lớn, Đảo Song Tử Tây, Đảo Nam Yết, Đảo Sinh Tồn, Đảo An Bang, and Đảo Sơn Ca.
  - Multiply every inset fill, stroke, connector, graticule, dot, header, and label opacity by `baseAlpha = ctx.globalAlpha`.
- **Choropleth `featureStyles` & Collision-Free Visual-Centroid Labels:**
  - Support `featureStyles: { [idOrCode]: { fill, stroke, strokeWidth, opacity, label } }`.
  - Export `computePolygonVisualCentroid(rings, precision)` implementing deterministic quadtree Pole-of-Inaccessibility (`polylabel`) so polygon labels always land strictly inside C-shaped, S-shaped, and holed landmasses.
  - Apply deterministic greedy AABB collision avoidance across city, polygon, island, and graticule tick labels while reserving inset panel rectangles, scale bar, compass rose, and archipelago frames.
- **Opt-in Cartographic Chrome:**
  - `showScaleBar`: Haversine km scale bar snapped to nice `1-2-5` steps at viewport center.
  - `showCompassRose`: minimalist Obsidian `N` compass mark rotated by `-roll` on `orthographic`.
  - `showGraticuleLabels`: `105°E`, `15°N` coordinate ticks along frame/equator edges.
- **Deterministic Seek-Invariant `flyTo()` & `rotateGlobe()`:**
  - Interpolate `bounds` (geometric span + center lerp) or `centerLon`/`centerLat`/`roll` on `Timeline` with loud easing/foley validation, optional `whoosh`/`tick` SFX cues, chained-action support, `captureInitialState()` / `resetToInitialState()` fidelity, and bit-identical seek invariance (`0 -> 500 -> 120 -> 500 -> 120`).

### 3. `VisualAuditor` Chromatic Accounting & Inline Wrapper Parity (`src/qa/visual-auditor.js`)
- Update `collectNodeChromaticColors()` for `GeoMap2D` to account for `marker.ringColor` (when `marker.highlight === true`), active `featureStyles` (`fill`/`stroke`), and visible `insets` (`borderColor`/`highlightStroke`/`archipelagoStroke`/`connector.color`).
- Wire `geo-projections.js` exports and `createVietnamSovereigntyInsets` / `computePolygonVisualCentroid` into `buildSceneObjectWrapperSource()`.

### 4. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero breaking changes to `Node`, `Stage`, `Timeline`, `GeoMap2D`, or `VisualAuditor` contracts; `equirectangular` and `mercator` projection math remains 100% bit-compatible.
- **G2 (Zero Heavy Dependencies):** Pure JS ESM Canvas2D + `Path2D`; zero WebGL, Three.js, D3, Leaflet, or external network requests.
- **G3 (Seek-Invariance Determinism):** Zero `Math.random()` / `Date.now()`; bit-identical seek invariance on `flyTo()` and `rotateGlobe()` with bounded `O(1)` LRU viewport cache.
- **G4 (Visual QA Compliance):** Preserves `#060608` Obsidian palette, `baseAlpha` opacity multiplication, monochrome ocean/chrome defaults, and full `VisualAuditor` chromatic accounting.
- **G5 (Audio & Bilingual Support):** Motion-coupled `whoosh`/`tick` foley cues on `flyTo()`/`rotateGlobe()`; 100% NFC-normalized Vietnamese labels across regions, cities, Hoàng Sa & Trường Sa insets.
- **G6 (Non-Goal Justification):** Strictly offline cinema-grade educational cartography; zero GIS server, tile streaming, or 3D engine bloat.

---

## Consequences

- **Positive:** Documentary and educational explainers gain 3D rotating Earth globes, distortion-balanced Natural Earth / Equal Earth world maps, choropleth thematic shading, collision-free interior labeling, cartographic chrome, smooth seek-invariant camera flights, dedicated zoomed **Quần đảo Hoàng Sa** & **Quần đảo Trường Sa** sovereignty insets, and fast `< 35ms` steady-state 1:50m world rendering with strictly bounded `O(1)` cache memory.
- **Trade-offs / Constraints:** `MAP_PROJECTIONS` expands from 2 to 5 canonical names, and `src/index.js` static module graph increases from `67` to `68` modules (`69` files including `src/index.js`).

---

## Verification

- `node --check` on all created/modified `.js` files.
- `node --test test/w7m3.geomap-v2.test.js test/w7m2.cartography-atlas.test.js test/primitives.geo-map-2d.test.js test/w5m4.assets-cartography.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js`.
- Real Headless Chrome CDP renders + `VisualAuditor` check + 1:50m steady-state frame timing benchmark (`< 50ms`, target `< 35ms`).
- Visual inspection of diagnostic PNGs (`globe_orthographic_and_natural_earth.png` and `vietnam_hd_with_hoang_sa_truong_sa_insets.png`).
