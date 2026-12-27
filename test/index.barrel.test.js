import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Fremion from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');

const EXPECTED_MODULE_DIRS = ['core', 'sim', 'primitives', 'audio', 'bridge', 'director', 'qa'];

function extractStaticModuleSpecifiers(code) {
  const specifiers = [];
  // Strip single-line and multi-line comments so comment examples don't trigger false positives
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  const staticImportExportRe = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let match;
  while ((match = staticImportExportRe.exec(stripped)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

test('src/index.js re-exports every public named symbol from all 101 M2-M5 + Wave 2-13 modules with zero collisions', async () => {
  const expectedExports = new Set();
  let moduleCount = 0;

  for (const subdir of EXPECTED_MODULE_DIRS) {
    const dirPath = path.join(SRC_ROOT, subdir);
    const files = (await fs.readdir(dirPath)).filter((f) => f.endsWith('.js')).sort();
    for (const file of files) {
      moduleCount += 1;
      const mod = await import(`../src/${subdir}/${file}`);
      for (const key of Object.keys(mod)) {
        if (key === 'default') continue;
        expectedExports.add(key);
        assert.ok(
          Object.prototype.hasOwnProperty.call(Fremion, key),
          `Missing re-export "${key}" from src/${subdir}/${file}`,
        );
        assert.strictEqual(
          Fremion[key],
          mod[key],
          `Re-export "${key}" from src/index.js must be identical to src/${subdir}/${file}`,
        );
      }
    }
  }

  assert.equal(moduleCount, 101, `Expected 101 modules across M2-M5 and Wave 2-13, found ${moduleCount}`);
  assert.ok(expectedExports.size >= 200, `Expected >= 200 named exports, found ${expectedExports.size}`);

  // Key API sanity checks across all layers
  for (const requiredSymbol of [
    'PALETTE', 'TYPOGRAPHY', 'LAYOUT',
    'createPrng', 'deriveSeed', 'mulberry32', 'pseudoNoise',
    'Signal', 'Computed', 'ValueTracker', 'signal', 'computed', 'valueTracker',
    'AlwaysRedraw', 'alwaysRedraw',
    'thereAndBack', 'thereAndBackWithPause', 'rushInto', 'rushFrom', 'runningStart', 'doubleSmooth', 'wiggleRate', 'lingering', 'notQuiteThere', 'squishRateFunc',
    'Camera', 'MovingCamera', 'StaticCamera', 'CameraViewport', 'MultiCamera', 'isMultiCamera',
    'Node', 'Group', 'reflectPoint2D', 'Stage', 'Timeline', 'quantizeFrame', 'quantizeTime',
    'describeEasing',
    'CHOREO_EFFECT', 'normalizeCueText', 'resolveCueTimestamp', 'waitFor', 'waitUntil', 'all', 'chain', 'sequence', 'runChoreography',
    'animationGroup', 'laggedStart', 'laggedStartMap', 'succession',
    'Composition', 'Sequence', 'Series', 'TransitionSeries', 'TRANSITION_PRESETS', 'RenderGate', 'resolveSceneMetadata', 'normalizeSceneModule',
    'Animation', 'isAnimation', 'AnimateBuilder', 'overrideAnimation',
    'Wait', 'FadeIn', 'FadeOut', 'Rotate', 'MoveAlongPath', 'MoveToTarget', 'ApplyFunction', 'ChangeSpeed',
    'AnimationGroup', 'LaggedStart', 'LaggedStartMap', 'Succession',
    'Write', 'Unwrite', 'Transform', 'ReplacementTransform', 'TransformFromCopy', 'FadeTransform', 'TransformMatchingShapes', 'TransformMatchingTex',
    'Create', 'Uncreate', 'DrawBorderThenFill', 'GrowFromCenter', 'GrowFromPoint', 'GrowFromEdge', 'GrowArrow',
    'SpinInFromNothing', 'SpiralIn', 'ShrinkToCenter', 'AddTextLetterByLetter', 'ShowIncreasingSubsets',
    'Indicate', 'Circumscribe', 'Wiggle', 'FocusOn', 'Flash', 'Broadcast', 'ApplyWave', 'Swap', 'CyclicReplace',
    'Restore', 'Homotopy', 'ComplexHomotopy', 'ShowPassingFlashAnim',
    'Scene', 'defineScene', 'isSceneClass', 'resolveSceneSection',
    'nextTo', 'alignTo', 'arrange', 'arrangeInGrid', 'fitIntoSafeArea', 'fitText', 'toEdge', 'toCorner', 'moveTo', 'shift', 'scaleAboutPoint', 'rotateAboutPoint', 'reflectNode', 'Stack', 'FlexRow', 'FlexCol',
    'VectorPath', 'linearGradient', 'radialGradient', 'isGradientDescriptor', 'resolveCanvasPaint', 'MathExpr', 'TextNode', 'Axes', 'NumberPlane', 'RiemannGroup', 'PolarPlane', 'LinearTransformGrid', 'decomposePolar2x2', 'interpolateMatrix2x2',
    'normalizeComplex', 'complexAdd', 'complexSub', 'complexMul', 'complexDiv', 'complexPow', 'complexExp', 'complexLog', 'complexSin', 'complexCos', 'complexAbs', 'complexArg', 'complexConj', 'formatComplexLabel', 'COMPLEX_MAPS', 'ComplexPlane',
    'matrixMultiply', 'matrixDeterminant', 'matrixTranspose', 'matrixTrace', 'computeRrefSteps', 'MatrixNode', 'animateMatrixDotProduct', 'animateMatrixMultiply', 'animateRowOperation',
    'normalizeVec3', 'vec3Add', 'vec3Sub', 'vec3Scale', 'vec3Dot', 'vec3Cross', 'vec3Length', 'vec3Normalize', 'vec3Lerp',
    'normalizeMatrix3x3', 'mat3MulVec3', 'mat3Mul', 'mat3Determinant', 'mat3Transpose', 'mat3Inverse', 'parseCssColor3D', 'shadeColor3D',
    'Camera3D', 'moveCamera', 'Viewport3D',
    'ThreeDAxes', 'Vector3D', 'Arrow3D', 'Plane3D', 'TangentPlane3D', 'decomposePolar3x3', 'interpolateMatrix3x3', 'LinearTransform3D',
    'SURFACE_PRESETS', 'ParametricSurface3D', 'integrateOde3DRK4', 'CURVE_3D_PRESETS', 'ParametricCurve3D',
    'POLYHEDRON_PRESETS', 'computePolyhedronTopology', 'Polyhedron3D',
    'MATERIAL_SHADERS', 'PROCEDURAL_TEXTURES', 'Material3D', 'Mesh3D', 'extrude2D', 'revolve2D', 'morph3D', 'parseObjMesh',
    'createBoxMesh', 'createSphereMesh', 'createCylinderMesh', 'createConeMesh', 'createTorusMesh',
    'sanitizeSvgXml', 'parseSvgTransform', 'parseSvgDocument', 'SvgMobject',
    'NumberLine', 'UnitInterval',
    'computeCircumcircle', 'computeIncircle', 'computePerpendicularFoot', 'computeLineIntersection', 'polygonSignedArea', 'pointInPolygon',
    'computeConvexHull', 'computeCircleLineIntersection', 'computeCircleCircleIntersection', 'reflectPoint',
    'Angle', 'RightAngle', 'ArcBetweenPoints', 'Sector', 'Annulus', 'RegularPolygon', 'StarPolygon', 'DashedLine', 'BraceBetweenPoints',
    'Polygon', 'ConvexHull', 'Circumcircle', 'Incircle',
    'bindMidpoint', 'bindPerpendicularFoot', 'bindCircumcircle', 'bindIncircle', 'bindLineIntersection',
    'booleanUnion', 'booleanIntersection', 'booleanDifference', 'booleanExclusion', 'Cutout',
    'MathGraph', 'DiGraph',
    'computeDft2D', 'FourierEpicycles', 'SecantSlopeGroup', 'createSecantSlopeGroup', 'computeTaylorCoeffs', 'TaylorApproximation',
    'SampleSpace',
    'logGamma', 'erf', 'erfc', 'regularizedIncompleteGamma', 'regularizedIncompleteBeta',
    'normalPdf', 'normalCdf', 'normalQuantile',
    'studentTPdf', 'studentTCdf', 'studentTQuantile',
    'chiSquarePdf', 'chiSquareCdf', 'chiSquareQuantile',
    'exponentialPdf', 'exponentialCdf', 'exponentialQuantile',
    'betaPdf', 'betaCdf', 'betaQuantile',
    'uniformPdf', 'uniformCdf', 'uniformQuantile',
    'binomialPmf', 'binomialCdf', 'binomialQuantile',
    'poissonPmf', 'poissonCdf', 'poissonQuantile',
    'DISTRIBUTION_NAMES', 'createDistribution', 'DistributionPlot', 'computeBoxStats', 'BoxPlot', 'ViolinPlot',
    'PluginRegistry', 'defaultPluginRegistry',
    'MANIM_UNIT_PX', 'ORIGIN', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'UL', 'UR', 'DL', 'DR', 'IN', 'OUT',
    'PI', 'TAU', 'DEGREES', 'scaleVec',
    'VMobject', 'VGroup', 'Circle', 'Square', 'Rectangle', 'RoundedRectangle', 'Dot',
    'Line', 'Arrow', 'DoubleArrow', 'Tex', 'MathTex', 'Text', 'MarkupText',
    'BulletedList', 'Title', 'Paragraph', 'rateFuncs',
    'HighlightBox', 'Underbrace', 'VectorArrow', 'CrossOut', 'Callout',
    'squashStretch', 'arcMove', 'smearTrail', 'followThrough', 'hitStop',
    'SmearWedge', 'SwingSmear', 'FeatheredHalo',
    'Iso3D', 'Table', 'MathTable', 'TimelineRuler', 'ArchivalMedia', 'MultiPlaneMedia', 'Particles',
    'Molecule2D', 'VectorField2D', 'computeLinearEigenmodes', 'WaveOptics',
    'DataSeries', 'isTopoJson', 'decodeTopoJson', 'MAP_PROJECTIONS', 'projectGeoCoord', 'unprojectGeoCoord', 'haversineDistanceKm', 'clipOrthographicRing', 'clipOrthographicPolyline', 'GeoMap2D', 'createVietnamSovereigntyInsets', 'computePolygonVisualCentroid', 'SystemArchitecture',
    'StickCharacterRig', 'STICK_POSE_BONE_KEYS', 'STICK_BONE_GROUPS', 'STICK_PROP_SOCKETS',
    'normalizeBoneMask', 'normalizePartialPoseInput',
    'VALID_CHARACTER_FPS', 'CHARACTER_EXPRESSIONS', 'validateCharacterFps', 'validateCharacterExpression',
    'quantizeCharacterFrame', 'quantizeCharacterTime', 'evaluateCubicHermite', 'evaluateCatmullRom',
    'evaluatePoseTrack', 'computeVolumePreservingScale', 'clampGroundY', 'normalizeFootLockConfig', 'solveFootLockTargets',
    'POSE_SCHEMA_VERSION', 'ACTION_SCHEMA_VERSION', 'validatePosePreset', 'validateActionClip',
    'PoseActionLibrary', 'loadPosePreset', 'loadActionClip', 'applyPosePreset', 'playCharacterAction', 'sequenceCharacterActions',
    'RIG_ARCHETYPE_NAMES', 'RIG_ARCHETYPES', 'JOINT_CONSTRAINT_RULES_3D', 'DEFAULT_JOINT_CONSTRAINTS_3D',
    'HARD_JOINT_LIMITS_3D', 'CHARACTER_RIG_3D_SHADING', 'rig2DToWorld3D', 'world3DToRig2D',
    'enforceJointConstraint3D', 'clampPose3D', 'solveTwoBoneIK3D', 'solveFabrikChain3D',
    'CharacterRig3D', 'createCharacterRig3D',
    'FORBIDDEN_GUARD_IDENTIFIERS', 'BLEND_TREE_TYPES', 'STATE_MACHINE_DEFAULTS',
    'parseGuardExpression', 'evaluateGuardAst', 'compileGuardExpression',
    'evaluateBlendTree1D', 'evaluateBlendTree2D', 'evaluateBlendTree',
    'blendMotionLayers', 'MotionStateMachine', 'createMotionStateMachine',
    'MEDIAPIPE_POSE_33_NAMES', 'DEFAULT_MEDIAPIPE_BONE_MAPPING', 'SAVITZKY_GOLAY_KERNELS',
    'RETARGET_MAX_KEYFRAMES', 'RETARGET_HARD_JOINT_LIMITS', 'RETARGET_DEFAULT_JOINT_CONSTRAINTS',
    'clampPoseToHardLimits', 'filterOneEuroSeries', 'applySavitzkyGolay',
    'fillOcclusionGaps', 'detectFootContactWindows', 'lockFootContacts',
    'retargetLandmarksToPose', 'simplifyKeyframesDouglasPeucker',
    'extractSilhouetteFeaturesFromRgba', 'retargetPoseStreamToMotion', 'retargetSilhouetteStreamToMotion',
    'LOCOMOTION_MODES', 'DEFAULT_LOCOMOTION_CONFIG', 'bakeLocomotionPlan', 'ProceduralLocomotion', 'createProceduralLocomotion',
    'GRIP_MODES', 'PHYSICS_BINDING_MODES', 'MAX_PHYSICS_BINDINGS_LIMIT', 'validatePhysicsBinding',
    'evaluateAnalyticSpringStep', 'evaluateAnalyticSpringSegment', 'PropGripTimeline', 'PhysicsBindingSolver',
    'createPropGripTimeline', 'createPhysicsBindingSolver',
    'BEHAVIOR_MOODS', 'BEHAVIOR_MOOD_NAMES', 'DEFAULT_PERSONALITY', 'normalizeBehaviorIntent',
    'resolveBehaviorExpression', 'evaluateAnticipationBeat', 'scheduleReactionBeat',
    'evaluateBehaviorAtFrame', 'applyBehaviorToRig', 'CharacterBehavior', 'createCharacterBehavior',
    'DEFAULT_CHOREOGRAPHY_CONFIG', 'resolveActorAudioTarget', 'resolvePersonalSpaceSeparation',
    'computeActorSightlines', 'ChoreographyDirector', 'createChoreographyDirector',
    'COMPOSITOR_BLEND_MODES', 'MATTE_MODES', 'MASK_FILL_RULES', 'GARBAGE_MASK_MODES',
    'DEFAULT_COLOR_GRADE', 'DEFAULT_HALATION_CONFIG', 'DEFAULT_GRAIN_CONFIG',
    'boxBlurAlphaFloat32', 'boxBlurRgbaUint8', 'rasterizeMaskContour', 'RotoscopeMask',
    'compositeRgbaLayers', 'compositeFrameBuffer', 'gradeBufferLiftGammaGain',
    'applyHalationPass', 'applyFilmGrainFromStage', 'renderToCanvasCtx', 'CompositorPipeline',
    'toGrayscaleFloat32', 'buildGrayscalePyramid', 'computeNccScore', 'trackFeaturePoint',
    'trackPlanarQuad', 'normalizePointsHartley2D', 'solveHomographyDLT', 'invertHomography3x3',
    'projectPointHomography', 'estimateHomographyRansac', 'warpImageHomography',
    'computeSubdividedQuadTriangles', 'warpQuadProjectiveCanvas',
    'decomposeHomographyToCameraHint', 'exportMatchMoveToCameraSidecar',
    'GRAPH_PORT_TYPES', 'GRAPH_SCHEMA_VERSION', 'GRAPH_LIMITS',
    'isGraphTypeCompatible', 'validateProceduralGraphSpec', 'topologicalSortGraph',
    'validateSubGraphAsset', 'instantiateSubGraph', 'ProceduralGraphEngine', 'createProceduralGraph',
    'FLUID_CHECKPOINT_INTERVAL', 'FLUID_CHECKPOINT_BUDGET_BYTES', 'FLUID_DEFAULT_JACOBI_ITERS',
    'FluidSim2D', 'createFluidSim2D',
    'computePolygonSignedArea', 'computePolygonCentroid', 'isPolygonConvex',
    'clipPolygonHalfPlane', 'triangulatePolygonEarClip',
    'ClothMesh2D', 'createClothMesh2D', 'SoftBody2D', 'createSoftBody2D',
    'VoronoiFracture2D', 'createVoronoiFracture2D',
    'DEFAULT_GRAPH_OPERATORS', 'PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX', 'createDefaultProceduralGraphOperators', 'ProceduralGraphNode', 'createProceduralGraphNode',
    'SpringRibbon', 'createVerletRibbon',
    'INK_MODES', 'computeVariableWidthStroke', 'InkStroke',
    'autoInstrumentLatex', 'matchMathTokens', 'matchStructuralElements', 'TransformMatchingMath', 'MathDerivation', 'transformMatchingMath', 'indicatePart', 'circumscribePart',
    'CircumscribeRing', 'FlashBurst', 'FocusRing', 'BroadcastRipple',
    'indicate', 'circumscribe', 'wiggle', 'focusOn', 'flash', 'broadcast', 'applyWave',
    'create', 'uncreate', 'drawBorderThenFill', 'growFromCenter', 'growFromPoint', 'growFromEdge', 'growArrow',
    'spinInFromNothing', 'spiralIn', 'shrinkToCenter', 'addTextLetterByLetter', 'showIncreasingSubsets',
    'replacementTransform', 'transformFromCopy', 'fadeTransform', 'transformMatchingShapes', 'swap', 'cyclicReplace', 'restore', 'homotopy', 'complexHomotopy',
    'CODE_LANGUAGES', 'CODE_THEMES', 'tokenizeCode', 'patienceDiff', 'CodeBlock',
    'flattenPathToPolylines', 'resampleRing', 'alignRingRotation', 'alignContours', 'morphPaths', 'MorphShape',
    'ImpactFrameFX', 'ShutterMotionBlur', 'ZoomedLens', 'ShowPassingFlash', 'scheduleImpactFrames', 'showPassingFlash',
    'DecimalNumber', 'Variable', 'Odometer',
    'applyPointwiseFunction', 'TracedPath', 'GridWarp',
    'SIM_EVENT_TYPES', 'SIM_PITCH_SCALES', 'DEFAULT_EVENT_PRESET_MAP', 'shortestAngleDelta', 'lerpAngle', 'SimTrace',
    'PhysicsWorld2D', 'createNewtonsCradle', 'createPendulum', 'createInclinedPlane',
    'AGENT_SIM_MAX_AGENTS', 'AGENT_SIM_CHANNELS', 'AGENT_SIM_MODES', 'SpatialHashGrid2D', 'AgentSim2D',
    'ALGO_SORT_ALGORITHMS', 'ALGO_GRAPH_ALGORITHMS', 'ALGO_DS_ALGORITHMS', 'ALGO_TRACE_ALGORITHMS', 'AlgoTrace',
    'NN_DATASETS', 'NN_ACTIVATIONS', 'NN_OPTIMIZERS', 'MAX_HEATMAP_ALPHA', 'NeuralNetViz',
    'computeHistogramBins', 'computeSilvermanBandwidth', 'evaluateKde', 'LiveHistogram', 'KdePlot', 'StackedAreaSeries',
    'generateFoleySamples', 'FOLEY_CORE_PRESETS', 'FOLEY_CATEGORIES', 'listFoleyPresets',
    'DEFAULT_MAX_AUTO_PAN', 'computeSpatialPan', 'resolveEventSpatialPan',
    'REVERB_PRESETS', 'REVERB_PRESET_CONFIGS', 'generateImpulseResponse', 'convolveStereo', 'applyConvolutionReverb',
    'DEFAULT_TARGET_LUFS', 'DEFAULT_TRUE_PEAK_DB', 'K_WEIGHTING_48K', 'computeKWeightingCoeffs',
    'applyKWeighting', 'measureLoudnessLufs', 'measureTruePeak', 'applyTruePeakLimiter', 'masterAudioBuffer',
    'SampleBank', 'encodeWav', 'decodeWav',
    'OfflineMixer', 'createTimelineAudioBridge', 'WebAudioPlayer',
    'VoiceoverAdapter', 'MockSilentVoiceAdapter', 'FileAudioVoiceAdapter', 'HttpTtsAdapter',
    'sceneToExcalidraw', 'excalidrawToSceneSpec', 'generateSceneModule',
    'validateDirectorBrief', 'runDirectorPipeline', 'DirectorPipeline',
    'SPATIAL_LAYOUT_PRESETS', 'DEFAULT_SPATIAL_OPTIONS', 'SpatialWorld', 'CameraJourney',
    'briefToSpatialWorld', 'briefToSpatialExcalidraw', 'directorV2SceneModule', 'runDirectorV2Pipeline',
    'DEFAULT_REPAIR_OPTIONS', 'repairSceneBlueprint',
    'DEFAULT_MOMENTUM_OPTIONS', 'auditSceneGeometry', 'auditVisualMomentum', 'auditRenderedFrames', 'runVisualAudit',
    'auditCompoundSubBounds', 'auditSpatialPanWindows',
    'AudioAuditor', 'auditAudioMix', 'auditAudioGraph',
    'SimAuditor', 'auditSimulations',
    'AssetAuditor', 'auditAssets',
    'AssetRegistry', 'loadAssetManifest', 'createDefaultAssetRegistry', 'validateAssetManifest',
    'AMBIENT_SCORE_PRESETS', 'AMBIENT_SCORE_SCALES', 'AmbientScore', 'generateAmbientScoreSamples',
    'EditorialKit', 'EditorialCallout', 'LowerThird', 'CitationBadge', 'SourceWatermark', 'SvgIcon', 'parseSvgIcon', 'loadSvgIcon',
    'SubtitleTrack', 'parseSrt', 'formatSrt', 'parseVtt', 'formatVtt',
    'autoSlackVoiceoverSchedule', 'estimateVoiceoverDuration', 'computeVoiceoverWordCues', 'alignBeatDurations', 'loadLocalVoiceoverAdapter',
    'DOMAIN_PRESETS', 'scoreRetentionPacing',
  ]) {
    assert.ok(requiredSymbol in Fremion, `Expected "${requiredSymbol}" in src/index.js`);
  }
});

test('src/index.js static dependency graph is 100% browser-safe (zero static node:*, render, studio, Math.random, Georgia)', async () => {
  const indexPath = path.join(SRC_ROOT, 'index.js');
  const indexCode = await fs.readFile(indexPath, 'utf8');

  assert.equal(/\bMath\.random\s*\(/.test(indexCode), false, 'src/index.js must not use Math.random()');
  assert.equal(/\bGeorgia\b/.test(indexCode), false, 'src/index.js must not reference Georgia');

  const visited = new Set();
  const queue = [indexPath];

  while (queue.length > 0) {
    const filePath = queue.shift();
    if (visited.has(filePath)) continue;
    visited.add(filePath);

    const code = await fs.readFile(filePath, 'utf8');
    const rel = path.relative(REPO_ROOT, filePath).replace(/\\/g, '/');

    assert.equal(
      /\bMath\.random\s*\(/.test(code),
      false,
      `Static graph module "${rel}" must not use Math.random()`,
    );

    const specifiers = extractStaticModuleSpecifiers(code);
    for (const spec of specifiers) {
      assert.equal(
        spec.startsWith('node:'),
        false,
        `Browser-safe static graph violation: "${rel}" statically imports "${spec}"`,
      );
      assert.equal(
        /(?:^|\/)(?:render|studio)(?:\/|$)/.test(spec) || /manifest-verifier\.js/i.test(spec),
        false,
        `src/index.js static graph must not import Node-only "${spec}" (from "${rel}")`,
      );

      if (spec.startsWith('./') || spec.startsWith('../')) {
        const resolved = path.resolve(path.dirname(filePath), spec);
        queue.push(resolved);
      }
    }
  }

  assert.ok(visited.size >= 102, `Expected >= 102 files in static dependency graph, checked ${visited.size}`);
});

test('src/index.js runtime smoke test creates Stage, Timeline, Primitives, and Excalidraw round-trip', () => {
  const stage = new Fremion.Stage();
  const timeline = new Fremion.Timeline({ fps: 60, duration: 1 });
  timeline.registerRoot(stage.root);
  timeline.registerRoot(stage.hud);

  const label = new Fremion.TextNode({
    id: 'barrel_label',
    text: 'Đạo hàm tức thời',
    x: 0,
    y: 0,
    fontSize: 40,
    color: Fremion.PALETTE.inkPure,
  });
  stage.add(label);
  timeline.bake();
  timeline.evaluateFrame(0);

  assert.equal(/georgia/i.test(JSON.stringify(Fremion.TYPOGRAPHY)), false, 'TYPOGRAPHY must not include Georgia');
  assert.equal(/georgia/i.test(Fremion.resolveFontFamily('Georgia')), false, 'resolveFontFamily must strip Georgia');

  const excalidraw = Fremion.sceneToExcalidraw(stage, timeline, { frame: 0, includeMeta: true });
  assert.equal(excalidraw.type, 'excalidraw');
  assert.equal(excalidraw.version, 2);
  assert.ok(excalidraw.elements.length >= 1);
});
