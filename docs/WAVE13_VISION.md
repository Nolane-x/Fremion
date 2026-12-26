# Wave 13 Vision — Unified 2D+3D Character World, State Machines, Video-to-Motion, VFX Compositing & Procedural Graph Engine

- **Status:** Forward Architectural Vision (Activated in Wave 13 — see [WAVE13_DEEP_RESEARCH.md](WAVE13_DEEP_RESEARCH.md))
- **Date:** 2026-12-26
- **Companion Blueprint:** [WAVE13_DEEP_RESEARCH.md](WAVE13_DEEP_RESEARCH.md) · [ADR-067](adr/067-wave13-alan-becker-vfx-architecture.md) · [WAVE12_DEEP_RESEARCH.md](WAVE12_DEEP_RESEARCH.md) · [ADR-055](adr/055-wave12-creative-suite-architecture.md)
- **Purpose:** Lock the user's long-term **Wave 13** creative vision now so Wave 12's Character Motion Designer (`fremion.motion/v2`) and Camera Director (`fremion.camera/v1`) never design dead ends that would require tearing down schemas or UI workflows later.

---

## 1. Strategic North Star

Wave 12 completes the **12-System Deterministic 2D/2.5D Creative Suite** (`v1.12.0`). **Wave 13** expands Fremion's storytelling horizon into an expressive, physically believable, cinematic animation universe — while preserving Fremion's constitutional laws: integer-frame determinism, pure-JS/minimal dependency discipline, NFC Vietnamese/KaTeX fidelity, and motion-coupled audio parity.

Wave 13 unites five flagship capabilities atop the **7-Pillar Character Capability Matrix**:

1. **Alan Becker 2D + 3D Unified Character World**
2. **Rive-Inspired State Machines & Interactive Logic**
3. **Video-to-Motion Pipeline (Real Footage → Editable Rig Keyframes)**
4. **Anatomical Joint Constraints & Free Expressive Acting**
5. **Blackmagic Fusion-Inspired Compositing & VFX Bridge + Procedural Graph Engine**

---

## 2. Core Wave 13 Capability Pillars

### 2.1 Alan Becker 2D + 3D Unified Character World
- Expressive 2D stick/vector actors performing seamlessly inside rich, smooth 3D camera spaces.
- Camera transitions effortlessly between flat 2D didactic framing and smooth 3D parallax/orbit staging without jarring mode switches.
- Grounded in Fremion's shipped `fremion.camera/v1` contract (`src/studio/w12/sidecars/camera-sidecar.js`: `projection: '2d' | 'perspective3d' | 'orthographic3d'`, `camera3d.orbit: { azimuthDeg, elevationDeg, distance }`) and `Camera3D` projection space so 2D rigs, pinned KaTeX callouts (`pinNodeTo3D`), and 3D props share one coherent coordinate space.

### 2.2 Rive-Inspired State Machines & Interactive Logic
- Replace brittle linear clip concatenation with deterministic **state graphs**:
  - States (idle, walk, run, stumble, reach, inspect, react)
  - Directed transitions with blend durations and deterministic easing
  - Typed inputs / variables (`boolean`, `number`, `trigger`) driven by timeline events or physics triggers
  - Conditional guards and multi-layer animation blending (e.g., upper-body object interaction blended over lower-body locomotion: standing → running → stumble → object interaction)
- Every state machine evaluation MUST remain a pure function of integer `frame` (seeded Mulberry32 where stochastic variation is requested, pre-baked deterministically — zero wall-clock `dt` drift).

### 2.3 Video-to-Motion Pipeline
Transform real-world performance reference video into clean, editable, deterministic Fremion keyframes:
1. **Video Input** — local footage ingestion with frame-accurate timecode mapping
2. **Character Detection** — isolate primary performer(s) and track bounding identity across cuts
3. **Temporal Pose & Landmark Analysis** — conceptually aligned with **MediaPipe Holistic** 3D body, hand, and face landmarks (evaluated offline/deterministically without forcing heavy runtime bloat into the browser-safe core)
4. **Trajectory Extraction** — root motion, foot-contact detection, velocity/arc smoothing, occlusion gap filling
5. **Rig Retargeting** — map extracted 3D/2D landmarks onto Fremion bone proportions and constraint envelopes
6. **Editable Deterministic Keyframes / Clips** — emit clean, human-editable `<stem>.motion.json` tracks (never opaque black-box blobs) preserving provenance in `retargetSource`

### 2.4 Anatomical Joint Constraints & Free Expressive Acting
- Current Wave 11 baseline in `src/primitives/stick-character-rig.js`:
  - `STICK_POSE_BONE_KEYS` (`L51-L57`): **10 bone keys** (`torsoTilt`, `headTilt`, `shoulderL`, `elbowL`, `shoulderR`, `elbowR`, `hipL`, `kneeL`, `hipR`, `kneeR`)
  - `STICK_PROP_SOCKETS` (`L75-L81`): **16 prop sockets** (`pelvis`, `torso`, `neck`, `head`, `shoulderL/R`, `elbowL/R`, `handL/R`, `hipL/R`, `kneeL/R`, `footL/R`)
  - *Line-level audit of all constraints, limits, and sockets is explicitly scheduled in `W12-M7` before locking `fremion.motion/v2` constraint metadata.*
- Wave 13 adds real **anatomical joint constraints**:
  - Angle / cone limits per joint
  - Twist limits on limb axes
  - Hinge rules preventing backward knee/elbow hyperextension
  - Ground/prop contact constraints preventing floor clipping or floating
- **Design Goal:** Constraints protect believability *without* locking creators into stiff presets — enabling free, improvisational Alan Becker acting (anticipation, overshoot, smears, comedic squash-and-stretch, expressive head/hand phrasing) rather than rigid preset-only playback.

### 2.5 Blackmagic Fusion-Inspired Compositing & VFX Bridge
- **Layer Compositing** — multi-pass node/layer stack with deterministic ordering and matte routing
- **Alpha Blending & Masks** — parametric vector masks, inverted mattes, feathered edges, garbage mattes
- **Rotoscoping & Object Isolation** — frame-keyed contour isolation to place procedural equations or actors cleanly behind real-world foreground subjects
- **2D / Planar / 3D Camera Tracking** — match-move real-world camera parallax into Fremion's `Camera` / `Camera3D` transforms
- **Color Grading & Color Correction** — controlled exposure, contrast, balance, and selective highlight matching (respecting Obsidian editorial defaults for educational content)
- **Particle Compositing** — depth-sorted atmospheric particles integrated seamlessly over/under actors and live footage
- **Live-Action + Procedural Hybridization** — composite live-action video cleanly alongside procedural Fremion animation, bridging real-world footage and 3D camera space

### 2.6 Procedural Graph Engine
A general deterministic **node-network generator/transformer** (pure frame-evaluated DAG):
- **Procedural Geometry** — parametric curves, extruded forms, instanced arrays, reactive typography hulls
- **Particle Systems** — dust, rain, snow, light streaks, energy trails (all Mulberry32-seeded, seek-invariant)
- **Fluid, Smoke & Fire Simulation** — pre-baked deterministic solvers replayed strictly by integer `frame`
- **Destruction, Soft Body & Cloth Simulation** — pre-baked constraints and rigid/deformable fractures synced to Foley impact cues
- **Procedural Scene-Reactive Motion** — secondary hair/cape/ribbon dynamics and proximity-driven actor reactions
- **Reusable Procedural Node Assets** — package validated sub-graphs as versioned, shareable node assets with typed input/output ports

---

## 3. Seven-Pillar Character Capability Matrix

Preserved verbatim from the user's Vietnamese specification alongside exact engineering mapping:

| # | Pillar | Verbatim Capability Goal (Vietnamese) | Engineering Expression in Wave 13 |
|---|---|---|---|
| **1** | **Character Rig** | Cấu trúc cơ thể, khớp, tỷ lệ, biến dạng và nhiều kiểu nhân vật | Modular rig schema extending the 10-key / 16-socket stick rig to multi-style articulated actors, anatomical joint cones/hinges, and controlled deformation envelopes. |
| **2** | **Motion Engine** | Đi, chạy, nhảy, xoay người, ngã, giữ thăng bằng, đổi hướng tự nhiên | Locomotion synthesis, momentum arcs, balance/center-of-mass recovery, foot-lock IK, and seamless direction/speed transitions. |
| **3** | **Physical Interaction** | Cầm, nắm, đẩy, kéo, chạm đất, tương tác vật thể và môi trường | Socket-based grip/release handoffs, ground/surface contact constraints, push/pull force coupling, and deterministic prop physics bindings. |
| **4** | **Procedural Animation** | Tự sinh chuyển động từ mục tiêu, trạng thái và bối cảnh | Goal-driven motion synthesis from state machine inputs, target waypoints, terrain/props, and pre-baked procedural graph solvers. |
| **5** | **Character Behavior** | Nhìn, phản ứng, tò mò, vui vẻ, bất ngờ, do dự, thể hiện cá tính | Gaze/look-at targets, timing signatures, hesitation/anticipation beats, expressive pose overlays, and personality trait multipliers (`behaviorIntent`). |
| **6** | **Choreography** | Sắp xếp chuyển động theo nhịp, khoảng cách, trọng tâm, hướng nhìn, diễn biến cảnh | Multi-actor blocking tied to `beat`/`chapter` rhythm, spatial spacing, sightlines, weight shifts, and beat-locked dramatic escalation. |
| **7** | **Cinematic System** | Camera, góc quay, bố cục, hiệu ứng, chuyển cảnh, âm thanh đồng bộ | Unified 2D/3D camera grammar, framing guides, VFX/compositing passes, editorial transitions, and frame-locked Foley/ambient/VO synchronization. |

---

## 4. Exact Wave 12 → Wave 13 Forward-Compatible Seams

Wave 12 **must** preserve the following optional, validated, round-trip-safe schema fields without executing Wave 13 solvers yet (unknown future sub-properties fail safely or validate cleanly through explicit versioning):

### 4.1 `fremion.motion/v2` (`<stem>.motion.json`)
| Field | Type / Values | Wave 12 Contract | Wave 13 Activation |
|---|---|---|---|
| `space` | `'2d' \| '2.5d' \| '3d'` | Accepted & preserved (`default: '2d'`). | Unlocks 3D bone transforms & world-space contact planes. |
| `stateMachine` | `null \| { id, states: [{ id, label, clipId, actionId, isInitial }], transitions: [{ id, from, to, condition, durationFrames, easing }], params: { [key]: boolean \| number \| string } }` | Validated structure shell, persisted losslessly & round-tripped via MCP. | Executed by deterministic Rive-style state-graph runtime. |
| `retargetSource` | `null \| { kind, sourceRef, confidenceMin, fps, mapping: { [landmark]: boneOrSocket } }` | Stored as provenance metadata (`kind: 'manual' \| 'video-pose' \| 'motion-lib'`). | Populated by offline Video-to-Motion pipeline (MediaPipe Holistic–class landmarks). |
| `behaviorIntent` | `null \| { mood, focusTargetId, energy, notes }` | Stored & editable as director metadata; read by AI Co-Op context. | Drives Character Behavior pillar (#5) and procedural acting layers. |
| `physicsBindings` | `[] \| [{ socket, targetId, mode, stiffness, damping, seed }]` | Validated reference list persisted cleanly (`socket` in 16 `STICK_PROP_SOCKETS`, `mode`: `'follow' \| 'cloth' \| 'rigid' \| 'spring' \| 'contact'`). | Coupled to pre-baked XPBD/cloth/soft-body/rigid-body solvers. |
| `jointConstraints` | `{ [boneKey]: { minAngle, maxAngle, twistLimit, rule } }` | All 10 `STICK_POSE_BONE_KEYS` audited in `W12-M7` (`rule`: `'hinge' \| 'ball' \| 'spine'`), clamped within `HARD_JOINT_LIMITS`. | Enforced continuously during IK, retargeting, and free acting. |

### 4.2 `fremion.camera/v1` (`<stem>.camera.json`)

Synced verbatim with shipped `src/studio/w12/sidecars/camera-sidecar.js` (`ADR-060`, locked in `ADR-067`):

| Field | Type / Values | Shipped Wave 12 / Wave 13 Contract | Wave 13 Activation |
|---|---|---|---|
| `projection` | `'2d' \| 'perspective3d' \| 'orthographic3d'` | Validated enum on each camera entry (`cameras[]`). | Enables unified 2D+3D world camera pathing & match-move export. |
| `framing` | `{ focalMm, aspectRatio, safeZones }` | Validated full-frame focal length (`12..300 mm`), aspect preset (`'16:9' \| '9:16' \| '1:1' \| '4:5' \| '2.39:1'`), and safe-zone overlay flags (`actionSafe`, `titleSafe`, `ruleOfThirds`, `centerCross`). | Controls lens framing, FOV hints, and editorial guides. |
| `camera3d` | `{ controlMode, pos3d, target3d, up3d, fovDeg, near, far, orbit: { azimuthDeg, elevationDeg, distance } }` | Validated 3D camera object (`controlMode: 'orbit' \| 'position'`, 3-element `vec3` components in `[-100000, 100000]`, `fovDeg` in `[5, 160]`, `near` in `[0.01, 1000]`, `far >= near + 0.01` and `far <= 100000`, `azimuthDeg` in `[-3600, 3600]`, `elevationDeg` in `[-89.5, 89.5]`, `distance` in `[near + 0.05, 100000]`). | Live 3D camera director, `CharacterRig3D` staging & planar match-move tracking export. |

---

## 5. Explicit Wave 12 Non-Goals (Scope Discipline)

To guarantee Wave 12 ships cleanly on schedule with zero bloat (R5 Gate `G6`), the following are **strictly excluded from Wave 12** and deferred to Wave 13:
- No runtime video-to-motion ML model, MediaPipe runtime, Python bridge, or ONNX weights bundled in Wave 12.
- No runtime Rive state-machine execution engine (schema seam only in `W12-M7`).
- No Blackmagic Fusion-style node compositing graph UI, rotoscoping tracker, or planar/3D match-move solver.
- No fluid, smoke, fire, destruction, or soft-body/cloth physics solver expansion beyond existing pre-baked Wave 5 `SimWorld`.
- No WebGL / Three.js dependency introduction — any future 3D expansion must re-evaluate R5 Gate `G2` explicitly before implementation.
- No replacement of `StickCharacterRig` with arbitrary skinned 3D meshes in Wave 12.
