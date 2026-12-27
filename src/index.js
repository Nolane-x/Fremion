/**
 * Fremion Studio — Unified Browser-Safe Public API Barrel
 *
 * Re-exports all public symbols across Core, Primitives, Audio,
 * Excalidraw Bridge, AI Director, and 2-Pass Visual QA.
 *
 * Constitutional invariants:
 * - Zero top-level static `node:*` imports in the static dependency graph.
 * - Does not statically import Node-only `src/render/*` or `src/studio/*`.
 */

// Core Engine (M2)
export * from './core/prng.js';
export * from './core/palette.js';
export * from './core/easing.js';
export * from './core/signal.js';
export * from './core/camera.js';
export * from './core/multi-camera.js';
export * from './core/node.js';
export * from './core/composition.js';
export * from './core/timeline.js';
export * from './core/choreography.js';
export * from './core/stage.js';
export * from './core/layout.js';
export * from './core/always-redraw.js';
export * from './core/animation.js';
export * from './core/scene.js';
export * from './core/asset-registry.js';
export * from './core/plugin-registry.js';
export * from './core/procedural-graph.js';

// Pre-Baked Simulation Engine (W5-M2)
export * from './sim/sim-trace.js';
export * from './sim/physics-world-2d.js';
export * from './sim/agent-sim-2d.js';
export * from './sim/algo-trace.js';
export * from './sim/neural-net-viz.js';
export * from './sim/fluid-sim-2d.js';
export * from './sim/cloth-soft-voronoi.js';

// Visual Primitives & Kinetic FX (M3A + M3B)
export * from './primitives/vector-path.js';
export * from './primitives/math-expr.js';
export * from './primitives/text-node.js';
export * from './primitives/axes.js';
export * from './primitives/annotations.js';
export * from './primitives/motion-fx.js';
export * from './primitives/iso3d.js';
export * from './primitives/table.js';
export * from './primitives/timeline-ruler.js';
export * from './primitives/archival-media.js';
export * from './primitives/particles.js';
export * from './primitives/molecule-2d.js';
export * from './primitives/vector-field-2d.js';
export * from './primitives/wave-optics.js';
export * from './primitives/data-series.js';
export * from './primitives/geo-topo.js';
export * from './primitives/geo-projections.js';
export * from './primitives/geo-map-2d.js';
export * from './primitives/system-architecture.js';
export * from './primitives/stick-character-rig.js';
export * from './primitives/stick-kinematics.js';
export * from './primitives/stick-action-library.js';
export * from './primitives/character-rig-3d.js';
export * from './primitives/motion-state-machine.js';
export * from './primitives/motion-retargeter.js';
export * from './primitives/procedural-locomotion.js';
export * from './primitives/physical-interaction.js';
export * from './primitives/character-behavior.js';
export * from './primitives/compositor-pipeline.js';
export * from './primitives/planar-tracker.js';
export * from './primitives/procedural-graph-node.js';
export * from './primitives/ink-stroke.js';
export * from './primitives/transform-matching-math.js';
export * from './primitives/code-block.js';
export * from './primitives/contour-morph.js';
export * from './primitives/cinema-optics.js';
export * from './primitives/numeric-readout.js';
export * from './primitives/space-warp.js';
export * from './primitives/live-histogram.js';
export * from './primitives/spring-ribbon.js';
export * from './primitives/multi-plane-media.js';
export * from './primitives/editorial-kit.js';
export * from './primitives/subtitle-track.js';
export * from './primitives/manim-animations.js';
export * from './primitives/complex-plane.js';
export * from './primitives/matrix-node.js';
export * from './primitives/camera-3d.js';
export * from './primitives/three-d-axes.js';
export * from './primitives/surfaces-3d.js';
export * from './primitives/mesh-3d.js';
export * from './primitives/svg-mobject.js';
export * from './primitives/number-line.js';
export * from './primitives/geometry-kit.js';
export * from './primitives/math-graph.js';
export * from './primitives/calculus-kit.js';
export * from './primitives/sample-space.js';
export * from './primitives/stats-plots.js';
export * from './primitives/manim-compat.js';

// Audio Engine & Voiceover Adapters (M4 + W4-M3)
export * from './audio/foley.js';
export * from './audio/spatial.js';
export * from './audio/reverb.js';
export * from './audio/loudness.js';
export * from './audio/sample-bank.js';
export * from './audio/wav-encoder.js';
export * from './audio/offline-mixer.js';
export * from './audio/webaudio-player.js';
export * from './audio/voiceover-adapter.js';
export * from './audio/ambient-score.js';

// Bidirectional Excalidraw v2 Bridge, AI Director & Full-Stack QA Suite v2 (M5 + Wave 4-5)
export * from './bridge/excalidraw-codec.js';
export * from './director/director-pipeline.js';
export * from './director/spatial-world.js';
export * from './director/choreography-director.js';
export * from './qa/visual-auditor.js';
export * from './qa/audio-auditor.js';
export * from './qa/sim-auditor.js';
export * from './qa/asset-auditor.js';
