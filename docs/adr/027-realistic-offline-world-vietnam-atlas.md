# ADR-027: Realistic Offline World & Vietnam Sovereignty Atlas (`W7-M2`)

- **Status:** Accepted
- **Date:** 2026-12-13
- **Wave:** Wave 7 (Milestone 2)
- **Authors:** Fremion Core Team
- **Related:** `ADR-007`, `ADR-018`, `ADR-019`, `ADR-020`, `ADR-026`, [docs/ROADMAP.md](../ROADMAP.md)

---

## Context

Prior to Wave 7 Milestone 2, Fremion's bundled offline maps under `assets/maps/` relied on hand-crafted 6–20 vertex schematic polygons:

1. **Schematic Coastlines:** `world-countries-tier1.geojson` covered only 32 countries with coarse polygonal outlines, and `world-simplified.geojson` / `eurasia-silk-road.geojson` used low-vertex schematic blobs rather than real coastlines.
2. **Incomplete Vietnam Cartography & Solid-Box Artifacts:** `vietnam-regions-provinces.geojson` represented Vietnam with coarse polygons lacking real coastal islands (Phú Quốc, Côn Đảo, Cát Bà, Bạch Long Vĩ, Lý Sơn, etc.) and drew **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa** as giant solid land rectangles on `layer: "province"` — which were also excluded when scenes passed `layers: ['region', 'river', 'city']` (as in `scenes/wave5-living-explainer/scene.js`).
3. **No Compact TopoJSON v1 Support:** Serving high-resolution world (1:50m) and Vietnam (1:10m) coastlines in raw uncompressed GeoJSON would bloat repository size; Fremion lacked a zero-dependency browser-safe TopoJSON v1 decoder and `.topojson` asset pipeline wiring across the manifest verifier, Studio server, headless renderer, and QA auditors.
4. **No Automated Sovereignty QA Gate:** `AssetAuditor` checked manifest SHA-256 digests and Vietnamese NFC WOFF2 glyphs, but did not verify that Vietnam maps include both **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa** or that scene `layers` filters do not accidentally hide them.

---

## Decision

### 1. Zero-Dependency Browser-Safe TopoJSON v1 Decoder (`src/primitives/geo-topo.js`)
- Add `isTopoJson(input)` and `decodeTopoJson(topology, objectName = null)` in pure browser-safe ESM (zero static `node:*` imports, zero `Math.random()`, zero `Date.now()`), re-exported from `src/index.js` (`67` modules across `src/{core,sim,primitives,audio,bridge,director,qa}`).
- Support quantized delta-encoded `transform: { scale, translate }` and unquantized arcs, negative arc index reversal (`~idx`), stitched endpoint deduplication, all RFC 7946 geometry types (`Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon`, `MultiPolygon`, `GeometryCollection`), `id`/`properties`/top-level metadata preservation, and loud rejection of out-of-range/non-integer arc indices and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).

### 2. Reproducible Public-Domain Natural Earth Build Pipeline (`scripts/build-map-atlas.mjs`) & Offline Atlas (`assets/maps/` `< 1.0 MB`)
- Build-time script fetches official **Public Domain (`CC0-1.0`) Natural Earth** datasets (`ne_110m_admin_0_countries`, `ne_50m_admin_0_countries`, `ne_10m_admin_0_countries`, `ne_10m_admin_1_states_provinces`, `ne_50m_rivers_lake_centerlines`) into an isolated OS temp cache outside the tracked repo, applies antimeridian pre-splitting (`±180°`), topological half-edge dissolution (zero unbalanced vertices across all 8 Vietnam economic regions), Douglas-Peucker simplification, and shared-arc quantized TopoJSON v1 encoding.
- Ship three new compact `.topojson` datasets (all `license: "CC0-1.0"`, LF line endings, SHA-256 verified in `assets/manifest.json`):
  1. `assets/maps/world-countries-110m.topojson`: `>= 175` real sovereign countries & territories (ISO-A3 `code`, English + Vietnamese NFC `nameVi`) + `VNM`-linked `archipelago` features for **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa**.
  2. `assets/maps/world-countries-50m.topojson`: `>= 235` real nations & territories with crisp 1:50m coastlines + `VNM`-linked **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa**.
  3. `assets/maps/vietnam-sovereignty-hd.topojson`: high-detail S-curve Vietnam mainland (`>= 300` vertices from 1:10m), **8 gap-free economic regions** (`vn_dbsh`, `vn_dong_bac`, `vn_tay_bac`, `vn_bac_trung_bo`, `vn_nam_trung_bo`, `vn_tay_nguyen`, `vn_dong_nam_bo`, `vn_dbscl`), **63 Vietnam provinces/municipalities** with corrected Vietnamese NFC names, **12 named coastal islands** (`layer: "island"`, `parentCode: "VNM"`: Phú Quốc, Côn Đảo, Cát Bà, Vân Đồn, Phú Quý, Cô Tô, Bạch Long Vĩ, Cồn Cỏ, Cù Lao Chàm, Lý Sơn, Thổ Chu, Hòn Khoai), **15 named Hoàng Sa island/reef features** (`15°45'N–17°15'N, 111°00'E–113°00'E`), **21 named Trường Sa island/atoll features** (`6°30'N–12°00'N, 111°00'E–117°30'E`), major rivers, and major cities.
- Upgrade all 5 legacy GeoJSON datasets in place (`vietnam-regions-provinces.geojson`, `world-countries-tier1.geojson`, `world-simplified.geojson`, `eurasia-silk-road.geojson`, `world-rivers-cities.geojson`) with real Natural Earth coastlines and real multi-island Hoàng Sa & Trường Sa `archipelago` representations while preserving 100% of legacy feature IDs and total `assets/maps/` size strictly **`< 1.0 MB`**.

### 3. Six `.topojson` Engine Touchpoints
1. `src/assets/manifest-verifier.js`: `.topojson` MIME (`application/topo+json`), TopoJSON feature-count decoding, and embedded `license`/`source` extraction (`CC0-1.0` / `Public Domain` / `MIT`).
2. `src/studio/server.js`: `.topojson` in `DATA_EXTS` and `MIME_TYPES`.
3. `src/render/headless-renderer.js`: `.topojson` in `DATA_EXTS`, `MIME_TYPES`, and `CACHE_ASSET_EXTS`.
4. `src/qa/visual-auditor.js`: `.topojson` in `AUDIT_REWRITE_DATA_EXTS` and `MIME`.
5. `src/qa/asset-auditor.js`: `topojson` in both asset-path extension regexes.
6. `src/primitives/geo-map-2d.js`: seamless `.topojson` & raw `Topology` loading via `decodeTopoJson`; dedicated cartographic rendering for `layer: "island"` (real polygon + macro-scale minimum dot visibility) and `layer: "archipelago"` (real island cluster dots + subtle dashed sovereignty frame from `sovereigntyBounds`, **never** solid land fill); and `parentCode`-linked highlighting so highlighting `'VNM'` automatically highlights Vietnam mainland + coastal islands + Quần đảo Hoàng Sa + Quần đảo Trường Sa.

### 4. Automated Vietnam Sovereignty QA Rule & Scene Upgrades
- `AssetAuditor` (`src/qa/asset-auditor.js`) enforces `rule: "asset-vietnam-sovereignty-incomplete"`: whenever any `GeoMap2D` node renders Vietnam (`VNM` feature or `vietnam-*` dataset), both **Quần đảo Hoàng Sa** and **Quần đảo Trường Sa** `archipelago` features must exist in the dataset and must not be excluded by `node.layers`.
- Upgrade `scenes/wave5-living-explainer/scene.js` (`a4_vietnam_map` layers include `'island'` & `'archipelago'`), `scenes/wave3-multidomain/scene.js` (Beat 2 Silk Road map uses `world-countries-50m.topojson`), and `src/director/{director-pipeline,spatial-world}.js` (AI-generated Vietnam scenes default to `vietnam-sovereignty-hd.topojson` with `island` + `archipelago` layers enabled).

### 5. R5 Scope Gate Checklist (`G1`–`G6`)
- **G1 (Core Contract Purity):** Zero breaking changes to `Composition`, `Node`, `Timeline`, `GeoMap2D`, `AssetRegistry`, or `VisualAuditor` contracts; all legacy feature IDs preserved.
- **G2 (Zero Heavy Dependencies):** Zero new npm runtime dependencies; zero runtime network fetches; all offline map assets `< 1.0 MB` total.
- **G3 (Seek-Invariance Determinism):** Pure deterministic TopoJSON decoding and integer-frame rendering (`0 -> 500 -> 120 -> 500` bit-identical).
- **G4 (Visual QA Compliance):** Preserves `#060608` Obsidian editorial grammar, `<= 2` chromatic accents, `>= 60%` negative space, and exact `GeoMap2D` bounds.
- **G5 (Audio & Bilingual Support):** All Vietnamese province, region, island, archipelago, river, and city names are NFC-normalized.
- **G6 (Non-Goal Justification):** Strictly offline educational cartography accuracy and sovereignty verification; no tile servers, WebGL globes, or GIS bloat.

---

## Consequences

- **Positive:** Documentary, history, and geography explainers render authentic world & Vietnam coastlines offline at `< 1.0 MB` total footprint, with crisp multi-island **Quần đảo Hoàng Sa** & **Quần đảo Trường Sa** rendering and an automated `AssetAuditor` sovereignty guard.
- **Trade-offs / Constraints:** Regenerating the atlas via `scripts/build-map-atlas.mjs` requires one-time build-time network access to download Natural Earth GeoJSON into the local OS temp cache; runtime scene playback, rendering, and CI remain 100% offline.

---

## Verification

- `node --check` on all created/modified `.js` and `.mjs` files.
- `node --test test/w7m2.cartography-atlas.test.js test/primitives.geo-map-2d.test.js test/w5m4.assets-cartography.test.js test/w7m1.ci-hygiene.test.js test/index.barrel.test.js`.
- `node bin/fremion.js audit scenes/wave5-living-explainer/scene.js` and `node bin/fremion.js audit scenes/wave3-multidomain/scene.js`.
- Visual inspection of Headless Chrome rendered PNGs for `vietnam-sovereignty-hd.topojson` and `world-countries-50m.topojson`.
