/**
 * Wave 13 Milestone 10 (W13-M10 / ADR-076) — 20-Second Flagship Showcase
 * «Fremion Wave 13 · Alan Becker 2D+3D, State Machine & VFX Graph»
 *
 * Pure browser-safe ESM (zero static `node:*`, `render/*`, or `studio/*` imports).
 * Integer-frame deterministic across 1,200 frames @ 1920x1080, 60fps.
 *
 * Acts:
 *   Act 1 (0.0s–6.5s)   : 2D<->3D Unified World & Procedural Locomotion
 *                         Viewport3D + Camera3D + ThreeDAxes + Mesh3D depth pillar +
 *                         CharacterRig3D morphing spaceBlend 0 -> 1 +
 *                         ProceduralLocomotion phi(s) = s / strideLength (anti-skate footLock,
 *                         footstep Foley) + CharacterBehavior (mood, gaze, breathing).
 *   Act 2 (6.5s–13.5s)  : State Machine, Physical Interaction & Multi-Actor Choreography
 *                         MotionStateMachine (zero-eval guard AST, 1D blend tree,
 *                         STICK_BONE_GROUPS upperBody layer, edge-triggered Foley) +
 *                         PropGripTimeline (grab -> throw ballistic arc -> release/catch) +
 *                         PhysicsBindingSolver (spring follower & contact ground shadow) +
 *                         ChoreographyDirector (2 actors blocking, personal-space separation,
 *                         sightlines, stereo computeSpatialPan() Foley).
 *   Act 3 (13.5s–20.0s) : Retargeting, Planar Match-Move, VFX Graph & Fracture Finale
 *                         MotionRetargeter (retargetPoseStreamToMotion 33-landmark FK summary) +
 *                         PlanarTracker (trackPlanarQuad synthetic quad + exportMatchMoveToCameraSidecar) +
 *                         ProceduralGraphNode (FluidSim2D transparentBg + waveSine DAG edge +
 *                         ClothMesh2D + SoftBody2D + VoronoiFracture2D shatter synced with Foley cues) +
 *                         Vietnamese editorial title & KaTeX (#fm-math-layer) + Finale card.
 */

import {
  PALETTE,
  LAYOUT,
  deriveSeed,
  clamp,
  VectorPath,
  TextNode,
  MathExpr,
  CitationBadge,
  SourceWatermark,
  SubtitleTrack,
  TimelineRuler,
  StickCharacterRig,
  STICK_POSES,
  Camera3D,
  Viewport3D,
  ThreeDAxes,
  Mesh3D,
  Material3D,
  CharacterRig3D,
  MotionStateMachine,
  MEDIAPIPE_POSE_33_NAMES,
  retargetPoseStreamToMotion,
  ProceduralLocomotion,
  PropGripTimeline,
  PhysicsBindingSolver,
  evaluateBehaviorAtFrame,
  applyBehaviorToRig,
  ChoreographyDirector,
  computeSpatialPan,
  trackPlanarQuad,
  exportMatchMoveToCameraSidecar,
  ProceduralGraphNode,
  SoftBody2D,
  VoronoiFracture2D,
  MockSilentVoiceAdapter,
  autoSlackVoiceoverSchedule,
} from '../../src/index.js';

export const id = 'wave13-alan-becker-vfx';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 1200;

export const INLINE_VTT = `WEBVTT

00:00:00.400 --> 00:00:03.300
<00:00:00.400>Nhân <00:00:00.561>vật <00:00:00.722>Alan <00:00:00.883>Becker <00:00:01.044>biến <00:00:01.206>hình <00:00:01.367>mượt <00:00:01.528>từ <00:00:01.689>phẳng <00:00:01.850>hai <00:00:02.011>chiều <00:00:02.172>sang <00:00:02.333>khối <00:00:02.494>ba <00:00:02.656>chiều <00:00:02.817>thuần <00:00:02.978>Canvas2D.

00:00:03.400 --> 00:00:06.200
<00:00:03.400>Pha <00:00:03.565>bước <00:00:03.729>đi <00:00:03.894>theo <00:00:04.059>độ <00:00:04.224>dài <00:00:04.388>cung <00:00:04.553>khóa <00:00:04.718>chân <00:00:04.882>chống <00:00:05.047>trượt <00:00:05.212>kèm <00:00:05.376>ánh <00:00:05.541>nhìn <00:00:05.706>và <00:00:05.871>Foley.

00:00:06.800 --> 00:00:10.000
<00:00:06.800>Máy <00:00:06.968>trạng <00:00:07.137>thái <00:00:07.305>không <00:00:07.474>dùng <00:00:07.642>eval <00:00:07.811>kiểm <00:00:07.979>soát <00:00:08.147>guard <00:00:08.316>AST, <00:00:08.484>cây <00:00:08.653>trộn <00:00:08.821>và <00:00:08.989>lớp <00:00:09.158>xương <00:00:09.326>thân <00:00:09.495>trên.

00:00:10.100 --> 00:00:13.200
<00:00:10.100>Quả <00:00:10.307>cầu <00:00:10.513>rời <00:00:10.720>tay <00:00:10.927>theo <00:00:11.133>quỹ <00:00:11.340>đạo <00:00:11.547>đạn <00:00:11.753>đạo, <00:00:11.960>nối <00:00:12.167>hai <00:00:12.373>diễn <00:00:12.580>viên <00:00:12.787>với <00:00:12.993>stereo.

00:00:13.700 --> 00:00:17.300
<00:00:13.700>Đồ <00:00:13.900>thị <00:00:14.100>thủ <00:00:14.300>tục <00:00:14.500>hội <00:00:14.700>tụ <00:00:14.900>dòng <00:00:15.100>chảy, <00:00:15.300>vải, <00:00:15.500>thể <00:00:15.700>mềm <00:00:15.900>và <00:00:16.100>phá <00:00:16.300>vỡ <00:00:16.500>Voronoi <00:00:16.700>tất <00:00:16.900>định.

00:00:17.700 --> 00:00:19.600
<00:00:17.700>Fremion <00:00:17.858>Wave <00:00:18.017>13 <00:00:18.175>— <00:00:18.333>một <00:00:18.492>trăm <00:00:18.650>lẻ <00:00:18.808>một <00:00:18.967>mô-đun <00:00:19.125>thuần <00:00:19.283>JS <00:00:19.442>1080p60.
`.normalize('NFC');

const CHAPTERS = [
  { id: 'ch_01', title: 'I. Thế Giới 2D↔3D'.normalize('NFC'), startSec: 0.0, time: 0.0 },
  { id: 'ch_02', title: 'II. Máy Trạng Thái & Tương Tác'.normalize('NFC'), startSec: 6.5, time: 6.5 },
  { id: 'ch_03', title: 'III. VFX Graph & Vĩ Thanh'.normalize('NFC'), startSec: 13.5, time: 13.5 },
];

const VOICE_BEATS = [
  { id: 'beat_01', chapter: 'ch_01', start: 0.4, end: 3.3, text: 'Nhân vật Alan Becker biến hình mượt từ phẳng hai chiều sang khối ba chiều thuần Canvas2D.'.normalize('NFC') },
  { id: 'beat_02', chapter: 'ch_01', start: 3.4, end: 6.2, text: 'Pha bước đi theo độ dài cung khóa chân chống trượt kèm ánh nhìn và Foley.'.normalize('NFC') },
  { id: 'beat_03', chapter: 'ch_02', start: 6.8, end: 10.0, text: 'Máy trạng thái không dùng eval kiểm soát guard AST, cây trộn và lớp xương thân trên.'.normalize('NFC') },
  { id: 'beat_04', chapter: 'ch_02', start: 10.1, end: 13.2, text: 'Quả cầu rời tay theo quỹ đạo đạn đạo, nối hai diễn viên với stereo.'.normalize('NFC') },
  { id: 'beat_05', chapter: 'ch_03', start: 13.7, end: 17.3, text: 'Đồ thị thủ tục hội tụ dòng chảy, vải, thể mềm và phá vỡ Voronoi tất định.'.normalize('NFC') },
  { id: 'beat_06', chapter: 'ch_03', start: 17.7, end: 19.6, text: 'Fremion Wave 13 — một trăm lẻ một mô-đun thuần JS 1080p60.'.normalize('NFC') },
];

function makeFallbackWordTimings(text, durationSec) {
  const words = String(text).normalize('NFC').split(/\s+/).filter(Boolean);
  const step = Math.max(0.05, durationSec / Math.max(1, words.length));
  return words.map((word, idx) => ({
    word,
    start: Number((idx * step).toFixed(4)),
    end: Number(((idx + 1) * step).toFixed(4)),
  }));
}

function makeCirclePath(radius, segments = 24) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (Math.PI * 2 * i) / segments;
    pts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
  }
  return pts;
}

function makeSyntheticPoseStream() {
  const frames = [];
  for (let f = 0; f < 16; f++) {
    const s = Math.sin((f / 15) * Math.PI * 2);
    const landmarks = MEDIAPIPE_POSE_33_NAMES.map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
    const set = (name, x, y, z = 0) => {
      const idx = MEDIAPIPE_POSE_33_NAMES.indexOf(name);
      if (idx >= 0) landmarks[idx] = { x, y, z, visibility: 0.99 };
    };
    set('nose', 0.5, 0.22);
    set('left_shoulder', 0.45, 0.34);
    set('right_shoulder', 0.55, 0.34);
    set('left_elbow', 0.40, 0.44 + s * 0.04);
    set('right_elbow', 0.60, 0.42 - s * 0.05);
    set('left_wrist', 0.36, 0.54 + s * 0.06);
    set('right_wrist', 0.64, 0.36 - s * 0.08);
    set('left_hip', 0.46, 0.56);
    set('right_hip', 0.54, 0.56);
    set('left_knee', 0.45, 0.72);
    set('right_knee', 0.55 + s * 0.02, 0.72);
    set('left_ankle', 0.45, 0.88);
    set('right_ankle', 0.55 + s * 0.02, 0.88);
    set('left_heel', 0.44, 0.90);
    set('right_heel', 0.54 + s * 0.02, 0.90);
    set('left_foot_index', 0.47, 0.90);
    set('right_foot_index', 0.57 + s * 0.02, 0.90);
    frames.push({ frame: f, landmarks });
  }
  return { fps: 60, sourceRef: 'wave13-demo-landmarks.json', frames };
}

function makeSyntheticMatchMoveResult() {
  const width = 48;
  const height = 36;
  const renderPatternFrame = (dx, dy) => {
    const data = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = x - dx;
        const sy = y - dy;
        const lum = 128
          + 60 * Math.sin(sx * 0.42) * Math.cos(sy * 0.37)
          + 40 * Math.cos((sx + sy) * 0.29)
          + 25 * Math.sin((sx - sy) * 0.55);
        data[y * width + x] = Math.max(0, Math.min(255, Math.round(lum)));
      }
    }
    return { data, width, height };
  };
  return trackPlanarQuad(
    [renderPatternFrame(0, 0), renderPatternFrame(2, -1)],
    [
      { x: 12, y: 9 },
      { x: 36, y: 9 },
      { x: 36, y: 27 },
      { x: 12, y: 27 },
    ],
    {
      gridSize: 3,
      levels: 1,
      halfWin: 3,
      searchRadius: 3,
      useRansac: false,
      seed: deriveSeed(2026, 'w13_a3_planar'),
    },
  );
}

export async function setup(ctx) {
  const { stage, timeline, camera, props = {} } = ctx;

  stage.background = PALETTE.bg;

  timeline.loadBeats(
    VOICE_BEATS,
    CHAPTERS.map((c) => ({ id: c.id, title: c.title, startSec: c.startSec })),
  );

  // =========================================================================
  // PERSISTENT HUD (parallax: 0, TimelineRuler y <= 948, SubtitleTrack safe)
  // =========================================================================
  const hudRuler = new TimelineRuler({
    id: 'hud_timeline_ruler',
    durationSec: 20,
    timeline,
    width: LAYOUT.width,
    chapters: CHAPTERS.map((c) => ({ title: c.title, time: c.time })),
    accentColor: PALETTE.accentAmber,
    height: LAYOUT.rulerHeight,
  });
  const hudSubtitles = new SubtitleTrack({
    id: 'hud_subtitles',
    vtt: INLINE_VTT,
    hasTimelineRuler: true,
    fontSize: 21,
    maxWidth: 1120,
    paddingX: 20,
    paddingY: 9,
    activeWordColor: PALETTE.inkPure,
    inactiveWordColor: '#D4D4D8',
  });
  const hudWatermark = new SourceWatermark({
    id: 'hud_watermark',
    text: 'FREMION · WAVE 13 · v1.13.0'.normalize('NFC'),
    x: 635,
    y: -435,
    fontSize: 13,
    color: '#D4D4D8',
    opacity: 0.85,
  });
  stage.hud.add(hudRuler, hudSubtitles, hudWatermark);

  const actNodes = {
    act1: [],
    act2: [],
    act3a: [],
    act3b: [],
  };

  // =========================================================================
  // ACT 1 (0.0s - 6.5s, frames 0..390): 2D<->3D Unified World & Locomotion
  // =========================================================================
  const a1_title = new TextNode({
    id: 'a1_title',
    text: '**HỒI I** · ==Thế Giới 2D↔3D & Bước Đi Khóa Chân=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -380,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
  });
  const a1_subtitle = new TextNode({
    id: 'a1_subtitle',
    text: 'CharacterRig3D (*spaceBlend: 0 → 1*) · ProceduralLocomotion · CharacterBehavior'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -338,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
  });

  const a1_vp = new Viewport3D({
    id: 'a1_vp_world',
    x: -175,
    y: 5,
    width: 900,
    height: 520,
    borderColor: '#27272A',
    borderWidth: 1.5,
    clipViewport: true,
    camera3d: new Camera3D({
      phi: 1.24,
      theta: -1.18,
      gamma: 0,
      distance: 8.8,
      focalLength: 9.2,
      zoom: 1.0,
      scalePx: 108,
      target: [0, 0, 1.15],
    }),
  });
  const a1_axes = new ThreeDAxes({
    xRange: [-2.4, 2.4, 1],
    yRange: [-1.8, 1.8, 1],
    zRange: [0, 2.4, 1],
    showAxisLabels: true,
    axisColor: '#52525B',
    tickColor: '#52525B',
    labelColor: '#D4D4D8',
  });
  const a1_floor = Mesh3D.box({
    width: 4.8,
    height: 3.4,
    depth: 0.08,
    position: [0, 0, -0.04],
    material: new Material3D({
      shader: 'lambert',
      color: '#27272A',
      ambient: 0.72,
      diffuse: 0.28,
    }),
  });
  const a1_pillar = Mesh3D.box({
    width: 0.44,
    height: 0.28,
    depth: 2.35,
    position: [0.35, 0.92, 1.175],
    material: new Material3D({
      shader: 'lambert',
      color: PALETTE.accentSlate,
      ambient: 0.48,
      diffuse: 0.52,
    }),
  });
  const a1_actor = new CharacterRig3D({
    id: 'a1_actor_3d',
    archetype: 'classic_stick',
    spaceBlend: 0,
    position: [-1.65, -0.95, 1.2],
    groundZ: 0,
    facing: 1,
    stroke: PALETTE.inkPure,
    fill: '#27272A',
    headShading: 'lambert',
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    showShadow: true,
    expression: 'curious',
  });
  a1_vp.add3D(a1_floor, a1_axes, a1_pillar, a1_actor);

  const a1_loco = new ProceduralLocomotion({
    id: 'a1_loco_3d',
    space: '3d',
    fps: 60,
    durationFrames: 390,
    groundZ: 0,
    hipHeight: 1.2,
    hipWidth3D: 0.28,
    maxFootReach: 1.3666667,
    pelvisBobAmp: 0.045,
    minStride: 0.52,
    maxStride: 1.30,
    baseStride: 0.82,
    walkSpeed: 0.9,
    briskSpeed: 1.8,
    runSpeed: 2.6,
    maxLift: 0.24,
    stanceDuty: 0.60,
    headStabilization: 0.85,
    seed: deriveSeed(2026, 'w13_a1_loco'),
    waypoints: [
      { x: -1.65, y: -0.95, z: 1.2 },
      { x: -0.55, y: -0.60, z: 1.2 },
      { x: 0.55, y: -0.45, z: 1.2 },
      { x: 1.55, y: -0.25, z: 1.2 },
    ],
  });

  // Bind a restrained subset of footstep Foley cues (spaced >= 0.4s, volume <= 0.26)
  const a1FootCues = a1_loco.buildFootstepAudioCues(null, { viewport: a1_vp, volumeScale: 0.24 });
  let lastA1CueTime = -1;
  for (let i = 0; i < a1FootCues.length; i++) {
    const cue = a1FootCues[i];
    if (cue.time <= 6.1 && cue.time - lastA1CueTime >= 0.42) {
      timeline.sfx(cue.preset, cue.time, {
        id: `a1_step_${i}`,
        volume: Math.min(0.26, cue.volume),
        pan: cue.pan,
        autoPan: false,
      });
      lastA1CueTime = cue.time;
    }
  }

  const a1_panel_kicker = new TextNode({
    id: 'a1_panel_kicker',
    text: 'THAM SỐ HÓA CUNG · ANTI-SKATE'.normalize('NFC'),
    x: 545,
    y: -155,
    fontSize: 14,
    fontFamily: 'mono',
    fontWeight: 600,
    color: PALETTE.accentAmber,
    align: 'center',
    baseline: 'middle',
  });
  const a1_stride_eq = new MathExpr({
    id: 'a1_stride_eq',
    latex: '\\varphi(s) = \\frac{s}{L_{\\text{stride}}}',
    x: 545,
    y: -60,
    fontSize: 34,
    color: PALETTE.inkPure,
  });
  const a1_blend_readout = new TextNode({
    id: 'a1_blend_readout',
    text: 'spaceBlend: 0.00  (2D flat)'.normalize('NFC'),
    x: 545,
    y: 45,
    fontSize: 20,
    fontFamily: 'mono',
    color: PALETTE.accentSlate,
    align: 'center',
    baseline: 'middle',
  });
  const a1_map_eq = new MathExpr({
    id: 'a1_map_eq',
    latex: '(x_2 s,\\; d s,\\; -y_2 s)',
    x: 545,
    y: 135,
    fontSize: 24,
    color: '#D4D4D8',
  });

  stage.add(a1_title, a1_subtitle, a1_vp, a1_panel_kicker, a1_stride_eq, a1_blend_readout, a1_map_eq);
  actNodes.act1.push(a1_title, a1_subtitle, a1_vp, a1_panel_kicker, a1_stride_eq, a1_blend_readout, a1_map_eq);

  // Deterministic frame-pure updater for Act 1 3D locomotion, spaceBlend morph & behavior gaze
  timeline.action((p) => {
    const localF = Math.min(389, Math.max(0, Math.round(p * 390)));
    const blendU = clamp((p - 0.12) / 0.68, 0, 1);
    const smoothBlend = blendU * blendU * (3 - 2 * blendU);
    a1_actor.setSpaceBlend(smoothBlend);
    a1_loco.applyToRig(a1_actor, localF, { applyPosition: true, applyFacing: true, useIk: true });
    const beh = evaluateBehaviorAtFrame(
      a1_actor,
      { mood: localF < 195 ? 'curious' : 'proud', focusTargetId: 'pillar_center', energy: 0.85 },
      localF,
      {
        fps: 60,
        seed: 202613,
        actorId: 'a1_actor_3d',
        targetsById: { pillar_center: { position: [0.35, 0.92, 1.55] } },
      },
    );
    applyBehaviorToRig(a1_actor, beh, { usePoseLayer: false });
    a1_vp.theta = -1.18 + (p - 0.5) * 0.52;
    const labelMode = smoothBlend < 0.25 ? '2D flat' : (smoothBlend > 0.82 ? '3D vol' : 'morph');
    a1_blend_readout.text = `spaceBlend: ${smoothBlend.toFixed(2)}  (${labelMode})`.normalize('NFC');
  }, { target: a1_vp, at: 0.0, duration: 6.5, ease: 'linear', persist: true, label: 'a1_loco_morph' });

  // =========================================================================
  // ACT 2 (6.5s - 13.5s, frames 390..810): State Machine, Prop Grip & Blocking
  // =========================================================================
  const a2_title = new TextNode({
    id: 'a2_title',
    text: '**HỒI II** · ==Máy Trạng Thái, Đạn Đạo & Phối Cảnh=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -380,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a2_subtitle = new TextNode({
    id: 'a2_subtitle',
    text: 'MotionStateMachine (Guard AST) · PropGripTimeline · PhysicsBindingSolver · ChoreographyDirector'.normalize('NFC'),
    x: 0,
    y: -338,
    fontSize: 17,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a2_ground = new VectorPath({
    id: 'a2_ground',
    x: 0,
    y: 176,
    points: [{ x: -640, y: 0 }, { x: 640, y: 0 }],
    stroke: '#52525B',
    strokeWidth: 2,
    closed: false,
    opacity: 0,
    visible: false,
  });

  const a2_actor_a = new StickCharacterRig({
    id: 'a2_actor_a',
    x: -360,
    y: 80,
    height: 192,
    facing: 1,
    stroke: PALETTE.inkPure,
    fill: '#27272A',
    accentColor: PALETTE.accentAmber,
    showAccentBand: true,
    characterFps: 60,
    expression: 'focused',
    opacity: 0,
    visible: false,
  });
  const a2_actor_b = new StickCharacterRig({
    id: 'a2_actor_b',
    x: 340,
    y: 80,
    height: 192,
    facing: -1,
    stroke: '#F5F5F7',
    fill: '#27272A',
    accentColor: PALETTE.accentSlate,
    showAccentBand: true,
    characterFps: 60,
    expression: 'curious',
    opacity: 0,
    visible: false,
  });

  const a2_orb = new VectorPath({
    id: 'a2_orb',
    x: -300,
    y: 40,
    points: makeCirclePath(16, 24),
    closed: true,
    fill: PALETTE.accentAmber,
    stroke: PALETTE.inkPure,
    strokeWidth: 2,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });
  const a2_orb_trail = new VectorPath({
    id: 'a2_orb_trail',
    x: -320,
    y: 40,
    points: makeCirclePath(7, 16),
    closed: true,
    fill: PALETTE.accentSlate,
    stroke: PALETTE.inkPure,
    strokeWidth: 1,
    opacity: 0,
    visible: false,
    meta: { allowOverlap: true },
  });

  const a2_ballistic_eq = new MathExpr({
    id: 'a2_ballistic_eq',
    latex: '\\vec{r}(t) = \\vec{r}_0 + \\vec{v}_0 t + \\tfrac{1}{2}\\vec{g}t^2',
    x: 0,
    y: -235,
    fontSize: 30,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });
  const a2_state_readout = new TextNode({
    id: 'a2_state_readout',
    text: 'SM: idle | pan: -0.35'.normalize('NFC'),
    x: 0,
    y: 232,
    fontSize: 18,
    fontFamily: 'mono',
    color: PALETTE.accentAmber,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a2Gravity = 460;
  const a2ThrowFrame = 125;
  const a2CatchFrame = 228;
  const a2DropFrame = 285;
  const a2_anchor_a = Object.freeze({ x: -330, y: 80 });
  const a2_anchor_b = Object.freeze({ x: 325, y: 80 });

  // MotionStateMachine for Actor A (thrower): zero-eval guard AST, 1D blend tree & ramped upperBody layer
  const a2SmEvents = [
    { frame: 55, type: 'setParam', name: 'speed', value: 0.85 },
    { frame: 110, type: 'trigger', name: 'doThrow' },
    { frame: 256, type: 'trigger', name: 'relaxArm' },
  ];
  for (let i = 0; i <= 10; i++) {
    a2SmEvents.push({ frame: 55 + i * 3, type: 'setParam', name: 'aim', value: Number((i / 10).toFixed(2)) });
    a2SmEvents.push({ frame: 256 + i * 3, type: 'setParam', name: 'aim', value: Number(((10 - i) / 10).toFixed(2)) });
  }
  const a2_sm = new MotionStateMachine({
    id: 'a2_hero_sm',
    fps: 60,
    durationFrames: 420,
    seed: deriveSeed(2026, 'w13_a2_sm'),
    params: { speed: 0.0, grounded: true, aim: 0.0 },
    blendTrees: [
      {
        id: 'bt_stride',
        type: '1d',
        param: 'speed',
        defaultValue: 0,
        stops: [
          { id: 's_idle', threshold: 0, pose: STICK_POSES.idle },
          { id: 's_lean', threshold: 1, pose: STICK_POSES.point },
        ],
      },
      {
        id: 'bt_upper',
        type: '1d',
        param: 'aim',
        defaultValue: 0,
        stops: [
          { id: 'u_idle', threshold: 0, pose: STICK_POSES.idle },
          { id: 'u_point', threshold: 1, pose: STICK_POSES.point },
        ],
      },
    ],
    layers: [
      {
        id: 'layer_upper',
        enabled: true,
        boneGroup: 'upperBody',
        mode: 'override',
        weight: 0.65,
        blendTreeId: 'bt_upper',
      },
    ],
    states: [
      { id: 'idle', label: 'Đứng yên'.normalize('NFC'), isInitial: true, pose: STICK_POSES.idle, expression: 'curious' },
      { id: 'windup', label: 'Lấy đà'.normalize('NFC'), blendTreeId: 'bt_stride', expression: 'excited' },
      { id: 'release', label: 'Ném'.normalize('NFC'), pose: STICK_POSES.point, expression: 'proud' },
      { id: 'watch', label: 'Quan sát'.normalize('NFC'), pose: STICK_POSES.idle, expression: 'proud' },
    ],
    transitions: [
      { id: 't_wind', from: 'idle', to: 'windup', condition: 'speed > 0.4 && grounded', durationFrames: 18, easing: 'power2.out', priority: 2 },
      { id: 't_throw', from: 'windup', to: 'release', trigger: 'doThrow', durationFrames: 12, easing: 'power3.out', priority: 5 },
      {
        id: 't_relax',
        from: 'release',
        to: 'watch',
        trigger: 'relaxArm',
        durationFrames: 26,
        easing: 'power2.inOut',
        priority: 3,
        onTransitionSfx: { preset: 'tick', gain: 0.4 },
      },
    ],
    events: a2SmEvents,
  }).bake();

  // MotionStateMachine for Actor B (catcher): raises both hands forward to catch the orb cleanly
  const a2_catch_pose = Object.freeze({
    torsoTilt: 0.08,
    headTilt: -0.02,
    shoulderL: 1.20,
    elbowL: 0.25,
    shoulderR: 1.05,
    elbowR: 0.30,
    hipL: -0.22,
    kneeL: 0.18,
    hipR: 0.20,
    kneeR: 0.14,
  });
  const a2_sm_b = new MotionStateMachine({
    id: 'a2_catcher_sm',
    fps: 60,
    durationFrames: 420,
    seed: deriveSeed(2026, 'w13_a2_sm_b'),
    params: { ready: false },
    states: [
      { id: 'idle', label: 'Chờ'.normalize('NFC'), isInitial: true, pose: STICK_POSES.idle, expression: 'curious' },
      { id: 'catch', label: 'Đón cầu'.normalize('NFC'), pose: a2_catch_pose, expression: 'excited' },
      { id: 'release', label: 'Thả cầu'.normalize('NFC'), pose: STICK_POSES.idle, expression: 'proud' },
    ],
    transitions: [
      { id: 'tb_catch', from: 'idle', to: 'catch', condition: 'ready', durationFrames: 22, easing: 'power2.out', priority: 3 },
      { id: 'tb_rel', from: 'catch', to: 'release', trigger: 'dropOrb', durationFrames: 20, easing: 'power2.inOut', priority: 3 },
    ],
    events: [
      { frame: 170, type: 'setParam', name: 'ready', value: true },
      { frame: a2DropFrame, type: 'trigger', name: 'dropOrb' },
    ],
  }).bake();

  // Pre-bake deterministic blocking + __behavior_intent layer + socket world trajectories
  // so PropGripTimeline, PhysicsBindingSolver, and runtime timeline.action agree to ~0.00 px.
  const a2DirectorBaseConfig = {
    fps: 60,
    durationFrames: 420,
    minSeparation: 240,
    width: LAYOUT.width,
    height: LAYOUT.height,
    seed: deriveSeed(2026, 'w13_a2_choreo'),
    actors: [
      { id: 'actor_a', rig: a2_actor_a, anchor: a2_anchor_a, behavior: { mood: 'focused', focusTargetId: 'orb' } },
      { id: 'actor_b', rig: a2_actor_b, anchor: a2_anchor_b, behavior: { mood: 'curious', focusTargetId: 'orb' } },
    ],
    beats: [
      {
        id: 'b_a2_windup',
        startFrame: 0,
        endFrame: 210,
        speakerId: 'actor_a',
        actorAnchors: { actor_a: a2_anchor_a, actor_b: a2_anchor_b },
        actorMoods: { actor_a: 'excited', actor_b: 'curious' },
        cues: [{ id: 'a2_cue_wind', actorId: 'actor_a', frame: 58, preset: 'click', volume: 0.24 }],
      },
      {
        id: 'b_a2_catch',
        startFrame: 210,
        endFrame: 420,
        speakerId: 'actor_b',
        actorAnchors: { actor_a: a2_anchor_a, actor_b: a2_anchor_b },
        actorMoods: { actor_a: 'proud', actor_b: 'excited' },
        cues: [{ id: 'a2_cue_catch', actorId: 'actor_b', frame: 230, preset: 'chime', volume: 0.26 }],
      },
    ],
  };
  const a2_director_bake = new ChoreographyDirector(a2DirectorBaseConfig);
  const a2BakedSockets = {
    actor_a: { handR: new Array(420) },
    actor_b: { handL: new Array(420) },
  };
  for (let f = 0; f < 420; f++) {
    a2_director_bake.applyAtFrame(f);
    a2_sm.applyToRig(a2_actor_a, f);
    a2_sm_b.applyToRig(a2_actor_b, f);
    const sA = a2_actor_a.getSocketWorldTransform('handR');
    const sB = a2_actor_b.getSocketWorldTransform('handL');
    a2BakedSockets.actor_a.handR[f] = { x: sA.x, y: sA.y, rotation: sA.angle ?? 0 };
    a2BakedSockets.actor_b.handL[f] = { x: sB.x, y: sB.y, rotation: sB.angle ?? 0 };
  }
  const a2ActorSampler = (actorId, socket, f) => {
    const idx = Math.max(0, Math.min(419, Math.round(f)));
    return a2BakedSockets[actorId]?.[socket]?.[idx] ?? null;
  };
  const a2ThrowOrigin = a2ActorSampler('actor_a', 'handR', a2ThrowFrame);
  const a2CatchTarget = a2ActorSampler('actor_b', 'handL', a2CatchFrame);
  const a2ThrowDt = (a2CatchFrame - a2ThrowFrame) / 60;
  const a2ThrowVx = (a2CatchTarget.x - a2ThrowOrigin.x) / a2ThrowDt;
  const a2ThrowVy = (a2CatchTarget.y - a2ThrowOrigin.y - 0.5 * a2Gravity * a2ThrowDt * a2ThrowDt) / a2ThrowDt;

  // PropGripTimeline: seamless grab (actor_a handR) -> exact ballistic throw -> catch (actor_b raised handL) -> 2 floor bounces before 13.18s fade-out
  const a2_prop_tl = new PropGripTimeline({
    fps: 60,
    durationFrames: 420,
    space: '2d',
    gravity: a2Gravity,
    groundY: 160,
    actorSampler: a2ActorSampler,
    events: [
      {
        id: 'evt_grab_a',
        propId: 'orb',
        actorId: 'actor_a',
        socket: 'handR',
        mode: 'grab',
        frame: 0,
        endFrame: a2ThrowFrame,
      },
      {
        id: 'evt_throw_arc',
        propId: 'orb',
        actorId: 'actor_a',
        socket: 'handR',
        mode: 'throw',
        frame: a2ThrowFrame,
        velocity: { x: a2ThrowVx, y: a2ThrowVy },
        restitution: 0.45,
        friction: 0.2,
      },
      {
        id: 'evt_catch_b',
        propId: 'orb',
        actorId: 'actor_b',
        socket: 'handL',
        mode: 'grab',
        frame: a2CatchFrame,
        endFrame: a2DropFrame,
      },
      {
        id: 'evt_release_b',
        propId: 'orb',
        actorId: 'actor_b',
        socket: 'handL',
        mode: 'throw',
        frame: a2DropFrame,
        velocity: { x: -46, y: -35 },
        restitution: 0.62,
        friction: 0.22,
      },
    ],
  });

  // PhysicsBindingSolver: spring-damped trailing indicator synchronized to the exact baked orb path
  const a2_spring_solver = new PhysicsBindingSolver(
    [{ socket: 'handR', targetId: 'orb_trail', mode: 'spring', stiffness: 180, damping: 16, seed: 13 }],
    {
      fps: 60,
      durationFrames: 420,
      space: '2d',
      groundY: 160,
      anchorTrajectories: {
        orb_trail: (f) => {
          const st = a2_prop_tl.evaluatePropState('orb', f);
          return { x: st.position.x, y: st.position.y };
        },
      },
    },
  );

  // ChoreographyDirector: 2 actors blocking, personal-space separation, sightlines & spatial Foley
  const a2_director = new ChoreographyDirector({
    ...a2DirectorBaseConfig,
    propTimeline: a2_prop_tl,
    propsById: { orb: a2_orb },
  });

  // Bind real ChoreographyDirector beat cues, MotionStateMachine transition cues (+6.5s),
  // and socket-synced PropGripTimeline throw/drop/bounce Foley with strict spacing & zero double-triggers.
  const a2DirCues = [];
  a2_director.bindAudioCues(a2DirCues, {
    includeFootsteps: false,
    includeBeatCues: true,
    includePropCues: false,
  });
  for (const cue of a2DirCues) {
    timeline.sfx(cue.preset, 6.5 + cue.time, {
      id: cue.id,
      volume: Math.min(0.26, cue.volume),
      pitch: cue.pitch,
      pan: cue.pan,
      autoPan: false,
    });
  }
  a2_sm.bindAudioCues(timeline, { startTime: 6.5, volumeScale: 0.55 });
  const a2PropCues = a2_prop_tl.buildInteractionAudioCues({
    actorSampler: a2ActorSampler,
    width: LAYOUT.width,
    height: LAYOUT.height,
    maxPan: 0.85,
    volumeScale: 0.36,
  });
  const a2OccupiedTimes = [
    ...a2DirCues.map((c) => 6.5 + c.time),
    ...a2_sm.getAudioCues().map((c) => 6.5 + c.timeSec),
  ];
  for (const cue of a2PropCues) {
    if (cue.preset === 'latch') continue;
    const tCue = 6.5 + cue.time;
    if (tCue > 13.15) continue;
    if (a2OccupiedTimes.some((prevT) => Math.abs(tCue - prevT) < 0.42)) continue;
    timeline.sfx(cue.preset, tCue, {
      id: `a2_prop_${cue.id}`,
      volume: Math.min(0.26, cue.volume),
      pitch: cue.pitch,
      pan: cue.pan,
      autoPan: false,
    });
    a2OccupiedTimes.push(tCue);
  }

  stage.add(a2_title, a2_subtitle, a2_ground, a2_actor_a, a2_actor_b, a2_orb_trail, a2_orb, a2_ballistic_eq, a2_state_readout);
  actNodes.act2.push(a2_title, a2_subtitle, a2_ground, a2_actor_a, a2_actor_b, a2_orb_trail, a2_orb, a2_ballistic_eq, a2_state_readout);

  timeline.action((p) => {
    const localF = Math.min(419, Math.max(0, Math.round(p * 420)));
    a2_director.applyAtFrame(localF);
    a2_sm.applyToRig(a2_actor_a, localF);
    a2_sm_b.applyToRig(a2_actor_b, localF);
    const orbState = a2_prop_tl.evaluatePropState('orb', localF);
    a2_orb.x = orbState.position.x;
    a2_orb.y = orbState.position.y;
    const springState = a2_spring_solver.evaluateBindingAtFrame(0, localF);
    a2_orb_trail.x = springState.position.x;
    a2_orb_trail.y = springState.position.y;
    const smState = a2_sm.evaluateAtFrame(localF);
    const panNow = computeSpatialPan({ x: orbState.position.x, width: LAYOUT.width });
    a2_state_readout.text = `SM: ${smState.stateId} | orb: ${orbState.mode} | pan: ${panNow.toFixed(2)}`.normalize('NFC');
  }, { target: a2_orb, at: 6.5, duration: 7.0, ease: 'linear', persist: true, label: 'a2_sm_choreo_prop' });

  // =========================================================================
  // ACT 3A (13.5s - 17.6s, frames 810..1056): Retarget, Match-Move & VFX Graph
  // =========================================================================
  const retargeted = retargetPoseStreamToMotion(makeSyntheticPoseStream(), {
    rigId: 'retarget_hero',
    layerId: 'retarget_fk',
    sgWindow: 5,
    useOneEuro: true,
    useFootLock: true,
  });
  const retargetKfCount = retargeted?.characters?.[0]?.layers?.[0]?.keyframes?.length ?? 0;

  const matchMoveResult = makeSyntheticMatchMoveResult();
  const matchMoveDoc = exportMatchMoveToCameraSidecar(matchMoveResult, {
    cameraId: 'cam_w13_mm',
    cameraName: 'Match-Move 35mm',
    focalMm: 35,
    projection: 'perspective3d',
  });
  const mmFov = matchMoveDoc.cameras[0].camera3d.fovDeg;
  const mmInliers = matchMoveResult.frames[1]?.inlierCount ?? 0;

  const a3_title = new TextNode({
    id: 'a3_title',
    text: '**HỒI III** · ==Đồ Thị VFX, Retarget & Match-Move=='.normalize('NFC'),
    richText: true,
    x: 0,
    y: -380,
    fontSize: 32,
    fontWeight: 600,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3_subtitle = new TextNode({
    id: 'a3_subtitle',
    text: 'FluidSim2D (transparentBg) · ClothMesh2D · SoftBody2D · VoronoiFracture2D'.normalize('NFC'),
    x: 0,
    y: -338,
    fontSize: 18,
    fontFamily: 'sans',
    color: '#D4D4D8',
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });

  const a3GraphSeed = deriveSeed(2026, 'w13_a3_vfx_graph');
  const a3VoronoiSeed = deriveSeed(a3GraphSeed, 'node:voronoi_shatter');
  const a3SoftCache = new Map();
  const a3SoftBodyOperator = {
    label: 'Soft Body 2D (Act 3A Delayed Drop)',
    frameDependent: true,
    inputs: [{ name: 'pressureRatio', type: 'number', optional: true }],
    outputs: [{ name: 'mesh', type: 'mesh' }],
    eval(inputs, params, opCtx) {
      const p = params ?? {};
      const startFrame = Number.isInteger(p.startFrame) ? p.startFrame : 0;
      const cacheKey = `soft:${opCtx.nodeId}:${opCtx.seed}:${p.cx}:${p.cy}:${p.radius}:${p.floorY}:${p.durationInFrames}:${startFrame}:${p.restitution}:${p.damping}:${p.pressureRatio}`;
      let sim = a3SoftCache.get(cacheKey);
      if (!sim) {
        sim = new SoftBody2D({
          cx: p.cx ?? 0,
          cy: p.cy ?? -40,
          radius: p.radius ?? 40,
          vertexCount: p.vertexCount ?? 16,
          fps: opCtx.fps,
          durationInFrames: p.durationInFrames ?? 390,
          pressureRatio: inputs?.pressureRatio !== undefined ? clamp(inputs.pressureRatio, 0.1, 3.0) : (p.pressureRatio ?? 1.0),
          restitution: p.restitution ?? 0.65,
          damping: p.damping ?? 0.996,
          floorY: p.floorY ?? 145,
          seed: p.seed !== undefined ? p.seed : opCtx.seed,
        });
        if (a3SoftCache.size >= 8) a3SoftCache.delete(a3SoftCache.keys().next().value);
        a3SoftCache.set(cacheKey, sim);
      }
      const simFrame = Math.max(0, Math.min(sim.durationInFrames - 1, opCtx.frame - startFrame));
      const state = sim.evaluateAtFrame(simFrame);
      return {
        mesh: {
          kind: 'softBody2D',
          frame: opCtx.frame,
          vertexCount: state.vertexCount,
          positions: state.positions,
          area: state.area,
          restArea: state.restArea,
          hash: state.hash,
        },
      };
    },
  };
  const fracturePolygon = [
    { x: -58, y: -62 },
    { x: 48, y: -62 },
    { x: 56, y: -12 },
    { x: 42, y: 38 },
    { x: -54, y: 38 },
    { x: -66, y: -12 },
  ];
  const a3_vfx_graph = new ProceduralGraphNode({
    id: 'a3_vfx_graph',
    x: -255,
    y: -5,
    width: 600,
    height: 380,
    seed: a3GraphSeed,
    fps: 60,
    stroke: PALETTE.ink,
    fill: '#17171D',
    accentColor: PALETTE.accentAmber,
    strokeWidth: 2,
    opacity: 0,
    visible: false,
    operators: {
      softBody2D: a3SoftBodyOperator,
    },
    graph: {
      schemaVersion: 'fremion.graph/v1',
      id: 'w13_hero_vfx',
      name: 'Wave 13 VFX Composite Graph',
      seed: a3GraphSeed,
      fps: 60,
      nodes: [
        {
          id: 'fluid_pulse',
          op: 'waveSine',
          params: {
            amplitude: 0.06,
            frequency: 0.45,
            phase: 0,
            offset: 0.44,
          },
          inputs: [],
          outputs: [{ name: 'value', type: 'number' }],
        },
        {
          id: 'fluid_bg',
          op: 'fluidSim2D',
          params: {
            nx: 32,
            ny: 24,
            maxFrame: 1200,
            jacobiIters: 16,
            vorticity: 6.0,
            velocityDissipation: 0.996,
            densityDissipation: 0.955,
            accentColor: PALETTE.accentSlate,
            accentWeight: 1.0,
            exposure: 0.44,
            emitters: [
              { x: 0.42, y: 0.58, radius: 0.085, vx: 420, vy: -180, density: 2.5, swirl: 500, startFrame: 800, endFrame: 1056 },
              { x: 0.58, y: 0.58, radius: 0.085, vx: -420, vy: -180, density: 2.5, swirl: -500, startFrame: 800, endFrame: 1056 },
            ],
            impulses: [
              { frame: 830, x: 0.50, y: 0.54, radius: 0.11, vx: 0, vy: -360, density: 1.9, swirl: 1000 },
              { frame: 890, x: 0.50, y: 0.48, radius: 0.12, vx: 0, vy: -340, density: 1.8, swirl: -1000 },
              { frame: 960, x: 0.50, y: 0.52, radius: 0.12, vx: 0, vy: -340, density: 1.9, swirl: 1000 },
            ],
          },
          inputs: [
            { name: 'exposure', type: 'number', optional: true },
          ],
          outputs: [{ name: 'field', type: 'field' }],
        },
        {
          id: 'cloth_flag',
          op: 'clothMesh2D',
          params: {
            cols: 6,
            rows: 5,
            x: -255,
            y: -145,
            spacingX: 16,
            spacingY: 18,
            gravity: 85,
            durationInFrames: 1200,
            wind: { x: 25, y: -15, gustAmp: 380, gustFreq: 1.05, turbulence: 95 },
            pinnedIndices: [0, 1, 2, 3, 4, 5],
            floorY: 155,
          },
          inputs: [],
          outputs: [{ name: 'mesh', type: 'mesh' }],
        },
        {
          id: 'soft_orb',
          op: 'softBody2D',
          params: {
            cx: 205,
            cy: -110,
            radius: 40,
            vertexCount: 16,
            startFrame: 815,
            durationInFrames: 390,
            pressureRatio: 1.12,
            restitution: 0.65,
            damping: 0.996,
            floorY: 145,
          },
          inputs: [],
          outputs: [{ name: 'mesh', type: 'mesh' }],
        },
        {
          id: 'voronoi_shatter',
          op: 'voronoiFracture2D',
          params: {
            polygon: fracturePolygon,
            siteCount: 8,
            fractureFrame: 890,
            impulseSpeed: 52,
            durationInFrames: 1200,
            floorY: 145,
            gravity: 240,
          },
          inputs: [],
          outputs: [{ name: 'geometry', type: 'geometry' }],
        },
      ],
      edges: [
        {
          id: 'edge_fluid_exposure',
          fromNode: 'fluid_pulse',
          fromPort: 'value',
          toNode: 'fluid_bg',
          toPort: 'exposure',
          order: 0,
        },
      ],
    },
  });

  // Sync VoronoiFracture2D shatter impact Foley cleanly onto Timeline using the exact per-node seed
  // derived by ProceduralGraphEngine (`deriveSeed(seed, 'node:voronoi_shatter')`).
  const shatterSim = new VoronoiFracture2D({
    polygon: fracturePolygon,
    siteCount: 8,
    fractureFrame: 890,
    impulseSpeed: 52,
    fps: 60,
    durationInFrames: 1200,
    floorY: 145,
    gravity: 240,
    seed: a3VoronoiSeed,
  });
  const shatterCues = shatterSim.buildFractureAudioCues(null, {
    fracturePreset: 'impact',
    secondaryPreset: 'tick',
    bouncePreset: 'click',
    volume: 0.27,
    maxBounceCues: 2,
    bounceCooldownFrames: 30,
  });
  let lastA3CueTime = 13.4;
  for (let i = 0; i < shatterCues.cues.length; i++) {
    const cue = shatterCues.cues[i];
    if (cue.time >= 13.6 && cue.time <= 17.2 && cue.time - lastA3CueTime >= 0.42) {
      timeline.sfx(cue.preset, cue.time, {
        id: `a3_voronoi_${i}`,
        volume: Math.min(0.28, cue.volume),
        pan: cue.pan,
        autoPan: false,
      });
      lastA3CueTime = cue.time;
    }
  }

  const a3_retarget_kicker = new TextNode({
    id: 'a3_retarget_kicker',
    text: 'RETARGET · 33 LM → FK SUMMARY'.normalize('NFC'),
    x: 425,
    y: -150,
    fontSize: 15,
    fontFamily: 'mono',
    fontWeight: 600,
    color: PALETTE.accentAmber,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3_retarget_stat = new TextNode({
    id: 'a3_retarget_stat',
    text: `One-Euro + SG w5 · ${retargetKfCount} kf (≤ 512)`.normalize('NFC'),
    x: 425,
    y: -112,
    fontSize: 18,
    fontFamily: 'mono',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3_mm_kicker = new TextNode({
    id: 'a3_mm_kicker',
    text: 'MATCH-MOVE · DLT HOMOGRAPHY'.normalize('NFC'),
    x: 425,
    y: -42,
    fontSize: 15,
    fontFamily: 'mono',
    fontWeight: 600,
    color: PALETTE.accentSlate,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3_mm_stat = new TextNode({
    id: 'a3_mm_stat',
    text: `fremion.camera/v1 · ${mmInliers}/9 inl · FOV ${mmFov.toFixed(1)}°`.normalize('NFC'),
    x: 425,
    y: -4,
    fontSize: 18,
    fontFamily: 'mono',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3_eq = new MathExpr({
    id: 'a3_eq',
    latex: "\\mathbf{x}' \\sim \\mathbf{H}\\mathbf{x} \\quad \\cdot \\quad \\nabla \\cdot \\mathbf{u} = 0",
    x: 425,
    y: 95,
    fontSize: 28,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });

  stage.add(a3_title, a3_subtitle, a3_vfx_graph, a3_retarget_kicker, a3_retarget_stat, a3_mm_kicker, a3_mm_stat, a3_eq);
  actNodes.act3a.push(a3_title, a3_subtitle, a3_vfx_graph, a3_retarget_kicker, a3_retarget_stat, a3_mm_kicker, a3_mm_stat, a3_eq);

  // =========================================================================
  // ACT 3B FINALE (17.6s - 20.0s, frames 1056..1200): Obsidian Editorial Finale
  // =========================================================================
  const a3b_kicker = new TextNode({
    id: 'a3b_kicker',
    text: 'FREMION · WAVE 13 · v1.13.0'.normalize('NFC'),
    x: 0,
    y: -175,
    fontSize: 16,
    fontFamily: 'mono',
    fontWeight: 600,
    color: PALETTE.accentAmber,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3b_headline = new TextNode({
    id: 'a3b_headline',
    text: '**2D + 3D · STATE MACHINE · VFX GRAPH**'.normalize('NFC'),
    richText: true,
    x: 0,
    y: -95,
    fontSize: 48,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    align: 'center',
    baseline: 'middle',
    opacity: 0,
    visible: false,
  });
  const a3b_rule = new VectorPath({
    id: 'a3b_rule',
    x: 0,
    y: -35,
    points: [{ x: -180, y: 0 }, { x: 180, y: 0 }],
    stroke: PALETTE.accentAmber,
    strokeWidth: 3,
    closed: false,
    opacity: 0,
    visible: false,
  });
  const a3b_eq = new MathExpr({
    id: 'a3b_eq',
    latex: "\\varphi(s) = \\frac{s}{L} \\;\\cdot\\; \\mathbf{x}' \\sim \\mathbf{H}\\mathbf{x} \\;\\cdot\\; \\nabla \\cdot \\mathbf{u} = 0",
    x: 0,
    y: 45,
    fontSize: 34,
    color: PALETTE.inkPure,
    opacity: 0,
    visible: false,
  });
  const a3b_cite = new CitationBadge({
    id: 'a3b_cite',
    x: 0,
    y: 165,
    prefix: 'FREMION'.normalize('NFC'),
    source: '101 Browser-Safe Modules · 10/46 MCP · -14.0 LUFS'.normalize('NFC'),
    year: 'v1.13.0',
    icon: 'check-circle',
    accentColor: PALETTE.accentAmber,
    textColor: PALETTE.inkPure,
    mutedColor: '#D4D4D8',
    maxWidth: 760,
    renderGate: ctx.renderGate,
    opacity: 0,
    visible: false,
  });

  stage.add(a3b_kicker, a3b_headline, a3b_rule, a3b_eq, a3b_cite);
  actNodes.act3b.push(a3b_kicker, a3b_headline, a3b_rule, a3b_eq, a3b_cite);

  // =========================================================================
  // GLOBAL CHOREOGRAPHY: Strict Zero-Overlap Act Handoffs & Subtle Camera Push
  // =========================================================================
  timeline.choreograph(function* (c) {
    const fadeNodes = (nodes, targetOpacity, at, duration, ease = 'power2.out') =>
      nodes.map((n) => c.to(n, { opacity: targetOpacity }, { at, duration, ease }));
    const setNodes = (nodes, propsMap, at) =>
      nodes.map((n) => c.set(n, propsMap, { at }));

    // Act 1 gentle push
    yield c.to(camera, { zoom: 1.015 }, { at: 1.2, duration: 2.6, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 4.0, duration: 2.1, ease: 'power2.inOut' });

    // Zero-overlap handoff: Act 1 -> Act 2
    yield c.all(...fadeNodes(actNodes.act1, 0, 6.18, 0.22));
    yield c.all(...setNodes(actNodes.act1, { visible: false }, 6.42));
    yield c.all(...setNodes(actNodes.act2, { visible: true }, 6.50));
    yield c.all(...fadeNodes(actNodes.act2, 1, 6.50, 0.25));

    // Act 2 subtle push
    yield c.to(camera, { zoom: 1.012 }, { at: 8.2, duration: 2.5, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 10.9, duration: 2.1, ease: 'power2.inOut' });

    // Zero-overlap handoff: Act 2 -> Act 3A
    yield c.all(...fadeNodes(actNodes.act2, 0, 13.18, 0.22));
    yield c.all(...setNodes(actNodes.act2, { visible: false }, 13.42));
    yield c.all(...setNodes(actNodes.act3a, { visible: true }, 13.50));
    yield c.all(...fadeNodes(actNodes.act3a, 1, 13.50, 0.25));
    yield c.sfx('whoosh', { at: 13.62, volume: 0.24 });

    // Zero-overlap handoff: Act 3A -> Act 3B Finale
    yield c.all(...fadeNodes(actNodes.act3a, 0, 17.28, 0.22));
    yield c.all(...setNodes(actNodes.act3a, { visible: false }, 17.52));
    yield c.all(...setNodes(actNodes.act3b, { visible: true }, 17.60));
    yield c.all(...fadeNodes(actNodes.act3b, 1, 17.60, 0.28));
    yield c.sfx('chime', { at: 17.75, volume: 0.28 });

    // Finale gentle push & broadcast fade-out
    yield c.to(camera, { zoom: 1.012 }, { at: 17.9, duration: 0.9, ease: 'power2.inOut' });
    yield c.to(camera, { zoom: 1.0 }, { at: 18.85, duration: 0.7, ease: 'power2.inOut' });
    yield c.all(...fadeNodes(actNodes.act3b, 0, 19.32, 0.55, 'power2.inOut'));
  }, { at: 0, advance: false });

  // =========================================================================
  // BROADCAST AUDIO: AmbientScore + Foley + MockSilentVoiceAdapter (-14 LUFS)
  // =========================================================================
  timeline.addAmbientScore({
    preset: 'minimal-clarity',
    durationSec: 20.0,
    bpm: 92,
    seed: deriveSeed(2026, 'w13m10_alan_becker_vfx'),
    volume: 0.72,
    duckTo: 0.65,
    fadeIn: 0.8,
    fadeOut: 1.1,
    tensionCurve: [
      { time: 0.0, tension: 0.42 },
      { time: 6.5, tension: 0.58 },
      { time: 13.5, tension: 0.78 },
      { time: 17.6, tension: 0.52 },
      { time: 20.0, tension: 0.22 },
    ],
  });

  const voiceoverDir = typeof props?.voiceoverDir === 'string' ? props.voiceoverDir.trim() : '';
  const voAdapter = new MockSilentVoiceAdapter({
    wordsPerMinuteVi: 360,
    inMemoryOnly: !voiceoverDir,
  });

  const synthResults = [];
  for (const vb of VOICE_BEATS) {
    const res = await voAdapter.synthesize({
      beatId: vb.id,
      text: vb.text,
      language: 'vi',
      speed: 1.0,
      ...(voiceoverDir ? { outputDir: voiceoverDir } : {}),
    });
    const wordTimings = Array.isArray(res.wordTimings) && res.wordTimings.length > 0
      ? res.wordTimings
      : makeFallbackWordTimings(vb.text, res.durationSec);
    synthResults.push({
      id: vb.id,
      beatId: vb.id,
      text: vb.text,
      start: vb.start,
      targetStartSec: vb.start,
      audioPath: res.audioPath,
      durationSec: Math.min(res.durationSec, Math.max(0.2, vb.end - vb.start - 0.05)),
      wordTimings,
      pcm: res.pcm,
      volume: 1.0,
    });
  }

  const scheduled = autoSlackVoiceoverSchedule(
    VOICE_BEATS,
    synthResults.map(({ pcm: _pcm, ...rest }) => rest),
    {
      gapSec: 0.04,
      toleranceSec: 0.05,
    },
  );
  const scheduledClips = Array.isArray(scheduled?.voiceTracks) ? scheduled.voiceTracks : synthResults;
  for (let i = 0; i < scheduledClips.length; i++) {
    const clip = scheduledClips[i];
    const src = synthResults[i];
    timeline.addVoice({
      beatId: src.beatId,
      time: clip.time ?? clip.start ?? src.start,
      adapterResult: {
        audioPath: src.audioPath,
        durationSec: clip.durationSec ?? clip.duration ?? src.durationSec,
        wordTimings: src.wordTimings,
        ...(src.pcm ? { pcm: src.pcm } : {}),
      },
      volume: 1.0,
    });
  }
}

export default { id, width, height, fps, durationInFrames, INLINE_VTT, setup };
